/**
 * 单测：**限流留证完整 + 熔断快速失败留痕**（@since task_1797157995870_15）。
 *
 * 真机事故（2026-12-07 12:27–12:28，专用实例）：
 *   ① 限流失败的 session.log 里「上游限流」step 的 detail **恰好 200 字符** ——
 *      JSON 在 message 中途被截断，evidence 整段丢失（事后分不出普通限流 vs 配额耗尽）；
 *      失败原因里的「上游原文：」行同样被截断（只剩半句上游原话）。
 *   ② 熔断快速失败的任务 session.log 仍记「执行开始 agent=kimi」——
 *      进程**根本没拉起**，日志却写着开了工 ⇒ 事后读会话会误判「这单跑过」。
 *
 * 本文件钉住三件事：
 *   1. 限流留证 step 的 detail 是**完整 JSON**（含 evidence），失败原因带得上「上游原文：」整行；
 *   2. 熔断快速失败的任务**没有**「执行开始」，而是「未拉起进程（熔断快速失败）」；
 *   3. 真实 spawn 的任务**照旧**有「执行开始」（既有行为不变）。
 */

import { resetBus } from '../../core/bus';
import { createSessionManager, type SessionEvent } from '../../core/session';
import { createTaskManager } from '../../core/task';
import { createStore, type CoreStore } from '../../core/store';
import type { CharacterView, DetectedAgent } from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import { createTaskService, type TaskTransportFactory } from '../services/task-service';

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

/** 同 kind 的第二个角色（每角色并发 1 —— 两条任务要串行跑就得换角色）。 */
const sibling: CharacterView = { ...character, id: 'ch-2', name: '贝塔' };

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/** 一条**够长**的上游原文摘录（真机口径 ≤ 500 字符；这里更长 ⇒ 200 的口径必截断）。 */
const LONG_EVIDENCE = JSON.stringify({
  status: 429,
  type: 'error',
  error: {
    type: 'rate_limit_error',
    message: `已达成 Token Plan 用量上限：${'上游限流原文摘录'.repeat(20)}`,
  },
});

/** 带上游原文的限流事件（分类 = 配额耗尽）。 */
const RATE_LIMIT_WITH_LONG_EVIDENCE: TransportEvent = {
  type: 'error',
  message: '429 已达到 Token Plan 用量上限',
  code: 'rate_limited',
  rateLimitKind: 'quota_exhausted',
  retryAfterMs: 1_800_000,
  evidence: LONG_EVIDENCE,
};

interface Harness {
  readonly store: CoreStore;
  /** 会话事件信封（session.log 的内容就是它们逐行 JSON）。 */
  readonly sessionEvents: SessionEvent[];
  /** 真实 transport 的 spawn 次数（熔断快速失败**不**计入 —— 那是关键断言点）。 */
  readonly spawns: number;
  assign(prompt: string, characterId?: string): { readonly id: string };
  statusOf(taskId: string): { readonly status: string; readonly output: string } | null;
}

let idSeq = 0;
const stops: Array<() => void> = [];

/** 打桩 transport：按脚本吐事件（每个角色一条脚本 ⇒ 用 scripts 数组按调用次序取）。 */
function makeHarness(scripts: readonly (readonly TransportEvent[])[]): Harness {
  resetBus();
  idSeq = 0;
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character, sibling],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => 1234,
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
  let scriptIndex = 0;
  const factory: TaskTransportFactory = () => ({
    spawn: (_prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      spawns += 1;
      const script = scripts[Math.min(scriptIndex, scripts.length - 1)];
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
    // 时钟钉死：冷却永不过期 ⇒ 第二条任务必然撞熔断快速失败。
    rateLimitBreaker: { now: () => 5_000_000, baseCooldownMs: 1_000, maxCooldownMs: 8_000 },
  });
  stops.push(service.start());
  return {
    store,
    sessionEvents,
    get spawns() {
      return spawns;
    },
    assign: (prompt, characterId = 'ch-1') => {
      const task = manager.assignTask({ characterId, prompt });
      if (!task) throw new Error('派单失败');
      return { id: task.id };
    },
    statusOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output } : null;
    },
  };
}

/** 让事件循环跑几拍（执行环是 fire-and-forget 的 async 链）。 */
async function tick(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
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
// 用例
// ============================================================================

describe('限流留证：session.log 里那条结构化留证是**完整 JSON**', () => {
  test('「上游限流」step 的 detail 可 JSON.parse、evidence 完整；failed 原因带得上「上游原文：」整行', async () => {
    const harness = makeHarness([[RATE_LIMIT_WITH_LONG_EVIDENCE]]);
    const task = harness.assign('跑一个');
    await tick();

    expect(harness.statusOf(task.id)?.status).toBe('failed');

    // ① 结构化留证 step：detail 是完整 JSON（此前被 200 拦腰截断 ⇒ evidence 全丢）。
    const evidenceStep = harness.sessionEvents.find(
      (event) => event.type === 'step' && (event.payload as { detail?: string }).detail?.includes('"kind"'),
    );
    expect(evidenceStep).toBeDefined();
    const detail = (evidenceStep?.payload as { detail?: string }).detail ?? '';
    const parsed = JSON.parse(detail) as Record<string, unknown>;
    expect(parsed.kind).toBe('quota_exhausted');
    expect(parsed.retryAfterMs).toBe(1_800_000);
    expect(parsed.evidence).toBe(LONG_EVIDENCE);

    // ② 失败事件：reason 带得上「上游原文：」**整行**（此前被 200 截断成半句）。
    const failed = harness.sessionEvents.find((event) => event.type === 'failed');
    const reason = (failed?.payload as { reason?: string }).reason ?? '';
    expect(reason).toContain('上游原文：');
    expect(reason).toContain('已达成 Token Plan 用量上限');
    expect(reason).toContain(LONG_EVIDENCE);
  });

  test('任务输出（第一句 + 上游原文行）逐字不变 —— 留证修复不改读口口径', async () => {
    const harness = makeHarness([[RATE_LIMIT_WITH_LONG_EVIDENCE]]);
    const task = harness.assign('跑一个');
    await tick();

    const output = harness.statusOf(task.id)?.output ?? '';
    expect(output.startsWith('CLI 触发上游限流：')).toBe(true);
    expect(output).toContain('上游原文：');
    expect(output).toContain(LONG_EVIDENCE);
  });
});

describe('熔断快速失败：会话里**不记**「执行开始」', () => {
  test('第二条任务撞冷却 ⇒ 没有「执行开始」，有「未拉起进程（熔断快速失败）」；真实 transport 零 spawn', async () => {
    const harness = makeHarness([[RATE_LIMIT_WITH_LONG_EVIDENCE]]);
    const first = harness.assign('第一条撞 429');
    await tick();
    expect(harness.statusOf(first.id)?.status).toBe('failed');

    // 第二条：同 kind ⇒ 冷却期内 ⇒ 熔断快速失败（进程压根没拉起）。
    const second = harness.assign('第二条撞冷却', 'ch-2');
    await tick();
    expect(harness.statusOf(second.id)?.status).toBe('failed');

    // 真实 transport 只被第一条任务拉起过（快速失败**不**碰真实 transport）；
    // 多出的那一路是心跳探针（被拒任务把下一次心跳提前到此刻，属证据采集）。
    expect(harness.spawns).toBe(2);

    const labels = harness.sessionEvents
      .filter((event) => event.type === 'step')
      .map((event) => (event.payload as { label?: string }).label);
    // 快速失败那条任务：不记「执行开始」；如实记「未拉起进程（熔断快速失败）」。
    expect(labels).toContain('未拉起进程（熔断快速失败）');
    expect(labels.filter((label) => label === '执行开始').length).toBe(1); // 只有第一条真跑了
  });
});

describe('真实 spawn：既有行为不变', () => {
  test('正常跑完的任务仍有「执行开始」（agent=kind）', async () => {
    const harness = makeHarness([[
      { type: 'message', text: '干完了' },
      { type: 'done', exitCode: 0, text: 'ok', sessionId: 'cli-1' },
    ]]);
    const task = harness.assign('跑一个');
    await tick();

    expect(harness.statusOf(task.id)?.status).toBe('completed');
    const start = harness.sessionEvents.find(
      (event) => event.type === 'step' && (event.payload as { label?: string }).label === '执行开始',
    );
    expect(start).toBeDefined();
    expect((start?.payload as { detail?: string }).detail).toBe('agent=claude-code');
  });
});
