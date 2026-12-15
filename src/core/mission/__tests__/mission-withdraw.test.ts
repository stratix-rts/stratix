/**
 * 文件职责：**确认撤回**（confirmed → pending，@since mission_1797317009199_101）的 core 侧守卫 ——
 *   ① 零挂载：撤回落 pending、可再次确认（可逆，非终态）；
 *   ② 名下有未结算挂载任务：拒绝（withdraw-mount-not-settled），相位纹丝不动；
 *   ③ 相位机只认 confirmed：其余相位（running 等）回退被拒（illegal-transition）。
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
import type { CharacterTask, MissionView, TaskStatus, UnitView } from '../../types';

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
 * 造一条 confirmed 的编组任务：真链路建到 pending（manager.createMission），
 * 再手工把相位置成 confirmed（既有测试可接受做法 —— lineage 测试也用 setState 手工塞任务；
 * confirmed 相位的真实入口「token 超阈值的 decide」需要注入 tokenBudget，而 createMission
 * 入参不收预算 —— 手工置相位等价且零桩）。
 */
function makeConfirmedMission(
  manager: MissionManager,
  store: CoreStore,
  title = '确认单'
): MissionView {
  const created = manager.createMission({ title, unitIds: ['u1'] });
  expect(created?.phase).toBe('pending');
  const id = (created as MissionView).id;
  store.setState((state) => ({
    ...state,
    missions: state.missions.map((item) =>
      item.id === id ? { ...item, phase: 'confirmed' as const } : item
    ),
  }));
  const confirmed = store.getState().missions.find((item) => item.id === id);
  expect(confirmed?.phase).toBe('confirmed');
  return confirmed as MissionView;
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

  it('相位机只认 confirmed：running 等其余相位回退被拒（illegal-transition）', () => {
    // running 造法：预算不超阈值的普通单 —— decide+start 合并直接落 running。
    const created = manager.createMission({ title: '普通单', unitIds: ['u1'] });
    const running = manager.decideMission((created as MissionView).id, 'accept');
    expect(running?.phase).toBe('running');

    expect(manager.withdrawMissionConfirmation(running!.id)).toBeNull();
    expect(rejections.some((item) => item.code === 'illegal-transition')).toBe(true);
    expect(
      (store.getState().missions ?? []).find((item) => item.id === running?.id)?.phase
    ).toBe('running');
  });

  it('任务不存在：静默拒绝（not-found 上报，无 Notice 正文）', () => {
    expect(manager.withdrawMissionConfirmation('mission_ghost')).toBeNull();
    expect(rejections.some((item) => item.code === 'not-found')).toBe(true);
  });
});
