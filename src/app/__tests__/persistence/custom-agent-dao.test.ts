/**
 * 集成测试：自定义 agent 注册表持久化（task_056，@since v3.32）。
 * 驱动：真实 sql.js 适配器 + 临时文件库（与 agent-health-schema-v10 同口径 —— 迁移逻辑的价值
 * 恰在"真 SQL 兼容性"，mock 连接等于把被测对象一起 mock 掉）。
 * 覆盖规格①（表结构 / schema v11）与规格⑥（注册 CRUD 迁移）：
 *   1. schema v11：全新库直接建 custom_agents（版本落 11）；
 *   2. v10 老库 → 迁移补建表（版本升 11；v10 已有的健康事件表不丢）；
 *   3. DAO：ensure 幂等兜底（裸库直接用 DAO 也能就位）+ insert / load / find / delete 往返；
 *   4. CHECK 约束：output_parser 词表外的脏值拒绝（词表钉死在表结构上）；
 *   5. 重开库注册还在（注册是长期真相，不是会话内存）。
 *
 * ============ P1-4 增量（@since task_1797539918077_27）============
 *   6. 三个能力列（stdin_payload / response_schema / watchdog_timeout_ms）在**新库**与
 *      **既有老表**两条路上都就位；老表走**纯加列**（不删表重建 ⇒ 旧注册行不丢）；
 *   7. 旧行（三列皆 NULL）读回来 ⇒ **字段缺席**（不是 false / 不是空对象）；
 *   8. 三字段 insert → load / find 往返逐字一致（含 schema 的 JSON 序列化往返）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';
import { StratixDatabase } from '@/stratix-database/StratixDatabase';

import {
  CUSTOM_AGENTS_TABLE,
  deleteCustomAgent,
  ensureCustomAgentsTable,
  findCustomAgent,
  insertCustomAgent,
  loadCustomAgents,
  type CustomAgentDbLike,
  type PersistedCustomAgentRecord,
} from '../../services/persistence/custom-agent-dao';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-custom-agents-'));
}

/** 开库即迁移到位（与 agent-health-schema-v10 的 openAndInitialize 同口径）。 */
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

function makeRecord(overrides: Partial<PersistedCustomAgentRecord> = {}): PersistedCustomAgentRecord {
  return {
    id: 'myagent',
    name: 'MyAgent',
    probeCmd: 'myagent --version',
    runCmdTemplate: 'myagent ask {prompt}',
    outputParser: 'plain',
    createdAt: 1761400000000,
    ...overrides,
  };
}

describe('StratixDatabase schema v11（custom_agents，task_056）', () => {
  test('全新库：直接建表，版本落 11，DAO 可直接写入', async () => {
    const dir = tempDir();
    try {
      const db = await openAndInitialize(dir);
      expect(versionOf(db)).toBe(22);
      const tables = (
        db.getDatabase().prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      expect(tables).toContain(CUSTOM_AGENTS_TABLE);

      insertCustomAgent(db.getDatabase() as unknown as CustomAgentDbLike, makeRecord());
      expect(loadCustomAgents(db.getDatabase() as unknown as CustomAgentDbLike).map((row) => row.id)).toEqual(['myagent']);
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('v10 老库 → 迁移补建 custom_agents，版本升 11，v10 已有的健康事件表不丢', async () => {
    const dir = tempDir();
    try {
      // 手工造 v10 老库：先完整迁移到 11，再删新表 + 钉回 10（其余 v10 产物保持不动）。
      const file = path.join(dir, 'game.sqlite');
      const raw = new Database(file);
      await raw.initialize();
      raw.exec(
        'CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL)'
      );
      raw.exec('INSERT INTO schema_version (version, applied_at) VALUES (10, 1)');
      raw.exec(
        'CREATE TABLE IF NOT EXISTS agent_health_events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, event TEXT NOT NULL, created_at INTEGER NOT NULL)'
      );
      raw.close();

      const db = await openAndInitialize(dir);
      expect(versionOf(db)).toBe(22);
      const names = (
        db.getDatabase().prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
      expect(names).toContain(CUSTOM_AGENTS_TABLE);
      expect(names).toContain('agent_health_events'); // v10 的表还在 —— 迁移只补不拆
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('custom-agent-dao：就位兜底 + CRUD + 约束', () => {
  test('裸库直接用 DAO：ensure 幂等就位（自愈兑底，不依赖迁移链）', async () => {
    const dir = tempDir();
    try {
      const raw = new Database(path.join(dir, 'bare.sqlite'));
      await raw.initialize();
      const db = raw as unknown as CustomAgentDbLike;
      expect(() => ensureCustomAgentsTable(db)).not.toThrow();
      expect(() => ensureCustomAgentsTable(db)).not.toThrow(); // 幂等：重复 ensure 不炸
      insertCustomAgent(db, makeRecord());
      expect(loadCustomAgents(db).map((row) => row.id)).toEqual(['myagent']);
      raw.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('insert / load / find / delete 往返：字段逐一保真', async () => {
    const dir = tempDir();
    try {
      const raw = new Database(path.join(dir, 'crud.sqlite'));
      await raw.initialize();
      const db = raw as unknown as CustomAgentDbLike;
      ensureCustomAgentsTable(db);
      insertCustomAgent(db, makeRecord());
      insertCustomAgent(db, makeRecord({ id: 'jtool', name: 'JTool', outputParser: 'json', createdAt: 1761400000001 }));

      const rows = loadCustomAgents(db);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual(makeRecord());
      expect(rows[1]).toEqual(makeRecord({ id: 'jtool', name: 'JTool', outputParser: 'json', createdAt: 1761400000001 }));

      expect(findCustomAgent(db, 'jtool')?.runCmdTemplate).toBe('myagent ask {prompt}');
      expect(findCustomAgent(db, 'nobody')).toBeNull();

      deleteCustomAgent(db, 'myagent');
      expect(loadCustomAgents(db).map((row) => row.id)).toEqual(['jtool']);
      deleteCustomAgent(db, 'myagent'); // 幂等删除：再删不炸（与 UI 的重复点击和解）
      raw.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CHECK 约束：output_parser 词表外的脏值拒绝（词表钉死在表结构上）', async () => {
    const dir = tempDir();
    try {
      const raw = new Database(path.join(dir, 'check.sqlite'));
      await raw.initialize();
      const db = raw as unknown as CustomAgentDbLike;
      ensureCustomAgentsTable(db);
      expect(() => insertCustomAgent(db, makeRecord({ outputParser: 'xml' as never }))).toThrow();
      expect(loadCustomAgents(db)).toHaveLength(0); // 脏值没进表
      raw.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('重开库注册还在（长期真相，不是会话内存）', async () => {
    const dir = tempDir();
    try {
      const first = await openAndInitialize(dir);
      insertCustomAgent(first.getDatabase() as unknown as CustomAgentDbLike, makeRecord());
      first.close();

      const second = await openAndInitialize(dir);
      expect(loadCustomAgents(second.getDatabase() as unknown as CustomAgentDbLike).map((row) => row.id)).toEqual(['myagent']);
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('表名常量冻结：custom_agents（与 StratixDatabase 的 DDL 同名铁律）', () => {
    expect(CUSTOM_AGENTS_TABLE).toBe('custom_agents');
  });
});

// ============================================================================
// P1-4（@since task_1797539918077_27）：三个能力列的持久化与加列迁移
// ============================================================================

/** 旧版表结构（task_056 时代：只有五列）—— 用来模拟既有库。 */
const LEGACY_CUSTOM_AGENTS_DDL = `
  CREATE TABLE IF NOT EXISTS custom_agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    probe_cmd TEXT NOT NULL,
    run_cmd_template TEXT NOT NULL,
    output_parser TEXT NOT NULL CHECK (output_parser IN ('plain', 'json')),
    created_at INTEGER NOT NULL
  )
`;

/** 读一列名（PRAGMA 不支持参数绑定 —— 表名是常量）。 */
function columnNamesOf(db: CustomAgentDbLike): string[] {
  return (
    db.prepare(`PRAGMA table_info(${CUSTOM_AGENTS_TABLE})`).all() as Array<{ name?: unknown }>
  ).map((row) => String(row.name ?? ''));
}

describe('P1-4 custom-agent-dao：三能力列（新库 + 既有老表）', () => {
  test('新库：三列就位（可空、无 DEFAULT —— 未声明就是 NULL）', async () => {
    const dir = tempDir();
    try {
      const raw = new Database(path.join(dir, 'new.sqlite'));
      await raw.initialize();
      const db = raw as unknown as CustomAgentDbLike;
      ensureCustomAgentsTable(db);
      const columns = columnNamesOf(db);
      expect(columns).toContain('stdin_payload');
      expect(columns).toContain('response_schema');
      expect(columns).toContain('watchdog_timeout_ms');
      raw.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('既有老表（只有五列）：ensure 走**纯加列**升级，旧行不丢、三字段读回缺席', async () => {
    const dir = tempDir();
    try {
      const raw = new Database(path.join(dir, 'legacy.sqlite'));
      await raw.initialize();
      const db = raw as unknown as CustomAgentDbLike;
      // 造一张 task_056 时代的老表 + 一行旧注册。
      db.exec(LEGACY_CUSTOM_AGENTS_DDL);
      db.prepare(
        `INSERT INTO ${CUSTOM_AGENTS_TABLE} (id, name, probe_cmd, run_cmd_template, output_parser, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run('legacy', 'Legacy', 'legacy --version', 'legacy ask {prompt}', 'plain', 1761400000000);

      ensureCustomAgentsTable(db); // 幂等：重复调也不炸
      ensureCustomAgentsTable(db);

      const columns = columnNamesOf(db);
      expect(columns).toContain('stdin_payload');
      expect(columns).toContain('response_schema');
      expect(columns).toContain('watchdog_timeout_ms');

      const rows = loadCustomAgents(db);
      expect(rows).toHaveLength(1);
      // 旧行：三字段**缺席**（不是 false / 不是 null —— 缺席才是「未声明」）。
      expect('stdinPayload' in rows[0]).toBe(false);
      expect('responseSchema' in rows[0]).toBe(false);
      expect('watchdogTimeoutMs' in rows[0]).toBe(false);
      // 旧行其它字段原样保留（加列不许改写旧数据）。
      expect(rows[0].id).toBe('legacy');
      expect(rows[0].runCmdTemplate).toBe('legacy ask {prompt}');
      raw.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('三字段 insert → load / find 往返逐字一致（含 schema 的 JSON 往返）', async () => {
    const dir = tempDir();
    try {
      const raw = new Database(path.join(dir, 'roundtrip.sqlite'));
      await raw.initialize();
      const db = raw as unknown as CustomAgentDbLike;
      ensureCustomAgentsTable(db);

      const schema = {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
      };
      const full = makeRecord({
        stdinPayload: true,
        responseSchema: schema,
        watchdogTimeoutMs: 12345,
      });
      insertCustomAgent(db, full);

      const loaded = loadCustomAgents(db);
      expect(loaded).toHaveLength(1);
      expect(loaded[0]).toEqual(full);
      expect(findCustomAgent(db, full.id)).toEqual(full);
      // schema 往返后形状不变（key 顺序无关，内容一致）。
      expect(findCustomAgent(db, full.id)?.responseSchema).toEqual(schema);
      raw.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('未声明三字段的注册行：读回仍是「字段缺席」（不被写成 false / null）', async () => {
    const dir = tempDir();
    try {
      const raw = new Database(path.join(dir, 'absent.sqlite'));
      await raw.initialize();
      const db = raw as unknown as CustomAgentDbLike;
      ensureCustomAgentsTable(db);
      insertCustomAgent(db, makeRecord());
      const row = findCustomAgent(db, 'myagent');
      expect(row).toEqual(makeRecord());
      expect('stdinPayload' in (row as object)).toBe(false);
      expect('responseSchema' in (row as object)).toBe(false);
      expect('watchdogTimeoutMs' in (row as object)).toBe(false);
      raw.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('脏 schema 读回被归一成「未声明」（fail closed：脏数据不进执行链路）', async () => {
    const dir = tempDir();
    try {
      const raw = new Database(path.join(dir, 'dirty.sqlite'));
      await raw.initialize();
      const db = raw as unknown as CustomAgentDbLike;
      ensureCustomAgentsTable(db);
      db.prepare(
        `INSERT INTO ${CUSTOM_AGENTS_TABLE} (id, name, probe_cmd, run_cmd_template, output_parser, created_at, response_schema)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run('dirty', 'Dirty', 'd --version', 'd ask {prompt}', 'plain', 1761400000000, '{不是 JSON');
      const row = findCustomAgent(db, 'dirty');
      expect(row).not.toBeNull();
      expect('responseSchema' in (row as object)).toBe(false);
      raw.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('P1-4 StratixDatabase：既有 custom_agents 表走加列迁移（不删表重建）', () => {
  test('老表 + 旧行 → initialize() 后三列就位、旧行不丢、schema_version 不增', async () => {
    const dir = tempDir();
    try {
      const file = path.join(dir, 'game.sqlite');
      const raw = new Database(file);
      await raw.initialize();
      raw.exec(LEGACY_CUSTOM_AGENTS_DDL);
      raw.exec(
        'INSERT INTO custom_agents (id, name, probe_cmd, run_cmd_template, output_parser, created_at) ' +
          "VALUES ('legacy', 'Legacy', 'legacy --version', 'legacy ask {prompt}', 'plain', 1761400000000)"
      );
      raw.close();

      const db = await openAndInitialize(dir);
      // 版本号不增（纯加列不占版本号 —— 与 migrateTaskExecutionColumns 同一先例）。
      expect(versionOf(db)).toBe(22);
      const columns = columnNamesOf(db.getDatabase() as unknown as CustomAgentDbLike);
      expect(columns).toContain('stdin_payload');
      expect(columns).toContain('response_schema');
      expect(columns).toContain('watchdog_timeout_ms');
      // 旧行不丢（**不删表重建**的证据）。
      const rows = loadCustomAgents(db.getDatabase() as unknown as CustomAgentDbLike);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe('legacy');
      expect('stdinPayload' in (rows[0] as object)).toBe(false);
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
