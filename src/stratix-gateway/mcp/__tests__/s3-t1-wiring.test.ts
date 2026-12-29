/**
 * 文件职责：S3 T1（task_1798458602204_9 · docs/design/mcp-surface-final-spec.md §6 必含清单组 1–3）的
 *   **接线级**守卫 —— 每一组至少一条用例穿过真实装配层，不接受纯函数单测冒充接线证据：
 *   组 1 返回体具名字段 + driver.claim 返 driverName：真 MCP server（createMcpServer）的信封出口 +
 *     生产副驾装配函数（createAtlasCopilotMcpServer）+ 主面 /mcp 的真 HTTP 路由（createMcpHttpRouter）
 *     —— 线上回包就是 v3 信封；旧 87 件逐动作工具同一条链上**字节不包**（金丝雀并存）；
 *     生产挂载行本身用静态读源钉（import index.ts 会真起 gateway，见 tests/contract/rest-face.test.ts 的同一理由）。
 *   组 2 两张状态机表 + 枚举表 + runbook：tools/list 的真线格式里逐行读得到；相位词表 = core 实况，
 *     且与状态机真实行为对得上（done 唯一不可逆）。
 *   组 3 task.get / checkpoint / update / reopen：真 core 运行时（createCoreRuntime）+ 真 core store +
 *     真 SQLite（生产同款适配器）+ 真 core task manager（context 布线的 taskWriter）+ 真执行环
 *     （app 层 TaskService.extendTaskTimeout）+ 真台账文件（<dataDir>/task-*.jsonl 落盘读回）。
 * 输入：见各 describe 的夹具段。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 状态机 / 库 / 信封出口 —— reopen 必须真的过一遍 core 状态机并落盘，断言「任务真的回 queued、
 *      台账真的有一行」，不是「回执长得对」；
 *   2. 不改既有测试 —— 本文件只追加；域工具 action 计数的既有断言由 domain-tools*.test.ts 自己守；
 *   3. 不在这里重抄 surface-model 的表文 —— 说明面断言只钉「单一源的行逐行在线上」与「口径 = core 实况」。
 */

import { createFakeProcessFactory } from '../../../app/__tests__/helpers/fake-process';
import { createClaudeAdapter } from '../../../app/services/cli-transport/adapters/claude';
import { createCliTransport } from '../../../app/services/cli-transport/runtime';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import { adoptResidualTask as adoptResidualTaskIntoWorld } from '../../../app/services/persistence/task-world-adoption';
import { createTaskDriverService } from '../../../app/services/task-driver';
import type { TaskResultService } from '../../../app/services/task-result';
import {
  createTaskService,
  type TaskTimeoutExtendAuditEntry,
} from '../../../app/services/task-service';
import { emitCommand, onWorldEvent, resetBus } from '../../../core/bus';
import { scopeOf } from '../../../core/project/entity-scope';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { CharacterTask } from '../../../core/types';
import { destroyDatabase, getDatabase } from '../../../stratix-database';
import express from 'express';
import * as fs from 'fs';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import * as path from 'path';

import { createAtlasCopilotMcpServer } from '../copilot';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import {
  ENUM_TABLE_LINES,
  MISSION_PHASES,
  MISSION_STATE_MACHINE_LINES,
  RUNBOOK_LINES,
  TASK_STATE_MACHINE_LINES,
  TASK_STATES,
} from '../surface-model';
import { DOMAIN_MCP_TOOLS, S3_NEW_CAPABILITY_ROUTE_TARGETS } from '../tools/domain';
import { EXECUTOR_ONBOARD_MCP_TOOLS } from '../tools/executor-verify';
import { PIPELINE_MCP_TOOLS } from '../tools/pipeline';
import { TASK_CHECKPOINT_LEDGER_FILE_NAME } from '../tools/task-checkpoint-ledger';
import { TASK_REOPEN_LEDGER_FILE_NAME } from '../tools/task-reopen-ledger';
import { createServiceStorage } from '../../service/storage';
import { createMcpHttpRouter } from '../transport/http';
import type { JsonRpcResponse, McpHost, ToolCallResult } from '../types';

/* ────────────────────────── 常量与夹具 ────────────────────────── */

const T0 = 1_700_000_000_000;
/** 本文件统一的外部 driver（名册里显式接管过 = 活跃 driver）。 */
const DRIVER = 'external:zhaoye';
/** HTTP 段的另一条车道（预先接管的活跃 driver；claim 用例断言「从它手里接管」）。 */
const OTHER_DRIVER = 'external:other';
/** 生产主面 /mcp 的注册清单原文（index.ts 挂载行里的那一段；静态读源钉它逐字不变）。 */
// @since task_1798562255951_13（名册归档查询面）：组合根自装的第四件（mission 域只读面）。
const PRODUCTION_REGISTRY_LITERAL =
  'buildToolRegistry([...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS, ...MISSION_ARCHIVE_MCP_TOOLS])';
const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

type Structured = Record<string, unknown>;

/** v3 信封里的具名主键 / 元数据键（§2.4 信封层锁死的三个键）。 */
const V3_KEYS = ['envelope_at'] as const;

function makeStore(tasks: readonly CharacterTask[] = []): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [],
    units: [],
    missions: [],
    tasks: [...tasks],
  });
}

function makeTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_s3_1',
    characterId: 'ch_kimi',
    prompt: '# 任务全文\n\n把北门的部署摸清，写成一份可核对的清单',
    status: 'failed',
    createdAt: T0,
    startedAt: T0 + 10,
    endedAt: T0 + 900,
    output: '通道 429：额度耗尽',
    ...patch,
  };
}

/** 任务账本行（真库那条）。 */
function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'ch_kimi',
    prompt: '# 库行任务全文\n\n逐条核对南门的巡检记录',
    status: 'failed',
    output: '失败原因：门禁 typecheck 红',
    createdAt: T0,
    startedAt: T0 + 1,
    endedAt: T0 + 2,
    ...patch,
  };
}

/**
 * 任务结果读口替身 —— `task.get` 的库行读口只认「宿主有账本通路」这个事实（findPersistedTaskForRead 的闸），
 * 真正的读库走 DAO 的 loadTaskById（真库），不经这个替身。
 */
const taskResultsGate = {
  get: async () => null,
  list: async () => ({ tasks: [], nextCursor: null }),
  wait: async () => null,
} as unknown as TaskResultService;

function dbHandle(): SqliteDatabaseLike {
  return getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
}

/* ────────────────────────── 真装配：宿主 / server / HTTP ────────────────────────── */

interface HostBuildContext {
  readonly store: CoreStore;
  readonly dataDir: string;
}

/** 真 core 宿主（context 布线：真 task manager / 真库读口 / 真名册）—— 生产口径的内存态 + 本文件的落盘目录。 */
function makeHost(context: HostBuildContext, overrides: Partial<CoreMcpHostOptions> = {}): McpHost {
  const drivers = createTaskDriverService();
  drivers.claim(scopeOf(null), DRIVER);
  return createCoreMcpHost({
    store: context.store,
    dispatch: emitCommand,
    drivers,
    defaultDriver: DRIVER,
    dataDir: context.dataDir,
    ...overrides,
  });
}

/** 组 3 专用：真库已初始化 ⇒ 宿主挂账本通路门（findPersistedTaskForRead 的闸），库行读口才开。 */
function makeDbHost(context: HostBuildContext, overrides: Partial<CoreMcpHostOptions> = {}): McpHost {
  return makeHost(context, { taskResults: taskResultsGate, ...overrides });
}

/** 主面 /mcp 的 server 装配 —— 与 index.ts 挂载行**同一组选项**（注册清单原文由静态读源钉）。 */
function makeMainFaceServer(host: McpHost): McpServer {
  return createMcpServer({
    host,
    registry: buildToolRegistry([...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS]),
    v3Envelope: true,
    v3EnvelopeScope: 'domain',
  });
}

let rpcSequence = 0;

/** 进程内走真 server 的 JSON-RPC 入口（与 HTTP 路由调用的是同一个 handlePayload）。 */
async function callServer(
  server: McpServer,
  name: string,
  args: Readonly<Record<string, unknown>>,
): Promise<ToolCallResult> {
  const response: JsonRpcResponse | null = await server.handlePayload({
    jsonrpc: '2.0',
    id: ++rpcSequence,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (response === null || !('result' in response)) throw new Error('期望 JSON-RPC 成功帧');
  return (response as { result: ToolCallResult }).result;
}

function structuredOf(result: ToolCallResult): Structured {
  return (result.structuredContent ?? {}) as Structured;
}

/** 经 `stratix_task` 域工具调一个 action（编排面的真实到达路径：域工具 → action 分发 → 实现件）。 */
function callTask(server: McpServer, action: string, args: Readonly<Record<string, unknown>>): Promise<ToolCallResult> {
  return callServer(server, 'stratix_task', { action, ...args });
}

async function listTools(server: McpServer): Promise<Array<{ name: string; description: string; inputSchema: Structured }>> {
  const response: JsonRpcResponse | null = await server.handlePayload({ jsonrpc: '2.0', id: ++rpcSequence, method: 'tools/list' });
  if (response === null || !('result' in response)) throw new Error('期望 tools/list 成功帧');
  return (response as { result: { tools: Array<{ name: string; description: string; inputSchema: Structured }> } }).result.tools;
}

/* ══════════════════════════ 组 1：返回体具名字段 + driver.claim 返 driverName ══════════════════════════ */

describe('S3 T1 组 1 · 具名字段信封：生产装配面（副驾真装配函数 + 主面 HTTP 线格式）', () => {
  let context: HostBuildContext;
  let stopRuntime: () => void;

  beforeEach(() => {
    context = { store: makeStore(), dataDir: fs.mkdtempSync(path.join('/tmp', 'stratix-s3-t1-g1-')) };
    stopRuntime = createCoreRuntime({ store: context.store }).start();
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(context.dataDir, { recursive: true, force: true });
  });

  /** 名册里**没人接管过**的宿主（claim 一次才会 changed:true；与 makeHost 的「预先接管」区分开）。 */
  function unclaimedHost(): McpHost {
    return createCoreMcpHost({ store: context.store, dispatch: emitCommand, drivers: createTaskDriverService(), dataDir: context.dataDir });
  }

  it('副驾面（createAtlasCopilotMcpServer 生产装配函数）：stratix_driver claim 回执带具名主键 driverName + envelope_at，旧键全保留', async () => {
    const server = createAtlasCopilotMcpServer(unclaimedHost());
    const result = await callServer(server, 'stratix_driver', { action: 'claim', instance: scopeOf(null), driver: DRIVER });
    expect(result.isError).toBeFalsy();
    const v3 = structuredOf(result);
    expect(v3['ok']).toBe(true);
    // 组 1 的点名词：claim → driverName（qwen G1 全卷最大卡点）。
    expect(v3['driverName']).toBe(DRIVER);
    expect(typeof v3['envelope_at']).toBe('string');
    expect(v3['envelope_at']).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // 载荷展平：旧回执键一个不丢（只增键）。
    expect(v3['driver']).toBe(DRIVER);
    expect(v3['instance_id']).toBe(scopeOf(null));
    expect(v3['changed']).toBe(true);
    // content 文本块与 structuredContent 是同一份 v3 信封（只读 content 的客户端拿到同一形状）。
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual(v3);
  });

  it('同一台副驾 server 上，白名单里的旧面逐动作工具 stratix_task_status 字节不包：{ok, data} 原形，无 envelope_at / 无顶层具名主键', async () => {
    context.store.setState((state) => ({ ...state, tasks: [makeTask()] }));
    const server = createAtlasCopilotMcpServer(makeHost(context));
    const legacy = structuredOf(await callServer(server, 'stratix_task_status', { taskId: 'task_s3_1' }));
    expect(Object.keys(legacy).sort()).toEqual(['data', 'ok']);
    expect(legacy['ok']).toBe(true);
    expect((legacy['data'] as Structured)['task_id']).toBe('task_s3_1');
    expect((legacy['data'] as Structured)['status']).toBe('failed');
    for (const key of V3_KEYS) expect(key in legacy).toBe(false);
    expect('taskId' in legacy).toBe(false);
    expect('state' in legacy).toBe(false);
  });

  it('写成功带 state：stratix_task reopen 回执 {ok, taskId, state:"queued", envelope_at, …}（具名主键 taskId 桥接自 task_id）', async () => {
    context.store.setState((state) => ({ ...state, tasks: [makeTask()] }));
    const result = await callTask(makeMainFaceServer(makeHost(context)), 'reopen', { taskId: 'task_s3_1', reason: '通道已恢复' });
    expect(result.isError).toBeFalsy();
    const v3 = structuredOf(result);
    expect(v3['ok']).toBe(true);
    expect(v3['taskId']).toBe('task_s3_1');
    expect(v3['task_id']).toBe('task_s3_1');
    expect(v3['state']).toBe('queued');
    expect(typeof v3['envelope_at']).toBe('string');
  });

  it('失败面同一出口：域工具 task_not_found → v3 {ok:false, code:not_found, message, envelope_at} + isError；旧面工具同样的失败仍是 {ok:false, error}', async () => {
    const server = makeMainFaceServer(makeHost(context));
    const domain = await callTask(server, 'get', { taskId: 'task_ghost' });
    expect(domain.isError).toBe(true);
    expect(structuredOf(domain)).toEqual({ ok: false, code: 'not_found', message: expect.stringContaining('task_ghost'), envelope_at: expect.any(String) });

    const legacy = await callServer(server, 'stratix_task_status', { taskId: 'task_ghost' });
    const legacyEnvelope = structuredOf(legacy);
    expect(legacyEnvelope['ok']).toBe(false);
    expect('code' in legacyEnvelope).toBe(false);
    expect('envelope_at' in legacyEnvelope).toBe(false);
    expect((legacyEnvelope['error'] as { code: string }).code).toBe('task_not_found');
  });

  it('生产接线钉（静态读源）：主面 /mcp 挂载行与副驾装配都显式开 v3Envelope:true + v3EnvelopeScope:domain；注册清单与本测试副本同一段原文', () => {
    const gatewaySource = fs.readFileSync(path.join(ROOT, 'src', 'stratix-gateway', 'index.ts'), 'utf8');
    const mountLine = gatewaySource.split('\n').find((line) => line.includes("app.use('/mcp', createMcpHttpRouter("));
    expect(mountLine).toBeDefined();
    expect(mountLine).toContain('host: mcpHost');
    expect(mountLine).toContain(PRODUCTION_REGISTRY_LITERAL);
    expect(mountLine).toContain("v3Envelope: true, v3EnvelopeScope: 'domain'");
    const copilotSource = fs.readFileSync(path.join(ROOT, 'src', 'stratix-gateway', 'mcp', 'copilot.ts'), 'utf8');
    expect(copilotSource).toContain("createMcpServer({ host, registry: buildToolRegistry(audited), v3Envelope: true, v3EnvelopeScope: 'domain' })");
  });
});

describe('S3 T1 组 1 · 主面 /mcp 的真 HTTP 线格式（POST tools/call）', () => {
  let context: HostBuildContext;
  let stopRuntime: () => void;
  let httpServer: Server;
  let baseUrl: string;
  let httpSequence = 0;

  beforeAll(async () => {
    context = { store: makeStore([makeTask()]), dataDir: fs.mkdtempSync(path.join('/tmp', 'stratix-s3-t1-g1-http-')) };
    stopRuntime = createCoreRuntime({ store: context.store }).start();
    const app = express();
    // 名册：另一条车道（external:other）是活跃 driver —— 本段 claim 用 DRIVER 接管（changed:true），
    //   reopen 用活跃的 external:other 发起；两条用例互不依赖调用次序。
    const drivers = createTaskDriverService();
    drivers.claim(scopeOf(null), OTHER_DRIVER);
    app.use('/mcp', createMcpHttpRouter(makeMainFaceServer(createCoreMcpHost({
      store: context.store, dispatch: emitCommand, drivers, defaultDriver: OTHER_DRIVER, dataDir: context.dataDir,
    }))));
    httpServer = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    stopRuntime();
    fs.rmSync(context.dataDir, { recursive: true, force: true });
  });

  async function post(method: 'tools/call', name: string, args: Readonly<Record<string, unknown>>): Promise<Structured>;
  async function post(method: 'tools/list'): Promise<Array<{ name: string; description: string; inputSchema: Structured }>>;
  async function post(
    method: 'tools/call' | 'tools/list',
    name?: string,
    args?: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++httpSequence, method, params: method === 'tools/call' ? { name, arguments: args } : {} }),
    });
    const body = (await response.json()) as { result?: Record<string, unknown> };
    if (method === 'tools/list') return body.result?.['tools'];
    return body.result?.['structuredContent'];
  }

  it('域工具 stratix_driver claim：线上 structuredContent 就是 v3 信封（driverName + envelope_at），content 文本块同一份', async () => {
    const v3 = (await post('tools/call', 'stratix_driver', { action: 'claim', instance: scopeOf(null), driver: DRIVER })) as Structured;
    expect(v3).toMatchObject({ ok: true, driverName: DRIVER, driver: DRIVER, changed: true, previous_driver: OTHER_DRIVER });
    expect(v3['envelope_at']).toMatch(/Z$/);
    const raw = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++httpSequence, method: 'tools/call', params: { name: 'stratix_driver', arguments: { action: 'claim', instance: scopeOf(null), driver: DRIVER } } }),
    });
    const frame = (await raw.json()) as { result: { content: Array<{ type: string; text?: string }>; structuredContent: Structured } };
    expect(JSON.parse(frame.result.content[0]?.text ?? '{}')).toEqual(frame.result.structuredContent);
  });

  it('旧 87 件逐动作工具同一条 HTTP 链上字节不包：stratix_driver_claim 回 {ok, data}，无 envelope_at', async () => {
    const legacy = (await post('tools/call', 'stratix_driver_claim', { instance: scopeOf(null), driver: OTHER_DRIVER })) as Structured;
    expect(Object.keys(legacy).sort()).toEqual(['data', 'ok']);
    expect('envelope_at' in legacy).toBe(false);
    // changed 随前一条用例的接管结果而变（同一名册），这里只钉形状：载荷在 data 下、顶层无信封键。
    expect(legacy['data']).toMatchObject({ driver: OTHER_DRIVER, instance_id: scopeOf(null) });
  });

  it('域工具写成功带具名主键 + state：stratix_task reopen 经 HTTP 回 {ok, taskId, state:queued, envelope_at}，且真把任务复活（世界态回 queued）', async () => {
    const v3 = (await post('tools/call', 'stratix_task', { action: 'reopen', taskId: 'task_s3_1', reason: '通道已恢复' })) as Structured;
    expect(v3).toMatchObject({ ok: true, taskId: 'task_s3_1', state: 'queued', previous_status: 'failed' });
    expect(typeof v3['envelope_at']).toBe('string');
    const task = (context.store.getState().tasks ?? []).find((item) => item.id === 'task_s3_1');
    expect(task?.status).toBe('queued');
    expect(task?.reopenHistory?.[0]).toMatchObject({ fromStatus: 'failed', output: '通道 429：额度耗尽', reason: '通道已恢复', by: OTHER_DRIVER });
    // 落盘台账（§9.1：无内存-only 状态）—— 真文件、真一行。
    const ledger = fs.readFileSync(path.join(context.dataDir, TASK_REOPEN_LEDGER_FILE_NAME), 'utf8').trim().split('\n');
    expect(ledger).toHaveLength(1);
    expect(JSON.parse(ledger[0] ?? '{}')).toMatchObject({
      kind: 'task_reopen', task_id: 'task_s3_1', fromStatus: 'failed', reason: '通道已恢复', by: OTHER_DRIVER,
    });
  });
});

/* ══════════════════════════ 组 2：两张状态机表 + 枚举表 + runbook 四条 ══════════════════════════ */

describe('S3 T1 组 2 · 说明面：状态机表 / 枚举表 / runbook 落在 tools/list 的真线格式里', () => {
  let context: HostBuildContext;
  let stopRuntime: () => void;

  beforeEach(() => {
    context = { store: makeStore(), dataDir: fs.mkdtempSync(path.join('/tmp', 'stratix-s3-t1-g2-')) };
    stopRuntime = createCoreRuntime({ store: context.store }).start();
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(context.dataDir, { recursive: true, force: true });
  });

  it('主面 tools/list：stratix_task 描述逐行含任务状态机表 + 枚举表；stratix_mission 描述逐行含编组状态机表 + runbook 四条', async () => {
    const tools = await listTools(makeMainFaceServer(makeHost(context)));
    const registry = buildToolRegistry([...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS]);
    const task = tools.find((tool) => tool.name === 'stratix_task');
    const mission = tools.find((tool) => tool.name === 'stratix_mission');
    if (!task || !mission) throw new Error('tools/list 缺域工具 stratix_task / stratix_mission');
    // 线上描述 = 注册表描述（同一条方言层出口，不是另抄的一份）。
    expect(task.description).toBe(registry.getTool('stratix_task')?.description);
    expect(mission.description).toBe(registry.getTool('stratix_mission')?.description);
    for (const line of [...TASK_STATE_MACHINE_LINES, ...ENUM_TABLE_LINES]) expect(task.description).toContain(line);
    for (const line of [...MISSION_STATE_MACHINE_LINES, ...RUNBOOK_LINES]) expect(mission.description).toContain(line);
  });

  it('副驾面（生产装配函数）tools/list 带同一份说明 —— 单一源，两个面不漂移', async () => {
    const copilotTools = await listTools(createAtlasCopilotMcpServer(makeHost(context)));
    const mainTools = await listTools(makeMainFaceServer(makeHost(context)));
    for (const name of ['stratix_task', 'stratix_mission']) {
      const onCopilot = copilotTools.find((tool) => tool.name === name)?.description;
      const onMain = mainTools.find((tool) => tool.name === name)?.description;
      expect(onCopilot).toBeDefined();
      expect(onCopilot).toBe(onMain);
    }
  });

  it('枚举口径：done≙completed 唯一不可逆终态、failed / cancelled 可 reopen → queued 落在枚举表里，且与 core 状态机的真实行为一致', async () => {
    const { applyTaskAction, isTerminalTaskStatus } = await import('@stratix-rts/task-engine');
    // 词表 = core 实况：任务六态 / 编组八相（S3 T4 起 + halted；顺序 = 联合的书写序）。
    expect(TASK_STATES).toEqual(['queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled']);
    expect(MISSION_PHASES).toEqual(['draft', 'pending', 'confirmed', 'running', 'halted', 'awaiting_review', 'done', 'cancelled']);
    expect(TASK_STATES.filter((status) => isTerminalTaskStatus(status))).toEqual(['completed', 'failed', 'cancelled']);
    const enumLine = ENUM_TABLE_LINES.find((line) => line.startsWith('task.state：'));
    expect(enumLine).toContain('done≙completed 唯一不可逆终态');
    expect(enumLine).toContain('failed / cancelled 可 reopen → queued');
    // 口径 ↔ 行为：completed 上 reopen 被拒；failed / cancelled 上 reopen 真回 queued。
    const reopen = { type: 'reopen' as const, at: T0, reason: '口径核对', by: DRIVER };
    expect(applyTaskAction(makeTask({ status: 'completed' }), reopen).error).toBe('illegal-transition');
    for (const status of ['failed', 'cancelled'] as const) {
      expect(applyTaskAction(makeTask({ status }), reopen).next.status).toBe('queued');
    }
    // 状态机表里那条重开迁移行也在。
    expect(TASK_STATE_MACHINE_LINES.some((line) => line.startsWith('failed / cancelled → queued：重开（reopen'))).toBe(true);
  });

  it('action 枚举：stratix_task 的 inputSchema.action 含 checkpoint / reopen / update / get；四件只经域工具到达，tools/list 不新增独立工具', async () => {
    const tools = await listTools(makeMainFaceServer(makeHost(context)));
    const task = tools.find((tool) => tool.name === 'stratix_task');
    const action = (task?.inputSchema['properties'] as Record<string, unknown> | undefined)?.['action'] as { enum?: readonly string[] } | undefined;
    for (const verb of ['checkpoint', 'reopen', 'update', 'get']) expect(action?.enum).toContain(verb);
    const names = new Set(tools.map((tool) => tool.name));
    for (const target of S3_NEW_CAPABILITY_ROUTE_TARGETS) expect(names.has(target)).toBe(false);
    // 注册表件数随批增长（S3 T3 加 escalate get/wait 两件 ⇒ 103；域工具 18 件照旧）。
    expect(DEFAULT_MCP_TOOLS).toHaveLength(103);
    expect(names.size).toBe(DEFAULT_MCP_TOOLS.length + PIPELINE_MCP_TOOLS.length + EXECUTOR_ONBOARD_MCP_TOOLS.length);
    expect(DOMAIN_MCP_TOOLS).toHaveLength(18);
  });
});

/* ══════════════════════════ 组 3：task.get / checkpoint / update / reopen ══════════════════════════ */

describe('S3 T1 组 3 · 真 SQLite + 真落盘目录（describe 级夹具）', () => {
  let dataDir: string;

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join('/tmp', 'stratix-s3-t1-g3-'));
    // 真库：生产同款适配器（tasks.sqlite），不 mock。
    await createServiceStorage({ dataDir, logger: noopLogger });
    ensureCharacterTasksTable(dbHandle());
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  describe('task.get：任务全文（世界态腿 + 真库往返腿 + 重启后台账腿）', () => {
    let store: CoreStore;
    let stopRuntime: () => void;

    beforeEach(() => {
      store = makeStore();
      stopRuntime = createCoreRuntime({ store }).start();
    });

    afterEach(() => {
      stopRuntime();
    });

    it('世界态腿：经真 server 读回指令全文与契约字段（spec / workspace / labels / 优先级），state 桥接当前相位，reopenable 按相位给决策', async () => {
      store.setState((state) => ({
        ...state,
        tasks: [makeTask({
          status: 'running',
          endedAt: null,
          output: '',
          missionId: 'mission_s3',
          priority: 'P0',
          labels: { kind: 'feature', requires: ['area:gateway'] },
          spec: { text: '合同全文：只动 mcp 目录；验收 typecheck', version: 1 },
          workspace: { branch: 'stratix/task_s3_1' },
        })],
      }));
      const result = await callTask(makeMainFaceServer(makeDbHost({ store, dataDir })), 'get', { taskId: 'task_s3_1' });
      const v3 = structuredOf(result);
      expect(v3).toMatchObject({
        ok: true,
        taskId: 'task_s3_1',
        state: 'running',
        status: 'running',
        character_id: 'ch_kimi',
        prompt: '# 任务全文\n\n把北门的部署摸清，写成一份可核对的清单',
        mission_id: 'mission_s3',
        priority: 'P0',
        labels: { kind: 'feature', requires: ['area:gateway'] },
        spec: { text: '合同全文：只动 mcp 目录；验收 typecheck', version: 1 },
        workspace: { branch: 'stratix/task_s3_1' },
        reopenable: false,
        checkpoints: [],
      });
      // 默认投影（compact）丢 from_store / null 占位；debug:true 取回来源标记。
      expect('from_store' in v3).toBe(false);
      expect('ended_at' in v3).toBe(false);
      const debug = structuredOf(await callTask(makeMainFaceServer(makeDbHost({ store, dataDir })), 'get', { taskId: 'task_s3_1', debug: true }));
      expect(debug['from_store']).toBe(true);
    });

    it('真库往返腿：世界态里没有的终态任务，从 character_tasks 同一行读回全文（prompt / output / 相位），reopenable=true', async () => {
      const LONG_OUTPUT = '失败原因：门禁 typecheck 红\n' + '细节行\n'.repeat(120);
      upsertTask(dbHandle(), taskRow({ id: 'task_s3_db', output: LONG_OUTPUT }));
      const result = await callTask(makeMainFaceServer(makeDbHost({ store, dataDir })), 'get', { taskId: 'task_s3_db', debug: true });
      const v3 = structuredOf(result);
      expect(v3).toMatchObject({
        ok: true,
        taskId: 'task_s3_db',
        state: 'failed',
        status: 'failed',
        // from_store = 「读的是世界态」；库行腿为 false（默认投影丢该键，debug:true 取回）。
        from_store: false,
        prompt: '# 库行任务全文\n\n逐条核对南门的巡检记录',
        output: LONG_OUTPUT,
        output_truncated: false,
        reopenable: true,
        character_id: 'ch_kimi',
      });
      expect('spec' in v3).toBe(false);
    });

    it('库行不存在 + 世界态不存在 → not_found（v3 失败信封），不拿空对象冒充任务', async () => {
      const result = await callTask(makeMainFaceServer(makeDbHost({ store, dataDir })), 'get', { taskId: 'task_s3_ghost' });
      expect(result.isError).toBe(true);
      expect(structuredOf(result)).toEqual({ ok: false, code: 'not_found', message: expect.stringContaining('task_s3_ghost'), envelope_at: expect.any(String) });
    });
  });

  describe('task.reopen：真 core 状态机（failed / cancelled → queued）+ 真台账落盘', () => {
    let store: CoreStore;
    let stopRuntime: () => void;

    beforeEach(() => {
      store = makeStore();
      stopRuntime = createCoreRuntime({ store }).start();
    });

    afterEach(() => {
      stopRuntime();
    });

    function ledgerLines(taskId: string): Array<Record<string, unknown>> {
      const target = path.join(dataDir, TASK_REOPEN_LEDGER_FILE_NAME);
      if (!fs.existsSync(target)) return [];
      return fs.readFileSync(target, 'utf8').split('\n').filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line['task_id'] === taskId);
    }

    it('failed → queued：世界态真的复活（记录链 + 生命周期归零）、发 task.queued 回首次派发路径、台账真落一行', async () => {
      store.setState((state) => ({ ...state, tasks: [makeTask()] }));
      const queued: string[] = [];
      const off = onWorldEvent((event) => { if (event.type === 'task.queued') queued.push(event.task.id); });
      try {
        const result = await callTask(makeMainFaceServer(makeDbHost({ store, dataDir })), 'reopen', { taskId: 'task_s3_1', reason: '通道已恢复' });
        expect(result.isError).toBeFalsy();
        expect(structuredOf(result)).toMatchObject({
          ok: true, taskId: 'task_s3_1', state: 'queued', previous_status: 'failed', reopen_count: 1,
        });
      } finally {
        off();
      }
      expect(queued).toEqual(['task_s3_1']);
      const task = (store.getState().tasks ?? []).find((item) => item.id === 'task_s3_1');
      expect(task).toMatchObject({
        status: 'queued', startedAt: null, endedAt: null, output: '', reopenCount: 1, reopenReason: '通道已恢复',
      });
      expect(task?.reopenHistory).toEqual([
        { fromStatus: 'failed', endedAt: T0 + 900, output: '通道 429：额度耗尽', reopenedAt: expect.any(Number), reason: '通道已恢复', by: DRIVER },
      ]);
      // 同一个任务号 / 同一段指令 / 同一份合同（原位复活，不是另起新单）。
      expect(task?.id).toBe('task_s3_1');
      expect(task?.prompt).toContain('北门的部署');
      // 落盘台账：与记录链同一批事实、同一形状（外加 kind / task_id）。
      const lines = ledgerLines('task_s3_1');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        kind: 'task_reopen', task_id: 'task_s3_1', fromStatus: 'failed', endedAt: T0 + 900,
        output: '通道 429：额度耗尽', reason: '通道已恢复', by: DRIVER,
      });
      expect(lines[0]?.['reopenedAt']).toBe(task?.reopenHistory?.[0]?.reopenedAt);
    });

    it('cancelled 也可 reopen（含在办撤单）：cancelled → queued，取消时刻不随任务跨轮但进链可查', async () => {
      store.setState((state) => ({
        ...state,
        tasks: [makeTask({ id: 'task_s3_cancelled', status: 'cancelled', output: '父会话不要了', cancelledAt: T0 + 800 })],
      }));
      const result = await callTask(makeMainFaceServer(makeDbHost({ store, dataDir })), 'reopen', { taskId: 'task_s3_cancelled', reason: '换个承接人重跑' });
      expect(structuredOf(result)).toMatchObject({ ok: true, taskId: 'task_s3_cancelled', state: 'queued', previous_status: 'cancelled' });
      const task = (store.getState().tasks ?? []).find((item) => item.id === 'task_s3_cancelled');
      expect(task?.status).toBe('queued');
      expect(task).toBeDefined();
      expect(Object.prototype.hasOwnProperty.call(task, 'cancelledAt')).toBe(false);
      expect(task?.reopenHistory?.[0]).toMatchObject({ fromStatus: 'cancelled', output: '父会话不要了' });
      expect(ledgerLines('task_s3_cancelled')).toHaveLength(1);
    });

    it('拉取式任务（source=pull）复活后发 task.enqueued（回待领池等认领），不发 task.queued（不被派发泵当派单任务直接跑掉）', async () => {
      store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_s3_pull', source: 'pull' })] }));
      const seen: string[] = [];
      const off = onWorldEvent((event) => {
        if (event.type === 'task.queued' || event.type === 'task.enqueued') seen.push(event.type);
      });
      try {
        const result = await callTask(makeMainFaceServer(makeDbHost({ store, dataDir })), 'reopen', { taskId: 'task_s3_pull', reason: '认领方已就位' });
        expect(structuredOf(result)).toMatchObject({ ok: true, state: 'queued' });
      } finally {
        off();
      }
      expect(seen).toEqual(['task.enqueued']);
    });

    it('completed 唯一不可逆：v3 invalid_transition + isError，世界态一字不动，台账不落行', async () => {
      store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_s3_completed', status: 'completed', output: '交付完成' })] }));
      const before = JSON.stringify(store.getState().tasks);
      const result = await callTask(makeMainFaceServer(makeDbHost({ store, dataDir })), 'reopen', { taskId: 'task_s3_completed', reason: '想改结果' });
      expect(result.isError).toBe(true);
      expect(structuredOf(result)).toMatchObject({ ok: false, code: 'invalid_transition', envelope_at: expect.any(String) });
      expect((structuredOf(result)['message'] as string)).toContain('completed');
      expect(JSON.stringify(store.getState().tasks)).toBe(before);
      expect(ledgerLines('task_s3_completed')).toEqual([]);
    });

    it('非活跃 driver → precondition（driver_not_active），世界态不动、台账不落行', async () => {
      store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_s3_nodriver' })] }));
      const host = makeDbHost({ store, dataDir }, { defaultDriver: 'external:someone-else' });
      const result = await callTask(makeMainFaceServer(host), 'reopen', { taskId: 'task_s3_nodriver', reason: '冒名重开' });
      expect(result.isError).toBe(true);
      expect(structuredOf(result)).toMatchObject({ ok: false, code: 'precondition', envelope_at: expect.any(String) });
      expect((store.getState().tasks ?? []).find((item) => item.id === 'task_s3_nodriver')?.status).toBe('failed');
      expect(ledgerLines('task_s3_nodriver')).toEqual([]);
    });

    it('没有落盘目录的宿主：在改状态**之前**拒（internal_error），不留「复活了、账没记」的半截状态', async () => {
      store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_s3_reopen_nodir' })] }));
      const host = { ...makeDbHost({ store, dataDir }), dataDir: undefined } as McpHost;
      const result = await callTask(makeMainFaceServer(host), 'reopen', { taskId: 'task_s3_reopen_nodir', reason: '通道已恢复' });
      expect(result.isError).toBe(true);
      const v3 = structuredOf(result);
      // internal_error 不在 v3 五码映射表里 ⇒ 按既有口径原样透传（legacy 失败信封）。
      expect(v3['ok']).toBe(false);
      expect((v3['error'] as { code: string }).code).toBe('internal_error');
      expect((store.getState().tasks ?? []).find((item) => item.id === 'task_s3_reopen_nodir')?.status).toBe('failed');
      expect(ledgerLines('task_s3_reopen_nodir')).toEqual([]);
    });

    /**
     * 重启前的现场：世界态里 failed → reopen 成功（记录链进任务本体、一行进台账）。
     * 返回复活那一刻的任务（记录链里的 reopenedAt 是重启后对账的锚）。
     */
    async function liveReopen(taskId: string, reason: string): Promise<CharacterTask | undefined> {
      const liveStore = makeStore([makeTask({ id: taskId, missionId: 'mission_s3' })]);
      const liveRuntime = createCoreRuntime({ store: liveStore }).start();
      try {
        const reopened = await callTask(makeMainFaceServer(makeDbHost({ store: liveStore, dataDir })), 'reopen', { taskId, reason });
        expect(structuredOf(reopened)).toMatchObject({ ok: true, state: 'queued' });
        return (liveStore.getState().tasks ?? []).find((item) => item.id === taskId);
      } finally {
        liveRuntime();
      }
    }

    /** 重启后的宿主：大厅态（世界态没有任务）+ 生产收编口（boot.ts 同款：只收编在办行）。 */
    function restartedHost(freshStore: CoreStore): McpHost {
      return makeDbHost({ store: freshStore, dataDir }, {
        adoptResidualTask: (taskId) => adoptResidualTaskIntoWorld(freshStore, dbHandle(), { taskId, instanceId: freshStore.getState().activeInstanceId }),
      });
    }

    it('重启后腿 A（复活后的在办行被收编 ⇒ 世界态腿）：任务本体不带记录链，reopen_history 从台账读回同一批事实', async () => {
      const live = await liveReopen('task_s3_restart', '重启前复活');
      // 生产的事件回环会把复活后的快照落库（queued 行）；这里用同一 DAO 写回同一行模拟那一步。
      upsertTask(dbHandle(), taskRow({ id: 'task_s3_restart', status: 'queued', prompt: live?.prompt ?? '', output: '', endedAt: null, missionId: 'mission_s3' }));
      const freshStore = makeStore();
      const freshRuntime = createCoreRuntime({ store: freshStore }).start();
      try {
        const v3 = structuredOf(await callTask(makeMainFaceServer(restartedHost(freshStore)), 'get', { taskId: 'task_s3_restart', debug: true }));
        // 在办行 ⇒ 被收编进世界态 ⇒ 读的是世界态腿；但库行快照没有 reopen 字段 ⇒ 记录链从台账回落。
        expect(v3).toMatchObject({ ok: true, taskId: 'task_s3_restart', state: 'queued', status: 'queued', from_store: true });
        expect(v3['reopen_count']).toBe(1);
        expect(v3['reopen_reason']).toBe('重启前复活');
        expect(v3['reopened_at']).toBe(live?.reopenHistory?.[0]?.reopenedAt);
        expect(v3['reopen_history']).toEqual([
          { fromStatus: 'failed', endedAt: T0 + 900, output: '通道 429：额度耗尽', reopenedAt: live?.reopenHistory?.[0]?.reopenedAt, reason: '重启前复活', by: DRIVER },
        ]);
        expect((freshStore.getState().tasks ?? []).map((item) => item.id)).toEqual(['task_s3_restart']);
      } finally {
        freshRuntime();
      }
    });

    it('重启后腿 B（又死了一轮的终态行不收编 ⇒ 库行腿）：task.get 读回库行 + 台账里的重开记录，reopenable=true', async () => {
      const live = await liveReopen('task_s3_restart_dead', '第二次开跑前复活');
      // 第二轮跑死、服务重启：库里是 failed 行（在办才收编 ⇒ 终态行走库行腿）。
      upsertTask(dbHandle(), taskRow({
        id: 'task_s3_restart_dead', status: 'failed', prompt: live?.prompt ?? '', output: '第二轮：又死了', endedAt: T0 + 5_000, missionId: 'mission_s3',
      }));
      const freshStore = makeStore();
      const freshRuntime = createCoreRuntime({ store: freshStore }).start();
      try {
        const v3 = structuredOf(await callTask(makeMainFaceServer(restartedHost(freshStore)), 'get', { taskId: 'task_s3_restart_dead', debug: true }));
        expect(v3).toMatchObject({
          ok: true, taskId: 'task_s3_restart_dead', state: 'failed', status: 'failed', from_store: false,
          output: '第二轮：又死了', reopenable: true, reopen_count: 1, reopen_reason: '第二次开跑前复活',
        });
        expect(v3['reopened_at']).toBe(live?.reopenHistory?.[0]?.reopenedAt);
        // 形状与记录链同构（去掉台账定位键 kind / task_id）。
        expect(v3['reopen_history']).toEqual([
          { fromStatus: 'failed', endedAt: T0 + 900, output: '通道 429：额度耗尽', reopenedAt: live?.reopenHistory?.[0]?.reopenedAt, reason: '第二次开跑前复活', by: DRIVER },
        ]);
        expect((freshStore.getState().tasks ?? [])).toEqual([]);
      } finally {
        freshRuntime();
      }
    });
  });

  describe('task.checkpoint：真台账文件往返', () => {
    let store: CoreStore;
    let stopRuntime: () => void;

    beforeEach(() => {
      store = makeStore();
      stopRuntime = createCoreRuntime({ store }).start();
    });

    afterEach(() => {
      stopRuntime();
    });

    function ledgerFile(): string {
      return path.join(dataDir, TASK_CHECKPOINT_LEDGER_FILE_NAME);
    }

    it('在办任务上记检查点：回执带 checkpoint_id，台账文件真落行，task.get 读回同一条；再记一条按时刻升序', async () => {
      store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_s3_cp', status: 'running', endedAt: null })] }));
      const server = makeMainFaceServer(makeDbHost({ store, dataDir }));
      const first = structuredOf(await callTask(server, 'checkpoint', { taskId: 'task_s3_cp', note: '已过门禁 A' }));
      expect(first).toMatchObject({ ok: true, taskId: 'task_s3_cp', state: 'running', checkpoints_total: 1, by: DRIVER, note: '已过门禁 A' });
      expect(typeof first['checkpoint_id']).toBe('string');
      expect(typeof first['at']).toBe('number');
      const onDisk = fs.readFileSync(ledgerFile(), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(onDisk).toHaveLength(1);
      expect(onDisk[0]).toMatchObject({ kind: 'task_checkpoint', task_id: 'task_s3_cp', note: '已过门禁 A', by: DRIVER, task_status: 'running' });

      const second = structuredOf(await callTask(server, 'checkpoint', { taskId: 'task_s3_cp', note: '返修第二轮' }));
      expect(second['checkpoints_total']).toBe(2);

      const readBack = structuredOf(await callTask(server, 'get', { taskId: 'task_s3_cp' }));
      const checkpoints = readBack['checkpoints'] as Array<Record<string, unknown>>;
      expect(checkpoints.map((item) => item['note'])).toEqual(['已过门禁 A', '返修第二轮']);
      expect(checkpoints[0]?.['checkpoint_id']).toBe(first['checkpoint_id']);
      expect(checkpoints[1]?.['checkpoint_id']).toBe(second['checkpoint_id']);
      // 别的任务读不到这条（台账按任务号过滤）。
      store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), makeTask({ id: 'task_s3_other', status: 'running', endedAt: null })] }));
      expect(structuredOf(await callTask(server, 'get', { taskId: 'task_s3_other' }))['checkpoints']).toEqual([]);
    });

    function checkpointLines(taskId: string): Array<Record<string, unknown>> {
      if (!fs.existsSync(ledgerFile())) return [];
      return fs.readFileSync(ledgerFile(), 'utf8').split('\n').filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line['task_id'] === taskId);
    }

    it('终态任务不记检查点：invalid_transition（要续做先 reopen），台账不给它落行', async () => {
      store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_s3_dead' })] }));
      const result = await callTask(makeMainFaceServer(makeDbHost({ store, dataDir })), 'checkpoint', { taskId: 'task_s3_dead', note: '想记' });
      expect(result.isError).toBe(true);
      expect(structuredOf(result)).toMatchObject({ ok: false, code: 'invalid_transition' });
      expect(checkpointLines('task_s3_dead')).toEqual([]);
    });

    it('没有落盘目录：internal_error（不假装记上了），世界态不动、台账无从落', async () => {
      store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_s3_cp_nodir', status: 'running', endedAt: null })] }));
      const host = { ...makeDbHost({ store, dataDir }), dataDir: undefined } as McpHost;
      const result = await callTask(makeMainFaceServer(host), 'checkpoint', { taskId: 'task_s3_cp_nodir', note: '记不上' });
      expect(result.isError).toBe(true);
      expect((structuredOf(result)['error'] as { code: string }).code).toBe('internal_error');
    });
  });

  describe('task.update：真执行环（app 层 TaskService.extendTaskTimeout，生产同款端口）', () => {
    interface Harness {
      readonly fake: ReturnType<typeof createFakeProcessFactory>;
      readonly store: CoreStore;
      readonly manager: ReturnType<typeof createTaskManager>;
      readonly service: ReturnType<typeof createTaskService>;
      readonly audits: TaskTimeoutExtendAuditEntry[];
      readonly taskById: (taskId: string) => CharacterTask | undefined;
      readonly stop: () => void;
    }

    function delay(ms: number): Promise<void> {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }

    async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('waitFor 超时');
        await delay(10);
      }
    }

    /** 服务级夹具：假进程工厂 + 真 manager + 真 TaskService（与 app/__tests__/task-timeout-extension 同源）。 */
    function buildHarness(): Harness {
      resetBus();
      const fake = createFakeProcessFactory({ autoClose: false, pid: 424271 });
      const transport = createCliTransport(createClaudeAdapter(), { factory: fake.factory });
      const hStore = createStore();
      hStore.setState((state) => ({
        ...state,
        characters: [{
          id: 'ch_update', name: '受控改单核算员', persona: '验证 task.update 的墙钟延长。', level: 1, experience: 0,
          agentKind: 'claude-code', skinId: null, externalSessionId: null,
        }],
        detectedAgents: [
          { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
        ],
        units: [],
      }));
      const manager = createTaskManager({ store: hStore });
      const audits: TaskTimeoutExtendAuditEntry[] = [];
      const service = createTaskService({
        getState: () => hStore.getState(),
        taskManager: manager,
        createTransport: () => transport,
        logger: noopLogger,
        onTaskTimeoutExtend: (entry) => { audits.push(entry); },
      });
      const stopService = service.start();
      return {
        fake, store: hStore, manager, service, audits,
        taskById: (taskId) => hStore.getState().tasks?.find((item) => item.id === taskId),
        stop: () => { stopService(); resetBus(); },
      };
    }

    /** 派一条带墙钟的任务并等它真跑起来（在飞轮次登记完续期句柄）。 */
    async function runningTask(h: Harness, timeoutMs: number): Promise<CharacterTask> {
      const task = h.manager.assignTask({ characterId: 'ch_update', prompt: '跑着，等编排者延长墙钟', timeoutMs });
      if (!task) throw new Error('派发失败');
      await waitFor(() => h.taskById(task.id)?.status === 'running');
      await waitFor(() => h.fake.calls.length >= 1);
      await delay(200);
      return h.taskById(task.id) ?? task;
    }

    async function finishRun(h: Harness, taskId: string): Promise<void> {
      h.fake.pushStdout(JSON.stringify({ type: 'result', is_error: false }));
      h.fake.close(0);
      await waitFor(() => h.taskById(taskId)?.status === 'completed');
    }

    /** 生产端口原文（index.ts：service.taskService.extendTaskTimeout(taskId, timeoutMs, reason, by)）。 */
    function hostOf(h: Harness): McpHost {
      return makeDbHost({ store: h.store, dataDir }, {
        extendTaskTimeout: (taskId, timeoutMs, reason, by) => h.service.extendTaskTimeout(taskId, timeoutMs, reason, by),
      });
    }

    it('running 任务延长墙钟：v3 {ok, taskId, state:running, applied:[timeout_ms], old/new deadline}，合同真的只延不缩，审计行真落一条', async () => {
      const h = buildHarness();
      try {
        const task = await runningTask(h, 600);
        const server = makeMainFaceServer(hostOf(h));
        const v3 = structuredOf(await callTask(server, 'update', { taskId: task.id, patch: { timeoutMs: 5000 }, reason: 'worker 还在干活，墙钟不够' }));
        expect(v3).toMatchObject({
          ok: true, taskId: task.id, state: 'running', status: 'running', applied: ['timeout_ms'], unsupported: [],
          reason: 'worker 还在干活，墙钟不够', by: DRIVER, added_ms: 5000,
        });
        expect((v3['new_deadline_at'] as number) - (v3['old_deadline_at'] as number)).toBe(5000);
        expect(typeof v3['envelope_at']).toBe('string');
        // 合同写在世界态（真 store）：600 → 5600。
        expect(h.taskById(task.id)?.timeoutMs).toBe(5600);
        // 审计口（生产的落盘审计在组合根接，这里收集同源形状）：一条、字段齐。
        expect(h.audits).toHaveLength(1);
        expect(h.audits[0]).toMatchObject({ taskId: task.id, characterId: 'ch_update', reason: 'worker 还在干活，墙钟不够', who: DRIVER });
        // task.get 读回延长后的合同墙钟。
        expect(structuredOf(await callTask(server, 'get', { taskId: task.id }))['timeout_ms']).toBe(5600);
        await finishRun(h, task.id);
      } finally {
        h.stop();
      }
    });

    it('patch 里是 core 没有写面的键：invalid_arguments（schema 门先拒，文案点键名并列支持清单），合同一字不动、审计零条', async () => {
      const h = buildHarness();
      try {
        const task = await runningTask(h, 800);
        const result = await callTask(makeMainFaceServer(hostOf(h)), 'update', { taskId: task.id, patch: { prompt: '改指令' }, reason: '想改指令' });
        expect(result.isError).toBe(true);
        const failure = structuredOf(result);
        // invalid_arguments 不在 v3 五码映射表 ⇒ legacy 失败信封原样透传（码与文案都在）。
        expect(failure['ok']).toBe(false);
        expect((failure['error'] as { code: string; message: string })).toMatchObject({ code: 'invalid_arguments' });
        expect(JSON.stringify(failure)).toContain('patch.prompt');
        expect(JSON.stringify(failure)).toContain('timeoutMs');
        expect(h.taskById(task.id)?.timeoutMs).toBe(800);
        expect(h.taskById(task.id)?.prompt).toBe('跑着，等编排者延长墙钟');
        expect(h.audits).toHaveLength(0);
        await finishRun(h, task.id);
      } finally {
        h.stop();
      }
    });

    it('非 running（终态 completed）任务延长墙钟：执行环拒 not-running → v3 invalid_transition，合同不动、审计零条', async () => {
      const h = buildHarness();
      try {
        // 终态任务不会被泵碰：直接放进世界态（同角色），执行环的 activeRuns 里没有它的在飞轮次 ⇒ not-running。
        h.store.setState((state) => ({
          ...state,
          tasks: [makeTask({ id: 'task_s3_done', characterId: 'ch_update', status: 'completed', timeoutMs: 700 })],
        }));
        const result = await callTask(makeMainFaceServer(hostOf(h)), 'update', { taskId: 'task_s3_done', patch: { timeoutMs: 1000 }, reason: '终态想续命' });
        expect(result.isError).toBe(true);
        expect(structuredOf(result)).toMatchObject({ ok: false, code: 'invalid_transition', envelope_at: expect.any(String) });
        expect(h.taskById('task_s3_done')?.timeoutMs).toBe(700);
        expect(h.audits).toHaveLength(0);
      } finally {
        h.stop();
      }
    });

    it('没有执行环的宿主：internal_error（不假装延长），合同不动', async () => {
      const hStore = makeStore([makeTask({ status: 'running', endedAt: null })]);
      const runtime = createCoreRuntime({ store: hStore }).start();
      try {
        const host = makeDbHost({ store: hStore, dataDir });
        expect(host.extendTaskTimeout).toBeUndefined();
        const result = await callTask(makeMainFaceServer(host), 'update', { taskId: 'task_s3_1', patch: { timeoutMs: 1000 }, reason: '无执行环' });
        expect(result.isError).toBe(true);
        expect((structuredOf(result)['error'] as { code: string }).code).toBe('internal_error');
        expect((hStore.getState().tasks ?? [])[0]?.timeoutMs).toBeUndefined();
      } finally {
        runtime();
      }
    });
  });
});
