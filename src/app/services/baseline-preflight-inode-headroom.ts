/**
 * 文件职责：**assign 基线预检临时 worktree 的 tmpfs inode 余量探测**（@since
 *   mission_1798580513017_12 · task_1798585993122_3）—— 建 `stratix-baseline-preflight-*`
 *   临时目录**之前**判定「落点还剩不剩得下一次检出的 inode」。
 *
 * 事故形状（2026-12-30 05:36 实证）：`/tmp` 是 tmpfs，inode 上限 1,048,576；测试夹具与
 *   jest 缓存长期只建不删，用到 1,043,044（余 5,532）。assign 基线预检要
 *   `git worktree add` 一个完整检出（每个文件一个 inode）⇒ 半途 ENOSPC；旧路径把它包成
 *   `baseline_preflight_unavailable` + 「确认基线是可用 git 仓库、base_ref 可解析」的提示 ——
 *   读回执的人以为基线坏了，真实原因（tmpfs inode 打满）对读的人不可见，预检无声死亡。
 *
 * 口径（与 `./task-delivery-base-stale-disk.ts` 的字节级预检同一纪律，维度换成 inode）：
 *   ① **只拦明确读数**：探测拿到 `ffree < minFreeInodes` 才判 `short`；探测本身失败或文件系统
 *      不上报 inode 总数（`files <= 0`，部分 FUSE / 网络盘）⇒ `unknown`，**不拦**，照旧走原路径
 *      （探测是加法，不能把原来能过的派单拦下来）；
 *   ② **阈值是常量不是参数**：20,000 是一次中型仓检出（本仓约 6k 文件）的 3 倍余量；
 *      没有具名消费者需要改它，所以不开 env / 入参（omakase：缺省即最佳实践）；
 *   ③ **人话与结构化分开**：`describeTmpfsInodeShort` 给读回执的人，`TmpfsInodeReading` 的
 *      数字进 `details` 给编排脚本 —— 两侧引用同一份读数。
 */

import { promises as fs } from 'fs';

/** 分类码：基线预检落点 tmpfs inode 余量不足 —— 明确拒绝，不给「半途 ENOSPC」的机会。 */
export const TMPFS_INODE_SHORT_CODE = 'tmpfs_inode_short';

/**
 * 派单基线预检要求的 tmpfs 最少空闲 inode（缺省值，不开放配置）。
 * why 20,000：一次 `git worktree add` 检出本仓约 6k 文件 + `prepareWorktreeIgnoredFiles`
 *   可能带入的被忽略文件 + 预检命令自身的临时写入；20k ≈ 3 倍余量，低于它宁可拒绝。
 */
export const BASELINE_PREFLIGHT_MIN_FREE_INODES = 20_000;

/** 一次落点 inode 读数（`statfs(2)` 的 `f_files` / `f_ffree` 两列，等价 `df -i` 的 Inodes / 可用I）。 */
export interface TmpfsInodeReading {
  readonly root: string;
  /** 空闲 inode 数（statfs `f_ffree`）。 */
  readonly freeInodes: number;
  /** inode 总数（statfs `f_files`）；文件系统不上报时为 null。 */
  readonly totalInodes: number | null;
}

/** 余量判定（三种出口，互斥）。 */
export type TmpfsInodeVerdict =
  | { readonly verdict: 'ok'; readonly reading: TmpfsInodeReading }
  | { readonly verdict: 'short'; readonly reading: TmpfsInodeReading }
  | { readonly verdict: 'unknown'; readonly cause: string };

export interface TmpfsInodeHeadroomInput {
  /** 落点根（生产实现传 `os.tmpdir()`）。 */
  readonly root: string;
  /** 阈值（缺省 `BASELINE_PREFLIGHT_MIN_FREE_INODES`；测试注入用）。 */
  readonly minFreeInodes?: number;
  /** 落点 inode 读数探测（生产实现包 `fs.statfs`；测试注入假读数）。 */
  readonly statFreeInodes?: (root: string) => Promise<TmpfsInodeReading | null>;
}

/**
 * 真读一次落点的 inode 余量。读不到（落点不存在 / 权限 / 文件系统不上报 inode 总数）⇒ null，
 * 调用方按 `unknown` 处理 —— 探测失败绝不能成为拒绝派单的理由。
 */
export async function readTmpfsInodeReading(root: string): Promise<TmpfsInodeReading | null> {
  try {
    const stats = await fs.statfs(root);
    if (!Number.isFinite(stats.files) || stats.files <= 0) return null;
    if (!Number.isFinite(stats.ffree)) return null;
    return { root, freeInodes: stats.ffree, totalInodes: stats.files };
  } catch {
    return null;
  }
}

/** 判定：读数为 null ⇒ unknown；freeInodes < minFreeInodes ⇒ short；否则 ok。 */
export async function judgeTmpfsInodeHeadroom(
  input: TmpfsInodeHeadroomInput,
): Promise<TmpfsInodeVerdict> {
  const minFreeInodes = input.minFreeInodes ?? BASELINE_PREFLIGHT_MIN_FREE_INODES;
  const statFreeInodes = input.statFreeInodes ?? readTmpfsInodeReading;
  const reading = await statFreeInodes(input.root);
  if (!reading) {
    return { verdict: 'unknown', cause: `落点 ${input.root} 读不到 inode 余量（探测失败或文件系统不上报 inode 总数）` };
  }
  if (!Number.isFinite(reading.freeInodes)) {
    return { verdict: 'unknown', cause: `落点 ${input.root} 的 inode 余量读数不是有限数（${String(reading.freeInodes)}）` };
  }
  if (reading.freeInodes < minFreeInodes) return { verdict: 'short', reading };
  return { verdict: 'ok', reading };
}

function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

/** inode 余量不足的人话一行：哪里满、剩多少、差多少、为什么半途 ENOSPC。 */
export function describeTmpfsInodeShort(reading: TmpfsInodeReading, minFreeInodes: number): string {
  const total = reading.totalInodes === null
    ? '总数未知'
    : `上限 ${formatCount(reading.totalInodes)}`;
  return `基线预检临时目录落点 ${reading.root} 的 tmpfs inode 余量不足：可用 ${formatCount(reading.freeInodes)}` +
    `（${total}）< 阈值 ${formatCount(minFreeInodes)}；git worktree add 要给检出的每个文件分配一个 inode，` +
    '余量不足会在半途 ENOSPC 失败';
}

/** 清理指引（给人看的 hint；只指路，不替人删任何东西）。 */
export function tmpfsInodeCleanupHint(reading: TmpfsInodeReading): string {
  return `先 \`df -i ${reading.root}\` 复核读数；再清理 ${reading.root} 下确认归属的残留 —— ` +
    '本仓测试夹具与预检留下的 stratix-* mkdtemp 目录、jest 缓存（jest_*）、node-compile-cache；' +
    '归属不明的目录不要删。清完余量回到阈值以上再重新派单（本次零副作用，没有建任何临时目录）';
}
