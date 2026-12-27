/**
 * 回归测试：自造任务受控通道（服务侧 IO）—— task_1797240350850_1。
 *
 * 覆盖验收项：
 *   ① 无 parentGoalId 的自造任务被拒（且零副作用）；
 *   ② 未确认的自造任务不执行（canRun = false）；副驾确认后才可执行；
 *   ③ 创建者不得自审自批（提案口与确认口两处都拒）。
 *
 * 判据本身在 @stratix-rts/task-engine 的 self-authored-task.ts（纯函数），这里只测 IO 侧的行为。
 */

import {
  SELF_AUTHORED_TASK_CONFIRMED_STATUS,
  SELF_AUTHORED_TASK_PENDING_STATUS,
} from '@stratix-rts/task-engine';

import { createSelfAuthoredTaskService } from '../services/self-authored-task-service';

describe('自造任务受控通道（task_1797240350850_1）', () => {
  const base = 1_700_000_000_000;
  let clock = base;
  const now = (): number => clock;

  it('无 parentGoalId ⇒ 直接拒绝（零副作用）', () => {
    const service = createSelfAuthoredTaskService({ now });

    const outcome = service.propose({
      parentGoalId: null,
      rationale: '我觉得这条该做',
      evidence: ['docs/ROADMAP.md'],
      creatorId: 'worker_a',
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('不该通过');
    expect(outcome.gate.code).toBe('rejected_missing_parent_goal');
    // 零副作用：台账里什么都没有。
    expect(service.listAll()).toHaveLength(0);
    expect(service.listPending()).toHaveLength(0);
  });

  it('缺理由 / 缺证据 ⇒ 拒绝', () => {
    const service = createSelfAuthoredTaskService({ now });

    const noRationale = service.propose({
      parentGoalId: 'goal_1',
      rationale: '   ',
      evidence: ['docs/a.md'],
      creatorId: 'worker_a',
    });
    expect(noRationale.ok).toBe(false);
    if (!noRationale.ok) expect(noRationale.gate.code).toBe('rejected_missing_rationale');

    const noEvidence = service.propose({
      parentGoalId: 'goal_1',
      rationale: '补一条回归',
      evidence: [],
      creatorId: 'worker_a',
    });
    expect(noEvidence.ok).toBe(false);
    if (!noEvidence.ok) expect(noEvidence.gate.code).toBe('rejected_missing_evidence');
    expect(service.listAll()).toHaveLength(0);
  });

  it('带齐 parentGoalId + 理由 + 证据 ⇒ 进待确认队列；未确认不执行', () => {
    const service = createSelfAuthoredTaskService({ now });

    const outcome = service.propose({
      parentGoalId: 'goal_1',
      rationale: '父目标缺一条回归',
      evidence: ['docs/a.md', 'docs/b.md'],
      creatorId: 'worker_a',
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('该通过');
    expect(outcome.record.status).toBe(SELF_AUTHORED_TASK_PENDING_STATUS);
    expect(outcome.record.parentGoalId).toBe('goal_1');
    expect(service.listPending()).toHaveLength(1);

    // 提案落成任务后，未确认 ⇒ 不执行。
    const bound = service.bindTask(outcome.record.id, 'task_9');
    expect(bound.ok).toBe(true);
    expect(service.canRun('task_9')).toBe(false);

    // 副驾确认 ⇒ 可执行。
    const confirmed = service.confirm(outcome.record.id, 'copilot_1');
    expect(confirmed.ok).toBe(true);
    expect(confirmed.record?.status).toBe(SELF_AUTHORED_TASK_CONFIRMED_STATUS);
    expect(service.canRun('task_9')).toBe(true);
    expect(service.listPending()).toHaveLength(0);
  });

  it('创建者不得自审自批（确认口拒）', () => {
    const service = createSelfAuthoredTaskService({ now });
    const outcome = service.propose({
      parentGoalId: 'goal_1',
      rationale: '父目标缺一条回归',
      evidence: ['docs/a.md'],
      creatorId: 'worker_a',
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('该通过');

    const selfApprove = service.confirm(outcome.record.id, 'worker_a');
    expect(selfApprove.ok).toBe(false);
    expect(selfApprove.message).toContain('不得自审自批');
    // 没确认 ⇒ 仍不可执行。
    expect(service.canRun('task_9')).toBe(true); // 台账里没有绑定 ⇒ 不是自造任务
    service.bindTask(outcome.record.id, 'task_9');
    expect(service.canRun('task_9')).toBe(false);
  });

  it('副驾驳回后不再可执行', () => {
    const service = createSelfAuthoredTaskService({ now });
    const outcome = service.propose({
      parentGoalId: 'goal_1',
      rationale: '父目标缺一条回归',
      evidence: ['docs/a.md'],
      creatorId: 'worker_a',
    });
    if (!outcome.ok) throw new Error('该通过');
    service.bindTask(outcome.record.id, 'task_10');

    const rejected = service.reject(outcome.record.id, 'copilot_1', '不需要');
    expect(rejected.ok).toBe(true);
    expect(rejected.record?.status).toBe('rejected');
    expect(service.canRun('task_10')).toBe(false);
  });
});
