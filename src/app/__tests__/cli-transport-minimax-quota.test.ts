/**
 * 单测：mcode（MiniMax 官方 CLI）配额耗尽的归一 + 熔断配额分组（task_260）。
 *
 * 事故链（2026-12-06 23:53，任务 task_1796572421381_1）：
 *   mcode 路真实 stderr 一行（退出码非 0）：
 *   `mcode exec failed: The run failed: 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056). Retry after the connection recovers.`
 *   当时失败原因被记成「CLI 异常退出：…（2056）…」= `nonzero_exit` ⇒ **不进熔断**
 *   （额度没了还继续撞；claude-code 路同一事故已被归一成 quota_exhausted）。
 *
 * 覆盖四块：
 *   1. **adapter** —— mcode 的 stderr 里的配额耗尽要认出来（且**宁窄勿宽**：
 *      裸 `(429)` / 噪声行 / 泛化失败都不许翻成限流）；
 *   2. **runtime** —— stderr 里的 `error{rate_limited}` **只在进程非 0 退出的失败语境**被采纳
 *      （退出码 0 绝不翻成限流；无关 stderr 仍是 nonzero_exit）；
 *   3. **熔断器** —— 配额分组：同组 kind **共用一条通道**（长窗口冷却、整组单路试通、整组恢复）；
 *   4. **配置入口** —— `parseRateLimitQuotaGroups` / `rateLimitBreakerOptionsFromEnv`
 *      （缺省不分组 = 行为不变；配错即抛，不静默忽略）。
 *
 * ⚠️ 证据边界：本轮**没有**真实耗尽 MiniMax 额度 —— 2056 样例来自事故日志，
 *   复现走**假进程夹具**（helpers/fake-process），不调真实 mcode。
 */

import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { AgentKind } from '../../core/types';
import { createMinimaxAdapter } from '../services/cli-transport/adapters/minimax';
import {
  RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS,
  parseRateLimitQuotaGroups,
} from '../services/cli-transport/rate-limit-breaker';
import { createCliTransport } from '../services/cli-transport/runtime';
import {
  RATE_LIMIT_EVIDENCE_MAX_CHARS,
  type TransportEvent,
} from '../services/cli-transport/transport';
import {
  createRateLimitBreaker,
  createTaskService,
  rateLimitBreakerOptionsFromEnv,
  type RateLimitBreakerOptions,
} from '../services/task-service';
import { CHANNEL_HEARTBEAT_BASE_INTERVAL_MS } from '../services/channel-heartbeat';

import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 真机形状（2026-12-06 23:53 事故原文）
// ============================================================================

/** mcode 路的真实配额耗尽 stderr 行（一字不改）。 */
const MCODE_QUOTA_STDERR =
  'mcode exec failed: The run failed: 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056). Retry after the connection recovers.';

/** claude-code 路同一事故文案（已由 adapters/claude.ts 归一成 quota_exhausted）。 */
const CLAUDE_QUOTA_TEXT = 'API Error: Request rejected (429) · 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)';

/** mcode 缺登录态（MCODE5 实测）。 */
const MCODE_LOGIN_STDERR =
  "mcode exec failed: Sign in to MiniMax to use Agent features. Run 'mcode login', then retry.";

// ============================================================================
// 1. adapter：mcode 的 stderr 配额判定
// ============================================================================

describe('minimax adapter：stderr 里的配额耗尽（task_260）', () => {
  const parse = (line: string): readonly TransportEvent[] =>
    createMinimaxAdapter().parseStderrLine?.(line) ?? [];

  test('真实 2056 行 → 恰好一条 error{rate_limited, quota_exhausted}（原文入 message）', () => {
    const events = parse(MCODE_QUOTA_STDERR);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: 'error',
      message: MCODE_QUOTA_STDERR,
      code: 'rate_limited',
      rateLimitKind: 'quota_exhausted',
      // @since task_268：上游原文进 evidence（厂商码 2056 就在里面 ——
      //   归一化文案分不出「配额耗尽」与「普通限流」，原文能分）。
      evidence: MCODE_QUOTA_STDERR,
    });
  });

  test('@since task_268：2056 事件带 evidence（含厂商码），分类仍是 quota_exhausted', () => {
    const events = parse(MCODE_QUOTA_STDERR);
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event.type).toBe('error');
    expect(event.type === 'error' ? event.rateLimitKind : undefined).toBe('quota_exhausted');
    // 上游原文（含厂商码 2056）留得住 ⇒ 事后分得出配额耗尽。
    const evidence = event.type === 'error' ? event.evidence : undefined;
    expect(evidence).toBeDefined();
    expect(evidence).toContain('2056');
    expect(evidence).toContain('用量上限');
    // 有界：证据长度封顶（不许一条 stderr 撑爆失败原因）。
    expect((evidence ?? '').length).toBeLessThanOrEqual(RATE_LIMIT_EVIDENCE_MAX_CHARS);
  });

  test('mcode login 行 → cli_error（认证阻塞，不是配额）', () => {
    const events = parse(MCODE_LOGIN_STDERR);
    expect(events).toEqual([{ type: 'error', message: MCODE_LOGIN_STDERR, code: 'cli_error' }]);
  });

  test('普通日志噪声 → []（不产任何事件）', () => {
    expect(parse('npm warn deprecated foo@1.0.0')).toEqual([]);
    expect(parse('')).toEqual([]);
    expect(parse('   ')).toEqual([]);
  });

  test('裸 (429) 没有配额文案 → []（宁窄勿宽：普通限流不等于配额耗尽）', () => {
    expect(parse('mcode exec failed: The run failed: rate limited (429).')).toEqual([]);
    expect(parse('mcode exec failed: The run failed: too many requests (429).')).toEqual([]);
  });

  test('泛化失败（退出码 1 之类，无配额语义）→ []', () => {
    expect(parse('mcode exec failed: The run failed: something went wrong (1000).')).toEqual([]);
    expect(parse('mcode exec failed: The run failed: command exited with code 1.')).toEqual([]);
  });

  test('claude-code 路同一事故文案在 mcode 路也认得（同一份配额口径）', () => {
    const events = parse(CLAUDE_QUOTA_TEXT);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
  });
});

// ============================================================================
// 2. runtime：stderr 里的限流只在失败语境被采纳
// ============================================================================

describe('runtime：stderr 里的限流只在非 0 退出的失败语境被采纳（task_260）', () => {
  test('非 0 退出 + 2056 stderr 行 → 以一条 rate_limited/quota_exhausted 收尾（没有 nonzero_exit / done）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStderr(MCODE_QUOTA_STDERR);
    fake.close(1);

    const events = await pumping;

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      rateLimitKind: 'quota_exhausted',
      message: MCODE_QUOTA_STDERR,
    });
    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(events.some((event) => event.type === 'error' && event.code === 'nonzero_exit')).toBe(false);
  });

  test('非 0 退出 + 无关 stderr → 仍是 nonzero_exit（既有行为不变）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStderr('mcode exec failed: The run failed: something went wrong.');
    fake.close(1);

    const events = await pumping;

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'nonzero_exit' });
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  test('退出码 0 + stderr 带 2056 行 → 以 done 收尾（成功就是成功，不许翻成限流）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createMinimaxAdapter(), { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStderr(MCODE_QUOTA_STDERR);
    fake.close(0);

    const events = await pumping;

    expect(events.some((event) => event.type === 'done')).toBe(true);
    expect(events.some((event) => event.type === 'error')).toBe(false);
  });
});

// ============================================================================
// 3. 熔断器：配额分组（共用一条通道）
// ============================================================================

describe('限流熔断器：配额分组共用一条通道（task_260）', () => {
  const setup = (options: Partial<RateLimitBreakerOptions> = {}): {
    breaker: ReturnType<typeof createRateLimitBreaker>;
    advance: (ms: number) => void;
    clock: () => number;
  } => {
    let at = 1_000_000;
    const clock = (): number => at;
    const breaker = createRateLimitBreaker({
      now: clock,
      baseCooldownMs: 1_000,
      maxCooldownMs: 8_000,
      maxBackoffMultiplier: 4,
      ...options,
    });
    return { breaker, advance: (ms) => { at += ms; }, clock };
  };

  test('minimax 的配额结算 → claude-code 被拒（长窗口 45min + quota_exhausted 语义）', () => {
    const { breaker, clock } = setup({ quotaGroups: [['claude-code', 'minimax']] });

    const first = breaker.admit('minimax');
    expect(first.allowed).toBe(true);
    breaker.settle('minimax', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });

    // 同组 ⇒ 落**同一条**通道（状态共享）。
    expect(breaker.stateOf('claude-code').status).toBe('open');
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(
      clock() + RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS
    );
    expect(breaker.stateOf('claude-code').quotaFailures).toBe(1);
    expect(breaker.stateOf('minimax').status).toBe('open');

    // claude-code 被拒，且带配额语义（不是普通 429 的分钟级短退避）。
    // 观察态+心跳引擎（mission_1797763093641_60）的重试口径：被拒时
    // `retryAfterMs = min(冷却剩余, 下次心跳相位)` —— 「两件能带来新证据的事，谁先到先重试」。
    // 配额长窗口的冷却点本身不受影响（上面 217-219 行钉的 cooldownUntil 仍是 45min），
    // 但结算（task-service.ts 配额分支 → ensureHeartbeatScheduled）已把首针探期排在
    // `at + 15min`（CHANNEL_HEARTBEAT_BASE_INTERVAL_MS）——比 45min 冷却早，
    // 所以重试提示取较早的心跳相位，而不是完整冷却窗。
    const blocked = breaker.admit('claude-code');
    expect(blocked.allowed).toBe(false);
    expect(blocked.rateLimitKind).toBe('quota_exhausted');
    expect(blocked.retryAfterMs).toBe(CHANNEL_HEARTBEAT_BASE_INTERVAL_MS);
    expect(blocked.message).toContain('claude-code / minimax'); // 分组标签
  });

  test('不在组里的 kind 不受影响（kimi 仍放行）', () => {
    const { breaker } = setup({ quotaGroups: [['claude-code', 'minimax']] });
    const first = breaker.admit('minimax');
    breaker.settle('minimax', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });

    expect(breaker.admit('kimi').allowed).toBe(true);
    expect(breaker.stateOf('kimi').status).toBe('closed');
  });

  test('冷却到期：整组严格单路试通（minimax 放行、claude-code 被拒）', () => {
    const { breaker, advance } = setup({ quotaGroups: [['claude-code', 'minimax']] });
    const first = breaker.admit('minimax');
    breaker.settle('minimax', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });

    advance(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS + 1);

    const probe = breaker.admit('minimax');
    expect(probe.allowed).toBe(true);
    expect(breaker.stateOf('claude-code').status).toBe('half_open');

    // 整组只有一个试通名额 —— 另一条路必须被拒（不许两条进程并发撞同一份额度）。
    const concurrent = breaker.admit('claude-code');
    expect(concurrent.allowed).toBe(false);
    expect(concurrent.message).toContain('claude-code / minimax');
  });

  test('一路 done → 整组恢复并清零退避', () => {
    const { breaker, advance } = setup({ quotaGroups: [['claude-code', 'minimax']] });
    const first = breaker.admit('minimax');
    breaker.settle('minimax', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });

    advance(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS + 1);
    const probe = breaker.admit('minimax');
    breaker.settle('minimax', probe.generation, 'done');

    expect(breaker.stateOf('minimax').status).toBe('closed');
    expect(breaker.stateOf('claude-code').status).toBe('closed');
    expect(breaker.stateOf('claude-code').quotaFailures).toBe(0);
    expect(breaker.admit('claude-code').allowed).toBe(true);
  });

  test('不传 quotaGroups：minimax 的配额结算**不影响** claude-code（既有独立语义）', () => {
    const { breaker } = setup();
    const first = breaker.admit('minimax');
    breaker.settle('minimax', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });

    expect(breaker.admit('minimax').allowed).toBe(false);
    expect(breaker.admit('claude-code').allowed).toBe(true);
    expect(breaker.stateOf('claude-code').status).toBe('closed');
  });

  /**
   * @since task_268：换代前的旧任务收到的**配额** 429 —— half-open 期照样重新开长窗口。
   *
   * why 单独立一条：配额分类走的是**长窗口**（45min 起步）那条路，
   *   「不受换代保护丢弃」对它同样成立 —— 额度真的没了就该继续封着，
   *   而不是让一条旧任务的结算把窗口缩回去。
   */
  test('half-open 期：旧 generation 的配额 429 同样重新开长窗口（生效=是）', () => {
    const { breaker, advance, clock } = setup();

    // ① A（换代前 admitted，gen 0）；② B 的配额耗尽开闸并换代（gen → 1）。
    const a = breaker.admit('minimax');
    const b = breaker.admit('minimax');
    breaker.settle('minimax', b.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });
    expect(breaker.stateOf('minimax').quotaFailures).toBe(1);

    // ③ 窗口到期 → half-open 试通。
    advance(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS + 1);
    const probe = breaker.admit('minimax');
    expect(probe.allowed).toBe(true);
    expect(breaker.stateOf('minimax').status).toBe('half_open');

    // ④ A（旧世代）此刻又撞了配额耗尽 ⇒ 不被丢弃：重新开长窗口（窗口按倍数增长）。
    const result = breaker.settle('minimax', a.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });
    const state = breaker.stateOf('minimax');
    expect(result).toEqual({ applied: true });
    expect(state.status).toBe('open');
    expect(state.quotaFailures).toBe(2);
    expect(state.generation).toBe(2);
    expect(state.cooldownUntil).toBe(clock() + 2 * RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS);
  });
});

// ============================================================================
// 4. 构造期校验（配错即抛，不静默忽略）
// ============================================================================

describe('限流熔断器：配额分组的构造期校验（task_260）', () => {
  test('同一个 kind 出现在两个分组 → 抛 Error', () => {
    expect(() =>
      createRateLimitBreaker({
        quotaGroups: [
          ['claude-code', 'minimax'],
          ['claude-code', 'kimi'],
        ],
      })
    ).toThrow(/多个分组/);
  });

  test('分组去重后成员少于 2 个 → 抛 Error', () => {
    expect(() => createRateLimitBreaker({ quotaGroups: [['claude-code']] })).toThrow(/至少要有两个成员/);
    expect(() =>
      createRateLimitBreaker({ quotaGroups: [['claude-code', 'claude-code']] })
    ).toThrow(/至少要有两个成员/);
  });

  test('成员不是合法 kind → 抛 Error（消息里列出可用 kind）', () => {
    // 越界的 kind 只能是「外部配置写错」才会出现 —— 用类型断言把它塞进去（运行时才拦得住）。
    const badGroup = ['claude-code', 'not-a-kind'] as unknown as AgentKind[];
    expect(() => createRateLimitBreaker({ quotaGroups: [badGroup] })).toThrow(/未知 kind/);
    try {
      createRateLimitBreaker({ quotaGroups: [badGroup] });
    } catch (error) {
      expect((error as Error).message).toContain('minimax');
    }
  });
});

// ============================================================================
// 5. 配置入口：parseRateLimitQuotaGroups / rateLimitBreakerOptionsFromEnv
// ============================================================================

describe('限流配额分组的配置解析（task_260）', () => {
  const kinds: readonly AgentKind[] = ['claude-code', 'codex', 'opencode', 'kimi', 'openclaw', 'dsh', 'minimax'];

  test('单个分组：claude-code+minimax', () => {
    expect(parseRateLimitQuotaGroups('claude-code+minimax', kinds)).toEqual([
      ['claude-code', 'minimax'],
    ]);
  });

  test('多个分组 + 空白容忍：空格、逗号前后空白都不影响', () => {
    expect(parseRateLimitQuotaGroups('  claude-code + minimax , kimi+dsh ', kinds)).toEqual([
      ['claude-code', 'minimax'],
      ['kimi', 'dsh'],
    ]);
  });

  test('未设置 / 空串 / 全空白 → []（缺省不分组 = 行为不变）', () => {
    expect(parseRateLimitQuotaGroups(undefined, kinds)).toEqual([]);
    expect(parseRateLimitQuotaGroups('', kinds)).toEqual([]);
    expect(parseRateLimitQuotaGroups('   ', kinds)).toEqual([]);
  });

  test('非法输入一律抛 Error（未知 kind / 单成员组 / 成员重复）', () => {
    expect(() => parseRateLimitQuotaGroups('claude-code+not-a-kind', kinds)).toThrow(/未知 kind/);
    expect(() => parseRateLimitQuotaGroups('claude-code', kinds)).toThrow(/至少要有两个成员/);
    expect(() => parseRateLimitQuotaGroups('claude-code+claude-code', kinds)).toThrow(/成员重复/);
  });

  test('rateLimitBreakerOptionsFromEnv：只读 STRATIX_RATE_LIMIT_QUOTA_GROUPS', () => {
    expect(rateLimitBreakerOptionsFromEnv(undefined).quotaGroups).toEqual([]);
    expect(rateLimitBreakerOptionsFromEnv({}).quotaGroups).toEqual([]);
    expect(
      rateLimitBreakerOptionsFromEnv({ STRATIX_RATE_LIMIT_QUOTA_GROUPS: 'claude-code+minimax' })
        .quotaGroups
    ).toEqual([['claude-code', 'minimax']]);
    expect(() =>
      rateLimitBreakerOptionsFromEnv({ STRATIX_RATE_LIMIT_QUOTA_GROUPS: 'claude-code+nope' })
    ).toThrow(/未知 kind/);
  });

  test('createTaskService 走环境变量时打一行分组日志（共用熔断）', () => {
    const previous = process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS;
    process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS = 'claude-code+minimax';
    try {
      const lines: string[] = [];
      const store = createStore();
      const manager = createTaskManager({ store, now: () => 1234, createId: (prefix) => `${prefix}_x` });
      createTaskService({
        getState: () => store.getState(),
        createTransport: () => ({
          spawn: async function* (): AsyncGenerator<TransportEvent> {
            yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
          },
        }),
        taskManager: manager,
        logger: (line) => lines.push(line),
      });
      expect(lines).toContain('[task-service] 限流配额分组：claude-code+minimax（共用熔断）');
    } finally {
      if (previous === undefined) delete process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS;
      else process.env.STRATIX_RATE_LIMIT_QUOTA_GROUPS = previous;
    }
  });
});

// ============================================================================
// 小工具
// ============================================================================

/** 轮询直到条件成立（超时抛错）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待条件超时');
}
