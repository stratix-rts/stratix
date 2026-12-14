/**
 * 工作区生命周期的**回收触发器**（端口 + 纯判据）—— 终态即回收，阈值清扫降为兜底。
 *
 * why 是「端口 + 纯判据」两层（与 `task-workspace-reclaim.ts` 同款分层）：
 *   - **判据**（`decideWorkspaceLifecycleReclaim`）：纯函数，无 IO。同一条判定路径同时服务
 *     「终态转换处即时回收」与「兜底清扫」，两者不可能漂移。
 *   - **事实与动作**在 `workspace-lifecycle-reclaim-node.ts`（git + 盘 + 登记处）。
 *
 * why 判据不落在 @stratix/task-engine：包里那份 `decideWorkspaceReclaim` 的口径是
 *   「终态 **且**（信封已被读走 **或** 超过保留期）」—— 那是**阈值清扫**口径（到期才清）。
 *   本单的口径是「终态**由生命周期驱动**，编组收口 / 验尸与 R2 决策落地后**立即**回收」，
 *   两者时点不同 ⇒ 不复用包里的判据（详见交付报告「需要包侧改什么」一节）。
 *
 * 四个触发器（SPEC「修复」四条）：
 *   ① completed 且**编组收口**（复核 / 合并完成）⇒ 立即回收；
 *   ② failed ⇒ **验尸信息入库且 R2 决策落地后**才回收（不在验尸 / R2 窗口内抢删现场）；
 *   ③ cancelled ⇒ 即时回收（同样先快照再删）；
 *   ④ miss / 失联（driver 心跳超时判孤儿）⇒ **进对账名单**，对账后才回收（不永久滞留）。
 *
 * 硬约束（在判据里钉住，不靠调用方自觉）：
 *   - **在途（running 有租约）/ queued 的工作区永不清**；
 *   - **显式 retain 的工作区永不清**；
 *   - **幂等**：已回收的再次触发直接跳过，不报错（登记条目已不在 ⇒ `already_reclaimed`）；
 *   - **保护窗可越过但有界**：验尸 / R2 窗口内的回收请求延后（defer），窗口过长（超过保留期）
 *     才强行回收 —— 现场快照先落盘 ⇒ 不永久滞留。
 *
 * @since task_1797234245337_42（mission_1797125675369_6）
 */

import type { TaskStatus } from '../../core/types';

/** 回收触发器（四个，与 SPEC 一一对应）。 */
export type WorkspaceLifecycleTrigger = 'completed' | 'failed' | 'cancelled' | 'miss';

/**
 * 回收动作。
 *
 * why 前三个沿用 @stratix/task-engine 的 `WorkspaceReclaimAction` 词表（同一批动作名），
 *   后三个是生命周期特有的：`defer`（保护窗内延后）/ `reconcile`（进对账名单）/ `skip`。
 */
export type WorkspaceLifecycleReclaimAction =
  | 'reclaim_workspace'
  | 'reclaim_workspace_and_branch'
  | 'delete_branch'
  | 'defer'
  | 'reconcile'
  | 'skip';

/** 判定所需的事实（由 node 侧查出来喂进来；本函数自己不查任何东西）。 */
export interface WorkspaceLifecycleReclaimFacts {
  /** 触发器。 */
  readonly trigger: WorkspaceLifecycleTrigger;
  /** 任务真相源读到的相位；null/undefined = 查不到。 */
  readonly taskStatus: TaskStatus | string | null | undefined;
  /** 任务**显式**要求保留工作区（人工保留 ⇒ 永不被回收）。 */
  readonly retainExplicit: boolean;
  /** 执行环还持有在途租约（这一轮还没收干净）。 */
  readonly activeLease: boolean;
  /** 工作区目录还在盘上。 */
  readonly workspaceExists: boolean;
  /** 工作区目录形状不合规（在托管根之外）⇒ 拒绝删除。 */
  readonly workspaceUnsafe: boolean;
  /** 分支还在。 */
  readonly branchExists: boolean;
  /** 分支是否已合并进 base；null = 判不出来（保守按未合并处理）。 */
  readonly branchMerged: boolean | null;
  /** 分支是否被**别的**工作区占着（占着就不许删）。 */
  readonly branchInUse: boolean;
  /** completed 触发器：编组是否已收口（复核 / 合并完成）。缺省口径 = 无编组即视为已收口。 */
  readonly missionWrappedUp: boolean;
  /** failed 触发器：本条失败是否**需要**验尸信息（失败码属于要验尸的那一类）。 */
  readonly postMortemRequired: boolean;
  /** failed 触发器：验尸信息是否已入库（post-mortem.json 已落盘）。 */
  readonly postMortemRecorded: boolean;
  /** failed 触发器：本条失败是否**需要**R2 决策落地（编组任务的返修/放弃决策）。 */
  readonly r2DecisionRequired: boolean;
  /** failed 触发器：R2 决策是否已落地。 */
  readonly r2DecisionRecorded: boolean;
  /** miss 触发器：孤儿是否已完成对账。 */
  readonly reconciled: boolean;
  /** 保留期已过（保护窗延后超过保留期 ⇒ 强行回收，不永久滞留）。 */
  readonly retentionExpired: boolean;
}

/** 判定结果。 */
export interface WorkspaceLifecycleReclaimDecision {
  readonly action: WorkspaceLifecycleReclaimAction;
  /** 机器可读的原因码。 */
  readonly reason: string;
  /** 人话补充。 */
  readonly detail?: string;
}

/** 终态口径：与 @stratix/task-engine 的终态表同源（completed / failed / cancelled）。 */
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

function isTerminal(status: TaskStatus | string | null | undefined): boolean {
  return typeof status === 'string' && TERMINAL_STATUSES.has(status);
}

/**
 * 生命周期回收的唯一判据。
 *
 * why 顺序是「便宜的否定判据在前」：查不到任务 / 在途租约 / 非终态 / 显式保留
 *   都在任何 IO 之前就能否掉 —— 绝大多数条目死在第一条或第三条。
 */
export function decideWorkspaceLifecycleReclaim(
  facts: WorkspaceLifecycleReclaimFacts
): WorkspaceLifecycleReclaimDecision {
  if (facts.taskStatus === null || facts.taskStatus === undefined) {
    return { action: 'skip', reason: 'task_not_found' };
  }
  // 在途（running 有租约）/ queued 的工作区永不清 —— 四条触发器一律先过这一关。
  if (facts.activeLease) {
    return { action: 'skip', reason: 'active_lease' };
  }
  if (facts.trigger === 'miss') {
    // 失联（driver 心跳超时）：相位可能仍是 running —— 这里只把它**进对账名单**，
    // 对账完成才允许回收（不直接删现场）。
    if (!facts.reconciled) {
      return {
        action: 'reconcile',
        reason: 'orphan_reconciliation_pending',
        detail: '失联工作区进对账名单；对账确认后才回收',
      };
    }
  } else if (!isTerminal(facts.taskStatus)) {
    return {
      action: 'skip',
      reason: 'task_not_terminal',
      detail: String(facts.taskStatus),
    };
  }
  if (facts.retainExplicit) {
    return { action: 'skip', reason: 'retain_requested' };
  }
  if (facts.workspaceUnsafe) {
    return {
      action: 'skip',
      reason: 'unsafe_directory',
      detail: '工作区目录形状不合规（不在托管根之内）⇒ 拒绝删除',
    };
  }
  if (!facts.workspaceExists && !facts.branchExists) {
    return { action: 'skip', reason: 'already_reclaimed' };
  }

  // ── 触发器各自的闸门 ──
  if (facts.trigger === 'completed' && !facts.missionWrappedUp) {
    // 编组未收口（复核 / 合并未完成）⇒ 延后回收；保留期已过才强行回收（不永久滞留）。
    if (!facts.retentionExpired) {
      return {
        action: 'defer',
        reason: 'mission_not_wrapped_up',
        detail: '编组尚未收口（复核 / 合并未完成）⇒ 回收延后',
      };
    }
  }
  if (facts.trigger === 'failed') {
    if (facts.postMortemRequired && !facts.postMortemRecorded && !facts.retentionExpired) {
      return {
        action: 'defer',
        reason: 'post_mortem_pending',
        detail: '验尸信息尚未入库 ⇒ 不在验尸窗口内抢删现场',
      };
    }
    if (facts.r2DecisionRequired && !facts.r2DecisionRecorded && !facts.retentionExpired) {
      return {
        action: 'defer',
        reason: 'r2_decision_pending',
        detail: 'R2 决策尚未落地 ⇒ 不在决策窗口内抢删现场',
      };
    }
  }

  // ── 动作：分支删不删按「是否已合并进 base」决定 ──
  const merged = facts.branchMerged === true && !facts.branchInUse;
  if (!facts.workspaceExists) {
    if (merged) return { action: 'delete_branch', reason: 'branch_merged' };
    return {
      action: 'skip',
      reason: 'branch_not_merged',
      detail: facts.branchExists
        ? '工作区已不在，但分支未合并进 base（或正被别的工作区占用）⇒ 保留分支'
        : '工作区与分支都不在',
    };
  }
  if (merged) return { action: 'reclaim_workspace_and_branch', reason: 'branch_merged' };
  return {
    action: 'reclaim_workspace',
    reason: 'branch_not_merged',
    detail: '分支未合并进 base ⇒ 只删工作区，分支保留',
  };
}

/** 一次回收请求的输入（由任务状态机在终态转换处给出）。 */
export interface WorkspaceLifecycleReclaimInput {
  readonly taskId: string;
  readonly trigger: WorkspaceLifecycleTrigger;
  /** 关联编组任务（没有编组的普通任务为空）。 */
  readonly missionId?: string | null;
  /** failed 触发器：本条失败是否需要验尸信息（失败码属于要验尸的那一类）。 */
  readonly postMortemRequired?: boolean;
}

/** 一次回收请求的结果（如实透出，不吞）。 */
export interface WorkspaceLifecycleReclaimOutcome {
  readonly taskId: string;
  readonly trigger: WorkspaceLifecycleTrigger;
  readonly action: WorkspaceLifecycleReclaimAction;
  readonly reason: string;
  /** 真的回收掉了（工作区已删）。 */
  readonly reclaimed: boolean;
  /** 现场保存物目录（快照落盘处）；null = 没有。 */
  readonly artifactDirectory: string | null;
  /** 本次快照下来的文件名。 */
  readonly capturedArtifacts?: readonly string[];
  /** 失败原因（如实透出）。 */
  readonly error?: string;
}

/** 生命周期回收端口（app 层；Node 实现见 workspace-lifecycle-reclaim-node.ts）。 */
export interface WorkspaceLifecycleReclaimPort {
  /** 终态转换处调用：按触发器回收（或延后 / 进对账名单 / 跳过）。 */
  reclaimOnTerminal(
    input: WorkspaceLifecycleReclaimInput
  ): Promise<WorkspaceLifecycleReclaimOutcome>;
  /**
   * 兜底清扫（阈值口径）：**只处理生命周期回收漏网的条目**。
   *
   * why 是兜底不是主路径：主路径是终态转换处的即时回收；本方法给漏网的（事件没赶上 /
   * 进程重启）补一刀，且**只在容量超阈值时**才删 —— 保留期清扫已由生命周期回收接管。
   */
  sweepLeftovers(): Promise<WorkspaceLifecycleSweepResult>;
}

/** 兜底清扫的结果。 */
export interface WorkspaceLifecycleSweepResult {
  /** 生命周期回收补回的条目（漏网补刀的结果）。 */
  readonly lifecycleReclaimed: readonly WorkspaceLifecycleReclaimOutcome[];
  /** 阈值兜底删掉的条目（漏网 + 容量超阈值）。 */
  readonly thresholdFallback: readonly { readonly taskId: string; readonly bytes: number }[];
  /** 保护窗内（验尸 / R2 未落地）⇒ 阈值兜底也不碰的条目。 */
  readonly protected: readonly string[];
  /** 兜底清扫后仍留在登记处的条目数（= 漏网 + 保护窗内）。 */
  readonly remaining: number;
}
