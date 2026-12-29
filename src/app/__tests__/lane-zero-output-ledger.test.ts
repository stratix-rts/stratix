/**
 * 文件职责：**零产出判死进通道健康账**（@since task_1798549269842_121 · SPEC
 *   mission_160R2）的纯策略 + 熔断器单元钉子。
 *
 * 背景（真机 2026-12-29 openclaw 车道三连 provision_timeout 判死）：
 *   task_1798518388772_89 / task_1798519733504_95 / task_1798520758298_98 三单
 *   先后受理后零产出判死（m143 / m150 编组连坐 cancelled），而 13:05 派单泵仍点名
 *   照野接 R4 —— 现行熔断只看心跳失败，零产出判死不进任何账 ⇒ 坏车道照常被点名。
 *
 * 本文件钉三件事：
 *   ① 判死进账：noteZeroOutputDeath 计数 +1、观察态落 degraded、心跳排期兜底
 *      （钉子①：判死累计进通道健康账）；
 *   ② 达阈值（缺省 3）⇒ 快照 view.zeroOutputDeaths 达标、均衡排除判据成立
 *      （受理判据零改动：admit 在窗口外仍放一路试通）；
 *   ③ 恢复路径不受影响：成功心跳 ⇒ 账清零、车道回岗；失败心跳不动零产出账
 *      （两本账互不顶替）；人工复位也清账。
 *
 * 输入：真实熔断器（createRateLimitBreaker）+ 可控时钟；纯策略函数直测。
 * 输出：jest 断言。
 * 禁止事项：不打桩熔断器内部态 —— 全走公开窄口（noteZeroOutputDeath / settleHeartbeat /
 *   resetObservation / stateOf）。
 */

import {
  applyHeartbeatResult,
  createChannelHeartbeatState,
  DEFAULT_CHANNEL_HEARTBEAT_TUNING,
  ensureHeartbeatScheduled,
  isLaneZeroOutputUnhealthy,
  LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD,
  noteZeroOutputDeathState,
} from '../services/channel-heartbeat';
import { createRateLimitBreaker } from '../services/task-service';

const T0 = 1_700_000_000_000;
const STEP = 60_000;

describe('零产出判死账：纯策略（channel-heartbeat）', () => {
  test('进账窄口：计数 +1、观察态 degraded、排期兜底；已有排期不推迟', () => {
    const state = createChannelHeartbeatState();
    expect(state.zeroOutputDeaths).toBe(0);

    const first = noteZeroOutputDeathState(state, T0);
    expect(first.zeroOutputDeaths).toBe(1);
    expect(first.observation).toBe('degraded');
    expect(first.nextHeartbeatAt).toBe(T0 + DEFAULT_CHANNEL_HEARTBEAT_TUNING.baseIntervalMs);

    // 已有排期不推迟（第 2 笔不动排期）；第 3 笔达阈值。
    const second = noteZeroOutputDeathState(first, T0 + STEP);
    expect(second.zeroOutputDeaths).toBe(2);
    expect(second.nextHeartbeatAt).toBe(first.nextHeartbeatAt);
    const third = noteZeroOutputDeathState(second, T0 + 2 * STEP);
    expect(third.zeroOutputDeaths).toBe(3);
    expect(third.observation).toBe('degraded'); // 不进 unavailable 档（那是心跳账专属）
    expect(isLaneZeroOutputUnhealthy(third)).toBe(true);
    expect(isLaneZeroOutputUnhealthy(second)).toBe(false);
  });

  test('429 的排期门零污染：ensureHeartbeatScheduled 不动零产出账（两本账互不顶替）', () => {
    const seeded = noteZeroOutputDeathState(createChannelHeartbeatState(), T0);
    expect(seeded.zeroOutputDeaths).toBe(1);
    const after429 = ensureHeartbeatScheduled(seeded, T0 + STEP);
    expect(after429.zeroOutputDeaths).toBe(1); // 限流证据不给零产出账记账
    expect(after429.observation).toBe('degraded');
    expect(after429.nextHeartbeatAt).toBe(seeded.nextHeartbeatAt); // 已有排期不推迟
  });

  test('成功心跳清零账；失败心跳不动账（两本账互不顶替）', () => {
    const seeded = noteZeroOutputDeathState(
      noteZeroOutputDeathState(
        noteZeroOutputDeathState(createChannelHeartbeatState(), T0),
        T0 + STEP
      ),
      T0 + 2 * STEP
    );
    expect(seeded.zeroOutputDeaths).toBe(3);

    const failed = applyHeartbeatResult(seeded, 'failed', T0 + 3 * STEP).state;
    expect(failed.zeroOutputDeaths).toBe(3); // 心跳失败不顶替零产出账
    expect(failed.observation).toBe('degraded');

    const recovered = applyHeartbeatResult(failed, 'done', T0 + 4 * STEP).state;
    expect(recovered.zeroOutputDeaths).toBe(0); // 心跳成功 ⇒ 账清零、车道回岗
    expect(recovered.observation).toBe('healthy');
  });

  test('阈值常量与心跳阈值同款（=3）', () => {
    expect(LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD).toBe(3);
    expect(DEFAULT_CHANNEL_HEARTBEAT_TUNING.zeroOutputThreshold).toBe(3);
  });
});

describe('零产出判死账：熔断器窄口（createRateLimitBreaker）', () => {
  const setup = () => {
    let at = T0;
    const clock = (): number => at;
    const advance = (ms: number): void => {
      at += ms;
    };
    const breaker = createRateLimitBreaker({ now: clock });
    return { breaker, advance, clock };
  };

  test('钉子①：三笔进账 ⇒ 计数 3、观察态 degraded、排期兜底存在', () => {
    const { breaker } = setup();
    // 先建通道：stateOf 的懒建语义会建通道，noteZeroOutputDeath 才有地方落账。
    expect(breaker.stateOf('openclaw').zeroOutputDeaths ?? 0).toBe(0);

    expect(breaker.noteZeroOutputDeath('openclaw')).toBe(true);
    expect(breaker.noteZeroOutputDeath('openclaw')).toBe(true);
    expect(breaker.noteZeroOutputDeath('openclaw')).toBe(true);

    const view = breaker.stateOf('openclaw');
    expect(view.zeroOutputDeaths).toBe(3);
    expect(view.observation).toBe('degraded');
    expect(view.nextHeartbeatAt).toBeGreaterThan(0);
  });

  test('钉子②：达阈值 ⇒ 均衡排除判据成立；受理判据零改动（窗口外仍放一路试通）', () => {
    const { breaker, advance, clock } = setup();
    breaker.stateOf('openclaw');
    for (let i = 0; i < LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD; i += 1) {
      breaker.noteZeroOutputDeath('openclaw');
    }
    const view = breaker.stateOf('openclaw');
    // 消费面判据（gateway incidentLaneReason / 泵 lane_unhealthy 吃的就是这个字段）：
    expect(view.zeroOutputDeaths).toBeGreaterThanOrEqual(LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD);
    expect(view.unavailable).toBe(false); // 不进 unavailable 档 —— 那是心跳账专属
    // 受理判据**零改动**：degraded + 冷却窗口已过 ⇒ 仍放一路试通（拒单门不因零产出账收紧）。
    advance(31 * 60_000);
    const admission = breaker.admit('openclaw');
    expect(admission.allowed).toBe(true);
    expect(clock()).toBeGreaterThan(0);
  });

  test('钉子③：成功心跳 ⇒ 账清零、观察态回健康（车道回岗）；失败心跳不动账', () => {
    const { breaker, advance, clock } = setup();
    breaker.stateOf('openclaw');
    for (let i = 0; i < 3; i += 1) breaker.noteZeroOutputDeath('openclaw');
    expect(breaker.stateOf('openclaw').zeroOutputDeaths).toBe(3);

    // 心跳失败一轮：账不动（观察态仍异常）。
    advance(15 * 60_000);
    const failedLease = breaker.claimHeartbeat();
    expect(failedLease).not.toBeNull();
    breaker.settleHeartbeat(failedLease!, 'failed');
    expect(breaker.stateOf('openclaw').zeroOutputDeaths).toBe(3);

    // 心跳成功 ⇒ 账清零 + 回岗（恢复路径不受影响）。
    advance(15 * 60_000);
    const okLease = breaker.claimHeartbeat();
    expect(okLease).not.toBeNull();
    breaker.settleHeartbeat(okLease!, 'done');
    const recovered = breaker.stateOf('openclaw');
    expect(recovered.zeroOutputDeaths ?? 0).toBe(0);
    expect(recovered.observation).toBe('healthy');
    expect(breaker.admit('openclaw').allowed).toBe(true);
    expect(clock()).toBeGreaterThan(0);
  });

  test('人工复位 ⇒ 账清零（逃生舱覆盖零产出账）；没建过的通道不记账', () => {
    const { breaker } = setup();
    expect(breaker.noteZeroOutputDeath('kimi')).toBe(false); // 通道没建过 ⇒ false
    breaker.stateOf('minimax');
    expect(breaker.noteZeroOutputDeath('minimax')).toBe(true);
    expect(breaker.resetObservation('minimax')).toBe(true);
    expect(breaker.stateOf('minimax').zeroOutputDeaths ?? 0).toBe(0);
    expect(breaker.stateOf('minimax').observation).toBe('healthy');
  });

  test('阈值可配（zeroOutputDeathThreshold=2）⇒ 两笔即达标', () => {
    let at = T0;
    const breaker = createRateLimitBreaker({ now: (): number => at, zeroOutputDeathThreshold: 2 });
    breaker.stateOf('openclaw');
    breaker.noteZeroOutputDeath('openclaw');
    const one = breaker.stateOf('openclaw');
    expect(one.zeroOutputDeaths).toBe(1);
    // 判据吃注入阈值：计数 1 < 2 ⇒ 未达标。
    expect(isLaneZeroOutputUnhealthy({ zeroOutputDeaths: one.zeroOutputDeaths ?? 0 }, { ...DEFAULT_CHANNEL_HEARTBEAT_TUNING, zeroOutputThreshold: 2 })).toBe(false);
    breaker.noteZeroOutputDeath('openclaw');
    const two = breaker.stateOf('openclaw');
    expect(two.zeroOutputDeaths).toBe(2);
    expect(isLaneZeroOutputUnhealthy({ zeroOutputDeaths: two.zeroOutputDeaths ?? 0 }, { ...DEFAULT_CHANNEL_HEARTBEAT_TUNING, zeroOutputThreshold: 2 })).toBe(true);
    at += 1; // 时刻微步进，确认状态稳定（无隐藏时钟依赖）
    expect(breaker.stateOf('openclaw').zeroOutputDeaths).toBe(2);
  });

  test('配额分组：组员判死记到**整组**通道上（共用一条通道 = 共用一本账）', () => {
    const breaker = createRateLimitBreaker({
      now: (): number => T0,
      quotaGroups: [
        ['claude-code', 'minimax'],
      ],
    });
    breaker.stateOf('claude-code'); // 建组通道（键 = claude-code）
    expect(breaker.noteZeroOutputDeath('minimax')).toBe(true); // 组员喂账
    expect(breaker.stateOf('claude-code').zeroOutputDeaths).toBe(1); // 落在整组通道
    expect(breaker.stateOf('minimax').zeroOutputDeaths).toBe(1); // 同账同读
  });
});
