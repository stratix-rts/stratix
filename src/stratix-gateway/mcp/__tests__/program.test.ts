/**
 * 文件职责：program 三件 MCP 工具（SAC W4：stratix_program_create / _get / _advance）的协议层验收。
 * 输入：真 MCP server + 真工具 + program 服务替身（只记录入参、回调用方给的结果面）——
 *   聚合裁决 / 人审证据装载 / 泵语义在 app/__tests__/program-service.test.ts 与 core/goal 用真服务验，
 *   这里只验「参数门 / 码与 details 映射 / 回执形状 / 白名单」不撒谎。
 * 禁止事项：
 *   1. 在这里重验聚合裁决与人审翻节点 —— 那是 core/goal/program-climb 与服务层的语义；
 *   2. 绕开 server 直接调 handler 冒充「入口」—— args 门与作用域守门必须经 tools/call。
 */

import type { ProgramState } from '../../../core/goal';
import { MCP_ERROR_CATALOG, type McpErrorPayload } from '../envelope';
import { ATLAS_COPILOT_MCP_TOOL_NAMES } from '../copilot';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { PROGRAM_MCP_TOOLS } from '../tools/program';
import type {
  ProgramAdvanceOutcome,
  ProgramCreateOutcome,
  ProgramDescribeOutcome,
  ProgramServiceFailure,
} from '../../../app/services/program-service';
import { createStore } from '../../../core/store';
import type { McpHost, ProgramMcpPort, ToolSpec } from '../types';

/* ------------------------------------------------------------------ *
 * 替身与入口
 * ------------------------------------------------------------------ */

interface StubCalls {
  readonly create: ReadonlyArray<{ readonly goalText: string; readonly maxRounds: number | null }>;
  readonly describe: readonly string[];
  readonly advance: ReadonlyArray<{ readonly programId: string; readonly humanReviewRef: string | null }>;
}

/** program 快照夹具（与 create / advance 回执里的形状同构）。 */
function programOf(patch: Partial<ProgramState> = {}): ProgramState {
  return {
    id: 'program_1',
    goalText: '把 W4 的目标治理 v2 落地',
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

/** program 服务替身：记录入参，按调用回给定结果面（缺省 = 各自的成功回执）。 */
function stubProgramService(options: {
  create?: ProgramCreateOutcome | ProgramServiceFailure;
  describe?: ProgramDescribeOutcome | ProgramServiceFailure;
  advance?: ProgramAdvanceOutcome | ProgramServiceFailure;
} = {}): ProgramMcpPort & { readonly calls: StubCalls } {
  const create: Array<{ goalText: string; maxRounds: number | null }> = [];
  const describe: string[] = [];
  const advance: Array<{ programId: string; humanReviewRef: string | null }> = [];
  return {
    calls: { create, describe, advance },
    createProgram: async (goalText, maxRounds) => {
      create.push({ goalText, maxRounds: maxRounds ?? null });
      return (
        options.create ?? {
          ok: true,
          program: programOf({ round: 0, scoreHistory: [], createdAt: 1_000, updatedAt: 1_000 }),
        }
      );
    },
    describeProgram: async (programId) => {
      describe.push(programId);
      return (
        options.describe ?? {
          ok: true,
          programId,
          program: programOf(),
          leaves: [{ id: 'task_a', state: 'completed', score: 70 }, { id: 'task_b', state: 'running' }],
          trailTail: [{ round: 1, goalVersion: 1, score: 70, action: 'advance', leaves: 2, converged: 1, at: 2_000 }],
          trailFile: `/data/program-artifacts/${programId}/program-trail.jsonl`,
        }
      );
    },
    advanceProgram: async (programId, humanReviewRef) => {
      advance.push({ programId, humanReviewRef: humanReviewRef ?? null });
      return (
        options.advance ?? {
          ok: true,
          programId,
          action: 'advance',
          score: 70,
          program: programOf(),
          leafSummary: { total: 2, converged: 1, climbing: 1 },
        }
      );
    },
  };
}

function stubHost(programService?: ProgramMcpPort): McpHost {
  const host: McpHost = {
    getWorldState: () => createStore().getState(),
    dispatchCommand: () => undefined,
    ...(programService ? { programService } : {}),
  };
  return host;
}

function serverOf(host: McpHost, tools: readonly ToolSpec[] = PROGRAM_MCP_TOOLS): McpServer {
  return createMcpServer({ host, registry: buildToolRegistry([...tools]) });
}

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: McpErrorPayload;
}

let sequence = 0;

/** 经协议层入口发一次 tools/call，取回信封（失败信封 ⇒ isError）。 */
async function callTool(
  server: McpServer,
  name: string,
  args: Readonly<Record<string, unknown>>,
): Promise<Envelope> {
  const frame = await server.handlePayload({
    jsonrpc: '2.0',
    id: ++sequence,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (!frame || !('result' in frame)) throw new Error('期望 JSON-RPC 成功帧（工具失败走信封，不走协议层错误）');
  const result = frame.result as { structuredContent?: Envelope; isError?: boolean };
  const envelope = (result.structuredContent ?? {}) as Envelope;
  expect(result.isError === true).toBe(envelope.ok === false);
  return envelope;
}

async function failureOf(
  server: McpServer,
  name: string,
  args: Readonly<Record<string, unknown>>,
): Promise<McpErrorPayload> {
  const envelope = await callTool(server, name, args);
  expect(envelope.ok).toBe(false);
  if (!envelope.error) throw new Error('期望失败信封带 error');
  return envelope.error;
}

/* ------------------------------------------------------------------ *
 * 契约面
 * ------------------------------------------------------------------ */

describe('program 三件：登记与契约（SAC W4）', () => {
  it('三件都在默认清单（位次 29.97 / 29.98 / 29.99，program 域）；声明的错误码都在目录里', () => {
    const names = DEFAULT_MCP_TOOLS.map((tool) => tool.name);
    expect(names).toContain('stratix_program_create');
    expect(names).toContain('stratix_program_get');
    expect(names).toContain('stratix_program_advance');
    const [create, get, advance] = PROGRAM_MCP_TOOLS;
    expect(create.name).toBe('stratix_program_create');
    expect(create.order).toBe(29.97);
    expect(create.readOnly).toBe(false);
    expect(get.name).toBe('stratix_program_get');
    expect(get.order).toBe(29.98);
    expect(get.readOnly).toBe(true);
    expect(advance.name).toBe('stratix_program_advance');
    expect(advance.order).toBe(29.99);
    expect(advance.readOnly).toBe(false);
    for (const tool of PROGRAM_MCP_TOOLS) {
      expect(tool.domain).toBe('program');
      for (const code of tool.errors) expect(MCP_ERROR_CATALOG[code]).toBeDefined();
      // 四要素齐备。
      expect(tool.description).toContain('何时用：');
      expect(tool.description).toContain('何时不用：');
      expect(tool.description).toContain('边界：');
      expect(tool.description).toContain('错误：');
    }
  });

  it('required 面：create 只 goal_text；get 只 program_id；advance 只 program_id（human_review_ref 可选）；都封死未知键', () => {
    const [create, get, advance] = PROGRAM_MCP_TOOLS;
    expect(create.inputSchema.required).toEqual(['goal_text']);
    expect(get.inputSchema.required).toEqual(['program_id']);
    expect(advance.inputSchema.required).toEqual(['program_id']);
    for (const tool of PROGRAM_MCP_TOOLS) {
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });

  it('三件全开在副驾白名单（与 task 级 goal 的分界写进了描述）', () => {
    for (const name of ['stratix_program_create', 'stratix_program_get', 'stratix_program_advance']) {
      expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain(name);
    }
    // 描述里点名与 E15 task 级 goal 的分界（拿着 task 想用 program 工具的人第一段就能看到）。
    expect(PROGRAM_MCP_TOOLS[0].description).toContain('stratix_goal_');
  });
});

/* ------------------------------------------------------------------ *
 * 端口缺失与参数门
 * ------------------------------------------------------------------ */

describe('program 三件：端口缺失与 invalid_arguments', () => {
  it('programService 未挂 ⇒ 三件都如实报 internal_error（不假装建档 / 查到 / 推进）', async () => {
    const server = serverOf(stubHost(undefined));
    for (const [name, args] of [
      ['stratix_program_create', { goalText: '把目标收敛' }],
      ['stratix_program_get', { programId: 'program_1' }],
      ['stratix_program_advance', { programId: 'program_1' }],
    ] as const) {
      const error = await failureOf(server, name, args);
      expect(error.code).toBe('internal_error');
      expect(error.retryable).toBe(true);
    }
  });

  it('缺必填 / 未知键 / 越界 max_rounds ⇒ invalid_arguments（args 门在服务之前）', async () => {
    const service = stubProgramService();
    const server = serverOf(stubHost(service));
    expect((await failureOf(server, 'stratix_program_create', {})).code).toBe('invalid_arguments');
    expect((await failureOf(server, 'stratix_program_get', {})).code).toBe('invalid_arguments');
    expect((await failureOf(server, 'stratix_program_advance', {})).code).toBe('invalid_arguments');
    expect(
      (await failureOf(server, 'stratix_program_advance', { programId: 'p', no_such_key: 1 })).code
    ).toBe('invalid_arguments');
    // max_rounds 越界（0 / 超 50）在 schema 门就被拦，打不到服务。
    expect(
      (await failureOf(server, 'stratix_program_create', { goalText: 'x', maxRounds: 0 })).code
    ).toBe('invalid_arguments');
    expect(
      (await failureOf(server, 'stratix_program_create', { goalText: 'x', maxRounds: 51 })).code
    ).toBe('invalid_arguments');
    expect(service.calls.create).toEqual([]); // 参数门在替身之前，没打到服务
  });
});

/* ------------------------------------------------------------------ *
 * 回执形状与失败映射
 * ------------------------------------------------------------------ */

describe('stratix_program_create', () => {
  it('参数透传（max_rounds 缺省 ⇒ null）+ 回执 program 蛇形视图 + next 说明', async () => {
    const service = stubProgramService();
    const server = serverOf(stubHost(service));
    const envelope = await callTool(server, 'stratix_program_create', { goalText: '把 W4 的目标治理 v2 落地' });
    expect(envelope.ok).toBe(true);
    expect(envelope.data).toEqual({
      program: {
        id: 'program_1',
        // 回执字段名不变（蛇形视图）：只有**入参**方言改成驼峰。
        goal_text: '把 W4 的目标治理 v2 落地',
        goal_version: 1,
        goal_phase: 'climbing',
        max_rounds: 5,
        round: 0,
        score_history: [],
        human_review: { passed: false },
        created_at: 1_000,
        updated_at: 1_000,
      },
      next: expect.stringContaining('attachTask'),
    });
    expect(service.calls.create).toEqual([{ goalText: '把 W4 的目标治理 v2 落地', maxRounds: null }]);

    await callTool(server, 'stratix_program_create', { goalText: 'x', maxRounds: 3 });
    expect(service.calls.create[1]).toEqual({ goalText: 'x', maxRounds: 3 });
  });
});

describe('stratix_program_get', () => {
  it('只读快照：program 蛇形视图 + 叶子列表（无分叶子不带 score 键）+ 轨迹尾 + trail_file', async () => {
    const service = stubProgramService();
    const server = serverOf(stubHost(service));
    const envelope = await callTool(server, 'stratix_program_get', { programId: 'program_1' });
    expect(envelope.ok).toBe(true);
    expect(envelope.data).toEqual({
      program_id: 'program_1',
      program: {
        id: 'program_1',
        goal_text: '把 W4 的目标治理 v2 落地',
        goal_version: 1,
        goal_phase: 'climbing',
        max_rounds: 5,
        round: 1,
        score_history: [70],
        human_review: { passed: false },
        created_at: 1_000,
        updated_at: 2_000,
      },
      leaves: [{ id: 'task_a', state: 'completed', score: 70 }, { id: 'task_b', state: 'running' }],
      trail_tail: [
        { round: 1, goal_version: 1, score: 70, action: 'advance', leaves: 2, converged: 1, at: 2_000 },
      ],
      trail_file: '/data/program-artifacts/program_1/program-trail.jsonl',
    });
    expect(service.calls.describe).toEqual(['program_1']);
  });

  it('program_not_found ⇒ 同名码（不可重试）', async () => {
    const service = stubProgramService({
      describe: { ok: false, code: 'program_not_found', message: 'program program_x 不存在' },
    });
    const server = serverOf(stubHost(service));
    const error = await failureOf(server, 'stratix_program_get', { programId: 'program_x' });
    expect(error.code).toBe('program_not_found');
    expect(error.retryable).toBe(false);
    expect(error.details).toBeUndefined();
  });
});

describe('stratix_program_advance', () => {
  it('ref 透传（缺省不传）+ 成功回执 action / score / program 蛇形视图 / leaf_summary', async () => {
    const service = stubProgramService();
    const server = serverOf(stubHost(service));
    const envelope = await callTool(server, 'stratix_program_advance', { programId: 'program_1' });
    expect(envelope.ok).toBe(true);
    expect(envelope.data).toEqual({
      program_id: 'program_1',
      action: 'advance',
      score: 70,
      program: {
        id: 'program_1',
        goal_text: '把 W4 的目标治理 v2 落地',
        goal_version: 1,
        goal_phase: 'climbing',
        max_rounds: 5,
        round: 1,
        score_history: [70],
        human_review: { passed: false },
        created_at: 1_000,
        updated_at: 2_000,
      },
      leaf_summary: { total: 2, converged: 1, climbing: 1 },
    });
    expect(service.calls.advance).toEqual([{ programId: 'program_1', humanReviewRef: null }]);

    await callTool(server, 'stratix_program_advance', {
      programId: 'program_1',
      humanReviewRef: '/data/review/signoff.json',
    });
    expect(service.calls.advance[1]).toEqual({
      programId: 'program_1',
      humanReviewRef: '/data/review/signoff.json',
    });
  });

  it('program_not_climbing ⇒ 同名码 + details.phase 照实带回（不可重试）', async () => {
    const service = stubProgramService({
      advance: { ok: false, code: 'program_not_climbing', message: '不在推进', phase: 'stalled' },
    });
    const server = serverOf(stubHost(service));
    const error = await failureOf(server, 'stratix_program_advance', { programId: 'program_1' });
    expect(error.code).toBe('program_not_climbing');
    expect(error.retryable).toBe(false);
    expect(error.details).toEqual({ phase: 'stalled' });
  });

  it('program_evidence_unreadable ⇒ 同名码 + details.ref（换有效证据重试：retryable=true）', async () => {
    const ref = '/data/review/missing.json';
    const service = stubProgramService({
      advance: { ok: false, code: 'program_evidence_unreadable', message: '人审证据读不了', ref },
    });
    const server = serverOf(stubHost(service));
    const error = await failureOf(server, 'stratix_program_advance', {
      programId: 'program_1',
      humanReviewRef: ref,
    });
    expect(error.code).toBe('program_evidence_unreadable');
    expect(error.retryable).toBe(true);
    expect(error.details).toEqual({ ref });
  });

  it('program_not_found ⇒ 同名码（advance 也要先有档）', async () => {
    const service = stubProgramService({
      advance: { ok: false, code: 'program_not_found', message: 'program program_x 不存在' },
    });
    const server = serverOf(stubHost(service));
    const error = await failureOf(server, 'stratix_program_advance', { programId: 'program_x' });
    expect(error.code).toBe('program_not_found');
    expect(error.retryable).toBe(false);
  });
});
