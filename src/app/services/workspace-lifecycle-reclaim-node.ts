/**
 * 生命周期回收的 Node 实现（事实 + 动作）。
 *
 * 职责分层（@since task_1797234245337_42 / mission_1797125675369_6）：
 *   - **判据**在 `workspace-lifecycle-reclaim.ts`（纯函数，无 IO）；本文件只做两件事：
 *     把事实查出来喂进去；拿到判定后执行动作。
 *   - 动作复用既有回收实现（`task-workspace-reclaim-node.ts` 的现场保全 / 删盘 / 删分支），
 *     **不复制第二份删盘逻辑** —— 两条路径共用同一把尺（`managedWorkspaceDirectory`）。
 *
 * 纪律：
 *   1. **快照先于删除**：回收动作前把结果信封 / diff / 日志快照进
 *      `<dataDir>/task-artifacts/<taskId>/`（读口不依赖工作区存在）。
 *   2. **幂等**：登记条目已不在 ⇒ 直接跳过（`already_reclaimed`），不报错。
 *   3. **不猜**：任务查不到 ⇒ 跳过；分支合并判不出来 ⇒ 按未合并处理（只删工作区）。
 *   4. **失败不吞**：单条失败只记在该条结果上（reclaimed=false + error）。
 *
 * @since task_1797234245337_42
 */

import { promises as fs } from 'fs';
import path from 'path';

import type { TaskStatus } from '../../core/types';

import {
  managedWorkspaceDirectory,
  gcTaskWorkspaces,
  loadWorkspaceGcConfig,
  readTaskWorkspaceRegistry,
  removeTaskWorkspaceRegistryEntry,
  type TaskWorkspaceRegistryEntry,
  type WorkspaceGcConfig,
} from './task-workspace-lifecycle-node';
import {
  branchHeldByOtherWorkspace,
  captureTaskWorkspaceArtifacts,
  collectRepoFacts,
  deleteBranch,
  detectWorkspaceWip,
  removeWorkspace,
  type GitOptions,
  type RepoFacts,
} from './task-workspace-reclaim-node';
import { ledgerWorkspaceDestroyed } from './workspace-lifecycle-ledger-node';
import {
  decideWorkspaceLifecycleReclaim,
  type WorkspaceLifecycleReclaimDecision,
  type WorkspaceLifecycleReclaimFacts,
  type WorkspaceLifecycleReclaimInput,
  type WorkspaceLifecycleReclaimOutcome,
  type WorkspaceLifecycleReclaimPort,
  type WorkspaceLifecycleSweepResult,
  type WorkspaceLifecycleTrigger,
} from './workspace-lifecycle-reclaim';

const DEFAULT_GIT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/**
 * 宿主 IO 压力的 PSI 阈值（`some avg10` 百分比）：≥ 该值算「IO 忙」。
 *
 * 口径：PSI 的 `some` 行 avg10 = 最近 10 秒里「至少有一个任务因 IO 阻塞」的时间占比；
 *   ≥ 10% ⇒ 机器的 IO 真的在排队（不是噪声）。
 * @since task_1798117036118_55
 */
export const HOST_IO_PRESSURE_AVG10_THRESHOLD = 10;

/** PSI 的 io 压力文件（Linux）。 */
const PSI_IO_PATH = '/proc/pressure/io';

/** 压力 / 配置读口的缓存期（毫秒）：一轮扫描几百条条目，别把同一份读几百遍。 */
const READ_CACHE_TTL_MS = 30_000;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** 宿主 IO 压力的一次读数（事实；读不到就如实说读不到，不猜）。 */
export interface HostIoPressureReading {
  /** 机器此刻是否处在 IO 压力中。 */
  readonly pressure: boolean;
  /** 事实来源（PSI 路径 / 'unavailable'）。 */
  readonly source: string;
  /** 人话补充（读到的 avg10 / 读不到的原因）。 */
  readonly detail?: string;
}

/**
 * 读宿主 IO 压力（Linux PSI）。
 *
 * why 用 PSI 而不是 loadavg：loadavg 说的是「跑着的任务多不多」，PSI 说的是
 *   「任务是不是卡在 IO 上」—— 后者才是回收该让还是该抢的依据。
 *
 * why 读不到就说读不到（source='unavailable'，pressure=false）：不拿「读不到」
 *   当成「有压力」（那会把终态回收也延后，与本单口径相反）；缺省按**无压力**处理
 *   （终态回收照跑 —— 回收恰是减压手段）。
 *
 * @since task_1798117036118_55
 */
export async function readHostIoPressure(): Promise<HostIoPressureReading> {
  let raw: string;
  try {
    raw = await fs.readFile(PSI_IO_PATH, 'utf8');
  } catch (error) {
    return {
      pressure: false,
      source: 'unavailable',
      detail: '读不到 ' + PSI_IO_PATH + '：' + describe(error),
    };
  }
  const someLine = raw.split(/\r?\n/).find((line) => line.startsWith('some '));
  if (someLine === undefined) {
    return { pressure: false, source: 'unavailable', detail: PSI_IO_PATH + ' 没有 some 行' };
  }
  const avg10 = Number(/avg10=([0-9.]+)/.exec(someLine)?.[1]);
  if (!Number.isFinite(avg10)) {
    return {
      pressure: false,
      source: 'unavailable',
      detail: PSI_IO_PATH + ' 的 some 行读不出 avg10',
    };
  }
  const pressure = avg10 >= HOST_IO_PRESSURE_AVG10_THRESHOLD;
  return {
    pressure,
    source: PSI_IO_PATH,
    detail: 'some avg10=' + avg10 + '（阈值 ' + HOST_IO_PRESSURE_AVG10_THRESHOLD + '）',
  };
}

/** 对账名单里的一条（失联工作区）。 */
export interface WorkspaceReconciliationEntry {
  readonly taskId: string;
  readonly directory: string;
  readonly branch: string;
  /** 进名单时刻（ISO）。 */
  readonly detectedAt: string;
  /** 进名单原因（机器可读）。 */
  readonly reason: string;
  /** 人话补充。 */
  readonly detail?: string;
}

interface WorkspaceReconciliationFile {
  readonly version: 1;
  readonly entries: readonly WorkspaceReconciliationEntry[];
}

const EMPTY_RECONCILIATION: WorkspaceReconciliationFile = { version: 1, entries: [] };

/** 对账名单文件路径（登记处目录下 —— 登记处可见，不另开新目录）。 */
export function workspaceReconciliationPath(dataDir: string): string {
  return path.join(dataDir, 'task-workspaces', 'reconciliation.json');
}

/** 读对账名单（缺席 = 空名单）。 */
export async function readWorkspaceReconciliationList(
  dataDir: string
): Promise<readonly WorkspaceReconciliationEntry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(workspaceReconciliationPath(dataDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_RECONCILIATION.entries;
    throw error;
  }
  const parsed = JSON.parse(raw) as Partial<WorkspaceReconciliationFile>;
  if (parsed.version !== 1 || !Array.isArray(parsed.entries)) {
    throw new Error(`对账名单形状非法：${workspaceReconciliationPath(dataDir)}`);
  }
  return parsed.entries;
}

async function writeReconciliationList(
  dataDir: string,
  entries: readonly WorkspaceReconciliationEntry[]
): Promise<void> {
  const filePath = workspaceReconciliationPath(dataDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, filePath);
}

/** 追加一条对账名单（幂等：同一条任务只留一条）。 */
export async function appendWorkspaceReconciliationEntry(
  dataDir: string,
  entry: WorkspaceReconciliationEntry
): Promise<void> {
  const entries = await readWorkspaceReconciliationList(dataDir);
  if (entries.some((item) => item.taskId === entry.taskId)) return;
  await writeReconciliationList(dataDir, [...entries, entry]);
}

/** 从对账名单摘掉一条（对账完成 ⇒ 名单里不再挂它）。 */
export async function removeWorkspaceReconciliationEntry(
  dataDir: string,
  taskId: string
): Promise<void> {
  const entries = await readWorkspaceReconciliationList(dataDir);
  if (!entries.some((item) => item.taskId === taskId)) return;
  await writeReconciliationList(dataDir, entries.filter((item) => item.taskId !== taskId));
}

/** Node 侧的生命周期回收选项。 */
export interface NodeWorkspaceLifecycleReclaimOptions {
  readonly dataDir: string;
  /** 任务相位真相源。 */
  readonly getTaskStatus: (
    taskId: string
  ) => TaskStatus | null | undefined | Promise<TaskStatus | null | undefined>;
  /** 在途租约查询（缺省 = 只信登记态 active）。 */
  readonly hasActiveLease?: (taskId: string) => boolean | Promise<boolean>;
  /**
   * 宿主 IO 压力读口（缺省：Linux PSI `/proc/pressure/io`）。
   *
   * why 单独给一条：**回收恰是减压手段**（删盘 / 删分支都在还 IO 债）⇒ 终态回收
   *   不因压力延后；压力只挡非终态的回收。单测用这个口把「压力开 / 关」两个分支钉住。
   *
   * @since task_1798117036118_55
   */
  readonly isHostIoPressure?: () => boolean | Promise<boolean>;
  /**
   * 编组相位读口（awaiting_review / question ⇒ 保留现场给复核）。
   *
   * @since task_1798117036118_55
   */
  readonly getMissionPhase?: (
    taskId: string,
    missionId: string | null
  ) => string | null | Promise<string | null>;
  /** 结果信封读取口（回收前把信封快照进登记处）。 */
  readonly getTaskEnvelope?: (taskId: string) => Promise<unknown | null>;
  /** 编组是否已收口（completed 触发器的闸门）；缺省 = 已收口。 */
  readonly isMissionWrappedUp?: (
    taskId: string,
    missionId: string | null
  ) => boolean | Promise<boolean>;
  /** 验尸信息是否已入库（缺省 = 看 post-mortem.json 是否落盘）。 */
  readonly hasPostMortem?: (taskId: string) => boolean | Promise<boolean>;
  /** R2 决策是否已落地（缺省 = 看 r2-decision.json 是否落盘）。 */
  readonly hasR2Decision?: (taskId: string) => boolean | Promise<boolean>;
  /** 孤儿是否已对账（miss 触发器的闸门）。 */
  readonly isReconciled?: (taskId: string) => boolean | Promise<boolean>;
  readonly now?: () => number;
  readonly logger?: (line: string) => void;
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
}

/** 事实收集的结果（判定之前的一切）。 */
interface GatheredFacts {
  readonly entry: TaskWorkspaceRegistryEntry;
  readonly status: TaskStatus | string | null | undefined;
  readonly activeLease: boolean;
  readonly workspaceExists: boolean;
  readonly workspaceUnsafe: boolean;
  readonly branchExists: boolean;
  readonly branchMerged: boolean | null;
  readonly branchInUse: boolean;
  readonly retentionExpired: boolean;
  /** 工作区留有 WIP（返修窗口要判的现场）。 */
  readonly hasWip: boolean;
  /** 宿主 IO 压力（终态回收不因它延后）。 */
  readonly hostIoPressure: boolean;
}

function emptyRepoFacts(): RepoFacts {
  return {
    branches: new Set<string>(),
    baseCommits: new Map<string, string>(),
    mergedByCommit: new Map<string, ReadonlySet<string>>(),
    worktreeBranches: new Map<string, string>(),
  };
}

/** 相位 ⇒ 触发器（completed / failed / cancelled 各一条）。 */
function triggerOfStatus(status: string): WorkspaceLifecycleTrigger {
  if (status === 'failed') return 'failed';
  if (status === 'cancelled') return 'cancelled';
  return 'completed';
}

/** 验尸信息是否已入库（默认口径：post-mortem.json 落盘）。 */
async function defaultHasPostMortem(dataDir: string, taskId: string): Promise<boolean> {
  return pathExists(path.join(dataDir, 'task-artifacts', taskId, 'post-mortem.json'));
}

/** R2 决策是否已落地（默认口径：r2-decision.json 落盘）。 */
async function defaultHasR2Decision(dataDir: string, taskId: string): Promise<boolean> {
  return pathExists(path.join(dataDir, 'task-artifacts', taskId, 'r2-decision.json'));
}

/**
 * 生命周期回收的 Node 实现。
 *
 * why 是工厂而不是裸函数：事实口（相位 / 租约 / 信封 / 编组收口 / 验尸 / R2 / 对账）
 *   全部由组合根注入 —— app 层单测可以只注自己关心的那几个，其余走缺省口径。
 */
export function createNodeWorkspaceLifecycleReclaim(
  options: NodeWorkspaceLifecycleReclaimOptions
): WorkspaceLifecycleReclaimPort {
  const logger = options.logger ?? ((): void => undefined);
  const gitOptions: GitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };

  // 配置读口（短缓存）：一轮扫描几百条条目，别把 workspace-gc.json 读几百遍
  //   （性能硬约束：IO 不随条目数线性放大）。缓存 30s ⇒ 配置改动照旧在一轮内生效。
  let configCache: { at: number; config: WorkspaceGcConfig } | null = null;
  const gcConfig = async (): Promise<WorkspaceGcConfig> => {
    const now = (options.now ?? Date.now)();
    if (configCache !== null && now - configCache.at < READ_CACHE_TTL_MS) return configCache.config;
    const config = await loadWorkspaceGcConfig(options.dataDir, logger);
    configCache = { at: now, config };
    return config;
  };

  const retainDays = async (): Promise<number> => (await gcConfig()).retainDays;

  // 宿主 IO 压力读口（短缓存；注入优先 ⇒ 单测能钉住「压力开 / 关」两个分支）。
  let pressureCache: { at: number; value: boolean } | null = null;
  const hostIoPressure = async (): Promise<boolean> => {
    if (options.isHostIoPressure) {
      try {
        return (await options.isHostIoPressure()) === true;
      } catch {
        return false;
      }
    }
    const now = (options.now ?? Date.now)();
    if (pressureCache !== null && now - pressureCache.at < READ_CACHE_TTL_MS) {
      return pressureCache.value;
    }
    const reading = await readHostIoPressure();
    pressureCache = { at: now, value: reading.pressure };
    return reading.pressure;
  };

  // 返修窗口是否已过（failed 且有 WIP 时用）：锚点 = 收尾时刻（endedAt），退回创建时刻。
  const reworkWindowExpired = async (entry: TaskWorkspaceRegistryEntry): Promise<boolean> => {
    const anchor = Date.parse(entry.endedAt ?? '') || Date.parse(entry.createdAt ?? '');
    // 锚点读不出来 ⇒ 窗口未过（保守：现场先留，等阈值兜底那一轮再看）。
    if (!Number.isFinite(anchor)) return false;
    const now = (options.now ?? Date.now)();
    return now - anchor > (await gcConfig()).reworkWindowHours * HOUR_MS;
  };

  const repoFacts = async (entry: TaskWorkspaceRegistryEntry): Promise<RepoFacts> => {
    const baseKeys = [entry.baseRef || 'HEAD'];
    if (entry.baseCommit) baseKeys.push(entry.baseCommit);
    try {
      return await collectRepoFacts(entry.sourceRoot, baseKeys, gitOptions);
    } catch {
      return emptyRepoFacts();
    }
  };

  /** 事实收集（判据的输入）：git / 盘 / 登记处一次问清。 */
  const gather = async (
    entry: TaskWorkspaceRegistryEntry
  ): Promise<GatheredFacts> => {
    const now = (options.now ?? Date.now)();
    let status: TaskStatus | string | null | undefined = null;
    try {
      status = await options.getTaskStatus(entry.taskId);
    } catch {
      status = null;
    }
    let activeLease = entry.state === 'active';
    try {
      activeLease ||= (await options.hasActiveLease?.(entry.taskId)) ?? false;
    } catch {
      activeLease = true;
    }
    const managed = managedWorkspaceDirectory(options.dataDir, entry);
    const onDisk = await pathExists(entry.directory);
    const repo = await repoFacts(entry);
    const branchExists = repo.branches.has(entry.branch);
    const baseKey = entry.baseRef || 'HEAD';
    const baseCommit = repo.baseCommits.get(baseKey) ?? repo.baseCommits.get(entry.baseCommit);
    const mergedSet = baseCommit ? repo.mergedByCommit.get(baseCommit) : undefined;
    const branchMerged = branchExists ? (mergedSet ? mergedSet.has(entry.branch) : null) : null;
    const holder = repo.worktreeBranches.get(entry.branch);
    const branchInUse = holder && holder !== entry.directory ? await pathExists(holder) : false;
    const anchor = Date.parse(entry.endedAt ?? '') || Date.parse(entry.createdAt ?? '');
    const retentionExpired = Number.isFinite(anchor) && now - anchor > (await retainDays()) * DAY_MS;
    // WIP 事实（返修窗口要判的现场）：工作区不在盘上 ⇒ 没有现场可继承（省掉两次 git 调用）。
    const wip = await detectWorkspaceWip(entry, gitOptions);
    return {
      entry,
      status,
      activeLease,
      workspaceExists: onDisk && managed !== null,
      workspaceUnsafe: onDisk && managed === null,
      branchExists,
      branchMerged,
      branchInUse,
      retentionExpired,
      hasWip: wip.hasWip,
      hostIoPressure: await hostIoPressure(),
    };
  };

  /** 判据输入（在收集到的事实上补齐几个「窗口」事实）。 */
  const factsOf = async (
    gathered: GatheredFacts,
    input: WorkspaceLifecycleReclaimInput
  ): Promise<WorkspaceLifecycleReclaimFacts> => {
    const missionId = input.missionId ?? null;
    return {
      trigger: input.trigger,
      taskStatus: gathered.status,
      retainExplicit: gathered.entry.retainExplicit === true,
      activeLease: gathered.activeLease,
      workspaceExists: gathered.workspaceExists,
      workspaceUnsafe: gathered.workspaceUnsafe,
      branchExists: gathered.branchExists,
      branchMerged: gathered.branchMerged,
      branchInUse: gathered.branchInUse,
      missionWrappedUp: options.isMissionWrappedUp
        ? await options.isMissionWrappedUp(gathered.entry.taskId, missionId)
        : true,
      postMortemRequired: input.postMortemRequired === true,
      postMortemRecorded: options.hasPostMortem
        ? await options.hasPostMortem(gathered.entry.taskId)
        : await defaultHasPostMortem(options.dataDir, gathered.entry.taskId),
      r2DecisionRequired: missionId !== null,
      r2DecisionRecorded: options.hasR2Decision
        ? await options.hasR2Decision(gathered.entry.taskId)
        : await defaultHasR2Decision(options.dataDir, gathered.entry.taskId),
      reconciled: options.isReconciled ? await options.isReconciled(gathered.entry.taskId) : false,
      retentionExpired: gathered.retentionExpired,
      // —— 终态矩阵新增的四条事实（@since task_1798117036118_55）——
      hasWip: gathered.hasWip,
      reworkWindowExpired: await reworkWindowExpired(gathered.entry),
      missionPhase: options.getMissionPhase
        ? await options.getMissionPhase(gathered.entry.taskId, missionId)
        : null,
      hostIoPressure: gathered.hostIoPressure,
    };
  };

  /** 执行回收动作（快照 → 删工作区 → 删分支 → 剪登记 → 台账落账）。 */
  const executeReclaim = async (
    input: WorkspaceLifecycleReclaimInput,
    gathered: GatheredFacts,
    decision: WorkspaceLifecycleReclaimDecision
  ): Promise<WorkspaceLifecycleReclaimOutcome> => {
    const entry = gathered.entry;
    const captured: string[] = [];
    let artifactDirectory = entry.artifactDirectory ?? null;
    try {
      // ① 现场保全（必须在删盘之前）：结果信封快照 / diff / 日志。
      if (gathered.workspaceExists) {
        const artifacts = await captureTaskWorkspaceArtifacts(
          entry,
          {
            dataDir: options.dataDir,
            getTaskStatus: options.getTaskStatus,
            ...(options.hasActiveLease ? { hasActiveLease: options.hasActiveLease } : {}),
            ...(options.getTaskEnvelope ? { getTaskEnvelope: options.getTaskEnvelope } : {}),
            ...(options.now ? { now: options.now } : {}),
          },
          gitOptions
        );
        artifactDirectory = artifacts.directory;
        captured.push(...artifacts.captured);
      }
      // ② 删工作区。
      if (gathered.workspaceExists) {
        await removeWorkspace(entry, options.dataDir, gitOptions, logger);
      }
      // ③ 删分支（已合并进 base 才删；删之前再问一次「有没有别的活工作区占着」）。
      let branchDeleted = false;
      if (decision.action === 'reclaim_workspace_and_branch' || decision.action === 'delete_branch') {
        if (await branchHeldByOtherWorkspace(entry, gitOptions)) {
          logger(
            `[workspace-lifecycle-reclaim] 分支 ${entry.branch} 仍被别的活工作区占用 ⇒ 保留分支（${entry.taskId}）`
          );
        } else {
          await deleteBranch(entry, gitOptions, logger);
          branchDeleted = true;
        }
      }
      // ④ 剪掉登记条目 + 台账落账（销毁）+ 摘掉对账名单。
      await removeTaskWorkspaceRegistryEntry(options.dataDir, entry.taskId);
      await ledgerWorkspaceDestroyed(options.dataDir, entry.taskId, logger);
      await removeWorkspaceReconciliationEntry(options.dataDir, entry.taskId).catch(() => undefined);
      logger(
        `[workspace-lifecycle-reclaim] 已回收 ${entry.taskId}（${input.trigger}）：${decision.action}` +
          `${branchDeleted ? '（含分支）' : ''}${captured.length > 0 ? `；现场保存物：${captured.join('、')}` : ''}`
      );
      return {
        taskId: input.taskId,
        trigger: input.trigger,
        action: decision.action,
        reason: decision.reason,
        reclaimed: true,
        artifactDirectory,
        ...(captured.length > 0 ? { capturedArtifacts: captured } : {}),
      };
    } catch (error) {
      const detail = describe(error);
      logger(`[workspace-lifecycle-reclaim] 回收失败（${entry.taskId}）：${detail}`);
      return {
        taskId: input.taskId,
        trigger: input.trigger,
        action: decision.action,
        reason: decision.reason,
        reclaimed: false,
        artifactDirectory,
        ...(captured.length > 0 ? { capturedArtifacts: captured } : {}),
        error: detail,
      };
    }
  };

  const reclaimOnTerminal = async (
    input: WorkspaceLifecycleReclaimInput
  ): Promise<WorkspaceLifecycleReclaimOutcome> => {
    const registry = await readTaskWorkspaceRegistry(options.dataDir);
    const entry = registry.find((item) => item.taskId === input.taskId);
    if (!entry) {
      // 幂等：没有登记条目 ⇒ 没有工作区可回收（已回收 / 从未建过）。
      return {
        taskId: input.taskId,
        trigger: input.trigger,
        action: 'skip',
        reason: 'already_reclaimed',
        reclaimed: false,
        artifactDirectory: null,
      };
    }
    const gathered = await gather(entry);
    const decision = decideWorkspaceLifecycleReclaim(await factsOf(gathered, input));
    if (decision.action === 'reconcile') {
      await appendWorkspaceReconciliationEntry(options.dataDir, {
        taskId: entry.taskId,
        directory: entry.directory,
        branch: entry.branch,
        detectedAt: new Date((options.now ?? Date.now)()).toISOString(),
        reason: decision.reason,
        ...(decision.detail ? { detail: decision.detail } : {}),
      });
      logger(
        `[workspace-lifecycle-reclaim] 失联工作区进对账名单（${entry.taskId}）：${decision.detail ?? decision.reason}`
      );
      return {
        taskId: input.taskId,
        trigger: input.trigger,
        action: 'reconcile',
        reason: decision.reason,
        reclaimed: false,
        artifactDirectory: entry.artifactDirectory ?? null,
      };
    }
    if (decision.action === 'skip' || decision.action === 'defer') {
      return {
        taskId: input.taskId,
        trigger: input.trigger,
        action: decision.action,
        reason: decision.reason,
        reclaimed: false,
        artifactDirectory: entry.artifactDirectory ?? null,
      };
    }
    return executeReclaim(input, gathered, decision);
  };

  const sweepLeftovers = async (): Promise<WorkspaceLifecycleSweepResult> => {
    const lifecycleReclaimed: WorkspaceLifecycleReclaimOutcome[] = [];
    // ① 生命周期补刀（漏网条目：终态事件没赶上 / 进程重启漏了终态转换）。
    const registry = await readTaskWorkspaceRegistry(options.dataDir);
    for (const entry of registry) {
      const status = await Promise.resolve(options.getTaskStatus(entry.taskId)).catch(() => null);
      if (status === null || status === undefined) continue;
      if (!TERMINAL_STATUSES.has(status)) continue;
      const trigger = triggerOfStatus(status);
      const outcome = await reclaimOnTerminal({
        taskId: entry.taskId,
        trigger,
        // 补刀口径：失败条目**保守**按「该验尸」处理 —— 验尸信息没落盘就不删现场
        //   （主路径已在失败收尾时判过该不该验尸；补刀拿不到那个信号 ⇒ 取严）。
        postMortemRequired: trigger === 'failed',
      });
      if (outcome.reclaimed) lifecycleReclaimed.push(outcome);
    }
    // ② 阈值兜底：只处理**生命周期回收没清掉**的漏网条目，且只在容量超阈值时删。
    const remainingEntries = await readTaskWorkspaceRegistry(options.dataDir);
    const remainingIds = remainingEntries.map((item) => item.taskId);
    const protectedIds: string[] = [];
    for (const entry of remainingEntries) {
      const gathered = await gather(entry);
      const trigger = triggerOfStatus(
        typeof gathered.status === 'string' && TERMINAL_STATUSES.has(gathered.status)
          ? gathered.status
          : 'failed'
      );
      const decision = decideWorkspaceLifecycleReclaim(
        await factsOf(gathered, {
          taskId: entry.taskId,
          trigger,
          postMortemRequired: trigger === 'failed',
        })
      );
      // 判据说「延后」（编组未收口 / 验尸 / R2 窗口内）⇒ 阈值兜底也不碰现场。
      if (decision.action === 'defer' || decision.action === 'reconcile') {
        protectedIds.push(entry.taskId);
      }
    }
    const thresholdFallback: { taskId: string; bytes: number }[] = [];
    if (remainingIds.length > 0) {
      const gc = await gcTaskWorkspaces({
        dataDir: options.dataDir,
        getTaskStatus: options.getTaskStatus,
        ...(options.hasActiveLease ? { hasActiveLease: options.hasActiveLease } : {}),
        ...(options.now ? { now: options.now } : {}),
        logger,
        onlyTaskIds: remainingIds,
        protectTaskIds: protectedIds,
        capacityOnly: true,
      });
      for (const deleted of gc.deleted) {
        thresholdFallback.push({ taskId: deleted.taskId, bytes: deleted.bytes });
      }
    }
    const finalEntries = await readTaskWorkspaceRegistry(options.dataDir);
    return {
      lifecycleReclaimed,
      thresholdFallback,
      protected: protectedIds,
      remaining: finalEntries.length,
    };
  };

  return { reclaimOnTerminal, sweepLeftovers };
}
