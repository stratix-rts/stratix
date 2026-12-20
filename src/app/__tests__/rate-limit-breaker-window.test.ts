/**
 * 文件职责：**熔断开放期内的窗口稳定性**（mission_1797712759344_10；@since mission_1797720454678_8
 *   随「观察态 + 心跳」范式改口径：配额恢复探针 → **通道心跳**）。
 *   冷却点（cooldownUntil）只由**上游证据**推动：正式任务真撞 429（settleInner）
 *   或心跳成功（观察态回健康）；**被拒的派单**与**失败的心跳**都不许刷新它。
 *
 * 背景（真机 2026-12-20 04:32-04:37 自动驾驶派单，journal 实证）：
 *   冷却点在开放期内被一次次往后拖 —— 04:05:48 拖 +162s、04:35:51 拖 +1800s，
 *   拖的正是**探测失败退避**（失败 ⇒ cooldownUntil = max(cooldownUntil, 下一针时刻)）；
 *   派单方按「等冷却结束再试」永远等不到一个稳定的时刻（拒绝路径本身是纯读，不是漂移的来源）。
 *
 * 输入：真实熔断器（createRateLimitBreaker）+ 可控时钟（不真睡）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不用手工快照冒充真实熔断态 —— 开闸、心跳、拒绝全走真实熔断器；
 *   2. 不改配额分组判定逻辑（通道归属由 kinds 决定，与本用例无关）；
 *   3. 不把「心跳失败」当上游证据 —— 心跳失败只推进**心跳自己的相位**（nextHeartbeatAt）。
 */

import { createRateLimitBreaker } from '../services/task-service';

/** 固定起点（毫秒时间戳）。 */
const T0 = 1_700_000_000_000;
/** 上游给的配额窗口：27 分钟（比心跳的 15 分钟首针长，但比心跳的失败退避短 ⇒ 正是会漂的那一种）。 */
const QUOTA_WINDOW_MS = 27 * 60_000;

describe('熔断开放期：窗口不被刷新（mission_1797712759344_10）', () => {
  const setup = (): {
    breaker: ReturnType<typeof createRateLimitBreaker>;
    advance: (ms: number) => void;
    clock: () => number;
  } => {
    let at = T0;
    const clock = (): number => at;
    const breaker = createRateLimitBreaker({
      now: clock,
      baseCooldownMs: 60_000,
      maxCooldownMs: 30 * 60_000,
      // 心跳缺省档（15 / 30 分钟两档）+ 探测地板（30s）。
      heartbeatBaseIntervalMs: 15 * 60_000,
      heartbeatMaxIntervalMs: 30 * 60_000,
      heartbeatMinIntervalMs: 30_000,
    });
    return { breaker, advance: (ms) => { at += ms; }, clock };
  };

  /** 开一条配额窗口（上游给了 retryAfterMs ⇒ 冷却点 = now + 27 分钟）。 */
  const openQuota = (
    breaker: ReturnType<typeof createRateLimitBreaker>
  ): number => {
    const admission = breaker.admit('claude-code');
    expect(admission.allowed).toBe(true);
    breaker.settle('claude-code', admission.generation, 'rate_limited', QUOTA_WINDOW_MS, {
      rateLimitKind: 'quota_exhausted',
    });
    return breaker.stateOf('claude-code').cooldownUntil;
  };

  test('心跳失败 ⇒ 冷却点原样不动（心跳只推进自己的相位）', () => {
    const { breaker, advance, clock } = setup();
    const window0 = openQuota(breaker);
    expect(window0).toBe(T0 + QUOTA_WINDOW_MS);
    // 首针 = now + 15min（缺省第一档）。
    expect(breaker.nextHeartbeatAt()).toBe(T0 + 15 * 60_000);

    // 首针到期 ⇒ 心跳跑一轮失败。
    advance(15 * 60_000);
    const lease = breaker.claimHeartbeat();
    expect(lease).not.toBeNull();
    expect(breaker.settleHeartbeat(lease!, 'failed')).toEqual({ applied: true });

    // 冷却点不动（这一条就是 2026-12-20 真机漂 +162s / +1800s 的那一步）。
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(window0);
    expect(breaker.stateOf('claude-code').status).toBe('open');
    // 心跳没被关掉：它自己的相位照旧推进（失败 ⇒ 退避一档）。
    expect(breaker.nextHeartbeatAt()).toBe(clock() + 15 * 60_000);
  });

  test('开放期内连续 N 次被拒 ⇒ 冷却点逐次相等（N≥3 回归钉子）', () => {
    const { breaker, advance } = setup();
    const window0 = openQuota(breaker);

    const seen: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      advance(60_000); // 每轮试派隔一分钟（真实派单方就是这么轮询的）
      const admission = breaker.admit('claude-code');
      expect(admission.allowed).toBe(false);
      // @since mission_1797720454678_8：受理判据 = 最近心跳证据 ⇒ 拒绝原因是「等证据」。
      expect(admission.blockedBy).toBe('heartbeat_pending');
      // 重试提示 = 「上游等待窗口」与「下一次心跳」里**较早**的那个
      //   （两件事都能带来新证据，谁先来先重试）。
      expect(admission.retryAfterMs).toBe(
        Math.min(
          window0 - (T0 + 60_000 * (round + 1)),
          T0 + 15 * 60_000 - (T0 + 60_000 * (round + 1))
        )
      );
      seen.push(breaker.stateOf('claude-code').cooldownUntil);
    }
    expect(seen).toEqual([window0, window0, window0]);
  });

  test('心跳失败 + 连续试派交错 ⇒ 冷却点仍然逐次相等', () => {
    const { breaker, advance } = setup();
    const window0 = openQuota(breaker);

    // 先让心跳在窗口内失败一轮（真机 2026-12-20 04:05:48 漂 +162s 的那一步）。
    advance(15 * 60_000);
    const lease = breaker.claimHeartbeat();
    expect(lease).not.toBeNull();
    expect(breaker.settleHeartbeat(lease!, 'failed')).toEqual({ applied: true });

    const seen: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      advance(60_000); // 窗口内（27 分钟）逐次试派
      const admission = breaker.admit('claude-code');
      expect(admission.allowed).toBe(false);
      expect(admission.blockedBy).toBe('heartbeat_pending');
      seen.push(breaker.stateOf('claude-code').cooldownUntil);
    }
    expect(seen).toEqual([window0, window0, window0]);
  });

  test('窗口已过期：心跳失败也不把冷却点推后（窗口只由上游证据推动）', () => {
    const { breaker, advance, clock } = setup();
    const window0 = openQuota(breaker);

    // 心跳连跑两轮失败（**未达**「疑似永久不可用」的阈值 3 ⇒ 观察态仍是「异常」）。
    for (let round = 0; round < 2; round += 1) {
      const next = breaker.nextHeartbeatAt();
      expect(next).not.toBeNull();
      advance((next as number) - clock());
      const lease = breaker.claimHeartbeat();
      expect(lease).not.toBeNull();
      expect(breaker.settleHeartbeat(lease!, 'failed')).toEqual({ applied: true });
    }
    // 冷却点没被心跳推后（修复前 = 窗口 + 心跳退避，一轮一个样）。
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(window0);
    // 窗口已过 ⇒ 观察态虽仍是「异常」，但**放一路真实任务**去取新证据（标准熔断语义）。
    expect(breaker.admit('claude-code').allowed).toBe(true);
  });

  test('连续心跳失败达阈值 ⇒ 标注「疑似永久不可用」+ 一律不受理（心跳不停）', () => {
    const { breaker, advance, clock } = setup();
    const window0 = openQuota(breaker);

    // 第三轮失败 ⇒ 连续失败达阈值（3）⇒ 观察态转 unavailable。
    for (let round = 0; round < 3; round += 1) {
      const next = breaker.nextHeartbeatAt();
      expect(next).not.toBeNull();
      advance((next as number) - clock());
      const lease = breaker.claimHeartbeat();
      expect(lease).not.toBeNull();
      expect(breaker.settleHeartbeat(lease!, 'failed')).toEqual({ applied: true });
    }
    expect(breaker.stateOf('claude-code').observation).toBe('unavailable');
    expect(breaker.stateOf('claude-code').unavailable).toBe(true);
    // 冷却点照样没被心跳推后（心跳失败不是上游证据）。
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(window0);
    // 疑似永久不可用 ⇒ 不受理（派单方该改道或排队）。
    const admission = breaker.admit('claude-code');
    expect(admission.allowed).toBe(false);
    expect(admission.blockedBy).toBe('channel_unavailable');
    // **心跳不停**：仍排着下一轮（退避到上限档 30 分钟）。
    expect(breaker.nextHeartbeatAt()).toBe(clock() + 30 * 60_000);
  });

  test('心跳成功照旧提前开闸（上游提前恢复 ⇒ 冷却点归零、观察态回健康）', () => {
    const { breaker, advance } = setup();
    openQuota(breaker);

    advance(15 * 60_000);
    const lease = breaker.claimHeartbeat();
    expect(lease).not.toBeNull();
    expect(breaker.settleHeartbeat(lease!, 'done')).toEqual({ applied: true });

    expect(breaker.stateOf('claude-code').status).toBe('closed');
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(0);
    // 观察态回健康 ⇒ 不再排心跳（健康通道不必探）。
    expect(breaker.stateOf('claude-code').observation).toBe('healthy');
    expect(breaker.nextHeartbeatAt()).toBeNull();
  });
});
