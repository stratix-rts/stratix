/**
 * 文件职责：中央 scope guard（SAC A3）的验收 —— principal 解析、白名单判定（纯函数），
 *   以及 tools/call **唯一入口**上的守门矩阵：协议层（handlePayload）与 HTTP 传输层（真 express + fetch）。
 * 输入：真 MCP server + 真凭据服务（临时目录落盘）+ 可拨动的时钟；HTTP 段真起 express。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 绕开 server 直接调工具 handler —— 那条路没有 guard，验不出「入口只有一处」；
 *   2. 只看拒绝不看文案 —— 文案必须说清是哪一条不满足（弱模型据此改下一步）；
 *   3. 放宽 legacy 的断言 —— 「legacy 不受影响」拿同一份调用带不带头的结果逐字比。
 */

import express from 'express';
import fs from 'fs';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

import {
  createMemoryTaskClaimCredentialStore,
  createNodeTaskClaimCredentialService,
  createTaskClaimCredentialService,
  type TaskClaimCredentialService,
} from '../../../app/services/task-claim-credential';
import type { GapLedger, GapRejectionInput } from '../../../app/services/gap-ledger';
import type { TaskResultService } from '../../../app/services/task-result';
import { createStore, type CoreStore } from '../../../core/store';
import type { WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { buildToolRegistry } from '../registry';
import { createDefaultMcpServer, createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import {
  evaluateTaskScope,
  resolveMcpPrincipal,
  scopeTokenFromAuthorization,
  scopeTokenFromCallArgs,
  TASK_SCOPE_VIOLATION_CODE,
  TASK_SCOPE_WHITELIST,
  type McpPrincipal,
} from '../scope-guard';
import { createMcpHttpRouter } from '../transport/http';
import type { JsonRpcResponse, JsonSchemaObject, McpHost, ToolCallResult, ToolSpec } from '../types';

/** 固定起点：2026-12-09T09:00:00Z；令牌有效期 15 分钟。 */
const T0 = Date.UTC(2026, 11, 9, 9, 0, 0);
const TTL = 15 * 60 * 1000;
/** 令牌绑定的那一个任务，与另一条任务。 */
const TASK = 'task_1796805208378_4';
const OTHER_TASK = 'task_1796805208378_9';
const WORKER = 'openclaw:glm-worker';
/** 一枚与作用域令牌无关的 legacy 凭据（API key 一类）。 */
const LEGACY_BEARER = 'sk-legacy-api-key-0123456789';

/** SPEC 点名的白名单（顺序即 SPEC 的书写顺序）。 */
const SPEC_WHITELIST: readonly string[] = [
  'stratix_task_claim',
  'stratix_task_status',
  'stratix_task_result',
  'stratix_task_heartbeat',
  'stratix_task_complete',
  'stratix_task_fail',
  'stratix_task_question',
  'stratix_review_submit',
  'stratix_registry',
  'stratix_capability_get',
];

/**
 * 白名单里用**桩**顶替的工具名（守门按名字与入参判定，不看 handler）。
 * why 用桩：这些用例要断言「guard 拒了 ⇒ handler 零执行」「guard 放行了 ⇒ handler 真正执行」，
 *   只有桩数得出调用次数。
 * SAC 批次集成（wave-a）：
 *   - `stratix_task_claim` / `stratix_task_heartbeat` 自 A1 起是真工具（已在 `DEFAULT_MCP_TOOLS` 里）。
 *     夹具里仍用桩**顶替**同名真工具（注册表按名字去重，见 rig）—— A3 的断言逐字不动；
 *     守门套在真工具上的组合行为另立一条用例验（「A3 的守门套在 A1 的真实工具上」）。
 *   - `stratix_capability_get` 自 A0 起是真工具，A3 的用例里没有专问它的桩断言 —— 不顶替，走真工具
 *     （见「走的是真实工具」那条）。
 */
const STUBBED_WHITELIST_TOOLS: readonly string[] = [
  'stratix_task_claim',
  'stratix_task_heartbeat',
  'stratix_task_complete',
  'stratix_task_fail',
  'stratix_task_question',
  'stratix_review_submit',
];

function makeTemp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/* ------------------------------------------------------------------ *
 * 夹具
 * ------------------------------------------------------------------ */

function makeStore(): CoreStore {
  const task = (id: string, prompt: string): NonNullable<WorldState['tasks']>[number] => ({
    id,
    characterId: 'ch_kimi',
    prompt,
    status: 'running',
    createdAt: T0,
    startedAt: T0,
    endedAt: null,
    output: '',
  });
  return createStore({
    characters: [{ id: 'ch_kimi', name: 'Kimi', persona: '', level: 1, experience: 0, agentKind: 'kimi' }],
    tasks: [task(TASK, 'A3 作用域令牌'), task(OTHER_TASK, '别人的任务')],
    missions: [],
    units: [],
  } as Partial<WorldState>);
}

/** 缺口账本替身：只收「记一笔」的事实。 */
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

/** 任务结果读口替身：回一份标着 taskId 的在办信封。 */
function makeTaskResults(): TaskResultService {
  return {
    get: async (taskId: string) => ({ taskId, status: 'running' }),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  } as unknown as TaskResultService;
}

interface Stub {
  readonly spec: ToolSpec;
  /** 这件桩工具被真正执行过的调用（guard 放行才会到这里）。 */
  readonly calls: Readonly<Record<string, unknown>>[];
}

/** 一件尚未实现的工具的桩：只记录入参并回 ok。 */
function stub(name: string, inputSchema: JsonSchemaObject): Stub {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    spec: {
      name,
      description: `桩工具 ${name}（白名单里的工具，按名字判定；夹具用桩顶替真 handler）`,
      inputSchema,
      errors: [],
      readOnly: true,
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

const TASK_ID_SCHEMA: JsonSchemaObject = {
  type: 'object',
  properties: { task_id: { type: 'string' } },
  additionalProperties: false,
};

/**
 * 结局三件桩的入参形状：与真工具一样声明 `claim_epoch` —— 守门放行后会给这三件补入令牌绑定的
 * epoch（SAC FIX2 · F-04），桩的 schema 得认这个键才过得了注册表的入参校验。
 */
const RESULT_STUB_SCHEMA: JsonSchemaObject = {
  type: 'object',
  properties: { task_id: { type: 'string' }, claim_epoch: { type: 'integer' } },
  additionalProperties: false,
};
const RESULT_STUB_TOOLS: ReadonlySet<string> = new Set([
  'stratix_task_complete',
  'stratix_task_fail',
  'stratix_task_question',
]);

interface Rig {
  readonly server: McpServer;
  readonly host: McpHost;
  readonly credentials: TaskClaimCredentialService;
  readonly clock: { now: number };
  /** 绑定 TASK / epoch 1 的令牌。 */
  readonly token: string;
  /** 绑定 OTHER_TASK / epoch 1 的令牌。 */
  readonly otherToken: string;
  readonly gaps: GapRejectionInput[];
  readonly stubs: ReadonlyMap<string, Stub>;
  readonly dispatched: string[];
}

function rig(options: { withStubs?: boolean; withCredentials?: boolean } = {}): Rig {
  const store = makeStore();
  const gaps: GapRejectionInput[] = [];
  const dispatched: string[] = [];
  const clock = { now: T0 };
  const credentials = createTaskClaimCredentialService({
    store: createMemoryTaskClaimCredentialStore(),
    now: () => clock.now,
  });
  const host: McpHost = {
    getWorldState: () => store.getState(),
    dispatchCommand: (command) => {
      dispatched.push(command.type);
    },
    taskResults: makeTaskResults(),
    gapLedger: makeGapLedger(gaps),
    ...(options.withCredentials === false ? {} : { taskClaimCredentials: credentials }),
  };
  const stubList = (options.withStubs === false ? [] : STUBBED_WHITELIST_TOOLS).map((name) =>
    stub(
      name,
      name === 'stratix_task_claim'
        ? {
            type: 'object',
            properties: { claim: { type: 'boolean' }, limit: { type: 'integer' } },
            additionalProperties: false,
          }
        : RESULT_STUB_TOOLS.has(name)
          ? RESULT_STUB_SCHEMA
          : TASK_ID_SCHEMA,
    ),
  );
  // SAC 批次集成（wave-a）：桩**顶替**同名真工具（A1 的 stratix_task_claim / stratix_task_heartbeat 已在
  // DEFAULT_MCP_TOOLS 里；注册表对重名抛错）。守门只按名字与入参判定，换成谁来当 handler 不影响被测的判定。
  const stubbedNames = new Set(stubList.map((item) => item.spec.name));
  const server = createMcpServer({
    host,
    registry: buildToolRegistry([
      ...DEFAULT_MCP_TOOLS.filter((tool) => !stubbedNames.has(tool.name)),
      ...stubList.map((item) => item.spec),
    ]),
  });
  return {
    server,
    host,
    credentials,
    clock,
    token: credentials.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL }).token,
    otherToken: credentials.issueTaskClaimCredential({
      taskId: OTHER_TASK, workerId: WORKER, epoch: 1, ttlMs: TTL,
    }).token,
    gaps,
    stubs: new Map(stubList.map((item) => [item.spec.name, item])),
    dispatched,
  };
}

interface Failure {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly hint: string;
}

interface Envelope {
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: Failure;
}

interface Outcome {
  readonly frame: JsonRpcResponse | null;
  readonly envelope: Envelope;
}

let sequence = 0;

/** 经协议层入口发一次 tools/call（authorization 传 undefined = 没带 Authorization 头）。 */
async function call(
  server: McpServer,
  name: string,
  args: Readonly<Record<string, unknown>>,
  authorization?: string,
): Promise<Outcome> {
  const frame = await server.handlePayload(
    { jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } },
    authorization === undefined ? undefined : { authorization },
  );
  const result = frame && 'result' in frame ? (frame.result as ToolCallResult) : undefined;
  return { frame, envelope: (result?.structuredContent ?? {}) as Envelope };
}

const bearer = (token: string): string => `Bearer ${token}`;

function expectScopeViolation(outcome: Outcome, pattern: RegExp): Failure {
  // 业务失败：JSON-RPC **成功**帧 + isError 信封（不进 JSON-RPC error 层，HTTP 也恒 200）。
  expect(outcome.frame).not.toBeNull();
  expect(outcome.frame && 'error' in outcome.frame).toBe(false);
  expect(outcome.envelope.ok).toBe(false);
  const error = outcome.envelope.error;
  if (!error) throw new Error('期望失败信封带 error');
  expect(error.code).toBe(TASK_SCOPE_VIOLATION_CODE);
  expect(error.retryable).toBe(false);
  expect(error.message).toMatch(pattern);
  return error;
}

/* ------------------------------------------------------------------ *
 * 纯函数
 * ------------------------------------------------------------------ */

describe('scope guard · principal 解析（纯函数）', () => {
  it('Authorization 头里凭据以 st_ 开头才是作用域令牌；其余一律回 null（走原路径）', () => {
    expect(scopeTokenFromAuthorization(undefined)).toBeNull();
    expect(scopeTokenFromAuthorization('')).toBeNull();
    expect(scopeTokenFromAuthorization('   ')).toBeNull();
    expect(scopeTokenFromAuthorization(`Bearer ${LEGACY_BEARER}`)).toBeNull();
    expect(scopeTokenFromAuthorization('Basic dXNlcjpwYXNz')).toBeNull();
    expect(scopeTokenFromAuthorization('Bearer')).toBeNull();

    expect(scopeTokenFromAuthorization('Bearer st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')).toBe(
      'st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );
    // scheme 大小写、多个空格都认；没写 scheme 也认。
    expect(scopeTokenFromAuthorization('bearer   st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')).toBe(
      'st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );
    expect(scopeTokenFromAuthorization('st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')).toBe(
      'st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );
  });

  it('写歪的 st_ 凭据也当作用域令牌（交给形状校验去拒），绝不因为拼写差异变回 legacy', () => {
    expect(scopeTokenFromAuthorization('Bearer st_not_a_token junk')).toBe('st_not_a_token junk');
    expect(scopeTokenFromAuthorization('Basic st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')).toBe(
      'st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );
    // st_ 出现在凭据中间 / scheme 里不算（只认凭据的开头）。
    expect(scopeTokenFromAuthorization('Bearer xst_abc')).toBeNull();
    expect(scopeTokenFromAuthorization('st_Bearer abc')).toBeNull();
  });

  it('前缀大小写不敏感：ST_ / St_ / sT_ 开头的凭据同样当作用域令牌（原文返回，不改大小写）', () => {
    const token = 'st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    for (const prefix of ['ST_', 'St_', 'sT_']) {
      const variant = prefix + token.slice('st_'.length);
      expect(scopeTokenFromAuthorization(`Bearer ${variant}`)).toBe(variant);
      expect(scopeTokenFromAuthorization(`bearer   ${variant}`)).toBe(variant);
      expect(scopeTokenFromAuthorization(`Basic ${variant}`)).toBe(variant);
      expect(scopeTokenFromAuthorization(variant)).toBe(variant);
    }
    // 只认凭据的开头：前缀出现在中间 / scheme 里不算（大小写不敏感之后仍然如此）。
    expect(scopeTokenFromAuthorization('Bearer XST_abc')).toBeNull();
    expect(scopeTokenFromAuthorization('ST_Bearer abc')).toBeNull();
    // 比前缀还短的凭据不会因为前缀比较被截断而误判。
    expect(scopeTokenFromAuthorization('Bearer ST')).toBeNull();
    expect(scopeTokenFromAuthorization('Bearer s')).toBeNull();
  });

  it('没带 st_ 凭据 ⇒ legacy，与凭据口接没接无关', () => {
    const credentials = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => T0,
    });
    expect(resolveMcpPrincipal(undefined, credentials)).toEqual({ kind: 'legacy' });
    expect(resolveMcpPrincipal(undefined, undefined)).toEqual({ kind: 'legacy' });
    expect(resolveMcpPrincipal(`Bearer ${LEGACY_BEARER}`, undefined)).toEqual({ kind: 'legacy' });
    expect(resolveMcpPrincipal('Basic dXNlcjpwYXNz', credentials)).toEqual({ kind: 'legacy' });
  });

  it('st_ 令牌校验通过 ⇒ task principal（taskId / workerId / epoch）', () => {
    const credentials = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => T0,
    });
    const issued = credentials.issueTaskClaimCredential({
      taskId: TASK, workerId: WORKER, characterId: 'ch_kimi', epoch: 5, ttlMs: TTL,
    });
    expect(resolveMcpPrincipal(bearer(issued.token), credentials)).toEqual({
      kind: 'task',
      taskId: TASK,
      workerId: WORKER,
      epoch: 5,
    });
  });

  it('st_ 令牌校验不过 ⇒ invalid_scope_token（带原因与文案），**不退回 legacy**', () => {
    const build = (): { readonly clock: { now: number }; readonly credentials: TaskClaimCredentialService } => {
      const clock = { now: T0 };
      return {
        clock,
        credentials: createTaskClaimCredentialService({
          store: createMemoryTaskClaimCredentialStore(),
          now: () => clock.now,
        }),
      };
    };
    const issue = (target: { readonly credentials: TaskClaimCredentialService }): string =>
      target.credentials.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL }).token;

    const expiring = build();
    const expiredToken = issue(expiring);
    expiring.clock.now = T0 + TTL;
    const revoking = build();
    const revokedToken = issue(revoking);
    revoking.credentials.revokeTaskClaimCredential(TASK);

    const cases: Array<{
      readonly authorization: string;
      readonly credentials: TaskClaimCredentialService | undefined;
      readonly reason: string;
    }> = [
      { authorization: bearer(expiredToken), credentials: expiring.credentials, reason: 'expired' },
      { authorization: bearer(revokedToken), credentials: revoking.credentials, reason: 'revoked' },
      { authorization: bearer(`st_${'Z'.repeat(16)}.${'y'.repeat(43)}`), credentials: expiring.credentials, reason: 'unknown' },
      { authorization: 'Bearer st_garbage', credentials: expiring.credentials, reason: 'malformed' },
      // 凭据口没接：校验不了就不认。
      { authorization: bearer(expiredToken), credentials: undefined, reason: 'unverifiable' },
    ];
    for (const item of cases) {
      const principal = resolveMcpPrincipal(item.authorization, item.credentials);
      expect([item.reason, principal.kind]).toEqual([item.reason, 'invalid_scope_token']);
      if (principal.kind !== 'invalid_scope_token') throw new Error('不该走到这里');
      expect(principal.reason).toBe(item.reason);
      expect(principal.message.length).toBeGreaterThan(0);
      // 文案不回显令牌。
      expect(principal.message).not.toContain(expiredToken);
      expect(principal.message).not.toContain(revokedToken);
    }
  });

  it('前缀被改成大写的作用域令牌 ⇒ invalid_scope_token（malformed），**不退回 legacy**', () => {
    const clock = { now: T0 };
    const credentials = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => clock.now,
    });
    const issued = credentials.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL }).token;
    // 对照组：原样带过来是 task principal。
    expect(resolveMcpPrincipal(bearer(issued), credentials)).toMatchObject({ kind: 'task', taskId: TASK });

    for (const prefix of ['ST_', 'St_', 'sT_']) {
      const variant = prefix + issued.slice('st_'.length);
      // 在期：形状校验只认小写 st_ ⇒ malformed。
      expect(resolveMcpPrincipal(bearer(variant), credentials)).toMatchObject({ kind: 'invalid_scope_token', reason: 'malformed' });
      // 过期 / 已吊销之后改前缀：结论不变（还是拒），不会因为绕过前缀判定变回 legacy 全权。
      clock.now = T0 + TTL;
      expect(resolveMcpPrincipal(bearer(variant), credentials)).toMatchObject({ kind: 'invalid_scope_token', reason: 'malformed' });
      clock.now = T0;
    }
    expect(credentials.revokeTaskClaimCredential(TASK)).toBe(1);
    const revokedVariant = 'ST_' + issued.slice('st_'.length);
    const principal = resolveMcpPrincipal(bearer(revokedVariant), credentials);
    expect(principal).toMatchObject({ kind: 'invalid_scope_token', reason: 'malformed' });
    if (principal.kind !== 'invalid_scope_token') throw new Error('不该走到这里');
    // 文案不回显令牌。
    expect(principal.message).not.toContain(revokedVariant);
    expect(principal.message).not.toContain(issued);
    // 凭据口没接也一样拒（校验不了就不认）。
    expect(resolveMcpPrincipal(bearer(revokedVariant), undefined)).toMatchObject({
      kind: 'invalid_scope_token',
      reason: 'unverifiable',
    });
  });

  it('凭据口抛错 ⇒ 收敛成 invalid_scope_token（unverifiable），resolveMcpPrincipal 自己不抛', () => {
    const throwing = {
      verifyTaskClaimCredential: (): never => {
        throw new Error('登记表读不出来');
      },
    };
    expect(
      resolveMcpPrincipal('Bearer st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', throwing),
    ).toMatchObject({ kind: 'invalid_scope_token', reason: 'unverifiable' });
    expect(resolveMcpPrincipal(`Bearer ${LEGACY_BEARER}`, throwing)).toEqual({ kind: 'legacy' });
  });
});

describe('scope guard · 令牌第二种载体：工具入参 scope_token（SAC B05b）', () => {
  /** 一份便宜的真凭据服务（不带 server，纯函数段用）。 */
  function cheapCredentials(): { credentials: TaskClaimCredentialService; clock: { now: number } } {
    const clock = { now: T0 };
    const credentials = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => clock.now,
    });
    return { credentials, clock };
  }

  it('scopeTokenFromCallArgs：键不存在 ⇒ null；字符串原文返回；非字符串 ⇒ 空串（宁拒不提权）', () => {
    expect(scopeTokenFromCallArgs(undefined)).toBeNull();
    expect(scopeTokenFromCallArgs({})).toBeNull();
    expect(scopeTokenFromCallArgs({ task_id: TASK })).toBeNull();
    expect(
      scopeTokenFromCallArgs({ scope_token: 'st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }),
    ).toBe('st_aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    // 键存在但写歪 / 为空 / 类型不对：都按「带了令牌」处理，交给校验口判 malformed —— 不静默变回 legacy。
    expect(scopeTokenFromCallArgs({ scope_token: '' })).toBe('');
    expect(scopeTokenFromCallArgs({ scope_token: 'garbage' })).toBe('garbage');
    expect(scopeTokenFromCallArgs({ scope_token: 42 })).toBe('');
    expect(scopeTokenFromCallArgs({ scope_token: null })).toBe('');
  });

  it('resolveMcpPrincipal：入参令牌校验通过 ⇒ task principal（与头同一把尺：绑定 / 有效期 / 哈希都一样判）', () => {
    const { credentials, clock } = cheapCredentials();
    const token = credentials.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL }).token;
    expect(resolveMcpPrincipal(undefined, credentials, { scope_token: token })).toMatchObject({
      kind: 'task',
      taskId: TASK,
      workerId: WORKER,
      epoch: 1,
    });
    // 过期同样拒：载体不同，口径一致。
    clock.now = T0 + TTL;
    expect(resolveMcpPrincipal(undefined, credentials, { scope_token: token })).toMatchObject({
      kind: 'invalid_scope_token',
      reason: 'expired',
    });
  });

  it('resolveMcpPrincipal：头优先于入参 —— 头里有令牌只看头的；头里不是令牌形状才轮到入参', () => {
    const { credentials } = cheapCredentials();
    const token = credentials.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL }).token;
    const otherToken = credentials
      .issueTaskClaimCredential({ taskId: OTHER_TASK, workerId: WORKER, epoch: 1, ttlMs: TTL })
      .token;
    // 头里有令牌 ⇒ 入参这份被忽略（principal 是头那枚绑定的 TASK，不是入参的 OTHER_TASK）。
    expect(resolveMcpPrincipal(bearer(token), credentials, { scope_token: otherToken })).toMatchObject({
      kind: 'task',
      taskId: TASK,
    });
    // 头里是 legacy 凭据（sk-…，不是作用域令牌）⇒ 头不算数，入参这份按令牌处理。
    expect(resolveMcpPrincipal(`Bearer ${LEGACY_BEARER}`, credentials, { scope_token: token })).toMatchObject({
      kind: 'task',
      taskId: TASK,
    });
    // 两种载体都没有 ⇒ legacy（原路径，与此前逐字一致）。
    expect(resolveMcpPrincipal(undefined, credentials, {})).toEqual({ kind: 'legacy' });
    expect(resolveMcpPrincipal(undefined, credentials, { task_id: TASK })).toEqual({ kind: 'legacy' });
  });

  it('resolveMcpPrincipal：入参里写歪 / 类型不对的令牌 ⇒ invalid_scope_token（malformed），不退回 legacy', () => {
    const { credentials } = cheapCredentials();
    for (const bad of ['garbage', '', 'st_ short', 42, null]) {
      const principal = resolveMcpPrincipal(undefined, credentials, { scope_token: bad });
      expect(principal).toMatchObject({ kind: 'invalid_scope_token', reason: 'malformed' });
    }
    // 校验口没接也一样拒（宁拒）。
    expect(resolveMcpPrincipal(undefined, undefined, { scope_token: 'st_a.b' })).toMatchObject({
      kind: 'invalid_scope_token',
      reason: 'unverifiable',
    });
  });

  // ---- 协议层入口：与头载体同一条守门路径（tools/call 唯一入口）----

  /** 桩 schema：与 B05b 之后的真工具一致地声明 scope_token（五件 worker 协议工具都声明了它）。 */
  const CARRIER_SCHEMA: JsonSchemaObject = {
    type: 'object',
    properties: { task_id: { type: 'string' }, scope_token: { type: 'string' } },
    additionalProperties: false,
  };

  interface CarrierRig {
    readonly server: McpServer;
    readonly credentials: TaskClaimCredentialService;
    readonly clock: { now: number };
    /** 桩被真正执行过的入参（guard 放行才会到这里）。 */
    readonly calls: Readonly<Record<string, unknown>>[];
  }

  /** 白名单里挂一件认 scope_token 的桩工具（顶替真 heartbeat），走 tools/call 唯一入口验载体。 */
  function carrierRig(): CarrierRig {
    const clock = { now: T0 };
    const credentials = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => clock.now,
    });
    const calls: Record<string, unknown>[] = [];
    const probe: ToolSpec = {
      name: 'stratix_task_heartbeat',
      description: '桩工具：按名字过白名单，验入参令牌载体（SAC B05b）',
      inputSchema: CARRIER_SCHEMA,
      errors: [],
      readOnly: true,
      handler: (args) => {
        calls.push(args);
        const envelope = { ok: true, data: { tool: probe.name } };
        return { content: [{ type: 'text' as const, text: JSON.stringify(envelope) }], structuredContent: envelope };
      },
    };
    const server = createMcpServer({
      host: {
        getWorldState: () => makeStore().getState(),
        dispatchCommand: () => {
          /* 桩不派命令 */
        },
        taskClaimCredentials: credentials,
        gapLedger: makeGapLedger([]),
      },
      registry: buildToolRegistry(
        DEFAULT_MCP_TOOLS.filter((tool) => tool.name !== probe.name).concat(probe),
      ),
    });
    return { server, credentials, clock, calls };
  }

  it('协议层：入参令牌放行本任务（guard 放行 → 桩执行；无头也能拿到作用域约束）', async () => {
    const rig = carrierRig();
    const token = rig.credentials
      .issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL })
      .token;
    const outcome = await call(rig.server, 'stratix_task_heartbeat', { taskId: TASK, scopeToken: token });
    expect(outcome.envelope.ok).toBe(true);
    expect(rig.calls).toHaveLength(1);
    expect(rig.calls[0]).toMatchObject({ task_id: TASK, scope_token: token });
  });

  it('协议层：入参令牌绑的是别的任务 ⇒ task_scope_violation，桩零执行', async () => {
    const rig = carrierRig();
    const otherToken = rig.credentials
      .issueTaskClaimCredential({ taskId: OTHER_TASK, workerId: WORKER, epoch: 1, ttlMs: TTL })
      .token;
    const outcome = await call(rig.server, 'stratix_task_heartbeat', { task_id: TASK, scope_token: otherToken });
    expectScopeViolation(outcome, /与令牌绑定的任务/);
    expect(rig.calls).toHaveLength(0);
  });

  it('协议层：入参假令牌 / 过期令牌 ⇒ 拒且不退回 legacy；无头无参的同一调用照常放行（legacy 原路径不变）', async () => {
    const rig = carrierRig();
    const token = rig.credentials
      .issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL })
      .token;
    // 假令牌（没签发过）：guard 拒，进缺口账本的口径与头载体一致。
    const bogus = await call(rig.server, 'stratix_task_heartbeat', {
      taskId: TASK,
      scope_token: 'st_deadbeef.deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    });
    expect(bogus.envelope.error?.code).toBe(TASK_SCOPE_VIOLATION_CODE);
    expect(rig.calls).toHaveLength(0);
    // 过期令牌：同一把尺。
    rig.clock.now = T0 + TTL;
    const expired = await call(rig.server, 'stratix_task_heartbeat', { taskId: TASK, scope_token: token });
    expect(expired.envelope.error?.code).toBe(TASK_SCOPE_VIOLATION_CODE);
    expect(rig.calls).toHaveLength(0);
    // 对照组：无头无参（legacy）的同一调用照常放行 —— 入参载体不影响 legacy 判定。
    const legacy = await call(rig.server, 'stratix_task_heartbeat', { taskId: TASK });
    expect(legacy.envelope.ok).toBe(true);
    expect(rig.calls).toHaveLength(1);
  });
});

describe('scope guard · 白名单判定矩阵 evaluateTaskScope（纯函数）', () => {
  const task: McpPrincipal = { kind: 'task', taskId: TASK, workerId: WORKER, epoch: 1 };
  const legacy: McpPrincipal = { kind: 'legacy' };
  const ids = { task_id: TASK };

  it('白名单与 SPEC 逐条一致（恰好这十件，按名字判定）', () => {
    expect(TASK_SCOPE_WHITELIST.map((entry) => entry.name)).toEqual(SPEC_WHITELIST);
  });

  it('legacy principal：任何工具、任何入参都放行（原路径）', () => {
    expect(evaluateTaskScope(legacy, 'stratix_task_assign', {})).toEqual({ ok: true });
    expect(evaluateTaskScope(legacy, 'stratix_task_status', { task_id: OTHER_TASK })).toEqual({ ok: true });
    expect(evaluateTaskScope(legacy, 'stratix_task_claim', { claim: true })).toEqual({ ok: true });
    expect(evaluateTaskScope(legacy, 'stratix_not_even_registered', { task_id: 'whatever' })).toEqual({ ok: true });
  });

  it('允许：白名单里的工具 + task_id 等于令牌绑定的任务', () => {
    for (const name of SPEC_WHITELIST) {
      if (name === 'stratix_task_claim') continue;
      const verdict = evaluateTaskScope(task, name, ids);
      expect([name, verdict]).toEqual([name, { ok: true }]);
    }
    // 不按任务寻址的三件不带 task_id 也放行；带了且相符也放行。
    expect(evaluateTaskScope(task, 'stratix_registry', {})).toEqual({ ok: true });
    expect(evaluateTaskScope(task, 'stratix_capability_get', { id: 'kimi' })).toEqual({ ok: true });
    expect(evaluateTaskScope(task, 'stratix_registry', ids)).toEqual({ ok: true });
  });

  it('允许：stratix_task_claim 仅 claim:false（只看候选、不认领）', () => {
    expect(evaluateTaskScope(task, 'stratix_task_claim', { claim: false, limit: 3 })).toEqual({ ok: true });
  });

  it('task_id 不符 ⇒ 拒；文案点名入参值与令牌绑定的任务', () => {
    const verdict = evaluateTaskScope(task, 'stratix_task_status', { task_id: OTHER_TASK });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('不该走到这里');
    expect(verdict.violations).toEqual(['task_id_mismatch']);
    expect(verdict.message).toContain(OTHER_TASK);
    expect(verdict.message).toContain(TASK);
    expect(verdict.message).toContain('task_id');
    expect(verdict.hint).toContain(TASK);
  });

  it('task_id 是别的类型 / null / 空串也算不符（必须严格等于）', () => {
    for (const value of [null, '', 42, { id: TASK }, [TASK]]) {
      const verdict = evaluateTaskScope(task, 'stratix_task_status', { task_id: value });
      expect([value, verdict.ok]).toEqual([value, false]);
      if (!verdict.ok) expect(verdict.violations).toEqual(['task_id_mismatch']);
    }
  });

  it('不在白名单 ⇒ 拒（已实现的派单 / 世界快照 / 取消，与没听说过的工具名一视同仁）；文案点名工具', () => {
    for (const name of ['stratix_task_assign', 'stratix_world_snapshot', 'stratix_task_cancel', 'stratix_mission_create', 'stratix_driver_claim']) {
      const verdict = evaluateTaskScope(task, name, {});
      expect([name, verdict.ok]).toEqual([name, false]);
      if (verdict.ok) throw new Error('不该走到这里');
      expect(verdict.violations).toEqual(['tool_not_whitelisted']);
      expect(verdict.message).toContain(`「${name}」`);
      expect(verdict.message).toContain('白名单');
    }
  });

  it('stratix_task_claim 带 claim:true / 没传 claim ⇒ 拒（缺省就是认领）', () => {
    for (const args of [{ claim: true }, { claim: 'false' }, { limit: 2 }]) {
      const verdict = evaluateTaskScope(task, 'stratix_task_claim', args);
      expect([args, verdict.ok]).toEqual([args, false]);
      if (verdict.ok) throw new Error('不该走到这里');
      expect(verdict.violations).toEqual(['claim_must_be_false']);
      expect(verdict.message).toContain('claim:false');
    }
  });

  it('按任务寻址的工具没带 task_id ⇒ 拒（handler 的入参里没有 principal，无从证明说的是哪个任务）', () => {
    for (const name of ['stratix_task_status', 'stratix_task_result', 'stratix_task_heartbeat', 'stratix_task_complete', 'stratix_task_fail', 'stratix_task_question', 'stratix_review_submit']) {
      const verdict = evaluateTaskScope(task, name, {});
      expect([name, verdict.ok]).toEqual([name, false]);
      if (verdict.ok) throw new Error('不该走到这里');
      expect(verdict.violations).toEqual(['task_id_missing']);
      expect(verdict.message).toContain(TASK);
    }
  });

  it('驼峰别名 taskId 同样认：相符放行，不符拒绝；两个键都带时都必须相符', () => {
    expect(evaluateTaskScope(task, 'stratix_task_status', { taskId: TASK })).toEqual({ ok: true });
    const camelMismatch = evaluateTaskScope(task, 'stratix_task_status', { taskId: OTHER_TASK });
    expect(camelMismatch.ok).toBe(false);
    if (!camelMismatch.ok) {
      expect(camelMismatch.violations).toEqual(['task_id_mismatch']);
      expect(camelMismatch.message).toContain('taskId');
    }
    expect(evaluateTaskScope(task, 'stratix_task_status', { task_id: TASK, taskId: TASK })).toEqual({ ok: true });
    expect(evaluateTaskScope(task, 'stratix_task_status', { task_id: TASK, taskId: OTHER_TASK }).ok).toBe(false);
    expect(evaluateTaskScope(task, 'stratix_task_status', { task_id: OTHER_TASK, taskId: OTHER_TASK }).ok).toBe(false);
  });

  it('只认入参自己的键：原型链上的 task_id 不算带', () => {
    const inherited = Object.create({ task_id: OTHER_TASK }) as Record<string, unknown>;
    const verdict = evaluateTaskScope(task, 'stratix_task_status', inherited);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.violations).toEqual(['task_id_missing']);
  });

  it('多条不满足时一次报全（不止报第一条）', () => {
    const verdict = evaluateTaskScope(task, 'stratix_task_assign', { task_id: OTHER_TASK });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error('不该走到这里');
    expect(verdict.violations).toEqual(['tool_not_whitelisted', 'task_id_mismatch']);
    expect(verdict.message).toContain('白名单');
    expect(verdict.message).toContain(OTHER_TASK);

    const claimBoth = evaluateTaskScope(task, 'stratix_task_claim', { claim: true, task_id: OTHER_TASK });
    expect(claimBoth.ok).toBe(false);
    if (!claimBoth.ok) expect(claimBoth.violations).toEqual(['claim_must_be_false', 'task_id_mismatch']);
  });

  it('令牌无效 ⇒ 不论工具、不论入参一律拒；violations 是 token_<原因>', () => {
    const reasons = ['malformed', 'unknown', 'expired', 'revoked', 'unverifiable'] as const;
    for (const reason of reasons) {
      const principal: McpPrincipal = { kind: 'invalid_scope_token', reason, message: `令牌问题：${reason}` };
      for (const [name, args] of [
        ['stratix_task_status', ids],
        ['stratix_registry', {}],
        ['stratix_task_assign', { task_id: OTHER_TASK }],
      ] as const) {
        const verdict = evaluateTaskScope(principal, name, args as Record<string, unknown>);
        expect([reason, name, verdict]).toEqual([reason, name, {
          ok: false,
          violations: [`token_${reason}`],
          message: `令牌问题：${reason}`,
          hint: expect.stringContaining('向编排者报告') as unknown as string,
        }]);
      }
    }
  });
});

/* ------------------------------------------------------------------ *
 * tools/call 入口（协议层）
 * ------------------------------------------------------------------ */

describe('scope guard · tools/call 入口（协议层 handlePayload）', () => {
  it('允许：令牌绑定 TASK ⇒ 查它的状态 / 结果，读名册 —— 走的是真实工具', async () => {
    const r = rig();
    // 入参方言：驼峰（tools/list 广播的就是驼峰；下划线拼写会被 schema 门拒成 invalid_arguments）。
    const status = await call(r.server, 'stratix_task_status', { taskId: TASK }, bearer(r.token));
    // 回执字段名不变（仍是下划线形状）：状态回执里任务键是 task_id。
    expect(status.envelope).toMatchObject({ ok: true, data: { task_id: TASK, status: 'running' } });

    // 结果信封（TaskResultEnvelope）里任务键是驼峰 taskId —— 那份形状不是入参方言，是回执自身的形状。
    const result = await call(r.server, 'stratix_task_result', { taskId: TASK }, bearer(r.token));
    expect(result.envelope).toMatchObject({ ok: true, data: { taskId: TASK, status: 'running' } });

    const registry = await call(r.server, 'stratix_registry', {}, bearer(r.token));
    expect(registry.envelope.ok).toBe(true);
    // 没有任何一条被拒 ⇒ 不入账、不发命令。
    expect(r.gaps).toEqual([]);
    expect(r.dispatched).toEqual([]);

    // SAC 批次集成（wave-a）：`stratix_capability_get` 自 A0 起是真工具 —— 带作用域令牌照样放行到真实 handler。
    // 本夹具没接能力登记表 ⇒ 工具如实回 internal_error（不是 task_scope_violation，说明守门放行了）。
    const capability = await call(r.server, 'stratix_capability_get', {}, bearer(r.token));
    expect(capability.envelope).toMatchObject({ ok: false, error: { code: 'internal_error' } });
  });

  it('允许：白名单里的工具按名字放行（桩被真正执行）', async () => {
    const r = rig();
    for (const name of STUBBED_WHITELIST_TOOLS) {
      const outcome = await call(
        r.server,
        name,
        name === 'stratix_task_claim' ? { claim: false, limit: 3 } : { taskId: TASK },
        bearer(r.token),
      );
      expect([name, outcome.envelope.ok]).toEqual([name, true]);
      expect(r.stubs.get(name)?.calls).toHaveLength(1);
    }
    // SAC FIX2 · F-04：结局三件放行时入参没带 claim_epoch ⇒ 桩收到的是补了令牌 epoch（1）的入参；
    // 其余桩收到的入参与调用方给的逐字一致（桩的 handler 收的是**方言层转译回内部口径**的入参）。
    for (const name of RESULT_STUB_TOOLS) {
      expect(r.stubs.get(name)?.calls).toEqual([{ task_id: TASK, claim_epoch: 1 }]);
    }
    expect(r.stubs.get('stratix_task_heartbeat')?.calls).toEqual([{ task_id: TASK }]);
    expect(r.gaps).toEqual([]);
  });

  it('task_id 不符 ⇒ task_scope_violation；失败信封四元组齐全、文案说清哪一条；handler 零执行', async () => {
    const r = rig();
    const outcome = await call(r.server, 'stratix_task_status', { taskId: OTHER_TASK }, bearer(r.token));
    const error = expectScopeViolation(outcome, /task_id|taskId/);
    expect(error.message).toContain(OTHER_TASK);
    expect(error.message).toContain(TASK);
    expect(error.hint).toContain('白名单');
    // 越界调用碰不到别人的任务：另一条任务的桩 / 状态读口一次都没被真正执行。
    expect(r.stubs.get('stratix_task_heartbeat')?.calls).toEqual([]);
    const heartbeat = await call(r.server, 'stratix_task_heartbeat', { taskId: OTHER_TASK }, bearer(r.token));
    expectScopeViolation(heartbeat, /task_id|taskId/);
    expect(r.stubs.get('stratix_task_heartbeat')?.calls).toEqual([]);
  });

  it('不在白名单 ⇒ task_scope_violation；一条命令都不发', async () => {
    const r = rig();
    for (const name of ['stratix_world_snapshot', 'stratix_task_list', 'stratix_task_wait', 'stratix_session_list', 'stratix_copilot_status']) {
      const outcome = await call(r.server, name, name === 'stratix_task_wait' ? { taskId: TASK } : {}, bearer(r.token));
      expectScopeViolation(outcome, new RegExp(`「${name}」`));
    }
    const assign = await call(
      r.server,
      'stratix_task_assign',
      { character: 'ch_kimi', prompt: '越界派单', driver: 'external:mcp' },
      bearer(r.token),
    );
    expectScopeViolation(assign, /「stratix_task_assign」/);
    expect(r.dispatched).toEqual([]);
  });

  it('stratix_task_claim 只许 claim:false：claim:true / 没传 claim 都拒，桩不执行', async () => {
    const r = rig();
    for (const args of [{ claim: true }, {}]) {
      const outcome = await call(r.server, 'stratix_task_claim', args, bearer(r.token));
      expectScopeViolation(outcome, /claim:false/);
    }
    expect(r.stubs.get('stratix_task_claim')?.calls).toEqual([]);
  });

  it('SAC 批次集成（wave-a）：A3 的守门套在 A1 的真实工具上 —— claim:true 拒在入口，claim:false 放行到真实 handler', async () => {
    // 去掉桩 ⇒ 注册表里是 A1 的真实工具（上面几条用桩顶替它们来数「handler 零执行」，这里验守门与真 handler 的衔接）。
    const r = rig({ withStubs: false });
    // claim:true / 不传 claim（缺省就是认领）：守门先拒 —— 真实 handler 没机会跑
    // （它本会报 invalid_arguments「需要唤醒票」或 internal_error「认领口未接入」，都不是这个码）。
    for (const args of [{ claim: true, workerId: WORKER }, {}]) {
      const outcome = await call(r.server, 'stratix_task_claim', args, bearer(r.token));
      expectScopeViolation(outcome, /claim:false/);
    }
    // claim:false（只看候选）：守门放行 ⇒ 落到真实 handler —— 本夹具没接认领口 ⇒ 如实回 internal_error。
    const candidates = await call(
      r.server, 'stratix_task_claim', { claim: false, limit: 3, workerId: WORKER }, bearer(r.token),
    );
    expect(candidates.envelope).toMatchObject({ ok: false, error: { code: 'internal_error', message: '认领口未接入本进程' } });
    // 续租按任务键寻址：别人的任务拒在入口，自己的放行到真实 handler（续租口没接 ⇒ internal_error）。
    // 文案里点名的键就是调用方给的那个键（对外方言 = 驼峰）。
    expectScopeViolation(
      await call(r.server, 'stratix_task_heartbeat', { taskId: OTHER_TASK }, bearer(r.token)), /task_id|taskId/,
    );
    const renewed = await call(r.server, 'stratix_task_heartbeat', { taskId: TASK }, bearer(r.token));
    expect(renewed.envelope).toMatchObject({ ok: false, error: { code: 'internal_error', message: '续租口未接入本进程' } });
    // A1 的入队工具不在 A3 的白名单里 ⇒ 带作用域令牌一律拒，且真实 handler 没跑（一条命令都没投）。
    const enqueue = await call(r.server, 'stratix_task_enqueue', {}, bearer(r.token));
    expectScopeViolation(enqueue, /「stratix_task_enqueue」/);
    expect(r.dispatched).toEqual([]);
    // 被拒的四次以 task_scope_violation 入账；放行的两次不算越界（工具自己的失败信封照旧按它自己的码入账，
    // 那是 tools/call 既有口径，与守门无关）。
    expect(r.gaps.filter((gap) => gap.code === TASK_SCOPE_VIOLATION_CODE).map((gap) => gap.tool)).toEqual([
      'stratix_task_claim', 'stratix_task_claim', 'stratix_task_heartbeat', 'stratix_task_enqueue',
    ]);
  });

  it('过期 ⇒ 拒（文案说「已过期」），令牌过期不会反而拿到 legacy 的全权', async () => {
    const r = rig();
    r.clock.now = T0 + TTL;
    const outcome = await call(r.server, 'stratix_task_status', { taskId: TASK }, bearer(r.token));
    const error = expectScopeViolation(outcome, /已过期/);
    expect(error.message).toContain(TASK);
    expect(error.hint).toContain('向编排者报告');
    // 换成非白名单工具 + 别的任务也还是拒（不是放行成 legacy）。
    const probe = await call(r.server, 'stratix_world_snapshot', {}, bearer(r.token));
    expectScopeViolation(probe, /已过期/);
  });

  it('已吊销 ⇒ 拒（文案说「已吊销」）', async () => {
    const r = rig();
    expect(r.credentials.revokeTaskClaimCredential(TASK)).toBe(1);
    const outcome = await call(r.server, 'stratix_task_status', { taskId: TASK }, bearer(r.token));
    const error = expectScopeViolation(outcome, /已吊销/);
    expect(error.message).toContain(TASK);
    // 别的任务的令牌不受这枚吊销的影响。
    const other = await call(r.server, 'stratix_task_status', { taskId: OTHER_TASK }, bearer(r.otherToken));
    expect(other.envelope).toMatchObject({ ok: true, data: { task_id: OTHER_TASK } });
  });

  it('没签发过 / 格式不对 的 st_ 令牌 ⇒ 拒', async () => {
    const r = rig();
    const unknown = await call(r.server, 'stratix_registry', {}, bearer(`st_${'Z'.repeat(16)}.${'y'.repeat(43)}`));
    expectScopeViolation(unknown, /没有签发过/);
    const malformed = await call(r.server, 'stratix_registry', {}, 'Bearer st_garbage');
    expectScopeViolation(malformed, /格式不合法/);
  });

  it('前缀改成大写绕不过（wave-a 评审 A3-2）：在期 / 过期 / 已吊销的令牌把 st_ 改成 ST_ 照样拒，拿不到 legacy 的全权', async () => {
    const upper = (token: string): string => `ST_${token.slice('st_'.length)}`;
    const inFlight = rig();
    // 对照组：不带 Authorization 的同一份调用是放行的（白名单外的 stratix_world_snapshot 是全权才调得到的）。
    const legacy = await call(inFlight.server, 'stratix_world_snapshot', {});
    expect(legacy.envelope.ok).toBe(true);
    // 在期：前缀改了大小写 ⇒ 形状校验判 malformed ⇒ 拒；白名单里、task_id 相符的工具也拒（桩零执行）。
    expectScopeViolation(
      await call(inFlight.server, 'stratix_task_heartbeat', { taskId: TASK }, bearer(upper(inFlight.token))),
      /格式不合法/,
    );
    expect(inFlight.stubs.get('stratix_task_heartbeat')?.calls).toEqual([]);

    // 过期：改前缀大小写也不会变回 legacy —— 白名单外的工具照拒，一条命令都不发。
    const expired = rig();
    expired.clock.now = T0 + TTL;
    expectScopeViolation(
      await call(expired.server, 'stratix_world_snapshot', {}, bearer(upper(expired.token))),
      /格式不合法/,
    );
    expect(expired.dispatched).toEqual([]);

    // 已吊销：同上。
    const revoked = rig();
    expect(revoked.credentials.revokeTaskClaimCredential(TASK)).toBe(1);
    expectScopeViolation(
      await call(revoked.server, 'stratix_task_list', {}, bearer(upper(revoked.token))),
      /格式不合法/,
    );
    expect(revoked.gaps.map((gap) => gap.code)).toEqual([TASK_SCOPE_VIOLATION_CODE]);
    expect(JSON.stringify(revoked.gaps)).not.toContain(revoked.token);
  });

  it('宿主没接凭据口 ⇒ st_ 令牌一律拒（校验不了就不放行）；不带令牌的调用照常', async () => {
    const r = rig({ withCredentials: false });
    expect('taskClaimCredentials' in r.host).toBe(false);
    const rejected = await call(r.server, 'stratix_task_status', { taskId: TASK }, bearer(r.token));
    expectScopeViolation(rejected, /校验/);
    const legacy = await call(r.server, 'stratix_task_status', { taskId: TASK });
    expect(legacy.envelope).toMatchObject({ ok: true, data: { task_id: TASK } });
  });

  it('legacy 不受影响：同一份调用，不带 Authorization 与带非 st_ 凭据，结果逐字相同', async () => {
    const r = rig();
    // 等值用例必须钉时钟：world_snapshot 的 taken_at 取 Date.now()，三次调用跨毫秒就会差 1。
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1796829625000);
    try {
      const cases: Array<{ readonly name: string; readonly args: Readonly<Record<string, unknown>> }> = [
        { name: 'stratix_task_status', args: { taskId: OTHER_TASK } },
        { name: 'stratix_world_snapshot', args: {} },
        { name: 'stratix_registry', args: {} },
        { name: 'stratix_task_status', args: {} },
        { name: 'stratix_not_registered', args: {} },
        { name: 'stratix_task_claim', args: { claim: true } },
      ];
      for (const item of cases) {
        const bare = await call(r.server, item.name, item.args);
        const withKey = await call(r.server, item.name, item.args, `Bearer ${LEGACY_BEARER}`);
        const basic = await call(r.server, item.name, item.args, 'Basic dXNlcjpwYXNz');
        expect(withKey.envelope).toEqual(bare.envelope);
        expect(basic.envelope).toEqual(bare.envelope);
        // 帧只差 id；分型（成功帧 / JSON-RPC error）与信封都一样。
        expect(withKey.frame === null).toBe(bare.frame === null);
        expect((withKey.frame && 'error' in withKey.frame) ?? false).toBe((bare.frame && 'error' in bare.frame) ?? false);
      }
      // legacy 调 claim:true 的 stratix_task_claim 放行（三次都真正执行了桩）——
      // 「只许 claim:false」只约束带作用域令牌的调用。
      expect(r.stubs.get('stratix_task_claim')?.calls).toHaveLength(3);
    } finally {
      nowSpy.mockRestore();
    }
    // 这些调用里没有一条是因为作用域被拒的（它们各自照旧报参数错误 / 未知工具）。
    expect(r.gaps.map((gap) => gap.code)).not.toContain(TASK_SCOPE_VIOLATION_CODE);
    expect(r.dispatched).toEqual([]);
  });

  it('越界一律入缺口账本（码 / 工具 / 入参），且账本事实里没有令牌', async () => {
    const r = rig();
    await call(r.server, 'stratix_task_status', { taskId: OTHER_TASK }, bearer(r.token));
    await call(r.server, 'stratix_world_snapshot', {}, bearer(r.token));
    expect(r.gaps.map((gap) => [gap.surface, gap.tool, gap.code])).toEqual([
      ['mcp', 'stratix_task_status', TASK_SCOPE_VIOLATION_CODE],
      ['mcp', 'stratix_world_snapshot', TASK_SCOPE_VIOLATION_CODE],
    ]);
    // 账本记的是守门看到的那份入参（对外方言：驼峰）。
    expect(r.gaps[0]?.args).toEqual({ taskId: OTHER_TASK });
    expect(JSON.stringify(r.gaps)).not.toContain(r.token);
    expect(JSON.stringify(r.gaps)).not.toContain('Authorization');
  });

  it('通知类（无 id）越界：不回包，但同样拒、同样入账、handler 零执行', async () => {
    const r = rig();
    const frame = await r.server.handlePayload(
      { jsonrpc: '2.0', method: 'tools/call', params: { name: 'stratix_task_heartbeat', arguments: { taskId: OTHER_TASK } } },
      { authorization: bearer(r.token) },
    );
    expect(frame).toBeNull();
    expect(r.gaps.map((gap) => gap.code)).toEqual([TASK_SCOPE_VIOLATION_CODE]);
    expect(r.stubs.get('stratix_task_heartbeat')?.calls).toEqual([]);
  });

  it('不在白名单的工具名不区分「没注册」与「不许调」——拿作用域令牌探不出工具面', async () => {
    const r = rig();
    // 没注册的非白名单工具名：拒成 task_scope_violation，而不是 -32602「未知工具」。
    const unregistered = await call(r.server, 'stratix_not_a_tool', {}, bearer(r.token));
    expectScopeViolation(unregistered, /「stratix_not_a_tool」/);
    // 已注册但不在白名单的：同样拒（注册与否不改变结论）。
    const registered = await call(r.server, 'stratix_mission_decompose', {}, bearer(r.token));
    expectScopeViolation(registered, /「stratix_mission_decompose」/);
    // 白名单里但注册表没有的：guard 放行，照常回 -32602 未知工具（不是越界）。
    // SAC 批次集成（wave-a）：例子从 stratix_task_heartbeat 换成 stratix_task_complete —— 前者自 A1 起
    // 已在 DEFAULT_MCP_TOOLS 里（去掉桩也注册着），后者仍是「白名单里有、注册表里没有」的那一类。
    // SAC B04：stratix_task_complete 也成了真工具 —— 这一类改用一份**去掉它**的注册表来验
    //   （守门只按名字判定，不看谁注册；断言本身一字不动）。
    const wholeList = rig({ withStubs: false });
    const notRegistered: Rig = {
      ...wholeList,
      server: createMcpServer({
        host: wholeList.host,
        registry: buildToolRegistry(DEFAULT_MCP_TOOLS.filter((tool) => tool.name !== 'stratix_task_complete')),
      }),
    };
    const unimplemented = await call(notRegistered.server, 'stratix_task_complete', { taskId: TASK }, bearer(notRegistered.token));
    expect(unimplemented.envelope).toEqual({});
    expect(unimplemented.frame && 'error' in unimplemented.frame ? unimplemented.frame.error.code : null).toBe(-32602);
    // 缺工具名照旧是 -32602（先于 guard，与此前一致）。
    const missingName = await notRegistered.server.handlePayload(
      { jsonrpc: '2.0', id: 9001, method: 'tools/call', params: { arguments: {} } },
      { authorization: bearer(notRegistered.token) },
    );
    expect(missingName && 'error' in missingName ? missingName.error.code : null).toBe(-32602);
    // legacy 调没注册的白名单工具名：与此前一致，-32602。
    const legacyProbe = await call(notRegistered.server, 'stratix_task_complete', { taskId: TASK });
    expect(legacyProbe.frame && 'error' in legacyProbe.frame ? legacyProbe.frame.error.code : null).toBe(-32602);
  });

  it('tools/list / initialize / ping 不受令牌影响（guard 只守 tools/call）', async () => {
    const r = rig();
    for (const method of ['tools/list', 'initialize', 'ping']) {
      const bare = await r.server.handlePayload({ jsonrpc: '2.0', id: ++sequence, method });
      const scoped = await r.server.handlePayload({ jsonrpc: '2.0', id: ++sequence, method }, { authorization: bearer(r.token) });
      expect(scoped && 'result' in scoped ? scoped.result : null).toEqual(bare && 'result' in bare ? bare.result : null);
    }
    expect(r.gaps).toEqual([]);
  });

  it('stdio 路径（handleLine，没有 Authorization 头）恒为 legacy：行为逐字不变', async () => {
    const r = rig();
    const frame = JSON.stringify({
      jsonrpc: '2.0', id: 7001, method: 'tools/call',
      params: { name: 'stratix_task_claim', arguments: { claim: true } },
    });
    const line = await r.server.handleLine(frame);
    expect(line).not.toBeNull();
    // legacy 调 claim:true 的桩 ⇒ 放行（只有带作用域令牌时才要求 claim:false）。
    expect(JSON.parse(line ?? 'null')).toMatchObject({ result: { structuredContent: { ok: true } } });
    expect(r.stubs.get('stratix_task_claim')?.calls).toHaveLength(1);
  });

  it('createCoreMcpHost 把 taskClaimCredentials 原样透传；没给就不挂这个键', () => {
    const service = createTaskClaimCredentialService({
      store: createMemoryTaskClaimCredentialStore(),
      now: () => T0,
    });
    const wired = createCoreMcpHost({ store: makeStore(), taskClaimCredentials: service });
    expect(wired.taskClaimCredentials).toBe(service);
    const bare = createCoreMcpHost({ store: makeStore() });
    expect('taskClaimCredentials' in bare).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 * HTTP 传输层（真 express + fetch）
 * ------------------------------------------------------------------ */

interface HttpResult {
  readonly status: number;
  readonly body: (JsonRpcResponse & { result?: { isError?: boolean } }) | null;
}

async function post(
  baseUrl: string,
  name: string,
  args: Readonly<Record<string, unknown>>,
  authorization?: string,
): Promise<HttpResult> {
  const response = await fetch(baseUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } }),
  });
  const text = await response.text();
  return { status: response.status, body: text.length === 0 ? null : (JSON.parse(text) as HttpResult['body']) };
}

function envelopeOf(result: HttpResult): Partial<Envelope> {
  const structured = (result.body?.result as { structuredContent?: Envelope } | undefined)?.structuredContent;
  return structured ?? {};
}

describe('scope guard · HTTP 传输层（Authorization: Bearer st_… 经 POST /mcp 进来）', () => {
  let server: Server;
  let baseUrl: string;
  let dataDir: string;
  let credentials: TaskClaimCredentialService;
  const clock = { now: T0 };
  /** token 绑定 TASK；otherToken 绑定 OTHER_TASK（留给「已吊销」那一条，不受时钟拨动影响）。 */
  let token: string;
  let otherToken: string;
  const gaps: GapRejectionInput[] = [];

  beforeAll(async () => {
    // 数据目录自己管生命周期（整段 describe 共用，afterAll 才删）。
    dataDir = makeTemp('stratix-scope-guard-http-');
    // 生产口径的装配：真落盘的凭据服务 + createCoreMcpHost 透传 + 默认全套工具 + HTTP 路由。
    credentials = createNodeTaskClaimCredentialService({ dataDir, now: () => clock.now });
    const issue = (): string =>
      credentials.issueTaskClaimCredential({ taskId: TASK, workerId: WORKER, epoch: 1, ttlMs: TTL }).token;
    token = issue();
    otherToken = credentials.issueTaskClaimCredential({
      taskId: OTHER_TASK, workerId: WORKER, epoch: 1, ttlMs: TTL,
    }).token;
    const host = createCoreMcpHost({
      store: makeStore(),
      taskClaimCredentials: credentials,
      taskResults: makeTaskResults(),
      gapLedger: makeGapLedger(gaps),
    });
    const app = express();
    app.use('/mcp', createMcpHttpRouter(createDefaultMcpServer(host)));
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('允许：带有效令牌查自己任务的状态与结果（HTTP 200 + ok 信封）', async () => {
    const status = await post(baseUrl, 'stratix_task_status', { taskId: TASK }, bearer(token));
    expect(status.status).toBe(200);
    expect(envelopeOf(status)).toMatchObject({ ok: true, data: { task_id: TASK, status: 'running' } });
    const result = await post(baseUrl, 'stratix_task_result', { taskId: TASK }, bearer(token));
    expect(envelopeOf(result)).toMatchObject({ ok: true, data: { taskId: TASK } });
  });

  it('task_id 不符 ⇒ HTTP 恒 200，帧里是 task_scope_violation 的 isError 信封', async () => {
    const outcome = await post(baseUrl, 'stratix_task_status', { taskId: OTHER_TASK }, bearer(token));
    expect(outcome.status).toBe(200);
    expect(outcome.body?.result?.isError).toBe(true);
    const error = envelopeOf(outcome).error;
    if (!error) throw new Error('期望失败信封带 error');
    expect(error.code).toBe(TASK_SCOPE_VIOLATION_CODE);
    expect(error.retryable).toBe(false);
    expect(error.message).toContain(OTHER_TASK);
  });

  it('不在白名单 ⇒ 拒', async () => {
    const outcome = await post(baseUrl, 'stratix_task_assign', { character: 'ch_kimi', prompt: 'x' }, bearer(token));
    expect(envelopeOf(outcome).error?.code).toBe(TASK_SCOPE_VIOLATION_CODE);
  });

  it('过期 ⇒ 拒（HTTP 仍恒 200）', async () => {
    clock.now = T0 + TTL;
    const expired = await post(baseUrl, 'stratix_task_status', { taskId: TASK }, bearer(token));
    expect(expired.status).toBe(200);
    expect(envelopeOf(expired).error).toMatchObject({ code: TASK_SCOPE_VIOLATION_CODE });
    if (envelopeOf(expired).error) expect(envelopeOf(expired).error?.message).toContain('已过期');
  });

  it('已吊销 ⇒ 拒（HTTP 仍恒 200）', async () => {
    // 前一条用例已把时钟拨过 TTL：这里现签一枚（在期）再吊销，结论不依赖用例先后。
    otherToken = credentials.issueTaskClaimCredential({
      taskId: OTHER_TASK, workerId: WORKER, epoch: 1, ttlMs: TTL,
    }).token;
    expect(credentials.revokeTaskClaimCredential(OTHER_TASK)).toBe(1);
    const revoked = await post(
      baseUrl, 'stratix_task_status', { taskId: OTHER_TASK }, bearer(otherToken),
    );
    expect(revoked.status).toBe(200);
    expect(envelopeOf(revoked).error).toMatchObject({ code: TASK_SCOPE_VIOLATION_CODE });
    if (envelopeOf(revoked).error) expect(envelopeOf(revoked).error?.message).toContain('已吊销');
  });

  it('scheme 写歪（bearer 小写 / 多空格）也不会变回 legacy：照样按作用域令牌处理', async () => {
    const outcome = await post(baseUrl, 'stratix_world_snapshot', {}, `bearer   ${token}`);
    expect(envelopeOf(outcome).error?.code).toBe(TASK_SCOPE_VIOLATION_CODE);
  });

  it('legacy 不受影响：不带 Authorization，或带非 st_ 的 Bearer，都能调白名单外的工具，结果逐字相同', async () => {
    // 选 stratix_task_list：它不在白名单里，且返回里没有每次调用都变的时间戳。
    const scoped = await post(baseUrl, 'stratix_task_list', {}, bearer(token));
    expect(envelopeOf(scoped).error?.code).toBe(TASK_SCOPE_VIOLATION_CODE);

    const bare = await post(baseUrl, 'stratix_task_list', {});
    const withKey = await post(baseUrl, 'stratix_task_list', {}, `Bearer ${LEGACY_BEARER}`);
    const basic = await post(baseUrl, 'stratix_task_list', {}, 'Basic dXNlcjpwYXNz');
    expect(bare.status).toBe(200);
    expect(envelopeOf(bare).ok).toBe(true);
    expect(envelopeOf(withKey)).toEqual(envelopeOf(bare));
    expect(envelopeOf(basic)).toEqual(envelopeOf(bare));
    expect(bare.body?.result).toEqual(withKey.body?.result);
    expect(bare.body?.result).toEqual(basic.body?.result);
  });

  it('前缀改成大写（ST_）同样按作用域令牌处理：照拒，不会变回 legacy（wave-a 评审 A3-2）', async () => {
    const variant = `ST_${token.slice('st_'.length)}`;
    const outcome = await post(baseUrl, 'stratix_task_list', {}, `Bearer ${variant}`);
    expect(outcome.status).toBe(200);
    expect(outcome.body?.result?.isError).toBe(true);
    const error = envelopeOf(outcome).error;
    if (!error) throw new Error('期望失败信封带 error');
    expect(error.code).toBe(TASK_SCOPE_VIOLATION_CODE);
    expect(error.message).toMatch(/格式不合法/);
    // 不带这枚改过前缀的凭据，同一份调用是放行的 —— 拒绝来自令牌被当成作用域令牌，而不是别的。
    const legacy = await post(baseUrl, 'stratix_task_list', {});
    expect(envelopeOf(legacy).ok).toBe(true);
  });

  it('越界的调用都进了缺口账本（码 = task_scope_violation），账本事实里没有令牌', () => {
    expect(gaps.length).toBeGreaterThan(0);
    expect(new Set(gaps.map((gap) => gap.code))).toEqual(new Set([TASK_SCOPE_VIOLATION_CODE]));
    expect(JSON.stringify(gaps)).not.toContain(token);
    expect(JSON.stringify(gaps)).not.toContain(otherToken);
  });
});
