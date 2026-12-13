import type { TaskDeliveryFailureCode, TaskDeliveryVerificationRecord } from './delivery-gates';
import type { TaskStatus } from './types';
export interface TaskResultWorkspace {
    readonly path: string;
    readonly branch: string;
    readonly baseCommit: string;
    readonly headCommit: string | null;
    readonly wipCommit: string | null;
}
export interface TaskResultFile {
    readonly path: string;
    readonly added: number | null;
    readonly removed: number | null;
}
export interface TaskResultChanges {
    readonly files: readonly TaskResultFile[];
    readonly untracked: readonly string[];
}
export interface TaskResultVerification {
    readonly command: string | null;
    readonly exitCode: number | null;
    readonly passed: number | null;
    readonly failed: number | null;
    readonly skipped: number | null;
    readonly logPath: string | null;
}
export interface TaskResultTiming {
    readonly queuedAt: number | null;
    readonly startedAt: number | null;
    readonly completedAt: number | null;
    readonly durationMs: number | null;
}
/** 只投影 Stratix 任务记录的时间；worker 输出不是输入，也不能覆盖这些字段。 */
export declare function taskResultTiming(record: {
    readonly createdAt?: number | null;
    readonly startedAt?: number | null;
    readonly endedAt?: number | null;
}, now?: number): TaskResultTiming;
export interface TaskResultArtifacts {
    readonly reportPath: string | null;
    readonly rescueDir: string | null;
    readonly diffPath: string | null;
    readonly sessionLogPath: string | null;
}
export interface TaskResultWriteScope {
    readonly status: 'passed' | 'failed';
    readonly allowedPaths: readonly string[];
    readonly forbiddenPaths: readonly string[];
    readonly violations: readonly string[];
    readonly auditPath: string;
}
export interface TaskResultG2 {
    readonly status: 'passed' | 'failed';
    readonly failureCode: TaskDeliveryFailureCode | null;
    readonly baseCommit: string;
    readonly headCommit: string;
    readonly changes: readonly string[];
    readonly verification: readonly TaskDeliveryVerificationRecord[];
    readonly auditPath: string;
}
export interface TaskResultSegment {
    readonly source: 'atlas_dispatch' | 'joint_debug';
    readonly requestId: string;
    readonly segmentId: string;
    readonly instanceId: string | null;
    readonly characterId: string | null;
    readonly taskId: string | null;
    readonly status: string;
    readonly summary: string;
    readonly dependsOnTaskId: string | null;
}
export interface TaskBlockedBy {
    readonly taskId: string;
    readonly status: TaskStatus;
    readonly summary: string;
}
export interface TaskResultEnvelope<TEvaluation = unknown> {
    readonly taskId: string;
    readonly characterId: string;
    readonly instanceId: string | null;
    readonly driver: string | null;
    readonly status: TaskStatus;
    readonly failureCode: string | null;
    /** 失败死因摘要；Node 结果投影恒带，手工信封夹具可缺省。 */
    readonly reason?: string | null;
    readonly changedFileCount?: number;
    readonly allowEmptyDelivery?: boolean;
    /** 可信任务时间；Node 结果投影恒带，手工信封夹具可缺省。 */
    readonly timing?: TaskResultTiming;
    readonly workspace: TaskResultWorkspace | null;
    readonly changes: TaskResultChanges;
    readonly verification: TaskResultVerification;
    readonly writeScope?: TaskResultWriteScope | null;
    readonly g2?: TaskResultG2 | null;
    readonly artifacts: TaskResultArtifacts;
    readonly dependsOn: readonly string[];
    readonly blockedBy: TaskBlockedBy | null;
    readonly segments: readonly TaskResultSegment[];
    readonly evaluation?: TEvaluation | null;
    /**
     * 目标标题（@since task_267）：服务端从库行的需求全文按 deriveGoalTitle 推导；读不到为 null。
     *
     * why 带上它：任务看板此前只能读 WorldState 里的任务元数据，而那是有界快照 ——
     *   超出范围的已完成任务在看板上标题退化成 taskId、时间显示「未记录」。
     */
    readonly goalTitle?: string | null;
    /** 起止时间（ms 时间戳，@since task_267）：来自库行；读不到如实为 null。 */
    readonly createdAt?: number | null;
    readonly startedAt?: number | null;
    readonly endedAt?: number | null;
    /**
     * 需求全文（@since task_267）：**只有单条读口带**，批量视图不带（列表体积不膨胀）。
     *
     * why 单独一口：需求全文可能很长，批量视图逐条带上会让列表体积无谓膨胀；
     *   真正要读全文的地方（卡片详情）走单条读口。
     */
    readonly goalPrompt?: string | null;
}
/**
 * 工作区创建失败（**基础设施相位**）的分类码（@since task_1797096446632_29）。
 *
 * why 单列一个常量：这条码被三处读 —— ① result.ts 的前缀表（人话 → 码）；
 *   ② mission-machine.ts 的编组处置判定（hold = 不连带 cancel）；
 *   ③ app 侧 task-service 的收尾分流。三处共用同一份定义，不各写一个字面量。
 */
export declare const WORKSPACE_UNAVAILABLE_FAILURE_CODE = "workspace_unavailable";
/** 挂单任务相对基线没有非空合并 diff 时的失败分类码。 */
export declare const ZERO_CHANGE_FAILURE_CODE = "zero_change";
export declare const ZERO_CHANGE_FAILURE_PREFIX = "\u96F6\u6539\u52A8\u4EA4\u4ED8";
/** worker 正常结束回合，但只有自动 WIP、没有 worker 提交与报告时的任务级失败分类码。 */
export declare const TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE = "turn_ended_without_delivery";
export declare const TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX = "\u56DE\u5408\u63D0\u524D\u7ED3\u675F";
/** 开机对账确认任务无法续接或交还队列时的任务级失败分类码。 */
export declare const RESTART_RECONCILED_FAILURE_CODE = "reconciled_after_restart";
export declare const RESTART_RECONCILED_FAILURE_PREFIX = "\u91CD\u542F\u5BF9\u8D26\u5224\u6B7B";
/**
 * 失败任务 → 失败分类码（**分类码**，不是任务相位；相位词表不变）。
 *
 * why 靠 output 的人话前缀判定：失败原因文本是各写入方的人话，前缀表把「人话」映射成
 *   机器可辨的码（下游分流用）。**前缀即判据** —— 写入方只要在 output 头部放对前缀，
 *   分类码就自动对；没放对 ⇒ 落成泛化的 task_failed。
 * why 顺序安全：匹配锚定在串首（startsWith），且表内任一前缀都不是另一个的前缀
 *   ⇒ 表内次序不影响判定结果；新前缀只与既有前缀**互不为前缀**即可安全加入。
 */
export declare function taskFailureCode(record: {
    readonly status: TaskStatus;
    readonly output: string;
}): string | null;
export declare function taskVerificationCounts(text: string): Pick<TaskResultVerification, 'passed' | 'failed' | 'skipped'>;
export declare const EMPTY_TASK_RESULT_CHANGES: TaskResultChanges;
//# sourceMappingURL=result.d.ts.map