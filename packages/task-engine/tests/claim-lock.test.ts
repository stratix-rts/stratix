/**
 * 文件职责：认领锁判据的单测（LRA 语义移植）—— 会话绑定、孤儿接管、父子继承、在制上限。
 * 输入：纯函数调用（无 IO、无时钟 —— now 由用例传入）。
 * 输出：jest 断言。
 * 禁止事项：不引入 IO；不测服务侧落盘（那是 app/services 的单测）。
 */

import {
  applyTaskClaimLockDecision,
  evaluateTaskClaimLock,
  evaluateTaskWipLimit,
  inheritTaskClaimChildLocks,
  isTaskClaimLockOrphaned,
  publishTaskClaimChildLocks,
  releaseTaskClaimLock,
  revokeTaskClaimLock,
  TASK_CLAIM_LOCK_ORPHAN_THRESHOLD_MS,
  type TaskClaimLock,
} from '@stratix-rts/task-engine';

const NOW = 1_000_000;

function lock(patch: Partial<TaskClaimLock> = {}): TaskClaimLock {
  return {
    taskId: 't1',
    sessionId: 'sess-a',
    workerId: 'w1',
    status: 'claimed',
    claimedAt: NOW - 1000,
    lastHeartbeatAt: NOW - 1000,
    childrenPublished: false,
    parentTaskId: null,
    lockedByParentTaskId: null,
    checkpoint: null,
    ...patch,
  };
}

describe('认领锁判据（LRA 语义移植）', () => {
  it('无人持锁 ⇒ 授予新锁', () => {
    const decision = evaluateTaskClaimLock(
      { taskId: 't1', sessionId: 'sess-b', workerId: 'w2' },
      { lock: null, now: NOW },
    );
    expect(decision).toMatchObject({ code: 'granted_new', granted: true, takeover: false });
    const next = applyTaskClaimLockDecision(
      decision,
      { taskId: 't1', sessionId: 'sess-b', workerId: 'w2' },
      { lock: null, now: NOW },
    );
    expect(next).toMatchObject({ sessionId: 'sess-b', workerId: 'w2', status: 'claimed' });
  });

  it('同一单双抢：别人持有且心跳未过期 ⇒ 拒绝（会话绑定）', () => {
    const decision = evaluateTaskClaimLock(
      { taskId: 't1', sessionId: 'sess-b', workerId: 'w2' },
      { lock: lock(), now: NOW },
    );
    expect(decision).toMatchObject({ code: 'rejected_already_claimed', granted: false });
    expect(decision.holder).toMatchObject({ sessionId: 'sess-a', workerId: 'w1' });
  });

  it('同一会话重入 ⇒ 幂等放行（持有期不重置）', () => {
    const decision = evaluateTaskClaimLock(
      { taskId: 't1', sessionId: 'sess-a', workerId: 'w1' },
      { lock: lock(), now: NOW },
    );
    expect(decision).toMatchObject({ code: 'granted_same_session', granted: true });
    const next = applyTaskClaimLockDecision(
      decision,
      { taskId: 't1', sessionId: 'sess-a', workerId: 'w1' },
      { lock: lock(), now: NOW },
    );
    expect(next?.claimedAt).toBe(NOW - 1000);
    expect(next?.lastHeartbeatAt).toBe(NOW);
  });

  it('孤儿接管：心跳过期（超 15 分钟阈值）⇒ 允许接管并记为 takeover', () => {
    const stale = lock({ lastHeartbeatAt: NOW - TASK_CLAIM_LOCK_ORPHAN_THRESHOLD_MS - 1 });
    expect(isTaskClaimLockOrphaned(stale, NOW)).toBe(true);
    const decision = evaluateTaskClaimLock(
      { taskId: 't1', sessionId: 'sess-b', workerId: 'w2' },
      { lock: stale, now: NOW },
    );
    expect(decision).toMatchObject({ code: 'granted_orphan_takeover', granted: true, takeover: true });
  });

  it('心跳未过期 ⇒ 不是孤儿', () => {
    expect(isTaskClaimLockOrphaned(lock(), NOW)).toBe(false);
  });

  it('父子继承：父锁在办且子任务未发布 ⇒ 子任务不可领', () => {
    const decision = evaluateTaskClaimLock(
      { taskId: 'child', sessionId: 'sess-b', workerId: 'w2' },
      { lock: null, parentLock: lock({ taskId: 'parent', childrenPublished: false }), now: NOW },
    );
    expect(decision).toMatchObject({ code: 'rejected_parent_locked', granted: false });
  });

  it('父任务发布子任务后 ⇒ 子任务可领（LOCKED_BY_PARENT 的锁被释放）', () => {
    const parentLock = lock({ taskId: 'parent', childrenPublished: false });
    const childLocks = inheritTaskClaimChildLocks(parentLock, ['child'], NOW);
    expect(childLocks[0]).toMatchObject({
      taskId: 'child',
      status: 'locked_by_parent',
      lockedByParentTaskId: 'parent',
    });
    const published = publishTaskClaimChildLocks(parentLock, childLocks, NOW);
    expect(published.parentLock.childrenPublished).toBe(true);
    expect(published.releasedChildTaskIds).toEqual(['child']);
  });

  it('锁定���父任务的子任务 ⇒ 子任务自己不可领', () => {
    const childLock = lock({
      taskId: 'child',
      status: 'locked_by_parent',
      lockedByParentTaskId: 'parent',
    });
    const decision = evaluateTaskClaimLock(
      { taskId: 'child', sessionId: 'sess-b', workerId: 'w2' },
      { lock: childLock, now: NOW },
    );
    expect(decision).toMatchObject({ code: 'rejected_locked_by_parent', granted: false });
  });

  it('释放与收回：会话不符不释放；副驾收回不看会话', () => {
    const held = lock();
    expect(releaseTaskClaimLock(held, 'sess-b')).toBe(held);
    expect(releaseTaskClaimLock(held, 'sess-a')).toBeNull();
    expect(revokeTaskClaimLock(held, 'copilot-1', NOW)).toBeNull();
  });

  it('在制上限：满了不接', () => {
    expect(evaluateTaskWipLimit(0, 1)).toMatchObject({ ok: true });
    expect(evaluateTaskWipLimit(1, 1)).toMatchObject({ ok: false });
    expect(evaluateTaskWipLimit(2, 1).reason).toContain('在制已满');
  });
});
