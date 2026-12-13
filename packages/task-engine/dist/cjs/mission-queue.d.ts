import { type MissionDependencyStatus, type MissionGateDependencyOptions } from './mission-machine';
import { type MissionPriority, type MissionView, type ProjectInstanceId } from './types';
export interface MissionBlockage {
    readonly mission: MissionView;
    readonly dependencies: readonly MissionDependencyStatus[];
}
export interface MissionQueue {
    readonly instanceId: ProjectInstanceId;
    readonly inProgress: number;
    readonly limit: number;
    readonly ready: readonly MissionView[];
    readonly blocked: readonly MissionBlockage[];
}
export declare function missionPriorityOf(mission: MissionView): MissionPriority;
export declare function compareMissionReadiness(a: MissionView, b: MissionView): number;
export declare function buildMissionQueue(missions: readonly MissionView[], instanceId?: ProjectInstanceId | null, limit?: number, options?: MissionGateDependencyOptions): MissionQueue;
//# sourceMappingURL=mission-queue.d.ts.map