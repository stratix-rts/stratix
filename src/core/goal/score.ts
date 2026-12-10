/**
 * 文件职责：**goal 爬山的分数汇总**（SAC E15）—— `computeGoalScore(gateResult, reviewVerdict): number`。
 * 爬山的「高度」= 门禁绿否 + 评审结论，不另造评分器：
 *   - 门禁五条全绿 = 60 分基座；一条红（required 有失败）= 0 基座，直接不采纳改写；
 *   - 评审 verdict：approve = +40；request_changes 时按 blocker / major / minor 计负
 *     （blocker -25 / major -12 / minor -3），下限 0；
 *   - 门禁红时无论评审说什么都是 0（红基座吞掉一切加分）。
 * 分数只来自既有 gate-executor 输出与 C08 verdict，本模块零 IO、零时钟、不跑任何检查。
 * 禁止事项：
 *   1. 在这里读文件 / 跑命令 / 用缺省之外的时钟 —— 汇总是纯函数，证据由调用方给；
 *   2. 造第二套「权重评分」—— GateRunSummary.score 是门禁自己的记录值，与爬山高度无关；
 *   3. 把缺评审当成 approve —— 没给 verdict 就只算门禁基座（不加分也不计负），绝不猜结论。
 *
 * @since SAC E15（goal 爬山循环）。
 */

import type { GateRunSummary } from '../pipeline/gate-executor';
import type { ReviewVerdictFinding, ReviewVerdictInput } from '../review/verdict';

/** 门禁全绿基座分（SPEC：60）。 */
export const GOAL_GATE_BASE_SCORE = 60;
/** 评审 approve 的加分（SPEC：+40）。 */
export const GOAL_REVIEW_APPROVE_BONUS = 40;
/** 满分（门禁绿 + approve）：也是收敛判据的唯一取值（见 hill-climb 的收敛条件）。 */
export const GOAL_SCORE_MAX = GOAL_GATE_BASE_SCORE + GOAL_REVIEW_APPROVE_BONUS;
/** request_changes 逐条计负：blocker。 */
export const GOAL_PENALTY_BLOCKER = 25;
/** request_changes 逐条计负：major。 */
export const GOAL_PENALTY_MAJOR = 12;
/** request_changes 逐条计负：minor。 */
export const GOAL_PENALTY_MINOR = 3;

/** 门禁结果的输入形状：只要「required 全过没有」这一个事实（传整份 GateRunSummary 也行）。 */
export type GoalGateResult = Pick<GateRunSummary, 'passed'>;

/** 评审结论的输入形状：决定 + 逐条发现（ReviewVerdict / ReviewVerdictInput 都满足）。 */
export type GoalReviewVerdict = Pick<ReviewVerdictInput, 'decision' | 'findings'>;

/** 一条发现计多少负分。 */
export function goalFindingPenalty(finding: Pick<ReviewVerdictFinding, 'severity'>): number {
  switch (finding.severity) {
    case 'blocker':
      return GOAL_PENALTY_BLOCKER;
    case 'major':
      return GOAL_PENALTY_MAJOR;
    case 'minor':
      return GOAL_PENALTY_MINOR;
  }
}

/**
 * 汇总一轮的爬山高度（0–100）：
 *   - 门禁红（或没给门禁结果 —— 没有证据按红算，fail-closed）⇒ 0；
 *   - 门禁绿：基座 60 +（approve ? +40 : request_changes ? -逐条负分 : 0），下限 0、上限 100。
 * verdict 缺省（null / undefined）= 本轮没有评审结论，只算基座 —— 收敛判据因此不可能在
 * 缺评审时命中（收敛需要满分 100 = 基座 + approve，见 hill-climb）。
 */
export function computeGoalScore(
  gateResult: GoalGateResult | null | undefined,
  reviewVerdict?: GoalReviewVerdict | null,
): number {
  if (!gateResult || gateResult.passed !== true) return 0;
  let score = GOAL_GATE_BASE_SCORE;
  if (reviewVerdict !== undefined && reviewVerdict !== null) {
    if (reviewVerdict.decision === 'approve') {
      score += GOAL_REVIEW_APPROVE_BONUS;
    } else {
      const penalties = (reviewVerdict.findings ?? []).reduce((sum, finding) => sum + goalFindingPenalty(finding), 0);
      score -= penalties;
    }
  }
  if (score < 0) return 0;
  if (score > GOAL_SCORE_MAX) return GOAL_SCORE_MAX;
  return score;
}
