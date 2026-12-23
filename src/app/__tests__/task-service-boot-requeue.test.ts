/**
 * 文件职责：`TaskService.requeueOnBoot()`（开机重新入队，mission_1796650455800_8）的单测 ——
 *   服务重启后，世界态恢复进 store 的合法 queued 任务要重新交给任务泵（等价于重放 task.queued），
 *   不永久停在 queued：
 *     ① 只交还 queued（评估前缀除外），createdAt 早的在前；running / completed / failed / 评估单一个不碰；
 *     ② 幂等：再调一次返回空数组、transport 调用次数不变；已在本进程内存队列里排队的也不重复入；
 *     ③ tasks 缺省（老快照 / 裁剪态）⇒ 空数组、不抛；
 *     ④ 日志恰一行、只出现任务 id（不出现提示词）；0 条时没有这一行；id 超过 20 个只列前 20 个；
 *     ⑤ 同一角色两条 queued ⇒ 并发仍为 1（第二条等第一条收尾才进 transport）。
 * 夹具照 task-service.test.ts 的任务泵写法：假 transport（脚本化 / 可挂起）+ 真 store / 真 task manager。
 * 「重启」的模拟：任务先落进 store（执行环尚未 start ⇒ 总线上的 task.queued 没人接），再 start。
 * 禁止事项：不改既有用例；不 mock task-service 内部（验的就是任务泵这一条真实通路）。
 */

import { emitState, resetBus } from '../../core/bus';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
  WorldState,
} from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  createTaskService,
  TASK_MSG_NOT_INSTALLED,
  TEAM_PLAN_EVALUATION_TASK_PREFIX,
  type RestartResumeMarker,
  type TaskTransportFactory,
} from '../services/task-service';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLeaseRef,
  TaskWorkspaceLifecycle,
} from '../services/task-workspace-lifecycle';

// ============================================================================
// 夹具
// ============================================================================

const alpha: CharacterView = {
  id: 'ch-a',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const beta: CharacterView = { ...alpha, id: 'ch-b', name: '贝塔' };

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

/** 正常收尾的一条事件（脚本化 transport 的通用尾巴）。 */
const DONE: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null };

const T0 = 1_700_000_000_000;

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

/** 挂起脚本：先吐 head，等外部 release 再吐 tail（把执行「卡在半路」验并发纪律）。 */
function gated(head: TransportEvent[], tail: TransportEvent[] = []): {
  script: Script;
  release(): void;
} {
  let resolveRelease: () => void = () => { /* 占位，start 后替换 */ };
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

interface HarnessOptions {
  readonly scripts?: Script[];
  /** getState 的 tasks 覆盖（③：模拟老快照 / 裁剪态的 tasks 缺省）。 */
  readonly tasks?: () => Pick<WorldState, 'tasks'>['tasks'];
  readonly workspaceLifecycle?: TaskWorkspaceLifecycle;
  /**
   * 探测快照覆盖（@since task_1798035212011_3：判死前置双确认的读面）。
   * 缺省 = 探测器已就 claude-code 出过结论（已装）⇒ 照旧出队开跑；
   * 给空数组 = **首轮未落地**（这一条探测器还没轮到）⇒ 不判死，任务留在队列里等。
   */
  readonly detected?: readonly DetectedAgent[];
}

interface Harness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: CoreStore;
  readonly calls: SpawnRecord[];
  /** 经 deps.logger 收到的全部日志行。 */
  readonly lines: string[];
  /** 起执行环（= 重启后 service 进程里 taskService.start() 那一下）。 */
  start(): void;
  /** 派一条任务进 store（执行环未 start 时它就停在 queued —— 重启前的存量）。 */
  seed(characterId: string, prompt: string, patch?: { readonly idempotencyKey?: string }): CharacterTask;
  setClock(at: number): void;
  statusOf(taskId: string): CharacterTask['status'] | undefined;
  markResume(taskId: string, marker: RestartResumeMarker): void;
}

let clock = 0;
let idSeq = 0;
const harnessStops: Array<() => void> = [];

function makeHarness(options: HarnessOptions = {}): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [alpha, beta],
    detectedAgents: [...(options.detected ?? [detectedClaude])],
    units: [],
  }));
  const manager = createTaskManager({
    store,
    now: () => clock,
    // 定宽 id：日志行断言用 toContain，`task_1` 不能被 `task_10` 顶替。
    createId: (prefix) => `${prefix}_${String(++idSeq).padStart(3, '0')}`,
  });
  const { factory, calls } = makeFactory(options.scripts ?? [scripted(DONE)]);
  const lines: string[] = [];
  const service = createTaskService({
    getState: () => {
      const state = store.getState();
      return 'tasks' in options ? { ...state, tasks: options.tasks?.() } : state;
    },
    createTransport: factory,
    taskManager: manager,
    logger: (line) => lines.push(line),
    ...(options.workspaceLifecycle ? { workspaceLifecycle: options.workspaceLifecycle } : {}),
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
    seed: (characterId, prompt, patch = {}) => {
      const task = manager.assignTask({ characterId, prompt, ...patch });
      if (!task) throw new Error(`派发失败：${characterId} / ${prompt}`);
      return task;
    },
    setClock: (at) => {
      clock = at;
    },
    statusOf: (taskId) => store.getState().tasks?.find((task) => task.id === taskId)?.status,
    markResume: (taskId, marker) => {
      store.setState((state) => ({
        ...state,
        tasks: state.tasks?.map((task) => task.id === taskId
          ? Object.assign({}, task, { restartResume: marker })
          : task),
      }));
    },
  };
}

/** 让微任务跑几拍（执行环是 fire-and-forget 的异步链路）。 */
async function flush(times = 24): Promise<void> {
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

const requeueLogLines = (h: Harness): string[] =>
  h.lines.filter((line) => line.includes('开机重新入队'));

// ============================================================================
// 用例
// ============================================================================

describe('TaskService.requeueOnBoot：开机把合法 queued 任务重新交给任务泵', () => {
  beforeEach(() => {
    clock = 0;
  });

  afterEach(() => {
    harnessStops.splice(0).forEach((stop) => stop());
    resetBus();
  });

  it('① 只交还 queued（评估前缀除外），createdAt 早的在前；running / completed / failed / 评估单一个不碰', async () => {
    const gate = gated([{ type: 'message', text: '开工' }], [DONE]);
    const h = makeHarness({ scripts: [gate.script] });

    // —— 重启前的世界态（执行环还没起）：六条任务都已经在 store 里 ——
    const running = h.seed('ch-a', '重启前就在跑的');
    h.manager.startTask(running.id);
    const completed = h.seed('ch-a', '早就完成的');
    h.manager.startTask(completed.id);
    h.manager.completeTask(completed.id, '做完了');
    const failed = h.seed('ch-a', '早就失败的');
    h.manager.startTask(failed.id);
    h.manager.failTask(failed.id, '没做成');
    // 评估单时间最早：排序上排第一，但它是另一条车道，不进普通执行环。
    h.setClock(T0 + 500);
    const evaluation = h.seed('ch-a', '评估单只建档不进普通执行环', {
      idempotencyKey: `${TEAM_PLAN_EVALUATION_TASK_PREFIX}boot`,
    });
    h.setClock(T0 + 2_000);
    const late = h.seed('ch-b', '晚排队的那条');
    // 故意**最后派、时间最早**：交还次序必须跟 createdAt 走，不是跟派发次序走。
    h.setClock(T0 + 1_000);
    const early = h.seed('ch-a', '早排队的那条');
    expect(h.calls).toHaveLength(0);

    h.start();
    const result = h.service.requeueOnBoot();

    expect(result.requeuedTaskIds).toEqual([early.id, late.id]);
    await flush();
    // 两个角色各收到自己那一条，经 startTask 进入 running（脚本挂在半路）。
    expect(h.calls).toHaveLength(2);
    expect(h.calls.map((call) => call.prompt)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('早排队的那条'),
        expect.stringContaining('晚排队的那条'),
      ]),
    );
    expect([early, late].map((task) => h.statusOf(task.id))).toEqual(['running', 'running']);
    // 其余四条：相位一个字不改，transport 一次都没收到它们。
    expect([evaluation, running, completed, failed].map((task) => h.statusOf(task.id))).toEqual([
      'queued', 'running', 'completed', 'failed',
    ]);
    for (const untouched of [evaluation, running, completed, failed]) {
      expect(h.calls.some((call) => call.prompt.includes(untouched.prompt))).toBe(false);
    }

    gate.release();
    await waitFor(
      () => [early, late].every((task) => h.statusOf(task.id) === 'completed'),
      '两条都收尾',
    );
    expect(h.calls).toHaveLength(2);
  });

  it('同刻（createdAt 相同）按 id 字典序交还', async () => {
    const h = makeHarness();
    h.setClock(T0);
    const first = h.seed('ch-a', '同刻甲');
    const second = h.seed('ch-b', '同刻乙');
    expect(first.createdAt).toBe(second.createdAt);
    expect(first.id < second.id).toBe(true);
    h.start();

    expect(h.service.requeueOnBoot().requeuedTaskIds).toEqual([first.id, second.id]);
    await waitFor(
      () => [first, second].every((task) => h.statusOf(task.id) === 'completed'),
      '两条都收尾',
    );
  });

  it('② 幂等：再调一次返回空数组，transport 调用次数不变', async () => {
    const h = makeHarness();
    const only = h.seed('ch-a', '就这一条');
    h.start();

    expect(h.service.requeueOnBoot().requeuedTaskIds).toEqual([only.id]);
    await waitFor(() => h.statusOf(only.id) === 'completed', '任务收尾');
    expect(h.calls).toHaveLength(1);

    expect(h.service.requeueOnBoot().requeuedTaskIds).toEqual([]);
    await flush();
    expect(h.calls).toHaveLength(1);
  });

  it('②-b 已在本进程内存队列里排队的（角色忙、store 里仍是 queued）不重复入', async () => {
    const gate = gated([{ type: 'message', text: '开工' }], [DONE]);
    const h = makeHarness({ scripts: [gate.script] });
    const first = h.seed('ch-a', '占着执行位的那条');
    const second = h.seed('ch-a', '在内存队列里等着的那条');
    h.start();

    expect(h.service.requeueOnBoot().requeuedTaskIds).toEqual([first.id, second.id]);
    await flush();
    expect(h.calls).toHaveLength(1);
    expect(h.statusOf(second.id)).toBe('queued');
    expect(h.service.queueLength('ch-a')).toBe(1);

    // 第二条在 store 里仍是 queued、但已经在内存队列里 ⇒ 不再入（队列长度不变、返回空）。
    expect(h.service.requeueOnBoot().requeuedTaskIds).toEqual([]);
    expect(h.service.queueLength('ch-a')).toBe(1);

    gate.release();
    await waitFor(() => h.statusOf(second.id) === 'completed', '第二条收尾');
    // 第二条只执行一次（没有因为重复入队而跑两遍）。
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.prompt).toContain('在内存队列里等着的那条');
  });

  it('③ tasks 缺省（老快照 / 裁剪态）⇒ 返回空数组、不抛', () => {
    const h = makeHarness({ tasks: () => undefined });
    h.seed('ch-a', 'tasks 缺省时看不见我');
    h.start();

    let result: { readonly requeuedTaskIds: readonly string[] } | undefined;
    expect(() => {
      result = h.service.requeueOnBoot();
    }).not.toThrow();
    expect(result?.requeuedTaskIds).toEqual([]);
    expect(h.calls).toHaveLength(0);
    expect(requeueLogLines(h)).toEqual([]);
  });

  it('④ 日志：恰一行、含条数与两个 id、不含提示词；0 条时没有这一行', async () => {
    const h = makeHarness();
    const mine = h.seed('ch-a', '日志用例的提示词正文甲');
    const yours = h.seed('ch-b', '日志用例的提示词正文乙');
    h.start();

    h.service.requeueOnBoot();

    const lines = requeueLogLines(h);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('[task-service] 开机重新入队 2 条排队任务：');
    expect(lines[0]).toContain(mine.id);
    expect(lines[0]).toContain(yours.id);
    expect(lines[0]).not.toContain('日志用例的提示词正文甲');
    expect(lines[0]).not.toContain('日志用例的提示词正文乙');

    // 两条都收尾后 store 里没有 queued 了 ⇒ 再调是 0 条 ⇒ 不打这一行。
    await waitFor(
      () => [mine, yours].every((task) => h.statusOf(task.id) === 'completed'),
      '两条都收尾',
    );
    h.lines.splice(0);
    expect(h.service.requeueOnBoot().requeuedTaskIds).toEqual([]);
    expect(requeueLogLines(h)).toEqual([]);
  });

  it('④-b id 超过 20 个：只列前 20 个再加「等 N 条」', async () => {
    const h = makeHarness();
    const batch = Array.from({ length: 22 }, (_, index) => h.seed('ch-a', `批量任务 ${index}号`));
    h.start();

    const result = h.service.requeueOnBoot();
    expect(result.requeuedTaskIds).toEqual(batch.map((task) => task.id));

    const lines = requeueLogLines(h);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('开机重新入队 22 条排队任务：');
    expect(lines[0]).toContain('等 22 条');
    for (const task of batch.slice(0, 20)) expect(lines[0]).toContain(task.id);
    for (const task of batch.slice(20)) expect(lines[0]).not.toContain(task.id);

    await waitFor(
      () => batch.every((task) => h.statusOf(task.id) === 'completed'),
      '22 条都收尾',
      15_000,
    );
    expect(h.calls).toHaveLength(22);
  });

  it('⑤ 同一角色两条 queued：并发仍为 1（第二条等第一条收尾才进 transport）', async () => {
    const gate = gated([{ type: 'message', text: '开工' }], [DONE]);
    const h = makeHarness({ scripts: [gate.script] });
    const first = h.seed('ch-a', '先排的那条');
    const second = h.seed('ch-a', '后排的那条');
    h.start();

    h.service.requeueOnBoot();
    await flush();

    // 第一条还卡在半路 —— 第二条不许出队。
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.prompt).toContain('先排的那条');
    expect(h.statusOf(first.id)).toBe('running');
    expect(h.statusOf(second.id)).toBe('queued');
    expect(h.service.isBusy('ch-a')).toBe(true);
    expect(h.service.queueLength('ch-a')).toBe(1);

    gate.release();
    await waitFor(() => h.calls.length === 2, '第一条收尾后第二条出队');
    expect(h.calls[1]?.prompt).toContain('后排的那条');
    await waitFor(() => h.statusOf(second.id) === 'completed', '第二条收尾');
    expect(h.calls).toHaveLength(2);
  });

  it('S2：带 restartResume 的主轮按落库 session 续接；无标记任务仍逐字传 null', async () => {
    const h = makeHarness();
    const resumed = h.seed('ch-a', '重启后续接');
    const fresh = h.seed('ch-a', '普通首发');
    h.markResume(resumed.id, { sessionId: 'session-resume', interruptedAt: T0 });
    h.start();

    h.service.requeueOnBoot();
    await waitFor(
      () => [resumed, fresh].every((task) => h.statusOf(task.id) === 'completed'),
      '续接与普通任务都收尾',
    );

    expect(h.calls).toHaveLength(2);
    expect(h.calls[0]?.options?.sessionId).toBe('session-resume');
    expect(h.calls[1]?.options?.sessionId).toBeNull();
  });

  it('S2：续接租约恢复成功 ⇒ 同一 cwd / 分支块 / session，绝不 prepare 新工作区', async () => {
    const ref: TaskWorkspaceLeaseRef = {
      taskId: '',
      directory: '/data/task-workspaces/task/worktree',
      branch: 'stratix/task',
      baseCommit: 'base-commit',
      executionEnvironment: { dataDir: '/data/execution/data', logDir: '/data/execution/logs' },
    };
    const lease: TaskWorkspaceLease = {
      cwd: ref.directory,
      branch: ref.branch,
      baseCommit: ref.baseCommit,
      executionEnvironment: ref.executionEnvironment,
      reviewDelivery: async () => null,
      settle: async () => ({
        directory: ref.directory,
        branch: ref.branch,
        headCommit: 'head-commit',
        retained: true,
        artifactDirectory: null,
      }),
    };
    const prepare = jest.fn(async (): Promise<TaskWorkspaceLease> => {
      throw new Error('续接不得新建工作区');
    });
    const restore = jest.fn(async () => lease);
    const h = makeHarness({ workspaceLifecycle: { prepare, restore } });
    const resumed = h.seed('ch-a', '恢复同一工作区');
    const marker = { ...ref, taskId: resumed.id };
    h.markResume(resumed.id, {
      sessionId: 'session-workspace',
      interruptedAt: T0,
      workspaceLeaseRef: marker,
    });
    h.start();

    h.service.requeueOnBoot();
    await waitFor(() => h.statusOf(resumed.id) === 'completed', '恢复租约后收尾');

    expect(restore).toHaveBeenCalledWith(marker);
    expect(prepare).not.toHaveBeenCalled();
    expect(h.calls[0]?.options).toMatchObject({
      sessionId: 'session-workspace',
      cwd: ref.directory,
      executionEnvironment: ref.executionEnvironment,
    });
    expect(h.calls[0]?.prompt).toContain(ref.directory);
    expect(h.calls[0]?.prompt).toContain(ref.branch);
  });

  it('S2：续接租约恢复不了 ⇒ 零 transport spawn，任务诚实 failed 且原因可读', async () => {
    const prepare = jest.fn(async (): Promise<TaskWorkspaceLease> => {
      throw new Error('不应新建工作区');
    });
    const restore = jest.fn(async (): Promise<TaskWorkspaceLease | null> => null);
    const h = makeHarness({ workspaceLifecycle: { prepare, restore } });
    const resumed = h.seed('ch-a', '租约已经找不回');
    const ref: TaskWorkspaceLeaseRef = {
      taskId: resumed.id,
      directory: '/missing/worktree',
      branch: 'stratix/missing',
      baseCommit: 'base-commit',
      executionEnvironment: {},
    };
    h.markResume(resumed.id, {
      sessionId: 'session-lost-workspace',
      interruptedAt: T0,
      workspaceLeaseRef: ref,
    });
    h.start();

    h.service.requeueOnBoot();
    await waitFor(() => h.statusOf(resumed.id) === 'failed', '恢复失败收尾');

    expect(h.calls).toHaveLength(0);
    expect(prepare).not.toHaveBeenCalled();
    const failed = h.store.getState().tasks?.find((task) => task.id === resumed.id);
    expect(failed?.output).toContain('工作区登记不一致或已回收');
    expect(failed?.output).toContain('/missing/worktree');
  });

  // ==========================================================================
  // 判死前置双确认（@since task_1798035212011_3 · mission_1797931348321_4）
  // ==========================================================================

  it('重新入队：探测器首轮未落地 ⇒ 不判死（任务留在队列等探测）；探测器落地后正常跑', async () => {
    // 开机交还那一刻，探测器还没就 claude-code 出过结论（首轮未落地）——
    //   「快照里没这一条」≠「没装」⇒ 不得判死（@since task_1798035212011_3）。
    const h = makeHarness({ detected: [] });
    const task = h.seed('ch-a', '重启后接着跑');
    h.start();

    const result = h.service.requeueOnBoot();
    expect(result.requeuedTaskIds).toEqual([task.id]); // 交还照旧（入队面不受竞态影响）
    await flush();

    expect(h.statusOf(task.id)).toBe('queued'); // 没被判死
    expect(h.calls).toHaveLength(0); // 没进 transport
    expect(h.service.queueLength('ch-a')).toBe(1); // 还在队列里等探测

    // 探测器落地（模拟 core runtime 的 state 广播：core/runtime.ts 的 store.subscribe(emitState)）
    h.store.setState((state) => ({ ...state, detectedAgents: [detectedClaude] }));
    emitState(h.store.getState());
    await waitFor(() => h.statusOf(task.id) === 'completed', '探测器落地后开跑');

    expect(h.calls).toHaveLength(1);
    expect(h.service.queueLength('ch-a')).toBe(0);
  });

  it('重新入队：探测器已出结论且明确未装 ⇒ 照旧 failed，原因不变', async () => {
    const h = makeHarness({
      detected: [{ ...detectedClaude, installed: false, status: 'not-installed', version: null, path: null }],
    });
    const task = h.seed('ch-a', 'CLI 真没装');
    h.start();

    h.service.requeueOnBoot();
    await waitFor(() => h.statusOf(task.id) === 'failed', '真缺判死');

    const failed = h.store.getState().tasks?.find((item) => item.id === task.id);
    expect(failed?.output).toBe(TASK_MSG_NOT_INSTALLED); // 原因逐字不变
    expect(h.calls).toHaveLength(0);
  });
});
