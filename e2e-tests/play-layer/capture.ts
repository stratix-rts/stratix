import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';
import { createServer } from 'vite';

import type { TransportEvent } from '../../src/app/services/cli-transport/transport';
import {
  createEvalOptimizeLoopService,
  createMemoryEvalOptimizeLoopStore,
  type EvalOptimizeLoopState,
} from '../../src/app/services/eval-optimize-loop';
import { runTaskRetry } from '../../src/app/services/task-retry';
import { emitCommand, emitWorldEvent, onWorldEvent } from '../../src/core/bus';
import { createStore } from '../../src/core/store';
import { attachWorldSyncEndpoint } from '../../src/stratix-gateway/api/websocket/world-sync/endpoint';
import { createStratixService } from '../../src/stratix-gateway/service/stratix-service';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = path.join(ROOT, 'reports', 'play-layer');

function pendingEvaluation(taskId: string): EvalOptimizeLoopState {
  const now = Date.now();
  return {
    version: 1,
    loopId: `loop_${taskId}`,
    taskId,
    instanceId: 'wsp_sandbox',
    prompt: '集火截图真实任务',
    implementerId: 'worker',
    reviewerId: 'reviewer',
    workspace: { cwd: ROOT, branch: 'stratix/task_1797067597906_22', baseCommit: 'a'.repeat(40) },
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

async function* echoTransport(): AsyncGenerator<TransportEvent> {
  yield { type: 'message', text: '真实任务完成输出' };
  yield { type: 'done', exitCode: 0, text: '真实任务完成输出', sessionId: null };
}

async function main() {
  const store = createStore();
  const evaluationStore = createMemoryEvalOptimizeLoopStore();
  const loops = createEvalOptimizeLoopService({
    store: evaluationStore,
    getActiveDriver: () => 'copilot',
    implementer: { run: async () => ({ summary: '第二轮真实实现', claimedCompleted: true, usage: { outputEvents: 1 } }) },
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
  const service = createStratixService({
    store,
    taskExecution: { createTransport: () => ({ spawn: () => echoTransport() }) },
    taskRetry: (taskId, additionalAttempts) => {
      void runTaskRetry(taskId, additionalAttempts, async () => {
        const driverId = loops.getForTask(taskId)?.driverAction?.driverId;
        if (!driverId) throw new Error('这条任务当前没有可确认的活跃副驾请求');
        const state = await loops.decideForTask(taskId, {
          driverId,
          decision: 'continue',
          summary: '战场集火：用户确认追加一轮尝试',
          additionalAttempts,
        });
        return state ? {
          taskId: state.taskId,
          status: state.status,
          currentAttempt: state.currentAttempt,
          maxAttempts: state.maxAttempts,
          confirmationCount: state.confirmations?.length ?? 0,
        } : null;
      });
    },
  });
  service.store.setDetectedAgents([
    { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
  ]);
  const server = http.createServer();
  attachWorldSyncEndpoint(server, {
    store,
    dispatch: emitCommand,
    dispatchEvent: emitWorldEvent,
    subscribeWorldEvents: onWorldEvent,
  });
  await new Promise<void>((resolve) => server.listen(7524, '127.0.0.1', resolve));
  const vite = await createServer({
    root: ROOT,
    server: { host: '127.0.0.1', port: 7523, strictPort: true },
    logLevel: 'error',
  });
  await vite.listen();
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
    console.error(`[browser] ${error.stack ?? error.message}`);
  });
  try {
    await page.goto('http://127.0.0.1:7523/e2e-tests/play-layer/index.html');
    await page.waitForFunction(() => {
      const app = (window as unknown as { __play?: { connected: () => boolean } }).__play;
      return app?.connected() === true;
    }, { timeout: 30_000 });
    await page.evaluate(() => {
      (window as unknown as { __play: { emitCommand: (command: unknown) => void } }).__play.emitCommand({
        type: 'character.create', name: '衡镜验收员', agentKind: 'claude-code', skinId: 'skin-default',
      });
    });
    await page.waitForFunction(() => {
      const app = (window as unknown as { __play: { snapshot: () => { units: unknown[] } } }).__play;
      return app.snapshot().units.length === 1;
    });
    const characterId = service.store.getState().characters[0]!.id;
    const unitId = service.store.getState().units[0]!.id;

    emitCommand({ type: 'task.assign', characterId, prompt: '战场计划卡真实验收' });
    const awaitingTaskId = service.store.getState().tasks?.at(-1)?.id;
    if (!awaitingTaskId) throw new Error('待审批任务未创建');
    service.task.startTask(awaitingTaskId);
    service.task.requestApproval(awaitingTaskId, '一、读取真实模块\n二、实施最小改动\n三、运行真实验证');
    await page.evaluate((id) => {
      (window as unknown as { __play: { emitWorldEvent: (event: unknown) => void } }).__play.emitWorldEvent({
        type: 'unit.click', unitId: id, mods: { shift: false, ctrl: false, meta: false, alt: false },
      });
    }, unitId);
    const approval = page.locator('strat-battlefield-task-dialog[data-mode="approval"]');
    await approval.waitFor({ state: 'visible' });
    await page.screenshot({ path: path.join(SHOTS, 'approval-card.png'), fullPage: false });
    await approval.locator('[data-action="close"]').click();

    emitCommand({ type: 'task.assign', characterId, prompt: '集火确认真实验收' });
    const failedTaskId = service.store.getState().tasks?.at(-1)?.id;
    if (!failedTaskId) throw new Error('失败任务未创建');
    service.task.startTask(failedTaskId);
    service.task.failTask(failedTaskId, '首轮真实验证失败');
    evaluationStore.save(pendingEvaluation(failedTaskId));
    await page.evaluate((id) => {
      (window as unknown as { __play: { emitWorldEvent: (event: unknown) => void } }).__play.emitWorldEvent({
        type: 'unit.focus-fire', unitId: id,
      });
    }, unitId);
    const retry = page.locator('strat-battlefield-task-dialog[data-mode="retry"]');
    await retry.waitFor({ state: 'visible' });
    await retry.locator('[data-action="retry"]').click();
    await page.waitForFunction(() => {
      const host = document.querySelector('strat-battlefield-task-dialog');
      return host?.shadowRoot?.querySelector('[data-role="result"]')?.textContent?.includes('上限 2') === true;
    });
    const confirmed = loops.getForTask(failedTaskId);
    if (confirmed?.confirmations?.[0]?.additionalAttempts !== 1 || confirmed.maxAttempts !== 2) {
      throw new Error('集火未真实追加轮次');
    }
    await page.screenshot({ path: path.join(SHOTS, 'focus-confirmation.png'), fullPage: false });
    await retry.locator('[data-action="close"]').click();

    emitCommand({ type: 'task.assign', characterId, prompt: '完成并结算真实经验' });
    await page.waitForFunction(() => {
      const app = (window as unknown as { __play: { snapshot: () => {
        characters: Array<{ experience: number }>;
        tasks?: Array<{ status: string }>;
      } } }).__play;
      const state = app.snapshot();
      return state.tasks?.some((task) => task.status === 'completed') && state.characters[0]!.experience > 0;
    });
    await page.screenshot({ path: path.join(SHOTS, 'completion-exp.png'), fullPage: false });

    if (errors.length > 0) throw new Error(`浏览器错误：${errors.join(' | ')}`);
    console.log(`截图已落盘：${SHOTS}/approval-card.png`);
    console.log(`截图已落盘：${SHOTS}/focus-confirmation.png`);
    console.log(`截图已落盘：${SHOTS}/completion-exp.png`);
    console.log(`集火真实轮次：${confirmed.currentAttempt}/${confirmed.maxAttempts}，confirmation=${confirmed.confirmations?.length}`);
  } finally {
    await browser.close();
    await vite.close();
    service.stop();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
