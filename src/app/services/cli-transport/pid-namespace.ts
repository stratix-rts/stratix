/**
 * 文件职责：**默认 PID namespace 隔离**的纯 helper（@since task_244_02）——
 *   把「跑一条 CLI」这件事改写成「bwrap 包裹 + 内层守卫自检」的调用形状。
 * why 需要它：service worker 拉起的 CLI 进程与宿主共享 PID namespace，
 *   于是「谁在跑」「杀哪棵树」这类判断会串味 —— 守卫自检一失败就 fail closed。
 * 输入：原命令 + 原 argv + 宿主 PID namespace inode。
 * 输出：包裹后的 command / argv（**原 argv 一个字节都不丢不改**）。
 * 禁止事项：
 *   1. 在这里做 IO —— 唯一的 IO 是 readHostPidNamespace（读 /proc/self/ns/pid）；
 *   2. 在这里 spawn —— 本文件只算参数，落地由 node-process.ts 负责；
 *   3. 「失败就退回宿主直跑」—— **绝不**：隔离建立不起来 ⇒ 拒绝执行（fail closed）。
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
 * @since task_244_02
 */

import { readlinkSync } from 'fs';

/** bwrap 可执行文件名（走 PATH 解析；找不到 ⇒ spawn 报 ENOENT ⇒ fail closed）。 */
export const PID_NAMESPACE_BWRAP_BINARY = 'bwrap';

/**
 * bwrap 参数（**顺序即契约**：bwrap 按给出的顺序做挂载/命名空间操作）。
 * why 这个顺序：`--bind / /` 先把宿主根文件系统整棵搬进来，后面的 `--proc /proc`
 *   才能把 procfs 换成「新 PID namespace 视角」的那份。
 */
export const PID_NAMESPACE_BWRAP_ARGS: readonly string[] = Object.freeze([
  '--unshare-pid',
  '--unshare-uts',
  '--unshare-ipc',
  '--bind',
  '/',
  '/',
  '--proc',
  '/proc',
  '--dev',
  '/dev',
  '--die-with-parent',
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
});

/** 包裹后的调用形状。 */
export interface PidNamespaceInvocation {
  /** 实际要 spawn 的命令（= bwrap）。 */
  readonly command: string;
  /** 实际要 spawn 的 argv（= bwrap 参数 + 守卫 + 原命令 + 原 argv）。 */
  readonly args: readonly string[];
}

/**
 * 把「原命令 + 原 argv」算成「bwrap 包裹后的命令 + argv」。
 *
 * @param command 原命令（demo 模式下应是**裁决后**的那条命令）
 * @param args 原 argv —— **原样搬运，一个字节都不丢不改**
 * @param hostPidNamespace 宿主 PID namespace inode（如 `pid:[4026531836]`）
 */
export function buildPidNamespaceInvocation(
  command: string,
  args: readonly string[],
  hostPidNamespace: string
): PidNamespaceInvocation {
  return {
    command: PID_NAMESPACE_BWRAP_BINARY,
    args: [
      ...PID_NAMESPACE_BWRAP_ARGS,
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
