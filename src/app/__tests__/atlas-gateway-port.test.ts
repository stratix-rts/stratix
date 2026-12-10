/** Atlas HTTP + 渲染端口的真实回路（内存注册表，不 mock fetch/HTTP）。 */

import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

import { buildAtlasProjection, type AtlasProjection } from '../../core/project/atlas-projection';
import type { AtlasCopilotSubmitResult } from '../../core/project/atlas-copilot';
import { createStore } from '../../core/store';
import { createAtlasGatewayPort } from '../services/atlas-gateway-port';
import type { AtlasAgentMoveInput, AtlasAgentMoveResult } from '../services/atlas-agent-move-service';
import { createAtlasInstanceService } from '../services/atlas-instance-service';
import { createInstanceRegistryWithDefaultSandbox } from '../services/persistence/default-sandbox';
import { createAtlasRoutes } from '../../stratix-gateway/api/routes/atlas';
import { createDriverRoutes } from '../../stratix-gateway/api/routes/drivers';
import { createTaskDriverService } from '../services/task-driver';

const NOW = 1_700_000_000_000;

describe('Atlas gateway 端口', () => {
  let server: Server;
  let baseUrl: string;
  let projection: AtlasProjection;
  let registry: ReturnType<typeof createInstanceRegistryWithDefaultSandbox>;
  const drivers = createTaskDriverService({ now: () => NOW });
  const move = jest.fn(async (_input: AtlasAgentMoveInput): Promise<AtlasAgentMoveResult> => ({
    ok: true,
    characterId: 'agent_one',
    unitId: 'unit_agent_one',
    sourceInstanceId: 'wsp_alpha',
    targetInstanceId: 'wsp_beta',
    stoppedTaskId: null,
    log: {
      id: 1,
      characterId: 'agent_one',
      unitId: 'unit_agent_one',
      sourceInstanceId: 'wsp_alpha',
      targetInstanceId: 'wsp_beta',
      forcedStop: false,
      stoppedTaskId: null,
      createdAt: NOW,
    },
  }));

  const copilotSubmit = jest.fn(async (prompt: string, _confirmationId?: string): Promise<AtlasCopilotSubmitResult> => ({
    kind: 'dispatched',
    requestId: 'req_http',
    done: true,
    reply: `Atlas 全局回复（已汇总）\n- Alpha（已完成）：${prompt}`,
    segments: [],
  }));

  beforeAll(async () => {
    projection = buildAtlasProjection([], NOW);
    registry = createInstanceRegistryWithDefaultSandbox({ cwd: '/work/sandbox' });
    const store = createStore({ activeInstanceId: null });
    const instances = createAtlasInstanceService({
      registry,
      store,
      inspectDirectory: (path) => ({ path, projectId: 'spx_alpha', title: 'Alpha', branch: 'main' }),
      createInstanceId: () => 'wsp_alpha',
    });
    const app = express();
    app.use(express.json());
    app.use('/api/drivers', createDriverRoutes(drivers));
    app.use('/api/atlas', createAtlasRoutes({
      projection: { snapshot: async () => projection },
      instances,
      agentMoves: { move },
      copilot: {
        submit: copilotSubmit,
        dispatch: jest.fn(),
        status: (requestId) => requestId === 'req_http' ? {
          kind: 'dispatched', requestId, done: true,
          reply: 'Atlas 全局回复（已汇总）\n- Alpha（已完成）：接口完成', segments: [],
        } : null,
        audit: () => [{
          id: 'audit_http', requestId: 'req_http', at: NOW, action: 'task_assigned', taskId: 'task_http', driver: 'ui-copilot',
        }],
        history: () => [{
          id: 'msg_http', requestId: 'req_http', at: NOW, role: 'assistant' as const,
          text: '接口完成', sessionId: 'session_http',
        }],
      },
    }));
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });

  it('GET 读真实投影，目录选择后 POST 注册，PATCH 归档/恢复；取消选择不发请求', async () => {
    let selected: string | null = '/work/alpha';
    const port = createAtlasGatewayPort({ baseUrl, selectDirectory: async () => selected });
    expect(await port.read()).toEqual(projection);
    expect(port.canAddProject).toBe(true);
    expect(await port.addProject()).toEqual({ ok: true });
    expect(registry.get('wsp_alpha')).toMatchObject({ path: '/work/alpha', archived: false });
    expect(await port.setArchived('wsp_alpha', true)).toEqual({ ok: true });
    expect(registry.get('wsp_alpha')).toMatchObject({ archived: true, status: 'archived' });
    expect(await port.setArchived('wsp_alpha', false)).toEqual({ ok: true });
    expect(registry.get('wsp_alpha')).toMatchObject({ archived: false, status: 'idle' });

    selected = null;
    expect(await port.addProject()).toEqual({ ok: false, canceled: true });
    expect(registry.list().filter((item) => item.instanceId === 'wsp_alpha')).toHaveLength(1);
  });

  it('Agent 移动走真实 HTTP；确认要求以结构化结果返回，force 仍走同一端点', async () => {
    move.mockClear();
    move.mockResolvedValueOnce({ ok: false, code: 'confirmation-required', error: '是否强制停止当前工作？' });
    const port = createAtlasGatewayPort({ baseUrl });
    expect(await port.moveAgent('unit_agent_one', 'wsp_beta')).toMatchObject({
      ok: false, requiresConfirmation: true,
    });
    expect(await port.moveAgent('unit_agent_one', 'wsp_beta', true)).toEqual({ ok: true });
    expect(move.mock.calls.map(([input]) => input.force)).toEqual([false, true]);
  });

  it('副驾提交与全局结果读取走真实 HTTP，审计与常驻历史端点可读', async () => {
    const port = createAtlasGatewayPort({ baseUrl });
    expect(await port.submitCopilot?.('Alpha 修接口')).toMatchObject({
      kind: 'dispatched', requestId: 'req_http', done: true,
    });
    expect(copilotSubmit).toHaveBeenCalledWith('Alpha 修接口', undefined);
    expect((await port.readCopilot?.('req_http'))?.reply).toContain('接口完成');
    const response = await fetch(`${baseUrl}/api/atlas/copilot/audit?limit=10`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: [{ action: 'task_assigned', taskId: 'task_http' }],
    });
    const wrongDriver = await fetch(`${baseUrl}/api/atlas/copilot/audit?limit=10&driver=xunji`);
    expect(await wrongDriver.json()).toMatchObject({ success: true, data: [] });
    const history = await fetch(`${baseUrl}/api/atlas/copilot/history?limit=10`);
    expect(history.status).toBe(200);
    expect(await history.json()).toMatchObject({
      success: true,
      data: [{ text: '接口完成', sessionId: 'session_http' }],
    });
  });

  it('driver 状态与显式切换走真实 HTTP，端口读回同一后端状态', async () => {
    const port = createAtlasGatewayPort({ baseUrl });
    expect(await port.claimDriver?.('wsp_alpha', 'xunji:main')).toEqual({ ok: true });
    expect(await port.readDrivers?.()).toEqual([
      { instanceId: 'wsp_alpha', driver: 'xunji:main', updatedAt: NOW },
    ]);
    expect(drivers.authorize('wsp_alpha', 'ui-copilot')).toContain('只读观察与解释');
    expect(await port.claimDriver?.('wsp_alpha', 'ui-copilot')).toEqual({ ok: true });
    expect(drivers.get('wsp_alpha').driver).toBe('ui-copilot');
  });

  it('服务错误变成可读结果，不伪装成功', async () => {
    const port = createAtlasGatewayPort({ baseUrl });
    expect(port.canAddProject).toBe(false);
    expect(await port.addProject()).toMatchObject({ ok: false, error: expect.stringContaining('目录选择器') });
    expect(await port.setArchived('missing', true)).toMatchObject({ ok: false, error: '项目不存在' });
  });
});
