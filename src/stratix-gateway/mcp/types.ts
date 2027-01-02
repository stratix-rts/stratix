/**
 * 文件职责：MCP server 的类型契约 —— JSON-RPC 2.0 帧、工具注册项（ToolSpec）、数据面端口（McpHost）。
 * 输入：无（纯类型文件，运行期零依赖）。
 * 输出：server.ts / registry.ts / envelope.ts / tools/* 共用的类型定义。
 * 禁止事项：
 *   1. 在本文件里放运行期逻辑 —— 它只是契约；
 *   2. 让 McpHost 依赖具体传输（stdio / HTTP）—— 传输层只负责收发帧，工具语义与传输无关
 *      （docs/MCP-SPEC.md §4.4：两种模式共享同一份注册表与 handler）；
 *   3. 引入任何 npm 依赖 —— MCP 协议面手写实现，零新增依赖是本批验收项；
 *   4. 在这里复制 core 的状态形状 —— 世界态只有 core/types.ts 一份真相，本文件只引用它。
 */

// M1-a：契约类型改从 @stratix/contracts 读（拷贝语义副本）；app 路径保留给运行时值与实现。
import type {
  EvalOptimizeDriverDecision,
  EvalOptimizeLoopReader,
  EvalOptimizeLoopState,
  TaskResultService,
} from '@stratix/contracts';
import type { ExecutionSiteState } from '@stratix-rts/task-engine';

import type {
  AtlasAgentMoveInput,
  AtlasAgentMoveResult,
} from '../../app/services/atlas-agent-move-service';
import type {
  AtlasCopilotDispatchInput,
} from '../../app/services/atlas-copilot-service';
import type {
  AtlasJointDebugMapEntry,
  AtlasJointDebugStartInput,
  AtlasJointDebugState,
} from '../../app/services/atlas-joint-debug-service';
import type { AtlasProjectionService } from '../../app/services/atlas-projection-service';
import type { ContextFileStore } from '../../app/services/context-file';
import type { PendingContractQuestionsReading } from '../../app/services/dispatch-contract-question';
import type { PoolUsageTaskFact } from '../../app/services/dispatch-instance-stagger';
import type { DispatchPolicyService } from '../../app/services/dispatch-policy-service';
import type { DispatchPumpSnapshot } from '../../app/services/dispatch-pump-service';
import type {
} from '../../app/services/eval-optimize-loop';
import type { GapLedger, GapRejectionInput } from '../../app/services/gap-ledger';
import type { GoalService } from '../../app/services/goal-service';
import type {
  IntegrationPipelineInput,
  IntegrationPipelineReport,
} from '../../app/services/integration-pipeline';
import type { CapabilityStore } from '../../app/services/persistence/capability-store';
import type { LabelStore } from '../../app/services/persistence/label-store';
import type { MemoStore } from '../../app/services/persistence/memo-store';
import type { PersistedTaskRecord, PersistedTaskRunReceipt } from '../../app/services/persistence/task-record-dao';
// 挂起 / 恢复写面端口（@since task_1798476695694_22 · S3 T4）：实现面在 mcp/hold-writer.ts
//（类型与工厂同文件 —— 端口形状与实现单一出处，工具层与组合根都只认这里）。
import type { MissionLifecycleWriter, TaskLifecycleWriter } from './hold-writer';
import type { McpWriteCallerConfig } from './caller-guard';
import type { ResidualAdoptionOutcome } from '../../app/services/persistence/task-world-adoption';
import type { ProgramService } from '../../app/services/program-service';
import type { ProjectRegistryService } from '../../app/services/project-registry';
import type { RequirementGateLedger } from '../../app/services/requirement-gate';
import type { ReviewService } from '../../app/services/review-service';
import type { TaskClaimCredentialService } from '../../app/services/task-claim-credential';
import type { TaskDriverService } from '../../app/services/task-driver';
import type { SteerDeliveryOutcome,
  PullClaimOutcome,
  PullClaimRequest,
  PullCompleteOutcome,
  PullCompleteRequest,
  PullFailOutcome,
  PullFailRequest,
  PullHeartbeatOutcome,
  PullQuestionOutcome,
  PullQuestionRequest,
  TaskTimeoutExtendOutcome,
  TaskRateLimitSnapshot,
  TaskSteerOutcome,
  TaskStopOutcome,
} from '../../app/services/task-service';
import type { UsageLedgerReader } from '../../app/services/usage-reading';
import type { VisionDescribeService } from '../../app/services/vision-describe-service';
import type {
  ExtraRepoAudit,
  ExtraRepoScopeDeclaration,
} from '../../core/dispatch/extra-repo-audit';
import type { TargetRepo } from '../../core/dispatch/target-repo';
import type { LabelReferenceCount } from '../../core/labels';
import type { MissionManager } from '../../core/mission';
import type { CopilotEventPacket } from '../../core/needs-you/event-packet';
import type { AtlasCopilotStatusResult } from '../../core/project/atlas-copilot';
import type { SessionReadPort } from '../../core/session/types';
import type { TeamIdempotencyLedger } from '../../core/team/idempotency';
import type { CharacterView, HudCommand, ProjectInstanceId, TaskStatus, WorldState } from '../../core/types';
import type {
  DeliveryHeadTipVerdict,
  DeliveryMergeReceipt,
  DeliveryReviewOverrideEvidence,
} from '../../stratix-gateway/service/delivery-merge-node';
import type { ReconcileDeathReceipt } from '../../stratix-gateway/service/reconcile-death-channel';
import type { ReleaseDeployReceipt } from '../../stratix-gateway/service/release-deploy-node';
import type { ReleaseDriftOutcome } from '../../stratix-gateway/service/release-drift-node';
import type {
  ArchiveTaggedSessionEventView,
  SessionEventArchiveReport,
} from '../../stratix-gateway/service/storage';
import type { TaskOutputActivityReading } from '../service/task-output-activity';
import type {
  TaskPathAuthorizationInput,
  TaskPathAuthorizationOutcome,
} from '../service/task-path-authorization';

import type { ReconcileReportSnapshot } from './reconcile-report';

/** 缺口账本「记一笔」的入参（转发自 app/services/gap-ledger.ts —— 协议层只认这个形状，不拉数据面依赖）。 */
export type { GapRejectionInput };

/**
 * 会话事件归档读回口（McpHost.sessionEventArchive；生产实现见 gateway/index.ts 的组合根，
 *   数据面在 service/storage.ts 的 readSessionEventsDetailed / readSessionEventArchive）。
 */
export interface SessionEventArchiveReadPort {
  /** 与 SessionReadPort.readSessionEvents 同一窗口口径（seq 正序；beforeSeq 游标切片），归档行带 archived。 */
  readonly readSessionEvents: (
    sessionId: string,
    options: { readonly beforeSeq?: number; readonly limit: number }
  ) => readonly ArchiveTaggedSessionEventView[];
  /** 归档报告（null = 这条会话没碰过归档）。 */
  readonly readSessionEventArchive: (sessionId: string) => SessionEventArchiveReport | null;
}

/**
 * **双轨派生写入口**（方案双轨 · task_1797187170991_66）——
 * core 编组任务写入面的**窄口**：只有 `dualTrackMission` 一个方法。
 *
 * why 窄口：工具面只该看见它要用的那一件事。写入语义、原子性（任一子任务建不出来就整体回滚）、
 * 单位占用纪律与 Notice 口径全在 core 的 manager 里 —— 工具层只做入参形状校验与错误码翻译。
 */
export type DualTrackMissionWriter = Pick<MissionManager, 'dualTrackMission'>;

/**
 * **返修重开写入口**（@since task_1797384993509_29 · stratix_mission_reopen）——
 * core 编组任务写入面的**窄口**：只有 `reopenMission` 一个方法（awaiting_review → running 的
 * 返修回路）。相位守门、automatic-reassign-limit 的人工评审放行（release-manual-review）、
 * 检查点与 Notice 口径全在 core 的 manager 里 —— 工具层只做入参形状校验、显式拒绝翻译与留痕，
 * 不自己判相位。
 *
 * why 不经 HudCommand 总线：总线没有 mission.reopen 命令（core 只在 task.assign 之后自动拉回），
 *   新增一条总线命令要改 core 契约文件（src/core/types.ts 的 HudCommand 联合类型）+ runtime 接线，
 *   超出本单写范围 —— 与双轨同一先例：走 `host.missionWriter` 窄口端口（生产实现由
 *   createCoreMcpHost 用同一份 store 构造的 manager 组装，天然含 reopenMission）。
 *   缺省 = 不挂端口 ⇒ 工具如实报 internal_error，绝不「自己在 MCP 层写状态」。
 */
export type MissionReopener = Pick<MissionManager, 'reopenMission'>;

/**
 * **角色任务写面窄口**（@since task_1797772843838_10 · 拒收路径落地）—— core 的 task manager
 * 窄口（只有 `proxyRejectTask` 一个方法：completed 交付的代位拒收落点）。
 *
 * why 需要它：代位拒收的任务面落点是「completed 照实落 failed」—— 但 `task.fail` **不是**
 * HudCommand（命令对等账本 command-parity-ledger.ts 里没有这一条：失败只能由执行环程序化上报），
 * 工具面没有现成的派发口。与双轨同一先例：走窄口端口（生产实现由 createCoreMcpHost
 * 用同一份 store 构造的 task manager 组装；`createTaskManager` 是纯构造 —— 无 IO 无订阅
 * 无副作用，见 main-entry.ts 的既有断言），`proxyRejectTask` 的状态机裁决 / task.failed 事件 /
 * warn Notice 全在 core 的 manager 里 —— 工具层不自己写状态。
 * 缺省 = 不挂端口 ⇒ 工具如实报 internal_error（stdio 等无运行时宿主），绝不「在 MCP 层改状态」。
 *
 * @since task_1798458602204_9（S3 T1 组 3）：窄口加 `reopenTask`（failed / cancelled → queued 原位复活）——
 *   与 proxyRejectTask 同为「终态开口」，相位裁决同样只在 core 的 manager；工具层只投理由与重开方。
 */
export type TaskTerminalWriter = Pick<
  import('../../core/task').TaskManager,
  'proxyRejectTask' | 'reopenTask'
>;

/**
 * **交付血统重评口**（@since mission_1797347877314_48 · R3）—— core 的 mission manager 窄口
 * （只有 `reevaluateDeliveryLineage` 一个方法）。
 *
 * why 窄口：判定口径（四道门 + 一次受控推进）、留痕与节流全在 core 的 manager 里 ——
 *   工具层只负责「在哪个时机问一次」与把结果如实说出来，不自己判血统。
 *
 * 语义：待复核态里「唯一未过检查点是交付不在 master 血统」的编组任务，重新跑一遍血统探针；
 *   已并回 ⇒ 受控推进 awaiting_review → done（等价一次 stratix_mission_complete：
 *   同一条相位机、同一道需求门、同一道血统门 —— 门禁不被绕过）。
 */
/**
 * 交付血统重评口：读面上两类惰性判定共用一个端口（落点都是 service 进程持有的 core mission manager）——
 * `reevaluateDeliveryLineage`（待复核 · R3）与 `reevaluateCancelledAdoption`（收编转正 · @since task_1798573317412_3）。
 * why 第二个方法可选：老宿主 / 测试夹具只挂第一口也要能过类型（缺省 = 收编转正整路缺席，行为与此前逐字一致）。
 */
export type MissionLineageReevaluator = Pick<MissionManager, 'reevaluateDeliveryLineage'>
  & Partial<Pick<MissionManager, 'reevaluateCancelledAdoption'>>;

/**
 * **聚合放行结算口**（@since task_1797656063636_3）—— core 的 mission manager 窄口
 * （只有 `settleMission` 一个方法）。
 *
 * why 窄口：聚合门的判定（`evaluateParentMissionCompletionWithSettlementRuling`）、
 *   相位机裁决（`settle` 迁移只认 running）与幂等口径（已在 awaiting_review 直返不回退）
 *   全在 core 的 manager 里 —— 工具层只负责「在哪个时机替它按一次 settle」，不自己判聚合。
 *
 * 语义：decompose 拆出的无角色任务父单，聚合门全绿（allowed=true 且无挡门子单）时
 *   从 running 受控推进到 awaiting_review（与角色任务完成回报同一落点；关单仍只认
 *   显式 `stratix_mission_complete` —— 不改收口惯例的语义）。
 */
export type MissionAggregateSettler = Pick<MissionManager, 'settleMission'>;

/** JSON-RPC 2.0 的请求 id。缺省（无 id）= 通知，按协议不回响应。 */
export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: JsonRpcId;
  readonly method: string;
  readonly params?: unknown;
}

export interface JsonRpcSuccessResponse {
  readonly jsonrpc: '2.0';
  readonly id: JsonRpcId;
  readonly result: unknown;
}

export interface JsonRpcErrorResponse {
  readonly jsonrpc: '2.0';
  readonly id: JsonRpcId;
  readonly error: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

/**
 * JSON Schema 属性（子集：MCP 工具 inputSchema 用得上的一组关键字）。
 * why 只列这一组：schema 是**契约**，多写一个关键字就多一份将来要守的约定；
 * 需要的关键字不在表里时，先想清楚是不是该换表达（过滤器用对象 + 各自描述，不用万能参数）。
 */
export interface JsonSchemaProperty {
  readonly type?: string | readonly string[];
  readonly description?: string;
  /**
   * 取值词表。允许 null 的可枚举字段要把 `null` **写进 enum**（如 competence.*）：
   * schema 广播出去后，合规的客户端侧校验器按 JSON Schema 语义把 enum 当无条件约束，
   * enum 不含 null 就会拒掉服务端其实收的 null（wave-a 评审收修 A0-5）。
   */
  readonly enum?: readonly (string | null)[];
  readonly items?: JsonSchemaProperty;
  readonly properties?: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly maxItems?: number;
  /**
   * 取值形状（正则正文，ECMAScript 语法；锚定与否照写 —— 校验器按 `new RegExp(pattern)` 执行）。
   * 语义与 JSON Schema 相同：对整个字符串值做正则测试（等价 full-match 时自带 ^…$ 锚）。
   * 广播出去后合规的客户端校验器也会执行它 —— 这里写的必须是**运行期门已存在的**约束
   * （如实反映，不新增业务行为）。
   */
  readonly pattern?: string;
  /** 数组条数下限（v1.56 起：方案双轨的 tracks / sections 有条数下限；此前只有上限）。 */
  readonly minItems?: number;
  readonly default?: unknown;
}

export interface JsonSchemaObject {
  readonly type: string;
  readonly properties?: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly [key: string]: unknown;
}

/** 工具返回的内容块（第一期只用文本块 —— 见 docs/MCP-SPEC.md §0.3：只做 tools，不做 resources/prompts）。 */
export interface McpTextContent {
  readonly type: 'text';
  readonly text: string;
}

/**
 * 工具调用结果（MCP 约定的形状）。
 * isError = true 表示**业务失败**（信封 ok=false）；协议级/参数级失败走 JSON-RPC error，不带 isError
 * （docs/MCP-SPEC.md §2.0 返回信封约定）。
 */
export interface ToolCallResult {
  readonly content: readonly McpTextContent[];
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
}

/** 工具 handler 的签名：入参（已过 schema 校验的裸对象）+ 数据面端口 → 工具结果。 */
export type ToolHandler = (
  args: Readonly<Record<string, unknown>>,
  host: McpHost
) => Promise<ToolCallResult> | ToolCallResult;

/**
 * 工具注册项（docs/MCP-SPEC.md §4.1 ToolSpec）。
 * 新增工具 = 注册一条，不改既有工具。
 */
export interface ToolSpec {
  /** `stratix_<域>_<动词>_<资源>`，全局唯一，snake_case。 */
  readonly name: string;
  /** 域前缀（world / task / mission / chat / 无域）；仅用于分组与文档，不参与路由。 */
  readonly domain?: string;
  /** 动作词（受控词表，见 §4.2）。 */
  readonly verb?: string;
  /** 工具说明 —— 四要素齐备（何时用 / 何时不用 / 边界 / 错误），见附录 B。 */
  readonly description: string;
  /** 入参 schema（JSON Schema）。 */
  readonly inputSchema: JsonSchemaObject;
  /** 实现：把参数翻译成既有命令 / 服务调用，返回信封。 */
  readonly handler: ToolHandler;
  /** 本工具可能返回的错误码子集（必须 ⊆ 附录 A 总表）。 */
  readonly errors: readonly McpErrorCode[];
  /** 是否只读（只读工具可被客户端缓存、可并发调用）。 */
  readonly readOnly: boolean;
  /**
   * 参数契约一句话（可选，mission_1797294524849_7）：写给 argument 错误的调用方看的全量清单 ——
   * 必填参数、互斥约束、合法取值一次列全，不让派单方为一条例行纠偏试错三轮。
   *
   * why 放 ToolSpec 而不是各 handler 手拼：schema 门（assertToolInputMatchesSchema）抛的
   *   invalid_arguments 发生在 handler 之前（未知字段 / 必填缺失到不了 handler），handler
   *   自己无法给这类错误补 hint —— 契约必须挂在 spec 上、由统一校验出口拼装。
   * why 只拼进错误 hint、不进 tools/list 广播：广播面只收 name/description/inputSchema，
   *   这个字段是错误文案素材，不是接口形状；tools/list 的参数边界说明仍写 description。
   */
  readonly argumentContract?: string;
  /**
   * 逐参数的入参提示（可选，mission_1797351184284_76）：键 = 顶层参数名，值 = 该参数
   * 违约时追加到错误 hint 的补充说明（如 units 传了对象数组 ⇒ 补一句"须为
   * unit_character_ 前缀的战场单位 id，可用 stratix_registry 查"）。
   *
   * why 单独一档而不并进 argumentContract：argumentContract 是**整件工具**的参数清单
   *   （每次 invalid_arguments 都带全量清单）；本字段是**某个参数专属**的补充 ——
   *   只在违约路径落在该参数上时追加（units[0] 不是字符串 ⇒ 只补 units 那一句，
   *   title 缺失不捎上单位 id 的规矩）。
   * why 需要它：schema 门（assertToolInputMatchesSchema）抛的 invalid_arguments 发生在
   *   handler **之前**（形状不对的参数根本到不了 handler），handler 自己无法给这类错误
   *   补 hint —— 提示素材必须挂在 spec 上，由统一校验出口拼装。
   */
  readonly argumentHints?: Readonly<Record<string, string>>;
  /**
   * 工具清单里的排序位（= 工具在 tools/list 里的位次，如 world_snapshot = 1、registry = 9）。
   *
   * why 显式数据而不是「按注册顺序」：注册顺序是**作者视角**（谁在哪个文件里先写的），
   * 一旦有人调整 import 次序，客户端提示词缓存就会跟着抖 —— 而抖动对客户端是隐形的故障。
   * 把顺序写成工具自己的字段，它就与代码结构解耦了。
   *
   * 位次按**域聚拢**（mission 域的工具挨在一起）。它与规范文档的条目号（§2.x）**不逐一对应**：
   * 文档条目号按「只加不删」递增（新条目永远追加在末尾），清单位次按域聚拢 —— 两套编号各有各的职责。
   *
   * 缺省（不写）= 按 name 码位序排在有排序位的工具之后（registry.ts 的兜底口径），
   * 这样「只注册了几件工具」的场景（单测、第三方装配）依然拿到稳定顺序。
   */
  readonly order?: number;
}

/** MCP 错误码（附录 A 总表的机器可读子集，本批只用到其中一部分）。 */
export type McpErrorCode =
  | 'invalid_arguments'
  | 'unknown_character'
  /**
   * 角色在档，但不在当前活跃副本的世界态里（被整份替换换出；v1.22）。
   * why 与 unknown_character 分开：一个是「这个 id 没有」，一个是「它在，只是当前副本的世界态里
   *   没有它」—— 模型据此让界面切回它所在的副本，而不是换 id 重试或以为角色没了。
   *   失败信封带结构化 details（character_id / character_instance / active_instance）。
   */
  | 'character_not_in_active_instance'
  | 'character_unbound'
  | 'agent_not_installed'
  | 'character_offline'
  | 'chat_busy'
  | 'task_not_found'
  | 'task_not_cancellable'
  /**
   * 任务**不可追加指令**（stratix_task_steer，§2.44；mission_1797008960193_18 S3）。
   * why 单列一码而不并进 task_not_cancellable：那一码说的是「停不掉（已终态 / 挂着自循环）」，
   *   这一码说的是「这条任务现在不接追加指令」—— 拒因有六种（not_running / already_terminal /
   *   no_active_run / awaiting_approval / evaluation_active / already_steering），模型据此要
   *   分别去「等它开跑 / 等上一条追加指令被接手 / 换一个在跑的任务」，而不是笼统地重试。
   * 失败信封带 details（code = 拒因原文，reason = 服务给的原话）。
   */
  | 'task_not_steerable'
  | 'task_capacity_exceeded'
  | 'driver_not_active'
  | 'mission_not_found'
  | 'mission_capacity_exceeded'
  /**
   * 项目上下文文件（context.md）追加后会超过 2000 码点上限（stratix_context_append，§2.24）。
   * why 单列一码而不并进 invalid_arguments：模型据此去「先压缩再追加」，
   *   而不是把自己的文本改短一点再撞一次同样的墙。
   */
  | 'context_capacity_exceeded'
  /**
   * 编组任务已进终态（done / cancelled），该操作被拒。
   * why 单列一码而不并进 illegal_transition：两类拒绝要给人不同的说法 ——
   * 非法迁移是"这一步本来就不该做"，终态是"这件事已经收尾了"（core 的终态铁律：
   * 终态不改写历史）。合并成一个码，模型分不清该重试还是该换条任务。
   */
  | 'mission_terminal'
  | 'illegal_transition'
  /**
   * 会话 id 不存在（读会话面时给了一个库里没有的 id）。
   * why 单列一码：会话面是**读面**，它的"不存在"与任务 / 编组任务的"不存在"语义相同但
   *   载物不同 —— 模型据此去换一条会话（调 stratix_session_list 重列），而不是重试同一个 id。
   */
  | 'session_not_found'
  /**
   * 会话**种类**不支持该写操作（会话写面只认对话类会话 —— 见 tools/session.ts 的
   * INTERRUPTIBLE_SESSION_KINDS 与 docs/MCP-SPEC.md §2.12）。
   * why 与 session_not_found 分开：会话**存在**但这一类会话不能这么操作 ——
   * 模型据此去换一条可操作的会话（挑一条对话类会话），而不是以为会话没了再重列一遍。
   */
  | 'unsupported_kind'
  /**
   * 调度策略的**内容**不合规（stratix_dispatch_policy_set，§2.27）：引用了不存在的池、数字不是正数、
   * 多了未知字段……文案逐字段列出问题。
   * why 单列一码而不并进 invalid_arguments：invalid_arguments 是「参数形状不对」（过不了入参 schema），
   *   这一码是「形状对、内容不合规」—— 模型据此按字段改策略，而不是原样重发一次。
   * 不带 details：问题清单已经拼进文案（路径 + 说明），附录 A「带 details 的码」不用为此改口。
   */
  | 'dispatch_policy_invalid'
  /**
   * 标签不在受控词表里（调度代码化 A0）：任务或画像带了词表里没有的标签。
   * why 单列一码而不并进 invalid_arguments：模型据此去 stratix_label_define 先把标签加进词表
   *   （或改成已有的标签），而不是把自己的文本改短一点再撞一次同样的墙。失败信封带 details.unknown。
   */
  | 'unknown_label'
  /**
   * 能力登记表里没有这个 key（调度代码化 A0）：`<通道>+<模型>` 写错了，或这个 worker 还没登记。
   * why 单列一码：模型据此去重列登记表确认 key、或用 stratix_worker_profile_set 登记，而不是重试同一个 key。
   */
  | 'capability_not_found'
  /**
   * 画像上的 `pool` 不是调度策略里已定义的池名（wave-a 评审收修 A2-4；docs/MCP-SPEC.md §2.30 / 附录 A）。
   * why 单列一码而不并进 invalid_arguments：模型据此去 stratix_dispatch_policy_get 看现有池、
   *   或先 stratix_dispatch_policy_set 定义池，而不是反复换着拼写重试。失败信封带 details.pool。
   */
  | 'unknown_pool'
  /**
   * 拉取式认领的四个专用码（SAC A1，docs/MCP-SPEC.md §2.32 / 附录 A）。
   * why 分四码而不并成「认领失败」一码：四者要给模型**不同的下一步** ——
   *   no_claimable_task / claim_conflict 可重试（等一等、换下一条候选），
   *   wake_ticket_invalid / task_not_claimable 不可重试（票作废了、任务领不了）。
   *   失败信封带结构化 details（被排除的任务与原因 / 票面任务的逐条去向 / 下一条候选）。
   */
  | 'no_claimable_task'
  | 'claim_conflict'
  | 'wake_ticket_invalid'
  | 'task_not_claimable'
  /**
   * 拉取式结局的持有校验两码（SAC B04，docs/MCP-SPEC.md §2.34–§2.36 / 附录 A）。
   * why 分两码而不并成「不是你的任务」一码：task_not_held 是**归属**不对（不是 pull 任务 / 不在办 /
   *   在别的 worker 名下）—— 换哪条任务都不会变；claim_epoch_mismatch 是**租约过期后 epoch 已递增**
   *   —— 重新认领就能继续。模型据此分清「换一条」和「重新领这一条」。失败信封带 details。
   */
  | 'task_not_held'
  | 'claim_epoch_mismatch'
  /**
   * 回执唯一绑定被破坏（SAC FIX5 · R4-01，docs/MCP-SPEC.md §2.32 / 附录 A）：唤醒票绑定了任务 A，
   * 这次认领却要回任务 B 的回执 —— 认领没提交、票没消费。why 单列一码：worker 据此知道**错在票侧**
   * （票是编排方签的），该做的是向编排方报告换票，而不是换条任务硬干、也不是拿同一张票反复重试。
   */
  | 'wake_receipt_mismatch'
  /**
   * goal 爬山循环的三码（SAC E15，docs/MCP-SPEC.md §2.38–§2.40 / 附录 A）。
   * why 分三码而不并成一个「goal 失败」：三者要给模型**不同的下一步** ——
   *   goal_not_found 是这条任务没有 goal（先 stratix goal set 挂载 / 换一条）；
   *   goal_not_climbing 是 goal 已终态（converged / stalled / aborted，读 phase 照实回报，别再推进）；
   *   goal_evidence_unreadable 是证据文件读不了（换一份有效证据重试）。失败信封带 details.ref。
   */
  | 'goal_not_found'
  | 'goal_not_climbing'
  | 'goal_evidence_unreadable'
  /**
   * program 级 goal 编组的三码（SAC W4，docs/MCP-SPEC.md §2.41–§2.43 / 附录 A）。
   * why 分三码而不并成一个「program 失败」：三者要给模型**不同的下一步** ——
   *   program_not_found 是这个 id 没有（先 stratix_program_create 建档 / 换一个）；
   *   program_not_climbing 是 program 已终态或不可推进（读 details.phase 照实回报，别再聚合）；
   *   program_evidence_unreadable 是人审证据文件读不了（换一份有效证据重试）。失败信封带 details。
   */
  | 'program_not_found'
  | 'program_not_climbing'
  | 'program_evidence_unreadable'
  /**
   * 有序管线两码（@since task_1798220727984_47 · mission_1798216997307_33）——
   * 排在 program 三码之后、dualtrack_rejected 之前（不碰 fanout_blocked 紧贴 internal_error
   * 的既有段序契约，照 dualtrack_rejected 的插入位置先例）。
   */
  | 'pipeline_not_found'
  | 'pipeline_rejected'
  /**
   * 扇出闸拦截（SAC W1 · PLATFORM-DESIGN §3.4）：带 parent 的任务入队时，任务树深度或
   * 每层活跃并发超上限，入队被拒。
   * why 单列一码而不并进 task_capacity_exceeded：容量是「副本里任务条数到顶」（等一等就能入），
   *   这一码是「树上这个位置不允许再挂」（等不掉 —— 得砍枝或提额）—— 模型据此去砍掉
   *   父任务下的枝或调 stratix_dispatch_policy_set 提高上限，而不是原样重试。
   * 失败信封带 details（mission_id / reason / limit / depth_of_parent / active_siblings）。
   */
  | 'fanout_blocked'
  /**
   * **双轨操作被拒**（方案双轨 · task_1797187170991_66；§2.56 派生 / §2.57 合成）：
   * 派生时 = 轨道计划不合法（轨道数越界 / 标签重复 / 角色不在册 / **agentKind 撞车** /
   *   共享 brief 四段不全 / 父任务已收尾或已是双轨）；合成时 = 这条编组任务不是双轨，
   *   或还有轨道没收尾。
   *
   * why 单列一码而不并进 invalid_arguments：入参形状对 ≠ 语义上能双轨 ——
   *   「两条轨道用了同一个模型族」「轨道还没跑完就急着合成」都不是改参数能解决的，
   *   模型据此去换角色或等轨道收尾，而不是原样重试。
   * 失败信封带 details（reason = 拒因码 / issues = 逐条结构化事实）。
   */
  | 'dualtrack_rejected'
  /**
   * 自循环副驾确认的五码（v1.61 · `stratix_eval_confirm`，docs/MCP-SPEC.md §2.61 / 附录 A）。
   * why 分开而不是并成一个「确认失败」：五者要给模型**不同的下一步** ——
   *   eval_loop_not_found = 这个任务根本没有自循环（换一条任务）；
   *   eval_loop_not_confirmable = 自循环停在了别的相位（读 details.status 再决定要不要确认）；
   *   eval_self_approval_forbidden = 实现者本人要确认自己的自循环（换一位副驾来确认）；
   *   eval_decision_conflict = 并发确认在途（等一等再确认，可重试）；
   *   eval_decision_rejected = 服务层按同一套校验拒了这次裁决（确认点不匹配 / 摘要空 /
   *     预算耗尽 / 批准绑定失效 —— 读 details.reason 改）。
   * 失败信封带 details（status / reason / implementer_id / commit 对）。
   */
  | 'eval_loop_not_found'
  | 'eval_loop_not_confirmable'
  | 'eval_self_approval_forbidden'
  | 'eval_decision_conflict'
  | 'eval_decision_rejected'
  /**
   * 写面工具缺调用方身份 / 身份不在端点名单（mission_1798519797778_147 · caller-guard）。
   * why 单列一码而不并进 invalid_arguments：invalid_arguments 是「参数形状不对」（过不了
   *   schema 门），这一码是「调用方是谁没说清」（身份凭据层面）—— 模型据此去**带身份头重试**
   *   或找运维配 `STRATIX_MCP_CALLER`，而不是改参数原样重发。只在 server.ts 的 tools/call
   *   入口由 caller guard 抛出（配置了名单的部署才有这道门），不是任何工具自己声明的码。
   *
   * 声明的先后与 envelope.ts 的 MCP_ERROR_CATALOG 同序：插在 eval_decision_rejected 之后、
   *   持有校验段（task_not_held）之前 —— 不贴 internal_error，不动 task_scope_violation 收尾。
   */
  | 'write_caller_required'
  | 'internal_error'
  /**
   * 中央 scope guard 拒绝（SAC A3 · DESIGN §10）：带作用域令牌的调用越出了它绑定的那一个任务 ——
   * 工具不在白名单 / task_id 与令牌不符 / 令牌过期或已吊销。文案说清是哪一条不满足。
   * 只在 server.ts 的 tools/call 入口由 guard 抛出，不是任何工具自己声明的码。
   *
   * 声明的先后与 envelope.ts 的 MCP_ERROR_CATALOG 同序（SAC 批次集成 wave-a）：其它切片新加的码
   * 一律排在 internal_error 之前，task_scope_violation 紧跟其后、排在末尾（registry.test.ts 钉住了这两点）。
   */
  | 'task_scope_violation';

/**
 * 一轮角色对话的结果（app 层 chat-service 的对外投影 —— MCP 只读这个形状，不认识抽屉）。
 *
 * why 收敛成一个形状：对话的真实执行方是**持有 chat-service 的那个进程**（渲染进程：
 * 抽屉 DOM + per-character 忙碌锁都在那儿）。MCP 侧只认「一轮跑完的结果」，
 * 不关心它跑在渲染进程还是别的进程 —— 这让工具语义与进程拓扑解耦。
 */
export interface ChatRoundOutcome {
  /**
   * 本轮终态。
   * - completed：拿到回复；
   * - failed / timeout / aborted：这一轮以失败收束（回复正文里带原因）。
   *
   * why 不是错误信封：轮次本身**已被受理并跑完**，失败是轮次的结果而不是调用失败
   * （附录 A 的错误码总表里没有「这一轮失败了」这一档，硬塞会凭空造码）。
   */
  readonly status: 'completed' | 'failed' | 'timeout' | 'aborted';
  /** 回复正文（空串 = 本轮没有文本输出）。 */
  readonly reply: string;
  /** 会话 id（尚未建立会话时为 null）。 */
  readonly sessionId: string | null;
  /** 本轮耗时（毫秒）。 */
  readonly durationMs: number;
  /** 消息 id（宿主提供时回显；拿不到为 null —— 不编造）。 */
  readonly messageId: string | null;
}

/**
 * 参考图（referenceFiles）派单前校验的结果。
 *
 * @since mission_1796617749404_46（S1）
 * - `ok: true` → `resolved` 是归一后的绝对路径（realpath 之后），逐条对得上入参顺序；
 * - `ok: false` → `reason` 是一句人话原因（哪一条、为什么不合法），由工具层原样透出。
 *
 * why 不用「抛错」形状：校验失败是**入参不合法**（invalid_arguments），不是宿主故障 ——
 *   工具层要把它翻译成一条可读的拒收理由，而不是把它当成 internal_error 冒泡。
 */
export type TaskReferenceFileProbeResult =
  | { readonly ok: true; readonly resolved: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/**
 * 参考图校验端口（mission_1796617749404_46 S1）。
 *
 * why 是端口而不是工具直接开文件：MCP 工具层**不做文件系统 IO**（src/stratix-gateway/mcp/tools/
 *   下零 fs import —— 协议层不认识文件），且允许目录挂在宿主管的 dataDir 下（stdio 等宿主没有 dataDir）。
 *   node 实现见 src/app/services/task-reference-files-node.ts（组合根注入，见 src/stratix-gateway/index.ts）。
 *
 * 契约：`probe` 只**校验**，零副作用（不建单、不派活、不落盘）；任一条不合法就整批拒
 *   （部分通过 = 调用方以为图都带上了）。归一后的路径由工具层带进 core 命令。
 *
 * 缺省（宿主没接这个端口）= 本进程无法校验参考图 —— 工具如实拒收（invalid_arguments），
 *   绝不「不校验就放行」（那等于把任意路径原样递给执行侧）。
 */
export interface TaskReferenceFileProbe {
  readonly probe: (files: readonly string[]) => TaskReferenceFileProbeResult;
}

/**
 * 分支可用性探针的结果（@since task_1797096446632_29）—— 派单受理前的前置校验用。
 *
 * why 带这么多字段：拒收时要把**为什么**拒说清楚（分支被谁占着 / 只是分支名被占了），
 *   派单方据此决定「换个分支名」还是「先回收占用」。
 */
export interface McpBranchAvailability {
  readonly branch: string;
  /**
   * 可用 = 可以受理这条派单。
   *
   * R2 判据（@since task_1797100435829_3）：**分支不存在才可用** —— 分支已存在一律不可用
   * （与创建行为一致：创建永远 `git worktree add -b <分支> <新路径>`，从不复用既有分支）。
   */
  readonly available: boolean;
  /** 分支在仓库里已存在。 */
  readonly exists: boolean;
  /**
   * 信息位：该分支上是否挂着**无归属**的活工作区（可回收重建的迹象）。
   *
   * why 不再决定 available（R2）：旧口径「有可复用工作区就放行」是虚构判据 ——
   *   真机事故 2026-12-13 02:1x：放行 ⇒ 创建相位 `git worktree add -b` 秒败 ⇒ 任务落 failed。
   */
  readonly reusable: boolean;
  /** 占用该分支的任务 id（登记处里**任何 state** 的那条；没有就 null）。 */
  readonly occupiedByTaskId: string | null;
  /** 人话原因（available=false 时给派单方看）。 */
  readonly reason: string | null;
}

/**
 * 续 WIP 基点解析的判因（穷举词表 · @since task_1797841741629_8）。
 *
 * why 是穷举词表而不是自由字符串：工具层要按判因决定「以它为基点」还是
 *   「拒收并指路（改用 base-ref）」，判据散在字符串里最容易漂。
 */
export type WipBaseReasonCode =
  /** 解析成功：拿到 WIP 快照提交。 */
  | 'resolved'
  /** 登记处里没有该任务的工作区条目。 */
  | 'task_not_found'
  /** 该任务没有 WIP 快照提交（没落终态 / 零改动 / 收尾提交是 worker 自己的提交）。 */
  | 'no_wip_commit'
  /** WIP 提交在当前派单根里解析不出（换了检出 / 对象已被回收）。 */
  | 'wip_commit_unreachable'
  /** 登记处读不出来（判不了）。 */
  | 'registry_unreadable';

/**
 * 续 WIP 基点解析的一次结果（@since task_1797841741629_8）。
 *
 * `wipCommit` = 可以拿来当新任务基点的**登记处 WIP 快照提交**；
 *   null = 没有可续的基点（工具层据此拒收并指路改用 base-ref）。
 */
export interface McpWipBase {
  /** true = 判出来了（wipCommit 仍可能是 null = 判出来确实没有）；false = 判不了（看 reason）。 */
  readonly available: boolean;
  /** 解析出的 WIP 快照提交（没有可续基点时为 null）。 */
  readonly wipCommit: string | null;
  /** 判因（穷举词表）。 */
  readonly reasonCode: WipBaseReasonCode;
  /** 人话原因（给派单方看；解析成功为 null）。 */
  readonly reason: string | null;
  /** 源任务号（被续接的那一条）。 */
  readonly sourceTaskId: string;
  /**
   * **被续任务那条工作区实际物化在哪个仓根**（@since task_1798740693928_4）——
   *   事实源 = 工作区登记条目的 `sourceRoot`（就是 `git worktree add` 当初用的那个仓）。
   *   null = 登记条目没带仓根（老条目 / 判不了）。
   *
   *   why 要它：可达性判定必须在**那条工作区自己的仓**里问 ——
   *   「这个提交在本进程当前活跃实例的仓里解析不出」不等于「它不可达」
   *   （真机 task_1798636927069_4 → task_1798646299638_4：world 的 WIP 在 world 仓里可达，
   *   当时问的是 server 仓 ⇒ 误报 wip_commit_unreachable）。
   *   派单面拿它与**本单的目标检出**比对 ⇒ 跨仓 WIP 零副作用拒收（可审计）。
   */
  readonly sourceRoot?: string | null;
}

/**
 * 续 WIP 基点解析口的端口形状（@since task_1797841741629_8）——
 * `host.wipBase` 的类型；生产实现见 stratix-gateway/service/wip-base.ts。
 */
export interface WipBaseProbe {
  readonly resolve: (input: { readonly taskId: string }) => Promise<McpWipBase>;
}

/**
 * 续 WIP 触点枚举探针的一次结果（@since task_1797257833770_50）。
 *
 * `touched` = 同一 baseCommit 上探到的全部触点文件（路径已排序去重）；
 * `sources` = 每个触点来自哪一路（`branch:<名>` / `worktree:<任务目录名>`），排障用。
 */
export interface McpWipTouchedFiles {
  /** true = 探到了（files 是真实结论，可能为空 = 真没有 WIP）；false = 判不了（看 reason）。 */
  readonly available: boolean;
  /** 人话原因（available=false 时给派单方看；探到了为 null）。 */
  readonly reason: string | null;
  /** 解析后的基点 commit（判不了为 null）。 */
  readonly baseCommit: string | null;
  /** 请求里的分支名（给了才带）。 */
  readonly branch?: string;
  /** 触点文件清单（repo-relative，排序去重；封顶 500，超出截断）。 */
  readonly touched: readonly string[];
  /**
   * 探到的 untracked 文件清单（@since task_1797257833770_50 R1）—— 只枚举、**不进预检裁决**：
   *   G2 的写范围裁决域是已跟踪改动（untracked 走豁免登记），把它们算进 foreign 会误杀
   *   合法交付形态；这里如实带出供派单方自查（放行单的证据链同理）。
   */
  readonly untracked: readonly string[];
  /** 触点数超过封顶被截断（差集结论仍有效，只是清单不全）。 */
  readonly truncated: boolean;
  /** 触点来源（`branch:<名>` / `worktree:<任务目录名>`；判不了为空）。 */
  readonly sources: readonly string[];
  /**
   * 因「该交付已被废弃」而**跳过**的登记处工作区条数（@since task_1797304699299_13）——
   *   跳过的那些工作区压着的改动不进 touched（续 WIP 预检不再把它们算成越界触点）。
   * 缺省 = 0（没给废弃集合 / 没有工作区被跳过）。
   */
  readonly discardedSkipped?: number;
}

/**
 * 续 WIP 触点枚举探针的端口形状（@since task_1797257833770_50）——
 * `host.wipTouchedFiles` 的类型；生产实现见 stratix-gateway/service/wip-touched-files.ts。
 */
export interface WipTouchedFilesProbe {
  readonly probe: (input: {
    readonly baseRef: string;
    readonly branch?: string;
    readonly characterId?: string;
    /**
     * **已废弃交付的任务号集合**（@since task_1797304699299_13）—— 这些任务在登记处留下的
     *   工作区**不再枚举**：它们压着的改动是「已经宣告废弃的交付」的遗留物，
     *   不该继续当成本单同 base 的越界触点（续 WIP 预检据此跳过）。
     *
     * why 由调用方给而不是探针自己读：探针是**只读**的（不改任何状态），
     *   「谁被废弃了」是**治理决定**（账本在 dataDir，由受控标记口写）——
     *   探针自己偷偷读账本会把「判定」塞进「枚举」，口径就散在两处了。
     * 缺省 = 不跳过（既有语义逐字不变）。
     */
    readonly discardedTaskIds?: readonly string[];
  }) => Promise<McpWipTouchedFiles>;
}

/**
 * 交付提交态守卫的放行 / 拒付原因（@since task_1797555065214_35）。
 *
 * why 是一份**穷举**的词表而不是自由字符串：调用方（工具层）要按原因决定
 * 「放行」还是「拒付」，判据散在字符串里最容易漂 —— 这里把口径钉成五个值。
 */
export type DeliveryCommitGateReason =
  /** 有新提交（HEAD != 登记基点）⇒ 放行。 */
  | 'committed'
  /** 调用方显式豁免（合同带 allowEmptyDelivery）⇒ 放行。 */
  | 'exempted'
  /** 工作区干净（零改动）⇒ 放行（zero_change 门禁自己判，本守卫不重复管）。 */
  | 'clean_workspace'
  /** 判不了（工作区不在 / 不是 git 仓 / 读不出基点）⇒ 放行并留原因（不猜）。 */
  | 'probe_unavailable'
  /** 工作区压着未提交改动且没有新增 commit ⇒ **拒付**（除非带豁免）。 */
  | 'uncommitted_workspace';

/**
 * 交付提交态守卫的判定回执（@since task_1797555065214_35）——
 * `host.deliveryCommitGate` 的类型；生产实现见
 * stratix-gateway/service/delivery-commit-gate.ts。
 *
 * why message / hint 分开：message 说**发生了什么**（人看），hint 说**怎么正确交付**
 * （机器照着做）。工具层拿 ok=false 时把两者原样拼进 MCP 失败信封。
 */
export interface DeliveryCommitGateVerdict {
  /** true = 放行；false = 拒绝收付（工具层据此抛 illegal_transition）。 */
  readonly ok: boolean;
  /** 判定原因（穷举词表）。 */
  readonly reason: DeliveryCommitGateReason;
  /** 拒付时的人话说明；放行时为 null。 */
  readonly message: string | null;
  /** 拒付时的「如何正确交付」指引；放行时为 null。 */
  readonly hint: string | null;
  /** 工作区 HEAD（判不了为 null）。 */
  readonly headCommit: string | null;
  /** 登记基点（判不了为 null）。 */
  readonly baseCommit: string | null;
  /** 未提交改动的文件清单（封顶，超出截断）。 */
  readonly dirtyPaths: readonly string[];
}

/**
 * 交付提交态守卫的端口形状（@since task_1797555065214_35）——
 * `host.deliveryCommitGate` 的类型；生产实现见
 * stratix-gateway/service/delivery-commit-gate.ts。
 *
 * why 是**可选端口**：没挂这个键的宿主（stdio 等）行为逐字不变 ——
 * 守卫不是链路的必要条件，它是把「没提交就交付」这类事故挡在入口的一道闸。
 */
export type DeliveryCommitGateProbe = (
  input: { readonly taskId: string },
) => Promise<DeliveryCommitGateVerdict>;

/**
 * 附加可写仓（`workspace.extra_rw_paths`）的**改动审计**结论（@since task_1797886639168_12 · m4）——
 * `host.extraRepoAudit` 的类型；生产实现见
 * stratix-gateway/service/extra-repo-audit.ts。
 *
 * 背景（2026-12-22 探针 task_1797884483745_5 实证）：附加仓在 worker 沙箱里真可写，
 *   但交付信封完全看不见它（`changes: []`、`workspace.diff` 空）⇒ 素材类任务合法改世界仓
 *   就会**交付失明**（素材丢了没人知道），乱改则**越界失察**。
 *
 * 口径：
 *   - `declared=false` ⇒ 该任务没声明附加仓 ⇒ 整个审计**缺席**（不改任何形状）；
 *   - `status='unknown'` ⇒ 全都**判不了**（探针坏掉 / 仓不在）⇒ **不判越界**（判不了 ≠ 判没了）；
 *   - `status='failed'` ⇒ 改动落在合同声明之外（越界）。
 */
export interface ExtraRepoAuditOutcome {
  /** 是否判出了结论（false = 全都判不了；此时不判越界、不判失败）。 */
  readonly ok: boolean;
  /** 该任务是否声明了附加仓（没声明 ⇒ 整个审计缺席，形状不变）。 */
  readonly declared: boolean;
  /** 结论：passed（无越界）/ failed（有越界）/ unknown（判不了）。 */
  readonly status: 'passed' | 'failed' | 'unknown';
  /** 审计本体（判不出来时为 null）。 */
  readonly audit: ExtraRepoAudit | null;
  /** 审计留痕的落点（没落盘时为 null）。 */
  readonly auditPath: string | null;
  /** 人话摘要。 */
  readonly summary: string;
}

/**
 * 附加可写仓的**改动审计**端口形状（@since task_1797886639168_12 · m4）——
 * `host.extraRepoAudit` 的类型；生产实现见
 * stratix-gateway/service/extra-repo-audit.ts。
 *
 * 契约：
 *   - **只读** git（rev-parse / status / diff）+ 只写自家审计留痕；
 *   - **fail-open**：判不出来 ⇒ status='unknown'，不判越界、不判失败；
 *   - **零改动如实记零**：没有改动也落审计（各仓 0 条明细）。
 */
export type ExtraRepoAuditProbe = (
  input: { readonly taskId: string },
) => Promise<ExtraRepoAuditOutcome>;

/**
 * 附加可写仓的**基线采集**端口形状（@since task_1797886639168_12 · m4）——
 * `host.extraRepoBaseline` 的类型；生产实现见
 * stratix-gateway/service/extra-repo-audit.ts。
 *
 * why 派单时要采基线：附加仓是**共享检出**（world 仓本来就挂着老脏文件）——
 *   交付时才知道的脏文件分不清是本单留下的还是别人的；只有派单时的快照能当归属的分界线。
 *
 * 契约：
 *   - **只读** git（rev-parse / status）+ 只写自家 sidecar（**不是**证据目录 ——
 *     证据目录非空会让回收器误判「证据已落盘」，基线不是交付证据）；
 *   - 判不出来 ⇒ 该仓基线记 headCommit=null（后续差量据此判「提交面判不了」⇒ 不判越界）。
 */
export type ExtraRepoBaselineCapture = (input: {
  readonly taskId: string;
  readonly repos: readonly string[];
  readonly declarations?: readonly ExtraRepoScopeDeclaration[];
}) => Promise<void>;

// ============================================================================
// 凭据预置（@since task_1798201285815_37 · mission_1798090688666_26）
// ============================================================================

/**
 * 凭据源 —— 合同里只允许出现**引用**（从哪拿），值永不进合同。
 *
 * 两种形状（SPEC：「SecretRef 解析或主机路径」）：
 *   - 字符串 = 主机绝对路径（文件或目录）；
 *   - `{kind:'file', path}` = SecretRef 的 file 形状（**只指向路径**；env / exec / store
 *     三种 kind 不指向路径 ⇒ 派单面拒收，理由见 parseTaskCredentialPresets）。
 */
export type TaskCredentialSource = string | { readonly kind: 'file'; readonly path: string };

/**
 * 凭据预置条目 —— 合同里只允许出现**引用**（从哪拿 / 放哪），**值永不进合同**。
 *
 * why 值不进合同（红线）：合同文本会进任务记录、进 worker 的 prompt、进日志与战报 ——
 *   凭据值一旦落进这些面，撤销成本从「换一个文件」变成「轮换密钥」。
 *   实证（2026-12-24 task_1798089642906_4，可灵 I2I 单）：SPEC 里写
 *   「cp -a ~/.kling/. .kling-home/」之后，worker 的执行守则禁止用 shell 读/复制敏感凭据
 *   ⇒ 开工 3 分钟即 blocking question —— 派单面得替 worker 把凭据**备好**，而不是让 worker 去拿。
 *
 * 口径：
 *   - `source` = 凭据源**路径**（主机绝对路径；文件或目录）—— 网关侧复制，worker 不碰；
 *   - `dest` = 任务 worktree 内的**相对路径**（禁绝对路径 / `..` / `.git` 段 ⇒ 逃不出 worktree）；
 *   - 除 `source` / `dest` 外的键一律拒收（`value` / `secret` / `content` …）——
 *     值只走文件系统，不走合同文本。
 */
export interface TaskCredentialPreset {
  /** 凭据源（主机绝对路径，或 file 型的 SecretRef 引用）。值本身永不进合同。 */
  readonly source: TaskCredentialSource;
  /** 目标相对路径（任务 worktree 内；禁绝对路径 / `..` / `.git` 段）。 */
  readonly dest: string;
}

/** 合同面读凭据预置清单的结论（缺省 = 不预置 ⇒ 零行为差异）。 */
export type TaskCredentialPresetParseResult =
  | { readonly ok: true; readonly presets: readonly TaskCredentialPreset[] }
  | { readonly ok: false; readonly error: string };

/** 凭据预置条目数上限（合同规模有界：与 allowedPaths 的量级同口径）。 */
export const MAX_TASK_CREDENTIAL_PRESETS = 16;

/** 凭据预置条目只允许这两个键 —— 值键一律拒收（值不进合同）。 */
const CREDENTIAL_PRESET_ALLOWED_KEYS: ReadonlySet<string> = new Set(['source', 'dest']);

/** dest 禁用的段（`..` 逃出 worktree；`.git` 篡改 git 元数据）。 */
const CREDENTIAL_PRESET_FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set(['..', '.git']);

/**
 * 归一凭据源（主机路径 或 file 型 SecretRef）。
 *
 * why 只收这两种：预置要**复制一份文件/目录树**进 worktree ⇒ 源必须是路径。
 *   SecretRef 的 `env`（环境变量名）/ `exec`（命令）/ `store`（存储键）都不指向路径 ——
 *   派单面给出这三种形状时**零副作用拒收**（不猜、不落回退），理由写进错误文案。
 */
function normalizeCredentialSource(
  raw: unknown,
): { ok: true; value: TaskCredentialSource } | { ok: false; error: string } {
  if (typeof raw === 'string') {
    if (raw.trim().length === 0) return { ok: false, error: 'source 必须是非空字符串' };
    if (!raw.startsWith('/')) return { ok: false, error: 'source 必须是主机绝对路径' };
    return { ok: true, value: raw };
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (record.kind === 'file') {
      const path = record.path;
      if (typeof path !== 'string' || path.trim().length === 0) {
        return { ok: false, error: 'source 的 file 形状必须带非空 path' };
      }
      if (!path.startsWith('/')) return { ok: false, error: 'source 的 file 形状必须带主机绝对路径' };
      return { ok: true, value: { kind: 'file', path } };
    }
    return {
      ok: false,
      error: 'source 只支持主机绝对路径或 file 型 SecretRef（env / exec / store 不指向路径）',
    };
  }
  return { ok: false, error: 'source 必须是主机绝对路径或 file 型 SecretRef' };
}

/**
 * 读并校验派单合同里的凭据预置清单（`workspace.credentials`）。
 *
 * why 校验落在合同面：**零副作用拒收** —— 形状不对就在建单之前拒掉，
 *   等到 worker 在沙箱里撞「凭据没备好」才暴露，代价是整轮白跑。
 *
 * 口径：
 *   - 缺省 / `null` ⇒ 不预置（返回空清单 ⇒ 网关侧一个字节都不动）；
 *   - 每项只允许 `source`（主机绝对路径）+ `dest`（worktree 内相对路径）；
 *   - 别的键 ⇒ 拒收（**值不进合同**这条红线在这里被机器执行，而不是靠人记）。
 */
export function parseTaskCredentialPresets(raw: unknown): TaskCredentialPresetParseResult {
  if (raw === undefined || raw === null) return { ok: true, presets: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, error: '凭据预置清单 workspace.credentials 必须是数组' };
  }
  if (raw.length > MAX_TASK_CREDENTIAL_PRESETS) {
    return { ok: false, error: `凭据预置清单超过 ${MAX_TASK_CREDENTIAL_PRESETS} 条上限` };
  }
  const presets: TaskCredentialPreset[] = [];
  for (const [index, item] of raw.entries()) {
    const at = `凭据预置清单第 ${index + 1} 项`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return { ok: false, error: `${at}必须是对象 {source, dest}` };
    }
    const record = item as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!CREDENTIAL_PRESET_ALLOWED_KEYS.has(key)) {
        return {
          ok: false,
          error: `${at}含未知键「${key}」（值不进合同：只允许 source / dest）`,
        };
      }
    }
    const source = record.source;
    const dest = record.dest;
    const sourceCheck = normalizeCredentialSource(source);
    if (!sourceCheck.ok) {
      return { ok: false, error: `${at}的 ${sourceCheck.error}` };
    }
    if (typeof dest !== 'string' || dest.trim().length === 0) {
      return { ok: false, error: `${at}的 dest 必须是非空字符串` };
    }
    if (dest.startsWith('/')) {
      return { ok: false, error: `${at}的 dest 必须是 worktree 内相对路径（禁绝对路径）` };
    }
    const segments = dest.split('/').filter((segment) => segment.length > 0 && segment !== '.');
    if (segments.length === 0) {
      return { ok: false, error: `${at}的 dest 不是有效相对路径` };
    }
    for (const segment of segments) {
      if (CREDENTIAL_PRESET_FORBIDDEN_SEGMENTS.has(segment)) {
        return { ok: false, error: `${at}的 dest 含禁用段「${segment}」（逃逸 / 篡改 git 元数据）` };
      }
    }
    presets.push({ source: sourceCheck.value, dest: segments.join('/') });
  }
  return { ok: true, presets };
}

// ============================================================================
// 环境产物排除（@since task_1798573079346_1 · mission_1798572022726_45）
// ============================================================================

/** 合同面读环境产物排除清单的结论（缺省 = 只用内置缺省清单）。 */
export type TaskEnvironmentExcludesParseResult =
  | { readonly ok: true; readonly excludes: readonly string[] }
  | { readonly ok: false; readonly error: string };

/** 合同追加的排除条目数上限（与凭据预置 / presetPaths 的量级同口径）。 */
export const MAX_TASK_ENVIRONMENT_EXCLUDES = 32;

/** 一条环境产物排除条目只允许这一个键 —— 表外键一律拒收（照 credential 范式）。 */
const ENVIRONMENT_EXCLUDE_ALLOWED_KEYS: ReadonlySet<string> = new Set(['pattern']);

/** 排除条目禁用的段（`..` 逃出 worktree；`.git` 篡改 git 元数据）。 */
const ENVIRONMENT_EXCLUDE_FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set(['..', '.git']);

/** 归一一条排除条目：必须是仓内相对路径，禁绝对路径 / 反斜杠 / 逃逸与 git 元数据段。 */
function normalizeEnvironmentExclude(
  raw: string,
  at: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const pattern = raw.trim();
  if (pattern.length === 0) return { ok: false, error: `${at}的 pattern 必须是非空字符串` };
  if (pattern.startsWith('/')) {
    return { ok: false, error: `${at}的 pattern 必须是 worktree 内相对路径（禁绝对路径）` };
  }
  if (pattern.includes('\\')) {
    return { ok: false, error: `${at}的 pattern 禁用反斜杠（POSIX 相对路径）` };
  }
  const segments = pattern.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.length === 0) return { ok: false, error: `${at}的 pattern 不是有效相对路径` };
  for (const segment of segments) {
    if (ENVIRONMENT_EXCLUDE_FORBIDDEN_SEGMENTS.has(segment)) {
      return { ok: false, error: `${at}的 pattern 含禁用段「${segment}」（逃逸 / 篡改 git 元数据）` };
    }
  }
  return { ok: true, value: segments.join('/') };
}

/**
 * 读并校验派单合同里的**环境产物排除追加清单**（`workspace.environment_excludes`）。
 *
 * why 校验落在合同面：与 parseTaskCredentialPresets 同一口径 —— **零副作用拒收**，
 *   形状不对就在建单之前拒掉，不让 worker 在沙箱里撞「合同键非法」才暴露。
 *
 * 口径：
 *   - 缺省 / `null` ⇒ 追加清单为空（网关只写内置缺省清单，行为零差异）；
 *   - 每项只允许 `pattern`（worktree 内相对路径；禁绝对路径 / `..` / `.git` 段 / 反斜杠）；
 *   - 别的键 ⇒ 拒收（照 credential 预置范式：合同键词表机器执行，不靠人记）；
 *   - 同名条目按合同面去重（解析面归一后的字面量重复只收一条）。
 */
export function parseTaskEnvironmentExcludes(raw: unknown): TaskEnvironmentExcludesParseResult {
  if (raw === undefined || raw === null) return { ok: true, excludes: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, error: '环境产物排除清单 workspace.environment_excludes 必须是数组' };
  }
  if (raw.length > MAX_TASK_ENVIRONMENT_EXCLUDES) {
    return { ok: false, error: `环境产物排除清单超过 ${MAX_TASK_ENVIRONMENT_EXCLUDES} 条上限` };
  }
  const excludes: string[] = [];
  for (const [index, item] of raw.entries()) {
    const at = `环境产物排除清单第 ${index + 1} 项`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return { ok: false, error: `${at}必须是对象 {pattern}` };
    }
    const record = item as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!ENVIRONMENT_EXCLUDE_ALLOWED_KEYS.has(key)) {
        return {
          ok: false,
          error: `${at}含未知键「${key}」（只允许 pattern）`,
        };
      }
    }
    const check = normalizeEnvironmentExclude(
      typeof record.pattern === 'string' ? record.pattern : '',
      at,
    );
    if (!check.ok) return check;
    if (!excludes.includes(check.value)) excludes.push(check.value);
  }
  return { ok: true, excludes };
}

/** Atlas 全局 MCP 的窄服务面；实现复用 HTTP/Atlas 已有的同一批服务实例。 */
export interface AtlasMcpHost {
  readonly projection: Pick<AtlasProjectionService, 'snapshot'>;
  dispatch(input: AtlasCopilotDispatchInput): Promise<AtlasCopilotStatusResult>;
  dispatchStatus(requestId: string): AtlasCopilotStatusResult | null;
  moveAgent(input: AtlasAgentMoveInput): Promise<AtlasAgentMoveResult>;
  startJointDebug(input: AtlasJointDebugStartInput): Promise<AtlasJointDebugState>;
  advanceJointDebug(orchestrationId: string): Promise<AtlasJointDebugState | null>;
  getJointDebug(orchestrationId: string): AtlasJointDebugState | null;
  listJointDebug(): readonly AtlasJointDebugMapEntry[];
  runIntegration(input: IntegrationPipelineInput): Promise<IntegrationPipelineReport>;
}

/**
 * 自循环裁决口（v1.61 · `stratix_eval_confirm` 的数据面端口）。
 *
 * why 只有两个方法：工具需要的只有「读这条任务的自循环现在什么状态」与
 * 「提交一次副驾裁决」—— 裁决本身（含判定、确认点匹配、headCommit 绑定、并发闸、预算闸）
 * 全在 service 侧，端口只透传，不在 MCP 层复刻一份。
 *
 * `decideForTask` 与 HTTP 确认口 `POST /api/tasks/:taskId/evaluation/confirmation`
 * 用的是**同一个 service 方法** ⇒ 两个入口的判定口径天然一致（不是两份实现凑巧一样）。
 */
export interface EvalOptimizeDecisionPort {
  /** 读：这条任务的自循环当前状态；没有 ⇒ null。 */
  readonly getForTask: (taskId: string) => EvalOptimizeLoopState | null;
  /** 写：提交一次副驾裁决；没有这条任务的自循环 ⇒ null（其余拒因由 service 抛）。 */
  readonly decideForTask: (
    taskId: string,
    decision: EvalOptimizeDriverDecision
  ) => Promise<EvalOptimizeLoopState | null>;
}

/**
 * 孤儿任务受控收尾的结构化结果（@since task_1797792082052_2 · mission_103 SPEC P1）。
 *
 * why 不用 `CharacterTask | null`：收尾要能区分**为什么没收成**
 *   （任务不存在 / 已经是终态 / 本进程没这条写面），null 装不下这几种失败面 ——
 *   与 `TaskStopOutcome` 同一设计口径。
 */
export type TaskOrphanSettleOutcome =
  | {
      readonly ok: true;
      readonly taskId: string;
      /** 收尾后的相位（恒为 `failed` —— 既有终态，不新增相位）。 */
      readonly status: TaskStatus;
      /** 收尾前的相位（恒为 `running` —— 收尾只对在跑的任务生效）。 */
      readonly previousStatus: TaskStatus;
      /** 失败原因（落 failed.output；首句带契约前缀 ⇒ 失败码可反查）。 */
      readonly reason: string;
    }
  | {
      readonly ok: false;
      /** not-found：任务不在状态里；not-running：已经不在跑（终态 / 排队）；no-write-port：本进程没这条收尾通道。 */
      readonly code: 'not-found' | 'not-running' | 'no-write-port';
      /** 被拒时的当前相位（not-found 时为 null）。 */
      readonly status: TaskStatus | null;
      /** 面向人的一句话（工具据此如实回，不编造）。 */
      readonly message: string;
    };

/**
 * 「把角色登记到指定副本」的入参（@since task_1798582816926_20 · 断点②）。
 *
 * why 单列一份（不直接复用 app 层的 spec 类型）：协议层只认**形状**，
 *   落库 / 镜像发布那些事在组合根那侧适配（工具层零 fs / 零 sqlite）。
 */
export interface CharacterInstanceRegistrationSpec {
  /** 目标副本 / 项目 id（须为已注册项目 id 或既有实例 id）。 */
  readonly instanceId: string;
  /** 角色人格局名。 */
  readonly name: string;
  /** 绑定的 CLI agent 种类。 */
  readonly agentKind: string;
  /** 人设提示词（缺省 = 空）。 */
  readonly persona?: string;
  /** 皮肤资源键（缺省 = 不绑定）。 */
  readonly skinId?: string;
  /** 角色级模型绑定（缺省 = 不绑定）。 */
  readonly model?: string;
}

/**
 * 登记结果（成功 / 失败；失败带稳定机器可读码）。
 *
 * why 失败也带码：工具层据此把「副本不存在」「重名」「库异常」分开说 ——
 *   混成一句「登记失败」会让调用方瞎试（重名要改名、副本不存在要先登记项目）。
 */
export type CharacterInstanceRegistrationOutcome =
  | { readonly ok: true; readonly character: CharacterView }
  | {
      readonly ok: false;
      readonly code:
        | 'invalid_arguments'
        | 'not_found'
        | 'duplicate'
        | 'capacity'
        | 'internal_error';
      readonly error: string;
      readonly hint?: string;
    };

/**
 * 数据面端口（MCP 侧对 core 总线与状态的**唯一**依赖面）。
 *
 * why 是端口而不是直接 import core/store：工具语义与「状态从哪来、命令往哪投」解耦，
 * 单测可注入隔离的 store / dispatcher；生产实现见 context.ts（core 总线 + core store）。
 * 四个方法对应四条既有通路，**不新增任何状态通道**（docs/MCP-SPEC.md §3.1）。
 */
export interface McpHost {
  /** 只读：当前世界态快照（WorldState 投影）。 */
  readonly getWorldState: () => WorldState;
  /**
   * 只读：**按副本**读世界态（@since task_1797315546311_14 · 路线 B）。
   *
   * why 是端口：`getWorldState` 给的是「store 当前装的那本副本」—— 界面一切副本 / 一退大厅，
   *   store 就整份替换（instance-loader 的 `replaceEntities`），驾驶面（MCP 工具只读 store 的那一侧）
   *   于是把别的副本的实体换没了（2026-12-07 真机事故：派单回 unknown_character）。
   *   owner 拍板的路线 B：驾驶面**按副本显式取数、缺省默认沙盒**（`wsp_sandbox`），
   *   界面切副本 / 退大厅不再影响驾驶面读数；界面投影语义不变。
   *
   * 缺省 = 宿主没有按副本取数的通路（夹具 / stdio 等）⇒ 不挂这个键 ⇒ 工具层回落到
   *   `getWorldState()`（行为逐字不变）。生产实现见 context.ts（app 层各副本实体镜像）。
   */
  readonly getWorldStateForInstance?: (instanceId: ProjectInstanceId) => WorldState;
  /**
   * 只读：**跨实例**的在办任务事实（@since task_1797322410195_8 · mission_1797235013353_49）——
   * 「同一池的多实例任务错峰」判据的数据源。
   *
   * why 是端口：世界态一次只装**一本副本**的实体（状态层纪律）⇒ 跨副本的账只能从
   *   持久层读（任务库里有 instance_id 列 + 历史全留）。工具层不碰数据库 ⇒ 走端口。
   *
   * 缺省 = 宿主没有任务库读口（stdio 等）⇒ 不挂这个键 ⇒ 错峰判据**判不了就不判**
   *   （fail-open：受理前的闸不把调度链打死；后果由 core 的池级裁决兜）。
   */
  readonly taskPoolUsage?: () => readonly PoolUsageTaskFact[];
  /** 写：投递一条 HudCommand 到 core 总线（由 core runtime 裁决与落库）。 */
  readonly dispatchCommand: (command: HudCommand) => void;
  /** 只读：取任务输出**全文**（SQLite 投影）；取不到返回 null（此时回摘要）。 */
  readonly readTaskOutput?: (taskId: string) => Promise<string | null>;
  /** 幂等派单键的跨重启反查；仅在请求携带 key 时调用。 */
  readonly findTaskByIdempotencyKey?: (key: string) => Promise<PersistedTaskRecord | null>;
  /**
   * **run 回执读口**（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）——
   *   该任务**当前这一轮**的受理事实：runId（当前轮）+ firstRunId（首次派发那一轮）+
   *   受理 / 完成两态 + 观测到的 seq 跨度。
   *
   * 口径：`accepted` = **已受理**（进程已拉起、本轮在跑 —— **≠ 完成**）/ `done` = 已完成 /
   *   `error` = 出错收尾；没跑过 run（还没派发 / 派发被熔断器拒了）⇒ null
   *   （**如实说「没有」**，绝不造一份默认回执）。
   *
   * why 是端口：受理 / 完成两态与 seq 跨度只有**握着 transport 事件流的那一份**说得准 ——
   *   它住在 app 层 task-service 的进程内台账（组合根注入，见 src/stratix-gateway/index.ts）。
   * 缺省 = 宿主没有执行环（stdio 等）⇒ 不挂这个键 ⇒ 工具层如实回「没有回执」
   *   （跨重启那份走持久层，见 tools/task.ts 的回执行读口）。
   */
  readonly runReceipt?: (taskId: string) => PersistedTaskRunReceipt | null;
  /**
   * **按幂等派单键查原 run**（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）——
   *   AGENT-COMPAT §7.6「受理结果未知时查原 request/run，不能新建一单碰运气」的**进程内**落点。
   *
   * 口径：命中该幂等键**首次派发**的那一轮（`firstRunId`）⇒ 回执里同时带着
   *   `firstRunId`（原 run）与 `runId`（当前轮）；没这个幂等键 ⇒ null。
   * 跨重启的那份在持久层（`task_run_receipts` 表，见 tools/task.ts 的回执行读口）。
   */
  readonly runReceiptByIdempotencyKey?: (idempotencyKey: string) => PersistedTaskRunReceipt | null;
  /**
   * 只读：按 id 查**在档**角色（@since mission_1796650494948_11 R2）—— store 里没有就回库查
   * （characters 表）；两处都没有返回 undefined（不编造）。
   *
   * why 是端口：世界态跟着界面进入的副本走 —— 有客户端进了别的副本 / 退到大厅之后，
   *   `state.characters` 被整份替换，本副本的角色对只认 store 的角色守门就成了 unknown_character
   *   （2026-12-07 真机事故）。守门据此把「在档但被换出活跃副本」与「不存在」分开报；
   *   **不放宽守门**（该拒照拒），只是拒绝的理由要说对。
   * 缺省 = 宿主没有回库的通路（stdio 等）⇒ 不挂这个键 ⇒ 守门行为逐字不变。
   * 组合根的权威实现 = service/boot.ts 的 `resolveCharacter`（与派单 cwd 同一把尺子）。
   */
  readonly findCharacterRecord?: (characterId: string) => CharacterView | undefined;
  /**
   * **限流熔断器的只读快照**（@since task_1797090875678_1）—— 派单**受理前**的熔断前置拒绝用。
   *
   * why 是端口：熔断器住在 app 层 task-service（`rateLimitSnapshot()` 是它唯一的只读面），
   *   MCP 工具层不碰 app 层 ⇒ 组合根（src/stratix-gateway/index.ts）把那份快照原样递进来。
   *   判据见 tools/breaker-gate.ts（与 app 层 `admit` 同一口径，**只读**）。
   *
   * 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这个键 ⇒ 派单行为逐字不变。
   */
  readonly rateLimitSnapshot?: () => TaskRateLimitSnapshot;
  /**
   * **工作区分支可用性探针**（@since task_1797096446632_29）—— 派单**受理前**的
   * 分支前置校验用：指定分支已存在 ⇒ 零副作用拒收（R2：与创建行为逐字一致，
   * 不再区分「有没有可复用的工作区」）。
   *
   * why 是端口：分支占用要问 git（`refs/heads/<branch>` + `git worktree list`）与工作区登记处
   *   —— MCP 工具层零 fs / 零子进程（见本文件头纪律），问不到就不问。
   *   权威实现见 app/services/task-workspace-lifecycle-node.ts 的 `probeBranchAvailability`，
   *   组合根接线见 src/stratix-gateway/index.ts。
   *
   * 契约：
   *   - **只读** —— 探针不许建 worktree、不许改登记处（受理前零副作用）；
   *   - 判据 = 分支不存在（`refs/heads/<branch>` 解析不出来）才可用；
   *   - 探不出来（不是 git 仓库 / git 不在）⇒ 回 `available: true`（放行）——
   *     工作区创建失败的**后果**由分类码 `workspace_unavailable` 兜住（任务 failed、编组任务不连带取消）；
   *   - 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这个键 ⇒ 派单行为逐字不变。
   */
  readonly branchAvailability?: (input: {
    readonly branch: string;
    readonly characterId?: string;
  }) => Promise<McpBranchAvailability>;
  /**
   * **续 WIP 触点枚举探针**（@since task_1797257833770_50）—— 派单**受理前**的
   * 「续 WIP 预检」用：同一 baseCommit 上已压着未提交（或已提交未合并）改动时，
   * 把 `touched − allowedPaths` 的差集非空派单在受理前拒掉（零副作用），
   * 逐文件点名缺失的放行项；显式 `allowForeign` 可放行但回执与警示都留痕。
   *
   * why 是端口：枚举要问 git（分支 diff / worktree 内 diff + ls-files）与工作区登记处
   *   —— MCP 工具层零 fs / 零子进程（见本文件头纪律），问不到就不问。
   *   权威实现见 stratix-gateway/service/wip-touched-files.ts，组合根接线见
   *   src/stratix-gateway/index.ts。
   *
   * 契约：
   *   - **只读** —— 探针不 checkout、不 stash、不 commit、不写登记处（受理前零副作用）;
   *   - **fail-open** —— 探不出来（基点解析失败 / git 不在 / 登记处读不到）⇒ 回
   *     `available: false` + 人话 reason（工具据此放行：后果仍由交付门禁 G2 兜住，
   *     不能把整条派单链打死）；
   *   - 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这个键 ⇒ 派单行为逐字不变。
   */
  readonly wipTouchedFiles?: WipTouchedFilesProbe;
  /**
   * **续 WIP 基点解析口**（@since task_1797841741629_8）—— 派单**受理前**答一句：
   * 「任务 X 的登记处里有没有一个能当**新任务基点**的 WIP 快照提交？」
   *
   * why 是端口：解析要读工作区登记处 + 问 git（rev-parse / show）——
   *   MCP 工具层零 fs / 零子进程（见本文件头纪律），问不到就不问。
   *   权威实现见 stratix-gateway/service/wip-base.ts，组合根接线见
   *   src/stratix-gateway/index.ts。
   *
   * 契约：
   *   - **只读** —— 不 checkout、不 stash、不 commit、不建引用、不写登记处；
   *   - **只认登记处的 WIP 快照提交** —— 不给「任意 commit 都能当 base」开口子
   *     （防伪造基点：worker 自己提交的提交、别的任务的提交都不算数）；
   *   - **判不了就说判不了**（`available: false`）—— 工具层据此拒收并指路
   *     （改用 base-ref 自指定基点），不替派单方猜一个基点；
   *   - 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这个键 ⇒
   *     「不带 continueFromTaskId 的派单」行为逐字不变。
   */
  readonly wipBase?: WipBaseProbe;
  /**
   * **交付提交态守卫**（@since task_1797555065214_35）—— worker 报交付
   * （`stratix_task_complete`）**之前**先问一句「工作区的改动有没有落成提交」：
   * 工作区压着未提交改动、而 HEAD 仍停在登记基点 ⇒ 拒绝收付（illegal_transition），
   * 并在 hint 里给「如何正确交付」的一行指引。
   * 生产实现 = stratix-gateway/service/delivery-commit-gate.ts（只读探针）。
   * 缺省 = 不挂这个键 ⇒ 交付行为逐字不变（没有执行环 / 没有 git 的宿主）。
   */
  readonly deliveryCommitGate?: DeliveryCommitGateProbe;
  /**
   * **附加可写仓的基线采集口**（@since task_1797886639168_12 · m4）—— 接到
   * `host.extraRepoBaseline`：派单合同点名了 `workspace.extra_rw_paths` 时，
   * 派单**当场**给每个附加仓采一份基线（HEAD + 当时已脏的路径）。
   *
   * why 要在派单时采：附加仓是**共享检出**（world 仓本来就挂着老脏文件）——
   *   交付时才知道的脏文件分不清是本单留下的还是别人的；只有派单时的快照能当归属的分界线。
   *   另有一层：worker 把改动**提交**进附加仓时（m119 的正常用法）交付时工作树是干净的，
   *   不看提交面就一个字都看不见（交付失明）。
   *
   * 生产实现 = stratix-gateway/service/extra-repo-audit.ts（只读探针 + sidecar 落盘）。
   * 缺省 = 不挂这个键 ⇒ 派单行为逐字不变（没有执行环 / 没有 git 的宿主）。
   */
  readonly extraRepoBaseline?: ExtraRepoBaselineCapture;
  /**
   * **附加可写仓的改动审计口**（@since task_1797886639168_12 · m4）—— 接到
   * `host.extraRepoAudit`：worker 报交付（`stratix_task_complete`）时，
   * 对合同点名的每个附加仓扫一遍改动（提交面 + 脏污面），按合同声明判越界，
   * 并把「计数 + 明细路径」落进审计留痕（零改动如实记零）。
   *
   * why 这道闸在交付口：附加仓的改动**不进**任务工作区的写范围审计（`changes` 只扫
   *   任务 worktree）⇒ 素材类任务合法改世界仓时，交付面一个字都看不见。
   *
   * 生产实现 = stratix-gateway/service/extra-repo-audit.ts（只读探针 + 留痕落盘）。
   * 缺省 = 不挂这个键 ⇒ 交付行为逐字不变（没有执行环 / 没有 git 的宿主）。
   */
  readonly extraRepoAudit?: ExtraRepoAuditProbe;
  /**
   * **残单收编**（@since task_1797086285215_18）—— 把「账本里在办、世界态里没有」的任务行
   * 收编进世界态，让 `stratix_task_status` / `stratix_task_cancel` / `stratix_world_snapshot`
   * 与账本口径（`stratix_task_list`）读到同一批任务。
   *
   * why 是**端口**：收编要读库（账本）+ 写世界态（内存态）—— 这两样 MCP 工具层都不碰
   *   （工具层零 fs / 零 sqlite，协议层不认识存储件）；权威实现见
   *   app/services/persistence/task-world-adoption.ts，组合根接线见 service/boot.ts。
   *
   * 契约：
   *   - **不写账本** —— 收编只把那一行进世界态（内存态回填），账本那一行一个字都不改；
   *   - 只收编**在办**行（queued / running / awaiting_approval）—— 终态行是历史，历史不在世界态里；
   *   - 只收编**本副本**的行（COALESCE 口径：缺省 ⇒ 默认沙盒）—— 世界态口径是按副本的；
   *   - 幂等：世界态里已有的 id 回 `already_present`（不重复装）。
   *
   * 缺省 = 本进程没有账本通路（stdio 等宿主）⇒ 不挂这个键 ⇒ 工具行为逐字不变。
   */
  readonly adoptResidualTask?: (taskId: string) => ResidualAdoptionOutcome;
  /** Agent 任务结果信封/批量/等待读口；与 HTTP 共用同一服务实例。 */
  readonly taskResults?: TaskResultService;
  /**
   * 调度泵快照读口（@since task_1797849834803_21）—— `stratix_queue_status` 的池容量段数据面：
   * 各池「在办数（inFlight）/ 在办上限（capacity）」来自泵上一拍的池视图（PoolView，
   * 见 src/core/dispatch/pump.ts 的 PoolView / poolCapacityOf —— 上限的权威判据在那里）。
   *
   * why 是端口：泵实例与租约是 app/service 层的运行期事实，MCP 工具层零 fs、不持泵引用
   * （见本文件头纪律）—— 组合根（src/stratix-gateway/index.ts）挂
   * `() => booted.service.dispatchPump?.snapshot() ?? null` 即可，公共端点与副驾端点同一把尺子。
   *
   * 契约：
   *   - **只读** —— 读的是泵内存快照，不触发泵拍、不写任何状态；
   *   - 返回 `null` = 本进程没接泵（没起执行环 / `dispatchPump: false` / 开关关）⇒
   *     工具按「池容量不可知」如实投影，绝不编一份 0/0 冒充「池空着」。
   *
   * 缺省 = 本进程没有泵读口（stdio 等宿主）⇒ 不挂这个键 ⇒ 工具行为与「没接泵」同口径。
   */
  readonly dispatchPumpSnapshot?: () => DispatchPumpSnapshot | null;
  /**
   * **未裁决合同提问读口**（@since task_1797841297758_5）—— `stratix_task_status` 的
   * `pending_questions` 段用：实时读任务工作区 `.stratix-scratch/contract-question.json` 的现场。
   *
   * why 是**端口**：提问文件落在任务工作区里（磁盘面），MCP 工具层零 fs（见本文件头纪律）
   *   —— 权威实现见 app/services/dispatch-contract-question-node.ts 的
   *   `createPendingContractQuestionReader`，组合根接线见 src/stratix-gateway/index.ts。
   *
   * 契约：
   *   - **只读** —— 读口不许写任何文件（读一次 status 不该在盘上多出东西）；
   *   - 读口不炸：一切异常折叠成 `{ questions: [], warning? }`，不向调用方抛；
   *   - 返回 `null` = 这一拍查不到（没有这个任务的工作区登记）⇒ 工具按空数组兜底。
   *
   * 缺省 = 本进程没有工作区通路（stdio 等宿主）⇒ 不挂这个键 ⇒ `pending_questions` 恒空数组。
   */
  readonly pendingContractQuestions?: (
    taskId: string,
  ) => Promise<PendingContractQuestionsReading | null>;
  /**
   * **任务输出活动读口**（@since task_1797857393388_25 · mission_1797857356161_36）——
   *   `stratix_task_status` 的 `output_activity` 段数据面：「这条任务最近一次被观测到还在产出」
   *   的时刻 —— 派单方据此能算出**输出冻结多久**（m33-R2 的现场：上游静默挂起时信封尾部冻结
   *   ~38 分钟，而 idle 看门狗被 `api-request` 喂活、从未触发 ⇒ 机器读不到这个时长）。
   *
   * why 是**端口**：输出活动台账是 gateway 组合根持有的**进程内、有界**快照
   *   （service/task-output-activity.ts；上限 512 条，超限丢最久没观测到的）——
   *   MCP 工具层零 fs、零状态（见本文件头纪律），只经这个只读口拿读数。
   *
   * 契约：
   *   - **只读、纯内存、零 IO**：读一次 status 不碰磁盘、不改任何状态；
   *   - 返回 `null` = **没观测到**（本进程没跑过这条任务的落库观测 / 观测已被 LRU 淘汰 /
   *     服务重启后台账清空）⇒ 工具如实回 null，**绝不拿 0 / 拿当前时刻冒充「对过账」**；
   *   - 返回读数 = 最近一次被观测到「运行中 + 有产出」的时刻（ms 时间戳）。
   *
   * 缺省 = 宿主没接这个口（stdio 等）⇒ 工具回执的 `output_activity` 恒 null（行为逐字不变）。
   */
  readonly taskOutputActivity?: (taskId: string) => TaskOutputActivityReading | null;
  /**
   * **交付血统探针**（@since task_1797175679268_3）—— 已完成交付是否已并回基线的只读判定口
   *   （git merge-base --is-ancestor <head> <base>，三态：true 已并回 / false 未并回 / null 判不了）。
   *
   * why 是**端口**：判定要真的跑 git（child_process），MCP 工具层零 fs / 零子进程
   *   （协议层不认识执行环）—— 权威实现在 app/services/delivery-lineage-node.ts
   *   的 `createGitDeliveryLineageProbeNode`（spawnSync + 超时 + 正结论缓存），组合根接线见
   *   stratix-gateway/index.ts 的 mcpHost 构造。
   *
   * 契约：
   *   - **只读** —— 探针不许 checkout / merge / push / 改任何引用；
   *   - 同步签名（merge-base 毫秒级）；抛错一律按「判不了」处理，不往上炸；
   *   - 判定的基线取**每条交付自己的** workspace.baseCommit（交付时分支的起点），
   *     不是全局 master —— 调用方（stratix_unmerged_deliveries / needs_you 的 task_results 路）负责传对；
   *   - 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这个键 ⇒ 未并回判定整路 not_available，
   *     工具报 internal_error、needs_you 的 task_results 源如实 not_available（行为逐字不变）。
   *   - **第三个入参 `repoRoot`（@since task_1798740693928_4）= 这条交付自己的仓根**
   *     （工作区登记条目的 sourceRoot —— 就是 `git worktree add` 当初用的那个仓）。
   *     给了 ⇒ 血统事实在那份检出里问；不给 ⇒ 落盘侧用缺省口径（活跃实例的项目根）。
   *
   *     why 必须逐条给：血统判定问的是「这个提交在**它自己那条线**的基线上吗」。
   *     world 交付的提交在 world 仓里，拿 server 仓问 merge-base ⇒ 判不出（探针返 null）
   *     ⇒ 未并回清单里它既不算未并回也不算已并回，只进 unknown_count —— **看板为零的假闭环**
   *     （真机：World PR#12 已真实合并，stratix_unmerged_deliveries 在两本副本里都没列它）。
   */
  readonly deliveryLineage?: (
    headCommit: string,
    baseCommit: string,
    repoRoot?: string | null,
  ) => boolean | null;
  /** 项目级单活跃驱动者；生产 gateway 与 core manager 注入同一实例。 */
  readonly drivers?: TaskDriverService;
  /**
   * **受控停止一条在跑 / 待批准的角色任务**（@since task_252）—— 外部 driver 唯一的停止入口。
   *
   * why 是**端口**而不是 HudCommand：停止要真的**杀进程**（transport 的 AbortSignal →
   *   killTree → PID namespace 边界退出），那件事只有握着执行现场的 app 层 task-service 做得成；
   *   core 只判相位、碰不到进程（core 零 IO 铁律）—— 与 session.resume / pipeline.start
   *   同一纪律（core 不认识"活儿怎么跑"，只转发）。
   *
   * 权威实现 = app/services/task-service.ts 的 `TaskService.stopTask`（唯一一份语义）。
   * 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 工具如实报 internal_error，绝不假装停掉了。
   */
  readonly stopTask?: (taskId: string, reason: string) => Promise<TaskStopOutcome>;
  /**
   * **执行体在场的只读探针**（@since task_1797792082052_2 · mission_103 SPEC P1）——
   * 「这条任务此刻还有没有在跑的 worker 进程」。
   *
   * why 是**端口**（同 `stopTask` 的纪律，但**只读**）：worker 进程死亡后任务永 running，
   *   而 `stopTask` 只停「本进程有执行现场」的任务 ⇒ 孤儿任务两个入口都堵死
   *   （真机事故 2026-12-21 02:2x，task_1797783332028_44）。要给孤儿任务一个受控出口，
   *   得先有一个**只读**的「现场在不在」事实面 —— `stopTask` 的 `no-active-run` 结局
   *   也是这个事实，但它是**终态动作**（真停一次就 abort 了一轮），当探针反复用会把
   *   还在跑的活儿先停掉 ⇒ 探针必须是纯读。
   *
   * 契约：纯读（不改状态 / 不发事件 / 不杀进程）；`unknown` 绝不等于「死了」
   *   （判不了就不判 —— 宁可漏收，不可误杀正在跑的活儿）。
   * 权威实现 = app 层 task-service 的 `taskExecutionSite`（唯一一份语义）。
   * 缺省 = 宿主没有这个探针（stdio 等）⇒ 工具层按「判不了」处理（孤儿收尾不生效，
   * 行为与现状逐字不变）。
   */
  readonly taskExecutionSite?: (taskId: string) => Promise<ExecutionSiteState>;
  /**
   * **孤儿任务的受控收尾**（@since task_1797792082052_2 · mission_103 SPEC P1）——
   * 把「执行体已死、仍写着 running」的任务落 failed（既有终态，不新增相位）。
   *
   * why 是**端口**而不是 HudCommand：落 failed 要经 core 的任务写面（相位裁决只有那一份），
   *   而 core 的命令对等账本里**没有** `task.fail`（失败只能由执行环程序化上报）——
   *   与代位拒收（task_1797772843838_10）的窄口端口同一纪律：不改总线契约，
   *   不让 MCP 层绕过 core 的写面。
   *
   * 契约：幂等（已终态 ⇒ 不改写历史，回 `ok:false` + 既有相位）；成功 ⇒ 回落后的相位。
   * 缺省 = 宿主没有这条写面 ⇒ 工具层如实报「本进程没有这条收尾通道」，不假装收掉了。
   */
  readonly settleOrphanTask?: (taskId: string, reason: string) => Promise<TaskOrphanSettleOutcome>;
  /**
   * **跨重启对账判死回执的只读读口**（@since task_1797404420493_35）——
   *   `stratix_task_status` 的 `reconcile_death` 字段数据面。
   *
   * 背景：开机两条并行对账里，workspace 三方对账的 deaths 桶（A活B死判死）此前只留
   *   台账 archived + 既有对账审计摘要行，回执 / 审计证据 / MCP 可见性是缺的。本通道
   *   （service/reconcile-death-channel.ts）在 restore 对账后逐条产出与手工
   *   `stratix_task_cancel` **字段级同形**的判死回执（新字段全收 details），并在这里挂出
   *   只读快照供工具消费。
   *
   * 语义：`taskId` 给了 ⇒ 只回该任务的回执（没有 ⇒ 空表）；缺省 ⇒ 回有界内存快照全集
   *   （≤200 条，按判死留痕序）。快照是**非阻塞只读**的 —— 与 steerDeliveryOutcome 同纪律，
   *   多读不消耗。回执为 null（宿主没接）⇒ 工具回执**如实不带** `reconcile_death` 字段
   *   （可空字段本来就允许 —— 绝不造默认值假装对过账）。
   *
   * 权威实现 = gateway 组合根（index.ts）在 restore 对账后持有的有界内存快照。
   * 缺省 = 没跑对账通道的宿主（stdio 等）⇒ 不挂这个键，工具行为逐字不变。
   */
  readonly taskReconcileDeaths?: (taskId?: string) => Promise<ReconcileDeathReceipt[] | null>;
  /**
   * **跨重启工作区对账报告的只读快照读口**（@since task_1797418339990_4）——
   *   `stratix_reconcile_report` 工具的数据面。
   *
   * 背景：restore 对账（开机 workspace 三方对账）的结果此前只落在服务日志与
   *   `reconcile-audit.jsonl` / `reconcile-suggestions.json` 两个盘上文件里 —— MCP 侧
   *   看不到「最近一次对账把谁判死 / 谁打捞 / 谁是孤儿、回收口径给了什么建议」的全景。
   *   组合根在对账结束后捕获一份**有界内存快照**（mcp/reconcile-report.ts 的
   *   `captureReconcileReportSnapshot`，各桶 ≤200 裁最旧）并在这里挂出。
   *
   * 语义：返回**最近一次**对账的快照（非阻塞只读，多读不消耗 —— 与 taskReconcileDeaths
   *   同纪律）；尚未跑过对账 ⇒ 返回 null。工具层零 fs —— 读的就是这份快照，不碰审计文件。
   *
   * 权威实现 = gateway 组合根（index.ts）在 restore 对账 `.then` 里捕获并持有的内存快照
   *   （在判死通道的 deaths 空桶早退**之前**捕获 —— rescue / orphan-only 的对账同样可查）。
   * 缺省 = 没跑对账通道的宿主（stdio 等）⇒ 不挂这个键，工具如实报 internal_error，行为逐字不变。
   */
  readonly taskReconcileReport?: () => Promise<ReconcileReportSnapshot | null>;
  /**
   * **运行中追加一条指令**（mission_1797008960193_18 S3）—— 外部 driver 唯一的 steer 入口。
   *
   * why 是**端口**而不是 HudCommand（同 stopTask 的纪律）：追加指令要真的**中止当前轮并接一轮**，
   *   那件事只有握着执行现场（AbortController + 会话 id 台账）的 app 层 task-service 做得成；
   *   core 只判相位、碰不到进程（core 零 IO 铁律）。
   *
   * 权威实现 = app/services/task-service.ts 的 `TaskService.steerTask`（唯一一份语义）。
   * 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 工具如实报 internal_error，绝不假装追加成功。
   */
  readonly steerTask?: (taskId: string, instruction: string, by: string) => Promise<TaskSteerOutcome>;
  /**
   * **运行中延长墙钟**口（steer 延时模式，@since task_1797841281754_3）——
   * `stratix_task_steer` 的第三分支（`timeout_ms` + `reason`）的数据面。
   *
   * 权威实现 = app/services/task-service.ts 的 `TaskService.extendTaskTimeout`（唯一一份语义：
   * 合同写 + 审计 + 在飞轮次续期）。缺省 = 本进程没有执行环 ⇒ 工具如实报 internal_error。
   */
  readonly extendTaskTimeout?: (
    taskId: string,
    timeoutMs: number,
    reason: string,
    by: string
  ) => Promise<TaskTimeoutExtendOutcome>;
  /**
   * steer 投递结局读口（task_1797364262794_1）—— `stratix_task_steer` 受理回执的
   * `deliveryOutcome` 字段数据面。权威实现 = app 层 TaskService 的同名读口（受理登记 →
   * 续轮投递现场落账 → 这里消费，见 task-service.ts）。缺省 = 宿主没接 ⇒ **不挂这个键**，
   * 工具回执 `deliveryOutcome` 如实 null（可空字段本来就允许 —— 绝不造默认值假装投过）。
   */
  readonly steerDeliveryOutcome?: (taskId: string) => Promise<SteerDeliveryOutcome | null>;
  /**
   * **跨副本**运行中追加指令口（@since task_1798725039410_7 · SPEC R2 §2/§7）——
   * `stratix_task_steer` 给了 `instance_id` 时的那一条数据面。
   *
   * why 单独给一个口（而不是给 `steerTask` 加第四个参数）：`steerTask` 的权威实现挂在
   *   app 层执行环上，它按 **live store** 取任务 —— 而 live store 一次只装一本副本的实体
   *   ⇒ 别的副本的任务在里面根本不在（只在 app 层各副本镜像桶里）。跨副本要按那一本副本
   *   取任务、执行现场（activeRuns）却仍是进程级的 ⇒ 这一支必须显式带副本。
   *
   * 权威实现 = app/services/task-service.ts 的 `TaskService.steerTask`（带 `instanceId`）。
   * 缺省 = 本进程没有接跨副本执行环 ⇒ 工具**结构化拒收**（internal_error，写清缺口），
   *   绝不「先受理再 not-found」。
   */
  readonly steerTaskInInstance?: (
    taskId: string,
    instruction: string,
    by: string,
    instanceId: ProjectInstanceId,
  ) => Promise<TaskSteerOutcome>;
  /**
   * **跨副本**运行中延长墙钟口（@since task_1798725039410_7 · SPEC R2 §2/§7）——
   * `stratix_task_steer` 给了 `instance_id` 且走 `timeout_ms` 分支时的那一条数据面。
   *
   * why 单独给一个口：同 {@link McpHost.steerTaskInInstance}（live store 取不到别的副本的任务；
   *   墙钟锚点 `startedAt` 也在那一本副本的任务行上）。只延不缩的口径不变。
   */
  readonly extendTaskTimeoutInInstance?: (
    taskId: string,
    timeoutMs: number,
    reason: string,
    by: string,
    instanceId: ProjectInstanceId,
  ) => Promise<TaskTimeoutExtendOutcome>;
  /** G2 写范围补授权与同一工作区复验口；权威实现见 service/task-path-authorization.ts。 */
  readonly authorizeTaskPaths?: (
    input: TaskPathAuthorizationInput,
  ) => Promise<TaskPathAuthorizationOutcome>;
  /** 当前 MCP 端点的缺省来源：公共端点 external:mcp，内置副驾端点 ui-copilot。 */
  readonly defaultDriver?: string;
  /**
   * 只读：会话读口（core/session 的 SessionReadPort —— 会话摘要列表 / 单条 / 事件流）。
   *
   * why 是端口而不是直接 import DAO：MCP 只认 core 的会话契约，**会话历史本体不进广播**
   * （事件落 session_events 表 —— WorldState 只带摘要，否则广播体积随消息数无限膨胀）。
   * 生产实现见 context.ts（service 侧 SQLite 的同进程直读）；缺省 = 本进程没有会话读口，
   * 工具据此如实报 internal_error（绝不回一个空列表假装"没有会话"）。
   */
  readonly readSessions?: SessionReadPort;
  /**
   * 只读：会话事件的**归档读回**口（@since task_1798406605886_1 · SPEC m4）—— 被容量护栏搬进
   * `.stratix/history/session-events-*.jsonl` 的最老事件从归档落回读面，带 archived 标记 + 报告。
   *
   * why 是端口：归档文件在副本根下，路径归组合根（实例注册表）解析，协议层零文件 IO（与 readSessions
   *   同款纪律）。缺省 = 本进程没接归档读回 ⇒ 读面只给热表行、回执里没有 archive 段（如实，不装）。
   */
  readonly sessionEventArchive?: SessionEventArchiveReadPort;
  /**
   * 写：跑一轮角色对话，等这一轮回复回来（app 层 chat-service 的角色会话，不是 link 会话）。
   *
   * why 是端口而不是直接调 chat-service：对话服务住在**渲染进程**（抽屉 DOM + 忙碌锁在那儿），
   * 而 MCP server 在 gateway 进程 —— 两边不共进程，忙碌锁也不共享。在 gateway 里另起一套
   * 聊天实现会让「同一角色同时只允许一轮在跑」这条约束当场失效（UI 与 MCP 各跑各的），
   * 也会造出第二份会话真相。所以对话只能**委托**给持有 chat-service 的那一侧。
   *
   * 端口契约：忙（已有轮次在跑）时抛 `McpToolError('chat_busy')`；角色侧守门失败时抛对应的
   * 守门错误码；本轮跑完（无论成功失败）则 resolve 出一个 ChatRoundOutcome。
   *
   * 缺省（宿主没接这个端口）= 本进程没有可用的角色对话通路，工具如实报 internal_error，
   * 绝不自己造一条回复。
   */
  readonly sendChatRound?: (characterId: string, text: string) => Promise<ChatRoundOutcome>;
  /**
   * 项目级上下文文件（context.md）的存储端口（mission_1796653799590_25）。
   *
   * why 是端口而不是工具直接开文件：落盘只在 service 进程（dataDir 归它管），stdio 等宿主没有 dataDir。
   * 缺省 = 本进程没有上下文存储，工具如实报 internal_error，绝不回一个空文件假装「没有上下文」。
   * 与编组任务检查点的分工：检查点是任务级（挂在一条 mission 上），这里是项目级（跨任务跨会话）。
   */
  readonly contextFile?: ContextFileStore;
  /**
   * 备忘录存储端口（@since v3.3，task_1797477892077_1 · 三层分域备忘录）。
   *
   * why 是端口：备忘录分三层落盘（系统级在全局配置区、项目级在项目数据目录、任务级在任务记录），
   *   协议层与工具层不认识文件；副驾面四件备忘录工具（列 / 读 / 写 / 删）经这个端口读写。
   * 缺省 = 本进程没有备忘录存储，工具如实报 internal_error，绝不回空清单假装「没有备忘录」。
   * 与 contextFile 的分工：contextFile 是项目级**上下文文件**（一段自由文本），
   *   备忘录是**分域条目**（scope + audience + 标题 + 正文），两者互不替代。
   */
  readonly memo?: MemoStore;
  /**
   * 缺口账本（mission_1796653799589_22 K2）：MCP 拒绝口与副驾摘要共用的读写端口。
   *
   * why 是端口：账本落盘在 service 进程（dataDir 归它管），协议层与工具层不认识文件。
   * 缺省 = 本进程没有账本（stdio 等宿主）：被拒时**不记**，副驾摘要如实报 not_available。
   * 契约：`record` 不抛错（写失败由账本自己留痕），被拒调用的回执永远照常返回。
   */
  readonly gapLedger?: GapLedger;
  /**
   * 写面调用方名单（mission_1798519797778_147 · caller-guard）：**配置了才生效**的可选端口 ——
   *   挂上后写面工具（`readOnly === false`）要求 `Authorization: Bearer <调用方身份>`（非 `st_`
   *   作用域令牌的凭据），缺失 / 不在名单 ⇒ 拒收（write_caller_required）并提示
   *   `STRATIX_MCP_CALLER` 配置方式；受理的写面调用把身份追加进缺口账本（write_call_accepted）。
   *
   * why 是端口：名单是**端点属性**（生产由 context.ts 从 `STRATIX_MCP_CALLER` 解析，stdio
   *   等无头宿主缺省不挂 = 门不存在），协议层只判「配置在不在、身份认不认」，不读环境。
   * 缺省 = 不挂这个键 ⇒ 写面鉴权整体缺席，行为与此前逐字一致（Agent 匿名兼容不回退）。
   */
  readonly mcpWriteCallers?: McpWriteCallerConfig;
  /**
   * 需求门账本（mission_1796617749310_16 R2）：拆解登记（children[i].gate）、人工关单拦截
   * （stratix_mission_complete）与副驾摘要（requirement_gates 段）共用的读写端口。
   *
   * why 是端口：与缺口账本同款 —— 账本落盘在 service 进程（dataDir 归它管），协议层与工具层不认识文件。
   * 缺省 = 本进程没有账本（stdio 等宿主）：带 gate 的拆解在派发前被拒（零副作用），副驾摘要如实报
   * not_available。裁定（recordVerdict）不在这里记 —— 那是 service 任务收尾的活。
   * 契约：`register` 冲突返回 null（不抛）。
   */
  readonly requirementGates?: RequirementGateLedger;
  /**
   * 参考图（referenceFiles）派单前校验端口（mission_1796617749404_46 S1）。
   *
   * why 是端口：与 contextFile 同款 —— 校验要读盘、要知道宿主的 dataDir（允许目录从它派生），
   *   而 MCP 工具层零文件系统 IO、stdio 等宿主没有 dataDir。
   * 缺省 = 本进程没有校验能力（stdio 等宿主）：派单方给了 referenceFiles 就如实拒收
   *   （invalid_arguments · 「当前宿主不支持 referenceFiles」），**不**「不校验就放行」。
   */
  readonly taskReferenceFiles?: TaskReferenceFileProbe;
  /**
   * 自循环（评估-优化循环）的只读读口（mission_1796770596007_7 S2）：副驾摘要 `needs_you` 段的自循环一路只读它。
   *
   * why 是端口：自循环状态住在本进程的 store（service 进程的内存 + 审计文件），**不在 WorldState 里** ——
   * 只认 McpHost 的工具层只能经 service 端口读，不直接 import 那个 store。
   * 缺省 = 宿主没有自循环读口（stdio 等未接 service 的宿主）⇒ `needs_you.sources.eval_loops` 如实报
   * not_available，那一路不进 items（它在 counts 里是 0 不表示没有在等的自循环）。
   * 只取 `list`：这一段只读 —— 不确认、不停自循环。
   */
  readonly evalLoops?: Pick<EvalOptimizeLoopReader, 'list'>;
  /**
   * 自循环**裁决口**（v1.61 · `stratix_eval_confirm` 的唯一落点）：
   * 读一条任务的自循环当前状态 + 提交一次副驾裁决。
   *
   * why 与 `evalLoops`（只读 list）分成两个键：needs_you 那一路**只读**，
   * 而裁决是写面 —— 混在一个键里，工具层就会拿到「能读也能写」的一整个 service，
   * 读的工具也可能顺手改状态。分开挂，两条路各自的权限一眼可见。
   *
   * 生产实现 = `booted.evalLoops`（同一个 `EvalOptimizeLoopService` 实例 ——
   * 与 HTTP 确认口 `POST /api/tasks/:taskId/evaluation/confirmation` 用的是同一份 service），
   * 所以判定、确认点匹配、headCommit 绑定、并发闸、预算闸**只有一套**。
   * 缺省 = 宿主没接 service（stdio 等）⇒ 工具如实报 internal_error，
   * 绝不「自己在 MCP 层写状态」—— 那会绕开 service 的裁决与审计。
   */
  readonly evalLoopDecisions?: EvalOptimizeDecisionPort;
  /** Atlas 全局投影与编排；stdio 等未接 service 的宿主不提供，工具如实报错。 */
  readonly atlas?: AtlasMcpHost;
  /**
   * 任务作用域凭据端口（SAC A3）：签发 / 校验 / 吊销 `st_…` 作用域令牌。
   *
   * why 是端口：登记表落盘在 service 进程（`<dataDir>/task-claim-credentials.json`，只存哈希），
   * 协议层与工具层不认识文件。中央 scope guard（scope-guard.ts）经它校验
   * `Authorization: Bearer st_…`；认领处经 `issueTaskClaimCredential` 签发；收尾处经
   * `revokeTaskClaimCredential` 吊销。
   * 缺省 = 本进程没有凭据口（stdio 等宿主）：不带 `st_` 令牌的调用照常（legacy），
   * 带了 `st_` 令牌的一律拒（校验不了就不放行，绝不退回 legacy）。
   */
  readonly taskClaimCredentials?: TaskClaimCredentialService;
  /**
   * **编组任务写入面**（方案双轨 · task_1797187170991_66）——
   * `stratix_mission_dualtrack` 的唯一落点：core 的 mission manager 窄口
   * （只给 `dualTrackMission` 一个方法，写入语义、原子性与单位占用纪律全在 core 那边）。
   *
   * why 是窄口而不是整个 manager：工具面只该看见它要用的那一件事（其余写面各有各的入口，
   *   多给一个口子就多一条「谁有权改状态」的分支）。
   *
   * 生产实现 = `createCoreMcpHost` 用**同一份 store** 构造的 manager（见 context.ts）；
   * 缺省 = 不挂这个键 ⇒ 双轨工具如实报 internal_error，绝不「自己在 MCP 层写状态」
   *   （那会绕开 core 的原子写与 Notice 口径 —— §3.1 投影而非新功能层）。
   */
  readonly missionWriter?: DualTrackMissionWriter & MissionReopener;
  /**
   * 角色任务写面窄口（@since task_1797772843838_10）：代位拒收的任务面落点（failTask /
   * rejectTask）。缺省不挂 —— 没有运行时的宿主（stdio）代位拒收如实报 internal_error。
   */
  readonly taskWriter?: TaskTerminalWriter;
  /**
   * **交付血统重评口**（@since mission_1797347877314_48 · R3）—— 待复核态里「唯一未过检查点是
   * 交付不在 master 血统」的编组任务，在可观测时机（读路径惰性重评）重新跑血统探针；
   * 已并回 ⇒ 受控推进 awaiting_review → done（等价一次 stratix_mission_complete）。
   *
   * 生产实现 = service 进程持有的 core mission manager（与 stratix_mission_complete 同一条相位机）。
   * 缺省 = 不挂这个键 ⇒ 血统重评整路缺席（读路径行为与此前逐字不变，宿主逐字不变）。
   */
  readonly missionLineageReevaluator?: MissionLineageReevaluator;
  /**
   * **聚合放行结算口**（@since task_1797656063636_3）—— decompose 拆出的**无角色任务的父单**，
   * 聚合门全绿时在读路径（stratix_mission_status）上受控推进 running → awaiting_review
   * （与角色任务完成回报的自动收尾同一落点；done 仍只认显式 stratix_mission_complete）。
   *
   * 生产实现 = service 进程持有的 core mission manager（与 stratix_mission_complete 同一条相位机，
   * settleMission 对已在 awaiting_review 的编组任务幂等直返 —— 「收口任务挂父单 id」的既有惯例
   * 不受影响）。缺省 = 不挂这个键 ⇒ 聚合放行整路缺席（读路径行为与此前逐字不变）。
   */
  readonly missionAggregateSettler?: MissionAggregateSettler;
  /**
   * **落盘目录**（dataDir）—— 文件面工具（方案双轨的合成记录 / 审计账本）的唯一落点。
   *
   * why 在端口上：协议层与工具层不认识文件系统，落盘口径归宿主（dataDir 归 service 进程管）。
   * 生产实现 = `createCoreMcpHost` 用 `options.dataDir ?? resolveRuntimePaths().dataDir` 挂上。
   * 缺省 = 本进程没有落盘目录 ⇒ 文件面工具如实报 internal_error，**绝不**换个地方写、
   *   也不假装「已经记上了」。
   */
  readonly dataDir?: string;
  /**
   * **建队幂等账**（@since task_1798860272026_1 · mission_1798860184562_1）——
   * `stratix_team_bootstrap` 与 `stratix_team_wizard` 共用的**唯一**幂等真源
   * （按实例隔离、跨进程重建可恢复）。
   *
   * why 是端口：账本要落盘（落在 service 进程的 dataDir 下），协议层与工具层不认识文件系统 ——
   *   与缺口账本 / 需求门账本 / 调度策略同一纪律。纯契约在 `src/core/team/idempotency.ts`，
   *   Node 落盘实现在 `src/app/services/team-idempotency-store.ts`（原子替换写）。
   * 生产实现 = `createCoreMcpHost` 在有 dataDir 时装同一份（见 context.ts）——
   *   **两件工具共用这一个实例**，不各持一份私有台账（各持一份 = 两边看到的账本会漂）。
   * 缺省 = 本进程没有落盘目录（stdio 等宿主）⇒ 工具回落到**进程级**内存账
   *   （仅进程级，网关重启即清空 —— 工具描述里如实写明，不宣称跨重启）。
   */
  readonly teamIdempotency?: TeamIdempotencyLedger;
  /**
   * **usage 账目读口**（SAC L2 · v1.60）—— `stratix_usage_list` 的唯一数据面：读全部天的
   * token 账目事件并 join 任务索引（character / instance 维）。
   *
   * why 是**端口**：账目文件落在 service 进程的 dataDir（`<dataDir>/usage/`），任务索引要经
   * 任务结果服务翻页 —— 协议层与工具层零文件 IO、不直接 import DAO（与 readSessions 同款纪律）。
   * 权威实现 = app/services/usage-reading.ts 的 `createUsageLedgerReader`（生产装配见 context.ts
   * 的缺省组装：有 taskResults 才装，与 missionTokenHistory 同款）。
   *
   * 契约：**只读**（账目的写面在任务收尾链路，不在本端口）；读口对坏行 tolerant、不建目录；
   * 抛错 ⇒ 工具如实报 internal_error（绝不回一个空报告假装「没有用量」）。
   * 缺省 = 本进程没有账目读口（stdio 等宿主）⇒ 工具如实报 internal_error，行为逐字不变。
   */
  readonly readUsageLedger?: UsageLedgerReader['readUsageLedger'];
  /**
   * 调度策略服务（调度代码化设计 DESIGN §6：哪个池先领 / 强池留给谁 / 各池怎么分摊）——
   * stratix_dispatch_policy_get / _set 的端口。
   *
   * why 是端口：策略文件与审计账本落盘在 service 进程（dataDir 归它管），协议层与工具层不认识文件。
   * 缺省 = 本进程没有调度策略（stdio 等宿主）⇒ 工具如实报 internal_error，
   * 绝不回一份默认策略假装「策略是空的」。
   */
  readonly dispatchPolicy?: DispatchPolicyService;
  /**
   * 标签词表存储（调度代码化 A0）：stratix_label_define 经它读写受控词表。
   *
   * why 是端口：词表落盘在 service 进程（dataDir 归它管），协议层与工具层不认识文件；
   * 词表是调度配置，不进 WorldState、不进 SQLite。
   * 缺省 = 本进程没有词表存储（stdio 等宿主）⇒ 工具如实报 internal_error，绝不回一份起始词表假装读到了。
   */
  readonly labelStore?: LabelStore;
  /**
   * 能力登记表存储（调度代码化 A0）：stratix_capability_get / stratix_worker_profile_set 经它读写。
   * 口径同 labelStore：缺省 = 本进程没有登记表 ⇒ 工具如实报 internal_error，不回空列表冒充「没有 worker」。
   */
  readonly capabilityStore?: CapabilityStore;
  /**
   * 标签引用计数（调度代码化 A0）：移除标签前查「还有多少任务、多少画像在用它」。
   *
   * why 是端口：任务记录与画像的引用要跨存储数（任务在世界态、画像在能力登记表），工具层不自己去扫。
   * 生产实现 = service/label-ports.ts 的 `createLabelReferenceCounter`（数世界态里任务单的
   * kind / requires / excludes 与登记表记录的 labels），组合根（index.ts）挂到两个 host 上。
   * 缺省 = 不挂这个键 ⇒ 工具用 core/labels 恒回 0 的缺省实现（noLabelReferences；stdio 等宿主）。
   */
  readonly countLabelReferences?: (label: string) => LabelReferenceCount;
  /**
   * 拉取式认领口（SAC A1）—— `stratix_task_claim` 的唯一落点。
   *
   * why 是端口而不是 HudCommand：认领要在提交前**同步落库**、提交后**准备隔离工作区**（建 worktree），
   *   那两件事只有握着执行环与存储件的 app 层 task-service 做得成（core 零 IO）；读-判-写在它那边
   *   的一个同步段里完成（原子性由那里保证），工具不另写一套裁决。
   * 权威实现 = app/services/task-service.ts 的 `claimPullTask`。
   * 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这个键 ⇒ 工具如实报 internal_error，绝不假装领到。
   */
  readonly claimPullTask?: (request: PullClaimRequest) => Promise<PullClaimOutcome>;
  /**
   * 拉取式续租口（SAC A1）—— `stratix_task_heartbeat` 的唯一落点：给认领持有中的任务延长租约。
   * 权威实现 = app/services/task-service.ts 的 `heartbeatPullTask`；缺省口径同 claimPullTask。
   */
  readonly heartbeatPullTask?: (taskId: string) => PullHeartbeatOutcome;
  /**
   * 标签词表校验口（SAC A1）—— `stratix_task_enqueue` 的 requires / excludes（完整标签
   * `<命名空间>:<名字>`）与 kind（按 `kind:<名字>` 问）是否在受控词表里。
   *
   * why 是端口：词表归调度代码化 A0（落盘在 service 进程），协议层与工具层不认识词表。
   * 生产实现 = service/label-ports.ts 的 `createLabelValidator`，组合根（index.ts）挂到两个 host 上。
   * 缺省 = 不挂这个键 ⇒ 工具只查**形状**（`<命名空间>:<名字>`），入队不被词表卡死（stdio 等宿主）。
   * 契约：回 true = 在词表里；回 false = 不在（工具报 unknown_label，details.unknown 列出是哪些）。
   * 校验口应当是纯查询，不抛错。
   */
  readonly labelValidator?: (label: string) => boolean;
  /**
   * 拉取式结局三口（SAC B04）—— `stratix_task_complete` / `stratix_task_fail` / `stratix_task_question`
   * 的唯一落点：只对调用方持有的在办 pull 任务生效，读-判-写在 app 层 task-service 里，
   * 工具不另写一套持有校验。
   * 权威实现 = app/services/task-service.ts 的 `completePullTask` / `failPullTask` / `askPullTaskQuestion`。
   * @since task_1798510930750_72：`completePullTask` 改 async（交付复核先于终态，复核真跑验收命令）
   *   ⇒ 宿主可回 Promise；工具侧必须 await。fake 宿主回普通对象仍兼容（联合类型两头都收）。
   * 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这些键 ⇒ 工具如实报 internal_error，绝不假装收了。
   */
  readonly completePullTask?: (request: PullCompleteRequest) => PullCompleteOutcome | Promise<PullCompleteOutcome>;
  readonly failPullTask?: (request: PullFailRequest) => PullFailOutcome;
  readonly askPullTaskQuestion?: (request: PullQuestionRequest) => PullQuestionOutcome;
  /**
   * 评审裁决口（SAC C08）—— `stratix_review_submit` 的唯一落点：worker 对**自己持有的在办
   * kind=review 任务**提交结构化裁决（approve / request_changes + findings）。持有校验与
   * 结局三件是同一份（`adjudicatePullTaskHolder`），在 app 层 review-service 的一个同步段里，
   * 工具不另写一套。服务收下后暂存（进程内有界），评审任务收尾事件驱动被评审任务
   * （approve ⇒ review_passed；request_changes ⇒ 返修；用尽/读不出 ⇒ 转副驾）。
   * 权威实现 = app/services/review-service.ts 的 `createReviewService`（组合根创建并订阅总线）。
   * 缺省 = 本进程没有评审服务（stdio 等宿主）⇒ 工具如实报 internal_error，绝不假装收下裁决。
   */
  readonly reviewService?: ReviewService;
  /**
   * **项目注册表**（@since task_1797345040499_19 · project-register-r1）——
   * `stratix_project_register` / `_list` / `_update` / `_archive` 的唯一落点。
   *
   * why 是端口：注册表落盘在 service 进程的 dataDir（`<dataDir>/project-registry.json`），
   *   协议层与工具层不认识文件系统；注册校验（检出必须是 git 仓、路径不与其它项目重叠）
   *   与审计在 app 层那一份里做（见 app/services/project-registry.ts）。
   *
   * 缺省 = 本进程没有注册表（stdio 等宿主）⇒ 工具如实报 internal_error，
   *   绝不回一份「项目列表为空」冒充「真没有项目」。
   */
  readonly projectRegistry?: ProjectRegistryService;
  /**
   * **把角色登记到指定副本**（@since task_1798582816926_20 · 断点②）——
   * `stratix_character_create` 的可选 `instance_id` 的唯一落点。
   *
   * why 是端口：登记要**落库**（characters 行带 instance_id）+ **发布镜像**
   *   （驾驶面按项目取数要看得到它 ⇒ 派单守门解析得到归属）——
   *   协议层与工具层零 fs / 零 sqlite ⇒ 只能经端口（与 `projectRegistry` 同一款纪律）。
   *   权威实现 = app/services/project-role-materializer.ts 的
   *   `createProjectCharacterMaterializer`（走既有 roster 物化通道：幂等 + 容量守门齐备）。
   *
   * 缺省 = 本进程没有这条通道（stdio 等宿主）⇒ 工具如实报 internal_error，
   *   绝不假装登记成功（也不落一半：登记是全有或全无）。
   */
  readonly registerCharacterInInstance?: (
    spec: CharacterInstanceRegistrationSpec,
  ) => CharacterInstanceRegistrationOutcome;
  /**
   * goal 爬山循环服务（SAC E15）—— `stratix_goal_get` / `stratix_goal_propose` / `stratix_goal_advance`
   * 的唯一落点：get 只读；propose 只提案不采纳（暂存 latest-wins）；advance 读证据文件
   * （gates.json / C08 verdict）→ computeGoalScore → 状态机裁决 → 落库 + 轨迹 + 事件。
   * 权威实现 = app/services/goal-service.ts 的 `createGoalService`（组合根创建并挂到两个 host）。
   * 缺省 = 本进程没有 goal 服务（stdio 等宿主）⇒ 工具如实报 internal_error，绝不假装推进了一轮。
   */
  readonly goalService?: GoalMcpPort;
  /**
   * program 级 goal 编组服务（SAC W4）—— `stratix_program_create` / `stratix_program_get` /
   * `stratix_program_advance` 的唯一落点：create 建档；get 只读快照 + 叶子列表；advance 读
   * 人审证据（可选）→ 捞叶子 → 聚合裁决 → 落库 + 轨迹。
   * 权威实现 = app/services/program-service.ts 的 `createProgramService`（组合根创建并挂到两个 host）。
   * 缺省 = 本进程没有 program 服务（stdio 等宿主）⇒ 工具如实报 internal_error，绝不假装聚合了一轮。
   */
  readonly programService?: ProgramMcpPort;
  /**
   * **有序任务管线**（@since task_1798220727984_47）—— `stratix_pipeline_create` /
   *   `stratix_pipeline_query` / `stratix_pipeline_advance` 的唯一落点。
   *
   * why 是端口：管线注册表在 mission manager **实例**里（不在 WorldState —— 广播面零变化），
   *   工具层不认识 manager ⇒ 走窄口（照 programService 同款纪律）。
   * why 直指 MissionManager 的三口（Pick 窄口）：管线判据单源在 core
   *   （core/mission/mission-pipeline.ts），MCP 层只做形状翻译 —— 不另立一份服务面。
   *
   * 缺省 = 本进程没有管线写面（stdio 等宿主 / 夹具没挂）⇒ 工具如实报 internal_error
   *   （带 hint：用 gateway 宿主重试），绝不回一份「管线列表为空」冒充「真没有管线」。
   */
  readonly missionPipelines?: MissionPipelineMcpPort;
  /**
   * 编组挂起 / 恢复写面（@since task_1798476695694_22 · S3 T4 §6 组 5）——
   *   `stratix_mission` 域路由 `suspend`（@since task_1798491435656_7 · 独立 action，见
   *   tools/mission-suspend.ts）/ `resume` / `events` 的唯一落点：
   *   suspendMission（可逆挂起 + 级联 hold 名下在办任务）/ resumeMission（回 haltedFrom 原相位 +
   *   级联解冻）/ sweepHaltTimeouts（haltPolicy 到点自动恢复的一拍扫描）。
   *
   * why 是窄口端口：suspend / resume 不在总线命令对等账本（新增命令要动 core 契约文件，
   *   不在本单写范围）—— 与 missionPipelines 同款纪律（判据单源在 @stratix-rts/task-engine
   *   的相位机，实现见 mcp/hold-writer.ts 的 createMissionLifecycleWriter）。
   * 缺省 = 宿主没挂写面（stdio 等夹具）⇒ 工具如实报 internal_error，绝不假装挂起过。
   */
  readonly missionLifecycle?: MissionLifecycleWriter;
  /**
   * 角色任务挂起 / 恢复写面（@since task_1798476695694_22 · S3 T4 §6 组 7）——
   *   `stratix_task` 域路由 `hold` / `resume` 的唯一落点：holdTask（status 原值不动 + hold 留痕）/
   *   resumeTask（清账回原态）。裁决单源在 task-engine 相位机（applyTaskAction 的 hold /
   *   hold-resume），实现见 mcp/hold-writer.ts 的 createTaskLifecycleWriter。
   * 缺省 = 宿主没挂写面 ⇒ 工具如实报 internal_error。
   */
  readonly taskLifecycle?: TaskLifecycleWriter;
  /**
   * 副驾事件档案的追加口（SAC D11 管线；W1 扇出闸用）—— 拦下的入队发一份 `fanout_blocked`
   * 事件包，落 `<dataDir>/copilot-events.jsonl`（`GET /api/copilot-events` 读同一份）。
   *
   * why 是端口：档案落盘在 service 进程（dataDir 归它管），协议层与工具层不认识文件；
   *   生产实现 = 组合根创建的 CopilotEventsArchive（goalService 的 emitEvent 与读口共用同一实例）。
   * 缺省 = 本进程没有事件档案（stdio 等宿主）⇒ 拒绝照常返回，只是不发事件包（不留痕 ≠ 没拦）。
   * 契约：append 是 fire-and-forget（调用方 void + 兜底 catch，写失败不改变回执）。
   */
  readonly copilotEvents?: { readonly append: (packet: CopilotEventPacket) => Promise<void> };
  /**
   * 视觉理解只读口（@since task_1797212020026_48，mission_1796617749504_76）——
   * `stratix_vision_describe` 的唯一落点：读一张**白名单内**的图片 → 问视觉模型一个具体问题 → 回描述文本。
   *
   * why 是端口：读盘（白名单校验、魔数、字节上限）与网关调用（凭据、超时、错误码翻译）
   *   都在 app 层服务里 —— 协议层与工具层不认识文件系统，也不该知道网关长什么样。
   * 权威实现 = app/services/vision-describe-service.ts 的 `createVisionDescribeService`。
   *
   * 缺省 = 宿主没注入这个口（stdio 等）⇒ 工具层用同款语义惰性造一份（按 env / 本机配置），
   *   造不出凭据就如实回 internal_error（no_credentials），绝不回一句编出来的描述。
   */
  readonly visionDescribe?: VisionDescribeService;
  /**
   * 交付合并口（@since task_1797327504494_37，v1.64）—— `stratix_delivery_merge` 的唯一落点：
   *   门禁证据核对通过后，对交付分支跑 `git merge --no-ff` 并回基线（fail-closed：working tree
   *   不干净就停手；失败**保留现场**，绝不 stash / checkout / reset）。
   *
   * why 是端口：合并要真的跑 git（child_process）+ 认 working tree 现场，MCP 工具层零 fs /
   *   零子进程（协议层不认识执行环）—— 权威实现在 stratix-gateway/service/delivery-merge-node.ts
   *   的 `createDeliveryMergeNode`（spawnSync + 超时 + 可注入 runner），组合根接线见
   *   stratix-gateway/index.ts 的 mcpHost 构造。
   *
   * 契约：
   *   - **串行化归工具层** —— 同一 git 仓的合并动作在工具层经进程内 promise 链串行（同一时刻
   *     只有一个合并在跑），端口实现本身无锁无共享态；
   *   - 实现对「合并失败的现场」**只保留不清洗** —— 回执带 outcome='failed' + detail（死因
   *     摘要）+ scene（现场目录），不抛错；工具层据此转 illegal_transition（failed_is_truth）；
   *   - 审计（delivery-merges-audit.jsonl）由工具层照 discard 审计同一套纪律记（先动作后审计、
   *     append-only ≤ 500 行滚动）；
   *   - 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这个键 ⇒ 工具如实报 internal_error
   *     （hint「走与 service 同进程的 HTTP /mcp 端点」），绝不假装并了。
   */
  readonly mergeDelivery?: (input: {
    readonly branch: string;
    readonly baseCommit: string;
    /**
     * **承接副本 id**（@since task_1798740693928_4）—— 这条交付**登记在哪个项目副本**里
     *   （信封 instanceId = 落库那份 `character_tasks.instance_id`）。
     *
     *   why 必须透传：并回根按「**任务登记的目标仓事实**」选（world 交付并回 world 检出，
     *   绝不并回 server 集成根）—— 而任务行上持久化的目标仓事实就是**承接 instance**
     *   （显式 `target_repo` 声明没落任务记录；task-engine 的 TaskWorkspaceSpec 是禁改区）。
     *   缺省（undefined / null）⇒ 落盘侧照既有口径走（活跃实例的项目根），既有行为逐字不变。
     */
    readonly instanceId?: string | null;
    /**
     * **派单面显式声明的目标仓**（@since task_1798740693928_4；可选）——
     *   只作**声明校验 / 兼容补充**：登记事实（instance ⇒ 注册表 ⇒ 目标仓）仍是默认。
     *   缺省 ⇒ 落盘侧按登记事实解析。词表外的值不算声明（与落盘侧既有口径一致）。
     */
    readonly targetRepo?: TargetRepo | null;
    /**
     * 交付头提交（信封 workspace.headCommit）—— 透传给落盘侧做**同树幂等**判定
     *   （@since task_1797523891956_9：交付头树 == 当前 HEAD 树 ⇒ already_merged）。
     *   判定逻辑只在落盘侧一份，工具层只透传（不复制判定）。
     */
    readonly headCommit?: string | null;
    /**
     * **supersede 快速放行道**（可选；@since task_1798560169407_3）—— 调用方显式裁决
     *   「这份交付不做真合并，直接记 superseded 终态」时传 true；落盘侧零 git 动作直接回
     *   `outcome:'superseded'` 的回执（排除事实由工具层落废弃账本，不在这里）。
     *   缺省（undefined / null / false）⇒ 既有合并行为逐字不变。判定只在落盘侧一份，
     *   工具层只透传（不复制判定）。
     */
    readonly supersede?: boolean | null;
    /**
     * 显式复核裁决的留痕上下文（可选；@since task_1798569526236_40 · R2）—— `stratix_delivery_merge`
     *   `review_override=true` 强开资格门（verification_failed 形态）时，工具层把复核证据随入参带下来。
     *   **端口实现不因它放宽任何守卫**（dirty / detached / docs 路由 / 幂等门照旧）、合并动作一字不变；
     *   它只是「这次合并带着显式裁决」这一事实在端口契约上的如实声明。
     *   缺省（不给 / null）⇒ 既有调用形状逐字不变。
     */
    readonly reviewOverride?: DeliveryReviewOverrideEvidence | null;
  }) => Promise<DeliveryMergeReceipt>;
  /**
   * 交付**登记头 ↔ 分支 tip 一致性只读探针**（可选；@since task_1798616313701_50）——
   *   `stratix_delivery_merge` 的**并回资格门**用它在**动手之前**问一次：
   *   「并回的那份东西」是不是**恰好**是「复核 / 登记过的那份」（信封 workspace.headCommit vs
   *   并回落点里交付分支 `refs/heads/<branch>` 的 tip）。
   *
   * why 需要它（实证 task_1798598851410_1）：登记 head=0a334e6a、分支 tip=63e5abc2 —— tip 独含
   *   正式报告与 L0/L3 原始产物；只看登记头的并回闸会把**没复核过**的提交并进主线，而台账与
   *   复核证据记的却是登记头（账面与实物对不上）。
   *
   * 契约：
   *   - **只读**（零 git 写动作：不并回、不改引用、不动工作树、不落台账）；
   *   - **判定只有一份**（@stratix-rts/task-engine 的 `judgeDeliveryHeadTip`）—— 本端口只透传
   *     verdict，不复制判定；
   *   - **两个入口同尺**：dry_run 预检与真合并拿到的是同一个 verdict；
   *   - 缺省（undefined）= 本进程没这个探针（stdio 等宿主）⇒ 工具层如实报「判不了」且**不阻断**
   *     （判不了 ≠ 判没了；既有形态不得改变）。
   */
  readonly deliveryHeadTip?: (input: {
    readonly branch: string;
    readonly baseCommit: string;
    readonly headCommit: string | null;
    /**
     * 承接副本（@since task_1798740693928_4）—— 闸的**并回落点**按这条交付登记的事实选：
     *   world 交付 ⇒ 拿 world 检出比 tip（拿 server 仓比 = 拿错仓的事实当并回落点的事实）。
     *   缺省 / null ⇒ 沿缺省口径（活跃实例的项目根）。
     */
    readonly instanceId?: string | null;
  }) => DeliveryHeadTipVerdict | null;
  /**
   * 发版部署口（@since task_1797327504494_37，v1.64）—— `stratix_release_deploy` 的唯一落点：
   *   重启本实例（走显式注册的 pid 登记通道；**自己的 pid 永不杀**——重启自己不可能）+
   *   health.commit 固定预算核对 + 结构化回执；核对失败**保留现场**（实例停在用户停下的地方）。
   *
   * why 是端口：重启要真的发进程通道（spawn）+ 轮询 health（fetch），MCP 工具层零子进程 /
   *   零网络 —— 权威实现在 stratix-gateway/service/release-deploy-node.ts 的
   *   `createReleaseDeployNode`（ownPid 必传 + 可注入 runner / fetchFn），组合根接线见
   *   stratix-gateway/index.ts 的 mcpHost 构造。
   *
   * 契约：
   *   - **幂等动作端**（再发一次就把没接住的核对补上；健康且提交已核对通过⇒ 通道不重发），
   *     **不是**「每次都把进程杀了重启」；
   *   - 回执三态可读：restarted（通道发没发出去）/ observedCommit（health 核对到的运行中
   *     提交）/ commitMatched（与期望比对；没给期望或没观察到 = null）—— 失败时
   *     detail 是面向人的一句话死因，不抛错；
   *   - 审计（release-deploys-audit.jsonl）由工具层照 discard 审计同一套纪律记；
   *   - 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这个键 ⇒ 工具如实报 internal_error
   *     （hint「走与 service 同进程的 HTTP /mcp 端点」），绝不假装发过版。
   */
  readonly releaseDeploy?: (input: {
    readonly expectedCommit?: string;
    readonly actor: string;
    readonly projectRoot: string;
  }) => Promise<ReleaseDeployReceipt>;

  /**
   * 发版漂移读口（@since task_1797886721654_14）—— `stratix_release_drift` 的数据面：
   * 运行中实例的提交（与 health.commit 同源）vs origin/master 的落后合并清单。
   *
   * why 是**端口**：git 只读命令要跑在有仓检出的宿主里（工具层零子进程 ——
   *   mcp/tools/release.ts 只投影端口给的快照）；漂移是**活事实**（随 origin/master 前移而变），
   *   不是开机快照，所以不能挂在 reconcile_report 那类一次性内存快照上。
   *
   * 权威实现 = stratix-gateway/service/release-drift-node.ts 的 `createReleaseDriftNode`
   *   （只读 git：rev-parse / merge-base --is-ancestor / log；**绝不 fetch**）。
   * 缺省 = 本进程没有仓检出（stdio 等宿主）⇒ 不挂这个键 ⇒ 工具如实报 internal_error，
   *   绝不回「清单为空 + 计数 0」冒充同步。
   */
  readonly releaseDrift?: () => Promise<ReleaseDriftOutcome>;

  /**
   * 服务端版本发现口（@since task_1797448002857_5 · Agent 兼容 P0-5）—— world_snapshot
   * 的 `server` 段数据面：把「这面工具面跑的是哪个构建 / 什么时候起的 / 有几件工具」
   * 一次说清，外部 agent 不必翻日志猜版本。
   *
   * why 是端口：buildId（注入指纹 / git commit）与启动时刻是**宿主进程**的事实，工具层
   * 不该自己读 env / 跑 git —— 组合根已经在 captureRuntimeIdentity 里拿过一次，端口只透传。
   * 缺省 = 不挂这个键 ⇒ world_snapshot 不发 `server` 段（回执形状逐字不变）。
   */
  readonly serverIdentity?: () => {
    /** 构建指纹：STRATIX_BUILD_ID 注入优先，缺省 git commit；拿不到 ⇒ null（工具层兜 'unknown'）。 */
    readonly buildId: string | null;
    /** 进程启动时刻（epoch ms）。 */
    readonly startedAt: number;
    /** 注册表工具件数（tools/list 会列出的件数）。 */
    readonly toolCount: number;
  };
}

/**
 * goal 服务暴露给 MCP 层的最小面（SAC E15）：结构上就是 app 层 GoalService 的只读子集
 * （describeGoal / proposeGoal / advanceGoal）+ closeGoal（@since task_1798476695694_22 ·
 * S3 T4 §6 组 6 goal.close）+ attachGoal（@since task_1798493815034_10 · 发版验收缺口 B ·
 * goal.attach —— 挂 goal 的工具面入口，判据与 CLI `stratix goal set` 同源）——
 * 用 Pick 保持单一事实源，工具层拿不到多余口。
 */
export type GoalMcpPort = Pick<
  GoalService,
  'describeGoal' | 'proposeGoal' | 'advanceGoal' | 'closeGoal' | 'attachGoal'
>;

/**
 * program 编组服务暴露给 MCP 层的最小面（SAC W4）：结构上就是 app 层 ProgramService 的三口
 * （createProgram / describeProgram / advanceProgram）—— attachTask 是服务面 / 编组入口缝，
 * **不进 MCP 端口**（合同工具面三件，挂叶子经服务面）。
 */
export type ProgramMcpPort = Pick<
  ProgramService,
  'createProgram' | 'describeProgram' | 'advanceProgram'
>;

/**
 * 有序管线暴露给 MCP 层的最小面（@since task_1798220727984_47）：结构上就是 core
 *   MissionManager 的三口（create / query / advance）—— 判据单源在 core，MCP 层只做翻译；
 *   export/import 是持久化面（落盘件）的口，**不进 MCP 端口**（工具面三件，与 program 同款纪律）。
 */
export type MissionPipelineMcpPort = Pick<
  MissionManager,
  'createPipeline' | 'listPipelines' | 'getPipeline' | 'advancePipeline'
>;

/**
 * 一次 MCP 调用的**传输层上下文**（SAC A3）—— 协议层不认识 HTTP / express，传输层只把它需要的
 * 请求级事实按这里的形状交过来。stdio 等没有头的传输不传。
 * 当前只有一个字段：`Authorization` 头原文（中央 scope guard 据此解析 principal；传输层只转交、不解析）。
 */
export interface McpCallContext {
  readonly authorization?: string;
}
