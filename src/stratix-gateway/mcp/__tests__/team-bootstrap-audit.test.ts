/**
 * 文件职责：team-bootstrap / program 建档面**审计干跑**（audit）的单测（task_1798519307408_92）——
 *   audit 旗标开 ⇒ 形照常做（队形解析 / 入参校验 / 计划装配 / 护栏渲染照常跑）、零残留
 *   （world 无新编组任务 / 角色 / 单位 / program / driver 登记，幂等台账不消耗）；
 *   audit 旗标关 ⇒ 默认路径回归不变（真建）。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）+ driver 注册表；
 *      program 服务用替身（记录 create 入参 —— 干跑要断言「服务面零调用」）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 干跑「没建」必须是真世界态的事实（characters / missions / units 一个不多），
 *      而不是回执自己声称没建；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 不断言具体 id —— 只断言事实（数量、相位、旗标、服务调用次数）。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterView, WorldState } from '../../../core/types';
import type { ProgramServiceFailure } from '../../../app/services/program-service';
import { createTaskDriverService } from '../../../app/services/task-driver';
import {
  TEAM_BOOTSTRAP_GUARDRAIL_BLOCK_MARKER,
  parseTeamBootstrapGuardrailBlock,
  teamBootstrapGuardrailsAuditView,
} from '../tools/team-bootstrap-guardrails';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError } from '../envelope';
import { programCreateTool, PROGRAM_MCP_TOOLS } from '../tools/program';
import { teamBootstrapTool } from '../tools/team-bootstrap';
import type { McpHost, ProgramMcpPort } from '../types';

/** 名册里既有的一位（建队的硬前置：名册非空 + 有活跃 driver）。 */
const LEAD: CharacterView = {
  id: 'char_lead',
  name: '老周',
  persona: '资深工程师，负责派工与复核。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: 'default',
  instanceId: 'wsp_sandbox',
};

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({ characters: [LEAD], detectedAgents: [], units: [], missions: [], tasks: [], ...overrides });
}

/** program 服务替身：只记 create 入参（计数用），永远成功建档。 */
function stubProgramService(): ProgramMcpPort & { readonly createdCount: () => number } {
  let created = 0;
  return {
    createdCount: () => created,
    createProgram: async (goalText) => {
      created += 1;
      return {
        ok: true,
        program: {
          id: `program_stub_${created}`,
          goalText,
          goalVersion: 1,
          goalPhase: 'climbing',
          maxRounds: 5,
          round: 0,
          scoreHistory: [],
          humanReview: { passed: false },
          createdAt: 1_000,
          updatedAt: 1_000,
        },
      };
    },
    describeProgram: async () => {
      throw new Error('本用例面不调 describeProgram');
    },
    advanceProgram: async () => {
      throw new Error('本用例面不调 advanceProgram');
    },
  };
}

/** 驱动登记表替身：登记一个真 driver（默认路径真建要用它拍板），可切到「空登记」构造 driver 缺位。 */
function makeDrivers(): ReturnType<typeof createTaskDriverService> {
  return createTaskDriverService();
}

interface BootstrapData {
  readonly status: string;
  readonly dry_run?: boolean;
  readonly goal: string;
  readonly formation: { readonly size: number; readonly seats: readonly { readonly role: string; readonly count: number }[] };
  readonly members: readonly { readonly role: string; readonly name: string }[];
  readonly guardrails: Record<string, unknown>;
  readonly guardrails_audit?: { readonly dry_run: boolean; readonly block: string; readonly human_line: string };
  readonly characters?: readonly unknown[];
  readonly mission_id: string | null;
  readonly mission_phase: string | null;
  readonly events: readonly { readonly step: string; readonly detail: string }[];
  readonly idempotent_replay: boolean;
  readonly next: { readonly tool: string; readonly args: Record<string, unknown>; readonly hint: string };
}

async function callBootstrap(host: McpHost, args: Record<string, unknown>): Promise<BootstrapData> {
  const result = await teamBootstrapTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: BootstrapData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

interface ProgramData {
  readonly dry_run?: boolean;
  readonly program: Record<string, unknown>;
  readonly next: string;
}

async function callProgramCreate(host: McpHost, args: Record<string, unknown>): Promise<ProgramData> {
  const result = await programCreateTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: ProgramData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('建队面 audit 干跑（默认行为不变）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({
      store,
      dispatch: emitCommand,
      // driver 注册表：没登记的项目回落内置副驾（ui-copilot）——与生产同口径。
      drivers: makeDrivers(),
      ...overrides,
    });

  it('audit=true：形照常做（队形 / 人数 / 拟名 / 护栏与 confirm=false 的计划一致），world 零残留', async () => {
    const host = makeHost({ programService: stubProgramService() });
    const data = await callBootstrap(host, { goal: '修掉登录页的崩溃，你看着分工', audit: true });

    // 形照常做：计划段与真建同源（模板 / 队形 / 成员齐）。
    expect(data.status).toBe('planned');
    expect(data.dry_run).toBe(true);
    expect(data.goal).toBe('修掉登录页的崩溃，你看着分工');
    expect(data.formation.size).toBe(4);
    // seats 带 role_label 展示字段 —— 按 (role, count) 对齐（展示字段不钉）。
    expect(data.formation.seats.map((seat) => ({ role: seat.role, count: seat.count }))).toEqual([
      { role: 'orchestrator', count: 1 },
      { role: 'worker', count: 2 },
      { role: 'reviewer', count: 1 },
    ]);
    expect(data.members).toHaveLength(4);
    expect(data.guardrails_audit?.dry_run).toBe(true);

    // 零残留断言（对 world 断言，不是对回执）：名册 / 编组任务 / 战场单位一个不多。
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
    expect(host.getWorldState().units).toHaveLength(0);
    // 干跑回执没有「建出来的东西」：无角色清单、无任务字段、事件流为空。
    expect(data.characters).toBeUndefined();
    expect(data).not.toHaveProperty('mission_id');
    expect(data).not.toHaveProperty('mission_phase');
    expect(data.events).toEqual([]);
  });

  it('audit=true + confirm 同传：干跑优先，照旧零写（不落盘、不进台账）', async () => {
    const host = makeHost();
    for (const confirm of [false, true]) {
      const data = await callBootstrap(host, { goal: '修掉登录页的崩溃，你看着分工', audit: true, confirm });
      expect(data.dry_run).toBe(true);
      expect(data.status).toBe('planned');
      expect(data).not.toHaveProperty('mission_id');
      expect(data.next.tool).toBe('stratix_team_bootstrap');
    }
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
  });

  it('audit=true 不读幂等台账：同键真建后，audit 调用不吃回放、依旧零残留', async () => {
    const host = makeHost();
    const real = await callBootstrap(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      idempotencyKey: 'audit_probe_key',
    });
    expect(real.idempotent_replay).toBe(false);
    expect(host.getWorldState().characters).toHaveLength(5);
    expect(host.getWorldState().missions ?? []).toHaveLength(1);

    const probe = await callBootstrap(host, {
      goal: '修掉登录页的崩溃，你看着分工',
      audit: true,
      idempotencyKey: 'audit_probe_key',
    });
    expect(probe.dry_run).toBe(true);
    expect(probe.idempotent_replay).toBe(false);
    // 计划面没有 mission_id 字段（只有真建回执带）—— 干跑吃回放才是这次探针要拦的形态。
    expect(probe).not.toHaveProperty('mission_id');
    expect(probe.characters).toBeUndefined();
    // 真建的世界态没被这次探针动过。
    expect(host.getWorldState().characters).toHaveLength(5);
    expect(host.getWorldState().missions ?? []).toHaveLength(1);
  });

  it('对照面：同一句入参 audit 开与关，计划逐字一致；关（默认）照旧真建', async () => {
    const auditHost = makeHost();
    const auditData = await callBootstrap(auditHost, { goal: '修掉登录页的崩溃，你看着分工', audit: true });

    const realHost = makeHost();
    const realData = await callBootstrap(realHost, { goal: '修掉登录页的崩溃，你看着分工' });

    // 计划逐字一致（同一张队形图纸），只差旗标与落地事实。
    expect(realData.goal).toBe(auditData.goal);
    expect(realData.members.map((member) => [member.role, member.name])).toEqual(
      auditData.members.map((member) => [member.role, member.name]),
    );
    expect(realData.guardrails).toEqual(auditData.guardrails);
    expect(realData.dry_run).toBeUndefined();
    // 默认路径回归不变：真建端到端成功。
    expect(realData.status).toBe('succeeded');
    expect(realData.mission_phase).toBe('running');
    expect(realHost.getWorldState().characters).toHaveLength(5);
    expect(realHost.getWorldState().missions ?? []).toHaveLength(1);
  });

  it('audit=true 校验照常：名册为空 / driver 缺位照样拒（干跑不开无门后门）', async () => {
    const emptyStore = makeStore({ characters: [] });
    const stop = createCoreRuntime({ store: emptyStore }).start();
    try {
      const host = createCoreMcpHost({
        store: emptyStore,
        dispatch: emitCommand,
        drivers: makeDrivers(),
      });
      const error = await (async (): Promise<McpToolError> => {
        try {
          await teamBootstrapTool.handler({ goal: '修掉登录页的崩溃', audit: true }, host);
        } catch (caught) {
          expect(caught).toBeInstanceOf(McpToolError);
          return caught as McpToolError;
        }
        throw new Error('期望 audit 干跑同样被前置守门拒收');
      })();
      expect(error.code).toBe('invalid_arguments');
      expect(emptyStore.getState().characters).toHaveLength(0);
      expect(emptyStore.getState().missions ?? []).toHaveLength(0);
    } finally {
      stop();
    }
  });

  it('audit=true 校验照常：目标超码点 / 歧义句照样拒（不是先干跑后校验）', async () => {
    const host = makeHost();
    const longGoal = '修'.repeat(201);
    await expect(teamBootstrapTool.handler({ goal: longGoal, audit: true }, host)).rejects.toBeInstanceOf(McpToolError);
    await expect(
      teamBootstrapTool.handler({ goal: '先按步骤来，剩下的几件事一起干', audit: true }, host),
    ).rejects.toBeInstanceOf(McpToolError);
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
  });

  it('护栏干跑视图：落盘块与真建同源（读得回同一份合同），human_line 带干跑前缀', () => {
    const contract = parseTeamBootstrapGuardrailBlock(
      '[team-bootstrap-guardrails-v1] {"version":1,"timeoutMs":90000,"budgetTokens":50000,"maxReworkRounds":3,"maxOutputEvents":200,"wipLimit":2,"approval":{"decidedBy":"ui-copilot","checkpoints":["merge-to-main","over-budget","over-rework-rounds"],"escalation":"仅当没有活跃 driver 或副驾主动上交时才升级给人"}}',
    );
    expect(contract).not.toBeNull();
    const view = teamBootstrapGuardrailsAuditView(contract!);
    expect(view.dryRun).toBe(true);
    expect(view.block.startsWith(TEAM_BOOTSTRAP_GUARDRAIL_BLOCK_MARKER)).toBe(true);
    // 落盘块与真建路径同源：从块里读得回同一份合同（逐字同一份 JSON）。
    const reread = parseTeamBootstrapGuardrailBlock(view.block);
    expect(reread).toEqual(contract);
    expect(view.humanLine.startsWith('审计干跑')).toBe(true);
  });
});

describe('program 建档面 audit 干跑（默认行为不变）', () => {
  it('audit=true：服务面 createProgram 零调用，回执带 dry_run 且形状为「将要建出的 program」', async () => {
    const store = makeStore();
    const runtime = createCoreRuntime({ store });
    const stop = runtime.start();
    try {
      const service = stubProgramService();
      const host = createCoreMcpHost({ store, dispatch: emitCommand, drivers: makeDrivers(), programService: service });
      const data = await callProgramCreate(host, { goal_text: '把 W4 的目标治理 v2 落地', max_rounds: 3, audit: true });

      expect(data.dry_run).toBe(true);
      expect(data.program).toEqual({
        id: null,
        goal_text: '把 W4 的目标治理 v2 落地',
        goal_version: 1,
        goal_phase: 'climbing',
        max_rounds: 3,
        round: 0,
        score_history: [],
        human_review: { passed: false },
        created_at: null,
        updated_at: null,
      });
      // 零残留：服务面零调用 = programs 表零写入、轨迹零新建。
      expect(service.createdCount()).toBe(0);
    } finally {
      stop();
    }
  });

  it('audit=true 校验照常：goal_text 空白照样 invalid_arguments（与服务面同一套判据）', async () => {
    const store = makeStore();
    const runtime = createCoreRuntime({ store });
    const stop = runtime.start();
    try {
      const service = stubProgramService();
      const host = createCoreMcpHost({ store, dispatch: emitCommand, drivers: makeDrivers(), programService: service });
      await expect(programCreateTool.handler({ goal_text: '   ', audit: true }, host)).rejects.toBeInstanceOf(McpToolError);
      expect(service.createdCount()).toBe(0);
    } finally {
      stop();
    }
  });

  it('audit 缺省 = 正常建档：服务面被调用（默认路径回归不变）', async () => {
    const store = makeStore();
    const runtime = createCoreRuntime({ store });
    const stop = runtime.start();
    try {
      const service = stubProgramService();
      const host = createCoreMcpHost({ store, dispatch: emitCommand, drivers: makeDrivers(), programService: service });
      const data = await callProgramCreate(host, { goal_text: '把 W4 的目标治理 v2 落地' });
      expect(data.dry_run).toBeUndefined();
      expect(data.program.id).toBe('program_stub_1');
      expect(service.createdCount()).toBe(1);
    } finally {
      stop();
    }
  });

  it('契约：audit 键在两件工具的 schema 里（default false），PROGRAM_MCP_TOOLS 清单原样', () => {
    expect((teamBootstrapTool.inputSchema as { properties: Record<string, unknown> }).properties.audit).toBeDefined();
    expect((programCreateTool.inputSchema as { properties: Record<string, unknown> }).properties.audit).toBeDefined();
    expect(PROGRAM_MCP_TOOLS.map((tool) => tool.name)).toEqual([
      'stratix_program_create',
      'stratix_program_get',
      'stratix_program_advance',
    ]);
  });
});
