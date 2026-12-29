/**
 * 文件职责：返回信封与错误码 —— docs/MCP-SPEC.md 附录 A 的**唯一实现处**。
 * 输入：工具 handler 的返回值（数据载荷）或一次失败（错误码 + 可选覆盖文案）。
 * 输出：统一信封（成功 ok=true / 失败 ok=false + error 四元组 + 可选 details）与 MCP 工具结果（isError 标注）。
 * 禁止事项：
 *   1. 新增附录 A 总表以外的错误码 —— 新码须先改规范（§5.4 维护责任：实现与规范同 PR）；
 *   2. 在这里塞业务判断 —— 本文件只管信封形状与错误码元数据（message / retryable / hint）；
 *   3. 把堆栈或内部 id 写进 message —— message 是面向人的一句话，hint 才是面向模型的下一步；
 *   4. 在信封里放裸成功（{ ok: true }）—— 写操作必须带受理回执（标识 + 状态 + 查法）。
 */

import type { McpErrorCode, ToolCallResult } from './types';

/**
 * 失败信封里的错误：四元组（附录 A）+ 可选 `details`。
 * 没给 details 时信封里**没有这个键**（不多出 `details: undefined`）—— 没带它的码，信封逐字节不变。
 */
export interface McpErrorPayload {
  /** 机器可读错误码（附录 A 总表）。 */
  readonly code: McpErrorCode;
  /** 面向人的一句话（可直接转述给用户）。 */
  readonly message: string;
  /** 同样的输入重试是否可能成功。 */
  readonly retryable: boolean;
  /** 面向模型的下一步（该调什么 / 改什么 / 等什么）。 */
  readonly hint: string;
  /**
   * 结构化补充（信封的一等字段，v1.22 起）：仅有需要的服务码才带（首个：character_not_in_active_instance）。
   * 放机器要读的事实（哪个角色、哪两个副本对不上）；message 仍是面向人的一句话。
   */
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface McpSuccessEnvelope<T = unknown> {
  readonly ok: true;
  readonly data: T;
}

export interface McpFailureEnvelope {
  readonly ok: false;
  readonly error: McpErrorPayload;
}

export type McpEnvelope<T = unknown> = McpSuccessEnvelope<T> | McpFailureEnvelope;

/**
 * 错误码元数据表（附录 A 总表的代码侧镜像）。
 * message 是默认文案（工具可按上下文覆盖），hint 是默认的下一步建议。
 */
export const MCP_ERROR_CATALOG: Readonly<Record<McpErrorCode, Omit<McpErrorPayload, 'code'>>> = {
  invalid_arguments: {
    message: '入参不满足工具的约束',
    retryable: false,
    hint: '按工具 description 里的边界改参数后重试',
  },
  unknown_character: {
    message: '未找到该角色的档案',
    retryable: false,
    hint: '用 stratix_registry 查可用的角色 id',
  },
  character_not_in_active_instance: {
    message: '该角色在档，但不在当前活跃副本的世界态里',
    retryable: false,
    hint: '让界面切回该角色所在的副本，或重启服务（开机会从快照与库整份恢复名册）；不要换 id 重试',
  },
  character_unbound: {
    message: '该角色未绑定 CLI agent',
    retryable: false,
    hint: '先在角色档案里绑定 agent，再派单',
  },
  agent_not_installed: {
    message: '该角色绑定的 CLI 未被检出',
    retryable: false,
    hint: '安装该 CLI 或换一个已装好的角色',
  },
  character_offline: {
    message: '该角色当前离线',
    retryable: true,
    hint: '等 CLI 恢复在线后重试，或换一位在线角色',
  },
  chat_busy: {
    message: '该角色已有对话轮次在跑',
    retryable: true,
    hint: '等这一轮结束后再发',
  },
  task_not_found: {
    message: '任务不存在',
    retryable: false,
    hint: '用 stratix_world_snapshot 确认任务 id',
  },
  task_not_cancellable: {
    message: '任务不在排队相位，无法取消',
    retryable: false,
    hint: '先查 stratix_task_status 看当前相位',
  },
  task_not_steerable: {
    message: '这条任务现在不接追加指令',
    retryable: false,
    hint: '按 details.code 分头处理：not-running / already-terminal 等 ⇒ 换一条在跑的任务；already-steering ⇒ 等上一条追加指令被接手；awaiting-approval ⇒ 先批准或驳回；no-active-run ⇒ 在执行所在的那一侧追加；evaluation-active ⇒ 自循环任务不追加',
  },
  task_capacity_exceeded: {
    message: '任务队列已满',
    retryable: true,
    hint: '等在办任务收尾后重试',
  },
  driver_not_active: {
    message: '当前 driver 不是该项目的活跃编排者',
    retryable: false,
    hint: '用 stratix_driver_status 查活跃 driver，再用 stratix_driver_claim 显式接管后重试',
  },
  mission_not_found: {
    message: '编组任务不存在',
    retryable: false,
    hint: '用 stratix_world_snapshot 确认 mission id',
  },
  mission_capacity_exceeded: {
    message: '编组任务数已满',
    retryable: true,
    hint: '等在办编组任务收尾后重试',
  },
  context_capacity_exceeded: {
    message: '项目上下文文件已到上限，先压缩再追加',
    retryable: false,
    hint: '用 stratix_context_get 读全文，压成更短的版本后用 stratix_context_compact 替换，再追加',
  },
  mission_terminal: {
    message: '编组任务已收尾，不再接受该操作',
    retryable: false,
    hint: '用 stratix_mission_status 看当前相位；终态任务不改写历史，需要重开就新建一条',
  },
  illegal_transition: {
    message: '状态机拒绝该迁移',
    retryable: false,
    hint: '先查当前相位，再决定下一步动作',
  },
  session_not_found: {
    message: '会话不存在',
    retryable: false,
    hint: '用 stratix_session_list 重新列一遍会话，取一个真实的会话 id',
  },
  unsupported_kind: {
    message: '该类会话不支持此操作',
    retryable: false,
    hint: '换一条支持该操作的会话（如对话类会话）再试',
  },
  // SAC 批次集成（wave-a）：其它切片新加的码一律排在 internal_error **之前** ——
  // task_scope_violation（SAC A3）必须紧跟 internal_error 且是目录最后一枚（registry.test.ts 钉住了这两点）。
  dispatch_policy_invalid: {
    message: '调度策略不合法',
    retryable: false,
    hint: '按文案里列出的字段逐条改好，先不带 confirm 预览，再带 confirm 落盘',
  },
  unknown_label: {
    message: '标签不在受控词表里',
    retryable: false,
    hint: '先用 stratix_label_define（action=list）查词表；要用的标签还没定义就用 action=add 加进去，或改成已有的标签',
  },
  capability_not_found: {
    message: '能力登记表里没有这条记录',
    retryable: false,
    hint: '用 stratix_capability_get（不带 key）列全部记录确认 key 的写法；新 worker 用 stratix_worker_profile_set 登记',
  },
  unknown_pool: {
    message: '这个池名不在调度策略里',
    retryable: false,
    hint: '先用 stratix_dispatch_policy_get 看现有池名（池名：小写字母开头，其后小写字母 / 数字 / -，最长 40 位）；要用的池还没定义就用 stratix_dispatch_policy_set 在 pools 里定义，或改成已有的池',
  },
  no_claimable_task: {
    message: '没有可认领的任务',
    retryable: true,
    hint: 'details.reason 是 no_candidates（待领池是空的）就等有任务入队再来；是 all_excluded 就按 details.excluded 的逐条原因处理后再认领',
  },
  claim_conflict: {
    message: '票面上的任务已被别的 worker 领走或占住',
    retryable: true,
    hint: '按 details.next_candidate（如有）带 worker_id 或新的唤醒票重新认领；没有下一条就等泵发下一张票',
  },
  wake_ticket_invalid: {
    message: '唤醒票无效',
    retryable: false,
    hint: '票不存在、已过期、已回收，或与 worker_id 不是同一个 worker；没有票时改带 worker_id 认领',
  },
  task_not_claimable: {
    message: '任务当前不可认领',
    retryable: false,
    hint: '按 details.tasks 的逐条原因处理（依赖未满足 / 写范围互斥 / 已不在排队）后再重新认领',
  },
  // 自循环副驾确认五码（v1.61 · `stratix_eval_confirm`）：排在 internal_error 之前 ——
  // 既不贴着 internal_error（那段序被 pull-result.test.ts 钉住），也不动 task_scope_violation 收尾。
  eval_loop_not_found: {
    message: '这个任务没有自循环',
    retryable: false,
    hint: '用 stratix_copilot_status 看这个任务有没有自循环；没有就别确认 —— 换一条任务',
  },
  eval_loop_not_confirmable: {
    message: '这条自循环当前不接副驾确认',
    retryable: false,
    hint: '读 details.status 看它停在哪一步：只有 needs_driver（等副驾确认）才接确认，其余相位等它推进或改走人工',
  },
  eval_self_approval_forbidden: {
    message: '实现者不能确认自己的自循环',
    retryable: false,
    hint: '换一位不是实现者的活跃副驾来确认；自循环的裁决权归副驾，不归实现者',
  },
  eval_decision_conflict: {
    message: '并发确认在途，这次裁决没被受理',
    retryable: true,
    hint: '等上一项副驾决策落地（或自动副驾决策完成）后再确认一次；别换参数原样重试',
  },
  eval_decision_rejected: {
    message: '服务层按同一套校验拒了这次裁决',
    retryable: false,
    hint: '读 details.reason 的拒因改：确认点不匹配 / 摘要空 / 预算耗尽 / 批准绑定失效各自有各的下一步',
  },
  // 写面调用方身份门（mission_1798519797778_147 · caller-guard）：排在 eval 段之后、持有校验段
  //   （task_not_held）之前 —— 不贴 internal_error（「fanout_blocked 紧贴 internal_error」的段序
  //   被 pull-result.test.ts 钉住），也不动 task_scope_violation 收尾（registry.test.ts）。
  write_caller_required: {
    message: '写面工具需要调用方身份凭据',
    retryable: false,
    hint: '带 `Authorization: Bearer <调用方身份>` 头重试；服务端用环境变量 STRATIX_MCP_CALLER（逗号分隔的调用方名单）配置可接受的身份；只读工具不受影响',
  },
  task_not_held: {
    message: '任务不在调用方持有的在办拉取式任务里',
    retryable: false,
    hint: '只对自己认领持有中的拉取式任务生效：details.reason 是 not_pull（不是拉取式任务）/ not_running（已不在办，终态不改写）/ no_claim（没有认领记录）/ other_worker（在别的 worker 名下）；要接别的任务用 stratix_task_claim 重新认领',
  },
  claim_epoch_mismatch: {
    message: '认领 epoch 对不上：租约已过期，旧 epoch 的调用一律作废',
    retryable: false,
    hint: '租约过期后 claim_epoch 已递增：重新用 stratix_task_claim 认领这条任务后再报结局；之后在到期前用 stratix_task_heartbeat 续租',
  },
  wake_receipt_mismatch: {
    message: '唤醒票绑定的任务与这次认领要对上的任务不一致：回执作废',
    retryable: false,
    hint: '错在票侧（票是编排方签的），不在你：停下当前任务，向编排方报告这张票的绑定不符，等它重新签票；不要拿同一张票反复重试，也不要改干别的任务',
  },
  goal_not_found: {
    message: '任务不存在或没有挂 goal',
    retryable: false,
    hint: 'goal 是任务上的可选字段：确认 task_id 没写错；没挂 goal 的任务先用 stratix goal set 挂载（CLI），或换一条带 goal 的任务',
  },
  goal_not_climbing: {
    message: 'goal 已不在爬山相位',
    retryable: false,
    hint: 'goal.phase 是 converged / stalled / aborted 之一（回执 details.phase 有具体值）：终态 goal 不再推进，读 goal_get 照实回报即可',
  },
  goal_evidence_unreadable: {
    message: '证据文件读不了或形状不对',
    retryable: true,
    hint: 'details.ref 是读不了的文件：确认路径存在且可读；门禁证据要是一份带布尔 passed 的 JSON（gates.json），评审证据要过 C08 verdict schema',
  },
  program_not_found: {
    message: 'program 不存在',
    retryable: false,
    hint: 'program id 是 stratix_program_create 建档时生成的：确认 program_id 没写错；还没有就先建一个（goal_text 必给）',
  },
  program_not_climbing: {
    message: 'program 已不在推进（终态或不可聚合）',
    retryable: false,
    hint: 'details.phase 是 converged / stalled / aborted 之一（回执里有具体值）：终态 program 不再聚合，读 program_get 照实回报即可',
  },
  program_evidence_unreadable: {
    message: '人审证据读不了或形状不对',
    retryable: true,
    hint: 'details.ref 是读不了的文件：确认路径存在且可读；人审证据要是一份顶层带布尔 passed 的 JSON（可选 at 毫秒时间戳）',
  },
  // 有序管线（task_1798220727984_47 · mission_1798216997307_33）：目录插入位置照 dualtrack_rejected
  // 的先例 —— 排在 program 三码之后、扇出闸码之前，不碰「fanout_blocked 紧贴 internal_error」
  // 的既有段序契约（registry.test.ts 钉住的顺序不被本单顶歪）。
  pipeline_not_found: {
    message: '管线不存在',
    retryable: false,
    hint: 'pipeline id 是 stratix_pipeline_create 建档回执里的那一个：确认 pipeline_id 没写错；stratix_pipeline_query 不带 pipeline_id 可查现存清单',
  },
  pipeline_rejected: {
    message: '建管线被拒：计划不合法',
    retryable: false,
    hint: '按 details.issues 逐条改：mission_ids 为空 / 超过单管线上限 16 段 / 含不在册的编组任务（先 stratix_mission_create 建单再排管线）',
  },
  // 方案双轨（task_1797188373044_1）：目录里的**新码不贴着 internal_error 插** ——
  // 既有段序钉住「fanout_blocked 紧贴 internal_error 之前」（pull-result.test.ts），
  // 插在中间会把那条契约顶歪；本码排在 program 三码之后、扇出闸码之前，两头都不碰。
  dualtrack_rejected: {
    message: '双轨操作被拒：轨道计划不合法，或这条编组任务不是双轨 / 轨道还没跑完',
    retryable: false,
    hint: '按 details 里的逐条理由改：轨道计划不合法就换角色（双轨要求不同模型族）或补齐共享 brief 四段；不是双轨就先经 stratix_mission_dualtrack 派生；轨道没收尾就等它跑完再合成',
  },
  // SAC 批次集成（wave-a）：其它切片新加的码一律排在 internal_error **之前** ——
  // task_scope_violation（SAC A3）必须紧跟 internal_error 且是目录最后一枚（registry.test.ts 钉住了这两点）。
  fanout_blocked: {
    message: '任务树扇出超上限，入队被拦',
    retryable: false,
    hint: '扇出闸拦的是树上这个位置：按 details.reason 砍枝（收掉父任务下的活跃子任务，或把任务挂到更浅的父任务上），或经 stratix_dispatch_policy_set 调高 fanout 上限（details.limit 是撞上的那条）后再入队；改参数原样重试没有用',
  },
  internal_error: {
    message: '内部异常',
    retryable: true,
    hint: '稍后重试；若持续失败请查服务端日志',
  },
  task_scope_violation: {
    message: '作用域令牌只允许操作它绑定的那一个任务，本次调用越出了作用域',
    retryable: false,
    hint: '只用作用域白名单里的工具，task_id 只用令牌绑定的那一个；不要改参数试探别的任务或工具',
  },
};

/** 成功信封。 */
export function ok<T>(data: T): McpSuccessEnvelope<T> {
  return { ok: true, data };
}

/**
 * 失败信封。message / hint / retryable 可覆盖默认值（覆盖时必须仍取自附录 A 的语义）。
 * `details`（可选）：结构化补充，原样放进 error —— 不给（或给了 undefined）⇒ 信封里没有这个键。
 */
export function fail(
  code: McpErrorCode,
  message?: string,
  overrides?: {
    readonly retryable?: boolean;
    readonly hint?: string;
    readonly details?: Readonly<Record<string, unknown>>;
  }
): McpFailureEnvelope {
  const base = MCP_ERROR_CATALOG[code];
  const details = overrides?.details;
  return {
    ok: false,
    error: {
      code,
      message: message ?? base.message,
      retryable: overrides?.retryable ?? base.retryable,
      hint: overrides?.hint ?? base.hint,
      ...(details === undefined ? {} : { details }),
    },
  };
}

/**
 * 工具执行期抛出的错误 —— handler 用它表达「业务失败」。
 * server.ts 捕获后转成 isError=true 的失败信封（不进 JSON-RPC error 层）。
 */
export class McpToolError extends Error {
  readonly code: McpErrorCode;
  readonly retryable: boolean;
  readonly hint: string;
  /** 结构化补充（可选）：没给 = undefined，转信封时不出这个键。 */
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(
    code: McpErrorCode,
    message?: string,
    overrides?: {
      readonly retryable?: boolean;
      readonly hint?: string;
      readonly details?: Readonly<Record<string, unknown>>;
    }
  ) {
    const base = MCP_ERROR_CATALOG[code];
    super(message ?? base.message);
    this.name = 'McpToolError';
    this.code = code;
    this.retryable = overrides?.retryable ?? base.retryable;
    this.hint = overrides?.hint ?? base.hint;
    this.details = overrides?.details;
  }

  /** 转成失败信封（带 details —— 信封的一等字段）。 */
  toEnvelope(): McpFailureEnvelope {
    return fail(this.code, this.message, {
      retryable: this.retryable,
      hint: this.hint,
      details: this.details,
    });
  }
}

/**
 * 信封 → MCP 工具结果。
 * content 文本块放 JSON 字符串（任何 client 都能读），structuredContent 放结构化信封
 * （支持该字段的 client 直接取用）。业务失败时 isError=true。
 */
export function toToolResult(envelope: McpEnvelope): ToolCallResult {
  const text = JSON.stringify(envelope);
  const content = [{ type: 'text' as const, text }];
  if (envelope.ok) {
    return { content, structuredContent: envelope };
  }
  return { content, isError: true, structuredContent: envelope };
}
