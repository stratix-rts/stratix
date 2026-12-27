/**
 * 文件职责：**撤回 / 撤单的相位与账本必须一致**（@since task_1798373071742_3 ·
 *   mission_1798359647229_41 真机实证）——
 *   派单失败回退把编组任务退到 `pending` 之后，账上最后一条检查点写着「→ pending」，
 *   相位却读出 `cancelled`（终态）—— **相位与账本打架**：回退写相位的路径与检查点记录不一致，
 *   而且**没有任何一条记录**说它是怎么从 pending 变到 cancelled 的（撤单那笔痕被终态拒写吃掉）。
 *
 * 本文件钉四件事：
 *   ① 落点单源：撤回的「放到哪」由引擎 missionWithdrawLanding 一处说了算（manager 不另写规则）；
 *   ② 留痕随落点分流：confirmed / running 起点 ⇒「已撤回确认（<实际起点相位> → pending）」；
 *      pending 起点 ⇒「撤单（pending → cancelled）」—— 两义不再共用一句写死的假话；
 *   ③ 撤单留痕写得上：pending 起点的终态迁移**先留痕后迁移**（终态拒追加检查点 ⇒ 倒序就一点不留）；
 *   ④ **相位与账本一致**（本单的核心不变量）：撤回之后，账上最后一条检查点说的落点
 *      与真实相位一致 —— 绝不允许「pending 检查点 + cancelled 终态」这种自相矛盾的组合存在。
 *
 * 输入：真 core store + 真 core mission manager（不打桩 —— 相位迁移要真过一遍相位机）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core；不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   2. 不新增相位取值 —— pending / cancelled 都是既有词，本单只改「账怎么记」。
 */

import { createMissionManager, type MissionManager } from '../index';
import { createStore, type CoreStore } from '../../store';
import type { MissionPhase, MissionView, UnitView } from '../../types';
import { missionWithdrawLanding } from '@stratix-rts/task-engine';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
];

/** 造一条指定相位的编组任务（真链路建到 pending，再手工置相位 —— 既有测试同一做法）。 */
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
    missions: state.missions.map((item) => (item.id === id ? { ...item, phase } : item)),
  }));
  const mission = store.getState().missions.find((item) => item.id === id);
  expect(mission?.phase).toBe(phase);
  return mission as MissionView;
}

/** 最后一条检查点的正文（账上最新的一笔 —— 相位口径只跟它对齐）。 */
function lastNote(mission: MissionView | null | undefined): string {
  const notes = mission?.checkpoints?.map((item) => item.note) ?? [];
  expect(notes.length).toBeGreaterThan(0);
  return notes[notes.length - 1];
}

/**
 * 检查点正文里说的**落点相位**（「… → pending」/「… → cancelled」）。
 * 返回 null = 这条检查点没提落点（那就不能说它与相位一致）。
 */
function claimedLanding(note: string): MissionPhase | null {
  const matched = note.match(/→\s*([a-z_]+)/);
  return matched ? (matched[1] as MissionPhase) : null;
}

describe('撤回的相位写面（task_1798373071742_3 · mission_1798359647229_41）', () => {
  let store: CoreStore;
  let manager: MissionManager;
  let seq: Record<string, number>;

  beforeEach(() => {
    seq = { n: 0 };
    store = createStore({ units: UNITS });
    manager = createMissionManager({
      store,
      createId: (prefix) => `${prefix}_test_${++seq.n}`,
    });
  });

  it('① 落点单源：引擎一处说了算（confirmed / running → pending，pending → cancelled，非法起点 → null）', () => {
    // 放行 + 落点同源：判据 yes ⇒ 落点必非空（不可能各说各话）。
    expect(missionWithdrawLanding({ phase: 'confirmed' })).toBe('pending');
    expect(missionWithdrawLanding({ phase: 'running', mountedTaskCount: 0 })).toBe('pending');
    expect(missionWithdrawLanding({ phase: 'pending', mountedTaskCount: 0 })).toBe('cancelled');
    // 非法起点：判据 no ⇒ 落点空（不放行就没有落点）。
    expect(missionWithdrawLanding({ phase: 'draft' })).toBeNull();
    expect(missionWithdrawLanding({ phase: 'awaiting_review' })).toBeNull();
    expect(missionWithdrawLanding({ phase: 'running', mountedTaskCount: 1 })).toBeNull();
    expect(missionWithdrawLanding({ phase: 'pending', mountedTaskCount: 1 })).toBeNull();
  });

  it('② confirmed 起点：撤回落 pending，账上写明「confirmed → pending」（口径逐字）', () => {
    const mission = makeMissionAtPhase(manager, store, 'confirmed', '已确认单');

    const withdrawn = manager.withdrawMissionConfirmation(mission.id);
    expect(withdrawn?.phase).toBe('pending');
    expect(lastNote(withdrawn)).toBe('已撤回确认（confirmed → pending，可再次确认）');
  });

  it('② running 起点：账上写明**实际起点相位** running（不再写死 confirmed）', () => {
    const mission = makeMissionAtPhase(manager, store, 'running', '在跑单');

    const withdrawn = manager.withdrawMissionConfirmation(mission.id);
    expect(withdrawn?.phase).toBe('pending');
    // 旧口径把起点写死成 confirmed —— 账上说的不是这次真发生的迁移。
    expect(lastNote(withdrawn)).toContain('已撤回确认（running → pending');
    expect(lastNote(withdrawn)).not.toContain('confirmed');
  });

  it('③ pending 起点（撤单）：落 cancelled **且留痕写得上**（终态迁移不留痕 = 账本失忆）', () => {
    const mission = makeMissionAtPhase(manager, store, 'pending', '未派工单');

    const withdrawn = manager.withdrawMissionConfirmation(mission.id);
    expect(withdrawn?.phase).toBe('cancelled');
    // 关键：撤单这一笔在账上**看得见**（倒序留痕 ⇒ 终态拒写吃不掉它）。
    const note = lastNote(withdrawn);
    expect(note).toContain('撤单（pending → cancelled');
    // 不再是那句写死的假话（对 pending 起点说「已撤回确认（confirmed → pending）」是骗账）。
    expect(note).not.toContain('已撤回确认');
  });

  it('④ 相位与账本一致：撤回后账上最后一条检查点说的落点 = 真实相位（禁「pending 检查点 + cancelled 终态」）', () => {
    // 三条起点各走一遍，逐条核对「账说的」与「相位读的」是同一个词。
    const cases: readonly { phase: MissionPhase; expected: MissionPhase }[] = [
      { phase: 'confirmed', expected: 'pending' },
      { phase: 'running', expected: 'pending' },
      { phase: 'pending', expected: 'cancelled' },
    ];
    for (const item of cases) {
      const mission = makeMissionAtPhase(manager, store, item.phase, `起点 ${item.phase}`);
      const withdrawn = manager.withdrawMissionConfirmation(mission.id);
      expect(withdrawn?.phase).toBe(item.expected);
      const note = lastNote(withdrawn);
      expect(claimedLanding(note)).toBe(item.expected);
      // 自相矛盾的组合（账上停在 pending、相位却是终态）一条都不许存在。
      expect(claimedLanding(note) === 'pending' && withdrawn?.phase === 'cancelled').toBe(false);
    }
  });
});
