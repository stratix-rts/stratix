/**
 * 单测：角色任务 DAO（app/services/persistence/task-record-dao.ts，task_037）。
 *
 * 驱动说明：与 chat-history-dao.test.ts 同一策略 —— 用**真实的 sql.js 适配器**（生产同款）
 * 开临时文件库；DAO 的全部职责就是"建表 + 参数绑定 + 行映射"，mock 掉连接等于把它一起 mock 掉了。
 * 重开一次文件验证**落盘持久化**与旧库升级路径（character_tasks 在 agent 平台的 tasks 表旁自立门户）。
 * @since v3.24（task_048）追加 artifacts 列的往返 / 相位覆盖 / v5 老表（无该列）ALTER ADD 迁移。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import {
  aggregateTaskStatusCounts,
  ensureCharacterTasksTable,
  loadInFlightTasks,
  loadRecentTasks,
  loadRecentTerminalTasks,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';

function record(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task_1',
    characterId: 'ch-1',
    prompt: '侦察北门',
    status: 'queued',
    output: '',
    createdAt: 1700000000000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

describe('task-record-dao（真实 sql.js 适配器）', () => {
  let dbPath: string;
  let db: Database;

  beforeEach(async () => {
    dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-task-record-')), 'tasks.sqlite');
    db = new Database(dbPath);
    await db.initialize();
    ensureCharacterTasksTable(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
  });

  describe('upsert + load 全字段往返', () => {
    it('queued → running → completed 三段相位推进：同 id 覆盖，终态行带全文与时间戳', () => {
      upsertTask(db, record({ driver: 'xunji:main' }));
      upsertTask(db, record({ status: 'running', startedAt: 1700000001000 }));
      upsertTask(
        db,
        record({
          status: 'completed',
          output: '北门无敌情，一切正常。',
          startedAt: 1700000001000,
          endedAt: 1700000010000,
          missionId: 'mission-1',
        })
      );

      expect(loadRecentTasks(db, 'ch-1')).toEqual([
        {
          id: 'task_1',
          characterId: 'ch-1',
          prompt: '侦察北门',
          status: 'completed',
          output: '北门无敌情，一切正常。',
          createdAt: 1700000000000,
          startedAt: 1700000001000,
          endedAt: 1700000010000,
          missionId: 'mission-1',
          driver: 'xunji:main',
          timeoutMs: 600_000,
        },
      ]);
    });

    it('failed 直达行（queued 守门拦截）：startedAt 保持 null', () => {
      upsertTask(db, record({ status: 'failed', output: '该 CLI 未安装，任务无法执行', endedAt: 1700000000500 }));
      const row = loadRecentTasks(db, 'ch-1')[0];
      expect(row.status).toBe('failed');
      expect(row.startedAt).toBeNull();
      expect(row.endedAt).toBe(1700000000500);
    });
  });

  describe('窗口与排序', () => {
    it('按角色隔离；最近 N 条（尾部窗口）按时间正序返回', () => {
      for (let i = 1; i <= 5; i += 1) {
        upsertTask(db, record({ id: `task_${i}`, createdAt: 1700000000000 + i }));
      }
      upsertTask(db, record({ id: 'task_other', characterId: 'ch-2', createdAt: 1700000000099 }));

      expect(loadRecentTasks(db, 'ch-1', 3).map((r) => r.id)).toEqual(['task_3', 'task_4', 'task_5']);
      expect(loadRecentTasks(db, 'ch-1').map((r) => r.id)).toHaveLength(5); // 缺省窗口 20
      expect(loadRecentTasks(db, 'ghost')).toEqual([]);
    });
  });

  describe('落盘持久化', () => {
    it('close 前显式 save → 重开文件库数据还在（真落盘，不是内存错觉）', async () => {
      upsertTask(db, record({ status: 'completed', output: '全文输出' }));
      await db.save();
      db.close();

      const reopened = new Database(dbPath);
      await reopened.initialize();
      ensureCharacterTasksTable(reopened); // IF NOT EXISTS 幂等：已存在的表不动
      const rows = loadRecentTasks(reopened, 'ch-1');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'completed', output: '全文输出' });
      reopened.close();
    });
  });

  describe('与 agent 平台的 tasks 表共存（命名隔离）', () => {
    it('旁边有一张 v1 形状的 tasks 表（task_id 主键）也不冲突：各写各的', () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tasks (
          task_id TEXT PRIMARY KEY,
          zone_id TEXT NOT NULL,
          name TEXT NOT NULL
        )
      `);
      db.prepare('INSERT INTO tasks (task_id, zone_id, name) VALUES (?, ?, ?)').run('t-agent', 'zone-1', '平台任务');

      upsertTask(db, record());
      expect(loadRecentTasks(db, 'ch-1')).toHaveLength(1);
      const agentRows = db.prepare('SELECT task_id FROM tasks').all() as Array<{ task_id: string }>;
      expect(agentRows).toEqual([{ task_id: 't-agent' }]);
    });
  });

  // ============================================================================
  // 五态词表与旧表迁移（@since v3.23，task_047）
  // ============================================================================

  describe('cancelled 相位往返（五态 CHECK）', () => {
    it('queued → cancelled：占位文案入行，startedAt 保持 null（没跑过）', () => {
      upsertTask(db, record());
      upsertTask(
        db,
        record({ status: 'cancelled', output: '任务在排队时被取消', endedAt: 1700000000500 })
      );
      const row = loadRecentTasks(db, 'ch-1')[0];
      expect(row.status).toBe('cancelled');
      expect(row.startedAt).toBeNull();
      expect(row.endedAt).toBe(1700000000500);
      expect(row.output).toBe('任务在排队时被取消');
    });
  });

  describe('四态老表迁移（SQLite CHECK 不可 ALTER → 重建表）', () => {
    /** 手工建一张 v4 形状的四态表并插两行老数据。 */
    function seedLegacyFourStatusTable(target: Database): void {
      target.exec(`
        CREATE TABLE character_tasks (
          id TEXT PRIMARY KEY,
          character_id TEXT NOT NULL,
          prompt TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
          output TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          started_at INTEGER,
          ended_at INTEGER
        )
      `);
      target
        .prepare(
          'INSERT INTO character_tasks (id, character_id, prompt, status, output, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run('task_old_1', 'ch-1', '老任务', 'completed', '老结果', 1700000000000);
      target
        .prepare(
          'INSERT INTO character_tasks (id, character_id, prompt, status, output, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run('task_old_2', 'ch-1', '排队中的老任务', 'queued', '', 1700000000001);
    }

    it('老表重建：老数据零丢失、新 cancelled 可写入、临时表不留残骸、幂等可重跑', async () => {
      // 用独立文件库（当前 db 的表已是五态，重开一个空白库模拟老库）
      const legacyPath = path.join(path.dirname(dbPath), 'legacy.sqlite');
      const legacy = new Database(legacyPath);
      try {
        await legacy.initialize();
        seedLegacyFourStatusTable(legacy);

        // DAO 就位 → 迁移自动发生
        ensureCharacterTasksTable(legacy);

        // 老数据还在（全字段搬运）
        const rows = loadRecentTasks(legacy, 'ch-1');
        expect(rows.map((r) => r.id)).toEqual(['task_old_1', 'task_old_2']);
        expect(rows[0]).toMatchObject({ status: 'completed', output: '老结果' });

        // cancelled 能写入（新 CHECK 五态生效；窗口取最新一条 = createdAt 最大的 task_new）
        upsertTask(
          legacy,
          record({
            id: 'task_new',
            status: 'cancelled',
            output: '任务在排队时被取消',
            endedAt: 1,
            createdAt: 1700000009999,
          })
        );
        expect(loadRecentTasks(legacy, 'ch-1', 1)[0]).toMatchObject({ id: 'task_new', status: 'cancelled' });

        // 临时表不留残骸；幂等重跑不再重建（DDL 不变即可，重跑不抛）
        const tables = legacy.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{
          name: string;
        }>;
        expect(tables.some((t) => t.name === 'character_tasks_v5')).toBe(false);
        expect(() => ensureCharacterTasksTable(legacy)).not.toThrow();
      } finally {
        legacy.close();
      }
    });
  });
  // ============================================================================
  // artifacts 列（@since v3.24，task_048）
  // ============================================================================

  describe('artifacts 列往返与相位覆盖', () => {
    const artifactsJson = JSON.stringify({
      files: [{ path: 'src/a.ts', added: 3, removed: 1 }],
      summary: '已完成修改。',
    });

    it('completed 带成果物 JSON → 全文往返；queued/running 快照（缺省）落空串不占行', () => {
      upsertTask(db, record());
      upsertTask(db, record({ status: 'running', startedAt: 1700000001000 }));
      upsertTask(
        db,
        record({
          status: 'completed',
          output: '全文输出',
          startedAt: 1700000001000,
          endedAt: 1700000010000,
          artifacts: artifactsJson,
        })
      );
      const row = loadRecentTasks(db, 'ch-1')[0];
      expect(row.artifacts).toBe(artifactsJson);
    });

    it('同 id 相位推进的 upsert 覆盖 artifacts（ON CONFLICT 全字段覆盖语义）', () => {
      upsertTask(db, record({ status: 'completed', output: 'v1', endedAt: 1, artifacts: artifactsJson }));
      upsertTask(db, record({ status: 'completed', output: 'v2', endedAt: 2 }));
      expect(loadRecentTasks(db, 'ch-1')[0]).toMatchObject({ output: 'v2', artifacts: undefined });
    });

    it('读侧宽容：列里的空串归一为 undefined（消费方口径：undefined = 无成果物）', () => {
      upsertTask(db, record({ status: 'completed', output: 'x', endedAt: 1 }));
      expect(loadRecentTasks(db, 'ch-1')[0].artifacts).toBeUndefined();
    });
  });

  describe('v5 老表迁移（无 artifacts 列 → ALTER ADD）', () => {
    /** 手工建一张 v5 形状的五态表（有 cancelled、无 artifacts 列）并插老数据。 */
    function seedLegacyFiveStatusTable(target: Database): void {
      target.exec(`
        CREATE TABLE character_tasks (
          id TEXT PRIMARY KEY,
          character_id TEXT NOT NULL,
          prompt TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
          output TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          started_at INTEGER,
          ended_at INTEGER
        )
      `);
      target
        .prepare(
          'INSERT INTO character_tasks (id, character_id, prompt, status, output, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run('task_v5', 'ch-1', '老任务', 'completed', '老结果', 1700000000000);
    }

    it('v5 老表：ensure 后列补齐、老数据零丢失、老行 artifacts 为 undefined、新行可写', async () => {
      const legacyPath = path.join(path.dirname(dbPath), 'legacy-v5.sqlite');
      const legacy = new Database(legacyPath);
      try {
        await legacy.initialize();
        seedLegacyFiveStatusTable(legacy);

        ensureCharacterTasksTable(legacy); // → ALTER ADD artifacts

        // 老数据还在，老行没有成果物（undefined，不是 null 不是空串）
        const rows = loadRecentTasks(legacy, 'ch-1');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: 'task_v5', output: '老结果', artifacts: undefined });

        // 新行可写可读（列已就位）
        const newArtifacts = JSON.stringify({ files: [{ path: 'n.ts' }], summary: '' });
        upsertTask(
          legacy,
          record({
            id: 'task_new',
            status: 'completed',
            output: '新结果',
            endedAt: 1,
            createdAt: 1700000009999,
            artifacts: newArtifacts,
          })
        );
        expect(loadRecentTasks(legacy, 'ch-1', 1)[0].artifacts).toBe(newArtifacts);

        // 幂等：已有列再 ensure 不抛不重建
        expect(() => ensureCharacterTasksTable(legacy)).not.toThrow();
      } finally {
        legacy.close();
      }
    });
  });

  // ============ task_050：按角色×状态聚合（GROUP BY character_id, status） ============

  describe('aggregateTaskStatusCounts', () => {
    it('按角色×状态分组计数；AVG(ended−started) 剔除缺时间戳的行；无耗时样本 → null', () => {
      // ch-1：三条 completed（10s / 30s / 缺 ended 不入均值 → 均值 20s）+ 一条 failed + 一条 queued
      upsertTask(db, record({ id: 'a1', status: 'completed', startedAt: 1000, endedAt: 11000 }));
      upsertTask(db, record({ id: 'a2', status: 'completed', startedAt: 2000, endedAt: 32000 }));
      upsertTask(db, record({ id: 'a3', status: 'completed', startedAt: 5000, endedAt: null }));
      upsertTask(db, record({ id: 'a4', status: 'failed', startedAt: 9000, endedAt: 14000 }));
      upsertTask(db, record({ id: 'a5', status: 'queued' }));
      // ch-2：一条 running（未收尾 → 耗时列 null）
      upsertTask(db, record({ id: 'b1', characterId: 'ch-2', status: 'running', startedAt: 7000 }));

      const rows = aggregateTaskStatusCounts(db);
      // 四组：(ch-1,completed)(ch-1,failed)(ch-1,queued)(ch-2,running) —— 分组即真相，顺序不约定
      expect(rows).toHaveLength(4);
      const at = (characterId: string, status: string) =>
        rows.find((row) => row.characterId === characterId && row.status === status)!;

      expect(at('ch-1', 'completed')).toEqual({ characterId: 'ch-1', status: 'completed', count: 3, avgDurationMs: 20000 });
      expect(at('ch-1', 'failed')).toEqual({ characterId: 'ch-1', status: 'failed', count: 1, avgDurationMs: 5000 });
      expect(at('ch-1', 'queued')).toEqual({ characterId: 'ch-1', status: 'queued', count: 1, avgDurationMs: null });
      expect(at('ch-2', 'running')).toEqual({ characterId: 'ch-2', status: 'running', count: 1, avgDurationMs: null });
    });

    it('空表 → 空数组（调用方按「无历史」处理，不退全 0）', () => {
      expect(aggregateTaskStatusCounts(db)).toEqual([]);
    });
  });

  // ============================================================================
  // 副本装载读口：在办 / 终态（task_1796769725970_1 —— 装载「在办优先 + 历史公平」的数据源）
  // ============================================================================

  describe('loadInFlightTasks / loadRecentTerminalTasks（副本装载读口）', () => {
    /** 六种状态各一行（created_at 依次 +1..+6）—— 两个读口各认各的状态词表。 */
    function seedAllStatuses(): void {
      const at = record().createdAt;
      upsertTask(db, record({ id: 's-running', status: 'running', createdAt: at + 1, startedAt: at + 1 }));
      upsertTask(db, record({ id: 's-completed', status: 'completed', createdAt: at + 2, endedAt: at + 9 }));
      upsertTask(db, record({ id: 's-queued', status: 'queued', createdAt: at + 3 }));
      upsertTask(db, record({ id: 's-failed', status: 'failed', createdAt: at + 4, endedAt: at + 9 }));
      upsertTask(
        db,
        record({ id: 's-awaiting', status: 'awaiting_approval', createdAt: at + 5, plan: '计划全文' })
      );
      upsertTask(db, record({ id: 's-cancelled', status: 'cancelled', createdAt: at + 6, endedAt: at + 9 }));
    }

    it('loadInFlightTasks：只回 queued / running / awaiting_approval，created_at 升序（同刻按 id 升序），limit 封顶', () => {
      seedAllStatuses();
      const at = record().createdAt;
      // 同刻两条（先插 b 再插 a）：证明顺序不是插入顺序。
      upsertTask(db, record({ id: 'tie-b', status: 'queued', createdAt: at + 7 }));
      upsertTask(db, record({ id: 'tie-a', status: 'queued', createdAt: at + 7 }));

      expect(loadInFlightTasks(db).map((r) => r.id)).toEqual([
        's-running',
        's-queued',
        's-awaiting',
        'tie-a',
        'tie-b',
      ]);
      expect(loadInFlightTasks(db, { limit: 2 }).map((r) => r.id)).toEqual(['s-running', 's-queued']);
      expect(loadInFlightTasks(db, { limit: 0 })).toEqual([]);
      // 名册过滤：空名册 / 名册外角色 ⇒ 不读；带上所在角色 ⇒ 读得到。
      expect(loadInFlightTasks(db, { characterIds: [] })).toEqual([]);
      expect(loadInFlightTasks(db, { characterIds: ['ch-gone'] })).toEqual([]);
      expect(loadInFlightTasks(db, { characterIds: ['ch-1'] }).map((r) => r.id)).toEqual([
        's-running',
        's-queued',
        's-awaiting',
        'tie-a',
        'tie-b',
      ]);
      // 行映射与其它读口同一份：running 带开工时间、awaiting_approval 带计划全文。
      expect(loadInFlightTasks(db)[0]).toMatchObject({
        id: 's-running',
        startedAt: at + 1,
        endedAt: null,
      });
      expect(loadInFlightTasks(db).find((r) => r.id === 's-awaiting')?.plan).toBe('计划全文');
    });

    it('loadRecentTerminalTasks：只回 completed / failed / cancelled，created_at 降序（同刻按 id 降序），limit 封顶', () => {
      seedAllStatuses();
      const at = record().createdAt;
      // 同刻两条（先插 d 再插 c）：降序窗口里 id 大的在前 —— 与 loadRecentTasks 的尾部窗口取同一批成员。
      upsertTask(db, record({ id: 'tie-d', status: 'failed', createdAt: at + 8, endedAt: at + 9 }));
      upsertTask(db, record({ id: 'tie-c', status: 'completed', createdAt: at + 8, endedAt: at + 9 }));

      expect(loadRecentTerminalTasks(db).map((r) => r.id)).toEqual([
        'tie-d',
        'tie-c',
        's-cancelled',
        's-failed',
        's-completed',
      ]);
      expect(loadRecentTerminalTasks(db, { limit: 2 }).map((r) => r.id)).toEqual(['tie-d', 'tie-c']);
      expect(loadRecentTerminalTasks(db, { limit: 0 })).toEqual([]);
    });

    it('副本过滤照 instanceScopeWhere：别的副本的行不串；默认沙盒按既有口径命中 instance_id IS NULL 的旧行', () => {
      const at = record().createdAt;
      // 另一副本：一条在办 + 一条终态。
      upsertTask(db, record({ id: 'x-queued', status: 'queued', createdAt: at + 1, instanceId: 'wsp_other' }));
      upsertTask(
        db,
        record({ id: 'x-done', status: 'completed', createdAt: at + 1, endedAt: at + 1, instanceId: 'wsp_other' })
      );
      // 旧行（instance_id IS NULL）：一条在办 + 一条终态。
      upsertTask(db, record({ id: 'n-queued', status: 'queued', createdAt: at + 2 }));
      upsertTask(db, record({ id: 'n-done', status: 'completed', createdAt: at + 2, endedAt: at + 2 }));
      // 显式标了默认沙盒的行。
      upsertTask(
        db,
        record({
          id: 's-queued',
          status: 'awaiting_approval',
          createdAt: at + 3,
          instanceId: DEFAULT_INSTANCE_ID,
        })
      );
      upsertTask(
        db,
        record({
          id: 's-done',
          status: 'failed',
          createdAt: at + 3,
          endedAt: at + 3,
          instanceId: DEFAULT_INSTANCE_ID,
        })
      );

      // 在办读口：别的副本只读到自己的；默认沙盒 = 旧行 + 显式沙盒行。
      expect(loadInFlightTasks(db, { instanceId: 'wsp_other' }).map((r) => r.id)).toEqual(['x-queued']);
      expect(loadInFlightTasks(db, { instanceId: DEFAULT_INSTANCE_ID }).map((r) => r.id)).toEqual([
        'n-queued',
        's-queued',
      ]);
      // 不给副本 = 不过滤（InstanceReadOptions 的既有缺省口径）。
      expect(loadInFlightTasks(db).map((r) => r.id)).toEqual(['x-queued', 'n-queued', 's-queued']);

      // 终态读口：同一口径。
      expect(loadRecentTerminalTasks(db, { instanceId: 'wsp_other' }).map((r) => r.id)).toEqual([
        'x-done',
      ]);
      expect(loadRecentTerminalTasks(db, { instanceId: DEFAULT_INSTANCE_ID }).map((r) => r.id)).toEqual([
        's-done',
        'n-done',
      ]);
      expect(loadRecentTerminalTasks(db).map((r) => r.id)).toEqual(['s-done', 'n-done', 'x-done']);
    });

    it('loadRecentTerminalTasks：excludeIds 剔除后条数与顺序仍确定（被剔除的名额由更旧的行补上）；characterIds 只读名册内角色', () => {
      const at = record().createdAt;
      for (let k = 1; k <= 5; k += 1) {
        upsertTask(
          db,
          record({
            id: `h-${k}`,
            characterId: k <= 3 ? 'ch-1' : 'ch-2',
            status: 'completed',
            createdAt: at + k,
            endedAt: at + k,
          })
        );
      }

      // 剔除最新的 ⇒ 名额由第 4 新的补上，仍是 3 条。
      expect(loadRecentTerminalTasks(db, { limit: 3, excludeIds: ['h-5'] }).map((r) => r.id)).toEqual([
        'h-4',
        'h-3',
        'h-2',
      ]);
      // 被剔除的行本来就不在取数窗口内 ⇒ 结果不受影响，仍是 3 条。
      expect(loadRecentTerminalTasks(db, { limit: 3, excludeIds: ['h-1'] }).map((r) => r.id)).toEqual([
        'h-5',
        'h-4',
        'h-3',
      ]);
      // 重复 id 不影响结果。
      expect(
        loadRecentTerminalTasks(db, { limit: 3, excludeIds: ['h-5', 'h-5'] }).map((r) => r.id)
      ).toEqual(['h-4', 'h-3', 'h-2']);
      // 剔除后不够 ⇒ 有多少回多少；全剔除 ⇒ 空。
      expect(
        loadRecentTerminalTasks(db, { limit: 3, excludeIds: ['h-1', 'h-2', 'h-3', 'h-4'] }).map((r) => r.id)
      ).toEqual(['h-5']);
      expect(
        loadRecentTerminalTasks(db, { limit: 3, excludeIds: ['h-1', 'h-2', 'h-3', 'h-4', 'h-5'] })
      ).toEqual([]);
      // characterIds：只读名册内角色的终态（缺省 = 不过滤；空名册 / 名册外 ⇒ 空）。
      expect(loadRecentTerminalTasks(db, { characterIds: ['ch-1'] }).map((r) => r.id)).toEqual([
        'h-3',
        'h-2',
        'h-1',
      ]);
      expect(loadRecentTerminalTasks(db, { characterIds: ['ch-2'], limit: 1 }).map((r) => r.id)).toEqual([
        'h-5',
      ]);
      expect(loadRecentTerminalTasks(db, { characterIds: ['ch-1', 'ch-2'] }).map((r) => r.id)).toEqual([
        'h-5',
        'h-4',
        'h-3',
        'h-2',
        'h-1',
      ]);
      expect(loadRecentTerminalTasks(db, { characterIds: ['ch-gone'] })).toEqual([]);
      expect(loadRecentTerminalTasks(db, { characterIds: [] })).toEqual([]);
    });

    it('读口零写入：两个读口调用前后表里的行逐条不变', () => {
      seedAllStatuses();
      const dump = () => db.prepare('SELECT * FROM character_tasks ORDER BY id').all();
      const before = dump();

      loadInFlightTasks(db, { instanceId: DEFAULT_INSTANCE_ID, limit: 3 });
      loadRecentTerminalTasks(db, { instanceId: DEFAULT_INSTANCE_ID, limit: 3, excludeIds: ['s-completed'] });

      expect(dump()).toEqual(before);
    });
  });
});
