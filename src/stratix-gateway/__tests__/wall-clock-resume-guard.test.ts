import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { RESTART_RESUME_TASK_META_KEY } from '../../app/services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../../app/services/persistence/task-record-dao';
import {
  createWallClockResumeHandoff,
  type WallClockHandoff,
} from '../service/boot';

const NOW = 1_700_000_100_000;

/** 造一条 running 行（原始起跑时间在 startedAt 上 —— 对账抹掉它之前唯一的存在处）。 */
function task(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task-overdue',
    characterId: 'ch-1',
    prompt: '重启前起跑的超时任务',
    status: 'running',
    output: '',
    createdAt: NOW - 2_000,
    startedAt: NOW - 1_000,
    endedAt: null,
    sessionId: 'session-overdue',
    timeoutMs: 1_800_000,
    ...patch,
  };
}

/**
 * 直接往 `task_meta` 列种 `restartResume` 标记（对账件写的就是这一列；DAO 的 upsert 读口
 * 不认这个键 ⇒ 种标必须用这条 SQL —— 与 instance-loader-node 的 updateTaskMeta 同口径）。
 */
function seedRestartResumeMarker(
  db: Database,
  taskId: string,
  marker: { sessionId: string; interruptedAt: number }
): void {
  db.prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?').run(
    JSON.stringify({ restartResume: marker }),
    taskId
  );
}

/** 对账交给交接层的形态：status 已转 queued、startedAt/endedAt 已被抹成 null。 */
function requeued(record: PersistedTaskRecord): PersistedTaskRecord {
  return { ...record, status: 'queued', startedAt: null, endedAt: null };
}

/** 直接读库里的 task_meta JSON（守卫清标记走的是 UPDATE task_meta = ? 这条旁路）。 */
function readTaskMeta(db: Database, taskId: string): Record<string, unknown> {
  const row = db
    .prepare('SELECT task_meta FROM character_tasks WHERE id = ?')
    .get(taskId) as { task_meta?: unknown } | undefined;
  if (typeof row?.task_meta !== 'string' || row.task_meta.length === 0) return {};
  const parsed: unknown = JSON.parse(row.task_meta);
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

describe('墙钟复核交接链（boot 开机堵口 · wall-clock-rebirth）', () => {
  let root: string;
  let db: Database;
  let logLines: string[] = [];
  let handedOffIds: string[] = [];

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-wall-clock-guard-'));
    db = new Database(path.join(root, 'tasks.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
    logLines = [];
    handedOffIds = [];
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /**
   * 装配守卫：基线在**装配这一拍**拍下（对账起跑前），交接那一拍的钟拨到 handoffNow。
   * why 能这样拆：基线的 startedAt 来自库行（与钟无关），复核的 elapsed 才走注入钟。
   */
  function makeGuard(handoffNow: number): WallClockHandoff {
    return createWallClockResumeHandoff({
      db,
      handoff: (record) => {
        handedOffIds.push(record.id);
      },
      logger: (line) => logLines.push(line),
      now: () => handoffNow,
    });
  }

  it('超墙钟的 running 行：不交接，落 failed + 清 restartResume 标记 + 日志留痕', () => {
    const record = task({ id: 'task-overdue', timeoutMs: 1_800_000 });
    upsertTask(db, record);
    seedRestartResumeMarker(db, record.id, {
      sessionId: 'session-overdue',
      interruptedAt: NOW,
    });

    // 基线拍在装配这一拍（NOW）；起跑 NOW-1000 + 墙钟 30 分钟 ⇒ NOW+1_799_000 到点。
    //   拨到 NOW+1_800_001 交接 = 已超墙钟 1ms。
    const guard = makeGuard(NOW + 1_800_001);
    guard(requeued(record));

    // ① 不交接（重生必僵挂）。
    expect(handedOffIds).toEqual([]);
    // ② 落既有 failed 终态（status / output / ended_at 按 excluded 覆盖）。
    const row = db
      .prepare('SELECT status, output, ended_at FROM character_tasks WHERE id = ?')
      .get(record.id) as { status: string; output: string; ended_at: number | null };
    expect(row.status).toBe('failed');
    expect(row.output).toContain('墙钟硬超时');
    expect(row.ended_at).toBe(NOW + 1_800_001);
    // ③ 清掉续接标记（出队守门不再认它）。
    expect(readTaskMeta(db, record.id)[RESTART_RESUME_TASK_META_KEY]).toBeUndefined();
    // ④ 日志留痕。
    expect(logLines.join('\n')).toContain('墙钟硬超时');
  });

  it('未超墙钟的行：照旧交接（合法续接，行为逐字不变），库行不被碰', () => {
    const record = task({ id: 'task-fresh', timeoutMs: 1_800_000 });
    upsertTask(db, record);

    // 起跑 NOW-1000 + 30 分钟 = NOW+1_799_000 到点；NOW+1_798_999 交接 = 还差 1ms（<，合法续接）。
    //   （边界语义与执行环一致：恰好到点 = 已超 ⇒ 拦截。）
    const guard = makeGuard(NOW + 1_798_999);
    guard(requeued(record));

    expect(handedOffIds).toEqual([record.id]);
    // 库行保持原样（守卫不做任何旁路写；交接泵接管后续）。
    const row = db
      .prepare('SELECT status, started_at, ended_at FROM character_tasks WHERE id = ?')
      .get(record.id) as { status: string; started_at: number; ended_at: number | null };
    expect(row.status).toBe('running');
    expect(row.started_at).toBe(NOW - 1_000);
    expect(row.ended_at).toBeNull();
    expect(logLines.join('\n')).not.toContain('墙钟硬超时');
  });

  it('timeout_ms 缺省 ⇒ 用 DEFAULT_TASK_TIMEOUT_MS 当尺；基线缺行 ⇒ 照旧交接不猜', () => {
    // 行 A：不带 timeoutMs ⇒ 缺省墙钟 DEFAULT_TASK_TIMEOUT_MS；起跑 NOW-700_000 ⇒ 已超 ⇒ 拦截。
    const defaultOverdue = task({
      id: 'task-default-overdue',
      timeoutMs: undefined,
      startedAt: NOW - 700_000,
    });
    upsertTask(db, defaultOverdue);

    // 行 B：**基线拍完之后**才种库（模拟对账窗口内行被并发收尾 / 基线读不到）⇒ 不猜，照旧交接。
    const guard = makeGuard(NOW);
    const lateRow = task({
      id: 'task-late-seeded',
      timeoutMs: 1_800_000,
      startedAt: NOW - 700_000,
    });
    upsertTask(db, lateRow);

    guard(requeued(defaultOverdue));
    guard(requeued(lateRow));

    // A：超缺省墙钟 ⇒ 拦截落 failed。
    const rowA = db
      .prepare('SELECT status, output FROM character_tasks WHERE id = ?')
      .get(defaultOverdue.id) as { status: string; output: string };
    expect(rowA.status).toBe('failed');
    expect(rowA.output).toContain('墙钟硬超时');
    // B：基线没这条行 ⇒ 没有起跑时间就没有超时账可算，不猜、照旧交接。
    expect(handedOffIds).toEqual([lateRow.id]);
  });
});
