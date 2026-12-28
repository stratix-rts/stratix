/**
 * 文件职责：task_1798491435656_7（发版验收缺口 A · 可逆挂起工具面入口补齐）——
 *   `stratix_mission` 域工具的 `suspend` action 实现件：编组**可逆挂起**（confirmed / running /
 *   awaiting_review → halted，带 haltedAt / haltedFrom / haltPolicy 留痕）。
 *   本件**只进域路由表**（tools/domain.ts MISSION_ROUTES），不进 DEFAULT_MCP_TOOLS —— tools/list
 *   工具数不变，编排面经 `stratix_mission{action:"suspend",…}` 调用。
 *
 * why 是独立 action 而不是 halt 增强：既有 `stratix_mission_halt` 的语义是「任意非终态 →
 *   cancelled 终态墓碑」（不可逆，总线 mission.cancel），旧回执形状是提示词缓存的一部分 ——
 *   给 halt 加可选参数（带 haltPolicy 走挂起、不带走墓碑）会让「同一个入口、同一组入参缺省」
 *   在两个语义间静默分叉，旧 halt 的既有用例与调用方必须零破坏。挂起是另一件事：**可逆**
 *   （halted 非终态，resume 回原相位）—— 按 domain.ts 既有设计注释（145/197/648 行）与
 *   S3 T4 交付件（mission-s3-t4.ts / hold-writer.ts 的 createMissionLifecycleWriter）定形为
 *   **独立 action**：写面裁决单源在 @stratix-rts/task-engine 相位机（applyMissionAction 的
 *   `suspend` 动作），本件只做「读入参 → lifecycle.suspendMission 投动作 → 结果映射」的接线；
 *   resume（配对恢复）/ events（插曲读面）两件在 mission-s3-t4.ts，三件配套。
 *
 * 入参 dialect（snake_case 对内口径）：mission_id 必填；reason 可选（进挂起审计检查点留痕）；
 *   halt_policy 可选（{ max_wait_sec, on_timeout }，原样进 haltPolicy 账 —— maxWaitSec 到点
 *   由编排面的 sweepHaltTimeouts 一拍按 onTimeout=resume 自动恢复；onTimeout 逐字透传，
 *   写面 sweep 的保守口径对非 'resume' 值不裁决）；source 可选（审计来源词：缺省 mission-suspend，
 *   会话中断等编排面级联可显式标 session-interrupt）。
 *
 * @since task_1798491435656_7（mission.suspend · 发版验收缺口 A）。
 */

import { optionalEnum, optionalInteger, optionalObject, optionalString, requireString } from '../args';
import { McpToolError, toToolResult } from '../envelope';
import type { McpHost, ToolSpec } from '../types';

/** 挂起写面缺失的统一失败（stdio 等夹具宿主）。 */
function requireMissionLifecycle(host: McpHost): NonNullable<McpHost['missionLifecycle']> {
  if (!host.missionLifecycle) {
    throw new McpToolError('internal_error', '编组挂起 / 恢复写面未接入本进程', {
      hint: '需要与 lifecycle 写面同进程的 gateway MCP 端点；没有写面的宿主不提供 suspend / resume 动作',
    });
  }
  return host.missionLifecycle;
}

/** haltPolicy 审计来源词表（MissionSuspendInput.source 的编排面口径）。 */
const SUSPEND_SOURCES: readonly ('mission-suspend' | 'session-interrupt')[] = ['mission-suspend', 'session-interrupt'];

/**
 * `stratix_mission_suspend`（域路由 `suspend`）—— 可逆挂起：confirmed / running / awaiting_review
 *   → halted + 挂起审计检查点（先记后迁）+ 级联 hold 名下在办角色任务。相位机拒
 *   （draft / pending / halted / 终态）⇒ illegal_transition；编组不存在 ⇒ mission_not_found；
 *   审计检查点被拒（终态 race）⇒ checkpoint-rejected，同映射 illegal_transition（零副作用）。
 */
export const missionSuspendTool: ToolSpec = {
  name: 'stratix_mission_suspend',
  domain: 'mission',
  verb: 'suspend',
  order: 29.9,
  description: [
    '编组可逆挂起：把一条 confirmed / running / awaiting_review 的编组任务冻结进 halted 相位（非终态，可逆），',
    '留 haltedAt / haltedFrom（恢复落点）/ haltPolicy（自动恢复策略）三键账 + 一条挂起审计检查点，',
    '并把名下在办角色任务（queued / running / awaiting_approval）逐条级联 hold（status 原值不动 + hold 留痕）。',
    '何时用：父会话要**临时**叫停一条在办的编组任务并保留现场（想让它稍后回到原相位继续跑）。',
    '何时不用：这条编组任务不要了 —— 用 stratix_mission halt（任意非终态 → cancelled 终态墓碑，不可逆，语义不重叠）；',
    '编组还没开工（draft / pending）—— 没有现场可保，挂起拒（illegal_transition），想撤走 cancel / 想开工 confirm。',
    '配对：resume（只认 halted，回 haltedFrom 记下的原相位，级联解冻名下在办任务）；挂起插曲读 events。',
    '边界：halt_policy 可选（max_wait_sec 正整数秒 + on_timeout：到点由编排面 sweep 按 on_timeout=resume 自动恢复，',
    '不带 = 只等人显式 resume）；恢复相位由 haltedFrom 记账决定，不传入参指定。',
    '错误：mission_not_found / illegal_transition / internal_error（宿主没挂挂起写面）。',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      mission_id: {
        type: 'string',
        minLength: 1,
        description: '编组任务 id（confirmed / running / awaiting_review 相位的那一条）。',
      },
      reason: {
        type: 'string',
        maxLength: 500,
        description: '挂起原因（可选）：进挂起审计检查点留痕（挂起是一场完整插曲的前半段）。',
      },
      halt_policy: {
        type: 'object',
        description: '自动恢复策略（可选）：{ max_wait_sec, on_timeout }；不带 = 没有自动恢复策略（只等人显式 resume）。',
        properties: {
          max_wait_sec: { type: 'integer', minimum: 1, description: '最长挂起等待（秒，正整数）；到点即按 on_timeout 裁决。' },
          on_timeout: {
            type: 'string',
            enum: ['resume', 'cancel'],
            description: '超时动作：resume = 到点自动恢复（回 haltedFrom 原相位）；cancel 留位（写面 sweep 保守口径不裁决，原样透传）。',
          },
        },
        required: ['max_wait_sec', 'on_timeout'],
        additionalProperties: false,
      },
      source: {
        type: 'string',
        enum: ['mission-suspend', 'session-interrupt'],
        description: '挂起审计来源词（可选）：编排面级联入口（如会话中断）显式标 session-interrupt；缺省 mission-suspend。',
      },
    },
    required: ['mission_id'],
    additionalProperties: false,
  },
  errors: ['mission_not_found', 'illegal_transition', 'internal_error'],
  readOnly: false,
  handler: async (args, host) => {
    const missionId = requireString(args, 'mission_id');
    const reason = optionalString(args, 'reason');
    const source = optionalEnum(args, 'source', SUSPEND_SOURCES);

    // halt_policy 是「给了就必须带齐两键」的封闭子对象：整体给了而子键缺失 / 类型不对 = invalid_arguments
    //   （形状校验在工具入参层，相位机只认「给了就带、没给不带」—— mission-machine.ts suspend 注释的口径）。
    const haltPolicyInput = optionalObject(args, 'halt_policy');
    let haltPolicy: { readonly maxWaitSec: number; readonly onTimeout: 'resume' | 'cancel' } | undefined;
    if (haltPolicyInput !== undefined) {
      const maxWaitSec = optionalInteger(haltPolicyInput, 'max_wait_sec', { min: 1 });
      const onTimeout = optionalEnum(haltPolicyInput, 'on_timeout', ['resume', 'cancel']);
      if (maxWaitSec === undefined || onTimeout === undefined) {
        throw new McpToolError('invalid_arguments', '参数 halt_policy 给了就必须带齐 max_wait_sec（正整数秒）与 on_timeout（resume / cancel）');
      }
      haltPolicy = { maxWaitSec, onTimeout };
    }

    const lifecycle = requireMissionLifecycle(host);
    const outcome = lifecycle.suspendMission({
      missionId,
      ...(reason !== undefined ? { reason } : {}),
      ...(haltPolicy !== undefined ? { haltPolicy } : {}),
      ...(source !== undefined ? { source } : {}),
    });
    if (!outcome.ok) {
      if (outcome.code === 'not-found') {
        throw new McpToolError('mission_not_found', outcome.message ?? `编组任务「${missionId}」不存在`, {
          hint: '用 stratix_mission status 列出编组任务，确认 id',
        });
      }
      throw new McpToolError('illegal_transition', outcome.message ?? `编组任务「${missionId}」不接受挂起`);
    }
    const mission = outcome.value!;
    const tasks = host.getWorldState().tasks ?? [];
    return toToolResult({
      ok: true,
      data: {
        mission_id: mission.id,
        action: 'suspended',
        previous_phase: mission.haltedFrom,
        phase: mission.phase,
        title: mission.title,
        halted_at: mission.haltedAt,
        ...(mission.haltPolicy !== undefined
          ? { halt_policy: { max_wait_sec: mission.haltPolicy.maxWaitSec, on_timeout: mission.haltPolicy.onTimeout } }
          : {}),
        tasks_held: tasks.filter((task) => task.missionId === mission.id && task.hold !== undefined).length,
        poll: { tool: 'stratix_mission', args: { action: 'status', mission_id: mission.id } },
      },
    });
  },
};
