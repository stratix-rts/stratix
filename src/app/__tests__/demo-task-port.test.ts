/** M0 演示读取口：只发 GET，结果信封与 task_run 原样对齐。 */

import { createDemoTaskPort } from '../demo/demo-task-port';
import type { TaskResultEnvelope } from '../services/task-result';

const envelope: TaskResultEnvelope = {
  taskId: 'task_http', characterId: 'ch_http', instanceId: 'wsp_http', status: 'completed', failureCode: null, driver: null,
  workspace: { path: '/work/http', branch: 'feat/http', baseCommit: 'a', headCommit: 'b', wipCommit: null },
  changes: { files: [{ path: 'real.ts', added: 2, removed: 1 }], untracked: [] },
  verification: { command: 'npm test', exitCode: 0, passed: 1, failed: 0, skipped: null, logPath: '/tmp/log' },
  artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: '/tmp/log' },
  dependsOn: [], blockedBy: null, segments: [],
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(status === 200 ? { success: true, data } : { success: false, error: 'read failed' }), {
    status, headers: { 'content-type': 'application/json' },
  });
}

test('load 先读结果信封，再按 refId 找真实 task_run 并翻译事件；所有请求都是 GET', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith('/api/tasks/task_http/result')) return json(envelope);
    if (url.includes('/api/storage/sessions?')) {
      return json({ sessions: [
        { id: 'other', kind: 'task_run', refId: 'task_other' },
        { id: 'session_http', kind: 'task_run', refId: 'task_http' },
      ] });
    }
    if (url.includes('/api/storage/sessions/session_http/events')) {
      return json({ events: [
        { sessionId: 'session_http', seq: 2, type: 'task_started', payload: { summary: 'HTTP 真实任务' }, createdAt: 1000 },
        { sessionId: 'session_http', seq: 3, type: 'step', payload: { label: '验证', detail: 'npm test' }, createdAt: 2000 },
        { sessionId: 'session_http', seq: 4, type: 'completed', payload: { summary: '完成' }, createdAt: 3000 },
      ] });
    }
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  const port = createDemoTaskPort({ baseUrl: 'http://service.test/', fetchImpl });
  const loaded = await port.load('task_http');
  expect(loaded.result).toEqual(envelope);
  expect(loaded.entries.map((entry) => [entry.kind, entry.at, entry.label])).toEqual([
    ['spawn', 1000, 'HTTP 真实任务'],
    ['work', 2000, '验证：npm test'],
    ['done', 3000, '完成'],
  ]);
  expect(calls.map((call) => call.init?.method)).toEqual(['GET', 'GET', 'GET']);
  expect(calls.some((call) => call.url.includes('session_other'))).toBe(false);
});

test('会话读取失败时保留真实结果信封并返回可见警告，不造会话', async () => {
  const fetchImpl = jest.fn(async (url: string) => {
    if (url.endsWith('/result')) return json(envelope);
    return json({}, 500);
  }) as unknown as typeof fetch;
  const loaded = await createDemoTaskPort({ baseUrl: 'http://service.test', fetchImpl }).load('task_http');
  expect(loaded.result.status).toBe('completed');
  expect(loaded.entries).toEqual([]);
  expect(loaded.warning).toContain('会话回放不可用');
});

test('结果 404 直接报错，不继续读会话', async () => {
  const fetchImpl = jest.fn(async () => json({}, 404)) as unknown as typeof fetch;
  await expect(createDemoTaskPort({ baseUrl: 'http://service.test', fetchImpl }).load('missing'))
    .rejects.toThrow('HTTP 404');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
