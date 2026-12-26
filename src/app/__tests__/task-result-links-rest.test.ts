/**
 * task_1798285067365_129 · 演示 M1-C：REST 读口（/api/tasks）的 links 折叠证据。
 *
 * 生产接线：`src/stratix-gateway/index.ts:1524` 把**装饰后**的 TaskResultService（组合根读
 * 外链账本折叠 links 进信封，`decorateTaskResultServiceWithLinks`）传给
 * `createTaskResultRoutes` ⇒ 三个读端点（GET /:id/result、/:id/wait、/）的响应信封自动带
 * 回填过的 links；没回填过的任务 = 信封没有 links 键（不造 `{}: links: null` 噪声）。
 * 账本本身由 stratix_task_attach_link 维护（见 `src/stratix-gateway/mcp/__tests__/task-links.test.ts`）。
 */

import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { attachTaskLink, taskLinkPrUrlFromLedger } from '../../stratix-gateway/mcp/tools/task-links';
import { createTaskResultRoutes } from '../../stratix-gateway/api/routes/tasks';
import { decorateTaskResultServiceWithLinks } from '../../stratix-gateway/mcp/tools/task-links';
import type { TaskResultEnvelope, TaskResultService } from '../services/task-result';

function envelope(taskId: string): TaskResultEnvelope {
  return {
    taskId, characterId: 'worker', instanceId: 'wsp_api', driver: null, status: 'completed', failureCode: null,
    workspace: { path: `/tmp/${taskId}`, branch: 'feat/rest', baseCommit: 'a'.repeat(40), headCommit: 'b'.repeat(40), wipCommit: null },
    changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [], blockedBy: null, segments: [],
  };
}

/** 内存版 TaskResultService：get/list 直读夹具（wait 复用 get）。 */
function memoryService(store: Map<string, TaskResultEnvelope>): TaskResultService {
  return {
    async get(taskId) { return store.get(taskId) ?? null; },
    async wait(taskId) {
      const found = store.get(taskId);
      return found ? { result: found, timedOut: false } : null;
    },
    async list(filter) {
      const all = [...store.values()];
      const limit = filter.limit ?? 20;
      const start = filter.cursor === undefined ? 0 : all.findIndex((item) => item.taskId === filter.cursor) + 1;
      const page = all.slice(start, start + limit);
      return {
        tasks: page,
        nextCursor: start + limit < all.length ? page[page.length - 1]!.taskId : null,
      };
    },
  };
}

test('REST 读口折叠：get 响应带回填的 links.pr；没回填的任务信封不带 links 键', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-task-links-rest-'));
  const store = new Map<string, TaskResultEnvelope>([
    ['task_with_pr', envelope('task_with_pr')],
    ['task_bare', envelope('task_bare')],
  ]);
  attachTaskLink(dataDir, { taskId: 'task_with_pr', url: 'https://github.com/stratix-rts/stratix/pull/7' }, 1000);

  const app = express();
  app.use('/api/tasks', createTaskResultRoutes(decorateTaskResultServiceWithLinks(memoryService(store), { dataDir })));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/api/tasks`;
  try {
    const withPr = await (await fetch(`${base}/task_with_pr/result`)).json() as { data: { links?: { pr?: string } } };
    expect(withPr.data.links?.pr).toBe('https://github.com/stratix-rts/stratix/pull/7');

    const bare = await (await fetch(`${base}/task_bare/result`)).json() as { data: Record<string, unknown> };
    expect(Object.prototype.hasOwnProperty.call(bare.data, 'links')).toBe(false);

    // 判据同源：折叠口径 = 引擎读口从账本推出的 PR URL。
    const ledger = JSON.parse(fs.readFileSync(path.join(dataDir, 'task-links.json'), 'utf8')) as Parameters<typeof taskLinkPrUrlFromLedger>[0];
    expect(taskLinkPrUrlFromLedger(ledger, 'task_with_pr')).toBe('https://github.com/stratix-rts/stratix/pull/7');
    expect(taskLinkPrUrlFromLedger(ledger, 'task_bare')).toBeNull();
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
