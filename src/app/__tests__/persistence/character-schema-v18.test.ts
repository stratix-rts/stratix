/**
 * 集成测试：schema v18 迁移（mission_1796737326195_6，characters.model 列 = 角色级模型绑定落库）。
 * 驱动：真实 sql.js 适配器 + 临时文件库（与 character-schema-v9 同口径 —— 迁移逻辑的价值
 * 恰在「真 SQL 兼容性」，mock 连接等于把被测对象一起 mock 掉）。
 * 覆盖：
 *   1. v17 老库（characters 无 model 列、schema_version = 17）→ 迁移后：model 列存在、版本升到目标版本（v20）、
 *      其余列（名 / 类型 / 约束 / 默认值）与存量数据逐列不变，存量行 model 落 NULL（= 未绑定）；
 *   2. 全新库：createTables 建表即带 model 列（可空、无 DEFAULT ⇒ 不带 model 的行落 NULL），版本落 20；
 *   3. 迁移幂等：关库重开再走一遍 initialize 不报错、不改数据、不再写版本行；
 *   4. game-save-dao：ensure 兜底（裸 v17 形状表也能补列，幂等）；
 *   5. 恢复翻译：库里的绑定能还原成视图上的 model（重启恢复的最后一环），未绑定不编默认模型，往返保真。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';
import { StratixDatabase } from '@/stratix-database/StratixDatabase';

import { ensureGameSaveTables, loadCharacters, upsertCharacters } from '../../services/persistence/game-save-dao';
import { characterViewToRecord, recordToCharacterView } from '../../services/persistence/character-record';

/** v17 形状的 characters 表（无 model）—— 模拟 task_206 之后、本单之前的老库。 */
const V17_CHARACTERS_DDL = `
  CREATE TABLE IF NOT EXISTS characters (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT,
    persona TEXT NOT NULL DEFAULT '',
    level INTEGER NOT NULL DEFAULT 1,
    exp INTEGER NOT NULL DEFAULT 0,
    appearance TEXT,
    body_type TEXT,
    skin_id TEXT,
    external_session_id TEXT,
    context_enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    instance_id TEXT,
    role_id TEXT
  );
`;

interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-character-model-v18-'));
}

async function openAndInitialize(dir: string): Promise<StratixDatabase> {
  const db = new StratixDatabase({ dataDir: dir, filename: 'game' });
  await db.init();
  db.initialize();
  return db;
}

function versionOf(db: StratixDatabase): number {
  const row = db
    .getDatabase()
    .prepare('SELECT MAX(version) AS v FROM schema_version')
    .get() as { v?: number };
  return row.v ?? 0;
}

function tableInfo(conn: Database, table: string): ColumnInfo[] {
  return conn.prepare(`PRAGMA table_info(${table})`).all() as unknown as ColumnInfo[];
}

function modelColumn(conn: Database): ColumnInfo | undefined {
  return tableInfo(conn, 'characters').find((col) => col.name === 'model');
}

/** 直接塞一行存量角色（走原生 SQL，不带 model —— 老库根本没这一列）。 */
function insertLegacyRow(conn: Database): void {
  conn
    .prepare(
      `INSERT INTO characters
         (id, name, kind, persona, level, exp, appearance, body_type, skin_id, external_session_id,
          context_enabled, created_at, updated_at, instance_id, role_id)
       VALUES ('c_old', '老档案', 'codex', '旧设定', 3, 120, '{"bodyType":"male","parts":{}}', 'male',
               'skin_forge', 'sess-1', 1, 100, 101, 'wsp_sandbox', 'role_old')`
    )
    .run();
}

/** 手工造一个 v17 老库（无 model 列 + 版本号 17 + 一行带满字段的存量数据）。 */
async function buildV17Library(dir: string): Promise<void> {
  const raw = new Database(path.join(dir, 'game.sqlite'));
  await raw.initialize();
  raw.exec(V17_CHARACTERS_DDL);
  raw.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL)');
  raw.exec('INSERT INTO schema_version (version, applied_at) VALUES (17, 1)');
  insertLegacyRow(raw);
  raw.close();
}

describe('StratixDatabase schema v18（characters.model，mission_1796737326195_6）', () => {
  test('v17 老库（无 model 列）→ ALTER ADD 补列：其余列与数据不变、存量行 model = NULL、版本升到目标版本 20', async () => {
    const dir = tempDir();
    try {
      await buildV17Library(dir);

      // 迁移前（只读取证）：没有 model 列、版本 17、存量行各列的值。
      const before = new Database(path.join(dir, 'game.sqlite'));
      await before.initialize();
      const columnsBefore = tableInfo(before, 'characters');
      const rowBefore = before.prepare('SELECT * FROM characters').all() as Array<Record<string, unknown>>;
      before.close();
      expect(columnsBefore.map((col) => col.name)).not.toContain('model');
      expect(rowBefore).toHaveLength(1);

      const db = await openAndInitialize(dir);
      const conn = db.getDatabase();
      const columnsAfter = tableInfo(conn, 'characters');

      // ① model 列存在，追加在末尾；可空、无 DEFAULT（旧行 = NULL = 未绑定，不编默认模型）。
      expect(columnsAfter.map((col) => col.name)).toEqual([
        ...columnsBefore.map((col) => col.name),
        'model',
      ]);
      expect(modelColumn(conn)).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 });

      // ② 版本 = 当前目标（v18 之后又升到 v20：v19 = character_tasks 增 source / priority / task_meta 列，v20 = 增 goal 列）。
      expect(versionOf(db)).toBe(20);

      // ③ 其余列逐列不变（名 / 类型 / 约束 / 默认值 / 主键位 / 列序号）。
      for (const col of columnsBefore) {
        expect(tableInfo(conn, 'characters').find((candidate) => candidate.name === col.name)).toEqual(col);
      }

      // ④ 存量数据逐列不变，只多出一个 model = NULL。
      const rowAfter = conn.prepare('SELECT * FROM characters').all() as Array<Record<string, unknown>>;
      expect(rowAfter).toEqual(rowBefore.map((row) => ({ ...row, model: null })));
      const model = conn.prepare('SELECT model FROM characters WHERE id = ?').get('c_old') as {
        model: string | null;
      };
      expect(model.model).toBeNull();
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('全新库：建表即带 model 列（可空、无 DEFAULT ⇒ 不带 model 的行落 NULL），版本落 20', async () => {
    const dir = tempDir();
    try {
      const db = await openAndInitialize(dir);
      const conn = db.getDatabase();
      expect(versionOf(db)).toBe(20);
      expect(modelColumn(conn)).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null, pk: 0 });

      conn
        .prepare(
          `INSERT INTO characters (id, name, persona, created_at, updated_at)
           VALUES ('c_new', '新档案', '', 1, 1)`
        )
        .run();
      const unbound = conn.prepare('SELECT model FROM characters WHERE id = ?').get('c_new') as {
        model: string | null;
      };
      expect(unbound.model).toBeNull();

      // 带值与显式 NULL 都能落（TEXT 列，原样往返）。
      conn.prepare('UPDATE characters SET model = ? WHERE id = ?').run('newapi/qwen4-35b-a3b', 'c_new');
      expect(
        (conn.prepare('SELECT model FROM characters WHERE id = ?').get('c_new') as { model: string | null }).model
      ).toBe('newapi/qwen4-35b-a3b');
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('迁移幂等：关库重开再走一遍 initialize 不报错、列与数据不变、不再写版本行', async () => {
    const dir = tempDir();
    try {
      await buildV17Library(dir);
      const first = await openAndInitialize(dir);
      const afterFirst = tableInfo(first.getDatabase(), 'characters');
      const rowAfterFirst = first.getDatabase().prepare('SELECT * FROM characters').all();
      const versionRowsAfterFirst = first.getDatabase().prepare('SELECT version FROM schema_version').all();
      first.close();

      const second = await openAndInitialize(dir);
      expect(() => second.initialize()).not.toThrow();
      expect(versionOf(second)).toBe(20);
      expect(tableInfo(second.getDatabase(), 'characters')).toEqual(afterFirst);
      expect(second.getDatabase().prepare('SELECT * FROM characters').all()).toEqual(rowAfterFirst);
      expect(second.getDatabase().prepare('SELECT version FROM schema_version').all()).toEqual(
        versionRowsAfterFirst
      );
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('game-save-dao：ensure 兜底（裸 v17 形状表也能补 model 列，幂等）', async () => {
    const dir = tempDir();
    try {
      const db = new Database(path.join(dir, 'save.sqlite'));
      await db.initialize();
      db.exec(V17_CHARACTERS_DDL);
      insertLegacyRow(db);
      expect(modelColumn(db)).toBeUndefined();

      expect(() => ensureGameSaveTables(db)).not.toThrow();
      expect(modelColumn(db)).toMatchObject({ type: 'TEXT', notnull: 0, dflt_value: null });
      const afterFirst = tableInfo(db, 'characters');
      const rowsAfterFirst = db.prepare('SELECT * FROM characters').all();

      expect(() => ensureGameSaveTables(db)).not.toThrow(); // 幂等
      expect(tableInfo(db, 'characters')).toEqual(afterFirst);
      expect(db.prepare('SELECT * FROM characters').all()).toEqual(rowsAfterFirst);
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('恢复翻译：库里有绑定 ⇒ 视图带 model；未绑定 ⇒ 视图不带 model 键；视图 → 记录往返保真', async () => {
    const dir = tempDir();
    try {
      const db = new Database(path.join(dir, 'restore.sqlite'));
      await db.initialize();
      ensureGameSaveTables(db);
      const base = {
        name: '绑定角色',
        agentKind: 'codex',
        persona: 'p',
        level: 1,
        exp: 0,
        appearanceJson: null,
        bodyType: null,
        skinId: null,
        externalSessionId: null,
        contextEnabled: true,
        createdAt: 1,
      } as const;
      upsertCharacters(db, [
        { ...base, id: 'c_a_bound', model: 'newapi/qwen4-35b-a3b' },
        { ...base, id: 'c_b_unbound' },
      ]);

      // 库 → 记录 → 视图（world-restore 走的就是这一对映射）：绑定还在；未绑定不带 model 键。
      const views = loadCharacters(db).map((row) => recordToCharacterView(row));
      expect(views.map((view) => view?.id)).toEqual(['c_a_bound', 'c_b_unbound']);
      expect(views[0]?.model).toBe('newapi/qwen4-35b-a3b');
      expect(views[1]).not.toHaveProperty('model');

      // 视图 → 记录：带绑定就带 model；显式 null（用户解绑过）与字段缺省一样不带键 ⇒ 落库 NULL。
      expect(characterViewToRecord(views[0]!, 1).model).toBe('newapi/qwen4-35b-a3b');
      expect(characterViewToRecord(views[1]!, 1)).not.toHaveProperty('model');
      expect(characterViewToRecord({ ...views[0]!, model: null }, 1)).not.toHaveProperty('model');

      // 解绑后的视图再落库、再读：库行回到 NULL（旧模型不会「阴魂不散」）。
      upsertCharacters(db, [characterViewToRecord({ ...views[0]!, model: null }, 1)]);
      expect(loadCharacters(db).find((row) => row.id === 'c_a_bound')).not.toHaveProperty('model');
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
