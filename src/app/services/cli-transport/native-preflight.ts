/**
 * 文件职责：**worker 通道 native 依赖（原生模块）可加载性预检**
 *   （@since task_1797326082335_28 / mission_1797324320647_30）。
 *
 * ============ 为什么需要这一层（真机事故链）============
 * 2026-12-15，mission_1797324320647_30 的 R1/R2 两连败（留证 task_1797323982312_14 与
 *   task_1797324398876_20）：mcode 实跑的是
 *   `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec …`
 *   ；npx 缓存 `~/.npm/_npx/<hash>/node_modules/better-sqlite3/build/Release/better_sqlite3.node`
 *   最初是**编于 node24（NODE_MODULE_VERSION 137）**的产物
 *   ⇒ 派单启动 7 秒即 failed exit=4，报错是一堆 ABI 技术细节、**不指向修复动作**。
 * 【task_1797679788322_16 双口径定案】「CLI 侧跑的 node 是 26.14.0」这个旧说法**只对了一条腿**：
 *   同一条命令里活着**两颗** node —— npx 腿走 mise exec 层解析（node@26.14.0，ABI 147），
 *   而 mcode bin 腿是 `#!/usr/bin/env node` shebang，沿 spawn env 的 PATH 逐目录扫描
 *   （本机 PATH 第 8 位是 ~/.openclaw/tools/node-v24.22.1/bin，远早于第 17 位的
 *   mise node@26.14.0）⇒ 解析到 openclaw 的 node-v24.22.1（ABI 137）。
 *   NODE_OPTIONS=--require hook 实测：生产形态全链 npx 腿 v24.22.1/137、
 *   `mise exec node@26.14.0 -- node` 直跑腿 v26.14.0/147、`mise exec -- npm` 147（exec 层解析）
 *   ⇒ 同一份 better_sqlite3.node 永远只能满足其中一条腿：只探一条腿的探针必然假放行
 *   （另一条腿加载即 147 崩）；rebuild 指引只按探针腿写 ABI ⇒ 指向错误 ABI。
 *   R1/R2「重编了还崩 / 拦了方向不对」由此定案。
 * 产品缺口：派发**前**没有这道预检 ⇒ 每次都要人肉考古（且第一轮修复还探错了 node）。
 *
 * ============ 本模块干三件事（各一件，不越界）============
 *   1. **解析这次 spawn 真实 exec 路径上会用的那颗 node**（与生产链**同一套解析函数** ——
 *      `#!/usr/bin/env node` 的 PATH 扫描口径；**绝不用 shell 默认 node** —— 探错 node 等于没探）；
 *   2. **解析这次 spawn 实际用的包根**（npx 缓存目录；或**能证明**的 node_modules 包目录）；
 *   3. **可加载性探测**：用**真实 exec 路径那颗** node 去 `require()` 包根里的原生模块（.node）
 *      ⇒ ABI 判定只认**实跑那颗** node（不认探测侧的另一个）；确证失配 ⇒ blocked，
 *      指引按**那一颗的 ABI 与 rebuild 口径**给。
 *
 * ============ 探测面一致性（@since task_1797770011520_7 · mission_1797749809583_5）============
 *   v1（task_1797679788322_16）把「同一条命令里活着两颗 node」按**多腿覆盖**解决：探针逐腿探、
 *   任一腿失配 ⇒ 拦。**残留债**：探针的腿是**它自己解析出来的**，而生产链真正加载原生模块的是
 *   **CLI 进程** —— 那颗 node 由 **CLI 进程看到的 PATH** 决定（mise 会**改写**子进程 PATH ⇒
 *   spawn env 的 PATH ≠ CLI 进程看到的 PATH；真机实证见 reports/ops/preflight-probe-vs-exec-node.md §二
 *   与 reports/ops/minimax-node-legs-unified.md §三）⇒ 探针可能探的是**另一颗** node
 *   ⇒ **探测绿、实跑崩**。
 *   ⇒ 本版口径（四条）：
 *     ① **同源**：真实 exec  leg = 用**生产链同一套解析函数**（resolveExecutableInPath）扫
 *        **CLI 进程看到的 PATH** 得来的那颗 node（mise 调用 ⇒ 跑一次同款 mise 腿观测它的
 *        process.env.PATH = 内层 PATH；非 mise ⇒ 就是 spawn env 的 PATH）；
 *     ② **ABI 判定只认真实 exec 路径**：判定只由那一颗 node 的加载结果给出（探测侧的 /
 *        钉版侧的另一个**不算数**）；
 *     ③ **fail-loud**：真实 exec 腿与链路上其它腿（mise 钉版腿 / spawn env PATH 腿）
 *        **不是同一颗 node**（实测版本或 ABI 不同）⇒ blocked，文案给全「两边各是什么、
 *        差在哪、怎么对齐」；
 *     ④ **报告**：探测结论带 node 对照报告（**双方路径与版本**）⇒ 调用方可见。
 *
 * ============ 跑腿 env 必须同源（@since task_1797821517227_1 · 12-21 真机复发）============
 *   2026-12-21 03:4x 实证（task_1797792104028_4，native-preflight blocked）：上面这套
 *   判定**本身没坏**，坏在**观测腿跑错了环境** —— `defaultNodeRunner` 的 spawnSync
 *   **没有传 env** ⇒ mise 观测腿继承的是 **gateway 进程自己的 env**（它的 PATH 没有
 *   adapter 在 spawn env 里垫的钉版 node 目录，也没有 MISE_ACTIVATE_AGGRESSIVE=1）⇒
 *   mise 按 gateway env 改写出的「内层 PATH」**不是** CLI 进程将要看到的那份 ⇒
 *   「真实 exec 腿」从这份假内层 PATH 里解析 ⇒ 探测面又一次与实跑面分叉（同一老病灶
 *   换了个渗漏点复发）。修法：**探测脚本的每一次跑腿都必须带上这次 spawn 的最终 env**
 *   （`NativeNodeRunInput.env`，必填）—— 观测腿带它才能观测出真的内层 PATH；加载腿带它
 *   才能探「CLI 进程同款环境」下的加载结果。这是腿同源的最后一环：判定同源（③④）
 *   + 解析同源（①）+ **跑腿 env 同源（本段）**。
 *
 * ============ 三态口径（与 mise-tracked-configs.ts 同一套说法）============
 *   - `ok`：没有原生模块可探，或探了但都加载得了 ⇒ **零注入、零告警**（行为与今天逐字一致）；
 *   - `blocked`：**确证** ABI 失配 ⇒ spawn 前快速失败，reason 是可行动指引
 *     （确切 rebuild 命令 + 目标 node 版本 + 两个 ABI 数字）；
 *   - `unknown`：**探测器自身**出错（找不到包根 / 判不准 runner node / 探测进程崩了）
 *     ⇒ fail-open 放行 + **一行** warning（「未知池放行、不猜不拦」口径）。
 *   why 区分 `blocked` 与 `unknown`：只有**确证**失配才拦（拦错 = 误伤可用通道）；
 *     探测基础设施出错不该连坐（那是「查不到」不是「坏了」）。
 *
 * ============ 探测对象为什么只取「build/Release|build/Debug|vendor」============
 * 本机 npx 缓存实测（2026-12-15）：
 *   - `@minimax-ai/code@0.8.3` 的缓存树里共 13 个 `.node`，其中**生效**的那份是
 *     `node_modules/better-sqlite3/build/Release/better_sqlite3.node`（node-gyp / prebuild-install
 *     的产物落点，也是事故里炸的那一个）；
 *   - 其余 12 个是 **darwin / win32 的预编译变体**与 **napi 产物**（napi 是 ABI 稳定的 ⇒ 永不失配）；
 *   - `@deepseek-ai/dsh` 的缓存树里 27 个 `.node`，**没有一个**在 `build/Release` 下。
 * ⇒ 「扫全部 .node」会把**别的平台/别的 ABI 的变体**也算进来 ⇒ 一装就误伤；
 *   只取 `build/Release` / `build/Debug` / `vendor` 这三类**单 ABI 产物**（= 该安装树里生效的那份）
 *   才是「装出来的那份能不能被 runner 加载」的真判据。开销：按包目录剪枝遍历（只进 build/vendor），
 *   命中 0 个候选时**不 spawn 任何进程**。
 *
 * 边界：
 *   - 不 spawn CLI、不改任务状态机、**不改失败码归类**（失败码仍由 runtime 决定）；
 *   - 探测器**只读**：只读目录 + 只 load 原生模块（不写任何文件、不建工作区）；
 *   - 探测器以**依赖注入**进 spawn-env 的预检链（生产装配在 runtime 调用处，见 runtime.ts）。
 *
 * @since task_1797326082335_28
 *   （task_1797679788322_16：双口径定案 + 多腿覆盖 + 逐腿 rebuild 指引）
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { SESSION_RATE_LIMIT_EVIDENCE_REASON_MARKER } from '../../../core/session/types';

/** 一次 spawn 实际要执行的命令行（binary + argv；**不经 shell**）。 */
export interface NativePreflightCommand {
  /** 可执行名（= adapter.binary）。 */
  readonly binary: string;
  /** 参数（= adapter.buildArgs 的产物）。 */
  readonly args: readonly string[];
}

/** 探测入参。 */
export interface NativePreflightProbeInput {
  /** 这次 spawn 实际要执行的命令行。 */
  readonly command: NativePreflightCommand;
  /** **子进程视角**的 env（PATH 等）—— 探「这条命令实际会用哪个 node」。 */
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * 探测结论（三态；口径见文件头）。
 *
 * why `unknown` 单独一态而不是并进 `ok`：调用方要**留一行 warning**（「没探成」），
 *   而 `ok` 是「探了，没问题」—— 两者的可观测性不同。
 */
export type NativePreflightProbeResult =
  /** 没有可探的原生模块 / 探了都加载得了 ⇒ 零注入、零告警。 */
  | { readonly kind: 'ok'; readonly reason: string; readonly report?: string }
  /** 确证 ABI 失配 ⇒ spawn 前快速失败（reason = 可行动指引）。 */
  | { readonly kind: 'blocked'; readonly reason: string; readonly report?: string }
  /** 探测器自身出错 ⇒ fail-open 放行 + 一行 warning。 */
  | { readonly kind: 'unknown'; readonly reason: string; readonly report?: string };

/** 探测器端口（依赖注入；生产实现见 {@link createNativePreflightProbe}）。 */
export type NativePreflightProbe = (input: NativePreflightProbeInput) => NativePreflightProbeResult;

/** runner node 运行时（**这次 spawn 实际会用的那个 node**）。 */
export type NativeNodeRuntime =
  /** mise 钉版（`mise exec node@<ver> -- …`）—— 版本与 cwd 无关 ⇒ 判得准。 */
  | { readonly kind: 'mise'; readonly version: string; readonly miseBinary: string }
  /** 子进程 PATH 上的 node（dsh 通道把 mise global node 顶到 PATH 前面即走这条）。 */
  | { readonly kind: 'path'; readonly binary: string };

/** 跑一次 node 探测的入参。 */
export interface NativeNodeRunInput {
  /** 用哪个 node 跑（**必须是 runner 实际会用的那个**）。 */
  readonly runtime: NativeNodeRuntime;
  /**
   * **这次探测所属 spawn 的最终 env**（必填；@since task_1797821517227_1）。
   *
   * why 必填且必须给：mise 观测腿要靠它才能观测出 **CLI 进程将要看到的那份内层 PATH**
   *   （mise 按 env 改写 PATH —— 给错 env ⇒ 观测出另一份内层 PATH ⇒ exec 腿解析错 node，
   *   12-21 真机复发实证见文件头「跑腿 env 必须同源」段）；加载腿要靠它才能在
   *   「CLI 进程同款环境」下探加载结果。**缺省继承 gateway 进程 env 是被禁止的形态**。
   */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 要探的原生模块文件（`.node`）。 */
  readonly files: readonly string[];
}

/** 跑一次 node 探测的出参。 */
export interface NativeNodeRunOutput {
  readonly stdout: string;
  readonly stderr: string;
  /** 退出码（null = 被信号杀掉）。 */
  readonly status: number | null;
  /** 进程层错误（spawn 失败 / 超时）。 */
  readonly error?: string | undefined;
}

/** 跑 node 的口（依赖注入；单测注入假实现 ⇒ 不依赖真机 npx 缓存与真 node）。 */
export type NativeNodeRunner = (input: NativeNodeRunInput) => NativeNodeRunOutput;

// ============================================================================
// node 腿的身份与同源判据（@since task_1797770011520_7 · mission_1797749809583_5）
// ============================================================================

/**
 * 一颗 node 的身份（**路径 + 实测版本/ABI**）。
 *
 * why 路径与版本都要：mise 的 shim 与它背后的真二进制是**两条路径**但**同一颗 node**
 *   （shim exec 的就是它）⇒ 只比路径会把「同一颗」误判成「两颗」⇒ 误拦可用通道；
 *   而 NODE_MODULE_VERSION 是编译期常量 ⇒ 版本/ABI 不同 ⇒ 同一份 .node 不可能同时满足
 *   ⇒ 那就是运行链漂移（见 reports/ops/preflight-probe-vs-exec-node.md §七）。
 */
export interface NativeNodeIdentity {
  /** node 二进制的绝对路径（探针没给 ⇒ 空串）。 */
  readonly binary: string;
  /** 实测 process.version（探针没给 ⇒ 空串）。 */
  readonly version: string;
  /** 实测 process.versions.modules（探针没给 ⇒ 空串）。 */
  readonly abi: string;
}

/**
 * 有没有证据说这两颗 node **不是同一颗**（同源判据）。
 *
 * 口径：**两边都实测到版本**才下判断 —— 版本不同 ⇒ 不是同一颗；版本同但 ABI 不同 ⇒ 也不是；
 *   有一边测不到 ⇒ **判不准 ⇒ 不据此拦**（「探不了 ≠ 坏了」，与三态口径同源）。
 * why 不拿路径当判据：shim 与它背后的真二进制路径不同却是同一颗 node（见上）。
 */
export function hasNodeLegDrift(a: NativeNodeIdentity, b: NativeNodeIdentity): boolean {
  if (a.version.length === 0 || b.version.length === 0) return false;
  if (a.version !== b.version) return true;
  if (a.abi.length > 0 && b.abi.length > 0 && a.abi !== b.abi) return true;
  return false;
}

/** 生产探测器的依赖面。 */
export interface NativePreflightProbeDeps {
  /** 跑 node 的口（缺省 = 真实 spawnSync）。 */
  readonly runNode?: NativeNodeRunner;
  /** 主目录覆盖（测试用；缺省取 env.HOME ?? os.homedir()）。 */
  readonly homeDir?: string;
  /** npm 缓存目录覆盖（测试用；缺省取 env.npm_config_cache ?? <home>/.npm）。 */
  readonly npmCacheDir?: string;
}

/** 预检里最多看多少个原生模块候选（perf：探测不许无界）。 */
export const MAX_NATIVE_CANDIDATES = 32;

/** 预检里最多扫多少个包目录（perf：npx 缓存的 node_modules 可能很大）。 */
export const MAX_NATIVE_PACKAGE_DIRS = 500;

/** 单次 node 探测的超时（ms）—— 有界，绝不让预检把派单卡死。 */
export const NATIVE_PROBE_TIMEOUT_MS = 5000;

/** 探测结果缓存的条目上限（perf：缓存不许无界增长）。 */
export const MAX_NATIVE_PROBE_CACHE = 64;

/** 留证前缀（必须与 core 的留证前缀逐字相同 —— core 据此放行 2000 档而非 200 档）。 */
const EVIDENCE_MARKER = SESSION_RATE_LIMIT_EVIDENCE_REASON_MARKER;

/** 探测脚本的输出分隔标记（stdout 里可能出现别的噪声 ⇒ 用标记定位 JSON）。 */
const PROBE_MARKER = 'STRATIX_NATIVE_PROBE_JSON:';

/** node 侧的探测脚本（常量；文件路径走 argv ⇒ 不做字符串拼接，无注入面）。 */
const PROBE_SCRIPT = [
  'const files = process.argv.slice(1);',
  'const results = [];',
  'for (const file of files) {',
  '  try { require(file); results.push({ file: file, ok: true }); }',
  '  catch (err) { results.push({ file: file, ok: false, message: String((err && err.message) || err) }); }',
  '}',
  'process.stdout.write(',
  '  "STRATIX_NATIVE_PROBE_JSON:" +',
  '  JSON.stringify({',
  '    version: process.version,',
  '    abi: process.versions.modules,',
  '    execPath: process.execPath,',
  '    path: process.env.PATH,',
  '    results: results',
  '  })',
  ');',
].join('\n');

/** 单个文件的探测结论（脚本产出）。 */
interface ProbeFileResult {
  readonly file: string;
  readonly ok: boolean;
  readonly message?: string;
}

/** 脚本整体产出。 */
interface ProbePayload {
  readonly version?: string;
  readonly abi?: string;
  /** 该腿进程自己的 node 二进制路径（process.execPath）。 */
  readonly execPath?: string;
  /** 该腿进程看到的 PATH（mise 腿 = **内层 PATH**；路径腿 = spawn env 的 PATH）。 */
  readonly path?: string;
  readonly results?: readonly ProbeFileResult[];
}

/** 原生模块所在目录名（node-gyp / prebuild-install 的产物落点 = 该安装树里生效的那份）。 */
const NATIVE_ARTIFACT_DIRS = ['build', 'vendor'] as const;

/** node-gyp 的产物子目录（Release / Debug）。 */
const NATIVE_BUILD_FLAVORS = ['Release', 'Debug'] as const;

/** ABI 失配的判据（node 的原文措辞 + 两个 ABI 数字）。 */
const ABI_MISMATCH_PHRASE = 'was compiled against a different Node.js version';
const ABI_NUMBER_PATTERN = /NODE_MODULE_VERSION\s+(\d+)/g;

// ============================================================================
// 命令行考据：npx 调用 / mise 钉版 / 包根
// ============================================================================

/** npx（或 npm exec）调用在 argv 里的形态。 */
interface RunnerInvocation {
  /** 调用起点下标（argv[0] 是 'npx' 时为 0）。 */
  readonly start: number;
}

/**
 * 找出命令行里的 npx 调用（argv[0] 是 binary）。
 *
 * why 要认「mise 前缀」：minimax 的命令行是 `mise exec node@X -- npx -y -p <pkg> mcode …`
 *   —— npx 在 mise 的 `--` 之后；只认 argv[0] 会漏掉整条通道。
 * why 遇到第一个非旗标 token 就停：prompt 本身可能含 "npx" 这个词 ⇒ 不许在正文里找 npx。
 */
export function findNpxInvocation(argv: readonly string[]): RunnerInvocation | null {
  const first = argv[0];
  let index = 0;
  if (first === 'mise' || first === 'mise.exe') {
    const separator = argv.indexOf('--');
    if (separator < 0) return null;
    index = separator + 1;
    const token = argv[index];
    if (token === 'npm' || token === 'npm.cmd') {
      if (argv[index + 1] !== 'exec') return null;
      return { start: index + 1 };
    }
  } else if (first === 'npm' || first === 'npm.cmd') {
    if (argv[1] !== 'exec') return null;
    return { start: 1 };
  }
  const token = argv[index];
  if (token === 'npx' || token === 'npx.cmd') return { start: index };
  return null;
}

/**
 * 解析 npx 调用里的包规格。
 *
 * 口径（对齐 npx 自己的 CLI 面）：
 *   - `-p <spec>` / `--package <spec>` / `--package=<spec>` ⇒ 包规格；
 *   - 没有 `-p` 时，**第一个位置参数**是包规格（`npx -y @deepseek-ai/dsh …`）；
 *   - 有 `-p` 时，第一个位置参数是**要跑的 bin 名**（`npx -y -p <pkg> mcode …`）⇒ 不当包规格。
 */
export function parseNpxPackageSpecs(
  argv: readonly string[],
  start: number
): { readonly specs: readonly string[]; readonly packageArg: string | null } {
  const specs: string[] = [];
  let packageArg: string | null = null;
  for (let i = start + 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') break;
    if (token === '-p' || token === '--package') {
      const next = argv[i + 1];
      if (typeof next === 'string' && next.length > 0) {
        specs.push(next);
        i += 1;
      }
      continue;
    }
    if (token.startsWith('--package=')) {
      const spec = token.slice('--package='.length);
      if (spec.length > 0) specs.push(spec);
      continue;
    }
    if (token.startsWith('-p=')) {
      const spec = token.slice('-p='.length);
      if (spec.length > 0) specs.push(spec);
      continue;
    }
    if (token.startsWith('-')) continue;
    if (specs.length === 0) packageArg = token;
    break;
  }
  return { specs, packageArg };
}

/** 请求的包规格（`-p` 优先；否则第一个位置参数）。 */
export function resolveRequestedPackageSpec(argv: readonly string[]): string | null {
  const invocation = findNpxInvocation(argv);
  if (invocation === null) return null;
  const { specs, packageArg } = parseNpxPackageSpecs(argv, invocation.start);
  const requested = specs[0] ?? packageArg;
  return typeof requested === 'string' && requested.length > 0 ? requested : null;
}

/** 包名（`@scope/pkg@1.2.3` ⇒ `@scope/pkg`；`pkg@1.2.3` ⇒ `pkg`）。 */
export function packageNameOf(spec: string): string {
  const at = spec.lastIndexOf('@');
  if (at > 0) return spec.slice(0, at);
  return spec;
}

/** 版本号（`@scope/pkg@1.2.3` ⇒ `1.2.3`；无版本 ⇒ null）。 */
export function packageVersionOf(spec: string): string | null {
  const at = spec.lastIndexOf('@');
  if (at <= 0) return null;
  const version = spec.slice(at + 1);
  return version.length > 0 ? version : null;
}

/** npx 缓存里的一条记录。 */
interface NpxCacheEntry {
  readonly dir: string;
  readonly packages: readonly string[];
}

/** 读 npx 缓存目录（`<npm cache>/_npx/<hash>`，每个目录一份 package.json）。 */
export function readNpxCacheEntries(npmCacheDir: string): NpxCacheEntry[] {
  const npxRoot = path.join(npmCacheDir, '_npx');
  let names: string[];
  try {
    names = fs.readdirSync(npxRoot);
  } catch {
    return [];
  }
  const entries: NpxCacheEntry[] = [];
  for (const name of names.slice(0, MAX_NATIVE_PACKAGE_DIRS)) {
    const dir = path.join(npxRoot, name);
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')) as {
        readonly _npx?: { readonly packages?: unknown };
        readonly dependencies?: Readonly<Record<string, unknown>>;
      };
      const fromNpx = Array.isArray(parsed._npx?.packages)
        ? parsed._npx.packages.filter((value): value is string => typeof value === 'string')
        : [];
      const fromDeps = Object.keys(parsed.dependencies ?? {});
      entries.push({ dir, packages: fromNpx.length > 0 ? fromNpx : fromDeps });
    } catch {
      /* 读不到就当这条记录不存在（不猜） */
    }
  }
  return entries;
}

/**
 * 找出请求包规格对应的 npx 缓存目录。
 *
 * 口径：先按 **规格逐字** 匹配（npm 在 `package.json._npx.packages` 里记的就是当初请求的规格）；
 *   逐字匹配不到才退到「按包名」（老缓存 / 规格写法不同）；
 *   **匹配到多个 ⇒ 不猜**（返回空 ⇒ 调用方按 unknown 放行）。
 *
 * why 多个就不猜：npx 用哪个缓存目录由它自己的 hash 决定 ⇒ 同规格的两个目录里
 *   哪一个是「这次要用的」我们判不出来 ⇒ 拿任一个去判都可能误伤（拦下一次本该成功的派单）。
 */
export function matchNpxCacheDirs(
  entries: readonly NpxCacheEntry[],
  requestedSpec: string
): readonly string[] {
  const exact = entries.filter((entry) => entry.packages.includes(requestedSpec));
  if (exact.length === 1) return [exact[0].dir];
  if (exact.length > 1) return [];
  const name = packageNameOf(requestedSpec);
  const byName = entries.filter((entry) =>
    entry.packages.some((spec) => packageNameOf(spec) === name)
  );
  if (byName.length === 1) return [byName[0].dir];
  return [];
}

/** 在 PATH 里找可执行文件（子进程视角的 PATH）。 */
export function resolveExecutableInPath(
  binary: string,
  env: Readonly<Record<string, string | undefined>>
): string | null {
  if (binary.includes(path.sep)) {
    return isExecutableFile(binary) ? binary : null;
  }
  const rawPath = env.PATH ?? '';
  if (rawPath.length === 0) return null;
  for (const dir of rawPath.split(path.delimiter)) {
    if (dir.length === 0) continue;
    const candidate = path.join(dir, binary);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

/** 是不是可执行文件（存在 + X 位；Windows 下只看存在）。 */
function isExecutableFile(target: string): boolean {
  try {
    const stat = fs.statSync(target);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(target, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 一个包根（要扫原生模块的地方 + 修复命令的 cwd）。 */
export interface NativePackageRoot {
  /** 根目录（npx 缓存目录）。 */
  readonly dir: string;
  /** 要扫的目录（npx 缓存 ⇒ 其 node_modules）。 */
  readonly scanDir: string;
  /** 留证用的标识（包规格）。 */
  readonly label: string;
}

/**
 * 收集包根里的原生模块候选（`.node`）。
 *
 * 口径（见文件头「探测对象为什么只取 build/Release|build/Debug|vendor」）：
 *   只取 **node-gyp / prebuild-install / vendor** 这三类**单 ABI 产物**
 *   —— 它们是该安装树里**生效**的那份绑定；prebuilds/（napi 多 ABI 目录）与
 *   别的平台变体一律不取（否则必误伤）。
 */
export function collectNativeCandidates(scanDir: string): readonly string[] {
  const candidates: string[] = [];
  let scanned = 0;
  const packageDirs = listPackageDirs(scanDir);
  for (const packageDir of packageDirs) {
    if (candidates.length >= MAX_NATIVE_CANDIDATES) break;
    if (scanned >= MAX_NATIVE_PACKAGE_DIRS) break;
    scanned += 1;
    // 包目录**顶层**的 .node（少见但存在）。
    for (const file of listFiles(packageDir, '.node')) {
      if (candidates.length >= MAX_NATIVE_CANDIDATES) break;
      candidates.push(file);
    }
    for (const artifactDir of NATIVE_ARTIFACT_DIRS) {
      const artifactRoot = path.join(packageDir, artifactDir);
      if (!isDirectory(artifactRoot)) continue;
      if (artifactDir === 'build') {
        for (const flavor of NATIVE_BUILD_FLAVORS) {
          const dir = path.join(artifactRoot, flavor);
          if (!isDirectory(dir)) continue;
          for (const file of listFiles(dir, '.node')) {
            if (candidates.length >= MAX_NATIVE_CANDIDATES) break;
            candidates.push(file);
          }
        }
      } else {
        for (const file of listFilesDeep(artifactRoot, '.node', 3)) {
          if (candidates.length >= MAX_NATIVE_CANDIDATES) break;
          candidates.push(file);
        }
      }
    }
  }
  return candidates;
}

/** 列 node_modules 下的包目录（含 @scope 下的二级目录）。 */
function listPackageDirs(scanDir: string): string[] {
  const dirs: string[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(scanDir);
  } catch {
    return [];
  }
  for (const name of names) {
    if (name === '.bin' || name === '.package-lock.json') continue;
    const full = path.join(scanDir, name);
    if (!isDirectory(full)) continue;
    if (name.startsWith('@')) {
      let scoped: string[];
      try {
        scoped = fs.readdirSync(full);
      } catch {
        continue;
      }
      for (const inner of scoped) {
        const innerFull = path.join(full, inner);
        if (isDirectory(innerFull)) dirs.push(innerFull);
      }
      continue;
    }
    dirs.push(full);
  }
  return dirs;
}

/** 目录里的 `.node` 文件（不递归）。 */
function listFiles(dir: string, suffix: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(suffix))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

/** 目录树里的 `.node` 文件（深度有界）。 */
function listFilesDeep(dir: string, suffix: string, maxDepth: number): string[] {
  const found: string[] = [];
  const walk = (current: string, depth: number): void => {
    if (depth > maxDepth) return;
    let names: string[];
    try {
      names = fs.readdirSync(current);
    } catch {
      return;
    }
    for (const name of names) {
      const full = path.join(current, name);
      if (isDirectory(full)) {
        walk(full, depth + 1);
        continue;
      }
      if (name.endsWith(suffix)) found.push(full);
    }
  };
  walk(dir, 0);
  return found;
}

/** 是不是目录。 */
function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** 从 `.node` 文件路径反推包名（`<root>/node_modules/<pkg>/…` ⇒ `<pkg>`）。 */
export function moduleNameFromPath(filePath: string): string | null {
  const parts = filePath.split(path.sep);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i] !== 'node_modules') continue;
    const next = parts[i + 1];
    if (next === undefined) return null;
    if (next.startsWith('@') && parts[i + 2] !== undefined) return `${next}/${parts[i + 2]}`;
    return next;
  }
  return null;
}

// ============================================================================
// 生产探测器
// ============================================================================

/** 探测缓存的键（node 运行时 + 文件 + 文件指纹）。 */
function probeCacheKey(runtime: NativeNodeRuntime, file: string, fingerprint: string): string {
  const runtimeKey = runtime.kind === 'mise' ? `mise:${runtime.version}` : `path:${runtime.binary}`;
  return `${runtimeKey}|${file}|${fingerprint}`;
}

/** 文件指纹（mtime + size）—— 变了就重探（rebuild 之后要能重判）。 */
function fileFingerprint(file: string): string {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'missing';
  }
}

/**
 * 造生产探测器（**依赖注入口**：单测注入假 runNode ⇒ 不依赖真机 npx 缓存与真 node）。
 *
 * @param deps 依赖面（跑 node 的口 / 主目录 / npm 缓存目录）
 */
export function createNativePreflightProbe(
  deps: NativePreflightProbeDeps = {}
): NativePreflightProbe {
  const runNode = deps.runNode ?? defaultNodeRunner;
  /** 探测结果缓存（有界；文件指纹变了就失效 ⇒ rebuild 后能重判）。 */
  const cache = new Map<string, ProbeFileResult>();
  /** node 身份实测缓存（key = node 二进制路径；有界）。 */
  const identityCache = new Map<string, NativeNodeIdentity>();

  const remember = (key: string, value: ProbeFileResult): void => {
    if (cache.size >= MAX_NATIVE_PROBE_CACHE) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
    cache.set(key, value);
  };

  return (input: NativePreflightProbeInput): NativePreflightProbeResult => {
    const argv = [input.command.binary, ...input.command.args];
    const home = deps.homeDir ?? input.env.HOME ?? os.homedir();
    const npmCacheDir =
      deps.npmCacheDir ?? input.env.npm_config_cache ?? path.join(home, '.npm');

    // —— ① 解析这次 spawn 的包根 ——
    const roots = resolvePackageRoots(argv, { npmCacheDir, env: input.env });
    if (roots === null) {
      // 判不准包根 ⇒ 放行 + 一行 warning（「未知池放行、不猜不拦」）。
      return {
        kind: 'unknown',
        reason:
          'native 依赖预检未完成（放行）：判不准这次 spawn 用的包根 —— ' +
          '命令行里既不是 npx 调用，也无法证明 node_modules 包根',
      };
    }
    if (roots.length === 0) {
      // 本次命令没有可探的包根（口径见文件头：只探「能证明」的包根）⇒ 静默放行。
      return { kind: 'ok', reason: '' };
    }

    // —— ② 收集原生模块候选 ——
    const candidates: string[] = [];
    for (const root of roots) {
      for (const file of collectNativeCandidates(root.scanDir)) {
        if (candidates.length >= MAX_NATIVE_CANDIDATES) break;
        candidates.push(file);
      }
    }
    if (candidates.length === 0) return { kind: 'ok', reason: '' };

    // —— ③ 解析这次 spawn 实际会用的 node 腿（能拿来跑探测的 node）——
    const runtimes = resolveRunnerNodeRuntimes(argv, input.env);
    if (runtimes.length === 0) {
      return {
        kind: 'unknown',
        reason:
          'native 依赖预检未完成（放行）：判不准这次 spawn 实际会用的 node 运行时 ' +
          '（mise 调用未钉 node 版本 ⇒ 取决于工作目录里的 .mise.toml；PATH 上也没找到 node ⇒ 不猜）',
      };
    }

    // —— ④ 观测 CLI 进程真正看到的 PATH（= 真实 exec 路径的那份 PATH）——
    //   why 必须**观测**、不能推：mise 会**改写**子进程 PATH（把自己管的 node 目录摘掉、
    //   再按自己的次序插回去 —— 见 mise exec --help 的 activate_aggressive 说明）
    //   ⇒ spawn env 的 PATH ≠ CLI 进程看到的 PATH ⇒ 拿 spawn env 的 PATH 当「CLI 会用哪颗
    //   node」⇒ 探的是**另一颗** node ⇒ 探测绿、实跑崩（真机实证见
    //   reports/ops/preflight-probe-vs-exec-node.md §二 与 reports/ops/minimax-node-legs-unified.md §三）。
    const observed = observeEffectivePath(runtimes, input.env, runNode);
    if (observed.kind === 'unknown') {
      return { kind: 'unknown', reason: observed.reason };
    }
    const observation = observed.observation;

    // —— ⑤ 解析真实 exec 腿（= CLI 进程实际会用的那颗 node）——
    //   **与生产链同一套解析函数**（resolveExecutableInPath = `#!/usr/bin/env node` 的
    //   扫描口径）⇒ 探测面与真实 exec 路径**同源**（不再各写一份口径 ⇒ 不再各探各的）。
    const execBinary = resolveExecutableInPath('node', { PATH: observation.effectivePath });
    if (execBinary === null) {
      return {
        kind: 'unknown',
        reason:
          'native 依赖预检未完成（放行）：判不准真实 exec 路径上的 node —— ' +
          'CLI 进程看到的 PATH 里没有 node（不猜）',
      };
    }

    // —— ⑥ ABI 判定：**只认真实 exec 路径**（就这一颗 node）——
    //   why 只认这一颗：native 模块是**CLI 进程**加载的 ⇒ 加载它的那颗 node 就是真实
    //   exec 路径那颗 ⇒ 拿别的腿（探测侧的 / 钉版侧的）去判 ⇒ 判的是「那颗 node 能不能
    //   加载」，不是「这次 spawn 会不会崩」⇒ 那正是「探测绿、实跑崩」的老病灶。
    const verdict = probeFiles(
      [{ kind: 'path', binary: execBinary }],
      candidates,
      input.env,
      runNode,
      cache,
      remember
    );
    const execLeg = verdict.legs[0];
    const execIdentity: NativeNodeIdentity = {
      binary: execBinary,
      version: execLeg?.nodeVersion ?? '',
      abi: execLeg?.abi ?? '',
    };

    // —— ⑦ 一致性核对（**fail-loud**）：真实 exec 腿 vs 链路上其它腿 ——
    //   why 要核：同一份原生模块只能满足一个 ABI ⇒ 两腿不是同一颗 ⇒ 必有一腿加载不了 ⇒
    //   放行等于把「探测绿、实跑崩」留给实跑期（reports/ops/preflight-probe-vs-exec-node.md §七）。
    const otherLegs: { readonly label: string; readonly identity: NativeNodeIdentity }[] = [];
    if (observation.pinned !== undefined) {
      otherLegs.push({
        label: 'mise 钉版腿（exec 层解析 · rebuild 指引跑在它上面）',
        identity: observation.pinned,
      });
    }
    const advertisedBinary = resolveExecutableInPath('node', input.env);
    if (advertisedBinary !== null) {
      otherLegs.push({
        label: 'spawn env PATH 腿（环境对外声明的那颗）',
        identity:
          advertisedBinary === execBinary
            ? execIdentity
            : measureNodeIdentity(advertisedBinary, input.env, runNode, identityCache),
      });
    }
    const report = buildNodeReport({
      exec: execIdentity,
      legs: otherLegs,
      candidateCount: candidates.length,
    });
    for (const leg of otherLegs) {
      if (!hasNodeLegDrift(execIdentity, leg.identity)) continue;
      const rootDir = roots.find((candidate) => candidates[0]?.startsWith(candidate.dir))?.dir
        ?? roots[0]?.dir
        ?? '';
      return {
        kind: 'blocked',
        reason: buildNodeMismatchReason({
          exec: execIdentity,
          other: leg,
          target: moduleNameFromPath(candidates[0] ?? '') ?? '该包',
          rebuild: rebuildCommandForExecLeg({
            exec: execIdentity,
            pinned: observation.pinned,
            pinnedVersion: observation.pinnedVersion,
            rootDir,
            target: moduleNameFromPath(candidates[0] ?? '') ?? '该包',
          }),
        }),
        report,
      };
    }

    // —— ⑧ ABI 失配 ⇒ blocked（可行动指引；判据只来自真实 exec 路径那颗 node）——
    for (const result of execLeg?.results ?? []) {
      if (result.ok) continue;
      const message = result.message ?? '';
      if (!isAbiMismatch(message)) continue;
      const root = roots.find((candidate) => result.file.startsWith(candidate.dir));
      return {
        kind: 'blocked',
        reason: buildBlockedReason({
          file: result.file,
          message,
          rootDir: root?.dir ?? path.dirname(result.file),
          exec: execIdentity,
          pinned: observation.pinned,
          pinnedVersion: observation.pinnedVersion,
        }),
        report,
      };
    }

    // —— ⑨ 全都加载得了 ⇒ ok（零注入零告警；带 node 对照报告）——
    return { kind: 'ok', reason: '', report };
  };
}

// ============================================================================
// 真实 exec 路径：观测 / 解析 / 对照（@since task_1797770011520_7）
// ============================================================================

/** 内层 PATH 观测结果（mise 腿的一次跑腿 = 唯一能看到 mise 内层 PATH 的办法）。 */
interface InnerPathObservation {
  /** CLI 进程真正看到的 PATH（= 真实 exec 路径的那份 PATH）。 */
  readonly effectivePath: string;
  /** mise 钉版腿的身份（exec 层解析的那颗 node；实测）。 */
  readonly pinned?: NativeNodeIdentity;
  /** mise 钉版腿的版本（命令行里钉的那个；rebuild 口径要用）。 */
  readonly pinnedVersion?: string;
}

/**
 * 观测 CLI 进程真正看到的 PATH（真实 exec 路径的那份）。
 *
 * why 必须**观测**、不能推：mise 会**改写**子进程 PATH（把自己管的 node 目录摘掉、再按自己的
 *   次序插回去 —— mise exec --help 的 activate_aggressive 说明原文）⇒ spawn env 的 PATH
 *   ≠ CLI 进程看到的 PATH ⇒ 拿 spawn env 的 PATH 当「CLI 会用哪颗 node」⇒ 探的是**另一颗**
 *   node ⇒ 探测绿、实跑崩。
 *   ⇒ 观测办法：跑一次**同款** mise 腿（同一颗 node、同一份 env）⇒ 它的 process.env.PATH
 *      就是内层 PATH（逐字相同）。
 * 非 mise 调用：没有第二层改写 ⇒ CLI 进程看到的就是 spawn env 的 PATH。
 *
 * why **不缓存**这次观测：内层 PATH 由 **mise 的配置**（全局配置 + 项目级 .mise.toml）与
 *   **工作目录**共同决定 ⇒ 探针手里没有 cwd、也读不全配置 ⇒ 缓存键覆盖不了 ⇒ 缓存一旦命中
 *   就是**过期的内层 PATH** ⇒ 探针会用错的 exec 腿 ⇒ 又回到「探测绿、实跑崩」。
 *   ⇒ 宁可每次多跑一次观测（每次派单一次、有 5s 超时兜底），也不吃一个过期的口径。
 */
function observeEffectivePath(
  runtimes: readonly NativeNodeRuntime[],
  env: Readonly<Record<string, string | undefined>>,
  runNode: NativeNodeRunner
): { readonly kind: 'ok'; readonly observation: InnerPathObservation } | { readonly kind: 'unknown'; readonly reason: string } {
  const miseLeg = runtimes.find((runtime) => runtime.kind === 'mise');
  if (miseLeg === undefined) {
    return { kind: 'ok', observation: { effectivePath: env.PATH ?? '' } };
  }
  // 跑一次同款 mise 腿（**不加载任何原生模块** ⇒ 这一跑只取身份 + 它看到的 PATH）。
  // why 带上 spawn env（@since task_1797821517227_1）：mise 按 **env** 改写内层 PATH ——
  //   给哪份 env 就观测出哪份内层 PATH；不带（=继承 gateway 进程 env）⇒ 观测的是
  //   CLI 进程根本不会看到的那份 PATH ⇒ exec 腿解析错 node（12-21 真机复发实证）。
  const output = runNode({ runtime: miseLeg, env, files: [] });
  const payload = parseProbePayload(output.stdout);
  const effectivePath = payload?.path ?? '';
  if (effectivePath.length === 0) {
    return {
      kind: 'unknown',
      reason:
        'native 依赖预检未完成（放行）：判不准真实 exec 路径 —— ' +
        'mise 腿探不到内层 PATH（mise 跑不起来 / 探针输出不成 JSON）⇒ 不猜 CLI 会用哪颗 node',
    };
  }
  return {
    kind: 'ok',
    observation: {
      effectivePath,
      pinned: {
        binary: payload?.execPath ?? '',
        version: payload?.version ?? '',
        abi: payload?.abi ?? '',
      },
      pinnedVersion: miseLeg.version,
    },
  };
}

/** 实测一颗 node 的身份（版本 / ABI）；跑不出来 ⇒ 空身份（判不准 ⇒ 不据此拦）。 */
function measureNodeIdentity(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
  runNode: NativeNodeRunner,
  cache: Map<string, NativeNodeIdentity>
): NativeNodeIdentity {
  const cached = cache.get(binary);
  if (cached !== undefined) return cached;
  const output = runNode({ runtime: { kind: 'path', binary }, env, files: [] });
  const payload = parseProbePayload(output.stdout);
  const identity: NativeNodeIdentity = {
    binary,
    version: payload?.version ?? '',
    abi: payload?.abi ?? '',
  };
  if (cache.size >= MAX_NATIVE_PROBE_CACHE) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(binary, identity);
  return identity;
}

/** 一条 node 腿的展示（路径 + 实测版本/ABI；探针没给 ⇒ 如实写探不到）。 */
function describeNodeIdentity(identity: NativeNodeIdentity): string {
  const binary = identity.binary.length > 0 ? identity.binary : '（路径探不到）';
  const measured =
    identity.version.length > 0
      ? `（实测 ${identity.version}${identity.abi.length > 0 ? ` / NODE_MODULE_VERSION ${identity.abi}` : ''}）`
      : '（探针未给出版本）';
  return `${binary}${measured}`;
}

/** 两腿的差在哪（人话；只有判出漂移时才会用到）。 */
function describeNodeDrift(a: NativeNodeIdentity, b: NativeNodeIdentity): string {
  const parts: string[] = [];
  if (a.version.length > 0 && b.version.length > 0 && a.version !== b.version) {
    parts.push(`版本不同（${a.version} ⇄ ${b.version}）`);
  }
  if (a.abi.length > 0 && b.abi.length > 0 && a.abi !== b.abi) {
    parts.push(`ABI 不同（NODE_MODULE_VERSION ${a.abi} ⇄ ${b.abi}）`);
  }
  if (parts.length === 0) parts.push('版本/ABI 不同（探针没给全 ⇒ 以路径为准）');
  return parts.join('；');
}

/** 探测面 node 对照报告（**双方路径与版本**）。 */
function buildNodeReport(input: {
  readonly exec: NativeNodeIdentity;
  readonly legs: readonly { readonly label: string; readonly identity: NativeNodeIdentity }[];
  readonly candidateCount: number;
}): string {
  const lines = [
    'native 预检 node 对照（探测面 ⇄ 真实 exec 路径）：',
    `  · exec 侧（真实 exec 路径 · CLI 进程实际会用的 node）= ${describeNodeIdentity(input.exec)}`,
  ];
  for (const leg of input.legs) {
    lines.push(`  · ${leg.label} = ${describeNodeIdentity(leg.identity)}`);
  }
  lines.push(`  · 原生模块判定：${input.candidateCount} 个候选逐个在 exec 侧 node 上试加载`);
  return lines.join('\n');
}

/**
 * 两腿不是同一颗 node ⇒ blocked（**fail-loud**：两边 node 各是什么、差在哪、怎么对齐）。
 *
 * why 必须拦：同一份原生模块只能满足一个 ABI ⇒ 两腿不一致 ⇒ 必有一腿加载不了 ⇒
 *   放行等于把「探测绿、实跑崩」留给实跑期（reports/ops/preflight-probe-vs-exec-node.md §七）。
 *   文案必须给全三样：两边各是什么 / 差在哪 / 怎么对齐 —— 少了任何一样，用户都只能猜。
 */
function buildNodeMismatchReason(input: {
  readonly exec: NativeNodeIdentity;
  readonly other: { readonly label: string; readonly identity: NativeNodeIdentity };
  readonly rebuild: string;
  readonly target: string;
}): string {
  return [
    'worker native 依赖探测不一致（拉起前拦截）：真实 exec 路径上的 node 与链路上另一条腿不是同一颗 ⇒ ' +
      '探测面与实跑面不同源 ⇒ 探测绿、实跑崩的口子没堵上（同一份原生模块只能满足一个 ABI ⇒ 必有一腿加载不了）。',
    `${EVIDENCE_MARKER}exec 侧 = ${describeNodeIdentity(input.exec)}；${input.other.label} = ${describeNodeIdentity(input.other.identity)}`,
    `差在哪：${describeNodeDrift(input.exec, input.other.identity)}`,
    '怎么对齐：把真实 exec 腿的 node 顶到 spawn env 的 PATH 首位' +
      '（mise 调用还要设 MISE_ACTIVATE_AGGRESSIVE=1 ⇒ mise 内层 PATH 首位也是它）⇒ 两条腿合一。',
    `对齐之后再重编（产物 ABI = 真实 exec 腿的 ABI）：${input.rebuild}（目标 = ${input.target}）`,
  ].join('\n');
}

/**
 * 真实 exec 腿的 rebuild 口径（**产物 ABI 必须是这一颗 node 的 ABI**）。
 *
 * 口径：
 *   - 真实 exec 腿就是 mise 钉版腿 ⇒ `mise exec node@X -- npm rebuild`（exec 层解析 npm ⇒ 钉版 ABI）；
 *   - 否则 ⇒ 把真实 exec 腿的 node 顶到 PATH 最前重编（产物 = 那颗 node 的 ABI）。
 * why 不再一律 mise 前缀：产物 ABI 要跟着**实跑**那颗 node 走 ⇒ 一律 mise 前缀会编出另一条腿的
 *   ABI ⇒ 重编完立刻复发（「重编了还崩」的复发根因，见 reports/ops/preflight-probe-vs-exec-node.md §一）。
 */
function rebuildCommandForExecLeg(input: {
  readonly exec: NativeNodeIdentity;
  readonly pinned: NativeNodeIdentity | undefined;
  readonly pinnedVersion: string | undefined;
  readonly rootDir: string;
  readonly target: string;
}): string {
  const prefix = `cd ${input.rootDir} &&`;
  const sameAsPinned =
    input.pinned !== undefined &&
    input.pinnedVersion !== undefined &&
    !hasNodeLegDrift(input.exec, input.pinned);
  if (sameAsPinned) {
    return `${prefix} mise exec node@${input.pinnedVersion} -- npm rebuild ${input.target}`;
  }
  const dir = input.exec.binary.length > 0 ? path.dirname(input.exec.binary) : '';
  return `${prefix} env PATH="${dir}:$PATH" npm rebuild ${input.target}`;
}

/** 单条 node 腿的探测结论（该腿各文件的加载结果 + 该腿实测的 node 版本 / ABI）。 */
interface ProbeLegOutcome {
  readonly runtime: NativeNodeRuntime;
  readonly results: readonly ProbeFileResult[];
  readonly nodeVersion: string;
  readonly abi: string;
}

/** 探测结论（逐腿；调用方对**任一腿**的失配都要拦）。 */
interface ProbeOutcome {
  readonly legs: readonly ProbeLegOutcome[];
}

/** 跑全部腿的 node 探测，拿到每条腿每个候选文件的加载结论。 */
function probeFiles(
  runtimes: readonly NativeNodeRuntime[],
  candidates: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  runNode: NativeNodeRunner,
  cache: Map<string, ProbeFileResult>,
  remember: (key: string, value: ProbeFileResult) => void
): ProbeOutcome {
  const legs = runtimes.map((runtime) => {
    const pending: string[] = [];
    const cached = new Map<string, ProbeFileResult>();
    for (const file of candidates) {
      const key = probeCacheKey(runtime, file, fileFingerprint(file));
      const hit = cache.get(key);
      if (hit !== undefined) {
        cached.set(file, hit);
        continue;
      }
      pending.push(file);
    }

    let nodeVersion = '';
    let abi = '';
    if (pending.length > 0) {
      const outcome = runNodeWithFallback(runtime, pending, env, runNode);
      nodeVersion = outcome.nodeVersion;
      abi = outcome.abi;
      for (const result of outcome.results) {
        const key = probeCacheKey(runtime, result.file, fileFingerprint(result.file));
        remember(key, result);
        cached.set(result.file, result);
      }
    }
    return {
      runtime,
      results: candidates.map((file) => cached.get(file) ?? { file, ok: true }),
      nodeVersion,
      abi,
    };
  });
  return { legs };
}

/** 跑 node 探测；整体跑不出来（崩了/超时）⇒ 逐个文件再试一次（谁炸了就是谁）。 */
function runNodeWithFallback(
  runtime: NativeNodeRuntime,
  files: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  runNode: NativeNodeRunner
): {
  readonly results: readonly ProbeFileResult[];
  readonly nodeVersion: string;
  readonly abi: string;
} {
  const output = runNode({ runtime, files, env });
  const payload = parseProbePayload(output.stdout);
  if (payload !== null) {
    const byFile = new Map(payload.results?.map((result) => [result.file, result]) ?? []);
    return {
      results: files.map((file) => byFile.get(file) ?? { file, ok: true }),
      nodeVersion: payload.version ?? '',
      abi: payload.abi ?? '',
    };
  }
  // 整体跑不出来 ⇒ 逐个文件探（谁把进程带崩了就单独判它）。
  const results: ProbeFileResult[] = [];
  let nodeVersion = '';
  let abi = '';
  for (const file of files) {
    const single = runNode({ runtime, env, files: [file] });
    const singlePayload = parseProbePayload(single.stdout);
    if (singlePayload === null) {
      // 这个文件把探测进程带崩了 ⇒ **不判失配**（探不了 ≠ 坏了）⇒ 当作没结论。
      results.push({ file, ok: true });
      continue;
    }
    nodeVersion = singlePayload.version ?? nodeVersion;
    abi = singlePayload.abi ?? abi;
    const found = singlePayload.results?.find((result) => result.file === file);
    results.push(found ?? { file, ok: true });
  }
  return { results, nodeVersion, abi };
}

/** 解析探测脚本的输出（找不到标记 / JSON 坏了 ⇒ null）。 */
function parseProbePayload(stdout: string): ProbePayload | null {
  const index = stdout.indexOf(PROBE_MARKER);
  if (index < 0) return null;
  const raw = stdout.slice(index + PROBE_MARKER.length);
  try {
    const parsed = JSON.parse(raw) as ProbePayload;
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** 是不是确证的 ABI 失配（node 的原文措辞 + 两个 ABI 数字）。 */
export function isAbiMismatch(message: string): boolean {
  if (!message.includes(ABI_MISMATCH_PHRASE)) return false;
  ABI_NUMBER_PATTERN.lastIndex = 0;
  const numbers = [...message.matchAll(ABI_NUMBER_PATTERN)];
  return numbers.length >= 2;
}

/** 从 node 的报错原文里取两个 ABI 数字（[0]=模块编于，[1]=运行时要求）。 */
export function parseAbiNumbers(message: string): {
  readonly compiledAbi: number | null;
  readonly requiredAbi: number | null;
} {
  ABI_NUMBER_PATTERN.lastIndex = 0;
  const numbers = [...message.matchAll(ABI_NUMBER_PATTERN)].map((match) => Number(match[1]));
  return {
    compiledAbi: numbers.length > 0 ? numbers[0] : null,
    requiredAbi: numbers.length > 1 ? numbers[1] : null,
  };
}

/** 从 argv 里认出 mise exec 钉的 node 版本（没钉 / 不是 mise 调用 ⇒ null）。 */
function misePinnedNodeVersion(argv: readonly string[]): string | null {
  const first = argv[0];
  if (first !== 'mise' && first !== 'mise.exe') return null;
  const separator = argv.indexOf('--');
  const prefix = separator >= 0 ? argv.slice(0, separator) : argv.slice(0, 3);
  const spec = prefix[2];
  if (prefix[1] !== 'exec' && prefix[1] !== 'x') return null;
  if (typeof spec !== 'string' || !spec.startsWith('node@')) return null;
  const version = spec.slice('node@'.length);
  return version.length > 0 ? version : null;
}

/**
 * 解析这次 spawn 实际会用的 node 运行时（**单腿旧口径**，@since task_1797326082335_28）。
 *
 * 口径（**绝不用 shell 默认 node**）：
 *   - 命令行是 `mise exec node@<ver> -- …` ⇒ 用 mise 钉的那个版本（与 cwd 无关 ⇒ 判得准）；
 *   - 命令行是 mise 调用但**没钉版本** ⇒ 判不准（取决于工作目录里的 .mise.toml）⇒ 返回 null；
 *   - 其余 ⇒ 子进程 PATH 上的 node（dsh 通道把 mise global node 顶到 PATH 最前 ⇒ 走这条）。
 *
 * @deprecated task_1797679788322_16 起预检走 {@link resolveRunnerNodeRuntimes} 多腿口径
 *   （同一条命令可能活着两颗 node，只探一条会假放行）；本函数保留旧单腿语义供既有导出面用。
 */
export function resolveRunnerNodeRuntime(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): NativeNodeRuntime | null {
  const first = argv[0];
  if (first === 'mise' || first === 'mise.exe') {
    const version = misePinnedNodeVersion(argv);
    if (version === null) return null;
    const miseBinary = resolveExecutableInPath('mise', env);
    if (miseBinary === null) return null;
    return { kind: 'mise', version, miseBinary };
  }
  const nodeBinary = resolveExecutableInPath('node', env);
  if (nodeBinary === null) return null;
  return { kind: 'path', binary: nodeBinary };
}

/**
 * 解析这次 spawn 实际会用的**全部** node 运行时腿（task_1797679788322_16 多腿口径）。
 *
 * 双口径依据（NODE_OPTIONS=--require hook 实测，2026-12）：
 *   - **mise exec 钉版腿**：`mise exec node@<ver> -- <命令>` 对紧跟 `--` 的**直接命令名**做
 *     exec 层解析 ⇒ npx / npm 落在钉版 node 上（ABI = 钉版的）；
 *   - **子进程 PATH 扫描腿**：CLI 的 bin 腿是 `#!/usr/bin/env node` shebang，沿 spawn env 的
 *     PATH 逐目录找第一个 `node` ⇒ 本机解析到 openclaw 的 node-v24.22.1（ABI 137），不是钉版。
 * ⇒ 钉版调用双腿都探（任一腿加载不了原生候选 ⇒ blocked）；mise 调用**没钉版本** ⇒
 *   钉版腿判不准（取决于 cwd 的 .mise.toml，不猜）⇒ 返回空数组（上层按 unknown 放行 + warning，
 *   与旧行为逐字一致）；非 mise 调用 ⇒ 只有 PATH 腿（旧行为）。
 */
export function resolveRunnerNodeRuntimes(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): readonly NativeNodeRuntime[] {
  const first = argv[0];
  const runtimes: NativeNodeRuntime[] = [];
  if (first === 'mise' || first === 'mise.exe') {
    const pinned = misePinnedNodeVersion(argv);
    if (pinned === null) return [];
    const miseBinary = resolveExecutableInPath('mise', env);
    if (miseBinary === null) return [];
    runtimes.push({ kind: 'mise', version: pinned, miseBinary });
  }
  // 子进程 PATH 腿：npx 装出来的 bin 是 `#!/usr/bin/env node` —— 沿 spawn env 的 PATH 找第一个 node。
  const nodeBinary = resolveExecutableInPath('node', env);
  if (nodeBinary !== null) runtimes.push({ kind: 'path', binary: nodeBinary });
  return runtimes;
}

/**
 * 解析这次 spawn 实际用的包根。
 *
 * 返回值口径：
 *   - `null` = 判不准（npx 调用但缓存里找不到对应包根）⇒ 调用方按 unknown 放行 + warning；
 *   - `[]`   = 本次命令没有可探的包根（非 npx 且证明不了 node_modules 包根）⇒ 静默放行。
 */
function resolvePackageRoots(
  argv: readonly string[],
  context: { readonly npmCacheDir: string; readonly env: Readonly<Record<string, string | undefined>> }
): readonly NativePackageRoot[] | null {
  const requested = resolveRequestedPackageSpec(argv);
  if (requested !== null) {
    const entries = readNpxCacheEntries(context.npmCacheDir);
    const dirs = matchNpxCacheDirs(entries, requested);
    if (dirs.length === 0) return null;
    return dirs.map((dir) => ({
      dir,
      scanDir: path.join(dir, 'node_modules'),
      label: requested,
    }));
  }
  // 非 npx 调用 ⇒ 只认「能证明」的 node_modules 包根（证明不了就不探、不告警）。
  const roots = resolveBinaryPackageRoots(argv, context.env);
  return roots;
}

/** 非 npx 调用：能证明的 node_modules 包根（证明不了 ⇒ 空数组）。 */
function resolveBinaryPackageRoots(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): readonly NativePackageRoot[] {
  const binary = argv[0];
  if (typeof binary !== 'string' || binary.length === 0) return [];
  const resolved = resolveExecutableInPath(binary, env);
  if (resolved === null) return [];
  let real = resolved;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    real = resolved;
  }
  // 必须是 node 脚本（原生二进制与 node ABI 无关 ⇒ 不探）。
  if (!isNodeScript(real)) return [];
  const packageRoot = findPackageRoot(real);
  if (packageRoot === null) return [];
  return [{ dir: packageRoot, scanDir: packageRoot, label: path.basename(packageRoot) }];
}

/** 是不是 node 脚本（shebang 指向 node）。 */
function isNodeScript(file: string): boolean {
  let head: string;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(128);
      const read = fs.readSync(fd, buffer, 0, 128, 0);
      head = buffer.subarray(0, read).toString('utf-8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
  if (!head.startsWith('#!')) return false;
  const firstLine = head.split('\n', 1)[0] ?? '';
  return firstLine.includes('node');
}

/** 从脚本路径往上找最近的 node_modules 包目录（找不到 ⇒ null）。 */
function findPackageRoot(file: string): string | null {
  let dir = path.dirname(file);
  for (let depth = 0; depth < 12; depth += 1) {
    if (path.basename(dir) === 'node_modules') return null;
    if (fs.existsSync(path.join(dir, 'package.json')) && dir.split(path.sep).includes('node_modules')) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * 造 blocked reason（**可行动指引**：确切 rebuild 命令 + 目标 node 路径/版本 + 两个 ABI 数字）。
 *
 * 口径（@since task_1797770011520_7）：判据只来自**真实 exec 路径**那颗 node ⇒
 *   「目标 node」就是它 ⇒ rebuild 口径也按它给（**产物 ABI 必须 = 实跑那颗 node 的 ABI**）。
 */
function buildBlockedReason(input: {
  readonly file: string;
  readonly message: string;
  readonly rootDir: string;
  readonly exec: NativeNodeIdentity;
  readonly pinned: NativeNodeIdentity | undefined;
  readonly pinnedVersion: string | undefined;
}): string {
  const moduleName = moduleNameFromPath(input.file);
  const abi = parseAbiNumbers(input.message);
  const rebuildTarget = moduleName ?? '该包';
  const rebuild = rebuildCommandForExecLeg({
    exec: input.exec,
    pinned: input.pinned,
    pinnedVersion: input.pinnedVersion,
    rootDir: input.rootDir,
    target: rebuildTarget,
  });
  const measured =
    input.exec.version.length > 0
      ? `实测 ${input.exec.version}${input.exec.abi.length > 0 ? ` / NODE_MODULE_VERSION ${input.exec.abi}` : ''}`
      : '探针未给出版本';
  const lines = [
    `worker native 依赖 ABI 失配：${rebuildTarget} 的原生模块不能被**真实 exec 路径**上的 node 加载 ⇒ ` +
      '已在拉起前拦截（不建工作区、不落产物、不静默重试）。',
    `${EVIDENCE_MARKER}${input.message}`,
    `修复：${rebuild}`,
    `口径：目标 node = ${input.exec.binary}（${measured}，运行时要求 NODE_MODULE_VERSION ${abi.requiredAbi ?? '?'}）；` +
      `该原生模块编于 NODE_MODULE_VERSION ${abi.compiledAbi ?? '?'}；重编后两者应一致。`,
  ];
  return lines.join('\n');
}

/** 默认的 node 跑法（真实 spawnSync）。 */
function defaultNodeRunner(input: NativeNodeRunInput): NativeNodeRunOutput {
  const { runtime, files } = input;
  const argv =
    runtime.kind === 'mise'
      ? [runtime.miseBinary, 'exec', `node@${runtime.version}`, '--', 'node', '-e', PROBE_SCRIPT, ...files]
      : [runtime.binary, '-e', PROBE_SCRIPT, ...files];
  const result = spawnSync(argv[0], argv.slice(1), {
    encoding: 'utf-8',
    // —— 跑腿 env 同源（@since task_1797821517227_1）：**必须带这次 spawn 的最终 env** ——
    //   不传 ⇒ 子进程继承 gateway 进程 env ⇒ mise 观测腿按 gateway env 改写内层 PATH ⇒
    //   观测出的不是 CLI 进程将要看到的那份 PATH ⇒ exec 腿解析错 node（12-21 真机复发）。
    env: { ...input.env },
    timeout: NATIVE_PROBE_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    status: result.status,
    error: result.error?.message,
  };
}
