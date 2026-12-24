/*
 * 文件职责：**工作区生命周期回收的一轮「对账 + 回收」执行器**
 *   （@since task_1798117036118_55 · mission_1798115949243_97）。
 *
 * why 单独造这一个模块：判据（`workspace-lifecycle-reclaim.ts`）与事实层
 *   （`workspace-lifecycle-reclaim-node.ts`）都到位了，但**没有一条可以对着真数据目录
 *   跑一遍的入口** —— 组合根那条路（`deps.workspaceReclaim`）在 app 层是可选注入，
 *   线上跑的是 gateway 侧另一套保留工作区回收器 ⇒ 积压清零这件事没有落脚的命令。
 *
 * what：把「一轮对账（三方一致判据）→ 一轮终态矩阵回收 → 前后盘面数字」
 *   收成一次调用，运维/父会话一条命令就能把积压清掉并拿到前后数字。
 *
 * 纪律：
 *   1. **只读盘面 / 只走既有判据**：不另造第二把尺（删盘、删分支、剪登记全交给
 *      `createNodeWorkspaceLifecycleReclaim` 那条既有路径）；
 *   2. **任务相位与编组相位由调用方注入**（真相源在 app / gateway 侧，不在本模块）；
 *   3. **失败不吞**：单条失败只记在该条结果上（reclaimed=false + error）。
 */

import { promises as fs } from 'fs';
import path from 'path';

import {
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from './task-workspace-lifecycle-node';
import { readWorkspaceLedger } from './workspace-lifecycle-ledger-node';
import {
  decideTaskWorkspaceReconcile,
  type TaskWorkspaceDriftItem,
  type TaskWorkspaceReconcilePlan,
} from './task-workspace-reconcile';
import {
  createNodeWorkspaceLifecycleReclaim,
  readWorkspaceReconciliationList,
} from './workspace-lifecycle-reclaim-node';

/** 一轮清扫的事实读口（真相源在调用方：相位来自任务库 / 编组相位来自编组库）。 */
export interface WorkspaceLifecycleSweepFacts {
  /** 任务相位（null = 查不到 ⇒ 判据按「查不到 ⇒ 跳过」处理）。 */
  readonly taskStatus: (taskId: string) => string | null | Promise<string | null>;
  /** 编组相位（awaiting_review / question ⇒ 保留现场给复核）。 */
  readonly missionPhase?: (
    taskId: string,
    missionId: string | null
  ) => string | null | Promise<string | null>;
}

/** 一轮清扫的参数。 */
export interface WorkspaceLifecycleSweepOptions {
  /** 数据目录（登记处 / 任务产物 / 台账都在它下面）。 */
  readonly dataDir: string;
  readonly facts: WorkspaceLifecycleSweepFacts;
  /** 在途租约查询（缺省 = 只信登记态 active）。 */
  readonly hasActiveLease?: (taskId: string) => boolean | Promise<boolean>;
  /**
   * 存活 worker 进程读口（缺省 = **一律当作在活**）。
   *
   * why 缺省要乐观：判不到进程存活就报「判死」是**误判**（对账里那一桶会带着
   *   「在途却判死」的结论流到人眼前）⇒ 宁可少判死：没给读口时按「还活着」算。
   */
  readonly liveWorkers?: (taskId: string) => boolean | Promise<boolean>;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
  /** 时钟（缺省 = 系统时钟）。 */
  readonly now?: () => number;
}

/** 盘面快照（活工作区数 + 占用字节）。 */
export interface WorkspaceDiskSnapshot {
  /** 盘上还活着的工作区目录数。 */
  readonly liveWorkspaces: number;
  /** 这些目录占用的字节总数。 */
  readonly bytes: number;
}

/** 一轮清扫的结果。 */
export interface WorkspaceLifecycleSweepReport {
  /** 对账（三方一致判据）的结论。 */
  readonly reconcile: TaskWorkspaceReconcilePlan;
  /** 本轮回收掉的条目。 */
  readonly reclaimed: readonly { readonly taskId: string; readonly action: string; readonly reason: string }[];
  /** 保护窗 / 在途 / 复核态 ⇒ 本轮不碰的条目。 */
  readonly protected: readonly string[];
  /** 回收后仍留在登记处的条目数。 */
  readonly remaining: number;
  /** 回收前盘面。 */
  readonly before: WorkspaceDiskSnapshot;
  /** 回收后盘面。 */
  readonly after: WorkspaceDiskSnapshot;
  /** 对账名单条数（失联工作区的进名单口径）。 */
  readonly reconciliationEntries: number;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * 目录占用字节（递归；软链不跟进去 —— 统计的是工作区自己占的盘）。
 *
 * why 不跟软链：worktree 里的 node_modules 常是指向共享检出的软链 ⇒ 跟进去会把
 *   共享依赖算成每个工作区的占用（几百份重复计数，数字失真）。
 */
export async function directoryBytes(directory: string): Promise<number> {
  let total = 0;
  const stack: string[] = [directory];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    const names = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
    for (const name of names) {
      const target = path.join(current, name.name);
      if (name.isSymbolicLink()) continue;
      if (name.isDirectory()) {
        stack.push(target);
        continue;
      }
      const stat = await fs.lstat(target).catch(() => null);
      if (stat) total += stat.size;
    }
  }
  return total;
}

/** 盘面快照：登记处里还活着的那些工作区。 */
export async function snapshotWorkspaceDisk(
  dataDir: string
): Promise<WorkspaceDiskSnapshot> {
  const registry = await readTaskWorkspaceRegistry(dataDir);
  let liveWorkspaces = 0;
  let bytes = 0;
  for (const entry of registry) {
    if (!(await pathExists(entry.directory))) continue;
    liveWorkspaces += 1;
    bytes += await directoryBytes(entry.directory);
  }
  return { liveWorkspaces, bytes };
}

/** 一轮「对账 + 回收」。 */
export async function runWorkspaceLifecycleSweep(
  options: WorkspaceLifecycleSweepOptions
): Promise<WorkspaceLifecycleSweepReport> {
  const logger = options.logger ?? ((): void => undefined);
  const before = await snapshotWorkspaceDisk(options.dataDir);

  // ① 对账轮：登记处 / 台账 / 名册 / 盘面摆到一张桌子上（三方一致判据）。
  const registry = await readTaskWorkspaceRegistry(options.dataDir);
  const ledger = await readWorkspaceLedger(options.dataDir);
  const roster: { taskId: string; status: 'running'; sessionId: null }[] = [];
  for (const entry of registry) {
    const status = await options.facts.taskStatus(entry.taskId);
    if (status === 'running') roster.push({ taskId: entry.taskId, status: 'running', sessionId: null });
  }
  const workspaces = await Promise.all(
    registry.map(async (entry) => ({
      taskId: entry.taskId,
      directory: entry.directory,
      branch: entry.branch,
      exists: await pathExists(entry.directory),
      hasWorkEvidence: false,
      evidenceKnown: false,
      registered: true,
    }))
  );
  const reconcile = decideTaskWorkspaceReconcile({
    roster,
    ledger: ledger.map((record) => ({
      taskId: record.taskId,
      path: record.path,
      branch: record.branch,
      state: record.state,
      updatedAt: record.updatedAt,
    })),
    liveWorkers: await Promise.all(
      roster.map(async (task) => ({
        taskId: task.taskId,
        sessionId: null,
        pid: null,
        alive: options.liveWorkers ? await options.liveWorkers(task.taskId) : true,
      })),
    ).then((items) => items.filter((item) => item.alive).map(({ taskId, sessionId, pid }) => ({ taskId, sessionId, pid }))),
    workspaces,
  });

  // ② 回收轮：终态矩阵（判据 + 动作同一条既有路径）。
  const port = createNodeWorkspaceLifecycleReclaim({
    dataDir: options.dataDir,
    getTaskStatus: async (taskId) => (await options.facts.taskStatus(taskId)) as never,
    ...(options.hasActiveLease ? { hasActiveLease: options.hasActiveLease } : {}),
    ...(options.facts.missionPhase ? { getMissionPhase: options.facts.missionPhase } : {}),
    ...(options.now ? { now: options.now } : {}),
    logger,
  });
  const swept = await port.sweepLeftovers();
  const after = await snapshotWorkspaceDisk(options.dataDir);
  const reclaimed = swept.lifecycleReclaimed.map((item) => ({
    taskId: item.taskId,
    action: item.action,
    reason: item.reason,
  }));
  logger(
    `[workspace-lifecycle-sweep] 对账：${JSON.stringify(reconcile.stats)}；` +
      `回收 ${reclaimed.length} 条 / 兜底 ${swept.thresholdFallback.length} 条；` +
      `盘面 ${before.liveWorkspaces} → ${after.liveWorkspaces} 个工作区，` +
      `${before.bytes} → ${after.bytes} 字节`
  );
  return {
    reconcile,
    reclaimed,
    protected: swept.protected,
    remaining: swept.remaining,
    before,
    after,
    reconciliationEntries: (await readWorkspaceReconciliationList(options.dataDir)).length,
  };
}

/** 对账判死清单（给运维看的明细；本模块只出结论，不动手）。 */
export function reconcileDeathItems(plan: TaskWorkspaceReconcilePlan): readonly TaskWorkspaceDriftItem[] {
  return plan.deaths;
}