/**
 * 文件职责：S2a 域工具化第一批（task_1798433676158_24）的守卫测试 —— 四域工具
 *   `stratix_mission` / `stratix_task` / `stratix_pipeline` / `stratix_goal` 的：
 *   ① 可见面（主面 / 副驾面 tools/list 看得见四域工具，worker 面看不见）；
 *   ② action 清单与 docs/design/mcp-surface-final-spec.md §2.2 的对齐口径（逐 action 钉死）；
 *   ③ 域级 schema 是各 action 入参的**并集**（旧面每个参数在域面都有键，必填只剩 action）；
 *   ④ 描述即文档（逐 action 一段 + 每个参数的说明点名用它的 action 与必填性）；
 *   ⑤ 新旧等价对账：映射表抽样端到端用例，旧面（逐动作工具）与域面（action 分发）两侧各跑一遍，
 *      JSON-RPC 回执**逐字节一致**（读面 / 拒收面共用一个宿主；写面用孪生宿主 + 固定时钟）；
 *   ⑥ 作用域令牌调域工具按越界拒收（域工具不进 worker 白名单）；
 *   ⑦ v3 信封的具名主键按本次 action 桥接（mission.create → missionId）。
 * 输入：真实 core（createStore + createMissionManager）+ 任务结果口 / goal 口的窄桩。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不改旧面工具 —— 本文件只读它们；旧面行为由各自既有套件钉住；
 *   2. 不手抄映射表 —— 路由从 tools/domain.ts 的 DOMAIN_ROUTES_BY_TOOL 取（与运行期同一份）；
 *   3. 不拿「都返回 ok」冒充等价 —— 比的是整帧 JSON-RPC 回执的字符串。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask, CharacterView, MissionView, UnitView } from '../../../core/types';
import { resolveV3DomainAction } from '../envelope-v3';
import { createCoreMcpHost } from '../context';
import { createAtlasCopilotMcpServer, ATLAS_COPILOT_MCP_TOOL_NAMES } from '../copilot';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { TASK_SCOPE_WHITELIST } from '../scope-guard';
import { DOMAIN_MCP_TOOLS, DOMAIN_ROUTES_BY_TOOL, S3_NEW_CAPABILITY_ROUTE_TARGETS, domainActionOfCall } from '../tools/domain';
import { EXECUTOR_ONBOARD_MCP_TOOLS } from '../tools/executor-verify';
import { PIPELINE_MCP_TOOLS } from '../tools/pipeline';
import type { JsonRpcResponse, McpHost } from '../types';
import { createWorkerMcpServer } from '../worker';

const CHARACTERS: CharacterView[] = [
  { id: 'ch_kimi', name: 'Kimi', persona: '', level: 7, experience: 0, agentKind: 'kimi' },
];
const UNITS: UnitView[] = [
  { id: 'unit_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 3, characterId: 'ch_kimi' },
];

function makeMission(id: string, phase: MissionView['phase'], title = '摸清北门部署', unitIds: readonly string[] = ['unit_kimi']): MissionView {
  return { id, title, phase, unitIds: [...unitIds], createdAt: 1000 };
}

function makeTask(): CharacterTask {
  return {
    id: 'task_1',
    characterId: 'ch_kimi',
    prompt: '跑个活',
    status: 'running',
    missionId: 'mission_1',
    createdAt: 1,
    startedAt: 1,
  } as unknown as CharacterTask;
}

function makeTaskResults(): NonNullable<McpHost['taskResults']> {
  const envelope = {
    taskId: 'task_1',
    characterId: 'ch_kimi',
    instanceId: null,
    driver: null,
    status: 'running',
    failureCode: null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: { commands: [], passed: 0, failed: 0, skipped: 0 },
    artifacts: { files: [] },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    evaluation: null,
  };
  return {
    get: async (taskId: string) => (taskId === 'task_1' ? envelope : null),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  } as unknown as NonNullable<McpHost['taskResults']>;
}

const GOAL = {
  text: '把门摸清',
  version: 1,
  phase: 'climbing',
  maxRounds: 5,
  round: 1,
  bestScore: null,
};

/** 孪生宿主：两次调用给出**两份**一模一样的宿主（store / 数据目录 / 运行时 / 管线口 / 结果口各自新建）。 */
interface HostBundle {
  readonly host: McpHost;
  readonly dispose: () => void;
}

function makeHostBundle(): HostBundle {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-domain-tools-'));
  const store: CoreStore = createStore({
    characters: CHARACTERS,
    units: UNITS,
    missions: [
      makeMission('mission_1', 'running'),
      makeMission('mission_draft', 'draft', '待指派草稿', []),
      makeMission('mission_pending', 'pending', '待确认的活'),
      makeMission('mission_done', 'done'),
    ],
    tasks: [makeTask()],
  });
  // 真实 core 运行时（命令总线有人消费）：mission 写面经 dispatchCommand → emitCommand → 状态机落库。
  const runtime = createCoreRuntime({ store });
  const stopRuntime = runtime.start();
  const seq = { n: 0 };
  const manager = createMissionManager({ store, createId: (prefix) => `${prefix}_${++seq.n}` });
  const goalService = {
    describeGoal: async (taskId: string) => ({
      ok: true as const,
      taskId,
      goal: GOAL,
      trailTail: [],
      pendingProposals: 0,
      trailFile: undefined,
    }),
    proposeGoal: async (taskId: string) => ({
      ok: false as const,
      code: 'goal_not_climbing' as const,
      message: `任务 ${taskId} 的 goal 不在 climbing`,
      phase: 'converged',
    }),
    advanceGoal: async (taskId: string) => ({
      ok: false as const,
      code: 'goal_evidence_unreadable' as const,
      message: `任务 ${taskId} 的门禁证据读不了`,
      ref: 'gates.json',
    }),
  };
  const host = {
    ...createCoreMcpHost({ store, dataDir, dispatch: emitCommand }),
    missionPipelines: manager,
    taskResults: makeTaskResults(),
    goalService,
  } as unknown as McpHost;
  return {
    host,
    dispose: () => {
      stopRuntime();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** 单宿主（读面 / 拒收面两侧共用：同一份状态，两侧回执必须逐字节一致）。 */
let sharedHost: McpHost;
let sharedDispose: () => void;
/** 旧面 / 域面并存的 server（同一张注册表：旧面与域面各调各的名字）。beforeAll 里装配（host 要先就位）。 */
let sharedServer: McpServer;
beforeAll(() => {
  const shared = makeHostBundle();
  sharedHost = shared.host;
  sharedDispose = shared.dispose;
  sharedServer = createMcpServer({ host: sharedHost, registry: buildToolRegistry(LEGACY_REGISTRY_SPECS) });
});
afterAll(() => {
  sharedDispose();
});

/**
 * 旧面 / 域面并存的注册清单：管线三件 + 执行体上架两件按组合根口径一并注册
 *   （task_1798435694482_36 S2b：stratix_executor 域路由到执行体上架两件，它们不在 DEFAULT_MCP_TOOLS 里）。
 */
const LEGACY_REGISTRY_SPECS = [...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS];

async function callTool(server: McpServer, name: string, args: Record<string, unknown>): Promise<string> {
  const response = (await server.handlePayload({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as JsonRpcResponse;
  return JSON.stringify(response);
}

async function listToolNames(server: McpServer): Promise<string[]> {
  const response = (await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
    result: { tools: Array<{ name: string }> };
  };
  return response.result.tools.map((tool) => tool.name);
}

async function listToolSchemas(server: McpServer): Promise<Array<{ name: string; description: string; inputSchema: Record<string, any> }>> {
  const response = (await server.handlePayload({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as {
    result: { tools: Array<{ name: string; description: string; inputSchema: Record<string, any> }> };
  };
  return response.result.tools;
}

/** S2a 四域（本文件的钉子只盯这四件；S2b 七域见 domain-tools-s2b.test.ts，S2c 七域见 domain-tools-s2c.test.ts）。 */
const S2A_DOMAIN_NAMES = ['stratix_mission', 'stratix_task', 'stratix_pipeline', 'stratix_goal'];
const S2B_DOMAIN_NAMES = [
  'stratix_session', 'stratix_driver', 'stratix_delivery', 'stratix_release',
  'stratix_executor', 'stratix_dispatch', 'stratix_program',
];
const S2C_DOMAIN_NAMES = [
  'stratix_team', 'stratix_context', 'stratix_field', 'stratix_ledger',
  'stratix_governance', 'stratix_vision', 'stratix_label',
];
const DOMAIN_NAMES = [...S2A_DOMAIN_NAMES, ...S2B_DOMAIN_NAMES, ...S2C_DOMAIN_NAMES];
/** S2a 四域的路由切片：本文件的 action 对齐 / 守卫遍历只盯这四域（S2b / S2c 各有详测文件）。 */
const S2A_DOMAIN_ROUTES = Object.fromEntries(
  S2A_DOMAIN_NAMES.map((name) => [name, DOMAIN_ROUTES_BY_TOOL[name]]),
);

/**
 * S3 新增能力 action 路由到**新增 / 增强实现件**（S3_NEW_CAPABILITY_ROUTE_TARGETS）—— 它们不进组合根注册清单
 * （tools/list 工具数不变）。本文件对账「域级 schema = 各 action 入参并集」与「描述逐 action 一段」时，要把这些件
 * 也装进测试本地注册表走同一道方言层（驼峰化后的 schema / 描述才是广播面口径），否则拿原始 snake 件对驼峰件必红。
 * S3 T1：task_checkpoint / reopen / update / get；S3 T2（task_1798466215231_11）：task_assign_s3 / retry / log、
 *   pipeline_query_s3 / advance_s3、goal_get_s3 / link（四域都有，不只在 stratix_task）。
 */
const S3_ROUTE_TARGETS = S2A_DOMAIN_NAMES.flatMap((name) => Object.values(DOMAIN_ROUTES_BY_TOOL[name]))
  .filter((legacy) => S3_NEW_CAPABILITY_ROUTE_TARGETS.has(legacy.name));
const S2A_TEST_REGISTRY_SPECS = [...LEGACY_REGISTRY_SPECS, ...S3_ROUTE_TARGETS];

describe('S2a 域工具 · 可见面（tools/list）', () => {
  it('主面 tools/list 看得见全部域工具，位次在清单末位且既有 88 件（DEFAULT 83 旧面 + 管线 3 + 执行体上架 2）的相对次序不动', async () => {
    const names = await listToolNames(sharedServer);
    const legacyNames = buildToolRegistry(LEGACY_REGISTRY_SPECS.filter((tool) => !DOMAIN_NAMES.includes(tool.name))).listTools().map((tool) => tool.name);
    expect(names.slice(0, legacyNames.length)).toEqual(legacyNames);
    expect(names.slice(legacyNames.length)).toEqual(DOMAIN_NAMES);
    // S2M 合并后：DEFAULT 103 = 83 旧面 + 18 域工具 + S3 T3 escalate get/wait 两件；
    //   组合根另装管线 3 + 执行体上架 2 ⇒ tools/list = 108。
    expect(names).toHaveLength(83 + 5 + 2 + DOMAIN_NAMES.length);
  });

  it('副驾白名单含全部域工具；worker 白名单一件都不含（worker 永不接触编排面域工具）', async () => {
    for (const name of DOMAIN_NAMES) expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain(name);
    const workerNames = await listToolNames(createWorkerMcpServer(sharedHost));
    for (const name of DOMAIN_NAMES) {
      expect(workerNames).not.toContain(name);
      expect(TASK_SCOPE_WHITELIST.map((entry) => entry.name)).not.toContain(name);
    }
    const copilotNames = await listToolNames(createAtlasCopilotMcpServer(sharedHost));
    for (const name of DOMAIN_NAMES) expect(copilotNames).toContain(name);
  });

  it('DEFAULT_MCP_TOOLS 恰好追加二十件（83 → 103：S2a 四件 + S2b 七件 + S2c 七件 + S3 T3 escalate get/wait 两件）；DOMAIN_MCP_TOOLS 与 DOMAIN_ROUTES_BY_TOOL 同名同序', () => {
    expect(DEFAULT_MCP_TOOLS.length).toBe(103);
    expect(DOMAIN_MCP_TOOLS.map((tool) => tool.name)).toEqual([...S2A_DOMAIN_NAMES, ...S2B_DOMAIN_NAMES, ...S2C_DOMAIN_NAMES]);
    expect(Object.keys(DOMAIN_ROUTES_BY_TOOL)).toEqual([...S2A_DOMAIN_NAMES, ...S2B_DOMAIN_NAMES, ...S2C_DOMAIN_NAMES]);
  });
});

describe('S2a 域工具 · action 清单与 §2.2 对齐口径', () => {
  /**
   * §2.2 列出的 action 里，**旧面已有实现**的进本批；新增能力（§6：mission.resume / events、
   * task.verify / hold / dispatch、goal.close、pipeline attach 与 stages[].kind）没有旧实现
   * ⇒ 不进枚举（不造没有实现的 action）。
   * task_1798458602204_9（S3 T1 · §6 必含清单组 3）：task.checkpoint / reopen / update / get 四件有了实现件
   * （tools/task-s3.ts）⇒ 按本注释自己的口径进枚举；它们的路由目标是**新增件**而不是注册在册的旧面工具
   * （S3_NEW_CAPABILITY_ROUTE_TARGETS），「路由到旧面工具」的不变量对这组按「自成的 domain/verb 对得上」对账。
   * task_1798466215231_11（S3 T2 · §6 必含清单组 4–7）：task.retry / log、goal.link 三件新增件 + assign /
   *   pipeline.query / pipeline.advance / goal.get 四件增强件（换位）进枚举；mission.resume+halt 级联、task.hold、
   *   goal.close 的语义裁决面在 core/app（合同外，父会话裁决不扩域）⇒ 本批不交付、不造恒败 action，缺列见 missing 清单。
   * 两个 §2.2 未列、按 §0.4「功能零损失」收编的旧面动作：mission.synthesize（双轨合成）、
   * task.ask_progress（标准问进度）—— 都不是 worker 运行时动词，留在编排面。
   */
  const EXPECTED_ACTIONS: Readonly<Record<string, readonly string[]>> = {
    stratix_mission: [
      'create', 'confirm', 'decompose', 'dualtrack', 'synthesize', 'status', 'update', 'checkpoint',
      'ready', 'complete', 'halt', 'reopen', 'withdraw', 'cancel',
      // S3 T4（task_1798476695694_22 · §6 组 5）：resume / events 进枚举（路由目标 = 新实现件）；
      // task_1798491435656_7（发版验收缺口 A）：suspend 进枚举（独立工具面入口，路由目标 = mission-suspend.ts）。
      'suspend',
      'resume', 'events',
    ],
    stratix_task: [
      'enqueue', 'assign', 'status', 'list', 'result', 'events', 'wait', 'approve', 'reject', 'steer',
      'ask_progress', 'attach_link', 'discard_delivery', 'cancel', 'fail', 'question',
      'checkpoint', 'reopen', 'update', 'get', 'retry', 'log',
      // S3 T3（task_1798470703170_16 · §6 组 9/10）：verify 证据裁决 / dispatch 批量承接派发进枚举
      //   （路由目标 = 新实现件 stratix_task_verify / stratix_task_dispatch；追加在路由表尾，键序同表）。
      'verify', 'dispatch',
      // S3 T4（task_1798476695694_22 · §6 组 7）：hold / resume 进枚举（路由目标 = 新实现件）。
      'hold', 'resume',
    ],
    stratix_pipeline: ['create', 'query', 'advance'],
    // task_1798493815034_10（发版验收缺口 B）：attach 进枚举（路由目标 = 新实现件 stratix_goal_attach；
    //   追加在路由表尾，键序同表）。
    stratix_goal: ['propose', 'advance', 'get', 'link', 'close', 'attach'],
  };
  const SPEC_2_2_ACTIONS: Readonly<Record<string, readonly string[]>> = {
    stratix_mission: [
      'create', 'confirm', 'decompose', 'dualtrack', 'checkpoint', 'update', 'status', 'ready', 'complete',
      'halt', 'resume', 'suspend', 'reopen', 'withdraw', 'cancel', 'events',
    ],
    stratix_task: [
      'enqueue', 'assign', 'status', 'list', 'result', 'events', 'wait', 'approve', 'reject', 'cancel',
      'fail', 'steer', 'checkpoint', 'attach_link', 'question', 'discard_delivery', 'reopen', 'update',
      'verify', 'get', 'retry', 'hold', 'resume', 'dispatch',
      // task.log 在设计 §2.3（读路径补齐 G9「worker 进度不可见」），不在 §2.2 的 action 行 —— 按 §2.3 收。
      'log',
    ],
    stratix_pipeline: ['create', 'query', 'advance'],
    stratix_goal: ['propose', 'advance', 'get', 'close', 'link', 'attach'],
  };

  it('每个域工具的 action 枚举 = 路由表键序 = 钉死清单', () => {
    for (const [name, actions] of Object.entries(EXPECTED_ACTIONS)) {
      expect(Object.keys(DOMAIN_ROUTES_BY_TOOL[name])).toEqual(actions);
      const tool = buildToolRegistry(DOMAIN_MCP_TOOLS).getTool(name);
      expect(tool?.inputSchema.properties?.action).toMatchObject({ type: 'string', enum: actions });
      expect(tool?.inputSchema.required).toEqual(['action']);
      expect(tool?.inputSchema.additionalProperties).toBe(false);
    }
  });

  it('§2.2 列了但没有旧实现的 action 不进枚举（留给新增能力批）；枚举里每个 action 都在 §2.2 或是点名收编的两件', () => {
    const folded = new Set(['synthesize', 'ask_progress']);
    for (const [name, actions] of Object.entries(EXPECTED_ACTIONS)) {
      const inSpec = new Set(SPEC_2_2_ACTIONS[name]);
      for (const action of actions) expect(inSpec.has(action) || folded.has(action)).toBe(true);
      // §2.2 里有、本批没收的 = 旧面没有对应工具（下面逐条点名，防漏）。
      const missing = SPEC_2_2_ACTIONS[name].filter((action) => !actions.includes(action));
      // S3 T4（task_1798476695694_22）后四域 §2.2 清单全部收齐 —— 缺列恒空数组。
      expect(missing).toEqual([]);
    }
  });

  it('worker 运行时动词（claim / heartbeat / complete / review_submit）不进 stratix_task（按设计 §5 归 CLI 自举层）', () => {
    const actions = Object.keys(DOMAIN_ROUTES_BY_TOOL['stratix_task']);
    for (const verb of ['claim', 'heartbeat', 'complete', 'review_submit']) expect(actions).not.toContain(verb);
  });

  it('每个 action 路由到真实存在的旧面工具；一件旧工具最多被一个 (域工具, action) 认领（S3 新增能力 action 路由到自成的实现件）', () => {
    const legacyNames = new Set(LEGACY_REGISTRY_SPECS.map((tool) => tool.name));
    const claimed = new Map<string, string>();
    for (const [name, routes] of Object.entries(S2A_DOMAIN_ROUTES)) {
      for (const [action, legacy] of Object.entries(routes)) {
        if (S3_NEW_CAPABILITY_ROUTE_TARGETS.has(legacy.name)) {
          // S3 T1（task_1798458602204_9）：新增能力的路由目标是新增实现件 —— 不注册成独立工具（tools/list 工具数不变），
          //   但它自己得是一件自洽的 ToolSpec：domain/verb 与「域工具.action」逐字对得上。
          //   goal 域例外沿族例（goal_get_s3 / goal_link 既有件 domain:'goal'；goal_close / goal_attach 同族 'goal'）——
          //   goal_* 三件旧面工具是 domain:'task'（注册矩阵的既有事实，tools/list 面逐字不动）。
          expect(legacyNames.has(legacy.name)).toBe(false);
          expect(legacy.domain).toBe(name.replace(/^stratix_/, ''));
          expect(legacy.verb).toBe(action);
        } else {
          expect(legacyNames.has(legacy.name)).toBe(true);
        }
        expect(legacy.inputSchema.properties?.action).toBeUndefined();
        const owner = `${name}.${action}`;
        expect(claimed.get(legacy.name)).toBeUndefined();
        claimed.set(legacy.name, owner);
      }
    }
    // S2a 四域的认领总数：mission 14 + task 16 + pipeline 3 + goal 3 = 36；S3 T1 给 task 加四件（各自成名）⇒ 40；
    //   S3 T2（task_1798466215231_11）再加三件新成名（retry / log / link）⇒ 43；
    //   assign / pipeline.query / pipeline.advance / goal.get 四件是**增强件换位**（同名替换，认领数不变）。
    // S3 T3（task_1798470703170_16）再加两件新成名（verify / dispatch）⇒ 45。
    // S3 T4（task_1798476695694_22）再加五件新成名（mission.resume / events、task.hold / resume、goal.close）⇒ 50；
    // task_1798491435656_7（发版验收缺口 A）再加一件新成名（mission.suspend）⇒ 51；
    // task_1798493815034_10（发版验收缺口 B）再加一件新成名（goal.attach）⇒ 52。
    expect(claimed.size).toBe(52);
    expect([...claimed.keys()].filter((toolName) => S3_NEW_CAPABILITY_ROUTE_TARGETS.has(toolName))).toEqual([
      'stratix_mission_suspend',
      'stratix_mission_resume', 'stratix_mission_events',
      'stratix_task_assign_s3', 'stratix_task_checkpoint', 'stratix_task_reopen', 'stratix_task_update', 'stratix_task_get',
      'stratix_task_retry', 'stratix_task_log', 'stratix_task_verify', 'stratix_task_dispatch',
      'stratix_task_hold', 'stratix_task_hold_resume',
      'stratix_pipeline_query_s3', 'stratix_pipeline_advance_s3',
      'stratix_goal_get_s3', 'stratix_goal_link', 'stratix_goal_close', 'stratix_goal_attach',
    ]);
  });
});

describe('S2a 域工具 · 域级 schema 是各 action 入参的并集', () => {
  const registry = buildToolRegistry(S2A_TEST_REGISTRY_SPECS);

  it('旧面每个参数（驼峰拼写）在域面都有同名键；域面必填只剩 action；域面的类型/枚举是各变体的最宽并集', () => {
    for (const [name, routes] of Object.entries(S2A_DOMAIN_ROUTES)) {
      const domainProps = registry.getTool(name)?.inputSchema.properties ?? {};
      for (const legacy of Object.values(routes)) {
        const legacyProps = registry.getTool(legacy.name)?.inputSchema.properties ?? {};
        for (const [key, legacySchema] of Object.entries(legacyProps)) {
          if (key === 'debug' || key === 'scopeToken') continue;
          expect(domainProps).toHaveProperty(key);
          const domainSchema = domainProps[key];
          const legacyTypes = legacySchema.type === undefined ? [] : Array.isArray(legacySchema.type) ? legacySchema.type : [legacySchema.type];
          const domainTypes = domainSchema.type === undefined ? [] : Array.isArray(domainSchema.type) ? domainSchema.type : [domainSchema.type];
          for (const type of legacyTypes) expect(domainTypes).toContain(type);
          for (const value of legacySchema.enum ?? []) expect(domainSchema.enum ?? []).toContain(value);
        }
      }
      expect(Object.keys(domainProps)).not.toContain('scopeToken');
    }
  });

  it('广播面没有下划线键（steer 的 allowed_paths 与 enqueue 的 allowedPaths 归一到驼峰一键）', () => {
    const task = registry.getTool('stratix_task');
    const props = task?.inputSchema.properties ?? {};
    expect(Object.keys(props).filter((key) => key.includes('_'))).toEqual([]);
    expect(props).toHaveProperty('allowedPaths');
    expect(props.allowedPaths.description).toContain('steer');
    expect(props.allowedPaths.description).toContain('assign');
  });
});

describe('S2a 域工具 · 描述即文档', () => {
  const registry = buildToolRegistry(S2A_TEST_REGISTRY_SPECS);
  const toCamel = (key: string): string => key.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
  const propOf = (tool: NonNullable<ReturnType<typeof registry.getTool>>, key: string): Record<string, unknown> | undefined =>
    (tool.inputSchema.properties?.[toCamel(key)] ?? tool.inputSchema.properties?.[key]) as Record<string, unknown> | undefined;

  it('工具描述逐 action 一段（action=<名> + 必填/可选清单 + 旧面正文）；每个参数的说明点名用它的 action 与必填性', () => {
    for (const [name, routes] of Object.entries(S2A_DOMAIN_ROUTES)) {
      const tool = registry.getTool(name);
      expect(tool).toBeDefined();
      if (!tool) throw new Error('unreachable');
      expect(tool.description).toContain(`■ action 清单（${Object.keys(routes).length} 个）`);
      for (const [action, legacy] of Object.entries(routes)) {
        expect(tool.description).toContain(`- action=${action}：`);
        const legacyRegistered = registry.getTool(legacy.name);
        expect(legacyRegistered).toBeDefined();
        for (const key of legacy.inputSchema.required ?? []) {
          const prop = propOf(tool, key);
          expect(prop?.description).toMatch(new RegExp(`必填：[^。]*\\b${action}\\b`));
        }
        for (const key of Object.keys(legacy.inputSchema.properties ?? {})) {
          // debug 是方言层给每件工具统一加的投影开关（广播面描述被方言层覆盖，与旧面同一行为），不在这里对账。
          if (key === 'scope_token' || key === 'debug') continue;
          const prop = propOf(tool, key);
          expect(prop?.description).toContain(action);
          // 旧面对该参数的说明（广播面口径 = 方言层改写后的那一份）逐字带进域面，不替旧面重写。
          const legacyDescription = propOf(legacyRegistered as NonNullable<typeof legacyRegistered>, key)?.description;
          if (typeof legacyDescription === 'string') expect(prop?.description).toContain(legacyDescription);
        }
      }
      // action 枚举自己的说明也逐 action 写了一句话语义。
      const actionProp = tool.inputSchema.properties?.action;
      for (const action of Object.keys(routes)) expect(actionProp?.description).toContain(`- ${action}：`);
    }
  });

  it('描述里不出现「本批没收的 action」当卖点，也不提旧面工具名当必经路径（描述只指路 action）', () => {
    for (const name of DOMAIN_NAMES) {
      const description = registry.getTool(name)?.description ?? '';
      expect(description).not.toMatch(/stratix_pipeline_create|stratix_pipeline_query|stratix_pipeline_advance/);
    }
  });
});

describe('S2a 域工具 · 新旧等价对账（端到端，JSON-RPC 整帧逐字节）', () => {
  const legacyServer = (): McpServer => sharedServer;
  const domainServer = legacyServer;

  interface Case {
    readonly no: number;
    readonly kind: '读面' | '拒收' | '写面';
    readonly domain: string;
    readonly action: string;
    readonly legacy: string;
    readonly args: Record<string, unknown>;
    readonly note: string;
    /** 设计内的增键（S3 增强面）：该侧不比字节，改比「旧面回执 + 这些键」的深等（旧面键一个不许少）。 */
    readonly adds?: Readonly<Record<string, unknown>>;
  }

  const CASES: readonly Case[] = [
    { no: 1, kind: '读面', domain: 'stratix_mission', action: 'status', legacy: 'stratix_mission_status', args: {}, note: '列模式：全部编组任务' },
    { no: 2, kind: '读面', domain: 'stratix_mission', action: 'status', legacy: 'stratix_mission_status', args: { missionId: 'mission_1' }, note: '单条：running 编组任务' },
    { no: 3, kind: '拒收', domain: 'stratix_mission', action: 'status', legacy: 'stratix_mission_status', args: { missionId: 'mission_ghost' }, note: 'mission_not_found' },
    { no: 4, kind: '拒收', domain: 'stratix_mission', action: 'create', legacy: 'stratix_mission_create', args: {}, note: '缺必填 title：域级放行、旧工具的门拒收（文案同旧面）' },
    { no: 5, kind: '拒收', domain: 'stratix_mission', action: 'cancel', legacy: 'stratix_mission_cancel', args: { missionId: 'mission_done', reason: '迟了' }, note: '终态不可撤：mission_terminal' },
    { no: 6, kind: '写面', domain: 'stratix_mission', action: 'cancel', legacy: 'stratix_mission_cancel', args: { missionId: 'mission_draft', reason: '不干了' }, note: '撤掉一条 draft 编组任务' },
    { no: 7, kind: '写面', domain: 'stratix_mission', action: 'confirm', legacy: 'stratix_mission_confirm', args: { missionId: 'mission_pending' }, note: '放行一条 pending 编组任务' },
    { no: 8, kind: '写面', domain: 'stratix_mission', action: 'checkpoint', legacy: 'stratix_mission_checkpoint', args: { missionId: 'mission_1', note: '北门看清了' }, note: '记一行检查点' },
    { no: 9, kind: '写面', domain: 'stratix_mission', action: 'halt', legacy: 'stratix_mission_halt', args: { missionId: 'mission_1', reason: '先停' }, note: '通用叫停（含 poll 下一跳）' },
    { no: 10, kind: '拒收', domain: 'stratix_mission', action: 'decompose', legacy: 'stratix_mission_decompose', args: { missionId: 'mission_1' }, note: '缺必填 children' },
    { no: 11, kind: '读面', domain: 'stratix_task', action: 'status', legacy: 'stratix_task_status', args: { taskId: 'task_1' }, note: '读一条在跑任务的状态' },
    { no: 12, kind: '拒收', domain: 'stratix_task', action: 'status', legacy: 'stratix_task_status', args: { taskId: 'task_ghost' }, note: 'task_not_found' },
    { no: 13, kind: '读面', domain: 'stratix_task', action: 'list', legacy: 'stratix_task_list', args: { view: 'active', limit: 5 }, note: '清单读口' },
    { no: 14, kind: '读面', domain: 'stratix_task', action: 'events', legacy: 'stratix_task_events', args: {}, note: '终态事件清单（空）' },
    { no: 15, kind: '读面', domain: 'stratix_task', action: 'wait', legacy: 'stratix_task_wait', args: { taskId: 'task_1', timeout: 1 }, note: '等待超时：poll 下一跳参数（驼峰改写路径）' },
    { no: 16, kind: '拒收', domain: 'stratix_task', action: 'attach_link', legacy: 'stratix_task_attach_link', args: { taskId: 'task_1', url: 'ftp://x' }, note: '非法外链：invalid_arguments' },
    { no: 17, kind: '拒收', domain: 'stratix_task', action: 'enqueue', legacy: 'stratix_task_enqueue', args: { title: '只有标题' }, note: '缺 prompt / kind / delivery' },
    { no: 18, kind: '拒收', domain: 'stratix_task', action: 'fail', legacy: 'stratix_task_fail', args: { taskId: 'task_1', detail: 'x' }, note: '缺 reasonCode' },
    { no: 19, kind: '读面', domain: 'stratix_pipeline', action: 'query', legacy: 'stratix_pipeline_query', args: {}, note: '管线清单（空）' },
    { no: 20, kind: '拒收', domain: 'stratix_pipeline', action: 'advance', legacy: 'stratix_pipeline_advance', args: { pipelineId: 'pipe_ghost' }, note: 'pipeline_not_found' },
    { no: 21, kind: '读面', domain: 'stratix_goal', action: 'get', legacy: 'stratix_goal_get', args: { taskId: 'task_1' }, note: 'goal 快照（增强件增两键：绑定读回，无绑定 = 空数组 —— 设计 §4.3 联动；旧面键全保留）', adds: { linked_mission_ids: [], linked_missions: [] } },
    { no: 22, kind: '拒收', domain: 'stratix_goal', action: 'propose', legacy: 'stratix_goal_propose', args: { taskId: 'task_1' }, note: '缺 proposedText' },
    { no: 23, kind: '拒收', domain: 'stratix_goal', action: 'advance', legacy: 'stratix_goal_advance', args: { taskId: 'task_1', gateResultRef: 'gates.json' }, note: 'goal_evidence_unreadable（带 details.ref）' },
    { no: 24, kind: '写面', domain: 'stratix_pipeline', action: 'create', legacy: 'stratix_pipeline_create', args: { missionIds: ['mission_draft', 'mission_pending'], title: '先骨架' }, note: '建一条管线' },
  ];

  it('读面 / 拒收面：同一宿主两侧各跑一遍，回执逐字节一致（设计内增键的增强面除外 —— 那侧比「旧面 + 增键」深等）', async () => {
    for (const testCase of CASES.filter((c) => c.kind !== '写面')) {
      const viaLegacy = await callTool(legacyServer(), testCase.legacy, testCase.args);
      const viaDomain = await callTool(domainServer(), testCase.domain, { action: testCase.action, ...testCase.args });
      if (testCase.adds !== undefined) {
        // 增强面（task_1798466215231_11 · S3 T2）：旧面键全保留 + data 段内增键；structuredContent 与 content 文本块同一份。
        const legacyFrame = JSON.parse(viaLegacy) as { result: { structuredContent: { data?: Record<string, unknown> } } };
        const domainFrame = JSON.parse(viaDomain) as { result: { structuredContent: Record<string, unknown> } };
        expect(domainFrame.result.structuredContent).toEqual({
          ...legacyFrame.result.structuredContent,
          data: { ...(legacyFrame.result.structuredContent['data'] ?? {}), ...testCase.adds },
        });
        continue;
      }
      expect(`${testCase.no}: ${viaDomain}`).toBe(`${testCase.no}: ${viaLegacy}`);
    }
  });

  it('写面：孪生宿主（同一夹具 + 确定性 id；core 命令总线是进程单例 ⇒ 两份宿主**先后**跑，不同时活）两侧各跑一遍，回执逐字节一致', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const runOnFresh = async (run: (server: McpServer) => Promise<string>): Promise<string> => {
      const bundle = makeHostBundle();
      try {
        return await run(createMcpServer({ host: bundle.host, registry: buildToolRegistry(LEGACY_REGISTRY_SPECS) }));
      } finally {
        bundle.dispose();
      }
    };
    try {
      for (const testCase of CASES.filter((c) => c.kind === '写面')) {
        const viaLegacy = await runOnFresh((server) => callTool(server, testCase.legacy, testCase.args));
        const viaDomain = await runOnFresh((server) =>
          callTool(server, testCase.domain, { action: testCase.action, ...testCase.args }),
        );
        expect(`${testCase.no}: ${viaDomain}`).toBe(`${testCase.no}: ${viaLegacy}`);
        expect(viaLegacy).toContain('"ok":true');
      }
    } finally {
      dateSpy.mockRestore();
    }
  }, 60_000);

  it('未知字段：两面同为 invalid_arguments；域面在域级门就拒（hint 列的是域级键集），旧面由旧工具的门拒', async () => {
    const viaDomain = await callTool(domainServer(), 'stratix_mission', { action: 'status', bogus: 1 });
    const viaLegacy = await callTool(legacyServer(), 'stratix_mission_status', { bogus: 1 });
    const domain = JSON.parse(viaDomain) as { result: { isError: boolean; structuredContent: { error: { code: string; message: string } } } };
    const legacy = JSON.parse(viaLegacy) as { result: { isError: boolean; structuredContent: { error: { code: string; message: string } } } };
    expect(domain.result.isError).toBe(true);
    expect(domain.result.structuredContent.error.code).toBe('invalid_arguments');
    expect(domain.result.structuredContent.error.message).toBe('参数 bogus 不是已知字段');
    expect(legacy.result.structuredContent.error).toMatchObject({ code: 'invalid_arguments', message: '参数 bogus 不是已知字段' });
  });

  it('「别的 action 的参数」按未知字段拒收，文案与旧面同一道门（域级放行、旧工具的门拒）', async () => {
    const viaDomain = await callTool(domainServer(), 'stratix_mission', { action: 'status', title: 'x' });
    const viaLegacy = await callTool(legacyServer(), 'stratix_mission_status', { title: 'x' });
    expect(viaDomain).toBe(viaLegacy);
  });

  it('缺 action / 未知 action：域级门拒收（invalid_arguments）', async () => {
    const missing = JSON.parse(await callTool(domainServer(), 'stratix_mission', {})) as { result: { isError: boolean } };
    expect(missing.result.isError).toBe(true);
    const unknown = JSON.parse(await callTool(domainServer(), 'stratix_mission', { action: 'resume' })) as {
      result: { isError: boolean; structuredContent: { error: { code: string } } };
    };
    expect(unknown.result.isError).toBe(true);
    expect(unknown.result.structuredContent.error.code).toBe('invalid_arguments');
  });

  it('下划线拼写照收（拼写归一层在两道门之前）：mission_id 与 missionId 同一结论', async () => {
    const snake = await callTool(domainServer(), 'stratix_mission', { action: 'status', mission_id: 'mission_1' });
    const camel = await callTool(domainServer(), 'stratix_mission', { action: 'status', missionId: 'mission_1' });
    expect(snake).toBe(camel);
  });
});

describe('S2a 域工具 · 作用域与 v3 信封', () => {
  it('作用域令牌调 stratix_task（哪怕 action=status）按越界拒收：域工具不在白名单', async () => {
    const verify = jest.fn(() => ({
      ok: true as const,
      scope: { taskId: 'task_1', workerId: 'w_1', epoch: 1 },
    }));
    const host: McpHost = { ...sharedHost, taskClaimCredentials: { verifyTaskClaimCredential: verify } as never };
    const server = createMcpServer({ host, registry: buildToolRegistry(LEGACY_REGISTRY_SPECS) });
    const response = JSON.parse(await callTool(server, 'stratix_task', { action: 'status', scopeToken: 'st_x' })) as {
      result: { isError: boolean; structuredContent: { error: { code: string } } };
    };
    expect(response.result.isError).toBe(true);
    expect(response.result.structuredContent.error.code).toBe('task_scope_violation');
  });

  it('v3 信封：域工具按本次 action 桥接具名主键（mission.create → missionId）；注册项 verb 是整张清单不直接当动词', () => {
    const mission = buildToolRegistry(LEGACY_REGISTRY_SPECS).getTool('stratix_mission');
    expect(resolveV3DomainAction(mission ?? {})).toBe(
      'mission.create/confirm/decompose/dualtrack/synthesize/status/update/checkpoint/ready/complete/halt/reopen/withdraw/cancel/suspend/resume/events',
    );
    expect(domainActionOfCall(mission ?? { name: '', domain: '' }, { action: 'create' })).toBe('mission.create');
    expect(domainActionOfCall(mission ?? { name: '', domain: '' }, {})).toBeNull();
    expect(domainActionOfCall(mission ?? { name: '', domain: '' }, { action: 'nope' })).toBeNull();
    const legacy = buildToolRegistry(LEGACY_REGISTRY_SPECS).getTool('stratix_mission_cancel');
    expect(domainActionOfCall(legacy ?? { name: '' }, { action: 'cancel' })).toBeNull();
  });

  it('v3 信封开关打开时：stratix_mission{action:create} 的回执带具名主键 missionId 与 state', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const bundle = makeHostBundle();
    try {
      const server = createMcpServer({
        host: bundle.host,
        registry: buildToolRegistry(LEGACY_REGISTRY_SPECS),
        v3Envelope: true,
      });
      const response = JSON.parse(await callTool(server, 'stratix_mission', { action: 'create', title: 'v3 域面', units: ['unit_kimi'] })) as {
        result: { structuredContent: { ok: boolean; missionId?: string; state?: string } };
      };
      expect(response.result.structuredContent.ok).toBe(true);
      expect(typeof response.result.structuredContent.missionId).toBe('string');
      expect(response.result.structuredContent.state).toBeDefined();
    } finally {
      dateSpy.mockRestore();
      bundle.dispose();
    }
  });
});
