/**
 * 文件职责：**拉取式任务结局裁决的 core 侧薄适配**（@since task-engine-extract-s1）——
 *   裁决本体已迁入 @stratix-rts/task-engine（packages/task-engine/src/worker-result.ts，逐字迁移）：
 *   持有校验（complete / fail / question 三件工具共用）/ 回合结束不算交付 / 下一份 pipeline /
 *   阻塞提问超时 / 交付门禁的返修裁决，全部是纯函数。
 * 输入 / 输出：与迁移前逐字相同（本文件只做再导出，不含任何逻辑）。
 * 禁止事项：
 *   1. 在 core 侧**另写一份裁决** —— 三件工具与回合收尾共用包内这一份，两边各判一次必然漂移；
 *   2. 改裁决语义 —— 迁包只搬家，不改错误码字符串、不改枚举成员、不改相位词。
 *
 * 消费方 import 路径不变（仍从本文件取），行为逐字不变。
 *
 * @since SAC B04（worker 协议：显式 complete / fail / question）。
 * @since task-engine-extract-s1 裁决迁入 @stratix-rts/task-engine，core 侧留薄适配。
 */

export {
  adjudicatePullTaskHolder,
  adjudicateWorkerRoundEnd,
  DEFAULT_QUESTION_TIMEOUT_MS,
  failReasonText,
  gateReworkVerdict,
  isPullQuestionTimedOut,
  isPullRoundCurrent,
  isPullTaskFailReasonCode,
  MAX_GATE_ROUNDS,
  PIPELINE_STAGE_DELIVERED,
  PIPELINE_STAGE_GATES_PASSED,
  PIPELINE_STAGE_NEEDS_COPILOT,
  PIPELINE_STAGE_QUEUED,
  pipelineAfterDelivery,
  pipelineAfterFail,
  pipelineAfterGateRework,
  pipelineAfterGatesExhausted,
  pipelineAfterGatesPassed,
  pipelineAfterQuestion,
  pipelineAfterQuestionTimeout,
  pipelineAfterRoundEnd,
  PULL_TASK_FAIL_REASON_CODES,
  QUESTION_TIMEOUT,
  WORKER_EXITED_WITHOUT_RESULT,
  WORKER_RESULT_OUTPUT_TAIL_CODE_POINTS,
  workerRoundEndOutput,
} from '@stratix-rts/task-engine';
export type {
  GatePipelineExtras,
  PullRoundIdentity,
  PullRoundTask,
  PullTaskFailReasonCode,
  PullTaskHolder,
  PullTaskHoldCode,
  PullTaskHoldVerdict,
  PullTaskNotHeldReason,
  WorkerRoundEndVerdict,
} from '@stratix-rts/task-engine';
