/**
 * 任务级 worktree 生命周期端口。app/task-service 只认识租约，不依赖 git/fs；
 * Node 实现在 task-workspace-lifecycle-node.ts，由 service 组合根注入。
 */

import type { TaskWorkspaceSpec } from '../../core/types';

import type { TaskDeliveryReview } from './task-delivery';
import type { TaskExecutionEnvironment } from './task-execution-environment';

export interface TaskWorkspacePrepareInput {
  readonly taskId: string;
  /** 活跃实例项目根，也是 git worktree 元数据操作的发生地。 */
  readonly sourceCwd: string;
  readonly workspace: TaskWorkspaceSpec;
}

export interface TaskWorkspaceSettleInput {
  readonly outcome: 'completed' | 'failed';
  readonly sessionLog: string;
}

export interface TaskWorkspaceSettlement {
  readonly directory: string;
  readonly branch: string;
  readonly headCommit: string;
  readonly retained: boolean;
  readonly artifactDirectory: string | null;
  readonly error?: string;
}

export interface TaskWorkspaceLease {
  readonly cwd: string;
  readonly branch: string;
  readonly baseCommit: string;
  /** 首轮、审批续段与 G2 共用的任务专属进程环境。 */
  readonly executionEnvironment: TaskExecutionEnvironment;
  /** 幂等：首轮/审批续段共享同一租约，终态只提交、保存、回收一次。 */
  reviewDelivery(): Promise<TaskDeliveryReview | null>;
  settle(input: TaskWorkspaceSettleInput): Promise<TaskWorkspaceSettlement>;
}

export interface TaskWorkspaceLifecycle {
  prepare(input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease>;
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
