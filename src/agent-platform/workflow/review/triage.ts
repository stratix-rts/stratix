/**
 * 文件职责：**审查发现治理主流程**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   一轮治理的固定顺序（口径见 `docs/REVIEW-TRIAGE.md` §3）：
 *     ① 投票归并：多路 reviewer 的发现按指纹聚簇（`fingerprint.ts`）；
 *     ② 噪音过滤：`style` / `diagnostic` 类**直接丢弃**，不抛给作者；
 *     ③ 投票阈值：不足阈值（默认 2 路命中）的结论**不发布**；
 *     ④ 复审去重：上一轮已提过的同一指纹**不重复报告**；
 *     ⑤ 基线判定：落在本次新增 / 修改行之外的发现判为**既有问题**，不怪本单作者；
 *     ⑥ 分类：其余结论标 `important` / `nit` 后发布。
 *
 *   全部是**纯函数**：无 IO、无全局状态，输入不变则输出不变。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

import { isWithinDiff } from './diff-scope';
import {
  aggregateFindings,
  DEFAULT_LINE_TOLERANCE,
  DEFAULT_VOTE_THRESHOLD,
  fingerprintOf,
  groupToFinding,
  isSameIssue,
} from './fingerprint';
import type {
  DroppedFinding,
  ReviewCategory,
  ReviewFinding,
  TriageClassification,
  TriageFinding,
  TriageOptions,
  TriageResult,
  TriageStats,
} from './types';

/** 默认噪音类别：纯风格（style）与纯诊断（diagnostic）。 */
export const DEFAULT_NOISE_CATEGORIES: readonly ReviewCategory[] = ['style', 'diagnostic'];

/** 默认按「重要」处理的类别（严重度未标注时用）。 */
const IMPORTANT_BY_DEFAULT: readonly ReviewCategory[] = ['bug', 'security', 'performance'];

/**
 * 分类口径（`important` / `nit`）：
 *
 *   ① 发现自带严重度时按严重度走 —— `critical` / `major` → `important`，`minor` / `nit` → `nit`；
 *   ② 没标严重度时按类别走 —— `bug` / `security` / `performance` → `important`，其余 → `nit`。
 *
 *   `pre-existing` 不在这里判 —— 它由基线判定（是否落在新增 / 修改行内）决定。
 */
export function classifyFinding(
  category: ReviewCategory,
  severity: ReviewFinding['severity'] | undefined
): Exclude<TriageClassification, 'pre-existing'> {
  if (severity === 'critical' || severity === 'major') return 'important';
  if (severity === 'minor' || severity === 'nit') return 'nit';
  return IMPORTANT_BY_DEFAULT.includes(category) ? 'important' : 'nit';
}

/** 该结论是否在上一轮已提过（同一指纹 / 同一处同一类）。 */
function isSuppressed(
  sources: readonly ReviewFinding[],
  previous: readonly ReviewFinding[],
  lineTolerance: number
): boolean {
  if (previous.length === 0) return false;
  const previousFingerprints = new Set(previous.map((finding) => fingerprintOf(finding)));
  return sources.some(
    (source) =>
      previousFingerprints.has(fingerprintOf(source)) ||
      previous.some((candidate) => isSameIssue(source, candidate, lineTolerance))
  );
}

/**
 * 跑一轮审查发现治理。
 *
 *   @param findings 多路 reviewer 交上来的原始发现。
 *   @param options  治理参数（阈值 / 基线 / 上一轮已提发现 / 噪音类别 / 既有问题处置口径）。
 */
export function triageFindings(
  findings: readonly ReviewFinding[],
  options: TriageOptions = {}
): TriageResult {
  const voteThreshold = Math.max(1, Math.trunc(options.voteThreshold ?? DEFAULT_VOTE_THRESHOLD));
  const lineTolerance = Math.max(0, options.lineTolerance ?? DEFAULT_LINE_TOLERANCE);
  const noiseCategories = new Set<ReviewCategory>(options.noiseCategories ?? DEFAULT_NOISE_CATEGORIES);
  const previous = options.previousFindings ?? [];
  const policy = options.preExistingPolicy ?? 'separate';
  const hunks = options.diffHunks;

  const groups = aggregateFindings(findings, lineTolerance);

  const published: TriageFinding[] = [];
  const preExisting: TriageFinding[] = [];
  const suppressed: TriageFinding[] = [];
  const dropped: DroppedFinding[] = [];

  for (const group of groups) {
    // ② 噪音直接丢弃：纯风格 / 纯诊断类不抛给作者。
    if (noiseCategories.has(group.category)) {
      dropped.push({
        finding: groupToFinding(group, classifyFinding(group.category, group.severity)),
        reason: 'noise',
      });
      continue;
    }

    // ③ 投票阈值：不足阈值的结论不构成可发布结论。
    if (group.votes < voteThreshold) {
      dropped.push({
        finding: groupToFinding(group, classifyFinding(group.category, group.severity)),
        reason: 'below-threshold',
      });
      continue;
    }

    // ④ 复审去重：上一轮已提过的同一指纹不重复报告。
    if (isSuppressed(group.sources, previous, lineTolerance)) {
      suppressed.push(groupToFinding(group, classifyFinding(group.category, group.severity)));
      continue;
    }

    // ⑤ 基线判定：落在本次新增 / 修改行之外的发现 = 既有问题，不怪本单作者。
    const inScope = hunks === undefined ? true : isWithinDiff(group, hunks);

    if (!inScope) {
      const finding = groupToFinding(group, 'pre-existing');
      if (policy === 'labeled') {
        published.push(finding);
      } else {
        preExisting.push(finding);
      }
      continue;
    }

    // ⑥ 分类后发布。
    published.push(groupToFinding(group, classifyFinding(group.category, group.severity)));
  }

  const stats: TriageStats = {
    input: findings.length,
    published: published.length,
    preExisting: preExisting.length,
    suppressed: suppressed.length,
    droppedNoise: dropped.filter((entry) => entry.reason === 'noise').length,
    droppedBelowThreshold: dropped.filter((entry) => entry.reason === 'below-threshold').length,
  };

  return { published, preExisting, suppressed, dropped, stats };
}
