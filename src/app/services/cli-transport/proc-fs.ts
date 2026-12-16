/**
 * 文件职责：读 `/proc` 的**低层取数口**（@since task_1797427668153_26）——
 *   proc-activity.ts（活性分级）与 proc-reaper.ts（进程组收割）共用同一份解析口径。
 *
 * why 单独抽一份（而不是两处各切一遍）：`/proc/<pid>/stat` 的解析锚是**最后一个 `)`**
 *   （comm 字段可以含空格甚至括号），切错一位就会把 ppid 读成 pgrp —— 这类偏差在
 *   「数子进程」与「找子孙」两条路上都会变成误杀/漏杀。**单一事实源**。
 *
 * 禁止事项：
 *   1. 引第三方依赖（只用 fs / process.kill）；
 *   2. 抛错 —— 取数是**增强**：任何 IO 意外都交 null / 空表，让调用方按「取不到」处理。
 *
 * 平台口径：**仅 Linux 本机部署**（合同写明）。非 Linux 的调用方拿到的都是「取不到」。
 *
 * @since task_1797427668153_26
 */

import { readdirSync, readFileSync } from 'fs';

/** /proc 的挂载点（常量提出来的唯一目的：测试里可以指着它说话）。 */
export const PROC_ROOT = '/proc';

/**
 * `USER_HZ` —— `/proc/<pid>/stat` 里 utime/stime/starttime 的时间单位。
 * Linux 上 `sysconf(_SC_CLK_TCK)` 恒为 100（内核 ABI 的一部分，不是可配项）。
 */
export const CLOCK_TICKS_PER_SECOND = 100;

/** 一条进程的 `/proc/<pid>/stat` 取数。 */
export interface ProcStat {
  /** 进程状态（proc(5) 字段 3：R / S / D / Z / T …）。 */
  readonly state: string;
  /** 父进程 pid（字段 4）。 */
  readonly ppid: number;
  /** 进程组 id（字段 5）—— `kill(-pgrp)` 收割整组时要它。 */
  readonly pgrp: number;
  /** 用户态 CPU 时间（tick，字段 14）。 */
  readonly utime: number;
  /** 内核态 CPU 时间（tick，字段 15）。 */
  readonly stime: number;
  /** 启动时刻（tick，字段 22）—— 与系统 uptime 相减得「已存活多久」。 */
  readonly starttime: number;
}

/**
 * 切 `/proc/<pid>/stat`。
 * why 自己切而不是 split(' ')：comm 字段是括号包起来的进程名，**可以含空格甚至括号**
 *   （例如 `claude (wor)ker`）—— 唯一稳定的锚是**最后一个 `)`**，它后面才是
 *   `state ppid pgrp …`（proc(5) 的字段 3 起依次排）。
 * 读不到 / 文件半截消失（进程刚好退出）⇒ null。
 */
export function readProcStat(procRoot: string, pid: number): ProcStat | null {
  let text: string;
  try {
    text = readFileSync(`${procRoot}/${pid}/stat`, 'utf-8');
  } catch {
    return null; // 进程刚好退出 / 权限不够 —— 一律按「读不到」处理。
  }
  const close = text.lastIndexOf(')');
  if (close === -1) return null;
  const fields = text.slice(close + 1).trim().split(' ');
  // fields[0] = state（字段 3），fields[1] = ppid（字段 4），fields[2] = pgrp（字段 5），
  // fields[11] = utime（字段 14），fields[12] = stime（字段 15），fields[19] = starttime（字段 22）。
  const state = fields[0];
  const ppid = Number(fields[1]);
  const pgrp = Number(fields[2]);
  if (state === undefined || !Number.isInteger(ppid)) return null;
  return {
    state,
    ppid,
    pgrp: Number.isInteger(pgrp) ? pgrp : 0,
    utime: Number(fields[11]) || 0,
    stime: Number(fields[12]) || 0,
    starttime: Number(fields[19]) || 0,
  };
}

/**
 * 读 `/proc/<pid>/cmdline`（NUL 分隔的 argv）。
 * 读不到 / 是空（内核线程、僵尸）⇒ null（**不编造**）。
 */
export function readProcCmdline(procRoot: string, pid: number): readonly string[] | null {
  let text: string;
  try {
    text = readFileSync(`${procRoot}/${pid}/cmdline`, 'utf-8');
  } catch {
    return null;
  }
  const parts = text.split('\0').filter((part) => part.length > 0);
  return parts.length === 0 ? null : parts;
}

/**
 * 目标此刻**算活着**吗？
 * 口径：读得到 `/proc/<pid>/stat` 且状态**不是 Z**（僵尸只剩一条退出登记，不算活）。
 * 读不到 stat ⇒ 退回到 `kill(pid, 0)`（EPERM = 活着但没权限探，也算活）。
 */
export function isProcessAlive(procRoot: string, pid: number): boolean {
  const stat = readProcStat(procRoot, pid);
  if (stat !== null) return stat.state !== 'Z';
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'EPERM';
  }
}

/**
 * 扫一遍 `/proc` 顶层，把每个进程取成 `{pid, stat}` 表。
 * why 一次扫描收齐：找子孙（按 ppid 建树）与判存活都要全表 —— 分两趟扫会拿到
 *   两次不一致的快照（进程随时在生灭）。
 * 读不到 /proc ⇒ 空表（调用方按「取不到」处理，不编造）。
 */
export function readProcTable(
  procRoot: string
): Map<number, ProcStat & { readonly pid: number }> {
  const table = new Map<number, ProcStat & { readonly pid: number }>();
  let entries: string[];
  try {
    entries = readdirSync(procRoot);
  } catch {
    return table; // /proc 读不了（极端环境）⇒ 空表。
  }
  for (const entry of entries) {
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid <= 0) continue; // 非 numeric 目录跳过
    const stat = readProcStat(procRoot, pid);
    if (stat === null) continue; // 刚退出 / 读不到 —— 不进表
    table.set(pid, { ...stat, pid });
  }
  return table;
}

/**
 * 读 `/proc/uptime`（秒，浮点）—— 与 starttime 相减得「进程已存活多久」。
 * 读不到 ⇒ null（取不到就不判时长，绝不编造）。
 */
export function readSystemUptimeSeconds(procRoot: string): number | null {
  try {
    const text = readFileSync(`${procRoot}/uptime`, 'utf-8');
    const value = Number(text.trim().split(' ')[0]);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}
