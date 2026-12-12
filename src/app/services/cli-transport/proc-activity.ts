/**
 * 文件职责：子进程活跃探测口的**真实**实现（@since task_1797063003098_3）——
 *   读 Linux `/proc` 对「以指定 pid 为根的进程树」拍快照：根还活着吗 + 名下有几只
 *   **活的直接子进程**（排除僵尸）。runtime 拿这份快照裁决「静默是否豁免」。
 * 输入：一个 pid（CLI 主进程）。
 * 输出：ProcessTreeSnapshot（rootAlive / activeChildren）；探测不了 ⇒ null（= 不豁免）。
 * 禁止事项：
 *   1. 引第三方依赖 —— 只用 Node 内置 fs / process.kill(pid, 0)（与 node-process.ts 同一纪律）；
 *   2. 抛错 —— 探测是**增强**不是依赖，任何 IO 意外都按「探测不了」交 null，
 *      让空闲看门狗回落到「真静默按时杀」的既有口径（fail closed，绝不因探测挂掉而漏杀）；
 *   3. 在这里做业务判断（该不该杀）—— 裁决归 runtime，这里只出快照。
 *
 * 为什么数「直接子进程」就够（task_1797063003098_3 的根因）：
 *   委派型 worker 的子代理是 driver 主进程 spawn 出来的**直接子进程**（claude -p / npx dsh …）。
 *   主进程等它们回报期间 stdout 一行不出 —— 旧判定只看输出流，把「有活 progeny 的静默」
 *   误判成挂死。子进程自己再拉的孙进程不数：那些由子代理自己负责，主进程只要还有活的
 *   直接子进程，就说明它还在等活、不是挂死。
 *
 * 为什么排除僵尸（state === 'Z'）：僵尸只剩一条退出登记，主进程若卡在「收尸不了」
 *   的挂死态，子进程表里躺着的就是僵尸 —— 数进去会把真挂死豁免掉（门禁不许放宽）。
 *
 * 平台口径：**仅 Linux 本机部署**（合同写明）。非 Linux 恒「探测不了」（null ⇒ 不豁免）。
 *
 * @since task_1797063003098_3
 */

import { readdirSync, readFileSync } from 'fs';

import type { ChildProcessActivityProbe, ProcessTreeSnapshot } from './transport';

/** /proc 的挂载点（常量提出来的唯一目的：测试里可以指着它说话）。 */
export const PROC_ROOT = '/proc';

/**
 * 从 /proc/<pid>/stat 抽出 ppid 与 state。
 * why 自己切而不是 split(' ')：comm 字段是括号包起来的进程名，**可以含空格甚至括号**
 *   （例如 `claude (wor)ker`）—— 唯一稳定的锚是**最后一个 `)`**，它后面才是
 *   `state ppid pgrp …`（proc(5) 的字段 3 起依次排）。
 * 读不到 / 文件半截消失（进程刚好退出）⇒ null。
 */
function readStat(pid: number): { readonly state: string; readonly ppid: number } | null {
  let text: string;
  try {
    text = readFileSync(`${PROC_ROOT}/${pid}/stat`, 'utf-8');
  } catch {
    return null; // 进程刚好退出 / 权限不够 —— 一律按「读不到」处理。
  }
  const close = text.lastIndexOf(')');
  if (close === -1) return null;
  const fields = text.slice(close + 1).trim().split(' ');
  // fields[0] = state（字段 3），fields[1] = ppid（字段 4）—— 见 proc(5)：
  //   `)` 之后从 state 起数，ppid 是 state 的**下一个**字段（本机实证过一次 off-by-one）。
  const state = fields[0];
  const ppid = Number(fields[1]);
  if (state === undefined || !Number.isInteger(ppid)) return null;
  return { state, ppid };
}

/** 目标此刻活着吗：/proc 目录在 + kill(pid,0) 不报 ESRCH（EPERM = 活着但没权限探，也算活）。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return code === 'EPERM';
  }
}

/**
 * 造一个读 /proc 的子进程活跃探测口（生产实现；每拍一次快照扫一遍 /proc 顶层目录）。
 * why 每次现扫而不缓存：快照问的是「**此刻**」—— 缓存会拿上一拍的答案豁免这一拍的静默，
 *   等于变相放宽看门狗（门禁不许）。开销口径：一次快照 ≈ 一次 readdir + N 次 stat 小读，
 *   只在 idle 到点那一刻执行一次（180s 才一次），不在热路径上。
 */
export function createProcChildProcessActivityProbe(): ChildProcessActivityProbe {
  return (pid: number): ProcessTreeSnapshot | null => {
    if (process.platform !== 'linux') return null; // 仅 Linux 本机部署 —— 其余平台不豁免。
    if (!Number.isInteger(pid) || pid <= 0) return null;

    // 根死了 ⇒ 快照即时过期（CLI 主进程已退出 / pid 已消失）⇒ 不豁免（照杀）。
    // 顺序有讲究：先验根再扫子进程 —— 根都死了，子进程表没有裁决意义。
    if (!isAlive(pid)) return { rootAlive: false, activeChildren: 0 };

    let entries: string[];
    try {
      entries = readdirSync(PROC_ROOT);
    } catch {
      return null; // /proc 读不了（极端环境）⇒ 探测不了 ⇒ 不豁免。
    }

    let activeChildren = 0;
    for (const entry of entries) {
      const candidate = Number(entry);
      if (!Number.isInteger(candidate) || candidate <= 0) continue; // 非 numeric 目录跳过
      if (candidate === pid) continue; // 自己不是自己的子进程
      const stat = readStat(candidate);
      if (stat === null) continue; // 刚退出 / 读不到 —— 不数
      if (stat.ppid !== pid) continue; // 不是本根的直接子进程
      if (stat.state === 'Z') continue; // 僵尸不数（数进去会放宽门禁，见文件头）
      activeChildren += 1;
    }
    return { rootAlive: true, activeChildren };
  };
}
