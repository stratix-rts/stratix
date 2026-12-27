/**
 * 文件职责：**「进待复核的任务凭据」这条规则的现行行为复现钉**
 *   （@since mission_1798134155778_25 · requirement 4 路线：不改机器，钉住现行语义）。
 *
 * 本单（mission_1798134155778_25）的源码考证结论 = **设计内行为**，依据三条（详见交付报告）：
 *
 *   ① 进 `awaiting_review` 的**每一条生产路径**都自带凭据：
 *      - 角色任务 completed 回报（`settleMission`）—— 凭据 = 那条任务记录；
 *      - 失败但交付快照成形（`settleMissionForDeliveryReview`）—— 留痕点名任务 id；
 *      - 通道病自动改道（`settleMissionForChannelFailure`）—— 留痕点名判死的任务 id；
 *      - 聚合放行（decompose 父单）—— 凭据 = 子单已全部结算。
 *   ② 「零挂载 running 编组可落待复核」这条语义被**既有夹具钉住**（多处，写范围外）
 *      —— 收紧即打死返修 / 收尾回路。
 *   ③ 「settle 零噪声留痕」这条语义同样被既有血统留痕契约钉住（写范围外）
 *      —— 给每次 settle 加凭据检查点即打破它。
 *
 * ⇒ 本单**不改机器**：相位机 `settle` 的放行口径与 core 的留痕口径逐字不动。
 *   本文件把**现行行为**钉住（零挂载 + 零 checkpoint 编组走完可疑路径后落在哪、履历什么样），
 *   并把「进待复核要不要带任务凭据」的判据表（`missionSettleDecision`，单一出处）钉住 ——
 *   将来若要收紧放行口径（或加凭据留痕），这是一次**有意识的既有语义改动**，
 *   必须连带改上列既有夹具，不该夹带在轻单里。
 *
 * 输入：真 core store + 真 core mission manager（不打桩 —— 落待复核要真的过一遍相位机）。
 * 输出：jest 断言。
 */

import { missionSettleDecision } from '@stratix-rts/task-engine';

import { createMissionManager, type MissionManager } from '../index';
import { createStore, type CoreStore } from '../../store';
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

describe('进待复核的任务凭据 · 现行行为复现钉（mission_1798134155778_25）', () => {
  let store: CoreStore;
  let manager: MissionManager;
  let seq: number;

  beforeEach(() => {
    seq = 0;
    store = createStore({ units: UNITS });
    manager = createMissionManager({
      store,
      createId: (prefix) => `${prefix}_test_${++seq}`,
    });
  });

  /** 建一条 running 的编组任务（零挂载、零 checkpoint 的起点）。 */
  function runningMission(title = '待办单'): MissionView {
    const created = manager.createMission({ title, unitIds: ['u1'] });
    expect(created?.phase).toBe('pending');
    const accepted = manager.decideMission((created as MissionView).id, 'accept');
    expect(accepted?.phase).toBe('running');
    return accepted as MissionView;
  }

  it('现行行为：零挂载 + 零 checkpoint 编组走完可疑路径（settle）⇒ 落待复核、放行口径未收紧', () => {
    // 判据表（单一出处 @stratix-rts/task-engine）：零挂载 ⇒ **没有**任务凭据。
    expect(missionSettleDecision({ phase: 'running', mountedTaskCount: 0 })).toBe('no');
    // 但现行放行口径不动：running 上的 settle 仍落待复核（既有语义，本单不改）。
    const mission = runningMission('零挂载单');
    expect(mission.checkpoints ?? []).toHaveLength(0);
    expect(store.getState().tasks ?? []).toHaveLength(0);

    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
    expect(store.getState().missions.find((item) => item.id === mission.id)?.phase).toBe('awaiting_review');
  });

  it('现行行为：名下有挂载任务记录 ⇒ 凭据成立（判据表 yes），落待复核的路径不变', () => {
    expect(missionSettleDecision({ phase: 'running', mountedTaskCount: 1 })).toBe('yes');
    const mission = runningMission('有活儿单');
    store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), roleTask('task_1', mission.id, 'running')],
    }));

    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  });

  it('兜底路径：落在待复核的零挂载编组**不是死单** —— 返修回路 reopen + 撤回确认回 pending 都通', () => {
    // 父会话在待复核上要的正常回路（requirement 2 点名的「派单/收单路径」）：
    //   reopen（awaiting_review → running）⇒ 撤回确认（running 且零挂载 ⇒ 放行）⇒ pending
    //   ⇒ 重新 confirm（确认即开工）。判据单源 = missionWithdrawDecision。
    const mission = runningMission('零挂载单');
    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
    expect(manager.reopenMission(mission.id)?.phase).toBe('running');
    expect(manager.withdrawMissionConfirmation(mission.id)?.phase).toBe('pending');
    expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  });
});
