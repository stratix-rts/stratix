/**
 * Stratix Gateway 服务
 *
 * 支持独立运行和嵌入式运行两种模式：
 * - 独立模式：作为 HTTP 服务运行，监听指定端口
 * - 嵌入式模式：在 Electron 内部运行，仅本地访问
 *
 * 启动序列（前后端分离 A4 / task_080）：**先挂活体健康路由，再 boot service，最后挂业务路由**——
 *   ① GET /api/health（不依赖 SQLite 与业务服务，body 用 booted 区分启动相位，
 *     version / commit 随响应携带运行身份 —— 发版验收探针不再被迫改走 git log 核验）；
 *   ② SQLite 初始化 + 存储件（A3）；
 *   ③ boot service（A1 组合根 + A2 执行环 + A3 存储 + 世界态恢复 + agent 探测）；
 *   ④ 挂业务路由（含 /mcp —— 其数据面指向**本进程** service 的那份 core store）。
 *   boot 失败即进程退出：半启动的 gateway（业务路由已挂但大脑没醒）比不启动更糟。
 */

import fs from 'fs';
import http from 'http';
import path from 'path';

import cors from 'cors';
import { config as loadDotenvConfig } from 'dotenv';
import express, { json as expressJson, static as expressStatic } from 'express';
import { ensureDirSync } from 'fs-extra';

import { createAtlasInstanceService } from '../app/services/atlas-instance-service';
import type { ChatTransportPort } from '../app/services/chat-service';
import { createGitDeliveryLineageProbeNode } from '../app/services/delivery-lineage-node';
import { createPendingContractQuestionReader } from '../app/services/dispatch-contract-question-node';
import { createDispatchPolicyService } from '../app/services/dispatch-policy-service';
import { resolveDocsLinePath } from '../app/services/docs-line-path';
import { gapRejectionOfCore } from '../app/services/gap-ledger-core-bridge';
import { createGoalService } from '../app/services/goal-service';
import {
  createAtlasInstanceId,
  createNodeAtlasWorkspaceStore,
  inspectAtlasDirectory,
} from '../app/services/persistence/atlas-workspace-node';
import { createNodeCapabilityStore } from '../app/services/persistence/capability-store';
import { createNodeContextFileStore } from '../app/services/persistence/context-file-node';
import { createCopilotEventsArchive } from '../app/services/persistence/copilot-events-archive-node';
import {
  createInstanceRegistryWithDefaultSandbox,
  publishProjectInstances,
} from '../app/services/persistence/default-sandbox';
import {
  nodeProcessCwd,
  nodeProcessGitBranch,
} from '../app/services/persistence/default-sandbox-node';
import type { SqliteDatabaseLike } from '../app/services/persistence/game-save-dao';
import { createNodeGapLedger } from '../app/services/persistence/gap-ledger-node';
import { createNodeLabelStore } from '../app/services/persistence/label-store';
import {
  createInstanceRootResolver,
  createNodeArchiveAppender,
} from '../app/services/persistence/project-archive-node';
import { createNodeRequirementGateLedger } from '../app/services/persistence/requirement-gate-node';
import { createSessionEventArchiver } from '../app/services/persistence/session-event-archive';
import { loadTaskById, type PersistedTaskRecord } from '../app/services/persistence/task-record-dao';
import { createNodeTaskSteerAudit } from '../app/services/persistence/task-steer-audit-node';
import { createProgramService } from '../app/services/program-service';
import {
  createProjectRegistryService,
  type ProjectRegistryService,
} from '../app/services/project-registry';
import {
  createNodeProjectRegistrySource,
  inspectNodeCheckout,
} from '../app/services/project-registry-node';
import {
  createProjectCharacterMaterializer,
  createProjectRoleMaterializer,
  type ProjectRoleMaterializer,
} from '../app/services/project-role-materializer';
import { createReviewService } from '../app/services/review-service';
import { resolveRuntimePaths } from '../app/services/runtime-paths';
import { createNodeTaskClaimCredentialService } from '../app/services/task-claim-credential';
import { createNodeTaskReferenceFileProbe } from '../app/services/task-reference-files-node';
import { createNodeTaskResultService } from '../app/services/task-result-node';
// 结果读口的 links 投影装饰器（@since task_1798285067365_129 · 演示 M1-C）：
//   外链账本里的 PR URL 折进 get/wait 的已投影信封 —— 组合根接线，账本没挂 = 恒等装饰。
import { decorateTaskResultServiceWithLinks } from './mcp/tools/task-links';
import { taskEventToRecord, type TaskTransportFactory } from '../app/services/task-service';
import {
  probeBranchAvailability,
  readTaskWorkspaceRegistry,
} from '../app/services/task-workspace-lifecycle-node';
import { createTeamPlanService } from '../app/services/team-plan';
import { createTeamPlanExecutionService } from '../app/services/team-plan-execution';
import { createTeamPreviewService } from '../app/services/team-preview-service';
import { createWorkerContextHydrator } from '../app/services/worker-context-resolver';
import { emitCommand, emitWorldEvent, onWorldEvent } from '../core/bus';
import { resolveFanoutLimits } from '../core/dispatch';
import { resolveMissionWipLimit } from '../core/dispatch-policy/mission-wip';
import { setMissionWipLimitReader } from '../core/mission/wip-gate';
import { worldStore } from '../core/store';
import { DEFAULT_EXTERNAL_TASK_DRIVER, DEFAULT_TASK_DRIVER } from '../core/task';
import {
  DEFAULT_INSTANCE_ID,
  type ProjectInstanceId,
  type ProjectInstanceView,
} from '../core/types';
import { OpenClawConnectionStore } from '../stratix-data-store/OpenClawConnectionStore';
import { destroyDatabase, initializeDatabase } from '../stratix-database';
import { createNocoDBService, type NocoDBServiceOptions } from '../stratix-nocodb';
import { OrchestrationSync } from '../stratix-orchestration/OrchestrationSync';

import { AgentOrchestrationService } from './agent/AgentOrchestrationService';
import { AgentRuntimeService } from './agent-runtime/AgentRuntimeService';
import agentRoutes from './api/routes/agent';
import agentOrchestrationRoutes from './api/routes/agentOrchestration';
import agentTaskRoutes from './api/routes/agentTask';
import { createAtlasRoutes } from './api/routes/atlas';
import commandRoutes, { setStatusSyncService as setCommandStatusSyncService } from './api/routes/command';
import { createCopilotEventsRoutes } from './api/routes/copilot-events';
import { createDriverRoutes } from './api/routes/drivers';
import { createEscalationChainRoutes } from './api/routes/escalation-chain';
import { createNeedsYouRoutes } from './api/routes/needs-you';
import openclawRoutes, { initWebSocketServer, initConnectionStore, destroyOpenClawWebSockets } from './api/routes/openclaw';
import { createPreferencesRoutes } from './api/routes/preferences';
import { createRateLimitRoutes } from './api/routes/rate-limit';
import { createSessionStorageRoutes } from './api/routes/session-storage';
import skillRoutes from './api/routes/skill';
import { createStorageRoutes } from './api/routes/storage';
import { createTaskResultRoutes } from './api/routes/tasks';
import { createTeamGuardrailRoutes } from './api/routes/team-guardrails';
import { createTeamPlanRoutes } from './api/routes/team-plans';
import { createTeamPreviewRoutes } from './api/routes/team-previews';
import templateRoutes from './api/routes/template';
import textureRoutes from './api/routes/texture';
import { StatusSyncService } from './api/websocket/StatusSync';
import { attachWorldSyncEndpoint, type WorldSyncEndpoint } from './api/websocket/world-sync/endpoint';
import { WORLD_SYNC_PATH } from './api/websocket/world-sync/protocol';
import { dataStoreService } from './dataStoreService';
import { createCoreMcpHost } from './mcp/context';
import { createAtlasCopilotMcpServer } from './mcp/copilot';
import {
  captureReconcileReportSnapshot,
  type ReconcileReportSnapshot,
} from './mcp/reconcile-report';
import { buildToolRegistry } from './mcp/registry';
import {
  createDefaultMcpServer,
  createMcpServer,
  DEFAULT_MCP_TOOLS,
  JSON_RPC_ERRORS,
  jsonRpcError,
} from './mcp/server';
// 有序管线三件工具（@since task_1798220727984_47）：server.ts 不在本单合同内 ⇒
//   注册表在组合根自装（DEFAULT 清单 + 管线三件拼成 /mcp 端点的注册表）。
import { PIPELINE_MCP_TOOLS } from './mcp/tools/pipeline';
// 接入向导两件工具（探针 T1–T5 + 验证套件 V1–V6；@since task_1798344639199_1）：
//   mcp/server.ts 的 DEFAULT_MCP_TOOLS 同样不在本单合同内 ⇒ 按仓库既有先例（管线三件）在组合根自装。
import { EXECUTOR_ONBOARD_MCP_TOOLS } from './mcp/tools/executor-verify';
// 名册归档查询面一件（@since task_1798562255951_13）：mcp/server.ts 的 DEFAULT_MCP_TOOLS
//   同样不在本单合同内 ⇒ 按仓库既有先例（管线三件 / 执行体上架两件）在组合根自装。
import { MISSION_ARCHIVE_MCP_TOOLS } from './mcp/tools/mission-archive';
import { resolveBuildId } from './mcp/server-version';
import { MAX_REFERENCE_FILE_BYTES, MAX_REFERENCE_FILES_TOTAL_BYTES } from './mcp/tools/task';
import { resolveMcpAuthConfig, type McpAuthConfig } from './mcp/transport/bearer-auth';
import { createMcpHttpRouter } from './mcp/transport/http';
import type { AtlasMcpHost, McpBranchAvailability } from './mcp/types';
import { openClawProxyManager } from './openclaw/OpenClawProxyManager';
import { createAgentManifestRoutes } from './service/agent-manifest-routes';
import { bootStratixService, type BootedStratixService } from './service/boot';
import { importSystemdCredentials } from './service/credential-import';
import {
  dshEndpointHealthSnapshot,
} from '../app/services/cli-transport/dsh-endpoint';
import { createDeliveryCommitGateNode } from './service/delivery-commit-gate';
import { createDeliveryMergeNode } from './service/delivery-merge-node';
import { createEscalationChainService } from './service/escalation-chain';
import {
  createExtraRepoAuditNode,
  createExtraRepoBaselineNode,
} from './service/extra-repo-audit';
import { createHealthRoutes } from './service/health-routes';
import { createProcessTree } from './service/process-tree';
// **目标仓解析的共享单源**（@since task_1798740693928_4）—— 组合根用它把「任务登记的
//   承接 instance」反推成目标仓与那份登记检出（合并根 / 血统事实都按这一份选）。
import { resolveTargetRepoOfInstance } from './service/target-repo-resolver';
import type { TargetRepo } from '../core/dispatch/target-repo';
// 停机事故件的配置接线（@since task_1798511292814_76）。
// why 排在这两行之间（不在字母序位）：本组 import 存量乱序（`work-routes` 提前），
//   新 import 若排在它后面会多引一条同款 import/order 存量红 ⇒ 插在这两行之间 = 零新增红，
//   且不去动那几条与本单无关的 import（最小变更）。
import {
  resolveShutdownIncidentConfig,
  type ShutdownIncidentConfig,
} from './service/shutdown-incident-config';
import { createWorkRoutes } from './service/work-routes';
import { createLabelReferenceCounter, createLabelValidator } from './service/label-ports';
import { createLogNoiseGate } from './service/log-noise';
import {
  resolveLostContactProbeConfig,
  type LostContactProbeConfig,
} from './service/probe-dispatch-config';
import {
  reconcileTaskWorkspaceDeaths,
  RECONCILE_DEATH_RECEIPT_LIMIT,
  type ReconcileDeathReceipt,
} from './service/reconcile-death-channel';
import { feedReconcileSuggestions } from './service/reconcile-suggestion-feeder';
import { createReleaseDeployNode } from './service/release-deploy-node';
import { createReleaseDriftNode } from './service/release-drift-node';
import {
  resolveRetainedWorkspaceReclaimConfig,
  type RetainedWorkspaceReclaimConfig,
} from './service/retained-workspace-reclaim-config';
import { createRootDiscoveryRoutes } from './service/root-discovery-routes';
import { captureRuntimeIdentity, withRuntimeIdentity } from './service/runtime-identity';
import {
  createNodeSessionEventArchiveReader,
  createServiceStorage,
  toReadableSessionEventView,
  type ServiceStorage,
} from './service/storage';
import { createStorageWriteRoutes } from './service/storage-write-routes';
import { createRequirementGateCompletionGuard } from './service/stratix-service';
import {
  captureTaskEngineBuildEvidence,
  withTaskEngineBuildEvidence,
} from './service/task-engine-build-evidence';
import { resolveTaskEnginePackageDirFromModuleDir } from './service/task-engine-package-dir';
import { createTaskOutputActivityLedger } from './service/task-output-activity';
import {
  appendTaskTimeoutExtensionAudit,
  createTaskPathAuthorizationService,
} from './service/task-path-authorization';
import { createWipBaseResolverNode } from './service/wip-base';
import { createWipTouchedFilesProbeNode } from './service/wip-touched-files';




// NocoDB Service

let nocoDBServiceInstance: ReturnType<typeof createNocoDBService> | null = null;

/**
 * Gateway 服务配置
 */
export interface GatewayServiceOptions {
  /** 服务端口 (默认 7524 —— 与渲染层 / vite proxy 的硬编码口径对齐，见 startGatewayService 注释) */
  port?: number;
  /** 监听地址 (默认 '0.0.0.0') */
  bindAddress?: string;
  /** 数据目录 (默认 './stratix-data') */
  dataDir?: string;
  /**
   * 停机事故件的配置面（@since task_1798511292814_76）—— 心跳窗口 / 过期阈值 / 总开关。
   *
   * 缺省 = 走环境变量后备（`STRATIX_HEARTBEAT_INTERVAL_MS` / `STRATIX_SHUTDOWN_STALE_AFTER_MS` /
   *   `STRATIX_SHUTDOWN_INCIDENT`），再缺省 = 装（心跳 30 秒一拍 / 过期阈值 90 秒）。
   */
  shutdownIncident?: ShutdownIncidentConfig;
  /** 运行模式 */
  mode?: 'standalone' | 'embedded';
  /**
   * 任务执行的 transport 工厂（可选注入口，透传给 service 启动接线）。
   *
   * 缺省 = 直接 spawn 真实 CLI（生产口径）。
   * 给出即用它跑任务 —— e2e 剧本据此注入 fake adapter（确定性执行，不调真 CLI）。
   *
   * why 走注入口而不是环境变量：gateway 的装配选项本就是显式入参，
   *   「按环境变量换执行器」会让生产路径与测试路径在代码里分叉（看不清谁在跑什么）。
   */
  serviceTransport?: TaskTransportFactory;
  /** 常驻副驾的 CLI 注入口；e2e 可据此注入确定性 transport。 */
  copilotTransport?: ChatTransportPort;
  /** 显式 false 关闭常驻主通路，保留规则路由。 */
  copilotEnabled?: boolean;
  /**
   * /mcp 端点的 Bearer token（可选鉴权，A34）—— 敏感值走显式注入口 + 环境变量后备，
   * 不落配置文件明文（与 NOCO_JWT_SECRET / OPENAI_API_KEY 同一取向）。
   *
   * 未提供（缺省）= 端点不装 token 门，行为与本选项不存在时逐字一致（OpenClaw 集成零改动）。
   * 后备输入：环境变量 STRATIX_MCP_TOKEN（systemd LoadCredential 导入的环境同样生效）；
   * 显式入参优先于环境变量。值只在比对时使用，不进任何日志。
   * 开了之后 /mcp 与 /mcp/copilot 两个端点同一把尺（留一个不设防等于没设防）。
   */
  mcpAuthToken?: string;
  /**
   * 端点鉴权的回环豁免开关（仅在配置了 mcpAuthToken 时有意义；缺省 false = 关，保守）。
   * 开启后，**没带** Bearer 凭据的回环请求（127.0.0.0/8、::1）放行；带了凭据（哪怕错）仍 401。
   * 后备输入：环境变量 STRATIX_MCP_AUTH_ALLOW_LOOPBACK（'1' / 'true' 为开）。
   */
  mcpAuthAllowLoopback?: boolean;
  /**
   * 端点鉴权的方法豁免名单（仅在配置了 mcpAuthToken 时有意义；缺省空 = 全部方法都要验，
   * tools/list 默认**不**豁免 —— 安全保守）。只豁免单对象帧；批量数组帧与解析不了的 body 不豁免。
   * 后备输入：环境变量 STRATIX_MCP_AUTH_EXEMPT_METHODS（逗号分隔方法名）。
   */
  mcpAuthExemptMethods?: readonly string[];
  /**
   * 保留工作区回收（终态 + 证据齐 ⇒ 回收）的调度参数（@since task_1797613105450_7）。
   *
   * why 是配置面而不是写死：boot 侧早已支持 `retainedWorkspaceReclaim` 这组选项
   *   （含 `honorExplicitRetain`），但组装根**从不传** ⇒ 开关在真机上是死代码
   *   （`reports/ops/workspace-reclaim-stall.md` §4 修法②）。本键把这条接线补上。
   *
   * 缺省（不配 / 不给）⇒ **一个键都不传给 boot** ⇒ 行为与现状逐字一致
   *   （开机跑一次 + 每 30 分钟一次、静默期 30 分钟、单轮上限 200、认「显式保留 ⇒ 永不动」）。
   *
   * `honorExplicitRetain: false` 是**运维口径开关**（显式保留的工作区也进回收考察）——
   *   本单只接线不启用；批量清理属 owner 拍板后的运维动作。
   *
   * 后备输入：环境变量 `STRATIX_RECLAIM_HONOR_EXPLICIT_RETAIN`（`0/false/no/off` = 关）。
   *   显式入参优先于环境变量。
   */
  retainedWorkspaceReclaim?: RetainedWorkspaceReclaimConfig;
  /**
   * 运行中子 agent 失联探测（probe-dispatch，@since task_1797645439789_15）的配置面。
   *
   * why 是配置面而不是写死：巡检周期 / 非活动阈值 / 无进展拍数 / 投递重试都是运维口径，
   *   部署方要能按环境调（探测太勤会刷屏，太懒会漏报）。
   *
   * 缺省（不配 / 不给）⇒ **一个键都不传给 boot** ⇒ 探测器不起，行为与现状逐字一致。
   * 显式 `enabled: false` = 关（嵌入式 / 单测用）。
   *
   * 后备输入：环境变量 `STRATIX_PROBE_ENABLED` / `STRATIX_PROBE_SWEEP_INTERVAL_MS` /
   *   `STRATIX_PROBE_INACTIVITY_TIMEOUT_MS` / `STRATIX_PROBE_STALLED_SWEEPS` /
   *   `STRATIX_PROBE_DELIVER_MAX_ATTEMPTS` / `STRATIX_PROBE_DELIVER_BACKOFF_BASE_MS` /
   *   `STRATIX_PROBE_DEAD_LETTER_MAX_LINES`。显式入参优先于环境变量；
   *   认不出来的值一律按「没配置」处理（不猜）。
   */
  lostContactProbe?: LostContactProbeConfig;
}

/**
 * Gateway 服务实例
 */
export interface GatewayServiceInstance {
  app: express.Application;
  server: http.Server;
  statusSyncService: StatusSyncService;
  /** world-sync 端点（视图壳的状态面 / 命令面；前后端分离 B2）。 */
  worldSyncEndpoint: WorldSyncEndpoint;
  close: () => Promise<void>;
}

let defaultApp: express.Application | null = null;
let defaultServer: http.Server | null = null;

/**
 * 本进程 package.json 的 version 字段（活体健康路由的 version 字段事实源）。
 *
 * why fs.readFileSync 自 __dirname 向上解析，不用 require / 静态 import：
 *   - 静态 import JSON：解析失败会打断模块加载 —— 活体健康信封属启动最前段
 *     （先于一切服务装配），元数据缺失必须**降级成 'unknown'**（探针不许 5xx）；
 *   - require('../package.json')：tsx 直跑（dev 与测试的启动姿势）下不可靠，
 *     真机探针已复现 version="unknown"。readFileSync 失败可就地兜住成降级值。
 *   - src/stratix-gateway 与 dist/stratix-gateway **向上两级**同落仓根：
 *     dev（tsx 直跑 ts）与生产（dist js）同一套解析。
 */
function captureRuntimePackageVersion(): string {
  try {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')
    ) as { version?: unknown };
    return typeof packageJson.version === 'string' && packageJson.version.length > 0
      ? packageJson.version
      : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * 启动 Gateway 服务
 * 
 * @param options 服务配置
 * @returns Gateway 服务实例
 */
export async function startGatewayService(
  options: GatewayServiceOptions = {}
): Promise<GatewayServiceInstance> {
  // 加载环境变量
  loadDotenvConfig({ path: path.resolve(__dirname, '.env') });
  // task_219 R1b：systemd 凭据目录（LoadCredential= 挂进来的只读目录）导入进程环境。
  // why 紧跟 dotenv 之后：dotenv 先落（显式环境 / .env 优先），再在 service boot 之前
  //   把凭据备好（agent 探测、任务执行环启动时环境已齐）。位置不许再往后挪。
  importSystemdCredentials();
  const runtimeIdentity = captureRuntimeIdentity();
  // 活体健康路由的运行身份字段（version / commit）：启动时一次性捕获，构造路由时闭包注入 ——
  //   请求热路径只读闭包，不跑 git、不读盘；发版验收探针据此在 boot 前段核验运行版本，
  //   不再被迫改走 git log。
  const runtimePackageVersion = captureRuntimePackageVersion();
  // 适配器端点配置态取值器（@since task_1798214428791_27）：与 version / commit 同一模式 ——
  //   构造处一次性捕获（这里只是把读口绑成闭包），请求热路径只读进程级快照单槽（O(1)）。
  //   进程里从没解析过端点 ⇒ 读口返回 undefined ⇒ 响应不带 adapters 键（如实缺席，不编数）。
  const adapterEndpointHealth = (): ReturnType<typeof dshEndpointHealthSnapshot> =>
    dshEndpointHealthSnapshot();
  // task_238：启动时一次性核对 task-engine 构建指纹（与 runtime identity 同语义 ——
  // 证据 = 本进程启动时磁盘上真实参与加载的那份包）。stale / 缺 manifest 时这里只如实记录，
  // 硬拦截发生在 /health 的 build.taskEngine 字段与发布后核实门（fresh!==true 即 fail）。
  // #226（task_1797695811544_6）：装包布局里 helper 的默认定位器（require.resolve）
  // 不可用 ⇒ 由本模块注入目录定位器（编译后本文件在 dist/stratix-gateway/，与
  // packages/ 的相对深度在「仓内 dist」与「装包」两种布局下同层成立）。返回 null =
  // 未定位（tsx 直跑 src/dist 等 helper 可解析的场景之外的补充，不覆盖默认定位器语义）。
  const taskEngineBuildEvidence = captureTaskEngineBuildEvidence({
    resolvePackageDir: () => resolveTaskEnginePackageDirFromModuleDir(__dirname),
  });
  console.log(
    `[Gateway] task-engine build evidence: status=${taskEngineBuildEvidence.status} ` +
      `fresh=${taskEngineBuildEvidence.fresh} ` +
      `fingerprint=${taskEngineBuildEvidence.sourceFingerprint ?? 'n/a'} ` +
      `dir=${taskEngineBuildEvidence.packageDir ?? 'n/a'}`
  );
  
  // 端口缺省值 = 7524 / 7525。
  // why：整条链路的端口口径早已定在 7524/7525 —— 渲染层固定连
  //   ws://127.0.0.1:7524/ws/world-sync（remote-store.ts DEFAULT_WORLD_SYNC_PORT）、
  //   vite proxy 把 /api /textures 转发到 7524、/ws 转发到 7525、
  //   Electron 主进程 BACKEND_PORT=7524、kill-ports.sh 清的就是 7523/7524/7525。
  //   网关曾是唯一的例外（占位默认端口，见 task_212）⇒ 裸跑 `npm run dev:backend`
  //   时后端落在别处，渲染层却去连 7524 ⇒ 界面报「服务未连接」。
  //   把缺省值改成链路口径，任何入口（dev:backend / start:dev / start）零环境变量都自洽。
  //   需要隔离端口的实例仍可用 PORT=7724 WS_PORT=7725 显式覆盖（环境变量优先于缺省值）。
  const {
    port = parseInt(process.env.PORT || '7524', 10),
    bindAddress = process.env.BIND_ADDRESS || '127.0.0.1',
    dataDir = resolveRuntimePaths().dataDir,
    mode = 'standalone',
  } = options;

  // 创建 Express 应用
  const app = express();
  let serviceBooted = false;
  // 活体健康路由（启动序列 ①，src/stratix-gateway/service/health-routes.ts）：先于 SQLite 初始化
  //   与 bootStratixService 挂载，位于 CORS / 业务路由之前 —— 端口开始监听的那一刻起
  //   GET /api/health 就必须 200（健康路由注册先于 listen，监听与注册之间零时序缺口）。
  app.use(createHealthRoutes({
    isBooted: () => serviceBooted,
    version: () => runtimePackageVersion,
    commit: () => runtimeIdentity.commit,
    adapters: adapterEndpointHealth,
  }));
  // 根端点自描述清单（owner 2026-12-24 20:24 拍板；src/stratix-gateway/service/root-discovery-routes.ts）：
  //   GET / ⇒ discovery manifest（JSON）/ 极简状态页（Accept: text/html）。
  //   位置与活体健康路由同批（先于 CORS / 业务路由 / 前端静态面）⇒ 端口一开始监听，
  //   「这个服务是什么、能接什么」就能被问出来，不必等业务路由挂完。
  //   字段值取运行时真值：版本 = 本进程 package.json、状态 = 真实启动相位、
  //   路径 = 实际挂载的常量、鉴权 = 实际配置的结果（mcpAuthConfigured 由 MCP 挂载处回填）。
  let mcpAuthConfigured = false;
  app.use(createRootDiscoveryRoutes({
    version: () => runtimePackageVersion,
    isBooted: () => serviceBooted,
    instance: { commit: runtimeIdentity.commit, startedAt: runtimeIdentity.startedAt },
    pid: process.pid,
    protocols: {
      mcp: '/mcp',
      mcpCopilot: '/mcp/copilot',
      health: '/health',
      healthLive: '/api/health',
      restApi: '/api',
      worldSync: WORLD_SYNC_PATH,
    },
    mcpTransport: 'streamable-http',
    mcpAuthRequired: () => mcpAuthConfigured,
    capabilities: {
      tasks: true,
      missions: true,
      storage: true,
      agents: true,
      worldSync: true,
      // 视图壳（前端）由前端应用自己提供；本进程按 STRATIX_SERVE_FRONTEND 决定是否代发静态面。
      webUi: process.env.STRATIX_SERVE_FRONTEND === '1',
    },
    docs: {
      repository: 'https://github.com/stratix-rts/stratix',
      mcpSpec: 'docs/MCP-SPEC.md',
      readme: 'README.md',
    },
  }));
  // StatusSync（老的状态同步 WS）的端口：与 vite proxy 的 /ws → ws://127.0.0.1:7525 对齐。
  const WS_PORT = parseInt(process.env.WS_PORT || '7525', 10);
  const TEXTURES_DIR = path.join(dataDir, 'textures');
  
  // 确保目录存在
  ensureDirSync(TEXTURES_DIR);
  
  // 配置中间件
  app.use(cors());
  // 注：全局 body 解析器**不在这里**挂 —— 它必须排在 /mcp 路由**之后**，
  // 否则畸形 JSON 会先被它解析掉 → 错误跳过 /mcp 路由 → 落到 app 级错误处理器
  // → 客户端收到裸 {"code":500}（违反 JSON-RPC 2.0）。见下方 MCP 挂载处的说明。

  // 日志降噪门（task_1797552281228_25）：请求级 info 行采样 + 周期长日志窗口合并。
  // 配置走环境变量（STRATIX_LOG_NOISE / STRATIX_LOG_INFO_SAMPLE_RATE /
  // STRATIX_LOG_SUMMARY_WINDOW_MS），缺省 = 票面默认行为（降噪开、info 1/20）；
  // 开关关 = 与现状逐字一致。门只判「打不打 / 攒不攒」，不持 sink 与 timer ——
  // 摘要 flush timer 与关停清理在下方各自接线；事件本体（history 归档 / 对账报告）
  // 归既有持久层，降噪不动。
  const logNoiseGate = createLogNoiseGate();
  // 周期摘要 flush：每窗口至多一次封窗出摘要行（unref —— 不 hold 进程、不挡退出）。
  const logNoiseFlushTimer = setInterval(() => {
    for (const summary of logNoiseGate.drainSummaries()) {
      console.log(summary);
    }
  }, logNoiseGate.config.summaryWindowMs);
  logNoiseFlushTimer.unref();

  // 敏感 query 参数列表（日志脱敏）
  const SENSITIVE_PARAMS = ['apiKey', 'token', 'password', 'secret', 'auth'];

  // 日志中间件（自动脱敏敏感参数）
  app.use((req, res, next) => {
    let url = req.url;
    try {
      const urlObj = new URL(url, `http://localhost`);
      let hasSensitive = false;
      for (const param of SENSITIVE_PARAMS) {
        if (urlObj.searchParams.has(param)) {
          urlObj.searchParams.set(param, '***');
          hasSensitive = true;
        }
      }
      if (hasSensitive) {
        url = urlObj.pathname + urlObj.search;
      }
    } catch {
      // URL 解析失败时保持原样
    }
    const requestLine = `[${new Date().toISOString()}] ${req.method} ${url}`;
    // 请求级日志降噪（task_1797552281228_25）：这一行是 info 级 ⇒ 走采样；
    // 探活判据行豁免（/api/health 与 /health 的请求行是「探针跑过」的 journal 原证，
    // 永不采样丢弃）。warn / error 不走这里（各有 console.warn / console.error 出口）。
    const isHealthProbeLine = url.startsWith('/api/health') || url.startsWith('/health');
    if (isHealthProbeLine || logNoiseGate.shouldLog('info')) {
      console.log(requestLine);
    }
    next();
  });
  
  // 静态文件服务
  app.use('/textures', expressStatic(TEXTURES_DIR));

  // ===== 初始化 SQLite 数据库 + 存储归一（A3 / task_079）=====
  // 本进程是 SQLite 的**唯一写者**（铁律 6）：三个落库点（任务全文 / chat / exp_events）
  //   经 service/storage.ts 写；其余进程（Electron 壳 / 外部 client）经下面的读 API 读。
  console.log('Initializing SQLite database...');
  const db = await initializeDatabase({ dataDir });
  console.log('SQLite database initialized:', db.getPath());
  // 实例注册表（副本清单；默认沙盒恒在）—— **进程里唯一一份**：
  //   组合根用它装载副本，容量守门用它定位副本根（归档到 `.stratix/history`）。
  const atlasWorkspaceStore = createNodeAtlasWorkspaceStore(path.join(dataDir, 'workspaces.json'));
  const instanceRegistry = createInstanceRegistryWithDefaultSandbox({
    cwd: nodeProcessCwd(),
    branch: nodeProcessGitBranch(),
    views: atlasWorkspaceStore.load(),
  });
  // 项目注册表（@since task_1797345040499_19 · project-register-r1）：**项目 = 一等概念**。
  //   一个服务进程管 N 个项目 —— 每个项目登记一个 git 检出路径，派单 worktree 以它为基址。
  //   落盘 = `<dataDir>/project-registry.json`（原子写）+ `<dataDir>/project-registry-audit.jsonl`（append-only）。
  //   why 放在组合根：注册表是**进程里唯一一份**（MCP 项目域四件 / 派单根解析 / 兼容别名层共用）。
  //   两个挂载点都要等 boot 之后才有（要 service.store）⇒ 用一个可变挂载盒接着
  //   （为什么不用裸 let：赋值点在声明之后 ⇒ prefer-const 会判它「只赋一次」）。
  const projectHooks: {
    publishRegisteredProjects?: () => void;
    materializeProjectRoles?: ProjectRoleMaterializer;
  } = {};
  const projectRegistry: ProjectRegistryService = createProjectRegistryService({
    source: createNodeProjectRegistrySource(dataDir, (line) => console.log(line)),
    inspectCheckout: inspectNodeCheckout,
    // 兼容别名层同步（迁移期保留）：项目 id **同时**是一个实例 id ——
    //   `instanceId` 是既有系统里任务 / 角色 / 会话 / 世界态的归属维度（core 契约本单禁改），
    //   项目要能被那个维度认出来，就得在实例清单里也有一条 id = 项目 id 的记录。
    //   同步失败 ⇒ 注册表整体回滚（project-registry.ts 的 commit 负责回滚）。
    mirror: {
      syncProject: (project) => {
        const view: ProjectInstanceView = {
          instanceId: project.projectId,
          projectId: project.projectId,
          path: project.checkoutPath,
          title: project.name,
          lastOpenedAt: 0,
          pinned: false,
          archived: project.status === 'archived',
          status: project.status === 'archived' ? 'archived' : 'idle',
        };
        instanceRegistry.upsert(view);
        atlasWorkspaceStore.save(instanceRegistry.list().filter((item) => item.instanceId !== DEFAULT_INSTANCE_ID));
        projectHooks.publishRegisteredProjects?.();
      },
    },
    // 默认角色物化（项目模型字段）：项目登记后名下就有自己的角色，可直接派单。
    //   装配在 boot 之后（要 service.store 才能把角色发布进实体镜像）⇒ 用可变引用接上。
    materializeRoles: (projectId, roles) => projectHooks.materializeProjectRoles?.(projectId, roles),
  });
  // 编排链的**实例维度**接线（@since v3.3，task_206 / M2-09）：agent 的工作目录 =
  //   **实例注册表查到的 path**（不再由调用方自带 projectPath —— 该链路已退役）。
  //   与 cli-transport 的 `SpawnOptions.cwd` 同源 ⇒ `instance.path` 是唯一事实源
  //   （design §1.3.1.1 裁决 2：M2 把两条链路统一到 instance 维度）。
  //   why 放在组合根：注册表是**进程里唯一一份**（boot / 归档 / 容量守门共用），
  //   编排服务是单例且在路由 import 时就建好 ⇒ 只能在此后注入解析口。
  AgentOrchestrationService.getInstance().setInstancePathResolver(
    createInstanceRootResolver(instanceRegistry)
  );
  // 容量守门（@since v3.3，task_205 / M2-08）：会话事件超限时**滚动归档最老**到 `history/`。
  //   守门件放在这一层（组合根之外）—— 存储件拿到它，写入路径追加完事件就问一次「要不要搬走」。
  const sessionEventGuard = createSessionEventArchiver({
    db: db.getDatabase() as unknown as SqliteDatabaseLike,
    resolveInstanceRoot: createInstanceRootResolver(instanceRegistry),
    appender: createNodeArchiveAppender(),
  });
  // 归档读回件（task_1798406605886_1 · SPEC m4）：守门搬走的最老事件从 history/ 落回读面 ——
  //   与守门**同一份**实例根解析口（写在哪、就读哪，不另猜路径）。
  const sessionEventArchiveReader = createNodeSessionEventArchiveReader({
    resolveInstanceRoot: createInstanceRootResolver(instanceRegistry),
  });
  // 存储件 = service 侧 SQLite 的 owner（写口 + 读口；建表兜底在这一步跑）。
  // 开库是进程内单例（stratix-database），这里传同一个 dataDir —— 不会开第二个连接。
  // logger 穿线（task_1797552281228_25）：容量护栏归档行这类周期类目经降噪门窗口合并；
  // sink 保持 storage 既有缺省的 console.warn（门开时只合并命中模式的行，其余逐条照旧；
  // 门关时与不传 logger 的现状逐字一致）。归档本体照旧落 history/，降噪不动持久层。
  const baseStorage = await createServiceStorage({
    dataDir,
    sessionEventGuard,
    sessionEventArchive: sessionEventArchiveReader,
    logger: (line) => {
      if (logNoiseGate.observePeriodic(line)) console.warn(line);
    },
  });
  // 输出活动台账（@since task_1797857393388_25 · mission_1797857356161_36）——
  //   观测「运行中产出快照落库」⇒ 派单方读面能算出这条任务多久没产出（**输出冻结可见**）。
  //   why 挂在存储件的落库口：service 进程内**唯一**的任务快照落库写口 ——
  //   执行环（task-service 的 persistTask 依赖注入）/ goal 服务 / program 服务 / 评审服务 /
  //   路径授权服务五条写路径都经它（stratix-service.ts:596 + 本文件各落库接线）⇒ 观测点单一事实源。
  //   why 不动 app 层：本单的写范围只有 src/stratix-gateway/**（app 层判死口径一个字不动）。
  const outputActivity = createTaskOutputActivityLedger();
  const serviceStorage: ServiceStorage = {
    ...baseStorage,
    persistTask: (record: PersistedTaskRecord): void => {
      outputActivity.observe(record);
      baseStorage.persistTask(record);
    },
  };
  // 归档读回口（task_1798406605886_1）：MCP 会话读面（stratix_session_get）从存储件取「热表 + 归档落回」
  //   的事件流与归档报告 —— 与 REST / core 会话管理器同一个数据面（storage），公共端点与副驾端点同一把尺子。
  const sessionEventArchiveRead = {
    readSessionEvents: (sessionId: string, options: { readonly beforeSeq?: number; readonly limit: number }) =>
      serviceStorage.readSessionEvents(sessionId, options).map(toReadableSessionEventView),
    readSessionEventArchive: (sessionId: string) => serviceStorage.readSessionEventArchive(sessionId),
  };

  // ===== 启动 service（A4 / task_080）——**先 boot，后挂业务路由** =====
  // 顺序是本单的核心：业务路由挂上去的那一刻，MCP 的数据面就已经指向**本进程**的
  // core 运行时（A1 组合根 + A2 执行环 + A3 存储），此后 MCP 与 service 同进程见真状态
  //   （改造前 /mcp 挂在一个没人写过的 store 上 —— units 恒为 0）。
  // boot 失败即退出：半启动的 gateway（业务路由已挂但大脑没醒）比不启动更糟。
  //
  // 世界态快照（task_133）：missions + 角色名册落盘在 dataDir 下的 world-snapshot.json ——
  //   纯文本、可人工检查；坏档降级成空世界（不崩），进程照常服务。
  const snapshotPath = path.join(dataDir, 'world-snapshot.json');
  console.log('[service] boot start...');
  // 缺口账本（mission_1796653799589_22）：<dataDir>/gap-ledger.jsonl，只追加。
  // 必须先于 service 启动建好：core 的界面命令拒绝口在启动时就要拿到它；
  // MCP 拒绝口与副驾摘要（stratix_copilot_status）经 host.gapLedger 用的是同一个实例。
  const gapLedger = createNodeGapLedger({ dataDir });
  // 需求门账本（mission_1796617749310_16 R2）：<dataDir>/requirement-gates.jsonl，只追加。
  // 与缺口账本同一个 dataDir：service 的任务收尾（解析裁定）、MCP 的拆解登记 / 人工关单拦截 /
  // 副驾摘要（host.requirementGates）与关单守门端口用的都是这一个实例。
  const requirementGates = createNodeRequirementGateLedger({ dataDir });
  // 追加指令审计（steer S2b / mission_1796770596115_10）：<dataDir>/task-artifacts/<taskId>/steer.jsonl，只追加。
  // 与缺口账本同一个 dataDir、同一种姿势（只追加 + 写失败不抛）：任务受理一条追加指令时
  // 落一行 JSON（who / instruction / at / mode），事后可查"这条任务被人怎么改过"。
  // 端口经 boot options 穿进执行环（与 taskClaimCredentials 同一条穿线路径）。
  const taskSteerAudit = createNodeTaskSteerAudit({ dataDir });
  // 任务作用域凭据（SAC A3 · DESIGN §10）：<dataDir>/task-claim-credentials.json，**只存哈希**。
  // 落盘归 service 进程（它管 dataDir）。全进程只有这一个实例，三处共用：执行环在拉取式认领成功处
  // 签发（wave-a 评审 A3-1 的接线）、中央 scope guard 校验 `Authorization: Bearer st_…`（公共端点与
  // 副驾端点同一个实例）、收尾处吊销。
  // 登记表坏了（不是 JSON / 形状不对）⇒ 整份降级为空、所有作用域令牌判无效；这一条留痕用 console.warn
  // （与缺口账本同一口径）。
  const taskClaimCredentials = createNodeTaskClaimCredentialService({
    dataDir,
    logger: (line) => console.warn(line),
  });

  // ===== goal 爬山循环（SAC E15）=====
  // 副驾事件档案（SAC D11 ③ / E15）：<dataDir>/copilot-events.jsonl（上限 500 滚动）。
  // goal 四个 kind 的状态变化经 goalService.emitEvent 落这里；GET /api/copilot-events 读的是同一份。
  // why boot 之前建：goalService 的泵钩子要随 bootStratixService 的 options 穿进执行环
  //   （与 taskClaimCredentials 同一条穿线路径）。
  const copilotEventsArchive = createCopilotEventsArchive(dataDir);
  // 分级投递服务（task_1797343942365_15 · R3 返修）：三级升级链（一级规则自愈 / 二级升级副驾 /
  //   三级直报人类）的 service 层投递口 —— 归级规则表数据驱动，每级每次投递落台账
  //   （<dataDir>/escalation-chain-deliveries.jsonl），GET /api/escalation-chain/deliveries 读同一份。
  //   二级投递用**同一个** copilotEventsArchive 实例（不另起档案 —— 文件是真相，只有一份）；
  //   三级落点走既有落点面（escalations/human/，与 escalate_report 的落点同目录同形状）。
  //   why boot 之前建：读口路由与（后续的）进程内调用方都要拿到同一个实例。
  const escalationChain = createEscalationChainService({
    dataDir,
    copilotEvents: copilotEventsArchive,
    logger: (line) => console.warn(line),
  });
  // goal 服务（SAC E15）：store 用 worldStore 单例 —— bootStratixService 的 store 也是它
  //   （gateway 不传 options.store ⇒ boot.ts: `options.store ?? worldStore`），两处同一份世界态。
  //   落库与 task-service / review-service 同一张表、同一个 serviceStorage.persistTask。
  //   泵钩子经 boot options 进 task-service（门禁管线出结果 / 无裁决收场）与 review-service（裁决落定）。
  const goalService = createGoalService({
    manager: { store: worldStore },
    persistTask: (snapshot) => serviceStorage.persistTask(taskEventToRecord(snapshot)),
    dataDir,
    logger: (line) => console.log(line),
    emitEvent: (packet) => {
      void copilotEventsArchive.append(packet).catch((error: unknown) => {
        console.warn(`[copilot-events] 追加失败（事件丢弃不阻塞主流程）：${error instanceof Error ? error.message : String(error)}`);
      });
    },
  });

  // program 编组服务（SAC W4）：store 与 goal 服务同一个 worldStore 单例、同一份落库口；
  //   programs 表经 db 连接读写（迁移链已在 init 时把 schema 推到 v22），泵订阅叶子结局事件
  //   （completed / failed / cancelled）自动聚合推进 —— 与 goal 泵钩子并行的另一条订阅，互不抢记账
  //   （goal 推进改 task.goal，program 聚合改 programs 行，两边零交集）。
  const programService = createProgramService({
    manager: { store: worldStore },
    persistTask: (snapshot) => serviceStorage.persistTask(taskEventToRecord(snapshot)),
    db: db.getDatabase() as unknown as SqliteDatabaseLike,
    dataDir,
    logger: (line) => console.log(line),
  });

  // 调度策略（调度代码化 DESIGN §6）：<dataDir>/dispatch-policy.json 与审计账本 dispatch-policy-audit.jsonl。
  // 同样落盘归 service 进程；MCP 工具经 host.dispatchPolicy 端口读写，不直接开文件。
  // why boot 之前建（SAC W1）：扇出闸的生效上限读口（fanoutLimitsFor）要随 bootStratixService 的
  //   options 注进任务管理器 —— 闭包只在入队时调 get()，策略文件晚改不影响（与 copilotEventsArchive 同一条穿线路径）。
  const dispatchPolicy = createDispatchPolicyService({ dataDir });

  // 在制容量门的上限读口（@since task_1798217040044_35）：把调度策略快照的 missionWip 段
  //   读法**登记**给 core（wip-gate.ts 的模块级登记处，与收尾台账登记处同一条穿线路径）。
  // why 在这里：manager 的三个组合点（main-entry / stratix-service / mcp context）都在 boot 之前建
  //   （实证 gateway index.ts 全文无 createMissionManager 调用），登记一次三处同源；
  //   闭包只在 confirm 时调 get() —— 与 fanoutLimitsFor 同一纪律（策略文件晚改立刻生效）。
  setMissionWipLimitReader((instanceId) =>
    resolveMissionWipLimit(dispatchPolicy.get().policy, instanceId)
  );

  // 保留工作区回收的调度参数接线（@since task_1797613105450_7 · 回收停摆修复②）：
  //   boot.ts 早就有 retainedWorkspaceReclaim.honorExplicitRetain 选项，但组装根**从不传**
  //   ⇒ 那个开关在真机上是死代码（全仓只有 boot.ts 与它的测试引用它）。
  //   这里把配置面（显式入参 + 环境变量后备）翻译成 boot 参数块传下去。
  //   **缺省 = 解析结果 undefined ⇒ 一个键都不传** ⇒ boot 走既有缺省，行为与现状逐字一致。
  const retainedWorkspaceReclaim = resolveRetainedWorkspaceReclaimConfig({
    config: options.retainedWorkspaceReclaim,
    env: process.env,
    logger: (line) => console.log(line),
  });
  // 失联探测的调度参数接线（probe-dispatch，@since task_1797645439789_15）：
  //   缺省 = 解析结果 undefined ⇒ 一个键都不传 ⇒ boot 不起探测器，行为与现状逐字一致。
  const lostContactProbe = resolveLostContactProbeConfig({
    config: options.lostContactProbe,
    env: process.env,
    logger: (line) => console.log(line),
  });
  // 停机事故件的配置接线（@since task_1798511292814_76）：显式入参优先，环境变量后备，
  //   解析不出值 ⇒ 一个键都不传 ⇒ boot 走缺省（心跳 30 秒一拍 / 过期阈值 90 秒）。
  const shutdownIncident = resolveShutdownIncidentConfig({
    config: options.shutdownIncident,
    env: process.env,
    logger: (line) => console.log(line),
  });

  const booted = ((): BootedStratixService => {
    try {
      return bootStratixService({
        storage: serviceStorage,
        dataDir,
        // 执行环经它在认领成功处签发作用域令牌；下面两个 MCP host 拿的是同一个实例。
        taskClaimCredentials,
        // 扇出闸生效上限（SAC W1）：带 parent 的入队在 core 入队分支按调度策略复审 ——
        //   逐池覆盖读 A2 的策略文件（resolveFanoutLimits：fanout 段基线 → byPool 逐池 → 缺省 3 层 / 8 个）。
        fanoutLimitsFor: (poolHint) => resolveFanoutLimits(dispatchPolicy.get().policy, poolHint),
        // goal 爬山泵钩子（SAC E15）：门禁管线出结果 / 无裁决收场时推进一轮（裁决落定走 reviewService）。
        goalRounds: goalService.pumpHooks,
        // 追加指令审计口（steer S2b / mission_1796770596115_10）：受理一条追加指令时落一行审计。
        // 与 goal 泵钩子同一条穿线路径（boot options → 执行环 → task-service）。
        onTaskSteer: (entry) => taskSteerAudit.append(entry),
        // 墙钟延长审计口（steer 延时模式，@since task_1797841281754_3）：受理一次延长落一行审计 ——
        //   与路径补授权同一个文件、同一个写口（appendTaskTimeoutExtensionAudit，
        //   `kind: 'timeout_extension'` 区分两类授权行）。fire-and-forget：落盘失败不影响
        //   受理结果，只留一行 warn（与 steer 审计同一条口径）。
        onTaskTimeoutExtend: (entry) => {
          void appendTaskTimeoutExtensionAudit(dataDir, {
            taskId: entry.taskId,
            characterId: entry.characterId,
            who: entry.who,
            at: entry.at,
            old_deadline_at: entry.oldDeadlineAt,
            new_deadline_at: entry.newDeadlineAt,
            reason: entry.reason,
          }).catch((error: unknown) => {
            console.warn(
              `[task-timeout-extend] 审计落盘失败（${entry.taskId}）：` +
                `${error instanceof Error ? error.message : String(error)}`
            );
          });
        },
        db: db.getDatabase() as unknown as SqliteDatabaseLike,
        snapshotPath,
        // 日志口穿线（task_1797552281228_25）：启动对账缺口行这类周期类目经降噪门窗口
        // 合并；sink 保持 boot 既有缺省的 console.log（门关时与现状逐字一致）。
        // 只穿 boot options 的既有 logger 配置面 —— boot 装配语义不动。
        logger: (line) => {
          if (logNoiseGate.observePeriodic(line)) console.log(line);
        },
        instanceRegistry,
        // 项目注册表（@since task_1797345040499_19）：派单根按项目查检出路径 ——
        //   退役「派单根回落服务进程 cwd」旧机制 ⇒ 一个服务进程能同时管多个仓库。
        projectRegistry,
        // 界面命令拒绝口（mission_1796653799589_22 K3）：core 只上报结构化事实，映射成账本码在组合根。
        onCommandRejected: (rejection) => {
          gapLedger.record(gapRejectionOfCore(rejection));
        },
        requirementGates,
        // 关单守门（mission_1796617749310_16 R2）：core 的 completeMission 在相位守门之前先问它 ——
        //   挂了需求门且最近一次裁定不是 passed 的编组任务不能关单（任务完成 ≠ 门通过）。
        //   没登记门的编组任务放行，行为与此前完全一致。判定逻辑在同目录 stratix-service.ts 的
        //   createRequirementGateCompletionGuard（可脱离 gateway 启动单测），这里只把账本拼进来。
        missionCompletionGuard: createRequirementGateCompletionGuard(requirementGates),
        ...(options.serviceTransport ? { createTransport: options.serviceTransport } : {}),
        ...(options.copilotTransport ? { copilotTransport: options.copilotTransport } : {}),
        copilotMcpEndpoint: `http://127.0.0.1:${port}/mcp/copilot`,
        ...(options.copilotEnabled === false ? { copilotEnabled: false } : {}),
        // 保留工作区回收的调度参数（缺省 = 不传 ⇒ boot 走既有缺省，行为逐字不变）。
        ...(retainedWorkspaceReclaim ? { retainedWorkspaceReclaim } : {}),
        // 失联探测的调度参数（缺省 = 不传 ⇒ boot 不起探测器，行为逐字不变）。
        ...(lostContactProbe ? { lostContactProbe } : {}),
        // 停机事故件的调度参数（缺省 = 不传 ⇒ boot 走缺省：心跳 30 秒一拍 / 过期阈值 90 秒）。
        ...(shutdownIncident ? { shutdownIncident } : {}),
        // 会话结束残留必达（task_1797909300380_12）：升级链投递口穿进 boot ——
        //   用上面同一个 escalationChain 实例 ⇒ 清单/回执与既有升级面共用一份台账，
        //   GET /api/escalation-chain/deliveries 读口原样可查（不另造第二份真相）。
        lostSessionResidue: { deliver: (input) => escalationChain.deliver(input) },
      });
    } catch (error) {
      console.error('[service] boot failed:', error);
      if (mode === 'standalone') {
        process.exit(1);
      }
      throw error;
    }
  })();
  serviceBooted = true;
  const service = booted.service;

  // ===== 跨重启对账判死回执通道（task_1797404420493_35）=====
  // 缝 = restore 对账句柄（booted.restore.reconcile）：boot 不传 reconcileOptions ⇒
  //   生产自动跑（dataDir 与本组合根同一份）；NODE_ENV=test 返回 null ⇒ 跳过。
  // 职责只有「补回执 / 审计 / MCP 可见性」：终态裁决归既有 running 对账通道（boot.ts 的
  //   orphanReconcile），本通道只在行仍非终态的竞态窗口补落库，绝不改写既有终态。
  // why 在 .then 里跑：deaths 桶的名册行判死归既有通道，restore 对账先出报告 ⇒
  //   本通道读到的多已是终态行（如实标 terminal_before_channel，只留痕）。
  const reconcileDeathReceipts: ReconcileDeathReceipt[] = [];
  // 跨重启对账报告读口（task_1797418339990_4）：restore 对账结束后留最近一份有界内存快照，
  //   stratix_reconcile_report 工具的数据面（工具层零 fs —— 读的就是这份快照）。
  let reconcileReportSnapshot: ReconcileReportSnapshot | null = null;
  const readReconcileReportSnapshot = (): Promise<ReconcileReportSnapshot | null> =>
    Promise.resolve(reconcileReportSnapshot);
  const readReconcileDeathReceipts = (
    taskId?: string
  ): Promise<ReconcileDeathReceipt[] | null> =>
    Promise.resolve(
      taskId === undefined
        ? [...reconcileDeathReceipts]
        : reconcileDeathReceipts.filter((receipt) => receipt.task_id === taskId)
    );
  booted.restore.reconcile
    ?.then((report) => {
      // 快照在判死通道的空桶早退**之前**捕获（task_1797418339990_4）：rescue / orphan-only
      //   的对账（deaths 桶为空）同样要可查 —— 快照是最近一次对账的全景，不是判死的附属品。
      reconcileReportSnapshot = report ? captureReconcileReportSnapshot(report) : null;
      // 对账孤儿回收建议清单 → 既有 reclaim 执行链（task_1797421491856_15 · §6.3③）：
      //   孤儿-only 的对账（deaths 桶为空）也要走这条 ⇒ 排在下面的早退之前。
      //   no-throw 纪律：壳内失败只留日志，不挡判死通道、不挡服务启动。
      if (report && report.reclaimSuggestions.length > 0) {
        void feedReconcileSuggestions(report, {
          dataDir,
          db: db.getDatabase() as unknown as SqliteDatabaseLike,
          logger: (line) => console.log(line),
        }).catch((error) => {
          console.warn(
            `[service] 对账建议清单喂入失败（不影响服务启动）：${error instanceof Error ? error.message : String(error)}`
          );
        });
      }
      if (!report || report.plan.deaths.length === 0) return undefined;
      return reconcileTaskWorkspaceDeaths(
        db.getDatabase() as unknown as SqliteDatabaseLike,
        report,
        {
          dataDir,
          logger: (line) => console.log(line),
          // 账本投影跟写（本通道补落库时；投影失败不碰对账结果 —— 既有通道同款先例）。
          ...(serviceStorage.syncTaskProjection
            ? { syncTaskProjection: serviceStorage.syncTaskProjection }
            : {}),
        }
      ).then((result) => {
        // 有界内存快照（≤200 条）：MCP 工具层零 fs，回执读口走这份快照。
        for (const receipt of result.receipts) {
          reconcileDeathReceipts.push(receipt);
        }
        if (reconcileDeathReceipts.length > RECONCILE_DEATH_RECEIPT_LIMIT) {
          reconcileDeathReceipts.splice(0, reconcileDeathReceipts.length - RECONCILE_DEATH_RECEIPT_LIMIT);
        }
        if (result.receipts.length > 0) {
          console.log(
            `[service] 对账判死回执：${result.receipts.length} 条已留痕` +
              `（审计${result.auditAppended ? '已追加' : '未落盘'}）`
          );
        }
      });
    })
    .catch((error) => {
      console.warn(
        `[service] 对账判死回执通道失败（不影响服务启动）：${error instanceof Error ? error.message : String(error)}`
      );
    });
  // 项目登记变更后把「项目 → 实例清单」这条同步广播到世界态（别名层变了，世界态要跟上）。
  projectHooks.publishRegisteredProjects = (): void => {
    publishProjectInstances(service.store, instanceRegistry);
  };
  // 默认角色物化口（要 service.store —— 物化完把角色发布进该项目的实体镜像）。
  projectHooks.materializeProjectRoles = createProjectRoleMaterializer({
    db: db.getDatabase() as unknown as SqliteDatabaseLike,
    store: service.store,
    logger: (line) => console.log(line),
  });
  // 「把角色登记到指定副本」口（@since task_1798582816926_20 · 断点②）——
  //   `stratix_character_create` 的 `instance_id` 分支的落点：此前**没有任何合规入口**能造出
  //   归属某个项目名下的角色（默认角色只在项目登记带 default_roles 时才物化）⇒
  //   「注册项目 → 项目名下有角色 → 立刻能派单」闭环断在这里。
  //   走既有 roster 物化通道（落库 + 镜像发布）：幂等与容量守门都在那一份里，不自造写路径。
  const registerCharacterInInstance = createProjectCharacterMaterializer({
    db: db.getDatabase() as unknown as SqliteDatabaseLike,
    store: service.store,
    logger: (line) => console.log(line),
    // 副本存在性：**已注册项目 id** 或**实例清单里的既有实例 id**（两层都查得到才算存在 ——
    //   拼错的 id 不许凭空造出一个副本）。
    instanceExists: (instanceId) =>
      projectRegistry.list().some((project) => project.projectId === instanceId) ||
      instanceRegistry.get(instanceId) !== undefined,
  });
  // 旧 wsp 前缀迁移映射的一次性落地（@since task_1797345040499_19）：
  //   `wsp_sandbox`（默认沙盒）→ 项目 `stratix`，检出 = 进程 cwd 快照（即宿主自身的仓库）。
  //   幂等：已登记过就不动（补登记 / 改检出路径都不覆盖 —— 那是 update 的活）。
  //   why 在 boot 之后做：别名层同步要往世界态广播（service.store 这时才拿到）。
  if (!projectRegistry.get('stratix')) {
    const migrated = projectRegistry.register({
      projectId: 'stratix',
      name: 'Stratix 宿主',
      checkoutPath: nodeProcessCwd(),
    });
    if (migrated.ok) {
      console.log(`[project] 旧 wsp_sandbox 已迁移为项目 stratix（检出 ${migrated.project.checkoutPath}）`);
    } else {
      console.warn(`[project] 默认项目 stratix 迁移未完成：${migrated.error}`);
    }
  }
  const atlasInstances = createAtlasInstanceService({
    registry: instanceRegistry,
    store: service.store,
    inspectDirectory: inspectAtlasDirectory,
    createInstanceId: createAtlasInstanceId,
    persist: (views) => atlasWorkspaceStore.save(views),
  });
  console.log(
    `[service] boot ok（characters=${booted.restore.characters} units=${booted.restore.units} ` +
      `records=${booted.restore.records} runtime=${service.runtime.running ? 'running' : 'stopped'}）`
  );
  console.log(
    `[service] 世界态快照：missions=${booted.snapshot.missions} characters=${booted.snapshot.characters} ` +
      `units=${booted.snapshot.units} skipped=${booted.snapshot.skipped} path=${snapshotPath}`
  );

  // MCP server（docs/MCP-SPEC.md §4.4）：HTTP 端点挂在 /mcp，与 stdio 入口共享同一份注册表与 handler。
  // 数据面复用 **service 的那份** core store + core 总线（不新开状态通道）——
  //   A4 起两者同进程同实例：MCP 看到的就是 service 持有的世界态（不再 units 0）。
  //
  // 挂载位次是**硬约束**（task_118）：/mcp 必须排在全局 express.json() **之前** ——
  //   全局解析器若先解析，畸形 JSON 会在到达本路由之前抛错 → 跳过 /mcp 路由 →
  //   落到 app 级错误处理器 → 客户端收到裸 {"code":500}（违反 JSON-RPC 2.0 的 -32700）。
  //   MCP 路由自带解析器（transport/http.ts，1mb 上限）并自己把解析错误读成 JSON-RPC 帧。
  const atlasMcp: AtlasMcpHost | undefined = booted.atlas && booted.agentMoves && booted.jointDebug && booted.integrationPipeline && booted.copilot
    ? {
        projection: booted.atlas,
        dispatch: (input) => booted.copilot!.dispatch(input),
        dispatchStatus: (requestId) => booted.copilot!.status(requestId),
        moveAgent: (input) => booted.agentMoves!.move(input),
        startJointDebug: (input) => booted.jointDebug!.start(input),
        advanceJointDebug: (id) => booted.jointDebug!.advance(id),
        getJointDebug: (id) => booted.jointDebug!.get(id),
        listJointDebug: () => booted.jointDebug!.list(),
        runIntegration: (input) => booted.integrationPipeline!.run(input),
      }
    : undefined;
  const taskResults = decorateTaskResultServiceWithLinks(createNodeTaskResultService({
    db: db.getDatabase() as unknown as SqliteDatabaseLike,
    dataDir,
    store: service.store,
    copilot: booted.copilot,
    jointDebug: booted.jointDebug,
    evaluationLoops: booted.evalLoops,
  }), { dataDir });
  // 未裁决合同提问读口（@since task_1797841297758_5）：status 工具与结果信封共用的
  //   只读口 —— 按 taskId 自查 registry 定位工作区目录，实时读提问文件现场；
  //   读不炸（异常折叠成空数组 + warning），且绝不写盘（只读面不留痕）。
  //   公共端点与副驾端点**同一个实例** —— 同一把尺子（两个端点都放行了 stratix_task_status）。
  const pendingContractQuestions = createPendingContractQuestionReader({ dataDir });
  // task_209 R2：worker context 的生产水合口 ——「id 由调用方给、事实由服务端水合」。
  // 父 mission 读 service 进程那份 core store 的真实 MissionView；task 记录先读内存态、
  // 缺了再读 SQLite（与 jointDebug 的 getTask 同一口径）；兄弟结果信封复用同一个
  // TaskResultService。不新增 MCP 工具，不改 core，不接 LRA。
  const workerContextHydrator = createWorkerContextHydrator({
    getMission: (missionId) =>
      service.store.getState().missions.find((mission) => mission.id === missionId) ?? null,
    getTask: (taskId) => service.store.getState().tasks?.find((task) => task.id === taskId)
      ?? loadTaskById(db.getDatabase() as unknown as SqliteDatabaseLike, taskId),
    getTaskResult: (taskId) => taskResults.get(taskId),
  });
  /**
   * 受控停止端口（@since task_252）—— 外部 driver 停止在跑 / 待批准的角色任务的唯一入口。
   *
   * why 接的是**执行环**（app 层 task-service）：只有它握着那一轮的 AbortController 与
   *   transport 现场 ⇒ 才能真的把 CLI 进程树收掉（core 碰不到进程）。
   *   没接执行环的宿主（不该有）⇒ 不挂这个键 ⇒ 工具如实报 internal_error，绝不假停止。
   */
  const stopTask = service.taskService
    ? (taskId: string, reason: string) => service.taskService!.stopTask(taskId, reason)
    : undefined;
  /**
   * **执行体在场只读探针**端口（@since task_1798300589217_37 · mission_43 R2）——
   * 「这条任务此刻还有没有在跑的 worker 进程」（app 层 task-service 的权威语义那一份）。
   *
   * why 这条必须接（接线缺口 · mission_43 R2 实证）：`stratix_task_cancel` 的孤儿收尾路径
   *   （mcp/tools/orphan-settle.ts）靠它判「执行体确定没了」—— 探针缺席 ⇒ 事实恒「判不了」
   *   ⇒ 收尾整路不生效 ⇒ **执行环消失的 running 任务 cancel 永远拒 `task_not_cancellable`**
   *   （事故 task_1798292976774_8：任务既没执行体、也没管理出口 ⇒ 长期 running 僵尸）。
   *   编组级联（settleOrphanMountedTasks）用同一把尺子 ⇒ 公共端点与副驾端点同接。
   *
   * why 包一层 async：宿主端口的形状是 Promise（探针允许异步实现），app 层那份是同步读。
   */
  const taskExecutionSite = service.taskService?.taskExecutionSite
    ? (taskId: string) => Promise.resolve(service.taskService!.taskExecutionSite!(taskId))
    : undefined;
  /**
   * run 回执读口（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）——
   *   「受理结果未知时查原 run，不能新建一单碰运气」（AGENT-COMPAT §7.6）的**进程内**落点：
   *   app 层 task-service 的那本台账（taskId → 当前这一轮的受理事实：runId / firstRunId /
   *   受理-完成两态 / 观测到的 seq 跨度）。
   *
   * why 接**执行环**：受理 / 完成两态与 seq 跨度只有**握着 transport 事件流的那一份**说得准
   *   （受理那一刻就落库 ⇒ 任务在跑时也查得到原 run）。
   *   没接执行环的宿主（不该有）⇒ 这两个键都不挂 ⇒ 工具层如实回「没有回执」，行为逐字不变。
   * 跨重启的那份在持久层（task_run_receipts 表）—— 工具层按 taskId / 幂等键各有一条读口。
   */
  const runReceipt = service.taskService
    ? (taskId: string) => service.taskService!.runReceipt?.(taskId) ?? null
    : undefined;
  const runReceiptByIdempotencyKey = service.taskService
    ? (idempotencyKey: string) => service.taskService!.runReceiptByIdempotencyKey?.(idempotencyKey) ?? null
    : undefined;
  /** 挂到宿主上的 run 回执读口（没接执行环 ⇒ 两个键都不挂 ⇒ 行为逐字不变）。 */
  const runReceiptPorts = {
    ...(runReceipt ? { runReceipt } : {}),
    ...(runReceiptByIdempotencyKey ? { runReceiptByIdempotencyKey } : {}),
  };
  /**
   * 运行中追加指令端口（mission_1797008960193_18 S3 · mission_1797015750171_1 R2）——
   * 外部 driver 唯一的 steer 入口。
   *
   * why 接的是**执行环**（app 层 task-service）：追加要真的「中止当前轮再接一轮」，
   *   只有它握着 AbortController 与会话 id 台账做得成（core 只判相位、碰不到进程）。
   *   没接执行环的宿主（不该有）⇒ 不挂这个键 ⇒ 工具如实报 internal_error，绝不假追加。
   *   与 stopTask 同纪律（停 / 追加都只认执行环那一份语义）。
   */
  const steerTask = service.taskService
    ? (taskId: string, instruction: string, by: string) => service.taskService!.steerTask(taskId, instruction, by)
    : undefined;
  /**
   * 运行中延长墙钟口（steer 延时模式，@since task_1797841281754_3）—— `stratix_task_steer`
   * 第三分支（`timeout_ms`）的数据面。接的是**执行环**（app 层 task-service）：合同写、
   * 审计与在飞轮次续期都只有它做得成。没接执行环的宿主 ⇒ 不挂这个键 ⇒ 工具如实报
   * internal_error，绝不假装延长。与 steerTask 同纪律。
   */
  const extendTaskTimeout = service.taskService
    ? (taskId: string, timeoutMs: number, reason: string, by: string) =>
        service.taskService!.extendTaskTimeout(taskId, timeoutMs, reason, by)
    : undefined;
  /**
   * **跨副本**追加指令口（@since task_1798725039410_7 · SPEC R2 §2/§7）——
   * `stratix_task_steer` 给了 `instance_id` 时的那一条数据面。
   *
   * why 单独一个口（而不是给上面那个加第四个参数）：执行环按 **live store** 取任务 ——
   *   而 live store 一次只装一本副本的实体 ⇒ 别的副本的任务在里面不在（只在 app 层镜像桶里）。
   *   跨副本要按那一本副本取任务；执行现场（activeRuns）是进程级的 ⇒ 任务在跑就能追加。
   *   没接执行环 ⇒ 不挂这个键 ⇒ 工具结构化拒收（internal_error，写清缺口），绝不假受理。
   */
  const steerTaskInInstance = service.taskService
    ? (taskId: string, instruction: string, by: string, instanceId: ProjectInstanceId) =>
        service.taskService!.steerTask(taskId, instruction, by, instanceId)
    : undefined;
  /**
   * **跨副本**延长墙钟口（@since task_1798725039410_7）—— 同上（墙钟锚点也在那一本副本的任务行上）。
   * 只延不缩的口径不变（收的是增量）。
   */
  const extendTaskTimeoutInInstance = service.taskService
    ? (taskId: string, timeoutMs: number, reason: string, by: string, instanceId: ProjectInstanceId) =>
        service.taskService!.extendTaskTimeout(taskId, timeoutMs, reason, by, undefined, instanceId)
    : undefined;
  /**
   * steer 投递结局读口（task_1797364262794_1）—— `stratix_task_steer` 受理回执
   * `deliveryOutcome` 字段的数据面：delivered（续轮投递 CLI 真接了）/ queued（busy 被拒、
   * 进有界重投等待队列）/ bounced（窗口耗尽、指令退回受理表）。
   * why 接的是**执行环**（app 层 task-service）：投递结局由续轮投递现场落账（runSteerRound
   *   三档），只有握着受理登记与投递裁决的它说得准。没接执行环的宿主 ⇒ 不挂这个键 ⇒
   *   工具回执 deliveryOutcome 如实 null（可空字段，绝不造默认值）。与 steerTask 同纪律。
   */
  const steerDeliveryOutcome = service.taskService
    ? (taskId: string) => service.taskService!.steerDeliveryOutcome(taskId)
    : undefined;
  /**
   * 拉取式认领 / 续租口（SAC A1）—— 与 stopTask 同款：接的是**执行环**（app 层 task-service）。
   *   认领的读-判-写与同步落库、认领后准备隔离工作区、租约续期，都只有它做得成。
   *   没接执行环的宿主 ⇒ 不挂这两个键 ⇒ stratix_task_claim / stratix_task_heartbeat 如实报
   *   internal_error，绝不假装领到 / 续上。副驾端点一并挂上：副驾白名单不开这两件工具，
   *   挂上只是让两个端点的数据面保持同一份（将来开白名单不必再补接线）。
   */
  const taskService = service.taskService;
  /**
   * 限流熔断器的只读快照口（@since task_1797090875678_1）—— 派单**受理前**的熔断前置拒绝用。
   *
   * why 接的是**执行环**（app 层 task-service）：熔断器就在那儿（它握着 transport 的准入），
   *   `rateLimitSnapshot()` 是它唯一的只读投影 —— 同一份真相，不另造一份。
   *   没接执行环的宿主 ⇒ 不挂这个键 ⇒ 派单行为逐字不变。
   */
  const rateLimitSnapshot = taskService ? () => taskService.rateLimitSnapshot() : undefined;
  const pullClaims = taskService
    ? {
        claimPullTask: (request: Parameters<typeof taskService.claimPullTask>[0]) =>
          taskService.claimPullTask(request),
        heartbeatPullTask: (taskId: string) => taskService.heartbeatPullTask(taskId),
        // worker 协议（SAC B04）：显式 complete / fail / question —— 持有校验在 task-service 里。
        completePullTask: (request: Parameters<typeof taskService.completePullTask>[0]) =>
          taskService.completePullTask(request),
        failPullTask: (request: Parameters<typeof taskService.failPullTask>[0]) =>
          taskService.failPullTask(request),
        askPullTaskQuestion: (request: Parameters<typeof taskService.askPullTaskQuestion>[0]) =>
          taskService.askPullTaskQuestion(request),
      }
    : undefined;
  // 项目级上下文文件（mission_1796653799590_25）：<dataDir>/<instanceId>/context.md。
  // 落盘归 service 进程（它管 dataDir）；MCP 工具经 host.contextFile 端口读写，不直接开文件。
  const contextFile = createNodeContextFileStore({ dataDir });
  // 参考图校验口（mission_1796617749404_46 S1）：派单方给的参考图路径由它**派单前**验一遍
  // （只接受 dataDir 下 task-artifacts/ 与 textures/ 里的现存图片）。允许目录挂在 dataDir 上，
  // 所以只能由持有 dataDir 的组合根装配 —— MCP 工具层自己不开文件（零 fs import）。
  // 体积上限取自 mcp/tools/task.ts 的那一份（单一来源，值放实现处）。
  const taskReferenceFiles = createNodeTaskReferenceFileProbe({
    dataDir,
    maxFileBytes: MAX_REFERENCE_FILE_BYTES,
    maxTotalBytes: MAX_REFERENCE_FILES_TOTAL_BYTES,
  });
  // 调度配置的落盘件（调度代码化 A0）：<dataDir>/label-vocabulary.json 与 <dataDir>/capability-registry.json。
  // 与 contextFile 同款分工：落盘归 service 进程（它管 dataDir），stratix_label_define /
  // stratix_capability_get / stratix_worker_profile_set 经 host 端口读写，不直接开文件。
  // 公共 /mcp 与副驾 /mcp/copilot 两个 host 都挂（wave-a 评审 A0-3：副驾要能读改调度策略 / 词表 / 画像，
  // 这五件工具已进副驾白名单，见 mcp/copilot.ts）。
  const labelStore = createNodeLabelStore({ dataDir });
  const capabilityStore = createNodeCapabilityStore({ dataDir });
  // 词表的两个端口（wave-a 评审 A0-1 / A0-2 / INT-1；实现见 service/label-ports.ts）：
  //   labelValidator —— stratix_task_enqueue 的 kind / requires / excludes 不在受控词表 ⇒ unknown_label；
  //   countLabelReferences —— stratix_label_define 移除前真查「还有多少任务 / 画像在用」。
  // 两个 host 各挂一份闭包，读的是同一份词表文件 / 登记表 / 世界态（与 taskClaimCredentials 同一口径）。
  const labelValidator = createLabelValidator(labelStore);
  const countLabelReferences = createLabelReferenceCounter({ store: service.store, capabilityStore });
  // 自循环读口（mission_1796770596007_7 S2）：副驾摘要 needs_you 段的自循环一路经 host.evalLoops 读同一个服务实例（只读 list）。
  // 评审服务（SAC C08）：收下 stratix_review_submit 的结构化裁决（暂存进程内、有界），并订阅总线
  //   task.completed / task.failed —— kind=review 的评审任务收尾时读回裁决驱动被评审任务
  //   （approve ⇒ review_passed；request_changes ⇒ 返修；用尽 / 读不出 ⇒ 转副驾）。
  // store 与任务管理器同一份世界态（core/runtime 的 createTaskManager({ store }) 同源）；
  // 落库与 task-service 同一张表（快照 → 记录 → serviceStorage.persistTask）。
  // 只挂公共 /mcp：裁决是 worker 的出口，副驾白名单不开它（copilot host 不挂）。
  // goal 泵钩子（SAC E15）：裁决应用（approve / request_changes）与无裁决收场都推进 goal 一轮 ——
  //   与 task-service 的 goalRounds 同一个实例（推进不双记账：门禁绿只在裁决应用或无裁决收场之一推进）。
  const reviewService = createReviewService({
    manager: { store: service.store },
    persistTask: (snapshot) => serviceStorage.persistTask(taskEventToRecord(snapshot)),
    dataDir,
    logger: (line) => console.log(line),
    goalRounds: goalService.pumpHooks,
  });
  const taskPathAuthorization = createTaskPathAuthorizationService({
    dataDir,
    store: service.store,
    persistTask: (snapshot) => serviceStorage.persistTask(taskEventToRecord(snapshot)),
  });
  // 分支可用性探针（@since task_1797096446632_29）：派单受理前的**分支前置校验**。
  // why 判据要用执行环同一把尺子：任务工作区建在哪个仓库里，由执行环的 cwdProvider
  //   （活跃实例的项目根）决定 —— 这里问的是同一个解析口（booted.resolveDispatchRoot），
  //   免得「校验的是一个仓库、执行建在另一个仓库」。
  // why 探不出来就放行：探针失败（不是 git 仓库 / git 不在）时拒绝全部派单会把链路打死；
  //   工作区创建失败的**后果**由失败分类码 workspace_unavailable 兜住（任务 failed、
  //   编组任务不被连带取消）⇒ 放行是安全的。
  // 判据（R2 @since task_1797100435829_3）：**分支已存在 ⇒ 一律不可用**（探针的 available）——
  //   与创建行为（永远 `git worktree add -b <分支> <新路径>`）逐字一致；旧口径「有可复用工作区就放行」
  //   是虚构判据（真机事故 2026-12-13 02:1x：放行 ⇒ 创建相位秒败 ⇒ 任务落 failed）。
  const branchAvailability = async (input: {
    readonly branch: string;
    readonly characterId?: string;
  }): Promise<McpBranchAvailability> => {
    try {
      const probe = await probeBranchAvailability({
        sourceCwd: booted.resolveDispatchRoot(input.characterId),
        branch: input.branch,
        dataDir,
      });
      return {
        branch: probe.branch,
        // 判据单源在 app 层探针（分支已存在 ⇒ 一律不可用，与创建行为一致）。
        available: probe.available,
        exists: probe.exists,
        reusable: probe.reusable,
        occupiedByTaskId: probe.occupiedByTaskId,
        reason: probe.reason,
      };
    } catch (error) {
      console.warn(
        `[Stratix][gateway] 分支可用性探针失败（${input.branch}）：${error instanceof Error ? error.message : String(error)} —— 放行`
      );
      return {
        branch: input.branch,
        available: true,
        exists: false,
        reusable: false,
        occupiedByTaskId: null,
        reason: null,
      };
    }
  };
  // 交付血统探针（@since task_1797175679268_3）：未并回交付只读判定的生产实现 ——
  //   git merge-base --is-ancestor（超时 + 正结论缓存），cwd 问 booted.resolveDispatchRoot
  //   （与分支可用性探针同一个解析口：活跃实例的项目根，回落进程 cwd）。
  //   公共端点与副驾端点**同一个探针实例**（正结论缓存跨调用存活）；探针只读，
  //   探不出来（git 不在 / 基线不可达 / 超时）⇒ null ⇒ 判不了，不猜（needs_you 的
  //   task_results 源与 stratix_unmerged_deliveries 都按如实说明，不冒充「没有」）。
  const deliveryLineageDefault = createGitDeliveryLineageProbeNode({
    cwd: () => booted.resolveDispatchRoot(),
    logger: (message) => console.warn(`[Stratix][gateway] ${message} —— 判不了的按 unknown 如实报，不猜`),
  });
  // 交付血统探针（@since task_1797175679268_3）：未并回交付只读判定的生产实现 ——
  //   git merge-base --is-ancestor（超时 + 正结论缓存），cwd 问 booted.resolveDispatchRoot
  //   （与分支可用性探针同一个解析口：活跃实例的项目根，回落进程 cwd）。
  //   公共端点与副驾端点**同一个探针实例**（正结论缓存跨调用存活）；探针只读，
  //   探不出来（git 不在 / 基线不可达 / 超时）⇒ null ⇒ 判不了，不猜（needs_you 的
  //   task_results 源与 stratix_unmerged_deliveries 都按如实说明，不冒充「没有」）。
  //
  //   **逐条交付的仓根**（@since task_1798740693928_4）：血统事实问的是「这个提交在**它
  //   自己那条线**的基线上吗」—— world 交付的提交在 world 仓里，拿 server 仓问 merge-base
  //   ⇒ 判不出（探针返 null）⇒ 未并回清单里它既不算未并回也不算已并回，只进 unknown_count
  //   —— **看板为零的假闭环**（真机：World PR#12 已真实合并，两本副本里都没列它）。
  //   ⇒ 第三个入参 repoRoot 给的是**这条交付自己的仓根**（工作区登记条目的 sourceRoot）；
  //   给了就在那份检出里问，没给照缺省口径（活跃实例的项目根）。
  //   按仓根缓存探针实例（正结论缓存按仓根分桶 ⇒ 跨仓不串结论）。
  const deliveryLineageProbes = new Map<string, (head: string, base: string) => boolean | null>();
  const deliveryLineage = (
    headCommit: string,
    baseCommit: string,
    repoRoot?: string | null,
  ): boolean | null => {
    const root = typeof repoRoot === 'string' ? repoRoot.trim() : '';
    if (root.length === 0) return deliveryLineageDefault(headCommit, baseCommit);
    let probe = deliveryLineageProbes.get(root);
    if (!probe) {
      probe = createGitDeliveryLineageProbeNode({
        cwd: () => root,
        logger: (message) => console.warn(`[Stratix][gateway] ${message} —— 判不了的按 unknown 如实报，不猜`),
      });
      deliveryLineageProbes.set(root, probe);
    }
    return probe(headCommit, baseCommit);
  };
  // 续 WIP 触点探针（@since task_1797257833770_50）：派单受理前的「续 WIP 预检」生产实现 ——
  //   枚举同一 baseCommit 上本角色续用范围的未提交改动（登记处里目录还在的保留 worktree）与
  //   已提交未合并改动（同名分支视角），cwd 问 booted.resolveDispatchRoot（与分支探针
  //   同一个解析口），登记处读全局 dataDir；条目归属复用世界态 / SQLite 任务记录，不新增状态。
  //   公共端点与副驾端点**同一个探针实例**；探针只读（diff / ls-files / rev-parse），
  //   探不出来（git 不在 / 基点不可达 / 登记处读不到）⇒ available=false ⇒ 工具放行
  //   （后果由交付门禁 G2 兜住 —— 与分支探针同一纪律，不把派单链打死）。
  const wipTouchedFiles = createWipTouchedFilesProbeNode({
    repoCwd: () => booted.resolveDispatchRoot(),
    dataDir: () => dataDir,
    resolveTaskCharacterId: (taskId) =>
      service.store.getState().tasks?.find((task) => task.id === taskId)?.characterId
      ?? loadTaskById(db.getDatabase() as unknown as SqliteDatabaseLike, taskId)?.characterId,
    logger: (message) => console.warn(`[Stratix][gateway] ${message}`),
  });
  // 续 WIP 基点解析口（@since task_1797841741629_8）：派单带 continueFromTaskId 时，
  //   答「被续任务登记处里有没有一笔可当新任务基点的 WIP 快照提交」——
  //   事实源 = 工作区登记处（+ git 核对提交主题与可达性），不猜、不替派单方挑基点。
  //   cwd 问 booted.resolveDispatchRoot（与分支探针 / 触点探针同一个解析口）：
  //   新工作区就建在那儿 ⇒ WIP 提交必须在**那儿**解析得出，否则建不出工作区。
  //   公共端点与副驾端点**同一个实例**（只读口，无共享态）。
  const wipBase = createWipBaseResolverNode({
    repoCwd: () => booted.resolveDispatchRoot(),
    dataDir: () => dataDir,
    logger: (message) => console.warn(`[Stratix][gateway] ${message}`),
  });
  // 交付提交态守卫（@since task_1797555065214_35）：worker 报交付**之前**问一句
  //   「工作区的改动有没有落成提交」—— 工作区压着未提交改动、而 HEAD 仍停在登记基点
  //   ⇒ 拒绝收付并给「如何正确交付」的一行指引。
  //   实证 task_1797552253533_23（2026-12-18 08:17）：worker 的全部改动留在未提交工作区
  //   （delivery.json 里 headCommit == baseCommit），交付门照样跑完、任务落
  //   failed(verification_failed)（死因指向别的命令），血统检查随后失真。
  //   生产实现 = service/delivery-commit-gate.ts（git + 工作区登记处的只读探针）：
  //   判不了 / 零改动 / 有新提交 / 合同带 allowEmptyDelivery 豁免 ⇒ 一律放行（不猜、不打死链路）。
  // 附加可写仓的基线采集（@since task_1797886639168_12 · m4）：派单合同点名了
  //   `workspace.extra_rw_paths` 时当场采一份基线（HEAD + 当时已脏的路径）。
  //   why 派单时采：附加仓是共享检出（world 仓本来就挂着老脏文件）—— 交付时才知道的
  //   脏文件分不清是本单留下的还是别人的；只有派单时的快照能当归属的分界线。
  //   另一层：worker 把改动提交进附加仓时交付时工作树是干净的 ⇒ 不看提交面就一个字
  //   都看不见（交付失明）。公共端点与副驾端点**同一个实例**（只读口、无共享态）。
  const extraRepoBaseline = createExtraRepoBaselineNode({
    dataDir: () => dataDir,
    logger: (message) => console.warn(`[Stratix][gateway] ${message}`),
  });
  // 附加可写仓的改动审计（@since task_1797886639168_12 · m4）：交付时扫各附加仓的
  //   改动（提交面 + 脏污面），按合同声明判越界，结论落 `task-artifacts/<id>/extra-rw-audit.json`。
  //   附加仓清单读口 = 世界态里的活任务合同（`task.workspace.extraRwPaths`）——
  //   与 `deliveryCommitGate` 的豁免位读口同一份合同的同一处落点。
  const extraRepoAudit = createExtraRepoAuditNode({
    dataDir: () => dataDir,
    resolveExtraRwPaths: (taskId) =>
      service.store.getState().tasks?.find((task) => task.id === taskId)?.workspace?.extraRwPaths,
    logger: (message) => console.warn(`[Stratix][gateway] ${message}`),
  });
  const deliveryCommitGate = createDeliveryCommitGateNode({
    dataDir: () => dataDir,
    // 豁免位读口：世界态里的活任务合同（task.workspace.delivery.allowEmptyDelivery）——
    //   拿不到就回落登记条目自带的合同（同一份派单合同的两份落点）。
    resolveAllowEmptyDelivery: (taskId) =>
      service.store.getState().tasks?.find((task) => task.id === taskId)?.workspace?.delivery?.allowEmptyDelivery,
    logger: (message) => console.warn(`[Stratix][gateway] ${message}`),
  });
  // 交付并回口（@since task_1797332795253_52 · v1.64）：stratix_delivery_merge 的生产实现 ——
  //   git merge --no-ff（超时 15s + 现场只保留不清洗），cwd 问 booted.resolveDispatchRoot
  //   （与分支探针 / 血统探针同一个解析口：活跃实例的项目根）。
  //   回落根（@since task_1797783090699_42 · mission_1797782119156_51）：主根 detached 时合并
  //   改在开发检出里跑同一套 no-ff 合并流；没配（null）⇒ 既有 detached 拒收语义逐字不变。
  //   公共端点与副驾端点**同一个实例**（动作口无共享态 —— 串行化归 MCP 工具层的 promise 链）。
  const mergeDeliveryNode = createDeliveryMergeNode({
    cwd: () => booted.resolveDispatchRoot(),
    fallbackCwd: () => booted.resolveDeliveryMergeDevCheckout(),
    // docs 线检出（@since task_1798415991026_31）：文档线交付（分叉点在 docs/product-atlas 血统上）
    //   并回那条线而不是 master —— 检出路径按 docs-line-path 三梯解析（env STRATIX_DOCS_PATH →
    //   主仓兄弟目录 stratix-docs → 主仓下子目录），每次调用现探（不缓存，目录 / env 可在两次调用之间变）。
    //   解析不中 ⇒ null ⇒ 文档线交付不并回 master（幂等识别 / 明确拒收，见 delivery-merge-node 文件头 10）。
    docsCwd: () => resolveDocsLinePath({ repoRoots: [booted.resolveDispatchRoot()] }),
    // **world 线检出**（@since task_1798740693928_4）：按**这条交付登记的承接 instance**
    //   经项目注册表反推（instance → 项目 → 登记检出）—— 逐条交付逐条仓：
    //   world 交付并回 world 检出，绝不并回 server 集成根（真机症状：scene=/home/hotjp/Work/
    //   stratix-autopilot + 「分支不是可合并物」—— world 的分支引用在 server 仓里不存在）。
    //   判不出（实例未登记 / 检出不可用）⇒ null ⇒ world 线交付**结构化拒收**，不回退主根。
    worldCwdFor: (input) => {
      const instanceId = input.instanceId;
      if (typeof instanceId !== 'string' || instanceId.trim().length === 0) return null;
      const resolution = resolveTargetRepoOfInstance(projectRegistry, instanceId);
      return resolution.targetRepo === 'world' ? resolution.checkoutPath : null;
    },
    // **目标仓声明解析**（@since task_1798740693928_4）：登记事实优先（任务行上持久化的
    //   目标仓事实 = 承接 instance + 项目注册表）—— 显式 `target_repo` 声明没落任务记录
    //   （task-engine 的 TaskWorkspaceSpec 是禁改区），所以下游面能拿到的持久化事实只有 instance。
    //   入参里的显式声明（`input.targetRepo`）在落盘侧优先于本钩子（既有优先级不变）。
    declaredTargetRepo: (input) => {
      const instanceId = input.instanceId;
      if (typeof instanceId !== 'string' || instanceId.trim().length === 0) return null;
      return resolveTargetRepoOfInstance(projectRegistry, instanceId).targetRepo;
    },
    resolveBranchWorktree: async (input: { readonly branch: string }) => {
      const entries = await readTaskWorkspaceRegistry(dataDir);
      const hit = entries.find((entry) => entry.branch === input.branch && entry.state === 'active');
      return hit ? hit.directory : null;
    },
  });
  // 端口窄口：host.mergeDelivery 只要「给分支与基线 → 回执」，node 的 isMerged 读口不进 host
  //   （那是 stratix_unmerged_deliveries 既有探针的职责 —— 血统判定只有一份）。
  const mergeDelivery = (input: {
    readonly branch: string;
    readonly baseCommit: string;
    readonly headCommit?: string | null;
    readonly instanceId?: string | null;
    readonly targetRepo?: TargetRepo | null;
  }) =>
    mergeDeliveryNode.merge(input);
  // 交付**登记头 ↔ 分支 tip 一致性只读探针**（@since task_1798616313701_50）：stratix_delivery_merge
  //   的并回资格门在**动手之前**问一次「并回的是不是登记过的那份」—— 零副作用（只读 git 探针 +
  //   纯判定）；dry_run 预检与真合并**同一把尺子**（同一个 verdict）。公共端点与副驾端点同一个实例。
  const deliveryHeadTip = (input: {
    readonly branch: string;
    readonly baseCommit: string;
    readonly headCommit: string | null;
    readonly instanceId?: string | null;
  }) =>
    mergeDeliveryNode.checkHeadTip(input);
  // 发版部署口（@since task_1797332795253_52 · v1.64）：stratix_release_deploy 的生产实现 ——
  //   重启通道（读显式登记的 dev-processes.json，自己的 pid 永不杀）+ health.commit 预算核对。
  //   ownPid = 本网关进程；pid 登记文件走缺省口径（XDG state 目录，与 scripts/runtime-paths.mjs
  //   的 stateDir 同一份）。公共端点与副驾端点**同一个实例**。
  const releaseDeployNode = createReleaseDeployNode({
    ownPid: process.pid,
  });
  // 端口窄口：host.releaseDeploy 只要「给期望提交 → 回执」（actor / projectRoot 由工具层带）。
  const releaseDeploy = (input: { readonly expectedCommit?: string; readonly actor: string; readonly projectRoot: string }) =>
    releaseDeployNode.deploy(input);
  // 发版漂移只读探针（@since task_1797886721654_14）：stratix_release_drift 的数据面 ——
  //   运行中实例的提交（**与 health.commit 同源**：runtimeIdentity 这同一份）vs origin/master
  //   的落后合并清单。只读 git（rev-parse / merge-base --is-ancestor / log；绝不 fetch）、
  //   不重启、不改任何引用 —— 执行面仍是 stratix_release_deploy。
  //   公共端点与副驾端点**同一个实例**（同一把尺子）。
  const releaseDriftNode = createReleaseDriftNode({
    runtimeCommit: runtimeIdentity.commit,
    cwd: process.cwd(),
  });
  const releaseDrift = () => releaseDriftNode.drift();
  // 交付血统重评口（@since mission_1797347877314_48 · R3）：待复核态里「唯一未过检查点是交付血统」的
  //   编组任务，在读路径（stratix_mission_status）上重新问一遍血统 —— 已并回就受控关单。
  //   落点是 service 进程持有的 core mission manager（与 stratix_mission_complete 同一条相位机、
  //   同一道需求门、同一道血统门 —— 门禁不被绕过，只是同一道门跑两次）。
  //   公共端点与副驾端点**同一个实例**（副驾白名单里也有 stratix_mission_status —— 同一把尺子）。
  const missionLineageReevaluator = {
    reevaluateDeliveryLineage: (
      missionId: string,
      reevaluateOptions: { readonly trigger?: string }
    ) => service.mission.reevaluateDeliveryLineage(missionId, reevaluateOptions),
    // 收编转正口（@since task_1798573317412_3）：task-failed 连坐的墓碑，交付经 review_override 收编且
    //   合并提交图可达 ⇒ 同一个 core mission manager 受控推进 cancelled → pending → done。
    reevaluateCancelledAdoption: (
      missionId: string,
      reevaluateOptions: { readonly trigger?: string }
    ) => service.mission.reevaluateCancelledAdoption(missionId, reevaluateOptions),
  };
  // 聚合放行结算口（@since task_1797656063636_3）：decompose 拆出的**无角色任务的父单**，
  //   聚合门全绿（aggregation.allowed=true 且无挡门子单）时在读路径（stratix_mission_status）
  //   上受控推进 running → awaiting_review —— 落点与角色任务完成回报的自动收尾相同
  //   （core 的 settleMission：同一条相位机；对已在 awaiting_review 的编组任务幂等直返，
  //   所以「收口任务挂父单 id」的既有惯例不受影响，关单仍只认显式 stratix_mission_complete）。
  //   公共端点与副驾端点**同一个实例**（副驾白名单里也有 stratix_mission_status —— 同一把尺子）。
  const missionAggregateSettler = {
    settleMission: (missionId: string) => service.mission.settleMission(missionId),
  };
  // 服务端版本发现口（@since task_1797448002857_5 · Agent 兼容 P0-5）：world_snapshot 的
  //   server 段数据面 —— 外部 agent 不翻日志就能看清「哪个构建 / 何时起 / 几件工具」。
  //   事实源 = captureRuntimeIdentity（组合根已捕获一次，这里只投影）；指纹取
  //   STRATIX_BUILD_ID 注入优先、缺省 git commit。tool_count 惰性缓存一次注册表件数
  //   （件数是常量面，每次调用重建注册表纯属浪费 —— 热路径 O(1)）。
  //   公共端点与副驾端点挂同一个取值器（事实只有一份，两个 host 各持一份引用）。
  let mcpToolCountCache: number | null = null;
  const mcpServerIdentity = () => {
    // 件数口径与 /mcp 端点的实际注册表一致（DEFAULT + 管线三件 + 接入向导两件）—— serverIdentity 不许撒谎
    //   （世界快照的 server.tool_count 是外部 agent 的发现面）。
    if (mcpToolCountCache === null)
      mcpToolCountCache = buildToolRegistry([...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS, ...MISSION_ARCHIVE_MCP_TOOLS]).size;
    return {
      buildId: resolveBuildId(process.env, runtimeIdentity.commit),
      startedAt: runtimeIdentity.startedAt,
      toolCount: mcpToolCountCache,
    };
  };
  // 输出活动读口（@since task_1797857393388_25）：`stratix_task_status` 的 output_activity 段数据面 ——
  //   「这条任务最近一次被观测到还在产出」的时刻（没观测过 ⇒ null = 未知，不假装对过账）。
  //   公共端点与副驾端点**同一个实例**（同一把尺子）。
  const taskOutputActivity = (taskId: string) => outputActivity.read(taskId);
  const mcpHost = { ...createCoreMcpHost({
    store: service.store,
    taskResults,
    // 归档读回口（task_1798406605886_1）：公共端点与副驾端点同一把尺子。
    sessionEventArchive: sessionEventArchiveRead,
    // 未裁决合同提问读口（@since task_1797841297758_5）：公共端点与副驾端点同一个实例。
    pendingContractQuestions,
    // 输出活动读口（@since task_1797857393388_25）：公共端点与副驾端点同一个实例。
    taskOutputActivity,
    deliveryLineage,
    // 交付血统重评口（@since mission_1797347877314_48 · R3）：公共端点与副驾端点同一个实例。
    missionLineageReevaluator,
    // 聚合放行结算口（@since task_1797656063636_3）：公共端点与副驾端点同一个实例。
    missionAggregateSettler,
    drivers: booted.drivers,
    contextFile,
    // 参考图校验口（mission_1796617749404_46 S1）：公共端点与副驾端点同一把尺子。
    taskReferenceFiles,
    dispatchPolicy,
    // 副驾事件档案口（SAC W1）：入队口的扇出闸拦截经 host.copilotEvents 落同一份 jsonl（D11 管线）。
    copilotEvents: copilotEventsArchive,
    labelStore,
    capabilityStore,
    labelValidator,
    countLabelReferences,
    gapLedger,
    requirementGates,
    evalLoops: booted.evalLoops,
    // 自循环裁决口（v1.61 · `stratix_eval_confirm`）：与 HTTP 确认口同一个 service 实例 —— 判定只有一套。
    evalLoopDecisions: booted.evalLoops,
    // 作用域凭据端口（SAC A3）：中央 scope guard（mcp/scope-guard.ts）经它校验 Authorization 头里的 `st_…`。
    taskClaimCredentials,
    // 评审裁决口（SAC C08）：stratix_review_submit 的唯一落点（公共端点；副驾白名单不开它）。
    reviewService,
    // goal 爬山口（SAC E15）：三件 goal 工具（get / propose / advance）的落点。
    goalService,
    // program 编组口（SAC W4）：三件 program 工具（create / get / advance）的落点。
    programService,
    defaultDriver: DEFAULT_EXTERNAL_TASK_DRIVER,
    // 在档角色回查（mission_1796650494948_11 R2）：角色守门据此把「在档但被换出活跃副本」与「不存在」分开报。
    resolveCharacter: booted.resolveCharacter,
    // 残单收编口（task_1797086285215_18）：status / cancel 在世界态里找不到这条任务时，
    //   从账本把它收编进来（三口径对齐：list 看得见 ⇒ status / cancel / world_snapshot 也看得见）。
    adoptResidualTask: booted.adoptResidualTask,
    // 熔断快照读口（task_1797090875678_1）：派单受理前的熔断前置拒绝据此生效
    //   （通道冷却中 ⇒ 拒收 + retryAfterMs，零副作用）；没接执行环 ⇒ 不挂这个键。
    ...(rateLimitSnapshot ? { rateLimitSnapshot } : {}),
    // 分支可用性探针（@since task_1797096446632_29）：派单受理前的分支前置拒绝据此生效
    //   （指定分支已被占用 ⇒ 零副作用拒收）。公共端点与副驾端点同一把尺子。
    branchAvailability,
    // 续 WIP 触点探针（@since task_1797257833770_50）：派单受理前的续 WIP 预检据此生效
    //   （本角色续用范围的同 base 触点 − allowedPaths 差集非空 ⇒ 零副作用拒收）。公共端点与副驾端点同一把尺子。
    wipTouchedFiles,
    // 续 WIP 基点解析口（@since task_1797841741629_8）：派单带 continueFromTaskId 时
    //   据此把「登记处的 WIP 快照提交」当新任务基点。公共端点与副驾端点同一把尺子。
    wipBase,
    // 交付提交态守卫（@since task_1797555065214_35）：worker 报交付前的「有没有落成提交」前置
    //   （工作区压着未提交改动且没有新增 commit ⇒ 拒绝收付）。公共端点与副驾端点同一把尺子。
    deliveryCommitGate,
    // 附加可写仓的基线采集 + 改动审计（@since task_1797886639168_12 · m4）：
    //   公共端点与副驾端点同一把尺子（不挂 ⇒ 附加仓审计缺席，交付行为逐字不变）。
    extraRepoBaseline,
    extraRepoAudit,
    ...(stopTask ? { stopTask } : {}),
    // 执行体在场只读探针（mission_43 R2）：公共端点挂上 —— 「执行环消失的 running 任务」
    //   的 cancel 收尾靠它判「执行体确定没了」（探针缺席 ⇒ 永远拒 task_not_cancellable）。
    ...(taskExecutionSite ? { taskExecutionSite } : {}),
    // 运行中追加指令口（mission_1797008960193_18 S3 · mission_1797015750171_1 R2）：
    //   公共端点挂上 —— 外部 driver 从这里给在跑的任务追加一条指令。
    ...(steerTask ? { steerTask } : {}),
    // 运行中延长墙钟口（steer 延时模式，@since task_1797841281754_3）：公共端点挂上 ——
    //   外部 driver 从这里给在跑的任务续命（stratix_task_steer 第三分支的数据面）。
    ...(extendTaskTimeout ? { extendTaskTimeout } : {}),
    // steer 投递结局读口（task_1797364262794_1）：与 steerTask 同接执行环 —— 回执
    //   deliveryOutcome 字段的数据面；没接执行环的宿主不挂这个键 ⇒ 回执如实 null。
    ...(steerDeliveryOutcome ? { steerDeliveryOutcome } : {}),
    // 跨重启对账报告读口（task_1797418339990_4）：stratix_reconcile_report 的数据面 ——
    //   公共端点挂上（restore 对账跑完 ⇒ 最近一次报告的四桶全景从这里可查）。
    taskReconcileReport: readReconcileReportSnapshot,
    // 调度泵快照读口（@since task_1797849834803_21）：stratix_queue_status 的池容量段数据面 ——
    //   公共端点挂上（泵没接 / 没跑过一拍 ⇒ 回 null，读口如实投影，不编 0/0）。
    dispatchPumpSnapshot: () => booted.service.dispatchPump?.snapshot() ?? null,
    // 跨重启对账判死回执读口（task_1797404420493_35）：stratix_task_status 的
    //   reconcile_death 字段数据面 —— 公共端点挂上（外部 driver 从这里看到谁被判死、
    //   为何、走的哪条既有通道）。
    taskReconcileDeaths: readReconcileDeathReceipts,
    // 编排原语两件执行面（task_1797332795253_52 · v1.64）：stratix_delivery_merge /
    //   stratix_release_deploy 的落点 —— 公共端点与副驾端点同一个实例（编排循环在副驾端点
    //   走收尾三步；公共端点留同一把尺子给外部 driver）。
    mergeDelivery,
    releaseDeploy,
    // 发版漂移只读口（@since task_1797886721654_14）：公共端点挂上（外部 driver 从这里看
    //   实例落后主线几个合并 —— 漂移可观测，不自动重启）。
    releaseDrift,
    authorizeTaskPaths: (input) => taskPathAuthorization.authorize(input),
    ...(pullClaims ? pullClaims : {}),
    ...(atlasMcp ? { atlas: atlasMcp } : {}),
    // 项目注册表（@since task_1797345040499_19）：项目域四件工具的落点。
    //   公共端点与副驾端点**同一个实例** —— 同一把尺子（副驾要能纳管新仓库）。
    projectRegistry,
    // 「把角色登记到指定副本」口（@since task_1798582816926_20 · 断点②）：
    //   `stratix_character_create` 的 instance_id 分支的落点（走既有 roster 物化通道）。
    //   公共端点与副驾端点**同一个实例** —— 同一把尺子。
    ...{ registerCharacterInInstance },
    // 有序管线口（@since task_1798220727984_47）：三件管线工具（create / query / advance）的落点
    //   —— 窄口直指 mission manager（判据单源在 core，MCP 层只做形状翻译）。
    // 服务端版本发现口（@since task_1797448002857_5）：公共端点与副驾端点同一个取值器。
    serverIdentity: mcpServerIdentity,
  }),
  // 有序管线口（@since task_1798220727984_47）：三件管线工具（create / query / advance）的落点
  //   —— 窄口直指 mission manager（判据单源在 core，MCP 层只做形状翻译）。走展开注而不是
  //   CoreMcpHostOptions：context.ts 不在本单合同内（options 形状改不了），McpHost 可选键
  //   展开等价（缺省宿主不挂这个键 ⇒ 工具如实报 internal_error 的口径不变）。
  ...{ missionPipelines: service.mission },
  // 登记头 ↔ 分支 tip 一致性只读探针（@since task_1798616313701_50）：走展开注而不是
  //   CoreMcpHostOptions（context.ts 不在本单合同内）—— McpHost 可选键展开等价（缺省宿主不挂这个键
  //   ⇒ 工具层如实报「判不了」且不阻断的口径不变）。
  ...{ deliveryHeadTip },
  // 跨副本追加指令口 / 跨副本延墙钟口（@since task_1798725039410_7 · SPEC R2）：走展开注而不是
  //   CoreMcpHostOptions（context.ts 不在本单合同内）—— McpHost 可选键展开等价（缺省宿主不挂
  //   这两个键 ⇒ 工具层如实报「本进程没有跨副本执行环」，不假装受理）。
  ...(steerTaskInInstance ? { steerTaskInInstance } : {}),
  ...(extendTaskTimeoutInInstance ? { extendTaskTimeoutInInstance } : {}),
  ...runReceiptPorts };
  const processTree = createProcessTree({
    dataDir,
    host: mcpHost,
    workerFact: (taskId) => taskService?.taskWorkspaceActivityFacts?.(taskId) ?? null,
    drain: () => booted.service.dispatchPump?.stop(),
    requestExit: (signal) => {
      setTimeout(() => {
        if (signal === 'SIGKILL') {
          try { process.kill(-process.pid, signal); return; } catch { /* fall back to this process */ }
        }
        process.kill(process.pid, signal);
      }, 20);
    },
    reclaim: retainedWorkspaceReclaim,
  });
  const copilotMcpHost = { ...createCoreMcpHost({
    store: service.store,
    taskResults,
    // 归档读回口（task_1798406605886_1）：副驾端点与公共端点同一把尺子。
    sessionEventArchive: sessionEventArchiveRead,
    // 同一个读口实例（@since task_1797841297758_5）：副驾端点 stratix_task_status 与公共端点同一把尺子。
    pendingContractQuestions,
    // 同一个读口实例（@since task_1797857393388_25）：副驾端点的 output_activity 段与公共端点同一把尺子。
    taskOutputActivity,
    // 同一个探针实例（@since task_1797175679268_3）：正结论缓存跨两个端点存活。
    deliveryLineage,
    // 交付血统重评口（@since mission_1797347877314_48 · R3）：副驾端点与公共端点同一个实例。
    missionLineageReevaluator,
    // 聚合放行结算口（@since task_1797656063636_3）：副驾端点与公共端点同一个实例。
    missionAggregateSettler,
    drivers: booted.drivers,
    gapLedger,
    requirementGates,
    evalLoops: booted.evalLoops,
    // 自循环裁决口（v1.61 · `stratix_eval_confirm`）：与 HTTP 确认口同一个 service 实例 —— 判定只有一套。
    evalLoopDecisions: booted.evalLoops,
    // 参考图校验口（mission_1796617749404_46 S1）：副驾端点与公共端点同一把尺子
    //   （副驾白名单里也有 stratix_task_assign —— 没有这个口，派单方在副驾端点给参考图会被
    //   误拒成「当前宿主不支持」，而宿主其实支持）。
    taskReferenceFiles,
    // 调度策略 / 词表 / 能力登记表（wave-a 评审 A0-3）：副驾端点与公共端点读的是同一批文件、同一把尺子。
    dispatchPolicy,
    // 副驾事件档案口（SAC W1）：副驾入队撞扇出闸同样经 host.copilotEvents 落同一份 jsonl。
    copilotEvents: copilotEventsArchive,
    labelStore,
    capabilityStore,
    labelValidator,
    countLabelReferences,
    // 作用域凭据端口（SAC A3）：副驾端点与公共端点同一份登记表、同一把尺子。
    taskClaimCredentials,
    // goal 爬山口（SAC E15）：三件 goal 工具全开在副驾白名单（propose 只提案不采纳 —— 采纳权在状态机），
    //   副驾端点与公共端点用同一个服务实例。
    goalService,
    // program 编组口（SAC W4）：三件 program 工具全开在副驾白名单（挂叶子 attachTask 是服务面），
    //   副驾端点与公共端点用同一个服务实例。
    programService,
    defaultDriver: DEFAULT_TASK_DRIVER,
    // 在档角色回查（mission_1796650494948_11 R2）：副驾端点与公共端点同一把尺子。
    resolveCharacter: booted.resolveCharacter,
    // 残单收编口（task_1797086285215_18）：副驾端点与公共端点同一把尺子（副驾白名单里也有
    //   stratix_task_status / stratix_task_cancel —— 不挂这个键 ⇒ 副驾端点仍会撞 task_not_found）。
    adoptResidualTask: booted.adoptResidualTask,
    // 熔断快照读口（task_1797090875678_1）：副驾端点与公共端点同一把尺子（副驾白名单里也有
    //   stratix_task_assign —— 不挂这个键 ⇒ 副驾端点的派单照样受理一条注定秒失败的单）。
    ...(rateLimitSnapshot ? { rateLimitSnapshot } : {}),
    // 分支可用性探针（@since task_1797096446632_29）：派单受理前的分支前置拒绝据此生效
    //   （指定分支已被占用 ⇒ 零副作用拒收）。公共端点与副驾端点同一把尺子。
    branchAvailability,
    // 续 WIP 触点探针（@since task_1797257833770_50）：副驾端点与公共端点同一把尺子
    //   （副驾白名单里也有 stratix_task_assign —— 不挂这个键 ⇒ 副驾端点的续 WIP 预检缺席）。
    wipTouchedFiles,
    // 续 WIP 基点解析口（@since task_1797841741629_8）：副驾端点与公共端点同一把尺子
    //   （不挂这个键 ⇒ 副驾端点派不了续 WIP 单：continueFromTaskId 会被拒收并指路）。
    wipBase,
    // 交付提交态守卫（@since task_1797555065214_35）：副驾端点与公共端点同一把尺子
    //   （不挂这个键 ⇒ 副驾端点的交付前置缺席，交付行为逐字不变）。
    deliveryCommitGate,
    // 附加可写仓的基线采集 + 改动审计（@since task_1797886639168_12 · m4）：
    //   公共端点与副驾端点同一把尺子（不挂 ⇒ 附加仓审计缺席，交付行为逐字不变）。
    extraRepoBaseline,
    extraRepoAudit,
    ...(stopTask ? { stopTask } : {}),
    // 执行体在场只读探针（mission_43 R2）：副驾端点一并挂上（与 stopTask 同款）——
    //   公共端点与副驾端点同一把尺子（判据只有引擎那一份）。
    ...(taskExecutionSite ? { taskExecutionSite } : {}),
    // 运行中追加指令口（mission_1797008960193_18 S3 · mission_1797015750171_1 R2）：
    //   副驾端点一并挂上（与 stopTask 同款）—— 数据面保持同一份，将来开白名单不必再补接线。
    ...(steerTask ? { steerTask } : {}),
    // 运行中延长墙钟口（steer 延时模式，@since task_1797841281754_3）：副驾端点一并挂上
    //   （与 steerTask 同款）—— 数据面保持同一份，将来开白名单不必再补接线。
    ...(extendTaskTimeout ? { extendTaskTimeout } : {}),
    // steer 投递结局读口（task_1797364262794_1）：与 steerTask 同接执行环 —— 回执
    //   deliveryOutcome 字段的数据面；没接执行环的宿主不挂这个键 ⇒ 回执如实 null。
    ...(steerDeliveryOutcome ? { steerDeliveryOutcome } : {}),
    // 跨重启对账报告读口（task_1797418339990_4）：副驾端点一并挂上（与 taskReconcileDeaths
    //   同款纪律）—— 数据面保持同一份快照，副驾白名单里的 stratix_reconcile_report 直接可见。
    taskReconcileReport: readReconcileReportSnapshot,
    // 调度泵快照读口（@since task_1797849834803_21）：副驾端点一并挂上（公共端点同一把尺子）——
    //   泵没接 / 没跑过一拍 ⇒ 回 null，读口如实投影。
    dispatchPumpSnapshot: () => booted.service.dispatchPump?.snapshot() ?? null,
    // 跨重启对账判死回执读口（task_1797404420493_35）：副驾端点一并挂上（与 stopTask 同款
    //   纪律）—— 数据面保持同一份，副驾白名单里的 stratix_task_status 直接可见。
    taskReconcileDeaths: readReconcileDeathReceipts,
    // 编排原语两件执行面（task_1797332795253_52 · v1.64）：与公共端点同一个实例 ——
    //   副驾白名单里这四件编排工具已开，收尾三步（并回 → 发版 → 升级上报）在副驾端点走。
    mergeDelivery,
    releaseDeploy,
    // 发版漂移只读口（@since task_1797886721654_14）：副驾端点一并挂上（公共端点同一把尺子）——
    //   数据面保持同一份探针；副驾白名单未开这件工具，端口先挂着（将来开白名单不必再补接线）。
    releaseDrift,
    // 服务端版本发现口（@since task_1797448002857_5）：副驾端点的 world_snapshot 同样可查
    //   版本面 —— 副驾白名单里也有 world_snapshot（ATLAS_COPILOT_MCP_TOOL_NAMES 第一条）。
    serverIdentity: mcpServerIdentity,
    authorizeTaskPaths: (input) => taskPathAuthorization.authorize(input),
    ...(pullClaims ? pullClaims : {}),
    ...(atlasMcp ? { atlas: atlasMcp } : {}),
    // 项目注册表（@since task_1797345040499_19）：副驾端点与公共端点同一个实例 ——
    //   副驾要能纳管新仓库（register）、查清单（list）、改配置（update）、收起项目（archive）。
    projectRegistry,
    // 「把角色登记到指定副本」口（@since task_1798582816926_20 · 断点②）：副驾端点与公共端点
    //   同一个实例 —— 同一把尺子。
    ...{ registerCharacterInInstance },
  // 登记头 ↔ 分支 tip 一致性只读探针（@since task_1798616313701_50）：副驾端点与公共端点**同一把尺子**
  //   （同一个探针实例，dry_run 预检与真合并同尺）。
  ...{ deliveryHeadTip },
  // 跨副本追加指令口 / 跨副本延墙钟口（@since task_1798725039410_7 · SPEC R2）：与公共端点
  //   同一个实例（同一把尺子）—— 走展开注（context.ts 不在本单合同内）。
  ...(steerTaskInInstance ? { steerTaskInInstance } : {}),
  ...(extendTaskTimeoutInInstance ? { extendTaskTimeoutInInstance } : {}),
  }), ...runReceiptPorts };
  // /mcp 端点鉴权（A34，可选 Bearer token）：显式入参优先，环境变量 STRATIX_MCP_TOKEN 后备
  //   （systemd 凭据导入的环境同样生效 —— 凭据只走环境，不落配置文件明文）。
  //   未配置 = 不装门（两个端点行为与此前逐字一致）；配置了 = /mcp 与 /mcp/copilot 同一把尺。
  const mcpAuth: McpAuthConfig | null = resolveMcpAuthConfig({
    explicitToken: options.mcpAuthToken,
    explicitAllowLoopback: options.mcpAuthAllowLoopback,
    explicitExemptMethods: options.mcpAuthExemptMethods,
    env: process.env,
  });
  const mcpRouterOptions = mcpAuth ? { auth: mcpAuth } : {};
  // 根端点清单里的 auth 字段回填（**实际配置**的结果，不是配置意图）。
  mcpAuthConfigured = mcpAuth !== null;
  app.use('/mcp/copilot', createMcpHttpRouter(createAtlasCopilotMcpServer(copilotMcpHost, {
    observe: (event) => booted.copilotSession?.recordMcpCall(event),
  }), mcpRouterOptions));
  // /mcp 端点注册表自装（@since task_1798220727984_47）：server.ts 不在本单合同内 ⇒
  //   createDefaultMcpServer（只装 DEFAULT 清单）换 createMcpServer + 显式注册表
  //   （DEFAULT + 管线三件）。行为等价：createDefaultMcpServer 本就是这两行的封装。
  //   why 单行字面量（R2 · task_1798224451212_60）：REST 面契约测试
  //   （tests/contract/rest-face.test.ts）用静态正则读挂载字面量 `app.use('…')`，
  //   折行会让 /mcp 从「挂载面」里静默消失（全量 jest 实证红）。
  //   v3 信封（@since task_1798458602204_9 · S3 T1 组 1）：作用域 = 只包 18 件域工具 ——
  //   域工具回执带具名主键 + state（§2.0「写返回体」），旧 87 件的 {ok, data|error} 字节不动（金丝雀并存）。
  app.use('/mcp', createMcpHttpRouter(createMcpServer({ host: mcpHost, registry: buildToolRegistry([...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS, ...EXECUTOR_ONBOARD_MCP_TOOLS, ...MISSION_ARCHIVE_MCP_TOOLS]), v3Envelope: true, v3EnvelopeScope: 'domain' }), mcpRouterOptions));

  // 挂起超时自动恢复的墙钟挂点（S3 T4 · task_1798476695694_22）：每 30s 一拍问
  //   missionLifecycle.sweepHaltTimeouts —— haltPolicy.maxWaitSec 到点的 halted 编组按
  //   策略（仅 onTimeout:'resume' 裁决，其余保守等待）走与 stratix_mission resume 同一条
  //   写面（级联解冻 + 恢复检查点）。裁决纯函数在 @stratix-rts/task-engine，写面在
  //   mcp/hold-writer，这里只供墙钟。lifecycle 缺席（无库降级宿主）⇒ 整拍跳过；
  //   单拍抛错只记日志（下一拍重试，不吊死进程）。不吊住进程退出（boot 周期面同款
  //   纪律 unref）；关停在 shutdown 里 clearInterval。
  const haltTimeoutSweepTimer = setInterval(() => {
    try {
      const resumed = mcpHost.missionLifecycle?.sweepHaltTimeouts(Date.now()) ?? [];
      if (resumed.length > 0) console.log(`[mission-halt] 挂起超时自动恢复：${resumed.join(', ')}`);
    } catch (error) {
      console.error('[mission-halt] 挂起超时扫描拍失败（下一拍重试）：', error);
    }
  }, 30_000);
  haltTimeoutSweepTimer.unref?.();

  // 注册路由
  // （全局 body 解析器挂在 /mcp 之后：MCP 自己解析，其余路由仍吃这一份 5mb 解析器）
  app.use(expressJson({ limit: '5mb' }));
  app.use('/api/work', createWorkRoutes(mcpHost));
  app.use('/api/operator', processTree.router);
  app.use('/api/stratix/agent', agentRoutes);
  app.use('/api/stratix/config/agent', agentRoutes);
  app.use('/api/agent', agentTaskRoutes);
  app.use('/api/stratix/command', commandRoutes);
  app.use('/api/stratix/config/template', templateRoutes);
  app.use('/api/stratix/texture', textureRoutes);
  app.use('/api/stratix/openclaw', openclawRoutes);
  app.use('/api/tasks', createTaskResultRoutes(taskResults, booted.evalLoops, workerContextHydrator));
  // 限流熔断的只读读口（@since task_264）：把熔断器当前状态摊平成 JSON。
  //   taskService 未附着 ⇒ 挂一个恒回 503「服务未接」的实例（如实说没接，不冒充空列表）。
  app.use('/api/rate-limit', createRateLimitRoutes({ taskService: service.taskService }));
  // 「需要你」收件箱的只读读口（task_1796779191256_3）：界面经 HTTP 读到与副驾 needs_you 段同一份拼装。
  //   mcpHost 在结构上就是 NeedsYouReadHost（getWorldState / requirementGates / evalLoops 三个只读口）。
  app.use('/api/needs-you', createNeedsYouRoutes({ host: mcpHost }));
  // 副驾事件档案的只读读口（SAC D11 ③ / E15）：与 <dataDir>/copilot-events.jsonl 同一份事件流
  //   （五路「叫副驾」的出口 + goal 爬山的四个状态变化）。
  app.use('/api/copilot-events', createCopilotEventsRoutes({ archive: copilotEventsArchive }));
  // 分级投递台账的只读读口（task_1797343942365_15 · R3）：与
  //   <dataDir>/escalation-chain-deliveries.jsonl 同一份投递台账（三级升级链每级每次投递可查）。
  app.use('/api/escalation-chain', createEscalationChainRoutes({ service: escalationChain }));
  // task_211_01：一句话建队 —— 草稿团队计划的生成与读回。上下文读本进程的两份真相：
  //   characters/units 来自 service 持有的 core store；活跃 driver 来自 booted.drivers 注册表
  //   （未显式接管时即内置副驾 ui-copilot —— 它是真实确认者，不是 null）。生成零 dispatch。
  const teamPlans = createTeamPlanService({
    resolveContext: (instanceId) => ({
      characters: service.store.getState().characters,
      units: service.store.getState().units,
      activeDriver: booted.drivers.get(instanceId).driver ?? null,
    }),
  });
  const teamPlanExecution = createTeamPlanExecutionService({
    plans: teamPlans,
    missions: service.mission,
    tasks: service.task,
    taskService: service.taskService,
    evaluations: booted.evalLoops,
    getState: () => service.store.getState(),
    getActiveDriver: (instanceId) => booted.drivers.get(instanceId).driver ?? null,
  });
  app.use('/api/team-plans', createTeamPlanRoutes(teamPlans, teamPlanExecution));
  // task_1797440650507_23（M2 · 一句话建队最小闭环）：意图匹配 → 团队预览（生成零写）
  //   → 显式确认才按 plannedCommands 逐字执行真实写面（character.create ×4 + mission.create）。
  //   名册/driver 读法与 team-plans 同源（core store + booted.drivers 注册表）。
  const teamPreviews = createTeamPreviewService({
    characters: { createCharacter: (input) => service.character.createCharacter(input) },
    missions: {
      createMission: (input) => {
        const mission = service.mission.createMission(input);
        return mission ? { id: mission.id } : null;
      },
      // G3 确认链补开工步（task_1797530690518_1）：确认建队后编组任务立即接单开工 ——
      //   开工语义单源 core MissionManager.decideMission（decide+start 原子串；超预算停 confirmed）。
      decideMission: (missionId, decision) => {
        const decided = service.mission.decideMission(missionId, decision);
        return decided ? { id: decided.id, phase: decided.phase } : null;
      },
    },
    getContext: (instanceId) => ({
      characters: service.store.getState().characters,
      activeDriver: booted.drivers.get(instanceId).driver ?? null,
    }),
  });
  app.use('/api/team-previews', createTeamPreviewRoutes(teamPreviews));
  // task_1797684978433_28（R4）：护栏合同的**读回口** —— 从世界态（core store 的 missions）
  //   里把随一句话建队落下的那份护栏合同（在制品上限 / 验收命令 / 写范围）读回结构化形状。
  //   预览只在网关进程内存里活着；合同落在编组任务的 brief 里 ⇒ 重启后照样读得到。
  app.use('/api/team-guardrails', createTeamGuardrailRoutes({
    getMissions: () => service.store.getState().missions,
  }));
  app.use('/api/drivers', createDriverRoutes(booted.drivers));
  if (booted.backendPreferences && booted.copilotModel) {
    app.use('/api/preferences', createPreferencesRoutes({
      preferences: booted.backendPreferences,
      model: booted.copilotModel,
      // 终态任务计数口（task_212_01 → task_281）：**任务库（持久层）**里已到终态的条数 ——
      //   completed / failed / cancelled 三态合计（终态口径与 core/task 的任务状态机一致）。
      //   task_281：数的是持久层任务库，不是世界态内存集合 —— 后者重启后清零，
      //   会把老用户数成新用户（真机事故：重启后 historyTasks 从 100 掉到 0）。
      //   读不到 / 读抛错 ⇒ 计数口回 null ⇒ 路由回 null（不编 0）。
      countTerminalTasks: async (): Promise<number | null> => {
        const counted = await taskResults.countTerminal?.();
        return counted ?? null;
      },
    }));
  }
  app.use('/api/agents/orchestration', agentOrchestrationRoutes);
  // Adapter Manifest 只读投影（task_217_03_01）：复用 booted.detection 那一轮探测的读回，
  //   **不另跑 CLI**（重跑会和健康监测抢 PATH）；探测缺席（detectAgents=false）⇒ 503 结构化 unavailable。
  app.use('/api/agents', createAgentManifestRoutes(booted.detection));
  app.use('/api/skills', skillRoutes);
  app.use('/api/atlas', createAtlasRoutes({
    projection: booted.atlas,
    instances: atlasInstances,
    agentMoves: booted.agentMoves,
    copilot: booted.copilot,
    copilotAgents: booted.copilotAgents,
  }));
  // 读 API（A3 / task_079）：SQLite 的只读门面 —— 写在本进程独占，读经这里。
  app.use('/api/storage', createStorageRoutes(serviceStorage));
  // 会话读 API（task_092）：同一前缀下的会话那半边（摘要列表 + 事件流；同样只读）。
  app.use('/api/storage', createSessionStorageRoutes(serviceStorage));
  // 写 API（A4 收尾 / task_158）：SQLite 的**写**门面 —— 写者仍只有本进程（铁律 6）：
  //   其余进程把「要写的东西」交给 service 落（Electron 壳里的对话消息 / 经验事件经这里）。
  //   why 现在补：A3 退役了 Electron main 的两条写通道却只补了读 API ⇒ 壳里的写动作两头落空
  //   （旧的报 No handler registered，新的没人接）—— 真实的数据丢失。
  app.use('/api/storage', createStorageWriteRoutes(serviceStorage));
  // 发布核实健康检查（/api/health 是 boot 前注册的独立活体探针，不依赖以下服务状态）
  app.get('/health', (req, res) => {
    res.json(withTaskEngineBuildEvidence(withRuntimeIdentity({
      status: 'ok',
      timestamp: Date.now(),
      mode,
      services: {
        http: 'running',
        websocket: 'running',
        dataStore: dataStoreService.isInitialized() ? 'initialized' : 'not initialized',
        sqlite: 'initialized',
      },
    }, runtimeIdentity), taskEngineBuildEvidence));
  });
  
  if (process.env.STRATIX_SERVE_FRONTEND === '1') {
    const frontendDir = path.resolve(__dirname, '../frontend');
    app.use(expressStatic(frontendDir));
    app.use((req, res, next) => {
      if (req.method === 'GET' && req.accepts('html') && !req.path.startsWith('/api/') && req.path !== '/mcp') {
        res.sendFile(path.join(frontendDir, 'index.html'));
        return;
      }
      next();
    });
    console.log(`[Gateway] Serving frontend from ${frontendDir}`);
  }

  // 错误处理
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    // body-parser 的 SyntaxError 可能携带原始 body；只记 message，避免 API Key 因畸形请求进入日志。
    console.error('Error:', err instanceof Error ? err.message : String(err));
    // /mcp 端点**绝不**漏裸错误体（task_118）：MCP 走 JSON-RPC 2.0，
    // 客户端要的是错误码（-32700 / -32603 之类），不是一句 "Internal server error"。
    // 这里只兜住"绕过 MCP 路由、才落到 app 级"的漏网异常 → -32603。
    if (req.originalUrl?.startsWith('/mcp')) {
      if (res.headersSent) {
        next(err);
        return;
      }
      res.status(200).json(
        jsonRpcError(null, JSON_RPC_ERRORS.internalError, 'Internal error', {
          detail: err instanceof Error ? err.message : String(err),
        })
      );
      return;
    }
    res.status(500).json({
      code: 500,
      message: 'Internal server error',
      data: null,
      requestId: `stratix-req-${Date.now()}`,
    });
  });
  
  // 初始化 NocoDB 服务 (可选)
  const nocoEnabled = process.env.NOCO_ENABLED === 'true';
  if (nocoEnabled) {
    console.log('Initializing NocoDB service...');
    const nocoOptions: NocoDBServiceOptions = {
      port: parseInt(process.env.NOCO_PORT || '8080', 10),
      jwtSecret: process.env.NOCO_JWT_SECRET || 'stratix-nocodb-secret-2026',
      disableTelemetry: true,
    };
    nocoDBServiceInstance = createNocoDBService(nocoOptions);
    try {
      await nocoDBServiceInstance.start();
      console.log(`NocoDB service started at ${nocoDBServiceInstance.getUrl()}`);
    } catch (error) {
      console.warn('[Gateway] NocoDB service failed to start:', error);
      console.warn('[Gateway] Data Explorer will be unavailable');
    }
  }

  // 初始化数据服务
  console.log('Initializing data store...');
  await dataStoreService.initialize(dataDir);
  console.log('Data store initialized');
  
  // 初始化 OpenClaw 连接配置存储
  const openClawConnectionStore = new OpenClawConnectionStore(dataDir);
  await openClawConnectionStore.initialize();
  initConnectionStore(openClawConnectionStore);
  console.log('OpenClaw connection store initialized');
  
  // 初始化 OpenClaw 代理管理器
  await openClawProxyManager.initialize(dataDir);
  console.log('OpenClaw proxy manager initialized');
  
  // 创建 HTTP 服务器
  const server = http.createServer(app);
  
  // 初始化 WebSocket 服务器
  initWebSocketServer(server);

  // world-sync 端点（前后端分离 B2 / task_082）：视图壳（Electron / 浏览器）连上即得世界态、
  // 发命令即落地。路径 /ws/world-sync —— 与 openclaw 的 WS 路由**共存不冲突**
  // （各自只认自己的路径，互不处理对方的 upgrade 请求）。
  // 数据面直接指向**本进程** service 的那份 core store + core 总线
  //   （与 MCP 同源同实例 —— 客户端看到的就是 service 持有的真相）。
  const worldSyncEndpoint = attachWorldSyncEndpoint(server, {
    store: service.store,
    dispatch: emitCommand,
    // 世界事件面（@since v3.3，task_156）：客户端上行的画布交互事件 → **本进程** core 总线
    //   → service 侧的 runtime 裁决（落 store → snapshot 回推全体客户端）。
    //   与 dispatch 同源同实例 —— 客户端看到的就是 service 持有的真相（铁律 1「真相唯一」）。
    dispatchEvent: emitWorldEvent,
    // 下行事件面（@since v3.3，task_216 / IX-02）：service 侧 core 的**裁决产物**
    //   （首批只放 unit.position —— 右击移动的编队终值）→ 广播给全体已 hello 的连接。
    //   客户端收到后喂回本地 core 总线 ⇒ tween / 小地图 / 落库三处自动恢复。
    //   白名单在协议层（下行白名单与上行白名单互斥 ⇒ 不会回环）。
    subscribeWorldEvents: onWorldEvent,
  });
  console.log(`[world-sync] endpoint ready on ${WORLD_SYNC_PATH}`);

  // 绑定端口（独立和嵌入模式都需要）
  await new Promise<void>((resolve) => {
    server.listen(port, bindAddress, () => {
      if (mode === 'standalone') {
        console.log(`Stratix Gateway running on ${bindAddress}:${port} (standalone mode)`);
      } else {
        console.log(`Stratix Gateway initialized in embedded mode (port: ${port}, bind: ${bindAddress})`);
      }
      resolve();
    });
  });
  
  // 启动状态同步服务
  const statusSyncService = new StatusSyncService(WS_PORT);
  setCommandStatusSyncService(statusSyncService);
  console.log(`WebSocket status sync running on port ${WS_PORT}`);

  // 启动遗弃任务定时复活（每5分钟检查一次）
  const abandonedTaskInterval = setInterval(async () => {
    try {
      const TaskQueueService = require('../stratix-orchestration/task-queue/TaskQueueService').TaskQueueService;
      const taskQueue = TaskQueueService.getInstance();
      const requeued = await taskQueue.requeueAbandonedTasks();
      if (requeued.length > 0) {
        console.log(`[Gateway] Requeued ${requeued.length} abandoned tasks: ${requeued.join(', ')}`);
      }
    } catch (err) {
      console.error('[Gateway] Failed to requeue abandoned tasks:', err);
    }
  }, 5 * 60 * 1000);
  console.log('[Gateway] Abandoned task requeuer started (every 5 min)');

  // 初始化 OrchestrationSync — 连接 Task/Agent 事件到 WebSocket
  try {
    const orchestrationSync = OrchestrationSync.getInstance();
    orchestrationSync.setStatusSync(statusSyncService);
    orchestrationSync.initialize();
    console.log('[Gateway] OrchestrationSync initialized');
  } catch (err) {
    console.warn('[Gateway] OrchestrationSync initialization failed:', err);
  }

  // 优雅关闭处理
  let shutdownComplete = false;
  const onShutdownComplete = (): void => {
    shutdownComplete = true;
  };

  const SHUTDOWN_TIMEOUT_MS = 10000; // 10 秒强制退出

  // 统一关闭逻辑：按顺序清理各子系统，收集错误并返回退出码
  const shutdown = async (signal?: string): Promise<number> => {
    const errors: Error[] = [];
    console.log(`Shutting down gracefully${signal ? ` (signal: ${signal})` : ''}...`);

    const runStep = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
      try {
        await fn();
        console.log(`[Gateway] ${name} completed`);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        console.error(`[Gateway] ${name} failed:`, error);
        errors.push(error);
      }
    };

    await runStep('Stop abandoned task requeuer', () => {
      if (abandonedTaskInterval) {
        clearInterval(abandonedTaskInterval);
      }
    });

    // 挂起超时扫描（S3 T4）：停了就不再有新的 sweep 拍。
    await runStep('Stop mission halt timeout sweeper', () => {
      clearInterval(haltTimeoutSweepTimer);
    });

    // 树账本停止采样；worker 的 held 与 tombstone 已由 /api/operator/stop 落盘。
    await runStep('Stop process tree registry', () => {
      processTree.stop();
    });

    // service（A4 / task_080）：先停大脑（退执行环 / 养成回路 / runtime 订阅），再停周边子系统。
    await runStep('Stop Stratix service', () => {
      booted.stop();
    });

    // 评审服务（SAC C08）：退订总线（裁决回读的订阅随进程收尾撤销，避免关停期再消费事件）。
    await runStep('Stop review service', () => {
      reviewService.stop();
    });

    await runStep('Stop agent runtimes', async () => {
      await AgentRuntimeService.getInstance().stopAll();
    });

    await runStep('Cleanup orchestration sync', () => {
      OrchestrationSync.getInstance().cleanup();
    });

    await runStep('Destroy OpenClaw proxy manager', () => {
      openClawProxyManager.destroy();
    });

    await runStep('Close OpenClaw websockets', () => {
      destroyOpenClawWebSockets();
    });

    await runStep('Close world-sync endpoint', () => {
      worldSyncEndpoint.close();
    });

    if (nocoDBServiceInstance) {
      await runStep('Stop NocoDB service', async () => {
        await nocoDBServiceInstance!.stop();
      });
    }

    await runStep('Close HTTP server', async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    });

    await runStep('Close status sync service', () => {
      statusSyncService.close();
    });

    // 日志降噪收尾（task_1797552281228_25）：停 flush timer，把最后一窗的摘要封窗打出来。
    await runStep('Flush log noise summaries', () => {
      clearInterval(logNoiseFlushTimer);
      for (const summary of logNoiseGate.drainSummaries()) {
        console.log(summary);
      }
      logNoiseGate.dispose();
    });

    // 关库（@since task_1798878186980_26 · mission_1798872963601_41）：**最后一步**才关 ——
    //   上面每一步都可能往库里写（service / review service / 落库点），它们停了才轮到关库。
    //   why 必须显式关：sql.js 是**内存库**，落盘 = export 整库（adapter 的 close() 才做这件事）；
    //   缺了这一步 ⇒ 优雅关闭时内存库被直接丢弃，最后一个防抖窗口（≤100ms）内的写入**静默丢失**
    //   （实测：建档 program 后立刻 SIGTERM，重启后 program 读不回；等过防抖窗口再关才读得回）。
    //   destroyDatabase（仓内既有导出）→ StratixDatabase.close() → adapter.close() ⇒ 先原子落盘再关内存库。
    await runStep('Close database', () => {
      destroyDatabase();
    });

    const exitCode = errors.length > 0 ? 1 : 0;
    if (exitCode !== 0) {
      console.error(`[Gateway] Shutdown completed with ${errors.length} error(s)`);
    } else {
      console.log('[Gateway] Shutdown completed successfully');
    }
    return exitCode;
  };

  const gracefulShutdown = async (signal?: string) => {
    const forceExitTimer = setTimeout(() => {
      console.error(`[Gateway] Shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms, forcing exit`);
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);

    let exitCode = 1;
    try {
      exitCode = await shutdown(signal);
      onShutdownComplete();
    } catch (err) {
      console.error('[Gateway] Unexpected error during shutdown:', err);
      exitCode = 1;
    } finally {
      clearTimeout(forceExitTimer);
      finalCleanup();
      process.exit(exitCode);
    }
  };

  const finalCleanup = (): void => {
    if (!shutdownComplete) {
      console.log('Final cleanup...');
    }
  };

  if (mode === 'standalone') {
    process.on('SIGTERM', () => {
      gracefulShutdown('SIGTERM').finally(finalCleanup);
    });
    process.on('SIGINT', () => {
      gracefulShutdown('SIGINT').finally(finalCleanup);
    });
    
    process.on('uncaughtException', (error) => {
      console.error('Uncaught Exception:', error);
      gracefulShutdown('uncaughtException').finally(finalCleanup);
    });
    
    process.on('unhandledRejection', (reason, promise) => {
      console.error('Unhandled Rejection at:', promise, 'reason:', reason);
    });
  }
  
  // 保存全局引用（用于独立运行模式）
  if (mode === 'standalone') {
    defaultApp = app;
    defaultServer = server;
  }
  
  // 返回服务实例
  return {
    app,
    server,
    statusSyncService,
    worldSyncEndpoint,
    close: async () => {
      const exitCode = await shutdown();
      if (exitCode !== 0) {
        throw new Error(`Gateway shutdown completed with errors (exit code ${exitCode})`);
      }
    },
  };
}

/**
 * 独立运行模式：自动启动服务
 */
if (process.env.STANDALONE_MODE === 'true' || !module.parent) {
  console.log('Starting Gateway in standalone mode...');
  startGatewayService({
    mode: 'standalone',
  }).catch((error) => {
    console.error('Failed to start Gateway:', error);
    process.exit(1);
  });
}

// 导出 Express 应用和启动 Promise（向后兼容）
export { defaultApp as app, defaultServer as server };
