/**
 * 文件职责：**任务事件 → 个性动作 / 口头禅的演出提示**（@since task_210_03_02）。
 *   把「这个角色声明了什么」（core/theme/personality.ts）与「此刻发生了什么」
 *   （事件相位 + 相位跳变）合成一条**演出提示**：
 *     - 该演个性动作了吗？（gestureCueFor —— 事件路；snapshotGestureCueFor —— 快照路）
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
  type PersonalityGestureEvent,
  type PersonalityGestureKind,
  type PersonalityProfile,
} from '../../core/theme/personality';
import type { TaskPhaseTransition } from '../appearance/task-animation';
import type { UnitTaskPhase } from '../appearance/unit-animation';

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

/**
 * 快照路（state 通道的任务相位跳变）要不要演个性动作。
 *
 * why 需要单独一条口径：快照路的「相位迁移结果」与事件路**不同名同义**——
 *   `TaskPhaseBoard.apply` 里 `if (!prev) return 'seeded'` ⇒ 单位从「无相位」直接变 running
 *   返回的是 **'seeded'**（不是 'entered-running'）—— 'entered-running' 只在
 *   「已有相位（failed 驻留 / completed 未过期）→ running」时出现。
 *   而远程模式（正式形态）里**没有事件路**（task.* 事件不下行到视图壳，见
 *   gateway 的 PUSHABLE_WORLD_EVENT_TYPES 白名单）⇒ 快照路是唯一的演出口径。
 *
 * 判定：
 *   - 'entered-running' → 按「started」时刻判（敬礼）；
 *   - 'entered-completed' → 按「completed」时刻判（转圈）；
 *   - 'entered-failed' → 按「failed」时刻判（挠头）；
 *   - 'seeded' 且本次相位是 'running' 且 seenBefore === true → 按「started」时刻判
 *     （该单位此前已被快照路同步过 ⇒ 客户端在场时它才接的单，这才是真实开工）；
 *   - 其余（'unchanged' / 'cleared' / 首次同步的 'seeded'）→ null —— 客户端不在场时不补演。
 *
 * 再过 gestureCueFor 的三道闸门（声明了 / 动作与时刻对应 / 确实跳变）。
 *
 * @param profile 角色的人设画像（没有这个角色 → undefined）
 * @param phase 本次落板后的单位相位
 * @param transition 相位迁移结果
 * @param seenBefore 该单位此前是否已被快照路同步过至少一次
 * @returns 该演的动作种类；不该演 → null
 */
export function snapshotGestureCueFor(
  profile: PersonalityProfile | undefined,
  phase: UnitTaskPhase,
  transition: TaskPhaseTransition,
  seenBefore: boolean,
): PersonalityGestureKind | null {
  if (!profile) return null;
  const event = snapshotGestureEventFor(phase, transition, seenBefore);
  if (event === null) return null;
  // 复用 gestureCueFor 的三道闸门（声明了 / 动作与时刻对应 / 确实跳变）：
  //   transition 归一成 'entered-running' —— gestureCueFor 只把 'unchanged' / 'cleared'
  //   当闸门，这个值一定放得过去 ⇒ 不会把三道闸门抄成两份。
  return gestureCueFor(profile, event, 'entered-running');
}

/**
 * 快照路的迁移结果 → 该按哪个任务时刻判手势（null = 不演）。
 *
 * why 单独抽一层：'seeded' 的语义只有快照路才需要「seenBefore」这把钥匙
 * （事件路里 'seeded' 就是首次落板，不需要额外信息）。
 */
function snapshotGestureEventFor(
  phase: UnitTaskPhase,
  transition: TaskPhaseTransition,
  seenBefore: boolean,
): PersonalityGestureEvent | null {
  if (transition === 'entered-running') return 'started';
  if (transition === 'entered-completed') return 'completed';
  if (transition === 'entered-failed') return 'failed';
  // 'seeded' = 该单位此前**没有相位记录**（无任务时相位会被撤掉 ⇒ 首板仍是 seeded）。
  //   此时只有「此前已被快照路同步过」（= 客户端在场）且这次是 running ⇒ 才是真实开工。
  if (transition === 'seeded' && phase === 'running' && seenBefore) return 'started';
  return null;
}
