/**
 * 文件职责：S3 T2（task_1798466215231_11 · docs/design/mcp-surface-final-spec.md §6 必含清单组 4–7）的
 *   **接线级**守卫 —— 每一组至少一条用例穿过真实装配层（真 MCP server 信封出口 + 真域路由 + 真 core 运行时 /
 *   真 core store / 真 mission manager（管线口）/ 真 goal 服务 / 真名册 / 真落盘台账），不接受纯函数单测冒充接线证据：
 *   组 4 assign 双参数（characterId + driverName）+ field filter 枚举：双参数经真域路由 → 增强件 → 旧面 handler 的
 *     真实调用链（身份换进宿主缺省 driver、旧面闸原样生效）；stratix_field 的 tools/list 真线格式里读得到
 *     「filter 字段表 + 枚举 + 示例」，枚举与 core 词表逐字相等（单一源）。
 *   组 5 mission.resume + halt 超时策略 + halted 态留痕：**本批未交付**（语义裁决面在 core：编组无 halted 相位、
 *     halt = cancelled 终态墓碑不可 resume、任务无 held 态、派发路径不读编组相位）。已走合同提问通道
 *     （.stratix-scratch/contract-question.json，blocking:false + 明示假设）；未获扩域 ⇒ 不立假相位、不造恒败 action，
 *     域枚举里**没有** resume —— 本文件用一条钉子钉住「没造」，并把 §2.1 级联语义表逐行对照 core 实况
 *     （哪一行 core 今天做不到、证据在哪），给后续单当起点。
 *   组 6 goal.link + goal.get 绑定读回（真 goal 服务 + 真台账文件）/ pipeline query 阶段任务归属（真 mission manager
 *     管线注册表 + 真世界态）/ advance dryRun（纯归约预览，零写入逐项核对）+ blockedBy（真闸：在制上限读口 /
 *     依赖门 —— 真推被拒后从实际结局反推拒因）。goal.close 同组 5 口径未交付（GoalPhase 无 closed）。
 *   组 7 task.retry（真 core store 读旧单 → 合同重建 → 旧面派单 handler → 真台账落盘；原子性：派单被拒 ⇒ 零台账行）/
 *     task.log（四个来源：真检查点台账（经 stratix_task checkpoint 真写）/ 进度台账（S4 写入口）/ 重试台账 /
 *     会话事件（读口替身），归并排序 + 游标续读）。task.hold 同组 5 口径未交付。
 * 输入：见各 describe 的夹具段。输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 状态机 / 库 / 信封出口 / 域路由 —— retry / assign 的旧面派单 handler 在「合同重建」用例里用替身
 *      （旧面派单面自己的门禁由 task.test.ts 等既有套件钉；本文件钉的是增强件到它的**调用形状**与台账副作用），
 *      其余用例一律走真 handler；
 *   2. 不改既有测试 —— 本文件只追加；域工具 action 计数的既有断言由 domain-tools*.test.ts 自己守；
 *   3. 把「没交付」写成「已交付」—— 组 5 的钉子钉的是缺席，不是存在。
 */

import { createGoalService } from '../../../app/services/goal-service';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { scopeOf } from '../../../core/project/entity-scope';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { setMissionWipLimitReader } from '../../../core/mission/wip-gate';
import type { CharacterTask, MissionView } from '../../../core/types';
import * as fs from 'fs';
import * as path from 'path';

import { toToolResult } from '../envelope';
import { createCoreMcpHost } from '../context';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { MISSION_PHASES, TASK_STATES } from '../surface-model';
import { DOMAIN_ROUTES_BY_TOOL, S3_NEW_CAPABILITY_ROUTE_TARGETS } from '../tools/domain';
import { EXECUTOR_ONBOARD_MCP_TOOLS } from '../tools/executor-verify';
import { GOAL_LINKS_LEDGER_FILE_NAME } from '../tools/goal-links-ledger';
import { PIPELINE_MCP_TOOLS } from '../tools/pipeline';
import { TASK_CHECKPOINT_LEDGER_FILE_NAME } from '../tools/task-checkpoint-ledger';
import { appendTaskProgress } from '../tools/task-progress-ledger';
import { TASK_RETRY_LEDGER_FILE_NAME } from '../tools/task-retry-ledger';
import { taskAssignTool } from '../tools/task';
import { worldSnapshotTool } from '../tools/world';
import type { JsonRpcResponse, McpHost, ToolCallResult } from '../types';

/* ────────────────────────── 常量与夹具 ────────────────────────── */

const T0 = 1_700_000_000_000;
/** 本文件统一的外部 driver（名册里显式接管过 = 活跃 driver）。 */
const DRIVER = 'external:zhaoye';
const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

type Structured = Record<string, unknown>;

function makeStore(missions: readonly MissionView[] = [], tasks: readonly CharacterTask[] = []): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    detectedAgents: [],
    units: [],
    missions: [...missions],
    tasks: [...tasks],
  });
}

function makeMission(id: string, phase: MissionView['phase'], patch: Partial<MissionView> = {}): MissionView {
  return { id, title: `编组-${id}`, phase, unitIds: [], createdAt: T0, ...patch } as MissionView;
}

const DELIVERY = {
  allowedPaths: ['src/stratix-gateway/mcp/**'],
  forbiddenPaths: ['src/core/**'],
  verificationCommands: ['npx jest src/stratix-gateway/mcp/__tests__/x.test.ts'],
  allowEmptyDelivery: true,
};

function makeTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_s3_t2',
    characterId: 'ch_kimi',
    prompt: '# 原任务\n把北门的部署摸清',
    status: 'failed',
    createdAt: T0,
    startedAt: T0 + 10,
    endedAt: T0 + 900,
    output: '通道 429：额度耗尽',
    missionId: 'mission_a',
    timeoutMs: 600_000,
    priority: 'P1',
    workspace: { delivery: DELIVERY, extraRwPaths: ['/home/x/world'] },
    ...patch,
  } as CharacterTask;
}

/** 真落盘目录 + 真 store + 可选在制上限（经 manager 构造参数喂给真闸）。 */
interface Context {
  readonly dataDir: string;
  readonly store: CoreStore;
  wipLimit?: number;
}

/** 真 core 宿主（context 布线：真名册 / 真库读口 / 真 task manager）+ 真管线口（createMissionManager，与
 * createCoreMcpHost 内部的 missionWriter 同一份 store）+ 真 goal 服务（app 层 createGoalService：describeGoal 读 store）。 */
function makeHost(context: Context, overrides: Partial<McpHost> = {}): McpHost {
  const drivers = createTaskDriverService();
  drivers.claim(scopeOf(null), DRIVER);
  const seq = { n: 0 };
  // 在制上限读口走**全局登记处**（单一事实源）：manager 的 confirm 闸（构造不传 reader 时读登记处）与
  //   增强件的 blockedBy 判据（getMissionWipLimitReader）读同一个闭包 —— 生产组合根（index.ts）就是
  //   这么接的；context.wipLimit 运行中改 ⇒ 两边同步生效（闭包读当前值）。afterEach 撤下防跨用例泄漏。
  if (context.wipLimit !== undefined) setMissionWipLimitReader(() => context.wipLimit as number);
  const pipelines = createMissionManager({
    store: context.store,
    createId: (prefix) => `${prefix}_t2_${++seq.n}`,
  });
  const goalService = createGoalService({
    manager: { store: context.store },
    persistTask: () => { /* 测试里不落任务行 */ },
    dataDir: context.dataDir,
    logger: noopLogger,
  });
  return {
    ...createCoreMcpHost({
      store: context.store,
      dispatch: emitCommand,
      drivers,
      defaultDriver: DRIVER,
      dataDir: context.dataDir,
    }),
    missionPipelines: pipelines,
    goalService,
    ...overrides,
  } as McpHost;
}

/** 主面 /mcp 的 server 装配 —— 与 index.ts 挂载行同一组选项（T1 的静态读源钉继续守着那一行）。 */
function makeMainFaceServer(host: McpHost): McpServer {
  return createMcpServer({
    host,
    registry: buildToolRegistry([...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS]),
    v3Envelope: true,
    v3EnvelopeScope: 'domain',
  });
}

let rpcSequence = 0;

async function callServer(server: McpServer, name: string, args: Readonly<Record<string, unknown>>): Promise<ToolCallResult> {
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

/** 主面 v3 信封把 data **展平在顶层**（buildV3SuccessEnvelope 的 ...flat）—— 读回一律读顶层。
 * 本助手只是把「读哪一层」钉成一个名字（与 T1 的 structuredOf 同口径），防半路改回嵌套读。 */
function dataOf(result: ToolCallResult): Structured {
  return structuredOf(result);
}

/** 经域工具调一个 action（编排面的真实到达路径：域工具 → action 分发 → 增强件 → 旧面）。 */
function callDomain(server: McpServer, tool: 'stratix_task' | 'stratix_pipeline' | 'stratix_goal' | 'stratix_field' | 'stratix_mission', action: string, args: Readonly<Record<string, unknown>> = {}): Promise<ToolCallResult> {
  return callServer(server, tool, { action, ...args });
}

async function listTools(server: McpServer): Promise<Array<{ name: string; description: string; inputSchema: Structured }>> {
  const response: JsonRpcResponse | null = await server.handlePayload({ jsonrpc: '2.0', id: ++rpcSequence, method: 'tools/list' });
  if (response === null || !('result' in response)) throw new Error('期望 tools/list 成功帧');
  return (response as { result: { tools: Array<{ name: string; description: string; inputSchema: Structured }> } }).result.tools;
}

function ledgerLines(dataDir: string, fileName: string): Structured[] {
  const target = path.join(dataDir, fileName);
  if (!fs.existsSync(target)) return [];
  return fs.readFileSync(target, 'utf8').split('\n').filter((line) => line.trim().length > 0).map((line) => JSON.parse(line) as Structured);
}

/** 每个 describe 的标准夹具：真目录 + 真运行时，afterEach 收干净。 */
function useContext(missions: readonly MissionView[] = [], tasks: readonly CharacterTask[] = [], wipLimit?: number): { readonly get: () => Context } {
  let context: Context;
  let stopRuntime: () => void;
  beforeEach(() => {
    context = { dataDir: fs.mkdtempSync(path.join('/tmp', 'stratix-s3-t2-')), store: makeStore(missions, tasks), ...(wipLimit !== undefined ? { wipLimit } : {}) };
    stopRuntime = createCoreRuntime({ store: context.store }).start();
  });
  afterEach(() => {
    stopRuntime();
    setMissionWipLimitReader(null);
    fs.rmSync(context.dataDir, { recursive: true, force: true });
  });
  return { get: () => context };
}

/* ══════════════════════════ 组 4：assign 双参数 + field filter 枚举 ══════════════════════════ */

describe('S3 T2 组 4 · assign 双参数（characterId + driverName）', () => {
  const ctx = useContext();

  it('域枚举与路由：stratix_task.assign 的路由目标是增强件（S3 件、不进 tools/list），旧面 stratix_task_assign 仍在册且一字不动', async () => {
    const tools = await listTools(makeMainFaceServer(makeHost(ctx.get())));
    const names = tools.map((tool) => tool.name);
    expect(names).toContain('stratix_task_assign');
    expect(S3_NEW_CAPABILITY_ROUTE_TARGETS.has(DOMAIN_ROUTES_BY_TOOL['stratix_task']['assign']!.name)).toBe(true);
    for (const target of S3_NEW_CAPABILITY_ROUTE_TARGETS) expect(names).not.toContain(target);
    expect(names).toHaveLength(DEFAULT_MCP_TOOLS.length + PIPELINE_MCP_TOOLS.length + EXECUTOR_ONBOARD_MCP_TOOLS.length);
  });

  it('双参数经真域路由到达旧面 handler：characterId → character、driverName → 宿主缺省 driver（活跃性闸在旧面），旧面不认识的键一个不漏过去', async () => {
    const captured: Array<{ args: Readonly<Record<string, unknown>>; host: McpHost }> = [];
    const spy = jest.spyOn(taskAssignTool, 'handler').mockImplementation(async (args, host) => {
      captured.push({ args, host });
      return toToolResult({ ok: true, data: { task_id: 'task_new_1', status: 'assigned', character: { id: (args['character'] as string), name: 'Kimi', agentKind: 'kimi' }, driver: host.defaultDriver } });
    });
    try {
      const host = makeHost(ctx.get());
      const result = await callDomain(makeMainFaceServer(host), 'stratix_task', 'assign', {
        characterId: 'ch_kimi', driverName: DRIVER, prompt: '把北门摸清', workspace: {}, allowedPaths: ['src/**'], verificationCommands: ['node -v'],
      });
      expect(result.isError).toBeFalsy();
      expect(captured).toHaveLength(1);
      expect(captured[0]!.args).toMatchObject({ character: 'ch_kimi', prompt: '把北门摸清', allowedPaths: ['src/**'], verificationCommands: ['node -v'] });
      for (const key of ['characterId', 'driverName', 'driver', 'action']) expect(key in captured[0]!.args).toBe(false);
      // 身份换进宿主：旧面读 defaultDriver 当发起方；宿主其余端口引用不变。
      expect(captured[0]!.host.defaultDriver).toBe(DRIVER);
      expect(captured[0]!.host.getWorldState).toBe(host.getWorldState);
      // 回执只增键：旧面键全保留 + 两个具名字段；v3 信封桥接 taskId。
      const v3 = structuredOf(result);
      expect(v3).toMatchObject({ ok: true, taskId: 'task_new_1', state: 'assigned', task_id: 'task_new_1', character_id: 'ch_kimi', driver_name: DRIVER });
      expect(typeof v3['envelope_at']).toBe('string');
      expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual(v3);
    } finally {
      spy.mockRestore();
    }
  });

  it('两种拼写都认（旧面 character / 同族 driver）：一致 ⇒ 放行；不一致 ⇒ invalid_arguments；两个都不给 ⇒ invalid_arguments（零调用旧面）', async () => {
    const captured: Readonly<Record<string, unknown>>[] = [];
    const spy = jest.spyOn(taskAssignTool, 'handler').mockImplementation(async (args) => {
      captured.push(args);
      return toToolResult({ ok: true, data: { task_id: 'task_new_2', status: 'assigned', character: { id: args['character'] }, driver: 'external:other' } });
    });
    try {
      const server = makeMainFaceServer(makeHost(ctx.get()));
      const ok = await callDomain(server, 'stratix_task', 'assign', { character: 'ch_kimi', characterId: 'ch_kimi', driver: 'external:other', driverName: 'external:other', prompt: 'x', workspace: {}, allowedPaths: ['src/**'], verificationCommands: ['node -v'] });
      expect(structuredOf(ok)).toMatchObject({ ok: true, character_id: 'ch_kimi', driver_name: 'external:other' });
      expect(captured[0]).toMatchObject({ character: 'ch_kimi' });
      const conflict = await callDomain(server, 'stratix_task', 'assign', { character: 'ch_kimi', characterId: 'ch_other', prompt: 'x', workspace: {}, allowedPaths: ['src/**'], verificationCommands: ['node -v'] });
      expect(conflict.isError).toBe(true);
      // invalid_arguments 不在 v3 五码映射表 ⇒ 原样透传旧信封（error 四元组；不投影）。
      expect(structuredOf(conflict)).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
      expect((structuredOf(conflict)['error'] as { message: string }).message).toContain('character / characterId');
      const missing = await callDomain(server, 'stratix_task', 'assign', { prompt: 'x', workspace: {}, allowedPaths: ['src/**'], verificationCommands: ['node -v'] });
      expect(missing.isError).toBe(true);
      expect(structuredOf(missing)).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
      expect((structuredOf(missing)['error'] as { message: string }).message).toContain('characterId');
      expect(captured).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('真旧面 handler 接得住增强件交来的入参（不替身）：点名不存在的角色 ⇒ 旧面自己的 unknown_character，不是增强件编的拒收', async () => {
    const result = await callDomain(makeMainFaceServer(makeHost(ctx.get())), 'stratix_task', 'assign', {
      characterId: 'ch_ghost', driverName: DRIVER, prompt: '把北门摸清', workspace: {}, allowedPaths: ['src/**'], verificationCommands: ['node -v'],
    });
    expect(result.isError).toBe(true);
    const v3 = structuredOf(result);
    // unknown_character 在 v3 五码映射表 → not_found 投影（message 保留旧面原文，ch_ghost 还在）。
    expect(v3).toMatchObject({ ok: false, code: 'not_found' });
    expect((v3['message'] as string)).toContain('ch_ghost');
  });
});

describe('S3 T2 组 4 · field filter 枚举（stratix_field battlefield_snapshot 的 filter 字段表）', () => {
  const ctx = useContext();

  it('tools/list 真线格式：stratix_field 描述逐行含 filter 字段表（每个键 + 枚举 + 示例），枚举与 core 词表逐字相等', async () => {
    const tools = await listTools(makeMainFaceServer(makeHost(ctx.get())));
    const field = tools.find((tool) => tool.name === 'stratix_field');
    if (!field) throw new Error('tools/list 缺 stratix_field');
    expect(field.description).toContain('filter 字段表（filters 的每个键、类型与枚举取值 —— 从本工具 inputSchema 派生）：');
    expect(field.description).toContain('- filters.domains（array<string>）：要哪几段。缺省 = 既有四段（units/missions/tasks/characters）；notices（拒因/事件通知，只含未过期项）要显式指定。｜枚举：units / missions / tasks / characters / notices');
    // 广播面经方言层统一驼峰（嵌套 schema 键递归驼峰化 + 描述词表改写）⇒ 字段表里看到的是调用方真正要传的拼写。
    expect(field.description).toContain('- filters.unitStatus（array<string>）：只看这些忙闲状态的单位。｜枚举：idle / busy / offline / error');
    expect(field.description).toContain(`｜枚举：${MISSION_PHASES.join(' / ')}`);
    expect(field.description).toContain(`｜枚举：${TASK_STATES.join(' / ')}`);
    expect(field.description).toContain('- filters.characterIds（array<string>）：只看这些角色。');
    expect(field.description).toMatch(/示例：\{"filters":\{[^\n]*"domains":\["units"\]/);
    // 单一源：广播 schema 里的 enum 与描述里写的逐字相等（描述是从 schema 派生的，不是另一份手抄）。
    const filters = (field.inputSchema['properties'] as Structured)['filters'] as { properties: Record<string, { items?: { enum?: readonly string[] } }> };
    expect(filters.properties['domains']?.items?.enum).toEqual(['units', 'missions', 'tasks', 'characters', 'notices']);
    expect(filters.properties['missionPhase']?.items?.enum).toEqual([...MISSION_PHASES]);
    expect(filters.properties['taskStatus']?.items?.enum).toEqual([...TASK_STATES]);
    // 旧面工具自己的描述一字不动（增强只发生在域面正文）。
    const registry = buildToolRegistry([...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS]);
    expect(registry.getTool('stratix_world_snapshot')?.description).not.toContain('filter 字段表');
    expect(worldSnapshotTool.description).not.toContain('filter 字段表');
  });
});

/* ══════════════════════════ 组 5：mission.resume + halt 超时策略（S3 T4 已收口；入口见 s3-t4-wiring） ══════════════════════════ */

describe('S3 T2 组 5 · mission.resume / halt 级联：S3 T4 已收口、task_1798491435656_7 补齐 suspend 入口（本文件只留枚举与旧 halt 语义核对）', () => {
  const ctx = useContext([makeMission('mission_h', 'running')]);

  it('stratix_mission 的 action 枚举收了 resume（S3 T4 落地：可逆挂起 suspend → halted + 配对恢复）；core 编组八相含 halted；现役 halt 仍是 cancel 留墓碑', async () => {
    const tools = await listTools(makeMainFaceServer(makeHost(ctx.get())));
    const mission = tools.find((tool) => tool.name === 'stratix_mission');
    const action = ((mission?.inputSchema['properties'] as Structured)['action'] as { enum: readonly string[] }).enum;
    expect(action).toContain('resume');
    expect(action).toContain('events');
    expect(action).toContain('halt');
    expect(MISSION_PHASES).toContain('halted');
    expect(MISSION_PHASES).toEqual(['draft', 'pending', 'confirmed', 'running', 'halted', 'awaiting_review', 'done', 'cancelled']);
    // resume 已有真实写面：非 halted 的编组回 illegal_transition（不再是 invalid_arguments 的缺席钉）。
    const result = await callDomain(makeMainFaceServer(makeHost(ctx.get())), 'stratix_mission', 'resume', { mission_id: 'mission_h' });
    expect(result.isError).toBe(true);
    // v3 信封出口：域工具失败投影成顶层 code（invalid_transition）。
    expect(String(structuredOf(result)['code'])).toBe('invalid_transition');
    // 现役 halt（旧面语义不动）：running → cancelled 留墓碑；名下在跑任务**不**级联（§2.1 级联表 halt 行「interrupt→held」今天 core 做不到）。
    const halted = await callDomain(makeMainFaceServer(makeHost(ctx.get())), 'stratix_mission', 'halt', { missionId: 'mission_h', reason: '核对现役语义' });
    expect(dataOf(halted)).toMatchObject({ phase: 'cancelled', halted: true });
  });

  it('§2.1 级联语义表逐行对照 core 实况（S3 T4 起可逆挂起的级联已落地：suspend 级联 hold；旧 halt 取消链仍不级联）—— 任务六态无 held；pending 冻结不派无实现', async () => {
    const { applyTaskAction } = await import('@stratix-rts/task-engine');
    expect(TASK_STATES).toEqual(['queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled']);
    // 「在跑 task → held」已落地：hold 动作进状态机 —— status 原值不动 + hold 留痕（编排词，不是第七相位）。
    const held = applyTaskAction(makeTask({ status: 'running' }), { type: 'hold', at: T0, reason: '级联核对' });
    expect(held.next.status).toBe('running');
    expect(held.next.hold).toEqual({ heldAt: T0, previousStatus: 'running', reason: '级联核对' });
    // 「pending 冻结不派」：派发路径不读编组相位 —— 旧 halt（取消链）后名下 queued 任务原样在队列里（不连锁、也不冻结）；
    //   可逆挂起的级联由 suspend 写面投 hold（见 s3-t4-wiring 的级联块）。
    const store = ctx.get().store;
    store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_q', status: 'queued', missionId: 'mission_h', startedAt: null, endedAt: null, output: '' })] }));
    await callDomain(makeMainFaceServer(makeHost(ctx.get())), 'stratix_mission', 'halt', { missionId: 'mission_h', reason: '核对冻结语义' });
    expect((store.getState().tasks ?? []).find((task) => task.id === 'task_q')?.status).toBe('queued');
  });
});

/* ══════════════════════════ 组 6：goal.link / goal.get 绑定读回 ══════════════════════════ */

describe('S3 T2 组 6 · goal.link + goal.get 联动读回（真 goal 服务 + 真台账）', () => {
  const GOAL = { text: '把门禁跑绿', version: 1, phase: 'climbing', maxRounds: 5, round: 1, bestScore: null };
  const ctx = useContext(
    [makeMission('mission_g', 'running')],
    [makeTask({ id: 'task_goal', status: 'running', endedAt: null, output: '', missionId: null, goal: GOAL as unknown as CharacterTask['goal'] })],
  );

  it('link：真 goal 服务核对 goal 存在 → 真编组名册核对存在 → 台账真落一行；幂等重绑不重复记行（already_linked）', async () => {
    const context = ctx.get();
    const server = makeMainFaceServer(makeHost(context));
    const first = await callDomain(server, 'stratix_goal', 'link', { taskId: 'task_goal', missionId: 'mission_g' });
    expect(first.isError).toBeFalsy();
    const v3 = structuredOf(first);
    expect(v3).toMatchObject({ ok: true, taskId: 'task_goal', task_id: 'task_goal', mission_id: 'mission_g', linked: true, already_linked: false, goal_phase: 'climbing', mission_phase: 'running', linked_mission_ids: ['mission_g'] });
    expect(typeof v3['envelope_at']).toBe('string');
    const lines = ledgerLines(context.dataDir, GOAL_LINKS_LEDGER_FILE_NAME);
    expect(lines).toEqual([expect.objectContaining({ kind: 'goal_link', task_id: 'task_goal', mission_id: 'mission_g', by: DRIVER })]);
    const again = await callDomain(server, 'stratix_goal', 'link', { taskId: 'task_goal', missionId: 'mission_g' });
    expect(dataOf(again)).toMatchObject({ linked: true, already_linked: true, at: lines[0]!['at'] });
    expect(ledgerLines(context.dataDir, GOAL_LINKS_LEDGER_FILE_NAME)).toHaveLength(1);
  });

  it('goal.get 经增强件读回 linked_mission_ids / linked_missions（旧面快照键全保留）；没绑过的任务 = 空数组', async () => {
    const context = ctx.get();
    context.store.setState((state) => ({
      ...state,
      tasks: [...(state.tasks ?? []), makeTask({ id: 'task_goal_unbound', status: 'running', endedAt: null, output: '', missionId: null, goal: GOAL as unknown as CharacterTask['goal'] })],
    }));
    const server = makeMainFaceServer(makeHost(context));
    await callDomain(server, 'stratix_goal', 'link', { taskId: 'task_goal', missionId: 'mission_g' });
    const bound = dataOf(await callDomain(server, 'stratix_goal', 'get', { taskId: 'task_goal' }));
    expect(bound).toMatchObject({
      task_id: 'task_goal',
      goal: { text: '把门禁跑绿', phase: 'climbing', version: 1 },
      linked_mission_ids: ['mission_g'],
      linked_missions: [{ mission_id: 'mission_g', phase: 'running', title: '编组-mission_g' }],
    });
    expect('trail_tail' in bound).toBe(true);
    const unbound = dataOf(await callDomain(server, 'stratix_goal', 'get', { taskId: 'task_goal_unbound' }));
    expect(unbound).toMatchObject({ linked_mission_ids: [], linked_missions: [] });
    // goal 域枚举：link 进、close 不进（不立假相位）。
    const tools = await listTools(server);
    const action = (((tools.find((tool) => tool.name === 'stratix_goal')?.inputSchema['properties'] as Structured)['action']) as { enum: readonly string[] }).enum;
    // task_1798493815034_10（发版验收缺口 B）：attach 进枚举（挂 goal 的工具面入口）—— T2 时点后的既有钉同步。
    expect(action).toEqual(['propose', 'advance', 'get', 'link', 'close', 'attach']);
  });

  it('拒收面：goal 不在任务上 → goal_not_found；编组不在册 → mission_not_found；无落盘目录 → internal_error 且不绑（零台账行）', async () => {
    const context = ctx.get();
    context.store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), makeTask({ id: 'task_nogoal', status: 'failed', missionId: null })] }));
    const server = makeMainFaceServer(makeHost(context));
    const noGoal = await callDomain(server, 'stratix_goal', 'link', { taskId: 'task_nogoal', missionId: 'mission_g' });
    expect(noGoal.isError).toBe(true);
    expect(structuredOf(noGoal)).toMatchObject({ ok: false, code: 'not_found', envelope_at: expect.any(String) });
    const noMission = await callDomain(server, 'stratix_goal', 'link', { taskId: 'task_goal', missionId: 'mission_ghost' });
    expect(noMission.isError).toBe(true);
    expect(structuredOf(noMission)).toMatchObject({ ok: false, code: 'not_found' });
    expect((structuredOf(noMission)['message'] as string)).toContain('mission_ghost');
    const noDir = await callDomain(makeMainFaceServer(makeHost(context, { dataDir: undefined })), 'stratix_goal', 'link', { taskId: 'task_goal', missionId: 'mission_g' });
    expect(noDir.isError).toBe(true);
    expect(((structuredOf(noDir)['error'] as { code: string }).code)).toBe('internal_error');
    expect(ledgerLines(context.dataDir, GOAL_LINKS_LEDGER_FILE_NAME)).toEqual([]);
  });
});

/* ══════════════════════════ 组 6：pipeline query 阶段归属 + advance dryRun / blockedBy ══════════════════════════ */

describe('S3 T2 组 6 · pipeline.query 阶段任务归属（真 mission manager 管线注册表 + 真世界态）', () => {
  const ctx = useContext(
    [
      makeMission('mission_run', 'running'),
      makeMission('mission_pend', 'pending'),
      makeMission('mission_done', 'done'),
    ],
    [
      makeTask({ id: 'task_run_1', status: 'running', missionId: 'mission_run', endedAt: null, output: '' }),
      makeTask({ id: 'task_run_2', status: 'failed', missionId: 'mission_run' }),
      makeTask({ id: 'task_run_3', status: 'completed', missionId: 'mission_run', output: '交付完成' }),
    ],
  );

  it('单条详情：每段带 mission_phase / task_ids / failed_task_ids / ready_to_advance / blockers（在办 + 失败），归属按 task.missionId', async () => {
    const host = makeHost(ctx.get());
    host.missionPipelines!.createPipeline({ missionIds: ['mission_run', 'mission_pend', 'mission_done'], title: '北门' });
    const pipelineId = host.missionPipelines!.listPipelines()[0]!.id;
    const result = await callDomain(makeMainFaceServer(host), 'stratix_pipeline', 'query', { pipelineId });
    expect(result.isError).toBeFalsy();
    const pipeline = dataOf(result)['pipeline'] as Structured;
    expect(pipeline['id']).toBe(pipelineId);
    expect(pipeline['title']).toBe('北门');
    const segments = pipeline['segments'] as Structured[];
    expect(segments).toHaveLength(3);
    expect(segments[0]).toMatchObject({
      mission_id: 'mission_run', status: 'pending', mission_phase: 'running',
      task_ids: ['task_run_1', 'task_run_2', 'task_run_3'], failed_task_ids: ['task_run_2'], ready_to_advance: false,
    });
    expect((segments[0]!['blockers'] as Structured[]).map((item) => item['task_id'])).toEqual(['task_run_1', 'task_run_2']);
    expect(segments[1]).toMatchObject({ mission_id: 'mission_pend', status: 'pending', mission_phase: 'pending', task_ids: [], failed_task_ids: [], ready_to_advance: false, blockers: [] });
    // done 段：编组已 done ⇒ ready_to_advance；名下没有挂载任务也照判（段收尾的唯一判据 = 编组 done）。
    expect(segments[2]).toMatchObject({ mission_id: 'mission_done', status: 'pending', mission_phase: 'done', ready_to_advance: true, blockers: [] });
  });

  it('清单模式（不带 pipelineId）同样带阶段事实；旧面两个键原样保留；纯只读（世界态 / 管线注册表一字不动）', async () => {
    const host = makeHost(ctx.get());
    host.missionPipelines!.createPipeline({ missionIds: ['mission_run'] });
    const beforeStore = JSON.stringify(ctx.get().store.getState().missions);
    const beforePipelines = JSON.stringify(host.missionPipelines!.listPipelines());
    const result = await callDomain(makeMainFaceServer(host), 'stratix_pipeline', 'query', {});
    const data = dataOf(result);
    expect(data['total']).toBe(1);
    expect((data['pipelines'] as Structured[])[0]).toMatchObject({
      segments: [{ mission_id: 'mission_run', status: 'pending', mission_phase: 'running', task_ids: ['task_run_1', 'task_run_2', 'task_run_3'] }],
    });
    expect(JSON.stringify(ctx.get().store.getState().missions)).toBe(beforeStore);
    expect(JSON.stringify(host.missionPipelines!.listPipelines())).toBe(beforePipelines);
    // 管线不存在：旧面同一个码同一句；域面（v3）投影成 not_found（映射表内），旧面工具直调字节不变。
    const ghost = await callDomain(makeMainFaceServer(host), 'stratix_pipeline', 'query', { pipelineId: 'pipe_ghost' });
    expect(ghost.isError).toBe(true);
    const ghostV3 = structuredOf(ghost);
    expect(ghostV3).toMatchObject({ ok: false, code: 'not_found' });
    expect((ghostV3['message'] as string)).toContain('pipe_ghost');
    // 金丝雀：旧面 stratix_pipeline_query 直调（非域工具 ⇒ 无 v3 信封）—— legacy error 四元组逐键不动。
    const legacyGhost = await callServer(makeMainFaceServer(host), 'stratix_pipeline_query', { pipeline_id: 'pipe_ghost' });
    expect(structuredOf(legacyGhost)).toMatchObject({ ok: false, error: { code: 'pipeline_not_found' } });
  });
});

describe('S3 T2 组 6 · pipeline.advance dryRun + blockedBy（真闸：依赖门 / 在制上限读口）', () => {
  const ctx = useContext(
    [
      makeMission('mission_first', 'pending'),
      makeMission('mission_dep', 'pending'),
      makeMission('mission_gated', 'pending', { dependsOn: ['mission_dep'] } as Partial<MissionView>),
    ],
    [],
    0, // 在制上限 0：confirm 一律被在制闸拒（真闸在 manager.decideMission，读口经构造参数喂进去）
  );

  function buildPipeline(host: McpHost, missionIds: readonly string[]): string {
    const outcome = host.missionPipelines!.createPipeline({ missionIds });
    if (!outcome.ok) throw new Error(`建管线被拒：${outcome.issues.join('；')}`);
    return outcome.pipeline.id;
  }

  it('dryRun=true：纯归约预览（would_activate / stalled），零写入 —— 管线注册表 / 世界态 / 检查点逐项不变', async () => {
    const context = ctx.get();
    const host = makeHost(context);
    const pipelineId = buildPipeline(host, ['mission_first']);
    const beforePipelines = JSON.stringify(host.missionPipelines!.listPipelines());
    const beforeMissions = JSON.stringify(context.store.getState().missions);
    const result = await callDomain(makeMainFaceServer(host), 'stratix_pipeline', 'advance', { pipelineId, dryRun: true });
    expect(result.isError).toBeFalsy();
    const data = dataOf(result);
    expect(data).toMatchObject({
      dry_run: true, stalled: false, would_activate: ['mission_first'], would_finish: [], activated: [],
      // 依赖满足 + 在制上限 0 ⇒ 唯一的闸是 wip_full（count / limit / occupants 带齐，下一步处置有据）。
      blocked_by: [{ reason: 'wip_full', mission_id: 'mission_first', count: 0, limit: 0, occupants: [] }],
    });
    expect((data['pipeline'] as Structured)['segments']).toEqual([expect.objectContaining({ mission_id: 'mission_first', status: 'active', mission_phase: 'pending' })]);
    expect(JSON.stringify(host.missionPipelines!.listPipelines())).toBe(beforePipelines);
    expect(JSON.stringify(context.store.getState().missions)).toBe(beforeMissions);
    expect((context.store.getState().missions ?? []).find((mission) => mission.id === 'mission_first')?.phase).toBe('pending');
  });

  it('dryRun 依赖门：段挂的编组 dependsOn 未满足 ⇒ blocked_by 带 dependency_unmet + missing_dependency_ids（与 core confirm 守门同一份判据）', async () => {
    const host = makeHost(ctx.get());
    const pipelineId = buildPipeline(host, ['mission_gated']);
    const data = dataOf(await callDomain(makeMainFaceServer(host), 'stratix_pipeline', 'advance', { pipelineId, dryRun: true }));
    expect(data['blocked_by']).toEqual([
      { reason: 'dependency_unmet', mission_id: 'mission_gated', missing_dependency_ids: ['mission_dep'] },
      expect.objectContaining({ reason: 'wip_full', mission_id: 'mission_gated' }),
    ]);
  });

  it('真推被闸挡：段对齐 active（推进落地，ok=true）、编组仍 pending、blocked_by 从实际结局反推 wip_full；名额放开后再推 ⇒ activated', async () => {
    const context = ctx.get();
    const host = makeHost(context);
    const pipelineId = buildPipeline(host, ['mission_first']);
    const blocked = await callDomain(makeMainFaceServer(host), 'stratix_pipeline', 'advance', { pipelineId });
    expect(blocked.isError).toBeFalsy();
    const data = dataOf(blocked);
    expect(data).toMatchObject({ dry_run: false, activated: [], blocked_by: [{ reason: 'wip_full', mission_id: 'mission_first', limit: 0 }] });
    expect((data['pipeline'] as Structured)['segments']).toEqual([expect.objectContaining({ mission_id: 'mission_first', status: 'active' })]);
    expect((context.store.getState().missions ?? []).find((mission) => mission.id === 'mission_first')?.phase).toBe('pending');
    expect(data['stalled']).toBe(false);
    // 名额放开（同一个读口、同一个 manager）：再推一次 ⇒ 这次 confirm 真过了（pending → running），拒因清空。
    context.wipLimit = 5;
    const activated = dataOf(await callDomain(makeMainFaceServer(host), 'stratix_pipeline', 'advance', { pipelineId }));
    expect(activated).toMatchObject({ dry_run: false, activated: ['mission_first'], blocked_by: [] });
    expect((context.store.getState().missions ?? []).find((mission) => mission.id === 'mission_first')?.phase).toBe('running');
  });

  it('真推依赖门：被拒后 blocked_by 只剩真正的闸（dependency_unmet），不把段内失败任务当 confirm 拒因；pipeline_not_found 字节不变', async () => {
    const context = ctx.get();
    context.wipLimit = 5;
    context.store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_gated_failed', status: 'failed', missionId: 'mission_gated' })] }));
    const host = makeHost(context);
    const pipelineId = buildPipeline(host, ['mission_gated']);
    const data = dataOf(await callDomain(makeMainFaceServer(host), 'stratix_pipeline', 'advance', { pipelineId }));
    expect(data['activated']).toEqual([]);
    expect(data['blocked_by']).toEqual([{ reason: 'dependency_unmet', mission_id: 'mission_gated', missing_dependency_ids: ['mission_dep'] }]);
    // 段内失败任务留在 stages 的 blockers / failed_task_ids 里（处置路径：retry / reopen 失败单）。
    expect(((data['pipeline'] as Structured)['segments'] as Structured[])[0]).toMatchObject({ failed_task_ids: ['task_gated_failed'] });
    const ghost = await callDomain(makeMainFaceServer(host), 'stratix_pipeline', 'advance', { pipelineId: 'pipe_ghost', dryRun: true });
    expect(ghost.isError).toBe(true);
    // pipeline_not_found 在 v3 映射表内 ⇒ 域面投影 not_found；message 保留旧面原文。
    const ghostV3 = structuredOf(ghost);
    expect(ghostV3).toMatchObject({ ok: false, code: 'not_found' });
    expect((ghostV3['message'] as string)).toContain('pipe_ghost');
  });
});

/* ══════════════════════════ 组 7：task.retry（WIP 原子承接） ══════════════════════════ */

describe('S3 T2 组 7 · task.retry：真 core store 读旧单 → 合同重建 → 旧面派单 handler → 真台账', () => {
  const ctx = useContext([], [makeTask()]);

  /** 旧面派单 handler 替身：记下入参 / 宿主，回一张成功单（旧面门禁由 task.test.ts 等既有套件钉）。 */
  function spyAssign(newTaskId = 'task_retry_new'): { captured: Array<{ args: Readonly<Record<string, unknown>>; host: McpHost }> } {
    const captured: Array<{ args: Readonly<Record<string, unknown>>; host: McpHost }> = [];
    jest.spyOn(taskAssignTool, 'handler').mockImplementation(async (args, host) => {
      captured.push({ args, host });
      return toToolResult({ ok: true, data: { task_id: newTaskId, status: 'assigned', character: { id: args['character'], name: 'Kimi', agentKind: 'kimi' }, driver: host.defaultDriver, workspace: { baseRef: 'wip-sha' } } });
    });
    return { captured };
  }

  it('缺省 carryWip：派单入参带 continueFromTaskId、合同字段从旧单重建（写范围 / 验收 / 禁改 / 编组 / 超时 / 附加可写仓）、不带 baseRef；台账真落一行；v3 桥接新任务号', async () => {
    const context = ctx.get();
    const { captured } = spyAssign();
    try {
      const result = await callDomain(makeMainFaceServer(makeHost(context)), 'stratix_task', 'retry', { fromTaskId: 'task_s3_t2', extraBrief: '补一条端到端用例' });
      expect(result.isError).toBeFalsy();
      expect(captured).toHaveLength(1);
      expect(captured[0]!.args).toMatchObject({
        character: 'ch_kimi',
        prompt: '# 原任务\n把北门的部署摸清\n\n【重试追加要求】\n补一条端到端用例',
        continueFromTaskId: 'task_s3_t2',
        mission_id: 'mission_a',
        timeout_ms: 600_000,
        allowedPaths: DELIVERY.allowedPaths,
        forbiddenPaths: DELIVERY.forbiddenPaths,
        verificationCommands: DELIVERY.verificationCommands,
        allowEmptyDelivery: true,
        workspace: { extraRwPaths: ['/home/x/world'] },
      });
      expect('baseRef' in (captured[0]!.args['workspace'] as Structured)).toBe(false);
      expect(captured[0]!.host.defaultDriver).toBe(DRIVER);
      const v3 = structuredOf(result);
      expect(v3).toMatchObject({
        ok: true, taskId: 'task_retry_new', state: 'assigned',
        from_task_id: 'task_s3_t2', from_status: 'failed', carry_wip: true, extra_brief: '补一条端到端用例', retried_by: DRIVER, mission_id: 'mission_a',
      });
      expect(ledgerLines(context.dataDir, TASK_RETRY_LEDGER_FILE_NAME)).toEqual([
        expect.objectContaining({ kind: 'task_retry', from_task_id: 'task_s3_t2', task_id: 'task_retry_new', from_status: 'failed', carry_wip: true, extra_brief: '补一条端到端用例', by: DRIVER }),
      ]);
      // 旧单原样留在终态（retry 是换代承接，不是原位复活）。
      expect((context.store.getState().tasks ?? []).find((task) => task.id === 'task_s3_t2')?.status).toBe('failed');
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('carryWip=false + 换承接人 + 指定 driverName：不带 continueFromTaskId、character 用新的、身份换进宿主；cancelled 也可承接', async () => {
    const context = ctx.get();
    context.store.setState((state) => ({ ...state, tasks: [makeTask({ id: 'task_s3_cancel', status: 'cancelled', output: '父会话不要了' })] }));
    const { captured } = spyAssign('task_retry_fresh');
    try {
      const result = await callDomain(makeMainFaceServer(makeHost(context)), 'stratix_task', 'retry', { fromTaskId: 'task_s3_cancel', characterId: 'ch_other', driverName: 'external:other', carryWip: false });
      expect(result.isError).toBeFalsy();
      expect('continueFromTaskId' in captured[0]!.args).toBe(false);
      expect(captured[0]!.args['character']).toBe('ch_other');
      expect(captured[0]!.args['prompt']).toBe('# 原任务\n把北门的部署摸清');
      expect(captured[0]!.host.defaultDriver).toBe('external:other');
      expect(dataOf(result)).toMatchObject({ carry_wip: false, from_status: 'cancelled', character_id: 'ch_other', driver_name: 'external:other' });
      expect(ledgerLines(context.dataDir, TASK_RETRY_LEDGER_FILE_NAME)[0]).toMatchObject({ from_task_id: 'task_s3_cancel', task_id: 'task_retry_fresh', carry_wip: false, extra_brief: '' });
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('原子性：旧面派单被拒 ⇒ 错误原样透传、台账零行、世界态不动（不留「账记了、单没建」）', async () => {
    const context = ctx.get();
    const spy = jest.spyOn(taskAssignTool, 'handler').mockImplementation(async () => {
      throw new (toToolErrorClass())('driver_not_active', 'driver 不是活跃驱动者', { retryable: false });
    });
    try {
      const result = await callDomain(makeMainFaceServer(makeHost(context)), 'stratix_task', 'retry', { fromTaskId: 'task_s3_t2', driverName: 'external:someone-else' });
      expect(result.isError).toBe(true);
      expect(structuredOf(result)).toMatchObject({ ok: false, code: 'precondition', envelope_at: expect.any(String) });
      expect(ledgerLines(context.dataDir, TASK_RETRY_LEDGER_FILE_NAME)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('闸（真 handler，不替身）：未知 id → not_found；running / completed → invalid_transition；没有工作区合同 → invalid_arguments；无落盘目录 → internal_error 且不派单', async () => {
    const context = ctx.get();
    context.store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        makeTask({ id: 'task_running', status: 'running', endedAt: null, output: '' }),
        makeTask({ id: 'task_completed', status: 'completed', output: '交付完成' }),
        makeTask({ id: 'task_nocontract', status: 'failed', workspace: undefined }),
      ],
    }));
    const server = makeMainFaceServer(makeHost(context));
    const notFound = await callDomain(server, 'stratix_task', 'retry', { fromTaskId: 'task_ghost' });
    expect(notFound.isError).toBe(true);
    expect(structuredOf(notFound)).toEqual({ ok: false, code: 'not_found', message: expect.stringContaining('task_ghost'), envelope_at: expect.any(String) });
    for (const [taskId, status] of [['task_running', 'running'], ['task_completed', 'completed']] as const) {
      const rejected = await callDomain(server, 'stratix_task', 'retry', { fromTaskId: taskId });
      expect(rejected.isError).toBe(true);
      expect(structuredOf(rejected)).toMatchObject({ ok: false, code: 'invalid_transition' });
      expect((structuredOf(rejected)['message'] as string)).toContain(status);
    }
    const noContract = await callDomain(server, 'stratix_task', 'retry', { fromTaskId: 'task_nocontract' });
    expect(noContract.isError).toBe(true);
    expect((structuredOf(noContract)['error'] as { code: string }).code).toBe('invalid_arguments');
    const noDir = await callDomain(makeMainFaceServer(makeHost(context, { dataDir: undefined })), 'stratix_task', 'retry', { fromTaskId: 'task_s3_t2' });
    expect(noDir.isError).toBe(true);
    expect(((structuredOf(noDir)['error'] as { code: string }).code)).toBe('internal_error');
    expect(ledgerLines(context.dataDir, TASK_RETRY_LEDGER_FILE_NAME)).toEqual([]);
  });
});

/* ══════════════════════════ 组 7：task.log（进度读面） ══════════════════════════ */

describe('S3 T2 组 7 · task.log：四个来源归并（真检查点台账 / 进度台账 / 重试台账 / 会话事件读口）+ 游标续读', () => {
  const ctx = useContext([], [makeTask({ id: 'task_log', status: 'running', endedAt: null, output: '' })]);

  /** 会话读口替身：task_run 会话 refId = taskId；三个事件（seq 1..3）。 */
  function sessionReader(taskId: string): McpHost['readSessions'] {
    const events = [
      { sessionId: 'sess_1', seq: 1, type: 'created', payload: { kind: 'task_run' }, createdAt: T0 + 5 },
      { sessionId: 'sess_1', seq: 2, type: 'session_tail', payload: { executor: 'openclaw', executorSessionRef: 'x', tail: '已读完 task-s3-t2.ts，开始写接线测试', tailCount: 1, sourceTime: T0 + 50, truncated: false }, createdAt: T0 + 50 },
      { sessionId: 'sess_1', seq: 3, type: 'output_tail', payload: { text: 'PASS src/stratix-gateway/mcp/__tests__/s3-t2-wiring.test.ts' }, createdAt: T0 + 90 },
    ];
    return {
      readSessions: () => ({ items: [{ id: 'sess_1', refId: taskId, kind: 'task_run' }], total: 1 }),
      readSession: () => null,
      readSessionEvents: (_sessionId: string, options: { limit: number }) => events.slice(-options.limit),
      findSessionByRefId: (refId: string) => (refId === taskId ? { id: 'sess_1', refId, kind: 'task_run' } : null),
    } as unknown as McpHost['readSessions'];
  }

  async function seed(context: Context): Promise<number> {
    // 来源 ①：真检查点（经 stratix_task checkpoint 真写 T1 台账）。
    const checkpoint = await callDomain(makeMainFaceServer(makeHost(context)), 'stratix_task', 'checkpoint', { taskId: 'task_log', note: '门禁 A 已过' });
    expect(dataOf(checkpoint)['checkpoint_id']).toEqual(expect.any(String));
    // 来源 ②：进度台账（S4 `stratix progress` 的写入口，这里直接调台账件）。
    await appendTaskProgress(context.dataDir, { kind: 'task_progress', progress_id: 'progress_1', task_id: 'task_log', at: T0 + 10, text: '读完源码', percent: 20 });
    await appendTaskProgress(context.dataDir, { kind: 'task_progress', progress_id: 'progress_2', task_id: 'task_log', at: T0 + 60, text: '写测试中', wip_commit: 'abc123', blocked: true });
    // 来源 ③：重试台账（这条任务是承接单）。
    fs.writeFileSync(path.join(context.dataDir, TASK_RETRY_LEDGER_FILE_NAME), `${JSON.stringify({ kind: 'task_retry', from_task_id: 'task_old', task_id: 'task_log', from_status: 'failed', carry_wip: true, extra_brief: '', by: DRIVER, at: T0 + 2 })}\n`);
    const checkpointAt = ledgerLines(context.dataDir, TASK_CHECKPOINT_LEDGER_FILE_NAME)[0]!['at'] as number;
    return checkpointAt;
  }

  it('归并时间线：四个来源按时刻升序、counts 各自计数、文本投影不编造；tail 截断标 truncated；next_since 游标续读只回更新的', async () => {
    const context = ctx.get();
    const checkpointAt = await seed(context);
    const host = makeHost(context, { readSessions: sessionReader('task_log') });
    const server = makeMainFaceServer(host);
    const full = await callDomain(server, 'stratix_task', 'log', { taskId: 'task_log' });
    expect(full.isError).toBeFalsy();
    const v3 = structuredOf(full);
    expect(v3).toMatchObject({ ok: true, taskId: 'task_log', state: 'running' });
    const data = dataOf(full);
    expect(data).toMatchObject({
      task_id: 'task_log', status: 'running', session_id: 'sess_1',
      counts: { progress: 2, checkpoints: 1, retries: 1, session: 3 },
      matched: 7, returned: 7, truncated: false,
    });
    const entries = data['entries'] as Structured[];
    // 归并升序：retry(T0+2) → created(T0+5) → progress(T0+10) → session_tail(T0+50) → progress(T0+60) → output_tail(T0+90) → checkpoint（真钟，最晚）。
    expect(entries.map((entry) => entry['kind'])).toEqual(['retry', 'session:created', 'progress', 'session:session_tail', 'progress', 'session:output_tail', 'checkpoint']);
    expect(entries[0]).toMatchObject({ kind: 'retry', from_task_id: 'task_old', carry_wip: true, text: '承接自 task_old（failed，带 WIP）' });
    expect(entries[2]).toMatchObject({ kind: 'progress', text: '读完源码', percent: 20, progress_id: 'progress_1' });
    expect(entries[3]).toMatchObject({ kind: 'session:session_tail', seq: 2, text: '已读完 task-s3-t2.ts，开始写接线测试' });
    expect(entries[6]).toMatchObject({ kind: 'checkpoint', text: '门禁 A 已过', by: DRIVER });
    expect(entries[6]!['at']).toBe(checkpointAt);
    expect(entries[4]).toMatchObject({ kind: 'progress', text: '写测试中', wip_commit: 'abc123', blocked: true });
    expect(data['next_since']).toBe(checkpointAt);
    // tail 截断：只取最后 2 条（output_tail + checkpoint），truncated 如实。
    const tail = dataOf(await callDomain(server, 'stratix_task', 'log', { taskId: 'task_log', tail: 2 }));
    expect(tail).toMatchObject({ matched: 7, returned: 2, truncated: true, next_since: checkpointAt });
    expect((tail['entries'] as Structured[]).map((entry) => entry['kind'])).toEqual(['session:output_tail', 'checkpoint']);
    // 游标续读：since = created(T0+5) ⇒ 只回严格大于它的 5 条；next_since 推进到最晚一条。
    const paged = dataOf(await callDomain(server, 'stratix_task', 'log', { taskId: 'task_log', since: T0 + 5 }));
    expect(paged).toMatchObject({ matched: 5, returned: 5, truncated: false, next_since: checkpointAt });
    expect((paged['entries'] as Structured[]).map((entry) => entry['kind'])).toEqual(['progress', 'session:session_tail', 'progress', 'session:output_tail', 'checkpoint']);
    // poll 回显在默认 compact 面被投影丢掉（COMPACT_DROPPED_KEYS）—— 它是 debug 面的事。
    expect('poll' in paged).toBe(false);
  });

  it('没有会话 / 没有落盘目录 / 没有记录：各段计数 0、entries 空、next_since null（不编造）；未知任务 → not_found；tail 越界 → invalid_arguments', async () => {
    const context = ctx.get();
    context.store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), makeTask({ id: 'task_quiet', status: 'queued', startedAt: null, endedAt: null, output: '' })] }));
    const server = makeMainFaceServer(makeHost(context));
    const quiet = dataOf(await callDomain(server, 'stratix_task', 'log', { taskId: 'task_quiet' }));
    expect(quiet).toMatchObject({ counts: { progress: 0, checkpoints: 0, retries: 0, session: 0 }, entries: [], matched: 0, returned: 0, truncated: false });
    // compact 投影丢 null 值键：没有会话 / 没有游标 ⇒ 这两个键整个缺席（不是空壳）。
    expect('session_id' in quiet).toBe(false);
    expect('next_since' in quiet).toBe(false);
    const noDir = dataOf(await callDomain(makeMainFaceServer(makeHost(context, { dataDir: undefined, readSessions: sessionReader('task_log') })), 'stratix_task', 'log', { taskId: 'task_log' }));
    expect(noDir['counts']).toEqual({ progress: 0, checkpoints: 0, retries: 0, session: 3 });
    expect((noDir['entries'] as Structured[]).map((entry) => entry['kind'])).toEqual(['session:created', 'session:session_tail', 'session:output_tail']);
    expect(noDir['next_since']).toBe(T0 + 90);
    const ghost = await callDomain(server, 'stratix_task', 'log', { taskId: 'task_ghost' });
    expect(ghost.isError).toBe(true);
    expect(structuredOf(ghost)).toEqual({ ok: false, code: 'not_found', message: expect.stringContaining('task_ghost'), envelope_at: expect.any(String) });
    const badTail = await callDomain(server, 'stratix_task', 'log', { taskId: 'task_quiet', tail: 0 });
    expect(badTail.isError).toBe(true);
    expect(((structuredOf(badTail)['error'] as { code: string }).code)).toBe('invalid_arguments');
  });
});

/* ────────────────────────── 小工具 ────────────────────────── */

/** 延迟取 McpToolError 类（避免在文件顶部多一个只在此处用的 import 行）。 */
function toToolErrorClass(): typeof import('../envelope').McpToolError {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return (require('../envelope') as typeof import('../envelope')).McpToolError;
}
