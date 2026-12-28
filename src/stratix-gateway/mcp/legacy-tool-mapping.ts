/**
 * 文件职责：**旧 87 工具 → 新路径的映射表（唯一事实源）**（@since task_1798494506110_16 ·
 *   docs/design/mcp-surface-final-spec.md §8 S5「门禁重写：MCP-TOOL-MATRIX / compat 由映射表派生」）。
 *
 * 干什么：
 *   ① 逐条登记旧 87 件的去向（四类处置，见 LegacyDisposition）：
 *      `domain_action`（收编为 18 域工具的某个 action）/ `worker_cli`（归 CLI 自举层 §4.1）/
 *      `world_side`（world UI 相机遗留面，随订阅机制归 world 侧）/ `rest_internal`（不进 18 域编排面，
 *      仍留主面原名或内部结算面 —— 零功能删除）；
 *   ② 给出每件的**新路径**（domain_tool + action；S3 增强件经 `via` 标注）——
 *      这是「工具名映射 / 参数面等价 / 返回信封等价」三类对账断言的取值来源；
 *   ③ 给出版本钉子：旧 87 件一件不少（零功能删除），域工具面 18 件齐全。
 *
 * 「旧 87 件」是哪 87 件（可逐条复算，来源写死在本文件）：
 *   ① 主面 83 件 = S2a 域工具化之前（commit 7bb741bf^）docs/MCP-SPEC.md 的 MCP-TOOL-MATRIX 矩阵块行；
 *   ② 副驾面专有备忘四件 = `stratix_memo_list / get / set / delete`（ATLAS_MCP_TOOLS + 副驾白名单，
 *      矩阵块从未列过它们 —— 设计 §0「现役 MCP 87 工具」正是 83 + 4 这一口径）；
 *   83 + 4 = 87。**新件不进这张表**（S3 的 21 件增强实现件、escalate_get / escalate_wait 等）。
 *
 * 单一源纪律：
 *   1. 本表是**声明式**的（不 import 注册表自证）—— 否则「路由到哪」会变成循环论证；
 *   2. 表里的每一行都由 `surface-derivation.ts` **反向核对代码**：域 action 路由必须真的指向该旧工具
 *      （或 `via` 标注的增强件），参数面必须真的等价 —— 对不上即门禁红；
 *   3. 改这张表 = 改门禁口径（要连带动派生产物与对账用例一起改），不得只改表不改产物。
 *
 * 禁止事项：
 *   1. 在本表里写旧工具**没有**的新能力（新增能力走 §6 必含清单，落在新件上，不在本表）；
 *   2. 删行来「消灭」差异 —— 旧工具一件不删（零功能删除是 §0 铁律）；处置变了改 disposition，不删行；
 *   3. 手抄参数表 —— 参数面等价由代码核对（见 surface-derivation.ts），本表只登记路径。
 */

export type LegacyDisposition = 'domain_action' | 'worker_cli' | 'world_side' | 'rest_internal';

export interface LegacyToolMapping {
  /** 旧工具名（87 件之一）。 */
  readonly legacy: string;
  /** 处置类别（对应设计 §5 的四类归属）。 */
  readonly disposition: LegacyDisposition;
  /** 新路径的域工具名（domain_action 必填）。 */
  readonly domainTool?: string;
  /** 新路径的 action（domain_action 必填）。 */
  readonly action?: string;
  /** 经由的 S3 增强实现件（增强件委托旧面 handler，回执只增键）—— 缺省 = 路由目标即旧工具本体。 */
  readonly via?: string;
  /** 归 CLI 自举层后的动词（worker_cli 必填 —— 对账用例据此钉「CLI 侧确有此动词」）。 */
  readonly cliVerb?: string;
  /** 处置依据（战报与对账用例的语义出处）。 */
  readonly note: string;
}

/**
 * 旧 87 件的逐条去向。
 *
 * 顺序 = 旧面注册序（矩阵块位次）：主面 83 件按位次，副驾备忘四件缀在末尾。
 * 派生产物（MCP-TOOL-MATRIX 矩阵块 / 87 条对账用例）都从这张表派生 —— 改这里就要重跑派生脚本。
 */
export const LEGACY_TOOL_MAPPING: readonly LegacyToolMapping[] = [
  { legacy: 'stratix_world_snapshot', disposition: 'domain_action', domainTool: 'stratix_field', action: 'battlefield_snapshot', note: '收编为 stratix_field.battlefield_snapshot（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_driver_status', disposition: 'domain_action', domainTool: 'stratix_driver', action: 'status', note: '收编为 stratix_driver.status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_driver_claim', disposition: 'domain_action', domainTool: 'stratix_driver', action: 'claim', note: '收编为 stratix_driver.claim（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_project_register', disposition: 'rest_internal', note: '§2.2 未立 project 域 ⇒ 未被域工具收编；仍留主面原名（零功能删除），新路径待 project 域补齐后由本表改写' },
  { legacy: 'stratix_project_list', disposition: 'rest_internal', note: '同上：project 域未立，未被域工具收编；仍留主面原名' },
  { legacy: 'stratix_project_update', disposition: 'rest_internal', note: '同上：project 域未立，未被域工具收编；仍留主面原名' },
  { legacy: 'stratix_project_archive', disposition: 'rest_internal', note: '同上：project 域未立，未被域工具收编；仍留主面原名' },
  { legacy: 'stratix_task_assign', disposition: 'domain_action', domainTool: 'stratix_task', action: 'assign', via: 'stratix_task_assign_s3', note: '收编为 stratix_task.assign（S3 增强件 stratix_task_assign_s3 委托旧面 handler，回执只增键不改旧形状）' },
  { legacy: 'stratix_task_status', disposition: 'domain_action', domainTool: 'stratix_task', action: 'status', note: '收编为 stratix_task.status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径' },
  { legacy: 'stratix_task_result', disposition: 'domain_action', domainTool: 'stratix_task', action: 'result', note: '收编为 stratix_task.result（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径' },
  { legacy: 'stratix_task_list', disposition: 'domain_action', domainTool: 'stratix_task', action: 'list', note: '收编为 stratix_task.list（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_task_wait', disposition: 'domain_action', domainTool: 'stratix_task', action: 'wait', note: '收编为 stratix_task.wait（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_unmerged_deliveries', disposition: 'domain_action', domainTool: 'stratix_delivery', action: 'unmerged', note: '收编为 stratix_delivery.unmerged（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_task_events', disposition: 'domain_action', domainTool: 'stratix_task', action: 'events', note: '收编为 stratix_task.events（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径' },
  { legacy: 'stratix_reconcile_report', disposition: 'domain_action', domainTool: 'stratix_ledger', action: 'reconcile_report', note: '收编为 stratix_ledger.reconcile_report（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_queue_status', disposition: 'domain_action', domainTool: 'stratix_field', action: 'queue_status', note: '收编为 stratix_field.queue_status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_task_discard_delivery', disposition: 'domain_action', domainTool: 'stratix_task', action: 'discard_delivery', note: '收编为 stratix_task.discard_delivery（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_delivery_merge', disposition: 'domain_action', domainTool: 'stratix_delivery', action: 'merge', note: '收编为 stratix_delivery.merge（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_task_cancel', disposition: 'domain_action', domainTool: 'stratix_task', action: 'cancel', note: '收编为 stratix_task.cancel（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_task_steer', disposition: 'domain_action', domainTool: 'stratix_task', action: 'steer', note: '收编为 stratix_task.steer（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_task_approve', disposition: 'domain_action', domainTool: 'stratix_task', action: 'approve', note: '收编为 stratix_task.approve（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_task_reject', disposition: 'domain_action', domainTool: 'stratix_task', action: 'reject', note: '收编为 stratix_task.reject（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_task_ask_progress', disposition: 'domain_action', domainTool: 'stratix_task', action: 'ask_progress', note: '收编为 stratix_task.ask_progress（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_task_attach_link', disposition: 'domain_action', domainTool: 'stratix_task', action: 'attach_link', note: '收编为 stratix_task.attach_link（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_create', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'create', note: '收编为 stratix_mission.create（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_decompose', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'decompose', note: '收编为 stratix_mission.decompose（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_dualtrack', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'dualtrack', note: '收编为 stratix_mission.dualtrack（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_dualtrack_synthesize', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'synthesize', note: '收编为 stratix_mission.synthesize（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_status', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'status', note: '收编为 stratix_mission.status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_update', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'update', note: '收编为 stratix_mission.update（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_checkpoint', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'checkpoint', note: '收编为 stratix_mission.checkpoint（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_confirm', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'confirm', note: '收编为 stratix_mission.confirm（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_withdraw', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'withdraw', note: '收编为 stratix_mission.withdraw（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_cancel', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'cancel', note: '收编为 stratix_mission.cancel（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_complete', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'complete', note: '收编为 stratix_mission.complete（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_reopen', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'reopen', note: '收编为 stratix_mission.reopen（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_mission_halt', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'halt', note: '收编为 stratix_mission.halt（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_chat_send', disposition: 'rest_internal', note: '旧面会话发消息，§2.2 无对应域；未被域工具收编；仍留主面原名' },
  { legacy: 'stratix_mission_ready', disposition: 'domain_action', domainTool: 'stratix_mission', action: 'ready', note: '收编为 stratix_mission.ready（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_copilot_status', disposition: 'domain_action', domainTool: 'stratix_field', action: 'copilot_status', note: '收编为 stratix_field.copilot_status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_usage_list', disposition: 'domain_action', domainTool: 'stratix_ledger', action: 'usage_list', note: '收编为 stratix_ledger.usage_list（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_registry', disposition: 'domain_action', domainTool: 'stratix_team', action: 'registry', note: '收编为 stratix_team.registry（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_session_list', disposition: 'domain_action', domainTool: 'stratix_session', action: 'list', note: '收编为 stratix_session.list（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_session_get', disposition: 'domain_action', domainTool: 'stratix_session', action: 'get', note: '收编为 stratix_session.get（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_session_interrupt', disposition: 'domain_action', domainTool: 'stratix_session', action: 'interrupt', note: '收编为 stratix_session.interrupt（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_session_resume', disposition: 'domain_action', domainTool: 'stratix_session', action: 'resume', note: '收编为 stratix_session.resume（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_session_fork', disposition: 'domain_action', domainTool: 'stratix_session', action: 'fork', note: '收编为 stratix_session.fork（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_character_create', disposition: 'domain_action', domainTool: 'stratix_team', action: 'roster_create', note: '收编为 stratix_team.roster_create（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_character_delete', disposition: 'rest_internal', note: '名册删除面未收编（team 域只收 roster_create / roster_edit）；仍留主面原名' },
  { legacy: 'stratix_character_edit', disposition: 'domain_action', domainTool: 'stratix_team', action: 'roster_edit', note: '收编为 stratix_team.roster_edit（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_context_get', disposition: 'domain_action', domainTool: 'stratix_context', action: 'get', note: '收编为 stratix_context.get（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径' },
  { legacy: 'stratix_context_append', disposition: 'domain_action', domainTool: 'stratix_context', action: 'append', note: '收编为 stratix_context.append（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_context_compact', disposition: 'domain_action', domainTool: 'stratix_context', action: 'compact', note: '收编为 stratix_context.compact（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_dispatch_policy_get', disposition: 'domain_action', domainTool: 'stratix_dispatch', action: 'policy_get', note: '收编为 stratix_dispatch.policy_get（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_dispatch_policy_set', disposition: 'domain_action', domainTool: 'stratix_dispatch', action: 'policy_set', note: '收编为 stratix_dispatch.policy_set（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_label_define', disposition: 'domain_action', domainTool: 'stratix_label', action: 'define', note: '收编为 stratix_label.define（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；域面只收 define（分发时把旧面 action 固定补成 add）—— 旧面 list / remove 仍走旧面原名，零功能删除' },
  { legacy: 'stratix_capability_get', disposition: 'domain_action', domainTool: 'stratix_executor', action: 'capability', note: '收编为 stratix_executor.capability（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_worker_profile_set', disposition: 'rest_internal', note: 'worker 画像写面未收编（team 域只收 registry）；仍留主面原名' },
  { legacy: 'stratix_task_enqueue', disposition: 'domain_action', domainTool: 'stratix_task', action: 'enqueue', note: '收编为 stratix_task.enqueue（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径' },
  { legacy: 'stratix_task_claim', disposition: 'worker_cli', cliVerb: 'pull', note: 'worker 运行时动词 ⇒ CLI 自举层（§4.1 pull）—— worker 不接触 MCP，不进任何域工具' },
  { legacy: 'stratix_task_heartbeat', disposition: 'worker_cli', cliVerb: 'progress', note: 'worker 运行时动词 ⇒ CLI 自举层（§4.1 progress）—— worker 不接触 MCP，不进任何域工具' },
  { legacy: 'stratix_task_complete', disposition: 'worker_cli', cliVerb: 'done', note: 'worker 运行时动词 ⇒ CLI 自举层（§4.1 done）—— worker 不接触 MCP，不进任何域工具' },
  { legacy: 'stratix_task_fail', disposition: 'domain_action', domainTool: 'stratix_task', action: 'fail', note: '收编为 stratix_task.fail（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径' },
  { legacy: 'stratix_task_question', disposition: 'domain_action', domainTool: 'stratix_task', action: 'question', note: '收编为 stratix_task.question（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径' },
  { legacy: 'stratix_review_submit', disposition: 'domain_action', domainTool: 'stratix_governance', action: 'review_submit', note: '收编为 stratix_governance.review_submit（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_goal_get', disposition: 'domain_action', domainTool: 'stratix_goal', action: 'get', via: 'stratix_goal_get_s3', note: '收编为 stratix_goal.get（S3 增强件 stratix_goal_get_s3 委托旧面 handler，回执只增键不改旧形状）' },
  { legacy: 'stratix_goal_propose', disposition: 'domain_action', domainTool: 'stratix_goal', action: 'propose', note: '收编为 stratix_goal.propose（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_goal_advance', disposition: 'domain_action', domainTool: 'stratix_goal', action: 'advance', note: '收编为 stratix_goal.advance（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_program_create', disposition: 'domain_action', domainTool: 'stratix_program', action: 'create', note: '收编为 stratix_program.create（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_program_get', disposition: 'domain_action', domainTool: 'stratix_program', action: 'get', note: '收编为 stratix_program.get（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_program_advance', disposition: 'domain_action', domainTool: 'stratix_program', action: 'advance', note: '收编为 stratix_program.advance（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_camera_enter_overview', disposition: 'world_side', note: 'world UI 相机控制遗留面 ⇒ 移出主仓 MCP 面，随订阅机制归 world 侧（§5 相机处置）；主仓不依赖 world' },
  { legacy: 'stratix_camera_exit_overview', disposition: 'world_side', note: 'world UI 相机控制遗留面 ⇒ 移出主仓 MCP 面，随订阅机制归 world 侧（§5 相机处置）；主仓不依赖 world' },
  { legacy: 'stratix_camera_center', disposition: 'world_side', note: 'world UI 相机控制遗留面 ⇒ 移出主仓 MCP 面，随订阅机制归 world 侧（§5 相机处置）；主仓不依赖 world' },
  { legacy: 'stratix_camera_focus_unit', disposition: 'world_side', note: 'world UI 相机控制遗留面 ⇒ 移出主仓 MCP 面，随订阅机制归 world 侧（§5 相机处置）；主仓不依赖 world' },
  { legacy: 'stratix_vision_describe', disposition: 'domain_action', domainTool: 'stratix_vision', action: 'describe', note: '收编为 stratix_vision.describe（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_eval_confirm', disposition: 'domain_action', domainTool: 'stratix_governance', action: 'eval_confirm', note: '收编为 stratix_governance.eval_confirm（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_release_deploy', disposition: 'domain_action', domainTool: 'stratix_release', action: 'deploy', note: '收编为 stratix_release.deploy（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_release_drift', disposition: 'domain_action', domainTool: 'stratix_release', action: 'drift', note: '收编为 stratix_release.drift（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_escalate_report', disposition: 'domain_action', domainTool: 'stratix_governance', action: 'escalate_report', note: '收编为 stratix_governance.escalate_report（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_team_create', disposition: 'domain_action', domainTool: 'stratix_team', action: 'create', note: '收编为 stratix_team.create（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_team_bootstrap', disposition: 'domain_action', domainTool: 'stratix_team', action: 'bootstrap', note: '收编为 stratix_team.bootstrap（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_team_wizard', disposition: 'domain_action', domainTool: 'stratix_team', action: 'wizard', note: '收编为 stratix_team.wizard（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）' },
  { legacy: 'stratix_memo_list', disposition: 'rest_internal', note: '副驾面专有备忘面（ATLAS_MCP_TOOLS + 副驾白名单），不进 18 域编排面；仍以原名在副驾面暴露' },
  { legacy: 'stratix_memo_get', disposition: 'rest_internal', note: '副驾面专有备忘面（ATLAS_MCP_TOOLS + 副驾白名单），不进 18 域编排面；仍以原名在副驾面暴露' },
  { legacy: 'stratix_memo_set', disposition: 'rest_internal', note: '副驾面专有备忘面（ATLAS_MCP_TOOLS + 副驾白名单），不进 18 域编排面；仍以原名在副驾面暴露' },
  { legacy: 'stratix_memo_delete', disposition: 'rest_internal', note: '副驾面专有备忘面（ATLAS_MCP_TOOLS + 副驾白名单），不进 18 域编排面；仍以原名在副驾面暴露' },
];

/** 旧工具件数（设计 §0「现役 MCP 87 工具」：主面 83 + 副驾备忘 4）。 */
export const LEGACY_TOOL_COUNT = LEGACY_TOOL_MAPPING.length;

/** 旧工具名清单（派生顺序 = 本表顺序）。 */
export const LEGACY_TOOL_NAMES: readonly string[] = LEGACY_TOOL_MAPPING.map((row) => row.legacy);

/** 四类处置的件数（按表现算 —— 派生口径，勿手抄）。 */
export const LEGACY_DISPOSITION_COUNTS: Readonly<Record<LegacyDisposition, number>> = Object.freeze(
  LEGACY_TOOL_MAPPING.reduce<Record<LegacyDisposition, number>>(
    (acc, row) => {
      acc[row.disposition] += 1;
      return acc;
    },
    { domain_action: 0, worker_cli: 0, world_side: 0, rest_internal: 0 },
  ),
);
