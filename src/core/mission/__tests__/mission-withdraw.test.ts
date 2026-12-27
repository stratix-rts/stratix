/**
 * 文件职责：**确认撤回**（→ pending，@since mission_1797317009199_101；task_1797796910300_1
 *   放行「running 且零挂载」；task_1798201273578_35 放行「pending 且零挂载」⇒ 落 cancelled）
 *   的 core 侧守卫 ——
 *   ① confirmed / 零挂载 running：撤回落 pending、可再次确认（可逆，非终态）；
 *   ② pending 且零挂载（建单后未派工）：落既有 cancelled 相位 —— 这条单没有「决定」可收
 *     （确认都没发生过），撤回它 = 撤单本身（墓碑留痕，不从名册消失）；
 *   ③ 名下有未结算挂载任务：拒绝（withdraw-mount-not-settled），相位纹丝不动；
 *   ④ 相位判据单源 missionWithdrawDecision：confirmed 一律可撤；running / pending 只认零挂载
 *     （口径 B：pending 的编组任务不可被挂 mission_id 角色 ⇒ 零挂载 = 从未派工）；其余相位被拒
 *     （illegal-transition）。
 *
 * 输入：真 core store + 真 core mission manager（不打桩 —— 撤回要真的过一遍相位机）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core；复用全局 worldStore 也不行 —— 每个用例一份隔离 store，跑完即弃；
 *   2. 不新增相位取值 —— confirmed / pending 都是既有词，撤回只是受控回退。
 */

import {
  createMissionManager,
  type MissionManager,
} from '../index';
import { createStore, type CoreStore } from '../../store';
import type { CoreCommandRejection } from '../../command-rejection';
import type { CharacterTask, MissionPhase, MissionView, TaskStatus, UnitView } from '../../types';
// WIP 断言走两个真相源：计数（引擎 buildMissionQueue）与可读明细（core buildWipOccupancy）。
import { buildMissionQueue, isTerminalPhase } from '@stratix-rts/task-engine';
import { buildWipOccupancy } from '../wip';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
];

/** 一条挂载角色任务（默认在跑）。 */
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

/**
 * 造一条指定相位的编组任务：真链路建到 pending（manager.createMission），
 * 再手工把相位置成目标相位（既有测试可接受做法 —— lineage 测试也用 setState 手工塞任务；
 * confirmed 相位的真实入口「token 超阈值的 decide」需要注入 tokenBudget，而 createMission
 * 入参不收预算 —— 手工置相位等价且零桩）。
 */
function makeMissionAtPhase(
  manager: MissionManager,
  store: CoreStore,
  phase: MissionPhase,
  title: string
): MissionView {
  const created = manager.createMission({ title, unitIds: ['u1'] });
  expect(created?.phase).toBe('pending');
  const id = (created as MissionView).id;
  store.setState((state) => ({
    ...state,
    missions: state.missions.map((item) =>
      item.id === id ? { ...item, phase } : item
    ),
  }));
  const mission = store.getState().missions.find((item) => item.id === id);
  expect(mission?.phase).toBe(phase);
  return mission as MissionView;
}

/** 造一条 confirmed 的编组任务（见 makeMissionAtPhase）。 */
function makeConfirmedMission(
  manager: MissionManager,
  store: CoreStore,
  title = '确认单'
): MissionView {
  return makeMissionAtPhase(manager, store, 'confirmed', title);
}

/** 拒绝记录（onRejection 端口收集）。 */
type Rejection = CoreCommandRejection;

describe('withdrawMissionConfirmation（mission_1797317009199_101）：确认撤回', () => {
  let store: CoreStore;
  let manager: MissionManager;
  let seq: Record<string, number>;
  let rejections: Rejection[];

  beforeEach(() => {
    seq = { n: 0 };
    rejections = [];
    store = createStore({ units: UNITS });
    manager = createMissionManager({
      store,
      createId: (prefix) => `${prefix}_test_${++seq.n}`,
      onRejection: (rejection) => rejections.push(rejection),
    });
  });

  it('零挂载：confirmed → pending，可再次确认（可逆，非终态）', () => {
    const mission = makeConfirmedMission(manager, store);

    // 检查点容量兜底：撤回要留痕，名册里别先塞满检查点。
    const withdrawn = manager.withdrawMissionConfirmation(mission.id);
    expect(withdrawn).not.toBeNull();
    expect(withdrawn?.phase).toBe('pending');

    // 结构化拒绝面没有记录（这是成功路径）。
    expect(rejections).toHaveLength(0);

    // 任务还在名册里（撤回 ≠ 撤掉），相位回到 pending。
    const inStore = (store.getState().missions ?? []).find((item) => item.id === mission.id);
    expect(inStore?.phase).toBe('pending');

    // 可再次确认：正常预算 ⇒ decide+start 合并，重新开工（撤回是可逆回退，不是终态墓碑）。
    const again = manager.decideMission(mission.id, 'accept');
    expect(again?.phase).toBe('running');
  });

  it('task_1798201273578_35：零挂载的 pending 可撤回（建单后未派工 ⇒ 撤单留墓碑 cancelled）', () => {
    // 死路（真机：mission_1798087854415_7 一类纯报告类单）：pending 相位上「父会话代跑」的
    // 编组单没有任何挂载凭据（口径 B：pending 的编组任务不可被挂 mission_id 角色 ⇒ 零挂载
    // = 从未派工），而 complete 只认 awaiting_review ⇒ 旧口径下既关不掉、也撤不回。
    // R1（61c904d0）给 pending 开口：撤单 ⇒ 落**既有** cancelled 相位（墓碑：建了但从未
    // 派工、被撤了）。落 pending 才是错 —— pending 上没有「决定」可收，相位不动等于什么
    // 都没发生（complete 仍拒、工具仍拒），死路照旧；相位词表一个字不加（cancelled 既有）。
    const created = manager.createMission({ title: '待确认单', unitIds: ['u1'] });
    expect(created?.phase).toBe('pending');

    const withdrawn = manager.withdrawMissionConfirmation((created as MissionView).id);
    // 放行：不是拒绝路径 —— 返回的是撤单后的编组任务，不是 null。
    expect(withdrawn).not.toBeNull();
    expect(withdrawn?.phase).toBe('cancelled');
    expect(isTerminalPhase(withdrawn!.phase)).toBe(true);
    // 撤回动作本身没被拒（相位闸放行）：账本上不报 withdraw-confirm 的 illegal-transition。
    expect(
      rejections.some(
        (item) => item.command === 'mission.withdraw-confirm' && item.code === 'illegal-transition'
      )
    ).toBe(false);
    // 撤单 ≠ 撤掉：任务还在名册里（墓碑留得住来龙去脉），相位成了 cancelled 而已。
    const inStore = (store.getState().missions ?? [])
      .find((item) => item.id === (created as MissionView).id);
    expect(inStore?.phase).toBe('cancelled');
  });

  it('task_1798201273578_35：pending 名下有未结算挂载 → 仍拒（withdraw-mount-not-settled）', () => {
    // 与 running 同一条纪律：名下有活儿就不许撤 —— 挂载守门在 manager 先拦（相位闸在后面）。
    const created = manager.createMission({ title: '挂载中的待确认单', unitIds: ['u1'] });
    const id = (created as MissionView).id;
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), roleTask('task_busy', id, 'running')],
    }));

    expect(manager.withdrawMissionConfirmation(id)).toBeNull();
    expect(rejections.some((item) => item.code === 'withdraw-mount-not-settled')).toBe(true);
    // 相位纹丝不动：撤单没落，pending 还是 pending。
    expect((store.getState().missions ?? []).find((item) => item.id === id)?.phase).toBe('pending');
  });

  it('task_1798201273578_35：pending 名下挂载已全部终态 ⇒ 放行（挂载守门只拦未结算的）', () => {
    // 判据单源 isTerminalTaskStatus：名下任务都收尾了 ⇒ 未结算计数为 0 ⇒ 与零挂载同一条边。
    const created = manager.createMission({ title: '挂载已收尾的待确认单', unitIds: ['u1'] });
    const id = (created as MissionView).id;
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), roleTask('task_done', id, 'completed')],
    }));

    expect(manager.withdrawMissionConfirmation(id)?.phase).toBe('cancelled');
  });

  it('名下有未结算挂载任务：拒绝（withdraw-mount-not-settled），相位原样', () => {
    const mission = makeConfirmedMission(manager, store);
    // 名下塞一条在跑的挂载任务（confirmed 相位允许挂载 —— missionBlocksTaskMount 放行 confirmed）。
    store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), roleTask('task_1', mission.id, 'running')] }));

    const withdrawn = manager.withdrawMissionConfirmation(mission.id);
    expect(withdrawn).toBeNull();
    // 相位纹丝不动：决定收不回来，已开工的活儿不跟着回退。
    expect(
      (store.getState().missions ?? []).find((item) => item.id === mission.id)?.phase
    ).toBe('confirmed');
    // 拒绝码点名「挂载未结算」，不是「相位不对」。
    expect(rejections.some((item) => item.code === 'withdraw-mount-not-settled')).toBe(true);
  });

  it('queued / awaiting_approval 挂载同样挡门（判据单源 isTerminalTaskStatus）', () => {
    const mission = makeConfirmedMission(manager, store);
    store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        roleTask('task_q', mission.id, 'queued'),
        roleTask('task_a', mission.id, 'awaiting_approval'),
      ],
    }));

    expect(manager.withdrawMissionConfirmation(mission.id)).toBeNull();
    expect(rejections.some((item) => item.code === 'withdraw-mount-not-settled')).toBe(true);
    expect(
      (store.getState().missions ?? []).find((item) => item.id === mission.id)?.phase
    ).toBe('confirmed');
  });

  it('挂载任务已全部终态：不挡门（判据单源 isTerminalTaskStatus）', () => {
    const mission = makeConfirmedMission(manager, store);
    store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        roleTask('task_done', mission.id, 'completed'),
        roleTask('task_fail', mission.id, 'failed'),
      ],
    }));

    const withdrawn = manager.withdrawMissionConfirmation(mission.id);
    expect(withdrawn?.phase).toBe('pending');
  });

  it('task_1797796910300_1：零挂载的 running 可撤回（车道熔断卡 running 的派单困局出口）', () => {
    // running 造法：预算不超阈值的普通单 —— decide+start 合并直接落 running（本单缺口 =
    // start 被熔断拒后 decide 已生效的这条：相位 running、名下零挂载、派不进新活儿）。
    const created = manager.createMission({ title: '普通单', unitIds: ['u1'] });
    const running = manager.decideMission((created as MissionView).id, 'accept');
    expect(running?.phase).toBe('running');

    const withdrawn = manager.withdrawMissionConfirmation(running!.id);
    expect(withdrawn?.phase).toBe('pending');
    expect(rejections).toHaveLength(0);
    // 检查点留痕不甩掉旧账：这条编组的来龙去脉（含卡 running 那一拍）仍在名册里。
    const notes = withdrawn?.checkpoints?.map((item) => item.note) ?? [];
    expect(notes.some((note) => note.includes('已撤回确认'))).toBe(true);

    // 回 pending 后可再次确认：正常预算 ⇒ decide+start 合并重新开工（可逆回退，非终态）。
    const again = manager.decideMission(running!.id, 'accept');
    expect(again?.phase).toBe('running');
  });

  it('task_1797796910300_1：零挂载的 running 撤回后名额真释放（WIP 计数归零、回到 ready）', () => {
    // 缺口的痛点在 WIP：running 占一个在制名额且派不进活儿（占用理由 not_dispatched 正是
    // 本单要解的形态）—— 撤回的真验收：计数真相源（引擎 buildMissionQueue）与可读明细
    // （core 的 buildWipOccupancy）一起回到解放前。
    const created = manager.createMission({ title: '熔断单', unitIds: ['u1'] });
    const running = manager.decideMission((created as MissionView).id, 'accept');
    expect(running?.phase).toBe('running');

    // 卡住那一拍：在制 1，占用理由是「没派出活儿、名额白占」。
    const before = store.getState().missions;
    expect(buildMissionQueue(before).inProgress).toBe(1);
    const stuck = buildWipOccupancy({ missions: before, tasks: store.getState().tasks ?? [] });
    expect(stuck.count).toBe(1);
    expect(stuck.occupants[0]?.reason).toBe('not_dispatched');

    expect(manager.withdrawMissionConfirmation(running!.id)?.phase).toBe('pending');

    // 撤回后：在制归零（pending 不计数），ready 重新收下这条单 —— 名额立刻可用。
    const after = store.getState().missions;
    expect(buildMissionQueue(after).inProgress).toBe(0);
    expect(buildMissionQueue(after).ready.some((item) => item.id === running?.id)).toBe(true);
    expect(buildWipOccupancy({ missions: after, tasks: store.getState().tasks ?? [] }).count).toBe(0);
  });

  it('running 有挂载 → 挂载码（已开工的活儿不跟着回退）；draft 从未确认过 → 相位码', () => {
    // running 且名下有未结算挂载：不是相位困局，是真有活儿在跑 —— 挂载守门拦下并点名挂载码。
    const created = manager.createMission({ title: '挂载单', unitIds: ['u1'] });
    const running = manager.decideMission((created as MissionView).id, 'accept');
    expect(running?.phase).toBe('running');
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), roleTask('task_busy', running!.id, 'running')],
    }));
    expect(manager.withdrawMissionConfirmation(running!.id)).toBeNull();
    expect(rejections.some((item) => item.code === 'withdraw-mount-not-settled')).toBe(true);
    expect(
      (store.getState().missions ?? []).find((item) => item.id === running?.id)?.phase
    ).toBe('running');

    // draft 从未确认过 —— 没有「决定」可收（@since task_1798201273578_35：放行面只加
    //   pending 起点，draft 不在内），仍拒 illegal-transition，相位纹丝不动。
    const draftOnly = makeMissionAtPhase(manager, store, 'draft', '草稿单');
    expect(manager.withdrawMissionConfirmation(draftOnly.id)).toBeNull();
    expect(
      rejections.some(
        (item) => item.command === 'mission.withdraw-confirm' && item.code === 'illegal-transition'
      )
    ).toBe(true);
    expect(
      (store.getState().missions ?? []).find((item) => item.id === draftOnly.id)?.phase
    ).toBe('draft');
  });

  it('任务不存在：静默拒绝（not-found 上报，无 Notice 正文）', () => {
    expect(manager.withdrawMissionConfirmation('mission_ghost')).toBeNull();
    expect(rejections.some((item) => item.code === 'not-found')).toBe(true);
  });
});
