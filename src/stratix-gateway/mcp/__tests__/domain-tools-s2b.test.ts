/**
 * 文件职责：S2b 域工具化第二批（task_1798435694482_36）的守卫测试 —— 七域工具
 *   `stratix_session` / `stratix_driver` / `stratix_delivery` / `stratix_release` / `stratix_executor` /
 *   `stratix_dispatch` / `stratix_program` 的：
 *   ① 可见面（主面 / 副驾面 tools/list 看得见七域工具，worker 面看不见；既有 90 件相对次序不动）；
 *   ② action 清单与 docs/design/mcp-surface-final-spec.md §2.2 的对齐口径（旧面无实现的 action 不进枚举）；
 *   ③ 域级 schema 是各 action 入参的**并集**（旧面每个参数在域面都有键，必填只剩 action）；
 *   ④ 新旧等价对账：映射表端到端用例，旧面（逐动作工具）与域面（action 分发）两侧各跑一遍，
 *      JSON-RPC 回执**逐字节一致**（读面 / 拒收面共用一个宿主；写面用孪生宿主 + 固定时钟）；
 *   ⑤ v3 信封：七域 × ≥2 action 真实调用（`v3Envelope:true`），写面按 action 桥接具名主键
 *      （driver.claim → driverName、program.create → programId（嵌套源 program.id）、
 *       delivery.merge → taskId、session.interrupt → sessionId），读面不桥接（只加 envelope_at），
 *      失败面按五码投影（capability_not_found → not_found、illegal_transition → invalid_transition）；
 *   ⑥ 默认面金丝雀复测：七域的 19 件旧工具在无开关的 server 上回执**没有 v3 键**。
 * 输入：真实驱动者服务（内存存储 + 固定时钟）、真实调度策略服务（临时目录）、真实 sql.js 会话链路
 *   （session.interrupt 写面）、program / 发版 / 合并 / 漂移读口的窄桩。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不改旧面工具 —— 本文件只读它们；旧面行为由各自既有套件钉住；
 *   2. 不手抄映射表 —— 路由从 tools/domain.ts 的 DOMAIN_ROUTES_BY_TOOL 取（与运行期同一份）；
 *   3. 不拿「都返回 ok」冒充等价 —— 比的是整帧 JSON-RPC 回执的字符串。
 *
 * @since task_1798435694482_36（S2b）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { Database } from '@/stratix-database/sqlite-adapter';

import { createDispatchPolicyService } from '../../../app/services/dispatch-policy-service';
import { createNodeCapabilityStore } from '../../../app/services/persistence/capability-store';
import type { SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import {
  createSessionPersistenceDao,
  createSessionPersister,
} from '../../../app/services/persistence/session-persister';
import { createSessionReader } from '../../../app/services/persistence/session-reader';
import {
  createMemoryTaskDriverStateStore,
  createTaskDriverService,
} from '../../../app/services/task-driver';
import { emitCommand, resetBus } from '../../../core/bus';
import { defaultPolicy } from '../../../core/dispatch-policy';
import type { ProgramState } from '../../../core/goal';
import { createCoreRuntime } from '../../../core/runtime';
import { createSessionManager, type SessionManager } from '../../../core/session';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { ATLAS_COPILOT_MCP_TOOL_NAMES, createAtlasCopilotMcpServer } from '../copilot';
import {
  STRATIX_V3_DOMAIN_ACTIONS,
  STRATIX_V3_KEY_SOURCES,
  buildV3SuccessEnvelope,
} from '../envelope-v3';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { DOMAIN_MCP_TOOLS, DOMAIN_ROUTES_BY_TOOL, S3_NEW_CAPABILITY_ROUTE_TARGETS, domainActionOfCall } from '../tools/domain';
import { EXECUTOR_ONBOARD_MCP_TOOLS } from '../tools/executor-verify';
import { PIPELINE_MCP_TOOLS } from '../tools/pipeline';
import { TASK_SCOPE_WHITELIST } from '../scope-guard';
import type { JsonRpcResponse, McpHost, ProgramMcpPort } from '../types';
import { createWorkerMcpServer } from '../worker';

/** 固定时钟（2026-12-28T05:28:16Z = 派单时刻）：写面孪生宿主与读面时间戳都钉在它上。 */
const FIXED_AT = Date.UTC(2026, 11, 28, 5, 28, 16);
const ZHAOYE = 'external:zhaoye';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const SHA_D = 'd'.repeat(40);

const S2B_NAMES = [
  'stratix_session',
  'stratix_driver',
  'stratix_delivery',
  'stratix_release',
  'stratix_executor',
  'stratix_dispatch',
  'stratix_program',
] as const;
const S2A_NAMES = ['stratix_mission', 'stratix_task', 'stratix_pipeline', 'stratix_goal'] as const;
const S2C_NAMES = [
  'stratix_team', 'stratix_context', 'stratix_field', 'stratix_ledger',
  'stratix_governance', 'stratix_vision', 'stratix_label',
] as const;

/** 会话管理器的确定性 id：`session_<kind>_<now>_<seq>`（夹具把 now 钉死、首条会话 seq=1）。 */
const PEER_SESSION_ID = `session_peer_chat_${FIXED_AT}_1`;

/** 两个池的有效策略（设计 §6 的形态，与 dispatch-policy.test.ts 同一份夹具形状）。 */
function policyWithPools(): Record<string, unknown> {
  return {
    ...defaultPolicy(),
    pools: {
      local: { modelFamilies: ['qwen'], concurrency: 2 },
      glm: { modelFamilies: ['glm'], concurrency: 1 },
    },
    priority: { default: ['local', 'glm'], byKind: { review: ['glm', 'local'] } },
    balance: 'weighted',
    weights: { local: 3, glm: 1 },
  };
}

/** 旧面 + 域面并存的注册清单（管线三件与执行体上架两件按组合根口径一并注册）。 */
const LEGACY_REGISTRY_SPECS = [...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS];

/* ────────────────────────── 夹具 ────────────────────────── */

/** program 快照（与 create / advance 回执里的形状同构；时间戳钉死）。 */
function programOf(patch: Partial<ProgramState> = {}): ProgramState {
  return {
    id: 'program_1',
    goalText: '把 S2b 七域收进域工具',
    goalVersion: 1,
    goalPhase: 'climbing',
    maxRounds: 5,
    round: 1,
    scoreHistory: [70],
    humanReview: { passed: false },
    createdAt: 1_000,
    updatedAt: 2_000,
    ...patch,
  };
}

/** program 服务替身：缺省 = 各自的成功回执；evidenceMissing 时 advance 回「证据读不了」。 */
function stubProgramService(options: { readonly evidenceMissing?: boolean } = {}): ProgramMcpPort {
  const port: ProgramMcpPort = {
    createProgram: async () => ({
      ok: true,
      program: programOf({ round: 0, scoreHistory: [], createdAt: FIXED_AT, updatedAt: FIXED_AT }),
    }),
    describeProgram: async (programId) =>
      programId === 'program_1'
        ? {
            ok: true,
            programId,
            program: programOf(),
            leaves: [{ id: 'task_a', state: 'completed', score: 70 }],
            trailTail: [{ round: 1, goalVersion: 1, score: 70, action: 'advance', leaves: 1, converged: 1, at: 2_000 }],
            trailFile: `/data/program-artifacts/${programId}/program-trail.jsonl`,
          }
        : { ok: false, code: 'program_not_found' as const, message: `program「${programId}」不存在` },
    advanceProgram: async (programId, humanReviewRef) => {
      if (options.evidenceMissing && typeof humanReviewRef === 'string') {
        return { ok: false as const, code: 'program_evidence_unreadable' as const, message: `人审证据「${humanReviewRef}」读不了`, ref: humanReviewRef };
      }
      return {
        ok: true as const,
        programId,
        action: 'advance' as const,
        score: 70,
        program: programOf(),
        leafSummary: { total: 1, converged: 1, climbing: 0 },
      };
    },
  };
  return port;
}

/** 一条 active 的互聊会话摘要（世界态与读口共用同一份）。 */
function peerChatRecord() {
  return {
    id: 'sess_peer',
    kind: 'peer_chat' as const,
    title: '互聊：北门部署',
    status: 'active' as const,
    participants: ['agent-a', 'agent-b'],
    refId: undefined,
    createdAt: 1_000,
    lastEventAt: 1_000,
    closedAt: null,
    eventCount: 1,
  };
}

/** 已交付任务的信封（completed 主路：workspace 齐 + G2 门禁 passed 且有 exitCode=0 的证据）。 */
const DELIVERED_ENVELOPE = {
  taskId: 'task_delivered',
  characterId: 'ch_kimi',
  instanceId: null,
  driver: null,
  status: 'completed',
  failureCode: null,
  workspace: { branch: 'stratix/task_delivered', baseCommit: SHA_A, headCommit: SHA_B },
  changes: { files: [], untracked: [] },
  verification: { commands: [], passed: 0, failed: 0, skipped: 0 },
  artifacts: { files: [] },
  dependsOn: [],
  blockedBy: null,
  segments: [],
  evaluation: null,
  g2: { status: 'passed', verification: [{ exitCode: 0 }] },
};

interface Bundle {
  readonly host: McpHost;
  readonly dataDir: string;
  readonly store: CoreStore;
  readonly dispose: () => void;
}

/** 孪生宿主：两次调用给出**两份**一模一样的宿主（世界态 / 数据目录 / 驱动者 / 策略服务 / 各读口各自新建）。 */
function makeBundle(): Bundle {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-domain-tools-s2b-'));
  const peer = peerChatRecord();
  const store = createStore({
    characters: [],
    units: [],
    missions: [],
    tasks: [],
    sessions: [
      peer,
      { ...peer, id: 'sess_run', kind: 'task_run' as const, title: '任务会话', participants: ['ch_kimi'] },
    ],
  } as never);
  const drivers = createTaskDriverService({
    store: createMemoryTaskDriverStateStore([{ instanceId: DEFAULT_INSTANCE_ID, driver: 'external:mcp', updatedAt: FIXED_AT }]),
    now: () => FIXED_AT,
  });
  const dispatchPolicy = createDispatchPolicyService({ dataDir, now: () => FIXED_AT, warn: () => undefined });
  const readSessions = {
    readSessions: () => ({ items: [peer], total: 1 }),
    readSession: (id: string) => (id === peer.id ? peer : null),
    readSessionEvents: () => [],
    readSessionEventsAfter: () => [],
  };
  const host = {
    ...createCoreMcpHost({
      store,
      dataDir,
      dispatch: () => undefined,
      defaultDriver: 'external:mcp',
      drivers,
      dispatchPolicy,
      readSessions: readSessions as never,
      capabilityStore: createNodeCapabilityStore({ dataDir, logger: () => undefined }),
      taskResults: {
        get: async (taskId: string) => (taskId === DELIVERED_ENVELOPE.taskId ? DELIVERED_ENVELOPE : null),
        list: async () => ({ tasks: [], nextCursor: null }),
        wait: async () => null,
      } as never,
      deliveryLineage: () => null,
      mergeDelivery: async () => ({ outcome: 'merged' as const, mergeCommit: SHA_D, branch: 'stratix/task_delivered', baseCommit: SHA_A, detail: null }) as never,
      releaseDeploy: async () => ({ outcome: 'deployed' as const, restarted: false, observedCommit: SHA_C, commitMatched: null, elapsedMs: 0, detail: null }),
      releaseDrift: async () => ({
        ok: true as const,
        snapshot: {
          runtime_commit: SHA_A,
          origin_master_commit: SHA_B,
          origin_master_source: 'refs/remotes/origin/master' as const,
          behind_merge_count: 0,
          behind_merges: [],
          behind_merges_truncated: false,
          in_sync: false,
        },
      }),
    }),
    programService: stubProgramService(),
  } as unknown as McpHost;
  return {
    host,
    dataDir,
    store,
    dispose: () => fs.rmSync(dataDir, { recursive: true, force: true }),
  };
}

/** 会话写面真链路：真 sql.js 库 + 真 session manager（持久化 + 事件读口）+ 真 runtime（接总线）。 */
interface SessionHarness {
  readonly host: McpHost;
  readonly session: SessionManager;
  readonly stop: () => void;
}

async function makeSessionHarness(): Promise<SessionHarness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-domain-tools-s2b-sess-'));
  const dbPath = path.join(dir, 'sessions.sqlite');
  const db = new Database(dbPath);
  await db.initialize();
  const store = createStore();
  const persister = createSessionPersister(createSessionPersistenceDao(db as unknown as SqliteDatabaseLike));
  const reader = createSessionReader(db as unknown as SqliteDatabaseLike);
  const session = createSessionManager({ store, persist: persister, read: reader, now: () => FIXED_AT });
  const runtime = createCoreRuntime({ store, session });
  const stop = runtime.start();
  const host = {
    ...createCoreMcpHost({ store, dataDir: dir, dispatch: emitCommand, readSessions: reader as never }),
    programService: stubProgramService(),
  } as unknown as McpHost;
  return {
    host,
    session,
    stop: () => {
      stop();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** 单宿主（读面 / 拒收面两侧共用：同一份状态，两侧回执必须逐字节一致）。 */
let sharedHost: McpHost;
let sharedDispose: () => void;
/** 旧面 / 域面并存的 server（同一张注册表：旧面与域面各调各的名字）。 */
let sharedServer: McpServer;

beforeAll(() => {
  resetBus();
  const shared = makeBundle();
  sharedHost = shared.host;
  sharedDispose = shared.dispose;
  sharedServer = createMcpServer({ host: sharedHost, registry: buildToolRegistry(LEGACY_REGISTRY_SPECS) });
});

afterAll(() => {
  sharedDispose();
  resetBus();
});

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

/* ────────────────────────── ① 可见面 ────────────────────────── */

describe('S2b 域工具 · 可见面（tools/list）', () => {
  it('主面 tools/list 看得见七域工具，位次在 S2c 七域之前（S2M 合并后清单末位是 S2b+S2c 十四件域工具）；既有 92 件（DEFAULT 87 件非 S2b/S2c + 管线 3 + 执行体上架 2）的相对次序不动', async () => {
    const names = await listToolNames(sharedServer);
    const legacyNames = buildToolRegistry(
      LEGACY_REGISTRY_SPECS.filter(
        (tool) => !(S2B_NAMES as readonly string[]).includes(tool.name) && !(S2C_NAMES as readonly string[]).includes(tool.name),
      ),
    ).listTools().map((tool) => tool.name);
    // S2c 七域（排序位 38–38.6）并入后排在 S2b（37.4–37.91）之后 ⇒ S2b 不再独占清单末位，
    //   改断言「S2b 七域 + S2c 七域」十四件收尾（相对次序 S2a → S2b → S2c 不变）。
    expect(names.slice(0, legacyNames.length)).toEqual(legacyNames);
    expect(names.slice(legacyNames.length)).toEqual([...S2B_NAMES, ...S2C_NAMES]);
    // S3 T3（task_1798470703170_16）escalate get/wait 两件小工具（34.1/34.2）⇒ 非 S2b/S2c 段 92 → 94。
    expect(names).toHaveLength(94 + S2B_NAMES.length + S2C_NAMES.length);
  });

  it('副驾白名单含七域工具（S2b 七件全部在列）；worker 白名单一件都不含（worker 永不接触编排面域工具）', async () => {
    for (const name of S2B_NAMES) expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain(name);
    const workerNames = await listToolNames(createWorkerMcpServer(sharedHost));
    for (const name of S2B_NAMES) {
      expect(workerNames).not.toContain(name);
      expect(TASK_SCOPE_WHITELIST.map((entry) => entry.name)).not.toContain(name);
    }
    const copilotNames = await listToolNames(createAtlasCopilotMcpServer(sharedHost));
    for (const name of S2B_NAMES) expect(copilotNames).toContain(name);
    // 81 → 82（@since task_1798562255951_13：副驾面新增名册归档查询面一件 —— 只读面，worker 白名单不变）。
    expect(copilotNames).toHaveLength(82);
  });

  it('DEFAULT_MCP_TOOLS 含七域工具（S2b 与 S2c 并行批合并后注册 103 件 —— S3 T3 加 escalate get/wait 两件）；DOMAIN_MCP_TOOLS 与 DOMAIN_ROUTES_BY_TOOL 同名同序（S2a 四件在前）', () => {
    expect(DEFAULT_MCP_TOOLS.length).toBe(103);
    expect(DOMAIN_MCP_TOOLS.map((tool) => tool.name)).toEqual([...S2A_NAMES, ...S2B_NAMES, ...S2C_NAMES]);
    expect(Object.keys(DOMAIN_ROUTES_BY_TOOL)).toEqual([...S2A_NAMES, ...S2B_NAMES, ...S2C_NAMES]);
    for (const tool of DOMAIN_MCP_TOOLS.slice(4)) expect(tool.order).toBeGreaterThanOrEqual(37.4);
  });
});

/* ────────────────────────── ② action 清单 ────────────────────────── */

describe('S2b 域工具 · action 清单与 §2.2 对齐口径', () => {
  /**
   * §2.2 列出的 action 里，**旧面已有实现**的进本批；旧面没有的不进枚举（不造没有实现的 action）：
   *   session.diagnose（§6 0.3.0）、driver.release、release.create（§2.2「本轮新增能力」列）、
   *   delivery.merge 的 dryRun（参数级新能力，不造）。
   */
  const EXPECTED_ACTIONS: Readonly<Record<string, readonly string[]>> = {
    stratix_session: ['fork', 'get', 'interrupt', 'list', 'resume'],
    stratix_driver: ['claim', 'status'],
    stratix_delivery: ['merge', 'unmerged'],
    stratix_release: ['deploy', 'drift'],
    stratix_executor: ['probe', 'verify', 'capability'],
    stratix_dispatch: ['policy_get', 'policy_set'],
    stratix_program: ['create', 'advance', 'get'],
  };
  const SPEC_2_2_ACTIONS: Readonly<Record<string, readonly string[]>> = {
    stratix_session: ['fork', 'get', 'interrupt', 'list', 'diagnose', 'resume'],
    stratix_driver: ['claim', 'release', 'status'],
    stratix_delivery: ['merge', 'unmerged'],
    stratix_release: ['create', 'deploy', 'drift'],
    stratix_executor: ['probe', 'verify', 'capability'],
    stratix_dispatch: ['policy_get', 'policy_set'],
    stratix_program: ['create', 'advance', 'get'],
  };

  it('每个域工具的 action 枚举 = 路由表键序 = 钉死清单；必填只剩 action', () => {
    const registry = buildToolRegistry(DOMAIN_MCP_TOOLS);
    for (const [name, actions] of Object.entries(EXPECTED_ACTIONS)) {
      expect(Object.keys(DOMAIN_ROUTES_BY_TOOL[name])).toEqual(actions);
      const tool = registry.getTool(name);
      expect(tool?.inputSchema.properties?.action).toMatchObject({ type: 'string', enum: actions });
      expect(tool?.inputSchema.required).toEqual(['action']);
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.domain).toBe(name.replace('stratix_', ''));
    }
  });

  it('§2.2 列了但没有旧实现的 action 不进枚举（留给新增能力批），逐条点名', () => {
    for (const [name, actions] of Object.entries(EXPECTED_ACTIONS)) {
      const inSpec = new Set(SPEC_2_2_ACTIONS[name]);
      for (const action of actions) expect(inSpec.has(action)).toBe(true);
      const missing = SPEC_2_2_ACTIONS[name].filter((action) => !actions.includes(action));
      expect(missing).toEqual(
        name === 'stratix_session' ? ['diagnose']
          : name === 'stratix_driver' ? ['release']
            : name === 'stratix_release' ? ['create'] : [],
      );
    }
  });

  it('每个 action 路由到真实存在的旧面工具；18 域 83 个 action 认领 83 件互不重复的路由件，且不与 S2a 四域撞车（S3 新增 / 增强能力 action 路由到自成的实现件）', () => {
    const legacyNames = new Set(LEGACY_REGISTRY_SPECS.map((tool) => tool.name));
    const claimed = new Map<string, string>();
    for (const [name, routes] of Object.entries(DOMAIN_ROUTES_BY_TOOL)) {
      for (const [action, legacy] of Object.entries(routes)) {
        const owner = `${name}.${action}`;
        if (S3_NEW_CAPABILITY_ROUTE_TARGETS.has(legacy.name)) {
          // S3 T1（task_1798458602204_9）：新增能力的路由目标是新增实现件（tools/task-s3.ts）——
          //   不注册成独立工具（tools/list 工具数不变），自成一件 ToolSpec：domain/verb 与 owner 逐字对得上。
          expect(legacyNames.has(legacy.name)).toBe(false);
          expect(legacy.domain).toBe(name.replace(/^stratix_/, ''));
          expect(legacy.verb).toBe(action);
        } else {
          expect(legacyNames.has(legacy.name)).toBe(true);
        }
        // label.define 收编的旧面 stratix_label_define 自带 action（add/remove/list 三动词旧工具）：
        //   域面只收 define 且分发时固定补旧面 action=add（fixedLegacyArgs，tools/domain.ts 点名），不算撞车。
        if (legacy.name !== 'stratix_label_define') expect(legacy.inputSchema.properties?.action).toBeUndefined();
        expect(claimed.get(legacy.name)).toBeUndefined();
        claimed.set(legacy.name, owner);
      }
    }
    // S2M 合并后 18 域全集：S2a 36 + S2b 19 + S2c 19 = 74 个 action，认领互不重复（label.define 也在内）；
    //   S3 T1 给 stratix_task 加四件自成一件 ⇒ 78；S3 T2（task_1798466215231_11）再加三件新成名
    //   （task.retry / log / goal.link）⇒ 81（assign / pipeline.query / pipeline.advance / goal.get 四件增强件换位，数量不变）；
    //   S3 T3（task_1798470703170_16）再加两件新成名（task.verify / dispatch）⇒ 83；
    //   S3 T4（task_1798476695694_22）再加五件新成名（mission.resume / events、task.hold / resume、goal.close）⇒ 88；
    //   task_1798491435656_7（发版验收缺口 A）再加一件新成名（mission.suspend）⇒ 89；
    //   task_1798493815034_10（发版验收缺口 B）再加一件新成名（goal.attach）⇒ 90。
    expect(claimed.size).toBe(90);
    for (const name of S2B_NAMES) expect(claimed.size).toBeGreaterThan(0);
    const s2bClaimed = [...claimed.values()].filter((owner) => (S2B_NAMES as readonly string[]).some((n) => owner.startsWith(`${n}.`)));
    expect(s2bClaimed).toHaveLength(19);
  });

  it('worker 运行时动词（task 域的 claim / heartbeat / complete / review_submit）不进任何域工具（governance.review_submit 除外：S2c 派单点名收编，见 tools/domain.ts notes）', () => {
    const WORKER_VERB_TOOLS = new Set([
      'stratix_task_claim', 'stratix_task_heartbeat', 'stratix_task_complete', 'stratix_review_submit',
    ]);
    for (const [name, routes] of Object.entries(DOMAIN_ROUTES_BY_TOOL)) {
      for (const [action, legacy] of Object.entries(routes)) {
        // 例外：stratix_governance 的 review_submit 收编 stratix_review_submit —— S2c 已把它钉进
        //   编排面域工具（domain.ts notes：「review_submit 按 S2c 派单点名收编，是 S2a worker 动词
        //   排除规则的例外；claim / heartbeat / complete 仍不进域工具」），与 domain-tools-s2c.test.ts 同口径。
        if (name === 'stratix_governance' && action === 'review_submit') continue;
        expect(WORKER_VERB_TOOLS.has(legacy.name)).toBe(false);
      }
      if (name === 'stratix_task') {
        const actions = Object.keys(routes);
        for (const verb of ['claim', 'heartbeat', 'complete', 'review_submit']) expect(actions).not.toContain(verb);
      }
    }
    // driver.claim 是**驱动权接管**（编排面动作，路由到 stratix_driver_claim），不是 worker 的任务认领；
    //   mission.complete 是编组任务人工关单（路由到 stratix_mission_complete），不是 worker 显式交付。
    expect(Object.keys(DOMAIN_ROUTES_BY_TOOL['stratix_driver'])).toEqual(['claim', 'status']);
    expect(DOMAIN_ROUTES_BY_TOOL['stratix_driver'].claim.name).toBe('stratix_driver_claim');
    expect(DOMAIN_ROUTES_BY_TOOL['stratix_mission'].complete.name).toBe('stratix_mission_complete');
    for (const legacyName of WORKER_VERB_TOOLS) expect(LEGACY_REGISTRY_SPECS.some((tool) => tool.name === legacyName)).toBe(true);
  });

  it('executor 三件全只读 ⇒ 域工具 readOnly=true（按 action 实况派生）；其余六域含写动作 ⇒ 写', () => {
    const registry = buildToolRegistry(DOMAIN_MCP_TOOLS);
    expect(registry.getTool('stratix_executor')?.readOnly).toBe(true);
    for (const name of ['stratix_session', 'stratix_driver', 'stratix_delivery', 'stratix_release', 'stratix_dispatch', 'stratix_program']) {
      expect(registry.getTool(name)?.readOnly).toBe(false);
    }
    // S2a 四件含写动作 ⇒ 仍为写（派生式不改既有四件的读写口径）。
    for (const name of S2A_NAMES) expect(registry.getTool(name)?.readOnly).toBe(false);
  });
});

/* ────────────────────────── ③ 并集 schema 与描述 ────────────────────────── */

describe('S2b 域工具 · 域级 schema 是各 action 入参的并集；描述即文档', () => {
  const registry = buildToolRegistry(LEGACY_REGISTRY_SPECS);
  const toCamel = (key: string): string => key.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
  const propOf = (tool: NonNullable<ReturnType<typeof registry.getTool>>, key: string): Record<string, unknown> | undefined =>
    (tool.inputSchema.properties?.[toCamel(key)] ?? tool.inputSchema.properties?.[key]) as Record<string, unknown> | undefined;

  it('旧面每个参数（驼峰拼写）在域面都有同名键；域面必填只剩 action；scope_token 不进域级 schema', () => {
    for (const name of S2B_NAMES) {
      const routes = DOMAIN_ROUTES_BY_TOOL[name];
      const domainProps = registry.getTool(name)?.inputSchema.properties ?? {};
      for (const legacy of Object.values(routes)) {
        const legacyProps = registry.getTool(legacy.name)?.inputSchema.properties ?? {};
        for (const [key, legacySchema] of Object.entries(legacyProps)) {
          if (key === 'debug' || key === 'scopeToken' || key === 'scope_token') continue;
          expect(domainProps).toHaveProperty(toCamel(key));
          const domainTypes = domainProps[toCamel(key)]?.type;
          const domainTypeList = domainTypes === undefined ? [] : Array.isArray(domainTypes) ? domainTypes : [domainTypes];
          const legacyTypes = legacySchema.type === undefined ? [] : Array.isArray(legacySchema.type) ? legacySchema.type : [legacySchema.type];
          for (const type of legacyTypes) expect(domainTypeList).toContain(type);
        }
      }
      expect(Object.keys(domainProps)).not.toContain('scopeToken');
      expect(Object.keys(domainProps).filter((key) => key.includes('_'))).toEqual([]);
    }
  });

  it('executor 的 kind 同名不同形：probe 是字符串、verify 是字符串数组 ⇒ 域面取最宽并集 [string, array]', () => {
    const props = registry.getTool('stratix_executor')?.inputSchema.properties ?? {};
    expect(props.kind).toMatchObject({ type: ['string', 'array'] });
    expect(props.kind?.description).toContain('probe');
    expect(props.kind?.description).toContain('verify');
    expect(props.kind?.description).not.toContain('capability');
  });

  it('工具描述逐 action 一段（action=<名> + 必填/可选清单 + 旧面正文），批次标签是 S2b；每个参数的说明点名用它的 action 与必填性', () => {
    for (const name of S2B_NAMES) {
      const routes = DOMAIN_ROUTES_BY_TOOL[name];
      const tool = registry.getTool(name);
      expect(tool).toBeDefined();
      if (!tool) throw new Error('unreachable');
      expect(tool.description).toContain('S2b 域工具化第二批');
      expect(tool.description).toContain(`■ action 清单（${Object.keys(routes).length} 个）`);
      for (const [action, legacy] of Object.entries(routes)) {
        expect(tool.description).toContain(`- action=${action}：`);
        const legacyRegistered = registry.getTool(legacy.name);
        expect(legacyRegistered).toBeDefined();
        for (const key of legacy.inputSchema.required ?? []) {
          expect(propOf(tool, key)?.description).toMatch(new RegExp(`必填：[^。]*\\b${action}\\b`));
        }
        for (const key of Object.keys(legacy.inputSchema.properties ?? {})) {
          if (key === 'scope_token' || key === 'debug') continue;
          const prop = propOf(tool, key);
          expect(prop?.description).toContain(action);
          const legacyDescription = propOf(legacyRegistered as NonNullable<typeof legacyRegistered>, key)?.description;
          if (typeof legacyDescription === 'string') expect(prop?.description).toContain(legacyDescription);
        }
      }
      const actionProp = tool.inputSchema.properties?.action;
      for (const action of Object.keys(routes)) expect(actionProp?.description).toContain(`- ${action}：`);
    }
  });

  it('S2a 四件的说明字节不动（批次标签缺省仍是 S2a 第一批；readOnly 派生式不改它们的读写口径）', () => {
    for (const name of S2A_NAMES) {
      const description = registry.getTool(name)?.description ?? '';
      expect(description).toContain('S2a 域工具化第一批（docs/design/mcp-surface-final-spec.md §2.2）');
      expect(description).not.toContain('S2b 域工具化第二批');
    }
  });

  it('不进枚举的 action 不在描述里当卖点（diagnose / release / create-by-release 只以「旧面无实现」口径出现）', () => {
    const session = registry.getTool('stratix_session')?.description ?? '';
    expect(session).not.toMatch(/- action=diagnose：/);
    expect(session).toContain('diagnose');
    const driver = registry.getTool('stratix_driver')?.description ?? '';
    expect(driver).not.toMatch(/- action=release：/);
    const release = registry.getTool('stratix_release')?.description ?? '';
    expect(release).not.toMatch(/- action=create：/);
    expect(release).toContain('create');
  });
});

/* ────────────────────────── ④ 新旧等价对账 ────────────────────────── */

describe('S2b 域工具 · 新旧等价对账（端到端，JSON-RPC 整帧逐字节）', () => {
  interface Case {
    readonly no: number;
    readonly kind: '读面' | '拒收' | '写面';
    readonly domain: string;
    readonly action: string;
    readonly legacy: string;
    readonly args: Record<string, unknown>;
    readonly note: string;
  }

  const CASES: readonly Case[] = [
    { no: 1, kind: '读面', domain: 'stratix_session', action: 'list', legacy: 'stratix_session_list', args: {}, note: '会话摘要列表（一条互聊）+ next 下一跳' },
    { no: 2, kind: '拒收', domain: 'stratix_session', action: 'get', legacy: 'stratix_session_get', args: { sessionId: 'sess_ghost' }, note: 'session_not_found' },
    { no: 3, kind: '读面', domain: 'stratix_driver', action: 'status', legacy: 'stratix_driver_status', args: {}, note: '活跃驱动者清单（external:mcp）' },
    { no: 4, kind: '拒收', domain: 'stratix_driver', action: 'claim', legacy: 'stratix_driver_claim', args: {}, note: '缺必填 instance / driver：域级放行、旧工具的门拒' },
    { no: 5, kind: '读面', domain: 'stratix_delivery', action: 'unmerged', legacy: 'stratix_unmerged_deliveries', args: {}, note: '未并回交付清单（空）' },
    { no: 6, kind: '拒收', domain: 'stratix_delivery', action: 'merge', legacy: 'stratix_delivery_merge', args: { taskId: 'task_ghost' }, note: '鉴权过后 task_not_found' },
    { no: 7, kind: '读面', domain: 'stratix_release', action: 'drift', legacy: 'stratix_release_drift', args: {}, note: '发版漂移快照（端口桩）' },
    { no: 8, kind: '拒收', domain: 'stratix_release', action: 'deploy', legacy: 'stratix_release_deploy', args: { instance: 'other_instance' }, note: 'illegal_transition：实例不归本端点管' },
    { no: 9, kind: '拒收', domain: 'stratix_executor', action: 'probe', legacy: 'stratix_executor_probe', args: { kind: 'bogus' }, note: 'kind 词表外：invalid_arguments' },
    { no: 10, kind: '拒收', domain: 'stratix_executor', action: 'verify', legacy: 'stratix_executor_verify', args: { kind: ['bogus'] }, note: 'kind 数组含词表外：invalid_arguments' },
    { no: 11, kind: '拒收', domain: 'stratix_executor', action: 'capability', legacy: 'stratix_capability_get', args: { key: 'ghost' }, note: 'capability_not_found（登记表空）' },
    { no: 12, kind: '读面', domain: 'stratix_dispatch', action: 'policy_get', legacy: 'stratix_dispatch_policy_get', args: {}, note: '缺省策略（source=default）' },
    { no: 13, kind: '读面', domain: 'stratix_program', action: 'get', legacy: 'stratix_program_get', args: { programId: 'program_1' }, note: 'program 快照 + 叶子 + 轨迹（服务桩）' },
    { no: 14, kind: '拒收', domain: 'stratix_program', action: 'create', legacy: 'stratix_program_create', args: {}, note: '缺必填 goalText：域级放行、旧工具的门拒' },
    { no: 15, kind: '拒收', domain: 'stratix_session', action: 'interrupt', legacy: 'stratix_session_interrupt', args: { sessionId: 'sess_ghost' }, note: 'session_not_found（不在本进程状态里）' },
    { no: 16, kind: '拒收', domain: 'stratix_session', action: 'resume', legacy: 'stratix_session_resume', args: { sessionId: 'sess_peer' }, note: 'illegal_transition：active 不是被中断的会话' },
    { no: 17, kind: '拒收', domain: 'stratix_dispatch', action: 'policy_set', legacy: 'stratix_dispatch_policy_set', args: { policy: {}, reason: '空策略' }, note: 'dispatch_policy_invalid：策略内容不合规' },
    { no: 18, kind: '写面', domain: 'stratix_driver', action: 'claim', legacy: 'stratix_driver_claim', args: { instance: DEFAULT_INSTANCE_ID, driver: ZHAOYE }, note: '接管驱动权（回执顶层 driver）' },
    { no: 19, kind: '写面', domain: 'stratix_dispatch', action: 'policy_set', legacy: 'stratix_dispatch_policy_set', args: { policy: policyWithPools(), reason: 'S2b 对账：预览不落盘' }, note: '预览 diff（policy_preview，零写）' },
    { no: 20, kind: '写面', domain: 'stratix_program', action: 'create', legacy: 'stratix_program_create', args: { goalText: '把 S2b 七域收进域工具', maxRounds: 3 }, note: '建档（回执顶层 program 视图，id 嵌在 program.id）' },
    { no: 21, kind: '写面', domain: 'stratix_program', action: 'advance', legacy: 'stratix_program_advance', args: { programId: 'program_1' }, note: '聚合推进一轮（回执顶层 program_id）' },
    { no: 22, kind: '写面', domain: 'stratix_release', action: 'deploy', legacy: 'stratix_release_deploy', args: { expectedCommit: SHA_C.slice(0, 7) }, note: '发版（端口桩 + 审计行落临时目录）' },
    { no: 23, kind: '写面', domain: 'stratix_delivery', action: 'merge', legacy: 'stratix_delivery_merge', args: { taskId: 'task_delivered' }, note: 'completed 主路并回（合并端口桩 + 审计行）' },
  ];

  it('读面 / 拒收面：同一宿主两侧各跑一遍，回执逐字节一致（17 条）', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    try {
      const cases = CASES.filter((c) => c.kind !== '写面');
      expect(cases).toHaveLength(17);
      for (const testCase of cases) {
        const viaLegacy = await callTool(sharedServer, testCase.legacy, testCase.args);
        const viaDomain = await callTool(sharedServer, testCase.domain, { action: testCase.action, ...testCase.args });
        expect(`${testCase.no}: ${viaDomain}`).toBe(`${testCase.no}: ${viaLegacy}`);
        expect(viaLegacy).toContain('"ok":');
      }
    } finally {
      dateSpy.mockRestore();
    }
  });

  it('写面：孪生宿主（同一夹具 + 固定时钟；两份宿主先后跑、不同时活）两侧各跑一遍，回执逐字节一致且 ok:true（6 条）', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    const runOnFresh = async (run: (server: McpServer, bundle: Bundle) => Promise<string>): Promise<string> => {
      resetBus();
      const bundle = makeBundle();
      try {
        return await run(createMcpServer({ host: bundle.host, registry: buildToolRegistry(LEGACY_REGISTRY_SPECS) }), bundle);
      } finally {
        bundle.dispose();
        resetBus();
      }
    };
    try {
      const cases = CASES.filter((c) => c.kind === '写面');
      expect(cases).toHaveLength(6);
      for (const testCase of cases) {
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

  it('会话写面真链路：stratix_session_interrupt 与 stratix_session{action:interrupt} 在孪生真链路（sql.js + runtime）上整帧一致', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    const runOnFresh = async (run: (server: McpServer) => Promise<string>): Promise<string> => {
      resetBus();
      const harness = await makeSessionHarness();
      try {
        const created = harness.session.createSession({ kind: 'peer_chat', participants: ['agent-a', 'agent-b'] });
        expect(created?.id).toBe(PEER_SESSION_ID);
        return await run(createMcpServer({ host: harness.host, registry: buildToolRegistry(LEGACY_REGISTRY_SPECS) }));
      } finally {
        harness.stop();
        resetBus();
      }
    };
    try {
      const legacy = await runOnFresh((server) => callTool(server, 'stratix_session_interrupt', { sessionId: PEER_SESSION_ID }));
      const domain = await runOnFresh((server) => callTool(server, 'stratix_session', { action: 'interrupt', sessionId: PEER_SESSION_ID }));
      expect(domain).toBe(legacy);
      expect(legacy).toContain('"status":"interrupted"');
    } finally {
      dateSpy.mockRestore();
    }
  }, 60_000);

  it('未知字段：两面同为 invalid_arguments、message 同为「参数 bogus 不是已知字段」（域面在域级门就拒，hint 列的是域级键集）', async () => {
    const viaDomain = await callTool(sharedServer, 'stratix_driver', { action: 'status', bogus: 1 });
    const viaLegacy = await callTool(sharedServer, 'stratix_driver_status', { bogus: 1 });
    const domain = JSON.parse(viaDomain) as { result: { isError: boolean; structuredContent: { error: { code: string; message: string } } } };
    const legacy = JSON.parse(viaLegacy) as { result: { isError: boolean; structuredContent: { error: { code: string; message: string } } } };
    expect(domain.result.isError).toBe(true);
    expect(domain.result.structuredContent.error.code).toBe('invalid_arguments');
    expect(domain.result.structuredContent.error.message).toBe('参数 bogus 不是已知字段');
    expect(legacy.result.structuredContent.error).toMatchObject({ code: 'invalid_arguments', message: '参数 bogus 不是已知字段' });
  });

  it('「别的 action 的参数」按未知字段拒收，文案与旧面同一道门（policy_set 的 reason 带给 policy_get）', async () => {
    const viaDomain = await callTool(sharedServer, 'stratix_dispatch', { action: 'policy_get', reason: 'x' });
    const viaLegacy = await callTool(sharedServer, 'stratix_dispatch_policy_get', { reason: 'x' });
    expect(viaDomain).toBe(viaLegacy);
  });

  it('缺 action / 未知 action：域级门拒收（invalid_arguments）；下划线拼写照收（session_id 与 sessionId 同一结论）', async () => {
    const missing = JSON.parse(await callTool(sharedServer, 'stratix_program', {})) as { result: { isError: boolean } };
    expect(missing.result.isError).toBe(true);
    for (const [name, action] of [['stratix_session', 'diagnose'], ['stratix_driver', 'release'], ['stratix_release', 'create']] as const) {
      const unknown = JSON.parse(await callTool(sharedServer, name, { action })) as {
        result: { isError: boolean; structuredContent: { error: { code: string } } };
      };
      expect(unknown.result.isError).toBe(true);
      expect(unknown.result.structuredContent.error.code).toBe('invalid_arguments');
    }
    const snake = await callTool(sharedServer, 'stratix_session', { action: 'get', session_id: 'sess_ghost' });
    const camel = await callTool(sharedServer, 'stratix_session', { action: 'get', sessionId: 'sess_ghost' });
    expect(snake).toBe(camel);
  });
});

/* ────────────────────────── ⑤ v3 信封 ────────────────────────── */

describe('S2b 域工具 · v3 信封（七域 × ≥2 action 真实调用）', () => {
  const v3Server = (host: McpHost): McpServer =>
    createMcpServer({ host, registry: buildToolRegistry(LEGACY_REGISTRY_SPECS), v3Envelope: true });

  /** 走 v3 面调一次，取 structuredContent。 */
  async function callV3(server: McpServer, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = (await server.handlePayload({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    })) as { result: { isError?: boolean; structuredContent: Record<string, unknown> } };
    return response.result.structuredContent;
  }

  /** 读面信封形状：ok + envelope_at，载荷展平（无 data 包装），且不桥接具名主键。 */
  function expectReadEnvelope(v3: Record<string, unknown>, ...flattenedKeys: string[]): void {
    expect(v3['ok']).toBe(true);
    expect(String(v3['envelope_at'])).toMatch(/Z$/);
    expect(v3).not.toHaveProperty('data');
    for (const key of flattenedKeys) expect(v3).toHaveProperty(key);
    for (const named of ['sessionId', 'driverName', 'taskId', 'programId', 'releaseId']) expect(v3).not.toHaveProperty(named);
  }

  it('桥接表按 S1 §1.1 口径核对回执实况：session 三写面 / delivery.merge 进表，program.create 改指嵌套源，读面与无主键动作不进表', () => {
    expect(Object.keys(STRATIX_V3_KEY_SOURCES).sort()).toEqual(Object.keys(STRATIX_V3_DOMAIN_ACTIONS).sort());
    expect(STRATIX_V3_KEY_SOURCES['session.fork']).toEqual({ source: 'snake', key: 'session_id' });
    expect(STRATIX_V3_KEY_SOURCES['session.resume']).toEqual({ source: 'snake', key: 'session_id' });
    expect(STRATIX_V3_KEY_SOURCES['delivery.merge']).toEqual({ source: 'snake', key: 'task_id' });
    expect(STRATIX_V3_KEY_SOURCES['program.create']).toEqual({ source: 'nested', path: ['program', 'id'] });
    expect(STRATIX_V3_DOMAIN_ACTIONS['driver.claim']).toBe('driverName');
    // 读面（list / get / status / unmerged / drift / probe / verify / capability / policy_get）与无主键动作
    //   （release.deploy / dispatch.policy_set）不进表：不立假契约。
    for (const action of [
      'session.list', 'session.get', 'driver.status', 'delivery.unmerged', 'release.deploy', 'release.drift',
      'executor.probe', 'executor.verify', 'executor.capability', 'dispatch.policy_get', 'dispatch.policy_set', 'program.get',
    ]) {
      expect(STRATIX_V3_DOMAIN_ACTIONS[action]).toBeUndefined();
    }
    // 嵌套源：program.id 取到才加 programId；缺 program 段 ⇒ 宁缺勿假。
    const nested = buildV3SuccessEnvelope('program.create', { program: { id: 'program_9', goal_phase: 'climbing' }, next: 'n' });
    expect(nested.programId).toBe('program_9');
    expect(buildV3SuccessEnvelope('program.create', { next: 'n' }).programId).toBeUndefined();
    expect(buildV3SuccessEnvelope('program.create', { program: { id: '' } }).programId).toBeUndefined();
  });

  it('域工具按本次 action 解析「域.动作」：stratix_driver{claim} → driver.claim、stratix_program{create} → program.create；注册项 verb 是整张清单', () => {
    const registry = buildToolRegistry(LEGACY_REGISTRY_SPECS);
    const driver = registry.getTool('stratix_driver') ?? { name: '', domain: '' };
    expect(domainActionOfCall(driver, { action: 'claim' })).toBe('driver.claim');
    expect(domainActionOfCall(driver, { action: 'status' })).toBe('driver.status');
    expect(domainActionOfCall(driver, { action: 'release' })).toBeNull();
    expect(domainActionOfCall(driver, {})).toBeNull();
    expect(domainActionOfCall(registry.getTool('stratix_program') ?? { name: '', domain: '' }, { action: 'create' })).toBe('program.create');
    // 七域每个 action 都能解析出「域.动作」，且旧工具的 domain+verb 与之同形（除 delivery / dispatch 两域按域工具的域命名）。
    for (const name of S2B_NAMES) {
      const tool = registry.getTool(name);
      for (const action of Object.keys(DOMAIN_ROUTES_BY_TOOL[name])) {
        const resolved = domainActionOfCall(tool ?? { name: '', domain: '' }, { action });
        expect(resolved).toBe(`${tool?.domain}.${action}`);
      }
    }
  });

  it('session：interrupt 写面桥接 sessionId + state=interrupted；resume 拒收 → invalid_transition；fork 拒收 → not_found；list 读面只加 envelope_at', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    resetBus();
    const harness = await makeSessionHarness();
    try {
      const created = harness.session.createSession({ kind: 'peer_chat', participants: ['agent-a', 'agent-b'] });
      expect(created?.id).toBe(PEER_SESSION_ID);
      const server = v3Server(harness.host);
      const interrupted = await callV3(server, 'stratix_session', { action: 'interrupt', sessionId: PEER_SESSION_ID });
      expect(interrupted['ok']).toBe(true);
      expect(interrupted['sessionId']).toBe(PEER_SESSION_ID);
      expect(interrupted['session_id']).toBe(PEER_SESSION_ID);
      expect(interrupted['state']).toBe('interrupted');
      expect(String(interrupted['envelope_at'])).toMatch(/Z$/);
      // 已中断的会话再中断：illegal_transition → 五码 invalid_transition。
      const again = await callV3(server, 'stratix_session', { action: 'interrupt', sessionId: PEER_SESSION_ID });
      expect(again).toMatchObject({ ok: false, code: 'invalid_transition' });
    } finally {
      harness.stop();
      resetBus();
      dateSpy.mockRestore();
    }
    const server = v3Server(sharedHost);
    const resumed = await callV3(server, 'stratix_session', { action: 'resume', sessionId: 'sess_peer' });
    expect(resumed).toMatchObject({ ok: false, code: 'invalid_transition' });
    expect(String(resumed['envelope_at'])).toMatch(/Z$/);
    const forked = await callV3(server, 'stratix_session', { action: 'fork', sessionId: 'sess_ghost' });
    expect(forked).toMatchObject({ ok: false, code: 'not_found' });
    const forkedKind = await callV3(server, 'stratix_session', { action: 'fork', sessionId: 'sess_run' });
    // unsupported_kind 不在五码映射表内 ⇒ 映射表外原样透传（不投影、不吞形状）。
    expect(forkedKind).toMatchObject({ ok: false, error: { code: 'unsupported_kind' } });
    expect(forkedKind).not.toHaveProperty('envelope_at');
    const listed = await callV3(server, 'stratix_session', { action: 'list' });
    expectReadEnvelope(listed, 'sessions', 'limit', 'offset', 'next');
  });

  it('driver：claim 写面桥接 driverName（源键 driver 原样保留）；status 读面只加 envelope_at（清单不桥接）', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    const bundle = makeBundle();
    try {
      const server = v3Server(bundle.host);
      const claimed = await callV3(server, 'stratix_driver', { action: 'claim', instance: DEFAULT_INSTANCE_ID, driver: ZHAOYE });
      expect(claimed['ok']).toBe(true);
      expect(claimed['driverName']).toBe(ZHAOYE);
      expect(claimed['driver']).toBe(ZHAOYE);
      expect(claimed['previous_driver']).toBe('external:mcp');
      expect(claimed).not.toHaveProperty('state');
      const status = await callV3(server, 'stratix_driver', { action: 'status' });
      // driver.status 的旧面 data 是**数组**（清单）⇒ S1 信封的展平规则对非对象载荷取 {}（既有行为，本单不改）：
      //   v3 面只剩 ok + envelope_at —— 如实断言现状，清单载荷在 v3 面的投影归 S3 核对面。
      expect(status).toEqual({ ok: true, envelope_at: expect.any(String) });
      expect(String(status['envelope_at'])).toMatch(/Z$/);
    } finally {
      bundle.dispose();
      dateSpy.mockRestore();
    }
  });

  it('delivery：merge 写面桥接 taskId + state=merged；unmerged 读面只加 envelope_at', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    const bundle = makeBundle();
    try {
      const server = v3Server(bundle.host);
      const merged = await callV3(server, 'stratix_delivery', { action: 'merge', taskId: 'task_delivered' });
      expect(merged['ok']).toBe(true);
      expect(merged['taskId']).toBe('task_delivered');
      expect(merged['task_id']).toBe('task_delivered');
      expect(merged['state']).toBe('merged');
      const unmerged = await callV3(server, 'stratix_delivery', { action: 'unmerged' });
      expectReadEnvelope(unmerged);
    } finally {
      bundle.dispose();
      dateSpy.mockRestore();
    }
  });

  it('release：deploy 写面 ok + state=deployed（回执无 release 实体主键 ⇒ 不桥接 releaseId）；drift 读面只加 envelope_at', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    const bundle = makeBundle();
    try {
      const server = v3Server(bundle.host);
      const deployed = await callV3(server, 'stratix_release', { action: 'deploy', expectedCommit: SHA_C.slice(0, 7) });
      expect(deployed['ok']).toBe(true);
      expect(deployed['state']).toBe('deployed');
      expect(deployed).not.toHaveProperty('releaseId');
      const drifted = await callV3(server, 'stratix_release', { action: 'drift' });
      expectReadEnvelope(drifted, 'runtime_commit', 'in_sync');
    } finally {
      bundle.dispose();
      dateSpy.mockRestore();
    }
  });

  it('executor：capability 读面只加 envelope_at、未知 key → not_found；probe / verify 词表外 → invalid_arguments 映射表外原样透传', async () => {
    const server = v3Server(sharedHost);
    const listed = await callV3(server, 'stratix_executor', { action: 'capability' });
    expectReadEnvelope(listed, 'records', 'total');
    const ghost = await callV3(server, 'stratix_executor', { action: 'capability', key: 'ghost' });
    expect(ghost).toMatchObject({ ok: false, code: 'not_found' });
    for (const [action, args] of [['probe', { kind: 'bogus' }], ['verify', { kind: ['bogus'] }]] as const) {
      const rejected = await callV3(server, 'stratix_executor', { action, ...args });
      expect(rejected).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
      expect(rejected).not.toHaveProperty('envelope_at');
    }
  });

  it('dispatch：policy_get 读面只加 envelope_at；policy_set 预览回执 state=policy_preview（无主键不桥接）；非活跃 driver → precondition', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    const bundle = makeBundle();
    try {
      const server = v3Server(bundle.host);
      const got = await callV3(server, 'stratix_dispatch', { action: 'policy_get' });
      expectReadEnvelope(got, 'policy', 'source');
      const preview = await callV3(server, 'stratix_dispatch', {
        action: 'policy_set',
        policy: policyWithPools(),
        reason: 'S2b v3 面预览',
      });
      expect(preview['ok']).toBe(true);
      expect(preview['state']).toBe('policy_preview');
      expect(preview).not.toHaveProperty('taskId');
      const rejected = await callV3(server, 'stratix_dispatch', { action: 'policy_get', driver: 'external:nobody' });
      expect(rejected).toMatchObject({ ok: false, code: 'precondition' });
    } finally {
      bundle.dispose();
      dateSpy.mockRestore();
    }
  });

  it('program：create 写面从嵌套源 program.id 桥接 programId；advance 写面从顶层 program_id 桥接 programId；get 读面不桥接', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    const bundle = makeBundle();
    try {
      const server = v3Server(bundle.host);
      const created = await callV3(server, 'stratix_program', { action: 'create', goalText: '把 S2b 七域收进域工具', maxRounds: 3 });
      expect(created['ok']).toBe(true);
      expect(created['programId']).toBe('program_1');
      expect(created).not.toHaveProperty('program_id');
      expect((created['program'] as Record<string, unknown>)['id']).toBe('program_1');
      const advanced = await callV3(server, 'stratix_program', { action: 'advance', programId: 'program_1' });
      expect(advanced['ok']).toBe(true);
      expect(advanced['programId']).toBe('program_1');
      expect(advanced['program_id']).toBe('program_1');
      const got = await callV3(server, 'stratix_program', { action: 'get', programId: 'program_1' });
      expectReadEnvelope(got, 'program_id', 'program', 'leaves');
      const missing = await callV3(server, 'stratix_program', { action: 'get', programId: 'program_ghost' });
      expect(missing).toMatchObject({ ok: false, code: 'not_found' });
    } finally {
      bundle.dispose();
      dateSpy.mockRestore();
    }
  });
});

/* ────────────────────────── ⑥ 默认面金丝雀 ────────────────────────── */

describe('S2b 域工具 · 默认面金丝雀复测（旧面无 v3 键）', () => {
  it('七域 19 件旧工具在无开关的 server 上：回执没有 envelope_at，也没有任何 v3 具名主键', async () => {
    const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(FIXED_AT);
    /** 每件旧工具一条安全入参（读面 / 拒收面为主；写面用会落临时目录的孪生宿主）。 */
    const safeArgs: Readonly<Record<string, Record<string, unknown>>> = {
      stratix_session_list: {},
      stratix_session_get: { sessionId: 'sess_ghost' },
      stratix_session_interrupt: { sessionId: 'sess_ghost' },
      stratix_session_resume: { sessionId: 'sess_peer' },
      stratix_session_fork: { sessionId: 'sess_ghost' },
      stratix_driver_status: {},
      stratix_driver_claim: { instance: DEFAULT_INSTANCE_ID, driver: ZHAOYE },
      stratix_delivery_merge: { taskId: 'task_delivered' },
      stratix_unmerged_deliveries: {},
      stratix_release_deploy: { expectedCommit: SHA_C.slice(0, 7) },
      stratix_release_drift: {},
      stratix_executor_probe: { kind: 'bogus' },
      stratix_executor_verify: { kind: ['bogus'] },
      stratix_capability_get: {},
      stratix_dispatch_policy_get: {},
      stratix_dispatch_policy_set: { policy: {}, reason: 'x' },
      stratix_program_create: { goalText: '默认面金丝雀' },
      stratix_program_get: { programId: 'program_1' },
      stratix_program_advance: { programId: 'program_1' },
    };
    const legacyNames = new Set(S2B_NAMES.flatMap((name) => Object.values(DOMAIN_ROUTES_BY_TOOL[name]).map((tool) => tool.name)));
    expect(legacyNames.size).toBe(19);
    expect(Object.keys(safeArgs).sort()).toEqual([...legacyNames].sort());
    try {
      const bundle = makeBundle();
      const server = createMcpServer({ host: bundle.host, registry: buildToolRegistry(LEGACY_REGISTRY_SPECS) });
      try {
        for (const name of legacyNames) {
          const frame = await callTool(server, name, safeArgs[name]);
          expect(frame).toContain('"ok":');
          expect(frame).not.toContain('envelope_at');
          const parsed = JSON.parse(frame) as { result: { structuredContent: Record<string, unknown> } };
          for (const named of ['sessionId', 'driverName', 'taskId', 'programId', 'releaseId', 'state']) {
            expect(parsed.result.structuredContent).not.toHaveProperty(named);
          }
        }
      } finally {
        bundle.dispose();
      }
    } finally {
      dateSpy.mockRestore();
    }
  });
});
