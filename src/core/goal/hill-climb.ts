/**
 * 文件职责：**goal 爬山循环的状态机**（SAC E15）—— 一轮打分怎么变成 goal 的下一步。
 * 纯模块：输入上一轮结束时的 goal 状态 + 本轮分数 +（可选）提议的下一版 goal 文本，
 * 输出一个决策（accept / reject-keep / converged / stalled / aborted）与迁移后的 goal 状态。
 * 不写库、不写轨迹文件、不发事件 —— 那些是 app 层 goal-service 的活，这里只裁决。
 *
 * 决策的优先序（从上往下第一个命中的生效）：
 *   1. **converged**：score 达到满分（GOAL_SCORE_MAX = 门禁绿基座 60 + 评审 approve 40）。
 *      score===100 与「门禁全绿且 verdict=approve」一一对应：computeGoalScore 是唯一能
 *      产出 100 的路径（request_changes 至多 60-3=57，红门禁恒 0），所以纯分数判据不漏不假。
 *      收敛不采纳提议 —— 合同已经达成，再改写 goal 没有意义（「agent 不能既爬山又改山」）。
 *   2. **stalled**：轮次触顶（completedRound >= maxRounds）且未收敛 —— 如实上报，不假装收敛。
 *      触顶轮**不采纳**提议（终局轮的采纳没有后续爬山可用），bestScore 照记（历史事实）。
 *   3. **accept**：有提议（非空白）且严格更优（score > 0 且 score > 现有 bestScore）——
 *      爬山法本义：只有严格更高才挪。平分或更差一律 keep；score=0（门禁红）永不采纳
 *      （SPEC：一条红 = 0 基座，直接不采纳改写）。采纳时 version+1、bestScore 记本轮分。
 *   4. **reject-keep**：其余一切 —— 保留 goal 原文，round+1，bestScore 取历史最优。
 *   aborted 不由本函数产出：它是外部取消（stratix goal abort），走 abortGoalRound。
 *
 * 禁止事项：
 *   1. 在这里写任何状态 / 文件 —— 纯裁决，副作用归调用方；
 *   2. 新增任务相位 —— goal.phase 的词表（GOAL_PHASES）与任务相位（TaskStatus）是两套，
 *      本模块只改 goal.phase，绝不碰 task.status；
 *   3. 接受无界输入 —— 提议文本按码点预算截断（MAX_GOAL_TEXT_LEN），分数出界的按界内算。
 *
 * @since SAC E15（goal 爬山循环）。
 */

import {
  DEFAULT_GOAL_MAX_ROUNDS,
  MAX_GOAL_TEXT_LEN,
  type GoalPhase,
  type TaskGoal,
} from '@stratix-rts/task-engine';

import { GOAL_SCORE_MAX } from './score';

/** 一轮爬山的输入：上轮结束时的 goal 状态、本轮打分、（可选）提议的下一版 goal 文本。 */
export interface GoalRoundInput {
  /** 上轮结束时的 goal 状态。 */
  readonly goal: TaskGoal;
  /** 本轮打分（0–100；出界值按界内算）。 */
  readonly score: number;
  /** worker/评审/副驾提议的下一版 goal 文本（可空；空白视同没有提议）。 */
  readonly proposedText?: string;
}

/** 一轮爬山的决策：动作 + 迁移后的 goal 状态（next 恒为新对象，绝不原地改）。 */
export type GoalRoundDecision =
  | { readonly action: 'accept'; readonly next: TaskGoal }
  | { readonly action: 'reject-keep'; readonly next: TaskGoal }
  | { readonly action: 'converged'; readonly next: TaskGoal }
  | { readonly action: 'stalled'; readonly next: TaskGoal }
  | { readonly action: 'aborted'; readonly next: TaskGoal };

/** 一轮的裁决动作词（日志 / 事件 / 回执里的 action 字段）。 */
export type GoalRoundAction = GoalRoundDecision['action'];

/** 一轮的轨迹行（jsonl 一行一份）：round / goalVersion / score / verdict / accepted / at。 */
export interface GoalTrailLine {
  /** 本轮完成后的轮次（从 1 起）。 */
  readonly round: number;
  /** 本轮结束时 goal 的版本号（采纳则 +1，其余不变）。 */
  readonly goalVersion: number;
  /** 本轮分数（0–100）。 */
  readonly score: number;
  /** 评审结论（approve / request_changes；本轮没有评审结论 = null）。 */
  readonly verdict: string | null;
  /** 是否采纳了改写。 */
  readonly accepted: boolean;
  /** 本轮结束时刻（毫秒）。 */
  readonly at: number;
}

/** 轨迹行 → jsonl 一行（不含换行符；字段按 GoalTrailLine 声明序固定，消费方可按位读）。 */
export function encodeGoalTrailLine(line: GoalTrailLine): string {
  return JSON.stringify({
    round: line.round,
    goalVersion: line.goalVersion,
    score: line.score,
    verdict: line.verdict,
    accepted: line.accepted,
    at: line.at,
  });
}

/** jsonl 一行 → 轨迹行；形状不对（缺字段 / 类型不符）回 null，读口不抛。 */
export function decodeGoalTrailLine(raw: string): GoalTrailLine | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const source = parsed as Record<string, unknown>;
  if (typeof source.round !== 'number' || !Number.isInteger(source.round)) return null;
  if (typeof source.goalVersion !== 'number' || !Number.isInteger(source.goalVersion)) return null;
  if (typeof source.score !== 'number' || !Number.isFinite(source.score)) return null;
  if (source.verdict !== null && typeof source.verdict !== 'string') return null;
  if (typeof source.accepted !== 'boolean') return null;
  if (typeof source.at !== 'number' || !Number.isFinite(source.at)) return null;
  return {
    round: source.round,
    goalVersion: source.goalVersion,
    score: source.score,
    verdict: source.verdict,
    accepted: source.accepted,
    at: source.at,
  };
}

/** 提议文本归一：非字符串 / trim 后为空 ⇒ 没有提议；超预算按码点截尾（不切坏代理对）。 */
function normalizeProposal(proposedText: string | undefined): string | null {
  if (typeof proposedText !== 'string') return null;
  const trimmed = proposedText.trim();
  if (trimmed.length === 0) return null;
  const points = Array.from(trimmed);
  return points.length <= MAX_GOAL_TEXT_LEN ? trimmed : points.slice(0, MAX_GOAL_TEXT_LEN).join('');
}

/** 分数归一：非有限数按 0（没有可信的分数 = 红基座口径，fail-closed）；出界夹回 0..100。 */
function normalizeScore(score: number): number {
  if (typeof score !== 'number' || !Number.isFinite(score)) return 0;
  if (score < 0) return 0;
  if (score > GOAL_SCORE_MAX) return GOAL_SCORE_MAX;
  return score;
}

/**
 * 推进一轮爬山（见文件头的优先序）。phase 非 climbing 时是**无操作**的 reject-keep
 * （终态 goal 不再爬 —— 服务层本就不该对终态 goal 调它，这里兜底保证纯函数全输入有定义）。
 */
export function advanceGoalRound(input: GoalRoundInput): GoalRoundDecision {
  const goal = input.goal;
  if (goal.phase !== 'climbing') {
    return { action: 'reject-keep', next: goal };
  }
  const score = normalizeScore(input.score);
  const proposal = normalizeProposal(input.proposedText);
  const completedRound = goal.round + 1;
  const bestScore = goal.bestScore === null ? score : Math.max(goal.bestScore, score);

  // 1. 收敛：满分 = 门禁全绿 + 评审 approve（等价判据的论证见文件头）。
  if (score >= GOAL_SCORE_MAX) {
    return {
      action: 'converged',
      next: { ...goal, phase: 'converged', round: completedRound, bestScore },
    };
  }
  // 2. 触顶：轮次用尽还没收敛 —— 如实上报（触顶轮不采纳，bestScore 照记）。
  const maxRounds = Number.isInteger(goal.maxRounds) && goal.maxRounds > 0 ? goal.maxRounds : DEFAULT_GOAL_MAX_ROUNDS;
  if (completedRound >= maxRounds) {
    return {
      action: 'stalled',
      next: { ...goal, phase: 'stalled', round: completedRound, bestScore },
    };
  }
  // 3. 采纳：有提议 + 严格更优（score > 0 且 > 现有 bestScore；null bestScore 按 0 起算
  //    —— 红门禁的 0 分永远够不着采纳线，与 SPEC「一条红直接不采纳」同一口径）。
  const incumbentBest = goal.bestScore ?? 0;
  if (proposal !== null && score > 0 && score > incumbentBest) {
    return {
      action: 'accept',
      next: {
        ...goal,
        text: proposal,
        version: goal.version + 1,
        phase: 'climbing',
        round: completedRound,
        bestScore: score,
      },
    };
  }
  // 4. 其余一切：保留原文，只推轮次与 bestScore。
  return {
    action: 'reject-keep',
    next: { ...goal, phase: 'climbing', round: completedRound, bestScore },
  };
}

/** 外部取消（stratix goal abort）：置 aborted，其余字段原样保留。 */
export function abortGoalRound(goal: TaskGoal): Extract<GoalRoundDecision, { action: 'aborted' }> {
  return { action: 'aborted', next: { ...goal, phase: 'aborted' satisfies GoalPhase } };
}
