export const MAX_SELECTION_SIZE = 256;
export const MAX_MISSION_CHECKPOINTS = 64;
export const MAX_MISSION_DEPENDENCIES = 32;
export const MISSION_PRIORITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type MissionPriority = (typeof MISSION_PRIORITIES)[number];
export const DEFAULT_MISSION_PRIORITY: MissionPriority = 'P2';
export const DEFAULT_MISSION_WIP_LIMIT = 2;
export const MAX_TASK_SUMMARY_LEN = 2_000;
export const MAX_TASK_PLAN_LEN = 8_000;
export const DEFAULT_INSTANCE_ID = 'wsp_sandbox';
export const MIN_DECOMPOSITION_CHILDREN = 2;
export const MAX_DECOMPOSITION_CHILDREN = 6;

export type ProjectInstanceId = string;
export type MissionPhase = 'draft' | 'pending' | 'confirmed' | 'running' | 'done' | 'cancelled';

export interface MissionBrief {
  readonly requirements?: string;
  readonly acceptance?: string;
  readonly deliverables?: string;
  readonly constraints?: string;
}

export interface MissionCheckpoint {
  readonly at: number;
  readonly note: string;
}

export interface MissionDecompositionChildRecord {
  /** 客户端 key：拆解计划内的稳定标识，重进状态后据此关联子任务。 */
  readonly key: string;
  /** 物化出的子 mission id。 */
  readonly missionId: string;
}

export interface MissionDecompositionRecord {
  /** 拆解时间戳。 */
  readonly at: number;
  /** 按输入顺序排列的 key -> missionId 映射。 */
  readonly children: readonly MissionDecompositionChildRecord[];
}

export interface MissionView {
  readonly id: string;
  readonly title: string;
  readonly phase: MissionPhase;
  readonly unitIds: readonly string[];
  readonly createdAt: number;
  readonly brief?: MissionBrief;
  readonly checkpoints?: readonly MissionCheckpoint[];
  readonly dependsOn?: readonly string[];
  readonly priority?: MissionPriority;
  readonly instanceId?: ProjectInstanceId | null;
  readonly parentId?: string | null;
  readonly decomposition?: MissionDecompositionRecord;
}

export type ConfirmDecision = 'accept' | 'reject';

export type TaskStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface TaskDeliveryContract {
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly verificationCommands: readonly string[];
}

export interface TaskWorkspaceSpec {
  readonly baseRef?: string;
  readonly branch?: string;
  readonly retain?: boolean;
  readonly delivery?: TaskDeliveryContract;
}

export interface CharacterTask {
  readonly id: string;
  readonly characterId: string;
  readonly prompt: string;
  readonly status: TaskStatus;
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly output: string;
  readonly plan?: string;
  readonly missionId?: string | null;
  readonly instanceId?: ProjectInstanceId | null;
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly maxOutputEvents?: number;
  readonly idempotencyKey?: string;
  readonly driver?: string;
  readonly workspace?: TaskWorkspaceSpec;
}
