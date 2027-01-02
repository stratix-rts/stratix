/**
 * 文件职责：数据面端口的生产实现 —— 把 MCP 接到 **core 总线 + core store + SQLite 投影**上。
 * 输入：McpHost 的四个方法调用（读世界态 / 投递 HudCommand / 读任务全文输出 / 跑一轮角色对话）。
 * 输出：core 的 WorldState 快照；core 总线上的命令；SQLite tasks 表里的输出全文；一轮对话的结果。
 * 禁止事项：
 *   1. 在这里自己记状态（自己记一张表做分页 / 缓存）—— 一旦如此，MCP 的视图会和战场漂移，
 *      而 MCP 是没有人看的那一侧，漂移不会有人发现（docs/MCP-SPEC.md §3.1）；
 *   2. 绕过 core 总线直接改 store —— 写操作必须走 HudCommand，由 core 状态机裁决；
 *   3. 把任务全文回灌进 WorldState —— 全文只从 SQLite 读，状态里只有摘要；
 *   4. 依赖具体传输 —— 本文件与 stdio / HTTP 无关（两种模式共享同一份 handler）。
 */

// M1-a：契约类型改从 @stratix/contracts 读。
import type { EvalOptimizeLoopReader, TaskResultService } from '@stratix/contracts';
import type { ExecutionSiteState } from '@stratix-rts/task-engine';

import type { ContextFileStore } from '../../app/services/context-file';
import type { PendingContractQuestionsReading } from '../../app/services/dispatch-contract-question';
import type { PoolUsageTaskFact } from '../../app/services/dispatch-instance-stagger';
import type { DispatchPolicyService } from '../../app/services/dispatch-policy-service';
import type { DispatchPumpSnapshot } from '../../app/services/dispatch-pump-service';
import type { GapLedger } from '../../app/services/gap-ledger';
import type { CapabilityStore } from '../../app/services/persistence/capability-store';
import type { SqliteDatabaseLike } from '../../app/services/persistence/game-save-dao';
import {
  ensureInstanceMirror,
  readInstanceWorldState,
} from '../../app/services/persistence/instance-loader-mirror';
import type { LabelStore } from '../../app/services/persistence/label-store';
import { createNodeMemoStore, type MemoStore } from '../../app/services/persistence/memo-store';
// 写面调用方名单（mission_1798519797778_147 · caller-guard）：缺省装配从环境解析 —— 与
//   A34 端点 token 的 resolveMcpAuthConfig 同款「显式入参优先、环境变量后备」口径。
import { resolveMcpWriteCallerConfig } from './caller-guard';
import { createSessionReader } from '../../app/services/persistence/session-reader';
import {
  listInFlightTasksAcrossInstances,
  loadTaskById,
  loadTaskByIdempotencyKey,
  type PersistedTaskRecord,
} from '../../app/services/persistence/task-record-dao';
import type { ResidualAdoptionOutcome } from '../../app/services/persistence/task-world-adoption';
import type { ProjectRegistryService } from '../../app/services/project-registry';
import type {
  ProjectCharacterRegistration,
  ProjectCharacterSpec,
} from '../../app/services/project-role-materializer';
import type { RequirementGateLedger } from '../../app/services/requirement-gate';
import type { ReviewService } from '../../app/services/review-service';
import { resolveRuntimePaths } from '../../app/services/runtime-paths';
import type { TaskClaimCredentialService } from '../../app/services/task-claim-credential';
import type { TaskDriverService } from '../../app/services/task-driver';
import type {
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
  SteerDeliveryOutcome,
} from '../../app/services/task-service';
import { createNodeTeamIdempotencyStore } from '../../app/services/team-idempotency-store';
import { createUsageLedger } from '../../app/services/usage-ledger-node';
import { createUsageLedgerReader, type UsageLedgerReader } from '../../app/services/usage-reading';
import {
  associateMissionTokenHistory,
  type MissionTokenHistoryPort,
  type MissionTokenHistorySample,
  type MissionTokenHistoryTask,
} from '../../app/services/worker-record';
import { emitCommand } from '../../core/bus';
import type { LabelReferenceCount } from '../../core/labels';
import { createMissionManager } from '../../core/mission';
import type { CopilotEventPacket } from '../../core/needs-you/event-packet';
import type { SessionReadPort } from '../../core/session/types';
import { worldStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { TeamIdempotencyLedger } from '../../core/team/idempotency';
// 挂起 / 恢复写面（@since task_1798476695694_22 · S3 T4 §6 组 5/7）：窄口工厂与缺省落库通路。
import {
  createDefaultTaskPersist,
  createMissionLifecycleWriter,
  createTaskLifecycleWriter,
} from './hold-writer';
import { DEFAULT_INSTANCE_ID, type CharacterView, type HudCommand, type ProjectInstanceId } from '../../core/types';
import { getDatabase } from '../../stratix-database';
import type { DeliveryMergeReceipt } from '../../stratix-gateway/service/delivery-merge-node';
import type { ReconcileDeathReceipt } from '../../stratix-gateway/service/reconcile-death-channel';
import type { ReleaseDeployReceipt } from '../../stratix-gateway/service/release-deploy-node';
import type { ReleaseDriftOutcome } from '../../stratix-gateway/service/release-drift-node';
import { readTaskOutputFromDb } from '../service/storage';
import type { TaskOutputActivityReading } from '../service/task-output-activity';
import type {
  TaskPathAuthorizationInput,
  TaskPathAuthorizationOutcome,
} from '../service/task-path-authorization';

import type { ReconcileReportSnapshot } from './reconcile-report';
import type { DeliveryCommitGateProbe , ExtraRepoAuditProbe, ExtraRepoBaselineCapture, EvalOptimizeDecisionPort , GoalMcpPort , AtlasMcpHost, ChatRoundOutcome, McpBranchAvailability, McpHost, MissionAggregateSettler, MissionLineageReevaluator, ProgramMcpPort, SessionEventArchiveReadPort, TaskReferenceFileProbe, TaskOrphanSettleOutcome, WipBaseProbe, WipTouchedFilesProbe } from './types';


export interface CoreMcpHostOptions {
  /** 状态持有者；缺省 = core/store 的 worldStore 单例（与 hud / world 两侧同一份世界态）。 */
  readonly store?: CoreStore;
  /** 命令投递口；缺省 = core/bus 的 emitCommand（core runtime 消费后落状态机）。 */
  readonly dispatch?: (command: HudCommand) => void;
  /** 任务全文输出读取口；缺省 = SQLite 的 character_tasks 表。 */
  readonly readTaskOutput?: (taskId: string) => Promise<string | null>;
  readonly findTaskByIdempotencyKey?: (key: string) => Promise<PersistedTaskRecord | null> | PersistedTaskRecord | null;
  /**
   * 按 id 查在档角色（store 里没有 ⇒ characters 表），接到 `host.findCharacterRecord`
   * （@since mission_1796650494948_11 R2）。缺省 = 不挂这个键（角色守门的行为逐字不变）。
   */
  readonly resolveCharacter?: (characterId: string) => CharacterView | undefined;
  /**
   * 限流熔断器的只读快照（@since task_1797090875678_1），接到 `host.rateLimitSnapshot`：
   * 派单**受理前**据此做熔断前置拒绝（通道冷却中 ⇒ 拒收 + retryAfterMs，零副作用）。
   * 生产实现 = app 层 task-service 的 `rateLimitSnapshot()`（权威熔断态只有那一份）。
   * 缺省 = 不挂这个键 ⇒ 派单行为逐字不变（没有执行环的宿主）。
   */
  readonly rateLimitSnapshot?: () => TaskRateLimitSnapshot;
  /**
   * **工作区分支可用性探针**（@since task_1797096446632_29）—— 接到 `host.branchAvailability`：
   * 派单**受理前**据此做分支前置校验（指定分支已存在 ⇒ 零副作用拒收；R2 判据 @since task_1797100435829_3）。
   * 生产实现 = app 层 `probeBranchAvailability`（git + 工作区登记处的只读探针，
   * 见 app/services/task-workspace-lifecycle-node.ts）。
   * 缺省 = 不挂这个键 ⇒ 派单行为逐字不变（没有执行环 / 没有 git 的宿主）。
   */
  readonly branchAvailability?: (input: {
    readonly branch: string;
    readonly characterId?: string;
  }) => Promise<McpBranchAvailability>;
  /**
   * **续 WIP 触点枚举探针**（@since task_1797257833770_50）—— 接到 `host.wipTouchedFiles`：
   * 派单**受理前**据此做「续 WIP 预检」（同一 baseCommit 上 `touched − allowedPaths`
   * 差集非空 ⇒ 零副作用拒收；显式 allowForeign 放行并留痕）。
   * 生产实现 = stratix-gateway/service/wip-touched-files.ts（git + 工作区登记处的只读探针）。
   * 缺省 = 不挂这个键 ⇒ 派单行为逐字不变（没有执行环 / 没有 git 的宿主）。
   */
  readonly wipTouchedFiles?: WipTouchedFilesProbe;
  /**
   * **续 WIP 基点解析口**（@since task_1797841741629_8）—— 接到 `host.wipBase`：
   * 派单带 `continueFromTaskId` 时据此解析「登记处的 WIP 快照提交」当新任务基点
   * （解析不出 ⇒ 零副作用拒收并指路改用 base-ref）。
   * 生产实现 = stratix-gateway/service/wip-base.ts（登记处 + git 的只读解析口）。
   * 缺省 = 不挂这个键 ⇒ 不带 continueFromTaskId 的派单行为逐字不变。
   */
  readonly wipBase?: WipBaseProbe;
  /**
   * **交付提交态守卫**（@since task_1797555065214_35）—— 接到 `host.deliveryCommitGate`：
   * worker 报交付（`stratix_task_complete`）**之前**先问一句「工作区的改动有没有落成提交」——
   * 工作区压着未提交改动、而 HEAD 仍停在登记基点 ⇒ 拒绝收付并给出「如何正确交付」的指引
   * （实证 task_1797552253533_23：改动全留在未提交工作区，交付门照样跑完、
   * 血统检查随后失真）。
   * 生产实现 = stratix-gateway/service/delivery-commit-gate.ts（git + 工作区登记处的只读探针）。
   * 缺省 = 不挂这个键 ⇒ 交付行为逐字不变（没有执行环 / 没有 git 的宿主）。
   */
  readonly deliveryCommitGate?: DeliveryCommitGateProbe;
  /**
   * **附加可写仓的基线采集口**（@since task_1797886639168_12 · m4）—— 接到 `host.extraRepoBaseline`：
   * 派单合同点名了 `workspace.extra_rw_paths` 时，派单**当场**给每个附加仓采一份基线
   * （HEAD + 当时已脏的路径）。共享检出的存量脏文件不算本单的改动 —— 只有派单时的
   * 快照能当归属的分界线。
   * 生产实现 = stratix-gateway/service/extra-repo-audit.ts（只读探针 + sidecar 落盘）。
   * 缺省 = 不挂这个键 ⇒ 派单行为逐字不变（没有执行环 / 没有 git 的宿主）。
   */
  readonly extraRepoBaseline?: ExtraRepoBaselineCapture;
  /**
   * **附加可写仓的改动审计口**（@since task_1797886639168_12 · m4）—— 接到 `host.extraRepoAudit`：
   * worker 报交付时，对合同点名的每个附加仓扫改动（提交面 + 脏污面），按合同声明判越界，
   * 并把「计数 + 明细路径」落进审计留痕（零改动如实记零）。
   * 生产实现 = stratix-gateway/service/extra-repo-audit.ts（只读探针 + 留痕落盘）。
   * 缺省 = 不挂这个键 ⇒ 交付行为逐字不变（没有执行环 / 没有 git 的宿主）。
   */
  readonly extraRepoAudit?: ExtraRepoAuditProbe;
  /**
   * 残单收编口（@since task_1797086285215_18）—— 接到 `host.adoptResidualTask`：
   * 把「账本里在办、世界态里没有」的行收编进世界态（三口径对齐用）。
   * 缺省 = 不挂这个键 ⇒ 工具行为逐字不变（没有账本通路的宿主）。
   */
  readonly adoptResidualTask?: (taskId: string) => ResidualAdoptionOutcome;
  /** 同进程任务结果读口；stdio 等无 service 的宿主不挂。 */
  readonly taskResults?: TaskResultService;
  /**
   * **未裁决合同提问读口**（@since task_1797841297758_5）—— 接到 `host.pendingContractQuestions`：
   *   `stratix_task_status` 的 `pending_questions` 段用（实时读工作区提问文件现场）。
   *   生产实现 = app 层 `createPendingContractQuestionReader`（组合根接线见
   *   stratix-gateway/index.ts）。缺省 = 不挂这个键 ⇒ `pending_questions` 恒空数组（行为逐字不变）。
   */
  readonly pendingContractQuestions?: (
    taskId: string,
  ) => Promise<PendingContractQuestionsReading | null>;
  /**
   * **任务输出活动读口**（@since task_1797857393388_25 · mission_1797857356161_36）—— 接到
   *   `host.taskOutputActivity`：`stratix_task_status` 的 `output_activity` 段用
   *   （「这条任务最近一次被观测到还在产出」的时刻 ⇒ 派单方能算出输出冻结了多久）。
   *   生产实现 = gateway 组合根持有的进程内有界台账（service/task-output-activity.ts）。
   *   缺省 = 不挂这个键 ⇒ `output_activity` 恒 null（= 未知，行为逐字不变）。
   */
  readonly taskOutputActivity?: (taskId: string) => TaskOutputActivityReading | null;
  /**
   * **交付血统探针**（@since task_1797175679268_3）—— 接到 `host.deliveryLineage`：
   *   已完成交付是否已并回基线的只读判定（stratix_unmerged_deliveries 工具与 needs_you 的
   *   task_results 源共用同一实例——正结论缓存跨调用存活）。
   *   生产实现 = app 层 `createGitDeliveryLineageProbeNode`（git merge-base + 超时 + 正结论缓存，
   *   见 app/services/delivery-lineage-node.ts），组合根在 stratix-gateway/index.ts 的 mcpHost
   *   构造处挂。缺省 = 不挂这个键 ⇒ 未并回判定整路缺席（工具 internal_error / needs_you 如实
   *   not_available），宿主行为逐字不变。
   */
  readonly deliveryLineage?: (headCommit: string, baseCommit: string) => boolean | null;
  /**
   * **交付血统重评口**（@since mission_1797347877314_48 · R3）—— 接到 `host.missionLineageReevaluator`：
   *   待复核态里「唯一未过检查点是交付不在 master 血统」的编组任务，在读路径上重新问一遍血统，
   *   已并回 ⇒ 受控推进 awaiting_review → done。
   *
   *   生产实现 = 组合根给的 core mission manager 窄口（src/stratix-gateway/index.ts 挂 service.mission ——
   *   与 stratix_mission_complete 走的是同一条相位机与同一道门）。
   *   缺省 = 不挂这个键 ⇒ 血统重评整路缺席（读路径行为与此前逐字不变）。
   */
  readonly missionLineageReevaluator?: MissionLineageReevaluator;
  /**
   * **聚合放行结算口**（@since task_1797656063636_3）—— 接到 `host.missionAggregateSettler`：
   * decompose 拆出的无角色任务父单，聚合门全绿（allowed=true 且无挡门子单）时在读路径上
   * 受控推进 running → awaiting_review（落点与角色任务完成回报的自动收尾相同；
   * done 仍只认显式 stratix_mission_complete）。
   *
   *   生产实现 = 组合根给的 core mission manager 窄口（src/stratix-gateway/index.ts 挂
   *   service.mission.settleMission —— 与角色任务回报走的是同一个 settle 通路）。
   *   缺省 = 不挂这个键 ⇒ 聚合放行整路缺席（读路径行为与此前逐字不变）。
   */
  readonly missionAggregateSettler?: MissionAggregateSettler;
  /** 编组 token 历史读口；缺省时由 taskResults + usage 账本组成，无法组成则降级 unknown。 */
  readonly missionTokenHistory?: MissionTokenHistoryPort['readMissionTokenHistory'];
  /**
   * usage 账目读口（SAC L2 · v1.60）—— 接到 `host.readUsageLedger`：`stratix_usage_list` 的唯一数据面。
   * 缺省时由 taskResults + usage 账本组成（有 taskResults 才装，与 missionTokenHistory 同款）；
   * 组不成的宿主（stdio 等无 service）不挂这个键 ⇒ 工具如实报 internal_error，行为逐字不变。
   */
  readonly readUsageLedger?: UsageLedgerReader['readUsageLedger'];
  /** usage 账本目录；缺省与 gateway 一样走 resolveRuntimePaths()。 */
  readonly dataDir?: string;
  /**
   * 建队幂等账（@since task_1798860272026_1 · mission_1798860184562_1），透传到 `host.teamIdempotency`：
   * `stratix_team_bootstrap` 与 `stratix_team_wizard` 共用的**唯一**幂等真源。
   *
   * 缺省 = 按 dataDir 现场装一份 Node 文件账（`<dataDir>/team-idempotency.json`，原子替换写）——
   *   与备忘录存储 / usage 账目读口同款缺省组装口径。显式注入优先（单测用替身驱动失败分支）。
   */
  readonly teamIdempotency?: TeamIdempotencyLedger;
  /**
   * 备忘录存储（@since v3.3，task_1797477892077_1 · 三层分域备忘录）—— 接到 `host.memo`：
   * 副驾面四件备忘录工具（列 / 读 / 写 / 删）的唯一落点。
   * 缺省 = 按 dataDir 现场装一份 Node 实现（与 missionTokenHistory / usage 账目读口同款
   *   缺省组装口径）—— 备忘录是纯文件面，没有可写落点的宿主只能如实报 internal_error。
   */
  readonly memo?: MemoStore;
  /**
   * 写面调用方名单（mission_1798519797778_147 · caller-guard）：**显式入参优先**，环境变量
   *   `STRATIX_MCP_CALLER`（逗号分隔）后备。配置了 ⇒ 写面工具（readOnly === false）要求
   *   `Authorization: Bearer <调用方身份>`，受理的写面调用把身份追加进缺口账本；
   *   未配置（两处都没有）⇒ 不挂这个键 ⇒ 写面鉴权整体缺席，行为与此前逐字一致。
   *   测试注入：传 `env: { STRATIX_MCP_CALLER: undefined }` 可屏蔽宿主环境的真实变量。
   */
  readonly mcpWriteCallers?: readonly string[];
  /** 写面调用方名单的环境后备（缺省 process.env；测试注入隔离用）。 */
  readonly mcpWriteCallerEnv?: Record<string, string | undefined>;
  readonly drivers?: TaskDriverService;
  readonly defaultDriver?: string;
  /**
   * 受控停止端口（@since task_252）—— 停止在跑 / 待批准的角色任务。
   *
   * 生产实现 = app 层 task-service 的 `stopTask`（权威语义只有那一份：它握着 AbortController
   *   与 transport 现场）。缺省 = 本进程没有执行环 ⇒ 工具如实报 internal_error，
   *   绝不"改个状态就算停掉了"（那会留下一条死任务 + 还在跑的进程）。
   */
  readonly stopTask?: (taskId: string, reason: string) => Promise<TaskStopOutcome>;
  /**
   * **执行体在场只读探针**（@since task_1797792082052_2 · mission_103 SPEC P1）。
   *
   * 生产实现 = app 层 task-service 的 `taskExecutionSite`（权威语义只有那一份：它握着
   *   `activeRuns` 与认领租约）。缺省 = 本进程没有这个探针 ⇒ 工具层按「判不了」处理
   *   （孤儿收尾不生效，行为与现状逐字不变）。
   */
  readonly taskExecutionSite?: (taskId: string) => Promise<ExecutionSiteState>;
  /**
   * **孤儿任务受控收尾**（@since task_1797792082052_2 · mission_103 SPEC P1）——
   * 把「执行体已死、仍写着 running」的任务落 failed。
   *
   * why 默认就在本文件装（不接外部注入）：收尾要走 core 的**任务写面**（相位裁决只有那一份），
   *   而本文件已经用同一份 store 构造了 `taskWriter`（core 的 task manager，代位拒收走的就是它）
   *   ⇒ 收尾与代位拒收共用**同一个**写面，语义天然一致。
   * 缺省 = 没有任务写面（纯读宿主）⇒ 工具如实报「本进程没有这条收尾通道」。
   */
  readonly settleOrphanTask?: (taskId: string, reason: string) => Promise<TaskOrphanSettleOutcome>;
  /**
   * **运行中追加一条指令**口（mission_1797008960193_18 S3 / mission_1797015750171_1 R2）——
   * 外部 driver 唯一的 steer 入口。
   *
   * 生产实现 = app 层 task-service 的 `steerTask`（权威语义只有那一份：它握着 AbortController
   *   与会话 id 台账，追加 = 中止当前轮再接一轮）。缺省 = 本进程没有执行环 ⇒ 工具如实报
   *   internal_error，绝不「改个状态就算追加过了」（那会让 worker 拿着旧口径继续跑）。
   */
  readonly steerTask?: (taskId: string, instruction: string, by: string) => Promise<TaskSteerOutcome>;
  /**
   * **运行中延长墙钟**口（steer 延时模式，@since task_1797841281754_3）——
   * `stratix_task_steer` 的第三分支（`timeout_ms` + `reason`）的数据面。
   * 生产实现 = app 层 task-service 的 `extendTaskTimeout`（权威语义只有那一份）。
   * 缺省 = 本进程没有执行环 ⇒ 工具如实报 internal_error，绝不假装延长成功。
   */
  readonly extendTaskTimeout?: (
    taskId: string,
    timeoutMs: number,
    reason: string,
    by: string
  ) => Promise<TaskTimeoutExtendOutcome>;
  /**
   * steer 投递结局读口（task_1797364262794_1）—— `stratix_task_steer` 受理回执
   * `deliveryOutcome` 字段的数据面。生产实现 = app 层 TaskService 的同名读口（受理登记 →
   * 续轮投递现场落账 → 消费）。缺省不挂这个键 ⇒ 工具回执 `deliveryOutcome` 如实 null。
   */
  readonly steerDeliveryOutcome?: (taskId: string) => Promise<SteerDeliveryOutcome | null>;
  /**
   * 跨重启对账判死回执读口（task_1797404420493_35）—— `stratix_task_status`
   * `reconcile_death` 字段的数据面。生产实现 = gateway 组合根（index.ts）在 restore
   * 对账后持有的有界内存快照（≤200 条）。缺省不挂这个键（stdio 等宿主没跑对账通道）
   * ⇒ 工具回执**如实不带** `reconcile_death` 字段，行为逐字不变。
   */
  readonly taskReconcileDeaths?: (taskId?: string) => Promise<ReconcileDeathReceipt[] | null>;
  /**
   * 跨重启工作区对账报告读口（task_1797418339990_4）—— `stratix_reconcile_report`
   * 的数据面。生产实现 = gateway 组合根（index.ts）在 restore 对账后捕获的有界内存快照
   * （各桶 ≤200 裁最旧）。缺省不挂这个键（stdio 等宿主没跑对账通道）⇒ 工具如实报
   * internal_error，行为逐字不变。
   */
  readonly taskReconcileReport?: () => Promise<ReconcileReportSnapshot | null>;
  /**
   * 调度泵快照读口（@since task_1797849834803_21）—— 接到 `host.dispatchPumpSnapshot`：
   * `stratix_queue_status` 的池容量段据此读各池在办数与上限（泵真实约束的读面）。
   * 生产实现 = 组合根挂 `() => booted.service.dispatchPump?.snapshot() ?? null`。
   * 缺省 = 不挂这个键（stdio 等宿主没接泵）⇒ 工具按「池容量不可知」如实投影，行为可预期。
   */
  readonly dispatchPumpSnapshot?: () => DispatchPumpSnapshot | null;
  /**
   * 交付并回口（@since task_1797332795253_52 · v1.64）—— `stratix_delivery_merge` 的执行面。
   *
   * 生产实现 = `createDeliveryMergeNode({ cwd: () => booted.resolveDispatchRoot() })`
   *   （stratix-gateway/index.ts 组合根接线，公共端点与副驾端点同一个实例）。
   * 缺省 = 本进程没有执行环（stdio 等宿主）⇒ 不挂这个键 ⇒ 工具如实报 internal_error，
   * 绝不假装并了。
   */
  readonly mergeDelivery?: (input: {
    readonly branch: string;
    readonly baseCommit: string;
  }) => Promise<DeliveryMergeReceipt>;
  /**
   * 发版部署口（@since task_1797332795253_52 · v1.64）—— `stratix_release_deploy` 的执行面。
   *
   * 生产实现 = `createReleaseDeployNode({ ownPid: process.pid })`（pid 登记文件走缺省口径，
   *   与 scripts/runtime-paths.mjs 的 stateDir 一致 —— dev-processes.json 同一份）。
   * 缺省 = 本进程没有执行环 ⇒ 不挂这个键 ⇒ 工具如实报 internal_error，绝不假装发过版。
   */
  readonly releaseDeploy?: (input: {
    readonly expectedCommit?: string;
    readonly actor: string;
    readonly projectRoot: string;
  }) => Promise<ReleaseDeployReceipt>;
  /**
   * 发版漂移读口（@since task_1797886721654_14）—— `stratix_release_drift` 的数据面。
   *
   * 生产实现 = `createReleaseDriftNode({ runtimeCommit })`（stratix-gateway/index.ts 组合根接线，
   *   runtimeCommit 与 health.commit 同源；公共端点与副驾端点同一个实例）。
   * 缺省 = 本进程没有仓检出（stdio 等宿主）⇒ 不挂这个键 ⇒ 工具如实报 internal_error。
   */
  readonly releaseDrift?: () => Promise<ReleaseDriftOutcome>;
  /** G2 写范围补授权与同一工作区复验口；缺省不挂时工具如实报 internal_error。 */
  readonly authorizeTaskPaths?: (
    input: TaskPathAuthorizationInput,
  ) => Promise<TaskPathAuthorizationOutcome>;
  /**
   * 角色对话口（跑一轮、等回复）；缺省 = 不提供。
   *
   * why 缺省不接：对话服务（app 层 chat-service）住在**渲染进程**（抽屉 DOM + per-character
   * 忙碌锁在那儿），而 gateway 是另一个进程 —— 在这里替它造一套会毁掉"同一角色同时只跑一轮"
   * 这条约束，也会造出第二份会话真相。要接就把渲染侧那一轮的入口注入进来。
   */
  readonly sendChatRound?: (characterId: string, text: string) => Promise<ChatRoundOutcome>;
  /**
   * 会话读口（会话摘要列表 / 单条 / 事件流）；缺省 = 同进程直读 SQLite（见 readSessionsFromDatabase）。
   */
  readonly readSessions?: SessionReadPort;
  /**
   * 会话事件归档读回口（@since task_1798406605886_1）；缺省 = 不接（读面只给热表行、无 archive 段）。
   *   why 不给缺省：读回要实例根目录（归档文件在副本根下），只有接了存储件的组合根才知道。
   */
  readonly sessionEventArchive?: SessionEventArchiveReadPort;
  /** 项目级上下文存储；只有接了 dataDir 的 gateway 装配。 */
  readonly contextFile?: ContextFileStore;
  /** 缺口账本；只有接了 dataDir 的 gateway 装配。 */
  readonly gapLedger?: GapLedger;
  /** 需求门账本（mission_1796617749310_16 R2）；只有接了 dataDir 的 gateway 装配。 */
  readonly requirementGates?: RequirementGateLedger;
  /**
   * 自循环读口（mission_1796770596007_7 S2），透传到 `host.evalLoops`；只有同进程 gateway（boot 了 service）装配。
   * 缺省 = 不挂这个键（与 requirementGates 同款）⇒ 副驾摘要如实报 not_available。
   */
  readonly evalLoops?: Pick<EvalOptimizeLoopReader, 'list'>;
  /**
   * 自循环裁决口（v1.61 · `stratix_eval_confirm` 的落点），透传到 `host.evalLoopDecisions`；
   * 只有同进程 gateway（boot 了 service）装配。
   * 缺省 = 不挂这个键 ⇒ 确认工具如实报 internal_error（绝不自己在 MCP 层写状态）。
   */
  readonly evalLoopDecisions?: EvalOptimizeDecisionPort;
  /**
   * 参考图校验口（mission_1796617749404_46 S1），透传到 `host.taskReferenceFiles`；
   * 生产实现 = `createNodeTaskReferenceFileProbe({ dataDir, ... })`（src/app/services/task-reference-files-node.ts）。
   * 缺省 = 不挂这个键 —— 派单方给了 referenceFiles 就如实拒收（invalid_arguments），
   * **不**「不校验就放行」。
   */
  readonly taskReferenceFiles?: TaskReferenceFileProbe;
  /** Atlas 全局投影与编排服务；只有同进程 gateway 装配。 */
  readonly atlas?: AtlasMcpHost;
  /**
   * 任务作用域凭据端口（SAC A3）—— 透传到 `host.taskClaimCredentials`。
   * 生产实现 = `createNodeTaskClaimCredentialService({ dataDir })`（src/app/services/task-claim-credential.ts，
   * 落盘 `<dataDir>/task-claim-credentials.json`，只存哈希）；缺省 = 不挂这个键（`st_` 令牌一律拒，
   * 不带令牌的调用照常）。
   */
  readonly taskClaimCredentials?: TaskClaimCredentialService;
  /** 调度策略服务；只有接了 dataDir 的 gateway 装配。 */
  readonly dispatchPolicy?: DispatchPolicyService;
  /**
   * 副驾事件档案口（D11 管线；SAC W1 扇出闸拦截据此留痕），透传到 `host.copilotEvents`。
   * 生产实现 = 组合根的 copilotEventsArchive（`<dataDir>/copilot-events.jsonl`，goalService 与
   * GET /api/copilot-events 共用同一份）；缺省 = 不挂这个键 —— stdio 等宿主没有事件面，
   * 扇出闸拦截照旧，只是不留痕。
   */
  readonly copilotEvents?: { readonly append: (packet: CopilotEventPacket) => Promise<void> };
  /** 标签词表存储（调度代码化 A0）；只有接了 dataDir 的 gateway 装配。 */
  readonly labelStore?: LabelStore;
  /** 能力登记表存储（调度代码化 A0）；只有接了 dataDir 的 gateway 装配。 */
  readonly capabilityStore?: CapabilityStore;
  /**
   * 项目注册表（@since task_1797345040499_19 · project-register-r1），透传到 `host.projectRegistry`：
   * 项目域四件工具（register / list / update / archive）的唯一落点。
   * 生产实现 = app 层 `createProjectRegistryService`（注册表文件 + 校验 + 审计）。
   * 缺省 = 不挂这个键 ⇒ 工具如实报 internal_error，绝不回一份空清单冒充「真没有项目」。
   */
  readonly projectRegistry?: ProjectRegistryService;
  /**
   * 「把角色登记到指定副本」口（@since task_1798585902517_1 · R2 返修），透传到
   * `host.registerCharacterInInstance`：`stratix_character_create` 的可选 `instance_id` 的唯一落点。
   *
   * why 挂在这里：这个口由**组合根注入**（index.ts 的 `createProjectCharacterMaterializer`
   * —— 走既有 roster 物化通道：幂等 + 容量守门齐备）。上轮实测的缺陷就是：组合根把口
   * 传进了 options，而 `createCoreMcpHost` 的返回对象是**显式键清单**构造 ⇒ options 里的新键
   * 不会自动透传 ⇒ 运行时 `host.registerCharacterInInstance` 是 undefined ⇒ 工具如实报
   * internal_error「本进程没有『登记到指定副本』这条通道」。
   *
   * 缺省 = 不挂这个键（stdio 等宿主没有任务库与项目注册表）⇒ 工具那份 internal_error
   * 的口径**逐字不变**（不回一份假登记结果冒充成功）。
   */
  readonly registerCharacterInInstance?: (
    spec: ProjectCharacterSpec,
  ) => ProjectCharacterRegistration;
  /**
   * 服务端版本发现口（@since task_1797448002857_5 · Agent 兼容 P0-5）—— 接到
   * `host.serverIdentity`：world_snapshot 据此投影 server 段（build / started_at / tool_count）。
   * 生产实现 = index.ts 组合根的同一个取值器（公共端点与副驾端点同一份，事实源是
   * captureRuntimeIdentity）。
   * 缺省 = 不挂这个键 ⇒ world_snapshot 不发 server 段（回执形状逐字不变）。
   */
  readonly serverIdentity?: McpHost['serverIdentity'];
  /** 标签引用计数（调度代码化 A0）；生产实现见 service/label-ports.ts；缺省不挂这个键（工具用恒回 0 的缺省实现）。 */
  readonly countLabelReferences?: (label: string) => LabelReferenceCount;
  /**
   * 拉取式认领 / 续租口（SAC A1），透传到 `host.claimPullTask` / `host.heartbeatPullTask`；
   * 生产实现 = app 层 task-service 的同名方法（权威语义只有那一份）。
   * 缺省 = 不挂这两个键（与 stopTask 同款）⇒ 工具如实报 internal_error，绝不假装领到 / 续上。
   */
  readonly claimPullTask?: (request: PullClaimRequest) => Promise<PullClaimOutcome>;
  readonly heartbeatPullTask?: (taskId: string) => PullHeartbeatOutcome;
  /**
   * 拉取式结局三口（SAC B04），透传到 `host.completePullTask` / `host.failPullTask` / `host.askPullTaskQuestion`；
   * 生产实现 = app 层 task-service 的同名方法（持有校验与读-判-写只有那一份）。
   * @since task_1798510930750_72：`completePullTask` 改 async（交付复核先于终态）⇒ 宿主可回 Promise，
   *   与 `McpHost.completePullTask` 同一联合类型；fake 宿主回普通对象仍兼容。
   * 缺省 = 不挂这三个键 ⇒ 工具如实报 internal_error，绝不假装收了结局。
   */
  readonly completePullTask?: (request: PullCompleteRequest) => PullCompleteOutcome | Promise<PullCompleteOutcome>;
  readonly failPullTask?: (request: PullFailRequest) => PullFailOutcome;
  readonly askPullTaskQuestion?: (request: PullQuestionRequest) => PullQuestionOutcome;
  /**
   * 评审裁决口（SAC C08），透传到 `host.reviewService`：`stratix_review_submit` 的唯一落点
   * （持有校验、暂存与回读驱动都在 app 层 review-service，这里只接线）。
   * 缺省 = 不挂这个键 ⇒ 工具如实报 internal_error，绝不假装收下裁决。
   */
  readonly reviewService?: ReviewService;
  /**
   * goal 爬山循环服务（SAC E15），透传到 `host.goalService`：`stratix_goal_get` /
   * `stratix_goal_propose` / `stratix_goal_advance` 的唯一落点（证据装载、状态机裁决、
   * 落库与轨迹都在 app 层 goal-service，这里只接线）。
   * 缺省 = 不挂这个键 ⇒ 工具如实报 internal_error，绝不假装推进了一轮。
   */
  readonly goalService?: GoalMcpPort;
  /**
   * program 级 goal 编组服务（SAC W4），透传到 `host.programService`：`stratix_program_create` /
   * `stratix_program_get` / `stratix_program_advance` 的唯一落点（人审证据装载、聚合裁决、
   * 落库与轨迹都在 app 层 program-service，这里只接线）。
   * 缺省 = 不挂这个键 ⇒ 工具如实报 internal_error，绝不假装聚合了一轮。
   */
  readonly programService?: ProgramMcpPort;
  /** 标签词表校验口（SAC A1），透传到 `host.labelValidator`；生产实现见 service/label-ports.ts，没给 = 工具只查形状。 */
  readonly labelValidator?: (label: string) => boolean;
  /**
   * **跨实例的在办任务事实读口**（@since task_1797322410195_8 · mission_1797235013353_49）——
   * 透传到 `host.taskPoolUsage`：「同一池的多实例任务错峰」判据的**唯一数据源**
   * （副本 + 池提示 + 相位；判据本身在 app/services/dispatch-instance-stagger.ts）。
   *
   * 生产实现 = 同进程直读 SQLite（readCrossInstancePoolUsage；读不到就回空表 ⇒ fail-open）。
   * 缺省 = 仍挂生产实现（同上）；给出来 = 换一个事实来源（夹具 / 别的宿主）。
   */
  readonly taskPoolUsage?: () => readonly PoolUsageTaskFact[];
}

/**
 * 读任务输出全文（SQLite 投影）。
 *
 * why 从库里读而不是从状态里读：core 的 CharacterTask.output **只存摘要**
 * （上限 MAX_TASK_SUMMARY_LEN = 2000），全文由 task-service 在收尾时落库
 * （docs/MCP-SPEC.md §2.3）。库里没有这一条（任务刚建、尚未落库、或库未初始化）时返回 null，
 * 由工具回退到摘要 —— 绝不编造。
 *
 * ============ 拓扑（A3 / task_079 之后）：这里的直读为什么合法 ============
 * 铁律 6：SQLite 只由 **service 进程**打开写；其余进程经 API 读。
 *   MCP host 挂在 gateway 进程里，而 gateway 进程**就是** service 进程（同一份存储件、
 *   同一个连接）—— 这里的直读是**同进程读**（读自己进程开的库），不是「第二个进程开同一个库」，
 *   因此合法。跨进程读（例如浏览器 / 外部 client）走 service 侧的只读 API
 *   （GET /api/storage/tasks/:id/output，见 api/routes/storage.ts）。
 *   库句柄与读口由 service/storage.ts 统一持有（同一句 SQL 两处共用，不各写一份）。
 */
export function readTaskOutputFromDatabase(taskId: string): string | null {
  try {
    const db = getDatabase().getDatabase();
    return readTaskOutputFromDb(db as unknown as SqliteDatabaseLike, taskId);
  } catch {
    // 库未初始化 / 表不存在 / 查询失败 —— 一律按「没有全文」处理，不让读失败打断工具调用。
    return null;
  }
}

/**
 * 池错峰判据一次最多读多少条在办事实（@since task_1797322410195_8）。
 *
 * why 要封顶：在办集合理论上无界 —— 读出来的量必须有界（perf 纪律）。
 */
export const MAX_POOL_USAGE_FACTS = 500;

/**
 * 跨实例的在办任务事实（@since task_1797322410195_8 · mission_1797235013353_49）——
 * 「同一池的多实例任务错峰」判据的数据源。
 *
 * why 从库里读而不是从世界态里读：世界态一次只装**一本副本**的实体（状态层纪律）
 *   ⇒ 跨副本的账只能从持久层数（库里每条任务都带 instance_id，历史全留）。
 *
 * why 读不到就回空表（而不是抛错）：判不了就不判 —— 受理前的闸不把调度链打死
 *   （fail-open，与分支探针 / 续 WIP 探针同一纪律）；真超发由 core 的池级裁决兜。
 */
export function readCrossInstancePoolUsage(): readonly PoolUsageTaskFact[] {
  try {
    const db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
    return listInFlightTasksAcrossInstances(db, MAX_POOL_USAGE_FACTS).map((record) => ({
      instanceId: record.instanceId ?? DEFAULT_INSTANCE_ID,
      ...(record.poolHint ? { poolHint: record.poolHint } : {}),
      status: record.status,
    }));
  } catch {
    return [];
  }
}

/**
 * 读会话摘要 / 事件流（service 侧 SQLite 的同进程直读）。
 *
 * ============ 拓扑（A3 / task_079 之后）：这里的直读为什么合法 ============
 * 铁律 6：SQLite 只由 **service 进程**打开写；其余进程经 API 读。
 *   MCP host 挂在 gateway 进程里，而 gateway 进程**就是** service 进程（同一份存储件、
 *   同一个连接）—— 这里的直读是**同进程读**（读自己进程开的库），不是「第二个进程开同一个库」，
 *   因此合法（与上面 readTaskOutputFromDatabase 同一口径、同一条铁律）。
 *   跨进程读（例如浏览器 / 外部 client）走 service 侧的只读 API
 *   （GET /api/storage/sessions、GET /api/storage/sessions/:id/events，见 api/routes/session-storage.ts）。
 *
 * why 会话**摘要**也走库而不走 WorldState：WorldState.sessions 只带**在办会话的摘要**
 *   （上限 MAX_SESSIONS = 200，且会被裁掉已关闭的最旧会话），而会话历史在库里
 *   （sessions 表持久保存）。外部 agent 要看的是「发生过什么」，故读面以库为准。
 *
 * why 失败不吞：库未初始化 / 查询失败时**抛错**（由 MCP server 层转成 internal_error）——
 *   吞掉并回一个空列表等于谎称"没有会话"，模型会据此断言"这里什么都没发生"。
 */
export function readSessionsFromDatabase(): SessionReadPort {
  // 连接**懒取**：库是懒初始化的（单例在 service boot 时才开），
  // 构造期取一次会把「还没开库」冻结成永久失败 —— 故这里传一个懒代理：
  // 每次 prepare / exec 时才解出真实连接。
  const resolveDb = (): SqliteDatabaseLike => {
    try {
      return getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
    } catch {
      // 库未初始化 = 本进程不是持有 service 的那个进程（stdio 独立入口就是这种）。
      // 如实说清"读不到会话"，别让调用方拿到一句英文的初始化异常。
      throw new Error('会话读口不可用：本进程没有初始化 SQLite 库（会话面要求 MCP 与 service 同进程）');
    }
  };
  const lazyDb: SqliteDatabaseLike = {
    prepare: (sql) => resolveDb().prepare(sql),
    exec: (sql) => resolveDb().exec(sql),
  };
  return createSessionReader(lazyDb);
}

/**
 * 构造生产用的 McpHost。
 *
 * ★ 拓扑前提（接线时必须知道的一件事）：core 的运行时（core/runtime.ts）跑在**持有世界态的进程**里，
 * 本 host 只提供「读状态 + 投命令」两个入口 —— 该进程是否挂着 core runtime，决定了 MCP 工具
 * 能不能看见战场、派单能不能落地。派单后本 host 会回读状态核对结果：命令没人接管时
 * 工具返回 internal_error（明说"没落地"），绝不假装成功。
 *
 * ★ @deprecated（前后端分离 C2 / task_085）—— 上段的**跨进程拓扑说明已过时**。
 *   旧口径（本段原文）：MCP host 挂在一个「可能没挂 core runtime」的进程里，能不能见战场
 *     取决于那个进程是否装配了 core runtime —— 那是改造前 `/mcp` 挂在空 store（units 恒为 0）时的处境。
 *   新口径（现行拓扑）：gateway 进程**就是** service 进程（MCP 与 service 同进程同实例）。
 *     启动顺序由 gateway 保证：先 boot service（A4 / task_080）再挂 `/mcp` 路由 ——
 *     故 MCP 看到的永远是 service 持有的**真状态**（非空、非 units 0）。
 *     真相源：docs/SERVICE-SPLIT-PLAN.md §2（目标拓扑）/ §3.1（存储边界）；
 *     数据面实现见 src/stratix-gateway/index.ts 的 `createCoreMcpHost({ store: service.store })`。
 *   迁移指引：新增/改动 MCP 工具时，按「同进程真态」假设写 —— 不要为了「可能没挂 runtime」再加
 *     降级分支；状态面未附着这一层的如实报错由 world-sync 协议侧负责（docs/WORLD-SYNC.md §1.3）。
 *   本文件**只注不删**（铁律 7）：上面的「★ 拓扑前提」段保留为历史记录，待退役时连同本标记一起删。
 */
export function createCoreMissionTokenHistoryReader(input: {
  readonly store: CoreStore;
  readonly taskResults: TaskResultService;
  readonly dataDir: string;
}): () => Promise<MissionTokenHistorySample[]> {
  return async () => {
    const db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
    const tasks = new Map<string, MissionTokenHistoryTask>();
    for (const view of ['done', 'failed'] as const) {
      let cursor: string | undefined;
      while (tasks.size < 200) {
        const page = await input.taskResults.list({
          view,
          limit: Math.min(100, 200 - tasks.size),
          ...(cursor ? { cursor } : {}),
        });
        for (const result of page.tasks) {
          const persisted = loadTaskById(db, result.taskId);
          const current = (input.store.getState().tasks ?? []).find((task) => task.id === result.taskId);
          const record = persisted ?? current;
          const labels = record?.labels
            ? [
                record.labels.kind,
                ...(record.labels.requires ?? []),
                ...(record.labels.excludes ?? []),
              ]
            : [];
          tasks.set(result.taskId, {
            taskId: result.taskId,
            missionId: record?.missionId,
            endedAt: result.endedAt ?? record?.endedAt ?? null,
            labels,
          });
        }
        if (!page.nextCursor || page.tasks.length === 0) break;
        cursor = page.nextCursor;
      }
    }
    return associateMissionTokenHistory({
      missions: input.store.getState().missions,
      tasks: [...tasks.values()],
      usage: createUsageLedger({ dataDir: input.dataDir }).readAll(),
    });
  };
}

export function createCoreMcpHost(options: CoreMcpHostOptions = {}): McpHost {
  const store = options.store ?? worldStore;
  // 各副本的实体镜像（task_1797315546311_14 · 路线 B）：按副本取数要有地方可取 ——
  // 组合根装 loader 时也会装（幂等），这里再兜一次（stdio 等没有 loader 的宿主）。
  ensureInstanceMirror(store);
  const dispatch = options.dispatch ?? emitCommand;
  const readOutput = options.readTaskOutput ?? readTaskOutputFromDatabase;
  const sendChatRound = options.sendChatRound;
  const readSessions = options.readSessions ?? readSessionsFromDatabase();
  const atlas = options.atlas;
  const contextFile = options.contextFile;
  const gapLedger = options.gapLedger;
  const requirementGates = options.requirementGates;
  const evalLoops = options.evalLoops;
  // 自循环裁决口（v1.61）：与 HTTP 确认口同一个 service 实例 —— 判定只有一套。
  const evalLoopDecisions = options.evalLoopDecisions;
  const taskReferenceFiles = options.taskReferenceFiles;
  const taskResults = options.taskResults;
  const dispatchPolicy = options.dispatchPolicy;
  const labelStore = options.labelStore;
  const capabilityStore = options.capabilityStore;
  // 备忘录存储（@since v3.3，task_1797477892077_1）：缺省按 dataDir 装一份 Node 实现
  //   （与 usage 账目读口同款缺省组装口径）—— 副驾面四件备忘录工具经 host.memo 读写。
  const memo = options.memo ?? createNodeMemoStore({
    dataDir: options.dataDir ?? resolveRuntimePaths().dataDir,
  });
  // 建队幂等账（task_1798860272026_1 · mission_1798860184562_1）：**有 dataDir 时装同一份** Node 文件账
  //   （`<dataDir>/team-idempotency.json`，原子替换写）—— `stratix_team_bootstrap` 与
  //   `stratix_team_wizard` 共用这一个真源（不各持一份私有台账：各持一份 = 两边的账本会漂）。
  //   跨进程重建可恢复 ⇒ 网关重启后同键回放首次**完整**终回执，不再复制一支队
  //   （改前只有进程内 32 条 FIFO：见 reports/design/one-sentence-team-r7.md 的实测）。
  //   单测环境（NODE_ENV=test）且没显式给 dataDir ⇒ **不装** ⇒ 工具回落到进程级内存账
  //   （单测不该往用户真实数据目录写文件 —— 仓库既有口径见 agent-detection.ts 的 persistEnabled；
  //   显式给了 dataDir 的一律落 —— 测试用临时目录）。
  const teamIdempotency = options.teamIdempotency ?? (
    options.dataDir !== undefined || process.env.NODE_ENV !== 'test'
      ? createNodeTeamIdempotencyStore({
        dataDir: options.dataDir ?? resolveRuntimePaths().dataDir,
      })
      : undefined
  );
  // 写面调用方名单（mission_1798519797778_147 · caller-guard）：显式入参优先、环境变量
  //   STRATIX_MCP_CALLER 后备；两处都没有 ⇒ null ⇒ 不挂键（门不存在，行为逐字不变）。
  const mcpWriteCallers = resolveMcpWriteCallerConfig({
    explicitCallers: options.mcpWriteCallers,
    env: options.mcpWriteCallerEnv ?? process.env,
  });
  const missionTokenHistory = options.missionTokenHistory ?? (taskResults
    ? createCoreMissionTokenHistoryReader({
        store,
        taskResults,
        dataDir: options.dataDir ?? resolveRuntimePaths().dataDir,
      })
    : undefined);
  // usage 账目读口（SAC L2 · v1.60）：与 missionTokenHistory 同款缺省组装 —— 有 taskResults 才装
  //   （信封翻页是 character / instance 维 join 的数据面），dataDir 缺省 resolveRuntimePaths()。
  //   只读面：读口只消费既有账目（落账在任务收尾链路），不给就缺席（工具如实 internal_error）。
  const readUsageLedger = options.readUsageLedger ?? (taskResults
    ? createUsageLedgerReader({
        dataDir: options.dataDir ?? resolveRuntimePaths().dataDir,
        taskResults,
      }).readUsageLedger
    : undefined);
  // 编组任务写入面（方案双轨 · task_1797187170991_66）：用**同一份 store** 构造 core 的
  //   mission manager，把「双轨派生」这一个写入口交给工具面。
  // why 不让工具层自己写状态：写入语义、原子性（任一轨道建不出来就整体回滚）与单位占用纪律
  //   全在 core 的 manager 里（§3.1 投影而非新功能层）—— 这里只做接线。
  // why 不是 HudCommand：双轨派生是**程序化写面**（与 mission.create 的 HUD 入口不同），
  //   而 HudCommand 的契约文件（src/core/types.ts）不在本单的文件范围内；走窄口端口
  //   既不改总线契约，也不让 MCP 层绕过 core 的写面。
  const missionWriter = createMissionManager({ store });
  // 角色任务写面窄口（@since task_1797772843838_10 · 拒收路径落地）：用**同一份 store** 构造
  //   core 的 task manager，把代位拒收的任务面写入口（failTask / rejectTask）交给工具面。
  //   why 双实例安全：createTaskManager 是纯构造（无 IO 无订阅无副作用 —— main-entry.ts 的
  //   既有断言），裁决读的是 store 世界态；状态迁移原子性由 store.setState 单写口保证。
  //   why 不是 HudCommand：task.fail 不在命令对等账本（失败只能由执行环程序化上报），
  //   与 missionWriter 同一条窄口端口纪律 —— 不改总线契约，不让 MCP 层绕过 core 的写面。
  const taskWriter = createTaskManager({ store });
  // 挂起 / 恢复写面（@since task_1798476695694_22 · S3 T4 §6 组 5/7）：mission 的 suspend /
  //   resume 与 task 的 hold / hold-resume 的唯一落点 —— 用**同一份 store** 构造（与
  //   missionWriter / taskWriter 同一条窄口端口纪律），落库走既有 DAO 缺省通路
  //   （createDefaultTaskPersist：loadTaskById → 改写 → upsertTask；行不存在不生行，
  //   抛错只记日志 —— 快照已在 store）。
  // why 不是 HudCommand：这些动作不在总线命令对等账本（同 taskWriter 的注），走窄口
  //   既不改总线契约，也不让 MCP 层绕过相位机（裁决单源在 @stratix-rts/task-engine）。
  // why try/catch：本进程可能没有库（stdio / 测试夹具宿主 —— getDatabase 未初始化即抛）。
  //   缺库 ⇒ 写面照常装配（裁决照常生效），只是不落第二落点（快照已在 store，落库是
  //   尽力而为 —— 与 createDefaultTaskPersist 的「抛错只记日志」同一口径）。
  let persistTaskViaDao: ReturnType<typeof createDefaultTaskPersist> | undefined;
  try {
    persistTaskViaDao = createDefaultTaskPersist(getDatabase().getDatabase() as unknown as SqliteDatabaseLike);
  } catch {
    persistTaskViaDao = undefined;
  }
  const taskLifecycle = createTaskLifecycleWriter({
    store,
    ...(persistTaskViaDao !== undefined ? { persistTask: persistTaskViaDao } : {}),
  });
  const missionLifecycle = createMissionLifecycleWriter({
    store,
    ...(persistTaskViaDao !== undefined ? { persistTask: persistTaskViaDao } : {}),
  });
  // 孤儿任务受控收尾（@since task_1797792082052_2 · mission_103 SPEC P1）：把「执行体已死、
  // 仍写着 running」的任务落 failed（既有终态，不新增相位）。
  // why 与代位拒收共用 `taskWriter`（core 的 task manager）：失败只能由执行环程序化上报，
  //   `task.fail` 不在命令对等账本 ⇒ 窄口端口纪律（同上）；相位裁决只有 core 那一份。
  // why 幂等：core 的状态机「终态一律拒」⇒ 已终态的任务不会被改写（回 not-running）。
  // why 落库不由本函数负责：`task.failed` 事件回环到 app 层 task-service ⇒ 既有落库 /
  //   认领簿记清理 / 工作区收尾 / 队列续跑全走老路（与代位拒收同一套）。
  const settleOrphanTask = options.settleOrphanTask
    ?? (async (taskId: string, reason: string): Promise<TaskOrphanSettleOutcome> => {
      const before = (store.getState().tasks ?? []).find((task) => task.id === taskId);
      if (!before) {
        return { ok: false, code: 'not-found', status: null, message: `任务「${taskId}」不存在` };
      }
      if (before.status !== 'running') {
        return {
          ok: false,
          code: 'not-running',
          status: before.status,
          message: `任务「${taskId}」当前是 ${before.status} 相位，没有可收尾的执行`,
        };
      }
      const failed = taskWriter.failTask(taskId, reason);
      if (!failed) {
        return {
          ok: false,
          code: 'not-running',
          status: before.status,
          message: `任务「${taskId}」没能落 failed（相位未走动）`,
        };
      }
      return {
        ok: true,
        taskId,
        status: failed.status,
        previousStatus: before.status,
        reason,
      };
    });

  const host: McpHost & MissionTokenHistoryPort = {
    getWorldState: () => store.getState(),
    // 按副本读世界态（@since task_1797315546311_14 · 路线 B）：驾驶面按副本显式取数，
    // 缺省默认沙盒；界面切副本 / 退大厅不再把驾驶面读空。实现 = app 层的各副本实体镜像
    // （活动副本直接给活 store ⇒ 零漂移）。
    getWorldStateForInstance: (instanceId: ProjectInstanceId) =>
      readInstanceWorldState(store, instanceId),
    // 跨实例的在办任务事实（@since task_1797322410195_8）：「同一池的多实例任务错峰」判据的数据源。
    //   缺省挂上（读不到就回空表 ⇒ 判不了就不判，fail-open）—— 不挂这个键会让工具层
    //   永远判不出错峰，副本一多就把共享配额超发。
    taskPoolUsage: options.taskPoolUsage ?? readCrossInstancePoolUsage,
    dispatchCommand: (command: HudCommand) => {
      dispatch(command);
    },
    readTaskOutput: async (taskId: string) => readOutput(taskId),
    findTaskByIdempotencyKey: async (key: string) => {
      if (options.findTaskByIdempotencyKey) return options.findTaskByIdempotencyKey(key);
      const db = getDatabase().getDatabase() as unknown as SqliteDatabaseLike;
      return loadTaskByIdempotencyKey(db, key);
    },
    ...(taskResults ? { taskResults } : {}),
    // 未裁决合同提问读口（@since task_1797841297758_5）：没给就不挂这个键 ——
    //   没有工作区通路的宿主（stdio 等）`pending_questions` 恒空数组，行为逐字不变。
    ...(options.pendingContractQuestions
      ? { pendingContractQuestions: options.pendingContractQuestions }
      : {}),
    // 输出活动读口（@since task_1797857393388_25）：没给就不挂这个键 ——
    //   没有台账的宿主（stdio 等）`output_activity` 恒 null（未知），行为逐字不变。
    ...(options.taskOutputActivity
      ? { taskOutputActivity: options.taskOutputActivity }
      : {}),
    ...(missionTokenHistory
      ? { readMissionTokenHistory: missionTokenHistory }
      : {}),
    ...(readUsageLedger ? { readUsageLedger } : {}),
    ...(options.drivers ? { drivers: options.drivers } : {}),
    ...(options.defaultDriver ? { defaultDriver: options.defaultDriver } : {}),
    // 在档角色回查（mission_1796650494948_11 R2）：没给就不挂这个键 —— 守门据此保持旧口径。
    ...(options.resolveCharacter ? { findCharacterRecord: options.resolveCharacter } : {}),
    // 熔断快照读口（@since task_1797090875678_1）：没给就不挂这个键 —— 派单受理前的
    //   熔断前置拒绝据此缺席（没有执行环的宿主：派单行为逐字不变）。
    ...(options.rateLimitSnapshot ? { rateLimitSnapshot: options.rateLimitSnapshot } : {}),
    // 分支可用性探针（@since task_1797096446632_29）：派单受理前的分支前置校验据此生效
    //   （指定分支已被占用 ⇒ 零副作用拒收）；没给就不挂这个键 —— 派单行为逐字不变。
    ...(options.branchAvailability ? { branchAvailability: options.branchAvailability } : {}),
    // 续 WIP 触点探针（@since task_1797257833770_50）：派单受理前的续 WIP 预检据此生效
    //   （同一 baseCommit 上 touched − allowedPaths 差集非空 ⇒ 零副作用拒收）；
    //   没给就不挂这个键 —— 派单行为逐字不变。
    ...(options.wipTouchedFiles ? { wipTouchedFiles: options.wipTouchedFiles } : {}),
    // 续 WIP 基点解析口（@since task_1797841741629_8）：派单带 continueFromTaskId 时
    //   据此解析「登记处的 WIP 快照提交」当新任务基点；没给就不挂这个键 ——
    //   不带 continueFromTaskId 的派单行为逐字不变。
    ...(options.wipBase ? { wipBase: options.wipBase } : {}),
    // 交付提交态守卫（@since task_1797555065214_35）：worker 报交付前的「有没有落成提交」前置；
    //   没给就不挂这个键 —— 交付行为逐字不变。
    ...(options.deliveryCommitGate ? { deliveryCommitGate: options.deliveryCommitGate } : {}),
    // 附加可写仓的基线采集口（@since task_1797886639168_12 · m4）：派单时采基线；
    //   没给就不挂这个键 —— 派单行为逐字不变。
    ...(options.extraRepoBaseline ? { extraRepoBaseline: options.extraRepoBaseline } : {}),
    // 附加可写仓的改动审计口（@since task_1797886639168_12 · m4）：交付时扫附加仓改动；
    //   没给就不挂这个键 —— 交付行为逐字不变。
    ...(options.extraRepoAudit ? { extraRepoAudit: options.extraRepoAudit } : {}),
    // 残单收编口（@since task_1797086285215_18）：缺省不挂这个键 —— 没有账本通路的宿主
    //   保持旧口径（status / cancel 只认世界态里已有的任务）。
    ...(options.adoptResidualTask ? { adoptResidualTask: options.adoptResidualTask } : {}),
    // 交付血统探针（@since task_1797175679268_3）：缺省不挂这个键 —— 没有执行环的宿主
    //   保持旧口径（stratix_unmerged_deliveries 报 internal_error，needs_you 的 task_results
    //   源如实 not_available，不冒充「没有未并回交付」）。
    ...(options.deliveryLineage ? { deliveryLineage: options.deliveryLineage } : {}),
    // 交付血统重评口（@since mission_1797347877314_48 · R3）：缺省不挂这个键 —— 没有执行环 /
    //   没有 service 的宿主读路径行为与此前逐字不变（不自动关单，也不报错）。
    ...(options.missionLineageReevaluator
      ? { missionLineageReevaluator: options.missionLineageReevaluator }
      : {}),
    // 聚合放行结算口（@since task_1797656063636_3）：缺省不挂这个键 —— 没有执行环 /
    //   没有 service 的宿主读路径行为与此前逐字不变（不自动放行，也不报错）。
    ...(options.missionAggregateSettler ? { missionAggregateSettler: options.missionAggregateSettler } : {}),
    // 受控停止端口（@since task_252）：缺省不挂这个键 —— 工具据此如实报"本进程没有执行环"。
    ...(options.stopTask ? { stopTask: options.stopTask } : {}),
    // 执行体在场只读探针（@since task_1797792082052_2）：缺省不挂这个键 —— 没有执行环的宿主
    //   按「判不了」处理（孤儿收尾不生效，行为与现状逐字不变）。
    ...(options.taskExecutionSite ? { taskExecutionSite: options.taskExecutionSite } : {}),
    // 孤儿任务受控收尾（@since task_1797792082052_2）：缺省装（core 的任务写面在本文件里就有）。
    settleOrphanTask,
    // 运行中追加指令口（mission_1797008960193_18 S3 · mission_1797015750171_1 R2）：
    //   缺省不挂这个键 —— 工具据此如实报"本进程没有任务执行环"（internal_error），
    //   绝不假装追加成功。
    ...(options.steerTask ? { steerTask: options.steerTask } : {}),
    // 运行中延长墙钟口（steer 延时模式，@since task_1797841281754_3）：缺省不挂这个键 ——
    //   工具据此如实报"本进程没有任务执行环"（internal_error），绝不假装延长成功。
    ...(options.extendTaskTimeout ? { extendTaskTimeout: options.extendTaskTimeout } : {}),
    // steer 投递结局读口（task_1797364262794_1）：缺省不挂这个键 —— 宿主没接 ⇒ 工具回执
    //   deliveryOutcome 如实 null（可空字段，绝不造默认值假装投过）。
    ...(options.steerDeliveryOutcome ? { steerDeliveryOutcome: options.steerDeliveryOutcome } : {}),
    // 跨重启对账判死回执读口（task_1797404420493_35）：缺省不挂这个键 —— 宿主没跑
    //   对账通道 ⇒ 工具回执如实不带 reconcile_death 字段（可空字段，绝不造默认值）。
    ...(options.taskReconcileDeaths ? { taskReconcileDeaths: options.taskReconcileDeaths } : {}),
    // 跨重启对账报告读口（task_1797418339990_4）：缺省不挂这个键 —— 宿主没跑对账通道
    //   ⇒ stratix_reconcile_report 如实报 internal_error（不回空报告冒充对过账）。
    ...(options.taskReconcileReport ? { taskReconcileReport: options.taskReconcileReport } : {}),
    // 调度泵快照读口（@since task_1797849834803_21）：没给就不挂这个键 —— 没接泵的宿主
    //   按「池容量不可知」如实投影（不编 0/0），行为可预期。
    ...(options.dispatchPumpSnapshot ? { dispatchPumpSnapshot: options.dispatchPumpSnapshot } : {}),
    // 交付并回口（task_1797332795253_52 · v1.64）：缺省不挂这个键 —— 没有执行环的宿主
    //   保持旧口径（stratix_delivery_merge 报 internal_error，绝不假装并了）。
    ...(options.mergeDelivery ? { mergeDelivery: options.mergeDelivery } : {}),
    // 发版部署口（task_1797332795253_52 · v1.64）：缺省不挂这个键 —— 没有执行环的宿主
    //   保持旧口径（stratix_release_deploy 报 internal_error，绝不假装发过版）。
    ...(options.releaseDeploy ? { releaseDeploy: options.releaseDeploy } : {}),
    // 发版漂移读口（@since task_1797886721654_14）：缺省不挂这个键 —— 没有仓检出的宿主
    //   保持旧口径（stratix_release_drift 报 internal_error，绝不冒充「同步」）。
    ...(options.releaseDrift ? { releaseDrift: options.releaseDrift } : {}),
    ...(options.authorizeTaskPaths ? { authorizeTaskPaths: options.authorizeTaskPaths } : {}),
    // 会话读口：默认同进程直读 SQLite（会话历史本体不进广播 —— 见 readSessionsFromDatabase）。
    readSessions,
    // 归档读回口（task_1798406605886_1）：缺省不挂这个键 —— 没接的宿主读面与改动前逐字一致。
    ...(options.sessionEventArchive ? { sessionEventArchive: options.sessionEventArchive } : {}),
    ...(atlas ? { atlas } : {}),
    ...(contextFile ? { contextFile } : {}),
    ...(options.gapLedger ? { gapLedger: options.gapLedger } : {}),
    // 写面调用方名单（mission_1798519797778_147 · caller-guard）：配置了才挂 ——
    //   未配置 = 不挂键 = 门不存在（Agent 匿名兼容不回退；既有宿主装配逐字不变）。
    ...(mcpWriteCallers ? { mcpWriteCallers } : {}),
    ...(requirementGates ? { requirementGates } : {}),
    // 自循环读口（mission_1796770596007_7 S2）：没给就不挂这个键 —— needs_you 据此如实报 not_available。
    ...(evalLoops ? { evalLoops } : {}),
    // 自循环裁决口（v1.61）：没给就不挂这个键 —— 确认工具据此如实报 internal_error。
    ...(evalLoopDecisions ? { evalLoopDecisions } : {}),
    // 参考图校验口（mission_1796617749404_46 S1）：没给就不挂这个键 —— 派单给了参考图时
    //   工具据此如实拒收（fail-closed），绝不「不校验就放行」。
    ...(taskReferenceFiles ? { taskReferenceFiles } : {}),
    // 作用域凭据端口（SAC A3）：没给就不挂这个键 —— 中央 scope guard 据此把 `st_` 令牌判为校验不了而拒。
    ...(options.taskClaimCredentials ? { taskClaimCredentials: options.taskClaimCredentials } : {}),
    // 调度策略端口：没给就不挂这个键 —— 工具据此如实报 internal_error。
    ...(dispatchPolicy ? { dispatchPolicy } : {}),
    // 副驾事件档案口（D11）：没给就不挂这个键 —— 扇出闸拦截不留痕，其余行为不变。
    ...(options.copilotEvents ? { copilotEvents: options.copilotEvents } : {}),
    // 调度配置存储（调度代码化 A0）：没给就不挂这两个键 —— 三件工具据此如实报 internal_error。
    ...(labelStore ? { labelStore } : {}),
    ...(capabilityStore ? { capabilityStore } : {}),
    // 备忘录存储（@since v3.3，task_1797477892077_1）：没给就按 dataDir 现场装一份 ——
    //   四件备忘录工具据此如实读写，不回空清单冒充「真没有备忘录」。
    ...(memo ? { memo } : {}),
    // 建队幂等账（task_1798860272026_1）：两件建队工具共用的唯一幂等真源。
    //   缺省不挂这个键 ⇒ 工具回落到进程级内存账（仅进程级，工具描述里如实写明）。
    ...(teamIdempotency ? { teamIdempotency } : {}),
    // 项目注册表（@since task_1797345040499_19）：项目域四件工具的唯一落点。
    //   缺省不挂这个键 ⇒ 工具如实报 internal_error（绝不回空清单冒充「真没有项目」）。
    ...(options.projectRegistry ? { projectRegistry: options.projectRegistry } : {}),
    // 「把角色登记到指定副本」口（@since task_1798585902517_1 · R2 返修）：
    //   `stratix_character_create` 的 `instance_id` 分支的唯一落点。
    //   why 必须在这里条件展开：本文件的返回对象是**显式键清单**构造 —— options 里多出的键
    //   **不会**自动透传（上轮实证：组合根把口传进了 options，运行时 host 上却查不到该口，
    //   工具于是报 internal_error「本进程没有『登记到指定副本』这条通道」）。
    //   缺省不挂这个键 ⇒ 缺省宿主（stdio 等）那份 internal_error 的口径**逐字不变**。
    ...(options.registerCharacterInInstance
      ? { registerCharacterInInstance: options.registerCharacterInInstance }
      : {}),
    // 服务端版本发现口（@since task_1797448002857_5）：没给就不挂这个键 ⇒ world_snapshot
    //   不发 server 段（缺端口 = 回执形状逐字不变，与既有可选端口同一纪律）。
    ...(options.serverIdentity ? { serverIdentity: options.serverIdentity } : {}),
    ...(options.countLabelReferences ? { countLabelReferences: options.countLabelReferences } : {}),
    // 拉取式认领 / 续租口（SAC A1）：没给就不挂这两个键 —— 工具据此如实报"本进程没有执行环"。
    ...(options.claimPullTask ? { claimPullTask: options.claimPullTask } : {}),
    ...(options.heartbeatPullTask ? { heartbeatPullTask: options.heartbeatPullTask } : {}),
    // 拉取式结局三口（SAC B04）：没给就不挂这些键。
    ...(options.completePullTask ? { completePullTask: options.completePullTask } : {}),
    ...(options.failPullTask ? { failPullTask: options.failPullTask } : {}),
    ...(options.askPullTaskQuestion ? { askPullTaskQuestion: options.askPullTaskQuestion } : {}),
    ...(options.reviewService ? { reviewService: options.reviewService } : {}),
    // goal 爬山循环服务（SAC E15）：没给就不挂这个键 —— 三件 goal 工具据此如实报 internal_error。
    ...(options.goalService ? { goalService: options.goalService } : {}),
    ...(options.programService ? { programService: options.programService } : {}),
    // 标签词表校验口（SAC A1）：没给就不挂这个键 —— 入队工具只查标签形状。
    ...(options.labelValidator ? { labelValidator: options.labelValidator } : {}),
    // 编组任务写入面（方案双轨）：双轨派生的唯一落点（core 的 manager 窄口）。
    missionWriter,
    taskWriter,
    // 挂起 / 恢复写面（S3 T4 · task_1798476695694_22）：mission 域 resume / events 与
    //   task 域 hold / resume 的唯一落点（缺省装配 —— stdio 等夹具宿主也拿得到同一份裁决）。
    missionLifecycle,
    taskLifecycle,
    // 落盘目录（方案双轨的合成记录 / 审计账本）：缺省与 gateway 一样走 resolveRuntimePaths()。
    dataDir: options.dataDir ?? resolveRuntimePaths().dataDir,
  };

  // 对话端口是可选的：没接就不挂这个键（工具据此如实报"本进程没有可用的角色对话通路"）。
  if (sendChatRound) {
    return {
      ...host,
      sendChatRound: (characterId: string, text: string) => sendChatRound(characterId, text),
    };
  }
  return host;
}
