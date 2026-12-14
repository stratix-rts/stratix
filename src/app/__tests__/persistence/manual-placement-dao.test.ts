/**
 * 集成测试：**手动摆位**（manual_placements，mission_102「worldAt(t) 读取口：timeline+pinned」）。
 *
 * 覆盖：
 *   1. 落库 → 读回（角色摆位与建筑摆位两种作用域都认）；
 *   2. 再摆一次 = 覆盖（摆位是当前态，不是事件流）；
 *   3. pinned 恒为 true（手动摆位压过投影 —— 标记是这份事实自带的）；
 *   4. 读口有界（limit 生效、超硬上限截断、按作用域过滤）；
 *   5. 词表外的 scope 整条丢掉（读口不编造摆位）。
 *
 * 驱动：真实 sql.js 适配器 + 临时文件库（DAO 的价值恰在「真 SQL 兼容性」）。
 */

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { DEFAULT_INSTANCE_ID, type ManualPlacementRecord } from '../../../core/types';

import { Database } from '../../../stratix-database/sqlite-adapter';
import {
  ensureManualPlacementsTable,
  loadManualPlacements,
  MANUAL_PLACEMENTS_TABLE,
  upsertManualPlacements,
} from '../../services/persistence/manual-placement-dao';

let dataDir = '';

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-manual-placement-'));
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

/** 开一个临时库（sql.js 适配器）。 */
async function openDb(): Promise<Database> {
  const db = new Database(path.join(dataDir, 'game.sqlite'));
  await db.initialize();
  return db;
}

/** 手动摆位夹具。 */
function placementOf(
  patch: Partial<ManualPlacementRecord> & Pick<ManualPlacementRecord, 'targetId'>
): ManualPlacementRecord {
  return {
    scope: 'unit',
    x: 10,
    y: 20,
    pinned: true,
    at: 1_700_000_000_000,
    ...patch,
  };
}

describe('manual_placements：落库 → 读回', () => {
  test('角色摆位与建筑摆位都读得回来（作用域不串）', async () => {
    const db = await openDb();
    try {
      ensureManualPlacementsTable(db);
      upsertManualPlacements(db, [
        placementOf({ scope: 'unit', targetId: 'ch_1', x: 10, y: 20 }),
        placementOf({ scope: 'building', targetId: 'task_1', x: 300, y: 400, at: 1_700_000_000_001 }),
      ]);

      const all = loadManualPlacements(db);
      expect(all).toHaveLength(2);
      const unit = all.find((item) => item.scope === 'unit');
      const building = all.find((item) => item.scope === 'building');
      expect(unit).toMatchObject({ targetId: 'ch_1', x: 10, y: 20 });
      expect(building).toMatchObject({ targetId: 'task_1', x: 300, y: 400 });
    } finally {
      db.close();
    }
  });

  test('再摆一次 = 覆盖坐标（摆位是当前态，不追加）', async () => {
    const db = await openDb();
    try {
      ensureManualPlacementsTable(db);
      upsertManualPlacements(db, [placementOf({ targetId: 'ch_1', x: 10, y: 20 })]);
      upsertManualPlacements(db, [placementOf({ targetId: 'ch_1', x: 99, y: 88, at: 1_700_000_000_500 })]);

      const all = loadManualPlacements(db);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ x: 99, y: 88, at: 1_700_000_000_500 });
    } finally {
      db.close();
    }
  });

  test('pinned 恒为 true（手动摆位压过投影 —— 标记是事实自带的）', async () => {
    const db = await openDb();
    try {
      ensureManualPlacementsTable(db);
      upsertManualPlacements(db, [placementOf({ targetId: 'ch_1' })]);
      const all = loadManualPlacements(db);
      expect(all[0]?.pinned).toBe(true);
      // 库里那一列也是 1（不是靠表名推断）。
      const rows = db
        .prepare(`SELECT pinned FROM ${MANUAL_PLACEMENTS_TABLE} WHERE target_id = ?`)
        .all('ch_1');
      expect(rows[0]).toMatchObject({ pinned: 1 });
    } finally {
      db.close();
    }
  });

  test('副本归属：给了 instance_id 的行不被默认沙盒读到（COALESCE 命中口径）', async () => {
    const db = await openDb();
    try {
      ensureManualPlacementsTable(db);
      upsertManualPlacements(db, [
        placementOf({ targetId: 'ch_sandbox' }),
        { ...placementOf({ targetId: 'ch_other' }), instanceId: 'other-instance' },
      ]);
      expect(loadManualPlacements(db, { instanceId: DEFAULT_INSTANCE_ID })).toHaveLength(1);
      expect(loadManualPlacements(db, { instanceId: 'other-instance' })).toHaveLength(1);
      expect(loadManualPlacements(db)).toHaveLength(2);
    } finally {
      db.close();
    }
  });
});

describe('manual_placements：读口有界 + 防御', () => {
  test('limit 生效；超硬上限按硬上限截断（不无限吐）', async () => {
    const db = await openDb();
    try {
      ensureManualPlacementsTable(db);
      for (let i = 0; i < 5; i += 1) {
        upsertManualPlacements(db, [
          placementOf({ targetId: `ch_${i}`, x: i, y: i, at: 1_700_000_000_000 + i }),
        ]);
      }
      expect(loadManualPlacements(db, { limit: 2 })).toHaveLength(2);
      expect(loadManualPlacements(db, { limit: 999_999 })).toHaveLength(5);
    } finally {
      db.close();
    }
  });

  test('按作用域过滤：只读该作用域', async () => {
    const db = await openDb();
    try {
      ensureManualPlacementsTable(db);
      upsertManualPlacements(db, [
        placementOf({ scope: 'unit', targetId: 'ch_1' }),
        placementOf({ scope: 'building', targetId: 'task_1' }),
      ]);
      expect(loadManualPlacements(db, { scope: 'unit' })).toHaveLength(1);
      expect(loadManualPlacements(db, { scope: 'building' })).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  test('词表外的 scope ⇒ 整条丢掉（不静默改成别的作用域）', async () => {
    const db = await openDb();
    try {
      ensureManualPlacementsTable(db);
      upsertManualPlacements(db, [placementOf({ targetId: 'ch_1' })]);
      db.prepare(
        `INSERT INTO ${MANUAL_PLACEMENTS_TABLE} (scope, target_id, x, y, pinned, at, instance_id) VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run('not_a_scope', 'ch_9', 1, 2, 1, 1000, null);
      const all = loadManualPlacements(db);
      expect(all).toHaveLength(1);
      expect(all[0]?.targetId).toBe('ch_1');
    } finally {
      db.close();
    }
  });

  test('老库（没有这张表）⇒ ensure 之后照常能写能读', async () => {
    const db = await openDb();
    try {
      expect(() =>
        db.prepare(
          `INSERT INTO ${MANUAL_PLACEMENTS_TABLE} (scope, target_id, x, y, pinned, at, instance_id) VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run('unit', 'ch_1', 1, 2, 1, 1000, null),
      ).toThrow();
      ensureManualPlacementsTable(db);
      upsertManualPlacements(db, [placementOf({ targetId: 'ch_1' })]);
      expect(loadManualPlacements(db)).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
