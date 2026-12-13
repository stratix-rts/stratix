/**
 * task_279：失败任务对**现场保存提交**跑验尸门禁（post-mortem gate）。
 *
 * 事故背景（2026-12-07 09:08–09:27）：OpenClaw 通道的 worker 把实现与测试都写完了，
 * 却�� OpenClaw 网关的重复输出保护拦下 → Stratix 记 `failureCode=nonzero_exit`，
 * G2 从没跑过（信封里 verification / writeScope / g2 全是 null），只留下一条
 * `chore(stratix): WIP …` 的现场保存提交 —— "代码写完了，任务却显示失败"。
 *
 * 本单的门：失败收尾时若 transportCode ∈ {nonzero_exit, cli_error} 且现场保存提交非空，
 * 对**那条提交**再跑一遍与 G2 **同一份** verificationCommands + 写范围审计，结果进信封的
 * `postMortem` 段。任务终态不变（仍 failed），G2 语义与输出逐字不变。
 *
 * 三段验收：
 *   D1｜task-service + 假租约：触发面（哪些失败码跑、哪些不跑）、输出多一行、抛错不改写原失败原因。
 *   D2｜真实 worktree 生命周期：落盘位置、headCommit 对齐、memo 幂等、
 *       **G2 与验尸调的是同一个执行器**（不复制第二份命令执行器）、不动登记项。
 *   D3｜结果信封：`postMortem` 与审计文件一致、`g2` 仍是 null（验尸不许冒充 G2）、删文件后为 null。
 */

import { execFileSync } from 'child_process';
import { existsSync } from 'fs';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent } from '../../core/types';
import { Database } from '@/stratix-database/sqlite-adapter';
import { createNodeTaskArtifactRescue } from '../services/task-artifact-rescue-node';
import type {
  TaskDeliveryAudit,
  TaskDeliveryFailureCode,
  TaskDeliveryReview,
} from '../services/task-delivery';
import {
  createNodeTaskDeliveryReviewer,
  type NodeTaskDeliveryReviewInput,
} from '../services/task-delivery-node';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../services/task-result-node';
import { createTaskService, type TaskTransportFactory } from '../services/task-service';
import type { TaskWorkspaceLease, TaskWorkspaceLifecycle } from '../services/task-workspace-lifecycle';
import {
  createNodeTaskWorkspaceLifecycle,
  readTaskWorkspaceRegistry,
} from '../services/task-workspace-lifecycle-node';

// ============================================================================
// 夹具
// ============================================================================

const character: CharacterView = {
  id: 'ch-1', name: '阿尔法', persona: '冷静的战术分析师。', level: 1, experience: 0,
  agentKind: 'claude-code', skinId: null, externalSessionId: null,
};
const detected: DetectedAgent = {
  kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1', path: '/fake',
};

const BASE_COMMIT = 'base-commit-1';
const HEAD_COMMIT = 'head-commit-1';

const temps: string[] = [];
const stops: Array<() => void> = [];
let idSeq = 0;

async function tempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

afterEach(async () => {
  stops.splice(0).forEach((stop) => stop());
  resetBus();
  await Promise.all(temps.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

// ============================================================================
// D1｜task-service + 假租约
// ============================================================================

/** 假审计（G2 / 验尸都吃这个形状）。 */
function fakeAudit(options: {
  readonly taskId?: string;
  readonly auditPath: string;
  readonly headCommit?: string;
  readonly status?: 'passed' | 'failed';
  readonly failureCode?: TaskDeliveryFailureCode | null;
}): TaskDeliveryAudit {
  return {
    version: 1,
    taskId: options.taskId ?? 'task_pm',
    status: options.status ?? 'passed',
    failureCode: options.failureCode ?? null,
    baseCommit: BASE_COMMIT,
    headCommit: options.headCommit ?? HEAD_COMMIT,
    changes: ['src/app/example.ts'],
    verificationCommands: ['npm test'],
    verification: [{
      command: 'npm test', cwd: '/tmp/fake-worktree', exitCode: 0, timedOut: false,
      durationMs: 12, stdout: 'Tests: 1 passed\n', stderr: '',
    }],
    writeScope: { status: 'passed', allowedPaths: ['src/app'], forbiddenPaths: [], violations: [] },
    auditPath: options.auditPath,
    startedAt: '2026-12-07T09:00:00.000Z',
    endedAt: '2026-12-07T09:00:01.000Z',
  };
}

function fakeReview(auditPath: string, headCommit = HEAD_COMMIT): TaskDeliveryReview {
  const audit = fakeAudit({ auditPath, headCommit });
  return { status: audit.status, failureCode: audit.failureCode, auditPath, audit };
}

/** 假租约的形状（headCommit / 结算错误 / 验尸口都可配）。 */
interface FakeLeaseShape {
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly settlementError?: string;
  /** 验尸口；null = 这条租约**没有**验尸口（task_279 之前的租约形状）。 */
  readonly postMortem: (() => Promise<TaskDeliveryReview | null>) | null;
}

function makeFakeLifecycle(shape: FakeLeaseShape): TaskWorkspaceLifecycle {
  return {
    prepare: async (): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: 'stratix/fake-task',
      baseCommit: shape.baseCommit,
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async () => fakeReview('/tmp/fake-artifacts/delivery.json'),
      settle: async () => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/fake-task',
        headCommit: shape.headCommit,
        retained: true,
        artifactDirectory: '/tmp/fake-artifacts',
        ...(shape.settlementError ? { error: shape.settlementError } : {}),
      }),
      ...(shape.postMortem ? { postMortem: shape.postMortem } : {}),
    }),
  };
}

interface ServiceRun {
  readonly status: string;
  readonly output: string;
  readonly logs: string[];
}

/** 起一条真服务（transport 打桩），派一条带 worktree 的任务，等它落到终态。 */
async function runTaskToTerminal(options: {
  readonly events: readonly import('../services/cli-transport/transport').TransportEvent[];
  readonly lifecycle: TaskWorkspaceLifecycle;
}): Promise<ServiceRun> {
  resetBus();
  idSeq = 0;
  const store = createStore();
  store.setState((state) => ({
    ...state, characters: [character], detectedAgents: [detected], units: [],
  }));
  const manager = createTaskManager({
    store, now: () => 1234, createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const logs: string[] = [];
  const factory: TaskTransportFactory = () => ({
    spawn: () => ({
      [Symbol.asyncIterator]: async function* run(): AsyncGenerator<import('../services/cli-transport/transport').TransportEvent> {
        for (const event of options.events) yield event;
      },
    }),
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    logger: (line) => logs.push(line),
    workspaceLifecycle: options.lifecycle,
    cwdProvider: () => '/tmp/project-root',
  });
  stops.push(service.start());
  const task = manager.assignTask({
    characterId: 'ch-1', prompt: '把登录模块重构了',
    workspace: { branch: 'stratix/fake-task', retain: true },
  });
  if (!task) throw new Error('派单失败');
  await waitFor(
    () => (store.getState().tasks ?? []).some(
      (item) => item.id === task.id && item.status !== 'queued' && item.status !== 'running'
    ),
    '任务落终态'
  );
  const stored = store.getState().tasks?.find((item) => item.id === task.id);
  return { status: stored?.status ?? '', output: stored?.output ?? '', logs };
}

describe('D1｜task-service 的验尸门禁触发面', () => {
  test('nonzero_exit + 现场保存提交非空 ⇒ 验尸跑一次；任务仍 failed；输出多一行验尸说明', async () => {
    const postMortem = jest.fn(async () => fakeReview('/tmp/fake-artifacts/post-mortem.json'));
    const run = await runTaskToTerminal({
      events: [{ type: 'error', message: '重复输出被网关拦下', code: 'nonzero_exit' }],
      lifecycle: makeFakeLifecycle({ baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT, postMortem }),
    });

    expect(postMortem).toHaveBeenCalledTimes(1);
    expect(run.status).toBe('failed');
    expect(run.output).toContain('验尸门禁（对现场保存提交');
    expect(run.output).toContain(HEAD_COMMIT.slice(0, 8));
    expect(run.output).toContain('/tmp/fake-artifacts/post-mortem.json');
    // 终态没被改写：仍是失败（不是 completed）。
    expect(run.output).toContain('CLI 异常退出：重复输出被网关拦下');
  });

  test('现场保存提交为空（headCommit === baseCommit）⇒ 不跑验尸；输出与「没有验尸口」时逐字相同', async () => {
    const postMortem = jest.fn(async () => fakeReview('/tmp/fake-artifacts/post-mortem.json'));
    const withGate = await runTaskToTerminal({
      events: [{ type: 'error', message: '重复输出被网关拦下', code: 'nonzero_exit' }],
      lifecycle: makeFakeLifecycle({ baseCommit: BASE_COMMIT, headCommit: BASE_COMMIT, postMortem }),
    });
    // 基线：同一失败，租约**没有**验尸口（= task_279 之前的行为）。
    const baseline = await runTaskToTerminal({
      events: [{ type: 'error', message: '重复输出被网关拦下', code: 'nonzero_exit' }],
      lifecycle: makeFakeLifecycle({ baseCommit: BASE_COMMIT, headCommit: BASE_COMMIT, postMortem: null }),
    });

    expect(postMortem).not.toHaveBeenCalled();
    expect(withGate.output).not.toContain('验尸门禁');
    expect(withGate.output).toBe(baseline.output);
    expect(withGate.status).toBe('failed');
  });

  test.each(['aborted', 'idle_timeout', 'rate_limited'] as const)(
    '失败码 %s + 现场保存提交非空 ⇒ 不跑验尸（只有 nonzero_exit / cli_error 跑）',
    async (code) => {
      const postMortem = jest.fn(async () => fakeReview('/tmp/fake-artifacts/post-mortem.json'));
      const run = await runTaskToTerminal({
        events: [{ type: 'error', message: '现场失败', code }],
        lifecycle: makeFakeLifecycle({ baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT, postMortem }),
      });
      expect(postMortem).not.toHaveBeenCalled();
      expect(run.output).not.toContain('验尸门禁');
      expect(run.status).toBe('failed');
    }
  );

  test('settle 回带 error 的结算 ⇒ 不跑验尸（现场没保存下来，没什么可验）', async () => {
    const postMortem = jest.fn(async () => fakeReview('/tmp/fake-artifacts/post-mortem.json'));
    const run = await runTaskToTerminal({
      events: [{ type: 'error', message: '现场失败', code: 'nonzero_exit' }],
      lifecycle: makeFakeLifecycle({
        baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT, settlementError: 'commit/diff/log 保存失败', postMortem,
      }),
    });
    expect(postMortem).not.toHaveBeenCalled();
    expect(run.output).not.toContain('验尸门禁');
    expect(run.status).toBe('failed');
  });

  test('验尸抛错 ⇒ 任务仍 failed，输出等于不含验尸行的原文（旁路不改写原失败原因）', async () => {
    const postMortem = jest.fn(async () => { throw new Error('验尸执行器炸了'); });
    const thrown = await runTaskToTerminal({
      events: [{ type: 'error', message: '重复输出被网关拦下', code: 'nonzero_exit' }],
      lifecycle: makeFakeLifecycle({ baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT, postMortem }),
    });
    const baseline = await runTaskToTerminal({
      events: [{ type: 'error', message: '重复输出被网关拦下', code: 'nonzero_exit' }],
      lifecycle: makeFakeLifecycle({ baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT, postMortem: null }),
    });

    expect(postMortem).toHaveBeenCalledTimes(1);
    expect(thrown.status).toBe('failed');
    expect(thrown.output).not.toContain('验尸门禁');
    expect(thrown.output).toBe(baseline.output);
    // 抛错只记一行日志，不倒灌原失败原因。
    expect(thrown.logs.filter((line) => line.includes('验尸门禁抛错'))).toHaveLength(1);
  });

  test('成功路径（done + G2 通过）⇒ 不跑验尸', async () => {
    const postMortem = jest.fn(async () => fakeReview('/tmp/fake-artifacts/post-mortem.json'));
    const run = await runTaskToTerminal({
      events: [{ type: 'message', text: '实现完成' }, { type: 'done', exitCode: 0, text: '完成', sessionId: null }],
      lifecycle: makeFakeLifecycle({ baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT, postMortem }),
    });
    expect(postMortem).not.toHaveBeenCalled();
    expect(run.status).toBe('completed');
  });
});

// ============================================================================
// D2｜真实 worktree 生命周期
// ============================================================================

async function makeRepo(): Promise<string> {
  const repo = await tempDir('stratix-post-mortem-repo-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'post-mortem@example.invalid');
  git(repo, 'config', 'user.name', 'Post Mortem Test');
  await writeFile(path.join(repo, 'tracked.txt'), 'base\n', 'utf8');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-m', 'base');
  return repo;
}

const DELIVERY = {
  allowedPaths: ['tracked.txt'],
  forbiddenPaths: ['blocked.txt'],
  verificationCommands: ['node -e "process.exit(0)"'],
};

describe('D2｜真实 worktree 生命周期里的验尸门禁', () => {
  test('落盘到 task-artifacts/<taskId>/post-mortem.json；headCommit 对齐现场保存提交；memo 幂等；不动登记项', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-post-mortem-data-');
    const calls: NodeTaskDeliveryReviewInput[] = [];
    const reviewer = createNodeTaskDeliveryReviewer();
    const spy = jest.fn(async (input: NodeTaskDeliveryReviewInput): Promise<TaskDeliveryReview> => {
      calls.push(input);
      return reviewer(input);
    });
    const lifecycle = createNodeTaskWorkspaceLifecycle({
      dataDir,
      rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
      reviewDelivery: spy,
    });
    const taskId = 'task_pm_lifecycle';
    const lease = await lifecycle.prepare({
      taskId, sourceCwd: repo, workspace: { branch: 'stratix/post-mortem', retain: true, delivery: DELIVERY },
    });
    await writeFile(path.join(lease.cwd, 'tracked.txt'), 'implemented\n', 'utf8');

    const settlement = await lease.settle({ outcome: 'failed', sessionLog: '{"type":"failed"}\n' });
    expect(lease.postMortem).toBeDefined();
    const review = await lease.postMortem!();
    const auditPath = path.join(dataDir, 'task-artifacts', taskId, 'post-mortem.json');

    expect(review).not.toBeNull();
    expect(review!.audit.auditPath).toBe(auditPath);
    expect(review!.audit.headCommit).toBe(settlement.headCommit);
    expect(existsSync(auditPath)).toBe(true);
    // spy 拿到的 auditPath 就是那个文件。
    expect(calls.map((call) => call.auditPath)).toEqual([auditPath]);
    await expect(readFile(auditPath, 'utf8')).resolves.toContain(settlement.headCommit);

    // memo：再调一次不重跑（幂等）。
    const again = await lease.postMortem!();
    expect(again).toBe(review);
    expect(spy).toHaveBeenCalledTimes(1);

    // 验尸不动登记项：deliveryAudit 仍是 absent（那是 G2 的位置），也没建 delivery.json。
    const registry = await readTaskWorkspaceRegistry(dataDir);
    expect(registry.find((entry) => entry.taskId === taskId)?.deliveryAudit).toBeUndefined();
    expect(existsSync(path.join(dataDir, 'task-artifacts', taskId, 'delivery.json'))).toBe(false);
  });

  test('同一条租约上 G2 与验尸调的是**同一个执行器**（只换 auditPath）—— 没有第二份命令执行器', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-post-mortem-shared-');
    const calls: NodeTaskDeliveryReviewInput[] = [];
    const reviewer = createNodeTaskDeliveryReviewer();
    const spy = jest.fn(async (input: NodeTaskDeliveryReviewInput): Promise<TaskDeliveryReview> => {
      calls.push(input);
      return reviewer(input);
    });
    const lifecycle = createNodeTaskWorkspaceLifecycle({
      dataDir,
      rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
      reviewDelivery: spy,
    });
    const taskId = 'task_pm_shared';
    const lease = await lifecycle.prepare({
      taskId, sourceCwd: repo, workspace: { branch: 'stratix/post-mortem-shared', retain: true, delivery: DELIVERY },
    });
    await writeFile(path.join(lease.cwd, 'tracked.txt'), 'implemented\n', 'utf8');

    const g2 = await lease.reviewDelivery();
    await lease.settle({ outcome: 'failed', sessionLog: '{"type":"failed"}\n' });
    const postMortem = await lease.postMortem!();

    expect(g2?.auditPath).toBe(path.join(dataDir, 'task-artifacts', taskId, 'delivery.json'));
    expect(postMortem?.auditPath).toBe(path.join(dataDir, 'task-artifacts', taskId, 'post-mortem.json'));
    // 两条门禁落在**同一个**注入执行器上（两次调用同一个 spy）。
    expect(spy).toHaveBeenCalledTimes(2);
    expect(calls.map((call) => call.auditPath)).toEqual([
      path.join(dataDir, 'task-artifacts', taskId, 'delivery.json'),
      path.join(dataDir, 'task-artifacts', taskId, 'post-mortem.json'),
    ]);
  });

  test('没登记交付合同 ⇒ 验尸返回 null，执行器一次都不被调', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-post-mortem-nodelivery-');
    const calls: NodeTaskDeliveryReviewInput[] = [];
    const reviewer = createNodeTaskDeliveryReviewer();
    const spy = jest.fn(async (input: NodeTaskDeliveryReviewInput): Promise<TaskDeliveryReview> => {
      calls.push(input);
      return reviewer(input);
    });
    const lifecycle = createNodeTaskWorkspaceLifecycle({
      dataDir,
      rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
      reviewDelivery: spy,
    });
    const lease = await lifecycle.prepare({
      taskId: 'task_pm_nodelivery', sourceCwd: repo, workspace: { branch: 'stratix/post-mortem-nodelivery', retain: true },
    });
    expect(lease.postMortem).toBeDefined();
    await expect(lease.postMortem!()).resolves.toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
});

// ============================================================================
// D3｜结果信封
// ============================================================================

function persistedTask(patch: Partial<PersistedTaskRecord> & Pick<PersistedTaskRecord, 'id'>): PersistedTaskRecord {
  return {
    characterId: 'ch_1', prompt: `prompt ${patch.id}`, status: 'failed', output: 'CLI 异常退出：重复输出被网关拦下',
    createdAt: 1000, startedAt: 1001, endedAt: 1002, instanceId: 'wsp_a', ...patch,
  };
}

describe('D3｜结果信封里的 postMortem 段', () => {
  test('postMortem 与审计文件一致；g2 仍是 null（验尸不许冒充 G2）；删掉审计文件后为 null', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-post-mortem-envelope-');
    const lifecycle = createNodeTaskWorkspaceLifecycle({
      dataDir, rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    });
    const taskId = 'task_pm_envelope';
    const lease = await lifecycle.prepare({
      taskId, sourceCwd: repo, workspace: { branch: 'stratix/post-mortem-envelope', retain: true, delivery: DELIVERY },
    });
    await writeFile(path.join(lease.cwd, 'tracked.txt'), 'implemented\n', 'utf8');
    await lease.settle({ outcome: 'failed', sessionLog: '{"type":"failed"}\n' });
    const review = await lease.postMortem!();
    expect(review).not.toBeNull();

    const db = new Database(path.join(dataDir, 'tasks.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
    upsertTask(db, persistedTask({ id: taskId }));
    const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
    const envelope = await service.get(taskId);

    expect(envelope?.postMortem?.status).toBe('passed');
    expect(envelope?.postMortem?.verification).toEqual(review!.audit.verification);
    expect(review!.audit.verification.filter(
      (record) => (record as { kind?: string }).kind === 'builtin-whitespace',
    )).toEqual([
      expect.objectContaining({ kind: 'builtin-whitespace', locations: expect.any(Array) }),
    ]);
    expect(envelope?.postMortem?.auditPath).toBe(review!.auditPath);
    expect(envelope?.postMortem?.headCommit).toBe(review!.audit.headCommit);
    // G2 没跑过 ⇒ g2 仍是 null（验尸不许冒充 G2）；写范围同理（G2 的位置）。
    expect(envelope?.g2).toBeNull();
    expect(envelope?.writeScope ?? null).toBeNull();

    // 删掉审计文件再读 ⇒ postMortem 为 null，其余字段深相等。
    const before = { ...envelope! };
    delete before.postMortem;
    await rm(review!.auditPath, { force: true });
    const after = await service.get(taskId);
    expect(after?.postMortem).toBeNull();
    const { postMortem: _dropped, ...afterRest } = after!;
    expect(afterRest).toEqual(before);
    db.close();
  });

  /**
   * task_279 R2（返修）：批量视图**也**要带 postMortem。
   *
   * why：R1 让「批量视图不带 postMortem、单条带」⇒ 两侧不再逐字段一致，
   *   打回了 task_267 立的既有契约（批量视图与单条信封逐项一致 —— 唯一差别是需求全文只在单条读口带）。
   *   要改的是实现，不是那条契约。
   */
  test('批量视图也带 postMortem：与单条逐字段一致（除 goalPrompt）；无审计文件的失败任务与已完成任务都是 null', async () => {
    const repo = await makeRepo();
    const dataDir = await tempDir('stratix-post-mortem-list-');
    const lifecycle = createNodeTaskWorkspaceLifecycle({
      dataDir, rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
    });

    // ① 一条**失败**任务，且真的跑了验尸 ⇒ 落盘 post-mortem.json。
    const taskId = 'task_pm_list';
    const lease = await lifecycle.prepare({
      taskId, sourceCwd: repo, workspace: { branch: 'stratix/post-mortem-list', retain: true, delivery: DELIVERY },
    });
    await writeFile(path.join(lease.cwd, 'tracked.txt'), 'implemented\n', 'utf8');
    await lease.settle({ outcome: 'failed', sessionLog: '{"type":"failed"}\n' });
    const review = await lease.postMortem!();
    expect(review).not.toBeNull();

    // ② 同一页里另一条**失败**任务（没有验尸审计文件）；③ 一条**已完成**任务。
    const failedWithoutAudit = 'task_pm_list_no_audit';
    const completedTaskId = 'task_pm_list_completed';
    const db = new Database(path.join(dataDir, 'tasks.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
    upsertTask(db, persistedTask({ id: taskId }));
    upsertTask(db, persistedTask({ id: failedWithoutAudit }));
    upsertTask(db, persistedTask({ id: completedTaskId, status: 'completed' }));

    const service = createNodeTaskResultService({ db, dataDir, store: createStore() });
    const failedPage = await service.list({ view: 'failed' });
    const listed = failedPage.tasks.find((item) => item.taskId === taskId);
    const listedWithoutAudit = failedPage.tasks.find((item) => item.taskId === failedWithoutAudit);
    expect(listed).toBeDefined();
    expect(listedWithoutAudit).toBeDefined();

    // 批量视图恒带 postMortem 键（不是「缺失」而是 null）。
    expect('postMortem' in listed!).toBe(true);
    expect(listed!.postMortem).not.toBeNull();
    expect(listed!.postMortem?.auditPath).toBe(review!.auditPath);

    // 与单条读口**深相等**；且除 goalPrompt 外两侧逐字段一致（task_267 契约）。
    const single = await service.get(taskId);
    expect(listed!.postMortem).toEqual(single!.postMortem);
    expect('goalPrompt' in listed!).toBe(false);
    const { goalPrompt: _listedGoalPrompt, ...listedRest } = listed!;
    const { goalPrompt: _singleGoalPrompt, ...singleRest } = single!;
    expect(listedRest).toEqual(singleRest);

    // 没有审计文件的失败任务 ⇒ null（不是编一个假的门禁结果）。
    expect(listedWithoutAudit!.postMortem).toBeNull();
    // 已完成任务 ⇒ null（post-mortem.json 只可能出现在失败任务上）。
    const donePage = await service.list({ view: 'done' });
    const listedCompleted = donePage.tasks.find((item) => item.taskId === completedTaskId);
    expect(listedCompleted).toBeDefined();
    expect(listedCompleted!.postMortem).toBeNull();
    expect(existsSync(path.join(dataDir, 'task-artifacts', completedTaskId, 'post-mortem.json'))).toBe(false);

    db.close();
  });
});
