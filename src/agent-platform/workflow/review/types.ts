/**
 * 文件职责：**审查发现治理模块的领域类型**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   口径来源：`docs/REVIEW-TRIAGE.md`（模块说明）、`docs/REVIEW-PIPELINE.md` §4「噪音治理」。
 *   本模块是**纯函数**的：不碰 IO、不依赖框架状态，产物（归并后的发现 / 分类 / 评测打分）
 *   可被任何调用方直接消费与序列化。
 *
 *   术语对齐 `docs/UBIQUITOUS-LANGUAGE.md`：本模块不涉及界面屏 / 面板，
 *   只用领域概念 —— 审查发现、投票、基线、既有问题、复审去重、评测样本。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

/* ------------------------------------------------------------------ *
 * 输入：单路 reviewer 交上来的一条发现
 * ------------------------------------------------------------------ */

/**
 * 审查发现的类别。
 *
 * 口径：`bug` / `security` / `performance` 是**实质缺陷**；`maintainability` / `test-gap` 是**可改进项**；
 * `style` / `diagnostic` 是**噪音**（纯风格 / 纯诊断），命中即丢弃，不抛给作者。
 */
export type ReviewCategory =
  | 'bug'
  | 'security'
  | 'performance'
  | 'maintainability'
  | 'test-gap'
  | 'style'
  | 'diagnostic'
  | 'other';

/** 发现自带严重度（reviewer 明确标注时优先于类别默认映射）。 */
export type ReviewSeverity = 'critical' | 'major' | 'minor' | 'nit';

/** 单路 reviewer 交上来的一条审查发现（未归并、未过滤）。 */
export interface ReviewFinding {
  /** reviewer 身份（如 `security-reviewer`）—— 投票按**不同 reviewer**计数。 */
  readonly reviewer: string;
  /** 仓库相对文件路径（posix 分隔，允许 `a/` `b/` 前缀，模块会归一化）。 */
  readonly file: string;
  /** 1 基起始行；缺省表示**文件级**发现（无行号）。 */
  readonly line?: number;
  /** 1 基结束行（可选）。 */
  readonly endLine?: number;
  readonly category: ReviewCategory;
  readonly message: string;
  readonly severity?: ReviewSeverity;
}

/* ------------------------------------------------------------------ *
 * 基线：本次变更触及的行范围
 * ------------------------------------------------------------------ */

/** 本次变更在某文件上的一段**新增 / 修改行**（1 基、闭区间，行号取新文件侧）。 */
export interface DiffHunk {
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
}

/* ------------------------------------------------------------------ *
 * 输出：归并 + 过滤 + 分类后的发现
 * ------------------------------------------------------------------ */

/**
 * 发布口径的三档分类。
 *
 * - `important`：本单作者应当修的实质问题；
 * - `nit`：可改进项（不阻断）；
 * - `pre-existing`：**既有问题** —— 落在本次新增 / 修改行之外，不怪本单作者。
 */
export type TriageClassification = 'important' | 'nit' | 'pre-existing';

/** 归并（按指纹投票）之后的一条结论。 */
export interface TriageFinding {
  /** 归一化指纹（见 `fingerprint.ts` 的口径）。 */
  readonly fingerprint: string;
  readonly classification: TriageClassification;
  readonly category: ReviewCategory;
  readonly file: string;
  readonly line?: number;
  readonly endLine?: number;
  readonly message: string;
  readonly severity?: ReviewSeverity;
  /** 投票数 —— 命中该指纹的**不同 reviewer**数量。 */
  readonly votes: number;
  /** 参与投票的 reviewer id（去重、升序）。 */
  readonly reviewers: readonly string[];
  /** 归并进本结论的全部原始发现。 */
  readonly sources: readonly ReviewFinding[];
}

/** 被丢弃的原因。 */
export type DropReason =
  /** 纯风格 / 纯诊断类噪音 —— 直接丢弃，不抛给作者。 */
  | 'noise'
  /** 未达投票阈值 —— 单路命中不构成可发布结论。 */
  | 'below-threshold';

/** 一条被丢弃的结论 + 丢弃原因。 */
export interface DroppedFinding {
  readonly finding: TriageFinding;
  readonly reason: DropReason;
}

/** 一轮治理的统计口径。 */
export interface TriageStats {
  /** 输入的原始发现条数。 */
  readonly input: number;
  readonly published: number;
  readonly preExisting: number;
  readonly suppressed: number;
  readonly droppedNoise: number;
  readonly droppedBelowThreshold: number;
}

/** 一轮治理的完整结论。 */
export interface TriageResult {
  /** 要抛给本单作者的结论（只含 `important` / `nit`）。 */
  readonly published: readonly TriageFinding[];
  /** 既有问题（`pre-existing`）—— 单独列出，**不抛给本单作者**。 */
  readonly preExisting: readonly TriageFinding[];
  /** 上一轮已提过的结论 —— 复审不重复报告。 */
  readonly suppressed: readonly TriageFinding[];
  /** 被丢弃的结论（噪音 / 未达阈值）。 */
  readonly dropped: readonly DroppedFinding[];
  readonly stats: TriageStats;
}

/* ------------------------------------------------------------------ *
 * 治理参数
 * ------------------------------------------------------------------ */

/**
 * 既有问题在结论里的处置口径。
 *
 * - `separate`（默认）：既有问题**单列**在 `preExisting`，不进 `published` —— 不抛给本单作者；
 * - `labeled`：既有问题也进 `published`，但分类标为 `pre-existing`（供「展示但标注」型流水线用）。
 */
export type PreExistingPolicy = 'separate' | 'labeled';

/** 一轮治理的可配参数。 */
export interface TriageOptions {
  /** 投票阈值 —— 至少多少路 reviewer 命中才构成结论（默认 2）。 */
  readonly voteThreshold?: number;
  /** 行距窗口 —— 同文件同类且行距不超过该值的发现算同一条（默认 2 行）。 */
  readonly lineTolerance?: number;
  /** 本次变更的行范围；缺省表示**没有基线**（一切发现都视为本单范围内）。 */
  readonly diffHunks?: readonly DiffHunk[];
  /** 上一轮已提过的发现 —— 同指纹不重复报告。 */
  readonly previousFindings?: readonly ReviewFinding[];
  /** 噪音类别（默认 `style` + `diagnostic`）。 */
  readonly noiseCategories?: readonly ReviewCategory[];
  /** 既有问题处置口径（默认 `separate`）。 */
  readonly preExistingPolicy?: PreExistingPolicy;
}
