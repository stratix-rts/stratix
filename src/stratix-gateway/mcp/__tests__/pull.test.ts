/**
 * 文件职责：拉取式任务三件工具的单测（SAC A1）—— `stratix_task_enqueue` / `stratix_task_claim` /
 *   `stratix_task_heartbeat`：受理回执、入参校验、鉴权、每个声明过的错误码、副驾白名单。
 * 输入：真实 core 运行时（createCoreRuntime + createStore + emitCommand）+ **真 task-service**
 *   （认领 / 续租 / 唤醒票的权威语义在那儿）；落盘往返那条用真实 sql.js 库。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 入队必须真的过一遍 core 状态机（否则测的是「回执长得对」，不是「入队真的发生了」）；
 *   2. 认领 / 续租不打桩 task-service —— 原子认领的全部价值在「读-判-写一个同步段 + 同步落库」，
 *      打桩端口只能证明「工具调了端口」。只有「服务失败码 → MCP 错误码」的**映射**用替身端口；
 *   3. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃（总线靠 resetBus 隔离）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { GOAL_TITLE_MAX } from '@stratix-rts/task-engine';

import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import { toCharacterTask } from '../../../app/services/persistence/instance-loader-node';
import { createNodeLabelStore } from '../../../app/services/persistence/label-store';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import {
  createMemoryTaskClaimCredentialStore,
  createTaskClaimCredentialService,
  type TaskClaimCredentialService,
} from '../../../app/services/task-claim-credential';
import { createTaskDriverService, type TaskDriverService } from '../../../app/services/task-driver';
import {
  PULL_SCOPE_TOKEN_LEASE_GRACE_MS,
  createTaskService,
  type PullClaimOutcome,
  type TaskPersistRecord,
  type TaskService,
  type TaskTransportFactory,
} from '../../../app/services/task-service';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../../../app/services/task-workspace-lifecycle';
import { Database } from '../../../stratix-database/sqlite-adapter';
import { emitCommand, resetBus } from '../../../core/bus';
import { DEFAULT_WIRING_SCOPE_PATHS } from '../../../core/dispatch';
import type { CopilotEventPacket } from '../../../core/needs-you/event-packet';
import { createLabelValidator } from '../../service/label-ports';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { DispatchPolicyService } from '../../../app/services/dispatch-policy-service';
import {
  createQueuedTask,
  createTaskManager,
  DEFAULT_EXTERNAL_TASK_DRIVER,
  DEFAULT_WAKE_TICKET_TTL_MS,
  WAKE_TICKET_HOLD_MS,
  type TaskFanoutLimitsProvider,
} from '../../../core/task';
import {
  DEFAULT_CLAIM_LEASE_MS,
  DEFAULT_INSTANCE_ID,
  MAX_TASK_PROMPT_LEN,
  MAX_TASKS,
  MISSION_PRIORITIES,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  TASK_DIFFICULTIES,
  TASK_FAMILIES,
  TASK_RISKS,
  type AgentKind,
  type CharacterTask,
  type CharacterView,
  type MissionView,
  type TaskDeliveryContract,
} from '../../../core/types';
import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../copilot';
import { createCoreMcpHost } from '../context';
import { MCP_ERROR_CATALOG, type McpErrorPayload } from '../envelope';
import {
  JSON_RPC_ERRORS,
  createDefaultMcpServer,
  type McpServer,
} from '../server';
import { taskClaimTool, taskEnqueueTool, taskHeartbeatTool } from '../tools/pull';
import type {
  JsonRpcResponse,
  JsonRpcSuccessResponse,
  McpHost,
  ToolCallResult,
} from '../types';

// ============================================================================
// 夹具
// ============================================================================

const DRIVER = DEFAULT_EXTERNAL_TASK_DRIVER;
/**
 * 夹具时间基准（真实量级的时间戳）：**每个用例开工时取真实当前时间**（beforeEach 刷新）。
 * why 不用固定的假时间：core 的 Notice 落库时由 store 按**真实** `Date.now()` 修剪过期项
 *   （core/store.ts 的 pushNotice，TTL 6 秒）；夹具时钟若停在某个假时间，core 刚发的
 *   Notice 立刻被判过期删掉 —— 入队回执与「core 拒收的原因」都读 Notice，会全部失真。
 */
let BASE = 0;
/** 失败信封不带 details 时的键（没有 details 这个键；信封的键序不是契约，按字典序比）。 */
const FOUR_KEYS = ['code', 'hint', 'message', 'retryable'];

/**
 * 生效写范围 = 显式条目 + **未被显式盖住**的组合根接线缺省条目（@since task_1797513034002_65）。
 *
 * why 要按「未被显式盖住」筛：显式清单里已有条目盖住某条缺省条目时不再重复追加
 *   （幂等；显式清单保序在先，缺的补在后面）—— 例如显式写了 `src/app`，
 *   `src/app/main/main-entry.ts` 已被盖住，就不必再补一遍。
 */
function effectiveAllowedPaths(explicit: readonly string[]): string[] {
  const covers = (prefix: string, target: string): boolean =>
    prefix === target || target.startsWith(`${prefix}/`);
  return [
    ...explicit,
    ...DEFAULT_WIRING_SCOPE_PATHS.filter(
      (entry) => !explicit.some((prefix) => covers(prefix, entry)),
    ),
  ];
}

/**
 * 方言层把**错误文案里的内部键名**改写成驼峰（对外只认驼峰）—— 期望值按同一口径改写。
 *
 * why 需要这一层：目录项（MCP_ERROR_CATALOG）是**内部口径**的原文（写的是 worker_id），
 *   而线上回执里的键名是驼峰（workerId）—— 调用方听到的必须是它拼得出的那个名字。
 */
const DIALECT_HINT_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['wake_ticket', 'wakeTicket'],
  ['worker_id', 'workerId'],
  ['task_id', 'taskId'],
  ['scope_token', 'scopeToken'],
];

/** 目录项的 hint 按对外方言（驼峰）改写后的样子 —— 工具回执里的 hint 就是它。 */
function dialectHint(code: keyof typeof MCP_ERROR_CATALOG): string {
  let hint = MCP_ERROR_CATALOG[code].hint;
  for (const [internal, camel] of DIALECT_HINT_KEYS) hint = hint.split(internal).join(camel);
  return hint;
}

interface Clock {
  now(): number;
  at(): number;
  tick(ms: number): void;
}

function makeClock(start = BASE): Clock {
  let at = start;
  return { now: () => at, at: () => at, tick: (ms) => { at += ms; } };
}

/** 待领池占位角色：故意放在名册里、agent 已检出 —— 泵要是想跑 pull 任务，这里不会因「角色不存在」侥幸失败。 */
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

interface FakeWorkspace extends TaskWorkspaceLifecycle {
  /** prepare 收到的入参（认领回执里的工作区信息从这儿来）。 */
  readonly prepared: TaskWorkspacePrepareInput[];
  /** 'throw' = worktree 备不出来（prepare 抛错）。 */
  prepareMode: 'ok' | 'throw';
}

function makeFakeWorkspace(): FakeWorkspace {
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
  const fake: FakeWorkspace = {
    prepared,
    prepareMode: 'ok',
    prepare: async (input) => {
      prepared.push(input);
      if (fake.prepareMode === 'throw') throw new Error('git worktree add 失败');
      return lease;
    },
  };
  return fake;
}

interface PullHarness {
  readonly server: McpServer;
  readonly host: McpHost;
  readonly store: CoreStore;
  readonly service: TaskService;
  readonly manager: ReturnType<typeof createTaskManager>;
  /** 任务快照落库口收到的记录（缺省夹具：内存数组）。 */
  readonly persisted: TaskPersistRecord[];
  /** transport 工厂被调用的次数记录（pull 任务不归泵 —— 这里必须恒空）。 */
  readonly spawns: string[];
  readonly time: Clock;
  readonly workspace: FakeWorkspace | null;
  readonly credentials: TaskClaimCredentialService | null;
}

interface HarnessOptions {
  /** 该副本的活跃 driver；null = 不接管（活跃 driver 仍是内置副驾 ui-copilot）。缺省 = external:mcp。 */
  readonly activeDriver?: string | null;
  /** MCP 端点的缺省身份（公共端点 external:mcp；副驾端点 ui-copilot）。 */
  readonly defaultDriver?: string;
  readonly labelValidator?: (label: string) => boolean;
  /** 挂 worktree 托管器 + 项目根（声明了交付合同的任务要认领就必须有）。 */
  readonly workspace?: boolean;
  readonly persistTask?: (record: TaskPersistRecord) => void;
  readonly persistTaskStrict?: (record: TaskPersistRecord) => void;
  /** 覆盖 core 任务域的驱动者守门（缺省与 MCP 层共用同一个 drivers 服务，同生产）。 */
  readonly coreAuthorize?: TaskDriverService['authorize'];
  /**
   * 作用域凭据口（SAC A3 × A1 接线）：给出即交给执行环（认领成功处签发）与 MCP host（中央 scope guard 校验）——
   * 生产组合根给的是同一个实例。缺省 = 不接 ⇒ 回执的 scope_token 为 null（既有行为）。
   */
  readonly taskClaimCredentials?: TaskClaimCredentialService;
  /**
   * 调度策略服务（SAC W1）：挂在 MCP host 上 —— 入队口的扇出闸按它给的上限先拒。
   * 缺省 = 不挂 ⇒ 用缺省上限（深度 3 / 每层 8）判（与生产「策略文件没写 fanout 段」同口径）。
   */
  readonly dispatchPolicy?: DispatchPolicyService;
  /**
   * core 任务域的扇出闸上限读口（SAC W1）：生产经 bootStratixService 注进任务管理器。
   * 缺省 = 不注 ⇒ core 侧不设闸（MCP 先拒仍然生效）。
   */
  readonly coreFanoutLimitsFor?: TaskFanoutLimitsProvider;
  /** 副驾事件档案的收集器（SAC W1）：扇出闸拦截发的事件包落这里（断言用）。 */
  readonly copilotEvents?: { readonly append: (packet: CopilotEventPacket) => Promise<void> };
}

const stops: Array<() => void> = [];
let secretSeq = 0;

function makeHarness(options: HarnessOptions = {}): PullHarness {
  resetBus();
  const time = makeClock();
  const store = makeStore();
  const drivers = createTaskDriverService();
  const activeDriver = options.activeDriver === undefined ? DRIVER : options.activeDriver;
  if (activeDriver) drivers.claim(DEFAULT_INSTANCE_ID, activeDriver);

  // core 运行时与 task-service 共用同一个任务域实例（生产同款：命令与相位回报写的是同一份状态）。
  const manager = createTaskManager({
    store,
    now: time.now,
    authorizeDriver: options.coreAuthorize ?? ((instanceId, driver) => drivers.authorize(instanceId, driver)),
    // 扇出闸（SAC W1）：给了才注 —— 缺省不注 = core 侧不设闸（与生产「没接策略面」的降级口径一致）。
    ...(options.coreFanoutLimitsFor ? { fanoutLimitsFor: options.coreFanoutLimitsFor } : {}),
  });
  stops.push(createCoreRuntime({ store, task: manager }).start());

  const persisted: TaskPersistRecord[] = [];
  const spawns: string[] = [];
  const createTransport: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      spawns.push(`${kind}:${prompt}`);
      return {
        [Symbol.asyncIterator]: async function* (): AsyncIterableIterator<TransportEvent> {
          /* pull 任务不归泵：走到这里就是夹具被破坏了（断言看 spawns）。 */
        },
      };
    },
  });
  const workspace = options.workspace ? makeFakeWorkspace() : null;
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport,
    persistTask: options.persistTask ?? ((record) => { persisted.push(record); }),
    pushNotice: (notice) => { store.pushNotice(notice); },
    now: time.now,
    wakeTicketSecret: () => `secret-${++secretSeq}`,
    ...(options.persistTaskStrict ? { persistTaskStrict: options.persistTaskStrict } : {}),
    ...(workspace ? { workspaceLifecycle: workspace, cwdProvider: () => '/repo' } : {}),
    ...(options.taskClaimCredentials ? { taskClaimCredentials: options.taskClaimCredentials } : {}),
  });
  stops.push(service.start());

  const host = createCoreMcpHost({
    store,
    dispatch: emitCommand,
    drivers,
    defaultDriver: options.defaultDriver ?? DRIVER,
    claimPullTask: (request) => service.claimPullTask(request),
    heartbeatPullTask: (taskId) => service.heartbeatPullTask(taskId),
    // 扇出闸（SAC W1）：策略面与事件档案口给镜就挂（生产组合根同款 —— 两端点同一份实例）。
    ...(options.dispatchPolicy ? { dispatchPolicy: options.dispatchPolicy } : {}),
    ...(options.copilotEvents ? { copilotEvents: options.copilotEvents } : {}),
    ...(options.labelValidator ? { labelValidator: options.labelValidator } : {}),
    ...(options.taskClaimCredentials ? { taskClaimCredentials: options.taskClaimCredentials } : {}),
  });
  return {
    server: createDefaultMcpServer(host),
    host,
    store,
    service,
    manager,
    persisted,
    spawns,
    time,
    workspace,
    credentials: options.taskClaimCredentials ?? null,
  };
}

/**
 * 接了作用域凭据口的夹具（SAC A3 × A1 接线）：真凭据服务 + 内存登记表；生产组合根把**同一个实例**
 * 同时交给执行环（认领成功处签发）与 MCP host（中央 scope guard 校验），这里同款。
 * 凭据服务的时钟与任务域是同一个（夹具建好后由 h.time 拨）。
 */
async function makeScopedHarness(
  options: HarnessOptions = {},
): Promise<PullHarness & {
  /** 凭据服务的时钟（与 h.time 同步；拨了 h.time 之后记得同步它）。 */
  readonly credentialClock: { now: number };
  /** 凭据登记表（内存）：断言「签了几条」直接数它。 */
  readonly registry: ReturnType<typeof createMemoryTaskClaimCredentialStore>;
}> {
  const credentialClock = { now: 0 };
  const registry = createMemoryTaskClaimCredentialStore();
  const credentials = createTaskClaimCredentialService({
    store: registry,
    now: () => credentialClock.now,
  });
  const h = makeHarness({ ...options, taskClaimCredentials: credentials });
  credentialClock.now = h.time.at();
  return { ...h, credentialClock, registry };
}

beforeEach(() => {
  BASE = Date.now();
  secretSeq = 0;
  seedSeq = 0;
});

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
});

type Data = Record<string, unknown>;
type Failure = McpErrorPayload;

/** 走完整分发路径（协议层 → 注册表（注册时包装的 schema 门）→ 业务 handler），与 HTTP / stdio 同一条路。 */
async function call(
  server: McpServer,
  name: string,
  args: unknown,
  authorization?: string,
): Promise<JsonRpcResponse | null> {
  // authorization 传了 ⇒ 经 McpCallContext 交给协议层（HTTP 路由同款；中央 scope guard 据此解析 principal）。
  return server.handlePayload(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    authorization === undefined ? undefined : { authorization },
  );
}

function envelopeOf(server: McpServer, name: string, response: JsonRpcResponse | null): McpEnvelope<Data> {
  if (response === null || 'error' in response) {
    throw new Error(`工具 ${name} 应回业务信封，却回了协议级失败：${JSON.stringify(response)}`);
  }
  const result = response.result as ToolCallResult;
  // content 文本块与 structuredContent 是同一份信封（两种读法的 client 拿到一致的事实）。
  expect(JSON.parse(result.content[0]?.text ?? '{}')).toEqual(result.structuredContent);
  return result.structuredContent as McpEnvelope<Data>;
}

async function successData(server: McpServer, name: string, args: unknown): Promise<Data> {
  const envelope = envelopeOf(server, name, await call(server, name, args));
  if (!envelope.ok) throw new Error(`工具 ${name} 应当成功，却回了失败信封：${JSON.stringify(envelope.error)}`);
  return envelope.data;
}

/** 调用工具并断言它**失败**（拿失败信封的 error）。 */
async function failureOf(server: McpServer, name: string, args: unknown): Promise<Failure> {
  const response = await call(server, name, args);
  const envelope = envelopeOf(server, name, response);
  if (envelope.ok) throw new Error(`工具 ${name} 应当失败，却回了成功信封：${JSON.stringify(envelope.data)}`);
  // 业务失败 = isError 信封（不进 JSON-RPC error 层）。
  expect((response as JsonRpcSuccessResponse).result).toMatchObject({ isError: true });
  return envelope.error;
}

function coreTask(h: PullHarness, taskId: string): CharacterTask {
  const task = h.store.getState().tasks?.find((item) => item.id === taskId);
  if (!task) throw new Error(`夹具前置不成立：任务 ${taskId} 不在世界态里`);
  return task;
}

type PullAssignInput = Parameters<PullHarness['manager']['assignTask']>[0];
let seedSeq = 0;

/** 直接经 core 任务域入队一条待领任务（夹具前置）。标题 = 「待领任务 N」。 */
function seedQueued(h: PullHarness, patch: Partial<PullAssignInput> = {}): CharacterTask {
  const task = h.manager.assignTask({
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 待领任务 ${++seedSeq}\n\n正文`,
    source: 'pull',
    labels: { kind: 'code' },
    // core 入队分支过驱动者守门（与 MCP 工具同一道门）：夹具里活跃的 driver 是 DRIVER。
    driver: DRIVER,
    ...patch,
  });
  if (!task) throw new Error('夹具前置不成立：入队被拒');
  return task;
}

// ---- 入队入参 ----

const DELIVERY = {
  allowedPaths: ['src/app/services/persistence'],
  verificationCommands: ['npx jest src/app/__tests__/persistence --runInBand'],
};

const VALID_ENQUEUE = {
  title: '给任务行加 source 列',
  prompt: '给 character_tasks 加 source / priority / task_meta 三列，并补一条迁移测试。',
  kind: 'feature',
  delivery: DELIVERY,
};

/** 合法入参 + 覆盖；`drop` 里的键删掉（模拟「没传」）。 */
function enqueueArgs(
  patch: Record<string, unknown> = {},
  drop: readonly string[] = [],
): Record<string, unknown> {
  const args: Record<string, unknown> = { ...VALID_ENQUEUE, ...patch };
  for (const key of drop) delete args[key];
  return args;
}

/**
 * 钉死池夹具（m127 契约测试共用）：编组挂单位名单（unitId → ch_kimi）+ 池里一条挂编组的
 * queued pull 任务 + 名册补一个名单外角色（ch_rogue）。回传任务的真实 id（core 分配，不假设）。
 * `patch.unitIds` 摘掉名单 = 两态对照的「没钉死」态（判据里唯一差别）；
 * `patch.parentPhase` 给编组挂一个停在该相位的父编组（造依赖未满足的失败面用，与钉死闸无关）。
 */
async function seedPinnedPool(
  h: PullHarness,
  patch: { unitIds?: readonly string[]; parentPhase?: MissionView['phase'] } = {},
): Promise<string> {
  const parent = patch.parentPhase
    ? { id: 'mission-parent', title: '编组 父', phase: patch.parentPhase, unitIds: [] as string[], createdAt: BASE, parentId: null }
    : null;
  const mission: MissionView = {
    id: 'mission-pinned',
    title: '编组 钉死池',
    phase: 'running',
    unitIds: [...(patch.unitIds ?? ['u-dsh-1'])],
    createdAt: BASE,
    parentId: parent ? parent.id : null,
    // 依赖闸认的是**显式** dependsOn 列表（不是 parent 链）：挂上未就绪的父 ⇒ dependency_unmet。
    ...(parent ? { dependsOn: [parent.id] } : {}),
  };
  h.store.setState((state) => ({
    ...state,
    missions: [...(state.missions ?? []), ...(parent ? [parent] : []), mission],
    units: [
      ...(state.units ?? []),
      // UnitView 最小形（只带钉死闸要读的字段）：单位绑 ch_kimi ⇒ 名单投影出「Kimi」。
      { id: 'u-dsh-1', name: 'DSH', status: 'idle' as const, missionId: null, power: 0, characterId: 'ch_kimi' },
    ],
    characters: [
      ...(state.characters ?? []),
      // 名单外的认领者角色：workerId 用 ch_rogue（三认法按 id 对上）。
      { id: 'ch_rogue', name: 'Rogue', persona: '', level: 1, experience: 0, agentKind: 'kimi' },
    ],
  }));
  const task = seedQueued(h, { missionId: mission.id });
  return task.id;
}

type McpEnvelope<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: McpErrorPayload };

// ============================================================================
// 登记与 schema（契约面）
// ============================================================================

describe('拉取式工具：登记与 inputSchema（契约面）', () => {
  it('三件工具都是写工具；声明的错误码都在附录 A 的代码侧目录里', () => {
    const tools = [taskEnqueueTool, taskClaimTool, taskHeartbeatTool];
    for (const tool of tools) {
      expect(tool.domain).toBe('task');
      expect(tool.readOnly).toBe(false);
      expect(tool.errors.length).toBeGreaterThan(0);
      for (const code of tool.errors) expect(MCP_ERROR_CATALOG[code]).toBeDefined();
    }
    expect(taskEnqueueTool.verb).toBe('enqueue');
    expect(taskClaimTool.verb).toBe('claim');
    expect(taskHeartbeatTool.verb).toBe('heartbeat');
    // 认领专用码如实声明（模型据码分流：重试 / 换候选 / 换票 / 放弃）。
    // 词表外标签是 unknown_label（wave-a 评审收修 A0-1）：声明的错误码里必须有它。
    expect(taskEnqueueTool.errors).toEqual(
      expect.arrayContaining(['invalid_arguments', 'unknown_label', 'task_capacity_exceeded', 'driver_not_active', 'mission_not_found', 'internal_error'])
    );
    expect(taskClaimTool.errors).toEqual(
      expect.arrayContaining(['wake_ticket_invalid', 'claim_conflict', 'task_not_claimable', 'no_claimable_task', 'wake_receipt_mismatch'])
    );
    expect(taskHeartbeatTool.errors).toEqual(expect.arrayContaining(['task_not_found', 'task_not_claimable']));
  });

  it('目录项：retryable 与规范附录 A 一致（可重试 = 池的状态会变；不可重试 = 同样的输入再来还是失败）', () => {
    expect(MCP_ERROR_CATALOG.no_claimable_task).toMatchObject({ retryable: true });
    expect(MCP_ERROR_CATALOG.claim_conflict).toMatchObject({ retryable: true });
    expect(MCP_ERROR_CATALOG.wake_ticket_invalid).toMatchObject({ retryable: false });
    expect(MCP_ERROR_CATALOG.task_not_claimable).toMatchObject({ retryable: false });
    // hint 说的是下一步，且点名了 details 里机器要读的键。
    expect(MCP_ERROR_CATALOG.no_claimable_task.hint).toContain('details.reason');
    expect(MCP_ERROR_CATALOG.claim_conflict.hint).toContain('details.next_candidate');
    expect(MCP_ERROR_CATALOG.task_not_claimable.hint).toContain('details.tasks');
  });

  it('enqueue：必填 = title / prompt / kind / delivery；顶层与 delivery 内都不收未知字段；枚举与界同契约常量', () => {
    const schema = taskEnqueueTool.inputSchema;
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    expect([...(schema.required ?? [])].sort()).toEqual(['delivery', 'kind', 'prompt', 'title']);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
      'base_ref', 'delivery', 'difficulty', 'driver', 'excludes', 'family', 'idle_timeout_ms', 'kind',
      'mission_id', 'needs', 'pool_hint', 'priority', 'prompt', 'requires', 'risk', 'timeout_ms', 'title',
    ]);

    const properties = schema.properties ?? {};
    const delivery = properties.delivery ?? {};
    expect(delivery.type).toBe('object');
    expect(delivery.additionalProperties).toBe(false);
    expect([...(delivery.required ?? [])].sort()).toEqual(['allowedPaths', 'verificationCommands']);
    expect(Object.keys(delivery.properties ?? {}).sort()).toEqual(
      ['allowedPaths', 'forbiddenPaths', 'verificationCommands']
    );

    expect(properties.family?.enum).toEqual([...TASK_FAMILIES]);
    expect(properties.difficulty?.enum).toEqual([...TASK_DIFFICULTIES]);
    expect(properties.risk?.enum).toEqual([...TASK_RISKS]);
    expect(properties.priority?.enum).toEqual([...MISSION_PRIORITIES]);
    // 枚举没有缺省值：没给 = 不标（缺省档在回执里如实回生效值）。
    for (const key of ['family', 'difficulty', 'risk', 'priority']) {
      expect(properties[key]).not.toHaveProperty('default');
    }

    expect(properties.prompt).toMatchObject({ type: 'string', minLength: 1, maxLength: MAX_TASK_PROMPT_LEN });
    expect(properties.timeout_ms).toMatchObject({
      type: 'integer', minimum: 1000, maximum: 3_600_000, default: 600_000,
    });
    expect(properties.idle_timeout_ms).toMatchObject({ type: 'integer', minimum: 0, maximum: 3_600_000 });
    expect(properties.mission_id?.type).toEqual(['string', 'null']);
    // 每个入参都有 description（且带边界）—— 模型只看得到这段文字。
    // 断言差异里直接出现缺 description 的键名。
    expect(Object.entries(properties).filter(([, property]) => !property.description).map(([key]) => key)).toEqual([]);
    expect(
      Object.entries(delivery.properties ?? {}).filter(([, property]) => !property.description).map(([key]) => `delivery.${key}`)
    ).toEqual([]);
  });

  it('claim：没有必填项（票与 worker_id 二选一由 handler 裁）；limit 1–3、claim 缺省 true', () => {
    const schema = taskClaimTool.inputSchema;
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required ?? []).toEqual([]);
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      ['claim', 'driver', 'limit', 'scope_token', 'wake_ticket', 'worker_id']
    );
    const properties = schema.properties ?? {};
    expect(properties.claim).toMatchObject({ type: 'boolean', default: true });
    expect(properties.limit).toMatchObject({ type: 'integer', minimum: 1, maximum: 3, default: 1 });
    for (const [key, property] of Object.entries(properties)) {
      expect(property.description).toBeTruthy();
    }
  });

  it('heartbeat：收 task_id（带作用域令牌时可省）+ scope_token（可选的令牌载体，SAC B05b），不收未知字段（没有 worker_id / epoch 入参 —— 持有校验由后续能力接）', () => {
    const schema = taskHeartbeatTool.inputSchema;
    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    // task_id 不再必填：带作用域令牌时由协议层补上令牌绑定的那一条（能从上下文推导 ⇒ 不再必填）。
    expect(schema.required).toEqual([]);
    expect(Object.keys(schema.properties ?? {})).toEqual(['task_id', 'scope_token']);
    expect(taskHeartbeatTool.inputSchema.properties?.task_id?.description).toBeTruthy();
  });
});

// ============================================================================
// stratix_task_enqueue
// ============================================================================

describe('stratix_task_enqueue：入队（只放进待领池，不派给任何角色）', () => {
  it('全量入参：受理回执 + core 快照 + 落库快照逐项对上；泵不碰它', async () => {
    const h = makeHarness();
    const delivery = {
      allowedPaths: ['src/app', 'scripts/tool.py'],
      forbiddenPaths: ['src/app/secret.ts'],
      verificationCommands: ['npm test', 'npm run typecheck'],
    };

    // debug: true = 取**全量**投影（含 null 字段与 poll 回显）：这条用例要把受理回执逐项对上，
    //   缺省投影（compact）会把 null 字段与 poll 整键丢掉 —— 那是另一种形态，另有用例钉。
    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({
      requires: ['lang:ts', 'domain:engine'],
      excludes: ['skill:review'],
      needs: ['vision'],
      poolHint: ['plan-b'],
      family: 'code',
      difficulty: 'medium',
      risk: 'high',
      priority: 'P1',
      baseRef: 'origin/dev',
      timeoutMs: 1_800_000,
      idleTimeoutMs: 0,
      missionId: null,
      delivery,
      debug: true,
    }));

    expect(data.task_id).toMatch(/^task_/);
    // 受理回执 = 标识 + 状态 + 查法（poll）+ 认领入口；标签 / 档位 / 交付合同原样回显。
    expect(data).toEqual({
      task_id: data.task_id,
      title: '给任务行加 source 列',
      status: 'queued',
      source: 'pull',
      instance_id: DEFAULT_INSTANCE_ID,
      kind: 'feature',
      requires: ['lang:ts', 'domain:engine'],
      excludes: ['skill:review'],
      needs: ['vision'],
      pool_hint: ['plan-b'],
      family: 'code',
      difficulty: 'medium',
      risk: 'high',
      priority: 'P1',
      mission_id: null,
      driver: DRIVER,
      pipeline: { stage: 'queued', attempts: 0 },
      workspace: {
        base_ref: 'origin/dev',
        // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
        allowed_paths: effectiveAllowedPaths(['src/app', 'scripts/tool.py']),
        forbidden_paths: ['src/app/secret.ts'],
        verification_commands: ['npm test', 'npm run typecheck'],
      },
      timeout_ms: 1_800_000,
      idle_timeout_ms: 900_000,
      queued_at: h.time.at(),
      poll: { tool: 'stratix_task_status', args: { taskId: data.task_id } },
      claim: { tool: 'stratix_task_claim' },
    });

    // core 的世界态里真的有这条任务（状态机裁决的结果，不是回执自说自话）。
    const specText = '# 给任务行加 source 列\n\n给 character_tasks 加 source / priority / task_meta 三列，并补一条迁移测试。';
    const task = coreTask(h, String(data.task_id));
    expect(task).toMatchObject({
      id: data.task_id,
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      status: 'queued',
      source: 'pull',
      instanceId: DEFAULT_INSTANCE_ID,
      prompt: specText,
      spec: { text: specText, version: 1 },
      labels: { kind: 'feature', requires: ['lang:ts', 'domain:engine'], excludes: ['skill:review'] },
      family: 'code',
      difficulty: 'medium',
      needs: ['vision'],
      risk: 'high',
      priority: 'P1',
      poolHint: ['plan-b'],
      driver: DRIVER,
      pipeline: { stage: 'queued', attempts: 0 },
      // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
      workspace: {
        baseRef: 'origin/dev',
        delivery: { ...delivery, allowedPaths: effectiveAllowedPaths(delivery.allowedPaths) },
      },
      timeoutMs: 1_800_000,
      idleTimeoutMs: 900_000,
    });
    // mission_id: null（与没给同一个意思）⇒ 不落键：与派单式同一口径（runtime 的 launchMissionId
    // 把 null 归一成 undefined，建单时不写 missionId）；回执的线上形态才是 null。
    expect(task).not.toHaveProperty('missionId');
    expect(task).not.toHaveProperty('claim');
    // 入队快照照常落库（审计可见）；入队即返回，泵不出队。
    expect(h.persisted.map((record) => [record.id, record.status, record.source])).toEqual([
      [data.task_id, 'queued', 'pull'],
    ]);
    expect(h.spawns).toEqual([]);
    expect(h.service.queueLength(PULL_TASK_UNASSIGNED_CHARACTER_ID)).toBe(0);
    expect(h.service.isBusy(PULL_TASK_UNASSIGNED_CHARACTER_ID)).toBe(false);
    expect(h.store.getState().notices?.map((notice) => notice.text)).toContain('任务已入队，等待认领：给任务行加 source 列');
  });

  it('只给必填项：缺省逐项落定（priority 生效 P2、base_ref origin/master、可选标签按没给、不落空壳）', async () => {
    const h = makeHarness();

    // debug: true = 取全量投影（null 字段与 poll 回显都在）；缺省投影会把它们整键丢掉。
    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ debug: true }));

    expect(data).toEqual({
      task_id: data.task_id,
      title: '给任务行加 source 列',
      status: 'queued',
      source: 'pull',
      instance_id: DEFAULT_INSTANCE_ID,
      kind: 'feature',
      requires: [],
      excludes: [],
      needs: [],
      pool_hint: [],
      family: null,
      difficulty: null,
      risk: null,
      priority: 'P2',
      mission_id: null,
      driver: DRIVER,
      pipeline: { stage: 'queued', attempts: 0 },
      workspace: {
        base_ref: 'origin/master',
        // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
        allowed_paths: effectiveAllowedPaths(['src/app/services/persistence']),
        forbidden_paths: [],
        verification_commands: ['npx jest src/app/__tests__/persistence --runInBand'],
      },
      timeout_ms: 600_000,
      idle_timeout_ms: null,
      queued_at: h.time.at(),
      poll: { tool: 'stratix_task_status', args: { taskId: data.task_id } },
      claim: { tool: 'stratix_task_claim' },
    });
    const task = coreTask(h, String(data.task_id));
    // 可选字段没给就不落键（不落 undefined / 空壳）；priority 不落键 = 参与排序时按缺省档。
    expect(task.labels).toEqual({ kind: 'feature' });
    // 可选字段没给就不落键（不落 undefined 占位）；差异里直接出现多出来的键名。
    expect(
      ['family', 'difficulty', 'risk', 'priority', 'needs', 'poolHint', 'idleTimeoutMs'].filter((key) => key in task)
    ).toEqual([]);
    expect(task.workspace).toEqual({
      baseRef: 'origin/master',
      // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
      delivery: {
        allowedPaths: effectiveAllowedPaths(['src/app/services/persistence']),
        forbiddenPaths: [],
        verificationCommands: ['npx jest src/app/__tests__/persistence --runInBand'],
      },
    });
  });

  it('空数组按没给处理（不落空壳）；自定义 idle / 超时原样落地', async () => {
    const h = makeHarness();

    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({
      requires: [],
      excludes: [],
      needs: [],
      poolHint: [],
      timeoutMs: 1_200_000,
      idleTimeoutMs: 240_000,
    }));

    expect(data).toMatchObject({ requires: [], excludes: [], needs: [], pool_hint: [], timeout_ms: 1_200_000, idle_timeout_ms: 240_000 });
    expect(coreTask(h, String(data.task_id)).labels).toEqual({ kind: 'feature' });
    expect(coreTask(h, String(data.task_id))).toMatchObject({ timeoutMs: 1_200_000, idleTimeoutMs: 240_000 });
  });

  it('入参不合规一律 invalid_arguments（不可重试），且零副作用：不建单、不投命令', async () => {
    const h = makeHarness();
    const cases: Array<{ readonly name: string; readonly args: Record<string, unknown> }> = [
      { name: '缺 title', args: enqueueArgs({}, ['title']) },
      { name: 'title 全空白', args: enqueueArgs({ title: '   ' }) },
      { name: 'title 含换行', args: enqueueArgs({ title: '两行\n标题' }) },
      { name: 'title 超长', args: enqueueArgs({ title: '题'.repeat(GOAL_TITLE_MAX + 1) }) },
      { name: '缺 prompt', args: enqueueArgs({}, ['prompt']) },
      { name: 'prompt 全空白', args: enqueueArgs({ prompt: '  \n ' }) },
      { name: '缺 kind', args: enqueueArgs({}, ['kind']) },
      { name: 'kind 带 kind: 前缀', args: enqueueArgs({ kind: 'kind:tests' }) },
      { name: 'kind 含空白', args: enqueueArgs({ kind: 'code review' }) },
      { name: 'requires 不是 <命名空间>:<名字>', args: enqueueArgs({ requires: ['ts'] }) },
      { name: 'requires 冒号后为空', args: enqueueArgs({ requires: ['lang:'] }) },
      { name: 'requires 冒号前为空', args: enqueueArgs({ requires: [':ts'] }) },
      { name: 'requires 两个冒号', args: enqueueArgs({ requires: ['a:b:c'] }) },
      { name: 'excludes 标签含空白', args: enqueueArgs({ excludes: ['x y:z'] }) },
      { name: 'requires 项不是字符串', args: enqueueArgs({ requires: [123] }) },
      { name: 'requires 不是数组', args: enqueueArgs({ requires: 'lang:ts' }) },
      { name: 'needs 不是单个名字', args: enqueueArgs({ needs: ['vision:pro'] }) },
      { name: 'pool_hint 含空白', args: enqueueArgs({ pool_hint: ['a b'] }) },
      { name: '缺 delivery', args: enqueueArgs({}, ['delivery']) },
      { name: 'delivery 不是对象', args: enqueueArgs({ delivery: ['src'] }) },
      { name: 'delivery 缺 allowedPaths', args: enqueueArgs({ delivery: { verificationCommands: ['npm test'] } }) },
      { name: 'delivery 缺 verificationCommands', args: enqueueArgs({ delivery: { allowedPaths: ['src'] } }) },
      { name: 'delivery 内未知字段', args: enqueueArgs({ delivery: { ...DELIVERY, extra: 1 } }) },
      { name: 'delivery.allowedPaths 为空数组', args: enqueueArgs({ delivery: { allowedPaths: [], verificationCommands: ['npm test'] } }) },
      { name: 'delivery.verificationCommands 为空数组', args: enqueueArgs({ delivery: { allowedPaths: ['src'], verificationCommands: [] } }) },
      { name: 'delivery.allowedPaths 含 ..', args: enqueueArgs({ delivery: { allowedPaths: ['../outside'], verificationCommands: ['npm test'] } }) },
      { name: 'delivery.allowedPaths 是绝对路径', args: enqueueArgs({ delivery: { allowedPaths: ['/absolute/path'], verificationCommands: ['npm test'] } }) },
      { name: 'delivery.forbiddenPaths 含 .git', args: enqueueArgs({ delivery: { allowedPaths: ['src'], forbiddenPaths: ['.git'], verificationCommands: ['npm test'] } }) },
      { name: 'delivery.allowedPaths 不是数组', args: enqueueArgs({ delivery: { allowedPaths: 'src', verificationCommands: ['npm test'] } }) },
      { name: 'base_ref 是选项形态', args: enqueueArgs({ base_ref: '--force' }) },
      { name: 'base_ref 含空白', args: enqueueArgs({ baseRef: 'origin master' }) },
      { name: 'base_ref 为空串', args: enqueueArgs({ baseRef: '' }) },
      { name: 'timeout_ms 低于下限', args: enqueueArgs({ timeoutMs: 999 }) },
      { name: 'timeout_ms 超上限', args: enqueueArgs({ timeoutMs: 3_600_001 }) },
      { name: 'timeout_ms 不是整数', args: enqueueArgs({ timeoutMs: '1000' }) },
      { name: 'idle_timeout_ms 为负', args: enqueueArgs({ idleTimeoutMs: -1 }) },
      { name: 'idle_timeout_ms 超上限', args: enqueueArgs({ idleTimeoutMs: 3_600_001 }) },
      { name: 'family 词表外', args: enqueueArgs({ family: 'testing' }) },
      { name: 'difficulty 词表外', args: enqueueArgs({ difficulty: 'expert' }) },
      { name: 'risk 词表外', args: enqueueArgs({ risk: 'severe' }) },
      { name: 'priority 词表外', args: enqueueArgs({ priority: 'P9' }) },
      { name: 'mission_id 类型错', args: enqueueArgs({ missionId: 7 }) },
      { name: '顶层未知字段', args: enqueueArgs({ unexpected: true }) },
    ];

    for (const { name, args } of cases) {
      const error = await failureOf(h.server, 'stratix_task_enqueue', args);
      expect(error.code).toBe('invalid_arguments');
      expect(error.retryable).toBe(false);
      expect(error.hint).toBeTruthy();
      expect(Object.keys(error).sort()).toEqual(FOUR_KEYS);
    }
    expect(h.store.getState().tasks ?? []).toEqual([]);
  });

  it('写范围条目含空白 ⇒ invalid_arguments 点名字段、下标与原条目，零副作用且不拆分；正确数组照常入队', async () => {
    const h = makeHarness();
    const corrupt = 'src/hud src/app tests';

    for (const field of ['allowedPaths', 'forbiddenPaths'] as const) {
      const delivery = {
        allowedPaths: ['src/hud'],
        forbiddenPaths: [] as string[],
        verificationCommands: ['npm test'],
        [field]: [corrupt],
      };
      const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs({ delivery }));
      expect(error).toMatchObject({ code: 'invalid_arguments', retryable: false });
      expect(error.message).toContain(`delivery.${field}[0]`);
      expect(error.message).toContain(corrupt);
      expect(error.message).toContain('不按空白拆分');
      expect(Object.keys(error).sort()).toEqual(FOUR_KEYS);
    }
    expect(h.store.getState().tasks ?? []).toEqual([]);
    expect(h.persisted).toEqual([]);

    const delivery = {
      allowedPaths: ['src/hud', 'src/app', 'tests'],
      forbiddenPaths: ['src/app/private'],
      verificationCommands: ['npm test'],
    };
    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ delivery }));
    expect(data.workspace).toMatchObject({
      // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
      allowed_paths: effectiveAllowedPaths(delivery.allowedPaths),
      forbidden_paths: delivery.forbiddenPaths,
      verification_commands: delivery.verificationCommands,
    });
    expect(coreTask(h, String(data.task_id)).workspace?.delivery).toEqual({
      ...delivery,
      allowedPaths: effectiveAllowedPaths(delivery.allowedPaths),
    });
  });

  it('边界：title 恰好 80 码点放行；需求全文（标题行 + prompt）恰好 20000 码点放行、多 1 拒', async () => {
    const h = makeHarness();
    // 星平面字符占 2 个 UTF-16 单元、1 个码点 —— 上限按码点算，不能按 .length 误拒。
    const exactTitle = '😀'.repeat(GOAL_TITLE_MAX);
    const atLimit = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: exactTitle }));
    expect(atLimit.title).toBe(exactTitle);

    // 全文 = "# " + title + "\n\n" + prompt ⇒ 单字符标题时固定开销 5 个码点。
    const fits = MAX_TASK_PROMPT_LEN - 5;
    const atLimitPrompt = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({
      title: 'T',
      prompt: '字'.repeat(fits),
    }));
    expect(coreTask(h, String(atLimitPrompt.task_id)).prompt).toHaveLength(MAX_TASK_PROMPT_LEN);

    const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs({
      title: 'T',
      prompt: '字'.repeat(fits + 1),
    }));
    expect(error).toMatchObject({ code: 'invalid_arguments', message: `prompt 拼接标题后超过 ${MAX_TASK_PROMPT_LEN} 码点上限` });
    expect(h.store.getState().tasks ?? []).toHaveLength(2);
  });

  it('标签只查形状：没挂词表校验口时，形状对的标签都能入队（词表由另一切片提供）', async () => {
    const h = makeHarness();

    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({
      kind: 'review',
      requires: ['lang:cobol', 'domain:legacy'],
    }));

    expect(data).toMatchObject({ kind: 'review', requires: ['lang:cobol', 'domain:legacy'] });
  });

  it('挂了词表校验口：不在词表里的标签 unknown_label（details.unknown 列出是哪些）；kind 按 kind:<名字> 问；在词表里的照常入队', async () => {
    const vocabulary = new Set(['kind:feature', 'kind:tests', 'lang:ts']);
    const asked: string[] = [];
    const h = makeHarness({
      labelValidator: (label) => {
        asked.push(label);
        return vocabulary.has(label);
      },
    });

    for (const [name, patch, unknown] of [
      ['requires 不在词表', { requires: ['lang:cobol'] }, 'lang:cobol'],
      ['excludes 不在词表', { excludes: ['skill:review'] }, 'skill:review'],
      // kind 是以完整标签 kind:<名字> 去问词表的，报出来的也是这个完整标签。
      ['kind 不在词表', { kind: 'review' }, 'kind:review'],
    ] as const) {
      const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs({ ...patch }));
      // 词表外 = unknown_label（与 stratix_label_define / stratix_worker_profile_set 同一枚码），不是 invalid_arguments。
      expect(error.code).toBe('unknown_label');
      expect(error.message).toContain('不在受控词表里');
      expect(error.retryable).toBe(false);
      expect(error.details).toEqual({ unknown: [unknown] });
    }
    expect(h.store.getState().tasks ?? []).toEqual([]);

    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ requires: ['lang:ts'] }));
    expect(data).toMatchObject({ kind: 'feature', requires: ['lang:ts'] });
    // kind 是以完整标签 kind:<名字> 去问词表的（词表里它归 kind:* 一类）。
    expect(asked).toContain('kind:review');
    expect(asked.slice(-2)).toEqual(['kind:feature', 'lang:ts']);
  });

  it('跨切片（A0 词表 × A1 入队）：挂上真词表存储的生产校验口 —— 起始词表里的 kind 照常入队，词表外的 unknown_label', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-pull-label-validator-'));
    try {
      // 生产实现（service/label-ports.ts）读的是真落盘词表：文件不存在 ⇒ 起始词表（kind:feature / lang:ts 在里面）。
      const h = makeHarness({ labelValidator: createLabelValidator(createNodeLabelStore({ dataDir })) });

      const seeded = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ requires: ['lang:ts'] }));
      expect(seeded).toMatchObject({ kind: 'feature', requires: ['lang:ts'] });

      const unknown = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs({ kind: 'cobol' }));
      expect(unknown.code).toBe('unknown_label');
      expect(unknown.details).toEqual({ unknown: ['kind:cobol'] });
      expect(h.store.getState().tasks ?? []).toHaveLength(1);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('鉴权同 task_assign：driver 不是该项目的活跃驱动者 ⇒ driver_not_active（零副作用）；显式带活跃 driver 放行', async () => {
    const unclaimed = makeHarness({ activeDriver: null });
    const error = await failureOf(unclaimed.server, 'stratix_task_enqueue', enqueueArgs());
    expect(error.code).toBe('driver_not_active');
    expect(error.retryable).toBe(false);
    expect(error.hint).toContain('stratix_driver_claim');
    expect(error.message).toContain(DEFAULT_INSTANCE_ID);
    expect(unclaimed.store.getState().tasks ?? []).toEqual([]);

    // 没接管时活跃 driver 仍是内置副驾：显式带它就放行，任务记下这个 driver。
    const data = await successData(unclaimed.server, 'stratix_task_enqueue', enqueueArgs({ driver: 'ui-copilot' }));
    expect(data.driver).toBe('ui-copilot');
    expect(coreTask(unclaimed, String(data.task_id)).driver).toBe('ui-copilot');

    // driver 本身不合规也拒（不含空白 / 控制字符）。
    const shaped = await failureOf(unclaimed.server, 'stratix_task_enqueue', enqueueArgs({ driver: 'two words' }));
    expect(shaped.code).toBe('invalid_arguments');
  });

  it('mission_id 指向不存在的编组任务 ⇒ mission_not_found（零副作用）；存在时挂到任务上', async () => {
    const h = makeHarness();

    const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'mission_ghost' }));
    expect(error).toMatchObject({ code: 'mission_not_found', retryable: false });
    expect(error.hint).toContain('stratix_mission_create');
    expect(h.store.getState().tasks ?? []).toEqual([]);

    h.store.setState((state) => ({
      ...state,
      missions: [{ id: 'mission-1', title: '迁移任务行', phase: 'running', unitIds: [], createdAt: BASE }],
    }));
    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'mission-1' }));
    expect(data.mission_id).toBe('mission-1');
    expect(coreTask(h, String(data.task_id)).missionId).toBe('mission-1');
  });

  it('副本里在办任务到上限（全是未收尾的）⇒ task_capacity_exceeded（可重试），不挤掉谁；腾出位子后放行', async () => {
    const h = makeHarness();
    const seed = (index: number, status: 'queued' | 'completed'): CharacterTask => ({
      ...createQueuedTask({
        id: `task_seed_${index}`,
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        prompt: `# 占位 ${index}\n\n正文`,
        createdAt: BASE,
        instanceId: DEFAULT_INSTANCE_ID,
        source: 'pull',
        labels: { kind: 'code' },
      }),
      ...(status === 'completed' ? { status, startedAt: BASE, endedAt: BASE, output: '' } : {}),
    });
    h.store.setState((state) => ({
      ...state,
      tasks: Array.from({ length: MAX_TASKS }, (_, index) => seed(index, 'queued')),
    }));

    const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs());
    expect(error).toMatchObject({
      code: 'task_capacity_exceeded',
      retryable: true,
      message: `任务队列已满（上限 ${MAX_TASKS}）`,
    });
    expect(h.store.getState().tasks ?? []).toHaveLength(MAX_TASKS);

    // 40 条收尾 ⇒ 只丢终态历史腾位子（丢 1 条），在办的一条不少。
    h.store.setState((state) => ({
      ...state,
      tasks: (state.tasks ?? []).map((task, index) => (index < 40 ? { ...task, status: 'completed', startedAt: BASE, endedAt: BASE } : task)),
    }));
    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());
    const after = h.store.getState().tasks ?? [];
    expect(after).toHaveLength(MAX_TASKS);
    // 在办的一条不少：原有 60 条 queued 全在，外加这次新入队的 1 条 ⇒ 61 条 queued。
    expect(after.filter((task) => task.status === 'queued' && task.id !== data.task_id)).toHaveLength(MAX_TASKS - 40);
    expect(after.filter((task) => task.status === 'queued')).toHaveLength(MAX_TASKS - 39);
    // 终态历史只丢 1 条腾位子（40 → 39），丢的是终态、不是在办。
    expect(after.filter((task) => task.status === 'completed')).toHaveLength(39);
    expect(after.some((task) => task.id === data.task_id)).toBe(true);
  });
});

describe('stratix_task_enqueue：命令没人接管 / core 拒收时不谎报成功', () => {
  function bareStore(): CoreStore {
    resetBus();
    return makeStore();
  }

  it('本进程没有 core 运行时接管命令 ⇒ internal_error（明说没落地）', async () => {
    const store = bareStore();
    const drivers = createTaskDriverService();
    drivers.claim(DEFAULT_INSTANCE_ID, DRIVER);
    const host = createCoreMcpHost({ store, dispatch: () => undefined, drivers, defaultDriver: DRIVER });

    const error = await failureOf(createDefaultMcpServer(host), 'stratix_task_enqueue', enqueueArgs());
    expect(error).toMatchObject({ code: 'internal_error', retryable: true });
    expect(error.message).toBe('入队未落地：本进程没有 core 运行时接管这条命令');
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('core 以别的原因拒收（驱动者口径对不上）⇒ internal_error 带 core 的原话，不说成「没人接管」', async () => {
    const rejection = `项目「${DEFAULT_INSTANCE_ID}」当前由 driver「someone:else」编排；driver「${DRIVER}」不是活跃驱动者，请先显式接管后再派单`;
    // MCP 层的驱动者表说 DRIVER 是活跃的，core 任务域那份却拒 —— 两处口径不一致的现场。
    const h = makeHarness({ coreAuthorize: () => rejection });

    const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs());
    expect(error.code).toBe('internal_error');
    expect(error.message).toBe(`入队被 core 拒收：${rejection}`);
    expect(error.hint).toContain('口径对不上');
    expect(h.store.getState().tasks ?? []).toEqual([]);
  });

  it('检查与投递之间 driver 被换掉 ⇒ driver_not_active（工具层复查拦下）', async () => {
    // 工具层先查（放行）→ 命令投出去；core 守门被问到的那一拍 = 「检查与投递之间」：
    // 此刻别的 driver 把副本接管走。夹具：core 侧守门先把**共享的驱动者表**换成别人，
    // 再照生产口径问同一张表 ⇒ core 拒收；工具层复查问的也是这张表 ⇒ 拦下，不谎报成「没人接管」。
    const TAKEOVER = 'someone:else';
    let drivers: TaskDriverService | undefined;
    const h = makeHarness({
      coreAuthorize: (instanceId, driver) => {
        drivers?.claim(instanceId, TAKEOVER);
        return drivers?.authorize(instanceId, driver) ?? null;
      },
    });
    drivers = h.host.drivers as TaskDriverService;

    const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs());
    expect(error.code).toBe('driver_not_active');
    expect(error.retryable).toBe(false);
    // 零副作用：core 拒收在前，任务没建；拒收的 warn Notice 留在状态里（审计可见）。
    expect(h.store.getState().tasks ?? []).toEqual([]);
    expect(h.store.getState().notices?.map((notice) => notice.text)).toContain(
      `项目「${DEFAULT_INSTANCE_ID}」当前由 driver「${TAKEOVER}」编排；driver「${DRIVER}」不是活跃驱动者，请先显式接管后再派单`
    );
  });
});

// ============================================================================
// 扇出闸（SAC W1）：带 mission_id 的入队，深度 / 每层并发超上限被拒
// ============================================================================

describe('stratix_task_enqueue：扇出闸（SAC W1）', () => {
  /** 编组任务夹具（深度回溯只看 id / parentId）。 */
  function mission(id: string, parentId?: string | null): MissionView {
    return { id, title: `编组 ${id}`, phase: 'running', unitIds: [], createdAt: BASE, parentId: parentId ?? null };
  }

  /** 最小策略替身：host 只读 get().policy 的 fanout 段（resolveFanoutLimits 的输入）。 */
  function fakePolicyService(policy: unknown): DispatchPolicyService {
    return {
      get: () => ({ policy }) as ReturnType<DispatchPolicyService['get']>,
    } as unknown as DispatchPolicyService;
  }

  it('超深被拒：父任务已在上限层 ⇒ fanout_blocked（details 带全事实）+ 副驾事件包 + 零副作用', async () => {
    const events: CopilotEventPacket[] = [];
    const h = makeHarness({
      dispatchPolicy: fakePolicyService({ fanout: { maxDepth: 2, maxFanoutPerLevel: 8 } }),
      copilotEvents: { append: async (packet) => { events.push(packet); } },
    });
    h.store.setState((state) => ({
      ...state,
      missions: [mission('root'), mission('child', 'root'), mission('grand', 'child')],
    }));

    // grand 在第 2 层（= 上限），新任务会到第 3 层 —— 拦。
    const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'grand' }));
    expect(error).toMatchObject({ code: 'fanout_blocked', retryable: false });
    expect(error.message).toContain('深度超上限');
    expect(error.details).toEqual({
      mission_id: 'grand',
      reason: 'depth',
      limit: 2,
      depth_of_parent: 2,
      active_siblings: 0,
    });
    expect(error.hint).toContain('砍枝或提额');

    // 零副作用：没建单；拦截留了痕（事件包 kind / context 的扇出事实齐全）。
    expect(h.store.getState().tasks ?? []).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('fanout_blocked');
    expect(events[0].context).toMatchObject({ fanoutReason: 'depth', fanoutLimit: 2, fanoutParentId: 'grand' });
    expect(events[0].reason).toContain('父任务 grand 已在第 2 层');
    expect(events[0].reason).toContain('上限 2 层');
  });

  it('超兄弟被拒：父任务名下活跃子任务已达上限 ⇒ fanout_blocked（reason = fanout）；= 上限 - 1 时放行', async () => {
    const events: CopilotEventPacket[] = [];
    const h = makeHarness({
      dispatchPolicy: fakePolicyService({ fanout: { maxDepth: 9, maxFanoutPerLevel: 2 } }),
      copilotEvents: { append: async (packet) => { events.push(packet); } },
    });
    h.store.setState((state) => ({ ...state, missions: [mission('root')] }));
    seedQueued(h, { missionId: 'root' });

    // 活跃兄弟 1 条 = 上限 - 1 ⇒ 放行（放行后恰 2 条）。
    const first = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'root' }));
    // 回执字段名不变（仍是下划线口径：mission_id）—— 回执不在本次改名面里。
    expect(first).toMatchObject({ mission_id: 'root' });
    expect(events).toHaveLength(0);

    // 活跃兄弟 2 条 = 上限 ⇒ 第二条拦。
    const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'root' }));
    expect(error).toMatchObject({ code: 'fanout_blocked', retryable: false });
    expect(error.message).toContain('每层并发超上限');
    expect(error.details).toEqual({
      mission_id: 'root',
      reason: 'fanout',
      limit: 2,
      depth_of_parent: 0,
      active_siblings: 2,
    });
    expect(events).toHaveLength(1);
    expect(events[0].context).toMatchObject({ fanoutReason: 'fanout', fanoutLimit: 2, fanoutParentId: 'root' });
  });

  it('逐池覆盖：pool_hint 命中 byPool 的池 ⇒ 用那个池的上限判（没命中的池用基线）', async () => {
    const h = makeHarness({
      dispatchPolicy: fakePolicyService({
        fanout: { maxDepth: 9, maxFanoutPerLevel: 8, byPool: { cloud: { maxDepth: 9, maxFanoutPerLevel: 1 } } },
      }),
    });
    h.store.setState((state) => ({ ...state, missions: [mission('root')] }));
    seedQueued(h, { missionId: 'root', poolHint: ['cloud'] });

    // cloud 池的每层上限是 1，活跃已 1 条 ⇒ 拦；limit 报的是池级上限。
    const error = await failureOf(
      h.server,
      'stratix_task_enqueue',
      enqueueArgs({ missionId: 'root', poolHint: ['cloud'] })
    );
    expect(error.code).toBe('fanout_blocked');
    expect(error.details).toMatchObject({ reason: 'fanout', limit: 1, active_siblings: 1 });
  });

  it('宿主没挂策略面 = 缺省上限生效：深度 4 层的树挂第 5 层 ⇒ fanout_blocked（limit = 3）；事件面缺席只少留痕', async () => {
    const h = makeHarness(); // 没有 dispatchPolicy、没有 copilotEvents
    h.store.setState((state) => ({
      ...state,
      missions: [
        mission('l0'),
        mission('l1', 'l0'),
        mission('l2', 'l1'),
        mission('l3', 'l2'),
        mission('l4', 'l3'),
      ],
    }));

    // l4 在第 4 层，新任务会到第 5 层 > 缺省 3 —— 没写 fanout 段（连策略面都没挂）也拦。
    const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'l4' }));
    expect(error.code).toBe('fanout_blocked');
    expect(error.details).toMatchObject({ reason: 'depth', limit: 3, depth_of_parent: 4 });
    // 拦在先拒（零副作用）：没建单。
    expect(h.store.getState().tasks ?? []).toEqual([]);
  });

  it('缺省上限内的入队照常成功：深度恰在第 maxDepth 层（= 上限）放行 —— 没写 fanout 段的旧用法不受影响', async () => {
    const h = makeHarness();
    h.store.setState((state) => ({
      ...state,
      missions: [mission('l0'), mission('l1', 'l0'), mission('l2', 'l1')],
    }));

    // l2 在第 2 层，新任务恰落第 3 层 = 缺省上限 ⇒ 放行。
    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'l2' }));
    expect(data).toMatchObject({ mission_id: 'l2' });
  });

  it('先拒与落地之间策略被调紧（core 复审拦下）⇒ 按落地后的状态回 fanout_blocked + 事件包', async () => {
    // 夹具：先拒问的是宽松策略（放行）→ 命令落地那拍有人把上限调紧（core 的读口读到紧策略并拦下）
    // → 工具复查再问同一份策略（也是紧的）⇒ 按**落地后**的状态重算事实，回 fanout_blocked 而不是谎报成功。
    const events: CopilotEventPacket[] = [];
    let current: unknown = { fanout: { maxDepth: 9, maxFanoutPerLevel: 8 } };
    const dispatchPolicy: DispatchPolicyService = {
      get: () => ({ policy: current }) as ReturnType<DispatchPolicyService['get']>,
    } as unknown as DispatchPolicyService;
    const h = makeHarness({
      dispatchPolicy,
      coreFanoutLimitsFor: () => {
        // core 复审这一拍：策略已调紧（生产里这就是 stratix_dispatch_policy_set 落盘后的下一拍）。
        current = { fanout: { maxDepth: 1, maxFanoutPerLevel: 8 } };
        return { maxDepth: 1, maxFanoutPerLevel: 8 };
      },
      copilotEvents: { append: async (packet) => { events.push(packet); } },
    });
    h.store.setState((state) => ({ ...state, missions: [mission('root'), mission('child', 'root')] }));

    const error = await failureOf(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'child' }));
    expect(error).toMatchObject({ code: 'fanout_blocked', retryable: false });
    // 重算按落地后的状态：child 在第 1 层 > core 拦时用的上限 1 —— details 与 core 的判定一致。
    expect(error.details).toMatchObject({ mission_id: 'child', reason: 'depth', limit: 1, depth_of_parent: 1 });
    expect(h.store.getState().tasks ?? []).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0].context).toMatchObject({ fanoutReason: 'depth', fanoutLimit: 1 });
  });

  it('先拒放行、core 也放行 ⇒ 不发事件、照常建单（双闸都过 = 正常入队）', async () => {
    const events: CopilotEventPacket[] = [];
    const h = makeHarness({
      dispatchPolicy: fakePolicyService({ fanout: { maxDepth: 9, maxFanoutPerLevel: 8 } }),
      coreFanoutLimitsFor: () => ({ maxDepth: 9, maxFanoutPerLevel: 8 }),
      copilotEvents: { append: async (packet) => { events.push(packet); } },
    });
    h.store.setState((state) => ({ ...state, missions: [mission('root')] }));

    const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'root' }));
    expect(data).toMatchObject({ mission_id: 'root' });
    expect(h.store.getState().tasks).toHaveLength(1);
    expect(events).toEqual([]);
  });
});

// ============================================================================
// enqueue 往返落盘（真实 sql.js 库；合同验收「enqueue 往返落盘；旧数据读出来 source = push」）
// ============================================================================

describe('enqueue 往返落盘（真实 sql.js 库）', () => {
  function openTempDb(): { dir: string; file: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mcp-pull-'));
    return { dir, file: path.join(dir, 'tasks.sqlite') };
  }

  it('MCP 入队 → core → task-service 落库：关库重开后读回 source = pull，拉取式字段逐键相同', async () => {
    const { dir, file } = openTempDb();
    try {
      const db = new Database(file);
      await db.initialize();
      ensureCharacterTasksTable(db);
      const h = makeHarness({ persistTask: (record) => { upsertTask(db, record); } });
      // timeout_ms 显式给：不带的行落 NULL，读口会按既有口径归一成缺省值（task-record-dao.ts
      // 的「读取时 NULL 归一为 DEFAULT_TASK_TIMEOUT_MS」，派单式同一行为）—— 那不是拉取式字段的事，
      // 这条断言要的是「拉取式字段逐键往返」，所以把这一维钉成确定值。
      const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({
        requires: ['lang:ts'],
        family: 'code',
        difficulty: 'medium',
        risk: 'medium',
        priority: 'P1',
        baseRef: 'origin/dev',
        timeoutMs: 900_000,
      }));
      const coreSnapshot = coreTask(h, String(data.task_id));
      await db.save();
      db.close();

      const reopened = new Database(file);
      await reopened.initialize();
      ensureCharacterTasksTable(reopened);
      const record = loadTaskById(reopened, String(data.task_id));
      const raw = reopened
        .prepare('SELECT source, priority, task_meta FROM character_tasks WHERE id = ?')
        .get(String(data.task_id)) as { source?: string | null; priority?: string | null; task_meta?: string | null };
      reopened.close();

      // 列级：三列都落了值。
      expect(raw.source).toBe('pull');
      expect(raw.priority).toBe('P1');
      expect(JSON.parse(String(raw.task_meta))).toMatchObject({
        workspace: { baseRef: 'origin/dev' },
        pipeline: { stage: 'queued', attempts: 0 },
      });
      // 记录级：拉取式字段逐键读回。
      expect(record).toMatchObject({
        id: data.task_id,
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        status: 'queued',
        source: 'pull',
        priority: 'P1',
        spec: coreSnapshot.spec,
        labels: { kind: 'feature', requires: ['lang:ts'] },
        family: 'code',
        difficulty: 'medium',
        risk: 'medium',
        pipeline: { stage: 'queued', attempts: 0 },
        workspace: coreSnapshot.workspace,
        driver: DRIVER,
      });
      // 视图级：装回世界态的任务与入队时的任务逐键相同（不新增相位、不丢字段）。
      expect(toCharacterTask(record!)).toEqual({ ...coreSnapshot, instanceId: undefined });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('旧数据（拉取式字段落地前的行）读出来 source = push；新入队的读出来 source = pull', async () => {
    const { dir, file } = openTempDb();
    try {
      const db = new Database(file);
      await db.initialize();
      ensureCharacterTasksTable(db);
      const legacy: PersistedTaskRecord = {
        id: 'task_legacy',
        characterId: 'ch_kimi',
        prompt: '侦察北门',
        status: 'queued',
        output: '',
        createdAt: BASE,
        startedAt: null,
        endedAt: null,
      };
      upsertTask(db, legacy);
      const h = makeHarness({ persistTask: (record) => { upsertTask(db, record); } });
      const data = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());
      await db.save();
      db.close();

      const reopened = new Database(file);
      await reopened.initialize();
      ensureCharacterTasksTable(reopened);
      const legacyView = toCharacterTask(loadTaskById(reopened, legacy.id)!);
      const pullView = toCharacterTask(loadTaskById(reopened, String(data.task_id))!);
      reopened.close();

      expect(legacyView.source).toBe('push');
      expect(legacyView).not.toHaveProperty('labels');
      expect(legacyView).not.toHaveProperty('pipeline');
      expect(pullView.source).toBe('pull');
      expect(pullView.pipeline).toEqual({ stage: 'queued', attempts: 0 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ============================================================================
// stratix_task_claim
// ============================================================================

describe('stratix_task_claim：认领（claim:true）', () => {
  const WORKSPACE_DELIVERY: TaskDeliveryContract = {
    allowedPaths: ['src/app'],
    forbiddenPaths: ['src/app/secret.ts'],
    verificationCommands: ['npm run typecheck', 'npm test -- src/app'],
  };

  it('MCP 入队 → 没有票、自报 worker_id：queued → running，一步拿到 SPEC + 交付合同 + 隔离工作区；identity = driver-fallback', async () => {
    const h = makeHarness({ workspace: true });
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({
      priority: 'P1',
      delivery: WORKSPACE_DELIVERY,
    }));

    // debug: true = 取全量投影（scope_token 的 null 与 poll 回显都在）；缺省投影把它们整键丢掉。
    const data = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a', debug: true });

    const specText = '# 给任务行加 source 列\n\n给 character_tasks 加 source / priority / task_meta 三列，并补一条迁移测试。';
    expect(data).toEqual({
      task_id: enqueued.task_id,
      identity: 'driver-fallback',
      worker_id: 'worker-a',
      workspace: { path: '/tmp/fake-worktree', branch: 'stratix/fake-task', baseCommit: 'base-commit-1' },
      spec: { text: specText, version: 1 },
      // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
      delivery: { ...WORKSPACE_DELIVERY, allowedPaths: effectiveAllowedPaths(WORKSPACE_DELIVERY.allowedPaths) },
      verification_commands: ['npm run typecheck', 'npm test -- src/app'],
      scopeToken: null,
      claim_epoch: 1,
      lease_until: h.time.at() + DEFAULT_CLAIM_LEASE_MS,
      poll: { tool: 'stratix_task_status', args: { taskId: enqueued.task_id } },
      heartbeat: { tool: 'stratix_task_heartbeat', args: { taskId: enqueued.task_id } },
    });
    expect(coreTask(h, String(enqueued.task_id))).toMatchObject({
      status: 'running',
      pipeline: { stage: 'implementing', attempts: 1 },
      claim: { workerId: 'worker-a', epoch: 1, claimedAt: h.time.at(), leaseUntil: h.time.at() + DEFAULT_CLAIM_LEASE_MS },
    });
    expect(h.workspace?.prepared).toEqual([
      {
        taskId: enqueued.task_id,
        sourceCwd: '/repo',
        workspace: {
          baseRef: 'origin/master',
          // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
          delivery: { ...WORKSPACE_DELIVERY, allowedPaths: effectiveAllowedPaths(WORKSPACE_DELIVERY.allowedPaths) },
        },
      },
    ]);
    // 认领不 spawn（活是 worker 自己干的）；认领快照已落库。
    expect(h.spawns).toEqual([]);
    expect(h.persisted.map((record) => record.status)).toEqual(['queued', 'running']);
  });

  it('任务没声明工作区合同（不经 MCP 入队的待领任务）⇒ 没有执行环也能认领：回执 workspace / delivery 为 null，不备 worktree', async () => {
    // MCP 入队的任务必带 delivery，这条路径只有直接入队（core 任务域）的待领任务走得到。
    const h = makeHarness();
    const seeded = seedQueued(h);

    const data = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a', debug: true });

    expect(data).toEqual({
      task_id: seeded.id,
      identity: 'driver-fallback',
      worker_id: 'worker-a',
      workspace: null,
      spec: { text: seeded.prompt, version: 1 },
      delivery: null,
      verification_commands: [],
      scopeToken: null,
      claim_epoch: 1,
      lease_until: h.time.at() + DEFAULT_CLAIM_LEASE_MS,
      poll: { tool: 'stratix_task_status', args: { taskId: seeded.id } },
      heartbeat: { tool: 'stratix_task_heartbeat', args: { taskId: seeded.id } },
    });
    expect(coreTask(h, seeded.id)).toMatchObject({
      status: 'running',
      claim: { workerId: 'worker-a', epoch: 1, claimedAt: h.time.at(), leaseUntil: h.time.at() + DEFAULT_CLAIM_LEASE_MS },
    });
    expect(h.workspace).toBeNull();
    expect(h.spawns).toEqual([]);
    // 直接入队同样落 queued 快照（task.enqueued），认领再落一份 running。
    expect(h.persisted.map((record) => [record.id, record.status])).toEqual([[seeded.id, 'queued'], [seeded.id, 'running']]);
  });

  it('带唤醒票：身份来自票（identity = wake_ticket），不问 driver；票的 secret 不进回执', async () => {
    // 该副本的活跃 driver 是别人 —— 票就是凭据，带票的认领不走 driver 授权。
    // （挂 worktree 托管器：MCP 入队的任务都声明了交付合同，认领要有执行环才提交。）
    const h = makeHarness({ activeDriver: 'someone:else', workspace: true });
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ driver: 'someone:else' }));
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [String(enqueued.task_id)] });

    const data = await successData(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret, debug: true });

    expect(data).toMatchObject({
      task_id: enqueued.task_id,
      identity: 'wake_ticket',
      worker_id: 'worker-a',
      scopeToken: null,
      claim_epoch: 1,
    });
    expect(coreTask(h, String(enqueued.task_id)).claim).toMatchObject({
      workerId: 'worker-a',
      wakeTicketId: ticket.id,
      epoch: 1,
    });
    // 票是凭据，只进不出：回执（含文本块）里没有 secret。
    expect(JSON.stringify(data)).not.toContain(ticket.secret);
    expect(data).not.toHaveProperty('wake_ticket');
  });

  it('幂等：同一张票重复认领回的是同一份回执（逐字相同）；同一 worker 已有在办任务时回的也是那一条', async () => {
    const h = makeHarness({ workspace: true });
    const first = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: '第一条' }));
    await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: '第二条' }));
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [String(first.task_id)] });

    const claimed = await successData(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret });
    h.time.tick(5_000);
    const replayed = await successData(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret });
    expect(replayed).toEqual(claimed);
    // 票与 worker_id 一起给、是同一个 worker ⇒ 也回同一份。
    expect(await successData(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret, workerId: 'worker-a' })).toEqual(claimed);
    // 没有票、自报同一个 worker ⇒ 回它在办的那一条，不去领第二条。
    // 回的是**同一份回执**（与 task-service 的同一 worker 幂等同一语义）：identity 标的是这条认领
    // 当时凭的凭据（票），不随这次调用的凭据改写 —— 「直接回那条」。
    const sameWorker = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a' });
    expect(sameWorker).toEqual(claimed);

    // 只认领了一次：epoch 仍是 1，第二条还在池里排队。
    expect(coreTask(h, String(first.task_id)).claim).toMatchObject({ workerId: 'worker-a', epoch: 1 });
    expect(h.store.getState().tasks?.filter((task) => task.status === 'queued')).toHaveLength(1);
    expect(h.persisted.filter((record) => record.status === 'running')).toHaveLength(1);
  });

  it('重复调用被状态机拒绝：同一条任务别的 worker 再来 ⇒ no_claimable_task，持有者不变', async () => {
    const h = makeHarness({ workspace: true });
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());
    await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a' });

    const error = await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-b' });

    expect(error.code).toBe('no_claimable_task');
    expect(error.retryable).toBe(true);
    // compact 投影：null 字段整键丢掉（没有下一条候选 ⇒ next_candidate 这个键不存在）。
    expect(error.details).toEqual({ reason: 'no_candidates', excluded: [] });
    expect(error.hint).toBe(dialectHint('no_claimable_task'));
    expect(coreTask(h, String(enqueued.task_id)).claim?.workerId).toBe('worker-a');
  });

  it('同一事件循环里 Promise.all 发 50 次 claim:true 认领同一条任务 ⇒ 恰好 1 次成功，其余 no_claimable_task', async () => {
    // 走完整的 MCP 分发路径（协议层 → 注册表 schema 门 → 业务 handler → task-service 的同步段）：
    // 网关这一层的 async 包装不许在「读-判-写」之间引入让出点。
    const h = makeHarness({ workspace: true });
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());

    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, index) => call(h.server, 'stratix_task_claim', { workerId: `worker-${index}` }))
    );
    const envelopes = responses.map((response) => envelopeOf(h.server, 'stratix_task_claim', response));
    const won = envelopes.filter((envelope) => envelope.ok);
    const lost = envelopes.filter((envelope) => !envelope.ok);

    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(49);
    for (const envelope of lost) {
      if (envelope.ok) continue;
      expect(envelope.error.code).toBe('no_claimable_task');
    }
    const winner = won[0];
    if (!winner?.ok) throw new Error('夹具前置不成立：没有赢家');
    expect(winner.data).toMatchObject({ task_id: enqueued.task_id, identity: 'driver-fallback', claim_epoch: 1 });
    expect(coreTask(h, String(enqueued.task_id)).claim).toMatchObject({
      workerId: winner.data.worker_id,
      epoch: 1,
    });
    // 只认领了一次：只备了一次 worktree、只落了一份 running 快照。
    expect(h.workspace?.prepared).toHaveLength(1);
    expect(h.persisted.filter((record) => record.status === 'running')).toHaveLength(1);
  });

  it('票未知 / 与 worker_id 不是同一个 worker / 已过期 ⇒ wake_ticket_invalid（不可重试，无 details）；任务不动', async () => {
    const h = makeHarness();
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());
    const taskId = String(enqueued.task_id);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [taskId] });

    for (const [name, args] of [
      ['票未知', { wakeTicket: 'not-a-ticket' }],
      ['票与 worker_id 不是同一个 worker', { wakeTicket: ticket.secret, workerId: 'worker-b' }],
    ] as const) {
      const error = await failureOf(h.server, 'stratix_task_claim', args);
      expect(error.code).toBe('wake_ticket_invalid');
      expect(error.retryable).toBe(false);
      expect(error.hint).toBe(dialectHint('wake_ticket_invalid'));
      expect(Object.keys(error).sort()).toEqual(FOUR_KEYS);
    }

    h.time.tick(DEFAULT_WAKE_TICKET_TTL_MS + 1);
    const expired = await failureOf(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret });
    expect(expired.code).toBe('wake_ticket_invalid');

    expect(coreTask(h, taskId)).toMatchObject({ status: 'queued' });
    expect(coreTask(h, taskId)).not.toHaveProperty('claim');
  });

  it('票面的任务被别的 worker 领走 ⇒ claim_conflict + 票面任务去向 + 下一条候选；worker 显式再认领取到下一条', async () => {
    const h = makeHarness({ workspace: true });
    const stolen = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: '被抢走的那条' }));
    // 「下一条」的写范围与被抢走那条**不相交**：被抢走的那条已在办，写范围撞车的任务按互斥规则
    // 本来就该被排除 —— 那种情况没有下一条候选（next_candidate: null）是对的，但不是这条用例测的。
    const next = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({
      title: '下一条',
      delivery: { allowedPaths: ['docs/'], forbiddenPaths: [], verificationCommands: ['npm test'] },
    }));
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [String(stolen.task_id)] });
    // 软预留到点，别的 worker 把票面首选领走。
    h.time.tick(WAKE_TICKET_HOLD_MS);
    await successData(h.server, 'stratix_task_claim', { workerId: 'worker-b' });

    const error = await failureOf(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret });

    expect(error).toEqual({
      code: 'claim_conflict',
      message: '票面上的任务已被别的 worker 领走或占住',
      retryable: true,
      hint: dialectHint('claim_conflict'),
      details: {
        tasks: [{ task_id: stolen.task_id, reason: 'claimed_by_other' }],
        next_candidate: { task_id: next.task_id, title: '下一条', kind: 'feature', priority: 'P2', waitingMs: WAKE_TICKET_HOLD_MS },
      },
    });
    // 「下一条候选」要 worker 显式再认领（自报 workerId；票不消费）。
    const data = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a' });
    expect(data).toMatchObject({ task_id: next.task_id, identity: 'driver-fallback', worker_id: 'worker-a', claim_epoch: 1 });
    expect(coreTask(h, String(stolen.task_id)).claim?.workerId).toBe('worker-b');
  });

  it('票面的任务都领不了且不是被人拿走（依赖未满足）⇒ task_not_claimable + 逐条去向；任务仍在池里', async () => {
    const h = makeHarness();
    // 前置先行：enqueue 的 mission_id 存在性先验要求编组任务已在名册里（不在 ⇒ mission_not_found，不建单）。
    h.store.setState((state) => ({
      ...state,
      missions: [
        { id: 'mission-gate', title: '前置', phase: 'running', unitIds: [], createdAt: BASE },
        { id: 'mission-locked', title: '等前置', phase: 'running', unitIds: [], createdAt: BASE + 1, dependsOn: ['mission-gate'] },
      ],
    }));
    const locked = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ missionId: 'mission-locked' }));
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [String(locked.task_id)] });

    const error = await failureOf(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret });

    expect(error).toEqual({
      code: 'task_not_claimable',
      message: '票面上的任务都领不了（依赖未满足 / 写范围与在办任务互斥 / 已不在排队）',
      retryable: false,
      hint: dialectHint('task_not_claimable'),
      details: {
        tasks: [{ task_id: locked.task_id, reason: 'dependency_unmet' }],
        // compact 投影：没有下一条候选 ⇒ next_candidate 这个键不存在（不是 null）。
      },
    });
    expect(coreTask(h, String(locked.task_id))).toMatchObject({ status: 'queued' });
  });
});

describe('stratix_task_claim：claim:false 只看候选（带 returned / total / truncated）', () => {
  it('按（priority，没给按 P2；createdAt）排；limit 截断；returned / total / truncated 如实；不认领', async () => {
    const h = makeHarness();
    const slow = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: 'P3', priority: 'P3' }));
    const mid = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: '没给优先级' }));
    h.time.tick(1_000);
    const urgent = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: 'P0', priority: 'P0' }));
    await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: '又一条' }));

    const data = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a', claim: false, limit: 2 });

    expect(data).toEqual({
      claim: false,
      candidates: [
        { task_id: urgent.task_id, title: 'P0', kind: 'feature', priority: 'P0', waitingMs: 0 },
        { task_id: mid.task_id, title: '没给优先级', kind: 'feature', priority: 'P2', waitingMs: 1_000 },
      ],
      excluded: [],
      returned: 2,
      total: 4,
      truncated: true,
    });
    expect(slow.status).toBe('queued');

    // 不给 limit = 1 条；给够 = 不截断。
    const one = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a', claim: false });
    expect(one).toMatchObject({ returned: 1, total: 4, truncated: true });
    const all = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a', claim: false, limit: 3 });
    expect(all).toMatchObject({ returned: 3, total: 4, truncated: true });
    expect(h.store.getState().tasks?.map((task) => task.status)).toEqual(['queued', 'queued', 'queued', 'queued']);
  });

  it('候选对每名 worker 不一样：被排除的逐条带原因（excluded），total 只数这名 worker 能领的', async () => {
    const h = makeHarness({ workspace: true });
    const delivery = (allowedPaths: string[]): TaskDeliveryContract => ({ allowedPaths, forbiddenPaths: [], verificationCommands: ['npm test'] });
    const first = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: '先到', delivery: delivery(['src/app/services']) }));
    const overlap = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: '写范围撞车', delivery: delivery(['src/app/services/task-service.ts']) }));
    const disjoint = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ title: '各写各的', delivery: delivery(['docs/']) }));
    await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a', driver: DRIVER });
    expect(first.task_id).toBeTruthy();

    const peek = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-b', claim: false, limit: 3 });

    // 在办的那条不在候选也不在 excluded；撞车的被互斥排除；只剩各写各的那条。
    expect(peek).toEqual({
      claim: false,
      candidates: [{ task_id: disjoint.task_id, title: '各写各的', kind: 'feature', priority: 'P2', waitingMs: 0 }],
      excluded: [{ task_id: overlap.task_id, reason: 'scope_conflict' }],
      returned: 1,
      total: 1,
      truncated: false,
    });
    expect(overlap.status).toBe('queued');
  });
});

describe('stratix_task_claim：没有可领的 / 入参 / 鉴权', () => {
  it('池是空的 ⇒ no_claimable_task（details.reason = no_candidates）', async () => {
    const h = makeHarness();

    const error = await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-a' });

    expect(error).toEqual({
      code: 'no_claimable_task',
      message: '当前没有排队的拉取式任务',
      retryable: true,
      hint: dialectHint('no_claimable_task'),
      details: { reason: 'no_candidates', excluded: [] },
    });
  });

  it('有排队任务但全被排除（被别的 worker 软预留）⇒ no_claimable_task（details.reason = all_excluded + 逐条原因）', async () => {
    const h = makeHarness({ workspace: true });
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());
    h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [String(enqueued.task_id)] });

    const error = await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-b' });

    expect(error).toEqual({
      code: 'no_claimable_task',
      message: '排队的拉取式任务都领不了（依赖未满足 / 写范围与在办任务互斥 / 被别的 worker 软预留）',
      retryable: true,
      hint: dialectHint('no_claimable_task'),
      details: {
        reason: 'all_excluded',
        excluded: [{ task_id: enqueued.task_id, reason: 'held_for_other' }],
        // compact 投影：next_candidate 为 null ⇒ 键不存在。
      },
    });
    // 持票人自己不受软预留限制。
    const held = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [String(enqueued.task_id)] });
    expect(await successData(h.server, 'stratix_task_claim', { wakeTicket: held.secret })).toMatchObject({ task_id: enqueued.task_id });
  });

  it('编组钉死名单拦下（票面认领）⇒ task_not_claimable + details.tasks 去向 units_pinned + details.units_pinned 逐条透传', async () => {
    const h = makeHarness({ workspace: true });
    const taskId = await seedPinnedPool(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'ch_rogue', taskHints: [taskId] });

    const error = await failureOf(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret });

    expect(error.code).toBe('task_not_claimable');
    expect(error.details).toEqual({
      // 钉死闸先行：任务进独立通道，不进三值 excluded、不进候选 ⇒ 没有下一条候选（null ⇒ 键不存在）。
      tasks: [{ task_id: taskId, reason: 'units_pinned' }],
      units_pinned: [
        {
          taskId,
          reason: 'units_pinned',
          // 引擎侧人话措辞**原样透传**（不自造）：钉的是谁 / 来的是谁。
          detail: '任务钉死给 Kimi（编组 mission-pinned 的单位名单），认领者 ch_rogue（角色 ch_rogue）不在名单内',
        },
      ],
    });
    expect(coreTask(h, taskId)).toMatchObject({ status: 'queued' });
    expect(coreTask(h, taskId)).not.toHaveProperty('claim');
  });

  it('编组钉死名单拦下（无票自报 worker_id）⇒ no_claimable_task + reason all_excluded + details.units_pinned 非空；任务仍 queued', async () => {
    const h = makeHarness({ workspace: true });
    const taskId = await seedPinnedPool(h);

    const error = await failureOf(h.server, 'stratix_task_claim', { workerId: 'ch_rogue' });

    expect(error).toEqual({
      code: 'no_claimable_task',
      // 「没有可领」的判据（m127）：被钉死拦下 ≠ 池里没任务 —— 明明有钉死拒绝就不再说「当前没有排队的」。
      message: '排队的拉取式任务都领不了（依赖未满足 / 写范围与在办任务互斥 / 被别的 worker 软预留）',
      retryable: true,
      hint: dialectHint('no_claimable_task'),
      details: {
        reason: 'all_excluded',
        // 钉死通道独立于三值 excluded：excluded 为空、钉死明细单列。
        excluded: [],
        units_pinned: [
          {
            taskId,
            reason: 'units_pinned',
            detail: '任务钉死给 Kimi（编组 mission-pinned 的单位名单），认领者 ch_rogue（角色 ch_rogue）不在名单内',
          },
        ],
      },
    });
    expect(coreTask(h, taskId)).toMatchObject({ status: 'queued' });
    expect(coreTask(h, taskId)).not.toHaveProperty('claim');
  });

  it('编组不挂 unitIds ⇒ 没有钉死：认领失败回执 details 精确无 units_pinned 键（两态对照）', async () => {
    const h = makeHarness({ workspace: true });
    // 同一编组、同一任务，只把钉死名单摘掉：unitIds 空 = 全员可领 ⇒ 钉死闸不拦（两态对照的「没钉死」态）。
    // 父编组停在 draft ⇒ 依赖闸把任务挡下（造出 task_not_claimable 的失败面，与钉死闸无关、又同为不可重试码）。
    const taskId = await seedPinnedPool(h, { unitIds: [], parentPhase: 'draft' });

    const ticket = h.service.issueWakeTicket({ workerId: 'ch_rogue', taskHints: [taskId] });
    const error = await failureOf(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret });

    expect(error.code).toBe('task_not_claimable');
    expect(error.details).toEqual({ tasks: [{ task_id: taskId, reason: 'dependency_unmet' }] });
  });

  it('既没有票也没有 worker_id ⇒ invalid_arguments（claim:false 也要身份：候选对每名 worker 不一样）', async () => {
    const h = makeHarness();

    for (const [name, args] of [
      ['什么都没给', {}],
      ['只给了 claim:false', { claim: false }],
      ['只给了 driver', { driver: DRIVER }],
      ['只给了 limit', { limit: 2 }],
      ['worker_id 全空白', { workerId: '   ' }],
    ] as const) {
      const error = await failureOf(h.server, 'stratix_task_claim', args);
      expect(error.code).toBe('invalid_arguments');
      // 错误文案里的键名按对外方言（驼峰）说 —— 调用方拼的是驼峰键。
      expect(error.message).toContain('认领需要唤醒票（wakeTicket）或 workerId');
      expect(error.hint).toContain('workerId');
    }
    expect(h.store.getState().tasks ?? []).toEqual([]);
  });

  it('入参越界 / 类型错 / 未知字段 ⇒ invalid_arguments（schema 门）', async () => {
    const h = makeHarness();
    await successData(h.server, 'stratix_task_enqueue', enqueueArgs());

    for (const [name, args] of [
      ['limit 低于下限', { workerId: 'worker-a', claim: false, limit: 0 }],
      ['limit 超上限', { workerId: 'worker-a', claim: false, limit: 4 }],
      ['limit 不是整数', { workerId: 'worker-a', claim: false, limit: 1.5 }],
      ['claim 不是布尔', { workerId: 'worker-a', claim: 'no' }],
      ['wake_ticket 不是字符串', { wakeTicket: 123 }],
      ['未知字段', { workerId: 'worker-a', taskId: 'x' }],
      ['worker_id 含空白', { workerId: 'two words' }],
      ['worker_id 含控制字符', { workerId: 'worker\u0007a' }],
    ] as const) {
      const error = await failureOf(h.server, 'stratix_task_claim', args);
      expect(error.code).toBe('invalid_arguments');
      expect(error.retryable).toBe(false);
    }
    expect(h.store.getState().tasks?.map((task) => task.status)).toEqual(['queued']);
  });

  it('没有票、driver 不是活跃驱动者 ⇒ driver_not_active（先于任何认领）；显式带活跃 driver 放行', async () => {
    const h = makeHarness({ activeDriver: 'someone:else', workspace: true });
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs({ driver: 'someone:else' }));

    const error = await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-a' });
    expect(error.code).toBe('driver_not_active');
    expect(error.retryable).toBe(false);
    expect(error.hint).toContain('stratix_driver_claim');
    expect(coreTask(h, String(enqueued.task_id)).status).toBe('queued');

    const data = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a', driver: 'someone:else' });
    expect(data).toMatchObject({ task_id: enqueued.task_id, identity: 'driver-fallback' });
  });
});

describe('stratix_task_claim：执行环缺件 / 落库失败 ⇒ internal_error（下一步说准任务的去向）', () => {
  it('认领口没接入本进程（stdio 等没有执行环的宿主）⇒ internal_error', async () => {
    const host = createCoreMcpHost({ store: makeStore(), dispatch: () => undefined });

    const error = await failureOf(createDefaultMcpServer(host), 'stratix_task_claim', { workerId: 'worker-a' });

    expect(error).toMatchObject({ code: 'internal_error', retryable: true });
    expect(error.message).toBe('认领口未接入本进程');
  });

  it('声明了交付合同的任务，执行环没有 worktree 托管器 ⇒ internal_error：认领没提交，任务仍在队列里', async () => {
    const h = makeHarness();
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());

    const error = await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-a' });

    expect(error.code).toBe('internal_error');
    expect(error.message).toBe('任务声明了隔离工作区，但当前执行环没有项目根或 worktree 托管器');
    expect(error.hint).toContain('任务仍在队列里');
    expect(error.hint).not.toContain('已按失败收尾');
    expect(Object.keys(error).sort()).toEqual(FOUR_KEYS);
    expect(coreTask(h, String(enqueued.task_id)).status).toBe('queued');
  });

  it('同步落库失败 ⇒ internal_error：认领没提交，任务仍在队列里', async () => {
    const h = makeHarness({
      workspace: true,
      persistTaskStrict: () => { throw new Error('disk full'); },
    });
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());

    const error = await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-a' });

    expect(error.code).toBe('internal_error');
    expect(error.message).toContain('disk full');
    expect(error.hint).toContain('任务仍在队列里');
    expect(coreTask(h, String(enqueued.task_id))).toMatchObject({ status: 'queued' });
    expect(coreTask(h, String(enqueued.task_id))).not.toHaveProperty('claim');
  });

  it('认领提交后 worktree 备不出来 ⇒ internal_error：任务已按失败收尾（不在池里了）—— 下一步与上一种相反', async () => {
    const h = makeHarness({ workspace: true });
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());
    if (!h.workspace) throw new Error('夹具前置不成立：没挂 worktree 托管器');
    h.workspace.prepareMode = 'throw';

    const error = await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-a' });

    expect(error.code).toBe('internal_error');
    expect(error.message).toBe('隔离工作区创建失败：git worktree add 失败');
    expect(error.hint).toContain('已按失败收尾');
    expect(error.hint).not.toContain('任务仍在队列里');
    expect(coreTask(h, String(enqueued.task_id))).toMatchObject({ status: 'failed' });
  });

  it('服务失败码 → MCP 错误码的映射逐条成立（四个认领专用码原样透出并带 details；其余并进 internal_error）', async () => {
    const candidate = { task_id: 'task_x', title: '标题', kind: 'feature', priority: 'P2' as const, waitingMs: 0 };
    type PullClaimFailure = Extract<PullClaimOutcome, { readonly ok: false }>;
    const outcomes: ReadonlyArray<[PullClaimFailure, string, boolean]> = [
      [{ ok: false, code: 'wake_ticket_invalid', message: '唤醒票无效' }, 'wake_ticket_invalid', false],
      [{ ok: false, code: 'claim_conflict', message: '冲突', tasks: [{ task_id: 'task_x', reason: 'claimed_by_other' }], next_candidate: candidate }, 'claim_conflict', true],
      [{ ok: false, code: 'task_not_claimable', message: '领不了', tasks: [{ task_id: 'task_x', reason: 'scope_conflict' }], next_candidate: null }, 'task_not_claimable', false],
      [{ ok: false, code: 'no_claimable_task', message: '没有了', reason: 'all_excluded', excluded: [{ taskId: 'task_x', reason: 'held_for_other' }], next_candidate: null }, 'no_claimable_task', true],
      [{ ok: false, code: 'workspace_unavailable', message: '执行环缺件', next_candidate: null }, 'internal_error', true],
      [{ ok: false, code: 'persist_failed', message: '落库失败' }, 'internal_error', true],
      [{ ok: false, code: 'invalid_request', message: '缺身份' }, 'internal_error', true],
    ];

    for (const [outcome, expectedCode, retryable] of outcomes) {
      let asked = 0;
      const host: McpHost = {
        getWorldState: () => makeStore().getState(),
        dispatchCommand: () => undefined,
        claimPullTask: async () => {
          asked += 1;
          return outcome;
        },
      };
      const error = await failureOf(createDefaultMcpServer(host), 'stratix_task_claim', { workerId: 'worker-a' });

      expect(error.code).toBe(expectedCode);
      expect(error.retryable).toBe(retryable);
      expect(error.message).toBe(outcome.message);
      if (expectedCode === 'internal_error') {
        expect(error.hint).not.toBe(MCP_ERROR_CATALOG.internal_error.hint); // 说的是这一码的下一步，不是套话
        expect(Object.keys(error).sort()).toEqual(FOUR_KEYS);
      } else {
        expect(error.hint).toBe(dialectHint(expectedCode as keyof typeof MCP_ERROR_CATALOG));
      }
      expect(asked).toBe(1);
    }

    // details 原样透出（服务给了哪些就带哪些；线上名字是 snake_case）。
    const conflictHost: McpHost = {
      getWorldState: () => makeStore().getState(),
      dispatchCommand: () => undefined,
      claimPullTask: async () => outcomes[1][0],
    };
    const conflict = await failureOf(createDefaultMcpServer(conflictHost), 'stratix_task_claim', { workerId: 'worker-a' });
    expect(conflict.details).toEqual({
      tasks: [{ task_id: 'task_x', reason: 'claimed_by_other' }],
      next_candidate: candidate,
    });
    const nothingHost: McpHost = {
      getWorldState: () => makeStore().getState(),
      dispatchCommand: () => undefined,
      claimPullTask: async () => outcomes[3][0],
    };
    const nothing = await failureOf(createDefaultMcpServer(nothingHost), 'stratix_task_claim', { workerId: 'worker-a' });
    expect(nothing.details).toEqual({
      reason: 'all_excluded',
      excluded: [{ task_id: 'task_x', reason: 'held_for_other' }],
      // compact 投影：next_candidate 为 null ⇒ 键不存在。
    });
  });
});

// ============================================================================
// stratix_task_heartbeat
// ============================================================================

describe('stratix_task_heartbeat：续租', () => {
  /** 入队 + 认领，返回任务 id（夹具挂 worktree 托管器：认领要有执行环才提交）。 */
  async function claimedTaskId(h: PullHarness): Promise<string> {
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());
    const claimed = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a' });
    expect(claimed.task_id).toBe(enqueued.task_id);
    return String(enqueued.task_id);
  }

  it('续租把租约再延一个缺省周期；相位与 claim_epoch 不变', async () => {
    const h = makeHarness({ workspace: true });
    const taskId = await claimedTaskId(h);
    h.time.tick(10 * 60_000);

    const data = await successData(h.server, 'stratix_task_heartbeat', { taskId: taskId });

    expect(data).toEqual({
      task_id: taskId,
      status: 'running',
      claim_epoch: 1,
      lease_until: h.time.at() + DEFAULT_CLAIM_LEASE_MS,
      lease_ms: DEFAULT_CLAIM_LEASE_MS,
      heartbeat: { tool: 'stratix_task_heartbeat', args: { taskId: taskId } },
    });
    expect(coreTask(h, taskId)).toMatchObject({
      status: 'running',
      claim: { workerId: 'worker-a', epoch: 1, leaseUntil: h.time.at() + DEFAULT_CLAIM_LEASE_MS },
    });
    // 续租后的快照落库（重启后租约到期时刻是准的）。
    expect(h.persisted.at(-1)).toMatchObject({ id: taskId, status: 'running' });
    expect(h.persisted.filter((record) => record.status === 'running')).toHaveLength(2);
  });

  it('到期前持续续租 ⇒ 任务一直是认领持有中；到期没续 ⇒ 再续被状态机拒绝（task_not_claimable，租约已过期、epoch 已递增）', async () => {
    const h = makeHarness({ workspace: true });
    const taskId = await claimedTaskId(h);

    // 连续两次都在到期之前：每次都从「现在」起重新计一个周期。
    for (const step of [14, 14]) {
      h.time.tick(step * 60_000);
      const data = await successData(h.server, 'stratix_task_heartbeat', { taskId: taskId });
      expect(data.lease_until).toBe(h.time.at() + DEFAULT_CLAIM_LEASE_MS);
      expect(data.claim_epoch).toBe(1);
    }

    h.time.tick(DEFAULT_CLAIM_LEASE_MS + 1);
    const error = await failureOf(h.server, 'stratix_task_heartbeat', { taskId: taskId });

    expect(error.code).toBe('task_not_claimable');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('租约已过期');
    expect(Object.keys(error).sort()).toEqual(FOUR_KEYS);
    // 相位不变，但旧 epoch 的后续调用一律作废。
    expect(coreTask(h, taskId)).toMatchObject({ status: 'running', claim: { epoch: 2 } });
    expect(coreTask(h, taskId).claim?.expiredAt).toBe(h.time.at());
  });

  it('不是认领持有中的任务（还在排队）⇒ task_not_claimable', async () => {
    const h = makeHarness();
    const enqueued = await successData(h.server, 'stratix_task_enqueue', enqueueArgs());

    const error = await failureOf(h.server, 'stratix_task_heartbeat', { taskId: enqueued.task_id });

    expect(error).toMatchObject({ code: 'task_not_claimable', retryable: false });
    expect(error.message).toContain('queued');
    expect(coreTask(h, String(enqueued.task_id)).status).toBe('queued');
  });

  it('任务不存在 ⇒ task_not_found（不可重试）', async () => {
    const h = makeHarness();

    const error = await failureOf(h.server, 'stratix_task_heartbeat', { taskId: 'task_ghost' });

    expect(error).toMatchObject({ code: 'task_not_found', retryable: false });
    expect(error.hint).toBe(MCP_ERROR_CATALOG.task_not_found.hint);
  });

  it('task_id 缺失 / 全空白 / 未知字段 ⇒ invalid_arguments', async () => {
    const h = makeHarness();

    for (const [name, args] of [
      ['缺 task_id', {}],
      ['task_id 全空白', { taskId: '   ' }],
      ['task_id 类型错', { taskId: 7 }],
      ['未知字段', { taskId: 'task_x', workerId: 'worker-a' }],
    ] as const) {
      const error = await failureOf(h.server, 'stratix_task_heartbeat', args);
      expect(error.code).toBe('invalid_arguments');
      expect(error.retryable).toBe(false);
    }
  });

  it('续租口没接入本进程 ⇒ internal_error', async () => {
    const host = createCoreMcpHost({ store: makeStore(), dispatch: () => undefined });

    const error = await failureOf(createDefaultMcpServer(host), 'stratix_task_heartbeat', { taskId: 'task_x' });

    expect(error).toMatchObject({ code: 'internal_error', retryable: true });
    expect(error.message).toBe('续租口未接入本进程');
  });
});

// ============================================================================
// 副驾白名单
// ============================================================================

describe('副驾白名单：enqueue 给副驾，claim 与 heartbeat 不给', () => {
  it('名单里只有 enqueue：claim 与 heartbeat 不在副驾白名单', () => {
    expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain('stratix_task_enqueue');
    expect(ATLAS_COPILOT_MCP_TOOL_NAMES).not.toContain('stratix_task_claim');
    expect(ATLAS_COPILOT_MCP_TOOL_NAMES).not.toContain('stratix_task_heartbeat');
  });

  it('副驾专用端点：tools/list 有 enqueue、没有另两件；调它们 = 协议级「未知工具」；enqueue 照常可用', async () => {
    // 副驾端点的身份是内置副驾（没被外部接管时它就是活跃 driver）。
    const h = makeHarness({ activeDriver: null, defaultDriver: 'ui-copilot' });
    const copilot = createAtlasCopilotMcpServer(h.host);

    const listed = await copilot.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const names = ((listed as JsonRpcSuccessResponse).result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    expect(names).toContain('stratix_task_enqueue');
    expect(names).not.toContain('stratix_task_claim');
    expect(names).not.toContain('stratix_task_heartbeat');

    for (const [name, args] of [
      ['stratix_task_claim', { workerId: 'copilot' }],
      ['stratix_task_heartbeat', { taskId: 'task_x' }],
    ] as const) {
      const denied = await copilot.handlePayload({
        jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args },
      });
      // 断言里带上工具名：红的时候能看出是哪一件没被裁掉。
      expect([name, denied && 'error' in denied ? denied.error.code : null]).toEqual([
        name,
        JSON_RPC_ERRORS.invalidParams,
      ]);
    }

    const data = await successData(copilot, 'stratix_task_enqueue', enqueueArgs());
    expect(data).toMatchObject({ status: 'queued', source: 'pull', driver: 'ui-copilot' });
    // 即使客户端配置被改、白名单外的工具名被投过来，服务端也裁掉了（上面两条没有建单、没有认领）。
    expect(h.store.getState().tasks?.map((task) => [task.status, task.driver])).toEqual([['queued', 'ui-copilot']]);
  });
});

// ============================================================================
// 作用域令牌（SAC A3 × A1 接线 · wave-a 评审 A3-1）
// ============================================================================

describe('stratix_task_claim · 作用域令牌（SAC A3 × A1 接线）', () => {
  it('认领成功 ⇒ 回执带非空 st_ 作用域令牌：绑定这条任务 / 这名 worker / 这个 epoch，有效期 = 这份租约 + 5 分钟余量；登记表只存一条', async () => {
    const h = await makeScopedHarness();
    const seeded = seedQueued(h);

    const data = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a' });

    const token = data.scopeToken;
    expect(typeof token).toBe('string');
    expect(token).toMatch(/^st_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u);
    expect(data).toMatchObject({
      task_id: seeded.id,
      worker_id: 'worker-a',
      claim_epoch: 1,
      lease_until: h.time.at() + DEFAULT_CLAIM_LEASE_MS,
    });
    expect(h.credentials?.verifyTaskClaimCredential(String(token))).toEqual({
      ok: true,
      scope: {
        taskId: seeded.id,
        workerId: 'worker-a',
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        epoch: 1,
        credentialId: expect.any(String),
        // 令牌比租约多活 5 分钟（SAC FIX2 · F-02）。
        expiresAt: h.time.at() + DEFAULT_CLAIM_LEASE_MS + PULL_SCOPE_TOKEN_LEASE_GRACE_MS,
      },
    });
    // 登记表里只有这一条，且只有哈希（明文不落盘）。
    const records = h.registry.load();
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records)).not.toContain(String(token).slice('st_'.length));
  });

  it('同一张票重放 ⇒ 回执（含令牌）逐字相同；同一 worker 再来也是同一枚；登记表里自始至终只有一条', async () => {
    const h = await makeScopedHarness();
    const seeded = seedQueued(h);
    const ticket = h.service.issueWakeTicket({ workerId: 'worker-a', taskHints: [seeded.id] });

    const first = await successData(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret });
    expect(h.registry.load()).toHaveLength(1);
    const replay = await successData(h.server, 'stratix_task_claim', { wakeTicket: ticket.secret });
    expect(replay).toEqual(first);
    // 不带票、自报同一个 worker：回的是那条在办任务，令牌还是同一枚（不另签）。
    const sameWorker = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a' });
    expect(sameWorker).toMatchObject({ task_id: seeded.id, scopeToken: first.scopeToken });
    expect(h.registry.load()).toHaveLength(1);
  });

  it('认领失败不签发：没有可领的 / 票无效 ⇒ 登记表为空；租约过期后旧令牌在余量内仍有效、余量过后才过期，也不补签', async () => {
    const h = await makeScopedHarness();

    expect((await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-a' })).code).toBe('no_claimable_task');
    expect((await failureOf(h.server, 'stratix_task_claim', { wakeTicket: 'no-such-ticket' })).code).toBe('wake_ticket_invalid');
    expect(h.registry.load()).toEqual([]);

    const seeded = seedQueued(h);
    const claimed = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a' });
    expect(claimed.task_id).toBe(seeded.id);
    expect(h.registry.load()).toHaveLength(1);

    // 租约到期：令牌比租约多活 5 分钟（SAC FIX2 · F-02）—— 租约刚过点时令牌还在，走完余量才判 expired；
    // 已过期的认领不再回执（worker-a 这时没有可领的），也没有新签发。
    h.time.tick(DEFAULT_CLAIM_LEASE_MS + 1);
    h.credentialClock.now = h.time.at();
    expect(h.credentials?.verifyTaskClaimCredential(String(claimed.scopeToken))).toMatchObject({ ok: true });
    expect((await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-a' })).code).toBe('no_claimable_task');
    h.time.tick(PULL_SCOPE_TOKEN_LEASE_GRACE_MS);
    h.credentialClock.now = h.time.at();
    expect(h.credentials?.verifyTaskClaimCredential(String(claimed.scopeToken))).toMatchObject({ ok: false, reason: 'expired' });
    expect((await failureOf(h.server, 'stratix_task_claim', { workerId: 'worker-a' })).code).toBe('no_claimable_task');
    expect(h.registry.load()).toHaveLength(1);
  });

  it('拿回执里的令牌调工具：查自己这条任务放行；调别的工具 / 别的任务 / 改前缀大小写 一律被拒（中央 scope guard）', async () => {
    const h = await makeScopedHarness();
    const mine = seedQueued(h);
    const other = seedQueued(h);
    const data = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a' });
    expect(data.task_id).toBe(mine.id);
    const token = String(data.scopeToken);
    const auth = `Bearer ${token}`;

    // 放行：白名单里的工具 + task_id 等于令牌绑定的任务。
    const status = envelopeOf(h.server, 'stratix_task_status', await call(h.server, 'stratix_task_status', { taskId: mine.id }, auth));
    expect(status).toMatchObject({ ok: true, data: { task_id: mine.id, status: 'running' } });

    // 被拒：不在作用域白名单里的工具（legacy 才调得到）。
    const outside = envelopeOf(h.server, 'stratix_world_snapshot', await call(h.server, 'stratix_world_snapshot', {}, auth));
    expect(outside).toMatchObject({
      ok: false,
      error: { code: 'task_scope_violation', retryable: false, message: expect.stringContaining('stratix_world_snapshot') },
    });
    // 被拒：白名单里的工具，但说的是别的任务。
    const foreign = envelopeOf(h.server, 'stratix_task_status', await call(h.server, 'stratix_task_status', { taskId: other.id }, auth));
    expect(foreign).toMatchObject({
      ok: false,
      error: { code: 'task_scope_violation', retryable: false, message: expect.stringContaining(other.id) },
    });
    // 被拒：把前缀改成大写（wave-a 评审 A3-2）也拿不到 legacy 的全权。
    const upper = envelopeOf(
      h.server, 'stratix_world_snapshot',
      await call(h.server, 'stratix_world_snapshot', {}, `Bearer ST_${token.slice('st_'.length)}`),
    );
    expect(upper).toMatchObject({ ok: false, error: { code: 'task_scope_violation' } });

    // 对照：不带令牌的同一份调用照常放行（不带 st_ 凭据的调用是 legacy，行为不变）。
    const legacy = envelopeOf(h.server, 'stratix_world_snapshot', await call(h.server, 'stratix_world_snapshot', {}));
    expect(legacy.ok).toBe(true);
  });

  it('令牌以 scope_token 入参随调用携带也能走通只读工具（SAC FIX5 · R3-03 半边收口）：status / registry 不再撞 schema 门', async () => {
    const h = await makeScopedHarness();
    const mine = seedQueued(h);
    const data = await successData(h.server, 'stratix_task_claim', { workerId: 'worker-a' });
    const token = String(data.scopeToken);

    // 修前（R3 实测 E4-C）：stratix_task_status / stratix_registry 的入参 schema 没声明 scope_token
    //（additionalProperties:false）⇒ invalid_arguments「参数 scope_token 不是已知字段」——
    // worker 认领后第一步查状态就被逼着把令牌摘掉，R3-03 的安全面原地归零。
    // 修后：白名单里已实现的只读工具都声明了这个键，入参载体与 Authorization 头同一校验（头优先）。
    const status = envelopeOf(h.server, 'stratix_task_status', await call(h.server, 'stratix_task_status', { taskId: mine.id, scopeToken: token }));
    expect(status).toMatchObject({ ok: true, data: { task_id: mine.id, status: 'running' } });

    // registry 是白名单里不按任务寻址的一件（requiresTaskId:false）：带令牌查询名册放行。
    const registry = envelopeOf(h.server, 'stratix_registry', await call(h.server, 'stratix_registry', { scopeToken: token }));
    expect(registry.ok).toBe(true);

    // 对照（守门仍拦越界）：带令牌调白名单外的工具，入参载体同样被拒（不是 schema 门，是中央守门）。
    const outside = envelopeOf(h.server, 'stratix_world_snapshot', await call(h.server, 'stratix_world_snapshot', { scopeToken: token }));
    expect(outside).toMatchObject({ ok: false, error: { code: 'task_scope_violation' } });
  });
});
