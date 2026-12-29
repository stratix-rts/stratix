/**
 * 文件职责：编组任务名下**角色任务**（生产 DB 的 character_tasks 表）的只读读口 ——
 *   按 mission_id 列查出「这条编组任务底下跑过哪些角色任务、什么状态、产出摘要」。
 *
 * why 需要它（reports/design/mission-roster-archive-probe.md 实证）：被名册挤出的编组任务，
 *   名册条目里的语义全丢，但**交付**还在 —— 生产 DB 的 character_tasks 表带 mission_id 列，
 *   角色任务行（角色 / 状态 / 输出摘要 / 产物）俱在。归档查询面拿它补上「名下交付」这一段。
 *
 * why 是**只读**口：归档查询面是纯只读旁路 —— 绝不写、绝不改、绝不删生产 DB
 *   （打开方式 readOnly:true；库文件不存在 = 还没有库，如实降级，不编造行）。
 *
 * why 走 node:sqlite 而不是仓内 sql.js 适配器：sql.js 是 WebAssembly 全内存实现，
 *   打开生产库要把整个文件读进内存（真机 40 MB 量级）—— 每次查询都搬一遍会把主线程堵住
 *   （docs/PERFORMANCE_GUIDELINES.md 的硬约束）。node:sqlite 是原生 SQLite，按需读页，
 *   只读打开且不加载全库。
 *
 * why 优雅降级：node:sqlite 在 Node 22 上要 --experimental-sqlite 旗标（Node 23.4+ 免旗标）——
 *   宿主缺它 / 库文件不在 / 库读不动 ⇒ 如实报 degraded（附带原因），**不假装**「没有交付」。
 *
 * @since task_1798562255951_13（mission_1798562221891_15 · 名册归档查询面 A+B）
 */

import fs from 'node:fs';
import path from 'node:path';

/** 生产库文件名（相对 dataDir；与 initializeDatabase 的落点同源）。 */
export const MISSION_CHARACTER_TASKS_DB_FILE_NAME = 'stratix.db.sqlite';

/** 单次查询最多取多少个 mission id（入参面有界，不给无界 SQL）。 */
export const MAX_MISSION_CHARACTER_TASK_MISSION_IDS = 200;

/** 单次查询最多取多少行角色任务（广播体积纪律）。 */
export const MAX_MISSION_CHARACTER_TASK_ROWS = 500;

/** 输出摘录的长度上限（产出可能很大 —— 只取头一段，别把整段正文搬进回执）。 */
export const MISSION_CHARACTER_TASK_OUTPUT_EXCERPT = 300;

/** 一行角色任务的事实（只投影查询面要用的几个字段）。 */
export interface MissionCharacterTaskFact {
  readonly id: string;
  /** 归属的编组任务 id（character_tasks.mission_id 列；行里有才带）。 */
  readonly missionId: string | null;
  readonly characterId: string | null;
  readonly status: string | null;
  readonly createdAt: number | null;
  readonly endedAt: number | null;
  /** 产出摘要（截断到 {@link MISSION_CHARACTER_TASK_OUTPUT_EXCERPT} 字）。 */
  readonly outputExcerpt: string | null;
  /** 副本 id（行里有就带；没有 = 不知道，不编造）。 */
  readonly instanceId: string | null;
}

/** 读口三态：ok = 读到了；missing = 还没有库文件；degraded = 读不动 / 驱动缺席。 */
export type MissionCharacterTasksState = 'ok' | 'missing' | 'degraded';

/** 角色任务读口的一次只读视图。 */
export interface MissionCharacterTasksView {
  readonly state: MissionCharacterTasksState;
  readonly rows: readonly MissionCharacterTaskFact[];
  /** 降级原因（state != ok 时如实带出；ok 时为 null）。 */
  readonly note: string | null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 生产库文件路径（只拼路径，不开库）。 */
export function missionCharacterTasksDbPath(dataDir: string): string {
  return path.join(dataDir, MISSION_CHARACTER_TASKS_DB_FILE_NAME);
}

/** 一行 → 事实（字段形状不对的行跳过，不编造）。 */
function toFact(row: Record<string, unknown>): MissionCharacterTaskFact | null {
  const id = typeof row.id === 'string' ? row.id : '';
  if (id.length === 0) return null;
  const numberOrNull = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
  return {
    id,
    missionId: textOrNull(row.mission_id),
    characterId: textOrNull(row.character_id),
    status: textOrNull(row.status),
    createdAt: numberOrNull(row.created_at),
    endedAt: numberOrNull(row.ended_at),
    outputExcerpt: textOrNull(row.output_excerpt),
    instanceId: textOrNull(row.instance_id),
  };
}

/**
 * 读编组任务名下的角色任务（**只读**）。
 *
 * @param dataDir 数据目录（库文件与台账同目录）。
 * @param missionIds 要查的编组任务 id 清单（空 = 不查；超上限截断）。
 */
export async function readMissionCharacterTasks(
  dataDir: string,
  missionIds: readonly string[]
): Promise<MissionCharacterTasksView> {
  const wanted = missionIds.map((id) => id.trim()).filter((id) => id.length > 0);
  if (wanted.length === 0) {
    return { state: 'ok', rows: [], note: null };
  }
  const dbPath = missionCharacterTasksDbPath(dataDir);
  if (!fs.existsSync(dbPath)) {
    return { state: 'missing', rows: [], note: `没有库文件（${dbPath}）—— 这个副本还没有角色任务落库` };
  }
  let DatabaseSyncCtor: new (
    path: string,
    options?: { readonly readOnly?: boolean }
  ) => {
    prepare(sql: string): {
      all(...params: unknown[]): unknown[];
    };
    close(): void;
  };
  try {
    // 动态 import：宿主没有 node:sqlite（Node 22 免旗标前的老运行时）时**不炸模块加载**，
    //   只在调用这一刻降级 —— 工具层如实报 degraded，不假装「没有交付」。
    const sqlite = (await import('node:sqlite')) as unknown as {
      DatabaseSync: new (path: string, options?: { readonly readOnly?: boolean }) => {
        prepare(sql: string): { all(...params: unknown[]): unknown[] };
        close(): void;
      };
    };
    DatabaseSyncCtor = sqlite.DatabaseSync;
  } catch (error) {
    return {
      state: 'degraded',
      rows: [],
      note: `本运行时没有 node:sqlite（读不到生产库的交付面）：${describe(error)}`,
    };
  }
  const ids = wanted.slice(0, MAX_MISSION_CHARACTER_TASK_MISSION_IDS);
  const placeholders = ids.map(() => '?').join(', ');
  let database: InstanceType<typeof DatabaseSyncCtor> | null = null;
  try {
    database = new DatabaseSyncCtor(dbPath, { readOnly: true });
    const statement = database.prepare(
      `SELECT id, mission_id, character_id, status, created_at, ended_at, instance_id,
              substr(COALESCE(output, ''), 1, ?) AS output_excerpt
         FROM character_tasks
        WHERE mission_id IN (${placeholders})
        ORDER BY COALESCE(ended_at, started_at, created_at) DESC, id DESC
        LIMIT ?`
    );
    const rows = statement.all(MISSION_CHARACTER_TASK_OUTPUT_EXCERPT, ...ids, MAX_MISSION_CHARACTER_TASK_ROWS);
    const facts: MissionCharacterTaskFact[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const fact = toFact(row as Record<string, unknown>);
      if (fact) facts.push(fact);
    }
    return { state: 'ok', rows: facts, note: null };
  } catch (error) {
    return {
      state: 'degraded',
      rows: [],
      note: `读生产库的角色任务失败（${dbPath}）：${describe(error)}`,
    };
  } finally {
    try {
      database?.close();
    } catch {
      // 关库失败不影响读结果（只读口，不落盘）。
    }
  }
}
