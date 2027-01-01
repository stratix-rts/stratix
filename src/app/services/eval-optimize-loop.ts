/**
 * task_186 / task_187：评估-优化自循环（evaluator-optimizer）与活跃副驾确认。
 *
 * 独立编排器，不改变普通 TaskService「failed 即终态」的纪律。调用方提供同一任务已
 * 创建的 worktree/branch；所有返修都在该目录续作。本服务没有 merge/rebase/push/cleanup
 * 端口，验证通过后也必须由当前活跃 driver 确认，因而不能自行合并或丢现场。
 *
 * 停止条件 = 全部真实验证命令 exit 0 + 不同 reviewer 的 pass。实现者自述完成只是审计
 * 字段，绝不参与完成判定。reviewer 在测试失败时说 pass 会被强制降为 rework。
 *
 * 所有阶段共享一个 deadline、输出事件预算与可选成本单位预算；每轮不重算。halt 通过
 * AbortSignal 立即中止当前阶段并保留已落盘轮次、diff、测试输出和 worktree 路径。
 * 审计只写结构化摘要/差异/真实进程输出，不定义或保存原始思维链字段。
 */

import type { TaskResultChanges } from './task-result';
import { normalizeWorkerContext, type EvalOptimizeWorkerContext } from './worker-context';

export const DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS = 3;
export const DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS = 10 * 60_000;
export const MAX_EVAL_OPTIMIZE_ATTEMPTS = 20;
export const MAX_EVAL_SUMMARY_LENGTH = 12_000;
export const MAX_EVAL_REWORK_EVIDENCE_LENGTH = 64_000;
/**
 * task_251：回执 repair-only 的最大修复次数（初次之外最多再修 2 次，共 3 次输出）。
 *
 * why 是 2 而不是更多：修复只解决「格式/schema/身份校验没过」，
 * 多于两轮说明回执本身不可靠 —— 此时保留业务结果与错误证据转人工，而不是继续刷。
 */
export const MAX_EVAL_REPAIR_ROUNDS = 2;

export type EvalOptimizeStatus = 'running' | 'completed' | 'needs_driver' | 'needs_human' | 'halted';
export type EvalOptimizeHumanReason =
  | 'merge_confirmation'
  | 'max_attempts'
  | 'deadline_exceeded'
  | 'budget_exceeded'
  | 'implementation_failed'
  | 'verification_failed'
  | 'diff_failed'
  | 'review_failed'
  | 'reviewer_identity_mismatch'
  | 'execution_failed'
  /** task_250：进程重启打断了在途自循环，且没有可确认的活跃副驾接手。 */
  | 'restart_interrupted';

/**
 * task_250：重启中断的**在途阶段**词。
 *
 * why 不是新的 loop 状态：状态真相仍只有 running / completed / needs_driver / needs_human / halted；
 * 这里只描述「上一进程死在哪一段」，挂在 driverAction.interruption 上做可读原因。
 */
export type EvalOptimizeInterruptionPhase =
  | 'implementation'
  | 'verification'
  | 'diff'
  | 'review'
  | 'driver_confirmation';

/** task_250：重启中断的显式原因标记（唯一原因词 restart_interrupted）。 */
export interface EvalOptimizeInterruption {
  readonly reason: 'restart_interrupted';
  readonly phase: EvalOptimizeInterruptionPhase;
  readonly at: number;
  /** 人读的中断说明：最后已持久边界 + 现场位置 + 谁可以接手。 */
  readonly summary: string;
}

export interface EvalOptimizeUsage {
  /** 与 CLI transport 的 maxOutputEvents 同口径；本轮实际消耗，由执行适配器回报。 */
  readonly outputEvents: number;
  /**
   * 宿主成本单位 —— **有真实同口径值才给；缺省 = unknown**。
   *
   * why 缺省不再是 0：上游没报时写 0 等于谎报「跑了但零成本」，硬预算门因此失去意义
   *   （用户设 maxCostUnits 要的是真实同口径上限）。缺省 = unknown：loop 侧 charge 把它
   *   记成持久事实 `budget.costUnitsUnknown`；显式 `costUnits: 0`（自定义适配器自报成本为 0）
   *   仍是合法的已知零值，与 unknown 分开。
   */
  readonly costUnits?: number;
  /**
   * 真实 token 读数（CLI 自报，经 transport 的 `event.usage` 透传）—— **可缺失**。
   *
   * why 可选而不是固定 0：上游没给就是「没报」。写 0 等于谎报「跑了但零消耗」，
   *   与 P1-2「不支持时字段为 null/缺省，绝不写 0」同口径。
   * why 三个键同进同出：transport 的 usage 是**整组**读数（input/output/total），
   *   半个读数没有意义 ⇒ 要么整组在，要么整组不在。
   * why 不拿 outputEvents 顶替：outputEvents 是**事件数**，与 token 不是一个量纲。
   */
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  /**
   * 实跑模型（CLI 自报，经 transport 的 `event.model` 透传）—— **可缺失**。
   *
   * why 不拿「请求的模型」补：请求模型是意向，实跑模型是事实；两者不一致本身就是
   *   一次模型切换（见 src/core/usage/model-switch.ts）。上游没报就是没报。
   */
  readonly model?: string;
}

export interface EvalOptimizeBudget {
  readonly timeoutMs: number;
  readonly deadlineAt: number;
  readonly maxOutputEvents: number | null;
  readonly usedOutputEvents: number;
  readonly maxCostUnits: number | null;
  readonly usedCostUnits: number;
  /**
   * 「至少一个阶段把成本报成未知」的持久事实 —— 一旦置位保留到该 loop 终态：
   * 重启对账、checkpoint、返修都不清除本标志。旧持久记录没此键按已知（false）处理；
   * 已知且从未未知时该键**不存在**（保持旧回执键集，不迁移旧数据，`usedCostUnits` 类型不变）。
   * 有 `maxCostUnits` 时本标志是不可证明的预算阻断（走既有 BudgetError → budget_exceeded）；
   * 无 max 时只记录不阻断。不能用追加数字（additionalCostUnits）把未知洗白成已知。
   */
  readonly costUnitsUnknown?: boolean;
}

export interface EvalOptimizeWorkspace {
  readonly cwd: string;
  readonly branch: string;
  readonly baseCommit: string;
}

export interface EvalOptimizeVerificationRecord {
  readonly command: string;
  readonly status: 'passed' | 'failed';
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface EvalOptimizeDiff {
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly patch: string;
  readonly truncated: boolean;
  readonly changes: TaskResultChanges;
}

export interface EvalOptimizeImplementation {
  /** 有界结构化交付摘要，不是执行全文或思维链。 */
  readonly summary: string;
  readonly usage: EvalOptimizeUsage;
  /** 只用于证明「自称完成不算通过」，不参与通过裁决。 */
  readonly claimedCompleted: boolean;
  /**
   * task_209：实现者本轮外部 CLI 会话 id（transport 的 session / done.sessionId 原样回传）。
   * 只作为同一 loop/task 下一轮返修的续会话凭据；跨任务不复用，reviewer 不使用。
   * 老 version=1 审计没有该字段，读作 null。
   */
  readonly sessionId?: string | null;
}

export interface EvalOptimizeReviewDifference {
  readonly path: string | null;
  readonly expected: string;
  readonly actual: string;
}

export interface EvalOptimizeReview {
  /** 执行适配器必须返回实际承接者；与配置不符即转人工，绝不接受实现者自批。 */
  readonly reviewerId: string;
  readonly decision: 'pass' | 'rework';
  readonly summary: string;
  readonly differences: readonly EvalOptimizeReviewDifference[];
  readonly usage: EvalOptimizeUsage;
  /**
   * task_251：复核这一轮真实拿到的外部会话 id（transport 的 session / done.sessionId）。
   * 只作为审计与「修复轮续同一 session」的凭据；跨 attempt 不复用（每轮独立复核）。
   * 老 version=1 审计没有该字段，读作 null。
   */
  readonly sessionId?: string | null;
}

export interface EvalOptimizeReviewRecord extends EvalOptimizeReview {
  /** 测试失败时即使 decision=pass，这里也必须是 rework。 */
  readonly effectiveDecision: 'pass' | 'rework';
}

export interface EvalOptimizeAttempt {
  readonly attempt: number;
  readonly status: 'running' | 'passed' | 'rework' | 'failed' | 'halted';
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly implementation: EvalOptimizeImplementation | null;
  readonly verification: readonly EvalOptimizeVerificationRecord[];
  readonly diff: EvalOptimizeDiff | null;
  readonly review: EvalOptimizeReviewRecord | null;
  readonly failureReason: string | null;
  /** 下一轮实际收到的结构化差异载荷；首轮为 null。 */
  readonly reworkPrompt: string | null;
}

export type EvalOptimizeConfirmationReason =
  | 'merge_confirmation'
  | 'max_attempts'
  | 'budget_exceeded'
  /** task_250：重启中断后交给当前活跃副驾的确认点（不是新的 loop 状态）。 */
  | 'restart_interrupted';
export type EvalOptimizeDriverDecisionKind = 'continue' | 'rework' | 'abort' | 'approve_merge';

/** 副驾只交付有界结构化决策；增量用于继续/返修时抬高对应护栏。 */
export interface EvalOptimizeDriverDecision {
  readonly driverId: string;
  readonly decision: EvalOptimizeDriverDecisionKind;
  readonly summary: string;
  readonly additionalAttempts?: number;
  readonly additionalOutputEvents?: number;
  readonly additionalCostUnits?: number;
  /**
   * 审查改造①：副驾声明「我批的是哪个 commit」。
   *
   * 可选 —— 缺省不声明时，绑定对象仍由服务端按被复核 attempt 的 diff.headCommit 判定；
   * 声明了就必须与被复核 commit 一致，否则这次 approve_merge 按 approval_stale 拒绝。
   */
  readonly headCommit?: string | null;
}

export interface EvalOptimizeDriverAction {
  readonly driverId: string;
  readonly reason: EvalOptimizeConfirmationReason;
  readonly summary: string;
  readonly requestedAt: number;
  /** 自动副驾调用在途时不接受同一请求的并发 HTTP 决策，避免双跑。 */
  readonly automatic: boolean;
  /** task_250：这个确认点是不是「重启中断后交回来的」；有则带在途阶段与可读原因。 */
  readonly interruption?: EvalOptimizeInterruption | null;
  /**
   * 审查改造①：这次确认请求绑定的被复核 commit（该轮 attempt 的 diff.headCommit）。
   * 老状态没有该字段，读作 null。
   */
  readonly headCommit?: string | null;
}

export interface EvalOptimizeConfirmation extends EvalOptimizeDriverDecision {
  readonly reason: EvalOptimizeConfirmationReason;
  readonly decidedAt: number;
  /**
   * 审查改造①：这条确认记录绑定的被复核 commit（该轮 attempt 的 diff.headCommit）。
   * 老 version=1 审计没有该字段，读作 null；null 不等于「已绑定」。
   */
  readonly headCommit?: string | null;
}

export interface EvalOptimizeAuditEvent {
  readonly at: number;
  readonly type:
    | 'loop_started'
    | 'attempt_started'
    | 'implementation_completed'
    | 'verification_completed'
    | 'review_completed'
    | 'rework_requested'
    | 'driver_confirmation_requested'
    | 'driver_decided'
    | 'loop_completed'
    | 'human_required'
    | 'halted'
    /** task_250：启动对账把在途自循环落到「重启中断待确认」时留的一条有界审计。 */
    | 'restart_interrupted'
    /** task_251：回执 repair-only —— 一次修复即将发生（有界错误证据）。 */
    | 'review_repair_attempted'
    | 'review_repair_exhausted'
    | 'driver_repair_attempted'
    | 'driver_repair_exhausted';
  readonly attempt: number | null;
  readonly summary: string;
}

export interface EvalOptimizeHumanAction {
  readonly kind: 'merge' | 'intervention';
  readonly reason: EvalOptimizeHumanReason;
  readonly summary: string;
}

export interface EvalOptimizeLoopState {
  readonly version: 1;
  readonly loopId: string;
  readonly taskId: string;
  /** 老 version=1 审计可能没有项目 id；没有它就无法定位活跃 driver。 */
  readonly instanceId?: string | null;
  /**
   * task_209：归一后有界的分层 worker 上下文（白名单字段、逐层截断）。
   * 老 version=1 状态没有该字段，读作 null；持久化只存同样的有界结构，不存原始思维链。
   */
  readonly workerContext?: EvalOptimizeWorkerContext | null;
  readonly prompt: string;
  readonly implementerId: string;
  readonly reviewerId: string;
  readonly workspace: EvalOptimizeWorkspace;
  readonly verificationCommands: readonly string[];
  readonly status: EvalOptimizeStatus;
  readonly currentAttempt: number;
  readonly maxAttempts: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly endedAt: number | null;
  readonly budget: EvalOptimizeBudget;
  readonly attempts: readonly EvalOptimizeAttempt[];
  readonly humanAction: EvalOptimizeHumanAction | null;
  readonly driverAction?: EvalOptimizeDriverAction | null;
  readonly confirmations?: readonly EvalOptimizeConfirmation[];
  readonly audit: readonly EvalOptimizeAuditEvent[];
}

/** task_250：在途阶段的人读名（只用于可读原因，不进状态机判定）。 */
const INTERRUPTION_PHASE_LABEL: Record<EvalOptimizeInterruptionPhase, string> = {
  implementation: '实施',
  verification: '真实验证',
  diff: 'diff 采集',
  review: '独立复核',
  driver_confirmation: '副驾确认',
};

/** task_250：对账一条自循环后的结果（状态 + 在途阶段 + 可读原因）。 */
interface EvalOptimizeReconcileOutcome {
  readonly state: EvalOptimizeLoopState;
  readonly phase: EvalOptimizeInterruptionPhase;
  readonly summary: string;
}

export interface EvalOptimizeStartInput {
  readonly taskId: string;
  readonly instanceId?: string;
  readonly prompt: string;
  readonly implementerId: string;
  readonly reviewerId: string;
  readonly workspace: EvalOptimizeWorkspace;
  readonly verificationCommands: readonly string[];
  /** 总实施轮次（含首轮），默认 3，不是「首轮之后再返修 3 次」。 */
  readonly maxAttempts?: number;
  /** 整个循环的硬超时，覆盖实施、验证、复核所有阶段。 */
  readonly timeoutMs?: number;
  /** 跨所有实施/复核轮次共享；缺省不限。 */
  readonly maxOutputEvents?: number;
  readonly maxCostUnits?: number;
  /**
   * task_209：可选有界分层 worker 上下文（项目目标/父任务/已完成兄弟摘要 + 真实任务 id）。
   * 直接调用 loop 服务的调用方提供结构化摘要与真实 id，服务不核实/编造父兄完成状态；
   * 生产 HTTP 路由在 start 之前已经 worker-context-resolver 服务端水合（只信 id，不信调用方摘要）。
   * 坏形状在 start 时直接拒绝；归一是唯一的有界化关口（水合产物不做预归一，避免省略计数丢失）。
   */
  readonly workerContext?: unknown;
}

export interface EvalOptimizePhaseOptions {
  readonly signal: AbortSignal;
  readonly remainingMs: number;
  readonly remainingOutputEvents: number | null;
  readonly remainingCostUnits: number | null;
}

export interface EvalOptimizeImplementInput extends EvalOptimizePhaseOptions {
  readonly loopId: string;
  readonly taskId: string;
  readonly attempt: number;
  readonly implementerId: string;
  readonly prompt: string;
  /**
   * task_209：同一 loop/task 上一轮实现者的会话 id；首轮为 null。
   * 由 loop 按轮次显式传递，不按 characterId 共享，不同 task/loop 一律 null。
   */
  readonly sessionId: string | null;
  /** task_209：有界分层 worker 上下文（项目目标/父任务/已完成兄弟摘要）；reviewer 不注入。 */
  readonly workerContext: EvalOptimizeWorkerContext | null;
  readonly workspace: EvalOptimizeWorkspace;
  readonly previousReview: EvalOptimizeReviewRecord | null;
}

export interface EvalOptimizeReviewInput extends EvalOptimizePhaseOptions {
  readonly loopId: string;
  readonly taskId: string;
  readonly attempt: number;
  readonly implementerId: string;
  readonly reviewerId: string;
  readonly originalPrompt: string;
  readonly implementation: EvalOptimizeImplementation;
  readonly verification: readonly EvalOptimizeVerificationRecord[];
  readonly verificationPassed: boolean;
  readonly diff: EvalOptimizeDiff;
  readonly workspace: EvalOptimizeWorkspace;
  readonly previousAttempts: readonly EvalOptimizeAttempt[];
  /**
   * task_251：修复轮载荷。null/缺省 = 首次复核。
   *
   * 有它就意味着「上一轮已经拿到文本、但纯 JSON / schema / 身份校验没过」——
   * 这一轮**只**修回执格式：不重新审业务、不注入实现者上下文、不新增实施。
   */
  readonly repair?: EvalOptimizeReviewRepair | null;
}

/**
 * task_251：一次「只修格式」的修复载荷。
 *
 * 硬边界：只含格式/schema/身份校验错误 + 有界的原输出；
 * **不含**实现者 workerContext、原实施指令、思维链，也不发起新一轮业务 diff 复核。
 */
export interface EvalOptimizeRepairPayload {
  /** 修复轮序号（1..MAX_EVAL_REPAIR_ROUNDS）。 */
  readonly number: number;
  /** 格式/schema/身份校验错误（人读、有界）。 */
  readonly error: string;
  /** 上一轮的原输出（有界截断）。 */
  readonly output: string;
}

/** task_251：复核修复载荷 —— 多带一个真实会话 id，用来续**同一个** reviewer session。 */
export interface EvalOptimizeReviewRepair extends EvalOptimizeRepairPayload {
  /** 初次那一轮真实拿到的会话 id；用它续同一 session（没有则 null = 只能新开一轮会话）。 */
  readonly sessionId: string | null;
}

/**
 * task_251：结构化坏输出的证据。
 *
 * 只有「**已经收到文本**、但纯 JSON / schema / 身份校验没过」才允许走 repair-only；
 * 传输 spawn 失败、非零退出、abort、预算耗尽一律**不是**格式修复机会。
 */
export interface EvalOptimizeRepairableOutput {
  readonly kind: 'review' | 'driver_decision';
  /** 格式/schema/身份校验错误。 */
  readonly error: string;
  /** 有界的原输出。 */
  readonly output: string;
  /** 该次调用真实拿到的会话 id（reviewer 续同一 session 用）。 */
  readonly sessionId: string | null;
  /**
   * 该次调用真实回报的用量（既有口径：outputEvents 事件数，**不是 token**）。
   * 没有真实 usage 字段的通道必须留缺省 —— 绝不编造 token/费用，也不把 outputEvents 当 token。
   */
  readonly usage?: EvalOptimizeUsage;
}

/**
 * task_251：可修复的结构化坏输出。
 *
 * why 单独一类：它既不是传输失败，也不是业务失败 —— 只是一份**格式不合规**的回执。
 * 只有它才允许「有限次数、只修格式」的修复轮；其它错误照旧走既有失败路径。
 */
export class EvalOptimizeRepairableOutputError extends Error {
  /** 结构化标记：跨模块传递时用它识别（instanceof 只在同一模块图内可靠）。 */
  readonly repairable = true;
  constructor(message: string, readonly detail: EvalOptimizeRepairableOutput) {
    super(message);
    this.name = 'EvalOptimizeRepairableOutputError';
  }
}

export interface EvalOptimizeImplementer {
  run(input: EvalOptimizeImplementInput): Promise<EvalOptimizeImplementation>;
}

export interface EvalOptimizeReviewer {
  review(input: EvalOptimizeReviewInput): Promise<EvalOptimizeReview>;
}

export interface EvalOptimizeVerifyInput extends EvalOptimizePhaseOptions {
  readonly cwd: string;
  readonly commands: readonly string[];
}

export interface EvalOptimizeVerifier {
  run(input: EvalOptimizeVerifyInput): Promise<readonly EvalOptimizeVerificationRecord[]>;
}

export interface EvalOptimizeDiffInput extends EvalOptimizePhaseOptions {
  readonly cwd: string;
  readonly baseCommit: string;
}

export interface EvalOptimizeDiffReader {
  capture(input: EvalOptimizeDiffInput): Promise<EvalOptimizeDiff>;
}

export interface EvalOptimizeDriverConfirmInput {
  readonly signal: AbortSignal;
  readonly loopId: string;
  readonly taskId: string;
  readonly instanceId: string;
  readonly driverId: string;
  readonly reason: EvalOptimizeConfirmationReason;
  readonly summary: string;
  readonly state: EvalOptimizeLoopState;
  /**
   * task_251：修复轮载荷。null/缺省 = 首次确认。
   *
   * 有它就意味着「同一活跃 driver、同一常驻 session、同一确认点」的上一轮回执格式不合规；
   * 这一轮**只**修回执格式，不重新发起业务决策，也不换 driver、不换确认点。
   */
  readonly repair?: EvalOptimizeRepairPayload | null;
  /**
   * task_251：共享硬超时下这一轮还剩多少毫秒。
   *
   * 修复轮必须拿**扣减后**的剩余时间，绝不重置共享 deadline；
   * 通道侧据此中止超时调用（到点即停，不把 deadline 拖长）。
   */
  readonly remainingMs?: number | null;
}

export interface EvalOptimizeDriverConfirmer {
  /** null = 该 driver 走外部确认；状态保持 needs_driver，绝不冒充它自动决策。 */
  confirm(input: EvalOptimizeDriverConfirmInput): Promise<EvalOptimizeDriverDecision | null>;
}

export interface EvalOptimizeLoopStore {
  save(state: EvalOptimizeLoopState): void;
  get(loopId: string): EvalOptimizeLoopState | null;
  list(): readonly EvalOptimizeLoopState[];
}

export interface EvalOptimizeLoopReader {
  get(loopId: string): EvalOptimizeLoopState | null;
  getForTask(taskId: string): EvalOptimizeLoopState | null;
  list(): readonly EvalOptimizeLoopState[];
}

/** task_250：一次启动对账的结果条目（一条自循环一条，便于 boot 落日志与复核）。 */
export interface EvalOptimizeReconcileEntry {
  readonly loopId: string;
  readonly taskId: string;
  /** 对账前的持久状态（running 或 needs_driver）。 */
  readonly from: EvalOptimizeStatus;
  /** 对账后的状态；出错时为 null。 */
  readonly to: EvalOptimizeStatus | null;
  /** 上一进程死在哪一段；出错时为 null。 */
  readonly phase: EvalOptimizeInterruptionPhase | null;
  readonly reason: 'restart_interrupted';
  /** 人读原因（最后已持久边界 + 现场位置 + 接手人）。 */
  readonly summary: string;
  /** 该条自循环对账失败时的原因（不影响其它自循环）。 */
  readonly error?: string;
}

export interface EvalOptimizeLoopService extends EvalOptimizeLoopReader {
  subscribe(handler: (state: EvalOptimizeLoopState) => void): () => void;
  start(input: EvalOptimizeStartInput): Promise<EvalOptimizeLoopState>;
  decide(loopId: string, decision: EvalOptimizeDriverDecision): Promise<EvalOptimizeLoopState>;
  decideForTask(taskId: string, decision: EvalOptimizeDriverDecision): Promise<EvalOptimizeLoopState | null>;
  halt(loopId: string): EvalOptimizeLoopState | null;
  haltForTask(taskId: string): EvalOptimizeLoopState | null;
  /**
   * task_250：启动对账 —— 把「持久 running / 自动确认在途」的自循环落到明确的中断待确认态。
   *
   * 口径（首版只诚实对账，绝不自动重放业务）：
   *   - 只读持久状态 + 写一条审计，**不调用** implementer / reviewer / verifier / diffReader /
   *     driverConfirmer，也不启动任何业务 run；
   *   - 幂等：连续两次调用第二次不再改状态、不重复审计、不重复副作用；
   *   - 中断项只交给**当前活跃 driver**；没有活跃 driver 时落既有 needs_human 语义。
   */
  reconcileInterrupted(at?: number): readonly EvalOptimizeReconcileEntry[];
}

export interface EvalOptimizeLoopServiceOptions {
  readonly implementer: EvalOptimizeImplementer;
  readonly reviewer: EvalOptimizeReviewer;
  readonly verifier: EvalOptimizeVerifier;
  readonly diffReader: EvalOptimizeDiffReader;
  readonly getActiveDriver?: (instanceId: string) => string | null;
  readonly driverConfirmer?: EvalOptimizeDriverConfirmer;
  readonly store?: EvalOptimizeLoopStore;
  readonly now?: () => number;
  readonly createId?: (createdAt: number, sequence: number) => string;
}

/** 结果信封里的有界投影；完整原始验证输出仍在每轮 verification/Node 审计文件。 */
export interface TaskResultEvaluation {
  readonly loopId: string;
  readonly status: EvalOptimizeStatus;
  readonly currentAttempt: number;
  readonly maxAttempts: number;
  readonly implementerId: string;
  readonly reviewerId: string;
  readonly budget: EvalOptimizeBudget;
  readonly attempts: readonly EvalOptimizeAttempt[];
  readonly humanAction: EvalOptimizeHumanAction | null;
  readonly instanceId: string | null;
  readonly driverAction: EvalOptimizeDriverAction | null;
  readonly confirmations: readonly EvalOptimizeConfirmation[];
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function bounded(value: string, max = MAX_EVAL_SUMMARY_LENGTH): string {
  return value.length <= max ? value : `${value.slice(0, max)}\n[摘要过长已截断]`;
}

function nonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label}不能为空`);
  return trimmed;
}

function positiveInteger(value: number, label: string, max = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) {
    throw new Error(`${label}必须是 1..${max} 的安全整数`);
  }
  return value;
}

function optionalBudget(value: number | undefined, label: string): number | null {
  return value === undefined ? null : positiveInteger(value, label);
}

function usageOf(
  usage: EvalOptimizeUsage,
): { readonly outputEvents: number; readonly costUnits: number | null } {
  if (!Number.isSafeInteger(usage.outputEvents) || usage.outputEvents < 0) {
    throw new Error('执行器回报了非法 outputEvents 用量');
  }
  // undefined/null = 没报 ⇒ unknown（null）。显式 0 是**已知零值**，不得被 ?? 吞成
  // unknown（把已知洗成未知与把未知洗成 0 都是谎报）；非法值照旧抛错。
  const costUnits: unknown = usage.costUnits;
  if (costUnits === undefined || costUnits === null) {
    return { outputEvents: usage.outputEvents, costUnits: null };
  }
  if (typeof costUnits !== 'number' || !Number.isFinite(costUnits) || costUnits < 0) {
    throw new Error('执行器回报了非法 costUnits 用量');
  }
  return { outputEvents: usage.outputEvents, costUnits };
}

/**
 * 两处 budget_exceeded 文案共用的 costUnits 读法：unknown 时显示
 * `costUnits=unknown(known=<usedCostUnits>)`（已知值同读，禁止只显示 0）；
 * 已知时保持现有数字文案。公开 budget 里的 `costUnitsUnknown:true` 与 usedCostUnits 同读。
 */
function costUnitsBudgetText(budget: EvalOptimizeBudget): string {
  return budget.costUnitsUnknown === true
    ? `costUnits=unknown(known=${budget.usedCostUnits})`
    : `costUnits=${budget.usedCostUnits}/${budget.maxCostUnits ?? '∞'}`;
}

function validAttempt(attempt: EvalOptimizeAttempt): EvalOptimizeAttempt {
  return {
    ...attempt,
    implementation: attempt.implementation
      ? {
          ...attempt.implementation,
          summary: bounded(attempt.implementation.summary),
          // 会话凭据只存非空字符串；其余（含缺省）一律 null，绝不携带执行文本或思维链。
          sessionId: typeof attempt.implementation.sessionId === 'string' && attempt.implementation.sessionId.trim()
            ? attempt.implementation.sessionId.trim()
            : null,
        }
      : null,
    review: attempt.review
      ? {
          ...attempt.review,
          summary: bounded(attempt.review.summary),
          // 会话凭据只存非空字符串；其余（含缺省）一律 null，绝不携带执行文本或思维链。
          sessionId: typeof attempt.review.sessionId === 'string' && attempt.review.sessionId.trim()
            ? attempt.review.sessionId.trim()
            : null,
          differences: attempt.review.differences.map((difference) => ({
            path: difference.path,
            expected: bounded(difference.expected),
            actual: bounded(difference.actual),
          })),
        }
      : null,
  };
}

export function createMemoryEvalOptimizeLoopStore(
  initial: readonly EvalOptimizeLoopState[] = [],
): EvalOptimizeLoopStore {
  const states = new Map(initial.map((state) => [state.loopId, clone(state)]));
  return {
    save(state): void { states.set(state.loopId, clone(state)); },
    get(loopId): EvalOptimizeLoopState | null {
      const state = states.get(loopId);
      return state ? clone(state) : null;
    },
    list(): readonly EvalOptimizeLoopState[] {
      return [...states.values()]
        .sort((a, b) => b.createdAt - a.createdAt || a.loopId.localeCompare(b.loopId))
        .map(clone);
    },
  };
}

export function evalOptimizeVerificationPassed(
  records: readonly EvalOptimizeVerificationRecord[],
  commands: readonly string[],
): boolean {
  return records.length === commands.length && records.every((record, index) =>
    record.command === commands[index]
    && record.status === 'passed'
    && record.exitCode === 0
    && !record.timedOut
  );
}

function verificationFailure(
  records: readonly EvalOptimizeVerificationRecord[],
  commands: readonly string[],
): string {
  const failed = records.find((record) => record.status !== 'passed' || record.exitCode !== 0 || record.timedOut);
  if (failed) {
    return `真实验证失败：${failed.command}（exit=${failed.exitCode}${failed.timedOut ? '，已超时' : ''}）`;
  }
  if (records.length !== commands.length || records.some((record, index) => record.command !== commands[index])) {
    return '真实验证结果不完整或命令顺序不一致，拒绝判 pass';
  }
  return '真实验证未通过';
}

function renderVerificationEvidence(records: readonly EvalOptimizeVerificationRecord[]): string {
  return records.map((record) => [
    `command: ${record.command}`,
    `exitCode: ${record.exitCode}; timedOut: ${record.timedOut}`,
    '--- STDOUT BEGIN ---', record.stdout, '--- STDOUT END ---',
    '--- STDERR BEGIN ---', record.stderr, '--- STDERR END ---',
  ].join('\n')).join('\n\n');
}

/** 返修只携带结构化差异、真实验证和当前 diff；不携带 reviewer 的原始推理文本。 */
export function buildEvalOptimizeReworkPrompt(
  originalPrompt: string,
  attempt: EvalOptimizeAttempt,
): string {
  if (!attempt.review) throw new Error('没有独立复核结论，不能构造返修载荷');
  const differences = attempt.review.differences.map((difference) => ({
    path: difference.path,
    expected: difference.expected,
    actual: difference.actual,
  }));
  const payload = [
    '[STRATIX_EVAL_REWORK]',
    '在原来的 worktree 和分支上续作；不要切分支、不要合并。只根据下列结构化差异与真实验证修复。',
    `originalTask: ${originalPrompt.trim()}`,
    `failedAttempt: ${attempt.attempt}`,
    `reviewer: ${attempt.review.reviewerId}`,
    `reviewSummary: ${attempt.review.summary}`,
    `failureReason: ${attempt.failureReason ?? '复核要求返修'}`,
    `differences:\n${JSON.stringify(differences, null, 2)}`,
    `verification:\n${renderVerificationEvidence(attempt.verification)}`,
    `diff:\n${attempt.diff?.patch ?? '(diff 未记录)'}`,
    '[/STRATIX_EVAL_REWORK]',
  ].join('\n\n');
  return bounded(payload, MAX_EVAL_REWORK_EVIDENCE_LENGTH);
}

/**
 * task_250：重启后「从最后已持久边界继续」的载荷。
 *
 * why 需要它：重启后下一轮 attempt 的 prompt 来自上一轮的 reworkPrompt；不写这段，
 * 续办就会拿着原任务 prompt 从头再来 —— 那是**盲重放**，可能重复副作用。
 * 这里只带**已持久**的事实（原任务、实施摘要、会话凭据、真实验证输出、diff），
 * 不带任何未持久化的中间推理。
 */
export function buildEvalOptimizeRestartResumePayload(
  state: EvalOptimizeLoopState,
  attempt: EvalOptimizeAttempt | null,
  phase: EvalOptimizeInterruptionPhase,
  provable: boolean,
): string {
  const payload = [
    '[STRATIX_EVAL_RESTART_RESUME]',
    '上一进程在这个自循环里被重启中断；本轮从**最后已持久边界**继续，不要重做已有持久证据的工作。',
    `originalTask: ${state.prompt.trim()}`,
    `loop: ${state.loopId}`,
    `interruptedPhase: ${phase}`,
    `boundaryProvable: ${provable ? 'yes' : 'no'}`,
    provable
      ? 'lastPersistedBoundary: 下面的实施摘要 / 真实验证输出 / diff 就是最后已持久边界；先核对现场 diff 与这些证据再继续。'
      : 'lastPersistedBoundary: 实施在途且没有已持久化的实施结果，边界不可证明；禁止盲目重放，先核对现场 diff 或按副驾指令返修。',
    `workspace: ${state.workspace.cwd} (branch=${state.workspace.branch}, base=${state.workspace.baseCommit})`,
    `attempt: ${attempt ? attempt.attempt : 'none'}`,
    `implementationSummary: ${attempt?.implementation ? bounded(attempt.implementation.summary) : '(未持久化实施结果)'}`,
    `implementationSession: ${attempt?.implementation?.sessionId ?? '(无会话凭据)'}`,
    `verification:\n${renderVerificationEvidence(attempt?.verification ?? [])}`,
    `diff:\n${bounded(attempt?.diff?.patch ?? '(diff 未记录)', 32_000)}`,
    `review: ${attempt?.review ? `${attempt.review.reviewerId}: ${attempt.review.effectiveDecision}` : '(复核未完成)'}`,
    '[/STRATIX_EVAL_RESTART_RESUME]',
  ].join('\n\n');
  return bounded(payload, MAX_EVAL_REWORK_EVIDENCE_LENGTH);
}

export function projectTaskResultEvaluation(state: EvalOptimizeLoopState): TaskResultEvaluation {
  return clone({
    loopId: state.loopId,
    status: state.status,
    currentAttempt: state.currentAttempt,
    maxAttempts: state.maxAttempts,
    implementerId: state.implementerId,
    reviewerId: state.reviewerId,
    budget: state.budget,
    attempts: state.attempts,
    humanAction: state.humanAction,
    instanceId: state.instanceId ?? null,
    driverAction: state.driverAction ?? null,
    confirmations: state.confirmations ?? [],
  });
}

class HaltError extends Error {}
class DeadlineError extends Error {}
class BudgetError extends Error {}

/**
 * 审查改造①：审批绑定 commit 的结构化拒绝码（不靠截断字符串传递）。
 *
 * - approval_stale：决策时刻的现场 HEAD（或副驾声明的 commit）已不是被复核 commit ⇒ 旧复核失效。
 * - approval_head_unavailable：读不到当前 HEAD ⇒ 无法证明批准仍绑定被复核 commit，从严拒绝。
 * - approval_review_commit_missing：没有带 diff 的 attempt ⇒ 绑定对象不可确定，从严拒绝。
 */
export type EvalOptimizeApprovalRejectCode =
  | 'approval_stale'
  | 'approval_head_unavailable'
  | 'approval_review_commit_missing';

export interface EvalOptimizeApprovalRejection {
  readonly code: EvalOptimizeApprovalRejectCode;
  /** 被复核（绑定）的 commit；取不到时为 null。 */
  readonly expectedCommit: string | null;
  /** 决策时刻的实际 HEAD（或副驾声明的 commit）；取不到时为 null。 */
  readonly actualCommit: string | null;
}

const APPROVAL_REJECT_CODES: readonly string[] = [
  'approval_stale',
  'approval_head_unavailable',
  'approval_review_commit_missing',
];

/** 副驾决策被拒；带审批绑定拒绝时同时带结构化字段（code / expectedCommit / actualCommit）。 */
class DriverDecisionError extends Error {
  readonly code: EvalOptimizeApprovalRejectCode | null;
  readonly expectedCommit: string | null;
  readonly actualCommit: string | null;
  constructor(message: string, approval: EvalOptimizeApprovalRejection | null = null) {
    super(message);
    this.code = approval?.code ?? null;
    this.expectedCommit = approval?.expectedCommit ?? null;
    this.actualCommit = approval?.actualCommit ?? null;
  }
}

/** 跨模块/跨进程识别结构化审批拒绝（不依赖 instanceof）。 */
export function evalOptimizeApprovalRejectionOf(error: unknown): EvalOptimizeApprovalRejection | null {
  const candidate = error as {
    readonly code?: unknown;
    readonly expectedCommit?: unknown;
    readonly actualCommit?: unknown;
  } | null;
  const code = candidate?.code;
  if (typeof code !== 'string' || !APPROVAL_REJECT_CODES.includes(code)) return null;
  return {
    code: code as EvalOptimizeApprovalRejectCode,
    expectedCommit: typeof candidate?.expectedCommit === 'string' ? candidate.expectedCommit : null,
    actualCommit: typeof candidate?.actualCommit === 'string' ? candidate.actualCommit : null,
  };
}
class PhaseError extends Error {
  constructor(readonly reason: EvalOptimizeHumanReason, message: string) {
    super(message);
  }
}

/** task_251：修复轮用尽 —— 保留业务结果与错误证据，转既有 needs_human 语义。 */
class RepairExhaustedError extends Error {
  constructor(readonly reason: EvalOptimizeHumanReason, message: string) {
    super(message);
  }
}

/**
 * task_251：识别「可修复的结构化坏输出」。
 *
 * why 不用纯 instanceof：适配器与本服务虽在同一模块图，但跨包/跨进程边界时
 * instanceof 会失效 —— 用结构化标记（repairable === true + detail）兜底。
 */
function repairableOf(error: unknown): EvalOptimizeRepairableOutput | null {
  if (error instanceof EvalOptimizeRepairableOutputError) return error.detail;
  const candidate = error as { readonly repairable?: unknown; readonly detail?: unknown } | null;
  if (!candidate || candidate.repairable !== true) return null;
  const detail = candidate.detail as EvalOptimizeRepairableOutput | undefined;
  if (!detail || typeof detail !== 'object') return null;
  if (detail.kind !== 'review' && detail.kind !== 'driver_decision') return null;
  return detail;
}

export function createEvalOptimizeLoopService(
  options: EvalOptimizeLoopServiceOptions,
): EvalOptimizeLoopService {
  const now = options.now ?? Date.now;
  const store = options.store ?? createMemoryEvalOptimizeLoopStore();
  const controls = new Map<string, AbortController>();
  const subscribers = new Set<(state: EvalOptimizeLoopState) => void>();
  let sequence = 0;

  const persist = (state: EvalOptimizeLoopState, event?: EvalOptimizeAuditEvent): EvalOptimizeLoopState => {
    const saved: EvalOptimizeLoopState = {
      ...state,
      updatedAt: now(),
      driverAction: state.driverAction ?? null,
      confirmations: state.confirmations ?? [],
      attempts: state.attempts.map(validAttempt),
      audit: event ? [...state.audit, event] : state.audit,
    };
    store.save(saved);
    for (const subscriber of subscribers) {
      try {
        subscriber(clone(saved));
      } catch {
        // 只读观察者不得打断自循环。
      }
    }
    return saved;
  };

  const event = (
    type: EvalOptimizeAuditEvent['type'],
    attempt: number | null,
    summary: string,
  ): EvalOptimizeAuditEvent => ({ at: now(), type, attempt, summary: bounded(summary) });

  const get = (loopId: string): EvalOptimizeLoopState | null => store.get(loopId);
  const getForTask = (taskId: string): EvalOptimizeLoopState | null =>
    store.list().find((state) => state.taskId === taskId) ?? null;

  const assertActive = (state: EvalOptimizeLoopState): void => {
    const persisted = store.get(state.loopId);
    if (!persisted || persisted.status !== 'running' || controls.get(state.loopId)?.signal.aborted) {
      throw new HaltError();
    }
  };

  const assertBudget = (state: EvalOptimizeLoopState): void => {
    assertActive(state);
    if (now() >= state.budget.deadlineAt) throw new DeadlineError();
    const { budget } = state;
    if ((budget.maxOutputEvents !== null && budget.usedOutputEvents >= budget.maxOutputEvents)
      || (budget.maxCostUnits !== null && budget.usedCostUnits >= budget.maxCostUnits)
      // 有 max 时 costUnitsUnknown===true 是**不可证明的预算阻断**：未知无法证明不超限，
      // 宁可走既有 BudgetError → budget_exceeded，也不拿「没超」假装已知。
      || (budget.maxCostUnits !== null && budget.costUnitsUnknown === true)) {
      throw new BudgetError();
    }
  };

  const runPhase = async <T>(
    state: EvalOptimizeLoopState,
    reason: EvalOptimizeHumanReason,
    operation: (phase: EvalOptimizePhaseOptions) => Promise<T>,
  ): Promise<T> => {
    assertBudget(state);
    const remainingMs = state.budget.deadlineAt - now();
    const control = controls.get(state.loopId);
    if (!control) throw new HaltError();
    const phaseControl = new AbortController();
    let timedOut = false;
    const abort = (): void => phaseControl.abort();
    control.signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      phaseControl.abort();
    }, Math.max(0, remainingMs));
    const phase: EvalOptimizePhaseOptions = {
      signal: phaseControl.signal,
      remainingMs,
      remainingOutputEvents: state.budget.maxOutputEvents === null
        ? null : Math.max(0, state.budget.maxOutputEvents - state.budget.usedOutputEvents),
      remainingCostUnits: state.budget.maxCostUnits === null
        ? null : Math.max(0, state.budget.maxCostUnits - state.budget.usedCostUnits),
    };
    try {
      // 适配器必须遵守 signal；race 另外保证超时/ halt 不被一个不返回的 Promise 永久卡住。
      let rejectAbort: ((error: Error) => void) | null = null;
      const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
      const onAbort = (): void => rejectAbort?.(timedOut ? new DeadlineError() : new HaltError());
      phaseControl.signal.addEventListener('abort', onAbort, { once: true });
      try {
        return await Promise.race([
          Promise.resolve().then(() => operation(phase)),
          aborted,
        ]);
      } finally {
        phaseControl.signal.removeEventListener('abort', onAbort);
      }
    } catch (error) {
      if (error instanceof HaltError || error instanceof DeadlineError || error instanceof BudgetError) throw error;
      if (control.signal.aborted || store.get(state.loopId)?.status === 'halted') throw new HaltError();
      const failure = error as { readonly code?: unknown; readonly usage?: EvalOptimizeUsage };
      if (failure.code === 'output_budget_exceeded') {
        // transport 在单阶段中途撞到剩余预算也会留下实际用量，不能把预算重置给下一轮。
        if (failure.usage) charge(state, failure.usage);
        throw new BudgetError();
      }
      if (timedOut || failure.code === 'timeout' || now() >= state.budget.deadlineAt) throw new DeadlineError();
      // task_251：结构化坏输出不是阶段失败 —— 原样抛给 repair-only 通道，
      // 由它决定「有限次数只修格式」还是转人工；这里不吞、不改写。
      if (repairableOf(error)) throw error;
      throw new PhaseError(reason, describe(error));
    } finally {
      clearTimeout(timer);
      control.signal.removeEventListener('abort', abort);
    }
  };

  const charge = (state: EvalOptimizeLoopState, usage: EvalOptimizeUsage): EvalOptimizeLoopState => {
    const actual = usageOf(usage);
    const unknown = actual.costUnits === null;
    const next = persist({
      ...state,
      budget: {
        ...state.budget,
        usedOutputEvents: state.budget.usedOutputEvents + actual.outputEvents,
        // unknown 不增加数值（绝不编造 0 顶替）；已知值照常累计。
        usedCostUnits: state.budget.usedCostUnits + (actual.costUnits ?? 0),
        // unknown 置位即持久事实：后续已知累计也不清除（重启/checkpoint/返修同理）。
        // 已知且从未未知时该键不存在（保持旧回执键集）。
        ...(unknown && state.budget.costUnitsUnknown !== true ? { costUnitsUnknown: true } : {}),
      },
    });
    const { budget } = next;
    if ((budget.maxOutputEvents !== null && budget.usedOutputEvents > budget.maxOutputEvents)
      || (budget.maxCostUnits !== null && budget.usedCostUnits > budget.maxCostUnits)
      // 有 max 时 unknown 就是不可证明的预算阻断 —— 在 charge 当场拦下（尤其 review 阶段
      // 首次 unknown），不许绕到 merge_confirmation；无 max 只记标志、不阻断。
      || (budget.maxCostUnits !== null && budget.costUnitsUnknown === true)) {
      throw new BudgetError();
    }
    return next;
  };

  const replaceAttempt = (
    state: EvalOptimizeLoopState,
    attempt: number,
    patch: Partial<EvalOptimizeAttempt>,
    auditEvent?: EvalOptimizeAuditEvent,
  ): EvalOptimizeLoopState => {
    assertActive(state);
    const attempts = state.attempts.map((item) => item.attempt === attempt ? { ...item, ...patch } : item);
    return persist({ ...state, attempts }, auditEvent);
  };

  const human = (
    state: EvalOptimizeLoopState,
    reason: EvalOptimizeHumanReason,
    summary: string,
  ): EvalOptimizeLoopState => {
    if (state.status === 'halted') return state;
    const attempts = state.attempts.map((attempt) =>
      attempt.attempt === state.currentAttempt && attempt.status === 'running'
        ? { ...attempt, status: 'failed' as const, endedAt: now(), failureReason: attempt.failureReason ?? summary }
        : attempt
    );
    return persist({
      ...state,
      status: 'needs_human',
      endedAt: now(),
      attempts,
      driverAction: null,
      humanAction: {
        kind: reason === 'merge_confirmation' ? 'merge' : 'intervention',
        reason,
        summary: bounded(summary),
      },
    }, event('human_required', state.currentAttempt || null, summary));
  };

  const activeDriver = (state: EvalOptimizeLoopState): string | null => {
    if (!state.instanceId || !options.getActiveDriver) return null;
    const driver = options.getActiveDriver(state.instanceId)?.trim();
    return driver || null;
  };

  const driverIncrement = (value: number, label: string): number => {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new DriverDecisionError(`${label}必须是正安全整数`);
    }
    return value;
  };

  /**
   * task_250：边界是否**可证明**：只有「实施在途且没有已持久化实施结果」不可证明
   * （那种情况下可能已经有副作用，只是没落盘 ⇒ 禁止盲目重放）。
   */
  const boundaryProvable = (
    state: EvalOptimizeLoopState,
    phase: EvalOptimizeInterruptionPhase,
  ): boolean => {
    if (phase !== 'implementation') return true;
    const attempt = state.attempts.find((item) => item.attempt === state.currentAttempt)
      ?? state.attempts[state.attempts.length - 1]
      ?? null;
    if (!attempt) return true;
    return attempt.implementation !== null;
  };

  /**
   * 审查改造①：这次确认绑定的被复核 commit —— 被复核那一轮 attempt 的 diff.headCommit。
   * 优先取当前轮，取不到再取最后一个带 diff 的轮次；都没有 ⇒ null（绑定对象不可确定）。
   */
  const reviewedHeadCommitOf = (state: EvalOptimizeLoopState): string | null => {
    const current = state.attempts.find((item) => item.attempt === state.currentAttempt && item.diff);
    const attempt = current ?? [...state.attempts].reverse().find((item) => item.diff) ?? null;
    const head = attempt?.diff?.headCommit;
    return typeof head === 'string' && head.trim() ? head.trim() : null;
  };

  /**
   * 审查改造①：决策时刻的当前 HEAD。
   *
   * 复用既有事实源：与每轮 attempt.diff.headCommit 同一个 diffReader 端口
   * （Node 侧实时 `git rev-parse HEAD`），不新建第二套真相、不落新状态、不 charge 预算。
   * 读不到（抛错 / 空值 / 被 halt）⇒ null，调用方从严拒绝，绝不假装通过。
   */
  const readCurrentHeadCommit = async (state: EvalOptimizeLoopState): Promise<string | null> => {
    try {
      const diff = await options.diffReader.capture({
        signal: controls.get(state.loopId)?.signal ?? new AbortController().signal,
        cwd: state.workspace.cwd,
        baseCommit: state.workspace.baseCommit,
        // 这次读取不属于任何在途阶段：不记账、不改预算；上限用本循环自己声明的共享硬超时。
        remainingMs: state.budget.timeoutMs,
        remainingOutputEvents: null,
        remainingCostUnits: null,
      });
      const head = typeof diff?.headCommit === 'string' ? diff.headCommit.trim() : '';
      return head || null;
    } catch {
      return null;
    }
  };

  const applyDriverDecision = async (
    pending: EvalOptimizeLoopState,
    decision: EvalOptimizeDriverDecision,
  ): Promise<EvalOptimizeLoopState> => {
    const action = pending.driverAction;
    if (pending.status !== 'needs_driver' || !action) {
      throw new DriverDecisionError('自循环当前没有待副驾确认请求');
    }
    const currentDriver = activeDriver(pending);
    const driverId = decision.driverId.trim();
    if (!currentDriver || currentDriver !== action.driverId || driverId !== action.driverId) {
      throw new DriverDecisionError(`确认者必须是当前活跃 driver「${action.driverId}」`);
    }
    if (driverId === pending.implementerId) {
      throw new DriverDecisionError('实现者不能冒充活跃副驾确认自己的自循环');
    }
    const summary = decision.summary.trim();
    if (!summary) throw new DriverDecisionError('副驾决策摘要不能为空');
    if (!['continue', 'rework', 'abort', 'approve_merge'].includes(decision.decision)) {
      throw new DriverDecisionError('副驾决策必须是 continue/rework/abort/approve_merge');
    }
    if (action.reason === 'merge_confirmation'
      ? decision.decision === 'continue'
      : decision.decision === 'approve_merge') {
      throw new DriverDecisionError('副驾决策与当前确认点不匹配');
    }
    // task_250：重启中断后的「继续」必须从**可证明**的最后已持久边界出发。
    // 实施在途且没有已持久化结果 ⇒ 边界不可证明（可能已有副作用）⇒ 禁止盲目重放，
    // 只允许副驾明确 rework（带副驾指令）或 abort。
    const interruption = action.interruption ?? null;
    if (interruption && decision.decision === 'continue'
      && !boundaryProvable(pending, interruption.phase)) {
      throw new DriverDecisionError(
        '实施在途且最后已持久边界不可证明（重启中断）：禁止盲目重放；请先核对现场 diff，或改用 rework/abort',
      );
    }

    // 审查改造①：审批绑定 commit —— approve_merge 批的是「被复核那一轮」的 commit。
    // 决策时刻现场 HEAD 与之不同 ⇒ 旧复核已失效：拒绝、不落 driver_decided、不进终态，
    // 循环仍停在 needs_driver，之后可以再次请求确认。取不到 HEAD 一律从严拒绝。
    const reviewedCommit = reviewedHeadCommitOf(pending);
    if (decision.decision === 'approve_merge') {
      if (!reviewedCommit) {
        throw new DriverDecisionError(
          '找不到被复核 commit（没有带 diff 的 attempt）：无法确定批准绑定对象，拒绝 approve_merge',
          { code: 'approval_review_commit_missing', expectedCommit: null, actualCommit: null },
        );
      }
      const declared = typeof decision.headCommit === 'string' ? decision.headCommit.trim() : '';
      if (declared && declared !== reviewedCommit) {
        throw new DriverDecisionError(
          `副驾声明批准的 commit ${declared} 不是被复核的 ${reviewedCommit}：旧复核已失效，需重新确认`,
          { code: 'approval_stale', expectedCommit: reviewedCommit, actualCommit: declared },
        );
      }
      const currentHead = await readCurrentHeadCommit(pending);
      if (!currentHead) {
        throw new DriverDecisionError(
          `无法确认当前 HEAD（读不到现场 commit）：无法证明批准仍绑定 ${reviewedCommit}，从严拒绝`,
          { code: 'approval_head_unavailable', expectedCommit: reviewedCommit, actualCommit: null },
        );
      }
      if (currentHead !== reviewedCommit) {
        throw new DriverDecisionError(
          `当前 HEAD ${currentHead} 已不是被复核的 ${reviewedCommit}：旧复核已失效，需重新确认`,
          { code: 'approval_stale', expectedCommit: reviewedCommit, actualCommit: currentHead },
        );
      }
    }

    const additionalAttempts = decision.additionalAttempts === undefined
      ? undefined : driverIncrement(decision.additionalAttempts, '副驾追加轮次');
    const additionalOutputEvents = decision.additionalOutputEvents === undefined
      ? undefined : driverIncrement(decision.additionalOutputEvents, '副驾追加输出预算');
    const additionalCostUnits = decision.additionalCostUnits === undefined
      ? undefined : driverIncrement(decision.additionalCostUnits, '副驾追加成本预算');
    const needsAttempt = decision.decision === 'rework'
      || ((decision.decision === 'continue') && pending.currentAttempt >= pending.maxAttempts);
    const attemptIncrement = additionalAttempts ?? (needsAttempt ? 1 : 0);
    const maxAttempts = pending.maxAttempts + attemptIncrement;
    if (decision.decision !== 'abort' && decision.decision !== 'approve_merge'
      && maxAttempts > MAX_EVAL_OPTIMIZE_ATTEMPTS) {
      throw new DriverDecisionError(`副驾续作后的总轮次不能超过 ${MAX_EVAL_OPTIMIZE_ATTEMPTS}`);
    }
    const maxOutputEvents = pending.budget.maxOutputEvents === null
      ? null : pending.budget.maxOutputEvents + (additionalOutputEvents ?? 0);
    const maxCostUnits = pending.budget.maxCostUnits === null
      ? null : pending.budget.maxCostUnits + (additionalCostUnits ?? 0);
    if (decision.decision === 'continue' || decision.decision === 'rework') {
      if (maxOutputEvents !== null && pending.budget.usedOutputEvents >= maxOutputEvents) {
        throw new DriverDecisionError('输出预算已耗尽，continue/rework 必须追加 outputEvents');
      }
      // 有 max 且成本未知 ⇒ 预算不可证明：即使追加 additionalCostUnits 也拒绝并说明原因
      // （追加数字洗不白未知）；abort 不受影响，无 max 的续作不受此标志影响。
      if (pending.budget.maxCostUnits !== null && pending.budget.costUnitsUnknown === true) {
        throw new DriverDecisionError(
          `成本预算不可证明（costUnits=unknown(known=${pending.budget.usedCostUnits})，maxCostUnits=${pending.budget.maxCostUnits}）：追加 additionalCostUnits 不能让未知变已知；请 abort 或改走可证明成本的路径`,
        );
      }
      if (maxCostUnits !== null && pending.budget.usedCostUnits >= maxCostUnits) {
        throw new DriverDecisionError('成本预算已耗尽，continue/rework 必须追加 costUnits');
      }
    }

    const confirmation: EvalOptimizeConfirmation = {
      driverId,
      decision: decision.decision,
      summary: bounded(summary),
      reason: action.reason,
      decidedAt: now(),
      // 审查改造①：确认记录绑定被复核 commit（老记录读作 null）。
      headCommit: reviewedCommit,
      ...(additionalAttempts !== undefined ? { additionalAttempts } : {}),
      ...(additionalOutputEvents !== undefined ? { additionalOutputEvents } : {}),
      ...(additionalCostUnits !== undefined ? { additionalCostUnits } : {}),
    };
    const next = persist({
      ...pending,
      maxAttempts,
      budget: { ...pending.budget, maxOutputEvents, maxCostUnits },
      confirmations: [...pending.confirmations ?? [], confirmation],
    }, event('driver_decided', pending.currentAttempt || null,
      `${driverId}: ${decision.decision}; ${summary}`));

    if (decision.decision === 'abort') {
      return persist({
        ...next,
        status: 'halted',
        endedAt: now(),
        driverAction: null,
        humanAction: null,
      }, event('halted', next.currentAttempt || null,
        `活跃副驾 ${driverId} 决策 abort；现场与已产出保留`));
    }
    if (decision.decision === 'approve_merge') {
      return persist({
        ...next,
        status: 'completed',
        endedAt: now(),
        driverAction: null,
        humanAction: null,
      }, event('loop_completed', next.currentAttempt || null,
        `活跃副驾 ${driverId} 已 approve_merge；自循环未执行合并`));
    }

    const current = next.attempts[next.attempts.length - 1];
    const driverPrompt = [
      '[STRATIX_DRIVER_CONFIRMATION]',
      `driver: ${driverId}`,
      `decision: ${decision.decision}`,
      `summary: ${summary}`,
      '[/STRATIX_DRIVER_CONFIRMATION]',
      current?.reworkPrompt ?? next.prompt,
    ].join('\n\n');
    const attempts = next.attempts.map((attempt) => attempt.attempt === next.currentAttempt
      ? {
          ...attempt,
          status: decision.decision === 'rework' ? 'rework' as const : attempt.status,
          failureReason: decision.decision === 'rework'
            ? `活跃副驾要求返修：${bounded(summary)}` : attempt.failureReason,
          reworkPrompt: bounded(driverPrompt, MAX_EVAL_REWORK_EVIDENCE_LENGTH),
        }
      : attempt);
    return persist({
      ...next,
      status: 'running',
      endedAt: null,
      attempts,
      driverAction: null,
      humanAction: null,
    });
  };

  /**
   * task_251：独立复核的 repair-only 通道。
   *
   * why 放在 service 而不是适配器：修复轮必须**共享同一个 loop 的护栏** ——
   * 同一个 deadline、扣减后的剩余输出预算、同一份 charge 记账、同一份有界审计。
   * 适配器只负责「续同一 session、把回执按 JSON 合同重发一次」。
   *
   * 边界：只有「已收到文本但纯 JSON / schema / 身份校验失败」才进这里；
   * 传输失败（spawn / 非零退出 / abort / 预算耗尽）照旧走既有失败路径，不是修复机会。
   * 修复轮不重新实施、不重新审业务、不新增 attempt、不改 workspace / baseCommit / branch。
   */
  const reviewWithRepair = async (
    state: EvalOptimizeLoopState,
    attemptNumber: number,
    base: Omit<EvalOptimizeReviewInput, keyof EvalOptimizePhaseOptions | 'repair'>,
  ): Promise<{ state: EvalOptimizeLoopState; review: EvalOptimizeReview }> => {
    let current = state;
    let repair: EvalOptimizeReviewRepair | null = null;
    for (let round = 0; round <= MAX_EVAL_REPAIR_ROUNDS; round += 1) {
      try {
        const review = await runPhase(current, 'review_failed', (phase) => options.reviewer.review({
          ...base,
          ...phase,
          repair,
        }));
        return { state: current, review };
      } catch (error) {
        const detail = repairableOf(error);
        if (!detail) throw error;
        const evidence = [
          `复核回执第 ${round + 1} 次仍不符合 JSON 合同：${detail.error}`,
          `原输出：${bounded(detail.output, 2_000)}`,
          `会话：${detail.sessionId ?? '(无会话凭据)'}`,
        ].join('；');
        current = persist(current, event(
          round >= MAX_EVAL_REPAIR_ROUNDS ? 'review_repair_exhausted' : 'review_repair_attempted',
          attemptNumber,
          evidence,
        ));
        if (round >= MAX_EVAL_REPAIR_ROUNDS) {
          // 修复用尽：保留本轮 implementation / verification / diff 与错误证据，
          // 转既有 needs_human / review_failed；**不重跑实现者**，也不把业务结果判 pass。
          throw new RepairExhaustedError('review_failed',
            `独立复核回执在初次 + ${MAX_EVAL_REPAIR_ROUNDS} 次修复后仍不合法：${detail.error}；${evidence}`);
        }
        // 坏输出那一轮的真实用量照记（outputEvents 事件数口径，不是 token）。
        if (detail.usage) current = charge(current, detail.usage);
        repair = {
          number: round + 1,
          error: detail.error,
          output: detail.output,
          sessionId: detail.sessionId,
        };
      }
    }
    throw new RepairExhaustedError('review_failed', '独立复核回执修复通道异常结束');
  };

  const requestDriver = async (
    state: EvalOptimizeLoopState,
    reason: EvalOptimizeConfirmationReason,
    summary: string,
  ): Promise<EvalOptimizeLoopState> => {
    if (state.status === 'halted') return state;
    const driverId = activeDriver(state);
    if (!driverId || driverId === state.implementerId) {
      return human(state, reason,
        `${summary}；${driverId === state.implementerId ? '活跃 driver 是实现者本人，禁止自确认' : '当前没有可确认的活跃副驾'}，升级为人工处理`);
    }
    const attempts = state.attempts.map((attempt) =>
      attempt.attempt === state.currentAttempt && attempt.status === 'running'
        ? { ...attempt, status: 'failed' as const, endedAt: now(), failureReason: attempt.failureReason ?? summary }
        : attempt
    );
    let pending = persist({
      ...state,
      status: 'needs_driver',
      endedAt: null,
      attempts,
      humanAction: null,
      driverAction: {
        driverId,
        reason,
        summary: bounded(summary),
        requestedAt: now(),
        automatic: Boolean(options.driverConfirmer),
        // 审查改造①：确认请求就带上被复核 commit ——「批的是哪个 commit」在请求里可见。
        headCommit: reviewedHeadCommitOf(state),
      },
    }, event('driver_confirmation_requested', state.currentAttempt || null,
      `待副驾 ${driverId} 确认：${summary}`));
    if (!options.driverConfirmer) return pending;

    // task_251：副驾回执的 repair-only 通道。
    // 同一活跃 driver、同一确认点、同一常驻 session（会话由通道侧续），只修回执格式；
    // 传输类失败（unavailable / busy / 非零退出 / abort）照旧视为「没有决策」，不是修复机会。
    let decision: EvalOptimizeDriverDecision | null = null;
    let repair: EvalOptimizeRepairPayload | null = null;
    for (let round = 0; round <= MAX_EVAL_REPAIR_ROUNDS; round += 1) {
      try {
        decision = await options.driverConfirmer.confirm({
          signal: controls.get(state.loopId)?.signal ?? new AbortController().signal,
          loopId: state.loopId,
          taskId: state.taskId,
          instanceId: state.instanceId!,
          driverId,
          reason,
          summary: pending.driverAction!.summary,
          state: pending,
          repair,
          // 共享硬超时只减不增：修复轮拿扣减后的剩余时间，绝不重置 deadline。
          remainingMs: Math.max(0, pending.budget.deadlineAt - now()),
        });
        break;
      } catch (error) {
        const detail = repairableOf(error);
        if (!detail) {
          decision = null;
          break;
        }
        const evidence = [
          `副驾回执第 ${round + 1} 次仍不符合 JSON 合同：${detail.error}`,
          `原输出：${bounded(detail.output, 2_000)}`,
        ].join('；');
        // 该通道目前**没有**真实 usage 字段（常驻副驾会话不回传 token/费用）
        // ⇒ 修复轮不计入 outputEvents，也不折算 token/费用：缺省即缺省，绝不编造。
        pending = persist(pending, event(
          round >= MAX_EVAL_REPAIR_ROUNDS ? 'driver_repair_exhausted' : 'driver_repair_attempted',
          pending.currentAttempt || null,
          evidence,
        ));
        if (round >= MAX_EVAL_REPAIR_ROUNDS) {
          // 修复用尽：**不伪造任何决策**；确认点保留，交回同一活跃/外部 driver 显式处理。
          decision = null;
          break;
        }
        repair = { number: round + 1, error: detail.error, output: detail.output };
      }
    }
    const latest = store.get(state.loopId);
    if (!latest || latest.status !== 'needs_driver') return latest ?? pending;
    pending = latest;
    if (!decision) {
      // 自动通道不可用/被 halt 时保留同一确认点；外部活跃 driver 可随后 decide。
      return persist({
        ...pending,
        driverAction: { ...pending.driverAction!, automatic: false },
      });
    }
    let next: EvalOptimizeLoopState;
    try {
      next = await applyDriverDecision(pending, decision);
    } catch (error) {
      if (!(error instanceof DriverDecisionError)) throw error;
      return persist({
        ...pending,
        driverAction: { ...pending.driverAction!, automatic: false },
      }, event('driver_confirmation_requested', pending.currentAttempt || null,
        `副驾决策未接受：${describe(error)}；仍待活跃副驾 ${driverId} 确认`));
    }
    return next.status === 'running' ? run(next) : next;
  };

  const run = async (initial: EvalOptimizeLoopState): Promise<EvalOptimizeLoopState> => {
    let state = initial;
    try {
      for (let attemptNumber = state.currentAttempt + 1; attemptNumber <= state.maxAttempts; attemptNumber += 1) {
        assertBudget(state);
        const previous = state.attempts[state.attempts.length - 1] ?? null;
        const prompt = previous?.reworkPrompt ?? state.prompt;
        // task_209：同任务返修续会话 —— 上一轮实现者会话 id 原样传入；首轮为 null，跨 task/loop 不复用。
        const previousSessionId = previous?.implementation?.sessionId ?? null;
        const startedAt = now();
        state = persist({
          ...state,
          currentAttempt: attemptNumber,
          attempts: [...state.attempts, {
            attempt: attemptNumber,
            status: 'running',
            startedAt,
            endedAt: null,
            implementation: null,
            verification: [],
            diff: null,
            review: null,
            failureReason: null,
            reworkPrompt: null,
          }],
        }, event('attempt_started', attemptNumber,
          previous
            ? `携带第 ${previous.attempt} 轮结构化差异在原 worktree 返修${previousSessionId ? `；续实现者会话 ${previousSessionId}` : ''}`
            : '开始首轮实施'));

        const implementation = await runPhase(state, 'implementation_failed', (phase) => options.implementer.run({
          ...phase,
          loopId: state.loopId,
          taskId: state.taskId,
          attempt: attemptNumber,
          implementerId: state.implementerId,
          prompt,
          sessionId: previousSessionId,
          workerContext: state.workerContext ?? null,
          workspace: state.workspace,
          previousReview: previous?.review ?? null,
        }));
        assertActive(state);
        state = replaceAttempt(state, attemptNumber, { implementation },
          event('implementation_completed', attemptNumber, bounded(implementation.summary)));
        state = charge(state, implementation.usage);
        assertBudget(state);

        const verification = await runPhase(state, 'verification_failed', (phase) => options.verifier.run({
          ...phase,
          cwd: state.workspace.cwd,
          commands: state.verificationCommands,
        }));
        assertActive(state);
        const verificationPassed = evalOptimizeVerificationPassed(verification, state.verificationCommands);
        const failureReason = verificationPassed ? null : verificationFailure(verification, state.verificationCommands);
        state = replaceAttempt(state, attemptNumber, { verification, failureReason },
          event('verification_completed', attemptNumber,
            verificationPassed ? `${verification.length} 条真实验证全部 exit 0` : failureReason ?? '验证失败'));

        const diff = await runPhase(state, 'diff_failed', (phase) => options.diffReader.capture({
          ...phase,
          cwd: state.workspace.cwd,
          baseCommit: state.workspace.baseCommit,
        }));
        state = replaceAttempt(state, attemptNumber, { diff });

        const reviewed = await reviewWithRepair(state, attemptNumber, {
          loopId: state.loopId,
          taskId: state.taskId,
          attempt: attemptNumber,
          implementerId: state.implementerId,
          reviewerId: state.reviewerId,
          originalPrompt: state.prompt,
          implementation,
          verification,
          verificationPassed,
          diff,
          workspace: state.workspace,
          previousAttempts: state.attempts.slice(0, -1),
        });
        state = reviewed.state;
        const review = reviewed.review;
        if (review.reviewerId !== state.reviewerId || review.reviewerId === state.implementerId) {
          state = replaceAttempt(state, attemptNumber, {
            failureReason: `复核者身份不符：期望 ${state.reviewerId}，实际 ${review.reviewerId}`,
          });
          return human(state, 'reviewer_identity_mismatch',
            `复核者身份不符：期望 ${state.reviewerId}，实际 ${review.reviewerId}；已拒绝自批/冒名复核`);
        }
        const effectiveDecision = verificationPassed && review.decision === 'pass' ? 'pass' : 'rework';
        const differences = verificationPassed
          ? review.differences
          : [...review.differences, {
              path: null,
              expected: '全部真实验证命令 exit 0',
              actual: failureReason ?? '真实验证未通过',
            }];
        const reviewRecord: EvalOptimizeReviewRecord = {
          ...review,
          differences,
          effectiveDecision,
        };
        state = replaceAttempt(state, attemptNumber, { review: reviewRecord },
          event('review_completed', attemptNumber,
            `${review.reviewerId}: ${review.decision}; effective=${effectiveDecision}; ${bounded(review.summary)}`));
        state = charge(state, review.usage);

        if (effectiveDecision === 'pass') {
          assertActive(state);
          state = replaceAttempt(state, attemptNumber, { status: 'passed', endedAt: now(), failureReason: null });
          return await requestDriver(state, 'merge_confirmation',
            '真实验证与独立复核均通过；待副驾确认合并，自循环未执行合并');
        }

        const reworkReason = failureReason ?? bounded(review.summary) ?? '独立复核要求返修';
        state = replaceAttempt(state, attemptNumber, { status: 'rework', failureReason: reworkReason });
        const current = state.attempts[state.attempts.length - 1]!;
        const reworkPrompt = buildEvalOptimizeReworkPrompt(state.prompt, current);
        state = replaceAttempt(state, attemptNumber, { endedAt: now(), reworkPrompt },
          event('rework_requested', attemptNumber, reworkReason));
        if (attemptNumber >= state.maxAttempts) {
          return await requestDriver(state, 'max_attempts',
            `已达到最大 ${state.maxAttempts} 轮；最后差异：${reworkReason}；待副驾决策继续、返修或停止；现场保留在 ${state.workspace.cwd}`);
        }
        // 下一轮不能获得新预算；这里同时检查“恰好用尽”和 deadline。
        assertBudget(state);
      }
      return await requestDriver(state, 'max_attempts', `已达到最大 ${state.maxAttempts} 轮；待副驾确认`);
    } catch (error) {
      if (error instanceof HaltError) return store.get(state.loopId) ?? state;
      if (error instanceof DeadlineError) {
        return human(state, 'deadline_exceeded',
          `整个自循环共享的 ${state.budget.timeoutMs}ms 硬超时已耗尽；现场保留在 ${state.workspace.cwd}`);
      }
      if (error instanceof BudgetError) {
        state = store.get(state.loopId) ?? state;
        return await requestDriver(state, 'budget_exceeded',
          `跨轮共享预算已耗尽（outputEvents=${state.budget.usedOutputEvents}/${state.budget.maxOutputEvents ?? '∞'}，${costUnitsBudgetText(state.budget)}）；待副驾决策追加预算或停止；现场保留`);
      }
      if (error instanceof PhaseError) return human(state, error.reason, error.message);
      // task_251：修复轮用尽 —— 先把已记账的用量与审计读回来，再转人工（不丢证据、不重置账）。
      if (error instanceof RepairExhaustedError) {
        state = store.get(state.loopId) ?? state;
        return human(state, error.reason, error.message);
      }
      return human(state, 'execution_failed', describe(error));
    } finally {
      controls.delete(state.loopId);
    }
  };

  const halt = (loopId: string): EvalOptimizeLoopState | null => {
    const state = store.get(loopId);
    if (!state) return null;
    if (state.status !== 'running' && state.status !== 'needs_driver') return state;
    controls.get(loopId)?.abort();
    const attempts = state.attempts.map((attempt) =>
      attempt.attempt === state.currentAttempt && attempt.status === 'running'
        ? { ...attempt, status: 'halted' as const, endedAt: now(), failureReason: '用户一键 halt；现场与已产出保留' }
        : attempt
    );
    return persist({
      ...state,
      status: 'halted',
      endedAt: now(),
      attempts,
      humanAction: null,
      driverAction: null,
    }, event('halted', state.currentAttempt || null,
      `用户一键 halt；未清理 worktree：${state.workspace.cwd}`));
  };

  // ===== task_250：启动对账（重启中断）=====
  //
  // why 放在 service 里而不是 boot 里做判断：boot 只负责「在启动这一刻真的调用一次」，
  //   真相（哪些 loop 在途、边界是什么、能不能证明）由持有状态的服务判定 —— 不在接线层写业务。

  /** 中断发生在途的哪一段：只看当前 attempt 已持久化的边界，不猜、不重放。 */
  const interruptionPhaseOf = (state: EvalOptimizeLoopState): {
    phase: EvalOptimizeInterruptionPhase;
    attempt: EvalOptimizeAttempt | null;
  } => {
    const attempt = state.attempts.find((item) => item.attempt === state.currentAttempt)
      ?? state.attempts[state.attempts.length - 1]
      ?? null;
    // 没有任何 attempt 记录 ⇒ 实现器从未被调用过（attempt_started 先落盘，才跑实现）。
    if (!attempt) return { phase: 'implementation', attempt: null };
    // 该轮已收尾但循环还没推进：下一轮要么还没开始（等 maxAttempts 则等副驾），要么等副驾确认。
    if (attempt.status === 'rework') {
      return {
        phase: attempt.attempt < state.maxAttempts ? 'implementation' : 'driver_confirmation',
        attempt,
      };
    }
    if (attempt.status !== 'running') return { phase: 'driver_confirmation', attempt };
    if (!attempt.implementation) return { phase: 'implementation', attempt };
    if (attempt.verification.length === 0) return { phase: 'verification', attempt };
    if (!attempt.diff) return { phase: 'diff', attempt };
    if (!attempt.review) return { phase: 'review', attempt };
    return { phase: 'driver_confirmation', attempt };
  };

  const describeBoundary = (attempt: EvalOptimizeAttempt | null): string => {
    if (!attempt) return '没有任何 attempt 记录（实现器从未被调用）';
    const parts = [
      attempt.implementation ? '实施已持久化' : '实施未持久化',
      attempt.verification.length > 0
        ? `真实验证已持久化（${attempt.verification.length} 条）`
        : '真实验证未持久化',
      attempt.diff ? 'diff 已持久化' : 'diff 未持久化',
      attempt.review ? `独立复核已持久化（${attempt.review.effectiveDecision}）` : '独立复核未持久化',
    ];
    return `attempt ${attempt.attempt}：${parts.join('；')}`;
  };

  /** 中断后交给副驾的确认点原因：该轮已通过复核 ⇒ merge_confirmation；已达轮次 ⇒ max_attempts。 */
  const reasonForPhase = (
    phase: EvalOptimizeInterruptionPhase,
    attempt: EvalOptimizeAttempt | null,
  ): EvalOptimizeConfirmationReason => {
    if (phase !== 'driver_confirmation') return 'restart_interrupted';
    if (attempt?.status === 'passed') return 'merge_confirmation';
    if (attempt?.status === 'rework') return 'max_attempts';
    return 'restart_interrupted';
  };

  /** 对账一条持久 running 的自循环：落成明确的中断待确认态，绝不自动重放任何阶段。 */
  const reconcileRunning = (state: EvalOptimizeLoopState, stamp: number): EvalOptimizeReconcileOutcome => {
    const { phase, attempt } = interruptionPhaseOf(state);
    const provable = boundaryProvable(state, phase);
    const summary = [
      `重启对账：上一进程在「${INTERRUPTION_PHASE_LABEL[phase]}」阶段被中断`,
      `最后已持久边界：${describeBoundary(attempt)}`,
      provable
        ? '边界可证明：可由当前活跃副驾决定从该边界继续'
        : '边界不可证明（实施在途且未持久化结果）：禁止盲目重放，须先核对现场 diff 或由副驾明确 rework/abort',
      `现场保留在 ${state.workspace.cwd}`,
    ].join('；');
    const interruption: EvalOptimizeInterruption = {
      reason: 'restart_interrupted',
      phase,
      at: stamp,
      summary: bounded(summary),
    };
    // 在途 attempt 收尾为「已结束但未通过」（与既有 requestDriver/human 口径一致），
    // 并把「从最后已持久边界继续」的载荷写进 reworkPrompt —— 下一轮拿到的就是它，不是原任务 prompt。
    const attempts = state.attempts.map((item) => (
      item.attempt === state.currentAttempt && item.status === 'running'
        ? {
            ...item,
            status: 'failed' as const,
            endedAt: stamp,
            failureReason: bounded(`restart_interrupted: ${summary}`),
            reworkPrompt: buildEvalOptimizeRestartResumePayload(state, item, phase, provable),
          }
        : item));
    const audited: EvalOptimizeLoopState = {
      ...state,
      attempts,
      audit: [...state.audit, {
        at: stamp,
        type: 'restart_interrupted',
        attempt: state.currentAttempt || null,
        summary: bounded(summary),
      }],
    };
    const driverId = activeDriver(state);
    // 已超 deadline：不得借重启恢复 running ⇒ 走既有 deadline 人工路径。
    if (stamp >= state.budget.deadlineAt) {
      const next = human(audited, 'deadline_exceeded',
        `重启对账：${summary}；共享硬超时 ${state.budget.timeoutMs}ms 已耗尽，不得借重启恢复 running`);
      return { state: next, phase, summary: interruption.summary };
    }
    // 已超预算：走既有预算失败路径（待副驾显式追加预算或停止），同样不恢复 running。
    const budgetExhausted = (state.budget.maxOutputEvents !== null
      && state.budget.usedOutputEvents >= state.budget.maxOutputEvents)
      || (state.budget.maxCostUnits !== null && state.budget.usedCostUnits >= state.budget.maxCostUnits)
      // 有 max 且成本未知：与运行时同一口径的不可证明阻断；标志本身随 budget 原样保留。
      || (state.budget.maxCostUnits !== null && state.budget.costUnitsUnknown === true);
    if (budgetExhausted) {
      const budgetText = `跨轮共享预算已耗尽（outputEvents=${state.budget.usedOutputEvents}/${state.budget.maxOutputEvents ?? '∞'}，${costUnitsBudgetText(state.budget)}）`;
      if (!driverId || driverId === state.implementerId) {
        const next = human(audited, 'budget_exceeded', `重启对账：${summary}；${budgetText}，升级为人工处理`);
        return { state: next, phase, summary: interruption.summary };
      }
      const next = persist({
        ...audited,
        status: 'needs_driver',
        endedAt: null,
        humanAction: null,
        driverAction: {
          driverId,
          reason: 'budget_exceeded',
          summary: bounded(`重启对账：${summary}；${budgetText}；待副驾决策追加预算或停止；现场保留在 ${state.workspace.cwd}`),
          requestedAt: stamp,
          automatic: false,
          interruption,
        },
      });
      return { state: next, phase, summary: interruption.summary };
    }
    // 没有可确认的活跃副驾 ⇒ 走既有 needs_human 语义（绝不让内置副驾冒名外部 driver）。
    if (!driverId || driverId === state.implementerId) {
      const next = human(audited, 'restart_interrupted',
        `重启对账：${summary}；${driverId === state.implementerId ? '活跃 driver 是实现者本人，禁止自确认' : '当前没有可确认的活跃副驾'}，升级为人工处理`);
      return { state: next, phase, summary: interruption.summary };
    }
    const next = persist({
      ...audited,
      status: 'needs_driver',
      endedAt: null,
      humanAction: null,
      driverAction: {
        driverId,
        reason: reasonForPhase(phase, attempt),
        summary: bounded(summary),
        requestedAt: stamp,
        automatic: false,
        interruption,
      },
    });
    return { state: next, phase, summary: interruption.summary };
  };

  /** 对账「自动副驾确认在途」的持久 needs_driver：清除自动标记，交回当前活跃 driver 显式确认。 */
  const reconcileAutomatic = (state: EvalOptimizeLoopState, stamp: number): EvalOptimizeReconcileOutcome => {
    const action = state.driverAction!;
    const driverId = activeDriver(state);
    const summary = [
      '重启对账：自动副驾确认在途时进程重启，未产生任何决策',
      `原确认点：reason=${action.reason}；driver=${action.driverId}`,
      '确认点保留，改由当前活跃副驾显式确认（不重复确认、不代决策）',
    ].join('；');
    const interruption: EvalOptimizeInterruption = {
      reason: 'restart_interrupted',
      phase: 'driver_confirmation',
      at: stamp,
      summary: bounded(summary),
    };
    const audited: EvalOptimizeLoopState = {
      ...state,
      audit: [...state.audit, {
        at: stamp,
        type: 'restart_interrupted',
        attempt: state.currentAttempt || null,
        summary: bounded(summary),
      }],
    };
    if (!driverId || driverId === state.implementerId) {
      const next = human(audited, 'restart_interrupted',
        `重启对账：${summary}；当前没有可确认的活跃副驾，升级为人工处理`);
      return { state: next, phase: 'driver_confirmation', summary: interruption.summary };
    }
    const handoff = action.driverId === driverId
      ? ''
      : `；原确认 driver「${action.driverId}」已不是当前活跃 driver，改由「${driverId}」接手`;
    const next = persist({
      ...audited,
      status: 'needs_driver',
      endedAt: null,
      humanAction: null,
      driverAction: {
        driverId,
        reason: action.reason,
        summary: bounded(`${summary}${handoff}`),
        requestedAt: action.requestedAt,
        automatic: false,
        interruption,
      },
    });
    return { state: next, phase: 'driver_confirmation', summary: interruption.summary };
  };

  /**
   * 启动对账入口：把「上一个进程留在盘上的 running / 自动确认在途」落成明确待确认态。
   *
   * 幂等：第二次调用时状态已不是 running、automatic 也已清掉 ⇒ 不再改状态、不再重复审计。
   * 只读持久状态 + 写一条有界审计；**不调用** implementer / reviewer / verifier / diffReader /
   * driverConfirmer，也不启动任何业务 run。
   */
  const reconcileInterrupted = (at?: number): readonly EvalOptimizeReconcileEntry[] => {
    const stamp = at ?? now();
    const entries: EvalOptimizeReconcileEntry[] = [];
    for (const listed of store.list()) {
      // 本进程正在跑的 loop 不动：对账只处理「上一个进程留下的」持久 running。
      if (controls.has(listed.loopId)) continue;
      const state = store.get(listed.loopId);
      if (!state) continue;
      const interrupted = state.status === 'running';
      const automatic = state.status === 'needs_driver' && Boolean(state.driverAction?.automatic);
      if (!interrupted && !automatic) continue;
      try {
        const outcome = interrupted
          ? reconcileRunning(state, stamp)
          : reconcileAutomatic(state, stamp);
        entries.push({
          loopId: state.loopId,
          taskId: state.taskId,
          from: state.status,
          to: outcome.state.status,
          phase: outcome.phase,
          reason: 'restart_interrupted',
          summary: outcome.summary,
        });
      } catch (error) {
        entries.push({
          loopId: state.loopId,
          taskId: state.taskId,
          from: state.status,
          to: null,
          phase: null,
          reason: 'restart_interrupted',
          summary: `重启对账失败：${describe(error)}`,
          error: describe(error),
        });
      }
    }
    return entries;
  };

  const validate = (input: EvalOptimizeStartInput): void => {
    nonEmpty(input.taskId, 'taskId');
    if (!/^[A-Za-z0-9_-]+$/.test(input.taskId) || input.taskId.length > 64) throw new Error('taskId 含非法字符或过长');
    if (input.instanceId !== undefined) nonEmpty(input.instanceId, 'instanceId');
    nonEmpty(input.prompt, '任务指令');
    nonEmpty(input.implementerId, '实现者');
    nonEmpty(input.reviewerId, '复核者');
    if (input.implementerId === input.reviewerId) throw new Error('实现者与复核者必须不同，禁止自批');
    nonEmpty(input.workspace.cwd, 'worktree 目录');
    nonEmpty(input.workspace.branch, '分支');
    nonEmpty(input.workspace.baseCommit, 'baseCommit');
    if (input.verificationCommands.length === 0 || input.verificationCommands.some((command) => !command.trim())) {
      throw new Error('至少要有一条非空真实验证命令');
    }
    positiveInteger(input.maxAttempts ?? DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS, '最大轮次', MAX_EVAL_OPTIMIZE_ATTEMPTS);
    positiveInteger(input.timeoutMs ?? DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS, '共享硬超时');
    optionalBudget(input.maxOutputEvents, '输出事件预算');
    optionalBudget(input.maxCostUnits, '成本预算');
    const existing = getForTask(input.taskId);
    if (existing?.status === 'running' || existing?.status === 'needs_driver') {
      throw new Error(`任务 ${input.taskId} 已有运行中或待副驾确认的自循环`);
    }
  };

  return {
    get,
    getForTask,
    list: () => store.list(),
    subscribe(handler): () => void {
      subscribers.add(handler);
      return () => { subscribers.delete(handler); };
    },
    async decide(loopId, decision): Promise<EvalOptimizeLoopState> {
      const pending = store.get(loopId);
      if (!pending) throw new Error(`找不到自循环：${loopId}`);
      if (pending.driverAction?.automatic) throw new Error('自动副驾正在决策，暂不接受并发确认');
      if (controls.has(loopId)) throw new Error('自循环正在按上一项副驾决策续作，暂不接受并发确认');
      controls.set(loopId, new AbortController());
      try {
        const next = await applyDriverDecision(pending, decision);
        return next.status === 'running' ? await run(next) : next;
      } finally {
        controls.delete(loopId);
      }
    },
    async decideForTask(taskId, decision): Promise<EvalOptimizeLoopState | null> {
      const state = getForTask(taskId);
      return state ? this.decide(state.loopId, decision) : null;
    },
    halt,
    haltForTask(taskId): EvalOptimizeLoopState | null {
      const state = getForTask(taskId);
      return state ? halt(state.loopId) : null;
    },
    reconcileInterrupted,

    async start(input): Promise<EvalOptimizeLoopState> {
      validate(input);
      // task_209：坏形状的 workerContext 在 start 时直接拒绝（HTTP 层转 400）；
      // 归一化只保留白名单字段并逐层截断，原始思维链等未知内容不会进入 state。
      const workerContext = normalizeWorkerContext(input.workerContext);
      const createdAt = now();
      sequence += 1;
      const loopId = options.createId?.(createdAt, sequence) ?? `eval_${createdAt}_${sequence}`;
      if (!/^[A-Za-z0-9_-]+$/.test(loopId)) throw new Error('loopId 含非法路径字符');
      if (store.get(loopId)) throw new Error(`自循环 id 冲突：${loopId}`);
      const timeoutMs = input.timeoutMs ?? DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS;
      let state: EvalOptimizeLoopState = {
        version: 1,
        loopId,
        taskId: input.taskId,
        instanceId: input.instanceId?.trim() ?? null,
        workerContext,
        prompt: input.prompt.trim(),
        implementerId: input.implementerId.trim(),
        reviewerId: input.reviewerId.trim(),
        workspace: {
          cwd: input.workspace.cwd.trim(),
          branch: input.workspace.branch.trim(),
          baseCommit: input.workspace.baseCommit.trim(),
        },
        verificationCommands: input.verificationCommands.map((command) => command.trim()),
        status: 'running',
        currentAttempt: 0,
        maxAttempts: input.maxAttempts ?? DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
        createdAt,
        updatedAt: createdAt,
        endedAt: null,
        budget: {
          timeoutMs,
          deadlineAt: createdAt + timeoutMs,
          maxOutputEvents: optionalBudget(input.maxOutputEvents, '输出事件预算'),
          usedOutputEvents: 0,
          maxCostUnits: optionalBudget(input.maxCostUnits, '成本预算'),
          usedCostUnits: 0,
        },
        attempts: [],
        humanAction: null,
        driverAction: null,
        confirmations: [],
        audit: [],
      };
      controls.set(loopId, new AbortController());
      state = persist(state, event('loop_started', null,
        `worker=${state.implementerId}; reviewer=${state.reviewerId}; maxAttempts=${state.maxAttempts}; deadlineAt=${state.budget.deadlineAt}`));
      return run(state);
    },
  };
}
