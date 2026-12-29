/**
 * 单测：**通道观察态 + 心跳节奏的纯策略**（@since mission_1797720454678_8）。
 *
 * 覆盖 `channel-heartbeat.ts` 的全部决策面（纯函数、零 IO、可控时钟）：
 *   - 三档观察态的迁移：健康 ⇄ 异常（degraded）、极限标注（unavailable）与撤销；
 *   - 心跳节奏：缺省两档（15 / 30 分钟，倍数 8 一步到顶）、退避有上限、地板防探针自旋；
 *   - 「已有排期不推迟」（心跳永不停止的关键）；
 *   - 提前探（requestHeartbeatNow）的地板约束与「不许推后」；
 *   - 改档（override）与复位逃生舱的纯函数语义。
 *
 * why 纯函数单独钉一遍：熔断器（task-service）与调度器的行为都建立在
 *   这些迁移语义上 —— 策略层错了，上层怎么改都对不了。
 */

import {
  CHANNEL_HEARTBEAT_BASE_INTERVAL_MS,
  CHANNEL_HEARTBEAT_INTERVAL_MULTIPLIER,
  CHANNEL_HEARTBEAT_MAX_INTERVAL_MS,
  CHANNEL_HEARTBEAT_MIN_INTERVAL_MS,
  CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD,
  DEFAULT_CHANNEL_HEARTBEAT_TUNING,
  applyHeartbeatResult,
  createChannelHeartbeatState,
  ensureHeartbeatScheduled,
  heartbeatDue,
  heartbeatIntervalFor,
  isChannelUsable,
  markDegraded,
  requestHeartbeatNow,
  scheduleHeartbeat,
  setHeartbeatIntervalOverride,
  type ChannelHeartbeatState,
} from '../services/channel-heartbeat';

const T0 = 1_700_000_000_000;
const MIN = 60_000;

/** 更细的自定义档位（验证倍数与上限真的可配，而不是写死 15/30）。 */
const FINE_TUNING = {
  ...DEFAULT_CHANNEL_HEARTBEAT_TUNING,
  baseIntervalMs: 1_000,
  maxIntervalMs: 8_000,
  intervalMultiplier: 2,
  unavailableThreshold: 2,
  minIntervalMs: 200,
};

// ============================================================================
// 1. 常量与档位函数
// ============================================================================

describe('心跳常量与档位函数（mission_1797720454678_8）', () => {
  test('缺省档：15 / 30 分钟、倍数 8、阈值 3、地板 30 秒 —— owner 定调的缺省节奏', () => {
    expect(CHANNEL_HEARTBEAT_BASE_INTERVAL_MS).toBe(15 * MIN);
    expect(CHANNEL_HEARTBEAT_MAX_INTERVAL_MS).toBe(30 * MIN);
    expect(CHANNEL_HEARTBEAT_INTERVAL_MULTIPLIER).toBe(8);
    expect(CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD).toBe(3);
    expect(CHANNEL_HEARTBEAT_MIN_INTERVAL_MS).toBe(30_000);
    expect(DEFAULT_CHANNEL_HEARTBEAT_TUNING).toEqual({
      baseIntervalMs: 15 * MIN,
      maxIntervalMs: 30 * MIN,
      intervalMultiplier: 8,
      unavailableThreshold: 3,
      zeroOutputThreshold: 3,
      minIntervalMs: 30_000,
    });
  });

  test('第 n 档 = base × multiplier^(n-1)，封顶 max —— 缺省倍数 8 一步到顶', () => {
    expect(heartbeatIntervalFor(1)).toBe(15 * MIN);
    expect(heartbeatIntervalFor(2)).toBe(30 * MIN);
    expect(heartbeatIntervalFor(3)).toBe(30 * MIN);
    expect(heartbeatIntervalFor(99)).toBe(30 * MIN);
  });

  test('自定义档位：倍数与上限真的可配（不写死 15/30）', () => {
    expect(heartbeatIntervalFor(1, FINE_TUNING)).toBe(1_000);
    expect(heartbeatIntervalFor(2, FINE_TUNING)).toBe(2_000);
    expect(heartbeatIntervalFor(3, FINE_TUNING)).toBe(4_000);
    expect(heartbeatIntervalFor(4, FINE_TUNING)).toBe(8_000);
    expect(heartbeatIntervalFor(5, FINE_TUNING)).toBe(8_000);
  });
});

// ============================================================================
// 2. 观察态迁移：健康 ⇄ 异常 ⇄ 极限标注
// ============================================================================

describe('观察态迁移：健康 ⇄ 异常（mission_1797720454678_8）', () => {
  test('初始态：健康、无排期、从没探过 —— 「没出过事」不是「要探」', () => {
    expect(createChannelHeartbeatState()).toEqual({
      observation: 'healthy',
      nextHeartbeatAt: null,
      intervalMs: 15 * MIN,
      failures: 0,
      lastHeartbeatAt: null,
      lastHeartbeatOk: null,
      unavailableNotified: false,
      overrideIntervalMs: null,
      zeroOutputDeaths: 0,
    });
    expect(isChannelUsable(createChannelHeartbeatState())).toBe(true);
  });

  test('markDegraded：标异常并排第一档（刚被拒绝不立刻探，白烧配额）', () => {
    const next = markDegraded(createChannelHeartbeatState(), T0);
    expect(next.observation).toBe('degraded');
    expect(next.nextHeartbeatAt).toBe(T0 + 15 * MIN);
    expect(next.intervalMs).toBe(15 * MIN);
    expect(isChannelUsable(next)).toBe(false);
  });

  test('心跳失败：连续失败 +1、退一档、留下证据（lastHeartbeatOk = false）', () => {
    const first = applyHeartbeatResult(createChannelHeartbeatState(), 'failed', T0);
    expect(first.becameUnavailable).toBe(false);
    expect(first.recovered).toBe(false);
    expect(first.state.observation).toBe('degraded');
    expect(first.state.failures).toBe(1);
    expect(first.state.lastHeartbeatAt).toBe(T0);
    expect(first.state.lastHeartbeatOk).toBe(false);
    expect(first.state.nextHeartbeatAt).toBe(T0 + 15 * MIN);

    const second = applyHeartbeatResult(first.state, 'rate_limited', T0 + 15 * MIN);
    expect(second.state.observation).toBe('degraded');
    expect(second.state.failures).toBe(2);
    expect(second.state.nextHeartbeatAt).toBe(T0 + 15 * MIN + 30 * MIN);
  });

  test('心跳成功：回健康、清零、撤标注、不再排期 —— 受理立即恢复', () => {
    // 连败两次的通道（FINE_TUNING 阈值 2 ⇒ 已标 unavailable；
    // 「已通知」位由熔断器在跨阈值那一拍置上 —— 纯函数不替调用方动它）。
    const tuning = { ...FINE_TUNING, unavailableThreshold: 2 };
    const second = applyHeartbeatResult(
      applyHeartbeatResult(createChannelHeartbeatState(), 'failed', T0, tuning).state,
      'rate_limited',
      T0 + 15 * MIN,
      tuning
    ).state;
    const failed = { ...second, unavailableNotified: true };
    expect(failed.observation).toBe('unavailable'); // 阈值 2：第二败已标「疑似永久不可用」
    expect(second.unavailableNotified).toBe(false); // 纯函数保持调用方传入的原值
    expect(failed.unavailableNotified).toBe(true);

    const done = applyHeartbeatResult(failed, 'done', T0 + 30 * MIN);
    expect(done.recovered).toBe(true);
    expect(done.becameUnavailable).toBe(false);
    expect(done.state.observation).toBe('healthy');
    expect(done.state.failures).toBe(0);
    expect(done.state.nextHeartbeatAt).toBeNull();
    expect(done.state.lastHeartbeatAt).toBe(T0 + 30 * MIN);
    expect(done.state.lastHeartbeatOk).toBe(true);
    // 一次性通知位跟着清掉：下次再坏要重新通知一次。
    expect(done.state.unavailableNotified).toBe(false);
    expect(isChannelUsable(done.state)).toBe(true);
  });

  test('健康通道的心跳成功不算「恢复」（没有标注可撤）', () => {
    const done = applyHeartbeatResult(createChannelHeartbeatState(), 'done', T0);
    expect(done.recovered).toBe(false);
    expect(done.state.observation).toBe('healthy');
  });
});

describe('极限标注：疑似永久不可用（mission_1797720454678_8）', () => {
  test('连续失败达阈值 ⇒ 标 unavailable + 一次性通知；心跳不停（排期照旧退到上限档）', () => {
    const tuning = { ...FINE_TUNING, unavailableThreshold: 3 };
    let state = createChannelHeartbeatState();
    let at = T0;
    let notified = false;
    for (let i = 1; i <= 3; i += 1) {
      const result = applyHeartbeatResult(state, 'failed', at, tuning);
      state = result.state;
      at += heartbeatIntervalFor(i, tuning);
      if (result.becameUnavailable) {
        notified = true;
        state = { ...state, unavailableNotified: true };
      }
      expect(state.observation).toBe(i >= 3 ? 'unavailable' : 'degraded');
    }
    expect(notified).toBe(true);
    expect(state.failures).toBe(3);
    expect(state.unavailableNotified).toBe(true);
    // 关键：标注后心跳仍排着（第 3 档：base × 2²）—— 永不停止探活。
    expect(state.nextHeartbeatAt).not.toBeNull();
    expect(state.nextHeartbeatAt).toBe(T0 + 3_000 + 4_000); // 排期 = 末拍时刻 + 当档间隔
  });

  test('unavailable 后再失败 ⇒ becameUnavailable 仍为 true（通知去重靠调用方的 unavailableNotified 位）', () => {
    const tuning = { ...FINE_TUNING, unavailableThreshold: 2 };
    const first = applyHeartbeatResult(createChannelHeartbeatState(), 'failed', T0, tuning);
    expect(first.becameUnavailable).toBe(false);
    const second = applyHeartbeatResult(first.state, 'failed', T0 + 1_000, tuning);
    expect(second.becameUnavailable).toBe(true);
    // 跨阈值那一拍：熔断器置上「已通知」位（只在 !before.unavailableNotified 时发通知）。
    const notified = { ...second.state, unavailableNotified: true };
    const third = applyHeartbeatResult(second.state, 'failed', T0 + 9_000, tuning);
    // 纯函数每次都如实报「这一拍是失效拍」；**去重是熔断器的职责**（看 unavailableNotified 位）。
    expect(third.becameUnavailable).toBe(true);
    expect(third.state.observation).toBe('unavailable');
    expect(third.state.unavailableNotified).toBe(false); // 位随入参走，不替调用方去重
  });

  test('unavailable 不因新证据降级：ensureHeartbeatScheduled 保档（只有成功才撤标注）', () => {
    const unavailable: ChannelHeartbeatState = {
      ...createChannelHeartbeatState(),
      observation: 'unavailable',
      failures: 3,
      unavailableNotified: true,
      nextHeartbeatAt: T0 + 30 * MIN,
    };
    const next = ensureHeartbeatScheduled(unavailable, T0 + MIN);
    expect(next.observation).toBe('unavailable');
    expect(next.nextHeartbeatAt).toBe(T0 + 30 * MIN);
  });

  test('恢复路径：unavailable → done ⇒ 回健康、撤标注（熔断器据此发回岗通知）', () => {
    const unavailable: ChannelHeartbeatState = {
      ...createChannelHeartbeatState(),
      observation: 'unavailable',
      failures: 3,
      unavailableNotified: true,
      nextHeartbeatAt: T0,
    };
    const done = applyHeartbeatResult(unavailable, 'done', T0 + 30 * MIN);
    expect(done.recovered).toBe(true);
    expect(done.state.observation).toBe('healthy');
    expect(done.state.unavailableNotified).toBe(false);
    expect(done.state.failures).toBe(0);
  });
});

// ============================================================================
// 3. 排期：已有排期不推迟、地板防自旋
// ============================================================================

describe('心跳排期（mission_1797720454678_8）', () => {
  test('scheduleHeartbeat：排到「at + 当前档位」，档位跟连续失败走', () => {
    const state = createChannelHeartbeatState();
    expect(scheduleHeartbeat({ ...state, failures: 0 }, T0).nextHeartbeatAt).toBe(T0 + 15 * MIN);
    expect(scheduleHeartbeat({ ...state, failures: 1 }, T0).nextHeartbeatAt).toBe(T0 + 15 * MIN);
    expect(scheduleHeartbeat({ ...state, failures: 2 }, T0).nextHeartbeatAt).toBe(T0 + 30 * MIN);
    expect(scheduleHeartbeat({ ...state, failures: 0 }, T0, FINE_TUNING).nextHeartbeatAt).toBe(T0 + 1_000);
  });

  test('地板约束：间隔被配成 0 也不许自旋（effectiveMs ≥ minIntervalMs）', () => {
    const tuning = { ...FINE_TUNING, baseIntervalMs: 0, maxIntervalMs: 0, minIntervalMs: 500 };
    const next = scheduleHeartbeat(createChannelHeartbeatState(), T0, tuning);
    expect(next.nextHeartbeatAt).toBe(T0 + 500);
  });

  test('ensureHeartbeatScheduled：无排期才排期；已有未来排期不推迟 —— 连续 429 不把心跳永远推后', () => {
    const scheduled = markDegraded(createChannelHeartbeatState(), T0);
    // 又一条 429 到了：排期**原样保留**（照原计划走，不推到「再过一档」）。
    const kept = ensureHeartbeatScheduled(scheduled, T0 + MIN);
    expect(kept.nextHeartbeatAt).toBe(T0 + 15 * MIN);
    expect(kept.observation).toBe('degraded');
    // 健康通道从没排过期 ⇒ 这一刻标异常并排上。
    const fresh = ensureHeartbeatScheduled(createChannelHeartbeatState(), T0);
    expect(fresh.observation).toBe('degraded');
    expect(fresh.nextHeartbeatAt).toBe(T0 + 15 * MIN);
  });

  test('ensureHeartbeatScheduled：已过期的排期 ⇒ 拉回此刻（不空等一整档）', () => {
    const stale = markDegraded(createChannelHeartbeatState(), T0 - 60 * MIN);
    const next = ensureHeartbeatScheduled(stale, T0);
    expect(next.nextHeartbeatAt).toBe(T0 + 15 * MIN);
  });

  test('heartbeatDue：到期 / 未到期 / 无排期 —— 排期与判到期同源', () => {
    expect(heartbeatDue({ ...createChannelHeartbeatState(), nextHeartbeatAt: T0 }, T0)).toBe(true);
    expect(heartbeatDue({ ...createChannelHeartbeatState(), nextHeartbeatAt: T0 + 1 }, T0)).toBe(false);
    expect(heartbeatDue(createChannelHeartbeatState(), T0)).toBe(false);
  });

  test('isChannelUsable：健康 ⇒ 能派活；两档异常 ⇒ 不能', () => {
    expect(isChannelUsable({ ...createChannelHeartbeatState(), observation: 'degraded' })).toBe(false);
    expect(isChannelUsable({ ...createChannelHeartbeatState(), observation: 'unavailable' })).toBe(false);
  });
});

// ============================================================================
// 4. 提前探与改档（副驾传参面）
// ============================================================================

describe('提前探：requestHeartbeatNow（mission_1797720454678_8）', () => {
  test('从没探过 ⇒ 提前到此刻（第一次不受地板拦）', () => {
    const state = markDegraded(createChannelHeartbeatState(), T0);
    const next = requestHeartbeatNow(state, T0 + MIN);
    expect(next.nextHeartbeatAt).toBe(T0 + MIN);
    expect(next).not.toBe(state);
  });

  test('地板：距上次探测不足 minIntervalMs ⇒ 排到「lastHeartbeatAt + 地板」', () => {
    const probed: ChannelHeartbeatState = {
      ...createChannelHeartbeatState(),
      observation: 'degraded',
      failures: 1,
      nextHeartbeatAt: T0 + 15 * MIN,
      lastHeartbeatAt: T0 + 10_000,
      lastHeartbeatOk: false,
    };
    // 探完才过了 5 秒就要求再探 ⇒ 只能提前到「上次探测 + 30 秒」。
    const next = requestHeartbeatNow(probed, T0 + 15_000, DEFAULT_CHANNEL_HEARTBEAT_TUNING);
    expect(next.nextHeartbeatAt).toBe(T0 + 10_000 + 30_000);
  });

  test('地板之外 ⇒ 直接提到此刻（派单需求不该等整档）', () => {
    const probed: ChannelHeartbeatState = {
      ...createChannelHeartbeatState(),
      observation: 'degraded',
      nextHeartbeatAt: T0 + 15 * MIN,
      lastHeartbeatAt: T0,
      lastHeartbeatOk: false,
    };
    const next = requestHeartbeatNow(probed, T0 + 40_000);
    expect(next.nextHeartbeatAt).toBe(T0 + 40_000);
  });

  test('不许把排期推后：目标时刻比现排期更晚 ⇒ 原样返回（同一对象）', () => {
    const state = markDegraded(createChannelHeartbeatState(), T0);
    const at = T0 + 20 * MIN; // 已过原排期，地板也在过去 ⇒ floor < nextHeartbeatAt
    expect(requestHeartbeatNow(state, at)).toBe(state);
  });

  test('目标时刻（地板边界）不早于现排期 ⇒ 原样返回（提前探不许推后排期）', () => {
    const probed: ChannelHeartbeatState = {
      ...createChannelHeartbeatState(),
      observation: 'degraded',
      nextHeartbeatAt: T0 + 10_200,
      lastHeartbeatAt: T0 + 10_000,
      lastHeartbeatOk: false,
    };
    // 此刻（T0 + 10_100）在地板内 ⇒ 目标时刻 = lastHeartbeatAt + 地板 = 现排期
    //   ⇒ 不早于现排期 ⇒ 原样返回（同一对象）。
    expect(requestHeartbeatNow(probed, T0 + 10_100, FINE_TUNING)).toBe(probed);
  });

  test('健康通道（无排期）⇒ 原样返回（没有「探」可提前）', () => {
    const healthy = createChannelHeartbeatState();
    expect(requestHeartbeatNow(healthy, T0)).toBe(healthy);
  });
});

describe('改档：setHeartbeatIntervalOverride（mission_1797720454678_8）', () => {
  test('覆盖后按新档排期（task-service 口径：改了间隔立刻重排）；撤覆盖回缺省档', () => {
    const degraded = markDegraded(createChannelHeartbeatState(), T0);
    // 覆盖成 5 分钟：下一拍按 5 分钟排（不按退避档的 15 分钟）。
    const overridden = setHeartbeatIntervalOverride(degraded, 5 * MIN);
    const rescheduled = scheduleHeartbeat(overridden, T0 + MIN);
    expect(rescheduled.intervalMs).toBe(5 * MIN);
    expect(rescheduled.nextHeartbeatAt).toBe(T0 + MIN + 5 * MIN);
    // 撤掉覆盖：回到缺省档（连续失败 1 ⇒ 15 分钟）。
    const withdrawn = setHeartbeatIntervalOverride(overridden, null);
    expect(withdrawn.overrideIntervalMs).toBeNull();
    const back = scheduleHeartbeat(withdrawn, T0 + MIN);
    expect(back.intervalMs).toBe(15 * MIN);
    expect(back.nextHeartbeatAt).toBe(T0 + MIN + 15 * MIN);
  });

  test('覆盖 0 也不自旋：排期仍受地板约束', () => {
    const degraded = markDegraded(createChannelHeartbeatState(), T0);
    const zero = setHeartbeatIntervalOverride(degraded, 0);
    expect(scheduleHeartbeat(zero, T0).nextHeartbeatAt).toBe(T0 + CHANNEL_HEARTBEAT_MIN_INTERVAL_MS);
  });

  test('撤一个本来就不存在的覆盖 = 状态原样（返回等值副本）', () => {
    const healthy = createChannelHeartbeatState();
    expect(setHeartbeatIntervalOverride(healthy, null)).toEqual(healthy);
  });
});
