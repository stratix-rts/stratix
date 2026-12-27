/**
 * 回归测试：认领锁台账（服务侧 IO）—— task_1797240350850_1（任务悬赏认领：原子锁 + 人设倾向 + 自造任务受控通道）。
 *
 * 覆盖验收项：
 *   ① 两个 worker 抢同一单只有一个成功（双抢一胜）；
 *   ② 认领锁孤儿接管（心跳过期 ⇒ 可接管）；
 *   ③ 认领锁父子继承（父锁在办 ⇒ 子任务不许被单独抢；发布后可领）。
 *
 * 判据本身在 @stratix-rts/task-engine 的 claim-lock.ts（纯函数），这里只测 IO 侧的行为与审计。
 */

import { TASK_CLAIM_LOCK_ORPHAN_THRESHOLD_MS } from '@stratix-rts/task-engine';

import {
  createTaskClaimLockService,
  TASK_CLAIM_LOCK_DEFAULT_WIP_LIMIT,
  type TaskClaimLockAuditAction,
} from '../services/task-claim-lock-service';

describe('认领锁台账（task_1797240350850_1）', () => {
  const base = 1_700_000_000_000;
  let clock = base;
  const now = (): number => clock;

  it('双抢一胜：两个 worker 抢同一单只有一个成功', () => {
    const locks = createTaskClaimLockService({ now });

    const first = locks.acquire({ taskId: 'task_1', sessionId: 'session_a', workerId: 'worker_a' });
    const second = locks.acquire({ taskId: 'task_1', sessionId: 'session_b', workerId: 'worker_b' });

    expect(first.granted).toBe(true);
    expect(first.decision.code).toBe('granted_new');
    expect(second.granted).toBe(false);
    expect(second.decision.code).toBe('rejected_already_claimed');
    expect(second.decision.holder?.workerId).toBe('worker_a');
    // 输的那把不覆盖赢的那把。
    expect(locks.getLock('task_1')?.workerId).toBe('worker_a');
    // 审计里有两条（一次认领、一次拒绝）。
    const actions = locks.audit().map((entry) => entry.action);
    expect(actions).toContain('claim');
    expect(actions).toContain('reject_conflict');
  });

  it('同一会话重入是幂等的（不重置持有期）', () => {
    const locks = createTaskClaimLockService({ now });

    const first = locks.acquire({ taskId: 'task_2', sessionId: 'session_a', workerId: 'worker_a' });
    clock += 1_000;
    const again = locks.acquire({ taskId: 'task_2', sessionId: 'session_a', workerId: 'worker_a' });

    expect(first.granted).toBe(true);
    expect(again.granted).toBe(true);
    expect(again.decision.code).toBe('granted_same_session');
    expect(locks.getLock('task_2')?.claimedAt).toBe(first.lock?.claimedAt);
  });

  it('孤儿接管：心跳过期后别的会话可以接管（阈值 15 分钟）', () => {
    const locks = createTaskClaimLockService({ now });

    const first = locks.acquire({ taskId: 'task_3', sessionId: 'session_a', workerId: 'worker_a' });
    expect(first.granted).toBe(true);

    // 未过期时别人抢不走。
    clock += TASK_CLAIM_LOCK_ORPHAN_THRESHOLD_MS - 1_000;
    const tooEarly = locks.acquire({ taskId: 'task_3', sessionId: 'session_b', workerId: 'worker_b' });
    expect(tooEarly.granted).toBe(false);
    expect(tooEarly.decision.code).toBe('rejected_already_claimed');

    // 过期后（孤儿）可接管。
    clock += 2_000;
    const takeover = locks.acquire({ taskId: 'task_3', sessionId: 'session_b', workerId: 'worker_b' });
    expect(takeover.granted).toBe(true);
    expect(takeover.decision.code).toBe('granted_orphan_takeover');
    expect(takeover.decision.takeover).toBe(true);
    expect(locks.getLock('task_3')?.workerId).toBe('worker_b');
    const actions: TaskClaimLockAuditAction[] = locks.audit().map((entry) => entry.action);
    expect(actions).toContain('takeover');
  });

  it('父子继承：父锁在办时子任务不许被单独抢，发布后可领', () => {
    const locks = createTaskClaimLockService({ now, wipLimit: 4 });

    const parent = locks.acquire({
      taskId: 'parent_1',
      sessionId: 'session_a',
      workerId: 'worker_a',
      childTaskIds: ['child_1'],
    });
    expect(parent.granted).toBe(true);
    expect(parent.inheritedChildTaskIds).toEqual(['child_1']);
    expect(locks.getLock('child_1')?.status).toBe('locked_by_parent');

    // 子任务被单独抢 ⇒ 拒。
    const childClaim = locks.acquire({ taskId: 'child_1', sessionId: 'session_b', workerId: 'worker_b' });
    expect(childClaim.granted).toBe(false);
    expect(childClaim.decision.code).toBe('rejected_locked_by_parent');

    // 父任务发布子任务 ⇒ 子任务的父锁解除，子任务可被领。
    expect(locks.publishChildren('parent_1', 'session_a')).toBe(true);
    const afterPublish = locks.acquire({ taskId: 'child_1', sessionId: 'session_b', workerId: 'worker_b' });
    expect(afterPublish.granted).toBe(true);
  });

  it('在制上限：满了不接', () => {
    const locks = createTaskClaimLockService({ now });

    const first = locks.acquire({ taskId: 'task_4', sessionId: 'session_a', workerId: 'worker_a' });
    expect(first.granted).toBe(true);
    expect(first.wip.limit).toBe(TASK_CLAIM_LOCK_DEFAULT_WIP_LIMIT);

    const second = locks.acquire({ taskId: 'task_5', sessionId: 'session_a', workerId: 'worker_a' });
    expect(second.granted).toBe(false);
    expect(second.wip.ok).toBe(false);
    expect(locks.audit().some((entry) => entry.action === 'reject_wip')).toBe(true);
  });

  it('副驾收回：不管会话，收走并记审计', () => {
    const locks = createTaskClaimLockService({ now });
    locks.acquire({ taskId: 'task_6', sessionId: 'session_a', workerId: 'worker_a' });

    expect(locks.revoke('task_6', 'reviewer_x', '副驾否决')).toBe(true);
    expect(locks.getLock('task_6')).toBeNull();
    const revokeEntry = locks.audit().find((entry) => entry.action === 'revoke');
    expect(revokeEntry?.reason).toContain('副驾否决');
  });
});
