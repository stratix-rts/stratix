/**
 * 文件职责：MCP server 实例装配（协议层）—— JSON-RPC 2.0 的方法分发与工具调用路由。
 * 输入：JSON-RPC 请求帧（stdio 与 HTTP 两种传输喂进来的是同一份帧）。
 * 输出：JSON-RPC 响应帧（成功 result / 协议级 error）或 null（通知类请求不回包）。
 * 禁止事项：
 *   1. 引入 MCP SDK 或任何 npm 依赖 —— 协议面手写实现（零新增依赖是本批验收项）；
 *   2. 在协议层做业务判断 —— 业务失败一律走信封 + isError，协议层只管"帧对不对、方法在不在"；
 *   3. 吞掉未知方法 —— 未知方法回 -32601（静默忽略会让 client 一直等一个不会来的响应）；
 *   4. 让传输层各写一套分发 —— stdio 与 HTTP 必须共用本文件（§4.4：stdio 跑通的行为 HTTP 必须一样）；
 *   5. 在本文件里拉数据面依赖 —— 协议层不认识 core / SQLite，状态从哪来由组合根注入；
 *   6. 把未捕获异常包成 internal_error 信封 —— 崩溃不是业务失败：未捕获异常一律回
 *      JSON-RPC -32603（业务失败只有工具主动抛的 McpToolError 才算数）。
 */

import { compactToolResult } from './compact';
import { DEBUG_ARG_KEY } from './dialect';
import { McpToolError, toToolResult } from './envelope';
import { MCP_SERVER_INSTRUCTIONS } from './surface-model';
import { resolveV3DomainAction, wrapToolResultWithV3Envelope } from './envelope-v3';
import { buildToolRegistry, type ToolRegistry } from './registry';
import { applyTaskScopeDefaults, resolveMcpPrincipal, taskScopeRejection } from './scope-guard';
// 写面调用方身份门（mission_1798519797778_147 · caller-guard）：与 scope guard 并列的第二道门，
//   落点同在 tools/call 唯一入口（HTTP / stdio / 副驾端点 / worker 端点全经 createMcpServer）。
import {
  evaluateWriteCaller,
  resolveWriteCallerIdentity,
  WRITE_CALLER_ACCEPTED_GAP_CODE,
  writeCallAuditToolName,
  writeCallerRejection,
} from './caller-guard';
import { taskAskProgressTool } from './tools/ask-progress';
import { CAMERA_MCP_TOOLS } from './tools/camera';
import { capabilityGetTool, workerProfileSetTool } from './tools/capability';
import { characterCreateTool, characterDeleteTool, characterEditTool } from './tools/character';
import { chatSendTool } from './tools/chat';
import { contextAppendTool, contextCompactTool, contextGetTool } from './tools/context-file';
import { dispatchPolicyGetTool, dispatchPolicySetTool } from './tools/dispatch-policy';
import { DOMAIN_MCP_TOOLS, domainActionOfCall, isDomainTool } from './tools/domain';
import { driverClaimTool, driverStatusTool } from './tools/driver';
import { evalConfirmTool } from './tools/eval';
import { GOAL_MCP_TOOLS } from './tools/goal';
import { copilotStatusTool, deliveryDiscardTool, missionReadyTool, unmergedDeliveriesTool } from './tools/governance';
import { labelDefineTool } from './tools/labels';
import { missionCreateTool, missionCancelTool, missionCompleteTool, missionCheckpointTool, missionConfirmTool, missionDecomposeTool, missionDualTrackTool, missionHaltTool, missionReopenTool, missionStatusTool, missionUpdateTool, missionWithdrawTool, dualTrackSynthesizeTool } from './tools/mission';
import { escalateGetTool, escalateWaitTool } from './tools/escalate-s3';
import { deliveryMergeTool, escalateReportTool, releaseDeployTool, taskEventsTool } from './tools/orchestration';
import { PROGRAM_MCP_TOOLS } from './tools/program';
import { PROJECT_MCP_TOOLS } from './tools/project';
import {
  taskClaimTool,
  taskCompleteTool,
  taskEnqueueTool,
  taskFailTool,
  taskHeartbeatTool,
  taskQuestionTool,
  reviewSubmitTool,
} from './tools/pull';
import { queueStatusTool } from './tools/queue';
import { reconcileReportTool } from './tools/reconcile';
import { registryTool } from './tools/registry';
import { releaseDriftTool } from './tools/release';
import { sessionGetTool, sessionInterruptTool, sessionListTool, sessionResumeTool, sessionForkTool } from './tools/session';
import { taskApproveTool, taskAssignTool, taskAttachLinkTool, taskCancelTool, taskListTool, taskRejectTool, taskResultTool, taskStatusTool, taskSteerTool, taskWaitTool } from './tools/task';
import { teamCreateTool } from './tools/team';
import { teamBootstrapTool } from './tools/team-bootstrap';
import { teamWizardTool } from './tools/team-wizard';
import { usageListTool } from './tools/usage';
import { VISION_MCP_TOOLS } from './tools/vision';
import { worldSnapshotTool } from './tools/world';
import type {
  GapRejectionInput,
  JsonRpcId,
  JsonRpcRequest,
  JsonRpcResponse,
  McpCallContext,
  McpHost,
  ToolCallResult,
  ToolSpec,
} from './types';

/** 协议版本（与 MCP 2024-11-05 握手一致；第一期只做 initialize + tools/list + tools/call）。 */
export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_NAME = 'stratix';
/**
 * MCP server 版本（= `package.json` 的 `version`）。
 *
 * why 同值：MCP server 就装在 `stratix` 这个包里，`serverInfo.version` 报的就是这个包的版本；
 * 另立一个会各自漂移的号（历史上此处停在 `0.1.0`，而工具面已从 76 件长到 87 件），
 * 公布面就会撒谎。发版改 `package.json` 的 `version` 时**必须同 PR 改这里**，
 * `scripts/design/compat-matrix-check.mjs` 会把两者钉死（不一致即红）。
 *   task_1798433676158_24：存量债纠偏 —— 此前停在 0.1.3 而 package.json 已到 0.1.5（发版没同 PR 同改），
 *   按包版本真值同步。
 */
export const MCP_SERVER_VERSION = '0.1.5';
/** 编排接口契约版本：独立于 npm 包版本，worker CLI 用 semver range 做版本门。 */
export const STRATIX_API_VERSION = '1.0.0';

/** JSON-RPC 2.0 标准错误码。 */
export const JSON_RPC_ERRORS = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

export interface McpServerOptions {
  /** 数据面端口（读世界态 / 投命令 / 读全文输出 / 读会话 / 跑一轮对话）。 */
  readonly host: McpHost;
  /** 工具注册表；缺省 = 全套九十四件工具（按清单位次注册）。 */
  readonly registry?: ToolRegistry;
  /**
   * v3 信封面（docs/design/mcp-surface-final-spec.md §2.4，@since task_1798426510554_1）：
   * true ⇒ tools/call 的回执在协议出口统一包 v3 信封（具名主键 + state + 五码错误契约）。
   * 缺省 false ⇒ 默认面字节不动 —— 既有信封（`{ok, data|error}`）是已锁形状，既有套件数百处
   *   `.data` 断言钉死，动形状 = 大面积回归；包装只在显式接线的面上启用（金丝雀并存）。
   */
  readonly v3Envelope?: boolean;
  /**
   * v3 信封的**作用域**（@since task_1798458602204_9 · S3 T1 组 1）：
   *   - `'all'`（缺省）：`v3Envelope:true` 时注册表里每件工具都包 —— S1/S2 测试面的既有口径；
   *   - `'domain'`：只包 **18 件域工具**（stratix_mission 等 action 分发型），旧面逐动作工具
   *     字节不动 —— 新旧并存金丝雀在**接线面**也成立：域工具回执带具名主键 + state
   *     （§2.0「写返回体」），旧 87 件的 `{ok, data|error}` 形状一个键都不增。
   * `v3Envelope` 为 false / 缺省时本字段无意义（默认面字节不动）。
   */
  readonly v3EnvelopeScope?: 'all' | 'domain';
  /** serverInfo（握手应答里回给 client）。 */
  readonly serverInfo?: { readonly name: string; readonly version: string };
}

export interface McpServer {
  /**
   * 处理一帧（已解析的 JSON）。返回 null = 通知类请求，按协议不回包。
   * `context` = 传输层上下文（SAC A3）：HTTP 交出 Authorization 头原文，stdio 等不传。
   * 只供 tools/call 入口的中央 scope guard 解析 principal，其它方法不看它。
   */
  handlePayload(payload: unknown, context?: McpCallContext): Promise<JsonRpcResponse | null>;
  /** 供传输层复用的便捷入口：吃原始文本，吐原始文本（null = 不回包）。 */
  handleLine(line: string, context?: McpCallContext): Promise<string | null>;
}

/**
 * 工具面（九十四件，按**清单位次**注册 —— tools/list 的返回序与之一致）。
 *
 * why 注册序 = 清单序：tools/list 的顺序是**客户端提示词缓存**的一部分，抖动会让缓存失效。
 * 顺序写在每件工具自己的 `order` 字段里（= 工具在清单里的位次），注册表按它排序；
 * 这样顺序是工具的**数据**，而不是「谁在哪个文件里先写的」这种随时会被人挪动的偶然。
 *
 * 位次按**域聚拢**（mission 域的工具挨在一起）；它与规范文档的条目号（§2.x）不再逐一对应 ——
 * 文档条目号按「只加不删」递增（新条目永远追加在末尾），清单位次按域聚拢，两者是两套编号。
 */
export const DEFAULT_MCP_TOOLS: readonly ToolSpec[] = [
  worldSnapshotTool, //    §2.1
  driverStatusTool,
  driverClaimTool,
  ...PROJECT_MCP_TOOLS, // 项目域新开（task_1797345040499_19：register / list / update / archive —— 排序位 1.3–1.6，位次紧跟 driver 域）
  taskAssignTool, //       §2.2
  taskStatusTool, //       §2.3
  taskResultTool,
  taskListTool,
  taskWaitTool,
  unmergedDeliveriesTool, // §2.55（task_1797175679268_3：未并回交付只读清单 —— task 域只读面，位次紧跟 task_wait）
  taskEventsTool, //        §2.63（task_1797332795253_52：终态事件非阻塞清单 —— task 域只读面，排序位 3.45 紧跟 unmerged_deliveries）
  reconcileReportTool, //   §2.73（task_1797418339990_4：跨重启对账报告只读快照 —— task 域只读面，排序位 3.46 紧跟 task_events）
  queueStatusTool, //        派单泵排队可观测（@since task_1797849834803_21：排队清单 + 池在办/上限只读面 —— task 域只读面，排序位 3.47 紧跟 reconcile_report）
  deliveryDiscardTool, //    §2.62（task_1797304699299_13：交付废弃受控标记口 —— task 域写面，位次紧跟 unmerged_deliveries）
  deliveryMergeTool, //      §2.64（task_1797332795253_52：交付并回动作口 —— task 域写面，排序位 3.55 紧跟 discard）
  taskCancelTool, //       §2.4
  taskSteerTool, //        §2.44（mission_1797008960193_18 S3：运行中追加指令 —— 位次紧跟 cancel）
  taskApproveTool, //      §2.46（mission_1796679285548_11：批准待批准的执行计划 —— 位次紧跟 steer）
  taskRejectTool, //       §2.47（mission_1796679285548_11：驳回待批准的执行计划 —— 位次紧跟 approve）
  taskAskProgressTool, //  §2.77（mission_1798252243929_3：标准问进度动作 —— 排序位 4.4 紧跟 task 家族末位）
  taskAttachLinkTool, //    交付外链回填（@since task_1798285067365_129：结果信封 links 段唯一写入入口 —— 排序位 4.4 与 ask-progress 同位，按 name 码位序兜底排后）
  missionCreateTool, //    §2.5
  missionDecomposeTool, // §2.21（task_201_03：mission 域写面 —— 父任务一次拆解成子任务树；位次插在 create 与 status 之间）
  missionDualTrackTool, //   §2.56（task_1797187170991_66：方案双轨派生 —— 同一份需求派给不同模型族各解一遍；位次紧跟 decompose）
  dualTrackSynthesizeTool, // §2.57（task_1797187170991_66：合成记录落盘与审计 —— 不做语义合成，只留痕）
  missionStatusTool, //    §2.6
  missionUpdateTool, //     §2.59（mission 域写面：改 priority / labels，支持批量 —— 位次插在 status 与 checkpoint 之间）
  missionCheckpointTool, // §2.9（位次插在 mission 域内）
  missionConfirmTool, //   §2.14（mission 域写面：放行一条待确认的编组任务）
  missionWithdrawTool, //  §2.71（mission 域写面：确认撤回 confirmed → pending，mission_1797317009199_101）
  missionCancelTool, //    §2.15（mission 域写面：撤掉一条没开工的编组任务）
  missionCompleteTool, //  §2.22（mission 域写面：人工关单 running → done）
  missionReopenTool, //    §2.72（task_1797384993509_29：受控重开 awaiting_review → running，返修回路 —— 排序位 9.15 紧跟 complete）
  missionHaltTool, //      §2.45（mission_1796679285548_11：通用叫停 —— 任意非终态 → cancelled 留墓碑）
  chatSendTool, //         §2.7
  missionReadyTool,
  copilotStatusTool,
  usageListTool, //        §2.60（task_1797240372891_3：usage 域新开 —— token 用量台账聚合只读面，位次插在 copilot_status 与 registry 之间）
  registryTool, //         §2.8
  sessionListTool, //      §2.10（session 域新开，排在既有九件之后）
  sessionGetTool, //       §2.11
  sessionInterruptTool, //  §2.12（session 域写面：中断一条在办会话）
  sessionResumeTool, //     §2.13（session 域写面：恢复一条被中断的互聊会话 = 续跑）
  sessionForkTool, //       （session 域写面：从某条事件处分叉出一条新会话 —— 实现已上线，规范条目待补）
  characterCreateTool, //  §2.16（character 域新开：名册供给 —— 建档即上场）
  characterDeleteTool, // §2.17（character 域写面：名册清理 —— 删除角色，usage 中角色即消失）
  characterEditTool, //   §2.18（character 域写面：名册维护 —— 改名 / 改人设 / 切上下文开关）
  contextGetTool, //       §2.23（context 域新开：项目级上下文 —— 读全文）
  contextAppendTool, //    §2.24（context 域写面：追加一行结论）
  contextCompactTool, //   §2.25（context 域写面：压缩替换，旧文归档）
  dispatchPolicyGetTool, // §2.26（dispatch_policy 域新开：调度策略 —— 读当前生效的策略与来路）
  dispatchPolicySetTool, // §2.27（dispatch_policy 域写面：预览 diff / 确认后落盘并记审计）
  labelDefineTool, //       §2.28（SAC A0：label 域新开 —— 受控标签词表：加 / 移除 / 列）
  capabilityGetTool, //     §2.29（SAC A0：capability 域新开 —— 能力登记表读面）
  workerProfileSetTool, //   §2.30（SAC A0：worker 域新开 —— 画像声明部分写面）
  taskEnqueueTool, //       §2.31（SAC A1 拉取式入队：副驾把 SPEC 放进待领池，承接人到 worker 认领时才定）
  taskClaimTool, //         §2.32（SAC A1 拉取式认领：原子认领 + 隔离工作区；claim:false 只看候选）
  taskHeartbeatTool, //     §2.33（SAC A1 拉取式续租：认领持有中的任务延长租约）
  taskCompleteTool, //     §2.34（SAC B04 worker 协议：显式交付 —— 回合结束不算交付）
  taskFailTool, //         §2.35（SAC B04 worker 协议：显式失败，带原因码）
  taskQuestionTool, //     §2.36（SAC B04 worker 协议：提问 —— 阻塞的进「需要你」，非阻塞只记事件）
  reviewSubmitTool, //     §2.37（SAC C08 评审裁决提交：跨模型评审的 worker 出口 —— 结构化裁决驱动被评审任务）
  ...GOAL_MCP_TOOLS, //    §2.38–§2.40（SAC E15 goal 爬山：get 只读 / propose 只提案 / advance 推进一轮）
  ...PROGRAM_MCP_TOOLS, // §2.41–§2.43（SAC W4 program 编组：create 建档 / get 只读 / advance 聚合推进）
  ...CAMERA_MCP_TOOLS, //   §2.48–§2.51（mission_1796679285548_11：相机域新开 —— 总览进出 / 对中 / 聚焦单位）
  ...VISION_MCP_TOOLS, //   §2.58（task_1797212020026_48：vision 域新开 —— 白名单内截图给视觉模型看，位次排在相机域之后）
  evalConfirmTool, //       §2.61（自循环 needs_driver 副驾确认 —— eval 域新开，位次排在末尾）
  releaseDeployTool, //     §2.65（task_1797332795253_52：release 域新开 —— 发版动作口，排序位 33 排在末段）
  releaseDriftTool, //      §2.76（task_1797886721654_14：release 域只读面 —— 实例提交 vs origin/master 的落后合并清单，排序位 33.5 紧跟发版动作口）
  escalateReportTool, //    §2.66（task_1797332795253_52：escalate 域新开 —— 升级上报受控投递，排序位 34 排在末尾）
  escalateGetTool, //       §2.2 governance（S3 T3 · task_1798470703170_16 组 8）：升级事件读回（escalate 域，排序位 34.1 —— 紧跟上报）
  escalateWaitTool, //      §2.2 governance（S3 T3 · task_1798470703170_16 组 8）：升级事件等待（escalate 域，排序位 34.2）
  teamCreateTool, //      §2.74（task_1797772802273_4：team 域新开 —— 一句话建队服务端工具面，排序位 36 排在末段）
  teamBootstrapTool, //   §2.78（task_1798260696683_40：一句话建队向导的一键入口 —— 组合队形 + 自循环护栏 + 建队事件流，排序位 36.5）
  teamWizardTool, //       §2.80（task_1798423742012_33：一句话建队向导的行业模板入口 —— 关键词选行业模板 + 定死 1+2+1 队形 + 硬编码护栏 + 目标层 program，排序位 36.6）
  ...DOMAIN_MCP_TOOLS, // §2.81 起（S2a 四域 + task_1798436504035_39 · S2c 七域：
  //                        team / context / field / ledger / governance / vision / label；
  //                        action 参数分发到上列旧面工具，旧工具一个不删、行为逐字不变（新旧并存金丝雀）；
  //                        排序位 37 / 37.1 / 37.2 / 37.3 追加在清单末位，既有工具位次不动）
  //                        §2.85–§2.91（task_1798435694482_36 · S2b 域工具化第二批：session / driver / delivery /
  //                        release / executor / dispatch / program 七域工具 —— 同一装配框架，action 分发到上列旧面
  //                        工具 + 组合根自装的执行体上架两件（stratix_executor_probe / _verify）；排序位 37.4–37.91
  //                        追加在 S2a 四件之后，清单末位；旧工具一个不删）
  //                        §2.92–§2.98（task_1798436504035_39 · S2c 域工具化第三批：team / context / field /
  //                        ledger / governance / vision / label 七域工具 —— 同一装配框架；排序位 38–38.6；
  //                        旧工具一个不删）
];

function success(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

/** 入参归一：对象就用它，其它形状当「没给」（脱敏在账本侧）。 */
function asArgsRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

/** 工具自己返回的失败信封里的错误码（取不到就 unknown）。 */
function failureCodeOf(result: ToolCallResult): string {
  const envelope = result.structuredContent as { error?: { code?: unknown } } | undefined;
  return typeof envelope?.error?.code === 'string' ? envelope.error.code : 'unknown';
}

/**
 * 这次调用要不要**全量**投影（`debug: true`）。
 *
 * why 看的是入参里的 `debug` 键（对外方言 = 驼峰；它本来就带 debug 开关，广播在每件工具的 schema 里）：
 *   缺省 = compact 投影（去掉 null 字段、poll 回显与冗余派生字段）；传 true = 原样全量。
 */
function debugRequested(args: Readonly<Record<string, unknown>>): boolean {
  return args[DEBUG_ARG_KEY] === true;
}

/**
 * 缺口账本记一笔（mission_1796653799589_22 K2）—— 只记元数据（脱敏在账本侧）。
 * why 包一层 try：记账永远不能改变被拒调用的回执；账本端口缺省（stdio 等宿主）= 不记。
 */
function recordGap(host: McpHost, rejection: GapRejectionInput): void {
  try {
    host.gapLedger?.record(rejection);
  } catch {
    // 账本的契约是 record 不抛；这里兜底，保证回执永远照常返回。
  }
}

/**
 * JSON-RPC error 帧（协议级失败的标准形状）。
 * why 导出：传输层与宿主装配点也要吐同一形状的帧 —— MCP 端点上**任何**失败都必须长成
 * JSON-RPC error，绝不能漏出宿主框架自己的裸错误体（docs/MCP-SPEC.md §4.4 传输层错误信封）。
 */
export function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

/**
 * 畸形 JSON 的错误帧 —— stdio 与 HTTP 共用同一份语义（code 一致、data 形状一致）。
 * why message 按来源分两种说法：stdio 收到的是"一行"，HTTP 收到的是"一个请求体" ——
 * 说清"是哪段文本不合法"比统一一句"解析失败"更有用（task_132 / N3）。
 */
export function jsonRpcParseError(source: 'body' | 'line', detail: string): JsonRpcResponse {
  return jsonRpcError(
    null,
    JSON_RPC_ERRORS.parseError,
    source === 'body' ? '请求体不是合法 JSON（解析失败）' : '输入行不是合法 JSON（解析失败）',
    {
      detail,
      hint:
        source === 'body'
          ? '把完整的一帧 JSON-RPC 发过来（请求体可能被截断，或引号/逗号多了一个）'
          : 'stdin 一行一帧：每行必须是完整的一帧 JSON',
    }
  );
}

/** 收到的 JSON 值的类型名（给 agent 看的白话词表）。 */
function describeJsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/** 非法帧的判读结果：为什么这不是一帧合法的 JSON-RPC 2.0 请求。 */
interface InvalidFrame {
  /** 面向人的一句话：什么错了 + 为什么。 */
  readonly message: string;
  /** 机器可读的细节：收到的是什么 / 错在哪 / 怎么改。 */
  readonly data: {
    readonly received: string;
    readonly reason: string;
    readonly hint: string;
  };
}

/**
 * 判读一帧到底哪里不合法（task_132 / N3）。
 *
 * why 不再只回一句"帧不是合法的 JSON-RPC 2.0 请求"：
 *   - 空 body 与"JSON 数组"都被压成 received:"object"，agent 拿到的信息是**假的**
 *     （它会以为收到的是一个对象帧），排障方向直接被带偏；
 *   - 分型不变（仍走 -32600 Invalid Request），只把"为什么"说准。
 *
 * 返回 null = 这是一帧合法请求。
 */
function describeInvalidRequest(payload: unknown): InvalidFrame | null {
  if (payload === undefined || payload === null) {
    return {
      message: '请求体是空的，不是 JSON-RPC 2.0 请求帧',
      data: {
        received: payload === null ? 'null' : 'empty',
        reason: '没有请求体',
        hint: 'POST 一帧完整的 JSON-RPC 2.0 请求（jsonrpc / method / id）',
      },
    };
  }
  if (Array.isArray(payload)) {
    return {
      message: '请求体是一个 JSON 数组，不是 JSON-RPC 2.0 请求帧',
      data: {
        received: 'array',
        reason: '一帧 = 一个 JSON 对象；本端点不接批量请求（JSON-RPC 2.0 的批量形态）',
        hint: '把数组里的那一帧单独发出来（一次一帧）',
      },
    };
  }
  if (typeof payload !== 'object') {
    return {
      message: `请求体不是 JSON-RPC 2.0 请求帧（收到 ${describeJsonType(payload)}）`,
      data: {
        received: describeJsonType(payload),
        reason: '请求帧必须是 JSON 对象',
        hint: '一帧的形状：{"jsonrpc":"2.0","method":"...","id":1}',
      },
    };
  }

  const candidate = payload as Partial<JsonRpcRequest>;
  if (candidate.jsonrpc !== '2.0') {
    const missing = candidate.jsonrpc === undefined;
    return {
      message: missing
        ? '请求帧缺 jsonrpc 字段（JSON-RPC 2.0 要求 "jsonrpc": "2.0"）'
        : `请求帧的 jsonrpc 字段必须是 "2.0"（本次收到 ${JSON.stringify(candidate.jsonrpc)}）`,
      data: {
        received: 'object',
        reason: missing ? '缺 jsonrpc 字段' : 'jsonrpc 字段不是 "2.0"',
        hint: '把 jsonrpc 改成 "2.0"（协议版本号固定是这个字符串）',
      },
    };
  }
  if (typeof candidate.method !== 'string') {
    const missing = candidate.method === undefined;
    return {
      message: missing
        ? '请求帧缺 method 字段（JSON-RPC 2.0 要求 method 是方法名字符串）'
        : `请求帧的 method 字段必须是方法名字符串（本次收到 ${describeJsonType(candidate.method)}）`,
      data: {
        received: 'object',
        reason: missing ? '缺 method 字段' : 'method 字段不是字符串',
        hint: '填一个方法名：initialize / ping / tools/list / tools/call',
      },
    };
  }
  if (candidate.id !== undefined && candidate.id !== null) {
    const idType = typeof candidate.id;
    if (idType !== 'string' && idType !== 'number') {
      return {
        message: `请求帧的 id 字段类型非法（只允许 string / number / null，本次收到 ${describeJsonType(candidate.id)}）`,
        data: {
          received: 'object',
          reason: 'id 字段类型非法',
          hint: 'id 用字符串或数字；通知类请求（不期待回包）不带 id',
        },
      };
    }
  }
  return null;
}

/**
 * 装配一个 MCP server。
 * 传输层（stdio / HTTP）只负责收发帧，工具语义与分发逻辑都在这里 —— 两种模式行为必须一致。
 */
export function createMcpServer(options: McpServerOptions): McpServer {
  const registry = options.registry ?? buildToolRegistry(DEFAULT_MCP_TOOLS);
  const serverInfo = options.serverInfo ?? { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION };
  const v3Envelope = options.v3Envelope === true;
  const v3DomainOnly = options.v3EnvelopeScope === 'domain';
  /** 这一件工具的回执要不要包 v3 信封（作用域门：all = 全包；domain = 只包域工具）。 */
  const v3AppliesTo = (tool: Pick<ToolSpec, 'name'> | undefined): boolean =>
    v3Envelope && (tool !== undefined && (!v3DomainOnly || isDomainTool(tool)));

  const listTools = (): {
    tools: Array<{ name: string; description: string; inputSchema: unknown }>;
  } => ({
    tools: registry.listTools().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  });

  /**
   * 这次调用对应的「域.动词」（v3 信封的具名主键桥接用）。
   * 域工具（stratix_mission 等）的动词是运行期的 `action` 入参（task_1798433676158_24）：
   * 注册项上的 verb 是整张 action 清单，不能直接当动词用 —— 按本次入参解析；
   * 其余工具照注册项的 domain + verb。映射表外的动作由信封层原样透传（不加具名主键）。
   */
  const v3DomainActionOf = (
    tool: Pick<ToolSpec, 'name' | 'domain' | 'verb'> | undefined,
    args: Readonly<Record<string, unknown>>,
  ): string | null => {
    if (!tool) return null;
    return isDomainTool(tool) ? domainActionOfCall(tool, args) : resolveV3DomainAction(tool);
  };

  const handleRequest = async (
    request: JsonRpcRequest,
    context: McpCallContext | undefined,
  ): Promise<JsonRpcResponse | null> => {
    const id: JsonRpcId = request.id ?? null;
    // 通知（无 id）按协议不回包 —— 但动作照做（tools/call 的通知仍会真的派单）。
    const isNotification = request.id === undefined;
    const respond = (result: unknown): JsonRpcResponse | null =>
      isNotification ? null : success(id, result);

    switch (request.method) {
      case 'initialize':
        return respond({
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
          apiVersion: STRATIX_API_VERSION,
          instructions: MCP_SERVER_INSTRUCTIONS,
        });
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;
      case 'ping':
        return respond({});
      case 'tools/list':
        return respond(listTools());
      case 'tools/call': {
        const params = (request.params ?? {}) as { name?: unknown; arguments?: unknown };
        if (typeof params.name !== 'string' || params.name.length === 0) {
          recordGap(options.host, { surface: 'mcp', tool: '<missing>', code: 'missing_tool_name' });
          return isNotification
            ? null
            : jsonRpcError(id, JSON_RPC_ERRORS.invalidParams, 'tools/call 缺少工具名', {
                hint: 'params.name 传工具名字符串；用 tools/list 查当前可用的工具名',
              });
        }
        const toolArgs =
          typeof params.arguments === 'object' &&
          params.arguments !== null &&
          !Array.isArray(params.arguments)
            ? (params.arguments as Readonly<Record<string, unknown>>)
            : {};
        // ── 中央 scope guard（SAC A3 · DESIGN §10）：tools/call 的**唯一**守门入口 ──
        // principal 来自两种载体里的 `st_…` 作用域令牌（经 host.taskClaimCredentials 校验）：
        //   `Authorization` 头（SAC A3）或工具入参 `scope_token`（SAC B05b，给没有头载体能力的
        //   worker —— 头优先于入参，同一校验、同一口径）：
        //   legacy（没带令牌）⇒ 原路径，行为逐字不变；task ⇒ 只许白名单 + task_id 必须是它绑定的那一个；
        //   令牌无效（过期 / 吊销 / 没签发过 / 校验不了）⇒ 拒，**不退回 legacy**。
        // 排在注册表查找**之前**：不在白名单的工具名不区分「没注册」与「不许调」，
        //   免得拿作用域令牌探出工具面（在白名单但尚未实现的，照常回 -32602 未知工具）。
        const principal = resolveMcpPrincipal(
          context?.authorization,
          options.host.taskClaimCredentials,
          toolArgs,
        );
        // ── 上下文可推导的缺省值先补上（任务键 / claim epoch）──
        // why 补在守门**之前**：作用域令牌已经绑定了「这是哪一条任务」，按任务寻址的工具
        //   因此不必再把任务键当必填（必填最小化）；守门看到的是补全后的入参 ——
        //   少了这一步，它会把"可推导"误判成"没带任务键"而拒。
        const scopedArgs = applyTaskScopeDefaults(principal, params.name, toolArgs);
        const scopeRejection = taskScopeRejection(principal, params.name, scopedArgs);
        if (scopeRejection) {
          recordGap(options.host, {
            surface: 'mcp',
            tool: params.name,
            code: scopeRejection.code,
            args: scopedArgs,
          });
          const rejectionResult = compactToolResult(toToolResult(scopeRejection.toEnvelope()));
          // v3 信封面：scope guard 拒绝也是失败回执，同一出口投影（precondition 通道）。
          const scopeRejectedTool = registry.getTool(params.name);
          return respond(
            v3AppliesTo(scopeRejectedTool)
              ? wrapToolResultWithV3Envelope(v3DomainActionOf(scopeRejectedTool, scopedArgs), rejectionResult)
              : rejectionResult
          );
        }
        // ── 写面调用方身份门（mission_1798519797778_147 · caller-guard）────────────────
        // 闸门分两层：第一层看调用上下文 —— `context === undefined` 是**无头通道**的判据
        //   （stdio handleLine 不传、内部装配不经 handlePayload；HTTP 传输一律传）——
        //   stdio 调用与端点内部装配零影响；第二层看配置 —— 名单没配 = 门不存在（A34 同款：
        //   未配置时与「本文件不存在」逐字一致）。两层都过才对写面工具（readOnly === false）
        //   要求 `Authorization: Bearer <调用方身份>`：缺失 / 不在名单 ⇒ 拒（write_caller_required
        //   + 配置方式 hint）；受理 ⇒ 身份追加进缺口账本（write_call_accepted，tool=工具名::身份）。
        // 只读工具（readOnly !== false）与此前逐字一致 —— 匿名可用不回退是本单的验收项。
        const callerConfig = context === undefined ? undefined : options.host.mcpWriteCallers;
        if (callerConfig !== undefined) {
          const toolForGate = registry.getTool(params.name);
          if (toolForGate !== undefined && toolForGate.readOnly === false) {
            const callerIdentity = resolveWriteCallerIdentity(context?.authorization, toolArgs);
            const verdict = evaluateWriteCaller(callerIdentity, callerConfig);
            if (!verdict.ok) {
              recordGap(options.host, {
                surface: 'mcp',
                tool: params.name,
                code: `write_caller_${verdict.reason}`,
                args: scopedArgs,
              });
              const rejection = writeCallerRejection(params.name, verdict.reason);
              const rejectionResult = compactToolResult(toToolResult(rejection.toEnvelope()));
              // 拒绝也走 v3 出口投影（与 scope guard 拒绝同一出口纪律）。
              return respond(
                v3AppliesTo(toolForGate)
                  ? wrapToolResultWithV3Envelope(v3DomainActionOf(toolForGate, scopedArgs), rejectionResult)
                  : rejectionResult
              );
            }
            // 受理：身份落审计（缺口账本只追加；账本缺席 = 不记，回执照常 —— 与 gapLedger 同款纪律）。
            recordGap(options.host, {
              surface: 'mcp',
              tool: writeCallAuditToolName(params.name, verdict.caller),
              code: WRITE_CALLER_ACCEPTED_GAP_CODE,
              args: scopedArgs,
            });
          }
        }
        const tool = registry.getTool(params.name);
        if (!tool) {
          recordGap(options.host, {
            surface: 'mcp',
            tool: params.name,
            code: 'unknown_tool',
            args: asArgsRecord(params.arguments),
          });
          // 工具名不存在 = 参数级错误 → JSON-RPC error（不进 isError 信封）。
          return isNotification
            ? null
            : jsonRpcError(id, JSON_RPC_ERRORS.invalidParams, `未知工具「${params.name}」`, {
                hint: `用 tools/list 查当前可用的工具名（注册表 ${registry.size} 件）`,
              });
        }
        try {
          const result = await tool.handler(scopedArgs, options.host);
          if (result.isError === true) {
            // 工具自己返回的失败信封（没抛错的那种）同样入账。
            recordGap(options.host, { surface: 'mcp', tool: params.name, code: failureCodeOf(result), args: scopedArgs });
          }
          // ── 返回投影（mcp-interface-layering-r1）：默认 compact，`debug: true` 取全量 ──
          // why 在协议层统一做：逐工具各写一套投影 ⇒ 73 份口径、必然漂移；
          //   协议层一处投影 ⇒ 所有视图（主面 / 副驾面 / worker 面）拿到的都是同一个形状。
          const projected = debugRequested(scopedArgs) ? result : compactToolResult(result);
          // v3 信封面（§2.4）：默认关闭 —— 金丝雀并存，接线面经 options.v3Envelope 显式开启
          // （作用域由 v3EnvelopeScope 定：all / 只包域工具）；
          // 具名主键按工具注册项的 domain+verb 桥接（v3DomainActionOf），映射表外原样透传。
          return respond(
            v3AppliesTo(tool)
              ? wrapToolResultWithV3Envelope(v3DomainActionOf(tool, scopedArgs), projected)
              : projected
          );
        } catch (error) {
          if (error instanceof McpToolError) {
            recordGap(options.host, { surface: 'mcp', tool: params.name, code: error.code, args: toolArgs });
            // 工具层失败 = 业务失败：走信封 + isError（不进 JSON-RPC error 层）。
            // v3 信封面：抛错路径与回信封路径同一出口（五码投影，映射表外原样透传）。
            const failureResult = compactToolResult(toToolResult(error.toEnvelope()));
            return respond(
              v3AppliesTo(tool)
                ? wrapToolResultWithV3Envelope(v3DomainActionOf(tool, toolArgs), failureResult)
                : failureResult
            );
          }
          // 未捕获异常（工具没主动抛 McpToolError 的那种崩溃）→ 协议层 -32603。
          // why 不套 internal_error 信封：那个码是工具**主动判定**的内部失败（端口未接、
          // 命令没人接管）；把崩溃也报成它，等于把"没跑起来"说成"业务上拒绝"，
          // agent 会照着业务语义去重试/改参数，而不是查服务端日志（docs/MCP-SPEC.md §4.4）。
          if (isNotification) return null;
          const message = error instanceof Error ? error.message : String(error);
          return jsonRpcError(id, JSON_RPC_ERRORS.internalError, 'Internal error', {
            detail: message,
            hint: '这是服务端崩溃（不是业务拒绝）：查 gateway 进程日志确认原因，别改参数重试',
          });
        }
      }
      default:
        return isNotification
          ? null
          : jsonRpcError(id, JSON_RPC_ERRORS.methodNotFound, `未知方法「${request.method}」`, {
              hint: '本端点支持的方法：initialize / ping / tools/list / tools/call（通知类：notifications/initialized / notifications/cancelled）',
            });
    }
  };

  const handlePayload = async (
    payload: unknown,
    context?: McpCallContext,
  ): Promise<JsonRpcResponse | null> => {
    const invalid = describeInvalidRequest(payload);
    if (invalid) {
      return jsonRpcError(null, JSON_RPC_ERRORS.invalidRequest, invalid.message, invalid.data);
    }
    return handleRequest(payload as JsonRpcRequest, context);
  };

  return {
    handlePayload,
    handleLine: async (line: string, context?: McpCallContext): Promise<string | null> => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (error) {
        return JSON.stringify(
          jsonRpcParseError(
            'line',
            `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`
          )
        );
      }
      const response = await handlePayload(parsed, context);
      return response === null ? null : JSON.stringify(response);
    },
  };
}

/**
 * 装配默认 server（九十四件工具 + 调用方给的数据面端口）。
 * host 由组合根注入（生产 = context.ts 的 createCoreMcpHost；单测 = 隔离的 store / dispatcher）。
 */
export function createDefaultMcpServer(host: McpHost): McpServer {
  return createMcpServer({ host, registry: buildToolRegistry(DEFAULT_MCP_TOOLS) });
}
