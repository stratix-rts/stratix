/**
 * 文件职责：**审查发现治理的评测样本集**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   口径来源：`docs/REVIEW-PIPELINE.md` §5「事故即评测样本」——
 *   事故 / 回滚进样本集，审查规则每次改动都重打分，防止规则改动把噪音悄悄放回来。
 *
 *   样本覆盖（12 条，≥ 8 条的要求）：
 *     真实缺陷 / 纯风格噪音 / 纯诊断噪音 / 既有问题 / 复审重复 / 单路未达阈值 /
 *     important 与 nit 混排 / 相邻行合并 / 混合样本 / 阈值可配 / 既有问题去重 / 行距超窗（已知限制）。
 *
 *   样本里的文件路径是**专用夹具路径**（`src/sample/**`），不对应仓内任何真实源码 ——
 *   免得把评测结论误读成对真实模块的判断。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

import { fingerprintOf } from './fingerprint';
import type { SampleVerdict, TriageSample } from './scoring';
import type { ReviewCategory, ReviewFinding, ReviewSeverity } from './types';

/** 夹具路径：本单「改过」的文件。 */
const PRICING = 'src/sample/orders/pricing.ts';
/** 夹具路径：本单**没动**的文件（其上的发现都是既有问题）。 */
const LEGACY = 'src/sample/legacy/parser.ts';
/** 夹具路径：本单**没动**的第二个文件。 */
const CHECKOUT = 'src/sample/orders/checkout.ts';

/** 本单的基线：只动了 pricing.ts 的 40–46 行。 */
const PRICING_HUNK = [{ file: PRICING, startLine: 40, endLine: 46 }];

/** 造一条原始发现。 */
function mk(
  reviewer: string,
  file: string,
  line: number | undefined,
  category: ReviewCategory,
  message: string,
  severity?: ReviewSeverity
): ReviewFinding {
  return {
    reviewer,
    file,
    ...(line !== undefined ? { line } : {}),
    category,
    message,
    ...(severity !== undefined ? { severity } : {}),
  };
}

/** 造真值表。 */
function truth(entries: Array<[ReviewFinding, SampleVerdict]>): Record<string, SampleVerdict> {
  const table: Record<string, SampleVerdict> = {};
  for (const [finding, verdict] of entries) {
    table[fingerprintOf(finding)] = verdict;
  }
  return table;
}

/* ------------------------------------------------------------------ *
 * 样本
 * ------------------------------------------------------------------ */

const S01_DEFECT = mk('security-reviewer', PRICING, 42, 'bug', '第 42 行直接解引用可能为空的 order.total', 'critical');
const S01_DEFECT_B = mk('performance-reviewer', PRICING, 42, 'bug', '第 42 行直接解引用可能为空的 order.total');

const S02_STYLE = mk('best-practice-reviewer', PRICING, 44, 'style', '建议把 amount 改名为 orderAmount');
const S02_STYLE_B = mk('security-reviewer', PRICING, 44, 'style', '建议把 amount 改名为 orderAmount');

const S03_DIAGNOSTIC = mk('best-practice-reviewer', PRICING, 45, 'diagnostic', '疑似可能未定义的变量 total');

const S04_PRE_EXISTING = mk('security-reviewer', LEGACY, 12, 'bug', '第 12 行未校验 delimiter 长度');
const S04_PRE_EXISTING_B = mk('performance-reviewer', LEGACY, 12, 'bug', '第 12 行未校验 delimiter 长度');

const S05_DUPLICATE = mk('security-reviewer', PRICING, 44, 'bug', '第 44 行折扣计算用错币种');
const S05_DUPLICATE_B = mk('performance-reviewer', PRICING, 44, 'bug', '第 44 行折扣计算用错币种');
const S05_PREVIOUS = mk('final-reviewer', PRICING, 44, 'bug', '第 44 行折扣计算用错币种');

const S06_SINGLE = mk('best-practice-reviewer', PRICING, 43, 'maintainability', '建议抽出折扣计算函数');

const S07_IMPORTANT = mk('security-reviewer', PRICING, 41, 'security', '折扣参数未做上限校验', 'critical');
const S07_IMPORTANT_B = mk('performance-reviewer', PRICING, 41, 'security', '折扣参数未做上限校验');
const S07_NIT = mk('best-practice-reviewer', PRICING, 43, 'maintainability', '折扣计算函数过长，建议拆分');
const S07_NIT_B = mk('final-reviewer', PRICING, 43, 'maintainability', '折扣计算函数过长，建议拆分');

const S08_NEARBY = mk('security-reviewer', PRICING, 40, 'bug', '第 40 行 order.total 未做空值判断');
const S08_NEARBY_B = mk('performance-reviewer', PRICING, 41, 'bug', '第 41 行 order.total 未做空值判断');

const S09_DEFECT = mk('security-reviewer', PRICING, 45, 'bug', '第 45 行未处理空购物车');
const S09_DEFECT_B = mk('performance-reviewer', PRICING, 45, 'bug', '第 45 行未处理空购物车');
const S09_NOISE = mk('best-practice-reviewer', PRICING, 46, 'style', '命名风格与仓库不一致');
const S09_PRE_EXISTING = mk('security-reviewer', CHECKOUT, 8, 'bug', '第 8 行库存扣减未加锁');
const S09_PRE_EXISTING_B = mk('performance-reviewer', CHECKOUT, 8, 'bug', '第 8 行库存扣减未加锁');

const S10_THRESHOLD = mk('security-reviewer', PRICING, 42, 'security', '折扣未做上限校验', 'critical');

const S11_PRE_EXISTING_DUP = mk('security-reviewer', LEGACY, 12, 'bug', '第 12 行未校验 delimiter 长度');
const S11_PRE_EXISTING_DUP_B = mk('performance-reviewer', LEGACY, 12, 'bug', '第 12 行未校验 delimiter 长度');
const S11_PREVIOUS = mk('final-reviewer', LEGACY, 12, 'bug', '第 12 行未校验 delimiter 长度');

const S12_TOO_FAR = mk('security-reviewer', PRICING, 40, 'bug', '第 40 行 order.total 未做空值判断');
const S12_TOO_FAR_B = mk('performance-reviewer', PRICING, 46, 'bug', '第 46 行 order.total 未做空值判断');

/** 评测样本集（事故即评测样本的载体）。 */
export const REVIEW_TRIAGE_SAMPLES: readonly TriageSample[] = [
  {
    id: 's01-real-defect',
    title: '真实缺陷：两路 reviewer 同时命中同一处空指针',
    truth: truth([[S01_DEFECT, 'publish']]),
    findings: [S01_DEFECT, S01_DEFECT_B],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's02-style-noise',
    title: '纯风格噪音：两路命中的命名建议也直接丢弃',
    truth: truth([[S02_STYLE, 'drop']]),
    findings: [S02_STYLE, S02_STYLE_B],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's03-diagnostic-noise',
    title: '纯诊断噪音：单路「疑似未定义」不构成结论',
    truth: truth([[S03_DIAGNOSTIC, 'drop']]),
    findings: [S03_DIAGNOSTIC],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's04-pre-existing',
    title: '既有问题：落在本次新增/修改行之外，不怪本单作者',
    truth: truth([[S04_PRE_EXISTING, 'pre-existing']]),
    findings: [S04_PRE_EXISTING, S04_PRE_EXISTING_B],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's05-duplicate-of-previous-round',
    title: '复审重复：上一轮已提过的指纹不再报告',
    truth: truth([[S05_DUPLICATE, 'suppressed']]),
    findings: [S05_DUPLICATE, S05_DUPLICATE_B],
    previousFindings: [S05_PREVIOUS],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's06-single-reviewer',
    title: '单路命中：未达投票阈值不发布',
    truth: truth([[S06_SINGLE, 'drop']]),
    findings: [S06_SINGLE],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's07-important-and-nit',
    title: '重要与次要混排：一条 important + 一条 nit',
    truth: truth([
      [S07_IMPORTANT, 'publish'],
      [S07_NIT, 'publish'],
    ]),
    findings: [S07_IMPORTANT, S07_IMPORTANT_B, S07_NIT, S07_NIT_B],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's08-nearby-lines-merge',
    title: '相邻行合并：同一条缺陷被报在第 40 / 41 行，合成一条',
    truth: truth([[S08_NEARBY, 'publish']]),
    findings: [S08_NEARBY, S08_NEARBY_B],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's09-mixed',
    title: '混合样本：真实缺陷 + 风格噪音 + 既有问题',
    truth: truth([
      [S09_DEFECT, 'publish'],
      [S09_NOISE, 'drop'],
      [S09_PRE_EXISTING, 'pre-existing'],
    ]),
    findings: [S09_DEFECT, S09_DEFECT_B, S09_NOISE, S09_PRE_EXISTING, S09_PRE_EXISTING_B],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's10-configurable-threshold',
    title: '阈值可配：投票阈值降到 1 时单路 critical 缺陷也发布',
    truth: truth([[S10_THRESHOLD, 'publish']]),
    findings: [S10_THRESHOLD],
    diffHunks: PRICING_HUNK,
    options: { voteThreshold: 1 },
  },
  {
    id: 's11-pre-existing-suppressed',
    title: '既有问题且上一轮已提过：不重复列、不怪作者',
    truth: truth([[S11_PRE_EXISTING_DUP, 'suppressed']]),
    findings: [S11_PRE_EXISTING_DUP, S11_PRE_EXISTING_DUP_B],
    previousFindings: [S11_PREVIOUS],
    diffHunks: PRICING_HUNK,
  },
  {
    id: 's12-line-distance-out-of-window',
    title: '行距超窗（已知限制）：同一缺陷被报在相距 6 行处，未合并，各 1 票',
    truth: truth([
      [S12_TOO_FAR, 'drop'],
      [S12_TOO_FAR_B, 'drop'],
    ]),
    findings: [S12_TOO_FAR, S12_TOO_FAR_B],
    diffHunks: PRICING_HUNK,
  },
];
