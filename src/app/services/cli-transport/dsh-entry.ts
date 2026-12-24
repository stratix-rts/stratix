/**
 * dsh **真实入口**的解析（@since task_1798133227938_40）—— 「绕 mise shim 直启」的那一半。
 *
 * ============ 为什么需要它（2026-12-24 真机实证的事故链）============
 *   任务 worktree 的仓根 `.mise.toml` 钉着 `node = "23.11.1"` ⇒ 在该 cwd 下
 *   `mise which node` 给的是 **23.11.1**。而 PATH 上的 `dsh` 是 mise 的 **lazy shim**
 *   （`~/.local/share/mise/shims/dsh` → `/usr/bin/mise`；omarchy-tools.toml 里
 *   `"npm:@deepseek-ai/dsh" = { …, lazy_bins = ["dsh"] }`）⇒ **shim 按 cwd 自解析 node**，
 *   把 cwd 钉版那颗 node 注进执行 env ⇒ 我们往 PATH 前面垫的候选（26.14.0）**被架空**。
 *   dsh 各版的入口（`lib/bin.js`）用 `import.meta.main` 当入口判据 ⇒ node < 24 下它**恒 undefined**
 *   ⇒ 入口段整段跳过 ⇒ `dsh --version` **exit 0 且零输出** ⇒ 真跑那一轮秒死、零事件、零 message。
 *
 * ============ 这一模块解决什么 ============
 *   **不靠 PATH 找 dsh**：把「跑哪个文件」这件事从 shim 手里接过来 ——
 *   解析出 dsh 的**真实入口**（`lib/bin.js`），再由**指定的那颗 node** 直接 exec 它。
 *   于是 cwd 钉版 node 架空不到我们（node 是绝对路径，不经 PATH 解析），
 *   而 dsh 侧的 argv 语义**一个字节都不变**（入口是「跑哪个文件」，不是给 dsh 的参数）。
 *
 * ============ 两条解析腿（按优先级）============
 *   ① **shim 指向**：PATH 上的 `dsh` 若是**脚本型** shim（npm/aube 的 `node_modules/.bin/dsh`）
 *      ⇒ 读它 `exec` 的那个真实入口路径；
 *   ② **包布局**：PATH 上的 `dsh` 不是脚本（例如 mise 的 shim 本体是个二进制）⇒
 *      按 npm 包布局找 `@deepseek-ai/dsh` 的**包根** ⇒ 读 `package.json` 的 `bin` 字段。
 *   两条腿都解析不出 ⇒ **null**（**不编造**：调用方如实说「入口没解析出来」，不许瞎猜一个路径）。
 *
 * ============ 边界（perf 硬约束）============
 *   - 所有目录扫描都**有上限**（{@link SCAN_DIR_ENTRY_MAX}）⇒ 解析不许无界扫盘；
 *   - 读文件有**字节上限**（{@link SHIM_SCRIPT_MAX_BYTES}）⇒ 读到一个 40 MB 的二进制也不许把内存吃穿；
 *   - 读不动 / 解析不出 ⇒ 返回 null（**不抛**：解析失败是「没解析出来」，不是「程序崩了」）。
 */

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'fs';
import os from 'os';
import path from 'path';

/** dsh 的 npm 包作用域名（包布局解析用）。 */
const DSH_PACKAGE_SCOPE = '@deepseek-ai';

/** dsh 的 npm 包名（包布局解析用）。 */
const DSH_PACKAGE_NAME = 'dsh';

/** dsh 的 CLI 本体名（PATH 上找的那个可执行文件名）。 */
const DSH_BIN_NAME = 'dsh';

/** 单个文件读取上限（字节）—— shim 脚本只有几百字节；超限 ⇒ 判「不是脚本」。 */
export const SHIM_SCRIPT_MAX_BYTES = 64 * 1024;

/** 单个目录扫描的条目上限 —— 解析不许无界扫盘。 */
export const SCAN_DIR_ENTRY_MAX = 64;

/**
 * dsh 真实入口的解析结果。
 */
export interface DshEntryResolution {
  /** dsh 真实入口（包里的 `lib/bin.js` 之类的可执行脚本）绝对路径。 */
  readonly entry: string;
  /** 来源标签（进死因 / 留痕）—— 人话一句，说清这条入口是从哪儿解析出来的。 */
  readonly source: string;
}

/**
 * mise 数据目录（MISE_DATA_DIR → XDG_DATA_HOME/mise → ~/.local/share/mise）。
 *
 * why 也在这儿（而不是只在 dsh.ts 里留一份私有的）：包布局腿要按 mise 的 installs 布局找 dsh。
 * 口径与 dsh.ts 的同名私有函数**逐字一致**（同一份事实，两处不许各写各的）。
 */
export function resolveMiseDataDir(env: Readonly<Record<string, string | undefined>>): string {
  const explicit = env.MISE_DATA_DIR?.trim();
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg !== undefined && xdg.length > 0) return path.join(xdg, 'mise');
  return path.join(os.homedir(), '.local', 'share', 'mise');
}

/** 读一个小文件（上限内 ⇒ 文本；超限 / 读不动 ⇒ null，不抛、不猜）。 */
function readSmallText(file: string, maxBytes = SHIM_SCRIPT_MAX_BYTES): string | null {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** realpath（失败 ⇒ 原样返回：解析不出就如实给原值，不编造）。 */
function realpathSafe(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
}

/**
 * PATH 上第一个**可执行**的同名文件（PATH 顺序即解析顺序；找不到 ⇒ null）。
 *
 * why 要判「可执行」：PATH 上可能有同名但不可跑的占位文件 ⇒ 认它当入口就是错的。
 */
export function findExecutableOnPath(
  binary: string,
  pathEnv: string | null | undefined,
): string | null {
  if (pathEnv === null || pathEnv === undefined || pathEnv.length === 0) return null;
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir.length === 0) continue;
    const candidate = path.join(dir, binary);
    try {
      const stat = statSync(candidate);
      if (!stat.isFile()) continue;
      if (process.platform !== 'win32' && (stat.mode & 0o111) === 0) continue;
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * 解析**脚本型 shim** 里指向的真实入口。
 *
 * 支持的形态（本机 aube-bin-shim v2 两种都出现）：
 *   ① `exec node "$basedir/<rel>" "$@"` / `exec "$basedir/node" "$basedir/<rel>" "$@"`；
 *   ② 注释行 `# aube-bin-shim v2 target=<rel>`。
 * `$basedir` = 脚本自身所在目录；相对路径按它解析。
 *
 * why 不能只认一种：shim 是第三方产物，改版就换写法 ⇒ 多认几种形态比「认一种然后静默退化」诚实。
 */
export function resolveEntryFromShimScript(scriptPath: string): string | null {
  const text = readSmallText(scriptPath);
  if (text === null) return null;
  const basedir = path.dirname(scriptPath);
  const candidates: string[] = [];
  // 形态 ①：exec 行里的 "$basedir/<…>.js"（最精确 ⇒ 排最前）。
  const execLine =
    /exec\s+(?:"\$basedir\/node"\s+|node\s+)"\$basedir\/([^"]+\.(?:js|mjs|cjs))"/.exec(text);
  if (execLine !== null) candidates.push(execLine[1]);
  // 兜底：脚本里任何 "$basedir/<…>.js" 形态（挨个试，第一个真实存在的胜出）。
  const generic = /"\$basedir\/([^"]+\.(?:js|mjs|cjs))"/g;
  let match: RegExpExecArray | null = generic.exec(text);
  while (match !== null) {
    if (!candidates.includes(match[1])) candidates.push(match[1]);
    match = generic.exec(text);
  }
  // 形态 ②：注释里的 target=。
  const target = /#\s*aube-bin-shim\s+v\d+\s+target=(\S+)/.exec(text);
  if (target !== null) candidates.push(target[1]);
  for (const rel of candidates) {
    const resolved = path.resolve(basedir, rel);
    if (existsSync(resolved)) return resolved;
  }
  return null;
}

/**
 * dsh **包根** → 包里的入口（读 package.json 的 `bin` 字段）。
 *
 * `bin` 三种形状都认：字符串 / 对象里带 `dsh` 键 / 对象里只有一个成员。
 */
export function resolveEntryFromPackageRoot(packageRoot: string): string | null {
  const pkgText = readSmallText(path.join(packageRoot, 'package.json'));
  if (pkgText === null) return null;
  let pkg: unknown;
  try {
    pkg = JSON.parse(pkgText);
  } catch {
    return null;
  }
  if (typeof pkg !== 'object' || pkg === null) return null;
  const bin = (pkg as Record<string, unknown>).bin;
  let binRel: string | null = null;
  if (typeof bin === 'string') {
    binRel = bin;
  } else if (typeof bin === 'object' && bin !== null) {
    const record = bin as Record<string, unknown>;
    const named = record[DSH_BIN_NAME];
    if (typeof named === 'string') {
      binRel = named;
    } else {
      for (const value of Object.values(record)) {
        if (typeof value === 'string') {
          binRel = value;
          break;
        }
      }
    }
  }
  if (binRel === null || binRel.length === 0) return null;
  const entry = path.resolve(packageRoot, binRel);
  return existsSync(entry) ? entry : null;
}

/**
 * 可能的 dsh **包根**（按优先级；有上限）。
 *
 *   ① PATH 旁（npm 的 `.bin` 布局）：`<dir>/../@deepseek-ai/dsh` · `<dir>/../node_modules/@deepseek-ai/dsh`
 *      · `<dir>/node_modules/@deepseek-ai/dsh`；
 *   ② mise installs：`<mise>/installs/<tool>/<ver>/node_modules/@deepseek-ai/dsh`
 *      （本机 mise 把 `npm:@deepseek-ai/dsh` 装成 `installs/npm-deepseek-ai-dsh/<ver>/…`），
 *      外加 aube 布局 `<ver>/node_modules/.mise/<pkg>@<ver>/node_modules/@deepseek-ai/dsh`。
 */
export function collectDshPackageRoots(
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  const roots: string[] = [];
  const push = (candidate: string): void => {
    if (!roots.includes(candidate)) roots.push(candidate);
  };
  const pathEnv = env.PATH ?? '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (dir.length === 0) continue;
    push(path.join(dir, '..', DSH_PACKAGE_SCOPE, DSH_PACKAGE_NAME));
    push(path.join(dir, '..', 'node_modules', DSH_PACKAGE_SCOPE, DSH_PACKAGE_NAME));
    push(path.join(dir, 'node_modules', DSH_PACKAGE_SCOPE, DSH_PACKAGE_NAME));
  }
  const installsDir = path.join(resolveMiseDataDir(env), 'installs');
  let toolDirs: string[] = [];
  try {
    toolDirs = readdirSync(installsDir).slice(0, SCAN_DIR_ENTRY_MAX);
  } catch {
    toolDirs = [];
  }
  for (const tool of toolDirs) {
    // 只扫与 dsh 相关的工具目录（installs 下有几十个工具 ⇒ 全扫是浪费）。
    if (!tool.toLowerCase().includes(DSH_PACKAGE_NAME)) continue;
    const toolDir = path.join(installsDir, tool);
    let versions: string[] = [];
    try {
      versions = readdirSync(toolDir).slice(0, SCAN_DIR_ENTRY_MAX);
    } catch {
      versions = [];
    }
    for (const version of versions) {
      const versionDir = path.join(toolDir, version);
      push(path.join(versionDir, 'node_modules', DSH_PACKAGE_SCOPE, DSH_PACKAGE_NAME));
      const miseNm = path.join(versionDir, 'node_modules', '.mise');
      let aubeDirs: string[] = [];
      try {
        aubeDirs = readdirSync(miseNm).slice(0, SCAN_DIR_ENTRY_MAX);
      } catch {
        aubeDirs = [];
      }
      for (const aube of aubeDirs) {
        if (!aube.toLowerCase().includes(DSH_PACKAGE_NAME)) continue;
        push(path.join(miseNm, aube, 'node_modules', DSH_PACKAGE_SCOPE, DSH_PACKAGE_NAME));
      }
    }
  }
  return roots;
}

/**
 * dsh 真实入口的解析（两条腿，按优先级）。
 *
 *   ① **shim 指向**：PATH 上的 dsh 是脚本型 shim ⇒ 读它 exec 的那个真实入口；
 *   ② **包布局**：PATH 上的 dsh 不是脚本 ⇒ 按 npm 包布局找包根 ⇒ 读 package.json 的 bin 字段。
 *
 * 解析不出 ⇒ **null**（**不编造**）。
 */
export function resolveDshEntry(
  env: Readonly<Record<string, string | undefined>>,
): DshEntryResolution | null {
  const onPath = findExecutableOnPath(DSH_BIN_NAME, env.PATH ?? null);
  if (onPath !== null) {
    const script = realpathSafe(onPath);
    const fromScript = resolveEntryFromShimScript(script);
    if (fromScript !== null) {
      return { entry: fromScript, source: `PATH shim 脚本 ${script}` };
    }
  }
  for (const root of collectDshPackageRoots(env)) {
    const entry = resolveEntryFromPackageRoot(root);
    if (entry !== null) {
      return { entry, source: `包布局 ${root}` };
    }
  }
  return null;
}
