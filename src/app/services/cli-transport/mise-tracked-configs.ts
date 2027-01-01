/**
 * 文件职责：**mise tracked-configs 目录**的可写性预检 + 免跟踪注入，以及只读根沙箱里的
 * state / cache 目录重定向（@since task_1797267467672_83）。
 *
 * ============ 背景（真机事故链）============
 * 2026-12-14 22:58，task_1797257811653_48（dsh 通道）：三道门禁全绿、wipCommit 已落，
 *   CLI 仍 exit=1 被记 failed，mission_1797257811653_59 连坐 cancelled。
 *   留证（task-artifacts/task_1797257811653_48/session.log 第 11 行）里 stderr 的**全部**内容是：
 *     `mise WARN  tracking config: failed to ln -sf <worktree>/.mise.toml
 *      ~/.local/state/mise/tracked-configs/<hash>: Read-only file system (os error 30)`
 *   —— mise 每次加载配置文件都会在**状态目录**下建一条 tracked-configs 软链；
 *   worker 跑在只读 HOME 下（`/home` 是 ro 的 btrfs 子卷）⇒ 这条链**必然**建不出来。
 *   同源现象：`git add` 撞 `.git/worktrees/<名字>/index.lock` 只读（exit 128）——
 *   **同一个根因（HOME 只读）**，不是 dsh 自己的问题。
 *
 * ============ 官方口径：tracked-configs 怎么关（键名 + 版本依据）============
 * mise 2026.11.16（2026-11-30）**没有**「关闭配置跟踪」的 setting / config 键：
 *   - `mise settings -a`（234 项）无任何 tracked_configs / track_configs / no_track 之类的键；
 *   - 二进制的 MISE_* 环境变量表无 MISE_TRACKED_* ；只有 `MISE_TRUSTED_CONFIG_PATHS` /
 *     `MISE_IGNORED_CONFIG_PATHS` —— 那两个改的是**加载**语义，用它们 .mise.toml 就不被加载了
 *     ⇒ 工具版本语义变了 ⇒ 不可用；
 *   - mise.toml 侧试过 tracked_config_files / track_configs / tracked_configs / no_track /
 *     tracking / disable_tracking / track_config_files —— mise 一律「Key not found」。
 * 官方唯一能改这件事的开关是**状态目录**（mise 官方文档 mise.jdx.dev/directories.html）：
 *     Local state  ~/.local/state/mise   ← `MISE_STATE_DIR`（否则 XDG_STATE_HOME+/mise）
 * 同一页明说：目录在读 mise.toml **之前**就定了 ⇒ 只能经**环境变量**给，写进 mise.toml 无效。
 * ⇒ **本单选型：`MISE_STATE_DIR` 指向一个可写目录** ⇒ tracked-configs 落 writable 处 ⇒ 零 EROFS，
 *   而 .mise.toml 仍被正常加载（工具版本语义**零变更**）。
 *
 * ============ 本模块干三件事（各一件，不越界）============
 *   1. 解析 mise 状态目录 / tracked-configs 目录（官方口径三级：MISE_STATE_DIR → XDG_STATE_HOME → 默认）；
 *   2. **开工预检**：探测 tracked-configs 目标目录可写性 ——
 *      不可写 ⇒ 带**可读原因**（能直接指向「tracked-configs 目录不可写」）；
 *      可写 ⇒ 零开销通过；
 *   3. **免跟踪注入**：不可写但有可写备选 ⇒ 产出 `MISE_STATE_DIR=<备选>` 注入项
 *      （键名 + 值由本模块出；注入由 spawn-env.ts 的组装层落）。
 *
 * 边界：
 *   - 不 spawn 进程、不改任务状态机、不改派单协议（只出 env 与预检结论）；
 *   - 探针**零写**：用 access(W_OK) —— 只读挂载上实测返回 EROFS，不落探针文件；
 *   - 只在「目标目录不可写」时才 mkdir 备选目录（正常路径零开销）。
 *
 * @since task_1797267467672_83
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

/** mise 官方环境变量：本地状态目录（tracked-configs 就在它下面）。 */
export const MISE_STATE_DIR_ENV_VAR = 'MISE_STATE_DIR';

/** mise 状态目录下的「已加载配置文件」子目录名（tracked-configs 软链落在这里）。 */
export const MISE_TRACKED_CONFIGS_DIR_NAME = 'tracked-configs';

/** mise 默认本地状态目录（相对 HOME）。 */
export const MISE_DEFAULT_STATE_DIR_NAME = path.join('.local', 'state', 'mise');

/** 备选状态目录在任务数据目录下的子目录名（任务级隔离，随任务回收）。 */
export const MISE_TASK_STATE_DIR_NAME = 'mise-state';

/** 备选状态目录在宿主 tmp 下的目录名（兜底：没有任务数据目录时用）。 */
export const MISE_HOST_STATE_DIR_NAME = 'stratix-mise-state';

/** 解析 mise 状态目录的入参。 */
export interface MiseStateDirInput {
  /** 子进程视角的 env（缺省 `process.env`）。 */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** 主目录覆盖（测试用；缺省 `os.homedir()`）。 */
  readonly homeDir?: string | undefined;
}

/**
 * 解析 mise 的**本地状态目录**（官方口径，mise.jdx.dev/directories.html）：
 *   ① `MISE_STATE_DIR`（显式覆盖）→ ② `XDG_STATE_HOME`/mise → ③ `~/.local/state/mise`。
 *
 * why 要显式覆盖 XDG：mise 官方文档写的是「MISE_STATE_DIR；otherwise XDG_STATE_HOME+/mise」——
 *   只认 MISE_STATE_DIR 会漏掉 XDG 那条 ⇒ 判错目录 ⇒ 预检判错地方。
 */
export function resolveMiseStateDir(input: MiseStateDirInput = {}): string {
  const env = input.env ?? {};
  const home = input.homeDir ?? os.homedir();
  const explicit = env[MISE_STATE_DIR_ENV_VAR];
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return path.resolve(explicit.trim());
  }
  const xdg = env.XDG_STATE_HOME;
  if (typeof xdg === 'string' && xdg.trim().length > 0) {
    return path.join(xdg.trim(), 'mise');
  }
  return path.join(home, MISE_DEFAULT_STATE_DIR_NAME);
}

/** mise 的 tracked-configs 目录（= 状态目录下的那一条软链目录）。 */
export function resolveMiseTrackedConfigsDir(input: MiseStateDirInput = {}): string {
  return path.join(resolveMiseStateDir(input), MISE_TRACKED_CONFIGS_DIR_NAME);
}

/** stat 的可空包装（路径不存在 ⇒ null，不抛）。 */
function statOrNull(target: string): fs.Stats | null {
  try {
    return fs.statSync(target);
  } catch {
    return null;
  }
}

/** 目录在本进程视角下是否可写（**零写探针**：access(W_OK)，只读挂载上返回 EROFS）。 */
export function isWritableDirectory(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** 目录不可写时的 errno（EROFS / EACCES / ENOTDIR …）—— 留证用。 */
function errnoOf(dir: string): string | null {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? null;
  }
}

/** 最近的**已存在**祖先目录（状态目录还没建时，mise 会自己建 ⇒ 探它的祖先）。 */
function nearestExistingAncestor(dir: string): string | null {
  let current = path.resolve(dir);
  for (;;) {
    if (statOrNull(current) !== null) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** 预检的探针结论。 */
export interface MiseTrackedConfigsProbe {
  /** 解析出的 mise 状态目录。 */
  readonly stateDir: string;
  /** tracked-configs 目录（软链落点）。 */
  readonly trackedConfigsDir: string;
  /** 目标目录是否可写（可写 ⇒ mise 建链无碍）。 */
  readonly writable: boolean;
  /** 不可写时的 errno（留证用；可写时 null）。 */
  readonly errno: string | null;
  /** 不可写时的**可读原因**（能直接指向「tracked-configs 目录不可写」）。 */
  readonly reason: string;
}

/** 探测用的入参。 */
export interface MiseTrackedConfigsProbeInput extends MiseStateDirInput {}

/**
 * 探测 tracked-configs 目标目录的可写性（**零写**）。
 *
 * 口径：
 *   - tracked-configs 已存在 ⇒ 就地探它（mise 直接往里建软链）；
 *   - 还没存在 ⇒ mise 会自己建 ⇒ 探状态目录（不存在则探最近已存在祖先）；
 *   - 状态目录（或 tracked-configs）不是目录 ⇒ 同样判不可写（mise 建链必失败）。
 */
export function probeMiseTrackedConfigs(
  input: MiseTrackedConfigsProbeInput = {}
): MiseTrackedConfigsProbe {
  const stateDir = resolveMiseStateDir(input);
  const trackedConfigsDir = path.join(stateDir, MISE_TRACKED_CONFIGS_DIR_NAME);

  const trackedStat = statOrNull(trackedConfigsDir);
  if (trackedStat !== null) {
    if (!trackedStat.isDirectory()) {
      return {
        stateDir,
        trackedConfigsDir,
        writable: false,
        errno: 'ENOTDIR',
        reason:
          `mise tracked-configs 目录不可写：${trackedConfigsDir} 不是目录 —— ` +
          'mise 无法在其中建 tracked-configs 软链（每次加载 .mise.toml 都要建）',
      };
    }
    const errno = errnoOf(trackedConfigsDir);
    return {
      stateDir,
      trackedConfigsDir,
      writable: errno === null,
      errno,
      reason:
        errno === null
          ? ''
          : `mise tracked-configs 目录不可写：${trackedConfigsDir}（${errno}）—— ` +
            'mise 每次加载 .mise.toml 都要在这里建软链，只读时会报 Read-only file system (os error 30)',
    };
  }

  const stateStat = statOrNull(stateDir);
  if (stateStat !== null && !stateStat.isDirectory()) {
    return {
      stateDir,
      trackedConfigsDir,
      writable: false,
      errno: 'ENOTDIR',
      reason:
        `mise tracked-configs 目录不可写：${trackedConfigsDir} —— 状态目录 ${stateDir} 不是目录，` +
        'mise 无法在其中建 tracked-configs 软链',
    };
  }

  const probeTarget = stateStat !== null ? stateDir : nearestExistingAncestor(stateDir);
  if (probeTarget === null) {
    return {
      stateDir,
      trackedConfigsDir,
      writable: false,
      errno: 'ENOENT',
      reason:
        `mise tracked-configs 目录不可写：${trackedConfigsDir} —— 找不到任何已存在的祖先目录，` +
        'mise 无法建状态目录',
    };
  }
  const errno = errnoOf(probeTarget);
  return {
    stateDir,
    trackedConfigsDir,
    writable: errno === null,
    errno,
    reason:
      errno === null
        ? ''
        : `mise tracked-configs 目录不可写：${trackedConfigsDir}（状态目录 ${stateDir} 不可写：${errno}）—— ` +
          'mise 每次加载 .mise.toml 都要建软链，只读时会报 Read-only file system (os error 30)',
  };
}

/** 预检结论（三态）。 */
export type MiseTrackedConfigsPreflight =
  /** 目标目录可写 ⇒ 零开销通过，不注入任何东西（缺省行为不变）。 */
  | {
      readonly kind: 'ok';
      readonly stateDir: string;
      readonly trackedConfigsDir: string;
      /** 注入项（ok ⇒ 空）。 */
      readonly env: Readonly<Record<string, string>>;
      readonly reason: string;
    }
  /** 目标目录不可写，但有可写备选 ⇒ 注入 MISE_STATE_DIR=<备选>（免跟踪注入）。 */
  | {
      readonly kind: 'relocated';
      readonly stateDir: string;
      readonly trackedConfigsDir: string;
      readonly env: Readonly<Record<string, string>>;
      /** 实际用的备选目录。 */
      readonly fallbackDir: string;
      readonly reason: string;
    }
  /** 目标目录不可写且没有可写备选 ⇒ 快速失败（可读原因）。 */
  | {
      readonly kind: 'blocked';
      readonly stateDir: string;
      readonly trackedConfigsDir: string;
      readonly env: Readonly<Record<string, string>>;
      readonly reason: string;
    };

/** 预检入参。 */
export interface MisePreflightInput extends MiseStateDirInput {
  /** 可写的**备选**状态目录候选（按优先级排列；为空 ⇒ 不可写即 blocked）。 */
  readonly fallbackDirs?: readonly string[] | undefined;
}

/** mkdir -p（失败 ⇒ null，不抛）。 */
function ensureDirectory(dir: string): string | null {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return null;
  }
}

/**
 * **开工预检**（spawn 前）：探测 tracked-configs 目标目录可写性，并给出后续动作。
 *
 * - 可写 ⇒ `ok`：零开销通过，**不注入任何 env**（缺省行为逐字不变）；
 * - 不可写 + 有可写备选 ⇒ `relocated`：注入 `MISE_STATE_DIR=<备选>`（免跟踪注入），
 *   mise 的 tracked-configs 落到可写处 ⇒ 零 EROFS；
 * - 不可写 + 无可写备选 ⇒ `blocked`：带可读原因**快速失败**（不吞成一般错误）。
 */
export function preflightMiseTrackedConfigs(
  input: MisePreflightInput = {}
): MiseTrackedConfigsPreflight {
  const probe = probeMiseTrackedConfigs(input);
  if (probe.writable) {
    return {
      kind: 'ok',
      stateDir: probe.stateDir,
      trackedConfigsDir: probe.trackedConfigsDir,
      env: {},
      reason: '',
    };
  }

  for (const candidate of input.fallbackDirs ?? []) {
    const dir = ensureDirectory(candidate);
    if (dir === null) continue;
    if (!isWritableDirectory(dir)) continue;
    return {
      kind: 'relocated',
      stateDir: probe.stateDir,
      trackedConfigsDir: probe.trackedConfigsDir,
      env: { [MISE_STATE_DIR_ENV_VAR]: dir },
      fallbackDir: dir,
      reason:
        `${probe.reason} → 已把 mise 状态目录（MISE_STATE_DIR）指向 ${dir}，` +
        'tracked-configs 落到可写处',
    };
  }

  return {
    kind: 'blocked',
    stateDir: probe.stateDir,
    trackedConfigsDir: probe.trackedConfigsDir,
    env: {},
    reason:
      `${probe.reason}；且没有可写的备选状态目录可用 —— ` +
      'mise 必然在建 tracked-configs 软链时失败（Read-only file system (os error 30)）',
  };
}


// ============================================================================
// 沙箱感知的状态目录重定向（@since task_1798792828100_12 · R3 · mission_1798792804352_11）
// ============================================================================

/**
 * **沙箱事实**（只读根 + 可写洞清单）—— 由 runtime 传入。
 *
 * ============ why 需要它（真机根因）============
 * 宿主预检（{@link preflightMiseTrackedConfigs}）跑在**网关宿主进程**里 ⇒ 它回答的是
 * 「**宿主**能不能写这个状态目录」。但子进程跑在 bwrap 的 `--ro-bind / /` 命名空间里 ⇒
 * 它回答的是「**沙箱里**能不能写」—— **两把不同的尺**。
 * 真机事故（task_1798789942975_7 · 试墨 / mcode 0.8.3）：宿主 `~/.local/state/mise`
 * 可写 ⇒ 宿主预检 `kind=ok` ⇒ 零注入；而沙箱内同一条路径只读 ⇒ mise 每次加载
 * `.mise.toml` 都要建的 tracked-configs 软链建不出来 ⇒
 * `mise WARN tracking config: failed to ln -sf …: Read-only file system (os error 30)`。
 *
 * ⇒ **沙箱可写性只能由沙箱事实（可写洞清单）回答，不能由宿主 access(W_OK) 回答。**
 * 本节的职责就是把那把尺接进来；判定与注入在本模块出，落地由 spawn-env.ts 组装层做
 * （runtime.ts → spawn-env.ts → mise-tracked-configs.ts 这条既有链上，六通道同一边界）。
 *
 * 边界：不 spawn 进程、不改沙箱白名单（**不开新 rw 洞**）、不改用户配置项。
 */
export interface MiseSandboxFacts {
  /** 本轮是否把根文件系统收紧成只读（`--ro-bind / /`）。 */
  readonly roRoot: boolean;
  /**
   * 本轮沙箱的**可写洞清单**（bwrap `--bind <dir> <dir>` 的源目录）。
   * 某个可写洞的**子目录**在沙箱里同样可写（bind 的是整棵子树）⇒ 判定按「落在洞内」算。
   */
  readonly writableDirs: readonly string[];
}

/**
 * 路径是否落在某个可写洞之内（含该目录本身）。
 *
 * 口径与 {@link ../sandbox-whitelist.ts} 的 `isInside` 同形：`..` 段与跨根的相对路径都判否
 * （不能借上级目录越界），空目录名跳过。
 */
export function isInsideWritableDir(writableDirs: readonly string[], target: string): boolean {
  const resolved = path.resolve(target);
  for (const dir of writableDirs) {
    if (typeof dir !== 'string' || dir.length === 0) continue;
    const root = path.resolve(dir);
    if (root === resolved) return true;
    const relative = path.relative(root, resolved);
    if (relative.length === 0) continue;
    if (path.isAbsolute(relative)) continue;
    if (relative.split(path.sep).includes('..')) continue;
    return true;
  }
  return false;
}

/** 沙箱感知的 mise 状态目录结论。 */
export interface MiseSandboxStateDirResolution {
  /** 是否重定向（false ⇒ 保留现有状态目录）。 */
  readonly relocated: boolean;
  /** 结论状态目录（重定向 ⇒ 新目录；未重定向 ⇒ 原状态目录）。 */
  readonly stateDir: string;
  /** 注入项（未重定向 ⇒ 空对象）。 */
  readonly env: Readonly<Record<string, string>>;
  /**
   * 可读原因：
   *   - 重定向 ⇒ 为什么换（点名「不在沙箱可写洞内」+ 新落点）；
   *   - 未重定向但沙箱内不可写 ⇒ 一行提醒（隐患仍在，不静默）；
   *   - 其余 ⇒ 空串（零告警口径不变）。
   */
  readonly reason: string;
}

/** 沙箱感知解析的入参。 */
export interface MiseSandboxStateDirInput extends MiseStateDirInput {
  /** 本轮沙箱事实（缺省 / 非只读根 ⇒ 维持现状，行为逐字不变）。 */
  readonly sandbox?: MiseSandboxFacts | undefined;
  /**
   * 可写的**备选**状态目录候选（按优先级）。
   * 候选必须**本身落在沙箱可写洞内**才会被选中（落在洞外的候选在沙箱里照样是只读）。
   */
  readonly fallbackDirs?: readonly string[] | undefined;
}

/**
 * **按沙箱事实**解析 mise 状态目录（只读根沙箱下的重定向）。
 *
 * 口径（三步，逐条对应真机根因）：
 *   1. 非沙箱 / 非只读根 ⇒ **维持现状**（宿主预检口径不变，行为逐字不变）；
 *   2. 当前状态目录**已经落在沙箱可写洞内** ⇒ **保留**（零注入：沙箱里它本来就能写）；
 *   3. 不在可写洞内 ⇒ **重定向**到第一个「落在可写洞内」的备选（通常是
 *      `<executionEnvironment.dataDir>/mise-state` —— 该目录的父级已由生产沙箱 bind 成 rw）
 *      ⇒ 让 mise 自己建 tracked-configs ⇒ 零 EROFS，且 **不开新 rw 洞**。
 *
 * why 不复用宿主预检的结论：宿主可写 ≠ 沙箱可写（见 {@link MiseSandboxFacts} 的根因段）。
 * why 备选要求落在洞内：落在洞外的候选在沙箱里仍是只读 ⇒ 挪过去也照样 EROFS（假修复）。
 */
export function resolveMiseSandboxStateDir(
  input: MiseSandboxStateDirInput = {}
): MiseSandboxStateDirResolution {
  const stateDir = resolveMiseStateDir(input);
  const sandbox = input.sandbox;
  // —— 1. 非沙箱 / 非只读根 ⇒ 维持现状（缺省行为逐字不变）——
  if (sandbox === undefined || !sandbox.roRoot) {
    return { relocated: false, stateDir, env: {}, reason: '' };
  }
  // —— 2. 已经在沙箱可写洞内 ⇒ 保留（零注入）——
  if (isInsideWritableDir(sandbox.writableDirs, stateDir)) {
    return { relocated: false, stateDir, env: {}, reason: '' };
  }
  // —— 3. 不在可写洞内 ⇒ 换到落在洞内的备选 ——
  for (const candidate of input.fallbackDirs ?? []) {
    if (!isInsideWritableDir(sandbox.writableDirs, candidate)) continue;
    const dir = ensureDirectory(candidate);
    if (dir === null) continue;
    if (!isWritableDirectory(dir)) continue;
    return {
      relocated: true,
      stateDir: dir,
      env: { [MISE_STATE_DIR_ENV_VAR]: dir },
      reason:
        `mise 状态目录 ${stateDir} 不在本轮沙箱的可写洞内` +
        '（只读根 --ro-bind / / ⇒ 沙箱内不可写，宿主可写不代表沙箱可写）' +
        ` → 已把 MISE_STATE_DIR 指向 ${dir}（落在沙箱可写洞内），tracked-configs 落到可写处`,
    };
  }
  return {
    relocated: false,
    stateDir,
    env: {},
    reason:
      `mise 状态目录 ${stateDir} 不在本轮沙箱的可写洞内，且没有落在可写洞内的备选状态目录` +
      ' ⇒ 沙箱内 mise 建 tracked-configs 软链时仍可能报 Read-only file system (os error 30)',
  };
}

// ============================================================================
// 沙箱感知的 cache 目录重定向（@since task_1798798029821_10）
// ============================================================================

/** mise 官方环境变量：缓存目录（bin_paths 等执行期缓存落在这里）。 */
export const MISE_CACHE_DIR_ENV_VAR = 'MISE_CACHE_DIR';

/** 默认缓存目录（相对 HOME）。 */
export const MISE_DEFAULT_CACHE_DIR_NAME = path.join('.cache', 'mise');

/** 任务级隔离缓存目录名。 */
export const MISE_TASK_CACHE_DIR_NAME = 'mise-cache';

/** 没有任务数据目录时的 tmp 兜底缓存目录名。 */
export const MISE_HOST_CACHE_DIR_NAME = 'stratix-mise-cache';

export interface MiseCacheDirInput {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly homeDir?: string | undefined;
}

/**
 * 解析 mise 缓存目录（官方优先级）：
 *   ① `MISE_CACHE_DIR` → ② `XDG_CACHE_HOME`/mise → ③ `~/.cache/mise`。
 */
export function resolveMiseCacheDir(input: MiseCacheDirInput = {}): string {
  const env = input.env ?? {};
  const home = input.homeDir ?? os.homedir();
  const explicit = env[MISE_CACHE_DIR_ENV_VAR];
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return path.resolve(explicit.trim());
  }
  const xdg = env.XDG_CACHE_HOME;
  if (typeof xdg === 'string' && xdg.trim().length > 0) {
    return path.join(xdg.trim(), 'mise');
  }
  return path.join(home, MISE_DEFAULT_CACHE_DIR_NAME);
}

export interface MiseSandboxCacheDirResolution {
  readonly relocated: boolean;
  readonly cacheDir: string;
  readonly env: Readonly<Record<string, string>>;
  readonly reason: string;
}

export interface MiseSandboxCacheDirInput extends MiseCacheDirInput {
  readonly sandbox?: MiseSandboxFacts | undefined;
  readonly fallbackDirs?: readonly string[] | undefined;
}

/**
 * 按本轮沙箱事实解析 cache 落点；只有只读根且原目录在 rw 洞外时才重定向。
 * 候选必须自身落在 rw 洞内，且在宿主侧确实可建、可写；不据此新开 rw 洞。
 */
export function resolveMiseSandboxCacheDir(
  input: MiseSandboxCacheDirInput = {}
): MiseSandboxCacheDirResolution {
  const cacheDir = resolveMiseCacheDir(input);
  const sandbox = input.sandbox;
  if (sandbox === undefined || !sandbox.roRoot) {
    return { relocated: false, cacheDir, env: {}, reason: '' };
  }
  if (isInsideWritableDir(sandbox.writableDirs, cacheDir)) {
    return { relocated: false, cacheDir, env: {}, reason: '' };
  }
  for (const candidate of input.fallbackDirs ?? []) {
    if (!isInsideWritableDir(sandbox.writableDirs, candidate)) continue;
    const dir = ensureDirectory(candidate);
    if (dir === null || !isWritableDirectory(dir)) continue;
    return {
      relocated: true,
      cacheDir: dir,
      env: { [MISE_CACHE_DIR_ENV_VAR]: dir },
      reason:
        `mise 缓存目录 ${cacheDir} 不在本轮沙箱的可写洞内` +
        '（只读根 --ro-bind / / ⇒ 沙箱内不可写，宿主可写不代表沙箱可写）' +
        ` → 已把 MISE_CACHE_DIR 指向 ${dir}（落在沙箱可写洞内），执行期缓存落到可写处`,
    };
  }
  return {
    relocated: false,
    cacheDir,
    env: {},
    reason:
      `mise 缓存目录 ${cacheDir} 不在本轮沙箱的可写洞内，且没有落在可写洞内的备选缓存目录` +
      ' ⇒ 沙箱内 mise 写 bin_paths 等缓存时仍可能报 Read-only file system (os error 30)',
  };
}

/**
 * 备选缓存目录候选：任务数据目录下的隔离缓存 → 宿主 tmp 兜底。
 */
export function resolveMiseCacheFallbackDirs(
  executionEnvironment?: { readonly dataDir?: string | undefined } | undefined
): readonly string[] {
  const dirs: string[] = [];
  const dataDir = executionEnvironment?.dataDir;
  if (typeof dataDir === 'string' && dataDir.length > 0) {
    dirs.push(path.join(dataDir, MISE_TASK_CACHE_DIR_NAME));
  }
  dirs.push(path.join(resolveTmpDir(), MISE_HOST_CACHE_DIR_NAME));
  return dirs;
}

/**
 * 备选状态目录候选（按优先级）：任务数据目录下的子目录 → 宿主 tmp 下的目录。
 *
 * why 任务数据目录优先：它随任务回收、任务级隔离（不与别的任务共用 mise 状态）；
 * why tmp 兜底：没有任务数据目录的 spawn（临时会话）也不至于直接崩在只读 HOME 上。
 */
export function resolveMiseFallbackDirs(
  executionEnvironment?: { readonly dataDir?: string | undefined } | undefined
): readonly string[] {
  const dirs: string[] = [];
  const dataDir = executionEnvironment?.dataDir;
  if (typeof dataDir === 'string' && dataDir.length > 0) {
    dirs.push(path.join(dataDir, MISE_TASK_STATE_DIR_NAME));
  }
  dirs.push(path.join(resolveTmpDir(), MISE_HOST_STATE_DIR_NAME));
  return dirs;
}

/**
 * 宿主临时目录 —— **与本进程 env 同源**（不直接调 `os.tmpdir()`）。
 *
 * why 不直接调 `os.tmpdir()`：`os.tmpdir()` 读的是**原生** `process.env`，
 *   而本模块看到的 `process.env` 未必是同一份（隔离的 vm context 会给每个
 *   执行单元一份**克隆**的 env：模块与测试共享那一份，而原生模块读的是宿主那一份）。
 *   两份真相 ⇒ 探到的目录与实际注入的目录可能不是同一个 ⇒ **预检判错地方**
 *   （表现为「以为 tmp 不可写、其实可写」或反过来 ⇒ 快速失败该触发时没触发，
 *   或者不该 relocate 时白白把 mise 状态目录挪走）。
 *   口径：`TMPDIR` 优先（与 `os.tmpdir()` 优先级链的首位一致），未设才回落 `os.tmpdir()`。
 *   why 回落仍安全：`os.tmpdir()` 自己也是先读 `TMPDIR`/`TMP`/`TEMP`、缺省 `/tmp`
 *   ⇒ 两者在真实进程里**等价**，生产行为逐字不变。
 */
function resolveTmpDir(): string {
  const env: Record<string, string | undefined> =
    typeof process !== 'undefined' && process.env ? process.env : {};
  const tmp = env.TMPDIR;
  if (typeof tmp === 'string' && tmp.trim().length > 0) return tmp.trim();
  return os.tmpdir();
}
