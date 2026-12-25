/**
 * 守卫测试：**车道（lane）** —— 预热探针 + 池容量 + 冷启动宽限接线
 *   （@since task_1797483518554_3 · mission_1797470201593_128）。
 *
 * ============ 钉住的几条（brief §2 D1 / D3 / D4）============
 *   ① **预热探针**：千问车道闲置后，**首单派前**先发 1-token ping，**等挂载完成才派正式活**；
 *   ② **不闲置不预热**（车道刚用过 ⇒ 不发 ping）；
 *   ③ **池容量 = 1**：同车道的第二个角色等前一条收尾才开跑（不判死、不失败）；
 *   ④ **非千问车道逐字不变**：不发 ping、不带冷启动宽限、不受容量约束。
 *
 * 手法：夹具照 task-service-boot-requeue.test.ts（假 transport + 真 store / 真 task manager）——
 *   验的就是**派单侧真实通路**（车道表 → 预热接线 → 容量闸 → spawn 参数）。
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
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  createTaskService,
  DEFAULT_THINKING_GRACE_MS,
  LANE_QWEN_COLD_START_GRACE_MS,
  LANE_QWEN_IDLE_BUDGET_MS,
  LANE_QWEN_IDLE_THRESHOLD_MS,
  LANE_QWEN_PING_PROMPT,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';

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

/** 负暄（同车道 ⇒ 与砌墨共用一个池）。 */
const fuxuan: CharacterView = { ...qimo, id: 'ch-fuxuan', name: '负暄' };

/** 非千问车道的角色（claude-code + 别的模型）⇒ 一切车道行为对它不存在。 */
const plain: CharacterView = {
  ...qimo,
  id: 'ch-plain',
  name: '凡人',
  agentKind: 'claude-code',
  model: 'newapi/glm-5.4',
};

const detectedOpenclaw: DetectedAgent = {
  kind: 'openclaw',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2026.12.1',
  path: '/usr/local/bin/openclaw',
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

const DONE: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null };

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

/** 挂起脚本：等外部 release 才吐事件（把执行「卡在半路」验顺序 / 并发纪律）。 */
function gated(head: TransportEvent[], tail: TransportEvent[] = []): {
  script: Script;
  release(): void;
} {
  let resolveRelease: () => void = () => { /* 占位 */ };
  const released = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  const script: Script = async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of head) yield event;
    await released;
    for (const event of tail) yield event;
  };
  return { script, release: () => resolveRelease() };
}

/** 打桩 transport 工厂：按调用次序消耗脚本（脚本用尽后复用最后一个）。 */
function makeFactory(scripts: Script[]): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  let index = 0;
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      const record: SpawnRecord = { prompt, kind, options };
      calls.push(record);
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      const run = script(record);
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
  start(): void;
  seed(characterId: string, prompt: string): CharacterTask;
  statusOf(taskId: string): CharacterTask['status'] | undefined;
}

const harnessStops: Array<() => void> = [];
let idSeq = 0;

function makeHarness(scripts: Script[], deps: Partial<TaskServiceDeps> = {}): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [qimo, fuxuan, plain],
    detectedAgents: [detectedOpenclaw, detectedClaude],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => 0,
    createId: (prefix) => `${prefix}_${String(++idSeq).padStart(3, '0')}`,
  });
  const { factory, calls } = makeFactory(scripts);
  const lines: string[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    logger: (line) => lines.push(line),
    ...deps,
  });
  return {
    service,
    manager,
    store,
    calls,
    lines,
    start: () => {
      harnessStops.push(service.start());
    },
    seed: (characterId, prompt) => {
      const task = manager.assignTask({ characterId, prompt });
      if (!task) throw new Error(`派发失败：${characterId} / ${prompt}`);
      return task;
    },
    statusOf: (taskId) => store.getState().tasks?.find((task) => task.id === taskId)?.status,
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

describe('TaskService 车道：预热探针 + 池容量 + 冷启动宽限', () => {
  afterEach(() => {
    harnessStops.splice(0).forEach((stop) => stop());
    resetBus();
    jest.useRealTimers();
  });

  test('① 车道闲置 ⇒ 首单派前发 1-token ping，挂载完成才派正式活（正式活带冷启动宽限）', async () => {
    // 第一次 spawn = 预热 ping（挂着不回话 —— 模拟端点还在挂载）；
    // 第二次 = 正式活。
    const ping = gated([], [{ type: 'message', text: '好' }, DONE]);
    const h = makeHarness([ping.script, scripted(DONE)]);
    h.start();

    const task = h.seed('ch-qimo', '正式活');
    await flush();

    // ping 已发出、还没回话 ⇒ **正式活不许发**（挂载完成才派正式活）。
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.prompt).toBe(LANE_QWEN_PING_PROMPT);
    // 正式活还没进 transport（挂载没完成就不派活）。
    expect(h.calls.some((call) => call.prompt.includes('正式活'))).toBe(false);

    // 挂载完成（ping 回话）⇒ 正式活这才开跑。
    ping.release();
    await waitFor(() => h.calls.length === 2, '正式活开跑');
    expect(h.calls[1]?.prompt).toContain('正式活');
    // 正式活带**冷启动宽限**（首 token 之前看门狗不判死）。
    expect(h.calls[1]?.options?.coldStartGraceMs).toBe(LANE_QWEN_COLD_START_GRACE_MS);
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务收尾');

    // 日志如实记了预热这件事。
    expect(h.lines.some((line) => line.includes('车道 qwen 闲置'))).toBe(true);
    expect(h.lines.some((line) => line.includes('车道 qwen 预热完成'))).toBe(true);
  });

  test('② 车道刚用过 ⇒ 不预热（不发 ping），正式活直接开跑', async () => {
    const ping = gated([], [{ type: 'message', text: '好' }, DONE]);
    const h = makeHarness([ping.script, scripted(DONE), scripted(DONE)]);
    h.start();

    const first = h.seed('ch-qimo', '第一条');
    await flush();
    ping.release();
    await waitFor(() => h.statusOf(first.id) === 'completed', '第一条收尾');

    // 第二条：车道刚用过（远不到 1h）⇒ **不发 ping**。
    const second = h.seed('ch-qimo', '第二条');
    await waitFor(() => h.statusOf(second.id) === 'completed', '第二条收尾');
    const prompts = h.calls.map((call) => call.prompt);
    expect(prompts.filter((prompt) => prompt === LANE_QWEN_PING_PROMPT)).toHaveLength(1);
    expect(prompts.filter((prompt) => prompt.includes('第二条'))).toHaveLength(1);
  });

  test('③ 池容量 = 1：同车道第二个角色等前一条收尾才开跑（不判死、不失败）', async () => {
    const ping = gated([], [{ type: 'message', text: '好' }, DONE]);
    const firstRun = gated([], [DONE]);
    const h = makeHarness([ping.script, firstRun.script, scripted(DONE)]);
    h.start();

    const first = h.seed('ch-qimo', '占着车道的那条');
    await flush();
    ping.release();
    await waitFor(() => h.calls.length === 2, '第一条进 transport');
    await waitFor(() => h.statusOf(first.id) === 'running', '第一条在跑');

    // 第二个角色（同车道）⇒ 车道在办已满 ⇒ **留在队列里**（不判死、不失败）。
    const second = h.seed('ch-fuxuan', '同车道的第二条');
    await flush();
    expect(h.calls).toHaveLength(2);
    expect(h.statusOf(second.id)).toBe('queued');

    // 前一条收尾 ⇒ 车道腾位 ⇒ 第二条这才开跑。
    firstRun.release();
    await waitFor(() => h.calls.length === 3, '第二条开跑');
    expect(h.calls[2]?.prompt).toContain('同车道的第二条');
    await waitFor(() => h.statusOf(second.id) === 'completed', '第二条收尾');
  });

  test('④ 非千问车道逐字不变：不发 ping、不带冷启动宽限', async () => {
    const h = makeHarness([scripted(DONE)]);
    h.start();

    const task = h.seed('ch-plain', '普通车道的活');
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务收尾');

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.prompt).toContain('普通车道的活');
    expect(h.calls[0]?.options?.coldStartGraceMs).toBeUndefined();
    // 预热相关的日志一个字都没有。
    expect(h.lines.some((line) => line.includes('预热'))).toBe(false);
  });

  /**
   * ⑥ 车道 idle 窗口接线（@since task_1797493732943_7）：
   *   - qwen 车道角色：spawn 参数展开 `LANE_QWEN_IDLE_BUDGET_MS`（360s）；
   *   - 非千问车道角色：**不带** `idleTimeoutMs` 键（键缺省不设 = 行为不变）；
   *   - 任务显式值压过车道值（优先级链第一位）。
   */
  test('⑥ 车道 idle 窗口接线：qwen 角色带 360s 窗；plain 角色不带；任务显式值压过车道值', async () => {
    // @since task_1797807603173_21：预热 ping 的夹具**必须回一句**（探针的口径是
    //   「拿到 message 才算成功」）—— 只吐 done 的 ping 是**如实报败**，按 R2 验收
    //   §1（预热失败缺省拒派）这条活根本派不出去，本用例就钉不到车道 idle 窗口了。
    const h = makeHarness([
      scripted({ type: 'message', text: '好' }, DONE),
      scripted(DONE),
      scripted(DONE),
    ]);
    h.start();

    // 千问车道角色：首个 spawn 是预热 ping；**正式活**才带车道 idle 窗口。
    const qwenTask = h.seed('ch-qimo', '千问车道的活');
    await waitFor(() => h.statusOf(qwenTask.id) === 'completed', '千问车道收尾');
    const qwenReal = h.calls.find((call) => call.prompt.includes('千问车道的活'));
    expect(qwenReal?.options?.idleTimeoutMs).toBe(LANE_QWEN_IDLE_BUDGET_MS);
    // 车道冷启动宽限照旧并存（画像键互不挤占）。
    expect(qwenReal?.options?.coldStartGraceMs).toBe(LANE_QWEN_COLD_START_GRACE_MS);

    // 非千问车道角色：**不带** idleTimeoutMs 键（表里没有这条车道）。
    const plainTask = h.seed('ch-plain', '普通车道的活');
    await waitFor(() => h.statusOf(plainTask.id) === 'completed', '普通车道收尾');
    const plainReal = h.calls.find((call) => call.prompt.includes('普通车道的活'));
    expect(plainReal?.options?.idleTimeoutMs).toBeUndefined();

    // 任务显式值 > 车道画像值（优先级链第一位 —— 派单面点名要赢）。
    const explicit = h.manager.assignTask({
      characterId: 'ch-qimo',
      prompt: '任务显式 idle 超时',
      idleTimeoutMs: 123_456,
    });
    if (!explicit) throw new Error('派发失败：ch-qimo / 任务显式 idle 超时');
    await waitFor(() => h.statusOf(explicit.id) === 'completed', '显式值任务收尾');
    const explicitReal = h.calls.find((call) => call.prompt.includes('任务显式 idle 超时'));
    expect(explicitReal?.options?.idleTimeoutMs).toBe(123_456);
  });

  test('⑤ 闲置阈值就是 1h：车道用过了但还没到 1h ⇒ 不预热；过了 1h ⇒ 预热', async () => {
    // 用 fake timers 只为**拨时钟**（阈值判据读 Date.now）；执行链本身是微任务，不受影响。
    jest.useFakeTimers();
    const base = 1_800_000_000_000;
    jest.setSystemTime(base);

    const ping = gated([], [{ type: 'message', text: '好' }, DONE]);
    const h = makeHarness([ping.script, scripted(DONE), scripted(DONE), ping.script]);
    h.start();

    // 第一条：车道无使用记录 ⇒ 按闲置处理 ⇒ 预热（ping 一次）。
    const first = h.seed('ch-qimo', '第一条');
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.prompt).toBe(LANE_QWEN_PING_PROMPT);
    ping.release();
    await flush(80);

    // 车道刚用过（base 时刻）⇒ 30 分钟后仍不到 1h ⇒ 不预热。
    jest.setSystemTime(base + 30 * 60 * 1000);
    const second = h.seed('ch-qimo', '第二条');
    await flush(80);
    const pingCount = h.calls.filter((call) => call.prompt === LANE_QWEN_PING_PROMPT).length;
    expect(pingCount).toBe(1);
    expect(h.calls.some((call) => call.prompt.includes('第二条'))).toBe(true);

    // 过了 1h（阈值 LANE_QWEN_IDLE_THRESHOLD_MS，锚点是**最后一次使用**＝30 分钟前那条）⇒ 又预热一次。
    jest.setSystemTime(base + 30 * 60 * 1000 + LANE_QWEN_IDLE_THRESHOLD_MS + 60_000);
    const third = h.seed('ch-qimo', '第三条');
    await flush(80);
    expect(h.calls.filter((call) => call.prompt === LANE_QWEN_PING_PROMPT).length).toBe(2);
    void first;
    void second;
    void third;
  });

  /**
   * ⑦ 静默思考期接线（@since task_1798219418614_44 · R2）：
   *   - 执行体缺省 ⇒ spawn 参数带 `thinkingGraceMs = DEFAULT_THINKING_GRACE_MS`（900s）；
   *   - 服务级派单参数（`deps.thinkingGraceMs`）显式给 ⇒ **赢过**缺省；
   *   - 键缺省不传时传输层不看门狗计时口径不变（transport 层的钉子见
   *     `src/app/services/cli-transport/__tests__/idle-thinking-grace.test.ts`）。
   */
  test('⑦ 静默思考期接线：缺省 900s 落到 spawn 参数；服务级派单参数赢过缺省', async () => {
    const h = makeHarness([scripted(DONE)]);
    h.start();

    const task = h.seed('ch-plain', '普通车道的活');
    await waitFor(() => h.statusOf(task.id) === 'completed', '任务收尾');
    expect(h.calls[0]?.options?.thinkingGraceMs).toBe(DEFAULT_THINKING_GRACE_MS);

    // 服务级派单参数显式给 ⇒ 赢过执行体缺省（缺省 900s ⇒ 给 120s）。
    const h2 = makeHarness([scripted(DONE)], { thinkingGraceMs: 120_000 });
    h2.start();
    const task2 = h2.seed('ch-plain', '服务级点名思考期');
    await waitFor(() => h2.statusOf(task2.id) === 'completed', '任务收尾');
    expect(h2.calls[0]?.options?.thinkingGraceMs).toBe(120_000);
  });
});
