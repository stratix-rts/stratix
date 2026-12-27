/**
 * 文件职责：**保留工作区（retained workspace）的终态回收** —— gateway 侧的产品机制。
 *
 * 背景（SPEC · 保留工作区生命周期回收，mission_1797351213308_80）：
 *   `stratix_task_assign` 的 `workspace.retain` 缺省 true ⇒ 任务收尾时工作区目录被**保留**；
 *   既有回收路径只有两条：
 *     ① app 层阈值 GC（`gcTaskWorkspaces`：保留期 7 天 / 容量 50G）—— 无人调用（`sweepLeftovers` 是死代码）；
 *     ② app 层生命周期回收（终态转换处即时，编组未收口 / 验尸未落地时延后）—— 只在执行环的收尾回路上跑。
 *   结果：保留目录只进不出（实测 2026-12-15：827 个目录共 107G，绝大多数挂在已终态任务名下）。
 *
 * 本模块提供**第三条、以「证据落盘」为准绳的产品路径**：
 *   **终态 + 证据已落盘 ⇒ 回收工作区目录**（分支、任务账本行、任务产物、登记记录一律保留）。
 *
 * 硬约束（判据里钉死，不靠调用方自觉）：
 *   1. **不删分支、不删账本、不删登记记录**：只删工作区目录；登记条目只把 `state` 迁成 `reclaimed`
 *      （记录还在，只是如实标出「目录已回收」；分支留着，后续同名分支仍可接回）；
 *   2. **不碰在制**：`status` 非终态一律跳过（终态只看任务真相源，不凭登记处的 `outcome` 猜）；
 *   3. **证据落盘优先于回收**：`task-artifacts/<taskId>/` 缺失或为空 ⇒ 不回收
 *      （先留证后清理的顺序不可倒：证据是回收的**前提**，不是回收的产物）；
 *   4. **宁可漏删不可误删**：显式保留、编组未收口、刚收尾（静默期）都跳过；
 *   5. **可查**：每笔回收写一行审计（目录 / 分支 / 依据的相位 / 证据目录）到
 *      `<dataDir>/workspace-reclaim-audit.jsonl`，并给工作区生命周期账本补 `destroyed` 记账。
 *
 * @since task_1797585280931_29（mission_1797584584172_35）三处加固（真机停摆排查后的修法）：
 *   ① **跳过原因分布进报告与日志**（`skippedByReason`）：停摆时日志里只有「跳过 N」，
 *      看不出是哪条判据拦的 —— 真机 2026-12-18 停摆两天（考察 475 / 可回收 0）就是这么看不见的；
 *   ② **回收前落盘工作区现场**（复用 app 层 `captureTaskWorkspaceArtifacts`）：删盘前把
 *      diff / 未提交改动 / 未跟踪文件写进 `task-artifacts/<taskId>/` —— 证据是回收的**前提**，
 *      不只是「有个非空目录」；
 *   ③ **目录早已不在 ⇒ 登记态收敛**（`converge_registry`）：否则这类条目永远挂在保留态，
 *      回收器每 30 分钟重新考察一遍、登记册的保留数也永远降不下来。
 *
 * 分层（与既有 Node 侧模块同款）：
 *   - **判据**（`decideRetainedWorkspaceReclaim`）：纯函数，无 IO；
 *   - **事实与动作**在本模块（fs + 复用 app 层的删盘 / 登记处 / 账本原语，不另造第二把尺）。
 *
 * @since task_1797351233862_52（mission_1797351213308_80）
 */

import { promises as fs } from 'fs';
import path from 'path';

import { isTerminalPhase, type MissionPhase } from '@stratix-rts/task-engine';

import {
  managedWorkspaceDirectory,
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
  type TaskWorkspaceRegistryState,
} from '../../app/services/task-workspace-lifecycle-node';
import {
  captureTaskWorkspaceArtifacts,
  removeWorkspace,
  type GitOptions,
} from '../../app/services/task-workspace-reclaim-node';
import { ledgerWorkspaceDestroyed } from '../../app/services/workspace-lifecycle-ledger-node';
import type { TaskStatus } from '../../core/types';

import {
  sweepTerminalBranches,
  type BranchSweepReport,
} from './branch-sweep';
import { readExtraRepoAuditArtifact } from './extra-repo-audit';

/** 终态任务相位词表（与 app 层 GC / 生命周期回收同一份：completed / failed / cancelled）。 */
const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/** 任务是否终态（调用方要合并「运行期世界态 + 任务账本」两侧口径时用同一把尺）。 */
export function isTerminalTaskStatus(status: TaskStatus | string | null | undefined): boolean {
  return typeof status === 'string' && TERMINAL_TASK_STATUSES.has(status);
}

/** 默认静默期：收尾后这段时间内不回收（给收尾门禁 / 评审 / 返修留窗口）。 */
export const DEFAULT_RECLAIM_GRACE_MS = 30 * 60 * 1000;

/** 单轮回收上限（性能护栏；超出的留到下一轮 —— 机制幂等，可反复跑）。 */
export const DEFAULT_RECLAIM_LIMIT = 200;

/** 默认清扫周期（毫秒）。 */
export const DEFAULT_RECLAIM_INTERVAL_MS = 30 * 60 * 1000;

const DEFAULT_GIT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

/** 证据查找的最大深度（task-artifacts/<id>/ 下：gates/r1-1.log 之类在第二层）。 */
const EVIDENCE_MAX_DEPTH = 3;

// ============================================================================
// 判据（纯函数）
// ============================================================================

/** 回收动作。 */
export type RetainedWorkspaceReclaimAction = 'reclaim_workspace' | 'skip';

/** 判据给出的原因码（机器可读；可查 = 审计行与日志里逐字落它）。 */
export type RetainedWorkspaceReclaimReason =
  /** 终态 + 证据已落盘 ⇒ 回收。 */
  | 'terminal_and_evidence_on_disk'
  /** 登记态不是「保留」（active / recycled / reclaimed）⇒ 不在回收范围。 */
  | 'workspace_not_retained'
  /** 任务查不到（真相源读不出这条任务）⇒ 不猜。 */
  | 'task_not_found'
  /** 任务在办（非终态）⇒ 跳过。 */
  | 'task_not_terminal'
  /** 人明确要求保留 ⇒ 永不动。 */
  | 'retain_explicit'
  /** 关联编组未收口（还在复核 / 返修窗口）⇒ 跳过。 */
  | 'mission_not_wrapped_up'
  /** 刚收尾（静默期内）⇒ 跳过。 */
  | 'not_settled_yet'
  /** 目录形状不合规（不在托管根之内）⇒ 拒绝删除。 */
  | 'unsafe_directory'
  /** 工作区目录已不在盘上 ⇒ 无事可做。 */
  | 'workspace_missing'
  /** 证据目录缺失或为空 ⇒ 先留证后清理。 */
  | 'evidence_missing'
  /** 本轮已达上限 ⇒ 留给下一轮。 */
  | 'limit_reached'
  /** 服务关停（@since task_1797673941703_6）⇒ 本轮就地停，该条未考察。 */
  | 'aborted';

/** 判据所需的事实（由 node 侧查出来喂进来；判据自己不查任何东西）。 */
export interface RetainedWorkspaceReclaimFacts {
  /** 登记处里的工作区状态。 */
  readonly registryState: TaskWorkspaceRegistryState | string;
  /** 任务真相源读到的相位；null/undefined = 查不到。 */
  readonly taskStatus: TaskStatus | string | null | undefined;
  /** 任务**显式**要求保留工作区（人明确说了「别删」）。 */
  readonly retainExplicit: boolean;
  /**
   * 是否认「显式保留 ⇒ 永不动」这条既有契约。
   *
   * why 是开关而不是定死：既有契约（task_1797157995728_13）说「显式 retain 的工作区永不被回收」，
   *   本单的 SPEC 说「对 retain:true 的工作区延后一拍回收」 —— 两句话的交集只在**缺省**保留的那批。
   *   缺省 = 认既有契约（宁可漏删不可误删）；运维要按本单口径把显式保留的一起收掉时显式关掉它。
   */
  readonly honorExplicitRetain: boolean;
  /** 关联编组的相位；null = 查不到（查不到 ≠ 还在办 ⇒ 不拿它当拦路虎）。 */
  readonly missionPhase: string | null;
  /** 工作区收尾时刻（毫秒）；null = 登记处没记。 */
  readonly settledAt: number | null;
  /** 当前时刻（毫秒）。 */
  readonly now: number;
  /** 静默期（毫秒）：收尾后这段时间内不回收。 */
  readonly graceMs: number;
  /** 工作区目录还在盘上。 */
  readonly directoryExists: boolean;
  /** 目录形状合规（在托管根之内）⇒ 可删。 */
  readonly directoryManaged: boolean;
  /** 证据已落盘（task-artifacts/<taskId>/ 非空）。 */
  readonly evidenceExists: boolean;
}

/** 判据结果。 */
export interface RetainedWorkspaceReclaimDecision {
  readonly action: RetainedWorkspaceReclaimAction;
  readonly reason: RetainedWorkspaceReclaimReason;
  readonly detail?: string;
}

/**
 * 保留工作区回收的**唯一判据**。
 *
 * why 顺序是「便宜的否定判据在前」：登记态、任务相位、显式保留、编组相位、静默期
 *   都在任何删盘动作之前就能否掉 —— 绝大多数条目死在第一条或第三条。
 */
export function decideRetainedWorkspaceReclaim(
  facts: RetainedWorkspaceReclaimFacts
): RetainedWorkspaceReclaimDecision {
  if (facts.registryState !== 'retained') {
    return {
      action: 'skip',
      reason: 'workspace_not_retained',
      detail: String(facts.registryState),
    };
  }
  if (facts.taskStatus === null || facts.taskStatus === undefined) {
    return { action: 'skip', reason: 'task_not_found' };
  }
  if (!TERMINAL_TASK_STATUSES.has(facts.taskStatus)) {
    return {
      action: 'skip',
      reason: 'task_not_terminal',
      detail: String(facts.taskStatus),
    };
  }
  if (facts.honorExplicitRetain && facts.retainExplicit) {
    return {
      action: 'skip',
      reason: 'retain_explicit',
      detail: '人明确要求保留 ⇒ 永不动',
    };
  }
  if (facts.missionPhase !== null && !isTerminalPhase(facts.missionPhase as MissionPhase)) {
    return {
      action: 'skip',
      reason: 'mission_not_wrapped_up',
      detail: facts.missionPhase,
    };
  }
  if (facts.settledAt !== null && facts.now - facts.settledAt < facts.graceMs) {
    return {
      action: 'skip',
      reason: 'not_settled_yet',
      detail: `静默期 ${facts.graceMs}ms 内不回收`,
    };
  }
  if (!facts.directoryManaged) {
    return {
      action: 'skip',
      reason: 'unsafe_directory',
      detail: '工作区目录形状不合规（不在托管根之内）⇒ 拒绝删除',
    };
  }
  if (!facts.directoryExists) {
    return { action: 'skip', reason: 'workspace_missing' };
  }
  if (!facts.evidenceExists) {
    return {
      action: 'skip',
      reason: 'evidence_missing',
      detail: '证据目录缺失或为空 ⇒ 先留证后清理',
    };
  }
  return { action: 'reclaim_workspace', reason: 'terminal_and_evidence_on_disk' };
}

// ============================================================================
// 事实与动作（node 侧）
// ============================================================================

/** 一条任务的事实（相位 + 关联编组相位）。 */
export interface RetainedWorkspaceTaskFacts {
  /** 任务相位；null/undefined = 查不到（该条目跳过，不猜终态）。 */
  readonly status: TaskStatus | string | null | undefined;
  /** 关联编组相位；null = 没有 / 查不到（查不到 ≠ 还在办 ⇒ 不拿它当拦路虎）。 */
  readonly missionPhase: string | null;
}

/**
 * 任务事实读口（相位 + 编组相位）。
 *
 * why 合成一个口：调用方（组合根）要同时看「运行期世界态」与「任务账本」两侧 —— 分成两个口
 *   会让两侧各查一次账本（同一批任务查两遍）；合成一个口，一次查完两侧并好。
 */
export type RetainedWorkspaceTaskFactsReader = (
  taskId: string
) => RetainedWorkspaceTaskFacts | Promise<RetainedWorkspaceTaskFacts>;

/** 一轮回收的参数。 */
export interface RetainedWorkspaceReclaimOptions {
  /** 数据目录：工作区登记处、任务产物、审计文件都在它下面。 */
  readonly dataDir: string;
  /** 任务事实真相源（相位 + 编组相位）。 */
  readonly getTaskFacts: RetainedWorkspaceTaskFactsReader;
  /** 时钟（测试可注入）。 */
  readonly now?: () => number;
  /** 日志口。 */
  readonly logger?: (line: string) => void;
  /** 只列清单不删（缺省 = 真删）。 */
  readonly dryRun?: boolean;
  /** 单轮回收上限（超出的留到下一轮）。 */
  readonly limit?: number;
  /** 静默期（毫秒）。 */
  readonly graceMs?: number;
  /**
   * 是否认「显式保留 ⇒ 永不动」（缺省 = 认，与既有契约一致）。
   * 关掉它 ⇒ 显式 retain:true 的工作区也按「终态 + 证据齐」回收。
   */
  readonly honorExplicitRetain?: boolean;
  /**
   * 分支清扫（第三段 · @since task_1797614876281_11）参数。
   *
   * why 整个挂在同一个对象里：分支清扫与工作区回收共用开机 + 周期清扫、dryRun 开关、
   *   日志口与审计文件（设计稿 §4.1）；**缺省不给任何放闸**（删支闸关 ⇒ 只出清单）。
   */
  readonly branchSweep?: {
    /** 单轮上限（缺省 200，独立于工作区回收的 200）。 */
    readonly limit?: number;
    /** 删支闸（缺省 **关**：判据照跑、清单照出，一个分支都不删）。 */
    readonly deleteBranches?: boolean;
    /** gate2 放闸（缺省关；设计稿 §6.3-2：0 正样本 ⇒ 没有安全证据就不放）。 */
    readonly gate2Enabled?: boolean;
  };
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
  /**
   * 关停信号（@since task_1797673941703_6）：中止后本轮就地停（不再考察新条目 /
   * 不再发起新的 git 子进程），且关停后的汇总日志不再外打。
   */
  readonly signal?: AbortSignal;
}

/** 清单里的一条（dry-run 与真执行同形）。 */
export interface RetainedWorkspaceReclaimItem {
  readonly taskId: string;
  readonly branch: string;
  readonly directory: string;
  /** 任务相位（null = 查不到）。 */
  readonly status: string | null;
  /** 关联编组相位（null = 没有 / 查不到）。 */
  readonly missionPhase: string | null;
  /** 证据目录（判「证据已落盘」的那一份）。 */
  readonly evidenceDirectory: string | null;
  readonly action: RetainedWorkspaceReclaimAction;
  readonly reason: RetainedWorkspaceReclaimReason;
  readonly detail?: string;
  /** 真执行时：动作是否真的执行成功。 */
  readonly executed?: boolean;
  /** 真执行时：失败原因（如实透出，不吞）。 */
  readonly error?: string;
}

/** 一轮回收的清单。 */
export interface RetainedWorkspaceReclaimReport {
  readonly mode: 'dry-run' | 'execute';
  /** 本轮考察的保留工作区条数。 */
  readonly scanned: number;
  /** 判为可回收的条目（dry-run 时只是清单）。 */
  readonly reclaimable: readonly RetainedWorkspaceReclaimItem[];
  /** 判为跳过的条目（含原因码）。 */
  readonly skipped: readonly RetainedWorkspaceReclaimItem[];
  /**
   * 跳过原因分布（原因码 → 条数）。
   *
   * why 单列这一份：只看「跳过 N」看不出是哪条判据拦的 —— 真机停摆时（2026-12-18：
   * 考察 475 / 可回收 0 / 跳过 475）日志里没有任何线索，只能另写探针复算一遍。
   * 把分布放进报告与日志 ⇒ 停摆的自证就在那一行日志里。
   */
  readonly skippedByReason: Readonly<Record<string, number>>;
  /** 真执行：成功回收的条目。 */
  readonly reclaimed: readonly RetainedWorkspaceReclaimItem[];
  /**
   * 真执行：目录早已不在盘上、只把登记态收敛成 reclaimed 的条目。
   *
   * why 需要它：目录没了却还挂在「保留」态 ⇒ 回收器每 30 分钟把它重新考察一遍、
   * 永远跳过、登记册的保留数也永远降不下来（真机实测 50 条僵尸条目）。
   */
  readonly converged: readonly RetainedWorkspaceReclaimItem[];
  /** 真执行：失败的条目（失败不吞，一条一条如实透出）。 */
  readonly failed: readonly RetainedWorkspaceReclaimItem[];
  /** 审计文件路径（每笔回收一行）。 */
  readonly auditPath: string;
  /** 真执行：登记处是否已迁成 reclaimed。 */
  readonly registryUpdated: boolean;
  /**
   * 分支清扫（第三段 · @since task_1797614876281_11）——设计稿 §4.2 的六项计数
   * （scanned / deleted / tagged / skippedByReason / limitReached / trippedCircuitBreaker）
   * ＋明细（deleteList / taggedItems / buckets …）供 owner 核清单。
   */
  readonly branchSwept: BranchSweepReport;
}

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

/** 收尾时刻：优先 `endedAt`，退回 `createdAt`；都无效 ⇒ null（不当成「刚收尾」）。 */
function settledAtOf(entry: TaskWorkspaceRegistryEntry): number | null {
  const endedAt = Date.parse(entry.endedAt ?? '');
  if (Number.isFinite(endedAt)) return endedAt;
  const createdAt = Date.parse(entry.createdAt ?? '');
  return Number.isFinite(createdAt) ? createdAt : null;
}

/**
 * 证据是否已落盘：目录里有**文件**才算数（空的子目录不算）。
 *
 * why 看文件不看目录项：`task-artifacts/<id>/gates/` 空目录（门禁开了口没跑完）
 *   不是证据；`gates/r1-1.log` 才是。
 */
async function hasEvidenceFile(directory: string, depth = EVIDENCE_MAX_DEPTH): Promise<boolean> {
  const names = await fs.readdir(directory).catch(() => null);
  if (names === null || names.length === 0) return false;
  for (const name of names) {
    const target = path.join(directory, name);
    const stat = await fs.lstat(target).catch(() => null);
    if (!stat) continue;
    if (stat.isFile()) return true;
    if (stat.isDirectory() && depth > 1 && (await hasEvidenceFile(target, depth - 1))) return true;
  }
  return false;
}

/** 审计文件路径（每笔回收一行 JSON）。 */
export function workspaceReclaimAuditPath(dataDir: string): string {
  return path.join(dataDir, 'workspace-reclaim-audit.jsonl');
}

async function appendAudit(filePath: string, entry: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

/**
 * 登记处批量落盘：把回收掉的条目迁成 `reclaimed`（**记录保留**，只改状态）。
 *
 * why 一次读一次写：逐条 read-modify-write 在存量规模（数百条、登记处几十 MB）上是 O(n²) 的
 *   读改写放大 —— 一次读、一次原子替换把成本压成一次。
 * why 写前重读：登记处可能刚被别的写入方（执行环收尾）改过 ⇒ 拿最新的那份再合。
 */
async function markRegistryReclaimed(
  dataDir: string,
  reclaimedAtByTaskId: ReadonlyMap<string, string>
): Promise<boolean> {
  if (reclaimedAtByTaskId.size === 0) return false;
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const latest = await readTaskWorkspaceRegistry(dataDir);
  let changed = false;
  const tasks = latest.map((item) => {
    const reclaimedAt = reclaimedAtByTaskId.get(item.taskId);
    if (reclaimedAt === undefined) return item;
    changed = true;
    // 以**最新**条目为底（执行环可能刚改过它）⇒ 只改状态，不回退别处的改动。
    return { ...item, state: 'reclaimed' as const, reclaimedAt };
  });
  if (!changed) return false;
  await fs.mkdir(path.dirname(registryPath), { recursive: true });
  const temporary = `${registryPath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, registryPath);
  return true;
}

async function resolve<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}

/**
 * 跑一轮保留工作区回收。
 *
 * 口径：终态 + 证据已落盘 ⇒ 删工作区目录（`git worktree remove` + 兜底 rm + prune，
 *   **分支不删**）；其余一律跳过并给出原因码。
 */
export async function sweepRetainedWorkspaces(
  options: RetainedWorkspaceReclaimOptions
): Promise<RetainedWorkspaceReclaimReport> {
  const logger = options.logger ?? ((): void => undefined);
  const now = (options.now ?? Date.now)();
  const graceMs = options.graceMs ?? DEFAULT_RECLAIM_GRACE_MS;
  const limit = options.limit ?? DEFAULT_RECLAIM_LIMIT;
  const honorExplicitRetain = options.honorExplicitRetain !== false;
  const mode = options.dryRun === true ? 'dry-run' : 'execute';
  // 关停观测点：信号已置 ⇒ 不再考察新条目 / 不再发起新的 git 子进程。
  const aborted = (): boolean => options.signal?.aborted === true;
  const gitOptions: GitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const auditPath = workspaceReclaimAuditPath(options.dataDir);

  const registry = await readTaskWorkspaceRegistry(options.dataDir);
  // 候选 = 登记态「保留」的条目；按收尾时刻从老到新排（先清最老的）。
  const candidates = registry
    .filter((entry) => entry.state === 'retained')
    .sort((left, right) => {
      const leftAt = settledAtOf(left) ?? Number.MAX_SAFE_INTEGER;
      const rightAt = settledAtOf(right) ?? Number.MAX_SAFE_INTEGER;
      return leftAt - rightAt || left.taskId.localeCompare(right.taskId);
    });

  const reclaimable: RetainedWorkspaceReclaimItem[] = [];
  const skipped: RetainedWorkspaceReclaimItem[] = [];
  const reclaimed: RetainedWorkspaceReclaimItem[] = [];
  const failed: RetainedWorkspaceReclaimItem[] = [];
  const converged: RetainedWorkspaceReclaimItem[] = [];
  /** 「目录早已不在」的候选（登记态待收敛；execute 模式才落盘）。 */
  const convergedCandidates: Array<{
    readonly item: RetainedWorkspaceReclaimItem;
    readonly entry: TaskWorkspaceRegistryEntry;
  }> = [];
  const reclaimedEntries = new Map<string, string>();
  // 计数的是**尝试次数**（不是成功数）—— 上限要bound住的是工作量，不是成功量。
  let attempted = 0;

  for (const entry of candidates) {
    if (aborted()) {
      skipped.push({
        taskId: entry.taskId,
        branch: entry.branch,
        directory: entry.directory,
        status: null,
        missionPhase: null,
        evidenceDirectory: entry.artifactDirectory
          ?? path.join(options.dataDir, 'task-artifacts', entry.taskId),
        action: 'skip',
        reason: 'aborted',
        detail: '服务关停 ⇒ 本轮工作区回收就地停（该条未考察）',
      });
      continue;
    }
    const evidenceDirectory = entry.artifactDirectory
      ?? path.join(options.dataDir, 'task-artifacts', entry.taskId);
    let status: TaskStatus | string | null | undefined = null;
    let missionPhase: string | null = null;
    let directoryExists = false;
    let directoryManaged = false;
    let evidenceExists = false;
    // 附加仓实况（@since task_1797886639168_12 · m4）：任务在**附加可写仓**里留下的改动
    //   不在任务工作区里（工作区被回收后，那批改动仍在 world 仓里）⇒ 回收留痕必须带上它，
    //   否则「素材丢了」这件事在回收记录里查无实据。
    //   读的是交付时落的审计留痕（`extra-rw-audit.json`）；读不到 = 这条任务没声明附加仓
    //   （或审计缺席）⇒ 不写这个键（形状不变纪律）。
    let extraRwFacts: {
      readonly status: string;
      readonly changedRepoCount: number;
      readonly changedPathCount: number;
      readonly repos: readonly string[];
    } | null = null;
    try {
      const facts = await resolve(options.getTaskFacts(entry.taskId));
      status = facts.status;
      missionPhase = facts.missionPhase ?? null;
      directoryExists = await pathExists(entry.directory);
      directoryManaged = managedWorkspaceDirectory(options.dataDir, entry) !== null;
      evidenceExists = await hasEvidenceFile(evidenceDirectory);
      const extraRwArtifact = await readExtraRepoAuditArtifact(options.dataDir, entry.taskId);
      if (extraRwArtifact !== null) {
        const repos = Array.isArray(extraRwArtifact.repos)
          ? (extraRwArtifact.repos as { repo?: unknown }[])
            .map((item) => typeof item.repo === 'string' ? item.repo : null)
            .filter((item): item is string => item !== null)
          : [];
        extraRwFacts = {
          status: typeof extraRwArtifact.status === 'string' ? extraRwArtifact.status : 'unknown',
          changedRepoCount: typeof extraRwArtifact.changedRepoCount === 'number'
            ? extraRwArtifact.changedRepoCount
            : 0,
          changedPathCount: typeof extraRwArtifact.changedPathCount === 'number'
            ? extraRwArtifact.changedPathCount
            : 0,
          repos,
        };
      }
    } catch (error) {
      // 事实查不出来 ⇒ 如实跳过，不凭登记处的 outcome 猜终态。
      skipped.push({
        taskId: entry.taskId,
        branch: entry.branch,
        directory: entry.directory,
        status: null,
        missionPhase: null,
        evidenceDirectory,
        action: 'skip',
        reason: 'task_not_found',
        detail: `事实读取失败：${describe(error)}`,
      });
      continue;
    }

    const decision = decideRetainedWorkspaceReclaim({
      registryState: entry.state,
      taskStatus: status,
      retainExplicit: entry.retainExplicit === true,
      honorExplicitRetain: honorExplicitRetain,
      missionPhase,
      settledAt: settledAtOf(entry),
      now,
      graceMs,
      directoryExists,
      directoryManaged,
      evidenceExists,
    });
    const item: RetainedWorkspaceReclaimItem = {
      taskId: entry.taskId,
      branch: entry.branch,
      directory: entry.directory,
      status: status === null || status === undefined ? null : String(status),
      missionPhase,
      evidenceDirectory,
      action: decision.action,
      reason: decision.reason,
      ...(decision.detail ? { detail: decision.detail } : {}),
    };

    if (decision.action === 'skip') {
      skipped.push(item);
      // 「目录早已不在盘上」⇒ 登记态收敛（execute 模式才落盘）。
      // why 不收敛就永远挂着：回收器每 30 分钟把这条重新考察一遍、每轮都跳过，
      //   登记册的「保留」数也永远降不下来（真机实测 50 条僵尸条目）。
      // why 落盘前判定顺序已经保证了「终态 + 静默期已过」⇒ 收敛不会踩在制任务。
      if (mode === 'execute' && decision.reason === 'workspace_missing') {
        convergedCandidates.push({ item, entry });
      }
      continue;
    }
    if (attempted >= limit) {
      skipped.push({
        ...item,
        action: 'skip',
        reason: 'limit_reached',
        detail: `单轮上限 ${limit} 条已满，其余留给下一轮`,
      });
      continue;
    }
    reclaimable.push(item);
    if (options.dryRun === true) continue;

    attempted += 1;
    try {
      // ① 回收前把工作区现场落盘（证据兜底）：workspace.diff / uncommitted.diff /
      //    untracked.txt / status.txt 写进 task-artifacts/<taskId>/（app 层既有原语，
      //    落点 = 判据认的那份证据目录；真机登记处里 artifactDirectory 与缺省路径一致，
      //    实测 478 条 retained 全部一致）。
      //    why 必须在删盘之前：工作区里未提交的活（真机实测 21 个工作区 / 90 个已跟踪改动 /
      //    78 个未跟踪文件）删了就只剩登记处那几个字段，谁也拿不回来。
      //    why 落盘失败就不删（fail-closed）：保不住现场就不许删盘。
      await captureTaskWorkspaceArtifacts(
        entry,
        {
          dataDir: options.dataDir,
          getTaskStatus: async () => status as TaskStatus | null | undefined,
          logger,
        },
        gitOptions
      );
      // ② 删工作区（分支不动 —— 分支是任务的交付物，账本与分支都要留着）。
      await removeWorkspace(entry, options.dataDir, gitOptions, logger);
      // ③ 登记条目迁成 reclaimed（记录保留，只如实标出「目录已回收」）。
      reclaimedEntries.set(entry.taskId, new Date(now).toISOString());
      // ④ 工作区生命周期账本补 destroyed 记账（既有钩子，no-throw 纪律）。
      await ledgerWorkspaceDestroyed(options.dataDir, entry.taskId, logger);
      // ⑤ 审计行（回收了哪些目录、依据什么状态）。
      await appendAudit(auditPath, {
        version: 1,
        at: new Date(now).toISOString(),
        taskId: entry.taskId,
        action: 'reclaim_workspace',
        reason: decision.reason,
        taskStatus: item.status,
        missionPhase: item.missionPhase,
        directory: entry.directory,
        branch: entry.branch,
        evidenceDirectory,
        registryStateBefore: entry.state,
        registryStateAfter: 'reclaimed',
        branchDeleted: false,
        // 附加仓实况（@since task_1797886639168_12 · m4）：只在有附加仓审计留痕时带这个键
        //   （没声明附加仓的任务 ⇒ 键不出现，回执行形状逐字不变）。
        ...(extraRwFacts ? { extraRw: extraRwFacts } : {}),
      });
      reclaimed.push({ ...item, executed: true });
      logger(
        `[workspace-reclaim] 已回收 ${entry.taskId}：${entry.directory}` +
        `（终态 ${item.status}，证据 ${evidenceDirectory}；分支 ${entry.branch} 保留）`
      );
    } catch (error) {
      const detail = describe(error);
      failed.push({ ...item, executed: false, error: detail });
      logger(`[workspace-reclaim] 回收失败（${entry.taskId}）：${detail}`);
    }
  }

  let registryUpdated = false;
  if (mode === 'execute' && (reclaimedEntries.size > 0 || convergedCandidates.length > 0)) {
    try {
      // 「目录早已不在」的条目与「刚回收完」的条目一起迁（同一把尺、同一次写）。
      for (const candidate of convergedCandidates) {
        reclaimedEntries.set(candidate.entry.taskId, new Date(now).toISOString());
      }
      registryUpdated = await markRegistryReclaimed(options.dataDir, reclaimedEntries);
      if (registryUpdated) {
        for (const candidate of convergedCandidates) {
          // 账本补 destroyed（目录确实不在了；既有钩子，no-throw 纪律）。
          await ledgerWorkspaceDestroyed(options.dataDir, candidate.entry.taskId, logger);
          // 审计行：登记态收敛（**没有删盘** —— 如实标出「目录早已不在」）。
          await appendAudit(auditPath, {
            version: 1,
            at: new Date(now).toISOString(),
            taskId: candidate.entry.taskId,
            action: 'converge_registry',
            reason: 'workspace_missing',
            taskStatus: candidate.item.status,
            missionPhase: candidate.item.missionPhase,
            directory: candidate.entry.directory,
            branch: candidate.entry.branch,
            evidenceDirectory: candidate.item.evidenceDirectory,
            registryStateBefore: 'retained',
            registryStateAfter: 'reclaimed',
            branchDeleted: false,
          });
          converged.push({ ...candidate.item, executed: true });
          logger(
            `[workspace-reclaim] 目录早已不在盘上 ⇒ 登记态收敛为 reclaimed（${candidate.entry.taskId}）`
          );
        }
      } else {
        logger(
          `[workspace-reclaim] 登记态收敛未落盘（${convergedCandidates.length} 条目录已不在的条目仍标着 retained）`
        );
      }
    } catch (error) {
      logger(
        `[workspace-reclaim] 登记处迁移失败（${reclaimedEntries.size} 条已删目录仍标着 retained）：${describe(error)}`
      );
    }
  }

  // 跳过原因分布（真机停摆时「是哪条判据拦的」就在这一份里）。
  const skippedByReason: Record<string, number> = {};
  for (const item of skipped) {
    skippedByReason[item.reason] = (skippedByReason[item.reason] ?? 0) + 1;
  }
  const reasonBreakdown = Object.entries(skippedByReason)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([reason, count]) => `${reason} ${count}`)
    .join(' / ');

  // ── ②-b 分支清扫（第三段 · @since task_1797614876281_11）────────────────────
  // why 独立成段而不是「每回收一条顺手判它的分支」（设计稿 §4.1 反例论证）：
  //   分支候选不止本轮删盘的那批 —— retained 但静默期未过 / evidence_missing 的工作区，
  //   其分支同样可能 tip 已并入 master（gate1 与工作区回收判据无关）；
  //   挂在每条之后会把清扫范围窄化成「本轮删盘的」，存量永远清不到。
  // why 缺省不放闸：删支闸默认关 ⇒ 本段只出清单，不删任何分支（设计稿 §4.3）。
  let branchSwept: BranchSweepReport;
  try {
    branchSwept = await sweepTerminalBranches({
      dataDir: options.dataDir,
      getTaskFacts: options.getTaskFacts,
      auditPath,
      now: () => now,
      logger,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      dryRun: options.dryRun === true,
      graceMs,
      ...(options.branchSweep?.limit !== undefined ? { limit: options.branchSweep.limit } : {}),
      ...(options.branchSweep?.deleteBranches !== undefined
        ? { deleteBranches: options.branchSweep.deleteBranches }
        : {}),
      ...(options.branchSweep?.gate2Enabled !== undefined
        ? { gate2Enabled: options.branchSweep.gate2Enabled }
        : {}),
      ...(options.gitTimeoutMs !== undefined ? { gitTimeoutMs: options.gitTimeoutMs } : {}),
      ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
    });
  } catch (error) {
    // 分支清扫失败不拖垮工作区回收（两件事互不阻断；失败如实透出）。
    logger(`[workspace-reclaim] 分支清扫失败（不影响工作区回收）：${describe(error)}`);
    branchSwept = {
      mode,
      scanned: 0,
      deleted: 0,
      tagged: 0,
      taggedWritten: 0,
      skippedByReason: {},
      limitReached: false,
      trippedCircuitBreaker: false,
      buckets: { A: 0, B: 0, C: 0, error: 0 },
      deleteList: [],
      taggedItems: [],
      failed: [],
      skipped: [],
      auditPath,
      registryUpdated: false,
      deleteGateOpen: false,
      gate2Enabled: false,
      tagOnlyMode: false,
    };
  }
  const gate1Count = branchSwept.deleteList.filter((item) => item.gate === 'gate1').length;
  const gate2Count = branchSwept.deleteList.filter((item) => item.gate === 'gate2').length;
  // 关停收尾（@since task_1797673941703_6）：汇总行不打 —— 这正是本次治理的靶点
  //   （tests done 之后不再有日志外漏）。落盘账目：分支清扫段内的落盘随信号停住；
  //   唯一例外是登记册回填（它在分支清扫段**之前**、可能已落盘）⇒ registryUpdated
  //   如实透出，不在此处硬编码（@since task_1797675907482_10 订正）。
  if (aborted()) {
    return {
      mode,
      scanned: 0,
      reclaimable: [],
      skipped,
      skippedByReason,
      reclaimed: [],
      converged: [],
      failed: [],
      auditPath,
      // why 如实透出而不是硬编码 false（@since task_1797675907482_10）：登记册回填
      //   （本段在分支清扫段**之前**）若已落盘，关停收尾也必须如实报账 —— 上面的
      //   `registryUpdated` 就是回填段的唯一事实源（写失败/未写时保持 false）。
      registryUpdated,
      branchSwept,
    };
  }
  logger(
    `[workspace-reclaim] 分支清扫：考察 ${branchSwept.scanned}，` +
    `自动删 ${branchSwept.deleted}（已并 A ${gate1Count} / 链尾取代 B ${gate2Count}），` +
    `打标 ${branchSwept.tagged}，跳过 ${Object.values(branchSwept.skippedByReason).reduce((sum, count) => sum + count, 0)}` +
    `（原因分布 ${JSON.stringify(branchSwept.skippedByReason)}），失败 ${branchSwept.failed.length}` +
    `${branchSwept.trippedCircuitBreaker ? '，本轮熔断' : ''}` +
    `${branchSwept.limitReached ? '，触单轮上限' : ''}`
  );

  logger(
    `[workspace-reclaim] ${mode}：考察 ${candidates.length} 条保留工作区；` +
    `可回收 ${reclaimable.length}，已回收 ${reclaimed.length}，跳过 ${skipped.length}` +
    `${reasonBreakdown.length > 0 ? `（${reasonBreakdown}）` : ''}，失败 ${failed.length}` +
    `${converged.length > 0 ? `，收敛 ${converged.length}` : ''}`
  );

  return {
    mode,
    scanned: candidates.length,
    reclaimable,
    skipped,
    skippedByReason,
    reclaimed,
    converged,
    failed,
    auditPath,
    registryUpdated,
    branchSwept,
  };
}

// ============================================================================
// 调度（开机一次 + 周期清扫）
// ============================================================================

/** 回收器的参数。 */
export interface RetainedWorkspaceReclaimerOptions {
  readonly dataDir: string;
  readonly getTaskFacts: RetainedWorkspaceTaskFactsReader;
  readonly logger?: (line: string) => void;
  /** 周期清扫间隔（毫秒）；0 或缺省负值 ⇒ 只在开机跑一次。 */
  readonly intervalMs?: number;
  readonly graceMs?: number;
  readonly dryRun?: boolean;
  readonly limit?: number;
  /** 是否认「显式保留 ⇒ 永不动」（缺省 = 认）。 */
  readonly honorExplicitRetain?: boolean;
  /**
   * 分支清扫参数（@since task_1797614876281_11）。
   *
   * why 缺省不给放闸：删支闸默认关 ⇒ 分支清扫只出清单（设计稿 §4.3）。
   */
  readonly branchSweep?: {
    readonly limit?: number;
    readonly deleteBranches?: boolean;
    readonly gate2Enabled?: boolean;
  };
  /**
   * 关停信号（@since task_1797673941703_6）：中止后本轮就地停（不再考察新条目 /
   * 不再发起新的 git 子进程），且关停后的汇总日志不再外打。
   */
  readonly signal?: AbortSignal;
}

/** 回收器句柄（可停 —— 定时器随 stop 一起清）。 */
export interface RetainedWorkspaceReclaimer {
  /** 跑一轮（不重叠：上一轮没收完时本轮直接跳过）。 */
  sweep(): Promise<RetainedWorkspaceReclaimReport | null>;
  /** 起周期清扫（定时器 unref，不挡进程退出）。 */
  start(): void;
  /** 停周期清扫（清定时器；幂等）。 */
  stop(): void;
  /**
   * 关停信号（@since task_1797673941703_6）：`stop()` 置中止 ⇒ 在飞的那一轮清扫
   *   就地停、日志不再外打；重启（再 `start()`）换一张新票。
   */
  readonly signal: AbortSignal;
}

/**
 * 造一个回收器（开机跑一次 + 可选周期清扫）。
 *
 * why 周期清扫而不是「终态落账时即时回收」：证据（`task-artifacts/<id>/`）是收尾时写的，
 *   即时回收必须和收尾抢跑（同一拍里谁先谁后不可控）；清扫天然发生在收尾之后 ——
 *   「先留证后清理」的顺序由时间差保证，而不是由调用顺序保证。
 */
export function createRetainedWorkspaceReclaimer(
  options: RetainedWorkspaceReclaimerOptions
): RetainedWorkspaceReclaimer {
  const logger = options.logger ?? ((): void => undefined);
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  // 关停票据：stop() 置中止；重启（再 start()）换一张新票。
  const controller = new AbortController();

  const sweep = async (): Promise<RetainedWorkspaceReclaimReport | null> => {
    if (running) {
      logger('[workspace-reclaim] 上一轮还没跑完，本轮跳过（不重叠）');
      return null;
    }
    if (controller.signal.aborted) {
      // 关停 ⇒ 不再起新的一轮（stop 后的启动竞态窗口也关死）。
      return null;
    }
    running = true;
    try {
      return await sweepRetainedWorkspaces({
        dataDir: options.dataDir,
        getTaskFacts: options.getTaskFacts,
        logger,
        ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        ...(options.graceMs !== undefined ? { graceMs: options.graceMs } : {}),
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        ...(options.honorExplicitRetain !== undefined
          ? { honorExplicitRetain: options.honorExplicitRetain }
          : {}),
        ...(options.branchSweep !== undefined ? { branchSweep: options.branchSweep } : {}),
        signal: controller.signal,
      });
    } finally {
      running = false;
    }
  };

  const start = (): void => {
    const intervalMs = options.intervalMs ?? DEFAULT_RECLAIM_INTERVAL_MS;
    if (timer !== null || intervalMs <= 0) return;
    timer = setInterval(() => {
      void sweep().catch((error: unknown) => {
        logger(`[workspace-reclaim] 周期清扫失败（不影响服务）：${describe(error)}`);
      });
    }, intervalMs);
    // 定时器不挡进程退出（服务停了它就该跟着走）。
    (timer as unknown as { unref?: () => void }).unref?.();
  };

  const stop = (): void => {
    // ① 在飞的那一轮就地停（信号进 sweepRetainedWorkspaces ⇒ 不再考察新条目 /
    //    不再发起新的 git 子进程，汇总日志不再外打）；
    // ② 清周期定时器（既有行为不变）。
    // abort 放在定时器判空之前：boot 那一轮（intervalMs=0 ⇒ 没有定时器）也要能停。
    controller.abort();
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  };

  return { sweep, start, stop, signal: controller.signal };
}
