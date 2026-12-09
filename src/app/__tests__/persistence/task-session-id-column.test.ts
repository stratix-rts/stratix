/**
 * 单测：任务行 session_id 列（steer S1，mission_1796770596115_10）—— worker 会话 id 随任务快照落库。
 * ① 带 sessionId 的快照落库，进程式关库重开后仍读回；
 * ② 后续快照不带 sessionId（或显式 null）⇒ 已落库的值不被抹掉（DAO 侧 COALESCE）；
 * ③ 没有该列的老表：DAO 的 ensure 与 StratixDatabase 启动都补列，老行保持 NULL，读口不带这个键；
 * ④ 迁移可重跑（列不重复、不炸）。
 * 驱动与既有 DAO/schema 测试一致：真实 sql.js + 临时文件库，不用 mock 替代 SQL 迁移。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';
import { StratixDatabase } from '@/stratix-database/StratixDatabase';

import {
  ensureCharacterTasksTable,
  listTaskPage,
  loadInFlightTasks,
  loadRecentTasks,
  loadRecentTerminalTasks,
  loadRunningTasks,
  loadTaskById,
  loadTaskByIdempotencyKey,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';

function record(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task_session',
    characterId: 'ch-1',
    prompt: '写报告',
    status: 'running',
    output: '',
    createdAt: 1_700_000_000_000,
    startedAt: 1_700_000_000_100,
    endedAt: null,
    ...patch,
  };
}

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 把当前任务表重建成「session_id 落地前」的形状（只少 session_id 一列），保留既有行。 */
function rebuildWithoutSessionId(raw: Database): void {
  const row = raw
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'character_tasks'")
    .get() as { sql?: string } | undefined;
  const ddl = String(row?.sql ?? '');
  // 它是最后一列 ⇒ 连同前面的逗号一起去掉；后面还有列 ⇒ 连同后面的逗号一起去掉。
  const legacyDdl = ddl.replace(/,\s*session_id TEXT/g, '').replace(/session_id TEXT\s*,/g, '');
  expect(legacyDdl.length).toBeGreaterThan(0);
  expect(legacyDdl).not.toMatch(/session_id\s+TEXT/);
  raw.exec('CREATE TABLE character_tasks_legacy AS SELECT * FROM character_tasks');
  raw.exec('DROP TABLE character_tasks');
  raw.exec(legacyDdl);
  const columns = (raw.prepare('PRAGMA table_info(character_tasks_legacy)').all() as Array<Record<string, unknown>>)
    .map((column) => String(column.name))
    .filter((name) => name !== 'session_id');
  const columnList = columns.join(', ');
  raw.exec(`INSERT INTO character_tasks (${columnList}) SELECT ${columnList} FROM character_tasks_legacy`);
  raw.exec('DROP TABLE character_tasks_legacy');
}

/** 一个临时文件库（与 task-record-dao.test 同口径）；用完 close + 删目录。 */
async function openTemp(prefix: string): Promise<{ raw: Database; cleanup(): void }> {
  const dir = tempDir(prefix);
  const raw = new Database(path.join(dir, 'tasks.sqlite'));
  await raw.initialize();
  return {
    raw,
    cleanup: () => {
      raw.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function columnNames(raw: Database, table: string): string[] {
  return (raw.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, unknown>>).map((column) =>
    String(column.name)
  );
}

describe('character_tasks.session_id（steer S1）', () => {
  it('带 sessionId 的快照落库，进程式关库重开后仍读回', async () => {
    const dir = tempDir('stratix-task-session-id-roundtrip-');
    const filename = path.join(dir, 'tasks.sqlite');
    const first = new Database(filename);
    try {
      await first.initialize();
      ensureCharacterTasksTable(first);
      upsertTask(first, record({ sessionId: 'sess-1' }));
      await first.save();
    } finally {
      first.close();
    }

    const reopened = new Database(filename);
    try {
      await reopened.initialize();
      ensureCharacterTasksTable(reopened);
      const raw = reopened
        .prepare('SELECT session_id FROM character_tasks WHERE id = ?')
        .get('task_session') as { session_id?: string | null } | undefined;
      expect(raw?.session_id).toBe('sess-1');
      expect(loadRecentTasks(reopened, 'ch-1')[0]).toMatchObject({ id: 'task_session', sessionId: 'sess-1' });
    } finally {
      reopened.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('后续快照不带 sessionId（或显式 null）⇒ 已落库的值不被抹掉', async () => {
    const { raw, cleanup } = await openTemp('stratix-task-session-id-keep-');
    ensureCharacterTasksTable(raw);

    upsertTask(raw, record({ id: 'task_a', status: 'running', sessionId: 'sess-a' }));
    upsertTask(raw, record({ id: 'task_a', status: 'completed', output: '全文', endedAt: 1 })); // 不带键
    upsertTask(raw, record({ id: 'task_b', status: 'running', sessionId: 'sess-b' }));
    upsertTask(raw, record({ id: 'task_b', status: 'completed', output: '全文', endedAt: 1, sessionId: null }));

    expect(loadTaskById(raw, 'task_a')).toMatchObject({ status: 'completed', sessionId: 'sess-a' });
    expect(loadTaskById(raw, 'task_b')).toMatchObject({ status: 'completed', sessionId: 'sess-b' });
    cleanup();
  });

  it('八个读口都带回 sessionId', async () => {
    const { raw, cleanup } = await openTemp('stratix-task-session-id-reads-');
    ensureCharacterTasksTable(raw);
    upsertTask(raw, record({ id: 'task_run', status: 'running', startedAt: null, sessionId: 'sess-run' }));
    upsertTask(
      raw,
      record({
        id: 'task_done',
        status: 'completed',
        output: 'x',
        endedAt: 1,
        sessionId: 'sess-done',
        idempotencyKey: 'key-done',
      })
    );

    expect(loadTaskById(raw, 'task_run')?.sessionId).toBe('sess-run');
    expect(loadTaskByIdempotencyKey(raw, 'key-done')?.sessionId).toBe('sess-done');
    expect(listTaskPage(raw, { view: 'active' }).tasks.map((task) => task.sessionId)).toEqual(['sess-run']);
    expect(listTaskPage(raw, { view: 'done' }).tasks.map((task) => task.sessionId)).toEqual(['sess-done']);
    expect(loadRecentTasks(raw, 'ch-1').map((task) => task.sessionId).sort()).toEqual(['sess-done', 'sess-run']);
    expect(loadRunningTasks(raw).map((task) => task.sessionId)).toEqual(['sess-run']);
    expect(loadInFlightTasks(raw).map((task) => task.sessionId)).toEqual(['sess-run']);
    expect(loadRecentTerminalTasks(raw).map((task) => task.sessionId)).toEqual(['sess-done']);
    cleanup();
  });

  it('没回报会话 id 的行（NULL）⇒ 读口不带这个键', async () => {
    const { raw, cleanup } = await openTemp('stratix-task-session-id-null-');
    ensureCharacterTasksTable(raw);
    upsertTask(raw, record({ id: 'task_plain', status: 'completed', output: 'ok', endedAt: 1 }));
    expect(loadTaskById(raw, 'task_plain')).not.toHaveProperty('sessionId');
    cleanup();
  });

  it('DAO ensure：没有 session_id 列的老表补列、老行保持 NULL、重跑不重复', async () => {
    const { raw, cleanup } = await openTemp('stratix-task-session-id-ensure-');
    ensureCharacterTasksTable(raw);
    upsertTask(raw, record({ id: 'task_legacy', prompt: '老任务' }));
    rebuildWithoutSessionId(raw);
    expect(columnNames(raw, 'character_tasks')).not.toContain('session_id');

    ensureCharacterTasksTable(raw);
    ensureCharacterTasksTable(raw);

    expect(columnNames(raw, 'character_tasks').filter((name) => name === 'session_id')).toHaveLength(1);
    expect(raw.prepare('SELECT session_id, prompt FROM character_tasks WHERE id = ?').get('task_legacy')).toMatchObject({
      session_id: null,
      prompt: '老任务',
    });
    expect(loadTaskById(raw, 'task_legacy')).not.toHaveProperty('sessionId');
    cleanup();
  });

  it('StratixDatabase：已是最新 schema 的老库启动时也补列，版本号不变，老行 NULL', async () => {
    const dir = tempDir('stratix-task-session-id-migration-');
    const db = new StratixDatabase({ dataDir: dir, filename: 'game' });
    try {
      await db.init();
      db.initialize();
      const raw = db.getDatabase();
      upsertTask(raw, record({ id: 'task_legacy', prompt: '老任务' }));
      rebuildWithoutSessionId(raw);
      expect(columnNames(raw, 'character_tasks')).not.toContain('session_id');

      // 已经是最新 schema 的老库也必须补列：不能只在「版本号升高」分支里迁移。
      db.initialize();

      const columns = raw.prepare('PRAGMA table_info(character_tasks)').all() as Array<Record<string, unknown>>;
      const sessionColumn = columns.find((column) => column.name === 'session_id');
      expect(sessionColumn).toBeDefined();
      expect(Number(sessionColumn?.notnull)).toBe(0); // 可空
      expect(sessionColumn?.dflt_value ?? null).toBeNull(); // 无 DEFAULT
      expect(
        raw.prepare('SELECT session_id, prompt FROM character_tasks WHERE id = ?').get('task_legacy')
      ).toMatchObject({ session_id: null, prompt: '老任务' });
      expect((raw.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v?: number }).v).toBe(19);
      expect(() => db.initialize()).not.toThrow();
      expect(columnNames(raw, 'character_tasks').filter((name) => name === 'session_id')).toHaveLength(1);
    } finally {
      try {
        db.close();
      } catch {
        // 已关闭：忽略。
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
