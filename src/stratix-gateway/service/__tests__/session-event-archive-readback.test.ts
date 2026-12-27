/**
 * 钉子（task_1798406605886_1 · SPEC m4）：**会话事件被容量护栏归档后，读面仍能读回**
 *   （带 archived 标记），取不回的显式报告（已归档 + 归档路径 + 取回范围），**不许静默空数组**。
 *
 * 事故链（2026-12-27 实证）：task_1798366969699_57 运行中，run_receipt.event_count 1 → 16，
 *   stratix 读面回空数组；同期日志 `[ServiceStorage] 会话事件容量护栏：归档最老事件 N 条
 *   （.stratix/history/session-events-202612.jsonl）`。热表最老行被搬走后没人读得回来。
 *
 * 本文件钉**存储层**（service/storage.ts 的读口）—— 真库 + 真归档文件（/tmp 下），护栏用
 *   真实的 createSessionEventArchiver（阈值收紧到每会话 3 条，护栏本身的语义一字不动）：
 *   ① 归档后整段读回：归档行带 archived=true，热表行不带；
 *   ② 窗口语义不变（limit / beforeSeq 的「取最新一段」跨热表与归档合并）；
 *   ③ 护栏照常：归档文件落盘、行格式是 session-event/archived、热表确实少了行；
 *   ④ 归档文件被清理：热表行照回、缺口显式报告（status=missing + 缺的 seq + 归档目录）；
 *   ⑤ 损坏行：好的照回、坏的计入 corrupt_lines、缺的 seq 报告为取不回（status=partial）；
 *   ⑥ 零 IO 闸门：没归档过的会话读面不碰文件（护栏在、读回不在 ⇒ 与改动前逐字一致）；
 *   ⑦ 向前读（readSessionEventsAfter）保持只读热表 —— 压缩取料不会把归档行再折一遍；
 *   ⑧ 副本过滤同口径：显式指定别的副本 ⇒ 热表为空、归档行也不并（不串副本）。
 */

import * as fs from 'fs';
import * as path from 'path';

import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import { createNodeArchiveAppender } from '../../../app/services/persistence/project-archive-node';
import {
  SESSION_EVENT_ARCHIVE_KIND,
  createSessionEventArchiver,
  sessionEventArchiveRelativePath,
} from '../../../app/services/persistence/session-event-archive';
import {
  createNodeSessionEventArchiveReader,
  type SessionEventArchiveReader,
  type SessionEventArchiveScan,
} from '../storage';
import { DEFAULT_INSTANCE_ID, type ProjectInstanceId } from '../../../core/types';
import { destroyDatabase, getDatabase, initializeDatabase } from '../../../stratix-database';
import { createServiceStorage, type ServiceStorage } from '../storage';

/** 系统临时根（与同目录其它存储件测试同口径）。 */
const SYSTEM_TMP_ROOT = '/tmp';
/** 固定时刻（本地 2026-12-15 12:00 ⇒ 归档分片 = session-events-202612.jsonl）。 */
const FIXED_NOW = new Date(2026, 11, 15, 12, 0, 0).getTime();
/** 归档分片文件名（与 FIXED_NOW 对应）。 */
const ARCHIVE_FILE = 'session-events-202612.jsonl';

const INSTANCE = 'wsp_readback' as ProjectInstanceId;
const SESSION = 'session_task_run_m57';
const FRESH = 'session_task_run_fresh';

let root = '';
let historyDir = '';
let db: SqliteDatabaseLike;
let storage: ServiceStorage;
/** 读面触发归档扫描的次数（零 IO 闸门的证据）。 */
let archiveScans = 0;

function countingReader(): SessionEventArchiveReader {
  const inner = createNodeSessionEventArchiveReader({
    resolveInstanceRoot: (instanceId) => (instanceId === INSTANCE ? root : undefined),
  });
  return {
    readForSession: (sessionId, instanceId): SessionEventArchiveScan => {
      archiveScans += 1;
      return inner.readForSession(sessionId, instanceId);
    },
  };
}

function seqs(events: readonly { readonly seq: number }[]): number[] {
  return events.map((event) => event.seq);
}

function hotCount(sessionId: string): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM session_events WHERE session_id = ?').get(sessionId) as { n?: number };
  return Number(row?.n ?? 0);
}

function archiveLines(): string[] {
  const file = path.join(historyDir, ARCHIVE_FILE);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

function persistSession(id: string): void {
  storage.persistSession({
    id,
    kind: 'task_run',
    title: `任务会话 ${id}`,
    participants: ['ch_hotjp'],
    status: 'active',
    refId: 'task_1798366969699_57',
    createdAt: 1_000,
    lastEventAt: 1_000,
    closedAt: null,
    eventCount: 0,
    instanceId: INSTANCE,
  });
}

/** 经真实写口追加一条事件（护栏在写口后面判容量）。 */
function appendEvent(sessionId: string, seq: number): void {
  storage.persistSessionEvent({
    sessionId,
    seq,
    type: 'message',
    payload: { text: `第 ${seq} 条` },
    createdAt: 1_000 + seq,
  });
}

describe('会话事件归档读回（storage 读口 · 真库 + 真归档文件）', () => {
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-session-event-archive-readback-'));
    historyDir = path.join(root, '.stratix', 'history');
    // 先开库（进程内单例）：守卫要拿同一份连接，不能等存储件建完再取。
    await initializeDatabase({ dataDir: root });
    storage = await createServiceStorage({
      dataDir: root,
      logger: () => undefined,
      ledger: false,
      sessionEventGuard: createSessionEventArchiver({
        db: getDatabase().getDatabase() as unknown as SqliteDatabaseLike,
        resolveInstanceRoot: (instanceId) => (instanceId === INSTANCE || instanceId === DEFAULT_INSTANCE_ID ? root : undefined),
        appender: createNodeArchiveAppender(),
        now: () => FIXED_NOW,
        // 每会话 3 条 ⇒ 第 4 条起开始滚动归档；副本上限放到不触发的量级（本文件只验会话级）。
        limits: { perSession: 3, perInstance: 100_000 },
      }),
      sessionEventArchive: countingReader(),
    });
    db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    archiveScans = 0;
    db.prepare('DELETE FROM session_events').run();
    db.prepare('DELETE FROM sessions').run();
    fs.rmSync(path.join(root, '.stratix'), { recursive: true, force: true });
  });

  it('① 归档后整段读回：归档行带 archived=true，热表行不带（不伪造未归档假象）', () => {
    persistSession(SESSION);
    for (let seq = 1; seq <= 6; seq += 1) appendEvent(SESSION, seq);

    const events = storage.readSessionEvents(SESSION, { limit: 50 });
    expect(seqs(events)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(events.slice(0, 3).every((event) => event.archived === true)).toBe(true);
    expect(events.slice(3).every((event) => event.archived === undefined)).toBe(true);
    // 载荷原样搬回（归档是「原样搬走」，读回不加工）。
    expect(events[0]!.payload).toEqual({ text: '第 1 条' });
    expect(events[0]!.type).toBe('message');
    expect(events[0]!.createdAt).toBe(1_001);
  });

  it('② 窗口语义不变：limit 截最新一段；beforeSeq 向前翻页时归档行补位', () => {
    persistSession(SESSION);
    for (let seq = 1; seq <= 6; seq += 1) appendEvent(SESSION, seq);

    // 最新 2 条：都在热表 ⇒ 不该有归档行混入。
    const tail = storage.readSessionEvents(SESSION, { limit: 2 });
    expect(seqs(tail)).toEqual([5, 6]);
    expect(tail.every((event) => event.archived === undefined)).toBe(true);

    // 游标 < 5 的最新 2 条 = seq 3（归档）+ 4（热表）。
    const page = storage.readSessionEvents(SESSION, { beforeSeq: 5, limit: 2 });
    expect(seqs(page)).toEqual([3, 4]);
    expect(page[0]!.archived).toBe(true);
    expect(page[1]!.archived).toBeUndefined();

    // 游标 < 3：只剩归档行（seq 1、2）—— 改动前这里是空数组（事故现场）。
    const head = storage.readSessionEvents(SESSION, { beforeSeq: 3, limit: 2 });
    expect(seqs(head)).toEqual([1, 2]);
    expect(head.every((event) => event.archived === true)).toBe(true);
  });

  it('③ 容量护栏照常：归档文件落盘、行格式是 session-event/archived、热表确实少了行', () => {
    persistSession(SESSION);
    for (let seq = 1; seq <= 6; seq += 1) appendEvent(SESSION, seq);

    expect(hotCount(SESSION)).toBe(3);
    expect(fs.existsSync(path.join(historyDir, ARCHIVE_FILE))).toBe(true);
    const lines = archiveLines();
    expect(lines).toHaveLength(3);
    const parsed = lines.map((line) => JSON.parse(line) as { kind: string; payload: { seq: number; sessionId: string; instanceId: string } });
    expect(parsed.every((item) => item.kind === SESSION_EVENT_ARCHIVE_KIND)).toBe(true);
    expect(parsed.map((item) => item.payload.seq)).toEqual([1, 2, 3]);
    expect(parsed.every((item) => item.payload.sessionId === SESSION && item.payload.instanceId === INSTANCE)).toBe(true);
    expect(sessionEventArchiveRelativePath(ARCHIVE_FILE)).toBe(`.stratix/history/${ARCHIVE_FILE}`);
  });

  it('④ 归档文件被清理：热表行照回，缺口显式报告（status=missing + 缺的 seq + 归档目录）', () => {
    persistSession(SESSION);
    for (let seq = 1; seq <= 6; seq += 1) appendEvent(SESSION, seq);
    fs.rmSync(path.join(historyDir, ARCHIVE_FILE));

    // 窗口读：拿得回的照回（热表 4..6），不编造归档行。
    expect(seqs(storage.readSessionEvents(SESSION, { limit: 50 }))).toEqual([4, 5, 6]);

    const detailed = storage.readSessionEventsDetailed(SESSION, { limit: 50 });
    expect(seqs(detailed.events)).toEqual([4, 5, 6]);
    expect(detailed.archive).not.toBeNull();
    expect(detailed.archive!.status).toBe('missing');
    expect(detailed.archive!.archived_count).toBe(0);
    expect(detailed.archive!.recovered).toBeNull();
    expect(detailed.archive!.files).toEqual([]);
    expect(detailed.archive!.archive_dir).toBe(historyDir);
    expect(detailed.archive!.unreadable).toEqual({ count: 3, seqs: [1, 2, 3] });
    expect(detailed.archive!.expected_max_seq).toBe(6);
  });

  it('⑤ 损坏行：好的照回、坏的计入 corrupt_lines、缺的 seq 报告为取不回（status=partial）', () => {
    persistSession(SESSION);
    for (let seq = 1; seq <= 6; seq += 1) appendEvent(SESSION, seq);
    const file = path.join(historyDir, ARCHIVE_FILE);
    const good = archiveLines().slice(0, 2);
    fs.writeFileSync(file, `${good.join('\n')}\n{"v":1,"kind":"session-event/archived","payload":\n`);

    const detailed = storage.readSessionEventsDetailed(SESSION, { limit: 50 });
    // seq 3 的那行坏了 ⇒ 读不回；1、2 照回；4..6 热表。
    expect(seqs(detailed.events)).toEqual([1, 2, 4, 5, 6]);
    expect(detailed.archive!.status).toBe('partial');
    expect(detailed.archive!.archived_count).toBe(2);
    expect(detailed.archive!.recovered).toEqual({ from_seq: 1, to_seq: 2 });
    expect(detailed.archive!.files).toEqual([
      { path: `.stratix/history/${ARCHIVE_FILE}`, lines: 3, corrupt_lines: 1 },
    ]);
    expect(detailed.archive!.unreadable).toEqual({ count: 1, seqs: [3] });
  });

  it('⑥ 零 IO 闸门：没归档过的会话读面不碰归档文件，回执里没有 archive 段', () => {
    persistSession(FRESH);
    appendEvent(FRESH, 1);
    appendEvent(FRESH, 2);
    expect(hotCount(FRESH)).toBe(2);

    const events = storage.readSessionEvents(FRESH, { limit: 50 });
    expect(seqs(events)).toEqual([1, 2]);
    const detailed = storage.readSessionEventsDetailed(FRESH, { limit: 50 });
    expect(detailed.archive).toBeNull();
    expect(archiveScans).toBe(0);

    // 对照：有头部缺口的会话一读就会扫描归档（闸门是按缺口开的，不是按会话开的）。
    persistSession(SESSION);
    for (let seq = 1; seq <= 4; seq += 1) appendEvent(SESSION, seq);
    storage.readSessionEvents(SESSION, { limit: 50 });
    expect(archiveScans).toBe(1);
  });

  it('⑦ 向前读保持只读热表：压缩取料不会把归档行再折一遍', () => {
    persistSession(SESSION);
    for (let seq = 1; seq <= 6; seq += 1) appendEvent(SESSION, seq);

    expect(seqs(storage.readSessionEventsAfter(SESSION, 0, 10))).toEqual([4, 5, 6]);
    expect(archiveScans).toBe(0);
  });

  it('⑧ 副本过滤同口径：显式指定别的副本 ⇒ 热表为空、归档行也不并（不串副本）；指定本副本 ⇒ 照回', () => {
    persistSession(SESSION);
    for (let seq = 1; seq <= 6; seq += 1) appendEvent(SESSION, seq);

    const other = storage.readSessionEventsDetailed(SESSION, { limit: 50, instanceId: 'wsp_other' as ProjectInstanceId });
    expect(other.events).toEqual([]);
    expect(other.archive).toBeNull();
    expect(archiveScans).toBe(0);

    const own = storage.readSessionEvents(SESSION, { limit: 50, instanceId: INSTANCE });
    expect(seqs(own)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(archiveScans).toBe(1);
  });
});
