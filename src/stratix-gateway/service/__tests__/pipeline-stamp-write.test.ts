/**
 * 文件职责：**service 写侧的 pipeline_id 落库**单测（task_160）—— 验站任务标记那条链的**服务侧**：
 *   经 service 的写 API（POST /api/storage/tasks）带 pipelineId 落库 ⇒ character_tasks.pipeline_id
 *   真有值（不是 null / 不是空串），且后续相位快照（不带 pipelineId）**不抹掉**它（CASE 守卫）。
 *
 * why 要在 service 侧验：站任务标记的写口已改指 service（A3 之后 preload 的 game:saveTask 退役）——
 *   这条链能不能落库，取决于 service 的写 API 认不认 pipeline_id 这一列。
 *
 * 输入：真 SQLite（临时目录）+ 真 express（随机端口）+ 真 fetch。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. mock 数据库 —— 这里验的就是「真落库」；
 *   2. 只断言 HTTP 响应 —— 响应说「写成功」不算数，要看**列里有没有值**。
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

describe('service 写侧的 pipeline_id 落库（task_160）', () => {
  let dir: string;
  let storage: ServiceStorage;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-pipeline-stamp-'));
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

  /** 直接读库里的 pipeline_id 列（列值真相，不经任何映射）。 */
  function pipelineIdColumn(taskId: string): string | null {
    const row = getDatabase()
      .getDatabase()
      .prepare('SELECT pipeline_id FROM character_tasks WHERE id = ?')
      .get(taskId) as { pipeline_id?: string | null } | undefined;
    return row?.pipeline_id ?? null;
  }

  /** 落一条任务快照（经 service 的写 API）。 */
  async function postTask(body: Record<string, unknown>): Promise<number> {
    const response = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return response.status;
  }

  it('带 pipelineId 的写 API → pipeline_id 列真有值（不是 null / 空串）', async () => {
    const status = await postTask({
      id: 'task-stamp-1',
      characterId: 'char-1',
      prompt: '站任务',
      status: 'running',
      output: '',
      createdAt: 1700000000000,
      startedAt: 1700000000500,
      endedAt: null,
      pipelineId: 'pipeline_demo',
    });
    expect(status).toBe(200);
    expect(pipelineIdColumn('task-stamp-1')).toBe('pipeline_demo');
  });

  it('相位快照（不带 pipelineId）不抹掉已标记的归属（CASE 守卫在 service 侧也成立）', async () => {
    const status = await postTask({
      id: 'task-stamp-1',
      characterId: 'char-1',
      prompt: '站任务',
      status: 'completed',
      output: '干完了',
      createdAt: 1700000000000,
      startedAt: 1700000000500,
      endedAt: 1700000009000,
    });
    expect(status).toBe(200);
    // 归属还在，相位推进也生效了。
    expect(pipelineIdColumn('task-stamp-1')).toBe('pipeline_demo');
    const row = getDatabase()
      .getDatabase()
      .prepare('SELECT status FROM character_tasks WHERE id = ?')
      .get('task-stamp-1') as { status?: string } | undefined;
    expect(row?.status).toBe('completed');
  });

  it('读 API 读回同一条：带 pipelineId 的任务行（写进去的就是读回来的）', async () => {
    const response = await fetch(`${baseUrl}/tasks/char-1`);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      data: { tasks: Array<{ id: string; pipelineId?: string; status: string }> };
    };
    expect(payload.data.tasks).toHaveLength(1);
    expect(payload.data.tasks[0]).toMatchObject({ id: 'task-stamp-1', pipelineId: 'pipeline_demo' });
  });

  it('坏形状：pipelineId 超长（>200）→ 400 且没写进库（不假装写成功）', async () => {
    const status = await postTask({
      id: 'task-stamp-bad',
      characterId: 'char-1',
      prompt: '坏形状',
      status: 'running',
      output: '',
      createdAt: 1700000000000,
      startedAt: null,
      endedAt: null,
      pipelineId: 'x'.repeat(201),
    });
    expect(status).toBe(400);
    expect(pipelineIdColumn('task-stamp-bad')).toBeNull();
  });
});
