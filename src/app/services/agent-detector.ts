/**
 * 文件职责：本地 CLI agent **检测器** —— 逐个探测「本机装没装 / 什么版本 / 二进制在哪」，
 *   结果并入 WorldState.detectedAgents（契约见 core/types.ts 的 DetectedAgent）。
 *   名单权威来源：docs/AGENT-MATRIX.md（T1 深度适配 / T2 基础适配 / T3 仅探测注册）。
 *   方案来源：.long-run-agent/tasks/task_022.md。
 * 输入：注入的 execFn（跑外部命令）+ 可选名单 / 超时 / 逐条回调 / 取消信号。
 * 输出：每项一条 DetectedAgent；detectAllAgents 逐条回调，**不等全部结束**。
 * 禁止事项：
 *   1. 在本文件里直接 spawn 子进程 —— 命令执行一律走注入的 execFn
 *      （真实实现见同目录 node-exec.ts；单测注入假 execFn 覆盖已装 / 未装 / 超时三态）；
 *   2. 阻塞式探测（等全部结果再返回）—— 必须逐条出结果逐条回调：
 *      名单 13 项、每项 10s 超量，全等完再出结果等于首启白屏几十秒；
 *   3. 把名单抄到别处 —— 名单只在本文件一份（AGENT_DETECTION_TARGETS），其余地方引用它；
 *   4. 碰 hud / world 渲染层 —— 检测结果只进 WorldState，怎么渲染归 hud；
 *   5. 引入新依赖 —— 只用 Node 内置能力 + 既有 core 契约。
 *
 * 运行位置：Node 环境（Electron 主进程 / 纯 Node 皆可跑）。
 *   渲染进程没有 child_process，故**本文件不进渲染 bundle**：
 *   主进程探测完经 IPC 交给渲染层，由 app/main/main-entry.ts 并入 core 状态。
 *
 * 三态语义（单测与验收都按这套口径）：
 *   - 已装   ：which 找到二进制 → status='installed'，path 非空；version 可能为 null（版本命令失败）；
 *   - 未装   ：which 明确没找到 → status='not-installed'，installed=false；
 *   - 超时   ：探测超时 → status='timeout'，installed 视 which 是否已成功而定（未知 ≠ 没装）。
 */

import { isAllowedCustomAgentCmd } from '../../core/custom-agent';
import {
  DETECTABLE_AGENT_KINDS,
  buildCustomAgentKind,
  type AgentDetectionTier,
  type DetectableAgentKind,
  type DetectedAgent,
} from '../../core/types';

import {
  observeAuthStatus,
  type AuthObservation,
  type ExistsFn,
} from './agent-detector-auth';
// 认证观测面（AuthObservation）在本文件转出去：Manifest 投影层（cli-transport/manifest.ts）要用它
//   把 auth 字段从「静态 unknown」换成「探测器观测值」（@since task_1797894913622_12）。
//   why 只转**类型**：不引运行时依赖，也不改本文件的既有导出面。
export type { AuthObservation, AuthObservationStatus } from './agent-detector-auth';
// minimax 的启动常量（启动器 / mcode 版本 argv）—— 直接引叶子模块，避免与 cli-transport/index 形成环。
import {
  DSH_LOCAL_PROBE_BINARY,
  DSH_LOCAL_PROBE_VERSION_ARGS,
  DSH_VERSION_PROBE_ARGS,
} from './cli-transport/adapters/dsh-probe';
import {
  MINIMAX_LAUNCHER_BINARY,
  minimaxVersionArgv,
} from './cli-transport/adapters/minimax';
// dsh 的探针常量（#224 包探针；双通道 @since task_1797712743974_1 补本地通道常量）——
//   引纯常量叶子模块（dsh-probe.ts，零 import）。
//   不能引 adapter 本体（dsh.ts）：它拖着 node 侧依赖（dsh-node-runtime / rate-limit-breaker
//   / transport），静态引入会把本文件的 client 可达图连坐进 node 图
//   （#224 R2：vite build 在 __vite-browser-external 挂、两门禁红）。

// ============================================================================
// 名单（与 docs/AGENT-MATRIX.md 一一对应）
// ============================================================================

/** 名单里的一项：一个待探测的本地 CLI agent。 */
export interface AgentDetectionTarget {
  /** agent 种类（契约词表 DETECTABLE_AGENT_KINDS 内）。 */
  readonly kind: DetectableAgentKind;
  /** 探测分层（T1 / T2 / T3）。 */
  readonly tier: AgentDetectionTier;
  /** 二进制文件名（交给 which 去找）。 */
  readonly binary: string;
  /** 读版本用的参数（默认 ['--version']）。 */
  readonly versionArgs: readonly string[];
  /**
   * 读版本前的**安装探针**参数（可选；#224）。缺省 = 不加探针（绝大多数 agent 是真装在
   * 本机的二进制，which 命中即可信）。设置后：locate 阶段仍走 which 定位运行器；version
   * 阶段改跑 `binary + versionProbeArgs`，**exit 非 0 ⇒ not-installed**（运行器在、
   * 运行器背后要跑的包不可解析），exit 0 ⇒ 照旧读版本。
   */
  readonly versionProbeArgs?: readonly string[];
  /**
   * **本地快路径通道**的二进制名（可选；@since task_1797712743974_1，双通道探测）。
   * 设置后探测顺序固定为「先本地后包」：
   *   ① which 本字段命中的二进制 ⇒ 直接跑 `它 + localProbeVersionArgs` 读版本，
   *      后续主流程按这个二进制走（path / 版本都取它自报，包探针不再跑）；
   *   ② 本地通道未命中（which 非 0 / 超时 / 失败 / 无路径输出）⇒ 降级到既有主流程
   *      （which binary + versionProbeArgs，口径逐字节不变）。
   * why：运行时早已支持直接跑 PATH 上的二进制（dsh.ts 的 runner='local' 快路径），
   *   探测侧却只探包通道 —— 两张皮：本机装了 dsh 却因包不可解析报 not-installed，
   *   车道全瘫（mission_1797708716575_2 实证）。本地通道优先还顺带避开冷缓存
   *   拉包的 10s 超时（`npx -y` 冷启动实测 81s）。
   */
  readonly localProbeBinary?: string;
  /** 本地通道读版本的参数；缺省 ['--version']（仅在 localProbeBinary 设置时有意义）。 */
  readonly localProbeVersionArgs?: readonly string[];
}

/**
 * 待探测名单（T1-T3 全量 13 项）。
 * why 名单在这里而不是散落各处：AGENT-MATRIX.md 是文档（会被人改），
 * 代码里需要一份**可测**的对照物 —— 单测据此断言"代码里的名单与文档口径一致"
 * （项数、分层分布、二进制名唯一），文档改了而代码没改会被测出来。
 */
export const AGENT_DETECTION_TARGETS: readonly AgentDetectionTarget[] = [
  // —— T1：深度适配（流式 + 会话恢复 + 结构化输出）——
  { kind: 'claude-code', tier: 'T1', binary: 'claude', versionArgs: ['--version'] },
  { kind: 'codex', tier: 'T1', binary: 'codex', versionArgs: ['--version'] },
  { kind: 'opencode', tier: 'T1', binary: 'opencode', versionArgs: ['--version'] },
  { kind: 'kimi', tier: 'T1', binary: 'kimi', versionArgs: ['--version'] },
  { kind: 'openclaw', tier: 'T1', binary: 'openclaw', versionArgs: ['--version'] },
  // dsh（DeepSeek Harness，@since v3.33 task_088）：**双通道探测**（@since
  // task_1797712743974_1，mission_1797708716575_2）—— 两种形态任一在 ⇒ installed：
  //   ① 本地通道（优先，快路径）：which dsh 命中（mise 独立二进制等）⇒ 直接
  //      `dsh --version`，版本取 dsh 自报 —— 与运行时 dsh.ts 的 runner='local' 快路径
  //      同一份常量（DSH_LOCAL_PROBE_BINARY，dsh-probe.ts 叶子）；
  //   ② 包通道（#224 口径不变）：which npx 找运行器，`npx --no-install @deepseek-ai/dsh
  //      --version` 可解析 ⇒ installed —— 缺包 exit 非 0 ⇒ 如实报 not-installed，
  //      不再拿 npx 的版本冒充 dsh 已装。
  // why 保序「先本地后包」：本地通道秒级；包探针虽 --no-install 不拉包，但冷缓存下
  //   `npx -y` 真下载要几十秒（实测 81s，会被 10s 超时打断）—— 本地命中就不必碰它。
  // why 两通道都探而不只探本地：没装本地二进制的机器靠包通道才能报 installed
  //   （只探本地会把这类机器永远判"未安装"，健康监测两轮后判离线 → 派单被拦）。
  { kind: 'dsh', tier: 'T1', binary: 'npx', versionArgs: ['--version'], versionProbeArgs: DSH_VERSION_PROBE_ARGS, localProbeBinary: DSH_LOCAL_PROBE_BINARY, localProbeVersionArgs: DSH_LOCAL_PROBE_VERSION_ARGS },
  // minimax（MiniMax 官方 mcode，@since task_217_02_02）：**没有本地安装** —— 它按需经
  // `npx -y -p @minimax-ai/code@0.8.3 mcode` 拉取运行（双 bin 必须 `-p <pkg> mcode`，
  // 否则 npx 报 "could not determine executable to run"）。
  // 探测口径：**which 只定位启动器（mise）**，版本命令复用 adapter 的同一份 mcode 启动常量
  // （见 cli-transport/adapters/minimax.ts 的 minimaxVersionArgv）—— 探测到的必须是
  // **mcode 的版本（0.8.3）**，不是 npx / mise 的版本。
  // why 走 mise：包声明 engines `>=22.19 <23 || >=24 <27`，本机默认 node 23.11.1 被排除，
  //   进程**静默失败**（stdout 空 + exit 1，最难排查的那种）；26.14.0 是本机已验证可用的版本。
  // 代价（如实说明）：首次探测可能要现拉包，冷缓存会超过 10s 超时 —— 那就报 timeout，
  //   不谎报「已安装」也不谎报「未安装」。
  { kind: 'minimax', tier: 'T1', binary: MINIMAX_LAUNCHER_BINARY, versionArgs: minimaxVersionArgv() },
  // —— T2：基础适配（headless 可用，会话 / 结构化能力有限）——
  { kind: 'gemini', tier: 'T2', binary: 'gemini', versionArgs: ['--version'] },
  { kind: 'qwen', tier: 'T2', binary: 'qwen', versionArgs: ['--version'] },
  { kind: 'crush', tier: 'T2', binary: 'crush', versionArgs: ['--version'] },
  { kind: 'goose', tier: 'T2', binary: 'goose', versionArgs: ['--version'] },
  // —— T3：仅探测注册（展示「即将支持」）——
  { kind: 'aider', tier: 'T3', binary: 'aider', versionArgs: ['--version'] },
  { kind: 'copilot', tier: 'T3', binary: 'copilot', versionArgs: ['--version'] },
];

/**
 * T1 子名单（@since v3.30，task_054）：健康监测的周期探测面 —— 只有 T1 那几家能绑角色 / 跑
 * transport，掉线判定也只对它们有意义（T2/T3 没有执行链路，探它们是白耗子进程）。
 * 从主名单过孵而不是另抄一份（名单只在本文件一份的铁律）；主名单增删 T1 项时自动跟随。
 */
export const T1_AGENT_DETECTION_TARGETS: readonly AgentDetectionTarget[] = AGENT_DETECTION_TARGETS.filter(
  (target) => target.tier === 'T1'
);

/** 单项探测超时（ms）。why 10s：各 CLI 的 --version 正常在 1s 内，卡住说明环境有问题。 */
export const DEFAULT_DETECTION_TIMEOUT_MS = 10_000;

/** 版本文本长度上限：版本串来自外部命令输出，必须有界（perf：进状态的数据不许无界）。 */
export const MAX_VERSION_LEN = 64;

// ============================================================================
// 命令执行契约（注入点）
// ============================================================================

/** 一次命令执行的结果。 */
export interface ExecOutcome {
  /** 退出码；非 0 = 命令没成功（which 找不到二进制就是这种）。 */
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /**
   * 执行方自己判定超时（真实实现会 kill 子进程）。
   * why 单独一个字段：命令超时后**仍然有退出码**（例如 143 / -1），
   * 只看退出码会把「超时」误判成「没装」—— 这是检测器最容易搞错的一处。
   */
  readonly timedOut?: boolean;
}

/**
 * 注入的命令执行器：跑一条命令并回结果。
 * timeoutMs 是**提示**：执行方应当自己也设超时（真实实现靠它 kill 子进程），
 * 检测器另外还有一道兜底计时（见 runGuarded），保证「不返回的 execFn」也不会卡住整轮探测。
 */
export type ExecFn = (
  command: string,
  args: readonly string[],
  options: { readonly timeoutMs: number }
) => Promise<ExecOutcome>;

// ============================================================================
// 单项探测
// ============================================================================

export interface DetectAgentOptions {
  /** 命令执行器（注入点）。 */
  readonly execFn: ExecFn;
  /** 单项超时（ms）；缺省 DEFAULT_DETECTION_TIMEOUT_MS。 */
  readonly timeoutMs?: number;
  /** 找二进制的命令；缺省按平台取（win32 用 where，其余用 which）。 */
  readonly whichCommand?: string;
  /**
   * 时钟（@since task_1797400632662_18）—— 探测耗时的取值口。
   * why 要注入：探测耗时是**断言**的一部分（逐阶段记账），单测得能稳定复现；
   *   真机上用 Date.now() 即可（进程内单调够用，跨时钟回拨不在本单射程内）。
   */
  readonly now?: () => number;
  /**
   * 存在性判定器（@since task_1797400632662_18）—— 认证观测只查「文件在不在」。
   * 缺省 = fs.existsSync；单测注入假实现 ⇒ **绝不真碰用户家目录**。
   */
  readonly existsFn?: ExistsFn;
  /** 环境（认证观测只看「变量名在不在」，绝不读值）；缺省 = process.env。 */
  readonly env?: NodeJS.ProcessEnv;
  /** home 目录（解析 `~/` 前缀）；缺省 = os.homedir()。 */
  readonly homeDir?: string;
}

/** 超时哨兵：与「命令执行失败」区分开（两者都走异常路径，但不是一回事）。 */
class DetectionTimeoutError extends Error {
  constructor() {
    super('agent detection timeout');
    this.name = 'DetectionTimeoutError';
  }
}

/** 一次受控执行的结果。 */
type GuardedOutcome =
  | { readonly kind: 'ok'; readonly outcome: ExecOutcome }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'failed' };

/**
 * 跑一条命令并**保证有界**：超过 timeoutMs 即判超时。
 * why 要这道兜底：注入的 execFn 未必遵守 timeoutMs（假实现可能压根不返回），
 * 没有兜底的话一个卡住的 agent 会把整轮探测（以及调用方的启动流程）一起拖死。
 * 注：超时后**不**取消注入的 execFn —— 取消语义归执行方（真实实现自己 kill 子进程）。
 */
async function runGuarded(
  execFn: ExecFn,
  command: string,
  args: readonly string[],
  timeoutMs: number
): Promise<GuardedOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new DetectionTimeoutError()), timeoutMs);
  });
  try {
    const outcome = await Promise.race([execFn(command, args, { timeoutMs }), timeout]);
    return { kind: 'ok', outcome };
  } catch (error) {
    if (error instanceof DetectionTimeoutError) return { kind: 'timeout' };
    return { kind: 'failed' };
  } finally {
    // 计时器必须清理：探测 13 项就会挂 13 个定时器，不清会拖住 Node 进程退出（资源必须可清理）。
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 找二进制的命令：win32 用 where，其余用 which（macOS / Linux 通用）。 */
export function defaultWhichCommand(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'where' : 'which';
}

/**
 * 从版本输出里取版本号：首个 semver 片段；没有 semver 时，**首行含数字**才退回首行原文。
 * why 要这个「含数字」的条件：版本命令失败时输出的是报错（"command not found" / "boom"），
 * 把报错当版本号写进状态就是撒谎 —— 首行没有任何数字，多半不是版本。
 * 含数字的退化情况（如 "claude 2.0"）仍是用户看得懂的信息，丢掉反而更没用。
 */
export function parseVersion(output: string): string | null {
  const line = output
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!line) return null;
  const semver = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(line);
  const value = semver ? semver[0] : /\d/.test(line) ? line : null;
  if (value === null) return null;
  return value.length > MAX_VERSION_LEN ? value.slice(0, MAX_VERSION_LEN) : value;
}

/** 取首个非空行（which 的输出就是路径；多行时取第一行）。 */
function firstNonEmptyLine(output: string): string | null {
  const line = output
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return line ?? null;
}

// ============================================================================
// 安装来源分类（纯函数；task_217_02_01 读侧合同）
// ============================================================================

/**
 * 安装来源词表：由**启动路径事实**分类，不凭文档断言、不硬编码某台机器的布局。
 *
 * @since task_1797400632662_18：补 `omarchy`（omarchy 自带的 CLI 落 /usr/share/omarchy/bin/），
 *   并把 `other` 的口径写死成「PATH 兜底」—— 路径在 PATH 里能找到、但不属于任何已知托管布局
 *   （用户自装 / 手写 wrapper），来源**未定**，调用方按 unknown 处理。
 */
export type InstallSourceKind =
  /** omarchy 自带的 CLI（/usr/share/omarchy/bin/ 一族）。 */
  | 'omarchy'
  /** mise 管理的安装（installs / shims / command-wrappers 路径）。 */
  | 'mise'
  /** 系统路径（/usr/bin、/usr/local/bin、/bin 等）—— 本机多为发行版包（如 mise-bin）。 */
  | 'system-path'
  /** npx 运行器（dsh 这类按需拉包执行的入口）。 */
  | 'npx-runner'
  /** npm 包 bin（node_modules/.bin，且不在 mise 之下）。 */
  | 'npm-global'
  /** PATH 兜底：路径能执行，但不属于任何已知托管布局 —— 来源未定，调用方按 unknown 处理。 */
  | 'other';

/** 安装来源分类结论。kind=null = 没有路径可分类（未装 / 未定位到）。 */
export interface InstallSourceClassification {
  readonly kind: InstallSourceKind | null;
  /** 一句话依据（有界，无秘密）。 */
  readonly note: string | null;
}

/** 系统路径前缀（POSIX；win32 的 System32 不在探测目标里，先不扩词表）。 */
const SYSTEM_PATH_PREFIXES: readonly string[] = [
  '/usr/bin/',
  '/usr/local/bin/',
  '/usr/sbin/',
  '/usr/local/sbin/',
  '/sbin/',
  '/bin/',
];

/**
 * omarchy 自带 CLI 的路径特征。
 * 判定依据（本机可核实）：omarchy 的发行目录是 `/usr/share/omarchy/`，它自带的命令在
 * `/usr/share/omarchy/bin/`（omarchy / omarchy-agent-* 一族）；用户级变体在
 * `~/.local/share/omarchy/bin/`。
 * why 排在 mise 之前：omarchy 的 bin 目录里也可能出现 mise 装的 wrapper，
 *   但「omarchy 发行目录」是更具体的来源事实，先判它。
 */
const OMARCHY_PATH_MARKERS: readonly string[] = ['/usr/share/omarchy/', '/.local/share/omarchy/'];

/**
 * 从 which 给出的启动路径分类安装来源。
 * why 只看**启动路径文本**、坚决不 readlink：which 给出的路径本身就是「启动入口」事实；
 *   跟随符号链接会把 wrapper（mise shim / command-wrapper）一路解析到分发器，
 *   反而把来源搞错（例：把 `~/.local/share/mise/shims/kimi` readlink 成 mise 自身的二进制，
 *   得出「装在 /usr/bin/mise」这种荒谬结论）。启动入口 = 用户实际会跑的那个路径。
 * why 顺序固定：同一物理路径可能命中多条模式（如 mise installs 下的 node_modules/.bin），
 *   先判更具体的来源（npx 入口 → omarchy → mise → npm bin → 系统路径），后到的不覆盖先到的。
 */
export function classifyInstallSource(path: string | null | undefined): InstallSourceClassification {
  if (typeof path !== 'string' || path.length === 0) return { kind: null, note: null };
  // 统一分隔符与大小写再匹配（win32 反斜杠 / 大小写不敏感文件系统都能命中同一词表）。
  const normalized = path.replace(/\\/g, '/').toLowerCase();
  const segments = normalized.split('/');
  const basename = segments[segments.length - 1] ?? '';
  if (basename === 'npx') {
    return { kind: 'npx-runner', note: 'npx 运行器路径（按需拉包执行的入口）' };
  }
  if (OMARCHY_PATH_MARKERS.some((marker) => normalized.includes(marker))) {
    return { kind: 'omarchy', note: 'omarchy 发行目录自带的 CLI（/usr/share/omarchy/bin/ 一族）' };
  }
  if (
    normalized.includes('/.local/share/mise/') ||
    normalized.includes('/.mise/') ||
    /\/mise\/(?:shims|installs|command-wrappers)\//.test(normalized)
  ) {
    return { kind: 'mise', note: 'mise 管理的安装（installs / shims / command-wrappers 路径）' };
  }
  if (normalized.includes('/node_modules/.bin/')) {
    return { kind: 'npm-global', note: 'npm 包 bin（node_modules/.bin）' };
  }
  if (SYSTEM_PATH_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return { kind: 'system-path', note: '系统路径（/usr*/bin、/bin 等）' };
  }
  return { kind: 'other', note: 'PATH 兜底：路径不属于已知托管布局（mise / omarchy / 系统 / npm / npx）' };
}

// ============================================================================
// 探测诊断（有界 + 脱敏；task_217_02_01 读侧合同）
// ============================================================================

/** 单条诊断长度上限：诊断来自外部命令输出，必须有界（perf：进状态的数据不许无界）。 */
export const MAX_PROBE_DIAGNOSTIC_LEN = 160;

/** 单次探测最多保留几条诊断（每个阶段至多一条，这里再兜一道硬上限）。 */
export const MAX_PROBE_DIAGNOSTICS = 4;

/**
 * 可能携带秘密的行文模式：命中即整段替换为 [redacted]。
 * why 宁滥勿缺：诊断只该回答「探测为什么失败」，任何 key/token/cookie 形状都不许落地。
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk)-[A-Za-z0-9_-]{8,}/g,
  /\b(?:api[-_]?key|token|secret|password|passwd|cookie|authorization|credential)[a-z0-9_-]*\s*[=:：]\s*\S+/gi,
  /\bBearer\s+\S+/gi,
];

/**
 * 把一段文本里的**秘密形状**整段涂掉（其余内容保留，不截断）。
 * why 单列一个函数（@since task_1797400632662_18）：探测记录落盘前要对**整份 JSON** 再过一遍
 *   脱敏 —— 单行诊断的脱敏只覆盖「每阶段一条摘要」，覆盖不到版本输出 / 路径等其它字段。
 */
export function redactSecretShapedText(text: string): string {
  let safe = text;
  for (const pattern of SECRET_PATTERNS) {
    safe = safe.replace(pattern, '[redacted]');
  }
  return safe;
}

/**
 * 把一段外部输出压成**有界、脱敏**的单行诊断。
 * 口径：只取首个非空行 → 秘密形状整段涂掉 → 超长截断（尾部加省略号）。
 */
export function sanitizeDiagnosticLine(text: string): string | null {
  const line = firstNonEmptyLine(text);
  if (!line) return null;
  const safe = redactSecretShapedText(line);
  return safe.length > MAX_PROBE_DIAGNOSTIC_LEN ? `${safe.slice(0, MAX_PROBE_DIAGNOSTIC_LEN)}…` : safe;
}

// ============================================================================
// 探测读回（DetectedAgent + 安装来源 + 诊断；core 形状零改动）
// ============================================================================

/**
 * 一次探测的**读回**：既有 DetectedAgent 原样在内（消费者兼容），旁边挂安装来源分类
 * 与有界脱敏诊断。why 不扩 core 的 DetectedAgent：那是随 WorldState 全量广播的形状，
 * 加字段等于给两侧广播扩容；读侧扩展只给需要的调用方（Manifest 投影等）按需取用。
 */
export interface AgentProbeReadback {
  /** 既有检测结论（与 detectAgent 的返回逐字段一致）。 */
  readonly detection: DetectedAgent;
  /** 启动路径的安装来源分类（path 为 null 时 kind 也是 null）。 */
  readonly installSource: InstallSourceClassification;
  /** 有界脱敏诊断（每阶段至多一条；干净成功 = 空数组）。 */
  readonly diagnostics: readonly string[];
}

/** 探测阶段（逐段记耗时 / 失败原因 / 降级路径）。 */
export type ProbeStageName =
  /** 定位启动路径（which）。 */
  | 'locate'
  /** 读版本（版本命令）。 */
  | 'version'
  /** 认证观测（只查存在性）。 */
  | 'auth';

/** 单个阶段的结论。 */
export type ProbeStageOutcome =
  /** 成功。 */
  | 'ok'
  /** 明确没找到（which 非 0）。 */
  | 'not-installed'
  /** 超时（探测方兜底计时或执行方自报）。 */
  | 'timeout'
  /** 执行失败（命令跑不起来 / 异常）。 */
  | 'failed'
  /** 这一步没跑（前置失败 ⇒ 后续阶段不执行）。 */
  | 'skipped';

/** 一个探测阶段的记账：耗时 + 结论 + 失败原因 + 降级路径。 */
export interface AgentProbeStage {
  readonly stage: ProbeStageName;
  /** 本阶段耗时（ms；单调钟口径由注入的时钟决定）。 */
  readonly durationMs: number;
  readonly outcome: ProbeStageOutcome;
  /** 失败原因（成功时 null；有界、脱敏 —— 只留形状不留秘密）。 */
  readonly reason: string | null;
  /**
   * 降级路径：这一步**没成**时，结论退到了哪一档。
   * why 必须记：只看「status=timeout」看不出「超时后我们退到了什么结论」
   *   （例：版本超时 ⇒ 退到「安装已确认、版本未知」，而不是「什么都没查到」）。
   */
  readonly fallback: string | null;
}

/**
 * **探测记录**（@since task_1797400632662_18）：读回 + 补齐的四样东西。
 *
 * 补齐的四样（任务书 §1 目标 1）：
 *   1. launchPath —— 真实启动路径（探测到的绝对路径，不是二进制名）；
 *   2. installSource —— 安装来源（omarchy / mise / 系统包 / PATH 兜底 …，由路径事实分类）；
 *   3. version —— 版本（版本命令实测解析）；
 *   4. auth —— **只记可观察面**的认证状态（文件存在性 / 环境变量名；绝不读内容）；
 *   外加 stages —— 逐阶段耗时、失败原因与降级路径。
 *
 * why 另起一个类型而不是给 {@link AgentProbeReadback} 加字段：读回是**既有消费者**的形状
 *   （Manifest 投影、gateway 接线都按三字段构造），给它加必填字段 = 破它们的编译。
 *   记录是**新事实面**，用 extends 挂上去，既有消费面零改动。
 */
export interface AgentProbeRecord extends AgentProbeReadback {
  /** 真实启动路径（探测到的绝对路径）；未定位到 = null。 */
  readonly launchPath: string | null;
  /** 认证观测（只记可观察面；绝不包含任何凭据内容）。 */
  readonly auth: AuthObservation;
  /** 逐阶段记账（locate / version / auth；顺序固定）。 */
  readonly stages: readonly AgentProbeStage[];
  /** 整轮探测耗时（ms）。 */
  readonly durationMs: number;
  /** 探测时刻（ISO 8601）。 */
  readonly probedAt: string;
}

/**
 * 探测单个 agent 的完整内部流程（先 which 定位，再跑一次版本命令，最后只观测认证面），
 * 产出**探测记录**。
 * why 分两步而不是一条 `claude --version` 了事：
 *   没装时版本命令会报 "command not found"（各家文案还不一样），
 *   先 which 才知道「到底装没装」，报错文案与退出码也更可预期。
 * 语义（detectAgent / detectAgentReadback / detectAgentRecord 共用同一份，不许漂移）：
 *   - 配了 localProbeBinary 的项（现仅 dsh）先走「第零步：本地快路径」：which 本地
 *     二进制命中 ⇒ 后续主流程改跑它；未命中 ⇒ 落回下面的既有流程（见 step 0 注释）；
 *   - which 失败（非 0）→ 未装（not-installed），**不再**跑版本命令（装了才谈版本）；
 *   - which 成功 → 已确认安装（installed=true），版本命令超时/失败只影响 version，不影响"装没装"；
 *   - 任一步超时 → status='timeout'（安装状态未确认，除非 which 已成功）。
 * 诊断边界：每阶段至多一条、单条有界、秘密涂掉 —— stderr/stdout 摘要只留状态，不留秘密。
 */
async function probeAgentRecord(
  target: AgentDetectionTarget,
  options: DetectAgentOptions
): Promise<AgentProbeRecord> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_DETECTION_TIMEOUT_MS;
  const whichCommand = options.whichCommand ?? defaultWhichCommand();
  const now = options.now ?? ((): number => Date.now());
  const base = { kind: target.kind, tier: target.tier } as const;
  const diagnostics: string[] = [];
  const stages: AgentProbeStage[] = [];
  const pushDiag = (line: string | null): void => {
    if (line && diagnostics.length < MAX_PROBE_DIAGNOSTICS) diagnostics.push(line);
  };
  const describeOutcome = (prefix: string, outcome: ExecOutcome): string =>
    sanitizeDiagnosticLine(outcome.stderr) ?? sanitizeDiagnosticLine(outcome.stdout) ?? prefix;
  const startedAt = now();
  /** 记一个阶段并返回（顺序固定：locate → version → auth）。 */
  const pushStage = (stage: ProbeStageName, from: number, outcome: ProbeStageOutcome, reason: string | null, fallback: string | null): void => {
    stages.push({ stage, durationMs: Math.max(0, now() - from), outcome, reason, fallback });
  };
  const finish = (detection: DetectedAgent, auth: AuthObservation): AgentProbeRecord => ({
    detection,
    installSource: classifyInstallSource(detection.path),
    diagnostics,
    launchPath: detection.path,
    auth,
    stages,
    durationMs: Math.max(0, now() - startedAt),
    probedAt: new Date(now()).toISOString(),
  });
  /** 未安装时的认证观测（统一口径：不装 = 不观测）。 */
  const notInstalledAuth = (): AuthObservation =>
    observeAuthStatus(target.kind, { installed: false, existsFn: options.existsFn, env: options.env, homeDir: options.homeDir });

  // —— 第零步：本地快路径（双通道探测，@since task_1797712743974_1 / mission_1797708716575_2）——
  // 只有配置了 localProbeBinary 的项（现仅 dsh）走这步：which 命中 ⇒ 后续主流程全部
  // 改跑本地二进制（版本取它自报，不挂包探针）；未命中（含超时/失败/无路径输出）⇒
  // 静默落回既有主流程（which target.binary + versionProbeArgs），包通道口径逐字节不变。
  // why 保序「先本地后包」：本地通道秒级；包探针冷缓存下可能被 10s 超时打断 ——
  // 本地命中就不必碰它（与运行时 dsh.ts runner='local' 快路径同一份常量）。
  let effTarget = target;
  // 第零步已 which 过的结果预取给主 locate（命中时不再重复跑一次 which）。
  let prefetchedLocate: GuardedOutcome | undefined;
  if (target.localProbeBinary) {
    const localBinary = target.localProbeBinary;
    const localLocated = await runGuarded(options.execFn, whichCommand, [localBinary], timeoutMs);
    const localPath =
      localLocated.kind === 'ok' && !localLocated.outcome.timedOut && localLocated.outcome.code === 0
        ? firstNonEmptyLine(localLocated.outcome.stdout)
        : null;
    if (localPath) {
      pushDiag(`本地通道命中：${localBinary} @ ${localPath}（快路径，跳过包探针）`);
      effTarget = {
        kind: target.kind,
        tier: target.tier,
        binary: localBinary,
        versionArgs: target.localProbeVersionArgs ?? ['--version'],
      };
      prefetchedLocate = localLocated;
    } else {
      pushDiag(`本地通道未命中（${localBinary}）⇒ 降级包探针`);
    }
  }

  // —— 第一步：定位二进制 ——（本地快路径命中时复用第零步的 which 结果，不重跑）
  const locateStartedAt = now();
  const located = prefetchedLocate ?? (await runGuarded(options.execFn, whichCommand, [effTarget.binary], timeoutMs));
  if (located.kind === 'timeout') {
    pushDiag(`which ${effTarget.binary} 超时（安装状态未确认）`);
    pushStage('locate', locateStartedAt, 'timeout', `which ${effTarget.binary} 超时`, '安装状态未确认（超时 ≠ 未装）⇒ 版本与认证都不观测');
    pushStage('version', now(), 'skipped', null, '未定位到启动路径 ⇒ 不读版本');
    pushStage('auth', now(), 'skipped', null, '未确认安装 ⇒ 不做认证观测');
    return finish({ ...base, installed: false, status: 'timeout', version: null, path: null }, notInstalledAuth());
  }
  if (located.kind === 'failed') {
    pushDiag(`which ${effTarget.binary} 执行失败`);
    pushStage('locate', locateStartedAt, 'failed', `which ${effTarget.binary} 执行失败`, '执行失败 ≠ 未装 ⇒ 版本与认证都不观测');
    pushStage('version', now(), 'skipped', null, '未定位到启动路径 ⇒ 不读版本');
    pushStage('auth', now(), 'skipped', null, '未确认安装 ⇒ 不做认证观测');
    return finish({ ...base, installed: false, status: 'failed', version: null, path: null }, notInstalledAuth());
  }
  if (located.outcome.timedOut) {
    pushDiag(`which ${effTarget.binary} 被执行方判超时`);
    pushStage('locate', locateStartedAt, 'timeout', `which ${effTarget.binary} 被执行方判超时`, '安装状态未确认（超时 ≠ 未装）⇒ 版本与认证都不观测');
    pushStage('version', now(), 'skipped', null, '未定位到启动路径 ⇒ 不读版本');
    pushStage('auth', now(), 'skipped', null, '未确认安装 ⇒ 不做认证观测');
    return finish({ ...base, installed: false, status: 'timeout', version: null, path: null }, notInstalledAuth());
  }
  if (located.outcome.code !== 0) {
    const reason = describeOutcome(`which ${effTarget.binary} exit ${located.outcome.code}`, located.outcome);
    pushDiag(reason);
    pushStage('locate', locateStartedAt, 'not-installed', reason, 'PATH 兜底查找未命中 ⇒ 记为未安装（后续阶段全部跳过）');
    pushStage('version', now(), 'skipped', null, '未安装 ⇒ 不读版本');
    pushStage('auth', now(), 'skipped', null, '未安装 ⇒ 不做认证观测');
    return finish({ ...base, installed: false, status: 'not-installed', version: null, path: null }, notInstalledAuth());
  }
  const path = firstNonEmptyLine(located.outcome.stdout);
  if (!path) {
    // which 说成功却没给路径：环境异常（PATH 被改坏 / which 被替身），不能当成"装了"。
    pushDiag(`which ${effTarget.binary} exit 0 但无路径输出`);
    pushStage('locate', locateStartedAt, 'failed', 'which exit 0 但无路径输出', '路径异常 ⇒ 不判已安装（后续阶段全部跳过）');
    pushStage('version', now(), 'skipped', null, '未定位到启动路径 ⇒ 不读版本');
    pushStage('auth', now(), 'skipped', null, '未确认安装 ⇒ 不做认证观测');
    return finish({ ...base, installed: false, status: 'failed', version: null, path: null }, notInstalledAuth());
  }
  pushStage('locate', locateStartedAt, 'ok', null, null);

  // —— 第二步：读版本（用解析出的绝对路径，避免 PATH 歧义）——
  const versionStartedAt = now();
  // #224：配置了安装探针的项（dsh 这类 npx 拉包运行器），version 阶段改跑探针 argv ——
  // 定位仍是 which（运行器在不在），可解析性由探针说了算。
  const versionArgs = effTarget.versionProbeArgs ?? effTarget.versionArgs;
  const versioned = await runGuarded(options.execFn, path, versionArgs, timeoutMs);
  if (
    versioned.kind === 'ok' &&
    versioned.outcome.code !== 0 &&
    effTarget.versionProbeArgs !== undefined
  ) {
    // 探针 exit 非 0 = npx 运行器在、`--no-install` 下包不可解析 ⇒ 如实报未安装，
    // 不再退到「安装已确认、版本未知」的既有口径（那是对"真装在本机"的项才成立）。
    const reason = describeOutcome(`${path} ${versionArgs.join(' ')} exit ${versioned.outcome.code}`, versioned.outcome);
    pushDiag(`探针判定包不可解析 ⇒ 未安装：${reason}`);
    pushStage('version', versionStartedAt, 'failed', reason, '探针 exit 非 0 ⇒ 运行器在、包不可解析 ⇒ 记未安装（不冒充已安装）');
    pushStage('auth', now(), 'skipped', null, '未确认安装 ⇒ 不做认证观测');
    return finish({ ...base, installed: false, status: 'not-installed', version: null, path: null }, notInstalledAuth());
  }
  if (versioned.kind === 'timeout') {
    pushDiag(`${path} ${effTarget.versionArgs.join(' ')} 超时（安装已确认，版本未知）`);
    pushStage('version', versionStartedAt, 'timeout', `${path} ${effTarget.versionArgs.join(' ')} 超时`, '退到「安装已确认、版本未知」（路径仍可信）');
    const auth = observeAuthStatus(target.kind, { installed: true, existsFn: options.existsFn, env: options.env, homeDir: options.homeDir });
    pushStage('auth', now(), 'ok', null, null);
    return finish({ ...base, installed: true, status: 'timeout', version: null, path }, auth);
  }
  if (versioned.kind === 'failed') {
    pushDiag(`${path} ${effTarget.versionArgs.join(' ')} 执行失败`);
    pushStage('version', versionStartedAt, 'failed', `${path} ${effTarget.versionArgs.join(' ')} 执行失败`, '退到「安装已确认、版本未知」（路径仍可信）');
    const auth = observeAuthStatus(target.kind, { installed: true, existsFn: options.existsFn, env: options.env, homeDir: options.homeDir });
    pushStage('auth', now(), 'ok', null, null);
    return finish({ ...base, installed: true, status: 'failed', version: null, path }, auth);
  }
  if (versioned.outcome.timedOut) {
    pushDiag(`${path} ${effTarget.versionArgs.join(' ')} 被执行方判超时（安装已确认，版本未知）`);
    pushStage('version', versionStartedAt, 'timeout', `${path} ${effTarget.versionArgs.join(' ')} 被执行方判超时`, '退到「安装已确认、版本未知」（路径仍可信）');
    const auth = observeAuthStatus(target.kind, { installed: true, existsFn: options.existsFn, env: options.env, homeDir: options.homeDir });
    pushStage('auth', now(), 'ok', null, null);
    return finish({ ...base, installed: true, status: 'timeout', version: null, path }, auth);
  }
  if (versioned.outcome.code !== 0) {
    // 版本命令非 0 退出不影响"装没装"：路径已确认存在，只是版本读不出来。
    // 与既有口径逐字节一致：非 0 退出仍尝试从输出解析版本（有的 CLI 版本走 stderr）。
    const reason = describeOutcome(`${path} ${effTarget.versionArgs.join(' ')} exit ${versioned.outcome.code}`, versioned.outcome);
    pushDiag(reason);
    pushStage('version', versionStartedAt, 'failed', reason, '退到「安装已确认、版本未知」（路径仍可信）');
    const failedVersion = parseVersion(versioned.outcome.stdout) ?? parseVersion(versioned.outcome.stderr);
    const auth = observeAuthStatus(target.kind, { installed: true, existsFn: options.existsFn, env: options.env, homeDir: options.homeDir });
    pushStage('auth', now(), 'ok', null, null);
    return finish({ ...base, installed: true, status: 'installed', version: failedVersion, path }, auth);
  }
  const version = parseVersion(versioned.outcome.stdout) ?? parseVersion(versioned.outcome.stderr);
  if (!version) {
    const reason = describeOutcome('版本输出无法解析', versioned.outcome);
    pushDiag(reason);
    pushStage('version', versionStartedAt, 'ok', reason, '版本文本不可解析 ⇒ 版本记 null（安装仍算已确认）');
  } else {
    pushStage('version', versionStartedAt, 'ok', null, null);
  }

  // —— 第三步：认证观测（只查存在性；绝不读内容）——
  const auth = observeAuthStatus(target.kind, { installed: true, existsFn: options.existsFn, env: options.env, homeDir: options.homeDir });
  pushStage('auth', now(), 'ok', null, null);
  return finish({ ...base, installed: true, status: 'installed', version, path }, auth);
}

/**
 * 探测单个 agent（既有入口，语义与返回形状零变更）。
 * 需要安装来源分类 / 诊断的调用方走 {@link detectAgentReadback}；
 * 需要完整记录（launchPath / 认证观测 / 逐阶段耗时）走 {@link detectAgentRecord}。
 */
export async function detectAgent(
  target: AgentDetectionTarget,
  options: DetectAgentOptions
): Promise<DetectedAgent> {
  return (await probeAgentRecord(target, options)).detection;
}

/**
 * 探测单个 agent 并取**完整读回**：实际 path、可判定的 installSource、version 与
 * 有界脱敏诊断（task_217_02_01 读侧合同）。
 *
 * @since task_1797400632662_18：读回形状**零变更**（仍是三字段）——
 *   补齐的 launchPath / 认证观测 / 逐阶段耗时在 {@link AgentProbeRecord} 上，
 *   由 {@link detectAgentRecord} 提供；既有消费面（Manifest 投影、gateway 接线）不受影响。
 *
 * @since task_1797894913622_12：**读回面仍是三字段（逐字节不变），新增「记录面」**：
 *   认证观测（auth）与逐阶段耗时 / 降级路径（stages）随 {@link AgentProbeRecord} 走
 *   {@link DetectAllAgentsOptions.onRecord} 进生产消费面（gateway 落盘 + Manifest 的 auth 观测化）；
 *   本函数与既有三字段调用方（manifest.ts 的 withProbeFacts）一个字都没改。
 */
export async function detectAgentReadback(
  target: AgentDetectionTarget,
  options: DetectAgentOptions
): Promise<AgentProbeReadback> {
  const record = await probeAgentRecord(target, options);
  return {
    detection: record.detection,
    installSource: record.installSource,
    diagnostics: record.diagnostics,
  };
}

/**
 * 探测单个 agent 并取**完整探测记录**（@since task_1797400632662_18）：
 * launchPath / installSource / version / auth（只记可观察面）/ 逐阶段耗时与降级路径。
 */
export async function detectAgentRecord(
  target: AgentDetectionTarget,
  options: DetectAgentOptions
): Promise<AgentProbeRecord> {
  return probeAgentRecord(target, options);
}

// ============================================================================
// 自定义 agent 注册的探测（@since v3.32，task_056）
// ============================================================================

/** 一条自定义注册（探测视角的最小形状；全量形状见 persistence/custom-agent-dao）。 */
export interface CustomDetectionTarget {
  /** 注册 id（拼 kind = `custom:<id>`）。 */
  readonly id: string;
  /** 显示名（注册表里的用户命名，进 DetectedAgent.label）。 */
  readonly name: string;
  /** 探测命令（白名单内串；exit 0 = 在装 —— 与内置的 which+version 两步不同，这是单步直跑）。 */
  readonly probeCmd: string;
}

/** 探测命令 → argv：白名单串按空白切分即忠实 token 化（无引号/反斜杠要还原，见 custom.ts 同一口径）。 */
function customProbeArgv(probeCmd: string): readonly string[] {
  return probeCmd.split(/\s+/).filter((token) => token.length > 0);
}

/** 一次受控探测的退出码 → 探测结论（与内置三态口径对齐，见文件头三态语义）。 */
function customOutcomeStatus(outcome: ExecOutcome): { installed: boolean; status: 'installed' | 'not-installed' | 'failed' } {
  if (outcome.code === 0) return { installed: true, status: 'installed' };
  // 127 = shell「命令不存在」的惯例退出码（node-exec 的 ENOENT 也归它）：这是「确定没装」。
  if (outcome.code === 127) return { installed: false, status: 'not-installed' };
  // 其它非 0：命令在但没跑成（坏旗标 / 凭证缺失 / 崩了）—— 探测失败，不算「确定没装」。
  return { installed: false, status: 'failed' };
}

/**
 * 探测单个自定义注册：直跑 probeCmd，exit 0 = 在装（task_056 规格）。
 * 与内置 detectAgent 的两步（which → version）不同：自定义注册**只有一条命令可探**，
 * 版本 / 路径一律 null（注册行不承诺这两样语义）；tier 恒 T1（能绑角色、能跑 transport）。
 * 白名单外的脏命令（库被手改）→ failed，不跑（fail closed，与 adapter 渲染同一口径）。
 */
export async function detectCustomAgent(
  target: CustomDetectionTarget,
  options: DetectAgentOptions
): Promise<DetectedAgent> {
  const base = {
    kind: buildCustomAgentKind(target.id),
    tier: 'T1' as const,
    label: target.name,
    version: null,
    path: null,
  } as const;
  if (!isAllowedCustomAgentCmd(target.probeCmd)) {
    return { ...base, installed: false, status: 'failed' };
  }
  const argv = customProbeArgv(target.probeCmd);
  const binary = argv[0];
  if (!binary) return { ...base, installed: false, status: 'failed' };

  const timeoutMs = options.timeoutMs ?? DEFAULT_DETECTION_TIMEOUT_MS;
  const guarded = await runGuarded(options.execFn, binary, argv.slice(1), timeoutMs);
  if (guarded.kind === 'timeout') return { ...base, installed: false, status: 'timeout' };
  if (guarded.kind === 'failed') return { ...base, installed: false, status: 'failed' };
  if (guarded.outcome.timedOut) return { ...base, installed: false, status: 'timeout' };
  return { ...base, ...customOutcomeStatus(guarded.outcome) };
}

/** 自定义注册整轮探测的选项（与 detectAllAgents 同一节奏：逐条回调、可取消）。 */
export interface DetectCustomAgentsOptions extends DetectAgentOptions {
  /** 待探测的注册行；通常由主进程从 custom_agents 表读出。 */
  readonly targets: readonly CustomDetectionTarget[];
  /** 逐条回调。 */
  readonly onResult?: (result: DetectedAgent) => void;
  /** 日志回调；缺省不打。 */
  readonly logger?: (line: string) => void;
  readonly signal?: AbortSignal;
}

/** 跑完一整轮自定义注册探测（顺序执行、逐条回调 —— 与 detectAllAgents 同一节奏与理由）。 */
export async function detectCustomAgents(options: DetectCustomAgentsOptions): Promise<DetectedAgent[]> {
  const logger = options.logger ?? ((): void => undefined);
  const results: DetectedAgent[] = [];
  for (const target of options.targets) {
    if (options.signal?.aborted) break;
    const result = await detectCustomAgent(target, options);
    results.push(result);
    options.onResult?.(result);
    logger(formatDetectionLog(result));
  }
  return results;
}

// ============================================================================
// 整轮探测
// ============================================================================

export interface DetectAllAgentsOptions extends DetectAgentOptions {
  /** 待探测名单；缺省 AGENT_DETECTION_TARGETS。 */
  readonly targets?: readonly AgentDetectionTarget[];
  /** 逐条回调：每探测完一项立刻调用（首启引导据此渐进展示）。 */
  readonly onResult?: (result: DetectedAgent) => void;
  /**
   * 逐条**读回**回调（@since task_217_03_01）：每探测完一项立刻调用，携带完整读回
   * （detection + 安装来源分类 + 有界脱敏诊断）。
   *
   * why 与 onResult **并存**而不是替换它：onResult 是既有消费面（写 WorldState.detectedAgents），
   *   读回只给需要「本机事实」（Adapter Manifest 投影）的调用方按需取用。
   *   既有调用方零改动 —— 这是兼容扩展，不是改契约。
   * why 逐条给而不等整轮结束：与本文件「不等全部结束就出结果」的既有纪律一致
   *   （Manifest 的本机事实字段随探测逐条落位，不搞批量回填）。
   */
  readonly onReadback?: (readback: AgentProbeReadback) => void;
  /**
   * 逐条**探测记录**回调（@since task_1797400632662_18）：每探测完一项立刻调用，
   * 携带完整记录（launchPath / 安装来源 / 版本 / 认证观测 / 逐阶段耗时与降级路径）。
   *
   * why 与 onReadback **并存**：onReadback 是既有消费面（Manifest 投影拿三字段读回），
   *   记录是**新事实面**（要落盘 / 要看板的那份）。既有调用方不传这个回调 ⇒ 零改动。
   *
   * @since task_1797894913622_12：**这个回调有了生产调用方** —— service 侧探测接线
   *   （stratix-gateway/service/agent-detection.ts）用它把 auth 观测与逐阶段耗时落盘，
   *   并把 auth 观测并进 Manifest（manifest.ts 的 withAuthObservation）。
   */
  readonly onRecord?: (record: AgentProbeRecord) => void;
  /** 日志回调；缺省打到 console.log（真机跑一次就能看到探测日志）。 */
  readonly logger?: (line: string) => void;
  /** 取消信号：置为 aborted 后不再开始下一项（当前正在跑的那条由它自己的超时兜底）。 */
  readonly signal?: AbortSignal;
}

/**
 * 跑完一整轮探测：**逐条**探测、**逐条**回调。
 * why 顺序执行而不是并发：13 个 agent 并发 spawn 会一次性拉起一堆外部进程（本机 CPU / IO 抖动），
 *   而探测本身不是性能关键路径；顺序跑最坏情况 13×10s，但结果是流式出来的，
 *   用户看到第一条的时间不受后面几项拖累。
 */
export async function detectAllAgents(options: DetectAllAgentsOptions): Promise<DetectedAgent[]> {
  const targets = options.targets ?? AGENT_DETECTION_TARGETS;
  const logger = options.logger ?? ((line: string): void => console.log(line));
  const results: DetectedAgent[] = [];

  for (const target of targets) {
    if (options.signal?.aborted) {
      logger(`[agent-detector] 已取消，跳过剩余 ${targets.length - results.length} 项`);
      break;
    }
    // 只探一次：记录是读回的**超集**（同一份事实，多四个字段），不许为两个回调各探一遍。
    const record = await probeAgentRecord(target, options);
    const readback: AgentProbeReadback = {
      detection: record.detection,
      installSource: record.installSource,
      diagnostics: record.diagnostics,
    };
    const result = readback.detection;
    results.push(result);
    // 先回调再记日志：回调方（写状态 → 广播）先于日志看到结果，顺序不纠结，但固定下来好排查。
    // 读回回调排在 onResult 之前：读回里带着本机事实（路径 / 安装来源 / 诊断），
    //   先到者（Manifest 投影）先于状态写入方看到同一份读回，避免两边看到的事实版本不一致。
    options.onReadback?.(readback);
    // 探测记录回调排最后：它是在同一份事实之上补齐的完整视图（落盘方据此写档）。
    // why 不合并进 onReadback：记录的形状是新的（多四个字段），既有回调方的类型不许被撑开。
    options.onRecord?.(record);
    options.onResult?.(result);
    logger(formatDetectionLog(result));
  }

  return results;
}

/**
 * 探测日志的一行（真机跑一次 dev 时看这个）。
 * 格式：`[agent-detector] claude-code (T1) ✓ 已安装 · 2.0.14 · /usr/local/bin/claude`
 */
export function formatDetectionLog(result: DetectedAgent): string {
  const head = `[agent-detector] ${result.kind} (${result.tier})`;
  switch (result.status) {
    case 'installed':
      return `${head} ✓ 已安装${result.version ? ` · ${result.version}` : ' · 版本未知'}${
        result.path ? ` · ${result.path}` : ''
      }`;
    case 'not-installed':
      return `${head} ✗ 未安装`;
    case 'timeout':
      return `${head} ⏱ 探测超时（安装状态未确认${result.path ? `，但已定位到 ${result.path}` : ''}）`;
    case 'failed':
      return `${head} ✗ 探测失败`;
    default:
      return head;
  }
}

/**
 * 把一条新结果并进当前快照（同 kind 覆盖，新 kind 追加）。
 * why 需要它：检测是**逐条**到达的，而状态里只留一份当前快照 ——
 *   合并规则必须只有一处（各调用方各写一份，覆盖/追加顺序迟早漂移）。
 */
export function mergeDetectedAgents(
  current: readonly DetectedAgent[],
  incoming: DetectedAgent
): DetectedAgent[] {
  const index = current.findIndex((agent) => agent.kind === incoming.kind);
  if (index === -1) return [...current, incoming];
  const next = current.slice();
  next[index] = incoming;
  return next;
}

/**
 * 自检：代码里的名单是否与契约词表一致（种类齐全、无重复、分层分布符合 AGENT-MATRIX.md）。
 * why 做成函数而不是只在单测里写一遍：Electron 主进程启动时可以打一行自检日志，
 * 名单被改坏（加了新种类却忘了加进 DETECTABLE_AGENT_KINDS）时当场可见。
 */
export function verifyAgentRoster(
  targets: readonly AgentDetectionTarget[] = AGENT_DETECTION_TARGETS
): { readonly ok: boolean; readonly problems: readonly string[] } {
  const problems: string[] = [];
  const kinds = new Set<string>();
  const binaries = new Set<string>();
  for (const target of targets) {
    if (kinds.has(target.kind)) problems.push(`kind 重复：${target.kind}`);
    if (binaries.has(target.binary)) problems.push(`binary 重复：${target.binary}`);
    kinds.add(target.kind);
    binaries.add(target.binary);
    if (!(DETECTABLE_AGENT_KINDS as readonly string[]).includes(target.kind)) {
      problems.push(`kind 不在契约词表内：${target.kind}`);
    }
  }
  for (const kind of DETECTABLE_AGENT_KINDS) {
    if (!kinds.has(kind)) problems.push(`名单缺少 kind：${kind}`);
  }
  return { ok: problems.length === 0, problems };
}
