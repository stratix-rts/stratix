/**
 * 文件职责：service 侧**读 API 的新四条**（task_159_01）的单测 —— 验 B 轨收尾那条链：
 *   「经 service 写 API 落库 → 经 service 读 API 读回，就是写进去的那一条」。
 *
 * why 必须真库真 HTTP：这条链的全部价值就是「读到的 = 写进去的」（单一真相源）——
 *   mock 掉数据库或 HTTP 层，等于把要验的东西一起 mock 掉了。
 *
 * 输入：真 SQLite（临时目录）+ 真 express（随机端口）+ 真 fetch。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. mock 数据库 —— 这里验的就是「真落库 + 真读回」；
 *   2. 只测路由不回读 —— 回读才是「单一真相源」的证据；
 *   3. 用真浏览器 —— fetch 足够（跨进程那一跳由客户端单测覆盖）。
 */

import express from 'express';
import * as fs from 'fs';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';

import { createStorageRoutes } from '../../api/routes/storage';
import { destroyDatabase, getDatabase } from '../../../stratix-database';
import {
  upsertCharacters,
  type PersistedCharacterRecord,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { createServiceStorage, type ServiceStorage } from '../storage';
import { createStorageWriteRoutes } from '../storage-write-routes';

/** 一个角色行（characters 表）—— 全场活跃度聚合以它为左表。 */
const CHARACTER: PersistedCharacterRecord = {
  id: 'char-read',
  name: '读侧角色',
  agentKind: 'codex',
  persona: '侦察兵',
  level: 2,
  exp: 120,
  appearanceJson: null,
  bodyType: null,
  skinId: null,
  externalSessionId: null,
  contextEnabled: true,
  createdAt: 1_600_000_000_000,
};

describe('service 侧读 API（/api/storage 的读半边 · task_159_01）', () => {
  let dir: string;
  let storage: ServiceStorage;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-storage-read-'));
    storage = await createServiceStorage({ dataDir: dir, logger: () => undefined });
    // 角色行：活跃度聚合（characters LEFT JOIN 三源）以它为左表 —— 没有它就没有聚合行。
    upsertCharacters(getDatabase().getDatabase() as unknown as SqliteDatabaseLike, [CHARACTER]);
    const app = express();
    app.use(express.json());
    app.use('/api/storage', createStorageRoutes(storage));
    app.use('/api/storage', createStorageWriteRoutes(storage));
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/api/storage`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('经验事件：写 API 落库 → 读 API 读回同一条（单一真相源）', async () => {
    const write = await fetch(`${baseUrl}/exp-events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        characterId: 'char-read',
        delta: 42,
        reason: 'chat_round',
        level: null,
        createdAt: 1_700_000_000_000,
      }),
    });
    expect(write.status).toBe(200);
    expect(await write.json()).toMatchObject({ success: true });

    const read = await fetch(`${baseUrl}/exp-events/char-read?sinceMs=1699999999999`);
    expect(read.status).toBe(200);
    const payload = (await read.json()) as {
      success: boolean;
      data: { characterId: string; sinceMs: number; events: Array<{ delta: number; reason: string }> };
    };
    expect(payload.success).toBe(true);
    expect(payload.data.characterId).toBe('char-read');
    expect(payload.data.sinceMs).toBe(1699999999999);
    expect(payload.data.events).toHaveLength(1);
    expect(payload.data.events[0]).toMatchObject({ characterId: 'char-read', delta: 42, reason: 'chat_round' });
  });

  it('经验事件：sinceMs 是**位置** —— 晚于它的事件读不到（不静默换个语义）', async () => {
    const read = await fetch(`${baseUrl}/exp-events/char-read?sinceMs=1700000000001`);
    expect(read.status).toBe(200);
    const payload = (await read.json()) as { data: { events: unknown[] } };
    expect(payload.data.events).toHaveLength(0);
  });

  it('任务：写 API 落库 → 读 API 读回同一条（单一真相源）', async () => {
    const write = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'task-read',
        characterId: 'char-read',
        prompt: '读侧写进去的任务',
        status: 'completed',
        output: '干完了',
        createdAt: 1_700_000_000_000,
        startedAt: 1_700_000_000_500,
        endedAt: 1_700_000_009_000,
      }),
    });
    expect(write.status).toBe(200);
    expect(await write.json()).toMatchObject({ success: true });

    const read = await fetch(`${baseUrl}/tasks/char-read`);
    expect(read.status).toBe(200);
    const payload = (await read.json()) as {
      data: { characterId: string; limit: number; tasks: Array<{ id: string; prompt: string; status: string }> };
    };
    expect(payload.data.characterId).toBe('char-read');
    // 缺省窗口 20（与 game:loadTasks 同口径）。
    expect(payload.data.limit).toBe(20);
    expect(payload.data.tasks).toHaveLength(1);
    expect(payload.data.tasks[0]).toMatchObject({ id: 'task-read', prompt: '读侧写进去的任务', status: 'completed' });
  });

  it('任务列表：limit 窗口收紧到 [1, 100]（0 → 1、999 → 100）', async () => {
    const zero = await fetch(`${baseUrl}/tasks/char-read?limit=0`);
    const zeroPayload = (await zero.json()) as { data: { limit: number } };
    expect(zeroPayload.data.limit).toBe(1);

    const huge = await fetch(`${baseUrl}/tasks/char-read?limit=999`);
    const hugePayload = (await huge.json()) as { data: { limit: number } };
    expect(hugePayload.data.limit).toBe(100);
  });

  it('聚合：task-stats 与 growth-overview 返回与库内一致的聚合行（非空）', async () => {
    const stats = await fetch(`${baseUrl}/task-stats`);
    expect(stats.status).toBe(200);
    const statsPayload = (await stats.json()) as {
      data: { rows: Array<{ characterId: string; status: string; count: number }> };
    };
    expect(statsPayload.data.rows.length).toBeGreaterThan(0);
    const completed = statsPayload.data.rows.find((row) => row.status === 'completed');
    expect(completed).toMatchObject({ characterId: 'char-read', count: 1 });

    const overview = await fetch(`${baseUrl}/growth-overview`);
    expect(overview.status).toBe(200);
    const overviewPayload = (await overview.json()) as {
      data: { rows: Array<{ characterId: string; taskCount: number; expEventCount: number }> };
    };
    expect(overviewPayload.data.rows.length).toBeGreaterThan(0);
    const row = overviewPayload.data.rows.find((item) => item.characterId === 'char-read');
    expect(row).toBeDefined();
    expect(row?.taskCount).toBeGreaterThan(0);
    expect(row?.expEventCount).toBeGreaterThan(0);
  });

  it('任务列表：instanceId 只读当前副本；缺省 / 空串及旧式直调读全部副本', async () => {
    for (const task of [
      { id: 'task-read-a', instanceId: 'wsp_read_a', createdAt: 1_700_000_001_000 },
      { id: 'task-read-b', instanceId: 'wsp_read_b', createdAt: 1_700_000_002_000 },
    ]) {
      const write = await fetch(`${baseUrl}/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...task,
          characterId: 'char-read',
          prompt: `副本任务 ${task.id}`,
          status: 'queued',
          output: '',
          startedAt: null,
          endedAt: null,
        }),
      });
      expect(write.status).toBe(200);
      expect(await write.json()).toMatchObject({ success: true });
    }

    const readIds = async (query = ''): Promise<string[]> => {
      const response = await fetch(`${baseUrl}/tasks/char-read${query}`);
      expect(response.status).toBe(200);
      const payload = (await response.json()) as { data: { tasks: Array<{ id: string }> } };
      return payload.data.tasks.map((task) => task.id);
    };

    expect(await readIds('?instanceId=wsp_read_a')).toEqual(['task-read-a']);
    expect(await readIds('?instanceId=wsp_read_b')).toEqual(['task-read-b']);
    const allIds = await readIds();
    expect(allIds).toEqual(['task-read', 'task-read-a', 'task-read-b']);
    expect(await readIds('?instanceId=')).toEqual(allIds);
    expect(storage.loadTasks('char-read').map((task) => task.id)).toEqual(allIds);
  });

  it('坏入参一律 400（不是 200 + 空结果）：角色 id 空白 / 超长、sinceMs 非数、limit 非数', async () => {
    const blankCharacter = await fetch(`${baseUrl}/tasks/%20`);
    expect(blankCharacter.status).toBe(400);
    expect(await blankCharacter.json()).toMatchObject({ success: false });

    const longCharacter = await fetch(`${baseUrl}/tasks/${'x'.repeat(201)}`);
    expect(longCharacter.status).toBe(400);

    const badSince = await fetch(`${baseUrl}/exp-events/char-read?sinceMs=abc`);
    expect(badSince.status).toBe(400);
    expect(await badSince.json()).toMatchObject({ success: false });

    const badLimit = await fetch(`${baseUrl}/tasks/char-read?limit=abc`);
    expect(badLimit.status).toBe(400);
    expect(await badLimit.json()).toMatchObject({ success: false });
  });

  it('存储未附着 → 503（如实说没接上，不返回空态假装正常）', async () => {
    const app = express();
    app.use('/api/storage', createStorageRoutes(null));
    const listener = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const address = listener.address() as AddressInfo;
    const port = `http://127.0.0.1:${address.port}/api/storage`;
    for (const path of ['/tasks/char-read', '/task-stats', '/exp-events/char-read', '/growth-overview']) {
      const response = await fetch(`${port}${path}`);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ success: false, error: 'storage not attached' });
    }
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
});
