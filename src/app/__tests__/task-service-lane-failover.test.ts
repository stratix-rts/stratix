/**
 * 守卫测试：**车道预热失败 = 池级故障 ⇒ 按熔断优先级改道下一池**
 *   （@since task_1798430768293_14 · mission_1798419025184_65）。
 *
 * 事故口径（task_1798418730415_43）：千问车道预热 ping 不通（端点 refused），152s 超窗即整单
 * failed，零重试零改道，WIP 名额与派单轮次空转。本单把「预热失败」从**任务级失败**改成
 * **池级故障**：同一任务按现行熔断优先级改派下一可用池，每次改道留一条 `lane_failover` 事件。
 *
 * ============ 钉住的（SPEC §3 / 验收 ①②③）============
 *   ① qwen 预热失败 ⇒ 自动改道 dsh 池 ⇒ 正式活在 dsh 上派单成功；会话面有 `lane_failover`
 *      留痕（原池 + 死因 + 改道目标）与「模型切换」留痕；死池不回（同车道的备选角色被跳过）；
 *   ② 改道上限：连续 3 池预热全死 ⇒ failed，原因**聚合三池死因**（按死亡顺序），改道留痕 2 条，
 *      正式活一次都没发出去；
 *   ③ 钉死单（显式硬池约束 poolHint）预热失败**不改道**、照常 failed，零 `lane_failover` 留痕，
 *      失败原因与既有单池格式逐字相同；
 *   ④ 没有可改道的目标（候选为空 / pinned-only 池不接）⇒ 第一池就死也照旧 failed（既有口径）；
 *   ⑤ 改道后 steer 续轮跟着**实际在跑的车道**走（不回死池）；
 *   ⑥ 纯函数：单池死因 ⇒ 与 `laneWarmupRejectReason` 逐字相同；多池 ⇒ 聚合格式；
 *   ⑦ 预热失败不刷新「最近使用时刻」：下一条同车道任务照旧先预热、再走一遍改道链。
 *
 * 池序复用：策略 priority.default（照部署件 dispatch-policy.json 的 minimax > dsh > qwen > glm）
 *   + 能力登记表 runtime → 池；与 boot-crash-retry.test.ts 同一套窄口夹具。
 */

import { resetBus } from '../../core/bus';
import { unknownCompetence, type CapabilityRecord } from '../../core/capability/types';
import { defaultPolicy } from '../../core/dispatch-policy/defaults';
import type { DispatchPolicy } from '../../core/dispatch-policy/types';
import { createSessionManager, type SessionEvent } from '../../core/session';
import { createTaskManager } from '../../core/task';
import { createStore, type CoreStore } from '../../core/store';
import type { AgentKind, CharacterView, DetectedAgent } from '../../core/types';
import {
  LANE_FAILOVER_MAX,
  LANE_FAILOVER_STEP_LABEL,
  laneFailoverExhaustedReason,
  laneFailoverStepText,
  laneWarmupRejectReason,
  type LaneRule,
} from '../services/cli-transport/lane-warmup';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import type { RateLimitBreakerSnapshot } from '../services/rate-limit-breaker-store';
import {
  LANE_QWEN_PING_PROMPT,
  RATE_LIMIT_HEARTBEAT_PROMPT,
  createTaskService,
  type TaskTransportFactory,
} from '../services/task-service';

// ============================================================================
// 夹具
// ============================================================================

/** 砌墨（千问车道：openclaw + 千问模型）—— 事故形态里的死池。 */
const qimo: CharacterView = {
  id: 'ch-qimo',
  name: '砌墨',
  persona: '像素美术。',
  level: 1,
  experience: 0,
  agentKind: 'openclaw',
  model: 'newapi/qwen4-35b-a3b',
  skinId: null,
  externalSessionId: null,
};

/** 负暄（同在千问车道）—— 改道候选里的「死池备选」：必须被跳过。 */
const fuxuan: CharacterView = { ...qimo, id: 'ch-fuxuan', name: '负暄' };

/** 试锋（dsh 池）—— 按策略池序排在千问之后的第一个可接池。 */
const dshWorker: CharacterView = {
  ...qimo,
  id: 'ch-dsh',
  name: '试锋',
  agentKind: 'dsh',
  model: 'dsh/default',
};

/** 照野（glm 池：openclaw × glm 模型）—— dsh 也死时的下一池。 */
const glmWorker: CharacterView = {
  ...qimo,
  id: 'ch-glm',
  name: '照野',
  model: 'newapi/glm-5.4',
};

const detected = (kind: AgentKind): DetectedAgent => ({
  kind,
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '1.0.0',
  path: `/usr/local/bin/${kind}`,
});

const DONE: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null };

/** 预热 ping 硬失败（端点 refused）⇒ 死因 endpoint_unreachable，不复探。 */
const PING_DEAD: TransportEvent = {
  type: 'error',
  message: '端点挂载失败：连接被拒绝',
  code: 'cli_error',
};

/** 探针给的一行死因（runLaneWarmup 的口径：原文 + 死因码）。 */
const DEAD_DETAIL = '预热 ping 失败：端点挂载失败：连接被拒绝；死因=endpoint_unreachable（端点不可达）';

/** 派单策略：照部署件的池序（minimax > dsh > qwen > glm）；kimi 为 pinned-only。 */
function deployedLikePolicy(): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: {
      minimax: { modelFamilies: ['minimax'], concurrency: 2 },
      dsh: { modelFamilies: ['dsh'], concurrency: 2 },
      qwen: { modelFamilies: ['qwen'], concurrency: 2 },
      glm: { modelFamilies: ['glm'], concurrency: 1 },
      kimi: { modelFamilies: ['kimi'], concurrency: 1, usageClass: 'pinned-only' },
    },
    priority: { default: ['minimax', 'dsh', 'qwen', 'glm'], byKind: {} },
    respectPoolHint: true,
  };
}

function record(runtime: string, model: string, pool: string): CapabilityRecord {
  return {
    key: `${runtime}+${model}`,
    runtime,
    model,
    competence: unknownCompetence(),
    evidence: {},
    modalities: {},
    labels: [],
    pool,
  };
}

/** 能力登记表：dsh → dsh 池；openclaw → glm 池（与部署件同形：runtime → 池序最靠前者）。 */
function capabilityRecords(): readonly CapabilityRecord[] {
  return [record('dsh', 'dsh/default', 'dsh'), record('openclaw', 'newapi/glm-5.4', 'glm')];
}

/** 注入车道表：三条车道各有预热（闲置阈值 0 ⇒ 每条任务都先 ping；硬失败不复探 ⇒ 快）。 */
function threeWarmLanes(): readonly LaneRule[] {
  const lane = (key: string, kinds: readonly AgentKind[], keyword: string): LaneRule => ({
    lane: key,
    agentKinds: kinds,
    modelKeywords: [keyword],
    warmup: { idleThresholdMs: 0, pingTimeoutMs: 1_000, pingPrompt: `ping ${key}` },
  });
  return [
    lane('lane-a', ['openclaw'], 'model-a'),
    lane('lane-b', ['dsh'], 'model-b'),
    lane('lane-c', ['openclaw'], 'model-c'),
  ];
}

interface SpawnRecord {
  readonly prompt: string;
  readonly kind: AgentKind;
  readonly options?: SpawnOptions;
}

interface HarnessOptions {
  /** 每次**正式活** spawn 依次吐的脚本（超出后重复最后一份；预热 ping 与心跳探针不消耗脚本）。 */
  readonly scripts: readonly (readonly TransportEvent[])[];
  /** 预热 ping 吐的事件（缺省 = 硬失败）。 */
  readonly ping?: readonly TransportEvent[];
  readonly pingByModel?: Readonly<Record<string, readonly TransportEvent[]>>;
  /** 角色（缺省 = 砌墨 / 负暄 / 试锋 / 照野）；任务派给列表里的第一个。 */
  readonly characters?: readonly CharacterView[];
  /** 策略窄口 + 能力登记表窄口（给了才挂 ⇒ 缺省候选恒空，验「没人可改」）。 */
  readonly reroute?: { readonly policy?: DispatchPolicy; readonly records?: readonly CapabilityRecord[] };
  /** 注入车道表（验多车道连死）。 */
  readonly laneTable?: readonly LaneRule[];
  /** 第一条正式活挂在半路（吐完 head 等 releaseFirstRound() 再吐 tail）—— 验 steer 续轮。 */
  readonly firstRoundGate?: { readonly head: readonly TransportEvent[]; readonly tail: readonly TransportEvent[] };
  readonly now?: () => number;
  readonly breakerSnapshot?: RateLimitBreakerSnapshot;
  readonly heartbeat?: readonly TransportEvent[];
  readonly gatedPingModel?: string;
  readonly gateHeartbeat?: boolean;
  /** 服务启动前的夹具动作（派单 / 改状态面）：要在泉还没转的时候把任务摆好就用它。 */
  readonly beforeStart?: (ctx: {
    readonly manager: ReturnType<typeof createTaskManager>;
    readonly store: CoreStore;
  }) => void;
}

interface Harness {
  readonly sessionEvents: SessionEvent[];
  readonly calls: readonly SpawnRecord[];
  readonly lines: readonly string[];
  /** 放行第一条正式活（只在给了 firstRoundGate 时有意义）。 */
  releaseFirstRound(): void;
  releasePing(): void;
  releaseHeartbeat(): void;
  requestHeartbeat(kind: AgentKind): boolean;
  channelView(kind: AgentKind): ReturnType<ReturnType<typeof createTaskService>['rateLimitSnapshot']>['channels'][number]['view'] | undefined;
  /** 发追加指令（steer S2）。 */
  steer(taskId: string, instruction: string): Promise<{ readonly ok: boolean; readonly mode?: string }>;
  /** 开机重排队（组合根开机调的那个）：把状态面里 queued 的任务交还任务泵。 */
  requeue(): readonly string[];
  assign(prompt: string): { readonly id: string };
  statusOf(taskId: string): { readonly status: string; readonly output: string } | null;
  stepsOf(): readonly { label: string; detail: string }[];
  failoverSteps(): readonly { label: string; detail: string }[];
}

let idSeq = 0;
const stops: Array<() => void> = [];

function makeHarness(options: HarnessOptions): Harness {
  resetBus();
  idSeq = 0;
  const characters = options.characters ?? [qimo, fuxuan, dshWorker, glmWorker];
  const store = createStore();
  const kinds = [...new Set(characters.map((item) => item.agentKind).filter((k): k is AgentKind => k !== null))];
  store.setState((state) => ({
    ...state,
    characters: [...characters],
    detectedAgents: kinds.map(detected),
    units: [],
  }));
  const manager = createTaskManager({
    store,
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
  const calls: SpawnRecord[] = [];
  const lines: string[] = [];
  let scriptIndex = 0;
  let releaseFirstRound: () => void = () => { /* 占位 */ };
  const firstRoundReleased = new Promise<void>((resolve) => {
    releaseFirstRound = resolve;
  });
  let releasePing: () => void = () => { /* 占位 */ };
  const pingReleased = new Promise<void>((resolve) => {
    releasePing = resolve;
  });
  let releaseHeartbeat: () => void = () => { /* 占位 */ };
  const heartbeatReleased = new Promise<void>((resolve) => {
    releaseHeartbeat = resolve;
  });
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, kind, options: spawnOptions });
      // 按**口令**分账：预热 ping（缺省表的千问口令 / 注入表的各车道口令）与心跳探针各走各的脚本，
      //   不消耗正式活的脚本序（正式活的脚本序只归正式活）。
      const isPing =
        prompt === LANE_QWEN_PING_PROMPT ||
        (options.laneTable ?? []).some((lane) => lane.warmup?.pingPrompt === prompt);
      const run = (async function* (): AsyncGenerator<TransportEvent> {
        if (prompt === RATE_LIMIT_HEARTBEAT_PROMPT) {
          if (options.gateHeartbeat) await heartbeatReleased;
          for (const event of options.heartbeat ?? [DONE]) yield event;
          return;
        }
        if (isPing) {
          if (spawnOptions?.model === options.gatedPingModel) await pingReleased;
          for (const event of options.pingByModel?.[spawnOptions?.model ?? ''] ?? options.ping ?? [PING_DEAD]) {
            yield event;
          }
          return;
        }
        const gated = scriptIndex === 0 && options.firstRoundGate !== undefined;
        const script = options.scripts[Math.min(scriptIndex, options.scripts.length - 1)] ?? [DONE];
        scriptIndex += 1;
        if (!gated) {
          for (const event of script) yield event;
          return;
        }
        for (const event of options.firstRoundGate!.head) yield event;
        await firstRoundReleased;
        for (const event of options.firstRoundGate!.tail) yield event;
      })();
      return { [Symbol.asyncIterator]: () => run };
    },
  });
  const reroute = options.reroute;
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    sessions,
    logger: (line) => lines.push(line),
    transientOverloadRetry: { baseMs: 0, maxWaitMs: 0, random: () => 0, sleep: async () => true },
    ...(reroute?.policy ? { dispatchPolicy: { get: () => ({ policy: reroute.policy! }) } } : {}),
    ...(reroute?.records ? { capabilityStore: { load: () => ({ records: reroute.records! }) } } : {}),
    ...(options.laneTable ? { laneTable: options.laneTable } : {}),
    // 熔断冷却基数 0 ⇒ 旧冷却窗不抢先挡候选，单独验观察态健康门。
    rateLimitBreaker: {
      baseCooldownMs: 0,
      heartbeatBaseIntervalMs: 60_000,
      heartbeatMinIntervalMs: 0,
      ...(options.now ? { now: options.now } : {}),
      ...(options.breakerSnapshot
        ? { persistence: { load: () => options.breakerSnapshot!, save: () => undefined } }
        : {}),
    },
  });
  options.beforeStart?.({ manager, store });
  stops.push(service.start());
  return {
    sessionEvents,
    calls,
    lines,
    releaseFirstRound: () => releaseFirstRound(),
    releasePing: () => releasePing(),
    releaseHeartbeat: () => releaseHeartbeat(),
    requestHeartbeat: (kind) => service.requestChannelHeartbeat(kind),
    channelView: (kind) => service.rateLimitSnapshot().channels.find((channel) => channel.kinds.includes(kind))?.view,
    requeue: () => service.requeueOnBoot().requeuedTaskIds,
    steer: async (taskId, instruction) => {
      const outcome = await service.steerTask(taskId, instruction, 'xunji');
      return outcome.ok ? { ok: true, mode: outcome.mode } : { ok: false };
    },
    assign: (prompt) => {
      // 派单式（push）路径：core 的 assignTask 不落 poolHint（见 pinnedQwenTask 的说明）。
      const task = manager.assignTask({ characterId: characters[0]!.id, prompt });
      if (!task) throw new Error('派发失败');
      return { id: task.id };
    },
    statusOf: (taskId) => {
      const found = store.getState().tasks?.find((task) => task.id === taskId);
      return found ? { status: found.status, output: found.output ?? '' } : null;
    },
    stepsOf: () =>
      sessionEvents
        .filter((event) => event.type === 'step')
        .map((event) => event.payload as { label?: string; detail?: string })
        .filter((payload) => payload.label !== undefined)
        .map((payload) => ({ label: payload.label ?? '', detail: payload.detail ?? '' })),
    failoverSteps: () =>
      sessionEvents
        .filter((event) => event.type === 'step')
        .map((event) => event.payload as { label?: string; detail?: string })
        .filter((payload) => payload.label === LANE_FAILOVER_STEP_LABEL)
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

/** 等条件成立（带超时）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

beforeEach(() => {
  stops.length = 0;
  resetBus();
});

afterEach(() => {
  stops.forEach((stop) => stop());
  stops.length = 0;
  resetBus();
});

const REROUTE_WIRED = { policy: deployedLikePolicy(), records: capabilityRecords() } as const;

/** 三车道连死的角色表：甲（lane-a，任务的承接角色）/ 甲二（同车道 ⇒ 死池备选）/ 乙（lane-b，dsh）/ 丙（lane-c）。 */
function threeLaneCharacters(): readonly CharacterView[] {
  return [
    { ...qimo, id: 'ch-a', name: '甲', model: 'model-a' },
    { ...qimo, id: 'ch-a2', name: '甲二', model: 'model-a' },
    { ...qimo, id: 'ch-b', name: '乙', agentKind: 'dsh', model: 'model-b' },
    { ...qimo, id: 'ch-c', name: '丙', model: 'model-c' },
  ];
}

// ============================================================================
// ① 验收①：qwen 预热失败 ⇒ 自动改道 dsh 池派单成功 + lane_failover 留痕
// ============================================================================

describe('车道预热失败 = 池级故障 ⇒ 按熔断优先级改道', () => {
  test('① qwen 预热失败 ⇒ 改道 dsh 池派单成功；lane_failover 留痕含原池 / 死因 / 目标；死池备选被跳过', async () => {
    const harness = makeHarness({ scripts: [[{ type: 'message', text: '干完了' }, DONE]], reroute: REROUTE_WIRED });
    const task = harness.assign('正式活');
    await waitForTerminal(harness, task.id);

    // 任务在 dsh 池上**派单成功**（不是 failed）。
    expect(harness.statusOf(task.id)?.status).toBe('completed');
    // spawn 账：1 次 qwen 预热 ping（死）+ 1 次正式活（dsh 不属任何车道 ⇒ 不预热）⇒ 共 2 次；
    //   负暄（同在死掉的千问车道）**一次都没被 ping**（死池不回）。
    expect(harness.calls).toHaveLength(2);
    expect(harness.calls[0]?.prompt).toBe(LANE_QWEN_PING_PROMPT);
    expect(harness.calls[0]?.options?.model).toBe(qimo.model);
    // 正式活走 dsh（承接角色试锋）的 CLI 与模型，不是千问。
    const real = harness.calls[1];
    expect(real?.kind).toBe('dsh');
    expect(real?.prompt).toContain('正式活');
    expect(real?.options?.model).toBe(dshWorker.model);

    // lane_failover 留痕：原池 qwen + 死因码 + 改道目标（角色 / CLI / 池）+ 次序。
    const failovers = harness.failoverSteps();
    expect(failovers).toHaveLength(1);
    expect(failovers[0]?.detail).toContain('车道 qwen 预热失败');
    expect(failovers[0]?.detail).toContain('死因=endpoint_unreachable');
    expect(failovers[0]?.detail).toContain(`改道角色 ${dshWorker.id}`);
    expect(failovers[0]?.detail).toContain('池 dsh');
    expect(failovers[0]?.detail).toContain(`第 1/${LANE_FAILOVER_MAX} 次改道`);
    // 探针的完整死因仍由紧邻的「预热未完成」步骤如实记着（改道不吞证据）。
    expect(
      harness.stepsOf().some((step) => step.label === '车道预热未完成（拒派）' && step.detail.includes('连接被拒绝'))
    ).toBe(true);
    // 路由换了 ⇒ 模型切换留痕不可静默。
    expect(harness.stepsOf().some((step) => step.label === '模型切换' && step.detail.includes(dshWorker.id))).toBe(true);
    // 「执行开始」记的是**实跑的** CLI（dsh），不是死掉的千问车道。
    const starts = harness.stepsOf().filter((step) => step.label === '执行开始');
    expect(starts).toHaveLength(1);
    expect(starts[0]?.detail).toBe('agent=dsh');
    // 日志如实记了改道这件事。
    expect(harness.lines.some((line) => line.includes('池级故障') && line.includes('改道角色 ch-dsh'))).toBe(true);
  });

  test('①-b 能力登记表没有 dsh ⇒ 改道到池序上的下一个 glm 池', async () => {
    const harness = makeHarness({
      scripts: [[DONE]],
      reroute: { policy: deployedLikePolicy(), records: [record('openclaw', 'newapi/glm-5.4', 'glm')] },
    });
    const task = harness.assign('正式活');
    await waitForTerminal(harness, task.id);
    expect(harness.statusOf(task.id)?.status).toBe('completed');
    expect(harness.calls[1]?.options?.model).toBe(glmWorker.model);
    expect(harness.failoverSteps()[0]?.detail).toContain(`改道角色 ${glmWorker.id}`);
    expect(harness.failoverSteps()[0]?.detail).toContain('池 glm');
  });
});

// ============================================================================
// ② 验收②：改道上限 —— 连续 3 池预热全死 ⇒ failed，原因聚合三池死因
// ============================================================================

describe('改道上限（防雪崩）', () => {
  test('② 连续 3 池预热全死 ⇒ failed，reason 聚合三池死因（按死亡顺序），lane_failover 留痕 2 条，正式活零 spawn', async () => {
    const harness = makeHarness({
      scripts: [[DONE]],
      characters: threeLaneCharacters(),
      reroute: {
        policy: deployedLikePolicy(),
        records: [record('dsh', 'model-b', 'dsh'), record('openclaw', 'model-c', 'glm')],
      },
      laneTable: threeWarmLanes(),
      ping: [PING_DEAD],
    });
    const task = harness.assign('正式活');
    await waitForTerminal(harness, task.id);

    expect(LANE_FAILOVER_MAX).toBe(2);
    expect(harness.statusOf(task.id)?.status).toBe('failed');
    // spawn 账：3 次 ping（三池各一次）+ 0 次正式活；甲二（死池备选）没被 ping。
    expect(harness.calls.map((call) => call.prompt)).toEqual(['ping lane-a', 'ping lane-b', 'ping lane-c']);

    // 失败原因：失败标记 + 三池死因聚合（按死亡顺序）+ 停止原因 = 上限。
    const output = harness.statusOf(task.id)?.output ?? '';
    expect(output.startsWith('车道预热失败:')).toBe(true);
    expect(output).toContain('lane-a：');
    expect(output).toContain('lane-b：');
    expect(output).toContain('lane-c：');
    expect(output.indexOf('lane-a：')).toBeLessThan(output.indexOf('lane-b：'));
    expect(output.indexOf('lane-b：')).toBeLessThan(output.indexOf('lane-c：'));
    expect(output).toContain('死因=endpoint_unreachable');
    expect(output).toContain('连续 3 池预热全死，改道 2 次；停止=limit');

    // 改道留痕正好 2 条（上限），没有第三条。
    const failovers = harness.failoverSteps();
    expect(failovers).toHaveLength(2);
    expect(failovers[0]?.detail).toContain('车道 lane-a 预热失败');
    expect(failovers[0]?.detail).toContain('改道角色 ch-b');
    expect(failovers[1]?.detail).toContain('车道 lane-b 预热失败');
    expect(failovers[1]?.detail).toContain('改道角色 ch-c');
    expect(failovers[1]?.detail).toContain(`第 2/${LANE_FAILOVER_MAX} 次改道`);
    // 进程压根没拉起 ⇒ 会话面没有「执行开始」。
    expect(harness.stepsOf().filter((step) => step.label === '执行开始')).toHaveLength(0);
  });

  test('②-b 两池死后没有可改道的目标 ⇒ failed，reason 聚合两池死因，停止=no-candidate', async () => {
    const harness = makeHarness({
      scripts: [[DONE]],
      characters: threeLaneCharacters().slice(0, 3), // 没有第三池的角色
      reroute: {
        policy: deployedLikePolicy(),
        records: [record('dsh', 'model-b', 'dsh'), record('openclaw', 'model-a', 'glm')],
      },
      laneTable: threeWarmLanes().slice(0, 2),
      ping: [PING_DEAD],
    });
    const task = harness.assign('正式活');
    await waitForTerminal(harness, task.id);
    expect(harness.statusOf(task.id)?.status).toBe('failed');
    expect(harness.calls.map((call) => call.prompt)).toEqual(['ping lane-a', 'ping lane-b']);
    const output = harness.statusOf(task.id)?.output ?? '';
    expect(output).toContain('lane-a：');
    expect(output).toContain('lane-b：');
    expect(output).toContain('连续 2 池预热全死，改道 1 次；停止=no-candidate');
    expect(harness.failoverSteps()).toHaveLength(1);
  });
});

// ============================================================================
// ③ 验收③：钉死单（显式硬池约束）预热失败不改道、照常 failed
// ============================================================================

/**
 * 摆一条**带硬池约束**的派单式任务（③ 夹具）：core 的 `assignTask` 派单路径**不落** poolHint
 *   （只有拉取式入队 `source: 'pull'` 才把它写进快照，而拉取式任务由外部 worker 认领执行、不经预热环）
 *   ⇒ 单测里在服务启动前把 poolHint 写进状态面，再走开机重排队交给泵（与组合根开机同一入口）。
 */
function pinnedQwenTask(harnessOptions: {
  readonly prompt: string;
  readonly poolHint: readonly string[];
}): {
  readonly options: {
    readonly beforeStart: NonNullable<HarnessOptions['beforeStart']>;
  };
  readonly id: () => string;
} {
  let id = '';
  return {
    options: {
      beforeStart: ({ manager, store }) => {
        const task = manager.assignTask({ characterId: qimo.id, prompt: harnessOptions.prompt });
        if (!task) throw new Error('派发失败');
        store.setState((state) => ({
          ...state,
          tasks: (state.tasks ?? []).map((item) =>
            item.id === task.id ? { ...item, poolHint: harnessOptions.poolHint } : item
          ),
        }));
        id = task.id;
      },
    },
    id: () => id,
  };
}

describe('钉死单不改道', () => {
  test('③ 任务 poolHint 钉到 qwen（策略 respectPoolHint）⇒ 预热失败照常 failed，零 lane_failover，原因与单池格式逐字相同', async () => {
    const pinned = pinnedQwenTask({ prompt: '钉死给千问的活', poolHint: ['qwen'] });
    const harness = makeHarness({ scripts: [[DONE]], reroute: REROUTE_WIRED, beforeStart: pinned.options.beforeStart });
    const taskId = pinned.id();
    expect(harness.requeue()).toEqual([taskId]);
    await waitForTerminal(harness, taskId);

    expect(harness.statusOf(taskId)?.status).toBe('failed');
    expect(harness.calls).toHaveLength(1); // 只有那一次 ping
    expect(harness.failoverSteps()).toHaveLength(0);
    // 失败原因 = 既有单池拒派口径（不带聚合后缀）：既有守卫按「车道预热失败:」标记 grep 不动。
    expect(harness.statusOf(taskId)?.output).toBe(
      laneWarmupRejectReason('qwen', {
        attempted: true,
        ok: false,
        elapsedMs: 0,
        detail: DEAD_DETAIL,
        failureCode: 'endpoint_unreachable',
      })
    );
    // 日志如实说了钉死这件事。
    expect(harness.lines.some((line) => line.includes('硬池约束') && line.includes('不改道'))).toBe(true);
  });

  test('③-b poolHint 不是硬约束（策略 respectPoolHint=false）⇒ 照常改道', async () => {
    const pinned = pinnedQwenTask({ prompt: '池只是建议的活', poolHint: ['qwen'] });
    const harness = makeHarness({
      scripts: [[DONE]],
      reroute: { policy: { ...deployedLikePolicy(), respectPoolHint: false }, records: capabilityRecords() },
      beforeStart: pinned.options.beforeStart,
    });
    const taskId = pinned.id();
    harness.requeue();
    await waitForTerminal(harness, taskId);
    expect(harness.statusOf(taskId)?.status).toBe('completed');
    expect(harness.failoverSteps()).toHaveLength(1);
  });
});

// ============================================================================
// ④ 没有可改道的目标 ⇒ 既有口径（第一池就 failed，零改道留痕）
// ============================================================================

describe('没有可改道的目标', () => {
  test('④ 策略 / 能力登记表窄口没挂 ⇒ 候选恒空 ⇒ 第一池就 failed，零 lane_failover，原因单池格式', async () => {
    const harness = makeHarness({ scripts: [[DONE]] }); // 不挂 reroute
    const task = harness.assign('正式活');
    await waitForTerminal(harness, task.id);
    expect(harness.statusOf(task.id)?.status).toBe('failed');
    expect(harness.calls).toHaveLength(1);
    expect(harness.failoverSteps()).toHaveLength(0);
    expect(harness.statusOf(task.id)?.output).toBe(`车道预热失败:qwen：${DEAD_DETAIL}`);
  });

  test('④-b pinned-only 池（kimi）不接改道来的活', async () => {
    const kimiWorker: CharacterView = { ...qimo, id: 'ch-kimi', name: '垒青', agentKind: 'kimi', model: 'kimi/x' };
    const harness = makeHarness({
      scripts: [[DONE]],
      characters: [qimo, kimiWorker],
      reroute: { policy: deployedLikePolicy(), records: [record('kimi', 'kimi/x', 'kimi')] },
    });
    const task = harness.assign('正式活');
    await waitForTerminal(harness, task.id);
    expect(harness.statusOf(task.id)?.status).toBe('failed');
    expect(harness.calls).toHaveLength(1);
    expect(harness.failoverSteps()).toHaveLength(0);
  });
});

// ============================================================================
// ⑤ 改道后 steer 续轮跟着实际在跑的车道走（不回死池）
// ============================================================================

describe('改道后的续轮', () => {
  test('⑤ 改道到 dsh 后追加指令 ⇒ 续轮 spawn 仍是 dsh / 试锋的模型，不回千问', async () => {
    const harness = makeHarness({
      scripts: [
        // 续轮脚本（第一轮被 gate 挂住，不消耗脚本序 ⇒ 这是续轮要吐的）。
        [{ type: 'message', text: '按追加指令做完了' }, { type: 'done', exitCode: 0, text: 'ok', sessionId: 'sess-a' }],
      ],
      reroute: REROUTE_WIRED,
      firstRoundGate: {
        head: [{ type: 'session', sessionId: 'sess-a' }, { type: 'message', text: '第一轮做到一半' }],
        tail: [{ type: 'error', code: 'aborted', message: 'aborted' }],
      },
    });
    const task = harness.assign('原始任务');
    await waitFor(() => harness.calls.length === 2 && harness.statusOf(task.id)?.status === 'running', '首轮在 dsh 上跑起来');

    const outcome = await harness.steer(task.id, '改成往东');
    expect(outcome).toEqual({ ok: true, mode: 'resume' });
    harness.releaseFirstRound();
    await waitForTerminal(harness, task.id);

    // 续轮是新的 spawn：仍是 dsh + 试锋的模型（此前续轮闭包只认首发 kind ⇒ 会回千问死池）。
    expect(harness.calls).toHaveLength(3);
    const steerSpawn = harness.calls[2];
    expect(steerSpawn?.kind).toBe('dsh');
    expect(steerSpawn?.options?.model).toBe(dshWorker.model);
    expect(steerSpawn?.options?.sessionId).toBe('sess-a');
    expect(steerSpawn?.prompt).toContain('改成往东');
    // 两次「执行开始」都是 dsh。
    const starts = harness.stepsOf().filter((step) => step.label === '执行开始');
    expect(starts.map((step) => step.detail)).toEqual(['agent=dsh', 'agent=dsh；追加指令续轮 mode=resume']);
    expect(harness.statusOf(task.id)?.status).toBe('completed');
  });
});

// ============================================================================
// ⑦ 预热失败后车道不算「用过」：下一条同车道任务照旧先预热（再走一遍改道链）
// ============================================================================

describe('预热失败不刷新「最近使用时刻」', () => {
  test('⑦ 第一条改道走后，第二条同车道任务**再次预热**（不被上一条的失败 ping 遮住）并再次改道', async () => {
    const harness = makeHarness({ scripts: [[DONE]], reroute: REROUTE_WIRED });
    const first = harness.assign('第一条');
    await waitForTerminal(harness, first.id);
    const second = harness.assign('第二条');
    await waitForTerminal(harness, second.id);
    // 两条都改道到 dsh 上完成；千问 ping 两次（每条任务各一次 —— 失败的 ping 不算「用过」）。
    expect(harness.statusOf(second.id)?.status).toBe('completed');
    expect(harness.calls.filter((call) => call.prompt === LANE_QWEN_PING_PROMPT)).toHaveLength(2);
    expect(harness.failoverSteps()).toHaveLength(2);
  });
});

// ============================================================================
// ⑥ 纯函数：死因聚合与留痕文案
// =============================================================================

describe('纯函数', () => {
  test('⑥ 单池死因 ⇒ 与 laneWarmupRejectReason 逐字相同；多池 ⇒ 聚合格式', () => {
    const outcome = {
      attempted: true,
      ok: false,
      elapsedMs: 10,
      detail: DEAD_DETAIL,
      failureCode: 'endpoint_unreachable' as const,
    };
    expect(
      laneFailoverExhaustedReason([{ lane: 'qwen', detail: outcome.detail, failureCode: outcome.failureCode }])
    ).toBe(laneWarmupRejectReason('qwen', outcome));
    expect(
      laneFailoverExhaustedReason(
        [
          { lane: 'qwen', detail: 'A', failureCode: 'cold_start_timeout' },
          { lane: 'dsh', detail: 'B', failureCode: 'endpoint_unreachable' },
        ],
        { reroutes: 1, stop: 'no-candidate' }
      )
    ).toBe('车道预热失败:qwen：A；dsh：B（连续 2 池预热全死，改道 1 次；停止=no-candidate）');
    expect(laneFailoverExhaustedReason([])).toContain('车道预热失败:');
  });

  test('⑥-b 留痕文案：原池 + 死因 + 目标（角色 / CLI / 池 / 车道）+ 次序，200 码点内不被会话面截断', () => {
    const text = laneFailoverStepText({
      from: { lane: 'qwen', detail: 'x'.repeat(300), failureCode: 'cold_start_timeout' },
      to: { characterId: 'ch-dsh', kind: 'dsh', pool: 'dsh', lane: null },
      attempt: 1,
    });
    expect(text).toBe(
      '车道 qwen 预热失败（死因=cold_start_timeout）⇒ 改道角色 ch-dsh（dsh，池 dsh，无车道）；第 1/2 次改道'
    );
    expect([...text].length).toBeLessThanOrEqual(200);
    // 池没登记 / 有车道的目标：文案如实写「池未登记」。
    expect(
      laneFailoverStepText({ from: { lane: 'a', detail: 'd' }, to: { characterId: 'c', kind: 'kimi', lane: 'k' }, attempt: 2 })
    ).toContain('（kimi，池未登记，车道 k）；第 2/2 次改道');
  });
});

// ============================================================================
// 7. 候选健康门与最终受理竞态
// ============================================================================

function dshObservationSnapshot(
  at: number,
  options: { readonly unavailable: boolean; readonly heartbeatFailures: number; readonly nextHeartbeatAt?: number }
): RateLimitBreakerSnapshot {
  return {
    version: 2,
    savedAt: at,
    channels: [
      {
        key: 'dsh',
        status: 'open',
        cooldownUntil: at,
        nextHeartbeatAt: options.nextHeartbeatAt ?? at + 60_000,
        failures: 1,
        quotaFailures: 0,
        heartbeatFailures: options.heartbeatFailures,
        lastHeartbeatAt: at - 60_000,
        lastHeartbeatOk: false,
        unavailable: options.unavailable,
        unavailableNotified: options.unavailable,
        lastKind: 'transient',
        generation: 1,
      },
    ],
  };
}

describe('改道候选的观察态健康门', () => {
  test('unavailable 候选不进改道；心跳成功恢复后才重新成为候选', async () => {
    const at = 5_000_000;
    const harness = makeHarness({
      scripts: [[DONE]],
      characters: [qimo, dshWorker],
      reroute: { policy: deployedLikePolicy(), records: [record('dsh', dshWorker.model!, 'dsh')] },
      now: () => at,
      breakerSnapshot: dshObservationSnapshot(at, { unavailable: true, heartbeatFailures: 3 }),
    });

    const first = harness.assign('unavailable 时正式活');
    await waitForTerminal(harness, first.id);
    expect(harness.statusOf(first.id)?.status).toBe('failed');
    expect(harness.calls.map((call) => call.prompt)).toEqual([LANE_QWEN_PING_PROMPT]);
    expect(harness.failoverSteps()).toHaveLength(0);

    expect(harness.requestHeartbeat('dsh')).toBe(true);
    await waitFor(() => harness.channelView('dsh')?.observation === 'healthy', 'dsh 心跳恢复');

    const recovered = harness.assign('恢复后正式活');
    await waitForTerminal(harness, recovered.id);
    expect(harness.statusOf(recovered.id)?.status).toBe('completed');
    const formal = harness.calls.filter((call) => call.prompt.includes('恢复后正式活'));
    expect(formal).toHaveLength(1);
    expect(formal[0]?.kind).toBe('dsh');
    expect(harness.failoverSteps()).toHaveLength(1);
  });

  test('候选生成后、spawn 前心跳转 unavailable：最终 admit 仍拒绝，零正式进程与执行开始留痕', async () => {
    const at = 5_000_000;
    const warmLane = (lane: string, kinds: readonly AgentKind[], keyword: string): LaneRule => ({
      lane,
      agentKinds: kinds,
      modelKeywords: [keyword],
      warmup: { idleThresholdMs: 0, pingTimeoutMs: 1_000, pingPrompt: `ping ${lane}` },
    });
    const harness = makeHarness({
      scripts: [[DONE]],
      characters: [qimo, dshWorker],
      reroute: { policy: deployedLikePolicy(), records: [record('dsh', dshWorker.model!, 'dsh')] },
      laneTable: [warmLane('qwen', ['openclaw'], 'qwen4'), warmLane('dsh', ['dsh'], 'dsh/default')],
      now: () => at,
      breakerSnapshot: dshObservationSnapshot(at, {
        unavailable: false,
        heartbeatFailures: 2,
        nextHeartbeatAt: at,
      }),
      pingByModel: {
        [qimo.model!]: [PING_DEAD],
        [dshWorker.model!]: [{ type: 'message', text: 'candidate warm' }],
      },
      heartbeat: [PING_DEAD],
      gatedPingModel: dshWorker.model!,
      gateHeartbeat: true,
    });

    const task = harness.assign('竞态正式活');
    await waitFor(() => harness.failoverSteps().length === 1, '候选已生成');
    await waitFor(
      () => harness.calls.some((call) => call.prompt === RATE_LIMIT_HEARTBEAT_PROMPT),
      '到期心跳已在途'
    );
    harness.releaseHeartbeat();
    await waitFor(() => harness.channelView('dsh')?.observation === 'unavailable', '候选生成后健康恶化');
    harness.releasePing();
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('failed');
    expect(harness.calls.some((call) => call.prompt.includes('竞态正式活'))).toBe(false);
    expect(harness.stepsOf().filter((step) => step.label === '执行开始')).toHaveLength(0);
    expect(harness.statusOf(task.id)?.output).toContain('probe_failed');
  });
});
