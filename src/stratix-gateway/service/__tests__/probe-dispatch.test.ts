/**
 * 文件职责：运行中子 agent **失联探测与直投**（probe-dispatch，mission_1797644469925_20 ·
 *   task_1797645439789_15）的单测 —— 验四件事：
 *
 *     ① 三类判据各钉 ≥1 例：timeout（超时）/ stalled（连续拍无推进）/ session_vanished
 *        （running 但 task_run 会话 interrupted / closed）—— 每类都断言事件形状
 *        （task_id / type / last_activity_at / detected_at / detail / character_id，判据③
 *        额外带 session_id / session_status）与 last_activity_at 的来源优先级；
 *     ② **直投语义**：事件在 sweep 的**同步段**就进派发方 sink（不进任何排队面），
 *        且**不走 pushNotice**（store 的 notices 面零新增）；
 *     ③ 直投失败面：同拍内指数退避重试 → 超限落死信台账（jsonl 滚动保尾 + 失败不清洗）；
 *        中途恢复 ⇒ 重试成功不落死信；
 *     ④ 配置面（probe-dispatch-config）：显式入参 > 环境变量 > 缺省；非法值 = 没配置（不猜）。
 *
 * 输入：无（自足单测；纯逻辑用例用可控时钟 / 记账 sink 手动 sweep；死信台账写真 tmpdir；
 *   集成用例起真执行环，用假 transport 把任务钉在半路）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. mock 掉探测器本体 —— 这里验的就是判据与直投链路，mock 掉就什么都没验；
 *   2. 用真实墙钟钉阈值边界 —— 全部用注入时钟，测试确定性与速度都有保障。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { TransportEvent } from '../../../app/services/cli-transport/transport';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';

import {
  createLostContactProbe,
  PROBE_DELIVER_BACKOFF_BASE_MS_DEFAULT,
  PROBE_DELIVER_MAX_ATTEMPTS_DEFAULT,
  PROBE_INACTIVITY_TIMEOUT_DEFAULT_MS,
  PROBE_STALLED_SWEEPS_DEFAULT,
  PROBE_SWEEP_INTERVAL_DEFAULT_MS,
  type LostContactEvent,
  type ProbeTaskView,
} from '../probe-dispatch';
import {
  PROBE_ENABLED_ENV_KEY,
  PROBE_EXECUTION_LIVENESS_GUARD_ENV_KEY,
  PROBE_INACTIVITY_TIMEOUT_MS_ENV_KEY,
  PROBE_STALLED_SWEEPS_ENV_KEY,
  parseProbeBooleanEnv,
  parseProbeNumberEnv,
  resolveLostContactProbeConfig,
} from '../probe-dispatch-config';
import { createStratixService } from '../stratix-service';

// ============================================================================
// 可控时钟 + 夹具
// ============================================================================

/** 可控时钟：手动拨针（阈值边界全部钉在确定时刻上，不吃真实墙钟）。 */
function makeClock(startAt = 1_000_000): { now: () => number; advance: (ms: number) => void } {
  let current = startAt;
  return {
    now: (): number => current,
    advance: (ms: number): void => {
      current += ms;
    },
  };
}

/** 探测器观测的任务行夹具（running；字段口径与 ProbeTaskView 一致）。 */
function runningTask(overrides: Partial<ProbeTaskView> = {}): ProbeTaskView {
  return {
    id: 'task-1',
    characterId: 'char-1',
    status: 'running',
    startedAt: 1_000_000,
    ...overrides,
  };
}

/** 探测器观测的 task_run 会话行夹具。 */
function taskRunSession(
  overrides: Partial<{ id: string; refId: string; status: string; lastEventAt: number }> = {}
): { id: string; kind: string; refId?: string; status: string; lastEventAt: number } {
  return {
    id: 'sess-1',
    kind: 'task_run',
    refId: 'task-1',
    status: 'active',
    lastEventAt: 1_000_000,
    ...overrides,
  };
}

/** 记账 sink：直投语义的「派发方」测试替身（可选：前 failTimes 次抛错）。 */
function makeSink(failTimes = 0): {
  readonly events: LostContactEvent[];
  readonly deliver: (event: LostContactEvent) => void;
} {
  const events: LostContactEvent[] = [];
  let failuresLeft = failTimes;
  return {
    events,
    deliver: (event: LostContactEvent): void => {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error(`sink 没就绪（还剩 ${failuresLeft} 次失败）`);
      }
      events.push(event);
    },
  };
}

/** 起一个「判定靠手动 sweep」的探测器（周期定时器不参与：sweepIntervalMs 0）。 */
function makeProbe(
  opts: {
    readonly tasks?: ProbeTaskView[];
    readonly sessions?: ReturnType<typeof taskRunSession>[];
  } & Partial<
    Omit<Parameters<typeof createLostContactProbe>[0], 'getState' | 'now' | 'sweepIntervalMs'>
  > = {},
  clock = makeClock()
): {
  readonly probe: ReturnType<typeof createLostContactProbe>;
  readonly clock: ReturnType<typeof makeClock>;
  readonly state: { tasks: ProbeTaskView[]; sessions: ReturnType<typeof taskRunSession>[] };
} {
  const state = { tasks: opts.tasks ?? [], sessions: opts.sessions ?? [] };
  const probe = createLostContactProbe({
    getState: () => state,
    deliver: opts.deliver ?? ((): void => undefined),
    now: clock.now,
    sweepIntervalMs: 0,
    deliverMaxAttempts: opts.deliverMaxAttempts ?? 1,
    deliverBackoffBaseMs: opts.deliverBackoffBaseMs ?? 1,
    ...(opts.inactivityTimeoutMs !== undefined ? { inactivityTimeoutMs: opts.inactivityTimeoutMs } : {}),
    ...(opts.stalledSweeps !== undefined ? { stalledSweeps: opts.stalledSweeps } : {}),
    ...(opts.deadLetterDir !== undefined ? { deadLetterDir: opts.deadLetterDir } : {}),
    ...(opts.deadLetterMaxLines !== undefined ? { deadLetterMaxLines: opts.deadLetterMaxLines } : {}),
    // ①级活动台账读口透传（@since task_1798442887934_48 · R3 返修）：此前夹具把 activityFeed
    //   收进 opts 却没递进探测器 ⇒ 喂食用例在「判据完全不吃台账」的变异下照样绿（假绿，
    //   R3 实测）。透传后验收①②才真的钉在「台账喂食 × 失联判据」这条线上。
    ...(opts.activityFeed !== undefined ? { activityFeed: opts.activityFeed } : {}),
    // 执行体活性读口透传（@since task_1798465934725_7 · 长静默命令失联误杀修复）：
    //   判据①到点时先问「执行体还在吗」—— 在 ⇒ 不判 timeout、锚刷新（idle 从新锚起算）。
    ...(opts.executionLiveness !== undefined ? { executionLiveness: opts.executionLiveness } : {}),
  });
  return { probe, clock, state };
}

// ============================================================================
// ① 三类判据（纯逻辑：手动 sweep）
// ============================================================================

describe('失联判据（probe-dispatch）', () => {
  it('判据① timeout：距最后活动超过阈值 ⇒ 出结构化失联事件（last_activity_at = startedAt 基线）', async () => {
    const sink = makeSink();
    const { probe, clock } = makeProbe({
      tasks: [runningTask()],
      deliver: sink.deliver,
      inactivityTimeoutMs: 60_000,
    });

    // 第 1 拍：开机基线拍 —— 只登记观测基线，不出事件。
    await probe.sweep();
    expect(sink.events).toHaveLength(0);

    // 第 2 拍：拨过阈值（+61s ≥ 60s）⇒ timeout。
    clock.advance(61_000);
    await probe.sweep();
    expect(sink.events).toHaveLength(1);
    const event = sink.events[0]!;
    expect(event.task_id).toBe('task-1');
    expect(event.type).toBe('timeout');
    expect(event.last_activity_at).toBe(1_000_000);
    expect(event.detected_at).toBe(1_061_000);
    expect(event.detail).toContain('60000');
    expect(event.character_id).toBe('char-1');
    expect(event.session_id).toBeUndefined();

    // 同型第二次不再发（一次失联一次通知，防刷屏）。
    clock.advance(61_000);
    await probe.sweep();
    expect(sink.events).toHaveLength(1);
  });

  it('判据① 边界：正好达到阈值才判（差 1ms 不判）+ 会话 lastEventAt 优先于 startedAt', async () => {
    const sink = makeSink();
    const { probe, clock } = makeProbe({
      tasks: [runningTask({ startedAt: 1_000_000 })],
      sessions: [taskRunSession({ lastEventAt: 1_030_000 })],
      deliver: sink.deliver,
      inactivityTimeoutMs: 60_000,
    });

    await probe.sweep(); // 基线拍：观测值 = 会话 lastEventAt 1_030_000。
    // 阈值口径：detectedAt - lastActivityAt ≥ 60_000 —— 从**活动时刻**起算，
    //   不是从基线拍的时钟读数起算（lastEventAt 比 clock 起点晚 30s，所以要走 90s）。
    clock.advance(89_999);
    await probe.sweep(); // detectedAt=1_089_999：距活动 59_999ms，差 1ms：不判。
    expect(sink.events).toHaveLength(0);
    clock.advance(1);
    await probe.sweep(); // detectedAt=1_090_000：正好 60_000ms：判。
    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]!.type).toBe('timeout');
    expect(sink.events[0]!.last_activity_at).toBe(1_030_000); // 会话口径优先于 startedAt。
  });

  it('判据② stalled：连续 stalledSweeps 拍无推进 ⇒ 出事件；第 4 拍仍无推进不重复发', async () => {
    const sink = makeSink();
    const { probe, clock } = makeProbe({
      tasks: [runningTask()],
      deliver: sink.deliver,
      stalledSweeps: 3,
      inactivityTimeoutMs: 600_000,
    });

    await probe.sweep(); // 拍1：基线（1_000_000）。
    clock.advance(1_000);
    await probe.sweep(); // 拍2：无推进（silent=1）。
    expect(sink.events).toHaveLength(0);
    clock.advance(1_000);
    await probe.sweep(); // 拍3：无推进（silent=2）。
    expect(sink.events).toHaveLength(0);
    clock.advance(1_000);
    await probe.sweep(); // 拍4：无推进（silent=3 ⇒ 达阈值）⇒ stalled。
    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]!.type).toBe('stalled');
    expect(sink.events[0]!.last_activity_at).toBe(1_000_000);
    expect(sink.events[0]!.detected_at).toBe(1_003_000);
    clock.advance(1_000);
    await probe.sweep(); // 拍5：仍无推进 —— 同型已发过 ⇒ 不重复。
    expect(sink.events).toHaveLength(1);
  });

  it('判据② 恢复：活动推进 ⇒ silent 计数清零；同型一次语义不因恢复重置（离场才重置）', async () => {
    const sink = makeSink();
    const { probe, clock, state } = makeProbe({
      tasks: [runningTask()],
      deliver: sink.deliver,
      stalledSweeps: 3,
      inactivityTimeoutMs: 600_000,
    });

    await probe.sweep(); // 拍1：基线。
    clock.advance(1_000);
    await probe.sweep(); // 拍2：无推进（silent=1）。
    clock.advance(1_000);
    await probe.sweep(); // 拍3：无推进（silent=2）。
    // 拍4：活动推进（会话 lastEventAt 动了）⇒ silent 清零，不出事件。
    state.sessions.push(taskRunSession({ lastEventAt: 1_004_000 }));
    clock.advance(1_000);
    await probe.sweep();
    expect(sink.events).toHaveLength(0);
    // 拍5-6：再度静默两拍 —— 计数从 0 重新起（silent=2 < 3）⇒ 仍不出事件；
    // 且 stalled 同型在本轮 running 里已发过 ⇒ 就算凑满 3 拍也不再发（离场才重置）。
    clock.advance(1_000);
    await probe.sweep();
    clock.advance(1_000);
    await probe.sweep();
    expect(sink.events).toHaveLength(0);
  });

  it('判据③ session_vanished：running 但 task_run 会话 interrupted / closed ⇒ 出事件（带会话现场）', async () => {
    const sink = makeSink();
    const { probe, clock } = makeProbe({
      tasks: [runningTask()],
      sessions: [taskRunSession({ status: 'interrupted' })],
      deliver: sink.deliver,
      inactivityTimeoutMs: 600_000, // 远未超时 ⇒ 事件纯由会话状态触发。
    });

    await probe.sweep(); // 基线拍。
    clock.advance(1_000);
    await probe.sweep();
    expect(sink.events).toHaveLength(1);
    const event = sink.events[0]!;
    expect(event.type).toBe('session_vanished');
    expect(event.session_id).toBe('sess-1');
    expect(event.session_status).toBe('interrupted');
    expect(event.last_activity_at).toBe(1_000_000);
    expect(event.task_id).toBe('task-1');
    expect(event.character_id).toBe('char-1');

    // closed 同判据：新探测器、新 sink（同型一次语义不跨实例）。
    const sink2 = makeSink();
    const { probe: probe2, clock: clock2 } = makeProbe({
      tasks: [runningTask()],
      sessions: [taskRunSession({ id: 'sess-2', status: 'closed' })],
      deliver: sink2.deliver,
    });
    await probe2.sweep();
    clock2.advance(1_000);
    await probe2.sweep();
    expect(sink2.events).toHaveLength(1);
    expect(sink2.events[0]!.session_status).toBe('closed');
  });

  it('判据③ 边界：running 但会话**缺失**（还没建会话）不判 session_vanished；会话 resume 回 active 不判', async () => {
    const sink = makeSink();
    const { probe, clock } = makeProbe({
      tasks: [runningTask()],
      sessions: [], // 没有任何 task_run 会话。
      deliver: sink.deliver,
      inactivityTimeoutMs: 60_000,
    });
    await probe.sweep();
    clock.advance(1_000);
    await probe.sweep();
    // 会话缺失本身不出 session_vanished（可能是建会话在路上；判据③只认 interrupted / closed
    // 两个**坐实**的现场）；缺会话时观测退化为 startedAt，时间一长由判据①兜住 ——
    // 这里 1s 远小于 60s，所以本拍什么都不出。
    expect(sink.events).toHaveLength(0);

    // resume 回 active 同样不判。
    const sink2 = makeSink();
    const { probe: probe2, clock: clock2 } = makeProbe({
      tasks: [runningTask()],
      sessions: [taskRunSession({ status: 'active' })],
      deliver: sink2.deliver,
    });
    await probe2.sweep();
    clock2.advance(1_000);
    await probe2.sweep();
    expect(sink2.events).toHaveLength(0);
  });

  it('同型只发一次：进程生命周期内 (taskId, type) 只通知一次；终态离场不重复发', async () => {
    const sink = makeSink();
    const { probe, clock, state } = makeProbe({
      tasks: [runningTask()],
      deliver: sink.deliver,
      inactivityTimeoutMs: 60_000,
    });
    await probe.sweep();
    clock.advance(61_000);
    await probe.sweep();
    expect(sink.events).toHaveLength(1); // 第一次 timeout。
    clock.advance(61_000);
    await probe.sweep();
    expect(sink.events).toHaveLength(1); // 同型第二次不重复发。

    // 任务离场（终态）⇒ 观测台账清行；deliveredKeys 是**进程生命周期**口径（源注释钉死），
    //   不随离场重置 ⇒ 即便观测台账清了，同型也不会再发（防刷屏优先于「新现场再报」）。
    state.tasks[0] = runningTask({ status: 'completed' });
    clock.advance(61_000);
    await probe.sweep(); // 终态任务不进判定 ⇒ 不出事件。
    expect(sink.events).toHaveLength(1);
  });

  it('非 running 任务不进判定（终态任务静默离场，不误报）', async () => {
    const sink = makeSink();
    const { probe, clock, state } = makeProbe({
      tasks: [runningTask()],
      deliver: sink.deliver,
      inactivityTimeoutMs: 60_000,
    });
    await probe.sweep();
    state.tasks[0] = runningTask({ status: 'completed' });
    clock.advance(61_000);
    await probe.sweep();
    expect(sink.events).toHaveLength(0); // 终态任务不判。
  });

  it('任务自带 idleTimeoutMs 优先于配置阈值（per-task 阈值口径）', async () => {
    const sink = makeSink();
    const { probe, clock } = makeProbe({
      tasks: [runningTask({ idleTimeoutMs: 30_000 })],
      deliver: sink.deliver,
      inactivityTimeoutMs: 600_000, // 配置阈值很宽 ⇒ 事件只能来自任务自带阈值。
    });
    await probe.sweep();
    clock.advance(31_000);
    await probe.sweep();
    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]!.type).toBe('timeout');
    expect(sink.events[0]!.detail).toContain('30000');
  });
});

// ============================================================================
// ①-b 工作区进展计入活动判死（@since task_1798433744191_26 · R2 返修 dsh 重试）——
//   验收钉子①②：活动台账（①级信号源）被工作区进展喂食后，失联探测的 timeout /
//   stalled 判据**不得**只看 startedAt 基线判 idle；台账无喂食时行为**逐字不变**。
// ============================================================================

describe('工作区进展计入活动判死（活动台账喂食 × 失联判据）', () => {
  // R3 适配说明（@since task_1798442887934_48）：用例骨架（台账替身 × 手动 sweep × 阈值注入）
  //   一字不动；只把时钟拨到**真能分辨**的位置 —— R2 WIP 版把 detectedAt 只拨到 1_031_000
  //   （距 startedAt 才 31s < 60s 阈值），即便判据完全不吃台账也不会出 timeout ⇒ 假绿；
  //   stalled 维度同样只走了 2 拍（< 3 拍阈值）⇒ 也不分辨。现在两条维度都拨过「旧口径必判」的点。
  it('验收① 无输出但台账有工作区进展 mark ⇒ 不判 idle（timeout / stalled 都不出事件）', async () => {
    const sink = makeSink();
    // 活动台账替身：markWorkspaceProgress 喂进来的时刻（= boot 标记泵在「工作区有真进展」
    //   时写的那个数）。探测器吃的就是这份读口（boot 接线：activityFeed: { read }）。
    const activityByTask = new Map<string, number>();
    // 首口工作区进展 mark：开工（startedAt=1_000_000）后 30s（HEAD 前移 / 脏状态变化 / 活子进程）。
    //   时钟从这一刻起算（mark 不落在时钟之前 —— 真机不会出现「未来时刻的活动」）。
    const clock = makeClock(1_030_000);
    activityByTask.set('task-1', 1_030_000);
    const { probe } = makeProbe({
      tasks: [runningTask({ startedAt: 1_000_000 })],
      deliver: sink.deliver,
      activityFeed: { read: () => activityByTask },
      inactivityTimeoutMs: 60_000,
      stalledSweeps: 3,
    }, clock);

    await probe.sweep(); // 拍1：基线拍（观测值 = 台账 mark 的 1_030_000，非 startedAt）。
    expect(sink.events).toHaveLength(0);

    // 拨到距 startedAt 已 85s（≥ 60s 阈值）—— 若判据吃的是 startedAt（旧口径），这里必出 timeout；
    //   但台账在 1_030_000 被工作区进展喂过一口 ⇒ 距最后活动只有 55s < 60s 阈值 ⇒ 不判。
    clock.advance(55_000);
    await probe.sweep(); // detectedAt=1_085_000：距 mark 55s < 60s 阈值（距 startedAt 85s）。
    expect(sink.events).toHaveLength(0);

    // stalled 维度同样吃台账：此后每拍 mark 都推进 ⇒ 观测值逐拍变化 ⇒ silent 计数永不凑满 3。
    //   （若判据不吃台账：观测值恒为 startedAt ⇒ 自基线拍起连续静默 ⇒ 第 4 拍就出 stalled。）
    for (const at of [1_086_000, 1_087_000, 1_088_000]) {
      clock.advance(1_000);
      activityByTask.set('task-1', at); // 工作区进展（HEAD 前移 / 脏状态变化）。
      await probe.sweep(); // 观测值 ≠ 上一拍 ⇒ 推进 ⇒ silent 清零。
      expect(sink.events).toHaveLength(0);
    }

    // —— 对照段（自证循环防线）：同一时间线、**不接台账** ⇒ 旧口径必在第 2 拍出 timeout，
    //   且 last_activity_at 回落 startedAt —— 证明上面那段「不出事件」真是台账喂的，不是时钟没拨到。
    const controlSink = makeSink();
    const controlClock = makeClock(1_030_000);
    const { probe: control } = makeProbe({
      tasks: [runningTask({ startedAt: 1_000_000 })],
      deliver: controlSink.deliver,
      inactivityTimeoutMs: 60_000,
      stalledSweeps: 3,
    }, controlClock);
    await control.sweep();
    controlClock.advance(55_000);
    await control.sweep();
    expect(controlSink.events).toHaveLength(1);
    expect(controlSink.events[0]!.type).toBe('timeout');
    expect(controlSink.events[0]!.last_activity_at).toBe(1_000_000);
  });

  it('验收② 无输出 + 台账无 mark + 无会话推进 ⇒ 行为逐字不变仍判 idle（timeout）', async () => {
    const sink = makeSink();
    const { probe, clock } = makeProbe({
      tasks: [runningTask({ startedAt: 1_000_000 })],
      deliver: sink.deliver,
      activityFeed: { read: () => new Map<string, number>() }, // 空台账：工作区无进展、输出无事件。
      inactivityTimeoutMs: 60_000,
    });

    await probe.sweep(); // 基线拍：观测值回落 startedAt = 1_000_000（与既有口径一字不差）。
    clock.advance(61_000);
    await probe.sweep(); // detectedAt=1_061_000：距 startedAt 61s ≥ 60s ⇒ timeout（现状行为）。
    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]!.type).toBe('timeout');
    expect(sink.events[0]!.last_activity_at).toBe(1_000_000); // 基线 = startedAt，逐字不变。
  });
});

// ============================================================================
// ①-c 长静默命令的活性护栏（@since task_1798465934725_7 · 长静默命令失联误杀修复）
//   真机事故 task_1798459232087_12：worker 正在跑全量 jest（365s+ 无输出）⇒ 事件流静默
//   ⇒ 900s idle 宽限到点 ⇒ 网关这条判死路径把**活着的 worker** 判死。
//   判据层口径：到点先问「执行体还在吗」—— 在 **且** 任务自带 idle 尺（执行层看门狗用同一把
//   尺武装着 ⇒ 让位是移交不是弃权）⇒ 不产 timeout 事件、活动锚刷到判定时刻
//   （idle 从新锚起算 ⇒ 长命令结束前后都不会被本路径误杀）；
//   不在 / 判不了 / 没带尺 / 刷不了锚 ⇒ 照旧判死（护栏不放宽判死面，判死权不外流）。
// ============================================================================

describe('长静默命令的活性护栏（判据层 · @since task_1798465934725_7）', () => {
  /** 记账活动台账（读口 + 刷新口一体：钉「刷到哪一刻」）。 */
  function makeActivityFeed(initial: ReadonlyMap<string, number> = new Map()): {
    readonly map: Map<string, number>;
    readonly feed: { readonly read: () => ReadonlyMap<string, number>; readonly mark: (taskId: string, at?: number) => void };
  } {
    const map = new Map<string, number>(initial);
    return {
      map,
      feed: {
        read: (): ReadonlyMap<string, number> => map,
        mark: (taskId: string, at?: number): void => {
          map.set(taskId, at ?? Date.now());
        },
      },
    };
  }

  it('① 长静默命令（901s 静默）到点时执行体仍在 ⇒ 不产 timeout 事件 + 活动锚刷到判定时刻', async () => {
    const sink = makeSink();
    const activity = makeActivityFeed();
    const clock = makeClock();
    const { probe } = makeProbe({
      // 任务自带 idle 尺（900s）⇒ 传输层看门狗用同一把尺武装着（让位 = 移交）。
      tasks: [runningTask({ idleTimeoutMs: 900_000 })],
      deliver: sink.deliver,
      activityFeed: activity.feed,
      executionLiveness: { read: () => 'alive' },
      inactivityTimeoutMs: 900_000,
      stalledSweeps: 3,
    }, clock);

    await probe.sweep(); // 基线拍：观测值 = startedAt = 1_000_000（不判定）。
    expect(sink.events).toHaveLength(0);

    // 长静默段：worker 在跑全量 jest（901s 无输出）⇒ 距最后活动 901s ≥ 900s 阈值。
    clock.advance(901_000);
    await probe.sweep();

    // 护栏生效：本拍不判 timeout（不误杀活着的 worker）。
    expect(sink.events).toHaveLength(0);
    // 活动锚刷到判定时刻（idle 从新锚起算）。
    expect(activity.map.get('task-1')).toBe(1_901_000);
  });

  it('①-b 365s+ 静默段不再误杀：尺 300s / 静默 365.001s ⇒ 到点也不判 timeout，锚刷到判定时刻', async () => {
    const sink = makeSink();
    const activity = makeActivityFeed();
    const clock = makeClock();
    const { probe } = makeProbe({
      // 尺 = 300s（生产派单最常见的 idle 尺之一）；全量 jest 的静默段 365s+ ⇒ 早就过了尺。
      tasks: [runningTask({ idleTimeoutMs: 300_000 })],
      deliver: sink.deliver,
      activityFeed: activity.feed,
      executionLiveness: { read: () => 'alive' },
      inactivityTimeoutMs: 300_000,
      stalledSweeps: 3,
    }, clock);

    await probe.sweep(); // 基线拍。
    clock.advance(365_001); // 静默 365.001s ≥ 尺 300s ⇒ 照旧口径此刻就该判 timeout。
    await probe.sweep();

    // 护栏生效：不误杀（worker 还在跑那条长命令），锚刷到判定时刻。
    expect(sink.events).toHaveLength(0);
    expect(activity.map.get('task-1')).toBe(1_365_001);
  });

  it('② 对照段：同一时间线但执行体不在（absent）⇒ 照旧产 timeout 事件（护栏不放宽判死面）', async () => {
    const sink = makeSink();
    const activity = makeActivityFeed();
    const clock = makeClock();
    const { probe } = makeProbe({
      tasks: [runningTask({ idleTimeoutMs: 900_000 })],
      deliver: sink.deliver,
      activityFeed: activity.feed,
      executionLiveness: { read: () => 'absent' },
      inactivityTimeoutMs: 900_000,
      stalledSweeps: 3,
    }, clock);

    await probe.sweep();
    clock.advance(901_000);
    await probe.sweep();

    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]!.type).toBe('timeout');
    expect(sink.events[0]!.last_activity_at).toBe(1_000_000);
    // 锚不被无证据地推后（真失联 ⇒ 锚就是判定依据）。
    expect(activity.map.has('task-1')).toBe(false);
  });

  it('③ 锚刷新语义：顺延后 idle 从新锚起算（再静默一个窗口才可能再判）', async () => {
    const sink = makeSink();
    const activity = makeActivityFeed();
    const clock = makeClock();
    const { probe } = makeProbe({
      tasks: [runningTask({ idleTimeoutMs: 900_000 })],
      deliver: sink.deliver,
      activityFeed: activity.feed,
      executionLiveness: { read: () => 'alive' },
      inactivityTimeoutMs: 900_000,
      stalledSweeps: 3,
    }, clock);

    await probe.sweep(); // 基线拍。
    clock.advance(901_000);
    await probe.sweep(); // 到点 ⇒ 顺延 + 锚刷新到 1_901_000。
    expect(activity.map.get('task-1')).toBe(1_901_000);

    // 再过 899.999s（距新锚 899_999ms < 900_000ms 阈值）⇒ 未到点 ⇒ 不判。
    clock.advance(899_999);
    await probe.sweep();
    expect(sink.events).toHaveLength(0);

    // 再过 1ms（距新锚 900_000ms = 阈值）⇒ 又到点 ⇒ 又一次顺延 + 锚再刷新（仍不判死）。
    clock.advance(1);
    await probe.sweep();
    expect(sink.events).toHaveLength(0);
    expect(activity.map.get('task-1')).toBe(2_801_000);
  });

  it('④ 活性判不了（unknown）⇒ 照旧判 timeout（判不了不等于活）', async () => {
    const sink = makeSink();
    const clock = makeClock();
    const { probe } = makeProbe({
      tasks: [runningTask({ idleTimeoutMs: 900_000 })],
      deliver: sink.deliver,
      executionLiveness: { read: () => 'unknown' },
      inactivityTimeoutMs: 900_000,
      stalledSweeps: 3,
    }, clock);

    await probe.sweep();
    clock.advance(901_000);
    await probe.sweep();

    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]!.type).toBe('timeout');
  });

  it('⑤ 任务没带 idle 尺（没人替我们收尸）⇒ 照旧判 timeout（判死权不外流）', async () => {
    const sink = makeSink();
    const activity = makeActivityFeed();
    const clock = makeClock();
    const { probe } = makeProbe({
      // 任务行**不带** idleTimeoutMs ⇒ 探针吃配置阈值，传输层看门狗可能压根没武装。
      tasks: [runningTask()],
      deliver: sink.deliver,
      activityFeed: activity.feed,
      executionLiveness: { read: () => 'alive' },
      inactivityTimeoutMs: 900_000,
      stalledSweeps: 3,
    }, clock);

    await probe.sweep();
    clock.advance(901_000);
    await probe.sweep();

    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]!.type).toBe('timeout');
    // 锚不刷新（没有让位 ⇒ 没有新起点）。
    expect(activity.map.has('task-1')).toBe(false);
  });

  it('⑥ 刷不了锚（台账没有刷新口）⇒ 照旧判 timeout（让位必须有新的 idle 起点）', async () => {
    const sink = makeSink();
    const clock = makeClock();
    const { probe } = makeProbe({
      tasks: [runningTask({ idleTimeoutMs: 900_000 })],
      deliver: sink.deliver,
      // 台账只读不刷 ⇒ 刷不了锚 ⇒ 不让位（否则 idle 永不重算 ⇒ 永不改死）。
      activityFeed: { read: (): ReadonlyMap<string, number> => new Map() },
      executionLiveness: { read: () => 'alive' },
      inactivityTimeoutMs: 900_000,
      stalledSweeps: 3,
    }, clock);

    await probe.sweep();
    clock.advance(901_000);
    await probe.sweep();

    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]!.type).toBe('timeout');
  });
});

// ============================================================================
// ② 直投语义 + 失败面（重试 / 死信）
// ============================================================================

describe('直投语义与失败面', () => {
  it('直投同步可达：sweep 的同步段就把事件投进 sink（不进任何排队面）', async () => {
    const sink = makeSink();
    const { probe, clock } = makeProbe({
      tasks: [runningTask()],
      deliver: sink.deliver,
      inactivityTimeoutMs: 60_000,
    });
    await probe.sweep(); // 基线拍。
    clock.advance(61_000);
    const pending = probe.sweep();
    // **未 await** sweep 就断言事件已到 —— 直投语义：进程内同步直调，不经任何队列。
    expect(sink.events).toHaveLength(1);
    const delivered = await pending;
    expect(delivered).toBe(1); // sweep 返回值 = 本拍新产出事件数。
  });

  it('失败面：直投抛错 ⇒ 同拍内指数退避重试（1x、2x）⇒ 恢复后成功，不落死信', async () => {
    const sink = makeSink(2); // 前两次失败，第三次成功。
    const attempts: string[] = [];
    const deliver = (event: LostContactEvent): void => {
      attempts.push(`${event.task_id}@${attempts.length}`);
      sink.deliver(event);
    };
    const { probe, clock } = makeProbe({
      tasks: [runningTask()],
      deliver,
      inactivityTimeoutMs: 60_000,
      deliverMaxAttempts: 3,
      deliverBackoffBaseMs: 10, // 退避 10ms → 20ms（指数）。
    });
    await probe.sweep(); // 基线拍。
    clock.advance(61_000);

    // 用假定时器钉退避节奏（判定与首投在 sweep 的同步段完成）。
    jest.useFakeTimers();
    const sweeping = probe.sweep();
    expect(attempts).toHaveLength(1); // 首投已失败（同步段）。
    await jest.advanceTimersByTimeAsync(10); // 第 1 次重试（退避 10ms 到点）。
    expect(attempts).toHaveLength(2);
    await jest.advanceTimersByTimeAsync(20); // 第 2 次重试（退避 20ms 到点）⇒ 成功。
    await sweeping;
    jest.useRealTimers();

    expect(attempts).toHaveLength(3); // 1 次首投 + 2 次重试。
    expect(sink.events).toHaveLength(1); // 最终投出。
  });

  it('失败面：重试耗尽 ⇒ 死信台账落一行（事件原样 / attempts / error），且失败不清洗', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-dead-letter-'));
    try {
      const deadSink = (): void => {
        throw new Error('sink 永远没就绪');
      };
      const { probe, clock } = makeProbe({
        tasks: [runningTask()],
        deliver: deadSink,
        deadLetterDir: dir,
        deliverMaxAttempts: 2,
        deliverBackoffBaseMs: 1,
        inactivityTimeoutMs: 1,
      });
      await probe.sweep(); // 基线拍。
      clock.advance(2_000);
      await probe.sweep(); // 判定成立 ⇒ 直投 2 次全失败 ⇒ 死信一行。
      // 直投链是后台链（sweep 不 await 它）—— 等退避（1ms）+ 落盘走完再断言台账。
      await new Promise((resolve) => setTimeout(resolve, 50));

      const file = path.join(dir, 'probe-dispatch-dead-letters.jsonl');
      expect(fs.existsSync(file)).toBe(true);
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim().length > 0);
      expect(lines).toHaveLength(1);
      const line = JSON.parse(lines[0]!) as {
        dead_lettered_at: number;
        attempts: number;
        error: string;
        event: LostContactEvent;
      };
      expect(line.attempts).toBe(2);
      // error = 重试口径的一句话摘要（源契约：直投重试 N 次全部失败），不是 sink 原话。
      expect(line.error).toContain('2 次全部失败');
      expect(line.event.task_id).toBe('task-1');
      expect(line.event.type).toBe('timeout');
      expect(line.event.last_activity_at).toBe(1_000_000);
      expect(line.event.character_id).toBe('char-1');

      // 失败不清洗：后续成功的投递不把死信行抹掉。
      const sink2 = makeSink();
      const { probe: probe2, clock: clock2 } = makeProbe({
        tasks: [runningTask()],
        deliver: sink2.deliver,
        deadLetterDir: dir,
        inactivityTimeoutMs: 1,
      });
      await probe2.sweep(); // 基线拍（新实例）。
      clock2.advance(2_000);
      await probe2.sweep(); // 成功投出。
      expect(sink2.events).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const linesAfter = fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0);
      expect(linesAfter).toHaveLength(1); // 死信行还在。
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('死信台账滚动保尾：超限重写，只留最后 maxLines 行（最新一行必须在）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-dead-letter-roll-'));
    try {
      const clock = makeClock();
      const sweepOnce = async (instance: number): Promise<void> => {
        const p = createLostContactProbe({
          getState: () => ({ tasks: [runningTask({ id: `task-roll-${instance}` })] }),
          deliver: (): void => {
            throw new Error('没就绪');
          },
          now: clock.now,
          sweepIntervalMs: 0,
          inactivityTimeoutMs: 1,
          deliverMaxAttempts: 1,
          deadLetterDir: dir,
          deadLetterMaxLines: 3,
        });
        await p.sweep(); // 基线。
        clock.advance(2_000);
        await p.sweep(); // 判定 ⇒ 直投失败 ⇒ 死信一行。
        await new Promise((resolve) => setTimeout(resolve, 20)); // 等后台死信链落盘。
      };
      await sweepOnce(1);
      await sweepOnce(2);
      await sweepOnce(3);
      await sweepOnce(4);

      const file = path.join(dir, 'probe-dispatch-dead-letters.jsonl');
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim().length > 0);
      expect(lines).toHaveLength(3); // 上限 3：4 行死信只留最后 3 行。
      const last = JSON.parse(lines[2]!) as { event: { task_id: string } };
      expect(last.event.task_id).toBe('task-roll-4'); // 保尾：最新一行还在。
      const first = JSON.parse(lines[0]!) as { event: { task_id: string } };
      expect(first.event.task_id).toBe('task-roll-2'); // 最老的 task-roll-1 被挤掉。
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// ③ 集成：真执行环把任务钉在半路 ⇒ 探测器直投派发方（且不走 pushNotice）
// ============================================================================

/** 等条件成立（执行环是 fire-and-forget 的异步链路，只能靠条件轮询推进）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe('失联探测集成（真执行环 + 直投断言）', () => {
  afterEach(() => {
    resetBus();
  });

  it('任务钉在半路 ⇒ sweep 直投 sink 收到结构化事件；store.notices 零新增（不走 pushNotice / 排队）', async () => {
    const store = createStore();
    // 落盘面隔离（@since task_1798560149141_1）：执行环的熔断持久化等缺省真盘口
    //   （dataDir 缺省 = 机器真实数据目录）钉进本用例临时目录。
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-dispatch-exec-'));
    const sink = makeSink();
    // 时钟起点用真实 epoch：集成里任务的 startedAt / 会话 lastEventAt 都是 Date.now() 口径，
    //   探测判据吃的是「detectedAt - lastActivityAt」—— 两个钟必须同源才可比。
    const clock = makeClock(Date.now());
    const clockStart = clock.now();

    // ---- 假 transport：spawn 后吐一条 message 然后挂住（不 done）——任务钉在 running。----
    let releaseTask: () => void = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseTask = resolve;
    });
    const factory: TaskTransportFactory = (): {
      spawn: (prompt: string) => AsyncIterable<TransportEvent>;
    } => ({
      spawn: (prompt: string): AsyncIterable<TransportEvent> => {
        const run = (async function* (): AsyncGenerator<TransportEvent> {
          yield { type: 'message', text: `echo:${prompt}` };
          await gate;
          yield { type: 'done', exitCode: 0, text: `echo:${prompt}`, sessionId: null };
        })();
        return { [Symbol.asyncIterator]: () => run };
      },
    });

    const service = createStratixService({
      store,
      // 落盘面隔离（@since task_1798560149141_1）：执行环缺省真盘口钉进本用例临时目录。
      taskExecution: { createTransport: factory, dataDir: dir },
    });
    const created = service.character.createCharacter({
      name: '贝塔',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '钉在半路的。',
    });
    if (!created.ok) throw new Error(`建档失败：${created.code}`);
    // 出队守门读 WorldState.detectedAgents —— 直接写「已装」这一条（真实写入口）。
    store.setDetectedAgents([
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ]);
    const task = service.task.assignTask({ characterId: created.character.id, prompt: '失联探测钉半路' });
    if (!task) throw new Error('派发失败');

    // 等任务真的跑起来（running 落地 = 执行环已接手、task_run 会话已建）。
    await waitFor(
      () => (store.getState().tasks ?? []).find((item) => item.id === task.id)?.status === 'running',
      '任务跑起来'
    );
    const noticesBefore = store.getState().notices.length;

    // ---- 探测器吃同一份 store（短阈值 + 可控时钟拨过 timeout 判据）----
    const probe = createLostContactProbe({
      getState: () => store.getState(),
      deliver: sink.deliver,
      now: clock.now,
      sweepIntervalMs: 0,
      inactivityTimeoutMs: 60_000,
      deliverMaxAttempts: 1,
    });
    await probe.sweep(); // 基线拍（登记任务现场：startedAt / 会话 lastEventAt）。
    clock.advance(61_000);
    const pending = probe.sweep();
    // 直投语义：sweep 的同步段就把事件投进派发方 sink。
    expect(sink.events).toHaveLength(1);
    expect(await pending).toBe(1);

    const event = sink.events[0]!;
    expect(event.type).toBe('timeout');
    expect(event.task_id).toBe(task.id);
    expect(event.character_id).toBe(created.character.id);
    expect(event.last_activity_at).not.toBeNull();
    expect(event.detected_at).toBe(clockStart + 61_000); // = 基线拍 + 61s（真实 epoch 口径）。
    expect(typeof event.detail).toBe('string');

    // 排他断言：notices 面（pushNotice / 队列路径的落点）零新增。
    expect(store.getState().notices.length).toBe(noticesBefore);

    // 收尾放行：执行环自行收尾（done → completed），不留挂起的假子进程。
    releaseTask();
    await waitFor(
      () => (store.getState().tasks ?? []).find((item) => item.id === task.id)?.status === 'completed',
      '任务收尾'
    );
    void service;
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

// ============================================================================
// ④ 配置面（probe-dispatch-config）
// ============================================================================

describe('配置面（resolveLostContactProbeConfig）', () => {
  it('缺省：一个键都没给 ⇒ 返回 undefined（boot 不起探测器，零变化）', () => {
    expect(resolveLostContactProbeConfig({ env: {} })).toBeUndefined();
    expect(resolveLostContactProbeConfig({})).toBeUndefined();
  });

  it('显式入参全量进 resolved；enabled: false 显式关', () => {
    const resolved = resolveLostContactProbeConfig({
      config: {
        enabled: false,
        sweepIntervalMs: 5_000,
        inactivityTimeoutMs: 120_000,
        stalledSweeps: 5,
        deliverMaxAttempts: 5,
        deliverBackoffBaseMs: 2_000,
        deadLetterMaxLines: 100,
      },
      env: {},
    });
    expect(resolved).toEqual({
      enabled: false,
      sweepIntervalMs: 5_000,
      inactivityTimeoutMs: 120_000,
      stalledSweeps: 5,
      deliverMaxAttempts: 5,
      deliverBackoffBaseMs: 2_000,
      deadLetterMaxLines: 100,
    });
  });

  it('环境变量后备：没显式入参时全走 env', () => {
    const resolved = resolveLostContactProbeConfig({
      env: {
        [PROBE_ENABLED_ENV_KEY]: 'true',
        [PROBE_INACTIVITY_TIMEOUT_MS_ENV_KEY]: '300000',
        [PROBE_STALLED_SWEEPS_ENV_KEY]: '7',
      },
    });
    expect(resolved).toEqual({
      enabled: true,
      inactivityTimeoutMs: 300_000,
      stalledSweeps: 7,
    });
  });

  it('优先级：显式入参 > 环境变量；非法 env 值 = 没配置（不猜）+ 各留一条告警', () => {
    const warnings: string[] = [];
    const resolved = resolveLostContactProbeConfig({
      config: { inactivityTimeoutMs: 120_000 },
      env: {
        [PROBE_INACTIVITY_TIMEOUT_MS_ENV_KEY]: 'banana',
        [PROBE_STALLED_SWEEPS_ENV_KEY]: 'abc',
      },
      logger: (line) => warnings.push(line),
    });
    expect(resolved).toEqual({ inactivityTimeoutMs: 120_000 }); // env 非法值不覆盖显式入参。
    expect(warnings).toHaveLength(2); // 两条非法 env 各留一条告警。
  });

  it('布尔环境变量词表：1/true/yes/on = 开；0/false/no/off = 关；其它 = undefined（不猜）', () => {
    expect(parseProbeBooleanEnv('1')).toBe(true);
    expect(parseProbeBooleanEnv('YES')).toBe(true);
    expect(parseProbeBooleanEnv('on')).toBe(true);
    expect(parseProbeBooleanEnv('0')).toBe(false);
    expect(parseProbeBooleanEnv('off')).toBe(false);
    expect(parseProbeBooleanEnv('banana')).toBeUndefined();
    expect(parseProbeBooleanEnv('')).toBeUndefined();
    expect(parseProbeBooleanEnv(undefined)).toBeUndefined();
  });

  it('数值环境变量口径：严格十进制整数；0 只在 allowZero 时通过；越界 / 非法 = undefined', () => {
    expect(parseProbeNumberEnv('30000', { min: 1 })).toBe(30_000);
    expect(parseProbeNumberEnv('0', { min: 1, allowZero: true })).toBe(0);
    expect(parseProbeNumberEnv('0', { min: 1 })).toBeUndefined();
    expect(parseProbeNumberEnv('-5', { min: 1 })).toBeUndefined();
    expect(parseProbeNumberEnv('1.5', { min: 1 })).toBeUndefined();
    expect(parseProbeNumberEnv('banana', { min: 1 })).toBeUndefined();
    expect(parseProbeNumberEnv('', { min: 1 })).toBeUndefined();
    expect(parseProbeNumberEnv(undefined, { min: 1 })).toBeUndefined();
  });

  it('缺省常量口径：与文档注释钉死的数值一致（配置面缺省的唯一出处）', () => {
    expect(PROBE_SWEEP_INTERVAL_DEFAULT_MS).toBe(60_000);
    expect(PROBE_INACTIVITY_TIMEOUT_DEFAULT_MS).toBe(600_000);
    expect(PROBE_STALLED_SWEEPS_DEFAULT).toBe(3);
    expect(PROBE_DELIVER_MAX_ATTEMPTS_DEFAULT).toBe(3);
    expect(PROBE_DELIVER_BACKOFF_BASE_MS_DEFAULT).toBe(1_000);
  });

  it('活性护栏总闸（@since task_1798465934725_7）：显式入参 / env 都能关；缺省 = 键不进 resolved（护栏生效）', () => {
    // 缺省：键**缺席** ⇒ 组合根按「护栏生效」解读（缺省不靠 resolved 表达）。
    expect(resolveLostContactProbeConfig({ env: {} })).toBeUndefined();
    // 显式关 ⇒ resolved 里带 false（组合根据此不接活性读口 ⇒ 行为逐字回到护栏之前）。
    expect(
      resolveLostContactProbeConfig({ config: { executionLivenessGuard: false }, env: {} })
    ).toEqual({ executionLivenessGuard: false });
    // env 后备：false 认得出；显式入参 > env。
    expect(
      resolveLostContactProbeConfig({
        env: { [PROBE_EXECUTION_LIVENESS_GUARD_ENV_KEY]: 'off' },
      })
    ).toEqual({ executionLivenessGuard: false });
    expect(
      resolveLostContactProbeConfig({
        config: { executionLivenessGuard: true },
        env: { [PROBE_EXECUTION_LIVENESS_GUARD_ENV_KEY]: 'off' },
      })
    ).toEqual({ executionLivenessGuard: true });
    // 认不出来的值 = 没配置（不猜）⇒ 键不进 resolved ⇒ 仍走缺省（护栏生效）。
    const warnings: string[] = [];
    expect(
      resolveLostContactProbeConfig({
        env: { [PROBE_EXECUTION_LIVENESS_GUARD_ENV_KEY]: 'banana' },
        logger: (line) => warnings.push(line),
      })
    ).toBeUndefined();
    expect(warnings).toHaveLength(1);
  });
});
