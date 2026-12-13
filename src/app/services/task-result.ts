import type {
  TaskResultEnvelope as EngineTaskResultEnvelope,
  TaskResultG2 as EngineTaskResultG2,
  TaskResultSegment,
} from '@stratix/task-engine';

import type { TaskResultEvaluation } from './eval-optimize-loop';

export {
  EMPTY_TASK_RESULT_CHANGES,
  taskFailureCode,
  taskResultTiming,
  taskVerificationCounts,
} from '@stratix/task-engine';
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
} from '@stratix/task-engine';

export type TaskResultG2 = EngineTaskResultG2 & {
  /** 本次任务实际传给 CLI 的参考图；老审计缺省 = 字段落地前记录。 */
  readonly referenceFiles?: readonly string[];
};

export type TaskResultEnvelope = Omit<EngineTaskResultEnvelope<TaskResultEvaluation>, 'g2'> & {
  /** 任务记录中的参考图清单；单条与批量视图同形，缺省 = 字段落地前记录，消费时按空数组处理。 */
  readonly referenceFiles?: readonly string[];
  readonly g2?: TaskResultG2 | null;
  /** 失败后的验尸门禁（@since task_279）：与 g2 同形；没跑 / 没有审计文件 ⇒ null。 */
  readonly postMortem?: TaskResultG2 | null;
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

export interface TaskWaitResult {
  readonly result: TaskResultEnvelope;
  readonly timedOut: boolean;
}

export interface TaskResultService {
  get(taskId: string): Promise<TaskResultEnvelope | null>;
  list(filter: TaskResultListFilter): Promise<TaskResultListPage>;
  wait(taskId: string, timeoutMs: number): Promise<TaskWaitResult | null>;
  /**
   * 任务库（持久层）里已到终态的任务数；读不到（未实现 / 读抛错）⇒ null（不编 0）。
   *
   * why 是**可选**成员：别处的测试夹具 / 桩对象不必为它补实现（缺它 = 读不到 = null），
   *   这条计数是附加信息，不是任务信封的必需能力。
   */
  readonly countTerminal?: () => Promise<number | null>;
}
