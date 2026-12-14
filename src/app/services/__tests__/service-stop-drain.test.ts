/**
 * 单测：服务关停时受控收掉**在跑**的任务（task_1797225421795_18；R2 修正 task_1797229384641_22）。
 *
 * 背景：gateway 关停链会调 service.stop() —— 关停不能只关泵闸清定时器就拍屁股走人，
 *   **本进程真有执行现场**的轮次（跑着的 CLI 进程）得走**既有受控停止入口**收干净：
 *   abort ⇒ 杀进程树 ⇒ 远端中止 ⇒ 失败现场保存落库；
 *   收尾要等 transport 杀树与失败落库，等待必须有上界（gateway 10s 强退预算里留余量），
 *   到界没收完的如实记日志并继续关停（不卡进程退出）。
 *
 * ============ R2（task_1797229384641_22）对上一轮 WIP（fc12907d）的修正 ============
 * ① **收尾范围收窄到「本进程真有执行现场」的**：排队中的任务与待批准的挂单**都不收**。
 *    why：这两类都没有进程可杀，而按既有契约它们本来就该活过重启 ——
 *      排队活：开机 `requeueOnBoot()` 交还任务泵（stratix-gateway/service/stratix-service.ts
 *              「taskService.requeueOnBoot();」）；
 *      挂单：  task_249 的跨重启可续办（task-continuation-store.ts 文件头：「P0-1 要求把这条
 *              续段做成**跨重启可续办**」）。
 *    受控关停**就是**一次重启 ⇒ 在关停时把它们判死/取消，等于每次发版都吃掉用户还没跑的活。
 *    收窄后，既有「重启恢复」一族用例（审批续段跨重启恢复，task_249）恢复为绿 —— 它们验的正是
 *    **生产重启路径**（stop() → start()），不是「崩溃模拟」。
 * ② **stop() 同步清掉巡检器定时器**：上一轮把清定时器挪进了收尾协程的 finally ——
 *    「stop 后不留定时器」是既有接线合同（定时器个数被两条既有用例数着：
 *    task-service.test.ts 的巡检器用例、stratix-gateway/service 的 F-06 用例）。
 * ③ **停服窗口内不接批准**：收尾把退订（off()）排在收尾之后，这段窗口本实例还订阅着总线；
 *    照常续发会**双发**，更糟的是旧实例**先消费掉续段凭据**（consumeContinuationRecord）——
 *    重启后的新实例随后找不到记录，挂单续发直接断。
 *
 * 覆盖三态 + 上界 + 重启恢复 + 测试旋钮：
 *   ① 在跑：stopTask（task_252 的唯一权威入口）→ failed（已中断：服务关停…），落库/回流各一次；
 *   ② 排队：**不收** —— 留 queued（开机由 requeueOnBoot 交还任务泵）；
 *   ③ 待批准：**不收** —— 留 awaiting_approval（task_249 跨重启可续办），审批占位不释放；
 *   ④ 上界：收尾等不到 → 如实记日志、继续关停（不卡退出、不改状态装作已停）；
 *   ⑤ 缺省上界常量与关停原因（导出契约，gateway 接线依据）；
 *   ⑥ stop 后 start 恢复服务：无双订阅、无双落库（等收尾完再重启）；
 *   ⑦ 测试旋钮 `serviceStopDrainEnabled: false` = 崩溃模拟语义：在跑的**不**被收（不落 failed）；
 *   ⑧ stop() 同步清掉巡检器定时器（stop 后不留定时器）；
 *   ⑨ stop 后**不等收尾**立刻 start：无双订阅（一次 failed 只落库/回流一次，收尾窗口里旧订阅让位）。
 *
 * transport 全打桩（脚本化事件序列），core 侧真 store + 真 task manager —— 与
 * src/app/__tests__/task-service.test.ts 的 task_252 块同一夹具口径。
 */

import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { AgentKind, CharacterTask, CharacterView, DetectedAgent } from '../../../core/types';
import type { SpawnOptions, TransportEvent } from '../cli-transport/transport';
import { taskFailureCode } from '../task-result';
import {
  SERVICE_STOP_DRAIN_TIMEOUT_MS,
  SERVICE_STOP_STOP_REASON,
  createTaskService,
  type TaskPersistRecord,
  type TaskTransportFactory,
} from '../task-service';

// ============================================================================
// 夹具
// ============================================================================

const character: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

/** plan-first 人设（persona 里带 RULES 词 —— 派发追加 PLAN_WAIT 指令走审批门）。 */
const planFirstCharacter: CharacterView = {
  ...character,
  id: 'ch-3',
  name: '参谋长',
  persona: '严谨的参谋长。\n# 行为规则 RULES\n- 先出计划，经批准后再执行',
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

interface SpawnRecord {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
  readonly kind: AgentKind;
}

type Script = (record: SpawnRecord) => AsyncGenerator<TransportEvent>;

function scripted(...events: TransportEvent[]): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  };
}

/**
 * 挂起脚本：吐一条 message 后**等 AbortSignal**，被中止时按 transport 的既有口径收尾
 * （error{aborted}）—— 复刻 cli-transport 的终止路径（真实实现里是 killTree 杀进程树）。
 */
function abortableScript(message = '开工了'): Script {
  return async function* script(record): AsyncGenerator<TransportEvent> {
    yield { type: 'message', text: message };
    const signal = record.options?.signal;
    if (!signal) return;
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
  };
}

/** 永不收尾的脚本：等 AbortSignal 也不走 —— 复刻「杀不动/挂死」的执行现场（验上界行为）。 */
function neverEndingScript(): Script {
  return async function* script(record): AsyncGenerator<TransportEvent> {
    yield { type: 'message', text: '开工了，然后没了声音' };
    const signal = record.options?.signal;
    if (!signal) await new Promise<void>(() => { /* 永不 resolve */ });
    else
      await new Promise<void>((resolve) => {
        // 被中止也不收尾（挂死的现场）：abort 只把 promise 挂到下一个永不来的节拍上
        signal.addEventListener('abort', () => {
          void new Promise<void>(() => { /* 永不 resolve */ }).then(() => resolve());
        }, { once: true });
      });
    yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
  };
}

/** 打桩 transport 工厂：按调用次序消耗脚本（脚本用尽后复用最后一个）。 */
function makeFactory(scripts: Script[]): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  let index = 0;
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      const record: SpawnRecord = { prompt, options, kind };
      calls.push(record);
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      const run = script(record);
      return { [Symbol.asyncIterator]: () => run };
    },
  });
  return { factory, calls };
}

let idSeq = 0;

interface HarnessOptions {
  readonly characters?: readonly CharacterView[];
  readonly scripts?: Script[];
  /** 服务日志口（上界行为的断言用）；缺省静默。 */
  readonly logger?: (line: string) => void;
  /** 关停收尾的等待上界注入（only 测试旋钮）；缺省 = 服务缺省 8000ms。 */
  readonly drainTimeoutMs?: number;
  /**
   * 受控收尾开关（**only 测试旋钮**）：缺省 true = 生产语义「受控关停」；
   * false = 「进程崩溃模拟」语义（没有受控收尾，旧的 stop() 行为逐字不变）。
   */
  readonly drainEnabled?: boolean;
}

interface Harness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: ReturnType<typeof createStore>;
  readonly calls: SpawnRecord[];
  readonly persisted: TaskPersistRecord[];
  readonly settled: TaskPersistRecord[];
  readonly stop: () => void;
}

function makeHarness(options: HarnessOptions = {}): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [...(options.characters ?? [character])],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => 1234,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const { factory, calls } = makeFactory(options.scripts ?? [scripted()]);
  const persisted: TaskPersistRecord[] = [];
  const settled: TaskPersistRecord[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: (record) => persisted.push(record),
    onTaskSettled: (record) => settled.push(record),
    pushNotice: (notice) => store.pushNotice(notice),
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.drainTimeoutMs !== undefined
      ? { serviceStopDrainTimeoutMs: options.drainTimeoutMs }
      : {}),
    ...(options.drainEnabled !== undefined
      ? { serviceStopDrainEnabled: options.drainEnabled }
      : {}),
  });
  const stop = service.start();
  return { service, manager, store, calls, persisted, settled, stop };
}

/** 等微任务跑几拍（fire-and-forget 的 runTask / 收尾协程靠微任务推进，给足裕量）。 */
async function flush(times = 48): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等某个条件成立（收尾链里有真定时器 ⇒ 不能只靠微任务拍数）。 */
async function waitFor(ok: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${what}`);
    await delay(5);
  }
}

function taskOf(h: Harness, taskId: string): CharacterTask | undefined {
  return h.store.getState().tasks?.find((t) => t.id === taskId);
}

// ============================================================================
// 用例
// ============================================================================

describe('服务关停受控收尾（task_1797225421795_18 · R2 修正 task_1797229384641_22）', () => {
  test('① 在跑任务：stop() 走既有受控停止 → failed（已中断：服务关停…），落库/回流各一次', async () => {
    const logs: string[] = [];
    const h = makeHarness({ scripts: [abortableScript()], logger: (line) => logs.push(line) });
    const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '跑很久的活' });
    expect(task).not.toBeNull();
    await flush();
    expect(taskOf(h, task!.id)?.status).toBe('running');

    h.stop();
    await waitFor(
      () => taskOf(h, task!.id)?.status === 'failed',
      '在跑任务被收成 failed',
    );
    await flush();

    // 终态：既有六态里的 failed；原因以「已中断：」开头（failureCode 仍是 aborted）且带关停原因
    const stored = taskOf(h, task!.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.output).toContain('已中断：');
    expect(stored?.output).toContain(SERVICE_STOP_STOP_REASON);
    expect(taskFailureCode({ status: 'failed', output: stored!.output ?? '' })).toBe('aborted');

    // 落库 / 回流各一次（不双收尾）；角色占位释放
    expect(h.persisted.filter((r) => r.id === task!.id && r.status === 'failed')).toHaveLength(1);
    expect(h.settled.filter((r) => r.id === task!.id && r.status === 'failed')).toHaveLength(1);
    expect(h.service.isBusy('ch-1')).toBe(false);

    // 收得干净：没有「到界未能确认中止」的告警日志
    expect(logs.some((line) => line.includes('未能确认中止'))).toBe(false);
  });

  test('② 排队任务：**不收** —— 留 queued（无执行现场，且开机由 requeueOnBoot 交还任务泵）', async () => {
    const h = makeHarness({ scripts: [abortableScript()] });
    const running = h.manager.assignTask({ characterId: 'ch-1', prompt: '跑很久的活' });
    expect(running).not.toBeNull();
    await flush();
    const queued = h.manager.assignTask({ characterId: 'ch-1', prompt: '排队的活' });
    expect(queued).not.toBeNull();
    await flush();
    expect(taskOf(h, queued!.id)?.status).toBe('queued');

    h.stop();
    await waitFor(
      () => taskOf(h, running!.id)?.status === 'failed',
      '在跑的那条被收成 failed',
    );
    await flush();

    // 在跑的那条被收成 failed；排队的那条**不动** —— 它没有执行现场，
    // 按既有契约它该活过重启（开机 requeueOnBoot 交还任务泵开跑）。
    expect(taskOf(h, running!.id)?.status).toBe('failed');
    expect(taskOf(h, queued!.id)?.status).toBe('queued');
    expect(h.persisted.filter((r) => r.id === queued!.id && r.status === 'cancelled')).toHaveLength(0);
    expect(h.settled.filter((r) => r.id === queued!.id)).toHaveLength(0);
  });

  test('③ 待批准挂单：**不收** —— 留 awaiting_approval（task_249 契约：挂单跨重启可续办）', async () => {
    const h = makeHarness({ characters: [planFirstCharacter], scripts: [scripted(
      { type: 'session', sessionId: 'plan-sess-7' },
      { type: 'message', text: '一、摸底。\n二、动手。\nPLAN_WAIT\n' },
      { type: 'done', exitCode: 0, text: '一、摸底。\n二、动手。\nPLAN_WAIT\n', sessionId: 'plan-sess-7' },
    )] });
    const task = h.manager.assignTask({ characterId: 'ch-3', prompt: '重构登录模块' });
    expect(task).not.toBeNull();
    await flush();
    expect(taskOf(h, task!.id)?.status).toBe('awaiting_approval');
    expect(h.service.isBusy('ch-3')).toBe(true);

    h.stop();
    await flush();

    // 挂单原样留下：不被判死、不释放审批占位（重启后由新实例水合，用户批准后继续）
    const stored = taskOf(h, task!.id);
    expect(stored?.status).toBe('awaiting_approval');
    expect(stored?.output ?? '').not.toContain(SERVICE_STOP_STOP_REASON);
    expect(h.service.isBusy('ch-3')).toBe(true);
    // 没有 failed 落库 / 回流（挂单不是终态）
    expect(h.persisted.filter((r) => r.id === task!.id && r.status === 'failed')).toHaveLength(0);
    expect(h.settled.filter((r) => r.id === task!.id && r.status === 'failed')).toHaveLength(0);
  });

  test('④ 上界行为：收尾等不到 → 如实记日志并继续关停（不卡退出、不改状态装作已停）', async () => {
    const logs: string[] = [];
    const h = makeHarness({
      scripts: [neverEndingScript()],
      logger: (line) => logs.push(line),
      drainTimeoutMs: 120,
    });
    const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '跑不完的活' });
    expect(task).not.toBeNull();
    await flush();
    expect(taskOf(h, task!.id)?.status).toBe('running');

    h.stop();
    const t0 = Date.now();
    // 收尾协程的 while 排空用的是真定时器（setTimeout(0)）—— 用真实等待兜住 120ms 预算
    await delay(400);
    const elapsed = Date.now() - t0;

    // 到界如实记账（带任务 id 与「未能确认中止」），且 stop() 没有卡死（400ms 内走完）
    expect(logs.some((line) => line.includes('未能确认中止') && line.includes(task!.id))).toBe(true);
    expect(elapsed).toBeLessThan(1000);
    expect(elapsed).toBeGreaterThanOrEqual(115);

    // 如实：没确认中止就不改状态装作已停 —— 状态仍 running，交给重启后的对账收
    expect(taskOf(h, task!.id)?.status).toBe('running');
    // 继续关停：订阅已退订 —— 窗口里新派的任务不被消费（留 queued，既有契约口径）
    h.manager.assignTask({ characterId: 'ch-1', prompt: '停服窗口的任务' });
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(h.store.getState().tasks!.at(-1)?.status).toBe('queued');
  }, 10000);

  test('⑤ 缺省上界常量与关停原因（导出契约，gateway 接线依据）', () => {
    // gateway 的强退预算是 10s（SHUTDOWN_TIMEOUT_MS=10000）—— 收尾上界必须小于它
    expect(SERVICE_STOP_DRAIN_TIMEOUT_MS).toBeLessThan(10000);
    expect(typeof SERVICE_STOP_STOP_REASON).toBe('string');
    expect(SERVICE_STOP_STOP_REASON.length).toBeGreaterThan(0);
  });

  test('⑥ stop 后 start 恢复服务：无双订阅、无双落库', async () => {
    const h = makeHarness({
      scripts: [
        abortableScript(),
        scripted({ type: 'done', exitCode: 0, text: '重启后的活干完了。', sessionId: null }),
      ],
    });
    const first = h.manager.assignTask({ characterId: 'ch-1', prompt: '重启前在跑的活' });
    expect(first).not.toBeNull();
    await flush();
    h.stop();
    await waitFor(
      () => taskOf(h, first!.id)?.status === 'failed',
      '重启前在跑的活被收成 failed',
    );
    await flush();

    // 重启：恢复消费
    const stop2 = h.service.start();
    const second = h.manager.assignTask({ characterId: 'ch-1', prompt: '重启后的活' });
    expect(second).not.toBeNull();
    await waitFor(
      () => taskOf(h, second!.id)?.status === 'completed',
      '重启后的活收尾',
    );
    expect(h.calls).toHaveLength(2);
    // completed 只落一次库 / 回流一次（无双订阅的重复收尾）
    expect(h.persisted.filter((r) => r.id === second!.id && r.status === 'completed')).toHaveLength(1);
    expect(h.settled.filter((r) => r.id === second!.id && r.status === 'completed')).toHaveLength(1);
    stop2();
  });

  test('⑦ 测试旋钮 serviceStopDrainEnabled: false = 崩溃模拟语义：在跑的**不**被收', async () => {
    const logs: string[] = [];
    const h = makeHarness({
      scripts: [abortableScript()],
      logger: (line) => logs.push(line),
      drainEnabled: false,
    });
    const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '跑很久的活' });
    expect(task).not.toBeNull();
    await flush();
    expect(taskOf(h, task!.id)?.status).toBe('running');

    h.stop();
    await flush();

    // 崩溃模拟：没有受控收尾 —— 不 abort、不落 failed、不回流（旧 stop() 行为，逐字不变）
    expect(taskOf(h, task!.id)?.status).toBe('running');
    expect(h.persisted.filter((r) => r.id === task!.id && r.status === 'failed')).toHaveLength(0);
    expect(h.settled.filter((r) => r.id === task!.id)).toHaveLength(0);
    // 收尾相关的日志一条都没有（根本没发起收尾）
    expect(logs.some((line) => line.includes('服务关停'))).toBe(false);
  });

  test('⑧ stop() 同步清掉巡检器定时器（既有接线合同：stop 后不留定时器）', () => {
    jest.useFakeTimers();
    try {
      const h = makeHarness({ scripts: [abortableScript()] });
      // 起环后有巡检器的定时器在跑
      expect(jest.getTimerCount()).toBeGreaterThan(0);

      h.stop();
      // 同步段就清掉了 —— stop() 一返回，定时器已经没了
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('⑨ stop 后不等收尾立刻 start：无双订阅（一次 failed 只落库/回流一次）', async () => {
    const h = makeHarness({
      scripts: [
        abortableScript(),
        scripted({ type: 'done', exitCode: 0, text: '重启后的活干完了。', sessionId: null }),
      ],
    });
    const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '跑很久的活' });
    expect(task).not.toBeNull();
    await flush();
    expect(taskOf(h, task!.id)?.status).toBe('running');

    h.stop();
    // **不**等收尾结束，同一拍就重启（start 在 stop 返回后可立即调用：stop 同步清 null）。
    // 旧订阅此刻必须让位 —— 否则新旧两条并存到收尾结束，这个窗口里的每个事件被处理两次。
    const stop2 = h.service.start();

    await waitFor(() => taskOf(h, task!.id)?.status === 'failed', '在跑任务被收成 failed');
    await flush();
    // failed 事件落在「收尾未完 + 已重启」的窗口里：只允许处理一次
    expect(h.persisted.filter((r) => r.id === task!.id && r.status === 'failed')).toHaveLength(1);
    expect(h.settled.filter((r) => r.id === task!.id && r.status === 'failed')).toHaveLength(1);

    // 重启后的新活照常跑、completed 恰好各一次（无双订阅残留）
    const second = h.manager.assignTask({ characterId: 'ch-1', prompt: '重启后的活' });
    expect(second).not.toBeNull();
    await waitFor(() => taskOf(h, second!.id)?.status === 'completed', '重启后的活收尾');
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.persisted.filter((r) => r.id === second!.id && r.status === 'completed')).toHaveLength(1);
    expect(h.settled.filter((r) => r.id === second!.id && r.status === 'completed')).toHaveLength(1);
    stop2();
  });
});
