/**
 * 文件职责：父会话撤单（task_cancel 与编组解耦）的 **src 接线面**三态钉子
 *   （@since task_1798237110467_6 · mission_1798089710171_23 的 R3 续作 · task_1798245784271_1）。
 *
 * 本文件钉三件事（接线面 = core 在办撤单入口 + app 停止/撤单收尾链 + 编组检查点留痕）：
 *   ① 显式撤单 ⇒ 任务落 **cancelled**（既有终态，不新增第七态）+ **编组不连坐**（编组保持原相位）；
 *   ② worker 真失败 ⇒ 连坐语义**逐字照旧**（编组照旧被连坐中止，来源 task-failed）；
 *   ③ 撤单原因**落检查点**（编组检查点留痕「父会话撤单（任务 cancelled）：…」）。
 *
 * 判据单源（一个字都不在这里另写）：
 *   - 撤单来源 → 收尾相位：@stratix-rts/task-engine 的 task-cancel.ts（cancelOriginOfReason /
 *     taskCancelSettlementOf / parentCancelTaskOutput / missionParentCancelNote）；
 *   - 编组处置：@stratix-rts/task-engine 的 missionDispositionForTaskFailure；
 *   - 编组连坐动作：src/stratix-gateway/service/mission-report.ts 的 settleMissionFromTaskReport
 *     —— **真实连坐路径**，不是替身（替身会让「没连坐」与「连坐了」长得一样）。
 *
 * 红线：既有 worker-fail 连坐语义、三审计入口、交付门禁一个字不动 —— 本文件只钉住它们
 *   「没被本单改坏」这件事。
 */

import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CoreStore } from '../../core/store';
import type { AgentKind, CharacterTask, CharacterView, DetectedAgent, UnitView } from '../../core/types';
import { settleMissionFromTaskReport } from '../../stratix-gateway/service/mission-report';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import {
  createTaskService,
  type TaskPersistRecord,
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
  externalSessionId: 'chat-sess-1',
};

/** 战场单位（编组任务要指派到**在档**的单位上 —— 指派名单对不上 ⇒ 编组任务落 draft）。 */
const unit: UnitView = {
  id: 'u-1',
  name: '阿尔法小队',
  status: 'idle',
  missionId: null,
  power: 1,
  characterId: 'ch-1',
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

interface SpawnRecord {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
}

type Script = (record: SpawnRecord) => AsyncGenerator<TransportEvent>;

/** 脚本化脚本：吐固定事件序列。 */
function scripted(...events: TransportEvent[]): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    for (const event of events) yield event;
  };
}

/**
 * 可中止脚本：吐一条 message 后**等 AbortSignal**，被中止时按 transport 的既有口径收尾
 * （error{aborted}）—— 复刻 cli-transport 的终止路径（真实实现里是 killTree 杀进程树）。
 */
function abortableScript(message = '开工了'): Script {
  return async function* script(record): AsyncGenerator<TransportEvent> {
    yield { type: 'message', text: message };
    const signal = record.options?.signal;
    if (!signal) return;
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    yield { type: 'error', message: '调用被取消，已终止进程', code: 'aborted' };
  };
}

/** worker 真失败脚本（非中止来源 ⇒ 既有失败口径：落 failed ⇒ 编组连坐）。 */
function failingScript(code: 'nonzero_exit' | 'cli_error' = 'nonzero_exit'): Script {
  return async function* script(): AsyncGenerator<TransportEvent> {
    yield { type: 'message', text: '开工了' };
    yield { type: 'error', message: 'worker 崩了', code };
  };
}

/** 打桩 transport 工厂（按调用次序消耗脚本；用尽后复用最后一个）。 */
function makeFactory(scripts: Script[]): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  let index = 0;
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, options });
      const script = scripts[Math.min(index, scripts.length - 1)];
      index += 1;
      return script({ prompt, options });
    },
  });
  return { factory, calls };
}

/** 事件循环推进若干拍（服务里的收尾是若干个 await 串起来的）。 */
async function flush(times = 32): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

interface Harness {
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly missionManager: ReturnType<typeof createMissionManager>;
  readonly store: CoreStore;
  readonly persisted: TaskPersistRecord[];
  /** 终态回报（onTaskSettled）收到的记录 —— failed 汇报面走这条路，cancelled **不走**。 */
  readonly settled: TaskPersistRecord[];
  task(taskId: string): CharacterTask | undefined;
  mission(missionId: string): { phase: string; checkpoints: readonly { note: string }[] } | undefined;
}

let idSeq = 0;
const harnessStops: Array<() => void> = [];

function makeHarness(scripts: Script[]): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [character],
    units: [unit],
    detectedAgents: [detectedClaude],
  }));
  const clock = (): number => 1234;
  const manager = createTaskManager({
    store,
    now: clock,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const missionManager = createMissionManager({
    store,
    now: clock,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const { factory } = makeFactory(scripts);
  const persisted: TaskPersistRecord[] = [];
  const settled: TaskPersistRecord[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: (record) => persisted.push(record),
    onTaskSettled: (record) => settled.push(record),
    // 编组回报面用**真实连坐路径**（settleMissionFromTaskReport）：
    //   替身会让「没连坐」与「连坐了」长得一样 ⇒ 这条钉子就白钉了。
    onMissionSettled: (record) => {
      if (!record.missionId) return;
      settleMissionFromTaskReport(
        { store, mission: missionManager, logger: () => undefined },
        {
          taskId: record.id,
          status: record.status,
          missionId: record.missionId,
          output: record.output,
        },
      );
    },
    // 编组域写口（检查点留痕用）—— 与真实宿主同款（main-entry / stratix-service 都传 core manager）。
    missionReassign: missionManager,
    pushNotice: (notice) => store.pushNotice(notice),
  });
  const stop = service.start();
  harnessStops.push(stop);
  return {
    service,
    manager,
    missionManager,
    store,
    persisted,
    settled,
    task: (taskId) => store.getState().tasks?.find((item) => item.id === taskId),
    mission: (missionId) => {
      const found = store.getState().missions?.find((item) => item.id === missionId);
      if (!found) return undefined;
      return { phase: found.phase, checkpoints: found.checkpoints ?? [] };
    },
  };
}

afterEach(() => {
  while (harnessStops.length > 0) {
    const stop = harnessStops.pop();
    try {
      stop?.();
    } catch {
      // 夹具收尾失败不影响断言（服务停止是 fire-and-forget）。
    }
  }
});

/** 立一条在跑的编组任务（pending → accept ⇒ running），返回 mission id。 */
function startMission(h: Harness): string {
  const mission = h.missionManager.createMission({ title: '编组单', unitIds: ['u-1'] });
  expect(mission).not.toBeNull();
  const missionId = (mission as { id: string }).id;
  h.missionManager.decideMission(missionId, 'accept');
  expect(h.mission(missionId)?.phase).toBe('running');
  return missionId;
}

/** 派一条挂载到编组任务的角色任务。 */
function assignMounted(h: Harness, missionId: string, prompt = '干活'): CharacterTask {
  const task = h.manager.assignTask({ characterId: 'ch-1', prompt, missionId });
  expect(task).not.toBeNull();
  return task as CharacterTask;
}

// ============================================================================
// ① core 在办撤单入口（manager.cancelTaskInFlight）
// ============================================================================

describe('core 在办撤单入口（cancelTaskInFlight）', () => {
  test('running ⇒ cancelled：撤单原因进任务 output（父会话撤单：…），且只认在办相位', () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({ ...state, characters: [character], units: [unit] }));
    const manager = createTaskManager({ store, now: (): number => 1234, createId: (p) => `${p}_x` });
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '干活' });
    expect(task).not.toBeNull();
    manager.startTask((task as CharacterTask).id);

    const outcome = manager.cancelTaskInFlight((task as CharacterTask).id, '派错了单');
    expect(outcome.ok).toBe(true);
    const stored = store.getState().tasks?.find((item) => item.id === (task as CharacterTask).id);
    expect(stored?.status).toBe('cancelled');
    // 撤单原因进 output（审计可见）：前缀与文案单源在 @stratix-rts/task-engine 的 task-cancel.ts。
    expect(stored?.output).toBe('父会话撤单：派错了单');
    expect(stored?.cancelledAt).toBe(1234);
  });

  test('排队取消口径原样：cancelTaskInFlight 不认 queued（排队取消走既有 cancelTask 那条路）', () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({ ...state, characters: [character], units: [unit] }));
    const manager = createTaskManager({ store, now: (): number => 1234, createId: (p) => `${p}_x` });
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '干活' }) as CharacterTask;

    const outcome = manager.cancelTaskInFlight(task.id, '派错了单');
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('排队任务不该走在办撤单入口');
    expect(outcome.code).toBe('not-inflight');
    expect(outcome.status).toBe('queued');
  });

  test('终态 / 不存在：历史不改写（not-inflight / not-found）', () => {
    resetBus();
    const store = createStore();
    store.setState((state) => ({ ...state, characters: [character], units: [unit] }));
    const manager = createTaskManager({ store, now: (): number => 1234, createId: (p) => `${p}_x` });
    const task = manager.assignTask({ characterId: 'ch-1', prompt: '干活' }) as CharacterTask;
    manager.startTask(task.id);
    manager.completeTask(task.id, '干完了');

    const onTerminal = manager.cancelTaskInFlight(task.id, '派错了单');
    expect(onTerminal.ok).toBe(false);
    if (!onTerminal.ok) expect(onTerminal.code).toBe('not-inflight');

    const missing = manager.cancelTaskInFlight('task_不存在', '派错了单');
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe('not-found');
      expect(missing.status).toBeNull();
    }
  });
});

// ============================================================================
// ②③ 服务收尾链：显式撤单 ⇒ cancelled + 不连坐 + 原因落检查点；worker 失败连坐照旧
// ============================================================================

describe('父会话撤单的收尾链（service 接线面）', () => {
  test('显式撤单 ⇒ 任务落 cancelled（不是 failed）+ 编组不连坐（保持 running）+ 原因落检查点', async () => {
    const h = makeHarness([abortableScript()]);
    const missionId = startMission(h);
    const task = assignMounted(h, missionId, '跑很久的活');
    await flush();
    expect(h.task(task.id)?.status).toBe('running');

    // 网关工具层透传的撤单意图：停止原因带「父会话撤单：」判据前缀。
    const outcome = await h.service.stopTask(
      task.id,
      '父会话撤单：任务已被 driver「external:mcp」请求停止：派错了单',
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('应当撤单成功');
    await flush();

    // ① 任务终态：cancelled（既有终态，不新增第七态）；撤单原因进 output。
    const stored = h.task(task.id);
    expect(stored?.status).toBe('cancelled');
    expect(stored?.output).toContain('父会话撤单：');
    expect(stored?.output).toContain('派错了单');
    // 失败口径的字样一个字都不该出现（那是「跑砸了」的文案）。
    expect(stored?.output).not.toContain('已中断：');

    // ① 编组不连坐：编组保持原相位（可原地重派），没有被烧成 cancelled 墓碑。
    expect(h.mission(missionId)?.phase).toBe('running');
    // 撤单不汇报失败 ⇒ 终态回报面（连坐的入口）根本没被触发。
    expect(h.settled.filter((r) => r.id === task.id)).toHaveLength(0);

    // ③ 撤单原因落编组检查点（编组不动这件事要留痕）。
    const notes = (h.mission(missionId)?.checkpoints ?? []).map((c) => c.note);
    expect(notes.some((note) => note.includes('父会话撤单（任务 cancelled）'))).toBe(true);
    expect(notes.some((note) => note.includes('派错了单'))).toBe(true);

    // 落库快照照常（审计可见）：cancelled 相位也进库。
    expect(h.persisted.filter((r) => r.id === task.id && r.status === 'cancelled').length).toBeGreaterThan(0);
  });

  test('worker 真失败 ⇒ 连坐语义逐字照旧（任务 failed + 编组照旧被连坐中止）', async () => {
    const h = makeHarness([failingScript()]);
    const missionId = startMission(h);
    const task = assignMounted(h, missionId, '跑砸的活');
    await flush();

    const stored = h.task(task.id);
    // 任务如实落 failed（既有六态之一）。
    expect(stored?.status).toBe('failed');
    // 终态回报面被触发（连坐的入口）—— 与撤单那条路形成对照。
    expect(h.settled.filter((r) => r.id === task.id)).toHaveLength(1);
    // 编组照旧被连坐中止（cancelled 墓碑）—— 这一条是红线，本单一个字都没动。
    expect(h.mission(missionId)?.phase).toBe('cancelled');
  });

  test('普通停止（非父会话撤单）⇒ 既有口径原样（落 failed，不是 cancelled）', async () => {
    const h = makeHarness([abortableScript()]);
    const missionId = startMission(h);
    const task = assignMounted(h, missionId, '跑很久的活');
    await flush();
    expect(h.task(task.id)?.status).toBe('running');

    // 停止原因**不带**判据前缀 ⇒ 不是父会话撤单 ⇒ 既有失败口径逐字不变。
    const outcome = await h.service.stopTask(task.id, '任务已被 driver「external:mcp」请求停止');
    expect(outcome.ok).toBe(true);
    await flush();

    const stored = h.task(task.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.output).toContain('已中断：');
    expect(h.mission(missionId)?.phase).toBe('cancelled');
  });
});
