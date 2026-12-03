import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { createSqliteAtlasProjectionSource } from '../../services/persistence/atlas-projection-source-node';
import {
  ensureGameSaveTables,
  upsertCharacters,
  type PersistedCharacterRecord,
} from '../../services/persistence/game-save-dao';
import { ensureSessionsTable, upsertSessionRecord } from '../../services/persistence/session-dao';
import { ensureCharacterTasksTable, upsertTask } from '../../services/persistence/task-record-dao';

function character(id: string, instanceId: string): PersistedCharacterRecord {
  return {
    id,
    name: id,
    agentKind: 'kimi',
    persona: '',
    level: 1,
    exp: 0,
    appearanceJson: null,
    bodyType: null,
    skinId: null,
    externalSessionId: null,
    contextEnabled: true,
    createdAt: 1,
    instanceId,
  };
}

describe('SQLite Atlas 只读数据源', () => {
  let dir: string;
  let db: Database;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-atlas-source-'));
    db = new Database(path.join(dir, 'atlas.sqlite'));
    await db.initialize();
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);
    ensureSessionsTable(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('按实例读真实行；不做孤儿对账、DDL 或其它写入', async () => {
    upsertCharacters(db, [character('ch-a', 'wsp_a'), character('ch-b', 'wsp_b')]);
    upsertTask(db, {
      id: 'running-a',
      characterId: 'ch-a',
      prompt: '仍在执行',
      status: 'running',
      output: '',
      createdAt: 1,
      startedAt: 2,
      endedAt: null,
      instanceId: 'wsp_a',
    });
    upsertTask(db, {
      id: 'completed-b',
      characterId: 'ch-b',
      prompt: '已完成',
      status: 'completed',
      output: 'done',
      createdAt: 1,
      startedAt: 2,
      endedAt: 3,
      instanceId: 'wsp_b',
    });
    upsertSessionRecord(db, {
      id: 'session-a',
      kind: 'task_run',
      title: 'A',
      participants: ['ch-a'],
      status: 'active',
      refId: 'running-a',
      createdAt: 1,
      lastEventAt: 10,
      closedAt: null,
      eventCount: 1,
      instanceId: 'wsp_a',
    });
    upsertSessionRecord(db, {
      id: 'session-b',
      kind: 'task_run',
      title: 'B',
      participants: ['ch-b'],
      status: 'closed',
      refId: 'completed-b',
      createdAt: 1,
      lastEventAt: 3,
      closedAt: 3,
      eventCount: 1,
      instanceId: 'wsp_b',
    });
    const schemaBefore = db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all();
    const tasksBefore = db.prepare('SELECT id, status, ended_at FROM character_tasks ORDER BY id').all();
    const source = createSqliteAtlasProjectionSource(db, {
      unreadNotificationCount: (instanceId) => (instanceId === 'wsp_a' ? 4 : 9),
    });

    const a = await source.read('wsp_a');
    const b = await source.read('wsp_b');

    expect(a.entities.units.map((item) => item.id)).toEqual(['unit_ch-a']);
    expect(a.entities.tasks.map((item) => item.id)).toEqual(['running-a']);
    expect(a.entities.sessions.map((item) => item.id)).toEqual(['session-a']);
    expect(a.unreadNotificationCount).toBe(4);
    expect(b.entities.units.map((item) => item.id)).toEqual(['unit_ch-b']);
    expect(b.entities.tasks.map((item) => item.id)).toEqual(['completed-b']);
    expect(b.entities.sessions.map((item) => item.id)).toEqual(['session-b']);
    expect(b.unreadNotificationCount).toBe(9);
    // running 行仍是 running：Atlas 不是恢复入口，不得把孤儿对账成 failed。
    expect(db.prepare('SELECT id, status, ended_at FROM character_tasks ORDER BY id').all()).toEqual(tasksBefore);
    expect(db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all()).toEqual(schemaBefore);
  });

  it('表未就位时如实失败，不借只读刷新自动建表', async () => {
    const empty = new Database(path.join(dir, 'empty.sqlite'));
    await empty.initialize();
    try {
      const source = createSqliteAtlasProjectionSource(empty);
      await expect(source.read('wsp_a')).rejects.toThrow();
      expect(empty.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([]);
    } finally {
      empty.close();
    }
  });
});
