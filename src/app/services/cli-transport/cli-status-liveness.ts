/**
 * 文件职责：**CLI 状态查询探针**（③级探活 · @since task_1797480027087_12 · mission_1797470197963_122）。
 *
 * ============ 这一级探的是什么 ============
 *   「CLI 进程此刻自己是什么状态」—— 读 /proc/<pid>/stat：
 *     - 进程还在吗（state ≠ Z）；
 *     - CPU 时间在长吗（两次探测之间 utime+stime 有增量 ⇒ 它真在烧 CPU）。
 *   why 需要它：有些 CLI 在长推理 / 长请求期间 stdout 一行不出、也没有子进程，
 *   但**它自己**还在烧 CPU —— 那是「在干活」，不是挂死。
 *
 * ============ 口径边界 ============
 *   - 「CPU 时间在长」需要**两次**采样 ⇒ 第一次探测只能给「进程还在，CPU 未知」；
 *   - 进程还在但 CPU 没长 ⇒ 交 unknown（可能在等网络 / 在等锁 —— 不是「死了」的证据）；
 *   - 非 Linux / 没 pid ⇒ 交 null（降级；这一级不提供证据）。
 *
 * 禁止事项：
 *   1. **只读** —— 只读 /proc；不发信号、不写文件；
 *   2. **不抛错** —— 任何 IO 意外都交 null / 如实的事实；
 *   3. **无界状态** —— 上次 CPU 采样按 pid 缓存，条数封顶（perf 硬约束）。
 *
 * @since task_1797480027087_12
 */

import { isProcessAlive, PROC_ROOT, readProcStat } from './proc-fs';
import type { CliStatusLiveness, CliStatusLivenessProbe } from './transport';

/** 上次 CPU 采样的缓存条数上限（perf：数据不许无限增长）。 */
const MAX_CACHED_PIDS = 64;

/** 造 CLI 状态查询探针的参数。 */
export interface CliStatusLivenessProbeOptions {
  /** 伪 /proc 根（单测用；缺省 = 真 /proc）。 */
  readonly procRoot?: string;
}

/**
 * 造一个 CLI 状态查询探针（生产实现）。
 *
 * 口径：CPU 增量按 pid 记（同一轮运行只有一个 pid，缓存条数封顶兜底异常调用方）。
 */
export function createCliStatusLivenessProbe(
  options: CliStatusLivenessProbeOptions = {}
): CliStatusLivenessProbe {
  const procRoot = options.procRoot ?? PROC_ROOT;
  /** pid → 上一次看到的 CPU tick 合计。 */
  const lastCpuTicks = new Map<number, number>();
  return (query): CliStatusLiveness | null => {
    const pid = query.pid;
    if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return null;
    const stat = readProcStat(procRoot, pid);
    const source = 'proc-stat:' + pid;
    if (stat === null) {
      // stat 读不到（进程刚退出 / 非 Linux）⇒ 退回 kill(pid, 0) 判存活；
      //   CPU 增量无从谈起 ⇒ cpuAdvanced = false（这一级只给「还在 / 不在了」）。
      const alive = isProcessAlive(procRoot, pid);
      lastCpuTicks.delete(pid);
      return { processAlive: alive, cpuAdvanced: false, source };
    }
    const cpuTicks = stat.utime + stat.stime;
    const previous = lastCpuTicks.get(pid);
    lastCpuTicks.set(pid, cpuTicks);
    while (lastCpuTicks.size > MAX_CACHED_PIDS) {
      const oldest = lastCpuTicks.keys().next();
      if (oldest.done) break;
      lastCpuTicks.delete(oldest.value);
    }
    return {
      processAlive: stat.state !== 'Z',
      cpuAdvanced: previous !== undefined && cpuTicks > previous,
      source,
    };
  };
}
