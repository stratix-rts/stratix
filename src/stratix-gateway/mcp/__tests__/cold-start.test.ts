/**
 * 文件职责：**冷启动验收**（mcp-interface-layering-r1 的验收金标准）——
 *   一个零上下文的新 agent，只凭 `tools/list` 给出的 schema，就能在 worker 视图（stdio）上
 *   把一条样例任务从头走到尾，**每一步都是第一次调用就成功**（不重试、不试错、不查文档）。
 *
 * 输入：真 core 运行时（createCoreRuntime + createStore + emitCommand）+ 真 task-service
 *   （认领 / 续租 / 结局的权威语义在那儿）+ 真凭据服务（作用域令牌）+ 假 worktree 托管器；
 *   协议面走**真 stdio 传输**（startStdioMcpServer + 行帧 JSON-RPC）—— 与线上 worker 走的同一条路。
 * 输出：jest 断言（流程证据 + schema 纪律证据 + 双视图证据）。
 * 禁止事项：
 *   1. 不打桩工具 —— 冷启动的意义就是「真契约下零上下文可走通」；
 *   2. 不用「先试一次下划线拼写、再改驼峰」这种试错式流程 —— 试错就破了「一次调用成功」的判据；
 *   3. 不在测试里给冷 agent 塞 schema 之外的私有知识 —— 它只能看见 tools/list 与自己的上一步回执。
 */

import { PassThrough } from 'stream';
import readline from 'readline';

import {
  createMemoryTaskClaimCredentialStore,
  createTaskClaimCredentialService,
} from '../../../app/services/task-claim-credential';
import { createTaskDriverService } from '../../../app/services/task-driver';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskTransportFactory,
} from '../../../app/services/task-service';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../../../app/services/task-workspace-lifecycle';
import { emitCommand, resetBus } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager, DEFAULT_EXTERNAL_TASK_DRIVER } from '../../../core/task';
import {
  DEFAULT_INSTANCE_ID,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterView,
} from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { startStdioMcpServer } from '../transport/stdio';
import type { McpServer } from '../server';
import type { JsonRpcResponse, JsonRpcSuccessResponse, ToolCallResult } from '../types';
import { createWorkerMcpServer, WORKER_MCP_TOOL_NAMES } from '../worker';

// ============================================================================
// 夹具：真 core + 真 service + 真 stdio 传输
// ============================================================================

const DRIVER = DEFAULT_EXTERNAL_TASK_DRIVER;

/** 待领池占位角色：放在名册里、agent 已检出 —— 泵想跑 pull 任务时不会因「角色不存在」侥幸失败。 */
const POOL_CHARACTER: CharacterView = {
  id: PULL_TASK_UNASSIGNED_CHARACTER_ID,
  name: '待领池',
  persona: '',
  level: 1,
  experience: 0,
  agentKind: 'kimi',
};

function makeStore(): CoreStore {
  return createStore({
    characters: [
      POOL_CHARACTER,
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/local/bin/kimi' },
    ],
    units: [],
    tasks: [],
    missions: [],
  });
}

/** 假 worktree 托管器：只回形状（真 worktree 的 git 动作不在本用例的判据里）。 */
function makeFakeWorkspace(): TaskWorkspaceLifecycle & { readonly prepared: TaskWorkspacePrepareInput[] } {
  const prepared: TaskWorkspacePrepareInput[] = [];
  const lease: TaskWorkspaceLease = {
    cwd: '/tmp/fake-worktree',
    branch: 'stratix/fake-task',
    baseCommit: 'base-commit-1',
    executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
    reviewDelivery: async () => null,
    settle: async () => ({
      directory: '/tmp/fake-worktree',
      branch: 'stratix/fake-task',
      headCommit: 'head-commit-1',
      retained: true,
      artifactDirectory: '/tmp/fake-artifacts',
    }),
  };
  return {
    prepared,
    prepare: async (input) => {
      prepared.push(input);
      return lease;
    },
  };
}

interface ColdHarness {
  readonly client: StdioMcpClient;
  readonly store: CoreStore;
  stop(): void;
}

const stops: Array<() => void> = [];

/** 起一套真夹具：真 core 运行时 + 真 task-service + 真凭据口 + worker 视图的 stdio 端点。 */
function makeColdHarness(): ColdHarness {
  resetBus();
  const store = makeStore();
  const drivers = createTaskDriverService();
  drivers.claim(DEFAULT_INSTANCE_ID, DRIVER);

  const manager = createTaskManager({ store });
  stops.push(createCoreRuntime({ store, task: manager }).start());

  const credentialClock = { now: Date.now() };
  const credentials = createTaskClaimCredentialService({
    store: createMemoryTaskClaimCredentialStore(),
    now: () => credentialClock.now,
  });

  const createTransport: TaskTransportFactory = () => ({
    spawn: () => ({
      [Symbol.asyncIterator]: async function* (): AsyncIterableIterator<never> {
        /* pull 任务不归泵：走到这里就是夹具被破坏了。 */
      },
    }),
  });
  const workspace = makeFakeWorkspace();
  const persisted: TaskPersistRecord[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport,
    persistTask: (record) => { persisted.push(record); },
    pushNotice: (notice) => { store.pushNotice(notice); },
    now: () => credentialClock.now,
    wakeTicketSecret: () => 'secret-cold-start',
    workspaceLifecycle: workspace,
    cwdProvider: () => '/repo',
    taskClaimCredentials: credentials,
  });
  stops.push(service.start());

  const host = createCoreMcpHost({
    store,
    dispatch: emitCommand,
    drivers,
    defaultDriver: DRIVER,
    claimPullTask: (request) => service.claimPullTask(request),
    heartbeatPullTask: (taskId) => service.heartbeatPullTask(taskId),
    completePullTask: (request) => service.completePullTask(request),
    failPullTask: (request) => service.failPullTask(request),
    askPullTaskQuestion: (request) => service.askPullTaskQuestion(request),
    taskClaimCredentials: credentials,
  });

  // worker 视图（stdio）：白名单十件，面在**服务端**裁。
  const server: McpServer = createWorkerMcpServer(host);
  const client = new StdioMcpClient(server);
  return {
    client,
    store,
    stop: () => { stops.splice(0).forEach((stop) => stop()); },
  };
}

// ============================================================================
// stdio 客户端（行帧 JSON-RPC —— 与线上 worker 拿到的协议面同款）
// ============================================================================

class StdioMcpClient {
  private readonly input = new PassThrough();
  private readonly output = new PassThrough();
  private readonly pending = new Map<number, (message: JsonRpcResponse) => void>();
  private nextId = 1;
  /** 每次 tools/call 的工具名（按发生顺序）—— 「没有重试」的证据。 */
  readonly calls: string[] = [];

  constructor(server: McpServer) {
    const rl = readline.createInterface({ input: this.output, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const message = JSON.parse(line) as JsonRpcResponse;
      const id = 'id' in message ? Number(message.id) : Number.NaN;
      const settle = this.pending.get(id);
      if (!settle) return;
      this.pending.delete(id);
      settle(message);
    });
    startStdioMcpServer(server, {
      input: this.input,
      output: this.output,
      error: new PassThrough(),
    });
  }

  async request(method: string, params?: unknown): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    const settled = new Promise<JsonRpcResponse>((resolve) => {
      this.pending.set(id, resolve);
    });
    this.input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return settled;
  }

  /** 调一次工具（记调用留痕）；协议级失败直接抛（业务失败进信封，由调用方判）。 */
  async callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    this.calls.push(name);
    const response = await this.request('tools/call', { name, arguments: args });
    if ('error' in response) {
      throw new Error(`工具 ${name} 撞协议级失败：${JSON.stringify(response.error)}`);
    }
    return (response as JsonRpcSuccessResponse).result as ToolCallResult;
  }

  async listTools(): Promise<Array<{ name: string; inputSchema: unknown }>> {
    const response = await this.request('tools/list');
    if ('error' in response) throw new Error(`tools/list 失败：${JSON.stringify(response.error)}`);
    const result = (response as JsonRpcSuccessResponse).result as { tools: Array<{ name: string; inputSchema: unknown }> };
    return result.tools;
  }

  close(): void {
    this.input.end();
  }
}

// ============================================================================
// 冷 agent：只凭 schema 调一次
// ============================================================================

interface SchemaShape {
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly required?: readonly string[];
}

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message: string };
}

/**
 * 零上下文 agent：**它知道的只有 tools/list 给的 schema**。
 *
 * 纪律（两条，都由断言兜住）：
 *   ① 传的每个键都必须是该工具 schema 里声明过的属性（不许发明键名）；
 *   ② schema 标了必填的键必须都给了。
 * 违反任一条 = 冷启动判据失败（它意味着「光看 schema 不足以正确调用」）。
 */
class ColdAgent {
  private readonly schemas = new Map<string, SchemaShape>();

  constructor(
    private readonly client: StdioMcpClient,
    tools: readonly { name: string; inputSchema: unknown }[],
  ) {
    for (const tool of tools) this.schemas.set(tool.name, tool.inputSchema as SchemaShape);
  }

  schemaOf(name: string): SchemaShape {
    const schema = this.schemas.get(name);
    if (!schema) throw new Error(`冷 agent：tools/list 里没有 ${name}`);
    return schema;
  }

  /** 调一次（不重试）。回执数据以 Record 形态返回，供下一步取值。 */
  async call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const schema = this.schemaOf(name);
    const properties = schema.properties ?? {};
    // 纪律①：传的每个键都必须是 schema 声明过的属性（不许发明键名）。
    expect(Object.keys(args).filter((key) => !Object.prototype.hasOwnProperty.call(properties, key))).toEqual([]);
    // 纪律②：schema 标了必填的键必须都给了。
    expect((schema.required ?? []).filter((key) => !Object.prototype.hasOwnProperty.call(args, key))).toEqual([]);
    const result = await this.client.callTool(name, args);
    const envelope = result.structuredContent as Envelope;
    if (!envelope.ok) {
      throw new Error(
        `冷 agent 第一次调用 ${name} 就失败了：${envelope.error?.code} / ${envelope.error?.message}`,
      );
    }
    return envelope.data ?? {};
  }
}

// ============================================================================
// 用例
// ============================================================================

describe('冷启动：零上下文 agent 只凭 tools/list 的 schema 就能一次调用成功（worker 视图 · stdio）', () => {
  let harness: ColdHarness;

  beforeEach(() => {
    harness = makeColdHarness();
  });

  afterEach(() => {
    harness.stop();
    harness.client.close();
  });

  it('worker 视图的 tools/list 只有十件：看不见编组任务 / 用量 / 驱动者 / 策略 / 编排写面', async () => {
    const tools = await harness.client.listTools();
    const names = tools.map((tool) => tool.name);
    // 集合相等（广播顺序按注册表位次，不在本用例的判据里）。
    expect([...names].sort()).toEqual([...WORKER_MCP_TOOL_NAMES].sort());
    // 逐类点名：worker 视图里不该出现的面。
    for (const name of names) {
      expect(name.startsWith('stratix_mission_')).toBe(false);
      expect(name).not.toBe('stratix_world_snapshot');
      expect(name).not.toBe('stratix_usage_list');
      expect(name.startsWith('stratix_driver_')).toBe(false);
      expect(name.startsWith('stratix_dispatch_policy_')).toBe(false);
      expect(name).not.toBe('stratix_delivery_merge');
      expect(name).not.toBe('stratix_release_deploy');
      expect(name).not.toBe('stratix_escalate_report');
      expect(name.startsWith('stratix_session_')).toBe(false);
      expect(name.startsWith('stratix_character_')).toBe(false);
      expect(name.startsWith('stratix_project_')).toBe(false);
    }
  });

  it('样例任务集①：enqueue → claim → heartbeat → question → complete，每步第一次调用就成功（零重试）', async () => {
    const tools = await harness.client.listTools();
    const agent = new ColdAgent(harness.client, tools);

    // ① 入队：值是 agent 自己写的（标题 / SPEC / 类型 / 交付合同）。
    const enqueued = await agent.call('stratix_task_enqueue', {
      title: '冷启动样例：给网关补一条端到端用例',
      prompt: '在 src/stratix-gateway/mcp/__tests__/ 下补一条端到端用例并跑绿。',
      kind: 'tests',
      delivery: {
        allowedPaths: ['src/stratix-gateway/mcp/__tests__'],
        verificationCommands: ['npx jest src/stratix-gateway --runInBand'],
      },
    });
    expect(enqueued.task_id).toBeTruthy();

    // ② 认领：schema 说「没有票时自报 worker_id」—— agent 自报一个身份。
    const claimed = await agent.call('stratix_task_claim', { workerId: 'cold-agent' });
    // 认领回执里的作用域令牌**逐字**就是下一次调用的入参名（回喂字段与入参同拼写）。
    const scopeToken = claimed.scopeToken;
    expect(typeof scopeToken).toBe('string');

    // ③ 续租：只带令牌 —— 任务键由作用域推导，不必自己填（必填最小化）。
    const beat = await agent.call('stratix_task_heartbeat', { scopeToken });
    expect(beat.status).toBe('running');

    // ④ 提问（非阻塞）：同样只带令牌 + 内容。
    const asked = await agent.call('stratix_task_question', {
      scopeToken,
      question: '交付合同的 allowedPaths 想再放宽一条，先按现状继续可以吗？',
      blocking: false,
    });
    expect(asked.task_id).toBe(enqueued.task_id);

    // ⑤ 交付：只带令牌 + 摘要。
    const done = await agent.call('stratix_task_complete', {
      scopeToken,
      summary: '补了一条端到端用例并跑绿。',
    });
    expect(done.status).toBe('completed');

    // 没有重试：整条链每件工具恰好被调一次（重试 = 冷启动判据失败）。
    expect(harness.client.calls).toEqual([
      'stratix_task_enqueue',
      'stratix_task_claim',
      'stratix_task_heartbeat',
      'stratix_task_question',
      'stratix_task_complete',
    ]);
  });

  it('样例任务集②：enqueue → claim → fail（另一条 worker 的收尾路），同样每步第一次就成功', async () => {
    const tools = await harness.client.listTools();
    const agent = new ColdAgent(harness.client, tools);

    await agent.call('stratix_task_enqueue', {
      title: '冷启动样例②：一条注定干不成的活',
      prompt: '做一件这台机器上做不成的事。',
      kind: 'tests',
      delivery: {
        allowedPaths: ['src/stratix-gateway/mcp/__tests__'],
        verificationCommands: ['npx jest src/stratix-gateway --runInBand'],
      },
    });
    const claimed = await agent.call('stratix_task_claim', { workerId: 'cold-agent-2' });
    const scopeToken = claimed.scopeToken;
    expect(typeof scopeToken).toBe('string');

    const failed = await agent.call('stratix_task_fail', {
      scopeToken,
      reasonCode: 'environment',
      detail: '依赖的上游服务在这台机器上没有，连不上。',
    });
    expect(failed.status).toBe('failed');

    expect(harness.client.calls).toEqual([
      'stratix_task_enqueue',
      'stratix_task_claim',
      'stratix_task_fail',
    ]);
  });

  it('必填最小化：worker 协议四件的 taskId 不再是必填（作用域令牌能推导出是哪一条）', async () => {
    const tools = await harness.client.listTools();
    const agent = new ColdAgent(harness.client, tools);
    for (const name of [
      'stratix_task_heartbeat',
      'stratix_task_complete',
      'stratix_task_fail',
      'stratix_task_question',
    ]) {
      const schema = agent.schemaOf(name);
      expect(schema.required ?? []).not.toContain('taskId');
      // 任务键仍然**可选地**可传（不给就由上下文推导）—— 两种拼写里只有驼峰这一种被收。
      expect(Object.keys(schema.properties ?? {})).toContain('taskId');
    }
    // 必填最小化没有把「内容类」字段也放过：摘要 / 原因码 / 问题文本仍是必填。
    expect(agent.schemaOf('stratix_task_complete').required).toEqual(['summary']);
    expect([...(agent.schemaOf('stratix_task_fail').required ?? [])].sort()).toEqual(['detail', 'reasonCode']);
    expect([...(agent.schemaOf('stratix_task_question').required ?? [])].sort()).toEqual(['blocking', 'question']);
  });

  it('投影：缺省 compact（无 poll 回显 / 无 null 字段），debug: true 取全量', async () => {
    const tools = await harness.client.listTools();
    const agent = new ColdAgent(harness.client, tools);

    await agent.call('stratix_task_enqueue', {
      title: '冷启动样例③：看投影开关',
      prompt: '同一条任务认领两次，一次缺省投影、一次全量投影。',
      kind: 'tests',
      delivery: {
        allowedPaths: ['src/stratix-gateway/mcp/__tests__'],
        verificationCommands: ['npx jest src/stratix-gateway --runInBand'],
      },
    });
    const compact = await agent.call('stratix_task_claim', { workerId: 'cold-agent-3' });
    // compact：poll 回显与 null 字段整键丢掉。
    expect(compact).not.toHaveProperty('poll');
    expect(compact).not.toHaveProperty('from_store');

    // debug：同一个工具加 debug 开关 ⇒ 全量投影（poll 回显与 null 字段都在）。
    const full = await agent.call('stratix_task_claim', { workerId: 'cold-agent-3', debug: true });
    expect(full).toHaveProperty('poll');
  });
});
