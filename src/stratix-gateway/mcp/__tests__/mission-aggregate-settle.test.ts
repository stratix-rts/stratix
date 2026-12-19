/**
 * 文件职责：**聚合放行**（@since task_1797656063636_3）的读面触发单测 ——
 *   decompose 拆出的**无角色任务父单**（带 decomposition 审计记录、名下没有角色任务），
 *   聚合门全绿（无挡门子单）时，读状态（stratix_mission_status）这一刻受控推进
 *   running → awaiting_review（core 的 settleMission —— 与角色任务完成回报同一落点）；
 *   done 仍只认显式 stratix_mission_complete（复核后显式关单的收口惯例不改）。
 * 钉住的边界：
 *   ② 有挡门子单（pending / draft 未结算）⇒ 父单维持 running，行为完全不变；
 *   ③ cancelled 子单单列放行（R3 语义不回归）：父单照样推进，回执 aggregation
 *      段 cancelled_child_ids 如实分账；
 *   ④ 已在 awaiting_review 再读不回退（settleMission 对待复核幂等直返）；
 *   ⑤ 宿主没挂聚合放行窄口 ⇒ 读路径行为与此前逐字不变（不自动放行、不报错）。
 * 输入：真 core store + 真 core mission manager + 真 MCP 工具面（真 decompose 真相位机）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 放行要真的过一遍聚合裁决与相位机（否则测的是「回执长得对」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃；
 *   3. 不改既有测试的断言 —— 本文件是新增的独立夹具。
 */

import { createMissionManager, type MissionManager } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type {
  CharacterView,
  MissionDecompositionSpec,
  MissionView,
  UnitView,
} from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { missionStatusTool } from '../tools/mission';
import type { McpHost } from '../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3, characterId: 'ch-1' },
  { id: 'u2', name: 'Trinity', status: 'idle', missionId: null, power: 5, characterId: 'ch-2' },
  // u3 无 characterId 纯占位：父单指派它 ⇒ 落地后名下依然没有角色任务（「无角色任务父单」的夹具前提）。
  { id: 'u3', name: 'Morpheus', status: 'idle', missionId: null, power: 4 },
];

const CHARACTERS: CharacterView[] = [
  { id: 'ch-1', name: 'Kimi', persona: '子单轨一', level: 1, experience: 0, agentKind: 'kimi' },
  { id: 'ch-2', name: 'Codex', persona: '子单轨二', level: 1, experience: 0, agentKind: 'codex' },
];

/** 合法四段 brief（拆解要求全段非空；与 core 聚合门测试的 BRIEF 同一口径）。 */
const BRIEF = {
  requirements: '聚合放行验收需求',
  acceptance: '父单在聚合门全绿时落待复核',
  deliverables: '读面回执与相位留痕',
  constraints: '真相位机真裁决',
};

/** 造一条合法子任务 spec（键名即身份，其余可覆盖；unitIds 缺省 ⇒ 落 draft）。 */
function spec(key: string, patch: Partial<MissionDecompositionSpec> = {}): MissionDecompositionSpec {
  return { key, title: `子任务 ${key}`, unitIds: [], brief: BRIEF, ...patch };
}

function setup() {
  const store = createStore({ units: UNITS, characters: CHARACTERS });
  const seq = { mission: 0, notice: 0 };
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
  });
  const host: McpHost = createCoreMcpHost({
    store,
    // 聚合放行窄口：生产实现 = 组合根挂的 core mission manager 窄口（同一份相位机）。
    missionAggregateSettler: {
      settleMission: (missionId) => manager.settleMission(missionId),
    },
  });
  return { store, manager, host };
}

/**
 * 造「decompose 拆出的无角色任务父单」并推到 running：
 *   createMission（draft，unitIds []）→ decompose（挂拆解记录 + 子单）→
 *   assignMission(['u3']，无 characterId 纯占位 ⇒ 名下依然没有角色任务）→ accept ⇒ running。
 * 子单形态：a 带 u1 ⇒ pending；b 缺省 ⇒ draft（谁都没 finish，天然挡门）。
 */
function decomposedRunningParent(
  store: CoreStore,
  manager: MissionManager
): { parent: MissionView; children: [MissionView, MissionView] } {
  const parent = manager.createMission({ title: '聚合放行父任务', unitIds: [] })!;
  manager.decomposeMission(parent.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
  manager.assignMission(parent.id, ['u3']);
  expect(manager.decideMission(parent.id, 'accept')?.phase).toBe('running');
  const children = storeChildren(store, parent.id);
  expect(children).toHaveLength(2);
  return { parent, children: children as [MissionView, MissionView] };
}

function storeChildren(store: CoreStore, parentId: string): MissionView[] {
  return store.getState().missions.filter((mission) => mission.parentId === parentId);
}

/** 跑完一条子任务（draft 先指派）：running → settle → awaiting_review → complete → done。 */
function finishChild(store: CoreStore, manager: MissionManager, missionId: string): void {
  const mission = store.getState().missions.find((item) => item.id === missionId)!;
  if (mission.phase === 'draft') manager.assignMission(missionId, ['u2']);
  expect(manager.decideMission(missionId, 'accept')?.phase).toBe('running');
  expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
  expect(manager.completeMission(missionId)?.phase).toBe('done');
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

interface StatusData {
  mission?: {
    id: string;
    phase: string;
    aggregation?: {
      allowed: boolean;
      reason: string;
      incomplete_child_ids: string[];
      cancelled_child_ids: string[];
    };
  };
}

interface ListStatusData {
  missions: {
    items: { id: string; phase: string }[];
  };
}

/** 单条模式查一条编组任务（触发点本身：读状态之前先跑聚合放行）。 */
async function callStatus(host: McpHost, missionId: string): Promise<StatusData> {
  const result = await missionStatusTool.handler({ mission_id: missionId }, host);
  const envelope = result.structuredContent as { ok: boolean; data: StatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 列表模式（不带 mission_id）—— 放行的另一条分支同样要在读前触发。 */
async function callStatusList(host: McpHost): Promise<ListStatusData> {
  const result = await missionStatusTool.handler({}, host);
  const envelope = result.structuredContent as { ok: boolean; data: ListStatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('聚合放行：decompose 父单读面落待复核（@since task_1797656063636_3）', () => {
  test('① 列表读触发放行：全子 done ⇒ 父单 awaiting_review（列表回执如实反映），单条回执 aggregation 翻绿', async () => {
    const { store, manager, host } = setup();
    const { parent, children } = decomposedRunningParent(store, manager);
    const [a, b] = children;
    finishChild(store, manager, a.id);
    finishChild(store, manager, b.id);
    expect(missionOf(store, parent.id)?.phase).toBe('running');

    // 第一次读走**列表模式**：放行在读前触发，回执列表如实反映新相位。
    const list = await callStatusList(host);
    const listItem = list.missions.items.find((item) => item.id === parent.id);
    expect(listItem?.phase).toBe('awaiting_review');
    expect(missionOf(store, parent.id)?.phase).toBe('awaiting_review');

    // 落点核对：放行 ≠ 关单 —— done 只认显式 stratix_mission_complete。
    const data = await callStatus(host, parent.id);
    expect(data.mission?.phase).toBe('awaiting_review');
    expect(data.mission?.aggregation?.allowed).toBe(true);
    expect(data.mission?.aggregation?.incomplete_child_ids).toEqual([]);
    expect(missionOf(store, parent.id)?.phase).toBe('awaiting_review');
  });

  test('② 挡门子单未结算 ⇒ 父单维持 running（读了也不放行；收口后同一次读照常放行）', async () => {
    const { store, manager, host } = setup();
    const { parent, children } = decomposedRunningParent(store, manager);
    const [a, b] = children;
    // a 停在 pending（待确认，未结算）；b 停在 draft —— 都挡门。
    expect(a.phase).toBe('pending');
    expect(b.phase).toBe('draft');

    // 读一遍：裁决不放行 ⇒ 父单纹丝不动。
    let data = await callStatus(host, parent.id);
    expect(data.mission?.phase).toBe('running');
    expect(data.mission?.aggregation?.allowed).toBe(false);
    expect(missionOf(store, parent.id)?.phase).toBe('running');

    // b 跑完（a 仍 pending）⇒ 还是挡门。
    finishChild(store, manager, b.id);
    data = await callStatus(host, parent.id);
    expect(data.mission?.phase).toBe('running');
    expect(data.mission?.aggregation?.incomplete_child_ids).toEqual([a.id]);

    // a 也收口 ⇒ 聚合门全绿，同一次读放行。
    finishChild(store, manager, a.id);
    data = await callStatus(host, parent.id);
    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, parent.id)?.phase).toBe('awaiting_review');
  });

  test('③ cancelled 子单单列放行（R3 语义不回归）：父单照样推进，回执 aggregation.cancelled_child_ids 如实分账', async () => {
    const { store, manager, host } = setup();
    const { parent, children } = decomposedRunningParent(store, manager);
    const [a, b] = children;
    // a 开工后叫停（cancelled = 已结算，不挡门）；b 跑完（done）。
    expect(manager.decideMission(a.id, 'accept')?.phase).toBe('running');
    expect(manager.cancelMission(a.id)?.phase).toBe('cancelled');
    finishChild(store, manager, b.id);

    const data = await callStatus(host, parent.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, parent.id)?.phase).toBe('awaiting_review');
    expect(data.mission?.aggregation?.allowed).toBe(true);
    expect(data.mission?.aggregation?.cancelled_child_ids).toEqual([a.id]);
    expect(data.mission?.aggregation?.incomplete_child_ids).toEqual([]);
  });

  test('④ 已在 awaiting_review 再读 ⇒ 不回退不重复推进（settleMission 对待复核幂等直返）', async () => {
    const { store, manager, host } = setup();
    const { parent, children } = decomposedRunningParent(store, manager);
    for (const child of children) finishChild(store, manager, child.id);
    // 第一次读：放行到待复核。
    await callStatus(host, parent.id);
    const afterFirst = missionOf(store, parent.id);
    expect(afterFirst?.phase).toBe('awaiting_review');
    const checkpointCount = afterFirst?.checkpoints?.length ?? 0;

    // 第二次读：幂等直返 —— 相位不回退、不产生第二次 settle 留痕。
    const data = await callStatus(host, parent.id);
    expect(data.mission?.phase).toBe('awaiting_review');
    const afterSecond = missionOf(store, parent.id);
    expect(afterSecond?.phase).toBe('awaiting_review');
    expect(afterSecond?.checkpoints?.length ?? 0).toBe(checkpointCount);
  });

  test('⑤ 宿主没挂聚合放行窄口 ⇒ 读路径行为与此前逐字不变（不自动放行、不报错）', async () => {
    const { store, manager } = setup();
    const { parent, children } = decomposedRunningParent(store, manager);
    for (const child of children) finishChild(store, manager, child.id);
    const bareHost: McpHost = createCoreMcpHost({ store });

    const data = await callStatus(bareHost, parent.id);

    expect(data.mission?.phase).toBe('running');
    expect(missionOf(store, parent.id)?.phase).toBe('running');
  });
});
