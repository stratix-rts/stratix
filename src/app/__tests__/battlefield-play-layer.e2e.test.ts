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

const NO_MODS = { shift: false, ctrl: false, meta: false, alt: false };
let cleanups: Array<() => void> = [];

beforeEach(() => {
  resetBus();
  cleanups = [];
});

afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  document.body.innerHTML = '';
  resetBus();
});

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 5000) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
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
    else if (event.type === 'task.retry.failed') dialog.failRetry(event.taskId, event.message);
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

  await waitFor(
    () => (server.loops.getForTask(task.id)?.confirmations?.length ?? 0) === 1
      || (h.dialog.shadowRoot?.querySelector('[data-role="error"]')?.textContent?.length ?? 0) > 0,
    'confirmation 落库',
  );
  const failure = h.dialog.shadowRoot?.querySelector('[data-role="error"]')?.textContent;
  if (failure) throw new Error(`confirmation 失败：${failure}`);
  const evaluation = server.loops.getForTask(task.id);
  expect(evaluation).toMatchObject({ currentAttempt: 2, maxAttempts: 2 });
  expect(evaluation?.confirmations?.[0]).toMatchObject({ decision: 'continue', additionalAttempts: 1 });
  await waitFor(() => h.dialog.shadowRoot?.querySelector('[data-role="result"]')?.textContent?.includes('上限 2') === true, '浮层显示真实轮次');
  expect(h.dialog.shadowRoot?.querySelector('[data-role="result"]')?.textContent).toContain(`当前第 ${evaluation?.currentAttempt} 轮`);
});

