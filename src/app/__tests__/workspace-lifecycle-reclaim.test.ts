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
import { runWorkspaceLifecycleSweep } from '../services/workspace-lifecycle-sweep';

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

/**
 * 建一条**纯失败**工作区：prepare → 什么都不改 → settle。
 *
 * why 夹具要这么干净：收尾快照只在**有暂存改动**时才造 WIP 提交 ⇒ 没有改动就没有提交
 *   ⇒ git status 干净、HEAD == 基点 —— 这正是矩阵里「纯失败」那一档。
 */
async function preparePureFailure(repo: string, dataDir: string, taskId: string): Promise<TaskFixture> {
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({
    taskId,
    sourceCwd: repo,
    workspace: { branch: `stratix/${taskId}` },
  });
  await lease.settle({ outcome: 'failed', sessionLog: '会话日志\n' });
  return { taskId, branch: lease.branch, directory: lease.cwd };
}

/** 建一条**交付已合并**的工作区：prepare → 改文件 → settle → 把任务分支并回 base。 */
async function prepareMergedTask(repo: string, dataDir: string, taskId: string): Promise<TaskFixture> {
  const fixture = await prepareTask(repo, dataDir, taskId);
  const baseBranch = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  await git(repo, ['checkout', '-q', baseBranch]);
  await git(repo, ['merge', '--no-ff', '-q', '-m', 'merge delivery', fixture.branch]);
  return fixture;
}

/** 把登记条目的时刻往前挪（模拟「返修窗口已过」）。 */
async function ageEntry(dataDir: string, taskId: string, hours: number): Promise<void> {
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const raw = JSON.parse(await fs.readFile(registryPath, 'utf8')) as {
    tasks: Array<{ taskId: string; endedAt?: string; createdAt?: string }>;
  };
  const stamp = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  for (const task of raw.tasks) {
    if (task.taskId !== taskId) continue;
    task.endedAt = stamp;
    task.createdAt = stamp;
  }
  await fs.writeFile(registryPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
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

  it('failed 且验尸信息未入库 ⇒ 不回收（验尸窗口内不抢删现场）；验尸入库后留有 WIP ⇒ 进返修窗口', async () => {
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
    const inWindow = await port.reclaimOnTerminal({
      taskId: 'task_failed',
      trigger: 'failed',
      postMortemRequired: true,
    });
    // 终态矩阵（@since task_1798117036118_55）：留有 WIP 的失败进**返修窗口**
    //   —— 窗口内 R2 可复用同一 worktree 继承现场接着干 ⇒ 不删。
    expect(inWindow).toMatchObject({ action: 'defer', reason: 'rework_window', reclaimed: false });
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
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
      // 压力口显式钉死：缺省读真机 PSI ⇒ 忙的机器上这条断言会飘。
      isHostIoPressure: () => false,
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

/**
 * 终态矩阵（@since task_1798117036118_55 · owner 定稿）：
 *   done（completed）⇒ 交付合并后立即回收（worktree + 分支都删）；
 *   cancelled ⇒ 立即回收永不复用；
 *   failed 无 WIP ⇒ 纯失败立即回收；
 *   failed 有 WIP ⇒ 返修窗口内保留（可配），超窗无人接 ⇒ 回收（分支保留、WIP 不丢）。
 */
describe('终态矩阵（done / cancelled / failed 纯失败 / failed 有 WIP / failed 超窗）', () => {
  it('done（completed）：交付已合并 ⇒ 立即回收（工作区 + 分支都删）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareMergedTask(repo, dataDir, 'task_done');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_done: 'completed' }),
      isMissionWrappedUp: () => true,
    });

    const outcome = await port.reclaimOnTerminal({ taskId: 'task_done', trigger: 'completed' });

    expect(outcome).toMatchObject({ action: 'reclaim_workspace_and_branch', reclaimed: true });
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    // 已合并 ⇒ 分支一并删（没丢东西：提交已经在 base 上）。
    expect(await git(repo, ['branch', '--list', fixture.branch])).toBe('');
    expect(await readTaskWorkspaceRegistry(dataDir)).toEqual([]);
  });

  it('cancelled：立即回收永不复用（工作区删；分支未合并 ⇒ 保留，WIP 不丢）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_cancelled_matrix');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_cancelled_matrix: 'cancelled' }),
    });

    const outcome = await port.reclaimOnTerminal({
      taskId: 'task_cancelled_matrix',
      trigger: 'cancelled',
    });

    expect(outcome).toMatchObject({ action: 'reclaim_workspace', reclaimed: true });
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    // 防误删钉：分支未合并 ⇒ 保留；工作区没了 ⇒ 这份现场不会被复用。
    expect(await git(repo, ['branch', '--list', fixture.branch])).toContain(fixture.branch);
    // 现场保存物先落盘（读口不依赖工作区存在）。
    await expect(
      fs.readFile(
        path.join(dataDir, 'task-artifacts', 'task_cancelled_matrix', 'workspace.diff'),
        'utf8'
      )
    ).resolves.toContain('change.txt');
  });

  it('failed 纯失败（status 干净 + 无 WIP commit）⇒ 立即回收', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await preparePureFailure(repo, dataDir, 'task_failed_pure');
    // 夹具前置：工作区真的干净（status 空、HEAD == 基点）⇒ 纯失败这一档成立。
    expect(await git(fixture.directory, ['status', '--porcelain'])).toBe('');

    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_failed_pure: 'failed' }),
    });

    const outcome = await port.reclaimOnTerminal({ taskId: 'task_failed_pure', trigger: 'failed' });

    expect(outcome.reclaimed).toBe(true);
    expect(outcome.action).toMatch(/^reclaim_workspace/);
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('failed 有 WIP：返修窗口内保留现场（R2 可复用同一 worktree 继承现场）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_failed_wip');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_failed_wip: 'failed' }),
    });

    const outcome = await port.reclaimOnTerminal({ taskId: 'task_failed_wip', trigger: 'failed' });

    expect(outcome).toMatchObject({ action: 'defer', reason: 'rework_window', reclaimed: false });
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
    // 分支与现场都还在（R2 接着干的入口）。
    expect(await git(repo, ['branch', '--list', fixture.branch])).toContain(fixture.branch);
  });

  it('failed 有 WIP 且超窗 ⇒ 回收（只删工作区，分支保留、WIP commit 不丢）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_failed_expired');
    await ageEntry(dataDir, 'task_failed_expired', 48); // 48h > 缺省 24h 返修窗口
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_failed_expired: 'failed' }),
    });

    const outcome = await port.reclaimOnTerminal({ taskId: 'task_failed_expired', trigger: 'failed' });

    expect(outcome).toMatchObject({ action: 'reclaim_workspace', reclaimed: true });
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    // 分支保留 ⇒ WIP commit 不丢（内容还在分支上）。
    expect(await git(repo, ['branch', '--list', fixture.branch])).toContain(fixture.branch);
    await expect(git(repo, ['show', `${fixture.branch}:change.txt`])).resolves.toContain('任务产出');
  });

  it('返修窗口可配：reworkWindowHours=0 ⇒ 窗口立刻过期（有 WIP 也回收）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_failed_cfg');
    await fs.writeFile(
      path.join(dataDir, 'workspace-gc.json'),
      `${JSON.stringify({ retainDays: 7, maxTotalGb: 50, reworkWindowHours: 0 })}\n`,
      'utf8'
    );
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_failed_cfg: 'failed' }),
    });

    const outcome = await port.reclaimOnTerminal({ taskId: 'task_failed_cfg', trigger: 'failed' });

    expect(outcome).toMatchObject({ action: 'reclaim_workspace', reclaimed: true });
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('awaiting_review / question 的编组 ⇒ 保留现场给复核', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_review');
    let phase = 'awaiting_review';
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_review: 'failed' }),
      getMissionPhase: () => phase,
    });

    const reviewed = await port.reclaimOnTerminal({ taskId: 'task_review', trigger: 'failed' });
    expect(reviewed).toMatchObject({
      action: 'defer',
      reason: 'mission_phase_review',
      reclaimed: false,
    });
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();

    phase = 'question';
    const asked = await port.reclaimOnTerminal({ taskId: 'task_review', trigger: 'failed' });
    expect(asked).toMatchObject({ action: 'defer', reason: 'mission_phase_review' });
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
  });
});

/**
 * IO-defer 反转（@since task_1798117036118_55）：
 *   宿主 IO 压力下 **terminal 态回收照跑**（回收恰是减压手段），
 *   只有非终态的回收才 defer（现场还在办，让一步）。
 */
describe('IO-defer 反转（宿主 IO 压力）', () => {
  it('压力开 + 终态 ⇒ 回收照跑（不 defer）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_pressure_terminal');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_pressure_terminal: 'completed' }),
      isHostIoPressure: () => true,
    });

    const outcome = await port.reclaimOnTerminal({
      taskId: 'task_pressure_terminal',
      trigger: 'completed',
    });

    expect(outcome.reclaimed).toBe(true);
    await expect(fs.stat(fixture.directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('压力开 + 非终态 ⇒ defer（现场还在办，让一步）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_pressure_running');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_pressure_running: 'running' }),
      isHostIoPressure: () => true,
    });

    const outcome = await port.reclaimOnTerminal({
      taskId: 'task_pressure_running',
      trigger: 'completed',
    });

    expect(outcome).toMatchObject({ action: 'defer', reason: 'io_pressure', reclaimed: false });
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
  });

  it('压力关 + 非终态 ⇒ 照旧 skip（既有口径不变）', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const fixture = await prepareTask(repo, dataDir, 'task_no_pressure');
    const port = createNodeWorkspaceLifecycleReclaim({
      dataDir,
      getTaskStatus: statuses({ task_no_pressure: 'running' }),
      isHostIoPressure: () => false,
    });

    const outcome = await port.reclaimOnTerminal({ taskId: 'task_no_pressure', trigger: 'completed' });

    expect(outcome).toMatchObject({ action: 'skip', reason: 'task_not_terminal', reclaimed: false });
    await expect(fs.stat(fixture.directory)).resolves.toBeTruthy();
  });
});

/**
 * 一轮「对账 + 回收」执行器（@since task_1798117036118_55）：
 *   对账（三方一致判据）→ 终态矩阵回收 → 前后盘面数字，一条命令走完。
 */
describe('一轮对账 + 回收（sweep 执行器）', () => {
  it('cancelled ⇒ 回收；failed 有 WIP ⇒ 保护；running ⇒ 不碰；前后盘面数字对得上', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-lifecycle-data-');
    const cancelled = await prepareTask(repo, dataDir, 'task_sweep_cancelled');
    const failed = await prepareTask(repo, dataDir, 'task_sweep_failed');
    const running = await prepareTask(repo, dataDir, 'task_sweep_running');

    const report = await runWorkspaceLifecycleSweep({
      dataDir,
      facts: {
        taskStatus: (taskId) =>
          taskId === 'task_sweep_cancelled'
            ? 'cancelled'
            : taskId === 'task_sweep_failed'
              ? 'failed'
              : taskId === 'task_sweep_running'
                ? 'running'
                : null,
      },
    });

    // 回收轮：cancelled 收了；failed（有 WIP）受保护；running 不碰。
    expect(report.reclaimed.map((item) => item.taskId)).toEqual(['task_sweep_cancelled']);
    expect(report.protected).toContain('task_sweep_failed');
    // 盘面：3 → 2。
    expect(report.before.liveWorkspaces).toBe(3);
    expect(report.after.liveWorkspaces).toBe(2);
    await expect(fs.stat(cancelled.directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(failed.directory)).resolves.toBeTruthy();
    await expect(fs.stat(running.directory)).resolves.toBeTruthy();
    // 对账：判不到进程存活就当还活着 ⇒ 在途那条**不被判死**（宁可少判死不可误判）。
    expect(report.reconcile.deaths.map((item) => item.taskId)).not.toContain('task_sweep_running');
  });
});
