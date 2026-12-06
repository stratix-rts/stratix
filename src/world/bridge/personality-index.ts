/**
 * 文件职责：**角色档案 → 个性档案索引**（@since task_210_03_02，DEMO-MODE §2「角色个性」）。
 *   state.characters（core 广播的角色档案全表）→ 按角色 id 索引的「人设画像」
 *   （口头禅 + 个性动作），供桥接层转发给战场（BattlefieldScene）。
 *
 * 输入：WorldState 的 characters 一片（只读）。
 * 输出：ReadonlyMap<characterId, PersonalityProfile> + 两份索引的等价判定。
 * 禁止事项：
 *   1. import phaser / hud / vue —— 本模块是零 IO 的纯函数（node 单测直接引）；
 *   2. 缓存 / 持有 WorldState —— 本模块只算一份**投影**，不持有状态；
 *   3. 抛异常 —— 单条档案解析失败按「空档案」处理（一条坏数据不该掀翻整场演出）；
 *   4. 抄第二份人设语义 —— 解析口径全在 core/theme/personality.ts（唯一事实源）。
 *
 * ★ 为什么索引只收「声明了口头禅或动作」的角色：
 *   没声明的角色在战场侧的表现与「有档案但两个字段都空」完全一样（不冒泡、不演动作），
 *   放进索引只会让每次广播都多带一份无用数据，也让「这份索引变没变」的判定变 noisy。
 *   只收有声明的 ⇒ 索引的键集合本身就是「谁有个性」的答案。
 */

import {
  EMPTY_PERSONALITY,
  resolvePersonality,
  type PersonalityProfile,
} from '../../core/theme/personality';
import type { WorldState } from '../../core/types';

/**
 * state.characters → 按角色 id 的个性档案索引。
 *
 * 口径：
 *   - `characters` 缺省 / 空数组 → 空索引（不抛错）；
 *   - 单条角色解析失败 → 当作空档案（不放进索引）；
 *   - 只收**至少声明了一样**（口头禅或个性动作）的角色；
 *   - 同一角色 id 重复出现 → 后者覆盖前者（与 core 的「全量广播」口径一致：同 id 视为同一角色）。
 *
 * @param state 世界状态（只取 characters 一片）
 * @returns 角色 id → 人设画像（只读视图）
 */
export function personalityIndex(
  state: Pick<WorldState, 'characters'>
): ReadonlyMap<string, PersonalityProfile> {
  const index = new Map<string, PersonalityProfile>();
  const characters = state?.characters;
  if (!Array.isArray(characters)) return index;

  for (const character of characters) {
    if (!character || typeof character.id !== 'string' || character.id.length === 0) continue;
    let profile: PersonalityProfile;
    try {
      profile = resolvePersonality(character.persona);
    } catch {
      // 单条坏数据不该掀翻整场演出（core 的解析层承诺不抛错，这里只做兜底）。
      profile = EMPTY_PERSONALITY;
    }
    // 两样都没声明 ⇒ 这个角色没有个性，不进索引（见文件头）。
    if (profile.catchphrase === null && profile.gesture === null) continue;
    index.set(character.id, profile);
  }

  return index;
}

/**
 * 两份索引是否等价：键集合相同，且每个角色的口头禅与个性动作都相同。
 *
 * why 需要它：state 通道**每次广播**都会走 applyState ⇒ 若每次都把索引重发给场景，
 *   场景就得每次重新对账（表现层做无用功，且弹幕多的场景会被无谓的写放大淹没）。
 *   用它做「变了才转发」的闸门 ⇒ 只有真正的人设变更才惊动场景。
 *
 * @param a 上一份索引
 * @param b 这一份索引
 * @returns 是否等价
 */
export function samePersonalityIndex(
  a: ReadonlyMap<string, PersonalityProfile>,
  b: ReadonlyMap<string, PersonalityProfile>
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [id, left] of a) {
    const right = b.get(id);
    if (!right) return false;
    if (left.catchphrase !== right.catchphrase) return false;
    if (left.gesture !== right.gesture) return false;
  }
  return true;
}
