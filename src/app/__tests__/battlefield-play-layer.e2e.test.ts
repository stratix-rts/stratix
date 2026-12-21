/** @jest-environment jsdom */

import express from 'express';
import http from 'http';

import {
  emitCommand,
  emitState,
  emitWorldEvent,
  onState,
  onWorldEvent,
  resetBus,
} from '../../core/bus';
import { createCharacterManager } from '../../core/character';
import { createCoreRuntime, type TaskRetryPort } from '../../core/runtime';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager, type TaskManager } from '../../core/task';
import type { CharacterTask, CharacterView, UnitView } from '../../core/types';
import { createTaskResultRoutes } from '../../stratix-gateway/api/routes/tasks';
import { mountBattlefieldTaskDialog, type StratBattlefieldTaskDialogElement } from '../../hud/components/battlefield-task-dialog/battlefield-task-dialog';
import {
  createEvalOptimizeLoopService,
  createMemoryEvalOptimizeLoopStore,
  projectTaskResultEvaluation,
  type EvalOptimizeLoopState,
} from '../services/eval-optimize-loop';
import { createTaskBoardClient } from '../services/task-board-client';
import type { TaskResultEnvelope, TaskResultService } from '../services/task-result';
import { runTaskRetry } from '../services/task-retry';
import { formatLoadBudget, resolveLoadBudget } from './helpers/load-budget';

const NO_MODS = { shift: false, ctrl: false, meta: false, alt: false };
let cleanups: Array<() => void> = [];

/**
 * 等待预算：**随机器负载伸缩**（@since task_1797854254594_12）。
 *
 * why 需要它（2026-12-21 负载伪红的一族成因）：
 *   本套件的等待预算原先写死 5s（`Date.now() - start > 5000`）—— 与机器负载无关。
 *   而被等的那个条件是「一次本地 HTTP 往返 + 几轮 Promise 推进」
 *   （确认卡 → runTaskRetry → task-board-client → express 路由 → eval-optimize 落库 → 回写浮层）。
 *   机器被并发任务挤满时（本仓常态：多 agent 同机跑 jest/tsc），这段往返被抢占拉长，
 *   固定 5s 就会从「够用」变成「判红的地方」⇒ 用例级假红。
 *   ⇒ 预算 = 基准 × 负载系数（机器越挤等得越久，封顶 3 倍）；**断言一条没松**，
 *     等不到照样抛错 ⇒ 真问题仍然判红。
 *
 * 判据见 docs/MISSION-GOVERNANCE.md § 负载伪红定性判据（隔离复跑 ×2）。
 */
const E2E_WAIT_BASE_MS = 20_000;
const E2E_WAIT_MAX_FACTOR = 3;
/** jest 自身超时 = 等待预算上限 + 余量（余量留给启动与收尾）。 */
const E2E_JEST_TIMEOUT_SLACK_MS = 60_000;

const WAIT_BUDGET = resolveLoadBudget({ baseMs: E2E_WAIT_BASE_MS, maxFactor: E2E_WAIT_MAX_FACTOR });

// jest 的缺省用例超时（15s）小于本套件的等待预算上限 ⇒ 显式对齐，否则 jest 会先掐断用例。
jest.setTimeout(WAIT_BUDGET.budgetMs + E2E_JEST_TIMEOUT_SLACK_MS);

/** retry 域失败事件（task.retry.failed）的捕获位：判「失败面」用（见 retry 用例内 why）。 */
let taskRetryFailed = false;
let taskRetryFailureMessage = '';

beforeEach(() => {
  resetBus();
  taskRetryFailed = false;
  taskRetryFailureMessage = '';
  cleanups = [];
});

afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  document.body.innerHTML = '';
  resetBus();
});

/**
 * 等一个条件成立（预算随负载伸缩，@since task_1797854254594_12）。
 *
 * @param predicate 条件（轮询式）
 * @param label 超时时的报错标签
 * @param deadlineMs 截止时刻（默认 = 现在 + 负载感知预算）；同一条用例的多次等待
 *   传同一个 deadline ⇒ 整条用例的等待总时长封顶在预算内（而不是每次各等一份）。
 */
async function waitFor(
  predicate: () => boolean,
  label: string,
  deadlineMs: number = Date.now() + WAIT_BUDGET.budgetMs,
): Promise<void> {
  let intervalMs = 5;
  while (!predicate()) {
    if (Date.now() > deadlineMs) {
      throw new Error(`等待超时：${label}（预算 ${formatLoadBudget(WAIT_BUDGET)}）`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    // 退避到 25ms 封顶：轮询本身别去抢事件循环的CPU（负载高时这是自伤）。
    intervalMs = Math.min(intervalMs * 2, 25);
  }
}

interface CoreHarness {
  readonly store: CoreStore;
  readonly tasks: TaskManager;
  readonly character: CharacterView;
  readonly unit: UnitView;
  readonly dialog: StratBattlefieldTaskDialogElement;
}

function coreHarness(taskRetry?: TaskRetryPort): CoreHarness {
  const store = createStore();
  const characters = createCharacterManager({ store });
  const tasks = createTaskManager({ store });
  const created = characters.createCharacter({ name: '衡镜', agentKind: 'kimi', skinId: 'skin-default' });
  if (!created.ok) throw new Error('建档失败');
  const unit = store.getState().units.find((item) => item.characterId === created.character.id);
  if (!unit) throw new Error('角色单位未投影');
  const runtime = createCoreRuntime({ store, task: tasks, ...(taskRetry ? { taskRetry } : {}) });
  cleanups.push(runtime.start());
  const { element: dialog, unmount } = mountBattlefieldTaskDialog(
    { dispatch: emitCommand, subscribe: onState },
    document.body,
  );
  cleanups.push(unmount);
  const offEvents = onWorldEvent((event) => {
    if (event.type === 'task.retry.requested') dialog.openRetry(event.task);
    else if (event.type === 'task.retry.succeeded') dialog.completeRetry(event.result);
    else if (event.type === 'task.retry.failed') {
      taskRetryFailed = true;
      taskRetryFailureMessage = event.message;
      dialog.failRetry(event.taskId, event.message);
    }
  });
  cleanups.push(offEvents);
  return { store, tasks, character: created.character, unit, dialog };
}

function awaitingTask(harness: CoreHarness): CharacterTask {
  const task = harness.tasks.assignTask({ characterId: harness.character.id, prompt: '实现战场审批' });
  if (!task || !harness.tasks.startTask(task.id)) throw new Error('任务未能开工');
  const awaiting = harness.tasks.requestApproval(task.id, '一、读取源码\n二、最小改动\n三、真实验证');
  if (!awaiting) throw new Error('任务未能进入待审批');
  return awaiting;
}

function failedTask(harness: CoreHarness): CharacterTask {
  const task = harness.tasks.assignTask({ characterId: harness.character.id, prompt: '修复失败任务' });
  if (!task || !harness.tasks.startTask(task.id)) throw new Error('任务未能开工');
  const failed = harness.tasks.failTask(task.id, '真实验证失败');
  if (!failed) throw new Error('任务未能进入失败态');
  return failed;
}

function click(element: HTMLElement, action: string): void {
  const button = element.shadowRoot?.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
  if (!button) throw new Error(`找不到按钮：${action}`);
  button.click();
}

test('端到端：点击待审批单位弹出计划卡，批准后任务真实回到 running', () => {
  const h = coreHarness();
  const task = awaitingTask(h);

  emitWorldEvent({ type: 'unit.click', unitId: h.unit.id, mods: NO_MODS });

  expect(h.dialog.opened).toBe(true);
  expect(h.dialog.getAttribute('data-mode')).toBe('approval');
  expect(h.dialog.shadowRoot?.querySelector('[data-role="plan"]')?.textContent).toContain('最小改动');
  const approvedCount = () => (h.store.getState().tasks ?? []).filter((item) => item.approvedAt != null).length;
  expect(approvedCount()).toBe(0);
  click(h.dialog, 'approve');
  expect(h.store.getState().tasks?.find((item) => item.id === task.id)?.status).toBe('running');
  expect(approvedCount()).toBe(1);
  expect(h.dialog.opened).toBe(false);
  console.log('[task214-battlefield-approval]', JSON.stringify({
    before: 0,
    after: approvedCount(),
    status: h.store.getState().tasks?.find((item) => item.id === task.id)?.status,
  }));
});

test('审批卡手动关闭后，同一任务的后续广播不会重新弹出', () => {
  const h = coreHarness();
  awaitingTask(h);
  emitWorldEvent({ type: 'unit.click', unitId: h.unit.id, mods: NO_MODS });
  click(h.dialog, 'close');
  expect(h.dialog.opened).toBe(false);

  emitState(h.store.getState());

  expect(h.dialog.opened).toBe(false);
});

test('端到端：点击待审批单位弹出计划卡，驳回后保持待批并写 rejectedAt', () => {
  const h = coreHarness();
  const task = awaitingTask(h);

  emitWorldEvent({ type: 'unit.click', unitId: h.unit.id, mods: NO_MODS });
  click(h.dialog, 'reject');

  expect(h.store.getState().tasks?.find((item) => item.id === task.id)).toMatchObject({
    status: 'awaiting_approval',
    rejectedAt: expect.any(Number),
  });
  expect(h.dialog.opened).toBe(false);
});

function pendingEvaluation(taskId: string): EvalOptimizeLoopState {
  const now = Date.now();
  return {
    version: 1,
    loopId: `loop_${taskId}`,
    taskId,
    instanceId: 'wsp_sandbox',
    prompt: '修复失败任务',
    implementerId: 'worker',
    reviewerId: 'reviewer',
    workspace: { cwd: '/tmp', branch: 'stratix/test', baseCommit: 'a'.repeat(40) },
    verificationCommands: ['true'],
    status: 'needs_driver',
    currentAttempt: 1,
    maxAttempts: 1,
    createdAt: now - 1000,
    updatedAt: now - 1000,
    endedAt: null,
    budget: {
      timeoutMs: 60_000,
      deadlineAt: now + 60_000,
      maxOutputEvents: null,
      usedOutputEvents: 1,
      maxCostUnits: null,
      usedCostUnits: 0,
    },
    attempts: [{
      attempt: 1,
      status: 'rework',
      startedAt: now - 1000,
      endedAt: now - 900,
      implementation: { summary: '首轮实现', usage: { outputEvents: 1 }, claimedCompleted: true },
      verification: [],
      diff: {
        baseCommit: 'a'.repeat(40), headCommit: 'b'.repeat(40), patch: '', truncated: false,
        changes: { files: [], untracked: [] },
      },
      review: {
        reviewerId: 'reviewer', decision: 'rework', effectiveDecision: 'rework', summary: '需要再试一轮',
        differences: [], usage: { outputEvents: 1 },
      },
      failureReason: '需要再试一轮',
      reworkPrompt: null,
    }],
    humanAction: null,
    driverAction: {
      driverId: 'copilot', reason: 'max_attempts', summary: '已达到首轮上限', requestedAt: now - 800, automatic: false,
    },
    confirmations: [],
    audit: [],
  };
}

function resultEnvelope(taskId: string, evaluation: EvalOptimizeLoopState): TaskResultEnvelope {
  return {
    taskId,
    characterId: 'worker',
    instanceId: 'wsp_sandbox',
    driver: null,
    status: 'failed',
    failureCode: null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    evaluation: projectTaskResultEvaluation(evaluation),
  };
}

async function nodeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  return new Promise<Response>((resolve, reject) => {
    const request = http.request(url, {
      method: init?.method ?? 'GET',
      headers: init?.headers as Record<string, string> | undefined,
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const status = response.statusCode ?? 500;
        resolve({
          ok: status >= 200 && status < 300,
          status,
          json: async () => JSON.parse(text) as unknown,
        } as Response);
      });
    });
    request.on('error', reject);
    if (typeof init?.body === 'string') request.write(init.body);
    request.end();
  });
}

async function evaluationServer(taskId: string) {
  const store = createMemoryEvalOptimizeLoopStore();
  store.save(pendingEvaluation(taskId));
  const loops = createEvalOptimizeLoopService({
    store,
    getActiveDriver: () => 'copilot',
    implementer: {
      run: async () => ({ summary: '第二轮真实实现', claimedCompleted: true, usage: { outputEvents: 1 } }),
    },
    reviewer: {
      review: async (input) => ({
        reviewerId: input.reviewerId,
        decision: 'pass' as const,
        summary: '第二轮通过',
        differences: [],
        usage: { outputEvents: 1 },
      }),
    },
    verifier: { run: async () => [] },
    diffReader: {
      capture: async (input) => ({
        baseCommit: input.baseCommit,
        headCommit: 'c'.repeat(40),
        patch: '',
        truncated: false,
        changes: { files: [], untracked: [] },
      }),
    },
  });
  const tasks: TaskResultService = {
    get: async (id) => {
      const evaluation = loops.getForTask(id);
      return evaluation ? resultEnvelope(id, evaluation) : null;
    },
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  };
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', createTaskResultRoutes(tasks, loops));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => server.close());
  const address = server.address() as { port: number };
  return { loops, baseUrl: `http://127.0.0.1:${address.port}` };
}

test('端到端：右键失败单位，经确认卡提交 continue + additionalAttempts，真实追加轮次并回显', async () => {
  let h!: CoreHarness;
  const taskRetry: TaskRetryPort = (taskId, additionalAttempts) => {
    void runTaskRetry(taskId, additionalAttempts, async () => client.continueEvaluation(taskId, additionalAttempts));
  };
  h = coreHarness(taskRetry);
  const task = failedTask(h);
  const server = await evaluationServer(task.id);
  const client = createTaskBoardClient({ baseUrl: server.baseUrl, fetchImpl: nodeFetch });

  emitWorldEvent({ type: 'unit.focus-fire', unitId: h.unit.id });
  expect(h.dialog.getAttribute('data-mode')).toBe('retry');
  click(h.dialog, 'retry');

  // 同一用例的两次等待共用一份截止时刻 ⇒ 整条用例的等待总时长封顶在预算内。
  const waitDeadline = Date.now() + WAIT_BUDGET.budgetMs;
  // why 只等「confirmation 落库」，不把浮层 error 槽当失败信号（@fix task_1797856409561_20）：
  //   提交即消耗冷却（确认卡在 dispatch 前就 cooldown.start(characterId)），而完成渲染
  //   （completeRetry → render）的文案回退链是 `error 槽 ← this._error ?? coolingActive.reason`
  //   —— 成功路径的完成渲染也会把「冷却中 · 剩余 60s」灌进 error 槽（approval/retry 共用
  //   同一条 role="alert" 槽，text() 直写覆写）。负载下 waitFor 的轮询恰好落在
  //   「HTTP 确认已落库 + 完成渲染已发生」的合并窗口时，旧判据
  //   `(落库) || (error 槽非空)` 两个条件同时成立 ⇒ 读到冷却文案当失败 ⇒ 负载伪红；
  //   空载时轮询落在纯 HTTP 窗口（error=''）⇒ 假绿。失败的真实信号是 retry 域事件
  //   （task.retry.failed，runTaskRetry 的 catch 分支）；error 槽只留作超时诊断参考。
  await waitFor(
    () => (server.loops.getForTask(task.id)?.confirmations?.length ?? 0) === 1,
    'confirmation 落库',
    waitDeadline,
  );
  // 失败面复核：确认已落库而 retry 域已报失败 = 两条信号矛盾 ⇒ 如实上抛（真红不吞）。
  if (taskRetryFailed) throw new Error(`confirmation 失败：${taskRetryFailureMessage}`);
  const evaluation = server.loops.getForTask(task.id);
  expect(evaluation).toMatchObject({ currentAttempt: 2, maxAttempts: 2 });
  expect(evaluation?.confirmations?.[0]).toMatchObject({ decision: 'continue', additionalAttempts: 1 });
  await waitFor(
    () => h.dialog.shadowRoot?.querySelector('[data-role="result"]')?.textContent?.includes('上限 2') === true,
    '浮层显示真实轮次',
    waitDeadline,
  );
  expect(h.dialog.shadowRoot?.querySelector('[data-role="result"]')?.textContent).toContain(`当前第 ${evaluation?.currentAttempt} 轮`);
});
