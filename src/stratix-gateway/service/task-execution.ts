/**
 * 文件职责：**service 进程侧的任务执行环接线**（前后端分离 A2 / task_078）——
 *   把「task.queued → 每角色 FIFO 出队 → 并发 1 → 跑一轮 CLI → 相位回报 taskManager」这条
 *   执行环从「渲染进程 → cliChat IPC → Electron main spawn」搬到 **service 进程**：
 *   service 直接 spawn 子进程（cli-transport 的 node-process 工厂），中途不经任何 IPC ——
 *   渲染进程关闭 / 重启不影响任务执行（拓扑见 docs/SERVICE-SPLIT-PLAN.md §2）。
 *
 * 输入：core store（世界态真相源）+ core task manager（相位回报面）+ transport 工厂
 *   （缺省 = 直接 spawn 子进程的那种）+ task-service 的其余可选端口（落库 / 回流 / 通知 / chunk ...）。
 * 输出：TaskService（执行环本体：start / isBusy / queueLength）。
 *
 * 禁止事项：
 *   1. **复制一份执行环** —— 执行环本体复用 app/services/task-service.ts（同一份 FIFO / 并发 1 /
 *      守门 / 相位回报逻辑）；渲染侧与服务侧共用一份实现，两边只是 transport 的来源不同
 *      （渲染侧 = IPC 桥，service 侧 = 直接 spawn）。本模块只做「接线」；
 *   2. 改 cli-transport —— 它已是注入式、零 Electron 耦合（模块零改动是本单的验收项），
 *      本模块只调它的公开出口（createTransportFor）；
 *   3. 在这里做守门 / 状态判断 —— 守门在 task-service（guardTaskCharacter），相位裁决在 core；
 *   4. 引入新依赖 —— 只用既有 core 契约 + 既有 app/services 模块（不装新包）；
 *   5. 直接改 store —— 写操作一律走 core 的 manager（裁决在 core 是铁律）。
 *
 * ============ 忙碌锁语义（与渲染侧同一份实现，故语义必然一致）============
 * 每角色并发 1：busy 集合按 characterId 计（同一角色同一时刻只有一轮任务在跑），
 *   跨角色并行。审批门挂起（plan-first）时 busy **不释放**（门 = 「这个角色先停一停」）——
 *   详见 app/services/task-service.ts 文件头，本模块不另立一套。
 *
 * ============ agent 检出（detectedAgents）============
 * 出队守门读 WorldState.detectedAgents（真相源 = store，渲染侧由主进程探测经 IPC 并入，
 * service 侧由调用方用 store.setDetectedAgents 写入）。**service 进程内的探测接线归 A4**
 * （gateway 接线单）；未接入探测时守门会判「该 CLI 未安装」并把任务直接 failed ——
 *   如实失败，不假装有人能跑（铁律④：绝不假装成功）。
 *
 * ============ 审批续段的跨重启持久化（@since task_249）============
 * service 进程才是真正会跨重启的那一侧 ⇒ 计划轮挂起的驱动上下文必须落盘，
 *   否则「批准」在重启后没人能续发（挂单表是内存态）。
 * 本模块接**真实 Node store**（<dataDir>/task-continuations/*.json，原子写 + 版本化），
 *   显式注入优先（单测可换内存实现）。渲染侧没接 ⇒ 仍是旧降级（内存态，重启即丢）。
 *
 * ============ 限流熔断状态的跨重启持久化（@since task_1796755150215_15）============
 * 熔断器的通道态只在内存里 ⇒ 发版重启后冷却保护消失，再派给该通道的任务照常 spawn ⇒
 *   立刻 429。本模块缺省接**真实 Node 实现**（<dataDir>/rate-limit-breaker.json，原子写）：
 *   启动时恢复未过期的冷却；显式注入优先（单测 / 嵌入方可换内存实现）。
 *
 * @since v3.41（task_078 / service-split A2）。
 */

import { existsSync, readdirSync } from 'fs';
import path from 'path';

import {
  createNodeProcessFactory,
  createTransportFor,
  manifestForKind,
  parseClaudeMcpClient,
  parseDshModelEndpoint,
  parseDshMcpClient,
  parseDshRunner,
  CLAUDE_MCP_CLIENT_ENV_VAR,
  DSH_MODEL_ENDPOINT_ENV_VAR,
  DSH_MCP_CLIENT_ENV_VAR,
  DSH_RUNNER_ENV_VAR,
  type ClaudeMcpClientConfig,
  type CliAdapterOptions,
  type DshModelEndpoint,
  type DshMcpClientConfig,
  type DshRunner,
  type LaneIdleProfileResolver,
} from '../../app/services/cli-transport';
import {
  wrapTransportWithWorkerCgroupLimit,
} from '../../app/services/cli-transport/cgroup-limit';
import { resolveDshGlobalNodeBinDir } from '../../app/services/cli-transport/dsh-node-runtime';
import {
  readTaskWorkspaceRegistry,
  WORKTREE_GIT_DIR_SANDBOX_NOTICE,
} from '../../app/services/task-workspace-lifecycle-node';
import {
  noteDshModelEndpointParseResult,
} from '../../app/services/cli-transport/dsh-endpoint';
import { laneOf } from '../../app/services/cli-transport/lane-warmup';
import type { SpawnOptions, TransportEvent } from '../../app/services/cli-transport/transport';
import {
  openclawSessionEventsReadable,
  openclawStateDbPath,
  readOpenclawLastEventAt,
} from '../../app/services/cli-transport/openclaw-session-events';
import { createPreheatDegradePolicyReader } from '../../app/services/dispatch-policy-service';
import { createDispatchPolicyService } from '../../app/services/dispatch-policy-service';
import { createNodeCapabilityStore } from '../../app/services/persistence/capability-store';
import type { GoalPumpHooks } from '../../app/services/goal-service';
import { MISSION_SETTLEMENT_FILE_NAME } from '../../app/services/mission-settlement-ledger';
import {
  terminalSettlementInputs,
  wrapMissionSettlementLedgerWithLazyReseed,
} from '../../app/services/mission-settlement-ledger-reseed';
import { createNodeMissionSettlementLedger } from '../../app/services/persistence/mission-settlement-ledger-node';
import {
  createNodeMissionArchive,
  MISSION_ARCHIVE_FILE_NAME,
} from '../../app/services/persistence/mission-archive-node';
import { createNodeTaskContinuationStore } from '../../app/services/persistence/task-continuation-store-node';
import { createNodeRateLimitBreakerPersistence } from '../../app/services/rate-limit-breaker-store-node';
import { resolveRuntimePaths } from '../../app/services/runtime-paths';
import { createNodeTaskArtifactRescue } from '../../app/services/task-artifact-rescue-node';
import { LANE_TABLE, createTaskService } from '../../app/services/task-service';
import { createUsageLedger } from '../../app/services/usage-ledger-node';
import type {
  DeliverableExistenceProbe,
  TaskService,
  TaskServiceDeps,
  TaskTransportFactory,
  TaskTransportPort,
} from '../../app/services/task-service';
import { createNodeTaskWorkspaceLifecycle } from '../../app/services/task-workspace-lifecycle-node';
import type { CoreStore } from '../../core/store';
import {
  createMissionExternalHomeReader,
  setMissionArchive,
  setMissionExternalHomeReader,
} from '../../core/mission';
import type { TaskManager } from '../../core/task';
import { isCustomAgentKind } from '../../core/types';
import { AGENT_KINDS, type AgentKind, type BuiltinAgentKind } from '../../core/types';
import { withCredentialPresetLifecycle } from '../agent/AgentOrchestrationService';
import { withReviveContractReplayLifecycle } from './revive-contract-replay';
import {
  withReviveWipSnapshotBeforeSpawn,
  withReviveWipSnapshotLifecycle,
} from './revive-wip-snapshot';

import { readDeliveryDiscardsSync } from '../mcp/tools/governance';

import { CC_AGENT_KIND } from './cc-channel';
import { wrapCcTransport } from './cc-transport';
import {
  modelRequestTimeoutAppliesTo,
  wrapModelRequestTimeoutTransport,
} from './model-request-timeout';
import {
  OPENCLAW_EXEC_PROVISION_TIMEOUT_DEFAULT_MS,
  provisionTimeoutAppliesTo,
  wrapProvisionTimeoutTransport,
} from './provision-timeout';
import {
  createProcessTreeRegistry,
  wrapProcessFactoryWithTreeWatch,
  wrapTransportWithProcessDeathWatchdog,
} from './process-death-watchdog';
// ============================================================================
// 端口
// ============================================================================

/**
 * task-service 的**可选端口全集**（去掉两个由 service 自己提供的面）。
 * why 用 Omit 而不是手抄一遍：端口形状以 app/services/task-service.ts 为唯一真相源，
 *   那边加端口，这里自动跟随（抄一份必然漂移）。
 */
export type ServiceTaskExecutionPorts = Omit<
  TaskServiceDeps,
  'getState' | 'taskManager' | 'createTransport'
>;

/** service 侧执行环的依赖。 */
export interface ServiceTaskExecutionDeps extends ServiceTaskExecutionPorts {
  /** 世界态持有者（真相源；守门 / 出队防御都从这里读）。 */
  readonly store: CoreStore;
  /** core 任务域写入面（相位回报：start / complete / fail）。 */
  readonly taskManager: TaskManager;
  /** Stratix 数据目录；缺省按 runtime-paths 解析（与 gateway 正常启动同口径）。 */
  readonly dataDir?: string;
  /**
   * transport 工厂（缺省 = 直接 spawn 子进程的那种，见 createNodeCliTransportFactory）。
   * 单测注入 fake adapter（echo 型测试替身）；生产走真实子进程。
   */
  readonly createTransport?: TaskTransportFactory;
  /**
   * goal 爬山循环的泵钩子（SAC E15）：门禁管线出结果 / 裁决落定 / 无裁决收场时推进一轮。
   * 只在组合根给了 goalService 时挂（缺省 ⇒ 泵不推进，行为与 E15 之前逐字一致）。
   */
  readonly goalRounds?: GoalPumpHooks;
  /**
   * **独占会话回执的旁路观测口**（@since task_1798397883456_16 · openclaw 断流修复）：
   *   只给了**缺省** transport 工厂（本模块构造）时才生效 —— 缺省工厂把它挂进
   *   {@link NodeCliTransportFactoryOptions.onLaunchSessionSignal}；
   *   注入的 `createTransport` 是调用方自己的路，本模块不包装（注入什么就用什么）。
   * 缺省 = 不观测（行为与本改动之前逐字一致）。
   */
  readonly onLaunchSessionSignal?: (record: LaunchSessionRecord) => void;
}

/** node-process 工厂的可选参数。 */
export interface NodeCliTransportFactoryOptions {
  /** 各家 adapter 的可选参数（缺省 = adapter 自身的缺省值）。 */
  readonly adapterOptions?: CliAdapterOptions;
  /** 日志口（cli-transport 的运行日志；缺省静默）。 */
  readonly logger?: (line: string) => void;
  /**
   * 车道画像解析口（可选显式注入，单测 / 调用方覆盖用）。
   * 缺省 = {@link laneProfileForKind} 按 LANE_TABLE 查本 kind 的豁免预算 ——
   * 生产路径不传也已接上（开关在车道表的行上，不在装配点）。
   */
  readonly laneIdleProfileFor?: LaneIdleProfileResolver;
  /**
   * Stratix 数据目录（@since task_1797552253533_23）：worker 内存限额的**运行时配置文件**
   *   落点（`<dataDir>/worker-cgroup-limit.json`）⇒ 限额可免重启调（防损开关要能立刻生效）。
   *   缺省 = 不读文件（只用环境变量 + 缺省档）。
   */
  readonly dataDir?: string;
  /**
   * **独占会话回执的旁路观测口**（@since task_1798397883456_16 · openclaw 断流修复）：
   *   每轮 spawn 收到「生效的独占会话 id」回执（`SpawnOptions.onLaunchSessionId`，
   *   runtime 在 prepare 之后回调）时，若这轮带任务工作区，就上报一条
   *   {@link LaunchSessionRecord}（taskId 由工作区路径反解）。
   * 缺省 = 不观测（缺这个键时工厂产物与本改动之前逐字一致）。
   */
  readonly onLaunchSessionSignal?: (record: LaunchSessionRecord) => void;
}

/**
 * 车道画像装配 helper（@since task_1797497568569_1）：agent 种类 → 该 kind 的豁免预算解析口。
 *
 * why 柯里化（kind 在工厂边界捕获）而不是进 options：SpawnOptions 是传输层词汇表（不许扩键），
 *   resolver 只拿得到 spawn options ⇒ kind 只能在**装配点**闭包住。model 缺省按 null
 *   （laneOf 对缺 model 的 spawn 给不出预算 ⇒ 缺省体制，逐字节不变）；characterId 传 null
 *   与表语义等价（LANE_TABLE 唯一行没有 characterIds 约束）。
 * 命中与否由 LANE_TABLE 的行说了算（现只有 openclaw × qwen 一行）—— 键缺省不设 = 行为不变，
 *   所以装配点自身永远安全注入，不必按 kind 分支。
 */
export function laneProfileForKind(kind: AgentKind): LaneIdleProfileResolver {
  return (options) =>
    laneOf({ agentKind: kind, model: options.model ?? null, characterId: null }, LANE_TABLE)?.idleExemptionBudgetMs;
}

// ============================================================================
// 独占会话回执的旁路观测（@since task_1798397883456_16 · openclaw 断流修复）
// ============================================================================

/**
 * 从工作区路径反解任务号（**纯函数**）。
 *
 * why 要反解：`SpawnOptions` 没有 taskId 键（传输层词汇表不许按需扩键），而
 *   失联探测的①级活动台账（probe-dispatch 的 activityFeed）要按任务号喂 mark。
 * 依据：任务 worktree 的路径形状是 `<dataDir>/task-workspaces/<taskId>/worktree`
 *   （task-workspace-lifecycle-node.ts 的登记口径，全仓唯一造点）；
 *   取 `worktree` 段的前一段就是任务号。
 * 口径：不匹配该形状（预热 ping / 无工作区轮 / 用户自指路径）⇒ null —— 调用方不登记
 *   （fail closed：宁可这条任务没有①级信号，也不把别的东西错标成它）。
 */
export function launchSessionTaskIdOf(workspacePath: string | null | undefined): string | null {
  if (!workspacePath) return null;
  const segments = workspacePath.split(/[\\/]/).filter((segment) => segment.length > 0);
  const worktreeIndex = segments.lastIndexOf('worktree');
  if (worktreeIndex <= 0) return null;
  const taskId = segments[worktreeIndex - 1];
  return taskId.length > 0 ? taskId : null;
}

/** 独占会话回执的一次观测记录（给失联探测的①级活动台账当登记行）。 */
export interface LaunchSessionRecord {
  /** 任务号（由工作区路径反解，见 {@link launchSessionTaskIdOf}）。 */
  readonly taskId: string;
  /** 本轮**生效的**独占会话 id（runtime 在 prepare 之后回执的那份 uuid）。 */
  readonly sessionId: string;
  /** 受理时刻（ms 时间戳；包装层 spawn 转发前一刻的时钟读数）。 */
  readonly startedAt: number;
}

/**
 * 由一次 spawn 的工作区与受理回执合成观测记录（**纯函数**，单测可逐字节钉住）。
 * 口径：没有独占会话（回执 null = 这一轮确定没有可查的流）⇒ null；
 *   反解不出任务号 ⇒ null（不登记，绝不张冠李戴）。
 */
export function launchSessionRecordOf(input: {
  readonly workspacePath: string | null | undefined;
  readonly launchSessionId: string | null;
  readonly startedAt: number;
}): LaunchSessionRecord | null {
  if (input.launchSessionId === null) return null;
  const taskId = launchSessionTaskIdOf(input.workspacePath);
  if (taskId === null) return null;
  return { taskId, sessionId: input.launchSessionId, startedAt: input.startedAt };
}

/**
 * **旁路观测包装层**（与 model-request-timeout / provision-timeout 同族，只观测不拦截）：
 *   把自己的 `onLaunchSessionId` 挂进 spawn options，runtime 的回执经这里上报
 *   {@link LaunchSessionRecord}，**再**照常转发调用方已有的钩子（mrt / provision 的
 *   桥接原样可用，链上一环不少）。
 *
 * why 是这条链：openclaw 是缓冲通道（outputMode='json'，整段 stdout 到进程退出才解析）
 *   ⇒ Stratix 侧的 run 事件流整轮恒静默，失联探测的①②级信号都推不进，恒走③ startedAt
 *   基线 ⇒ 干活的 worker 被 idle_timeout 误杀（task_1798397072645_9：写了 628 行 WIP
 *   仍被 658s idle_timeout 判死）。「生效的独占会话 id」只有 runtime（prepare 之后）知道，
 *   回执钩子是唯一不越域的信号源（task_1798275970352_96 既有先例）。
 *
 * 零行为变更的口径：
 *   - 只换 spawn（`kind`/`binary`/`buildArgs` 不经本层，包装点也不动它们）；
 *   - 事件流**逐字节透传**（本层不产出、不改写、不过滤任何事件）；
 *   - 上报是旁路 fire-and-forget（回调抛错不重抛 —— 观测面不许反过来打断执行面）。
 */
export function wrapTransportWithLaunchSessionWatch(
  transport: TaskTransportPort,
  onSignal: (record: LaunchSessionRecord) => void
): TaskTransportPort {
  return {
    spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
      const workspacePath = options?.workspace?.path ?? null;
      const upstreamHook = options?.onLaunchSessionId;
      const startedAt = Date.now();
      return transport.spawn(prompt, {
        ...(options ?? {}),
        onLaunchSessionId: (sessionId: string | null): void => {
          // 旁路观测：合成不出记录（无独占会话 / 反解不出任务号）就当这轮没观测，
          //   钩子链照常往下走 —— 绝不让观测面的缺席影响执行面。
          try {
            const record = launchSessionRecordOf({ workspacePath, launchSessionId: sessionId, startedAt });
            if (record !== null) onSignal(record);
          } catch {
            /* 观测口抛错不重抛（见上）；上游钩子必须照常被调。 */
          }
          upstreamHook?.(sessionId);
        },
      });
    },
  };
}

/**
 * 读 openclaw 会话流最近一条**活动**事件的时刻（给失联探测①级台账的喂食口用）。
 *
 * why 包一层而不是让调用方直连：固定「只读、不抛、失败 = null（不编造活性）」的口径，
 *   并显式带上扫描下界（`sinceMs = 受理时刻` ⇒ 更早的旧事件不算本轮活性）。
 *   驱动缺失（状态库读不了）⇒ null ⇒ 调用方不 mark（fail closed，与读口同一条纪律）。
 */
export function readLaunchSessionLastEventAt(input: {
  readonly sessionId: string;
  readonly sinceMs: number;
  readonly nowMs: number;
  /** 状态库路径（缺省按环境解析 `<openclaw-state-dir>/state/openclaw.sqlite`；测试注入）。 */
  readonly dbPath?: string;
  /** 可读性探针（缺省生产实现；测试注入）。 */
  readonly readable?: () => boolean;
}): number | null {
  const readable = input.readable ?? openclawSessionEventsReadable;
  if (!readable()) return null;
  try {
    return readOpenclawLastEventAt({
      dbPath: input.dbPath ?? openclawStateDbPath(),
      sessionId: input.sessionId,
      sinceMs: input.sinceMs,
      nowMs: input.nowMs,
    });
  } catch {
    return null;
  }
}

// ============================================================================
// transport 工厂
// ============================================================================

/**
 * 造一条「明确失败」的 transport（自定义 agent 在 service 侧暂不支持执行时用）。
 * why 不抛异常而是走事件流：传输层的失败语义是 error 事件（runtime 契约），
 *   抛异常会被上层兜底成「CLI 报错」，把「不支持」说成「坏了」—— 原因会失真。
 */
function unsupportedTransport(kind: AgentKind): TaskTransportPort {
  const message = `service 进程暂不支持执行自定义 agent（${kind}）：其执行模板取自注册表，注册表接线尚未归入 service`;
  return {
    spawn: (_prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => ({
      async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
        yield { type: 'error', message, code: 'cli_error' };
      },
    }),
  };
}

/**
 * **service 进程侧的 transport 工厂** —— agent 种类 → 直接 spawn 子进程的 transport。
 * 与渲染侧的差别只有这一处：渲染侧经 cliChat IPC 让 Electron main spawn（chat-transport-bridge），
 *   service 侧在本进程 spawn（cli-transport 的 node-process 工厂，Node 环境自带 child_process）。
 * cli-transport 模块本身零改动 —— 它本来就是注入式、零 Electron 耦合的。
 *
 * 自定义 agent（`custom:<id>`）：其 adapter 要按**注册行模板**动态构造（注册行在主进程 DB 里，
 *   归 A3 存储归一 / A4 gateway 接线），本单不接 —— 如实返回一条失败 transport（原因不失真）。
 *
 * PID namespace 隔离（@since task_244_02）：Linux service worker 拉起的 CLI **默认**关进独立
 *   PID namespace（bwrap 包裹 + 内层守卫自检）—— 真实工厂显式带 `pidNamespace: true`。
 *   非 Linux 由工厂记录可见降级说明并直跑原 CLI。
 *   注入的 fake transport（`deps.createTransport`）不受影响：那是另一条路，本函数不碰。
 *
 * 进程回收边界（@since task_241）：本文件的 `pidNamespace: true` 同时也是**任务级回收边界** ——
 *   每个 spawn 一个独立 ns ⇒ ns 的 init 退出时，内核把 ns 内**所有**进程一起收掉
 *   （含 worker 用 setsid / nohup / double-fork 拉起、已经换了进程组的后代）；
 *   配合 runtime 的**有界 KILL 兜底**（TERM 之后边界仍不退出 ⇒ SIGKILL），
 *   四条终态路径（正常 / 非零 / 取消 / 超时）都不会留下监听端口或孤儿进程。
 *   边界只作用于**本任务自己的 ns** ⇒ owner dev 与并行角色任务不受影响。
 *   真机证据见 `reports/weak-model/task-241.md` 与 `src/app/__tests__/task-process-cleanup.test.ts`。
 *
 * ============ openclaw 的两种执行形态（@since SAC B06a）============
 *   - **缺省（网关路径）**：`openclaw agent --message … --json` 的本地进程只是网关的客户端，
 *     真正干活的 agent run 在网关那边 ⇒ 落不进上面这个 ns，终止后还要显式 `chat.abort`
 *     （cli-transport/adapters/openclaw.ts 的中止钩子）；
 *   - **嵌入式 exec 形态**（service 进程环境 `STRATIX_OPENCLAW_EXEC=1`，见 resolveServiceAdapterOptions）：
 *     `openclaw agent exec` —— agent 循环就是这个 CLI 进程，它起的 shell 是它的子进程 ⇒ **整个 worker
 *     都在这次 spawn 的 ns 里**，终止 = killTree，不需要也不会去打网关。
 *   两种形态由 `options.adapterOptions.exec` 选择；本函数本身对两家一视同仁（同一个工厂、同一个 ns 包裹）。
 */
export function createNodeCliTransportFactory(
  options: NodeCliTransportFactoryOptions = {}
): TaskTransportFactory {
  // —— openclaw 通道「网关形态」的覆盖面提示（@since task_1797563324201_20）——
  //   实测（reports/capability/2026-12-18-deb9fe9f-release-acceptance.md §1.1）：网关形态下
  //   `openclaw agent --message` 只是网关的**客户端**，真正干活的 agent run 跑在
  //   `openclaw-gateway.service` 的 cgroup 内（memory.max=max）⇒ Stratix 侧的隔离组
  //   **只覆盖客户端进程，覆盖不到 worker 本体**。
  //   这里留一条痕（一个工厂一句，不逐轮刷屏）：不许让运维以为「openclaw 通道也被限住了」。
  //   要限住 worker 本体 ⇒ 走**嵌入式 exec 形态**（STRATIX_OPENCLAW_EXEC=1）：agent 循环成了
  //   Stratix 侧的子进程 ⇒ 落进 #211 的隔离组（memory.max 与 CLI 通道一致）。
  let openclawGatewayFormNoted = false;
  return (kind: AgentKind): TaskTransportPort => {
    if (isCustomAgentKind(kind)) return unsupportedTransport(kind);
    // —— 进程树死亡检测的绑定登记处（@since task_1798271535531_83）——
    //   轮 ↔ 进程的一一对应凭据：工厂包装层把 `handle.pid` 绑到本轮的 token 上，
    //   护栏包装层凭 token 找到「这一轮拉起的那个进程」⇒ 并发多轮也不串。
    //   **每个 kind 一份**（transport 按 kind 缓存 ⇒ 同一 kind 的轮次共用这一份登记处）。
    const treeRegistry = createProcessTreeRegistry();
    const transport = createTransportFor(kind, options.adapterOptions ?? {}, {
      // 工厂包一层：拉起成功后登记 pid（**只认本轮 token** ⇒ 死亡取证用的探针命令
      //   （journalctl / dmesg，走同一个工厂但不带 token）不会被登记进来）。
      factory: wrapProcessFactoryWithTreeWatch(
        createNodeProcessFactory({ pidNamespace: true }),
        treeRegistry
      ),
      logger: options.logger,
      // 车道画像（@since task_1797497568569_1）：缺省按 LANE_TABLE 查本 kind 的豁免预算
      //   （显式注入可覆盖）。表里没有的 kind（含全部流式通道与自定义段）laneOf 给不出
      //   预算 ⇒ runtime 走缺省体制，行为逐字节不变；命中行（openclaw × qwen）才换车道体制。
      laneIdleProfileFor: options.laneIdleProfileFor ?? laneProfileForKind(kind),
    });
    // claude-code 通道多一层包装（@since task_1797084849002_14）：
    //   ① 轻量/后台调用（标题 / 压缩 / 子代理）的模型**随主模型** —— 第三方端点下，
    //      CC 若拿自己的内置模型 id 去打后台调用，端点不认 ⇒ 长任务在压缩点即死；
    //   ② 失败原因里只剩 CC 的框架提示（unrecognized_model）⇒ 归因不足 ⇒ 通道级 transient
    //      ⇒ 重试一次（保会话续接），不再把这一轮直接判死。
    //   别的 kind **逐字不变**（包装只对 claude-code 生效）。
    const base =
      kind !== CC_AGENT_KIND
        ? transport
        : wrapCcTransport(transport, { logger: options.logger });
    // —— 进程内续跑前的 WIP 快照（@since task_1798465944196_9 · R3）——
    //   复活接缝（跨重启 restore）之外的续跑缝：追加指令重发（steer mode=restart：中止当前轮
    //   后重发原合同续一轮）、审批续段、模型请求级 / 受理段超时重试 —— 它们**不经 restore**
    //   （同进程走内存租约），但**全部重新经过本工厂的 spawn**（SpawnOptions.workspace 带
    //   同一份租约的 path/branch/baseCommit）⇒ 在这里把工作区压着的脏改动先落一条 WIP 快照
    //   提交，续跑 worker 不再裸看未入册的改动（实测形态：task_1798458602204_9 的两次
    //   steer mode=restart，19:24:56 / 20:23:53，均未先入册）。
    //   干净工作区零提交（一次 git status 收工）；快照失败 fail-open，不挡续跑；
    //   没有托管工作区的轮次（聊天道 / 预热 ping）⇒ 零动作。
    //   不经 spawn 的续跑（openclaw 网关形态 = 会话层内部续跑）在 Stratix 不可达层 ⇒ 够不着，
    //   走 revive-wip-snapshot.ts 的覆盖口径判定件（hold 兜底），不在这里假装覆盖。
    const snapshotted = withReviveWipSnapshotBeforeSpawn(base, {
      logger: options.logger,
      // 工作区路径 ⇒ 任务号：路径形状是 app 层事实（task-workspaces/<taskId>/worktree），
      //   事实源已在同文件的 launchSessionTaskIdOf（同一把尺，不另造一份）。
      taskIdOf: launchSessionTaskIdOf,
    });
    // —— openclaw 型执行体：模型请求级超时 + 1 次重试 + 主动 fail-fast（@since task_1798146320090_35）——
    //   事故（reports/weak-model/2026-12-24.md 样本 1/3/6）：模型请求挂起时**没有任何请求级超时** ——
    //   预热 ping 只证明端点可达，一旦执行体进入，第一个模型请求可以无限期挂着
    //   （openclaw 是缓冲通道 ⇒ 挂起期间 Stratix 侧看到的是「彻底安静」）。
    //   本包装（gateway/service/model-request-timeout.ts）只管 openclaw 型执行体：
    //   请求级窗口到点且**零产出**（输出事件 / 工作区提交 / 会话事件推进三信号皆无）
    //   ⇒ 中止本轮 ⇒ 重试一次 ⇒ 仍挂起就主动 fail-fast（死亡来源链 cat=model_request_timeout）。
    //   别的 kind **逐字不变**（包装只对 openclaw 生效）。
    const guarded = modelRequestTimeoutAppliesTo(kind)
      ? wrapModelRequestTimeoutTransport(snapshotted, {
          logger: options.logger,
          laneRules: LANE_TABLE,
          // 车道预热 ping 的提示词 —— 网关侧靠它认出「这一轮是预热探针」，
          //   从而把「预热已超时中止」这个降级信号记下来（合同验收③）。
          preheatPingPrompts: lanePingPrompts(),
        })
      : base;
    // —— openclaw 受理段快速失败（@since task_1798385895055_1）——插在 mrt **外层**：
    //   事故（2026-12-27 两起，reports/weak-model/2026-12-27.md 样本 1/2）：
    //   task_1798370188483_4 / task_1798371153497_8 被「受理后零事件 = 挂起」判死撤单，
    //   但 openclaw 状态库反转实证：两个会话都在正常干活（_4：190 条事件 94 次工具动作；
    //   _8：24 条事件 12 次 exec 全成）—— 缓冲通道「受理后静默」是健康形态，
    //   probe-dispatch 只看传输流不接探针 ⇒ 盲判（12-26 误杀 task_1798268852485_80 同根因）。
    //   本包装（gateway/service/provision-timeout.ts）只管受理段（首个非 accepted 事件前）：
    //   窗口到点且三信号（输出事件 / 工作区变更 / 会话事件推进）皆零且可读 ⇒ 中止本轮，
    //   合成 error{code:'idle_timeout'} fail-fast（死亡来源链 cat=provision_timeout）；
    //   任一信号命中 ⇒ 解除计时，流逐条透传。预热 ping 不带工作区 ⇒ 天然豁免。
    //   分工：网关形态本单先动手（120s < mrt 180s）；exec 形态缺省 300s 覆盖真实模型冷启动、
    //   冷编译与首次工具调用。mrt 保留请求级重试兜底；m19 是分钟级兜底，判死口径同源（首句 空闲超时：）。
    //   per-task 窗口（@since task_1798591680085_7）：任务合同 provision_timeout_ms ⇒
    //   executionOptionsFor ⇒ SpawnOptions.provisionTimeoutMs ⇒ 包装层**逐轮 spawn** 时优先取它
    //   （包装是工厂级的 —— 每 kind 一次，per-task 值只有 spawn options 带得进来；
    //   事故 task_1798588978752_15 / _20 / _23：qwen 本地 35B 冷启动 120s 三连死，
    //   派单端 idle_timeout_ms=300000 与受理段窗口根本不是同一个东西）。
    //   缺省（任务没点名）：exec=true 用 B06a 真实探针验证过的 300000ms；网关形态与其它任务
    //   仍回落 120000ms。显式 per-task 值优先级不变，idle / 墙钟 / G2 / 失败判据均不碰。
    const provisionGuarded = provisionTimeoutAppliesTo(kind)
      ? wrapProvisionTimeoutTransport(guarded, {
          logger: options.logger,
          ...(options.adapterOptions?.exec === true
            ? { timeoutMs: OPENCLAW_EXEC_PROVISION_TIMEOUT_DEFAULT_MS }
            : {}),
        })
      : guarded;
    // openclaw 通道的网关形态 ⇒ worker 本体不在 Stratix 的隔离组里（留痕，见上面的注释）。
    if (kind === 'openclaw' && options.adapterOptions?.exec !== true && !openclawGatewayFormNoted) {
      openclawGatewayFormNoted = true;
      options.logger?.(
        '[openclaw-cgroup] 网关形态：真正干活的 agent run 跑在 openclaw gateway 服务的 cgroup 内' +
          '（memory.max=max）—— Stratix 侧的隔离组只覆盖 CLI 客户端进程；' +
          '要限住 worker 本体请开 STRATIX_OPENCLAW_EXEC=1（嵌入式 exec 形态：agent 循环是 Stratix 侧子进程）'
      );
    }
    // —— worker 内存限额（@since task_1797552253533_23 · task_188 P0 防损）——
    //   依据 reports/perf/rss-composition-2026-12-18.md §2.5 P0：单元 memory.max=max，
    //   worker 尖峰把单元 peak 推到 4.35 GiB ⇒ 这里把每一轮 worker 关进**独立子 cgroup**
    //   并设 memory.max / memory.high。
    //   口径：
    //     · 限额**不碰 gateway 主进程与既有服务**（受限组只装 worker）；
    //     · 沙箱能力不可用 ⇒ 保持现状不设限，但**留一条事件痕迹**（不可静默）；
    //     · 限额触发（worker 被冻结 / OOM 打死）⇒ 这一轮照**既有**失败/超时语义结算，
    //       本包装只补「为什么死的」留痕，**不发明平行的任务状态**。
    //   缺省配置 = 防尖峰档（memory.max 3 GiB / memory.high 2 GiB），
    //   可经环境变量或 `<dataDir>/worker-cgroup-limit.json` 调整（后者免重启生效）。
    //
    //   —— R2 返修（@since task_1797553535567_29）：包装**只换 spawn** ——
    //   R1 的包装把整条 transport 换成了 `{ spawn }` ⇒ `CliTransport` 上的
    //   `kind` / `binary` / `buildArgs` 全丢 ⇒ 预演口与 argv 合同（task_219）当场破掉
    //   （task-execution-adapter-options.test.ts 五红：`transport.buildArgs is not a function`）。
    //   现在的口径：**cgroup 限额只在最终 spawn 组装层介入** ⇒
    //   `kind` / `binary` / `buildArgs` 从原 transport 原样透传（同一个函数引用），
    //   **adapter options 与 argv 合同逐字不变**。
    const cgroupLimited = wrapTransportWithWorkerCgroupLimit(provisionGuarded, {
      logger: options.logger,
      ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
    });
    // —— 独占会话回执的旁路观测（@since task_1798397883456_16 · openclaw 断流修复）——
    //   装在进程死亡看门狗的**内层**：看门狗是最外兜底，观测面没资格站它外头。
    //   为什么这层必须有：openclaw 缓冲通道整轮零事件 ⇒ 失联探测①②级信号推不进、
    //   恒走③ startedAt 基线 ⇒ 干活的 worker 被 idle_timeout 误杀（事故与链条见包装层注释）。
    //   钩子桥接：mrt / provision 包装层**内**各自转发 `options0.onLaunchSessionId`
    //   ⇒ 它们看不见外层挂的钩子（闭包里的 options0 是**自己**收到的 options）。
    //   本层把它们包在**里面** ⇒ mrt/provision 在更内层重新挂钩时，转发链会逐层送到
    //   本层的钩子 ⇒ 三家各拿一份回执，谁也不截谁的胡。
    //   缺省（没给 onLaunchSessionSignal）⇒ 不包 ⇒ 产物与本改动之前**逐字一致**。
    const observed =
      options.onLaunchSessionSignal !== undefined
        ? wrapTransportWithLaunchSessionWatch(cgroupLimited, options.onLaunchSessionSignal)
        : cgroupLimited;
    // —— 进程树死亡检测（@since task_1798271535531_83 · mission_67）——
    //   装在**最外层**：它是最后一道兜底 —— 传输层自己都卡住（进程没了、终局事件不来）时，
    //   由它判死并把这一轮落 failed（死因分类 process_died），走既有失败收尾
    //   （角色立即空闲 / WIP 名额当场归还 / 排队任务可接力）。
    //   健康路径逐字不变（事件流原样上送）；判不了（没绑上 pid / 探针读不到）⇒ 一律不判。
    const watched = wrapTransportWithProcessDeathWatchdog(observed, {
      registry: treeRegistry,
      ...(options.logger ? { logger: options.logger } : {}),
    });
    // —— git 目录沙箱只读告警（@since task_1798577558521_1 · mission_1798572043428_48 落件 b）——
    //   **只对 dsh 通道生效**（该通道 worker 沙箱双层 bwrap 的可写根 = 工作区 + 合同 extra_rw_paths
    //   + /tmp，不含任务 git 目录 ⇒ worker 内 git commit / fetch 撞 EROFS —— 实证与根因链见
    //   reports/weak-model/task_1798577558521_1）。别的 kind **不包** ⇒ 产物与本改动之前逐字一致。
    //   告警事实源 = 任务工作区登记处（entry.gitDirSandboxNotice，prepare 探测 git 目录形态后落下）；
    //   dataDir 没给（注入 transport 的测试路径）⇒ 不包（读口无从谈起）。装在版本门**外层**：
    //   最终 prompt = 告警 + bootstrap 块 + 原 prompt —— 告警在最前，版本门标记逻辑不受影响
    //   （它只认自己 bootstrap 块的防重标记，两个包装互不干扰）。
    const noticeDataDir = options.dataDir;
    if (kind !== 'dsh' || noticeDataDir === undefined) {
      return wrapTransportWithWorkerVersionGate(watched);
    }
    return wrapTransportWithWorkerVersionGate(
      wrapTransportWithGitDirSandboxNotice(watched, {
        readNotice: async (taskId) => {
          const entries = await readTaskWorkspaceRegistry(noticeDataDir);
          const hit = entries.find((entry) => entry.taskId === taskId && entry.state === 'active');
          return hit?.gitDirSandboxNotice ?? null;
        },
        taskIdOf: launchSessionTaskIdOf,
      }),
    );
  };
}

export function workerVersionGatePrompt(repoRoot: string): string {
  return [
    '<stratix-worker-bootstrap>',
    `开工第一步执行 \`node ${path.join(repoRoot, 'bin', 'stratix.js')} version --json\` 自检；退出码非 0 时停止后续动作，按 worker 失败协议回报，不执行 brief。`,
    '`stratix --help` 的输出即你的全部能力；未列出的命令不属于你，即使可执行也勿调用。干活随手报进度，卡住就提问，完成前自验。',
    '</stratix-worker-bootstrap>',
  ].join('\n');
}

export function workerPromptWithVersionGate(prompt: string, workspacePath: string | null | undefined): string {
  if (!workspacePath || prompt.includes('<stratix-worker-bootstrap>')) return prompt;
  return `${workerVersionGatePrompt(resolveRepoRootForMcpBin())}\n\n${prompt}`;
}

export function wrapTransportWithWorkerVersionGate(transport: TaskTransportPort): TaskTransportPort {
  return {
    ...transport,
    spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
      return transport.spawn(workerPromptWithVersionGate(prompt, options?.workspace?.path), options);
    },
  };
}

/** git 目录沙箱只读告警的**传输层装配选项**（@since task_1798577558521_1）。 */
export interface GitDirSandboxNoticeTransportOptions {
  /**
   * 任务号 → 告警文案读口（缺省没有告警 = null）。实现侧读任务工作区登记处
   * （entry.gitDirSandboxNotice，prepare 探测 git 目录形态后落下）；读不到 / 条目不在 ⇒ null。
   */
  readonly readNotice: (taskId: string) => Promise<string | null>;
  /** 本轮工作区路径 → 任务号（与失联探测的 {@link launchSessionTaskIdOf} 同一把尺）。 */
  readonly taskIdOf: (workspacePath: string | null | undefined) => string | null;
}

/**
 * **git 目录沙箱只读告警包装层**（@since task_1798577558521_1 · mission_1798572043428_48 根因落件 b）：
 *
 * 实证：DSH 通道的 worker 沙箱（双层 bwrap）可写根 = 任务工作区 + 合同 extra_rw_paths + /tmp，
 * **不含任务 git 目录** ⇒ worker 内 git commit / fetch 撞 EROFS；prepare 已把形态告警随登记处
 * 落盘（entry.gitDirSandboxNotice），本层把它**按通道拼进 worker prompt** —— 消费面在传输层，
 * 因为租约接口（task-workspace-lifecycle.ts）与本文件是两条构造链，告警走登记处才是单一事实源。
 *
 * 零行为变更口径：
 *   - 只换 spawn（`kind` / `binary` / `buildArgs` 不经本层 —— 换整个 transport 会丢 buildArgs
 *     破 argv 合同，包装用 `{...transport, spawn}` 形状，与版本门同款）；
 *   - 只对本层判出「有告警」的首轮 prepend（防重：prompt 已含告警标记的续轮 / steer 重发
 *     **原样透传**，不叠两遍）；没读到告警（null）⇒ prompt 一字不变；
 *   - 事件流逐字节透传；读口抛错按「没有告警」落（fail-open，不阻断执行面）；
 *   - 告警按 taskId 缓存（有界 512，超界丢最旧）—— 正常轮零登记处读；缓存未命中时经
 *     异步生成器桥接（spawn 契约是同步返回迭代器，等待读口期间事件一个不发）。
 */
export function wrapTransportWithGitDirSandboxNotice(
  transport: TaskTransportPort,
  options: GitDirSandboxNoticeTransportOptions,
): TaskTransportPort {
  // 有界缓存（PERFORMANCE_GUIDELINES：不许无限增长）—— taskId 是每任务一条的小键，
  //   超界整体清空即可（代价 = 那一轮多读一次登记处，正确性不变）。
  const noticeCache = new Map<string, string | null>();
  const readNoticeSafe = async (taskId: string): Promise<string | null> => {
    const cached = noticeCache.get(taskId);
    if (cached !== undefined) return cached;
    let notice: string | null = null;
    try {
      notice = await options.readNotice(taskId);
    } catch {
      notice = null;
    }
    if (noticeCache.size >= 512) noticeCache.clear();
    noticeCache.set(taskId, notice);
    return notice;
  };
  return {
    ...transport,
    spawn(prompt: string, spawnOptions?: SpawnOptions): AsyncIterable<TransportEvent> {
      const taskId = options.taskIdOf(spawnOptions?.workspace?.path);
      // 无工作区轮（预热 ping / 裸会话）⇒ 与告警无关，原样透传。
      if (taskId === null) return transport.spawn(prompt, spawnOptions);
      // 已带告警的 prompt（steer / 重启重发同一 prompt）⇒ 不叠两遍。
      if (prompt.includes(WORKTREE_GIT_DIR_SANDBOX_NOTICE)) return transport.spawn(prompt, spawnOptions);
      const cached = noticeCache.get(taskId);
      if (cached !== undefined) {
        return cached === null
          ? transport.spawn(prompt, spawnOptions)
          : transport.spawn(`${cached}\n\n${prompt}`, spawnOptions);
      }
      // 缓存未命中：读口是异步的 ⇒ 用异步生成器桥接（spawn 必须同步返回迭代器；
      //   等待读口期间不产任何事件，事件流从读口落定后才逐字节透传）。
      const bridged = async function* (): AsyncIterable<TransportEvent> {
        const notice = await readNoticeSafe(taskId);
        const effective = notice === null ? prompt : `${notice}\n\n${prompt}`;
        yield* transport.spawn(effective, spawnOptions);
      };
      return bridged();
    },
  };
}

/**
 * **车道预热 ping 的提示词清单**（@since task_1798146320090_35）——
 *   供网关侧的模型请求护栏认出「这一轮是预热探针」（⇒ 记下降级信号）。
 *
 * why 从车道表取而不是抄一份常量：车道表是预热档案的**唯一真相源**（ping 提示词、
 *   ping 窗口都在那儿）—— 抄一份必然漂移，漂移了护栏就认不出预热轮。
 */
function lanePingPrompts(): readonly string[] {
  const prompts: string[] = [];
  for (const rule of LANE_TABLE) {
    const prompt = rule.warmup?.pingPrompt;
    if (prompt !== undefined && prompt.length > 0) prompts.push(prompt);
  }
  return prompts;
}

// ============================================================================
// service 侧 adapter 配置的来源（@since task_219）
// ============================================================================

/** service 侧 adapter 配置的来源（都可注入，便于单测）。 */
export interface ServiceAdapterOptionsSources {
  /** 缺省 process.env。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * Stratix 数据目录；给了就把 dsh 覆盖层放在 `<dataDir>/dsh`、
   * openclaw exec 形态的 `TMPDIR` 钉在 `<dataDir>/tmp`（@since SAC B06a）。
   */
  readonly dataDir?: string;
  readonly logger?: (line: string) => void;
}

// ============================================================================
// openclaw 嵌入式 exec 形态的开关（@since SAC B06a）
// ============================================================================

/**
 * 开关环境变量名（SAC B06a）：openclaw 通道改走**嵌入式** `openclaw agent exec`。
 * 值为 `1` 才开；不设 / 留空 / 其它取值都走缺省的网关路径（行为不变）。
 */
export const OPENCLAW_EXEC_ENV_VAR = 'STRATIX_OPENCLAW_EXEC';

/** {@link parseOpenclawExecSwitch} 的结果（形状照 cli-transport 的 `parseDshRunner`）。 */
export type OpenclawExecSwitchParseResult =
  | { readonly ok: true; readonly enabled: boolean }
  | { readonly ok: false; readonly error: string };

/**
 * 解析 `STRATIX_OPENCLAW_EXEC`（**纯函数**，不读环境 —— 取值由调用方传进来）：
 * 缺省 / 空白 ⇒ 关；`1`（首尾空白不计）⇒ 开；其它 ⇒ 失败（错误文案只说规则，**不回显取值**）。
 *
 * why 只认 `1`：这是「worker 跑在哪」的形态开关（网关侧 run ⇄ 引擎子进程），`true` / `yes` / `on`
 *   这类写法各人理解不一；认错了就是把任务悄悄送进了另一种执行形态。拿不准的取值一律当「没开」并告警。
 */
export function parseOpenclawExecSwitch(value: string | undefined): OpenclawExecSwitchParseResult {
  if (value === undefined || value.trim().length === 0) return { ok: true, enabled: false };
  if (value.trim() === '1') return { ok: true, enabled: true };
  return { ok: false, error: '开关取值非法 —— 只许 1（开）；不设或留空 = 关（走网关路径）' };
}

/**
 * **派单参数层**的 env 名（@since task_1797807603173_21）：
 * `STRATIX_PREHEAT_DEGRADE_ALLOWED=1` ⇒ 车道预热探针如实报败时**降级放行**（不拒派）。
 * 缺省 / 留空 / 其它取值 ⇒ **关**（预热失败即拒派）。
 *
 * why 这一层走 env（而不是 core 的任务字段）：逐单覆盖要动 core 的任务契约
 * （`core/types` 的 CharacterTask + `core/task` 的派单面），不在本单写域；
 * 这一层要的是**服务级**的派单参数 —— env 是仓内既有的组合根口径
 * （如 `STRATIX_RATE_LIMIT_QUOTA_GROUPS` / `STRATIX_OPENCLAW_EXEC`）。
 */
export const PREHEAT_DEGRADE_ALLOWED_ENV_VAR = 'STRATIX_PREHEAT_DEGRADE_ALLOWED';

/**
 * 解析派单参数层的 env 取值（**纯函数**，不读环境 —— 取值由调用方传进来）：
 * 缺省 / 空白 ⇒ 关；`1`（首尾空白不计）⇒ 开；其它取值 ⇒ **当没开**（不报错 ——
 * 这一层的缺省语义是「关 ⇒ 预热失败即拒派」，认错成开会把失败派单放出去，认错成关最多多拒一次）。
 */
export function parsePreheatDegradeAllowed(value: string | undefined): boolean {
  if (value === undefined) return false;
  return value.trim() === '1';
}

/**
 * 仓内 MCP stdio 入口的**缺省命令解析**（@since task_1797613062251_3）：
 * 本模块与 bin/stratix-mcp.js 同仓 ⇒ 用 `__dirname` 相对推导仓根 ——
 *   源码布局（src/stratix-gateway/service）与构建布局（dist/stratix-gateway/service）
 *   上溯三层都是仓根，bin 入口自己再按 `__dirname` 找 src/dist（worker 进程不依赖启动 cwd）。
 * why 不用 process.cwd()：service 可能从任意目录启动（systemd / Electron 主进程），cwd 不可靠。
 */
function resolveRepoRootForMcpBin(): string {
  return path.resolve(__dirname, '..', '..', '..');
}

/**
 * 「车道 kind ⇒ requiredEnv 列表」的 Node 侧实现（@since task_1797997653695_18）——
 *   与 gateway `mcp/tools/task.ts` 的 `requiredEnvForAssignment` **同源同口径**（含
 *   dsh 端点解析出 `apiKeyEnv` 的那条支路），逐字照抄语义。
 *
 * why 实现在这里（组合根装配处）而不是 task-service 里：`manifestForKind` 住在
 *   `cli-transport/manifest`，它会实例化 adapter 工厂 ⇒ 把 `cli-transport/adapters/*`
 *   整层（fs/path/os/crypto）拖进依赖图；而 task-service 在浏览器 client 静态 import 图上
 *   （main-entry.ts → task-service.ts）—— R2 的静态 import 踩红两套门禁（vite build 的
 *   fs externalize + client 图 70 条 Node builtin 边）。这份事实 Node 侧合法、app 侧又禁
 *   import gateway ⇒ 按既有「读者自建」先例（同 `createDispatchPolicyService` /
 *   `createNodeCapabilityStore`）在装配处实现，经 deps 窄口 `cliEnvManifest` 注入。
 */
function requiredEnvForKind(
  agentKind: AgentKind | null,
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly string[] {
  if (agentKind === null || !(AGENT_KINDS as readonly AgentKind[]).includes(agentKind)) return [];
  if (agentKind === 'dsh') {
    const rawEndpoint = env[DSH_MODEL_ENDPOINT_ENV_VAR];
    if (rawEndpoint !== undefined && rawEndpoint.trim().length > 0) {
      const parsed = parseDshModelEndpoint(rawEndpoint);
      // 解析结果登记进进程级快照（@since task_1798214428791_27，纯观测；失败仍按既有分支走出厂回退）。
      noteDshModelEndpointParseResult(parsed);
      if (parsed.ok) return [parsed.endpoint.apiKeyEnv];
    }
  }
  return manifestForKind(agentKind as BuiltinAgentKind).requiredEnv;
}

/**
 * 从 service 进程环境解析各家 adapter 的**进程级配置**（@since task_219；dsh 两项 + openclaw 的 exec 开关）。
 *
 * 四个环境变量（都可选）：
 *   - `STRATIX_DSH_MODEL_ENDPOINT` = 端点配置的 **JSON 串**（模型路由 / baseURL / api / apiKeyEnv …）；
 *   - `STRATIX_DSH_RUNNER` = `npx`（缺省）| `local`（直接跑 PATH 上的 dsh）；
 *   - `STRATIX_DSH_MCP_CLIENT` = MCP client 配置的 **JSON 串**（serverName 必填；command / args /
 *     env / cwd 可选 —— **缺省命令** = mise global node 跑仓内 bin/stratix-mcp.js --transport stdio，
 *     @since task_1797613062251_3）；
 *   - `STRATIX_OPENCLAW_EXEC` = `1` ⇒ openclaw 走嵌入式 `openclaw agent exec`（SAC B06a，见下）。
 *
 * 口径：
 *   - 一个都没配 ⇒ 返回 `{}`（调用方拿到的参数与 task_219 之前**逐字相同**）；
 *   - 端点配置**非法** ⇒ 告警 + **不配端点**（让 dsh 用出厂路由 ⇒ 没有 DeepSeek 凭据就如实
 *     `MISSING_CREDENTIAL`，不吞错也不假装配好了）；
 *   - 告警文案里**不许出现原始 JSON**（配置串里可能混着密钥 —— 解析器本身也不回显值）。
 *
 * ============ openclaw 嵌入式 exec 形态（@since SAC B06a）============
 * 开关打开 ⇒ 给 adapter 两个键（只对 openclaw 生效 —— 别的 adapter 不读它们）：
 *   - `exec: true`：argv 改走 `openclaw agent exec`，agent 循环成了引擎的子进程（落在这次 spawn 的
 *     bwrap PID namespace 里），工具面按次收窄 —— 拼法与解析都在 cli-transport/adapters/openclaw.ts；
 *   - `tmpDir: <dataDir>/tmp`：钉给子进程的 `TMPDIR`（上游每次在它下面 `mkdtemp` 临时状态目录；
 *     adapter 的 prepare 负责把目录建出来）。没给数据目录 ⇒ 不钉。
 * 开关**取值非法** ⇒ 告警 + **按关处理**（走缺省网关路径）—— 不猜用户想不想开。
 */
export function resolveServiceAdapterOptions(
  sources: ServiceAdapterOptionsSources = {}
): CliAdapterOptions {
  const env = sources.env ?? process.env;
  const logger = sources.logger ?? (() => { /* 缺省静默 */ });
  const result: {
    dshRunner?: DshRunner;
    dshModelEndpoint?: DshModelEndpoint;
    dshMcpClient?: DshMcpClientConfig;
    dshPatchDir?: string;
    claudeMcpClient?: ClaudeMcpClientConfig;
    claudeMcpConfigDir?: string;
    exec?: boolean;
    tmpDir?: string;
  } = {};

  // —— 运行器（npx / local）——
  const rawRunner = env[DSH_RUNNER_ENV_VAR];
  if (rawRunner !== undefined && rawRunner.trim().length > 0) {
    const parsed = parseDshRunner(rawRunner);
    if (parsed.ok) {
      result.dshRunner = parsed.runner;
    } else {
      logger(
        `[task-execution] ${DSH_RUNNER_ENV_VAR} 配置无效，dsh 按缺省运行器（npx）运行：${parsed.error}`
      );
    }
  }

  // —— 模型端点（进程级；配了就经 --patch 覆盖层切默认模型）——
  const rawEndpoint = env[DSH_MODEL_ENDPOINT_ENV_VAR];
  if (rawEndpoint !== undefined && rawEndpoint.trim().length > 0) {
    const parsed = parseDshModelEndpoint(rawEndpoint);
    // 解析结果登记进进程级快照（@since task_1798214428791_27，纯观测；失败仍按既有分支
    // 告警 + 不配端点 —— dsh 按出厂路由运行，回退行为一个字不改）。
    noteDshModelEndpointParseResult(parsed);
    if (parsed.ok) {
      result.dshModelEndpoint = parsed.endpoint;
    } else {
      logger(
        `[task-execution] ${DSH_MODEL_ENDPOINT_ENV_VAR} 配置无效，dsh 按出厂路由运行：${parsed.error}`
      );
    }
  }

  // —— 覆盖层落点：跟着数据目录走（便于运维查看 / 清理）——
  if (sources.dataDir) result.dshPatchDir = path.join(sources.dataDir, 'dsh');

  // —— dsh MCP client（@since task_1797613062251_3；配了就在端点层之后再推一段 --patch）——
  //   JSON 只给 serverName ⇒ 补**缺省命令**：用本仓 node 跑仓内 stdio 入口
  //   （bin/stratix-mcp.js --transport stdio，bin 入口按 __dirname 找 src/dist，
  //   worker 进程不依赖启动 cwd），工具可见面由服务端 WORKER_MCP_TOOL_NAMES 裁决。
  //   显式给 command / args / env / cwd ⇒ 原样透传（不叠缺省）。
  //   取值非法 ⇒ 告警 + **不配**（dsh 按今天一样跑，无 MCP 工具面）—— 不吞错也不假装配好了。
  const rawMcpClient = env[DSH_MCP_CLIENT_ENV_VAR];
  if (rawMcpClient !== undefined && rawMcpClient.trim().length > 0) {
    const parsed = parseDshMcpClient(rawMcpClient);
    if (parsed.ok && parsed.config) {
      const config = parsed.config;
      const dshBinDir = resolveDshGlobalNodeBinDir();
      result.dshMcpClient = {
        serverName: config.serverName,
        // 缺省命令 = mise global node 跑仓内 bin 入口（node 在子进程 PATH 的最前段，见 adapter 的
        //   prepare —— 它把 dshGlobalNode bin 目录垫在 PATH 最前）。
        command: config.command ?? path.join(dshBinDir, 'node'),
        args: config.args ?? [path.join(resolveRepoRootForMcpBin(), 'bin', 'stratix-mcp.js'), '--transport', 'stdio'],
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
      };
    } else if (parsed.ok) {
      // config = null 只在空白输入出现 ⇒ 上面 trim 分支已排除，走不到这里；按不配处理。
    } else {
      logger(
        `[task-execution] ${DSH_MCP_CLIENT_ENV_VAR} 配置无效，dsh 按无 MCP 工具面运行：${parsed.error}`
      );
    }
  }

  // —— Claude Code 车道的 MCP client（@since task_1797781999698_38；mission_1797776848820_17 ③）——
  //   与 dsh 那层同一款机制、同一份校验（形状一样），只是落点按 CC 认得的 `--mcp-config` 走。
  //   JSON 只给 serverName ⇒ 补**缺省命令**：用本仓 node 跑仓内 stdio 入口
  //   （bin/stratix-mcp.js --transport stdio）—— 工具可见面由服务端 WORKER_MCP_TOOL_NAMES 裁决。
  //   取值非法 ⇒ 告警 + **不配**（CC 按今天一样跑，无 MCP 工具面）—— 不吞错也不假装配好了。
  const rawClaudeMcpClient = env[CLAUDE_MCP_CLIENT_ENV_VAR];
  if (rawClaudeMcpClient !== undefined && rawClaudeMcpClient.trim().length > 0) {
    const parsed = parseClaudeMcpClient(rawClaudeMcpClient);
    if (parsed.ok && parsed.config) {
      const config = parsed.config;
      const nodeBinDir = resolveDshGlobalNodeBinDir();
      result.claudeMcpClient = {
        serverName: config.serverName,
        command: config.command ?? path.join(nodeBinDir, 'node'),
        args: config.args ?? [path.join(resolveRepoRootForMcpBin(), 'bin', 'stratix-mcp.js'), '--transport', 'stdio'],
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
      };
      // 覆盖层落点：跟着数据目录走（便于运维查看 / 清理）。
      if (sources.dataDir) result.claudeMcpConfigDir = path.join(sources.dataDir, 'claude');
    } else if (parsed.ok) {
      // config = null 只在空白输入出现 ⇒ 上面 trim 分支已排除，走不到这里；按不配处理。
    } else {
      logger(
        `[task-execution] ${CLAUDE_MCP_CLIENT_ENV_VAR} 配置无效，Claude Code 按无 MCP 工具面运行：${parsed.error}`
      );
    }
  }

  // —— openclaw 嵌入式 exec 形态（@since SAC B06a）——
  //   取值非法 ⇒ 告警 + 按关处理（不配 exec / tmpDir）；合法且为 1 ⇒ 打开，并把 TMPDIR 钉到数据目录下
  //  （上游每次在 TMPDIR 下 mkdtemp 临时状态目录：落在数据目录里，运维看得到、清得掉，不混进宿主 /tmp）。
  const parsedExec = parseOpenclawExecSwitch(env[OPENCLAW_EXEC_ENV_VAR]);
  if (!parsedExec.ok) {
    logger(
      `[task-execution] ${OPENCLAW_EXEC_ENV_VAR} 配置无效，openclaw 按缺省网关路径运行：${parsedExec.error}`
    );
  } else if (parsedExec.enabled) {
    result.exec = true;
    if (sources.dataDir) result.tmpDir = path.join(sources.dataDir, 'tmp');
  }

  return result;
}

// ============================================================================
// 执行环
// ============================================================================

/**
 * 装一个**跑在 service 进程里**的任务执行环。
 *
 * 与渲染侧的唯一差别：transport 工厂的来源（这里直接 spawn 子进程）；
 *   执行语义（FIFO / 并发 1 / 守门 / 相位回报 / 审批门 / 取消纪律）全部来自同一份
 *   app/services/task-service.ts —— 不复制、不分叉（见文件头禁止事项①）。
 *
 * 注意 start() 的时机：必须在 core runtime 启动**之后**调 —— task.queued 事件由 runtime
 *   处理命令时发出，晚订阅会漏掉启动前那一批（对启动前派发的任务无害：没有人跑它们）。
 */
export function createServiceTaskExecution(deps: ServiceTaskExecutionDeps): TaskService {
  const dataDir = deps.dataDir ?? resolveRuntimePaths().dataDir;
  /**
   * **派单参数层**的生效值（@since task_1797807603173_21）：
   *   组合根显式给的 `deps.preheatDegradeAllowed` 优先（显式 false ⇒ 就是关）；
   *   没给 ⇒ 读 env（`STRATIX_PREHEAT_DEGRADE_ALLOWED=1` ⇒ 开；其它 ⇒ 关）。
   *
   * 缺省是**关** ⇒ 车道预热探针如实报败即拒派（验收 §1 的缺省口径）。
   */
  const preheatDegradeAllowed =
    deps.preheatDegradeAllowed ?? parsePreheatDegradeAllowed(process.env[PREHEAT_DEGRADE_ALLOWED_ENV_VAR]);
  const rescueTaskArtifacts = deps.rescueTaskArtifacts ?? createNodeTaskArtifactRescue({
    dataDir,
    logger: deps.logger,
  });
  /**
   * 审批续段的持久记录 store（@since task_249 / AGENT-AUTOLOOP P0-1）。
   *
   * why 生产**必须**接真实现：service 进程才是真正跨重启的那一侧 ——
   *   渲染进程关了 / service 重启后，计划轮的挂单上下文（kind / session / 引用块 /
   *   worktree 租约）全在内存里 ⇒ 批准时没人能续发。
   *   落盘目录 = <dataDir>/task-continuations（与 task-workspaces 登记处同源、互不覆盖）。
   * 显式注入优先（单测 / 嵌入方可换成内存实现）—— 注入什么就用什么，不偷偷换。
   */
  const continuationStore =
    deps.continuationStore ??
    createNodeTaskContinuationStore({
      dataDir,
      ...(deps.logger ? { logger: deps.logger } : {}),
    });
  /**
   * 编组任务收尾台账（@since task_1797631872009_1 核心机制；本单 R2 接生产）：
   *   写口 —— core 终态迁移（done / cancelled）落地这一拍落一行
   *     （<dataDir>/mission-settlements.jsonl，只追加）；
   *   读口 —— 聚合关单门对「被名册挤出」的子任务问它（有收尾记录 ⇒ 已结算；没有 ⇒ 仍挡门）。
   *
   * why 生产**必须**接：上一轮只交付了机制与 app 端口（那份合同禁写 gateway），组合根没人传
   *   `deps.missionSettlementLedger` ⇒ 发版实测台账文件未创建、存量挤出子任务仍挡门
   *   （mission_1796617743715_1）。缺省接线与 continuationStore 同款：
   *   `deps.missionSettlementLedger ?? createNodeMissionSettlementLedger({ dataDir, seed })`，
   *   显式注入优先（单测 / 嵌入方可换内存实现）—— 注入什么就用什么，不偷偷换。
   * seed = 当前快照里**早已终态**（done / cancelled）的 missions —— 台账晚于名册启用，
   *   存量被挤出的子任务只有从这里才拿得到放行证据；节点侧只补台账缺的 (missionId, phase)
   *   键 ⇒ 同快照重启 / 重复创建零重复行（幂等回填）。
   */
  // R3（@since task_1797639092291_1）诚实化：boot 时 store 起手 missions = []，而执行环在
  //   world 恢复**之前**构造 ⇒ 构造期 seed 恒空（真机 journal 实证：接线日志在、jsonl 不在）。
  //   构造期快照里**已有**终态条 ⇒ 走原 seed 路径（行为不变，wrapper 的旗子也置真 ⇒ 不再触发）；
  //   **没有** ⇒ 不传 seed（文件不建），日志如实说「等载入后补种」，把补种交给 wrapper 在
  //   首次读口（聚合关单门问证据）这一拍做 —— 节点 reseed 只补缺键，幂等、零重复行。
  const missionSettlementLedger = deps.missionSettlementLedger
    ? deps.missionSettlementLedger
    : (() => {
        const terminalSettlementFacts = terminalSettlementInputs(
          deps.store.getState().missions ?? []
        );
        const nodeMissionSettlementLedger = createNodeMissionSettlementLedger({
          dataDir,
          ...(terminalSettlementFacts.length > 0 ? { seed: terminalSettlementFacts } : {}),
        });
        deps.logger?.(
          terminalSettlementFacts.length > 0
            ? `[task-execution] 收尾台账已接线（${path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME)}）；` +
              '旧档终态已按当前快照回填（幂等）'
            : `[task-execution] 收尾台账已接线（${path.join(dataDir, MISSION_SETTLEMENT_FILE_NAME)}）；` +
              '构造期快照未载入（无终态事实，未落文件），等载入后补种（首次读口触发，幂等）'
        );
        return wrapMissionSettlementLedgerWithLazyReseed({
          port: nodeMissionSettlementLedger,
          store: deps.store,
          onReseed: (count) => {
            deps.logger?.(
              `[task-execution] 收尾台账迟到补种完成（${count} 条终态事实，幂等只补缺键）`
            );
          },
        });
      })();
  /**
   * 编组任务**归档条目**（@since task_1798562255951_13 · mission_1798562221891_15）——
   *   写口：core 的终态迁移落地那一拍把名册条目追加归档（<dataDir>/mission-archive.jsonl，
   *   只追加、一行一条）—— 补上被名册挤出后彻底丢掉的那半（title / brief 建单值 / unitIds /
   *   dependsOn / parentId / createdAt）。
   *
   * why 在这里接线（与收尾台账**同一处组合根**）：落盘实现住在**服务侧**（带 fs 静态 import，
   *   不能由 core / 渲染侧创建），而 mission manager 在组合根里构造 —— 两者不在同一条构造链上
   *   ⇒ 走 core 的模块级登记处（core/mission/archive.ts），缺省问登记处、没登记 ⇒ 不写归档
   *   （命令行为与此前逐字一致）。
   *
   * why 绝不进裁决路径：归档面是**纯只读旁路**（读回与关单不同源 —— 关单读的是收尾台账）。
   */
  setMissionArchive(
    createNodeMissionArchive({
      dataDir,
    })
  );
  deps.logger?.(
    `[task-execution] 名册归档已接线（${path.join(dataDir, MISSION_ARCHIVE_FILE_NAME)}）；` +
      '终态迁移那一拍追加一行（补挤出后丢掉的那半）'
  );
  /**
   * 外部归宿读口（@since task_1798116805342_53 · mission_1798093192502_34）——
   *   跨仓收割型交付（实物收割进外部仓、交付分支依法不并回本仓 master）的关单出口。
   *
   *   两个证据源：① gateway 废弃台账（<dataDir>/delivery-discards.json）里这条交付已被宣告废弃；
   *   ② world 态里编组任务上的「外部归宿」检查点（点名任务 + 外部仓 + 外部提交）。
   *   两者齐备 ⇒ 血统门放行这条交付（不算越线），关单留痕写进外部仓 + 外部提交（可审计）。
   *
   * why 在这里接线（与收尾台账同款理由）：证据（废弃台账 + world 态）与 dataDir 都住在**服务侧**，
   *   而 mission manager 在组合根里构造 —— 两者不在同一条构造链上 ⇒ 走 core 的模块级登记处
   *   （core/mission/settlement.ts），缺省问登记处、没登记 ⇒ 血统门行为与此前逐字一致。
   */
  setMissionExternalHomeReader(
    createMissionExternalHomeReader({
      readDiscardedTaskIds: () => new Set(readDeliveryDiscardsSync(dataDir).records.keys()),
      listMissions: () => deps.store.getState().missions ?? [],
    })
  );
  return createTaskService({
    getState: () => deps.store.getState(),
    resolveCharacter: deps.resolveCharacter,
    taskManager: deps.taskManager,
    createTransport:
      deps.createTransport ??
      createNodeCliTransportFactory({
        logger: deps.logger,
        // service 进程环境里的进程级 adapter 配置（@since task_219：dsh 的模型端点 / 运行器；
        // @since SAC B06a：openclaw 的嵌入式 exec 开关）。
        // 一个都没配 ⇒ 这里是 `{}` ⇒ adapter 参数与 task_219 之前逐字相同。
        adapterOptions: resolveServiceAdapterOptions({ dataDir, logger: deps.logger }),
        // worker 内存限额的运行时配置文件落点（<dataDir>/worker-cgroup-limit.json）。
        dataDir,
        // 独占会话回执的旁路观测（@since task_1798397883456_16）：给了才传 ——
        //   失联探测①级活动台账的信号源（boot 经它喂 activityFeed；缺省不观测）。
        ...(deps.onLaunchSessionSignal ? { onLaunchSessionSignal: deps.onLaunchSessionSignal } : {}),
      }),
    persistTask: deps.persistTask,
    // 阻塞提问超时（@since SAC FIX2 · F-03）：给了才传，缺省由 task-service 回落 4 小时。
    ...(deps.questionTimeoutMs !== undefined ? { questionTimeoutMs: deps.questionTimeoutMs } : {}),
    // 严格落库口（@since SAC A1）：拉取式任务认领的「同步落库成功后才回执」靠它（缺省 ⇒ 尽力落一次）。
    ...(deps.persistTaskStrict ? { persistTaskStrict: deps.persistTaskStrict } : {}),
    // 作用域凭据口（@since SAC A3 × A1 接线）：拉取式认领成功后签发 `st_…` 作用域令牌；
    // 与 MCP 中央 scope guard 校验用的是组合根给的**同一个实例**（缺省 ⇒ 回执的 scope_token 为 null）。
    ...(deps.taskClaimCredentials ? { taskClaimCredentials: deps.taskClaimCredentials } : {}),
    // 会话域写入面（@since v3.43，task_093）：任务收尾时记 task_run / mission_run 会话（LITE 两事件）。
    sessions: deps.sessions,
    onTaskSettled: deps.onTaskSettled,
    onMissionSettled: deps.onMissionSettled,
    // pull 实耗与 push/wake 落同一本账；显式注入优先，append 自吞错误只 warn。
    onPullRoundUsage:
      deps.onPullRoundUsage ??
      createUsageLedger({
        dataDir,
        warn: deps.logger ?? ((line: string): void => console.warn(line)),
      }).append,
    // 基础设施相位失败的编组留痕（@since task_1797096446632_29）：工作区创建失败 ⇒
    //   任务如实 failed，但**不**把编组任务打成 cancelled（留在原相位，可重派）。
    //   给了才传（缺省 ⇒ 组合根自己接默认实现，见 stratix-service.ts）。
    ...(deps.onMissionInfrastructureFailure
      ? { onMissionInfrastructureFailure: deps.onMissionInfrastructureFailure }
      : {}),
    // 编组任务存在性读口（@since v3.8 / task_143）：任务收尾时标出"回报落空"，
    //   让 mission_run 会话的收尾原因如实写明（回报去向可追踪）。
    missionExists: deps.missionExists,
    // 标题回写（@since v3.11，task_155）：worker 首轮回报给出标题 → 写回任务单
    //   （占位「生成中…」→ 生成值）。端口在组合根接（stratix-service.ts）。
    missionTitle: deps.missionTitle,
    onMissionTitle: deps.onMissionTitle,
    // 通道病自动改道「真换道」（@since task_1797474456779_50）：编组域窄口 ——
    //   派单 / 取活入口把「待复核且等改道」的编组真换道（派下一优先 unit）时，
    //   经它回 running（既有 reopen 路径）并留一条审计检查点。给了才传（缺省 ⇒ 扫描关闭）。
    ...(deps.missionReassign ? { missionReassign: deps.missionReassign } : {}),
    pushNotice: deps.pushNotice,
    // —— 车道预热失败后的降级放行：两层 opt-in（@since task_1797807603173_21）——
    //   - **dispatch-policy 配置层**：<dataDir>/dispatch-policy.json 的 app 自有段
    //     `preheat.degradeAllowed`（本组合根默认接上 ⇒ 这一层在生产里**可达**）；
    //   - **派单参数层**：组合根显式给的 `preheatDegradeAllowed`（缺省关）。
    // 任一层为 true 才放行降级派单；两层缺省关 ⇒ 预热探针如实报败即**拒派**。
    preheatDegradeAllowedByPolicy: createPreheatDegradePolicyReader({ dataDir }),
    // 启动崩溃**改道**的候选判据读口（@since task_1797989290139_1）：调度策略（池序）+
    //   能力登记表（runtime → 池归属）。与 MCP host 用的是**同一批文件、同一把尺子**
    //   （同 dataDir 的两份实现，同 preheat 读者「装配处自建」的先例）；
    //   读口抛错在 task-service 侧 fail-open（不改道，只同车道重拉），不会因这里挂掉。
    dispatchPolicy: createDispatchPolicyService({ dataDir }),
    capabilityStore: createNodeCapabilityStore({ dataDir }),
    // 车道凭据门窄口（@since task_1797997653695_18）：「kind ⇒ requiredEnv 列表」是
    //   **Node 侧派单事实**，由本组合根在装配处自建（内部用 `manifestForKind` /
    //   `parseDshModelEndpoint` —— Node 侧合法；task-service 不再静态 import
    //   cli-transport/manifest|dsh-endpoint，浏览器 client 图纪律回归）。
    //   实现与 gateway `requiredEnvForAssignment` 同源同口径（含 dsh 端点解析的 apiKeyEnv）；
    //   task-service 侧缺省/抛错都回空列表 ⇒ 不改道（fail-open 不猜表）。
    cliEnvManifest: {
      requiredEnvForKind: (kind) => requiredEnvForKind(kind, process.env),
    },
    ...(preheatDegradeAllowed ? { preheatDegradeAllowed: true } : {}),
    // goal 爬山泵钩子（SAC E15）：给了才传 —— 门禁出结果 / 裁决落定 / 无裁决收场时推进一轮。
    ...(deps.goalRounds ? { goalRounds: deps.goalRounds } : {}),
    onTaskChunk: deps.onTaskChunk,
    // 追加指令审计口（steer S2b / mission_1796770596115_10）：给了才传 ——
    //   受理一条追加指令时落一行审计（组合根给的落盘实现）。缺省 = 不注（行为不变）。
    ...(deps.onTaskSteer ? { onTaskSteer: deps.onTaskSteer } : {}),
    // 墙钟延长审计口（steer 延时模式，@since task_1797841281754_3）：给了才传 ——
    //   受理一次墙钟延长落一行审计（组合根给的落盘实现）。缺省 = 不注（行为不变）。
    ...(deps.onTaskTimeoutExtend ? { onTaskTimeoutExtend: deps.onTaskTimeoutExtend } : {}),
    expWeight: deps.expWeight,
    provideContext: deps.provideContext,
    // M0 端口（@since v3.3，task_172 / DESIGN-workspace §8「M0-02」「M0-06」行）：
    //   cwdProvider（派发链 cwd = 活跃实例的项目根）+ provideProjectContext（`.stratix` 项目契约块）。
    //   why 这里补：这两个端口在 app/services/task-service.ts 上一直存在，但本模块的装配处
    //     没往下传 ⇒ 组合根即使给了也落不了地（M0-08 端到端验收时暴露：service 进程里
    //     派单既没有 cwd 也没有项目块）。
    //   缺省仍是 undefined / 不注入 ⇒ 行为与 M0 之前逐字节一致
    //   （S6b 活跃实例注册表未落地 ⇒ provider 恒给不出值）。
    cwdProvider: deps.cwdProvider,
    provideProjectContext: deps.provideProjectContext,
    // 备忘录供给口（@since v3.3，task_1797477892077_1 · 三层分域备忘录）：与项目契约块同款 ——
    //   组合根给了 provider，本模块负责往下传；不传 ⇒ 组合根给了也落不了地
    //   （与上面 M0 两个端口同一条教训）。缺省 = undefined / 不注入 ⇒ 行为逐字不变。
    provideMemoContext: deps.provideMemoContext,
    timeoutMs: deps.timeoutMs,
    idleTimeoutMs: deps.idleTimeoutMs,
    // 静默思考期宽限（@since task_1798219418614_44 · R2）：网关派单参数 → 执行体 → transport
    //   的一条同构接线（与上面 idleTimeoutMs 同形）。缺省不传 ⇒ 执行体用自己的缺省
    //   （DEFAULT_THINKING_GRACE_MS = 900s）；给了 0 / 非正数 ⇒ 不启用（思考期不存在）。
    ...(deps.thinkingGraceMs !== undefined ? { thinkingGraceMs: deps.thinkingGraceMs } : {}),
    maxOutputEvents: deps.maxOutputEvents,
    // 失败现场保存只在 Node 执行环接真实实现；显式注入优先（单测 / 嵌入方可替换）。
    rescueTaskArtifacts:
      rescueTaskArtifacts,
    // 编组收尾台账（@since task_1797631872009_1）：生产接 Node 落盘实现 ⇒ 终态迁移实时记账 +
    //   聚合关单门对被挤出子任务有放行证据；显式注入优先。
    missionSettlementLedger,
    // 审批续段持久记录（@since task_249）：生产接 Node 落盘实现 ⇒ 跨重启可续办。
    continuationStore,
    // 限流熔断状态持久化（@since task_1796755150215_15）：生产接 Node 落盘实现 ⇒ 发版重启后
    //   恢复未过期的冷却（已过期的丢弃）；显式注入优先（单测 / 嵌入方可换内存实现）。
    rateLimitBreakerPersistence:
      deps.rateLimitBreakerPersistence ??
      createNodeRateLimitBreakerPersistence({
        dataDir,
        ...(deps.logger ? { logger: deps.logger } : {}),
      }),
    // 交付点验信号的存在性探测（@since task_1798251146645_4）：Node 侧事实源在组合根
    //   装配处自建注入（与 dispatchPolicy / cliEnvManifest 同一纪律）。命中口径：
    //   ① 文件存在 ⇒ 命中；② 否则按「目录存在且非空」命中（占位形态 / 尾缀 glob 已由
    //   task-service 侧归口成目录前缀；readdirSync 抛错 ⇒ 交由判定层 fail-open）。
    //   显式注入优先（单测不碰真盘）。
    deliverableExistenceProbe:
      deps.deliverableExistenceProbe ??
      ({
        exists: (workspaceCwd, relPath): boolean => {
          const target = path.join(workspaceCwd, relPath);
          if (existsSync(target)) return true;
          try {
            return readdirSync(target).length > 0;
          } catch {
            return false;
          }
        },
      }) satisfies DeliverableExistenceProbe,
    // 复活前 WIP 快照（@since task_1798371242031_11）：给 restore 接缝套一层「复活先快照」——
    //   跨重启续跑找回租约后、spawn 前，把压着的脏改动先落成 WIP 快照提交（干净 ⇒ 零提交，
    //   行为逐字不变）。最内层 = Node 托管器（显式注入优先，单测可换），凭据预置包裹器照旧
    //   套在外面（prepare 顺序不变）；快照本身 no-throw，失败只留日志不挡复活续跑。
    // 复活合同回放（@since task_1798373071693_1）：套在 WIP 快照**内层** —— restore 找回租约后
    //   先把任务行（task_meta.workspace.delivery）里持久化的**原派单合同**回放进登记处条目
    //   （不一致才写；读不到真相 ⇒ 降级留痕、绝不静默窄化）。三消费面（G2 审计 / 收尾快照 /
    //   续段审计）与收尾快照都先重读登记处 ⇒ 回放一次，spawn 之前全局生效。
    //   同层内先 WIP 快照（对继承的脏改动落快照）后回放（续跑审计按原合同裁决），两件正交。
    workspaceLifecycle: withCredentialPresetLifecycle(
      withReviveWipSnapshotLifecycle(
        withReviveContractReplayLifecycle(
          deps.workspaceLifecycle ?? createNodeTaskWorkspaceLifecycle({
            dataDir,
            rescueTaskArtifacts,
            logger: deps.logger,
          }),
          { dataDir, logger: deps.logger },
        ),
        { logger: deps.logger },
      ),
      { logger: deps.logger },
    ),
    logger: deps.logger,
    onTransportError: deps.onTransportError,
    notify: deps.notify,
  });
}
