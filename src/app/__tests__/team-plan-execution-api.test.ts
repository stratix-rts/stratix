import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';

import type { CharacterView, UnitView } from '../../core/types';
import { createTeamPlanRoutes } from '../../stratix-gateway/api/routes/team-plans';
import { createTeamPlanService } from '../services/team-plan';
import {
  TeamPlanExecutionError,
  type TeamPlanExecuteInput,
  type TeamPlanExecutionResult,
  type TeamPlanExecutionService,
} from '../services/team-plan-execution';

const INSTANCE = 'wsp_execution_api';
const DRIVER = 'external:claude-code';

function character(id: string, name: string): CharacterView {
  return { id, name, persona: '', level: 1, experience: 0, agentKind: 'claude-code', instanceId: INSTANCE };
}

function unit(id: string, characterId: string): UnitView {
  return { id, name: id, status: 'idle', missionId: null, power: 1, characterId };
}

async function startHarness(execution: TeamPlanExecutionService | null) {
  const plans = createTeamPlanService({
    resolveContext: () => ({
      characters: [character('char_lead', '主控'), character('char_worker', '工人')],
      units: [unit('unit_lead', 'char_lead'), unit('unit_worker', 'char_worker')],
      activeDriver: DRIVER,
    }),
    createPlanId: () => 'team_plan_api_execution',
  });
  const app = express();
  app.use(express.json());
  app.use('/api/team-plans', createTeamPlanRoutes(plans, execution));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}/api/team-plans`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

const createBody = {
  goal: '执行真实团队计划',
  instanceId: INSTANCE,
  leadCharacterId: 'char_lead',
  verificationCommands: ['git diff --check'],
};

const executeBody = {
  confirmed: true as const,
  instanceId: INSTANCE,
  driverId: DRIVER,
  idempotencyKey: 'api_request_once',
  allowedPaths: ['src/app'],
};

function result(input: TeamPlanExecuteInput): TeamPlanExecutionResult {
  return {
    planId: 'team_plan_api_execution',
    instanceId: input.instanceId,
    idempotencyKey: input.idempotencyKey,
    status: 'succeeded',
    steps: [],
    parentMissionId: 'mission_real',
    childMissionIds: {},
    taskId: 'task_real',
    workspace: { cwd: '/real/worktree', branch: 'stratix/real', baseCommit: 'a'.repeat(40) },
    evaluation: { loopId: 'eval_real', status: 'needs_driver' },
    resumeFrom: null,
    failedStep: null,
    failedKey: null,
    error: null,
    journalPersistence: 'memory-only',
  };
}

test('POST /:id/execute 只解析确认字段与幂等键并调用生产 service 接缝', async () => {
  const calls: Array<{ planId: string; input: TeamPlanExecuteInput }> = [];
  const execution: TeamPlanExecutionService = {
    execute: async (planId, input) => {
      calls.push({ planId, input });
      return result(input);
    },
  };
  const harness = await startHarness(execution);
  try {
    await fetch(harness.base, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(createBody),
    });
    const response = await fetch(`${harness.base}/team_plan_api_execution/execute`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(executeBody),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: result(executeBody) });
    expect(calls).toEqual([{ planId: 'team_plan_api_execution', input: executeBody }]);
  } finally {
    await harness.close();
  }
});

test('execute 未知字段与坏确认形状真实 400，service 零调用', async () => {
  const execute = jest.fn();
  const harness = await startHarness({ execute });
  try {
    for (const body of [
      { ...executeBody, prompt: '不得注入执行正文' },
      { ...executeBody, confirmed: false },
      { ...executeBody, idempotencyKey: 'contains spaces' },
      { ...executeBody, allowedPaths: 'src/app' },
      { ...executeBody, allowedPaths: ['src/app', 1] },
      { confirmed: true, instanceId: INSTANCE, driverId: DRIVER, idempotencyKey: 'missing_scope' },
      [],
    ]) {
      const response = await fetch(`${harness.base}/team_plan_api_execution/execute`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ success: false, code: 'bad-request' });
    }
    expect(execute).not.toHaveBeenCalled();
  } finally {
    await harness.close();
  }
});

test('同键写范围冲突映射 409', async () => {
  const harness = await startHarness({
    execute: async () => { throw new TeamPlanExecutionError('write-scope-conflict', 'allowedPaths 必须一致'); },
  });
  try {
    const response = await fetch(`${harness.base}/team_plan_api_execution/execute`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(executeBody),
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false, code: 'write-scope-conflict' });
  } finally {
    await harness.close();
  }
});

test('执行领域拒绝映射结构化 4xx；未接执行服务与未知计划不伪造成功', async () => {
  const harness = await startHarness({
    execute: async () => { throw new TeamPlanExecutionError('no-active-driver', '没有活跃 driver'); },
  });
  const missing = await startHarness({
    execute: async () => { throw new TeamPlanExecutionError('not-found', '计划不存在'); },
  });
  const unavailable = await startHarness(null);
  try {
    const rejected = await fetch(`${harness.base}/team_plan_api_execution/execute`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(executeBody),
    });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ success: false, code: 'no-active-driver' });

    const notFound = await fetch(`${missing.base}/team_plan_missing/execute`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(executeBody),
    });
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toMatchObject({ success: false, code: 'not-found' });

    const unavailableResponse = await fetch(`${unavailable.base}/team_plan_api_execution/execute`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(executeBody),
    });
    expect(unavailableResponse.status).toBe(503);
    expect(await unavailableResponse.json()).toMatchObject({ success: false, code: 'unavailable' });
  } finally {
    await Promise.all([harness.close(), missing.close(), unavailable.close()]);
  }
});
