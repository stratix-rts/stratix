/**
 * 文件职责：**手动摆位**（manual_placements）的 SQLite DAO（mission_102「worldAt(t) 读取口：
 * timeline + pinned」）—— 用户**手动摆的位**（角色站位 / 建筑站位）落库与读回。
 *
 * ============ 为什么要有这张表 ============
 * 站位有**两个来源**（见 world/objects/pose-projection 的仲裁口径）：
 *   ① **投影** —— 算出来的（任务派到哪座设施 ⇒ 落哪个工位）：**不落库**（落库就是第二份状态，
 *      库里说他在哪、战场说他在哪，两份会漂）；
 *   ② **手动摆位** —— 用户显式摆的（右击移动）：是**事实**，落库。
 * 投影那侧是纯函数、随时间变；手动摆位这侧**必须落库**，否则刷新一次就丢一次，
 * 回放时更无从复现「那一刻他被摆在哪」。
 * 本表就是那份事实的落点：**唯一写路径 = service 侧写路由**（storage-write-routes 的先例），
 * 读口喂给 worldAt(t) 的投影输入（手动压过投影）。
 *
 * ============ 与 unit_positions 的关系（别混）============
 * `unit_positions` 是**存档**的站位行（角色 id → 坐标），mission_1796651148231_9 给它加了
 * `pinned` 列表示「这行是手动摆的」—— 但那列的**读口还没带它**（老接缝，见报告）。
 * 本表是**手动摆位事实**的专用落点：它同时装**角色**与**建筑**两种摆位，
 * 并且写路径唯一（都走 service 写路由）⇒ 读回时不必猜「这行是手动还是自动」。
 * 本表**只由本模块写**；unit_positions 仍只由存档路径写 —— 两张表各管各的，不互写。
 *
 * ============ 三条纪律 ============
 *   1. **键 = (scope, target_id)**：同一目标只有一个手动摆位（再摆一次 = 覆盖，不是追加）；
 *   2. **有上限**：读口带 limit（缺省 500）—— 数据不许无限增长（同 task_timeline 的口径）；
 *   3. **参数绑定**：不拼 SQL 字符串（表名常量不出现在插值里）。
 *
 * 输入：一个 better-sqlite3 兼容的数据库连接 + 手动摆位条目。
 * 输出：行 ↔ 条目映射。
 * 禁止事项：
 *   1. import fs / path / electron —— 连接从哪来是调用方的事；
 *   2. 在这里判业务（谁该被摆位）—— 那是调用方的事；
 *   3. 存投影算出来的站位（那是第二份状态，见上）。
 *
 * @since mission_102（worldAt(t) 读取口：timeline + pinned）。
 */

import type {
  ManualPlacementRecord,
  ManualPlacementScope,
  ProjectInstanceId,
} from '../../../core/types';

import type { SqliteDatabaseLike } from './game-save-dao';
import { instanceScopeCondition, type InstanceReadOptions } from './instance-scope';

/** manual_placements 表名。 */
export const MANUAL_PLACEMENTS_TABLE = 'manual_placements';

/** 摆位作用域的合法取值（与 core 的 ManualPlacementScope 同款词表）。 */
export const MANUAL_PLACEMENT_SCOPES: readonly ManualPlacementScope[] = ['unit', 'building'];

/** 读口缺省的条数上限（同 task_timeline 的 500 —— 读面有界）。 */
export const MANUAL_PLACEMENT_DEFAULT_LIMIT = 500;

/** 读口的**硬上限**：调用方给再大的 limit 也只吐这么多条（数据不许无限增长）。 */
export const MANUAL_PLACEMENT_MAX_LIMIT = 1000;

/**
 * 库里的一行手动摆位（core 契约 + 副本归属镜像）。
 * 与 core 的 ManualPlacementRecord 只差一个 instanceId —— 归属是**存储层**的事，不进跨层契约。
 */
export interface PersistedManualPlacement extends ManualPlacementRecord {
  /**
   * 所属副本（`instance_id` 列镜像；与 unit_positions 同款口径）。
   * 缺省 / null = 未归属 ⇒ 按 COALESCE 命中默认沙盒。
   */
  readonly instanceId?: ProjectInstanceId | null;
}

/** 建表 + 索引（幂等，旧库新库都能直接调）。 */
export function ensureManualPlacementsTable(db: SqliteDatabaseLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${MANUAL_PLACEMENTS_TABLE} (
      scope TEXT NOT NULL,
      target_id TEXT NOT NULL,
      x REAL NOT NULL,
      y REAL NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 1,
      at INTEGER NOT NULL,
      instance_id TEXT,
      PRIMARY KEY (scope, target_id)
    );
    CREATE INDEX IF NOT EXISTS idx_manual_placements_scope
      ON ${MANUAL_PLACEMENTS_TABLE}(scope, at);
  `);
}

/**
 * 落一条手动摆位（upsert：同一 (scope, target_id) 再摆一次 = 覆盖坐标）。
 *
 * why 覆盖而不是追加：摆位是**当前态**（他现在被摆在哪），不是事件流
 *   （事件流是 task_timeline 的活儿）。追加会让读口无从裁决「哪个是最新的那次」。
 * why `pinned` 写死 1：能进这张表的就是手动摆位（用户显式决定）⇒ 压过投影。
 *
 * @param db 数据库连接。
 * @param entries 摆位条目（scope / targetId / x / y / at；pinned 恒落 1）。
 */
export function upsertManualPlacements(
  db: SqliteDatabaseLike,
  entries: readonly PersistedManualPlacement[]
): void {
  if (entries.length === 0) return;
  const statement = db.prepare(`
    INSERT INTO ${MANUAL_PLACEMENTS_TABLE}
      (scope, target_id, x, y, pinned, at, instance_id)
    VALUES (?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(scope, target_id) DO UPDATE SET
      x = excluded.x,
      y = excluded.y,
      pinned = 1,
      at = excluded.at,
      instance_id = COALESCE(excluded.instance_id, ${MANUAL_PLACEMENTS_TABLE}.instance_id)
  `);
  for (const entry of entries) {
    statement.run(
      entry.scope,
      entry.targetId,
      entry.x,
      entry.y,
      entry.at,
      normalizeInstanceId(entry)
    );
  }
}

/**
 * 读手动摆位（读口有界）。
 *
 * @param options.scope   给了 ⇒ 只读该作用域的摆位。
 * @param options.instanceId 给了 ⇒ 只读该副本的行（COALESCE 命中口径）。
 * @param options.limit   条数上限（缺省 500；超过硬上限按硬上限截断 —— 不无限吐）。
 * @param options.offset  跳过前 N 条（分页用；缺省 0）。
 */
export function loadManualPlacements(
  db: SqliteDatabaseLike,
  options: InstanceReadOptions & {
    readonly scope?: ManualPlacementScope;
    readonly limit?: number;
    readonly offset?: number;
  } = {}
): PersistedManualPlacement[] {
  const scope = instanceScopeCondition(options.instanceId);
  const limit = clampLimit(options.limit);
  const offset = Math.max(0, Math.trunc(options.offset ?? 0));
  // 谓词各自由一处出处（副本命中口径 = instance-scope；作用域 = 本表的词表）。
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (scope.sql) {
    conditions.push(scope.sql);
    params.push(...scope.params);
  }
  if (options.scope) {
    conditions.push('scope = ?');
    params.push(options.scope);
  }
  params.push(limit, offset);
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT scope, target_id, x, y, pinned, at, instance_id
         FROM ${MANUAL_PLACEMENTS_TABLE}
        ${where}
        ORDER BY at ASC, scope ASC, target_id ASC
        LIMIT ? OFFSET ?`
    )
    .all(...params) as Array<Record<string, unknown>>;
  return rows
    .map(toManualPlacement)
    .filter((entry): entry is PersistedManualPlacement => entry !== null);
}

/** 读口条数上限的钳位（超硬上限 ⇒ 截断；非数 ⇒ 落缺省）。 */
function clampLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return MANUAL_PLACEMENT_DEFAULT_LIMIT;
  const truncated = Math.trunc(limit);
  if (truncated <= 0) return MANUAL_PLACEMENT_DEFAULT_LIMIT;
  return Math.min(truncated, MANUAL_PLACEMENT_MAX_LIMIT);
}

/**
 * 归属值的入库形态：只有**非空字符串**才算归属，其余按「未归属」处理
 * （与 game-save-dao 的 normalizeInstanceId 同款口径 —— 跨进程输入是不可信输入）。
 */
function normalizeInstanceId(entry: PersistedManualPlacement): string | null {
  const instanceId = entry.instanceId;
  return typeof instanceId === 'string' && instanceId.length > 0 ? instanceId : null;
}

/**
 * 行 → 手动摆位条目。
 * why 词表外的 scope 整条丢掉（与 task_timeline 的读口同一纪律）：
 *   手改过的库不该让读回放的人整个炸掉；也**不静默改成别的合法 scope**（那是在编造）。
 */
function toManualPlacement(row: Record<string, unknown>): PersistedManualPlacement | null {
  const scope = String(row.scope ?? '');
  if (!MANUAL_PLACEMENT_SCOPES.includes(scope as ManualPlacementScope)) return null;
  return {
    scope: scope as ManualPlacementScope,
    targetId: String(row.target_id ?? ''),
    x: Number(row.x ?? 0),
    y: Number(row.y ?? 0),
    // 读口不靠表名推断：pinned 列是这份事实自带的标记（默认 1 —— 表里存的就是手动摆位）。
    pinned: Number(row.pinned ?? 1) !== 0,
    at: Number(row.at ?? 0),
    ...(row.instance_id === null || row.instance_id === undefined
      ? {}
      : { instanceId: String(row.instance_id) }),
  };
}
