/**
 * 文件职责：写面调用方身份门（mission_1798519797778_147 · caller-guard）的验收 ——
 *   身份解析与名单判定（纯函数）、tools/call 唯一入口上的守门矩阵（协议层）与
 *   HTTP 传输层（真 express + fetch）、context.ts 的缺省装配（环境变量解析）。
 * 输入：真 MCP server（最小注册表：一写一读两件桩）+ 缺口账本替身 + 显式名单配置；HTTP 段真起 express。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 绕开 server 直接调工具 handler —— 那条路没有门，验不出「入口只有一处」；
 *   2. 断言放宽到「有错就行」—— 拒因（missing / unknown）、配置提示（STRATIX_MCP_CALLER）
 *      与账本 code（write_caller_missing / write_caller_unknown / write_call_accepted）都要钉；
 *   3. 只钉配置了名单的世界 —— 「未配置 = 行为逐字不变」（含 stdio 无头通道）是本门的
 *      兼容性验收项，回归断言与正向断言同权重。
 */

import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { createCoreMcpHost } from '../context';
import {
  evaluateWriteCaller,
  parseWriteCallerEntries,
  resolveMcpWriteCallerConfig,
  resolveWriteCallerIdentity,
  WRITE_CALLER_ENV_VAR,
  writeCallAuditToolName,
} from '../caller-guard';
import type { GapLedger, GapRejectionInput } from '../../../app/services/gap-ledger';
import { buildToolRegistry } from '../registry';
import { createMcpServer, type McpServer } from '../server';
import { createMcpHttpRouter } from '../transport/http';
import type { JsonRpcResponse, JsonSchemaObject, McpHost, ToolSpec } from '../types';

/* ------------------------------------------------------------------ *
 * 夹具
 * ------------------------------------------------------------------ */

/** 缺口账本替身：只收「记一笔」的事实（与 scope-guard.test 同款）。 */
function makeGapLedger(sink: GapRejectionInput[]): GapLedger {
  return {
    record: (rejection: GapRejectionInput) => {
      sink.push(rejection);
      return { ok: true, error: null };
    },
    summary: () => {
      throw new Error('本用例不读账本');
    },
  } as unknown as GapLedger;
}

/** 一件桩工具：记录被真正执行的调用（门放行才会到这里）并回成功信封。 */
function stubTool(name: string, readOnly: boolean): { readonly spec: ToolSpec; readonly calls: Readonly<Record<string, unknown>>[] } {
  const calls: Record<string, unknown>[] = [];
  const schema: JsonSchemaObject = { type: 'object', properties: {}, additionalProperties: false };
  return {
    calls,
    spec: {
      name,
      description: `桩工具 ${name}（caller-guard 夹具；readOnly=${readOnly}）`,
      inputSchema: schema,
      errors: [],
      readOnly,
      handler: (args) => {
        calls.push(args);
        const envelope = { ok: true, data: { tool: name, args } };
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(envelope) }],
          structuredContent: envelope,
        };
      },
    },
  };
}

const WRITE_TOOL = 'stratix_callerguard_write';
const READ_TOOL = 'stratix_callerguard_read';

interface RigOptions {
  /** 名单（显式形态）；不传 = 不挂键（门不存在）。 */
  readonly callers?: readonly string[];
  readonly ledger?: GapLedger;
}

interface Rig {
  readonly server: McpServer;
  readonly write: { readonly spec: ToolSpec; readonly calls: Readonly<Record<string, unknown>>[] };
  readonly read: { readonly spec: ToolSpec; readonly calls: Readonly<Record<string, unknown>>[] };
}

function makeRig(options: RigOptions = {}): Rig {
  const host = {
    ...(options.callers ? { mcpWriteCallers: resolveMcpWriteCallerConfig({ explicitCallers: options.callers }) } : {}),
    ...(options.ledger ? { gapLedger: options.ledger } : {}),
  } as McpHost;
  const write = stubTool(WRITE_TOOL, false);
  const read = stubTool(READ_TOOL, true);
  const server = createMcpServer({ host, registry: buildToolRegistry([write.spec, read.spec]) });
  return { server, write, read };
}

type CallOptions =
  | { readonly kind: 'no-context' }
  | { readonly kind: 'context'; readonly authorization?: string };

/** 经协议层入口发一次 tools/call（kind: 'no-context' = stdio 形态：不传调用上下文）。 */
async function callTool(server: McpServer, name: string, args: Record<string, unknown>, options: CallOptions): Promise<JsonRpcResponse | null> {
  const params = { name, arguments: args };
  if (options.kind === 'no-context') {
    return server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/call', params });
  }
  return server.handlePayload(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params },
    { authorization: options.authorization },
  );
}

/** 取回执里的统一信封（tools/call 的业务结果都在 structuredContent）。 */
function envelopeOf(response: JsonRpcResponse | null): { ok: boolean; error?: { code: string; message: string; retryable: boolean; hint: string; details?: Record<string, unknown> } } {
  const result = (response as { result?: { structuredContent?: unknown } } | null)?.result;
  return (result?.structuredContent ?? {}) as ReturnType<typeof envelopeOf>;
}

const CALLER = 'tester';
const OTHER_CALLER = 'intruder';

/* ------------------------------------------------------------------ *
 * 纯函数：名单解析 / 身份解析 / 判定
 * ------------------------------------------------------------------ */

describe('resolveMcpWriteCallerConfig：显式入参优先、环境变量后备、空白 = 未配置', () => {
  it(`环境变量 ${WRITE_CALLER_ENV_VAR}：逗号分隔、逐条 trim、空条目丢弃`, () => {
    const config = resolveMcpWriteCallerConfig({ env: { [WRITE_CALLER_ENV_VAR]: 'tester, copilot ,  ' } });
    expect(config).not.toBeNull();
    expect([...(config?.allowedCallers ?? [])].sort()).toEqual(['copilot', 'tester']);
    expect(config?.source).toBe('env');
  });

  it('显式入参优先于环境变量（两处都有时只认显式）', () => {
    const config = resolveMcpWriteCallerConfig({
      explicitCallers: ['solo'],
      env: { [WRITE_CALLER_ENV_VAR]: 'env-caller' },
    });
    expect(config?.source).toBe('explicit');
    expect(config?.allowedCallers.has('solo')).toBe(true);
    expect(config?.allowedCallers.has('env-caller')).toBe(false);
  });

  it('两处都没有（或解析后一条不剩）⇒ null = 未配置 = 门不存在', () => {
    expect(resolveMcpWriteCallerConfig({})).toBeNull();
    expect(resolveMcpWriteCallerConfig({ env: { [WRITE_CALLER_ENV_VAR]: '   ' } })).toBeNull();
    expect(resolveMcpWriteCallerConfig({ env: {} })).toBeNull();
    expect(resolveMcpWriteCallerConfig({ explicitCallers: ['  ,  '] })).toBeNull();
  });

  it('parseWriteCallerEntries：多段输入全部展开；undefined ⇒ 空数组', () => {
    expect(parseWriteCallerEntries(['a,b', ' c '])).toEqual(['a', 'b', 'c']);
    expect(parseWriteCallerEntries(undefined)).toEqual([]);
  });
});

describe('resolveWriteCallerIdentity：Bearer 头是身份、作用域令牌不是', () => {
  it('非 st_ 的 Bearer 凭据 = 调用方身份（原文）', () => {
    expect(resolveWriteCallerIdentity('Bearer tester', undefined)).toBe('tester');
    expect(resolveWriteCallerIdentity('bearer tester', undefined)).toBe('tester');
  });

  it('st_ 作用域令牌（头或入参载体）不算调用方身份 ⇒ null（scope guard 的事）', () => {
    const token = 'st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    expect(resolveWriteCallerIdentity(`Bearer ${token}`, undefined)).toBeNull();
    expect(resolveWriteCallerIdentity(undefined, { scopeToken: token })).toBeNull();
    expect(resolveWriteCallerIdentity(undefined, { scope_token: token })).toBeNull();
  });

  it('没带头 / 光秃 Bearer / 空凭据 ⇒ null（匿名）', () => {
    expect(resolveWriteCallerIdentity(undefined, undefined)).toBeNull();
    expect(resolveWriteCallerIdentity('Bearer', undefined)).toBeNull();
    expect(resolveWriteCallerIdentity('Bearer   ', undefined)).toBeNull();
    expect(resolveWriteCallerIdentity('Basic dXNlcjpwYXNz', undefined)).toBeNull();
  });

  it('evaluateWriteCaller：在名单放行、缺身份 missing、不在名单 unknown', () => {
    const config = resolveMcpWriteCallerConfig({ explicitCallers: [CALLER] })!;
    expect(evaluateWriteCaller(CALLER, config)).toEqual({ ok: true, caller: CALLER });
    expect(evaluateWriteCaller(null, config)).toEqual({ ok: false, reason: 'missing' });
    expect(evaluateWriteCaller(OTHER_CALLER, config)).toEqual({ ok: false, reason: 'unknown' });
  });

  it('writeCallAuditToolName：工具名::身份（冒号在账本 IDENT 词表内）', () => {
    expect(writeCallAuditToolName(WRITE_TOOL, CALLER)).toBe(`${WRITE_TOOL}::${CALLER}`);
  });
});

/* ------------------------------------------------------------------ *
 * 协议层（handlePayload）守门矩阵
 * ------------------------------------------------------------------ */

describe('caller-guard · 未配置名单：门不存在，行为与此前逐字一致', () => {
  it('写面工具匿名调用照常放行（HTTP 形态传了上下文也没门）', async () => {
    const rig = makeRig();
    const response = await callTool(rig.server, WRITE_TOOL, {}, { kind: 'context' });
    expect(envelopeOf(response).ok).toBe(true);
    expect(rig.write.calls).toHaveLength(1);
  });

  it('stdio 形态（不传调用上下文）写面匿名照常放行', async () => {
    const rig = makeRig();
    const response = await callTool(rig.server, WRITE_TOOL, {}, { kind: 'no-context' });
    expect(envelopeOf(response).ok).toBe(true);
    expect(rig.write.calls).toHaveLength(1);
  });
});

describe('caller-guard · 配置了名单：写面要求身份，只读不受影响', () => {
  let sink: GapRejectionInput[];
  let rig: Rig;

  beforeEach(() => {
    sink = [];
    rig = makeRig({ callers: [CALLER], ledger: makeGapLedger(sink) });
  });

  it('写面无凭据 ⇒ 拒（write_caller_required + STRATIX_MCP_CALLER 配置提示），handler 零执行，账本记 missing', async () => {
    const envelope = envelopeOf(await callTool(rig.server, WRITE_TOOL, {}, { kind: 'context' }));
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('write_caller_required');
    expect(envelope.error?.retryable).toBe(false);
    expect(envelope.error?.hint).toContain(WRITE_CALLER_ENV_VAR);
    expect(envelope.error?.hint).toContain('Authorization: Bearer');
    expect(rig.write.calls).toHaveLength(0);
    expect(sink).toHaveLength(1);
    expect(sink[0]?.code).toBe('write_caller_missing');
    expect(sink[0]?.tool).toBe(WRITE_TOOL);
    expect(sink[0]?.surface).toBe('mcp');
  });

  it('写面身份不在名单 ⇒ 拒（unknown），账本记 write_caller_unknown', async () => {
    const envelope = envelopeOf(
      await callTool(rig.server, WRITE_TOOL, {}, { kind: 'context', authorization: `Bearer ${OTHER_CALLER}` }),
    );
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('write_caller_required');
    expect(rig.write.calls).toHaveLength(0);
    expect(sink).toHaveLength(1);
    expect(sink[0]?.code).toBe('write_caller_unknown');
  });

  it('写面带名单内身份 ⇒ 放行，账本记 write_call_accepted（tool = 工具名::身份）', async () => {
    const envelope = envelopeOf(
      await callTool(rig.server, WRITE_TOOL, {}, { kind: 'context', authorization: `Bearer ${CALLER}` }),
    );
    expect(envelope.ok).toBe(true);
    expect(rig.write.calls).toHaveLength(1);
    expect(sink).toHaveLength(1);
    expect(sink[0]?.code).toBe('write_call_accepted');
    expect(sink[0]?.tool).toBe(`${WRITE_TOOL}::${CALLER}`);
  });

  it('只读工具匿名照常（既不拒也不记账）', async () => {
    const envelope = envelopeOf(await callTool(rig.server, READ_TOOL, {}, { kind: 'context' }));
    expect(envelope.ok).toBe(true);
    expect(rig.read.calls).toHaveLength(1);
    expect(sink).toHaveLength(0);
  });

  it('stdio 形态（无头通道）不受门影响：写面匿名照常、不记账', async () => {
    const envelope = envelopeOf(await callTool(rig.server, WRITE_TOOL, {}, { kind: 'no-context' }));
    expect(envelope.ok).toBe(true);
    expect(rig.write.calls).toHaveLength(1);
    expect(sink).toHaveLength(0);
  });

  it('st_ 作用域令牌不当身份用：它归 scope guard（此夹具没配凭据口 ⇒ invalid_scope_token 拒，且不落 write_caller 账）', async () => {
    const token = 'st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const envelope = envelopeOf(
      await callTool(rig.server, WRITE_TOOL, {}, { kind: 'context', authorization: `Bearer ${token}` }),
    );
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('task_scope_violation');
    expect(sink.filter((entry) => entry.code.startsWith('write_caller'))).toHaveLength(0);
    expect(sink.filter((entry) => entry.code === 'write_call_accepted')).toHaveLength(0);
  });

  it('未知工具名不进门（照旧 unknown_tool 的 -32602，不落 write_caller 账）', async () => {
    const response = await callTool(rig.server, 'stratix_callerguard_missing', {}, { kind: 'context' });
    expect((response as { error?: { code: number } })?.error?.code).toBe(-32602);
    expect(sink.filter((entry) => entry.code.startsWith('write_caller'))).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 * HTTP 传输层（真 express + fetch）：端到端同一道门
 * ------------------------------------------------------------------ */

describe('caller-guard · HTTP 面端到端', () => {
  let server: Server | undefined;
  let url: string;

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      if (!server) {
        resolve();
        return;
      }
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
    server = undefined;
  });

  function startHttp(rig: Rig): void {
    const app = express();
    app.use('/mcp', createMcpHttpRouter(rig.server));
    server = app.listen(0);
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  }

  async function post(body: Record<string, unknown>, authorization?: string): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(authorization === undefined ? {} : { authorization }),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  it('配置名单后：写面无凭据被拒（信封 write_caller_required，HTTP 200 + isError）；带头放行；只读匿名照常', async () => {
    const sink: GapRejectionInput[] = [];
    const rig = makeRig({ callers: [CALLER], ledger: makeGapLedger(sink) });
    startHttp(rig);

    const denied = await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: WRITE_TOOL, arguments: {} } });
    expect(denied.status).toBe(200);
    const deniedEnvelope = (denied.body as { result?: { structuredContent?: Record<string, unknown> } }).result?.structuredContent ?? {};
    expect(deniedEnvelope['ok']).toBe(false);
    expect((deniedEnvelope['error'] as { code: string })['code']).toBe('write_caller_required');
    expect(rig.write.calls).toHaveLength(0);
    expect(sink.map((entry) => entry.code)).toEqual(['write_caller_missing']);

    const accepted = await post(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: WRITE_TOOL, arguments: {} } },
      `Bearer ${CALLER}`,
    );
    const acceptedEnvelope = (accepted.body as { result?: { structuredContent?: Record<string, unknown> } }).result?.structuredContent ?? {};
    expect(acceptedEnvelope['ok']).toBe(true);
    expect(rig.write.calls).toHaveLength(1);
    expect(sink.map((entry) => entry.code)).toEqual(['write_caller_missing', 'write_call_accepted']);
    expect(sink[1]?.tool).toBe(`${WRITE_TOOL}::${CALLER}`);

    const anonymousRead = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: READ_TOOL, arguments: {} } });
    const readEnvelope = (anonymousRead.body as { result?: { structuredContent?: Record<string, unknown> } }).result?.structuredContent ?? {};
    expect(readEnvelope['ok']).toBe(true);
    expect(sink).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------ *
 * context.ts 缺省装配：显式入参优先、环境变量后备、未配置不挂键
 * ------------------------------------------------------------------ */

describe('createCoreMcpHost · 写面调用方名单装配', () => {
  it('配置了 STRATIX_MCP_CALLER ⇒ 挂键（名单逐条 trim 去空）', () => {
    const host = createCoreMcpHost({ mcpWriteCallerEnv: { [WRITE_CALLER_ENV_VAR]: 'tester, copilot , ' } });
    expect(host.mcpWriteCallers?.source).toBe('env');
    expect([...(host.mcpWriteCallers?.allowedCallers ?? [])].sort()).toEqual(['copilot', 'tester']);
  });

  it('未配置（显式传空 env 屏蔽宿主环境）⇒ 不挂键 = 门不存在', () => {
    const host = createCoreMcpHost({ mcpWriteCallerEnv: {} });
    expect(host.mcpWriteCallers).toBeUndefined();
  });

  it('显式入参优先于环境变量', () => {
    const host = createCoreMcpHost({
      mcpWriteCallers: ['solo'],
      mcpWriteCallerEnv: { [WRITE_CALLER_ENV_VAR]: 'env-caller' },
    });
    expect(host.mcpWriteCallers?.source).toBe('explicit');
    expect(host.mcpWriteCallers?.allowedCallers.has('solo')).toBe(true);
    expect(host.mcpWriteCallers?.allowedCallers.has('env-caller')).toBe(false);
  });
});
