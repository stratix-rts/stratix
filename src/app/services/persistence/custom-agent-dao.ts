/**
 * 文件职责：自定义 agent 注册表的 SQLite DAO（task_056）—— custom_agents 表的
 *   建表 / 插入 / 删除 / 全量读。**只做数据搬运**：参数绑定、行映射（与 game-save-dao 同一口径）。
 *   注册表存什么：id（名字派生 slug，拼进 kind 字符串对外广播）、name（显示名）、
 *   probeCmd（探测命令，exit 0 = 在装）、runCmdTemplate（执行模板，{prompt} 占位）、
 *   outputParser（'plain' | 'json'，CHECK 约束钉死词表）。
 * 输入：一个 better-sqlite3 兼容的数据库连接（SqliteDatabaseLike）+ 注册记录。
 * 输出：行 ↔ 记录（PersistedCustomAgentRecord）的双向映射。
 * 禁止事项：
 *   1. import fs / path / electron —— 连接由调用方给（生产 = stratix-database 单例，测试 = 内存库）；
 *   2. 判命令合法性 —— 白名单校验在 core/custom-agent.ts（三侧共用的那一道门），DAO 只存过审的串；
 *   3. 删角色 / 删检测行 —— 删除注册的联动语义（角色保留、只断检测）在主进程 IPC 层裁决；
 *   4. 拼 SQL 字符串 —— 一律参数绑定（?）。
 *
 * 安全边界：入库的 probeCmd / runCmdTemplate 已过 core 白名单校验（本模块不重复校验，
 * 但依赖 IPC 层在入口处再校验一次 —— IPC 是可信度最低的入口，纵深防御）。
 *
 * ============ P1-4 三个可选能力声明的持久化（@since task_1797539918077_27）============
 * 注册行多三列（**都可空**）：
 *   - stdin_payload   INTEGER（0/1）—— prompt 是否走 stdin；
 *   - response_schema TEXT（JSON 串）—— 注册行本地 schema（序列化存，**不**存结构化多列）；
 *   - watchdog_timeout_ms INTEGER —— 墙钟看门狗预算。
 * 口径（与 core/custom-agent.ts 的三字段一一对应）：
 *   1. **未声明 = 该列 NULL = 字段缺席**（不是 false / 不是空对象 —— 缺席才是「没开」）；
 *   2. 读回时**验证 / 归一**：schema 反序列化失败或不再满足 core 白名单 ⇒ 当作未声明
 *      （脏数据不许蒙混过关地进执行链路）；watchdog 非正数 / 非有限 ⇒ 当作未声明；
 *   3. **既有老表不删不重建**：缺列时**纯加列**（ALTER TABLE ADD COLUMN，可空无 DEFAULT）
 *      —— 旧行原样保留（读回来三个字段缺席），与 StratixDatabase 的加列迁移同一先例。
 *
 * 表结构与 src/stratix-database/StratixDatabase.ts 的 migrateCustomAgents 同构 ——
 * 改一处必须同步另一处（与 game-save / agent-health 的先例同一铁律）。
 *
 * @since v3.32，task_056。
 */

import { isCustomAgentResponseSchema, type CustomAgentOutputParser } from '../../../core/custom-agent';

/** custom_agents 表名（与 StratixDatabase 里的 DDL 同名 —— 改一处必须同步另一处）。 */
export const CUSTOM_AGENTS_TABLE = 'custom_agents';

/** custom_agents 表的一行（持久化形状；合法性校验在 core/custom-agent.ts）。 */
export interface PersistedCustomAgentRecord {
  /** 注册 id（名字派生 slug；拼进 kind = `custom:<id>`）。 */
  readonly id: string;
  /** 显示名（用户命名）。 */
  readonly name: string;
  /** 探测命令（exit 0 = 在装）。 */
  readonly probeCmd: string;
  /** 执行模板（恰好一个 {prompt} 占位符）。 */
  readonly runCmdTemplate: string;
  /** 输出解析器：plain（整段 stdout）| json（提结构化字段，取不到降级 plain）。 */
  readonly outputParser: CustomAgentOutputParser;
  readonly createdAt: number;
  /**
   * P1-4：prompt 走 stdin（未声明 = **字段缺席**，不是 false）。
   * 落库形态：INTEGER 0/1；读回时只有 1 ⇒ true。
   */
  readonly stdinPayload?: boolean;
  /**
   * P1-4：注册行本地 response schema（未声明 = **字段缺席**）。
   * 落库形态：JSON 串（TEXT）；读回时反序列化 + 过 core 白名单校验。
   */
  readonly responseSchema?: Record<string, unknown>;
  /**
   * P1-4：墙钟看门狗预算（ms；未声明 = **字段缺席**）。
   * 落库形态：INTEGER；读回时只认正有限数。
   */
  readonly watchdogTimeoutMs?: number;
}

/**
 * better-sqlite3 兼容的最小连接面（与 game-save-dao 的 SqliteDatabaseLike 同构 ——
 * 两个 DAO 都跑在同一个 sql.js 适配器上，类型各自声明避免跨文件耦合，形状必须保持一致）。
 */
export interface CustomAgentDbLike {
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  };
  exec(sql: string): void;
}

/**
 * 建表（IF NOT EXISTS：幂等，旧库新库都能直接调）。
 * 与 StratixDatabase 的 migrateCustomAgents DDL 同构；那边管 schema_version 迁移，
 * 这里是 DAO 自立兜底（裸库 / 测试库直接用 DAO 也能就位）。
 * CHECK 钉死 output_parser 词表：脏值进不了审计面（与 agent_health_events 的 event CHECK 同一手法）。
 *
 * P1-4：三个能力列**可空、无 DEFAULT** —— 「未声明」就是 NULL（读回即字段缺席）。
 */
export function ensureCustomAgentsTable(db: CustomAgentDbLike): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${CUSTOM_AGENTS_TABLE} (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      probe_cmd TEXT NOT NULL,
      run_cmd_template TEXT NOT NULL,
      output_parser TEXT NOT NULL CHECK (output_parser IN ('plain', 'json')),
      created_at INTEGER NOT NULL,
      stdin_payload INTEGER,
      response_schema TEXT,
      watchdog_timeout_ms INTEGER
    )
  `);
  // —— 既有老表（无这三列）→ 纯加列升级（幂等；**不删表重建** ⇒ 旧注册行不丢）。
  //   与 StratixDatabase.migrateCustomAgents 的加列迁移同一口径（那边管版本号链，
  //   这里是 DAO 自立兜底 —— 裸库 / 老库直接用 DAO 也能就位）。
  ensureCustomAgentCapabilityColumns(db);
}

/**
 * 既有 custom_agents 表的**纯加列**升级（P1-4）：缺哪列补哪列。
 *
 * why 不删表重建：重建会把旧注册行**全丢**（注册是长期真相，不是会话内存）——
 *   加列（可空、无 DEFAULT）不碰旧行，旧行读回来三个字段缺席（= 未声明）。
 */
export function ensureCustomAgentCapabilityColumns(db: CustomAgentDbLike): void {
  const columns = customAgentColumnNames(db);
  if (columns.size === 0) return; // 表还不存在（建表 DDL 已带三列）
  if (!columns.has('stdin_payload')) {
    db.exec(`ALTER TABLE ${CUSTOM_AGENTS_TABLE} ADD COLUMN stdin_payload INTEGER`);
  }
  if (!columns.has('response_schema')) {
    db.exec(`ALTER TABLE ${CUSTOM_AGENTS_TABLE} ADD COLUMN response_schema TEXT`);
  }
  if (!columns.has('watchdog_timeout_ms')) {
    db.exec(`ALTER TABLE ${CUSTOM_AGENTS_TABLE} ADD COLUMN watchdog_timeout_ms INTEGER`);
  }
}

/** 读表列名（PRAGMA 不支持参数绑定 —— 表名是模块常量，天然安全）。 */
function customAgentColumnNames(db: CustomAgentDbLike): Set<string> {
  const rows = db
    .prepare(`PRAGMA table_info(${CUSTOM_AGENTS_TABLE})`)
    .all() as Array<{ name?: unknown }>;
  return new Set(rows.map((row) => String(row.name ?? '')));
}

/**
 * 读回时的 schema 归一：反序列化 + 过 core 白名单。
 * 解析失败 / 不再是合法声明 ⇒ **当作未声明**（返回 null）——
 * 脏数据不许蒙混过关地进执行链路（fail closed）。
 */
function normalizeStoredSchema(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isCustomAgentResponseSchema(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/** 行 → 记录（脏值兜底：CHECK 已钉词表，这里只做类型收口；P1-4 三列按「NULL = 未声明」归一）。 */
function rowToRecord(row: Record<string, unknown>): PersistedCustomAgentRecord {
  const stdinRaw = row.stdin_payload;
  const schema = normalizeStoredSchema(row.response_schema);
  const watchdogRaw = row.watchdog_timeout_ms;
  const watchdog =
    typeof watchdogRaw === 'number' && Number.isFinite(watchdogRaw) && watchdogRaw > 0
      ? watchdogRaw
      : null;
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    probeCmd: String(row.probe_cmd ?? ''),
    runCmdTemplate: String(row.run_cmd_template ?? ''),
    outputParser: row.output_parser === 'json' ? 'json' : 'plain',
    createdAt: Number(row.created_at ?? 0),
    // 未声明 ⇒ **不加键**（缺席才是「没开」；false / null 都不许冒充「声明了 false」）。
    ...(stdinRaw === 1 || stdinRaw === '1' || stdinRaw === true ? { stdinPayload: true } : {}),
    ...(schema === null ? {} : { responseSchema: schema }),
    ...(watchdog === null ? {} : { watchdogTimeoutMs: watchdog }),
  };
}

/** 插入一条注册（id 冲突即失败 —— 重复注册该被 IPC 层的查重拦住，撞主键是编程错误）。 */
export function insertCustomAgent(db: CustomAgentDbLike, record: PersistedCustomAgentRecord): void {
  db.prepare(
    `INSERT INTO ${CUSTOM_AGENTS_TABLE} (id, name, probe_cmd, run_cmd_template, output_parser, created_at, stdin_payload, response_schema, watchdog_timeout_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    record.id,
    record.name,
    record.probeCmd,
    record.runCmdTemplate,
    record.outputParser,
    record.createdAt,
    record.stdinPayload === undefined ? null : record.stdinPayload ? 1 : 0,
    record.responseSchema === undefined ? null : JSON.stringify(record.responseSchema),
    record.watchdogTimeoutMs === undefined ? null : record.watchdogTimeoutMs
  );
}

/** 按 id 删一条注册（不存在不报错 —— 幂等删除，与 UI 的"重复点删除"和解）。 */
export function deleteCustomAgent(db: CustomAgentDbLike, id: string): void {
  db.prepare(`DELETE FROM ${CUSTOM_AGENTS_TABLE} WHERE id = ?`).run(id);
}

/** 全量读注册（按创建时间升序 —— 扫描列表 / 设置列表的展示序稳定，不跳变）。 */
export function loadCustomAgents(db: CustomAgentDbLike): PersistedCustomAgentRecord[] {
  const rows = db
    .prepare(`SELECT id, name, probe_cmd, run_cmd_template, output_parser, created_at,
                     stdin_payload, response_schema, watchdog_timeout_ms
              FROM ${CUSTOM_AGENTS_TABLE} ORDER BY created_at ASC, id ASC`)
    .all() as Array<Record<string, unknown>>;
  return rows.map(rowToRecord);
}

/** 按 id 查一条注册；不存在返回 null。 */
export function findCustomAgent(db: CustomAgentDbLike, id: string): PersistedCustomAgentRecord | null {
  const row = db
    .prepare(`SELECT id, name, probe_cmd, run_cmd_template, output_parser, created_at,
                     stdin_payload, response_schema, watchdog_timeout_ms
              FROM ${CUSTOM_AGENTS_TABLE} WHERE id = ?`)
    .get(id) as Record<string, unknown> | undefined;
  return row ? rowToRecord(row) : null;
}
