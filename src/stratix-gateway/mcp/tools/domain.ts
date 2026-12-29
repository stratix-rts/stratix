/**
 * 文件职责：域工具化 —— 一个工具 + `action` 参数分发到旧面逐动作工具（docs/design/mcp-surface-final-spec.md §2.2 / §8 S2）。
 *   S2a 第一批（task_1798433676158_24）：mission / task / pipeline / goal 四域；
 *   S2b 第二批（task_1798435694482_36）：session / driver / delivery / release / executor / dispatch / program 七域；
 *   S2c 第三批（task_1798436504035_39）：team / context / field / ledger / governance / vision / label 七域。
 *   三批共用本文件的装配框架（路由表 + schema 并集派生 + 描述派生 + 「摘 action 后原样交旧工具全套包装」的分发）。
 * 输入：调用方入参 `{ action, ...该 action 的参数 }`（参数名与旧面同一套；广播面同样由方言层驼峰化）。
 * 输出：**旧面工具的回执原样透传**（与直接调旧工具同形 —— 信封 / 错误码 / next·poll 下一跳都是同一份）。
 * 禁止事项：
 *   1. 在这里重写业务逻辑 —— 域工具只做「action → 旧工具」的路由，实现仍是旧工具自己的 handler；
 *   2. 绕开旧工具的 schema 门 —— 分发前先摘掉 action，再把**其余入参原样**交给旧工具的
 *      「方言层 + schema 门 + handler」全套包装：必填 / 类型 / 未知字段的拒收文案与旧面同一份；
 *   3. 删改旧面工具 —— 新旧并存金丝雀：旧工具一个不删、签名与行为逐字不变（本文件只读它们）；
 *   4. 让域级 schema 比旧面更严 —— 域级 schema 是各 action 入参的**并集**（只锁 action 枚举与未知字段），
 *      逐 action 的必填 / 边界一律由旧工具的门裁决（否则同一份入参两面结论不同）；
 *      worker 凭据参数（scopeToken / scope_token）不进域级 schema：域工具不在作用域白名单里，
 *      带令牌调域工具在 schema 门之前就被 scope guard 拒，把它广播给编排面只会误导；
 *   5. 收编 worker 运行时动词 —— claim / heartbeat / complete 按设计 §5 归 CLI 自举层，
 *      不进编排面域工具；review_submit 由 S2c 合同点名归入 governance（旧面金丝雀期照常可调）；
 *   6. 手抄参数表 —— 域级 schema 与逐参数说明一律从旧工具的 inputSchema **派生**（旧工具改参数，
 *      域工具自动跟随；手抄一份 = 两份漂移）。
 *
 * @since task_1798433676158_24（mission_1798423016232_22 · S2a）。
 * @since task_1798435694482_36（S2b 第二批：七域路由进同一张表 —— session / driver / delivery /
 *   release / executor / dispatch / program；装配框架一字不改，只加路由与域配置）。
 * @since task_1798458602204_9（S3 T1 · §6 必含清单）：stratix_task 收四件新增能力 action
 *   （checkpoint / reopen / update / get，实现件 tools/task-s3.ts —— 路由目标是新增件而非旧面工具，
 *   见 S3_NEW_CAPABILITY_ROUTE_TARGETS）；两张状态机表 + 枚举表 + runbook 四条从 mcp/surface-model.ts
 *   逐字拼进 stratix_task / stratix_mission 的说明面（组 2）。装配框架一字不改。
 * @since task_1798466215231_11（S3 T2 · §6 必含清单组 4–7）：stratix_task 收 assign（增强：双参数
 *   characterId + driverName，路由目标换成 tools/task-s3-t2.ts 的包装件）/ retry / log；stratix_pipeline 的
 *   query / advance 换成 tools/pipeline-s3.ts 的增强件（阶段任务归属 / dryRun + blockedBy）；stratix_goal 收
 *   link 并把 get 换成 tools/goal-s3.ts 的增强件（绑定读回）。增强件的共同口径：**委托旧面 handler、回执只增键**，
 *   旧面 87 件一字不动（金丝雀）。装配框架仍一字不改；stratix_field 的 battlefield_snapshot 正文补
 *   「filter 字段表 + 枚举」（组 4「field filter 枚举」，从 schema 的 enum 派生，不手抄）。
 */

import { collectSnakeArgKeys, isSnakeCaseKey, toCamelCaseKey, withDialect } from '../dialect';
import { McpToolError } from '../envelope';
import {
  ENUM_TABLE_LINES,
  MISSION_STATE_MACHINE_LINES,
  RUNBOOK_LINES,
  TASK_STATE_MACHINE_LINES,
} from '../surface-model';
import type { JsonSchemaProperty, ToolSpec } from '../types';
import { withSchemaValidationGate } from '../validation';

import { taskAskProgressTool } from './ask-progress';
import { capabilityGetTool } from './capability';
import { dispatchPolicyGetTool, dispatchPolicySetTool } from './dispatch-policy';
import { driverClaimTool, driverStatusTool } from './driver';
import { executorProbeTool } from './executor-probe';
import { executorVerifyTool } from './executor-verify';
import { GOAL_MCP_TOOLS, goalAttachTool, goalCloseTool } from './goal';
import { goalGetS3Tool, goalLinkTool } from './goal-s3';
import { characterCreateTool, characterEditTool } from './character';
import { contextAppendTool, contextCompactTool, contextGetTool } from './context-file';
import { evalConfirmTool } from './eval';
import { copilotStatusTool, deliveryDiscardTool, missionReadyTool, unmergedDeliveriesTool } from './governance';
import { labelDefineTool } from './labels';
import {
  dualTrackSynthesizeTool,
  missionCancelTool,
  missionCheckpointTool,
  missionCompleteTool,
  missionConfirmTool,
  missionCreateTool,
  missionDecomposeTool,
  missionDualTrackTool,
  missionHaltTool,
  missionReopenTool,
  missionStatusTool,
  missionUpdateTool,
  missionWithdrawTool,
} from './mission';
import { missionEventsTool, missionResumeTool } from './mission-s3-t4';
import { missionSuspendTool } from './mission-suspend';
import { deliveryMergeTool, escalateReportTool, releaseDeployTool, taskEventsTool } from './orchestration';
import { PIPELINE_MCP_TOOLS } from './pipeline';
import { pipelineAdvanceS3Tool, pipelineQueryS3Tool } from './pipeline-s3';
import { PROGRAM_MCP_TOOLS } from './program';
import { reviewSubmitTool, taskEnqueueTool, taskFailTool, taskQuestionTool } from './pull';
import { releaseDriftTool } from './release';
import { sessionForkTool, sessionGetTool, sessionInterruptTool, sessionListTool, sessionResumeTool } from './session';
import { queueStatusTool } from './queue';
import { reconcileReportTool } from './reconcile';
import { registryTool } from './registry';
import {
  taskApproveTool,
  taskAttachLinkTool,
  taskCancelTool,
  taskListTool,
  taskRejectTool,
  taskResultTool,
  taskStatusTool,
  taskSteerTool,
  taskWaitTool,
} from './task';
import { taskCheckpointTool, taskGetTool, taskReopenTool, taskUpdateTool } from './task-s3';
import { taskHoldResumeTool, taskHoldTool } from './task-s3-t4';
import { taskVerifyTool, taskDispatchTool } from './task-s3-t3';
import { taskAssignS3Tool, taskLogTool, taskRetryTool } from './task-s3-t2';
import { teamCreateTool } from './team';
import { teamBootstrapTool } from './team-bootstrap';
import { teamWizardTool } from './team-wizard';
import { usageListTool } from './usage';
import { visionDescribeTool } from './vision';
import { worldSnapshotTool } from './world';

/** action 参数键（对外 / 对内同名 —— 它不是下划线键，方言层不改写）。 */
export const DOMAIN_ACTION_ARG_KEY = 'action';

/** action → 旧面工具（一张表既当路由，也当对账映射：测试与战报的映射表从这里派生）。 */
export type DomainRoutes = Readonly<Record<string, ToolSpec>>;

/**
 * S3 新增能力 action 的**路由目标**（§6 必含清单）：它们是**新增 / 增强实现件**而不是旧面逐动作工具 ——
 * 不进 DEFAULT_MCP_TOOLS（tools/list 工具数不变），只经域工具的 action 分发到达。
 * 键 = 路由件的 ToolSpec.name（stratix_<域>_<动作>；增强件因旧面已占同名，加 `_s3` 后缀区分 —— 这个名字不对外广播）。
 * 导出给守卫对账用：S2a 的「每个 action 路由到注册在册的旧面工具」不变量对这组不适用
 * （见 domain-tools.test / domain-tools-s2b.test）。
 *   S3 T1（task_1798458602204_9）：task_checkpoint / reopen / update / get。
 *   S3 T2（task_1798466215231_11）：task_assign_s3（双参数增强）/ task_retry / task_log；
 *     pipeline_query_s3（阶段归属）/ pipeline_advance_s3（dryRun + blockedBy）；goal_get_s3（绑定读回）/ goal_link。
 */
export const S3_NEW_CAPABILITY_ROUTE_TARGETS: ReadonlySet<string> = new Set([
  'stratix_task_checkpoint',
  'stratix_task_reopen',
  'stratix_task_update',
  'stratix_task_get',
  'stratix_task_assign_s3',
  'stratix_task_retry',
  'stratix_task_log',
  'stratix_pipeline_query_s3',
  'stratix_pipeline_advance_s3',
  'stratix_goal_get_s3',
  'stratix_goal_link',
  // S3 T3（task_1798470703170_16 · §6 组 9/10）：task.verify / task.dispatch 两件新增实现件。
  'stratix_task_verify',
  'stratix_task_dispatch',
  // S3 T4（task_1798476695694_22 · §6 组 6）：goal.close 显式关单（新增件；相位落既有 aborted，
  //   不立假相位 —— GoalPhase 词表本单不动，见 goal.ts 的 goalCloseTool 注释）。
  'stratix_goal_close',
  // S3 T4（task_1798476695694_22 · §6 组 5）：mission.resume / mission.events 两件新增实现件
  //   （tools/mission-s3-t4.ts）—— resume 是可逆挂起（suspend → halted）的配对恢复；
  //   旧 halt 工具与路由逐字不动。
  // task_1798491435656_7（发版验收缺口 A）：mission.suspend 新增实现件（tools/mission-suspend.ts）——
  //   可逆挂起的**独立**工具面入口（接 missionLifecycle.suspendMission，与 resume / events 配套）；
  //   定形为独立 action 而不是 halt 增强：旧 halt（cancelled 墓碑）语义与签名逐字不动，零兼容税。
  'stratix_mission_resume',
  'stratix_mission_events',
  'stratix_mission_suspend',
  // S3 T4（task_1798476695694_22 · §6 组 7）：task.hold / task.resume 两件新增实现件
  //   （tools/task-s3-t4.ts）—— 挂起是「冻结在原相位 + 可清的账」，不是新相位词。
  'stratix_task_hold',
  'stratix_task_hold_resume',
  // task_1798493815034_10（发版验收缺口 B）：goal.attach 新增实现件（tools/goal.ts 的 goalAttachTool）——
  //   挂 goal 的工具面入口（判据与 CLI `stratix goal set` 同源，写面在 app 层 goal-service.attachGoal）；
  //   只进域路由，不进 DEFAULT 清单（tools/list 一百零三件不变）。
  'stratix_goal_attach',
]);
type FixedLegacyArgs = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

interface DomainToolConfig {
  readonly name: string;
  readonly domain: string;
  readonly order: number;
  /** 工具说明首句：这个域是什么、一个工具怎么用。 */
  readonly headline: string;
  readonly routes: DomainRoutes;
  /** 逐 action 的一句话摘要（缺省 = 旧工具 description 的首行）。 */
  readonly actionSummaries?: Readonly<Record<string, string>>;
  /**
   * 逐 action 的正文行（缺省 = 旧工具 description 逐行）。旧工具描述里有悬空工具名引用
   * （tool-contract 守卫会红）或与域面口径不符的 action，在这里给一份手写正文顶上。
   */
  readonly actionBodies?: Readonly<Record<string, readonly string[]>>;
  /** 工具说明尾部的域专属约定。 */
  readonly notes: readonly string[];
  /** 批次标签（工具说明第二行「…（docs/design/… §2.2）」；缺省 = S2a 第一批，四件说明字节不动）。 */
  readonly batch?: string;
  /** 全部 action 都是只读时为 true；混合读写域保持 false。 */
  readonly readOnly?: boolean;
  /** 分发时补回的旧面固定入参（如 label.define 固定旧面 action=add）。 */
  readonly fixedLegacyArgs?: FixedLegacyArgs;
}

const MISSION_ROUTES: DomainRoutes = {
  create: missionCreateTool,
  confirm: missionConfirmTool,
  decompose: missionDecomposeTool,
  dualtrack: missionDualTrackTool,
  synthesize: dualTrackSynthesizeTool,
  status: missionStatusTool,
  update: missionUpdateTool,
  checkpoint: missionCheckpointTool,
  ready: missionReadyTool,
  complete: missionCompleteTool,
  halt: missionHaltTool,
  reopen: missionReopenTool,
  withdraw: missionWithdrawTool,
  cancel: missionCancelTool,
  // S3 T4（task_1798476695694_22 · §6 组 5）：resume / events 两件新增实现件（tools/mission-s3-t4.ts）。
  //   halt 路由键不动：旧 halt 是独立注册工具（非终态 → cancelled 终态墓碑，不可逆）。
  // task_1798491435656_7（发版验收缺口 A）：suspend 进路由（tools/mission-suspend.ts）——
  //   可逆挂起（相位机 suspend → halted）从「没有任何工具面入口」补成「域路由直达」；
  //   resume 是它的配对恢复，events 读挂起插曲。旧 halt 一字不动，两件事分得开。
  suspend: missionSuspendTool,
  resume: missionResumeTool,
  events: missionEventsTool,
};

const TASK_ROUTES: DomainRoutes = {
  enqueue: taskEnqueueTool,
  // S3 T2（task_1798466215231_11 · §6 组 4「assign 双参数」）：路由目标换成增强件（委托旧面 stratix_task_assign，
  //   多认 characterId / driverName，回执增 character_id / driver_name）；旧面工具本身一字不动。
  assign: taskAssignS3Tool,
  status: taskStatusTool,
  list: taskListTool,
  result: taskResultTool,
  events: taskEventsTool,
  wait: taskWaitTool,
  approve: taskApproveTool,
  reject: taskRejectTool,
  steer: taskSteerTool,
  ask_progress: taskAskProgressTool,
  attach_link: taskAttachLinkTool,
  discard_delivery: deliveryDiscardTool,
  cancel: taskCancelTool,
  fail: taskFailTool,
  question: taskQuestionTool,
  // S3 T1（task_1798458602204_9 · §6 必含清单组 3）：四件新增能力，次序照 §2.2 的 action 序。
  checkpoint: taskCheckpointTool,
  reopen: taskReopenTool,
  update: taskUpdateTool,
  get: taskGetTool,
  // S3 T2（task_1798466215231_11 · §6 组 7）：WIP 原子承接重试 + 进度读面（hold 不在本批，见 notes）。
  retry: taskRetryTool,
  log: taskLogTool,
  // S3 T3（task_1798470703170_16 · §6 组 9/10）：证据裁决读面 + 批量承接派发 —— 路由目标都是
  //   新增实现件（tools/task-s3-t3.ts，经 tools/escalate-s3.ts 转出），不注册独立工具（tools/list
  //   工具数不变）；hold 的 held 态裁决面在 core，仍不在本批（见 notes）。
  verify: taskVerifyTool,
  dispatch: taskDispatchTool,
  // S3 T4（task_1798476695694_22 · §6 组 7）：hold / resume 两件新增实现件（tools/task-s3-t4.ts）——
  //   挂起不是相位（status 原值不动 + hold 留痕，task_meta 落盘）；task 域 resume 路由键与
  //   mission 域各表各键，零冲突。
  hold: taskHoldTool,
  resume: taskHoldResumeTool,
};

const PIPELINE_ROUTES: DomainRoutes = {
  create: PIPELINE_MCP_TOOLS[0],
  // S3 T2（task_1798466215231_11 · §6 组 6）：query 带阶段任务归属、advance 带 dryRun + blockedBy（增强件委托旧面）。
  query: pipelineQueryS3Tool,
  advance: pipelineAdvanceS3Tool,
};

const GOAL_ROUTES: DomainRoutes = {
  propose: GOAL_MCP_TOOLS[1],
  advance: GOAL_MCP_TOOLS[2],
  // S3 T2（task_1798466215231_11 · §6 组 6）：get 增绑定读回（增强件委托旧面）、link 为新增件；close 不在本批。
  get: goalGetS3Tool,
  link: goalLinkTool,
  // S3 T4（task_1798476695694_22 · §6 组 6）：close 显式关单（新增件；相位落既有 aborted，
  //   不立假相位 —— GoalPhase 词表本单不动，见 goal.ts 的 goalCloseTool 注释）。
  close: goalCloseTool,
  // task_1798493815034_10（发版验收缺口 B）：attach 进路由（tools/goal.ts 的 goalAttachTool）——
  //   挂 goal 的工具面入口（此前唯一生产入口是 CLI `stratix goal set`），close 的「米」由此来；
  //   写面走 app 层 goal-service.attachGoal，判据与 CLI set 逐字同源，零第二套裁决。
  attach: goalAttachTool,
};

/* ── S2b 第二批（task_1798435694482_36）：七域路由，键序 = 派单 / 设计 §2.2 的 action 序 ── */

const SESSION_ROUTES: DomainRoutes = {
  fork: sessionForkTool,
  get: sessionGetTool,
  interrupt: sessionInterruptTool,
  list: sessionListTool,
  resume: sessionResumeTool,
};

const DRIVER_ROUTES: DomainRoutes = {
  claim: driverClaimTool,
  status: driverStatusTool,
};

const DELIVERY_ROUTES: DomainRoutes = {
  merge: deliveryMergeTool,
  unmerged: unmergedDeliveriesTool,
};

const RELEASE_ROUTES: DomainRoutes = {
  deploy: releaseDeployTool,
  drift: releaseDriftTool,
};

const EXECUTOR_ROUTES: DomainRoutes = {
  probe: executorProbeTool,
  verify: executorVerifyTool,
  capability: capabilityGetTool,
};

const DISPATCH_ROUTES: DomainRoutes = {
  policy_get: dispatchPolicyGetTool,
  policy_set: dispatchPolicySetTool,
};

const PROGRAM_ROUTES: DomainRoutes = {
  create: PROGRAM_MCP_TOOLS[0],
  advance: PROGRAM_MCP_TOOLS[2],
  get: PROGRAM_MCP_TOOLS[1],
};

const TEAM_ROUTES: DomainRoutes = {
  bootstrap: teamBootstrapTool,
  create: teamCreateTool,
  wizard: teamWizardTool,
  roster_create: characterCreateTool,
  roster_edit: characterEditTool,
  registry: registryTool,
};

const CONTEXT_ROUTES: DomainRoutes = {
  append: contextAppendTool,
  compact: contextCompactTool,
  get: contextGetTool,
};

const FIELD_ROUTES: DomainRoutes = {
  battlefield_snapshot: worldSnapshotTool,
  queue_status: queueStatusTool,
  copilot_status: copilotStatusTool,
};

const LEDGER_ROUTES: DomainRoutes = {
  usage_list: usageListTool,
  reconcile_report: reconcileReportTool,
};

const GOVERNANCE_ROUTES: DomainRoutes = {
  review_submit: reviewSubmitTool,
  escalate_report: escalateReportTool,
  eval_confirm: evalConfirmTool,
};

const VISION_ROUTES: DomainRoutes = {
  describe: visionDescribeTool,
};

const LABEL_ROUTES: DomainRoutes = {
  define: labelDefineTool,
};

/* ────────────────────────── schema 派生：各 action 入参的并集 ────────────────────────── */

/** 某一层上、同一个键在各 action 下的变体（action + 该 action 的 schema 节点 + 该层的必填清单）。 */
interface LevelVariant {
  readonly action: string;
  readonly prop: JsonSchemaProperty;
  readonly required: readonly string[];
}

function unionInOrder<T>(values: readonly T[]): T[] {
  const out: T[] = [];
  for (const value of values) if (!out.includes(value)) out.push(value);
  return out;
}

/** 同一键各变体的「最宽」并集：类型取并集、enum 只在全都有时取并集、边界取最宽、嵌套递归。 */
function mergeVariants(variants: readonly LevelVariant[]): JsonSchemaProperty {
  const props = variants.map((variant) => variant.prop);
  const out: Record<string, unknown> = {};

  if (props.every((prop) => prop.type !== undefined)) {
    const types = unionInOrder(props.flatMap((prop) =>
      Array.isArray(prop.type) ? [...prop.type] : [prop.type as string],
    ));
    out.type = types.length === 1 ? types[0] : types;
  }
  if (props.every((prop) => prop.enum !== undefined)) {
    out.enum = unionInOrder(props.flatMap((prop) => [...(prop.enum ?? [])]));
  }
  if (props.some((prop) => prop.additionalProperties === false)) out.additionalProperties = false;

  const widest = (
    key: 'minLength' | 'minItems' | 'minimum' | 'maxLength' | 'maxItems' | 'maximum',
    pick: 'min' | 'max',
  ): void => {
    const values = props.map((prop) => prop[key]).filter((value): value is number => typeof value === 'number');
    if (values.length === 0) return;
    out[key] = pick === 'min' ? Math.min(...values) : Math.max(...values);
  };
  // 下限取各变体里最松的（最小），上限取最大的 —— 域级只做粗筛，精确边界由旧工具的门裁决。
  widest('minLength', 'min');
  widest('minItems', 'min');
  widest('minimum', 'min');
  widest('maxLength', 'max');
  widest('maxItems', 'max');
  widest('maximum', 'max');

  if (props.every((prop) => prop.items !== undefined)) {
    out.items = mergeLevel(variants.map((variant) => ({
      action: variant.action,
      prop: variant.prop.items as JsonSchemaProperty,
      required: variant.prop.items?.required ?? [],
    })));
  }
  if (props.every((prop) => prop.properties !== undefined)) {
    const subKeys = unionInOrder(props.flatMap((prop) => Object.keys(prop.properties ?? {})));
    const properties: Record<string, JsonSchemaProperty> = {};
    for (const subKey of subKeys) {
      const subVariants = variants
        .filter((variant) => variant.prop.properties?.[subKey] !== undefined)
        .map((variant) => ({
          action: variant.action,
          prop: variant.prop.properties?.[subKey] as JsonSchemaProperty,
          required: variant.prop.required ?? [],
        }));
      properties[subKey] = mergeLevel(subVariants);
    }
    out.properties = properties;
  }
  return out as JsonSchemaProperty;
}

/**
 * 合并同一层的各变体，并给这一层补「逐 action 说明」。
 * 必填清单在这一层**不保留**（域级只要求 action）：哪个 action 必填哪个键，写进该键的 description。
 */
function mergeLevel(variants: readonly LevelVariant[], key?: string): JsonSchemaProperty {
  const merged = mergeVariants(variants);
  if (key === undefined) return merged;
  const description = composeParamDescription(key, variants);
  return description === null ? merged : { ...merged, description };
}

/**
 * 逐参数说明（描述即文档）：第一行说「哪些 action 用它、哪些必填」，其后按说明文本分组逐 action 写全。
 * 旧面没写说明的 action 如实标「旧面未写说明」—— 不替它编。
 */
function composeParamDescription(key: string, variants: readonly LevelVariant[]): string | null {
  const required = variants.filter((variant) => variant.required.includes(key));
  const optional = variants.filter((variant) => !variant.required.includes(key));
  const list = (group: readonly LevelVariant[]): string => group.map((variant) => variant.action).join('、');
  const head = [
    `用于 action：${list(variants)}。`,
    required.length > 0 ? `必填：${list(required)}。` : '',
    optional.length > 0 ? `可选：${list(optional)}。` : '',
  ].filter(Boolean).join('');
  const lines: string[] = [head];
  const groups = new Map<string, string[]>();
  for (const variant of variants) {
    const text = variant.prop.description ?? '（旧面未写说明）';
    groups.set(text, [...(groups.get(text) ?? []), variant.action]);
  }
  for (const [text, actions] of groups) lines.push(`• ${actions.join(' / ')}：${text}`);
  return lines.join('\n');
}

function actionDescription(routes: DomainRoutes, summaries: Readonly<Record<string, string>>): JsonSchemaProperty {
  return {
    type: 'string',
    enum: Object.keys(routes),
    description: [
      '要执行的动作（必填）。取值与一句话语义：',
      ...Object.entries(routes).map(([action, legacy]) =>
        `- ${action}：${summaries[action] ?? firstLine(legacy.description)}`,
      ),
      '只传所选 action 用得到的参数；其余 action 的参数会被按未知字段拒收（与旧面同一道 schema 门）。',
    ].join('\n'),
  };
}

/** 旧工具 description 的首行（逐 action 摘要的缺省来源）。 */
function firstLine(description: string): string {
  const line = description.split('\n', 1)[0] ?? '';
  return line.trim();
}

/**
 * 「filter 字段表」正文行（§6 组 4「field filter 枚举」· task_1798466215231_11；R1 共识摩擦 #5「filter 参数全黑盒」）——
 * 从旧面 inputSchema 的 filters 段**派生**：每个键的类型、说明首句、枚举取值，末尾一个最小示例 JSON。
 * why 派生不手抄：枚举词表在旧工具的 schema 里（它自己从 core 的词表常量来）；手抄一份 = 两份漂移。
 */
function filterEnumLines(legacy: ToolSpec, filterKey = 'filters'): string[] {
  const filters = legacy.inputSchema.properties?.[filterKey];
  if (!filters || !filters.properties) return [];
  const lines = [`filter 字段表（${filterKey} 的每个键、类型与枚举取值 —— 从本工具 inputSchema 派生）：`];
  const example: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(filters.properties)) {
    const items = prop.items;
    const item = items !== undefined && !Array.isArray(items) ? items : undefined;
    const enumValues = (prop.enum ?? item?.enum) as readonly string[] | undefined;
    const type = Array.isArray(prop.type) ? prop.type.join('|') : (prop.type ?? '—');
    lines.push(
      `- ${filterKey}.${key}（${type}${item?.type ? `<${item.type}>` : ''}）：${firstLine(prop.description ?? '')}`
        + (enumValues !== undefined && enumValues.length > 0 ? `｜枚举：${enumValues.join(' / ')}` : ''),
    );
    if (enumValues !== undefined && enumValues.length > 0) example[key] = [enumValues[0]];
    else if (item?.type === 'string') example[key] = ['<id>'];
    else if (typeof prop.default !== 'undefined') example[key] = prop.default;
    else if (type === 'integer') example[key] = 20;
  }
  lines.push(`示例：{"${filterKey}":${JSON.stringify(example)}}（只传用得到的键；每个键都是可选）`);
  return lines;
}

/**
 * 不进域级 schema 的旧面入参键：作用域令牌的第二载体是 **worker 凭据**的参数，
 * 域工具不在作用域白名单里（带令牌调域工具按越界拒收，且拒收发生在 schema 门之前）——
 * 把它广播给编排面只会误导调用方。
 */
const EXCLUDED_PARAM_KEYS: ReadonlySet<string> = new Set(['scope_token', 'scopeToken']);

function fixedLegacyKeys(fixedLegacyArgs: FixedLegacyArgs): ReadonlySet<string> {
  return new Set(Object.values(fixedLegacyArgs).flatMap((args) => Object.keys(args)));
}

/**
 * 域级 schema 用的键名集合：旧面各工具的入参键并集，**驼峰 / 下划线双拼写归一到驼峰**。
 *
 * why：旧面混用两种原始拼写（steer 写 allowed_paths、enqueue 写 allowedPaths），方言层对
 *   「两个原始键驼峰化后撞名」的兜底是**保留下划线那支不驼峰化** —— 原样并进域级 schema
 *   就会广播出一个下划线键（dual-view 守卫：广播面一个下划线键都不许剩）。归一到驼峰后
 *   方案层不再转译这个键，而旧工具的拼写归一层本来两种拼写都收 ⇒ 两面等价不受影响。
 */
function domainLevelKeys(routes: DomainRoutes, fixedLegacyArgs: FixedLegacyArgs): string[] {
  const fixedKeys = fixedLegacyKeys(fixedLegacyArgs);
  const rawKeys = unionInOrder(Object.values(routes).flatMap((legacy) => Object.keys(legacy.inputSchema.properties ?? {})))
    .filter((key) => !EXCLUDED_PARAM_KEYS.has(key) && !fixedKeys.has(key));
  const camelKeys = new Set(rawKeys.filter((key) => !isSnakeCaseKey(key)));
  return rawKeys.filter((key) => !isSnakeCaseKey(key) || !camelKeys.has(toCamelCaseKey(key)));
}

/** 与域级键 K 等价的原始键（K 是驼峰时含它的下划线双拼写）。 */
function equivalentRawKeys(key: string, rawKeys: readonly string[]): string[] {
  if (!isSnakeCaseKey(key)) {
    return rawKeys.filter((raw) => toCamelCaseKey(raw) === key);
  }
  return [key];
}

/** 派生域级 inputSchema：action + 各 action 入参的并集（必填只剩 action）。 */
function buildDomainInputSchema(
  routes: DomainRoutes,
  summaries: Readonly<Record<string, string>>,
  fixedLegacyArgs: FixedLegacyArgs,
): ToolSpec['inputSchema'] {
  const fixedKeys = fixedLegacyKeys(fixedLegacyArgs);
  const rawKeys = unionInOrder(Object.values(routes).flatMap((legacy) => Object.keys(legacy.inputSchema.properties ?? {})))
    .filter((key) => !EXCLUDED_PARAM_KEYS.has(key) && !fixedKeys.has(key));
  const properties: Record<string, JsonSchemaProperty> = {
    [DOMAIN_ACTION_ARG_KEY]: actionDescription(routes, summaries),
  };
  for (const key of domainLevelKeys(routes, fixedLegacyArgs)) {
    const equivalents = equivalentRawKeys(key, rawKeys);
    const variants: LevelVariant[] = Object.entries(routes)
      .flatMap(([action, legacy]) => equivalents
        .filter((raw) => legacy.inputSchema.properties?.[raw] !== undefined)
        .map((raw) => ({
          action,
          prop: legacy.inputSchema.properties?.[raw] as JsonSchemaProperty,
          required: legacy.inputSchema.required ?? [],
        })));
    properties[key] = mergeLevel(variants, key);
  }
  return {
    type: 'object',
    properties,
    required: [DOMAIN_ACTION_ARG_KEY],
    additionalProperties: false,
  };
}

/* ────────────────────────── description 派生：逐 action 写全 ────────────────────────── */

function composeToolDescription(config: DomainToolConfig): string {
  const routes = config.routes;
  const summaries = config.actionSummaries ?? {};
  const lines: string[] = [
    `${config.name}（${config.domain} 域）：${config.headline}`,
    `${config.batch ?? 'S2a 域工具化第一批'}（docs/design/mcp-surface-final-spec.md §2.2）：旧面逐动作工具并存不动（金丝雀），`
      + `本工具把 ${Object.keys(routes).length} 个动作收进一个入口，回执与直接调旧面工具同形。`,
    '',
    `■ action 清单（${Object.keys(routes).length} 个）`,
  ];
  const bodies = config.actionBodies ?? {};
  for (const [action, legacy] of Object.entries(routes)) {
    const fixedKeys = new Set(Object.keys(config.fixedLegacyArgs?.[action] ?? {}));
    const required = (legacy.inputSchema.required ?? []).filter((key) => !fixedKeys.has(key));
    const keys = Object.keys(legacy.inputSchema.properties ?? {})
      .filter((key) => !EXCLUDED_PARAM_KEYS.has(key) && !fixedKeys.has(key));
    const optional = keys.filter((key) => !required.includes(key));
    lines.push(`- action=${action}：${summaries[action] ?? firstLine(legacy.description)}`);
    lines.push(`  必填：${required.length > 0 ? required.join('、') : '（无）'}`
      + (optional.length > 0 ? `；可选：${optional.join('、')}` : ''));
    const body = bodies[action] ?? legacy.description.split('\n');
    for (const line of body) lines.push(`  ${line}`);
  }
  lines.push('', '□ 通用约定');
  lines.push('- 参数名与旧面逐动作工具相同（tools/list 广播的是同一套驼峰拼写）；每个参数「哪个 action 用、是否必填」见其 description。');
  lines.push('- 只传所选 action 用得到的参数：其余 action 的参数按未知字段拒收；必填缺失 / 越界同样由旧工具的 schema 门拒收，文案与旧面一致。');
  lines.push('- 错误：各 action 的错误码见其说明末行；本工具 errors = 各 action 错误码的并集。');
  lines.push(...config.notes.map((note) => `- ${note}`));
  return lines.join('\n');
}

/* ────────────────────────── 装配 ────────────────────────── */

function createDomainTool(config: DomainToolConfig): ToolSpec {
  const routes = config.routes;
  const summaries = config.actionSummaries ?? {};
  const legacyHandlers = new Map<string, ToolSpec>();
  const fixedLegacyArgs = config.fixedLegacyArgs ?? {};
  if (Object.entries(routes).some(([action, legacy]) =>
    legacy.inputSchema.properties?.[DOMAIN_ACTION_ARG_KEY] !== undefined
      && fixedLegacyArgs[action]?.[DOMAIN_ACTION_ARG_KEY] === undefined)) {
    throw new Error(`${config.name}：某个旧面工具已有名为 ${DOMAIN_ACTION_ARG_KEY} 的参数，与域工具分发键相撞且未声明固定映射`);
  }
  return {
    name: config.name,
    domain: config.domain,
    verb: Object.keys(routes).join('/'),
    order: config.order,
    description: composeToolDescription(config),
    inputSchema: buildDomainInputSchema(routes, summaries, fixedLegacyArgs),
    errors: unionInOrder(Object.values(routes).flatMap((legacy) => [...legacy.errors])),
    // 读写按本域 action 的实况派生：全是读面才是只读（S2b executor 域三件全只读 ⇒ 只读）；含写动作 = 写。
    readOnly: Object.values(routes).every((legacy) => legacy.readOnly === true),
    handler: async (args, host) => {
      const action = args[DOMAIN_ACTION_ARG_KEY];
      // 旧面全套包装（方言层 + schema 门 + handler）按首次用到时装配一次：
      //   方案里的词表 = 本域全部旧工具的入参键并集（错误文案 / 下一跳参数的驼峰改写与旧面同一口径）。
      let route = typeof action === 'string' ? legacyHandlers.get(action) : undefined;
      if (typeof action === 'string' && action in routes && route === undefined) {
        route = withSchemaValidationGate(
          withDialect(routes[action], collectSnakeArgKeys(Object.values(routes))),
        );
        legacyHandlers.set(action, route);
      }
      if (!route) {
        throw new McpToolError('invalid_arguments', `参数 ${DOMAIN_ACTION_ARG_KEY} 必须是：${Object.keys(routes).join(' / ')}`, {
          hint: '先看 inputSchema 里 action 的枚举与逐 action 说明，再补该 action 的必填参数',
        });
      }
      const rest: Record<string, unknown> = { ...args };
      delete rest[DOMAIN_ACTION_ARG_KEY];
      return route.handler({ ...rest, ...fixedLegacyArgs[action as string] }, host);
    },
  };
}

export const stratixMissionTool: ToolSpec = createDomainTool({
  name: 'stratix_mission',
  domain: 'mission',
  order: 37,
  headline: '编组任务（mission）是委托容器：建单 / 拆解 / 双轨 / 查改 / 确认 / 叫停 / 可逆挂起 / 挂起恢复 / 挂起事件 / 收尾 / 重开，一个入口按 action 选动作。',
  routes: MISSION_ROUTES,
  notes: [
    // S3 T4（task_1798476695694_22 · §6 组 5）+ task_1798491435656_7（发版验收缺口 A）：
    //   suspend / resume / events 三件已收口 —— 可逆挂起有独立工具面入口（原「走 halt 增强」
    //   的说法退役：halt 是终态墓碑语义，不承载可逆挂起）。
    'suspend = 可逆挂起（confirmed / running / awaiting_review → halted，带 haltedAt / haltedFrom / haltPolicy 三键账 + 挂起审计检查点，级联 hold 名下在办角色任务）；resume = 配对恢复（只认 halted 相位，回 haltedFrom 记下的原相位，级联解冻名下在办任务）；events = 挂起插曲读面（检查点里的叫停 / 恢复行，since 可选）—— 三件都是独立 action（相位机 suspend → halted → haltedFrom），与旧 halt（非终态 → cancelled 终态墓碑）两件事分得开，旧 halt 语义逐字不动。',
    // 组 2（§6 必含清单 · task_1798458602204_9）：编组状态机表 + runbook 四条，相位词全是 core 实况
    //   （surface-model.ts 单一源；设计词以「≙」映射行给出）。
    ...MISSION_STATE_MACHINE_LINES,
    ...RUNBOOK_LINES,
  ],
});

export const stratixTaskTool: ToolSpec = createDomainTool({
  name: 'stratix_task',
  domain: 'task',
  order: 37.1,
  headline: '角色任务（task）是执行单元：入队 / 派定 / 查状态·结果·事件 / 等待 / 批准·驳回 / 追加指令 / 问进度 / 回填外链 / 废弃交付 / 撤单 / 报失败 / 提问 / 记检查点 / 重开 / 受控改单 / 读全文 / 证据裁决 / 批量承接派发 / 挂起 / 挂起恢复，一个入口按 action 选动作。',
  routes: TASK_ROUTES,
  notes: [
    'worker 运行时动词（认领 claim / 心跳 heartbeat / 显式交付 complete / 评审提交 review_submit）不在本工具 —— worker 走 CLI 自举层（设计 §3）；带作用域令牌调本工具按越界（task_scope_violation）拒收。',
    'fail / question 两个 action 是 worker 协议出口的编排面写法（按任务号 + driver 鉴权），与旧面同名工具同一道门。',
    // 组 4 / 组 7（§6 必含清单 · task_1798466215231_11）：assign 双参数、retry 承接、log 进度读面。
    'assign 双参数：characterId = 派给谁、driverName = 以哪个 driver 身份派（两键各与旧面 character / driver 同义，给一个即可）—— 回执带 character_id / driver_name。',
    'retry = 换代不换组的**新单承接**（带上一轮 WIP，旧单留终态，承接事实进重试台账）；reopen = 同一任务号原位复活 —— 两件事别混。',
    'log 是只读进度面（worker 进度台账 + 检查点 + 重试记录 + 会话事件尾部）；worker 侧写进度走 CLI 自举层（设计 §3），不经本工具。',
    // 组 9/10（§6 必含清单 · task_1798470703170_16）：verify 证据裁决读面 + dispatch 批量承接派发。
    'verify = **证据裁决读面**（读结果信封里的现成门禁证据逐条对验收清单，回 passed / failed / no_evidence —— 零子进程，不重跑命令）；',
    'dispatch = **批量承接派发**（missionId + taskIds 逐条按旧任务合同重建派单，先全量预检零副作用，单项失败不中断整批，逐项回执 + counts）；',
    // 组 7（§6 必含清单 · S3 T4 task_1798476695694_22）：hold / resume 已收口（原「held 态裁决面在
    //   core、本批不造恒败 action」注记退役 —— 裁决面随 S3 T4 落进 task-engine 相位机）。
    'hold = 挂起在办任务（queued / running / awaiting_approval）：**status 原值不动** + hold 留痕（held_at / previous_status / 原因，落 task_meta 存活重启）；终态不可挂，已挂起不重复挂；',
    'resume = 挂起恢复（清 hold 账、状态回挂起前原值）；挂起是编排词不是第六态 —— 相位机与取值域的六值词表零改动。',

    // 组 2（§6 必含清单 · task_1798458602204_9）：任务状态机表 + 枚举表，相位词全是 core 实况
    //   （surface-model.ts 单一源；done≙completed 唯一不可逆终态，failed / cancelled 可 reopen）。
    ...TASK_STATE_MACHINE_LINES,
    ...ENUM_TABLE_LINES,
  ],
});

export const stratixPipelineTool: ToolSpec = createDomainTool({
  name: 'stratix_pipeline',
  domain: 'pipeline',
  order: 37.2,
  headline: '有序任务管线：把一串编组任务按序排成段，前一段收尾后下一段在下一次推进时走正常 confirm 路径激活。',
  routes: PIPELINE_ROUTES,
  actionSummaries: {
    create: '建一条管线：missionIds 依序成段（每段挂一个编组任务 + 段状态，全 pending 起步）；title 可选。',
    query: '管线只读：不给 pipelineId 回全量清单；给 pipelineId 回单条详情（段列表逐段 missionId + 状态）。',
    advance: '推进一条管线（幂等可重入）：done 段收尾 + 下一段激活；全段收尾回 stalled=true。',
  },
  // create 的旧面正文写于入队动作落地之前（「直接 stratix_task_create」指的是一个不存在的工具名）——
  //   这里按现行工具面重写，不把悬空引用带进域面描述（tool-contract 守卫：描述里的工具名必须真实存在）。
  actionBodies: {
    create: [
      '建一条有序任务管线：missionIds 依序成段（每段挂一个编组任务 + 段状态，全 pending 起步）。',
      '语义：排的是**执行顺序** —— 前一段的编组任务收尾（done）后，下一段在下一次推进时自动走正常 confirm 路径激活；',
      'WIP 闸、依赖门、超预算停显确认一道不少（管线是编排层，不是旁路）。',
      '与 dependsOn 的分工：dependsOn 是 DAG 前置语义（解锁只播报不自动确认），管线是「这一串做完自动接下一串」的编排层。',
      '何时用：一族任务要严格按序执行（先搭骨架再填肉 / 先实现再评审），想自动化「收尾即接续」。',
      '何时不用：只是并行派一批活（逐条建编组任务即可）；单个依赖关系（用 dependsOn 就够）。',
      '边界：missionIds 1..16 条且逐条必须在册（缺一整体拒绝）；管线总数上限 32 条；title 可选（给人看的名字）。',
      '建档只是排计划，第一段等第一次推进（终态扫描或显式 action=advance）才激活。',
      '错误：invalid_arguments / pipeline_rejected（missionIds 空 / 超长 / 含不在册任务，details.issues 逐条）/ internal_error。',
    ],
  },
  notes: [
    '管线是编排层不是旁路：激活永远走编组任务 confirm 的正常路径（在制闸 / 依赖门不绕）；段无失败态 —— 段挂的编组任务被叫停时管线停在该段，处置权在人。',
    // 组 6（§6 必含清单 · task_1798466215231_11）：阶段归属 + dryRun + blockedBy。
    'query 的每段带阶段任务归属（task_ids / failed_task_ids / ready_to_advance / blockers，按 task.missionId 归属）；advance 的 dry_run=true 只算不激活（纯归约预览），真推被闸挡时 blocked_by 逐条给拒因（dependency_unmet / wip_full / stage_has_failed_tasks / mission_missing）。',
    '阶段与任务的绑定只读 task.missionId 这一根既有绑定；pipeline.attach / detach（显式挂段）与 stages[].kind 不在本批。',
  ],
});

export const stratixGoalTool: ToolSpec = createDomainTool({
  name: 'stratix_goal',
  domain: 'goal',
  order: 37.3,
  headline: 'goal 爬山循环：按任务号挂目标 / 读现状 / 提提案（只提案不采纳）/ 推进一轮（交证据、打分、状态机裁决）。',
  routes: GOAL_ROUTES,
  notes: [
    '采纳权在状态机：提案只在下一轮严格更优时被采纳（version + 1）。',
    // 组 6（§6 必含清单 · task_1798466215231_11 → task_1798476695694_22）：link / close 都已收。
    'link = goal ↔ 编组任务显式绑定（一任务一 goal、一 goal 可绑多编组；绑定台账落盘，get 读回 linked_mission_ids）。',
    // 组 6（S3 T4 · task_1798476695694_22）：close 显式关单 —— 相位落**既有** aborted（GoalPhase
    //   词表不动，不立假相位）；goal.text 归位任务指令原文、改写方向进 close_summary；关单后
    //   propose / advance / 泵自动推进全被 goal_not_climbing 拒（app 层 goal-service 裁决）。
    'close = 显式关单（只认 climbing；summary 可选）：相位落 aborted（既有词），关单方向存档可查 —— 想放弃爬山就关，别等触顶。',
    // task_1798493815034_10（发版验收缺口 B）：attach 挂载入口收进域路由。
    'attach = 挂 goal（task_id + text 必填，max_rounds 可选）：v1 / climbing / round 0 起步，判据与 CLI `stratix goal set` 同源；已有 climbing goal 拒（先 close 再 attach），终态 goal 可重挂（新一轮起点）。',
  ],
});

/* ── S2b 第二批（task_1798435694482_36）：七域工具，排序位 37.4 起追加在 S2a 四件之后（清单末位） ── */

export const stratixSessionTool: ToolSpec = createDomainTool({
  name: 'stratix_session',
  domain: 'session',
  order: 37.4,
  batch: 'S2b 域工具化第二批',
  headline: '会话（session）是工作台上发生过的一场场对话：分叉 / 读一条（含事件流）/ 中断 / 列清单 / 恢复，一个入口按 action 选动作。',
  routes: SESSION_ROUTES,
  notes: [
    'diagnose（会话诊断）旧面无实现 ⇒ 不进枚举（留给 §6 新增能力批，不造没有实现的 action）。',
    '写面只认互聊会话（peer_chat）：interrupt / resume / fork 对其余四类一律 unsupported_kind（旧面同一道门）；读面 list / get 五类都读。',
  ],
});

export const stratixDriverTool: ToolSpec = createDomainTool({
  name: 'stratix_driver',
  domain: 'driver',
  order: 37.5,
  batch: 'S2b 域工具化第二批',
  headline: '项目驱动权（driver）：显式接管一个项目的唯一活跃驱动权 / 查当前活跃驱动者，一个入口按 action 选动作。',
  routes: DRIVER_ROUTES,
  notes: [
    'release 旧面无实现 ⇒ 不进枚举（留给 §6 新增能力批）；把驱动权交还内置副驾 = claim 时 driver 填 ui-copilot。',
    '派单前先用 status 确认自己是不是该项目的活跃编排者；非活跃调用方派单会得到 driver_not_active。',
  ],
});

export const stratixDeliveryTool: ToolSpec = createDomainTool({
  name: 'stratix_delivery',
  domain: 'delivery',
  order: 37.6,
  batch: 'S2b 域工具化第二批',
  headline: '交付收尾：把已交付任务的分支并回基线（merge）/ 列尚未并回的交付清单（unmerged），一个入口按 action 选动作。',
  routes: DELIVERY_ROUTES,
  notes: [
    '宣告交付作废（discard_delivery）是 stratix_task 域的 action，不在这里重复收编（一件旧工具最多被一个域工具的 action 认领）。',
    'merge 与 stratix_task_assign 同一把尺鉴权：非活跃 driver 一律 driver_not_active；门禁证据不足绝不并回（illegal_transition）。',
  ],
});

export const stratixReleaseTool: ToolSpec = createDomainTool({
  name: 'stratix_release',
  domain: 'release',
  order: 37.7,
  batch: 'S2b 域工具化第二批',
  headline: '发版：把运行中的实例推成一次发版（deploy）/ 看实例落后 origin/master 多少（drift），一个入口按 action 选动作。',
  routes: RELEASE_ROUTES,
  notes: [
    'create（按 mission 建 release 实体）旧面无实现 ⇒ 不进枚举（无来源则无 releaseId，留给 §6 新增能力批）；deploy 是一次性动作，回执没有 release 实体主键。',
    'drift 只读（不 fetch、不重启）；deploy 与 stratix_task_assign 同一把尺鉴权（driver_not_active）。',
  ],
});

export const stratixExecutorTool: ToolSpec = createDomainTool({
  name: 'stratix_executor',
  domain: 'executor',
  order: 37.8,
  batch: 'S2b 域工具化第二批',
  headline: '执行体接入：五步接入探针（probe）/ V1–V6 验证套件（verify）/ 能力登记表（capability），一个入口按 action 选动作。',
  routes: EXECUTOR_ROUTES,
  notes: [
    '三件全是只读面（不写执行体存储、不 spawn 执行体会话）；worker 画像的写入面（stratix_worker_profile_set）不在本域，旧面金丝雀期照常可调。',
    'probe 与 verify 的 kind 同名不同形：probe 的 kind 是字符串（单家），verify 的 kind 是字符串数组（多家）—— 逐参数说明里写明哪个 action 用哪种。',
  ],
});

export const stratixDispatchTool: ToolSpec = createDomainTool({
  name: 'stratix_dispatch',
  domain: 'dispatch',
  order: 37.9,
  batch: 'S2b 域工具化第二批',
  headline: '调度策略（一份配置）：读当前生效的策略（policy_get）/ 预览 diff 并确认落盘（policy_set），一个入口按 action 选动作。',
  routes: DISPATCH_ROUTES,
  notes: [
    'policy_set 不带 confirm 只预览（零写、回执标 policy_preview）；两件都要过活跃 driver 鉴权（driver_not_active）。',
  ],
});

export const stratixProgramTool: ToolSpec = createDomainTool({
  name: 'stratix_program',
  domain: 'program',
  order: 37.91,
  batch: 'S2b 域工具化第二批',
  headline: 'program 级 goal 编组：建档（create）/ 聚合推进一轮（advance）/ 读编组快照（get），一个入口按 action 选动作。',
  routes: PROGRAM_ROUTES,
  notes: [
    '叶子任务经服务面 attachTask 挂入（不占工具位）；program 不存在报 program_not_found，终态 program 不再聚合（program_not_climbing）。',
  ],
});

/** 域工具（按 tools/list 位次：S2a 四件 → S2b 七件；S2b 排序位 37.4–37.91 追加在 S2a 之后）。 */
export const stratixTeamTool: ToolSpec = createDomainTool({
  name: 'stratix_team',
  domain: 'team',
  order: 38,
  headline: '建队与名册：一句话建队（一键 / 两段 / 行业向导）、角色建档与改档、可操作对象清单，一个入口按 action 选动作。',
  routes: TEAM_ROUTES,
  actionSummaries: {
    roster_create: '角色建档即上场：起名并绑定 CLI 原型，回执带 character_id 与 unit_id。',
    roster_edit: '改已有角色的名字 / 人设 / 上下文开关 / 模型绑定。',
    registry: '列出可用 CLI agent、角色名册与战场单位名册（只读）。',
  },
  notes: [
    'wizard 收编 M2-M1 的行业模板入口；bootstrap / create / wizard 仍走各自旧 handler，不另建第二套建队状态。',
  ],
});

export const stratixContextTool: ToolSpec = createDomainTool({
  name: 'stratix_context',
  domain: 'context',
  order: 38.1,
  headline: '项目级上下文：读全文、追加一行结论、用更短正文压缩替换并归档旧文。',
  routes: CONTEXT_ROUTES,
  notes: [
    'search 是后续新增能力，旧面没有实现，不进本工具枚举；写入仍是同一份 context.md，不新增任务状态。',
  ],
});

export const stratixFieldTool: ToolSpec = createDomainTool({
  name: 'stratix_field',
  domain: 'field',
  order: 38.2,
  headline: '战场与编排读面：战场快照、派单队列与池容量、项目副驾进度摘要。',
  routes: FIELD_ROUTES,
  actionSummaries: {
    battlefield_snapshot: '原 world_snapshot 的域面名称：读取单位 / 编组任务 / 角色任务 / 角色的有界快照（filter 字段表与枚举见正文）。',
    queue_status: '读取排队任务、排队原因与各池在办数 / 并发上限。',
    copilot_status: '读取 ready/running/blocked/done、在制、driver、交付与风险摘要。',
  },
  // 组 4「field filter 枚举」（§6 · task_1798466215231_11）：battlefield_snapshot 的正文在旧面说明之后追加
  //   「filter 字段表 + 枚举 + 示例」，从旧面 inputSchema 派生（R1 共识摩擦 #5：filter 参数全黑盒）。
  actionBodies: {
    battlefield_snapshot: [...worldSnapshotTool.description.split('\n'), '', ...filterEnumLines(worldSnapshotTool)],
  },
  readOnly: true,
  notes: [
    'battlefield_snapshot 只是 stratix_world_snapshot 的 action 收编，旧工具名与行为保留；三项都是只读投影。',
  ],
});

export const stratixLedgerTool: ToolSpec = createDomainTool({
  name: 'stratix_ledger',
  domain: 'ledger',
  order: 38.3,
  headline: '只读台账：token 用量聚合与最近一次跨重启工作区对账报告。',
  routes: LEDGER_ROUTES,
  readOnly: true,
  notes: [
    'usage_list 的新 filter{taskId,since,until} 与 reconcile_report 的新 scope 均无旧实现，不在本批虚构参数；reconcile_report 只读快照，不触发对账。',
  ],
});

export const stratixGovernanceTool: ToolSpec = createDomainTool({
  name: 'stratix_governance',
  domain: 'governance',
  order: 38.4,
  headline: '评审与升级治理：提交结构化评审裁决、投递升级事件、确认等待副驾裁决的自循环。',
  routes: GOVERNANCE_ROUTES,
  notes: [
    'review_submit 按 S2c 派单点名收编，是 S2a worker 动词排除规则的例外；claim / heartbeat / complete 仍不进域工具。',
    // S3 T3（task_1798470703170_16 · 组 8）：escalate_get / wait 落地成 escalate 域的独立小工具
    //   （DEFAULT 面直调，不进本域枚举 —— 治理枚举保持三动词）；上报回执带 escalate_id 可关联。
    'escalate_get / escalate_wait 是 escalate 域的独立小工具（DEFAULT 面直调），不进本域枚举；escalate_report 回执带 escalate_id（台账行同键），question 可带它关联，get / wait 读回裁决（open / answered）与 question 关联块。',

  ],
});

export const stratixVisionTool: ToolSpec = createDomainTool({
  name: 'stratix_vision',
  domain: 'vision',
  order: 38.5,
  headline: '让视觉模型看一张白名单内截图并回答具体问题；只读、无副作用。',
  routes: VISION_ROUTES,
  readOnly: true,
  notes: [
    'description 是视觉模型描述，不是已核对的事实；结构化战场事实仍走 stratix_field。',
  ],
});

export const stratixLabelTool: ToolSpec = createDomainTool({
  name: 'stratix_label',
  domain: 'label',
  order: 38.6,
  headline: '把受控标签加入词表；标签按 kind / lang / domain / skill 命名空间约束。',
  routes: LABEL_ROUTES,
  fixedLegacyArgs: { define: { action: 'add' } },
  actionSummaries: {
    define: '把 labels 中一批标签加入受控词表（固定映射旧面 action=add，整批原子写入）。',
  },
  actionBodies: {
    define: [
      '把 labels 中一批标签加入受控词表；标签形式是 <命名空间>:<名字>，命名空间为 kind / lang / domain / skill。',
      '何时用：入队任务或改 worker 画像前，要用的标签不在词表里（旧面返回 unknown_label）。',
      '何时不用：只列词表或移除标签，继续使用旧面 stratix_label_define 的 action=list / remove；本域只收 define。',
      '边界：labels 必填且至少一个，一次最多 64 个；整批要么全成要么全不成，重复或形状非法回 invalid_arguments。',
      '错误：invalid_arguments / unknown_label / internal_error。',
    ],
  },
  notes: [
    '旧 stratix_label_define 自身也有 action 参数；域级 action=define 在分发时固定补旧面 action=add，labels 与校验门原样复用。',
  ],
});

/** S2c 第三批七域工具（38.x 为 S2b 的 37.x 并行列预留位次）。 */
export const S2C_DOMAIN_MCP_TOOLS: readonly ToolSpec[] = [
  stratixTeamTool,
  stratixContextTool,
  stratixFieldTool,
  stratixLedgerTool,
  stratixGovernanceTool,
  stratixVisionTool,
  stratixLabelTool,
];

/** 全部域工具（S2a 四域 + S2c 七域）。 */
export const DOMAIN_MCP_TOOLS: readonly ToolSpec[] = [
  stratixMissionTool,
  stratixTaskTool,
  stratixPipelineTool,
  stratixGoalTool,
  stratixSessionTool,
  stratixDriverTool,
  stratixDeliveryTool,
  stratixReleaseTool,
  stratixExecutorTool,
  stratixDispatchTool,
  stratixProgramTool,
  stratixTeamTool,
  stratixContextTool,
  stratixFieldTool,
  stratixLedgerTool,
  stratixGovernanceTool,
  stratixVisionTool,
  stratixLabelTool,
];

/** 域工具名 → 旧面路由表（测试对账与战报映射表的唯一来源）。 */
export const DOMAIN_ROUTES_BY_TOOL: Readonly<Record<string, DomainRoutes>> = Object.freeze({
  stratix_mission: MISSION_ROUTES,
  stratix_task: TASK_ROUTES,
  stratix_pipeline: PIPELINE_ROUTES,
  stratix_goal: GOAL_ROUTES,
  stratix_session: SESSION_ROUTES,
  stratix_driver: DRIVER_ROUTES,
  stratix_delivery: DELIVERY_ROUTES,
  stratix_release: RELEASE_ROUTES,
  stratix_executor: EXECUTOR_ROUTES,
  stratix_dispatch: DISPATCH_ROUTES,
  stratix_program: PROGRAM_ROUTES,
  stratix_team: TEAM_ROUTES,
  stratix_context: CONTEXT_ROUTES,
  stratix_field: FIELD_ROUTES,
  stratix_ledger: LEDGER_ROUTES,
  stratix_governance: GOVERNANCE_ROUTES,
  stratix_vision: VISION_ROUTES,
  stratix_label: LABEL_ROUTES,
});

export const DOMAIN_MCP_TOOL_NAMES: readonly string[] = Object.keys(DOMAIN_ROUTES_BY_TOOL);

/** 这件工具是不是域工具（action 分发型）。 */
export function isDomainTool(tool: Pick<ToolSpec, 'name'>): boolean {
  return Object.prototype.hasOwnProperty.call(DOMAIN_ROUTES_BY_TOOL, tool.name);
}

/** 一次域工具调用的「域.动作」（给 v3 信封的具名主键桥接用；action 缺失或不在表内 ⇒ null）。 */
export function domainActionOfCall(
  tool: Pick<ToolSpec, 'domain' | 'name'>,
  args: Readonly<Record<string, unknown>>,
): string | null {
  if (!isDomainTool(tool) || !tool.domain) return null;
  const action = args[DOMAIN_ACTION_ARG_KEY];
  if (typeof action !== 'string' || !Object.prototype.hasOwnProperty.call(DOMAIN_ROUTES_BY_TOOL[tool.name], action)) {
    return null;
  }
  return `${tool.domain}.${action}`;
}
