import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

import { buildAtlasProjection } from '../../core/project/atlas-projection';
import type {
  AtlasJointDebugMapEntry,
  AtlasJointDebugService,
  AtlasJointDebugState,
} from '../services/atlas-joint-debug-service';
import { createAtlasRoutes } from '../../stratix-gateway/api/routes/atlas';

const ENTRY: AtlasJointDebugMapEntry = {
  orchestrationId: 'atlas_joint_http',
  title: 'A 接口 → B 页面',
  status: 'running',
  currentStageIndex: 1,
  currentStage: 'consume',
  createdAt: 1,
  updatedAt: 2,
  stages: [
    {
      stageId: 'produce', kind: 'produce', label: '产出段', instanceId: 'wsp_a', projectName: 'A',
      status: 'completed', taskId: 'task_a', repairInstanceId: null, summary: '契约与验证完成',
    },
    {
      stageId: 'consume', kind: 'consume', label: '消费段', instanceId: 'wsp_b', projectName: 'B',
      status: 'running', taskId: 'task_b', repairInstanceId: null, summary: '按契约修改',
    },
    {
      stageId: 'integrate', kind: 'integrate', label: '集成段', instanceId: null, projectName: '独立集成工作区',
      status: 'blocked', taskId: null, repairInstanceId: null, summary: '前序阶段未完成',
    },
  ],
};

describe('Atlas 三段式联调 HTTP 与全局地图', () => {
  let server: Server;
  let baseUrl: string;
  const state = { orchestrationId: ENTRY.orchestrationId, status: 'running' } as AtlasJointDebugState;
  const jointDebug: AtlasJointDebugService = {
    start: jest.fn(async () => state),
    advance: jest.fn(async () => state),
    advanceAll: jest.fn(async () => [state]),
    get: () => state,
    list: () => [ENTRY],
  };

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/atlas', createAtlasRoutes({
      projection: { snapshot: async () => buildAtlasProjection([], 1) },
      instances: {} as never,
      copilot: {
        jointDebug,
        submit: jest.fn(),
        dispatch: jest.fn(),
        status: () => null,
        audit: () => [],
        history: () => [],
      },
    }));
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });

  it('全局地图返回每段项目、状态和当前段，并通过轮询推进编排', async () => {
    const response = await fetch(`${baseUrl}/api/atlas`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        jointDebugs: [{
          orchestrationId: 'atlas_joint_http',
          currentStage: 'consume',
          stages: [
            { kind: 'produce', projectName: 'A', status: 'completed' },
            { kind: 'consume', projectName: 'B', status: 'running' },
            { kind: 'integrate', projectName: '独立集成工作区', status: 'blocked' },
          ],
        }],
      },
    });
    expect(jointDebug.advanceAll).toHaveBeenCalledTimes(1);
  });

  it('结构化启动与单编排轮询走副驾的 jointDebug 端口', async () => {
    const started = await fetch(`${baseUrl}/api/atlas/joint-debug`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    expect(started.status).toBe(200);
    expect(jointDebug.start).toHaveBeenCalledTimes(1);
    const advanced = await fetch(`${baseUrl}/api/atlas/joint-debug/atlas_joint_http`);
    expect(advanced.status).toBe(200);
    expect(jointDebug.advance).toHaveBeenCalledWith('atlas_joint_http');
  });
});
