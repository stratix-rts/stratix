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
function readStat(
  root: string,
  pid: number
): { readonly state: string; readonly ppid: number } | null {
  let text: string;
  try {
    text = readFileSync(`${root}/${pid}/stat`, 'utf-8');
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
 * 从 /proc/<pid>/status 抽出 `NSpid:`（该进程在**各层 pid namespace** 里的 pid 列表）。
 * why 需要它：沙箱形态（bwrap --unshare-pid，pid-namespace-command.ts）下，宿主看到的
 *   「主进程」是**包装器**（bwrap），它的唯一直接子进程是**命名空间里的 worker 本人**
 *   （在 ns 内是 PID 1）—— 拿这个子进程当「子代理还在干活」的证据 = 假阳性（见文件头）。
 *   `NSpid` 的**末位**就是该进程在自己那层 ns 里的 pid ⇒ 末位为 1 ⇒ 它是某个 ns 的 init。
 * 读不到（内核没开 CONFIG_PID_NS / 进程刚退出）⇒ null（当作「不是 ns init」处理）。
 */
function readNspid(root: string, pid: number): readonly number[] | null {
  let text: string;
  try {
    text = readFileSync(`${root}/${pid}/status`, 'utf-8');
  } catch {
    return null; // 读不到 —— 一律按「不是 ns init」处理（fail closed：照旧口径）。
  }
  const line = text.split('\n').find((row) => row.startsWith('NSpid:'));
  if (line === undefined) return null;
  const parts = line
    .slice('NSpid:'.length)
    .trim()
    .split(/\s+/)
    .map((part) => Number(part));
  if (parts.length === 0 || parts.some((part) => !Number.isInteger(part))) return null;
  return parts;
}

/** 探测口的口径参数（测试注入用；生产一律用缺省 /proc）。 */
export interface ProcActivityProbeOptions {
  /** 伪 /proc 根（单测用；缺省 = 真 /proc）。 */
  readonly procRoot?: string;
}

/**
 * 造一个读 /proc 的子进程活跃探测口（生产实现；每拍一次快照扫一遍 /proc 顶层目录）。
 * why 每次现扫而不缓存：快照问的是「**此刻**」—— 缓存会拿上一拍的答案豁免这一拍的静默，
 *   等于变相放宽看门狗（门禁不许）。开销口径：一次快照 ≈ 一次 readdir + N 次 stat 小读，
 *   只在 idle 到点那一刻执行一次（180s 才一次），不在热路径上。
 *
 * ===== 沙箱形态的盲区（@since task_1797232279463_33）=====
 * 判据是「主进程还活着 **且** 名下有活着的直接子进程 ⇒ 它在等活，不是挂死」。
 * 生产派单走的是 **bwrap 包裹 + 独立 PID namespace**（pid-namespace-command.ts）：
 *   宿主视角：bwrap（= 主进程 pid）→ 唯一直接子进程 = **命名空间里的 worker 本人**（ns 内 PID 1）。
 *   ⇒ 「有活子进程」**恒真**，与 worker 死活无关 —— 真挂死的 worker 同样被当成「子代理还在干活」，
 *   idle 判每次都**顺延** ⇒ 空闲看门狗无牙 ⇒ 任务零输出挂到硬超时才收尸。
 * 本实现的修法：**认出包装器，数对对象**。
 *   - 用 `NSpid` 末位 = 1 认出「谁是命名空间的 init」（= 真正的 worker）；
 *   - 豁免证据改成 **worker 名下的活子进程**（= 真的子代理），而不是包装器的子进程；
 *   - worker 挂死（名下无活子代理）⇒ activeChildren = 0 ⇒ 零输出照旧到点判死（idle_timeout）。
 * 非沙箱形态（非命名空间 init 的普通子进程）口径**逐字不变**（委派型 worker 的豁免照旧）。
 */
export function createProcChildProcessActivityProbe(
  options: ProcActivityProbeOptions = {}
): ChildProcessActivityProbe {
  const root = options.procRoot ?? PROC_ROOT;
  const isFakeRoot = root !== PROC_ROOT;
  return (pid: number): ProcessTreeSnapshot | null => {
    if (!isFakeRoot && process.platform !== 'linux') return null; // 仅 Linux 本机部署 —— 其余平台不豁免。
    if (!Number.isInteger(pid) || pid <= 0) return null;

    // 根死了 ⇒ 快照即时过期（CLI 主进程已退出 / pid 已消失）⇒ 不豁免（照杀）。
    // 顺序有讲究：先验根再扫子进程 —— 根都死了，子进程表没有裁决意义。
    if (!isFakeRoot && !isAlive(pid)) return { rootAlive: false, activeChildren: 0 };

    let entries: string[];
    try {
      entries = readdirSync(root);
    } catch {
      return null; // /proc 读不了（极端环境）⇒ 探测不了 ⇒ 不豁免。
    }

    // 一趟扫描收齐两样东西：每个 pid 的 ppid / state（子进程表要用），
    //   以及「谁是这个根的直接子进程」。
    const ppidOf = new Map<number, number>();
    const stateOf = new Map<number, string>();
    const directChildren: number[] = [];
    for (const entry of entries) {
      const candidate = Number(entry);
      if (!Number.isInteger(candidate) || candidate <= 0) continue; // 非 numeric 目录跳过
      if (candidate === pid) continue; // 自己不是自己的子进程
      const stat = readStat(root, candidate);
      if (stat === null) continue; // 刚退出 / 读不到 —— 不数
      ppidOf.set(candidate, stat.ppid);
      stateOf.set(candidate, stat.state);
      if (stat.ppid === pid && stat.state !== 'Z') directChildren.push(candidate);
    }

    // 根的存活（伪 /proc 根下没有宿主 pid 可 kill ⇒ 按 stat 目录在不在判）。
    if (isFakeRoot) {
      const own = readStat(root, pid);
      if (own === null || own.state === 'Z') return { rootAlive: false, activeChildren: 0 };
    }

    // —— 沙箱形态：认出「命名空间 init」= 真正的 worker ——
    //   包装器的直接子进程里，谁的 NSpid 末位是 1（= 它在自己那层 ns 里是 PID 1）？
    let workerPid: number | null = null;
    for (const child of directChildren) {
      const nspid = readNspid(root, child);
      if (nspid === null || nspid.length < 2) continue; // 不是 ns init（宿主普通子进程）
      if (nspid[nspid.length - 1] !== 1) continue;
      workerPid = child;
      break;
    }

    if (workerPid === null) {
      // 非沙箱形态：口径逐字不变 —— 数根的活直接子进程（委派型 worker 的子代理）。
      return { rootAlive: true, activeChildren: directChildren.length };
    }

    // 沙箱形态：豁免证据 = **worker 名下的活子进程**（真子代理）；worker 本人不算。
    let activeChildren = 0;
    for (const [candidate, parent] of ppidOf) {
      if (parent !== workerPid) continue; // 不是 worker 的直接子进程
      if (stateOf.get(candidate) === 'Z') continue; // 僵尸不数
      activeChildren += 1;
    }
    return { rootAlive: true, activeChildren };
  };
}
