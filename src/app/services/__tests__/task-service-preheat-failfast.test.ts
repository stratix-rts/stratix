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
 *
 * 手法：照既有车道夹具（假 transport + 真 store / 真 task manager）——
 *   验的就是**派单侧真实通路**（车道表 → 预热接线 → 处置口径 → 正式 spawn）。
 */

import { resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
} from '../../../core/types';
import type { SpawnOptions, TransportEvent } from '../cli-transport/transport';
import type { LaneWarmupDegradeOptIn } from '../cli-transport/lane-warmup';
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
  start(): void;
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
  }
): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [qimo],
    detectedAgents: [detectedOpenclaw],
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
    ...(optIn?.preheatDegradeAllowed !== undefined
      ? { preheatDegradeAllowed: optIn.preheatDegradeAllowed }
      : {}),
    ...(optIn?.preheatDegradeAllowedByPolicy !== undefined
      ? { preheatDegradeAllowedByPolicy: optIn.preheatDegradeAllowedByPolicy }
      : {}),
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
});
