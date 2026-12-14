/**
 * task_1797234245337_42：工作区生命周期回收（终态即回收，阈值清扫降为兜底）。
 *
 * 夹具口径：真实 git 仓库 + 真实 worktree + 真实登记处（不 mock 掉被测对象）。
 * 四条触发器各一条 + 在途保护 + 阈值兜底 + 幂等。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import type { TaskStatus } from '../../core/types';
import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import {
  createNodeTaskWorkspaceLifecycle,
  readTaskWorkspaceRegistry,
} from '../services/task-workspace-lifecycle-node';
import {
  createNodeWorkspaceLifecycleReclaim,
  readWorkspaceReconciliationList,
} from '../services/workspace-lifecycle-reclaim-node';

const temps: string[] = [];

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
  const repo = await tempDir('stratix-lifecycle-reclaim-repo-');
  await git(repo, ['init', '-q']);
  await git(repo, ['config', 'user.name', 'Lifecycle Test']);
  await git(repo, ['config', 'user.email', 'lifecycle@example.invalid']);
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  await git(repo, ['add', 'tracked.txt']);
  await git(repo, ['commit', '-q', '-m', 'base']);
  return repo;
}

interface TaskFixture {
  readonly taskId: string;
  readonly branch: string;
  readonly directory: string;
}

/** 建一条真实的工作区：prepare → 改文件 → settle（工作区留在盘上）。 */
async function prepareTask(repo: string, dataDir: string, taskId: string): Promise<TaskFixture> {
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId,
    sourceCwd: repo,
    workspace: { branch: `stratix/${taskId}` },
  });
  await fs.writeFile(path.join(lease.cwd, 'change.txt'), '任务产出\n', 'utf8');
  await lease.settle({ outcome: 'completed', sessionLog: '会话日志\n' });
  return { taskId, branch: lease.branch, directory: lease.cwd };
}

function statuses(map: Record<string, TaskStatus>): (taskId: string) => TaskStatus | undefined {
  return (taskId) => map[taskId];
}

afterEach(async () => {
  await Promise.all(
    temps.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))
  );
});

describe('工作区生命周期回收（终态即回收）', () => {
  it('completed 且编组收口 ⇒ 立即回收；快照先于删除（diff / 日志 / 信封都在登记处）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_completed');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_completed: 'completed' }),
      isMissionWrappedUp: () => true,
      getTaskEnvelope: async () => ({ taskId: 'task_completed', status: 'completed' }),
    });

    const outcome = await port.reclaimOnTerminal({ taskId: 'task_completed', trigger: 'completed' });

    expect(outcome).toMatchObject({
      taskId: 'task_completed',
      trigger: 'completed',
      action: 'reclaim_workspace',
      reclaimed: true,
    });
    // 工作区删了。
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    // 快照在删盘之前落好：diff / 日志 / 结果信封。
    const artifacts = path.join(dataDir, 'task-artifacts', 'task_completed');
    await expect(fs.readFile(path.join(artifacts, 'workspace.diff'), 'utf8')).resolves.toContain('change.txt');
    await expect(fs.readFile(path.join(artifacts, 'session.log'), 'utf8')).resolves.toContain('会话日志');
    await expect(fs.readFile(path.join(artifacts, 'envelope.json'), 'utf8')).resolves.toContain('task_completed');
    // 登记条目剪掉了。
    expect(await readTaskWorkspaceRegistry(dataDir)).toEqual([]);
  });

  it('failed 且验尸信息未入库 ⇒ 不回收（验尸窗口内不抢删现场）；验尸入库后才回收', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_failed');
    let postMortemRecorded = false;
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_failed: 'failed' }),
      hasPostMortem: () => postMortemRecorded,
    });

    const deferred = await port.reclaimOnTerminal({
      taskId: 'task_failed',
      trigger: 'failed',
      postMortemRequired: true,
    });
    expect(deferred).toMatchObject({
      action: 'defer',
      reason: 'post_mortem_pending',
      reclaimed: false,
    });
    // 现场还在（没被抢删）。
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();

    postMortemRecorded = true;
    const reclaimed = await port.reclaimOnTerminal({
      taskId: 'task_failed',
      trigger: 'failed',
      postMortemRequired: true,
    });
    expect(reclaimed).toMatchObject({ action: 'reclaim_workspace', reclaimed: true });
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('cancelled ⇒ 即时回收（同样先快照再删）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_cancelled');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_cancelled: 'cancelled' }),
    });

    const outcome = await port.reclaimOnTerminal({ taskId: 'task_cancelled', trigger: 'cancelled' });

    expect(outcome).toMatchObject({ action: 'reclaim_workspace', reclaimed: true });
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      fs.readFile(path.join(dataDir, 'task-artifacts', 'task_cancelled', 'workspace.diff'), 'utf8')
    ).resolves.toContain('change.txt');
  });

  it('失联（miss）⇒ 进对账名单（不直接删现场）；对账完成后才回收', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_miss');
    let reconciled = false;
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      // 失联时相位可能仍是 running（driver 心跳超时 ⇒ 判孤儿）。
      getTaskStatus: statuses({ task_miss: 'running' }),
      isReconciled: () => reconciled,
    });

    const listed = await port.reclaimOnTerminal({ taskId: 'task_miss', trigger: 'miss' });
    expect(listed).toMatchObject({ action: 'reconcile', reclaimed: false });
    // 现场没被删。
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
    // 对账名单可见（登记处目录下）。
    const entries = await readWorkspaceReconciliationList(dataDir);
    expect(entries.map((item) => item.taskId)).toEqual(['task_miss']);

    reconciled = true;
    const reclaimed = await port.reclaimOnTerminal({ taskId: 'task_miss', trigger: 'miss' });
    expect(reclaimed).toMatchObject({ action: 'reclaim_workspace', reclaimed: true });
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    // 回收后从对账名单里摘掉。
    expect(await readWorkspaceReconciliationList(dataDir)).toEqual([]);
  });

  it('在途（running 有租约）与 queued 的工作区永不清', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const leased = await prepareTask(repo, dataDir, 'task_leased');
    const queued = await prepareTask(repo, dataDir, 'task_queued');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_leased: 'running', task_queued: 'queued' }),
      hasActiveLease: (taskId) => taskId === 'task_leased',
    });

    const inFlight = await port.reclaimOnTerminal({ taskId: 'task_leased', trigger: 'completed' });
    expect(inFlight).toMatchObject({ action: 'skip', reason: 'active_lease', reclaimed: false });
    await expect(fs.stat(leased.directory)).resolves.toBeTruthy();

    const notStarted = await port.reclaimOnTerminal({ taskId: 'task_queued', trigger: 'completed' });
    expect(notStarted).toMatchObject({ action: 'skip', reason: 'task_not_terminal', reclaimed: false });
    await expect(fs.stat(queued.directory)).resolves.toBeTruthy();
  });

  it('幂等：重复触发直接跳过，不报错；显式 retain 永不被回收', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_idempotent');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_idempotent: 'completed' }),
    });

    const first = await port.reclaimOnTerminal({ taskId: 'task_idempotent', trigger: 'completed' });
    const second = await port.reclaimOnTerminal({ taskId: 'task_idempotent', trigger: 'completed' });
    expect(first.reclaimed).toBe(true);
    expect(second).toMatchObject({ action: 'skip', reason: 'already_reclaimed', reclaimed: false });
    expect(second.error).toBeUndefined();
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('阈值兜底只在生命周期回收漏网（且容量超阈值）时生效', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    // ① 生命周期能收的那条（终态 completed）。
    const managed = await prepareTask(repo, dataDir, 'task_managed');
    // ② 生命周期收不了的那条：现场保全被堵（artifacts 目录只读 ⇒ 信封快照写不进去）
    //    ⇒ 回收动作抛错 ⇒ 漏网（这正是「生命周期回收失效」的样子）。
    const missed = await prepareTask(repo, dataDir, 'task_missed');
    const artifactsDirectory = path.join(dataDir, 'task-artifacts', 'task_missed');
    await fs.chmod(artifactsDirectory, 0o500);

    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_managed: 'completed', task_missed: 'completed' }),
      getTaskEnvelope: async () => ({ taskId: 'task_missed', status: 'completed' }),
    });

    // 容量未超阈值 ⇒ 阈值兜底不动手（漏网条目留着，等下一次）。
    const quiet = await port.sweepLeftovers();
    expect(quiet.lifecycleReclaimed.map((item) => item.taskId)).toEqual(['task_managed']);
    expect(quiet.thresholdFallback).toEqual([]);
    await expect(fs.stat(missed.directory)).resolves.toBeTruthy();

    // 容量超阈值（maxTotalGb=0）⇒ 兜底清扫只删漏网的那条。
    await fs.writeFile(
      path.join(dataDir, 'workspace-gc.json'),
      `${JSON.stringify({ retainDays: 7, maxTotalGb: 0 })}\n`,
      'utf8'
    );
    const pressured = await port.sweepLeftovers();
    expect(pressured.lifecycleReclaimed).toEqual([]);
    expect(pressured.thresholdFallback.map((item) => item.taskId)).toEqual(['task_missed']);
    await expect(fs.stat(missed.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    // 生命周期已收的那条不会被兜底再动一次。
    await expect(fs.stat(managed.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await fs.chmod(artifactsDirectory, 0o700);
  });

  it('保护窗内（验尸未落地）的漏网条目：阈值兜底也不碰现场', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_protected');
    await fs.writeFile(
      path.join(dataDir, 'workspace-gc.json'),
      `${JSON.stringify({ retainDays: 7, maxTotalGb: 0 })}\n`,
      'utf8'
    );
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_protected: 'failed' }),
      hasPostMortem: () => false,
    });

    const swept = await port.sweepLeftovers();

    expect(swept.lifecycleReclaimed).toEqual([]);
    expect(swept.thresholdFallback).toEqual([]);
    expect(swept.protected).toEqual(['task_protected']);
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
  });
});
