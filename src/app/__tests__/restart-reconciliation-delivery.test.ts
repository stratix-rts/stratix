import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { taskFailureCode } from '@stratix-rts/task-engine';

import { Database } from '@/stratix-database/sqlite-adapter';

import { createStore } from '../../core/store';
import {
  reconcileOrphanedTasks,
  reconcileOrphanQueuedTasks,
  RESTART_RESUME_TASK_META_KEY,
  RESTART_RESUME_WINDOW_MS,
} from '../services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../services/task-result-node';

const NOW = Date.UTC(2026, 11, 13, 8, 30, 0);

function task(
  id: string,
  status: PersistedTaskRecord['status'],
  patch: Partial<PersistedTaskRecord> = {},
): PersistedTaskRecord {
  return {
    id,
    characterId: 'ch-alive',
    prompt: `执行任务 ${id}`,
    status,
    output: '',
    createdAt: NOW - 10_000,
    startedAt: status === 'running' ? NOW - 5_000 : null,
    endedAt: null,
    ...patch,
  };
}

describe('跨重启对账分流与死因信封', () => {
  let root: string;
  let db: Database;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-restart-delivery-'));
    db = new Database(path.join(root, 'tasks.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('running 与 queued 行分流：可续接交还既有泵，不可续接转 failed 并写清死因', async () => {
    upsertTask(db, task('running-resume', 'running', { sessionId: 'session-resume' }));
    upsertTask(db, task('running-dead', 'running', { sessionId: null }));
    upsertTask(db, task('running-expired', 'running', { sessionId: 'session-running-expired' }));
    upsertTask(db, task('queued-live', 'queued'));
    upsertTask(db, task('queued-dead', 'queued', { characterId: 'ch-missing' }));
    upsertTask(db, task('queued-expired', 'queued', { sessionId: 'session-expired' }));
    db.prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?').run(
      JSON.stringify({
        [RESTART_RESUME_TASK_META_KEY]: {
          sessionId: 'session-running-expired',
          interruptedAt: NOW - RESTART_RESUME_WINDOW_MS - 1,
        },
      }),
      'running-expired',
    );
    db.prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?').run(
      JSON.stringify({
        [RESTART_RESUME_TASK_META_KEY]: {
          sessionId: 'session-expired',
          interruptedAt: NOW - RESTART_RESUME_WINDOW_MS - 1,
        },
      }),
      'queued-expired',
    );
    const handedOff: string[] = [];

    const running = await reconcileOrphanedTasks(db, {
      now: () => NOW,
      onTaskRequeued: (record) => {
        handedOff.push(record.id);
      },
    });
    const queued = reconcileOrphanQueuedTasks(db, {
      characterExists: (characterId) => characterId === 'ch-alive',
      instanceExists: () => true,
      now: () => NOW,
    });

    expect(running.requeuedTaskIds).toEqual(['running-resume']);
    expect(running.taskIds).toEqual(expect.arrayContaining(['running-dead', 'running-expired']));
    expect(handedOff).toEqual(['running-resume']);
    expect(loadTaskById(db, 'running-resume')).toMatchObject({
      status: 'queued',
      sessionId: 'session-resume',
      endedAt: null,
    });
    expect(loadTaskById(db, 'queued-live')).toMatchObject({ status: 'queued', endedAt: null });

    const runningDead = loadTaskById(db, 'running-dead');
    expect(runningDead).toMatchObject({ status: 'failed', endedAt: NOW });
    expect(runningDead?.output).toMatch(/^重启对账判死：/);
    expect(runningDead?.output).toContain(new Date(NOW).toISOString());
    expect(runningDead?.output).toContain('session 缺');
    expect(taskFailureCode({ status: 'failed', output: runningDead?.output ?? '' }))
      .toBe('reconciled_after_restart');

    expect(queued.taskIds).toEqual(expect.arrayContaining(['queued-dead', 'queued-expired']));
    expect(queued.reasons).toEqual(expect.arrayContaining([
      { taskId: 'queued-dead', reason: 'character_missing' },
      { taskId: 'queued-expired', reason: 'restart_unresumable' },
    ]));
    for (const id of ['queued-dead', 'queued-expired']) {
      const record = loadTaskById(db, id);
      expect(record).toMatchObject({ status: 'failed', endedAt: NOW });
      expect(record?.output).toContain(new Date(NOW).toISOString());
      expect(taskFailureCode({ status: 'failed', output: record?.output ?? '' }))
        .toBe('reconciled_after_restart');
    }
    expect(loadTaskById(db, 'queued-expired')?.output).toContain('超过续接窗口');
    expect(loadTaskById(db, 'running-expired')).toMatchObject({ status: 'failed', endedAt: NOW });
    expect(loadTaskById(db, 'running-expired')?.output).toContain('超过续接窗口');
  });

  test('无续接标记且超窗的 queued 行：角色副本都在也落 failed（死因写明缺标记）', () => {
    // 真机幽灵形状（task_1797235640313_48）：拉取式排队单、默认沙盒、无 restartResume 标记、
    //   入队时刻远超续接窗口 ⇒ 开机泵永远不接、旧口径无条件放行 ⇒ 滞留成幽灵。
    upsertTask(
      db,
      task('queued-stale-no-marker', 'queued', {
        characterId: 'pool:unclaimed',
        source: 'pull',
        createdAt: NOW - RESTART_RESUME_WINDOW_MS - 1,
      })
    );
    // 对照组：窗内无标记的新派单照旧放行（它走自己的执行环）。
    upsertTask(db, task('queued-fresh-no-marker', 'queued'));

    const queued = reconcileOrphanQueuedTasks(db, {
      characterExists: (characterId) => characterId === 'ch-alive',
      instanceExists: () => true,
      now: () => NOW,
    });

    expect(queued.reconciled).toBe(1);
    expect(queued.reasons).toEqual([
      { taskId: 'queued-stale-no-marker', reason: 'restart_unresumable' },
    ]);
    const record = loadTaskById(db, 'queued-stale-no-marker');
    expect(record).toMatchObject({ status: 'failed', endedAt: NOW });
    expect(record?.output).toContain(new Date(NOW).toISOString());
    expect(record?.output).toContain('排队行缺续接标记且超过续接窗口');
    expect(taskFailureCode({ status: 'failed', output: record?.output ?? '' }))
      .toBe('reconciled_after_restart');
    expect(loadTaskById(db, 'queued-fresh-no-marker')).toMatchObject({
      status: 'queued',
      endedAt: null,
    });
  });

  test('死亡任务结果信封携带类型化 failureCode 与一行死因摘要', async () => {
    upsertTask(db, task('running-dead', 'running', { sessionId: null }));
    await reconcileOrphanedTasks(db, { now: () => NOW });
    const persisted = loadTaskById(db, 'running-dead');
    const results = createNodeTaskResultService({ db, dataDir: root, store: createStore() });

    const envelope = await results.get('running-dead');

    expect(envelope).toMatchObject({
      taskId: 'running-dead',
      status: 'failed',
      failureCode: 'reconciled_after_restart',
      reason: persisted?.output,
      endedAt: NOW,
    });
    expect(envelope?.reason).toContain('session 缺');
    expect(envelope?.reason).not.toContain('\n');
  });

  test.each([
    ['CLI 触发上游限流：配额耗尽', 'rate_limited'],
    ['执行超时：超过任务时限', 'timeout'],
    ['墙钟超时：合同 3600s，实际存活 3600s', 'wall_clock_timeout'],
    ['CLI 异常退出：exitCode=1', 'nonzero_exit'],
  ])('其它 worker 死因同样进入结果信封：%s', async (output, failureCode) => {
    upsertTask(db, task('worker-dead', 'failed', { output, endedAt: NOW }));
    const results = createNodeTaskResultService({ db, dataDir: root, store: createStore() });

    await expect(results.get('worker-dead')).resolves.toMatchObject({
      status: 'failed',
      failureCode,
      reason: output,
    });
  });
});
