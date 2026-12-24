/**
 * 文件职责：**配额耗尽且上游没给恢复时刻时的冷却终点**（@since task_1798078688024_14）。
 *
 * 背景（真机 2026-12-24 09:31 实证）：上游 429 的 payload 里 `rateLimits=null`
 *   （**没有** reset 信息）⇒ 熔断器对 `quota_exhausted` 只能盲设冷却；
 *   原先的盲等窗口是**写死的 5 小时**（14:31 才放行），而真实窗口 ≈10 分钟就恢复
 *   ⇒ 白丢整条车道（`claude-code` 与 `minimax` 共用同一份额度 ⇒ 全组拒收）。
 *   本单把这一档冷却终点改成**部署侧可配**：`STRATIX_QUOTA_COOLDOWN_MS`，
 *   缺省 45 分钟。
 *
 * 输入：真实熔断器（`createRateLimitBreaker`）+ 生产同款参数装配
 *   （`rateLimitBreakerOptionsFromEnv(process.env)` —— 生产组合根不注入熔断器参数，
 *   这道口出来的就是生产实际拿到的参数）+ 可控时钟（不真睡）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不改受理判据 / 半开语义 / 退避加长（那是别的单的边界）；
 *   2. 断言**行为**（冷却终点 / 放行），不钉实现细节（不直接断言内部函数返回值）。
 */

import {
  RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS,
  STRATIX_QUOTA_COOLDOWN_MS_ENV,
  createRateLimitBreaker,
  rateLimitBreakerOptionsFromEnv,
} from '../services/task-service';

/** 固定起点（毫秒时间戳）。 */
const T0 = 1_700_000_000_000;

/** 注入前该环境变量的原值（收尾还原 ⇒ 不污染同进程其它用例）。 */
const ORIGINAL_ENV_VALUE = process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV];

afterEach(() => {
  if (ORIGINAL_ENV_VALUE === undefined) delete process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV];
  else process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV] = ORIGINAL_ENV_VALUE;
});

/**
 * 装配一条**生产同款**的熔断器：参数来自环境变量（含冷却终点那一档）+ 可控时钟。
 */
const setup = (): {
  breaker: ReturnType<typeof createRateLimitBreaker>;
  advance: (ms: number) => void;
  clock: () => number;
} => {
  let at = T0;
  const clock = (): number => at;
  const breaker = createRateLimitBreaker({
    ...rateLimitBreakerOptionsFromEnv(process.env),
    now: clock,
    baseCooldownMs: 1_000,
    maxCooldownMs: 8_000,
  });
  return { breaker, advance: (ms) => { at += ms; }, clock };
};

/** 制造一次「配额耗尽且上游没给恢复时刻」的结算，返回冷却终点。 */
const exhaustQuota = (
  breaker: ReturnType<typeof createRateLimitBreaker>
): number => {
  const admission = breaker.admit('claude-code');
  expect(admission.allowed).toBe(true);
  breaker.settle('claude-code', admission.generation, 'rate_limited', undefined, {
    rateLimitKind: 'quota_exhausted',
  });
  return breaker.stateOf('claude-code').cooldownUntil;
};

describe('配额冷却终点：上游没给恢复时刻时的等待窗口（task_1798078688024_14）', () => {
  test('缺省：没配环境变量 ⇒ 冷却终点 = now + 45 分钟（不是 5 小时盲等）', () => {
    delete process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV];
    const { breaker, clock } = setup();

    const cooldownUntil = exhaustQuota(breaker);

    // 缺省窗口就是 45 分钟（2700000ms）。
    expect(RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS).toBe(45 * 60 * 1000);
    expect(RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS).toBe(2_700_000);
    expect(cooldownUntil).toBe(clock() + RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS);
    // 这一条就是「盲等 5 小时」的钉子：45 分钟 ≠ 5 小时。
    expect(cooldownUntil).not.toBe(clock() + 5 * 60 * 60 * 1000);
  });

  test('显式配置：环境变量给了毫秒数 ⇒ 冷却终点 = now + 该值', () => {
    process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV] = '600000'; // 10 分钟
    const { breaker, clock } = setup();

    expect(exhaustQuota(breaker)).toBe(clock() + 600_000);
  });

  test('配错（缺省 / 非数字 / 非正数）⇒ 一律回退 45 分钟缺省窗口（不抛、不放行去再撞额度）', () => {
    for (const raw of ['', '  ', 'abc', '0', '-1', '1.5']) {
      process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV] = raw;
      const { breaker, clock } = setup();
      expect(exhaustQuota(breaker)).toBe(clock() + RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS);
    }
  });

  test('上游给了恢复时刻 ⇒ 仍优先用上游的值（配置只管「上游没给」那一档）', () => {
    process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV] = '600000'; // 10 分钟
    const { breaker, clock } = setup();

    const admission = breaker.admit('claude-code');
    expect(admission.allowed).toBe(true);
    const upstreamResetAt = clock() + 3_600_000; // 上游说一小时后恢复
    breaker.settle('claude-code', admission.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
      resetAt: upstreamResetAt,
    });

    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(upstreamResetAt);
  });

  test('冷却到点 ⇒ 转半开放行**一次**探活（同通道第二路仍被拒）', () => {
    delete process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV];
    const { breaker, advance, clock } = setup();

    const cooldownUntil = exhaustQuota(breaker);
    expect(breaker.stateOf('claude-code').status).toBe('open');

    // 冷却没过 ⇒ 拒收（配额语义，不放行去再撞额度）。
    const early = breaker.admit('claude-code');
    expect(early.allowed).toBe(false);
    expect(early.rateLimitKind).toBe('quota_exhausted');

    // 冷却到点 ⇒ 半开，放**一路**去探活。
    advance(cooldownUntil - clock() + 1_000);
    const probe = breaker.admit('claude-code');
    expect(probe.allowed).toBe(true);
    expect(breaker.stateOf('claude-code').status).toBe('half_open');

    // 同通道第二路仍被拒（半开严格单路）。
    const second = breaker.admit('claude-code');
    expect(second.allowed).toBe(false);
    expect(second.blockedBy).toBe('probe_busy');
  });
});
