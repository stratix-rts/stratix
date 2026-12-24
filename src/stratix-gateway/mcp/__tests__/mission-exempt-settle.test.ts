/**
 * 文件职责：**纯报告豁免交付的并回重 settle**（m30-R2 · task_1797884477841_3）的验收单测 ——
 *   ① 豁免交付（信封改动全在 reports/ 下，含空改动集）+ 名下任务全结算 ⇒
 *      读路径 / merge 回调两条触发面都能把待复核的编组任务受控关成 done（先检查点留痕、
 *      再走 core 的 mission.complete —— 相位机与两道门真跑一遍，不打桩相位）；
 *   ② 代码型交付（信封带 src/ 改动）探针判「未并回 / 判不了」⇒ 维持 awaiting_review，
 *      无关单留痕（不误关）；
 *   ③ 防误关面：结算门（名下还有活儿）、无交付证据（空壳单）、缺端口（stdio 形态宿主）
 *      ⇒ 行为与此前逐字不变。
 * 输入：真 core store + 真 core mission manager（注入假血统守门）+ 真 MCP 工具面 +
 *   假 TaskResultService（信封注入）+ host.dispatchCommand 桥到真 manager。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core 关单 —— 自动关单要真的过一遍相位机与需求门（否则测的是「回执长得对」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 不改既有测试 —— 本文件是新增的独立夹具。
 */

import {
  createMissionManager,
  setMissionExternalHomeReader,
  type MissionLineageVerdict,
  type MissionManager,
} from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionView, TaskStatus, UnitView } from '../../../core/types';
import type { TaskResultEnvelope, TaskResultService } from '../../../app/services/task-result';
import { createCoreMcpHost } from '../context';
import { missionStatusTool } from '../tools/mission';
import { settleExemptDeliveriesOnMerge } from '../tools/mission-exempt-settle';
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
}

function setup(options: SetupOptions = {}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    // 收尾时刻的守门口径：缺省按纯报告豁免（verdict.ok、skipped 非空 ⇒ 只留「交付血统未判」
    //   检查点 —— 不是血统检查点，既有重评路照样走不进：本支路救的正是这一形态）。
    deliveryLineageGuard: (mission) => {
      const task = (store.getState().tasks ?? []).find((item) => item.missionId === mission.id);
      return exemptVerdict(task?.id ?? 'task-1', 'abc1234');
    },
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

  test('② 代码型交付探针判「未并回」⇒ 维持 awaiting_review、无留痕（不误关）', async () => {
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
    // 只剩收尾时刻那条「交付血统未判」，没有新的关单留痕。
    expect(checkpointNotes(store, mission.id)).toHaveLength(1);
    expect(commandLog).toEqual([]);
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
