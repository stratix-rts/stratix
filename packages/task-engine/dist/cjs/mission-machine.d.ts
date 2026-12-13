import { type ConfirmDecision, type MissionBrief, type MissionPhase, type MissionPriority, type MissionTokenBudget, type MissionTokenEstimate, type MissionView, type ProjectInstanceId } from './types';
export type MissionErrorCode = 'illegal-transition';
export interface MissionTransition {
    readonly next: MissionView;
    readonly changed: boolean;
    readonly error?: MissionErrorCode;
}
export type MissionAction = {
    type: 'assign';
    unitIds: readonly string[];
} | {
    type: 'decide';
    decision: ConfirmDecision;
} | {
    type: 'retry-automatic';
    limit: number;
} | {
    type: 'retry-limit';
    limit: number;
} | {
    type: 'release-manual-review';
} | {
    type: 'start';
}
/**
 * `settle` —— running → awaiting_review（@since task_1797009318241_10）。
 * why 单独一个动作：任务完成回报**不等于**关单 —— 父会话还要复核（合并 / 发版验证）。
 * 真机证据（**旧口径下的观测**）：2026-12-07 观测到「角色任务 completed 的同一拍编组任务就 done」，
 * 复核与发版都发生在 done 之后 ⇒ 板上 done 不代表已落地 ⇒ 拆成 settle / complete 两拍。
 */
 | {
    type: 'settle';
}
/**
 * `reopen` —— awaiting_review → running（@since task_1797009318241_10）。
 * why：返修回路。同一条编组任务继续派返修任务时拉回 running，**不取消不重建**
 * （取消会留墓碑、重建会断掉检查点与子任务链）。
 */
 | {
    type: 'reopen';
} | {
    type: 'complete';
} | {
    type: 'cancel';
};
export declare function isTerminalPhase(phase: MissionPhase): boolean;
export declare function isDependencyStatusSatisfied(status: string): boolean;
export declare function canRemoveMission(mission: MissionView): boolean;
export declare function isActivePhase(phase: MissionPhase): boolean;
export declare function normalizeUnitIds(unitIds: readonly string[]): string[];
export declare const MISSION_BRIEF_FIELDS: readonly ["requirements", "acceptance", "deliverables", "constraints"];
/**
 * 任务失败 → 编组任务的**处置**（@since task_1797096446632_29）。
 *
 * - `abort` —— **既有口径**（逐字不变）：任务 failed ⇒ 编组任务 cancelled（中止语义）。
 *   判据 = 失败分类码不在 hold 名单里；worker 干砸了（含交付门不过、CLI 报错、超时…）都走这条。
 * - `hold` —— **可重派失败**：任务如实落 failed，但**不**把编组任务打成 cancelled ——
 *   编组任务留在原相位（可重派 / 等上层重试）。工作区建不出来不是 worker 干砸了；
 *   零改动交付则没有可复核的交付物，两者都不能推动编组收尾。连带 cancel 还会把同编组下**已完成待复核**的
 *   任务一并打死（真机事故 2026-12-12 22:5x：任务因 `git worktree add -b` 失败即落 failed，
 *   编组任务 mission_1797084794236_11 被连带打成 cancelled，而它下面的 R5 任务已完成待复核）。
 *
 * why 分类码由 result.ts 的前缀表给出（人话前缀 → 机器码）：本函数**只读分类码**，
 * 不自己认人话、不自己判前缀 —— 判据只有一份（`taskFailureCode`）。
 *
 * why 相位词表不变：`hold` 不是新相位 —— 编组任务**不动**（留在原相位），只是**不**触发
 * 那条 failed → cancelled 的转移。检查点 / 审计由上层写（写明「基础设施相位失败，不连带 cancel」）。
 */
export type MissionTaskFailureDisposition = 'abort' | 'hold';
/**
 * 编组任务对一次任务失败的处置（@since task_1797096446632_29）。
 *
 * @param failureCode 失败分类码（`taskFailureCode(...)` 的结果）；null / 未知码 ⇒ `abort`（既有口径）。
 */
export declare function missionDispositionForTaskFailure(failureCode: string | null): MissionTaskFailureDisposition;
export declare function normalizeBrief(brief: MissionBrief | undefined): MissionBrief | undefined;
export declare function normalizeDependsOn(dependsOn: readonly string[] | undefined, selfId: string): string[] | undefined;
export declare function createMission(input: {
    readonly id: string;
    readonly title: string;
    readonly unitIds: readonly string[];
    readonly createdAt: number;
    readonly brief?: MissionBrief;
    readonly dependsOn?: readonly string[];
    readonly priority?: MissionPriority;
    readonly instanceId?: ProjectInstanceId | null;
    readonly parentId?: string | null;
    readonly tokenEstimate?: MissionTokenEstimate;
    readonly tokenBudget?: MissionTokenBudget;
}): MissionView;
export declare function applyMissionAction(current: MissionView, action: MissionAction): MissionTransition;
export declare function appendMissionCheckpoint(current: MissionView, note: string, at: number): MissionTransition;
export declare function renameMission(current: MissionView, title: string): MissionTransition;
export declare function isMissionUnlocked(mission: MissionView, allMissions: readonly MissionView[], options?: MissionGateDependencyOptions): boolean;
/**
 * 门依赖（需求门）的判定信息 —— **可选参数**，缺省 = 现有行为一字不变。
 *
 * why 需要它：需求门（requirement-clarify 需求澄清 / requirement-match 需求对照）挂在**编组任务**上，
 *   门没过（门那条 cancelled / 没收尾）时下游**不许**自动解锁。但「哪些依赖是门」只有需求门账本
 *   （requirement-gates.jsonl）知道 —— 引擎不认识账本、也不该认识 ⇒ 由调用方把门依赖的 id 与种类
 *   喂进来，引擎只管按门判据判满足与否（**不给编组任务加第二份门状态字段**）。
 *
 * why 门判据只认 'done'：普通依赖「cancelled 算满足」（撤了就不挡路），门依赖不一样 ——
 *   门被取消 = 门没过（真机证据 2026-12-08：G0 需求门编组任务被 core 打成 cancelled 后，
 *   依赖它的实施子任务立刻可确认，G0 形同虚设）。所以门依赖 cancelled / awaiting_review /
 *   running / pending 一律不满足，只有显式关单的 'done' 才算门通过。
 */
export interface MissionGateDependencyOptions {
    /** 门依赖的编组任务 id 集合：这些依赖只有 phase='done' 才算满足。 */
    readonly gateDependencyIds?: ReadonlySet<string>;
    /** 门依赖的种类（requirement-clarify / requirement-match）—— 只作机器可读原因用。 */
    readonly gateKinds?: ReadonlyMap<string, string>;
}
/** 门依赖未满足时的机器可读原因（写在依赖明细的 reason 上）。 */
export declare const GATE_DEPENDENCY_NOT_PASSED = "gate-not-passed";
export interface MissionDependencyStatus {
    readonly id: string;
    readonly shortId: string;
    readonly title: string | null;
    readonly phase: MissionPhase | null;
    readonly satisfied: boolean;
    /**
     * 未满足的机器可读原因。
     * 门依赖没通过 = 'gate-not-passed'（见 GATE_DEPENDENCY_NOT_PASSED）；
     * 普通依赖**不出现**这个键（它的语义没变，不给它安一个新原因）。
     */
    readonly reason?: string;
    /** 门依赖的种类（门依赖才有这个键；普通依赖不出现）。 */
    readonly gateKind?: string;
}
export declare function scopeOf(instanceId?: ProjectInstanceId | null): ProjectInstanceId;
/**
 * 门依赖的满足判据：**只有 'done' 才算门通过**。
 *
 * why 门判据与普通依赖不同：普通依赖「cancelled 算满足」（前置撤了就不挡路），
 *   门依赖撤了 / 失败了 = **门没过**（真机证据 2026-12-08 10:41，master 5e8fe523：
 *   G0 需求门编组任务被 core 打成 cancelled 后，依赖它的实施子任务立刻可确认）。
 *   门那条编组任务没有 'failed' 相位（任务 failed ⇒ 编组任务 cancelled），
 *   所以「失败来源」与「直接取消来源」在判定层都到达 phase='cancelled' —— 判据只有一条。
 * why 找不到门任务也不算过：门那条被撤下 / 删了 ≠ 门过了，账本里的门还在，只是没人收尾。
 */
export declare function isGateDependencySatisfied(phase: MissionPhase | null): boolean;
export declare function resolveMissionDependencies(mission: MissionView, allMissions: readonly MissionView[], options?: MissionGateDependencyOptions): MissionDependencyStatus[];
export declare function findMissingDependencies(mission: MissionView, allMissions: readonly MissionView[], options?: MissionGateDependencyOptions): string[];
export declare function shortMissionId(id: string): string;
export declare function collectNewlyUnlocked(before: readonly MissionView[], after: readonly MissionView[], finishedId: string, options?: MissionGateDependencyOptions): MissionView[];
export declare function dropSettledMissions(missions: readonly MissionView[], keep: number): MissionView[];
//# sourceMappingURL=mission-machine.d.ts.map