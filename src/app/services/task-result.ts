import type {
  TaskResultEnvelope as EngineTaskResultEnvelope,
  TaskResultSegment,
} from '@stratix/task-engine';

import type { TaskResultEvaluation } from './eval-optimize-loop';

export {
  EMPTY_TASK_RESULT_CHANGES,
  taskFailureCode,
  taskVerificationCounts,
} from '@stratix/task-engine';
export type {
  TaskBlockedBy,
  TaskResultArtifacts,
  TaskResultChanges,
  TaskResultFile,
  TaskResultG2,
  TaskResultSegment,
  TaskResultVerification,
  TaskResultWorkspace,
  TaskResultWriteScope,
} from '@stratix/task-engine';

export type TaskResultEnvelope = EngineTaskResultEnvelope<TaskResultEvaluation>;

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
}
