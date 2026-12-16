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

/**
 * 真机读口形状（@since task_1797434528762_10 · R2）：夹具逐字段抄自 service 7724 的
 *   `GET /api/tasks/:id/result` / `GET /api/storage/sessions` / `.../events`
 *   （原始回执存档在 reports/ui-ab/2026-12-16-demo-mode-m0/read-port-shapes/）。
 *
 * why 单独一条：上面几条用的是「手写最小夹具」⇒ 读口加了字段 / 改了字段名都不会红；
 *   真机形状一漂，演示面板就会在真机上空转（战报卡空白、剧本缺段）而单测全绿。
 */
test('真机形状：结果信封带 timing/endedAt，task_run 会话行带 participants/eventCount，事件按真类型翻译', async () => {
  const realEnvelope = {
    taskId: 'task_1797429837692_5',
    characterId: 'character_1796624114448_2',
    instanceId: 'wsp_sandbox',
    driver: 'external:xunji',
    status: 'completed',
    failureCode: null,
    reason: null,
    changedFileCount: 3,
    allowEmptyDelivery: false,
    timing: { queuedAt: 1797429837692, startedAt: 1797429837695, completedAt: 1797431653492, durationMs: 1815797 },
    referenceFiles: [],
    workspace: {
      path: '/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797429837692_5/worktree',
      branch: 'stratix/task_1797429837692_5',
      baseCommit: 'f4aa0557d313f660bbdd12f8690c9c86cb9aa96d',
      headCommit: '9553c9bf2fd573ca54c8b1b879d0715eef8874a0',
      wipCommit: '9553c9bf2fd573ca54c8b1b879d0715eef8874a0',
    },
    changes: {
      files: [{ path: 'reports/weak-model/task_1797429837692_5.md', added: 128, removed: 0 }],
      untracked: [],
    },
    verification: {
      command: 'npx jest src/stratix-gateway/mcp/__tests__/mission.test.ts --silent',
      exitCode: 0,
      passed: 236,
      failed: null,
      skipped: null,
      logPath: '/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797429837692_5/delivery.json',
    },
    artifacts: {
      reportPath: null,
      rescueDir: '/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797429837692_5',
      diffPath: '/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797429837692_5/workspace.diff',
      sessionLogPath: '/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797429837692_5/session.log',
    },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    goalTitle: 'mission_create 同毫秒并发互吞修复（试锋）',
    createdAt: 1797429837692,
    startedAt: 1797429837695,
    endedAt: 1797431653492,
  };
  const realSessionRow = {
    id: 'session_task_run_1797429837697_5',
    kind: 'task_run',
    title: '任务执行：mission_create…',
    participants: ['character_1796624114448_2'],
    status: 'closed',
    refId: 'task_1797429837692_5',
    createdAt: 1797429837697,
    lastEventAt: 1797431651703,
    closedAt: 1797431651703,
    eventCount: 27,
    instanceId: 'wsp_sandbox',
  };
  const realEvents = [
    { sessionId: realSessionRow.id, seq: 1, type: 'created', payload: { title: '任务执行：mission_create…', participants: ['character_1796624114448_2'] }, createdAt: 1797429837697 },
    { sessionId: realSessionRow.id, seq: 2, type: 'task_started', payload: { taskId: 'task_1797429837692_5', summary: 'mission_create 同毫秒并发互吞修复（试锋）' }, createdAt: 1797429837716 },
    { sessionId: realSessionRow.id, seq: 3, type: 'step', payload: { label: '工作区已创建', detail: 'stratix/task_1797429837692_5 @ /work' }, createdAt: 1797429839338 },
    { sessionId: realSessionRow.id, seq: 4, type: 'step', payload: { label: '执行开始', detail: 'agent=dsh' }, createdAt: 1797429839358 },
    { sessionId: realSessionRow.id, seq: 25, type: 'output_tail', payload: { text: '70/70 全绿' }, createdAt: 1797431572317 },
    { sessionId: realSessionRow.id, seq: 26, type: 'completed', payload: { summary: '工作区与分支确认：分支 stratix/task_1797429837692_5' }, createdAt: 1797431651695 },
    { sessionId: realSessionRow.id, seq: 27, type: 'closed', payload: { reason: '任务完成' }, createdAt: 1797431651703 },
  ];

  const urls: string[] = [];
  const fetchImpl = jest.fn(async (url: string) => {
    urls.push(url);
    if (url.includes('/api/tasks/task_1797429837692_5/result')) return json(realEnvelope);
    if (url.includes('/api/storage/sessions?')) return json({ sessions: [realSessionRow] });
    if (url.includes('/api/storage/sessions/session_task_run_1797429837697_5/events')) {
      return json({ events: realEvents });
    }
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;

  const loaded = await createDemoTaskPort({ baseUrl: 'http://service.test', fetchImpl }).load('task_1797429837692_5');

  // 信封字段原样透传（战报卡的耗时 / 分支 / 验证都从这里来）。
  expect(loaded.result.status).toBe('completed');
  expect(loaded.result.instanceId).toBe('wsp_sandbox');
  expect(loaded.result.timing?.durationMs).toBe(1815797);
  expect(loaded.result.endedAt).toBe(1797431653492);
  expect(loaded.result.goalTitle).toBe('mission_create 同毫秒并发互吞修复（试锋）');
  expect(loaded.result.verification.failed).toBeNull();
  // 会话事件按真类型翻译（created→接单 / step→施工 / output_tail→施工 / completed→完工）。
  expect(loaded.entries.map((entry) => entry.kind)).toEqual(['spawn', 'work', 'work', 'work', 'done']);
  expect(loaded.entries[0]?.label).toContain('mission_create 同毫秒并发互吞修复');
  expect(loaded.entries[1]?.label).toBe('工作区已创建：stratix/task_1797429837692_5 @ /…');
  expect(loaded.entries[4]?.label).toContain('工作区与分支确认');
  expect(loaded.warning).toBeUndefined();
  expect(urls).toEqual([
    'http://service.test/api/tasks/task_1797429837692_5/result',
    'http://service.test/api/storage/sessions?kind=task_run&limit=200&offset=0',
    'http://service.test/api/storage/sessions/session_task_run_1797429837697_5/events?limit=200&includeRaw=1',
  ]);
});
