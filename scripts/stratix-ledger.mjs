#!/usr/bin/env node
/**
 * 人工救场 CLI：任务账本投影（SAC 域一 L1 交付三）。
 *
 * 用法：
 *   node scripts/stratix-ledger.mjs list [--phase X]      列任务（读投影目录，不碰库）
 *   node scripts/stratix-ledger.mjs show <taskId>         打印该任务 md 全文
 *   node scripts/stratix-ledger.mjs rebuild               全量重建（读 SQLite → 渲染；哨兵保护）
 *   node scripts/stratix-ledger.mjs verify                全量哈希比对（exit 1 = 有漂移）
 *   node scripts/stratix-ledger.mjs note <taskId> <文本>   追加人工备注到该 md 的 ## notes 段
 * 全局选项：
 *   --data-dir <目录>     缺省 = resolveRuntimePaths 的 dataDir（即引擎同一份）；
 *   --project <id>        分域（W3）：只看 `<ledger>/<project>/tasks/` 这一个域；
 *                         缺省 `default` —— 与旧行为等价的救场面（旧行 instance_id 为 NULL）。
 *
 * 纪律（合同 L1-ledger-projection.md + W3-ledger-projects.md）：
 * W5 schema 预检（合同 W5-ledger-schema-preflight.md，R5 评审遗留 L1-M3 边界外情况）：
 *   五条命令**连库后先跑预检**再干活 —— list / show / note 原本不碰库，现在也为预检连库
 *   （旧库渲染出的投影是过期形状，指错 --data-dir 读旧库照样要拦）。缺投影列的旧 schema
 *   库在人话报错处拦截 exit 1，不再裸抛 `no such column: priority`：
 *   「该库 schema 版本 X 低于投影所需的 vN（缺列：…）。请先启动服务让引擎完成迁移，
 *   或用 --data-dir 指向正确数据目录」。版本探测优先读 schema_version 表（与引擎
 *   getSchemaVersion 同一条 SQL），读不到（表缺失）退回列探测口径，消息里如实说明；
 *   预检判定只看列（version 高但列缺 = 半迁移状态，照样拦）。表本身不存在不算「旧
 *   schema 缺列」工况，放行给既有查询错误路径（no such table，exit 1）。
 *
 * 纪律（合同 L1-ledger-projection.md）：
 *   - **零 token 红线**：本脚本是本地进程，任何读写不经模型、不是 agent 工具；
 *   - 对 SQLite **只读**（引擎现有的 sql.js 打开方式，SELECT 后永不落盘）——rebuild 也只读库，
 *     投影是派生物，权威在库；
 *   - note 只改投影文件、不回写库；rebuild 保留已存在文件的 ## notes 段（备注属投影层资产）；
 *   - 渲染 / 行映射 / notes 契约全部复用 core 纯模块 ledger-projection.ts（node 23 类型剥离直载），
 *     本文件只做参数解析与 IO 编排 —— 与引擎侧 service 同源，verify 的哈希比对才同标准；
 *   - 分域（W3）：project 段的目录名安全化与引擎侧 ledgerProjectDirName 同口径（本文件不能
 *     import 引擎 service —— DAO 依赖链），缺省 default；入口先跑旧布局迁移（幂等）再干活。
 *
 * 退出码：0 = 正常；1 = 漂移 / 文件缺失 / IO 失败 / schema 预检不过；2 = 用法错误。
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

// node 23.11 类型剥离：以下 TS 模块均为零相对依赖（或纯 node 内置依赖），可被 .mjs 直接 import。
// ⚠️ sqlite-adapter.ts 不能进这张清单：它 import fs-extra（CJS，命名导出探测不到，原生剥离拒载）。
import { resolveRuntimePaths } from '../src/app/services/runtime-paths.ts';
// W5 预检引用的版本号（唯一事实源，零依赖 leaf —— 就是为 node 直载脚本设计的进口）。
import { TARGET_SCHEMA_VERSION } from '../src/stratix-database/schema-version.ts';
import {
  LEDGER_REBUILD_SENTINEL,
  appendLedgerNote,
  composeLedgerFile,
  extractLedgerNotes,
  ledgerTaskFileName,
  ledgerTaskRowFromRecord,
} from '../src/core/ledger/ledger-projection.ts';
import initSqlJs from 'sql.js';

// ============================================================================
// 行 coerce（与 DAO 读口同口径 —— verify 比对双方必须渲染出同一行，别处不抄第二份逻辑）
// ============================================================================

/** character_tasks 的 status 词表（与表 CHECK 一致；词表外按 DAO 口径归一 failed）。 */
const TASK_STATUSES = new Set([
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
]);

/** 优先级词表（MissionPriority；DAO 读口只放词表内的值，这里同口径）。 */
const TASK_PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3']);

/**
 * task_meta JSON → 投影关心的键（poolHint / claim / pipeline）。
 * 与 DAO 的 parseTaskMeta 同一粗筛：坏 JSON / 坏形状的键丢弃而不是抛（读口不抛）。
 */
function parseLedgerMeta(raw) {
  const meta = {};
  if (typeof raw !== 'string' || raw.length === 0) return meta;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return meta;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return meta;
  const source = parsed;
  if (Array.isArray(source.poolHint) && source.poolHint.every((item) => typeof item === 'string')) {
    meta.poolHint = source.poolHint;
  }
  for (const key of ['claim', 'pipeline']) {
    const value = source[key];
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) meta[key] = value;
  }
  return meta;
}

/** 裸 SQL 行 → 投影输入记录（LedgerTaskSourceRecord 的 CLI 侧 coerce；字段口径同 DAO 读口）。 */
function coerceSourceRecord(row) {
  const meta = parseLedgerMeta(row.task_meta);
  return {
    id: String(row.id),
    prompt: String(row.prompt ?? ''),
    status: TASK_STATUSES.has(String(row.status)) ? String(row.status) : 'failed',
    createdAt: Number(row.created_at ?? 0),
    startedAt: row.started_at === null || row.started_at === undefined ? null : Number(row.started_at),
    endedAt: row.ended_at === null || row.ended_at === undefined ? null : Number(row.ended_at),
    ...(TASK_PRIORITIES.has(row.priority) ? { priority: row.priority } : {}),
    ...(meta.poolHint ? { poolHint: meta.poolHint } : {}),
    ...(meta.claim ? { claim: meta.claim } : {}),
    ...(meta.pipeline ? { pipeline: meta.pipeline } : {}),
  };
}

// ============================================================================
// IO 编排
// ============================================================================

/** 同目录原子写（tmp + rename —— 与引擎的 saveAtomically 同一手法）。 */
function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

function fail(message, code = 1) {
  process.stderr.write(`[stratix-ledger] ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = { _: [], dataDir: null, phase: null, project: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir') {
      const value = argv[++i];
      if (!value) fail('--data-dir 需要一个目录参数', 2);
      args.dataDir = value;
    } else if (arg === '--phase') {
      const value = argv[++i];
      if (!value) fail('--phase 需要一个相位参数', 2);
      args.phase = value;
    } else if (arg === '--project') {
      const value = argv[++i];
      if (!value || value.trim().length === 0) fail('--project 需要一个非空的项目 id', 2);
      args.project = value;
    } else if (arg.startsWith('--')) {
      fail(`未知选项：${arg}`, 2);
    } else {
      args._.push(arg);
    }
  }
  return args;
}

/** dataDir 解析：--data-dir 优先；缺省 = 引擎同一份（resolveRuntimePaths，env/平台约定）。 */
function dataDirOf(args) {
  if (args.dataDir) return path.resolve(args.dataDir);
  return resolveRuntimePaths().dataDir;
}

// ============================================================================
// 分域路径（W3）：project 段目录名安全化 —— 与引擎侧 ledgerProjectDirName 同口径
// （引擎的 service 模块挂着 DAO 依赖链，本脚本不能 import，这里按同一把尺复制）
// ============================================================================

// @since task_1797345040499_19：**项目**是规范名（缺省项目 = `stratix`；旧 `wsp_sandbox`
//   迁移映射到它）。分域目录在 `ledger/projects/<projectId>/` 下。
const DEFAULT_PROJECT = 'stratix';
const PROJECTS_DIR_NAME = 'projects';
const ORPHANED_DIR_NAME = 'orphaned';

/** 旧实例 id → 规范项目 id（与引擎侧 canonicalProjectId 同口径）。 */
const LEGACY_PROJECT_MAP = { wsp_sandbox: DEFAULT_PROJECT, wsp_demo: DEFAULT_PROJECT };

function canonicalProjectId(project) {
  if (typeof project !== 'string') return DEFAULT_PROJECT;
  const trimmed = project.trim();
  if (trimmed.length === 0) return DEFAULT_PROJECT;
  if (LEGACY_PROJECT_MAP[trimmed]) return LEGACY_PROJECT_MAP[trimmed];
  if (trimmed.startsWith('wsp_')) return DEFAULT_PROJECT;
  return trimmed;
}

function projectDirName(project) {
  const canonical = canonicalProjectId(project);
  const safe = canonical.replace(/[^A-Za-z0-9._-]/g, '_');
  const dirName = safe === '.' || safe === '..' ? '_' : safe;
  return path.join(PROJECTS_DIR_NAME, dirName);
}

function tasksDirOf(dataDir, project) {
  return path.join(dataDir, 'ledger', projectDirName(project), 'tasks');
}

function sentinelPathOf(dataDir) {
  return path.join(dataDir, 'ledger', LEDGER_REBUILD_SENTINEL);
}

// ---------------------------------------------------------------------------
// 旧单目录布局迁移（W3 交付四）：ledger/tasks/ → ledger/projects/stratix/tasks/，幂等。
//   与引擎侧 migrateLegacyLedgerLayout 同一套语义（整目录 rename 优先；双目录并存 = 逐文件
//   搬 + 撞名隔离进 orphaned/；空壳撤除）。入口先迁移动再干活 —— 救场 CLI 独立跑也自带迁移。
// ---------------------------------------------------------------------------

function migrateLegacyLayout(dataDir) {
  const ledgerDir = path.join(dataDir, 'ledger');
  const legacyDir = path.join(ledgerDir, 'tasks');
  let legacyEntries;
  try {
    legacyEntries = fs.readdirSync(legacyDir, { withFileTypes: true });
  } catch {
    return; // 旧目录不在（已迁移 / 全新部署）—— 幂等短路
  }
  const defaultTasksDir = tasksDirOf(dataDir, DEFAULT_PROJECT);
  if (!fs.existsSync(defaultTasksDir)) {
    try {
      fs.mkdirSync(path.dirname(defaultTasksDir), { recursive: true });
      fs.renameSync(legacyDir, defaultTasksDir);
      process.stderr.write(
        `[stratix-ledger] 旧单目录布局已迁移：ledger/tasks/ → ledger/${DEFAULT_PROJECT}/tasks/`
          + `（${legacyEntries.length} 项）\n`
      );
    } catch (error) {
      process.stderr.write(
        `[stratix-ledger] 旧布局迁移失败（不挡命令；rebuild 也能兜底）：`
          + `${error instanceof Error ? error.message : String(error)}\n`
      );
    }
    return;
  }
  let moved = 0;
  let quarantined = 0;
  const orphanedDir = path.join(ledgerDir, ORPHANED_DIR_NAME);
  for (const entry of legacyEntries) {
    if (!entry.isFile()) continue;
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
      process.stderr.write(
        `[stratix-ledger] 迁移撞名（${entry.name}）：default 域已有同名投影，旧副本隔离进 ledger/orphaned/\n`
      );
    } catch (error) {
      process.stderr.write(
        `[stratix-ledger] 迁移单项失败（${entry.name}，残留项下轮再迁）：`
          + `${error instanceof Error ? error.message : String(error)}\n`
      );
    }
  }
  try {
    if (fs.readdirSync(legacyDir).length === 0) fs.rmdirSync(legacyDir);
  } catch {
    /* 读不动 / 删不动就留着，不挡命令 */
  }
  if (moved > 0 || quarantined > 0) {
    process.stderr.write(
      `[stratix-ledger] 断点续迁完成：搬 ${moved} 项、隔离撞名 ${quarantined} 项（旧目录残留项下轮再迁）\n`
    );
  }
}

// ---------------------------------------------------------------------------
// 哨兵自愈（SAC FIX6 · L1-M2）：陈旧残留（持有进程已死 / 旧格式无 pid / 超 TTL）清理 + 告警；
//   活哨兵（别的进程正在 rebuild）报告不动。引擎侧同一套语义（ledger-projection-service）。
// ---------------------------------------------------------------------------

/** 陈旧哨兵的年龄上限（与服务同值；rebuild 是分钟级操作，1 小时远远有余）。 */
const SENTINEL_STALE_MS = 60 * 60 * 1000;

/** pid 判活：能发信号 = 活；ESRCH = 死；EPERM = 存在但不可发信号 = 活（保守不删）。 */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && error.code === 'EPERM';
  }
}

/**
 * 入口统一过一遍哨兵：陈旧 → 清理 + 告警（exit 语义不变）；活 → 告警说明现状。
 * 只对投影目录操作；失败（权限等）只告警，不挡命令（宁可保守，不误删活哨兵）。
 */
function checkSentinel(dataDir) {
  const sentinel = sentinelPathOf(dataDir);
  let raw;
  try {
    raw = fs.readFileSync(sentinel, 'utf8');
  } catch {
    return; // 没有哨兵（常态）
  }
  const pidMatch = /(?:^|\s)pid=(\d+)(?:\s|$)/.exec(raw);
  const pid = pidMatch === null ? null : Number(pidMatch[1]);
  let ageMs = 0;
  try {
    ageMs = Math.max(0, Date.now() - fs.statSync(sentinel).mtimeMs);
  } catch {
    ageMs = 0;
  }
  // 陈旧判定与服务侧同一把尺：无 pid 旧格式 = 残留；自己的 pid = 不判陈旧（同进程重建中）；
  //   外部 pid 死了 = 残留；活着但超 TTL = 按 pid 复用兜底判残留。
  let stale;
  if (pid === null) stale = true;
  else if (pid === process.pid) stale = false;
  else stale = !pidAlive(pid) || ageMs > SENTINEL_STALE_MS;
  if (stale) {
    try {
      fs.unlinkSync(sentinel);
      process.stderr.write(
        `[stratix-ledger] 清理陈旧重建哨兵（残留 ${Math.round(ageMs / 1000)}s，pid=${pid ?? '无'}）：`
          + `上次 rebuild 中断且持有进程已不在\n`
      );
    } catch (error) {
      process.stderr.write(
        `[stratix-ledger] 陈旧重建哨兵清理失败（${error instanceof Error ? error.message : String(error)}）：留着不挡只读命令\n`
      );
    }
    return;
  }
  process.stderr.write(
    `[stratix-ledger] 重建进行中（pid=${pid}，已跑 ${Math.round(ageMs / 1000)}s）：`
      + `引擎侧单任务同步会被跳过，等 rebuild 收尾\n`
  );
}

function dbPathOf(dataDir) {
  // 与 StratixDatabase 同一推导：path.join(dataDir, `${DEFAULT_FILENAME}.sqlite`)。
  return path.join(dataDir, 'stratix.db.sqlite');
}

// ============================================================================
// 只读开库（引擎现有的打开方式：sql.js 加载整个库文件进内存跑 SELECT，永不落盘）
// ============================================================================

const require = createRequire(import.meta.url);
let sqlJsReady = null;

/** sql.js 初始化（wasm 从安装包定位 —— 与 sqlite-adapter 的 ensureSqlJs 同一手法）。 */
function sqlJs() {
  if (!sqlJsReady) {
    sqlJsReady = initSqlJs({
      locateFile: (file) => {
        if (file.endsWith('.wasm')) {
          try {
            return require.resolve(`sql.js/dist/${file}`);
          } catch {
            return file;
          }
        }
        return file;
      },
    });
  }
  return sqlJsReady;
}

/** 只读连接：SELECT 助手 + close（sql.js 的内存库不 export 就不会写回文件）。 */
class ReadonlyDb {
  constructor(conn) {
    this.conn = conn;
    /** 本次读入的磁盘快照 mtime（epoch ms，SAC FIX6 · L1-M3）：判断「投影比快照新」的基准。 */
    this.snapshotMtimeMs = 0;
  }

  /** 跑一条参数化 SELECT，返回全部行（对象数组）。 */
  all(sql, ...params) {
    const stmt = this.conn.prepare(sql);
    try {
      if (params.length > 0) stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  close() {
    this.conn.close();
  }
}

/** epoch ms → ISO（输出用；非法时刻兜底原值 —— 与引擎投影同一纪律）。 */
function toIso(ms) {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? String(ms) : date.toISOString();
}

/**
 * 打开权威库（只读语义）：文件不存在直接报错 —— 不凭空造一个空库（那是写侧的事）。
 *
 * SAC FIX6 · L1-M3：这里读入的**只是一份磁盘快照**，不是活真相 —— 引擎（sql.js 内存库）
 *   写后 100ms 防抖落盘，引擎运行中时内存可能领先于磁盘。快照 mtime 记录在连接上，
 *   rebuild / verify 据此「明示滞后」：比快照新的投影不覆盖（rebuild）、孤儿只隔离不清除。
 */
async function openReadonlyDb(dataDir) {
  const dbPath = dbPathOf(dataDir);
  if (!fs.existsSync(dbPath)) {
    fail(`权威库不存在：${dbPath}（先启动引擎落一次库，或用 --data-dir 指对目录）`);
  }
  let snapshotMtimeMs = 0;
  try {
    snapshotMtimeMs = fs.statSync(dbPath).mtimeMs;
  } catch {
    snapshotMtimeMs = 0;
  }
  const SQL = await sqlJs();
  const conn = new SQL.Database(fs.readFileSync(dbPath));
  const db = new ReadonlyDb(conn);
  db.snapshotMtimeMs = snapshotMtimeMs;
  return db;
}

// ============================================================================
// W5 schema 预检（合同 W5-ledger-schema-preflight.md）：连库后、任何投影查询前先探测
//   所需列，缺列 ⇒ 人话报错 exit 1，不裸抛 `no such column`。
// ============================================================================

/**
 * 投影所需的列（queryTaskPage 的 SELECT 列清单 —— **单一事实源**：预检与查询都从这里
 * 取，改查询必改这里，反之亦然）。WHERE（status）与 ORDER BY（created_at, id）引用的列
 * 都在这份清单里，不需要另列。
 */
const PROJECTION_COLUMNS = Object.freeze([
  'id',
  'prompt',
  'status',
  'created_at',
  'started_at',
  'ended_at',
  'priority',
  'task_meta',
  'instance_id', // W3 分域：rebuild --project 按 instanceId 过滤，SELECT 必须带（W5×W3 合并实证漏列=分域 0 条）
]);

/**
 * 纯逻辑：所需列集合 vs 实际列集合的 diff。
 * 返回缺列清单，**保持 required 的顺序**（报错文案里清单顺序稳定，不随 PRAGMA 行序漂）；
 * 空数组 = 列全，预检放行。
 */
function missingProjectionColumns(required, actual) {
  const present = new Set(actual);
  return required.filter((column) => !present.has(column));
}

/**
 * 纯逻辑：预检报错文案（版本 X 已知 / 未知 / 半迁移三态）。
 * 版本未知（schema_version 表读不到）时如实说明走了列探测口径，不编版本号。
 */
function preflightMessage(version, missing) {
  const missingText = missing.join(', ');
  const fix = '请先启动服务让引擎完成迁移，或用 --data-dir 指向正确数据目录';
  if (version === null) {
    return `该库 schema 版本未知（schema_version 表读不到，按列探测缺列：${missingText}，`
      + `低于投影所需的 v${TARGET_SCHEMA_VERSION}）。${fix}`;
  }
  if (version < TARGET_SCHEMA_VERSION) {
    return `该库 schema 版本 ${version} 低于投影所需的 v${TARGET_SCHEMA_VERSION}`
      + `（缺列：${missingText}）。${fix}`;
  }
  // 版本号到位但列缺：半迁移状态（迁移中途断电 / 手工动过库），照拦但换个说法不冤枉版本号。
  return `该库 schema 版本 ${version} 但投影所需列缺失（缺列：${missingText}，`
    + `库可能处于半迁移状态）。${fix}`;
}

/** 实际列探测：PRAGMA table_info(character_tasks) → 列名数组；表不存在 → 空数组（不抛）。 */
function readTaskTableColumns(db) {
  let rows;
  try {
    rows = db.all('PRAGMA table_info(character_tasks)');
  } catch {
    return [];
  }
  return rows.map((row) => String(row.name));
}

/**
 * 版本探测（合同：优先读 schema_version 表）：与引擎 getSchemaVersion 同一条 SQL
 * （SELECT MAX(version)）；表缺失（抛 no such table）→ null，交由消息层走列探测口径；
 * 表在但空 → 0（引擎同口径：没有已应用版本 = 基线未迁移）。
 */
function readSchemaVersion(db) {
  let rows;
  try {
    rows = db.all('SELECT MAX(version) as version FROM schema_version');
  } catch {
    return null;
  }
  const value = rows[0]?.version;
  return typeof value === 'number' ? value : 0;
}

/**
 * 预检入口：缺列 → fail()（exit 1，人话文案）；列全 → 放行。
 * 表不存在（PRAGMA 0 行）不算「旧 schema 缺列」工况 —— 放行给既有查询错误路径
 * （no such table，exit 1）：那是「指错目录 / 全新空库」，不是「库太旧」，文案不同。
 */
function preflightSchema(db) {
  const actualColumns = readTaskTableColumns(db);
  if (actualColumns.length === 0) return;
  const missing = missingProjectionColumns(PROJECTION_COLUMNS, actualColumns);
  if (missing.length === 0) return;
  fail(preflightMessage(readSchemaVersion(db), missing), 1);
}

/** 单页查询（rebuild 首条查询要单独跑，见 cmdRebuild；口径与 forEachDbRow 同一条 SQL）。 */
const PAGE_SIZE = 100;

function queryTaskPage(db, offset) {
  // SELECT 列清单 = PROJECTION_COLUMNS（W5 预检的单一事实源，两处同步不再靠人眼）。
  return db.all(
    `SELECT ${PROJECTION_COLUMNS.join(', ')}
     FROM character_tasks
     WHERE status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')
     ORDER BY created_at, id
     LIMIT ? OFFSET ?`,
    PAGE_SIZE,
    offset
  );
}

/** 全量枚举任务行（分页 SELECT；sql.js 是进程内快照，翻页口径天然一致）。第二参给原始行（W3：instance_id 分域判定要用）。 */
function forEachDbRow(db, visit) {
  let offset = 0;
  let total = 0;
  for (;;) {
    const rows = queryTaskPage(db, offset);
    for (const row of rows) {
      visit(coerceSourceRecord(row), row);
      total += 1;
    }
    if (rows.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return total;
}

/** 现有投影的 taskId 集（文件名剥 .md）。 */
function existingProjectionIds(tasksDir) {
  const ids = new Set();
  let entries = [];
  try {
    entries = fs.readdirSync(tasksDir, { withFileTypes: true });
  } catch {
    return ids;
  }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.md')) ids.add(entry.name.slice(0, -'.md'.length));
  }
  return ids;
}

function readExistingNotes(file) {
  try {
    return extractLedgerNotes(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 命令
// ---------------------------------------------------------------------------

/** 行的分域名（W3）：project = 行自带 instance_id，缺省 default（路径层安全化同口径）。 */
function rowProject(row) {
  return row.instance_id === null || row.instance_id === undefined ? null : String(row.instance_id);
}

/** list [--phase X]：读该分域的投影目录（不碰库），每行 `taskId\tphase\ttitle`。 */
function cmdList(args, dataDir) {
  const tasksDir = tasksDirOf(dataDir, args.project);
  const rows = [];
  for (const id of existingProjectionIds(tasksDir)) {
    let content;
    try {
      content = fs.readFileSync(path.join(tasksDir, `${id}.md`), 'utf8');
    } catch {
      continue;
    }
    const firstLine = content.split('\n', 1)[0] ?? '';
    const heading = /^# (\S+) (.*)$/.exec(firstLine);
    const phaseMatch = /^- phase: (.*)$/m.exec(content);
    const taskId = heading ? heading[1] : id;
    const title = heading ? heading[2] : '';
    const phase = phaseMatch ? phaseMatch[1].trim() : '';
    if (args.phase && phase !== args.phase) continue;
    rows.push([taskId, phase, title]);
  }
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [taskId, phase, title] of rows) {
    process.stdout.write(`${taskId}\t${phase}\t${title}\n`);
  }
  return 0;
}

/** show <taskId>：打印该 md 全文（该分域目录里的）。 */
function cmdShow(args, dataDir) {
  const taskId = args._[1];
  if (!taskId) fail('用法：show <taskId>', 2);
  const file = path.join(tasksDirOf(dataDir, args.project), ledgerTaskFileName(taskId));
  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch {
    fail(`投影不存在：${file}（先跑 rebuild）`);
  }
  process.stdout.write(content);
  return 0;
}

/**
 * rebuild 期间的信号守卫（SAC FIX6 · L1-M2）：SIGINT / SIGTERM 先撤哨兵再退出 ——
 *   被打断的 rebuild 不再留「同步静默停更」的残留（哨兵自愈兜底之外的第一道防线）。
 * 返回解除函数（正常收尾后摘掉，不影响后续 process.exit 的退出码语义）。
 */
function installSentinelSignalGuards(sentinel) {
  const onSignal = (code) => () => {
    try {
      fs.unlinkSync(sentinel);
    } catch {
      /* 哨兵已不在 = 无事可做 */
    }
    process.exit(code);
  };
  const onInt = onSignal(130);
  const onTerm = onSignal(143);
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  return () => {
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
  };
}

/** rebuild：全量重建（只读库 → 渲染 → 原子写；哨兵保护；notes 保留；孤儿隔离）。
 *  W3 分域：--project 选中的域 = 唯一写面 —— 该域的行重写、该域目录扫孤儿；别的域一眼不看。 */
async function cmdRebuild(args, dataDir) {
  const tasksDir = tasksDirOf(dataDir, args.project);
  const ledgerDir = path.join(dataDir, 'ledger');
  const orphanedDir = path.join(ledgerDir, 'orphaned');
  const sentinel = sentinelPathOf(dataDir);
  const domain = projectDirName(args.project);
  // 回执里报**项目 id**（规范名），不报目录段（目录段带 `projects/` 根段，人读不直观）。
  const projectLabel = canonicalProjectId(args.project);
  const db = await openReadonlyDb(dataDir);
  preflightSchema(db); // W5 预检：缺列在 mkdir / 落哨兵 / 首条查询之前就拦（exit 1，人话文案）
  try {
    fs.mkdirSync(tasksDir, { recursive: true });
    // 哨兵在**首条查询成功之后**才落（SAC FIX6 · L1-M2）：坏库 / 表缺失这类查询期失败
    //   发生在哨兵之前 —— 不给引擎留「单任务同步静默停更」的残留（哨兵自愈是兜底，这里是少留）。
    const firstPage = queryTaskPage(db, 0);
    fs.writeFileSync(sentinel, `${new Date().toISOString()} pid=${process.pid}\n`);
    const removeSignalGuards = installSentinelSignalGuards(sentinel);
    let written = 0;
    let skippedNewer = 0;
    let removedOrphans = 0;
    let failure = null;
    try {
      const seen = new Set();
      const snapshotMtime = db.snapshotMtimeMs;
      const ingest = (rows) => {
        for (const row of rows) {
          // 分域过滤（W3）：行不属本域 ⇒ 不写不记（别的域是别的域的 rebuild 的活）。
          if (projectDirName(rowProject(row)) !== domain) continue;
          const record = coerceSourceRecord(row);
          seen.add(record.id);
          const file = path.join(tasksDir, ledgerTaskFileName(record.id));
          // 比快照新的投影不覆盖（SAC FIX6 · L1-M3）：投影的 mtime 晚于磁盘快照 ⇒ 它
          //   反映的引擎内存状态可能领先于这份快照，用旧快照回写 = 把投影回退到旧相位
          //   （活引擎的下一次 persist 本会重同步，轮不到这份滞后快照越权）。跳过 + 明示。
          let currentMtimeMs = null;
          try {
            currentMtimeMs = fs.statSync(file).mtimeMs;
          } catch {
            currentMtimeMs = null;
          }
          if (currentMtimeMs !== null && currentMtimeMs > snapshotMtime) {
            skippedNewer += 1;
            process.stderr.write(
              `[stratix-ledger] 跳过 ${record.id}：投影（mtime=${toIso(currentMtimeMs)}）比快照新（mtime=${toIso(snapshotMtime)}），`
                + `引擎内存可能领先于磁盘快照 —— 不用旧快照覆盖\n`
            );
            continue;
          }
          atomicWrite(file, composeLedgerFile(ledgerTaskRowFromRecord(record), readExistingNotes(file)));
          written += 1;
        }
      };
      ingest(firstPage);
      let offset = PAGE_SIZE;
      for (;;) {
        const rows = queryTaskPage(db, offset);
        ingest(rows);
        if (rows.length < PAGE_SIZE) break;
        offset += PAGE_SIZE;
      }
      // 孤儿处理改为**隔离**（SAC FIX6 · L1-M3）：任务行不在本次快照里 ≠ 真孤儿 —— 活引擎
      //   的行可能还没落盘（≤100ms 防抖窗口）。移进 ledger/orphaned/ 可随时挪回来，
      //   修前 unlinkSync 直接删活任务的投影，删错不可恢复。W3：只扫本域目录。
      for (const id of existingProjectionIds(tasksDir)) {
        if (seen.has(id)) continue;
        fs.mkdirSync(orphanedDir, { recursive: true });
        fs.renameSync(path.join(tasksDir, `${id}.md`), path.join(orphanedDir, `${id}.md`));
        removedOrphans += 1;
        process.stderr.write(
          `[stratix-ledger] 隔离孤儿投影（${domain}/${id}）→ ledger/orphaned/：任务行不在本次快照里（活引擎可能尚未落盘）\n`
        );
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    removeSignalGuards();
    if (failure !== null) {
      process.stderr.write(`[stratix-ledger] 重建中断（哨兵保留，可重跑）：${failure}\n`);
      fail('rebuild 失败');
    }
    fs.unlinkSync(sentinel);
    process.stdout.write(
      `rebuilt ${written} task(s) into ${tasksDir}（project=${projectLabel}；清除孤儿 ${removedOrphans} 个`
        + `${skippedNewer > 0 ? `；跳过比快照新的投影 ${skippedNewer} 个` : ''}`
        + `；快照 mtime=${toIso(db.snapshotMtimeMs)}）\n`
    );
    return 0;
  } finally {
    db.close(); // 只读纪律：sql.js 内存库不 export，永不写回文件
  }
}

/** verify：全量哈希比对（期望 = compose(库渲染, 现有 notes)）；exit 1 = 有漂移。
 *  W3 分域：只核对该域 —— 该域的行 vs 该域目录的文件；别的域的文件是 orphan 也不报（互不串）。 */
async function cmdVerify(args, dataDir) {
  const tasksDir = tasksDirOf(dataDir, args.project);
  const domain = projectDirName(args.project);
  const db = await openReadonlyDb(dataDir);
  preflightSchema(db); // W5 预检：旧 schema 库的「verify 全绿」是假阴性（渲染要缺列兜底），先拦
  try {
    const drift = [];
    let checked = 0;
    const seen = new Set();
    forEachDbRow(db, (record, row) => {
      // 分域过滤（W3）：行不属本域 ⇒ 整行跳过（不比对、不进 seen —— 本域目录的孤儿判定不受影响）。
      if (projectDirName(rowProject(row)) !== domain) return;
      seen.add(record.id);
      const file = path.join(tasksDir, ledgerTaskFileName(record.id));
      let actual = null;
      try {
        actual = fs.readFileSync(file, 'utf8');
      } catch {
        actual = null;
      }
      if (actual === null) {
        drift.push(`missing\t${record.id}`);
        return;
      }
      checked += 1;
      const expected = composeLedgerFile(ledgerTaskRowFromRecord(record), readExistingNotes(file));
      if (actual !== expected) drift.push(`mismatch\t${record.id}`);
    });
    for (const id of existingProjectionIds(tasksDir)) {
      if (!seen.has(id)) drift.push(`orphan\t${id}`);
    }
    // 明示滞后（SAC FIX6 · L1-M3）：比对基准是磁盘快照，不是活引擎 —— 引擎运行中时
    //   内存库可能领先（写后 100ms 防抖落盘）。两种结论（ok / 有漂移）都要带上这行：
    //   「漂移」可能是引擎领先于快照，「ok」也可能只是快照落后 —— 结论都以快照为界。
    const lagNote =
      `[stratix-ledger] 比对基准 = 磁盘快照（mtime=${toIso(db.snapshotMtimeMs)}）：`
      + `引擎运行中时内存库可能领先于磁盘快照，结论以快照为界\n`;
    if (drift.length > 0) {
      for (const line of drift) process.stdout.write(`DRIFT ${line}\n`);
      process.stdout.write(
        `ledger verify：${drift.length} 条漂移（checked ${checked}；快照 mtime=${toIso(db.snapshotMtimeMs)}）\n`
      );
      process.stderr.write(lagNote);
      return 1;
    }
    process.stdout.write(
      `ledger verify：ok（checked ${checked}，无漂移；快照 mtime=${toIso(db.snapshotMtimeMs)}）\n`
    );
    process.stderr.write(lagNote);
    return 0;
  } finally {
    db.close();
  }
}

/** note <taskId> <文本...>：追加人工备注到 ## notes 段（只改投影文件，不回写库；该分域的文件）。 */
function cmdNote(args, dataDir) {
  const taskId = args._[1];
  const text = args._.slice(2).join(' ');
  if (!taskId || text.trim().length === 0) fail('用法：note <taskId> <文本>', 2);
  const file = path.join(tasksDirOf(dataDir, args.project), ledgerTaskFileName(taskId));
  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch {
    fail(`投影不存在：${file}（先跑 rebuild 再记备注）`);
  }
  const stamped = `${new Date().toISOString()} ${text}`;
  atomicWrite(file, appendLedgerNote(content, stamped));
  process.stdout.write(`note appended: ${file}\n`);
  return 0;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/**
 * W5 预检包装（list / show / note 用）：这三条原本不碰库，为预检连库 ——
 * 开库（只读）→ 预检（缺列 exit 1）→ 跑命令 → 关库。rebuild / verify 自己开库，
 * 在各自入口过预检，不走这里（避免二次开库）。
 */
async function withPreflight(dataDir, runCommand) {
  const db = await openReadonlyDb(dataDir);
  try {
    preflightSchema(db);
    return runCommand();
  } finally {
    db.close(); // 只读纪律：sql.js 内存库不 export，永不写回文件
  }
}

const USAGE = `用法：node scripts/stratix-ledger.mjs <command> [args]
  list [--phase X]            列任务（taskId / phase / title，读投影目录）
  show <taskId>               打印该任务 md 全文
  rebuild                     全量重建（读 SQLite → 渲染；哨兵保护；notes 保留）
  verify                      全量哈希比对（exit 1 = 有漂移）
  note <taskId> <文本>        追加人工备注（## notes 段）
全局选项：
  --data-dir <目录>           缺省 = 引擎 dataDir
  --project <id>              分域（缺省 default）：list/show/rebuild/verify/note 全部只看
                              <ledger>/<project>/tasks/ 这一个域`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];
  const dataDir = dataDirOf(args);
  // 旧布局迁移（W3 交付四，幂等）：先搬再干活 —— 救场 CLI 独立跑也自带迁移，不依赖引擎启动过。
  migrateLegacyLayout(dataDir);
  // 哨兵自愈 + 报告（SAC FIX6 · L1-M2）：所有投影命令入口统一过一遍 —— 陈旧残留顺手清掉，
  //   活重建如实告知（让操作者知道此刻 list / verify 的读数可能正在被覆盖）。
  checkSentinel(dataDir);
  switch (command) {
    // W5：五条命令全走预检。list / show / note 经 withPreflight 连库探测后再干活；
    //   未知命令（default）不连库 —— 用法错误 exit 2 的语义不依赖库的状态。
    case 'list':
      process.exit(await withPreflight(dataDir, () => cmdList(args, dataDir)));
      return;
    case 'show':
      process.exit(await withPreflight(dataDir, () => cmdShow(args, dataDir)));
      return;
    case 'rebuild':
      process.exit(await cmdRebuild(args, dataDir));
      return;
    case 'verify':
      process.exit(await cmdVerify(args, dataDir));
      return;
    case 'note':
      process.exit(await withPreflight(dataDir, () => cmdNote(args, dataDir)));
      return;
    default:
      process.stderr.write(`${USAGE}\n`);
      process.exit(2);
      return;
  }
}

main().catch((error) => {
  process.stderr.write(`[stratix-ledger] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
