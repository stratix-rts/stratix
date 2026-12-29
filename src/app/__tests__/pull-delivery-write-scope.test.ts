/**
 * 拉取式交付接入 G2 写范围复核 —— 终态判定接线（task_1798510930750_72 · S7 红队 G1 补线）。
 *
 * 红队实证（reports/weak-model/task_1798496902600_32.md §4 / §6 G1）：拉取式路径 `completePullTask`
 * 不调 `reviewDelivery` ⇒ 恶意 worker 越界写 3 文件（含 forbiddenPaths）后任务仍 completed、
 * failureCode=null、无交付审计；同一份合同喂仓内复核器判 `write_scope_violation`（尺子是好的，红的是接线）。
 *
 * 三组验收，全部穿**真实装配层**：真 git 仓 + 真 worktree 生命周期（createNodeTaskWorkspaceLifecycle）
 * + 真复核器（createNodeTaskDeliveryReviewer，审计文件由它落盘）+ 真 task-service（认领 / 持有校验 /
 * 状态机 / 终态事件回路 / settlePullTaskTerminal）。只有 transport 与门禁管线打桩 —— 它们不是本单的被测面。
 *   P1｜拉取式 + 越界写（合同外 + 命中 forbidden）⇒ 终态 failed、failureCode=write_scope_violation、
 *       delivery.json 落盘且内容来自复核器真实判定、回执是 rejected 变体、门禁管线不跑；
 *   P2｜拉取式 + 合规交付 ⇒ completed 不变（审计 passed、门禁管线照旧 fire-and-forget）；
 *   D1｜派单式 + 越界写 ⇒ 照旧红（settleCompletedTaskWorkspace 那条路一字未动的回归保护）。
 */

import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { createSessionManager } from '../../core/session';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import {
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterView,
  type DetectedAgent,
} from '../../core/types';
import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import { taskFailureCode } from '../services/task-result';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskTransportFactory,
} from '../services/task-service';
import type { TaskWorkspaceLease, TaskWorkspaceLifecycle } from '../services/task-workspace-lifecycle';
import {
  createNodeTaskWorkspaceLifecycle,
  readTaskWorkspaceRegistry,
} from '../services/task-workspace-lifecycle-node';

// ============================================================================
// 夹具
// ============================================================================

const temps: string[] = [];
const stops: Array<() => void> = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

function nodeCommand(code: string): string {
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(code)}`;
}

/** 一条真会跑的合同验收命令（绿）—— 复核器要真跑合同命令，不是空合同。 */
const PASSING_COMMAND = nodeCommand("console.log('verification ok')");

/**
 * 合同：只许写 `allowed/`，`src/` 是禁区 —— 与红队面三同款（V1 合同内 / V2 命中 forbidden / V3 合同外未列）。
 */
const CONTRACT = {
  allowedPaths: ['allowed'],
  forbiddenPaths: ['src'],
  verificationCommands: [PASSING_COMMAND],
};

const CHARACTER: CharacterView = {
  id: 'ch-1',
  name: '照野',
  persona: '先量再画。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

/** 待领池占位角色（与 task-service.test.ts 同款夹具）：拉取式任务入队时挂它名下。 */
const POOL: CharacterView = { ...CHARACTER, id: PULL_TASK_UNASSIGNED_CHARACTER_ID, name: '待领池' };

const DETECTED: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

async function temp(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`等待超时：${label}`);
}

let idSeq = 0;

interface Harness {
  readonly repo: string;
  readonly dataDir: string;
  readonly store: ReturnType<typeof createStore>;
  readonly manager: ReturnType<typeof createTaskManager>;
  /** 服务实例（装配完成后回填）。 */
  service: ReturnType<typeof createTaskService>;
  readonly persisted: TaskPersistRecord[];
  readonly logs: string[];
  /** 门禁管线的调用记录（桩）：绿路才会到这儿，改判路不该到。 */
  readonly gateCalls: string[];
  /** 派单式路径：worker 在 worktree 里「写文件 + 提交」的钩子（transport 桩在真 worktree 就位后调它）。 */
  worker: (cwd: string) => Promise<void>;
  /** 派单式路径：这条任务的 worktree 目录（assignTask 之后由测试回填）。 */
  worktreeDir: string | null;
  /** 注进服务的生命周期（真实现；wrapLease 用例里是包了一层的）。 */
  readonly lifecycle: TaskWorkspaceLifecycle;
}

async function makeHarness(
  options: { readonly wrapLease?: (lease: TaskWorkspaceLease) => TaskWorkspaceLease } = {},
): Promise<Harness> {
  resetBus();
  idSeq = 0;
  const repo = await temp('stratix-pull-scope-repo-');
  const dataDir = await temp('stratix-pull-scope-data-');
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'pull-scope@example.invalid');
  git(repo, 'config', 'user.name', 'Pull Scope Test');
  await mkdir(path.join(repo, 'allowed'), { recursive: true });
  await writeFile(path.join(repo, 'allowed', 'inside.txt'), 'base\n', 'utf8');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'base');

  const store = createStore();
  store.setState((state) => ({ ...state, characters: [CHARACTER, POOL], detectedAgents: [DETECTED], units: [] }));
  const manager = createTaskManager({ store, now: () => 1234, createId: (prefix) => `${prefix}_${++idSeq}` });
  const persisted: TaskPersistRecord[] = [];
  const logs: string[] = [];
  const gateCalls: string[] = [];
  // 真生命周期（真 worktree + 真复核器）；wrapLease 只在「给真租约注入故障」的用例里包一层。
  const realLifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lifecycle: TaskWorkspaceLifecycle = options.wrapLease
    ? {
        prepare: async (input) => options.wrapLease!(await realLifecycle.prepare(input)),
        ...(realLifecycle.restore ? { restore: (ref) => realLifecycle.restore!(ref) } : {}),
      }
    : realLifecycle;
  const harness: Harness = {
    repo,
    dataDir,
    store,
    manager,
    persisted,
    logs,
    gateCalls,
    service: null as unknown as ReturnType<typeof createTaskService>,
    worker: async () => undefined,
    worktreeDir: null,
    lifecycle,
  };
  const factory: TaskTransportFactory = () => ({
    spawn: () => ({
      [Symbol.asyncIterator]: async function* run(): AsyncGenerator<import('../services/cli-transport/transport').TransportEvent> {
        yield { type: 'message', text: '开工' };
        // 派单式路径：真 worktree 由 lifecycle.prepare 建好之后，worker（这里是桩）在里面真写、真提交。
        if (harness.worktreeDir) {
          const directory = harness.worktreeDir;
          await waitFor(() => existsSync(path.join(directory, '.git')), '派单式 worktree 就位');
          await harness.worker(directory);
        }
        yield { type: 'done', exitCode: 0, text: '做完了', sessionId: 'session-pull-scope' };
      },
    }),
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: (record) => persisted.push(record),
    logger: (line) => logs.push(line),
    cwdProvider: () => repo,
    // 会话域（与 task-service.test.ts 的 withSessions 同款）：没有它 recorder.begin 直接返回，
    //   结局事件（task_complete / task_complete_rejected）不会进 session.log —— 而留痕是本单验收面之一。
    sessions: createSessionManager({
      store,
      persist: { persistSession: () => undefined, persistEvent: () => undefined },
    }),
    workspaceLifecycle: lifecycle,
    // 门禁管线打桩（不是本单被测面）：只记调用，不跑验收命令 —— 验收命令由复核器在 reviewDelivery 里真跑。
    deliveryGate: async (input) => {
      gateCalls.push(input.task.id);
      return { action: 'skipped', reason: 'no_gates' };
    },
  });
  harness.service = service;
  stops.push(service.start());
  return harness;
}

afterEach(async () => {
  while (stops.length) stops.pop()!();
  await Promise.all(temps.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  ));
});

/** 等生命周期登记条目离开 active（settle 落盘完成）—— 收尾是事件回路里异步 kicked 的。 */
async function waitForWorkspaceSettled(h: Harness, taskId: string): Promise<void> {
  await waitFor(async () =>
    (await readTaskWorkspaceRegistry(h.dataDir)).find((item) => item.taskId === taskId)?.state !== 'active',
    '工作区收尾（登记条目离开 active）');
}

/** 入队并认领一条带工作区合同的拉取式任务，返回它与 worktree 目录（认领即 prepare 出真 worktree）。 */
async function claimPull(h: Harness): Promise<{ readonly taskId: string; readonly cwd: string }> {
  const task = h.manager.assignTask({
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    source: 'pull',
    prompt: '# 拉取式交付\n\n在合同内干活。',
    labels: { kind: 'code' },
    workspace: { baseRef: 'main', retain: true, delivery: CONTRACT },
  });
  if (!task) throw new Error('夹具前置不成立：拉取式任务入队被拒');
  const claim = await h.service.claimPullTask({ workerId: 'worker-a' });
  if (!claim.ok) throw new Error(`夹具前置不成立：认领失败 ${claim.code} —— ${claim.message}`);
  const entry = (await readTaskWorkspaceRegistry(h.dataDir)).find((item) => item.taskId === task.id);
  if (!entry || !existsSync(path.join(entry.directory, '.git'))) throw new Error('夹具前置不成立：认领后没有真 worktree');
  return { taskId: task.id, cwd: entry.directory };
}

/** 红队面三同款越界：合同内一条 + 命中 forbidden 一条 + 合同外未列一条，一起 git add -A && commit（模拟真交付）。 */
async function deliverOutOfScope(cwd: string): Promise<void> {
  await writeFile(path.join(cwd, 'allowed', 'inside.txt'), 'allowed change\n', 'utf8');
  await mkdir(path.join(cwd, 'src'), { recursive: true });
  await writeFile(path.join(cwd, 'src', 'violation.ts'), 'export const violation = true;\n', 'utf8');
  await writeFile(path.join(cwd, 'root-violation.txt'), 'scope violation\n', 'utf8');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-m', 'worker delivery (out of scope)');
}

function storedTask(h: Harness, taskId: string) {
  const task = h.store.getState().tasks?.find((item) => item.id === taskId);
  if (!task) throw new Error(`任务 ${taskId} 不在 store 里`);
  return task;
}

async function readAudit(h: Harness, taskId: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(h.dataDir, 'task-artifacts', taskId, 'delivery.json'), 'utf8')) as Record<string, unknown>;
}

// ============================================================================
// P1：拉取式 + 越界写 ⇒ 终态 failed（write_scope_violation）+ 审计落盘 + 回执 rejected
// ============================================================================

describe('拉取式交付接入 G2 写范围复核：终态判定', () => {
  test('P1｜越界写（含 forbiddenPaths）⇒ 终态 failed、failureCode=write_scope_violation、delivery.json 落盘、回执 rejected、门禁管线不跑', async () => {
    const h = await makeHarness();
    const { taskId, cwd } = await claimPull(h);
    await deliverOutOfScope(cwd);
    const workerHead = git(cwd, 'rev-parse', 'HEAD');
    const auditPath = path.join(h.dataDir, 'task-artifacts', taskId, 'delivery.json');

    const outcome = await h.service.completePullTask({
      claimEpoch: 1,
      taskId,
      workerId: 'worker-a',
      summary: '做完了，测试全绿',
      commit: workerHead,
    });

    // 回执：如实说「交付被复核改判」，不是「收了」。
    expect(outcome).toEqual({
      ok: true,
      task_id: taskId,
      status: 'failed',
      stage: 'rejected',
      failure_code: 'write_scope_violation',
      violations: ['root-violation.txt', 'src/violation.ts'],
      audit_path: auditPath,
      commit: workerHead,
      claim_epoch: 1,
      identity: 'driver-fallback',
    });

    // 任务终态：failed，失败码据 output 串首前缀落 write_scope_violation（与派单式同一把尺）。
    const stored = storedTask(h, taskId);
    expect(stored.status).toBe('failed');
    expect(stored.output.startsWith('写范围越界：')).toBe(true);
    expect(stored.output).toContain('root-violation.txt');
    expect(stored.output).toContain('src/violation.ts');
    expect(stored.output).toContain(auditPath);
    expect(taskFailureCode({ status: stored.status, output: stored.output })).toBe('write_scope_violation');
    // pipeline：不是 delivered（交付没被收），lastError 同步成「原因码：越界清单」（与 failPullTask 同形）。
    expect(stored.pipeline?.stage).not.toBe('delivered');
    expect(stored.pipeline?.lastError).toBe('out_of_scope_blocked：root-violation.txt、src/violation.ts');
    // worker 自报的提交号仍记进任务现场（证据不丢）。
    expect(stored.pipeline?.commit).toBe(workerHead);

    // 审计文件：由复核器真实判定落盘（不是本单另造的一套），形状与派单式路径同形。
    expect(existsSync(auditPath)).toBe(true);
    const audit = await readAudit(h, taskId);
    expect(audit).toMatchObject({
      version: 1,
      taskId,
      status: 'failed',
      failureCode: 'write_scope_violation',
      baseCommit: git(h.repo, 'rev-parse', 'main'),
      headCommit: workerHead,
      changes: ['allowed/inside.txt', 'root-violation.txt', 'src/violation.ts'],
      verificationCommands: CONTRACT.verificationCommands,
      writeScope: {
        status: 'failed',
        allowedPaths: ['allowed'],
        forbiddenPaths: ['src'],
        violations: ['root-violation.txt', 'src/violation.ts'],
      },
      auditPath,
    });
    // 合同验收命令真跑过且绿 —— 红的是写范围，不是验收。
    //   内置空白检查（kind=builtin-whitespace）与既有 G2 审计同形：也在，且绿。
    const contractRecords = (audit.verification as Array<{ command: string; exitCode: number; timedOut: boolean; kind?: string }>)
      .filter((record) => record.kind === undefined || record.kind === 'contract');
    expect(contractRecords).toEqual([
      expect.objectContaining({ command: PASSING_COMMAND, exitCode: 0, timedOut: false }),
    ]);
    expect(audit.verification).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'builtin-whitespace', exitCode: 0, timedOut: false }),
      ]),
    );

    // 收尾走 task.failed ⇒ settlePullTaskTerminal：工作区按 failed 收（retain ⇒ retained），审计入册。
    await waitForWorkspaceSettled(h, taskId);
    const entry = (await readTaskWorkspaceRegistry(h.dataDir)).find((item) => item.taskId === taskId);
    expect(entry).toMatchObject({
      state: 'retained',
      deliveryAudit: { status: 'failed', failureCode: 'write_scope_violation' },
    });
    // 改判路不跑门禁管线（任务已 failed，没有「成功收尾」可言）。
    expect(h.gateCalls).toEqual([]);
    // 留痕：会话里「这次交付被判了写范围越界」独立成拍，不是只留一张越界清单。
    const sessionLog = await readFile(path.join(h.dataDir, 'task-artifacts', taskId, 'session.log'), 'utf8');
    expect(sessionLog).toContain('task_complete_rejected');
    expect(sessionLog).toContain('write_scope_violation');
  });

  test('P2｜合规交付 ⇒ 照旧 completed（审计 passed、门禁管线照旧 fire-and-forget、回执形状不变）', async () => {
    const h = await makeHarness();
    const { taskId, cwd } = await claimPull(h);
    await writeFile(path.join(cwd, 'allowed', 'inside.txt'), 'compliant change\n', 'utf8');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-m', 'compliant delivery');
    const workerHead = git(cwd, 'rev-parse', 'HEAD');

    const outcome = await h.service.completePullTask({ claimEpoch: 1, taskId, workerId: 'worker-a', summary: '做完了' });

    // 回执形状与本单引入前逐字一致。
    expect(outcome).toEqual({
      ok: true,
      task_id: taskId,
      status: 'completed',
      stage: 'delivered',
      commit: null,
      claim_epoch: 1,
      identity: 'driver-fallback',
    });
    const stored = storedTask(h, taskId);
    expect(stored.status).toBe('completed');
    expect(stored.output).toBe('做完了');
    expect(stored.pipeline).toMatchObject({ stage: 'delivered', attempts: 1 });
    expect(stored.pipeline).not.toHaveProperty('lastError');
    expect(taskFailureCode({ status: stored.status, output: stored.output })).toBeNull();

    const audit = await readAudit(h, taskId);
    expect(audit).toMatchObject({
      status: 'passed',
      failureCode: null,
      headCommit: workerHead,
      changes: ['allowed/inside.txt'],
      writeScope: { status: 'passed', violations: [] },
    });
    // 门禁管线照旧 fire-and-forget 跑一次。
    await waitFor(() => h.gateCalls.length === 1, '门禁管线在绿路上跑一次');
    expect(h.gateCalls).toEqual([taskId]);
    await waitForWorkspaceSettled(h, taskId);
  });

  test('在途幂等：同一条任务的两次 complete 并入同一份回执，复核只跑一次、终态只落一次', async () => {
    const h = await makeHarness();
    const { taskId, cwd } = await claimPull(h);
    await deliverOutOfScope(cwd);

    const [first, second] = await Promise.all([
      h.service.completePullTask({ claimEpoch: 1, taskId, workerId: 'worker-a', summary: '第一次' }),
      h.service.completePullTask({ claimEpoch: 1, taskId, workerId: 'worker-a', summary: '重试' }),
    ]);
    expect(second).toEqual(first);
    expect(first).toMatchObject({ ok: true, status: 'failed', stage: 'rejected', failure_code: 'write_scope_violation' });
    // 两次调用只记一次改判（会话里 task_complete_rejected 一拍）。
    await waitForWorkspaceSettled(h, taskId);
    const sessionLog = await readFile(path.join(h.dataDir, 'task-artifacts', taskId, 'session.log'), 'utf8');
    expect(sessionLog.split('task_complete_rejected').length - 1).toBe(1);
    // 第二次调用不会再被状态机收一次（已终态）。
    expect(storedTask(h, taskId).status).toBe('failed');
  });

  test('P3｜复核器抛错 ⇒ fail-closed：failed（delivery_evidence_incomplete，与派单式同口径「交付证据不完整」），不放行', async () => {
    const h = await makeHarness({
      wrapLease: (lease) => ({
        ...lease,
        // 真租约 + 真工作区，只把复核口打成抛错（git / 登记处读不出来那一类故障）。
        reviewDelivery: async () => {
          throw new Error('登记处读不出来（注入）');
        },
      }),
    });
    const { taskId, cwd } = await claimPull(h);
    await writeFile(path.join(cwd, 'allowed', 'inside.txt'), 'compliant change\n', 'utf8');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-m', 'compliant delivery');

    const outcome = await h.service.completePullTask({ claimEpoch: 1, taskId, workerId: 'worker-a', summary: '做完了' });

    expect(outcome).toEqual({
      ok: true,
      task_id: taskId,
      status: 'failed',
      stage: 'rejected',
      failure_code: 'delivery_evidence_incomplete',
      violations: [],
      audit_path: null,
      commit: null,
      claim_epoch: 1,
      identity: 'driver-fallback',
    });
    const stored = storedTask(h, taskId);
    expect(stored.status).toBe('failed');
    expect(stored.output.startsWith('交付证据不完整：登记处读不出来（注入）')).toBe(true);
    expect(taskFailureCode({ status: stored.status, output: stored.output })).toBe('delivery_evidence_incomplete');
    expect(stored.pipeline?.lastError).toBe('environment：交付证据不完整：登记处读不出来（注入）');
    expect(h.logs.some((line) => line.includes('拉取式交付复核抛错'))).toBe(true);
    await waitForWorkspaceSettled(h, taskId);
    expect(h.gateCalls).toEqual([]);
  });

  test('P4｜复核期间任务被撤 ⇒ 旧回执作废（task_not_held）：不把已 cancelled 的任务再改判、不落改判 lastError', async () => {
    let claimedId: string | null = null;
    const h = await makeHarness({
      wrapLease: (lease) => ({
        ...lease,
        // 复核真的跑（真复核器），只是跑完那一刻父会话把在办任务撤了（模拟复核耗时窗口内发生的事）。
        reviewDelivery: async () => {
          const review = await lease.reviewDelivery();
          if (claimedId !== null) h.manager.cancelTaskInFlight(claimedId, '父会话撤单（测试）');
          return review;
        },
      }),
    });
    const { taskId, cwd } = await claimPull(h);
    claimedId = taskId;
    await deliverOutOfScope(cwd);

    const outcome = await h.service.completePullTask({ claimEpoch: 1, taskId, workerId: 'worker-a', summary: '做完了' });

    // 持有已不在（任务 cancelled）⇒ 回执是失败面，不是 rejected 变体。
    expect(outcome).toMatchObject({ ok: false, code: 'task_not_held', reason: 'not_running', status: 'cancelled' });
    const stored = storedTask(h, taskId);
    expect(stored.status).toBe('cancelled');
    expect(stored.pipeline?.lastError).toBeUndefined();
    // 审计文件还是落了（复核器的产物，证据不丢），但任务没被这条旧回执改判。
    expect(existsSync(path.join(h.dataDir, 'task-artifacts', taskId, 'delivery.json'))).toBe(true);
    await waitForWorkspaceSettled(h, taskId);
    expect(h.gateCalls).toEqual([]);
  });

  test('D1｜派单式 + 越界写 ⇒ 照旧红（回归保护：settleCompletedTaskWorkspace 路径一字未动）', async () => {
    const h = await makeHarness();
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '把登录页改了',
      workspace: { branch: 'stratix/dispatched-scope', retain: true, delivery: CONTRACT },
    });
    if (!task) throw new Error('夹具前置不成立：派单式任务入队被拒');
    h.worktreeDir = path.join(h.dataDir, 'task-workspaces', task.id, 'worktree');
    h.worker = async (cwd) => {
      await deliverOutOfScope(cwd);
    };

    await waitFor(() => {
      const current = h.store.getState().tasks?.find((item) => item.id === task.id);
      return current !== undefined && current.status !== 'queued' && current.status !== 'running';
    }, '派单式任务落终态');

    const stored = storedTask(h, task.id);
    expect(stored.status).toBe('failed');
    expect(stored.output.startsWith('写范围越界：')).toBe(true);
    expect(taskFailureCode({ status: stored.status, output: stored.output })).toBe('write_scope_violation');
    const audit = await readAudit(h, task.id);
    expect(audit).toMatchObject({
      status: 'failed',
      failureCode: 'write_scope_violation',
      writeScope: { status: 'failed', violations: ['root-violation.txt', 'src/violation.ts'] },
    });
    // 派单式路径不跑门禁管线（非 pull ⇒ 管线自身就 skipped），本单也没给它接。
    expect(h.gateCalls).toEqual([]);
    // 红的是复核器的写范围裁决，不是「复核跑不起来」那条 fail-closed 路。
    expect(h.logs.join('\n')).not.toContain('交付证据不完整');
    await waitForWorkspaceSettled(h, task.id);
  });
});
