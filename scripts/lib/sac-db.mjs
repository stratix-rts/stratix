/**
 * SAC 脚本共用的权威库只读读口（D12）。
 * ---------------------------------------------------------------------------
 * 「sql.js 加载整库进内存跑 SELECT、永不 export 落盘」的打开方式与
 * scripts/stratix-ledger.mjs 同一套纪律（那边是 L1 的 CLI，不从这里 import ——
 * 本文件是 D12 两个脚本（capability-report / doctor）的共享件，不动 L1 交付）：
 *   · 只读语义：读入磁盘快照，内存库不 export ⇒ 物理上写不回文件；
 *   · 文件不存在直接报错 —— 不凭空造空库（那是写侧的事）；
 *   · 快照 mtime 记在连接上：引擎运行中时内存库可能领先磁盘（写后 100ms 防抖落盘），
 *     结论以快照为界（读口要带这句，不自欺）。
 *
 * 只用 node 内置模块 + sql.js（repo 既有依赖）。
 */

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

import initSqlJs from 'sql.js';

const require = createRequire(import.meta.url);

/** 库文件名（与 StratixDatabase 的 DEFAULT_FILENAME 同一推导：`<dataDir>/stratix.db.sqlite`）。 */
export function dbPathOf(dataDir) {
  return path.join(dataDir, 'stratix.db.sqlite');
}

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
    /** 本次读入的磁盘快照 mtime（epoch ms）：判断「投影/报告比快照新」的基准。 */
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

  /** 单值读取（第一行第一列；无行 ⇒ null）。 */
  scalar(sql, ...params) {
    const rows = this.all(sql, ...params);
    if (rows.length === 0) return null;
    const first = rows[0];
    const keys = Object.keys(first);
    return keys.length > 0 ? first[keys[0]] : null;
  }

  close() {
    this.conn.close();
  }
}

/**
 * 打开权威库（只读语义）。dbPath 不存在抛 TypeError（调用方决定怎么向用户说）。
 * why 返回 Promise：sql.js 的 wasm 初始化是异步的，调用方 await 一次即可。
 */
export async function openReadonlyDb(dataDir) {
  const dbPath = dbPathOf(dataDir);
  if (!fs.existsSync(dbPath)) {
    throw new TypeError(`权威库不存在：${dbPath}（先启动引擎落一次库，或用 --data-dir 指对目录）`);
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

/** epoch ms → ISO（输出用；非法时刻兜底原值 —— 与引擎投影同一纪律）。 */
export function toIso(ms) {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? String(ms) : date.toISOString();
}
