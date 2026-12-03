/** Atlas HTTP + 渲染端口的真实回路（内存注册表，不 mock fetch/HTTP）。 */

import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

import { buildAtlasProjection, type AtlasProjection } from '../../core/project/atlas-projection';
import { createStore } from '../../core/store';
import { createAtlasGatewayPort } from '../services/atlas-gateway-port';
import { createAtlasInstanceService } from '../services/atlas-instance-service';
import { createInstanceRegistryWithDefaultSandbox } from '../services/persistence/default-sandbox';
import { createAtlasRoutes } from '../../stratix-gateway/api/routes/atlas';

const NOW = 1_700_000_000_000;

describe('Atlas gateway 端口', () => {
  let server: Server;
  let baseUrl: string;
  let projection: AtlasProjection;
  let registry: ReturnType<typeof createInstanceRegistryWithDefaultSandbox>;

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
    app.use('/api/atlas', createAtlasRoutes({
      projection: { snapshot: async () => projection },
      instances,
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

  it('服务错误变成可读结果，不伪装成功', async () => {
    const port = createAtlasGatewayPort({ baseUrl });
    expect(port.canAddProject).toBe(false);
    expect(await port.addProject()).toMatchObject({ ok: false, error: expect.stringContaining('目录选择器') });
    expect(await port.setArchived('missing', true)).toMatchObject({ ok: false, error: '项目不存在' });
  });
});
