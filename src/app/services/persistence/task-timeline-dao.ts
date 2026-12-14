/**
 * 文件职责：**任务时间线**（task_timeline）的 SQLite DAO（task-214 契约增补④，
 * mission_1796651148231_8）—— 一张 append-only、按天分区的事件表。
 *
 * ============ 为什么要有这张表 ============
 * 现状：任务生命周期事件（task.queued / started / completed / failed / cancelled /
 *   awaiting_approval / approved / rejected / resubmitted）**只走总线**——发出去就没了。落库的只有「任务行」
 *   （character_tasks 的最新快照），于是「这单中间发生过什么」**查不到**：
 *   - 批准过没有？取消过没有？挂起过没有？—— 行里只剩终态；
 *   - 回放只有 4 类节拍（spawn / work / done / error），中间那些拍全丢了。
 * 本表补的就是这条「事件流」：一条事件一行，**只追加不改**。
 *
 * ============ 三条纪律 ============
 *   1. **append-only**：本模块**只提供 INSERT**，没有任何 UPDATE / DELETE 口。
 *      改写一条已落的时间线 = 毁证（账本同款纪律：ledger 的 notes 段也只追加）。
 *   2. **按天分区**：`day` 列 = 本地日历日（'YYYY-MM-DD'），读「今天干了什么」时
 *      按 (day, at) 索引直接圈小 —— 数据不许无限增长，但**不许删**（删了就查不到了，
 *      所以按天分区是读侧的收敛手段，不是清理手段）。
 *   3. **不重建任务真相**：本表是**事件流**，character_tasks 才是任务的当前态。
 *      两份都在是刻意的（事件流回答「经过了什么」，行回答「现在是什么」）。
 *
 * ============ 为什么按天用列而不是按天建表 ============
 * 「按天分区」若实现成「每天一张表」，会得到两个病：① 表名进 SQL（动态标识符 ⇒
 *   注入面 + 白名单维护）；② 读「这一天」要先知道有哪些天（多一次目录查询）。
 * 用 `day` 列 + (day, at) 索引，读侧一句 WHERE 就圈小，写侧一个 INSERT 落定 ——
 * 语义等价（按天分段检索），代价低得多。
 *
 * 输入：一个 better-sqlite3 兼容的数据库连接 + 时间线条目。
 * 输出：行 ↔ 条目映射。
 * 禁止事项：
 *   1. import fs / path / electron —— 连接从哪来是调用方的事（生产 = stratix-database
 *      单例，测试 = 内存库）；
 *   2. 在这里判业务（哪个事件该记、载荷怎么解释）—— 那是 task-service 的事；
 *   3. 提供任何改写 / 删除口 —— 见纪律 1；
 *   4. 拼 SQL 字符串 —— 一律参数绑定，表名常量不出现在插值里。
 *
 * @since task-214 契约增补④（mission_1796651148231_8）。
 */

import {
  isTaskTimelineEventType,
  taskTimelineDay,
  type TaskTimelineEntry,
} from '@stratix/task-engine';

import type { SqliteDatabaseLike } from './game-save-dao';

/** task_timeline 表名（与 StratixDatabase 里的建表 DDL 同名 —— 改一处必须同步另一处）。 */
export const TASK_TIMELINE_TABLE = 'task_timeline';

/**
 * 建表 DDL —— 与 StratixDatabase 的建表 DDL 同构，两处同步改。
 *
 * why `seq INTEGER PRIMARY KEY AUTOINCREMENT`：自增序号是**落盘顺序**（append-only 的物理序）——
 *   同一毫秒里发生的两条事件靠 `at` 分不开先后，靠 seq 分得开。
 * why 没有 `updated_at`：这张表**没有修改**（append-only），改了就毁证。
 */
const TASK_TIMELINE_DDL = `
  CREATE TABLE IF NOT EXISTS ${TASK_TIMELINE_TABLE} (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    character_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    at INTEGER NOT NULL,
    day TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT ''
  )`;

/**
 * 建表 + 索引（幂等，旧库新库都能直接调）。
 * - (day, at)：读「某一天的事件流」的主路径（回放按天圈小）。
 * - (task_id, at)：读「某一条任务的全过程」的主路径（审计 / 详情页）。
 */
export function ensureTaskTimelineTable(db: SqliteDatabaseLike): void {
  db.exec(`
    ${TASK_TIMELINE_DDL};
    CREATE INDEX IF NOT EXISTS idx_task_timeline_day
      ON ${TASK_TIMELINE_TABLE}(day, at);
    CREATE INDEX IF NOT EXISTS idx_task_timeline_task
      ON ${TASK_TIMELINE_TABLE}(task_id, at);
  `);
}

/**
 * 追加一条时间线条目（**唯一写口**）。
 *
 * why 不返回写入结果：append 是 fire-and-forget 的语义（时间线漏一条不该让任务失败），
 *   写失败由调用方决定要不要记日志。
 *
 * @param db 数据库连接。
 * @param entry 条目（day 缺省时按 at 的本地日补齐 —— 写口自己兜，别让调用方各算各的）。
 */
export function appendTaskTimelineEntry(db: SqliteDatabaseLike, entry: TaskTimelineEntry): void {
  db.prepare(`
    INSERT INTO ${TASK_TIMELINE_TABLE}
      (task_id, character_id, event_type, at, day, payload)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    entry.taskId,
    entry.characterId,
    entry.type,
    entry.at,
    entry.day.length > 0 ? entry.day : taskTimelineDay(entry.at),
    entry.payload ?? ''
  );
}

/**
 * 批量追加（一次事务里落一批）。
 *
 * why 需要批量：一条任务的一次生命周期推进往往要连着落好几拍（completed + artifacts），
 *   一拍一次 INSERT 就要开一次事务 —— 批量口把事务边界收到调用方手里。
 */
export function appendTaskTimelineEntries(
  db: SqliteDatabaseLike,
  entries: readonly TaskTimelineEntry[]
): void {
  if (entries.length === 0) return;
  const statement = db.prepare(`
    INSERT INTO ${TASK_TIMELINE_TABLE}
      (task_id, character_id, event_type, at, day, payload)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const entry of entries) {
    statement.run(
      entry.taskId,
      entry.characterId,
      entry.type,
      entry.at,
      entry.day.length > 0 ? entry.day : taskTimelineDay(entry.at),
      entry.payload ?? ''
    );
  }
}

/**
 * 读某一天的事件流（按 at 升序、同刻按 seq 升序 —— seq 是落盘顺序）。
 *
 * @param db 数据库连接。
 * @param day 分区日（'YYYY-MM-DD'；由 {@link taskTimelineDay} 产出）。
 * @param limit 条数上限（缺省 500 —— 性能硬约束：数据不许无限增长）。取**最近** limit 条
 *   （最旧的落在窗外），返回时仍按时间正序 —— 读面有界，顺序不乱。
 */
export function loadTaskTimelineDay(
  db: SqliteDatabaseLike,
  day: string,
  limit = 500
): TaskTimelineEntry[] {
  const rows = db
    .prepare(
      `SELECT task_id, character_id, event_type, at, day, payload FROM (
         SELECT * FROM ${TASK_TIMELINE_TABLE}
         WHERE day = ?
         ORDER BY at DESC, seq DESC
         LIMIT ?
       ) ORDER BY at ASC, seq ASC`
    )
    .all(day, limit) as Array<Record<string, unknown>>;
  return rows.map(toTimelineEntry).filter((entry): entry is TaskTimelineEntry => entry !== null);
}

/**
 * 读某条任务的全过程（按 at 升序；审计 / 详情页的读口）。
 *
 * @param db 数据库连接。
 * @param taskId 任务 id。
 * @param limit 条数上限（缺省 500 —— 同上：读口有界，取最近 limit 条并按时间正序返回）。
 */
export function loadTaskTimelineForTask(
  db: SqliteDatabaseLike,
  taskId: string,
  limit = 500
): TaskTimelineEntry[] {
  const rows = db
    .prepare(
      `SELECT task_id, character_id, event_type, at, day, payload FROM (
         SELECT * FROM ${TASK_TIMELINE_TABLE}
         WHERE task_id = ?
         ORDER BY at DESC, seq DESC
         LIMIT ?
       ) ORDER BY at ASC, seq ASC`
    )
    .all(taskId, limit) as Array<Record<string, unknown>>;
  return rows.map(toTimelineEntry).filter((entry): entry is TaskTimelineEntry => entry !== null);
}

/**
 * SQLite 行 → 时间线条目（读口**不抛**：词表外的 event_type 整条丢掉 ——
 * 手改过的库不该让读回放的人整个炸掉；也**不静默改成别的合法类型** —— 那是在编造）。
 *
 * @returns 条目；词表外的行返回 null（调用方 filter 掉）。
 */
function toTimelineEntry(row: Record<string, unknown>): TaskTimelineEntry | null {
  const type = String(row.event_type ?? '');
  if (!isTaskTimelineEventType(type)) return null;
  return {
    taskId: String(row.task_id ?? ''),
    characterId: String(row.character_id ?? ''),
    type,
    at: Number(row.at ?? 0),
    day: String(row.day ?? ''),
    payload: typeof row.payload === 'string' && row.payload.length > 0 ? row.payload : undefined,
  };
}
