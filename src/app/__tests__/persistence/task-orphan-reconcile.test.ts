/**
 * service 启动恢复时的 character_tasks 孤儿任务对账。
 * 使用真实 sql.js；现场保存验收使用真实临时 git 仓库 + task_163 的 Node 实现。
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { createNodeTaskArtifactRescue } from '../../services/task-artifact-rescue-node';
import type { TaskArtifactRescue } from '../../services/task-artifact-rescue';
import {
  createSqliteInstanceDataSource,
  ORPHAN_TASK_INTERRUPT_REASON,
} from '../../services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  loadRecentTasks,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';

const NOW = 1_700_000_100_000;

function task(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task-running',
    characterId: 'ch-1',
    prompt: '修改工作区',
    status: 'running',
    output: '',
    createdAt: 1_700_000_000_000,
    startedAt: 1_700_000_000_100,
    endedAt: null,
    ...patch,
  };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

describe('character_tasks 孤儿 running 启动对账', () => {
  let root: string;
  let db: Database;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-orphan-reconcile-'));
    db = new Database(path.join(root, 'recovery.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('running 行在恢复时被置 failed，output 写明服务重启中断且不自动重跑', async () => {
    upsertTask(db, task());
    const source = createSqliteInstanceDataSource(db, { now: () => NOW });

    const snapshot = await source.read(DEFAULT_INSTANCE_ID);

    // 没有角色档案时任务不会进入内存历史窗口，但数据库里的孤儿行仍必须完成终态对账。
    expect(snapshot.tasks).toEqual([]);
    expect(loadRecentTasks(db, 'ch-1')).toEqual([
      expect.objectContaining({
        id: 'task-running',
        status: 'failed',
        output: ORPHAN_TASK_INTERRUPT_REASON,
        startedAt: 1_700_000_000_100,
        endedAt: NOW,
      }),
    ]);
    // 对账幂等：再次恢复不会把 failed 当新任务处理，更不会重跑。
    await expect(source.read(DEFAULT_INSTANCE_ID)).resolves.toBeDefined();
    expect(loadRecentTasks(db, 'ch-1')[0]?.endedAt).toBe(NOW);
  });

  test('queued 行保持 queued，不补终态时间也不调用现场保存', async () => {
    upsertTask(
      db,
      task({ id: 'task-queued', status: 'queued', startedAt: null, endedAt: null })
    );
    const rescue = jest.fn<ReturnType<TaskArtifactRescue>, Parameters<TaskArtifactRescue>>();
    const source = createSqliteInstanceDataSource(db, {
      resolveInstanceRoot: () => root,
      rescueTaskArtifacts: rescue,
      now: () => NOW,
    });

    await source.read(DEFAULT_INSTANCE_ID);

    expect(loadRecentTasks(db, 'ch-1')).toEqual([
      expect.objectContaining({
        id: 'task-queued',
        status: 'queued',
        output: '',
        startedAt: null,
        endedAt: null,
      }),
    ]);
    expect(rescue).not.toHaveBeenCalled();
  });

  test('任务 cwd 有未提交改动时调用现场保存，失败 output 追加现场位置', async () => {
    const cwd = path.join(root, 'repo');
    const dataDir = path.join(root, 'data');
    fs.mkdirSync(cwd);
    git(cwd, 'init');
    git(cwd, 'config', 'user.email', 'orphan-test@example.invalid');
    git(cwd, 'config', 'user.name', 'Orphan Test');
    fs.writeFileSync(path.join(cwd, 'tracked.txt'), 'before\n', 'utf8');
    git(cwd, 'add', 'tracked.txt');
    git(cwd, 'commit', '-m', 'initial');
    fs.writeFileSync(path.join(cwd, 'tracked.txt'), 'interrupted\n', 'utf8');
    fs.writeFileSync(path.join(cwd, 'new.ts'), 'export const interrupted = true;\n', 'utf8');

    upsertTask(db, task());
    const nodeRescue = createNodeTaskArtifactRescue({ dataDir });
    const rescue = jest.fn<ReturnType<TaskArtifactRescue>, Parameters<TaskArtifactRescue>>(
      (input) => nodeRescue(input)
    );
    const source = createSqliteInstanceDataSource(db, {
      resolveInstanceRoot: (instanceId) =>
        instanceId === DEFAULT_INSTANCE_ID ? cwd : undefined,
      rescueTaskArtifacts: rescue,
      now: () => NOW,
    });

    await source.read(DEFAULT_INSTANCE_ID);

    expect(rescue).toHaveBeenCalledTimes(1);
    expect(rescue).toHaveBeenCalledWith({ taskId: 'task-running', cwd, sessionLog: '' });
    const directory = path.join(dataDir, 'task-artifacts', 'task-running');
    const record = loadRecentTasks(db, 'ch-1')[0];
    expect(record).toMatchObject({ status: 'failed', endedAt: NOW });
    expect(record?.output).toContain(ORPHAN_TASK_INTERRUPT_REASON);
    expect(record?.output).toContain(`工作区 ${cwd} 有 2 处未提交改动`);
    expect(record?.output).toContain(directory);
    expect(fs.readFileSync(path.join(directory, 'status.txt'), 'utf8')).toContain('tracked.txt');
    expect(fs.readFileSync(path.join(directory, 'uncommitted.diff'), 'utf8')).toContain(
      'interrupted'
    );
    expect(fs.readFileSync(path.join(directory, 'untracked.txt'), 'utf8')).toBe('new.ts\n');
    // 保存现场不清理、不提交用户改动。
    expect(git(cwd, 'rev-list', '--count', 'HEAD')).toBe('1\n');
    expect(git(cwd, 'status', '--porcelain')).toContain('new.ts');
  });
});
