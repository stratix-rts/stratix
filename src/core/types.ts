/**
 * 文件职责：世界层(world) 与 HUD 层(hud) 之间全部通信类型的兼容契约面。
 *   来源：docs/REFACTOR_PLAN_V3.md §5「总线契约草案」（V3.1 冻结版）。
 *   task / mission 域类型与常量由 @stratix/task-engine 持有，此处原样再导出。
 * 输入：无（纯类型 + 冻结常量）。
 * 输出：WorldState（core → 两层广播）、HudCommand（hud → core）、WorldEvent（world → core）。
 * 禁止事项：
 *   1. 引入 IO 或运行时层依赖 —— 只允许再导出纯任务域包；
 *   2. 出现 any —— 契约类型必须可静态穷尽，any 会让调用方绕过总线铁律（编译期即失效）；
 *   3. 引用 Phaser / DOM / Vue 类型 —— 形状类型（Point/Bounds）在本文件自定义；
 *   4. 写业务逻辑或状态机 —— task/mission 状态机在 @stratix/task-engine，本文件只描述"长什么样"。
 *
 * 通信铁律（P3）：
 *   hud → core  只允许 HudCommand；world → core 只允许 WorldEvent；core → 两层 只广播 WorldState。
 *   任何 hud ↔ world 的直接调用都是架构违规。
 *
 * 版本约定：新增字段走 `@since v3.x` 注释，不改已有字段语义，保证 world/hud 两层可并行开发。
 */

import type {
  CharacterTask,
  ConfirmDecision,
  MissionBrief,
  MissionDecompositionSpec,
  MissionPriority,
  MissionView,
  ProjectInstanceId,
  TaskWorkspaceSpec,
  // task-214 契约增补⑤：成果物清单（正式契约字段）。
  TaskArtifacts,
  // SAC A1：task.assign 的拉取式入队字段（形状与词表由 @stratix/task-engine 持有）。
  TaskDifficulty,
  TaskFamily,
  TaskLabels,
  TaskPipeline,
  TaskRisk,
  TaskSource,
  TaskSpec,
  // 相位词表（站位投影的 phase 字段用它；@since mission_1796651148231_9）。
  TaskStatus,
} from '@stratix/task-engine';

/**
 * M1-a 兼容 shim：本文件的全部契约面已抽到 @stratix/contracts（拷贝语义副本），
 * 这里原样再导出，hud / world / gateway / 测试的旧 import 路径不受影响。
 * 显式再导出逐名保留：显式导出优先于 export *，保证导出面与原文件完全一致（零行为变化）。
 */
export * from '@stratix/contracts';

export {
  DEFAULT_MISSION_PRIORITY,
  DEFAULT_MISSION_WIP_LIMIT,
  MAX_MISSION_DEPENDENCIES,
  MISSION_PRIORITIES,
} from '@stratix/task-engine';
export type {
  CharacterTask,
  TaskDeliveryContract,
  TaskWorkspaceSpec,
} from '@stratix/task-engine';
export type {
  TaskArtifactFile,
  TaskArtifacts,
  TaskTimelineEntry,
  TaskTimelineEventType,
} from '@stratix/task-engine';
export {
  DEFAULT_TASK_KIND,
  EMPTY_TASK_ARTIFACTS,
  TASK_TIMELINE_EVENT_TYPES,
  isTaskTimelineEventType,
  resolveTaskKind,
  taskTimelineDay,
} from '@stratix/task-engine';
export {
  DEFAULT_CLAIM_LEASE_MS,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  TASK_DIFFICULTIES,
  TASK_FAMILIES,
  TASK_RISKS,
} from '@stratix/task-engine';
export type {
  TaskClaim,
  TaskDifficulty,
  TaskFamily,
  TaskLabels,
  TaskPipeline,
  TaskRisk,
  TaskSource,
  TaskSpec,
} from '@stratix/task-engine';
export {
  DEFAULT_GOAL_MAX_ROUNDS,
  GOAL_PHASES,
  MAX_GOAL_RATIONALE_LEN,
  MAX_GOAL_ROUNDS,
  MAX_GOAL_TEXT_LEN,
  isGoalPhase,
} from '@stratix/task-engine';
export { MAX_SELECTION_SIZE } from '@stratix/task-engine';
export { MAX_MISSION_CHECKPOINTS } from '@stratix/task-engine';
export type { MissionPriority } from '@stratix/task-engine';
export { MAX_TASK_SUMMARY_LEN } from '@stratix/task-engine';
export type { MissionPhase } from '@stratix/task-engine';
export type { MissionBrief } from '@stratix/task-engine';
export type { MissionCheckpoint } from '@stratix/task-engine';
export type { ConfirmDecision, MissionView } from '@stratix/task-engine';
export type { MissionDecompositionSpec } from '@stratix/task-engine';
export type { MissionDecompositionRecord } from '@stratix/task-engine';
export { MAX_DECOMPOSITION_CHILDREN } from '@stratix/task-engine';
export type { TaskStatus };
export { MAX_TASK_PLAN_LEN } from '@stratix/task-engine';
export type { GoalPhase, TaskGoal } from '@stratix/task-engine';
export { LINK_STATES, isLinkState } from '@stratix/task-engine';
export type { LinkState, TaskLinkRecord } from '@stratix/task-engine';
export type { ProjectInstanceId } from '@stratix/task-engine';
export { DEFAULT_INSTANCE_ID } from '@stratix/task-engine';
