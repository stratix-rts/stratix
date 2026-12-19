/**
 * 文件职责：**孤儿 shell 台账 + 回收/标注例程**（@since task_1797645446676_17）——
 *   一条角色任务走到终态时，它在运行期间拉起的后代进程（worker 自己起的 shell：
 *   `sleep 600` / `npm run dev` / `setsid` 逃出进程组的后代）可能**永远不退出** ——
 *   它们继续占端口、烧 CPU，并且让「这个角色还在忙」的假象成立 ⇒
 *   **任务终态被残留活动遮蔽**（外部症状：任务已 `finished`，状态行却一直显示「等待/进行中」）。
 *
 * 本模块只提供两件事，**不做别的**：
 *   ① **台账**（{@link TaskShellLedger}）：登记每个任务在运行期间的后代进程；
 *      任务落终态时结算（{@link TaskShellLedger.settle}）：
 *      - **回收**（优先）：TERM → 有界等 → KILL → 再等 → 确认已死 ⇒ 记「已回收」；
 *      - **标注**（兜底）：收不掉 / 无权限 / 已不属本任务的 ⇒ 显式记「**非任务活动**」，
 *        从该任务的活动读数里剔除 —— **显式标注 ≠ 假装收干净**。
 *   ② **回收例程**（{@link createOrphanShellRoutine}）：周期性巡检 ——
 *      在办任务登记后代进程、终态任务结算残留（登记与结算的**事实来源由调用方注入**）。
 *
 * ============ 口径（与状态行的终态保真配套）============
 *   - **终态优先**：孤儿 shell 的存在**永不**把终态改回非终态 —— 相位只由权威 status 决定，
 *     活动读数只进附注（见 src/hud/panels/task-status-line.ts）。
 *   - **有界**：每个任务的登记条数封顶、台账任务条数封顶、附注按 TTL 淘汰（perf 硬约束：
 *     数据不许无限增长）。
 *   - **不误伤**：只碰**台账里登记过**的 pid；别人家的进程一个都不碰。
 *   - **不假装**：收不掉就是收不掉 —— 如实记「非任务活动」，绝不写「已回收」。
 *   - **平台口径**：进程探活与信号只走 POSIX（Linux 本机部署口径，见 proc-fs.ts 同款纪律）；
 *     非 POSIX 平台由注入的 ops 口自行决定行为。
 *
 * 禁止事项：
 *   1. 在这里改任务相位 —— 相位裁决归 core 状态机（core 零 IO 铁律），本模块只出活动事实；
 *   2. 扫全机进程乱杀 —— 只按台账登记过的 pid 点名；
 *   3. 把「回收失败」写成「已回收」—— 两条路径都要有断言（见 __tests__/task-shell-ledger.test.ts）。
 *
 * ============ 接线点（本单写域之外，由组合根那一侧接）============
 *   本模块是**机制**；谁在什么时候登记 / 结算，是组合根的职责（不在本单的写域内）：
 *   ① **登记**：跑任务的一侧在 worker **还活着**时把后代进程名单交进台账 ——
 *      根一死，后代被 init 收养，ppid 链就断了，名单再也抓不到（这是「先取证再杀」的老教训）。
 *      名单来源有二：transport 侧的进程树快照，或 app 侧按工作区 cwd 扫 /proc
 *      （与 task-workspace-reconcile-node.ts 的活 worker 探测同一手法）。
 *   ② **结算**：任务落终态的一侧调 `settle(taskId)`；结论经 `TaskResultEnvelope.shells`
 *      附注进状态行（见 src/hud/panels/task-status-line.ts —— 相位只由 status 决定，附注不改写它）。
 *   ③ **巡检**：`createOrphanShellRoutine` 是周期跑这两件事的例程（起停由组合根负责）。
 *
 * @since task_1797645446676_17
 */

import {
  isProcessAlive,
  PROC_ROOT,
  readProcTable,
} from './cli-transport/proc-fs';

// ============================================================================
// 类型
// ============================================================================

/** 一条被登记的后代进程（shell）。 */
export interface TrackedShell {
  /** 宿主可见 pid。 */
  readonly pid: number;
  /** 留证用：这条进程的 argv0（可空 —— 拿不到不编造）。 */
  readonly command?: string | null;
}

/** 结算后一条 shell 的处置。 */
export type ShellDisposition =
  /** 已回收：确认不再存活。 */
  | 'reclaimed'
  /** 非任务活动：显式标注为「不属于本任务的活动」，从活动读数里剔除（不假装收干净）。 */
  | 'non_task_activity';

/** 一条 shell 的处置结论（机器可读的原因码 + 人话补充）。 */
export interface ShellOutcome {
  readonly pid: number;
  readonly disposition: ShellDisposition;
  /** 机器可读的原因码（见本文件各处常量）。 */
  readonly reason: string;
}

/** 一次结算的完整结论。 */
export interface TaskShellSettlement {
  readonly taskId: string;
  /** 确认已死的（回收成功）。 */
  readonly reclaimed: readonly ShellOutcome[];
  /** 显式标注为「非任务活动」的。 */
  readonly nonTaskActivity: readonly ShellOutcome[];
  /** 结算时已经不在了（此前已退出，无需处置）。 */
  readonly alreadyGone: number;
  /** 因超过上限被丢弃的登记条数（perf：记账不静默）。 */
  readonly dropped: number;
}

/** 给状态行用的活动附注（终态不被它改写，只作附注）。 */
export interface ShellActivityAnnotation {
  /** 本次结算里回收掉的条数。 */
  readonly reclaimed: number;
  /** 本次结算里显式标注为「非任务活动」的条数。 */
  readonly nonTaskActivity: number;
}

/** 进程操作口（单测可注入；生产 = 真 /proc + process.kill）。 */
export interface ShellProcessOps {
  /** 该 pid 此刻是否还活着（僵尸算不在了 —— 僵尸不是活动）。 */
  isAlive(pid: number): boolean;
  /** 发信号；返回 false = 没发出去（无权限 / 进程已不在）。 */
  signal(pid: number, signal: 'SIGTERM' | 'SIGKILL'): boolean;
}

/** 台账造参数。 */
export interface TaskShellLedgerOptions {
  /** 进程操作口；缺省 = 真 /proc + process.kill。 */
  readonly ops?: ShellProcessOps;
  /** 日志口。 */
  readonly logger?: (line: string) => void;
  /** 每个任务最多登记多少条 shell（缺省 32；perf：单任务不许无限涨）。 */
  readonly maxShellsPerTask?: number;
  /** 台账最多跟多少个任务（缺省 256；超出淘汰最老的一条）。 */
  readonly maxTasks?: number;
  /** 附注保留时长（缺省 10 分钟；过期后不再进状态行）。 */
  readonly annotationTtlMs?: number;
  /** TERM 之后的等待上界（缺省 1500ms）。 */
  readonly termGraceMs?: number;
  /** KILL 之后的等待上界（缺省 1000ms）。 */
  readonly killGraceMs?: number;
  /** 探活轮询间隔（缺省 50ms）。 */
  readonly pollIntervalMs?: number;
  /** 时钟（缺省 Date.now）。 */
  readonly now?: () => number;
  /** 等待口（缺省 setTimeout；单测可注入即时推进）。 */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** 台账对外接口。 */
export interface TaskShellLedger {
  /** 登记某任务的后代进程；返回真正登记进去的条数（被丢弃的条数记在结算的 dropped 里）。 */
  track(taskId: string, shells: readonly TrackedShell[]): number;
  /** 结算某任务的残留 shell：能回收的回收，收不掉的显式标注为「非任务活动」。 */
  settle(taskId: string): Promise<TaskShellSettlement>;
  /** 显式标注：这些进程不属于本任务的活动（不尝试回收，只标注）。 */
  annotateNonTaskActivity(taskId: string, shells: readonly TrackedShell[], reason: string): number;
  /** 读该任务的活动附注（无 / 过期 ⇒ null）。 */
  annotationFor(taskId: string): ShellActivityAnnotation | null;
  /** 该任务当前还登记着多少条 shell。 */
  trackedCount(taskId: string): number;
  /** 当前登记中的任务 id（只读快照）。 */
  pendingTaskIds(): readonly string[];
  /** 清过期附注（返回清掉几条）。 */
  prune(): number;
}

// ============================================================================
// 原因码（机器可读；文案不塞进状态行）
// ============================================================================

/** TERM 后自行退出。 */
export const SHELL_REASON_TERMINATED = 'terminated';
/** TERM 无效，KILL 后退出。 */
export const SHELL_REASON_KILLED = 'killed';
/** 信号没发出去（无权限 / 进程已不在）⇒ 显式标注，不假装收干净。 */
export const SHELL_REASON_NOT_SIGNALABLE = 'not_signalable';
/** 两轮信号之后仍存活 ⇒ 显式标注为「非任务活动」。 */
export const SHELL_REASON_SURVIVED = 'survived';
/** 调用方显式标注（本就不属于本任务）。 */
export const SHELL_REASON_EXPLICIT = 'explicit';

// ============================================================================
// 缺省进程操作口
// ============================================================================

/** 缺省：真 /proc 探活 + process.kill 发信号。 */
export const defaultShellProcessOps: ShellProcessOps = {
  isAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    return isProcessAlive(PROC_ROOT, pid);
  },
  signal(pid: number, signal: 'SIGTERM' | 'SIGKILL'): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      // EPERM（无权限）/ ESRCH（已不在）⇒ 信号没发出去 —— 如实回 false。
      return false;
    }
  },
};

const DEFAULT_MAX_SHELLS_PER_TASK = 32;
const DEFAULT_MAX_TASKS = 256;
const DEFAULT_ANNOTATION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_TERM_GRACE_MS = 1500;
const DEFAULT_KILL_GRACE_MS = 1000;
const DEFAULT_POLL_INTERVAL_MS = 50;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

// ============================================================================
// 台账
// ============================================================================

interface TaskLedgerEntry {
  /** pid → shell（登记顺序即数组序；同 pid 后登的覆盖先登的）。 */
  readonly shells: Map<number, TrackedShell>;
  /** 登记顺序（结算按登记序点名，稳定可复现）。 */
  readonly order: number[];
  /** 因超上限被丢弃的条数。 */
  dropped: number;
}

interface AnnotationEntry {
  readonly annotation: ShellActivityAnnotation;
  readonly expiresAt: number;
}

/**
 * 造台账。
 *
 * why 状态放内存 Map：台账只服务**本进程在跑的这一轮**（跨重启的孤儿由既有对账通道管，
 * 见 task-workspace-reconcile.ts）—— 进程一重启，残留进程早就不属任何在跑的任务了。
 */
export function createTaskShellLedger(options: TaskShellLedgerOptions = {}): TaskShellLedger {
  const ops = options.ops ?? defaultShellProcessOps;
  const logger = options.logger ?? ((): void => undefined);
  const maxShellsPerTask = options.maxShellsPerTask ?? DEFAULT_MAX_SHELLS_PER_TASK;
  const maxTasks = options.maxTasks ?? DEFAULT_MAX_TASKS;
  const annotationTtlMs = options.annotationTtlMs ?? DEFAULT_ANNOTATION_TTL_MS;
  const termGraceMs = options.termGraceMs ?? DEFAULT_TERM_GRACE_MS;
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;

  /** taskId → 登记中的 shell。 */
  const entries = new Map<string, TaskLedgerEntry>();
  /** taskId → 活动附注（带 TTL）。 */
  const annotations = new Map<string, AnnotationEntry>();

  const entryOf = (taskId: string): TaskLedgerEntry => {
    const existing = entries.get(taskId);
    if (existing !== undefined) return existing;
    const created: TaskLedgerEntry = { shells: new Map(), order: [], dropped: 0 };
    entries.set(taskId, created);
    // 任务条目数封顶：淘汰最老的一条（Map 保插入序 ⇒ 第一个键就是最老的）。
    while (entries.size > maxTasks) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      const evicted = oldest.value;
      entries.delete(evicted);
      logger(`[task-shell] 台账条目超上限，淘汰最老任务 ${evicted}`);
    }
    return created;
  };

  const writeAnnotation = (taskId: string, annotation: ShellActivityAnnotation): void => {
    annotations.set(taskId, { annotation, expiresAt: now() + annotationTtlMs });
    // 附注条目同样封顶（防 annotationTtlMs 很长时无限涨）。
    while (annotations.size > maxTasks) {
      const oldest = annotations.keys().next();
      if (oldest.done) break;
      annotations.delete(oldest.value);
    }
  };

  /** 有界等待：轮询探活，到点仍未死 ⇒ false。 */
  const waitUntilGone = async (pid: number, graceMs: number): Promise<boolean> => {
    if (graceMs <= 0) return !ops.isAlive(pid);
    const deadline = now() + graceMs;
    for (;;) {
      if (!ops.isAlive(pid)) return true;
      if (now() >= deadline) return false;
      await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - now())));
    }
  };

  const reclaim = async (shell: TrackedShell): Promise<ShellOutcome> => {
    if (!ops.signal(shell.pid, 'SIGTERM')) {
      // 信号没发出去 ⇒ 收不掉 —— 如实标注，不写「已回收」。
      return { pid: shell.pid, disposition: 'non_task_activity', reason: SHELL_REASON_NOT_SIGNALABLE };
    }
    if (await waitUntilGone(shell.pid, termGraceMs)) {
      return { pid: shell.pid, disposition: 'reclaimed', reason: SHELL_REASON_TERMINATED };
    }
    if (!ops.signal(shell.pid, 'SIGKILL')) {
      return { pid: shell.pid, disposition: 'non_task_activity', reason: SHELL_REASON_NOT_SIGNALABLE };
    }
    if (await waitUntilGone(shell.pid, killGraceMs)) {
      return { pid: shell.pid, disposition: 'reclaimed', reason: SHELL_REASON_KILLED };
    }
    // 收不掉就是收不掉 —— 显式标注为「非任务活动」，绝不冒充已回收。
    return { pid: shell.pid, disposition: 'non_task_activity', reason: SHELL_REASON_SURVIVED };
  };

  return {
    track(taskId: string, shells: readonly TrackedShell[]): number {
      const entry = entryOf(taskId);
      let tracked = 0;
      for (const shell of shells) {
        if (!Number.isInteger(shell.pid) || shell.pid <= 0) continue;
        if (entry.shells.has(shell.pid)) continue;
        if (entry.order.length >= maxShellsPerTask) {
          entry.dropped += 1;
          continue;
        }
        entry.shells.set(shell.pid, shell);
        entry.order.push(shell.pid);
        tracked += 1;
      }
      return tracked;
    },

    async settle(taskId: string): Promise<TaskShellSettlement> {
      const entry = entries.get(taskId);
      const shells = entry === undefined
        ? []
        : entry.order.map((pid) => entry.shells.get(pid)).filter((item): item is TrackedShell => item !== undefined);
      // 结算即出账：登记清空（同一批残留只结算一次）。
      entries.delete(taskId);

      const reclaimed: ShellOutcome[] = [];
      const nonTaskActivity: ShellOutcome[] = [];
      let alreadyGone = 0;
      for (const shell of shells) {
        if (!ops.isAlive(shell.pid)) {
          alreadyGone += 1;
          continue;
        }
        const outcome = await reclaim(shell);
        if (outcome.disposition === 'reclaimed') reclaimed.push(outcome);
        else nonTaskActivity.push(outcome);
      }
      const dropped = entry?.dropped ?? 0;
      const settlement: TaskShellSettlement = { taskId, reclaimed, nonTaskActivity, alreadyGone, dropped };
      writeAnnotation(taskId, { reclaimed: reclaimed.length, nonTaskActivity: nonTaskActivity.length });
      logger(
        `[task-shell] 任务 ${taskId} 残留结算：回收 ${reclaimed.length} 条 / ` +
          `非任务活动 ${nonTaskActivity.length} 条 / 已不在 ${alreadyGone} 条 / 丢弃 ${dropped} 条`
      );
      return settlement;
    },

    annotateNonTaskActivity(taskId: string, shells: readonly TrackedShell[], reason: string): number {
      let annotated = 0;
      for (const shell of shells) {
        if (!Number.isInteger(shell.pid) || shell.pid <= 0) continue;
        annotated += 1;
      }
      // why **不进**回收名册：被显式标注的进程**本就不属本任务**（非任务活动）——
      //   把它塞进回收名册，等于让后面的结算去杀一条「不是我们的」进程（误伤面）。
      //   标注只改附注（读数层），不动回收面（写面）。
      const existing = annotations.get(taskId);
      writeAnnotation(taskId, {
        reclaimed: existing?.annotation.reclaimed ?? 0,
        nonTaskActivity: (existing?.annotation.nonTaskActivity ?? 0) + annotated,
      });
      logger(
        `[task-shell] 任务 ${taskId}：显式标注 ${annotated} 条非任务活动（${reason}）`
      );
      return annotated;
    },

    annotationFor(taskId: string): ShellActivityAnnotation | null {
      const entry = annotations.get(taskId);
      if (entry === undefined) return null;
      if (entry.expiresAt <= now()) {
        annotations.delete(taskId);
        return null;
      }
      return entry.annotation;
    },

    trackedCount(taskId: string): number {
      return entries.get(taskId)?.order.length ?? 0;
    },

    pendingTaskIds(): readonly string[] {
      return [...entries.keys()];
    },

    prune(): number {
      let removed = 0;
      for (const [taskId, entry] of [...annotations.entries()]) {
        if (entry.expiresAt <= now()) {
          annotations.delete(taskId);
          removed += 1;
        }
      }
      return removed;
    },
  };
}

// ============================================================================
// 进程内台账单例
// ============================================================================

/**
 * 进程内台账单例（app 层共用一份）。
 *
 * why 是单例：台账的登记方（跑任务的一侧）与结算方（收尾的一侧）在同一个进程里，
 *   两侧必须看到同一本账 —— 各造一份就等于没有账。
 *   单测用 {@link createTaskShellLedger} 造隔离实例（不碰这份单例）。
 */
export const taskShellLedger: TaskShellLedger = createTaskShellLedger();

// ============================================================================
// 回收例程
// ============================================================================

/** 一条在办任务及其 worker 根 pid（事实由调用方给 —— 本模块不查库、不认角色）。 */
export interface InFlightWorker {
  readonly taskId: string;
  /** worker 主进程的 pid（可空 —— 探不到就没有后代可登记）。 */
  readonly rootPid: number | null;
}

/** 回收例程的依赖（事实来源全部注入 —— 本模块零 IO 读库）。 */
export interface OrphanShellRoutineDeps {
  readonly ledger: TaskShellLedger;
  /** 在办任务清单（要登记后代进程的）。 */
  readonly listInFlightWorkers: () => Promise<readonly InFlightWorker[]> | readonly InFlightWorker[];
  /** 已终态任务清单（要结算残留的）。 */
  readonly listSettledTasks: () => Promise<readonly string[]> | readonly string[];
  /** 取某根 pid 下的后代 pid（缺省 = 读 /proc 的 ppid 树）。 */
  readonly listDescendants?: (rootPid: number) => readonly number[];
  /** 日志口。 */
  readonly logger?: (line: string) => void;
  /** 巡检间隔（缺省 30s；perf：巡检不许太密）。 */
  readonly intervalMs?: number;
}

/** 一次巡检的读数。 */
export interface OrphanShellSweepReport {
  /** 本次登记进去的后代进程条数。 */
  readonly tracked: number;
  /** 本次结算的任务数。 */
  readonly settled: number;
  /** 累计回收条数。 */
  readonly reclaimed: number;
  /** 累计显式标注为「非任务活动」的条数。 */
  readonly nonTaskActivity: number;
}

/** 回收例程。 */
export interface OrphanShellRoutine {
  /** 起巡检（幂等：已在跑 ⇒ no-op）。 */
  start(): void;
  /** 停巡检（幂等）。 */
  stop(): void;
  /** 手动跑一轮（测试与接线自检用）。 */
  sweepOnce(): Promise<OrphanShellSweepReport>;
}

/**
 * 取某根 pid 下的全部后代 pid（读 /proc 的 ppid 树）。
 *
 * why 自己走一遍树：proc-reaper 的 collectDescendants 是**收割**用的私有实现（它按 pgrp 分组
 * 发信号），本例程只要**名单**（登记进台账）—— 解析口径复用 proc-fs 的 readProcTable
 * （/proc 解析的单一事实源），不另写一份 stat 解析。
 */
export function listDescendantPids(rootPid: number, procRoot: string = PROC_ROOT): readonly number[] {
  if (!Number.isInteger(rootPid) || rootPid <= 0) return [];
  const table = readProcTable(procRoot);
  const childrenOf = new Map<number, number[]>();
  for (const entry of table.values()) {
    const siblings = childrenOf.get(entry.ppid);
    if (siblings === undefined) childrenOf.set(entry.ppid, [entry.pid]);
    else siblings.push(entry.pid);
  }
  const seen = new Set<number>([rootPid]);
  const queue = [rootPid];
  const result: number[] = [];
  while (queue.length > 0) {
    const current = queue.shift() as number;
    for (const child of childrenOf.get(current) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      result.push(child);
      queue.push(child);
    }
  }
  return result;
}

/**
 * 造回收例程：周期性巡检 ——
 *   ① 在办任务：把 worker 的后代进程登记进台账（**趁根还活着**登记 ——
 *      根一死，后代被 init 收养，ppid 链就断了，名单再也抓不到）；
 *   ② 已终态任务：结算残留（能回收的回收，收不掉的显式标注为「非任务活动」）。
 *
 * why 登记与结算分两拍：登记必须在根存活时做（名单窗口），结算可以在根死后做（只剩 pid）。
 */
export function createOrphanShellRoutine(deps: OrphanShellRoutineDeps): OrphanShellRoutine {
  const logger = deps.logger ?? ((): void => undefined);
  const intervalMs = deps.intervalMs ?? 30_000;
  const listDescendants = deps.listDescendants
    ?? ((rootPid: number): readonly number[] => listDescendantPids(rootPid));

  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;

  const sweepOnce = async (): Promise<OrphanShellSweepReport> => {
    let tracked = 0;
    let settled = 0;
    let reclaimed = 0;
    let nonTaskActivity = 0;

    const inFlight = await deps.listInFlightWorkers();
    for (const worker of inFlight) {
      if (worker.rootPid === null) continue;
      const pids = listDescendants(worker.rootPid);
      if (pids.length === 0) continue;
      tracked += deps.ledger.track(
        worker.taskId,
        pids.map((pid) => ({ pid, command: null })),
      );
    }

    const settledTasks = await deps.listSettledTasks();
    for (const taskId of settledTasks) {
      if (deps.ledger.trackedCount(taskId) === 0) continue;
      const settlement = await deps.ledger.settle(taskId);
      settled += 1;
      reclaimed += settlement.reclaimed.length;
      nonTaskActivity += settlement.nonTaskActivity.length;
    }

    deps.ledger.prune();
    const report: OrphanShellSweepReport = { tracked, settled, reclaimed, nonTaskActivity };
    logger(
      `[task-shell] 巡检：登记 ${tracked} 条 / 结算 ${settled} 个任务 / ` +
        `回收 ${reclaimed} 条 / 非任务活动 ${nonTaskActivity} 条`
    );
    return report;
  };

  return {
    start(): void {
      if (running) return;
      running = true;
      timer = setInterval(() => {
        void sweepOnce().catch((error: unknown) => {
          logger(`[task-shell] 巡检失败（忽略，不影响任务面）：${String(error)}`);
        });
      }, intervalMs);
      // 巡检定时器不许吊着进程（Node 侧 unref 缺省不适用 ⇒ 显式摘掉引用）。
      if (typeof timer.unref === 'function') timer.unref();
    },
    stop(): void {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      running = false;
    },
    sweepOnce,
  };
}
