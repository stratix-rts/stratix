/**
 * 文件职责：**审查发现治理模块的公开出口**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   模块说明见 `docs/REVIEW-TRIAGE.md`；术语口径见 `docs/UBIQUITOUS-LANGUAGE.md`。
 *   本模块全部是**纯函数** —— 输入发现与治理参数，输出可发布的结论 / 既有问题清单 / 评测打分。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

export {
  DEFAULT_LINE_TOLERANCE,
  DEFAULT_VOTE_THRESHOLD,
  aggregateFindings,
  fingerprintOf,
  findingRange,
  groupToFinding,
  isSameIssue,
  normalizePath,
} from './fingerprint';
export type { FindingGroup } from './fingerprint';

export { hunksOfFile, isWithinDiff, parseDiffHunks, scopeToDiff } from './diff-scope';
export type { DiffLocatable } from './diff-scope';

export { DEFAULT_NOISE_CATEGORIES, classifyFinding, triageFindings } from './triage';

export { coveredFingerprints, scoreRules } from './scoring';
export type { SampleScore, SampleVerdict, TriageSample, TriageScore } from './scoring';

export { REVIEW_TRIAGE_SAMPLES } from './samples';

export type {
  DiffHunk,
  DropReason,
  DroppedFinding,
  PreExistingPolicy,
  ReviewCategory,
  ReviewFinding,
  ReviewSeverity,
  TriageClassification,
  TriageFinding,
  TriageOptions,
  TriageResult,
  TriageStats,
} from './types';
