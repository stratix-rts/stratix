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

import type { CoreStore } from '../../core/store';
import type { CharacterView } from '../../core/types';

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
    const records = loadCharacters(options.db, { instanceId: projectId });
    const characters: CharacterView[] = [];
    for (const record of records) {
      const view = recordToCharacterView(record);
      if (view) characters.push(view);
    }
    if (characters.length === 0) return;
    // 合并进该实例**已有**的镜像桶（整份 publish 会把这个项目已有的单位抹掉）。
    const existing = readInstanceEntities(options.store, projectId);
    const merged = new Map<string, CharacterView>();
    for (const character of existing.characters) merged.set(character.id, character);
    for (const character of characters) merged.set(character.id, character);
    publishInstanceEntities(options.store, projectId, {
      ...existing,
      characters: [...merged.values()],
    });
  };
}
