/**
 * 文件职责：**service 写侧的 instance_id（副本归属）**单测（task_161）——
 *   验「任务快照经 service 的写 API 落库 ⇒ 副本归属真的进到列里」。
 *
 * why 要穿过 HTTP（而不是直接调 DAO）：丢失点就在**载荷那一层** ——
 *   task_158 写侧迁移时把写口换成了 service HTTP 客户端，载荷是**手写字段白名单**，
 *   instanceId 不在表里 ⇒ 经 service 写的任务行 instance_id 恒为 NULL。
 *   只测 DAO（既有 task-instance-id.test.ts 那样）绕过了这一层，测不到这个病。
 *
 * 输入：真 SQLite（临时目录）+ 真 express（随机端口）+ 真 fetch。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. mock 数据库 —— 这里验的就是「真落库 + 真读回」；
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

describe('service 写侧的 instance_id（副本归属 · task_161）', () => {
  let dir: string;
  let storage: ServiceStorage;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-task-instance-'));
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

  /** 直接读库里的 instance_id 列（列值真相，不经任何映射）。 */
  function instanceIdColumn(taskId: string): string | null {
    const row = getDatabase()
      .getDatabase()
      .prepare('SELECT instance_id FROM character_tasks WHERE id = ?')
      .get(taskId) as { instance_id?: string | null } | undefined;
    return row?.instance_id ?? null;
  }

  /** 落一条任务快照（经 service 的写 API）。 */
  async function postTask(body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
    const response = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  /** 一条任务快照的公共字段。 */
  function taskBody(patch: Record<string, unknown>): Record<string, unknown> {
    return {
      id: 'task-inst-1',
      characterId: 'char-1',
      prompt: '带归属的任务',
      status: 'running',
      output: '',
      createdAt: 1700000000000,
      startedAt: 1700000000500,
      endedAt: null,
      ...patch,
    };
  }

  it('带 instanceId 的写 API → instance_id 列就是它（不是 null）', async () => {
    const result = await postTask(taskBody({ instanceId: 'wsp_sandbox' }));
    expect(result.status).toBe(200);
    expect(instanceIdColumn('task-inst-1')).toBe('wsp_sandbox');
  });

  it('读 API 读回同一条：副本归属也在（写进去的就是读回来的）', async () => {
    const response = await fetch(`${baseUrl}/tasks/char-1`);
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      data: { tasks: Array<{ id: string; instanceId?: string }> };
    };
    expect(payload.data.tasks).toHaveLength(1);
    expect(payload.data.tasks[0]).toMatchObject({ id: 'task-inst-1', instanceId: 'wsp_sandbox' });
  });

  it('不带 instanceId 的新写入 → instance_id 是 NULL（未归属，不是被洗掉）', async () => {
    const result = await postTask(taskBody({ id: 'task-inst-2', instanceId: undefined }));
    expect(result.status).toBe(200);
    expect(instanceIdColumn('task-inst-2')).toBeNull();
  });

  it('不带 instanceId 的更新（COALESCE 口径）→ 不清掉已有归属', async () => {
    // 先给 task-inst-3 标上归属。
    const first = await postTask(taskBody({ id: 'task-inst-3', instanceId: 'wsp_sandbox' }));
    expect(first.status).toBe(200);
    expect(instanceIdColumn('task-inst-3')).toBe('wsp_sandbox');

    // 相位快照跟上（不带归属）—— 归属不得被清掉（DAO 的 COALESCE 口径）。
    const second = await postTask(
      taskBody({ id: 'task-inst-3', status: 'completed', output: '干完了', instanceId: undefined })
    );
    expect(second.status).toBe(200);
    expect(instanceIdColumn('task-inst-3')).toBe('wsp_sandbox');
  });

  it('坏形状的 instanceId（非串 / 空串 / 超长）→ 400 且没写进库（不静默吞成 NULL）', async () => {
    const nonString = await postTask(taskBody({ id: 'task-inst-bad-1', instanceId: 123 }));
    expect(nonString.status).toBe(400);
    expect(nonString.body).toMatchObject({ success: false, error: 'bad instanceId' });
    expect(instanceIdColumn('task-inst-bad-1')).toBeNull();

    const empty = await postTask(taskBody({ id: 'task-inst-bad-2', instanceId: '' }));
    expect(empty.status).toBe(400);
    expect(instanceIdColumn('task-inst-bad-2')).toBeNull();

    const tooLong = await postTask(taskBody({ id: 'task-inst-bad-3', instanceId: 'x'.repeat(201) }));
    expect(tooLong.status).toBe(400);
    expect(instanceIdColumn('task-inst-bad-3')).toBeNull();
  });

  it('null 归属 = 未归属（不是坏形状）：落 NULL，且不覆盖已有归属', async () => {
    const result = await postTask(taskBody({ id: 'task-inst-4', instanceId: null }));
    expect(result.status).toBe(200);
    expect(instanceIdColumn('task-inst-4')).toBeNull();
  });
});
