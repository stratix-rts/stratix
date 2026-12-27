/**
 * 文件职责：**薄 shim**（@since task-engine-extract-s2）—— 拉取式任务的认领裁决。
 *
 *   实现已原样迁入 @stratix-rts/task-engine（packages/task-engine/src/pull-claim.ts）；
 *   本文件只做**再导出**：对外导出面（名字 / 类型 / 取值）逐字不变，
 *   消费方（core/task/manager.ts、app 层派发泵、MCP 工具）的 import 路径一行未改。
 *   原文件的口径（候选排序 / 依赖过滤 / 写范围互斥 / 软预留过滤）逐字保留在包内。
 *
 *   why 判据（isPullTask）在 S1 已迁入包内（./pull-task）—— 本轮 core 侧不再私留一份，
 *   改由包内唯一出处再导出（判据单一事实源）。
 */

export {
  isInFlightTask,
  isPullTask,
  pullCandidateContextOf,
  pullCandidateExclusion,
  pullTaskTitle,
  pullWriteScopesOverlap,
  rankPullTasks,
  selectPullCandidates,
} from '@stratix-rts/task-engine';
export type {
  PullCandidateContext,
  PullCandidateExcluded,
  PullCandidateExclusion,
  // 钉死独立回执通道（@since task_1797867063521_64 引擎侧产出；m127 接线到认领失败面）
  PullCandidateUnitsPinnedExcluded,
  PullCandidateSelection,
} from '@stratix-rts/task-engine';
