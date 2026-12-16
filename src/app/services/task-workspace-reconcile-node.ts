/**
 * 文件职责：**跨重启对账的 Node 事实层与处置层**（判据在 task-workspace-reconcile.ts）——
 *   把「在途任务 / 存活 worker 进程 / 磁盘工作区」三方的事实从真机上捞出来，
 *   喂给纯判据，再按判据走**既有**处置通道：
 *     ① B 死 C 活 ⇒ 既有现场保存（打捞）留痕；
 *     ② A 活 B 死 ⇒ 台账那条记录按既有状态机迁出在途态（判死）+ 审计留痕；
 *     ③ C 有 A/B 全无 ⇒ 回收建议清单（既有 reclaim 语义的动作/原因码）。
 *
 * 三方的事实来源（各只有一份，别处不复制）：
 *   - A（名册）：任务库 `character_tasks` 的活态行（`loadInFlightTasks`）∪
 *     工作区台账 `<dataDir>/workspaces/state.json` 里 state=active/restored 的记录；
 *   - B（进程）：读 `/proc` —— 以某个工作区为 cwd 的活进程就是那个任务的存活 worker
 *     （**跨重启也认得**：旧 service 拉起的 CLI 还活着时，它仍在那个 worktree 里干活）；
 *   - C（磁盘）：工作区登记处 `<dataDir>/task-workspaces/registry.json`
 *     ∪ 盘上实况 `<dataDir>/task-workspaces/<taskId>/worktree`。
 *
 * 禁止事项：
 *   1. 在这里做判据 —— 分类口径只有一份（task-workspace-reconcile.ts）；
 *   2. 自动删盘 —— 孤儿 worktree 只出**回收建议清单**，删盘归既有 reclaim CLI；
 *   3. 新造失败码 / 新造相位 —— 判死沿用既有对账死因词表；
 *   4. 改写任务行的终态 —— 名册那一行的终态由既有 running 对账通道拥有，
 *      本单只出**判定 + 审计留痕**（并发写同一行会与既有通道抢）；
 *   5. 无界 IO —— /proc 扫描、git 探测、工作区枚举都有上限。
 *
 * @since task_1797399463686_10（跨重启对账：启动核对任务/进程/worktree 三方一致）。
 */

import { execFile } from 'child_process';
import { promises as fs, readdirSync, readFileSync, readlinkSync } from 'fs';
import type { Dirent } from 'fs';
import path from 'path';

import type { TaskStatus } from '../../core/types';

import type { SqliteDatabaseLike } from './persistence/game-save-dao';
import { CHARACTER_TASKS_TABLE, loadInFlightTasks } from './persistence/task-record-dao';
import type { TaskArtifactRescue } from './task-artifact-rescue';
import {
  readTaskWorkspaceRegistry,
  type TaskWorkspaceRegistryEntry,
} from './task-workspace-lifecycle-node';
import type { TaskWorkspaceReclaimItem } from './task-workspace-reclaim';
import { planTaskWorkspaceReclaim } from './task-workspace-reclaim-node';
import {
  decideTaskWorkspaceReconcile,
  type ReconcileLedgerTask,
  type ReconcileLiveWorker,
  type ReconcileRosterTask,
  type ReconcileWorkspace,
  type TaskWorkspaceReconcilePlan,
} from './task-workspace-reconcile';
import { readWorkspaceLedger, ledgerWorkspaceReconciled, type WorkspaceLedgerEntry } from './workspace-lifecycle-ledger-node';

const DEFAULT_GIT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
/** /proc 扫描的 pid 上限（性能硬约束：一次对账最多扫这么多进程目录）。 */
const DEFAULT_MAX_PROBE_PIDS = 4096;
/** git 证据探测的工作区上限（只探在途与台账在途的那些，其余不探）。 */
const DEFAULT_MAX_WORKSPACE_PROBES = 64;
/** 在途任务读口的上限（防止一条脏库把内存吃穿）。 */
const DEFAULT_MAX_INFLIGHT_ROWS = 5000;
/** 审计账本的条数上限（超出丢最旧 —— 审计留痕有界，不随轮次无限增长）。 */
const AUDIT_MAX_LINES = 200;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...args],
      { cwd, timeout: options.timeoutMs, maxBuffer: options.maxBuffer, windowsHide: true, encoding: 'utf8' },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // ENOTDIR：路径的某一段是个文件 ⇒ 这个路径不存在（不当异常抛）。
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

// ============================================================================
// 选项与结果形状
// ============================================================================

export interface NodeTaskWorkspaceReconcileOptions {
  /** 全局数据根（登记处 / 台账 / 现场都在它下面）。 */
  readonly dataDir: string;
  /** 任务真相源（名册侧的在途行从它读）。 */
  readonly db: SqliteDatabaseLike;
  /** 既有打捞口（规则①）；缺省 = 不打捞（报告里如实写明缺口）。 */
  readonly rescueTaskArtifacts?: TaskArtifactRescue;
  /** 存活 worker 进程口（规则 B）；缺省 = 读 /proc 探。 */
  readonly listLiveWorkers?: () => Promise<readonly ReconcileLiveWorker[]>;
  /** 时钟（测试可注入）。 */
  readonly now?: () => number;
  /** 日志口（缺省静默）。 */
  readonly logger?: (line: string) => void;
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
  /** 伪 /proc 根（单测用；缺省 = 真 /proc）。 */
  readonly procRoot?: string;
  readonly maxProbePids?: number;
  readonly maxWorkspaceProbes?: number;
}

/** 回收建议清单里的一条（规则③的产物）。 */
export interface TaskWorkspaceReclaimSuggestion {
  readonly taskId: string;
  readonly directory: string;
  readonly branch: string;
  /** 既有 reclaim 判据给出的动作（skip / reclaim_workspace / …）。 */
  readonly action: string;
  /** 既有 reclaim 判据给出的原因码。 */
  readonly reason: string;
  /** 人话补充。 */
  readonly detail?: string;
  /** 登记处有没有这一条（false = 登记处外，既有回收 CLI 覆盖不到）。 */
  readonly registered: boolean;
}

/** 打捞结果（规则①的产物）。 */
export interface TaskWorkspaceRescueOutcome {
  readonly taskId: string;
  readonly directory: string;
  /** 打捞是否真的落了现场。 */
  readonly saved: boolean;
  /** 现场目录（落盘成功时）。 */
  readonly artifactDirectory?: string;
  /** 未提交改动条数。 */
  readonly changes?: number;
  /** 如实透出的缺口（没打捞口 / 打捞失败 / 没有可存的东西）。 */
  readonly gap?: string;
}

/** 一次对账的完整结果。 */
export interface TaskWorkspaceReconcileReport {
  readonly startedAt: number;
  readonly finishedAt: number;
  /** 判定（六类分桶）。 */
  readonly plan: TaskWorkspaceReconcilePlan;
  /** 规则①：打捞结果。 */
  readonly rescued: readonly TaskWorkspaceRescueOutcome[];
  /** 规则②：台账被判死（迁出在途态）的任务 id。 */
  readonly ledgerDead: readonly string[];
  /** 规则③：回收建议清单。 */
  readonly reclaimSuggestions: readonly TaskWorkspaceReclaimSuggestion[];
  /** 如实透出的缺口（打捞口缺失 / 台账读不到 / 证据探不到 …）。 */
  readonly gaps: readonly string[];
}

// ============================================================================
// 事实采集
// ============================================================================

/** 一个待判定的候选工作区（登记处里的 + 盘上多出来的）。 */
interface WorkspaceCandidate {
  readonly taskId: string;
  readonly directory: string;
  readonly branch: string;
  readonly baseCommit: string;
  /** 登记处有没有这一条。 */
  readonly registered: boolean;
  /** 归属的数据根（台账 / 审计都落它下面）。 */
  readonly root: string;
}

/** 一个数据根（登记处 + 台账 + 盘上实况都在它下面）。 */
interface WorkspaceRoot {
  /** 数据根本身（登记处读口要的就是它）。 */
  readonly dataDir: string;
}

/**
 * 枚举要扫的数据根：全局数据根 + 它下面的项目数据根（`<dataDir>/projects/<id>`）。
 *
 * why 两个都扫：登记处有两代布局 —— 平铺（`<dataDir>/task-workspaces/`）与
 *   项目分域（`<dataDir>/projects/<id>/task-workspaces/`）；只扫一个就会漏掉另一代的
 *   孤儿 worktree。
 */
async function enumerateRoots(dataDir: string): Promise<WorkspaceRoot[]> {
  const roots: WorkspaceRoot[] = [{ dataDir }];
  const projectsDir = path.join(dataDir, 'projects');
  let entries: string[];
  try {
    entries = await fs.readdir(projectsDir);
  } catch {
    return roots; // 没有项目分域（老布局）⇒ 只有全局根。
  }
  for (const entry of entries) {
    const candidate = path.join(projectsDir, entry);
    try {
      const stat = await fs.stat(candidate);
      if (!stat.isDirectory()) continue;
    } catch {
      continue;
    }
    roots.push({ dataDir: candidate });
  }
  return roots;
}

/** 登记处里的候选（已回收 / 已销毁的条目不再当候选）。 */
function candidatesFromRegistry(
  entries: readonly TaskWorkspaceRegistryEntry[],
  root: string,
): WorkspaceCandidate[] {
  return entries
    .filter((entry) => entry.state !== 'recycled' && entry.state !== 'reclaimed')
    .map((entry) => ({
      taskId: entry.taskId,
      directory: entry.directory,
      branch: entry.branch,
      baseCommit: entry.baseCommit,
      registered: true,
      root,
    }));
}

/**
 * 盘上多出来的工作区（登记处外 ⇒ 规则③ 的「registry 外」那一类）。
 *
 * 形状：`<dataDir>/task-workspaces/<taskId>/worktree`。
 */
async function candidatesFromDisk(
  root: string,
  known: ReadonlyMap<string, WorkspaceCandidate>,
): Promise<WorkspaceCandidate[]> {
  const workspacesDir = path.join(root, 'task-workspaces');
  let entries: Dirent[];
  try {
    entries = await fs.readdir(workspacesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: WorkspaceCandidate[] = [];
  for (const entry of entries) {
    // 登记处那几个文件（registry.json / 对账名单 / 审计账本）不是工作区目录。
    if (!entry.isDirectory()) continue;
    if (known.has(entry.name)) continue;
    const directory = path.join(workspacesDir, entry.name, 'worktree');
    if (!(await pathExists(directory))) continue;
    found.push({
      taskId: entry.name,
      directory,
      branch: '',
      baseCommit: '',
      registered: false,
      root,
    });
  }
  return found;
}

/** 台账里的在途记录（A 的另一半）。 */
function ledgerFactsOf(records: readonly WorkspaceLedgerEntry[]): ReconcileLedgerTask[] {
  return records
    .filter((record) => record.state === 'active' || record.state === 'restored')
    .map((record) => ({
      taskId: record.taskId,
      path: record.path,
      branch: record.branch,
      state: record.state,
      updatedAt: record.updatedAt,
    }));
}

/** 名册里的在途行（A 的名册侧）。 */
function rosterFactsOf(rows: ReturnType<typeof loadInFlightTasks>): ReconcileRosterTask[] {
  return rows.map((row) => ({
    taskId: row.id,
    status: row.status,
    sessionId: typeof row.sessionId === 'string' && row.sessionId.length > 0 ? row.sessionId : null,
  }));
}

/** 任务行在不在（区分「查无此行」与「行在但不是活态」）。 */
function taskRowExists(db: SqliteDatabaseLike, taskId: string): boolean {
  try {
    const row = db
      .prepare(`SELECT id FROM ${CHARACTER_TASKS_TABLE} WHERE id = ?`)
      .get(taskId) as { id?: unknown } | undefined;
    return row !== undefined && row !== null;
  } catch {
    return true; // 读不到 ⇒ 保守当「行在」（不误判成无归属的孤儿）。
  }
}

/** 读一条任务行的 task_meta（判续接证据用）。 */
function readTaskMeta(db: SqliteDatabaseLike, taskId: string): Record<string, unknown> {
  try {
    const row = db
      .prepare(`SELECT task_meta FROM ${CHARACTER_TASKS_TABLE} WHERE id = ?`)
      .get(taskId) as { task_meta?: unknown } | undefined;
    if (typeof row?.task_meta !== 'string' || row.task_meta.length === 0) return {};
    const parsed: unknown = JSON.parse(row.task_meta);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** restartResume 标记的形状（与既有对账同一份判据）。 */
function hasRestartResumeMarker(db: SqliteDatabaseLike, taskId: string): boolean {
  const marker = readTaskMeta(db, taskId)['restartResume'];
  if (typeof marker !== 'object' || marker === null || Array.isArray(marker)) return false;
  const record = marker as Record<string, unknown>;
  return (
    typeof record.sessionId === 'string' &&
    record.sessionId.length > 0 &&
    typeof record.interruptedAt === 'number' &&
    Number.isFinite(record.interruptedAt)
  );
}

/**
 * 哪些任务**可续接**（既有续接证据齐全 ⇒ 既有通道能把活接回去）。
 *
 * 口径与既有 running 对账同款：有会话 id + 有 restartResume 标记 + 登记处有一条
 *   active 记录指着同一个工作区。缺任何一样 ⇒ 不可续接。
 */
function resumableTaskIdsOf(
  db: SqliteDatabaseLike,
  roster: readonly ReconcileRosterTask[],
  candidates: readonly WorkspaceCandidate[],
): string[] {
  const activeByTask = new Map(
    candidates.filter((candidate) => candidate.registered).map((candidate) => [candidate.taskId, candidate]),
  );
  const resumable: string[] = [];
  for (const task of roster) {
    if (task.status !== 'running') continue;
    if (!task.sessionId) continue;
    if (!hasRestartResumeMarker(db, task.taskId)) continue;
    if (!activeByTask.has(task.taskId)) continue;
    resumable.push(task.taskId);
  }
  return resumable;
}

// ============================================================================
// B：存活 worker 进程探针
// ============================================================================

/**
 * 读 /proc 找「以某个候选工作区为 cwd 的活进程」—— 那就是那个任务还活着的 worker。
 *
 * why 这条口径成立：托管的 CLI 就在它自己的工作区里跑（cwd = worktree）。
 *   **跨重启也认得** —— 旧 service 拉起的 CLI 还活着时，它仍在那个 worktree 里干活
 *   （这正是「重启后 worker 消失、其实还在磁盘上干活」那类漂移的识别点）。
 *
 * why 还要看 cmdline：cwd 读不到（权限 / 进程刚退出）时，命令行里通常还带着任务号。
 */
export function probeLiveWorkersByWorkspace(
  candidates: readonly WorkspaceCandidate[],
  options: { readonly procRoot?: string; readonly maxPids?: number } = {},
): ReconcileLiveWorker[] {
  const procRoot = options.procRoot ?? '/proc';
  const maxPids = options.maxPids ?? DEFAULT_MAX_PROBE_PIDS;
  if (candidates.length === 0) return [];
  let entries: string[];
  try {
    entries = readdirSync(procRoot);
  } catch {
    return []; // /proc 读不了 ⇒ 探不到（不猜，也不当成「都死了」——由上层如实记缺口）。
  }
  const byTask = new Map(candidates.map((candidate) => [candidate.taskId, candidate]));
  const found = new Map<string, ReconcileLiveWorker>();
  let scanned = 0;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    if (scanned >= maxPids) break;
    const pid = Number(entry);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
    scanned += 1;
    let cwd: string | null = null;
    try {
      cwd = readlinkSync(`${procRoot}/${pid}/cwd`);
    } catch {
      cwd = null;
    }
    let cmdline = '';
    try {
      cmdline = readFileSync(`${procRoot}/${pid}/cmdline`, 'utf8');
    } catch {
      cmdline = '';
    }
    for (const candidate of candidates) {
      if (found.has(candidate.taskId)) continue;
      const inWorkspace = cwd !== null && isInside(cwd, candidate.directory);
      const mentionsTask = cmdline.includes(candidate.taskId);
      if (!inWorkspace && !mentionsTask) continue;
      found.set(candidate.taskId, {
        taskId: candidate.taskId,
        sessionId: null,
        pid,
      });
    }
    if (found.size === byTask.size) break;
  }
  return [...found.values()];
}

/** 路径 a 是否在目录 b 之内（b 本身也算）。 */
function isInside(candidatePath: string, directory: string): boolean {
  const resolved = path.resolve(candidatePath);
  const root = path.resolve(directory);
  return resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`);
}

// ============================================================================
// C：工作区事实与「干活痕迹」探测
// ============================================================================

/** 一个工作区的证据探测结果。 */
interface WorkspaceEvidence {
  readonly hasWorkEvidence: boolean;
  readonly evidenceKnown: boolean;
  readonly detail: string;
}

/**
 * 探一个工作区有没有「干活痕迹」：未提交改动 / 相对基点的新提交。
 *
 * why 证据未知 ≠ 没有痕迹：git 探不到（目录不是仓 / 权限）时如实标 unknown，
 *   让上层按「有痕迹」处理（宁可打捞一次，也不静默判死）。
 */
async function probeWorkEvidence(
  candidate: WorkspaceCandidate,
  gitOptions: { readonly timeoutMs: number; readonly maxBuffer: number },
): Promise<WorkspaceEvidence> {
  try {
    const [status, ahead] = await Promise.all([
      runGit(candidate.directory, ['status', '--porcelain'], gitOptions),
      candidate.baseCommit
        ? runGit(candidate.directory, ['rev-list', '--count', `${candidate.baseCommit}..HEAD`], gitOptions)
        : Promise.resolve(''),
    ]);
    const changes = status.split(/\r?\n/).filter((line) => line.length > 0).length;
    const commits = ahead.trim().length > 0 ? Number(ahead.trim()) : 0;
    const hasWorkEvidence = changes > 0 || (Number.isFinite(commits) && commits > 0);
    return {
      hasWorkEvidence,
      evidenceKnown: true,
      detail: `未提交改动 ${changes} 处；相对基点新增提交 ${Number.isFinite(commits) ? commits : 0} 个`,
    };
  } catch (error) {
    return {
      hasWorkEvidence: true,
      evidenceKnown: false,
      detail: `证据探不到（${describe(error)}）⇒ 按「有痕迹」处理，不静默判死`,
    };
  }
}

// ============================================================================
// 主流程
// ============================================================================

/**
 * 做一次跨重启三方对账。
 *
 * 幂等：同一份盘上事实重复对账 ⇒ 同一份判定（判据是纯函数）。
 *   副作用只有三处，且都幂等：台账迁态（合法迁移，重复调用第二次是非法迁移 ⇒ 如实不动）、
 *   回收建议清单覆盖写（同一份事实 ⇒ 同一份清单）、审计追加（轮转有界，超上限丢最旧）。
 */
export async function reconcileTaskWorkspacesOnStartup(
  options: NodeTaskWorkspaceReconcileOptions,
): Promise<TaskWorkspaceReconcileReport> {
  const startedAt = (options.now ?? Date.now)();
  const logger = options.logger ?? ((): void => undefined);
  const gitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const gaps: string[] = [];
  const rescued: TaskWorkspaceRescueOutcome[] = [];
  const ledgerDead: string[] = [];
  const reclaimSuggestions: TaskWorkspaceReclaimSuggestion[] = [];

  // —— 事实采集 ——
  const roots = await enumerateRoots(options.dataDir);
  const candidates = new Map<string, WorkspaceCandidate>();
  const ledgerFacts: ReconcileLedgerTask[] = [];
  const registryByRoot = new Map<string, readonly TaskWorkspaceRegistryEntry[]>();
  for (const root of roots) {
    let entries: readonly TaskWorkspaceRegistryEntry[] = [];
    try {
      entries = await readTaskWorkspaceRegistry(root.dataDir);
    } catch (error) {
      gaps.push(`登记处读取失败（${root.dataDir}）：${describe(error)}`);
    }
    registryByRoot.set(root.dataDir, entries);
    for (const candidate of candidatesFromRegistry(entries, root.dataDir)) {
      candidates.set(candidate.taskId, candidate);
    }
    try {
      ledgerFacts.push(...ledgerFactsOf(await readWorkspaceLedger(root.dataDir)));
    } catch (error) {
      gaps.push(`台账读取失败（${root.dataDir}）：${describe(error)}`);
    }
    for (const candidate of await candidatesFromDisk(root.dataDir, candidates)) {
      candidates.set(candidate.taskId, candidate);
    }
  }

  const candidateList = [...candidates.values()];

  // 名册（在途行）。
  let roster: ReconcileRosterTask[] = [];
  try {
    roster = rosterFactsOf(loadInFlightTasks(options.db, { limit: DEFAULT_MAX_INFLIGHT_ROWS }));
  } catch (error) {
    gaps.push(`名册在途行读取失败：${describe(error)}`);
  }

  // 存活 worker 进程。
  let liveWorkers: ReconcileLiveWorker[] = [];
  try {
    liveWorkers = options.listLiveWorkers
      ? [...(await options.listLiveWorkers())]
      : probeLiveWorkersByWorkspace(candidateList, {
          ...(options.procRoot ? { procRoot: options.procRoot } : {}),
          ...(options.maxProbePids ? { maxPids: options.maxProbePids } : {}),
        });
  } catch (error) {
    gaps.push(`存活 worker 进程探测失败：${describe(error)}`);
  }

  // 干活痕迹（只探在途与台账在途的那些 —— 其余用不到，省掉无谓的 git 开销）。
  // 探测上限兑现注入选项（缺省 64）；预算是「省开销」的闸，不是「判死」的依据。
  const maxWorkspaceProbes = Math.max(0, options.maxWorkspaceProbes ?? DEFAULT_MAX_WORKSPACE_PROBES);
  const inFlightIds = new Set<string>([
    ...roster.map((task) => task.taskId),
    ...ledgerFacts.map((record) => record.taskId),
  ]);
  const workspaces: ReconcileWorkspace[] = [];
  let probed = 0;
  for (const candidate of candidateList) {
    const exists = await pathExists(candidate.directory).catch(() => false);
    const wantsProbe = exists && inFlightIds.has(candidate.taskId);
    let evidence: WorkspaceEvidence;
    if (wantsProbe && probed < maxWorkspaceProbes) {
      probed += 1;
      evidence = await probeWorkEvidence(candidate, gitOptions);
    } else if (wantsProbe) {
      // 预算耗尽 ⇒ 证据未知 ≠ 没有痕迹：按「有痕迹」处理（宁可打捞一次，也不静默判死 ——
      //   与 probeWorkEvidence 探不到时的同一口径），如实记缺口，不冒充「确认无痕迹」。
      evidence = {
        hasWorkEvidence: true,
        evidenceKnown: false,
        detail: `探测预算耗尽（上限 ${maxWorkspaceProbes}）⇒ 未探测；按「有痕迹」处理，不静默判死`,
      };
      gaps.push(`工作区证据未探测（预算耗尽，上限 ${maxWorkspaceProbes}）：${candidate.taskId}`);
    } else {
      evidence = {
        hasWorkEvidence: false,
        evidenceKnown: true,
        detail: '未探测（在途集合之外）',
      };
    }
    workspaces.push({
      taskId: candidate.taskId,
      directory: candidate.directory,
      branch: candidate.branch,
      exists,
      hasWorkEvidence: evidence.hasWorkEvidence,
      evidenceKnown: evidence.evidenceKnown,
      detail: evidence.detail,
      registered: candidate.registered,
    });
  }

  // 无任务归属（查无此行）。
  const unknownTaskIds = candidateList
    .filter((candidate) => !taskRowExists(options.db, candidate.taskId))
    .map((candidate) => candidate.taskId);

  const plan = decideTaskWorkspaceReconcile({
    roster,
    ledger: ledgerFacts,
    liveWorkers,
    workspaces,
    resumableTaskIds: resumableTaskIdsOf(options.db, roster, candidateList),
    unknownTaskIds,
  });

  // —— 规则①：打捞（进程死了，工作区还在干活）——
  if (plan.rescues.length > 0 && !options.rescueTaskArtifacts) {
    gaps.push('规则① 找到待打捞的工作区，但本单没有打捞口（rescueTaskArtifacts 未装配）');
  }
  for (const item of plan.rescues) {
    if (!options.rescueTaskArtifacts || item.directory === null) {
      rescued.push({
        taskId: item.taskId,
        directory: item.directory ?? '',
        saved: false,
        gap: options.rescueTaskArtifacts ? '工作区路径缺失' : '未装配打捞口',
      });
      continue;
    }
    const candidate = candidates.get(item.taskId);
    const result = await options.rescueTaskArtifacts({
      taskId: item.taskId,
      cwd: item.directory,
      // 原执行进程的内存 recorder 已随进程消失；落盘事件不属于本对账口径，空日志不伪造现场。
      sessionLog: '',
      ...(candidate?.baseCommit ? { baseCommit: candidate.baseCommit } : {}),
      // 已有提交但没有未提交改动时也要留证（否则「已交付但未合并」的成果会丢）。
      includeClean: true,
    });
    if (!result) {
      rescued.push({
        taskId: item.taskId,
        directory: item.directory,
        saved: false,
        gap: '打捞口没保住现场（现场目录不存在 / 不是 git 工作区 / 保存失败）',
      });
      continue;
    }
    rescued.push({
      taskId: item.taskId,
      directory: item.directory,
      saved: true,
      artifactDirectory: result.directory,
      changes: result.changes,
    });
  }

  // —— 规则②：判死（台账那条记录迁出在途态；名册那一行的终态归既有通道）——
  const rosterIds = new Set(roster.map((task) => task.taskId));
  for (const item of plan.deaths) {
    // 名册里还有在途行 ⇒ 那一行的终态由既有 running 对账通道拥有，本单不抢写。
    if (rosterIds.has(item.taskId)) continue;
    const candidate = candidates.get(item.taskId);
    if (!candidate) continue;
    // 台账判死：那条记录不再「在用」（迁 archived，现场留着，删盘归既有 reclaim 通道）。
    const moved = await ledgerWorkspaceReconciled(
      candidate.root,
      {
        taskId: candidate.taskId,
        path: candidate.directory,
        branch: candidate.branch,
        baseCommit: candidate.baseCommit,
      },
      item.reason,
      logger,
    );
    if (moved) ledgerDead.push(item.taskId);
    else gaps.push(`台账判死未落账（${candidate.taskId}）：台账里没有这条记录或迁移非法`);
  }

  // —— 规则③：孤儿 worktree ⇒ 回收建议清单（既有 reclaim 语义）——
  if (plan.orphans.length > 0) {
    const reclaimByTask = await collectReclaimVerdicts(options, roots, registryByRoot, logger);
    for (const item of plan.orphans) {
      const verdict = reclaimByTask.get(item.taskId);
      reclaimSuggestions.push({
        taskId: item.taskId,
        directory: item.directory ?? '',
        branch: item.branch ?? '',
        action: verdict?.action ?? 'skip',
        reason: verdict?.reason ?? (item.reason === 'registry_missing' ? 'registry_missing' : 'no_task_attribution'),
        ...(verdict?.detail ? { detail: verdict.detail } : {}),
        registered: item.reason !== 'registry_missing',
      });
    }
  }

  const finishedAt = (options.now ?? Date.now)();
  const report: TaskWorkspaceReconcileReport = {
    startedAt,
    finishedAt,
    plan,
    rescued,
    ledgerDead,
    reclaimSuggestions,
    gaps,
  };
  // 只在真正有候选工作区的数据根下留痕（没有候选的根不必凭空多两个文件）。
  const touchedRoots = roots.filter((root) =>
    candidateList.some((candidate) => candidate.root === root.dataDir),
  );
  await writeReconcileArtifacts(touchedRoots, report, logger);
  return report;
}

/** 取既有 reclaim 判据对孤儿给出的动作（走既有 reclaim CLI 的同一份判据）。 */
async function collectReclaimVerdicts(
  options: NodeTaskWorkspaceReconcileOptions,
  roots: readonly WorkspaceRoot[],
  registryByRoot: ReadonlyMap<string, readonly TaskWorkspaceRegistryEntry[]>,
  logger: (line: string) => void,
): Promise<Map<string, TaskWorkspaceReclaimItem>> {
  const verdicts = new Map<string, TaskWorkspaceReclaimItem>();
  for (const root of roots) {
    if ((registryByRoot.get(root.dataDir) ?? []).length === 0) continue;
    try {
      const plan = await planTaskWorkspaceReclaim({
        dataDir: root.dataDir,
        getTaskStatus: (taskId) => {
          try {
            const row = options.db
              .prepare(`SELECT status FROM ${CHARACTER_TASKS_TABLE} WHERE id = ?`)
              .get(taskId) as { status?: unknown } | undefined;
            return typeof row?.status === 'string' ? (row.status as TaskStatus) : undefined;
          } catch {
            return undefined;
          }
        },
        logger,
      });
      for (const item of plan.items) verdicts.set(item.taskId, item);
    } catch (error) {
      logger(`[workspace-reconcile] 既有回收判据读取失败（${root.dataDir}）：${describe(error)}`);
    }
  }
  return verdicts;
}

// ============================================================================
// 留痕：审计 + 回收建议清单
// ============================================================================

/** 审计账本路径（登记处目录下 —— 与既有落盘件同域，运维一眼看得见）。 */
function reconcileAuditPath(root: string): string {
  return path.join(root, 'task-workspaces', 'reconcile-audit.jsonl');
}

/** 回收建议清单路径。 */
function reconcileSuggestionPath(root: string): string {
  return path.join(root, 'task-workspaces', 'reconcile-suggestions.json');
}

/**
 * 落盘：审计（append-only，轮转有界）+ 回收建议清单（每次覆盖，有界）。
 *
 * why 审计要轮转：append-only 的账本会随轮次无限增长 ⇒ 有界是硬要求
 *   （超出上限丢最旧的一批）。
 */
async function writeReconcileArtifacts(
  roots: readonly WorkspaceRoot[],
  report: TaskWorkspaceReconcileReport,
  logger: (line: string) => void,
): Promise<void> {
  const line = JSON.stringify({
    at: new Date(report.finishedAt).toISOString(),
    stats: report.plan.stats,
    rescues: report.plan.rescues.map((item) => ({ taskId: item.taskId, reason: item.reason })),
    deaths: report.plan.deaths.map((item) => ({ taskId: item.taskId, reason: item.reason })),
    orphans: report.plan.orphans.map((item) => ({ taskId: item.taskId, reason: item.reason })),
    liveWithoutTask: report.plan.liveWithoutTask.map((item) => ({ taskId: item.taskId, pid: item.pid })),
    rescued: report.rescued.map((item) => ({ taskId: item.taskId, saved: item.saved })),
    ledgerDead: report.ledgerDead,
    gaps: report.gaps,
  });
  for (const root of roots) {
    try {
      const auditPath = reconcileAuditPath(root.dataDir);
      await fs.mkdir(path.dirname(auditPath), { recursive: true });
      let existing: string[] = [];
      try {
        existing = (await fs.readFile(auditPath, 'utf8')).split('\n').filter((row) => row.length > 0);
      } catch {
        existing = [];
      }
      const next = [...existing, line].slice(-AUDIT_MAX_LINES);
      await fs.writeFile(auditPath, `${next.join('\n')}\n`, 'utf8');
    } catch (error) {
      logger(`[workspace-reconcile] 审计落盘失败（${root.dataDir}）：${describe(error)}`);
    }
    try {
      const suggestionPath = reconcileSuggestionPath(root.dataDir);
      await fs.mkdir(path.dirname(suggestionPath), { recursive: true });
      await fs.writeFile(
        suggestionPath,
        `${JSON.stringify(
          {
            version: 1,
            generatedAt: new Date(report.finishedAt).toISOString(),
            note: '回收建议清单（只列不删）：删盘走既有 reclaim CLI',
            items: report.reclaimSuggestions,
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
    } catch (error) {
      logger(`[workspace-reconcile] 回收建议清单落盘失败（${root.dataDir}）：${describe(error)}`);
    }
  }
}
