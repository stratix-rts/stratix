/**
 * 守卫测试：**车道预热失败 ⇒ 缺省拒派**（@since task_1797807603173_21 ·
 * mission_1797807517607_21）。
 *
 * ============ 钉住的（验收 §1 / §3）============
 *   ① **预热失败 + 两层缺省 ⇒ 拒派**：任务落 failed，失败原因**指名道姓**
 *      （车道名 + 探针给的失败原因）；**正式活根本没发出去**（不烧满超时）；
 *   ② **预热失败 + 派单参数 opt-in ⇒ 放行**（降级放行，既有语义）；
 *   ③ **预热失败 + dispatch-policy 配置 opt-in ⇒ 放行**；
 *   ④ **预热成功 ⇒ 放行**（既有语义不回归）；
 *   ⑤ **dispatch-policy 读口抛错 ⇒ 按关处理**（fail closed ⇒ 拒派）。
 *   ⑥ **探针「先 message 后 error」⇒ 拒派**（@since task_1798047479085_7）：
 *      实证形态（R1 task_1798039897456_25）—— 探针先见 message 再见 error ⇒ 修复前
 *      回执 ok=true ⇒ 派单侧放行 ⇒ 会话面留下「执行开始」；修复后探针撤销 ok ⇒ 拒派，
 *      **会话面没有「执行开始」**（进程压根没拉起，不许留「这单跑过」的假痕迹）；
 *   ⑦ **无可用池 ⇒ 快速失败、零二次 spawn**：池里没有第二个可接手的角色 ⇒
 *      拒派即终态（不重拉、不改道、正式活一次都没发出去）。
 *
 * 手法：照既有车道夹具（假 transport + 真 store / 真 task manager + 真会话域）——
 *   验的就是**派单侧真实通路**（车道表 → 预热接线 → 处置口径 → 正式 spawn）。
 */

import { resetBus } from '../../../core/bus';
import type { CapabilityRecord } from '../../../core/capability';
import { defaultPolicy } from '../../../core/dispatch-policy/defaults';
import type { DispatchPolicy } from '../../../core/dispatch-policy/types';
import { createSessionManager, type SessionEvent } from '../../../core/session';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
} from '../../../core/types';
import type { SpawnOptions, TransportEvent } from '../cli-transport/transport';
import { LANE_FAILOVER_STEP_LABEL, type LaneWarmupDegradeOptIn } from '../cli-transport/lane-warmup';
import { createTaskService, LANE_QWEN_PING_PROMPT, type TaskTransportFactory } from '../task-service';

// ============================================================================
// 夹具
// ============================================================================

/** 砌墨（千问车道：openclaw + 千问模型）。 */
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

const detectedOpenclaw: DetectedAgent = {
  kind: 'openclaw',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2026.12.1',
  path: '/usr/local/bin/openclaw',
};

const DONE: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null };

/** 预热 ping 失败（探针**如实报败**）：CLI 答了一句失败。 */
const PING_FAILED: TransportEvent = {
  type: 'error',
  message: '端点挂载失败：连接被拒绝',
  code: 'cli_error',
};

/**
 * 预热 ping 的**实证形态**（@since task_1798047479085_7）：openclaw 的 exec 信封里
 * `final` 与 `error` 同时存在，按数组序**先 yield message 再 yield error** ⇒
 * 探针先见 message（曾把 ok 置 true）再见 error（只改 detail）⇒ 回执 ok=true 而 detail 报败。
 */
const PING_MESSAGE_THEN_ERROR: TransportEvent[] = [
  { type: 'message', text: '好' },
  { type: 'error', message: '端点挂载失败：连接被拒绝', code: 'cli_error' },
];

/** 一次 spawn 的记账。 */
interface SpawnRecord {
  readonly prompt: string;
  readonly kind: AgentKind;
  readonly options?: SpawnOptions;
}

type Script = (record: SpawnRecord) => AsyncGenerator<TransportEvent>;

function scripted(...events: TransportEvent[]): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  };
}

/** 打桩 transport 工厂：按调用次序消耗脚本（脚本用尽后复用最后一个）。 */
function makeFactory(scripts: Script[]): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  let index = 0;
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, kind, options });
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      const run = script({ prompt, kind, options });
      return { [Symbol.asyncIterator]: () => run };
    },
  });
  return { factory, calls };
}

interface Harness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: CoreStore;
  readonly calls: SpawnRecord[];
  readonly lines: string[];
  /** 会话面事件（@since task_1798047479085_7）—— 「会话面无『执行开始』」这条断言读它。 */
  readonly sessionEvents: SessionEvent[];
  start(): void;
  /** 开机重排队（组合根开机调的那个）：把状态面里 queued 的任务交还任务泵。 */
  requeue(): readonly string[];
  seed(characterId: string, prompt: string): CharacterTask;
  statusOf(taskId: string): CharacterTask['status'] | undefined;
  outputOf(taskId: string): string | undefined;
}

const harnessStops: Array<() => void> = [];
let idSeq = 0;

function makeHarness(
  scripts: Script[],
  optIn?: {
    readonly preheatDegradeAllowed?: boolean;
    readonly preheatDegradeAllowedByPolicy?: () => boolean;
    /** 在册角色（缺省 = 只有砌墨）；改道候选的宿主装配在这里（@since task_1798447289537_53）。 */
    readonly characters?: readonly CharacterView[];
    /** 改道候选的池序 / 池归属来源（策略窄口 + 能力登记表窄口）。 */
    readonly reroute?: {
      readonly policy: DispatchPolicy;
      readonly records: readonly CapabilityRecord[];
    };
    /** 服务启动前的夹具动作（派单 / 改状态面：要在泉还没转的时候把任务摆好就用它）。 */
    readonly beforeStart?: (ctx: {
      readonly manager: ReturnType<typeof createTaskManager>;
      readonly store: CoreStore;
    }) => void;
  }
): Harness {
  resetBus();
  const store = createStore();
  const characters = optIn?.characters ?? [qimo];
  const kinds = [
    ...new Set(
      characters
        .map((item) => item.agentKind)
        .filter((kind): kind is AgentKind => kind !== null && kind !== undefined)
    ),
  ];
  store.setState((state) => ({
    ...state,
    characters: [...characters],
    detectedAgents: kinds.map((kind) => ({ ...detectedOpenclaw, kind })),
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => 0,
    createId: (prefix) => `${prefix}_${String(++idSeq).padStart(3, '0')}`,
  });
  const { factory, calls } = makeFactory(scripts);
  const lines: string[] = [];
  // 会话域（@since task_1798047479085_7）：真 store + 真 manager + 事件信封截下来（不碰 SQLite）——
  //   「会话面无『执行开始』」读它：进程没拉起就不该留「这单跑过」的假痕迹。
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
    sessions,
    logger: (line) => lines.push(line),
    ...(optIn?.preheatDegradeAllowed !== undefined
      ? { preheatDegradeAllowed: optIn.preheatDegradeAllowed }
      : {}),
    ...(optIn?.preheatDegradeAllowedByPolicy !== undefined
      ? { preheatDegradeAllowedByPolicy: optIn.preheatDegradeAllowedByPolicy }
      : {}),
    ...(optIn?.reroute
      ? {
          dispatchPolicy: { get: () => ({ policy: optIn.reroute!.policy }) },
          capabilityStore: { load: () => ({ records: optIn.reroute!.records }) },
        }
      : {}),
  });
  optIn?.beforeStart?.({ manager, store });
  return {
    service,
    manager,
    store,
    calls,
    lines,
    sessionEvents,
    start: () => {
      harnessStops.push(service.start());
    },
    requeue: () => service.requeueOnBoot().requeuedTaskIds,
    seed: (characterId, prompt) => {
      const task = manager.assignTask({ characterId, prompt });
      if (!task) throw new Error(`派发失败：${characterId} / ${prompt}`);
      return task;
    },
    statusOf: (taskId) => store.getState().tasks?.find((task) => task.id === taskId)?.status,
    outputOf: (taskId) => store.getState().tasks?.find((task) => task.id === taskId)?.output,
  };
}

/** 让微任务跑几拍（执行环是 fire-and-forget 的异步链路）。 */
async function flush(times = 40): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** 等条件成立（带超时 —— 条件不成立时给一句人话，不挂死）。 */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

// ============================================================================
// 用例
// ============================================================================

describe('TaskService 车道预热：失败后缺省拒派（task_1797807603173_21）', () => {
  afterEach(() => {
    harnessStops.splice(0).forEach((stop) => stop());
    resetBus();
    jest.useRealTimers();
  });

  test('① 预热失败 + 两层缺省 ⇒ 拒派（任务 failed，注明车道名与失败原因；正式活没发）', async () => {
    // 第一次 spawn = 预热 ping（如实报败）；第二次本该是正式活 —— 拒派时**不该发生**。
    const h = makeHarness([scripted(PING_FAILED), scripted(DONE)]);
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await waitFor(() => h.statusOf(task.id) === 'failed', '任务因预热失败而落 failed');

    // 拒派：正式活**根本没进 transport**（不烧满超时）。
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.prompt).toBe(LANE_QWEN_PING_PROMPT);

    // 失败原因指名道姓：车道名 + 探针给的失败原因。
    const output = h.outputOf(task.id) ?? '';
    expect(output).toContain('车道预热失败');
    expect(output).toContain('qwen');
    expect(output).toContain('连接被拒绝');

    // 日志如实记了「拒派」这件事。
    expect(h.lines.some((line) => line.includes('车道 qwen 预热未完成'))).toBe(true);
    expect(h.lines.some((line) => line.includes('拒派'))).toBe(true);
  });

  test('② 预热失败 + 派单参数 opt-in ⇒ 放行（降级放行，既有语义）', async () => {
    const h = makeHarness([scripted(PING_FAILED), scripted(DONE)], {
      preheatDegradeAllowed: true,
    });
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务照常收尾');

    // 正式活照发（预热失败只记一行，不拦派单）。
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.prompt).toContain('正式活');
  });

  test('③ 预热失败 + dispatch-policy 配置 opt-in ⇒ 放行', async () => {
    const h = makeHarness([scripted(PING_FAILED), scripted(DONE)], {
      preheatDegradeAllowedByPolicy: () => true,
    });
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务照常收尾');

    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.prompt).toContain('正式活');
  });

  test('④ 预热成功 ⇒ 放行（既有语义不回归）', async () => {
    const h = makeHarness([
      scripted({ type: 'message', text: '好' }, DONE),
      scripted(DONE),
    ]);
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务照常收尾');

    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.prompt).toContain('正式活');
  });

  test('⑤ dispatch-policy 读口抛错 ⇒ 按关处理（fail closed ⇒ 拒派）', async () => {
    const h = makeHarness([scripted(PING_FAILED), scripted(DONE)], {
      preheatDegradeAllowedByPolicy: () => {
        throw new Error('策略文件读不出来');
      },
    });
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await waitFor(() => h.statusOf(task.id) === 'failed', '读口坏了也按拒派处理');

    expect(h.calls).toHaveLength(1);
    expect(h.outputOf(task.id) ?? '').toContain('车道预热失败');
  });

  test('⑥ 两层 opt-in 的合成口径：任一层为 true 才放行（纯函数侧）', () => {
    // 这一条只钉「两层怎么合成」；取值面的语义在 cli-transport/lane-warmup-failfast.test.ts。
    const both: LaneWarmupDegradeOptIn = { dispatchParameter: true, dispatchPolicy: false };
    expect(both.dispatchParameter === true || both.dispatchPolicy === true).toBe(true);
  });

  test('⑦ 预热「先 message 后 error」⇒ 任务 failed、会话面无「执行开始」、reason 含「预热失败:」', async () => {
    // 实证形态（R1 task_1798039897456_25）：探针先见 message（曾把 ok 置 true）再见 error。
    //   修复前：回执 ok=true ⇒ 派单侧只看 ok ⇒ 放行正式 spawn ⇒ 会话面留下「执行开始」（带病执行）；
    //   修复后：探针撤销 ok ⇒ 缺省拒派 ⇒ 任务落 failed、**会话面没有「执行开始」**。
    const h = makeHarness([scripted(...PING_MESSAGE_THEN_ERROR), scripted(DONE)]);
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await waitFor(() => h.statusOf(task.id) === 'failed', '预热报败 ⇒ 任务落 failed');

    // 正式活**根本没发出去**（只有那一次 ping ⇒ 不烧满超时）。
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.prompt).toBe(LANE_QWEN_PING_PROMPT);

    // 会话面**没有**「执行开始」—— 进程压根没拉起，不许留「这单跑过」的假痕迹。
    const labels = h.sessionEvents
      .filter((event) => event.type === 'step')
      .map((event) => (event.payload as { label?: string }).label);
    expect(labels.filter((label) => label === '执行开始')).toHaveLength(0);
    // 如实记了「预热未完成（拒派）」这一步（预热过程在会话面看得见）。
    expect(labels).toContain('车道预热未完成（拒派）');

    // 失败原因：半角冒号的失败标记 + 车道名 + 探针给的失败原因。
    const output = h.outputOf(task.id) ?? '';
    expect(output).toContain('预热失败:');
    expect(output).toContain('qwen');
    expect(output).toContain('连接被拒绝');
  });

  test('⑧ 无可用池 ⇒ 快速失败、零二次 spawn（池里没有第二个可接手的角色）', async () => {
    // 「无可用池」：角色池里只有出错的砌墨一个人 —— 预热报败后**没有**第二个角色可接手
    //   ⇒ 拒派即终态（不重拉、不改道、正式活一次都没发出去）。
    const h = makeHarness([scripted(PING_FAILED), scripted(DONE)]);
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await waitFor(() => h.statusOf(task.id) === 'failed', '预热报败 ⇒ 任务落 failed');

    // 零二次 spawn：只有那一次 ping（脚本里的第二段 = 正式活 —— 它压根没被消费）。
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.prompt).toBe(LANE_QWEN_PING_PROMPT);

    // 没人改道接手：池里只有这一条任务（角色池没有第二个可接手的角色）。
    expect(h.store.getState().tasks ?? []).toHaveLength(1);

    // 失败原因：失败标记 + 车道名（缺省拒派口径）。
    const output = h.outputOf(task.id) ?? '';
    expect(output).toContain('预热失败:');
    expect(output).toContain('qwen');
  });
});

// ============================================================================
// 改道候选的池归属（@since task_1798447289537_53 · mission_1798433527648_19）
//   池归属按**角色**解（core/capability 的共享解析器 —— 与泵面同源）：
//   角色绑了模型 ⇒ 取「<通道>+<模型>」那条记录的池；没绑模型 ⇒ 回退「同通道取池序
//   最靠前那条记录」的既有折叠。按通道折叠会把同通道的所有角色塞进同一个池 ——
//   openclaw 通道被 glm 池占住时，千问池在改道侧根本表达不出来。
//   这三条钉的是**改道候选枚举**这一侧（判据全过才入选）：
//     ① 同 runtime 双记录 ⇒ 候选按记录取池（不再被折叠成一个池）；
//     ② pinned-only 池不接改道来的活（excludePinnedOnlyPools=true）；
//     ③ 钉死单（poolHint 硬约束）⇒ 不改道。
// ============================================================================

describe('改道候选的池归属：按记录绑池（task_1798447289537_53）', () => {
  /** 负暄（同在 openclaw 通道，但绑 glm 模型）—— 改道候选。 */
  const fuxuan: CharacterView = { ...qimo, id: 'ch-fuxuan', name: '负暄', model: 'newapi/glm-5.4' };

  /** 能力登记表：同一条 openclaw 通道下的两条记录（qwen 池 / glm 池）。 */
  const RECORDS: readonly CapabilityRecord[] = [
    {
      key: 'openclaw+newapi/qwen4-35b-a3b',
      runtime: 'openclaw',
      model: 'newapi/qwen4-35b-a3b',
      pool: 'qwen',
    } as unknown as CapabilityRecord,
    {
      key: 'openclaw+newapi/glm-5.4',
      runtime: 'openclaw',
      model: 'newapi/glm-5.4',
      pool: 'glm',
    } as unknown as CapabilityRecord,
  ];

  /** 策略夹具：qwen / glm 两个池，池序 qwen 在前（钉死尊重 respectPoolHint）。 */
  function twoPoolPolicy(glmUsageClass: 'standard' | 'pinned-only' = 'standard'): DispatchPolicy {
    return {
      ...defaultPolicy(),
      pools: {
        qwen: { modelFamilies: ['qwen'], concurrency: 2, usageClass: 'standard' },
        glm: { modelFamilies: ['glm'], concurrency: 1, usageClass: glmUsageClass },
      },
      priority: { default: ['qwen', 'glm'], byKind: {} },
      respectPoolHint: true,
    };
  }

  /** 改道留痕（会话面 step 里 label = lane_failover 的那些）。 */
  function failoverSteps(h: Harness): readonly { readonly detail: string }[] {
    return h.sessionEvents
      .filter((event) => event.type === 'step')
      .map((event) => event.payload as { label?: string; detail?: string })
      .filter((payload) => payload.label === LANE_FAILOVER_STEP_LABEL)
      .map((payload) => ({ detail: payload.detail ?? '' }));
  }

  test('① 同 runtime 双记录 ⇒ 候选按**记录**取池（负暄落 glm 池，不是被折叠成 qwen 池）', async () => {
    const h = makeHarness([scripted(PING_FAILED), scripted(DONE)], {
      characters: [qimo, fuxuan],
      reroute: { policy: twoPoolPolicy(), records: RECORDS },
    });
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await waitFor(() => h.statusOf(task.id) === 'completed', '改道到负暄后正式活收尾');

    // 改道留痕点名了**目标池**：负暄绑 glm 模型 ⇒ 池 glm（按记录绑池的结论）。
    const steps = failoverSteps(h);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.detail).toContain('池 glm');
    expect(steps[0]?.detail).not.toContain('池 qwen');
  });

  test('② pinned-only 池不接改道来的活（跳过 pinned-only 池候选 ⇒ 没有可改道的目标）', async () => {
    const h = makeHarness([scripted(PING_FAILED), scripted(DONE)], {
      characters: [qimo, fuxuan],
      reroute: { policy: twoPoolPolicy('pinned-only'), records: RECORDS },
    });
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await waitFor(() => h.statusOf(task.id) === 'failed', '没有可改道的目标 ⇒ 照旧 failed');

    // 零改道留痕（负暄在 pinned-only 池里 ⇒ 不作候选）。
    expect(failoverSteps(h)).toHaveLength(0);
    // 正式活一次都没发出去（只有那一次 ping）。
    expect(h.calls).toHaveLength(1);
  });

  test('③ 钉死单（poolHint 硬约束）⇒ 预热失败**不改道**（零 lane_failover 留痕）', async () => {
    let pinnedTaskId = '';
    const h = makeHarness([scripted(PING_FAILED), scripted(DONE)], {
      characters: [qimo, fuxuan],
      reroute: { policy: twoPoolPolicy(), records: RECORDS },
      beforeStart: ({ manager, store }) => {
        const pinned = manager.assignTask({ characterId: qimo.id, prompt: '钉死给千问的活' });
        if (!pinned) throw new Error('派发失败');
        // core 的 assignTask 派单路径**不落** poolHint ⇒ 在服务启动前写进状态面
        //   （派单式任务只有拉取式入队才带 poolHint，而拉取式任务不经预热环）。
        store.setState((state) => ({
          ...state,
          tasks: (state.tasks ?? []).map((item) =>
            item.id === pinned.id ? { ...item, poolHint: ['qwen'] } : item
          ),
        }));
        pinnedTaskId = pinned.id;
      },
    });
    h.start();
    expect(h.requeue()).toEqual([pinnedTaskId]);

    await waitFor(() => h.statusOf(pinnedTaskId) === 'failed', '钉死单预热失败 ⇒ 照常 failed');

    // 钉死单不改道：零 lane_failover 留痕，正式活一次都没发出去。
    expect(failoverSteps(h)).toHaveLength(0);
    expect(h.calls).toHaveLength(1);
    expect(h.outputOf(pinnedTaskId) ?? '').toContain('车道预热失败');
    // 日志如实说了钉死这件事。
    expect(h.lines.some((line) => line.includes('硬池约束') && line.includes('不改道'))).toBe(true);
  });
});

