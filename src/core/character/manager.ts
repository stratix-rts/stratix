/**
 * 文件职责：**角色域的写入面** —— 把「给某个角色加经验 / 改提示词」翻译成 growth.ts / persona.ts
 *   的纯动作，并把结果**投影进 store**（WorldState.characters），失败一律转 Notice（用户点了没反应最伤）。
 *   数值 / 字符串裁决全在纯函数（growth.ts、persona.ts），本文件只做三件事：找角色 → 跑动作 → 写库 + 上报。
 *   来源：docs/REFACTOR_PLAN_V3.md §2「character/ 角色域（D3）」+ D3「数值系统保留、提示词保留」。
 * 输入：core/store 的 CoreStore；characterId 与经验增量 / 新提示词（由调用方给出）。
 * 输出：WorldState.characters 的写入；失败 / 升级时的 Notice（source = 'core/character'）。
 * 禁止事项：
 *   1. 自己订阅总线 / 自己 emitState —— 状态广播的唯一出口是 core/runtime.ts 的 store 订阅
 *      （与 mission 同一铁律，否则一次加经验广播两遍，两侧白重渲染一次）；
 *   2. 在这里判定等级 / 经验怎么算 —— 那是 growth.ts 的职责，两处判定必然漂移；
 *   3. 在这里判定提示词是否合法 —— 那是 persona.ts 的职责（trim / 长度上限 / 空串拒绝）；
 *   4. 在调用链里抛异常 —— 命令总线是同步的，抛异常会打断整轮广播；一切失败转 Notice；
 *   5. 自己发 HudCommand —— 角色域不主动往 command 通道写任何东西（铁律：只有 hud → core）；
 *   6. import hud / world / 任何渲染依赖 —— core 是依赖图底层。
 *
 * HudCommand 来源（@since v3.6 接线）：
 *   - `character.persona.update`（契约里自带的命令）：HUD 改角色提示词的**唯一**公开入口，
 *     由 core/runtime.ts 接线到 manager.updatePersona（Phase 2 期间 handler 未接，
 *     v3.6 起见 core/runtime.ts 的 handleCommand 'character.persona.update' case）。
 *   - 经验（grantExperience）：契约里**没有**对应的 HudCommand 位（per HUD 手动涨经验会变成假养成），
 *     故仍只作为 manager 的程序化入口暴露给 world/agent-link 的回报链路使用。
 *
 * @since v3.35（task_059）改名写入面：`character.name.update` 接线到 manager.updateName ——
 *   形状与人格名裁决在 name.ts，经 profile.ts 的 resolveCharacterName 复用（与建档同一份真相），重名（除自己）判在本文件，
 *   落库时同步刷新战场单位 name（与 updateAppearance 同构，一次 setState 两侧不漂移）。
 *
 * @since task_254_01 角色级模型绑定（契约与读写面）：`character.create` 接受可选 model，
 *   `character.model.update` 接线到 manager.updateModel —— 形状裁决在 profile.ts 的 resolveCharacterModelBinding
 *   （与建档同一份真相）；只写 characters（战场单位不投影 model），同值幂等不广播。
 *   ⚠️ 运行期把 model 透传给 CLI 是第二半（task_254_02），本写入面落地时派单行为不变。
 *
 * @since v3.7 角色建档（character.create）：
 *   新增 createCharacter —— 建档合法性裁决在 profile.ts（纯函数），本文件只做「找冲突 → 落库 → 上报」。
 *   落库后由 core/runtime.ts 的 store 订阅**全量广播** WorldState.characters（广播出口仍只有一处）。
 *
 * @since v3.9 角色 → 战场单位（task_026）：
 *   建档成功的**同一次** setState 里，一并写入该角色的战场单位（投影见 unit-projection.ts）——
 *   「战场上的组织单位是 Agent 单位」（D5 组织模型），角色建档即入战场。
 */

import { MAX_CHARACTERS_PER_INSTANCE } from '../capacity';
import { worldStore, type CoreStore } from '../store';
import {
  NOTICE_TTL_MS,
  type AgentKind,
  type AgentProfile,
  type CharacterAppearance,
  type CharacterView,
  type NoticeLevel,
} from '../types';

import { findCharacterDeleteBlock, type CharacterDeleteBlockReason } from './delete-guard';
import { grantExperience as applyExperience, type GrowthErrorCode } from './growth';
import type { CharacterNameErrorCode } from './name';
import { updatePersona as applyPersona, type PersonaErrorCode } from './persona';
import {
  createAgentProfile,
  hasDuplicateCharacterName,
  isSameCharacterAppearance,
  resolveAppearance,
  resolveCharacterModelBinding,
  resolveCharacterName,
  type CharacterModelErrorCode,
  type ProfileErrorCode,
} from './profile';
import { toCharacterUnit, CHARACTER_UNIT_ID_PREFIX } from './unit-projection';

/** 写经验 / persona 被拒的机器可读原因（对应纯函数错误码 + "角色不在状态里"）。 */
export type CharacterRejectionCode = 'not-found' | GrowthErrorCode | PersonaErrorCode;

/**
 * 建档被拒的机器可读原因（@since v3.7）。
 * - ProfileErrorCode：单个档案本身不合法（名字 / agent 种类 / 皮肤 / 人设），来自 profile.ts；
 * - duplicate-name：状态里已有同名角色（**要看状态，故判在 manager**，不在纯函数里）；
 * - limit-exceeded：角色数已达上限（MAX_CHARACTERS_PER_INSTANCE = 每副本 64）—— 拒绝新建，绝不静默挤掉已有角色。
 */
export type CharacterCreateRejectionCode = ProfileErrorCode | 'duplicate-name' | 'limit-exceeded';

/** 建档入参。字段类型按契约收，运行时脏值由 profile.ts 兜（unknown 校验在纯函数里）。 */
export interface CharacterCreateInput {
  readonly name: string;
  readonly agentKind: AgentKind;
  readonly skinId: string;
  /** 人设提示词；缺省 / 空串 → 套默认模板（profile.ts 的 DEFAULT_PERSONA_TEMPLATE）。 */
  readonly persona?: string;
  /** 外部会话 id（各 CLI 原样透传）；缺省为 null。 */
  readonly externalSessionId?: string | null;
  /**
   * 角色外观（@since v3.10）：体型 + 部位变体。
   * 缺省 / null = 不带外观（老档案照旧合法）；非法形状由 profile.ts 裁决（拒发）。
   */
  readonly appearance?: CharacterAppearance | null;
  /**
   * 角色级模型绑定（@since task_254_01）：缺省 / null = 未绑定（档案里**没有** model 键，不编默认模型）；
   * 给了就按 profile.ts 的 resolveCharacterModelBinding 裁决（非法形状拒发）。core 不校验模型是否真实存在。
   */
  readonly model?: string | null;
}

export type CharacterCreateResult =
  | {
      readonly ok: true;
      /** 落库后的角色（WorldState.characters 里那一条）。 */
      readonly character: CharacterView;
      /** agent 视角的同一份档案（投影，不是第二份存储）。 */
      readonly profile: AgentProfile;
    }
  | { readonly ok: false; readonly code: CharacterCreateRejectionCode };


/**
 * 删除被拒的机器可读原因（@since v3.7，task_129）。
 * - not-found：名册里没有这个角色（不存在 ≠ 占用）；
 * - character-busy：角色有未收尾的任务 / 战场单位还在执行编组任务（删了会留孤儿单）；
 * - character-online：角色有在办会话（在线对话中，删了等于中途掐掉一轮对话）。
 *
 * why 占用判定放在纯函数（delete-guard.ts）：manager 与 MCP 工具共用同一份口径，
 * 两处各写一份必然漂移（一个说"在任务中"、一个说"在忙"）。
 */
export type CharacterDeleteRejectionCode =
  | 'not-found'
  | CharacterDeleteBlockReason;

export type CharacterDeleteResult =
  | {
      readonly ok: true;
      /** 被删掉的角色（删除前那一份 —— 回执要能说清"删的是谁"）。 */
      readonly character: CharacterView;
      /** 一并撤下的战场单位 id（没有上场就是 null —— 不编造）。 */
      readonly removedUnitId: string | null;
    }
  | { readonly ok: false; readonly code: CharacterDeleteRejectionCode; readonly characterId: string };

export type CharacterGrantResult =
  | {
      readonly ok: true;
      readonly character: CharacterView;
      /** 本次跨越的级数；> 0 即升级（降级对账为负数，不发升级提示，见下）。 */
      readonly levelUps: number;
      readonly gained: number;
    }
  | { readonly ok: false; readonly code: CharacterRejectionCode; readonly characterId: string };

export type CharacterPersonaResult =
  | {
      readonly ok: true;
      readonly character: CharacterView;
      /** 写入后生效的提示词（trim 后）。便于调用方落字一致。 */
      readonly prompt: string;
    }
  | { readonly ok: false; readonly code: CharacterRejectionCode; readonly characterId: string };

/**
 * 改形象被拒的机器可读原因（@since v3.20，task_041）。
 * - not-found：状态里没有这个角色；
 * - invalid-appearance：外观形状非法（profile.ts 的 resolveAppearance 口径 —— 体型不在词表 /
 *   部位字典非法 / 条数或长度超限），或载荷根本没给外观（改形象必须带一份真外观）。
 */
export type CharacterAppearanceResult =
  | {
      readonly ok: true;
      readonly character: CharacterView;
      /** 写入后生效的外观（已校验 / 规范化，与 store 里那份同引用）。 */
      readonly appearance: CharacterAppearance;
    }
  | { readonly ok: false; readonly code: 'not-found' | 'invalid-appearance'; readonly characterId: string };

/**
 * 上下文开关切换结果（@since v3.29，task_053）。只有 not-found 一种失败 ——
 * 布尔载荷没有形状非法可言（HUD 传的也是判过类型的 boolean）。
 */
export type CharacterContextToggleResult =
  | {
      readonly ok: true;
      /** 写入后生效的开关值（与 store 里那份同引用来源）。 */
      readonly enabled: boolean;
    }
  | { readonly ok: false; readonly code: 'not-found'; readonly characterId: string };

/**
 * 改名被拒的机器可读原因（@since v3.35，task_059）。
 * - not-found：状态里没有这个角色；
 * - CharacterNameErrorCode：名字形状或人格名规则非法（name.ts，与建档同一份）；
 * - duplicate-name：与**其它**角色重名（大小写不敏感；与自己当前名字相同不算，见 updateName）。
 */
export type CharacterNameResult =
  | {
      readonly ok: true;
      readonly character: CharacterView;
      /** 写入后生效的名字（trim 后）。 */
      readonly name: string;
    }
  | {
      readonly ok: false;
      readonly code: 'not-found' | CharacterNameErrorCode | 'duplicate-name';
      readonly characterId: string;
    };

/**
 * 绑定 / 解绑模型被拒的机器可读原因（@since task_254_01）。
 * - not-found：状态里没有这个角色；
 * - CharacterModelErrorCode：模型标识形状非法（profile.ts 的 resolveCharacterModelBinding 口径，与建档同一份）。
 */
export type CharacterModelResult =
  | {
      readonly ok: true;
      readonly character: CharacterView;
      /** 写入后生效的绑定（trim 后的标识；null = 未绑定，即用该 CLI 的默认模型）。 */
      readonly model: string | null;
    }
  | {
      readonly ok: false;
      readonly code: 'not-found' | CharacterModelErrorCode;
      readonly characterId: string;
    };

export interface CharacterManagerOptions {
  /** 状态持有者；默认 worldStore 单例。单测用 createStore() 隔离。 */
  readonly store?: CoreStore;
  /**
   * 角色档案条数上限；默认契约常量 `MAX_CHARACTERS_PER_INSTANCE`（= `MAX_CHARACTERS`，
   * **每副本**口径 —— 名册是当前副本的名册；perf：characters 全量广播，必须有界）。
   */
  readonly maxCharacters?: number;
  /** 角色 id 生成器；默认按 `character_<时间戳>_<序号>` 生成（与 mission 域同一形状）。 */
  readonly createId?: (prefix: string) => string;
}

export interface CharacterManager {
  readonly store: CoreStore;
  /**
   * 新建角色档案（对应 HudCommand 'character.create'，@since v3.7）。
   * 合法性裁决在 profile.ts / name.ts（纯函数）：名字满足形状与人格名规则、agentKind 在词表内、
   * skinId 非空、persona 走 persona.ts 既有校验（空 → 默认模板）。
   * 状态相关的两件事判在本文件：**同名冲突**（大小写不敏感）与**条数上限**。
   * 成功 → 角色进 WorldState.characters，**且**同一次写入里投影出它的战场单位
   * （@since v3.9，投影见 unit-projection.ts）—— 一次广播两侧同时看到角色与单位；
   * 失败 → 拒发 + Notice（状态不变）。
   * @since task_254_01：可选 model —— 给了且合法就随档案落库（没给 ⇒ 落库的档案没有 model 键）；
   * 非法形状（profile.ts 的 resolveCharacterModelBinding）与其它建档错误同一出口（拒发 + warn Notice）。
   * 战场单位**不投影** model（不画在战场上）。
   */
  createCharacter(input: CharacterCreateInput): CharacterCreateResult;
  /**
   * 给角色加经验（成长数值写入面的唯一入口）。
   * 成功即**一次** store 写入 → 广播；角色不存在 / 增量非法返回失败码并推一条 warn 级 Notice。
   * 注意：升级本身不额外广播 —— 状态变更与"升级了"这件事在同一次 setState 里，
   * HUD 靠前后两帧的经验差自己发动画钩子（见 hud/screens/character-screen.ts），
   * core 不为"提示"再广播一次（perf：每次广播都有成本）。
   */
  grantExperience(characterId: string, amount: number): CharacterGrantResult;
  /**
   * 改角色提示词（persona 写入面的唯一入口，对应 HudCommand 'character.persona.update'）。
   * 与 grantExperience 同一写入口径：查找→判定→投影在**同一次 setState** 内完成，
   * 被拒时 updater 原样返回当前引用 → store「引用未变即不广播」约定自动生效；
   * 失败转 Notice（source = 'core/character'）。
   * 提示词合法性（空 / 非字符串 / 超长）由 persona.ts 的纯函数校验，本文件不重复判。
   */
  updatePersona(characterId: string, prompt: unknown): CharacterPersonaResult;
  /**
   * 改角色形象（外观写入面的唯一入口，对应 HudCommand 'character.appearance.update'，@since v3.20 task_041）。
   * 合法性裁决在 profile.ts 的 resolveAppearance（与建档同一口径）；语义相等（isSameCharacterAppearance）
   * 则不写库不广播。写入时在**同一次 setState** 里同步刷新该角色战场单位的 appearance 投影
   * （单位的 appearance 是建档时的快照引用，不同步刷新战场就还画旧形象）。
   * ★ 不判解锁：等级门槛是编辑 UI 的引导约束（见 types.ts 命令注释），写入面只管形状合法。
   */
  updateAppearance(characterId: string, appearance: unknown): CharacterAppearanceResult;
  /**
   * 改角色级上下文注入开关（@since v3.29，task_053，对应 HudCommand
   * 'character.contextEnabled.update'）。与 updatePersona 同一写入口径：同一次 setState 原子化；
   * 同值写入不广播；被拒（角色不在档）转 Notice。它不是数据完整性约束，是增强项开关 ——
   * 落库由存档协调器顺着 characters diff 自动写入 context_enabled 列（schema v9）。
   */
  updateContextEnabled(characterId: string, enabled: boolean): CharacterContextToggleResult;
  /**
   * 改角色名（@since v3.35，task_059，对应 HudCommand 'character.name.update'）。
   * 名字形状与人格名合法性在 name.ts，经 profile.ts 的 resolveCharacterName 复用（与建档同一份真相）；重名（除自己）判在
   * 本文件（要看状态，与建档的 duplicate-name 同一口径，error 级 Notice）；写入时在**同一次
   * setState** 里同步刷新该角色战场单位的 name 投影（单位名是建档时的快照，不同步战场就还叫旧名）。
   * 与自己当前名字相同（trim / 大小写不敏感）→ 幂等成功，不写库不广播。
   */
  updateName(characterId: string, name: unknown): CharacterNameResult;
  /**
   * 绑定 / 解绑角色级模型（@since task_254_01，对应 HudCommand 'character.model.update'）。
   * 形状合法性在 profile.ts 的 resolveCharacterModelBinding（与建档同一份真相）；`null` = 解绑（回到
   * 该 CLI 的默认模型）。写入只动 characters（战场单位不投影 model，故没有单位同步那一步）；
   * 与当前绑定相同（含「未绑定 → 未绑定」）→ 幂等成功，不写库不广播；
   * 被拒（角色不在档 / 形状非法）转 Notice（source = 'core/character'）。
   * ★ 不校验模型是否真实存在（各家 CLI 词表不同，core 不认识）。
   */
  updateModel(characterId: string, model: unknown): CharacterModelResult;
  /**
   * 删除角色档案（对应 HudCommand 'character.delete'，@since v3.7 task_129）。
   * 名册供给（character.create）的逆向面：把试错 / 废弃的角色从名册里清掉。
   * 成功 → 角色从 WorldState.characters 移除，**同一次 setState** 里一并撤下它的战场单位
   * （角色没了还留个单位在战场上 = 幽灵单位，渲染侧会当成没档案的野单位画着）。
   * 拒绝 → 状态不变 + Notice（source = 'core/character'）：
   *   - not-found：名册里没这个角色；
   *   - character-busy：有未收尾的任务 / 单位还在执行编组任务；
   *   - character-online：有在办会话（在线对话中）。
   * 占用判定在 delete-guard.ts（纯函数，manager 与 MCP 工具共用同一份口径）。
   */
  deleteCharacter(characterId: string): CharacterDeleteResult;
}

/**
 * 失败 Notice：统一口径（含 id），让"点了没反应"在日志屏里可追。
 * why 不开时钟注入口：store.pushNotice 内部按**真实** Date.now 剔除过期通知
 * （见 core/store.ts 的 pruneNotices），注一个假时钟进来只会让通知写下即过期、单测假绿。
 */
function reportFailure(
  store: CoreStore,
  id: string,
  text: string,
  level: NoticeLevel = 'warn'
): void {
  const at = Date.now();
  store.pushNotice({
    id,
    level,
    text,
    createdAt: at,
    expiresAt: at + NOTICE_TTL_MS,
    source: 'core/character',
  });
}

/**
 * 写人物角色结果上附带的中文标签（Notice 用）。
 * 把"非 not-found 的 error 怎么念"集中一处，免得 manager 与单测各写一份文案漂移。
 */
function rejectionLabel(code: CharacterRejectionCode, subject: '经验' | '提示词', characterId: string): string {
  if (code === 'not-found') return `未找到角色：${characterId}`;
  return `${subject}写入被拒（${code}）：${characterId}`;
}

/**
 * 建档被拒的中文标签（Notice 用）。集中一处，免得 manager 与单测各写一份文案漂移。
 * why 分「error / warn」两级：
 *   - duplicate-name 是**冲突**（用户想建的角色已经存在），用 error 级；
 *   - 其余是**输入不合法**（名字/皮肤/人设写错了），用 warn 级。
 */
function createRejectionLabel(code: CharacterCreateRejectionCode, maxCharacters: number): string {
  switch (code) {
    case 'duplicate-name':
      return '已存在同名角色，请换一个名字';
    case 'limit-exceeded':
      return `角色数已达上限（${maxCharacters}），请先移除不需要的角色`;
    case 'empty-name':
      return '角色名不能为空';
    case 'name-too-long':
      return '角色名过长';
    case 'model-or-cli-name':
    case 'capability-or-placeholder':
    case 'model-pattern':
      return '角色名应是人格局名，不含型号/评价';
    case 'unknown-agent-kind':
      return '不认识这个 agent 类型';
    case 'invalid-skin-id':
      return '皮肤 id 不合法';
    case 'invalid-session-id':
      return '外部会话 id 不合法';
    case 'not-a-string':
      return '人设提示词必须是字符串';
    case 'too-long':
      return '人设提示词过长';
    case 'empty':
      return '人设提示词不能为空';
    case 'model-not-a-string':
      return '模型标识必须是字符串';
    case 'empty-model':
      return '模型标识不能为空';
    case 'model-has-newline':
      return '模型标识不能含换行';
    case 'model-too-long':
      return '模型标识过长';
    default:
      return `角色创建被拒（${code}）`;
  }
}

export function createCharacterManager(options: CharacterManagerOptions = {}): CharacterManager {
  const store = options.store ?? worldStore;
  const maxCharacters = options.maxCharacters ?? MAX_CHARACTERS_PER_INSTANCE;
  let seq = 0;
  // id 生成器与 mission 域同一形状（时间戳 + 序号）：同一毫秒内连建两个角色也不会撞号。
  const createId = options.createId ?? ((prefix: string): string => `${prefix}_${Date.now()}_${++seq}`);

  /**
   * 建档（@since v3.7）：合法性 → profile.ts（纯函数）；冲突与上限 → 本文件（要看状态）；
   * 落库 → **同一次 setState** 内原子完成（与 grantExperience / updatePersona 同一口径）。
   * 广播：state 一变，core/runtime.ts 的 store 订阅会把整份 WorldState（含 characters）全量下发，
   * 本文件**不自己广播**（广播出口唯一，见文件头禁止事项第 1 条）。
   */
  const createCharacter = (input: CharacterCreateInput): CharacterCreateResult => {
    const id = createId('character');
    const built = createAgentProfile({
      id,
      name: input.name,
      agentKind: input.agentKind,
      skinId: input.skinId,
      persona: input.persona,
      externalSessionId: input.externalSessionId,
      appearance: input.appearance,
      model: input.model,
    });
    if (!built.ok) {
      reportFailure(store, `character-create-rejected:${built.code}`, createRejectionLabel(built.code, maxCharacters));
      return { ok: false, code: built.code };
    }
    const profile = built.profile;

    let result: CharacterCreateResult | null = null;
    store.setState((current) => {
      // 同名冲突与上限都判在**同一次** setState 内：判在前、写在后，中间没有别的写入插进来
      // （两个域都写同一个 store，陈旧快照判出的"不冲突"可能已被另一个写入抢先占了名字）。
      if (hasDuplicateCharacterName(current.characters, profile.displayName)) {
        result = { ok: false, code: 'duplicate-name' };
        return current;
      }
      if (current.characters.length >= maxCharacters) {
        result = { ok: false, code: 'limit-exceeded' };
        return current;
      }
      const character: CharacterView = {
        id: profile.id,
        name: profile.displayName,
        persona: profile.persona,
        level: profile.level,
        experience: profile.exp,
        agentKind: profile.agentKind,
        skinId: profile.skinId,
        externalSessionId: profile.externalSessionId ?? null,
        // 只有真给了外观才带上这个键：老档案的投影形状保持原样（不凭空多一个 undefined 字段）。
        ...(profile.appearance ? { appearance: profile.appearance } : {}),
        // 同理（@since task_254_01）：没绑模型就不带这个键（未绑定 = 字段缺省，不编默认模型）。
        ...(profile.model ? { model: profile.model } : {}),
        // 副本归属盖章（@since mission_228 S2）：新建角色归**当前活跃副本**。
        //   why 在 core 盖章而不是落库时补：读侧 `createStoreCharactersProvider` 按
        //   `character.instanceId ?? DEFAULT_INSTANCE_ID` 过滤 —— 视图不带归属，角色在**本副本**
        //   里就查不到（跑进默认沙盒）⇒ 副本里建的角色切回本副本读不回来。
        //   缺省（大厅态 / 字段缺席）⇒ 不带这个键：行落 NULL，读侧 COALESCE 归默认沙盒
        //   （与老存档 / 手建散兵同一口径，不编造归属）。
        ...(current.activeInstanceId ? { instanceId: current.activeInstanceId } : {}),
      };
      result = { ok: true, character, profile };
      // @since v3.9（task_026）：角色建档 = 战场上多一个 agent 单位（投影见 unit-projection.ts）。
      // 与角色**同一次** setState 落库：一次广播两侧同时看到「角色 + 单位」，
      // 分两次写就会广播两遍（runtime 明令「一次用户操作只打一次 state」）。
      return {
        ...current,
        characters: [...current.characters, character],
        units: [...current.units, toCharacterUnit(character)],
      };
    });

    // setState 是同步的，返回时 result 必已赋值；保底兜一层（只可能是编程错误，不是用户路径）。
    if (result === null) return { ok: false, code: 'duplicate-name' };
    const settled = result as CharacterCreateResult;
    if (!settled.ok) {
      const level: NoticeLevel = settled.code === 'duplicate-name' ? 'error' : 'warn';
      reportFailure(
        store,
        `character-create-rejected:${settled.code}`,
        createRejectionLabel(settled.code, maxCharacters),
        level
      );
    }
    return settled;
  };

  /**
   * 查找 → 判定 → 写库全部发生在**同一次 setState 内**（读改写原子化）。
   * why 不先 getState 再 setState：两次读之间若有别的写入（任务域、agent-link 都在写同一个 store），
   * 基于陈旧快照构造的 characters 数组会把那次写入整段覆盖掉。
   * 被拒时 updater 原样返回当前引用 —— store 的"引用未变即不广播"约定因此自动生效（无变化不广播）。
   */
  const grantExperience = (characterId: string, amount: number): CharacterGrantResult => {
    let result: CharacterGrantResult | null = null;

    store.setState((current) => {
      const index = current.characters.findIndex((c) => c.id === characterId);
      if (index < 0) {
        result = { ok: false, code: 'not-found', characterId };
        return current;
      }

      const transition = applyExperience(current.characters[index] as CharacterView, amount);
      if (transition.error) {
        result = { ok: false, code: transition.error, characterId };
        return current;
      }
      result = {
        ok: true,
        character: transition.next,
        levelUps: transition.levelUps,
        gained: transition.gained,
      };
      if (!transition.changed) return current;

      const characters = current.characters.slice();
      characters[index] = transition.next;
      // 等级投影同步（@since v3.37，task_062 名字标签）：升级时同一次 setState 刷新该角色
      // 战场单位的 level（与 updateName/updateAppearance 的「两侧不漂移」纪律同一条）；
      // 纯经验变动（没升级）不动 units —— units 引用不变，广播面最小。
      let unitsChanged = false;
      const units = current.units.map((unit) => {
        if (unit.characterId !== characterId || unit.level === transition.next.level) return unit;
        unitsChanged = true;
        return { ...unit, level: transition.next.level };
      });
      return unitsChanged ? { ...current, characters, units } : { ...current, characters };
    });

    // setState 是同步的，返回时 result 必已赋值；保底兜一层（只可能是编程错误，不是用户路径）。
    if (result === null) return { ok: false, code: 'not-found', characterId };
    const settled = result as CharacterGrantResult;
    if (!settled.ok) {
      reportFailure(
        store,
        `character-rejected:${characterId}:${settled.code}`,
        rejectionLabel(settled.code, '经验', characterId)
      );
    }
    return settled;
  };

  /**
   * 改写 persona —— 与 grantExperience 共用同一份写入口径（一次 setState 内原子化）。
   * why 不复用同一 updater：命令语义不同、HudCommand.type 不同、错误码不同，
   * 分两个函数让"被拒走 Notice"与"成功投影"各自的失败码映射都是自描述的。
   */
  const updatePersona = (characterId: string, prompt: unknown): CharacterPersonaResult => {
    let result: CharacterPersonaResult | null = null;

    store.setState((current) => {
      const index = current.characters.findIndex((c) => c.id === characterId);
      if (index < 0) {
        result = { ok: false, code: 'not-found', characterId };
        return current;
      }

      const transition = applyPersona(current.characters[index] as CharacterView, prompt);
      if (transition.error) {
        result = { ok: false, code: transition.error, characterId };
        return current;
      }
      result = { ok: true, character: transition.next, prompt: transition.prompt };
      if (!transition.changed) return current;

      const characters = current.characters.slice();
      characters[index] = transition.next;
      return { ...current, characters };
    });

    if (result === null) return { ok: false, code: 'not-found', characterId };
    const settled = result as CharacterPersonaResult;
    if (!settled.ok) {
      reportFailure(
        store,
        `character-persona-rejected:${characterId}:${settled.code}`,
        rejectionLabel(settled.code, '提示词', characterId)
      );
    }
    return settled;
  };

  /**
   * 改写形象（@since v3.20，task_041）—— 与 updatePersona 同一写入口径（一次 setState 内原子化）。
   * 与其它写入面的两处差异：
   *   1. 合法性校验直接复用建档的 resolveAppearance（同一份「什么算合法外观」真相，不分叉）；
   *      外观缺失（null）在这里是拒发而不是「不带」—— 改形象必须给一份真外观；
   *   2. 写 characters 的同一次 setState 里同步刷新战场单位的 appearance（建档投影是快照引用，
   *      只改 characters 不改 units 的话，战场继续画旧形象，两侧漂移）。
   */
  const updateAppearance = (characterId: string, appearance: unknown): CharacterAppearanceResult => {
    // 形状校验不需要看状态，前置到 setState 外面（省一次无效的原子化进入/退出）。
    const resolved = resolveAppearance(appearance);
    if ('error' in resolved || resolved.appearance === null) {
      reportFailure(store, `character-appearance-rejected:${characterId}:invalid-appearance`, `外观写入被拒（invalid-appearance）：${characterId}`);
      return { ok: false, code: 'invalid-appearance', characterId };
    }
    const next = resolved.appearance;

    let result: CharacterAppearanceResult | null = null;

    store.setState((current) => {
      const index = current.characters.findIndex((c) => c.id === characterId);
      if (index < 0) {
        result = { ok: false, code: 'not-found', characterId };
        return current;
      }

      const existing = current.characters[index] as CharacterView;
      // 语义相等（体型 + 逐部位值）→ 不写库不广播（与 updatePersona 的「与原值一致」同一约定）。
      if (existing.appearance && isSameCharacterAppearance(existing.appearance, next)) {
        result = { ok: true, character: existing, appearance: existing.appearance };
        return current;
      }

      const updated: CharacterView = { ...existing, appearance: next };
      const characters = current.characters.slice();
      characters[index] = updated;
      // 同步刷新战场单位的外观投影：单位 id 是稳定的 `unit_<角色id>`（见 unit-projection.ts），
      // 只刷新它自己的那一项，其余单位（含未关联角色的）不动。
      const unitId = `${CHARACTER_UNIT_ID_PREFIX}${characterId}`;
      const units = current.units.map((unit) => (unit.id === unitId ? { ...unit, appearance: next } : unit));
      result = { ok: true, character: updated, appearance: next };
      return { ...current, characters, units };
    });

    if (result === null) return { ok: false, code: 'not-found', characterId };
    const settled = result as CharacterAppearanceResult;
    if (!settled.ok) {
      reportFailure(
        store,
        `character-appearance-rejected:${characterId}:${settled.code}`,
        settled.code === 'not-found' ? `未找到角色：${characterId}` : `外观写入被拒（${settled.code}）：${characterId}`
      );
    }
    return settled;
  };

  /**
   * 改上下文注入开关（@since v3.29，task_053）—— 与 updatePersona 同一写入口径。
   * 同值（含 undefined/null 归一化后的 true）不写库不广播；被拒走 Notice。
   */
  const updateContextEnabled = (characterId: string, enabled: boolean): CharacterContextToggleResult => {
    let result: CharacterContextToggleResult | null = null;

    store.setState((current) => {
      const index = current.characters.findIndex((c) => c.id === characterId);
      if (index < 0) {
        result = { ok: false, code: 'not-found', characterId };
        return current;
      }
      const existing = current.characters[index] as CharacterView;
      // 语义归一：缺省（undefined/null）等价 true（DEFAULT 开），同值即短路。
      if ((existing.contextEnabled ?? true) === enabled) {
        result = { ok: true, enabled };
        return current;
      }
      const updated: CharacterView = { ...existing, contextEnabled: enabled };
      const characters = current.characters.slice();
      characters[index] = updated;
      result = { ok: true, enabled };
      return { ...current, characters };
    });

    if (result === null) return { ok: false, code: 'not-found', characterId };
    const settled = result as CharacterContextToggleResult;
    if (!settled.ok) {
      reportFailure(store, `character-context-toggle-rejected:${characterId}`, `未找到角色：${characterId}`);
    }
    return settled;
  };

  /**
   * 改名（@since v3.35，task_059）—— 与 updatePersona 同一写入口径（一次 setState 内原子化）。
   * 三层裁决各就各位：形状与人格名在 name.ts / profile.resolveCharacterName（纯）；重名在 manager（要看状态，
   * 豁免自己）；落库在**同一次** setState 里同步刷新战场单位的 name（与 updateAppearance 同构：
   * 单位名是建档快照，只改 characters 不改 units 的话战场上继续叫旧名，两侧漂移）。
   */
  const updateName = (characterId: string, name: unknown): CharacterNameResult => {
    // 形状校验不需要看状态，前置到 setState 外面（与 updateAppearance 同构）。
    const resolved = resolveCharacterName(name);
    if ('error' in resolved) {
      reportFailure(
        store,
        `character-name-rejected:${characterId}:${resolved.error}`,
        createRejectionLabel(resolved.error, maxCharacters)
      );
      return { ok: false, code: resolved.error, characterId };
    }
    const next = resolved.name;

    let result: CharacterNameResult | null = null;

    store.setState((current) => {
      const index = current.characters.findIndex((c) => c.id === characterId);
      if (index < 0) {
        result = { ok: false, code: 'not-found', characterId };
        return current;
      }

      const existing = current.characters[index] as CharacterView;
      // 与自己当前名字**完全相同**（trim 后）→ 幂等成功，不写库不广播
      // （与 updatePersona 的「与原值一致」、updateAppearance 的「语义相等」同一约定）。
      // 注意不是 isSameCharacterName：它是大小写不敏感的比较，会把「Trinity → TRINITY」这种
      // 用户明确要求的合法写法变更当没发生 —— 只改大小写也是改名，要写真写广播。
      if (existing.name === next) {
        result = { ok: true, character: existing, name: existing.name };
        return current;
      }
      // 与其它角色重名 → 拒发（判在同一次 setState 内：判在前、写在后，与建档同一口径）。
      if (hasDuplicateCharacterName(current.characters, next, characterId)) {
        result = { ok: false, code: 'duplicate-name', characterId };
        return current;
      }

      const updated: CharacterView = { ...existing, name: next };
      const characters = current.characters.slice();
      characters[index] = updated;
      // 同步刷新战场单位的 name 投影：单位 id 是稳定的 `unit_<角色id>`（见 unit-projection.ts），
      // 只刷新它自己的那一项，其余单位（含未关联角色的）不动（与 updateAppearance 同构）。
      const unitId = `${CHARACTER_UNIT_ID_PREFIX}${characterId}`;
      const units = current.units.map((unit) => (unit.id === unitId ? { ...unit, name: next } : unit));
      result = { ok: true, character: updated, name: next };
      return { ...current, characters, units };
    });

    if (result === null) return { ok: false, code: 'not-found', characterId };
    const settled = result as CharacterNameResult;
    if (!settled.ok) {
      // duplicate-name 是冲突（error 级），not-found / 形状问题是输入问题（warn 级）——
      // 与建档的 createRejectionLabel 分级口径一致。
      const level: NoticeLevel = settled.code === 'duplicate-name' ? 'error' : 'warn';
      const text =
        settled.code === 'not-found'
          ? `未找到角色：${characterId}`
          : createRejectionLabel(settled.code, maxCharacters);
      reportFailure(store, `character-name-rejected:${characterId}:${settled.code}`, text, level);
    }
    return settled;
  };

  /**
   * 绑定 / 解绑角色级模型（@since task_254_01）—— 与 updateName 同一形状、同一写入口径
   * （一次 setState 内原子化）：形状校验前置到 setState 外面（不需要看状态），落库在 setState 内。
   * 与改名的两点差异：
   *   1. 没有重名那一层（模型标识不是身份，两个角色绑同一个模型完全合法）；
   *   2. 没有战场单位同步那一步（战场单位不投影 model —— 不画在战场上，也不新增第二份真相）。
   * 解绑落库为显式的 `model: null`（「用户解绑过」是一条事实，与老档案的「字段缺省」同义但可区分）；
   * 幂等判定按语义比（缺省 ≡ null ≡ 未绑定），所以「老档案 → 解绑」也算同值、不广播。
   */
  const updateModel = (characterId: string, model: unknown): CharacterModelResult => {
    // 形状校验不需要看状态，前置到 setState 外面（与 updateName 同构）：裁决只有 profile.ts 那一份。
    const resolved = resolveCharacterModelBinding(model);
    if ('error' in resolved) {
      reportFailure(
        store,
        `character-model-rejected:${characterId}:${resolved.error}`,
        createRejectionLabel(resolved.error, maxCharacters)
      );
      return { ok: false, code: resolved.error, characterId };
    }
    const next = resolved.model;

    let result: CharacterModelResult | null = null;

    store.setState((current) => {
      const index = current.characters.findIndex((c) => c.id === characterId);
      if (index < 0) {
        result = { ok: false, code: 'not-found', characterId };
        return current;
      }

      const existing = current.characters[index] as CharacterView;
      // 与当前绑定相同（语义比：字段缺省 ≡ null ≡ 未绑定）→ 幂等成功，不写库不广播
      // （与 updateName 的「与自己当前名字相同」同一约定）。
      if ((existing.model ?? null) === next) {
        result = { ok: true, character: existing, model: next };
        return current;
      }

      const characters = current.characters.slice();
      characters[index] = { ...existing, model: next };
      result = { ok: true, character: characters[index] as CharacterView, model: next };
      return { ...current, characters };
    });

    if (result === null) return { ok: false, code: 'not-found', characterId };
    const settled = result as CharacterModelResult;
    if (!settled.ok) {
      // 走到这里的失败只可能是 not-found（形状问题已在 setState 外拒掉）：输入问题，warn 级 ——
      // 与 updateName 的分级口径一致（改名只有 duplicate-name 才升 error，模型标识没有重名那一层）。
      reportFailure(store, `character-model-rejected:${characterId}:not-found`, `未找到角色：${characterId}`, 'warn');
    }
    return settled;
  };

  /**
   * 删除角色（@since v3.7，task_129）—— 与其它写入面同一写入口径（一次 setState 内原子化）。
   * 为什么删除必须一次写完：角色与它的战场单位是**同一次广播里的一对**，分两次写会广播两遍，
   * 且中间那一帧会出现"名册里没角色、战场上还有单位"的幽灵态。
   *
   * 占用判定（delete-guard.ts）在**同一次** setState 内判：判在前、写在后，中间没有别的写入插进来
   * —— 别的域（任务域）也在写同一个 store，基于陈旧快照判出的"不占用"可能已被一条新派单抢跑。
   */
  const deleteCharacter = (characterId: string): CharacterDeleteResult => {
    let result: CharacterDeleteResult | null = null;

    store.setState((current) => {
      const index = current.characters.findIndex((c) => c.id === characterId);
      if (index < 0) {
        result = { ok: false, code: 'not-found', characterId };
        return current;
      }

      const block = findCharacterDeleteBlock(current, characterId);
      if (block) {
        result = { ok: false, code: block.reason, characterId };
        return current;
      }

      const character = current.characters[index] as CharacterView;
      const unit = current.units.find((item) => item.characterId === characterId);
      result = { ok: true, character, removedUnitId: unit?.id ?? null };
      // 同一次 setState 里撤下角色与它的战场单位：名册与战场同一帧对齐，不留幽灵单位。
      return {
        ...current,
        characters: current.characters.filter((c) => c.id !== characterId),
        units: current.units.filter((item) => item.characterId !== characterId),
      };
    });

    // setState 是同步的，返回时 result 必已赋值；保底兜一层（只可能是编程错误，不是用户路径）。
    if (result === null) return { ok: false, code: 'not-found', characterId };
    const settled = result as CharacterDeleteResult;
    if (!settled.ok) {
      const text =
        settled.code === 'not-found'
          ? `未找到角色：${characterId}`
          : settled.code === 'character-busy'
            ? '角色仍在任务中，暂不能删除'
            : '角色仍有在办会话，暂不能删除';
      reportFailure(store, `character-delete-rejected:${characterId}:${settled.code}`, text, 'warn');
    }
    return settled;
  };

  return {
    store,
    createCharacter,
    grantExperience,
    updatePersona,
    updateAppearance,
    updateContextEnabled,
    updateName,
    updateModel,
    deleteCharacter,
  };
}
