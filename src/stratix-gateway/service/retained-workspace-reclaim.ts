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
 * 分层（与既有 Node 侧模块同款）：
 *   - **判据**（`decideRetainedWorkspaceReclaim`）：纯函数，无 IO；
 *   - **事实与动作**在本模块（fs + 复用 app 层的删盘 / 登记处 / 账本原语，不另造第二把尺）。
 *
 * ── 增补（@since task_1797379937955_10 · mission_1797319022742_111）─────────────
 * 前序单（task_1797351233862_52）已落地「终态 + 证据齐 ⇒ 回收」这条主路径并在生产运行；
 * 本单补上 SPEC 尚未覆盖的三件事：
 *   1. **分支判据**（候选的必要条件）：任务分支「已并进集成分支线」**或**「没有独有提交」
 *      才算候选；否则跳过（保分支、也保工作区 —— 未合并的独有提交只活在这个分支上）。
 *      判不准（提交不在库里 / 集成分支线解析不出来）⇒ 保守跳过，不猜。
 *   2. **审计完整性**：每笔回收记「释放字节」；跳过原因逐条记（可行动的几类）+ 每轮一行汇总
 *      （纯记账类的原因只进汇总计数）；审计文件按大小轮转（只留最新两代）⇒ 逐条留审计不会把盘吃满。
 *   3. **dryRun 预览口**：清单里带上分支判据的事实（已合并？独有提交？），预览与执行同形。
 *
 * @since task_1797351233862_52（mission_1797351213308_80）
 * @since task_1797379937955_10（mission_1797319022742_111 · 分支判据 + 审计完整性）
 */

import { promises as fs } from 'fs';
import path from 'path';

import { isTerminalPhase, type MissionPhase } from '@stratix/task-engine';

import {
  managedWorkspaceDirectory,
  readTaskWorkspaceRegistry,
  workspaceDirectorySize,
  type TaskWorkspaceRegistryEntry,
  type TaskWorkspaceRegistryState,
} from '../../app/services/task-workspace-lifecycle-node';
import {
  removeWorkspace,
  runGit,
  type GitOptions,
} from '../../app/services/task-workspace-reclaim-node';
import { ledgerWorkspaceDestroyed } from '../../app/services/workspace-lifecycle-ledger-node';
import type { TaskStatus } from '../../core/types';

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

/**
 * 集成分支线的候选名（按优先级）—— 「分支已合并」是**相对它**判的。
 *
 * why 是候选名而不是配置项：任务分支的归宿就是集成分支线（origin/master 之类），
 *   找它的口径只能有一份；找不到（仓库没有远端 / 没有 master / HEAD 游离）⇒ 判不出来。
 */
const INTEGRATION_BASE_CANDIDATES: readonly string[] = [
  'origin/HEAD',
  'origin/master',
  'origin/main',
  'master',
  'main',
];

/**
 * 审计文件的体积上限（字节）—— 超过就轮转（只留最新两代）。
 *
 * why 要轮转：清扫是周期跑的（缺省 30 分钟一轮），逐条留审计会一直追加；
 *   不设上限 ⇒ 审计文件无界增长（数据目录被日志吃满）。
 */
const AUDIT_MAX_BYTES = 8 * 1024 * 1024;

/**
 * **逐条入审计**的跳过原因（@since task_1797379937955_10）。
 *
 * why 只记可行动的那几类：清扫是周期跑的（缺省 30 分钟一轮），纯记账类原因
 *   （目录已不在 / 单轮上限 / 静默期内）每轮都会对同一批条目重复成立 ——
 *   逐条写会把「回收了什么、释放了多少字节」的审计行淹掉。
 *   这几类的计数进每轮的**汇总审计行**（一个 reason 一个计数）⇒ 一样查得到，但不灌水。
 */
const AUDITED_SKIP_REASONS: ReadonlySet<RetainedWorkspaceReclaimReason> = new Set([
  'task_not_found',
  'task_not_terminal',
  'retain_explicit',
  'mission_not_wrapped_up',
  'evidence_missing',
  'branch_not_merged',
  'unsafe_directory',
]);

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
  /**
   * 分支有**未合并的独有提交**（或合并与否判不出来）⇒ 跳过（保分支、也保工作区）。
   *
   * @since task_1797379937955_10
   */
  | 'branch_not_merged'
  /** 本轮已达上限 ⇒ 留给下一轮。 */
  | 'limit_reached';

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
  /**
   * 任务分支的最终提交是否**已并进集成分支线**（@since task_1797379937955_10）。
   *
   * null = 判不出来（登记处没记最终提交 / 集成分支线解析不出来 / 提交不在库里）
   *   ⇒ 保守按「未合并」处理，不猜。
   */
  readonly branchMerged: boolean | null;
  /**
   * 任务分支相对**它自己的创建基点**（登记处 baseCommit）有没有独有提交
   *   （@since task_1797379937955_10）。
   *
   * false = 没有独有提交（工作区没留下提交）⇒ 回收不丢东西；
   * null = 判不出来 ⇒ 保守按「有独有提交」处理。
   */
  readonly branchUniqueCommits: boolean | null;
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
  // ── 分支判据（@since task_1797379937955_10）─────────────────────────────
  // 候选 = 分支「已并进集成分支线」**或**「没有独有提交」。
  // why 两个子句都要有：已并进集成分支线 ⇒ 工作已进主线（哪怕它相对创建基点攒过提交，
  //   那些提交也已经在主线上了）；没有独有提交 ⇒ 工作区压根没留下提交，删目录不丢东西。
  //   两者都不成立（判出来有未合并的独有提交，或压根判不出来）⇒ 跳过：
  //   那些提交只活在这个分支上，保分支也保工作区（宁可漏删不可误删）。
  if (facts.branchMerged !== true && facts.branchUniqueCommits !== false) {
    return {
      action: 'skip',
      reason: 'branch_not_merged',
      detail: facts.branchUniqueCommits === true
        ? '分支有未合并的独有提交 ⇒ 跳过（保分支、保工作区）'
        : '分支是否已合并 / 有无独有提交判不出来 ⇒ 保守跳过',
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
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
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
  /** 分支是否已并进集成分支线（null = 判不出来；@since task_1797379937955_10）。 */
  readonly branchMerged?: boolean | null;
  /** 分支相对它自己的创建基点有没有独有提交（null = 判不出来）。 */
  readonly branchUniqueCommits?: boolean | null;
  /** 工作区占用的字节数（回收即释放；@since task_1797379937955_10）。 */
  readonly bytes?: number | null;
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
  /** 真执行：成功回收的条目。 */
  readonly reclaimed: readonly RetainedWorkspaceReclaimItem[];
  /** 真执行：失败的条目（失败不吞，一条一条如实透出）。 */
  readonly failed: readonly RetainedWorkspaceReclaimItem[];
  /** 审计文件路径（每笔回收一行）。 */
  readonly auditPath: string;
  /** 真执行：登记处是否已迁成 reclaimed。 */
  readonly registryUpdated: boolean;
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

/**
 * 审计文件轮转：超过上限就把当前文件挪成 `.1`（只留最新两代）。
 *
 * why 要有：清扫是周期跑的，逐条留审计会一直追加 —— 不封顶 ⇒ 审计文件无界增长。
 */
async function rotateAuditIfNeeded(filePath: string): Promise<void> {
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat || stat.size < AUDIT_MAX_BYTES) return;
  const previous = `${filePath}.1`;
  await fs.rm(previous, { force: true }).catch(() => undefined);
  await fs.rename(filePath, previous).catch(() => undefined);
}

async function appendAudit(filePath: string, entry: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await rotateAuditIfNeeded(filePath);
  await fs.appendFile(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
}

/**
 * 集成分支线的事实（按源检出缓存：一个仓库问一次）。
 *
 * why 要「提交全集」而不是逐条 `merge-base --is-ancestor`：逐条问 git 是
 *   「IO 随条目数线性放大」（存量数百条 ⇒ 数百次进程 spawn）；
 *   一次 `git rev-list <base>` 服务整批条目（性能硬约束）。
 */
interface IntegrationBaseFacts {
  /** 集成分支线的提交；null = 解析不出来。 */
  readonly commit: string | null;
  /** 集成分支线可达的提交全集（head ∈ 集合 ⇔ head 是它的祖先）。 */
  readonly commits: ReadonlySet<string>;
}

/** 分支判据的事实（@since task_1797379937955_10）。 */
interface BranchReclaimFacts {
  /** 已并进集成分支线？null = 判不出来。 */
  readonly merged: boolean | null;
  /** 有没有未被集成分支线吸收的独有提交？null = 判不出来。 */
  readonly uniqueCommits: boolean | null;
}

async function collectIntegrationBase(
  sourceRoot: string,
  gitOptions: GitOptions
): Promise<IntegrationBaseFacts> {
  for (const key of INTEGRATION_BASE_CANDIDATES) {
    const resolved = await runGit(
      sourceRoot,
      ['rev-parse', '--verify', '--end-of-options', `${key}^{commit}`],
      gitOptions
    ).then((text) => text.trim()).catch(() => '');
    if (!resolved) continue;
    const reachable = await runGit(sourceRoot, ['rev-list', resolved], gitOptions).catch(() => '');
    const commits = new Set(
      reachable.split('\n').map((line) => line.trim()).filter((line) => line.length > 0)
    );
    if (commits.size === 0) continue;
    return { commit: resolved, commits };
  }
  return { commit: null, commits: new Set() };
}

/**
 * 查一条登记条目的分支事实。
 *
 * why 用登记处的 `headCommit`（工作区的最终提交）而不是分支名：任务分支在合并后
 *   **会被删掉**（分支名查不到，headCommit 还留在登记处里）。
 * why 独有提交相对**创建基点**量（`baseCommit..head`）：那是「这个工作区自己攒下的提交」——
 *   相对集成分支线量的话「已合并」与「有独有提交」会退化成同一个命题（都变成「在不在主线里」），
 *   「工作区压根没留下提交」这种该回收的情况反而会被误杀。
 */
async function gatherBranchFacts(
  entry: TaskWorkspaceRegistryEntry,
  base: IntegrationBaseFacts,
  gitOptions: GitOptions
): Promise<BranchReclaimFacts> {
  const head = entry.headCommit ?? '';
  if (!head) return { merged: null, uniqueCommits: null };
  const merged = base.commits.size > 0 ? base.commits.has(head) : null;
  // 已并进集成分支线 ⇒ 判据（已合并 或 无独有提交）已经成立 ⇒ 独有提交不必再量。
  if (merged === true) return { merged: true, uniqueCommits: null };
  // 没并进集成分支线 ⇒ 问一句「相对创建基点有没有独有提交」；
  //   问不出来（提交不在库里）⇒ uniqueCommits = null（判不出来 ⇒ 保守跳过）。
  const baseCommit = entry.baseCommit ?? '';
  if (!baseCommit) return { merged, uniqueCommits: null };
  const counted = await runGit(
    entry.sourceRoot,
    ['rev-list', '--count', `${baseCommit}..${head}`],
    gitOptions
  ).then((text) => text.trim()).catch(() => '');
  if (!/^\d+$/.test(counted)) return { merged, uniqueCommits: null };
  return { merged, uniqueCommits: Number(counted) > 0 };
}

/** 量工作区目录占用的字节（量不出来就 null —— 量体积不该把清扫搞失败）。 */
async function measureWorkspaceBytes(directory: string): Promise<number | null> {
  try {
    return await workspaceDirectorySize(directory);
  } catch {
    return null;
  }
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
 * 口径（@since task_1797379937955_10 补充分支判据）：终态 + 证据已落盘
 *   + 分支「已并进集成分支线或没有独有提交」⇒ 删工作区目录
 *   （`git worktree remove` + 兜底 rm + prune，**分支不删**）；其余一律跳过并给出原因码。
 *
 * why 分支事实放在最后查：便宜的否定判据（相位 / 显式保留 / 编组相位 / 静默期 /
 *   目录形状 / 证据）都在任何 git 调用之前就能否掉 —— 绝大多数条目死在那些闸门上，
 *   不该为它们付一次进程 spawn。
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
  const reclaimedEntries = new Map<string, string>();
  // 集成分支线的事实在**仓库之间**缓存：一个仓库问一次 git（存量条目同源 ⇒ 一次问询服务几百条）。
  const integrationBases = new Map<string, Promise<IntegrationBaseFacts>>();
  const integrationBaseFor = (sourceRoot: string): Promise<IntegrationBaseFacts> => {
    const cached = integrationBases.get(sourceRoot);
    if (cached) return cached;
    const pending = collectIntegrationBase(sourceRoot, gitOptions);
    integrationBases.set(sourceRoot, pending);
    return pending;
  };
  // 计数的是**尝试次数**（不是成功数）—— 上限要bound住的是工作量，不是成功量。
  let attempted = 0;
  // 每轮的跳过原因计数（进汇总审计行）。
  const skipReasonCounts = new Map<RetainedWorkspaceReclaimReason, number>();

  for (const entry of candidates) {
    const evidenceDirectory = entry.artifactDirectory
      ?? path.join(options.dataDir, 'task-artifacts', entry.taskId);
    let status: TaskStatus | string | null | undefined = null;
    let missionPhase: string | null = null;
    let directoryExists = false;
    let directoryManaged = false;
    let evidenceExists = false;
    try {
      const facts = await resolve(options.getTaskFacts(entry.taskId));
      status = facts.status;
      missionPhase = facts.missionPhase ?? null;
      directoryExists = await pathExists(entry.directory);
      directoryManaged = managedWorkspaceDirectory(options.dataDir, entry) !== null;
      evidenceExists = await hasEvidenceFile(evidenceDirectory);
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

    // 便宜的否定判据先跑一遍（分支事实按**乐观值**喂）：绝大多数条目死在这里，
    //   不值得为了「分支有没有独有提交」去跑 git（IO 不随条目数线性放大）。
    const cheapFacts = {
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
      branchMerged: true as boolean | null,
      branchUniqueCommits: false as boolean | null,
    };
    const cheapDecision = decideRetainedWorkspaceReclaim(cheapFacts);
    let decision = cheapDecision;
    let branchMerged: boolean | null = null;
    let branchUniqueCommits: boolean | null = null;
    if (cheapDecision.action !== 'skip') {
      // 过了便宜闸门 ⇒ 才去查分支事实（集成分支线的事实在仓库之间缓存：每个仓库问一次）。
      const branch = await gatherBranchFacts(
        entry,
        await integrationBaseFor(entry.sourceRoot),
        gitOptions
      );
      branchMerged = branch.merged;
      branchUniqueCommits = branch.uniqueCommits;
      decision = decideRetainedWorkspaceReclaim({
        ...cheapFacts,
        branchMerged,
        branchUniqueCommits,
      });
    }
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
      branchMerged,
      branchUniqueCommits,
    };

    if (decision.action === 'skip') {
      skipped.push(item);
      skipReasonCounts.set(decision.reason, (skipReasonCounts.get(decision.reason) ?? 0) + 1);
      // 跳过也要留审计（@since task_1797379937955_10）：「为什么没清」要能事后查。
      //   只有**可行动**的原因逐条写（纯记账类进汇总行，见 AUDITED_SKIP_REASONS）；
      //   dry-run 不写（预览是只读的：写审计行也是写）。
      if (mode === 'execute' && AUDITED_SKIP_REASONS.has(decision.reason)) {
        await appendAudit(auditPath, {
          version: 2,
          kind: 'skip',
          at: new Date(now).toISOString(),
          taskId: entry.taskId,
          action: 'skip',
          reason: decision.reason,
          ...(decision.detail ? { detail: decision.detail } : {}),
          taskStatus: item.status,
          missionPhase: item.missionPhase,
          directory: entry.directory,
          branch: entry.branch,
          evidenceDirectory,
          branchMerged,
          branchUniqueCommits,
          bytes: null,
        }).catch((error: unknown) => {
          logger(`[workspace-reclaim] 跳过审计写入失败（${entry.taskId}）：${describe(error)}`);
        });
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
      skipReasonCounts.set('limit_reached', (skipReasonCounts.get('limit_reached') ?? 0) + 1);
      continue;
    }
    // 量体积（回收即释放多少字节 —— 审计要记它；量不出来不阻回收，只记 null）。
    const bytes = await measureWorkspaceBytes(entry.directory);
    reclaimable.push({ ...item, bytes });
    if (options.dryRun === true) continue;

    attempted += 1;
    try {
      // ① 删工作区（分支不动 —— 分支是任务的交付物，账本与分支都要留着）。
      await removeWorkspace(entry, options.dataDir, gitOptions, logger);
      // ② 登记条目迁成 reclaimed（记录保留，只如实标出「目录已回收」）。
      reclaimedEntries.set(entry.taskId, new Date(now).toISOString());
      // ③ 工作区生命周期账本补 destroyed 记账（既有钩子，no-throw 纪律）。
      await ledgerWorkspaceDestroyed(options.dataDir, entry.taskId, logger);
      // ④ 审计行（回收了哪些目录、依据什么状态、释放了多少字节）。
      await appendAudit(auditPath, {
        version: 2,
        kind: 'reclaimed',
        at: new Date(now).toISOString(),
        taskId: entry.taskId,
        action: 'reclaim_workspace',
        reason: decision.reason,
        taskStatus: item.status,
        missionPhase: item.missionPhase,
        directory: entry.directory,
        branch: entry.branch,
        evidenceDirectory,
        branchMerged,
        branchUniqueCommits,
        bytes,
        registryStateBefore: entry.state,
        registryStateAfter: 'reclaimed',
        branchDeleted: false,
      });
      reclaimed.push({ ...item, executed: true, bytes });
      logger(
        `[workspace-reclaim] 已回收 ${entry.taskId}：${entry.directory}` +
        `（终态 ${item.status}，证据 ${evidenceDirectory}；分支 ${entry.branch} 保留；` +
        `释放 ${bytes ?? '未知'} 字节）`
      );
    } catch (error) {
      const detail = describe(error);
      failed.push({ ...item, executed: false, error: detail, bytes });
      logger(`[workspace-reclaim] 回收失败（${entry.taskId}）：${detail}`);
    }
  }

  let registryUpdated = false;
  if (mode === 'execute' && reclaimedEntries.size > 0) {
    try {
      registryUpdated = await markRegistryReclaimed(options.dataDir, reclaimedEntries);
    } catch (error) {
      logger(
        `[workspace-reclaim] 登记处迁移失败（${reclaimedEntries.size} 条已删目录仍标着 retained）：${describe(error)}`
      );
    }
  }

  // 每轮一行汇总审计（@since task_1797379937955_10）：纯记账类跳过原因只进这里（计数），
  //   不逐条写 —— 否则同一批条目每轮重复入账，把「回收了什么」的审计行淹掉。
  if (mode === 'execute') {
    const reclaimedBytes = reclaimed.reduce((sum, item) => sum + (item.bytes ?? 0), 0);
    await appendAudit(auditPath, {
      version: 2,
      kind: 'summary',
      at: new Date(now).toISOString(),
      mode,
      scanned: candidates.length,
      reclaimable: reclaimable.length,
      reclaimed: reclaimed.length,
      reclaimedBytes,
      failed: failed.length,
      skipped: skipped.length,
      skipReasons: Object.fromEntries([...skipReasonCounts].sort((a, b) => b[1] - a[1])),
    }).catch((error: unknown) => {
      logger(`[workspace-reclaim] 汇总审计写入失败：${describe(error)}`);
    });
  }

  logger(
    `[workspace-reclaim] ${mode}：考察 ${candidates.length} 条保留工作区；` +
    `可回收 ${reclaimable.length}，已回收 ${reclaimed.length}，跳过 ${skipped.length}，失败 ${failed.length}`
  );

  return {
    mode,
    scanned: candidates.length,
    reclaimable,
    skipped,
    reclaimed,
    failed,
    auditPath,
    registryUpdated,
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
}

/** 回收器句柄（可停 —— 定时器随 stop 一起清）。 */
export interface RetainedWorkspaceReclaimer {
  /** 跑一轮（不重叠：上一轮没收完时本轮直接跳过）。 */
  sweep(): Promise<RetainedWorkspaceReclaimReport | null>;
  /** 起周期清扫（定时器 unref，不挡进程退出）。 */
  start(): void;
  /** 停周期清扫（清定时器；幂等）。 */
  stop(): void;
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

  const sweep = async (): Promise<RetainedWorkspaceReclaimReport | null> => {
    if (running) {
      logger('[workspace-reclaim] 上一轮还没跑完，本轮跳过（不重叠）');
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
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  };

  return { sweep, start, stop };
}
