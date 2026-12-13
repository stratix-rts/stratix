import type { TaskDeliveryContract } from './types';
export type TaskDeliveryFailureCode = 'verification_failed' | 'write_scope_violation' | 'node_modules_real_directory' | 'delivery_evidence_incomplete';
export interface TaskDeliveryVerificationRecord {
    readonly command: string;
    readonly cwd: string;
    readonly exitCode: number;
    readonly timedOut: boolean;
    readonly durationMs: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly stdoutTruncated?: boolean;
    readonly stderrTruncated?: boolean;
}
export interface TaskDeliveryWriteScopeAudit {
    readonly status: 'passed' | 'failed';
    readonly allowedPaths: readonly string[];
    readonly forbiddenPaths: readonly string[];
    readonly violations: readonly string[];
}
export interface TaskDeliveryNodeModulesAudit {
    readonly status: 'real_directory';
    readonly path: string;
    readonly exemption: 'exempt_real' | null;
}
export interface TaskDeliveryAudit {
    readonly version: 1;
    readonly taskId: string;
    readonly status: 'passed' | 'failed';
    readonly failureCode: TaskDeliveryFailureCode | null;
    readonly baseCommit: string;
    readonly headCommit: string;
    readonly changes: readonly string[];
    readonly verificationCommands: readonly string[];
    readonly verification: readonly TaskDeliveryVerificationRecord[];
    readonly writeScope: TaskDeliveryWriteScopeAudit;
    readonly nodeModules?: TaskDeliveryNodeModulesAudit;
    readonly auditPath: string;
    readonly startedAt: string;
    readonly endedAt: string;
    readonly evidenceError?: string;
}
export interface TaskDeliveryReview {
    readonly status: 'passed' | 'failed';
    readonly failureCode: TaskDeliveryFailureCode | null;
    readonly auditPath: string;
    readonly audit: TaskDeliveryAudit;
}
export declare function normalizeRepoRelativePath(raw: string): string;
export declare function normalizeTaskDeliveryContract(contract: TaskDeliveryContract): TaskDeliveryContract;
export interface TaskAllowedPathsSupplement {
    readonly contract: TaskDeliveryContract;
    readonly addedPaths: readonly string[];
}
export declare function supplementTaskAllowedPaths(contract: TaskDeliveryContract, additionalPaths: readonly string[]): TaskAllowedPathsSupplement;
export declare function auditTaskWriteScope(changes: readonly string[], contract: Pick<TaskDeliveryContract, 'allowedPaths' | 'forbiddenPaths'>): TaskDeliveryWriteScopeAudit;
export declare function taskDeliveryFailureText(review: TaskDeliveryReview): string;
//# sourceMappingURL=delivery-gates.d.ts.map