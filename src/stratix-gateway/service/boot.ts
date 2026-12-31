/**
 * 文件职责：**service 进程的启动接线**（前后端分离 A4 / task_080）——
 *   把 A1 组合根 / A2 执行环 / A3 存储三件在**进程启动时**装起来，
 *   并补上两件「进程起来才有」的事：世界态恢复（角色 → 单位）与本地 CLI agent 探测。
 * 输入：可选的存储件（A3）/ 库句柄（恢复用）/ 可选开关（是否探测）。
 * 输出：一个可停的 service 句柄（{ service, restore, detection, stop }）。
 * 禁止事项：
 *   1. 在这里做业务判断（等级曲线 / 任务相位 / 角色合法性）—— 那些真相在 core，本模块只接线；
 *   2. 自己开库 —— 开库归存储件工厂（service/storage.ts）与 stratix-database 的进程内单例，
 *      本模块只拿现成的句柄用（不重复开同一个文件）；
 *   3. 吞掉 boot 失败 —— 组合根装不起来就是装不起来，调用方（gateway 启动序列）据此退出进程，
 *      不裸奔一个「路由已挂但大脑没醒」的半启动状态；
 *   4. 在这里塞渲染层 / 宿主层的东西（DOM / ipc / preload）—— 本模块必须能在纯 node 里跑。
 *
 * 装配顺序（why 这个顺序）：
 *   ⓪ 默认沙盒物化 + 副本端口（M1-07）：注册表恒含默认沙盒（path = 进程 cwd 快照）
 *      ⇒ 实例清单随第一帧广播就位（大厅有卡）、`project.enter(DEFAULT_INSTANCE_ID)` 能进；
 *      排在组合根之前是因为它俩是**组合根的输入件**（runtime 起来就握在手里）；
 *   ① 组合根（A1）：core runtime 起来 → 命令开始落地（这是「大脑醒了」的那一刻）；
 *   ② 世界态恢复（A4）：角色档案从库里回来 → 写进同一份 store（MCP 立刻见真世界态）；
 *   ③ agent 探测（A4，后台）：detectedAgents 逐条进 store → 执行环的出队守门才认得出
 *      「这个 CLI 装了没」——放最后是因为它最慢（最坏 11×10s），不该挡住 boot；
 *   ④-b 网关周期内存遥测（@since task_1798397827376_14 · SPEC m16，续跑自 task_1798397072645_9 WIP）：
 *      排在装配末尾 —— 基线行要反映
 *      **装完之后**的进程；stop 序列里最先停（逆序起停，不留悬垂定时器）。
 *
 * @since v3.43（task_080 / service-split A4）。
 */

import path from 'path';

import type {
  EvalOptimizeDriverConfirmInput,
  EvalOptimizeLoopService,
  EvalOptimizeReconcileEntry,
} from '@stratix/contracts';

import {
  createAtlasAgentMoveService,
  type AtlasAgentMoveService,
} from '../../app/services/atlas-agent-move-service';
import {
  createAtlasCollaborationService,
  type AtlasCollaborationService,
} from '../../app/services/atlas-collaboration-service';
import {
  createMemoryAtlasCopilotAudit,
  type AtlasCopilotAuditStore,
} from '../../app/services/atlas-copilot-audit';
import {
  createAtlasCopilotService,
  type AtlasCopilotService,
} from '../../app/services/atlas-copilot-service';
import {
  createAtlasCopilotSessionService,
  ATLAS_COPILOT_KIMI_ENV,
  type AtlasCopilotSessionService,
  type AtlasCopilotSessionTurn,
} from '../../app/services/atlas-copilot-session';
import {
  createAtlasJointDebugService,
  type AtlasJointDebugService,
} from '../../app/services/atlas-joint-debug-service';
import { createNodeAtlasJointDebugVerifier } from '../../app/services/atlas-joint-debug-verifier-node';
import {
  createAtlasProjectionService,
  type AtlasProjectionService,
} from '../../app/services/atlas-projection-service';
import {
  BACKEND_PREFERENCES_FILENAME,
  type BackendPreferencesStore,
} from '../../app/services/backend-preferences';
import type { ChatTransportPort } from '../../app/services/chat-service';
import { createTransportFor } from '../../app/services/cli-transport';
import { openclawStateDbPath } from '../../app/services/cli-transport/openclaw-session-events';
import { createWorkspaceProgressTracker } from '../../app/services/cli-transport/workspace-progress';
import { createNodeCopilotCredentialStore } from '../../app/services/copilot-credential-store';
import {
  createCopilotModelService,
  type CopilotModelService,
} from '../../app/services/copilot-model-service';
import {
  buildEvalOptimizeDriverConfirmationPrompt,
  buildEvalOptimizeDriverDecisionRepairPrompt,
  createTaskEvalOptimizeAgent,
  parseEvalOptimizeDriverDecisionOutput,
} from '../../app/services/eval-optimize-agent';
import {
  createNodeEvalOptimizeDiffReader,
  createNodeEvalOptimizeVerifier,
} from '../../app/services/eval-optimize-evidence-node';
import {
  createEvalOptimizeLoopService,
  createMemoryEvalOptimizeLoopStore,
  EvalOptimizeRepairableOutputError,
} from '../../app/services/eval-optimize-loop';
// M1-a：契约类型改从 @stratix/contracts 读；运行时值（错误类 / 工厂）留 app 路径。
import type { GoalPumpHooks } from '../../app/services/goal-service';
import type { IntegrationPipeline } from '../../app/services/integration-pipeline';
import { createNodeIntegrationPipeline } from '../../app/services/integration-pipeline-node';
import {
  createMemoContextProvider,
  MEMO_PROJECT_SCOPE_PREFIX,
  MEMO_TASK_SCOPE_PREFIX,
} from '../../app/services/memo-context-block';
import { createSqliteAgentAssignmentStore } from '../../app/services/persistence/agent-assignment-dao';
import {
  ATLAS_COPILOT_AGENT_FILENAME,
  createNodeAtlasCopilotAgentStore,
  type AtlasCopilotAgentStore,
} from '../../app/services/persistence/atlas-copilot-agent-node';
import { createNodeAtlasCopilotAudit } from '../../app/services/persistence/atlas-copilot-audit-node';
import { prepareNodeAtlasCopilotWorkspace } from '../../app/services/persistence/atlas-copilot-session-node';
import { createNodeAtlasJointDebugStore } from '../../app/services/persistence/atlas-joint-debug-store-node';
import {
  readNodeAtlasProjectContract,
  verifyAtlasProjectContract,
} from '../../app/services/persistence/atlas-project-contract-node';
import { createSqliteAtlasProjectionSource } from '../../app/services/persistence/atlas-projection-source-node';
import { readAtlasProjectDescription } from '../../app/services/persistence/atlas-workspace-node';
import { createSqliteAtlasCrossProjectMessageStore } from '../../app/services/persistence/atlas-xproject-message-dao';
import { createNodeBackendPreferencesStore } from '../../app/services/persistence/backend-preferences-node';
import { recordToCharacterView } from '../../app/services/persistence/character-record';
import {
  createInstanceRegistryWithDefaultSandbox,
  publishProjectInstances,
} from '../../app/services/persistence/default-sandbox';
import { nodeProcessCwd, nodeProcessGitBranch } from '../../app/services/persistence/default-sandbox-node';
import { createNodeEvalOptimizeLoopStore } from '../../app/services/persistence/eval-optimize-loop-store-node';
import {
  loadCharacters,
  type SqliteDatabaseLike,
} from '../../app/services/persistence/game-save-dao';
import {
  createInstanceLoader,
  createStoreCharactersProvider,
  createStoreLiveTasksProvider,
  createStoreMissionsProvider,
  type InstanceRegistry,
} from '../../app/services/persistence/instance-loader';
import {
  ensureInstanceMirror,
  readInstanceEntityGroups,
} from '../../app/services/persistence/instance-loader-mirror';
import {
  createSqliteInstanceDataSource,
  nodePathExists,
  reconcileOrphanedTasks,
  reconcileOrphanQueuedTasks,
  toCharacterTask,
  type OrphanQueuedReconcileResult,
  type OrphanTaskReconcileResult,
} from '../../app/services/persistence/instance-loader-node';
import { createNodeMemoStore } from '../../app/services/persistence/memo-store';
import { createProjectArchive } from '../../app/services/persistence/project-archive';
import {
  createInstanceRootResolver,
  createNodeArchiveAppender,
} from '../../app/services/persistence/project-archive-node';
import { createNodeTaskDriverStateStore } from '../../app/services/persistence/task-driver-node';
import {
  loadTaskById,
  loadRunningTasks,
  upsertTask,
  type PersistedTaskRecord,
} from '../../app/services/persistence/task-record-dao';
import {
  adoptResidualTask as adoptResidualTaskIntoWorld,
  type ResidualAdoptionOutcome,
} from '../../app/services/persistence/task-world-adoption';
import { createProjectContextProvider } from '../../app/services/project-context';
import { createProjectContextLoader } from '../../app/services/project-context-loader';
import { canonicalProjectId } from '../../app/services/project-data-paths';
import type { ProjectRegistryService } from '../../app/services/project-registry';
import type { RequirementGateLedger } from '../../app/services/requirement-gate';
import { createResumePumpHandoff } from '../../app/services/resume-pump-handoff';
import { resolveRuntimePaths } from '../../app/services/runtime-paths';
import {
  formatSecretStoreRegistrationLine,
  registerSecretStoreProviders,
  type SecretStoreProbe,
  type SecretStoreRegistrationOutcome,
} from '../../app/services/secretref';
import type { ShutdownIncident } from '../../app/services/shutdown-incident';
import { readInFlightTaskSnapshot } from '../../app/services/shutdown-incident-tasks';
import { createStratixContextProvider } from '../../app/services/stratix-context';
import { createNodeTaskArtifactRescue } from '../../app/services/task-artifact-rescue-node';
import type { TaskClaimCredentialService } from '../../app/services/task-claim-credential';
import { createTaskDriverService, type TaskDriverService } from '../../app/services/task-driver';
import type { TaskResultService } from '../../app/services/task-result';
import { createNodeTaskResultService } from '../../app/services/task-result-node';
// 结果读口的 links 投影装饰器（@since task_1798285067365_129 · 演示 M1-C）：
//   外链账本里的 PR URL 折进 get/wait 的已投影信封 —— 组合根接线，账本没挂 = 恒等装饰。
import { decorateTaskResultServiceWithLinks } from '../mcp/tools/task-links';
import { runTaskRetry } from '../../app/services/task-retry';
import {
  readInstanceTaskRows,
  taskEventToRecord,
  writeTaskRowInInstanceView,
  type TaskSteerAuditEntry,
  type TaskTimeoutExtendAuditEntry,
  type TaskTransportFactory,
} from '../../app/services/task-service';
import { readTaskWorkspaceRegistry } from '../../app/services/task-workspace-lifecycle-node';
import { onWorldEvent } from '../../core/bus';
import type { CommandRejectionPort } from '../../core/command-rejection';
import type { MissionCompletionGuard } from '../../core/mission';
// 有序管线的登记处（@since task_1798220727984_47）：变更信号把 manager 的管线写
//   缝到落盘件（管线不经 store，订阅看不见 —— 见落盘件 notifyExternalChange）。
import { setPipelineChangeListener } from '../../core/mission';
import { worldStore, type CoreStore } from '../../core/store';
import {
  DEFAULT_TASK_DRIVER,
  createRunPolicyRegistry,
  createTaskManager,
  deriveRunToolPolicy,
  type RunPolicyRegistry,
  type TaskFanoutLimitsProvider,
} from '../../core/task';
import {
  DEFAULT_INSTANCE_ID,
  DEFAULT_TASK_TIMEOUT_MS,
  type CharacterTask,
  type CharacterView,
  type ProjectInstanceId,
  type TaskPipeline,
  type WorldState,
} from '../../core/types';
import { ATLAS_COPILOT_MCP_TOOL_NAMES } from '../mcp/copilot';

import { startAgentDetection, type ServiceAgentDetection } from './agent-detection';
import {
  createLostSessionResidueNode,
  sessionEndTransitions,
  type LostSessionStopOutcome,
} from './lost-session-residue';
import type { ProcResidueFacts } from '../../app/services/cli-transport/proc-residue-facts';
import {
  createMemoryTelemetry,
  type MemoryTelemetrySink,
} from './memory-telemetry';
import {
  createOrphanTaskReconcileNode,
  type OrphanTaskReconcileNode,
} from './orphan-task-reconcile';
import {
  createLostContactProbe,
  createProbeActivityFeed,
  PROBE_SWEEP_INTERVAL_DEFAULT_MS,
  type ExecutionLiveness,
  type LostContactEvent,
} from './probe-dispatch';
import { createVerdictExecutionStopper } from './process-death-watchdog';
import {
  createLostContactTimeoutDispositionNode,
  createWorkspaceDeliveryEnvelopeReader,
} from './probe-dispatch-disposition';
import {
  createRetainedWorkspaceReclaimer,
  isTerminalTaskStatus,
  type RetainedWorkspaceReclaimReport,
} from './retained-workspace-reclaim';
import { createShutdownIncidentNode } from './shutdown-incident';
import type { ServiceStorage } from './storage';
import { createStratixService, type StratixService } from './stratix-service';
import { createNodeCliTransportFactory, laneProfileForKind } from './task-execution';
import { readLaunchSessionLastEventAt, type LaunchSessionRecord } from './task-execution';
import {
  createTaskOutputActivityLedger,
  type TaskOutputActivityObservation,
  type TaskOutputActivityReading,
} from './task-output-activity';
import {
  createWorldPersister,
  readWorldSnapshotFile,
  type WorldPersister,
} from './world-persist';
import { restoreWorldFromDatabase, writeBackRestoredCharacters, type WorldRestoreResult } from './world-restore';
import { restoreWorldFromSnapshot, type WorldSnapshotRestoreResult } from './world-snapshot';

/** 把任意异常压成一行人读的话（启动路径的日志口径：不泄栈、不吞事实）。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 清掉 `restartResume` 续接标记（@since task_1797397222409_4）：task_meta 里该键**在** ⇒
 * 出队守门（task-service 的 requeueTask）才肯接这条 queued 行。落 failed 终态的旁路必须
 * 同步清标记，否则出队守门还会把这条 failed 行当可续接的排队单。
 * read-modify-write 保未知键（与 instance-loader-node 的 updateTaskMeta 同一口径）。
 */
function clearRestartResumeMarker(db: SqliteDatabaseLike, taskId: string): void {
  const row = db.prepare('SELECT task_meta FROM character_tasks WHERE id = ?').get(taskId) as
    | { task_meta?: unknown }
    | undefined;
  const current: Record<string, unknown> = (() => {
    if (typeof row?.task_meta !== 'string' || row.task_meta.length === 0) return {};
    try {
      const parsed: unknown = JSON.parse(row.task_meta);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  })();
  if (!('restartResume' in current)) return;
  delete current.restartResume;
  db.prepare('UPDATE character_tasks SET task_meta = ? WHERE id = ?').run(
    Object.keys(current).length > 0 ? JSON.stringify(current) : null,
    taskId
  );
}

/** 墙钟复核交接回调形态：既有交接泵的同一签名（对账 onTaskRequeued 口径）。 */
export type WallClockHandoff = (record: PersistedTaskRecord) => void | Promise<void>;

/**
 * 墙钟复核交接链工厂（@since task_1797397222409_4 · wall-clock-rebirth）。
 *
 * 事故形态（task_39）：超墙钟的 running 行躲进「服务重启 → 开机对账转 queued → 交接泵重生」，
 *   续接轮把墙钟账清零 ⇒ 重生出一个零 CPU 的只读新进程僵挂，用户只能手工取消。
 * 根因：对账转 queued 那一拍不查墙钟，且 `startedAt` 已被对账抹成 null ⇒ 原始起跑时间
 *   只在**库里 pre-reconcile 的 running 行**上 ⇒ 堵口必须在对账起跑前拍快照。
 *
 * 工厂在**装配这一拍**（对账起跑前）用 `loadRunningTasks` 拍下复核基线；返回的壳回调在
 * 交接时复核：`now - 原始 startedAt >= 该行 timeout_ms（缺省 DEFAULT_TASK_TIMEOUT_MS，
 * 与执行环 effectiveDeadlineMs 同一把尺）` ⇒ 落既有 failed 终态（文案带「墙钟硬超时」）、
 * 清 `restartResume` 标记、带账本投影同步，**不交接**；未超墙钟 / 基线缺失 ⇒ 照旧交给
 * 内层 handoff（合法续接，行为逐字不变）。
 * 失败口径与对账一致：基线读不到 / 落账抛错只记日志，不挡 boot 也不挡其它行的交接。
 */
export function createWallClockResumeHandoff(input: {
  readonly db: SqliteDatabaseLike;
  /** 内层交接（createResumePumpHandoff 的产物）；基线缺失或未超墙钟时交给它。 */
  readonly handoff: WallClockHandoff;
  readonly logger: (line: string) => void;
  readonly storage?: Pick<ServiceStorage, 'syncTaskProjection'>;
  /** 复核时钟（测试可注入固定值）；缺省 = 系统钟。 */
  readonly now?: () => number;
}): WallClockHandoff {
  // 复核基线：对账**起跑前**的 running 行（原始 startedAt / timeout_ms 只在这里读得到）。
  let runningSnapshot: ReadonlyMap<string, PersistedTaskRecord> | null = null;
  try {
    runningSnapshot = new Map(
      loadRunningTasks(input.db).map((task) => [task.id, task])
    );
  } catch (error) {
    input.logger(`[service] 墙钟复核基线读取失败（堵口不设防）：${describe(error)}`);
  }
  return (record) => {
    // 快照缺失（对账窗口内行被并发收尾 / 基线读取失败）⇒ 没有起跑时间就没有超时账
    //   可算 —— 照旧交接，不猜（不误杀合法续接）。
    const snapshot = runningSnapshot?.get(record.id);
    if (!snapshot || typeof snapshot.startedAt !== 'number') {
      return input.handoff(record);
    }
    const timeoutMs = typeof snapshot.timeoutMs === 'number' &&
        Number.isFinite(snapshot.timeoutMs) && snapshot.timeoutMs > 0
      ? snapshot.timeoutMs
      : DEFAULT_TASK_TIMEOUT_MS;
    const elapsedMs = (input.now ?? Date.now)() - snapshot.startedAt;
    if (elapsedMs < timeoutMs) return input.handoff(record);

    // 已超墙钟：不交接（重生必僵挂），落既有 failed 终态并清掉续接标记。
    const endedAt = (input.now ?? Date.now)();
    const reason =
      `墙钟硬超时（已超任务墙钟 ${Math.round(timeoutMs / 1000)}s）：` +
      `服务重启后不再重生只读新进程，任务按超时收束`;
    const failedRecord: PersistedTaskRecord = {
      ...snapshot,
      status: 'failed',
      output: reason,
      endedAt,
    };
    try {
      upsertTask(input.db, failedRecord);
      clearRestartResumeMarker(input.db, record.id);
      input.storage?.syncTaskProjection?.(
        loadTaskById(input.db, record.id) ?? failedRecord
      );
    } catch (error) {
      // 落账失败不挡 boot，也不挡其它行的交接（与对账旁路同口径：失败只记日志）。
      input.logger(`[service] 墙钟复核落账失败（${record.id}）：${describe(error)}`);
      return;
    }
    input.logger(`[service] ${reason}（任务 ${record.id}，启动对账拦截待续交接）`);
  };
}

/** 启动接线的参数（全部可缺席；缺席即降级，不报错）。 */
export interface ServiceBootOptions {
  /** 存储件（A3）—— 给出即：任务全文 / 经验事件由 service 侧独占写。 */
  readonly storage?: ServiceStorage;
  /** 数据目录（与 SQLite / world snapshot 同源）；失败任务现场落在其 task-artifacts 下。 */
  readonly dataDir?: string;
  /**
   * **开发检出的回落根**（可选；@since task_1797783090699_42 · mission_1797782119156_51 缺口）——
   * `stratix_delivery_merge` 的回落正门：发版部署把项目根置于 detached HEAD（有意行为）时，
   * 合并节点若发现主根不在分支上，就改在**这个开发检出**里执行同一套 no-ff 合并流
   * （守卫全保持：dirty 只认 tracked、同树幂等、失败不清洗现场、审计仍归 MCP 工具层）。
   *
   * 缺省（不配 / 空白）⇒ 主根 detached 照旧拒绝（task_1797523891956_9 的守卫语义**逐字不变**，
   * 不静默放宽 —— 孤儿合并提交照旧不产）。解析口径：显式入参优先，缺省回落环境变量
   * `STRATIX_DELIVERY_MERGE_DEV_CHECKOUT`（trim 后非空才算配置；认不出 = 没配置）。
   */
  readonly deliveryMergeDevCheckout?: string;
  /** 库句柄（恢复世界态用）。缺省 = 不恢复（空世界起步）。 */
  readonly db?: SqliteDatabaseLike;
  /**
   * 世界态快照文件路径（@since v3.7 / task_133：missions + characters 落盘，重启可恢复）。
   *
   * 给出即：启动时读回快照（missions + 角色名册）写进 store，并在运行期把状态变化
   * 防抖落盘。缺省 = 不落盘（内存世界态，重启即失 —— 单测与嵌入式用法走这条）。
   */
  readonly snapshotPath?: string;
  /** 世界态持有者（缺省 = core/store 的 worldStore 单例，与 MCP 数据面同一份）。 */
  readonly store?: CoreStore;
  /** 是否起本地 CLI agent 探测（缺省 = 起；执行环的出队守门依赖它）。 */
  readonly detectAgents?: boolean;
  /**
   * 任务执行的 transport 工厂（可选注入口）。
   *
   * 缺省 = 直接 spawn 真实 CLI（cli-transport 的 node-process 工厂）—— 生产口径。
   * 给出即用它跑任务 —— e2e 剧本据此注入 fake adapter（确定性，不调真 CLI、不花 token）。
   *
   * why 是注入口而不是环境变量开关：service 进程内不该藏「按环境变量换执行器」的行为分支
   *   （生产路径与测试路径必须一眼分得开）；谁造 service 谁决定用哪个执行器。
   */
  readonly createTransport?: TaskTransportFactory;
  /**
   * 任务作用域凭据口（SAC A3 × A1 接线）：给出即交给执行环 —— 拉取式认领成功后经它签发作用域令牌
   * （`stratix_task_claim` 回执的 `scope_token`）。组合根给的是 MCP 中央 scope guard 校验用的同一个实例。
   * 缺省 = 执行环不签发（回执的 `scope_token` 为 null；单测 / 嵌入式用法走这条）。
   */
  readonly taskClaimCredentials?: TaskClaimCredentialService;
  /**
   * 凭据存储后端的**可用性探测口**（@since task_1797546394637_3 · AGENT-COMPAT §8 P1-2）——
   *   `store` 形状的凭据来自系统级钥匙串（Linux libsecret）；这类后端**不一定在**。
   *   组合根（boot）会探测一次：可用 ⇒ 注册进进程级注册表（`store` 形状能取值）；
   *   不可用 ⇒ **不注册**（照旧报 capability 缺失，**不静默降级**成 env / file）。
   *
   * why 是注入口：探测是**本机能力**（装了没装、能不能跑起来）⇒ 组合根问一次就够；
   *   单测注入假探测即可钉住「可用 ⇒ 注册 / 不可用 ⇒ 不注册」两条口径，
   *   **不真的 spawn 也不碰系统钥匙串**。
   *   缺省 = 真探测（`secret-tool --version`；不经 shell）。
   */
  readonly secretStoreProbe?: SecretStoreProbe;
  /**
   * run-scoped tool policy / MCP grant 票台（AGENT-COMPAT §8 P1-1，可选注入口）：
   * 给出即用它登记每条任务 run 的工具面（组合根据此向执行环 / MCP 面供给 run 级凭据）；
   * 缺省 = boot 自造一个内存票台（行为与该端口存在前逐字一致 —— 只是多了登记，零额外放权）。
   *
   * why 注入口而不是内部常量：测试要能把票台从 boot 里拿出来断言三态（并发不串 / 重派不继承 /
   * 终态失效），与 taskClaimCredentials 同一条「谁造 service 谁决定凭据台」的口径。
   */
  readonly runToolPolicies?: RunPolicyRegistry;
  /**
   * goal 爬山循环的泵钩子（SAC E15）：给出即交给执行环 —— 门禁管线出结果 / 裁决落定 /
   * 无裁决收场时推进一轮。组合根给的是 goalService 的 `pumpHooks`（同一个实例）。
   * 缺省 = 泵不推进（行为与 E15 之前逐字一致；单测 / 嵌入式用法走这条）。
   */
  readonly goalRounds?: GoalPumpHooks;
  /**
   * 追加指令审计口（steer S2b / mission_1796770596115_10）—— 透传给执行环 ——
   *   受理一条追加指令时把审计条目交给它（组合根给的是落盘实现，一行一条 JSON）。
   * 缺省 = 不注：追加指令照常受理，只是没有审计留痕（行为与该端口存在前逐字一致）。
   */
  readonly onTaskSteer?: (entry: TaskSteerAuditEntry) => void;
  /**
   * 墙钟延长审计口（steer 延时模式，@since task_1797841281754_3）—— 透传给执行环 ——
   *   受理一次墙钟延长时把审计条目交给它（组合根给的是落盘实现，一行一条 JSON，
   *   与路径补授权同写口）。缺省 = 不注：延长照常受理，只是没有审计留痕
   *   （行为与该端口存在前逐字一致）。
   */
  readonly onTaskTimeoutExtend?: (entry: TaskTimeoutExtendAuditEntry) => void;
  /**
   * 扇出闸的生效上限读口（SAC W1）：透传给 createStratixService → 任务管理器 ——
   * 带 parent 的入队在 core 入队分支按它给的上限复审。组合根给的闭包读 A2 的调度策略文件
   * （逐池覆盖）。缺省 = 不注：任务管理器不设闸（行为与 W1 之前逐字一致；单测 / 嵌入式用法走这条）。
   */
  readonly fanoutLimitsFor?: TaskFanoutLimitsProvider;
  /** 副驾 transport 注入口；生产缺省为带 agent-file + stream-json 的真实 Kimi。 */
  readonly copilotTransport?: ChatTransportPort;
  /** 专用、已按白名单裁剪的 MCP endpoint；缺省不装常驻会话（嵌入式旧行为）。 */
  readonly copilotMcpEndpoint?: string;
  /** 显式 false 可关掉主通路，规则路由仍可用。 */
  readonly copilotEnabled?: boolean;
  /** 日志口（缺省 = console.log）。 */
  readonly logger?: (line: string) => void;
  /** 界面命令被 core 拒绝时的上报口（mission_1796653799589_22 K3）；缺省 = 不上报。 */
  readonly onCommandRejected?: CommandRejectionPort;
  /** 需求门账本（mission_1796617749310_16 R2）：任务收尾解析裁定用；缺省 = 不接（completed 照旧直接关单）。 */
  readonly requirementGates?: RequirementGateLedger;
  /** 关单守门端口（mission_1796617749310_16 R2）：注进 mission 管理器；缺省 = 不设守门。 */
  readonly missionCompletionGuard?: MissionCompletionGuard;
  /**
   * 实例注册表（@since v3.3，task_205 / M2-08）。
   *
   * why 可注入：**同一份**注册表要被两处共用 —— 组合根要它装载副本、
   *   容量守门要它定位副本根（归档到 `.stratix/history`）。
   *   两处各造一份 ⇒ 两份清单可能不一致（副本被挪过位置时，解析出的根会打架）。
   *   缺省 = 自己造一份（默认沙盒 + 进程 cwd 快照）—— 单测与嵌入式用法走这条。
   */
  readonly instanceRegistry?: InstanceRegistry;
  /**
   * 项目注册表（@since task_1797345040499_19 · project-register-r1）——
   * **派单根**按项目查检出路径的依据（退役「派单根回落进程 cwd」旧机制）。
   *
   * why 是端口：注册表是 app 层的落盘件（`<dataDir>/project-registry.json`），
   *   boot 这一层只问「这个项目落在哪个仓」—— 一份口径。
   * 缺省 = 本进程没有注册表 ⇒ 派单根回落既有口径（实例清单 → 进程 cwd），行为逐字不变。
   */
  readonly projectRegistry?: ProjectRegistryService;
  /**
   * 保留工作区回收（终态 + 证据齐 ⇒ 回收）的调度参数（@since task_1797351233862_52）。
   *
   * why 是参数而不是硬开关：开机跑一次 + 周期清扫是**产品路径**（保留目录只进不出的根因），
   *   但节奏（周期多长、静默期多宽、单轮上限多少）属于运维口径 ⇒ 交给组合根。
   * 缺省 = 开机跑一次 + 每 30 分钟一次；`intervalMs: 0` ⇒ 只在开机跑一次；
   * `enabled: false` ⇒ 完全不跑（嵌入式 / 单测用）。
   */
  readonly retainedWorkspaceReclaim?: {
    readonly enabled?: boolean;
    readonly intervalMs?: number;
    /** 静默期（收尾后多久才回收；缺省 30 分钟）。 */
    readonly graceMs?: number;
    /** 单轮回收上限（缺省 200）。 */
    readonly limit?: number;
    /** 只列清单不删（排障用）。 */
    readonly dryRun?: boolean;
    /**
     * 是否认「显式 retain ⇒ 永不动」这条既有契约（缺省 = 认）。
     * 关掉它 ⇒ 显式 retain:true 的工作区也按「终态 + 证据齐」回收。
     */
    readonly honorExplicitRetain?: boolean;
    /**
     * 分支清扫删支闸（@since task_1797643767869_3）：真删已回收工作区的未合并分支。
     * 缺省关 = 只出清单不删；只收 `deleteBranches`（`limit` / `gate2Enabled` 不从配置面接）。
     */
    readonly branchSweep?: {
      readonly deleteBranches?: boolean;
    };
  };
  /**
   * 停机事故件（shutdown incident）的调度参数（@since task_1798511292814_76）。
   *
   * 服务存活期周期写心跳文件；下次启动若发现「心跳停了 + 没有正常停机记录」
   *   ⇒ 判上次非正常退出，落一份停机事故件（时间窗 / 上次在办任务清单 / 信号未知）。
   *
   * why 是参数块而不是硬开关：心跳窗口与过期阈值是**运维口径**（拍多密、多久算停）⇒ 交给组合根；
   *   判定语义钉死在 `app/services/shutdown-incident.ts`（纯判据）与
   *   `service/shutdown-incident.ts`（运行时节点）里，这里只给阈值与开关。
   *
   * 缺省 = 装着（心跳 30 秒一拍、过期阈值 90 秒）；`enabled: false` ⇒ 显式关（嵌入式 / 单测用）。
   * 装这个面要求 `options.dataDir` 已给：心跳 / 正常停机记录 / 事故件都落 `<dataDir>/` 下。
   */
  readonly shutdownIncident?: {
    /** 完全不装这个面；缺省 = 装。 */
    readonly enabled?: boolean;
    /** 心跳窗口（毫秒）；缺省 30_000。 */
    readonly heartbeatIntervalMs?: number;
    /** 心跳过期阈值（毫秒）；缺省 90_000。 */
    readonly staleAfterMs?: number;
  };
  /**
   * 运行中子 agent 失联探测与必达通知（probe-dispatch，@since task_1797645439789_15）。
   *
   * why 是参数块而不是硬开关：巡检周期 / 非活动阈值 / 无进展拍数 / 投递重试这些都是
   *   运维口径 ⇒ 交给组合根；判定语义（三类失联判据、事件形状、直投语义）钉死在
   *   `probe-dispatch.ts` 里，这里只给阈值与开关。
   *
   * 缺省 = **不起**（不传 ⇒ 探测器缺席，行为与现状逐字一致）；`enabled: false` ⇒ 显式关。
   * 起探测器要求 `options.dataDir` 已给：死信台账落 `<dataDir>/probe-dispatch-dead-letters.jsonl`。
   *
   * `deliver` 缺省接 `console.log`（boot 进程内的通知面：探测到失联当场喊出来，
   *   不经总线 / pushNotice 那条「等下一轮」的排队路径 —— 直投语义）；
   *   部署方要接自己的通知面（webhook / 邮件）就显式传这个口。
   */
  readonly lostContactProbe?: {
    readonly enabled?: boolean;
    /** 巡检周期（毫秒）；缺省 60_000；`0` = 只在 boot 手动触发口跑（不起定时器）。 */
    readonly sweepIntervalMs?: number;
    /** 非活动阈值（毫秒）；缺省 600_000；任务自带 `idleTimeoutMs` / `timeoutMs` 优先于它。 */
    readonly inactivityTimeoutMs?: number;
    /** 无进展判定的连续巡检拍数；缺省 3。 */
    readonly stalledSweeps?: number;
    /** 直投失败的最大尝试次数；缺省 3。 */
    readonly deliverMaxAttempts?: number;
    /** 重试退避基数（毫秒）；缺省 1_000（指数退避：1s、2s、4s…）。 */
    readonly deliverBackoffBaseMs?: number;
    /** 死信台账滚动上限（行）；缺省 500。 */
    readonly deadLetterMaxLines?: number;
    /**
     * timeout 判定后的处置策略（@since task_1798378584096_10）：
     *   `'fail'`（缺省）= 探测判定 timeout ⇒ 自动把失联任务落 failed（失败前缀
     *   `空闲超时：` ⇒ 引擎 idle_timeout 分类码 ⇒ 改派由既有改道链按码自行裁决，
     *   本处置不碰 mission 相位）；`'reassign'` = 处置留痕写明改派意图
     *   （**动作仍是落 failed** —— 改派由既有改道链承接，不做第二套双结算改派）。
     */
    readonly timeoutDisposition?: 'fail' | 'reassign';
    /**
     * **执行体活性护栏**（@since task_1798465934725_7 · 长静默命令失联误杀修复）；
     * 缺省 = **护栏生效**（键缺席即开）。
     *
     * what：判死前问一句「这条任务还有没有活着的执行体」—— 有 ⇒ 本次 timeout 判定站不住
     *   （worker 在跑一条无输出的长命令：全量 jest 365s+ ⇒ 事件流静默 ≠ 失联）⇒
     *   不落 failed，活动锚刷新、idle 从新锚起算（真挂死交传输层看门狗裁决）。
     * `false` ⇒ 显式关（行为逐字回到护栏之前）。
     */
    readonly executionLivenessGuard?: boolean;
    /**
     * 直投 sink 端口（进程内同步直调；缺省 = console.log）。
     * 抛错 = 投递失败 ⇒ 走指数退避重试 → 超限落死信台账。
     */
    readonly deliver?: (event: LostContactEvent) => void;
  };
  /**
   * 会话结束残留清单（task_1797909300380_12）—— 会话一旦结束（closed / interrupted 的
   *   前后快照转变），它名下仍在跑的任务 + 背后残留的 worker 进程立刻沿**既有**分级投递面
   *   （escalation-chain，二级 → 副驾事件档案 → IM）投出去；停止走既有三入口
   *   （session_interrupt / 任务取消 / 孤儿受控收尾），**不新增终止语义、不新增 MCP 工具**。
   *
   * why 是参数块而不是硬开关：投递口是组合根的接线（生产 = escalationChain.deliver），
   *   进程事实探针是测试注入口（假 /proc 根）—— 谁造 service 谁决定投到哪、探什么。
   * 缺省（不传 / enabled:false / deliver 缺席）= **不起**（不订阅、不投递，行为与现状逐字一致）。
   */
  readonly lostSessionResidue?: {
    /** 显式 false 可关（嵌入式 / 单测用）；缺省 = 传了 deliver 就起。 */
    readonly enabled?: boolean;
    /**
     * 投递口（升级链服务面 —— 节点只认 deliver；缺席 = 没人接清单 ⇒ 整个面不起）。
     * 生产接 `escalationChain.deliver`（本组合根的同一个实例 —— 台账只有一份）。
     */
    readonly deliver?: (input: {
      readonly event: string;
      readonly by: string;
      readonly taskId?: string | null;
      readonly context?: string | null;
    }) => Promise<{ readonly status: 'delivered' | 'recorded' | 'channel_unavailable' | 'failed' }>;
    /** 进程残留事实探针（可选注入口；缺省 = 清单里如实标「进程事实不可得」）。 */
    readonly procFactsOf?: (taskId: string) => ProcResidueFacts | null;
  };
  /**
   * 网关周期内存遥测（@since task_1798397072645_9 · SPEC m16）—— 每周期落一行结构化 JSON
   * （RSS / heap / external / arrayBuffers + 可归因子系统计数）；RSS 超阈值 ⇒ 同一行升格 warn。
   *
   * why 是参数块而不是硬开关：周期与阈值是运维口径 ⇒ 交给组合根。缺省 = **开**（300 秒一行、
   *   4 GiB 升格）—— 事故（2026-12-27 systemd-oomd 杀网关本体）之后，「没有内存遥测」才是异常态。
   * `enabled: false` ⇒ 完全不起（嵌入式 / 单测用）；`intervalMs: 0` ⇒ 只采开机基线一行。
   * `sink` 缺省 = console.info / console.warn 直写 —— 不走 boot 的单线 `logger`（那条线无级别，
   *   且 index.ts 给它套了降噪门的 observePeriodic；遥测自带级别、不进采样与合并）。
   */
  readonly memoryTelemetry?: {
    /** 显式 false 可关（嵌入式 / 单测用）；缺省 = 开。 */
    readonly enabled?: boolean;
    /** 采样周期（毫秒）；缺省 300_000；`<= 0` = 只采开机基线（不起定时器）。 */
    readonly intervalMs?: number;
    /** RSS 升格阈值（字节）；缺省 4_294_967_296（4 GiB）。 */
    readonly rssWarnBytes?: number;
    /** 输出口（缺省 console.info / console.warn；单测注入收集 sink）。 */
    readonly sink?: MemoryTelemetrySink;
  };
}

/** 启动产物：一个可停的 service。 */
export interface BootedStratixService {
  /** 组合根本体（A1）：store / runtime / 三个写入面 / 执行环。 */
  readonly service: StratixService;
  /** 世界态恢复结果（角色数 / 单位数 / 读到的行数）。 */
  readonly restore: WorldRestoreResult;
  /** 快照恢复结果（missions + characters；没给快照路径时全 0）。 */
  readonly snapshot: WorldSnapshotRestoreResult;
  /** 落盘件（未给快照路径时为 null）；stop 时会落最后一次盘。 */
  readonly persister: WorldPersister | null;
  /** agent 探测句柄（未起探测时为 null）。 */
  readonly detection: ServiceAgentDetection | null;
  /** Atlas 只读聚合口；无数据库时为 null。调用它不会切换或重载活跃实例。 */
  readonly atlas: AtlasProjectionService | null;
  /** Agent 当前归属移动；无数据库时为 null。 */
  readonly agentMoves: AtlasAgentMoveService | null;
  /** Atlas 系统级副驾；无持久化名册时不接，避免产生无法执行的任务。 */
  readonly copilot: AtlasCopilotService | null;
  /** task_175：只读契约与 xproject 信箱；无数据库时不提供消息通道。 */
  readonly collaboration: AtlasCollaborationService | null;
  /** task_176：三段式联调；必须同时具备数据库名册与编排状态落盘目录。 */
  readonly jointDebug: AtlasJointDebugService | null;
  /** 与联调共用的受控集成管线；供全局 MCP 工具复用。 */
  readonly integrationPipeline: IntegrationPipeline | null;
  /** 常驻副驾会话观察口；无专用工作区时为 null。 */
  readonly copilotSession: AtlasCopilotSessionService | null;
  /** 跨进程运行偏好的 dataDir 真相源。 */
  readonly backendPreferences: BackendPreferencesStore | null;
  /** 自定义模型配置、自检与 transport；无 dataDir 时为 null。 */
  readonly copilotModel: CopilotModelService | null;
  /** 默认副驾的 dataDir 持久化口；HTTP 设置与 CLI 装配共读这一份。 */
  readonly copilotAgents: AtlasCopilotAgentStore | null;
  /** task_186：评估-优化自循环；复用同一 CLI transport 与角色名册，审计落 dataDir。 */
  readonly evalLoops: EvalOptimizeLoopService;
  /**
   * 运行中子 agent 失联探测器句柄（probe-dispatch，@since task_1797645439789_15）；
   * 未配置（缺省）或没给 dataDir 时为 null。`sweep()` 是手动触发口（排障 / 单测用）。
   */
  readonly lostContactProbe: {
    /** 单拍巡检：返回本拍新产出的失联事件数（boot 开机不自动跑第一拍 —— 运行态观测环）。 */
    readonly sweep: () => Promise<number>;
  } | null;
  /**
   * 停机事故件节点句柄（@since task_1798511292814_76）；没给 dataDir 或显式关掉时为 null。
   * `listIncidents()` 是**只读**查询口（列停机事故件，新 → 旧）；`lastIncident()` 是本次启动
   * 检出的那一份（没有 ⇒ null）。
   */
  readonly shutdownIncident: {
    readonly lastIncident: () => ShutdownIncident | null;
    readonly listIncidents: () => ShutdownIncident[];
  } | null;
  /**
   * 泵侧输出活动**影子账**读口（@since task_1798450459820_7 · 判死留痕钉）；
   * 未配 storage（缺省 / 夹具）时为 null。读数与组合根真账（index.ts）同一口径 ——
   * 上浮只为排障 / 单测可对照「判死留痕里的泵侧时刻」，生产读面仍走组合根的读口。
   */
  readonly outputActivityShadow: {
    readonly read: (taskId: string) => TaskOutputActivityReading | null;
    /**
     * 影子账**观测口**（与真账同款口径：running + 有信息量输出 ⇒ 记一笔输出活动）——
     * 生产喂食走 `persistTask` 包装写口（上面的装配注释）；写面上浮只为排障 / 单测拨针。
     */
    readonly observe: (record: TaskOutputActivityObservation) => void;
    /**
     * ①级判据埋点**喂食口**（失联探测器在跑时才有；缺省装配 = 无此键）——
     * 即探测器 activityFeed 的 `mark(taskId, at?)`（排障 / 单测拨判定拍用）。
     */
    readonly markActivity?: (taskId: string, at?: number) => void;
    /**
     * 影子账**工作区进展喂食口**（`markWorkspaceProgress`，带显式时刻）——
     * 与 markActivity 成对：同刻喂两本账 = 复现「①级判据与泵侧读数同源」的生产拍。
     */
    readonly markWorkspaceProgress?: (taskId: string, at?: number) => void;
  } | null;
  /**
   * 会话结束残留节点句柄（task_1797909300380_12）；未配置（缺省 / enabled:false /
   * deliver 缺席）时为 null。`stopAndReport(taskId, reason?)` 停一条残留任务并沿同一投递面
   * 如实回执（stopped 带相位 / settled 受控收尾 / failed 如实带码）—— 「IM 可停」的进程内入口。
   */
  readonly lostSessionResidue: {
    readonly stopAndReport: (
      taskId: string,
      reason?: string,
    ) => Promise<LostSessionStopOutcome>;
  } | null;
  /**
   * 按 id 查**在档**角色（@since mission_1796650494948_11 R2）：store 里没有就查 characters 表，
   * 两处都没有返回 undefined。派单 cwd 与 MCP 角色守门（`host.findCharacterRecord`）共用这一把尺子 ——
   * 守门据此把「在档但被换出活跃副本」与「不存在」分开报。只读，不改任何写路径。
   */
  readonly resolveCharacter: (characterId: string) => CharacterView | undefined;
  /**
   * **残单收编**（@since task_1797086285215_18）：把「账本里在办、世界态里没有」的任务行
   * 收编进世界态（内存态回填；**不写账本**）。组合根把它接到 MCP host 的
   * `adoptResidualTask` 端口 —— `stratix_task_status` / `stratix_task_cancel` 在世界态里
   * 找不到这条任务时收编它，三口径（list / status+cancel / world_snapshot）就此对齐。
   *
   * 无数据库（没给 db）⇒ 收编无从谈起（没有账本可读）⇒ 回 `not_found`（工具层照旧报 task_not_found）。
   */
  readonly adoptResidualTask: (taskId: string) => ResidualAdoptionOutcome;
  /**
   * 派发链的**项目根解析口**（@since task_1797096446632_29）：活跃实例的项目根
   * （角色不在档 / 副本不在 ⇒ 回落进程 cwd）。
   *
   * why 要交出来：派单受理前的**分支前置校验**要问「这个角色的任务工作区会建在哪个仓库里」——
   *   判据必须与执行环同一把尺子（执行环的 cwdProvider 就是它，见 taskExecution.cwdProvider）。
   */
  readonly resolveDispatchRoot: (characterId?: string, instanceId?: string) => string;
  /**
   * **开发检出的回落根**（@since task_1797783090699_42 · mission_1797782119156_51 缺口）——
   * `stratix_delivery_merge` 组合根接线用的读口：主根 detached 时合并改在这个开发检出里执行
   * （同一套守卫 + 同一套 no-ff 合并流）；没配（缺省）⇒ null ⇒ 主根 detached 照旧拒绝。
   * 每次调用现读 options（解析时机归组合根，boot 不缓存）。
   */
  readonly resolveDeliveryMergeDevCheckout: () => string | null;
  /** 项目级单活跃驱动者；无 dataDir 时使用进程内存实现，守门语义不变。 */
  readonly drivers: TaskDriverService;
  /**
   * 开机孤儿任务对账的**完成句柄**（@since task_243 R4）。
   *
   * why 要交出这个 Promise：开机对账是**异步**的（现场保存是 IO），收尾包含
   *   「现场保存 → 最终 upsert → 日志」三段。此前 boot 里只有一句游离的 `void reconcileOrphanedTasks(...)`
   *   ⇒ 调用方无从知道它什么时候收完 ⇒ 收尾可能落在「库已关 / 测试已结束」之后
   *   （真实现象：Jest 摘要已打印，异步 rescue 还在 console.log ⇒ `Cannot log after tests are done` ⇒ exit 1）。
   *   现在 boot 保存并返回**实际那个 Promise**（含 then/catch 的日志收尾）⇒ 收尾**可观察、可等待**。
   *
   * 语义：
   *   - 无数据库（没给 db）⇒ **null**（压根没对账这一件事 —— 不用「0 对账」冒充做过）；
   *   - 有数据库 ⇒ resolve 时**全部收尾已完成**（queued / failed 已落库 + 现场保存 + 日志都结束）；
   *   - 对账本身失败 ⇒ 记日志后 resolve 成「0 对账」（不挡 boot，与快照恢复降级同口径）。
   */
  readonly orphanReconcile: Promise<OrphanTaskReconcileResult> | null;
  /**
   * 开机孤儿**排队**任务对账的结果（task_255）。
   *
   * why 交出它：开机对账是**同步**的（未派发的任务没有现场要存），收尾即返回值本身；
   *   交出它 ⇒ 调用方能证明「启动时真的对账了、作废了几条、哪几条」，
   *   而不只是看到一个方法存在。
   * 语义：无数据库 ⇒ 「0 对账」（没对账这件事，不冒充做过）；对账失败 ⇒ 记日志后 0 对账。
   */
  readonly orphanQueuedReconcile: OrphanQueuedReconcileResult;
  /**
   * 自循环启动对账的结果（task_250）。
   *
   * why 要交出这个列表：开机对账是**同步**的（只读盘 + 写一条审计），收尾即返回值本身；
   *   交出它 ⇒ 调用方能证明「启动时真的对账了、对了哪几条」，而不是只看到一个方法存在。
   */
  readonly evalLoopReconcile: readonly EvalOptimizeReconcileEntry[];
  /**
   * 开机那一轮保留工作区回收的结果（@since task_1797351233862_52）。
   *
   * why 交出它：回收是**异步**的（扫盘 + 删目录）⇒ 调用方要能等到「这一轮收完」再断言
   *   （目录真的没了、审计真的落了行），而不是只看到一个方法存在。
   * 语义：无数据目录 / 机制被关 ⇒ null（压根没这件事，不用「0 回收」冒充做过）。
   */
  readonly workspaceReclaim: Promise<RetainedWorkspaceReclaimReport | null> | null;
  /**
   * run-scoped tool policy / MCP grant 票台（AGENT-COMPAT §8 P1-1）：每条任务 run 按
   * **它自己的交付合同**推导出的工具面（policy + grant），run 结束（终态）即失效。
   * 交出来 ⇒ 调用方 / 测试能直接问「这一轮 run 拿到的是什么面」，而不是只能靠行为反推。
   * 缺合同的任务不签发（票台里没有它的行）；不在册 / 已失效的查询恒 null（拿不到旧面）。
   */
  readonly runToolPolicies: RunPolicyRegistry;
  /**
   * 凭据存储后端的注册结论（@since task_1797546394637_3 · AGENT-COMPAT §8 P1-2）。
   *
   * why 交出来：注册是**本机能力**问题（装了 libsecret 没装）⇒ 「`store` 形状能不能用」
   *   是个**可观察的事实**，不该只体现在一行日志里。
   *   交出来 ⇒ 调用方 / 单测能直接问「注册了没、为什么」（registered / reason / probe）。
   *
   * 语义：
   *   - 探测可用 ⇒ 已注册进进程级注册表（并设为缺省后端）⇒ `store` 形状能取值；
   *   - 探测不可用 / 探测抛错 ⇒ **没注册** ⇒ `store` 形状照旧报 `capability_unavailable`；
   *   - 已注册过（幂等）⇒ 不重复探测、不重复注册。
   */
  readonly secretStoreRegistration: SecretStoreRegistrationOutcome;
  /** 收干净：停探测 → 退 service（执行环 / 养成回路 / runtime 依次退订）。幂等。 */
  stop(): void;
}

/** 在办任务的状态词（副本切换日志的计数口径：排队 / 执行中 / 等批准）。 */
const IN_FLIGHT_TASK_STATUSES: ReadonlySet<string> = new Set(['queued', 'running', 'awaiting_approval']);

/** 一份世界态里要进日志的两个计数（只记条数，不记角色名与任何正文）。 */
interface InstanceSwitchCounts {
  readonly characters: number;
  readonly inFlightTasks: number;
}

/** 副本 id 的日志写法：null = 大厅。 */
function instanceLabel(instanceId: string | null): string {
  return instanceId ?? '大厅';
}

function instanceSwitchCounts(state: WorldState): InstanceSwitchCounts {
  return {
    characters: state.characters.length,
    inFlightTasks: (state.tasks ?? []).filter((task) => IN_FLIGHT_TASK_STATUSES.has(task.status)).length,
  };
}

/**
 * 整份替换的那一帧（`store.replaceEntities`：五类实体同时换成新数组）—— 认得出它，
 * 才知道哪一帧不是「替换前」。
 */
function replacedAllEntities(before: WorldState, after: WorldState): boolean {
  return (
    before.missions !== after.missions &&
    before.characters !== after.characters &&
    before.units !== after.units &&
    before.tasks !== after.tasks
  );
}

/** 副本切换日志那一行（@since mission_1796650494948_11 R2）：只含副本 id 与条数，不含正文。 */
export function formatInstanceSwitchLine(
  from: string | null,
  to: string | null,
  before: InstanceSwitchCounts,
  after: InstanceSwitchCounts
): string {
  return (
    `[service] 副本切换：${instanceLabel(from)} → ${instanceLabel(to)}；` +
    `角色 ${before.characters} → ${after.characters}，在办任务 ${before.inFlightTasks} → ${after.inFlightTasks}`
  );
}

/**
 * 副本切换日志（@since mission_1796650494948_11 R2）：`activeInstanceId` 每变一次经 logger 打一行，
 * 事后不必再靠 HTTP 读请求的形状去猜「有人进了副本」。返回退订函数（随 stop() 解除）。
 *
 * why 订阅句柄要交出去：监听器挂在 store 上，不退订就是泄漏（与 world-persist 同一纪律）。
 * why 「替换前」的计数不取上一帧：进出副本是**两帧**—— 先整份替换实体（副本 id 还是旧的），
 *   再写 activeInstanceId；上一帧已经是替换之后的样子。故基线在整份替换那一帧不动，
 *   停在替换之前；没有替换、只改副本 id 的切换，基线就是上一帧。
 */
export function startInstanceSwitchLog(
  store: CoreStore,
  logger: (line: string) => void
): () => void {
  let last = store.getState().activeInstanceId ?? null;
  // 「替换前」的基线：最近一份**不是整份替换**的世界态。
  let baseline = store.getState();
  return store.subscribe((state) => {
    const next = state.activeInstanceId ?? null;
    if (next === last) {
      if (!replacedAllEntities(baseline, state)) baseline = state;
      return;
    }
    logger(formatInstanceSwitchLine(last, next, instanceSwitchCounts(baseline), instanceSwitchCounts(state)));
    last = next;
    baseline = state;
  });
}

/**
 * 装起 service 进程的大脑。
 *
 * boot 失败会**抛**出去：调用方（gateway 启动序列）据此终止启动 —— 半启动的服务
 * 比不启动更糟（路由挂着但没有运行时，MCP 会如实报「命令没落地」而不是假装成功）。
 */
export function bootStratixService(options: ServiceBootOptions = {}): BootedStratixService {
  const logger = options.logger ?? ((line: string): void => console.log(line));

  // ===== ⓪-sec 凭据存储后端注册（SecretRef `store` 形状的生产装配；@since task_1797546394637_3）=====
  // why 排在最前：后端在不在位，是**服务能不能兑现 `store` 形状凭据**的前提。
  //   组合根（这里）注册 ⇒ 探测结论在 boot **返回前**就有（不race：服务开跑后的第一个
  //   `store` 引用不会落进「还没注册」的窗口 ⇒ 不会随机报**假** capability 缺失）。
  //   探测不可用 / 探测抛错 ⇒ **不注册**（照旧报 capability 缺失，**绝不**静默降级成 env / file）。
  //   幂等：进程级注册表按 id 存 ⇒ 重复 boot 不会重复注册（第二次直接报「此前已注册」）。
  const secretStoreRegistration = registerSecretStoreProviders({
    ...(options.secretStoreProbe !== undefined ? { probe: options.secretStoreProbe } : {}),
  });
  // 一行结构化日志（**不含凭据值、不含探测输出**）。
  logger(`[service] ${formatSecretStoreRegistrationLine(secretStoreRegistration)}`);

  // ===== ⓪-inc 停机事故件（心跳 + 开机对账；@since task_1798511292814_76）=====
  // why 排在组合根**之前**：开机对账要在服务开跑（执行环随时可能派活）之前就把
  //   「上次非正常退出」这件事落成事故件 —— 先记现场，再干活。
  // 判据（纯函数）在 `app/services/shutdown-incident.ts`；运行时节点在 `./shutdown-incident.ts`；
  //   落盘 IO 在 `app/services/shutdown-incident-node.ts`。
  //
  // 缺省 = 装着（心跳 30 秒一拍 / 过期阈值 90 秒）；没给 dataDir ⇒ 不装（没有落盘位置）；
  //   `enabled: false` ⇒ 显式关（嵌入式 / 单测用）。
  const shutdownIncidentNode =
    options.dataDir && options.shutdownIncident?.enabled !== false
      ? createShutdownIncidentNode({
          dataDir: options.dataDir,
          ...(options.shutdownIncident?.heartbeatIntervalMs !== undefined
            ? { heartbeatIntervalMs: options.shutdownIncident.heartbeatIntervalMs }
            : {}),
          ...(options.shutdownIncident?.staleAfterMs !== undefined
            ? { staleAfterMs: options.shutdownIncident.staleAfterMs }
            : {}),
          // 「上次在办任务清单」从**任务账本**读（`character_tasks` 的在办词表，
          //   与 `stratix_task_list` 的 active 视图同源）；库没开 ⇒ 空清单（如实为空，不猜）。
          readInFlightTasks: () => readInFlightTaskSnapshot(options.db ?? null),
          logger,
        })
      : null;
  // 开机对账 + 写本次心跳 + 起心跳拍（幂等）。
  shutdownIncidentNode?.start();

  // ===== ⓪ 默认沙盒物化（M1-07）+ 副本装载 / 归档端口 =====
  // why 排在组合根之前：注册表与两个端口是**组合根的输入件**（runtime 起来就握在手里），
  //   且实例清单要在第一帧广播里就带着默认沙盒（大厅卡片的数据源）⇒ 必须在 runtime 起来前备好。
  //
  // 默认沙盒 = 注册表里的一条真实记录（instanceId = DEFAULT_INSTANCE_ID，path = 进程 cwd 快照）
  //   ⇒ 大厅有卡、`project.enter(DEFAULT_INSTANCE_ID)` 能进、旧数据（instance_id IS NULL 的行）
  //   按 COALESCE 口径落它名下（design §2.4 R1-04 / §7.1 M1-07 行）。
  const store = options.store ?? worldStore;
  // 各副本的实体镜像（@since task_1798725039410_7 · 跨副本 steer / 合同修订回路）：
  //   组合根先装上（幂等）—— 装载那一拍的 publish 与跨副本写回都要这张表在，
  //   否则「非活动副本的那条任务」在进程里无处可取（跨副本动作只能结构化拒收）。
  ensureInstanceMirror(store);
  const instanceRegistry =
    options.instanceRegistry ??
    createInstanceRegistryWithDefaultSandbox({
      cwd: nodeProcessCwd(),
      // 分支（@since v3.3，task_187 / M1-13）：副本名牌上的「分支」一行。
      // 取不到 = null（未知不是错误）⇒ 名牌不画「分支」那一段，不猜。
      branch: nodeProcessGitBranch(),
    });
  // 实例根解析口（副本 id → 项目根；注册表为准，副本被挪过位置也能找对）。
  //   两个端口共用**同一份**解析口（物化要它找 `.stratix/roster`，归档要它找 `.stratix/history`）
  //   —— 一份解析口 ⇒ 两处不会各自解释出不同的根。
  const resolveInstanceRoot = createInstanceRootResolver(instanceRegistry);
  // cwd 与 <stratix-project> 必须看同一个角色当前归属；Atlas 移动后不能再只读活跃实例。
  const resolveCharacter = (characterId: string) => {
    const inMemory = store.getState().characters.find((character) => character.id === characterId);
    if (inMemory || !options.db) return inMemory;
    const persisted = loadCharacters(options.db).find((character) => character.id === characterId);
    return persisted ? recordToCharacterView(persisted) ?? undefined : undefined;
  };
  // 残单收编（@since task_1797086285215_18）：账本里在办、世界态里没有的那一行 ⇒ 装进世界态。
  //   why 在 boot 里给：这一层同时握着**世界态**（store）与**账本**（db）—— MCP 工具层两样都不碰。
  //   why 不在 boot 里**主动**收编：开机水合会打破被三处单测钉死的大厅态铁律
  //   （「任务不进内存态 ⇒ 开机这一拍交还 0 条」）—— 收编只发生在**有人问**的时候。
  const adoptResidualTask = (taskId: string) => {
    if (!options.db) return { reason: 'not_found' } as const;
    return adoptResidualTaskIntoWorld(store, options.db, {
      taskId,
      instanceId: store.getState().activeInstanceId,
    });
  };
  const resolveDispatchInstanceId = (characterId?: string) => {
    const state = store.getState();
    const character = characterId ? resolveCharacter(characterId) : undefined;
    if (!character) return state.activeInstanceId;
    // null 是显式「待分配」，不能用 ?? 回落到旧活跃项目；只有老档案的 undefined 才走旧口径。
    return character.instanceId === undefined ? state.activeInstanceId : character.instanceId;
  };
  /**
   * 派单根（**唯一取值点**）—— @since task_1797345040499_19 · project-register-r1。
   *
   * 取值顺序（新的在前）：
   *   ① **项目注册表**：角色的实例 → 规范项目 id → 注册表里的检出路径。
   *      这是「退役派单根回落进程 cwd」的那一步：派单落哪个仓由**项目登记**说了算，
   *      不再由服务进程启动目录说了算 ⇒ 一个服务进程能同时管多个仓库。
   *   ② 实例清单（迁移期的内部兼容别名层）：旧 `wsp_*` 实例的 path。
   *   ③ 进程 cwd（最后的回落 —— 没有任何登记时的既有行为，逐字不变）。
   *
   * why 项目 id 从实例 id 推：既有系统的归属维度是 `instanceId`（core 契约，本单禁改），
   *   而项目 id **同时**就是一个实例 id（约定见 project-registry.ts 的 ProjectRegistryMirror）⇒
   *   `canonicalProjectId` 这一步把旧 `wsp_*` 映射到 `stratix`（旧 wsp 前缀迁移映射）。
   *
   * why 任务自带的项目维度优先（@since task_1797345040499_19 · 现场验证补缺）：
   *   角色档案的归属可以是 null（待分配）⇒ 只看角色会一路退回进程 cwd；
   *   而派单时调用方已经显式指定了项目 ⇒ 任务行的 `instanceId` 才是这次派发的项目真相源。
   */
  /**
   * 实例 id → 项目注册表条目（@since task_1798354347777_3 · world 源任务派单）。
   *
   * why 不能只走 `canonicalProjectId`：那张迁移映射表把**所有**未知 `wsp_*` 都映射到
   *   `stratix`（旧动态副本口径），而「新登记项目 id = 实例 id 原样」的登记形态
   *   （project-registry.ts 的 ProjectRegistryMirror 约定）下，`wsp_world` 这类
   *   **显式登记过的项目**会被误映射成宿主仓 ⇒ 派单根落错仓（world 单派进主仓）。
   *
   * 取值顺序：① 按**原始实例 id 直查**（新登记项目 id 就是实例 id ⇒ 直接命中）；
   *   ② 未命中再走 `canonicalProjectId`（旧 `wsp_*` 迁移期兼容：`wsp_sandbox`→`stratix`）。
   *   对既有 id 行为逐字不变（`wsp_sandbox` 直查不命中 ⇒ 落②，与旧路径同一落点）；
   *   显式登记过的项目（`wsp_world`）在①命中，不再被②误吸走。
   */
  const registeredProjectForInstance = (instanceId: string) => {
    const registry = options.projectRegistry;
    if (!registry) return undefined;
    // 不走 registry.get()：它把入参 canonical 化（下划线→连字符），会把「wsp_world」
    // 这类**实例 id 字面量登记**折成不存在的项目 —— 直查按登记 id 原样比对。
    const literal = registry.list().find((item) => item.projectId === instanceId);
    if (literal) return literal;
    return registry.get(canonicalProjectId(instanceId));
  };
  const resolveDispatchRoot = (characterId?: string, instanceId?: string): string => {
    // 任务自带的项目维度优先：派单时调用方显式指定了项目（`instance` 参数），
    // 而角色档案可能还没分配归属（instance_id = null = 待分配）⇒ 只看角色会退回进程 cwd。
    const target = instanceId ?? resolveDispatchInstanceId(characterId);
    if (target) {
      const registered = registeredProjectForInstance(target);
      if (registered && registered.status === 'active' && registered.checkoutPath) {
        return registered.checkoutPath;
      }
    }
    return (target ? resolveInstanceRoot(target) : undefined) ?? nodeProcessCwd();
  };
  /**
   * 项目身份解析（**解析不到显式目标就不猜**）—— @since task_1797381429050_17 · cwd-fallback。
   *
   * ============ 为什么与 `resolveDispatchRoot` 分家（两件事，两把尺）============
   *   - `resolveDispatchRoot` = **执行位置**（任务在哪个目录跑）：解析不到实例根时回落**进程 cwd**
   *     （本地执行的既有口径，保留 —— 改了会让「无归属任务在本地跑不起来」）。
   *   - 本口 = **项目身份**（任务属于哪个项目）：回落进程 cwd ⇒ 把「服务进程恰好启动在哪个检出」
   *     变成任务的项目身份 ⇒ 宿主偶然状态被当成了任务的项目（真事故形态：待分配任务拿到
   *     「根目录 <进程 cwd 所在检出>」的 `<stratix-project>` 块）。
   *     ⇒ 这一段回落被切断：**解析不到显式目标就没有项目身份**（回落空 ⇒ 不注入块）。
   *
   * 取值顺序（与 `resolveDispatchRoot` 同款，显式在前）：
   *   ① **项目注册表**：实例 → 规范项目 id → 登记的检出路径（显式登记）。
   *   ② **实例清单**：实例 id → 登记的项目根路径（显式登记；默认沙盒在这里，
   *      它的 path 就是进程 cwd 快照 —— 这是**登记过的**本机项目，不是猜出来的）。
   *   ③ 查不到 ⇒ **没有项目身份** ⇒ 返回 undefined（**不回落进程 cwd**）。
   *
   * why 默认沙盒仍能拿到本机项目的契约块：默认沙盒在实例清单里**恒有一条登记**
   *   （createInstanceRegistryWithDefaultSandbox，§2.4 R1-04：沙盒 path = 进程 cwd 快照）
   *   ⇒ 走 ② 这条**显式**登记，而不是走「解析不到就回落 cwd」那条猜出来的路。
   */
  const resolveProjectRoot = (characterId?: string): string | undefined => {
    const target = resolveDispatchInstanceId(characterId);
    // 没有显式目标（待分配 / 没有活跃副本）⇒ 没有项目身份 ⇒ 不注入块。
    // why 老档案（归属缺省）也走这条路：它按既有口径归活跃副本，而活跃副本在清单里查不到时
    //   **不猜**（不回落进程 cwd）⇒ 查不到就是查不到。
    if (!target) return undefined;
    const registered = registeredProjectForInstance(target);
    if (registered && registered.status === 'active' && registered.checkoutPath) {
      return registered.checkoutPath;
    }
    // 实例清单里查不到 ⇒ 不猜（**绝不回落进程 cwd**）：查不到就是查不到。
    return instanceRegistry.get(target)?.path;
  };
  const provideProjectContext = createProjectContextProvider({
    load: createProjectContextLoader({
      root: (characterId) => {
        // 项目契约块只随**显式项目身份**注入：派单根可回落进程 cwd 供本地执行，
        // 但那个偶然 cwd 的 `.stratix` 不是任务的项目（resolveProjectRoot 不回落 cwd）。
        return resolveProjectRoot(characterId);
      },
      branch: (characterId) => {
        const instanceId = resolveDispatchInstanceId(characterId);
        return instanceId ? instanceRegistry.get(instanceId)?.vcs?.branch ?? null : null;
      },
      logger,
    }),
  });
  /**
   * 备忘录供给口（@since v3.3，task_1797477892077_1 · 三层分域备忘录）——
   *   provider 三段式的**第二段**（读数口在组合根，app/service 层零 IO）。
   *
   * 取件范围：**项目级 + 任务级**两层（系统级**不进块** —— 系统级是副驾专用，
   *   副驾若要 worker 遵守，把内容翻译进任务合同）。
   * 项目级取的是该项目数据目录下的整份备忘录（含 audience=copilot 的编排面）——
   *   **可见性矩阵由渲染层裁定**（memo-context-block.ts 的 isWorkerVisibleMemo）：
   *   渲染层是最后一道闸，provider 少取或多取都不会让系统级/编排面漏进 worker 块。
   */
  const memoStore = createNodeMemoStore({
    dataDir: options.dataDir ?? resolveRuntimePaths().dataDir,
    logger,
  });
  const provideMemoContext = createMemoContextProvider({
    load: (query) => {
      // 项目归属：优先用任务自带的实例（任务知道自己属于哪个项目），
      // 缺省才回落到角色所在的活跃副本（与派单根同一口径）。
      // 归一到规范项目 id 在**这里**做（组合根）：service 层只透传实例 id
      // （project-data-paths.ts import 了 Node 的 path ⇒ 不能进客户端包）。
      const rawInstanceId = query.instanceId ?? resolveDispatchInstanceId(query.characterId);
      // 解析不到实例 ⇒ 没有项目身份 ⇒ 不取项目级备忘录（不猜、不回落默认项目）。
      if (!rawInstanceId) return null;
      // 直查注册表（原始实例 id 优先，canonical 只作迁移回落 —— 见 registeredProjectForInstance）
      // ⇒ 显式登记过的项目拿自己的分域备忘录，不再被旧 wsp 迁移映射误吸进宿主分域。
      const projectId = options.projectRegistry?.get(rawInstanceId)
        ? rawInstanceId
        : canonicalProjectId(rawInstanceId);
      const memos = [
        ...memoStore.list(`${MEMO_PROJECT_SCOPE_PREFIX}${projectId}`),
        ...(query.taskId ? memoStore.list(`${MEMO_TASK_SCOPE_PREFIX}${query.taskId}`) : []),
      ];
      return memos.length > 0 ? { memos } : null;
    },
  });
  // 活跃失败与启动孤儿对账共用同一套现场保存实现 / 数据目录；构造本身零 IO。
  const rescueTaskArtifacts = createNodeTaskArtifactRescue({
    dataDir: options.dataDir ?? resolveRuntimePaths().dataDir,
    logger,
  });
  let taskService: StratixService['taskService'] = null;
  const onTaskRequeued = options.db
    ? createResumePumpHandoff({ db: options.db, getTaskService: () => taskService })
    : undefined;
  // 交接链装配（wall-clock-rebirth）：复核壳在外 —— 超墙钟的行到不了交接泵。
  //   基线快照在**对账起跑前**的这一拍拍下（原始 startedAt / timeout_ms 只在 pre-reconcile
  //   的 running 行上）；两个对账调用点（instanceLoader / orphanReconcile）共用这一把尺。
  // —— 泵侧输出活动影子账（@since task_1798450459820_7 · 失联判死留痕钉）——
  //   真账实例建在 gateway 组合根（index.ts，观测点 = serviceStorage.persistTask 包装层）；
  //   失联处置节点在 boot 域内，判死**落锤当刻**要现查泵侧账 ⇒ 用同一台账件
  //   （task-output-activity.ts）在 boot 侧再立一台影子账，观测点对齐真账：
  //   同是 `persistTask` 写口。装配处把 `options.storage` 换成**包了观测的转发对象**，
  //   执行环 / 链路落库写口全走这里 ⇒ 影子账与真账各自 observe 同一批落库记录，读数一致。
  //   storage 缺席（缺省 / 夹具不传）= 不起影子账 ⇒ 现查口恒 null ⇒ 对照段如实「未知」，
  //   行为与现状逐字一致（零回归面）。
  const outputActivityShadow = options.storage ? createTaskOutputActivityLedger() : null;
  const storageForService: ServiceStorage | undefined =
    outputActivityShadow === null
      ? options.storage
      : // 展开会把可选方法放大成含 undefined ⇒ 断言回 ServiceStorage（persistTask 在真
        // 存储件上是必选 —— 只包这一层写口，其余键原样转发）。
        ({
          ...options.storage,
          persistTask: (record: PersistedTaskRecord): void => {
            outputActivityShadow.observe(record);
            options.storage!.persistTask(record);
          },
        } as ServiceStorage);
  const readPumpLastOutputAt = (taskId: string): number | null =>
    outputActivityShadow?.read(taskId)?.lastOutputAt ?? null;
  const guardedTaskRequeued =
    options.db && onTaskRequeued
      ? createWallClockResumeHandoff({
          db: options.db,
          handoff: onTaskRequeued,
          logger,
          ...(options.storage ? { storage: options.storage } : {}),
        })
      : undefined;
  /**
   * 孤儿任务的执行现场目录（cwd）—— **一个口径，两处用**（开机对账 / 进副本读口）。
   *
   * why 优先用工作区登记处（task_163 的 worktree 目录）：隔离工作区任务真跑过的地方是
   *   它自己的 worktree，主检出里**看不到**那些未提交改动 ⇒ 拿项目根当 cwd 会把
   *   「项目根的改动」当成本任务的现场（张冠李戴），真任务的现场反而丢了。
   *   登记处没有这条任务（普通任务 / 读不到）⇒ 回落该副本的项目根（既有口径）。
   *   读不到就 undefined（不猜目录）。
   */
  const resolveOrphanTaskCwd = async (
    task: PersistedTaskRecord
  ): Promise<string | undefined> => {
    if (options.dataDir) {
      try {
        const entries = await readTaskWorkspaceRegistry(options.dataDir);
        const entry = entries.find((item) => item.taskId === task.id);
        if (entry && entry.state !== 'recycled') return entry.directory;
      } catch (error) {
        logger(`[service] 任务工作区登记处读取失败（${task.id}）：${describe(error)}`);
      }
    }
    return resolveInstanceRoot(task.instanceId ?? DEFAULT_INSTANCE_ID);
  };
  // 装载端口要有库才装得动（读库在 app 侧）；无库 = 不接（`project.enter` 走「未落地」，
  //   如实说清没接上，不假装能进）。
  const instanceLoader = options.db
    ? createInstanceLoader({
        store,
        registry: instanceRegistry,
        source: createSqliteInstanceDataSource(options.db, {
          missions: createStoreMissionsProvider(store),
          // ★ 在办判据（@since task_1798705582170_1）：**导航不是重启** —— 读口的对账只判
          //   「没人接」的 running 行；本进程还认得在办的那几条（活动 store 的在办面 +
          //   该副本的镜像桶）一律不碰（2026-12-31 真机事故：在途任务被写成
          //   `reconciled_after_restart`）。开机对账那一侧不注入判据 ⇒ 逐字不变。
          liveTaskIds: createStoreLiveTasksProvider(store),
          // 角色同源（@since task_210_06）：专用服务拓扑里 characters 表没有写入点，
          //   角色跨重启的唯一事实源是 world-snapshot.json（上面 ② 已水合进这份 store）。
          //   `project.enter` 的读侧必须把这份运行真相读进来 —— 否则整份替换会把
          //   MCP 看得见的角色 / 单位 / 任务擦掉（真实事故：registry 3 角色，UI 同副本 0）。
          //   合并口径见 InstanceCharactersProvider：store 先占位、库行按 id 补缺、双侧按副本过滤。
          characters: createStoreCharactersProvider(store),
          // 步 N6（@since v3.3，task_202 / M2-05）：物化点要知道「这个副本的项目根在哪」
          //   —— roster 契约在副本根的 `.stratix/roster`。
          resolveInstanceRoot,
          rescueTaskArtifacts,
          // 孤儿对账的现场 cwd（task_243）：与开机对账同一个口径（worktree 优先）。
          resolveTaskCwd: resolveOrphanTaskCwd,
          // 账本投影直同步（SAC FIX6 · L1-M1）：enter 侧孤儿对账的旁路写也要带投影 ——
          //   存储件没起投影（或没注入）时不接，行为与修前一致。
          ...(options.storage?.syncTaskProjection
            ? { syncLedger: options.storage.syncTaskProjection }
            : {}),
          // 墙钟复核壳（wall-clock-rebirth）：enter 侧对账与开机对账共用同一把尺 ——
          //   超墙钟的 running 行到不了交接泵，在复核壳里落 failed + 清续接标记。
          ...(guardedTaskRequeued ? { onTaskRequeued: guardedTaskRequeued } : {}),
        }),
        pathExists: nodePathExists,
      })
    : undefined;
  const atlas = options.db
    ? createAtlasProjectionService({
        store,
        registry: instanceRegistry,
        source: createSqliteAtlasProjectionSource(options.db),
        pathExists: nodePathExists,
      })
    : null;
  // 归档端口：退出副本时把未终结 mission 追加进 `.stratix/history/*.jsonl`（append-only）。
  const projectArchive = createProjectArchive({
    missions: createStoreMissionsProvider(store),
    resolveInstanceRoot,
    appender: createNodeArchiveAppender(),
  });

  // ===== ① 组合根（A1）+ 执行环接线（A2）+ 存储接线（A3）=====
  const backendPreferences = options.dataDir
    ? createNodeBackendPreferencesStore(path.join(options.dataDir, BACKEND_PREFERENCES_FILENAME))
    : null;
  const copilotModel = options.dataDir && backendPreferences && options.copilotMcpEndpoint
    ? createCopilotModelService({
        preferences: backendPreferences,
        credentials: createNodeCopilotCredentialStore({ dataDir: options.dataDir }),
        mcpEndpoint: options.copilotMcpEndpoint,
      })
    : null;
  const drivers = createTaskDriverService({
    ...(options.dataDir ? { store: createNodeTaskDriverStateStore(options.dataDir) } : {}),
  });
  let evalLoops: EvalOptimizeLoopService | null = null;
  let workerRecordTaskResults: TaskResultService | null = null;

  // ===== 独占会话台账（@since task_1798397883456_16 · openclaw 断流修复）=====
  // 任务号 → 本轮生效的独占会话（sessionId + 受理时刻）。why 放在组合根：只有这里同时
  //   看得见执行环（taskExecution 的观测口）与失联探测面（probe 块里的 activityFeed）——
  //   执行环不认识探测器，探测器不该认识执行环，台账就是两者之间的窄缝。
  // 数据来源：默认 transport 工厂里新加的旁路观测包装层（wrapTransportWithLaunchSessionWatch）
  //   经 SpawnOptions.onLaunchSessionId 回执上报 —— 那份「生效的独占会话 id」只有
  //   runtime（prepare 之后）知道，钩子回执是唯一不越域的信号源（task_1798275970352_96 先例）。
  // 有界：probe 每拍按 running 清理非运行行（标记泵里做），受理重派 = set 覆盖，台账不会长。
  const launchSessions = new Map<string, { readonly sessionId: string; readonly startedAt: number }>();
  const recordLaunchSession = (record: LaunchSessionRecord): void => {
    launchSessions.set(record.taskId, { sessionId: record.sessionId, startedAt: record.startedAt });
  };
  const service = createStratixService({
    store,
    drivers,
    taskRetry: (taskId, additionalAttempts) => {
      void runTaskRetry(taskId, additionalAttempts, async () => {
        const loops = evalLoops;
        if (!loops) throw new Error('评估确认服务尚未就绪');
        const driverId = loops.getForTask(taskId)?.driverAction?.driverId;
        if (!driverId) throw new Error('这条任务当前没有可确认的活跃副驾请求');
        const state = await loops.decideForTask(taskId, {
          driverId,
          decision: 'continue',
          summary: '战场集火：用户确认追加一轮尝试',
          additionalAttempts,
        });
        return state ? {
          taskId: state.taskId,
          status: state.status,
          currentAttempt: state.currentAttempt,
          maxAttempts: state.maxAttempts,
          confirmationCount: state.confirmations?.length ?? 0,
        } : null;
      });
    },
    // 扇出闸（SAC W1）：给了才传 —— 缺席即任务管理器不设闸，入队行为与此前逐字一致。
    ...(options.fanoutLimitsFor ? { fanoutLimitsFor: options.fanoutLimitsFor } : {}),
    ...(options.onCommandRejected ? { onCommandRejected: options.onCommandRejected } : {}),
    ...(options.requirementGates ? { requirementGates: options.requirementGates } : {}),
    ...(options.missionCompletionGuard ? { missionCompletionGuard: options.missionCompletionGuard } : {}),
    // 影子账包裹后的存储对象（@since task_1798450459820_7）：观测口径见上面的装配注释。
    ...(storageForService ? { storage: storageForService } : {}),
    ...(options.db && options.dataDir
      ? {
          workerRecords: {
            dataDir: options.dataDir,
            getTaskResult: (taskId: string) => workerRecordTaskResults?.get(taskId) ?? Promise.resolve(null),
          },
        }
      : {}),
    // 执行环：给出即在本进程跑（直接 spawn CLI，不经渲染进程 / IPC）。
    // transport 工厂缺省 = cli-transport 的 node-process 工厂（真实 CLI）；
    // 给了 createTransport 就用它（e2e 剧本注入 fake adapter，见 ServiceBootOptions）。
    // 调度泵的跨副本读口 / 写口（@since task_1798725039410_7 · 合同修订回路的跨副本闭环）：
    //   泵要能看见「不在活动副本里」的那条任务（world 工作区里的提问），并把 pipeline
    //   （提问位 / 清位）写回**它所属副本** —— 全程不切副本、不用 project.enter。
    // why 只在有数据目录时给：没数据目录泵本来就不起（没有 leader 租约文件可落），
    //   给设置反而会多一条「接了泵却没给数据目录」的告警（既有行为逐字不变）。
    ...(options.dataDir
      ? {
          dispatchPump: {
            dataDir: options.dataDir,
            readInstanceTasks: () => readInstanceTaskRows(store),
            writeInstanceTaskPipeline: (taskId: string, pipeline: TaskPipeline) => {
              const updated = writeTaskRowInInstanceView(store, taskId, (task) => ({
                ...task,
                pipeline,
              }));
              if (updated === null) return;
              // 落库与既有 live 路径同源（同一份任务快照搬运）—— 不落库则重启后提问位丢失。
              try {
                storageForService?.persistTask(taskEventToRecord(updated));
              } catch (error) {
                logger(
                  `[boot] 跨副本提问位落库失败（任务=${taskId}）：${
                    error instanceof Error ? error.message : String(error)
                  }`,
                );
              }
            },
          },
        }
      : {}),
    taskExecution: {
      // 独占会话回执的旁路观测（@since task_1798397883456_16）：只在**缺省工厂**路上才传 ——
      //   注入了 createTransport（e2e 剧本的 fake）时观测口不生效（工厂是调用方的，不包装）。
      ...(options.createTransport
        ? { createTransport: options.createTransport }
        : { onLaunchSessionSignal: recordLaunchSession }),
      ...(options.dataDir ? { dataDir: options.dataDir } : {}),
      // 作用域凭据口（SAC A3 × A1 接线）：认领成功处签发作用域令牌；与 MCP 守门同一个实例。
      ...(options.taskClaimCredentials ? { taskClaimCredentials: options.taskClaimCredentials } : {}),
      // goal 爬山泵钩子（SAC E15）：给了才传 —— 门禁出结果 / 裁决落定 / 无裁决收场时推进一轮。
      ...(options.goalRounds ? { goalRounds: options.goalRounds } : {}),
      // 追加指令审计口（steer S2b）：给了才传 —— 受理一条追加指令时落一行审计。
      ...(options.onTaskSteer ? { onTaskSteer: options.onTaskSteer } : {}),
      // 墙钟延长审计口（steer 延时模式）：给了才传 —— 受理一次延长落一行审计。
      ...(options.onTaskTimeoutExtend ? { onTaskTimeoutExtend: options.onTaskTimeoutExtend } : {}),
      rescueTaskArtifacts,
      // 普通派单仍等价于继承 service cwd；声明 workspace 时这里同时是 git 基点所在项目根。
      cwdProvider: resolveDispatchRoot,
      provideProjectContext,
      // 备忘录供给口（task_1797477892077_1）：与项目契约块**并列**、独立开关 ——
      //   派单 prompt 里多一块 `<stratix-memo>`（可见性矩阵在渲染层裁定）。
      provideMemoContext,
      // 全局上下文开关与 HUD 共读 dataDir；角色级开关仍由 provider 读 characters。
      provideContext: createStratixContextProvider({
        getState: () => store.getState(),
        isEnabled: () => backendPreferences?.load().contextEnabled ?? true,
      }),
    },
    // 副本装载 / 归档端口（M1-07）：`project.enter` / `project.exit` 的 IO 出口。
    ...(instanceLoader ? { instanceLoader } : {}),
    projectArchive,
    resolveCharacter,
    logger,
  });
  taskService = service.taskService;
  const listCharacters = (instanceId: string): readonly CharacterView[] => {
    const byId = new Map<string, CharacterView>();
    if (options.db) {
      for (const record of loadCharacters(options.db, { instanceId })) {
        const character = recordToCharacterView(record);
        if (character) byId.set(character.id, character);
      }
    }
    for (const character of store.getState().characters) {
      if (character.instanceId === instanceId) byId.set(character.id, character);
    }
    return [...byId.values()];
  };
  const collaboration = options.db
    ? createAtlasCollaborationService({
        registry: instanceRegistry,
        tasks: service.task,
        listCharacters,
        readContract: (sourceInstanceId, contractPath) => {
          const source = instanceRegistry.get(sourceInstanceId);
          if (!source) throw new Error('来源项目不在 Atlas 注册表中');
          return readNodeAtlasProjectContract(source, contractPath);
        },
        verifyContract: verifyAtlasProjectContract,
        mailbox: createSqliteAtlasCrossProjectMessageStore(options.db),
      })
    : null;
  const integrationPipeline = options.db && options.dataDir
    ? createNodeIntegrationPipeline({ logger })
    : null;
  const jointDebug = options.db && options.dataDir && collaboration && integrationPipeline
    ? createAtlasJointDebugService({
        registry: instanceRegistry,
        tasks: service.task,
        // 库里读回来的那条要**译成 core 的任务视图**再交出去（task-214 起两条形状不同：
        //   成果物在库里是 JSON 串、在契约面是结构化对象）—— 直接把库行当 CharacterTask
        //   交出去，类型系统会拦；这里显式译一次（读口与 instance-loader 同一份映射）。
        getTask: (taskId) => {
          const inState = store.getState().tasks?.find((task) => task.id === taskId);
          if (inState) return inState;
          const record = loadTaskById(options.db!, taskId);
          return record ? toCharacterTask(record) : null;
        },
        listCharacters,
        collaboration,
        verifier: createNodeAtlasJointDebugVerifier(),
        integrationPipeline,
        store: createNodeAtlasJointDebugStore(path.join(options.dataDir, 'atlas-joint-debug')),
      })
    : null;
  const evalAgent = createTaskEvalOptimizeAgent({
    createTransport: options.createTransport ?? createNodeCliTransportFactory({ logger }),
    resolveCharacter,
  });
  const copilotAgents = options.dataDir
    ? createNodeAtlasCopilotAgentStore(path.join(options.dataDir, ATLAS_COPILOT_AGENT_FILENAME))
    : null;
  let copilotSession: AtlasCopilotSessionService | null = null;
  if (options.db && options.dataDir && options.copilotMcpEndpoint && options.copilotEnabled !== false) {
    const workspace = prepareNodeAtlasCopilotWorkspace({
      dataDir: options.dataDir,
      mcpEndpoint: options.copilotMcpEndpoint,
      allowedTools: ATLAS_COPILOT_MCP_TOOL_NAMES,
    });
    copilotSession = createAtlasCopilotSessionService({
      store,
      sessionStore: workspace.sessionStore,
      workspaceDir: workspace.workspaceDir,
      mcpAuditedAtServer: true,
      agentKind: () => copilotAgents?.load() ?? 'kimi',
      modelSource: () => backendPreferences?.load().model.source ?? 'cli',
      ...(copilotModel ? { customTransport: copilotModel } : {}),
      transport: options.copilotTransport ?? ((agentKind) => createTransportFor(agentKind, agentKind === 'kimi' ? {
        agentFile: workspace.agentFile,
        streamJson: true,
        env: ATLAS_COPILOT_KIMI_ENV,
      } : {}, { logger, laneIdleProfileFor: laneProfileForKind(agentKind) })),
      logger,
    });
  }
  /**
   * task_251：副驾确认这一轮的真实调用 —— 共享硬超时到点即中止。
   *
   * why：修复轮不得把共享 deadline 拖长（只拿扣减后的剩余时间）；
   * 到点中止 ⇒ 通道返回 unavailable ⇒ 确认点保留，绝不伪造决策。
   */
  const sendCopilotWithinDeadline = async (
    input: EvalOptimizeDriverConfirmInput,
    requestId: string,
    prompt: string,
  ): Promise<AtlasCopilotSessionTurn> => {
    const session = copilotSession;
    if (!session) throw new Error('常驻副驾会话未就绪');
    const remaining = input.remainingMs;
    const base = input.signal;
    if (remaining === undefined || remaining === null) {
      return session.send({ requestId, prompt, signal: base, record: () => undefined });
    }
    // 剩余时间只减不增：剩余为 0 时立即中止（共享 deadline 已过 ⇒ 不再发起新调用）。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(0, remaining));
    const onAbort = (): void => controller.abort();
    base?.addEventListener('abort', onAbort, { once: true });
    try {
      return await session.send({ requestId, prompt, signal: controller.signal, record: () => undefined });
    } finally {
      clearTimeout(timer);
      base?.removeEventListener('abort', onAbort);
    }
  };
  evalLoops = createEvalOptimizeLoopService({
    implementer: evalAgent,
    reviewer: evalAgent,
    verifier: createNodeEvalOptimizeVerifier(),
    diffReader: createNodeEvalOptimizeDiffReader(),
    getActiveDriver: (instanceId) => drivers.get(instanceId).driver,
    driverConfirmer: {
      async confirm(input) {
        // 外部 agent 通过 evaluation/confirmation 自己提交；绝不用内置模型冒名决策。
        if (input.driverId !== DEFAULT_TASK_DRIVER || !copilotSession) return null;
        // task_251：修复轮只换 prompt（格式修复），不换 driver、不换确认点、不换常驻 session。
        const prompt = input.repair
          ? buildEvalOptimizeDriverDecisionRepairPrompt(input)
          : buildEvalOptimizeDriverConfirmationPrompt(input);
        // requestId 每次唯一：同一确认点的修复轮带 repair 序号，
        // 于是「这是第几次修复」在常驻副驾会话历史（每条消息都带 requestId）里可审计。
        const requestId = `eval_confirm_${input.loopId}_${input.state.confirmations?.length ?? 0}`
          + (input.repair ? `_repair${input.repair.number}` : '');
        const turn = await sendCopilotWithinDeadline(input, requestId, prompt);
        if (turn.status !== 'completed') return null;
        try {
          return parseEvalOptimizeDriverDecisionOutput(turn.result.reply, input.driverId);
        } catch (error) {
          // task_251：只有「已收到回执但 JSON / schema / 身份校验没过」才允许有限修复；
          // 传输类失败（unavailable / busy）不抛错，照旧返回 null 保留确认点。
          const message = error instanceof Error ? error.message : String(error);
          throw new EvalOptimizeRepairableOutputError(message, {
            kind: 'driver_decision',
            error: message,
            output: turn.result.reply,
            sessionId: turn.result.sessionId ?? null,
            // 该通道没有真实 usage 字段 ⇒ 不记账、不折算 token/费用（绝不编造）。
          });
        }
      },
    },
    store: options.dataDir
      ? createNodeEvalOptimizeLoopStore(path.join(options.dataDir, 'eval-optimize-loops'))
      : createMemoryEvalOptimizeLoopStore(),
  });
  // ===== ②-c 自循环启动对账（task_250）=====
  // why 必须在**开机这一刻**做：loop 的 JSON 是持久的，但 controls（AbortController / driver 交接）
  //   只在内存里 ⇒ 上一个进程死在实施/验证/复核/自动确认途中时，盘上留着 status=running，
  //   新进程却没有任何执行环在跑 —— 结果信封会一直显示「正常在跑」（假事实）。
  //   与普通任务的孤儿对账同口径：对账是**启动恢复**的义务，不是「读某副本」的副作用。
  // 口径：落明确的中断待确认态（needs_driver + restart_interrupted，或无活跃副驾时 needs_human），
  //   **绝不自动重放**实施/验证/复核/副驾确认 —— 首版只诚实对账，交由当前活跃 driver 决策。
  // 失败只记日志不挡 boot（读档恢复不因对账卡死 —— 与快照恢复降级同口径）。
  const evalLoopReconcile: readonly EvalOptimizeReconcileEntry[] = (() => {
    try {
      const entries = evalLoops.reconcileInterrupted();
      for (const entry of entries) {
        logger(
          `[service] 自循环启动对账：${entry.loopId} 由 ${entry.from} 转 ${entry.to ?? '未完成'}`
          + `（中断阶段=${entry.phase ?? '未知'}）；${entry.summary}`,
        );
      }
      return entries;
    } catch (error) {
      logger(`[service] 自循环启动对账失败（不影响服务启动）：${describe(error)}`);
      return [];
    }
  })();
  const copilotAudit: AtlasCopilotAuditStore = options.dataDir
    ? createNodeAtlasCopilotAudit(path.join(options.dataDir, 'atlas-copilot-audit.jsonl'))
    : createMemoryAtlasCopilotAudit();
  const copilot = options.db && atlas
    ? createAtlasCopilotService({
        store,
        registry: instanceRegistry,
        projection: atlas,
        tasks: service.task,
        authorizeDriver: drivers.authorize,
        listCharacters,
        collaboration: collaboration ?? undefined,
        jointDebug: jointDebug ?? undefined,
        ...(copilotSession ? { session: copilotSession } : {}),
        projectDescription: (instanceId) => {
          const instance = instanceRegistry.get(instanceId);
          return instance ? readAtlasProjectDescription(instance) : '';
        },
        audit: copilotAudit,
        auditTasks: false,
        logger,
      })
    : null;
  workerRecordTaskResults = options.db && options.dataDir
    ? decorateTaskResultServiceWithLinks(createNodeTaskResultService({
      db: options.db,
      dataDir: options.dataDir,
      store,
      copilot,
      jointDebug,
      evaluationLoops: evalLoops,
    }), { dataDir: options.dataDir })
    : null;
  // 所有派单都在 core 事实点留审计；生产 Atlas 服务关闭自己的 task_assigned 写面，避免双行。
  // 这覆盖外部 agent 直接 stratix_task_assign、内置副驾、流水线与联调。
  const stopDriverAudit = onWorldEvent((event) => {
    if (event.type !== 'task.queued') return;
    try {
      copilotAudit.append({
        id: `atlas_audit_${event.task.id}`,
        requestId: `driver_${event.task.id}`,
        at: event.task.createdAt,
        action: 'task_assigned',
        driver: event.task.driver ?? DEFAULT_TASK_DRIVER,
        instanceId: event.task.instanceId ?? undefined,
        taskId: event.task.id,
        detail: 'channel=core/task.queued',
      });
    } catch (error) {
      logger(`[driver-audit] 任务 ${event.task.id} 审计写入失败：${error instanceof Error ? error.message : String(error)}`);
    }
  });

  // ===== run-scoped tool policy / MCP grant（AGENT-COMPAT §8 P1-1）=====
  // 任务合同 → 每条 run 的工具面，在**组合根**接线（§组合根纪律：权限面的签发 / 回收不散落执行环）：
  //   - begin（started / claimed / awaiting_approval / approved，幂等覆盖）：从**这条任务自己**的
  //     合同推导最小面（policy + grant）登记进票台 —— 缓存目录不继承：没有「全局当前面」，
  //     新 run 必须重新推导；同 taskId 重派 ⇒ 新面整体替换旧面；
  //   - end（completed / failed / cancelled / rejected）：失效 —— run 结束后 resolve 恒 null（拿不到旧面）；
  //   - 其它事件不碰票台（enqueued / retry / steer 等与工具面无关）。
  // 缺合同（无 workspace.delivery，多为占位任务）⇒ 推导不出最小面 ⇒ **不签发**：宁可没有工具面，
  //   也不按全局兜底放行 —— 那正是「缓存目录继承权限」的反面。派单门已把 allowedPaths /
  //   verificationCommands 钉成必填，生产路径几乎总落在有合同分支。
  // 纯组合，零 IO：推导在 core（run-policy.ts 纯函数），这里只看事件、转调票台。
  const runToolPolicies = options.runToolPolicies ?? createRunPolicyRegistry();
  const beginRunScope = (task: CharacterTask): void => {
    const contract = task.workspace?.delivery;
    if (!contract) return;
    runToolPolicies.beginRun({
      taskId: task.id,
      policy: deriveRunToolPolicy(contract, task.instanceId ?? null),
    });
  };
  const stopRunToolPolicyAudit = onWorldEvent((event) => {
    if (!('task' in event)) return;
    const task: CharacterTask = event.task;
    switch (event.type) {
      case 'task.started':
      case 'task.claimed':
      case 'task.awaiting_approval':
      case 'task.approved':
        beginRunScope(task);
        return;
      case 'task.completed':
      case 'task.failed':
      case 'task.cancelled':
      case 'task.rejected':
        runToolPolicies.endRun(task.id);
        return;
      default:
        return;
    }
  });
  const agentMoves = options.db
    ? createAtlasAgentMoveService({
        store,
        registry: instanceRegistry,
        assignments: createSqliteAgentAssignmentStore(options.db),
        pathExists: nodePathExists,
        taskService: service.taskService,
      })
    : null;
  // 实例清单进世界态（大厅卡片的数据源）—— 一次写入 = 一次广播（state 通道）。
  publishProjectInstances(store, instanceRegistry);

  // ===== ⓪-ter 开机即大厅态（@since v3.3，task_213 / M2-12）=====
  // why 必须**显式**写 `activeInstanceId = null`（而不是让它缺省）：
  //   HUD 大厅层只认**显式 null**（缺省 = 未知，见 src/app/main/main-entry.ts 的判据注释）
  //   —— 缺省 ⇒ `<strat-lobby-panel>` 永不挂载 ⇒ 大厅里没有默认沙盒卡片
  //   ⇒ 用户进不去任何副本（大厅卡片是唯一的入口）＝ 用户实机报的「大厅空卡」。
  // why 显式 null 还能活过序列化：`undefined` 会被 JSON.stringify 丢掉 ⇒ world-sync 快照里
  //   连字段都没有（前端拿到的永远是 undefined）—— 这正是本缺陷的传输形态。
  // why 由**真相持有者**（service 进程）说这句，而不是让 HUD 去猜：
  //   「开机没有活跃副本」是事实，不是渲染层的推断；真相缺省 = 未知，未知不敢当大厅用。
  // why 落在 service 侧（而不是 core 的 createInitialState）：只有这里**同时**握得住
  //   「实例清单（卡片的数据源）」与「活跃副本（卡片能不能点）」两件 —— 清单在这里发布，
  //   大厅态也必须在这里说；渲染层直连模式（本地 core）压根没有注册表 ⇒ 没有卡可画，
  //   那条路径不该被拖进大厅（否则是「空卡」的另一种形态）。
  // why 排在**清单发布之后**：不变量「谁看见 activeInstanceId === null，谁就看得见卡片清单」
  //   —— 大厅面板第一次挂上就有卡（不会先闪一帧「没有可用副本」再补上）。
  if (store.getState().activeInstanceId !== null) {
    store.setState((prev) => ({ ...prev, activeInstanceId: null }));
  }

  // ===== ② 世界态恢复（A4）：快照（missions + 角色）→ store；再从库里补角色档案 =====
  // 快照是 gateway 自己的世界态真相（missions 与 characters 一起存一起读）；
  // 库里的 characters 表是**渲染侧**那条路径的存档 —— 两条来源都按 id 去重，谁先到谁先占位。
  const snapshotFile = options.snapshotPath ? readWorldSnapshotFile(options.snapshotPath, logger) : null;
  const snapshot: WorldSnapshotRestoreResult = snapshotFile
    ? restoreWorldFromSnapshot(service.store, snapshotFile)
    : { characters: 0, units: 0, missions: 0, skipped: 0 };
  // 有序管线注回（@since task_1798220727984_47）：快照可选段 → manager 注册表（整份替换 ——
  //   开机时注册表必然为空，替换即注入）。恢复多少只留日志，失败/为空不挡 boot（与快照降级同口径）。
  if (snapshotFile && snapshotFile.pipelines && snapshotFile.pipelines.length > 0) {
    const restoredPipelines = service.mission.importPipelines(snapshotFile.pipelines);
    logger(`[service] 有序管线已恢复：${restoredPipelines} 条`);
  }
  // 恢复基线回写（@since task_210_06）：专用服务拓扑里 characters 表没有写入点，
  //   快照角色是唯一跨重启事实源。把基线落回 characters 表，`project.enter` 的读侧
  //   （loadCharacters 按 COALESCE 读库）才能在**任意进入 / 切回**时读回角色 ——
  //   否则首次进入之后 store 被上一份副本整份替换、表里又没有行，实体就永久丢失
  //   （真实事故：registry 3 角色，UI 同副本 0 单位 0 任务，基地地图投影消失）。
  //   排在 restoreWorldFromDatabase **之前**：库恢复读的就是回写后的行（同一基线，零重复注入）。
  //   失败只警告不挡 boot（与快照恢复降级同口径 —— 见 writeBackRestoredCharacters）。
  if (snapshotFile && options.db) {
    writeBackRestoredCharacters(options.db, snapshotFile.characters, logger);
  }

  // ===== ②-b-2 启动孤儿**排队**任务对账（task_255）=====
  // why 必须在**开机这一刻**做：幽灵排队任务的角色 / 副本都已不存在 ⇒ 永远不会有执行环
  //   来认领它 ⇒ 它永远停在 queued（真机现象：`stratix_task_list view=active` 长期返回
  //   `task_198_live_a/b`，而 `stratix_task_status` 对同一 id 回 task_not_found ——
  //   列表看得到、状态查不到 ⇒ 一条永远排不完的幽灵任务）。
  // why 排在 `restoreWorldFromDatabase` **之前**：先对账再恢复 ⇒ store 里不会出现
  //   「已被判作废却还是 queued」的任务（读口与库同源，库已是终态）。
  // why 是**同步**的：本单没有现场保存（未派发的任务没有现场可存）⇒ 整个对账在同一个
  //   同步块里完成 ⇒ boot 返回时库里已经是终态（不需要 await 句柄）。
  // 口径：落既有 failed 终态（output 写明角色没了 / 副本没了），不重跑、不新增状态词。
  //   失败只记日志不挡 boot（与 running 对账同口径 —— 读档恢复不因对账卡死）。
  // 分工（@since task_1796767995938_7）：这里对账**只管作废**（角色 / 副本已不存在的排队任务）；
  //   角色与副本都在的 queued 任务是合法排队，由 `StratixService` 里的 `taskService.requeueOnBoot()`
  //   交还任务泵（开机一次 + 进副本装载后一次）—— 不该在这里落 failed，也不该永久停在 queued。
  //   例外（@since task_1797235640313_48）：无续接标记（restartResume）且已超续接窗口
  //   （RESTART_RESUME_WINDOW_MS）的行没有执行环会认领它（开机泵只接带标记的行），同样
  //   在 `reconcileOrphanQueuedTasks` 里收敛落 failed —— 窗口内的新派单与带合法标记的行
  //   照旧交还任务泵，不碰。
  const orphanQueuedReconcile: OrphanQueuedReconcileResult = (() => {
    try {
      if (!options.db) return { reconciled: 0, taskIds: [], reasons: [] };
      // 角色真相 = 库行（快照角色已在上一行回写进表）+ store 运行态（快照水合进来的）。
      //   两侧取并集：任一侧还认得这个角色 ⇒ 任务不算孤儿（保守，不误杀活任务）。
      const knownCharacterIds = new Set<string>();
      for (const record of loadCharacters(options.db)) knownCharacterIds.add(record.id);
      for (const character of service.store.getState().characters) {
        knownCharacterIds.add(character.id);
      }
      const result = reconcileOrphanQueuedTasks(options.db, {
        characterExists: (characterId) => knownCharacterIds.has(characterId),
        // 副本真相 = 实例注册表（照 boot 里既有的 instanceRegistry.get 用法）。
        instanceExists: (instanceId) =>
          instanceRegistry.get(instanceId as ProjectInstanceId) != null,
        // 账本投影直同步（SAC FIX6 · L1-M1）：作废 queued 行的旁路写也要带投影。
        ...(options.storage?.syncTaskProjection
          ? { syncLedger: options.storage.syncTaskProjection }
          : {}),
        logger,
      });
      if (result.reconciled > 0) {
        logger(
          `[service] 启动孤儿排队任务对账：${result.reconciled} 条 queued 任务已落 failed（${result.taskIds.join(', ')}）`
        );
      }
      return result;
    } catch (error) {
      logger(`[service] 启动孤儿排队任务对账失败（不影响服务启动）：${describe(error)}`);
      return { reconciled: 0, taskIds: [], reasons: [] };
    }
  })();

  const restore = options.db
    ? restoreWorldFromDatabase(service.store, options.db, logger)
    : { characters: 0, units: 0, records: 0 };

  // ===== ②-b 启动孤儿任务对账（task_243）=====
  // why 必须在**开机这一刻**做：service 进程重启 ⇒ 库里 running 行的执行进程已随旧进程消失 ⇒
  //   新进程里没有那条任务的执行环，超时守门（timeout_ms）也无从收束 ⇒ 那一行会永远停在
  //   running（真机事故：task_1796484860562_16 于 23:41:54 重启后，到 23:56 仍是
  //   status=running / ended_at=NULL，MCP 结果信封也仍 running）。
  // why 原来没生效：旧实现把对账挂在 `project.enter` 的读口上 ⇒ 开机是大厅态
  //   （activeInstanceId = null），没人进副本 ⇒ 那次 read 永远不发生（真机证据）。
  //   对账是**启动恢复**的义务，不是「读某副本」的副作用 ⇒ 落到开机这一层。
  // 口径：与副本水合共用 reconcileOrphanedTasks 及同一个交接回调：证据齐全转 queued 并交给泵，
  //   证据缺失落 failed（output = 服务重启导致执行中断 + 现场位置），不新增状态词。
  //   对账只认 running 行 ⇒ 任一路径先完成，后一路径都是空转，不再由先后顺序决定结局。
  //   失败只记日志不挡 boot（读档恢复不因对账卡死 —— 与快照恢复降级同口径）。
  //
  // R4：这条异步对账不再是**游离**的 `void` —— boot 保存并交出**实际那个 Promise**
  //   （含 then/catch 的日志收尾）⇒ 调用方能等到「现场保存 + 最终 upsert + 日志」全部收完。
  //   句柄覆盖完整证据检查、库行分流与异步 rescue 旁路，调用点仍在同一个同步块里。
  const orphanReconcile: Promise<OrphanTaskReconcileResult> | null = options.db
    ? reconcileOrphanedTasks(options.db, {
        resolveCwd: resolveOrphanTaskCwd,
        rescueTaskArtifacts,
        // 账本投影直同步（SAC FIX6 · L1-M1）：running 行落 failed 的旁路写也要带投影 ——
        //   修前漏同步，账本 md 停在 running 旧相位（verify 假漂移 / 救场 CLI 读旧相位）。
        ...(options.storage?.syncTaskProjection
          ? { syncLedger: options.storage.syncTaskProjection }
          : {}),
        // 墙钟复核壳（wall-clock-rebirth）：超墙钟的 running 行不再交交接泵重生
        //   （对账起跑前已拍快照，复核壳在 boot.ts 顶定义、闭包持既有 handoff）。
        ...(guardedTaskRequeued ? { onTaskRequeued: guardedTaskRequeued } : {}),
        logger,
      })
        .then((result) => {
          if (result.reconciled > 0) {
            logger(
              `[service] 启动孤儿任务对账：${result.reconciled} 条 running 任务已落 failed（${result.taskIds.join(', ')}）`
            );
          }
          return result;
        })
        .catch((error) => {
          logger(`[service] 启动孤儿任务对账失败（不影响服务启动）：${describe(error)}`);
          // 失败也是一次「收完」的收尾：resolve 成 0 对账（await 它的人不会挂住）。
          return { reconciled: 0, taskIds: [] };
        })
    : null;

  // ===== ②-b-2 保留工作区回收（终态 + 证据齐 ⇒ 回收；@since task_1797351233862_52）=====
  // why 是「开机 + 周期清扫」而不是「终态落账时即时回收」：证据（task-artifacts/<id>/）
  //   是收尾那一刻写的 —— 即时回收必须和收尾抢跑（同一拍里谁先谁后不可控）；
  //   清扫天然发生在收尾之后 ⇒「先留证后清理」的顺序由时间差保证，不由调用顺序保证。
  // why 回收失败不挡 boot：回收是 housekeeping，不是启动义务（与孤儿对账同口径）。
  const reclaimSchedule = options.retainedWorkspaceReclaim ?? {};
  const workspaceReclaimer = options.dataDir && reclaimSchedule.enabled !== false
    ? createRetainedWorkspaceReclaimer({
        dataDir: options.dataDir,
        // 任务事实：**运行期世界态 + 任务账本两侧并集**（两侧都要看 ——
        //   只看一侧会漏判「账本说完成、世界态还在办」这类漂移）。
        getTaskFacts: (taskId) => {
          const state = store.getState();
          const worldTask = state.tasks?.find((task) => task.id === taskId);
          const ledgerTask = options.db ? loadTaskById(options.db, taskId) : null;
          const worldStatus = worldTask?.status ?? null;
          const ledgerStatus = ledgerTask?.status ?? null;
          // 任一侧说「在办」⇒ 以在办为准（宁可漏删不可误删）；两侧都说终态才算终态。
          const status = worldStatus === null
            ? ledgerStatus
            : ledgerStatus === null
              ? worldStatus
              : !isTerminalTaskStatus(worldStatus)
                ? worldStatus
                : !isTerminalTaskStatus(ledgerStatus)
                  ? ledgerStatus
                  : worldStatus;
          // 编组相位：查不到 = null（查不到 ≠ 还在办 ⇒ 不拿它当拦路虎）。
          const missionId = worldTask?.missionId ?? ledgerTask?.missionId ?? null;
          const mission = missionId === null
            ? undefined
            : state.missions.find((item) => item.id === missionId);
          return { status, missionPhase: mission?.phase ?? null };
        },
        logger,
        ...(reclaimSchedule.intervalMs !== undefined
          ? { intervalMs: reclaimSchedule.intervalMs }
          : {}),
        ...(reclaimSchedule.graceMs !== undefined ? { graceMs: reclaimSchedule.graceMs } : {}),
        ...(reclaimSchedule.limit !== undefined ? { limit: reclaimSchedule.limit } : {}),
        ...(reclaimSchedule.dryRun !== undefined ? { dryRun: reclaimSchedule.dryRun } : {}),
        ...(reclaimSchedule.honorExplicitRetain !== undefined
          ? { honorExplicitRetain: reclaimSchedule.honorExplicitRetain }
          : {}),
        ...(reclaimSchedule.branchSweep !== undefined
          ? { branchSweep: reclaimSchedule.branchSweep }
          : {}),
      })
    : null;
  const workspaceReclaim: Promise<RetainedWorkspaceReclaimReport | null> | null = workspaceReclaimer
    ? workspaceReclaimer.sweep().catch((error: unknown) => {
        logger(`[service] 保留工作区回收失败（不影响服务启动）：${describe(error)}`);
        return null;
      })
    : null;
  workspaceReclaimer?.start();

  // ===== ②-b-2-b 孤儿任务周期对账（@since task_1797792082052_2 · mission_103 SPEC P1）=====
  // 事故形状（2026-12-21 02:2x，task_1797783332028_44）：外部 worker 进程死亡 ⇒ 它的任务
  //   永远停在 running（租约到期只标过期、**不改相位** —— 既有口径一个字不动）⇒ 占死车道、
  //   编组任务撤不掉（cancel 与 mission_cancel 两条入口互相堵死）。
  // 本巡检是那条「**自动**收尾」的腿：执行体确实没了（引擎判据）⇒ 落 failed（既有终态）。
  // 宽限期一个租约周期（宁可不收，不可误杀还在跑的外 worker）；判不了的（探针缺席 / 读不到）
  //   一条也不收（不猜成「没了」）。
  // 写面：core 的任务 manager（`task.fail` 不在命令对等账本 ⇒ 窄口纪律，与代位拒收同一套；
  //   `createTaskManager` 是纯构造 —— 双实例安全，写口仍是 store 的单写口）。
  const orphanTaskWriter = createTaskManager({ store });
  const orphanTaskReconciler: OrphanTaskReconcileNode = createOrphanTaskReconcileNode({
    getWorldState: () => store.getState(),
    // 执行体在不在 ⇒ 问**执行环**（app 层 task-service 握着 activeRuns / 认领租约）。
    //   没有执行环（stdio 等）⇒ 判不了（null）⇒ 本巡检一条也不收。
    executionSiteOf: (taskId) => service.taskService?.taskExecutionSite?.(taskId) ?? null,
    settle: (taskId, reason) => orphanTaskWriter.failTask(taskId, reason) !== null,
    logger,
  });
  // 起巡检的时机：**等开机孤儿对账收完再起** —— 两条面各判各的（开机对账管「进程换过一代」
  //   的 running 行，本巡检管「这一代还活着但 worker 没了」的行）；同一拍里两面对同一条
  //   行各判各的会打架（现场保存只该有一条路做）。
  if (orphanReconcile) {
    void orphanReconcile.then(() => orphanTaskReconciler.start());
  } else {
    orphanTaskReconciler.start();
  }

  // ===== ②-b-3 运行中子 agent 失联探测（probe-dispatch，@since task_1797645439789_15）=====
  // why 放在回收器之后同一取向：housekeeping 观测环 —— 起不来不挡 boot（缺省根本不起）。
  // why 只在给了 dataDir 才起：死信台账要落 `<dataDir>/`；没有数据目录 = 没有落账面，
  //   失联事件只在进程内喊一声，够不着「必达」的台账兜底 ⇒ 宁可不起。
  // 缺省（不传 lostContactProbe）= 不起，行为与现状逐字一致。
  const lostContactProbe = (() => {
    const schedule = options.lostContactProbe;
    if (!schedule || schedule.enabled === false || !options.dataDir) return null;
    const activityFeed = createProbeActivityFeed();
    // —— 执行体活性护栏（@since task_1798465934725_7 · 长静默命令失联误杀修复）——
    //   事故（task_1798459232087_12）：worker 正在跑全量 jest（365s+ 无输出）⇒ 事件流静默
    //   ⇒ 900s idle 宽限到点 ⇒ 网关这条判死路径先落 failed ⇒ 活的 worker 被冤杀
    //   （传输层自己的看门狗正按忙树证据给长命令顺延 —— 两条路径打架，网关这条赢了）。
    //   修法：判死前问一句「执行体还在吗」——
    //   在 ⇒ 判死不成立，活动锚刷新、idle 从新锚起算（真挂死交传输层看门狗裁决）。
    //   口径：读口缺席 ⇒ `unknown`（判不了）⇒ 照旧判死（护栏不放宽判死面）。
    //   护栏总闸：`executionLivenessGuard === false` ⇒ 显式关掉（行为逐字回到护栏之前）。
    const livenessGuardOn = schedule.executionLivenessGuard !== false;
    const readExecutionLiveness = (taskId: string): ExecutionLiveness => {
      // 活性读口 = app 层 task-service 的 `taskExecutionSite`（**执行体在不在**的权威口径；
      //   orphan-task-reconcile / lost-session-residue / MCP 的 orphan-settle 用的是同一份语义）——
      //   统一入口优先于局部补丁：不在这里另造一套「算不算活着」。
      const probeSite = service.taskService?.taskExecutionSite?.bind(service.taskService);
      // 读口缺席（无执行环 / 端口未接）⇒ 判不了 ⇒ `unknown`（绝不编造活性）。
      if (probeSite === undefined) return 'unknown';
      try {
        const state = probeSite(taskId);
        // alive = 执行体在跑；gone = 现场没了；unknown = 判不了（跨重启可续接 / 认领租约不明）。
        if (state === 'alive') return 'alive';
        if (state === 'gone') return 'absent';
        return 'unknown';
      } catch {
        return 'unknown';
      }
    };
    // 活动锚刷新口（顺延时用）：刷 ①级活动台账（判据吃的那本账）——
    //   不刷影子账（影子账的语义是「输出活动」，执行体活着不等于有输出 ⇒ 混进去读面会说谎）。
    const refreshActivityAnchor = (taskId: string, at?: number): void => {
      activityFeed.mark(taskId, at);
    };
    // —— 判死后进程真停（@since task_1798415958456_27 · R2 返修 · 需求②；R3 收进模块：task_1798442887934_48）——
    //   事故：宣判 idle_timeout 后 worker 进程没被停（又跑了 2.5 分钟完成提交）
    //   ⇒ 宣判时快照 ≠ 最终工作区，且「判死」与「进程还在跑」并存的假象。
    //   根因：处置节点只落终态（core 写面），执行体进程在 transport 手里 —— 没人去停。
    //   修法：failTask 包装层在终态落地**之后**受理一次中止（terminateExecutionAfterVerdict：
    //   只动执行现场的 AbortController ⇒ runtime 杀整棵树，不落终态、不改分类码），
    //   再按 proc 事实（waitForProcessExitAfterVerdict：kill(pid,0) 轮询）确认退出。
    //   停不掉 ⇒ 如实留痕「宣判后仍有写入」，并按最终工作区留 WIP（失败收尾链的 settle
    //   本就按 abort 后的最终工作区落）—— **不伪造已停**。
    //   异步执行不挡直投路径；异常只记日志（判死终态已落地，收尾失败不改裁决）。
    //   实现与措辞分支在 process-death-watchdog.ts（createVerdictExecutionStopper）；
    //   这里只做组合根接线：执行环端口惰性取（service 已建，但以调用时为准）。
    const stopExecutionAfterVerdict = createVerdictExecutionStopper({
      executionPort: () => service.taskService ?? null,
      logger,
    });
    // timeout 处置节点（@since task_1798378584096_10）：探测判定 timeout ⇒ 自动落 failed
    //   （检查点留痕 + idle_timeout 分类码；改派由既有改道链承接，节点不碰 mission 相位）。
    //   挂在 deliver 直投路径上：通知面（缺省 logger / 部署方的 sink）与处置面互不替代 ——
    //   事件先过通知面再过处置面；事件类型非 timeout 时节点自会跳过（只认 timeout）。
    const timeoutDisposition = createLostContactTimeoutDispositionNode({
      getState: () => store.getState(),
      // 终态先落（判死的语义不改）；随后受理停执行体（需求② —— 判死后进程真停）。
      failTask: (taskId, reason) => {
        const settled = orphanTaskWriter.failTask(taskId, reason);
        stopExecutionAfterVerdict(taskId, reason);
        return settled;
      },
      // 检查点留痕走编组写面的既有静默口（service 构造先于本块 ⇒ 闭包直接可用；
      //   留痕失败只在节点内部 warn，不挡处置）。
      checkpoint: (missionId, note) => service.mission.checkpointMission(missionId, note),
      // 交付事实读口（@since task_1798409510735_1）：判死**前**读工作区（提交 + 未提交改动），
      //   事实随失败原因带下去 ⇒ 编组相位的判据在失联判死路径上拿得到交付事实
      //   ⇒ P3-R2 的 hold 档（idle_timeout + 非空 WIP ⇒ 不连坐）在这条路径上可达
      //   （真机 mission_1798403314022_24：判死时 worker 的成果还没提交，只有工作区脏改动）。
      //   读不出来（null）⇒ 不带事实 ⇒ 判据落回既有口径（逐字不变）。
      readDeliveryEnvelope: createWorkspaceDeliveryEnvelopeReader({ dataDir: options.dataDir }),
      // 泵侧最后输出活动**现查口**（@since task_1798450459820_7 · 判死留痕钉）：
      //   判死落锤当刻读影子账（影子账与组合根真账观测同一批落库记录 ⇒ 读数一致）。
      //   无 storage（缺省 / 夹具）⇒ 影子账缺席 ⇒ 读口也不注入 ⇒ 处置文案与现状逐字一致。
      ...(outputActivityShadow !== null ? { readPumpLastOutputAt } : {}),
      // 执行体活性复核口（@since task_1798465934725_7）：落锤前问「执行体还在吗」
      //   —— 在 ⇒ 本次 timeout 判定站不住（长静默命令在跑）⇒ 不落 failed、锚刷新、留痕顺延。
      //   护栏显式关 ⇒ 不注入（判据与处置都回到护栏之前的行为，逐字不变）。
      ...(livenessGuardOn ? { readExecutionLiveness } : {}),
      ...(livenessGuardOn ? { refreshActivityAnchor } : {}),
      policy: schedule.timeoutDisposition === 'reassign' ? 'reassign' : 'fail',
      logger,
    });
    const upstreamDeliver = schedule.deliver ?? ((event: LostContactEvent): void => {
      logger(`[probe-dispatch][lost-contact] ${JSON.stringify(event)}`);
    });
    const probe = createLostContactProbe({
      getState: () => store.getState(),
      // ①级信号源接通（@since task_1798397883456_16 · openclaw 断流修复）：
      //   feed 此前建了但从未进 deps（判据链①级整级悬空 ⇒ openclaw 缓冲通道整轮零事件、
      //   恒走 startedAt 基线被 idle_timeout 误杀）。判定逻辑与事件形状零改动 ——
      //   这里只把台账读口递进去，让①级真的吃得到信号。
      activityFeed: {
        read: () => activityFeed.read(),
        // 活动锚刷新口（@since task_1798465934725_7）：护栏顺延时把锚刷到判定时刻
        //   （idle 从新锚起算）—— 护栏显式关 ⇒ 不给 mark（判据层刷不了锚，逐字回到旧行为）。
        ...(livenessGuardOn ? { mark: (taskId: string, at?: number) => activityFeed.mark(taskId, at) } : {}),
      },
      // 执行体活性读口（@since task_1798465934725_7）：判据①到点时先问「执行体还在吗」
      //   —— 在 ⇒ 不判 timeout、锚刷新（长静默命令不再被误杀）；判不到 ⇒ 照旧判死。
      ...(livenessGuardOn ? { executionLiveness: { read: readExecutionLiveness } } : {}),
      deliver: (event: LostContactEvent): void => {
        upstreamDeliver(event);
        if (event.type === 'timeout') timeoutDisposition.handle(event);
      },
      logger,
      ...(schedule.sweepIntervalMs !== undefined ? { sweepIntervalMs: schedule.sweepIntervalMs } : {}),
      ...(schedule.inactivityTimeoutMs !== undefined
        ? { inactivityTimeoutMs: schedule.inactivityTimeoutMs }
        : {}),
      ...(schedule.stalledSweeps !== undefined ? { stalledSweeps: schedule.stalledSweeps } : {}),
      ...(schedule.deliverMaxAttempts !== undefined
        ? { deliverMaxAttempts: schedule.deliverMaxAttempts }
        : {}),
      ...(schedule.deliverBackoffBaseMs !== undefined
        ? { deliverBackoffBaseMs: schedule.deliverBackoffBaseMs }
        : {}),
      deadLetterDir: options.dataDir,
      ...(schedule.deadLetterMaxLines !== undefined
        ? { deadLetterMaxLines: schedule.deadLetterMaxLines }
        : {}),
    });
    // —— 会话事件标记泵（@since task_1798397883456_16）——
    //   每拍两件事：① 台账清理（只留此刻 running 的任务行，防无界）；② 对台账内每个任务查
    //   openclaw 会话流最近一条活动事件（只读、不抛、有界扫描窗，复用既有②级读口），
    //   查到 ⇒ activityFeed.mark(taskId, lastEventAt) —— 这是①级台账的喂食口之一。
    //   fail closed：驱动缺失 / 无事件 ⇒ 不 mark（绝不编造活性；判死好过假活）。
    //   周期与 probe 同拍（schedule.sweepIntervalMs，缺省同常量）；`<=0` = probe 手动拍，
    //   这里同样不起泵（不给手动 sweep 旁边偷偷挂一条自动喂食路径）。
    //   ③ 工作区进展标记（@since task_1798415958456_27 · R2 返修 · 需求①）——
    //   与 ② **共用这一拍**（不另起定时器）：每拍对每条 running 任务问一次工作区
    //   「有没有真进展」（HEAD 前移 / 脏状态变化 / 活的子进程 ⇒ 工具调用阶段不再隐身），
    //   有 ⇒ activityFeed.mark(taskId, now)（①级判死口径吃的就是这本台账；输出活动台账
    //   的喂食口 markWorkspaceProgress 已在台账侧备好，本轮接线点在 index.ts —— 不在本单写面）。
    //   节流口径：探针无自有定时器（被问才答），代价封顶在「每拍 × 每任务」一次
    //   git 只读探针（spawnSync 5s 超时、有界缓冲、mtime 采样 ≤64 文件）+ 一次 /proc 表读。
    //   失败即跳过不抛；无进展 ⇒ 一个字不 mark（仍按既有 idle 窗口判死）。
    const markSweepIntervalMs = schedule.sweepIntervalMs ?? PROBE_SWEEP_INTERVAL_DEFAULT_MS;
    const workspaceProgress = createWorkspaceProgressTracker();
    let markTimer: ReturnType<typeof setInterval> | null = null;
    const markSweep = (): void => {
      const running = (store.getState().tasks ?? []).filter((task) => task.status === 'running');
      const runningIds = new Set(running.map((task) => task.id));
      for (const taskId of launchSessions.keys()) {
        if (!runningIds.has(taskId)) launchSessions.delete(taskId);
      }
      // —— ③ 工作区进展标记（需求①）—— 每 running 任务问一次；有真进展才喂食。
      //   事实读口缺席（无执行环 / 端口未接）⇒ 整面跳过（不猜路径、不编 pid）。
      const factsOf = service.taskService?.taskWorkspaceActivityFacts?.bind(service.taskService);
      if (factsOf !== undefined) {
        for (const task of running) {
          const facts = factsOf(task.id);
          if (facts === null) continue;
          const reading = workspaceProgress.probe(task.id, facts.workspacePath, facts.pid);
          if (!reading.progressed) continue;
          const at = Date.now();
          activityFeed.mark(task.id, at);
          // 影子账同拍喂食（@since task_1798450459820_7）：工作区真进展也是「泵侧
          //   输出活动」的证据 —— 与 activityFeed 同一拍、同一时刻，两本账同源推进。
          outputActivityShadow?.markWorkspaceProgress(task.id, at);
          logger(
            `[workspace-progress] 任务 ${task.id}：工作区有进展（${reading.detail}）—— 活动台账推进`
          );
        }
      }
      if (launchSessions.size === 0) return;
      const nowMs = Date.now();
      const dbPath = openclawStateDbPath();
      for (const [taskId, launch] of launchSessions) {
        const lastEventAt = readLaunchSessionLastEventAt({
          sessionId: launch.sessionId,
          sinceMs: launch.startedAt,
          nowMs,
          dbPath,
        });
        if (lastEventAt !== null) activityFeed.mark(taskId, lastEventAt);
      }
    };
    if (markSweepIntervalMs > 0) {
      markTimer = setInterval(markSweep, markSweepIntervalMs);
      // 不吊住进程退出（boot 周期面同款纪律）。
      markTimer.unref?.();
    }
    probe.start();
    return {
      probe,
      activityFeed,
      stop: (): void => {
        // 泵先停（后起先停）：停了就不再有新的 mark/查询；probe 的周期定时器随后停。
        if (markTimer !== null) {
          clearInterval(markTimer);
          markTimer = null;
        }
        // 工作区进展基线清账（防泄漏：停机不再需要跨拍基线）。
        workspaceProgress.clear();
        probe.stop();
      },
    };
  })();

  // ===== ②-b-4 会话结束残留清单（task_1797909300380_12 · 运行态失联必达）=====
  // 事故形状：会话关了 / 断了，名下仍在跑的任务没人管 —— 车道占死、worker 进程残留。
  // 本面只做两件事：①「会话结束」那一刻把名下残留任务清单沿既有升级链投出去（IM 可见）；
  //   ② `stopAndReport` 受控停止一条残留并沿同一投递面如实回执（IM 可停 + 闭环）。
  // 判据只有引擎那一份（classifyExecutionSite / isOrphanSettlementEligible —— 与 ②-b-2 的
  //   孤儿对账同一把尺子）；会话结束检测只有 store.subscribe 前后快照 diff 一条不越域的路
  //   （core 不发会话结束事件）。缺省（不传 lostSessionResidue.deliver）= 不订阅不投递，
  //   行为与现状逐字一致。
  const lostSessionResidue = (() => {
    const residue = options.lostSessionResidue;
    if (!residue || residue.enabled === false || !residue.deliver) return null;
    const node = createLostSessionResidueNode({
      getWorldState: () => store.getState(),
      // 执行体在不在 ⇒ 问执行环（与 ②-b-2 孤儿对账同一个取法；没执行环 ⇒ 判不了）。
      executionSiteOf: (taskId) => service.taskService?.taskExecutionSite?.(taskId) ?? null,
      // 受控收尾写面：core 任务 manager 的 failTask（孤儿对账同一只写口 —— 不另开写面）。
      settleOrphanTask: (taskId, reason) => orphanTaskWriter.failTask(taskId, reason) !== null,
      // 直接停止面：app 层 stopTask（受理 → abort ⇒ 杀进程树 ⇒ 受控收尾，既有链路）。
      stopTask: (taskId, reason) => service.taskService?.stopTask(taskId, reason),
      // 投递口：组合根接的升级链 deliver（二级事件 → 副驾档案 → IM）。
      deliver: residue.deliver,
      // 进程残留事实：可选注入口（测试注假 /proc 根；生产缺省 = 如实标「进程事实不可得」）。
      ...(residue.procFactsOf ? { procFactsOf: residue.procFactsOf } : {}),
      logger,
    });
    // 会话结束检测：store.subscribe 前后 diff（唯一不越域的路）。上一帧快照留在闭包里，
    //   每帧比对「prev 非终态 → next 终态」的转变（sessionEndTransitions，判据在纯函数层）。
    let prevSessions = store.getState().sessions ?? [];
    const unsubscribe = store.subscribe((state) => {
      const ended = sessionEndTransitions(prevSessions, state.sessions ?? []);
      prevSessions = state.sessions ?? [];
      for (const sessionId of ended) {
        // 投递是异步的：void 起后台跑，失败已在节点里如实留日志 —— 不挡 store 帧。
        void node.onSessionEnded(sessionId).catch((error: unknown) => {
          logger(
            `[service] 会话 ${sessionId} 残留清单投递失败（不影响服务）：${error instanceof Error ? error.message : String(error)}`,
          );
        });
      }
    });
    logger('[service] 会话结束残留清单已接线（escalation-chain 投递面）');
    return { node, stop: (): void => unsubscribe() };
  })();

  // ===== ③ 落盘件（task_133）：状态变化防抖落盘；stop 时落最后一次 =====
  const persister: WorldPersister | null = options.snapshotPath
    ? createWorldPersister({
        store: service.store,
        filePath: options.snapshotPath,
        logger,
        // 有序管线随档（@since task_1798220727984_47）：管线集合在 mission manager 实例里
        //   （不在 WorldState，广播面零变化）—— 落盘件经这个窄口取全量。
        readPipelines: () => service.mission.exportPipelines(),
        // ★ 跨副本的持久事实（@since task_1798705582170_1）：这份档是**重启后要把世界态
        //   恢复成什么样**的事实，不是「当前界面装的那本副本」的投影 —— 一份 store 一次只装
        //   一本副本的实体 ⇒ 只序列化活动 store 的话，一换副本就把别的副本从档里抹掉
        //   （2026-12-31 真机事故：生产 world-snapshot.json 的 missions 被覆盖成 []）。
        //   各副本的实体经**各副本镜像**取（instance-loader-mirror，装载时就在了）。
        readInstanceGroups: () =>
          readInstanceEntityGroups(store).map((group) => ({
            instanceId: group.instanceId,
            missions: group.entities.missions,
            characters: group.entities.characters,
          })),
      })
    : null;
  persister?.start();
  // 管线变更信号（旁路）：manager 的管线写不经 store ⇒ 落盘件的订阅看不见 ——
  //   登记处把两者缝起来（manager 变更 → 戳落盘件走防抖）。stop 时撤登记（不留悬垂回调）。
  setPipelineChangeListener(persister ? (): void => persister.notifyExternalChange() : null);

  // ===== ③-b 副本切换日志（mission_1796650494948_11 R2）：activeInstanceId 每变一次留一行 =====
  // why 排在落盘件之后、与世界态恢复之后才订阅：开机恢复那一串写入不是「切换」，不进日志。
  const stopInstanceSwitchLog = startInstanceSwitchLog(service.store, logger);

  // ===== ④ agent 探测（A4，后台跑；不挡 boot）=====
  const detection =
    options.detectAgents === false ? null : startAgentDetection(service.store, { logger });

  // ===== ④-b 网关周期内存遥测（@since task_1798397072645_9 · SPEC m16）=====
  // 事故形状（2026-12-27 18:59）：systemd-oomd 杀死本服务单元（Mem peak 6.4G、4h11m）；worker 有
  //   独立 cgroup，被杀的是网关本体 —— 而服务单元没有任何周期性内存构成遥测，只剩事后一个峰值数。
  // 本面只观测不处置：每周期一行（RSS + heap + 可归因子系统计数），超阈值升格 warn；根治另立单。
  // why 排在装配末尾、stop 序列最前：基线行要反映**装完之后**的进程；逆序起停 ⇒ 最后起的最先停。
  // 可归因子系统计数（全部是网关内存里**正在维护**的集合，各条落点见 reports/weak-model/task_1798397827376_14.md）：
  //   - driverRegistryEntries：驱动者注册表（app/services/task-driver.ts 的 states Map，经 list() 读条数）；
  //   - worldMissions / worldTasks / worldSessions：世界态里随广播全量走的三条集合（core store 快照）；
  //   - missionCheckpoints：编组任务检查点链总长（append-only、按 MAX_MISSION_CHECKPOINTS 截尾）。
  //   世界态读口各在本拍读一次快照（getState 返回当前引用，廉价），不订阅、不持引用。
  const memoryTelemetrySchedule = options.memoryTelemetry;
  const memoryTelemetry = memoryTelemetrySchedule?.enabled === false
    ? null
    : createMemoryTelemetry({
        ...(memoryTelemetrySchedule?.intervalMs !== undefined
          ? { intervalMs: memoryTelemetrySchedule.intervalMs }
          : {}),
        ...(memoryTelemetrySchedule?.rssWarnBytes !== undefined
          ? { rssWarnBytes: memoryTelemetrySchedule.rssWarnBytes }
          : {}),
        ...(memoryTelemetrySchedule?.sink ? { sink: memoryTelemetrySchedule.sink } : {}),
        counters: [
          { name: 'driverRegistryEntries', read: () => drivers.list().length },
          { name: 'worldMissions', read: () => store.getState().missions.length },
          { name: 'worldTasks', read: () => store.getState().tasks?.length ?? 0 },
          { name: 'worldSessions', read: () => store.getState().sessions?.length ?? 0 },
          {
            name: 'missionCheckpoints',
            read: () =>
              store.getState().missions.reduce(
                (total, mission) => total + (mission.checkpoints?.length ?? 0),
                0,
              ),
          },
        ],
      });
  memoryTelemetry?.start();

  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    // 内存遥测的周期定时器最后起、最先停（逆序起停：不留悬垂定时器；@since task_1798397072645_9）。
    memoryTelemetry?.stop();
    // 回收器的周期定时器随服务一起退（不留悬垂定时器）。
    // 管线变更登记随服务一起撤（不留悬垂回调；@since task_1798220727984_47）。
    setPipelineChangeListener(null);
    workspaceReclaimer?.stop();
    // 失联探测器的周期定时器同上（逆序起停：后起的先停）。
    lostContactProbe?.stop();
    // 会话结束残留面的 store 订阅随 stop 解除（不留悬垂监听器）。
    lostSessionResidue?.stop();
    stopInstanceSwitchLog();
    stopRunToolPolicyAudit();
    detection?.stop();
    // 先落盘再退 service：退订 runtime 之后 store 不再变化，此刻的快照就是最后的真相。
    persister?.stop();
    stopDriverAudit();
    for (const loop of evalLoops.list()) {
      if (loop.status === 'running' || loop.status === 'needs_driver') evalLoops.halt(loop.loopId);
    }
    service.stop();
    // 停机事故件：逆序起停 ⇒ 它是最早起的那件 ⇒ **最后**收。
    //   落「正常停机记录」⇒ 下次开机据此判定「上次不是被杀的」⇒ 不误报事故件。
    shutdownIncidentNode?.stop();
  };

  return {
    service, restore, snapshot, persister, detection, atlas, agentMoves, copilot, collaboration, jointDebug,
    integrationPipeline, copilotSession, backendPreferences, copilotModel, copilotAgents, drivers, evalLoops,
    lostContactProbe: lostContactProbe === null ? null : { sweep: lostContactProbe.probe.sweep },
    outputActivityShadow:
      outputActivityShadow === null
        ? null
        : {
            read: outputActivityShadow.read,
            observe: outputActivityShadow.observe,
            ...(lostContactProbe !== null
              ? { markActivity: lostContactProbe.activityFeed.mark }
              : {}),
            markWorkspaceProgress: outputActivityShadow.markWorkspaceProgress,
          },
    /**
     * 会话结束残留节点句柄（task_1797909300380_12）；未配置（缺省）时为 null。
     * `stopAndReport` 是「IM 可停」的进程内入口 —— 编排 / 修线调用它停一条残留并如实回执。
     */
    lostSessionResidue:
      lostSessionResidue === null
        ? null
        : { stopAndReport: lostSessionResidue.node.stopAndReport },
    resolveCharacter, adoptResidualTask,
    // 派发链的项目根解析口（@since task_1797096446632_29）：派单受理前的**分支前置校验**
    //   要问「这个角色的任务工作区会建在哪个仓库里」—— 判据必须与执行环同一把尺子
    //   （执行环的 cwdProvider 就是它，见上面 taskExecution.cwdProvider）。
    resolveDispatchRoot,
    // 开发检出的回落根（@since task_1797783090699_42）：stratix_delivery_merge 的回落正门读口 ——
    //   显式入参优先，缺省回落环境变量 STRATIX_DELIVERY_MERGE_DEV_CHECKOUT；trim 后非空才算
    //   配置（空白归一成 null = 没配 ⇒ 主根 detached 照旧拒绝）；每次调用现读，不缓存。
    resolveDeliveryMergeDevCheckout: (): string | null => {
      const explicit = options.deliveryMergeDevCheckout?.trim() ?? '';
      if (explicit.length > 0) return explicit;
      const fromEnv = process.env.STRATIX_DELIVERY_MERGE_DEV_CHECKOUT?.trim() ?? '';
      return fromEnv.length > 0 ? fromEnv : null;
    },
    runToolPolicies,
    /**
     * 停机事故件句柄（@since task_1798511292814_76）：没给 dataDir 或显式关掉时为 null。
     * `listIncidents()` 是只读查询口（列停机事故件，新 → 旧）。
     */
    shutdownIncident:
      shutdownIncidentNode === null
        ? null
        : {
            lastIncident: shutdownIncidentNode.lastIncident,
            listIncidents: shutdownIncidentNode.listIncidents,
          },
    orphanReconcile, orphanQueuedReconcile, evalLoopReconcile, workspaceReclaim, secretStoreRegistration, stop,
  };
}
