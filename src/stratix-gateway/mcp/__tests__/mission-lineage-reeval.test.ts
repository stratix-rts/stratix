/**
 * 文件职责：**血统重评**（@since mission_1797347877314_48 · R3）的两条验收路径单测 —— 
 *   ① 交付已并回 master 血统 ⇒ 读状态（stratix_mission_status）时受控自动关单
 *      （awaiting_review → done）+ 检查点留痕「血统重评自动关单 + 触发时机」；
 *   ② 交付仍未并回（或探针判不了）⇒ 维持 awaiting_review，行为完全不变。
 *   另钉防误关：别的门没过（需求门 / 人工评审 / 角色任务失败）或压根没有血统检查点
 *      ⇒ 一律不自动关（读路径行为与此前逐字不变）。
 * 输入：真 core store + 真 core mission manager（注入假血统守门当假探针）+ 真 MCP 工具面。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 自动关单要真的过一遍相位机与两道门（否则测的是「回执长得对」，
 *      不是「这条编组任务真的被推进到 done 了」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃；
 *   3. 不改既有测试的断言 —— 本文件是新增的独立夹具。
 */

import {
  createMissionManager,
  type MissionCompletionGuard,
  type MissionLineageVerdict,
  type MissionManager,
} from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, MissionView, TaskStatus, UnitView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { missionStatusTool } from '../tools/mission';
import type { McpHost } from '../types';

const UNITS: UnitView[] = [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }];

/** 假血统守门：口径照 core/mission/lineage.ts 的三态 —— 已并回 / 未并回 / 判不了。 */
type VerdictMode = 'merged' | 'unmerged' | 'unknown';

function verdictOf(mode: VerdictMode): MissionLineageVerdict {
  // onMaster（R4）：已并回 master 血统的交付清单 —— 自动关单那刻写进检查点（审计落痕）。
  if (mode === 'merged') {
    return { ok: true, violations: [], skipped: [], onMaster: [{ taskId: 'task-1', commit: 'abc1234' }] };
  }
  if (mode === 'unknown') {
    return {
      ok: true,
      violations: [],
      skipped: ['任务 task-1：commit abc1234 判不了（origin/master 缺失或 git 不可用，跳过）'],
      onMaster: [],
    };
  }
  return {
    ok: false,
    violations: [{ taskId: 'task-1', commit: 'abc1234', changedFiles: ['src/app.ts'] }],
    skipped: [],
    onMaster: [],
  };
}

interface SetupOptions {
  /** 需求门守门（注入即问；缺省 = 不设门）。 */
  readonly completionGuard?: MissionCompletionGuard;
}

function setup(options: SetupOptions = {}) {
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  // 探针口径可切换（模拟「父会话把交付合并 push 进 master」这一刻）。
  let mode: VerdictMode = 'unmerged';
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    deliveryLineageGuard: () => verdictOf(mode),
    completionGuard: options.completionGuard,
    // 冷却关掉：单测要的是「这一拍就重评」的确定行为（生产默认 30s 冷却见 manager.ts）。
    lineageReevaluationCooldownMs: 0,
  });
  const host: McpHost = createCoreMcpHost({
    store,
    // 血统重评窄口：生产实现 = service 进程持有的 core mission manager（组合根接线处挂同一份）。
    missionLineageReevaluator: {
      reevaluateDeliveryLineage: (missionId, reevaluateOptions) =>
        manager.reevaluateDeliveryLineage(missionId, reevaluateOptions),
    },
  });
  return {
    store,
    manager,
    host,
    /** 模拟父会话合并 push：血统探针从「未并回」翻成「已并回」。 */
    mergeIntoMaster: () => {
      mode = 'merged';
    },
    setMode: (next: VerdictMode) => {
      mode = next;
    },
  };
}

/** 立一条编组任务并推到**待复核**（awaiting_review）—— 交付 completed 回报的落点。 */
function reviewMission(manager: MissionManager): MissionView {
  const mission = manager.createMission({ title: '血统重评验收单', unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  return mission;
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

interface StatusData {
  mission?: {
    id: string;
    phase: string;
    checkpoints: { at: number; note: string }[];
    /** 血统惰性重评的结局（R4）：读路径如实报中间态用的那一份。 */
    lineage_reevaluation?: {
      code: string;
      closed: boolean;
      evaluated: boolean;
      detail: string | null;
    };
  };
}

/** 一条角色任务（默认在跑）。 */
function roleTask(id: string, missionId: string, status: TaskStatus = 'running'): CharacterTask {
  return {
    id,
    characterId: 'ch-1',
    prompt: `交付 ${id}`,
    status,
    createdAt: 1_000,
    startedAt: null,
    endedAt: null,
    output: '',
    missionId,
  };
}

/** 往 store 里塞角色任务（挂到某条编组任务名下）。 */
function mountTasks(store: CoreStore, tasks: readonly CharacterTask[]): void {
  store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), ...tasks] }));
}

/** 查一条编组任务（顺带触发血统惰性重评）。 */
async function callStatus(host: McpHost, missionId: string): Promise<StatusData> {
  const result = await missionStatusTool.handler({ mission_id: missionId }, host);
  const envelope = result.structuredContent as { ok: boolean; data: StatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('血统惰性重评（@since mission_1797347877314_48 · R3）', () => {
  test('① 交付已并回 master 血统 ⇒ 读状态时受控自动关单（awaiting_review → done）+ 检查点留痕', async () => {
    const { store, manager, host, mergeIntoMaster } = setup();
    const mission = reviewMission(manager);
    // 自动收尾那一刻就记下了「交付不在 master 血统」的检查点（真实链路的留痕）。
    expect(missionOf(store, mission.id)?.checkpoints?.[0]?.note).toContain('交付血统检查');

    mergeIntoMaster();
    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    // 留痕：写明「血统重评自动关单」与触发时机。
    const notes = (missionOf(store, mission.id)?.checkpoints ?? []).map((checkpoint) => checkpoint.note);
    expect(notes.some((note) => note.includes('血统重评自动关单'))).toBe(true);
    expect(notes.some((note) => note.includes('stratix_mission_status'))).toBe(true);
  });

  test('② 交付仍未并回 master 血统 ⇒ 维持 awaiting_review（行为完全不变）', async () => {
    const { store, manager, host } = setup();
    const mission = reviewMission(manager);
    expect(missionOf(store, mission.id)?.checkpoints?.[0]?.note).toContain('交付血统检查');

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    // 没有自动关单的留痕（只有原来那条血统检查点）。
    const notes = (missionOf(store, mission.id)?.checkpoints ?? []).map((checkpoint) => checkpoint.note);
    expect(notes.some((note) => note.includes('血统重评自动关单'))).toBe(false);
  });

  test('② 探针判不了（unknown）⇒ 维持 awaiting_review（不猜、不误关）', async () => {
    const { store, manager, host, setMode } = setup();
    const mission = reviewMission(manager);
    // 交付先被判「不在血统」（留下血统检查点），随后探针判不了（origin/master 缺失 / git 不可用）。
    setMode('unknown');

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('防误关：需求门未过 ⇒ 不自动关单（行为完全不变）', async () => {
    const { store, manager, host, mergeIntoMaster } = setup({
      completionGuard: () => ({
        ok: false,
        code: 'requirement-gate-not-passed',
        detail: '需求澄清还有 2 个问题待答',
      }),
    });
    const mission = reviewMission(manager);
    mergeIntoMaster();

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('防误关：checkpoint 里有别的未过检查点（人工评审 / 角色任务失败）⇒ 不自动关单', async () => {
    const { store, manager, host, mergeIntoMaster } = setup();
    const mission = reviewMission(manager);
    manager.checkpointMission(mission.id, '[需求门·G0 待答] 「q1：怎么验收」（问 需求方）');
    mergeIntoMaster();

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('防误关：没有血统检查点的待复核任务 ⇒ 不自动关单（它等的不是血统）', async () => {
    const { store, manager, host, setMode } = setup();
    // 交付当时就没被判「不在血统」⇒ 自动收尾那一刻不留血统检查点 ——
    // 这条任务等的不是血统（它在等人工复核 / 发版验证），不许被自动推进。
    setMode('merged');
    const mission = reviewMission(manager);
    expect(missionOf(store, mission.id)?.checkpoints ?? []).toHaveLength(0);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('宿主没挂血统重评窄口 ⇒ 读路径行为与此前逐字不变（不自动关单、不报错）', async () => {
    const { store, manager } = setup();
    const mission = reviewMission(manager);
    const bareHost: McpHost = createCoreMcpHost({ store });

    const data = await callStatus(bareHost, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });
});

describe('血统惰性重评 · R4 读路径接线（@since mission_1797356576012_7）', () => {
  test('R4① 如实报中间态：交付仍未并回 ⇒ 回执带重评结局码，相位仍是 awaiting_review（不新造相位）', async () => {
    const { store, manager, host } = setup();
    const mission = reviewMission(manager);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(data.mission?.lineage_reevaluation?.code).toBe('still-off-master');
    expect(data.mission?.lineage_reevaluation?.closed).toBe(false);
    expect(data.mission?.lineage_reevaluation?.evaluated).toBe(true);
    expect(data.mission?.lineage_reevaluation?.detail).toContain('abc1234');
  });

  test('R4② 结算门在读面生效：名下还有角色任务在跑 ⇒ 不自动关单（活儿没干完不许关单）', async () => {
    const { store, manager, host, mergeIntoMaster } = setup();
    const mission = reviewMission(manager);
    // 兄弟任务还在跑（settle 迁移不看名下任务 ⇒ 相位已经是 awaiting_review）。
    mountTasks(store, [roleTask('t-running', mission.id, 'running')]);
    mergeIntoMaster();

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(data.mission?.lineage_reevaluation?.code).toBe('tasks-not-settled');
    expect(data.mission?.lineage_reevaluation?.closed).toBe(false);
    // 没有自动关单的留痕。
    const notes = (missionOf(store, mission.id)?.checkpoints ?? []).map((checkpoint) => checkpoint.note);
    expect(notes.some((note) => note.includes('血统重评自动关单'))).toBe(false);
  });

  test('R4③ 自动关单：回执报 auto-closed，且检查点写明「任务 id ↔ commit」（审计落痕）', async () => {
    const { store, manager, host, mergeIntoMaster } = setup();
    const mission = reviewMission(manager);
    mergeIntoMaster();

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(data.mission?.lineage_reevaluation?.code).toBe('auto-closed');
    expect(data.mission?.lineage_reevaluation?.closed).toBe(true);
    const notes = (missionOf(store, mission.id)?.checkpoints ?? []).map((checkpoint) => checkpoint.note);
    expect(notes.some((note) => note.includes('任务 task-1 的交付 commit abc1234'))).toBe(true);
  });
});
