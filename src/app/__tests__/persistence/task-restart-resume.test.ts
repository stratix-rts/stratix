import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { DEFAULT_INSTANCE_ID, type CharacterView } from '../../../core/types';
import {
  createSqliteInstanceDataSource,
  ORPHAN_TASK_INTERRUPT_REASON,
  reconcileOrphanedTasks,
  RESTART_EVIDENCE_GAP_TASK_META_KEY,
  RESTART_RESUME_TASK_META_KEY,
  toCharacterTaskWithRestartResume,
} from '../../services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';
import type { RestartResumeMarker } from '../../services/task-service';
import type { TaskWorkspaceRegistryEntry } from '../../services/task-workspace-lifecycle-node';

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
    sessionId: 'session-1',
    ...patch,
  };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

describe('开机对账 S2：证据齐全转 queued 同 session 待续', () => {
  let root: string;
  let sourceRoot: string;
  let dataDir: string;
  let db: Database;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-restart-resume-'));
    sourceRoot = path.join(root, 'source');
    dataDir = path.join(root, 'data');
    fs.mkdirSync(sourceRoot);
    git(sourceRoot, 'init');
    git(sourceRoot, 'config', 'user.email', 'restart-resume@example.invalid');
    git(sourceRoot, 'config', 'user.name', 'Restart Resume Test');
    fs.writeFileSync(path.join(sourceRoot, 'tracked.txt'), 'initial\n', 'utf8');
    git(sourceRoot, 'add', 'tracked.txt');
    git(sourceRoot, 'commit', '-m', 'initial');
    db = new Database(path.join(root, 'recovery.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function registryEntry(taskId: string, branch = `stratix/${taskId}`): TaskWorkspaceRegistryEntry {
    return {
      taskId,
      sourceRoot,
      directory: path.join(dataDir, 'task-workspaces', taskId, 'worktree'),
      branch,
      baseRef: 'HEAD',
      baseCommit: git(sourceRoot, 'rev-parse', 'HEAD'),
      retainRequested: true,
      state: 'active',
      createdAt: new Date(NOW).toISOString(),
    };
  }

  function writeRegistry(entries: readonly TaskWorkspaceRegistryEntry[]): void {
    const file = path.join(dataDir, 'task-workspaces', 'registry.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({ version: 1, tasks: entries }, null, 2)}\n`, 'utf8');
  }

  function makeWorkspace(taskId = 'task-running'): TaskWorkspaceRegistryEntry {
    const entry = registryEntry(taskId);
    fs.mkdirSync(path.dirname(entry.directory), { recursive: true });
    git(sourceRoot, 'worktree', 'add', '-b', entry.branch, entry.directory);
    writeRegistry([entry]);
    return entry;
  }

  function meta(taskId = 'task-running'): Record<string, any> {
    const row = db.prepare('SELECT task_meta FROM character_tasks WHERE id = ?').get(taskId) as
      | { task_meta?: string | null }
      | undefined;
    return row?.task_meta ? JSON.parse(row.task_meta) as Record<string, any> : {};
  }

  test('三证据齐 ⇒ queued + restartResume + session 保留，未知 task_meta 键不丢，审计日志列 id', async () => {
    const entry = makeWorkspace();
    upsertTask(db, task({ workspace: { baseRef: 'HEAD' } }));
    db.prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?').run(
      JSON.stringify({ ...meta(), custom: { keep: true } }),
      'task-running'
    );
    const lines: string[] = [];

    const result = await reconcileOrphanedTasks(db, {
      resolveCwd: () => entry.directory,
      now: () => NOW,
      logger: (line) => lines.push(line),
      onTaskRequeued: () => undefined,
    });

    expect(result).toEqual({
      reconciled: 0,
      taskIds: [],
      requeued: 1,
      requeuedTaskIds: ['task-running'],
    });
    expect(loadTaskById(db, 'task-running')).toMatchObject({
      status: 'queued',
      output: '',
      startedAt: null,
      endedAt: null,
      sessionId: 'session-1',
    });
    expect(meta()).toMatchObject({
      custom: { keep: true },
      workspace: { baseRef: 'HEAD' },
      [RESTART_RESUME_TASK_META_KEY]: {
        sessionId: 'session-1',
        interruptedAt: NOW,
        workspaceLeaseRef: {
          taskId: 'task-running',
          directory: entry.directory,
          branch: entry.branch,
          baseCommit: entry.baseCommit,
        },
      },
    });
    expect(lines).toEqual([
      '[orphan-reconcile] 转待续 1 条（task-running）',
    ]);
  });

  test('无工作区任务仅凭 session 证据转 queued，不伪造租约引用', async () => {
    upsertTask(db, task({ workspace: undefined }));

    const result = await reconcileOrphanedTasks(db, { now: () => NOW, onTaskRequeued: () => undefined });

    expect(result.requeued).toBe(1);
    expect(loadTaskById(db, 'task-running')?.status).toBe('queued');
    expect(meta()[RESTART_RESUME_TASK_META_KEY]).toEqual({
      sessionId: 'session-1',
      interruptedAt: NOW,
    });
  });

  test('交接未装配 ⇒ 证据齐全也退化为 failed，并写明降级条数', async () => {
    upsertTask(db, task({ workspace: undefined }));
    const lines: string[] = [];

    const result = await reconcileOrphanedTasks(db, {
      now: () => NOW,
      logger: (line) => lines.push(line),
    });

    expect(result).toMatchObject({ reconciled: 1, taskIds: ['task-running'], requeued: 0 });
    expect(loadTaskById(db, 'task-running')).toMatchObject({
      status: 'failed',
      output: expect.stringContaining(ORPHAN_TASK_INTERRUPT_REASON),
      endedAt: NOW,
    });
    expect(lines).toContain('[orphan-reconcile] 交接未装配，1 条退化为 failed（task-running）');
  });

  test('每行转待续后交接一次；回调可水合落库 restartResume 标记', async () => {
    upsertTask(db, task({ workspace: undefined }));
    const handedOff: PersistedTaskRecord[] = [];

    const result = await reconcileOrphanedTasks(db, {
      now: () => NOW,
      onTaskRequeued: (record) => {
        handedOff.push(record);
        expect(toCharacterTaskWithRestartResume(record, db)).toMatchObject({
          status: 'queued',
          restartResume: { sessionId: 'session-1', interruptedAt: NOW },
        });
      },
    });

    expect(result.requeuedTaskIds).toEqual(['task-running']);
    expect(handedOff).toHaveLength(1);
    expect(handedOff[0]).toMatchObject({ id: 'task-running', status: 'queued' });
  });

  test('交接回调同步抛错 / 异步拒绝均自吞，不阻断后续待续行', async () => {
    upsertTask(db, task({ id: 'task-a', workspace: undefined }));
    upsertTask(db, task({ id: 'task-b', workspace: undefined }));
    const lines: string[] = [];

    const result = await reconcileOrphanedTasks(db, {
      now: () => NOW,
      logger: (line) => lines.push(line),
      onTaskRequeued: (record) => {
        if (record.id === 'task-a') throw new Error('sync handoff failed');
        return Promise.reject(new Error('async handoff failed'));
      },
    });
    await Promise.resolve();

    expect(result).toMatchObject({ reconciled: 0, requeued: 2 });
    expect(loadTaskById(db, 'task-a')?.status).toBe('queued');
    expect(loadTaskById(db, 'task-b')?.status).toBe('queued');
    expect(lines).toContain('[orphan-reconcile] 待续交接失败（task-a）：sync handoff failed');
    expect(lines).toContain('[orphan-reconcile] 待续交接失败（task-b）：async handoff failed');
    expect(lines).toContain('[orphan-reconcile] 转待续 2 条（task-a, task-b）');
  });

  test('缺 session ⇒ failed + reconciled_after_restart 前缀 + 人话缺口', async () => {
    upsertTask(db, task({ sessionId: null }));

    const result = await reconcileOrphanedTasks(db, { now: () => NOW });

    expect(result).toMatchObject({ reconciled: 1, taskIds: ['task-running'], requeued: 0 });
    const record = loadTaskById(db, 'task-running');
    expect(record?.status).toBe('failed');
    expect(record?.output).toContain(ORPHAN_TASK_INTERRUPT_REASON);
    expect(meta()[RESTART_EVIDENCE_GAP_TASK_META_KEY]).toEqual({
      interruptedAt: NOW,
      missingEvidence: ['session 缺'],
      note: '续接证据缺口：session 缺',
    });
  });

  test('缺工作区登记 ⇒ failed，写明工作区登记缺', async () => {
    const entry = makeWorkspace();
    writeRegistry([]);
    upsertTask(db, task({ workspace: { baseRef: 'HEAD' } }));

    await reconcileOrphanedTasks(db, { resolveCwd: () => entry.directory, now: () => NOW });

    expect(loadTaskById(db, 'task-running')).toMatchObject({ status: 'failed', endedAt: NOW });
    expect(meta()[RESTART_EVIDENCE_GAP_TASK_META_KEY].note).toContain('工作区登记缺');
  });

  test('实际分支与登记分支不一致 ⇒ failed，写明路径或分支不一致', async () => {
    const entry = makeWorkspace();
    git(entry.directory, 'checkout', '-b', 'stratix/other-branch');
    upsertTask(db, task({ workspace: { baseRef: 'HEAD' } }));

    await reconcileOrphanedTasks(db, { resolveCwd: () => entry.directory, now: () => NOW });

    expect(loadTaskById(db, 'task-running')?.status).toBe('failed');
    expect(meta()[RESTART_EVIDENCE_GAP_TASK_META_KEY].note).toContain('路径或分支不一致');
  });

  test('登记路径不存在 ⇒ failed，写明路径或分支不一致', async () => {
    const entry = makeWorkspace();
    fs.rmSync(entry.directory, { recursive: true, force: true });
    upsertTask(db, task({ workspace: { baseRef: 'HEAD' } }));

    await reconcileOrphanedTasks(db, { resolveCwd: () => entry.directory, now: () => NOW });

    expect(loadTaskById(db, 'task-running')?.status).toBe('failed');
    expect(meta()[RESTART_EVIDENCE_GAP_TASK_META_KEY].note).toContain('路径或分支不一致');
  });

  test('其它 active 条目占用同一分支 ⇒ failed，写明分支被占', async () => {
    const entry = makeWorkspace();
    const other = registryEntry('task-other', entry.branch);
    writeRegistry([entry, { ...other, directory: path.join(root, 'other-worktree') }]);
    upsertTask(db, task({ workspace: { baseRef: 'HEAD' } }));

    await reconcileOrphanedTasks(db, { resolveCwd: () => entry.directory, now: () => NOW });

    expect(loadTaskById(db, 'task-running')?.status).toBe('failed');
    expect(meta()[RESTART_EVIDENCE_GAP_TASK_META_KEY].note).toContain('分支被占（task-other）');
  });

  test('幂等复跑不动 queued；续接轮再次 running 时按原证据重新分流', async () => {
    upsertTask(db, task({ workspace: undefined }));
    await reconcileOrphanedTasks(db, { now: () => NOW, onTaskRequeued: () => undefined });
    const first = meta()[RESTART_RESUME_TASK_META_KEY];

    const repeated = await reconcileOrphanedTasks(db, { now: () => NOW + 1_000 });
    expect(repeated).toEqual({ reconciled: 0, taskIds: [], requeued: 0, requeuedTaskIds: [] });
    expect(meta()[RESTART_RESUME_TASK_META_KEY]).toEqual(first);

    const queued = loadTaskById(db, 'task-running')!;
    upsertTask(db, {
      ...queued,
      status: 'running',
      startedAt: NOW + 2_000,
      sessionId: 'session-2',
    });
    const again = await reconcileOrphanedTasks(db, {
      now: () => NOW + 3_000,
      onTaskRequeued: () => undefined,
    });
    expect(again.requeuedTaskIds).toEqual(['task-running']);
    expect(loadTaskById(db, 'task-running')?.sessionId).toBe('session-2');
    expect(meta()[RESTART_RESUME_TASK_META_KEY]).toEqual({
      sessionId: 'session-2',
      interruptedAt: NOW + 3_000,
    });
  });

  test('旧派单行不带 workspace 时，标准登记路径仍作为工作区证据', async () => {
    const entry = makeWorkspace();
    upsertTask(db, task({ workspace: undefined }));

    await reconcileOrphanedTasks(db, {
      resolveCwd: () => entry.directory,
      now: () => NOW,
      onTaskRequeued: () => undefined,
    });

    expect(loadTaskById(db, 'task-running')?.status).toBe('queued');
    expect(meta()[RESTART_RESUME_TASK_META_KEY].workspaceLeaseRef).toMatchObject({
      directory: entry.directory,
      branch: entry.branch,
    });
  });

  test.each(['启动对账先行', '副本水合先行'])('%s：两条路径结局一致，且只交接一次', async (order) => {
    upsertTask(db, task({ workspace: undefined }));
    const character: CharacterView = {
      id: 'ch-1',
      name: '续接测试',
      persona: '测试',
      level: 1,
      experience: 0,
      agentKind: 'claude-code',
      skinId: null,
      externalSessionId: null,
    };
    const handedOff: string[] = [];
    const onTaskRequeued = (record: PersistedTaskRecord): void => {
      handedOff.push(record.id);
    };
    const source = createSqliteInstanceDataSource(db, {
      characters: () => [character],
      now: () => NOW,
      onTaskRequeued,
    });

    if (order === '启动对账先行') {
      await reconcileOrphanedTasks(db, { now: () => NOW, onTaskRequeued });
      await source.read(DEFAULT_INSTANCE_ID);
    } else {
      await source.read(DEFAULT_INSTANCE_ID);
      await reconcileOrphanedTasks(db, { now: () => NOW, onTaskRequeued });
    }

    expect(loadTaskById(db, 'task-running')).toMatchObject({
      status: 'queued',
      sessionId: 'session-1',
      endedAt: null,
    });
    expect(meta()[RESTART_RESUME_TASK_META_KEY]).toEqual({
      sessionId: 'session-1',
      interruptedAt: NOW,
    });
    expect(handedOff).toEqual(['task-running']);
  });

  test('read() 水合 queued 行时把 restartResume 标记交给既有开机泵', async () => {
    upsertTask(db, task({ workspace: undefined }));
    const character: CharacterView = {
      id: 'ch-1',
      name: '续接测试',
      persona: '测试',
      level: 1,
      experience: 0,
      agentKind: 'claude-code',
      skinId: null,
      externalSessionId: null,
    };
    const source = createSqliteInstanceDataSource(db, {
      characters: () => [character],
      now: () => NOW,
      onTaskRequeued: () => undefined,
    });

    const snapshot = await source.read(DEFAULT_INSTANCE_ID);
    const hydrated = snapshot.tasks[0] as typeof snapshot.tasks[0] & {
      restartResume?: RestartResumeMarker;
    };

    expect(hydrated.status).toBe('queued');
    expect(hydrated.restartResume).toEqual({ sessionId: 'session-1', interruptedAt: NOW });
  });
});
