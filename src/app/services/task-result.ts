import type {
  TaskResultEnvelope as EngineTaskResultEnvelope,
  TaskResultG2 as EngineTaskResultG2,
  TaskResultSegment,
} from '@stratix-rts/task-engine';

import type { TaskQueueReason } from '../../core/task';

import type { PendingContractQuestionSummary } from './dispatch-contract-question';
import type { TaskResultEvaluation } from './eval-optimize-loop';
import type { ShellActivityAnnotation } from './task-shell-ledger';

export {
  EMPTY_TASK_RESULT_CHANGES,
  taskFailureCode,
  taskResultTiming,
  taskVerificationCounts,
  WALL_CLOCK_TIMEOUT_FAILURE_CODE,
} from '@stratix-rts/task-engine';
export type {
  TaskBlockedBy,
  TaskResultArtifacts,
  TaskResultChanges,
  TaskResultFile,
  TaskResultSegment,
  TaskResultTiming,
  TaskResultVerification,
  TaskResultWorkspace,
  TaskResultWriteScope,
} from '@stratix-rts/task-engine';

export type TaskResultG2 = EngineTaskResultG2 & {
  /** 本次任务实际传给 CLI 的参考图；老审计缺省 = 字段落地前记录。 */
  readonly referenceFiles?: readonly string[];
  /**
   * 写域外**未跟踪**文件计数（快照交付 R2 修面 · task_1797829760952_20）。
   * 仅源审计带 `observed_untracked` 明细时投影（计数 = 明细长度）；老审计缺省不写键。
   */
  readonly observed_untracked?: number;
};

export type TaskResultEnvelope = Omit<EngineTaskResultEnvelope<TaskResultEvaluation>, 'g2'> & {
  /** 任务记录中的参考图清单；单条与批量视图同形，缺省 = 字段落地前记录，消费时按空数组处理。 */
  readonly referenceFiles?: readonly string[];
  /** 写域外**未跟踪**文件单列（快照交付 R2 修面 · task_1797829760952_20）；仅非空时写键。 */
  readonly outOfScopeUntracked?: readonly string[];
  readonly g2?: TaskResultG2 | null;
  /** 失败后的验尸门禁（@since task_279）：与 g2 同形；没跑 / 没有审计文件 ⇒ null。 */
  readonly postMortem?: TaskResultG2 | null;
  /**
   * 排队原因（@since task_1797177269497_6）：**只对 queued 任务给出**，
   * 词表见 core/task/queue-reason.ts 的 TaskQueueReason：
   *   - character_busy：角色执行位被占（每角色并发 1）—— 上一条收尾就自动出队；
   *   - dependency_not_ready：依赖没满足（拉取式的认领闸）—— 要人管；
   *   - instance_not_ready：这条任务属于本端点没服务的那本副本 —— 要人管；
   *   - unknown：归因不出来且从未出队、滞留超阈值 —— 没人会来出队它；
   *   - null：刚排上、暂无可归因的阻塞源（还没到滞留阈值）。
   *
   * why 排队任务才带：已经开跑 / 已收尾的任务没有「为什么还在等」这回事，
   *   带一个恒为 null 的字段只会让消费方多判一次。
   */
  readonly queueReason?: TaskQueueReason | null;
  /** 占着角色执行位的那条任务 id（queueReason=character_busy 时给出；其余为 null）。 */
  readonly blockingTaskId?: string | null;
  /** 自 queuedAt 起算的已等待毫秒（queued 任务才有）。 */
  readonly queueWaitMs?: number;
  /** 未满足的依赖（编组任务 id；queueReason=dependency_not_ready 时给出）。 */
  readonly missingDependencyIds?: readonly string[];
  /** 本端点没服务的那本副本（queueReason=instance_not_ready 时给出）。 */
  readonly missingInstanceId?: string | null;
  /**
   * 残留进程（孤儿 shell）的结算结论（@since task_1797645446676_17）——
   *   **只作附注，永不改写相位**：任务已是终态时，卡片照旧显示终态；
   *   这里给的是「收尾时还有几条进程没被收掉 / 已被显式标注为非任务活动」。
   *
   * why 要带出来：残留进程是「这单还没真结束」的直觉来源 —— 不写出来，人只能靠猜；
   *   写出来之后，状态行的相位与残留活动**分成两件事**（相位看 status，活动看这条附注）。
   *
   * 缺省 = 没有残留记录（字段整个不出现；消费方按「无附注」处理）。
   */
  readonly shells?: ShellActivityAnnotation | null;
  /**
   * 当前**未裁决**的合同提问（@since task_1797841297758_5）—— 实时读任务工作区
   *   `.stratix-scratch/contract-question.json`（worker 问「合同漏了」用的盘面通道）。
   *
   * 语义（**读口不炸**原则）：
   *   - 没问过 / 已回答（改名 `.answered` 归档）/ 工作区已回收 ⇒ **空数组**（投影恒写键 ——
   *     消费方不用判 `undefined`，`length === 0` 即「没有待裁决的提问」）；
   *   - 坏文件 / 超限 / 盘面异常 ⇒ 空数组兜底（异常细目只走 `stratix_task_status` 的
   *     `pending_questions_warning`，信封侧不携带）；
   *   - 本类型**可选**（`?`）纯为兼容字段落地前的既有夹具；生产投影（task-result-node）
   *     恒写键 —— 「字段恒在」由投影与契约测试钉住，不由类型系统的可选性代言。
   */
  readonly pendingQuestions?: readonly PendingContractQuestionSummary[];
};

export interface TaskResultRelation {
  readonly dependsOn: readonly string[];
  readonly segments: readonly TaskResultSegment[];
}

export interface TaskResultListFilter {
  readonly view: 'active' | 'done' | 'failed';
  readonly instanceId?: string;
  readonly driver?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface TaskResultListPage {
  readonly tasks: readonly TaskResultEnvelope[];
  readonly nextCursor: string | null;
}

/**
 * 聚合视图里的一条任务摘要（@since task_1797322410195_8 · mission_1797235013353_49）。
 *
 * why 摘要不带输出全文：聚合视图是「现在谁在忙、谁在等」的**调度面**，
 *   全文要走 stratix_task_result 单条读口 —— 带全文会让回执体积随任务数无界增长。
 */
export interface TaskAggregateSummary {
  readonly taskId: string;
  readonly characterId: string;
  readonly status: string;
  readonly missionId: string | null;
  /** 目标标题（从需求全文首句推导；空需求 ⇒ null）。 */
  readonly title: string | null;
  readonly createdAt: number | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
}

/** 聚合视图里一个项目实例的一行。 */
export interface TaskInstanceAggregateEntry {
  readonly instanceId: string;
  /** 大厅里的展示标题（世界态没登记这一本 ⇒ null，不编造）。 */
  readonly title: string | null;
  /** 在办（running / awaiting_approval）。 */
  readonly inFlight: number;
  /** 就绪（queued）。 */
  readonly ready: number;
  /** 终态（completed / failed / cancelled）。 */
  readonly terminal: number;
  /** 该实例当前在办 / 就绪的任务摘要（每实例至多若干条 —— 回执体积有界）。 */
  readonly tasks: readonly TaskAggregateSummary[];
}

/** 跨副本聚合视图的整份形状（按实例分组 + 合计）。 */
export interface TaskInstanceAggregate {
  readonly instances: readonly TaskInstanceAggregateEntry[];
  readonly totals: {
    readonly instances: number;
    readonly inFlight: number;
    readonly ready: number;
    readonly terminal: number;
  };
}

export interface TaskWaitResult {
  readonly result: TaskResultEnvelope;
  readonly timedOut: boolean;
}

export interface TaskResultService {
  get(taskId: string): Promise<TaskResultEnvelope | null>;
  list(filter: TaskResultListFilter): Promise<TaskResultListPage>;
  /**
   * **跨副本聚合视图**（@since task_1797322410195_8 · mission_1797235013353_49）——
   * 按项目实例分组给在办 / 就绪 / 终态计数与在办任务摘要（「N 实例统一调度面」的数据面）。
   *
   * why 是**可选**成员：没接这个面的宿主（夹具 / 只读桩）不必补实现 ——
   *   缺它 = 读不到聚合面，工具层如实报「本进程没有聚合读口」，
   *   **不拿单副本数据充数**（那会把「没有别的副本」说成「别的副本都空」）。
   */
  readonly aggregate?: (options?: {
    readonly limit?: number;
    /** 只数这个来源发起的任务（与 list 的 driver 过滤同口径）。 */
    readonly driver?: string;
  }) => Promise<TaskInstanceAggregate>;
  wait(taskId: string, timeoutMs: number): Promise<TaskWaitResult | null>;
  /**
   * 任务库（持久层）里已到终态的任务数；读不到（未实现 / 读抛错）⇒ null（不编 0）。
   *
   * why 是**可选**成员：别处的测试夹具 / 桩对象不必为它补实现（缺它 = 读不到 = null），
   *   这条计数是附加信息，不是任务信封的必需能力。
   */
  readonly countTerminal?: () => Promise<number | null>;
}
