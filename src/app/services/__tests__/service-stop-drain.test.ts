/**
 * 单测：服务关停时受控收掉在跑任务（task_1797225421795_18）。
 *
 * 背景：gateway 关停链会调 service.stop() —— 关停不能只关泵闸清定时器就拍屁股走人，
 *   在跑的 CLI 进程、待批准的挂单、排队的任务都得走**既有受控停止入口**收干净；
 *   收尾要等 transport 杀树与失败落库，等待必须有上界（gateway 10s 强退预算里留余量），
 *   到界没收完的如实记日志并继续关停（不卡进程退出）。
 *
 * 覆盖三态 + 上界 + 重启恢复：
 *   ① 在跑：stopTask（task_252 的唯一权威入口）→ failed（已中断：服务关停…），落库/回流各一次；
 *   ② 排队：core 的既有 cancelTask（服务侧不另立取消口径）→ cancelled；
 *   ③ 待批准：stopTask 的 awaiting 分支 → failed，审批占位释放；
 *   ④ 上界：收尾等不到 → 如实记日志、继续关停（不卡退出、不改状态装作已停）；
 *   ⑤ 重启恢复：stop 后 start 正常续服，无双订阅、无双落库。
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

function taskOf(h: Harness, taskId: string): CharacterTask | undefined {
  return h.store.getState().tasks?.find((t) => t.id === taskId);
}

// ============================================================================
// 用例
// ============================================================================

describe('服务关停受控收尾（task_1797225421795_18）', () => {
  test('① 在跑任务：stop() 走既有受控停止 → failed（已中断：服务关停…），落库/回流各一次', async () => {
    const logs: string[] = [];
    const h = makeHarness({ scripts: [abortableScript()], logger: (line) => logs.push(line) });
    const task = h.manager.assignTask({ characterId: 'ch-1', prompt: '跑很久的活' });
    expect(task).not.toBeNull();
    await flush();
    expect(taskOf(h, task!.id)?.status).toBe('running');

    h.stop();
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

  test('② 排队任务：走 core 的既有 cancelTask → cancelled（服务侧不另立取消口径）', async () => {
    const h = makeHarness({ scripts: [abortableScript()] });
    const running = h.manager.assignTask({ characterId: 'ch-1', prompt: '跑很久的活' });
    expect(running).not.toBeNull();
    await flush();
    const queued = h.manager.assignTask({ characterId: 'ch-1', prompt: '排队的活' });
    expect(queued).not.toBeNull();
    await flush();
    expect(taskOf(h, queued!.id)?.status).toBe('queued');

    h.stop();
    await flush();

    // 在跑的那条被收成 failed，排队的那条被取消（不是 failed —— 排队没有执行现场）
    expect(taskOf(h, running!.id)?.status).toBe('failed');
    expect(taskOf(h, queued!.id)?.status).toBe('cancelled');
    expect(taskOf(h, queued!.id)?.output).toContain('取消');
    // 排队取消不产生服务侧的 failed 落库（走 core 的事件链，service 只出队）
    expect(h.persisted.filter((r) => r.id === queued!.id && r.status === 'failed')).toHaveLength(0);
  });

  test('③ 待批准挂单：stop() 走 awaiting 分支 → failed，审批占位释放', async () => {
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

    const stored = taskOf(h, task!.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.output).toContain('已中断：');
    expect(stored?.output).toContain(SERVICE_STOP_STOP_REASON);
    expect(taskFailureCode({ status: 'failed', output: stored!.output ?? '' })).toBe('aborted');
    // 审批占位释放 → 角色不再 busy
    expect(h.service.isBusy('ch-3')).toBe(false);
    // 落库 / 回流各一次
    expect(h.persisted.filter((r) => r.id === task!.id && r.status === 'failed')).toHaveLength(1);
    expect(h.settled.filter((r) => r.id === task!.id && r.status === 'failed')).toHaveLength(1);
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
    await flush();
    expect(taskOf(h, first!.id)?.status).toBe('failed');

    // 重启：恢复消费
    const stop2 = h.service.start();
    const second = h.manager.assignTask({ characterId: 'ch-1', prompt: '重启后的活' });
    expect(second).not.toBeNull();
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(taskOf(h, second!.id)?.status).toBe('completed');
    // completed 只落一次库 / 回流一次（无双订阅的重复收尾）
    expect(h.persisted.filter((r) => r.id === second!.id && r.status === 'completed')).toHaveLength(1);
    expect(h.settled.filter((r) => r.id === second!.id && r.status === 'completed')).toHaveLength(1);
    stop2();
  });
});
