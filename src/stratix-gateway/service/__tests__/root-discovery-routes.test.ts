/**
 * 根端点 `GET /` 的自描述清单（owner 2026-12-24 20:24 拍板）。
 *
 * 钉的语义（四条）：
 *   ① 缺省与 `Accept: application/json` ⇒ **JSON 清单**（机器可读）；
 *      `Accept: text/html` ⇒ 极简状态页（人可读）。
 *   ② JSON 清单的必填字段齐（service / version / instance / status / protocols /
 *      capabilities / auth / docs），且 `protocols.mcp.url === '/mcp'`。
 *   ③ 状态页含版本号与 curl 示例，Content-Type 含 text/html。
 *   ④ **只指路，不重复工具清单** —— 清单里不得出现 tools / 工具名清单
 *      （工具清单是 MCP 握手自己的事；两份清单必然漂移）。
 *
 * why 用例直接装配路由工厂（不起真服务）：路由只吃注入的运行时真值 ⇒
 * 断言的是「形状 + 取值口径」，不掺真机时序。
 */
import express from 'express';
import request from 'supertest';

import {
  buildDiscoveryManifest,
  buildStatusPage,
  createRootDiscoveryRoutes,
  type RootDiscoveryOptions,
} from '../root-discovery-routes';

function makeOptions(overrides: Partial<RootDiscoveryOptions> = {}): RootDiscoveryOptions {
  return {
    version: () => '0.1.3',
    isBooted: () => true,
    instance: { commit: 'a'.repeat(40), startedAt: 1730000000000 },
    pid: 4242,
    protocols: {
      mcp: '/mcp',
      mcpCopilot: '/mcp/copilot',
      health: '/health',
      healthLive: '/api/health',
      restApi: '/api',
      worldSync: '/ws/world-sync',
    },
    mcpTransport: 'streamable-http',
    mcpAuthRequired: () => false,
    capabilities: { tasks: true, missions: true, worldSync: true },
    docs: { repository: 'https://github.com/stratix-rts/stratix' },
    ...overrides,
  };
}

function makeApp(options: RootDiscoveryOptions): express.Express {
  const app = express();
  app.use(createRootDiscoveryRoutes(options));
  return app;
}

describe('GET / 自描述清单', () => {
  it('缺省（无 Accept 头）返回 JSON 清单，必填字段齐', async () => {
    const response = await request(makeApp(makeOptions())).get('/');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.body).toMatchObject({
      service: 'stratix',
      version: '0.1.3',
      status: 'ok',
      instance: { pid: 4242, commit: 'a'.repeat(40), startedAt: 1730000000000 },
    });
    expect(response.body.protocols).toMatchObject({
      mcp: { url: '/mcp', transport: 'streamable-http' },
      rest: { health: '/health' },
      ws: { worldSync: '/ws/world-sync' },
    });
    expect(response.body.capabilities).toMatchObject({ tasks: true, missions: true });
    expect(response.body.auth).toMatchObject({ mcp: 'none' });
    expect(response.body.docs.repository).toBe('https://github.com/stratix-rts/stratix');
  });

  it('Accept: application/json 与缺省同面（JSON 清单）', async () => {
    const response = await request(makeApp(makeOptions()))
      .get('/')
      .set('Accept', 'application/json');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.body.service).toBe('stratix');
  });

  it('Accept: */* 仍是 JSON（脚本探测的缺省形态不是 HTML）', async () => {
    const response = await request(makeApp(makeOptions())).get('/').set('Accept', '*/*');

    expect(response.headers['content-type']).toContain('application/json');
    expect(response.body.service).toBe('stratix');
  });

  it('Accept: text/html 返回极简状态页：含版本号与 curl 示例', async () => {
    const response = await request(makeApp(makeOptions()))
      .get('/')
      .set('Accept', 'text/html');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.text).toContain('0.1.3');
    expect(response.text).toContain('curl -s http://127.0.0.1:7524/');
    // 极简页：不含外部资产引用（不是完整前端）
    expect(response.text).not.toMatch(/<script\b/i);
    expect(response.text).not.toMatch(/<link\b/i);
  });

  it('清单只指路：不重复 MCP 工具清单（不出现 tools 字段）', async () => {
    const response = await request(makeApp(makeOptions())).get('/');

    expect(response.body).not.toHaveProperty('tools');
    expect(JSON.stringify(response.body)).not.toContain('stratix_task_');
  });

  it('状态字段跟真实启动相位走：未 boot ⇒ booting', async () => {
    const response = await request(makeApp(makeOptions({ isBooted: () => false }))).get('/');

    expect(response.body.status).toBe('booting');
  });

  it('鉴权字段跟实际配置走：装了 Bearer 门 ⇒ bearer-token', async () => {
    const response = await request(makeApp(makeOptions({ mcpAuthRequired: () => true }))).get('/');

    expect(response.body.auth.mcp).toBe('bearer-token');
    expect(response.body.auth.note).toContain('STRATIX_MCP_TOKEN');
  });
});

describe('清单与状态页的纯函数面', () => {
  it('buildDiscoveryManifest 取运行时真值（版本 / 状态 / 实例）', () => {
    const manifest = buildDiscoveryManifest(makeOptions({ version: () => '9.9.9' }));

    expect(manifest.version).toBe('9.9.9');
    expect(manifest.instance.pid).toBe(4242);
    expect(manifest.protocols.mcp.url).toBe('/mcp');
  });

  it('buildStatusPage 对运行时值做 HTML 转义（版本号里的尖括号不破页）', () => {
    const manifest = buildDiscoveryManifest(makeOptions({ version: () => '<script>x</script>' }));
    const page = buildStatusPage(manifest);

    expect(page).not.toContain('<script>');
    expect(page).toContain('&lt;script&gt;');
  });
});
