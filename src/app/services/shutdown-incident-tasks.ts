/**
 * 文件职责：**停机事故件**的「上次在办任务清单」读口（任务账本口径）。
 *
 * why 单独一个读口（而不是在事故件模块里直接写 SQL）：
 *   「在办」这个词表只有一份 —— `loadInFlightTasks`（`persistence/task-record-dao.ts`），
 *   与 `stratix_task_list` 的 active 视图同词表（queued / running / awaiting_approval）。
 *   另写一条 SQL 就多一份可能漂移的口径 ⇒ 这里只做**读 + 摘要投影**。
 *
 * 投影纪律：事故件只列判据要用的几个字段（id / 相位 / 归属 / 时刻）——
 *   **不搬任务全文与产出**（事故件是观测面，不是任务载荷的副本；全文在任务账本里查得到）。
 *
 * 纯读：零写入；读不到（表不存在 / 库没开）⇒ 空清单（如实为空，不猜）。
 *
 * 本模块零 Node 内建 import（只依赖 DAO 与 core 的类型）⇒ 落在渲染 bundle 的静态图里也安全。
 */

import type { SqliteDatabaseLike } from './persistence/game-save-dao';
import { loadInFlightTasks } from './persistence/task-record-dao';
import type { ShutdownIncidentTaskSummary } from './shutdown-incident';

/** 读口选项。 */
export interface ReadInFlightTaskSnapshotOptions {
  /** 最多读多少条在办任务（缺省 200 —— 事故件是清单，不是全量导出）。 */
  readonly limit?: number;
}

/**
 * 读当前在办任务摘要（只读）。
 *
 * @param db 任务库句柄（`character_tasks` 账本）。
 * @param options 条数上限。
 */
export function readInFlightTaskSnapshot(
  db: SqliteDatabaseLike | null | undefined,
  options: ReadInFlightTaskSnapshotOptions = {},
): ShutdownIncidentTaskSummary[] {
  if (!db) return [];
  let rows;
  try {
    rows = loadInFlightTasks(db, { limit: options.limit ?? 200, includePull: true });
  } catch {
    // 表不存在 / 库没开 / 库坏 ⇒ 读不到就如实给空清单（不抛：观测面不拖垮启动）。
    return [];
  }
  return rows.map((row) => ({
    taskId: row.id,
    status: row.status,
    characterId: row.characterId ?? null,
    missionId: row.missionId ?? null,
    instanceId: row.instanceId ?? null,
    source: row.source ?? null,
    driver: row.driver ?? null,
    createdAt: row.createdAt ?? null,
    startedAt: row.startedAt ?? null,
  }));
}
