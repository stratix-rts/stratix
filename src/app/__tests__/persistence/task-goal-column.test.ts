/**
 * 集成测试：character_tasks 的 goal 列（SAC E15，schema v20 增量列）。
 * 驱动：真实 sql.js 适配器 + 临时文件库（与 schema 系测试同一口径 —— 迁移逻辑的价值
 * 恰在「真 SQL 兼容性」，mock 连接等于把被测对象一起 mock 掉）。
 * 覆盖：
 *   1. 全新库：StratixDatabase 建表即带 goal 列（v20 增量）；
 *   2. 两条补列兜底都真的兜：StratixDatabase 的 migrateTaskExecutionColumns（最新版本老库也补）
 *      与 DAO 的 ensureCharacterTasksTable（CLI / 独立开库路径）；
 *   3. DAO 往返：upsertTask 带 goal 落 JSON 列 → loadTaskById 读回同形状；
 *   4. COALESCE 保护：不带 goal 的快照 upsert **不抹掉**已挂的 goal（网关旧快照不覆盖 CLI 的挂载）；
 *   5. 坏形状不外泄：列里的坏 JSON / 缺字段 ⇒ 读口不带 goal 键（parseGoal 整体粗筛）。
 */

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { TaskGoal } from '@stratix-rts/task-engine';

import type { SqliteDatabaseLike } from '../../services/persistence/game-save-dao';
import type { PersistedTaskRecord } from '../../services/persistence/task-record-dao';
import { ensureCharacterTasksTable, loadTaskById, upsertTask } from '../../services/persistence/task-record-dao';
import { StratixDatabase } from '../../../stratix-database/StratixDatabase';
import { Database } from '../../../stratix-database/sqlite-adapter';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-goal-column-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const FILENAME = 'game';

function goalOf(patch: Partial<TaskGoal> = {}): TaskGoal {
  return {
    text: '让门禁全绿',
    version: 2,
    phase: 'climbing',
    maxRounds: 5,
    round: 1,
    bestScore: 57,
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

describe('character_tasks.goal 列（SAC E15，schema v20）', () => {
  it('全新库：建表即带 goal 列，版本落 20', async () => {
    const db = await openStratix(dataDir);
    try {
      expect(columnNames(db.getDatabase(), 'character_tasks')).toContain('goal');
      const row = db
        .getDatabase()
        .prepare('SELECT MAX(version) AS v FROM schema_version')
        .get() as { v?: number };
      expect(row.v).toBe(22);
    } finally {
      db.close();
    }
  });

  it('补列兜底（StratixDatabase 链）：goal 列被去掉后重开即补回，存量行不丢', async () => {
    // 第一遍：建表 + 落一条带 goal 的任务。
    const first = await openStratix(dataDir);
    const raw = first.getDatabase();
    ensureCharacterTasksTable(raw);
    upsertTask(raw, { ...seedRecord('task_m'), goal: goalOf() });
    first.close();

    // 模拟 v19 老库：把 goal 列删掉（SQLite 3.35+ 的 DROP COLUMN；sql.js 内置的版本支持）。
    const stripped = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await stripped.initialize();
    stripped.exec('ALTER TABLE character_tasks DROP COLUMN goal');
    stripped.close(true);

    // 第二遍：走 StratixDatabase 的迁移链 —— migrateTaskExecutionColumns 无条件兜底补列。
    const second = await openStratix(dataDir);
    try {
      expect(columnNames(second.getDatabase(), 'character_tasks')).toContain('goal');
      const reloaded = loadTaskById(second.getDatabase(), 'task_m');
      expect(reloaded?.id).toBe('task_m');
      expect(reloaded?.goal).toEqual(goalOf());
    } finally {
      second.close();
    }
  });

  it('补列兜底（DAO 路径）：ensureCharacterTasksTable 幂等补列（CLI 不起 StratixDatabase 的迁移链）', async () => {
    const rawDb = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await rawDb.initialize();
    try {
      ensureCharacterTasksTable(rawDb);
      expect(columnNames(rawDb, 'character_tasks')).toContain('goal');
      rawDb.exec('ALTER TABLE character_tasks DROP COLUMN goal');
      expect(columnNames(rawDb, 'character_tasks')).not.toContain('goal');
      // 再跑一遍 ensure：补列回来（幂等兜底是 CLI 依赖的语义）。
      ensureCharacterTasksTable(rawDb);
      expect(columnNames(rawDb, 'character_tasks')).toContain('goal');
    } finally {
      rawDb.close(true);
    }
  });

  it('DAO 往返：goal 全字段落 JSON 列读回同形状；trailFile 可选在场', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, { ...seedRecord('task_r'), goal: goalOf({ trailFile: '/data/x.jsonl' }) });
      expect(loadTaskById(raw, 'task_r')?.goal).toEqual(goalOf({ trailFile: '/data/x.jsonl' }));
      const stored = raw
        .prepare('SELECT goal FROM character_tasks WHERE id = ?')
        .get('task_r') as { goal?: string };
      // 列里就是一份 JSON（人可检查；与本仓其它 meta 列同一口径）。
      expect(JSON.parse(String(stored.goal))).toEqual(goalOf({ trailFile: '/data/x.jsonl' }));
    } finally {
      db.close();
    }
  });

  it('COALESCE 保护：不带 goal 的快照 upsert 不抹掉已挂的 goal', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, { ...seedRecord('task_s'), goal: goalOf() });
      // 网关重启装载前的旧快照（没有 goal 键）回写 —— 不许把 CLI 挂的 goal 抹掉。
      upsertTask(raw, seedRecord('task_s'));
      expect(loadTaskById(raw, 'task_s')?.goal).toEqual(goalOf());
    } finally {
      db.close();
    }
  });

  it('坏形状不外泄：列里的坏 JSON / 缺字段 ⇒ 读口不带 goal 键（parseGoal 整体粗筛）', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      ensureCharacterTasksTable(raw);
      upsertTask(raw, seedRecord('task_t1'));
      upsertTask(raw, seedRecord('task_t2'));
      upsertTask(raw, seedRecord('task_t3'));
      raw.prepare('UPDATE character_tasks SET goal = ? WHERE id = ?').run('这不是 json', 'task_t1');
      raw
        .prepare('UPDATE character_tasks SET goal = ? WHERE id = ?')
        .run(JSON.stringify({ text: '缺一串字段' }), 'task_t2');
      raw
        .prepare('UPDATE character_tasks SET goal = ? WHERE id = ?')
        .run(
          JSON.stringify({ text: 'x', version: 1, phase: 'climbing', maxRounds: 5, round: 0, bestScore: '不是数' }),
          'task_t3'
        );
      expect(loadTaskById(raw, 'task_t1')?.goal).toBeUndefined();
      expect(loadTaskById(raw, 'task_t2')?.goal).toBeUndefined();
      expect(loadTaskById(raw, 'task_t3')?.goal).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
