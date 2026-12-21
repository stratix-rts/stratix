/**
 * 文件职责：cli-transport 模块的**对外出口** —— 上层只 import 这里。
 *   模块分层（自底向上）：
 *     transport.ts   词汇表与端口（CliAdapter / CliTransport / ProcessFactory）—— 纯类型 + 纯函数
 *     runtime.ts     进程生命周期（spawn / 读行 / 取消 / 杀树）—— 依赖注入的 ProcessFactory
 *     spawn-env.ts   spawn env 组装（STRATIX_CLI_ENV > 代理类透传）—— 纯函数（task_090）
 *     node-process.ts真实 child_process 工厂（生产用）+ 进程树 kill
 *     adapters/*     各家 CLI 的纯适配器（拼参数 + 解析一行）
 * 输入 / 输出：见各文件。
 * 禁止事项：
 *   1. 在这里做业务判断 —— 这里只做转发；
 *   2. 让上层直接 import adapters/ 内部文件 —— 出口只有一个。
 *
 * @since v3.8（task_023）
 */

export {
  createAdapter,
  verifyAdapterRoster,
  CLI_ADAPTER_FACTORIES,
  type CliAdapterOptions,
} from './adapters';

export { createClaudeAdapter, parseClaudeLine, type ClaudeAdapterOptions } from './adapters/claude';
export {
  createAiderAdapter,
  isAiderAuthFailure,
  parseAiderOutput,
  AIDER_ADAPTER_CAPABILITY,
  AIDER_BINARY_NAME,
  AIDER_HEADLESS_FLAGS,
  type AiderAdapterOptions,
} from './adapters/aider';
export {
  createCustomAdapter,
  parseCustomJsonOutput,
  quoteSingle,
  renderCustomRunArgv,
  renderCustomRunCommandPreview,
  type CustomAgentAdapterSpec,
  type RenderedCustomRun,
} from './adapters/custom';
export { createCodexAdapter, parseCodexLine, type CodexAdapterOptions } from './adapters/codex';
export {
  createDshAdapter,
  parseDshLine,
  DSH_HEADLESS_PROFILE,
  DSH_LOCAL_BINARY,
  DSH_PACKAGE_NAME,
  DSH_RUNNER_BINARY,
  type DshAdapterOptions,
} from './adapters/dsh';
export {
  parseDshModelEndpoint,
  parseDshRunner,
  renderDshModelEndpointPatch,
  DSH_ENDPOINT_PATCH_FILE,
  DSH_MODEL_ENDPOINT_ENV_VAR,
  DSH_RUNNER_ENV_VAR,
  type DshModelEndpoint,
  type DshRunner,
  type DshWireApi,
} from './dsh-endpoint';
export {
  parseDshMcpClient,
  renderDshMcpClientPatch,
  DSH_MCP_CLIENT_ENV_VAR,
  DSH_MCP_CLIENT_PATCH_FILE,
  type DshMcpClientConfig,
  type DshMcpClientParseResult,
} from './dsh-mcp-client';
export {
  resolveDshGlobalNodeBinDir,
  type DshGlobalNodeRuntimeInput,
} from './dsh-node-runtime';
export {
  parseClaudeMcpClient,
  renderClaudeMcpConfig,
  CLAUDE_MCP_CLIENT_ENV_VAR,
  CLAUDE_MCP_CONFIG_FILE,
  type ClaudeMcpClientConfig,
  type ClaudeMcpClientParseResult,
} from './claude-mcp-client';
export {
  createKimiAdapter,
  parseKimiOutput,
  parseKimiStderrLine,
  parseKimiStreamJsonLine,
  type KimiAdapterOptions,
} from './adapters/kimi';
export {
  assertMinimaxPermission,
  createMinimaxAdapter,
  minimaxLaunchArgv,
  minimaxMcodeArgv,
  minimaxVersionArgv,
  parseMinimaxLine,
  parseMinimaxStderrLine,
  MINIMAX_BIN_NAME,
  MINIMAX_DEFAULT_PERMISSION,
  MINIMAX_LAUNCHER_BINARY,
  MINIMAX_NODE_VERSION,
  MINIMAX_PACKAGE_NAME,
  MINIMAX_PACKAGE_SPEC,
  MINIMAX_PACKAGE_VERSION,
  MINIMAX_RUNNER_BINARY,
  type MinimaxAdapterOptions,
  type MinimaxPermissionPolicy,
} from './adapters/minimax';
export { createOpenclawAdapter, parseOpenclawOutput, type OpenclawAdapterOptions } from './adapters/openclaw';
export {
  createOpencodeAdapter,
  createTcpServeProbe,
  parseOpencodeLine,
  DEFAULT_SERVE_URL,
  type OpencodeAdapterOptions,
  type ServeProbe,
  type ServeProbeResult,
} from './adapters/opencode';

export {
  ADAPTER_MANIFEST_EVIDENCE,
  CAPABILITY_EVIDENCE_STATUSES,
  isCapabilityEvidenceStatus,
  manifestForKind,
  projectAdapterManifest,
  withProbeFacts,
  type AdapterCapabilities,
  type AdapterManifest,
  type AdapterManifestSource,
  type CapabilityClaim,
  type CapabilityEvidenceStatus,
  type ManifestValueField,
} from './manifest';

export {
  createNodeProcessFactory,
  killTree,
  type NodeProcessFactoryOptions,
} from './node-process';

export {
  classifyChildActivity,
  createProcChildProcessActivityProbe,
  PROC_ROOT,
} from './proc-activity';

export {
  reapProcessTree,
  type ReapOptions,
  type ReapReport,
} from './proc-reaper';

export {
  assessLiveness,
  classifyCliStatusLiveness,
  classifyProcessTreeLiveness,
  classifySessionEventLiveness,
  formatLivenessAssessment,
} from './liveness-probe';

export {
  classifyStepInSilenceWindow,
  createSessionEventLivenessProbe,
  defaultKimiSessionRootDir,
  findKimiSessionStateFile,
  resolveSessionEventStream,
  SESSION_EVENT_STEP_TOLERANCE_MS,
  type SessionEventLivenessProbeOptions,
  type SessionEventStreamRef,
  type SessionEventStreamResolver,
  type StepWindowPosition,
} from './session-event-liveness';

export {
  createCliStatusLivenessProbe,
  type CliStatusLivenessProbeOptions,
} from './cli-status-liveness';

export {
  createWorkspaceGitActivityProbe,
  WORKSPACE_GIT_TIMEOUT_MS,
  type WorkspaceGitRunner,
} from './workspace-git-activity';

export {
  detectSandboxAvailability,
  probeBwrapAvailability,
  sandboxDegradationMessage,
  type SandboxAvailability,
  type SandboxAvailabilityOptions,
} from './sandbox-availability';

export {
  buildPidNamespaceInvocation,
  readHostPidNamespace,
  PID_NAMESPACE_BWRAP_ARGS,
  PID_NAMESPACE_BWRAP_BINARY,
  PID_NAMESPACE_GUARD_ARGV0,
  PID_NAMESPACE_GUARD_EXIT,
  PID_NAMESPACE_GUARD_SCRIPT,
  PID_NAMESPACE_GUARD_SHELL,
  type PidNamespaceInvocation,
} from './pid-namespace-command';

export {
  createCliTransport,
  IDLE_EXEMPTION_MAX_CONSECUTIVE,
  IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR,
  KILL_ESCALATION_DELAY_MS,
  type CliTransportDeps,
  type LaneIdleProfileResolver,
} from './runtime';

export {
  buildSpawnFailureReason,
  MAX_SPAWN_FAILURE_BODY_CHARS,
  MAX_SPAWN_FAILURE_EVIDENCE_CHARS,
  SPAWN_FAILURE_EVIDENCE_THRESHOLD,
  type SpawnFailureReasonInput,
} from './spawn-failure-evidence';

export {
  createAuditKillEventSource,
  createDeathEvidenceProbe,
  createDeathOutputBuffer,
  determineDeathSource,
  formatDeathEvidenceLine,
  formatDeathOutputLines,
  formatDeathSource,
  formatLifetime,
  signalNameForExitCode,
  signalNumberForName,
  DEATH_EVIDENCE_LABEL,
  DEATH_OUTPUT_LABEL,
  MAX_DEATH_EVIDENCE_LINE_CHARS,
  MAX_DEATH_OUTPUT_LINE_CHARS,
  MAX_DEATH_OUTPUT_LINES,
  type AgentKillRecord,
  type DeathBaseline,
  type DeathEvidence,
  type DeathEvidenceProbe,
  type DeathFacts,
  type DeathKillEvent,
  type DeathKillEventSource,
  type DeathKillQuery,
  type DeathQuery,
  type DeathSignalSource,
} from './death-evidence';

export {
  applyOomdKillExemption,
  createSystemXattrPort,
  OOMD_OMIT_XATTR,
  type ApplyOomdExemptionOptions,
  type OomdExemptionResult,
  type OomdXattrPort,
  type OomdXattrSetResult,
} from './oomd-exemption';

export {
  createOomdKillEvidenceProbe,
  formatOomdKillConclusion,
  oomdKillLineTargetsGroup,
  parseOomdKillLine,
  readCgroupOomKillCount,
  toUnifiedCgroupPath,
  OOMD_CGROUP_ROOT,
  OOMD_CONCLUSION_LABEL,
  OOMD_EXCERPT_MAX_CHARS,
  OOMD_JOURNAL_MAX_LINES,
  OOMD_JOURNAL_TIMEOUT_MS,
  type OomdKillEvidence,
  type OomdKillEvidenceProbe,
  type OomdKillEvidenceProbeOptions,
  type OomdKillEvidenceQuery,
  type OomdKillVerdict,
} from './oomd-kill-evidence';

export {
  assembleSpawnEnv,
  resolveSpawnEnv,
  CLI_ENV_JSON_VAR,
  PROXY_ENV_KEYS,
  type NativePreflightRequest,
  type ResolveSpawnEnvOptions,
  type SpawnEnvAssembly,
  type SpawnEnvSources,
} from './spawn-env';

export {
  collectNativeCandidates,
  createNativePreflightProbe,
  findNpxInvocation,
  hasNodeLegDrift,
  isAbiMismatch,
  matchNpxCacheDirs,
  moduleNameFromPath,
  packageNameOf,
  packageVersionOf,
  parseAbiNumbers,
  parseNpxPackageSpecs,
  readNpxCacheEntries,
  resolveExecutableInPath,
  resolveRequestedPackageSpec,
  resolveRunnerNodeRuntime,
  resolveRunnerNodeRuntimes,
  MAX_NATIVE_CANDIDATES,
  MAX_NATIVE_PACKAGE_DIRS,
  MAX_NATIVE_PROBE_CACHE,
  NATIVE_PROBE_TIMEOUT_MS,
  type NativeNodeIdentity,
  type NativeNodeRunInput,
  type NativeNodeRunOutput,
  type NativeNodeRunner,
  type NativeNodeRuntime,
  type NativePackageRoot,
  type NativePreflightCommand,
  type NativePreflightProbe,
  type NativePreflightProbeDeps,
  type NativePreflightProbeInput,
  type NativePreflightProbeResult,
} from './native-preflight';

export {
  isWritableDirectory,
  preflightMiseTrackedConfigs,
  probeMiseTrackedConfigs,
  resolveMiseFallbackDirs,
  resolveMiseStateDir,
  resolveMiseTrackedConfigsDir,
  MISE_STATE_DIR_ENV_VAR,
  MISE_TRACKED_CONFIGS_DIR_NAME,
  type MisePreflightInput,
  type MiseTrackedConfigsPreflight,
  type MiseTrackedConfigsProbe,
} from './mise-tracked-configs';

export {
  adapterResponseSchemaSupport,
  asArray,
  asRecord,
  asString,
  defaultChildProcessActivityProbe,
  defaultCwdProvider,
  stderrTail,
  tryParseJson,
  MAX_STDERR_TAIL,
  type ChildProcessActivityProbe,
  type CliAdapter,
  type CliExitDetail,
  type CliOutputMode,
  type CliProcessHandle,
  type CliStatusLiveness,
  type CliStatusLivenessProbe,
  type CliStatusLivenessQuery,
  type CliTransport,
  type CliTransportKind,
  type CwdProvider,
  type LivenessAssessment,
  type LivenessReceipt,
  type LivenessTierId,
  type LivenessTierResult,
  type LivenessVerdict,
  type ProcessFactory,
  type ProcessTreeSnapshot,
  type SessionEventLiveness,
  type SessionEventLivenessProbe,
  type SessionEventLivenessQuery,
  type SpawnOptions,
  type TransportAcceptedEvent,
  type TransportErrorCode,
  type TransportEvent,
  type TransportPhase,
  type TransportRunContext,
  type TransportRunReceipt,
  type TaskWorkspaceSegment,
  type WorkspaceGitActivity,
  type WorkspaceGitActivityProbe,
  type WorkspaceGitRunResult,
} from './transport';

import type { AgentKind, DetectableAgentKind } from '../../../core/types';

import { createAdapter, type CliAdapterOptions, type CustomAgentAdapterSpec } from './adapters';
import { createAiderAdapter } from './adapters/aider';
import { createCustomAdapter } from './adapters/custom';
import { createCliStatusLivenessProbe } from './cli-status-liveness';
import type { NativePreflightProbe } from './native-preflight';
import { createNodeProcessFactory } from './node-process';
import { createProcChildProcessActivityProbe } from './proc-activity';
import { createCliTransport } from './runtime';
import type { LaneIdleProfileResolver } from './runtime';
import { createSessionEventLivenessProbe } from './session-event-liveness';
import type {
  ChildProcessActivityProbe,
  CliStatusLivenessProbe,
  CliTransport,
  CwdProvider,
  DeliveryFormProbe,
  ProcessFactory,
  SessionEventLivenessProbe,
  WorkspaceGitActivityProbe,
} from './transport';
import { createDeliveryFormProbe } from './delivery-form-probe';
import { createWorkspaceGitActivityProbe } from './workspace-git-activity';

/** 一站式造 transport 的依赖面（子进程工厂 / 工作目录供给口 / 日志口）。 */
export interface TransportDeps {
  /** 子进程工厂（缺省用真实的 child_process 工厂；单测注入假工厂）。 */
  readonly factory?: ProcessFactory;
  /**
   * 工作目录供给口（@since v3.44，task_165 / DESIGN-workspace §8 M0-01）。
   * 缺省 = 返回 undefined ⇒ 子进程 cwd 与今天逐字节一致。
   */
  readonly cwdProvider?: CwdProvider;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
  /**
   * 子进程活跃探测口（@since task_1797063003098_3）：缺省 = 生产实现
   *   {@link createProcChildProcessActivityProbe}（读 /proc，仅 Linux）；
   *   单测注入假快照。缺省与生产路径都**不改变**空闲看门狗的门禁口径（真静默仍到点杀）。
   */
  readonly childProcessActivityProbe?: ChildProcessActivityProbe;
  /**
   * 工作区 git 提交活性探测口（@since task_1797277180972_7）：缺省 = 生产实现
   *   {@link createWorkspaceGitActivityProbe}（只读 rev-parse HEAD，不写工作区）；
   *   单测注入假探针。缺省与生产路径都**不改变**空闲看门狗的门禁口径
   *   （没有新提交时真静默仍到点杀）。
   */
  readonly workspaceGitActivityProbe?: WorkspaceGitActivityProbe;
  /**
   * 交付成形探针（@since task_1797817991848_18 · mission_1797817978810_17）：缺省 = 生产实现
   *   {@link createDeliveryFormProbe}（只读 rev-parse HEAD，不写工作区，抛错/失败降级 null）；
   *   单测注入假探针。判不了（null）⇒ 按未成形 ⇒ 预算击杀语义与今日逐字一致（fail closed）。
   */
  readonly deliveryFormProbe?: DeliveryFormProbe;
  /**
   * 会话事件流探活口（@since task_1797480027087_12 · ②级探活）：缺省 = 生产实现
   *   {@link createSessionEventLivenessProbe}（只读：定位 CLI 自己的会话事件流，取最近事件时间）；
   *   单测注入假探针。缺省与生产路径都**不改变**判死的门禁口径
   *   （探活失败 = 照杀；只有探活判活才顺延）。
   */
  readonly sessionEventLivenessProbe?: SessionEventLivenessProbe;
  /**
   * CLI 状态查询探活口（@since task_1797480027087_12 · ③级探活）：缺省 = 生产实现
   *   {@link createCliStatusLivenessProbe}（只读 /proc 的进程状态与 CPU 增量）；
   *   单测注入假探针。探不到 ⇒ 降级为「判不了」（不提供证据）。
   */
  readonly cliStatusLivenessProbe?: CliStatusLivenessProbe;
  /**
   * 车道画像解析口（@since task_1797497568569_1）：spawn 时取一次的车道豁免预算
   *   （LaneIdleProfileResolver）。undefined / 非正数 = 本轮无车道画像 ⇒ 空闲看门狗走
   *   缺省体制（既有封顶逐字不动）。
   * 缺省 = 不注入（下面两个组装体按条件透传：runtime 读不到这个键，与今日逐字节一致）；
   *   装配在宿主工厂（上层 task-execution / boot / electron main），本模块只做搬运。
   */
  readonly laneIdleProfileFor?: LaneIdleProfileResolver;
  /**
   * **native 依赖可加载性探针**（@since task_1797326082335_28）—— 派发前探原生模块的 ABI 兼容性。
   * 缺省 = 生产实现（runtime 内部默认）；单测可注入假探针。
   */
  readonly nativePreflightProbe?: NativePreflightProbe;
}

/**
 * 一站式造一个 transport（生产用）。
 * @param kind agent 种类（内置七家 ∪ 自定义段 ∪ 探测词表含 aider；自定义段走
 *   createTransportForCustomAgent —— 那要注册行）
 * @param options adapter 参数（各家可选参数）
 * @param deps 子进程工厂（缺省用真实的 child_process 工厂；单测注入假工厂）
 */
export function createTransportFor(
  kind: AgentKind | DetectableAgentKind,
  options: CliAdapterOptions = {},
  deps: TransportDeps = {}
): CliTransport {
  // —— aider 显式装配（@since task_1797540687438_30 · R4 生产装配）——
  //   aider 在 DETECTABLE_AGENT_KINDS（T3 探测词表），**不在** AgentKind（内置七家）⇒
  //   CLI_ADAPTER_FACTORIES 静态表路由不到它（createAdapter 会抛「没有 aider 的 adapter」）。
  //   装配的唯一接线点在这里显式分流到 createAiderAdapter（与 custom 段的显式分流同一形态：
  //   注册表不背书，接线点把能力口径说清楚）；其它 kind 一律仍走原 createAdapter，
  //   旧分支行为逐字节不变（静态表查不到照旧抛 —— copilot 等只探测种类的「装配不可用」
  //   语义照旧说出来，不静默降级）。
  //   `as AgentKind`：落表路径的类型收窄口径 —— 静态表只认内置七家；aider 已在上面分流，
  //   不会走到落表分支；运行时语义（查不到即抛）与改动前完全一致。
  const adapter =
    kind === 'aider' ? createAiderAdapter(options) : createAdapter(kind as AgentKind, options);
  const factory = deps.factory ?? createNodeProcessFactory();
  return createCliTransport(adapter, {
    factory,
    cwdProvider: deps.cwdProvider,
    logger: deps.logger,
    // 条件透传（不注入 = 键不存在 = runtime 缺省体制，逐字节不变）。
    ...(deps.laneIdleProfileFor ? { laneIdleProfileFor: deps.laneIdleProfileFor } : {}),
    childProcessActivityProbe: deps.childProcessActivityProbe ?? createProcChildProcessActivityProbe(),
    workspaceGitActivityProbe: deps.workspaceGitActivityProbe ?? createWorkspaceGitActivityProbe(),
    deliveryFormProbe: deps.deliveryFormProbe ?? createDeliveryFormProbe(),
    sessionEventLivenessProbe: deps.sessionEventLivenessProbe ?? createSessionEventLivenessProbe(),
    cliStatusLivenessProbe: deps.cliStatusLivenessProbe ?? createCliStatusLivenessProbe(),
    ...(deps.nativePreflightProbe ? { nativePreflightProbe: deps.nativePreflightProbe } : {}),
  });
}

/**
 * 按注册行造自定义 agent 的 transport（@since v3.32，task_056）。
 * 与 createTransportFor 同一 runtime（进程生命周期零重复）；adapter 换成按注册行
 * 模板动态构造的那只（见 adapters/custom.ts 文件头的安全边界注）。
 */
export function createTransportForCustomAgent(
  spec: CustomAgentAdapterSpec,
  deps: TransportDeps = {}
): CliTransport {
  const adapter = createCustomAdapter(spec);
  const factory = deps.factory ?? createNodeProcessFactory();
  return createCliTransport(adapter, {
    factory,
    cwdProvider: deps.cwdProvider,
    logger: deps.logger,
    // 条件透传（同上）；当前车道表无自定义段行 ⇒ 生产装配不会注入（行为不变）。
    ...(deps.laneIdleProfileFor ? { laneIdleProfileFor: deps.laneIdleProfileFor } : {}),
    childProcessActivityProbe: deps.childProcessActivityProbe ?? createProcChildProcessActivityProbe(),
    workspaceGitActivityProbe: deps.workspaceGitActivityProbe ?? createWorkspaceGitActivityProbe(),
    deliveryFormProbe: deps.deliveryFormProbe ?? createDeliveryFormProbe(),
    sessionEventLivenessProbe: deps.sessionEventLivenessProbe ?? createSessionEventLivenessProbe(),
    cliStatusLivenessProbe: deps.cliStatusLivenessProbe ?? createCliStatusLivenessProbe(),
    ...(deps.nativePreflightProbe ? { nativePreflightProbe: deps.nativePreflightProbe } : {}),
  });
}
