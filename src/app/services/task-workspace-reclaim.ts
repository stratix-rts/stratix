/**
 * 任务工作区回收的端口（类型面）—— 判据在 @stratix-rts/task-engine（纯函数），IO 在 node 侧。
 *
 * why 分三层：策略（包里的纯函数）/ 事实（node 侧查 git + 盘）/ 动作（node 侧执行）。
 *   端口这一层只描述「谁提供事实」与「清单长什么样」—— 调用方（CLI / 未来的周期调度）
 *   不需要知道 git 怎么跑。
 *
 * @since task_1797157995728_13（P3 任务工作区回收）
 */

import type { WorkspaceReclaimAction } from '@stratix-rts/task-engine';

import type { TaskStatus } from '../../core/types';

export type {
  WorkspaceReclaimAction,
  WorkspaceReclaimDecision,
  WorkspaceReclaimSkipReason,
} from '@stratix-rts/task-engine';

/** 回收所需的事实源（由调用方注入；实现侧只读，不改状态）。 */
export interface TaskWorkspaceReclaimOptions {
  /** 数据目录：工作区登记处、任务现场保存物都在它下面。 */
  readonly dataDir: string;
  /** 任务相位真相源；查不到（null/undefined）⇒ 该条目跳过（不凭登记处的 outcome 猜）。 */
  readonly getTaskStatus: (
    taskId: string
  ) => TaskStatus | null | undefined | Promise<TaskStatus | null | undefined>;
  /** 执行环持有的在途租约查询（缺省 = 只信登记态）。 */
  readonly hasActiveLease?: (taskId: string) => boolean | Promise<boolean>;
  /**
   * 结果信封读取口（可选）：回收前把信封快照存进 task-artifacts/<taskId>/envelope.json。
   * 缺省 = 不存（现场保全只保 diff / 日志；读口本身不依赖工作区存在，信封照样读得到）。
   */
  readonly getTaskEnvelope?: (taskId: string) => Promise<unknown | null>;
  /** 时钟（测试可注入）。 */
  readonly now?: () => number;
  readonly logger?: (line: string) => void;
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
}

/** 清单里的一条（dry-run 与真执行共用同一份形状）。 */
export interface TaskWorkspaceReclaimItem {
  readonly taskId: string;
  readonly branch: string;
  readonly directory: string;
  /** 任务相位（null = 查不到）。 */
  readonly status: TaskStatus | string | null;
  /** 是否已合并进 base；null = 判不出来（保守按未合并处理）。 */
  readonly merged: boolean | null;
  /** 将执行的动作。 */
  readonly action: WorkspaceReclaimAction;
  /** 机器可读原因码。 */
  readonly reason: string;
  /** 人话补充。 */
  readonly detail?: string;
  /** 结果信封是否已被读走。 */
  readonly envelopeRead: boolean;
  /** 是否已超过保留期。 */
  readonly retentionExpired: boolean;
  /** 是否显式 retain（显式保留 ⇒ 永不被回收）。 */
  readonly retainExplicit: boolean;
  /** 现场保存物目录（回收后仍在那里）。 */
  readonly artifactDirectory: string | null;
  /** 真执行时：动作是否真的执行成功。 */
  readonly executed?: boolean;
  /** 真执行时：失败原因（如实透出，不吞）。 */
  readonly error?: string;
  /** 真执行时：现场保存物里补齐了哪些文件。 */
  readonly capturedArtifacts?: readonly string[];
}

/** 一轮回收的清单（dry-run 与真执行同形）。 */
export interface TaskWorkspaceReclaimPlan {
  readonly mode: 'dry-run' | 'execute';
  /** 保留期（天）：与工作区 GC 共用同一份配置（<dataDir>/workspace-gc.json 的 retainDays）。 */
  readonly retentionDays: number;
  readonly items: readonly TaskWorkspaceReclaimItem[];
  /** 可回收的条目数（action ≠ skip）。 */
  readonly reclaimable: number;
  /** 跳过的条目数。 */
  readonly skipped: number;
}

/** 真执行的结果（清单 + 执行结果）。 */
export interface TaskWorkspaceReclaimReport extends TaskWorkspaceReclaimPlan {
  readonly mode: 'execute';
  /** 成功执行的条目数。 */
  readonly reclaimed: number;
  /** 执行失败的条目数。 */
  readonly failed: number;
  /** 回收掉的分支数。 */
  readonly branchesDeleted: number;
}
