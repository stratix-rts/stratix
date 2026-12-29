/**
 * 文件职责：编排面的**心智模型单一源**（docs/design/mcp-surface-final-spec.md §6 必含清单组 2 ——
 *   两张状态机表 + 枚举表 + runbook 四条）。表里的相位词全部是 **core 实况**
 *   （task 六态 / mission 七相 / 单位四态，取自 @stratix-rts/task-engine 与 contracts 的词表），
 *   设计文档 §2.0/§2.1 的编排词（pending / assigned / held / done / rejected）以「≙」映射行给出 ——
 *   §2.1 注记写明的「core 实况差距」在这里照实呈现，不拿设计语义冒充实现。
 * 输入：无（纯常量；相位词表用 satisfies 钉在类型上，词表漂移 = 编译红）。
 * 输出：四组文本行（任务状态机 / 编组状态机 / 枚举表 / runbook），由域工具描述（tools/domain.ts）
 *   逐字拼进「说明面」；S4 的 MCP instructions / help 从同一份派生，不另抄。
 * 禁止事项：
 *   1. 在这里写与 core 不一致的相位 —— 每一行都要能在 task-machine.ts / mission-machine.ts 找到对应分支；
 *   2. 提到不存在的工具名 —— 描述守卫（tool-contract）会把悬空的 stratix_* 引用判红；
 *   3. 把表写成动态生成 —— 说明面是静态文档，运行期不算相位。
 *
 * @since task_1798458602204_9（S3 T1 · 组 2）。
 */

import type { MissionPhase, TaskStatus } from '@stratix-rts/task-engine';
import { MISSION_PRIORITIES } from '@stratix-rts/task-engine';

// REVIEW_DECISIONS 是 core 的契约名（src/core/review/verdict.ts）—— 架构铁律 LAW-5「契约单一事实源」：
//   这里只 import 不另写（与 tools/pull.ts 同一引法），词表漂移 = 编译/门禁红。
import { REVIEW_DECISIONS } from '../../core/review';

/** 任务六态（core 实况；顺序 = TaskStatus 联合的书写序）。 */
export const TASK_STATES: readonly TaskStatus[] = [
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'cancelled',
];

/** 编组八相（core 实况；`halted` 为 S3 T4 新增的可逆挂起相位）。 */
export const MISSION_PHASES: readonly MissionPhase[] = [
  'draft',
  'pending',
  'confirmed',
  'running',
  'halted',
  'awaiting_review',
  'done',
  'cancelled',
];

/** 单位四态（contracts 的 UnitStatus；角色在战场上的忙闲投影）。 */
export const UNIT_STATES: readonly string[] = ['idle', 'busy', 'offline', 'error'];

/** 评审裁决词表：REVIEW_DECISIONS（core 契约，文件头 import）—— 不在本文件另写一份。 */

/** 升级投递通道词表（stratix_escalate_report 的 level 实况）。 */
export const ESCALATE_LEVELS: readonly string[] = ['copilot', 'human'];

/**
 * 任务状态机表（core 实况 + 编排词映射）。
 * 每条迁移行都对应 task-machine.ts `applyTaskAction` 的一个 case（括号里点名动作）。
 */
export const TASK_STATE_MACHINE_LINES: readonly string[] = [
  '■ 任务状态机（core 六态；括号 = 触发它的工具动作）',
  'queued → running：派定任务被派发泵出队开工（start）/ 拉取式任务被 worker 认领（claim）',
  'running → completed：worker 显式交付（complete）—— done 唯一不可逆终态',
  'queued / running / awaiting_approval → failed：报失败（fail；worker 报失败 / 守门拦截直达）—— failed 可 reopen',
  'completed → failed：代位拒收（proxyReject，受控终态开口，仅活跃 driver 可发起；拒收后同 failed 可 reopen）',
  'running → awaiting_approval：计划挂起（requestApproval）',
  'awaiting_approval → running：计划批准（approve，即编排词 resume）/ 计划驳回后保持挂起（reject，写 rejectedAt，可 resubmit 重提）',
  'queued → cancelled：排队取消（cancel）',
  'running / awaiting_approval → cancelled：父会话在办撤单（cancel·inFlight，不连坐编组）',
  'failed / cancelled → queued：重开（reopen，@since S3 T1）—— 上一轮终态记进 reopenHistory，任务回队列走正常派发',
  '终态口径：completed 不可逆（唯一例外 = 上面的代位拒收开口）；failed / cancelled 可 reopen；其余相位不是终态',
  '编排词映射：pending≙queued · assigned≙已派定承接人的 queued · held≙awaiting_approval · done≙completed · rejected≙计划驳回（非终态）',
];

/** 编组状态机表（core 八相；每条迁移行对应 mission-machine.ts 的一个 case）。 */
export const MISSION_STATE_MACHINE_LINES: readonly string[] = [
  '■ 编组任务状态机（core 八相；括号 = 触发它的 action）',
  'draft / pending → pending | confirmed：挂成员（assign）；pending → confirmed：确认（confirm·accept）；pending → cancelled：确认时驳回（confirm·reject）',
  'confirmed → running：开工（start）',
  'running → awaiting_review：结算进待复核（settle / settle-channel-reassign）；running → pending：运营死因改道（defer）',
  'awaiting_review → running：重开（reopen，仅此一相可 reopen）/ 自动重试（retry-automatic）/ 释放人工复核（release-manual-review）',
  'awaiting_review → done：收尾（complete，只认复核后的显式关闭）；pending → done：撤回确认 / 交付已并回血统的收割关单（withdraw-confirm / harvest-complete）',
  'confirmed / running / awaiting_review → halted：可逆挂起（suspend，stratix_mission 域的独立 action；resume 与它配对恢复）；halted → 原相位：恢复（resume）—— halt 超时策略（haltPolicy.onTimeout=resume）到点由编排面自动 resume；挂起级联把名下在办角色任务逐条 hold（status 原值不动 + hold 留痕，pending 不动）',
  '任意相位 → cancelled：叫停（cancel）；cancelled → pending：受控复活（revive，原检查点保留并追加 mission_reopen 台账）；done 不可逆',
  '级联（实况）：任务失败按失败码分流 —— 连坐码把编组带去 cancelled（可配豁免），hold 码只记检查点、编组保持 running 可返修重派；在办撤单不连坐',
];

/** 枚举表（词表全部是 core 实况；设计词表有出入的地方以「设计词」行标出）。 */
export const ENUM_TABLE_LINES: readonly string[] = [
  '■ 枚举表',
  `priority：${MISSION_PRIORITIES.join(' / ')}（缺省 P2）`,
  `task.state：${TASK_STATES.join(' / ')}（done≙completed 唯一不可逆终态；failed / cancelled 可 reopen → queued；awaiting_approval 可 resume → running）`,
  `mission.state：${MISSION_PHASES.join(' / ')}（done 不可逆；cancelled 可 revive → pending；halted 非终态可 resume 回原相位；reopen 认 awaiting_review → running）`,
  `unit.state：${UNIT_STATES.join(' / ')}（角色单位的忙闲投影；设计词 idle / claimed / running 对应驱动权与车道口径，以 unit.state 为准）`,
  `review.decision：${REVIEW_DECISIONS.join(' / ')}（stratix_governance review_submit；设计词 verdict pass / fail 尚未落地）`,
  `escalate.level：${ESCALATE_LEVELS.join(' / ')}（stratix_escalate_report；设计词 owner / ops 尚未落地）`,
];

/** runbook 四条（§2.5 四段：模型 / 起步 / 约定 / 边界）。 */
export const RUNBOOK_LINES: readonly string[] = [
  '■ runbook',
  '① 模型：编组任务（mission）是委托容器，角色任务（task）是执行单元，一对多；任务挂编组（enqueue 带 missionId），编组按子任务终态聚合收尾。',
  '② 起步：建队（stratix_team roster_create）→ 建编组（stratix_mission create → confirm）→ 入队（stratix_task enqueue）→ 派定（stratix_task assign；派单前 stratix_driver status 确认自己是活跃 driver）→ 等待（stratix_task wait）→ 验收（stratix_governance review_submit）→ 并回（stratix_delivery merge）。',
  '③ 约定：写成功回执带具名主键 + state + envelope_at（ISO8601 UTC）；失败回执 ok:false + code + message（invalid_transition = 状态机拒绝 / not_found / precondition / lane_busy / merge_conflict）；任务全文读 stratix_task get，事件流读 stratix_task events。',
  '④ 边界：worker 走 CLI 自举层、不接触本面；人类沟通走飞书 / 看板；相机与世界画布不在主仓 MCP 面。',
];

/** MCP initialize 的 instructions：模型 / 起步 / 约定 / 边界四段，全部从本文件既有说明行派生。 */
export const MCP_SERVER_INSTRUCTIONS: string = [
  ['■ 一、模型', RUNBOOK_LINES[1]!.replace(/^① 模型：/, ''), ...TASK_STATE_MACHINE_LINES, ...MISSION_STATE_MACHINE_LINES, ...ENUM_TABLE_LINES].join('\n'),
  ['■ 二、起步', RUNBOOK_LINES[2]!.replace(/^② 起步：/, '')].join('\n'),
  ['■ 三、约定', RUNBOOK_LINES[3]!.replace(/^③ 约定：/, ''), '阻塞提问读 task.status 的 pending_question / pending_questions，失败来源读 task.status / result 的 failureCode 与失败事件；写操作支持 idempotencyKey 去重。'].join('\n'),
  ['■ 四、边界', RUNBOOK_LINES[4]!.replace(/^④ 边界：/, '')].join('\n'),
].join('\n\n');
