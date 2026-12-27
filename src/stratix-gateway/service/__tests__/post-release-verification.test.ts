import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  DEFAULT_REQUIRED_TOOLS,
  runPostReleaseVerification,
  type PostReleaseAudit,
} from '../post-release-verification';

const COMMIT = 'a'.repeat(40);
const OTHER_COMMIT = 'b'.repeat(40);
const MCP_URL = 'http://127.0.0.1:7724/mcp';
const TASK_ID = 'task_release_check';

interface Evidence {
  health: Record<string, unknown>;
  tools: string[];
  task: any;
}

interface FakeFetchOptions {
  healthReply?: Response;
  toolsReply?: Response;
  resultReply?: Response;
  healthError?: Error;
  toolsError?: Error;
  resultError?: Error;
}

function validEvidence(): Evidence {
  return {
    health: {
      status: 'ok',
      timestamp: 100,
      mode: 'standalone',
      services: { http: 'running' },
      commit: COMMIT,
      startedAt: 123456,
      build: {
        taskEngine: {
          packageName: '@stratix-rts/task-engine',
          status: 'fresh',
          fresh: true,
          sourceFingerprint: 'f'.repeat(64),
          distFingerprint: 'f'.repeat(64),
          packageDir: '/repo/packages/task-engine',
          detail: 'dist 指纹与源码指纹一致',
        },
      },
    },
    tools: [...DEFAULT_REQUIRED_TOOLS],
    task: {
      taskId: TASK_ID,
      status: 'completed',
      failureCode: null,
      workspace: { baseCommit: COMMIT },
      g2: {
        status: 'passed',
        verification: [{ command: 'npm test', exitCode: 0, timedOut: false }],
      },
      writeScope: { status: 'passed' },
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function rpcResult(result: unknown): Response {
  return jsonResponse({ jsonrpc: '2.0', id: 1, result });
}

function makeFetch(evidence: Evidence, options: FakeFetchOptions = {}): jest.MockedFunction<typeof fetch> {
  const fetchFn = jest.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url === 'http://127.0.0.1:7724/health') {
      if (options.healthError) throw options.healthError;
      return options.healthReply ?? jsonResponse(evidence.health);
    }
    expect(url).toBe(MCP_URL);
    const request = JSON.parse(String(init?.body)) as {
      method: string;
      params?: { name?: string; arguments?: { task_id?: string } };
    };
    if (request.method === 'tools/list') {
      if (options.toolsError) throw options.toolsError;
      return options.toolsReply ?? rpcResult({ tools: evidence.tools.map((name) => ({ name })) });
    }
    expect(request).toMatchObject({
      method: 'tools/call',
      params: { name: 'stratix_task_result', arguments: { task_id: TASK_ID } },
    });
    if (options.resultError) throw options.resultError;
    return options.resultReply ?? rpcResult({
      content: [],
      structuredContent: { ok: true, data: evidence.task },
    });
  });
  return fetchFn as unknown as jest.MockedFunction<typeof fetch>;
}

describe('post-release verification', () => {
  let temporaryDirectory: string;
  let auditFile: string;

  beforeEach(async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-post-release-test-'));
    auditFile = path.join(temporaryDirectory, 'audit.json');
  });

  afterEach(async () => {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });

  async function runGate(
    fetchFn: typeof fetch,
    overrides: Partial<Parameters<typeof runPostReleaseVerification>[0]> = {}
  ): Promise<PostReleaseAudit> {
    const timestamps = [1_000, 2_000];
    return runPostReleaseVerification({
      mcpUrl: MCP_URL,
      expectedCommit: COMMIT,
      taskId: TASK_ID,
      auditFile,
      fetchFn,
      now: () => timestamps.shift() ?? 2_000,
      ...overrides,
    });
  }

  async function expectFailureAudit(audit: PostReleaseAudit): Promise<void> {
    expect(audit.ok).toBe(false);
    const persisted = JSON.parse(await fs.readFile(auditFile, 'utf8')) as PostReleaseAudit;
    expect(persisted).toEqual(audit);
    expect(persisted.ok).toBe(false);
  }

  it('全部证据满足时通过并原子落审计，只读 result 不派单', async () => {
    const evidence = validEvidence();
    const fetchFn = makeFetch(evidence);

    const audit = await runGate(fetchFn);

    expect(audit.ok).toBe(true);
    expect(audit).toMatchObject({
      expectedCommit: COMMIT,
      observedCommit: COMMIT,
      serviceStartedAt: 123456,
      mcpUrl: MCP_URL,
      requiredTools: [...DEFAULT_REQUIRED_TOOLS],
      observedTools: [...DEFAULT_REQUIRED_TOOLS],
      taskId: TASK_ID,
      taskStatus: 'completed',
      startedAt: '1970-01-01T00:00:01.000Z',
      finishedAt: '1970-01-01T00:00:02.000Z',
    });
    expect(audit.checks.every((check) => check.ok)).toBe(true);
    expect(audit.observedTaskEngineBuild).toEqual({
      status: 'fresh',
      fresh: true,
      sourceFingerprint: 'f'.repeat(64),
      distFingerprint: 'f'.repeat(64),
    });
    expect(JSON.parse(await fs.readFile(auditFile, 'utf8'))).toEqual(audit);
    expect(await fs.readdir(temporaryDirectory)).toEqual(['audit.json']);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    const methods = fetchFn.mock.calls.map((call) =>
      call[1]?.body ? (JSON.parse(String(call[1].body)) as { method: string }).method : 'GET');
    expect(methods).toEqual(['GET', 'tools/list', 'tools/call']);
  });

  const failureCases: Array<{
    title: string;
    mutate: (evidence: Evidence) => void;
    check: string;
    reason: string | RegExp;
  }> = [
    {
      title: 'commit 不符',
      mutate: (evidence) => { evidence.health.commit = OTHER_COMMIT; },
      check: 'health.commit',
      reason: OTHER_COMMIT,
    },
    {
      title: 'commit 缺失',
      mutate: (evidence) => { delete evidence.health.commit; },
      check: 'health.commit',
      reason: '缺失或不是字符串',
    },
    {
      title: 'startedAt 非法',
      mutate: (evidence) => { evidence.health.startedAt = 'today'; },
      check: 'health.startedAt',
      reason: '有限数字',
    },
    {
      title: '缺工具',
      mutate: (evidence) => { evidence.tools = evidence.tools.filter((name) => name !== 'stratix_task_wait'); },
      check: 'mcp.requiredTools',
      reason: 'stratix_task_wait',
    },
    {
      title: '返回了别的任务',
      mutate: (evidence) => { evidence.task.taskId = 'task_other'; },
      check: 'task.identity',
      reason: 'task_other',
    },
    {
      title: '任务非 completed',
      mutate: (evidence) => { evidence.task.status = 'failed'; },
      check: 'task.status',
      reason: /completed.*failed/,
    },
    {
      title: 'failureCode 非空',
      mutate: (evidence) => { evidence.task.failureCode = 'verification_failed'; },
      check: 'task.failureCode',
      reason: 'verification_failed',
    },
    {
      title: 'baseCommit 不符',
      mutate: (evidence) => { evidence.task.workspace.baseCommit = OTHER_COMMIT; },
      check: 'task.baseCommit',
      reason: OTHER_COMMIT,
    },
    {
      title: 'G2 失败',
      mutate: (evidence) => { evidence.task.g2.status = 'failed'; },
      check: 'task.g2',
      reason: /passed.*failed/,
    },
    {
      title: 'writeScope 失败',
      mutate: (evidence) => { evidence.task.writeScope.status = 'failed'; },
      check: 'task.writeScope',
      reason: /passed.*failed/,
    },
    {
      title: '没有验证记录',
      mutate: (evidence) => { evidence.task.g2.verification = []; },
      check: 'task.g2.verification',
      reason: '至少需要一条',
    },
    {
      title: '验证非零退出',
      mutate: (evidence) => { evidence.task.g2.verification[0].exitCode = 2; },
      check: 'task.g2.verification.exitCode',
      reason: '[0]=2',
    },
    {
      title: '验证超时',
      mutate: (evidence) => { evidence.task.g2.verification[0].timedOut = true; },
      check: 'task.g2.verification.timedOut',
      reason: '[0]',
    },
    {
      title: 'task-engine 构建证据缺失',
      mutate: (evidence) => { delete evidence.health.build; },
      check: 'health.build.taskEngine',
      reason: '缺失或缺少 status',
    },
    {
      title: 'task-engine dist 旧于源码（stale）',
      mutate: (evidence) => {
        evidence.health.build = { taskEngine: {
          packageName: '@stratix-rts/task-engine',
          status: 'stale',
          fresh: false,
          sourceFingerprint: 'a'.repeat(64),
          distFingerprint: 'b'.repeat(64),
          packageDir: '/repo/packages/task-engine',
          detail: `dist 指纹 ${'b'.repeat(64)} 与源码指纹 ${'a'.repeat(64)} 不一致：旧 dist + 新 src`,
        } };
      },
      check: 'health.build.taskEngine.fresh',
      reason: /status=stale.*旧 dist \+ 新 src/,
    },
    {
      title: 'task-engine 缺 dist manifest',
      mutate: (evidence) => {
        evidence.health.build = { taskEngine: {
          packageName: '@stratix-rts/task-engine',
          status: 'dist-manifest-missing',
          fresh: null,
          sourceFingerprint: 'a'.repeat(64),
          distFingerprint: null,
          packageDir: '/repo/packages/task-engine',
          detail: 'dist/build-manifest.json 缺失：dist 早于指纹门禁构建',
        } };
      },
      check: 'health.build.taskEngine.fresh',
      reason: /status=dist-manifest-missing.*缺失/,
    },
    {
      title: 'task-engine 构建证据不可读',
      mutate: (evidence) => {
        evidence.health.build = { taskEngine: {
          packageName: '@stratix-rts/task-engine',
          status: 'dist-manifest-unreadable',
          fresh: null,
          sourceFingerprint: 'a'.repeat(64),
          distFingerprint: null,
          packageDir: '/repo/packages/task-engine',
          detail: 'dist/build-manifest.json 不可读/不合法：JSON 解析失败',
        } };
      },
      check: 'health.build.taskEngine.fresh',
      reason: 'dist-manifest-unreadable',
    },
  ];

  it.each(failureCases)('$title 时失败、说明原因并写审计', async ({ mutate, check, reason }) => {
    const evidence = validEvidence();
    mutate(evidence);

    const audit = await runGate(makeFetch(evidence));

    const failed = audit.checks.find((item) => item.name === check);
    expect(failed).toBeDefined();
    expect(failed?.ok).toBe(false);
    expect(failed?.detail).toMatch(reason);
    await expectFailureAudit(audit);
  });

  const transportCases: Array<{
    title: string;
    options: FakeFetchOptions;
    check: 'health.request' | 'mcp.tools' | 'task.result';
    reason: string | RegExp;
  }> = [
    {
      title: 'health 网络错误',
      options: { healthError: new Error('connection refused') },
      check: 'health.request',
      reason: /health 网络错误.*connection refused/,
    },
    {
      title: 'health 协议错误',
      options: { healthReply: jsonResponse([]) },
      check: 'health.request',
      reason: '响应顶层必须是 JSON 对象',
    },
    {
      title: 'tools/list 网络错误',
      options: { toolsError: new Error('socket closed') },
      check: 'mcp.tools',
      reason: /tools\/list 网络错误.*socket closed/,
    },
    {
      title: 'tools/list JSON-RPC 错误',
      options: {
        toolsReply: jsonResponse({
          jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'registry broken' },
        }),
      },
      check: 'mcp.tools',
      reason: 'registry broken',
    },
    {
      title: 'task result 网络错误',
      options: { resultError: new Error('timeout') },
      check: 'task.result',
      reason: /tools\/call 网络错误.*timeout/,
    },
    {
      title: 'task result 工具失败信封',
      options: {
        resultReply: rpcResult({
          isError: true,
          content: [],
          structuredContent: {
            ok: false,
            error: { code: 'task_not_found', message: '任务不存在' },
          },
        }),
      },
      check: 'task.result',
      reason: /task_not_found.*任务不存在/,
    },
  ];

  it.each(transportCases)('$title 非零结论且仍生成失败审计', async ({ options, check, reason }) => {
    const audit = await runGate(makeFetch(validEvidence(), options));

    expect(audit.checks.find((item) => item.name === check)).toMatchObject({ ok: false });
    expect(audit.checks.find((item) => item.name === check)?.detail).toMatch(reason);
    await expectFailureAudit(audit);
  });

  it('required-tool 可扩展默认清单', async () => {
    const evidence = validEvidence();
    evidence.tools.push('stratix_release_evidence');
    const fetchFn = makeFetch(evidence);

    const audit = await runGate(fetchFn, {
      mcpUrl: 'http://127.0.0.1:7724/mcp',
      requiredTools: [...DEFAULT_REQUIRED_TOOLS, 'stratix_release_evidence'],
    });

    expect(audit.ok).toBe(true);
    expect(audit.requiredTools).toContain('stratix_release_evidence');
  });
});
