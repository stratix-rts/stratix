/**
 * goal 爬山循环（SAC E15 / W4）的 core 出口：分数汇总 + 状态机 + 轨迹行编解码
 * + program 级聚合状态机（W4）。
 * 全部纯函数 —— IO（落库 / 轨迹文件 / 事件）归 app 层 goal-service / program-service。
 *
 * @since SAC E15（program 聚合 @since W4）。
 */

export {
  GOAL_GATE_BASE_SCORE,
  GOAL_PENALTY_BLOCKER,
  GOAL_PENALTY_MAJOR,
  GOAL_PENALTY_MINOR,
  GOAL_REVIEW_APPROVE_BONUS,
  GOAL_SCORE_MAX,
  computeGoalScore,
  goalFindingPenalty,
  type GoalGateResult,
  type GoalReviewVerdict,
} from './score';
export {
  abortGoalRound,
  advanceGoalRound,
  decodeGoalTrailLine,
  encodeGoalTrailLine,
  type GoalRoundAction,
  type GoalRoundDecision,
  type GoalRoundInput,
  type GoalTrailLine,
} from './hill-climb';
export {
  abortProgram,
  advanceProgramRound,
  aggregateProgramScore,
  decodeProgramTrailLine,
  encodeProgramTrailLine,
  isProgramLeafClimbing,
  isProgramLeafConverged,
  normalizeProgramGoalText,
  normalizeProgramMaxRounds,
  normalizeProgramPhase,
  type ProgramAction,
  type ProgramClimbInput,
  type ProgramDecision,
  type ProgramHumanReview,
  type ProgramLeafTask,
  type ProgramState,
  type ProgramTrailLine,
} from './program-climb';
