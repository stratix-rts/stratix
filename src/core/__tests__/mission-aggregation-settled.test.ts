/**
 * 单测：聚合验收门「已结算」口径统一（task_1797194520324_7）。
 *
 * 根因现场（mission_1797190633933_1）：双轨父任务两条轨道一轨 cancelled、一轨 done，
 * `stratix_dualtrack_synthesize` 已成功合成落盘，但父任务永远收不了尾 —— 聚合门把
 * cancelled 当「未完成」。本单统一口径：**子任务进终态（done / cancelled）= 已结算**，
 * 判据只有一份（machine.ts 的已结算裁决版，底座是包里的 isTerminalPhase）。
 *
 * 两条锚定：
 *   Pin A —— 双轨一轨 cancelled + 一轨 done：父任务可收尾（关单成功）；
 *   Pin B —— 全部 done：行为不变（父任务照常收尾）。
 *
 * @since task_1797652285353_5 收敛语义下沉回 @stratix-rts/task-engine（cancelled 结算 +
 * supersededBy 回挂链）：包函数与裁决版对 cancelled 的结论**一致**（都放行），
 * 分岔点只剩 core 的台账兜底（missing 不当 done）。本文件相应改钉：
 *   - Pin A 的「证据如实挡、裁决放行」改钉「证据如实分账（cancelledChildIds）、结论一致放行」；
 *   - 「口径分工」改钉「读回与关单同源」（gateway aggregation 吃的就是裁决版）；
 *   - 新增回挂链真 manager 链路：cancelled + supersededBy + 替代单 done ⇒ 父关单成功。
 *
 * 夹具照 mission.test.ts：真 store + 真 manager；双轨走真 `dualTrackMission`
 * （模块级登记处 beforeEach 清空隔离）；普通树走真 `decomposeMission`。
 * now 用真实时钟（假时钟会让通知一落地就被剔掉）。
 */

import { createMissionManager, type MissionManager } from '../mission';
import {
  evaluateParentMissionCompletion,
  evaluateParentMissionCompletionWithSettlementRuling,
} from '../mission/machine';
import { clearDualTrackRecords, getDualTrackRecord } from '../mission/dualtrack';
import { createStore, type CoreStore } from '../store';
import type { MissionDecompositionSpec, MissionView, UnitView, CharacterView } from '../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3, characterId: 'ch-1' },
  { id: 'u2', name: 'Trinity', status: 'idle', missionId: null, power: 5, characterId: 'ch-2' },
  { id: 'u3', name: 'Morpheus', status: 'idle', missionId: null, power: 4 },
];

const CHARACTERS: CharacterView[] = [
  { id: 'ch-1', name: 'Kimi', persona: '轨道一', level: 1, experience: 0, agentKind: 'kimi' },
  { id: 'ch-2', name: 'Codex', persona: '轨道二', level: 1, experience: 0, agentKind: 'codex' },
];

/** 合法四段 brief（双轨 / 拆解都要求全段非空；与 mission.test.ts 的 CHILD_BRIEF 同一口径）。 */
const BRIEF = {
  requirements: '同一份方案需求',
  acceptance: '对比两份交付可验收',
  deliverables: '双轨合成记录',
  constraints: '独立解题',
};

/** 造一条合法子任务 spec（键名即身份，其余可覆盖）。 */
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
  return { store, manager };
}

// 双轨元数据是**模块级登记处**（进程内共享）—— 不清会让下一个用例的父任务被判"已双轨过"。
beforeEach(() => {
  clearDualTrackRecords();
});

/** 立父任务并接单 ⇒ running（聚合门 / 相位门都只在开工后的链路上说话）。 */
function runningParent(manager: MissionManager, title = '双轨父任务'): MissionView {
  const parent = manager.createMission({ title, unitIds: [] })!;
  manager.assignMission(parent.id, ['u3']);
  expect(manager.decideMission(parent.id, 'accept')?.phase).toBe('running');
  return parent;
}

/** 拆出两条轨道子任务（a 带单位 u1 ⇒ pending；b 无单位 ⇒ draft）。 */
function dualTracks(manager: MissionManager, parentId: string) {
  const dual = manager.dualTrackMission(
    parentId,
    [
      { characterId: 'ch-1', label: '轨道一' },
      { characterId: 'ch-2', label: '轨道二' },
    ],
    BRIEF
  );
  expect(dual.ok).toBe(true);
  if (!dual.ok) throw new Error('双轨派生失败：夹具问题');
  return dual;
}

/** 叫停一条在跑的子任务 ⇒ cancelled（进终态，留墓碑）。 */
function cancelChild(manager: MissionManager, missionId: string): void {
  expect(manager.cancelMission(missionId)?.phase).toBe('cancelled');
}

/** 跑完一条子任务（draft 先指派）：running → settle → awaiting_review → complete → done。 */
function finishChild(store: CoreStore, manager: MissionManager, missionId: string): void {
  const mission = store.getState().missions.find((item) => item.id === missionId)!;
  if (mission.phase === 'draft') manager.assignMission(missionId, ['u2']);
  expect(manager.decideMission(missionId, 'accept')?.phase).toBe('running');
  expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
  expect(manager.completeMission(missionId)?.phase).toBe('done');
}

/** 父任务收尾：先落待复核（相位守门只认 awaiting_review），再显式关单。 */
function closeParent(manager: MissionManager, missionId: string): MissionView | null {
  expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
  return manager.completeMission(missionId);
}

/** 最近一条「聚合验收未过」通知（pushNotice 最新在前）。 */
function lastIncompleteNotice(store: CoreStore): string {
  const notice = store.getState().notices.filter((n) => n.text.includes('聚合验收未过'))[0];
  expect(notice).toBeDefined();
  return notice!.text;
}

describe('聚合验收门已结算口径（@since task_1797194520324_7）', () => {
  test('Pin A：双轨一轨 cancelled + 一轨 done ⇒ 父任务可收尾（cancelled 不再挡门）', () => {
    const { store, manager } = setup();
    const parent = runningParent(manager);
    const { children } = dualTracks(manager, parent.id);
    const [a, b] = children;
    expect(getDualTrackRecord(parent.id)?.tracks.map((track) => track.taskId)).toEqual([a.id, b.id]);

    // 轨道一开工后叫停（cancelled）、轨道二直接跑完（finishChild 自带 pending → running）。
    expect(manager.decideMission(a.id, 'accept')?.phase).toBe('running');
    cancelChild(manager, a.id);
    finishChild(store, manager, b.id);

    // 关单前复核包函数证据口径：a（cancelled）仍在证据列表里 —— 证据如实，裁决放行。
    const missions = store.getState().missions;
    const parentView = missions.find((mission) => mission.id === parent.id)!;
    const evidence = evaluateParentMissionCompletion(parentView, missions);
    // @since task_1797652285353_5：cancelled 已结算 ⇒ 放行；结算但非 done 显式分账。
    expect(evidence.allowed).toBe(true);
    expect(evidence.incompleteChildIds).toEqual([]);
    expect(evidence.cancelledChildIds).toEqual([a.id]);

    // 已结算裁决版放行，父任务收尾成功。
    expect(closeParent(manager, parent.id)?.phase).toBe('done');
    expect(store.getState().missions.find((mission) => mission.id === parent.id)?.phase).toBe('done');
  });

  test('Pin B：双轨两轨全部 done ⇒ 行为不变，父任务照常收尾', () => {
    const { store, manager } = setup();
    const parent = runningParent(manager);
    const { children } = dualTracks(manager, parent.id);
    const [a, b] = children;

    finishChild(store, manager, a.id);
    finishChild(store, manager, b.id);

    expect(closeParent(manager, parent.id)?.phase).toBe('done');
    expect(store.getState().missions.find((mission) => mission.id === parent.id)?.phase).toBe('done');
  });

  test('缺失的 child 仍挡门：cancelled 放行不等于"看不见就放行"', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    manager.decomposeMission(parent.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    manager.assignMission(parent.id, ['u3']);
    manager.decideMission(parent.id, 'accept');
    const children = store.getState().missions.filter((mission) => mission.parentId === parent.id);
    const [a, b] = children;

    // a 叫停（已结算）、b 跑完 —— 若缺失也算已结算，此刻就该放行。
    expect(manager.decideMission(a.id, 'accept')?.phase).toBe('running');
    cancelChild(manager, a.id);
    finishChild(store, manager, b.id);

    // 模拟「记录声明但子任务缺失」（快照恢复判脏丢弃的同一形态）⇒ 仍挡门。
    store.setState((state) => ({
      ...state,
      missions: state.missions.filter((mission) => mission.id !== a.id),
    }));

    expect(closeParent(manager, parent.id)).toBeNull();
    expect(lastIncompleteNotice(store)).toContain(a.id);
    expect(store.getState().missions.find((mission) => mission.id === parent.id)?.phase).toBe('awaiting_review');
  });

  test('在办子任务仍挡门：pending 子任务未结算，父任务照旧拒关', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    manager.decomposeMission(parent.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    manager.assignMission(parent.id, ['u3']);
    manager.decideMission(parent.id, 'accept');
    const children = store.getState().missions.filter((mission) => mission.parentId === parent.id);
    const [a, b] = children;

    // a 停在 pending（待确认，未结算）；b 跑完 ⇒ 只有 a 挡门。
    finishChild(store, manager, b.id);
    expect(closeParent(manager, parent.id)).toBeNull();
    const notice = lastIncompleteNotice(store);
    expect(notice).toContain(a.id);
    expect(notice).not.toContain(b.id);
  });

  test('读回与关单同源：包函数与裁决版对 cancelled 结论一致（结算分账口径不变）', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    manager.decomposeMission(parent.id, [spec('a', { unitIds: ['u1'] }), spec('b', { unitIds: ['u2'] })]);
    manager.assignMission(parent.id, ['u3']);
    manager.decideMission(parent.id, 'accept');
    const [a, b] = store.getState().missions.filter((mission) => mission.parentId === parent.id);

    // b 跑完；a 接单后叫停 ⇒ 名册里唯一未 done 的就是 cancelled 的 a。
    finishChild(store, manager, b.id);
    expect(manager.decideMission(a.id, 'accept')?.phase).toBe('running');
    cancelChild(manager, a.id);

    const missions = store.getState().missions;
    const parentView = missions.find((mission) => mission.id === parent.id)!;

    // 包函数：cancelled 已结算 ⇒ 放行，结算但非 done 显式分账（读回审计可见）。
    const evidence = evaluateParentMissionCompletion(parentView, missions);
    expect(evidence.allowed).toBe(true);
    expect(evidence.incompleteChildIds).toEqual([]);
    expect(evidence.cancelledChildIds).toEqual([a.id]);

    // 裁决口径（machine.ts，读回面与关单共同消费）：放行结论一致，分账原样带回。
    const ruling = evaluateParentMissionCompletionWithSettlementRuling(parentView, missions);
    expect(ruling.allowed).toBe(true);
    expect(ruling.incompleteChildIds).toEqual([]);
    expect(ruling.cancelledChildIds).toEqual([a.id]);

    expect(closeParent(manager, parent.id)?.phase).toBe('done');
  });

  test('superseded_by 回挂：cancelled 子单 + 替代单 done ⇒ 父任务可收尾（真 manager 链路）', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    manager.decomposeMission(parent.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    manager.assignMission(parent.id, ['u3']);
    manager.decideMission(parent.id, 'accept');
    const [a, b] = store.getState().missions.filter((mission) => mission.parentId === parent.id);

    // a 接单后叫停；返修按纪律立成新单独立派单（R2 模式），b 跑完、替代单也跑完。
    expect(manager.decideMission(a.id, 'accept')?.phase).toBe('running');
    cancelChild(manager, a.id);
    const replacement = manager.createMission({ title: '返修替代单', unitIds: ['u2'] })!;
    finishChild(store, manager, replacement.id);
    finishChild(store, manager, b.id);

    // 回挂标注走读侧消费面（写侧命令面另立一单）：直接给名册里的 a 挂 supersededBy。
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) =>
        mission.id === a.id ? { ...mission, supersededBy: replacement.id } : mission,
      ),
    }));

    const missions = store.getState().missions;
    const parentView = missions.find((mission) => mission.id === parent.id)!;
    const ruling = evaluateParentMissionCompletionWithSettlementRuling(parentView, missions);
    expect(ruling).toEqual({
      allowed: true,
      reason: 'ok',
      incompleteChildIds: [],
      cancelledChildIds: [],
    });
    expect(closeParent(manager, parent.id)?.phase).toBe('done');
  });

  test('superseded_by 回挂：替代单未收 ⇒ 父任务仍拒关并点名替代单 id', () => {
    const { store, manager } = setup();
    const parent = manager.createMission({ title: '父任务', unitIds: [] })!;
    manager.decomposeMission(parent.id, [spec('a', { unitIds: ['u1'] }), spec('b')]);
    manager.assignMission(parent.id, ['u3']);
    manager.decideMission(parent.id, 'accept');
    const [a, b] = store.getState().missions.filter((mission) => mission.parentId === parent.id);

    expect(manager.decideMission(a.id, 'accept')?.phase).toBe('running');
    cancelChild(manager, a.id);
    finishChild(store, manager, b.id);
    const replacement = manager.createMission({ title: '返修替代单', unitIds: ['u2'] })!;
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) =>
        mission.id === a.id ? { ...mission, supersededBy: replacement.id } : mission,
      ),
    }));

    expect(closeParent(manager, parent.id)).toBeNull();
    expect(lastIncompleteNotice(store)).toContain(replacement.id);
  });
});
