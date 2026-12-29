import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import { createDefaultMcpServer, STRATIX_API_VERSION } from '../server';
import { MCP_SERVER_INSTRUCTIONS, RUNBOOK_LINES } from '../surface-model';
import type { McpHost } from '../types';
import { createWorkRoutes } from '../../service/work-routes';
import { readTaskProgress } from '../tools/task-progress-ledger';

describe('S4 instructions / apiVersion / worker HTTP', () => {
  it('initialize 返回独立 apiVersion 与 surface-model 同源四段 instructions', async () => {
    const host = { getWorldState: () => ({}) } as unknown as McpHost;
    const server = createDefaultMcpServer(host);
    const response = await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const result = response && 'result' in response ? response.result as { apiVersion: string; instructions: string } : null;
    expect(result).not.toBeNull();
    expect(result!.apiVersion).toBe(STRATIX_API_VERSION);
    expect(result!.instructions).toBe(MCP_SERVER_INSTRUCTIONS);
    for (const section of ['■ 一、模型', '■ 二、起步', '■ 三、约定', '■ 四、边界']) expect(result!.instructions).toContain(section);
    for (const line of RUNBOOK_LINES.slice(1)) expect(result!.instructions).toContain(line.split('：').slice(1).join('：'));
  });

  it('/api/work/progress 复用 heartbeat handler 并追加同一进度台账；question 读回答事件', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-work-routes-'));
    const host = {
      dataDir,
      getWorldState: () => ({}),
      heartbeatPullTask: (taskId: string) => ({ ok: true, task_id: taskId, claim_epoch: 1, lease_until: 1234 }),
      readSessions: {
        findSessionByRefId: (taskId: string) => ({ id: 'session_1', refId: taskId, kind: 'task_run' }),
        readSessionEvents: () => [{
          seq: 1, type: 'step', createdAt: 101,
          payload: { label: 'task.question_answered', detail: JSON.stringify({ answer: '按合同 A 继续', task_id: 'task_1' }) },
        }],
      },
    } as unknown as McpHost;
    const app = express();
    app.use(express.json());
    app.use('/api/work', createWorkRoutes(host));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/work`;
    try {
      const progress = await fetch(`${base}/progress`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ task_id: 'task_1', text: '已完成 CLI 接线', percent: 50 }),
      });
      const body = await progress.json() as { ok: boolean; data: { progress_id: string } };
      expect(body.ok).toBe(true);
      expect(body.data.progress_id).toMatch(/^progress_/);
      expect(await readTaskProgress(dataDir, 'task_1')).toEqual([expect.objectContaining({ text: '已完成 CLI 接线', percent: 50 })]);
      const answer = await fetch(`${base}/question?task_id=task_1&after=100`);
      await expect(answer.json()).resolves.toEqual({ ok: true, data: { task_id: 'task_1', answer: '按合同 A 继续', answered_at: 101 } });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
