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
