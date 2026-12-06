/**
 * 单测：CLI 上游限流（429）熔断与 half-open 恢复（task_246）。
 *
 * 覆盖三块（对应事故链）：
 *   1. **分类** —— claude adapter 把三种真机 429 形状统一认成 error{code:'rate_limited'}；
 *      普通正文里的「429 suites」（测试计数）**不得**误判；
 *   2. **runtime** —— 收到结构化 429 **立刻 killTree**（不让 CLI 跑完剩余重试），
 *      终局只有一个失败语义（不补 done / 不补 error，非 0 退出不改写分类）；
 *   3. **熔断** —— task-service 的按 kind 共享闸：冷却期内同 kind 的新任务
 *      **不创建 CLI 进程**就快速失败；冷却后 half-open 只放一路；done 后恢复；
 *      再次 429 退避有界增长（可控时钟，**不真睡**）。
 */

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
} from '../../core/types';
import { createClaudeAdapter, createCliTransport } from '../services/cli-transport';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  createRateLimitBreaker,
  createTaskService,
  type RateLimitBreakerOptions,
  type TaskPersistRecord,
  type TaskTransportFactory,
} from '../services/task-service';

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
    expect(second.message).toContain('限流');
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
  readonly store: CoreStore;
  /** 真实 transport 的 spawn 次数（熔断快速失败**不**计入 —— 那是关键断言点）。 */
  readonly calls: SpawnRecord[];
  readonly settled: TaskPersistRecord[];
  assign(prompt: string, characterId?: string): CharacterTask;
  statusOf(taskId: string): { status: string; output: string } | null;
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

function makeHarness(scripts: Script[], now: () => number): Harness {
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
  let index = 0;
  const factory: TaskTransportFactory = (_kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, options });
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      return script();
    },
  });
  const settled: TaskPersistRecord[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: () => { /* 落库不观测 */ },
    onTaskSettled: (record) => settled.push(record),
    rateLimitBreaker: { now, baseCooldownMs: 1_000, maxCooldownMs: 8_000 },
  });
  service.start();

  return {
    manager,
    store,
    calls,
    settled,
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

/** 挂起脚本：进入即挂起，等 release 才吐 done（用来造「同 kind 并发」窗口）。 */
function gated(): { script: Script; entered: Promise<void>; release: () => void } {
  let resolveEntered = (): void => { /* 占位 */ };
  const entered = new Promise<void>((resolve) => { resolveEntered = resolve; });
  let resolveRelease = (): void => { /* 占位 */ };
  const released = new Promise<void>((resolve) => { resolveRelease = resolve; });
  const script: Script = async function* script(): AsyncGenerator<TransportEvent> {
    resolveEntered();
    await released;
    yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
  };
  return { script, entered, release: () => resolveRelease() };
}

describe('task-service：按 kind 共享的限流熔断（task_246）', () => {
  test('首个 429 → 当前任务 failed；冷却期内同 kind 任务不创建 CLI 进程', async () => {
    const at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness([scripted(RATE_LIMIT_EVENT)], now);

    // ① 第一条任务：真实 transport 撞 429 → 任务 failed。
    const first = harness.assign('跑一个');
    await tick();
    expect(harness.calls).toHaveLength(1);
    expect(harness.statusOf(first.id)?.status).toBe('failed');
    expect(harness.statusOf(first.id)?.output).toContain('限流');

    // ② 冷却期内：同 kind 的第二条任务 —— 快速失败，**不新增真实 spawn**。
    const second = harness.assign('再跑一个');
    await tick();
    expect(harness.calls).toHaveLength(1); // ← 没有第二个 CLI 进程
    expect(harness.statusOf(second.id)?.status).toBe('failed');
    expect(harness.statusOf(second.id)?.output).toContain('熔断');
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

    // ③ 同 kind 的并发另一路（ch-2）：half-open 名额已占 → 快速失败，不创建进程。
    const concurrent = harness.assign('插队', 'ch-2');
    await tick();
    expect(harness.calls).toHaveLength(2);
    expect(harness.statusOf(concurrent.id)?.status).toBe('failed');
    expect(harness.statusOf(concurrent.id)?.output).toContain('试通');

    // ④ 试通成功 → 通道恢复（closed）。
    probe.release();
    await tick();
    expect(harness.statusOf(probing.id)?.status).toBe('completed');

    // ⑤ 恢复后：同 kind 的新任务正常拉起 CLI。
    const after = harness.assign('恢复后再跑');
    await tick();
    expect(harness.calls).toHaveLength(3);
    expect(harness.statusOf(after.id)?.status).toBe('completed');
  });

  test('试通又撞 429：退避增长（冷却变长），仍不创建额外进程', async () => {
    let at = 5_000_000;
    const now = (): number => at;
    const harness = makeHarness([scripted(RATE_LIMIT_EVENT)], now);

    // ① 第一次 429 → 冷却 1s。
    const first = harness.assign('跑一个');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // ② 冷却到期 → 试通又 429 → 退避到 4s（base 1s × 倍数 4）。
    at += 1_500;
    const probe = harness.assign('试通');
    await tick();
    expect(harness.calls).toHaveLength(2);
    expect(harness.statusOf(probe.id)?.status).toBe('failed');

    // ③ 退避期内（1.5s < 4s）：新任务快速失败，不创建进程。
    at += 1_500;
    const blocked = harness.assign('再撞一次');
    await tick();
    expect(harness.calls).toHaveLength(2);
    expect(harness.statusOf(blocked.id)?.status).toBe('failed');
    expect(harness.statusOf(blocked.id)?.output).toContain('熔断');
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
