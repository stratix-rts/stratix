/**
 * 文件职责：**自造任务**的准入门槛（纯判据）—— 自造任务必须长在别人的目标上。
 * 输入：提案（父目标 id / 理由 / 证据 / 创建者 id / 审批者 id）。
 * 输出：准不准进副驾待确认队列（拒绝码 + 一句话理由）。
 * 禁止事项：
 *   1. 放行「没有父目标」的自造任务 —— 无 parentGoalId 一律拒收；
 *   2. 让创建者自审自批 —— 审批者与创建者同 id ⇒ 拒收；
 *   3. 在这里做 IO —— 落库在服务侧（src/app/services/self-authored-task-service.ts）。
 *
 * 口径依据：docs/MISSION-GOVERNANCE.md §9/§10（认领 = 悬赏制 + 人设倾向；自造任务必须长在别人目标上）。
 *
 * @since task_1797240350850_1
 */

/** 自造任务在副驾确认前的状态 —— 未确认的自造任务**不执行**。 */
export const SELF_AUTHORED_TASK_PENDING_STATUS = 'awaiting_copilot_confirmation';

/** 自造任务确认后的状态。 */
export const SELF_AUTHORED_TASK_CONFIRMED_STATUS = 'confirmed';

export type SelfAuthoredTaskGateCode =
  | 'rejected_missing_parent_goal'
  | 'rejected_missing_rationale'
  | 'rejected_missing_evidence'
  | 'rejected_self_approval'
  | 'accepted_pending_confirmation';

export interface SelfAuthoredTaskProposal {
  /** 父目标 id（别人的目标）—— 自造任务必须挂在它下面。 */
  readonly parentGoalId?: string | null;
  /** 理由：为什么要造这条任务。 */
  readonly rationale?: string | null;
  /** 证据：理由的凭据（至少一条）。 */
  readonly evidence?: readonly string[] | string | null;
  /** 创建者（driver / 角色 id）。 */
  readonly creatorId: string;
  /** 审批者（副驾）；缺省 = 还没人批。 */
  readonly reviewerId?: string | null;
}

export interface SelfAuthoredTaskGateResult {
  readonly ok: boolean;
  readonly code: SelfAuthoredTaskGateCode;
  readonly message: string;
}

function evidenceList(evidence: SelfAuthoredTaskProposal['evidence']): string[] {
  if (!evidence) return [];
  if (typeof evidence === 'string') return evidence.trim() ? [evidence.trim()] : [];
  return evidence.map((item) => (item ?? '').trim()).filter((item) => item.length > 0);
}

/**
 * 自造任务准入门槛（纯函数）：
 *   1. 无 parentGoalId ⇒ 拒收（自造任务必须长在别人的目标上）；
 *   2. 无理由 ⇒ 拒收；
 *   3. 无证据 ⇒ 拒收（理由要有凭据）；
 *   4. 审批者 == 创建者 ⇒ 拒收（创建者不自审自批）；
 *   5. 其余 ⇒ 进副驾待确认队列（未确认前不执行）。
 */
export function evaluateSelfAuthoredTaskProposal(
  proposal: SelfAuthoredTaskProposal,
): SelfAuthoredTaskGateResult {
  const parentGoalId = (proposal.parentGoalId ?? '').trim();
  if (!parentGoalId) {
    return {
      ok: false,
      code: 'rejected_missing_parent_goal',
      message: '自造任务必须挂在别人的目标上（parentGoalId 缺省）',
    };
  }
  const rationale = (proposal.rationale ?? '').trim();
  if (!rationale) {
    return {
      ok: false,
      code: 'rejected_missing_rationale',
      message: '自造任务必须写清理由（rationale）',
    };
  }
  const evidence = evidenceList(proposal.evidence);
  if (evidence.length === 0) {
    return {
      ok: false,
      code: 'rejected_missing_evidence',
      message: '自造任务必须带理由证据（evidence 至少一条）',
    };
  }
  const creatorId = (proposal.creatorId ?? '').trim();
  const reviewerId = (proposal.reviewerId ?? '').trim();
  if (reviewerId && creatorId && reviewerId === creatorId) {
    return {
      ok: false,
      code: 'rejected_self_approval',
      message: `创建者（${creatorId}）不得自审自批：换一个审批者`,
    };
  }
  return {
    ok: true,
    code: 'accepted_pending_confirmation',
    message: '自造任务已进副驾待确认队列；确认前不执行',
  };
}

/** 一条自造任务的台账记录（服务侧落盘形状）。 */
export interface SelfAuthoredTaskRecord {
  readonly id: string;
  readonly parentGoalId: string;
  readonly rationale: string;
  readonly evidence: readonly string[];
  readonly creatorId: string;
  readonly status: string;
  readonly reviewerId: string | null;
  readonly createdAt: number;
  readonly confirmedAt: number | null;
  /** 确认后物化出来的任务 id（未确认时为 null ⇒ 未确认的自造任务没有可领的任务）。 */
  readonly taskId: string | null;
}

/** 这条自造任务现在能不能被执行（未确认 ⇒ 不能）。 */
export function canSelfAuthoredTaskRun(record: {
  readonly status?: string;
  readonly confirmedBy?: string | null;
  readonly taskId?: string | null;
}): boolean {
  const confirmed =
    record.status === SELF_AUTHORED_TASK_CONFIRMED_STATUS
    || (record.confirmedBy ?? null) !== null;
  return confirmed && (record.taskId ?? null) !== null;
}

/**
 * 副驾确认一条自造任务（纯函数）：创建者自批一律拒收。
 * 返回的是**裁决**，不是落库动作（落库在服务侧）。
 */
export function confirmSelfAuthoredTask(
  record: SelfAuthoredTaskRecord,
  reviewerId: string,
  now: number,
): { readonly ok: boolean; readonly code: 'confirmed' | 'rejected_self_approval' | 'rejected_not_pending'; readonly message: string; readonly record: SelfAuthoredTaskRecord } {
  const reviewer = (reviewerId ?? '').trim();
  if (!reviewer) {
    return {
      ok: false,
      code: 'rejected_not_pending',
      message: '确认需要审批者 id',
      record,
    };
  }
  if (reviewer === record.creatorId) {
    return {
      ok: false,
      code: 'rejected_self_approval',
      message: `创建者（${record.creatorId}）不得自审自批`,
      record,
    };
  }
  if (record.status !== SELF_AUTHORED_TASK_PENDING_STATUS) {
    return {
      ok: false,
      code: 'rejected_not_pending',
      message: `这条自造任务不在待确认队列（当前状态 ${record.status}）`,
      record,
    };
  }
  return {
    ok: true,
    code: 'confirmed',
    message: '已确认',
    record: {
      ...record,
      status: SELF_AUTHORED_TASK_CONFIRMED_STATUS,
      reviewerId: reviewer,
      confirmedAt: now,
    },
  };
}
