/**
 * 文件职责：子进程活跃探测口的**真实**实现（@since task_1797063003098_3）——
 *   读 Linux `/proc` 对「以指定 pid 为根的进程树」拍快照：根还活着吗 + 名下有几只
 *   **活的直接子进程**（排除僵尸）。runtime 拿这份快照裁决「静默是否豁免」。
 *
 * —— 活性分级（@since task_1797427668153_26 · R2 返修）——
 *   `sleep 600` 这类**挂起型**子进程**不算活性证据**：它只说明「主进程还醒着」，
 *   不说明「有人在干活」。G2 canary（task_1797417852282_1）就是这么被拖成 364s 的：
 *   90s 到点 → 看到活着的 `sleep 600` → 顺延 → 一路顺延到静默预算顶（4 × 90s）才判死。
 *   分级口径（两条都满足其一即判「挂起」）：
 *     ① 可执行名 / cmdline 命中挂起型词表（sleep / wait / pause / tail / idle 一类）；
 *     ② 零 CPU 时间的纯延时进程（已静置 ≥ 一个空闲窗口仍没烧过一个 tick）。
 *   产出型子进程照旧算证据。
 *
 * 输入：一个 pid（CLI 主进程）+ 可选上下文（空闲窗口 —— 判据②需要它）。
 * 输出：ProcessTreeSnapshot（rootAlive / activeChildren [/ productiveChildren / suspendedChildren]）；
 *   探测不了 ⇒ null（= 不豁免）。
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

import { readFileSync } from 'fs';

import {
  CLOCK_TICKS_PER_SECOND,
  isProcessAlive,
  PROC_ROOT,
  readProcCmdline,
  readProcStat,
  readProcTable,
  readSystemUptimeSeconds,
  type ProcStat,
} from './proc-fs';
import type {
  ActivityProbeContext,
  ChildProcessActivityProbe,
  ProcessTreeSnapshot,
} from './transport';

/** /proc 的挂载点（常量提出来的唯一目的：测试里可以指着它说话）。 */
export { PROC_ROOT };

/**
 * **挂起型**可执行名词表（@since task_1797427668153_26）。
 * why 是白名单而不是黑名单：词表外的命令一律按「产出型」算（不误杀真在干活的）。
 *   - sleep：延时占位（G2 canary 的 `sleep 600` 就是它）；
 *   - wait：等子进程（coreutils wait）；
 *   - pause：非交互式暂停；
 *   - tail：跟文件（-f 时纯挂起）；
 *   - idle：空转保活。
 */
const SUSPEND_EXECUTABLES: ReadonlySet<string> = new Set([
  'sleep',
  'wait',
  'pause',
  'tail',
  'idle',
]);

/**
 * **壳类包装器**（@since task_1797427668153_26）——
 *   它们的 cmdline 里出现挂起型命令词时也算挂起（`sh -c 'sleep 600'` / `timeout 600 sleep 5`）。
 * why 只认这些壳：CLI 的 argv 里可能带**自然语言提示词**（`claude -p "please sleep a while"`）
 *   —— 若对任意 cmdline 做词匹配，提示词里的「sleep」会把真在干活的 CLI 误判成挂起 ⇒ 误杀。
 *   限定在壳类包装器上，误判面被压到「包装器自己就在跑一条挂起命令」这一种。
 */
const SHELL_WRAPPERS: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'dash',
  'zsh',
  'ksh',
  'env',
  'nohup',
  'timeout',
  'setsid',
]);

/** 一个子进程的活性分级。 */
type ChildActivity = 'productive' | 'suspended' | 'unknown';

/** 取可执行名的 basename（`/usr/bin/sleep` → `sleep`；带引号也剥掉）。 */
function executableName(argv0: string): string {
  const trimmed = argv0.replace(/^["']|["']$/g, '');
  const slash = trimmed.lastIndexOf('/');
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

/**
 * 给一个子进程做活性分级（@since task_1797427668153_26）。
 *
 * 口径（两条都满足其一即「挂起」）：
 *   ① 词表命中：可执行名在挂起型词表里；或它是壳类包装器且 cmdline 里出现挂起型命令词；
 *   ② 纯延时：CPU 时间恒为 0（utime + stime = 0）**且**已静置 ≥ `minDelayMs`。
 *
 * why ②要带「静置时长」：刚起来的进程 CPU 时间也可能是 0（还没被调度）——
 *   不看时长会把「刚启动、正在干活」的 worker 误判成挂起（那就变成误杀了）。
 *
 * 读不到 cmdline 且算不出 CPU ⇒ 'unknown'（**不编造**）；调用方按 fail closed 处理
 *   （unknown 不算活性证据）。
 */
export function classifyChildActivity(
  procRoot: string,
  pid: number,
  stat: ProcStat | null,
  uptimeSeconds: number | null,
  minDelayMs: number
): ChildActivity {
  const cmdline = readProcCmdline(procRoot, pid);
  if (cmdline !== null && cmdline.length > 0) {
    const argv0 = executableName(cmdline[0] as string);
    if (SUSPEND_EXECUTABLES.has(argv0)) return 'suspended';
    if (SHELL_WRAPPERS.has(argv0)) {
      for (const token of cmdline.slice(1)) {
        // 壳的 `-c` 参数是一整串命令（`sleep 600`）—— 按空白切出第一个词再比。
        for (const word of token.split(/\s+/)) {
          if (word.length === 0) continue;
          if (SUSPEND_EXECUTABLES.has(executableName(word))) return 'suspended';
        }
      }
    }
    // 词表没命中 ⇒ 仍可能是纯延时进程（`tail` 不在词表但 `cat <fifo>` 之类可能零 CPU）。
    if (isPureDelay(stat, uptimeSeconds, minDelayMs)) return 'suspended';
    return 'productive';
  }
  // cmdline 读不到（进程刚退出 / 内核线程 / 权限）⇒ 只能靠 CPU 判。
  if (isPureDelay(stat, uptimeSeconds, minDelayMs)) return 'suspended';
  return 'unknown';
}

/**
 * 纯延时进程判定：CPU 时间恒为 0 且已静置 ≥ `minDelayMs`。
 * why 要「已静置」：进程启动那一瞬间 CPU 时间也是 0。
 */
function isPureDelay(
  stat: ProcStat | null,
  uptimeSeconds: number | null,
  minDelayMs: number
): boolean {
  if (stat === null || uptimeSeconds === null) return false;
  if (stat.utime + stat.stime !== 0) return false;
  const startedAtSeconds = stat.starttime / CLOCK_TICKS_PER_SECOND;
  const elapsedMs = (uptimeSeconds - startedAtSeconds) * 1000;
  return elapsedMs >= minDelayMs;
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
 *
 * ===== 分级字段的产地（@since task_1797427668153_26）=====
 * `productiveChildren` / `suspendedChildren` **只在真 /proc 上产出**：
 *   伪 /proc 根是单测夹具（只放最小 stat 行，没有 cmdline / CPU 字段）⇒ 分级不可判 ⇒
 *   字段**缺席**（undefined）⇒ 看门狗沿用既有口径（既有夹具断言逐字不变）。
 */
export function createProcChildProcessActivityProbe(
  options: ProcActivityProbeOptions = {}
): ChildProcessActivityProbe {
  const root = options.procRoot ?? PROC_ROOT;
  const isFakeRoot = root !== PROC_ROOT;
  return (pid: number, context?: ActivityProbeContext): ProcessTreeSnapshot | null => {
    if (!isFakeRoot && process.platform !== 'linux') return null; // 仅 Linux 本机部署 —— 其余平台不豁免。
    if (!Number.isInteger(pid) || pid <= 0) return null;

    // 根死了 ⇒ 快照即时过期（CLI 主进程已退出 / pid 已消失）⇒ 不豁免（照杀）。
    // 顺序有讲究：先验根再扫子进程 —— 根都死了，子进程表没有裁决意义。
    if (!isFakeRoot && !isProcessAlive(root, pid)) {
      return { rootAlive: false, activeChildren: 0 };
    }

    const table = readProcTable(root);
    const ppidOf = new Map<number, number>();
    const stateOf = new Map<number, string>();
    const directChildren: number[] = [];
    for (const entry of table.values()) {
      if (entry.pid === pid) continue; // 自己不是自己的子进程
      ppidOf.set(entry.pid, entry.ppid);
      stateOf.set(entry.pid, entry.state);
      if (entry.ppid === pid && entry.state !== 'Z') directChildren.push(entry.pid);
    }

    // 根的存活（伪 /proc 根下没有宿主 pid 可 kill ⇒ 按 stat 目录在不在判）。
    if (isFakeRoot) {
      const own = readProcStat(root, pid);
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

    // 豁免证据集合（非沙箱 = 根的直接子进程；沙箱 = worker 的直接子进程）。
    const evidencePids: number[] = [];
    if (workerPid === null) {
      evidencePids.push(...directChildren);
    } else {
      for (const [candidate, parent] of ppidOf) {
        if (parent !== workerPid) continue; // 不是 worker 的直接子进程
        if (stateOf.get(candidate) === 'Z') continue; // 僵尸不数
        evidencePids.push(candidate);
      }
    }

    if (isFakeRoot) {
      // 伪 /proc 根：分级不可判（夹具没有 cmdline / CPU 字段）⇒ **不产出分级字段**
      //   ⇒ 既有夹具的快照形状逐字不变（`toEqual({rootAlive, activeChildren})` 仍过）。
      return { rootAlive: true, activeChildren: evidencePids.length };
    }

    // —— 活性分级（@since task_1797427668153_26）——
    //   零 CPU 时间的纯延时进程要「已静置 ≥ 一个空闲窗口」才判挂起 ⇒ 需要空闲窗口。
    const minDelayMs = context?.idleWindowMs ?? 30_000;
    const uptimeSeconds = readSystemUptimeSeconds(root);
    let productive = 0;
    let suspended = 0;
    for (const child of evidencePids) {
      const verdict = classifyChildActivity(
        root,
        child,
        table.get(child) ?? null,
        uptimeSeconds,
        minDelayMs
      );
      // 'unknown'（读不到 cmdline 且算不出 CPU）⇒ 不算活性证据（fail closed：
      //   证据不足时不豁免 —— 真静默必须按时杀）。
      if (verdict === 'productive') productive += 1;
      else suspended += 1;
    }
    return {
      rootAlive: true,
      activeChildren: evidencePids.length,
      productiveChildren: productive,
      suspendedChildren: suspended,
    };
  };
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
