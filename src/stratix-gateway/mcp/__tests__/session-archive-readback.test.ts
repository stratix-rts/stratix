/**
 * 钉子（task_1798406605886_1 · SPEC m4）：**stratix_session_get 读面**对被容量护栏归档的会话事件
 *   仍可读（条目带 archived=true），并显式携带 archive 报告段（已归档 / 归档路径 / 取回范围 /
 *   取不回的 seq）—— **不许空数组无提示**。
 *
 * 事故链（2026-12-27 实证）：task_1798366969699_57 在途 run 的 event_count 1 → 16，读面回空数组；
 *   同期日志 `[ServiceStorage] 会话事件容量护栏：归档最老事件 N 条（.stratix/history/session-events-202612.jsonl）`。
 *   读在途 run 事件的真读面就是本工具（session_id = 该任务的 task_run 会话）。
 *
 * 宿主接线与 gateway/index.ts 组合根同形：readSessions = app 的 createSessionReader(db)，
 *   sessionEventArchive = 存储件的归档读回口（热表 + 归档落回 / 报告）。真库 + 真归档文件（/tmp 下），
 *   护栏用真实 createSessionEventArchiver（每会话 3 条，护栏语义不动）。
 *
 *   ① 归档后读回：条目带 archived=true、archived_returned 计数、archive.status=recovered + 路径 + 范围；
 *   ② before_seq 向前翻到只剩归档行的段：改动前是空数组（事故现场），现在照回；
 *   ③ 归档文件被清理：热表行照回 + archive.status=missing + 取不回的 seq；
 *   ④ 宿主没接归档读回口：回执里没有 archive 段、条目只有热表行（与改动前逐字一致）；
 *   ⑤ 损坏行：status=partial，corrupt_lines 如实计数。
 */

import * as fs from 'fs';
import * as path from 'path';

import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import { createNodeArchiveAppender } from '../../../app/services/persistence/project-archive-node';
import { createSessionEventArchiver } from '../../../app/services/persistence/session-event-archive';
import { createSessionReader } from '../../../app/services/persistence/session-reader';
import { DEFAULT_INSTANCE_ID, type ProjectInstanceId } from '../../../core/types';
import { destroyDatabase, getDatabase, initializeDatabase } from '../../../stratix-database';
import {
  createNodeSessionEventArchiveReader,
  createServiceStorage,
  toReadableSessionEventView,
  type ServiceStorage,
} from '../../service/storage';
import { sessionGetTool } from '../tools/session';
import type { McpHost } from '../types';

const SYSTEM_TMP_ROOT = '/tmp';
/** 本地 2026-12-15 12:00 ⇒ 归档分片 session-events-202612.jsonl。 */
const FIXED_NOW = new Date(2026, 11, 15, 12, 0, 0).getTime();
const ARCHIVE_FILE = 'session-events-202612.jsonl';
const INSTANCE = 'wsp_mcp_readback' as ProjectInstanceId;
/** 事故任务 _57 的 task_run 会话。 */
const SESSION = 'session_task_run_m57';

interface EventItem {
  seq: number;
  type: string;
  payload: unknown;
  at: number;
  archived?: true;
}

interface ArchiveReport {
  status: 'recovered' | 'partial' | 'missing';
  archived_count: number;
  recovered: { from_seq: number; to_seq: number } | null;
  files: { path: string; lines: number; corrupt_lines: number; error?: string }[];
  archive_dir: string | null;
  unreadable: { count: number; seqs: number[] } | null;
  expected_max_seq: number | null;
}

interface GetData {
  events: {
    returned: number;
    total: number;
    visible_total?: number;
    has_more: boolean;
    archived_returned?: number;
    items: EventItem[];
  };
  archive?: ArchiveReport | null;
}

let root = '';
let historyDir = '';
let db: SqliteDatabaseLike;
let storage: ServiceStorage;

async function callGet(host: McpHost, args: Record<string, unknown>): Promise<GetData> {
  const result = await sessionGetTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: GetData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 与 gateway/index.ts 组合根同形的宿主：带归档读回口。 */
function hostWithArchive(): McpHost {
  return {
    readSessions: createSessionReader(db),
    sessionEventArchive: {
      readSessionEvents: (sessionId: string, options: { readonly beforeSeq?: number; readonly limit: number }) =>
        storage.readSessionEvents(sessionId, options).map(toReadableSessionEventView),
      readSessionEventArchive: (sessionId: string) => storage.readSessionEventArchive(sessionId),
    },
    getWorldState: () => ({ sessions: [] }),
  } as unknown as McpHost;
}

/** 没接归档读回口的宿主（嵌入式 / 老装配）：读面必须与改动前逐字一致。 */
function hostWithoutArchive(): McpHost {
  return {
    readSessions: createSessionReader(db),
    getWorldState: () => ({ sessions: [] }),
  } as unknown as McpHost;
}

function seedSixEvents(): void {
  storage.persistSession({
    id: SESSION,
    kind: 'task_run',
    title: '任务会话：m57',
    participants: ['ch_hotjp'],
    status: 'active',
    refId: 'task_1798366969699_57',
    createdAt: 1_000,
    lastEventAt: 1_006,
    closedAt: null,
    // 摘要计数与 seq 同步（seq 连续 ⇒ 它就是期望的最大 seq）。
    eventCount: 6,
    instanceId: INSTANCE,
  });
  for (let seq = 1; seq <= 6; seq += 1) {
    storage.persistSessionEvent({
      sessionId: SESSION,
      seq,
      type: 'message',
      payload: { text: `第 ${seq} 条` },
      createdAt: 1_000 + seq,
    });
  }
}

function archiveFile(): string {
  return path.join(historyDir, ARCHIVE_FILE);
}

describe('stratix_session_get × 归档读回（真库 + 真归档文件）', () => {
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-mcp-session-archive-readback-'));
    historyDir = path.join(root, '.stratix', 'history');
    await initializeDatabase({ dataDir: root });
    const resolveInstanceRoot = (instanceId: ProjectInstanceId): string | undefined =>
      instanceId === INSTANCE || instanceId === DEFAULT_INSTANCE_ID ? root : undefined;
    storage = await createServiceStorage({
      dataDir: root,
      logger: () => undefined,
      ledger: false,
      sessionEventGuard: createSessionEventArchiver({
        db: getDatabase().getDatabase() as unknown as SqliteDatabaseLike,
        resolveInstanceRoot,
        appender: createNodeArchiveAppender(),
        now: () => FIXED_NOW,
        limits: { perSession: 3, perInstance: 100_000 },
      }),
      sessionEventArchive: createNodeSessionEventArchiveReader({ resolveInstanceRoot }),
    });
    db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    db.prepare('DELETE FROM session_events').run();
    db.prepare('DELETE FROM sessions').run();
    fs.rmSync(path.join(root, '.stratix'), { recursive: true, force: true });
  });

  it('① 归档后读回：条目带 archived=true + archived_returned + archive.status=recovered（路径 + 范围）', async () => {
    seedSixEvents();
    const data = await callGet(hostWithArchive(), { session_id: SESSION });

    expect(data.events.items.map((item) => item.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(data.events.items.slice(0, 3).every((item) => item.archived === true)).toBe(true);
    expect(data.events.items.slice(3).every((item) => item.archived === undefined)).toBe(true);
    expect(data.events.items[0]!.payload).toEqual({ text: '第 1 条' });
    expect(data.events.archived_returned).toBe(3);
    expect(data.events.returned).toBe(6);
    expect(data.events.total).toBe(6);
    expect(data.events.visible_total).toBe(6);
    expect(data.archive).not.toBeNull();
    expect(data.archive!.status).toBe('recovered');
    expect(data.archive!.archived_count).toBe(3);
    expect(data.archive!.recovered).toEqual({ from_seq: 1, to_seq: 3 });
    expect(data.archive!.files).toEqual([
      { path: `.stratix/history/${ARCHIVE_FILE}`, lines: 3, corrupt_lines: 0 },
    ]);
    expect(data.archive!.archive_dir).toBe(historyDir);
    expect(data.archive!.unreadable).toBeNull();
    expect(data.archive!.expected_max_seq).toBe(6);
  });

  it('② before_seq 翻到只剩归档行的段：改动前是空数组（事故现场），现在照回并打标', async () => {
    seedSixEvents();
    const data = await callGet(hostWithArchive(), { session_id: SESSION, before_seq: 3, limit: 2 });
    expect(data.events.items.map((item) => item.seq)).toEqual([1, 2]);
    expect(data.events.items.every((item) => item.archived === true)).toBe(true);
    expect(data.events.archived_returned).toBe(2);
    expect(data.events.has_more).toBe(false);
  });

  it('③ 归档文件被清理：热表行照回 + archive.status=missing + 取不回的 seq + 归档目录', async () => {
    seedSixEvents();
    fs.rmSync(archiveFile());

    const data = await callGet(hostWithArchive(), { session_id: SESSION });
    expect(data.events.items.map((item) => item.seq)).toEqual([4, 5, 6]);
    expect(data.events.archived_returned).toBe(0);
    // 空数组无提示是事故本身：这里 total（6）与 returned（3）对不上，必须有 archive 段说清楚。
    expect(data.events.total).toBe(6);
    expect(data.archive!.status).toBe('missing');
    expect(data.archive!.archived_count).toBe(0);
    expect(data.archive!.recovered).toBeNull();
    expect(data.archive!.files).toEqual([]);
    expect(data.archive!.archive_dir).toBe(historyDir);
    expect(data.archive!.unreadable).toEqual({ count: 3, seqs: [1, 2, 3] });
  });

  it('④ 宿主没接归档读回口：回执里没有 archive 段、条目只有热表行（与改动前逐字一致）', async () => {
    seedSixEvents();
    const data = await callGet(hostWithoutArchive(), { session_id: SESSION });
    expect(data.events.items.map((item) => item.seq)).toEqual([4, 5, 6]);
    expect(data.events.items.every((item) => item.archived === undefined)).toBe(true);
    expect(data.events.archived_returned).toBe(0);
    expect('archive' in data).toBe(false);
  });

  it('⑤ 损坏行：好的照回、corrupt_lines 如实计数、缺的 seq 报告为取不回（status=partial）', async () => {
    seedSixEvents();
    const good = fs.readFileSync(archiveFile(), 'utf8').split('\n').filter(Boolean).slice(0, 2);
    fs.writeFileSync(archiveFile(), `${good.join('\n')}\n{"v":1,"kind":"session-event/archived","payload":\n`);

    const data = await callGet(hostWithArchive(), { session_id: SESSION });
    expect(data.events.items.map((item) => item.seq)).toEqual([1, 2, 4, 5, 6]);
    expect(data.events.archived_returned).toBe(2);
    expect(data.archive!.status).toBe('partial');
    expect(data.archive!.files).toEqual([
      { path: `.stratix/history/${ARCHIVE_FILE}`, lines: 3, corrupt_lines: 1 },
    ]);
    expect(data.archive!.unreadable).toEqual({ count: 1, seqs: [3] });
  });
});
