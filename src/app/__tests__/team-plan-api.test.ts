/** task_211_01：team-plans HTTP API 合同测试 —— 真实 Express + HTTP，走生产 routes × service 接缝。 */

import * as coreBus from '../../core/bus';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';

import type { CharacterView, UnitView } from '../../core/types';
import {
  createMemoryTeamPlanStore,
  createTeamPlanService,
  type TeamPlan,
  type TeamPlanContext,
} from '../services/team-plan';
import { createTeamPlanRoutes } from '../../stratix-gateway/api/routes/team-plans';

const INSTANCE = 'wsp_api';
const DRIVER = 'external:claude-code';

function character(id: string, name: string, instanceId: string | null = INSTANCE): CharacterView {
  return { id, name, persona: '', level: 1, experience: 0, agentKind: 'claude-code', instanceId };
}

function unit(id: string, characterId: string): UnitView {
  return { id, name: `unit:${id}`, status: 'idle', missionId: null, power: 10, characterId };
}

function rosterContext(overrides: Partial<TeamPlanContext> = {}): TeamPlanContext {
  return {
    characters: [
      character('char_lead', '主控'),
      character('char_worker', '工人'),
      character('char_reviewer', '复核'),
      character('char_other', '邻副本', 'wsp_elsewhere'),
    ],
    units: [
      unit('unit_lead', 'char_lead'),
      unit('unit_worker', 'char_worker'),
      unit('unit_reviewer', 'char_reviewer'),
      unit('unit_other', 'char_other'),
    ],
    activeDriver: DRIVER,
    ...overrides,
  };
}

/** 真实接缝：createTeamPlanRoutes(createTeamPlanService(...)) 挂上真实 Express + HTTP 端口。 */
async function startHarness(contextOverrides: Partial<TeamPlanContext> = {}): Promise<{
  base: string;
  store: ReturnType<typeof createMemoryTeamPlanStore>;
  close: () => Promise<void>;
}> {
  const currentContext = rosterContext(contextOverrides);
  const store = createMemoryTeamPlanStore();
  const service = createTeamPlanService({
    resolveContext: () => currentContext,
    store,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/team-plans', createTeamPlanRoutes(service));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}/api/team-plans`,
    store,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function post(harness: { base: string }, payload: Record<string, unknown>): Promise<Response> {
  return fetch(harness.base, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/** 正常请求体：验证命令显式必填（缺验证是结构化拒绝，HTTP 层没有默认回退）。 */
function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    goal: '把登录页的报错提示补齐',
    instanceId: INSTANCE,
    leadCharacterId: 'char_lead',
    verificationCommands: ['git diff --check'],
    ...overrides,
  };
}

test('POST 生成草稿团队计划，GET 逐字段读回同一份（生产 routes × service 接缝）', async () => {
  const harness = await startHarness();
  try {
    const response = await post(harness, body());
    expect(response.status).toBe(200);
    const posted = await response.json() as { success: boolean; data: TeamPlan };
    expect(posted.success).toBe(true);
    const plan = posted.data;
    // 逐字段断言：计划是可读回的合同，不是黑盒 200。
    expect(typeof plan.planId).toBe('string');
    expect(plan.planId).toMatch(/^team_plan_[A-Za-z0-9_-]+$/);
    expect(plan.version).toBe(1);
    expect(plan.status).toBe('draft');
    expect(plan.goal).toBe('把登录页的报错提示补齐');
    expect(plan.instanceId).toBe(INSTANCE);
    expect(plan.activeDriver).toBe(DRIVER);
    expect(typeof plan.createdAt).toBe('number');
    expect(plan.lead).toEqual({ role: 'lead', characterId: 'char_lead', characterName: '主控', unitId: 'unit_lead', unitName: 'unit:unit_lead' });
    expect(plan.implementer).toEqual({ role: 'implementer', characterId: 'char_worker', characterName: '工人', unitId: 'unit_worker', unitName: 'unit:unit_worker' });
    expect(plan.reviewer).toEqual({ role: 'reviewer', characterId: 'char_lead', characterName: '主控', unitId: 'unit_lead', unitName: 'unit:unit_lead' });
    expect(plan.subtasks.map((subtask) => subtask.key)).toEqual(['implement', 'verify', 'review', 'driver-confirm']);
    expect(plan.guardrails.verificationCommands).toEqual(['git diff --check']);
    expect(plan.guardrails.maxAttempts).toBe(3);
    expect(plan.guardrails.mergeAndBudgetConfirmedBy).toBe(DRIVER);
    expect(plan.guardrails.selfMergeAllowed).toBe(false);
    expect(plan.parentMission.missionId).toBeNull();
    expect(plan.stopContract.httpEndpoint).toBe('POST /api/tasks/:taskId/evaluation/halt');
    for (const step of plan.creationSteps) expect(step.executed).toBe(false);

    // GET 读回：与 POST 返回的是同一份计划。
    const readback = await fetch(`${harness.base}/${plan.planId}`);
    expect(readback.status).toBe(200);
    const readJson = await readback.json() as { success: boolean; data: TeamPlan };
    expect(readJson.success).toBe(true);
    expect(readJson.data).toEqual(plan);
    expect(harness.store.list()).toHaveLength(1);
  } finally {
    await harness.close();
  }
});

test('未知字段 / 缺验证 / 空验证 / 伪造角色 / 跨副本 全部 4xx 且 store 零新增', async () => {
  const harness = await startHarness();
  try {
    const cases: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
      ['未知字段按 bad-request 拒绝（不静默丢弃）', { ...body(), note: 'extra' }, 'bad-request'],
      ['缺 verificationCommands 按 bad-request 拒绝（必填字段）', {
        goal: '把登录页的报错提示补齐', instanceId: INSTANCE, leadCharacterId: 'char_lead',
      }, 'bad-request'],
      ['空验证命令按 missing-verification-commands 拒绝', { ...body(), verificationCommands: [] }, 'missing-verification-commands'],
      ['全空白验证命令按 missing-verification-commands 拒绝', { ...body(), verificationCommands: ['   '] }, 'missing-verification-commands'],
      ['伪造主控按 unknown-lead-character 拒绝', { ...body(), leadCharacterId: 'char_ghost' }, 'unknown-lead-character'],
      ['跨副本主控按 lead-character-cross-instance 拒绝', { ...body(), leadCharacterId: 'char_other' }, 'lead-character-cross-instance'],
    ];
    for (const [label, payload, expectedCode] of cases) {
      const response = await post(harness, payload);
      expect(response.status).toBe(400);
      const json = await response.json() as { success: boolean; code?: string };
      expect(json.success).toBe(false);
      expect(json.code).toBe(expectedCode);
    }
    expect(harness.store.list()).toHaveLength(0);
  } finally {
    await harness.close();
  }
});

test('缺活跃 driver / 缺独立复核者在 HTTP 层同样结构化拒绝且 store 零新增', async () => {
  const noDriver = await startHarness({ activeDriver: null });
  try {
    const response = await post(noDriver, body());
    expect(response.status).toBe(400);
    const json = await response.json() as { success: boolean; code?: string };
    expect(json.code).toBe('no-active-driver');
    expect(noDriver.store.list()).toHaveLength(0);
  } finally {
    await noDriver.close();
  }

  const noReviewer = await startHarness({
    characters: [character('char_lead', '主控')],
    units: [unit('unit_lead', 'char_lead')],
  });
  try {
    const response = await post(noReviewer, body());
    expect(response.status).toBe(400);
    const json = await response.json() as { success: boolean; code?: string };
    expect(json.code).toBe('no-independent-reviewer');
    expect(noReviewer.store.list()).toHaveLength(0);
  } finally {
    await noReviewer.close();
  }
});

test('GET 不存在的计划 id 返回 404，不编造', async () => {
  const harness = await startHarness();
  try {
    const response = await fetch(`${harness.base}/team_plan_missing`);
    expect(response.status).toBe(404);
    const json = await response.json() as { success: boolean; code?: string };
    expect(json.success).toBe(false);
    expect(json.code).toBe('not-found');
  } finally {
    await harness.close();
  }
});

test('未附 service 时 POST 与 GET 都是 503 unavailable', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/team-plans', createTeamPlanRoutes(null));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}/api/team-plans`;
  try {
    const created = await fetch(base, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body()),
    });
    expect(created.status).toBe(503);
    expect(await created.json() as { code?: string }).toMatchObject({ success: false, code: 'unavailable' });
    const read = await fetch(`${base}/team_plan_missing`);
    expect(read.status).toBe(503);
    expect(await read.json() as { code?: string }).toMatchObject({ success: false, code: 'unavailable' });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('成功与失败的请求都不 dispatch 任何 core 命令（生成 ≠ 开工）', async () => {
  const spy = jest.spyOn(coreBus, 'emitCommand');
  const harness = await startHarness();
  try {
    const success = await post(harness, body());
    expect(success.status).toBe(200);
    const failure = await post(harness, { ...body(), leadCharacterId: 'char_ghost' });
    expect(failure.status).toBe(400);
    const readback = await fetch(`${harness.base}/team_plan_missing`);
    expect(readback.status).toBe(404);
    expect(spy.mock.calls).toHaveLength(0);
  } finally {
    spy.mockRestore();
    await harness.close();
  }
});
