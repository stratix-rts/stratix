/**
 * 文件职责：MCP 返回体 **v3 信封层**（docs/design/mcp-surface-final-spec.md §2.4「信封层（锁死）」）——
 *   在既有工具的返回值外面**包一层**：写成功补具名主键 + state + ISO8601 UTC 时间戳；
 *   失败统一五码契约（lane_busy / precondition / merge_conflict / not_found / invalid_transition）
 *   并挂上下文附件通道（holder / blockingTasks / blockedBy）。
 * 输入：工具注册项 ToolSpec（名字 / domain / verb）与它的调用结果 ToolCallResult。
 * 输出：v3 信封（成功 `{ok:true, 具名主键, state, envelope_at, ...载荷}` / 失败
 *   `{ok:false, code, message, envelope_at, ...上下文附件}`）。
 * 禁止事项：
 *   1. 改既有信封（envelope.ts / types.ts / 各工具）—— 本文件只**包**不**改**：默认面字节不动
 *      （既有套件数百处 `.data` 断言钉死旧形状，动形状 = 大面积回归；默认包装关闭，v3 只在接线面启用）；
 *   2. 在这里做业务判定 —— 本层只做「键桥接 + 状态推导 + 错误码映射 + 附件透传」；
 *      holder / blockingTasks / blockedBy 的**业务填充**在 S3；
 *   3. 发明新错误语义 —— v3 码映射自既有 legacy 码（下方映射表），映射表外原样透传；
 *   4. 丢载荷键 —— 成功信封**展平**载荷（`...payload`），既有键全保留，只**增**键，零信息丢失。
 *
 * @since task_1798423256954_30（S1 半成品，含未定稿残留）；
 *        task_1798426510554_1（S1 收口定稿：残留清除、五码映射、附件通道、server 出口包装器）。
 */

import type { McpErrorPayload } from './envelope';
import type { ToolCallResult, ToolSpec } from './types';
/* ────────────────────────── 时间戳口径（§2.4：ISO8601 UTC）────────────────────────── */

/** 毫秒 epoch → ISO8601 UTC 字符串（Z 后缀）。信封层的唯一时间戳口径。 */
export function v3IsoTimestampUtc(epochMs?: number): string {
  return new Date(epochMs ?? Date.now()).toISOString();
}

/* ────────────────────────── 具名主键桥接表 ────────────────────────── */

/**
 * 域.动作 → 具名主键（camelCase，§2.4「禁止只用泛型 id」）。
 *
 * why 静态表而不是调用期猜键：回执键是**实现形状**（snake_case，历史口径），具名主键是
 *   **契约形状**（camelCase，与方言层「对外驼峰」同向）——静态表把「哪个动作的主键叫什么」
 *   一次定死，包装器零猜测。表外动作（读面等）不桥接，信封仍带 `envelope_at`。
 * 「域.动作」由工具注册项的 `domain` + `verb` 拼出（见 resolveV3DomainAction）——
 *   与 tools/list 的既有注册事实同源，不在本文件另立一张「工具名 → 动作」清单。
 */
export const STRATIX_V3_DOMAIN_ACTIONS: Readonly<Record<string, string>> = Object.freeze({
  // mission 域（registry 实况：domain 'mission'，verbs create/decompose/dualtrack/synthesize/
  //   status/update/checkpoint/confirm/cancel/withdraw/halt/complete/reopen/ready）：
  //   写面桥接 missionId；status 是读面不进表；synthesize（双轨合成）回执主键归 S3 核对面。
  'mission.create': 'missionId',
  'mission.confirm': 'missionId',
  'mission.decompose': 'missionId',
  'mission.checkpoint': 'missionId',
  'mission.complete': 'missionId',
  'mission.halt': 'missionId',
  'mission.reopen': 'missionId',
  'mission.withdraw': 'missionId',
  'mission.cancel': 'missionId',
  'mission.dualtrack': 'missionId',
  // S3 T4（task_1798476695694_22 · §6 组 5）：resume（挂起恢复，回执顶层 mission_id）/ events
  //   （挂起插曲读面 —— events 回执主键是 mission 视图，无顶层 mission_id ⇒ 不进表，同 status 口径）。
  'mission.resume': 'missionId',
  // task_1798491435656_7（发版验收缺口 A）：suspend（可逆挂起，回执顶层 mission_id）进桥接表。
  'mission.suspend': 'missionId',
  // mission.ready 是聚合读面（readyData 回执无顶层 mission_id）→ 不桥接（S3 核对面）。
  // task 域（registry 实况：domain 'task'，写面 verbs enqueue/assign/claim/heartbeat/complete/
  //   fail/question/review/approve/reject/cancel/steer/discard/merge/attach-link）：
  //   已核对回执顶层 task_id / taskId 的进表；question/review/merge/attach-link 的回执主键归 S3 核对面。
  'task.enqueue': 'taskId',
  'task.assign': 'taskId',
  'task.claim': 'taskId',
  'task.heartbeat': 'taskId',
  'task.complete': 'taskId',
  'task.fail': 'taskId',
  'task.approve': 'taskId',
  'task.reject': 'taskId',
  'task.cancel': 'taskId',
  'task.steer': 'taskId',
  'task.discard': 'taskId',
  // task 域补齐（@since task_1798458602204_9 · S3 T1 组 1「主键桥接归 S3 核对面」的核对面）：
  //   question / attach_link 回执顶层 task_id 已核对；get / reopen / checkpoint / update 是 T1 新增 action，
  //   回执由本棒写死带顶层 task_id（与 task 家族同一键）。
  'task.question': 'taskId',
  'task.attach_link': 'taskId',
  'task.get': 'taskId',
  'task.reopen': 'taskId',
  'task.checkpoint': 'taskId',
  'task.update': 'taskId',
  // S3 T2（task_1798466215231_11 · §6 组 7）：retry（WIP 原子承接，新任务号是主键）/ log（只读，同键）。
  'task.retry': 'taskId',
  'task.log': 'taskId',
  // S3 T4（task_1798476695694_22 · §6 组 7）：hold / hold-resume（回执顶层 task_id，task 家族同一键）。
  'task.hold': 'taskId',
  'task.resume': 'taskId',
  // driver 域（registry 实况：verbs status/claim；回执顶层 driver，值即名字不是 id）。
  'driver.claim': 'driverName',
  // driver.status 回执是清单（data 顶层数组）→ 读面不桥接。
  // escalate 域（registry 实况：report / get / wait —— get / wait 是 S3 T3 新增小工具
  //   task_1798470703170_16 组 8）。S3 T3 起上报回执带 escalate_id（台账行同键）⇒
  //   report / get / wait 三动都桥接 escalateId（读回与等待的具名主键；老台账行没有
  //   这个键，get/wait 如实报 task_not_found —— 不回填历史）。
  'escalate.report': 'escalateId',
  'escalate.get': 'escalateId',
  'escalate.wait': 'escalateId',
  // pipeline 域（registry 实况：verbs create/query/advance；create/advance 回执顶层都是
  //   pipeline 视图（无 id 字符串）—— 主键桥接归 S3 核对面，本单不立假契约）。
  //   task_1798458602204_9（S3 T1）核对：视图里 id 嵌在 pipeline.id（pipelineViewOf 首键）⇒ 嵌套源桥接 pipelineId。
  'pipeline.create': 'pipelineId',
  'pipeline.advance': 'pipelineId',
  // program 域（registry 实况：create 回执顶层是 program 视图 + next，**没有** program_id 键 ——
  //   主键在嵌套的 program.id（task_1798435694482_36 S2b 核对实况后改指嵌套源，见 KEY_SOURCES）；
  //   advance 回执顶层 program_id）。
  // S2c team 域：建队回执顶层 mission_id；roster 建档 / 改档回执顶层 character_id。
  'team.bootstrap': 'missionId',
  'team.create': 'missionId',
  'team.wizard': 'missionId',
  'team.roster_create': 'characterId',
  'team.roster_edit': 'characterId',
  // S2c governance 域：评审提交回执顶层 task_id；自循环确认回执顶层 loop_id。
  'governance.review_submit': 'taskId',
  'governance.eval_confirm': 'evalId',
  'program.create': 'programId',
  'program.advance': 'programId',
  // goal 域（registry 实况：verbs get/propose/advance；propose/advance 回执顶层是 task_id，
  //   无 goal_id —— 主键桥接归 S3 核对面，本单不立假契约）。
  //   task_1798458602204_9（S3 T1）核对：goal 以任务为键（一个任务一份 goal，goalViewOf 无 id）⇒ 桥接 taskId。
  'goal.propose': 'taskId',
  'goal.advance': 'taskId',
  // S3 T2（task_1798466215231_11 · §6 组 6）：goal.link 回执顶层 task_id（goal 以任务为键，同上一行口径）。
  'goal.link': 'taskId',
  // S3 T4（task_1798476695694_22 · §6 组 6）：goal.close 回执顶层 task_id（同上 —— goal 以任务为键）。
  'goal.close': 'taskId',
  // task_1798493815034_10（发版验收缺口 B）：goal.attach 挂载回执顶层 task_id（goal 以任务为键，同族同键）。
  'goal.attach': 'taskId',
  // session 域（registry 实况：verbs list/get/interrupt/resume/fork；interrupt / resume / fork
  //   回执顶层 session_id —— fork 回的是**新会话**的 id；list / get 是读面不进表）。
  //   task_1798435694482_36（S2b）：resume / fork 按回执实况补进表。
  'session.interrupt': 'sessionId',
  'session.resume': 'sessionId',
  'session.fork': 'sessionId',
  // delivery 域（S2b 域工具 stratix_delivery 的 action 面；旧面 stratix_delivery_merge 注册在 task 域，
  //   verb=merge —— 回执顶层 task_id（merged / already_merged / dirty_tree / failed_rescued 各路同一键）。
  //   unmerged 是清单读面不进表。
  'delivery.merge': 'taskId',
  // release 域（registry 实况：deploy 回执顶层 status / restarted / observed_commit / commit_matched /
  //   elapsed_ms —— deploy 是一次性动作，没有 release 实体主键；create 旧面无实现。两件都不桥接，
  //   releaseId 随 create 的实现（§6 新增能力批）再立）。
  // project 域（registry 实况：verbs register/list/update/archive；register 回执顶层 project_id
  //   已核对；update/archive 的回执主键归 S3 核对面）。label.define 回执顶层是 label 不是 id → 不桥接。
  'project.register': 'projectId',
});

/**
 * 具名主键的桥接源：回执载荷里去**哪个键**取主键值。
 * 五种形态（按本仓回执实况核对，不臆造）：
 *   `{ source: 'snake', key }` —— 回执顶层 snake_case 键（缺省形态，绝大多数写动作）；
 *   `{ source: 'camel', key }` —— 回执顶层 camelCase 键；
 *   `{ source: 'root' }`       —— 回执顶层就是字符串本身（当前在册回执无此形态，通道留给 S3）；
 *   `{ source: 'nested', path }` —— 回执顶层对象里嵌套一层的键（在册实例：program.create 的
 *       `program.id` —— 旧面回执顶层只有 program 视图、没有平铺的 program_id）；
 *   `{ source: 'none' }`       —— 暂无可靠源键（S3 核对面）：信封不加主键，只加 `envelope_at`。
 */
export type V3KeySource =
  | { readonly source: 'snake'; readonly key: string }
  | { readonly source: 'camel'; readonly key: string }
  | { readonly source: 'root' }
  | { readonly source: 'nested'; readonly path: readonly string[] }
  | { readonly source: 'none' };

/** 具名主键的桥接源表：与 STRATIX_V3_DOMAIN_ACTIONS 的键一一对应，防两表漂移。 */
export const STRATIX_V3_KEY_SOURCES: Readonly<Record<string, V3KeySource>> = Object.freeze({
  // 与 STRATIX_V3_DOMAIN_ACTIONS 的键一一对应（相干性由 envelope-v3 测试钉死）：mission/task 域
  //   回执顶层 mission_id / task_id（decompose 站父视角取 parent_id、steer 是历史 camel 键）；
  //   driver 域顶层 driver；其余域顶层 *_id。
  ...domainKeySources('mission', 'mission_id', [
    'create', 'confirm', 'checkpoint', 'complete', 'halt', 'reopen',
    'withdraw', 'cancel', 'dualtrack',
    // S3 T4（task_1798476695694_22）：resume 回执顶层 mission_id（events 是读面不进表）。
    'resume',
    // task_1798491435656_7（发版验收缺口 A）：suspend 回执顶层 mission_id（可逆挂起写面）。
    'suspend',
  ]),
  // decompose 的回执主键是 parent_id（拆解回执站在父任务视角）—— 单独指源键。
  'mission.decompose': { source: 'snake', key: 'parent_id' },
  ...domainKeySources('task', 'task_id', [
    'enqueue', 'assign', 'claim', 'heartbeat', 'complete', 'fail',
    'approve', 'reject', 'cancel', 'discard',
    // S3 T1（task_1798458602204_9）：question / attach_link 回执顶层 task_id 已核对；T1 新增四 action 同键。
    'question', 'attach_link', 'get', 'reopen', 'checkpoint', 'update',
    // S3 T2（task_1798466215231_11）：retry / log 回执顶层 task_id。
    'retry', 'log',
    // S3 T4（task_1798476695694_22）：hold / hold-resume 回执顶层 task_id。
    'hold', 'resume',
  ]),
  // steer 的回执主键是 camelCase taskId（历史口径）—— camel 形态的唯一在册实例。
  'task.steer': { source: 'camel', key: 'taskId' },
  'driver.claim': { source: 'snake', key: 'driver' },
  // pipeline create / advance 回执顶层是 pipeline 视图（id 嵌在 pipeline.id）—— 嵌套源（S3 T1 核对实况）。
  'pipeline.create': { source: 'nested', path: ['pipeline', 'id'] },
  'pipeline.advance': { source: 'nested', path: ['pipeline', 'id'] },
  // program.create 的回执顶层是 program 视图（id 嵌在 program.id）、没有平铺的 program_id ——
  //   S1 把它指到 program_id 是**核对失准**（源键不在载荷里 ⇒ 桥接静默不生效）；
  //   task_1798435694482_36（S2b）按回执实况改指嵌套源 program.id。advance 顶层有 program_id，不动。
  'program.create': { source: 'nested', path: ['program', 'id'] },
  'program.advance': { source: 'snake', key: 'program_id' },
  ...domainKeySources('team', 'mission_id', ['bootstrap', 'create', 'wizard']),
  ...domainKeySources('team', 'character_id', ['roster_create', 'roster_edit']),
  'governance.review_submit': { source: 'snake', key: 'task_id' },
  'governance.eval_confirm': { source: 'snake', key: 'loop_id' },
  ...domainKeySources('program', 'program_id', ['advance']),
  // goal 以任务为键（propose / advance 回执顶层 task_id）—— S3 T1 核对实况。
  // S3 T4（task_1798476695694_22）：close 显式关单回执顶层 task_id（goal 以任务为键，同族同键）。
  // task_1798493815034_10（发版验收缺口 B）：attach 挂载回执顶层 task_id（同族同键）。
  ...domainKeySources('goal', 'task_id', ['propose', 'advance', 'link', 'close', 'attach']),
  // create 不进生成器：S2b 已复核的嵌套源修正行（上面的 program.create）是它的源 ——
  //   生成器再列 create 会以同键展开覆盖回 snake/program_id（载荷顶层没有这个键 ⇒ 桥接静默失效，
  //   S2M 合并回归，task_1798439231276_43 修正）。
  'session.interrupt': { source: 'snake', key: 'session_id' },
  'session.resume': { source: 'snake', key: 'session_id' },
  'session.fork': { source: 'snake', key: 'session_id' },
  'delivery.merge': { source: 'snake', key: 'task_id' },
  'project.register': { source: 'snake', key: 'project_id' },
  // escalate 域（S3 T3 · task_1798470703170_16 组 8）：report / get / wait 回执顶层都是 escalate_id。
  'escalate.report': { source: 'snake', key: 'escalate_id' },
  'escalate.get': { source: 'snake', key: 'escalate_id' },
  'escalate.wait': { source: 'snake', key: 'escalate_id' },
});

/** 通用域源表生成器：`域.动词 → { source:'snake', key }`。 */
function domainKeySources(domain: string, key: string, verbs: readonly string[]): Record<string, V3KeySource> {
  return Object.fromEntries(verbs.map((verb) => [`${domain}.${verb}`, { source: 'snake', key }])) as Record<string, V3KeySource>;
}

/** 工具注册项 → 「域.动词」（无 domain 或 verb 的工具不进 v3 动作面 ⇒ 具名主键不桥接）。 */
export function resolveV3DomainAction(tool: Pick<ToolSpec, 'domain' | 'verb'>): string | null {
  if (!tool.domain || !tool.verb) return null;
  return `${tool.domain}.${tool.verb}`;
}

/* ────────────────────────── state 推导（§2.4：写成功带 state）────────────────────────── */

/**
 * 从回执载荷推导 state 字符串（只读不猜：载荷没有状态事实就不加 state）。
 * 已核对的本仓回执实况：
 *   mission 家族顶层 `phase`（pending / running / …）；
 *   task 家族顶层 `status`（queued / running / …）；
 *   project 域顶层 `status`（归档口）；label.define 的 `vocabulary` 是清单不是状态 ⇒ 不取。
 * 「state 不在 ⇒ 键整个缺席」：宁缺勿假（信封不发明状态语义）。
 */
function deriveV3State(payload: Readonly<Record<string, unknown>>): string | undefined {
  const phase = payload['phase'];
  if (typeof phase === 'string' && phase.length > 0) return phase;
  const status = payload['status'];
  if (typeof status === 'string' && status.length > 0) return status;
  // goal 家族：相位嵌在 goal.phase（goalViewOf；回执顶层只有 task_id + goal 视图）——
  //   只读这一处嵌套，不递归猜（@since task_1798458602204_9 · S3 T1 组 1）。
  const goal = payload['goal'];
  if (goal !== null && typeof goal === 'object' && !Array.isArray(goal)) {
    const goalPhase = (goal as Readonly<Record<string, unknown>>)['phase'];
    if (typeof goalPhase === 'string' && goalPhase.length > 0) return goalPhase;
  }
  return undefined;
}

/* ────────────────────────── 五码错误契约（§2.4 错误码枚举）────────────────────────── */

/** v3 错误码（本单只锁这 5 个，后续单扩 —— 扩码 = 先改设计文档 §2.4 再动本类型）。 */
export type V3ErrorCode =
  | 'lane_busy'
  | 'precondition'
  | 'merge_conflict'
  | 'not_found'
  | 'invalid_transition';

/** v3 五码 ↔ legacy 码映射表（附录 A 总表的子集口径）：v3 是**投影**，不发明新语义。 */
export const V3_ERROR_CODE_BY_LEGACY: Readonly<Record<string, V3ErrorCode>> = Object.freeze({
  // lane_busy：资源被占（车道 / 会话 / 认领冲突 / 容量满）—— 重试语义按 legacy 码的 retryable。
  chat_busy: 'lane_busy',
  claim_conflict: 'lane_busy',
  task_capacity_exceeded: 'lane_busy',
  mission_capacity_exceeded: 'lane_busy',
  driver_not_active: 'precondition',
  task_not_held: 'precondition',
  claim_epoch_mismatch: 'precondition',
  wake_ticket_invalid: 'precondition',
  wake_receipt_mismatch: 'precondition',
  eval_decision_conflict: 'precondition',
  task_scope_violation: 'precondition',
  // merge_conflict：交付并回被拒（合同/门禁/形状）。
  dualtrack_rejected: 'merge_conflict',
  pipeline_rejected: 'merge_conflict',
  // not_found：id 没找到。
  task_not_found: 'not_found',
  mission_not_found: 'not_found',
  session_not_found: 'not_found',
  unknown_character: 'not_found',
  capability_not_found: 'not_found',
  unknown_label: 'not_found',
  unknown_pool: 'not_found',
  no_claimable_task: 'not_found',
  eval_loop_not_found: 'not_found',
  goal_not_found: 'not_found',
  program_not_found: 'not_found',
  pipeline_not_found: 'not_found',
  // invalid_transition：状态机拒绝该迁移。
  illegal_transition: 'invalid_transition',
  mission_terminal: 'invalid_transition',
  task_not_cancellable: 'invalid_transition',
  task_not_steerable: 'invalid_transition',
  task_not_claimable: 'invalid_transition',
  eval_loop_not_confirmable: 'invalid_transition',
  eval_self_approval_forbidden: 'invalid_transition',
  eval_decision_rejected: 'invalid_transition',
  goal_not_climbing: 'invalid_transition',
  program_not_climbing: 'invalid_transition',
  character_not_in_active_instance: 'invalid_transition',
});

/** legacy 码 → v3 码；映射表外返回 undefined（包装器原样透传该错误，不投影）。 */
export function toV3ErrorCode(legacyCode: string): V3ErrorCode | undefined {
  return V3_ERROR_CODE_BY_LEGACY[legacyCode];
}

/* ────────────────────────── 上下文附件通道（§2.4：holder / blockingTasks / blockedBy）────────────────────────── */

/**
 * lane_busy 的附件通道：`holder: {characterId, taskId?}`（谁占着这条车道）。
 * legacy 回执的占用事实键按实况收（见 gatherV3ErrorContext）：不在 ⇒ 不附 holder。
 */
export interface V3LaneHolder {
  readonly characterId?: string;
  readonly taskId?: string;
}

/** v3 失败信封允许出现的上下文附件键（§2.4 通道面 —— 业务填充在 S3，本单立通道与类型）。 */
export interface V3ErrorContext {
  /** lane_busy 附：谁占着这条车道（有数据就带）。 */
  readonly holder?: V3LaneHolder;
  /** complete 前置不满足附：还差哪些前置任务。 */
  readonly blockingTasks?: readonly string[];
  /** advance 被拒附：被哪些任务 / 依赖挡住。 */
  readonly blockedBy?: readonly string[];
}

/**
 * 从失败信封（legacy error 四元组 + details）抽取附件通道数据 —— **只透传不加工**：
 * 键名是本仓既有回执实况（character / characterId / task_id / tasks / blocked_by /
 * blocked_by_dependencies / blocked_by_gates / missing），形状对不上就不带该通道，
 * 不在这里造形状（业务归一在 S3）。
 */
function gatherV3ErrorContext(error: McpErrorPayload): V3ErrorContext {
  const v3Code = toV3ErrorCode(error.code);
  const details = error.details;
  const context: { holder?: V3LaneHolder; blockingTasks?: readonly string[]; blockedBy?: readonly string[] } = {};

  if (details && typeof details === 'object') {
    const record = details as Readonly<Record<string, unknown>>;
    // holder 通道：details 里点名占用者就带（character / characterId = 车道占用者，task_id = 它手上的活）。
    if (v3Code === 'lane_busy') {
      const character = record['character'];
      const characterId =
        (typeof character === 'string' ? character : undefined) ??
        (typeof record['characterId'] === 'string' ? (record['characterId'] as string) : undefined);
      const taskId = typeof record['task_id'] === 'string' ? (record['task_id'] as string) : undefined;
      if (characterId !== undefined || taskId !== undefined) {
        context.holder = {
          ...(characterId !== undefined ? { characterId } : {}),
          ...(taskId !== undefined ? { taskId } : {}),
        };
      }
    }
    // blockingTasks 通道：前置不满足的清单（task_not_claimable 的 tasks / mission 的 blocked_by_dependencies）。
    const blocking =
      (Array.isArray(record['tasks']) ? (record['tasks'] as unknown[]) : undefined) ??
      (Array.isArray(record['blocked_by_dependencies']) ? (record['blocked_by_dependencies'] as unknown[]) : undefined);
    if (blocking !== undefined && blocking.every((item) => typeof item === 'string')) {
      context.blockingTasks = blocking as readonly string[];
    }
    // blockedBy 通道：advance / confirm 被依赖挡（blocked_by / blocked_by_gates 的 id 列）。
    const blocked =
      (Array.isArray(record['blocked_by']) ? (record['blocked_by'] as unknown[]) : undefined) ??
      (Array.isArray(record['blocked_by_gates']) ? (record['blocked_by_gates'] as unknown[]) : undefined);
    if (blocked !== undefined && blocked.every((item) => typeof item === 'string')) {
      context.blockedBy = blocked as readonly string[];
    }
  }
  return context;
}

/* ────────────────────────── 信封构建 ────────────────────────── */

/** v3 成功信封：`{ok:true, 具名主键?, state?, envelope_at, ...载荷}`（载荷展平，零信息丢失）。 */
export type V3SuccessEnvelope = { readonly ok: true; readonly envelope_at: string } &
  Readonly<Record<string, unknown>>;

/** v3 失败信封：`{ok:false, code, message, envelope_at, ...上下文附件}`。 */
export interface V3FailureEnvelope {
  readonly ok: false;
  readonly code: V3ErrorCode;
  readonly message: string;
  readonly envelope_at: string;
  readonly holder?: V3LaneHolder;
  readonly blockingTasks?: readonly string[];
  readonly blockedBy?: readonly string[];
}

export type V3Envelope = V3SuccessEnvelope | V3FailureEnvelope;

/**
 * legacy 成功信封（`{ok:true, data}`）→ v3 成功信封。
 * 具名主键：动作在桥接表里且源键在载荷里取得到才加（取不到 = 回执形状漂移，宁缺勿假 —— S3 核对面）。
 * why `envelope_at` 不叫 `at`：既有回执载荷里 `at` 是业务时间戳（毫秒 epoch，如 checkpoint 回执），
 *   展平后信封键不得顶掉载荷键 —— 元数据键加前缀，两不相扰。
 */
export function buildV3SuccessEnvelope(
  domainAction: string | null,
  payload: unknown
): V3SuccessEnvelope {
  const flat =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Readonly<Record<string, unknown>>)
      : {};
  const keyName = domainAction === null ? undefined : STRATIX_V3_DOMAIN_ACTIONS[domainAction];
  const keySource = domainAction === null ? undefined : STRATIX_V3_KEY_SOURCES[domainAction];
  let namedKeyValue: unknown;
  if (keyName !== undefined && keySource !== undefined) {
    if (keySource.source === 'root') {
      namedKeyValue = typeof payload === 'string' && payload.length > 0 ? payload : undefined;
    } else if (keySource.source === 'nested') {
      // 嵌套源：逐段下钻（任一段不是对象 / 末端不是非空字符串 ⇒ 取不到，宁缺勿假）。
      let cursor: unknown = flat;
      for (const segment of keySource.path) {
        cursor = cursor !== null && typeof cursor === 'object' && !Array.isArray(cursor)
          ? (cursor as Readonly<Record<string, unknown>>)[segment]
          : undefined;
      }
      namedKeyValue = typeof cursor === 'string' && cursor.length > 0 ? cursor : undefined;
    } else if (keySource.source === 'snake' || keySource.source === 'camel') {
      const raw = flat[keySource.key];
      namedKeyValue = typeof raw === 'string' && raw.length > 0 ? raw : undefined;
    }
  }
  const state = deriveV3State(flat);
  return {
    ok: true,
    ...(keyName !== undefined && namedKeyValue !== undefined ? { [keyName]: namedKeyValue } : {}),
    ...(state !== undefined ? { state } : {}),
    envelope_at: v3IsoTimestampUtc(),
    ...flat,
  } as V3SuccessEnvelope;
}

/**
 * legacy 失败信封（`{ok:false, error}`）→ v3 失败信封。
 * 映射表外的 legacy 码：返回 undefined（包装器原样透传旧信封 —— 五码面只收映射表内的码）。
 */
export function buildV3FailureEnvelope(error: McpErrorPayload): V3FailureEnvelope | undefined {
  const v3Code = toV3ErrorCode(error.code);
  if (v3Code === undefined) return undefined;
  const context = gatherV3ErrorContext(error);
  return {
    ok: false,
    code: v3Code,
    message: error.message,
    envelope_at: v3IsoTimestampUtc(),
    ...(context.holder !== undefined ? { holder: context.holder } : {}),
    ...(context.blockingTasks !== undefined ? { blockingTasks: context.blockingTasks } : {}),
    ...(context.blockedBy !== undefined ? { blockedBy: context.blockedBy } : {}),
  };
}

/* ────────────────────────── 包装器（工具面统一出口）───────────────────────────────── */

/**
 * 单件工具的调用结果 → v3 信封结果（只在显式接线的面上用；默认面不经过这里）。
 * 入参 `domainAction` = 「域.动词」（resolveV3DomainAction 的产出；null = 动作面外，
 *   成功面只补 state / envelope_at，失败面按码映射）；`result` = 工具的原始调用结果。
 *   - legacy 成功（ok:true）→ v3 成功信封进 structuredContent（content 文本块同步重排）；
 *   - legacy 失败（ok:false 且 error.code 在映射表内）→ v3 失败信封 + isError 保持 true；
 *   - 映射表外的失败 / 非信封结果 → **原样透传**（映射表外不投影，包装器不吞形状）。
 * why 重排 content 文本块：MCP 客户端只读 content 的也拿得到同一份 v3 信封（两处不漂移）。
 */
export function wrapToolResultWithV3Envelope(
  domainAction: string | null,
  result: ToolCallResult
): ToolCallResult {
  const structured = result.structuredContent;
  if (
    structured === null ||
    typeof structured !== 'object' ||
    Array.isArray(structured) ||
    (structured as Record<string, unknown>)['ok'] === undefined
  ) {
    return result;
  }
  const envelope = structured as { ok: boolean; data?: unknown; error?: McpErrorPayload };
  if (envelope.ok === true) {
    const v3 = buildV3SuccessEnvelope(domainAction, envelope.data);
    return {
      ...result,
      content: result.content.map((block) =>
        block.type === 'text' ? { ...block, text: JSON.stringify(v3) } : block
      ),
      structuredContent: v3,
    };
  }
  if (envelope.error === undefined) return result;
  const v3 = buildV3FailureEnvelope(envelope.error);
  if (v3 === undefined) return result;
  return {
    ...result,
    content: result.content.map((block) =>
      block.type === 'text' ? { ...block, text: JSON.stringify(v3) } : block
    ),
    structuredContent: v3,
  };
}
