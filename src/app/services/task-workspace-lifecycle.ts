/**
 * 任务级 worktree 生命周期端口。app/task-service 只认识租约，不依赖 git/fs；
 * Node 实现在 task-workspace-lifecycle-node.ts，由 service 组合根注入。
 */

import type { TaskWorkspaceSpec } from '../../core/types';

import type { TaskDeliveryAudit, TaskDeliveryReview } from './task-delivery';
import type { BaseStaleEvidence } from './task-delivery-base-stale';
import type { TaskExecutionEnvironment } from './task-execution-environment';
import type { TaskDeliveryExtraRwChange } from '@stratix-rts/task-engine';

export type TaskDeliveryAuditRecord = TaskDeliveryAudit & {
  /** 本次执行实际透传给 CLI 的参考图清单；老审计缺省 = 字段落地前记录。 */
  readonly referenceFiles?: readonly string[];
  /**
   * 基线漂移复核证据（@since task_1797688376238_38）：复核确实发生过才有；
   * 没发生过 ⇒ 键不存在（形状不变纪律，空则不写）。
   */
  readonly baseStale?: BaseStaleEvidence;
  /** 写域外未跟踪文件单列；这些路径保留在 writeScope.violations 并判死。 */
  readonly observed_untracked?: readonly string[];
  /** 已知副产物豁免命中清单；仅确有排除时写键。 */
  readonly sideEffectExclusions?: readonly string[];
  /**
   * 附加可写仓（extra_rw_paths）的交付差量留痕（@since task_1797950282510_19）。
   * G2 的 `changes` 看不见附加仓 ⇒ 零改动交付判定要靠这半边救活（判定在 task-service）；
   * 仅声明过附加仓时写键（形状不变纪律）。
   */
  readonly extraRwChanges?: readonly TaskDeliveryExtraRwChange[];
};

export type TaskWorkspaceDeliveryReview = Omit<TaskDeliveryReview, 'audit'> & {
  readonly audit: TaskDeliveryAuditRecord;
};

export interface TaskWorkspacePrepareInput {
  readonly taskId: string;
  /** 活跃实例项目根，也是 git worktree 元数据操作的发生地。 */
  readonly sourceCwd: string;
  readonly workspace: TaskWorkspaceSpec;
  /** 任务记录中的归一后参考图绝对路径；随登记项与交付审计保留。 */
  readonly referenceFiles?: readonly string[];
}

export interface TaskWorkspaceSettleInput {
  readonly outcome: 'completed' | 'failed';
  readonly sessionLog: string;
  /** 与 G2 使用同一份任务交付合同；缺省 = 老行为，收尾快照收全部改动。 */
  readonly allowedPaths?: readonly string[];
}

export interface TaskWorkspaceWipSnapshotRecord {
  /** 首次执行之后，因 index.lock 占用而重试的次数。 */
  readonly indexLockRetries: number;
  /** 重试前累计等待的毫秒数。 */
  readonly indexLockWaitMs: number;
}

export interface TaskWorkspaceSettlement {
  readonly directory: string;
  readonly branch: string;
  readonly headCommit: string;
  readonly retained: boolean;
  readonly artifactDirectory: string | null;
  /** 未进入自动 WIP 提交的范围外文件；仅非空时携带，不表示越界违规。 */
  readonly outOfScopeFiles?: readonly string[];
  /**
   * 写域外**未跟踪**文件单列（快照交付 R2 修面 · task_1797829760952_20）。
   * 判据与 G2/验尸执行器同一腿（`ls-files --others --exclude-standard`）；仅非空时携带。
   * 语义与 outOfScopeFiles 相同：范围外交接保留、不表示越界违规。
   */
  readonly outOfScopeUntracked?: readonly string[];
  /** 仅发生 index.lock 重试时携带。 */
  readonly wipSnapshot?: TaskWorkspaceWipSnapshotRecord;
  readonly error?: string;
}

export interface TaskWorkspaceLease {
  readonly cwd: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly nodeModulesDependencyNotice?: string;
  /**
   * 引擎 dist 相对本工区源码滞后（或无法核实）的只读告警（@since task_1797792191637_7）。
   * 仅在 node_modules 为软链形态时核对；不改链、不阻断 prepare。
   */
  readonly nodeModulesStalenessNotice?: string;
  /** 首轮、审批续段与 G2 共用的任务专属进程环境。 */
  readonly executionEnvironment: TaskExecutionEnvironment;
  /** 幂等：首轮/审批续段共享同一租约，终态只提交、保存、回收一次。 */
  reviewDelivery(): Promise<TaskWorkspaceDeliveryReview | null>;
  settle(input: TaskWorkspaceSettleInput): Promise<TaskWorkspaceSettlement>;
  /**
   * 失败后的验尸门禁（@since task_279，可选）：对**已现场保存的提交**跑一遍与 G2 同一份
   * verificationCommands + 写范围审计，结果写到 task-artifacts/<taskId>/post-mortem.json。
   * 只许在 settle() 之后调用（现场保存提交先落地）；没登记交付合同 / 工作区已不在 ⇒ null。
   * 它不是 G2：不改写登记项里的 deliveryAudit，也不改任务终态。
   */
  readonly postMortem?: () => Promise<TaskWorkspaceDeliveryReview | null>;
}

/**
 * 租约的**可序列化引用**（@since task_249）：续段记录要跨重启保存"首轮用的那个 worktree"，
 *   但租约本体带函数（reviewDelivery / settle）—— **不能序列化**。
 *
 * why 只存引用：够恢复出"同一个目录 / 同一个分支 / 同一个基点 / 同一份进程环境"，
 *   而 reviewDelivery / settle 由 Node 实现**从 task-workspaces 登记处找回同一 active 租约**
 *   后复用（幂等语义不变：终态只提交、保存、回收一次）。
 *   不新建第二套 worktree 管理 —— 登记处仍是唯一真相源。
 */
export interface TaskWorkspaceLeaseRef {
  readonly taskId: string;
  /** worktree 目录（派发 cwd）。 */
  readonly directory: string;
  readonly branch: string;
  readonly baseCommit: string;
  /** 任务专属进程环境（数据目录 / 日志目录）。 */
  readonly executionEnvironment: TaskExecutionEnvironment;
}

export interface TaskWorkspaceLifecycle {
  prepare(input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease>;
  /**
   * **恢复接缝**（@since task_249；可选方法）：从登记处找回**同一个 active 租约**。
   *
   * why 是可选方法：既有实现与单测里的 fake 不必被迫改（没有恢复能力 = 不支持恢复，
   *   上层据此诚实失败，而不是假装租约还在）。
   * 返回 null = 找不到可恢复的租约（登记处不一致 / 已回收）⇒ 上层不得自动续发。
   */
  restore?(ref: TaskWorkspaceLeaseRef): Promise<TaskWorkspaceLease | null>;
}

export function taskWorkspaceSettlementNotice(
  lease: TaskWorkspaceLease,
  result: TaskWorkspaceSettlement
): string {
  const artifacts = result.artifactDirectory
    ? `commit ${result.headCommit}，diff/日志已保存到 ${result.artifactDirectory}`
    : `现场保存失败：${result.error ?? '未知原因'}`;
  const disposition = result.retained ? `工作区保留在 ${result.directory}` : '工作区已回收（分支与登记保留）';
  return `任务工作区 ${lease.branch}：${artifacts}；${disposition}`;
}
