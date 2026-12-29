/**
 * 文件职责：**项目默认角色的物化**（@since task_1797345040499_19 · project-register-r1）——
 *   项目登记之后，把它的「默认角色」物化成该项目名下的角色档案。
 *
 * ============ 为什么项目要自带角色 ============
 *   owner 定案的项目模型：`项目 = { projectId, name, 仓库检出路径, 数据目录, 车道策略,
 *   类型包, 默认角色 }` —— 「默认角色」是项目模型的一等字段。
 *   纳管一个新仓库的完整闭环是：**注册项目 → 项目名下有角色 → 立刻能派单**。
 *   没有这一步，新项目名下空无一人，副驾只能看到「项目在，但没有谁能接活」。
 *
 * ============ 走既有物化器（不自造一套）============
 *   复用 `roster-materializer.ts` 的 `materializeRosterCharacters`（契约 → 运行层，单向、
 *   幂等、容量守门齐备）。本模块只做两件它不做的事：
 *   ① 把「角色 id 清单」补成一份最小角色契约（名字 / agent 种类 / 初始状态）；
 *   ② 把物化出来的行**发布进该项目的实体镜像** —— 否则 MCP 驾驶面按项目取数时
 *      看不到它们（镜像是「store 装不下的第二个副本」的唯一去处）。
 *
 * @since task_1797345040499_19（project-register-r1）
 */

import { hasDuplicateCharacterName } from '../../core/character/profile';
import type { CoreStore } from '../../core/store';
import { DEFAULT_INSTANCE_ID, type CharacterView } from '../../core/types';

import { recordToCharacterView } from './persistence/character-record';
import { loadCharacters } from './persistence/game-save-dao';
import type { SqliteDatabaseLike } from './persistence/game-save-dao';
import {
  publishInstanceEntities,
  readInstanceEntities,
} from './persistence/instance-loader-mirror';
import { materializeRosterCharacters } from './persistence/roster-materializer';

/** 物化角色的默认 agent 种类（本仓默认原型，与 `stratix_character_create` 的缺省一致）。 */
export const DEFAULT_PROJECT_ROLE_AGENT_KIND = 'claude-code';

/** 物化口选项。 */
export interface ProjectRoleMaterializerOptions {
  /** 任务库句柄（物化落库 + 读回）。 */
  readonly db: SqliteDatabaseLike;
  /** 世界态持有者（镜像发布用）。 */
  readonly store: CoreStore;
  /** 角色绑定的 agent 种类（缺省 = claude-code）。 */
  readonly agentKind?: string;
  /**
   * **副本存在性探针**（@since task_1798582816926_20）——「这个副本 / 项目存在吗」。
   *
   * why 是端口：注册表（在 app 层 project-registry.ts）与实例清单（在 atlas-instance-service）
   *   都不在本模块手里 ⇒ 组合根注入一个判据（本模块零 IO）。
   *   缺省 = 不判（任何 id 都当存在）—— 兼容既有调用方（默认角色物化不校验副本）。
   */
  readonly instanceExists?: (instanceId: string) => boolean;
  /** 日志口。 */
  readonly logger?: (line: string) => void;
}

/** 物化口（项目 id + 角色 id 清单 ⇒ 该项目名下多出这些角色）。 */
export type ProjectRoleMaterializer = (projectId: string, roles: readonly string[]) => void;

/**
 * 造项目默认角色的物化口。
 *
 * @param options 依赖。
 * @returns 物化口（幂等：重复调用不产生重复行）。
 */
export function createProjectRoleMaterializer(
  options: ProjectRoleMaterializerOptions,
): ProjectRoleMaterializer {
  const logger = options.logger ?? ((): void => undefined);
  const agentKind = options.agentKind ?? DEFAULT_PROJECT_ROLE_AGENT_KIND;
  return (projectId: string, roles: readonly string[]): void => {
    if (roles.length === 0) return;
    const materialized = materializeRosterCharacters(options.db, {
      instanceId: projectId,
      roles: roles.map((roleId) => ({
        id: roleId,
        name: roleId,
        // 人设留空：角色档案存在即可派单；人设由项目自己的 `.stratix` 契约补（不猜）。
        persona: '',
        agentKind,
        level: 1,
        experience: 0,
        contextEnabled: true,
      })),
      logger,
    });
    if (!materialized.skipped) {
      logger(
        `[project-roles] 项目 ${projectId} 的默认角色已物化：新建 ${materialized.created.length} 个、`
          + `刷新 ${materialized.refreshed.length} 个、不变 ${materialized.unchanged.length} 个`,
      );
    }
    // 读回该项目的角色行 → 发布进镜像（驾驶面按项目取数要看得到它们）。
    publishInstanceCharacters(options.store, projectId, readInstanceCharacters(options.db, projectId));
  };
}

// ============================================================================
// 角色登记到指定副本（@since task_1798582816926_20 · 断点②）
// ============================================================================

/**
 * 「把角色登记到指定副本」的入参（工具层给的值）。
 *
 * why 需要它：此前**没有任何合规入口**能造出归属某个项目 / 副本的角色 ——
 *   `stratix_character_create` 不收归属参数；默认角色只在 project commit 带 `default_roles` 时物化
 *   ⇒ 「注册项目 → 项目名下有角色 → 立刻能派单」闭环在 world 仓上断在这里。
 */
export interface ProjectCharacterSpec {
  /** 目标副本 / 项目 id（须为已注册项目 id 或既有实例 id）。 */
  readonly instanceId: string;
  /** 角色人格局名。 */
  readonly name: string;
  /** 绑定的 CLI agent 种类。 */
  readonly agentKind: string;
  /** 人设提示词（缺省 = 空 —— 不编造人设）。 */
  readonly persona?: string;
  /** 皮肤资源键（缺省 = 不绑定）。 */
  readonly skinId?: string;
  /** 角色级模型绑定（缺省 = 不绑定）。 */
  readonly model?: string;
}

/** 登记结果（成功 / 失败；失败带稳定机器可读码）。 */
export type ProjectCharacterRegistration =
  | { readonly ok: true; readonly character: CharacterView }
  | {
      readonly ok: false;
      readonly code:
        | 'invalid_arguments'
        | 'not_found'
        | 'duplicate'
        | 'capacity'
        | 'internal_error';
      readonly error: string;
      readonly hint?: string;
    };

/** MCP 建档角色的 role_id 命名空间前缀（与 roster 角色 id 隔开 —— 契约刷新不碰它）。 */
const MCP_ROLE_ID_PREFIX = 'mcp_';

/** FNV-1a 32 位哈希（八位十六进制）—— 把角色名压成 ASCII 安全的稳定后缀。 */
function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * 角色名 → 物化用的 role_id（ASCII 安全 + 同名稳定 + 与 roster 角色 id 不撞）。
 *
 * why 要这一层（不是直接拿名字当 role_id）：
 *   - `role_id` 是**契约镜像**（roster 角色 id）：契约物化时按 role_id 刷新
 *     name / persona / kind ⇒ MCP 建的角色若撞上同名 roster 角色，**下次契约物化会把它的档案刷掉**；
 *   - 角色名可能是中文（人格局名）⇒ 直接当 role_id 会把非 ASCII 拼进行 id。
 *   ⇒ `mcp_` 前缀 + ASCII slug + 名字哈希：既与 roster 角色 id 隔开，又同名稳定（重名登记幂等）。
 */
export function mcpCharacterRoleId(name: string): string {
  const slug =
    name
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'role';
  return `${MCP_ROLE_ID_PREFIX}${slug}_${fnv1aHex(name)}`;
}

/** 读某副本的角色行 → 角色视图（脏行跳过）。 */
function readInstanceCharacters(db: SqliteDatabaseLike, instanceId: string): CharacterView[] {
  const records = loadCharacters(db, { instanceId });
  const characters: CharacterView[] = [];
  for (const record of records) {
    const view = recordToCharacterView(record);
    if (view) characters.push(view);
  }
  return characters;
}

/**
 * 把某副本的角色行发布进该副本的**实体镜像**（驾驶面按项目取数要看得到它们）。
 *
 * why 合并而不是整份 publish：整份 publish 会把这个副本**已有**的单位 / 任务 / 会话抹掉。
 */
function publishInstanceCharacters(
  store: CoreStore,
  instanceId: string,
  characters: readonly CharacterView[],
): void {
  if (characters.length === 0) return;
  const existing = readInstanceEntities(store, instanceId);
  const merged = new Map<string, CharacterView>();
  for (const character of existing.characters) merged.set(character.id, character);
  for (const character of characters) merged.set(character.id, character);
  publishInstanceEntities(store, instanceId, {
    ...existing,
    characters: [...merged.values()],
  });
}

/**
 * 造「把角色登记到指定副本」的口（@since task_1798582816926_20 · 断点②）。
 *
 * ============ 走既有物化通道，不自造写路径 ============
 *   落库复用 `materializeRosterCharacters`（幂等 + 容量守门 + 行级约定都在那一份里），
 *   可见性复用镜像发布（与默认角色物化同一手法）⇒ 驾驶面按项目取数看得到它，
 *   派单守门（`resolveCharacterInstanceOrNull`）也据此解析出它的归属副本。
 *
 * @param options 依赖。
 * @returns 登记口（成功 = 角色视图；失败 = 稳定错误码）。
 */
export function createProjectCharacterMaterializer(
  options: ProjectRoleMaterializerOptions,
): (spec: ProjectCharacterSpec) => ProjectCharacterRegistration {
  const logger = options.logger ?? ((): void => undefined);
  return (spec: ProjectCharacterSpec): ProjectCharacterRegistration => {
    const instanceId = typeof spec?.instanceId === 'string' ? spec.instanceId.trim() : '';
    if (instanceId.length === 0) {
      return { ok: false, code: 'invalid_arguments', error: '目标副本 id 不能为空' };
    }
    if (instanceId === DEFAULT_INSTANCE_ID) {
      return {
        ok: false,
        code: 'invalid_arguments',
        error: `默认沙盒（${DEFAULT_INSTANCE_ID}）是建档的缺省归属 —— 不用显式指定`,
        hint: '不传目标副本就是建在默认沙盒；显式指定只用于「已注册项目 / 其它既有副本」',
      };
    }
    if (options.instanceExists && !options.instanceExists(instanceId)) {
      return {
        ok: false,
        code: 'not_found',
        error: `副本「${instanceId}」不存在（既不是已注册项目，也不是既有实例）`,
        hint: '先用 stratix_project_register 登记项目，或换一个既有实例 id',
      };
    }
    const name = typeof spec?.name === 'string' ? spec.name.trim() : '';
    if (name.length === 0) {
      return { ok: false, code: 'invalid_arguments', error: '角色名不能为空' };
    }
    const agentKind = typeof spec?.agentKind === 'string' ? spec.agentKind.trim() : '';
    if (agentKind.length === 0) {
      return { ok: false, code: 'invalid_arguments', error: '角色必须绑定一种 CLI agent 种类' };
    }

    // 重名快筛（与 core 同一份判定口径）：该副本里已有同名角色 ⇒ 零副作用拒收。
    const existing = readInstanceCharacters(options.db, instanceId);
    if (hasDuplicateCharacterName(existing, name)) {
      return {
        ok: false,
        code: 'duplicate',
        error: `副本「${instanceId}」里已有同名角色「${name}」`,
        hint: '换一个名字（同名不重复建；项目默认角色物化出来的也算同名）',
      };
    }

    // 物化（幂等 + 容量守门都在这一份里）。
    const materialized = materializeRosterCharacters(options.db, {
      instanceId,
      roles: [
        {
          id: mcpCharacterRoleId(name),
          name,
          persona: typeof spec.persona === 'string' ? spec.persona : '',
          agentKind,
          level: 1,
          experience: 0,
          contextEnabled: true,
          ...(spec.skinId ? { skinId: spec.skinId } : {}),
          ...(spec.model ? { model: spec.model } : {}),
        },
      ],
      logger,
    });
    if (materialized.skipped) {
      return {
        ok: false,
        code: 'internal_error',
        error: `角色登记未落地（物化跳过：${materialized.reason ?? '未知原因'}）`,
        hint: '查任务库是否可读写',
      };
    }
    const characterId = materialized.created[0] ?? materialized.refreshed[0] ?? materialized.unchanged[0];
    if (!characterId) {
      return {
        ok: false,
        code: 'internal_error',
        error: `角色登记未落地（物化没有产出角色行）`,
      };
    }
    // 权威事实在库里：读回那一行（不拿回执当真相）。
    const character =
      readInstanceCharacters(options.db, instanceId).find((item) => item.id === characterId) ??
      null;
    if (!character) {
      return { ok: false, code: 'internal_error', error: '角色登记后读不回档案' };
    }
    // 发布进该副本的实体镜像（驾驶面按项目取数要看得见它 ⇒ 派单守门才解析得到归属）。
    publishInstanceCharacters(options.store, instanceId, readInstanceCharacters(options.db, instanceId));
    logger(`[project-roles] 副本 ${instanceId} 登记角色「${name}」：${character.id}`);
    return { ok: true, character };
  };
}
