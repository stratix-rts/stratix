/**
 * 文件职责：**自造任务受控通道**（服务侧）—— 自造任务必须长在别人的目标上：
 *   无 parentGoalId 直接拒收；带 parentGoalId + 理由证据的进**副驾待确认队列**；
 *   **创建者不得自审自批**（同一 creator / reviewer 的自批一律拒收）；未确认的自造任务不执行。
 * 输入：提案（父目标 id / 理由 / 证据 / 创建者）、确认 / 驳回（审批者 id）。
 * 输出：提案裁决、待确认队列快照、确认后的记录。
 * 禁止事项：
 *   1. 自己造准入判据 —— 判据只有一份，在 @stratix-rts/task-engine 的 self-authored-task.ts；
 *   2. 让创建者自批 —— 确认口显式比对 creatorId 与 reviewerId；
 *   3. 未确认就执行 —— 未确认的记录 canSelfAuthoredTaskRun 恒 false（认领口据此拒领）。
 *
 * 术语按 docs/UBIQUITOUS-LANGUAGE.md；治理依据 docs/MISSION-GOVERNANCE.md §9/§10。
 *
 * @since task_1797240350850_1
 */

import {
  confirmSelfAuthoredTask,
  evaluateSelfAuthoredTaskProposal,
  SELF_AUTHORED_TASK_CONFIRMED_STATUS,
  SELF_AUTHORED_TASK_PENDING_STATUS,
  type SelfAuthoredTaskGateResult,
  type SelfAuthoredTaskRecord,
} from '@stratix-rts/task-engine';

/** 台账最多留多少条提案（超出丢最旧的已决条目；待确认条目不丢）。 */
export const SELF_AUTHORED_TASK_MAX_RECORDS = 256;

export interface SelfAuthoredTaskProposalInput {
  readonly parentGoalId?: string | null;
  readonly rationale?: string | null;
  readonly evidence?: readonly string[] | string | null;
  readonly creatorId: string;
}

export type SelfAuthoredTaskProposalOutcome =
  | { readonly ok: true; readonly record: SelfAuthoredTaskRecord }
  | { readonly ok: false; readonly gate: SelfAuthoredTaskGateResult };

export interface SelfAuthoredTaskServiceOptions {
  readonly now?: () => number;
  readonly maxRecords?: number;
  readonly createId?: (prefix: string) => string;
}

export interface SelfAuthoredTaskService {
  /** 提一条自造任务：过不了门槛就拒收（零副作用），过了就进待确认队列。 */
  propose(input: SelfAuthoredTaskProposalInput): SelfAuthoredTaskProposalOutcome;
  /** 副驾确认（创建者自批被拒）。确认后这条任务才可被执行。 */
  confirm(id: string, reviewerId: string): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null };
  /** 副驾驳回。 */
  reject(id: string, reviewerId: string, reason?: string): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null };
  /**
   * 把提案绑到一条真实任务上（提案被落成任务时调）。
   * 绑定后这条任务受闸：**未确认 ⇒ `canRun(taskId)` = false**（认领口不执行它）。
   */
  bindTask(
    id: string,
    taskId: string,
  ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null };
  /** 待确认队列（副驾可见）。 */
  listPending(): readonly SelfAuthoredTaskRecord[];
  /** 全部记录（已决也在，用于排查）。 */
  listAll(): readonly SelfAuthoredTaskRecord[];
  /** 查一条。 */
  get(id: string): SelfAuthoredTaskRecord | null;
  /**
   * 这条任务现在能不能被执行（认领口调用）：未确认的自造任务 ⇒ false。
   * 非自造任务（台账里没有）⇒ true（不是自造任务就没有这条闸）。
   */
  canRun(taskId: string): boolean;
}

export function createSelfAuthoredTaskService(
  options: SelfAuthoredTaskServiceOptions = {},
): SelfAuthoredTaskService {
  const now = options.now ?? ((): number => Date.now());
  const maxRecords = options.maxRecords ?? SELF_AUTHORED_TASK_MAX_RECORDS;
  let seq = 0;
  const createId = options.createId ?? ((prefix: string): string => `${prefix}_${now()}_${++seq}`);

  /** id → 记录。Map 的插入序 = 提案序。 */
  const records = new Map<string, SelfAuthoredTaskRecord>();

  /** 裁剪：待确认条目不丢；已决条目从最旧的丢起（上限内）。 */
  const compact = (): void => {
    if (records.size <= maxRecords) return;
    const settled = [...records.values()]
      .filter((record) => record.status !== SELF_AUTHORED_TASK_PENDING_STATUS)
      .sort((a, b) => a.createdAt - b.createdAt);
    let excess = records.size - maxRecords;
    for (const record of settled) {
      if (excess <= 0) break;
      records.delete(record.id);
      excess -= 1;
    }
  };

  const propose = (input: SelfAuthoredTaskProposalInput): SelfAuthoredTaskProposalOutcome => {
    const gate = evaluateSelfAuthoredTaskProposal({
      parentGoalId: input.parentGoalId ?? null,
      rationale: input.rationale ?? null,
      evidence: input.evidence ?? null,
      creatorId: input.creatorId,
      reviewerId: null,
    });
    if (!gate.ok) return { ok: false, gate };
    const evidence = typeof input.evidence === 'string'
      ? [input.evidence.trim()]
      : (input.evidence ?? []).map((item) => item.trim()).filter((item) => item.length > 0);
    const record: SelfAuthoredTaskRecord = {
      id: createId('self_authored'),
      parentGoalId: (input.parentGoalId ?? '').trim(),
      rationale: (input.rationale ?? '').trim(),
      evidence,
      creatorId: input.creatorId.trim(),
      status: SELF_AUTHORED_TASK_PENDING_STATUS,
      reviewerId: null,
      createdAt: now(),
      confirmedAt: null,
      taskId: null,
    };
    records.set(record.id, record);
    compact();
    return { ok: true, record };
  };

  const confirm = (
    id: string,
    reviewerId: string,
  ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null } => {
    const record = records.get(id);
    if (!record) return { ok: false, message: '没有这条自造任务提案', record: null };
    const verdict = confirmSelfAuthoredTask(record, reviewerId, now());
    if (!verdict.ok) return { ok: false, message: verdict.message, record };
    records.set(id, verdict.record);
    return { ok: true, message: verdict.message, record: verdict.record };
  };

  const reject = (
    id: string,
    reviewerId: string,
    reason = '副驾驳回',
  ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null } => {
    const record = records.get(id);
    if (!record) return { ok: false, message: '没有这条自造任务提案', record: null };
    if (record.creatorId === reviewerId.trim()) {
      return { ok: false, message: `创建者（${record.creatorId}）不得自审自批`, record };
    }
    const rejected: SelfAuthoredTaskRecord = {
      ...record,
      status: 'rejected',
      reviewerId: reviewerId.trim(),
      confirmedAt: null,
    };
    records.set(id, rejected);
    return { ok: true, message: reason, record: rejected };
  };

  const bindTask = (
    id: string,
    taskId: string,
  ): { readonly ok: boolean; readonly message: string; readonly record: SelfAuthoredTaskRecord | null } => {
    const record = records.get(id);
    if (!record) return { ok: false, message: '没有这条自造任务提案', record: null };
    const bound: SelfAuthoredTaskRecord = { ...record, taskId: taskId.trim() };
    records.set(id, bound);
    return { ok: true, message: '已绑定任务', record: bound };
  };

  return {
    propose,
    confirm,
    reject,
    bindTask,
    listPending: (): readonly SelfAuthoredTaskRecord[] =>
      [...records.values()].filter((record) => record.status === SELF_AUTHORED_TASK_PENDING_STATUS),
    listAll: (): readonly SelfAuthoredTaskRecord[] => [...records.values()],
    get: (id: string): SelfAuthoredTaskRecord | null => records.get(id) ?? null,
    canRun: (taskId: string): boolean => {
      for (const record of records.values()) {
        if (record.taskId !== taskId) continue;
        if (record.status !== SELF_AUTHORED_TASK_CONFIRMED_STATUS) return false;
        return record.confirmedAt !== null;
      }
      return true;
    },
  };
}
