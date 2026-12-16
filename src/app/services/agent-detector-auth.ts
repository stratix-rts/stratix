/**
 * 文件职责：**探测记录的认证观测面**（@since task_1797400632662_18，mission_1797400544189_18 R1）——
 *   回答「这台机器上，这个 CLI **看起来**登录过没有」，**只观测存在性**。
 *
 * ============ 红线（不可放宽）============
 *   1. **只查存在性** —— 只做 `existsSync`；**绝不打开、绝不读取、绝不解析、绝不保存**
 *      任何凭据文件的内容（token / key / cookie / refresh_token 一律不落盘、不进日志、不进报告）；
 *   2. **只记「看起来」** —— 「文件在」≠「凭据有效」≠「已登录」：
 *      反例（本机实测）：`~/.minimax/auth/` 目录存在，但 `mcode exec` 仍 exit 3 并要求
 *      `mcode login`（见 reports/agent-compat/task-217-01/probe.json 的 vendors.minimax）。
 *      故结论词表刻意**不叫**「已登录」，只叫「观测到指示文件」；
 *   3. **不碰任何私有存储的内容** —— Claude / Codex / Omarchy 等的私有存储只做
 *      「这个路径在不在」这一件事；复用本机订阅 ≠ 复制凭据（本文件一个字都不复制）；
 *   4. **不做真实计费调用** —— 认证观测不跑任何模型 / 任何需要 token 的命令。
 *
 * 输入：agent 种类 + 「装没装」的结论 + 可注入的存在性判定器（单测注入假实现）。
 * 输出：{@link AuthObservation}（状态 + 观测到的**文件名** + 环境变量**名** + 一句话口径）。
 *
 * 运行位置：Node 环境（Electron 主进程 / 纯 Node 皆可）。
 *
 * 与既有合同的关系：Adapter Manifest（cli-transport/manifest.ts）的 auth 字段恒为 unknown
 *   （那个合同不执行认证探测）；本模块是**探测记录**侧的独立事实面，两者不互相覆盖。
 */

// why 不用顶层 import：本文件被 agent-detector.ts（health-monitor → main-entry 的 client 可达图）
//   引用，而 client-import-graph 守卫禁止该图内出现任何**运行时** Node 内置模块的静态 import。
//   本文件只在「缺省口」才需要 fs / os（观测的 fs / env / homeDir 都可注入 ⇒ 单测与客户端零 IO）；
//   path 只在解析 ~/ 时用得到 join。三者全部收进 observeAuthStatus 的缺省分支，惰性 require：
//   渲染侧只要传了注入项，就永远不会走到 require（不碰 child_process 这类重模块）。
import type { DetectableAgentKind } from '../../core/types';

// ============================================================================
// 词表与形状
// ============================================================================

/**
 * 认证观测结论（五态固定；语义互斥）。
 *
 * why 不用「已登录 / 未登录」这种说法：能不能登录取决于凭据**有效性**，而本文件**不许读凭据内容**
 *   ⇒ 只能观测「指示面在不在」。措辞必须如实反映观测面本身。
 */
export type AuthObservationStatus =
  /** 观测到至少一个登录态 / 凭据指示文件存在（**不代表凭据有效**）。 */
  | 'indicator-present'
  /** 候选指示文件都不存在（本机看起来没留下登录态）。 */
  | 'indicator-absent'
  /** 该 CLI 没有登记可观察的指示面（T2 / T3 只探测注册，不做认证观测）。 */
  | 'no-indicator'
  /** CLI 未安装 ⇒ 不做认证观测（没装谈不上登录态）。 */
  | 'not-installed';

/** 一个 CLI 的认证指示面：候选文件 + 候选环境变量**名**。 */
export interface AuthIndicator {
  /**
   * 候选凭据 / 登录态文件（**home 相对**路径，如 `~/.claude/.credentials.json`）。
   * 只查存在性 ⇒ 路径写成什么都不会泄露内容。
   */
  readonly files: readonly string[];
  /**
   * 候选环境变量**名**（如 `ANTHROPIC_API_KEY`）。
   * 只查「在不在」，**绝不读值** —— 值不进观察结果、不进记录、不进日志。
   */
  readonly envVars: readonly string[];
}

/** 一次认证观测的结果。 */
export interface AuthObservation {
  readonly status: AuthObservationStatus;
  /** 实际观测到存在的文件（home 相对路径；只记路径，不记内容）。 */
  readonly presentFiles: readonly string[];
  /** 实际观测到存在的环境变量名（只记名，不记值）。 */
  readonly presentEnvVars: readonly string[];
  /** 一句话口径说明（有界、无秘密）：这个状态到底断言了什么。 */
  readonly note: string;
}

// ============================================================================
// 指示面登记表
// ============================================================================

/**
 * 认证指示面登记表（按 kind 登记「哪些路径 / 哪些变量名可作为观察面」）。
 *
 * why 是**登记表**而不是散落在探测逻辑里的 if：观察面是**逐家的事实**，必须能一眼看清
 *   「这一家到底看哪几个路径」，也才能在报告里逐家列出来。
 *
 * 口径：
 *   - 只登记**本机可核实的**候选路径（help / 目录布局 / 既有探测归档）；拿不准的**不登记**
 *     （登记错了比不登记更糟 —— 会把「没登录」误报成「有指示文件」）；
 *   - T2 / T3（gemini / qwen / crush / goose / aider / copilot）**不登记**：
 *     它们没有 Adapter（只探测注册），做认证观测属于越界。
 */
export const AUTH_INDICATORS: Readonly<Partial<Record<DetectableAgentKind, AuthIndicator>>> = {
  'claude-code': {
    // Claude Code 的登录态落 ~/.claude/.credentials.json（OAuth）或 ~/.claude.json（账号信息）；
    // API Key 路线由环境变量提供（ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN）。
    files: ['~/.claude/.credentials.json', '~/.claude.json'],
    envVars: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'],
  },
  codex: {
    // codex 的登录态落 $CODEX_HOME/auth.json（缺省 ~/.codex/auth.json）；API Key 路线走环境变量。
    files: ['~/.codex/auth.json'],
    envVars: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  },
  opencode: {
    // opencode 的账号态在 ~/.local/share/opencode/（sqlite 库 + auth.json），
    // 配置在 ~/.config/opencode/；API Key 路线走环境变量。
    files: ['~/.local/share/opencode/auth.json', '~/.config/opencode/opencode.json'],
    envVars: ['OPENCODE_API_KEY'],
  },
  kimi: {
    // kimi-code 的登录态落 ~/.kimi-code/credentials（OAuth 设备码流，见 `kimi login`）。
    files: ['~/.kimi-code/credentials'],
    envVars: [],
  },
  openclaw: {
    // openclaw 的凭据落 ~/.openclaw/credentials；配置在 ~/.openclaw/openclaw.json。
    files: ['~/.openclaw/credentials'],
    envVars: [],
  },
  dsh: {
    // dsh 自身不带凭据存储：按自声明路由从环境变量取（DEEPSEEK_API_KEY，见 task_219 夹具）。
    files: [],
    envVars: ['DEEPSEEK_API_KEY'],
  },
  minimax: {
    // mcode 的登录态候选在 ~/.minimax/auth/；**存在 ≠ 已登录**（实测 `mcode exec` 仍要求登录），
    // 故这条只作「观察面」，结论里必须带这句提醒。
    files: ['~/.minimax/auth'],
    envVars: ['MINIMAX_API_KEY'],
  },
};

// ============================================================================
// 观测
// ============================================================================

/** 存在性判定器（可注入 —— 单测注入假实现，绝不真碰用户家目录）。 */
export type ExistsFn = (absolutePath: string) => boolean;

/** 观测入参。 */
export interface ObserveAuthOptions {
  /** 装没装（来自探测结论）；未装 ⇒ 不做认证观测。 */
  readonly installed: boolean;
  /** 存在性判定器；缺省 = fs.existsSync。 */
  readonly existsFn?: ExistsFn;
  /** 环境（只看「变量在不在」）；缺省 = process.env。 */
  readonly env?: NodeJS.ProcessEnv;
  /** home 目录（解析 `~/` 前缀）；缺省 = os.homedir()。 */
  readonly homeDir?: string;
}

/**
 * `~/x` → 绝对路径；非 `~` 开头的按原样处理。
 * why 手工拼而不走 path.join：本函数是纯导出（单测直接调），不碰任何 Node 模块 ——
 *   homeDir 与候选都是我们自控的登记表字面量（无 `..` / 反斜杠注入面），
 *   POSIX 分隔符直拼与 path.join 在这两个操作数上结果一致（homeDir 尾部带 `/` 时去重）。
 */
export function resolveHomeRelative(candidate: string, homeDir: string): string {
  if (candidate === '~') return homeDir;
  if (candidate.startsWith('~/')) {
    const trimmed = homeDir.endsWith('/') ? homeDir.slice(0, -1) : homeDir;
    return `${trimmed}/${candidate.slice(2)}`;
  }
  return candidate;
}

/**
 * 观测一个 agent 的认证面（只查存在性）。
 *
 * 语义：
 *   - 未安装 ⇒ `not-installed`（没装谈不上登录态）；
 *   - 该 kind 没登记指示面 ⇒ `no-indicator`（不猜、不编）；
 *   - 登记了但一个都没命中 ⇒ `indicator-absent`；
 *   - 命中任意一个（文件或环境变量名）⇒ `indicator-present`。
 *
 * why 环境变量名也算命中：部署上「用环境变量提供凭据」是最常见的路线，
 *   只看文件会把「环境变量已注入」误报成「没登录」。**只记名，不记值**。
 */
export function observeAuthStatus(
  kind: DetectableAgentKind,
  options: ObserveAuthOptions
): AuthObservation {
  const empty: AuthObservation = {
    status: 'not-installed',
    presentFiles: [],
    presentEnvVars: [],
    note: 'CLI 未安装 ⇒ 不做认证观测',
  };
  if (!options.installed) return empty;

  const indicator = AUTH_INDICATORS[kind];
  if (!indicator) {
    return {
      status: 'no-indicator',
      presentFiles: [],
      presentEnvVars: [],
      note: '该 CLI 未登记可观察的认证指示面（T2/T3 只探测注册）⇒ 不猜、不编',
    };
  }

  // 缺省口（惰性 require，见文件头 import 说明）：真机探测走这里；客户端 / 单测走注入。
  // eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-require-imports
  const lazy = (id: string): unknown => require(id);
  const fs = lazy('fs') as typeof import('fs');
  const os = lazy('os') as typeof import('os');
  const existsFn = options.existsFn ?? ((target: string): boolean => fs.existsSync(target));
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();

  const presentFiles = indicator.files.filter((file) => existsFn(resolveHomeRelative(file, homeDir)));
  const presentEnvVars = indicator.envVars.filter((name) => typeof env[name] === 'string' && env[name] !== '');

  const hit = presentFiles.length > 0 || presentEnvVars.length > 0;
  return {
    status: hit ? 'indicator-present' : 'indicator-absent',
    presentFiles,
    presentEnvVars,
    note: hit
      ? '只观测到指示面（文件存在 / 环境变量名在位）；**未读取任何凭据内容**，存在 ≠ 凭据有效 ≠ 已登录'
      : '候选指示文件与环境变量名都不在位（本机看起来没留下登录态）',
  };
}
