/**
 * 守卫测试：**输出事件预算 + 未成形宽限窗的派单面接线**
 *   （@since task_1798366434405_50 · mission_1798359647229_41）。
 *
 * 钉住的三条：
 *   ⑥ **宽限窗服务级接线**：执行体缺省 ⇒ spawn 参数带 `budgetOverflowGraceMs = DEFAULT_BUDGET_OVERFLOW_GRACE_MS`（60s）；
 *      服务级派单参数（`deps.budgetOverflowGraceMs`）给正数 ⇒ 赢过缺省；给 0 ⇒ 键**不出现**（不启用 ⇒ 传输层即刻击杀语义）。
 *   ⑦ **预算优先级链**（照 idleTimeoutMs 同一条链）：任务显式值（派单合同）> 车道画像（`LaneRule.maxOutputEvents`，
 *      按 character 命中）> 服务级 deps > 缺省不限；**不配时维持现值**（键不出现 = 行为不变）。
 *   ⑧ **与 timeout 缩放无关**：墙钟续期（steer 延时）只推 timeoutDeadlineAt，预算键不动。
 *
 * 手法：夹具照 task-service-lane.test.ts（假 transport + 真 store / 真 task manager）——
 *   验的就是**派单侧真实通路**（配置 → executionOptionsFor → spawn 参数）。
 * 传输层的宽限窗行为钉子见 `src/app/services/cli-transport/__tests__/budget-overflow-grace-window.test.ts`。
 */

import { resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { AgentKind, CharacterView, DetectedAgent } from '../../core/types';
import type { LaneRule } from '../services/cli-transport/lane-warmup';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  createTaskService,
  DEFAULT_BUDGET_OVERFLOW_GRACE_MS,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';

// ============================================================================
// 夹具（照 task-service-lane.test.ts）
// ============================================================================

const plain: CharacterView = {
  id: 'ch-plain',
  name: '照野',
  persona: 'HUD 视觉与界面。',
  level: 5,
  experience: 850,
  agentKind: 'claude-code',
  model: 'newapi/glm-5.4',
  skinId: null,
  externalSessionId: null,
};

/** 另一个不命中任何注入车道的角色。 */
const other: CharacterView = { ...plain, id: 'ch-other', name: '别人' };

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

const DONE: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null };

interface SpawnRecord {
  readonly prompt: string;
  readonly kind: AgentKind;
  readonly options?: SpawnOptions;
}

interface Harness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: CoreStore;
  readonly calls: SpawnRecord[];
  start(): void;
}

const harnessStops: Array<() => void> = [];
let idSeq = 0;

function makeHarness(deps: Partial<TaskServiceDeps> = {}): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [plain, other],
    detectedAgents: [detectedClaude],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => 0,
    createId: (prefix) => `${prefix}_${String(++idSeq).padStart(3, '0')}`,
  });
  const calls: SpawnRecord[] = [];
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, kind, options });
      return (async function* script(): AsyncGenerator<TransportEvent> {
        yield DONE;
      })();
    },
  });
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    logger: () => undefined,
    ...deps,
  });
  return {
    service,
    manager,
    store,
    calls,
    start: () => {
      harnessStops.push(service.start());
    },
  };
}

/** 派一单、等收尾、回它的 spawn 参数。 */
async function spawnOptionsFor(
  h: Harness,
  prompt: string,
  assign: Partial<Parameters<typeof h.manager.assignTask>[0]> = {}
): Promise<SpawnOptions | undefined> {
  const task = h.manager.assignTask({ characterId: 'ch-plain', prompt, ...assign });
  if (!task) throw new Error(`派发失败：${prompt}`);
  await waitFor(() => h.store.getState().tasks?.find((item) => item.id === task.id)?.status === 'completed', prompt);
  // prompt 会被派单上下文块包裹 ⇒ 用包含匹配（同 task-service-lane 套件口径）。
  return h.calls.find((call) => call.prompt.includes(prompt))?.options;
}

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

describe('TaskService 输出预算：未成形宽限窗接线 + 预算优先级链（task_1798366434405_50）', () => {
  afterEach(() => {
    harnessStops.splice(0).forEach((stop) => stop());
    resetBus();
  });

  test('⑥ 宽限窗：缺省 60s 落到 spawn 参数；服务级参数赢过缺省；给 0 ⇒ 键不出现', async () => {
    // 执行体缺省 ⇒ 60s。
    const h = makeHarness();
    h.start();
    expect((await spawnOptionsFor(h, '宽限窗缺省'))?.budgetOverflowGraceMs).toBe(DEFAULT_BUDGET_OVERFLOW_GRACE_MS);
    expect(DEFAULT_BUDGET_OVERFLOW_GRACE_MS).toBe(60 * 1000);

    // 服务级派单参数显式给 ⇒ 赢过缺省。
    const h2 = makeHarness({ budgetOverflowGraceMs: 120_000 });
    h2.start();
    expect((await spawnOptionsFor(h2, '宽限窗服务级'))?.budgetOverflowGraceMs).toBe(120_000);

    // 给 0 = 不启用 ⇒ 键不出现（传输层即刻击杀语义逐字恢复）。
    const h3 = makeHarness({ budgetOverflowGraceMs: 0 });
    h3.start();
    expect((await spawnOptionsFor(h3, '宽限窗关闭'))?.budgetOverflowGraceMs).toBeUndefined();
  });

  test('⑦ 预算优先级链：任务显式 > 车道画像（按 character）> 服务级 deps > 缺省不限（键不出现）', async () => {
    // ④ 缺省：谁都不配 ⇒ 键不出现（不配时维持现值，行为不变）。
    const none = makeHarness();
    none.start();
    expect((await spawnOptionsFor(none, '预算缺省'))?.maxOutputEvents).toBeUndefined();

    // ③ 服务级 deps（现行「缺省 1000」的派单参数路径：不改任务面也不改车道表）。
    const serviceLevel = makeHarness({ maxOutputEvents: 1000 });
    serviceLevel.start();
    expect((await spawnOptionsFor(serviceLevel, '预算服务级'))?.maxOutputEvents).toBe(1000);

    // ② 车道画像：按 character 显式名单命中 ⇒ 车道值；未命中的角色不受影响。
    const laneRule: LaneRule = { lane: 'hud', characterIds: ['ch-plain'], maxOutputEvents: 77 };
    const laneLevel = makeHarness({ laneTable: [laneRule] });
    laneLevel.start();
    expect((await spawnOptionsFor(laneLevel, '预算车道'))?.maxOutputEvents).toBe(77);
    const otherTask = laneLevel.manager.assignTask({ characterId: 'ch-other', prompt: '预算车道未命中' });
    if (!otherTask) throw new Error('派发失败：ch-other');
    await waitFor(
      () => laneLevel.store.getState().tasks?.find((item) => item.id === otherTask.id)?.status === 'completed',
      '未命中角色收尾'
    );
    expect(laneLevel.calls.find((call) => call.prompt.includes('预算车道未命中'))?.options?.maxOutputEvents).toBeUndefined();

    // 车道值不压服务级？—— 压：车道（按 character）> 服务级 deps（与 idleTimeoutMs 同链）。
    const laneOverService = makeHarness({ laneTable: [laneRule], maxOutputEvents: 1000 });
    laneOverService.start();
    expect((await spawnOptionsFor(laneOverService, '预算车道压服务级'))?.maxOutputEvents).toBe(77);

    // ① 任务显式值（派单合同 max_output_events）> 车道 > 服务级。
    const explicit = makeHarness({ laneTable: [laneRule], maxOutputEvents: 1000 });
    explicit.start();
    expect(
      (await spawnOptionsFor(explicit, '预算任务显式', { maxOutputEvents: 500 }))?.maxOutputEvents
    ).toBe(500);
  });

  test('⑧ 预算不随 timeout 缩放：timeoutDeadlineAt 走绝对时刻，预算键与之无关', async () => {
    const h = makeHarness({ maxOutputEvents: 1000 });
    h.start();
    const options = await spawnOptionsFor(h, '预算与墙钟', { timeoutMs: 3_600_000 });
    expect(options?.timeoutMs).toBe(3_600_000);
    expect(typeof options?.timeoutDeadlineAt).toBe('number');
    expect(options?.maxOutputEvents).toBe(1000); // 绝对事件数，不按 timeout 折算
  });
});
