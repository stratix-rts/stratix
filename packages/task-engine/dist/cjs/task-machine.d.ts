import { type CharacterTask, type MissionPriority, type ProjectInstanceId, type TaskArtifacts, type TaskDifficulty, type TaskFamily, type TaskLabels, type TaskPipeline, type TaskReviewOf, type TaskRisk, type TaskSource, type TaskSpec, type TaskStatus, type TaskWorkspaceSpec } from './types';
export type TaskErrorCode = 'illegal-transition';
export interface TaskTransition {
    readonly next: CharacterTask;
    readonly changed: boolean;
    readonly error?: TaskErrorCode;
}
export type TaskAction = {
    type: 'start';
    at: number;
} | {
    type: 'complete';
    at: number;
    output: string;
    artifacts?: TaskArtifacts;
} | {
    type: 'fail';
    at: number;
    reason: string;
} | {
    type: 'cancel';
    at: number;
} | {
    type: 'requestApproval';
    at: number;
    plan: string;
} | {
    type: 'approve';
    at: number;
} | {
    type: 'reject';
    at: number;
}
/**
 * 拉取式认领（SAC A1）：queued → running，并在**同一次迁移**里写入认领记录（claim）、
 * 流水线阶段（pipeline）与承接角色（带了才改写 characterId）。
 */
 | {
    type: 'claim';
    at: number;
    workerId: string;
    characterId?: string;
    /** 租约时长（毫秒）；到期时刻 = at + leaseMs。 */
    leaseMs: number;
    wakeTicketId?: string;
}
/** 续租（SAC A1）：只对「running 且持有效认领」的任务生效，到期时刻改写为 at + leaseMs。 */
 | {
    type: 'renewLease';
    at: number;
    leaseMs: number;
}
/**
 * 租约过期（SAC A1）：**相位不变**（仍 running），只标过期（claim.expiredAt）并递增 epoch ——
 * 旧 epoch 的后续调用据此被拒（fencing）。只对「running、持认领、未标过期、租约已到 at」生效。
 */
 | {
    type: 'expireLease';
    at: number;
};
export declare function isTerminalTaskStatus(status: TaskStatus): boolean;
export declare function isActiveTaskStatus(status: TaskStatus): boolean;
export declare function createQueuedTask(input: {
    readonly id: string;
    readonly characterId: string;
    readonly prompt: string;
    readonly createdAt: number;
    readonly missionId?: string | null;
    readonly instanceId?: ProjectInstanceId | null;
    readonly timeoutMs?: number;
    readonly idleTimeoutMs?: number;
    readonly maxOutputEvents?: number;
    readonly idempotencyKey?: string;
    readonly driver?: string;
    readonly workspace?: TaskWorkspaceSpec;
    /**
     * 参考图（派单时给的本地图片路径）。
     *
     * @since mission_1796617749404_46（S1）：可选字段 —— 缺省 = 不带参考图（行为与旧版逐字不变）。
     * 形状与 `workspace` 同型（可选 + 缺省即缺省）：core 与本包都只**原样带过**，不解释、不校验 ——
     *   校验在派单**前**做（MCP 工具层 + 宿主端口，见 src/app/services/task-reference-files-node.ts），
     *   派单前不合法一律零副作用拒收。
     */
    readonly referenceFiles?: readonly string[];
    readonly source?: TaskSource;
    readonly spec?: TaskSpec;
    readonly labels?: TaskLabels;
    readonly family?: TaskFamily;
    readonly difficulty?: TaskDifficulty;
    readonly needs?: readonly string[];
    readonly risk?: TaskRisk;
    readonly priority?: MissionPriority;
    readonly poolHint?: readonly string[];
    readonly pipeline?: TaskPipeline;
    readonly reviewOf?: TaskReviewOf;
    /**
     * 任务类型（task-214 契约增补①）：**原样带过**（词表由项目类型包定义，core 不校验）。
     * 缺省 = 不带这个键（老数据 / 老调用方逐字不变；读口按 resolveTaskKind 归一）。
     */
    readonly kind?: string;
}): CharacterTask;
export declare function applyTaskAction(current: CharacterTask, action: TaskAction): TaskTransition;
export declare function summarizeTaskOutput(text: string): string;
export declare function capTaskPlan(plan: string): string;
export declare function dropSettledTasks(tasks: readonly CharacterTask[], keep: number): CharacterTask[];
//# sourceMappingURL=task-machine.d.ts.map