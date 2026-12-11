/**
 * 集成测试：program 级 goal 编组的持久化面（SAC W4，schema v22）。
 * 两半：
 *   A. character_tasks.program_id 增量列（叶子归属键）—— 口径与 task-link-column.test.ts 同款：
 *      1. 全新库建表即带列（v22 增量）+ programs 表在场；
 *      2. 两条补列兜底都真的兜（StratixDatabase 迁移链 / DAO ensure，各自幂等）；
 *      3. DAO 往返（在场与缺席两种形状）；COALESCE 保护（旧快照不抹归属）；
 *   B. programs 表（program 本体）：建表 / upsert 覆盖写 / 往返保形 / 老库缺表兜底 /
 *      坏形状读口不抛（整行判 null，不泄半截状态）。
 * 驱动：真实 sql.js 适配器 + 临时文件库（迁移逻辑的价值恰在「真 SQL 兼容性」）。
 */

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { SqliteDatabaseLike } from '../../services/persistence/game-save-dao';
import type { PersistedProgramRecord } from '../../services/persistence/program-record-dao';
import {
  ensureProgramsTable,
  findProgramById,
  upsertProgram,
} from '../../services/persistence/program-record-dao';
import type { PersistedTaskRecord } from '../../services/persistence/task-record-dao';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
} from '../../services/persistence/task-record-dao';
import { StratixDatabase } from '../../../stratix-database/StratixDatabase';
import { Database } from '../../../stratix-database/sqlite-adapter';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-program-column-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const FILENAME = 'game';

/** program 行夹具（与 program-service 落库产物同构）。 */
function programOf(patch: Partial<PersistedProgramRecord> = {}): PersistedProgramRecord {
  return {
    id: 'program_1',
    goalText: '把 W4 的目标治理 v2 落地',
    goalVersion: 1,
    goalPhase: 'climbing',
    maxRounds: 3,
    round: 1,
    scoreHistory: [42],
    humanReview: { passed: false },
    createdAt: 1000,
    updatedAt: 2000,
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

describe('character_tasks.program_id 列（SAC W4，schema v22）', () => {
  it('全新库：建表即带 program_id 列 + programs 表在场，版本落 22', async () => {
    const db = await openStratix(dataDir);
    try {
      expect(columnNames(db.getDatabase(), 'character_tasks')).toContain('program_id');
      // programs 表不是可有可无的装饰：W4 的程序本体就在这张表（E15 goal 是 JSON 列，W4 是实体表）。
      expect(columnNames(db.getDatabase(), 'programs')).toEqual(
        expect.arrayContaining([
          'id',
          'goal_text',
          'goal_version',
          'goal_phase',
          'max_rounds',
          'round',
          'score_history',
          'human_review',
          'created_at',
          'updated_at',
        ])
      );
      const row = db
        .getDatabase()
        .prepare('SELECT MAX(version) AS v FROM schema_version')
        .get() as { v?: number };
      expect(row.v).toBe(22);
    } finally {
      db.close();
    }
  });

  it('补列兜底（StratixDatabase 链）：program_id 被去掉后重开即补回，存量行的归属不丢', async () => {
    const first = await openStratix(dataDir);
    const raw = first.getDatabase();
    ensureCharacterTasksTable(raw);
    upsertTask(raw, { ...seedRecord('task_m'), programId: 'program_keep' });
    first.close();

    // 模拟 v21 老库：把 program_id 列删掉（sql.js 内置的 DROP COLUMN 支持）。
    const stripped = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await stripped.initialize();
    stripped.exec('ALTER TABLE character_tasks DROP COLUMN program_id');
    stripped.close(true);

    // 第二遍：迁移链 migrateTaskExecutionColumns 无条件兜底补列。
    const second = await openStratix(dataDir);
    try {
      expect(columnNames(second.getDatabase(), 'character_tasks')).toContain('program_id');
      expect(loadTaskById(second.getDatabase(), 'task_m')?.programId).toBe('program_keep');
    } finally {
      second.close();
    }
  });

  it('补列兜底（DAO 路径）：ensureCharacterTasksTable 幂等补列（CLI 不起 StratixDatabase 的迁移链）', async () => {
    const rawDb = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await rawDb.initialize();
    try {
      ensureCharacterTasksTable(rawDb);
      expect(columnNames(rawDb, 'character_tasks')).toContain('program_id');
      rawDb.exec('ALTER TABLE character_tasks DROP COLUMN program_id');
      expect(columnNames(rawDb, 'character_tasks')).not.toContain('program_id');
      ensureCharacterTasksTable(rawDb);
      expect(columnNames(rawDb, 'character_tasks')).toContain('program_id');
    } finally {
      rawDb.close(true);
    }
  });

  it('DAO 往返：挂了 program 的任务读回同 programId；没挂的任务不带该键', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, { ...seedRecord('task_r'), programId: 'program_a' });
      expect(loadTaskById(raw, 'task_r')?.programId).toBe('program_a');
      // 缺席形态：没挂 program 的任务是绝大多数 —— 读口绝不该造出 programId 键。
      upsertTask(raw, seedRecord('task_r2'));
      expect(loadTaskById(raw, 'task_r2')).not.toHaveProperty('programId');
    } finally {
      db.close();
    }
  });

  it('COALESCE 保护：不带 programId 的旧快照 upsert 不抹掉已挂的归属', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      upsertTask(raw, { ...seedRecord('task_s'), programId: 'program_a' });
      upsertTask(raw, seedRecord('task_s')); // 其它写方的旧快照回写 —— 不许把编组归属抹掉
      expect(loadTaskById(raw, 'task_s')?.programId).toBe('program_a');
    } finally {
      db.close();
    }
  });
});

describe('programs 表（SAC W4）', () => {
  it('建表兜底（DAO 路径）：ensureProgramsTable 幂等；StratixDatabase 迁移链对缺表的 v21 老库补建', async () => {
    // DAO 自立路径：裸连接直接 ensure。
    const rawDb = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await rawDb.initialize();
    try {
      ensureProgramsTable(rawDb);
      expect(columnNames(rawDb, 'programs')).toContain('goal_phase');
      ensureProgramsTable(rawDb); // 幂等：再跑一遍不炸
    } finally {
      rawDb.close(true);
    }
    // StratixDatabase 路径：把表整个 DROP（模拟 v21 老库），重开经迁移链补回。
    const first = await openStratix(dataDir);
    first.close();
    const stripped = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
    await stripped.initialize();
    stripped.exec('DROP TABLE programs');
    stripped.close(true);
    const second = await openStratix(dataDir);
    try {
      expect(columnNames(second.getDatabase(), 'programs')).toContain('goal_phase');
    } finally {
      second.close();
    }
  });

  it('upsert / find 往返保形：全字段落列读回同形状；同 id 重写 = 全字段覆盖（聚合每轮写同一条）', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      ensureProgramsTable(raw);
      upsertProgram(raw, programOf());
      expect(findProgramById(raw, 'program_1')).toEqual(programOf());
      // 覆盖写：聚合推进 round 2、人审过了 —— 同 id 重写，最后一线为准。
      const advanced = programOf({
        round: 2,
        scoreHistory: [42, 87],
        goalPhase: 'converged',
        humanReview: { passed: true, at: 3000 },
        updatedAt: 4000,
      });
      upsertProgram(raw, advanced);
      expect(findProgramById(raw, 'program_1')).toEqual(advanced);
      // 人审缺席形态：human_review 列为 null ⇒ 读回 {passed:false}（没审过 ≠ 坏行）。
      const unreviewed = programOf({ id: 'program_2', humanReview: { passed: false } });
      upsertProgram(raw, unreviewed);
      expect(findProgramById(raw, 'program_2')).toEqual(unreviewed);
    } finally {
      db.close();
    }
  });

  it('不存在的 id ⇒ null（读口不抛）', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      ensureProgramsTable(raw);
      expect(findProgramById(raw, 'program_missing')).toBeNull();
    } finally {
      db.close();
    }
  });

  it('坏形状不外泄：坏 JSON / 负轮次 / 非数分数 / 坏人审 / 缺字段 ⇒ 整行判 null；词表外相位在建表层就被 CHECK 拒', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      ensureProgramsTable(raw);
      // 词表外相位：DDL 的 CHECK 直接拒写（SQL 层守门）—— 这是第一道防线，值得钉住。
      upsertProgram(raw, programOf()); // 先落一行，UPDATE 有对象才谈得上 CHECK
      expect(() =>
        raw.prepare('UPDATE programs SET goal_phase = ? WHERE id = ?').run('completed', 'program_1')
      ).toThrow();
      // 第二道防线是读口（parseProgramRecord 的词表复核）：防无 CHECK 的表 / 未来漂移。
      const victims = ['program_t1', 'program_t3', 'program_t4', 'program_t5', 'program_t6'];
      for (const id of victims) upsertProgram(raw, programOf({ id }));
      const breakColumn = (id: string, column: string, value: string): void => {
        // 列名来自本文件里的固定清单，不是外部输入；值才走参数绑定。
        raw.prepare(`UPDATE programs SET ${column} = ? WHERE id = ?`).run(value, id);
      };
      breakColumn('program_t1', 'score_history', '这不是 json');
      breakColumn('program_t3', 'round', '-1'); // 负轮次
      breakColumn('program_t4', 'score_history', '[42,"四十三"]'); // 非数分数
      breakColumn('program_t5', 'human_review', '{"passed":"yes"}'); // passed 不是布尔
      breakColumn('program_t6', 'goal_text', ''); // 空 goal 文本（NOT NULL 但空串仍过 SQLite）
      for (const id of victims) {
        expect(findProgramById(raw, id)).toBeNull();
      }
    } finally {
      db.close();
    }
  });

  it('score_history 防御性剪枝：超界分数历史读口截到前 50 条（写方本就有界，这是读口兜底）', async () => {
    const db = await openStratix(dataDir);
    try {
      const raw = db.getDatabase();
      ensureProgramsTable(raw);
      const bloated = programOf({ id: 'program_big', scoreHistory: Array.from({ length: 80 }, (_, i) => i) });
      upsertProgram(raw, bloated);
      const reloaded = findProgramById(raw, 'program_big');
      expect(reloaded?.scoreHistory).toHaveLength(50);
      expect(reloaded?.scoreHistory[0]).toBe(0);
      expect(reloaded?.scoreHistory[49]).toBe(49);
    } finally {
      db.close();
    }
  });
});
