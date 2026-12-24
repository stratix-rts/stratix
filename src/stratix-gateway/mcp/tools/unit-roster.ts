/**
 * 文件职责：**战场单位 id 的入参解析**（`stratix_mission_create` 与 `stratix_mission_update`
 *   的 units 共用这一份口径）—— 角色 id（character_ 前缀）→ 战场单位 id 的**确定性映射**，
 *   以及解析不到就**明确拒绝**。
 *
 * why 有这个文件（mission_1797351184284_76 · 2026-12-15 23:2x 实证，踩了两次）：
 *   ① units 传对象数组 ⇒ schema 拒，但错误 hint 只说"必须是字符串"，不说要
 *      **unit_character_ 前缀的战场单位 id** ⇒ 派单方不知道该去哪儿查；
 *   ② units 传**角色 id**（character_ 前缀）⇒ **不报错、静默落 draft**（名册里没有 units 指派，
 *      MCP confirm 认不了 draft）⇒ 只能整单 cancel 重立，白烧一轮调用。
 *
 * 解析口径（四条，顺序即优先级）：
 *   ① 名册里真实存在的单位 id ⇒ 原样当战场单位用（不改名、不猜、不纠错）；
 *   ② **character_ 前缀** ⇒ 当角色 id 解析：名册里能确定性解析到**唯一**角色 ⇒ 映射成它的
 *      战场单位（unit_character_<同一尾号>）并留映射说明；**解析不到 / 匹配到多个 ⇒ 明确拒绝**
 *      并列出候选 id（不再静默落 draft）；
 *   ③ **unit_ 前缀** ⇒ 当战场单位 id 用（战场上没有的按既有口径由 core 静默剔除、
 *      在 dropped_units 里报数 —— 那条既有语义本单不改）；
 *   ④ 其它形状 ⇒ **明确拒绝**（形状不对就说清楚，不静默丢）。
 *
 * @since task_1798080315930_23：`stratix_mission_update` 的 `units`（改指派名单）**共用本份解析**
 *   （角色 id 映射 / 形状拒绝的口径同一份，不另抄一份）。唯一的差别在**存在性校验**：
 *   建单由 core 对账剔未知单位（报 `dropped_units`），改名单在工具层**直接拒收**
 *   （`invalid_arguments`）—— 改名单是合同动作，静默剔人等于派错车道。判定在调用方
 *   （`tools/mission.ts` 的 `readUnitsPatch`），本文件仍只做**入参解析**。
 *
 * 禁止事项：
 *   1. 不猜 id —— 映射只在"唯一命中"时发生，猜错一次就是一条编错人的单；
 *   2. 不改 core 的对账口径（"剔不存在的单位"仍只有 reconcileAssignedUnits 那一份）；
 *   3. 不在本文件里判「能不能改名单」（相位闸归 tools/mission.ts）—— 本文件只管**怎么解析**；
 *   4. 不在这里建单 / 改单 —— 本文件只做**入参解析**，零副作用（不建档、不发命令）。
 */

import type { CharacterView, UnitView, WorldState } from '../../../core/types';
import { McpToolError } from '../envelope';

/** 战场单位 id 前缀（core 的角色→单位投影：`unit_<角色 id>`）。 */
export const UNIT_ID_PREFIX = 'unit_';

/** 角色 id 前缀（core 建角色时生成：`character_<时间戳>_<序号>`）。 */
export const CHARACTER_ID_PREFIX = 'character_';

/**
 * 战场单位 id 在本部署里的**活前缀**（`unit_character_`）。
 * why 单列一份：现场的角色 id 都是 character_ 前缀 ⇒ 战场单位 id 就是 unit_character_ 前缀；
 *   错误文案要指名它（派单方照着这个前缀去 stratix_registry 里找），但**判定**不拿它当唯一口径
 *   （仓库里还有 unit_<其它角色 id 形态>的单位，见解析口径 ① / ③）。
 */
export const LIVE_UNIT_ID_PREFIX = `${UNIT_ID_PREFIX}${CHARACTER_ID_PREFIX}`;

/** 拒绝时列出的候选 id 条数上限（名册可能几十个角色；列太多把错误信封撑大）。 */
export const MAX_UNIT_CANDIDATES = 10;

/** 一条映射说明（回执里的审计说明：调用方给了什么、映射成了什么、对应哪个角色）。 */
export interface UnitMapping {
  /** 调用方给的角色 id。 */
  readonly from: string;
  /** 映射出来的战场单位 id（unit_character_<同一尾号>）。 */
  readonly to: string;
  /** 命中的角色 id。 */
  readonly character_id: string;
  /** 角色名（名册里没有名字就是 null —— 不编造）。 */
  readonly character_name: string | null;
}

/** units 入参解析结果。 */
export interface ResolvedUnits {
  /** 解析后的战场单位 id 名单（可直接进 mission.create 的 unitIds）。 */
  readonly unitIds: readonly string[];
  /** 角色 id → 战场单位 id 的映射说明（没有映射就是空数组）。 */
  readonly mapped: readonly UnitMapping[];
}

/** 角色解析的三种结局。 */
type CharacterResolution =
  | { readonly kind: 'unique'; readonly character: CharacterView }
  | { readonly kind: 'none'; readonly candidates: readonly string[] }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly string[] };

/**
 * 解析 units 入参 ⇒ 战场单位 id 名单（角色 id 自动映射；不像单位 id 的条目明确拒绝）。
 *
 * @param state 当前世界态（名册 = characters + units，与 stratix_registry 读的是同一份）。
 * @param requested 调用方给的原始名单（已由 args 读取器保证：每项都是非空字符串）。
 * @throws McpToolError('invalid_arguments') —— 形状不像单位 id / 角色 id 解析不到 / 匹配到多个 /
 *   角色在名册但没有对应的战场单位。**失败零副作用**（不建档、不发命令）。
 */
export function resolveUnitsArgument(
  state: WorldState,
  requested: readonly string[]
): ResolvedUnits {
  const unitIds: string[] = [];
  const mapped: UnitMapping[] = [];

  requested.forEach((raw, index) => {
    const token = raw.trim();

    // ① 名册里真实存在的单位 id ⇒ 原样用（这一层最先判：它对任何 id 形状都成立）。
    if (state.units.some((unit) => unit.id === token)) {
      unitIds.push(token);
      return;
    }

    // ② character_ 前缀 ⇒ 角色 id：唯一命中就映射成它的战场单位。
    if (token.startsWith(CHARACTER_ID_PREFIX)) {
      const resolution = resolveCharacter(state, token);
      if (resolution.kind === 'none') {
        throw new McpToolError(
          'invalid_arguments',
          `units[${index}] 的角色 id「${token}」在名册里查不到`,
          {
            hint:
              'units 的每一项都须为 unit_character_ 前缀的战场单位 id，可用 stratix_registry 查；' +
              '传 character_ 前缀的角色 id 时必须是名册里真实存在的那个（本次没有建出任何编组任务）',
            details: {
              character_id: token,
              candidates: [...resolution.candidates],
            },
          }
        );
      }
      if (resolution.kind === 'ambiguous') {
        throw new McpToolError(
          'invalid_arguments',
          `units[${index}] 的角色 id「${token}」在名册里匹配到 ${resolution.candidates.length} 个角色（不是唯一）`,
          {
            hint:
              '用 stratix_registry 查角色名册，指名一个**完整**的角色 id（重名或前缀相同的角色要写全 id）；' +
              '本次没有建出任何编组任务',
            details: {
              character_id: token,
              candidates: [...resolution.candidates],
            },
          }
        );
      }
      const character = resolution.character;
      const unit = state.units.find((item) => item.characterId === character.id);
      if (!unit) {
        throw new McpToolError(
          'invalid_arguments',
          `units[${index}] 的角色「${character.name}」（${character.id}）在名册里，但没有对应的战场单位（还没上场）`,
          {
            hint:
              '用 stratix_registry 查 units 段里真实存在的战场单位 id（unit_character_ 前缀）；' +
              '本次没有建出任何编组任务',
            details: {
              character_id: character.id,
              character_name: character.name,
            },
          }
        );
      }
      unitIds.push(unit.id);
      mapped.push({
        from: token,
        to: unit.id,
        character_id: character.id,
        character_name: character.name,
      });
      return;
    }

    // ③ unit_ 前缀 ⇒ 战场单位 id（战场上没有的由 core 按既有口径静默剔除）。
    if (token.startsWith(UNIT_ID_PREFIX)) {
      unitIds.push(token);
      return;
    }

    // ④ 其它形状 ⇒ 明确拒绝（不静默丢、不猜）。
    throw new McpToolError(
      'invalid_arguments',
      `units[${index}]「${token}」不是战场单位 id`,
      {
        hint:
          'units 的每一项都须为 unit_character_ 前缀的战场单位 id，可用 stratix_registry 查；' +
          '传 character_ 前缀的角色 id 也会自动映射成它的战场单位；' +
          '本次没有建出任何编组任务',
        details: {
          value: token,
          candidates: candidateUnitIds(state),
        },
      }
    );
  });

  return { unitIds, mapped };
}

/**
 * 角色解析（确定性）：精确 id 命中 ⇒ 唯一；否则按**角色名**或 **id 前缀**匹配 ——
 * 一个都没匹配上 ⇒ 解析不到；匹配到多个 ⇒ 不唯一（重名 / 同前缀）。
 *
 * why 先精确 id 再放宽：精确 id 是无歧义的那一种（名册里 id 唯一）⇒ 直接命中；
 *   放宽的那两种（同名 / 同前缀）只在**唯一**时才敢用 —— 多个就退回去让调用方写全 id，
 *   不替它挑一个（挑错一次就是一条编错人的单）。
 */
function resolveCharacter(state: WorldState, token: string): CharacterResolution {
  const exact = state.characters.find((character) => character.id === token);
  if (exact) return { kind: 'unique', character: exact };

  const candidates = state.characters.filter(
    (character) => character.name === token || character.id.startsWith(token)
  );
  if (candidates.length === 0) {
    return { kind: 'none', candidates: candidateCharacterIds(state) };
  }
  if (candidates.length === 1) {
    return { kind: 'unique', character: candidates[0] };
  }
  return {
    kind: 'ambiguous',
    candidates: candidates.map((character) => character.id).slice(0, MAX_UNIT_CANDIDATES),
  };
}

/** 名册里的角色 id 候选（按 id 码位序，取前 N 条 —— 列表给人看，不给排序）。 */
function candidateCharacterIds(state: WorldState): readonly string[] {
  return [...state.characters]
    .map((character) => character.id)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_UNIT_CANDIDATES);
}

/** 名册里的战场单位 id 候选（同上口径）。 */
function candidateUnitIds(state: WorldState): readonly string[] {
  return [...state.units]
    .map((unit: UnitView) => unit.id)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_UNIT_CANDIDATES);
}
