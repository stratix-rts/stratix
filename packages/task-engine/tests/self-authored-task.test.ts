/**
 * 文件职责：自造任务准入门槛的单测 —— 无 parentGoalId 拒收、理由/证据必填、创建者不自审自批。
 * 输入：纯函数调用。
 * 输出：jest 断言。
 * 禁止事项：不引入 IO（台账落库在 app/services 的单测）。
 */

import {
  canSelfAuthoredTaskRun,
  confirmSelfAuthoredTask,
  evaluateSelfAuthoredTaskProposal,
  SELF_AUTHORED_TASK_CONFIRMED_STATUS,
  SELF_AUTHORED_TASK_PENDING_STATUS,
  type SelfAuthoredTaskRecord,
} from '@stratix-rts/task-engine';

function record(patch: Partial<SelfAuthoredTaskRecord> = {}): SelfAuthoredTaskRecord {
  return {
    id: 'sa_1',
    parentGoalId: 'goal_1',
    rationale: 'goal_1 的验收缺一环',
    evidence: ['reports/x.md:12'],
    creatorId: 'worker-a',
    status: SELF_AUTHORED_TASK_PENDING_STATUS,
    reviewerId: null,
    createdAt: 100,
    confirmedAt: null,
    taskId: null,
    ...patch,
  };
}

describe('自造任务准入门槛', () => {
  it('无 parentGoalId ⇒ 直接拒收', () => {
    const result = evaluateSelfAuthoredTaskProposal({
      parentGoalId: null,
      rationale: '想做的事',
      evidence: ['e1'],
      creatorId: 'worker-a',
    });
    expect(result).toMatchObject({ ok: false, code: 'rejected_missing_parent_goal' });
  });

  it('无理由 / 无证据 ⇒ 拒收', () => {
    expect(
      evaluateSelfAuthoredTaskProposal({
        parentGoalId: 'goal_1',
        rationale: '  ',
        evidence: ['e1'],
        creatorId: 'worker-a',
      }).code,
    ).toBe('rejected_missing_rationale');
    expect(
      evaluateSelfAuthoredTaskProposal({
        parentGoalId: 'goal_1',
        rationale: '理由',
        evidence: [],
        creatorId: 'worker-a',
      }).code,
    ).toBe('rejected_missing_evidence');
  });

  it('带 parentGoalId + 理由 + 证据 ⇒ 进副驾待确认队列（未确认）', () => {
    const result = evaluateSelfAuthoredTaskProposal({
      parentGoalId: 'goal_1',
      rationale: 'goal_1 的验收缺一环',
      evidence: ['reports/x.md:12'],
      creatorId: 'worker-a',
    });
    expect(result).toMatchObject({ ok: true, code: 'accepted_pending_confirmation' });
  });

  it('创建者不得自审自批', () => {
    const result = evaluateSelfAuthoredTaskProposal({
      parentGoalId: 'goal_1',
      rationale: '理由',
      evidence: ['e1'],
      creatorId: 'worker-a',
      reviewerId: 'worker-a',
    });
    expect(result).toMatchObject({ ok: false, code: 'rejected_self_approval' });
  });

  it('确认口同样拒绝创建者自批', () => {
    const verdict = confirmSelfAuthoredTask(record(), 'worker-a', 200);
    expect(verdict).toMatchObject({ ok: false, code: 'rejected_self_approval' });
  });

  it('别人确认 ⇒ 确认态；未确认的自造任务不执行', () => {
    const verdict = confirmSelfAuthoredTask(record(), 'copilot-1', 200);
    expect(verdict).toMatchObject({ ok: true, code: 'confirmed' });
    expect(verdict.record.status).toBe(SELF_AUTHORED_TASK_CONFIRMED_STATUS);
    expect(canSelfAuthoredTaskRun(record())).toBe(false);
    expect(canSelfAuthoredTaskRun(verdict.record)).toBe(false); // 还没挂上任务 id ⇒ 不可执行
    expect(canSelfAuthoredTaskRun({ ...verdict.record, taskId: 'task_1' })).toBe(true);
  });
});
