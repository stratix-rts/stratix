import {
  createMissionManager,
} from '../mission';
import { createStore } from '../store';

/**
 * 通道病自动改道（@since task_1797464840163_27）：
 * 角色任务 failed 且失败分类码是 `idle_timeout`（执行体判死零产出）时，
 * `settleMissionForChannelFailure` 让编组**不整单 cancelled** ——
 * 落 awaiting_review 记一次自动改道（计数 +1）；达上限（缺省 3）转人工。
 */

const MISSION_ID = 'mission-channel-reassign';

function setup(phase: 'running' | 'awaiting_review' | 'pending' = 'running') {
  const store = createStore();
  store.setState((state) => ({
    ...state,
    missions: [{
      id: MISSION_ID,
      title: '通道病改道试验',
      phase,
      unitIds: [],
      createdAt: 1,
    }],
  }));
  // why now 用真实时钟：Notice 的 expiresAt 要晚于 store 的 prune 时钟（固定假时钟会被即时清掉）。
  const manager = createMissionManager({ store, now: () => Date.now() });
  return { store, manager };
}

describe('settleMissionForChannelFailure（task_1797464840163_27）', () => {
  test('running 上第 1 次改道：落 awaiting_review、计数 1、检查点 + Notice 留痕', () => {
    const h = setup();

    const settled = h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-1');

    expect(settled?.phase).toBe('awaiting_review');
    expect(settled?.automaticReassignCount).toBe(1);
    expect(settled?.automaticReassignLimit).toBe(3);
    expect(settled?.manualReviewReason).toBeUndefined();

    // 返回值是 commit 那拍的视图（与 reopenMission 同型），检查点在其后追加 —— 从 store 读。
    const mission = h.store.getState().missions[0]!;
    const checkpoint = mission.checkpoints?.[0]?.note ?? '';
    expect(checkpoint).toContain('通道病自动改道（idle_timeout）');
    expect(checkpoint).toContain('task-died-1');
    expect(checkpoint).toContain('第 1/3 次');
    // 检查点红线（lineage.ts BLOCKING_CHECKPOINT_RULES）：不得出现这些措辞。
    expect(checkpoint).not.toContain('转人工评审');
    expect(checkpoint).not.toContain('自动重派已达上限');
    expect(checkpoint).not.toContain('基础设施相位失败');

    const notices = h.store.getState().notices ?? [];
    expect(notices).toHaveLength(1);
    expect(notices[0].text).toContain('通道病自动改道');
    expect(notices[0].text).toContain('第 1/3 次');
    expect(notices[0].level).toBe('warn');
  });

  test('第 2 次改道：计数累加到 2', () => {
    const h = setup();

    h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-1');
    const second = h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-2');

    expect(second?.phase).toBe('awaiting_review');
    expect(second?.automaticReassignCount).toBe(2);
    expect(second?.manualReviewReason).toBeUndefined();
    const mission = h.store.getState().missions[0]!;
    expect(mission.checkpoints).toHaveLength(2);
    expect(mission.checkpoints?.[1]?.note).toContain('第 2/3 次');
  });

  test('第 3 次（达限）：转人工 manualReviewReason，相位不是 cancelled', () => {
    const h = setup();

    h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-1');
    h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-2');
    const third = h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-3');

    expect(third?.phase).toBe('awaiting_review');
    expect(third?.automaticReassignCount).toBe(3);
    expect(third?.manualReviewReason).toBe('automatic-reassign-limit');
    // 转人工 Notice（复用既有文案）；通道 Notice 那一拍不重复发。
    const notices = h.store.getState().notices ?? [];
    expect(notices[0]?.text).toContain('自动重派已达上限 3 次，转人工评审');
    expect(notices[0]?.text).not.toContain('通道病自动改道');
    // 达限检查点措辞避开红线（「已达自动改道上限」≠「自动重派已达上限」）。
    const mission = h.store.getState().missions[0]!;
    const checkpoint = mission.checkpoints?.at(-1)?.note ?? '';
    expect(checkpoint).toContain('已达自动改道上限');
    expect(checkpoint).not.toContain('转人工评审');
    expect(checkpoint).not.toContain('自动重派已达上限');
  });

  test('已达限待人工再调：静默 null，零副作用', () => {
    const h = setup();
    h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-1');
    h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-2');
    h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-3');
    const noticesBefore = h.store.getState().notices?.length ?? 0;
    const checkpointsBefore = h.store.getState().missions[0].checkpoints?.length ?? 0;

    expect(h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died-4')).toBeNull();

    expect(h.store.getState().notices?.length).toBe(noticesBefore);
    expect(h.store.getState().missions[0].checkpoints?.length).toBe(checkpointsBefore);
  });

  test('终态编组（cancelled / done）：静默 null', () => {
    const h = setup();
    h.manager.cancelMission(MISSION_ID);
    expect(h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died')).toBeNull();

    const h2 = setup();
    h2.store.setState((state) => ({
      ...state,
      missions: [{ ...state.missions[0]!, phase: 'done' as const }],
    }));
    expect(h2.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died')).toBeNull();
  });

  test('编组不存在：静默 null', () => {
    const h = setup();
    expect(h.manager.settleMissionForChannelFailure('mission-gone', 'task-died')).toBeNull();
    expect(h.store.getState().notices ?? []).toEqual([]);
  });

  test('pending 编组：相位机拒绝（静默 null，无检查点无 Notice）', () => {
    const h = setup('pending');

    expect(h.manager.settleMissionForChannelFailure(MISSION_ID, 'task-died')).toBeNull();

    expect(h.store.getState().missions[0].checkpoints).toBeUndefined();
    expect(h.store.getState().notices ?? []).toEqual([]);
  });
});
