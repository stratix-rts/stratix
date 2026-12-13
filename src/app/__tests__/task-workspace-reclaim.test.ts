/**
 * task_1797157995728_13：终态工作区回收（判据 + dry-run/执行 + 现场保全 + 读口独立）。
 *
 * 夹具口径：真实 git 仓库 + 真实 worktree + 真实登记处（不 mock 掉被测对象）。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { createStore } from '../../core/store';
import type { TaskStatus } from '../../core/types';
import { Database } from '@/stratix-database/sqlite-adapter';
import { ensureCharacterTasksTable, upsertTask } from '../services/persistence/task-record-dao';
import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import { markTaskEnvelopeRead } from '../services/task-envelope-read';
import { createNodeTaskResultService } from '../services/task-result-node';
import { createNodeTaskWorkspaceLifecycle, readTaskWorkspaceRegistry } from '../services/task-workspace-lifecycle-node';
import {
  executeTaskWorkspaceReclaim,
  planTaskWorkspaceReclaim,
} from '../services/task-workspace-reclaim-node';

const temps: string[] = [];
const DAY_MS = 24 * 60 * 60 * 1000;

async function tempDir(prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
}

async function makeRepo(): Promise<string> {
  const repo = await tempDir('stratix-reclaim-repo-');
  await git(repo, ['init', '-q']);
  await git(repo, ['config', 'user.name', 'Reclaim Test']);
  await git(repo, ['config', 'user.email', 'reclaim@example.invalid']);
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  await git(repo, ['add', 'tracked.txt']);
  await git(repo, ['commit', '-q', '-m', 'base']);
  return repo;
}

interface TaskFixture {
  readonly taskId: string;
  readonly branch: string;
  readonly directory: string;
  readonly headCommit: string;
  readonly artifactDirectory: string | null;
}

/** 建一条真实的工作区：prepare → 改文件 → settle（retain=true ⇒ 工作区留在盘上）。 */
async function prepareTask(
  repo: string,
  dataDir: string,
  taskId: string,
  options: { readonly retain?: boolean } = {}
): Promise<TaskFixture> {
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId,
    sourceCwd: repo,
    workspace: {
      branch: `stratix/${taskId}`,
      ...(options.retain !== undefined ? { retain: options.retain } : {}),
    },
  });
  await fs.writeFile(path.join(lease.cwd, 'change.txt'), '任务产出\n', 'utf8');
  const settled = await lease.settle({ outcome: 'completed', sessionLog: '会话日志\n' });
  const entry = (await readTaskWorkspaceRegistry(dataDir)).find((item) => item.taskId === taskId);
  return {
    taskId,
    branch: lease.branch,
    directory: lease.cwd,
    headCommit: settled.headCommit,
    artifactDirectory: entry?.artifactDirectory ?? null,
  };
}

function statuses(map: Record<string, TaskStatus>): (taskId: string) => TaskStatus | undefined {
  return (taskId) => map[taskId];
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) =>
    fs.rm(directory, { recursive: true, force: true })
  ));
});

describe('终态工作区回收', () => {
  it('终态 + 信封已读 + 分支未合并 ⇒ 只删工作区，分支与现场保存物都留着', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_unmerged');
    await prepareTask(repo, dataDir, 'task_retained', { retain: true });
    await markTaskEnvelopeRead(dataDir, fixture.taskId);
    await markTaskEnvelopeRead(dataDir, 'task_retained');

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_unmerged: 'completed', task_retained: 'completed' }),
    });

    expect(report.reclaimed).toBe(1);
    expect(report.branchesDeleted).toBe(0);
    expect(report.items[0]).toMatchObject({
      taskId: 'task_unmerged',
      action: 'reclaim_workspace',
      merged: false,
      executed: true,
    });
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    // 分支还在（未合并 ⇒ 成果留着）。
    await expect(git(repo, ['rev-parse', fixture.branch])).resolves.toBe(fixture.headCommit);
    // 现场保存物还在 task-artifacts/<taskId>/ 下。
    const artifactDirectory = path.join(dataDir, 'task-artifacts', 'task_unmerged');
    await expect(fs.readFile(path.join(artifactDirectory, 'workspace.diff'), 'utf8')).resolves.toContain('change.txt');
    await expect(fs.readFile(path.join(artifactDirectory, 'session.log'), 'utf8')).resolves.toContain('会话日志');
    // 只剪成功回收的条目；显式保留的工作区仍留在登记处。
    expect(await readTaskWorkspaceRegistry(dataDir)).toEqual([
      expect.objectContaining({ taskId: 'task_retained', state: 'retained' }),
    ]);
  });

  it('终态 + 信封已读 + 分支已合并进 base ⇒ 连分支一起删', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_merged');
    await markTaskEnvelopeRead(dataDir, fixture.taskId);
    await git(repo, ['merge', '--ff-only', fixture.branch]);

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_merged: 'completed' }),
    });

    expect(report.items[0]).toMatchObject({
      action: 'reclaim_workspace_and_branch',
      merged: true,
      executed: true,
    });
    expect(report.branchesDeleted).toBe(1);
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(git(repo, ['rev-parse', '--verify', fixture.branch])).rejects.toBeTruthy();
    expect(await readTaskWorkspaceRegistry(dataDir)).toEqual([]);
  });

  it('显式 retain ⇒ 永不被回收', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_retained', { retain: true });
    await markTaskEnvelopeRead(dataDir, fixture.taskId);

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_retained: 'completed' }),
    });

    expect(report.items[0]).toMatchObject({
      action: 'skip',
      reason: 'retain_requested',
      retainExplicit: true,
    });
    expect(report.reclaimed).toBe(0);
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
    await expect(git(repo, ['rev-parse', fixture.branch])).resolves.toBe(fixture.headCommit);
  });

  it('缺省 retain（未显式保留）⇒ 终态且信封已读 ⇒ 回收', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_default_retain');
    await markTaskEnvelopeRead(dataDir, fixture.taskId);

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_default_retain: 'completed' }),
    });

    expect(report.items[0]).toMatchObject({ action: 'reclaim_workspace', retainExplicit: false });
    expect(report.reclaimed).toBe(1);
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('信封未读且未超保留期 ⇒ 跳过（不提前清掉还没人验收的现场）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_unread');

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_unread: 'completed' }),
    });

    expect(report.items[0]).toMatchObject({
      action: 'skip',
      reason: 'envelope_not_read',
      envelopeRead: false,
      retentionExpired: false,
    });
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
  });

  it('信封未读但已超保留期 ⇒ 照样回收', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_expired');

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_expired: 'completed' }),
      now: () => Date.now() + 8 * DAY_MS,
    });

    expect(report.items[0]).toMatchObject({
      action: 'reclaim_workspace',
      envelopeRead: false,
      retentionExpired: true,
    });
    expect(report.reclaimed).toBe(1);
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each<TaskStatus>(['running', 'queued', 'awaiting_approval'])(
    '非终态 %s ⇒ 跳过',
    async (status) => {
      const repo = await makeRepo();
      const dataDir = await tempDir('stratix-reclaim-data-');
      const fixture = await prepareTask(repo, dataDir, `task_${status}`);
      await markTaskEnvelopeRead(dataDir, fixture.taskId);

      const report = await executeTaskWorkspaceReclaim({
        dataDir,
        getTaskStatus: statuses({ [`task_${status}`]: status }),
      });

      expect(report.items[0]).toMatchObject({ action: 'skip', reason: 'task_not_terminal' });
      await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
    }
  );

  it('任务查不到 ⇒ 跳过（不凭登记处的 outcome 猜终态）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_missing');
    await markTaskEnvelopeRead(dataDir, fixture.taskId);

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: () => undefined,
    });

    expect(report.items[0]).toMatchObject({ action: 'skip', reason: 'task_not_found' });
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
  });

  it('在途租约 ⇒ 跳过', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_leased');
    await markTaskEnvelopeRead(dataDir, fixture.taskId);

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_leased: 'completed' }),
      hasActiveLease: () => true,
    });

    expect(report.items[0]).toMatchObject({ action: 'skip', reason: 'active_lease' });
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
  });

  it('dry-run 只列清单，一个字节都不动；清单与真执行逐条一致', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_dryrun');
    await markTaskEnvelopeRead(dataDir, fixture.taskId);

    const plan = await planTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_dryrun: 'completed' }),
    });

    expect(plan.mode).toBe('dry-run');
    expect(plan.items[0]).toMatchObject({ action: 'reclaim_workspace', merged: false });
    // dry-run 没删任何东西。
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
    await expect(git(repo, ['rev-parse', fixture.branch])).resolves.toBe(fixture.headCommit);
    expect((await readTaskWorkspaceRegistry(dataDir))[0]?.state).toBe('retained');

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_dryrun: 'completed' }),
    });

    const shape = (items: readonly { taskId: string; action: string; reason: string; merged: boolean | null }[]) =>
      items.map((item) => [item.taskId, item.action, item.reason, item.merged]);
    expect(shape(report.items)).toEqual(shape(plan.items));
  });

  it('回收后读口照样返回完整信封与 workspace.diff（读口不依赖工作区存在）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_readback');

    const db = new Database(path.join(dataDir, 'tasks.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
    upsertTask(db, {
      id: 'task_readback',
      characterId: 'ch_1',
      prompt: '回收后还要读得到结果',
      status: 'completed',
      output: '产出\nTests: 1 passed\n',
      createdAt: 1000,
      startedAt: 1001,
      endedAt: 1002,
      instanceId: 'wsp_a',
    });
    const service = createNodeTaskResultService({ db, dataDir, store: createStore() });

    // 先读一次结果（读口会记「信封已被读走」）—— 这正是回收的前置条件之一。
    const before = await service.get('task_readback');
    expect(before?.status).toBe('completed');

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_readback: 'completed' }),
    });
    expect(report.reclaimed).toBe(1);
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });

    const envelope = await service.get('task_readback');
    expect(envelope).toMatchObject({ taskId: 'task_readback', status: 'completed' });
    expect(envelope?.changes.files.map((file) => file.path)).toContain('change.txt');
    expect(envelope?.artifacts.diffPath).toBe(
      path.join(dataDir, 'task-artifacts', 'task_readback', 'workspace.diff')
    );
    await expect(
      fs.readFile(envelope!.artifacts.diffPath!, 'utf8')
    ).resolves.toContain('change.txt');
    db.close();
  });

  it('目录形状不合规 ⇒ 跳过且不删（登记损坏也不删根外目录）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_unsafe');
    await markTaskEnvelopeRead(dataDir, fixture.taskId);

    // 把登记里的目录改成托管根之外的形状。
    const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
    const registry = JSON.parse(await fs.readFile(registryPath, 'utf8')) as {
      tasks: Array<{ taskId: string; directory: string }>;
    };
    const stray = path.join(dataDir, 'stray-workspace');
    await fs.mkdir(stray, { recursive: true });
    await fs.writeFile(path.join(stray, 'keep.txt'), '别删\n', 'utf8');
    const entry = registry.tasks.find((item) => item.taskId === 'task_unsafe');
    if (entry) entry.directory = stray;
    await fs.writeFile(registryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_unsafe: 'completed' }),
    });

    expect(report.items[0]).toMatchObject({ action: 'skip', reason: 'unsafe_directory' });
    await expect(fs.readFile(path.join(stray, 'keep.txt'), 'utf8')).resolves.toBe('别删\n');
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
  });

  it('重复执行幂等：第二次不再重复回收', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_idempotent');
    await markTaskEnvelopeRead(dataDir, fixture.taskId);
    const input = {
      dataDir,
      getTaskStatus: statuses({ task_idempotent: 'completed' }),
    };

    const first = await executeTaskWorkspaceReclaim(input);
    const second = await executeTaskWorkspaceReclaim(input);

    expect(first.reclaimed).toBe(1);
    expect(second.reclaimed).toBe(0);
    expect(second.items).toEqual([]);
    expect(await readTaskWorkspaceRegistry(dataDir)).toEqual([]);
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('分支被别的活工作区占着 ⇒ 分支留着（只删已合并的、没被占着的那个）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-reclaim-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_shared_branch');
    await markTaskEnvelopeRead(dataDir, fixture.taskId);
    await git(repo, ['merge', '--ff-only', fixture.branch]);

    // 工作区被搬走了（登记还指着旧路径）⇒ 那个分支如今被**活着的**工作区占着。
    const moved = path.join(dataDir, 'moved-workspace');
    await git(repo, ['worktree', 'move', fixture.directory, moved]);

    const report = await executeTaskWorkspaceReclaim({
      dataDir,
      getTaskStatus: statuses({ task_shared_branch: 'completed' }),
    });

    expect(report.items[0]).toMatchObject({ action: 'skip', reason: 'branch_not_merged' });
    expect(report.branchesDeleted).toBe(0);
    await expect(git(repo, ['rev-parse', fixture.branch])).resolves.toBe(fixture.headCommit);
  });
});
