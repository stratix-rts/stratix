/**
 * 文件职责：**审查发现治理的评测打分**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   口径来源：`docs/REVIEW-PIPELINE.md` §5「事故即评测样本」——
 *   事故 / 回滚进样本集，审查规则每次改动都要重打分，防止规则改动悄悄把噪音放回来。
 *
 *   三个指标：
 *     - 准确率 accuracy = TP / (TP + FP) —— **发布出去**的结论里有多少是真的；
 *     - 噪音率 noiseRate = FP / (TP + FP) —— 发布出去的结论里有多少是噪音（= 1 − accuracy）；
 *     - 漏报率 missRate  = FN / (TP + FN) —— 该报的结论里有多少没报出来。
 *
 *   计数单位是**归并后的结论组**（不是原始发现条数）——
 *   一次「同类一次修」只算一条，否则同一处缺陷被 5 路 reviewer 命中会把指标灌水。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

import { fingerprintOf } from './fingerprint';
import { triageFindings } from './triage';
import type { DiffHunk, ReviewFinding, TriageFinding, TriageOptions } from './types';

/** 样本里某条发现的**真值处置**。 */
export type SampleVerdict =
  /** 应当发布给作者。 */
  | 'publish'
  /** 不应发布（纯噪音 / 未达投票阈值）。 */
  | 'drop'
  /** 既有问题 —— 不应抛给本单作者。 */
  | 'pre-existing'
  /** 上一轮已提过 —— 复审不应重复报告。 */
  | 'suppressed';

/** 一条评测样本。 */
export interface TriageSample {
  readonly id: string;
  readonly title: string;
  /** 真值表：发现指纹 → 期望处置。 */
  readonly truth: Readonly<Record<string, SampleVerdict>>;
  /** 该样本的多路 reviewer 原始发现。 */
  readonly findings: readonly ReviewFinding[];
  /** 该样本的基线（本次新增 / 修改行范围）。 */
  readonly diffHunks?: readonly DiffHunk[];
  /** 该样本里「上一轮已提过」的发现。 */
  readonly previousFindings?: readonly ReviewFinding[];
  /** 该样本专用的治理参数覆盖（投票阈值等）。 */
  readonly options?: Partial<TriageOptions>;
}

/** 单条样本的打分。 */
export interface SampleScore {
  readonly id: string;
  readonly title: string;
  readonly published: number;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  /** 正确识别为既有问题（没抛给本单作者）的结论数。 */
  readonly preExistingCorrect: number;
  /** 泄漏：既有问题被当成结论发布出去（错怪本单作者）。 */
  readonly preExistingLeak: number;
  /** 正确抑制（上一轮已提过、这轮没重复报）的结论数。 */
  readonly suppressedCorrect: number;
  /** 泄漏：上一轮已提过的结论又被报了一遍。 */
  readonly suppressedLeak: number;
}

/** 一轮评测的总分。 */
export interface TriageScore {
  readonly samples: number;
  readonly published: number;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  /** 准确率 = TP / (TP + FP)。 */
  readonly accuracy: number;
  /** 噪音率 = FP / (TP + FP)。 */
  readonly noiseRate: number;
  /** 漏报率 = FN / (TP + FN)。 */
  readonly missRate: number;
  readonly preExistingCorrect: number;
  readonly preExistingLeak: number;
  readonly suppressedCorrect: number;
  readonly suppressedLeak: number;
  readonly perSample: readonly SampleScore[];
}

/** 一条结论覆盖到的全部指纹（组规范指纹 + 成员原始指纹）。 */
export function coveredFingerprints(finding: TriageFinding): Set<string> {
  const keys = new Set<string>([finding.fingerprint]);
  for (const source of finding.sources) {
    keys.add(fingerprintOf(source));
  }
  return keys;
}

function ratio(numerator: number, denominator: number): number {
  return denominator <= 0 ? 0 : numerator / denominator;
}

/**
 * 给一批样本打分。
 *
 *   纯函数；样本顺序不影响结果（总分只做累加）。
 */
export function scoreRules(
  samples: readonly TriageSample[],
  overrides: Partial<TriageOptions> = {}
): TriageScore {
  let published = 0;
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let preExistingCorrect = 0;
  let preExistingLeak = 0;
  let suppressedCorrect = 0;
  let suppressedLeak = 0;
  const perSample: SampleScore[] = [];

  for (const sample of samples) {
    const truthPublish = new Set<string>();
    const truthPreExisting = new Set<string>();
    const truthSuppressed = new Set<string>();
    for (const [key, verdict] of Object.entries(sample.truth)) {
      if (verdict === 'publish') truthPublish.add(key);
      else if (verdict === 'pre-existing') truthPreExisting.add(key);
      else if (verdict === 'suppressed') truthSuppressed.add(key);
    }

    const result = triageFindings(sample.findings, {
      ...overrides,
      ...sample.options,
      diffHunks: sample.diffHunks ?? overrides.diffHunks,
      previousFindings: sample.previousFindings ?? overrides.previousFindings,
    });

    const satisfied = new Set<string>();
    let sampleTp = 0;
    let sampleFp = 0;
    let samplePreCorrect = 0;
    let samplePreLeak = 0;
    let sampleSupCorrect = 0;
    let sampleSupLeak = 0;

    for (const finding of result.published) {
      const keys = coveredFingerprints(finding);
      const isTrue = [...keys].some((key) => truthPublish.has(key));
      if (isTrue) {
        sampleTp += 1;
      } else {
        sampleFp += 1;
      }
      for (const key of keys) {
        if (truthPublish.has(key)) satisfied.add(key);
      }
      if ([...keys].some((key) => truthPreExisting.has(key))) samplePreLeak += 1;
      if ([...keys].some((key) => truthSuppressed.has(key))) sampleSupLeak += 1;
    }

    for (const finding of result.preExisting) {
      const keys = coveredFingerprints(finding);
      if ([...keys].some((key) => truthPreExisting.has(key))) samplePreCorrect += 1;
    }

    for (const finding of result.suppressed) {
      const keys = coveredFingerprints(finding);
      if ([...keys].some((key) => truthSuppressed.has(key))) sampleSupCorrect += 1;
    }

    let sampleFn = 0;
    for (const key of truthPublish) {
      if (!satisfied.has(key)) sampleFn += 1;
    }

    published += result.published.length;
    truePositives += sampleTp;
    falsePositives += sampleFp;
    falseNegatives += sampleFn;
    preExistingCorrect += samplePreCorrect;
    preExistingLeak += samplePreLeak;
    suppressedCorrect += sampleSupCorrect;
    suppressedLeak += sampleSupLeak;

    perSample.push({
      id: sample.id,
      title: sample.title,
      published: result.published.length,
      truePositives: sampleTp,
      falsePositives: sampleFp,
      falseNegatives: sampleFn,
      preExistingCorrect: samplePreCorrect,
      preExistingLeak: samplePreLeak,
      suppressedCorrect: sampleSupCorrect,
      suppressedLeak: sampleSupLeak,
    });
  }

  const accuracy = ratio(truePositives, truePositives + falsePositives);
  const noiseRate = ratio(falsePositives, truePositives + falsePositives);
  const missRate = ratio(falseNegatives, truePositives + falseNegatives);

  return {
    samples: samples.length,
    published,
    truePositives,
    falsePositives,
    falseNegatives,
    accuracy,
    noiseRate,
    missRate,
    preExistingCorrect,
    preExistingLeak,
    suppressedCorrect,
    suppressedLeak,
    perSample,
  };
}
