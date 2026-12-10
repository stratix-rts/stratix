/** task_185：看板只读 HTTP 客户端的 URL、信封透传与错误语义。 */

import { createTaskBoardClient } from '../services/task-board-client';
import type { TaskResultEnvelope } from '../services/task-result';

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ success: status < 400, data }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const result = {
  taskId: 'task_1', characterId: 'ch_1', instanceId: 'wsp_1', driver: 'ui',
  status: 'queued', failureCode: null, workspace: null,
  changes: { files: [], untracked: [] },
  verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
  artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
  dependsOn: [], blockedBy: null, segments: [],
} satisfies TaskResultEnvelope;

test('list/get/readOutput 只调用既有 GET API，信封原样透传', async () => {
  const calls: string[] = [];
  const client = createTaskBoardClient({
    baseUrl: 'http://127.0.0.1:7524/',
    fetchImpl: async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/result')) return json(result);
      if (url.includes('/output')) return json({ taskId: 'task_1', output: 'raw\noutput' });
      return json({ tasks: [result], nextCursor: 'cursor-2' });
    },
  });
  await expect(client.list('active', 'cursor 1', 20)).resolves.toEqual({ tasks: [result], nextCursor: 'cursor-2' });
  await expect(client.get('task_1')).resolves.toEqual(result);
  await expect(client.readOutput('task_1')).resolves.toBe('raw\noutput');
  expect(calls[0]).toBe('http://127.0.0.1:7524/api/tasks?view=active&limit=20&cursor=cursor+1');
  expect(calls[1]).toBe('http://127.0.0.1:7524/api/tasks/task_1/result');
  expect(calls[2]).toBe('http://127.0.0.1:7524/api/storage/tasks/task_1/output');
});

test('haltEvaluation 使用专用 POST，不伪装成 GET/cancel', async () => {
  const calls: Array<{ url: string; method?: string }> = [];
  const client = createTaskBoardClient({
    baseUrl: 'http://127.0.0.1:7524',
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), method: init?.method });
      return json({ loopId: 'eval_1', status: 'halted' });
    },
  });
  await expect(client.haltEvaluation('task_1')).resolves.toEqual({ loopId: 'eval_1', status: 'halted' });
  expect(calls).toEqual([{ url: 'http://127.0.0.1:7524/api/tasks/task_1/evaluation/halt', method: 'POST' }]);
});

test('HTTP/业务错误如实抛出，不把失败变成空看板', async () => {
  const client = createTaskBoardClient({
    fetchImpl: async () => new Response(JSON.stringify({ success: false, error: 'database unavailable' }), { status: 503 }),
  });
  await expect(client.list('done')).rejects.toThrow('database unavailable');
});

test('原始输出 null 是合法空态，非法形状明确拒绝', async () => {
  const empty = createTaskBoardClient({ fetchImpl: async () => json({ output: null }) });
  await expect(empty.readOutput('task_1')).resolves.toBeNull();
  const malformed = createTaskBoardClient({ fetchImpl: async () => json({ output: 42 }) });
  await expect(malformed.readOutput('task_1')).rejects.toThrow('非法内容');
});
