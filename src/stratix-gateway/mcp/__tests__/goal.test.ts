/**
 * 文件职责：goal 三件 MCP 工具（SAC E15：stratix_goal_get / _propose / _advance）的协议层验收。
 * 输入：真 MCP server + 真工具 + goal 服务替身（只记录入参、回调用方给的结果面）——
 *   证据装载 / 状态机裁决本身的语义在 app/__tests__/goal-service.test.ts 与 core/goal 用真服务验，
 *   这里只验「参数门 / 码与 details 映射 / 回执形状 / 白名单」不撒谎。
 * 禁止事项：
 *   1. 在这里重验打分与采纳裁决 —— 那是 core/goal 与服务层的语义；
 *   2. 绕开 server 直接调 handler 冒充「入口」—— args 门与作用域守门必须经 tools/call。
 */

import type { GoalMcpPort } from '../types';
import { MCP_ERROR_CATALOG, type McpErrorPayload } from '../envelope';
import { ATLAS_COPILOT_MCP_TOOL_NAMES } from '../copilot';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { GOAL_MCP_TOOLS } from '../tools/goal';
import type {
  GoalAdvanceOutcome,
  GoalAttachOutcome,
  GoalCloseOutcome,
  GoalDescribeOutcome,
  GoalProposeOutcome,
  GoalServiceFailure,
} from '../../../app/services/goal-service';
import { createStore } from '../../../core/store';
import type { McpHost, ToolSpec } from '../types';

/* ------------------------------------------------------------------ *
 * 替身与入口
 * ------------------------------------------------------------------ */

interface StubCalls {
  readonly describe: readonly string[];
  readonly propose: ReadonlyArray<{ taskId: string; proposedText: string; rationale: string | null }>;
  readonly advance: ReadonlyArray<{ taskId: string; refs: { gateResultRef?: string | null; reviewVerdictRef?: string | null } }>;
  readonly close: ReadonlyArray<{ taskId: string; summary: string | null }>;
  readonly attach: ReadonlyArray<{ taskId: string; text: string; maxRounds: number | null }>;
}

/** goal 服务替身：记录入参，按调用序回给定结果面。 */
function stubGoalService(options: {
  describe?: GoalDescribeOutcome | GoalServiceFailure;
  propose?: GoalProposeOutcome | GoalServiceFailure;
  advance?: GoalAdvanceOutcome | GoalServiceFailure;
  close?: GoalCloseOutcome | GoalServiceFailure;
  attach?: GoalAttachOutcome | GoalServiceFailure;
} = {}): GoalMcpPort & { readonly calls: StubCalls } {
  // 记录口要可 push；回执面（StubCalls）是 readonly —— 可变数组赋给 readonly 字段是协变合法的。
  const describe: string[] = [];
  const propose: Array<{ taskId: string; proposedText: string; rationale: string | null }> = [];
  const advance: Array<{ taskId: string; refs: { gateResultRef?: string | null; reviewVerdictRef?: string | null } }> = [];
  const close: Array<{ taskId: string; summary: string | null }> = [];
  const attach: Array<{ taskId: string; text: string; maxRounds: number | null }> = [];
  return {
    calls: { describe, propose, advance, close, attach },
    describeGoal: async (taskId) => {
      describe.push(taskId);
      return (
        options.describe ?? {
          ok: true,
          taskId,
          goal: { text: '把门禁跑绿', version: 2, phase: 'climbing', maxRounds: 5, round: 1, bestScore: 60 },
          trailTail: [
            { round: 1, goalVersion: 1, score: 0, verdict: null, accepted: false, at: 1_700_000_000_000 },
          ],
          pendingProposals: 1,
          trailFile: '/data/task-artifacts/task_g/goal-trail.jsonl',
        }
      );
    },
    proposeGoal: async (taskId, proposedText, rationale) => {
      propose.push({ taskId, proposedText, rationale: rationale ?? null });
      return (
        options.propose ?? {
          ok: true,
          taskId,
          againstVersion: 2,
          rationale: rationale ?? null,
        }
      );
    },
    advanceGoal: async (taskId, refs) => {
      advance.push({ taskId, refs: refs ?? {} });
      return (
        options.advance ?? {
          ok: true,
          taskId,
          action: 'accept',
          score: 57,
          goal: { text: '收窄范围', version: 3, phase: 'climbing', maxRounds: 5, round: 2, bestScore: 57 },
        }
      );
    },
    closeGoal: async (taskId, summary) => {
      close.push({ taskId, summary: summary ?? null });
      const closed: GoalCloseOutcome = {
        ok: true,
        taskId,
        summary: summary ?? null,
        goal: {
          text: '把门禁跑绿',
          version: 2,
          phase: 'aborted',
          maxRounds: 5,
          round: 1,
          bestScore: 60,
          ...(summary ? { closeSummary: summary } : {}),
        },
      };
      return options.close ?? closed;
    },
    // attachGoal（@since task_1798493815034_10 · 发版验收缺口 B）：goal_attach 只进域路由，
    //   本套件的三件直调面到不了它 —— 桩只补满 GoalMcpPort 的形状（接线级行为由 s3-t4-wiring 钉）。
    attachGoal: async (taskId, text, maxRounds) => {
      attach.push({ taskId, text, maxRounds: maxRounds ?? null });
      return (
        options.attach ?? {
          ok: true,
          taskId,
          goal: { text, version: 1, phase: 'climbing', maxRounds: 5, round: 0, bestScore: null },
        }
      );
    },
  };
}

function stubHost(goalService?: GoalMcpPort): McpHost {
  const host: McpHost = {
    getWorldState: () => createStore().getState(),
    dispatchCommand: () => undefined,
    ...(goalService ? { goalService } : {}),
  };
  return host;
}

function serverOf(host: McpHost, tools: readonly ToolSpec[] = GOAL_MCP_TOOLS): McpServer {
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

describe('goal 三件：登记与契约（SAC E15）', () => {
  it('三件都在默认清单（位次 29.94 / 29.95 / 29.96，task 域）；声明的错误码都在目录里', () => {
    const names = DEFAULT_MCP_TOOLS.map((tool) => tool.name);
    expect(names).toContain('stratix_goal_get');
    expect(names).toContain('stratix_goal_propose');
    expect(names).toContain('stratix_goal_advance');
    const [get, propose, advance] = GOAL_MCP_TOOLS;
    expect(get.name).toBe('stratix_goal_get');
    expect(get.order).toBe(29.94);
    expect(get.readOnly).toBe(true);
    expect(propose.name).toBe('stratix_goal_propose');
    expect(propose.order).toBe(29.95);
    expect(propose.readOnly).toBe(false);
    expect(advance.name).toBe('stratix_goal_advance');
    expect(advance.order).toBe(29.96);
    expect(advance.readOnly).toBe(false);
    for (const tool of GOAL_MCP_TOOLS) {
      expect(tool.domain).toBe('task');
      for (const code of tool.errors) expect(MCP_ERROR_CATALOG[code]).toBeDefined();
      // 四要素齐备。
      expect(tool.description).toContain('何时用：');
      expect(tool.description).toContain('何时不用：');
      expect(tool.description).toContain('边界：');
      expect(tool.description).toContain('错误：');
    }
  });

  it('required 面：get 只 task_id；propose 加 proposed_text；advance 加 gate_result_ref（verdict 可选）；都封死未知键', () => {
    const [get, propose, advance] = GOAL_MCP_TOOLS;
    expect(get.inputSchema.required).toEqual(['task_id']);
    expect(propose.inputSchema.required).toEqual(['task_id', 'proposed_text']);
    expect(advance.inputSchema.required).toEqual(['task_id', 'gate_result_ref']);
    for (const tool of GOAL_MCP_TOOLS) {
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });

  it('三件全开在副驾白名单（propose 只提案不采纳的口径写进了描述）', () => {
    for (const name of ['stratix_goal_get', 'stratix_goal_propose', 'stratix_goal_advance']) {
      expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toContain(name);
    }
    expect(GOAL_MCP_TOOLS[1].description).toContain('只提案');
  });
});

/* ------------------------------------------------------------------ *
 * 端口缺失与参数门
 * ------------------------------------------------------------------ */

describe('goal 三件：端口缺失与 invalid_arguments', () => {
  it('goalService 未挂 ⇒ 三件都如实报 internal_error（不假装查到 / 提交 / 推进）', async () => {
    const server = serverOf(stubHost(undefined));
    for (const [name, args] of [
      ['stratix_goal_get', { taskId: 'task_g' }],
      ['stratix_goal_propose', { taskId: 'task_g', proposedText: 'x' }],
      ['stratix_goal_advance', { taskId: 'task_g', gateResultRef: '/tmp/gates.json' }],
    ] as const) {
      const error = await failureOf(server, name, args);
      expect(error.code).toBe('internal_error');
      // internal_error 在错误目录里一直是 retryable: true（共享语义，E15 不改）—— 换带 goal 服务的宿主重试。
      expect(error.retryable).toBe(true);
    }
  });

  it('缺必填 / 未知键 ⇒ invalid_arguments（args 门在服务之前）', async () => {
    const service = stubGoalService();
    const server = serverOf(stubHost(service));
    expect((await failureOf(server, 'stratix_goal_get', {})).code).toBe('invalid_arguments');
    expect((await failureOf(server, 'stratix_goal_propose', { taskId: 'task_g' })).code).toBe('invalid_arguments');
    expect(
      (await failureOf(server, 'stratix_goal_advance', { taskId: 'task_g' })).code
    ).toBe('invalid_arguments');
    expect(service.calls.describe).toEqual([]); // 参数门在替身之前，没打到服务。
  });
});

/* ------------------------------------------------------------------ *
 * 回执形状与失败映射
 * ------------------------------------------------------------------ */

describe('stratix_goal_get', () => {
  it('只读快照：goal 的 snake_case 视图 + 轨迹尾 + pending_proposals + trail_file', async () => {
    const service = stubGoalService();
    const server = serverOf(stubHost(service));
    // debug: true = 取全量投影（轨迹尾里的 verdict = null 在）；缺省投影会把 null 字段整键丢掉。
    const envelope = await callTool(server, 'stratix_goal_get', { taskId: 'task_g', debug: true });
    expect(envelope.ok).toBe(true);
    expect(envelope.data).toEqual({
      task_id: 'task_g',
      goal: {
        text: '把门禁跑绿',
        version: 2,
        phase: 'climbing',
        max_rounds: 5,
        round: 1,
        best_score: 60,
      },
      trail_tail: [
        { round: 1, goal_version: 1, score: 0, verdict: null, accepted: false, at: 1_700_000_000_000 },
      ],
      pending_proposals: 1,
      trail_file: '/data/task-artifacts/task_g/goal-trail.jsonl',
    });
    expect(service.calls.describe).toEqual(['task_g']);
  });

  it('服务失败 goal_not_found ⇒ 同名码（不可重试）', async () => {
    const service = stubGoalService({
      describe: { ok: false, code: 'goal_not_found', message: '任务 task_g 不存在或没有 goal' },
    });
    const server = serverOf(stubHost(service));
    const error = await failureOf(server, 'stratix_goal_get', { taskId: 'task_g' });
    expect(error.code).toBe('goal_not_found');
    expect(error.retryable).toBe(false);
    expect(error.details).toBeUndefined();
  });
});

describe('stratix_goal_propose', () => {
  it('参数透传（rationale 缺省 ⇒ null）+ 回执带 against_version 与 next 说明', async () => {
    const service = stubGoalService();
    const server = serverOf(stubHost(service));
    const envelope = await callTool(server, 'stratix_goal_propose', { taskId: 'task_g', proposedText: '收窄范围' });
    expect(envelope.ok).toBe(true);
    expect(envelope.data).toMatchObject({ task_id: 'task_g', against_version: 2 });
    expect(String(envelope.data?.next)).toContain('只提案，未采纳');
    expect(service.calls.propose).toEqual([{ taskId: 'task_g', proposedText: '收窄范围', rationale: null }]);

    await callTool(server, 'stratix_goal_propose', {
      taskId: 'task_g',
      proposedText: '收窄范围',
      rationale: '验收太宽',
    });
    expect(service.calls.propose[1]).toEqual({
      taskId: 'task_g',
      proposedText: '收窄范围',
      rationale: '验收太宽',
    });
  });

  it('goal_not_climbing ⇒ 同名码 + details.phase 照实带回', async () => {
    const service = stubGoalService({
      propose: { ok: false, code: 'goal_not_climbing', message: '不在爬山', phase: 'converged' },
    });
    const server = serverOf(stubHost(service));
    const error = await failureOf(server, 'stratix_goal_propose', {
      taskId: 'task_g',
      proposedText: 'x',
    });
    expect(error.code).toBe('goal_not_climbing');
    expect(error.details).toEqual({ phase: 'converged' });
  });
});

describe('stratix_goal_advance', () => {
  it('refs 透传（verdict 缺省不传）+ 成功回执 action / score / goal 蛇形视图', async () => {
    const service = stubGoalService();
    const server = serverOf(stubHost(service));
    const envelope = await callTool(server, 'stratix_goal_advance', {
      taskId: 'task_g',
      gateResultRef: '/data/task-artifacts/task_g/gates/gates.json',
    });
    expect(envelope.ok).toBe(true);
    expect(envelope.data).toEqual({
      task_id: 'task_g',
      action: 'accept',
      score: 57,
      goal: {
        text: '收窄范围',
        version: 3,
        phase: 'climbing',
        max_rounds: 5,
        round: 2,
        best_score: 57,
      },
    });
    expect(service.calls.advance).toEqual([
      {
        taskId: 'task_g',
        refs: { gateResultRef: '/data/task-artifacts/task_g/gates/gates.json' },
      },
    ]);

    await callTool(server, 'stratix_goal_advance', {
      taskId: 'task_g',
      gateResultRef: '/data/gates.json',
      reviewVerdictRef: '/data/verdict.json',
    });
    expect(service.calls.advance[1]?.refs).toEqual({
      gateResultRef: '/data/gates.json',
      reviewVerdictRef: '/data/verdict.json',
    });
  });

  it('goal_evidence_unreadable ⇒ 同名码 + details.ref（换有效证据重试：retryable=true）', async () => {
    const ref = '/data/task-artifacts/task_g/gates/missing.json';
    const service = stubGoalService({
      advance: { ok: false, code: 'goal_evidence_unreadable', message: '门禁证据读不了', ref },
    });
    const server = serverOf(stubHost(service));
    const error = await failureOf(server, 'stratix_goal_advance', {
      taskId: 'task_g',
      gateResultRef: ref,
    });
    expect(error.code).toBe('goal_evidence_unreadable');
    expect(error.retryable).toBe(true);
    expect(error.details).toEqual({ ref });
  });

  it('goal_not_found ⇒ 同名码（任务不存在 / 没挂 goal）', async () => {
    const service = stubGoalService({
      advance: { ok: false, code: 'goal_not_found', message: '任务 task_x 不存在或没有 goal' },
    });
    const server = serverOf(stubHost(service));
    const error = await failureOf(server, 'stratix_goal_advance', {
      taskId: 'task_x',
      gateResultRef: '/data/gates.json',
    });
    expect(error.code).toBe('goal_not_found');
    expect(error.retryable).toBe(false);
  });
});
