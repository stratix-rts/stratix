/**
 * 集成测试：character_tasks 的 link 列（SAC E16，schema v21 增量列）。
 * 驱动：真实 sql.js 适配器 + 临时文件库（与 schema 系测试同一口径 —— 迁移逻辑的价值
 * 恰在「真 SQL 兼容性」，mock 连接等于把被测对象一起 mock 掉）。
 * 覆盖：
 *   1. 全新库：StratixDatabase 建表即带 link 列（v21 增量）；
 *   2. 两条补列兜底都真的兜：StratixDatabase 的 migrateTaskExecutionColumns（最新版本老库也补）
 *      与 DAO 的 ensureCharacterTasksTable（CLI / 独立开库路径）；
 *   3. DAO 往返：upsertTask 带 link 落 JSON 列 → loadTaskById 读回同形状（可选键 sessionId / closedAt
 *      在场与缺席两种形状都验）；
 *   4. COALESCE 保护：不带 link 的快照 upsert **不抹掉**已挂的链（adapter 只在链变化时写，
 *      其它写方的旧快照不许清账）；
 *   5. 坏形状不外泄：列里的坏 JSON / 缺字段 / 表外 state / 负 rounds / 非数 scoreHistory
 *      ⇒ 读口不带 link 键（parseLink 整体粗筛，读口不抛）。
 */

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { TaskLinkRecord } from '@stratix-rts/task-engine';

import type { SqliteDatabaseLike } from '../../services/persistence/game-save-dao';
import type { PersistedTaskRecord } from '../../services/persistence/task-record-dao';
import { ensureCharacterTasksTable, loadTaskById, upsertTask } from '../../services/persistence/task-record-dao';
import { StratixDatabase } from '../../../stratix-database/StratixDatabase';
import { Database } from '../../../stratix-database/sqlite-adapter';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-link-column-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const FILENAME = 'game';

/** 链记录夹具：默认 open + 凭证在场；closed 形态用 closedAt 补。 */
function linkOf(patch: Partial<TaskLinkRecord> = {}): TaskLinkRecord {
  return {
    linkId: 'lnk_col_a',
    taskId: 'task_placeholder',
    approachFingerprint: '1a2b3c4d',
    sessionId: 'sess-col-1',
    scoreHistory: [40, 61],
    rounds: 2,
    state: 'open',
    createdAt: 1000,
    ...patch,
  };
}

function seedRecord(taskId: string): PersistedTaskRecord {
  return {
    id: taskId,
    characterId: 'pool:unclaimed',
    prompt: '把门禁跑绿',
    status: 'running',
    output: '',
    createdAt: 1000,
    startedAt: 2000,
    endedAt: null,
  };
}

function columnNames(raw: SqliteDatabaseLike, table: string): string[] {
  const rows = raw.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, unknown>>;
  return rows.map((row) => String(row.name));
}

/** 开一个 StratixDatabase（建表 + 迁移链全跑）。 */
async function openStratix(dir: string): Promise<StratixDatabase> {
  const db = new StratixDatabase({ dataDir: dir, filename: FILENAME });
  await db.init();
  db.initialize();
  return db;
}

describe('character_tasks.link 列（SAC E16，schema v21）', () => {
  it('全新库：建表即带 link 列，版本落 21', async () => {
    const db = await openStratix(dataDir);
    try {
      expect(columnNames(db.getDatabase(), 'character_tasks')).toContain('link');
      const row = db
        .getDatabase()
        .prepare('SELECT MAX(version) AS v FROM schema_version')
        .get() as { v?: number };
      expect(row.v).toBe(22);
    } finally {
      db.close();
    }
  });

  it('补列兜底（StratixDatabase 链）：link 列被去掉后重开即补回，存量行不丢', async () => {
    // 第一遍：建表 + 落一条带链的任务。
    const first = await openStratix(dataDir);
    const raw = first.getDatabase();
    ensureCharacterTasksTable(raw);
    upsertTask(raw, { ...seedRecord('task_m'), link: linkOf({ taskId: 'task_m' }) });
    first.close();

    // 模拟 v20 老库：把 link 列删掉（SQLite 3.35+ 的 DROP COLUMN；sql.js 内置的版本支持）。
    const stripped = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await stripped.initialize();
    stripped.exec('ALTER TABLE character_tasks DROP COLUMN link');
    stripped.close(true);

    // 第二遍：走 StratixDatabase 的迁移链 —— migrateTaskExecutionColumns 无条件兜底补列。
    const second = await openStratix(dataDir);
    try {
      expect(columnNames(second.getDatabase(), 'character_tasks')).toContain('link');
      const reloaded = loadTaskById(second.getDatabase(), 'task_m');
      expect(reloaded?.id).toBe('task_m');
      expect(reloaded?.link).toEqual(linkOf({ taskId: 'task_m' }));
    } finally {
      second.close();
    }
  });

  it('补列兜底（DAO 路径）：ensureCharacterTasksTable 幂等补列（CLI 不起 StratixDatabase 的迁移链）', async () => {
    const rawDb = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await rawDb.initialize();
    try {
      ensureCharacterTasksTable(rawDb);
      expect(columnNames(rawDb, 'character_tasks')).toContain('link');
      rawDb.exec('ALTER TABLE character_tasks DROP COLUMN link');
      expect(columnNames(rawDb, 'character_tasks')).not.toContain('link');
      // 再跑一遍 ensure：补列回来（幂等兜底是 CLI 依赖的语义）。
      ensureCharacterTasksTable(rawDb);
      expect(columnNames(rawDb, 'character_tasks')).toContain('link');
    } finally {
      rawDb.close(true);
    }
  });

  it('DAO 往返：link 全字段落 JSON 列读回同形状；可选键缺席（无凭证 open 链）也保形', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      // 全形态：closed 链带凭证 + closedAt。
      const closed = linkOf({ state: 'stalled', closedAt: 5000, scoreHistory: [40, 61, 60] });
      upsertTask(raw, { ...seedRecord('task_r'), link: closed });
      expect(loadTaskById(raw, 'task_r')?.link).toEqual(closed);
      const stored = raw
        .prepare('SELECT link FROM character_tasks WHERE id = ?')
        .get('task_r') as { link?: string };
      // 列里就是一份 JSON（人可检查；与本仓其它 meta 列同一口径）。
      expect(JSON.parse(String(stored.link))).toEqual(closed);
      // 缺席形态：结算位开链前的防御形状 —— 没有 sessionId / closedAt 也能往返。
      const bare = linkOf({ sessionId: undefined, state: 'open' });
      upsertTask(raw, { ...seedRecord('task_r2'), link: bare });
      const reloaded = loadTaskById(raw, 'task_r2')?.link;
      expect(reloaded).toEqual(bare);
      expect(reloaded).not.toHaveProperty('sessionId');
    } finally {
      db.close();
    }
  });

  it('COALESCE 保护：不带 link 的快照 upsert 不抹掉已挂的链', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, { ...seedRecord('task_s'), link: linkOf({ taskId: 'task_s' }) });
      // 其它写方的旧快照（没有 link 键）回写 —— 不许把 adapter 落的链抹掉。
      upsertTask(raw, seedRecord('task_s'));
      expect(loadTaskById(raw, 'task_s')?.link).toEqual(linkOf({ taskId: 'task_s' }));
    } finally {
      db.close();
    }
  });

  it('坏形状不外泄：坏 JSON / 缺字段 / 表外 state / 负 rounds / 非数 scoreHistory ⇒ 读口不带 link 键', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      ensureCharacterTasksTable(raw);
      const victims = ['task_t1', 'task_t2', 'task_t3', 'task_t4', 'task_t5', 'task_t6'];
      for (const id of victims) upsertTask(raw, seedRecord(id));
      const setLink = (id: string, value: string): void => {
        raw.prepare('UPDATE character_tasks SET link = ? WHERE id = ?').run(value, id);
      };
      setLink('task_t1', '这不是 json');
      setLink('task_t2', JSON.stringify({ linkId: 'lnk_x' })); // 缺一串必填字段
      // 坏值是故意写歪的，别过 linkOf 的类型门 —— 展开成裸对象再改（落库层拦的是运行时形状）。
      setLink('task_t3', JSON.stringify({ ...linkOf(), state: 'climbing' })); // 表外 state（goal 相位词混入）
      setLink('task_t4', JSON.stringify({ ...linkOf(), rounds: -1 })); // 负轮数
      setLink('task_t5', JSON.stringify({ ...linkOf(), scoreHistory: [40, '六十一'] })); // 非数分数
      setLink('task_t6', JSON.stringify({ ...linkOf(), createdAt: '一千' })); // 非数 createdAt
      for (const id of victims) {
        expect(loadTaskById(raw, id)?.link).toBeUndefined();
      }
    } finally {
      db.close();
    }
  });
});
