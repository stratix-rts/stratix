/**
 * 文件职责：**传输运行时** —— 把「adapter（纯解析）」与「子进程（IO）」缝在一起，
 *   产出 `AsyncIterable<TransportEvent>`。进程生命周期（拉起 / 读行 / 取消 / 杀树 / 收尾）
 *   在这一层**统一实现一次**，各家 adapter 不重复实现。
 * 输入：一个 CliAdapter + 一个注入的 ProcessFactory + prompt / SpawnOptions。
 * 输出：事件流（见 transport.ts 的 TransportEvent 词汇表）。
 * 禁止事项：
 *   1. 在本文件里认识任何一家 CLI 的字段 —— 翻译一律交给 adapter.parseLine；
 *   2. 在本文件里 import child_process —— 子进程只经注入的 ProcessFactory；
 *   3. 吞掉错误 —— 失败必须以 error 事件出流（否则调用方会一直等一个永不来的 done）。
 *
 * 取消语义（AGENT-MATRIX「集成要点」第 5 条）：
 *   AbortSignal → 立刻 killTree（**整个进程树**）→ 流以 error{code:'aborted'} 收尾。
 *   超时走同一条路径，只是错误码不同（wall-clock=timeout / idle=idle_timeout /
 *   输出预算=output_budget_exceeded）—— 各条路径的清理动作完全一样，不分叉。
 *   TERM 之后还有**有界 KILL 兜底**（@since task_241）：CLI 忽略 SIGTERM 时，
 *   边界必须仍能被强杀收掉 —— 否则本任务拉起的 detached 后代会一直活（占端口）。
 *
 * 终止后收掉远端执行体（@since task_1796765158931_4）：有的 CLI 本地进程只是**网关的客户端**
 *   （openclaw：`openclaw agent` 把活交给 gateway 侧的 agent run）—— killTree 杀掉的只是这个客户端。
 *   故 adapter **成对提供** buildStopArgs / parseStopOutput 时，终止路径在本地进程退出、stderr 排干之后、
 *   终局 error 之前，经**同一个** ProcessFactory 再拉一条「中止远端执行体」的命令（**有界等待**
 *   REMOTE_STOP_TIMEOUT_MS；cwd 不给、不带 executionEnvironment —— 它走的是网关，不是任务工作区），
 *   把回执翻成证据拼进终局 error 的文案（已确认 / ⚠ 可能仍在运行）。
 *   没有独占会话 id（按 agent 路由的那种形态）⇒ **不执行任何命令**；没有钩子的 adapter ⇒ 行为逐字不变。
 *   结构化限流那条路径不执行（run 已随错误信封结束）。
 *
 * stderr 收割（@since v3.31，task_055）：adapter 可选地解析 stderr 行（parseStderrLine），
 *   session 事件在进程退出、stderr 排干之后统一上送（见下「stderr 收割」注）。
 *
 * stderr 里的限流（@since task_260）：stderr 里的 `error{code:'rate_limited'}` **只在进程非 0 退出的
 *   失败语境**被采纳 —— 采纳后这条 error 即终局（取代 nonzero_exit），让配额耗尽能进既有熔断；
 *   退出码为 0 时绝不采纳（成功就是成功，不许翻成限流）。
 *
 * run 上下文（@since task_1797448002479_1，Agent 兼容 P0-4 / AGENT-COMPAT §7.3/§7.4/§7.6）：
 *   调用方经 `SpawnOptions.runId` 启用 ⇒ 流首多一条 `accepted` 受理事件（进程**已拉起**才发 ——
 *   受理 ≠ 完成，done/error 才是 settle）、出流事件在 independentEventPump **单点**统一盖
 *   `runId` + `seq`（严格从 1 递增，全部事件一条不漏）、失败 error 在失败点自报 `phase`；
 *   缺省 ⇒ 流形状与本段引入前逐字节一致（增强缺席 = 零行为变更）。
 *
 * 失败后诊断（@since task_253）：adapter 可选地提供 `diagnoseFailure(context)` —— 在
 *   「进程非 0 退出、且没有被上面任何一条更具体的判定抢先命中」的失败语境里，
 *   给它一次**有界**（默认 2s）机会去读 CLI 自己的日志取证（stdout/stderr 里可能一个字都没有）。
 *   运行时**只**采纳它返回的 `error{code:'rate_limited'}`；返回 null / 其它事件 / 抛错 / 超时
 *   ⇒ 一律回落到既有的 `nonzero_exit`（**不编造**结论）。
 *
 * 重试通知诊断（@since mission_1796622577507_9）：adapter 可选地提供 `isRetryNotice(line)` + `diagnoseRetry(line, context)`
 *   —— **jsonl 模式**下，每个非空 stdout 行进 `parseLine` **之前**先问 `isRetryNotice`：判真的行给 `diagnoseRetry`
 *   一次**有界**机会（同一个 `FAILURE_DIAGNOSIS_TIMEOUT_MS`）去 CLI 自己的会话文件里取证
 *   （真机事实：Claude Code 的 `api_retry` 通知只带 `error:"rate_limit"`，配额文案只在它的会话转写里）。
 *   运行时**只**采纳 `error{code:'rate_limited', rateLimitKind:'quota_exhausted'}`：采纳后它即终局
 *   （立刻杀树 —— 额度耗尽时不许无意义重试烧额度，**通常在头一两条重试通知内收尾**；
 *   转写的写入可能略晚于 stdout 通知，首条取不到就等下一条）。
 *   返回 null / 其它 / transient / 抛错 / 超时 ⇒ **什么都不做**，该行照旧交给 `parseLine`
 *   （瞬态照旧让 CLI 自己重试 —— task_278 的口径不变）。非 jsonl 模式没有逐行通知 ⇒ 不调用。
 *
 * env 组装（@since v3.44，task_090）：spawn options 的 env 字段在这里**统一拼一次**
 *   （spawn-env.ts）—— STRATIX_CLI_ENV > 主进程代理类变量透传 > 调用方逐次 env。
 *   其中夹一段**mise tracked-configs 开工预检**（@since task_1797267467672_83）：
 *   目标目录不可写时注入 MISE_STATE_DIR（免跟踪）或直接带可读原因快速失败。
 *   why 在这层：这是唯一「所有 CLI 都会经过」的 spawn 口，各 adapter 零改动。
 *
 * mise 状态目录的**沙箱感知重定向**（@since task_1798792828100_12 · R3）：宿主预检跑在
 *   网关宿主进程里 ⇒ 它回答「宿主可写吗」；只读根沙箱里的子进程面对的是另一把尺
 *   （「沙箱里可写吗」）⇒ 宿主说可写不代表沙箱里能写（真机：mise 建 tracked-configs
 *   软链时报 Read-only file system (os error 30)，task_1798789942975_7）。
 *   ⇒ 白名单算出来后，按**沙箱事实**再判一次：现有状态目录不在沙箱可写洞内 ⇒
 *   MISE_STATE_DIR 指向 <dataDir>/mise-state（父级已 bind 成 rw）⇒ 零 EROFS。
 *   口径见 mise-tracked-configs.ts 的 resolveMiseSandboxStateDir；接线在 spawn-env.ts 的
 *   applyMiseSandboxRemediation（runtime → spawn-env → mise-tracked-configs，六通道同一边界）。
 *   同一条链也把洞外的 mise cache 重定向到 <dataDir>/mise-cache，避免 bin_paths 缓存写只读根
 *   （@since task_1798798029821_10）；state 与 cache 分列候选，不开新 rw 洞。
 *
 * cwd 供给（@since v3.44，task_165 / DESIGN-workspace §8 M0-01）：子进程工作目录由注入的
 *   `CwdProvider` 端口供给（缺省实现返回 undefined ⇒ 与今天逐字节一致）—— 见「resolveCwd」。
 *
 * 用量与退出码（@since B06a · SAC）：adapter 可在 message / error 事件上带可选的 `usage` / `costUsd` / `model`
 *   （TransportEvent 词汇表字段，CLI 自报才有）—— 运行时把**最后见到**的那份带到收尾 `done` 与普通
 *   `nonzero_exit` 上，并在收尾时打一行日志（`[cli-transport] <kind> 用量 input=… output=… total=…`）。
 *   pull 回合再由 task-service 上报到既有 usage 账；缺报仍是 unknown，不补 0。
 *   adapter 还可选地提供 `parseExitCode(exitCode, stderrTail)`：进程非 0 退出、且没有被更具体的判定命中时，
 *   运行时**只**采纳它返回的 `error` 事件（取代 `nonzero_exit`）；没提供 / 返回 null / 抛错 ⇒ 行为逐字不变。
 *   两者都不认识任何一家 CLI 的字段（openclaw 的翻译在 adapters/openclaw.ts）。
 *
 * @since v3.8（task_023）
 */

import { readFileSync } from 'fs';

import { resolveTaskExecutionEnv, type TaskExecutionEnvironment } from '../task-execution-environment';
import { WORLD_PATH_ENV_VAR } from '../world-path';

import { resolveWorkerMemoryLimitConfig, WORKER_CGROUP_PATH_ENV_VAR } from './cgroup-limit';
import { resolveWorkerHeapBudgetMb } from './heap-budget';
import {
  agentSenderProcessName,
  createDeathEvidenceProbe,
  createDeathOutputBuffer,
  determineDeathSource,
  signalNameForExitCode,
  signalNumberForName,
  type AgentKillRecord,
  type DeathEvidence,
  type DeathEvidenceProbe,
  type DeathFacts,
  type DeathSignalSource,
} from './death-evidence';
import {
  assessLiveness,
  classifyCliStatusLiveness,
  classifyProcessTreeLiveness,
  classifySessionEventLiveness,
  formatLivenessAssessment,
} from './liveness-probe';
import {
  resolveMiseCacheFallbackDirs,
  resolveMiseFallbackDirs,
} from './mise-tracked-configs';
import {
  createNativePreflightProbe,
  type NativePreflightCommand,
  type NativePreflightProbe,
} from './native-preflight';
import {
  createOomdKillEvidenceProbe,
  type OomdKillEvidence,
  type OomdKillEvidenceProbe,
} from './oomd-kill-evidence';
import { hasInformativeOutput } from './output-informative';
import { parseSandboxRoSwitch, SANDBOX_RO_ENV_VAR } from './pid-namespace-command';
import type { ReapReport } from './proc-reaper';
import {
  buildSandboxWhitelist,
  isSandboxRoChannel,
  resolveTaskWorkspacePath,
  type SandboxPolicy,
} from './sandbox-whitelist';
import { SESSION_EVENT_STEP_TOLERANCE_MS } from './session-event-liveness';
import { applyMiseSandboxRemediation, resolveSpawnEnv } from './spawn-env';
import { buildSpawnFailureReason } from './spawn-failure-evidence';
import { isTimeoutReapReason, TASK_TIMEOUT_REAP_REASON } from './timeout-reason';
import {
  ADAPTER_CAPABILITY_UNSUPPORTED_CODE,
  adapterResponseSchemaSupport,
  DEATH_SOURCE_CHAIN_LABEL,
  defaultChildProcessActivityProbe,
  defaultCliStatusLivenessProbe,
  defaultCwdProvider,
  defaultSessionEventLivenessProbe,
  defaultWorkspaceGitActivityProbe,
  getRemoteStopHooks,
  stderrTail,
  type ChildProcessActivityProbe,
  type CliAdapter,
  type CliFailureContext,
  type CliProcessHandle,
  type CliRetryContext,
  type CliStatusLiveness,
  type CliStatusLivenessProbe,
  type CliTransport,
  type CwdProvider,
  type LivenessAssessment,
  type LivenessTierResult,
  type ProcessFactory,
  type RemoteStopEvidence,
  type RemoteStopHooks,
  type SessionEventLiveness,
  type SessionEventLivenessProbe,
  type SpawnOptions,
  type TransportEvent,
  type TransportPhase,
  type TransportUsage,
  type TransportUsageFields,
  type WorkspaceGitActivity,
  type WorkspaceGitActivityProbe,
} from './transport';
import { isSameCommit } from './workspace-git-activity';

// —— 交付成形缺省探针（@since task_1797817991848_18）——
//   单一真相在 transport.ts 词汇表层；runtime 只转口缺省值（与 defaultCwdProvider 同款纪律）。
import { defaultDeliveryFormProbe, type DeliveryFormProbe } from './transport';

// —— 词汇表常量的单一来源在 transport.ts（R5 · task_1797332800898_54）——
//   消费方（task-service 埋点 / death-source-replay 回放）只许 import 词汇表层，
//   不许 import 传输实现文件 —— 所以标签常量搬进 transport.ts，这里转口保持 R2 出口不变。
export { DEATH_SOURCE_CHAIN_LABEL };

// ============================================================================
// 词汇：死亡来源链（@since task_1797326206263_30，R2 返修）
// ============================================================================

/**
 * **死亡来源链** —— 「谁杀了这个 worker」的结构化留证。
 *
 * why 要有它（真机事故 2026-12-15 14:12，task_1797314995267_8，openclaw 通道）：
 *   worker 存活 2m18s 被 SIGTERM 杀死（exit=143）、死前输出 0 条，
 *   死亡证据只写「来源=unknown（kill 事件不可查）」——
 *   派单方无法回答「谁杀的」（driver 超时？系统 OOM？别的进程误杀？），只能猜。
 *
 * 本模块补的正是那一条链：**四路来源逐路实查**
 *   （systemd journal / dmesg / cgroup events / driver 自身超时记录），
 *   对上一路就写明「谁杀的」（发送方 pid + 进程名）；
 *   一路都对不上 ⇒ 结构化写「试过哪几路、各路结果」（**不编造**）。
 *
 * 边界（与合同一致）：
 *   1. **一次性取证** —— 只在进程退出的那一拍查一次，不挂后台轮询、不留常驻守护；
 *   2. **有界** —— 链文本 ≤ {@link MAX_DEATH_SOURCE_CHAIN_CHARS}；
 *   3. **不改既有失败归类** —— 链走**独立通道**（error 事件的 evidence 字段 → 会话 step 事件），
 *      失败原因正文逐字不变（既有死因信封的 2000 档预算不许被挤掉）。
 */

/** 来源路的标识（四路必查 + 一路加分：audit）。 */
export type DeathSourcePath = 'journal' | 'dmesg' | 'cgroup' | 'driver' | 'audit';

/** 一路来源的查证结果。 */
export interface DeathPathResult {
  /** 这一路的标识。 */
  readonly path: DeathSourcePath;
  /** true = 这一路对上了（谁杀的 / 什么杀的）。 */
  readonly hit: boolean;
  /** 短码（进结构化链）：hit / miss / na（不可查）。 */
  readonly code: 'hit' | 'miss' | 'na';
  /** 人话（进失败原因的「已排查」列表）：对上什么 / 为什么没对上。 */
  readonly detail: string;
  /** 这一路对上的**发送方 pid**（journal 行的前缀里就有：`systemd[1]:` ⇒ pid=1）。 */
  readonly senderPid?: number | null;
  /** 这一路对上的**发送方进程名**。 */
  readonly senderName?: string | null;
}

/** driver 侧计时器在死亡时刻的状态（谁在看着这个 worker、有没有动手）。 */
export interface DeathTimerState {
  /** idle 看门狗是否**已武装**（装了计时器）。 */
  readonly idleArmed: boolean;
  /** idle 看门狗是否**已触发**（到过点）。 */
  readonly idleFired: boolean;
  /** idle 窗口（ms）；未武装 ⇒ null。 */
  readonly idleWindowMs: number | null;
  /** 死亡时刻的静默时长（ms）；没有输出活动锚点 ⇒ null。 */
  readonly silenceMs: number | null;
  /** wall-clock 超时计时器是否已武装。 */
  readonly wallClockArmed: boolean;
  /** wall-clock 超时计时器是否已触发。 */
  readonly wallClockFired: boolean;
  /**
   * 调用维度的墙钟是否**已武装**（@since task_1797796927240_3）——
   * 当前实现里调用维度与合同墙钟共用同一条计时器（取更严的那一拍）⇒ 恒等于
   * wallClockArmed 的读数；单独成字段是为了链上能如实区分「预算到点」与
   * 「上游调用超时」（后者不走这条计时器，见 {@link CALL_TIMEOUT_CODE}）。
   */
  readonly callArmed: boolean;
  /** 调用维度的墙钟是否**已触发**（口径同 {@link DeathTimerState.callArmed}）。 */
  readonly callFired: boolean;
  /**
   * 终止原因（aborted / timeout / idle_timeout / output_budget_exceeded / rate_limited）；没有 ⇒ null。
   * rate_limited 是 R5 补的一档：结构化限流终局不走 terminate()，但同样是「driver 动手」的语义。
   */
  readonly terminateReason: string | null;
}

/**
 * 一次死亡取证的全部产出（@since task_1797332800898_54 · R5）。
 *
 * why 拆成四件而不是只交信封：死因信封（{@link DeathEvidence}）只覆盖信号死亡那一档，
 *   而死亡来源链还需要 signal / facts / source 三件原料 —— 探针只该调**一次**
 *   （取证有成本，两处各调一遍既慢又可能拿到不一致的事实）。
 */
interface DeathGathering {
  /** 死因信封里的死亡证据（信号死亡才有；否则 null ⇒ 信封逐字不变）。 */
  readonly evidence: DeathEvidence | null;
  /** 死亡时的信号名（非信号死亡 ⇒ null）。 */
  readonly signal: string | null;
  /** 死亡时刻查到的事实（非信号死亡 ⇒ null —— 探针没调）。 */
  readonly facts: DeathFacts | null;
  /** 来源判定（信号死亡才有；链组装用）。 */
  readonly source: DeathSignalSource | null;
}

/**
 * 死因收口分类（@since task_1797343931564_13 · R7；@since task_1797517762540_100 · B-1 扩面）——
 *   死因枚举：
 *   - sigterm_kill：**外部强杀**（信号死亡，且账本里没有本进程发的同信号 kill）；
 *   - idle_timeout：**空闲看门狗**判死（真判死，不回退）；
 *   - timeout：**硬超时**到点被杀（墙钟到点 / 兜底巡检收尸）；
 *   - cancelled：**人为取消**（外部 abort：停止 / 追加指令中止 / 归属移动停止 …）；
 *   - spawn_failed：**进程压根没起来**（准备 / 拉起阶段失败）；
 *   - quota_death：额度耗尽（结构化限流杀树 / stderr 或失败诊断采纳的限流终局）；
 *   - crash_exit：其余非零退出（进程自己死的，失败而终）。
 * why 扩面（B-1）：此前第 ②档把**整条终止路径**（取消 / 硬超时 / 看门狗 / 输出预算）一锅端收成
 *   `idle_timeout` ⇒ 链上 cat 与同链的 timers（reason）、与 error 事件的 code 三方对不上
 *   （探针 §4.2：t76 明明是墙钟杀，链上却写「看门狗杀的」）。
 *   类别名取 AGENT-COMPAT §7.6 契约词表内已有的说法（`timeout` / `idle_timeout` / `spawn_failed`）
 *   与生命周期终态名（`cancelled`）—— **不另造类名**。
 * why 首因胜出：一单可以既被 idle 杀过又撞过额度，链只认**死亡那一刻**的判定
 *   （与 terminateReason 首因胜出同一口径），后续类别不覆盖。
 */
export type DeathCategory =
  | 'sigterm_kill'
  | 'idle_timeout'
  | 'timeout'
  | 'cancelled'
  | 'spawn_failed'
  | 'quota_death'
  | 'crash_exit';

/** 死亡来源链（结构化 —— 一次死亡的全部可查事实）。 */
export interface DeathSourceChain {
  /**
   * 死因分类（@since task_1797343931564_13 · R7）—— 四类收口（见 {@link DeathCategory}）。
   * why 结构化在链上而不是只在事件 code 上：链是死因回放的唯一结构化载体
   *   （error 事件的 code 只有终止路径给 idle_timeout，其余三类都要从链上认）。
   */
  readonly deathCategory: DeathCategory;
  /** 死亡时刻（epoch ms）—— 链组装那一刻即死亡取证时刻。 */
  readonly at: number;
  /**
   * 最后一条死前输出（`stdout: …` / `stderr: …` 原样一行；一条都没有 ⇒ null）。
   * why 只留最后一条：链的预算只有 200 码点，尾部数组放不下 ——
   *   全量输出尾部已在死因信封（death.lastOutput）里，这里只取「最后说了什么」。
   */
  readonly lastOutputEvent: string | null;
  /** 信号名（SIGTERM 等）；不是信号死亡 ⇒ null。 */
  readonly signal: string | null;
  /** 信号编号（15 / 9 …）；查不到 ⇒ null。 */
  readonly signalNumber: number | null;
  /** 退出码（信号死亡时是 128+signum）。 */
  readonly exitCode: number | null;
  /** 发送方 pid；查不到 ⇒ null。 */
  readonly senderPid: number | null;
  /** 发送方进程名；查不到 ⇒ null。 */
  readonly senderName: string | null;
  /** 发送方是哪一路对上的（audit / journal / driver / self）。 */
  readonly senderVia: string | null;
  /** 逐路查证结果。 */
  readonly paths: readonly DeathPathResult[];
  /** driver 侧计时器状态。 */
  readonly timers: DeathTimerState;
}

/** 死亡来源链的文本上限（码点）—— 会话 step 的 detail 上限是 200（core 的 MAX_SESSION_TASK_SUMMARY_LEN）。 */
export const MAX_DEATH_SOURCE_CHAIN_CHARS = 200;

/** 死亡来源链在会话里的 step 标签：单一来源在 transport.ts，这里只转口（R5 迁移）。 */

/** 死亡来源链在 error 事件 evidence 字段里的前缀（@since task_1797326206263_30）。 */
export const DEATH_SOURCE_CHAIN_MARKER = '死亡来源链：';

/**
 * 死亡来源链 → 一行结构化 JSON（≤ {@link MAX_DEATH_SOURCE_CHAIN_CHARS} 码点）。
 *
 * why 要有界：这份 JSON 落在会话 step 事件的 detail 上（core 按 200 码点收口），
 *   超了就被拦腰截断（限流留证那档事故就是这么丢的）⇒ 这里**先按优先级瘦身**，
 *   保证落在预算内的是**还能用的**那份（信号号 / 发送方 / 各路结果 / 计时器）。
 */
export function formatDeathSourceChain(chain: DeathSourceChain): string {
  const paths: Record<string, string> = {};
  for (const item of chain.paths) paths[item.path] = item.code;
  // 计时器用紧凑码（0=未武装 / a=已武装未触发 / f=已触发）：200 码点预算里
  //   这几个码点要让给 lo（死前最后一条输出）—— 人话版仍在 deathSourceChainNotes。
  const timers =
    `idle=${chain.timers.idleArmed ? (chain.timers.idleFired ? 'f' : 'a') : '0'}` +
    `;wall=${chain.timers.wallClockArmed ? (chain.timers.wallClockFired ? 'f' : 'a') : '0'}` +
    `;call=${chain.timers.callArmed ? (chain.timers.callFired ? 'f' : 'a') : '0'}` +
    `;reason=${chain.timers.terminateReason ?? 'none'}`;
  const sender =
    chain.senderPid === null
      ? null
      : `pid=${chain.senderPid}${chain.senderName === null ? '' : ` ${chain.senderName}`}`;
  const category = chain.deathCategory;
  const at = chain.at;
  const lo = chain.lastOutputEvent;
  const exit = chain.exitCode;
  // 逐级瘦身（每级再丢一件，命中预算即回）：发送方 → via → 信号名（sig 可反推）→
  //   lo（死前最后一条输出）→ sig；兜底只剩 exit + cat + at + paths + timers。
  // why exit 排第一且**永不瘦身**：SPEC 五要素要退出码，而链 step 是它的唯一结构化载体 ——
  //   信号死亡能从 128+N 反推，普通非 0 退出（exit=1 / 2 …）推不出来，丢了就真没了。
  //   exit=null 也有语义（结构化限流：进程还没死，退出码未知）⇒ 同样不剥。
  // why 先剥空值键：`"key":null` 是纯预算税（每空字段 ~13 码点）——
  //   不剥的话一级候选永远塞不进 200 预算，lo 就永远轮不上场（R7 首要目的落空）。
  const slim = (fields: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (key === 'exit' || (value !== null && value !== undefined)) out[key] = value;
    }
    return out;
  };
  const candidates: readonly Record<string, unknown>[] = [
    slim({ exit, cat: category, at, sig: chain.signalNumber, name: chain.signal, lo, sender, via: chain.senderVia, paths, timers }),
    slim({ exit, cat: category, at, sig: chain.signalNumber, name: chain.signal, lo, via: chain.senderVia, paths, timers }),
    // —— 三态细分（@since task_1797796927240_3）——timers 串加 `;call=` 段后整链 +7 码点，
    //   旧阶梯会把 lo 挤出局（R7 首要目的落空）。补两级「先剥可反推的 sig（exit=128+N 能
    //   反查信号）、保住不可复得的 lo」，再落到旧的「剥 lo」档 —— 信号名的人话版仍在
    //   deathSourceChainNotes 里，结构化面丢 sig 不丢证据。
    slim({ exit, cat: category, at, name: chain.signal, lo, paths, timers }),
    slim({ exit, cat: category, at, lo, paths, timers }),
    slim({ exit, cat: category, at, sig: chain.signalNumber, lo, paths, timers }),
    slim({ exit, cat: category, at, sig: chain.signalNumber, paths, timers }),
    slim({ exit, cat: category, at, paths, timers }),
  ];
  for (const candidate of candidates) {
    const text = JSON.stringify(candidate);
    if (text.length <= MAX_DEATH_SOURCE_CHAIN_CHARS) return text;
  }
  return JSON.stringify({ exit, cat: category, at, paths, timers });
}

/**
 * 拉起失败（**进程压根没起来**）的死亡来源链（@since task_1797517762540_100 · B-1）——
 *   **同步组装**：没有进程 ⇒ 没有信号 / 退出码 / 探针可查（如实留空，不编造）。
 *
 * why 也要留链（B-1）：`classifyDeathCategory` 的「拉起失败」这一档（cat=spawn_failed）得有出处 ——
 *   链是死因回放的唯一结构化载体；没有它，「进程没起来」这件事只活在 error 事件的 code 里，
 *   复盘问「这单是压根没跑起来，还是跑起来崩了？」就没法从链上答。
 *
 * @param detail 人话（进 driver 那一路的 detail）：为什么没起来。
 */
export function formatSpawnFailureChain(detail: string): string {
  const na = (path: DeathSourcePath, why: string): DeathPathResult => ({
    path,
    hit: false,
    code: 'na',
    detail: why,
  });
  return formatDeathSourceChain({
    // 类别走**唯一判定点**（classifyDeathCategory）—— 不在这里另写一份字面量（两处必然漂移）。
    deathCategory: classifyDeathCategory({
      rateLimited: false,
      rateLimitedAdopted: false,
      terminateReason: null,
      signal: null,
      spawnFailed: true,
    }),
    at: Date.now(),
    lastOutputEvent: null,
    signal: null,
    signalNumber: null,
    exitCode: null,
    senderPid: null,
    senderName: null,
    senderVia: null,
    paths: [
      { path: 'driver', hit: false, code: 'miss', detail },
      na('cgroup', '未查（进程没起来）'),
      na('audit', '未查（进程没起来）'),
      na('journal', '未查（进程没起来）'),
      na('dmesg', '未查（进程没起来）'),
    ],
    timers: {
      idleArmed: false,
      idleFired: false,
      idleWindowMs: null,
      silenceMs: null,
      wallClockArmed: false,
      wallClockFired: false,
      callArmed: false,
      callFired: false,
      terminateReason: null,
    },
  });
}

/**
 * 死亡来源链 → 失败原因「已排查」列表（进 {@link DeathFacts.notes}）。
 *
 * why 只放**探针没覆盖**的三路（journal / dmesg / driver 账本）+ 计时器状态：
 *   cgroup 与 audit 两路探针自己已经写过（notes 里已有），不重复占那 240 码点的预算。
 */
export function deathSourceChainNotes(chain: DeathSourceChain): readonly string[] {
  const notes: string[] = [];
  for (const item of chain.paths) {
    if (item.path === 'cgroup' || item.path === 'audit') continue;
    notes.push(`${item.path}:${item.detail}`);
  }
  notes.push(`计时器:${describeDeathTimers(chain.timers)}`);
  return notes;
}

/**
 * 死因收口判定（@since task_1797343931564_13 · R7；@since task_1797517762540_100 · B-1 如实分派）——
 *   死因枚举的**唯一判定点**。
 *
 * 口径（按序判，命中即回 —— 首因胜出，调用方不许覆盖）：
 *   ① 结构化限流（`rateLimited`）或 stderr / 失败诊断采纳的限流终局（`rateLimitedAdopted`）
 *      ⇒ quota_death（额度 429：结构化杀树时进程还没死，采纳终局时进程已死 —— 两条路同一类）；
 *   ② 进程压根没起来（`spawnFailed`）⇒ spawn_failed（准备 / 拉起阶段失败：没有进程可探，
 *      与「进程起来后自己崩了」（crash_exit）不是一回事）；
 *   ③ 终止路径按 terminateReason **如实分派**（B-1：此前这一档把四种终止原因一锅端收成
 *      idle_timeout ⇒ 墙钟杀被记成「看门狗杀的」）：
 *      - `timeout` ⇒ timeout（硬超时到点：墙钟自己的计时器，或兜底巡检的收尸 abort）；
 *      - `aborted` ⇒ cancelled（人为取消：外部 abort —— 停止 / 追加指令中止 / 归属移动停止 …）；
 *      - `idle_timeout` ⇒ idle_timeout（空闲看门狗**真判死**，不回退）；
 *      - 其余终止原因（`output_budget_exceeded` 等）⇒ **保留现状语义**（idle_timeout）；
 *   ④ 其余信号死亡 ⇒ sigterm_kill（**外部强杀**：账本里没有本进程发的同信号 kill
 *      ——driver 命中的 kill 都带终止原因，已被③收走）；
 *   ⑤ 其余非零退出 ⇒ crash_exit（进程自己死的；exit 为 null 只发生在①的同步链上，
 *      走不到这里，防御性按 crash_exit 如实收）。
 *
 * why 兜底巡检的收尸 abort 归 timeout：那条 abort 带 {@link TASK_TIMEOUT_REAP_REASON}
 *   （硬超时到点仍未结算）⇒ 它是**墙钟到点的执行者**，不是人为取消 ⇒ runtime 的 onAbort
 *   把它判成 `timeout`（B-2：不再依赖时钟翻转 —— 两个计时器锚点不同，翻转守卫必然漏判）。
 */
export function classifyDeathCategory(input: {
  readonly rateLimited: boolean;
  readonly rateLimitedAdopted: boolean;
  readonly terminateReason: string | null;
  readonly signal: string | null;
  /** 进程压根没起来（准备 / 拉起阶段失败）⇒ spawn_failed；缺省 = 起来了。 */
  readonly spawnFailed?: boolean;
}): DeathCategory {
  if (input.rateLimited || input.rateLimitedAdopted) return 'quota_death';
  if (input.spawnFailed === true) return 'spawn_failed';
  if (input.terminateReason === 'timeout') return 'timeout';
  if (input.terminateReason === 'aborted') return 'cancelled';
  if (input.terminateReason === 'idle_timeout') return 'idle_timeout';
  // 其余终止原因（output_budget_exceeded 等）⇒ 保留现状语义（idle_timeout）。
  if (input.terminateReason !== null) return 'idle_timeout';
  if (input.signal !== null) return 'sigterm_kill';
  return 'crash_exit';
}

/** driver 侧计时器的人话（进「已排查」列表）。 */
export function describeDeathTimers(timers: DeathTimerState): string {
  const idle = timers.idleArmed
    ? timers.idleFired
      ? 'idle已触发'
      : 'idle已武装未触发'
    : 'idle未武装';
  const wall = timers.wallClockArmed
    ? timers.wallClockFired
      ? 'wall已触发'
      : 'wall已武装未触发'
    : 'wall未武装';
  const call = timers.callArmed
    ? timers.callFired
      ? 'call已触发'
      : 'call已武装未触发'
    : 'call未武装';
  const silence = timers.silenceMs === null ? '静默未知' : `静默${Math.round(timers.silenceMs / 1000)}s`;
  return `${idle};${wall};${call};${silence};原因=${timers.terminateReason ?? 'none'}`;
}

// ============================================================================
// 端口：死亡来源探针（journal / dmesg 两路）
// ============================================================================

/** 一路探针的输入（受害 pid + 存活窗口）。 */
export interface DeathSourceProbeQuery {
  /** 受害进程 pid；拿不到 ⇒ 这一路无从查起（按「不可查」处理）。 */
  readonly pid: number | undefined;
  /** 存活窗口起点（epoch ms）。 */
  readonly since: number;
  /** 死亡时刻（epoch ms）。 */
  readonly until: number;
}

/**
 * 死亡来源探针（journal / dmesg 两路；单测可注入假实现）。
 *
 * why 是端口不是写死：这两路要**拉外部命令**（journalctl / dmesg）——
 *   单测里拉真命令既慢又不稳（还得装 systemd）⇒ 注入假实现，
 *   生产实现见 {@link createLogDeathSourceProbe}。
 */
export interface DeathSourceProbe {
  /** systemd journal 那一路。 */
  probeJournal(query: DeathSourceProbeQuery): Promise<DeathPathResult>;
  /** 内核环形缓冲（dmesg）那一路。 */
  probeDmesg(query: DeathSourceProbeQuery): Promise<DeathPathResult>;
}

/** 日志命令的**有界等待**（ms）—— 取证不许把失败收尾拖死。 */
export const DEATH_LOG_PROBE_TIMEOUT_MS = 2000;

/** 日志命令读到的最大行数（perf：数据不许无界增长）。 */
export const DEATH_LOG_PROBE_MAX_LINES = 400;

/** 一行日志摘录的长度上限（码点）。 */
export const DEATH_LOG_PROBE_LINE_CHARS = 160;

/** 「这一行是不是在讲受害进程被杀掉」—— 命中词。 */
const DEATH_LOG_HIT_PATTERN = /kill|oom|out of memory|signal|sigterm|sigkill|fatal|panic/i;

/** journal 行的前缀（`短精确` 输出）：`2026-12-15 14:12:33.123456 host systemd[1]: 消息`。 */
const JOURNAL_LINE_PATTERN = /^\S+ \S+ (?<proc>[^\s[]+)\[(?<pid>\d+)\]: (?<msg>.*)$/;

/**
 * 造**真实**的死亡来源探针（拉 journalctl / dmesg 两条命令）。
 *
 * why 走**注入的 ProcessFactory** 而不是 child_process：本文件的铁律是
 *   「子进程一律走注入的 ProcessFactory」（transport.ts 的禁止事项②）——
 *   取证命令也不例外（单测注入的假工厂照样能测这条路径）。
 *
 * 口径：
 *   - 命令**有界**：超时（默认 2s）即杀树收掉，读到的行数有上限（perf）；
 *   - 命令**坏了不炸**：拉不起来 / 权限不够 / 没装 ⇒ 按「不可查」处理（**不编造**）；
 *   - 命中判定：**受害 pid 出现在行里**且**行里在讲 kill/oom/signal** ⇒ 命中。
 */
export function createLogDeathSourceProbe(
  factory: ProcessFactory,
  options: { readonly timeoutMs?: number; readonly maxLines?: number } = {}
): DeathSourceProbe {
  const timeoutMs = options.timeoutMs ?? DEATH_LOG_PROBE_TIMEOUT_MS;
  const maxLines = options.maxLines ?? DEATH_LOG_PROBE_MAX_LINES;

  /** 拉一条日志命令（有界），交回它的 stdout 行。 */
  const runLogCommand = async (
    command: string,
    args: readonly string[]
  ): Promise<{ readonly ok: boolean; readonly lines: readonly string[]; readonly error: string | null }> => {
    let handle: CliProcessHandle;
    try {
      handle = factory(command, args, {});
    } catch (error) {
      return { ok: false, lines: [], error: describe(error) };
    }
    const lines: string[] = [];
    const pump = (async (): Promise<void> => {
      for await (const line of handle.stdout) {
        if (lines.length >= maxLines) break;
        lines.push(line);
      }
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const outcome = await Promise.race([pump.then(() => 'done' as const), timeout]);
    if (timer !== undefined) clearTimeout(timer);
    if (outcome === 'timeout') {
      // 取证命令不听话 ⇒ 强杀收掉（不许它把失败收尾拖住）。
      try {
        handle.killTree('SIGKILL');
      } catch {
        // 杀不掉也不该把取证带崩（取证是增强，不是依赖）。
      }
      return { ok: false, lines, error: `命令超时（${timeoutMs}ms）` };
    }
    const errorLines: string[] = [];
    for await (const line of handle.stderr) {
      if (errorLines.length >= 3) break;
      errorLines.push(line);
    }
    return {
      ok: true,
      lines,
      error: errorLines.length > 0 ? errorLines.join(' / ').slice(0, DEATH_LOG_PROBE_LINE_CHARS) : null,
    };
  };

  /** 在一行里找「受害 pid + kill 语义」的命中，并顺手取出发送方（journal 行的前缀）。 */
  const scanLines = (
    path: DeathSourcePath,
    lines: readonly string[],
    pid: number | undefined,
    error: string | null
  ): DeathPathResult => {
    if (pid === undefined) {
      return { path, hit: false, code: 'na', detail: '拿不到受害 pid' };
    }
    const pidToken = String(pid);
    for (const line of lines) {
      if (!line.includes(pidToken)) continue;
      if (!DEATH_LOG_HIT_PATTERN.test(line)) continue;
      const matched = JOURNAL_LINE_PATTERN.exec(line);
      const senderPid = matched?.groups?.['pid'] !== undefined ? Number(matched.groups['pid']) : null;
      const senderName = matched?.groups?.['proc'] ?? null;
      const excerpt = line.length <= DEATH_LOG_PROBE_LINE_CHARS ? line : `${line.slice(0, DEATH_LOG_PROBE_LINE_CHARS)}…`;
      return {
        path,
        hit: true,
        code: 'hit',
        detail: excerpt,
        senderPid,
        senderName,
      };
    }
    return {
      path,
      hit: false,
      code: 'miss',
      detail: error === null ? '窗口内无相关记录' : `窗口内无相关记录（${error}）`,
    };
  };

  const since = (from: number): string => `@${Math.floor(from / 1000)}`;
  const until = (to: number): string => `@${Math.floor(to / 1000)}`;

  return {
    async probeJournal(query: DeathSourceProbeQuery): Promise<DeathPathResult> {
      if (query.pid === undefined) {
        return { path: 'journal', hit: false, code: 'na', detail: '拿不到受害 pid' };
      }
      const result = await runLogCommand('journalctl', [
        '--no-pager',
        '-q',
        '--output=short-precise',
        '--since',
        since(query.since),
        '--until',
        until(query.until),
      ]);
      if (!result.ok && result.lines.length === 0) {
        return { path: 'journal', hit: false, code: 'na', detail: result.error ?? 'journalctl 不可用' };
      }
      return scanLines('journal', result.lines, query.pid, result.error);
    },

    async probeDmesg(query: DeathSourceProbeQuery): Promise<DeathPathResult> {
      if (query.pid === undefined) {
        return { path: 'dmesg', hit: false, code: 'na', detail: '拿不到受害 pid' };
      }
      const result = await runLogCommand('dmesg', [
        '--time-format',
        'iso',
        '--since',
        since(query.since),
        '--until',
        until(query.until),
      ]);
      if (!result.ok && result.lines.length === 0) {
        return { path: 'dmesg', hit: false, code: 'na', detail: result.error ?? 'dmesg 不可用' };
      }
      return scanLines('dmesg', result.lines, query.pid, result.error);
    },
  };
}

/** 读 /proc/<pid>/comm（发送方进程名；加分项，不强制 —— 读不到就如实写「读不到」）。 */
function readProcessComm(pid: number): string | null {
  try {
    const text = readFileSync(`/proc/${pid}/comm`, 'utf-8').trim();
    return text.length > 0 ? text : null;
  } catch {
    return null; // 进程已退出 / 没权限 —— 一律按「读不到」处理。
  }
}


/**
 * 终止后**有界**的 KILL 兜底延迟（ms）—— @since task_241。
 *
 * why 需要：CLI 可能忽略 / 吞掉 SIGTERM。没有兜底就会出现两种坏结果：
 *   ① 这一轮任务**永不收尾**（流一直等 stdout EOF）；
 *   ② 本任务拉起的 detached 后代（setsid / double-fork 拉起的验收 service / UI）
 *      会跟着一直活、一直占着端口 —— 正是 task_241 要堵的历史事故洞。
 * 取值口径：够 CLI 优雅收尾（2s），又不会让任务长时间挂死。
 * 只在**终止路径**上挂（取消 / 超时 / idle / 输出预算）；正常完成路径不挂 ——
 *   正常完成时进程早已退出，这里再杀一次就是「无差别杀别的进程」。
 */
export const KILL_ESCALATION_DELAY_MS = 2000;

/** 主进程退出后 stdio 连续无活动的排干上界；持续有数据就顺延，不截断缓冲事件。 */
export const PROCESS_EXIT_DRAIN_TIMEOUT_MS = 250;

/**
 * 有界等待「进程真正退出」的宽限上界（ms）—— @since task_1797371362163_5。
 *
 * why 需要：killTree → exit 事件的通路本身是有界的（TERM → 2s KILL 兜底），但
 *   runtime 的主循环里有两处**无界** await 这条通路 ——
 *   ① `linesUntilProcessExit` 的 race 把 `processExit` 的 promise 当裁决依据，而
 *   ② 主循环收尾处 `await processExit`。
 *   exit 事件若因 any reason 未按时 settle（探针已证「监听器晚注册会错过 exit 事件」
 *   这类实现缺陷；生产形态 probe11 已证正常注册时 ~1ms 触发），主循环就永不收尾，
 *   终局 error（timeout / idle_timeout / aborted）永不产出 —— 上层任务面呈现的正是
 *   「idle/硬超时双双失效、任务永久 running」的 1797068296346_27 事故形态。
 * 取值口径：与 KILL_ESCALATION_DELAY_MS 同量级（杀树最迟 2s 收掉进程），再放宽到 4s ——
 *   正常路径 exit 在毫秒级 settle，宽限只给「死得慢」的极端形态兜底；再长就纯属拖任务面。
 */
export const PROCESS_EXIT_SETTLE_GRACE_MS = 4000;

/**
 * 死亡取证等 exitDetail 的有界上界（ms）—— @since task_1797371362163_5。
 * why 需要：collectDeathEvidence 会 await exitDetail；exit 事件不 settle 的同一形态下
 *   它也不 settle ⇒ 终局 error 在取证处二次卡死。正常路径 exitDetail 毫秒级 settle，
 *   到点没拿到就按「句柄没带退出细节」的既有回落口径处理（退出码反查 / null，不编造）。
 */
export const DEATH_EVIDENCE_EXIT_DETAIL_TIMEOUT_MS = 1000;

/**
 * 有活子进程时的**累计静默宽限**系数 —— 豁免最长延续到「初始窗口 × IDLE_EXEMPTION_SILENCE_FACTOR」
 * （按本进程内累计静默时长计，一次输出活动就归零），@since task_1797208582527_41。
 *
 * why 需要上界：豁免顺延是 `noteOutputActivity()` 的**整窗重启**（无输出的静默本身不重置它），
 *   探测又永远看到 jest 这类常驻 worker ⇒ 顺延无界，`idle_timeout_ms` 名存实亡（事故 _29：
 *   静默 60 分钟靠 wall-clock 才收尸）。这条预算把「有活子进程的静默等待」钉进有界区间，
 *   超出即按真静默收尸 —— 杀的能力从不让渡，只是给健康子代理留够干活时间。
 *
 * why 是 4：静态口径的**最小安全值** —— idle-child-activity 合约①以 30ms 窗口抽查 90ms 静默
 *   （3 个整窗的顺延都必须放行），预算 < 4 × 窗口会在第 4 个整窗到点时误杀。真机口径：
 *   dsh 类 CLI 在长推理间隙里保持本地 worker 活着是**健康形态**，4 个整窗 ≈ 12 分钟
 *   （core 缺省窗口 900s = 派单面推荐缺省 RECOMMENDED_IDLE_TIMEOUT_MS，
 *   src/app/services/idle-timeout-default.ts）的宽限
 *   远大于任何已知的子代理静默间隔，又远小于 1 小时的 wall-clock 上限。
 */
export const IDLE_EXEMPTION_SILENCE_FACTOR = 4;

/**
 * 豁免顺延的**连续次数上限**（@since task_1797427668153_26 · R2 返修）——
 *   连续豁免到第 3 次时**强收**（不再顺延）。
 *
 * why 需要：G2 canary（task_1797417852282_1）实测 90s 预期实跑 364s ——
 *   `sleep 600` 被当成「活着的子代理」，看门狗每拍都顺延，一路顺延到静默预算顶才判死。
 *   活性分级（挂起型子进程不算证据）已经把这条根因掐掉；这条上限是**第二道闸**：
 *   万一还有别的形态能骗过分级，也不许无限顺延。
 *
 * why 只在**分级快照**上生效（`productiveChildren` 缺席 ⇒ 沿用既有口径）：
 *   既有守卫（idle-child-activity 合约①）钉的是「3 个整窗的顺延必须放行」，
 *   改这条口径就得改既有断言 —— 而既有断言是**冻结**的（派单边界写死）。
 *   生产探测口恒产出分级字段 ⇒ 上限恒生效。
 */
export const IDLE_EXEMPTION_MAX_CONSECUTIVE = 2;

/**
 * 豁免顺延的**总时长上限**系数（@since task_1797427668153_26 · R2 返修）——
 *   顺延总时长 > 初始窗口 × 本系数 ⇒ 强收。
 *
 * 与 {@link IDLE_EXEMPTION_MAX_CONSECUTIVE} **同时**生效，取先到的那条（更严者）：
 *   两条在「窗口 W、连续顺延」下同时到顶（第 3 次到点时：连续次数 = 2 已满、顺延总时长 = 2W 已满）
 *   ⇒ 实测口径等价于「最多顺延 2 次、第 3 个整窗强收」。
 */
export const IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR = 2;

/**
 * 失败后诊断钩子的**有界等待**（ms）—— @since task_253。
 *
 * why 需要上界：诊断钩子背后是**真实的文件 IO**（读 CLI 自己的会话日志）——
 *   文件系统卡住（NFS 挂死 / 巨量目录）时，本轮收尾不能被它拖死。
 *   到点按「没诊断出来」处理 ⇒ 回落到既有的 `nonzero_exit`（**不编造**结论）。
 *
 * why 默认 2s：够读完一个会话目录的 `state.json` 与日志尾巴；
 *   又不至于让一次失败多等好几秒（失败路径本来就常被运维盯着）。
 *
 * @since mission_1796622577507_9：**重试通知诊断**（`diagnoseRetry`）**共用**这一个上界 ——
 *   它发生在 stdout 泵里（任务还在跑），更没有理由等更久。
 */
export const FAILURE_DIAGNOSIS_TIMEOUT_MS = 2000;

/**
 * 终止后「中止远端执行体」命令的**有界等待**（ms）—— @since task_1796765158931_4。
 *
 * why 需要上界：这条命令打的是网关（另一条连接），网关卡住 / 不回时本轮收尾不能被它拖死 ——
 *   任务已经判死，运维在等那条「已确认 / 可能仍在运行」的结论。到点 ⇒ killTree、按「未确认」收尾
 *   （**不编造**「已停下」）。
 * why 是 8000：adapter 侧给网关调用的 `--timeout`（openclaw：6000）必须**短于**这个值，
 *   正常情况下命令自己先超时退出、把失败原因带回 stdout / stderr；这里的上界只兜「连超时都不退」的形态。
 */
export const REMOTE_STOP_TIMEOUT_MS = 8000;

/**
 * 中止命令 stdout / stderr 各自的封顶（字符）—— 与主路径的 stderr 上限同一个量级（perf：数据不许无界）。
 * why 两路都要收：中止命令的结果可能打在 stdout（JSON 回执）也可能打在 stderr（报错尾巴），
 *   而 child_process 的管道两头都要有人读 —— 不读的一头写满 64 KiB 就会把命令自己堵死。
 */
export const REMOTE_STOP_OUTPUT_MAX_CHARS = 16 * 1024;

/**
 * 没有独占会话 id 时终局 error 里固定附的那句（@since task_1796765158931_4）——
 * 不执行任何命令，但必须把「执行体可能还活着」说出来。
 */
export const REMOTE_STOP_NO_SESSION_NOTE =
  '⚠ 执行体可能仍在运行：本任务没有独占的网关会话，没法安全中止';

/**
 * stderr 里收下的**限流** error 事件（@since task_260）—— `error` 且 `code === 'rate_limited'`。
 *
 * why 单独一个类型：它与 stdout 的限流事件**处置不同** ——
 *   stdout 的限流是「当场杀树、立刻终止」（task_246）；stderr 的限流是
 *   「进程已经非 0 退出后才被采纳」，不杀树（进程早就没了）。
 */
type StderrRateLimitEvent = Extract<TransportEvent, { readonly type: 'error' }>;

/**
 * 车道画像解析口的**签名**（@since task_1797493732943_7 · 车道画像）。
 *
 * 入参是 prepare **之前**的原始 {@link SpawnOptions}（车道成员判定三要素
 *   agentKind / model / characterId 都在上面）；出参是车道级豁免顺延总时长预算
 *   （`LaneRule.idleExemptionBudgetMs`），没命中车道 ⇒ undefined（= 常量缺省）。
 * 本类型住在 runtime.ts（本文件），**不**往 transport.ts 加 —— 那是本单禁写文件。
 */
export type LaneIdleProfileResolver = (options: SpawnOptions) => number | undefined;

/** runtime 依赖。 */
export interface CliTransportDeps {
  /** 子进程工厂（真实实现 node-process.ts；单测注入假工厂）。 */
  readonly factory: ProcessFactory;
  /**
   * 工作目录供给口（@since v3.44，task_165 / DESIGN-workspace §8 M0-01）。
   * 缺省 = `defaultCwdProvider`（返回 undefined）⇒ 子进程 cwd 与今天逐字节一致。
   */
  readonly cwdProvider?: CwdProvider;
  /** 日志回调；缺省不打日志（单测里静默，真机调试时接 console）。 */
  readonly logger?: (line: string) => void;
  /**
   * 死亡取证探针（@since task_1797237493981_51）—— 信号死亡时用来判「谁杀的」
   *   （自身发信号 / OOM / 沙箱撤场 / 外部信号 / 查不到）。
   * 缺省 = 生产实现（读 /proc、cgroup、Linux audit）；单测可注入伪实现。
   * 探针坏了**不许**把失败路径搞炸：取证失败 ⇒ 来源写 unknown（**不编造**）。
   */
  readonly deathEvidenceProbe?: DeathEvidenceProbe;
  /**
   * 死亡来源探针（@since task_1797326206263_30）—— systemd journal / dmesg 两路的实查。
   * 缺省 = 生产实现（经**注入的 ProcessFactory** 拉 journalctl / dmesg，有界 2s）；
   * 单测可注入假实现（不拉真命令）。
   * 探针坏了**不许**把失败路径搞炸：查不到 ⇒ 如实写「不可查」（**不编造**）。
   */
  readonly deathSourceProbe?: DeathSourceProbe;
  /**
   * **oomd 根因取证探针**（@since task_1797812985830_6 · mission_1797810656313_32）——
   *   exit ∈ [128,192]（信号死亡族，SIGKILL=137 在内）时：读 worker cgroup 的
   *   `memory.events`（oom_kill 计数）+ journal 里的 systemd-oomd 击杀行 ⇒
   *   结论句写进失败原因（真机两单：交付全绿却被 oomd 压力杀掉，任务面只看得见 exit=137）。
   *   缺省 = 生产实现（经**注入的 ProcessFactory** 拉 journalctl，有界 2s）；
   *   单测可注入假实现（不拉真命令）。
   *   探针坏了**不许**把失败路径搞炸：查不到 ⇒ 如实写「读不到」（**不编造**）。
   */
  readonly oomdKillEvidenceProbe?: OomdKillEvidenceProbe;
  /**
   * 失败后诊断钩子的**有界等待**（ms）—— @since task_253。
   * 缺省 {@link FAILURE_DIAGNOSIS_TIMEOUT_MS}；单测可注入小值（「钩子永不 resolve」那条用例）。
   * @since mission_1796622577507_9：重试通知诊断（`diagnoseRetry`）共用同一个值（没有另开一个旋钮）。
   */
  readonly failureDiagnosisTimeoutMs?: number;
  /**
   * 子进程活跃探测口（@since task_1797063003098_3）：空闲看门狗到点时，对以
   *   {@link CliProcessHandle.pid} 为根的进程树拍快照，用于区分
   *   「真静默」（杀）与「有活跃子进程的静默」（顺延）。
   * 缺省 = {@link defaultChildProcessActivityProbe}（恒「无子进程」）⇒ 行为与本单之前逐字一致；
   * 生产装配传 {@link ./proc-activity.ts} 的 createProcChildProcessActivityProbe（Linux 本机）。
   */
  readonly childProcessActivityProbe?: ChildProcessActivityProbe;
  /**
   * 车道画像解析口（@since task_1797493732943_7 · 车道画像）—— 问「这一轮 spawn 属于哪条车道，
   *   车道给多少**豁免顺延总时长预算**」。空闲看门狗强收豁免时用它替代常量缺省
   *   （`idleWindowMs × IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR`）。
   *
   * why 走 deps 注入而不是 SpawnOptions 新键：SpawnOptions 定义在 transport.ts
   *   （本单禁写文件），且既有守卫对 options 形状有钉死断言 —— 多余键会被逐键
   *   `toEqual` 断言抓出来（task-service-lane.test.ts 夹具口径）。车道成员判定要的
   *   「agentKind / model / characterId」三要素在 prepare **之前**的原始 options 上就有
   *   ⇒ 上层按同一份 options 查车道表，命中 ⇒ 给预算；没命中 / 没注入 ⇒ undefined
   *   ⇒ 常量缺省，**逐字节不变**。
   *
   * 口径（红线不松）：本口**只**换「顺延总时长预算」这一条封顶 —— 连豁次数上限
   *   （{@link IDLE_EXEMPTION_MAX_CONSECUTIVE}）、探活分级口径、双条件判死全部不动；
   *   预算到顶必杀（`idle_timeout`），判死语义只收紧面不改宽。
   *   钩子抛错按「车道没画像」处理（回落常量缺省，fail closed 的镜像 —— 探测是放宽面，
   *   它坏了绝不能把误杀放跑，也不许把看门狗带崩）。
   */
  readonly laneIdleProfileFor?: LaneIdleProfileResolver;
  /**
   * 工作区 git 提交活性探测口（@since task_1797277180972_7）：空闲看门狗判死**之前**问一次
   *   「挂载任务工作区的 HEAD 是不是已经不是派单基点了？」—— 是 ⇒ worker 在静默期里
   *   **交付过成果**（git log 可证）⇒ 它在干活，不是在挂死 ⇒ 豁免顺延并重置静默窗。
   * 缺省 = {@link defaultWorkspaceGitActivityProbe}（恒 null）⇒ 行为与本单之前逐字一致；
   * 生产装配传 {@link ./workspace-git-activity.ts} 的 createWorkspaceGitActivityProbe。
   */
  readonly workspaceGitActivityProbe?: WorkspaceGitActivityProbe;
  /**
   * 交付成形探针（@since task_1797817991848_18 · mission_1797817978810_17）——
   *   超预算裁决时问一次「挂载任务工作区的交付是否已成形」（HEAD 相对派单基点已前移）。
   * 缺省 = {@link defaultDeliveryFormProbe}（恒 null = 判不了 ⇒ 按未成形）⇒
   *   不注入时预算击杀语义与今日逐字一致（既有守卫用例零改动断言全绿）。
   */
  readonly deliveryFormProbe?: DeliveryFormProbe;
  /**
   * 会话事件流探活口（@since task_1797480027087_12 · ②级探活）—— 空闲看门狗判死**之前**问一次
   *   「这个 CLI 会话最近还有没有事件」（转写 / 会话状态的最近事件时间）。
   *   判死双条件 = **输出静默 AND 探活失败**：这一级判「活」⇒ 静默不算挂死 ⇒ 豁免顺延。
   *   缺省 = {@link defaultSessionEventLivenessProbe}（恒 null = 探不到）⇒ 行为与本单之前逐字一致；
   *   生产装配传 {@link ./session-event-liveness.ts} 的 createSessionEventLivenessProbe。
   */
  readonly sessionEventLivenessProbe?: SessionEventLivenessProbe;
  /**
   * CLI 状态查询探活口（@since task_1797480027087_12 · ③级探活）—— 问「CLI 进程此刻自己什么状态」
   *   （还在吗 / CPU 时间在长吗）。**可选**：没有状态源的通道降级为「判不了」（不提供证据）。
   *   缺省 = {@link defaultCliStatusLivenessProbe}（恒 null）；
   *   生产装配传 {@link ./cli-status-liveness.ts} 的 createCliStatusLivenessProbe。
   */
  readonly cliStatusLivenessProbe?: CliStatusLivenessProbe;
  /**
   * **native 依赖可加载性探针**（@since task_1797326082335_28）——
   *   派发**前**探一次「这次 spawn 实际用的 node 运行时，能不能加载这个 CLI 包根里的原生模块」。
   *   确证 ABI 失配 ⇒ 拉起前快速失败（带可行动修复指引）；探不动 ⇒ fail-open 放行 + 一行告警。
   *   缺省 = 生产实现（{@link createNativePreflightProbe}）；单测可注入假探针。
   */
  readonly nativePreflightProbe?: NativePreflightProbe;
}

/**
 * 只读收口（R2）：这一轮 spawn 要不要收紧到只读根、收紧成什么样。
 *
 * 口径（**三条同时成立**才收紧）：
 *   ① 这是一次**任务执行**（带 executionEnvironment）—— 普通聊天不收紧；
 *   ② 通道在六通道口径内（claude-code / openclaw / kimi / minimax / codex / dsh）；
 *   ③ 沙箱开关没被显式关掉（`STRATIX_SANDBOX_RO`，缺省开 —— 与 wake-adapter /
 *      delivery-gate-service 同一口径）。
 * 白名单由**同一处构造函数**算（sandbox-whitelist.ts）—— 六通道共用，不许每通道各写一份。
 */
function resolveSandboxPolicy(input: {
  readonly kind: string;
  readonly cwd?: string;
  readonly executionEnvironment?: TaskExecutionEnvironment;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly extraWritableDirs?: readonly string[];
}): SandboxPolicy | undefined {
  if (!input.executionEnvironment) return undefined;
  if (!isSandboxRoChannel(input.kind)) return undefined;
  const workspacePath = resolveTaskWorkspacePath({
    cwd: input.cwd,
    executionEnvironment: input.executionEnvironment,
  });
  const executionDirs = [input.executionEnvironment.dataDir, input.executionEnvironment.logDir].filter(
    (dir): dir is string => typeof dir === 'string' && dir.length > 0
  );
  return {
    writableDirs: buildSandboxWhitelist({
      workspacePath,
      executionDirs,
      env: input.env,
      // —— 附加可写仓（@since task_1797877158370_79）——
      //   来源字段 = 派单合同 `workspace.extra_rw_paths`（→ TaskWorkspaceSpec.extraRwPaths
      //   → task-service 的 executionOptionsFor → SpawnOptions.extraWritableDirs → 这里）；
      //   校验依据 = sandbox-whitelist.ts 的 checkExtraWritablePath（绝对路径 / 禁 .. /
      //   禁 .git / 禁 / / 禁 /proc·/dev 之下）+ 白名单构造处的存在性过滤（bwrap 碰到
      //   不存在的 bind 源会整体起不来）。缺省不带 ⇒ 清单逐字不变（零回归）。
      ...(input.extraWritableDirs !== undefined ? { extraWritableDirs: input.extraWritableDirs } : {}),
    }),
  };
}

/**
 * 造一个 CliTransport。
 * why adapter 与 runtime 分开：adapter 是纯函数（拼参数 + 解析一行），
 *   可以对着样例 JSONL 单测；runtime 只管进程生命周期，测一次就够。
 */
export function createCliTransport(adapter: CliAdapter, deps: CliTransportDeps): CliTransport {
  const logger = deps.logger ?? ((): void => { /* 默认静默 */ });
  const cwdProvider = deps.cwdProvider ?? defaultCwdProvider;
  /** 失败后诊断的有界等待（ms）—— 单测可注入小值。 */
  const diagnosisTimeoutMs = deps.failureDiagnosisTimeoutMs ?? FAILURE_DIAGNOSIS_TIMEOUT_MS;
  /**
   * 子进程活跃探测口（@since task_1797063003098_3）：缺省恒「无子进程」⇒
   *   空闲判定与之前逐字一致（增强缺席 = 零行为变更）。
   */
  const activityProbe = deps.childProcessActivityProbe ?? defaultChildProcessActivityProbe;
  /**
   * 工作区 git 提交活性探测口（@since task_1797277180972_7）：缺省恒「探测不到」⇒
   *   空闲判定与本单之前逐字一致（增强缺席 = 零行为变更）。
   */
  const gitActivityProbe = deps.workspaceGitActivityProbe ?? defaultWorkspaceGitActivityProbe;
  /**
   * 会话事件流探活口（@since task_1797480027087_12 · ②级探活）：缺省恒「探不到」⇒
   *   探活永远失败 ⇒ 判死口径与本单之前逐字一致（增强缺席 = 零行为变更）。
   */
  const sessionEventLivenessProbe =
    deps.sessionEventLivenessProbe ?? defaultSessionEventLivenessProbe;
  /**
   * CLI 状态查询探活口（@since task_1797480027087_12 · ③级探活）：缺省恒「探不到」⇒ 同上。
   */
  const cliStatusLivenessProbe = deps.cliStatusLivenessProbe ?? defaultCliStatusLivenessProbe;
  /**
   * 死亡取证探针（@since task_1797237493981_51）—— 缺省 = 生产实现（读本机 /proc、cgroup、audit）。
   * why 装配在传输层：取证要的是**子进程自己的**环境事实，传输层才拿得到 pid。
   */
  const deathProbe = deps.deathEvidenceProbe ?? createDeathEvidenceProbe();
  /**
   * 死亡来源探针（@since task_1797326206263_30）—— 缺省 = 生产实现。
   * why 装配在传输层：取证要的是**子进程自己的**环境事实（pid / 存活窗口），传输层才拿得到。
   */
  const deathSourceProbe = deps.deathSourceProbe ?? createLogDeathSourceProbe(deps.factory);
  /**
   * oomd 根因取证探针（@since task_1797812985830_6）—— 缺省 = 生产实现
   *   （读 worker cgroup 的 memory.events + 经注入的 ProcessFactory 拉 journalctl）。
   *   why 装配在传输层：worker cgroup 的路径只有传输层拿得到（它注入 spawn env）。
   */
  const oomdKillEvidenceProbe =
    deps.oomdKillEvidenceProbe ?? createOomdKillEvidenceProbe({ factory: deps.factory, logger });
  /**
   * native 依赖探针（@since task_1797326082335_28）—— 缺省 = 生产实现；
   *   单测可注入假探针（不依赖真机 npx 缓存状态与真 node）。
   */
  const nativeProbe = deps.nativePreflightProbe ?? createNativePreflightProbe();

  /**
   * 解析子进程工作目录（@since v3.44，task_165 / DESIGN-workspace §8 M0-01）。
   * 口径：**端口优先** —— 注入的 provider 给出值时以它为准（它才是工作目录的供给方）；
   *   provider 返回 undefined ⇒ 回落到 `SpawnOptions.cwd`（缺省即今天的口径，行为零变更）。
   * why 吞错降级：cwd 是「增强」不是「依赖」—— provider 坏了不该让整轮对话失败（照旧继承进程 cwd）。
   */
  const resolveCwd = (options: SpawnOptions): string | undefined => {
    let supplied: string | undefined;
    try {
      supplied = cwdProvider();
    } catch (error) {
      logger(`[cli-transport] cwdProvider 失败：${describe(error)}`);
    }
    return supplied ?? options.cwd;
  };

  async function* run(prompt: string, options: SpawnOptions): AsyncGenerator<TransportEvent> {
    // —— run 上下文（@since task_1797448002479_1）—— 非空 runId = 启用（口径见文件头「run 上下文」）。
    const runContext = options.runId ?? '';
    /** 失败相位字段：仅启用 run 上下文时盖上 ⇒ 未启用时事件对象形状逐字节不变。 */
    const phaseField = (phase: TransportPhase): { readonly phase?: TransportPhase } =>
      runContext === '' ? {} : { phase };
    // —— schema 能力门禁（@since task_1797456457006_1 · Agent 兼容 P0-3）——
    //   调用方要了最终结果 schema（responseSchema / responseSchemaPath），而 adapter 没有接线声明
    //   （或旗标形态与传参不匹配）⇒ prepare 之前就快速失败：无 accepted、工厂不调用、
    //   不产出伪造 structured 结果。
    // why 放最前：契约错配是**派单前就能判定**的事实，不该触发 prepare 的副作用（端口探测等），
    //   更不该拉起一个「schema 被静默吞掉」的子进程（口径与 MODEL_FLAG_KINDS 白名单一致：
    //   说出来，而不是假装支持）。两项同传也是契约错配 —— 不许猜调用方想要哪个。
    // why code 落 'cli_error' + 结构化 adapterCapability 标记：TransportErrorCode 词表有跨层
    //   镜像消费（chat-service 穷举映射 / task-engine 镜像词表），本轮禁写那些文件，
    //   不扩词表成员（能力错配语义由 transport.ts 的
    //   {@link ADAPTER_CAPABILITY_UNSUPPORTED_CODE} 结构化承载，上层不用解析文案）。
    const wantsSchema = options.responseSchema !== undefined || options.responseSchemaPath !== undefined;
    if (wantsSchema) {
      const support = adapterResponseSchemaSupport(adapter);
      const bothGiven = options.responseSchema !== undefined && options.responseSchemaPath !== undefined;
      const unsupported =
        bothGiven || support === null
        || (options.responseSchema !== undefined && support.form !== 'inline-schema')
        || (options.responseSchemaPath !== undefined && support.form !== 'file-path');
      if (unsupported) {
        yield {
          type: 'error',
          message: bothGiven
            ? `responseSchema 与 responseSchemaPath 只能传其一（${adapter.kind}）`
            : support === null
              ? `${adapter.kind} 未接线最终结果 schema（responseSchemaSupport 缺席）`
              : `${adapter.kind} 的 schema 旗标 ${support.flag} 不接受这种传参形态（form=${support.form}）`,
          code: 'cli_error',
          adapterCapability: ADAPTER_CAPABILITY_UNSUPPORTED_CODE,
          ...phaseField('prepare'),
        };
        return;
      }
    }
    // —— 准备（可失败：prepare 里做端口探测等）——
    let effective = options;
    if (adapter.prepare) {
      try {
        effective = await adapter.prepare(options);
      } catch (error) {
        yield {
          type: 'error',
          message: `准备阶段失败：${describe(error)}`,
          code: 'spawn_failed',
          deathChain: formatSpawnFailureChain(`准备阶段失败，进程没起来：${describe(error)}`),
          ...phaseField('prepare'),
        };
        return;
      }
    }
    /**
     * 本任务**独占的远端会话 id**（@since task_1796765158931_4）—— 终止后中止远端执行体时用的就是它。
     *
     * why 另记一份而不复用下面的 `sessionId`：`sessionId` 会被输出里的 session 事件改写（applySession），
     *   那是 CLI **回报**的会话标识，各家命名空间不同（uuid / sessionKey 都有可能）——
     *   中止命令必须瞄准**这条命令是用哪个 id 起的**（`--session-id` 那个值），不能拿回报值去拼。
     * why 空串按「没有」处理：没有独占会话就没法安全中止 —— 绝不去中止别人的会话。
     *
     * why 算在**这里**（prepare 之后）而不是下面事件流那段（@since task_1798275970352_96）：
     *   `prepare` 可能**改写**会话 id（openclaw 在「无 sessionId 且无 agentId」时自己种一个 uuid）⇒
     *   「生效的那份」只有 prepare 之后才知道。传输层**之上**的包装层
     *   （请求级超时护栏）手里只有调用方给的那份（可能是 null）⇒ 活性证据整条断链
     *   （真机事故 task_1798268852485_80：健康 worker 被 180s 零产出误杀）。
     */
    const launchSessionId =
      typeof effective.sessionId === 'string' && effective.sessionId.length > 0
        ? effective.sessionId
        : null;
    // —— 独占会话 id 回执（@since task_1798275970352_96）——
    //   把「生效的那份」告诉传输层之上的调用方（护栏据此接上会话事件流那一级活性证据）。
    //   钩子抛错 ⇒ 吞掉（只记日志）：回执坏了不许把 spawn 链带崩（增强缺席 = 零行为变更）。
    if (typeof effective.onLaunchSessionId === 'function') {
      try {
        effective.onLaunchSessionId(launchSessionId);
      } catch (error) {
        logger(`[cli-transport] 独占会话 id 回执失败（忽略，不影响本轮）：${describe(error)}`);
      }
    }

    // —— 拉起子进程 ——
    let handle: ReturnType<ProcessFactory>;
    // env 组装（@since v3.44，task_090）：CLI 进程要拿到代理 env，
    // 否则它的 WebFetch / curl 撞外网黑洞 → 空转重试零输出 → 120s 看门狗杀进程。
    // 口径（STRATIX_CLI_ENV > 主进程代理透传 > 调用方显式）见 spawn-env.ts 文件头；
    // 各 adapter 零改动 —— 注入点就在这层 spawn options 组装处。
    const executionEnvironment = options.executionEnvironment;
    // —— native 依赖预检的命令行（@since task_1797326082335_28）——
    //   给的是「这次 spawn 实际会执行的命令行」（binary + argv）⇒ 探测器据此解析
    //   **runner 实际会用的 node**（mise 钉版 / PATH）与**包根**（npx 缓存）。
    //   why 用 `effective`（prepare 之后、cwd 回填之前）而不是 `buildOptions`：
    //   `resolveCwd` 在 env 组装**之后**才算（工作区供给可能有副作用 ⇒ 预检不过时不该碰），
    //   而 cwd 只影响 argv 里的 `--cwd` 旗标（openclaw 一家）⇒ 与包根/运行时判定无关。
    //   why 单独再拼一次 argv：`buildOptions` 那次要留给真正的 spawn（argv 逐字不变），
    //   而 adapter 的 buildArgs 是**纯函数**（契约：adapter 无 IO）⇒ 拼两次等价。
    let nativeCommand: NativePreflightCommand | undefined;
    try {
      nativeCommand = { binary: adapter.binary, args: adapter.buildArgs(prompt, effective) };
    } catch (error) {
      // 拼不出命令行 ⇒ 探不了（fail-open 放行 + 一行日志；真正的 spawn 仍会照旧报那个错）。
      logger(`[cli-transport] native 依赖预检跳过：拼不出命令行（${describe(error)}）`);
    }
    // —— worker 侧 V8 堆预算（@since task_1798080294260_21）——
    //   根因（reports/ops/2026-12-23-worker-gate-node-oom.md）：Node 按**整机内存**自估堆上限，
    //   而 worker 被关进 3 GiB 的 cgroup ⇒ CLI 自己派生的 npm / jest / tsc 在堆里撞墙 ⇒
    //   V8 `FatalProcessOutOfMemory` ⇒ SIGABRT + coredump（真机 7 天约 55 次 node coredump）。
    //   预算从**同一份** worker 内存预算事实推导（./cgroup-limit.ts 的限额配置），
    //   封顶在硬限之下 ⇒ 撞 V8 的软墙（可控失败），不撞内核的硬墙（coredump）。
    //   显式环境变量（STRATIX_HEAP_BUDGET_MB / STRATIX_HEAP_MEMORY_TIER）压过推导（见 ./heap-budget.ts）。
    //   预算的**事实来源**：worker 的 cgroup 限额配置（同一份 —— cgroup-limit.ts 解析的
    //   worker-cgroup-limit 配置 / 环境变量）；限额关掉时按「硬限未知」处理（保守档）。
    //   只在**任务执行**路径注入（口径同本文件的「任务执行 vs 普通聊天」分界）：
    //   普通聊天跑在网关自己的 cgroup 里（没有 3 GiB 那种硬限）⇒ 不改它的 env（零影响）。
    const workerMemoryLimit = resolveWorkerMemoryLimitConfig({ env: process.env });
    const workerHeapBudgetMb =
      executionEnvironment !== undefined
        ? resolveWorkerHeapBudgetMb({
            workerMemoryMaxBytes: workerMemoryLimit.enabled ? workerMemoryLimit.memoryMaxBytes : null,
            platform: process.platform,
          })
        : undefined;
    const envAssembly = resolveSpawnEnv(effective.env, {
      fallbackDirs: resolveMiseFallbackDirs(executionEnvironment),
      ...(workerHeapBudgetMb !== undefined ? { heapBudgetMb: workerHeapBudgetMb } : {}),
      // —— 预检只在**任务执行**路径启用（@since task_1797268523202_91）——
      //   只读 HOME 是 worker / 任务环境的特征；普通聊天跑在用户自己的 HOME 下，
      //   不该被改 env。口径与 runtime 既有的「任务执行 vs 普通聊天」分界一致。
      preflight: executionEnvironment !== undefined,
      // —— native 依赖预检（@since task_1797326082335_28）——
      //   与上面那道闸同一个口径（只在任务执行路径做）；生产装配就在这里（注入真实探测器）。
      ...(executionEnvironment !== undefined && nativeCommand !== undefined
        ? { nativePreflight: { probe: nativeProbe, command: nativeCommand } }
        : {}),
    });
    for (const warning of envAssembly.warnings) logger(`[cli-transport] ${warning}`);
    // —— native 预检的 node 对照报告（@since task_1797770011520_7）——
    //   探测面（探针实测的那颗 node）⇄ 真实 exec 路径（CLI 进程实际会用的那颗 node）：
    //   **双方路径与版本**。单列一行而不塞进 warnings：`ok` 的既有口径是零告警
    //   （warnings 必须为空）⇒ 报告不能冒充告警；但这两行必须看得见
    //   （探针一致性回归时第一眼要看的就是「探的是哪颗 / 跑的是哪颗」）。
    if (envAssembly.report !== undefined) logger(`[cli-transport] ${envAssembly.report}`);
    // —— 开工预检快速失败（@since task_1797267467672_83）——
    //   mise 的 tracked-configs 目标目录不可写**且**没有可写备选 ⇒ 这里就带可读原因失败，
    //   不拉起子进程（否则 CLI 会以 exit=1 + 一句 mise WARN 收场，根因被 stderr 截断吃掉）。
    //   失败码沿用 spawn_failed（拉起失败那一档）；消息里直接写着「tracked-configs 目录不可写」。
    if (envAssembly.blocked) {
      yield {
        type: 'error',
        message: envAssembly.blocked.reason,
        code: 'spawn_failed',
        deathChain: formatSpawnFailureChain(`开工预检失败，进程没起来：${envAssembly.blocked.reason}`),
        ...phaseField('prepare'),
      };
      return;
    }
    // —— 拉起前一刻（@since task_253）——
    //   `resolveCwd(effective)` **只算一次**：既传给工厂，也留给失败诊断钩子
    //   （诊断方要按「子进程实际在哪儿跑」去找 CLI 自己的会话日志）。
    //   `startedAt` 是拉起前的时间戳 —— 诊断方用它判断「日志里哪一行属于这一轮」。
    const spawnCwd = resolveCwd(effective);
    // —— stdin 载荷（@since task_1797539918077_27 · P1-4）——
    //   谁走 stdin 是**adapter 声明的事实**（注册行 → spec → adapter）：
    //   声明 'prompt' ⇒ 本轮 prompt 不进 argv（custom adapter 侧 buildArgs 已把它拿掉），
    //   改由 stdin 送达；未声明 ⇒ 键缺席（stdin 仍 ignore，既有行为逐字不变）。
    //   why 由 runtime 统一转交：调用方不必各写一份「这个 agent 吃不吃 stdin」的判断
    //   （重述必然漂；注册行才是唯一 spec 来源）。
    const stdinPayload = adapter.stdinPayloadSource === 'prompt' ? prompt : undefined;
    // —— 给 adapter 拼参用的那份（@since B06a）——
    //   子进程**实际**拿到的工作目录（spawnCwd，上面只算一次的那个值）回填进 `cwd`：有的 CLI 除了进程
    //   cwd，还要把工作区作为旗标传进去（`openclaw agent exec --cwd`），两者必须同源 —— 所以拼参时给的
    //   不是调用方原样那份，而是解析后的这份。既有 adapter 都不读 `cwd` ⇒ 它们的 argv 逐字不变。
    const buildOptions: SpawnOptions = {
      ...(spawnCwd === undefined ? effective : { ...effective, cwd: spawnCwd }),
      // —— stdin 载荷（@since task_1797539918077_27 · P1-4）——
      //   adapter 声明「prompt 走 stdin」⇒ 本轮 prompt 不进 argv，改由 stdin 送达。
      //   未声明 ⇒ 键缺席（stdin 仍 ignore，既有行为逐字不变）。
      ...(stdinPayload !== undefined ? { stdinPayload } : {}),
    };
    const startedAt = Date.now();
    // —— 只读收口（R2 · @since task_1797095522556_21）——
    //   Linux 六通道的**任务** spawn 缺省把根收紧成只读 + 白名单开洞；
    //   非 Linux 由真实工厂记录降级并直跑。开关与 wake-adapter / delivery-gate-service 同一口径。
    const sandboxSwitch = parseSandboxRoSwitch(process.env[SANDBOX_RO_ENV_VAR]);
    if (sandboxSwitch.error !== undefined) logger(`[cli-transport] ${sandboxSwitch.error}`);
    const sandbox = sandboxSwitch.enabled
      ? resolveSandboxPolicy({
        kind: adapter.kind,
        cwd: spawnCwd,
        executionEnvironment,
        env: envAssembly.env,
        // —— 附加可写仓（@since task_1797877158370_79）——
        //   来源 = SpawnOptions.extraWritableDirs（任务合同 workspace.extra_rw_paths 经
        //   task-service 的 executionOptionsFor 带下来）；键缺席 ⇒ 沙箱清单逐字不变。
        ...(effective.extraWritableDirs !== undefined
          ? { extraWritableDirs: effective.extraWritableDirs }
          : {}),
      })
      : undefined;
    // —— 沙箱感知的 mise 状态 / 缓存目录重定向（state R3；cache task_1798798029821_10）——
    //   为什么这一步在**宿主预检之后**：宿主预检跑在网关宿主进程里 ⇒ 它回答的是
    //   「**宿主**可写吗」；而子进程跑在 bwrap 的 `--ro-bind / /` 里 ⇒ 决定 EROFS 的是
    //   「**沙箱里**可写吗」（真机根因：task_1798789942975_7 —— 宿主 `~/.local/state/mise`
    //   可写 ⇒ 宿主预检 kind=ok ⇒ 零注入；沙箱内同一条路径只读 ⇒ mise 建 tracked-configs
    //   软链时报 Read-only file system (os error 30)）。
    //   为什么能在这里拿到「沙箱事实」：白名单此刻才算出来（cwd 在预检之后才解析 ⇒
    //   预检不通过时连 cwdProvider 都不会被碰）⇒ 可写洞清单是**本轮真实**的那份。
    //   口径（见 mise-tracked-configs.ts 的 resolveMiseSandboxStateDir）：
    //     ① 非沙箱 / 非只读根 ⇒ 逐字不变（普通聊天与非沙箱任务零影响）；
    //     ② 现有状态目录已在沙箱可写洞内 ⇒ 保留（零注入）；
    //     ③ 不在洞内 ⇒ MISE_STATE_DIR 指向 <dataDir>/mise-state（该目录的父级已由生产
    //        沙箱 bind 成 rw）⇒ 让 mise 自己建 tracked-configs ⇒ 零 EROFS。
    //   **不开新 rw 洞**（只挪状态目录，不动白名单）；不改用户配置项；不改模型/凭据。
    const envAssemblyFinal = applyMiseSandboxRemediation(envAssembly, {
      env: { ...process.env, ...envAssembly.env },
      sandbox: sandbox
        ? { roRoot: true, writableDirs: sandbox.writableDirs }
        : undefined,
      fallbackDirs: resolveMiseFallbackDirs(executionEnvironment),
      cacheFallbackDirs: resolveMiseCacheFallbackDirs(executionEnvironment),
    });
    // 新增的告警（沙箱重定向那一行）单独打：宿主持有 env 组装那一段已经打过自己的。
    for (const warning of envAssemblyFinal.warnings.slice(envAssembly.warnings.length)) {
      logger(`[cli-transport] ${warning}`);
    }
    const env = executionEnvironment
      ? {
        ...resolveTaskExecutionEnv(envAssemblyFinal.env, executionEnvironment),
        // —— world 路径自持（worker 会话版，@since task_1798158934073_6）——
        //   与门禁**同一把尺、同一解析源**：解析发生在 lifecycle prepare（world-path.ts 的
        //   同一条链），这里只把租约携带的事实展开进 worker 会话进程 env。
        //   键缺席（未命中 / 显式关闭）⇒ env 与今天逐字一致（零回退）；
        //   普通聊天不带 executionEnvironment ⇒ 走上面分支，永不注入。
        ...(executionEnvironment.worldPath !== undefined
          ? { [WORLD_PATH_ENV_VAR]: executionEnvironment.worldPath }
          : {}),
      }
      : envAssemblyFinal.env;
    // —— 本轮**实际** argv（@since task_1798054656838_27 · R3 · spawn 留痕）——
    //   留痕用的就是这一份数组（与真正 spawn 的那份**同一个对象**）⇒ 留痕不会与事实漂移。
    const spawnArgs = adapter.buildArgs(prompt, buildOptions);
    /**
     * spawn 留痕（@since task_1798054656838_27 · R3）—— 打一行「这一轮到底拉起了什么」。
     *
     * why 需要它：线上「exit 0 + 秒收尾 + 零事件」那一档（真机事故 2026-12-24 01:32-01:46 dsh 三案）
     *   的**实际 argv 与退出码一直只能靠推断**（R2 战报 §2.4 的缺口）—— 补这一行，
     *   下一次同样的死亡**当场可查**（journal 里 grep spawn_trace）。
     *
     * 硬约束：**不打印 prompt 正文与任何凭据**（脱敏在 formatSpawnTrace 里做）。
     * 打不打：**只打「CLI 一个运行事件都没产出、也没投递过一条 message」的轮次**（死亡轮）
     *   + 拉起失败（spawn_failed）—— 正常轮不打（理由见 finally 处的注释）。
     */
    const emitSpawnTrace = (exitCode: number | null): void => {
      // —— node 运行时留痕（@since task_1798078110915_12）—— adapter 解析出来的
      //   「这轮会用哪颗 node」并进这一行；adapter 没给（键缺席）⇒ 这一行逐字不变。
      // —— node 运行时留痕（@since task_1798078110915_12）—— adapter 解析出来的
      //   「这轮会用哪颗 node」并进这一行；adapter 没给（键缺席）⇒ 这一行逐字不变。
      // —— 入口解析方式与最终 node 路径（@since task_1798133227938_40）——
      //   「这轮走的是 shim 还是直启」+「真正被 exec 的那颗 node 在哪」⇒ 直启那档当场可查。
      const spawnFacts = adapter.describeSpawn?.();
      const nodeBin = spawnFacts?.nodeBin;
      logger(
        formatSpawnTrace({
          kind: adapter.kind,
          binary: adapter.binary,
          args: spawnArgs,
          prompt,
          exitCode,
          lifetimeMs: Math.max(0, Date.now() - startedAt),
          cwd: spawnCwd ?? null,
          ...(nodeBin !== undefined ? { nodeBin } : {}),
          ...(spawnFacts?.launchMode !== undefined ? { launchMode: spawnFacts.launchMode } : {}),
          ...(spawnFacts?.nodePath !== undefined ? { nodePath: spawnFacts.nodePath } : {}),
        })
      );
    };
    try {
      handle = deps.factory(adapter.binary, spawnArgs, {
        cwd: spawnCwd,
        env,
        ...(executionEnvironment ? { executionEnvironment } : {}),
        ...(sandbox ? { sandbox } : {}),
        // —— stdin 载荷转交（@since task_1797539918077_27 · P1-4）——
        //   键缺席 = 工厂按缺省形态开 stdin（ignore）；给了 = 工厂开管道写进去。
        ...(stdinPayload !== undefined ? { stdinPayload } : {}),
      });
    } catch (error) {
      emitSpawnTrace(null); // spawn 留痕：进程压根没起来 ⇒ 退出码留空（@since task_1798054656838_27）
      yield {
        type: 'error',
        message: `拉起 ${adapter.binary} 失败：${describe(error)}`,
        code: 'spawn_failed',
        deathChain: formatSpawnFailureChain(`拉起 ${adapter.binary} 失败，进程没起来：${describe(error)}`),
        ...phaseField('launch'),
      };
      return;
    }

    // —— 受理回执（@since task_1797448002479_1 / AGENT-COMPAT §7.3）——
    //   进程**已拉起**才发 accepted：受理 ≠ 完成（done 才是成功 settle，error 才是失败 settle）。
    //   未启用 run 上下文 ⇒ 不发这条事件（流首形状与今天逐字节一致）。
    if (runContext !== '') {
      yield {
        type: 'accepted',
        receipt: { status: 'accepted', runId: runContext, kind: adapter.kind, binary: adapter.binary, startedAt },
      };
    }

    // —— 死亡取证（@since task_1797237493981_51）——
    //   基线必须在进程**还活着**的时候采（死后 /proc 就没了）：cgroup 计数 + mount namespace。
    const deathBaseline = deathProbe.captureBaseline(handle.pid);
    /** 死前最后 N 条输出（stdout + stderr）的环形缓冲 —— 有界，不许无限增长。 */
    const deathOutput = createDeathOutputBuffer();
    /** 本进程发出的 kill 账本 —— 「谁杀的」的第一顺位证据。 */
    const agentKills: AgentKillRecord[] = [];

    /**
     * 采集**死亡证据**（@since task_1797237493981_51）—— 信号死亡时的那一份。
     *
     * 口径：
     *   - 退出码**不是**信号型（且 exit 事件没带信号）⇒ evidence 为 null ⇒ 既有死因信封**逐字不变**
     *     （普通非 0 退出的失败归类与截断口径都不受影响）；
     *   - 信号死亡 ⇒ 带上四要素：信号名 / 来源判定 / 存活时长 / 死前输出；
     *   - 取证探针抛错 ⇒ 按「查不到」处理（来源写 unknown，**不编造**）。
     *
     * R5（task_1797332800898_54）：产出从「信封或 null」扩成 {@link DeathGathering} ——
     *   信封逐字不变（.evidence 仍是原来那份），另带 signal / facts / source 三件原料
     *   给死亡来源链组装用；探针只调一次（两处各调会慢且事实可能不一致）。
     */
    const collectDeathEvidence = async (exitCode: number): Promise<DeathGathering> => {
      const detail =
        handle.exitDetail === undefined
          ? null
          : await Promise.race([
              handle.exitDetail.catch(() => null),
              exitDetailTimeoutFallback(DEATH_EVIDENCE_EXIT_DETAIL_TIMEOUT_MS),
            ]);
      let signal: string | null;
      if (detail !== null) {
        if (detail.signal !== null) {
          // exit 事件带了信号 ⇒ **确实是被信号杀死的**。
          signal = detail.signal;
        } else {
          // exit 事件只带退出码 ⇒ 进程是**自己退的**（哪怕退出码是 143 那种信号型数字）
          //   ⇒ 不是信号死亡 ⇒ 既有死因信封逐字不变（失败归类不受影响）。
          return { evidence: null, signal: null, facts: null, source: null };
        }
      } else {
        // 句柄没带退出细节 ⇒ 按 POSIX 惯例从退出码反查信号名（128+N ⇒ 信号名；查不到 ⇒ null）。
        signal = signalNameForExitCode(exitCode);
      }
      if (signal === null) return { evidence: null, signal: null, facts: null, source: null };
      const until = Date.now();
      let facts: DeathFacts;
      try {
        facts = deathProbe.collectDeathFacts(deathBaseline, {
          pid: handle.pid,
          signal,
          signalNumber: signalNumberForName(signal),
          since: startedAt,
          until,
        });
      } catch (error) {
        facts = {
          oomKillCount: null,
          oomKillDelta: null,
          mountNsAlive: null,
          killEvent: null,
          notes: [`取证探针失败：${describe(error)}`],
        };
      }
      // 「自己发的 kill」：只看**信号相同且落在死亡前 5 秒内**的那一笔（更早的 kill 不是死因）。
      const recentAgentKill =
        [...agentKills].reverse().find((kill) => kill.signal === signal && until - kill.at <= 5_000) ??
        null;
      const source = determineDeathSource({
        signal,
        agentKill: recentAgentKill,
        baseline: deathBaseline,
        facts,
      });
      return {
        evidence: {
          exitCode,
          signal,
          source,
          lifetimeMs: until - startedAt,
          lastOutput: deathOutput.lines(),
        },
        signal,
        facts,
        source,
      };
    };

    /**
     * 采集 **oomd 根因证据**（@since task_1797812985830_6 · mission_1797810656313_32）。
     *
     * 口径（逐条都是「读事实，不编造」）：
     *   - 退出码**不在** [128,192]（信号死亡族）⇒ 不取（普通非 0 退出与本单无关）；
     *   - 这一轮**没有** worker cgroup 路径（没进限额组）⇒ 不取（无从判「是不是这个组被杀」）；
     *   - 取到了 ⇒ 探针读 worker cgroup 的 `memory.events` + journal 的 oomd 击杀行 ⇒ 结论句；
     *   - 探针抛错 ⇒ 按「读不到」处理（**不编造**）。
     *
     * why 要这一段：真机两单（task_1797807603173_21 / task_1797807627021_23）交付全绿却被
     *   systemd-oomd 以内存压力杀掉，任务面只有「exit=137」—— 根因要人肉翻 journal。
     */
    const collectOomdEvidence = async (exitCode: number): Promise<OomdKillEvidence | null> => {
      if (!Number.isInteger(exitCode) || exitCode < 128 || exitCode > 192) return null;
      const cgroupMountPath = effective.env?.[WORKER_CGROUP_PATH_ENV_VAR];
      if (typeof cgroupMountPath !== 'string' || cgroupMountPath.length === 0) return null;
      try {
        return await oomdKillEvidenceProbe.collect({
          cgroupMountPath,
          since: startedAt,
          until: Date.now(),
        });
      } catch (error) {
        logger(`[cli-transport] oomd 取证失败（按「读不到」处理）：${describe(error)}`);
        return null;
      }
    };

    /**
     * driver 侧计时器状态的当下读数（@since task_1797332800898_54 · R5）。
     * why 读标志而不是读定时器句柄：终止路径上定时器已被 clearTimeout 置 undefined，
     *   链组装时看句柄永远是「未武装」—— 标志（idleEverArmed / idleTimerFired /
     *   wallClockArmed / wallClockFired）才是死亡时刻状态的可靠账本。
     */
    const currentTimerState = (reasonOverride?: string | null): DeathTimerState => ({
      idleArmed: idleEverArmed,
      idleFired: idleTimerFired,
      idleWindowMs: effective.idleTimeoutMs ?? null,
      silenceMs: lastOutputAt === null ? null : Date.now() - lastOutputAt,
      wallClockArmed,
      wallClockFired,
      // 调用维度当前与合同墙钟共用同一条计时器（取更严的那一拍）⇒ 读数照抄墙钟账本；
      // 单独成字段是为了未来把「上游调用超时」做成独立计时器时链上口径不用再改。
      callArmed: wallClockArmed,
      callFired: wallClockFired,
      terminateReason: reasonOverride ?? terminateReason,
    });

    /**
     * 组装死亡来源链（@since task_1797332800898_54 · R5）。
     *
     * 五要素的落位：失败码在 error 事件的 code 上；退出码 / 死前输出尾部在死因信封里；
     *   通道（adapter.kind）任务侧自知；**kill 来源**是本链的职责 ——
     *   逐路判定（driver / cgroup / audit / journal / dmesg）+ 计时器状态 + 发送方。
     *
     * 口径：
     *   - driver：来源判定为 agent-kill（本进程发的 kill）⇒ hit；否则 miss（账本没对上）。
     *   - cgroup：存活窗口内 oom_kill 增量 > 0 ⇒ hit。
     *   - audit：kill 事件可查 ⇒ hit（发送方 = 事件里的发送方）。
     *   - journal / dmesg：**只在「信号死亡且非本进程 kill」时实探**（有界等待是探针自己的事，
     *     默认 2s）；driver 命中 / 非信号死亡 / pid 未知 ⇒ na（不探 —— 探测是给外部死因用的，
     *     driver 命中再去探 journal 只会添噪）。
     *   - 探针抛错 ⇒ na（**不编造**）。
     */
    const assembleDeathChain = async (input: {
      readonly exitCode: number | null;
      readonly signal: string | null;
      readonly facts: DeathFacts | null;
      readonly source: DeathSignalSource | null;
      /** 终止原因覆盖（结构化限流终局等）；缺省读 terminateReason。 */
      readonly reasonOverride?: string | null;
      /**
       * stderr / 失败诊断**采纳的限流终局**（@since task_1797343931564_13 · R7）。
       * why 单独一个入参：采纳点在 assembleDeathChain 调用**之前** yield 的那批
       *   （stderr 限流与诊断采纳的 error 事件），终止原因 / 结构化限流标志都盖不住它
       *   —— 不带这个入参，额度死亡的类别会被误收进 crash_exit。
       */
      readonly rateLimitedAdopted?: boolean;
    }): Promise<DeathSourceChain> => {
      const until = Date.now();
      const paths: DeathPathResult[] = [];

      // —— driver 路：是不是自己杀的 ——
      if (input.source?.kind === 'agent-kill') {
        paths.push({
          path: 'driver',
          hit: true,
          code: 'hit',
          detail: `本进程发出的 kill（${input.source.initiator}）`,
          senderPid: input.source.senderPid,
          senderName: input.source.senderName,
        });
      } else {
        paths.push({
          path: 'driver',
          hit: false,
          code: 'miss',
          detail: '账本里没有本进程发的同信号 kill',
        });
      }

      // —— cgroup 路：是不是 OOM 杀的 ——
      const oomDelta = input.facts?.oomKillDelta ?? null;
      if (oomDelta !== null && oomDelta > 0) {
        paths.push({ path: 'cgroup', hit: true, code: 'hit', detail: `oom_kill +${oomDelta}` });
      } else {
        paths.push({
          path: 'cgroup',
          hit: false,
          code: input.facts === null ? 'na' : 'miss',
          detail:
            input.facts === null
              ? '未查（非信号死亡，探针没调）'
              : '存活窗口内 oom_kill 计数无增长',
        });
      }

      // —— audit 路：kill 事件可不可查 ——
      const killEvent = input.facts?.killEvent ?? null;
      if (killEvent !== null) {
        paths.push({
          path: 'audit',
          hit: true,
          code: 'hit',
          detail: `kill 事件：发送方 ${killEvent.senderName}（pid=${killEvent.senderPid}）`,
          senderPid: killEvent.senderPid,
          senderName: killEvent.senderName,
        });
      } else {
        paths.push({
          path: 'audit',
          hit: false,
          code: input.facts === null ? 'na' : 'miss',
          detail:
            input.facts === null
              ? '未查（非信号死亡，探针没调）'
              : 'kill 事件不可查（audit 读不到或无记录）',
        });
      }

      // —— journal / dmesg 路：外部死因判定（只在「信号死亡且非本进程 kill」时实探）——
      const naPath = (path: 'journal' | 'dmesg', detail: string): DeathPathResult => ({
        path,
        hit: false,
        code: 'na',
        detail,
      });
      const probeExternal =
        input.signal !== null &&
        input.source !== null &&
        input.source.kind !== 'agent-kill' &&
        handle.pid !== undefined;
      if (!probeExternal) {
        const why =
          input.signal === null
            ? '未查（非信号死亡）'
            : input.source?.kind === 'agent-kill'
              ? '未查（本进程发的 kill，driver 路已命中）'
              : '未查（pid 未知，无从查起）';
        paths.push(naPath('journal', why), naPath('dmesg', why));
      } else {
        const probeQuery = { pid: handle.pid as number, since: startedAt, until };
        const [journal, dmesg] = await Promise.all([
          deathSourceProbe.probeJournal(probeQuery).catch(() => naPath('journal', '探针失败（不可查）')),
          deathSourceProbe.probeDmesg(probeQuery).catch(() => naPath('dmesg', '探针失败（不可查）')),
        ]);
        paths.push(journal, dmesg);
      }

      // —— 发送方提取：driver 优先，其次 audit，再次 journal ——
      let senderPid: number | null = null;
      let senderName: string | null = null;
      let senderVia: string | null = null;
      const driver = paths.find((p) => p.path === 'driver' && p.hit);
      const audited = paths.find((p) => p.path === 'audit' && p.hit);
      const journaled = paths.find((p) => p.path === 'journal' && p.hit);
      if (driver !== undefined) {
        senderPid = driver.senderPid ?? null;
        senderName = driver.senderName ?? null;
        senderVia = 'driver';
      } else if (audited !== undefined) {
        senderPid = audited.senderPid ?? null;
        senderName = audited.senderName ?? null;
        senderVia = 'audit';
      } else if (journaled !== undefined) {
        senderPid = journaled.senderPid ?? null;
        senderName = journaled.senderName ?? null;
        senderVia = 'journal';
      }

      // —— 死因收口三件（@since task_1797343931564_13 · R7）——
      //   category 按「死亡那一刻」的判定首因胜出；at 取链组装时刻（即死亡取证时刻）；
      //   lo 取死前输出的最后一条（一条都没有 ⇒ null，不编造）。
      const deathCategory = classifyDeathCategory({
        rateLimited,
        rateLimitedAdopted: input.rateLimitedAdopted ?? false,
        terminateReason: input.reasonOverride ?? terminateReason,
        signal: input.signal,
      });
      const lastLines = deathOutput.lines();
      const lastOutputEvent = lastLines.length > 0 ? (lastLines.at(-1) as string) : null;
      return {
        deathCategory,
        at: until,
        lastOutputEvent,
        signal: input.signal,
        signalNumber: signalNumberForName(input.signal),
        exitCode: input.exitCode,
        senderPid,
        senderName,
        senderVia,
        paths,
        timers: currentTimerState(input.reasonOverride),
      };
    };

    /**
     * 结构化限流终局的链（@since task_1797332800898_54 · R5）—— **同步组装**：
     *   pumpEvents 是同步 generator，yield 那一刻进程**刚被杀树还没死** ⇒
     *   退出码未知（null，如实）、信号未知（null）、发送方已知（本进程发了
     *   killTree('rate_limited')）⇒ driver 路 hit，其余路 na（进程还没死，无从查）。
     */
    const assembleRateLimitChain = (): DeathSourceChain => ({
      deathCategory: 'quota_death',
      at: Date.now(),
      lastOutputEvent: null,
      signal: null,
      signalNumber: null,
      exitCode: null,
      senderPid: process.pid,
      senderName: agentSenderProcessName(),
      senderVia: 'driver',
      paths: [
        { path: 'driver', hit: true, code: 'hit', detail: '限流触发，本进程杀树' },
        { path: 'cgroup', hit: false, code: 'na', detail: '未查（进程尚未死亡）' },
        { path: 'audit', hit: false, code: 'na', detail: '未查（进程尚未死亡）' },
        { path: 'journal', hit: false, code: 'na', detail: '未查（进程尚未死亡）' },
        { path: 'dmesg', hit: false, code: 'na', detail: '未查（进程尚未死亡）' },
      ],
      timers: currentTimerState('rate_limited'),
    });

    // —— 状态 ——
    /**
     * 终止原因：取消与超时**共用同一条终止路径**（都是 killTree + 结束流），
     * 只有对外的错误码不同。故用个字段记原因，而不是两个布尔量（两个布尔量容易漏判：
     * 超时后进程非 0 退出，若先判「非 0 退出」就会把超时误报成 CLI 失败）。
     */
    let terminateReason: 'aborted' | 'timeout' | 'idle_timeout' | 'output_budget_exceeded' | null = null;
    /**
     * idle 看门狗的「曾武装 / 已触发」账本（@since task_1797332800898_54 · R5）。
     * why 要另记账本：终止路径上定时器已被 clearTimeout 置 undefined，
     *   链组装时看句柄永远是「未武装」—— 标志才是死亡时刻状态的可靠账本。
     */
    let idleEverArmed = false;
    let idleTimerFired = false;
    /**
     * 车道画像的**豁免顺延总时长预算**（@since task_1797493732943_7）—— 车道可配的
     *   绝对时长封顶（`LaneRule.idleExemptionBudgetMs`）。null = 本轮没有车道画像 ⇒
     *   **缺省体制**（既有豁免封顶逐字不动：静默预算 + 连豁上限 + 顺延系数）；
     *   非 null = **车道体制**（唯一封顶 = 顺延总时长预算，到顶必杀 —— 见 onIdleDeadline）。
     * 取一次钉死（spawn 时）：车道表是服务级静态配置，同一轮 spawn 中途不许漂移。
     */
    let laneIdleExemptionBudgetMs: number | null = null;
    try {
      const profile = deps.laneIdleProfileFor?.(options);
      if (profile !== undefined && profile !== null && Number.isFinite(profile) && profile > 0) {
        laneIdleExemptionBudgetMs = profile;
      }
    } catch (error) {
      // 钩子坏了按「没有车道画像」处理（回落常量缺省）—— 不许把 spawn 链带崩。
      logger(`[cli-transport] 车道画像解析失败（按无画像处理，豁免预算走常量缺省）：${describe(error)}`);
    }
    let lastText: string | null = null;
    let sessionId: string | null = effective.sessionId ?? null;
    /** 已经报错过就不要再补 done —— 「失败」与「正常结束」是两种语义，不能同时出现。 */
    let failed = false;
    /**
     * 结构化限流已命中（@since task_246）：收到 error{code:'rate_limited'} 后立刻杀树，
     *   不让 CLI 内部把剩余重试跑完（事故里单个任务撞了 10 次 429 才失败）。
     *   终局只有一个失败语义：这条 error 即终态，**不再补 done / 不再补 error**，
     *   随后的非 0 退出（killTree 造成的 143）也不许改写分类。
     */
    let rateLimited = false;

    /**
     * 预算优雅收尾的**状态账本**（@since task_1797817991848_18 · mission_1797817978810_17）。
     *
     * - `budgetGracefulStarted`：裁决的幂等闸 —— 成形判定**只问一次**（探针有 IO，
     *   事件风暴里不逐条重问）；已裁决过 ⇒ 后续 admit 一律走「已裁决」的快路径。
     * - `budgetGracefulComplete`：true = 「交付已成形 + 超预算」的优雅收尾成立 ——
     *   击杀被豁免，终局由收尾链按 exit 0 补 done（带 budgetGracefulComplete 标记）。
     */
    let budgetGracefulStarted = false;
    let budgetGracefulComplete = false;

    /**
     * 预算击杀前的**未成形宽限窗**账本（@since task_1798366434405_50 · mission_1798359647229_41）。
     *
     * 背景（R1 事故 task_1798354347777_3）：dsh 车道 worker 跑 64 分钟，输出事件到预算 1000 被直接
     *   判死 —— 实现 + 测试完整，但战报（纯文件落盘、未 commit）没来得及写：HEAD 未动 ⇒ 成形
     *   探针判「未成形」⇒ 即刻 SIGTERM，worker 被剥夺收尾机会，战报全靠收尾 WIP 快照兜底。
     *
     * 口径：探针**明确交 false**（未成形）且 `budgetOverflowGraceMs > 0` ⇒ 开窗（{@link openBudgetGraceWindow}）：
     *   停输入（admit 持续 false）+ 停 idle 判死（restartIdleWindow 守卫）+ 武装**一个有限**定时器；
     *   窗内自然退出 ⇒ 收尾处再探一次 HEAD（前移 ⇒ 转优雅 complete 标记；否则照常回执链）；
     *   窗满仍在跑 ⇒ 再探一次 HEAD ⇒ 前移转成形豁免同款优雅 complete，未前移照旧击杀。
     *   判不了（null / 缺席 / 无工作区 / 抛错）**不开窗**（fail closed，与既有击杀语义逐字一致）。
     *   墙钟 / abort 不让渡：它们先赢 ⇒ 首因收尾，窗到期回调按 terminateReason 让位。
     *
     * - `budgetGraceWindowOpen`：true = 宽限窗已开且尚未了结（收尾处据此补探针）；
     * - `budgetGraceWindowTimer`：窗定时器句柄（进程退出 / 流收尾时清掉）。
     */
    let budgetGraceWindowOpen = false;
    let budgetGraceWindowTimer: ReturnType<typeof setTimeout> | undefined;
    /** 生效宽限窗（ms）；非正数 / 非有限 = 不启用（即刻击杀的既有语义）。spawn 时取一次钉死。 */
    const budgetOverflowGraceMs =
      effective.budgetOverflowGraceMs !== undefined &&
      Number.isFinite(effective.budgetOverflowGraceMs) &&
      effective.budgetOverflowGraceMs > 0
        ? effective.budgetOverflowGraceMs
        : 0;

    /**
     * 记下会话 id；**重复的同一个 id 不再上送**。
     * why 去重：CLI 往往在**每一条**事件里都带着 session id（opencode 每条都带），
     *   照单全收会往聊天记录里灌几十条一模一样的「会话建立」消息。
     *   会话 id 变了才算新会话（这时才上送）。
     */
    const applySession = (id: string): boolean => {
      if (id === sessionId) return false;
      sessionId = id;
      return true;
    };

    /**
     * 本轮**最后见到**的用量（@since B06a）：adapter 在 message / error 事件上带了 `usage` / `costUsd` 才有值。
     * 收尾时带进 `done`、打一行日志（见文件头「用量与退出码」）。两个值各自记最后一次 ——
     * 上游在最后一条事件上给的数最准（中途的读数是累计中的）。
     */
    let seenUsage: TransportUsage | undefined;
    let seenCostUsd: number | undefined;
    /**
     * 本轮**最后见到**的实跑模型（@since task_1797910368377_15）—— CLI 自报的
     *   `model`（usage 回执 / 信封顶层）。带进收尾 `done`，这样只看 done 的调用方
     *   （落账 / 面板）不必再逐条翻 message / error。
     * why 跟 usage 同一套纪律：**只搬运上游自报的**，没见到就不带这个键
     *   （绝不拿「请求的模型」冒充实跑）。
     */
    let seenModel: string | undefined;
    const noteUsage = (event: TransportEvent): void => {
      if (event.type !== 'message' && event.type !== 'error') return;
      if (event.usage !== undefined) seenUsage = event.usage;
      if (event.costUsd !== undefined) seenCostUsd = event.costUsd;
      if (event.model !== undefined) seenModel = event.model;
    };
    /** 带进收尾 done / 普通 nonzero_exit 的用量字段（一个都没见到 ⇒ `{}`，事件形状与改动前逐字相同）。 */
    const usageFields = (): TransportUsageFields => ({
      ...(seenUsage !== undefined ? { usage: seenUsage } : {}),
      ...(seenCostUsd !== undefined ? { costUsd: seenCostUsd } : {}),
      ...(seenModel !== undefined ? { model: seenModel } : {}),
    });
    /**
     * 读本轮主进程 pid（@since task_1797063003098_3）：句柄是拉起后才造出来的，
     *   到点时再读 —— 早读会拿到 undefined。
     */
    const currentPid = (): number | undefined => handle.pid;

    /**
     * TERM 之后**有界**的 KILL 兜底定时器（@since task_241）。
     * why 是「有界」而不是「无限等」：CLI 可能忽略 SIGTERM ⇒ 边界不退出 ⇒
     *   detached 后代一直活、端口一直占着（历史事故的形状）。
     * why 只杀本任务的边界：killTree 走的是**本任务自己的进程组 / PID namespace**，
     *   不按进程名、不按端口扫 ⇒ owner dev 与并行角色任务不受影响。
     */
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    /**
     * 杀进程树（失败只记日志 —— 杀不掉不该把整轮对话也炸了）。
     * @since task_241：TERM 之后挂**有界 KILL 兜底** —— CLI 忽略 SIGTERM 时边界仍能被强杀收掉。
     * @since task_246：从 terminate 里**抽成独立函数** —— 「结构化限流」终局要求
     *   立刻杀树（不让 CLI 把内部剩余重试跑完），那条路径不走 terminate，
     *   但同样需要 TERM + 有界 KILL 兜底，不能只发一个软信号。
     */
    /**
     * 记一笔「本进程发出的 kill」（@since task_1797237493981_51）——
     *   这是「信号来源 = 自身发信号」的唯一**可查**依据（发送方 pid / 进程名 / 触发原因）。
     */
    const recordAgentKill = (signal: string, initiator: string): void => {
      agentKills.push({ signal, at: Date.now(), targetPid: handle.pid, initiator });
    };

    /** 最近一次杀树的发起方标签（死因链 / 结算宽限日志引用）：terminate 的 reason 即发起方。 */
    let lastKillInitiator: string | null = null;

    /**
     * 进程树**收割**的 promise（@since task_1797427668153_26 · R2 返修）——
     *   收割器在**发信号之前**抓齐子孙名单，再逐个点名收，最后轮询确认零残留。
     * why 要单独一条路：killTree 只发**组信号**；bwrap + 独立 PID namespace 形态下，
     *   命名空间里的 worker 自成一组 ⇒ 组信号打不到它的后代（G2 canary task_1797417852282_1
     *   实测：判死后 `sleep 600` 残留 pid 2620262，只能靠父会话手工 kill）。
     * null = 没挂上收割器（假工厂 / 拉起即失败）⇒ 结算口径与改动前逐字一致。
     */
    let reapPromise: Promise<ReapReport | null> | null = null;

    /**
     * 挂上收割器（幂等：reapPromise 已挂 ⇒ no-op）（@since task_1797469483209_38）。
     * why 抽出来：挂接点不止 killTree 一处 —— stdio 排干超时的强杀发生在
     *   extendExitDrain 的定时器回调里（不经过 killTree）⇒ 此前不挂 reapPromise，
     *   settleReap 拿 null 什么都不做，排干路径的树死确认就是空的。语义与
     *   killTree 原挂接逐字一致。
     */
    const armReap = (): void => {
      if (handle.reapTree !== undefined && reapPromise === null) {
        try {
          reapPromise = handle.reapTree().catch((error: unknown) => {
            logger(`[cli-transport] 进程树收割失败：${describe(error)}`);
            return null;
          });
        } catch (error) {
          logger(`[cli-transport] 进程树收割启动失败：${describe(error)}`);
        }
      }
    };

    const killTree = (initiator: string): void => {
      lastKillInitiator = initiator;
      recordAgentKill('SIGTERM', initiator);
      // —— 先取证再杀（@since task_1797427668153_26）——
      //   顺序有讲究：收割器必须在**任何 kill 之前**把子孙名单抓齐 ——
      //   根进程一死，它的子孙会被 init 收养（ppid 变 1），名单就再也抓不到了。
      //   reapTree 内部在第一个 await 之前同步完成取证 ⇒ 调用顺序即保证。
      armReap();
      try {
        handle.killTree('SIGTERM');
      } catch (error) {
        logger(`[cli-transport] killTree 失败：${describe(error)}`);
      }
      // 兜底：TERM 之后边界仍未退出 ⇒ 强杀（只针对本任务的边界）。
      killTimer = setTimeout(() => {
        recordAgentKill('SIGKILL', `${initiator}·KILL 兜底`);
        try {
          handle.killTree('SIGKILL');
        } catch (error) {
          logger(`[cli-transport] killTree(SIGKILL) 失败：${describe(error)}`);
        }
      }, KILL_ESCALATION_DELAY_MS);
      // 杀树已发出 ⇒ 从这一刻起 exit 事件必须在宽限内 settle；武装点统一放在这里
      //   （terminate 四类 + 结构化限流直杀全覆盖；进程已退出时早退，既有路径零改动）。
      armExitSettleGrace();
    };

    /**
     * 收割结算（@since task_1797427668153_26 · R2 返修）——
     *   等收割器回报「零残留」再结算判死回执（**先收干净，再下结论**）。
     * why 不把计数塞进 error 事件的顶层：判死回执的**顶层形状是冻结契约**
     *   （失败码词表 / 顶层字段都不许动）⇒ 收割计数走**日志行 + 可选钩子**。
     */
    const settleReap = async (): Promise<ReapReport | null> => {
      if (reapPromise === null) return null;
      const report = await reapPromise;
      if (report === null) return null;
      logger(
        `[cli-transport] 进程树收割结算：根 pid ${report.rootPid}，` +
          `子孙 ${report.descendants} 个，发出信号 ${report.signalled} 个 / 组 ${report.groupsSignalled} 个，` +
          `${report.escalated ? '已升级 SIGKILL，' : ''}残留 ${report.survivors} 个` +
          `（耗时 ${report.waitedMs}ms，零残留=${report.zeroResidue ? '是' : '否'}）`
      );
      const hook = effective.onProcessReaped;
      if (hook !== undefined) {
        try {
          hook(report);
        } catch (error) {
          logger(`[cli-transport] 收割回执钩子抛错（忽略，不改裁决）：${describe(error)}`);
        }
      }
      return report;
    };

    const terminate = (reason: 'aborted' | 'timeout' | 'idle_timeout' | 'output_budget_exceeded'): void => {
      // 第一原因胜出：wall-clock、idle、取消可能同一拍落地，后到的不能改写失败分类。
      if (terminateReason !== null) return;
      // —— 硬超时分类闭环（@since task_1797371362163_5；@since task_1797517762540_100 · B-2 改判据）——
      //   外层巡检在 deadline 已过之后才送达的 abort，只是 wall-clock 的**执行者**：
      //   到点这个事实早已成立（本进程的 timer 因事件循环拥堵迟到没抢到首拍）。
      //   此刻仍按 aborted 分类会让终态落成「已中断」，把超时事故伪装成人为取消
      //   （真实事故 1797343931564_13：failed 文案「已中断：…兜底巡检强制收尾」）。
      //   ⇒ deadline 已过 ⇒ 改按首因 timeout 收尾；deadline 未到（人为取消）照旧 aborted。
      //   why 判据是**绝对到期时刻**而不是「spawn 时刻 + timeoutMs」（B-2）：
      //   派单侧的兜底巡检从 task.startedAt 起算、本进程的墙钟从 spawn 起算 ⇒ 两个锚点差几秒
      //   ⇒ 「已过点」判定在巡检早到时必然不成立（t76 实测早到 2.198s）⇒ 翻转守卫漏判。
      //   现在两边共用同一个绝对到期时刻（{@link SpawnOptions.timeoutDeadlineAt}）⇒ 这条判据才立得住。
      if (
        reason === 'aborted' &&
        wallClockArmed &&
        !wallClockFired &&
        wallClockDeadlineAt !== null &&
        Date.now() >= wallClockDeadlineAt
      ) {
        wallClockFired = true;
        logger(
          `[cli-transport] ${adapter.kind} abort 送达时 wall-clock 已过点 ` +
            `（到期时刻 ${wallClockDeadlineAt}，存活 ${Date.now() - startedAt}ms）：` +
            `按首因 timeout 收尾（abort 只是到点的执行者）`
        );
        reason = 'timeout';
      }
      terminateReason = reason;
      // 未成形宽限窗随首因终止作废（@since task_1798366434405_50）：墙钟 / abort / idle 等赢下首因 ⇒
      //   窗到期回调不再有资格裁决（它自己也按 terminateReason 让位，这里清掉只是不留悬挂定时器）。
      if (budgetGraceWindowTimer !== undefined) clearTimeout(budgetGraceWindowTimer);
      budgetGraceWindowTimer = undefined;
      killTree(reason);
    };

    /**
     * 外部 abort 的原因判定（@since task_1797517762540_100 · B-2）——
     *   兜底巡检收尸时的 abort 带 {@link TASK_TIMEOUT_REAP_REASON} ⇒ 那是「硬超时到点」的
     *   **执行者**，不是人为取消 ⇒ 按首因 timeout 收尾。
     *   why 不靠时钟翻转判（B-2 的根因）：翻转守卫拿「spawn 起算的墙钟」比「task.startedAt 起算的
     *   巡检 deadline」，两个锚点差几秒 ⇒ 巡检早到时翻转必然不触发 ⇒ 墙钟杀被记成取消。
     *   读 abort 原因**等值**匹配 ⇒ 只有兜底巡检那一条算数（人为停止的原因字面量各不相同，不会误判）。
     */
    const abortReasonFor = (): 'aborted' | 'timeout' => {
      const reason = effective.signal?.reason;
      if (!isTimeoutReapReason(reason)) return 'aborted';
      // 收尸 abort 到达 ⇒ 墙钟确实已到点 ⇒ 账本如实记「已触发」（不是「武装未触发」）。
      if (wallClockArmed) wallClockFired = true;
      logger(
        `[cli-transport] ${adapter.kind} 收到兜底巡检的收尸 abort（${TASK_TIMEOUT_REAP_REASON}）：` +
          `按首因 timeout 收尾（abort 只是墙钟到点的执行者）`
      );
      return 'timeout';
    };

    const onAbort = (): void => terminate(abortReasonFor());

    let timer: ReturnType<typeof setTimeout> | undefined;
    /** wall-clock 超时计时器的「曾武装 / 已触发」账本（R5 死亡来源链用，口径同 idle）。 */
    let wallClockArmed = false;
    let wallClockFired = false;
    /**
     * 墙钟的**绝对到期时刻**（epoch ms）—— 与派单侧兜底巡检的 deadline 同一个时刻（B-2）。
     * 缺省（调用方没给绝对到期时刻）⇒ 回退「spawn 时刻 + timeoutMs」（既有口径逐字不变）。
     *
     * ============ P1-4：adapter 自带看门狗（@since task_1797539918077_27）============
     * adapter 可以自带一份墙钟预算（{@link CliAdapter.watchdogTimeoutMs}）——
     *   本单**不另建计时器体系**：它复用的就是下面这条既有 wall-clock 通道
     *   （同一套 terminate('timeout') → killTree → 收割链），到点分类也是既有的 timeout。
     * 口径（三条，硬）：
     *   1. **未声明 = 不武装**（既有行为逐字不变：没有外层 timeout 就没有墙钟）；
     *   2. 与调用方外层硬超时同时存在 ⇒ **取更严（更小）**的那一个；
     *   3. **绝不用 adapter 声明放大外层任务超时**（挂死的 CLI 不能吊死一轮对话，
     *      也不能反过来把外层预算拖长）。
     */
    const callerDeadlineAt: number | null =
      effective.timeoutDeadlineAt !== undefined &&
      Number.isFinite(effective.timeoutDeadlineAt) &&
      effective.timeoutDeadlineAt > 0
        ? effective.timeoutDeadlineAt
        : effective.timeoutMs !== undefined && effective.timeoutMs > 0
          ? startedAt + effective.timeoutMs
          : null;
    /** adapter 看门狗的到期时刻（相对 spawn 时刻算 —— 与 timeoutMs 同一锚点）。 */
    const adapterDeadlineAt: number | null =
      adapter.watchdogTimeoutMs !== undefined &&
      Number.isFinite(adapter.watchdogTimeoutMs) &&
      adapter.watchdogTimeoutMs > 0
        ? startedAt + adapter.watchdogTimeoutMs
        : null;
    let wallClockDeadlineAt: number | null =
      callerDeadlineAt === null
        ? adapterDeadlineAt
        : adapterDeadlineAt === null
          ? callerDeadlineAt
          : Math.min(callerDeadlineAt, adapterDeadlineAt);
    if (wallClockDeadlineAt !== null) {
      wallClockArmed = true;
      // 到期时刻已经过去（开工间隙就吃掉了整个预算）⇒ 立刻到点（不排一个已经过期的定时器）。
      const delayMs = Math.max(0, wallClockDeadlineAt - Date.now());
      timer = setTimeout(() => {
        wallClockFired = true;
        terminate('timeout');
      }, delayMs);
    }

    /**
     * 墙钟**续期**句柄（steer 延时模式，@since task_1797841281754_3）——
     *   追加授权受理后，派单侧（task-service）把合同墙钟的到期时刻往后推；
     *   本单已武装的 timer 必须跟着同一个时刻走，否则外层巡检已按新期限放行、
     *   本进程的 timer 还按旧期限到点杀（两端锚点再度分叉，B-2 的教训同款）。
     * 口径（四条，硬）：
     *   1. **只延不缩**：`at` 不比当前到期时刻更晚 ⇒ 拒（返回 false）——「缩」在受理层就不可表达；
     *   2. **已触发 ⇒ 拒**：墙钟已到点（含收尸 abort 记账的那一路），事后回填没有意义；
     *   3. **未武装 / 非有限 ⇒ 拒**：没有墙钟的单不凭空造一个；时刻不合法不收；
     *   4. 受理成功 ⇒ 清旧 timer、按新到期时刻重排**同一条** terminate('timeout') 通路
     *      （不另建计时器体系，与 P1-4 adapter 看门狗共用既有 wall-clock 通道）。
     * 返回是否受理（false = 调用方只记日志、不视为失败）。
     */
    const extendDeadlineAt = (at: number): boolean => {
      if (wallClockFired || !wallClockArmed) return false;
      if (!Number.isFinite(at)) return false;
      if (wallClockDeadlineAt !== null && at <= wallClockDeadlineAt) return false;
      const previousDeadlineAt = wallClockDeadlineAt;
      wallClockDeadlineAt = Math.max(previousDeadlineAt ?? at, at);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        wallClockFired = true;
        terminate('timeout');
      }, Math.max(0, wallClockDeadlineAt - Date.now()));
      logger(
        `[cli-transport] ${adapter.kind} wall-clock 续期受理：到期时刻 ` +
          `${previousDeadlineAt} → ${wallClockDeadlineAt}（同一条 timeout 通路重排）`
      );
      return true;
    };
    // 派单侧登记续期句柄的钩子：武装裁定完成后递出（缺省 = 不注 ⇒ 零行为变更，
    //   与 `workspace` / `onIdleCheck` 同一条既有先例）。钩子抛错只记日志——
    //   登记失败不影响本轮 spawn 的既有行为（与收割回执钩子的口径一致）。
    if (effective.onWallClockArmed !== undefined) {
      try {
        effective.onWallClockArmed({ extendDeadlineAt });
      } catch (error) {
        logger(`[cli-transport] wall-clock 武装钩子抛错（忽略，不改行为）：${describe(error)}`);
      }
    }

    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let processHasExited = false;
    let extendExitDrain: () => void = () => { /* 主进程退出前没有排干计时 */ };

    // —— 结算有界宽限（@since task_1797371362163_5）——
    //   killTree 的「进程真正退出」通路（exit 事件）若因任何原因不 settle（探针已证
    //   「监听器晚注册会错过 exit 事件」这类实现缺陷；正常注册时毫秒级触发），主循环的
    //   三处 await（stdout 退出裁决 race / `await processExit` / stderr 排干 race）
    //   会全部悬死 ⇒ 终局 error（timeout / idle_timeout / aborted）永不产出。
    //   terminate 时武装一次宽限：到点 exit 仍未 settle ⇒ 补 KILL、按已终止进程强制结算，
    //   把三条 await 一并放行。正常路径 processExit 在毫秒级 settle 并把宽限定时器清掉
    //   ⇒ 这套机制对既有行为零影响。
    let settleGraceTimer: ReturnType<typeof setTimeout> | undefined;
    let notifyForceSettle: (code: number) => void = () => { /* 占位 */ };
    const forceSettleCode = new Promise<number>((resolve) => {
      notifyForceSettle = resolve;
    });
    const forceSettleDrained = forceSettleCode.then(() => undefined);
    const armExitSettleGrace = (): void => {
      if (processHasExited) return; // 进程已退出：没有悬挂风险，不武装（既有路径零改动）。
      settleGraceTimer = setTimeout(() => {
        if (processHasExited || (terminateReason === null && !rateLimited)) return;
        if (timer !== undefined) clearTimeout(timer);
        if (idleTimer !== undefined) clearTimeout(idleTimer);
        timer = undefined;
        idleTimer = undefined;
        // 退出码记 143（SIGTERM 的 POSIX 惯例码）：与 agentKills 账本里的 SIGKILL 一致
        //   用「信号型死亡码」，终态翻译面照既有口径落「信号死亡」而不是编一个普通码。
        const code = 143;
        const signal = signalNameForExitCode(code) ?? 'SIGTERM';
        logger(
          `[cli-transport] ${adapter.kind} killTree（${lastKillInitiator ?? terminateReason}）后 ` +
            `${PROCESS_EXIT_SETTLE_GRACE_MS}ms exit 事件仍未 settle：按已终止进程强制结算` +
            `（退出码记 ${code}，信号名记 ${signal}），补发 KILL 后收尾`
        );
        recordAgentKill('SIGKILL', '结算宽限·exit 未 settle 强制收尾');
        try {
          handle.killTree('SIGKILL');
        } catch (error) {
          logger(`[cli-transport] 结算宽限兜底 killTree 失败：${describe(error)}`);
        }
        notifyForceSettle(code);
        notifyExitDrainTimeout(); // stderr 排干 race 一并放行（正常路径由 extendExitDrain 触发）。
      }, PROCESS_EXIT_SETTLE_GRACE_MS);
    };

    /**
     * 最近一次输出活动的时刻（ms）—— 豁免预算的记账锚点（@since task_1797208582527_41）。
     * 连续静默 = 当前时刻 − 它；**只有真实输出活动能清账**（顺延路径不走 noteOutputActivity，
     * 所以顺延窗口的整窗重启不会把静默清零）。null = 尚未记账（初始 noteOutputActivity
     * 会立即落一个时刻，故到点裁决时不会是 null）。
     */
    let lastOutputAt: number | null = null;

    /**
     * **首 token 到了没有**（@since task_1797483518554_3）—— 冷启动宽限窗的判据。
     *
     * 口径：只有**真实输出**（stdout 有非空行）才置真；初始化那次记账**不算**
     *   （初始化只是落第一个静默锚点，那时还没有任何输出）。
     *
     * why 需要它：「挂载中 ≠ 死亡」—— 本地模型端点冷启动期间**一个字节都不吐**，
     *   看门狗按静默判死就是误杀（千问车道连续判死的根因）。
     *   首 token 一到 ⇒ 冷启动结束 ⇒ 宽限窗立即失效，看门狗口径原样恢复。
     */
    let sawFirstOutput = false;

    /**
     * **整轮输出事件数**（@since task_1797807603173_21 · mission_1797807517607_21）——
     *   「这一轮从拉起到现在，worker 到底产出过没有」的计数。
     *
     * 口径（只数**产出类**事件）：`message` / `tool_use` / `tool_result`。
     *   - 不数 `session`（会话 id 在初始化时就到 —— 数它等于「每个 run 都算有输出」，
     *     零输出硬顶就永远不生效）；
     *   - 不数 `done` / `error`（终局事件：到它们的时候这一轮已经结束了）。
     *
     * why 不能复用 `outputEventCount`（输出预算那个计数，@see admitOutputEvent）：
     *   那个计数**只在配了 maxOutputEvents 时才累加** ⇒ 没配预算的 run 它恒为 0 ⇒
     *   拿它当「整轮零输出」的判据会把**所有**没配预算的静默 run 一次性判死。
     */
    let runOutputEventCount = 0;

    /**
     * **静默思考期**（@since task_1798216534317_33）—— 首个输出事件**之前**的那段静默。
     *
     * 口径（「idle 计时从首个输出事件起算」的落地，需求 2a）：
     *   - 思考期**开启**时 ⇒ idle 看门狗**不计时**：定时器改挂「思考期上限」那一拍，
     *     不挂「静默窗口」那一拍（摸底期的静默不占 idle）；
     *   - 首个真实输出到达 ⇒ 思考期**立即结束** ⇒ idle 窗口从**那一刻**起算；
     *   - 思考期上限到点仍无输出 ⇒ 思考期结束 ⇒ 按既有口径**立即裁决**
     *     （零产出硬顶 / 探活双条件 ⇒ 真挂死照旧收尸 —— 判死能力从不让渡）。
     *
     * why 需要它：国产思考型模型（glm/qwen/minimax/DeepSeek）「雷霆大思考」——
     *   读源码摸底阶段可能十几分钟不吐流式输出；旧口径把这段静默当 idle
     *   ⇒ 摸底期 worker 被误杀（零交付整轮浪费）。缺省**不启用** ⇒ 传输层行为逐字不变。
     */
    const thinkingGraceMs = effective.thinkingGraceMs;
    let thinkingPhaseOpen =
      thinkingGraceMs !== undefined && Number.isFinite(thinkingGraceMs) && thinkingGraceMs > 0;

    /**
     * **静默思考期的剩余时长**（ms）—— null = 不在思考期（没配 / 已出首个输出 / 已过上限）。
     * 口径：与 {@link coldStartRemainingMs} 同形 —— 从 **spawn 时刻**起算、**绝对有界**。
     */
    const thinkingRemainingMs = (): number | null => {
      if (!thinkingPhaseOpen) return null;
      const remaining = (thinkingGraceMs as number) - (Date.now() - startedAt);
      return remaining > 0 ? remaining : null;
    };

    /**
     * **冷启动宽限窗的剩余时长**（ms；@since task_1797483518554_3）——
     *   null = 不在宽限窗内（没配 / 已经有首 token / 窗口已过）。
     *
     * 口径：窗口从 **spawn 时刻**（`startedAt`）起算，**绝对有界** ——
     *   窗口一过 ⇒ 宽限不再生效（看门狗判死口径原样恢复，豁免上限照常兜底）。
     */
    const coldStartRemainingMs = (): number | null => {
      const grace = effective.coldStartGraceMs;
      if (grace === undefined || !Number.isFinite(grace) || grace <= 0) return null;
      if (sawFirstOutput) return null;
      const remaining = grace - (Date.now() - startedAt);
      return remaining > 0 ? remaining : null;
    };

    /**
     * **连续豁免次数**（@since task_1797427668153_26 · R2 返修）——
     *   连续豁免到 {@link IDLE_EXEMPTION_MAX_CONSECUTIVE} 次后，下一次到点**强收**。
     * 何时归零：worker 有**输出活动**（noteOutputActivity）或**提交了成果**（git 活性路径）
     *   —— 这两种都是「它还活着」的正面证据 ⇒ 连续性被打断，计数从头来。
     */
    let idleExemptStreak = 0;

    /**
     * **顺延起点**（@since task_1797427668153_26 · R2 返修）——
     *   第一拍豁免的时刻；顺延总时长 = 现在 − 它（上限 = 窗口 × {@link IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR}）。
     * 何时归零：同 {@link idleExemptStreak}（输出活动 / 新提交）。
     */
    let idleDeferralStartedAt: number | null = null;

    /**
     * 上次观察到的挂载工作区 HEAD（@since task_1797277801300_10，R3 增量活性）。
     * null = 还没观察过；**首次**观察的锚 = 派单基点（派单原文的比对对象）。
     */
    let observedHead: string | null = null;

    /**
     * 是否已经观察到过「相对派单基点前移」的 HEAD（= 见过新提交）。
     * 用来把「从没提交过（HEAD 一直等于基点）」与「提交过但已陈旧」分开。
     */
    let commitObserved = false;

    /**
     * 空闲到点的**裁决**（@since task_1797063003098_3）：先问一次进程树快照，
     *   把「委派子代理后的静默等待」与「真挂死」分开 —— 只在确实**全静默**时才杀。
     *
     * 口径（门禁：**真静默必须按时杀**，本函数绝不放宽）：
     *   - 没有 pid / 探测口交 null / 根已死 / 没有活跃子进程 ⇒ **照杀**（与改动前逐字一致）；
     *   - `rootAlive && activeChildren > 0` ⇒ 有活 progeny 的静默：**不杀**，顺延下一个 idle 周期，
     *     并打一行日志（运维要能从 session.log 里看出「为什么没杀」—— 周报事故正是死在无证据）。
     *     每次顺延**重新计时**：子代理退出后主进程若继续静默，下一个周期到点时快照变了 ⇒ 照杀。
     *     绝不无限续：只要子进程退干净，静默照样到点死（杀的能力从不让渡）。
     */
    const onIdleDeadline = (): void => {
      idleTimer = undefined;
      // 到点即「已触发」—— 无论最终裁决是杀还是豁免顺延（R5 死亡来源链的计时器状态）。
      idleTimerFired = true;
      // —— 静默思考期到点（@since task_1798216534317_33）——
      //   这一拍是「思考期上限」而不是「静默窗口」：思考期结束 ⇒ 往下照既有口径**立即裁决**
      //   （零产出硬顶 / 探活双条件 ⇒ 真挂死照旧收尸，判死能力从不让渡）。
      if (thinkingPhaseOpen) {
        thinkingPhaseOpen = false;
        logger(
          `[cli-transport] 静默思考期上限 ${thinkingGraceMs}ms 到点（首个输出仍未到）—— ` +
            `思考期结束，按既有 idle 口径立即裁决（真挂死照旧收尸）`
        );
      }
      const pid = currentPid();
      // 有效 idle 窗口：回调只会被「窗口为正」时挂上的定时器触发；防御性窄化（effective 属性
      //   不收窄，且下面 extendExitDrain/顺延路径还要复用同一个数）。
      const idleWindowMs = effective.idleTimeoutMs ?? 0;
      // 没有 pid（拉起即失败 / 桩句柄没带）⇒ 无法取证 ⇒ 按「真静默」照杀 —— 门禁绝不放宽。
      // 探测口**抛错**同样按「无法取证」照杀（fail closed）：探测是增强不是依赖，
      //   它坏了绝不能把「真挂死」放跑；只记一行日志，不让异常炸出定时器回调。
      let snapshot: ReturnType<ChildProcessActivityProbe> = null;
      if (pid !== undefined) {
        try {
          // 把空闲窗口递给探测口（@since task_1797427668153_26）：判「零 CPU 时间的纯延时
          //   进程」需要「这进程已经静置多久」—— 探测口据此分级（挂起型不算活性证据）。
          snapshot = activityProbe(pid, { idleWindowMs });
        } catch (error) {
          logger(`[cli-transport] 子进程活跃探测失败（按真静默处理）：${describe(error)}`);
        }
      }
      // —— 活性分级（@since task_1797427668153_26）——
      //   `productiveChildren` 缺席（老探测口 / 老夹具）⇒ 沿用既有口径（activeChildren）。
      const graded = snapshot?.productiveChildren !== undefined;
      const evidenceChildren = snapshot?.productiveChildren ?? snapshot?.activeChildren ?? 0;
      /**
       * 正在烧 CPU 的后代进程数（@since task_1797678972802_5）——
       *   分级只看**直接**子进程 ⇒ CLI 的三层形状（CLI → bash 包装壳 → node/tsc 真在跑）里，
       *   真正在干活的那一层不在直接子进程的考察范围里；而包装壳自己 CPU 恒为 0
       *   ⇒ 判「挂起型」⇒ 「静默但真在干活」被当成「真静默」（事故 task_1797667133850_3 的近失形态）。
       * 本字段只用于**留证**（日志行里说清「为什么没杀」）；裁决走 liveness-probe 的分级。
       */
      const busyDescendants = snapshot?.busyDescendants ?? 0;
      /**
       * 把这次裁决**回执**给上层（@since task_1797232279463_33）——
       *   上层把它记成会话事件 ⇒ 静默期在会话面可见（不再「干着活看起来像挂死」）。
       * why 吞掉异常：观测钩子坏了绝不能把看门狗带崩（裁决已经定了，钩子只是旁路）。
       */
      const reportIdleCheck = (
        action: 'exempt' | 'kill',
        liveness?: LivenessAssessment,
        warming?: { readonly remainingMs: number }
      ): void => {
        const hook = effective.onIdleCheck;
        if (hook === undefined) return;
        const silenceMs = lastOutputAt === null ? 0 : Date.now() - lastOutputAt;
        try {
          hook({
            pid,
            silenceMs,
            rootAlive: snapshot?.rootAlive ?? false,
            // 报**作为活性证据的**子进程数（@since task_1797427668153_26）：分级快照下
            //   挂起型子进程（sleep 600 一类）不算证据 ⇒ 回执里的数与裁决用的数一致
            //   （回执字段名 / 形状不动）。
            activeChildren: evidenceChildren,
            action,
            // 探活结论（@since task_1797480027087_12）—— **可选段**：没走过探活裁决的路径
            //   （git 提交活性那条）不带它 ⇒ 老消费方零影响（字段形状不动，只是多一个可选段）。
            ...(liveness === undefined
              ? {}
              : {
                  liveness: {
                    verdict: liveness.verdict,
                    aliveBy: liveness.aliveBy,
                    tiers: liveness.tiers,
                  },
                }),
            // 冷启动宽限标记（@since task_1797483518554_3）—— **可选段**：
            //   这一拍不判死是因为「还在挂载」（warming），不是「探活判活」。
            ...(warming === undefined
              ? {}
              : { warming: true, coldStartRemainingMs: warming.remainingMs }),
          });
        } catch (error) {
          logger(`[cli-transport] 空闲看门狗回执钩子抛错（忽略，不改裁决）：${describe(error)}`);
        }
      };
      // —— 冷启动宽限（warming · @since task_1797483518554_3）——
      //   **挂载中 ≠ 死亡**：首 token 还没出来的冷启动窗内，本拍**不判死**。
      //   口径（门禁：**真挂死必须按时杀**，本段绝不放宽）：
      //     - 宽限窗**绝对有界**（从 spawn 时刻算起）⇒ 窗一过，本段不再生效，
      //       判死口径原样恢复（探活双条件 + 豁免上限照常生效）；
      //     - 窗内**只顺延不杀**，但**记账照旧**（连续豁免 +1 / 顺延起点落账）——
      //       窗内的顺延不比原口径更宽（豁免上限在窗后立即生效）；
      //     - 「warming」只是**显示语义**（日志行 + 回执字段），**不新增任务相位取值**。
      const graceRemaining = coldStartRemainingMs();
      if (graceRemaining !== null) {
        const silenceMs = lastOutputAt === null ? 0 : Date.now() - lastOutputAt;
        logger(
          `[cli-transport] idle ${effective.idleTimeoutMs}ms 到点：冷启动宽限窗内（warming）—— ` +
            `首 token 还没出来（挂载中 ≠ 死亡），本拍不判死` +
            `（宽限窗剩余 ${Math.round(graceRemaining)}ms；累计静默 ${Math.round(silenceMs)}ms）`
        );
        reportIdleCheck('exempt', undefined, { remainingMs: graceRemaining });
        // 顺延记账（复用现行探活豁免记账口径）：连续次数 +1；顺延起点落账。
        idleExemptStreak += 1;
        if (idleDeferralStartedAt === null) idleDeferralStartedAt = Date.now();
        // 下一拍**对齐到宽限窗末尾**（取「一个整窗」与「宽限剩余」的较小者）
        //   ⇒ 窗内每整窗一拍都有 warming 回执，窗一过立刻回到既有判死口径。
        restartIdleWindow(Math.min(effective.idleTimeoutMs ?? 0, graceRemaining));
        return;
      }
      /**
       * —— git 提交活性（@since task_1797277180972_7）——
       *   挂载任务的工作区段里带着**派单基点**（baseCommit）；判死**之前**读一次
       *   git rev-parse HEAD —— head ≠ 基点 ⇒ worker 在静默期里**提交过成果**
       *   ⇒ 它在干活，不是在挂死 ⇒ 豁免顺延，并把静默窗**重置**（换记账锚点）。
       *
       *   口径（门禁：**真静默必须按时杀**，本段绝不放宽）：
       *   - 没有挂载工作区（普通聊天）/ 基点缺失 / 探测失败（非仓库、git 缺失、超时）
       *     ⇒ 一律交 null ⇒ 下面照旧按既有口径判死（fail closed）；
       *   - head == 基点 ⇒ **没有新提交** ⇒ 照旧判死（语义逐字不变）。
       *   路径与基点都取自**挂载任务的工作区段**（options.workspace）—— 不猜、不自己解析。
       */
      const workspace = options.workspace ?? null;
      if (workspace !== null) {
        let gitActivity: WorkspaceGitActivity | null = null;
        try {
          gitActivity = gitActivityProbe({
            workspacePath: workspace.path,
            baseline: workspace.baseCommit,
          });
        } catch (error) {
          logger(`[cli-transport] 工作区 git 活性探测失败（按原行为处理）：${describe(error)}`);
        }
        if (gitActivity !== null) {
          // 增量活性的锚：上次观察到的 HEAD；**首次**观察的锚 = 派单基点（派单原文的比对对象）。
          const anchor = observedHead ?? gitActivity.baseline;
          // 「这段静默期里 HEAD 真的前移了」＝ 相对派单基点有过新提交，且相对上次观察又动了。
          const advanced = gitActivity.hasNewCommit && !isSameCommit(gitActivity.head, anchor);
          if (advanced) {
            observedHead = gitActivity.head;
            commitObserved = true;
            const silenceMs = lastOutputAt === null ? 0 : Date.now() - lastOutputAt;
            logger(
              `[cli-transport] idle ${effective.idleTimeoutMs}ms 到点：任务工作区 ${workspace.path} ` +
                `出现新提交（head ${gitActivity.head} ≠ 派单基点 ${gitActivity.baseline}）—— ` +
                `worker 在静默期里交付了成果，豁免顺延并重置静默窗` +
                `（本次静默 ${Math.round(silenceMs)}ms 归零，重新计时）`
            );
            // 回执**先**记：它报的是「裁决那一刻的静默时长」这个事实 ——
            //   记完再换锚点；顺序反了回执会报 0，把「静默了多久」抹掉。
            reportIdleCheck('exempt');
            // 换记账锚点：静默累计归零（与输出活动同款口径）⇒ 下一次到点重新对账。
            if (terminateReason === null && !processHasExited) lastOutputAt = Date.now();
            // 新提交 = 「它还活着」的正面证据 ⇒ 连续豁免计数与顺延起点归零
            // （@since task_1797427668153_26 · R2 返修）。
            idleExemptStreak = 0;
            idleDeferralStartedAt = null;
            restartIdleWindow();
            return;
          }
          // HEAD 没动 ⇒ 这段静默期里**没有新提交**。
          //   只有「上次那个提交还新鲜」（静默累计未撞豁免预算）才继续顺延 ——
          //   预算到顶 ⇒ 那个提交已是陈旧证据 ⇒ 照旧判死
          //   （真挂死不能靠「提交过一次」永远逃过看门狗 —— 那是 R2 静态比对的洞）。
          const silenceMs = lastOutputAt === null ? 0 : Date.now() - lastOutputAt;
          const silenceBudgetMs = idleWindowMs * IDLE_EXEMPTION_SILENCE_FACTOR;
          if (commitObserved && gitActivity.hasNewCommit && silenceMs < silenceBudgetMs) {
            logger(
              `[cli-transport] idle ${effective.idleTimeoutMs}ms 到点：任务工作区 ${workspace.path} ` +
                `的最新提交 ${gitActivity.head} 仍在新鲜期（累计静默 ${Math.round(silenceMs)}ms < 预算 ${silenceBudgetMs}ms）—— ` +
                `worker 尚未停摆，豁免顺延（累计静默 ${Math.round(silenceMs)}ms / 预算 ${silenceBudgetMs}ms）`
            );
            reportIdleCheck('exempt');
            restartIdleWindow();
            return;
          }
          if (commitObserved) {
            logger(
              `[cli-transport] idle 豁免到顶：任务工作区 ${workspace.path} 的提交 ${gitActivity.head} ` +
                `已陈旧（累计静默 ${Math.round(silenceMs)}ms ≥ 预算 ${silenceBudgetMs}ms，` +
                `${IDLE_EXEMPTION_SILENCE_FACTOR} × idleTimeoutMs）—— 转入探活裁决` +
                `（此处不杀：判死与否由下方探活结论裁决）`
            );
          }
          // 本次观察到的 HEAD 就是最新的锚（没动也一样 —— 锚要反映「最新已知提交」）。
          observedHead = gitActivity.head;
        }
      }
      // —— 零输出硬顶（@since task_1797807603173_21 · mission_1797807517607_21）——
      //   本轮**整轮零输出**（`runOutputEventCount === 0`）且本拍到点（静默 ≥ idle_timeout）
      //   ⇒ **不进任何豁免顺延路径**，直接按真静默收尸（`idle_timeout`）。
      //
      //   why：「这条通道从拉起到现在什么都没产出过」是**强信号** —— 实证基线
      //   task_1797749894989_3：worker 全程零输出（output_len = 0）却因子进程存活
      //   连续顺延 4 次、烧满 40 分钟墙钟。子进程活着只说明「进程还在」，
      //   不说明「它在产出」—— 拿它当活性证据放行，等于让一次注定空转的派单烧满超时。
      //
      //   口径三条：
      //     ① **整轮**口径（不是「本窗」）—— 「这一轮什么都没产出过」比「这一拍没吐」强；
      //        逐窗判会把「偶尔一拍没吐」的正常流也卷进来；
      //     ② **输出事件 > 0 ⇒ 现行豁免语义逐字不变**（下面那些顺延路径照走）；
      //     ③ **缓冲型通道与车道体制不进硬顶**（R1 §2 的取舍，本单沿用并推广）：
      //        - **车道体制**（命中车道画像、配了 `idleExemptionBudgetMs`）：千问 exec 形态
      //          缓冲 stdout 到退出才吐 ⇒ 整轮输出事件恒为 0，那是**正常形态**不是挂死；
      //          车道画像的 30 分钟豁免预算正是为它设的（守卫见 idle-lane-budget.test.ts）。
      //          判死能力并未让渡：顺延总时长到预算顶**仍必杀**（idle_timeout）；
      //        - **缓冲型通道**（`adapter.outputMode !== 'jsonl'`：openclaw 的整篇 JSON 文档、
      //          aider / custom / kimi 的纯文本）：runtime 在**进程退出后**才解析整段 stdout
      //          ⇒ 整轮输出事件**恒为 0** —— 这同样是正常形态（不是挂死）。
      //          换句话说：硬顶只对**流式通道**成立（流式通道里「一个字节都没吐」= 真挂死）。
      //
      //   位置：**冷启动宽限窗之后、git 提交活性之后、探活裁决之前**。
      //     - 冷启动宽限窗先于本段（上面 warming 分支已经 return）：「挂载中 ≠ 死亡」不动；
      //     - git 提交活性先于本段：**新提交是比「零输出」更强的活性证据**（worker 交了成果）
      //       ⇒ 照旧豁免顺延；没有新提交的沉默才落到本段；
      //     - 探活裁决之后：子进程活 / 会话事件活 / CLI 状态活这些「还活着但没产出」的
      //       形态**正是本段要收掉的那一类** ⇒ 本段必须走在它们前面。
      //   R2 口径（@since task_1798363695469_36）：**活跃子进程在场 ⇒ 不进硬顶** ——
      //     `evidenceChildren >= 1` 时静默超帽一律走豁免顺延（重置静默窗、顺延下一个 idle 周期），
      //     不进零输出硬顶、不进真静默收尸。why：活跃子进程是 worker 正在干活的直接证据；
      //     openclaw 型 worker 的 transcript 产出集中在收尾，静默 ≠ 挂死；误杀已 commit 待收尾的
      //     worker 的损失（战报丢失、交付缺件）远大于多等一个 idle 周期的成本
      //     （实证 task_1798356266188_11：看门狗把刚 commit 完正要写战报的 worker 判死）。
      //     墙钟合同超时（spawn 的 --timeout-ms）仍是最终兜底，不因本改动受影响。
      if (
        runOutputEventCount === 0 &&
        laneIdleExemptionBudgetMs === null &&
        evidenceChildren === 0 &&
        adapter.outputMode === 'jsonl'
      ) {
        logger(
          `[cli-transport] idle ${effective.idleTimeoutMs}ms 到点：整轮**零输出**` +
            `（runOutputEventCount = 0，从拉起到现在什么都没产出）—— ` +
            `零输出硬顶：不进豁免顺延，按真静默收尸（idle_timeout）`
        );
        reportIdleCheck('kill');
        terminate('idle_timeout');
        return;
      }
      // —— 探活（判死双条件的前半段 · @since task_1797480027087_12）——
      //   判死 = **输出静默 AND 探活失败**；探活活着 ⇒ 顺延（记豁免计数，豁免上限防永久悬死）。
      //   三级：①进程树存活检查（复用上面 R2 的活性分级快照）
      //        ②会话事件流最近事件时间（CLI 自己写的会话事件流）
      //        ③CLI 状态查询（可选 —— 没有状态源就降级为「判不了」）。
      //   短路口径：①判活就不问后面两级 —— 探活只在「可能要杀」时才问全（省 IO）。
      /** ②级探活：会话事件流最近事件时间（只读；探针坏了 ⇒ null ⇒ 这一级判不了）。 */
      const probeSessionEventLiveness = (): SessionEventLiveness | null => {
        try {
          return sessionEventLivenessProbe({
            kind: adapter.kind,
            cwd: spawnCwd,
            sessionId,
            // 本轮独占的会话 id（@since task_1797507367720_33）：openclaw 的②级读口按它定位
            //   会话活动流；`sessionId` 会被 CLI 回报的会话标识改写，不能拿来定位。
            launchSessionId,
            sinceMs: startedAt,
            freshnessWindowMs: idleWindowMs,
            nowMs: Date.now(),
          });
        } catch (error) {
          logger(`[cli-transport] 会话事件流探活失败（降级为判不了）：${describe(error)}`);
          return null;
        }
      };
      /** ③级探活：CLI 进程状态查询（只读；探针坏了 ⇒ null ⇒ 这一级判不了）。 */
      const probeCliStatusLiveness = (): CliStatusLiveness | null => {
        try {
          return cliStatusLivenessProbe({ pid, nowMs: Date.now() });
        } catch (error) {
          logger(`[cli-transport] CLI 状态查询失败（降级为判不了）：${describe(error)}`);
          return null;
        }
      };
      const tierProcessTree = classifyProcessTreeLiveness(snapshot);
      const livenessTiers: LivenessTierResult[] = [tierProcessTree];
      // ②级 / ③级 的逐级结论各留一份名字（新规则的判据要**逐级点名** ——
      //   「是哪一级在给零产出续命」是本规则的唯一区别量，见下方「零产出 + 进程树已死」）。
      let tierSessionEvent: LivenessTierResult | null = null;
      let tierCliStatus: LivenessTierResult | null = null;
      if (tierProcessTree.verdict !== 'alive') {
        tierSessionEvent = classifySessionEventLiveness(probeSessionEventLiveness(), {
          nowMs: Date.now(),
          sinceMs: startedAt,
          freshnessWindowMs: idleWindowMs,
          // 边界容差（@since task_1797504099445_16 · R2 返修）：静默窗的两条边都留
          //   这几毫秒的宽容 —— 转写里的「一步」是 CLI 自己写的，可能落在拉起时刻
          //   **之前**几毫秒（进程拉起 + 会话初始化的零头），落在窗口起点前后几毫秒
          //   语义上就是「这一步落在窗口里」。没有它 ⇒ 真在干活的会话被冤杀
          //   （实证：一步落在拉起前 2ms ⇒ ②级判死 ⇒ 看门狗照杀）。
          //   只放宽边界：记账条目仍不算一步、静默窗长度不变 ⇒ 真静默照样按时杀。
          toleranceMs: SESSION_EVENT_STEP_TOLERANCE_MS,
        });
        tierCliStatus = classifyCliStatusLiveness(probeCliStatusLiveness());
        livenessTiers.push(tierSessionEvent, tierCliStatus);
      }
      const liveness = assessLiveness(livenessTiers);
      /**
       * —— 零产出 + 进程树已死：②级会话事件**不得单独**续命（@since task_1798880927734_4）——
       *
       * 事故背景（实证 task_1798869883100_9 · OpenClaw 通道 · 车道 qwen）：
       *   worker 从执行起 **18 分钟零输出事件、零工作区改动**，看门狗每一拍都看到
       *   「主进程仍活 / 活跃子进程 0」——①级进程树判 **dead**（名下没有干活的后代），
       *   而②级会话事件流判 **alive**（CLI 自己写过会话事件）⇒ 整轮被豁免顺延，
       *   车道体制的顺延预算还没到顶 ⇒ 一路续命到 owner 撤单为止。
       *
       * 本规则收紧的那**一条**（红线不放宽，只收回「会话事件单独兜底」这一条）：
       *   同时满足三条 ⇒ **按真静默收尸**（idle_timeout）：
       *     ① `runOutputEventCount === 0` —— 从本轮拉起到现在**一个输出事件都没有**；
       *     ② ①级 `process-tree` **明确判死**（不是 unknown）—— 执行体没有工作进程；
       *     ③ 本拍唯一能救活这条运行的是②级会话事件（③级 CLI 状态**没有**判活）。
       *   why ②级不再能单独兜底：会话事件流是 **CLI 自己写的**——执行体已经死了，
       *   流里那条事件是**死前留下的旧痕**（写完事件就不动了）；拿它给「零产出 +
       *   没有工作进程」续命，等于让一次注定空转的派单烧满整条车道预算。
       *   why ③级仍能兜底：③级判活 = **CLI 进程此刻还在烧 CPU** —— 那是「真在干活」
       *   （长推理 / 长请求期间 stdout 一行不出、也没有子进程，但 CPU 在长，
       *   见 cli-status-liveness.ts 的口径）⇒ 不属于本规则要收的那一类。
       *
       * **不动的口径（逐条列明，防误伤）**：
       *   - `process-tree = alive`（有产出型子进程 / 有正在烧 CPU 的后代）⇒ 本规则
       *     **完全不进**：既有豁免、车道预算、封顶语义逐字不变；
       *   - `process-tree = unknown`（探不到快照 / 非 Linux / 探测抛错）⇒ **不是 dead**，
       *     照旧走既有探活链（本规则的判据要求**明确判死**）；
       *   - 已经有输出事件（`runOutputEventCount > 0`）⇒ 本规则不进，旧行为逐字不变；
       *   - 探活失败（aliveBy === null）⇒ 本规则不进，照旧走既有「双无判死」；
       *   - 冷启动宽限（warming）与 git 新提交活性两个分支在本段**之前**就 return 了
       *     （挂载中 ≠ 死亡；交了成果是比零产出更强的活性证据）—— 口径不变。
       */
      if (
        runOutputEventCount === 0 &&
        tierProcessTree.verdict === 'dead' &&
        tierSessionEvent?.verdict === 'alive' &&
        tierCliStatus?.verdict !== 'alive'
      ) {
        logger(
          `[cli-transport] idle ${effective.idleTimeoutMs}ms 到点：整轮**零输出**` +
            `（runOutputEventCount = 0）且进程树已死（process-tree=dead，执行体已无工作进程）—— ` +
            `会话事件（②级）不得**单独**豁免：零产出 + 进程树已死时不再拿会话事件续命` +
            `（三级探活：${formatLivenessAssessment(liveness)}）—— 按真静默收尸（idle_timeout）`
        );
        reportIdleCheck('kill', liveness);
        terminate('idle_timeout');
        return;
      }
      if (liveness.aliveBy !== null) {
        // —— 探活活着 ⇒ 静默不等于挂死 ⇒ 顺延 ——
        //   （R2 的活子进程与新的探活判活共用这一段：同一套豁免记账、同一个上限）
        const silenceMs = lastOutputAt === null ? 0 : Date.now() - lastOutputAt;
        const deferralMs = idleDeferralStartedAt === null ? 0 : Date.now() - idleDeferralStartedAt;
        /**
         * 各体制封顶**是否到顶**（@since task_1797725358178_24 · mission_1797697567109_16）——
         *   缺省体制 = 静默预算 / 连豁次数 / 顺延总时长任一到顶；车道体制 = 车道预算到顶。
         *   只用作「忙树顺延」的准入判定：封顶没到顶 ⇒ 走既有豁免路径（逐字不动）。
         *   （这三个数原来只在缺省体制分支里算；提到分支外是为了让忙树顺延
         *   能在**两种体制**下都拿得到同一套封顶口径 —— 数值本身一字未改。）
         */
        const silenceBudgetMs = idleWindowMs * IDLE_EXEMPTION_SILENCE_FACTOR;
        const deferralBudgetMs = idleWindowMs * IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR;
        const capApplies = graded || liveness.aliveBy !== 'process-tree';
        const capTopped =
          laneIdleExemptionBudgetMs !== null
            ? deferralMs >= laneIdleExemptionBudgetMs
            : silenceMs >= silenceBudgetMs ||
              (capApplies &&
                (idleExemptStreak >= IDLE_EXEMPTION_MAX_CONSECUTIVE ||
                  deferralMs >= deferralBudgetMs));
        // —— 忙树顺延（@since task_1797725358178_24 · mission_1797697567109_16）——
        //   封顶到顶**且当拍快照确有正在烧 CPU 的后代** ⇒ 本拍不收尸：照常顺延，
        //   豁免记账照旧累加，下一拍重新裁决（把「分级快照在手」的 busyDescendants
        //   从留证升级成封顶裁决的最后一道否决 —— 只加证据，不取消判死能力）。
        //   口径（红线不松，三条）：
        //     - busy=0（真静默）⇒ 本段完全不生效，既有封顶行为逐字不变；
        //     - busy 只认**当拍快照**（分级快照在手的口径）：下一拍重新采样、重新裁决
        //       ⇒ 忙树停了照样按时死，不是免死金牌；
        //     - 绝对上界不动：spawn 的 timeoutMs 墙钟兜底（上面 wall-clock 定时器）
        //       照常 terminate —— 判死只推迟、不取消（忙树顺延无权越过总时长）。
        if (capTopped && busyDescendants > 0) {
          idleExemptStreak += 1;
          if (idleDeferralStartedAt === null) idleDeferralStartedAt = Date.now();
          logger(
            `[cli-transport] idle 豁免封顶到顶但当拍忙树仍在烧 CPU` +
              `（busyDescendants=${busyDescendants}）—— 忙树顺延：本拍不收尸，豁免记账照旧累加` +
              `（连续豁免 ${idleExemptStreak}/${IDLE_EXEMPTION_MAX_CONSECUTIVE}；顺延总时长 ` +
              `${Math.round(deferralMs)}ms` +
              (laneIdleExemptionBudgetMs !== null
                ? `／车道预算 ${laneIdleExemptionBudgetMs}ms`
                : `／静默累计 ${Math.round(silenceMs)}ms（预算 ${silenceBudgetMs}ms）`) +
              `），下一拍重新裁决；绝对上界仍是 spawn 的 timeoutMs（墙钟兜底不动）`
          );
          reportIdleCheck('exempt', liveness);
          restartIdleWindow();
          return;
        }
        // —— 活跃子进程在场 ⇒ 静默超帽不判死（@since task_1798363695469_36 · mission_1798357591446_28）——
        //   到达这里的形态：探活已判活（liveness.aliveBy !== null）且当拍 busyDescendants === 0，
        //   活性证据 = `evidenceChildren >= 1`。此时各体制封顶任一到顶 ⇒ **一律豁免顺延**
        //   （重置静默窗、顺延下一个 idle 周期），**不进零输出硬顶、不进真静默收尸**。
        //
        //   why：活跃子进程是 worker 正在干活的直接证据；openclaw 型 worker 的 transcript
        //   产出集中在收尾，「有子进程 + 无 transcript 输出」是**结构形态**不是挂死信号；
        //   误杀已 commit 待收尾的 worker 的损失（战报丢失、交付缺件）远大于多等一个
        //   idle 周期的成本（实证 task_1798356266188_11：+20min 拍把刚 commit 完正要写
        //   战报的 worker 判死）。
        //
        //   口径（红线不松）：
        //     - **只分流「有活跃子进程」这一档**：`evidenceChildren === 0` 时不进本段，
        //       老封顶逻辑（静默预算／连豁上限／车道预算到顶必杀）原语义一字不动；
        //     - 忙树顺延已在上面优先裁决：busy>0 的拍不落进本段，审计文案两路分明；
        //     - 本段**只覆盖探活判活的拍**：探活失败（aliveBy === null）⇒ 走下面的真静默
        //       收尸，R2 不拦它 —— 「子进程在场」救不了「双条件已成立」的真挂死；
        //     - 墙钟合同超时（spawn 的 timeoutMs）仍是最终兜底，不因本段受影响；
        //     - 顺延审计照旧：日志行 + `onIdleCheck` 回执照报 activeChildren 数与豁免
        //       动作（「为什么没杀」可诊断）。
        if (evidenceChildren >= 1 && capTopped) {
          idleExemptStreak += 1;
          if (idleDeferralStartedAt === null) idleDeferralStartedAt = Date.now();
          logger(
            `[cli-transport] idle ${effective.idleTimeoutMs}ms 到点：活跃子进程在场 ` +
              `（${evidenceChildren} 个，静默超帽不判死）—— 豁免顺延，顺延下一个 idle 周期 ` +
              `（探活判活：${formatLivenessAssessment(liveness)}；硬顶与真静默收尸均不进；` +
              `墙钟 timeoutMs 仍是最终兜底；累计静默 ${Math.round(silenceMs)}ms；` +
              `连续豁免 ${idleExemptStreak}/${IDLE_EXEMPTION_MAX_CONSECUTIVE}；子代理还在干活，等它收尾）`
          );
          reportIdleCheck('exempt', liveness);
          restartIdleWindow();
          return;
        }
        /**
         * 豁免封顶的**两种体制**（@since task_1797493732943_7 · 车道画像）：
         *   - **缺省体制**（没命中车道画像）：既有封顶逐字不动 —— 静默预算
         *     （{@link IDLE_EXEMPTION_SILENCE_FACTOR} × 窗口）+ 豁免顺延上限
         *     （连豁 {@link IDLE_EXEMPTION_MAX_CONSECUTIVE} 次 / 顺延
         *     {@link IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR} × 窗口，取先到者）；
         *   - **车道体制**（deps.laneIdleProfileFor 命中，给了 idleExemptionBudgetMs）：
         *     只剩「顺延总时长 ≥ 车道预算」这一条封顶 —— 连豁次数与静默预算都**不在**
         *     车道体制内生效（否则第 3 拍 / 4×窗先到，车道预算永远轮不到 —— 六连死正是
         *     死在这里：探活判 dead 时第 3 拍强收先于任何时长预算）。
         *     红线不松的三条依据：① 预算到顶**必杀**（idle_timeout —— 判死只推迟不取消，
         *     杀的能力从不让渡）；② 预算是**车道画像**（按车道实证配置，只在命中车道的
         *     spawn 生效；流式通道键缺省 ⇒ 缺省体制逐字不变）；③ 探活分级口径、
         *     双条件判死、冷启动宽限记账全部逐字不动。
         */
        if (laneIdleExemptionBudgetMs !== null) {
          // —— 车道体制：唯一封顶 = 顺延总时长预算（到顶必杀）——
          if (deferralMs >= laneIdleExemptionBudgetMs) {
            logger(
              `[cli-transport] idle 车道豁免预算到顶：主进程 ${pid} 顺延总时长 ` +
                `${Math.round(deferralMs)}ms ≥ 车道预算 ${laneIdleExemptionBudgetMs}ms ` +
                `（探活 ${formatLivenessAssessment(liveness)}）—— 不再顺延，按真静默收尸`
            );
            reportIdleCheck('kill', liveness);
            terminate('idle_timeout');
            return;
          }
        } else {
          // —— 缺省体制（本单之前的口径逐字保留）——
          if (silenceMs >= silenceBudgetMs) {
            logger(
              `[cli-transport] idle 豁免到顶：主进程 ${pid} 静默累计 ` +
                `${Math.round(silenceMs)}ms ≥ 预算 ${silenceBudgetMs}ms` +
                `（${IDLE_EXEMPTION_SILENCE_FACTOR} × idleTimeoutMs），` +
                `探活仍判活（${formatLivenessAssessment(liveness)}）但不再顺延，按真静默收尸`
            );
            reportIdleCheck('kill', liveness);
            terminate('idle_timeout');
            return;
          }
          // —— 豁免顺延上限（@since task_1797427668153_26 · R2 返修）——
          //   连续豁免次数 / 顺延总时长，任一到顶就**强收**（取更严者）。
          //   R2 口径：只在**分级快照**上生效（graded）—— 分级缺席 ⇒ 沿用既有口径（既有守卫逐字不变）。
          //   探活口径（②/③判活）：**恒生效** —— 探活豁免也不许无限续（防永久悬死）。
          if (
            capApplies &&
            (idleExemptStreak >= IDLE_EXEMPTION_MAX_CONSECUTIVE ||
              deferralMs >= deferralBudgetMs)
          ) {
            logger(
              `[cli-transport] idle 豁免到顶：主进程 ${pid} 连续豁免 ${idleExemptStreak} 次` +
                `（上限 ${IDLE_EXEMPTION_MAX_CONSECUTIVE}）` +
                `／顺延总时长 ${Math.round(deferralMs)}ms（上限 ${deferralBudgetMs}ms = ` +
                `${IDLE_EXEMPTION_MAX_DEFERRAL_FACTOR} × idleTimeoutMs）—— 不再顺延，按真静默收尸`
            );
            reportIdleCheck('kill', liveness);
            terminate('idle_timeout');
            return;
          }
        }
        // 两体制日志共用的「预算」展示值：缺省 = 静默预算（4 × 窗口）；车道体制 = 车道豁免预算
        //   （**只是显示口径**，不参与裁决 —— 裁决封顶在上面两条里已经各自定完）。
        const displayBudgetMs =
          laneIdleExemptionBudgetMs ?? idleWindowMs * IDLE_EXEMPTION_SILENCE_FACTOR;
        // 顺延记账：连续次数 +1；顺延起点（第一拍豁免的时刻）定下来。
        idleExemptStreak += 1;
        if (idleDeferralStartedAt === null) idleDeferralStartedAt = Date.now();
        if (liveness.aliveBy === 'process-tree') {
          logger(
            `[cli-transport] idle ${effective.idleTimeoutMs}ms 到点：主进程 ${pid} 仍有 ` +
              `${evidenceChildren} 个活跃子进程（子代理还在干活）` +
              `${busyDescendants > 0 ? `，子树里有 ${busyDescendants} 个正在烧 CPU 的后代进程` : ''}，顺延等待 ` +
              `（累计静默 ${Math.round(silenceMs)}ms / 预算 ${displayBudgetMs}ms；` +
              `连续豁免 ${idleExemptStreak}/${IDLE_EXEMPTION_MAX_CONSECUTIVE}）`
          );
        } else {
          logger(
            `[cli-transport] idle ${effective.idleTimeoutMs}ms 到点：输出静默但探活判定会话仍活着` +
              `（${formatLivenessAssessment(liveness)}）—— 豁免顺延` +
              `（累计静默 ${Math.round(silenceMs)}ms / 预算 ${displayBudgetMs}ms；` +
              `连续豁免 ${idleExemptStreak}/${IDLE_EXEMPTION_MAX_CONSECUTIVE}）`
          );
        }
        reportIdleCheck('exempt', liveness);
        restartIdleWindow();
        return;
      }
      // —— 双条件成立：输出静默 AND 探活失败 ⇒ 判死 ——
      //   fail closed：探不到（unknown）也算探活失败 —— 探活是收紧判死的旁证，不是放宽门禁的借口。
      logger(
        `[cli-transport] idle ${effective.idleTimeoutMs}ms 到点：输出静默且探活失败` +
          `（${formatLivenessAssessment(liveness)}）—— 按真静默判死`
      );
      reportIdleCheck('kill', liveness);
      terminate('idle_timeout');
    };

    /**
     * 只重启 idle 定时窗，**不动**静默记账（豁免顺延专用；输出活动走 noteOutputActivity）。
     *
     * @param delayOverride 到期点覆盖（ms）—— 冷启动宽限那一路用它把下一拍**对齐到宽限窗末尾**
     *   （否则「窗口内每整窗一拍」会把总时长拖过窗口一点点）。
     *
     * 静默思考期（@since task_1798216534317_33 · 计时接线补完于 task_1798219418614_44）：
     *   思考期**开着**时 idle 窗口**不计时**
     *   ⇒ 定时器改挂「思考期上限」那一拍（绝对有界，从 spawn 时刻起算）。
     *   首个真实输出一到 ⇒ 思考期关闭 ⇒ 下面照 idle 窗口那一拍计时（摸底期的静默不占预算）。
     */
    const restartIdleWindow = (delayOverride?: number): void => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = undefined;
      extendExitDrain();
      if (
        !processHasExited &&
        terminateReason === null &&
        // 未成形宽限窗开着 ⇒ idle **不判死**（@since task_1798366434405_50）：worker 正在落盘收尾，
        //   这段静默不是挂死；窗满的击杀由窗定时器负责（宽限窗本身有限，不是无限续）。
        !budgetGraceWindowOpen &&
        effective.idleTimeoutMs !== undefined &&
        effective.idleTimeoutMs > 0
      ) {
        idleEverArmed = true;
        // 思考期优先：idle 不计时 ⇒ 下一拍 = 思考期上限（到点仍无输出 ⇒ 按既有口径立即裁决）。
        const thinking = thinkingRemainingMs();
        const delay = thinking !== null ? thinking : delayOverride ?? effective.idleTimeoutMs;
        idleTimer = setTimeout(onIdleDeadline, delay);
      }
    };

    /**
     * 记一笔**输出活动**（@since task_1798406627999_3：只认有信息量的输出）。
     *
     * @param markFirstOutput 这笔输出算不算「首 token」（冷启动宽限 / 静默思考期的终结点）。
     * @param outputText 这个输出块的正文（`null` = 不是「一个输出块」，是初始化那次记账）。
     *
     * ============ 口径（@since task_1798406627999_3）============
     *   **只有进度点 / 纯标点的输出块不算输出活动**：不刷新活性锚、不重启 idle 窗、
     *   不清豁免账、不算首 token ⇒ 「一直有点动静、但永远收不了尾」的形态不再续命。
     *   判据单源：`cli-transport/output-informative`（进度点剥离后为空 ⇒ 零信息量）。
     *   事故形态：task_1798396193931_7（dsh 车道）98 分钟只吐 348 字符的进度点，
     *   靠这些字节把 idle 窗刷了个遍 —— 零交付的活占了车道近 2 小时。
     */
    const noteOutputActivity = (markFirstOutput = false, outputText: string | null = null): void => {
      // —— 判据闸：进度点 / 纯标点 ⇒ 这段输出**没有信息量** ⇒ 不算活动（逐字不变的部分在闸后）。
      if (outputText !== null && !hasInformativeOutput(outputText)) return;
      // 输出活动 = 静默的终点：先把上一段静默关账，再重启计时窗（@since task_1797208582527_41）。
      if (terminateReason === null && !processHasExited) lastOutputAt = Date.now();
      // 首 token 到了 ⇒ 冷启动宽限窗立即失效（@since task_1797483518554_3）。
      //   只有**真实输出**才置真；初始化那次记账（无参调用）不算首 token。
      if (markFirstOutput) sawFirstOutput = true;
      // 首个真实输出到了 ⇒ **静默思考期立即结束**（@since task_1798216534317_33 · R2 补完 task_1798219418614_44）：
      //   idle 窗口从这一刻起算（摸底期的静默不占产出后的静默预算）。
      if (markFirstOutput) thinkingPhaseOpen = false;
      // 输出活动 = 「它还活着」的正面证据 ⇒ 连续豁免计数与顺延起点归零
      // （@since task_1797427668153_26 · R2 返修）。
      idleExemptStreak = 0;
      idleDeferralStartedAt = null;
      restartIdleWindow();
    };
    // 首 token 也受 idle 看门狗保护；缺省 / 非正数不装 timer ⇒ 未传参数时行为不变。
    // 初始这一下同时落了第一个记账锚点（lastOutputAt 从 null 变为有值）。
    noteOutputActivity();

    let outputEventCount = 0;
    /** true = 这条事件在预算内可以上送；false = 已超额并终止，不再上送业务事件。 */
    const admitOutputEvent = (): boolean => {
      if (terminateReason !== null) return false;
      if (effective.maxOutputEvents === undefined || effective.maxOutputEvents <= 0) return true;
      if (outputEventCount >= effective.maxOutputEvents) {
        // —— 预算击杀前的交付成形裁决（@since task_1797817991848_18 · mission_1797817978810_17
        //    · 未成形宽限窗补全 @since task_1798366434405_50）——
        //   成形 ⇒ 不击杀，转优雅收尾：停输入（后续产出类事件不再上送）、停看门狗，
        //   等进程自然退出，照现行回执链补 done(exit 0)，带 `budgetGracefulComplete` 标记
        //   ⇒ 上层照既有 complete 路径正常收尾，manifest / 回执面能看出超预算收尾。
        //   未成形（探针明确 false）且配了 budgetOverflowGraceMs ⇒ 开**未成形宽限窗**（停输入 +
        //   停 idle，有限窗口等 worker 落盘收尾；窗满仍在跑 ⇒ 照旧击杀）。
        //   判不了（无工作区 / 探针缺席 / null / 抛错）或未配宽限窗 ⇒ 照旧即刻击杀（fail closed，
        //   与改动前逐字一致）。裁决只问一次（幂等闸）；裁决在途的 admit 一律 false（停输入）。
        if (budgetGracefulStarted) return false;
        budgetGracefulStarted = true;
        // 裁决函数自带终局（成形 ⇒ 优雅收尾；未成形且配了宽限窗 ⇒ 开窗；否则 ⇒ 击杀）。
        void tryBudgetGracefulShutdown();
        return false;
      }
      outputEventCount += 1;
      return true;
    };

    /**
     * 交付成形探针的**三态裁决**（@since task_1798366434405_50）——
     *   'formed' = 探针明确 true（HEAD 相对派单基点已前移）；
     *   'unformed' = 探针明确 false（HEAD 未前移 —— 宽限窗的唯一入口）；
     *   'unknown' = 判不了（无工作区 / 探针缺席 / null / 抛错）⇒ 一律按**未成形**收口、
     *   但**不开宽限窗**（fail closed：宽限窗是放宽面，探针坏了绝不把击杀语义放跑）。
     *
     * 事实源 = 挂载任务工作区段（`options.workspace`，同空闲看门狗的 git 活性信号源）：
     *   注入的交付成形探针回答「HEAD 是否相对派单基点已前移」。
     * 不在这里做任何裁决（击杀 / 开窗 / 优雅收尾都归调用方）。
     */
    type DeliveryFormVerdict = 'formed' | 'unformed' | 'unknown';
    const probeDeliveryForm = async (): Promise<DeliveryFormVerdict> => {
      const workspace = options.workspace ?? null;
      if (workspace === null) return 'unknown';
      try {
        const form = await deps.deliveryFormProbe?.({
          workspacePath: workspace.path,
          baseline: workspace.baseCommit,
        });
        if (form === true) return 'formed';
        if (form === false) return 'unformed';
        return 'unknown';
      } catch (error) {
        // 探针抛错 = 判不了（不编造结论）。
        logger(`[cli-transport] 交付成形探测失败（按未成形处理）：${describe(error)}`);
        return 'unknown';
      }
    };

    /**
     * 开**未成形宽限窗**（@since task_1798366434405_50）：停 idle 判死 + 武装一个有限定时器。
     * 停输入已由 admit 的幂等闸保证（budgetGracefulStarted = true ⇒ 后续 admit 恒 false）。
     * 墙钟 / abort **保留**（与成形豁免同款：兜底能力从不让渡，不制造「优雅收尾 + 永不退出」的悬死形态）。
     */
    const openBudgetGraceWindow = (): void => {
      budgetGraceWindowOpen = true;
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = undefined;
      budgetGraceWindowTimer = setTimeout(onBudgetGraceWindowDeadline, budgetOverflowGraceMs);
      logger(
        `[cli-transport] 输出事件数到预算 ${effective.maxOutputEvents}，交付未成形（工作区 HEAD 未前移）` +
          ` —— 不即刻击杀，进入未成形宽限窗 ${budgetOverflowGraceMs}ms：停输入、停 idle 判死，` +
          `等 worker 落盘收尾；窗满仍在跑且 HEAD 仍未前移 ⇒ 照旧 output_budget_exceeded`
      );
    };

    /**
     * 宽限窗到期裁决（@since task_1798366434405_50）：先让位首因，再探一次 HEAD ——
     *   前移 ⇒ 转既有成形豁免同款优雅 complete（恢复 idle 看门狗，等自然退出，不重复击杀）；
     *   未前移 / 判不了 ⇒ 照旧 terminate('output_budget_exceeded') 收尸。
     * 探针在途进程退出 ⇒ 交收尾链（窗内退出照常回执，退出处的成形探针负责标记）。
     */
    const onBudgetGraceWindowDeadline = (): void => {
      budgetGraceWindowTimer = undefined;
      //   `rateLimited` 也要认：结构化限流那条路直接 killTree、**不经 terminate** ⇒ terminateReason
      //   仍是 null；不认的话窗到期会补一刀，把「谁杀的」记成 output_budget_exceeded（审计归因错）。
      if (processHasExited || terminateReason !== null || budgetGracefulComplete || rateLimited) return;
      void probeDeliveryForm().then((verdict) => {
        if (processHasExited) return; // 探针在途已退出 ⇒ 收尾链照常回执。
        if (terminateReason !== null || rateLimited) return; // 墙钟 / abort / 限流已赢 ⇒ 首因收尾。
        if (verdict === 'formed') {
          budgetGraceWindowOpen = false;
          budgetGracefulComplete = true;
          logger(
            `[cli-transport] 未成形宽限窗到期时工作区 HEAD 已前移 —— 转优雅收尾：` +
              `不击杀，等进程自然退出，照常回执 complete（budget_overflow_graceful）`
          );
          // 与成形豁免同款：看门狗（墙钟 / idle / abort）全部保留 ⇒ 进程悬挂不退时既有看门狗照旧收尸。
          restartIdleWindow();
          return;
        }
        logger(
          `[cli-transport] 未成形宽限窗 ${budgetOverflowGraceMs}ms 到期，进程仍在跑且 HEAD 未前移 ` +
            `—— 照旧击杀（output_budget_exceeded）`
        );
        terminate('output_budget_exceeded');
      });
    };

    /**
     * 预算击杀前的**交付成形裁决**（@since task_1797817991848_18 · mission_1797817978810_17
     *   · 未成形宽限窗 @since task_1798366434405_50）。
     *
     * 事实源 = 挂载任务工作区段（`options.workspace`，同空闲看门狗的 git 活性信号源）：
     *   注入的交付成形探针回答「HEAD 是否相对派单基点已前移」（交付 commit 成形；
     *   报告落盘由收尾 WIP 快照随 commit 一并裹进，commit 前移已覆盖成形判定）。
     * 终局在本函数内自带（调用方 admit 只管停输入）：
     *   - 成形 + 未退出 ⇒ 优雅收尾成立（停输入/停看门狗并接管终局，{@link budgetGracefulComplete}）；
     *   - 未成形 + 配了宽限窗 + 未退出 ⇒ 开窗（{@link openBudgetGraceWindow}）；
     *   - 其余（判不了 / 未配宽限窗 / 已退出）⇒ terminate('output_budget_exceeded')，
     *     现行击杀语义逐字恢复（terminate 内有首因守卫：墙钟 / abort 已赢 ⇒ no-op 让位）。
     */
    const tryBudgetGracefulShutdown = async (): Promise<void> => {
      // 成形 + 超预算 + 进程已退出：没有可等的自然退出（等不到 exit 事件）⇒ 退回击杀，
      //   不制造「优雅收尾但永远没有 done」的悬死形态。
      if (processHasExited) {
        terminate('output_budget_exceeded');
        return;
      }
      const verdict = await probeDeliveryForm();
      // 同步竞态守卫：探针 IO 期间墙钟 / abort / idle 可能已赢下首因裁决
      //   （terminateReason 已设、进程正在被收）⇒ 优雅收尾 / 宽限窗让位，绝不覆盖首因。
      //   此检查到赋值之间无 await（同步段），判定即生效。
      if (terminateReason !== null) return;
      if (verdict === 'formed') {
        // —— 优雅收尾成立 ——
        //   看门狗（墙钟 / idle / abort）**全部保留**：优雅窗口通常只是收尾前的自静默
        //   （worker 在落最后一段状态），几秒内自然退出；万一进程悬挂不退，既有看门狗
        //   照旧到点收尸（terminate → killTree），终局分类仍由优雅账本判 done
        //   （交付已成形）—— 兜底能力从不让渡，不制造「优雅收尾 + 永不退出」的悬死形态。
        budgetGracefulComplete = true;
        logger(
          `[cli-transport] 输出事件数到预算 ${effective.maxOutputEvents}，但交付已成形 ` +
            `（工作区 HEAD 已前移）—— 不击杀，转优雅收尾：停输入，等进程自然退出，` +
            `照常回执 complete（budget_overflow_graceful）`
        );
        return;
      }
      if (verdict === 'unformed' && budgetOverflowGraceMs > 0 && !processHasExited) {
        openBudgetGraceWindow();
        return;
      }
      terminate('output_budget_exceeded'); // 判不了 / 未配宽限窗 ⇒ 现行击杀语义逐字恢复。
    };

    if (effective.signal) {
      if (effective.signal.aborted) {
        // 已经带着原因中止了（进场即死）⇒ 同样按 abort 原因判（兜底巡检的收尸 abort ⇒ timeout）。
        terminate(abortReasonFor());
      } else {
        effective.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    let exitDrainTimer: ReturnType<typeof setTimeout> | undefined;
    let stdioDrainTimedOut = false;
    let notifyExitDrainTimeout: () => void = () => { /* 占位 */ };
    const exitDrainTimeout = new Promise<void>((resolve) => {
      notifyExitDrainTimeout = resolve;
    });
    const processExit = handle.exit.then((code) => {
      processHasExited = true;
      if (timer !== undefined) clearTimeout(timer);
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      if (settleGraceTimer !== undefined) clearTimeout(settleGraceTimer);
      // 未成形宽限窗随进程退出作废（@since task_1798366434405_50）：窗内退出 ⇒ 收尾处补探针定标记。
      if (budgetGraceWindowTimer !== undefined) clearTimeout(budgetGraceWindowTimer);
      budgetGraceWindowTimer = undefined;
      timer = undefined;
      idleTimer = undefined;
      settleGraceTimer = undefined;
      extendExitDrain = () => {
        if (exitDrainTimer !== undefined) clearTimeout(exitDrainTimer);
        exitDrainTimer = setTimeout(() => {
          stdioDrainTimedOut = true;
          logger(
            `[cli-transport] ${adapter.kind} 进程退出：exitCode=${code}；` +
              `${PROCESS_EXIT_DRAIN_TIMEOUT_MS}ms 无 stdio 活动且仍未排干，强杀残留进程树`
          );
          recordAgentKill('SIGKILL', 'stdio 排干超时·残留进程树');
          // 收割器必须挂在强杀之前（取证在前的同一口径）——否则结算门拿不到回执。
          armReap();
          try {
            handle.killTree('SIGKILL');
          } catch (error) {
            logger(`[cli-transport] 退出后清理残留进程树失败：${describe(error)}`);
          }
          notifyExitDrainTimeout();
        }, PROCESS_EXIT_DRAIN_TIMEOUT_MS);
      };
      extendExitDrain();
      return code;
    });
    const stdoutLines = linesUntilProcessExit(handle.stdout, processExit, exitDrainTimeout, forceSettleDrained);

    // stderr 单独收着：CLI 把日志写 stderr 是常态，只有在**失败**时才是有用信息。
    //
    // —— stderr 收割（@since v3.31，task_055）——
    // kimi 这类 CLI 只在 stderr 的收尾提示行里给会话 id（stdout 全程没有），
    // 故泵里顺带喂 adapter.parseStderrLine：产出的 session 事件先进 pending 队列，
    // 等进程退出、stderr 排干之后统一上送（在收尾 done/error **之前**），
    // 保证 done.sessionId 已经吸收了 stderr 里的 id。契约上 stderr 只许出 session/error 事件
    //（adapter 钩子的 JSDoc 已锁死），这里再保险一层：只故 session 事件，其余丢弃。
    //
    // —— stderr 里的限流（@since task_260）——
    // 配额耗尽可能**只**出现在 stderr（mcode 的 2056 就是：stdout 空、stderr 一行）。
    //   故这里额外收下 `error{code:'rate_limited'}`，但**不在泵里上送** ——
    //   它只在「进程非 0 退出」的**失败语境**下才被采纳（见收尾处的采纳点）：
    //   退出码为 0 时成功就是成功，绝不翻成限流。
    const stderrChunks: string[] = [];
    let stderrSize = 0;
    let sawStdoutOutput = false;
    let sawStderrOutput = false;
    // —— CLI 运行事件计数 + 被吞的解析异常记账（@since task_1798051043267_16 · R2）——
    //   parsedEventCount = 运行事件条数（stdout 解析出的 + stderr 侧捞到的会话事件）；
    //     0 ⇒ CLI 压根没跑起来 / 输出全被吞 —— 但**光这一条不够**（R3 收窄，见下面的 done 分支）。
    //   deliveredMessageCount = 真正投递给上层的 message 条数（含 text 模式「整段收」合成的那一条）
    //     —— text 模式整段收是**合法完结路径**（有字节、零运行事件、message 已投递）⇒ 不是异常形态。
    //   swallowedParse = 被 safeParse 吞掉的解析异常（条数 + 首条原因）—— 以前只进日志，
    //     上层只看到「零事件」拿不到「为什么」⇒ 终局落泛码（真机事故 2026-12-24 01:32-01:46 三案）。
    //     现在三者都进终局证据（terminalEvidence）⇒ 死因可点名。
    let parsedEventCount = 0;
    let deliveredMessageCount = 0;
    const swallowedParse: { count: number; first: string | null } = { count: 0, first: null };
    /**
     * 本轮的终局退出码（@since task_1798054656838_27 · R3 · spawn 留痕）——
     *   null = 进程压根没跑到退出那一步（拉起失败 / 被终止）；有值 = 进程自己的退出码。
     *   只给 spawn 留痕用（**不参与**任何判据）⇒ 不改任何既有行为。
     */
    let terminalExitCode: number | null = null;
    const stderrSessions: TransportEvent[] = [];
    const stderrRateLimits: StderrRateLimitEvent[] = [];
    const stderrPump = (async (): Promise<void> => {
      for await (const line of handle.stderr) {
        sawStderrOutput = true;
        extendExitDrain();
        deathOutput.push(line, 'stderr'); // 死前输出（@since task_1797237493981_51）
        if (stderrSize >= 64 * 1024) continue; // stderr 也要有界（perf：数据不许无限增长）
        stderrChunks.push(line);
        stderrSize += line.length + 1;
        if (!adapter.parseStderrLine) continue;
        for (const event of safeParse(adapter, line, logger, 'stderr', swallowedParse)) {
          if (event.type === 'session') {
            stderrSessions.push(event);
            continue;
          }
          if (event.type === 'error' && event.code === 'rate_limited') {
            stderrRateLimits.push(event);
          }
          // 其它 error 事件照旧丢弃（既有行为不变）。
        }
      }
    })();

    /**
     * 事件上送（统一口径 —— @since task_246 抽出，两条 stdout 分支共用一份）：
     *   - message / tool_* / session 照常上送；
     *   - **结构化限流（error{code:'rate_limited'}）立刻杀树**：不让 CLI 内部继续剩余重试，
     *     且这条 error 即终态（不再补 done / 不再补 error，随后的非 0 退出也不改写分类）。
     */
    const pumpEvents = function* (events: readonly TransportEvent[]): Generator<TransportEvent> {
      for (const event of events) {
        // 用量先记账再谈上送：限流那条路会立刻 return，但这一条事件上的读数仍然算数。
        noteUsage(event);
        if (event.type === 'message') lastText = event.text;
        if (event.type === 'session') {
          if (!applySession(event.sessionId)) continue; // 重复的会话 id 不重复上送
        }
        if (event.type === 'error' && event.code === 'rate_limited') {
          rateLimited = true;
          failed = true;
          killTree('rate_limited');
          // —— R5 留证：限流终局也带死亡来源链 ——
          //   deathChain 是**独立字段**：事件正文（message / evidence / 限流四件套）逐字不变，
          //   上层不认识这个字段时原样忽略（旧消费方零影响）。
          yield { ...event, deathChain: formatDeathSourceChain(assembleRateLimitChain()), ...phaseField('running') };
          return; // 本批到此为止（后面的事件不再上送）
        }
        if (event.type === 'message' || event.type === 'tool_use' || event.type === 'tool_result') {
          // 整轮产出计数（零输出硬顶的判据，见 runOutputEventCount 的口径注释）。
          runOutputEventCount += 1;
        }
        if (!admitOutputEvent()) continue;
        if (event.type === 'error') failed = true;
        // —— 真的**上送**出去的消息计数（@since task_1798054656838_27 · R3）——
        //   终局证据的触发条件之一是「零 message 投递」；本计数只认**真正投递给上层**的那几条
        //   （被预算挡掉的、被去重挡掉的都不算投递 ⇒ 不影响「零投递」判据）。
        if (event.type === 'message') deliveredMessageCount += 1;
        yield event;
      }
    };

    try {
      if (adapter.outputMode === 'jsonl') {
        for await (const line of stdoutLines) {
          sawStdoutOutput = true;
          if (line.trim().length === 0) continue;
          // —— keepalive（重试通知）不刷新 idle 计时（@since task_1797595459003_1 · R3 返修）——
          //   实证（task_1797581072386_12）：CC 在上游 API 僵持期间持续吐 `system/api_retry`
          //   行，此前每一行都走 noteOutputActivity ⇒ idle 窗无限重启、静默账永不清算、
          //   豁免封顶（以「裁决发生」为前提）一拍都不触发 ⇒ idle 看门狗有牙咬不到，
          //   只能靠墙钟硬超时兜底（该单实跑 2400s 恰为墙钟到点）。
          //   口径：retry-notice 行**不算输出活动**（不刷新 lastOutputAt、不清豁免记账、
          //   不算首 token）；真实产出行照旧刷新（下面其余分支逐字不动）。
          //   判死只被推迟到既有豁免封顶（静默预算 / 连豁 / 顺延，取先到），从不取消。
          //   只认 adapter 自己申报的重试通知（isRetryNotice 判真）；没申报的适配器
          //   恒 false ⇒ 本段对它们是零变化钉子。识别函数是纯函数（识别失败当 false），
          //   这里每行至多问一次，诊断段复用同一个结论。
          const retryNotice = isRetryNotice(adapter, line, logger);
          deathOutput.push(line, 'stdout'); // 死前输出（@since task_1797237493981_51）
          // —— 重试通知诊断（@since mission_1796622577507_9）——
          //   只在 jsonl 模式（逐行才有「通知」这一说）、只对 isRetryNotice 判真的行、每行至多一次。
          //   采纳的只可能是 error{rate_limited, quota_exhausted} ⇒ 与结构化限流同一条终局路径
          //   （pumpEvents：杀树 + 这条 error 即终态）；没采纳 ⇒ 这一行的行为与改动前逐字相同。
          if (retryNotice) {
            const diagnosed = await diagnoseRetry(
              adapter,
              line,
              { cwd: spawnCwd, spawnOptions: effective, startedAt },
              diagnosisTimeoutMs,
              logger
            );
            if (diagnosed) {
              for (const event of pumpEvents([diagnosed])) yield event;
              if (rateLimited) break; // 已杀树：不再往下读剩余输出
            }
          }
          const events = safeParse(adapter, line, logger, 'stdout', swallowedParse);
          parsedEventCount += events.length;
          // —— 输出活动按**信息量**记（@since task_1798406627999_3）——
          //   判据单源：这一行解析出来的内容（正文 / 工具名）剥掉标点后为空 ⇒ 只是进度点
          //   ⇒ 不刷新活性锚、不重启 idle 窗（事故：task_1798396193931_7 靠 348 字符进度点续命近 2 小时）。
          //   解析不出内容的那一行（banner / 裸文本）⇒ 回落原始行判（既有行为逐字不变）。
          if (!retryNotice) noteOutputActivity(true, activityTextOf(events, line));
          for (const event of pumpEvents(events)) yield event;
          if (rateLimited) break; // 已杀树：不再往下读剩余输出
        }
      } else {
        // 非 jsonl 模式：整段收下 stdout（纯文本回答 / 一个 pretty-print 的 JSON 文档）。
        // why 整段收：逐行上送会把一段回答拆成几十条聊天记录；
        //   而 pretty-print 的 JSON 逐行解必然失败（每行都不是完整 JSON）。
        const chunks: string[] = [];
        for await (const line of stdoutLines) {
          sawStdoutOutput = true;
          // —— 输出活动按**信息量**记（@since task_1798406627999_3）——
          //   纯文本模式下这一行就是 worker 写出来的东西 ⇒ 直接按行判信息量：
          //   只有进度点（`.` / `…` / 进度条）的那一行 ⇒ 不算输出活动（不刷新 idle 窗）。
          if (line.trim().length > 0) noteOutputActivity(true, line);
          deathOutput.push(line, 'stdout'); // 死前输出（@since task_1797237493981_51）
          chunks.push(line);
        }
        const whole = chunks.join('\n').trim();
        if (whole.length > 0) {
          const events = safeParse(adapter, whole, logger, 'stdout', swallowedParse);
          parsedEventCount += events.length;
          if (events.length > 0) {
            for (const event of pumpEvents(events)) yield event;
          } else if (adapter.outputMode === 'text') {
            // 解析不出来 = 这就是一段普通文本（kimi 的常态）—— 整段当一条消息。
            if (!admitOutputEvent()) {
              // 预算已终止：不把整段文本再当作一条正常回复上送。
            } else {
              lastText = whole;
              runOutputEventCount += 1; // 整轮产出计数（文本形态的回复也算产出）。
              // —— 整段收**投递了一条 message**（@since task_1798054656838_27 · R3）——
              //   text 模式整段收是**合法完结路径**（有字节、零运行事件、message 已投递）——
              //   它不是异常形态 ⇒ 终局**不许**挂 terminalEvidence（既有用例
              //   cli-transport-claude-retry-diagnosis.test.ts:1022 逐字钉住那个形状）。
              deliveredMessageCount += 1;
              yield { type: 'message', text: whole };
            }
          } else {
            // json 模式却解析不出来：输出坏了，必须报错而不是假装没事。
            if (!admitOutputEvent()) {
              // 预算已终止：统一由下方终止原因收尾。
            } else {
              failed = true;
              yield { type: 'error', message: '无法解析 CLI 的 JSON 输出', code: 'cli_error', ...phaseField('running') };
            }
          }
        }
      }

      // —— 结算有界宽限（@since task_1797371362163_5）——
      // 结算宽限到点时 forceSettleCode 落地（-1）—— 只发生在「终止后 exit 不 settle」的
      //   形态；正常路径 processExit 照旧赢下 race，取值逐字不变。
      const exitCode = await Promise.race([processExit, forceSettleCode]);
      terminalExitCode = exitCode; // spawn 留痕用（不参与判据）
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = undefined;
      // 主进程退出不等于 stdio 已 EOF：后代可能继承并占住管道。正常路径排干 stderr；
      // 异常路径由 exitDrainTimeout 强杀残留进程树，终态不再被一路敞开的管道拖住。
      if (!stdioDrainTimedOut) {
        await Promise.race([
          stderrPump.catch(() => { /* stderr 读失败不影响主流程 */ }),
          exitDrainTimeout,
        ]);
      }
      if (exitDrainTimer !== undefined) clearTimeout(exitDrainTimer);
      exitDrainTimer = undefined;
      for (const event of stderrSessions) {
        if (event.type !== 'session') continue; // 类型双保险（钩子契约已限 session/error）
        if (!applySession(event.sessionId)) continue; // 与 stdout 重复的同一个 id 不重复上送
        if (!admitOutputEvent()) continue;
        parsedEventCount += 1; // stderr 侧捞到的会话事件**也算**运行事件（@since task_1798051043267_16）
        yield event;
      }

      // task_246：结构化限流已命中 —— **终局只有一个失败语义**：
      //   这条 error{rate_limited} 就是终态，不再补 error / 不再补 done；
      //   killTree 造成的非 0 退出（143）也不许把分类改写成 nonzero_exit。
      if (rateLimited) {
        // —— 树死确认门（@since task_1797469483209_38 · 缺口①）——
        //   pumpEvents 在限流事件上已同步 killTree 并 yield 终态 error —— 契约不变；
        //   这里只在流收尾前补等收割结算（此刻 exitCode 已可用、进程已死），
        //   保证「判死已结算」时整棵树确实收干净了。
        await settleReap();
        return;
      }

      // —— 未成形宽限窗的**退出结算**（@since task_1798366434405_50）——
      //   窗内进程自然退出：再探一次 HEAD（有界，探针自带超时）——
      //     前移（worker 在窗内补了 commit）⇒ 与既有成形豁免同款：转优雅 complete（下一分支补 done 带标记）；
      //     未前移 / 判不了 ⇒ **照常走回执链**（exit 0 ⇒ 普通 done；非 0 ⇒ 既有 nonzero_exit / 限流采纳等
      //     路径逐字不变）—— 宽限窗只争取了收尾时间，不改写退出码的事实。
      //   探针抛错在 probeDeliveryForm 内已收成 'unknown'，不会把收尾链带崩。
      //   只在**无首因**（terminateReason 仍为 null，纯自然退出）时探：墙钟 / abort 已赢 ⇒ 首因收尾不让渡，
      //   不在本处翻成 done（「墙钟 / abort 不让渡」与窗到期回调同一条纪律）。
      if (budgetGraceWindowOpen && !budgetGracefulComplete) {
        budgetGraceWindowOpen = false;
        if (terminateReason === null) {
          const exitVerdict = await probeDeliveryForm();
          if (exitVerdict === 'formed') {
            budgetGracefulComplete = true;
          }
          logger(
            `[cli-transport] budget_overflow_grace_window：输出事件到预算 ${effective.maxOutputEvents}，` +
              `进程在未成形宽限窗内退出（exitCode=${exitCode}，工作区 HEAD ${budgetGracefulComplete ? '已前移' : '未前移'}），` +
              `未杀树，${budgetGracefulComplete ? '按优雅收尾补 done' : '照常回执'}`
          );
        }
      }

      // —— 输出预算的优雅收尾（@since task_1797817991848_18 · mission_1797817978810_17）——
      //   到位判定：本分支必须走在终止原因分支**之前** —— 因为它**就是**终止原因
      //   「output_budget_exceeded」的豁免形态（终止裁决位已被占，但**没有杀树**）。
      //   上面的限流分支不命中（没走 rate_limited 路径）；此处不截胡就会掉进下面的
      //   `if (terminateReason)` 分支被翻成 error{output_budget_exceeded} 失败终局。
      //   分类依据只认优雅账本（budgetGracefulComplete），不读 terminateReason ——
      //   优雅裁决**不经过** terminate()（不杀树、不发死亡链）；此刻进程已自然退出，
      //   退出码如实透传（exit 143 等也不翻失败 —— 成形判据成立时交付已完成）。
      if (budgetGracefulComplete) {
        logger(
          `[cli-transport] 输出预算优雅收尾结算：进程自然退出（exitCode=${exitCode}），` +
            `补 done 回执（budget_overflow_graceful，交付 commit 已成形）`
        );
        yield {
          type: 'done',
          exitCode,
          text: lastText,
          sessionId,
          ...(usageFields()),
          budgetGracefulComplete: {
            eventsSeen: effective.maxOutputEvents ?? 0,
            budget: effective.maxOutputEvents ?? 0,
            deliveryEvidence: 'workspace-head-advanced',
          },
        };
        return;
      }

      if (terminateReason) {
        // —— 收割结算（@since task_1797427668153_26 · R2 返修）——
        //   先把进程树收干净（轮询确认零残留），**再**结算判死回执 ——
        //   「已终止」这句话要配得上「确实收干净了」（G2 canary 残留 `sleep 600` 就是反例）。
        await settleReap();
        // —— R5 留证：终止路径（取消 / 超时 / idle / 输出预算）也带死亡来源链 ——
        //   killTree 是本进程发的 ⇒ driver 路命中 ⇒ 不探 journal（探测只给外部死因用）。
        //   退出码已可用（processExit 已 await）；竞态下进程可能先自己退了
        //   ⇒ signal / facts 可能为空，链如实组装（不编造）。
        const death = await collectDeathEvidence(exitCode);
        const deathChain = formatDeathSourceChain(
          await assembleDeathChain({
            exitCode,
            signal: death.signal,
            facts: death.facts,
            source: death.source,
          })
        );
        // —— 三态细分（@since task_1797796927240_3）——
        //   driver 墙钟到点 ⇒ 前缀「墙钟超时：」（任务结算面靠前缀反推
        //   wall_clock_timeout；文案避开「调用超时」字样，不与上游自报超时相撞）。
        //   reason 尾部如实附合同预算与实际存活时长（不编造：墙钟未武装就不附）。
        const wallClockBudgetMs =
          wallClockDeadlineAt !== null ? Math.max(0, wallClockDeadlineAt - startedAt) : null;
        const wallClockSuffix =
          wallClockBudgetMs !== null
            ? `（合同 timeout-ms=${wallClockBudgetMs}，实际存活 ${Math.max(0, Date.now() - startedAt)}ms）`
            : '';
        const message =
          terminateReason === 'timeout'
            ? `墙钟超时，已终止进程${wallClockSuffix}`
            : terminateReason === 'idle_timeout'
              ? `连续 ${effective.idleTimeoutMs}ms 无输出，已终止进程`
              : terminateReason === 'output_budget_exceeded'
                ? `输出事件数超过预算 ${effective.maxOutputEvents}，已终止进程`
                : '调用被取消，已终止进程';
        // —— 收掉远端执行体（@since task_1796765158931_4）——
        //   只对**成对提供**中止钩子的 adapter 生效；没有钩子的 adapter 这条 error **逐字不变**。
        const stopHooks = getRemoteStopHooks(adapter);
        if (!stopHooks) {
          yield { type: 'error', message, code: terminateReason, deathChain, ...phaseField('running') };
          return;
        }
        let note: string;
        if (launchSessionId === null) {
          // 没有独占的远端会话（按 agent 路由的那种形态）⇒ 不执行任何命令 —— 绝不去中止别人的会话。
          note = REMOTE_STOP_NO_SESSION_NOTE;
        } else {
          // env 与主命令**最终生效的那一份**同一套；**不带** executionEnvironment
          // （这条命令走的是网关，不是任务工作区）。
          //
          // why 是 env 而不是 envAssembly.env（@since task_1798795181907_4 · R4）：
          //   envAssembly.env 是**宿主预检之后、沙箱重定向之前**的那一份。R3 把
          //   「沙箱感知的 mise 状态目录重定向」（applyMiseSandboxRemediation，runtime.ts:1311）
          //   与「任务 env 展开」（resolveTaskExecutionEnv）都放在它**之后** ⇒ 主命令
          //   真正拿到的是 env（runtime.ts:1321），中止命令拿的是 envAssembly.env
          //   ⇒ 两者**不是同一套环境**（真机差异：主命令 env 有 MISE_STATE_DIR=…/mise-state，
          //   中止命令 env 没有）⇒ 中止命令跑在一个与主命令分叉的环境里。
          //   取 env ⇒ 逐键同一套（沙箱感知后的 MISE_STATE_DIR、既有 NODE_OPTIONS、
          //   调用方 env、任务 env 键全部一致）。
          const evidence = await stopRemoteRun(
            adapter,
            stopHooks,
            launchSessionId,
            env,
            deps.factory,
            logger
          );
          note = evidence.confirmed ? evidence.detail : `⚠ 执行体可能仍在运行：${evidence.detail}`;
        }
        // 远停分支同口径：墙钟到点的文案替换「已终止进程」前先记下原句（前缀判定只看首句）。
        const remoteStopMessage = `${message.replace('已终止进程', '已终止本地 CLI 进程')}；${note}`;
        yield {
          type: 'error',
          // 「已终止进程」说的是本地 CLI 进程（只是网关的客户端）—— 文案必须说准是谁被终止了。
          message: remoteStopMessage,
          code: terminateReason,
          deathChain,
          ...phaseField('running'),
        };
        return;
      }

      if (stdioDrainTimedOut) {
        failed = true;
        // —— 树死确认门（@since task_1797469483209_38 · 缺口②）——
        //   排干超时的强杀在 extendExitDrain 定时器里（armReap 已在强杀前挂上收割器）
        //   ⇒ 这里 await 结算，保证 yield error 之前树已收干净（先收干净，再下结论）。
        await settleReap();
        // —— R5 留证：stdio 排干超时终局也带死亡来源链（同终止路径口径）——
        const death = await collectDeathEvidence(exitCode);
        const deathChain = formatDeathSourceChain(
          await assembleDeathChain({
            exitCode,
            signal: death.signal,
            facts: death.facts,
            source: death.source,
            // stderr 限流被采纳 = 额度死亡（R7）：类别收 quota_death，不落 crash_exit。
            rateLimitedAdopted: true,
          })
        );
        yield {
          type: 'error',
          message:
            `${adapter.binary} 退出码 ${exitCode}；退出后 ` +
            `${PROCESS_EXIT_DRAIN_TIMEOUT_MS}ms stdio 仍未排干，已强杀残留进程树`,
          code: exitCode === 0 ? 'cli_error' : 'nonzero_exit',
          deathChain,
          ...phaseField('settling'),
        };
        return;
      }

      // —— stderr 里的限流（@since task_260）：**只在失败语境下采纳** ——
      //   进程非 0 退出 + stderr 里有 error{rate_limited} ⇒ 这条 error 即终局：
      //   取代 nonzero_exit（不补 done、不补第二条 error）。
      //   why：配额耗尽（mcode 的 2056）只出现在 stderr —— 不采纳就只落 nonzero_exit，
      //   任务**不进熔断**，额度没了还继续撞。
      //   退出码为 0 ⇒ **绝不**看 stderrRateLimits（成功就是成功，不许翻成限流）。
      if (exitCode !== 0 && stderrRateLimits.length > 0) {
        failed = true;
        // —— R5 留证：stderr 限流采纳终局也带死亡来源链 ——
        //   此时进程已退出：信号死亡且非本进程 kill ⇒ 实探 journal/dmesg；否则如实 na。
        const death = await collectDeathEvidence(exitCode);
        const deathChain = formatDeathSourceChain(
          await assembleDeathChain({
            exitCode,
            signal: death.signal,
            facts: death.facts,
            source: death.source,
          })
        );
        // deathChain 是独立字段：限流事件正文（含 task_268 的 evidence）逐字不变。
        yield { ...stderrRateLimits[0], deathChain, ...phaseField('settling') };
        return;
      }

      if (exitCode !== 0) {
        // stderr 全文（**未经截断**）：失败诊断 / 退出码翻译仍拿旧的尾巴口径（逐字不变），
        //   只有终局那条死因信封要首行 ⇒ 这里多留一份全文（@since task_1797188376878_3）。
        const stderrText = stderrChunks.join('\n');
        const tail = stderrTail(stderrText);

        // —— 失败后诊断（@since task_253）——
        //   位置：**stderr 限流采纳之后、nonzero_exit 之前** ⇒
        //     - 结构化限流已命中（rateLimited）→ 早就 return 了，轮不到这里；
        //     - 终止原因已设（取消 / 超时 / idle / 输出预算）→ 早就 return 了，轮不到这里；
        //     - stderr 里的限流已采纳 → 上一段就 return 了，轮不到这里；
        //     - 退出码为 0 → 根本进不来这个分支。
        //   ⇒ 走到这里只可能是「进程非 0 退出、且没有任何更具体的失败判定」——正是诊断的语境。
        if (adapter.diagnoseFailure) {
          const diagnosed = await diagnoseFailure(
            adapter,
            {
              exitCode,
              stderrTail: tail,
              cwd: spawnCwd,
              spawnOptions: effective,
              startedAt,
            },
            diagnosisTimeoutMs,
            logger
          );
          // 只采纳 `error{rate_limited}`：采纳后它就是终局（取代 nonzero_exit，不补 done）。
          if (diagnosed && diagnosed.type === 'error' && diagnosed.code === 'rate_limited') {
            failed = true;
            // —— R5 留证：诊断采纳的限流终局同 stderr 限流口径（进程已退出）——
            const death = await collectDeathEvidence(exitCode);
            const deathChain = formatDeathSourceChain(
              await assembleDeathChain({
                exitCode,
                signal: death.signal,
                facts: death.facts,
                source: death.source,
                // 失败诊断采纳的限流终局 = 额度死亡（R7）：同 stderr 限流口径。
                rateLimitedAdopted: true,
              })
            );
            yield { ...diagnosed, deathChain, ...phaseField('settling') };
            return;
          }
        }

        // —— 退出码翻译（@since B06a）——
        //   位置：失败诊断**之后**、nonzero_exit **之前** ⇒ 诊断采纳的限流（更具体）不会被盖掉。
        //   adapter 没提供钩子 / 交回 null / 交回的不是 error / 抛错 ⇒ 一律回落到既有的 nonzero_exit。
        const mapped = parseExitCode(adapter, exitCode, tail, logger);
        if (mapped) {
          failed = true;
          yield mapped;
          return;
        }

        // —— 启动失败死因信封（@since task_1797188376878_3）——
        //   **完整首行** + **stderr 尾部有界摘录**（≤ 2000 码点的证据窗）+ 时间戳 + 退出码。
        //   why 不再直接塞尾巴：尾巴只有末尾，首行（CLI 起的头一句）会被丢掉；
        //   更要紧的是 —— 短尾巴照样会被会话层按 200 码点拦腰截断（真机事故：
        //   「CLI 异常退出：mise WARN …」只剩半句，真正的 EROFS 根因整段消失）。
        //   信封里的留证行（`上游原文：`）让 core 认得这是留证类失败原因 ⇒ 走 2000 档。
        //   短 stderr ⇒ 原样透传（逐字不变，见 spawn-failure-evidence.ts 的阈值口径）。
        // —— R5 留证：nonzero_exit 终局也带死亡来源链 ——
        //   取证只调一次（.evidence 进信封、signal/facts/source 进链），信封逐字不变。
        const death = await collectDeathEvidence(exitCode);
        const deathChain = formatDeathSourceChain(
          await assembleDeathChain({
            exitCode,
            signal: death.signal,
            facts: death.facts,
            source: death.source,
          })
        );
        yield {
          type: 'error',
          message: buildSpawnFailureReason({
            binary: adapter.binary,
            exitCode,
            stderr: stderrText,
            failedAt: Date.now(),
            // —— 死亡证据（@since task_1797237493981_51）——
            //   信号死亡 ⇒ 带四要素（信号名 / 来源判定 / 存活时长 / 死前输出）；
            //   普通非 0 退出 ⇒ null ⇒ 既有信封**逐字不变**。
            death: death.evidence,
            // —— oomd 根因（@since task_1797812985830_6）——
            //   exit ∈ [128,192] 且这一轮在限额组里 ⇒ 带上结论句
            //   （「worker cgroup 被 systemd-oomd 以内存压力击杀：…」/「读不到 oomd 证据（…）」）。
            //   其它退出码 ⇒ null ⇒ 既有信封**逐字不变**。
            oomd: await collectOomdEvidence(exitCode),
          }),
          code: 'nonzero_exit',
          deathChain,
          ...phaseField('settling'),
          ...usageFields(),
        };
        return;
      }

      if (failed) return; // 已经报过错（CLI 自报）—— 不再补 done
      const silentExit = adapter.kind === 'dsh' && exitCode === 0 && !sawStdoutOutput && !sawStderrOutput
        ? {
            cwd: spawnCwd ?? null,
            pathValue: env.PATH ?? process.env.PATH ?? '',
            lifetimeMs: Math.max(0, Date.now() - startedAt),
          }
        : undefined;
      yield {
        type: 'done',
        exitCode,
        text: lastText,
        sessionId,
        ...(silentExit ? { silentExit } : {}),
        ...usageFields(),
        // —— 终局证据（@since task_1798051043267_16 · R2 引入；@since task_1798054656838_27 · R3 收窄）——
        //   只在「CLI **有输出**却一条运行事件都没产出、**也没投递过一条 message**」这一异常形态上出现：
        //   此时「done」不再只是「成功」的读法 —— 上层据此把终局落成**带具体死因**的失败，
        //   而不是让零改动 / 交付验证门禁落 zero_change / verification_failed 泛码。
        //
        //   三个条件**同时**成立才挂（任一不成立 ⇒ 行为逐字不变）：
        //   ① parsedEventCount === 0 —— 零运行事件（stdout 解析出的 + stderr 侧捞到的会话事件）。
        //   ② deliveredMessageCount === 0 —— 零 message 投递。
        //      why 这一条是 R3 补的：text 模式「整段收」是**合法完结路径**（有字节、零运行事件、
        //      message 已投递）—— 它不是异常形态 ⇒ 不许挂证据（既有用例
        //      cli-transport-claude-retry-diagnosis.test.ts:1022 逐字钉住那个形状）。
        //   ③ sawStdoutOutput || sawStderrOutput —— 有输出。
        //      why 这一条排除「exit 0 且 stdout/stderr 双零字节」那一档：那一档**早就有**专用的
        //      silentExit 判据（dsh 专属），done 事件的形状是既有契约（既有用例逐字断言它）
        //      ⇒ 不许在这里动它；本字段只补「有输出却零事件零 message」这个**原来没人管**的洞。
        //   正常轮（解析出 ≥1 条事件 或 投递过 message）不带此字段 ⇒ 既有行为逐字不变。
        ...(parsedEventCount === 0 && deliveredMessageCount === 0 && (sawStdoutOutput || sawStderrOutput)
          ? {
            terminalEvidence: {
              parsedEventCount,
              exitCode,
              stderrTail: stderrTail(stderrChunks.join('\n')),
              lifetimeMs: Math.max(0, Date.now() - startedAt),
              cwd: spawnCwd ?? null,
              swallowedParseCount: swallowedParse.count,
              swallowedParseFirst: swallowedParse.first,
            },
          }
          : {}),
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      // KILL 兜底定时器随本轮结束一起撤掉：进程已经退出（或已被强杀），不必再补一刀。
      if (killTimer !== undefined) clearTimeout(killTimer);
      if (exitDrainTimer !== undefined) clearTimeout(exitDrainTimer);
      // 未成形宽限窗定时器同理（提前收尾路径也不留悬挂定时器）。
      if (budgetGraceWindowTimer !== undefined) clearTimeout(budgetGraceWindowTimer);
      budgetGraceWindowTimer = undefined;
      if (effective.signal) effective.signal.removeEventListener('abort', onAbort);
      // 输出预算优雅收尾的**审计留痕**（@since task_1797817991848_18）：只要优雅账本成立，
      //   无论终局从哪条路收（正常 done / finally 提前收），都留一行结构化事实。
      if (budgetGracefulComplete) {
        logger(
          `[cli-transport] budget_overflow_graceful：输出事件到预算 ${effective.maxOutputEvents}，` +
            `交付已成形（工作区 HEAD 已前移），进程自然退出，未杀树`
        );
      }
      // 用量日志（@since B06a）：本轮见到过用量才打、只打一行 —— 成功 / 自报失败 / 非零退出同一口径。
      if (seenUsage !== undefined) {
        logger(
          `[cli-transport] ${adapter.kind} 用量 input=${seenUsage.input} output=${seenUsage.output} total=${seenUsage.total}` +
            (seenCostUsd !== undefined ? ` costUsd=${seenCostUsd}` : '')
        );
      }
      // —— spawn 留痕（@since task_1798054656838_27 · R3）——
      //   本轮实际 argv 摘要 + 退出码 + 存活时长（**不含** prompt 正文与凭据）。
      //   why 放在 finally：所有终局形态（done / nonzero_exit / 限流 / 超时 / 被取消）都过这里。
      //   why **只打「CLI 一个运行事件都没产出、也没投递过一条 message、且 exit 0 收尾」的轮次**：
      //   ① 这正是本护栏要抓的**死亡形状**（秒死：exit 0 + CLI 一个字都没产出）——
      //      下一轮线上再撞同样的死，journal 里当场能看见这一轮到底拉起了什么；
      //      **exit 0 这一条是判据的一半**：非 0 退出那一档早就有 nonzero_exit 信封
      //      （stderr 原文 + 死亡来源链）⇒ 信息**不缺**；缺信息的只有「exit 0 却什么都没产出」这一档。
      //   ② 正常轮不打 ⇒ 日志不刷屏，且既有诊断用例对**日志条数**有逐字断言
      //      （cli-transport-claude-retry-diagnosis.test.ts 两例 / cli-transport-openclaw-exec.test.ts 一例）
      //      —— 本单**禁改既有用例**。
      //   拉起失败（spawn_failed）那条路走不到这里（它自己打一行）⇒ 一轮最多一行，不重复。
      if (parsedEventCount === 0 && deliveredMessageCount === 0 && terminalExitCode === 0) {
        emitSpawnTrace(terminalExitCode);
      }
      void stderrPump.catch(() => { /* 主路径已排干；提前退出只压 rejection */ });
    }
  }

  return {
    kind: adapter.kind,
    binary: adapter.binary,
    buildArgs: (prompt, options) => adapter.buildArgs(prompt, options),
    spawn: (prompt, options) => independentEventPump(run(prompt, options ?? {}), (error) => {
      logger(`[cli-transport] ${adapter.kind} 事件泵异常：${describe(error)}`);
      return { type: 'error', message: `CLI 事件泵失败：${describe(error)}`, code: 'cli_error' };
    }, options?.runId),
  };
}

const STDOUT_PROCESS_EXITED = Symbol('stdout-process-exited');
const STDOUT_DRAIN_TIMED_OUT = Symbol('stdout-drain-timed-out');

/** 到点 resolve 的定时 promise（结算宽限用）；不携带取消语义 —— race 输掉后放任其到点，无泄漏。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 死亡取证竞速的超时支路（@since task_1798412549658_11）：与 delay() 同形的有界回落，
 * 但武装后立即 unref —— why：collectDeathEvidence 的竞速败者（1s 定时器）此前按
 * 「放任其到点」口径继续 refed，快速收尾的宿主（jest worker：BaseWorkerPool.end() 只等
 * FORCE_EXIT_DELAY=500ms 就 SIGTERM，再 500ms SIGKILL）里败者恰在套件结束前武装，
 * 会把 worker 事件循环拖过强杀线 ⇒ 「failed to exit gracefully」告警（cli-transport 目录级
 * 15 套件复现，探针时间轴实证败者在 afterAll 前武装、END 后全程存活）。unref 只改「空事件循环收尾窗里
 * 进程是否被它拖住」：循环里有其它活句柄时照常到点 ⇒ 1s 有界回落语义逐字不变；
 * exitDetail 先赢的原路同样不受影响。落点仅此一处（契约裁决 granted_paths 唯一条目），
 * delay() 本体及其它调用路径不动。
 */
function exitDetailTimeoutFallback(ms: number): Promise<null> {
  let resolveFallback!: (value: null) => void;
  const promise = new Promise<null>((resolve) => {
    resolveFallback = resolve;
  });
  const timer = setTimeout(() => resolveFallback(null), ms);
  timer.unref();
  return promise;
}

/**
 * 逐行读 stdout，同时盯住主进程退出。退出后保留同一个 pending next 继续排干，
 * 不另发 next（否则竞速输掉的那次读取会吞掉一行）；排干到点则结束并交收尾报错。
 */
async function* linesUntilProcessExit(
  lines: AsyncIterable<string>,
  processExit: Promise<number>,
  drainTimeout: Promise<void>,
  forceSettle: Promise<void>
): AsyncGenerator<string> {
  const iterator = lines[Symbol.asyncIterator]();
  let exited = false;
  let pending = iterator.next();
  for (;;) {
    const result = await Promise.race([
      pending,
      exited
        ? drainTimeout.then(() => STDOUT_DRAIN_TIMED_OUT)
        : Promise.race([processExit, forceSettle]).then(() => STDOUT_PROCESS_EXITED),
    ]);
    if (result === STDOUT_PROCESS_EXITED) {
      exited = true;
      continue;
    }
    if (result === STDOUT_DRAIN_TIMED_OUT) return;
    if (typeof result === 'symbol') return;
    if (result.done) return;
    yield result.value;
    pending = iterator.next();
  }
}

/**
 * 把生产协程与调用方的 `next()` 解耦：stdout 的读取、退出裁决和 idle 计时不能被
 * 一次业务事件消费拖住。队列只缓冲已经产生的完整事件，不丢、不截断、不重排。
 *
 * run 上下文盖戳（@since task_1797448002479_1）：泵是本轮**全部**事件的唯一出口 ⇒
 *   在这里单点盖 `runId` + `seq`，终局 / 限流 / 泵兜底错误一条不漏；未启用时原样透传
 *   （同一个对象引用出去，旧断言逐字节不变）。
 */
function independentEventPump(
  source: AsyncIterable<TransportEvent>,
  onError: (error: unknown) => TransportEvent,
  /** 本轮运行 id：非空 ⇒ 出流事件统一盖 runId + seq（口径见文件头「run 上下文」）。 */
  runId?: string
): AsyncIterable<TransportEvent> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
      const sourceIterator = source[Symbol.asyncIterator]();
      const queue: TransportEvent[] = [];
      // —— run 上下文计数器（@since task_1797448002479_1）—— 单一计数器、严格从 1 递增
      //   （accepted receipt 是流内第 1 条）⇒ 无重复、无乱序；泵是唯一出口，谁也绕不过它。
      let seq = 0;
      let ended = false;
      let wake: (() => void) | undefined;
      const notify = (): void => {
        const resolve = wake;
        wake = undefined;
        resolve?.();
      };
      const pumping = (async (): Promise<void> => {
        try {
          for (;;) {
            const next = await sourceIterator.next();
            if (next.done) break;
            queue.push(next.value);
            notify();
          }
        } catch (error) {
          queue.push(onError(error));
        } finally {
          ended = true;
          notify();
        }
      })();

      return {
        async next(): Promise<IteratorResult<TransportEvent>> {
          while (queue.length === 0 && !ended) {
            await new Promise<void>((resolve) => { wake = resolve; });
          }
          if (queue.length > 0) {
            const value = queue.shift() as TransportEvent;
            // —— run 上下文盖戳（@since task_1797448002479_1）—— 非空 runId ⇒ 每条出流事件
            //   带 runId + seq；未启用 ⇒ **原对象原样**出流（旧断言 / 旧消费方逐字节不变）。
            if (!runId) return { done: false, value };
            const stamped: TransportEvent = { ...value, runId, seq: ++seq };
            return { done: false, value: stamped };
          }
          return { done: true, value: undefined };
        },
        async return(): Promise<IteratorResult<TransportEvent>> {
          await sourceIterator.return?.();
          await pumping;
          ended = true;
          notify();
          return { done: true, value: undefined };
        },
      };
    },
  };
}

/**
 * 终止后**收掉远端执行体**（@since task_1796765158931_4）—— 经**同一个** ProcessFactory 拉起 adapter 拼好的
 * 中止命令，有界等待，把回执翻成证据；**绝不抛出**（任何一步出问题都按「未确认」交回，不炸整条流）。
 *
 * 口径：
 *   - 命令拉不起来（工厂**同步**抛错）⇒ 未确认「中止命令拉起失败：…」
 *     （真实工厂的 ENOENT 是**异步**的：错误行进 stderr、退出码 1 ⇒ 走下面「回执」那一档，同样未确认）；
 *   - {@link REMOTE_STOP_TIMEOUT_MS} 内没有结束 ⇒ killTree（TERM + 有界 KILL 兜底）、未确认「…ms 内未结束」；
 *   - 正常结束 ⇒ adapter.parseStopOutput(stdout, stderr, exitCode)；它抛错 / 交回的证据形状不对 ⇒ 未确认。
 *
 * why 自己收尾而不是复用 run 里的 killTree：run 里那份的 KILL 兜底定时器随本轮流结束就撤掉了
 *   （主进程那时早已退出）；中止命令超时时**还活着**，必须等它真的退出（或被强杀）才算收干净。
 */
async function stopRemoteRun(
  adapter: CliAdapter,
  hooks: RemoteStopHooks,
  sessionId: string,
  env: Readonly<Record<string, string>>,
  factory: ProcessFactory,
  logger: (line: string) => void
): Promise<RemoteStopEvidence> {
  const log = (line: string): void => logger(`[cli-transport] ${adapter.kind} 远端中止${line}`);

  let handle: CliProcessHandle;
  try {
    handle = factory(adapter.binary, hooks.buildStopArgs(sessionId), { env });
  } catch (error) {
    log(`命令拉起失败：${describe(error)}`);
    return { confirmed: false, detail: `中止命令拉起失败：${describe(error)}` };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // 两路输出**都要有人读**（否则写满管道就把命令自己堵死），各封顶 16 KiB；读失败不影响结论。
    const stdoutText = readStopOutput(handle.stdout);
    const stderrText = readStopOutput(handle.stderr);
    const settled: Promise<'settled'> = Promise.all([handle.exit, stdoutText, stderrText]).then(
      () => 'settled' as const,
      () => 'settled' as const
    );
    const timedOut = new Promise<'timed-out'>((resolve) => {
      timer = setTimeout(() => resolve('timed-out' as const), REMOTE_STOP_TIMEOUT_MS);
    });
    if ((await Promise.race([settled, timedOut])) === 'timed-out') {
      log(`命令 ${REMOTE_STOP_TIMEOUT_MS}ms 内未结束，已终止本地中止命令`);
      await killStopCommand(handle, log);
      return {
        confirmed: false,
        detail: `中止命令 ${REMOTE_STOP_TIMEOUT_MS}ms 内未结束，已终止本地中止命令，没法确认`,
      };
    }

    const [exitCode, stdout, stderr] = await Promise.all([
      handle.exit.catch(() => null),
      stdoutText.catch(() => ''),
      stderrText.catch(() => ''),
    ]);
    try {
      const parsed = hooks.parseStopOutput(stdout, stderr, exitCode);
      if (
        parsed === null ||
        typeof parsed !== 'object' ||
        typeof parsed.confirmed !== 'boolean' ||
        typeof parsed.detail !== 'string' ||
        parsed.detail.length === 0
      ) {
        throw new Error('中止钩子交回的证据形状不对（要非空的 { confirmed, detail }）');
      }
      // 「已确认」只认严格的 true（钩子回了 1 / 'true' 这类真值一律按未确认）。
      const evidence: RemoteStopEvidence = { confirmed: parsed.confirmed === true, detail: parsed.detail };
      log(evidence.confirmed ? `已确认：${evidence.detail}` : `未确认：${evidence.detail}`);
      return evidence;
    } catch (error) {
      log(`结果解析失败：${describe(error)}`);
      return { confirmed: false, detail: `中止结果解析失败：${describe(error)}` };
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 读光一路输出并拼回一段文本（封顶 {@link REMOTE_STOP_OUTPUT_MAX_CHARS}；超限之后照读不存 —— 管道必须排干）。 */
async function readStopOutput(lines: AsyncIterable<string>): Promise<string> {
  const chunks: string[] = [];
  let size = 0;
  for await (const line of lines) {
    if (size >= REMOTE_STOP_OUTPUT_MAX_CHARS) continue;
    chunks.push(line);
    size += line.length + 1;
  }
  return chunks.join('\n');
}

/** 终止中止命令自己的进程树：TERM → 有界等退出 → 仍不退 ⇒ KILL → 再有界等退出。 */
async function killStopCommand(handle: CliProcessHandle, log: (line: string) => void): Promise<void> {
  const signal = (name: NodeJS.Signals): void => {
    try {
      handle.killTree(name);
    } catch (error) {
      log(`命令终止失败（${name}）：${describe(error)}`);
    }
  };
  signal('SIGTERM');
  if (await exitsWithin(handle.exit, KILL_ESCALATION_DELAY_MS)) return;
  // 忽略 TERM ⇒ 强杀（只针对这条命令自己的进程树）。
  signal('SIGKILL');
  await exitsWithin(handle.exit, KILL_ESCALATION_DELAY_MS);
}

/** 退出码在 timeoutMs 内落地 ⇒ true；到点 / 退出码的 promise 拒绝 ⇒ 都不再等。 */
function exitsWithin(exit: Promise<number>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    const done = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    exit.then(done, done);
  });
}

/**
 * 「失败诊断有界等待**到点**」的唯一哨兵（@since task_253 R2）。
 *
 * why 需要它：`Promise.race` 的两条路都会产出 `null` ——
 *   ① 钩子**正常返回 null**（没找到证据 —— 这是常态路径）；
 *   ② 真的**等到点**了。
 *   两者用 `null` 区分不了 ⇒ 常态路径上每次都误报一次「失败诊断超时」。
 * 用一个模块私有的 `unique symbol` 把「到点」单独标出来，两条路就分得开了。
 */
const DIAGNOSIS_TIMED_OUT = Symbol('diagnosis-timed-out');

/**
 * 调 adapter 的**失败后诊断**钩子（@since task_253）—— 有界等待 + 绝不抛出。
 *
 * 口径：
 *   - 钩子**抛错** / **超时** / 返回 null / 返回非限流事件 ⇒ 一律返回 null
 *     （调用方据此回落到既有的 `nonzero_exit`——**不编造**结论）；
 *   - 钩子返回 `error{rate_limited}` ⇒ 原样交回调用方采纳（它就是终局）。
 *
 * 日志口径（R2 修）：**只有真等到点**才打「失败诊断超时」；
 *   钩子正常返回 null（= 没找到证据）**不打任何日志** ——
 *   日志是在陈述事实，不能把「没证据」说成「超时」（否则运维会以为文件系统卡住了）。
 *
 * why 用 `Promise.race` 而不是 `AbortSignal`：诊断钩子背后是**文件 IO**，
 *   我们**没法**取消它（fs 读不可中断）⇒ 只能「到点不等它」——
 *   到点后那个 Promise 仍在后台跑，但它已经不影响本轮收尾了。
 *
 * @since mission_1796622577507_9：有界等待的那段抽成 {@link settleDiagnosis}，与重试诊断共用 ——
 *   本函数的对外行为与日志措辞**逐字不变**。
 */
async function diagnoseFailure(
  adapter: CliAdapter,
  context: CliFailureContext,
  timeoutMs: number,
  logger: (line: string) => void
): Promise<TransportEvent | null> {
  return settleDiagnosis(() => adapter.diagnoseFailure?.(context), timeoutMs, adapter.kind, '失败诊断', logger);
}

/**
 * 诊断钩子的**有界等待**（@since task_253；@since mission_1796622577507_9 自 `diagnoseFailure` 抽出，
 *   失败诊断与重试诊断**共用这一份**）—— 绝不抛出。
 *
 * 口径：
 *   - 钩子没提供（`start()` 返回 undefined）⇒ null；
 *   - 钩子**正常返回** ⇒ 原样交回（事件 / null 都是；采不采纳由调用方定）；
 *   - 钩子**抛错**（同步抛 / reject）⇒ 一行「<label>失败：…」+ null；
 *   - **真等到点** ⇒ 一行「<label>超时（Nms），按未诊断出处理」+ null。
 *   日志措辞：失败诊断是「失败诊断超时 / 失败诊断失败」，重试诊断是「重试诊断超时 / 重试诊断失败」。
 *
 * 日志口径（R2 修）：**只有真等到点**才打「超时」；
 *   钩子正常返回 null（= 没找到证据）**不打任何日志** ——
 *   日志是在陈述事实，不能把「没证据」说成「超时」（否则运维会以为文件系统卡住了）。
 *
 * why 用 `Promise.race` 而不是 `AbortSignal`：诊断钩子背后是**文件 IO**，
 *   我们**没法**取消它（fs 读不可中断）⇒ 只能「到点不等它」——
 *   到点后那个 Promise 仍在后台跑，但它已经不影响本轮收尾了。
 */
async function settleDiagnosis(
  start: () => Promise<TransportEvent | null> | undefined,
  timeoutMs: number,
  kind: CliAdapter['kind'],
  label: '失败诊断' | '重试诊断',
  logger: (line: string) => void
): Promise<TransportEvent | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const pending = start();
    if (!pending) return null;
    const timeout = new Promise<typeof DIAGNOSIS_TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(DIAGNOSIS_TIMED_OUT), timeoutMs);
    });
    // race 的两个分支都已挂了处理器 ⇒ 迟到的 reject 不会变成 unhandledRejection。
    const result = await Promise.race([pending, timeout]);
    if (result === DIAGNOSIS_TIMED_OUT) {
      logger(`[cli-transport] ${kind} ${label}超时（${timeoutMs}ms），按未诊断出处理`);
      return null;
    }
    // 钩子正常返回 null = 没找到证据（常态）⇒ 静默返回，不谎报「超时」。
    if (result === null) return null;
    return result;
  } catch (error) {
    logger(`[cli-transport] ${kind} ${label}失败：${describe(error)}`);
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 这一行 stdout 是不是「上游重试通知」（@since mission_1796622577507_9）。
 * 口径：adapter 没提供 `diagnoseRetry` ⇒ 恒 false（没有诊断钩子就不必识别）；
 *   `isRetryNotice` **抛错 ⇒ 当 false** 并记一行日志（识别失败不许让整轮对话失败）。
 */
function isRetryNotice(adapter: CliAdapter, line: string, logger: (line: string) => void): boolean {
  if (adapter.diagnoseRetry === undefined || adapter.isRetryNotice === undefined) return false;
  try {
    return adapter.isRetryNotice(line) === true;
  } catch (error) {
    logger(`[cli-transport] ${adapter.kind} 重试通知识别失败：${describe(error)}`);
    return false;
  }
}

/**
 * 调 adapter 的**重试通知诊断**钩子（@since mission_1796622577507_9）——
 * 有界等待（共用 {@link settleDiagnosis}）+ 绝不抛出 + **只采纳配额耗尽**。
 *
 * 口径：
 *   - 返回值是 `error` 且 `code === 'rate_limited'` 且 `rateLimitKind === 'quota_exhausted'` ⇒ 交回（它就是终局）；
 *   - 其它一切（含 `transient` / 别的事件 / null / 抛错 / 超时）⇒ null ⇒ 调用方什么都不做，
 *     该行照旧交给 `parseLine`（瞬态照旧让 CLI 自己重试 —— task_278 的口径不变，**不编造**结论）。
 */
async function diagnoseRetry(
  adapter: CliAdapter,
  line: string,
  context: CliRetryContext,
  timeoutMs: number,
  logger: (line: string) => void
): Promise<TransportEvent | null> {
  const settled = await settleDiagnosis(
    () => adapter.diagnoseRetry?.(line, context),
    timeoutMs,
    adapter.kind,
    '重试诊断',
    logger
  );
  if (settled === null || settled.type !== 'error' || settled.code !== 'rate_limited') return null;
  return settled.rateLimitKind === 'quota_exhausted' ? settled : null;
}

/**
 * 调 adapter 的**退出码翻译**钩子（@since B06a）—— 同步、零 IO、**绝不抛出**、**只采纳 error 事件**。
 *
 * 口径：
 *   - 钩子没提供 ⇒ null（既有 adapter 都没提供 ⇒ 行为逐字不变）；
 *   - 钩子**交回 error** ⇒ 原样交回（调用方用它取代 `nonzero_exit`，它就是终局）；
 *   - 钩子交回 `null` / 其它种类的事件 ⇒ null（调用方回落到既有的 `nonzero_exit` —— **不编造**结论）；
 *   - 钩子**抛错** ⇒ 一行「退出码翻译失败：…」+ null。
 */
function parseExitCode(
  adapter: CliAdapter,
  exitCode: number,
  stderrTailText: string,
  logger: (line: string) => void
): Extract<TransportEvent, { readonly type: 'error' }> | null {
  if (adapter.parseExitCode === undefined) return null;
  try {
    const event = adapter.parseExitCode(exitCode, stderrTailText);
    return event !== null && event.type === 'error' ? event : null;
  } catch (error) {
    logger(`[cli-transport] ${adapter.kind} 退出码翻译失败：${describe(error)}`);
    return null;
  }
}

/**
 * 调 adapter 解析一行，**不让解析异常冒泡**。
 * why：单行脏数据（半行 JSON / 厂商塞的裸文本）不该让整轮对话失败 ——
 *   跳过这一行继续读；真出错（CLI 自报错误）由 adapter 解析成 error 事件上报。
 */
function safeParse(
  adapter: CliAdapter,
  line: string,
  logger: (line: string) => void,
  source: 'stdout' | 'stderr' = 'stdout',
  swallow?: { count: number; first: string | null }
): readonly TransportEvent[] {
  try {
    return source === 'stderr'
      ? (adapter.parseStderrLine?.(line) ?? [])
      : adapter.parseLine(line);
  } catch (error) {
    logger(`[cli-transport] ${adapter.kind} ${source} 解析失败：${describe(error)}`);
    // —— 被吞的解析异常**记账**（@since task_1798051043267_16 · R2）——
    //   以前这行只进日志 ⇒ 上层看到的是「CLI 零运行事件」但拿不到「为什么」——
    //   终局泛码（zero_change / verification_failed）就是这么来的。
    //   现在把条数与首条原因带进终局证据（terminalEvidence）⇒ 死因可点名。
    if (swallow !== undefined) {
      swallow.count += 1;
      if (swallow.first === null) swallow.first = describe(error);
    }
    return [];
  }
}

/**
 * 一个输出块里「worker 说的话」—— **信息量判据只看这些**（@since task_1798406627999_3）。
 *
 * 口径：
 *   - `message` 的正文、`tool_use` 的工具名、`tool_result` 的正文 ⇒ 拼成这一块的正文；
 *   - 一条都没解析出来（banner / 厂商裸文本 / 不认识的事件类型）⇒ **回落到原始行**，
 *     按纯文本判（此时这一行就是 worker 写出来的东西）。
 *
 * why 工具名也算内容：worker 在调工具就是在干活 —— 若只认 `message` 的正文，
 *   「只调工具、不说话」的正常形态会被误判成没产出 ⇒ idle 窗误杀。**判据只排进度点，不排工作。**
 */
function activityTextOf(events: readonly TransportEvent[], rawLine: string): string {
  let text = '';
  for (const event of events) {
    if (event.type === 'message') {
      text += event.text;
      continue;
    }
    if (event.type === 'tool_use') {
      text += event.tool;
      continue;
    }
    if (event.type === 'tool_result') {
      text += event.text ?? event.tool ?? '';
    }
  }
  // —— 解析不出任何内容 ⇒ 回落原始行（这一行本身就是 worker 写出来的字节）。
  if (text.length === 0) return rawLine;
  return text;
}

/** 把任意异常转成一句话。 */
function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * spawn 留痕：单个 argv 元素的封顶码点数（perf：日志不许无界）。
 */
const SPAWN_TRACE_ARG_MAX_CHARS = 120;
/**
 * spawn 留痕：argv 元素个数封顶（perf：日志不许无界）。
 */
const SPAWN_TRACE_MAX_ARGS = 24;
/**
 * spawn 留痕：看着像**凭据旗标**的名字（旗标本身留痕 —— 名字有用；它后面的**值**才要藏）。
 */
const SPAWN_TRACE_CREDENTIAL_FLAG =
  /(?:^|[-_])(api[-_]?key|token|secret|password|passwd|credential|auth)(?:$|[-_])/i;
/**
 * spawn 留痕：看着像**密钥值**的前缀（vendor 常见形态）。
 */
const SPAWN_TRACE_CREDENTIAL_VALUE = /^(?:sk-|ghp_|gho_|ghu_|ghs_|xox[baprs]-|AKIA|Bearer\s)/;

/**
 * spawn 留痕的一行事实（@since task_1798054656838_27 · R3）。
 *
 * what：本轮**实际**拉起的 argv 摘要 + 退出码 + 存活时长。
 * why：线上「exit 0 + 秒收尾 + 零事件」那一档的 argv / 退出码一直只能靠推断
 *   （R2 战报 §2.4 的缺口）—— 补这一行，下一次同样的死亡**当场可查**。
 *
 * **硬约束：不打印 prompt 正文与任何凭据**（脱敏在本函数里做，不依赖调用方自觉）：
 *   - 含 prompt 的 argv 元素 ⇒ 换成「<prompt 正文省略>」；
 *   - 形如 --api-key / --token / --secret / --password 的旗标**后面那一个值** ⇒ 换成「<凭据省略>」
 *     （旗标本身留着 —— 旗标名是排障事实）；
 *   - 看着像密钥前缀的值（sk- / ghp_ / xox… / AKIA… / Bearer …）⇒ 换成「<凭据省略>」；
 *   - 每个元素封顶 {@link SPAWN_TRACE_ARG_MAX_CHARS} 码点，元素个数封顶 {@link SPAWN_TRACE_MAX_ARGS}
 *     ⇒ perf 硬约束：日志不许无界。
 *
 * 纯函数（无 IO）⇒ 单测可以直接钉「prompt 正文与凭据一个字都不许出现」。
 */
export function formatSpawnTrace(input: {
  readonly kind: string;
  readonly binary: string;
  readonly args: readonly string[];
  readonly prompt: string;
  readonly exitCode: number | null;
  readonly lifetimeMs: number;
  readonly cwd: string | null;
  /**
   * 本轮解析出的 **node 运行时**（bin 目录）—— @since task_1798078110915_12。
   * 键缺席 / 空串 ⇒ **不追加**这一段（其它各家与既有断言逐字不变）。
   */
  readonly nodeBin?: string | undefined;
  /**
   * 本轮 CLI 入口的**解析方式**（`shim` / `direct`）—— @since task_1798133227938_40。
   * 键缺席 / 空串 ⇒ **不追加**这一段（其它各家与既有断言逐字不变）。
   */
  readonly launchMode?: string | undefined;
  /**
   * 本轮**真正**被 exec 的那颗 node 的绝对路径 —— @since task_1798133227938_40。
   * 键缺席 / 空串 ⇒ **不追加**这一段。
   */
  readonly nodePath?: string | undefined;
}): string {
  const argv = redactSpawnTraceArgs([input.binary, ...input.args], input.prompt);
  const shown = argv.slice(0, SPAWN_TRACE_MAX_ARGS);
  const dropped = argv.length > shown.length ? ` …(共 ${argv.length} 项)` : '';
  const nodeBin =
    input.nodeBin !== undefined && input.nodeBin.length > 0 ? `；nodeBin=${input.nodeBin}` : '';
  const launchMode =
    input.launchMode !== undefined && input.launchMode.length > 0
      ? `；launchMode=${input.launchMode}`
      : '';
  const nodePath =
    input.nodePath !== undefined && input.nodePath.length > 0 ? `；nodePath=${input.nodePath}` : '';
  return (
    `[cli-transport] spawn_trace：kind=${input.kind}；` +
    `argv=${shown.join(' ')}${dropped}；` +
    `exit=${input.exitCode === null ? '<未拉起>' : input.exitCode}；` +
    `存活=${Math.max(0, Math.round(input.lifetimeMs))}ms；` +
    `cwd=${input.cwd ?? '<未设置>'}` +
    nodeBin +
    launchMode +
    nodePath
  );
}

/**
 * spawn 留痕的脱敏（@since task_1798054656838_27 · R3）—— 见 {@link formatSpawnTrace} 的硬约束。
 * 纯函数：不改调用方那份 argv（就地脱敏副本）。
 */
function redactSpawnTraceArgs(args: readonly string[], prompt: string): readonly string[] {
  const out: string[] = [];
  let redactNext = false; // 上一个元素是凭据旗标 ⇒ 这一个值要藏
  for (const raw of args) {
    let value = raw;
    if (redactNext) {
      value = '<凭据省略>';
      redactNext = false;
    } else if (prompt.length > 0 && raw.includes(prompt)) {
      // prompt 正文（含整段就是 prompt 的那个元素）⇒ 一个字都不许进日志。
      value = '<prompt 正文省略>';
    } else if (raw.startsWith('-') && SPAWN_TRACE_CREDENTIAL_FLAG.test(raw)) {
      // 凭据旗标：旗标名留痕，下一个值藏掉。
      redactNext = true;
    } else if (SPAWN_TRACE_CREDENTIAL_VALUE.test(raw)) {
      value = '<凭据省略>';
    }
    out.push(value.length > SPAWN_TRACE_ARG_MAX_CHARS ? `${value.slice(0, SPAWN_TRACE_ARG_MAX_CHARS)}…` : value);
  }
  return out;
}
