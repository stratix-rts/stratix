/**
 * 单测：`stratix_mission_archive` 的**三源拼装**与降级 / 过滤（@since task_1798562255951_13）。
 *
 * 口径（本文件钉死的五组）：
 *   ① 三源拼装：收尾台账（终态事实）+ 名册条目归档（title / brief / unitIds）+ 生产库
 *      character_tasks（名下交付）拼成一条回执；
 *   ② 双源口径：名册为准（source=roster）、归档只补历史（source=archive）、只有终态事实的
 *      source=settlement —— 不静默合并；
 *   ③ 归档档缺失 ⇒ **优雅降级**（不报错；历史只剩终态事实）；
 *   ④ limit / mission_id 过滤；
 *   ⑤ 只读：工具不改任何东西（跑完三源后，档与库的内容逐字不变）。
 *
 * 夹具：临时 dataDir（真台账行 + 真归档行 + 真 sqlite 库行）+ 窄宿主（只给 dataDir 与世界态）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { DatabaseSync } from 'node:sqlite';

import { missionArchiveTool } from '../tools/mission-archive';
import type { McpHost } from '../types';
import { createStore } from '../../../core/store';
import type { MissionView, WorldState } from '../../../core/types';

interface ArchiveData {
  readonly found: boolean;
  readonly total: number;
  readonly truncated: boolean;
  readonly entries: ReadonlyArray<{
    readonly mission_id: string;
    readonly source: 'roster' | 'archive' | 'settlement';
    readonly phase: string | null;
    readonly settled_at: number | null;
    readonly instance_id: string | null;
    readonly title: string | null;
    readonly brief: Readonly<Record<string, string>> | null;
    readonly unit_ids: readonly string[];
    readonly depends_on: readonly string[];
    readonly parent_id: string | null;
    readonly tasks: ReadonlyArray<{
      readonly id: string;
      readonly missionId: string | null;
      readonly status: string | null;
      readonly outputExcerpt: string | null;
    }>;
  }>;
  readonly sources: {
    readonly settlement_ledger: { readonly state: string; readonly records: number };
    readonly archive: {
      readonly state: string;
      readonly entries: number;
      readonly evicted: number;
      readonly evicted_before: number | null;
    };
    readonly character_tasks: { readonly state: string; readonly rows: number };
  };
}

const SETTLEMENT_LINES = [
  '{"v":1,"missionId":"mission_old","phase":"done","settledAt":1000}',
  '{"v":1,"missionId":"mission_new","phase":"cancelled","settledAt":2000}',
].join('\n');

const ARCHIVE_LINE = JSON.stringify({
  kind: 'mission_archive',
  at: 1000,
  missionId: 'mission_old',
  instanceId: 'wsp_sandbox',
  phase: 'done',
  settledAt: 1000,
  title: '旧单标题',
  unitIds: ['u1'],
  createdAt: 500,
  brief: { requirements: '旧单需求' },
  dependsOn: ['mission_root'],
  parentId: 'mission_root',
});

/** 名册里还热着的那条（source=roster ⇒ 字段取名册，不取归档）。 */
const ROSTER_MISSION: MissionView = {
  id: 'mission_new',
  title: '名册里的单',
  phase: 'cancelled',
  unitIds: ['u2'],
  createdAt: 100,
  instanceId: 'wsp_sandbox',
};

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mission-archive-tool-'));
}

/** 造一份临时 dataDir：三源齐备（台账行 + 归档行 + sqlite 库行）。 */
function fixture(options: { readonly withArchive?: boolean } = {}): string {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'mission-settlements.jsonl'), `${SETTLEMENT_LINES}\n`, 'utf8');
  if (options.withArchive !== false) {
    fs.writeFileSync(path.join(dir, 'mission-archive.jsonl'), `${ARCHIVE_LINE}\n`, 'utf8');
  }
  const database = new DatabaseSync(path.join(dir, 'stratix.db.sqlite'));
  database.exec(
    'CREATE TABLE character_tasks (' +
      'id TEXT PRIMARY KEY, mission_id TEXT, character_id TEXT, status TEXT, output TEXT, ' +
      'created_at INTEGER, started_at INTEGER, ended_at INTEGER, instance_id TEXT)'
  );
  const insert = database.prepare(
    'INSERT INTO character_tasks (id, mission_id, character_id, status, output, created_at, started_at, ended_at, instance_id) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  insert.run('task_1', 'mission_old', 'ch_1', 'completed', '旧单的产出', 10, 11, 20, 'wsp_sandbox');
  insert.run('task_2', 'mission_new', 'ch_2', 'completed', '新单的产出', 30, 31, 40, 'wsp_sandbox');
  database.close();
  return dir;
}

/** 窄宿主：只给工具要用的两个口（dataDir + 世界态）。 */
function hostOf(dataDir: string): McpHost {
  const store = createStore({ missions: [ROSTER_MISSION], units: [], characters: [], tasks: [] });
  const worldState = (): WorldState => store.getState();
  return {
    getWorldState: worldState,
    dataDir,
  } as unknown as McpHost;
}

async function call(dir: string, args: Record<string, unknown> = {}): Promise<ArchiveData> {
  const result = await missionArchiveTool.handler(args, hostOf(dir));
  return (result.structuredContent as { data: ArchiveData }).data;
}

describe('stratix_mission_archive · 三源拼装（@since task_1798562255951_13）', () => {
  test('① 三源拼装：终态事实 + 名册条目归档 + 名下交付', async () => {
    const dir = fixture();
    const data = await call(dir);

    expect(data.found).toBe(true);
    expect(data.entries).toHaveLength(2);
    // 收尾时刻新的在前。
    expect(data.entries[0]!.mission_id).toBe('mission_new');
    expect(data.entries[1]!.mission_id).toBe('mission_old');

    // 源状态如实带出。
    expect(data.sources.settlement_ledger.records).toBe(2);
    expect(data.sources.archive.state).toBe('ok');
    expect(data.sources.archive.entries).toBe(1);
    expect(data.sources.character_tasks.rows).toBe(2);
  });

  test('② 双源口径：名册为准（roster）／归档只补历史（archive），不静默合并', async () => {
    const dir = fixture();
    const data = await call(dir);

    const rosterEntry = data.entries.find((entry) => entry.mission_id === 'mission_new')!;
    expect(rosterEntry.source).toBe('roster');
    expect(rosterEntry.title).toBe('名册里的单');
    expect(rosterEntry.unit_ids).toEqual(['u2']);

    const archiveEntry = data.entries.find((entry) => entry.mission_id === 'mission_old')!;
    expect(archiveEntry.source).toBe('archive');
    expect(archiveEntry.title).toBe('旧单标题');
    expect(archiveEntry.unit_ids).toEqual(['u1']);
    expect(archiveEntry.brief).toEqual({ requirements: '旧单需求' });
    expect(archiveEntry.depends_on).toEqual(['mission_root']);
    expect(archiveEntry.parent_id).toBe('mission_root');
    expect(archiveEntry.phase).toBe('done');
    expect(archiveEntry.settled_at).toBe(1000);

    // 名下交付（生产库 character_tasks，按 mission_id 列）。
    expect(archiveEntry.tasks).toHaveLength(1);
    expect(archiveEntry.tasks[0]!.id).toBe('task_1');
    expect(archiveEntry.tasks[0]!.status).toBe('completed');
    expect(archiveEntry.tasks[0]!.outputExcerpt).toBe('旧单的产出');
  });

  test('③ 归档档缺失 ⇒ 优雅降级（不报错；历史只剩终态事实）', async () => {
    const dir = fixture({ withArchive: false });
    const data = await call(dir);

    expect(data.sources.archive.state).toBe('missing');
    expect(data.found).toBe(true);
    const old = data.entries.find((entry) => entry.mission_id === 'mission_old')!;
    expect(old.source).toBe('settlement');
    expect(old.title).toBeNull();
    expect(old.phase).toBe('done');
    expect(old.settled_at).toBe(1000);
    // 名下交付仍在（归档缺失不影响交付面）。
    expect(old.tasks).toHaveLength(1);
  });

  test('④ limit 与 mission_id 过滤', async () => {
    const dir = fixture();

    const limited = await call(dir, { limit: 1 });
    expect(limited.entries).toHaveLength(1);
    expect(limited.entries[0]!.mission_id).toBe('mission_new');
    expect(limited.truncated).toBe(true);
    expect(limited.total).toBe(2);

    const single = await call(dir, { mission_id: 'mission_old' });
    expect(single.entries).toHaveLength(1);
    expect(single.entries[0]!.mission_id).toBe('mission_old');

    const missing = await call(dir, { mission_id: 'mission_nope' });
    expect(missing.entries).toHaveLength(0);
    expect(missing.found).toBe(false);
  });

  test('⑤ 只读：跑完三源后档与库的内容逐字不变', async () => {
    const dir = fixture();
    const archiveBefore = fs.readFileSync(path.join(dir, 'mission-archive.jsonl'), 'utf8');
    const ledgerBefore = fs.readFileSync(path.join(dir, 'mission-settlements.jsonl'), 'utf8');
    const dbBefore = fs.readFileSync(path.join(dir, 'stratix.db.sqlite'));

    await call(dir);

    expect(fs.readFileSync(path.join(dir, 'mission-archive.jsonl'), 'utf8')).toBe(archiveBefore);
    expect(fs.readFileSync(path.join(dir, 'mission-settlements.jsonl'), 'utf8')).toBe(ledgerBefore);
    expect(fs.readFileSync(path.join(dir, 'stratix.db.sqlite')).equals(dbBefore)).toBe(true);
  });
});
