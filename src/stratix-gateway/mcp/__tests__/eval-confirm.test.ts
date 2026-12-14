/**
 * 文件职责：`stratix_eval_confirm`（自循环 needs_driver 副驾确认 · v1.61）的**直调单测** ——
 *   不经 schema 门、不建真服务：host 用桩裁决口，桩只回放「服务层会给什么」。
 *   真服务那条路（continue / rework / abort / approve_merge 四种裁决真的落地）见 eval-confirm-service.test.ts。
 * 输入：一段自循环状态 + 一次调用参数；输出：jest 断言（状态闸 / 自批闸 / 确认者闸 / 并发闸 / 落点参数）。
 */

import { McpToolError } from '../envelope';
import { evalConfirmTool } from '../tools/eval';
import type { McpHost } from '../types';
import type {
  EvalOptimizeDriverDecision,
  EvalOptimizeLoopState,
} from '../../../app/services/eval-optimize-loop';

/** 一条 needs_driver 的自循环状态（夹具）。 */
function loopState(patch: Partial<EvalOptimizeLoopState> = {}): EvalOptimizeLoopState {
  return {
    version: 1,
    loopId: 'eval_1',
    taskId: 'task_1',
    instanceId: 'wsp_sandbox',
    prompt: '把这块补齐',
    implementerId: 'worker-a',
    reviewerId: 'reviewer-b',
    workspace: { root: '/tmp/eval_1', branch: 'main' },
    verificationCommands: [],
    status: 'needs_driver',
    currentAttempt: 1,
    maxAttempts: 3,
    createdAt: 1,
    updatedAt: 2,
    endedAt: null,
    budget: {
      maxOutputEvents: 100,
      usedOutputEvents: 10,
      maxCostUnits: 50,
      usedCostUnits: 5,
    },
    attempts: [],
    humanAction: null,
    driverAction: {
      driverId: 'copilot-a',
      reason: 'merge_confirmation',
      summary: '自检过了，来确认',
      requestedAt: 2,
      automatic: false,
    },
    confirmations: [],
    audit: [],
    ...patch,
  } as EvalOptimizeLoopState;
}

/** 桩裁决口：回放状态，回放调用参数。 */
function decisionHost(state: EvalOptimizeLoopState | null): {
  host: McpHost;
  calls: EvalOptimizeDriverDecision[];
} {
  const calls: EvalOptimizeDriverDecision[] = [];
  const host = {
    getWorldState: () => {
      throw new Error('夹具不允许走到世界态');
    },
    dispatchCommand: () => {
      throw new Error('夹具不允许走到命令总线');
    },
    evalLoopDecisions: {
      getForTask: () => state,
      decideForTask: async (_taskId: string, decision: EvalOptimizeDriverDecision) => {
        calls.push(decision);
        return state ? { ...state, status: 'completed' as const } : null;
      },
    },
  } as McpHost;
  return { host, calls };
}

/** 直调 handler，取失败信封（error 段）—— handler 抛 McpToolError（server 层才转信封），这里照抛的原样取。 */
async function failure(args: Record<string, unknown>, host: McpHost): Promise<{
  code: string;
  message: string;
  details?: Record<string, unknown>;
}> {
  try {
    const result = await evalConfirmTool.handler(args, host);
    const envelope = result.structuredContent as {
      ok: boolean;
      error: { code: string; message: string; details?: Record<string, unknown> };
    };
    expect(envelope.ok).toBe(false);
    return envelope.error;
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    const toolError = error as McpToolError;
    return { code: toolError.code, message: toolError.message, details: toolError.details };
  }
}

/** 一组齐整的调用参数。 */
function args(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    task_id: 'task_1',
    decision: 'approve_merge',
    driver_id: 'copilot-a',
    summary: '看过现场，批了',
    ...patch,
  };
}

describe('stratix_eval_confirm：自循环副驾确认（v1.61）', () => {
  test('非 needs_driver 的自循环：拒并回当前状态（eval_loop_not_confirmable + details.status）', async () => {
    const state = loopState({ status: 'running', driverAction: null });
    const { host } = decisionHost(state);
    const error = await failure(args(), host);
    expect(error.code).toBe('eval_loop_not_confirmable');
    expect(error.details?.status).toBe('running');
  });

  test('禁自批：实现者本人确认自己的自循环一律拒（eval_self_approval_forbidden）', async () => {
    const { host, calls } = decisionHost(loopState());
    const error = await failure(args({ driver_id: 'worker-a' }), host);
    expect(error.code).toBe('eval_self_approval_forbidden');
    expect(error.details?.implementer_id).toBe('worker-a');
    // 零副作用：根本没走到服务层。
    expect(calls).toHaveLength(0);
  });

  test('确认者闸：driver_id 不是这条自循环登记在案的副驾 ⇒ driver_not_active（零副作用）', async () => {
    const { host, calls } = decisionHost(loopState());
    const error = await failure(args({ driver_id: 'copilot-z' }), host);
    expect(error.code).toBe('driver_not_active');
    expect(calls).toHaveLength(0);
  });

  test('并发闸：自动副驾正在决策 ⇒ eval_decision_conflict（可重试，零副作用）', async () => {
    const state = loopState({
      driverAction: {
        driverId: 'copilot-a',
        reason: 'merge_confirmation',
        summary: '自动副驾在判',
        requestedAt: 2,
        automatic: true,
      },
    } as Partial<EvalOptimizeLoopState>);
    const { host, calls } = decisionHost(loopState(state));
    const error = await failure(args(), host);
    expect(error.code).toBe('eval_decision_conflict');
    expect(calls).toHaveLength(0);
  });

  test('没有这条任务的自循环 ⇒ eval_loop_not_found', async () => {
    const { host } = decisionHost(null);
    const error = await failure(args(), host);
    expect(error.code).toBe('eval_loop_not_found');
  });

  test('端口缺省 ⇒ internal_error（不在 MCP 层自己写状态）', async () => {
    const host = {
      getWorldState: () => {
        throw new Error('夹具不允许走到世界态');
      },
      dispatchCommand: () => {
        throw new Error('夹具不允许走到命令总线');
      },
    } as McpHost;
    const error = await failure(args(), host);
    expect(error.code).toBe('internal_error');
  });

  test('落点：参数原样交给 decideForTask（含 head_commit 与三项追加预算）', async () => {
    const { host, calls } = decisionHost(loopState());
    const result = await evalConfirmTool.handler(
      args({
        decision: 'continue',
        head_commit: 'a'.repeat(40),
        additional_attempts: 2,
        additional_output_events: 3,
        additional_cost_units: 4,
      }),
      host,
    );
    const envelope = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
    expect(envelope.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      driverId: 'copilot-a',
      decision: 'continue',
      summary: '看过现场，批了',
      headCommit: 'a'.repeat(40),
      additionalAttempts: 2,
      additionalOutputEvents: 3,
      additionalCostUnits: 4,
    });
    expect(envelope.data.status).toBe('completed');
    expect(envelope.data.loop_id).toBe('eval_1');
  });

  test('入参形状：decision 缺失 / 不在四选一 ⇒ invalid_arguments', async () => {
    const { host, calls } = decisionHost(loopState());
    const missing = await failure(args({ decision: undefined }), host);
    expect(missing.code).toBe('invalid_arguments');
    const wrong = await failure(args({ decision: 'approve' }), host);
    expect(wrong.code).toBe('invalid_arguments');
    expect(calls).toHaveLength(0);
  });
});
