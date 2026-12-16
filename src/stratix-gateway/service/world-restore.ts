/**
 * 文件职责：**service 进程的世界态恢复**（前后端分离 A4 / task_080）——
 *   启动时把 service 侧 SQLite 的角色档案读回来，投影成 core 世界态里的
 *   「角色 + 战场单位」，让 MCP / 外部 client 看到的不是空世界。
 *   **外加：启动对账**（@since task_1797399463686_10）—— 服务启动这一拍把
 *   「在途任务 / 存活 worker 进程 / 磁盘工作区」三方对一遍账（详见
 *   app/services/task-workspace-reconcile.ts）。
 * 输入：一个库句柄（SqliteDatabaseLike）+ 世界态持有者（CoreStore）。
 * 输出：恢复结果（角色数 / 单位数 / 脏行数），并把角色与单位写进 store。
 * 禁止事项：
 *   1. 在这里自己写一份「记录 → 角色」的映射 —— 翻译只有一份，在
 *      app/services/persistence/character-record.ts（渲染侧与服务侧共用）；
 *   2. 绕过 core 直接改业务字段 —— 这里只做**启动恢复注入**（与渲染侧 boot 同一动作：
 *      写 characters / units 两个数组），相位与等级等业务字段仍由 core 裁决；
 *   3. 恢复失败时抛出去打断启动 —— 读档坏了降级成空世界 + 一行警告，
 *      绝不让服务起不来（与渲染侧 game-save-coordinator 同一口径）；
 *   4. 恢复站位（战场坐标）—— 坐标真相在世界层，service 进程没有战场，站位种子不归这里；
 *   5. 在这里做对账的判据 —— 判据只有一份，在
 *      app/services/task-workspace-reconcile.ts；这里只是**挂载点**。
 *
 * why 需要这一步（A4 的核心痛点）：
 *   service 进程持有 core runtime 后，MCP 看到的就是**这份**世界态。若启动时不恢复角色，
 *   每次重启 MCP 都会看到 units 0 —— 那正是本单要消解的痛点。
 *   角色档案是 service 侧 SQLite 的 characters 表（铁律 6：SQLite 只由 service 进程打开写）。
 *
 * @since v3.43（task_080 / service-split A4）。
 * @since task_1797399463686_10（启动对账挂载点：跨重启三方一致）。
 */

import { filterCharactersWithinCapacity } from '../../app/services/persistence/capacity-limits';
import { buildRestoreInjection } from '../../app/services/persistence/character-record';
import {
  ensureGameSaveTables,
  loadGameSnapshot,
  upsertCharacters,
  type PersistedCharacterRecord,
  type SqliteDatabaseLike,
} from '../../app/services/persistence/game-save-dao';
import { resolveRuntimePaths } from '../../app/services/runtime-paths';
import type { TaskArtifactRescue } from '../../app/services/task-artifact-rescue';
import { createNodeTaskArtifactRescue } from '../../app/services/task-artifact-rescue-node';
import {
  reconcileTaskWorkspacesOnStartup,
  type TaskWorkspaceReconcileReport,
} from '../../app/services/task-workspace-reconcile-node';
import type { CoreStore } from '../../core/store';

/** 恢复结果（供启动日志与测试断言用）。 */
export interface WorldRestoreResult {
  /** 恢复进 store 的角色数。 */
  readonly characters: number;
  /** 恢复进 store 的战场单位数（角色单位，与建档时同一投影）。 */
  readonly units: number;
  /** 库里读到的行数（脏行 / 超上限被丢弃的行也计入）。 */
  readonly records: number;
  /**
   * 启动对账句柄（跨重启三方对账；@since task_1797399463686_10）。
   *
   * 为什么挂在恢复结果里：调用方（开机那一拍）等得到「对账已收完」这件事，
   *   不用再猜对账什么时候跑完。
   */
  readonly reconcile?: Promise<TaskWorkspaceReconcileReport | null>;
}

/** 启动对账的可选参数（缺省 = 自动跑一次）。 */
export interface WorldRestoreReconcileOptions {
  /** 数据根（缺省 = `resolveRuntimePaths()` 的 dataDir —— 与 gateway 组合根同一份）。 */
  readonly dataDir?: string;
  /** 明确关掉启动对账（缺省 = 开）。 */
  readonly enabled?: boolean;
  /**
   * 强制跑（单测用）。
   *
   * why 需要它：启动对账默认**不在单测进程里自动跑** —— 它要摸真机数据目录
   *   （`~/.local/share/stratix`），单测跑它会污染真机现场。
   */
  readonly force?: boolean;
  /** 打捞口（规则①）；缺省 = 造一个 Node 真实现（现场保存到 `<dataDir>/task-artifacts/`）。 */
  readonly rescueTaskArtifacts?: TaskArtifactRescue;
}

/**
 * 从库里恢复世界态（角色 + 单位）到 store。
 *
 * 幂等：同一个 id 已在 store 里就跳过（不重复投影单位）。
 * 失败不抛：读档出错 → 空世界 + 警告（服务照常启动）。
 *
 * @since task_1797399463686_10：顺带在这里挂**启动对账**（跨重启三方一致）——
 *   对账是「服务启动恢复」的义务（读档恢复的同一拍），不是 boot 的额外工序；
 *   合同 forbid 改 boot.ts ⇒ 调用点挂在这里（恢复路径的入口）。
 */
export function restoreWorldFromDatabase(
  store: CoreStore,
  db: SqliteDatabaseLike,
  logger: (line: string) => void = (line) => console.warn(line),
  reconcileOptions?: WorldRestoreReconcileOptions
): WorldRestoreResult {
  let records = 0;
  let characters = 0;
  let units = 0;

  try {
    const snapshot = loadGameSnapshot(db);
    records = snapshot.characters.length;
    const injection = buildRestoreInjection(snapshot);

    store.setState((current) => {
      const knownCharacterIds = new Set(current.characters.map((character) => character.id));
      const knownUnitIds = new Set(current.units.map((unit) => unit.id));
      const restoredCharacters = injection.characters.filter(
        (character) => !knownCharacterIds.has(character.id)
      );
      const restoredUnits = injection.units.filter((unit) => !knownUnitIds.has(unit.id));
      characters = restoredCharacters.length;
      units = restoredUnits.length;
      if (restoredCharacters.length === 0 && restoredUnits.length === 0) return current;
      return {
        ...current,
        characters: [...current.characters, ...restoredCharacters],
        units: [...current.units, ...restoredUnits],
      };
    });
  } catch (error) {
    logger(
      `[service] 世界态恢复失败，降级为空世界：${error instanceof Error ? error.message : String(error)}`
    );
    return { characters: 0, units: 0, records: 0, reconcile: startWorkspaceReconcile(db, reconcileOptions, logger) };
  }

  return { characters, units, records, reconcile: startWorkspaceReconcile(db, reconcileOptions, logger) };
}

/**
 * 启动对账的起跑线（世界恢复路径上的挂载点）。
 *
 * 口径：
 *   - **失败不抛**：对账坏了只记日志，服务照常启动（与恢复降级同款纪律）；
 *   - **单测进程不自动跑**：它要摸真机数据目录（`~/.local/share/stratix`），
 *     单测跑它会污染真机现场 ⇒ 单测要跑就显式 `force: true`（并给临时 dataDir）；
 *   - **数据根缺省 = `resolveRuntimePaths()` 的 dataDir** —— 与 gateway 组合根
 *     （`src/stratix-gateway/index.ts`）同一份真相源。
 */
function startWorkspaceReconcile(
  db: SqliteDatabaseLike,
  options: WorldRestoreReconcileOptions | undefined,
  logger: (line: string) => void
): Promise<TaskWorkspaceReconcileReport | null> {
  if (options?.enabled === false) return Promise.resolve(null);
  const forced = options?.force === true;
  if (!forced && process.env.NODE_ENV === 'test') return Promise.resolve(null);

  let dataDir: string;
  try {
    dataDir = options?.dataDir ?? resolveRuntimePaths().dataDir;
  } catch (error) {
    logger(
      `[service] 启动对账跳过（数据根解析失败）：${error instanceof Error ? error.message : String(error)}`
    );
    return Promise.resolve(null);
  }

  return reconcileTaskWorkspacesOnStartup({
    dataDir,
    db,
    rescueTaskArtifacts:
      options?.rescueTaskArtifacts ?? createNodeTaskArtifactRescue({ dataDir, logger }),
    logger,
  })
    .then((report) => {
      const stats = report.plan.stats;
      if (stats.rescues + stats.deaths + stats.orphans + report.plan.liveWithoutTask.length > 0) {
        logger(
          `[service] 启动对账：打捞 ${stats.rescues} 条、判死 ${stats.deaths} 条、` +
            `孤儿 worktree ${stats.orphans} 条、判死后仍在跑 ${report.plan.liveWithoutTask.length} 条`
        );
      }
      for (const gap of report.gaps) logger(`[service] 启动对账缺口：${gap}`);
      return report;
    })
    .catch((error) => {
      logger(`[service] 启动对账失败（不影响服务启动）：${error instanceof Error ? error.message : String(error)}`);
      return null;
    });
}

/**
 * 把恢复基线的角色记录**回写**进 characters 表（@since task_210_06）。
 *
 * why 需要这一步（与 restoreWorldFromDatabase 配对的「水合反向补齐」）：
 *   专用服务拓扑里 characters 表**没有写入点**（渲染侧落库被 `!remote` 拦住，
 *   service storage 只写 tasks / chat / exp / sessions）—— 角色跨重启的唯一事实源是
 *   world-snapshot.json。若只把快照角色水合进 store（MCP 看得见）而不落库，
 *   `project.enter` 的读侧（loadCharacters 按 COALESCE 读库）就会读到 0 行 ⇒
 *   整份替换把角色 / 单位 / 任务擦掉 —— task_210_06 的真实事故（registry 3 角色，UI 同副本 0）。
 *   回写后，任意进入 / 切回副本（store 已被上一份副本整份替换时）都能从库里读回角色。
 *
 * 口径：
 *   - **upsert 幂等**：同 id 覆盖字段；`instance_id` 走 upsert 的 `COALESCE(excluded, 原值)`
 *     —— 快照记录的归属（task_210_06 起随档序列化；老档缺键 = 无归属）为 NULL 时
 *     已有行的归属**原样保留**（步 N2「落库不改写」），缺行按记录落（无归属落 NULL，
 *     = 按读侧 COALESCE 归默认沙盒，与恢复后的运行态视图同款口径）；
 *   - **容量护栏**：新行走 M2-08 的既有守门（老行改档照写、新行超上限拒入），
 *     与 Electron 侧唯一角色写库通道同一口径；
 *   - **失败不抛**：回写失败降级成一行警告，服务照常启动（读档恢复不因回写卡死）。
 *
 * @returns 实际写入（含更新）的行数；失败 / 空清单返回 0。
 */
export function writeBackRestoredCharacters(
  db: SqliteDatabaseLike,
  records: readonly PersistedCharacterRecord[],
  logger: (line: string) => void = (line) => console.warn(line)
): number {
  if (records.length === 0) return 0;
  try {
    ensureGameSaveTables(db);
    const { accepted, rejected } = filterCharactersWithinCapacity(db, records);
    if (accepted.length > 0) upsertCharacters(db, accepted);
    if (rejected.length > 0) {
      logger(
        `[service] 恢复基线回写：${rejected.length} 个新角色超容量上限未入库（${rejected.join(', ')}）`
      );
    }
    return accepted.length;
  } catch (error) {
    logger(
      `[service] 恢复基线回写失败（不影响服务，project.enter 读侧将读不到这些角色）：${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return 0;
  }
}
