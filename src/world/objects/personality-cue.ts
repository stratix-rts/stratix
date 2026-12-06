/**
 * 文件职责：**任务事件 → 个性动作 / 口头禅的演出提示**（@since task_210_03_02）。
 *   把「这个角色声明了什么」（core/theme/personality.ts）与「此刻发生了什么」
 *   （事件相位 + 相位跳变）合成一条**演出提示**：
 *     - 该演个性动作了吗？（gestureCueFor）
 *     - 完工时该说哪句？（completionLineFor）
 *
 * 输入：人设画像 + 事件相位（TaskFxPhase）+ 相位迁移结果（TaskPhaseTransition）。
 * 输出：动作种类 / 台词 / null（不演、不说）。
 * 禁止事项：
 *   1. import phaser —— 本模块是零 IO 纯函数（node 单测直接引）；
 *   2. import hud / app / vue / legacy(stratix-rts) —— 铁律：world 只认识 core；
 *   3. 在这里排「演什么」的表现细节（时长 / 曲线 / 幅度）—— 那是 appearance/unit-animation.ts
 *      的活；本模块只回答「演不演、演哪个、说什么」。
 *
 * ★ 为什么「事件路」与「快照路」要靠 transition 区分：
 *   同一个任务完成会从两条路各来一次（world 通道的 task.completed 事件 + state 通道的
 *   任务快照）。没有 transition 这道闸门 ⇒ 转圈演两遍。
 *   transition 为 'unchanged'（这单已经演过）/'cleared'（相位被撤）⇒ 不演。
 */

import {
  PERSONALITY_GESTURE_EVENTS,
  type PersonalityGestureKind,
  type PersonalityProfile,
} from '../../core/theme/personality';
import type { TaskPhaseTransition } from '../appearance/task-animation';

import type { TaskFxPhase } from './task-fx';

/**
 * 这次任务事件要不要演个性动作。
 *
 * 规则（三道闸门全过才演）：
 *   ① 角色声明了动作（profile 存在且 gesture 非 null）；
 *   ② 这个动作的上演时刻就是当前事件相位（PERSONALITY_GESTURE_EVENTS）；
 *   ③ 相位确实发生了跳变（'unchanged' / 'cleared' 不演 —— 同一事件被两路各送一次时只演一次）。
 *
 * @param profile 角色的人设画像（没有这个角色 → undefined）
 * @param phase 事件相位
 * @param transition 相位迁移结果
 * @returns 该演的动作种类；不该演 → null
 */
export function gestureCueFor(
  profile: PersonalityProfile | undefined,
  phase: TaskFxPhase,
  transition: TaskPhaseTransition
): PersonalityGestureKind | null {
  if (!profile) return null;
  const kind = profile.gesture;
  if (kind === null) return null;
  // 动作与事件相位一一对应（敬礼=开工 / 转圈=完工 / 挠头=搞砸）——
  // 相位对不上（如 'awaiting_approval'）⇒ 不是这个动作的上演时刻。
  if (PERSONALITY_GESTURE_EVENTS[kind] !== phase) return null;
  if (transition === 'unchanged' || transition === 'cleared') return null;
  return kind;
}

/**
 * 完工时该说哪句口头禅。
 *
 * 口径：没声明口头禅 → null（调用方回落通用事件池文案，见 core/theme/bubble-copy.ts）；
 *   声明了 → 原句返回（调用方走「显式文案气泡」，不走句池抽取）。
 *
 * @param profile 角色的人设画像（没有这个角色 → undefined）
 * @returns 口头禅原文；没有 → null
 */
export function completionLineFor(profile: PersonalityProfile | undefined): string | null {
  if (!profile) return null;
  return profile.catchphrase ?? null;
}
