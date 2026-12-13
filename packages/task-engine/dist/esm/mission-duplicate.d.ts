export declare const DEFAULT_MISSION_DUPLICATE_THRESHOLD = 4;
export declare const MAX_MISSION_DUPLICATE_CANDIDATES = 5;
export type MissionDuplicateSource = 'active_mission' | 'recent_terminal';
export interface MissionDuplicateMission {
    readonly id: string;
    readonly title: string;
    readonly phase: string;
    readonly requirementText?: string;
}
export interface MissionDuplicateDeliveredTask {
    readonly id: string;
    readonly title: string;
    readonly phase: string;
    readonly requirementText?: string;
}
export interface MissionDuplicateEvidence {
    readonly source: MissionDuplicateSource;
    readonly exact_title: boolean;
    readonly title_terms: readonly string[];
    readonly requirement_terms: readonly string[];
    readonly score: number;
}
export interface MissionDuplicateCandidate {
    readonly id: string;
    readonly title: string;
    readonly phase: string;
    readonly evidence: MissionDuplicateEvidence;
}
export interface FindMissionDuplicatesInput {
    readonly title: string;
    readonly requirementText?: string;
    readonly missions: readonly MissionDuplicateMission[];
    readonly recentDelivered?: readonly MissionDuplicateDeliveredTask[];
    readonly threshold?: number;
}
export declare function findMissionDuplicates(input: FindMissionDuplicatesInput): readonly MissionDuplicateCandidate[];
//# sourceMappingURL=mission-duplicate.d.ts.map