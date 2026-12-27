/**
 * 文件职责：**纯报告豁免交付的并回重 settle**（m30-R2 · task_1797884477841_3）的验收单测 ——
 *   ① 豁免交付（信封改动全在 reports/ 下，含空改动集）+ 名下任务全结算 ⇒
 *      读路径 / merge 回调两条触发面都能把待复核的编组任务受控关成 done（先检查点留痕、
 *      再走 core 的 mission.complete —— 相位机与两道门真跑一遍，不打桩相位）；
 *   ② 代码型交付（信封带 src/ 改动）探针判「未并回」⇒ 维持 awaiting_review，**一条**「未关单」
 *      留痕点名未并回交付（@since task_1798364400389_41 改口径：原先静默直返）；
 *      探针判「判不了」⇒ 维持 awaiting_review、无留痕（不猜）；
 *   ③ 防误关面：结算门（名下还有活儿）、无交付证据（空壳单）、缺端口（stdio 形态宿主）
 *      ⇒ 行为与此前逐字不变。
 *   ⑥ 关单裁决收敛（@since task_1798364400389_41 · mission_1798355127252_16）：豁免只救报告、
 *      提交前先量 core 那道门、同类裁决不重复留痕 —— 见文末「关单裁决收敛」describe。
 * 输入：真 core store + 真 core mission manager（注入假血统守门）+ 真 MCP 工具面 +
 *   假 TaskResultService（信封注入）+ host.dispatchCommand 桥到真 manager。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core 关单 —— 自动关单要真的过一遍相位机与需求门（否则测的是「回执长得对」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 既有断言只在 SPEC 明改口径处改动（② 的「无留痕」→「一条未关单留痕」），其余逐字不动。
 */

import {
  createMissionManager,
  setMissionDeliveryLineageGuard,
  setMissionExternalHomeReader,
  type MissionDeliveryLineageGuard,
  type MissionLineageVerdict,
  type MissionManager,
} from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionView, TaskStatus, UnitView } from '../../../core/types';
import type { TaskResultEnvelope, TaskResultService } from '../../../app/services/task-result';
import { createCoreMcpHost } from '../context';
import { missionStatusTool } from '../tools/mission';
import {
  settleExemptDeliveriesOnMerge,
  settleExemptDeliveriesOnStatusRead,
} from '../tools/mission-exempt-settle';
import type { McpHost } from '../types';

const UNITS: UnitView[] = [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }];

/**
 * 假血统守门：settle（收尾）时刻用的口径 ——
 *   `exempt` = 纯报告豁免（verdict.ok=true 且 skipped 非空 ⇒ **不留任何检查点**，
 *   正是既有重评路走不进、本支路要救的形态）；
 *   `undecided` = 判不了（写「交付血统未判」检查点 —— 同样不是血统检查点，重评路也不认）。
 */
function exemptVerdict(taskId: string, commit: string): MissionLineageVerdict {
  return {
    ok: true,
    violations: [],
    skipped: [`任务 ${taskId}：commit ${commit} 不在 master 血统，但交付是纯报告（豁免）`],
    onMaster: [],
  };
}

function undecidedVerdict(taskId: string, commit: string): MissionLineageVerdict {
  return {
    ok: true,
    violations: [],
    skipped: [`任务 ${taskId}：commit ${commit} 判不了（origin/master 缺失或 git 不可用，跳过）`],
    onMaster: [],
  };
}

/**
 * 收尾时刻「已并回」的守门口径（verdict.ok、skipped 空 ⇒ **零检查点**）——
 *   对应「豁免交付 settle 无任何留痕」的另一形态（交付 commit 当时就已在基线血统上）。
 */
function onMasterVerdict(taskId: string, commit: string): MissionLineageVerdict {
  return { ok: true, violations: [], skipped: [], onMaster: [{ taskId, commit }] };
}

/** 假任务结果信封（TaskResultEnvelope 的最小形状 —— 只带本支路读的键）。 */
function envelopeOf(options: {
  readonly taskId: string;
  readonly files: readonly { path: string; added: number; removed: number }[];
  readonly headCommit: string | null;
  readonly branch?: string;
  readonly baseCommit?: string;
}): TaskResultEnvelope {
  return {
    taskId: options.taskId,
    status: 'completed',
    createdAt: 1_000,
    startedAt: 1_100,
    endedAt: 1_200,
    workspace: options.headCommit
      ? {
          path: '/tmp/ws',
          branch: options.branch ?? 'stratix/task-1',
          baseCommit: options.baseCommit ?? 'base0001',
          headCommit: options.headCommit,
          wipCommit: null,
        }
      : null,
    changes: { files: options.files, untracked: [] },
  } as unknown as TaskResultEnvelope;
}

/** 假 TaskResultService：只实现 get（其余按契约抛错 —— 本支路不该碰到）。 */
function fakeTaskResults(
  envelopes: Readonly<Record<string, TaskResultEnvelope | null>>
): TaskResultService {
  return {
    get: async (taskId: string) => envelopes[taskId] ?? null,
    list: async () => {
      throw new Error('本夹具不支持 list');
    },
    wait: async () => {
      throw new Error('本夹具不支持 wait');
    },
  };
}

interface SetupOptions {
  /** taskId → 信封（缺 taskResults 键 = 该任务读不到信封）。 */
  readonly envelopes?: Readonly<Record<string, TaskResultEnvelope | null>>;
  /** 代码型交付的血统探针桩（true=已并回 / false=未并回 / null=判不了；缺省 = 没接探针）。 */
  readonly lineage?: (headCommit: string, baseCommit: string) => boolean | null;
  /** 不给宿主挂 taskResults（stdio 形态宿主）。 */
  readonly withoutTaskResults?: boolean;
  /**
   * core 血统守门走**登记处**（@since task_1798364400389_41）：给了这个键 ⇒ manager 不再注入构造参数
   *   守门（与生产组合根 stratix-service 同形：completeMission 缺省问登记处），并把这份守门登记上去 ——
   *   读面预判与 core 关单那一刻问的就是同一份。调用方负责在 afterEach 撤下（setMissionDeliveryLineageGuard(null)）。
   */
  readonly registryGuard?: MissionDeliveryLineageGuard;
}

function setup(options: SetupOptions = {}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const useRegistry = Object.prototype.hasOwnProperty.call(options, 'registryGuard');
  if (useRegistry) setMissionDeliveryLineageGuard(options.registryGuard ?? null);
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    // 收尾时刻的守门口径：缺省按纯报告豁免（verdict.ok、skipped 非空 ⇒ 只留「交付血统未判」
    //   检查点 —— 不是血统检查点，既有重评路照样走不进：本支路救的正是这一形态）。
    ...(useRegistry
      ? {}
      : {
          deliveryLineageGuard: (mission) => {
            const task = (store.getState().tasks ?? []).find((item) => item.missionId === mission.id);
            return exemptVerdict(task?.id ?? 'task-1', 'abc1234');
          },
        }),
    lineageReevaluationCooldownMs: 0,
  });
  const commandLog: string[] = [];
  const baseHost = createCoreMcpHost({ store });
  const host: McpHost = {
    ...baseHost,
    // 命令桥：dispatchCommand 直连真 manager（生产是总线 → runtime handleCommand 同步转译）。
    dispatchCommand: (command) => {
      commandLog.push(command.type);
      if (command.type === 'mission.complete') {
        manager.completeMission(command.missionId);
        return;
      }
      if (command.type === 'mission.checkpoint') {
        manager.checkpointMission(command.missionId, command.note);
        return;
      }
      throw new Error(`本夹具不支持命令 ${command.type}`);
    },
    ...(options.withoutTaskResults
      ? {}
      : { taskResults: fakeTaskResults(options.envelopes ?? {}) }),
    ...(options.lineage ? { deliveryLineage: options.lineage } : {}),
  };
  return { store, manager, host, commandLog };
}

/** 立一条编组任务并推到**待复核**（awaiting_review），名下挂一条 completed 角色任务。 */
function reviewMission(
  store: CoreStore,
  manager: MissionManager,
  taskStatus: TaskStatus = 'completed'
): MissionView {
  const mission = manager.createMission({ title: '豁免重评验收单', unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  const task: CharacterTask = {
    id: 'task-1',
    characterId: 'ch-1',
    prompt: '交付（纯报告）',
    status: taskStatus,
    createdAt: 1_000,
    startedAt: 1_050,
    endedAt: 1_200,
    output: '',
    missionId: mission.id,
  };
  store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), task] }));
  expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  return mission;
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

function checkpointNotes(store: CoreStore, missionId: string): readonly string[] {
  return (missionOf(store, missionId)?.checkpoints ?? []).map((checkpoint) => checkpoint.note);
}

interface StatusData {
  mission?: { id: string; phase: string };
}

async function callStatus(host: McpHost, missionId: string): Promise<StatusData> {
  const result = await missionStatusTool.handler({ mission_id: missionId }, host);
  const envelope = result.structuredContent as { ok: boolean; data: StatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 纯报告豁免交付的缺省信封（改动全在 reports/ 下）。 */
function reportEnvelope(taskId = 'task-1'): TaskResultEnvelope {
  return envelopeOf({
    taskId,
    files: [{ path: 'reports/weak-model/done.md', added: 12, removed: 0 }],
    headCommit: 'abc1234',
  });
}

describe('纯报告豁免交付的并回重 settle（m30-R2）· 读路径触发面', () => {
  test('① 豁免交付（reports/ 下）⇒ 读状态时受控关单（awaiting_review → done）+ 检查点留痕', async () => {
    const { store, manager, host, commandLog } = setup({ envelopes: { 'task-1': reportEnvelope() } });
    const mission = reviewMission(store, manager);
    // 前提：豁免形态的收尾只留「交付血统未判」检查点 —— 它不带血统标记，
    //   既有重评路判 no-lineage-checkpoint 直返（本支路的根因）。
    expect(checkpointNotes(store, mission.id)).toHaveLength(1);
    expect(checkpointNotes(store, mission.id)[0]).toContain('交付血统未判');

    const data = await callStatus(host, mission.id);

    // 相位：真的过了相位机（done），回执如实反映。
    expect(data.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    // 留痕：先检查点（写明豁免判据与任务 id ↔ commit），再 mission.complete。
    const notes = checkpointNotes(store, mission.id);
    expect(notes).toHaveLength(2);
    expect(notes[1]).toContain('纯报告豁免交付并回重评自动关单');
    expect(notes[1]).toContain('stratix_mission_status');
    expect(notes[1]).toContain('任务 task-1 的交付 commit abc1234');
    expect(commandLog).toEqual(['mission.checkpoint', 'mission.complete']);
    // 判据句（@since task_1798133169370_36 · H1 返修）：纯报告豁免交付这一支的措辞钉住 ——
    //   「按「已并回」判」是豁免判（不是探针判），落点写明是哪条任务。
    expect(notes[1]).toContain('纯报告豁免交付按「已并回」判（任务 task-1）');
    // 留痕不撞既有血统检查点的行首标记（不然会被既有重评路误认）。
    expect(notes[1].startsWith('交付血统检查：')).toBe(false);
    expect(notes[1].startsWith('血统重评自动关单')).toBe(false);
  });

  test('①′ 空改动集同判豁免（isReportOnlyDelivery 的空集口径）⇒ 同样自动关单', async () => {
    const { store, manager, host } = setup({
      envelopes: {
        'task-1': envelopeOf({ taskId: 'task-1', files: [], headCommit: 'abc1234' }),
      },
    });
    const mission = reviewMission(store, manager);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(checkpointNotes(store, mission.id).join('\n')).toContain('纯报告豁免交付并回重评自动关单');
  });

  test('② 代码型交付探针判「未并回」⇒ 维持 awaiting_review + 一条「未关单」留痕点名（不误关、不静默）', async () => {
    const { store, manager, host, commandLog } = setup({
      envelopes: {
        'task-1': envelopeOf({
          taskId: 'task-1',
          files: [{ path: 'src/app/main.ts', added: 30, removed: 2 }],
          headCommit: 'abc1234',
        }),
      },
      lineage: () => false,
    });
    const mission = reviewMission(store, manager);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    // 收尾那条「交付血统未判」之外，只多**一条**「未关单」留痕（@since task_1798364400389_41 改口径：
    //   原先静默直返）：点名任务 id ↔ commit ↔ 改动面；**不提交** complete（提交必被血统门拒 ——
    //   不再写「推进 done」假话）。
    const notes = checkpointNotes(store, mission.id);
    expect(notes).toHaveLength(2);
    expect(notes[1]).toContain('纯报告豁免交付并回重评未关单');
    expect(notes[1]).toContain('任务 task-1 的交付 commit abc1234 不在 master 血统');
    expect(notes[1]).toContain('src/app/main.ts');
    expect(notes.some((note) => note.includes('纯报告豁免交付并回重评自动关单'))).toBe(false);
    expect(commandLog).toEqual(['mission.checkpoint']);
  });

  test('②′ 代码型交付探针判「判不了」⇒ 维持 awaiting_review（不猜）', async () => {
    const { store, manager, host } = setup({
      envelopes: {
        'task-1': envelopeOf({
          taskId: 'task-1',
          files: [{ path: 'src/app/main.ts', added: 30, removed: 2 }],
          headCommit: 'abc1234',
        }),
      },
      lineage: () => null,
    });
    const mission = reviewMission(store, manager);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(checkpointNotes(store, mission.id)).toHaveLength(1);
  });

  test('②″ 代码型交付探针判「已并回」⇒ 自动关单（豁免与探针两路同一落点）', async () => {
    const { store, manager, host } = setup({
      envelopes: {
        'task-1': envelopeOf({
          taskId: 'task-1',
          files: [{ path: 'src/app/main.ts', added: 30, removed: 2 }],
          headCommit: 'abc1234',
        }),
      },
      lineage: () => true,
    });
    const mission = reviewMission(store, manager);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    // 判据句（@since task_1798133169370_36 · H1 返修）：这一支是探针逐条判已并回 ⇒
    //   措辞只能是「已在基线血统上（探针证实）」，不得混进外部归宿那一支的话。
    const gateNote = checkpointNotes(store, mission.id).find((note) =>
      note.startsWith('纯报告豁免交付并回重评自动关单')
    )!;
    expect(gateNote).toBeTruthy();
    expect(gateNote).toContain('交付已在基线血统上（探针证实）');
    expect(gateNote).not.toContain('按外部归宿放行');
  });

  test('③ 防误关：名下还有角色任务没结算 ⇒ 不关单（活儿没干完）', async () => {
    const { store, manager, host } = setup({ envelopes: { 'task-1': reportEnvelope() } });
    const mission = reviewMission(store, manager);
    const sibling: CharacterTask = {
      id: 'task-2',
      characterId: 'ch-1',
      prompt: '兄弟活儿还在跑',
      status: 'running',
      createdAt: 1_100,
      startedAt: null,
      endedAt: null,
      output: '',
      missionId: mission.id,
    };
    store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), sibling] }));

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(checkpointNotes(store, mission.id)).toHaveLength(1);
  });

  test('③′ 防误关：名下只有无信封的空壳任务 ⇒ 判不了，不凭空关单', async () => {
    const { store, manager, host } = setup({ envelopes: {} });
    const mission = reviewMission(store, manager);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(checkpointNotes(store, mission.id)).toHaveLength(1);
  });

  test('③″ 缺 taskResults 端口（stdio 形态宿主）⇒ 整路缺席，行为逐字不变', async () => {
    const { store, manager, host } = setup({ withoutTaskResults: true });
    const mission = reviewMission(store, manager);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(checkpointNotes(store, mission.id)).toHaveLength(1);
  });

  test('③‴ 非 awaiting_review 的编组任务不评（running 单一个字不碰）', async () => {
    const { store, manager, host } = setup({ envelopes: { 'task-1': reportEnvelope() } });
    const mission = manager.createMission({ title: '还没开工的单', unitIds: ['u1'] })!;
    expect(mission.phase).toBe('pending');

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('pending');
    expect(missionOf(store, mission.id)?.phase).toBe('pending');
  });
});

describe('纯报告豁免交付的并回重 settle（m30-R2）· 收尾零留痕形态', () => {
  test('⑤′ settle 时交付已并回（零检查点）+ 信封纯报告 ⇒ 读面同样受控关单', async () => {
    const store = createStore({ units: UNITS });
    const seq = { mission: 0, notice: 0 };
    const manager = createMissionManager({
      store,
      createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
      // 交付 commit 当时就已在基线血统上 ⇒ 收尾零检查点（既有重评路判 no-lineage-checkpoint）。
      deliveryLineageGuard: () => onMasterVerdict('task-1', 'abc1234'),
      lineageReevaluationCooldownMs: 0,
    });
    const baseHost = createCoreMcpHost({ store });
    const host: McpHost = {
      ...baseHost,
      dispatchCommand: (command) => {
        if (command.type === 'mission.complete') {
          manager.completeMission(command.missionId);
          return;
        }
        if (command.type === 'mission.checkpoint') {
          manager.checkpointMission(command.missionId, command.note);
          return;
        }
        throw new Error(`本夹具不支持命令 ${command.type}`);
      },
      taskResults: fakeTaskResults({ 'task-1': reportEnvelope() }),
    };
    const mission = reviewMission(store, manager);
    expect(checkpointNotes(store, mission.id)).toHaveLength(0);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(checkpointNotes(store, mission.id)).toHaveLength(1);
    expect(checkpointNotes(store, mission.id)[0]).toContain('纯报告豁免交付并回重评自动关单');
  });
});

describe('纯报告豁免交付的并回重 settle（m30-R2）· merge 回调触发面', () => {
  test('④ delivery_merge 并回成功后回调 ⇒ 豁免单自动关单（回执无关也关单）', async () => {
    const { store, manager, host } = setup({ envelopes: { 'task-1': reportEnvelope() } });
    const mission = reviewMission(store, manager);

    const outcome = await settleExemptDeliveriesOnMerge(host, 'task-1');

    expect(outcome?.missionId).toBe(mission.id);
    expect(outcome?.closed).toBe(true);
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(checkpointNotes(store, mission.id).join('\n')).toContain('stratix_delivery_merge');
  });

  test('④′ 信封读不到 ⇒ 判不了不动（任务镜像有归属但不评）；镜像查不到归属 ⇒ 静默 null', async () => {
    const { store, manager, host } = setup({ envelopes: {} });
    const mission = reviewMission(store, manager);

    // 信封读得到归属、读不到信封内容 ⇒ 评了但判不了（closed=false，相位不动）。
    const outcomeNoEnvelope = await settleExemptDeliveriesOnMerge(host, 'task-1');
    expect(outcomeNoEnvelope?.closed).toBe(false);
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(checkpointNotes(store, mission.id)).toHaveLength(1);

    // 任务镜像里根本没有这条任务（有界快照挤掉 / id 不对）⇒ 静默 null。
    const outcomeUnknownTask = await settleExemptDeliveriesOnMerge(host, 'task-ghost');
    expect(outcomeUnknownTask).toBeNull();
  });
});

describe('纯报告豁免交付的并回重 settle（m30-R2）· 与既有血统重评并存', () => {
  test('⑤ 收尾时判不了（写「交付血统未判」检查点）+ 交付实为纯报告 ⇒ 本支路仍能关单', async () => {
    const store = createStore({ units: UNITS });
    const seq = { mission: 0, notice: 0 };
    const manager = createMissionManager({
      store,
      createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
      // 收尾时刻判不了 ⇒ 落「交付血统未判：」检查点（前缀不在血统检查点 markers 里）。
      deliveryLineageGuard: () => undecidedVerdict('task-1', 'abc1234'),
      lineageReevaluationCooldownMs: 0,
    });
    const baseHost = createCoreMcpHost({ store });
    const host: McpHost = {
      ...baseHost,
      dispatchCommand: (command) => {
        if (command.type === 'mission.complete') {
          manager.completeMission(command.missionId);
          return;
        }
        if (command.type === 'mission.checkpoint') {
          manager.checkpointMission(command.missionId, command.note);
          return;
        }
        throw new Error(`本夹具不支持命令 ${command.type}`);
      },
      taskResults: fakeTaskResults({ 'task-1': reportEnvelope() }),
    };
    const mission = reviewMission(store, manager);
    // 前提：收尾留的是「交付血统未判」检查点 —— 它不是血统检查点，
    //   但也不是挡门检查点 ⇒ 不影响本支路的受控关单。
    expect(checkpointNotes(store, mission.id)[0]).toContain('交付血统未判');

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
  });
});

/**
 * 外部归宿放行分支（@since task_1798133169370_36 · mission_1798121691476_131 H1 返修）——
 *
 * 事故背景（H1 硬伤）：这一支的**前提**恰恰是探针判「未并回」（`!verdict.merged`），
 *   但旧措辞在外部归宿分支上写的是「交付已在基线血统上（探针证实）」——
 *   那是**假证词**：审计读者照着前半句去 `origin/master` 复算那条 commit，必然扑空。
 *   与 docs/MISSION-GOVERNANCE.md「外部归宿≠并回，两者语义互斥、审计要能一眼分清」冲突。
 *
 * 本块钉三件事：
 *   ⑥  外部归宿放行 ⇒ 留痕**只**说「未并回基线，按外部归宿放行」，
 *      且**不得**出现「在基线血统上」「探针证实」；
 *   ⑥′ 同一单里既有纯报告豁免交付、又有跨仓收割交付 ⇒ 两句判据都写（不互相吞）；
 *   ⑥″ 回执（outcome.detail）与留痕同一口径（不许自说另一套判据）。
 */
describe('纯报告豁免交付的并回重 settle · 外部归宿放行分支（H1 返修）', () => {
  afterEach(() => {
    // 外部归宿读口登记处是模块级的 —— 每个用例后撤下（别把状态漏给下一个用例）。
    setMissionExternalHomeReader(null);
  });

  /** 假外部归宿读口：点名的那条任务给落点，其余不给。 */
  function registerHome(taskId: string): void {
    setMissionExternalHomeReader((id) =>
      id === taskId
        ? {
            taskId: id,
            externalRepo: 'stratix-sprites',
            externalCommit: 'ea37572',
            via: 'discard+checkpoint',
          }
        : null
    );
  }

  test('⑥ 跨仓收割型交付（探针判未并回 + 外部归宿双证）⇒ 受控关单，留痕不说「在基线血统上」', async () => {
    registerHome('task-1');
    const { store, manager, host, commandLog } = setup({
      envelopes: {
        'task-1': envelopeOf({
          taskId: 'task-1',
          files: [{ path: 'src/app/main.ts', added: 30, removed: 2 }],
          headCommit: 'abc1234',
        }),
      },
      // 代码型交付 + 探针判「未并回」⇒ 落进外部归宿出口（不是豁免分支）。
      lineage: () => false,
    });
    const mission = reviewMission(store, manager);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(commandLog).toEqual(['mission.checkpoint', 'mission.complete']);

    const notes = checkpointNotes(store, mission.id);
    const gateNote = notes.find((note) => note.startsWith('纯报告豁免交付并回重评自动关单'))!;
    expect(gateNote).toBeTruthy();
    // 判据句：这一支的前提是探针判「未并回」⇒ 措辞只能是「按外部归宿放行」。
    expect(gateNote).toContain('外部归宿交付未并回基线，按外部归宿放行');
    // **假证词不得出现**：照着这两句去复算 master 血统必然扑空。
    expect(gateNote).not.toContain('在基线血统上');
    expect(gateNote).not.toContain('探针证实');
    // 落点证据在案（外部仓 + 外部提交），且无双「仓」叠字。
    expect(gateNote).toContain(
      '外部归宿：任务 task-1 的交付落在外部仓 stratix-sprites（提交 ea37572）'
    );
    expect(gateNote).not.toContain('仓 stratix-sprites 仓');
  });

  test('⑥′ 同一单既有纯报告豁免交付又有跨仓收割交付 ⇒ 两句判据都写（不互相吞）', async () => {
    registerHome('task-2');
    const { store, manager, host } = setup({
      envelopes: {
        'task-1': reportEnvelope('task-1'),
        'task-2': envelopeOf({
          taskId: 'task-2',
          files: [{ path: 'src/app/main.ts', added: 30, removed: 2 }],
          headCommit: 'def5678',
        }),
      },
      lineage: () => false,
    });
    const mission = reviewMission(store, manager);
    // 兄弟交付（已结算）挂进同一单 —— 一条走豁免判、一条走外部归宿出口。
    const sibling: CharacterTask = {
      id: 'task-2',
      characterId: 'ch-1',
      prompt: '跨仓收割型交付',
      status: 'completed',
      createdAt: 1_100,
      startedAt: 1_150,
      endedAt: 1_250,
      output: '',
      missionId: mission.id,
    };
    store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), sibling] }));

    const outcome = await settleExemptDeliveriesOnMerge(host, 'task-2');

    expect(outcome?.closed).toBe(true);
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    const gateNote = checkpointNotes(store, mission.id).find((note) =>
      note.startsWith('纯报告豁免交付并回重评自动关单')
    )!;
    expect(gateNote).toBeTruthy();
    expect(gateNote).toContain('纯报告豁免交付按「已并回」判（任务 task-1）');
    expect(gateNote).toContain('外部归宿交付未并回基线，按外部归宿放行');
    // 假证词仍然不得出现（哪怕这一单里另有一条是真并回的）。
    expect(gateNote).not.toContain('在基线血统上');
    expect(gateNote).not.toContain('探针证实');
  });

  test('⑥″ 回执（outcome.detail）与留痕同一口径（不许自说「纯报告豁免按「已并回」判」）', async () => {
    registerHome('task-1');
    const { store, manager, host } = setup({
      envelopes: {
        'task-1': envelopeOf({
          taskId: 'task-1',
          files: [{ path: 'src/app/main.ts', added: 30, removed: 2 }],
          headCommit: 'abc1234',
        }),
      },
      lineage: () => false,
    });
    const mission = reviewMission(store, manager);

    const outcome = await settleExemptDeliveriesOnMerge(host, 'task-1');

    expect(outcome?.closed).toBe(true);
    expect(outcome?.detail).toContain('外部归宿放行');
    expect(outcome?.detail).not.toContain('纯报告豁免按「已并回」判');
  });
});

/**
 * 关单裁决收敛（@since task_1798364400389_41 · mission_1798355127252_16）
 *
 * 事故（mission_1798354271512_4）：主仓交付是纯报告（豁免判「已并回」）、附加仓里却有一条未并回的
 *   代码交付。豁免重评只看得见信封 ⇒ 判「全部已并回」⇒ 写「纯报告豁免交付并回重评自动关单…推进
 *   awaiting_review → done」，随即提交 mission.complete ⇒ core 血统门拒 ⇒ 写「交付血统越线，关单被拒」。
 *   两条**矛盾**留痕逐读面成对追加，直到血统惰性重评收敛。
 *
 * 本块钉三件事（SPEC 目标 1/2/3；目标 4「成功路径语义不变」由前面 ①①′②″④⑤⑤′⑥⑥′⑥″ 钉住）：
 *   ⑦ 矛盾并存不假关单：信封口径「豁免已并回 + 代码未并回」/「信封全豁免但 core 守门点名越线」
 *      /「failed 兄弟的快照只在台账里（信封口径跳过它）」
 *      ⇒ 不提交 complete、**一条**「未关单」留痕点名未并回交付（任务 id ↔ commit）、无「推进 done」假话；
 *   ⑧ 豁免只救报告：代码型交付逐条走探针（不因同单有豁免交付被连带放行 / 跳过），与任务顺序无关；
 *      兄弟交付读不到信封 ⇒ 判不了不动；core 守门点名素材越线但合同登记了素材落点 ⇒ 预判放行（不假拦）；
 *   ⑨ 裁决收敛：同一裁决逐读面不重复留痕；清单增减 / 判决翻转才写新留痕；关单留痕被 core 别的门
 *      拒后同一裁决不重复写、但仍提交（本层看不见需求门，拿「上次被拒」当「这次也会被拒」就是把单打死）。
 *
 * 夹具：core 守门走**登记处**（`registryGuard`，与生产组合根同形 —— completeMission 缺省问登记处），
 *   读面预判与 core 关单那一刻问的就是同一份；host 不挂 missionLineageReevaluator（既有惰性重评路缺席，
 *   本块只量豁免重评这一条路）。
 */
describe('关单裁决收敛 · 纯报告豁免不得跳过非报告交付的血统检查（task_1798364400389_41）', () => {
  afterEach(() => {
    // 守门登记处 / 外部归宿读口都是模块级的 —— 每个用例后撤下（别把状态漏给下一个用例）。
    setMissionDeliveryLineageGuard(null);
    setMissionExternalHomeReader(null);
  });

  function sibling(missionId: string, id: string, prompt: string): CharacterTask {
    return {
      id,
      characterId: 'ch-1',
      prompt,
      status: 'completed',
      createdAt: 1_100,
      startedAt: 1_150,
      endedAt: 1_250,
      output: '',
      missionId,
    };
  }

  function codeEnvelope(taskId: string, commit: string): TaskResultEnvelope {
    return envelopeOf({
      taskId,
      files: [{ path: 'src/app/main.ts', added: 30, removed: 2 }],
      headCommit: commit,
    });
  }

  function holdNotes(store: CoreStore, missionId: string): readonly string[] {
    return checkpointNotes(store, missionId).filter((note) => note.startsWith('纯报告豁免交付并回重评未关单'));
  }

  function closeNotes(store: CoreStore, missionId: string): readonly string[] {
    return checkpointNotes(store, missionId).filter((note) => note.startsWith('纯报告豁免交付并回重评自动关单'));
  }

  test('⑦ 同单「纯报告豁免已并回 + 代码未并回」并存 ⇒ 不关单、一条未关单留痕点名代码交付', async () => {
    const probeCalls: string[] = [];
    const { store, manager, host, commandLog } = setup({
      envelopes: { 'task-1': reportEnvelope('task-1'), 'task-2': codeEnvelope('task-2', 'def5678') },
      lineage: (commit) => {
        probeCalls.push(commit);
        return false;
      },
    });
    const mission = reviewMission(store, manager);
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), sibling(mission.id, 'task-2', '代码型交付')],
    }));

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    // 只留痕、不提交 complete（提交必被拒 —— 不写「推进 done」假话）。
    expect(commandLog).toEqual(['mission.checkpoint']);
    expect(holdNotes(store, mission.id)).toHaveLength(1);
    expect(closeNotes(store, mission.id)).toHaveLength(0);
    const hold = holdNotes(store, mission.id)[0]!;
    expect(hold).toContain('名下还有 1 条未并回的非报告交付');
    expect(hold).toContain('任务 task-2 的交付 commit def5678 不在 master 血统');
    expect(hold).toContain('src/app/main.ts');
    // 豁免交付照旧按「已并回」判并点名 —— 但不连带放行代码交付（豁免只救报告）。
    expect(hold).toContain('纯报告豁免交付按「已并回」判（任务 task-1）');
    expect(hold).not.toContain('任务 task-1 的交付 commit abc1234 不在');
    // 留痕行首不撞既有血统检查点标记（否则既有重评路会把它误认成「卡在血统上」）。
    for (const marker of ['交付血统检查：', '交付血统越线', '血统重评自动关单', '血统重评未能自动关单']) {
      expect(hold.startsWith(marker)).toBe(false);
    }
    // 目标 2：代码型交付逐条**真问了**探针；豁免那条不问（豁免判不是探针判）。
    expect(probeCalls).toEqual(['def5678']);
  });

  test('⑦′ 事故复现：信封全豁免、core 守门点名附加仓越线 ⇒ 不提交 complete、留痕点名附加仓 commit、无矛盾对', async () => {
    const WORLD_REPO = '/home/hotjp/Work/stratix-world';
    const coreGuard: MissionDeliveryLineageGuard = () => ({
      ok: false,
      violations: [
        {
          taskId: 'task-1',
          commit: '973d898b',
          changedFiles: [`附加仓 ${WORLD_REPO}（基点 946565d6）：src/hud/demo-playback.ts`],
        },
      ],
      skipped: [],
      onMaster: [],
    });
    const { store, manager, host, commandLog } = setup({
      envelopes: { 'task-1': reportEnvelope('task-1') },
      registryGuard: coreGuard,
    });
    const mission = reviewMission(store, manager);
    // 前提与事故同形：收尾那一刻 core 守门已点名附加仓越线（血统检查点），主仓那一半是纯报告。
    expect(checkpointNotes(store, mission.id).join('\n')).toContain('交付血统检查：');

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    // 没有提交 complete ⇒ core 没有机会写「关单被拒」；本层也没写「推进 done」假话 —— 矛盾对消失。
    expect(commandLog).toEqual(['mission.checkpoint']);
    const all = checkpointNotes(store, mission.id);
    expect(all.some((note) => note.includes('纯报告豁免交付并回重评自动关单'))).toBe(false);
    expect(all.some((note) => note.includes('关单被拒'))).toBe(false);
    expect(holdNotes(store, mission.id)).toHaveLength(1);
    expect(holdNotes(store, mission.id)[0]).toContain('任务 task-1 的交付 commit 973d898b 不在 master 血统');
    expect(holdNotes(store, mission.id)[0]).toContain(`附加仓 ${WORLD_REPO}`);
    // 门禁一点没放宽：显式关单仍被 core 拒（core 那份「关单被拒」证词只在显式关单时才写）。
    expect(manager.completeMission(mission.id)).toBeNull();
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(checkpointNotes(store, mission.id).some((note) => note.includes('关单被拒'))).toBe(true);
  });

  test('⑦″ 兄弟任务 failed 但留下交付快照（落待复核形态）⇒ 信封口径跳过它、core 守门台账点名 ⇒ 不关单', async () => {
    // brief 点名的「worker 只交战报不交代码 ⇒ task failed」形态：failed + 快照的任务经
    //   settleMissionForDeliveryReview 把编组落回 awaiting_review；它的快照 commit 不走信封面
    //   （信封口径只看 completed），由服务侧照记进血统台账 ⇒ 拦关单全靠 core 守门预判。
    const probeCalls: string[] = [];
    let store: CoreStore;
    // 守门读台账的口径：名下 failed 兄弟的快照 commit 记在案且未并回 ⇒ 越线；主仓纯报告照旧豁免。
    const coreGuard: MissionDeliveryLineageGuard = (mission) => {
      const failed = (store.getState().tasks ?? []).filter(
        (task) => task.missionId === mission.id && task.status === 'failed'
      );
      return {
        ok: failed.length === 0,
        violations: failed.map((task) => ({
          taskId: task.id,
          commit: 'wip2222',
          changedFiles: ['src/app/main.ts'],
        })),
        skipped: ['任务 task-1：commit abc1234 不在 master 血统，但交付是纯报告（豁免）'],
        onMaster: [],
      };
    };
    const setupResult = setup({
      envelopes: { 'task-1': reportEnvelope('task-1'), 'task-2': codeEnvelope('task-2', 'wip2222') },
      lineage: (commit) => {
        probeCalls.push(commit);
        return false;
      },
      registryGuard: coreGuard,
    });
    store = setupResult.store;
    const { manager, host, commandLog } = setupResult;
    const mission = reviewMission(store, manager);
    // 收尾时名下还没有 failed 兄弟 ⇒ 守门放行、零血统检查点（与真实时序一致：兄弟是之后才失败的）。
    expect(checkpointNotes(store, mission.id).some((note) => note.startsWith('交付血统检查：'))).toBe(false);
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), { ...sibling(mission.id, 'task-2', 'failed 但留下快照'), status: 'failed' }],
    }));

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(commandLog).toEqual(['mission.checkpoint']);
    expect(closeNotes(store, mission.id)).toHaveLength(0);
    const hold = holdNotes(store, mission.id);
    expect(hold).toHaveLength(1);
    // 留痕点名的是**台账里**那条快照 commit（不是信封里的任何一条），豁免那条照旧按「已并回」判。
    expect(hold[0]).toContain('任务 task-2 的交付 commit wip2222 不在 master 血统');
    expect(hold[0]).toContain('src/app/main.ts');
    expect(hold[0]).toContain('纯报告豁免交付按「已并回」判（任务 task-1）');
    // 信封口径确实跳过了 failed 兄弟（探针一次都没问）—— 拦住它的是 core 守门，不是信封探针。
    expect(probeCalls).toEqual([]);
  });

  test('⑧ 任务顺序无关：代码交付排在豁免交付前面 ⇒ 同一条未关单留痕，两半都点名', async () => {
    const { store, manager, host, commandLog } = setup({
      envelopes: { 'task-1': codeEnvelope('task-1', 'abc1234'), 'task-2': reportEnvelope('task-2') },
      lineage: () => false,
    });
    const mission = reviewMission(store, manager);
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), sibling(mission.id, 'task-2', '纯报告交付')],
    }));

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(commandLog).toEqual(['mission.checkpoint']);
    expect(holdNotes(store, mission.id)).toHaveLength(1);
    const hold = holdNotes(store, mission.id)[0]!;
    expect(hold).toContain('任务 task-1 的交付 commit abc1234 不在 master 血统');
    expect(hold).toContain('纯报告豁免交付按「已并回」判（任务 task-2）');
    expect(hold).not.toContain('任务 task-2 的交付 commit abc1234 不在');
  });

  test('⑧′ 同单有豁免交付 + 兄弟 completed 读不到信封 ⇒ 判不了、不动、不留痕（不连带放行）', async () => {
    const { store, manager, host, commandLog } = setup({
      envelopes: { 'task-1': reportEnvelope('task-1') },
    });
    const mission = reviewMission(store, manager);
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), sibling(mission.id, 'task-2', '信封丢了')],
    }));

    const outcomes = await settleExemptDeliveriesOnStatusRead(host, store.getState().missions, mission.id);

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.closed).toBe(false);
    expect(outcomes[0]?.noted).toBe(false);
    expect(outcomes[0]?.detail).toContain('任务 task-2 读不到交付信封');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(commandLog).toEqual([]);
    expect(checkpointNotes(store, mission.id)).toHaveLength(1);
  });

  test('⑧″ core 守门点名素材越线、但合同登记了素材落点 ⇒ 预判按双落点放行 ⇒ 照常自动关单（不假拦）', async () => {
    const coreGuard: MissionDeliveryLineageGuard = () => ({
      ok: false,
      violations: [{ taskId: 'task-1', commit: 'abc1234', changedFiles: ['assets/sprites/hero.png'] }],
      skipped: [],
      onMaster: [],
    });
    const { store, manager, host, commandLog } = setup({
      envelopes: { 'task-1': reportEnvelope('task-1') },
      registryGuard: coreGuard,
    });
    const mission = reviewMission(store, manager);
    // 合同声明的素材落点（派单面写下的事实）：素材侧改动全部落在登记范围内 ⇒ 双落点成立。
    store.setState((state) => ({
      ...state,
      tasks: (state.tasks ?? []).map((task) =>
        task.id === 'task-1'
          ? {
              ...task,
              workspace: {
                delivery: {
                  allowedPaths: [],
                  forbiddenPaths: [],
                  verificationCommands: [],
                  // 路径前缀按段匹配（matchesPathPrefix：<prefix> 或 <prefix>/…），不带尾斜杠。
                  assetLanding: { repo: 'stratix-sprites', commit: 'ea37572', paths: ['assets/sprites'] },
                },
              },
            }
          : task
      ),
    }));

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(holdNotes(store, mission.id)).toHaveLength(0);
    expect(closeNotes(store, mission.id)).toHaveLength(1);
    expect(commandLog).toEqual(['mission.checkpoint', 'mission.complete']);
  });

  test('⑨ 同一未并回裁决逐读面不重复留痕、不重复提交；判决翻转 ⇒ 新留痕 + 自动关单', async () => {
    let merged = false;
    const { store, manager, host, commandLog } = setup({
      envelopes: { 'task-1': reportEnvelope('task-1'), 'task-2': codeEnvelope('task-2', 'def5678') },
      lineage: () => merged,
    });
    const mission = reviewMission(store, manager);
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), sibling(mission.id, 'task-2', '代码型交付')],
    }));

    // 读 1：一条未关单留痕。
    await callStatus(host, mission.id);
    expect(checkpointNotes(store, mission.id)).toHaveLength(2);
    expect(holdNotes(store, mission.id)).toHaveLength(1);
    // 读 2 / 读 3：同一裁决 ⇒ 不追加（去重），也不提交 complete。
    const second = await settleExemptDeliveriesOnStatusRead(host, store.getState().missions, mission.id);
    const data = await callStatus(host, mission.id);
    expect(second[0]?.noted).toBe(false);
    expect(second[0]?.detail).toContain('同类裁决已留痕');
    expect(data.mission?.phase).toBe('awaiting_review');
    expect(checkpointNotes(store, mission.id)).toHaveLength(2);
    expect(commandLog).toEqual(['mission.checkpoint']);
    // 判决翻转：代码并回 ⇒ 新裁决 ⇒ 写「自动关单」留痕并关单。
    merged = true;
    const closed = await callStatus(host, mission.id);
    expect(closed.mission?.phase).toBe('done');
    const notes = checkpointNotes(store, mission.id);
    expect(notes).toHaveLength(3);
    expect(notes[2]).toContain('纯报告豁免交付并回重评自动关单');
    expect(notes[2]).toContain('纯报告豁免交付按「已并回」判（任务 task-1）');
    expect(notes[2]).toContain('任务 task-2 的交付 commit def5678');
    expect(commandLog).toEqual(['mission.checkpoint', 'mission.checkpoint', 'mission.complete']);
  });

  test('⑨′ 未并回清单增减 ⇒ 文本必变 ⇒ 写新留痕（只跟最近一条比）', async () => {
    const mergedNow = new Set<string>();
    const { store, manager, host } = setup({
      envelopes: {
        'task-1': reportEnvelope('task-1'),
        'task-2': codeEnvelope('task-2', 'def5678'),
        'task-3': codeEnvelope('task-3', '0aa1111'),
      },
      lineage: (commit) => mergedNow.has(commit),
    });
    const mission = reviewMission(store, manager);
    store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        sibling(mission.id, 'task-2', '代码型交付 A'),
        sibling(mission.id, 'task-3', '代码型交付 B'),
      ],
    }));

    await callStatus(host, mission.id);
    expect(holdNotes(store, mission.id)).toHaveLength(1);
    expect(holdNotes(store, mission.id)[0]).toContain('名下还有 2 条未并回的非报告交付');
    // 同一裁决再读 ⇒ 不追加。
    await callStatus(host, mission.id);
    expect(holdNotes(store, mission.id)).toHaveLength(1);
    // A 并回 ⇒ 清单从 2 变 1 ⇒ 新留痕（点名剩下的那条）。
    mergedNow.add('def5678');
    await callStatus(host, mission.id);
    expect(holdNotes(store, mission.id)).toHaveLength(2);
    expect(holdNotes(store, mission.id)[1]).toContain('名下还有 1 条未并回的非报告交付');
    expect(holdNotes(store, mission.id)[1]).toContain('任务 task-3 的交付 commit 0aa1111 不在 master 血统');
    expect(holdNotes(store, mission.id)[1]).not.toContain('def5678 不在');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('⑨″ 关单留痕被 core 别的门拒 ⇒ 同一裁决不重复写、但仍提交 complete（需求门事后过了能接上）', async () => {
    const store = createStore({ units: UNITS });
    const seq = { mission: 0, notice: 0 };
    let requirementGateOpen = true;
    const manager = createMissionManager({
      store,
      createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
      deliveryLineageGuard: () => exemptVerdict('task-1', 'abc1234'),
      // 需求门：本层看不见它（无读口）；先拒、后放 —— 钉「不拿上次被拒当这次也会被拒」。
      completionGuard: () =>
        requirementGateOpen
          ? { ok: false, code: 'requirement-gate-not-passed', detail: '需求门还没过' }
          : { ok: true },
      lineageReevaluationCooldownMs: 0,
    });
    const commandLog: string[] = [];
    const baseHost = createCoreMcpHost({ store });
    const host: McpHost = {
      ...baseHost,
      dispatchCommand: (command) => {
        commandLog.push(command.type);
        if (command.type === 'mission.complete') {
          manager.completeMission(command.missionId);
          return;
        }
        if (command.type === 'mission.checkpoint') {
          manager.checkpointMission(command.missionId, command.note);
          return;
        }
        throw new Error(`本夹具不支持命令 ${command.type}`);
      },
      taskResults: fakeTaskResults({ 'task-1': reportEnvelope() }),
    };
    const mission = reviewMission(store, manager);

    // 读 1：写「自动关单」留痕 + 提交 complete ⇒ core 需求门拒（相位不动；需求门拒不落检查点，只落 Notice）。
    const first = await callStatus(host, mission.id);
    expect(first.mission?.phase).toBe('awaiting_review');
    expect(closeNotes(store, mission.id)).toHaveLength(1);
    expect(commandLog).toEqual(['mission.checkpoint', 'mission.complete']);

    // 读 2 / 读 3：同一裁决 ⇒ 留痕不重复写；complete 照旧提交（本层看不见需求门）。
    await callStatus(host, mission.id);
    const third = await settleExemptDeliveriesOnStatusRead(host, store.getState().missions, mission.id);
    expect(third[0]?.noted).toBe(false);
    expect(third[0]?.closed).toBe(false);
    expect(closeNotes(store, mission.id)).toHaveLength(1);
    expect(checkpointNotes(store, mission.id)).toHaveLength(2);
    expect(commandLog).toEqual(['mission.checkpoint', 'mission.complete', 'mission.complete', 'mission.complete']);

    // 需求门事后放行（不落任何检查点）⇒ 下一次读面同一裁决仍提交 ⇒ 关上（不被「上次被拒」打死）。
    requirementGateOpen = false;
    const closed = await callStatus(host, mission.id);
    expect(closed.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    // 关单留痕仍只有一条（同一裁决，去重）—— 审计面能追到「凭什么关的单」。
    expect(closeNotes(store, mission.id)).toHaveLength(1);
  });
});
