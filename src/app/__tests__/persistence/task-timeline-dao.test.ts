/**
 * 集成测试：**任务时间线**（task_timeline，task-214 契约增补④，mission_1796651148231_8）。
 *
 * 覆盖：
 *   1. 建表兜底：DAO 的 ensure 与 StratixDatabase 的迁移链各自幂等就位（同一张表、同一形状）。
 *   2. **append-only**：只追加、顺序按落盘序（seq）；没有任何改写口（模块面里就没有 update/delete）。
 *   3. **按天分区**：day 列圈小一天的读面；跨天互不串。
 *   4. 读口不抛：词表外的 event_type 整条丢掉（不静默改成别的合法类型 —— 那是在编造）。
 *   5. 向后兼容：老库（没有这张表）经 ensure 就位；老行（没有新字段）照常读。
 *
 * 驱动：真实 sql.js 适配器 + 临时文件库（迁移逻辑的价值恰在「真 SQL 兼容性」）。
 */

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { taskTimelineDay, type TaskTimelineEntry } from '@stratix-rts/task-engine';

import { StratixDatabase } from '../../../stratix-database/StratixDatabase';
import { Database } from '../../../stratix-database/sqlite-adapter';
import type { SqliteDatabaseLike } from '../../services/persistence/game-save-dao';
import {
  appendTaskTimelineEntries,
  appendTaskTimelineEntry,
  countTaskTimelineEntries,
  ensureTaskTimelineTable,
  loadTaskTimelineAll,
  loadTaskTimelineDay,
  loadTaskTimelineForTask,
  TASK_TIMELINE_MAX_LIMIT,
  TASK_TIMELINE_TABLE,
} from '../../services/persistence/task-timeline-dao';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-task-timeline-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const FILENAME = 'game';

/** 开一个临时库（sql.js 适配器；返回可直接当 SqliteDatabaseLike 用的连接）。 */
async function openDb(): Promise<Database> {
  const db = new Database(path.join(dataDir, `${FILENAME}.sqlite`));
  await db.initialize();
  return db;
}

/** 时间线条目夹具。 */
function entryOf(patch: Partial<TaskTimelineEntry> & Pick<TaskTimelineEntry, 'taskId'>): TaskTimelineEntry {
  const at = patch.at ?? 1_700_000_000_000;
  return {
    characterId: 'ch_1',
    type: 'queued',
    at,
    day: taskTimelineDay(at, 0),
    ...patch,
  };
}

describe('task_timeline 表：建表兜底', () => {
  test('DAO 的 ensure 就位（老库缺表也能直接用）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      ensureTaskTimelineTable(db); // 幂等
      const tables = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .all(TASK_TIMELINE_TABLE);
      expect(tables).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  test('StratixDatabase 的迁移链也建这张表（两条路径同形）', async () => {
    const db = new StratixDatabase({ dataDir, filename: FILENAME });
    try {
      await db.init();
      db.initialize();
      const tables = (db.getDatabase() as unknown as SqliteDatabaseLike)
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
        .all(TASK_TIMELINE_TABLE);
      expect(tables).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});

describe('task_timeline：append-only（只追加，不改写）', () => {
  test('追加多条 ⇒ 按落盘序（at 升序，同刻按 seq）读回来', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1000 }));
      appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'started', at: 2000 }));
      appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'completed', at: 3000 }));

      const entries = loadTaskTimelineForTask(db, 't1');
      expect(entries.map((entry) => entry.type)).toEqual(['queued', 'started', 'completed']);
      expect(entries.map((entry) => entry.at)).toEqual([1000, 2000, 3000]);
    } finally {
      db.close();
    }
  });

  test('同一毫秒的两条 ⇒ 靠 seq 分先后（at 分不开，落盘序分得开）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      appendTaskTimelineEntries(db, [
        entryOf({ taskId: 't1', type: 'awaiting_approval', at: 5000 }),
        entryOf({ taskId: 't1', type: 'approved', at: 5000 }),
      ]);
      const entries = loadTaskTimelineForTask(db, 't1');
      expect(entries.map((entry) => entry.type)).toEqual(['awaiting_approval', 'approved']);
    } finally {
      db.close();
    }
  });

  test('模块面里没有改写 / 删除口（append-only 是接口级的纪律，不靠自觉）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1000 }));
      const before = loadTaskTimelineForTask(db, 't1');
      // 直接改库（模拟"有人手改"）⇒ 读口仍如实读出（读口不改写、不隐藏）。
      db.prepare(`UPDATE ${TASK_TIMELINE_TABLE} SET event_type = 'failed' WHERE task_id = 't1'`).run();
      const after = loadTaskTimelineForTask(db, 't1');
      expect(before[0]?.type).toBe('queued');
      expect(after[0]?.type).toBe('failed');
    } finally {
      db.close();
    }
  });
});

describe('task_timeline：按天分区', () => {
  test('day 圈小一天的读面；跨天互不串', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      // 2023-11-14 00:00 UTC 与 2023-11-15 00:00 UTC（偏移显式给 0 ⇒ 时区无关）。
      const day1 = taskTimelineDay(1_700_000_000_000, 0);
      const day2 = taskTimelineDay(1_708_608_000_000, 0);
      expect(day1).not.toBe(day2);

      appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1_700_000_000_000, day: day1 }));
      appendTaskTimelineEntry(db, entryOf({ taskId: 't2', type: 'queued', at: 1_708_608_000_000, day: day2 }));

      expect(loadTaskTimelineDay(db, day1).map((entry) => entry.taskId)).toEqual(['t1']);
      expect(loadTaskTimelineDay(db, day2).map((entry) => entry.taskId)).toEqual(['t2']);
    } finally {
      db.close();
    }
  });

  test('day 缺省时按 at 的本地日补齐（写口自己兜，不让调用方各算各的）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      const at = 1_700_000_000_000;
      appendTaskTimelineEntry(db, {
        taskId: 't1',
        characterId: 'ch_1',
        type: 'queued',
        at,
        day: '',
      });
      const entries = loadTaskTimelineDay(db, taskTimelineDay(at));
      expect(entries).toHaveLength(1);
      expect(entries[0]?.day).toBe(taskTimelineDay(at));
    } finally {
      db.close();
    }
  });
});

describe('task_timeline：全量读取口（mission_102 · 跨天跨任务）', () => {
  test('全量读回 ⇒ 按 at 升序、同刻按 seq 升序（跨天跨任务都在）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      const day1 = taskTimelineDay(1_700_000_000_000, 0);
      const day2 = taskTimelineDay(1_708_608_000_000, 0);
      appendTaskTimelineEntry(db, entryOf({ taskId: 't2', type: 'queued', at: 2_000, day: day1 }));
      appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'completed', at: 1_000, day: day2 }));
      appendTaskTimelineEntry(db, entryOf({ taskId: 't3', type: 'started', at: 3_000, day: day1 }));

      const page = loadTaskTimelineAll(db);
      expect(page.entries.map((entry) => entry.taskId)).toEqual(['t1', 't2', 't3']);
      expect(page.entries.map((entry) => entry.at)).toEqual([1_000, 2_000, 3_000]);
      expect(page.total).toBe(3);
      expect(page.truncated).toBe(false);
    } finally {
      db.close();
    }
  });

  test('同一毫秒的两条 ⇒ 靠 seq 分先后（落盘序）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      appendTaskTimelineEntries(db, [
        entryOf({ taskId: 't1', type: 'awaiting_approval', at: 5_000 }),
        entryOf({ taskId: 't1', type: 'approved', at: 5_000 }),
      ]);
      const page = loadTaskTimelineAll(db);
      expect(page.entries.map((entry) => entry.type)).toEqual(['awaiting_approval', 'approved']);
    } finally {
      db.close();
    }
  });

  test('超限 ⇒ 截断且如实报 truncated（不悄悄丢数据）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      for (let i = 0; i < 5; i += 1) {
        appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1_000 + i }));
      }
      const page = loadTaskTimelineAll(db, { limit: 2 });
      expect(page.entries).toHaveLength(2);
      expect(page.total).toBe(5);
      expect(page.truncated).toBe(true);
      expect(page.limit).toBe(2);
    } finally {
      db.close();
    }
  });

  test('limit 给再大也按硬上限截断（数据不许无限吐）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      for (let i = 0; i < 3; i += 1) {
        appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1_000 + i }));
      }
      const page = loadTaskTimelineAll(db, { limit: 999_999 });
      expect(page.limit).toBe(TASK_TIMELINE_MAX_LIMIT);
      expect(page.entries).toHaveLength(3);
      expect(page.truncated).toBe(false);
    } finally {
      db.close();
    }
  });

  test('offset 分页 ⇒ 页与页不重不漏（顺序固定）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      for (let i = 0; i < 5; i += 1) {
        appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1_000 + i }));
      }
      const first = loadTaskTimelineAll(db, { limit: 2, offset: 0 });
      const second = loadTaskTimelineAll(db, { limit: 2, offset: 2 });
      const third = loadTaskTimelineAll(db, { limit: 2, offset: 4 });
      expect(first.entries.map((entry) => entry.at)).toEqual([1_000, 1_001]);
      expect(second.entries.map((entry) => entry.at)).toEqual([1_002, 1_003]);
      expect(third.entries.map((entry) => entry.at)).toEqual([1_004]);
      expect(third.truncated).toBe(false);
      expect(first.truncated).toBe(true);
      expect(second.truncated).toBe(true);
    } finally {
      db.close();
    }
  });

  test('词表外的行计入 total 但不计入 entries（读口不编造类型）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1_000 }));
      db.prepare(`INSERT INTO ${TASK_TIMELINE_TABLE} (task_id, character_id, event_type, at, day, payload) VALUES (?, ?, ?, ?, ?, ?)`)
        .run('t1', 'ch_1', 'not_a_real_type', 2_000, '2023-11-14', '');
      const page = loadTaskTimelineAll(db);
      expect(page.entries).toHaveLength(1);
      expect(page.total).toBe(2);
      expect(countTaskTimelineEntries(db)).toBe(2);
    } finally {
      db.close();
    }
  });
});

describe('task_timeline：读口防御 + 向后兼容', () => {
  test('词表外的 event_type ⇒ 整条丢掉（不静默改成别的合法类型）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1000 }));
      db.prepare(`INSERT INTO ${TASK_TIMELINE_TABLE} (task_id, character_id, event_type, at, day, payload) VALUES (?, ?, ?, ?, ?, ?)`)
        .run('t1', 'ch_1', 'not_a_real_type', 2000, '2023-11-14', '');
      const entries = loadTaskTimelineForTask(db, 't1');
      expect(entries.map((entry) => entry.type)).toEqual(['queued']);
    } finally {
      db.close();
    }
  });

  test('老库（没有这张表）⇒ ensure 之后照常能写能读（不炸）', async () => {
    const db = await openDb();
    try {
      // 模拟老库：先不建表，直接写 ⇒ 应当抛（表不存在），建表后正常。
      expect(() =>
        db.prepare(`INSERT INTO ${TASK_TIMELINE_TABLE} (task_id, character_id, event_type, at, day, payload) VALUES (?, ?, ?, ?, ?, ?)`)
          .run('t1', 'ch_1', 'queued', 1, '2023-11-14', ''),
      ).toThrow();
      ensureTaskTimelineTable(db);
      appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1000 }));
      expect(loadTaskTimelineForTask(db, 't1')).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  test('读口有界：limit 生效（数据不许无限增长）', async () => {
    const db = await openDb();
    try {
      ensureTaskTimelineTable(db);
      for (let i = 0; i < 5; i += 1) {
        appendTaskTimelineEntry(db, entryOf({ taskId: 't1', type: 'queued', at: 1000 + i }));
      }
      expect(loadTaskTimelineForTask(db, 't1', 2)).toHaveLength(2);
    } finally {
      db.close();
    }
  });
});
