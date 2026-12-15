/**
 * 文件职责：**任务账本投影服务**（SAC 域一 L1 交付二）—— SQLite 权威 →
 *   `<ledgerDir>/<project>/tasks/<id>.md` 分域文件投影（W3 起：project = 任务行的
 *   instanceId，缺省 `default`；W3 之前的单目录 `<ledgerDir>/tasks/` 由本文件的
 *   迁移口在构造时自动搬到 `default` 分域，幂等）。
 *   文件投影的三个口：
 *   ① `syncTask(row)`：单任务重渲染 + 原子写（tmp + rename）——**fire-and-forget**：内部全部
 *      try/catch，失败只 logger.warn，绝不向上抛（稳定性红线：投影失败不影响主事务）；
 *   ② `rebuildAll()`：全量重建（读库 → 按行所属分域逐任务渲染；先落 `.rebuilding` 哨兵，
 *      中断可重跑；已存在文件的 `## notes` 段保留；库里已消失的孤儿投影**按分域**清除）；
 *   ③ `verifyAll()`：全量哈希比对（期望 = compose(库渲染, 现有 notes)），报告漂移清单。
 * 输入：ledgerDir（= `<dataDir>/ledger`，owner 已定 dataDir，不进 git）+ 只读库句柄
 *   （rebuild / verify 用；缺省 = 只有 syncTask 可用）+ 日志口。
 * 输出：LedgerProjectionService 三个口 + rebuild / verify 的报告形状。
 * 禁止事项：
 *   1. 让 syncTask 抛错 —— 它跑在任务写路径的**提交成功之后**，抛错 = 把派生物的失败
 *      绑架成主事务的失败（storage.persistTaskStrict 的认领路径尤其不许）；
 *   2. 在这里改库 —— 本服务对 SQLite **只读**（listTaskPage 的现成读口），投影是派生物；
 *   3. 自己解析 task_meta / 自造行映射 —— 行 → LedgerTaskRow 只认 core 的
 *      ledgerTaskRowFromRecord，分页只认 DAO 的 listTaskPage（同一真相，防两处漂移）；
 *   4. 全量一次性读进内存 —— rebuild / verify 走 keyset 分页（每页 ≤100），万级任务也只
 *      常驻一页 + 一组已见 id（id 集合是唯一增长的内存，字符串 id 量级可控）。
 *
 * ============ 哨兵语义（`.rebuilding`）============
 * rebuildAll：先写哨兵 → 分页重建 → **成功收尾**才撤哨兵（中途抛错哨兵留下 = 「上次重建
 *   没跑完」的显式痕迹，人看得见、重跑也安全 —— 重建本身幂等）。syncTask 见哨兵在就跳过
 *   （重建正在整批覆盖，单点同步只会写进会被覆盖的旧快照；跳过只告警一次，不刷日志）。
 *
 * ============ 陈旧哨兵自愈（SAC FIX6 · L1-M2）============
 * 修前的缺口：一次失败的 rebuild 留下的哨兵**没人清** —— syncTask 见哨兵就永久跳过，
 *   投影全量停更，唯一恢复路径（一次成功的 rebuild）没人知道要跑。修后哨兵带持有者
 *   pid；syncTask / 服务构造（引擎启动）遇到**陈旧**哨兵（持有进程已死 / 旧格式无 pid /
 *   超 TTL）即清理 + 告警，恢复同步。活哨兵（持有进程还在重建）照旧跳过。
 *
 * @since SAC L1（合同 designs-2026-12-09/sac/specs/L1-ledger-projection.md）。
 */

import fs from 'fs';
import path from 'path';

import {
  LEDGER_REBUILD_SENTINEL,
  composeLedgerFile,
  extractLedgerNotes,
  ledgerTaskFileName,
  ledgerTaskRowFromRecord,
  type LedgerTaskRow,
} from '../../core/ledger/ledger-projection';

import type { SqliteDatabaseLike } from './persistence/game-save-dao';
import {
  listTaskPage,
  type TaskPageFilter,
  type TaskResultView,
} from './persistence/task-record-dao';
import { canonicalProjectId } from './project-data-paths';

// ============================================================================
// 形状（导出供单测断言与 CLI 对齐口径）
// ============================================================================

/** 一条漂移：mismatch = 内容不一致；missing = 库里有、投影没有；orphan = 投影有、库里没有。 */
export interface LedgerDriftEntry {
  readonly taskId: string;
  /** 漂移所属分域（W3 起；verify 的报告按域点名，跨域漂移不混在一锅）。 */
  readonly project: string;
  readonly kind: 'mismatch' | 'missing' | 'orphan';
}

/** verifyAll 的报告：ok=false 时 drift 非空（CLI 侧 exit 1）。 */
export interface LedgerVerifyReport {
  readonly ok: boolean;
  /** 与库比对的投影文件数（不含 orphan）。 */
  readonly checked: number;
  readonly drift: readonly LedgerDriftEntry[];
}

/** rebuildAll 的报告。 */
export interface LedgerRebuildReport {
  /** 本次写入的任务投影数（= 库里的任务总数）。 */
  readonly written: number;
  /** 清除的孤儿投影数（任务行已从权威库消失的 .md）。 */
  readonly removedOrphans: number;
}

/** 全量枚举要过三段互斥的状态视图（active ∪ done ∪ failed = 六态全覆盖、不重不漏）。 */
const ENUM_VIEWS: readonly TaskResultView[] = ['active', 'done', 'failed'];

/** 单页上限（DAO 的 listTaskPage 钳到 100 —— 分页纪律照抄，不自造更大的页）。 */
const PAGE_SIZE = 100;

/**
 * 陈旧哨兵的年龄上限（SAC FIX6 · L1-M2，TTL 兜底）：pid 判活为主（持有进程死了就是残留），
 *   TTL 防 pid 复用把残留误判成活重建。rebuild 是分钟级操作（keyset 分页 + 原子写），
 *   1 小时远远有余；超时即视为残留清理。
 */
export const LEDGER_REBUILD_SENTINEL_STALE_MS = 60 * 60 * 1000;

/** 哨兵内容的形状：首行 ISO 时刻，行尾携带持有者 pid（自愈判活的依据）。 */
function sentinelContent(nowMs: number): string {
  return `${new Date(nowMs).toISOString()} pid=${process.pid}\n`;
}

// ============================================================================
// 分域路径层（W3：投影按 project 分目录；只动路径，渲染契约原样）
// ============================================================================

/**
 * 缺省分域名（@since task_1797345040499_19：**项目**是规范名 —— 缺省项目 = `stratix`）。
 *
 * why 从 `default` 改成 `stratix`：owner 2026-12-15 21:43 定案「概念规范名一律叫项目」，
 *   且旧 `wsp_sandbox`（默认沙盒）明确迁移映射为项目 `stratix` —— 分域名也该是同一个名字，
 *   免得账本里出现第三套叫法（`default` / `wsp_sandbox` / `stratix`）。
 */
export const LEDGER_DEFAULT_PROJECT = 'stratix';

/** 分域根段名（分域目录统一挂在 `ledger/projects/<projectId>/` 下）。 */
export const LEDGER_PROJECTS_DIR_NAME = 'projects';

/** CLI 隔离区的目录名（W3 之前就有；分域目录枚举时排除，绝不当域扫）。 */
const ORPHANED_DIR_NAME = 'orphaned';

/**
 * project 段的目录名：**`projects/<projectId>`**（@since task_1797345040499_19）。
 *
 * 三步：
 *   ① **归一到项目 id**：`canonicalProjectId`（旧 `wsp_sandbox` → `stratix`；
 *      其余 `wsp_*` → `stratix`）—— 这一步就是「旧 wsp 前缀 → projects/<id>/ 迁移映射」的读口；
 *   ② 安全化（同 ledgerTaskFileName 的字符白名单）+ 逃逸防护（`.` / `..` 落 `_`）；
 *   ③ 挂到 `projects/` 根段下（分域目录与旁门目录同层会互相扫到 ⇒ 单独一层）。
 *
 * 引擎侧唯一权威（CLI 的救场脚本不能 import 本文件 —— DAO 依赖链），CLI 侧按同口径复制。
 */
export function ledgerProjectDirName(project?: string | null): string {
  const canonical = canonicalProjectId(project);
  const safe = canonical.replace(/[^A-Za-z0-9._-]/g, '_');
  const dirName = safe === '.' || safe === '..' ? '_' : safe;
  return path.join(LEDGER_PROJECTS_DIR_NAME, dirName);
}

/** 某分域的 tasks 目录（`<ledgerDir>/<project|default>/tasks`）。 */
export function ledgerDomainTasksDir(ledgerDir: string, project?: string | null): string {
  return path.join(ledgerDir, ledgerProjectDirName(project), 'tasks');
}

/** rebuild / verify 的可选范围：限定单一分域（缺省 = 全部分域）。 */
export interface LedgerDomainScope {
  readonly project?: string | null;
}

// ============================================================================
// 服务
// ============================================================================

export interface LedgerProjectionService {
  /** 投影根目录（`<dataDir>/ledger`）。 */
  readonly ledgerDir: string;
  /**
   * 单任务重渲染 + 原子写。同步签名、内部 no-throw（fire-and-forget 纪律见文件头）。
   * `project`（W3）：该行所属分域（任务行的 instanceId）——缺省落 `default` 域。
   */
  syncTask(row: LedgerTaskRow, project?: string | null): void;
  /**
   * 全量重建（哨兵保护、notes 保留、孤儿按域清除）。库句柄缺省时拒绝（没有真相源可重建）。
   * `scope.project`（W3）给了 ⇒ 只重建该分域（该域目录之外的文件一眼都不看）；缺省 = 全部域。
   */
  rebuildAll(scope?: LedgerDomainScope): Promise<LedgerRebuildReport>;
  /** 全量哈希比对（`scope.project` 给了 ⇒ 只核对该分域）。库句柄缺省时拒绝。 */
  verifyAll(scope?: LedgerDomainScope): Promise<LedgerVerifyReport>;
}

export interface LedgerProjectionServiceOptions {
  /** 投影根目录（组合根传 `path.join(dataDir, 'ledger')`）。 */
  readonly ledgerDir: string;
  /** 只读库句柄（rebuild / verify 的行来源；缺省 = 只有 syncTask 可用）。 */
  readonly db?: SqliteDatabaseLike | null;
  /** 日志口（投影失败 / 哨兵跳过 / 孤儿清除各记一行）。缺省 console.warn。 */
  readonly logger?: (line: string) => void;
}

/** 同目录原子写：tmp（带 pid 防撞）→ rename（POSIX 原子）——崩了不留半截文件。 */
function atomicWriteFileSync(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

// ============================================================================
// 旧单目录布局迁移（W3 交付四：`ledger/tasks/` → `ledger/projects/stratix/tasks/`，幂等）
// ============================================================================

/**
 * 旧单目录 → default 分域的一次性迁移（幂等：第二次起旧目录不在，直接短路）：
 *   ① `<ledgerDir>/tasks/` 不存在 ⇒ 已分域（或全新部署），无事可做；
 *   ② 存在且 default 域目录不在 ⇒ **整目录 rename**（同盘原子，一次搬完，中途断电不留半态）；
 *   ③ 两者并存 ⇒ 上次迁移被打断 / default 域已有写入：逐文件搬（不撞名的 rename 过去），
 *      撞名的旧副本隔离进 `ledger/orphaned/`（不删任何数据 —— 谁新谁旧现场无法裁决，留痕给人；
 *      default 域那份是权威写路径的产物，以它为准）。
 * 引擎侧触发点：服务构造（= 组合根，引擎启动路径）——「首次跑新版本」即迁移时刻；
 *   rebuild 是兜底（迁移失败的最坏后果 = 旧投影停在旧目录，rebuild 全量重写新布局）。
 */
export function migrateLegacyLedgerLayout(
  ledgerDir: string,
  logger: (line: string) => void
): void {
  const legacyDir = path.join(ledgerDir, 'tasks');
  let legacyEntries: fs.Dirent[];
  try {
    legacyEntries = fs.readdirSync(legacyDir, { withFileTypes: true });
  } catch {
    return; // 旧目录不在（已迁移 / 全新部署）—— 幂等短路
  }
  const defaultTasksDir = ledgerDomainTasksDir(ledgerDir, LEDGER_DEFAULT_PROJECT);
  if (!fs.existsSync(defaultTasksDir)) {
    try {
      fs.mkdirSync(path.dirname(defaultTasksDir), { recursive: true });
      fs.renameSync(legacyDir, defaultTasksDir);
      logger(
        `[LedgerProjection] 旧单目录布局已迁移：ledger/tasks/ → ledger/${LEDGER_DEFAULT_PROJECT}/tasks/`
          + `（${legacyEntries.length} 项）`
      );
    } catch (error: unknown) {
      logger(
        `[LedgerProjection] 旧布局迁移失败（不挡服务；可重跑，rebuild 也能兜底）：`
          + `${error instanceof Error ? error.message : String(error)}`
      );
    }
    return;
  }
  // 双目录并存（上次迁移被打断 / default 域已有写入）：逐文件搬 + 撞名隔离。
  let moved = 0;
  let quarantined = 0;
  const orphanedDir = path.join(ledgerDir, ORPHANED_DIR_NAME);
  for (const entry of legacyEntries) {
    if (!entry.isFile()) continue; // 子目录等非常规项不动（旧布局只有平铺文件，防御性保留）
    const from = path.join(legacyDir, entry.name);
    try {
      const to = path.join(defaultTasksDir, entry.name);
      if (!fs.existsSync(to)) {
        fs.renameSync(from, to);
        moved += 1;
        continue;
      }
      fs.mkdirSync(orphanedDir, { recursive: true });
      fs.renameSync(from, path.join(orphanedDir, entry.name));
      quarantined += 1;
      logger(
        `[LedgerProjection] 迁移撞名（${entry.name}）：default 域已有同名投影，旧副本隔离进 ledger/orphaned/`
      );
    } catch (error: unknown) {
      logger(
        `[LedgerProjection] 迁移单项失败（${entry.name}，残留项下轮再迁）：`
          + `${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  // 空壳撤除（还有残留 = 有单项失败，留着下轮；非空不删 —— 不销毁任何东西）。
  try {
    if (fs.readdirSync(legacyDir).length === 0) fs.rmdirSync(legacyDir);
  } catch {
    /* 读不动 / 删不动就留着，不影响服务 */
  }
  if (moved > 0 || quarantined > 0) {
    logger(
      `[LedgerProjection] 断点续迁完成：搬 ${moved} 项、隔离撞名 ${quarantined} 项`
        + `（旧目录残留项下轮再迁）`
    );
  }
}

/**
 * 旧分域目录 → `ledger/projects/<projectId>/` 的一次性迁移（@since task_1797345040499_19）。
 *
 * 迁什么：迁移期账本的分域名是**实例 id**（`wsp_sandbox` / `wsp_xxxxxxxx`），
 *   落在 `<ledgerDir>/<instanceId>/tasks/`。现在分域名是**项目 id**，落在
 *   `<ledgerDir>/projects/<projectId>/tasks/` ⇒ 旧目录要整体搬一次。
 * 怎么搬：
 *   ① 旧目录不存在 ⇒ 已迁移 / 全新部署（幂等短路）；
 *   ② 目标域目录不在 ⇒ **整目录 rename**（同盘原子，一次搬完）；
 *   ③ 两者并存 ⇒ 逐文件搬；撞名的旧副本隔离进 `ledger/orphaned/`
 *      （不删任何数据 —— 谁新谁旧现场无法裁决，留痕给人）。
 *
 * 映射口径 = `canonicalProjectId`（旧 wsp 前缀迁移映射：`wsp_sandbox` → `stratix`）。
 *   旧域 `default` 也映射到 `stratix`（它是迁移前的「缺省沙盒」域名，与 `wsp_sandbox` 同一物）。
 *
 * @param ledgerDir 账本根目录。
 * @param logger 日志口。
 */
export function migrateLegacyLedgerDomains(
  ledgerDir: string,
  logger: (line: string) => void
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(ledgerDir, { withFileTypes: true });
  } catch {
    return; // 账本目录不在（全新部署）—— 幂等短路
  }
  const orphanedDir = path.join(ledgerDir, ORPHANED_DIR_NAME);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    // 新布局的根段 / 旁门目录 / 旧单目录（那份由 migrateLegacyLedgerLayout 单独处理）—— 都不是旧分域。
    if (name === LEDGER_PROJECTS_DIR_NAME || name === ORPHANED_DIR_NAME || name === 'tasks') continue;
    // 旧域 `default` = 迁移前的缺省沙盒域（与 `wsp_sandbox` 同一物）⇒ 映射到项目 `stratix`。
    const canonical = name === 'default' ? LEDGER_DEFAULT_PROJECT : canonicalProjectId(name);
    const target = path.join(ledgerDir, LEDGER_PROJECTS_DIR_NAME, canonical);
    const source = path.join(ledgerDir, name);
    if (source === target) continue;
    if (!fs.existsSync(target)) {
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.renameSync(source, target);
        logger(
          `[LedgerProjection] 旧分域已迁移：ledger/${name}/ → ledger/${LEDGER_PROJECTS_DIR_NAME}/${canonical}/`
        );
        continue;
      } catch (error: unknown) {
        logger(
          `[LedgerProjection] 旧分域迁移失败（不挡服务；可重跑，rebuild 也能兜底）：`
            + `${error instanceof Error ? error.message : String(error)}`
        );
        continue;
      }
    }
    // 目标域已在（上次迁移被打断 / 目标域已有写入）：逐文件搬 + 撞名隔离。
    //   旧分域的**投影文件在 `tasks/` 里**（`<ledgerDir>/<domain>/tasks/*.md`）——
    //   搬的是那一层，不是域目录根（域目录根下只有 tasks/ 一个子目录）。
    let moved = 0;
    let quarantined = 0;
    const sourceTasks = path.join(source, 'tasks');
    const targetTasks = path.join(target, 'tasks');
    let files: fs.Dirent[];
    try {
      files = fs.readdirSync(sourceTasks, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of files) {
      if (!child.isFile()) continue;
      const from = path.join(sourceTasks, child.name);
      try {
        const to = path.join(targetTasks, child.name);
        if (!fs.existsSync(to)) {
          fs.mkdirSync(targetTasks, { recursive: true });
          fs.renameSync(from, to);
          moved += 1;
          continue;
        }
        fs.mkdirSync(orphanedDir, { recursive: true });
        fs.renameSync(from, path.join(orphanedDir, child.name));
        quarantined += 1;
      } catch (error: unknown) {
        logger(
          `[LedgerProjection] 旧分域单项迁移失败（${child.name}，残留项下轮再迁）：`
            + `${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    try {
      if (fs.readdirSync(sourceTasks).length === 0) fs.rmdirSync(sourceTasks);
      if (fs.readdirSync(source).length === 0) fs.rmdirSync(source);
    } catch {
      /* 读不动 / 删不动就留着，不影响服务 */
    }
    if (moved > 0 || quarantined > 0) {
      logger(
        `[LedgerProjection] 旧分域断点续迁完成（${name} → ${canonical}）：`
          + `搬 ${moved} 项、隔离撞名 ${quarantined} 项`
      );
    }
  }
}

export function createLedgerProjectionService(
  options: LedgerProjectionServiceOptions
): LedgerProjectionService {
  const logger = options.logger ?? ((line: string): void => console.warn(line));
  const ledgerDir = options.ledgerDir;
  const db = options.db ?? null;
  const pageSize = PAGE_SIZE;

  /** 哨兵在 = 重建进行中（syncTask 的跳过开关；一把哨兵管全部域 —— 重建是跨域互斥的）。 */
  const sentinelPath = path.join(ledgerDir, LEDGER_REBUILD_SENTINEL);
  let warnedSkipWhileRebuilding = false;

  /** 某行投影文件的绝对路径（W3：带分域段 `<ledgerDir>/<project>/tasks/<file>`）。 */
  const taskFileOf = (taskId: string, project?: string | null): string =>
    path.join(ledgerDomainTasksDir(ledgerDir, project), ledgerTaskFileName(taskId));

  // ===== 旧布局迁移（W3 交付四，先于一切投影 IO：引擎启动即搬）=====
  migrateLegacyLedgerLayout(ledgerDir, logger);
  // 旧 wsp 前缀分域 → `ledger/projects/<projectId>/`（@since task_1797345040499_19）——
  //   一次性完成，幂等；跑在旧单目录迁移之后（单目录那份先落进 projects/stratix/）。
  migrateLegacyLedgerDomains(ledgerDir, logger);

  // ===== 陈旧哨兵自愈（SAC FIX6 · L1-M2）=====

  interface SentinelInfo {
    readonly pid: number | null;
    readonly ageMs: number;
  }

  /** 读哨兵（pid + 年龄）；读不到 = 没有哨兵（ENOENT）或读失败（按「不知情」处理，不误删）。 */
  const readSentinelInfo = (): SentinelInfo | null => {
    let raw: string;
    try {
      raw = fs.readFileSync(sentinelPath, 'utf8');
    } catch {
      return null;
    }
    const pidMatch = /(?:^|\s)pid=(\d+)(?:\s|$)/.exec(raw);
    let ageMs = 0;
    try {
      ageMs = Math.max(0, Date.now() - fs.statSync(sentinelPath).mtimeMs);
    } catch {
      ageMs = 0;
    }
    return { pid: pidMatch === null ? null : Number(pidMatch[1]), ageMs };
  };

  /** pid 判活：能发信号 = 活；ESRCH = 死；EPERM = 存在但本进程不可发信号 = 活（保守不删）。 */
  const pidAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error: unknown) {
      return (
        error instanceof Error &&
        (error as NodeJS.ErrnoException).code === 'EPERM'
      );
    }
  };

  /** 陈旧判定：无 pid 的旧格式 / 手放哨兵 = 必残留；持有进程已死 = 残留；超 TTL = 按残留。 */
  const sentinelIsStale = (info: SentinelInfo): boolean => {
    if (info.pid === null) return true;
    if (info.pid === process.pid) return false; // 本进程自己的重建进行中
    if (!pidAlive(info.pid)) return true;
    return info.ageMs > LEDGER_REBUILD_SENTINEL_STALE_MS;
  };

  /**
   * 陈旧哨兵自愈：清掉 + 告警，返回是否清理了（true = 调用方可以恢复同步）。
   * 哨兵读不出来（权限等）⇒ 不动它，维持「重建中」的跳过语义（宁可保守，不误删活哨兵）。
   */
  const healStaleSentinel = (): boolean => {
    const info = readSentinelInfo();
    if (info === null || !sentinelIsStale(info)) return false;
    try {
      fs.unlinkSync(sentinelPath);
    } catch (error: unknown) {
      logger(
        `[LedgerProjection] 陈旧重建哨兵清理失败（${error instanceof Error ? error.message : String(error)}）：按重建中处理，继续跳过同步`
      );
      return false;
    }
    logger(
      `[LedgerProjection] 清理陈旧重建哨兵（残留 ${Math.round(info.ageMs / 1000)}s，pid=${info.pid ?? '无'}）：`
        + `上次 rebuild 中断且持有进程已不在，恢复单任务同步`
    );
    warnedSkipWhileRebuilding = false;
    return true;
  };

  /** 读现有文件的 notes 段（没有文件 / 读失败 = 没有 notes —— 投影坏了不绑架重渲染）。 */
  const readExistingNotes = (taskId: string, project?: string | null): string | null => {
    try {
      const current = fs.readFileSync(taskFileOf(taskId, project), 'utf8');
      return extractLedgerNotes(current);
    } catch {
      return null;
    }
  };

  const syncTask = (row: LedgerTaskRow, project?: string | null): void => {
    try {
      if (fs.existsSync(sentinelPath) && !healStaleSentinel()) {
        if (!warnedSkipWhileRebuilding) {
          warnedSkipWhileRebuilding = true;
          logger(`[LedgerProjection] 重建进行中，跳过单任务同步（${row.id}）；rebuild 完成后会覆盖`);
        }
        return;
      }
      warnedSkipWhileRebuilding = false;
      fs.mkdirSync(ledgerDomainTasksDir(ledgerDir, project), { recursive: true });
      const content = composeLedgerFile(row, readExistingNotes(row.id, project));
      atomicWriteFileSync(taskFileOf(row.id, project), content);
    } catch (error: unknown) {
      // 稳定性红线：投影失败只警告，绝不影响主事务（调用方是任务写路径的提交后钩子）。
      logger(
        `[LedgerProjection] 任务投影写入失败（${row.id}）：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  /**
   * 全量枚举库里的任务行（三段视图 × keyset 翻页），逐行回调。
   * 行映射用 core 的 ledgerTaskRowFromRecord（同一真相），分页用 DAO 的 listTaskPage（同一读口）；
   * `project` = 行自带的 instanceId（W3 分域依据；undefined = 未归属行 → 路径层落 default 域）。
   */
  const forEachDbRow = async (
    visit: (args: {
      readonly row: LedgerTaskRow;
      readonly taskId: string;
      readonly project: string | undefined;
    }) => void
  ): Promise<number> => {
    if (!db) throw new Error('账本投影服务未接库句柄（rebuild / verify 需要）');
    let visited = 0;
    for (const view of ENUM_VIEWS) {
      let cursor: TaskPageFilter['cursor'] = undefined;
      for (;;) {
        const page = listTaskPage(db, { view, cursor, limit: pageSize });
        for (const record of page.tasks) {
          visit({
            row: ledgerTaskRowFromRecord(record),
            taskId: record.id,
            project: record.instanceId ?? undefined,
          });
          visited += 1;
        }
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
    }
    return visited;
  };

  /** 指定目录里的 .md 文件集（taskId ← 文件名剥 .md；读不到 = 空集，不抛）。 */
  const existingProjectionIds = (dir: string): Set<string> => {
    const ids = new Set<string>();
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return ids;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      ids.add(entry.name.slice(0, -'.md'.length));
    }
    return ids;
  };

  /**
   * 磁盘上现存的分域名（@since task_1797345040499_19：分域在 `ledger/projects/<projectId>/` 下）。
   *
   * why 枚举 `projects/` 一层而不是 ledgerDir 一层：域目录搬进 `projects/` 之后，
   *   ledgerDir 一级只剩 `projects/`（根段）与 `orphaned/`（CLI 隔离区，不是域）——
   *   按旧口径枚举会把 `projects` 当成一个域来扫（扫不到任何 .md，空转一轮）。
   * 返回值是**相对 ledgerDir 的路径段**（`projects/<projectId>`），与 `ledgerProjectDirName` 同口径。
   */
  const domainDirNames = (): string[] => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(path.join(ledgerDir, LEDGER_PROJECTS_DIR_NAME), { withFileTypes: true });
    } catch {
      return [];
    }
    const names: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) names.push(path.join(LEDGER_PROJECTS_DIR_NAME, entry.name));
    }
    return names;
  };

  /**
   * 孤儿投影的枚举范围（W3 按域）：scope 限定了域 = 只看那一个域目录；
   *   全域重建 = 磁盘上现存的所有域目录（库里冒出来的新域此刻还没有目录，不列）。
   */
  const sweepDomainNames = (scopeDirName: string | null, writtenDomains: ReadonlySet<string>): string[] => {
    if (scopeDirName !== null) return [scopeDirName];
    return Array.from(new Set([...domainDirNames(), ...writtenDomains]));
  };

  const rebuildAll = async (scope?: LedgerDomainScope): Promise<LedgerRebuildReport> => {
    if (!db) throw new Error('账本投影服务未接库句柄（rebuild 需要）');
    const scopeDirName =
      scope?.project === undefined || scope?.project === null ? null : ledgerProjectDirName(scope.project);
    // 根目录先就位（W3 前是 tasks/ 目录顺手把根带出来 —— 分域后各域目录按行现建，根得自己建）。
    fs.mkdirSync(ledgerDir, { recursive: true });
    // 哨兵先落（旧哨兵残留 = 上次中断；先自愈一轮 —— 陈旧的清掉告警，活的覆盖重写）。
    //   内容带持有者 pid（陈旧判活的依据，见文件头「陈旧哨兵自愈」）。
    healStaleSentinel();
    fs.writeFileSync(sentinelPath, sentinelContent(Date.now()));
    try {
      // 分域记账（W3）：域名（安全化后）→ 该域已写出的 taskId 集 —— 孤儿判定按域比，
      //   别域的陈旧副本（行改归属后旧域残留）照样能被本域的孤儿清扫看见。
      const seenByDomain = new Map<string, Set<string>>();
      await forEachDbRow(({ row, project }) => {
        const domain = ledgerProjectDirName(project);
        if (scopeDirName !== null && domain !== scopeDirName) return;
        let seen = seenByDomain.get(domain);
        if (seen === undefined) {
          seen = new Set<string>();
          seenByDomain.set(domain, seen);
        }
        seen.add(row.id);
        // domain 已经是**相对 ledgerDir 的路径段**（`projects/<projectId>`）——
        //   不能再过一遍 ledgerDomainTasksDir（那会二次套 `projects/` 段）。
        fs.mkdirSync(path.join(ledgerDir, domain, 'tasks'), { recursive: true });
        const content = composeLedgerFile(row, readExistingNotes(row.id, project));
        atomicWriteFileSync(taskFileOf(row.id, project), content);
      });
      // 孤儿投影清除（按域）：任务行已从权威库消失的 .md（派生物不保留墓碑；逐个显式记录）。
      let removedOrphans = 0;
      for (const domain of sweepDomainNames(scopeDirName, new Set(seenByDomain.keys()))) {
        const dir = path.join(ledgerDir, domain, 'tasks');
        const seen = seenByDomain.get(domain) ?? new Set<string>();
        for (const id of existingProjectionIds(dir)) {
          if (seen.has(id)) continue;
          try {
            fs.unlinkSync(path.join(dir, `${id}.md`));
            removedOrphans += 1;
            logger(`[LedgerProjection] 清除孤儿投影（${domain}/${id}）：任务行已不在权威库`);
          } catch (error: unknown) {
            logger(
              `[LedgerProjection] 孤儿投影清除失败（${domain}/${id}）：${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      }
      // 只有成功跑完才撤哨兵（中途抛错哨兵留下 = 中断痕迹，重跑安全）。
      fs.unlinkSync(sentinelPath);
      warnedSkipWhileRebuilding = false;
      return {
        written: Array.from(seenByDomain.values()).reduce((sum, ids) => sum + ids.size, 0),
        removedOrphans,
      };
    } catch (error: unknown) {
      logger(
        `[LedgerProjection] 全量重建中断（哨兵保留，可重跑）：${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  };

  const verifyAll = async (scope?: LedgerDomainScope): Promise<LedgerVerifyReport> => {
    const scopeDirName =
      scope?.project === undefined || scope?.project === null ? null : ledgerProjectDirName(scope.project);
    let checked = 0;
    const drift: LedgerDriftEntry[] = [];
    // 分域记账（W3）：同 rebuildAll —— 每域一份已见集，孤儿按域比（跨域陈旧副本不漏报）。
    const seenByDomain = new Map<string, Set<string>>();
    await forEachDbRow(({ row, taskId, project }) => {
      const domain = ledgerProjectDirName(project);
      if (scopeDirName !== null && domain !== scopeDirName) return;
      let seen = seenByDomain.get(domain);
      if (seen === undefined) {
        seen = new Set<string>();
        seenByDomain.set(domain, seen);
      }
      seen.add(taskId);
      const expected = composeLedgerFile(row, readExistingNotes(taskId, project));
      let actual: string | null = null;
      try {
        actual = fs.readFileSync(taskFileOf(taskId, project), 'utf8');
      } catch {
        actual = null;
      }
      if (actual === null) {
        drift.push({ taskId, project: domain, kind: 'missing' });
        return;
      }
      checked += 1;
      if (actual !== expected) drift.push({ taskId, project: domain, kind: 'mismatch' });
    });
    for (const domain of sweepDomainNames(scopeDirName, new Set(seenByDomain.keys()))) {
      const dir = path.join(ledgerDir, domain, 'tasks');
      const seen = seenByDomain.get(domain) ?? new Set<string>();
      for (const id of existingProjectionIds(dir)) {
        if (!seen.has(id)) drift.push({ taskId: id, project: domain, kind: 'orphan' });
      }
    }
    return { ok: drift.length === 0, checked, drift };
  };

  // 引擎启动清残留（SAC FIX6 · L1-M2）：本服务在组合根（storage）创建 = 引擎启动路径；
  //   上次进程中断留下的陈旧哨兵在这里清掉，不带着「投影全量停更」的隐疾上线。
  healStaleSentinel();

  return { ledgerDir, syncTask, rebuildAll, verifyAll };
}
