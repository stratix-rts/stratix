/**
 * 文件职责：MCP HTTP 端点**可选 Bearer token 鉴权**（A34）的单测。
 * 输入：真起 express 实例（随机端口）—— 未配置 token / 配置了 token / 两个豁免开关各有实例。
 * 输出：jest 断言（三路 401 / 回环豁免 / tools/list 豁免 / 配置解析 / 与 §4.5 scope guard 的衔接）。
 * 禁止事项：
 *   1. 不打桩传输 —— 鉴权门验的就是"真请求带真头进不进得来"，走真的 express + fetch
 *      （与 transport.test.ts / error-envelope.test.ts 同一路数，不新增测试依赖）；
 *   2. 不在这里断言工具业务语义 —— 业务语义归各工具自己的用例；
 *   3. 不把 token 原文写进任何断言目标之外的输出 —— 顺带用断言钉住"401 帧里不回显凭据"。
 */

import express, { type Express } from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

import { createMcpServer } from '../server';
import {
  createMcpBearerAuthGate,
  extractBearerCredential,
  isLoopbackRemoteAddress,
  MCP_AUTH_ALLOW_LOOPBACK_ENV_VAR,
  MCP_AUTH_EXEMPT_METHODS_ENV_VAR,
  MCP_AUTH_TOKEN_ENV_VAR,
  resolveMcpAuthConfig,
  resolveMcpAuthToken,
} from '../transport/bearer-auth';
import { createMcpHttpRouter } from '../transport/http';
import type { McpHost } from '../types';

const host: McpHost = {
  getWorldState: () => ({
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    tasks: [],
  }),
  dispatchCommand: () => {
    throw new Error('测试里不该投递命令');
  },
};

const TOKEN = 'a34-secret-token';

interface JsonRpcFrame {
  jsonrpc: string;
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

async function startApp(build: (app: Express) => void): Promise<{ url: string; server: Server }> {
  const app = express();
  build(app);
  const server = await new Promise<Server>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const address = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${address.port}/mcp`, server };
}

function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** 401 信封的公共断言（状态 / WWW-Authenticate / JSON-RPC 帧形状 / 不回显凭据）。 */
async function expectUnauthorized(response: Response): Promise<JsonRpcFrame> {
  expect(response.status).toBe(401);
  expect(response.headers.get('www-authenticate')).toBe('Bearer realm="stratix-mcp"');
  const body = (await response.json()) as JsonRpcFrame;
  expect(body.jsonrpc).toBe('2.0');
  expect(body.id).toBeNull();
  expect(body.error?.code).toBe(-32000);
  // 凭据只比对、不回显：401 帧里绝不出现 token 原文（哪怕是被拒的那枚）。
  expect(JSON.stringify(body)).not.toContain(TOKEN);
  return body;
}

describe('MCP 端点鉴权 · 未配置 token（行为与现状逐字一致）', () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    const started = await startApp((app) => {
      // 不传 auth —— 生产组合根在未配置时的装配形状。
      app.use('/mcp', createMcpHttpRouter(createMcpServer({ host })));
    });
    server = started.server;
    url = started.url;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('POST initialize 不带头 → 200 正常应答（鉴权门不存在）', async () => {
    const response = await post(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    expect(response.status).toBe(200);
    const body = (await response.json()) as JsonRpcFrame;
    expect(body.error).toBeUndefined();
    expect((body.result as { serverInfo: { name: string } }).serverInfo.name).toBe('stratix');
  });

  it('POST tools/list 不带头 → 200 且九十四件（默认无豁免一说 —— 根本没有门；83 件逐动作工具 + S2a 四域工具 + S2b 七域工具）', async () => {
  it('POST tools/list 不带头 → 200 且九十四件（默认无豁免一说 —— 根本没有门；83 件逐动作工具 + 11 件域工具）', async () => {
    const response = await post(url, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { tools: unknown[] } };
    expect(body.result.tools.length).toBe(94);
  });

  it('未知工具 → 200 + JSON-RPC -32602（协议层错误形状不变，不是 401）', async () => {
    const response = await post(url, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'stratix_not_exist', arguments: {} },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as JsonRpcFrame;
    expect(body.error?.code).toBe(-32602);
  });

  it('畸形 JSON → 200 + -32700（错误信封形状不变）', async () => {
    const response = await post(url, '{"jsonrpc":"2.0","id":4,"method":"tools/list"');
    expect(response.status).toBe(200);
    const body = (await response.json()) as JsonRpcFrame;
    expect(body.error?.code).toBe(-32700);
  });

  it('GET 不带头 → 405（不是 401）', async () => {
    const response = await fetch(url);
    expect(response.status).toBe(405);
  });

  it('token 配置为空串 / 纯空白 = 未配置（不装门）', async () => {
    for (const empty of ['', '   ']) {
      const app = express();
      app.use(
        '/mcp',
        createMcpHttpRouter(createMcpServer({ host }), { auth: { token: empty } })
      );
      const started = await new Promise<Server>((resolve) => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      });
      const address = started.address() as AddressInfo;
      const emptyUrl = `http://127.0.0.1:${address.port}/mcp`;
      const response = await post(emptyUrl, { jsonrpc: '2.0', id: 5, method: 'ping' });
      expect(response.status).toBe(200);
      await new Promise<void>((resolve) => started.close(() => resolve()));
    }
  });
});

describe('MCP 端点鉴权 · 配置了 token（对 / 错 / 缺三路）', () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    const started = await startApp((app) => {
      app.use(
        '/mcp',
        createMcpHttpRouter(createMcpServer({ host }), { auth: { token: TOKEN } })
      );
    });
    server = started.server;
    url = started.url;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('正确 token → 200 initialize 应答', async () => {
    const response = await post(
      url,
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
      { authorization: `Bearer ${TOKEN}` }
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as JsonRpcFrame;
    expect(body.error).toBeUndefined();
    expect((body.result as { serverInfo: { name: string } }).serverInfo.name).toBe('stratix');
  });

  it('错误 token → 401（JSON-RPC 帧 + WWW-Authenticate，不回显凭据）', async () => {
    const response = await post(
      url,
      { jsonrpc: '2.0', id: 2, method: 'ping' },
      { authorization: `Bearer wrong-${TOKEN}` }
    );
    const body = await expectUnauthorized(response);
    expect(body.error?.data?.received_authorization).toBe('bearer');
  });

  it('缺失 Authorization 头 → 401（received_authorization: missing）', async () => {
    const response = await post(url, { jsonrpc: '2.0', id: 3, method: 'ping' });
    const body = await expectUnauthorized(response);
    expect(body.error?.data?.received_authorization).toBe('missing');
  });

  it('非 Bearer 形状（Basic / 光秃 Bearer）→ 401（received_authorization: malformed）', async () => {
    const basic = await post(url, { jsonrpc: '2.0', id: 4, method: 'ping' }, { authorization: 'Basic dXNlcjpwYXNz' });
    const basicBody = await expectUnauthorized(basic);
    expect(basicBody.error?.data?.received_authorization).toBe('malformed');

    const bare = await post(url, { jsonrpc: '2.0', id: 5, method: 'ping' }, { authorization: 'Bearer' });
    const bareBody = await expectUnauthorized(bare);
    expect(bareBody.error?.data?.received_authorization).toBe('malformed');
  });

  it('scheme 大小写不敏感（bearer 小写也认）；token 抄错一个字符 → 401', async () => {
    const lower = await post(url, { jsonrpc: '2.0', id: 6, method: 'ping' }, { authorization: `bearer ${TOKEN}` });
    expect(lower.status).toBe(200);

    const offByOne = await post(url, { jsonrpc: '2.0', id: 7, method: 'ping' }, { authorization: `Bearer ${`${TOKEN}x`}` });
    await expectUnauthorized(offByOne);
  });

  it('tools/list 不带头 → 401（默认同样保护 —— 安全保守，不豁免）', async () => {
    const response = await post(url, { jsonrpc: '2.0', id: 8, method: 'tools/list' });
    await expectUnauthorized(response);
  });

  it('GET：带 token → 405（过了门才轮到方法判定）；不带 → 401', async () => {
    const withToken = await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(withToken.status).toBe(405);

    const withoutToken = await fetch(url);
    await expectUnauthorized(withoutToken);
  });

  it('带了端点 token 的 tools/call 照常进协议层（端点 token 对 scope guard 是 legacy，不是 st_ 令牌）', async () => {
    const response = await post(
      url,
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'stratix_not_exist', arguments: {} } },
      { authorization: `Bearer ${TOKEN}` }
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as JsonRpcFrame;
    expect(body.error?.code).toBe(-32602);
  });

  it('Bearer st_… 作用域令牌 → 401（端点门在 §4.5 scope guard 之前拦下）', async () => {
    const response = await post(
      url,
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'stratix_registry', arguments: {} } },
      { authorization: 'Bearer st_looks-like-scope-token' }
    );
    await expectUnauthorized(response);
  });
});

describe('MCP 端点鉴权 · 回环豁免开关', () => {
  it('开：回环客户端没带凭据 → 放行；带了错凭据 → 仍 401（显式错凭据不豁免）', async () => {
    const started = await startApp((app) => {
      app.use(
        '/mcp',
        createMcpHttpRouter(createMcpServer({ host }), {
          auth: { token: TOKEN, allowLoopbackUnauthenticated: true },
        })
      );
    });
    try {
      // 测试客户端连的就是 127.0.0.1 —— remoteAddress 必是回环。
      const exempt = await post(started.url, { jsonrpc: '2.0', id: 1, method: 'ping' });
      expect(exempt.status).toBe(200);
      const body = (await exempt.json()) as JsonRpcFrame;
      expect(body.error).toBeUndefined();

      const wrongCredential = await post(
        started.url,
        { jsonrpc: '2.0', id: 2, method: 'ping' },
        { authorization: `Bearer wrong-${TOKEN}` }
      );
      await expectUnauthorized(wrongCredential);
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });

  it('关（缺省）：回环客户端没带凭据 → 401', async () => {
    const started = await startApp((app) => {
      app.use(
        '/mcp',
        createMcpHttpRouter(createMcpServer({ host }), { auth: { token: TOKEN } })
      );
    });
    try {
      const response = await post(started.url, { jsonrpc: '2.0', id: 3, method: 'ping' });
      await expectUnauthorized(response);
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });

  it('isLoopbackRemoteAddress：IPv4 / IPv6 / IPv4-mapped 回环认，公网 / 链路本地 / 空 都不认', () => {
    expect(isLoopbackRemoteAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('127.9.9.9')).toBe(true);
    expect(isLoopbackRemoteAddress('::1')).toBe(true);
    expect(isLoopbackRemoteAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('10.0.0.5')).toBe(false);
    expect(isLoopbackRemoteAddress('192.168.1.1')).toBe(false);
    expect(isLoopbackRemoteAddress('::ffff:192.168.1.1')).toBe(false);
    expect(isLoopbackRemoteAddress('fe80::1')).toBe(false);
    expect(isLoopbackRemoteAddress('::1:0')).toBe(false);
    expect(isLoopbackRemoteAddress(undefined)).toBe(false);
    expect(isLoopbackRemoteAddress(null)).toBe(false);
    expect(isLoopbackRemoteAddress('')).toBe(false);
  });
});

describe('MCP 端点鉴权 · tools/list 豁免配置项', () => {
  it('配了名单：tools/list 单帧不带头 → 放行；别的方法不带头 → 401；批量数组帧不豁免；畸形 body 不豁免', async () => {
    const started = await startApp((app) => {
      app.use(
        '/mcp',
        createMcpHttpRouter(createMcpServer({ host }), {
          auth: { token: TOKEN, exemptMethods: ['tools/list'] },
        })
      );
    });
    try {
      const listed = await post(started.url, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(listed.status).toBe(200);
      const body = (await listed.json()) as { result: { tools: unknown[] } };
      expect(body.result.tools.length).toBe(94);

      const other = await post(started.url, { jsonrpc: '2.0', id: 2, method: 'initialize', params: {} });
      await expectUnauthorized(other);

      // 批量数组帧：哪怕每帧都是豁免方法也不豁免（保守 —— 看不清整批内容就不开门）。
      const batch = await post(started.url, [
        { jsonrpc: '2.0', id: 3, method: 'tools/list' },
      ]);
      await expectUnauthorized(batch);

      // 畸形 body：解析不出方法名就不豁免。
      const malformed = await post(started.url, '{"jsonrpc":"2.0","id":4,"method":"tools/list"');
      await expectUnauthorized(malformed);
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });

  it('名单是通用机制（豁免 ping 也行）；没配名单时 tools/list 照样 401（默认保护）', async () => {
    const pingExempt = await startApp((app) => {
      app.use(
        '/mcp',
        createMcpHttpRouter(createMcpServer({ host }), { auth: { token: TOKEN, exemptMethods: ['ping'] } })
      );
    });
    try {
      const pinged = await post(pingExempt.url, { jsonrpc: '2.0', id: 5, method: 'ping' });
      expect(pinged.status).toBe(200);
      const listed = await post(pingExempt.url, { jsonrpc: '2.0', id: 6, method: 'tools/list' });
      await expectUnauthorized(listed);
    } finally {
      await new Promise<void>((resolve) => pingExempt.server.close(() => resolve()));
    }

    const noExempt = await startApp((app) => {
      app.use(
        '/mcp',
        createMcpHttpRouter(createMcpServer({ host }), { auth: { token: TOKEN } })
      );
    });
    try {
      const response = await post(noExempt.url, { jsonrpc: '2.0', id: 7, method: 'tools/list' });
      await expectUnauthorized(response);
    } finally {
      await new Promise<void>((resolve) => noExempt.server.close(() => resolve()));
    }
  });
});

describe('MCP 端点鉴权 · 配置解析（SecretRef 风格：显式入参优先，环境变量后备）', () => {
  it('resolveMcpAuthToken：显式入参 > STRATIX_MCP_TOKEN > 无；空白值算没配；配置值 trim', () => {
    expect(resolveMcpAuthToken({ explicitToken: 'explicit', env: { [MCP_AUTH_TOKEN_ENV_VAR]: 'from-env' } })).toBe('explicit');
    expect(resolveMcpAuthToken({ env: { [MCP_AUTH_TOKEN_ENV_VAR]: 'from-env' } })).toBe('from-env');
    expect(resolveMcpAuthToken({})).toBeNull();
    expect(resolveMcpAuthToken({ explicitToken: '' })).toBeNull();
    expect(resolveMcpAuthToken({ explicitToken: '   ' })).toBeNull();
    expect(resolveMcpAuthToken({ env: { [MCP_AUTH_TOKEN_ENV_VAR]: '  spaced  ' } })).toBe('spaced');
    expect(resolveMcpAuthToken({ explicitToken: '  explicit  ' })).toBe('explicit');
  });

  it('resolveMcpAuthConfig：没配 token → null（不装门）；开关与豁免名单走 显式 ?? 环境 ?? 保守缺省', () => {
    expect(resolveMcpAuthConfig({})).toBeNull();

    const config = resolveMcpAuthConfig({
      explicitToken: ` ${TOKEN} `,
      env: {
        [MCP_AUTH_ALLOW_LOOPBACK_ENV_VAR]: '1',
        [MCP_AUTH_EXEMPT_METHODS_ENV_VAR]: 'tools/list, ping ,, ping',
      },
    });
    expect(config).toEqual({
      token: TOKEN,
      allowLoopbackUnauthenticated: true,
      exemptMethods: ['tools/list', 'ping'],
    });

    // 显式入参压过环境变量；'0' / 大写 TRUE 的开关口径。
    expect(
      resolveMcpAuthConfig({
        explicitToken: TOKEN,
        explicitAllowLoopback: false,
        env: { [MCP_AUTH_ALLOW_LOOPBACK_ENV_VAR]: '1' },
      })?.allowLoopbackUnauthenticated
    ).toBe(false);
    expect(
      resolveMcpAuthConfig({
        explicitToken: TOKEN,
        env: { [MCP_AUTH_ALLOW_LOOPBACK_ENV_VAR]: 'TRUE' },
      })?.allowLoopbackUnauthenticated
    ).toBe(true);
    expect(
      resolveMcpAuthConfig({
        explicitToken: TOKEN,
        env: { [MCP_AUTH_ALLOW_LOOPBACK_ENV_VAR]: '0' },
      })?.allowLoopbackUnauthenticated
    ).toBe(false);
    expect(
      resolveMcpAuthConfig({
        explicitToken: TOKEN,
        explicitExemptMethods: ['ping'],
        env: { [MCP_AUTH_EXEMPT_METHODS_ENV_VAR]: 'tools/list' },
      })?.exemptMethods
    ).toEqual(['ping']);
  });

  it('空 token 的门 = 恒放行（createMcpBearerAuthGate 对空白 token 不装门）', async () => {
    const started = await startApp((app) => {
      app.use('/mcp', createMcpBearerAuthGate({ token: '   ' }));
      app.use('/mcp', createMcpHttpRouter(createMcpServer({ host })));
    });
    try {
      const response = await post(started.url, { jsonrpc: '2.0', id: 1, method: 'ping' });
      expect(response.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });

  it('extractBearerCredential：scheme 大小写不敏感；凭据原文不 trim；非字符串 / 非 Bearer 形状 → null', () => {
    expect(extractBearerCredential('Bearer abc')).toBe('abc');
    expect(extractBearerCredential('bearer abc')).toBe('abc');
    expect(extractBearerCredential('BEARER\tabc')).toBe('abc');
    expect(extractBearerCredential('Bearer  abc ')).toBe('abc ');
    expect(extractBearerCredential('Bearer')).toBeNull();
    expect(extractBearerCredential('Basic abc')).toBeNull();
    expect(extractBearerCredential('')).toBeNull();
    expect(extractBearerCredential(undefined)).toBeNull();
    expect(extractBearerCredential(null)).toBeNull();
    expect(extractBearerCredential(42)).toBeNull();
  });
});

describe('MCP 端点鉴权 · 未配门时 §4.5 scope guard 行为不变（对照用例）', () => {
  it('st_ 作用域令牌照常进 scope guard（invalid_scope_token → task_scope_violation 信封，不是 401）', async () => {
    const started = await startApp((app) => {
      app.use('/mcp', createMcpHttpRouter(createMcpServer({ host })));
    });
    try {
      const response = await post(
        started.url,
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'stratix_registry', arguments: {} } },
        { authorization: 'Bearer st_looks-like-scope-token' }
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        result?: { isError?: boolean; structuredContent?: { error?: { code: string } } };
      };
      expect(body.result?.isError).toBe(true);
      expect(body.result?.structuredContent?.error?.code).toBe('task_scope_violation');
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });
});
