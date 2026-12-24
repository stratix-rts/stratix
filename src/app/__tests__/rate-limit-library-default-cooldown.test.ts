/**
 * 文件职责：**库级缺省冷却窗口**（`RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS`）—— 45 分钟。
 *
 * 背景（mission_1798080407494_30）：生产组合根的配额冷却缺省已由 env 口
 *   （`STRATIX_QUOTA_COOLDOWN_MS` ⇒ task-service.ts 的 `quotaCooldownMsFromEnv`）
 *   收成 45 分钟，但**库级缺省常量**还留在 5 小时 ⇒ 不经 env 口的程序化
 *   `createRateLimitBreaker()` 路径仍以 5h 为缺省窗口 ⇒ **两处缺省漂移**。
 *   本单把库级缺省收成与 env 口**同源**的 45 分钟（生产 env 口行为零变化）。
 *
 * 输入：库级常量 + 纯函数 `resolveQuotaRecovery` + 真实熔断器 `createRateLimitBreaker`
 *   （含生产同款装配 `rateLimitBreakerOptionsFromEnv(process.env)`）+ 可控时钟（不真睡）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不改退避倍数 / 24h 封顶 / env 优先级 / 上游 resetAt 优先（那是别的单的边界）；
 *   2. 不改组合根落点（task-service.ts）—— 本单只**读**它做「同源」对照。
 */

import {
  RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS,
  RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS,
  resolveQuotaRecovery,
} from '../services/cli-transport/rate-limit-breaker';
import {
  RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS,
  STRATIX_QUOTA_COOLDOWN_MS_ENV,
  createRateLimitBreaker,
  rateLimitBreakerOptionsFromEnv,
} from '../services/task-service';

/** 固定起点（毫秒时间戳）。 */
const T0 = 1_700_000_000_000;

/** 45 分钟（缺省窗口的期望值）。 */
const FORTY_FIVE_MIN_MS = 45 * 60 * 1000;

/** 注入前该环境变量的原值（收尾还原 ⇒ 不污染同进程其它用例）。 */
const ORIGINAL_ENV_VALUE = process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV];

afterEach(() => {
  if (ORIGINAL_ENV_VALUE === undefined) delete process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV];
  else process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV] = ORIGINAL_ENV_VALUE;
});

/**
 * 装配一条**不经 env 口**的熔断器（程序化路径）—— 只注入时钟与普通限流档，
 * 配额那三档（配置 / 上限 / **缺省窗口**）一律走**库级缺省**。
 */
const setupLibraryDefault = (): {
  breaker: ReturnType<typeof createRateLimitBreaker>;
  clock: () => number;
} => {
  let at = T0;
  const clock = (): number => at;
  const breaker = createRateLimitBreaker({
    now: clock,
    baseCooldownMs: 1_000,
    maxCooldownMs: 8_000,
  });
  return { breaker, clock };
};

/** 装配一条**生产同款**的熔断器（参数来自环境变量）+ 可控时钟。 */
const setupFromEnv = (): {
  breaker: ReturnType<typeof createRateLimitBreaker>;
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
  return { breaker, clock };
};

/** 制造一次「配额耗尽且上游没给恢复时刻」的结算，返回冷却终点。 */
const exhaustQuota = (breaker: ReturnType<typeof createRateLimitBreaker>): number => {
  const admitted = breaker.admit('claude-code');
  breaker.settle('claude-code', admitted.generation, 'rate_limited', undefined, {
    rateLimitKind: 'quota_exhausted',
  });
  return breaker.stateOf('claude-code').cooldownUntil ?? 0;
};

describe('熔断库级缺省冷却窗口：45 分钟（mission_1798080407494_30）', () => {
  test('库级缺省常量 = 45 分钟（且不再是 5 小时）', () => {
    expect(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS).toBe(FORTY_FIVE_MIN_MS);
    expect(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS).toBe(2_700_000);
    expect(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS).not.toBe(5 * 60 * 60 * 1000);
  });

  test('与组合根 env 口的缺省**同源**（两处缺省不再漂移）', () => {
    // 组合根 env 口未配时的缺省窗口 = 库级缺省 ⇒ 同一条值。
    expect(RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS).toBe(FORTY_FIVE_MIN_MS);
    expect(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS).toBe(RATE_LIMIT_QUOTA_COOLDOWN_DEFAULT_MS);
  });

  test('纯函数：上游没给恢复时刻 ⇒ default_unknown 档 = 45 分钟', () => {
    expect(resolveQuotaRecovery({ now: T0, failures: 1 })).toEqual({
      cooldownMs: FORTY_FIVE_MIN_MS,
      source: 'default_unknown',
    });
  });

  test('程序化装配（**不经 env 口**）⇒ 配额冷却终点 = now + 45 分钟', () => {
    delete process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV];
    const { breaker } = setupLibraryDefault();
    expect(exhaustQuota(breaker)).toBe(T0 + FORTY_FIVE_MIN_MS);
  });

  test('**env 仍优先**：部署侧配了 STRATIX_QUOTA_COOLDOWN_MS ⇒ 走「配置」档，胜过库级缺省', () => {
    process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV] = '600000'; // 10 分钟
    const { breaker } = setupFromEnv();
    // 10 分钟 ≠ 45 分钟 ⇒ 证明 env 口仍压在库级缺省之上。
    expect(exhaustQuota(breaker)).toBe(T0 + 600_000);
  });

  test('上游 resetAt **更优先**：既压过 env 口，也压过库级缺省', () => {
    // ① 不配 env：上游给的 20 分钟胜过库级缺省 45 分钟。
    delete process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV];
    const withLibraryDefault = setupLibraryDefault();
    const admitted = withLibraryDefault.breaker.admit('claude-code');
    withLibraryDefault.breaker.settle(
      'claude-code',
      admitted.generation,
      'rate_limited',
      undefined,
      { rateLimitKind: 'quota_exhausted', resetAt: T0 + 20 * 60_000 }
    );
    expect(withLibraryDefault.breaker.stateOf('claude-code').cooldownUntil).toBe(
      T0 + 20 * 60_000
    );

    // ② 配了 env（10 分钟）：上游给的 20 分钟仍更优先。
    process.env[STRATIX_QUOTA_COOLDOWN_MS_ENV] = '600000';
    const withEnv = setupFromEnv();
    const admitted2 = withEnv.breaker.admit('claude-code');
    withEnv.breaker.settle(
      'claude-code',
      admitted2.generation,
      'rate_limited',
      undefined,
      { rateLimitKind: 'quota_exhausted', resetAt: T0 + 20 * 60_000 }
    );
    expect(withEnv.breaker.stateOf('claude-code').cooldownUntil).toBe(T0 + 20 * 60_000);
  });

  test('退避倍数与 24h 封顶零触碰：第 2 次 = 90 分钟，连续耗尽封顶 24 小时', () => {
    expect(resolveQuotaRecovery({ now: T0, failures: 2 }).cooldownMs).toBe(
      2 * FORTY_FIVE_MIN_MS
    );
    expect(resolveQuotaRecovery({ now: T0, failures: 50 }).cooldownMs).toBe(
      RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS
    );
    expect(RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS).toBe(24 * 60 * 60 * 1000);
  });
});
