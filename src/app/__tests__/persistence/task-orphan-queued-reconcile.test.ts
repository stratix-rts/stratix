/**
 * service 开机恢复时的 **queued** 孤儿任务对账（task_255）。
 *
 * 幽灵排队任务（真机现象）：角色行已删 / 副本已删 ⇒ 永远不会有执行环来认领
 * ⇒ `stratix_task_list view=active` 长期返回这条 queued 行，
 * 而 `stratix_task_status` 对同一 id 回 task_not_found ⇒ 列表看得到、状态查不到。
 *
 * 口径（照 running 对账 task_243 的形状）：
 *   - 角色不存在 ⇒ 落既有 failed 终态（output 写明原因）；
 *   - 角色在但所属副本已不存在 ⇒ 落既有 failed 终态；
 *   - 角色与副本都在 ⇒ **一个不碰**；
 *   - 只认 queued：running / awaiting_approval / completed / failed / cancelled 一个不碰；
 *   - 幂等：第二次调用 reconciled = 0。
 *
 * 夹具：真 sql.js 内存库（同 task-orphan-reconcile.test.ts 的写法），不 mock 库。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import {
  ORPHAN_QUEUED_NO_CHARACTER_REASON,
  ORPHAN_QUEUED_NO_INSTANCE_REASON,
  reconcileOrphanQueuedTasks,
} from '../../services/persistence/instance-loader-node';
import {
  countTerminalTasks,
  ensureCharacterTasksTable,
  listTaskPage,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';

const NOW = 1_700_000_200_000;

/** 一条排队中的任务行（character_tasks 表）。 */
function task(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task-queued',
    characterId: 'char-gone',
    prompt: '把基地东侧的补给线修好',
    status: 'queued',
    output: '',
    createdAt: 1_700_000_000_000,
    startedAt: null,
    endedAt: null,
    ...patch,
  };
}

describe('character_tasks 孤儿 queued 启动对账（task_255）', () => {
  let root: string;
  let db: Database;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-orphan-queued-'));
    db = new Database(path.join(root, 'reconcile.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('角色不存在 ⇒ 落 failed（原因含角色 id、endedAt = now、归属原样保留）', () => {
    upsertTask(
      db,
      task({ id: 'task-198-live-a', characterId: 'char_task_198_live', instanceId: 'wsp_live_a' })
    );
    const logger = jest.fn();

    const result = reconcileOrphanQueuedTasks(db, {
      characterExists: () => false,
      now: () => NOW,
      logger,
    });

    expect(result.reconciled).toBe(1);
    expect(result.taskIds).toEqual(['task-198-live-a']);
    expect(result.reasons).toEqual([
      { taskId: 'task-198-live-a', reason: 'character_missing' },
    ]);

    const row = loadTaskById(db, 'task-198-live-a');
    expect(row?.status).toBe('failed');
    expect(row?.output).toContain('角色已不存在');
    expect(row?.output).toBe(
      `${ORPHAN_QUEUED_NO_CHARACTER_REASON}；对账时刻=${new Date(NOW).toISOString()}（角色 char_task_198_live）`
    );
    expect(row?.endedAt).toBe(NOW);
    // 未派发 ⇒ 没有开工时间，不伪造。
    expect(row?.startedAt).toBeNull();
    // 归属原样保留（落库不改写归属）。
    expect(row?.instanceId).toBe('wsp_live_a');

    expect(logger).toHaveBeenCalledTimes(1);
    expect(logger.mock.calls[0]?.[0]).toContain(
      '[orphan-queued-reconcile] 1 条排队任务已落 failed'
    );
  });

  test('角色存在但副本未登记 ⇒ 落 failed（原因含副本 id）', () => {
    upsertTask(
      db,
      task({ id: 'task-198-live-b', characterId: 'char-alive', instanceId: 'wsp_live_b' })
    );

    const result = reconcileOrphanQueuedTasks(db, {
      characterExists: (characterId) => characterId === 'char-alive',
      instanceExists: (instanceId) => instanceId === 'wsp_other',
      now: () => NOW,
    });

    expect(result.reconciled).toBe(1);
    expect(result.reasons).toEqual([
      { taskId: 'task-198-live-b', reason: 'instance_missing' },
    ]);

    const row = loadTaskById(db, 'task-198-live-b');
    expect(row?.status).toBe('failed');
    expect(row?.output).toContain('所属副本已不存在');
    expect(row?.output).toBe(
      `${ORPHAN_QUEUED_NO_INSTANCE_REASON}；对账时刻=${new Date(NOW).toISOString()}（副本 wsp_live_b）`
    );
    expect(row?.endedAt).toBe(NOW);
    expect(row?.instanceId).toBe('wsp_live_b');
  });

  test('角色存在 + instance_id 为 NULL ⇒ 仍是 queued（一个不碰）', () => {
    upsertTask(db, task({ id: 'task-old-row', characterId: 'char-alive' }));

    const result = reconcileOrphanQueuedTasks(db, {
      characterExists: () => true,
      instanceExists: () => false,
      now: () => NOW,
    });

    expect(result.reconciled).toBe(0);
    expect(result.reasons).toEqual([]);
    const row = loadTaskById(db, 'task-old-row');
    expect(row?.status).toBe('queued');
    expect(row?.output).toBe('');
    expect(row?.endedAt).toBeNull();
    expect(row?.instanceId).toBeUndefined();
  });

  test('角色存在 + instance_id = 默认沙盒（显式）⇒ 仍是 queued（一个不碰）', () => {
    upsertTask(
      db,
      task({ id: 'task-sandbox-row', characterId: 'char-alive', instanceId: DEFAULT_INSTANCE_ID })
    );

    const result = reconcileOrphanQueuedTasks(db, {
      characterExists: () => true,
      instanceExists: () => false,
      now: () => NOW,
    });

    expect(result.reconciled).toBe(0);
    const row = loadTaskById(db, 'task-sandbox-row');
    expect(row?.status).toBe('queued');
    expect(row?.endedAt).toBeNull();
  });

  test('角色不存在但状态不是 queued 的行 ⇒ 一个不碰', () => {
    const rows: Array<[string, PersistedTaskRecord['status']]> = [
      ['task-running', 'running'],
      ['task-awaiting', 'awaiting_approval'],
      ['task-done', 'completed'],
      ['task-failed', 'failed'],
      ['task-cancelled', 'cancelled'],
    ];
    for (const [id, status] of rows) {
      upsertTask(
        db,
        task({
          id,
          status,
          output: status === 'failed' ? '原来就失败了' : '原有输出',
          startedAt: 1_700_000_000_100,
          endedAt: status === 'running' || status === 'awaiting_approval' ? null : 1_700_000_000_900,
        })
      );
    }

    const result = reconcileOrphanQueuedTasks(db, {
      characterExists: () => false,
      now: () => NOW,
    });

    expect(result.reconciled).toBe(0);
    expect(result.taskIds).toEqual([]);
    for (const [id, status] of rows) {
      const row = loadTaskById(db, id);
      expect(row?.status).toBe(status);
      expect(row?.endedAt).not.toBe(NOW);
    }
    expect(loadTaskById(db, 'task-failed')?.output).toBe('原来就失败了');
  });

  test('幂等：第二次调用 reconciled = 0', () => {
    upsertTask(db, task({ id: 'task-198-live-a', instanceId: 'wsp_live_a' }));

    const first = reconcileOrphanQueuedTasks(db, {
      characterExists: () => false,
      now: () => NOW,
    });
    expect(first.reconciled).toBe(1);

    const second = reconcileOrphanQueuedTasks(db, {
      characterExists: () => false,
      now: () => NOW + 5_000,
    });
    expect(second.reconciled).toBe(0);
    expect(second.taskIds).toEqual([]);
    expect(second.reasons).toEqual([]);
    // 终态时间不被第二次调用改写。
    expect(loadTaskById(db, 'task-198-live-a')?.endedAt).toBe(NOW);
  });

  test('读口一致：对账后 active 视图不再含这些 id，failed 视图含它们与原因', () => {
    upsertTask(db, task({ id: 'task-198-live-a', instanceId: 'wsp_live_a' }));
    upsertTask(
      db,
      task({ id: 'task-198-live-b', characterId: 'char-alive', instanceId: 'wsp_live_b' })
    );
    // 一条健康的排队任务（角色在、副本在）⇒ 必须还在 active 视图里。
    upsertTask(
      db,
      task({ id: 'task-healthy', characterId: 'char-alive', instanceId: 'wsp_other' })
    );

    reconcileOrphanQueuedTasks(db, {
      characterExists: (characterId) => characterId === 'char-alive',
      instanceExists: (instanceId) => instanceId === 'wsp_other',
      now: () => NOW,
    });

    const active = listTaskPage(db, { view: 'active' }).tasks.map((row) => row.id);
    expect(active).not.toContain('task-198-live-a');
    expect(active).not.toContain('task-198-live-b');
    expect(active).toContain('task-healthy');

    const failed = listTaskPage(db, { view: 'failed' }).tasks;
    const failedById = new Map(failed.map((row) => [row.id, row]));
    expect(failedById.get('task-198-live-a')?.output).toContain('角色已不存在');
    expect(failedById.get('task-198-live-b')?.output).toContain('所属副本已不存在');
    expect(failedById.get('task-198-live-a')?.endedAt).toBe(NOW);
    expect(failedById.get('task-198-live-b')?.endedAt).toBe(NOW);
  });

  // ===== 账本投影跟写（SAC FIX6 · L1-M1）：作废 queued 行的旁路写不再漏投影 =====

  test('syncLedger：作废 queued 行同调一次投影口，内容 = 落库的那一行；健康的行不碰', () => {
    upsertTask(db, task({ id: 'task-198-ghost', instanceId: 'wsp_live_a' })); // 角色没了 → 作废
    upsertTask(
      db,
      task({ id: 'task-198-healthy', characterId: 'char-alive', instanceId: 'wsp_other' })
    ); // 角色副本都在 → 不碰

    const synced: PersistedTaskRecord[] = [];
    const result = reconcileOrphanQueuedTasks(db, {
      characterExists: (characterId) => characterId === 'char-alive',
      instanceExists: (instanceId) => instanceId === 'wsp_other',
      now: () => NOW,
      syncLedger: (record) => synced.push(record),
    });

    expect(result.reconciled).toBe(1);
    expect(synced.map((record) => record.id)).toEqual(['task-198-ghost']);
    expect(synced[0]).toMatchObject({
      status: 'failed',
      output: expect.stringContaining(ORPHAN_QUEUED_NO_CHARACTER_REASON),
      endedAt: NOW,
    });
  });

  test('syncLedger 抛错不伤对账主路径：库行照落 failed，日志点名（fire-and-forget 纪律）', () => {
    upsertTask(db, task({ id: 'task-198-boom', instanceId: 'wsp_live_a' }));
    const lines: string[] = [];
    const result = reconcileOrphanQueuedTasks(db, {
      characterExists: () => false,
      now: () => NOW,
      syncLedger: () => {
        throw new Error('投影炸了');
      },
      logger: (line) => lines.push(line),
    });
    // 投影口炸了，对账照常完成：行已落 failed（投影是派生物，坏投影不拖垮主路径）。
    expect(result.reconciled).toBe(1);
    expect(loadTaskById(db, 'task-198-boom')?.status).toBe('failed');
    expect(lines.some((line) => line.includes('账本投影同步失败') && line.includes('task-198-boom')))
      .toBe(true);
  });
});

// ============================================================================
// 任务库的终态计数读口（task_281）
// ============================================================================

/**
 * 真机事故（2026-12-07）：轻引导的「老用户」判定数的是**世界态内存集合** ⇒ 重启后清零
 *   ⇒ 老用户被数成新用户（重启前 historyTasks=100，重启后 0）。
 * 本组把计数口钉在**持久层任务库**上：一条 SQL COUNT，终态口径 completed/failed/cancelled
 *   （与原来数的那份同口径 —— 变的只是「数哪一份」）。
 */
describe('character_tasks 终态计数读口（task_281）', () => {
  let root: string;
  let db: Database;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-task-count-'));
    db = new Database(path.join(root, 'count.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('不给副本 ⇒ 数全库终态；给副本 ⇒ 只数那一副本的（running 不算）', () => {
    // 本副本：3 条终态 + 1 条 running。
    upsertTask(db, task({
      id: 'task-count-done', status: 'completed', output: '好了', endedAt: NOW, instanceId: 'wsp_live_a',
    }));
    upsertTask(db, task({
      id: 'task-count-failed', status: 'failed', output: '炸了', endedAt: NOW, instanceId: 'wsp_live_a',
    }));
    upsertTask(db, task({
      id: 'task-count-cancelled', status: 'cancelled', output: '不干了', endedAt: NOW, instanceId: 'wsp_live_a',
    }));
    upsertTask(db, task({
      id: 'task-count-running', status: 'running', output: '', startedAt: NOW, endedAt: null, instanceId: 'wsp_live_a',
    }));
    // 另一个副本：2 条终态。
    upsertTask(db, task({
      id: 'task-count-other-1', status: 'completed', output: '好了', endedAt: NOW, instanceId: 'wsp_other',
    }));
    upsertTask(db, task({
      id: 'task-count-other-2', status: 'failed', output: '炸了', endedAt: NOW, instanceId: 'wsp_other',
    }));

    // 不给副本 = 与 listTaskPage 的默认口径相同（不过滤）⇒ 全库 5 条终态。
    expect(countTerminalTasks(db)).toBe(5);
    // 给了副本 ⇒ 只数那一副本的（COALESCE 命中口径）。
    expect(countTerminalTasks(db, { instanceId: 'wsp_live_a' })).toBe(3);
    expect(countTerminalTasks(db, { instanceId: 'wsp_other' })).toBe(2);
  });
});
