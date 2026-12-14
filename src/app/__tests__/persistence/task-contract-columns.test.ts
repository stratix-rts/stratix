/**
 * 集成测试：**契约增补三列的持久化面**（task-214 契约增补①②⑤，mission_1796651148231_8）。
 *
 * 三列：`kind`（任务类型）/ `approved_at`（批准时刻）/ `cancelled_at`（取消时刻）——
 *   纯加列（可空、无 DEFAULT），落点与既有增量列（program_id / link）同款。
 *
 * 覆盖：
 *   1. 两条建表路径都带这三列（全新库建表即带；老库经 ensure / 迁移链补列，幂等）。
 *   2. DAO 往返：带值读回同值；**缺席形态不带该键**（老行读出来与字段落地前逐字相同）。
 *   3. **向后兼容**：老库（无这三列 / 行里是 NULL）⇒ 读出来不炸、不造键。
 *   4. 成果物（artifacts 列，任务-214 契约增补⑤）往返 ⇒ 恢复出来是**结构化**清单，
 *      坏 JSON 读口不抛（丢清单，不丢任务）。
 *
 * 驱动：真实 sql.js 适配器 + 临时文件库。
 */

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { SqliteDatabaseLike } from '../../services/persistence/game-save-dao';
import type { PersistedTaskRecord } from '../../services/persistence/task-record-dao';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
} from '../../services/persistence/task-record-dao';
import { toCharacterTask } from '../../services/persistence/instance-loader-node';
import { StratixDatabase } from '../../../stratix-database/StratixDatabase';
import { Database } from '../../../stratix-database/sqlite-adapter';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-task-contract-columns-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const FILENAME = 'game';

function columnNames(raw: SqliteDatabaseLike, table: string): string[] {
  const rows = raw.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, unknown>>;
  return rows.map((row) => String(row.name));
}

async function openStratix(dir: string): Promise<StratixDatabase> {
  const db = new StratixDatabase({ dataDir: dir, filename: FILENAME });
  await db.init();
  db.initialize();
  return db;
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

describe('character_tasks 的 kind / approved_at / cancelled_at 三列', () => {
  it('全新库建表即带这三列（两条路径同形）', async () => {
    const db = await openStratix(dataDir);
    try {
      const columns = columnNames(db.getDatabase(), 'character_tasks');
      expect(columns).toEqual(expect.arrayContaining(['kind', 'approved_at', 'cancelled_at']));
    } finally {
      db.close();
    }
  });

  it('补列兜底（StratixDatabase 迁移链）：老库（无这三列）重开即补回，老行读出来不带键', async () => {
    const first = await openStratix(dataDir);
    first.getDatabase();
    first.close();

    // 模拟老库：三列都不在（字段落地前的库），并落一条**那会儿**的老行。
    const stripped = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await stripped.initialize();
    stripped.exec('ALTER TABLE character_tasks DROP COLUMN kind');
    stripped.exec('ALTER TABLE character_tasks DROP COLUMN approved_at');
    stripped.exec('ALTER TABLE character_tasks DROP COLUMN cancelled_at');
    stripped
      .prepare(
        `INSERT INTO character_tasks (id, character_id, prompt, status, output, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run('task_old', 'pool:unclaimed', '老任务', 'running', '', 1000);
    stripped.close(); // 注意：不传 skipSave ⇒ 真的落盘（否则 DROP / INSERT 都没进文件）

    const second = await openStratix(dataDir);
    try {
      const columns = columnNames(second.getDatabase(), 'character_tasks');
      expect(columns).toEqual(expect.arrayContaining(['kind', 'approved_at', 'cancelled_at']));
      // 老行在这三列上是 NULL ⇒ 读出来不带键（不炸、不编造）。
      const loaded = loadTaskById(second.getDatabase(), 'task_old');
      expect(loaded).not.toBeNull();
      expect(loaded).not.toHaveProperty('kind');
      expect(loaded).not.toHaveProperty('approvedAt');
      expect(loaded).not.toHaveProperty('cancelledAt');
    } finally {
      second.close();
    }
  });

  it('补列兜底（DAO 路径）：ensureCharacterTasksTable 幂等补列', async () => {
    const rawDb = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await rawDb.initialize();
    try {
      ensureCharacterTasksTable(rawDb);
      rawDb.exec('ALTER TABLE character_tasks DROP COLUMN kind');
      rawDb.exec('ALTER TABLE character_tasks DROP COLUMN approved_at');
      rawDb.exec('ALTER TABLE character_tasks DROP COLUMN cancelled_at');
      expect(columnNames(rawDb, 'character_tasks')).not.toContain('kind');
      ensureCharacterTasksTable(rawDb);
      expect(columnNames(rawDb, 'character_tasks')).toEqual(
        expect.arrayContaining(['kind', 'approved_at', 'cancelled_at']),
      );
    } finally {
      rawDb.close(true);
    }
  });

  it('DAO 往返：带值读回同值；缺席形态不带该键', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, { ...seedRecord('task_r'), kind: 'teaching', approvedAt: 1500, cancelledAt: 1600 });
      const loaded = loadTaskById(raw, 'task_r');
      expect(loaded?.kind).toBe('teaching');
      expect(loaded?.approvedAt).toBe(1500);
      expect(loaded?.cancelledAt).toBe(1600);

      // 缺席形态：绝大多数任务没有这三项 ⇒ 读口绝不该造出键。
      upsertTask(raw, seedRecord('task_r2'));
      const absent = loadTaskById(raw, 'task_r2');
      expect(absent).not.toHaveProperty('kind');
      expect(absent).not.toHaveProperty('approvedAt');
      expect(absent).not.toHaveProperty('cancelledAt');
    } finally {
      db.close();
    }
  });

  it('恢复出来的是契约形状：kind / 两个时刻 / 成果清单都回到 CharacterTask 上', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, {
        ...seedRecord('task_c'),
        kind: 'development',
        approvedAt: 1500,
        cancelledAt: 1600,
        artifacts: JSON.stringify({ files: [{ path: 'src/a.ts', added: 2 }], summary: '写了一个函数' }),
      });
      const task = toCharacterTask(loadTaskById(raw, 'task_c')!);
      expect(task.kind).toBe('development');
      expect(task.approvedAt).toBe(1500);
      expect(task.cancelledAt).toBe(1600);
      expect(task.artifacts).toEqual({ files: [{ path: 'src/a.ts', added: 2 }], summary: '写了一个函数' });
    } finally {
      db.close();
    }
  });

  it('向后兼容：老行（NULL / 坏 JSON）恢复出来不炸 —— 丢清单，不丢任务', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, { ...seedRecord('task_legacy'), artifacts: '这不是 json' });
      const loaded = loadTaskById(raw, 'task_legacy');
      expect(loaded).not.toBeNull();
      const task = toCharacterTask(loaded!);
      expect(task.id).toBe('task_legacy');
      expect(task.artifacts).toBeUndefined();
      expect(task.kind).toBeUndefined();
      expect(task.approvedAt).toBeUndefined();
      expect(task.cancelledAt).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('契约⑦⑧往返：rejected_at 独立列，重提计数与 dependsOn 进 task_meta', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, {
        ...seedRecord('task_reject'),
        status: 'awaiting_approval',
        rejectedAt: 1800,
        resubmissionCount: 2,
        dependsOn: ['task_upstream'],
      });
      const loaded = loadTaskById(raw, 'task_reject')!;
      expect(loaded).toMatchObject({
        rejectedAt: 1800,
        resubmissionCount: 2,
        dependsOn: ['task_upstream'],
      });
      expect(toCharacterTask(loaded)).toMatchObject({
        status: 'awaiting_approval',
        rejectedAt: 1800,
        resubmissionCount: 2,
        dependsOn: ['task_upstream'],
      });

      upsertTask(raw, seedRecord('task_without_new_fields'));
      const legacy = loadTaskById(raw, 'task_without_new_fields')!;
      expect(legacy).not.toHaveProperty('rejectedAt');
      expect(legacy).not.toHaveProperty('resubmissionCount');
      expect(legacy).not.toHaveProperty('dependsOn');
    } finally {
      db.close();
    }
  });
});
