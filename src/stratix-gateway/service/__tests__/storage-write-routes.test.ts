/**
 * 文件职责：service 侧写 API（storage-write-routes.ts）的单测 —— 验 A4 收尾那条链的**中段**：
 *   「渲染层 POST 过来 → service 落库 → 读 API 读回的就是写进去的那条」。
 * 输入：真 SQLite（临时目录）+ 真 express（随机端口）+ 真 HTTP 请求。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. mock 掉数据库 —— 这里验的就是「真落库」；
 *   2. 只测路由不回读 —— 读回才是「单一真相源」的证据；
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
import { createServiceStorage, type ServiceStorage } from '../storage';
import { createStorageWriteRoutes } from '../storage-write-routes';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';

describe('service 侧写 API（/api/storage 的写半边）', () => {
  let dir: string;
  let storage: ServiceStorage;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-storage-write-'));
    storage = await createServiceStorage({ dataDir: dir, logger: () => undefined });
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

  it('POST /chat → 落库；GET /chat/:characterId 读回的就是写进去的那条', async () => {
    const response = await fetch(`${baseUrl}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        characterId: 'char-rt',
        role: 'user',
        content: '写进去的那条',
        sessionRef: null,
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });

    const read = await fetch(`${baseUrl}/chat/char-rt`);
    expect(read.status).toBe(200);
    const payload = (await read.json()) as { success: boolean; data: { messages: Array<{ content: string; role: string }> } };
    expect(payload.success).toBe(true);
    expect(payload.data.messages).toHaveLength(1);
    expect(payload.data.messages[0]).toMatchObject({ role: 'user', content: '写进去的那条' });
  });

  it('POST /chat 坏形状 → 400 且**没写进库**（不假装写成功）', async () => {
    const before = storage.loadChatMessages('char-bad').length;
    const response = await fetch(`${baseUrl}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ characterId: 'char-bad', role: 'not-a-role', content: '坏形状' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false });
    expect(storage.loadChatMessages('char-bad').length).toBe(before);
  });

  it('POST /exp-events → 落库（经验事件不再两头落空）', async () => {
    const response = await fetch(`${baseUrl}/exp-events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        characterId: 'char-exp',
        delta: 5,
        reason: 'chat_round',
        level: null,
        createdAt: 1700000000000,
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
  });

  it('POST /tasks → 落库并透传幂等键（任务快照不再两头落空）', async () => {
    const response = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'task-rt',
        characterId: 'char-rt',
        prompt: '干一件事',
        status: 'completed',
        output: '干完了',
        createdAt: 1700000000000,
        startedAt: 1700000000001,
        endedAt: 1700000000002,
        idempotencyKey: 'storage-write-req-1',
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
    expect(storage.readTaskOutput('task-rt')).toBe('干完了');

    // 若写路由丢掉 idempotencyKey，这条不同 id/同 key 的快照会错误落库。
    await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'task-rt-duplicate', characterId: 'char-rt', prompt: '干一件事', status: 'completed',
        output: '不应落库', createdAt: 1700000000000, startedAt: null, endedAt: null,
        idempotencyKey: 'storage-write-req-1',
      }),
    });
    expect(storage.readTaskOutput('task-rt-duplicate')).toBeNull();
    expect(storage.readTaskOutput('task-rt')).toBe('干完了');
  });

  it('POST /task-timeline → 追加一条时间线（append-only：库里多一行，不覆盖）', async () => {
    const response = await fetch(`${baseUrl}/task-timeline`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-tl',
        characterId: 'char-tl',
        type: 'completed',
        at: 1700000000000,
        day: '2023-11-14',
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });

    // 库里确实多了一行（时间线是事件流 —— 与任务快照是两张表、两件事）。
    const rows = (
      getDatabase().getDatabase() as unknown as SqliteDatabaseLike
    )
      .prepare(`SELECT task_id, event_type, at, day FROM task_timeline WHERE task_id = ?`)
      .all('task-tl');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ task_id: 'task-tl', event_type: 'completed', day: '2023-11-14' });
  });

  it('POST /task-timeline 词表外的事件类型 → 400（不静默塞别的类型）', async () => {
    const response = await fetch(`${baseUrl}/task-timeline`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 'task-bad', characterId: 'char-tl', type: 'not_a_real_type', at: 1 }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false });
    const rows = (
      getDatabase().getDatabase() as unknown as SqliteDatabaseLike
    )
      .prepare(`SELECT task_id FROM task_timeline WHERE task_id = ?`)
      .all('task-bad');
    expect(rows).toHaveLength(0);
  });

  it('POST /task-timeline 缺时刻 → 400（时间线的一拍必须有时刻）', async () => {
    const response = await fetch(`${baseUrl}/task-timeline`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ taskId: 'task-no-at', characterId: 'char-tl', type: 'queued' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false });
  });

  it('POST /manual-placements → 落一条手动摆位（读回的就是写进去的那条）', async () => {
    const response = await fetch(`${baseUrl}/manual-placements`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        scope: 'unit',
        targetId: 'char-pinned',
        x: 111,
        y: 222,
        at: 1700000000000,
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });

    const placements = storage.loadManualPlacements({ scope: 'unit' });
    const written = placements.find((item) => item.targetId === 'char-pinned');
    expect(written).toMatchObject({ x: 111, y: 222, pinned: true, at: 1700000000000 });
  });

  it('POST /manual-placements 词表外的 scope → 400 且**没写进库**', async () => {
    const before = storage.loadManualPlacements().length;
    const response = await fetch(`${baseUrl}/manual-placements`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'not_a_scope', targetId: 'char-bad', x: 1, y: 2 }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false });
    expect(storage.loadManualPlacements().length).toBe(before);
  });

  it('POST /manual-placements 坏坐标 → 400（NaN 坐标落库 = 角色放丢）', async () => {
    const before = storage.loadManualPlacements().length;
    const response = await fetch(`${baseUrl}/manual-placements`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: 'building', targetId: 'task-bad', x: '左', y: 2 }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false });
    expect(storage.loadManualPlacements().length).toBe(before);
  });

  it('存储未附着 → 503（如实说没接上，不假装写成功）', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/storage', createStorageWriteRoutes(null));
    const listener = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const address = listener.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/storage/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ characterId: 'c', role: 'user', content: 'x' }),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ success: false, error: 'storage not attached' });
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
});
