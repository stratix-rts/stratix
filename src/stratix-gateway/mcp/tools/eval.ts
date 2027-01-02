/**
 * 文件职责：`stratix_eval_confirm`（自循环副驾确认 · v1.61）—— eval 域唯一的写面：
 *   外部副驾（走 MCP 的自动驾驶客户端）对**一条等副驾确认的自循环**给出裁决
 *   （continue / rework / abort / approve_merge）。
 * 输入：task_id / decision（四选一）/ driver_id / summary（必填）；
 *   head_commit / additional_attempts / additional_output_events / additional_cost_units（选填，与 HTTP 口同形）。
 * 输出：确认后的自循环状态（loop_id / status / 轮次 / 预算 / 本次确认记录）+ 查法引导。
 *   预算段：max/used 四个键恒在；**真发生过未知成本**时多一个 `cost_units_unknown: true`
 *   （键不存在 = 成本仍可证明；见 `EvalBudgetWithUnknown` 的口径）。
 * 禁止事项：
 *   1. **在 MCP 层另造一套裁决** —— 判定、确认点匹配、headCommit 绑定、并发闸、预算闸全在
 *      service（`applyDriverDecision`，src/app/services/eval-optimize-loop.ts）。本工具只做
 *      形状校验 + 状态闸 + 自批闸 + 错误翻译；落点一律 `decideForTask` ——
 *      与 `POST /api/tasks/:taskId/evaluation/confirmation`（api/routes/tasks.ts）**同一个方法、同一套校验**；
 *   2. 越权确认 —— 只认 `needs_driver` 的自循环，driver 必须是该自循环登记的活跃副驾；
 *   3. 允许实现者自批 —— 实现者本人确认自己的自循环一律拒（service 侧同规则，这里先拒并给精确码）；
 *   4. 自己判预算 / 轮次上限 —— 那归 service（service 拒了这里如实翻译，不另算一遍）。
 */

import type {
  EvalOptimizeBudget,
  EvalOptimizeDriverDecision,
  EvalOptimizeLoopState,
} from '@stratix/contracts';

import {
  evalOptimizeApprovalRejectionOf,
} from '../../../app/services/eval-optimize-loop';
import { optionalEnum, optionalInteger, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { ToolSpec } from '../types';

// M1-a：契约类型改从 @stratix/contracts 读；跨进程识别函数（字段落 shape，不依赖 instanceof）仍走 app。

/** 四种裁决（与 HTTP 口 / service 的 decision 词表一致）。 */
const DECISIONS = ['continue', 'rework', 'abort', 'approve_merge'] as const;
type DecisionKind = (typeof DECISIONS)[number];

/** 追加预算的取值上界（schema 侧兜底；service 侧另有总轮次上限）。 */
const MAX_INCREMENT = 10_000;

/**
 * 自循环状态上的可选持久事实 `budget.costUnitsUnknown`（「至少有一个阶段把成本报成未知」）。
 *
 * why 这里做一次本地窄化读取：app 侧的 loop 状态已有该键（`src/app/services/eval-optimize-loop.ts`
 * 的 `EvalOptimizeBudget`），但 contracts 的 `EvalOptimizeBudget` 还没声明它 —— contracts 本单禁改，
 * 所以在 MCP 侧按「读一个可选键」处理，**不改契约、不造第二份账**。
 *
 * 键集纪律（与 app 侧同一口径）：键不存在 = 从未发生过未知 = 成本仍可证明；键为 `true` = 真的发生过未知，
 * 追加预算也洗不白。回执里据此条件展开 `cost_units_unknown`，false/undefined 一律**不写键**（不写 false/null）。
 */
type EvalBudgetWithUnknown = EvalOptimizeBudget & { readonly costUnitsUnknown?: boolean };

/** service 侧 applyDriverDecision 的稳定拒因前缀 → MCP 错误码（翻译层，不是第二套裁决）。 */
const REJECTION_PREFIX_CODES: ReadonlyArray<readonly [string, McpToolError['code']]> = [
  ['确认者必须是当前活跃 driver', 'driver_not_active'],
  ['自循环当前没有待副驾确认请求', 'eval_loop_not_confirmable'],
  ['自动副驾正在决策', 'eval_decision_conflict'],
  ['自循环正在按上一项副驾决策续作', 'eval_decision_conflict'],
  ['实现者不能冒充活跃副驾确认自己的自循环', 'eval_self_approval_forbidden'],
];

/** service 抛错 → MCP 失败信封（approval 三码走结构化通道，其余按拒因前缀翻译）。 */
function translateDecisionError(error: unknown, state: EvalOptimizeLoopState): McpToolError {
  const approval = evalOptimizeApprovalRejectionOf(error);
  if (approval) {
    return new McpToolError(
      'eval_decision_rejected',
      `自循环拒绝这次确认：${approval.code}`,
      {
        retryable: false,
        hint: '批准绑定的 commit 已经不是被复核的那一个（或读不到现场 HEAD）：旧复核已失效，按 details.reason 重新复核后再确认',
        details: {
          reason: approval.code,
          expected_commit: approval.expectedCommit,
          actual_commit: approval.actualCommit,
          status: state.status,
        },
      },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  const hit = REJECTION_PREFIX_CODES.find(([prefix]) => message.startsWith(prefix));
  if (hit) {
    const [, code] = hit;
    if (code === 'eval_decision_conflict') {
      return new McpToolError(code, message, {
        retryable: true,
        hint: '等上一项副驾决策落地（或自动副驾决策完成）后再确认一次；别换参数原样重试',
        details: { status: state.status },
      });
    }
    if (code === 'driver_not_active') {
      return new McpToolError(code, message, {
        retryable: false,
        hint: '用 stratix_driver_status 查活跃 driver，再用 stratix_driver_claim 显式接管后重试',
        details: { status: state.status },
      });
    }
    return new McpToolError(code, message, {
      retryable: false,
      hint: '按 details.status 看这条自循环现在停在哪一步，再决定要不要确认',
      details: { status: state.status },
    });
  }
  return new McpToolError('eval_decision_rejected', message, {
    retryable: false,
    hint: '按 details.reason 的拒因改（摘要空 / 决策与确认点不匹配 / 预算耗尽 / 轮次超限都可能落在这里）',
    details: { reason: message, status: state.status },
  });
}

export const evalConfirmTool: ToolSpec = {
  name: 'stratix_eval_confirm',
  domain: 'eval',
  verb: 'confirm',
  // 清单位次（§2 的条目号只作文档锚点，见 docs/MCP-SPEC.md §2.0）：eval 域新开 ——
  //   排在既有位次末尾（vision 31 之后），既有工具之间的相对次序不变。
  order: 32,
  description: [
    '确认一条等副驾确认的自循环（评估-优化自循环）：给出 continue / rework / abort / approve_merge 四种裁决之一。',
    '何时用：needs_you 里出现「自循环等副驾确认（needs_driver）」——你是那条自循环登记的活跃副驾时，',
    '用它回一次裁决，让自循环继续返工、续跑下一轮、停掉，或批准合并。',
    '何时不用：自循环等的是人工处理（needs_human）—— 那一路没有 MCP 口，走界面；',
    '看自循环现在的状态 —— 用 stratix_copilot_status；',
    '接管副驾身份 —— 用 stratix_driver_claim（确认要求 driver_id 就是本自循环登记的活跃副驾）。',
    '边界：只认 needs_driver 的自循环，其余状态一律拒并回当前状态；只认登记在案的 driver_id，',
    '实现者本人不能确认自己的自循环；裁决语义与确认点匹配、headCommit 绑定、并发确认、预算与轮次上限',
    '全由服务层判定（与 HTTP 确认口同一套校验）；head_commit 可选（批准合并时给出即与被复核 commit 校对）。',
    '错误：invalid_arguments（入参形状不对 / decision 不在四选一）/ eval_loop_not_found（该任务没有自循环）/',
    'eval_loop_not_confirmable（当前状态不接确认，回 details.status）/ eval_self_approval_forbidden（实现者自批）/',
    'driver_not_active（不是登记在案的活跃副驾）/ eval_decision_conflict（并发确认在途，可重试）/',
    'eval_decision_rejected（服务层拒收 —— 确认点不匹配 / 摘要空 / 预算耗尽 / 批准绑定失效）/',
    'internal_error（本进程没有自循环裁决口）。',
    '回执读法：budget 里 max/used 四个键恒在；只有这条自循环真的发生过「成本读不出来」（未知成本）时，',
    '才多一个 cost_units_unknown:true —— 它出现即表示「预算已不可证明」，此时 used_cost_units 只是已知的那部分；',
    '这个键不存在 = 成本仍可按已知读。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: {
        type: 'string',
        description: '要确认的自循环所属任务 id（与 stratix_copilot_status 看到的自循环同一条任务）。',
      },
      decision: {
        type: 'string',
        enum: [...DECISIONS],
        description:
          '裁决：continue（续跑下一轮）/ rework（带指令返工）/ abort（停掉这条自循环，现场保留）/ approve_merge（批准合并）。',
      },
      driver_id: {
        type: 'string',
        description: '确认者 id：必须是这条自循环登记的活跃副驾（不是实现者本人）。',
      },
      summary: {
        type: 'string',
        description: '裁决摘要（必填、非空）：这一轮为什么这么裁决 —— 会进自循环审计与确认记录。',
      },
      head_commit: {
        type: 'string',
        description:
          '声明本次批准所绑定的 commit（选填）：给出即与「被复核那一轮」的 commit 校对，不一致会被拒。',
      },
      additional_attempts: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_INCREMENT,
        description: '追加轮次上限（选填）：continue / rework 想再跑几轮时给。',
      },
      additional_output_events: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_INCREMENT,
        description: '追加输出预算（选填）：输出预算耗尽、还要 continue / rework 时给。',
      },
      additional_cost_units: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_INCREMENT,
        description: '追加成本预算（选填）：成本预算耗尽、还要 continue / rework 时给。',
      },
    },
    required: ['task_id', 'decision', 'driver_id', 'summary'],
    additionalProperties: false,
  },
  errors: [
    'invalid_arguments',
    'eval_loop_not_found',
    'eval_loop_not_confirmable',
    'eval_self_approval_forbidden',
    'eval_decision_conflict',
    'eval_decision_rejected',
    'driver_not_active',
    'internal_error',
  ],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const decision = optionalEnum(args, 'decision', DECISIONS);
    if (decision === undefined) {
      throw new McpToolError('invalid_arguments', '参数 decision 缺失', {
        hint: `补齐 decision（只能是：${DECISIONS.join(' / ')}）后重试`,
      });
    }
    const driverId = requireString(args, 'driver_id');
    const summary = requireString(args, 'summary');
    const headCommit = optionalString(args, 'head_commit');
    const additionalAttempts = optionalInteger(args, 'additional_attempts', { min: 1, max: MAX_INCREMENT });
    const additionalOutputEvents = optionalInteger(args, 'additional_output_events', { min: 1, max: MAX_INCREMENT });
    const additionalCostUnits = optionalInteger(args, 'additional_cost_units', { min: 1, max: MAX_INCREMENT });

    const port = host.evalLoopDecisions;
    if (!port) {
      throw new McpToolError('internal_error', '本进程没有自循环裁决口（未接 evalLoopDecisions 端口）', {
        hint: '裁决口由 service 侧提供（自循环状态住在 service 进程的 store 里）；请确认 Stratix service 已在本进程启动',
      });
    }

    // 状态闸（只读）：没有这条任务的自循环 ⇒ 404 等价的拒绝。
    const state = port.getForTask(taskId);
    if (!state) {
      throw new McpToolError('eval_loop_not_found', `任务 ${taskId} 没有自循环`, {
        hint: '用 stratix_copilot_status 看这个任务有没有自循环；没有就别确认',
        details: { task_id: taskId },
      });
    }
    // 状态闸：只认 needs_driver —— 其余状态（含已被别的副驾裁决过的）一律拒，并回当前状态。
    if (state.status !== 'needs_driver' || !state.driverAction) {
      throw new McpToolError('eval_loop_not_confirmable', `自循环当前是 ${state.status}，不接副驾确认`, {
        hint: '按 details.status 看这条自循环现在停在哪一步；只有 needs_driver 才接确认',
        details: { task_id: taskId, loop_id: state.loopId, status: state.status },
      });
    }
    // 自批闸：实现者本人不能确认自己的自循环（service 侧 applyDriverDecision 同规则，这里先拒、给精确码）。
    if (state.implementerId && state.implementerId === driverId) {
      throw new McpToolError('eval_self_approval_forbidden', '实现者不能确认自己的自循环', {
        hint: '换一个不是实现者的活跃副驾来确认；自循环的裁决权归副驾，不归实现者',
        details: {
          task_id: taskId,
          loop_id: state.loopId,
          status: state.status,
          implementer_id: state.implementerId,
        },
      });
    }
    // 确认者闸：driver_id 必须就是这条自循环登记在案的那位副驾（service 侧还会再核对「当前活跃 driver」）。
    if (state.driverAction.driverId !== driverId) {
      throw new McpToolError('driver_not_active', `确认者必须是这条自循环登记的副驾「${state.driverAction.driverId}」`, {
        hint: '用 stratix_driver_status 查活跃 driver，再用 stratix_driver_claim 显式接管后重试',
        details: { task_id: taskId, loop_id: state.loopId, status: state.status },
      });
    }
    // 并发闸：自动副驾正在决策时不接受并发确认（service 侧 decide 也会拦，这里先给出可重试的码）。
    if (state.driverAction.automatic) {
      throw new McpToolError('eval_decision_conflict', '自动副驾正在决策，暂不接受并发确认', {
        retryable: true,
        hint: '等自动副驾这次决策落地后再确认一次；别换参数原样重试',
        details: { task_id: taskId, loop_id: state.loopId, status: state.status },
      });
    }

    // 落点：同一个 decideForTask（HTTP 确认口用的也是它）——判定全在 service，这里不再判一遍。
    const payload: EvalOptimizeDriverDecision = {
      driverId,
      decision: decision as DecisionKind,
      summary,
      ...(headCommit === undefined ? {} : { headCommit }),
      ...(additionalAttempts === undefined ? {} : { additionalAttempts }),
      ...(additionalOutputEvents === undefined ? {} : { additionalOutputEvents }),
      ...(additionalCostUnits === undefined ? {} : { additionalCostUnits }),
    };
    let next: EvalOptimizeLoopState | null;
    try {
      next = await port.decideForTask(taskId, payload);
    } catch (error) {
      throw translateDecisionError(error, state);
    }
    if (!next) {
      throw new McpToolError('eval_loop_not_found', `任务 ${taskId} 没有自循环`, {
        hint: '用 stratix_copilot_status 看这个任务有没有自循环；没有就别确认',
        details: { task_id: taskId },
      });
    }

    const confirmation = next.confirmations?.[next.confirmations.length - 1] ?? null;
    // 「预算是否仍可证明」：只在真的发生过未知成本时多带一个键；其余一律不带（不写 false/null）。
    const costUnitsUnknown = (next.budget as EvalBudgetWithUnknown).costUnitsUnknown === true;
    return toToolResult({
      ok: true,
      data: {
        task_id: taskId,
        loop_id: next.loopId,
        status: next.status,
        decision,
        driver_id: driverId,
        summary,
        current_attempt: next.currentAttempt,
        max_attempts: next.maxAttempts,
        budget: {
          max_output_events: next.budget.maxOutputEvents,
          used_output_events: next.budget.usedOutputEvents,
          max_cost_units: next.budget.maxCostUnits,
          used_cost_units: next.budget.usedCostUnits,
          ...(costUnitsUnknown ? { cost_units_unknown: true as const } : {}),
        },
        confirmation: confirmation
          ? {
              decision: confirmation.decision,
              driver_id: confirmation.driverId,
              reason: confirmation.reason,
              decided_at: confirmation.decidedAt,
              head_commit: confirmation.headCommit,
            }
          : null,
        next:
          next.status === 'needs_driver'
            ? {
                tool: 'stratix_copilot_status',
                args: {},
                hint: '这条自循环还要再确认一次 —— 先读它现在等的是哪个确认点（merge_confirmation 时只能 rework / abort / approve_merge）',
              }
            : {
                tool: 'stratix_copilot_status',
                args: {},
                hint: '自循环已按本次裁决推进 —— 用 stratix_copilot_status 看它现在的相位与产出',
              },
      },
    });
  },
};
