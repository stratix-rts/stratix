/**
 * 文件职责：**回放投影口**（@since mission_1796651148231_9）—— hud 侧消费「站位投影」的形状。
 *
 * ============ 为什么 hud 需要这张口 ============
 *   回放化身该站在哪，答案在**投影**里（world/objects/pose-projection）：
 *   手动摆位压过设施锚点、锚点压过基地待命位 —— 一份算法、一个真相。
 *   但 hud **不许** import world（LAW-1：hud ↔ world 不互相依赖，见本文件末的 why）。
 *   ⇒ 做法与本仓既有的端口口径一致（如 app/services/day-replay.ts 与 hud 的 DayReplayPort
 *     「结构同形」）：hud 声明**形状**，组合根把 world 的实现接进来。
 *
 * ============ 为什么不把形状写两份 ============
 *   投影产物的形状住在 core/types（UnitPose / CharacterPose / ReplayPoseSnapshot /
 *   ReplaySampleFrame）—— 那是跨层契约的唯一事实源。
 *   本文件只声明**方法签名**（要什么、给什么），不重定义任何载荷形状。
 *
 * why 不 import core/bus：投影口是**注入**进来的（组合根接），控制器零总线依赖，可单测直打。
 * why 不 import world / phaser / app：铁律：hud 只认识 core。
 *
 * @since mission_1796651148231_9。
 */

import type { ReplayBeat, ReplayPoseSnapshot, ReplaySampleFrame } from '../../../core/types';

/**
 * 回放投影口（组合根注入；缺省 = 不接 ⇒ 控制器照旧按条目逐拍演）。
 *
 * why 可选：单测直打控制器时不必接线；未接线的组合根也照常能回放（走稳定槽位落位）。
 */
export interface ReplayProjectionPort {
  /**
   * **整图快照**：某一刻谁在哪、在干什么（worldAt(t) 的投影结果）。
   *
   * @param at 那一刻（真实时刻，ms）。
   * @param beats 当天的节拍集（投影只认「谁 / 做了什么 / 什么时候」）。
   */
  worldAt(at: number, beats: readonly ReplayBeat[]): ReplayPoseSnapshot;
  /**
   * **60 秒采样**：把窗口切成 60 秒一格，逐格取一帧，**跳过与前一帧全同的帧**。
   *
   * @param beats 当天的节拍集。
   * @param from 窗口起点（ms）。
   * @param to 窗口终点（ms）。
   */
  sample60s(
    beats: readonly ReplayBeat[],
    from: number,
    to: number
  ): readonly ReplaySampleFrame[];
}
