import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';

import type { CharacterView, UnitView } from '../../core/types';
import { createTeamPlanRoutes } from '../../stratix-gateway/api/routes/team-plans';
import { generateTeamPlan, createTeamPlanService, type TeamPlanCreateInput } from '../services/team-plan';
import { createTeamPlanClient, TeamPlanClientError } from '../services/team-plan-client';

const INSTANCE = 'wsp_client';

function character(id: string, name: string): CharacterView {
  return { id, name, persona: '', level: 1, experience: 0, agentKind: 'kimi', instanceId: INSTANCE };
}

function unit(id: string, characterId: string): UnitView {
  return { id, name: id, status: 'idle', missionId: null, power: 10, characterId };
}

function input(patch: Partial<TeamPlanCreateInput> = {}): TeamPlanCreateInput {
  return {
    goal: '把登录页报错补齐',
    instanceId: INSTANCE,
    leadCharacterId: 'char_lead',
    verificationCommands: ['npm run typecheck'],
    ...patch,
  };
}

function plan(goal = '把登录页报错补齐') {
  return generateTeamPlan(input({ goal }), {
    characters: [character('char_lead', '衡镜'), character('char_worker', '拾薪')],
    units: [unit('unit_lead', 'char_lead'), unit('unit_worker', 'char_worker')],
    activeDriver: 'ui-copilot',
  }, { now: () => 123, planId: 'team_plan_client' });
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function expectCode(promise: Promise<unknown>, code: TeamPlanClientError['code'], text: string): Promise<void> {
  try {
    await promise;
    throw new Error('预期请求失败，但实际成功');
  } catch (error) {
    expect(error).toBeInstanceOf(TeamPlanClientError);
    expect((error as TeamPlanClientError).code).toBe(code);
    expect((error as Error).message).toContain(text);
  }
}

test('client 只 POST /api/team-plans，直接返回服务端的同一份 TeamPlan', async () => {
  const expected = plan();
  const calls: { url: string; init?: RequestInit }[] = [];
  const client = createTeamPlanClient({
    baseUrl: 'http://service.test/',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response({ success: true, data: expected });
    },
  });

  await expect(client.create(input())).resolves.toEqual(expected);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe('http://service.test/api/team-plans');
  expect(calls[0]?.init?.method).toBe('POST');
  expect(JSON.parse(String(calls[0]?.init?.body))).toEqual(input());
});

test('生产 routes × service × client：成功与缺独立复核者的 400 都走真实 HTTP', async () => {
  const context = {
    characters: [character('char_lead', '衡镜')],
    units: [unit('unit_lead', 'char_lead')],
    activeDriver: 'ui-copilot',
  };
  const service = createTeamPlanService({ resolveContext: () => context });
  const app = express();
  app.use(express.json());
  app.use('/api/team-plans', createTeamPlanRoutes(service));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const client = createTeamPlanClient({ baseUrl: `http://127.0.0.1:${port}` });
  try {
    await expectCode(client.create(input()), 'rejected', '缺独立复核者');
    context.characters.push(character('char_worker', '拾薪'));
    context.units.push(unit('unit_worker', 'char_worker'));
    const created = await client.create(input());
    expect(created.status).toBe('draft');
    expect(created.goal).toBe(input().goal);
    expect(created.creationSteps.every((step) => step.executed === false)).toBe(true);
    expect(service.list()).toHaveLength(1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('404 指明服务入口缺失，不伪装成空计划', async () => {
  const client = createTeamPlanClient({ fetchImpl: async () => response({ success: false, error: 'not found' }, 404) });
  await expectCode(client.create(input()), 'not-found', 'POST /api/team-plans');
  await expectCode(client.create(input()), 'not-found', '目标与主控选择已保留');
});

test('503 与网络失败都给出可恢复的服务不可用文案', async () => {
  const unavailable = createTeamPlanClient({
    fetchImpl: async () => response({ success: false, error: 'team plan service not attached' }, 503),
  });
  await expectCode(unavailable.create(input()), 'unavailable', 'team plan service not attached');

  const offline = createTeamPlanClient({ fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); } });
  await expectCode(offline.create(input()), 'unavailable', 'ECONNREFUSED');
});

test('超时主动 abort，文案明确且允许调用方保留输入重试', async () => {
  let aborted = false;
  const client = createTeamPlanClient({
    timeoutMs: 5,
    fetchImpl: async (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new Error('aborted'));
      });
    }),
  });
  await expectCode(client.create(input()), 'timeout', '目标与主控选择已保留');
  expect(aborted).toBe(true);
});

test('非 JSON 与残缺 draft 都拒绝，不由 client 补造团队状态', async () => {
  const nonJson = createTeamPlanClient({ fetchImpl: async () => new Response('not json', { status: 200 }) });
  await expectCode(nonJson.create(input()), 'invalid-response', '非 JSON');

  const partial = createTeamPlanClient({ fetchImpl: async () => response({ success: true, data: { status: 'draft' } }) });
  await expectCode(partial.create(input()), 'invalid-response', '残缺数据');
});


function executionResult(
  draft: ReturnType<typeof plan>,
  idempotencyKey: string,
  patch: Record<string, unknown> = {},
) {
  return {
    planId: draft.planId,
    instanceId: draft.instanceId,
    idempotencyKey,
    status: 'succeeded',
    steps: [{ key: 'create-parent', executed: true, entityIds: ['mission_parent'] }],
    parentMissionId: 'mission_parent',
    childMissionIds: { implement: 'mission_child' },
    taskId: 'task_real',
    workspace: { cwd: '/real/worktree', branch: 'stratix/real', baseCommit: 'a'.repeat(40) },
    evaluation: { loopId: 'eval_real', status: 'running' },
    resumeFrom: null,
    failedStep: null,
    failedKey: null,
    error: null,
    journalPersistence: 'memory-only',
    ...patch,
  };
}

test('execute POST 真实 URL/body，instanceId/driverId 只取 draft，失败与重试复用同键，新 draft 换键', async () => {
  const draft = plan();
  const calls: { url: string; init?: RequestInit }[] = [];
  const client = createTeamPlanClient({
    baseUrl: 'http://service.test/',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      const body = JSON.parse(String(init?.body)) as { idempotencyKey: string };
      return response({ success: true, data: executionResult(draft, body.idempotencyKey) });
    },
  });

  await client.execute(draft, { allowedPaths: [' src/app ', 'reports/weak-model'] });
  await client.execute(draft, { allowedPaths: [' src/app ', 'reports/weak-model'] });
  const otherDraft = { ...draft };
  await client.execute(otherDraft, { allowedPaths: ['src/app'] });

  expect(calls.map((call) => call.url)).toEqual([
    'http://service.test/api/team-plans/team_plan_client/execute',
    'http://service.test/api/team-plans/team_plan_client/execute',
    'http://service.test/api/team-plans/team_plan_client/execute',
  ]);
  const bodies = calls.map((call) => JSON.parse(String(call.init?.body)) as Record<string, unknown>);
  expect(bodies[0]).toEqual({
    confirmed: true,
    instanceId: draft.instanceId,
    driverId: draft.activeDriver,
    idempotencyKey: bodies[0]?.idempotencyKey,
    allowedPaths: ['src/app', 'reports/weak-model'],
  });
  expect(bodies[0]?.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
  expect(bodies[1]?.idempotencyKey).toBe(bodies[0]?.idempotencyKey);
  expect(bodies[2]?.idempotencyKey).not.toBe(bodies[0]?.idempotencyKey);
});

test('execute 写范围必填，空数组与空白条目均不发请求', async () => {
  const fetchImpl = jest.fn();
  const client = createTeamPlanClient({ fetchImpl });
  await expectCode(client.execute(plan(), { allowedPaths: [] }), 'rejected', '写范围');
  await expectCode(client.execute(plan(), { allowedPaths: ['  '] }), 'rejected', '不会默认');
  expect(fetchImpl).not.toHaveBeenCalled();
});

test('execute HTTP 200 + status failed 原样返回真实失败，不伪装成功', async () => {
  const draft = plan();
  const client = createTeamPlanClient({
    fetchImpl: async (_url, init) => {
      const key = (JSON.parse(String(init?.body)) as { idempotencyKey: string }).idempotencyKey;
      return response({
        success: true,
        data: executionResult(draft, key, {
          status: 'failed',
          parentMissionId: null,
          childMissionIds: {},
          taskId: null,
          workspace: null,
          evaluation: null,
          failedStep: 'create-parent',
          failedKey: 'implement',
          error: 'core 拒绝创建父 Mission',
        }),
      });
    },
  });
  const result = await client.execute(draft, { allowedPaths: ['src/app'] });
  expect(result.status).toBe('failed');
  expect(result.failedStep).toBe('create-parent');
  expect(result.error).toBe('core 拒绝创建父 Mission');
});

test.each([
  ['网络', 'unavailable', '结果未知'],
  ['HTTP', 'rejected', '没有活跃 driver'],
  ['非 JSON', 'invalid-response', '非 JSON'],
  ['残缺回执', 'invalid-response', '残缺'],
])('execute %s 失败如实报错，不用本地数据补造', async (kind, code, expected) => {
  const draft = plan();
  const fetchImpl = async (_url: string, init?: RequestInit): Promise<Response> => {
    const key = (JSON.parse(String(init?.body)) as { idempotencyKey: string }).idempotencyKey;
    if (kind === '网络') throw new Error('ECONNRESET');
    if (kind === 'HTTP') return response({ success: false, error: '没有活跃 driver' }, 400);
    if (kind === '非 JSON') return new Response('not json', { status: 200 });
    return response({ success: true, data: { ...executionResult(draft, key), steps: [{ key: 'create-parent' }] } });
  };
  const client = createTeamPlanClient({ fetchImpl });
  await expectCode(client.execute(draft, { allowedPaths: ['src/app'] }), code as TeamPlanClientError['code'], expected);
});

test('execute 使用 draft 共享超时而非预览 10s，超时只报告结果未知且允许同键重试', async () => {
  jest.useFakeTimers();
  try {
    const draft = { ...plan(), guardrails: { ...plan().guardrails, timeoutMs: 20_000 } };
    let aborted = false;
    const client = createTeamPlanClient({
      timeoutMs: 5,
      fetchImpl: async (_url, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      }),
    });
    const pending = client.execute(draft, { allowedPaths: ['src/app'] });
    const timeoutAssertion = expectCode(pending, 'timeout', '结果未知');
    await jest.advanceTimersByTimeAsync(10_000);
    expect(aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(40_000);
    await timeoutAssertion;
    await expectCode(pending, 'timeout', '同一幂等键');
    expect(aborted).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});
