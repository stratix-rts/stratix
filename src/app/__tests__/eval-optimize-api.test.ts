/** task_186：真实 HTTP 自循环启动与一键 halt；保留同一内存审计供响应复查。 */

import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import type { CharacterView } from '../../core/types';
import type { TransportEvent } from '../services/cli-transport/transport';
import { createEvalOptimizeLoopService } from '../services/eval-optimize-loop';
import { createTaskEvalOptimizeAgent } from '../services/eval-optimize-agent';
import type { TaskResultEnvelope, TaskResultService } from '../services/task-result';
import { createTaskResultRoutes } from '../../stratix-gateway/api/routes/tasks';

function result(taskId: string): TaskResultEnvelope {
  return {
    taskId, characterId: 'worker', instanceId: 'wsp_api', driver: null, status: 'running', failureCode: null,
    workspace: null, changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [], blockedBy: null, segments: [],
  };
}

test('POST evaluation 启动真实循环，POST evaluation/halt 立即停且两个请求读回同一 halted 现场', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-eval-api-'));
  let started!: () => void;
  const running = new Promise<void>((resolve) => { started = resolve; });
  const loops = createEvalOptimizeLoopService({
    implementer: {
      async run(input) {
        fs.writeFileSync(path.join(root, 'partial.txt'), 'keep\n');
        started();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          input.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('halt')); }, { once: true });
        });
        return { summary: 'unreachable', claimedCompleted: true, usage: { outputEvents: 1 } };
      },
    },
    reviewer: { review: async () => { throw new Error('not reached'); } },
    verifier: { run: async () => [] },
    diffReader: { capture: async () => { throw new Error('not reached'); } },
  });
  const tasks: TaskResultService = {
    get: async (taskId) => result(taskId),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  };
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', createTaskResultRoutes(tasks, loops));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/api/tasks/task_api`;
  try {
    const starting = fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: 'run until halted', implementerId: 'worker', reviewerId: 'reviewer',
        workspace: { cwd: root, branch: 'stratix/task_api', baseCommit: 'a'.repeat(40) },
        verificationCommands: ['true'],
      }),
    });
    await running;
    const haltResponse = await fetch(`${base}/evaluation/halt`, { method: 'POST' });
    const halted = await haltResponse.json() as { success: boolean; data: { status: string; loopId: string; workspace: { cwd: string } } };
    expect(haltResponse.status).toBe(200);
    expect(halted.data).toMatchObject({ status: 'halted', instanceId: 'wsp_api', workspace: { cwd: root } });
    const startResponse = await starting;
    const startedBody = await startResponse.json() as { data: { status: string; loopId: string } };
    expect(startedBody.data).toMatchObject({ status: 'halted', loopId: halted.data.loopId });
    expect(fs.readFileSync(path.join(root, 'partial.txt'), 'utf8')).toBe('keep\n');
    console.log(`[task_186 acceptance] HTTP halt=${halted.data.status}, loop=${halted.data.loopId}, retained=${root}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('task_209：HTTP workerContext 经真实 adapter 渲染进实现者 prompt；坏 context 返回 400', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-eval-api-ctx-'));
  const prompts: string[] = [];
  const agent = createTaskEvalOptimizeAgent({
    resolveCharacter: (id): CharacterView =>
      ({ id, name: id, persona: '', level: 1, experience: 0, agentKind: 'kimi' }),
    createTransport: () => ({
      spawn(prompt: string): AsyncIterable<TransportEvent> {
        prompts.push(prompt);
        return (async function *(): AsyncGenerator<TransportEvent> {
          yield { type: 'message', text: prompt.includes('你是独立复核者') ? '不应发生' : '自称完成' };
          yield { type: 'done', exitCode: 0, text: null, sessionId: null };
        })();
      },
    }),
  });
  const loops = createEvalOptimizeLoopService({
    implementer: agent,
    reviewer: {
      review: async (reviewInput) => ({
        reviewerId: reviewInput.reviewerId, decision: 'rework', summary: '验证缺失，必须返修',
        differences: [], usage: { outputEvents: 0 },
      }),
    },
    verifier: { run: async () => [] },
    diffReader: {
      capture: async (diffInput) => ({
        baseCommit: diffInput.baseCommit, headCommit: '0'.repeat(40), patch: '', truncated: false,
        changes: { files: [], untracked: [] },
      }),
    },
  });
  const tasks: TaskResultService = {
    get: async (taskId) => result(taskId),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  };
  const app = express();
  app.use(express.json());
  app.use('/api/tasks', createTaskResultRoutes(tasks, loops));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}/api/tasks/task_http_ctx`;
  try {
    const good = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: '实现本子任务合同', implementerId: 'worker', reviewerId: 'reviewer',
        workspace: { cwd: root, branch: 'stratix/http_ctx', baseCommit: 'b'.repeat(40) },
        verificationCommands: ['true'], maxAttempts: 1,
        workerContext: {
          projectGoal: 'HTTP-PROJECT-GOAL',
          parentTask: { taskId: 'parent-http', title: '父任务', contractSummary: 'HTTP-PARENT-CONTRACT' },
          completedSiblings: [
            { taskId: 'sib-http', title: '兄弟', deliverySummary: 'HTTP-SIB-DELIVERY', reasoning: 'http-chain' },
          ],
        },
      }),
    });
    expect(good.status).toBe(200);
    const started = await good.json() as { data: { status: string; workerContext: { projectGoal?: string } | null } };
    expect(started.data.status).toBe('needs_human');
    expect(started.data.workerContext?.projectGoal).toBe('HTTP-PROJECT-GOAL');
    // context 不是被路由丢弃：真实 adapter 把分层摘要与只读展开口渲染进了实现者 prompt。
    const implementerPrompt = prompts.find((prompt) => !prompt.includes('你是独立复核者'))!;
    expect(implementerPrompt).toContain('HTTP-PROJECT-GOAL');
    expect(implementerPrompt).toContain('HTTP-PARENT-CONTRACT');
    expect(implementerPrompt).toContain('HTTP-SIB-DELIVERY');
    expect(implementerPrompt).toContain('"mission_id":"parent-http"');
    expect(implementerPrompt).toContain('"task_id":"sib-http"');
    expect(implementerPrompt).toContain('"task_id":"task_http_ctx"');
    expect(implementerPrompt).not.toContain('http-chain');
    // 坏形状 context 直接 400，不能带病进入循环。
    const bad = await fetch(`${base}/evaluation`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: 'x', implementerId: 'worker', reviewerId: 'reviewer',
        workspace: { cwd: root, branch: 'stratix/http_ctx', baseCommit: 'b'.repeat(40) },
        verificationCommands: ['true'],
        workerContext: { completedSiblings: 'not-an-array' },
      }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json() as { success: boolean }).toMatchObject({ success: false });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
