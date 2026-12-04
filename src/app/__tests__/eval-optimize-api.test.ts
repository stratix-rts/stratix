/** task_186：真实 HTTP 自循环启动与一键 halt；保留同一内存审计供响应复查。 */

import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import { createEvalOptimizeLoopService } from '../services/eval-optimize-loop';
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
