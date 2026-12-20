/**
 * 单测：**瞬时过载（503）的任务级有界退避重试**（@since task_1797546021157_1 · 2026-12-18 事故）。
 *
 * 事故：五条任务因上游瞬时过载**立即 failed**、编组被连坐 cancelled，且**没有任何退避**。
 * 本单补的是**任务级**退避：任务**保持 running**、按有界指数退避 + 抖动等一会儿，
 * **重拉同一任务轮**（不是新任务、不是新会话）；预算不够 / 次数用尽才按既有路径 failed。
 *
 * 覆盖（合同「交付 B / C」）：
 *   1. 退避序列与封顶（纯函数 `planTransientOverloadBackoff`）：初始 2s、倍率 2、封顶 60s、抖动 ±20%；
 *   2. `retryAfterMs` 优先采纳（同样受 60s 封顶）；
 *   3. 退避期间任务**保持 running**（不释放 busy、不泵下一条）；
 *   4. 预算耗尽 ⇒ failed，失败原因带**累计证据**（第几次、共等多久、上游原文摘录）；
 *   5. 熔断闸**快速失败**路径同样走退避（不碰真实 transport）；
 *   6. 永久错误（配额耗尽 / 非限流码）**一律不重试**。
 */

import { resetBus } from '../../core/bus';
import { createSessionManager, type SessionEvent } from '../../core/session';
import { createTaskManager } from '../../core/task';
import { createStore, type CoreStore } from '../../core/store';
import type { CharacterView, DetectedAgent } from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  RATE_LIMIT_HEARTBEAT_PROMPT,
  createTaskService,
  planTransientOverloadBackoff,
  TRANSIENT_OVERLOAD_BACKOFF_BASE_MS,
  TRANSIENT_OVERLOAD_BACKOFF_MAX_WAIT_MS,
  TRANSIENT_OVERLOAD_MAX_RETRIES,
  type TaskTransportFactory,
} from '../services/task-service';

// ============================================================================
// 夹具
// ============================================================================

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

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/** 真机事故原文（2026-12-18）：上游瞬时过载 + 503。 */
const OVERLOAD_TEXT = 'The AI service is temporarily overloaded | 503';

/** 瞬时过载事件（分类 = transient ⇒ 走退避重试）。 */
const TRANSIENT_OVERLOAD: TransportEvent = {
  type: 'error',
  message: OVERLOAD_TEXT,
  code: 'rate_limited',
  rateLimitKind: 'transient',
  evidence: OVERLOAD_TEXT,
};

/** 配额耗尽事件（分类 = quota_exhausted ⇒ **不重试**）。 */
const QUOTA_EXHAUSTED: TransportEvent = {
  type: 'error',
  message: '429 已达到 Token Plan 用量上限',
  code: 'rate_limited',
  rateLimitKind: 'quota_exhausted',
  evidence: '429 已达到 Token Plan 用量上限 (2056)',
};

/** 跑完的一轮（成功）。 */
const SUCCESS: readonly TransportEvent[] = [
  { type: 'message', text: '干完了' },
  { type: 'done', exitCode: 0, text: 'ok', sessionId: 'cli-1' },
];

/** 可手动放行的等待闸（测试要看住「等待期间任务保持 running」）。 */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolveInner: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    resolveInner = resolve;
  });
  return { promise, resolve: () => resolveInner() };
}

interface HarnessOptions {
  /** 每次 spawn 依次吐的脚本。 */
  readonly scripts: readonly (readonly TransportEvent[])[];
  /** 服务级硬超时（毫秒）—— 退避等待计入这份预算。 */
  readonly timeoutMs?: number;
  /** 退避初始等待（毫秒）；缺省 = 合同口径（2s）。 */
  readonly baseMs?: number;
  /** 单次等待封顶（毫秒）；缺省 = 合同口径（60s）。 */
  readonly maxWaitMs?: number;
  /** 等待实现；缺省 = 立刻返回（虚拟等待）。 */
  readonly sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<boolean>;
  /** 熔断冷却基数（毫秒）；缺省 0 ⇒ 第二次尝试直接放行（隔离退避环与熔断闸）。 */
  readonly baseCooldownMs?: number;
}

interface Harness {
  readonly sessionEvents: SessionEvent[];
  /** 真实 transport 的 spawn 次数（熔断快速失败**不**计入）。 */
  readonly spawns: number;
  /** 心跳探针的 spawn 次数（提前探 probe）—— 与正式任务分开数（R7a-R2 分账口径）。 */
  readonly heartbeatProbeCalls: number;
  /** 每次退避实际等待的毫秒（虚拟）。 */
  readonly waits: number[];
  assign(prompt: string): { readonly id: string };
  statusOf(taskId: string): { readonly status: string; readonly output: string } | null;
  stepsOf(): readonly { label: string; detail: string }[];
}

let idSeq = 0;
const stops: Array<() => void> = [];

function makeHarness(options: HarnessOptions): Harness {
  resetBus();
  idSeq = 0;
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    // 时钟用真时钟：退避预算的锚点是 task.startedAt（core 状态面），假时钟会把预算算到过去。
    now: () => Date.now(),
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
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
  let spawns = 0;
  let heartbeatProbeCalls = 0;
  let scriptIndex = 0;
  const waits: number[] = [];
  const factory: TaskTransportFactory = () => ({
    spawn: (_prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      // 心跳探针与正式任务走同一个 transport 口，按口令分账（observability/persist 测试同款）。
      if (_prompt === RATE_LIMIT_HEARTBEAT_PROMPT) {
        heartbeatProbeCalls += 1;
      } else {
        spawns += 1;
      }
      const script = options.scripts[Math.min(scriptIndex, options.scripts.length - 1)];
      scriptIndex += 1;
      const run = async function* (): AsyncGenerator<TransportEvent> {
        for (const event of script) yield event;
      };
      return { [Symbol.asyncIterator]: () => run() };
    },
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    sessions,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    transientOverloadRetry: {
      ...(options.baseMs !== undefined ? { baseMs: options.baseMs } : {}),
      ...(options.maxWaitMs !== undefined ? { maxWaitMs: options.maxWaitMs } : {}),
      random: () => 0.5, // 抖动取中点 ⇒ 等待 = 名义值（单测可钉）
      sleep:
        options.sleep ??
        (async (ms: number): Promise<boolean> => {
          waits.push(ms);
          return true;
        }),
    },
    // 熔断：冷却基数缺省 0 ⇒ 过载结算后下一次尝试直接放行（把退避环与熔断闸隔开测）；
    //   给了冷却基数 ⇒ 时钟冻结 ⇒ 闸永远开着（快速失败路径专用）。
    //   ⚠️ 不传 maxCooldownMs：它同时是**配额探针**退避的封顶 ⇒ 传 0 会让探针立即反复打真实 transport。
    rateLimitBreaker: {
      baseCooldownMs: options.baseCooldownMs ?? 0,
      ...(options.baseCooldownMs ? { now: () => 5_000_000 } : {}),
    },
  });
  stops.push(service.start());
  return {
    sessionEvents,
    get spawns() {
      return spawns;
    },
    get heartbeatProbeCalls() {
      return heartbeatProbeCalls;
    },
    waits,
    assign: (prompt) => {
      const task = manager.assignTask({ characterId: character.id, prompt });
      if (!task) throw new Error('派单失败');
      return { id: task.id };
    },
    statusOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output } : null;
    },
    stepsOf: () =>
      sessionEvents
        .filter((event) => event.type === 'step')
        .map((event) => event.payload as { label?: string; detail?: string })
        .filter((payload) => payload.label !== undefined)
        .map((payload) => ({ label: payload.label ?? '', detail: payload.detail ?? '' })),
  };
}

/** 等任务落终态（超时抛错）。 */
async function waitForTerminal(harness: Harness, taskId: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = harness.statusOf(taskId)?.status;
    if (status === 'failed' || status === 'completed' || status === 'cancelled') return;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待任务终态超时');
}

beforeEach(() => {
  stops.length = 0;
  resetBus();
});

afterEach(() => {
  stops.forEach((stop) => stop());
  stops.length = 0;
});

// ============================================================================
// 1. 退避序列与封顶（纯计算）
// ============================================================================

describe('退避序列与封顶（纯计算）', () => {
  test('初始 2s、倍率 2、单次封顶 60s（attempt 1–6）', () => {
    const waits = [1, 2, 3, 4, 5, 6].map((attempt) =>
      planTransientOverloadBackoff({ attempt, random: 0.5 }).waitMs
    );
    expect(waits).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000]);
    expect(TRANSIENT_OVERLOAD_BACKOFF_BASE_MS).toBe(2_000);
    expect(TRANSIENT_OVERLOAD_BACKOFF_MAX_WAIT_MS).toBe(60_000);
  });

  test('抖动 ±20%：random=0 ⇒ −20%，random=1 ⇒ +20%（中点 = 名义值）', () => {
    expect(planTransientOverloadBackoff({ attempt: 1, random: 0 }).waitMs).toBe(1_600);
    expect(planTransientOverloadBackoff({ attempt: 1, random: 0.5 }).waitMs).toBe(2_000);
    expect(planTransientOverloadBackoff({ attempt: 1, random: 1 }).waitMs).toBe(2_400);
  });

  test('retryAfterMs 优先采纳（同样受 60s 封顶）', () => {
    expect(planTransientOverloadBackoff({ attempt: 1, retryAfterMs: 4_137 })).toEqual({
      waitMs: 4_137,
      source: 'upstream_retry_after',
    });
    expect(planTransientOverloadBackoff({ attempt: 1, retryAfterMs: 120_000 }).waitMs).toBe(60_000);
  });

  test('重试次数上限 = 5', () => {
    expect(TRANSIENT_OVERLOAD_MAX_RETRIES).toBe(5);
  });
});

// ============================================================================
// 2. 任务级：瞬时过载 ⇒ 退避 ⇒ 重拉同一任务轮 ⇒ 成功
// ============================================================================

describe('任务级退避：瞬时过载 ⇒ 重拉同一任务轮', () => {
  test('第一次瞬时过载、第二次成功 ⇒ 任务 completed，真实 transport 拉起两次', async () => {
    const harness = makeHarness({ scripts: [[TRANSIENT_OVERLOAD], SUCCESS], baseMs: 1 });
    const task = harness.assign('跑一个');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('completed');
    expect(harness.spawns).toBe(2);
    // 退避留痕：会话里有一条「瞬时503退避」。
    const retrySteps = harness.stepsOf().filter((step) => step.label === '瞬时503退避');
    expect(retrySteps).toHaveLength(1);
    expect(retrySteps[0].detail).toBe('第1次，等1ms后重试');
    expect(harness.waits).toEqual([1]);
  });

  test('退避期间任务**保持 running**（不释放 busy、不判死）', async () => {
    const gate = deferred();
    const started = deferred();
    const waits: number[] = [];
    const harness = makeHarness({
      scripts: [[TRANSIENT_OVERLOAD], SUCCESS],
      baseMs: 1,
      sleep: async (ms: number): Promise<boolean> => {
        waits.push(ms);
        started.resolve();
        await gate.promise;
        return true;
      },
    });
    const task = harness.assign('跑一个');
    await started.promise;

    // 等待期间：任务仍在 running（没有 failTask、没有 completeTask）。
    expect(harness.statusOf(task.id)?.status).toBe('running');
    expect(harness.spawns).toBe(1);

    gate.resolve();
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('completed');
    expect(harness.spawns).toBe(2);
    expect(waits).toEqual([1]);
  });
});

// ============================================================================
// 3. 预算耗尽 ⇒ failed + 累计证据
// ============================================================================

describe('预算耗尽：按既有失败路径收尾，失败原因带累计证据', () => {
  test('超时预算不够下一次等待 ⇒ 立即 failed（第几次、共等多久、上游原文）', async () => {
    const harness = makeHarness({
      scripts: [[TRANSIENT_OVERLOAD]],
      // 硬超时 50ms ⇒ 预算远小于一次退避等待（60s）⇒ 预算不足。
      timeoutMs: 50,
      baseMs: 60_000,
    });
    const task = harness.assign('跑一个');
    await waitForTerminal(harness, task.id);

    const status = harness.statusOf(task.id);
    expect(status?.status).toBe('failed');
    // 失败原因带累计证据。
    expect(status?.output).toContain('瞬时503退避耗尽');
    expect(status?.output).toContain('第1次尝试');
    expect(status?.output).toContain('累计等待0ms');
    // 上游原文摘录也在失败原因里（既有「上游原文：」行）。
    expect(status?.output).toContain('上游原文：');
    expect(status?.output).toContain(OVERLOAD_TEXT);
    // 只试了一次（预算不足 ⇒ 没有第二次尝试）。
    expect(harness.spawns).toBe(1);
    expect(harness.waits).toEqual([]);
  });
});

// ============================================================================
// 4. 熔断闸快速失败路径同样走退避
// ============================================================================

describe('熔断快速失败：同样走退避（不碰真实 transport）', () => {
  test('过载结算开闸 ⇒ 后续尝试全是快速失败 ⇒ 退避到次数上限 ⇒ failed', async () => {
    const harness = makeHarness({
      scripts: [[TRANSIENT_OVERLOAD]],
      baseMs: 1,
      // 冷却 1000ms 且时钟冻结 ⇒ 闸永远开着 ⇒ 每次重试都是快速失败。
      baseCooldownMs: 1_000,
    });
    const task = harness.assign('跑一个');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('failed');
    // 真实 transport 只被拉起过**一次**（重试全走快速失败路径）。
    expect(harness.spawns).toBe(1);
    // 退避次数 = 上限 5 次。
    expect(harness.waits).toHaveLength(TRANSIENT_OVERLOAD_MAX_RETRIES);
    const retrySteps = harness.stepsOf().filter((step) => step.label === '瞬时503退避');
    expect(retrySteps).toHaveLength(TRANSIENT_OVERLOAD_MAX_RETRIES);
    // 第 1 次退避：上游/真实进程没给 retryAfterMs ⇒ 走本地退避（1ms）。
    expect(retrySteps[0].detail).toBe('第1次，等1ms后重试');
    // 第 2 次退避：熔断快速失败带 retryAfterMs = min(冷却剩余, 心跳相位)
    //   （@since mission_1797720454678_8）= min(1000, 900000) = 1000 ⇒ **优先采纳**。
    expect(retrySteps[1].detail).toBe('第2次，等1000ms后重试');
    // 第 3 次起走本地退避（4/8/16）：被拒时**提前探**已把心跳相位拉到「此刻」
    //   ⇒ retryAfterMs = max(0, min(1000, 0)) = 0，planner 只采纳 >0 的上游建议
    //   ⇒ 回落本地退避（次数上限 5 依旧封顶；探针本体在宏任务里才跑，且已按口令分账）。
    expect(retrySteps[2].detail).toBe('第3次，等4ms后重试');
    expect(harness.waits).toEqual([1, 1000, 4, 8, 16]);
    const output = harness.statusOf(task.id)?.output ?? '';
    expect(output).toContain('瞬时503退避耗尽（次数上限）');
    expect(output).toContain(`第${TRANSIENT_OVERLOAD_MAX_RETRIES + 1}次尝试`);
    expect(output).toContain('累计等待1029ms');
  });
});

// ============================================================================
// 5. 永久错误不重试
// ============================================================================

describe('不吞真错误：永久错误一律不重试', () => {
  test('配额耗尽（quota_exhausted）⇒ 立即 failed，真实 transport 只拉起一次', async () => {
    const harness = makeHarness({ scripts: [[QUOTA_EXHAUSTED]], baseMs: 1 });
    const task = harness.assign('跑一个');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('failed');
    expect(harness.spawns).toBe(1);
    expect(harness.waits).toEqual([]);
    expect(harness.stepsOf().filter((step) => step.label === '瞬时503退避')).toHaveLength(0);
  });

  test('非限流错误码（cli_error）⇒ 立即 failed，不重试', async () => {
    const harness = makeHarness({
      scripts: [[{ type: 'error', message: 'boom', code: 'cli_error' }]],
      baseMs: 1,
    });
    const task = harness.assign('跑一个');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('failed');
    expect(harness.spawns).toBe(1);
    expect(harness.waits).toEqual([]);
  });
});
