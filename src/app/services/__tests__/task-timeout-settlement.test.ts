/**
 * 单测：硬超时到点结算的**延迟上界**（@since task_1797213020364_51）。
 *
 * 背景（R1 事故）：3600s 任务 08:15:10 到点，08:29 才 settle —— 迟到 ~14 分钟。
 *   终止链每一环都有界，但环与环的**衔接**没有总账：worker 收尾流迟迟不来、收尾链
 *   某段被拖住，任务就吊死在 running，库与回流全被拖住。
 *
 * 修复：task-service 兜底巡检（`reapTimedOutTasks`）—— 到点未结算的 running 任务，
 *   至多一个巡检周期内被**既有停止链**补杀（abort ⇒ runtime 杀树 ⇒ error 事件 ⇒
 *   failTaskWithRescue ⇒ task.failed 事件 ⇒ settle）。
 *   （终态码与文案的口径随 R2 换词：墙钟到点改落任务级前缀「墙钟超时：」⇒ 分类码
 *     wall_clock_timeout（@since task_1797796927240_3）；落库与回流仍走老路。）
 *
 * 覆盖三块：
 *   ① 主合同：runtime 真超时终止 + 兜底巡检双保险下，到点 → settle 的延迟 ≤ 1 个巡检周期
 *     + 收尾余量（真机口径 ≤ 5s 巡检周期；测试按导出常量 ÷ 25 折算 = 200ms 注入）；
 *   ② 误收防御：未到点（预算 50%）不收 —— 兜底绝不提前收尸；
 *   ③ 越界防御：running 但**本进程无执行现场**（重启后的旧账）不收 —— 收尸不越过进程边界。
 */

import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import { createTaskService, TASK_TIMEOUT_REAPER_SWEEP_INTERVAL_MS } from '../task-service';
import { createClaudeAdapter } from '../cli-transport/adapters/claude';
import { createCliTransport } from '../cli-transport/runtime';
import { createFakeProcessFactory } from '../../__tests__/helpers/fake-process';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await delay(10);
  }
}

/** 巡检周期按真机口径折算注入（5s ÷ 25 = 200ms），延迟断言才能压进 jest 预算。 */
const SWEEP_INTERVAL_MS = Math.round(TASK_TIMEOUT_REAPER_SWEEP_INTERVAL_MS / 25);

/** 服务级夹具：假 transport + 单角色 store + manager + service（与 session-silence.test.ts 同源）。 */
function buildHarness(characterId: string, transportOverride?: Parameters<typeof createCliTransport>[1]) {
  resetBus();
  const fake = createFakeProcessFactory({ autoClose: false, pid: 424270 });
  const transport = createCliTransport(createClaudeAdapter(), transportOverride ?? { factory: fake.factory });
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [{
      id: characterId,
      name: '硬超时核算员',
      persona: '验证到点结算不吊死。',
      level: 1,
      experience: 0,
      agentKind: 'claude-code',
      skinId: null,
      externalSessionId: null,
    }],
    detectedAgents: [
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ],
    units: [],
  }));
  const manager = createTaskManager({ store });
  const settled: string[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport: () => transport,
    logger: () => { /* 静默 */ },
    onTaskSettled: (record) => { settled.push(`${record.id}:${record.status}`); },
    // 兜底巡检周期按真机口径等比缩小（5s → 200ms）：断言口径随导出常量走，服务语义不变。
    timeoutReaperSweepIntervalMs: SWEEP_INTERVAL_MS,
  });
  return { fake, store, manager, service, settled };
}

describe('task-service：硬超时到点结算的延迟上界（task_1797213020364_51）', () => {
  test('① 到点后至多一个巡检周期内 settle（timeout 或兜底 aborted 二选一）', async () => {
    const { fake, store, manager, service, settled } = buildHarness('ch-reaper');
    const stop = service.start();
    try {
      const task = manager.assignTask({
        characterId: 'ch-reaper',
        prompt: '跑满硬超时，验证到点结算',
        timeoutMs: 300,
      });
      if (!task) throw new Error('派发失败');
      const current = () => store.getState().tasks?.find((item) => item.id === task.id);

      await waitFor(() => current()?.status === 'running');
      const deadlineAt = Date.now() + 300;

      // worker 永不出声、永不退出 ⇒ runtime 定时器与兜底巡检都得上场，谁先到谁收。
      // 预算 = 一个巡检周期（200ms）+ runtime 终止/收尾的有界余量（500ms）。
      const budgetMs = SWEEP_INTERVAL_MS + 500;
      await waitFor(() => current()?.status === 'failed');
      const settleLag = Date.now() - deadlineAt;
      expect(settleLag).toBeLessThanOrEqual(budgetMs);

      // 双保险二选一：runtime 定时器先到点，或兜底巡检收尸先动手 —— 两条路在 transport 层
      //   都归 timeout（收尸 abort 带「硬超时到点仍未结算，兜底巡检强制收尾」，runtime 按首因
      //   timeout 收尾），app 结算面统一改落任务级前缀「墙钟超时：」
      //   （@since task_1797796927240_3 · R2：wall_clock_timeout 分类码）。
      //   why 钉前缀而不是「包含某个词」：前缀即判据的一半（taskFailureCode 靠首句前缀反推码）
      //   ⇒ 断言收紧到前缀本身，才真在钉「墙钟到点 ⇒ 结算文案前缀『墙钟超时：』」。
      //   （R2 之前的「执行超时 / 已中断 / 兜底巡检」三词已随之退场，本用例不再放行它们。）
      const output = current()?.output ?? '';
      expect(output.startsWith('墙钟超时：')).toBe(true);

      // 终态副作用恰好一次：回流回调与 task.failed 事件（settle）各至多一条。
      expect(settled).toEqual([`${task.id}:failed`]);
    } finally {
      stop();
      resetBus();
    }
  });

  test('② 未到点（预算 50%）：兜底不收 —— 绝不提前收尸', async () => {
    const { fake, store, manager, service } = buildHarness('ch-reaper-early');
    const stop = service.start();
    try {
      const task = manager.assignTask({
        characterId: 'ch-reaper-early',
        prompt: '还没到点，不许动我',
        timeoutMs: 400,
      });
      if (!task) throw new Error('派发失败');
      const current = () => store.getState().tasks?.find((item) => item.id === task.id);
      await waitFor(() => current()?.status === 'running');

      // 只跑到预算的一半（200/400ms）：此刻任何巡检拍都不得动手。
      await delay(200);
      expect(current()?.status).toBe('running');
      expect(fake.kills).toEqual([]);

      // 然后放它自然跑完（正常 done 收尾），证明前面不是「碰巧还没轮到巡检」。
      fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
      fake.close(0);
      await waitFor(() => current()?.status === 'completed');
      expect(fake.kills).toEqual([]);
    } finally {
      stop();
      resetBus();
    }
  });

  test('③ running 但本进程无执行现场：兜底不收 —— 收尸不越过进程边界', async () => {
    // 模拟「重启后的 running 旧账」：先在 core 里直接造一条 running 行（queued → running，
    // 无进程、无执行环），**之后**才 start() 服务 —— 巡检器挂上了，但 activeRuns 是空的。
    const { fake, store, manager, service } = buildHarness('ch-reaper-ghost');
    const task = manager.assignTask({
      characterId: 'ch-reaper-ghost',
      prompt: '重启遗留的 running 行',
      timeoutMs: 100,
    });
    if (!task) throw new Error('派发失败');
    manager.startTask(task.id);
    const current = () => store.getState().tasks?.find((item) => item.id === task.id);
    expect(current()?.status).toBe('running');

    const stop = service.start();
    try {
      // 到点（100ms）远早于两个巡检周期：若兜底越界收尸，这里早就 failed 了。
      await delay(SWEEP_INTERVAL_MS * 2 + 150);
      expect(current()?.status).toBe('running');
      // 从头到尾连进程都没拉起过，更没有杀进程 —— 收尸绝不动「别的进程」。
      expect(fake.calls).toEqual([]);
      expect(fake.kills).toEqual([]);
    } finally {
      stop();
      resetBus();
    }
  });
});
