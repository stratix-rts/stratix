/**
 * 文件职责：切副本的 **node 侧 IO 适配**（task_179 / M1-05）—— 给 `InstanceLoaderPort`
 *   实现（instance-loader.ts）提供两件有 IO 的零件：
 *   ① 路径可达性判定（`nodePathExists`）；
 *   ② 实例数据源（`createSqliteInstanceDataSource`）—— 恢复前先把本副本的孤儿 running
 *      任务对账为 failed，再从**真实的 SQLite 行**读出 characters / units / sessions / tasks，
 *      配上**内存态**的 missions，整份交给 store。
 * 输入：一个 better-sqlite3 兼容的数据库连接（SqliteDatabaseLike）+ mission 来源口。
 * 输出：InstanceDataSource 实现 / 路径判定函数。
 * 禁止事项：
 *   1. 在这里做业务判断（副本能不能进、任务能不能派）—— 那是 core 裁决 + 端口实现的职责；
 *   2. 改表结构 / 加列 —— **M1 零 DDL**（design §7.1 M1-16 验收③）：
 *      库里没有 instance_id 列，行按「全局行」进出（默认沙盒 = 现有全部数据）；
 *   3. 造数据 —— 读不到就是读不到（空集合），不编造角色 / 任务 / 会话；
 *   4. 直接写 store —— 内存态仍只由端口实现经 store.replaceEntities 落（一次写入一次广播）；
 *      这里唯一的写是 SQLite 孤儿任务终态对账，不重跑任务、不发执行事件。
 *
 * why 行 → 视图的翻译住在这里而不是 DAO：DAO 只搬数据（行 ↔ 持久化记录），
 *   「持久化记录 ↔ core 视图」是**core 契约的形状**，归 app 层的翻译件（与 character-record.ts 同源纪律）。
 *
 * ============ 副本维度：读口按 instance 过滤（@since v3.3，task_198 / M2-01）============
 *   进副本 A 只读到 A 的行（`COALESCE(instance_id, 'wsp_sandbox')` 命中口径 —— 步 N2）；
 *   旧行（`instance_id IS NULL`）语义上归默认沙盒 ⇒ 存量数据在切副本后**照常读得到**。
 *
 * ============ 步 N6：roster 物化（@since v3.3，task_202 / M2-05）============
 *   **物化点就在这个读口**：进入副本时，先把该副本根下 `.stratix/roster` 声明的角色
 *   **投影**成该副本的 `characters` 行（契约 → 运行层，**单向**；步 N6），再读。
 *   why 在读之前：物化出来的行**正是本副本要读的行** ⇒ 物化与读同一处
 *   ⇒ 不会出现「行建了、这次进副本却看不到」的错位。
 *   why 落在 node 侧：读盘（fs）+ 落库（sqlite）两半的 IO 都在这一层（分层铁律）。
 *   幂等：重复进入 ⇒ 零重复行（复合唯一索引 `(role_id, instance_id)` 兜底）。
 *   默认沙盒**不物化**（历史数据的 catch-all；把沙盒存量归入项目是步 N7 的显式迁移动作）。
 *
 * @since v3.3（task_179 / M1-05）。
 */

import { existsSync } from 'fs';

import { MAX_CHARACTERS_PER_INSTANCE } from '../../../core/capacity';
import { toCharacterUnit } from '../../../core/character';
import type { EntitySnapshot } from '../../../core/store';
import {
  MAX_SESSIONS,
  MAX_TASKS,
  type CharacterTask,
  type CharacterView,
  type MissionView,
  type ProjectInstanceId,
  type SessionRecord,
  type UnitView,
} from '../../../core/types';
import {
  appendTaskArtifactNotice,
  taskArtifactRescueNotice,
  type TaskArtifactRescue,
} from '../task-artifact-rescue';

import { recordToCharacterView } from './character-record';
import { ensureGameSaveTables, loadCharacters, type SqliteDatabaseLike } from './game-save-dao';
import type {
  InstanceCharactersProvider,
  InstanceDataSource,
  InstanceMissionsProvider,
} from './instance-loader';
import { materializeInstanceRoster } from './roster-materializer';
import { listSessionRecords, type PersistedSessionRecord } from './session-dao';
import { TASK_HISTORY_LOAD_LIMIT } from './task-record';
import {
  ensureCharacterTasksTable,
  loadRecentTasks,
  loadRunningTasks,
  upsertTask,
  type PersistedTaskRecord,
} from './task-record-dao';

/** service 消失后遗留 running 行的统一失败原因（沿用既有 failed 终态，不扩状态词表）。 */
export const ORPHAN_TASK_INTERRUPT_REASON = '服务重启导致执行中断';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 路径可达性判定（node 侧）。
 *
 * why 吞掉异常返回 false：判定本身**不能抛** —— 路径不可达是一个**事实**（status = missing），
 *   不是错误（用户把目录挪了而已，HUD 要的是「路径已移动」的修复入口，不是异常栈）。
 */
export function nodePathExists(path: string): boolean {
  if (!path) return false;
  try {
    return existsSync(path);
  } catch {
    return false;
  }
}

// ============================================================================
// 行 → 视图（纯映射）
// ============================================================================

/** 持久化任务行 → core 任务视图（只带 core 契约上的字段；artifacts / pipelineId 是存储件的事）。 */
export function toCharacterTask(record: PersistedTaskRecord): CharacterTask {
  return {
    id: record.id,
    characterId: record.characterId,
    prompt: record.prompt,
    status: record.status,
    output: record.output,
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    ...(record.plan ? { plan: record.plan } : {}),
    ...(record.missionId ? { missionId: record.missionId } : {}),
    ...(record.timeoutMs !== undefined ? { timeoutMs: record.timeoutMs } : {}),
    ...(record.idleTimeoutMs !== undefined ? { idleTimeoutMs: record.idleTimeoutMs } : {}),
    ...(record.maxOutputEvents !== undefined ? { maxOutputEvents: record.maxOutputEvents } : {}),
    ...(record.driver !== undefined ? { driver: record.driver } : {}),
  };
}

/** 持久化会话行 → core 会话摘要视图（refId 空 = 无关联，不带这个键）。 */
export function toSessionRecord(record: PersistedSessionRecord): SessionRecord {
  return {
    id: record.id,
    kind: record.kind,
    title: record.title,
    participants: [...record.participants],
    status: record.status,
    ...(record.refId ? { refId: record.refId } : {}),
    createdAt: record.createdAt,
    lastEventAt: record.lastEventAt,
    closedAt: record.closedAt,
    eventCount: record.eventCount,
  };
}

// ============================================================================
// 实例数据源（SQLite 行 → 整份快照）
// ============================================================================

export interface SqliteInstanceDataSourceOptions {
  /**
   * mission 来源（**纯内存态** —— mission 是纯内存状态机，不落库，design §1.2.1 的注释）。
   * 缺省 = 该副本没有编组任务（空集合）—— 读口不编造。
   */
  readonly missions?: InstanceMissionsProvider;
  /**
   * 角色档案的**运行态**来源（@since task_210_06 —— 见 InstanceCharactersProvider 的注释）。
   *
   * 专用服务拓扑里 characters 表没有写入点（角色跨重启的唯一事实源是 world-snapshot.json，
   * 开机水合进 core store）⇒ 读口必须把这份运行真相读进来，否则 `project.enter`
   * 的整份替换会把水合好的角色 / 单位 / 任务擦掉（task_210_06 真实事故）。
   *
   * 合并口径：**store 先占位，库行按 id 补缺**（与 boot 恢复「快照先到先占、库补缺」同款）：
   *   - store 侧已按副本过滤（provider 口径），库行继续走 COALESCE 读侧 —— 双侧都不串副本；
   *   - store 赢 id 冲突：store 是运行期裁决后的最新真相（改名 / 升级 / 会话绑定都在它身上），
   *     库行是渲染侧旧档案，拿它覆盖运行态 = 状态回退；
   *   - 每副本上限照旧（MAX_CHARACTERS_PER_INSTANCE），store 排前（运行真相优先可见）；
   *   - 脏行（id / name 为空）照旧跳过 —— 不编造档案。
   * 缺省 = 只读库（嵌入式旧口径，行为不变）。
   */
  readonly characters?: InstanceCharactersProvider;
  /** 每个角色最多读回多少条任务（缺省 = TASK_HISTORY_LOAD_LIMIT = 20，与历史面板同窗口）。 */
  readonly taskWindow?: number;
  /**
   * 副本项目根解析口（**步 N6 物化要用**：roster 在副本根的 `.stratix/roster`）。
   *
   * 缺省 = 不物化（没有根 ⇒ 不知道该读哪份 roster ⇒ 什么都不做，不猜）。
   */
  readonly resolveInstanceRoot?: (instanceId: ProjectInstanceId) => string | undefined;
  /** 孤儿 running 任务的工作区现场保存口；复用 task_163 的 Node 实现，由 service 组合根注入。 */
  readonly rescueTaskArtifacts?: TaskArtifactRescue;
  /** 终态时间戳来源（测试可注入固定值）。 */
  readonly now?: () => number;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
}

/**
 * 造 SQLite 侧的实例数据源。
 *
 * ★ **副本归属口径**（@since v3.3，task_198 / M2-01）：库里已有 `instance_id` 列 ⇒
 *   读口**按副本过滤**（`COALESCE(instance_id, 'wsp_sandbox')` 命中）⇒ 进副本 A 只读到 A 的行，
 *   旧行（`instance_id IS NULL`）语义上归默认沙盒 ⇒ 存量数据在切副本后照常读得到。
 *
 * ★ **步 N6 物化**（@since v3.3，task_202 / M2-05）：读之前先把该副本的 roster 角色物化成行
 *   （契约 → 运行层，单向；详见文件头与 roster-materializer.ts）。
 */
export function createSqliteInstanceDataSource(
  db: SqliteDatabaseLike,
  options: SqliteInstanceDataSourceOptions = {}
): InstanceDataSource {
  const taskWindow = options.taskWindow ?? TASK_HISTORY_LOAD_LIMIT;

  /**
   * 进程消失时执行环随之消失，running 已不可能再收到终态。恢复时只做「保存现场 → failed」，
   * 绝不重新入队或调用 transport。任务派发 cwd 的唯一口径是活跃副本项目根，因此在其所属
   * 副本恢复时，resolveInstanceRoot(instanceId) 就是这条中断任务最后的执行 cwd。
   */
  const reconcileOrphanedTasks = async (
    instanceId: ProjectInstanceId,
    cwd: string | undefined
  ): Promise<void> => {
    for (const task of loadRunningTasks(db, { instanceId })) {
      let output = ORPHAN_TASK_INTERRUPT_REASON;
      if (options.rescueTaskArtifacts && cwd) {
        try {
          const rescued = await options.rescueTaskArtifacts({
            taskId: task.id,
            cwd,
            // 原执行进程的内存 recorder 已消失；落盘事件不属于本对账口径，空日志不伪造现场。
            sessionLog: '',
          });
          if (rescued) {
            output = appendTaskArtifactNotice(output, taskArtifactRescueNotice(cwd, rescued));
          }
        } catch (error) {
          // 现场保存是旁路：即便注入件违约抛错，也必须把孤儿任务落到 failed。
          options.logger?.(
            `[instance-loader] 孤儿任务现场保存失败（${task.id}）：${describe(error)}`
          );
        }
      }
      upsertTask(db, {
        ...task,
        status: 'failed',
        output,
        endedAt: (options.now ?? Date.now)(),
      });
    }
  };

  const read = async (instanceId: ProjectInstanceId): Promise<EntitySnapshot> => {
    // 建表兜底（幂等）：老库 / 测试库上直接调也能读，不要求调用方先建表。
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);

    // 步 N6：契约 → 运行层的物化（roster → 本副本的 characters 行）。
    //   why 在读之前：物化出来的行正是本副本要读的行 ⇒ 不会「建了却看不到」。
    //   why 对沙盒不做：沙盒是历史数据的 catch-all（物化会与存量行撞车）——
    //     把沙盒存量归入某个项目是步 N7 的显式迁移动作，不在这里悄悄做。
    const projectRoot = options.resolveInstanceRoot?.(instanceId);
    if (projectRoot) {
      materializeInstanceRoster(db, {
        instanceId,
        projectRoot,
        ...(options.logger ? { logger: options.logger } : {}),
      });
    }

    // 在构造恢复快照之前对账：本次读回的内存态与 SQLite 都直接看到 failed。
    await reconcileOrphanedTasks(instanceId, projectRoot);

    // 角色档案 = **store 运行真相先占位 + 库行按 id 补缺**（task_210_06，口径见 options.characters）。
    //   专用服务拓扑里 characters 表没有写入点：只读库会把开机水合好的角色读没
    //   ⇒ units（同一投影）与 tasks（按角色循环读）一起归零，replaceEntities 再整份擦掉。
    const characters: CharacterView[] = [];
    const knownCharacterIds = new Set<string>();
    for (const view of options.characters?.(instanceId) ?? []) {
      // 上限 = **每副本**口径（本 loader 只读该副本的行）。
      if (characters.length >= MAX_CHARACTERS_PER_INSTANCE) break;
      // 脏行（id / name 为空）跳过 —— 与 buildRestoreInjection 同一口径（不编造档案）。
      if (!view.id || !view.name) continue;
      if (knownCharacterIds.has(view.id)) continue;
      knownCharacterIds.add(view.id);
      characters.push(view);
    }
    for (const record of loadCharacters(db, { instanceId })) {
      // 上限 = **每副本**口径（本 loader 只读该副本的行）。
      if (characters.length >= MAX_CHARACTERS_PER_INSTANCE) break;
      // store 已占位的 id 由 store 赢（运行真相优先，见 options.characters 注释）。
      if (knownCharacterIds.has(record.id)) continue;
      const view = recordToCharacterView(record);
      // 脏行（id / name 为空）跳过 —— 与 buildRestoreInjection 同一口径（不编造档案）。
      if (view) {
        knownCharacterIds.add(view.id);
        characters.push(view);
      }
    }
    const units: UnitView[] = characters.map(toCharacterUnit);

    const sessions: SessionRecord[] = listSessionRecords(db, {
      limit: MAX_SESSIONS,
      instanceId,
    }).map(toSessionRecord);

    // 任务按角色读（character_tasks 表以 character_id 分片）—— 逐角色取最近窗口，
    // 再按总量截到 MAX_TASKS（随 WorldState 全量广播，体积必须有界）。
    const tasks: CharacterTask[] = [];
    for (const character of characters) {
      for (const record of loadRecentTasks(db, character.id, taskWindow, { instanceId })) {
        if (tasks.length >= MAX_TASKS) break;
        tasks.push(toCharacterTask(record));
      }
      if (tasks.length >= MAX_TASKS) break;
    }

    const missions: readonly MissionView[] = options.missions?.(instanceId) ?? [];

    // 盖上实例归属：**内存态**里每个实体都该说清自己属于谁
    //   （下游按 instanceId 过滤 —— M1-10 的桥接层过滤靠的就是这个字段）。
    return {
      missions: missions.map((mission) => ({ ...mission, instanceId })),
      tasks: tasks.map((task) => ({ ...task, instanceId })),
      sessions: sessions.map((session) => ({ ...session, instanceId })),
      characters: characters.map((character) => ({ ...character, instanceId })),
      units: units.map((unit) => ({ ...unit, instanceId })),
    };
  };

  return { read };
}
