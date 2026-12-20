/**
 * 文件职责：**熔断开放期内的窗口稳定性**（mission_1797712759344_10）——
 *   冷却点（cooldownUntil）只由**上游证据**推动：正式任务真撞 429（settleInner）
 *   或配额恢复探针成功（closed）；**被拒的派单**与**失败的配额恢复探针**都不许刷新它。
 *
 * 背景（真机 2026-12-20 04:32-04:37 自动驾驶派单，journal 实证）：
 *   冷却点在开放期内被一次次往后拖 —— 04:05:48 拖 +162s、04:35:51 拖 +1800s，
 *   拖的正是**配额恢复探针的失败退避**（探针失败 ⇒ cooldownUntil = max(cooldownUntil, 下一针时刻)）；
 *   派单方按「等冷却结束再试」永远等不到一个稳定的时刻（拒绝路径本身是纯读，不是漂移的来源）。
 *
 * 输入：真实熔断器（createRateLimitBreaker）+ 可控时钟（不真睡）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不用手工快照冒充真实熔断态 —— 开闸、探针、拒绝全走真实熔断器；
 *   2. 不改配额分组判定逻辑（通道归属由 kinds 决定，与本用例无关）；
 *   3. 不把「探针失败」当上游证据 —— 探针失败只推进**探针自己的相位**（quotaProbeAt）。
 */

import { createRateLimitBreaker } from '../services/task-service';

/** 固定起点（毫秒时间戳）。 */
const T0 = 1_700_000_000_000;
/** 上游给的配额窗口：27 分钟（比探针的 15 分钟首针长，但比探针的失败退避短 ⇒ 正是会漂的那一种）。 */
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
      quotaProbeBaseCooldownMs: 15 * 60_000,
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

  test('配额恢复探针失败 ⇒ 冷却点原样不动（探针只推进自己的相位）', () => {
    const { breaker, advance, clock } = setup();
    const window0 = openQuota(breaker);
    expect(window0).toBe(T0 + QUOTA_WINDOW_MS);
    // 首针 = min(冷却点, now + 15min)。
    expect(breaker.nextQuotaProbeAt()).toBe(T0 + 15 * 60_000);

    // 首针到期 ⇒ 探针跑一轮失败。
    advance(15 * 60_000);
    const lease = breaker.claimQuotaProbe();
    expect(lease).not.toBeNull();
    expect(breaker.settleQuotaProbe(lease!, 'failed')).toEqual({ applied: true });

    // 冷却点不动（这一条就是 2026-12-20 真机漂 +162s / +1800s 的那一步）。
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(window0);
    expect(breaker.stateOf('claude-code').status).toBe('open');
    // 探针没被关掉：它自己的相位照旧推进（失败 ⇒ 退避一档）。
    expect(breaker.nextQuotaProbeAt()).toBe(clock() + 15 * 60_000);
  });

  test('开放期内连续 N 次被拒 ⇒ 冷却点逐次相等（N≥3 回归钉子）', () => {
    const { breaker, advance } = setup();
    const window0 = openQuota(breaker);

    const seen: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      advance(60_000); // 每轮试派隔一分钟（真实派单方就是这么轮询的）
      const admission = breaker.admit('claude-code');
      expect(admission.allowed).toBe(false);
      expect(admission.blockedBy).toBe('cooldown');
      // 剩余冷却逐次变小，但**冷却点**逐次相等 ⇒ 派单方能按同一个时刻排重试。
      expect(admission.retryAfterMs).toBe(window0 - (T0 + 60_000 * (round + 1)));
      seen.push(breaker.stateOf('claude-code').cooldownUntil);
    }
    expect(seen).toEqual([window0, window0, window0]);
  });

  test('探针失败 + 连续试派交错 ⇒ 冷却点仍然逐次相等', () => {
    const { breaker, advance } = setup();
    const window0 = openQuota(breaker);

    // 先让探针在窗口内失败一轮（真机 2026-12-20 04:05:48 漂 +162s 的那一步）。
    advance(15 * 60_000);
    const lease = breaker.claimQuotaProbe();
    expect(lease).not.toBeNull();
    expect(breaker.settleQuotaProbe(lease!, 'failed')).toEqual({ applied: true });

    const seen: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      advance(60_000); // 窗口内（27 分钟）逐次试派
      const admission = breaker.admit('claude-code');
      expect(admission.allowed).toBe(false);
      expect(admission.blockedBy).toBe('cooldown');
      seen.push(breaker.stateOf('claude-code').cooldownUntil);
    }
    expect(seen).toEqual([window0, window0, window0]);
  });

  test('窗口已过期：探针失败也不把冷却点推后（窗口只由上游证据推动）', () => {
    const { breaker, advance, clock } = setup();
    const window0 = openQuota(breaker);

    // 探针连跑三轮失败（每一轮走到**下一针的时刻** —— 探针相位自己会退避）。
    for (let round = 0; round < 3; round += 1) {
      const next = breaker.nextQuotaProbeAt();
      expect(next).not.toBeNull();
      advance((next as number) - clock());
      const lease = breaker.claimQuotaProbe();
      expect(lease).not.toBeNull();
      expect(breaker.settleQuotaProbe(lease!, 'failed')).toEqual({ applied: true });
    }
    // 冷却点没被探针推后（修复前 = 窗口 + 探针退避，一轮一个样）。
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(window0);
    // 窗口已过 ⇒ 通道可以再试一次（拿新鲜的上游证据），这是标准熔断语义。
    expect(breaker.admit('claude-code').allowed).toBe(true);
  });

  test('探针成功照旧提前开闸（上游提前恢复 ⇒ 冷却点归零）', () => {
    const { breaker, advance } = setup();
    openQuota(breaker);

    advance(15 * 60_000);
    const lease = breaker.claimQuotaProbe();
    expect(lease).not.toBeNull();
    expect(breaker.settleQuotaProbe(lease!, 'done')).toEqual({ applied: true });

    expect(breaker.stateOf('claude-code').status).toBe('closed');
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(0);
    expect(breaker.nextQuotaProbeAt()).toBeNull();
  });
});
