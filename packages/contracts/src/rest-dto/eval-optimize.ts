/**
 * Eval-Optimize 自循环的**共享契约层**（由 src/app/services/eval-optimize-loop.ts 抽出）。
 *
 * 边界（合同）：本文件只承载「跨进程说话用的」常量与类型 —— 状态词表、尝试/审计记录、
 * 驱动决策载荷、审批拒绝字段等；service 实现与 store 仍留在 app 层。
 * 语义以 app 层原文件为准：这里的类型是**拷贝语义副本**（M1-a 快照交付），
 * 后续由父任务切换消费方后原文件改为 re-export（届时本副本即唯一事实源）。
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
  /** 可选宿主成本单位（token/费用折算由适配器决定）；缺省为 0。 */
  readonly costUnits?: number;
}

export interface EvalOptimizeBudget {
  readonly timeoutMs: number;
  readonly deadlineAt: number;
  readonly maxOutputEvents: number | null;
  readonly usedOutputEvents: number;
  readonly maxCostUnits: number | null;
  readonly usedCostUnits: number;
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
