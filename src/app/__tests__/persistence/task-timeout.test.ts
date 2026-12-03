/**
 * 单测：单任务 timeout_ms 的持久化与老库迁移（@since v3.50，task-timeout）。
 * ① 显式 1800000 落库，关库重开后仍读回 1800000；
 * ② v17 老表无该列时，StratixDatabase 启动补列，老行保持 NULL，DAO 读口归一为 600000。
 * 驱动与既有 DAO/schema 测试一致：真实 sql.js + 临时文件库，不用 mock 替代 SQL 迁移。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';
import { StratixDatabase } from '@/stratix-database/StratixDatabase';

import {
  ensureCharacterTasksTable,
  loadRecentTasks,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';

function record(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task_timeout',
    characterId: 'ch-1',
    prompt: '长代码修复',
    status: 'queued',
    output: '',
    createdAt: 1_700_000_000_000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 把当前任务表重建成 v17 形状（比本次改动只少 timeout_ms），保留既有行。 */
function rebuildWithoutTimeout(raw: Database): void {
  raw.exec(`
    CREATE TABLE character_tasks_v17 (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
      output TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER,
      artifacts TEXT NOT NULL DEFAULT '',
      plan TEXT NOT NULL DEFAULT '',
      pipeline_id TEXT NOT NULL DEFAULT '',
      mission_id TEXT,
      instance_id TEXT
    );
    INSERT INTO character_tasks_v17
      (id, character_id, prompt, status, output, created_at, started_at, ended_at,
       artifacts, plan, pipeline_id, mission_id, instance_id)
      SELECT id, character_id, prompt, status, output, created_at, started_at, ended_at,
       artifacts, plan, pipeline_id, mission_id, instance_id
      FROM character_tasks;
    DROP TABLE character_tasks;
    ALTER TABLE character_tasks_v17 RENAME TO character_tasks;
    CREATE INDEX IF NOT EXISTS idx_character_tasks_character ON character_tasks(character_id, created_at);
  `);
}

describe('character_tasks.timeout_ms', () => {
  it('显式 1800000 落库，进程式关库重开后仍读回 1800000', async () => {
    const dir = tempDir('stratix-task-timeout-roundtrip-');
    const filename = path.join(dir, 'tasks.sqlite');
    const first = new Database(filename);
    try {
      await first.initialize();
      ensureCharacterTasksTable(first);
      upsertTask(first, record({ timeoutMs: 1_800_000, idleTimeoutMs: 180_000, maxOutputEvents: 10_000 }));
      await first.save();
    } finally {
      first.close();
    }

    const reopened = new Database(filename);
    try {
      await reopened.initialize();
      ensureCharacterTasksTable(reopened);
      const raw = reopened
        .prepare('SELECT timeout_ms, idle_timeout_ms, max_output_events FROM character_tasks WHERE id = ?')
        .get('task_timeout') as
        | { timeout_ms?: number | null; idle_timeout_ms?: number | null; max_output_events?: number | null }
        | undefined;
      expect(raw?.timeout_ms).toBe(1_800_000);
      expect(raw?.idle_timeout_ms).toBe(180_000);
      expect(raw?.max_output_events).toBe(10_000);
      expect(loadRecentTasks(reopened, 'ch-1')[0]).toMatchObject({
        timeoutMs: 1_800_000,
        idleTimeoutMs: 180_000,
        maxOutputEvents: 10_000,
      });
    } finally {
      reopened.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('v17 老库启动时 ALTER 补列；老行 NULL 不改写，读口按默认 600000', async () => {
    const dir = tempDir('stratix-task-timeout-migration-');
    const db = new StratixDatabase({ dataDir: dir, filename: 'game' });
    try {
      await db.init();
      db.initialize();
      const raw = db.getDatabase();
      upsertTask(raw, record({ id: 'task_legacy', prompt: '老任务' }));
      rebuildWithoutTimeout(raw);
      raw.exec('DELETE FROM schema_version');
      raw.prepare('INSERT INTO schema_version (version, applied_at) VALUES (17, 0)').run();

      // 已经是最新 schema 的老库也必须补列：不能只在“版本号升高”分支里迁移。
      db.initialize();

      const columns = raw.prepare('PRAGMA table_info(character_tasks)').all() as Array<Record<string, unknown>>;
      const timeoutColumn = columns.find((column) => column.name === 'timeout_ms');
      expect(timeoutColumn).toBeDefined();
      expect(Number(timeoutColumn?.notnull)).toBe(0);
      expect(timeoutColumn?.dflt_value ?? null).toBeNull();
      expect(columns.some((column) => column.name === 'idle_timeout_ms')).toBe(true);
      expect(columns.some((column) => column.name === 'max_output_events')).toBe(true);
      expect(
        raw.prepare('SELECT timeout_ms FROM character_tasks WHERE id = ?').get('task_legacy')
      ).toMatchObject({ timeout_ms: null });
      expect(loadRecentTasks(raw, 'ch-1')[0]).toMatchObject({
        id: 'task_legacy',
        prompt: '老任务',
        timeoutMs: 600_000,
      });
      expect(loadRecentTasks(raw, 'ch-1')[0]).not.toHaveProperty('idleTimeoutMs');
      expect(loadRecentTasks(raw, 'ch-1')[0]).not.toHaveProperty('maxOutputEvents');
      expect(() => db.initialize()).not.toThrow();
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
