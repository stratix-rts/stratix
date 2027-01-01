/**
 * 单测：CLI 上游限流（429）熔断与 half-open 恢复（task_246）+ 配额耗尽长窗口（task_248）。
 *
 * 覆盖四块（对应事故链）：
 *   1. **分类** —— claude adapter 把三种真机 429 形状统一认成 error{code:'rate_limited'}；
 *      普通正文里的「429 suites」（测试计数）**不得**误判；
 *   2. **runtime** —— 收到结构化 429 **立刻 killTree**（不让 CLI 跑完剩余重试），
 *      终局只有一个失败语义（不补 done / 不补 error，非 0 退出不改写分类）；
 *   3. **熔断** —— task-service 的按 kind 共享闸：冷却期内同 kind 的新任务
 *      **不创建 CLI 进程**就快速失败；冷却后 half-open 只放一路；done 后恢复；
 *      再次 429 退避有界增长（可控时钟，**不真睡**）；
 *   4. **配额耗尽（task_248）** —— 分类（quota_exhausted vs transient）、恢复时间优先级
 *      （resetAt > retryAfterMs > 配置 > 默认 45min，有 24h 上限）、以及**transport → 熔断器**
 *      的真实字段传递（窗口内零 spawn、到期只放一路、done 恢复、再次耗尽有界）。
 */

import { taskFailureCode } from '@stratix-rts/task-engine';
import { resetBus } from '../../core/bus';
import { unknownCompetence, type CapabilityRecord } from '../../core/capability/types';
import { defaultPolicy } from '../../core/dispatch-policy/defaults';
import {
  createSessionManager,
  SESSION_RATE_LIMIT_EVIDENCE_STEP_LABEL,
  type SessionEvent,
} from '../../core/session';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
} from '../../core/types';
import { createClaudeAdapter, createCliTransport } from '../services/cli-transport';
import {
  RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS,
  RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS,
  resolveQuotaRecovery,
} from '../services/cli-transport/rate-limit-breaker';
import type { SpawnOptions, TransportErrorCode, TransportEvent } from '../services/cli-transport/transport';
import { RATE_LIMIT_EVIDENCE_MAX_CHARS } from '../services/cli-transport/transport';
import {
  createRateLimitBreaker,
  createTaskService,
  RATE_LIMIT_HEARTBEAT_MAX_OUTPUT_EVENTS,
  RATE_LIMIT_HEARTBEAT_PROMPT,
  RATE_LIMIT_HEARTBEAT_TIMEOUT_MS,
  type RateLimitBreakerOptions,
  type TaskPersistRecord,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';
import { RATE_LIMIT_PROBE_DEFAULT_TIMEOUT_MS } from '../services/cli-transport/rate-limit-probe';

import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 真机形状（2026-12-06 事故的原始事件）
// ============================================================================

/** 形状①：system/api_error 信封（error.status=429 + formatted + message）。 */
const SYSTEM_API_ERROR = JSON.stringify({
  type: 'system',
  subtype: 'api_error',
  error: {
    status: 429,
    formatted: '429 已达到 Token Plan 用量上限',
    message: '429 ... rate_limit_error ...',
  },
});

/** 形状②：终局 assistant（error=rate_limit + 正文「API Error: Request rejected (429)」）。 */
const ASSISTANT_RATE_LIMIT = JSON.stringify({
  type: 'assistant',
  error: 'rate_limit',
  message: { content: [{ type: 'text', text: 'API Error: Request rejected (429)' }] },
});

/** 形状③：result 带 api_error_status=429。 */
const RESULT_API_ERROR = JSON.stringify({
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  api_error_status: 429,
  result: 'API Error: Request rejected (429)',
});

/**
 * 重试通知夹具里的会话 id（@since task_278）—— init 行、重试通知、result 行用的是同一段会话。
 * 值是**显式占位**：真机是 uuid，派单原文里省略成 "…"，这里不编一个像真的。
 */
const API_RETRY_SESSION_ID = 'sess-api-retry-placeholder';

/**
 * 形状④（@since task_278）：**重试通知** `system/api_retry` —— 2026-12-07 07:50–07:55 真机原文。
 *
 * why 单独一个夹具：它长得像限流（`error_status:429` + `error:"rate_limit"`），其实是 CLI 的
 *   **重试通知** —— 约 0.6 秒后它自己重试、最多 10 次，多数时候下一次就成功。
 *   旧 adapter 把它判成 `rate_limited` ⇒ runtime 当场杀树（本可自愈的任务被判死 + 熔断误开闸）。
 * 字段名与顺序**逐字**照抄真机原文；只有 `session_id` 的值换成上面的占位。
 */
const CLAUDE_API_RETRY_429 =
  '{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"retry_delay_ms":620,"error_status":429,"error":"rate_limit","session_id":"sess-api-retry-placeholder"}';

/** 重试成功前的会话建立行（真机顺序：init 在最前，重试通知在它之后）。 */
const SYSTEM_INIT_FOR_RETRY = JSON.stringify({
  type: 'system',
  subtype: 'init',
  session_id: API_RETRY_SESSION_ID,
});

/** 重试成功后的正常收尾①：一条正文。 */
const ASSISTANT_AFTER_RETRY = JSON.stringify({
  type: 'assistant',
  message: { content: [{ type: 'text', text: '重试后成功' }] },
});

/** 重试成功后的正常收尾②：成功 result（它的文本不重复上送，见 claude.ts 的 parseResult）。 */
const RESULT_AFTER_RETRY = JSON.stringify({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '重试后成功',
  session_id: API_RETRY_SESSION_ID,
});

/**
 * 重试通知的**终局对照**（@since task_278）：普通限流（transient）的终局 `system/api_error`。
 * 与重试通知同为 429，区别只在「这一条是 CLI 放弃后的终局」—— 它才该开闸。
 */
const SYSTEM_API_ERROR_TRANSIENT =
  '{"type":"system","subtype":"api_error","error":{"status":429,"message":"Too Many Requests"}}';

/** 结构化限流事件（公共词汇表）。 */
const RATE_LIMIT_EVENT: TransportEvent = {
  type: 'error',
  message: '429 已达到 Token Plan 用量上限',
  code: 'rate_limited',
};

// ============================================================================
// 1. 分类：claude adapter
// ============================================================================

describe('claude adapter：429 / rate_limit 统一分类（task_246）', () => {
  const parse = (line: string): readonly TransportEvent[] =>
    createClaudeAdapter().parseLine(line);

  test('形状① system/api_error（error.status=429）→ error{rate_limited}', () => {
    const events = parse(SYSTEM_API_ERROR);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      message: '429 已达到 Token Plan 用量上限',
    });
  });

  test('形状② 终局 assistant（error=rate_limit + 429 正文）→ error{rate_limited}', () => {
    const events = parse(ASSISTANT_RATE_LIMIT);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      message: 'API Error: Request rejected (429)',
    });
  });

  test('形状③ result（api_error_status=429）→ error{rate_limited}（不是 cli_error）', () => {
    const events = parse(RESULT_API_ERROR);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'rate_limited' });
  });

  test('普通正文里的「429 suites」（测试计数）不得误判', () => {
    const events = parse(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: '全部跑完：429 suites passed' }] },
      })
    );
    // 照旧是一条正常 message —— 不得产 error（否则会白白熔断整条通道）。
    expect(events).toEqual([{ type: 'message', text: '全部跑完：429 suites passed' }]);
  });

  test('普通 result 错误仍是 cli_error（既有语义零变更）', () => {
    const events = parse(
      JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom' })
    );
    expect(events).toEqual([{ type: 'error', message: 'boom', code: 'cli_error' }]);
  });

  test('上游给了 retry_after（秒）→ 换算成 retryAfterMs 带上', () => {
    const events = parse(
      JSON.stringify({
        type: 'system',
        subtype: 'api_error',
        error: { status: 429, formatted: '429 已达到 Token Plan 用量上限', retry_after: 30 },
      })
    );
    expect(events[0]).toMatchObject({ code: 'rate_limited', retryAfterMs: 30_000 });
  });

  test('system/init 仍只上送 session（既有语义零变更）', () => {
    const events = parse(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sess-abc' })
    );
    expect(events).toEqual([{ type: 'session', sessionId: 'sess-abc' }]);
  });

  test('assistant 正文里的终局文案（无 error 字段）也算限流（CLI 变体兜底）', () => {
    const events = parse(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'API Error: Request rejected (429)' }] },
      })
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'rate_limited' });
  });

  test('agent 在正文里「汇报」撞过 429 —— 不得当成限流（否则正常任务被打成失败）', () => {
    const text = '刚才撞了 429 Too Many Requests，已重试成功';
    const events = parse(
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
    );
    expect(events).toEqual([{ type: 'message', text }]);
  });

  test('成功的 result 只因正文提到 429 —— 不得翻成限流', () => {
    const events = parse(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: '已修复 429 suites 的解析逻辑',
      })
    );
    expect(events).toEqual([]);
  });
});

// ============================================================================
// 2. runtime：首个结构化 429 即 killTree
// ============================================================================

describe('runtime：结构化 429 → 立刻杀树（task_246）', () => {
  test('首个 429 即 killTree：不跑完 CLI 的剩余重试', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(SYSTEM_API_ERROR);

    const events = await pumping;

    expect(fake.kills).toEqual(['SIGTERM']);
    // 终态只有一个失败语义：既不补 done，也不补第二条 error。
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'rate_limited' });
  });

  test('429 之后的输出与非 0 退出不改写分类（不补 done / 不补 error）', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(SYSTEM_API_ERROR);
    // CLI 后续还在吐内容（内部重试的余波）：不得再上送任何事件。
    fake.pushStdout(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '余波' }] } }));
    fake.close(143);

    const events = await pumping;

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'rate_limited' });
    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(events.some((event) => event.type === 'error' && event.code === 'nonzero_exit')).toBe(false);
  });
});

// ============================================================================
// 3. 熔断器：状态机（可控时钟，不真睡）
// ============================================================================

describe('限流熔断器：状态机（task_246）', () => {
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

  test('closed → 首次 429 开闸并记有界冷却', () => {
    const { breaker, clock } = setup();
    const admission = breaker.admit('claude-code');
    expect(admission.allowed).toBe(true);

    breaker.settle('claude-code', admission.generation, 'rate_limited');

    const state = breaker.stateOf('claude-code');
    expect(state.status).toBe('open');
    expect(state.failures).toBe(1);
    expect(state.cooldownUntil).toBe(clock() + 1_000);
  });

  test('冷却期内：准入被拒（带剩余冷却），不误放行', () => {
    const { breaker, advance } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited');
    advance(500);

    const second = breaker.admit('claude-code');
    expect(second.allowed).toBe(false);
    expect(second.retryAfterMs).toBe(500);
    expect(second.message).toContain('等待心跳确认');
  });

  test('冷却后 half-open：只放一路，同 kind 的并发另一路被拒', () => {
    const { breaker, advance } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited');
    advance(1_500);

    const probe = breaker.admit('claude-code');
    expect(probe.allowed).toBe(true);
    expect(breaker.stateOf('claude-code').status).toBe('half_open');

    const concurrent = breaker.admit('claude-code');
    expect(concurrent.allowed).toBe(false);
  });

  test('half-open 未结算前严格单路：越过冷却上限也不放第二路', () => {
    const { breaker, advance, clock } = setup(); // base 1_000ms，max 8_000ms
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited');
    advance(1_500);

    const probe = breaker.admit('claude-code');
    expect(probe.allowed).toBe(true);
    expect(breaker.stateOf('claude-code').status).toBe('half_open');

    // 时钟越过冷却上限（> maxCooldownMs）：原试通**尚未结算** ⇒ 仍不许第二路试通
    //   （旧实现的 stale 兜底会让第二个真实任务与仍在运行的试通并发）。
    advance(9_000);
    const concurrent = breaker.admit('claude-code');
    expect(concurrent.allowed).toBe(false);
    expect(breaker.stateOf('claude-code').status).toBe('half_open');

    // 原试通 failed（CLI 崩了）⇒ 结算后通道退回 open（重新冷却），随后走 open → half-open。
    breaker.settle('claude-code', probe.generation, 'failed');
    expect(breaker.stateOf('claude-code').status).toBe('open');
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 1_000);
    expect(breaker.admit('claude-code').allowed).toBe(false); // 冷却期内仍拒

    advance(1_500);
    expect(breaker.admit('claude-code').allowed).toBe(true); // 冷却到期 → 又一轮单路试通
    expect(breaker.stateOf('claude-code').status).toBe('half_open');
  });

  test('closed 通道：并发准入不变（都放行）', () => {
    const { breaker } = setup();
    expect(breaker.admit('claude-code').allowed).toBe(true);
    expect(breaker.admit('claude-code').allowed).toBe(true);
    expect(breaker.stateOf('claude-code').status).toBe('closed');
  });

  test('half-open 试通 done → 关闭并清零退避', () => {
    const { breaker, advance } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited');
    advance(1_500);

    const probe = breaker.admit('claude-code');
    breaker.settle('claude-code', probe.generation, 'done');

    const state = breaker.stateOf('claude-code');
    expect(state.status).toBe('closed');
    expect(state.failures).toBe(0);
    expect(breaker.admit('claude-code').allowed).toBe(true);
  });

  test('再次 429：退避有界增长（1 档 → 2 档 → 封顶）', () => {
    const { breaker, advance, clock } = setup();
    // 第一轮：closed → 429（1 档 = 1000ms）
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited');
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 1_000);

    // 冷却到期 → half-open 试通 → 又 429（2 档 = 4000ms）
    advance(1_500);
    const probe = breaker.admit('claude-code');
    breaker.settle('claude-code', probe.generation, 'rate_limited');
    expect(breaker.stateOf('claude-code').failures).toBe(2);
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 4_000);

    // 再来一轮：3 档 = 16000ms → 被上限 8000ms 封顶（有界）。
    advance(4_500);
    const probe2 = breaker.admit('claude-code');
    breaker.settle('claude-code', probe2.generation, 'rate_limited');
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 8_000);
  });

  test('上游给了 retryAfterMs：直接采纳它，且受上限封顶', () => {
    const { breaker, clock } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', 3_000);
    // 采纳上游的 3s（本地退避 1s 之上），但不超过上限 8s。
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 3_000);

    const first2 = breaker.admit('claude-code');
    breaker.settle('claude-code', first2.generation, 'rate_limited', 999_999);
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 8_000);
  });

  test('上游给的 retryAfterMs 比本地退避短：直接采纳（不许擅自拉长）', () => {
    const { breaker, clock } = setup(); // baseCooldownMs = 1_000，maxCooldownMs = 8_000
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', 250);
    // 上游说 250ms 就等 250ms（本地退避 1s 不许把它拉长 —— 拉长只会多撞配额）。
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 250);
  });

  test('换代保护：旧任务的成功不得覆盖更新的 429 状态', () => {
    const { breaker, advance } = setup();
    const stale = breaker.admit('claude-code'); // 更早那批任务（gen 0）
    const fresh = breaker.admit('claude-code'); // 同一批（gen 0）
    breaker.settle('claude-code', fresh.generation, 'rate_limited'); // 开了闸（gen → 1）

    // 旧任务随后成功：不得把熔断关掉。
    breaker.settle('claude-code', stale.generation, 'done');
    expect(breaker.stateOf('claude-code').status).toBe('open');

    advance(1_500);
    expect(breaker.admit('claude-code').allowed).toBe(true); // 仍走 half-open 试通路径
  });

  test('不同 kind 各自独立（甲的限流不牵连乙）', () => {
    const { breaker } = setup();
    const a = breaker.admit('claude-code');
    breaker.settle('claude-code', a.generation, 'rate_limited');
    expect(breaker.admit('claude-code').allowed).toBe(false);
    expect(breaker.admit('codex').allowed).toBe(true);
  });
});

// ============================================================================
// 4. task-service 接线：冷却期不创建 CLI 进程
// ============================================================================

interface SpawnRecord {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
}

type Script = () => AsyncIterable<TransportEvent>;

interface Harness {
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly service: ReturnType<typeof createTaskService>;
  readonly store: CoreStore;
  /** 真实 transport 的 spawn 次数（熔断快速失败**不**计入 —— 那是关键断言点）。 */
  readonly calls: SpawnRecord[];
  /**
   * 注入 transport 实际产出的原始事件（@since task_260 新增的**增量**采集口）。
   *
   * why 需要：任务失败原因（`output`）只有人话，**不带**限流分类；
   *   真实 transport 带回的 quota_exhausted 语义要看事件本身。
   *   纯增量：既有用例不读它，行为逐字不变。
   */
  readonly events: TransportEvent[];
  /** task-service 实际消费的终态错误码（含熔断 fastFail，区别于上面的原始探针事件）。 */
  readonly transportErrors: { kind: AgentKind; code: TransportErrorCode }[];
  readonly settled: TaskPersistRecord[];
  /**
   * 会话事件信封（@since task_268）—— session.log 的留证要能被断言。
   *
   * why 需要：上游原始限流证据落在会话里（failed 事件的 reason + 一条结构化 step），
   *   不接会话域就断言不到。
   */
  readonly sessionEvents: SessionEvent[];
  assign(prompt: string, characterId?: string): CharacterTask;
  statusOf(taskId: string): { status: string; output: string } | null;
  readonly stop: () => void;
}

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

/** 同 kind 的第二个角色（测「同 kind 并发」—— 每角色并发 1，不同角色才可能并发）。 */
const sibling: CharacterView = { ...character, id: 'ch-2', name: '贝塔' };

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

const QWEN_MODEL = 'newapi/qwen4-35b-a3b';
const GLM_MODEL = 'newapi/glm-5.4';

const openclawCharacter = (id: string, model: string): CharacterView => ({
  ...character,
  id,
  name: id,
  agentKind: 'openclaw',
  model,
});

const detectedOpenclaw: DetectedAgent = {
  kind: 'openclaw',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '1.0.0',
  path: '/usr/local/bin/openclaw',
};

describe('openclaw 显式模型：健康、准入与心跳按模型分域', () => {
  const setup = () => {
    let at = 1_000_000;
    const breaker = createRateLimitBreaker({
      now: () => at,
      baseCooldownMs: 1_000,
      heartbeatBaseIntervalMs: 500,
      heartbeatMinIntervalMs: 0,
      quotaGroups: [['claude-code', 'minimax']],
    });
    return { breaker, advance: (ms: number) => { at += ms; } };
  };

  test('GLM 失败不连坐 qwen；qwen 成功也不给 GLM 或默认通道回岗', () => {
    const { breaker } = setup();
    const glm = breaker.admit('openclaw', GLM_MODEL);
    const fallback = breaker.admit('openclaw');
    breaker.settle('openclaw', glm.generation, 'rate_limited', undefined, undefined, GLM_MODEL);
    breaker.settle('openclaw', fallback.generation, 'rate_limited');

    const qwen = breaker.admit('openclaw', QWEN_MODEL);
    expect(qwen.allowed).toBe(true);
    breaker.settle('openclaw', qwen.generation, 'done', undefined, undefined, QWEN_MODEL);

    expect(breaker.stateOf('openclaw', QWEN_MODEL).observation).toBe('healthy');
    expect(breaker.stateOf('openclaw', GLM_MODEL)).toMatchObject({
      status: 'open',
      observation: 'degraded',
      failures: 1,
    });
    expect(breaker.stateOf('openclaw')).toMatchObject({ status: 'open', failures: 1 });
    expect(breaker.admit('openclaw', GLM_MODEL).allowed).toBe(false);
    expect(breaker.admit('openclaw').allowed).toBe(false);
  });

  test('qwen 心跳租约归属 qwen；它的成功不清 GLM 失败计数或冷却点', () => {
    const { breaker, advance } = setup();
    const glm = breaker.admit('openclaw', GLM_MODEL);
    const qwen = breaker.admit('openclaw', QWEN_MODEL);
    breaker.settle('openclaw', glm.generation, 'rate_limited', undefined, undefined, GLM_MODEL);
    breaker.settle('openclaw', qwen.generation, 'rate_limited', undefined, undefined, QWEN_MODEL);
    const glmCooldown = breaker.stateOf('openclaw', GLM_MODEL).cooldownUntil;
    advance(501);

    const glmLease = breaker.claimHeartbeat();
    expect(glmLease?.model).toBe(GLM_MODEL);
    breaker.settleHeartbeat(glmLease!, 'failed');
    const qwenLease = breaker.claimHeartbeat();
    expect(qwenLease?.model).toBe(QWEN_MODEL);
    breaker.settleHeartbeat(qwenLease!, 'done');

    expect(breaker.stateOf('openclaw', QWEN_MODEL)).toMatchObject({
      status: 'closed',
      observation: 'healthy',
      failures: 0,
    });
    expect(breaker.stateOf('openclaw', GLM_MODEL)).toMatchObject({
      status: 'open',
      observation: 'degraded',
      cooldownUntil: glmCooldown,
      failures: 1,
      heartbeatFailures: 1,
    });
    expect(breaker.admit('openclaw', GLM_MODEL).allowed).toBe(false);
  });

  test('无显式模型与其它 AgentKind 保持旧键；claude-code+minimax 配额组不拆', () => {
    const { breaker } = setup();
    const explicit = breaker.admit('openclaw', GLM_MODEL);
    breaker.settle('openclaw', explicit.generation, 'rate_limited', undefined, undefined, GLM_MODEL);
    expect(breaker.admit('openclaw').allowed).toBe(true);

    const claude = breaker.admit('claude-code', GLM_MODEL);
    breaker.settle('claude-code', claude.generation, 'rate_limited', undefined, undefined, GLM_MODEL);
    expect(breaker.stateOf('claude-code', QWEN_MODEL).status).toBe('open');
    expect(breaker.stateOf('minimax').status).toBe('open');
    expect(breaker.admit('minimax', QWEN_MODEL).allowed).toBe(false);
  });
});

/** minimax 角色（@since task_260：测「配额分组」—— minimax 与 claude-code 共用一条熔断通道）。 */
const minimaxCharacter: CharacterView = {
  ...character,
  id: 'ch-m',
  name: '姆敏',
  agentKind: 'minimax',
};

/** minimax 的探测记录（出队守门要认它是「已安装的 agent」）。 */
const detectedMinimax: DetectedAgent = {
  kind: 'minimax',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '0.8.3',
  path: '/usr/local/bin/mcode',
};

function makeHarness(
  scripts: Script[],
  now: () => number,
  breakerOptions: Partial<RateLimitBreakerOptions> = {},
  /**
   * 附加夹具（@since task_268）—— 观测日志口与会话域写入面。
   *
   * why 需要：熔断观测日志（生效 / 未生效）与 session.log 的留证都要**看得见**才能断言。
   */
  extras: {
    /** 日志口（熔断观测日志走这里）。 */
    readonly logger?: (line: string) => void;
    /** 会话域写入面（缺省 = 接一个夹具会话域，事件进 sessionEvents）。 */
    readonly withSessions?: boolean;
    readonly dispatchPolicy?: TaskServiceDeps['dispatchPolicy'];
    readonly capabilityStore?: TaskServiceDeps['capabilityStore'];
    readonly laneTable?: TaskServiceDeps['laneTable'];
  } = {},
): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character, sibling],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  let idSeq = 0;
  const manager = createTaskManager({
    store,
    now: () => 1234,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const calls: SpawnRecord[] = [];
  const events: TransportEvent[] = [];
  let index = 0;
  const factory: TaskTransportFactory = (_kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, options });
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      return captureEvents(script(), events);
    },
  });
  const settled: TaskPersistRecord[] = [];
  const transportErrors: { kind: AgentKind; code: TransportErrorCode }[] = [];
  // 会话域夹具（@since task_268）：事件信封截下来（不碰 SQLite）。
  const sessionEvents: SessionEvent[] = [];
  const sessions = createSessionManager({
    store,
    persist: {
      persistSession: () => undefined,
      persistEvent: (event) => {
        sessionEvents.push(event);
      },
    },
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: () => { /* 落库不观测 */ },
    onTaskSettled: (record) => settled.push(record),
    onTransportError: (kind, code) => transportErrors.push({ kind, code }),
    // 普通限流上限故意压到 8s：配额冷却若被它截断 ⇒ 测试立刻红。
    rateLimitBreaker: { now, baseCooldownMs: 1_000, maxCooldownMs: 8_000, ...breakerOptions },
    ...(extras.withSessions === false ? {} : { sessions }),
    ...(extras.logger ? { logger: extras.logger } : {}),
    ...(extras.dispatchPolicy ? { dispatchPolicy: extras.dispatchPolicy } : {}),
    ...(extras.capabilityStore ? { capabilityStore: extras.capabilityStore } : {}),
    ...(extras.laneTable ? { laneTable: extras.laneTable } : {}),
  });
  const stop = service.start();

  return {
    manager,
    service,
    stop,
    store,
    calls,
    events,
    transportErrors,
    settled,
    sessionEvents,
    assign: (prompt, characterId = 'ch-1') => {
      const task = manager.assignTask({ characterId, prompt });
      expect(task).not.toBeNull();
      return task as CharacterTask;
    },
    statusOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output } : null;
    },
  };
}

/** 让事件循环跑几拍（fire-and-forget 的执行环只靠微任务/宏任务推进）。 */
async function tick(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/** 一次性吐完的脚本。 */
function scripted(...events: TransportEvent[]): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  };
}

/**
 * 采集 transport 实际产出的事件（@since task_260 的增量观测口）。
 *
 * why：任务失败原因（`output`）只有人话，**不带**限流分类 ——
 *   要断言「快速失败那条 error 带 quota_exhausted 语义」必须看事件本身。
 */
async function* captureEvents(
  iterable: AsyncIterable<TransportEvent>,
  sink: TransportEvent[]
): AsyncGenerator<TransportEvent> {
  for await (const event of iterable) {
    sink.push(event);
    yield event;
  }
}

/**
 * 挂起脚本：进入即挂起，等 release 才吐终态事件（用来造「同 kind 并发」窗口）。
 *
 * @param final 收尾事件（@since task_268：默认 done；可换成 429 —— 造「在途旧任务迟到才收到 429」）。
 */
function gated(
  final: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null },
): { script: Script; entered: Promise<void>; release: () => void } {
  let resolveEntered = (): void => { /* 占位 */ };
  const entered = new Promise<void>((resolve) => { resolveEntered = resolve; });
  let resolveRelease = (): void => { /* 占位 */ };
  const released = new Promise<void>((resolve) => { resolveRelease = resolve; });
  const script: Script = async function* script(): AsyncGenerator<TransportEvent> {
    resolveEntered();
    await released;
    yield final;
  };
  return { script, entered, release: () => resolveRelease() };
}

/**
 * 真实任务的 spawn 记录（过滤心跳探针 —— @since 观察态：被拒任务会把下一次心跳
 * 提前到此刻拉起一路探针；探针是**证据采集**，不是业务进程 ⇒ 长度断言一律过滤后再数）。
 */
const realTaskCalls = (records: readonly SpawnRecord[]): SpawnRecord[] =>
  records.filter((call) => call.prompt !== RATE_LIMIT_HEARTBEAT_PROMPT);

const capabilityRecord = (model: string, pool: string): CapabilityRecord => ({
  key: `openclaw+${model}`,
  runtime: 'openclaw',
  model,
  competence: unknownCompetence(),
  evidence: {},
  modalities: {},
  labels: [],
  pool,
});

describe('openclaw 改道：熔断跟随本轮实际承接角色模型', () => {
  test('qwen 首发保持 qwen；改道 GLM 后准入与限流结算只写 GLM，qwen 既有失败不变', async () => {
    const qwen = openclawCharacter('ch-qwen-reroute', QWEN_MODEL);
    const glm = openclawCharacter('ch-glm-reroute', GLM_MODEL);
    const pingPrompt = 'ping qwen reroute';
    const harness = makeHarness(
      [
        scripted({ type: 'message', text: 'qwen warmup ok' }),
        scripted(RATE_LIMIT_EVENT),
        scripted({ type: 'error', code: 'cli_error', message: 'qwen endpoint down' }),
        scripted(RATE_LIMIT_EVENT),
      ],
      () => 5_000_000,
      { heartbeatBaseIntervalMs: 60_000 },
      {
        laneTable: [{
          lane: 'qwen-reroute',
          agentKinds: ['openclaw'],
          modelKeywords: ['qwen4-35b-a3b'],
          warmup: { idleThresholdMs: 0, pingTimeoutMs: 1_000, pingPrompt },
        }],
        dispatchPolicy: {
          get: () => ({
            policy: {
              ...defaultPolicy(),
              pools: {
                qwen: { modelFamilies: ['qwen'], concurrency: 1 },
                glm: { modelFamilies: ['glm'], concurrency: 1 },
              },
              priority: { default: ['qwen', 'glm'], byKind: {} },
            },
          }),
        },
        capabilityStore: { load: () => ({ records: [capabilityRecord(GLM_MODEL, 'glm')] }) },
      },
    );
    harness.store.setState((state) => ({
      ...state,
      characters: [qwen, glm],
      detectedAgents: [detectedOpenclaw],
    }));
    try {
      const first = harness.assign('qwen 无改道首发', qwen.id);
      await tick();
      expect(harness.statusOf(first.id)?.status).toBe('failed');
      expect(harness.calls).toHaveLength(2);
      expect(harness.calls[0]?.prompt).toBe(pingPrompt);
      expect(harness.calls[0]?.options?.model).toBe(QWEN_MODEL);
      expect(harness.calls[1]?.prompt).toContain('qwen 无改道首发');
      expect(harness.calls[1]?.options?.model).toBe(QWEN_MODEL);
      const qwenBefore = harness.service.rateLimitSnapshot().channels.find(
        (channel) => channel.model === QWEN_MODEL
      );
      expect(qwenBefore?.view).toMatchObject({ status: 'open', observation: 'degraded', failures: 1 });

      const rerouted = harness.assign('qwen 预热失败后改道 GLM', qwen.id);
      await tick();
      expect(harness.statusOf(rerouted.id)?.status).toBe('failed');
      expect(harness.calls).toHaveLength(4);
      expect(harness.calls[2]?.prompt).toBe(pingPrompt);
      expect(harness.calls[2]?.options?.model).toBe(QWEN_MODEL);
      expect(harness.calls[3]?.prompt).toContain('qwen 预热失败后改道 GLM');
      expect(harness.calls[3]?.options?.model).toBe(GLM_MODEL);

      const channels = harness.service.rateLimitSnapshot().channels;
      expect(channels.find((channel) => channel.model === GLM_MODEL)?.view).toMatchObject({
        status: 'open',
        observation: 'degraded',
        failures: 1,
      });
      expect(channels.find((channel) => channel.model === QWEN_MODEL)).toEqual(qwenBefore);
    } finally {
      harness.stop();
    }
  });
});

describe('task-service：按 kind 共享的限流熔断（task_246）', () => {
  test('首个 429 → 当前任务 failed；冷却期内同 kind 任务零业务 spawn（心跳探针除外）', async () => {
    const at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness([scripted(RATE_LIMIT_EVENT)], now);

    // ① 第一条任务：真实 transport 撞 429 → 任务 failed（证据落地 ⇒ 心跳按档排期）。
    const first = harness.assign('跑一个');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(1);
    expect(harness.statusOf(first.id)?.status).toBe('failed');
    expect(harness.statusOf(first.id)?.output).toContain('上游限流');

    // ② 冷却期内：同 kind 的第二条任务 —— 快速失败，**不新增业务 spawn**
    //    （新增的那一路 spawn 是心跳探针：被拒任务把下一次心跳提前到此刻，那是证据采集）。
    const second = harness.assign('再跑一个');
    await tick();
    expect(
      harness.calls.filter((call) => call.prompt === RATE_LIMIT_HEARTBEAT_PROMPT)
    ).toHaveLength(1); // ← 心跳探针被提前拉起
    expect(realTaskCalls(harness.calls)).toHaveLength(1); // ← 没有第二个业务 CLI 进程
    expect(harness.statusOf(second.id)?.status).toBe('failed');
    expect(harness.statusOf(second.id)?.output).toContain('等待心跳确认');
  });

  test('冷却后 half-open 只放一路；试通 done 后通道恢复', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const probe = gated();
    const harness = makeHarness([scripted(RATE_LIMIT_EVENT), probe.script, scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null })], now);

    // ① 开闸。
    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // ② 冷却到期 → half-open 试通（ch-1 挂起中）。
    at += 2_000;
    const probing = harness.assign('试通一下');
    await tick();
    await probe.entered;
    expect(harness.calls).toHaveLength(2); // 试通真的拉起了 CLI

    // ③ 同 kind 的并发另一路（ch-2）：half-open 名额已占 → **不判死**（@since task_1797270673953_105）：
    //    它原地等通道恢复 —— 进程不创建，这一单也不烧（mission_147 事故：白烧 + 连坐编组任务）。
    const concurrent = harness.assign('插队', 'ch-2');
    await tick();
    expect(harness.calls).toHaveLength(2);
    expect(harness.statusOf(concurrent.id)?.status).not.toBe('failed');
    expect(harness.statusOf(concurrent.id)?.status).toBe('running');

    // ④ 试通成功 → 通道恢复（closed）。
    probe.release();
    await tick();
    expect(harness.statusOf(probing.id)?.status).toBe('completed');

    // ⑤ 恢复后：等着的那一路**自动续跑**，同 kind 的新任务照常拉起 CLI。
    for (let i = 0; i < 20 && harness.statusOf(concurrent.id)?.status !== 'completed'; i += 1) {
      await tick();
    }
    expect(harness.statusOf(concurrent.id)?.status).toBe('completed');
    const after = harness.assign('恢复后再跑');
    await tick();
    expect(harness.calls).toHaveLength(4);
    expect(harness.statusOf(after.id)?.status).toBe('completed');
  });

  test('试通又撞 429：退避增长（冷却变长），仍不创建额外业务进程', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness([scripted(RATE_LIMIT_EVENT)], now);

    // ① 第一次 429 → 冷却 1s。
    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // ② 冷却到期 → 试通又 429 → 退避到 4s（base 1s × 倍数 4）。
    //    （这一轮 429 的证据落地 ⇒ 心跳被提前拉起一路探针 —— 只此一次。）
    at += 1_500;
    const probe = harness.assign('试通');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(2);
    expect(harness.statusOf(probe.id)?.status).toBe('failed');

    // ③ 退避期内（1.5s < 4s）：新任务快速失败，不创建业务进程。
    //    （探针被拒后按档续排 ⇒ 已有排期不推迟，这一拍不再有新探针。）
    at += 1_500;
    const blocked = harness.assign('再撞一次');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(2);
    expect(harness.statusOf(blocked.id)?.status).toBe('failed');
    expect(harness.statusOf(blocked.id)?.output).toContain('等待心跳确认');
  });

  /**
   * @since task_260：配额分组（共用一条熔断通道）。
   *
   * 事实基础：`claude-code` 与 `minimax` 在本机**共用同一个 MiniMax Token Plan** ——
   *   配额是同一份额度，所以一条路配额耗尽 ⇒ 另一条也该停（零 spawn 快速失败）。
   */
  test('配额分组：minimax 的配额耗尽让 claude-code 也零业务 spawn 快速失败（共用一条熔断通道）', async () => {
    const at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness(
      [
        scripted(quotaError()),
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
      ],
      now,
      { quotaGroups: [['claude-code', 'minimax']] }
    );

    // 装一个 minimax 角色 + 它的探测记录（出队守门要认它是「已安装的 agent」）。
    harness.store.setState((state) => ({
      ...state,
      characters: [...(state.characters ?? []), minimaxCharacter],
      detectedAgents: [...(state.detectedAgents ?? []), detectedMinimax],
    }));

    // ① minimax 角色的任务撞配额耗尽 → 任务 failed（分类带 quota_exhausted）。
    const first = harness.assign('跑一个', minimaxCharacter.id);
    await tick();
    expect(harness.calls).toHaveLength(1);
    expect(harness.statusOf(first.id)?.status).toBe('failed');
    expect(harness.statusOf(first.id)?.output).toContain('用量上限');

    // ② 同组 ⇒ claude-code 角色的任务**零业务 spawn** 快速失败
    //    （被拒任务把心跳提前到此刻拉起一路探针 —— 证据采集，不算业务进程）。
    const second = harness.assign('再跑一个', 'ch-1');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(1); // ← 没有第二个业务 CLI 进程
    expect(harness.statusOf(second.id)?.status).toBe('failed');
    expect(harness.statusOf(second.id)?.output).toContain('等待心跳确认');
    // 拒绝文案里的分组标签（两条路共用一条通道）。
    expect(harness.statusOf(second.id)?.output).toContain('claude-code / minimax');
    // 上游给的等待窗口 = 45min 配额窗口（2700 秒）—— 普通 429 的短退避只有 1s ⇒ 数值钉死「长窗口」。
    expect(harness.statusOf(second.id)?.output).toContain('约 2700 秒');

    // ③ 失败原因带 quota_exhausted 语义（事件层：限流分类不落在 output 里）。
    const limited = harness.events.filter(
      (event) => event.type === 'error' && event.code === 'rate_limited'
    );
    expect(limited).toHaveLength(1);
    expect(limited[0]).toMatchObject({ rateLimitKind: 'quota_exhausted' });
  });
});

// ============================================================================
// 5. 分类：quota_exhausted vs transient（task_248）
// ============================================================================

/** 事故形状的配额耗尽事件（分类 + 可选的上游恢复信息）。 */
const quotaError = (extra: { resetAt?: number; retryAfterMs?: number } = {}): TransportEvent => ({
  type: 'error',
  message: '429 已达到 Token Plan 用量上限',
  code: 'rate_limited',
  rateLimitKind: 'quota_exhausted',
  ...extra,
});

describe('claude adapter：限流分类（配额耗尽 vs 普通限流，task_248）', () => {
  const parse = (line: string): readonly TransportEvent[] =>
    createClaudeAdapter().parseLine(line);

  test('事故形状：429 已达到 Token Plan 用量上限 → quota_exhausted', () => {
    const events = parse(SYSTEM_API_ERROR);
    expect(events[0]).toMatchObject({ code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
  });

  test('厂商码 2056 → quota_exhausted（哪怕状态码不是 429）', () => {
    const events = parse(
      JSON.stringify({
        type: 'system',
        subtype: 'api_error',
        error: { code: 2056, message: 'request rejected' },
      })
    );
    expect(events[0]).toMatchObject({ code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
  });

  test('结构化配额类型码（quota_exhausted）→ quota_exhausted', () => {
    const events = parse(
      JSON.stringify({
        type: 'system',
        subtype: 'api_error',
        error: { status: 429, type: 'quota_exhausted', message: 'no quota left' },
      })
    );
    expect(events[0]).toMatchObject({ code: 'rate_limited', rateLimitKind: 'quota_exhausted' });
  });

  test('普通 429（无配额语义）→ transient', () => {
    const events = parse(
      JSON.stringify({
        type: 'system',
        subtype: 'api_error',
        error: { status: 429, message: 'Too Many Requests' },
      })
    );
    expect(events[0]).toMatchObject({ code: 'rate_limited', rateLimitKind: 'transient' });
  });

  test('套件名里提到 quota（429 quota suites）→ transient（不是配额耗尽）', () => {
    const events = parse(
      JSON.stringify({
        type: 'system',
        subtype: 'api_error',
        error: { status: 429, formatted: '429 quota suites passed' },
      })
    );
    expect(events[0]).toMatchObject({ code: 'rate_limited', rateLimitKind: 'transient' });
  });

  test('无关正文提 quota → 根本不是限流（照旧是普通 message）', () => {
    const text = '本次运行的 quota 用量统计：42%';
    const events = parse(
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
    );
    expect(events).toEqual([{ type: 'message', text }]);
  });

  test('上游给了 resetAt → 带上（不编造：没给就没有这个字段）', () => {
    const resetAt = 1_800_000_000_000;
    const events = parse(
      JSON.stringify({
        type: 'system',
        subtype: 'api_error',
        error: { status: 429, formatted: '429 已达到 Token Plan 用量上限', reset_at: resetAt },
      })
    );
    expect(events[0]).toMatchObject({ rateLimitKind: 'quota_exhausted', resetAt });
  });
});

// ============================================================================
// 6. 恢复时间解析（纯函数，task_248）
// ============================================================================

describe('配额恢复时间解析（resolveQuotaRecovery，task_248）', () => {
  const now = 1_000_000_000;

  test('resetAt 优先于 retryAfterMs / 配置 / 默认', () => {
    expect(
      resolveQuotaRecovery({
        now,
        resetAt: now + 60_000,
        retryAfterMs: 1_000,
        configuredCooldownMs: 2_000,
        failures: 1,
      })
    ).toEqual({ cooldownMs: 60_000, source: 'upstream_reset_at' });
  });

  test('没有 resetAt → 用上游的 retryAfterMs', () => {
    expect(
      resolveQuotaRecovery({
        now,
        retryAfterMs: 90_000,
        configuredCooldownMs: 2_000,
        failures: 1,
      })
    ).toEqual({ cooldownMs: 90_000, source: 'upstream_retry_after' });
  });

  test('上游没给 → 用调用方配置的冷却时长', () => {
    expect(resolveQuotaRecovery({ now, configuredCooldownMs: 2_000, failures: 1 })).toEqual({
      cooldownMs: 2_000,
      source: 'configured',
    });
  });

  test('全都没有 → 有界默认窗口（45min）：恢复时间**未知**，不编造精确时刻', () => {
    expect(resolveQuotaRecovery({ now, failures: 1 })).toEqual({
      cooldownMs: RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS,
      source: 'default_unknown',
    });
    // 45min = 与组合根 env 口同源的缺省窗口，不是某次事故的时刻。
    expect(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS).toBe(45 * 60 * 1000);
    expect(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS).toBe(2_700_000);
  });

  test('默认窗口有界：连续耗尽按倍数增长，但受 24h 上限封顶', () => {
    expect(resolveQuotaRecovery({ now, failures: 2 }).cooldownMs).toBe(
      2 * RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS
    );
    expect(resolveQuotaRecovery({ now, failures: 50 }).cooldownMs).toBe(
      RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS
    );
    expect(RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS).toBe(24 * 60 * 60 * 1000);
  });

  test('resetAt 已过期 → 当作未知（落到下一优先级，不拿过期时刻当冷却）', () => {
    expect(
      resolveQuotaRecovery({ now, resetAt: now - 1, retryAfterMs: 30_000, failures: 1 })
    ).toEqual({ cooldownMs: 30_000, source: 'upstream_retry_after' });
  });
});

// ============================================================================
// 7. 熔断器：配额耗尽走长窗口（task_248）
// ============================================================================

describe('限流熔断器：配额耗尽走长窗口（task_248）', () => {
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

  test('quota_exhausted：冷却按 resetAt 算，且**不受**普通 maxCooldownMs 截断', () => {
    const { breaker, clock } = setup(); // 普通上限只有 8s —— 配额窗口若被截断这里就红
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
      resetAt: clock() + 3_600_000,
    });

    const state = breaker.stateOf('claude-code');
    expect(state.status).toBe('open');
    expect(state.cooldownUntil).toBe(clock() + 3_600_000); // 不是 +8s
    expect(state.quotaFailures).toBe(1);
    expect(state.failures).toBe(0); // 与普通 failures 分开记
    expect(state.lastKind).toBe('quota_exhausted');
  });

  test('quota_exhausted 且上游没给恢复信息 → 默认 45min 窗口（仍不受普通上限截断）', () => {
    const { breaker, clock } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(
      clock() + RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS
    );
  });

  test('quota_exhausted 的冷却受 24h 上限封顶（有界）', () => {
    const { breaker, clock } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
      resetAt: clock() + 100 * 60 * 60_000, // 上游给了 100h
    });
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(
      clock() + RATE_LIMIT_QUOTA_MAX_COOLDOWN_MS
    );
  });

  test('transient 语义一字不改：retryAfterMs 直接采纳，仍受普通上限封顶', () => {
    const { breaker, clock } = setup(); // maxCooldownMs = 8_000
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', 3_000);
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 3_000);
    expect(breaker.stateOf('claude-code').failures).toBe(1);
    expect(breaker.stateOf('claude-code').quotaFailures).toBe(0);

    const second = breaker.admit('claude-code');
    breaker.settle('claude-code', second.generation, 'rate_limited', 999_999);
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 8_000);
  });

  test('不传分类的旧调用形状 ⇒ 按普通限流结算（既有行为不变）', () => {
    const { breaker, clock } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited');
    const state = breaker.stateOf('claude-code');
    expect(state.cooldownUntil).toBe(clock() + 1_000); // base 退避，不是 45min 配额窗口
    expect(state.quotaFailures).toBe(0);
    expect(state.lastKind).toBe('transient');
  });

  test('done 之后两条计数都清零（配额计数与普通计数一起恢复）', () => {
    const { breaker, advance } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });
    expect(breaker.stateOf('claude-code').quotaFailures).toBe(1);

    advance(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS + 1);
    const probe = breaker.admit('claude-code');
    breaker.settle('claude-code', probe.generation, 'done');

    const state = breaker.stateOf('claude-code');
    expect(state.status).toBe('closed');
    expect(state.failures).toBe(0);
    expect(state.quotaFailures).toBe(0);
  });

  test('half-open 的非 429 失败（failed / 超时 / 取消）→ 短冷却，不是配额窗口', () => {
    const { breaker, advance, clock } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });

    advance(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS + 1);
    const probe = breaker.admit('claude-code');
    expect(probe.allowed).toBe(true);
    breaker.settle('claude-code', probe.generation, 'failed');

    // 短冷却（base 1s）—— 不许拿 45min 配额窗口盖一次普通失败。
    expect(breaker.stateOf('claude-code').status).toBe('open');
    expect(breaker.stateOf('claude-code').cooldownUntil).toBe(clock() + 1_000);

    // R3：本轮冷却是**普通故障**引起的 ⇒ 分类必须回到 transient，
    //   不得残留上一轮的 quota_exhausted（那会把短冷却误报成配额长窗口）。
    expect(breaker.stateOf('claude-code').lastKind).toBe('transient');

    // 短冷却期内 admit() 被拒 → 对外发的分类也必须是 transient，
    //   剩余冷却仍来自 base（1s），不是 45min 配额窗口。
    const blocked = breaker.admit('claude-code');
    expect(blocked.allowed).toBe(false);
    expect(blocked.rateLimitKind).toBe('transient');
    expect(blocked.retryAfterMs).toBe(1_000);
  });

  test('done 关闭通道后清空 lastKind（不保留历史分类）', () => {
    const { breaker, advance } = setup();
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });
    expect(breaker.stateOf('claude-code').lastKind).toBe('quota_exhausted');

    advance(RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS + 1);
    const probe = breaker.admit('claude-code');
    expect(probe.allowed).toBe(true);
    breaker.settle('claude-code', probe.generation, 'done');

    // 通道已通 ⇒ 不该再挂着历史的 quota_exhausted。
    const state = breaker.stateOf('claude-code');
    expect(state.status).toBe('closed');
    expect(state.lastKind).toBeUndefined();
  });
});

// ============================================================================
// 8. task-service 接线：transport → 熔断器（task_248）
// ============================================================================

describe('task-service：配额耗尽真的进了熔断器（task_248）', () => {
  test('transport 的 rateLimitKind + resetAt 真的被采用（不是只在 adapter 里存在）', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const resetAt = at + 10 * 60_000;
    const harness = makeHarness(
      [
        scripted(quotaError({ resetAt })),
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
      ],
      now
    );

    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');
    expect(realTaskCalls(harness.calls)).toHaveLength(1);

    // resetAt 之前（+9min）：仍在冷却 → 快速失败，**不创建业务 CLI 进程**
    //    （被拒任务把心跳提前到此刻拉起一路探针 —— 证据采集不算；此后探针按档续排）。
    at += 9 * 60_000;
    const blocked = harness.assign('再跑一个');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(1);
    expect(harness.statusOf(blocked.id)?.status).toBe('failed');
    expect(harness.statusOf(blocked.id)?.output).toContain('等待心跳确认');

    // 过 resetAt（+11min）：冷却到期 → half-open 放行。
    //   （若 resetAt 没被采用，默认窗口是 45min，此刻仍应被拒 —— 这条断言就是防这个。）
    at += 2 * 60_000;
    const probe = harness.assign('试通');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(2);
    expect(harness.statusOf(probe.id)?.status).toBe('completed');
  });

  test('transport 的 retryAfterMs 也真的被采用（配额恢复时间的第一优先级是 resetAt）', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness(
      [
        scripted(quotaError({ retryAfterMs: 10 * 60_000 })),
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
      ],
      now
    );

    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    at += 9 * 60_000;
    const blocked = harness.assign('再跑一个');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(1);
    expect(harness.statusOf(blocked.id)?.status).toBe('failed');

    at += 2 * 60_000;
    const probe = harness.assign('试通');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(2);
    expect(harness.statusOf(probe.id)?.status).toBe('completed');
  });

  test('上游没给恢复信息 → 默认 45min 窗口：窗口内零业务 spawn，到期只放一路', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness(
      [
        scripted(quotaError()),
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
      ],
      now
    );

    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // 30min 后：仍在 45min 窗口内 → 零业务 spawn（心跳探针按档自转，不算业务进程）。
    at += 30 * 60_000;
    const blocked = harness.assign('窗口内');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(1);
    expect(harness.statusOf(blocked.id)?.status).toBe('failed');
    expect(harness.statusOf(blocked.id)?.output).toContain('等待心跳确认');

    // 过 45min：half-open 只放一路。
    at += 15 * 60_000 + 1_000;
    const probe = harness.assign('到期试通');
    await tick();
    expect(realTaskCalls(harness.calls)).toHaveLength(2);
    expect(harness.statusOf(probe.id)?.status).toBe('completed');
  });

  test('连续耗尽：窗口按倍数增长但**有界**（90min，不是无限也不是 45min）', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness(
      [
        scripted(quotaError()), // 第 1 次耗尽
        scripted(quotaError()), // half-open 试通又耗尽
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
      ],
      now
    );

    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // 45min 后 half-open 试通 → 又耗尽 ⇒ 窗口 45min × 2 = 90min。
    at += 45 * 60_000 + 1_000;
    const probe = harness.assign('试通');
    await tick();
    expect(harness.statusOf(probe.id)?.status).toBe('failed');
    expect(harness.calls).toHaveLength(2);

    // 再过 45min（< 90min）：仍被拒 ⇒ 窗口确实变长了（不是又回到 45min）。
    at += 45 * 60_000;
    const blocked = harness.assign('窗口内');
    await tick();
    expect(harness.calls).toHaveLength(2);
    expect(harness.statusOf(blocked.id)?.status).toBe('failed');

    // 过 90min：放行 ⇒ 有界（不是无限期封禁）。
    at += 45 * 60_000 + 1_000;
    const after = harness.assign('到期');
    await tick();
    expect(harness.calls).toHaveLength(3);
    expect(harness.statusOf(after.id)?.status).toBe('completed');
  });

  test('half-open 试通若是**非 429** 的失败 → 短冷却（与配额窗口分离）', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness(
      [
        scripted(quotaError()),
        scripted({ type: 'error', message: 'CLI 崩了', code: 'cli_error' }),
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
      ],
      now
    );

    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // 45min 后 half-open 试通 → CLI 崩了（非 429）⇒ 短冷却（base 1s）。
    at += 45 * 60_000 + 1_000;
    const probe = harness.assign('试通');
    await tick();
    expect(harness.statusOf(probe.id)?.status).toBe('failed');
    expect(harness.calls).toHaveLength(2);

    // 1s 后就能再试（短冷却，不是又封 45min）。
    at += 2_000;
    const retry = harness.assign('再试');
    await tick();
    expect(harness.calls).toHaveLength(3);
    expect(harness.statusOf(retry.id)?.status).toBe('completed');
  });

  test('普通 429（transient）仍然只封几十秒 —— 配额口径没有污染既有短退避', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness(
      [
        scripted({
          type: 'error',
          message: 'Too Many Requests',
          code: 'rate_limited',
          rateLimitKind: 'transient',
        }),
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
      ],
      now
    );

    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // 1s 后（普通冷却 base 1s）就能再试 ⇒ 不是 45min 配额窗口。
    at += 1_500;
    const retry = harness.assign('再试');
    await tick();
    expect(harness.calls).toHaveLength(2);
    expect(harness.statusOf(retry.id)?.status).toBe('completed');
  });
});

// ============================================================================
// 9. task_268：在途旧任务的新鲜 429 不被换代丢弃
// ============================================================================

/**
 * 带上游原文的限流事件（@since task_268）。
 *
 * why 带 evidence：归一化文案（`上游限流（429）`）把「普通限流」与「配额耗尽」抹平了 ——
 *   事后要能分出两者，就必须留住上游原文。
 */
const RATE_LIMIT_WITH_EVIDENCE: TransportEvent = {
  type: 'error',
  message: '429 已达到 Token Plan 用量上限',
  code: 'rate_limited',
  rateLimitKind: 'quota_exhausted',
  evidence: '{"status":429,"formatted":"429 已达到 Token Plan 用量上限"}',
};

describe('熔断结算：换代前的旧任务收到的新鲜 429（task_268）', () => {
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

  /**
   * 真机复现（2026-12-07 事故，专用实例 master 98636d88）：
   *   04:06:21 一条任务撞 429 → 开闸并换代；
   *   04:12:58 **换代前 admitted** 的那条任务也收到 429 ——
   *   它的结算此前被换代保护整体丢弃（熔断少计失败，且日志只留一句「冷却=unknown」）。
   */
  test('half-open 期：在途旧任务的 429 照样重新开闸（失败 +1、换代、生效=是）', () => {
    const { breaker, advance, clock } = setup();

    // ① A（换代前 admitted，世代 g=0）。
    const a = breaker.admit('claude-code');
    // ② B 的 429 开闸并换代（g → 1）。
    const b = breaker.admit('claude-code');
    breaker.settle('claude-code', b.generation, 'rate_limited');
    expect(breaker.stateOf('claude-code').generation).toBe(1);

    // ③ 冷却到期 → C 占用 half-open 的唯一试通名额。
    advance(1_500);
    const c = breaker.admit('claude-code');
    expect(c.allowed).toBe(true);
    expect(breaker.stateOf('claude-code').status).toBe('half_open');

    // ④ A（旧世代）此刻收到 429 ⇒ **不被换代保护丢弃**：通道重新开闸、失败计数 +1、换代。
    const result = breaker.settle('claude-code', a.generation, 'rate_limited');
    const state = breaker.stateOf('claude-code');
    expect(result).toEqual({ applied: true });
    expect(state.status).toBe('open');
    expect(state.failures).toBe(2); // 少计失败 ⇒ 少一次退避档位
    expect(state.generation).toBe(2);
    expect(state.cooldownUntil).toBe(clock() + 4_000); // 第 2 档退避（1s × 4）
  });

  test('冷却期内：在途旧任务的 429 不改冷却、不换代（生效=是）', () => {
    const { breaker } = setup();

    const a = breaker.admit('claude-code');
    const b = breaker.admit('claude-code');
    breaker.settle('claude-code', b.generation, 'rate_limited');
    const opened = breaker.stateOf('claude-code');
    expect(opened.status).toBe('open');

    // A（旧世代）在冷却期内又收到 429 ⇒ 这一轮冷却**照旧**（不缩短也不延长）、不换代。
    const result = breaker.settle('claude-code', a.generation, 'rate_limited');
    const after = breaker.stateOf('claude-code');
    expect(result).toEqual({ applied: true });
    expect(after.status).toBe('open');
    expect(after.cooldownUntil).toBe(opened.cooldownUntil); // 冷却截止时刻不动
    expect(after.generation).toBe(opened.generation); // 不换代
    // 证据照记：这是一次真实的上游拒绝（少计失败会放更多注定失败的任务去撞上游）。
    expect(after.failures).toBe(opened.failures + 1);
  });

  test('换代保护照旧：旧任务的成功/失败仍被丢弃（stale_generation，状态一字不改）', () => {
    const { breaker } = setup();

    const stale = breaker.admit('claude-code'); // 更早那批任务（gen 0）
    const fresh = breaker.admit('claude-code');
    breaker.settle('claude-code', fresh.generation, 'rate_limited'); // 开了闸（gen → 1）
    const opened = breaker.stateOf('claude-code');

    // 旧任务随后成功：不得把熔断关掉（既有语义一字不改）。
    const done = breaker.settle('claude-code', stale.generation, 'done');
    expect(done).toEqual({ applied: false, reason: 'stale_generation' });
    expect(breaker.stateOf('claude-code')).toEqual(opened);

    // 旧任务随后失败：同样丢弃。
    const failed = breaker.settle('claude-code', stale.generation, 'failed');
    expect(failed).toEqual({ applied: false, reason: 'stale_generation' });
    expect(breaker.stateOf('claude-code')).toEqual(opened);
  });
});

describe('task-service 观测：限流结算说清「生效 / 未生效」（task_268）', () => {
  test('迟到 429 的结算行写「生效=是」；被丢弃的旧终态写「生效=否 原因=换代前派出的任务」', async () => {
    const at = 5_000_000;
    const now = (): number => at;
    const logs: string[] = [];
    const late = gated(RATE_LIMIT_EVENT); // ① 换代前派出的那条（挂起，等换代发生后再吐 429）
    const harness = makeHarness(
      [
        late.script, // ch-1 的第一条（换代前 admitted）
        scripted(RATE_LIMIT_EVENT), // ch-2 的那条：撞 429 → 开闸并换代
      ],
      now,
      {},
      { logger: (line) => logs.push(line) },
    );

    // ① ch-1 的任务在途（还没结算）。
    const inFlight = harness.assign('在途');
    await tick();
    await late.entered;
    expect(harness.calls).toHaveLength(1);

    // ② ch-2 的任务撞 429 ⇒ 开闸并换代（gen 0 → 1）。
    const breakerTask = harness.assign('撞 429', 'ch-2');
    await tick();
    expect(harness.statusOf(breakerTask.id)?.status).toBe('failed');

    // ③ 在途那条此刻也收到 429（**旧世代**）⇒ 结算**生效**（不再被换代保护丢弃）。
    late.release();
    await tick();
    await waitFor(() => harness.statusOf(inFlight.id)?.status === 'failed');

    const settleLines = logs.filter((line) => line.includes('限流结算'));
    expect(settleLines.length).toBeGreaterThan(0);
    // 每条结算行都要能读出「生效 / 未生效」（不再让「冷却=unknown」兼做暗号）。
    for (const line of settleLines) {
      expect(line).toMatch(/生效=(是|否)/);
    }
    // 迟到 429 那条：生效=是，且冷却读得出真实剩余（不是 unknown）。
    const lateLine = settleLines.find((line) => line.includes(`任务=${inFlight.id}`));
    expect(lateLine).toContain('生效=是');
    expect(lateLine).toContain('冷却=1000ms');
  });

  test('旧任务的成功（换代前派出的）被丢弃 ⇒ 结算行写「生效=否 原因=换代前派出的任务」', async () => {
    const at = 5_000_000;
    const now = (): number => at;
    const logs: string[] = [];
    const late = gated(); // 换代前派出的那条（挂起）
    const harness = makeHarness(
      [
        late.script, // ch-1 的第一条（换代前 admitted）
        scripted(RATE_LIMIT_EVENT), // ch-2 的那条：撞 429 → 开闸并换代
      ],
      now,
      {},
      { logger: (line) => logs.push(line) },
    );

    const inFlight = harness.assign('在途');
    await tick();
    await late.entered;

    const breakerTask = harness.assign('撞 429', 'ch-2');
    await tick();
    expect(harness.statusOf(breakerTask.id)?.status).toBe('failed');

    // 在途那条随后**成功** —— 但它是换代前派出的 ⇒ 结算被丢弃（不许关掉刚开的熔断）。
    late.release();
    await tick();
    await waitFor(() => harness.statusOf(inFlight.id)?.status === 'completed');

    const dropped = logs.find((line) => line.includes('生效=否'));
    expect(dropped).toBeDefined();
    expect(dropped).toContain('原因=换代前派出的任务');
    expect(dropped).toContain(`任务=${inFlight.id}`);
  });
});

describe('task-service 留证：上游原始限流证据（task_268）', () => {
  test('claude adapter：限流事件带上游原文（错误信封摘录，含 429 与原话）', () => {
    const parse = (line: string): readonly TransportEvent[] => createClaudeAdapter().parseLine(line);
    const events = parse(SYSTEM_API_ERROR);
    expect(events).toHaveLength(1);
    const event = events[0];
    const evidence = event.type === 'error' ? event.evidence : undefined;
    expect(evidence).toBeDefined();
    expect(evidence).toContain('429');
    expect(evidence).toContain('用量上限');
    // 有界：证据封顶（不许一条上游事件撑爆失败原因）。
    expect((evidence ?? '').length).toBeLessThanOrEqual(RATE_LIMIT_EVIDENCE_MAX_CHARS);
  });

  test('失败原因第一句不变 + 追加「上游原文：」行；session.log 的 failed 事件带上游原文', async () => {
    const at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness([scripted(RATE_LIMIT_WITH_EVIDENCE)], now);

    const task = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(task.id)?.status).toBe('failed');

    // ① 失败原因：第一句一字不改（读口靠它判失败类别），后面追加一行上游原文。
    const output = harness.statusOf(task.id)?.output ?? '';
    expect(output.startsWith('CLI 触发上游限流：')).toBe(true);
    expect(output).toContain('上游原文：');
    expect(output).toContain('429 已达到 Token Plan 用量上限');

    // ② session.log：failed 事件带得上游原文（人话那一行在 reason 里）。
    const failed = harness.sessionEvents.find((event) => event.type === 'failed');
    expect(failed).toBeDefined();
    expect(JSON.stringify(failed?.payload)).toContain('上游原文：');
    expect(JSON.stringify(failed?.payload)).toContain('429 已达到 Token Plan 用量上限');

    // ③ 结构化留证（分类 / 等待 / 上游原文）在会话里可被机器读。
    const details = harness.sessionEvents
      .filter((event) => event.type === 'step')
      .map((event) => (event.type === 'step' ? (event.payload.detail ?? '') : ''));
    const detail = details.find((text) => text.includes('"kind"')) ?? '';
    expect(detail).toContain('"kind":"quota_exhausted"');
    expect(detail).toContain('429 已达到 Token Plan 用量上限');
  });

  test('没有 evidence 的旧形状 ⇒ 不追加「上游原文：」行（既有文案逐字不变）', async () => {
    const at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness([scripted(RATE_LIMIT_EVENT)], now);

    const task = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(task.id)?.status).toBe('failed');

    const output = harness.statusOf(task.id)?.output ?? '';
    expect(output.startsWith('CLI 触发上游限流：')).toBe(true);
    expect(output).not.toContain('上游原文：');
  });
});

// ============================================================================
// 10. task_278：system/api_retry 是重试通知，不是终局 429
// ============================================================================
//
// 真机事故（2026-12-07 07:50–07:55，专用实例）：Claude Code 通道连续四条任务在第一轮调用就被判失败，
// 失败原因里的上游原文都是 CLAUDE_API_RETRY_429 —— 那是 CLI 的**重试通知**（约 0.6 秒后自动重试、最多 10 次，
// 多数时候下一次就成功）。旧 adapter 把它判成 rate_limited ⇒ runtime「首个结构化 429 即杀树」当场杀掉进程：
// 本可自愈的任务被判死，熔断通道同时误开闸（退避越滚越长），同组的 minimax 也跟着停派。
//
// 三层各钉一遍：adapter（不产 error）→ runtime（不杀树、以 done 收尾）→ 熔断闸（零「限流结算」、通道 closed）。

/**
 * 从真机原文派生重试通知的变体（@since task_278）：字段名一律跟真机一致，只改 `patch`、删 `removed`。
 * why 从原文派生而不是手写：`max_retries` 这类字段名手写容易走样，走样了就是另一个事件。
 */
function apiRetryNotice(patch: Record<string, unknown> = {}, ...removed: string[]): string {
  const raw = JSON.parse(CLAUDE_API_RETRY_429) as Record<string, unknown>;
  for (const key of removed) delete raw[key];
  return JSON.stringify({ ...raw, ...patch });
}

describe('claude adapter：system/api_retry 是重试通知，不是终局 429（task_278）', () => {
  const parse = (line: string): readonly TransportEvent[] =>
    createClaudeAdapter().parseLine(line);
  const errorsOf = (line: string): readonly TransportEvent[] =>
    parse(line).filter((event) => event.type === 'error');

  test('B1 真机原文（attempt 1 / 10）⇒ parseLine 返回 []：不产 error，也不拿它当「会话建立」上送', () => {
    // 旧 adapter 在这一行返回 [session, error{rate_limited}] ⇒ runtime 当场杀树。
    expect(parse(CLAUDE_API_RETRY_429)).toEqual([]);
  });

  test('B2 重试耗尽（attempt=10 / max_retries=10）⇒ 恰好一条 error{rate_limited}（分类走既有逻辑）', () => {
    const events = parse(apiRetryNotice({ attempt: 10 }, 'session_id'));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'rate_limited', rateLimitKind: 'transient' });
    // 上游原文照留（task_268 的留证口径不变）：事后看得出这是一条耗尽的重试通知。
    const evidence = events[0].type === 'error' ? events[0].evidence : undefined;
    expect(evidence).toContain('"subtype":"api_retry"');
    expect(evidence).toContain('"error_status":429');

    // 带 session_id 的同类事件：会话照旧上送（会话确实建立过），error 仍然只有一条。
    expect(parse(apiRetryNotice({ attempt: 10 }))).toEqual([
      { type: 'session', sessionId: API_RETRY_SESSION_ID },
      expect.objectContaining({ type: 'error', code: 'rate_limited' }),
    ]);
  });

  test('B2 补：attempt 超过 max_retries 同样算耗尽；差一次（9 / 10）还不算', () => {
    expect(errorsOf(apiRetryNotice({ attempt: 11 }))).toHaveLength(1);
    expect(parse(apiRetryNotice({ attempt: 9 }))).toEqual([]);
  });

  test('B3 attempt 或 max_retries 缺失 ⇒ []（任一缺失按「没耗尽」处理）', () => {
    expect(parse(apiRetryNotice({}, 'attempt'))).toEqual([]);
    expect(parse(apiRetryNotice({}, 'max_retries'))).toEqual([]);
    expect(parse(apiRetryNotice({}, 'attempt', 'max_retries'))).toEqual([]);
  });

  test('B3 补：不是「两个有限正数」就不比较 —— 0 / 负数 / 字符串 / null 一律按没耗尽', () => {
    const notComparable: readonly Record<string, unknown>[] = [
      { attempt: 0 },
      { max_retries: 0 },
      { attempt: -1 },
      { max_retries: -5 },
      { attempt: '10' },
      { max_retries: '10' },
      { attempt: null },
      { max_retries: null },
    ];
    for (const patch of notComparable) {
      expect(parse(apiRetryNotice(patch))).toEqual([]);
    }
  });

  test('B4 既有三条终局形状一字不改：仍各判 rate_limited（回归守护，既有断言未动）', () => {
    for (const line of [SYSTEM_API_ERROR, ASSISTANT_RATE_LIMIT, RESULT_API_ERROR]) {
      const errors = parse(line).filter((event) => event.type === 'error');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ type: 'error', code: 'rate_limited' });
    }
  });

  test('补：耗尽的通知若不是限流形状（529 overloaded）⇒ 不产 error（既有判据不因本单变宽）', () => {
    expect(
      errorsOf(apiRetryNotice({ attempt: 10, error_status: 529, error: 'overloaded_error' }))
    ).toEqual([]);
  });
});

describe('runtime：重试通知不杀树 —— CLI 自己重试后以 done 收尾（task_278）', () => {
  /**
   * 假 CLI 走一遍「init → 重试通知… → 正文 → result」，正常退出（exit 0）。
   * 每推一条重试通知都停一拍：那一行若被翻译成 error{rate_limited}，killTree 在这一拍里就已经发生。
   */
  async function runAfterRetries(
    notices: readonly string[]
  ): Promise<{ readonly events: readonly TransportEvent[]; readonly kills: readonly (NodeJS.Signals | undefined)[] }> {
    const fake = createFakeProcessFactory({ autoClose: false });
    const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });

    const pumping = collect(transport.spawn('你好'));
    await waitFor(() => fake.calls.length === 1);
    fake.pushStdout(SYSTEM_INIT_FOR_RETRY);
    for (const notice of notices) {
      fake.pushStdout(notice);
      await tick();
      expect(fake.kills).toEqual([]);
    }
    fake.pushStdout(ASSISTANT_AFTER_RETRY);
    fake.pushStdout(RESULT_AFTER_RETRY);
    fake.close(0);

    return { events: await pumping, kills: fake.kills };
  }

  /** 重试成功后的正常收尾序列。 */
  const COMPLETED_EVENTS: readonly TransportEvent[] = [
    { type: 'session', sessionId: API_RETRY_SESSION_ID },
    { type: 'message', text: '重试后成功' },
    { type: 'done', exitCode: 0, text: '重试后成功', sessionId: API_RETRY_SESSION_ID },
  ];

  // 对照：终局 429（system/api_error）仍立刻杀树 —— 见上面「runtime：结构化 429 → 立刻杀树（task_246）」两条既有用例。
  test('B5 先吐一条 api_retry（attempt 1 / 10）再正常收尾 ⇒ 不被杀、无 error、以 done 收尾', async () => {
    const { events, kills } = await runAfterRetries([CLAUDE_API_RETRY_429]);

    expect(kills).toEqual([]);
    expect(events).toEqual(COMPLETED_EVENTS);
  });

  test('B5 补：连续多条重试通知（attempt 1 → 2 → 3）全部放过，最后仍以 done 收尾', async () => {
    const { events, kills } = await runAfterRetries([
      apiRetryNotice({ attempt: 1 }),
      apiRetryNotice({ attempt: 2 }),
      apiRetryNotice({ attempt: 3 }),
    ]);

    expect(kills).toEqual([]);
    expect(events).toEqual(COMPLETED_EVENTS);
  });
});

describe('熔断器不被重试通知触发：api_retry → done 路径零「限流结算」、通道保持 closed（task_278）', () => {
  /**
   * 最小 harness（@since task_278）：**真实 transport**（runtime + claude adapter）吃假进程的 stdout 原始行，
   * 外面照常套 `wrapWithRateLimitBreaker` —— 验的是「原始行 → adapter → runtime → 熔断闸」整条链。
   * why 不复用上面的 makeHarness：它喂的是**已翻译好**的 TransportEvent 脚本，绕过了 adapter，
   *   证不了「重试通知那一行」没被翻译成限流。
   */
  function makeRawLineHarness(stdout: readonly string[]): {
    readonly logs: string[];
    readonly events: TransportEvent[];
    readonly service: ReturnType<typeof createTaskService>;
    assign(prompt: string): CharacterTask;
    statusOf(taskId: string): { status: string; output: string } | null;
  } {
    resetBus();
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
      units: [],
    }));
    let idSeq = 0;
    const manager = createTaskManager({
      store,
      now: () => 1234,
      createId: (prefix) => `${prefix}_${++idSeq}`,
    });
    const fake = createFakeProcessFactory({ stdout, exitCode: 0 });
    const events: TransportEvent[] = [];
    const logs: string[] = [];
    const service = createTaskService({
      getState: () => store.getState(),
      createTransport: () => {
        const real = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
        return {
          spawn: (prompt: string, options?: SpawnOptions) =>
            captureEvents(real.spawn(prompt, options), events),
        };
      },
      taskManager: manager,
      persistTask: () => { /* 落库不观测 */ },
      sessions: createSessionManager({
        store,
        persist: { persistSession: () => undefined, persistEvent: () => undefined },
      }),
      logger: (line) => logs.push(line),
      rateLimitBreaker: { now: () => 5_000_000, baseCooldownMs: 1_000, maxCooldownMs: 8_000 },
    });
    service.start();

    return {
      logs,
      events,
      service,
      assign: (prompt) => {
        const task = manager.assignTask({ characterId: character.id, prompt });
        expect(task).not.toBeNull();
        return task as CharacterTask;
      },
      statusOf: (taskId) => {
        const found = store.getState().tasks?.find((task) => task.id === taskId);
        return found ? { status: found.status, output: found.output } : null;
      },
    };
  }

  test('B6 api_retry（attempt 1 / 10）→ done：任务 completed、零「限流结算」、通道 closed', async () => {
    const harness = makeRawLineHarness([
      SYSTEM_INIT_FOR_RETRY,
      CLAUDE_API_RETRY_429,
      ASSISTANT_AFTER_RETRY,
      RESULT_AFTER_RETRY,
    ]);
    const task = harness.assign('跑一个');
    await waitFor(() => harness.statusOf(task.id)?.status === 'completed');
    expect(harness.statusOf(task.id)?.output).toBe('重试后成功');

    // ① 事件层：没有任何 error（重试通知那一行被 adapter 吞成 []），以 done 收尾。
    expect(harness.events.filter((event) => event.type === 'error')).toEqual([]);
    expect(harness.events[harness.events.length - 1]).toMatchObject({ type: 'done', exitCode: 0 });

    // ② 观测日志：一条「限流结算」都没有（也没有「熔断快速失败」）。
    expect(harness.logs.filter((line) => line.includes('限流结算'))).toEqual([]);
    expect(harness.logs.filter((line) => line.includes('熔断快速失败'))).toEqual([]);

    // ③ 熔断器：通道建出来了（任务真的过了闸），但一直是 closed —— 两类失败计数都是 0。
    const snapshot = harness.service.rateLimitSnapshot();
    expect(snapshot.channels).toHaveLength(1);
    expect(snapshot.channels[0].key).toBe('claude-code');
    expect(snapshot.channels[0].view.status).toBe('closed');
    expect(snapshot.channels[0].view.failures).toBe(0);
    expect(snapshot.channels[0].view.quotaFailures).toBe(0);
  });

  test('对照：同为 429 的终局 api_error 走同一条链 ⇒ 有「限流结算」、通道 open（观测口是灵的）', async () => {
    const harness = makeRawLineHarness([SYSTEM_API_ERROR_TRANSIENT]);
    const task = harness.assign('撞 429');
    await waitFor(() => harness.statusOf(task.id)?.status === 'failed');

    expect(harness.logs.some((line) => line.includes('限流结算'))).toBe(true);
    const view = harness.service.rateLimitSnapshot().channels[0]?.view;
    expect(view?.status).toBe('open');
    expect(view?.failures).toBe(1);
    expect(view?.lastKind).toBe('transient');
  });
});

// ============================================================================
// 11. mission_1797720454678_8：异常通道的低成本心跳探活（接管 mission_10 探针）
// ============================================================================

describe('通道心跳探活：成功回岗与失败退避（mission_1797720454678_8）', () => {
  const setup = () => {
    let at = 1_000_000;
    const breaker = createRateLimitBreaker({
      now: () => at,
      baseCooldownMs: 1_000,
      maxCooldownMs: 8_000,
      heartbeatBaseIntervalMs: 1_500,
      heartbeatMaxIntervalMs: 8_000,
      heartbeatIntervalMultiplier: 2, // 梯子要逐档看 1.5s → 3s → 6s（缺省倍数 8 是一步到顶）
      heartbeatMinIntervalMs: 0, // 短档位测试：显式撤掉缺省的 30 秒地板
    });
    const first = breaker.admit('claude-code');
    breaker.settle('claude-code', first.generation, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });
    const claimNext = () => {
      const next = breaker.nextHeartbeatAt();
      expect(next).not.toBeNull();
      at = next as number;
      const lease = breaker.claimHeartbeat();
      expect(lease).not.toBeNull();
      return lease as NonNullable<ReturnType<typeof breaker.claimHeartbeat>>;
    };
    return { breaker, claimNext, clock: () => at };
  };

  test('窗口内到期心跳不占 half-open；成功立即回岗（closed），正式任务随后可准入', () => {
    const { breaker, claimNext, clock } = setup();
    expect(breaker.nextHeartbeatAt()).toBe(clock() + 1_500); // 缺省第一档

    const lease = claimNext();
    // 探在途：单飞 —— 不再给第二路；「下一步」里也不再出现（在途 ≠ 待探）。
    expect(breaker.stateOf('claude-code').status).toBe('open');
    expect(breaker.claimHeartbeat()).toBeNull();
    expect(breaker.nextHeartbeatAt()).toBeNull();
    const formal = breaker.admit('claude-code');
    expect(formal.allowed).toBe(false);
    expect(formal.blockedBy).toBe('heartbeat_pending');

    expect(breaker.settleHeartbeat(lease, 'done')).toEqual({ applied: true });
    expect(breaker.stateOf('claude-code')).toMatchObject({
      status: 'closed',
      observation: 'healthy',
      failures: 0,
      quotaFailures: 0,
      generation: 1,
    });
    expect(breaker.nextHeartbeatAt()).toBeNull(); // 健康 ⇒ 无排期
    expect(breaker.admit('claude-code').allowed).toBe(true);
  });

  test('连续心跳失败按 1.5s → 3s → 6s → 8s 退避，封顶 heartbeatMaxIntervalMs', () => {
    const { breaker, claimNext, clock } = setup();
    for (const delay of [1_500, 3_000, 6_000, 8_000, 8_000]) {
      const lease = claimNext();
      expect(breaker.settleHeartbeat(lease, 'rate_limited')).toEqual({ applied: true });
      expect(breaker.nextHeartbeatAt()).toBe(clock() + delay);
      expect(breaker.stateOf('claude-code').status).toBe('open'); // 心跳失败 ≠ 换熔断世代
    }
  });

  test('心跳在途时旧任务又报配额 429（旧世代）：只 +1 计数，不推迟心跳相位', () => {
    const { breaker, claimNext, clock } = setup();
    const lease = claimNext();
    // 旧世代（admit 之后的 0 号）的正式任务迟到报 429 —— task-service 里这是常态：
    // 探针认领不换代，旧一路正式任务的 settle 沿 admit 时的 generation。
    breaker.settle('claude-code', 0, 'rate_limited', undefined, {
      rateLimitKind: 'quota_exhausted',
    });

    // v2 口径：探活证据与正式任务证据**同权**（谁先回来谁说了算）——
    //   不存在「迟到的探针不得覆盖新鲜证据」；429 只让计数 +1，不推迟心跳排期。
    expect(breaker.settleHeartbeat(lease, 'done')).toEqual({ applied: true });
    expect(breaker.stateOf('claude-code')).toMatchObject({
      status: 'closed',
      observation: 'healthy',
      quotaFailures: 0, // 心跳成功 ⇒ 计数全清（那次 429 只留在日志里）
      generation: 1,
    });
    expect(breaker.nextHeartbeatAt()).toBeNull();
    expect(breaker.admit('claude-code').allowed).toBe(true);
  });
});

describe('task-service：上游恢复由心跳发现，而不是拿正式任务试配额（mission_1797720454678_8）', () => {
  test('quota_exhausted → 15 分钟级心跳成功 → 观察态回健康 → 新任务真实派发', async () => {
    jest.useFakeTimers();
    let at = 5_000_000;
    const harness = makeHarness(
      [
        scripted(quotaError()),
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }),
        scripted({ type: 'done', exitCode: 0, text: 'formal-ok', sessionId: null }),
      ],
      () => at,
      { heartbeatBaseIntervalMs: 15 * 60_000 },
    );
    try {
      const first = harness.assign('正式任务：撞配额');
      await jest.advanceTimersByTimeAsync(0);
      expect(harness.statusOf(first.id)?.status).toBe('failed');
      expect(harness.calls).toHaveLength(1);

      at += 15 * 60_000;
      await jest.advanceTimersByTimeAsync(15 * 60_000);
      expect(harness.calls).toHaveLength(2);
      expect(harness.calls[1].prompt).toBe(RATE_LIMIT_HEARTBEAT_PROMPT);
      expect(harness.calls[1].options).toMatchObject({
        timeoutMs: RATE_LIMIT_HEARTBEAT_TIMEOUT_MS,
        maxOutputEvents: RATE_LIMIT_HEARTBEAT_MAX_OUTPUT_EVENTS,
        signal: expect.any(AbortSignal),
      });
      expect(harness.calls[1].options).not.toHaveProperty('cwd');
      expect(harness.calls[1].options).not.toHaveProperty('sessionId');
      expect(harness.calls[1].options).not.toHaveProperty('model');
      expect(harness.service.rateLimitSnapshot().channels[0].view.status).toBe('closed');

      const after = harness.assign('恢复后的正式任务');
      await jest.advanceTimersByTimeAsync(0);
      expect(harness.calls).toHaveLength(3);
      expect(harness.calls[2].prompt).toContain('恢复后的正式任务');
      expect(harness.calls[2].prompt).not.toBe(RATE_LIMIT_HEARTBEAT_PROMPT);
      expect(harness.statusOf(after.id)?.status).toBe('completed');
    } finally {
      harness.stop();
      jest.useRealTimers();
    }
  });
});

test('定时心跳按最近失败角色的显式 qwen 模型探测，失败日志也归因到该模型', async () => {
  jest.useFakeTimers();
  let at = 5_000_000;
  const logs: string[] = [];
  const harness = makeHarness(
    [
      scripted({ type: 'message', text: 'warmup ok' }),
      scripted(quotaError()),
      scripted({ type: 'done', exitCode: 1, text: 'qwen failed', sessionId: null }),
    ],
    () => at,
    { heartbeatBaseIntervalMs: 15 * 60_000 },
    { logger: (line) => logs.push(line) },
  );
  const qwen = openclawCharacter('ch-qwen-heartbeat', QWEN_MODEL);
  harness.store.setState((state) => ({
    ...state,
    characters: [qwen],
    detectedAgents: [detectedOpenclaw],
  }));
  try {
    const first = harness.assign('qwen 正式任务失败', qwen.id);
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.statusOf(first.id)?.status).toBe('failed');
    expect(harness.calls).toHaveLength(2);

    at += 15 * 60_000 + 1;
    await jest.advanceTimersByTimeAsync(15 * 60_000 + 1);
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.calls[2]?.prompt).toBe(RATE_LIMIT_HEARTBEAT_PROMPT);
    expect(harness.calls[2].options?.model).toBe(QWEN_MODEL);
    expect(logs.some((line) =>
      line.includes('通道心跳结算') && line.includes(`model=${QWEN_MODEL}`) && line.includes('结果=failed')
    )).toBe(true);
  } finally {
    harness.stop();
    jest.useRealTimers();
  }
});

test('其它 AgentKind 即使角色带模型，定时心跳仍保持旧行为且不传 model', async () => {
  jest.useFakeTimers();
  let at = 5_000_000;
  const harness = makeHarness(
    [scripted(quotaError()), scripted({ type: 'done', exitCode: 1, text: 'failed', sessionId: null })],
    () => at,
    { heartbeatBaseIntervalMs: 15 * 60_000 },
  );
  harness.store.setState((state) => ({
    ...state,
    characters: [{ ...character, model: GLM_MODEL }],
    detectedAgents: [detectedClaude],
  }));
  try {
    const first = harness.assign('claude 正式任务失败');
    await jest.advanceTimersByTimeAsync(0);
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    at += 15 * 60_000 + 1;
    await jest.advanceTimersByTimeAsync(15 * 60_000 + 1);
    await jest.advanceTimersByTimeAsync(0);

    expect(harness.calls[1]?.prompt).toBe(RATE_LIMIT_HEARTBEAT_PROMPT);
    expect(harness.calls[1].options).not.toHaveProperty('model');
  } finally {
    harness.stop();
    jest.useRealTimers();
  }
});

// ============================================================================
// 12. mission_1798208597515_20：熔断冷却到期后的**派单前置探针**（decide/handle 接线）
// ============================================================================

/** 探针/心跳失败档的统一终态：exit 1（done 路径 ⇒ ok=false，死因=探针退出码=1）。 */
const failScript = scripted({ type: 'done', exitCode: 1, text: 'ng', sessionId: null });

describe('派单前置探针：冷却到期但通道不可用 ⇒ 先探再派（mission_1798208597515_20）', () => {
  /**
   * 造「unavailable + 冷却已到期」的夹具：429 证据落地 → 心跳连败 3 次（达阈值 ⇒
   * observation=unavailable）。配额冷却走配置档（1s）⇒ 三轮心跳跑完时冷却**已过期**
   * ⇒ 之后下一次 assign 直接触发 `probe_now`（全程不额外推时钟）。
   *
   * fake-timer 纪律（仿既有 e2e）：心跳排期是**真定时器** ⇒ `jest.useFakeTimers()`；
   * `at` 手推与 `advanceTimersByTimeAsync` 必须**同步**推进，心跳回调才会触发。
   */
  const setupUnavailable = (
    scripts: Script[],
    fixture: {
      readonly characters?: CharacterView[];
      readonly detectedAgents?: DetectedAgent[];
    } = {},
  ): {
    harness: Harness;
    logs: string[];
    driveHeartbeats: (rounds: number) => Promise<void>;
    advance: (ms: number) => Promise<void>;
  } => {
    jest.useFakeTimers();
    let at = 5_000_000;
    const logs: string[] = [];
    const harness = makeHarness(scripts, () => at, {
      baseCooldownMs: 1_000,
      // 配额冷却走**配置档**（1s）：429 证据落 cooldownUntil = at+1000 ⇒
      //   三轮短档心跳（~3.5s）跑完时冷却**已过期** ⇒ 后续 assign 直接 probe_now，
      //   **不用推时钟** —— 长跳 advance 会放跑流浪心跳吃掉脚本位（钉③的教训）。
      quotaCooldownMs: 1_000,
      heartbeatBaseIntervalMs: 500, // 短档心跳（500ms 起步翻倍），测试里几拍就到位
      heartbeatMinIntervalMs: 0, // 撤掉 30 秒探测地板，脚本按需消费
    }, { logger: (line) => logs.push(line) });
    if (fixture.characters !== undefined || fixture.detectedAgents !== undefined) {
      harness.store.setState((state) => ({
        ...state,
        ...(fixture.characters !== undefined ? { characters: fixture.characters } : {}),
        ...(fixture.detectedAgents !== undefined ? { detectedAgents: fixture.detectedAgents } : {}),
      }));
    }
    // 心跳排期是**动态**的（连败按档翻倍）⇒ 每轮先读 nextHeartbeatAt 再把时钟推过去。
    const driveHeartbeats = async (rounds: number): Promise<void> => {
      for (let round = 0; round < rounds; round += 1) {
        const nextAt = harness.service.rateLimitSnapshot().channels[0].view.nextHeartbeatAt;
        expect(nextAt).not.toBeNull();
        const jump = (nextAt as number) + 1 - at;
        at = (nextAt as number) + 1;
        await jest.advanceTimersByTimeAsync(jump);
      }
    };
    const advance = async (ms: number): Promise<void> => {
      at += ms;
      await jest.advanceTimersByTimeAsync(ms);
    };
    return { harness, logs, driveHeartbeats, advance };
  };

  test('钉①：冷却期内的派单**零探针**（skip_cooldown ⇒ 探针分支整个不进，走既有快速失败）', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    // 队列只有开闸那一条：之后**不该再有任何业务 spawn**（既有提前探那一路钳尾复用同条脚本）。
    const harness = makeHarness([scripted(quotaError())], now);
    try {
      // 开闸：真实任务撞配额 429 ⇒ failed，证据落地。配额冷却走配置档
      //   （quotaCooldownMs=1000）⇒ cooldownUntil = at + 1000 = 5_001_000；
      //   **本钉全程不推时钟**（at 恒 5_000_000）⇒ 冷却点永远未到 ⇒ decide 必回 skip_cooldown。
      const first = harness.assign('撞 429');
      await tick();
      expect(harness.statusOf(first.id)?.status).toBe('failed');
      expect(realTaskCalls(harness.calls)).toHaveLength(1);

      // 冷却期内第二次派单：decide 必回 skip_cooldown ⇒ **探针分支整个不进**，
      //   走 else 既有路径：被拒任务把心跳提到此刻（提前探，零新增探针 —— 那是证据采集）。
      const second = harness.assign('冷却期内再撞');
      await tick();
      expect(realTaskCalls(harness.calls)).toHaveLength(1); // 零新增业务进程
      expect(
        harness.calls.filter((call) => call.prompt === RATE_LIMIT_HEARTBEAT_PROMPT)
      ).toHaveLength(1); // 前置探针不发（那一路提前探是既有语义，且只有一条）
      expect(harness.statusOf(second.id)?.status).toBe('failed');
      expect(harness.statusOf(second.id)?.output).toContain('等待心跳确认');
    } finally {
      harness.stop();
    }
  });

  test('钉②：qwen 自己的 probe_now 成功只凭 qwen 探针回健康 → 真实任务放行', async () => {
      const qwen = openclawCharacter('ch-qwen-probe', QWEN_MODEL);
      const { harness, driveHeartbeats } = setupUnavailable([
      scripted({ type: 'message', text: 'initial warmup ok' }), // 首单前的 qwen 车道预热
      scripted(quotaError()), // qwen 任务 1：开闸 + 落配额证据
      failScript, // qwen 心跳 ×3：连败达阈值 ⇒ unavailable
      failScript,
      failScript,
      scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }), // ① qwen 派单前置探针：成功
      // ② qwen 真实任务：放行（预热仍新鲜，不再 ping；成功形状 = message + done）。
      scripted({ type: 'message', text: 'formal-ok' }, { type: 'done', exitCode: 0, text: 'done', sessionId: null }),
    ], { characters: [qwen], detectedAgents: [detectedOpenclaw] });
    try {
      const first = harness.assign('qwen 正式任务：撞配额', qwen.id);
      await jest.advanceTimersByTimeAsync(0);
      expect(harness.statusOf(first.id)?.status).toBe('failed');
      const view = () => harness.service.rateLimitSnapshot().channels[0].view;
      expect(view().observation).toBe('degraded');

      await driveHeartbeats(3); // 心跳连败 3 次 ⇒ unavailable（期间只有首单预热 + 首单业务 spawn）
      expect(realTaskCalls(harness.calls)).toHaveLength(2);
      expect(view().observation).toBe('unavailable');
      expect(view().heartbeatFailures).toBe(3);
      expect(view().lastHeartbeatOk).toBe(false);

      // 冷却点（配置档 1s ⇒ 5_001_000）在三轮心跳（at≈5_003_500）里**已过期**
      //   ⇒ 这一次派单触发 probe_now。**不再推时钟**：长跳会放跑流浪心跳吃掉脚本位。
      const probe = harness.assign('qwen 到期试通', qwen.id);
      await jest.advanceTimersByTimeAsync(0);

      // 前三次定时心跳与派单前置探针必须同属发起失败的 qwen 分域。
      expect(harness.calls.slice(2, 5).map((call) => call.options?.model)).toEqual([
        QWEN_MODEL,
        QWEN_MODEL,
        QWEN_MODEL,
      ]);
      // 探针证据已落：观察态回健康、失败清零、闸回 closed —— 随后重问闸 ⇒ 放行。
      expect(view().observation).toBe('healthy');
      expect(view().status).toBe('closed');
      expect(view().heartbeatFailures).toBe(0);
      expect(harness.statusOf(probe.id)?.status).toBe('completed');
      expect(harness.statusOf(probe.id)?.output).toBe('formal-ok');
      expect(harness.calls).toHaveLength(7);
      // spawn 序：0 首次预热 / 1 qwen 任务 / 2-4 qwen 心跳 / 5 前置探针 / 6 正式任务。
      expect(harness.calls[5].prompt).toBe(RATE_LIMIT_HEARTBEAT_PROMPT);
      expect(harness.calls[5].options?.timeoutMs).toBe(RATE_LIMIT_PROBE_DEFAULT_TIMEOUT_MS);
      expect(harness.calls[5].options?.model).toBe(QWEN_MODEL);
      expect(harness.calls[6].prompt).toContain('qwen 到期试通');
      expect(harness.calls[6].options?.model).toBe(QWEN_MODEL);
    } finally {
      harness.stop();
      jest.useRealTimers();
    }
  });

  test('钉③：无模型角色的 probe_now 失败 ⇒ 不传 model，任务留延后档且真实任务零 spawn', async () => {
      const { harness, logs, driveHeartbeats } = setupUnavailable([
      scripted(quotaError()), // 任务 0：开闸
      failScript, // 心跳 ×3 ⇒ unavailable
      failScript,
      failScript, // ① 派单前置探针：exit 1 ⇒ defer（钳尾 ⇒ 后续任何复用也都是败）
    ]);
    try {
      const first = harness.assign('正式任务：撞配额');
      await jest.advanceTimersByTimeAsync(0);
      expect(harness.statusOf(first.id)?.status).toBe('failed');

      await driveHeartbeats(3);
      expect(
        harness.service.rateLimitSnapshot().channels[0].view.observation
      ).toBe('unavailable');
      const cooldownBefore =
        harness.service.rateLimitSnapshot().channels[0].view.cooldownUntil;

      // 冷却点（配置档 1s）在三轮心跳里**已过期** ⇒ 这一次派单触发 probe_now
      //   （不推时钟 —— 长跳会放跑流浪心跳吃掉脚本位，预算全乱）。
      const probe = harness.assign('到期试通');
      await jest.advanceTimersByTimeAsync(0);

      // 死因链透传：defer 分支 yield error{rate_limited, message=probe_failed:…} ⇒
      //   taskErrorText 对 rate_limited 的 message 原样转出口（packages/task-engine 一字不改）。
      const status = harness.statusOf(probe.id);
      expect(status?.status).toBe('failed');
      expect(status?.output.startsWith('CLI 触发上游限流：')).toBe(true);
      expect(status?.output).toContain('probe_failed:');
      expect(status?.output).toContain('前置探针失败');
      expect(harness.calls[4].prompt).toBe(RATE_LIMIT_HEARTBEAT_PROMPT);
      expect(harness.calls[4].options).not.toHaveProperty('model');
      expect(logs.some((line) =>
        line.includes('派单前置探针失败') && line.includes('model=default') && line.includes(`任务=${probe.id}`)
      )).toBe(true);
      expect(realTaskCalls(harness.calls)).toHaveLength(1); // **零业务 spawn**（探针不是业务进程）
      // 证据已落：失败计数 3 → 4（探针证据与心跳证据同权）；**冷却点不动** ——
      //   顺延只写在拒派事件里，冷却点仍只由上游证据推动（mission_1797712759344_10 纪律）。
      const after = harness.service.rateLimitSnapshot().channels[0].view;
      expect(after.heartbeatFailures).toBe(4);
      expect(after.observation).not.toBe('healthy');
      expect(after.cooldownUntil).toBe(cooldownBefore);
      // 会话留痕：这条任务没开工 ⇒ 有「未拉起进程」、无「执行开始」，死因进 detail。
      const steps = harness.sessionEvents.filter((event) => event.type === 'step');
      const fastFails = steps.filter(
        (event) => event.payload.label === '未拉起进程（熔断快速失败）',
      );
      expect(fastFails.length).toBeGreaterThanOrEqual(1);
      expect(fastFails[fastFails.length - 1].payload.detail).toContain('probe_failed:');
      // 「没开工」由 realTaskCalls===1（全场只有首单那一路业务进程）证明；
      // step 载荷不带 taskId（session 域口径），首单的「执行开始」理应存在，不在此断言。
    } finally {
      harness.stop();
      jest.useRealTimers();
    }
  });

  test('真实历史重放：前置探针墙钟 timeout 不得继承旧配额失败，仍顺延且零业务 spawn', async () => {
    const timeoutMessage = '墙钟超时，已终止进程（合同 timeout-ms=60000，实际存活 60061ms）';
    const { harness, logs, driveHeartbeats } = setupUnavailable([
      scripted(quotaError()),
      failScript,
      failScript,
      failScript,
      failScript,
      scripted({ type: 'error', code: 'timeout', message: timeoutMessage }),
    ]);
    try {
      const first = harness.assign('真实历史：先撞配额');
      await jest.advanceTimersByTimeAsync(0);
      expect(harness.statusOf(first.id)?.status).toBe('failed');

      await driveHeartbeats(4);
      const before = harness.service.rateLimitSnapshot().channels[0].view;
      expect(before.observation).toBe('unavailable');
      expect(before.heartbeatFailures).toBe(4);
      const rateLimitEvidenceBefore = harness.sessionEvents.filter(
        (event) => event.type === 'step' && event.payload.label === SESSION_RATE_LIMIT_EVIDENCE_STEP_LABEL
      ).length;

      const timedOut = harness.assign('真实历史：探针墙钟超时');
      await jest.advanceTimersByTimeAsync(0);

      const status = harness.statusOf(timedOut.id);
      expect(status?.status).toBe('failed');
      expect(status?.output).toContain(`probe_failed:timeout: ${timeoutMessage}`);
      expect(harness.sessionEvents.filter(
        (event) => event.type === 'step' && event.payload.label === SESSION_RATE_LIMIT_EVIDENCE_STEP_LABEL
      ).slice(rateLimitEvidenceBefore)).toEqual([]);
      expect(harness.transportErrors.at(-1)).toEqual({ kind: 'claude-code', code: 'timeout' });
      expect(status?.output).not.toContain('CLI 触发上游限流');
      expect(taskFailureCode({ status: 'failed', output: status?.output ?? '' })).toBe('timeout');
      expect(realTaskCalls(harness.calls)).toHaveLength(1);
      expect(harness.calls[5]).toMatchObject({
        prompt: RATE_LIMIT_HEARTBEAT_PROMPT,
        options: { timeoutMs: RATE_LIMIT_PROBE_DEFAULT_TIMEOUT_MS },
      });
      expect(logs.some((line) =>
        line.includes('派单前置探针失败') &&
        line.includes('死因=probe_failed:timeout:') &&
        line.includes('顺延=960000ms') &&
        line.includes(`任务=${timedOut.id}`)
      )).toBe(true);
      expect(logs.some((line) =>
        line.includes('前置探针证据结算') &&
        line.includes('结果=failed') &&
        line.includes('生效=是') &&
        line.includes(`任务=${timedOut.id}`)
      )).toBe(true);
      const after = harness.service.rateLimitSnapshot().channels[0].view;
      expect(after.heartbeatFailures).toBe(5);
      expect(after.cooldownUntil).toBe(before.cooldownUntil);
      const steps = harness.sessionEvents.filter((event) => event.type === 'step');
      const fastFail = steps.filter(
        (event) => event.payload.label === '未拉起进程（熔断快速失败）'
      ).at(-1);
      expect(fastFail?.payload.detail).toContain(`probe_failed:timeout: ${timeoutMessage}`);
    } finally {
      harness.stop();
      jest.useRealTimers();
    }
  });

  test('钉④：probe_busy 决策不发前置探针（单飞纪律：试通位被占 ⇒ 原地等，零新增 spawn）', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const probe = gated();
    const harness = makeHarness(
      [
        scripted(RATE_LIMIT_EVENT),
        probe.script, // half-open 试通（挂起中 ⇒ 试通位被占）
        scripted({ type: 'done', exitCode: 0, text: 'ok', sessionId: null }), // 等待路恢复后续跑
      ],
      now,
    );
    try {
      const first = harness.assign('跑一个');
      await tick();
      expect(harness.statusOf(first.id)?.status).toBe('failed');

      // 冷却到期 → half-open：ch-1 试通挂起中。
      at += 2_000;
      const probing = harness.assign('试通一下');
      await tick();
      await probe.entered;
      expect(harness.calls).toHaveLength(2);

      // 同 kind 并发（ch-2）撞 probe_busy：waitForProbeSlot ⇒ 原地等；前置门回 skip ⇒
      //   **零新增 spawn**（探针绝不另发 —— 否则破坏单飞、变探针自旋）。
      const concurrent = harness.assign('插队', 'ch-2');
      await tick();
      expect(harness.calls).toHaveLength(2);
      expect(harness.statusOf(concurrent.id)?.status).toBe('running');

      // 试通成功 → 通道恢复 → 等待路自动续跑（既有语义，逐字未动）。
      probe.release();
      for (let i = 0; i < 20 && harness.statusOf(concurrent.id)?.status !== 'completed'; i += 1) {
        await tick();
      }
      expect(harness.statusOf(concurrent.id)?.status).toBe('completed');
      // 等待路拿到准入后**自己拉起业务进程**（既有语义）⇒ 全程三路：
      //   撞 429 的首发 + 占住试通位的 ch-1 + 恢复后续跑的 ch-2。
      expect(realTaskCalls(harness.calls)).toHaveLength(3);
    } finally {
      harness.stop();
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
