/**
 * 文件职责：**openclaw 通道的②级探活读口**（会话事件流 · @since task_1797507367720_33）。
 *
 * ============ 这一级在 openclaw 上为什么一直瞎 ============
 *   ②级探活答的是「这个会话最近还有没有事件」（见 liveness-probe.ts 文件头）。
 *   claude-code 有转写、kimi 有 state.json，**openclaw 之前一个读口都没有** ⇒
 *   `resolveSessionEventStream` 回落 `null` ⇒ 这一级在 openclaw 通道**恒 unknown**、
 *   永远不提供活性证据（车道画像审计 reports/weak-model/task_1797502264775_7.md
 *   §2.4 与 §3 S2 实锤：千问车道的判活支撑全押①级进程树，无结构保证）。
 *
 * ============ openclaw 的会话落在哪（真机事实）============
 *   openclaw v2026.12.1 的会话**不再落 per-session 文件**：
 *     - 旧的 `<stateDir>/agents/<agent>/sessions/<id>.jsonl` 转写已迁进 sqlite
 *       （宿主上只剩 `*.jsonl.deleted.*.zst` 归档）；
 *     - 活跃的会话事件流在**状态库** `<stateDir>/state/openclaw.sqlite` 的
 *       `audit_events` 表里 —— 网关每起一次 run、每动一次工具都写一行
 *       （kind ∈ {agent_run, tool_action}；列含 session_key / session_id / agent_id /
 *       run_id / occurred_at；occurred_at = epoch ms）。
 *   ⇒ 本读口 = 读这张表里「**本会话最近一条事件**」的时刻。
 *
 * ============ 会话 id 的对应（真机事实）============
 *   网关形态（生产默认形态，`STRATIX_OPENCLAW_EXEC` 未打开时）：
 *     `openclaw agent --session-id <uuid> --message … --json`
 *   —— `--session-id` 落的是**该 agent 的 explicit 段**：
 *     session_key = `agent:<agentId>:explicit:<uuid>`，session_id = `<uuid>`。
 *   Stratix 自己种的 uuid（adapter `prepare`：无 sessionId 且无 agentId 时 randomUUID）
 *     就是本次任务**独占**的会话 ⇒ 只认这个 id。
 *
 * ============ 为什么按 session_id 查、不按 session_key 查 ============
 *   session_key 里带 agent id（`agent:main:explicit:<uuid>`），那个 `main` 是 openclaw
 *   的**默认 agent**（真机配置 `agents.defaults.systemAgent.agentId = main`）——
 *   写死它等于把「openclaw 换默认 agent」变成静默失效（读不到 ⇒ 恒 unknown，
 *   退回到本单开工前的形态）。改成按 **session_id**（uuid，唯一）查，不依赖 agent id。
 *
 * ============ 口径（与既有②级一致）============
 *   - **只读**：状态库只读打开（`readOnly`），只跑 SELECT，绝不写；
 *   - **不抛错**：任何意外（库不存在 / 表没有 / 打不开 / 驱动缺失）都交 null
 *     ⇒ 这一级降级为 unknown（fail closed 语义逐字不变：探不到 ≠ 活着，也不豁免）；
 *   - **有界**：只查「本轮开始之后」的事件，且扫描窗有上限（perf 硬约束）；
 *   - **只认活动条目**：只认 {@link OPENCLAW_ACTIVITY_EVENT_KINDS}（run / 工具动作），
 *     将来 openclaw 若加进「记账型」事件（心跳之类），它们**不算**活性证据
 *     —— 与 claude-code 侧「记账条目不算一步」同款纪律（只收紧不放宽）。
 *
 * @since task_1797507367720_33
 */

import { existsSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';

/** openclaw 状态目录的环境变量（真机事实：openclaw 的 `resolveStateDir` 认它）。 */
export const OPENCLAW_STATE_DIR_ENV = 'OPENCLAW_STATE_DIR';

/** openclaw 的 profile 环境变量（认它 ⇒ 状态目录带 profile 后缀）。 */
export const OPENCLAW_PROFILE_ENV = 'OPENCLAW_PROFILE';

/** 状态库相对状态目录的位置（真机事实：openclaw 自己的布局 `<stateDir>/state/openclaw.sqlite`）。 */
export const OPENCLAW_STATE_DB_RELATIVE_PATH = join('state', 'openclaw.sqlite');

/**
 * 算「活性证据」的事件类型（白名单）。
 *
 * why 白名单：openclaw 的 `audit_events` 里将来可能出现**记账型**事件（心跳 / 轮询之类）——
 *   它们照样带 `occurred_at`，若不筛掉就会变成「心跳把空闲判定喂活」
 *   （claude-code 侧同款事故：task_1797473793083_47 的转写 756 行里 309 行是记账条目）。
 *   只认真动作 ⇒ 将来多出来的记账条目不会把静默的会话判活。
 */
export const OPENCLAW_ACTIVITY_EVENT_KINDS: readonly string[] = ['agent_run', 'tool_action'];

/**
 * 扫描窗上限（ms）：查最近事件时只看最近这一段时间里发生的事。
 *
 * why 有界：状态库是**全机共享**的（所有 agent / 所有会话都往里写），
 *   按时间下标倒着扫，扫的行数 = 这段时间里全机的事件条数 —— 不封顶就是无界读
 *   （perf 硬约束）。封顶 1 小时：比任何一条 idle 窗口都长得多
 *   （idle 窗口上限 = 车道画像的 360s），超出这个范围的旧事件对本轮判定没有意义
 *   （旧事件一律判「过时」⇒ 判死，方向一致）。
 */
export const OPENCLAW_EVENT_SCAN_WINDOW_MS = 60 * 60 * 1000;

/**
 * openclaw 的状态目录（真机事实，逐条照 openclaw 的 `resolveStateDir` 抄）：
 *   1. `OPENCLAW_STATE_DIR` 是绝对路径 ⇒ 直接用；
 *   2. `OPENCLAW_STATE_DIR` 是相对路径 ⇒ 按当前工作目录解析（openclaw 口径）；
 *   3. 给了 `OPENCLAW_PROFILE`（且不是 `default`）⇒ `<home>/.openclaw-<profile>`；
 *   4. 否则 ⇒ `<home>/.openclaw`。
 */
export function openclawStateDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir()
): string {
  const raw = env[OPENCLAW_STATE_DIR_ENV]?.trim();
  if (raw !== undefined && raw.length > 0) {
    // 绝对路径直接用；相对路径按当前工作目录解析（openclaw 口径：path.resolve）。
    return resolve(raw);
  }
  const profile = normalizeOpenclawProfile(env[OPENCLAW_PROFILE_ENV]);
  if (profile !== null) return join(home, `.openclaw-${profile}`);
  return join(home, '.openclaw');
}

/** openclaw 的状态库路径（`<stateDir>/state/openclaw.sqlite`）。 */
export function openclawStateDbPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir()
): string {
  return join(openclawStateDir(env, home), OPENCLAW_STATE_DB_RELATIVE_PATH);
}

/** profile 名归一（照 openclaw 的 `normalizeProfileName`：`default` 视为没给）。 */
function normalizeOpenclawProfile(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed.length === 0) return null;
  if (trimmed.toLowerCase() === 'default') return null;
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(trimmed)) return null;
  return trimmed;
}

// ============================================================================
// 读口
// ============================================================================

/** 读口的一次查询（全是显式入参 ⇒ 单测可注入、可复现）。 */
export interface OpenclawSessionEventQuery {
  /** openclaw 状态库路径。 */
  readonly dbPath: string;
  /** 本次任务**独占**的会话 id（openclaw 显式会话的 uuid）。 */
  readonly sessionId: string;
  /** 本轮拉起时刻（epoch ms）—— 更早的事件不算本轮的活性证据。 */
  readonly sinceMs: number;
  /** 当前时刻（epoch ms）—— 用来给扫描窗封顶。 */
  readonly nowMs: number;
}

/** openclaw 会话事件读口（返回最近事件时刻；没有 ⇒ null = 没有活性证据）。 */
export type OpenclawSessionEventReader = (query: OpenclawSessionEventQuery) => number | null;

/**
 * 读 openclaw 会话最近一条**活动**事件的时刻（epoch ms）；没有 ⇒ null。
 *
 * 口径：
 *   1. 状态库**只读**打开（打不开 ⇒ null，不抛）；
 *   2. 查 `audit_events` 里 `session_id = 本会话` 且 `occurred_at >= 扫描下界` 的最大时刻；
 *      下界 = max(本轮拉起时刻, 现在 - {@link OPENCLAW_EVENT_SCAN_WINDOW_MS})；
 *   3. 只认 {@link OPENCLAW_ACTIVITY_EVENT_KINDS} 白名单里的活动条目；
 *   4. 任何意外（表不存在 / 驱动缺失 / 语句失败）⇒ null（**不编造**）。
 */
export function readOpenclawLastEventAt(query: OpenclawSessionEventQuery): number | null {
  const sessionId = query.sessionId.trim();
  if (sessionId.length === 0) return null;
  if (!existsSync(query.dbPath)) return null;
  const sqlite = loadNodeSqlite();
  if (sqlite === null) return null;
  let db: SqliteDatabaseLike;
  try {
    db = new sqlite.DatabaseSync(query.dbPath, { readOnly: true });
  } catch {
    return null;
  }
  try {
    const floor = Math.max(query.sinceMs, query.nowMs - OPENCLAW_EVENT_SCAN_WINDOW_MS);
    const placeholders = OPENCLAW_ACTIVITY_EVENT_KINDS.map(() => '?').join(', ');
    const statement = db.prepare(
      'SELECT MAX(occurred_at) AS last_event_at FROM audit_events ' +
        `WHERE session_id = ? AND occurred_at >= ? AND kind IN (${placeholders})`
    );
    const row = statement.get(
      sessionId,
      floor,
      ...OPENCLAW_ACTIVITY_EVENT_KINDS
    ) as { readonly last_event_at?: unknown } | undefined;
    if (row === undefined || row === null) return null;
    return toEpochMs(row.last_event_at);
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      /* 关不掉就算了（只读连接，不留事务） */
    }
  }
}

/** 把库里读出来的时刻归一成 epoch ms（node:sqlite 可能给 bigint）。 */
function toEpochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  return null;
}

// ============================================================================
// 驱动（node:sqlite）
// ============================================================================

/** `node:sqlite` 的最小面（只用到 prepare / get / close）。 */
interface SqliteStatementLike {
  get(...params: unknown[]): unknown;
}

interface SqliteDatabaseLike {
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface NodeSqliteModuleLike {
  DatabaseSync: new (path: string, options?: { readonly readOnly?: boolean }) => SqliteDatabaseLike;
}

/**
 * 取 node 内建的 `node:sqlite`；取不到 ⇒ null（这一级降级为 unknown）。
 *
 * why 用 `process.getBuiltinModule` 而不是 `import 'node:sqlite'`：
 *   1. **不引静态依赖** —— 本仓的 `@types/node` 是 ^20（没有 node:sqlite 的类型），
 *      静态 import 会在 typecheck 阶段就炸；
 *   2. **不引打包依赖** —— 这段代码会被 Electron 主进程与渲染侧打包链扫到，
 *      静态 import 一个 node 内建模块会让浏览器侧构建失败；
 *   3. **老内核降级干净** —— Electron 33 的内核是 Node 20（没有 node:sqlite），
 *      取不到就交 null ⇒ 该通道这一级回到 unknown（fail closed，逐字不变）。
 */
function loadNodeSqlite(): NodeSqliteModuleLike | null {
  try {
    const proc = process as unknown as {
      getBuiltinModule?: (id: string) => unknown;
    };
    if (typeof proc.getBuiltinModule !== 'function') return null;
    const mod = proc.getBuiltinModule.call(process, 'node:sqlite') as
      | NodeSqliteModuleLike
      | undefined;
    if (mod === undefined || mod === null) return null;
    if (typeof mod.DatabaseSync !== 'function') return null;
    return mod;
  } catch {
    return null;
  }
}

/**
 * 本进程**能不能读** openclaw 状态库（驱动在不在）。
 *
 * why 单独给一个口：定位口要能区分「**流不在**」与「**流在、但没事件**」——
 *   前者是「探不到」（②级 unknown），后者才是「判死」。
 *   驱动不在（Electron 33 的 Node 20 内核）时，本进程**探不到**这个流 ⇒ 交 unknown，
 *   不能报成「流里没有事件时间戳」（那是编造）。
 */
export function openclawSessionEventsReadable(): boolean {
  return loadNodeSqlite() !== null;
}
