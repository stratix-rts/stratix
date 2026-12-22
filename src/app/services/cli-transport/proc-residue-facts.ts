/**
 * 文件职责：**进程残留事实**的只读小探针（task_1797909300380_12）—— 给定一个根 pid，
 *   回答「它和它的后代进程现在还有几个活着」（残留清单里「后台 worker 进程」一列的事实来源）。
 *
 * why 单独一个模块：会话结束残留清单（service/lost-session-residue.ts）要的是「这台机器上
 *   还趴着几个相关进程」的**事实**，不是收割（收割是 proc-reaper 的既有职责）；事实探针
 *   只读 `/proc`，与转出层同目录（直接 `./proc-fs` 取数），零新依赖。
 *
 * 口径（与 proc-activity 的树扫同款）：
 *   - 一次读全 `/proc` 表（readProcTable）建 pid→ppid 索引，再从根 pid 沿 ppid 边收集后代
 *     —— O(进程数)，不做逐 pid 的多次 stat 往返；
 *   - 根自己死了也算「事实拿到了」：alive=0 是合法答案（执行体没了正是要如实上报的事）；
 *   - 读不到表（非 Linux / 权限）⇒ `null` = **判不了**（清单如实标「进程事实不可得」，
 *     绝不编一个 0 冒充「没有残留」）。
 *
 * 可注入性：procRoot 缺省 `/proc`；测试注一个假根目录即可复演「后代存活 / 全灭 / 判不了」
 *   三种世界，不需要真 spawn 进程（proc-activity 的既有测试同款纪律）。
 *
 * @since task_1797909300380_12
 */

import { PROC_ROOT, readProcTable } from './proc-fs';

/** 一次进程残留事实的快照。 */
export interface ProcResidueFacts {
  /** 根 pid（探针的目标本身）。 */
  readonly rootPid: number;
  /** 根进程现在是否活着。 */
  readonly rootAlive: boolean;
  /** 活着的后代进程 pid（不含根；ppid 边从根可达且当前存活）。 */
  readonly aliveDescendantPids: readonly number[];
  /** 活着的相关进程总数（根 + 后代；一眼可读的汇总列）。 */
  readonly aliveTotal: number;
}

/** 探针的注入口（测试注假根；生产缺省 `/proc`）。 */
export interface ProcResidueFactsOptions {
  /** proc 挂载根（缺省 `PROC_ROOT`；测试注假根目录）。 */
  readonly procRoot?: string;
}

/**
 * 收「根 pid 及其后代」的存活事实（只读、一次表扫）。
 *
 * @returns 事实快照；`/proc` 表读不到（非 Linux / 权限）⇒ `null` = 判不了（如实上报，
 *   不拿「零残留」冒充事实）。
 */
export function readProcResidueFacts(
  rootPid: number,
  options: ProcResidueFactsOptions = {},
): ProcResidueFacts | null {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return null;
  const procRoot = options.procRoot ?? PROC_ROOT;
  // 一次读全表：pid → stat（读不了 ⇒ 空表；真根上空表 = 判不了 ⇒ null，不冒充「零残留」）。
  const table = readProcTable(procRoot);
  if (table.size === 0) return null;
  const parentOf = table; // Map<pid, stat>（stat.ppid 就在值里，直接当父边索引用）。

  // 从根沿 ppid 边收集后代（环防护：访问过的不重入）。
  const aliveDescendantPids: number[] = [];
  const visited = new Set<number>([rootPid]);
  const stack = [rootPid];
  while (stack.length > 0) {
    const current = stack.pop() as number;
    for (const [pid, stat] of parentOf) {
      if (stat.ppid !== current || visited.has(pid)) continue;
      visited.add(pid);
      aliveDescendantPids.push(pid);
      stack.push(pid);
    }
  }

  // 根存活与后代收集**同一次表快照**判（task_1797912527121_21 返修）：不走 isProcessAlive
  //   —— 它在读不到 stat 时回退 process.kill 探**真机**进程表，会把注入的假 procRoot
  //   打穿到真根（假世界里 pid 恰好真机存在 ⇒ 误判活）。表里在且非 Z ⇒ 活；不在 ⇒ 死。
  const rootStat = table.get(rootPid);
  const rootAlive = rootStat !== undefined && rootStat.state !== 'Z';
  return {
    rootPid,
    rootAlive,
    aliveDescendantPids,
    aliveTotal: (rootAlive ? 1 : 0) + aliveDescendantPids.length,
  };
}
