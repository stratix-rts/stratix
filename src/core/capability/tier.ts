/**
 * 文件职责：能力档的判定（调度代码化 A0）—— 先验评测定档（`deriveTier`）+ 后验档案调档
 *   （`applyTrackRecord`）。纯函数、零 IO。
 * 输入：先验评测（某一任务族的首过率 / 越界率）、后验档案（最近若干单的结果）、阈值。
 * 输出：能力档（simple / medium / hard / unknown）。
 * 禁止事项：
 *   1. 把阈值写死在判断里 —— 阈值是入参（配置），这里只给缺省值；
 *   2. 改四条规则的次序或边界 —— 规则逐字来自 DESIGN.md §4.1 的表，`≥` / `<` 不是笔误：
 *      难档先判（三档都过线时取最高的「难」），越界率不达标的难任务首过率**不**折算成中等；
 *   3. 拿 unknown 当「比简单还低一档」—— unknown 的意思是「没评测过」，降档最多降到 simple。
 *
 * ============ 判档表（DESIGN.md §4.1；缺省阈值） ============
 *   难    难任务首过率 ≥ 60%，且越界率 < 5%
 *   中等  中任务首过率 ≥ 70%，且难任务首过率 < 60%
 *   简单  简单任务首过率 ≥ 80%，且中任务首过率 < 70%
 *   未知  没评测过；或以上三条都不满足
 *
 * 后验调档：最近 N 单里，同一难度档连败 ≥ failStreak 次 ⇒ 降一档（难 → 中等 → 简单）。
 */

import type { CompetenceTier, PriorEvidence, TaskDifficulty, TrackRecord } from './types';

/** 判档阈值（配置；下面是缺省值）。 */
export interface TierThresholds {
  /** 难任务首过率下限（难档）。 */
  readonly hardMin: number;
  /** 越界率上限（难档，取不到等号）。 */
  readonly outOfScopeMax: number;
  /** 中任务首过率下限（中等档）。 */
  readonly mediumMin: number;
  /** 简单任务首过率下限（简单档）。 */
  readonly simpleMin: number;
  /** 同一档连败多少次就降档。 */
  readonly failStreak: number;
  /** 后验档案只看最近多少单（N）。 */
  readonly windowSize: number;
}

/** 缺省阈值（DESIGN.md §4.1 的表 + §4.1 的「连着两单」+ §4.1 的「最近 20 单」）。 */
export const DEFAULT_TIER_THRESHOLDS: TierThresholds = {
  hardMin: 0.6,
  outOfScopeMax: 0.05,
  mediumMin: 0.7,
  simpleMin: 0.8,
  failStreak: 2,
  windowSize: 20,
};

/** 一个合法的比率：有限且落在 [0, 1]。 */
function isRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * 先验评测 → 能力档（DESIGN.md §4.1 的表，逐条按表判，先难后中等再简单）。
 * 没评测过（`prior` 缺席 / 首过率或越界率不是合法比率）⇒ unknown，不猜。
 */
export function deriveTier(
  prior: PriorEvidence | null | undefined,
  thresholds: TierThresholds = DEFAULT_TIER_THRESHOLDS
): CompetenceTier {
  if (!prior || !prior.firstPass) return 'unknown';
  const { simple, medium, hard } = prior.firstPass;
  if (!isRate(simple) || !isRate(medium) || !isRate(hard) || !isRate(prior.outOfScope)) return 'unknown';

  if (hard >= thresholds.hardMin && prior.outOfScope < thresholds.outOfScopeMax) return 'hard';
  if (medium >= thresholds.mediumMin && hard < thresholds.hardMin) return 'medium';
  if (simple >= thresholds.simpleMin && medium < thresholds.mediumMin) return 'simple';
  return 'unknown';
}

/** 降一档：难 → 中等 → 简单；简单已是底，不再降（unknown 同理，见文件头禁止事项 3）。 */
const DEMOTED_TIER: Readonly<Record<CompetenceTier, CompetenceTier>> = {
  hard: 'medium',
  medium: 'simple',
  simple: 'simple',
  unknown: 'unknown',
};

/**
 * 后验档案 → 调档：最近 N 单（N = `thresholds.windowSize`）里，**同一难度档**连败达到
 * `failStreak` 次 ⇒ 在 `tier` 的基础上降一档；否则原档不动。
 *
 * 「同一档连败」的数法：从最新一单往回数，数到第一单通过的、或难度档变了的那一单为止 ——
 * 中等、简单交替失败不算同一档连败（DESIGN.md §4.1：「连着两单中等任务没过，它的中等档就摘掉」）。
 * 档案缺席 / 空 / 窗口为 0 ⇒ 原档不动。
 */
export function applyTrackRecord(
  tier: CompetenceTier,
  record: TrackRecord | null | undefined,
  thresholds: TierThresholds = DEFAULT_TIER_THRESHOLDS
): CompetenceTier {
  if (!record || !Array.isArray(record.outcomes) || record.outcomes.length === 0) return tier;
  const size = Math.floor(thresholds.windowSize);
  if (!(size > 0)) return tier;
  const recent = record.outcomes.slice(-size);

  let streak = 0;
  let difficulty: string | null = null;
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const outcome = recent[index];
    if (!outcome || outcome.passed !== false) break;
    if (difficulty === null) {
      difficulty = outcome.difficulty;
    } else if (outcome.difficulty !== difficulty) {
      break;
    }
    streak += 1;
  }
  return streak >= thresholds.failStreak ? DEMOTED_TIER[tier] : tier;
}

/** 档位由低到高的次序（`unknown` 不在其中 —— 它不是「更低的档」，是「没评过」）。 */
const TIER_RANK: Readonly<Record<Exclude<CompetenceTier, 'unknown'>, number>> = {
  simple: 0,
  medium: 1,
  hard: 2,
};

/** 一个任务族要做的任务，这个档位够不够得着（难只要 hard；中等要 medium 或 hard；简单谁都能领）。 */
export function tierCovers(tier: CompetenceTier, difficulty: TaskDifficulty): boolean {
  if (tier === 'unknown') return difficulty === 'simple';
  return TIER_RANK[tier] >= TIER_RANK[difficulty];
}
