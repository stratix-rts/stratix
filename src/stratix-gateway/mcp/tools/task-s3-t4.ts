/**
 * 文件职责：S3 T4（task_1798476695694_22 · docs/design/mcp-surface-final-spec.md §6 组 7）——
 *   `stratix_task` 域工具的两个新 action 的实现件：hold（挂起）/ resume（挂起恢复）。
 *   两件**只进域路由表**（tools/domain.ts TASK_ROUTES），不进 DEFAULT_MCP_TOOLS —— tools/list
 *   工具数不变，编排面经 `stratix_task{action:…}` 调用。
 *
 * why 挂起落「status 原值不动 + hold 留痕」而不是新相位词：TaskStatus 六值联合是冻结契约
 *   （src/core 的取值域测试钉它、持久层镜像 DDL 同构），本单合同未获 core 扩域 ⇒ 挂起是
 *   「冻结在原相位 + 一份可清的账」，hold-resume 清账即回原态 —— 裁决单源在 task-engine
 *   相位机（applyTaskAction 的 hold / hold-resume），本件只做「找任务 → 投动作 → 读回快照」。
 *
 * why 不做副本闸与 driver 鉴权（对齐 task-s3.ts 的 guardOrchestrationWrite）：挂起是编排面
 *   对名下任务的**冻结 / 解冻**操作，连接收口的既有口径（suspendMission 级联已含鉴权闸之前
 *   的同类任务），单任务版沿用 lifecycle 写面自身的裁决 —— not-found / illegal-transition
 *   显式回，不静默。
 *
 * @since task_1798476695694_22（S3 T4 · §6 组 7 task.hold / task.resume）。
 */

import type { CharacterTask } from '@stratix-rts/task-engine';

import { optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

/** 挂起写面缺失的统一失败（stdio 等夹具宿主）。 */
function requireTaskLifecycle(host: McpHost): NonNullable<McpHost['taskLifecycle']> {
  if (!host.taskLifecycle) {
    throw new McpToolError('internal_error', '任务挂起 / 恢复写面未接入本进程', {
      hint: '需要与 lifecycle 写面同进程的 gateway MCP 端点；没有写面的宿主不提供 hold / resume 动作',
    });
  }
  return host.taskLifecycle;
}

/** 挂起留痕的回执投影（snake_case 面向 MCP 客户端）。 */
function holdViewOf(task: CharacterTask): Record<string, unknown> {
  if (task.hold === undefined) return {};
  return {
    hold: {
      held_at: task.hold.heldAt,
      previous_status: task.hold.previousStatus,
      ...(task.hold.reason !== undefined ? { reason: task.hold.reason } : {}),
    },
  };
}

/**
 * `stratix_task_hold`（域路由 `hold`）—— 挂起一条在办任务：queued / running / awaiting_approval
 *   → **status 原值不动** + hold 留痕（held_at / previous_status / reason）。终态拒
 *   （completed → hold 是任务正文点名的 illegal_transition）；已挂起不重复挂。
 */
export const taskHoldTool: ToolSpec = {
  name: 'stratix_task_hold',
  domain: 'task',
  verb: 'hold',
  order: 29.93,
  description: [
    '挂起一条在办角色任务（queued / running / awaiting_approval）：任务冻结在原相位（status 原值不动），',
    '挂起事实记进 hold 账（held_at / previous_status / 原因），落 task_meta 随快照存活；派发泵 / 认领面把它当冻结件。',
    '何时用：父会话要临时叫停某条任务保留现场（可逆）；编组级联挂起时名下在办任务也被同一写面逐条 hold。',
    '何时不用：要彻底取消 —— 用 stratix_task cancel（终态墓碑，不可逆）；任务已终态（completed / failed / cancelled）—— 终态不可挂（illegal_transition）；已挂起的任务不重复挂。',
    '恢复：用 stratix_task hold 后的 resume 动作（清 hold 账、状态回挂起前原值）。',
    '边界：不指定恢复时限 —— 任务级没有 haltPolicy（那是编组挂起的策略面）；挂起不停子进程之外的事实（输出活动照常记）。',
    '错误：task_not_found / illegal_transition / internal_error（宿主没挂挂起写面）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', minLength: 1, description: '任务 id（queued / running / awaiting_approval 相位的那一条）。' },
      reason: { type: 'string', maxLength: 2000, description: '挂起原因（可选；进 hold 留痕，task get / status 读回）。' },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'illegal_transition', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const reason = optionalString(args, 'reason');
    const lifecycle = requireTaskLifecycle(host);
    const outcome = lifecycle.holdTask({ taskId, ...(reason !== undefined ? { reason } : {}) });
    if (!outcome.ok) {
      if (outcome.code === 'not-found') {
        throw new McpToolError('task_not_found', outcome.message ?? `任务「${taskId}」不存在`, {
          hint: '用 stratix_task list / stratix_field battlefield_snapshot 确认任务 id',
        });
      }
      throw new McpToolError('illegal_transition', outcome.message ?? `任务「${taskId}」不接受挂起`);
    }
    const task = outcome.value!;
    return toToolResult({
      ok: true,
      data: {
        task_id: task.id,
        action: 'held',
        status: task.status,
        ...holdViewOf(task),
        poll: { tool: 'stratix_task', args: { action: 'status', task_id: task.id } },
      },
    });
  },
};

/**
 * `stratix_task_hold_resume`（域路由 `resume`）—— 挂起恢复：只认 hold 在位的任务，清账回
 *   挂起前原相位（previousStatus）。没挂起过 / 已恢复 ⇒ illegal_transition。
 */
export const taskHoldResumeTool: ToolSpec = {
  name: 'stratix_task_hold_resume',
  domain: 'task',
  verb: 'resume',
  order: 29.94,
  description: [
    '恢复一条挂起的角色任务：清掉 hold 账，状态回挂起前的原相位（previousStatus）—— 派发泵 / 认领面重新把它当可派件。',
    '何时用：父会话决定让挂起的任务继续跑；编组级联恢复时名下 hold 在位的任务也被同一写面逐条解冻。',
    '何时不用：任务没挂起过 / 已恢复（hold 账不在位 ⇒ illegal_transition）；想取消任务 —— 用 stratix_task cancel。',
    '边界：恢复相位由 hold 账的 previousStatus 决定，不传入参指定；恢复不留独立台账（hold 账清掉即恢复事实，快照随事件落库）。',
    '错误：task_not_found / illegal_transition / internal_error（宿主没挂挂起写面）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', minLength: 1, description: '任务 id（hold 在位的那一条）。' },
      reason: { type: 'string', maxLength: 2000, description: '恢复原因（可选；只进回执回显，不落 hold 账 —— 账已清）。' },
    },
    required: ['task_id'],
    additionalProperties: false,
  },
  errors: ['task_not_found', 'illegal_transition', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const taskId = requireString(args, 'task_id');
    const reason = optionalString(args, 'reason');
    const lifecycle = requireTaskLifecycle(host);
    const outcome = lifecycle.resumeTask({ taskId });
    if (!outcome.ok) {
      if (outcome.code === 'not-found') {
        throw new McpToolError('task_not_found', outcome.message ?? `任务「${taskId}」不存在`, {
          hint: '用 stratix_task list / stratix_field battlefield_snapshot 确认任务 id',
        });
      }
      throw new McpToolError('illegal_transition', outcome.message ?? `任务「${taskId}」没有在位的挂起，无从恢复`);
    }
    const task = outcome.value!;
    return toToolResult({
      ok: true,
      data: {
        task_id: task.id,
        action: 'hold-resumed',
        status: task.status,
        poll: { tool: 'stratix_task', args: { action: 'status', task_id: task.id } },
        reason: reason ?? null,
      },
    });
  },
};
