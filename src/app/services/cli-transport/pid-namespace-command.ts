/**
 * 文件职责：**默认 PID namespace 隔离**的纯 helper（@since task_244_02）——
 *   把「跑一条 CLI」这件事改写成「bwrap 包裹 + 内层守卫自检」的调用形状。
 * why 需要它：service worker 拉起的 CLI 进程与宿主共享 PID namespace，
 *   于是「谁在跑」「杀哪棵树」这类判断会串味 —— 守卫自检一失败就 fail closed。
 * 输入：原命令 + 原 argv + 宿主 PID namespace inode（+ 可选的沙箱收紧选项）。
 * 输出：包裹后的 command / argv（**原 argv 一个字节都不丢不改**）。
 * 禁止事项：
 *   1. 在这里 spawn —— 本文件只算参数，落地由 node-process.ts 负责；
 *   2. 「失败就退回宿主直跑」—— **绝不**：隔离建立不起来 ⇒ 拒绝执行（fail closed）。
 *
 * ============ 包裹形状 ============
 *   bwrap --unshare-pid --unshare-uts --unshare-ipc
 *         --bind / / --proc /proc --dev /dev --die-with-parent
 *         -- /bin/sh -c <守卫脚本> stratix-pid-guard <宿主 ns inode> <原命令> <原 argv…>
 *
 *   - `--bind / /` + `--proc /proc` + `--dev /dev`：根文件系统 / 网络 / HOME / PATH /
 *     凭据 / cwd / env / executionEnvironment 全部**保持现状**（本单只隔离进程视图）。
 *   - `--die-with-parent`：宿主 supervisor 死 ⇒ 沙箱内进程随之死（不留孤儿）。
 *   - 内层守卫：比较 `/proc/self/ns/pid` 与**宿主 ns inode**；不同才 exec 原命令，
 *     相同或读取失败一律非零退出（fail closed）—— 判据必须是 inode 不同，
 *     不能拿「命令能跑通」当成功判据（未隔离时 CLI 一样能跑）。
 *
 * ============ 只读根 + 最小可写集（SAC B06b）============
 *   `roRoot: true` 时：`--bind / /` 换成 `--ro-bind / /`，并对白名单目录逐个
 *   `--bind <dir> <dir>`（在只读根上「戳洞」）。白名单缺省 =
 *   任务 worktree、`<dataDir>/tmp`、`/tmp`、worktree 的 git 目录（与 worktree 不同路径时）。
 *   缺省（不传 sandbox 选项）⇒ argv 与本单之前**逐字不变**。
 *
 *   本文件的两处 IO（都是「读宿主事实」，没有写入）：
 *     ① readHostPidNamespace —— 读 /proc/self/ns/pid；
 *     ② defaultSandboxWritableDirs / resolveWorktreeGitDirs —— 解析白名单要落的目录
 *        （git 目录在链接 worktree 里是 `.git` 文件，得读它才知道真目录在哪）。
 *
 * @since task_244_02（只读根 + 最小可写集：@since SAC B06b）
 */

import { readFileSync, readlinkSync, statSync } from 'fs';
import path from 'path';

import {
  CGROUP_JOIN_FAILED_MARKER,
  WORKER_CGROUP_PATH_ENV_VAR,
} from './cgroup-limit';

/** bwrap 可执行文件名（走 PATH 解析；找不到 ⇒ spawn 报 ENOENT ⇒ fail closed）。 */
export const PID_NAMESPACE_BWRAP_BINARY = 'bwrap';

/**
 * bwrap 参数的前缀（命名空间部分；顺序即契约）。
 * why 拆开写：只读根形态要在「根挂载」这一段换掉 `--bind / /` 并插入白名单 bind，
 *   前后两段必须与旧形态逐字相同 —— 拆成三段拼才不会漂。
 */
const BWRAP_NAMESPACE_ARGS: readonly string[] = Object.freeze([
  '--unshare-pid',
  '--unshare-uts',
  '--unshare-ipc',
]);

/** bwrap 参数的后缀（proc / dev / 父子绑定；顺序即契约）。 */
const BWRAP_TAIL_ARGS: readonly string[] = Object.freeze([
  '--proc',
  '/proc',
  '--dev',
  '/dev',
  '--die-with-parent',
]);

/**
 * bwrap 参数（**顺序即契约**：bwrap 按给出的顺序做挂载/命名空间操作）。
 * why 这个顺序：`--bind / /` 先把宿主根文件系统整棵搬进来，后面的 `--proc /proc`
 *   才能把 procfs 换成「新 PID namespace 视角」的那份。
 */
export const PID_NAMESPACE_BWRAP_ARGS: readonly string[] = Object.freeze([
  ...BWRAP_NAMESPACE_ARGS,
  '--bind',
  '/',
  '/',
  ...BWRAP_TAIL_ARGS,
]);

/** 内层守卫的 `$0`（只为报错信息可读）。 */
export const PID_NAMESPACE_GUARD_ARGV0 = 'stratix-pid-guard';

/**
 * 内层守卫的解释器（绝对路径 —— 不走 PATH，避免宿主 PATH 差异导致 spawn 失败）。
 * why 绝对路径：守卫是 fail closed 的最后一道闸，用相对/间接解析等于把这道闸的
 *   可用性挂在宿主的 PATH 上；写死则「找不到就非零退出」，语义干净。
 */
export const PID_NAMESPACE_GUARD_SHELL = '/bin/sh';

/** 守卫脚本参数位：`$1` = 宿主 ns inode，`$2…` = 原命令 + 原 argv。 */
export const PID_NAMESPACE_GUARD_SCRIPT = [
  // 读不到当前 ns ⇒ 判不了 ⇒ 非零退出（fail closed）。
  'cur=$(readlink /proc/self/ns/pid 2>/dev/null) || exit 41',
  'host=$1',
  '[ -n "$host" ] || exit 42',
  // ns inode 相同 ⇒ 没隔离开 ⇒ 拒绝 exec 原命令（fail closed）。
  '[ "$cur" != "$host" ] || exit 43',
  // 丢掉 `$1`（宿主 ns inode），剩下的就是原命令 + 原 argv。
  'shift',
  // —— cgroup 内存限额（可选 · @since task_1797552253533_23）——
  //   环境变量给出这一轮 worker 的**专属** cgroup 目录（gateway 建好组、写好 memory.max/high
  //   后交给这一轮 spawn）。这里把**自己**（ns 内 pid；内核按写者的 pidns 翻译）写进
  //   `cgroup.procs` ⇒ 之后 exec 的命令与它的整棵子进程树都继承该组
  //   ⇒ 限额只作用于 worker，**不碰 gateway 主进程与既有服务**。
  //   变量读走即 unset ⇒ CLI 侧看不到这个内部旋钮。
  //   进不去 ⇒ **fail closed**（非零退出 + stderr 留标记）：宁可这一轮不跑，
  //   也不让 worker 在无上限的组里跑（那等于限额没生效却装作生效了）。
  `cg=$${WORKER_CGROUP_PATH_ENV_VAR}`,
  `unset ${WORKER_CGROUP_PATH_ENV_VAR}`,
  `if [ -n "$cg" ]; then [ -d "$cg" ] || { echo "${CGROUP_JOIN_FAILED_MARKER}: cgroup 目录不存在" >&2; exit 44; }; echo $$ > "$cg/cgroup.procs" || { echo "${CGROUP_JOIN_FAILED_MARKER}: 写入 cgroup.procs 失败" >&2; exit 44; }; fi`,
  'exec "$@"',
].join('; ');

/** 守卫的失败退出码（便于测试与日志辨认）。 */
export const PID_NAMESPACE_GUARD_EXIT = Object.freeze({
  /** 读不到 `/proc/self/ns/pid`。 */
  READ_FAILED: 41,
  /** 没拿到宿主 ns inode。 */
  HOST_MISSING: 42,
  /** ns inode 相同 ⇒ 隔离没建立。 */
  NOT_ISOLATED: 43,
  /** 没能进 worker 的 cgroup（限额没生效 ⇒ 拒绝跑，fail closed）。 */
  CGROUP_JOIN_FAILED: 44,
});

/** 包裹后的调用形状。 */
export interface PidNamespaceInvocation {
  /** 实际要 spawn 的命令（= bwrap）。 */
  readonly command: string;
  /** 实际要 spawn 的 argv（= bwrap 参数 + 守卫 + 原命令 + 原 argv）。 */
  readonly args: readonly string[];
}

// ============================================================================
// 只读根 + 最小可写集（SAC B06b）
// ============================================================================

/**
 * 环境开关名：`STRATIX_SANDBOX_RO=1` 开启只读根 + 最小可写集，`=0` 回退旧形态。
 * **缺省开**（没设这个变量 ⇒ 沙箱收紧生效）；取值非法 ⇒ 告警 + 按关处理
 * （与既有开关 STRATIX_OPENCLAW_EXEC / STRATIX_DSH_RUNNER 的口径一致）。
 */
export const SANDBOX_RO_ENV_VAR = 'STRATIX_SANDBOX_RO';

/** 开关解析结果。 */
export interface SandboxRoSwitch {
  /** 沙箱收紧是否生效。 */
  readonly enabled: boolean;
  /** 非空 = 取值不合法（调用方告警；已按关处理）。 */
  readonly error?: string;
}

/** 解析 `STRATIX_SANDBOX_RO`：`1` 开 / `0` 关 / 没设 ⇒ 开（缺省开）/ 其它 ⇒ 告警 + 关。 */
export function parseSandboxRoSwitch(value: string | undefined): SandboxRoSwitch {
  if (value === undefined || value.trim() === '') return { enabled: true };
  const raw = value.trim();
  if (raw === '1') return { enabled: true };
  if (raw === '0') return { enabled: false };
  return {
    enabled: false,
    error: `${SANDBOX_RO_ENV_VAR} 取值不合法（只认 1 / 0），已按关处理`,
  };
}

/** 沙箱收紧选项（缺省不传 ⇒ 行为与本单之前逐字不变）。 */
export interface PidNamespaceSandboxOptions {
  /** 根文件系统只读（`--ro-bind / /`）+ 白名单目录可写。 */
  readonly roRoot: boolean;
  /**
   * 可写白名单（绝对路径，逐个 `--bind <dir> <dir>`）。
   * 缺省 ⇒ 按 {@link defaultSandboxWritableDirs} 从 {@link worktreePath} / {@link dataDir} 推。
   */
  readonly writableDirs?: readonly string[];
  /** 任务 worktree（白名单缺省时用；也是 git 目录解析的输入）。 */
  readonly worktreePath?: string;
  /** 数据目录（白名单缺省时用：`<dataDir>/tmp`）。 */
  readonly dataDir?: string;
}

/**
 * 白名单里**不许**出现的目录前缀：/proc 与 /dev 归 bwrap 自己管
 * （`--proc /proc` / `--dev /dev` 在白名单之后生效，盖掉任何对它们的 bind），
 * 白名单里写它们等于骗自己 —— 直接剔掉。
 */
const SANDBOX_RESERVED_PREFIXES: readonly string[] = ['/proc', '/dev'];

/** 目录是不是落在保留前缀里（/proc 本身、/proc/xxx、/dev 本身、/dev/xxx 都算）。 */
function isReservedSandboxPath(target: string): boolean {
  return SANDBOX_RESERVED_PREFIXES.some(
    (prefix) => target === prefix || target.startsWith(`${prefix}/`)
  );
}

/** 去重 + 剔除保留前缀（顺序保持首次出现 —— argv 的顺序即契约）。 */
export function sanitizeWritableDirs(dirs: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const dir of dirs) {
    if (dir.length === 0) continue;
    if (isReservedSandboxPath(dir)) continue;
    if (seen.has(dir)) continue;
    seen.add(dir);
    result.push(dir);
  }
  return result;
}

/**
 * 解析 worktree 用的 git 目录（**要可写**，否则 `git add` / `git commit` 在沙箱里失败）。
 *   - `<worktree>/.git` 是目录 ⇒ 就是它（普通仓；它已经在 worktree 内，本来就可写）；
 *   - `<worktree>/.git` 是文件（链接 worktree 形态）⇒ 读里面的 `gitdir: <路径>`；
 *     同时把**公共** git 目录也算上（`<...>/.git/worktrees/<名字>` ⇒ `<...>/.git`）——
 *     objects / refs 都在公共目录里，只放开 worktrees/<名字> 仍然提交不了。
 * @returns 解析到的 git 目录（读不到 ⇒ 空数组，不猜）。
 */
export function resolveWorktreeGitDirs(worktreePath: string): readonly string[] {
  const dotGit = path.join(worktreePath, '.git');
  let isDirectory = false;
  try {
    isDirectory = statSync(dotGit).isDirectory();
  } catch {
    return [];
  }
  if (isDirectory) return [dotGit];
  let raw: string;
  try {
    raw = readFileSync(dotGit, 'utf8');
  } catch {
    return [];
  }
  const match = /^gitdir:\s*(.+)$/m.exec(raw);
  if (!match) return [];
  const gitDir = path.resolve(worktreePath, (match[1] ?? '').trim());
  const dirs = [gitDir];
  const parent = path.dirname(gitDir);
  if (path.basename(parent) === 'worktrees') dirs.push(path.dirname(parent));
  return dirs;
}

/**
 * 缺省可写白名单（顺序即 argv 里的顺序）：
 *   ① 任务 worktree ② `<dataDir>/tmp` ③ `/tmp` ④ worktree 的 git 目录（与 worktree 不同路径时）。
 * 剔掉不存在的目录 —— bwrap 碰到不存在的 bind 源会**整体起不来**（整条沙箱报废），
 *   宁可少给一个洞，也不要让整条命令跑不起来；目录本来就不存在 ⇒ 本来也没东西可写。
 */
export function defaultSandboxWritableDirs(context: {
  readonly worktreePath?: string;
  readonly dataDir?: string;
}): readonly string[] {
  const candidates: string[] = [];
  const worktree = context.worktreePath;
  if (worktree) candidates.push(worktree);
  if (context.dataDir) candidates.push(path.join(context.dataDir, 'tmp'));
  candidates.push('/tmp');
  if (worktree) candidates.push(...resolveWorktreeGitDirs(worktree));
  const existing: string[] = [];
  for (const dir of candidates) {
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    existing.push(dir);
  }
  return sanitizeWritableDirs(existing);
}

/**
 * argv 是不是**已经是**本构造器产出的 bwrap 形状（幂等判定）。
 * why 需要它：调用方（真唤醒适配器）自己按沙箱形状拼好了 bwrap argv，
 *   交给进程工厂后工厂会**再裹一层** —— 两层 bwrap 意味着两套 mount / PID ns，
 *   而且内层守卫拿到的宿主 ns inode 是外层 ns 的值，判据会失真。
 *   命中 ⇒ 原样返回（不裹第二层）。
 */
export function isPidNamespaceInvocation(args: readonly string[]): boolean {
  return args.includes(PID_NAMESPACE_GUARD_ARGV0) && args.includes('--die-with-parent');
}

/**
 * 把「原命令 + 原 argv」算成「bwrap 包裹后的命令 + argv」。
 *
 * @param command 原命令（demo 模式下应是**裁决后**的那条命令）
 * @param args 原 argv —— **原样搬运，一个字节都不丢不改**
 * @param hostPidNamespace 宿主 PID namespace inode（如 `pid:[4026531836]`）
 * @param sandbox 沙箱收紧选项（缺省不传 ⇒ argv 与本单之前**逐字不变**）
 */
export function buildPidNamespaceInvocation(
  command: string,
  args: readonly string[],
  hostPidNamespace: string,
  sandbox?: PidNamespaceSandboxOptions
): PidNamespaceInvocation {
  // 幂等：已经是本构造器产出的形状 ⇒ 原样返回（别裹第二层 bwrap）。
  if (isPidNamespaceInvocation(args)) {
    return { command, args: [...args] };
  }
  const roRoot = sandbox?.roRoot === true;
  const writableDirs = roRoot
    ? sanitizeWritableDirs(
        sandbox?.writableDirs !== undefined
          ? sandbox.writableDirs
          : defaultSandboxWritableDirs({
              ...(sandbox?.worktreePath !== undefined ? { worktreePath: sandbox.worktreePath } : {}),
              ...(sandbox?.dataDir !== undefined ? { dataDir: sandbox.dataDir } : {}),
            })
      )
    : [];
  // 根挂载：只读根 ⇒ `--ro-bind / /`；否则保持原来的 `--bind / /`（逐字不变）。
  const rootArgs = roRoot ? ['--ro-bind', '/', '/'] : ['--bind', '/', '/'];
  // 白名单逐个在只读根上戳洞（放在根 bind 之后、--proc/--dev 之前 ——
  //   后者会盖掉任何指向 /proc、/dev 的 bind，白名单里也不许有它们）。
  const writableArgs = writableDirs.flatMap((dir) => ['--bind', dir, dir]);
  return {
    command: PID_NAMESPACE_BWRAP_BINARY,
    args: [
      ...BWRAP_NAMESPACE_ARGS,
      ...rootArgs,
      ...writableArgs,
      ...BWRAP_TAIL_ARGS,
      '--',
      PID_NAMESPACE_GUARD_SHELL,
      '-c',
      PID_NAMESPACE_GUARD_SCRIPT,
      PID_NAMESPACE_GUARD_ARGV0,
      hostPidNamespace,
      command,
      ...args,
    ],
  };
}

/**
 * 读宿主（= 本进程所属）的 PID namespace inode。
 * why 必须实测而不是猜：判据是「沙箱内 ns inode ≠ 宿主 ns inode」，
 *   宿主那一半只能从 `/proc/self/ns/pid` 读。
 * @throws 读不到时抛（调用方必须 fail closed，不得退回宿主直跑）。
 */
export function readHostPidNamespace(): string {
  const namespace = readlinkSync('/proc/self/ns/pid').trim();
  if (namespace.length === 0) {
    throw new Error('无法读取宿主 PID namespace（/proc/self/ns/pid 为空）');
  }
  return namespace;
}
