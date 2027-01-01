/**
 * 单测：**启动期崩溃（boot crash）的同车道重拉 + 按派单策略序改道**（@since task_1797989290139_1）。
 *
 * 事故口径：CLI 进程起来了、但**首个输出事件前**自己死了（非限流、无外部信号）
 * ⇒ 此前直接 failed、无任何自救；本单补「先同车道重拉一次，再不行改道下一池空闲角色，
 * 耗尽才落既有失败收尾（原因带 `CLI 启动崩溃：` 前缀 ⇒ 判 boot_crash 码）」。
 *
 * 覆盖（合同「重试发生在置 failed 之前；重试仍 crash 才置 failed」）：
 *   1. 同车道：第 1 次启动崩溃 ⇒ 留痕「启动崩溃重试」+ 同车道重拉 ⇒ 成功 complete；
 *   2. 改道：同车道重拉仍崩 ⇒ 留痕「启动崩溃改道」+ 按池序改道空闲角色（换车道重拉）⇒ complete；
 *   3. 耗尽：三连崩（候选明明存在）⇒ 防风暴上限（合计 ≤ 2）⇒ failed，
 *      失败原因以 `CLI 启动崩溃：` 开头 ⇒ `taskFailureCode` 反推 `boot_crash` 码。
 *
 * 判据件唯一出处：`@stratix-rts/task-engine` 的 boot-crash（纯函数；本测试只测接线，
 * 判据自身的逐例判定由引擎包测试覆盖）。
 */

import { resetBus } from '../../core/bus';
import { createSessionManager, type SessionEvent } from '../../core/session';
import { createTaskManager } from '../../core/task';
import { createStore } from '../../core/store';
import type { AgentKind, CharacterView, DetectedAgent } from '../../core/types';
import { defaultPolicy } from '../../core/dispatch-policy/defaults';
import type { DispatchPolicy } from '../../core/dispatch-policy/types';
import { unknownCompetence, type CapabilityRecord } from '../../core/capability/types';
import {
  BOOT_CRASH_FAILURE_CODE,
  BOOT_CRASH_FAILURE_PREFIX,
  BOOT_CRASH_MAX_RETRIES,
  BOOT_CRASH_RETRY_STEP_LABEL,
  BOOT_CRASH_REROUTE_STEP_LABEL,
  taskFailureCode,
} from '@stratix-rts/task-engine';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  RATE_LIMIT_HEARTBEAT_PROMPT,
  createTaskService,
  type TaskTransportFactory,
} from '../services/task-service';

// ============================================================================
// 夹具
// ============================================================================

/** 崩溃车道：claude-code（档案绑定；凭据门 requiredEnv=[] ⇒ 改道判据不被凭据挡）。 */
const crashCharacter: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

/** 改道目标：kimi 车道的空闲角色（凭据门 requiredEnv=[]；池归属见 capability fixture）。 */
const spareCharacter: CharacterView = {
  id: 'ch-2',
  name: '贝塔',
  persona: '稳重的执行者。',
  level: 1,
  experience: 0,
  agentKind: 'kimi',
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

/** 启动崩溃事件（分类 crash_exit、信号无、非限流 ⇒ isBootCrashFailure 命中）。 */
const BOOT_CRASH: TransportEvent = {
  type: 'error',
  code: 'nonzero_exit',
  message: 'segmentation fault',
  deathChain: JSON.stringify({ cat: 'crash_exit', sig: 0 }),
};

/** 跑完的一轮（成功）。 */
const SUCCESS: readonly TransportEvent[] = [
  { type: 'message', text: '干完了' },
  { type: 'done', exitCode: 0, text: 'ok', sessionId: 'cli-1' },
];

const RATE_LIMIT: readonly TransportEvent[] = [
  { type: 'error', code: 'rate_limited', message: '429：通道暂时不可用' },
];

/** 派单策略：只有 pool-b 一个池，且排在缺省序第一位（改道候选的池序判据用）。 */
function policyWithPoolB(): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: { 'pool-b': { modelFamilies: [], concurrency: 4 } },
    priority: { default: ['pool-b'], byKind: {} },
  };
}

/** 能力登记表：kimi runtime ∈ pool-b（runtime → 池归属判据用）。 */
function capabilityRecordsForKimi(): readonly CapabilityRecord[] {
  return [
    {
      key: 'kimi+test-model',
      runtime: 'kimi',
      model: 'test-model',
      competence: unknownCompetence(),
      evidence: {},
      modalities: {},
      labels: [],
      pool: 'pool-b',
    },
  ];
}

interface HarnessOptions {
  /** 每次 spawn 依次吐的脚本（超出后重复最后一份；心跳探针不消耗脚本）。 */
  readonly scripts: readonly (readonly TransportEvent[])[];
  /** 派单策略窄口（缺省 = 不挂 ⇒ 候选恒空，只走同车道重拉）。 */
  readonly dispatchPolicy?: DispatchPolicy;
  /** 能力登记表窄口（缺省 = 不挂）。 */
  readonly capabilityRecords?: readonly CapabilityRecord[];
  readonly characters?: readonly CharacterView[];
  readonly now?: () => number;
}

interface Harness {
  readonly sessionEvents: SessionEvent[];
  /** 正式任务的 spawn 次数（心跳探针分账，不计入）。 */
  readonly spawns: number;
  readonly spawnModels: readonly (string | null)[];
  assign(prompt: string, characterId?: string): { readonly id: string };
  statusOf(taskId: string): { readonly status: string; readonly output: string } | null;
  stepsOf(): readonly { label: string; detail: string }[];
}

let idSeq = 0;
const stops: Array<() => void> = [];

function makeHarness(options: HarnessOptions): Harness {
  resetBus();
  idSeq = 0;
  const store = createStore();
  const characters = options.characters ?? [crashCharacter, spareCharacter];
  const kinds = [...new Set(characters.map((item) => item.agentKind).filter((kind): kind is AgentKind => kind !== null))];
  store.setState((state) => ({
    ...state,
    characters: [...characters],
    detectedAgents: kinds.map((kind) => ({ ...detectedClaude, kind, path: `/usr/local/bin/${kind}` })),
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
  let spawns = 0;
  const spawnModels: Array<string | null> = [];
  let heartbeatProbeCalls = 0;
  let scriptIndex = 0;
  const factory: TaskTransportFactory = () => ({
    spawn: (prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> => {
      // 心跳探针与正式任务走同一个 transport 口，按口令分账（observability 测试同款）；
      //   探针**不消耗脚本**（探针给独立的成功 done，脚本序只归正式任务）。
      if (prompt === RATE_LIMIT_HEARTBEAT_PROMPT) {
        heartbeatProbeCalls += 1;
        const probeRun = async function* (): AsyncGenerator<TransportEvent> {
          yield { type: 'done', exitCode: 0, text: 'ok', sessionId: `probe-${heartbeatProbeCalls}` };
        };
        return { [Symbol.asyncIterator]: () => probeRun() };
      }
      spawns += 1;
      spawnModels.push(spawnOptions?.model ?? null);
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
    laneTable: [],
    // 启动崩溃改道的两条判据窄口：给了才挂（缺省 = 不改道）—— 与 gateway 组合根同形状。
    ...(options.dispatchPolicy ? { dispatchPolicy: { get: () => ({ policy: options.dispatchPolicy! }) } } : {}),
    ...(options.capabilityRecords
      ? { capabilityStore: { load: () => ({ records: options.capabilityRecords! }) } }
      : {}),
    // 熔断冷却基数 0 ⇒ 观察态回归可独立验证，不让旧冷却窗门抢先挡候选。
    rateLimitBreaker: {
      baseCooldownMs: 0,
      heartbeatBaseIntervalMs: 60_000,
      heartbeatMinIntervalMs: 0,
      ...(options.now ? { now: options.now } : {}),
    },
  });
  stops.push(service.start());
  return {
    sessionEvents,
    get spawns() {
      return spawns;
    },
    spawnModels,
    assign: (prompt, characterId = crashCharacter.id) => {
      const task = manager.assignTask({ characterId, prompt });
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
// 1. 同车道重拉：崩一次 ⇒ 重试 ⇒ 成功
// ============================================================================

describe('同车道重拉', () => {
  test('第 1 次启动崩溃 ⇒ 留痕「启动崩溃重试」+ 同车道重拉 ⇒ completed，spawn 两次', async () => {
    const harness = makeHarness({ scripts: [[BOOT_CRASH], SUCCESS] });
    const task = harness.assign('跑一个');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('completed');
    expect(harness.spawns).toBe(2);
    const retrySteps = harness.stepsOf().filter((step) => step.label === BOOT_CRASH_RETRY_STEP_LABEL);
    expect(retrySteps).toHaveLength(1);
    expect(retrySteps[0].detail).toBe('启动崩溃重试（第 1 次）：车道 claude-code 启动期崩溃，同车道重拉');
    // 窄口没挂 ⇒ 不改道（改道留痕一条都没有）。
    expect(harness.stepsOf().filter((step) => step.label === BOOT_CRASH_REROUTE_STEP_LABEL)).toHaveLength(0);
  });
});

// ============================================================================
// 2. 改道：同车道重拉仍崩 ⇒ 按池序改道空闲角色 ⇒ 成功
// ============================================================================

describe('按派单策略序改道', () => {
  test('重拉仍崩 ⇒ 留痕「启动崩溃改道」+ 改道 kimi 池角色 ⇒ completed，spawn 三次', async () => {
    const harness = makeHarness({
      scripts: [[BOOT_CRASH], [BOOT_CRASH], SUCCESS],
      dispatchPolicy: policyWithPoolB(),
      capabilityRecords: capabilityRecordsForKimi(),
    });
    const task = harness.assign('跑一个');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('completed');
    expect(harness.spawns).toBe(3);
    const retrySteps = harness.stepsOf().filter((step) => step.label === BOOT_CRASH_RETRY_STEP_LABEL);
    expect(retrySteps).toHaveLength(1);
    const rerouteSteps = harness.stepsOf().filter((step) => step.label === BOOT_CRASH_REROUTE_STEP_LABEL);
    expect(rerouteSteps).toHaveLength(1);
    expect(rerouteSteps[0].detail).toBe(
      '启动崩溃改道（第 2 次）：车道 claude-code 启动期崩溃，按派单策略序改道角色 ch-2'
    );
  });
});

// ============================================================================
// 3. 耗尽：三连崩 ⇒ 防风暴上限 ⇒ failed + boot_crash 码
// ============================================================================

describe('耗尽后按既有失败路径收尾', () => {
  test('三连崩（候选存在也照耗尽）⇒ failed，原因带「CLI 启动崩溃：」前缀 ⇒ 判 boot_crash 码', async () => {
    const harness = makeHarness({
      scripts: [[BOOT_CRASH]],
      dispatchPolicy: policyWithPoolB(),
      capabilityRecords: capabilityRecordsForKimi(),
    });
    const task = harness.assign('跑一个');
    await waitForTerminal(harness, task.id);

    // 防风暴合同：同任务重试合计 ≤ 2（同车道 1 + 改道 1）⇒ spawn 1 + 2 = 3 次封顶。
    expect(BOOT_CRASH_MAX_RETRIES).toBe(2);
    expect(harness.statusOf(task.id)?.status).toBe('failed');
    expect(harness.spawns).toBe(3);
    const output = harness.statusOf(task.id)?.output ?? '';
    expect(output.startsWith(`${BOOT_CRASH_FAILURE_PREFIX}：`)).toBe(true);
    // CharacterTask 无 failureCode 字段 ⇒ 码由失败原因前缀反推（result.ts 前缀表的消费口径）。
    expect(taskFailureCode({ status: 'failed', output })).toBe(BOOT_CRASH_FAILURE_CODE);
    // 两拍都有留痕：重试 + 改道。
    expect(harness.stepsOf().filter((step) => step.label === BOOT_CRASH_RETRY_STEP_LABEL)).toHaveLength(1);
    expect(harness.stepsOf().filter((step) => step.label === BOOT_CRASH_REROUTE_STEP_LABEL)).toHaveLength(1);
  });
});

// ============================================================================
// 4. 改道候选复用心跳观察态，并保持 openclaw 模型分域
// ============================================================================

const QWEN_MODEL = 'newapi/qwen4-35b-a3b';
const GLM_MODEL = 'newapi/glm-5.4';
const qwenCandidate: CharacterView = {
  ...spareCharacter,
  id: 'ch-qwen',
  agentKind: 'openclaw',
  model: QWEN_MODEL,
};
const glmCandidate: CharacterView = { ...qwenCandidate, id: 'ch-glm', model: GLM_MODEL };

function modelDomainPolicy(): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: {
      qwen: { modelFamilies: ['qwen'], concurrency: 1 },
      glm: { modelFamilies: ['glm'], concurrency: 1 },
    },
    priority: { default: ['qwen', 'glm'], byKind: {} },
  };
}

function modelCapability(model: string, pool: string): CapabilityRecord {
  return {
    key: `openclaw+${model}`,
    runtime: 'openclaw',
    model,
    competence: unknownCompetence(),
    evidence: {},
    modalities: {},
    labels: [],
    pool,
  };
}

function modelDomainHarness(
  scripts: readonly (readonly TransportEvent[])[],
  now: () => number,
  candidates: readonly CharacterView[] = [qwenCandidate, glmCandidate]
): Harness {
  return makeHarness({
    scripts,
    now,
    characters: [crashCharacter, ...candidates],
    dispatchPolicy: modelDomainPolicy(),
    capabilityRecords: [modelCapability(QWEN_MODEL, 'qwen'), modelCapability(GLM_MODEL, 'glm')],
  });
}

describe('改道候选的心跳观察态与模型分域', () => {
  test('qwen degraded 且心跳未到期 ⇒ 不借 qwen 必死改道，按池序改道健康 GLM', async () => {
    const harness = modelDomainHarness([RATE_LIMIT, [BOOT_CRASH], [BOOT_CRASH], SUCCESS], () => 5_000_000);
    const limited = harness.assign('先让 qwen 留下 degraded 证据', qwenCandidate.id);
    await waitForTerminal(harness, limited.id);
    expect(harness.statusOf(limited.id)?.status).toBe('failed');

    const task = harness.assign('启动崩溃后改道');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('completed');
    expect(harness.spawns).toBe(4);
    expect(harness.spawnModels.at(-1)).toBe(GLM_MODEL);
    expect(harness.stepsOf().filter((step) => step.label === BOOT_CRASH_REROUTE_STEP_LABEL)[0]?.detail).toContain(
      glmCandidate.id
    );
  });

  test('GLM degraded 不连坐 qwen：候选仍按 qwen 自己的模型快照准入', async () => {
    const harness = modelDomainHarness([RATE_LIMIT, [BOOT_CRASH], [BOOT_CRASH], SUCCESS], () => 5_000_000);
    const limited = harness.assign('先让 GLM 留下 degraded 证据', glmCandidate.id);
    await waitForTerminal(harness, limited.id);

    const task = harness.assign('qwen 不应被 GLM 连坐');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('completed');
    expect(harness.spawnModels.at(-1)).toBe(QWEN_MODEL);
  });

  test('唯一 qwen 候选 degraded 未到期 ⇒ 既有 boot-crash 耗尽路径，主任务零改道业务 spawn', async () => {
    const harness = modelDomainHarness(
      [RATE_LIMIT, [BOOT_CRASH], [BOOT_CRASH], SUCCESS],
      () => 5_000_000,
      [qwenCandidate]
    );
    const limited = harness.assign('先让唯一候选 degraded', qwenCandidate.id);
    await waitForTerminal(harness, limited.id);
    const before = harness.spawns;

    const task = harness.assign('没有健康候选');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('failed');
    expect(harness.statusOf(task.id)?.output.startsWith(`${BOOT_CRASH_FAILURE_PREFIX}：`)).toBe(true);
    expect(harness.spawns - before).toBe(2); // 原车道首发 + 同车道重拉；没有第三次改道业务 spawn
    expect(harness.stepsOf().filter((step) => step.label === BOOT_CRASH_REROUTE_STEP_LABEL)).toHaveLength(0);
  });

  test('qwen degraded 但心跳已到期 ⇒ 保留既有试通语义，仍可成为候选', async () => {
    let at = 5_000_000;
    const harness = modelDomainHarness([RATE_LIMIT, [BOOT_CRASH], [BOOT_CRASH], SUCCESS], () => at);
    const limited = harness.assign('先让 qwen degraded', qwenCandidate.id);
    await waitForTerminal(harness, limited.id);
    at += 60_001;

    const task = harness.assign('心跳到期后试通');
    await waitForTerminal(harness, task.id);

    expect(harness.statusOf(task.id)?.status).toBe('completed');
    expect(harness.spawnModels.at(-1)).toBe(QWEN_MODEL);
  });
});
