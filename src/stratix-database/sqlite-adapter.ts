/**
 * SQLite Adapter — sql.js (WebAssembly) backend with better-sqlite3 compatible API.
 *
 * Drop-in replacement for `better-sqlite3` that runs everywhere (Node, Electron)
 * without native module compilation.
 *
 * Supported API surface:
 *   new Database(dbPath)       — open/create from file
 *   db.pragma(str)             — execute PRAGMA
 *   db.exec(str)               — execute multiple statements
 *   db.prepare(str) → Statement
 *   stmt.run(...params)
 *   stmt.get(...params)
 *   stmt.all(...params)
 *   db.transaction(fn) → fn    — returns a wrapper that runs fn inside BEGIN/COMMIT
 *   db.close()
 */

import * as path from 'path';

import { ensureDir, pathExists, readFile, renameSync, writeFileSync } from 'fs-extra';
import initSqlJs from 'sql.js';
import type { Database as SqlJsDatabase } from 'sql.js';

let sqlJsReady: Promise<void> | null = null;
let SqlJsConstructor: any = null;

async function ensureSqlJs(): Promise<void> {
  if (sqlJsReady) return sqlJsReady;
  sqlJsReady = (async () => {
    const SQL = await initSqlJs({
      locateFile: (file: string) => {
        // For Node.js, resolve from the installed package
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
    SqlJsConstructor = SQL.Database as any;
  })();
  return sqlJsReady;
}

// ─── Statement ────────────────────────────────────────────────────────

export class Statement {
  private sql: string;
  private sqlJsDb: SqlJsDatabase;
  private ownerDb: Database;

  constructor(sqlJsDb: SqlJsDatabase, sql: string, ownerDb: Database) {
    this.sqlJsDb = sqlJsDb;
    this.sql = sql;
    this.ownerDb = ownerDb;
  }

  /**
   * Run a statement that doesn't return rows (INSERT, UPDATE, DELETE, etc.)
   */
  run(...params: unknown[]): RunResult {
    try {
      const safeParams = params.map(p => p === undefined ? null : p);
      this.sqlJsDb.run(this.sql, safeParams as any[]);
      this.ownerDb.scheduleSave();
      // sql.js doesn't give us lastInsertRowid directly in run(),
      // but we can query it
      const row = this.sqlJsDb.exec('SELECT last_insert_rowid() as id, changes() as changes');
      let lastInsertRowid = 0;
      let changes = 0;
      if (row.length > 0 && row[0].values.length > 0) {
        lastInsertRowid = row[0].values[0][0] as number;
        changes = row[0].values[0][1] as number;
      }
      return { lastInsertRowid, changes };
    } catch (err) {
      throw wrapError(err, this.sql);
    }
  }

  /**
   * Get a single row as an object, or undefined if no rows.
   */
  get<T = Record<string, unknown>>(...params: unknown[]): T | undefined {
    try {
      const safeParams = params.map(p => p === undefined ? null : p);
      const stmt = this.sqlJsDb.prepare(this.sql);
      if (safeParams.length > 0) {
        stmt.bind(safeParams as any[]);
      }
      let result: T | undefined;
      if (stmt.step()) {
        result = stmt.getAsObject() as T;
      }
      stmt.free();
      return result;
    } catch (err) {
      throw wrapError(err, this.sql);
    }
  }

  /**
   * Get all rows as objects.
   */
  all<T = Record<string, unknown>>(...params: unknown[]): T[] {
    try {
      const safeParams = params.map(p => p === undefined ? null : p);
      const stmt = this.sqlJsDb.prepare(this.sql);
      if (safeParams.length > 0) {
        stmt.bind(safeParams as any[]);
      }
      const results: T[] = [];
      while (stmt.step()) {
        results.push(stmt.getAsObject() as T);
      }
      stmt.free();
      return results;
    } catch (err) {
      throw wrapError(err, this.sql);
    }
  }
}

// ─── RunResult ────────────────────────────────────────────────────────

export interface RunResult {
  lastInsertRowid: number | bigint;
  changes: number;
}

// ─── Database ─────────────────────────────────────────────────────────

export class Database {
  private db!: SqlJsDatabase;
  private dbPath: string;
  private initialized = false;
  private stmtCache = new Map<string, Statement>();

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  /**
   * Initialize the database (loads WASM, opens/creates the file).
   * Must be called before any other method.
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;
    await ensureSqlJs();

    const dir = path.dirname(this.dbPath);
    await ensureDir(dir);

    let buffer: Buffer | undefined;
    if (await pathExists(this.dbPath)) {
      buffer = await readFile(this.dbPath);
    }

    this.db = new SqlJsConstructor!(buffer);
    this.initialized = true;
  }

  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  /**
   * 自动保存开关（@since v3.3，task_201 / M2-04）。
   *
   * why 需要它：sql.js 是**内存库**，落盘 = export 整个库。
   * 迁移类**长事务**（N4b 的整批 id 重写）在 COMMIT 之前，内存里已经是「改了一半」的状态
   * ⇒ 若此刻防抖保存定时器触发，就会把**中间态**写进磁盘文件
   * ⇒ 崩在事务中间 = 磁盘上一个半改的库（正是 N4b 要消灭的事故）。
   * ⇒ 迁移期间 `setAutoSaveEnabled(false)`，提交后由调用方显式 `save()` / `saveAtomically()`。
   */
  private autoSaveEnabled = true;

  /**
   * Save the database to disk.
   * sql.js operates in-memory; call this to persist.
   *
   * SAC FIX6 · L1-M3：落盘**收敛为原子手势**（export → 临时文件 → rename，与 {@link saveAtomically}
   *   同一实现）。修前这里是 writeFileSync 直写目标文件 —— 先截断再写，写一半的窗口里
   *   并发读口（救场 CLI / 运维复制库文件）读到 0 字节或截断库，把「读不到」误当「权威真相」。
   *   rename 在 POSIX 上是原子的：读口看到的要么是旧整库、要么是新整库，不存在半截。
   *   （防抖保存 / 关机保存走的都是这里 —— 一个手势修掉所有自动落盘的撕裂窗口。）
   */
  save(): void {
    this.saveAtomically();
  }

  /**
   * 原子落盘（@since v3.3，task_201 / M2-04）：export → 临时文件 → rename。
   *
   * why 与 `save()` 并存：`save()` 是 writeFileSync 直写目标文件 ⇒ 进程崩在写一半时
   *   磁盘上会留下**截断的库文件**（整库报废）。迁移交付物必须在「崩了也不烂」的前提下落盘
   *   ⇒ 先写同目录临时文件再 rename（POSIX rename 是原子的）。
   */
  saveAtomically(): void {
    if (!this.initialized) return;
    const data = this.db.export();
    const buffer = Buffer.from(data);
    const tmpPath = `${this.dbPath}.tmp-${process.pid}`;
    writeFileSync(tmpPath, buffer);
    renameSync(tmpPath, this.dbPath);
    this.dirty = false;
  }

  /**
   * 开关自动保存（@since v3.3，task_201 / M2-04）：关掉后写入只标脏，不落盘。
   *
   * 重新打开时会补一次防抖保存（脏数据不会因为忘记落盘而丢）。
   */
  setAutoSaveEnabled(enabled: boolean): void {
    this.autoSaveEnabled = enabled;
    if (enabled && this.dirty && !this.saveTimer) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null;
        if (this.dirty) {
          this.save();
        }
      }, 100);
    }
  }

  /**
   * Mark as dirty and schedule a debounced save (100ms).
   * Multiple rapid writes batch into one disk flush.
   */
  scheduleSave(): void {
    this.dirty = true;
    if (!this.autoSaveEnabled) return;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.dirty) {
        this.save();
      }
    }, 100);
  }

  pragma(pragmaStr: string): Record<string, unknown>[] {
    this.assertReady();
    // sql.js doesn't have a dedicated pragma method; just run it
    try {
      const results = this.db.exec(`PRAGMA ${pragmaStr}`);
      if (results.length === 0) return [];
      // Convert sql.js result format to array of objects
      const cols = results[0].columns;
      return results[0].values.map(row => {
        const obj: Record<string, unknown> = {};
        cols.forEach((col, i) => {
          obj[col] = row[i];
        });
        return obj;
      });
    } catch (err) {
      throw wrapError(err, `PRAGMA ${pragmaStr}`);
    }
  }

  exec(sql: string): void {
    this.assertReady();
    try {
      this.db.exec(sql);
      this.scheduleSave();
    } catch (err) {
      throw wrapError(err, sql.substring(0, 100));
    }
  }

  prepare(sql: string): Statement {
    this.assertReady();
    // Don't cache prepared statements in sql.js — they're single-use
    // Our Statement wrapper creates a new sql.js prepared stmt each call
    return new Statement(this.db, sql, this);
  }

  /**
   * Transaction support.
   * Wraps the function to run inside BEGIN/COMMIT with ROLLBACK on error.
   */
  transaction<T extends (...args: any[]) => any>(fn: T): T {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    return function (this: any, ...args: any[]) {
      self.assertReady();
      self.db.run('BEGIN');
      try {
        const result = fn.apply(this, args);
        self.db.run('COMMIT');
        self.save();
        return result;
      } catch (err) {
        self.db.run('ROLLBACK');
        throw err;
      }
    } as T;
  }

  /**
   * Close the database.
   *
   * @param skipSave 跳过关库前的落盘（@since v3.3，task_201 / M2-04）——
   *   迁移场景：事务**已回滚**时内存状态 == 磁盘原状，落盘只会无谓地改写文件
   *   （「磁盘文件未被改写」是回滚路径的验收口径之一）。
   */
  close(skipSave = false): void {
    if (!this.initialized) return;
    if (!skipSave) {
      this.save();
    }
    this.db.close();
    this.initialized = false;
  }

  private assertReady(): void {
    if (!this.initialized) {
      throw new Error('Database not initialized. Call initialize() first.');
    }
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────

function wrapError(err: unknown, sql: string): Error {
  if (err instanceof Error) {
    err.message = `${err.message} (SQL: ${sql.substring(0, 200)})`;
    return err;
  }
  return new Error(String(err) + ` (SQL: ${sql.substring(0, 200)})`);
}
