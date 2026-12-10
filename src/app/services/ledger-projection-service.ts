/**
 * 文件职责：**任务账本投影服务**（SAC 域一 L1 交付二）—— SQLite 权威 → `<ledgerDir>/tasks/<id>.md`
 *   文件投影的三个口：
 *   ① `syncTask(row)`：单任务重渲染 + 原子写（tmp + rename）——**fire-and-forget**：内部全部
 *      try/catch，失败只 logger.warn，绝不向上抛（稳定性红线：投影失败不影响主事务）；
 *   ② `rebuildAll()`：全量重建（读库 → 逐任务渲染；先落 `.rebuilding` 哨兵，中断可重跑；
 *      已存在文件的 `## notes` 段保留；库里已消失的孤儿投影清除）；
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

// ============================================================================
// 形状（导出供单测断言与 CLI 对齐口径）
// ============================================================================

/** 一条漂移：mismatch = 内容不一致；missing = 库里有、投影没有；orphan = 投影有、库里没有。 */
export interface LedgerDriftEntry {
  readonly taskId: string;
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
// 服务
// ============================================================================

export interface LedgerProjectionService {
  /** 投影根目录（`<dataDir>/ledger`）。 */
  readonly ledgerDir: string;
  /** 单任务重渲染 + 原子写。同步签名、内部 no-throw（fire-and-forget 纪律见文件头）。 */
  syncTask(row: LedgerTaskRow): void;
  /** 全量重建（哨兵保护、notes 保留、孤儿清除）。库句柄缺省时拒绝（没有真相源可重建）。 */
  rebuildAll(): Promise<LedgerRebuildReport>;
  /** 全量哈希比对。库句柄缺省时拒绝。 */
  verifyAll(): Promise<LedgerVerifyReport>;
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

export function createLedgerProjectionService(
  options: LedgerProjectionServiceOptions
): LedgerProjectionService {
  const logger = options.logger ?? ((line: string): void => console.warn(line));
  const ledgerDir = options.ledgerDir;
  const tasksDir = path.join(ledgerDir, 'tasks');
  const db = options.db ?? null;
  const pageSize = PAGE_SIZE;

  /** 哨兵在 = 重建进行中（syncTask 的跳过开关）。 */
  const sentinelPath = path.join(ledgerDir, LEDGER_REBUILD_SENTINEL);
  let warnedSkipWhileRebuilding = false;

  /** 投影文件的绝对路径。 */
  const taskFileOf = (taskId: string): string => path.join(tasksDir, ledgerTaskFileName(taskId));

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
  const readExistingNotes = (taskId: string): string | null => {
    try {
      const current = fs.readFileSync(taskFileOf(taskId), 'utf8');
      return extractLedgerNotes(current);
    } catch {
      return null;
    }
  };

  const syncTask = (row: LedgerTaskRow): void => {
    try {
      if (fs.existsSync(sentinelPath) && !healStaleSentinel()) {
        if (!warnedSkipWhileRebuilding) {
          warnedSkipWhileRebuilding = true;
          logger(`[LedgerProjection] 重建进行中，跳过单任务同步（${row.id}）；rebuild 完成后会覆盖`);
        }
        return;
      }
      warnedSkipWhileRebuilding = false;
      fs.mkdirSync(tasksDir, { recursive: true });
      const content = composeLedgerFile(row, readExistingNotes(row.id));
      atomicWriteFileSync(taskFileOf(row.id), content);
    } catch (error: unknown) {
      // 稳定性红线：投影失败只警告，绝不影响主事务（调用方是任务写路径的提交后钩子）。
      logger(
        `[LedgerProjection] 任务投影写入失败（${row.id}）：${error instanceof Error ? error.message : String(error)}`
      );
    }
  };

  /**
   * 全量枚举库里的任务行（三段视图 × keyset 翻页），逐行回调。
   * 行映射用 core 的 ledgerTaskRowFromRecord（同一真相），分页用 DAO 的 listTaskPage（同一读口）。
   */
  const forEachDbRow = async (
    visit: (args: { readonly row: LedgerTaskRow; readonly taskId: string }) => void
  ): Promise<number> => {
    if (!db) throw new Error('账本投影服务未接库句柄（rebuild / verify 需要）');
    let visited = 0;
    for (const view of ENUM_VIEWS) {
      let cursor: TaskPageFilter['cursor'] = undefined;
      for (;;) {
        const page = listTaskPage(db, { view, cursor, limit: pageSize });
        for (const record of page.tasks) {
          visit({ row: ledgerTaskRowFromRecord(record), taskId: record.id });
          visited += 1;
        }
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
    }
    return visited;
  };

  /** 现有投影目录里的 .md 文件集（taskId ← 文件名剥 .md；首次调用确保目录在）。 */
  const existingProjectionIds = (): Set<string> => {
    const ids = new Set<string>();
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(tasksDir, { withFileTypes: true });
    } catch {
      return ids;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      ids.add(entry.name.slice(0, -'.md'.length));
    }
    return ids;
  };

  const rebuildAll = async (): Promise<LedgerRebuildReport> => {
    if (!db) throw new Error('账本投影服务未接库句柄（rebuild 需要）');
    fs.mkdirSync(tasksDir, { recursive: true });
    // 哨兵先落（旧哨兵残留 = 上次中断；先自愈一轮 —— 陈旧的清掉告警，活的覆盖重写）。
    //   内容带持有者 pid（陈旧判活的依据，见文件头「陈旧哨兵自愈」）。
    healStaleSentinel();
    fs.writeFileSync(sentinelPath, sentinelContent(Date.now()));
    try {
      const seen = new Set<string>();
      await forEachDbRow(({ row }) => {
        seen.add(row.id);
        const content = composeLedgerFile(row, readExistingNotes(row.id));
        atomicWriteFileSync(taskFileOf(row.id), content);
      });
      // 孤儿投影清除：任务行已从权威库消失的 .md（派生物不保留墓碑；逐个显式记录）。
      let removedOrphans = 0;
      for (const id of existingProjectionIds()) {
        if (seen.has(id)) continue;
        try {
          fs.unlinkSync(path.join(tasksDir, `${id}.md`));
          removedOrphans += 1;
          logger(`[LedgerProjection] 清除孤儿投影（${id}）：任务行已不在权威库`);
        } catch (error: unknown) {
          logger(
            `[LedgerProjection] 孤儿投影清除失败（${id}）：${error instanceof Error ? error.message : String(error)}`
          );
        }
      }
      // 只有成功跑完才撤哨兵（中途抛错哨兵留下 = 中断痕迹，重跑安全）。
      fs.unlinkSync(sentinelPath);
      warnedSkipWhileRebuilding = false;
      return { written: seen.size, removedOrphans };
    } catch (error: unknown) {
      logger(
        `[LedgerProjection] 全量重建中断（哨兵保留，可重跑）：${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  };

  const verifyAll = async (): Promise<LedgerVerifyReport> => {
    let checked = 0;
    const drift: LedgerDriftEntry[] = [];
    const seen = new Set<string>();
    await forEachDbRow(({ row, taskId }) => {
      seen.add(taskId);
      const expected = composeLedgerFile(row, readExistingNotes(taskId));
      let actual: string | null = null;
      try {
        actual = fs.readFileSync(taskFileOf(taskId), 'utf8');
      } catch {
        actual = null;
      }
      if (actual === null) {
        drift.push({ taskId, kind: 'missing' });
        return;
      }
      checked += 1;
      if (actual !== expected) drift.push({ taskId, kind: 'mismatch' });
    });
    for (const id of existingProjectionIds()) {
      if (!seen.has(id)) drift.push({ taskId: id, kind: 'orphan' });
    }
    return { ok: drift.length === 0, checked, drift };
  };

  // 引擎启动清残留（SAC FIX6 · L1-M2）：本服务在组合根（storage）创建 = 引擎启动路径；
  //   上次进程中断留下的陈旧哨兵在这里清掉，不带着「投影全量停更」的隐疾上线。
  healStaleSentinel();

  return { ledgerDir, syncTask, rebuildAll, verifyAll };
}
