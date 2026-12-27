/**
 * 终态工作区回收的 Node 实现（git + fs）。
 *
 * 职责分层（@since task_1797157995728_13）：
 *   - **判据**在 @stratix-rts/task-engine（`decideWorkspaceReclaim`）：纯函数，无 IO。
 *     本文件只做两件事：把事实查出来喂进去；拿到判定后执行动作。
 *   - **dry-run 与真执行共用同一条判定路径**（`buildPlan`）⇒
 *     清单与实际动作不可能漂移（SPEC 要求「dry-run 清单与实际执行一致」）。
 *
 * 口径（SPEC §回收策略）：
 *   ① 任务终态（completed / failed / cancelled）且（结果信封已被读走 或 超过保留期）；
 *   ② 显式 retain 的工作区永不被回收；
 *   ③ 分支已合并进 base ⇒ 连分支一起删；未合并 ⇒ 只删工作区，分支留着；
 *   ④ 回收前把现场保存物（结果信封快照 / workspace.diff / session.log）留在
 *      task-artifacts/<taskId>/ —— 回收后读口（stratix_task_result / stratix_task_list）
 *      仍然返回完整信封与 diff（读口不依赖工作区存在）。
 *
 * 纪律：
 *   1. **删盘防线**：只删 `<dataDir>/task-workspaces/<taskId>/worktree*` 形状的目录
 *      （与工作区 GC 共用 `managedWorkspaceDirectory` 这一把尺）—— 登记损坏也不删根外任何东西；
 *   2. **不猜**：任务查不到 / 相位读不出来 ⇒ 跳过（不凭登记处的 outcome 猜终态）；
 *   3. **失败不吞**：单条失败只记在该条清单项上（executed=false + error），不中断其余条目；
 *   4. **有界**：一次扫描读一次登记处、每个源检出问一次 git（不随条目数线性放大 git 调用）。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { decideWorkspaceReclaim } from '@stratix-rts/task-engine';

import type { TaskStatus } from '../../core/types';

import { readTaskEnvelopeRead } from './task-envelope-read';
import {
  loadWorkspaceGcConfig,
  managedWorkspaceDirectory,
  readTaskWorkspaceRegistry,
  removeTaskWorkspaceRegistryEntry,
  type TaskWorkspaceRegistryEntry,
} from './task-workspace-lifecycle-node';
import type {
  TaskWorkspaceReclaimItem,
  TaskWorkspaceReclaimOptions,
  TaskWorkspaceReclaimPlan,
  TaskWorkspaceReclaimReport,
} from './task-workspace-reclaim';

const DEFAULT_GIT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 现场保存物的文件名（与工作区现场保存器同款命名，读口按同一批名字找）。 */
const ARTIFACT_WORKSPACE_DIFF = 'workspace.diff';
const ARTIFACT_UNCOMMITTED_DIFF = 'uncommitted.diff';
const ARTIFACT_UNTRACKED = 'untracked.txt';
const ARTIFACT_STATUS = 'status.txt';
const ARTIFACT_SESSION_LOG = 'session.log';
const ARTIFACT_ENVELOPE = 'envelope.json';

export type GitOptions = { readonly timeoutMs: number; readonly maxBuffer: number };

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(cwd: string, args: readonly string[], options: GitOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], {
      cwd,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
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

/**
 * 跑 git 并取**退出码**（null = 跑不起来）。
 *
 * why 需要退出码而不只是输出：`git diff --quiet` 用退出码表达「有没有差异」
 *   （0 = 无差异 / 1 = 有差异 / >1 = 出错），stdout 是空的 ⇒ 光看输出判不了。
 */
function runGitExitCode(cwd: string, args: readonly string[], options: GitOptions): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      [...args],
      {
        cwd,
        timeout: options.timeoutMs,
        maxBuffer: options.maxBuffer,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error) => {
        if (!error) {
          resolve(0);
          return;
        }
        const code = (error as NodeJS.ErrnoException & { code?: number | string }).code;
        resolve(typeof code === 'number' ? code : null);
      }
    );
  });
}

/** 工作区 WIP 事实（两条腿 + 派生结论）。 */
export interface WorkspaceWipFacts {
  /** 还有未提交 / 未跟踪的改动（`git status --porcelain` 非空）。 */
  readonly dirty: boolean;
  /** 相对基点有**内容差异**的提交（空提交不算：没有可继承的内容）。 */
  readonly hasContentDiff: boolean;
  /** 派生：有没有 WIP（两条腿任一为真）。 */
  readonly hasWip: boolean;
}

/**
 * 工作区是否留有 WIP（返修要继承的现场）。
 *
 * 口径（两条腿）：
 *   ① **脏**：`git status --porcelain` 非空（未提交改动 / 未跟踪文件）；
 *   ② **有内容的新提交**：`git diff --quiet <基点> HEAD` 退出码 = 1。
 *
 * why 不看「HEAD != 基点」：收尾快照只在**有暂存改动**时才造 WIP 提交
 *   （task-workspace-lifecycle-node.ts 的 settle）⇒ 没改动的任务天然没有新提交；
 *   而**空提交**（提交了但内容没变）也不构成可继承的现场 ⇒ 按内容差异判更准。
 *
 * why 判不出来（git 跑不动 / 退出码异常）⇒ 当作**有 WIP**
 *   （宁可漏删不可误删：现场先留着，等阈值兜底那一轮再看）。
 *
 * @since task_1798117036118_55
 */
export async function detectWorkspaceWip(
  entry: TaskWorkspaceRegistryEntry,
  gitOptions: GitOptions
): Promise<WorkspaceWipFacts> {
  if (!(await pathExists(entry.directory))) {
    // 工作区不在盘上 ⇒ 没有现场可继承（分支上的提交另有分支口径管）。
    return { dirty: false, hasContentDiff: false, hasWip: false };
  }
  const status = await runGit(entry.directory, ['status', '--porcelain'], gitOptions).catch(() => null);
  if (status === null) {
    return { dirty: true, hasContentDiff: true, hasWip: true };
  }
  const dirty = status.trim().length > 0;
  const diffCode = await runGitExitCode(
    entry.directory,
    ['diff', '--quiet', entry.baseCommit, 'HEAD'],
    gitOptions
  );
  if (diffCode === null || diffCode > 1) {
    // 判不出来（git 出错）⇒ 当作有 WIP（保守：现场先留）。
    return { dirty, hasContentDiff: true, hasWip: true };
  }
  const hasContentDiff = diffCode === 1;
  return { dirty, hasContentDiff, hasWip: dirty || hasContentDiff };
}

/** 一个源检出（仓库）的事实快照。 */
export interface RepoFacts {
  /** 本地分支名全集。 */
  readonly branches: ReadonlySet<string>;
  /** base 键（baseRef 或 baseCommit）→ 解析出的提交号。 */
  readonly baseCommits: ReadonlyMap<string, string>;
  /** base 提交号 → 已合并进它的分支名。 */
  readonly mergedByCommit: ReadonlyMap<string, ReadonlySet<string>>;
  /** 分支 → 挂着它的 worktree 目录。 */
  readonly worktreeBranches: ReadonlyMap<string, string>;
}

/** 解析 `git worktree list --porcelain`：分支 → 工作区目录。 */
function parseWorktreeBranches(text: string): Map<string, string> {
  const result = new Map<string, string>();
  let current: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      current = line.slice('worktree '.length).trim();
      continue;
    }
    if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      if (ref.startsWith('refs/heads/') && current) {
        result.set(ref.slice('refs/heads/'.length), current);
      }
      current = null;
    }
  }
  return result;
}

/**
 * 收集一个源检出的事实（分支表 / base 解析 / 合并表 / worktree 表）。
 *
 * why 是**按仓库**而不是按条目查：存量扫描动辄几百条，逐条跑 git 会把一次扫描拖成几分钟；
 *   按仓库一次性问「有哪些分支」「哪些已合并进 base」「谁挂着 worktree」，
 *   三个 git 调用服务整批条目（性能硬约束：IO 不随条目数线性放大）。
 */
export async function collectRepoFacts(
  sourceRoot: string,
  baseKeys: readonly string[],
  gitOptions: GitOptions
): Promise<RepoFacts> {
  const branches = new Set<string>();
  const baseCommits = new Map<string, string>();
  const mergedByCommit = new Map<string, Set<string>>();
  const worktreeBranches = new Map<string, string>();

  const [branchList, worktreeList] = await Promise.all([
    runGit(sourceRoot, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], gitOptions)
      .catch(() => ''),
    runGit(sourceRoot, ['worktree', 'list', '--porcelain'], gitOptions).catch(() => ''),
  ]);
  for (const line of branchList.split(/\r?\n/)) {
    const name = line.trim();
    if (name.length > 0) branches.add(name);
  }
  for (const [branch, directory] of parseWorktreeBranches(worktreeList)) {
    worktreeBranches.set(branch, directory);
  }

  // base 解析：baseRef（缺省 'HEAD'）→ 提交号；解析不出来时调用方退回 baseCommit。
  for (const key of baseKeys) {
    const resolved = await runGit(
      sourceRoot,
      ['rev-parse', '--verify', '--end-of-options', `${key}^{commit}`],
      gitOptions
    ).then((text) => text.trim()).catch(() => '');
    if (resolved.length > 0) baseCommits.set(key, resolved);
  }
  // 同一个 base 提交只问一次「哪些分支已并进去」。
  for (const commit of new Set(baseCommits.values())) {
    const merged = await runGit(
      sourceRoot,
      ['branch', '--merged', commit, '--format=%(refname:short)'],
      gitOptions
    ).catch(() => '');
    const names = new Set<string>();
    for (const line of merged.split(/\r?\n/)) {
      const name = line.trim();
      if (name.length > 0) names.add(name);
    }
    mergedByCommit.set(commit, names);
  }
  return { branches, baseCommits, mergedByCommit, worktreeBranches };
}

/** 空事实（源检出不可用时：判据一律走「查不到 ⇒ 跳过」）。 */
function emptyRepoFacts(): RepoFacts {
  return {
    branches: new Set<string>(),
    baseCommits: new Map<string, string>(),
    mergedByCommit: new Map<string, ReadonlySet<string>>(),
    worktreeBranches: new Map<string, string>(),
  };
}

interface EntryFacts {
  readonly entry: TaskWorkspaceRegistryEntry;
  readonly status: TaskStatus | string | null | undefined;
  readonly envelopeRead: boolean;
  readonly retentionExpired: boolean;
  readonly activeLease: boolean;
  readonly workspaceExists: boolean;
  readonly workspaceUnsafe: boolean;
  readonly branchExists: boolean;
  readonly branchMerged: boolean | null;
  readonly branchInUse: boolean;
}

/** 终态锚点：优先 endedAt（收尾时刻），退回 createdAt；都无效 ⇒ 不按超期算。 */
function retentionAnchor(entry: TaskWorkspaceRegistryEntry): number | null {
  const endedAt = Date.parse(entry.endedAt ?? '');
  if (Number.isFinite(endedAt)) return endedAt;
  const createdAt = Date.parse(entry.createdAt ?? '');
  if (Number.isFinite(createdAt)) return createdAt;
  return null;
}

/** 查一条登记条目的事实（IO 全在这里；判定不在）。 */
async function gatherEntryFacts(
  entry: TaskWorkspaceRegistryEntry,
  context: {
    readonly options: TaskWorkspaceReclaimOptions;
    readonly repo: RepoFacts;
    readonly now: number;
    readonly retentionMs: number;
  }
): Promise<EntryFacts> {
  const { options, repo, now, retentionMs } = context;
  let status: TaskStatus | string | null | undefined = null;
  try {
    status = await options.getTaskStatus(entry.taskId);
  } catch {
    status = null;
  }
  const envelopeRead = (await readTaskEnvelopeRead(options.dataDir, entry.taskId)) !== null;
  const anchor = retentionAnchor(entry);
  const retentionExpired = anchor !== null && now - anchor > retentionMs;

  let activeLease = entry.state === 'active';
  try {
    activeLease ||= (await options.hasActiveLease?.(entry.taskId)) ?? false;
  } catch {
    activeLease = true;
  }

  const managed = managedWorkspaceDirectory(options.dataDir, entry);
  const onDisk = await pathExists(entry.directory);
  // 目录在、但形状不合规 ⇒ 如实标成「不安全」（不许删），而不是当成「不在」。
  const workspaceExists = onDisk && managed !== null;
  const workspaceUnsafe = onDisk && managed === null;

  const branchExists = repo.branches.has(entry.branch);
  const baseKey = entry.baseRef || 'HEAD';
  const baseCommit = repo.baseCommits.get(baseKey) ?? repo.baseCommits.get(entry.baseCommit);
  const mergedSet = baseCommit ? repo.mergedByCommit.get(baseCommit) : undefined;
  const branchMerged = branchExists ? (mergedSet ? mergedSet.has(entry.branch) : null) : null;
  const holder = repo.worktreeBranches.get(entry.branch);
  let branchInUse = false;
  if (holder && holder !== entry.directory) {
    branchInUse = await pathExists(holder);
  }

  return {
    entry,
    status,
    envelopeRead,
    retentionExpired,
    activeLease,
    workspaceExists,
    workspaceUnsafe,
    branchExists,
    branchMerged,
    branchInUse,
  };
}

function toItem(
  facts: EntryFacts,
  decision: {
    readonly action: TaskWorkspaceReclaimItem['action'];
    readonly reason: string;
    readonly detail?: string;
  }
): TaskWorkspaceReclaimItem {
  return {
    taskId: facts.entry.taskId,
    branch: facts.entry.branch,
    directory: facts.entry.directory,
    status: facts.status ?? null,
    merged: facts.branchMerged,
    action: decision.action,
    reason: decision.reason,
    ...(decision.detail ? { detail: decision.detail } : {}),
    envelopeRead: facts.envelopeRead,
    retentionExpired: facts.retentionExpired,
    retainExplicit: facts.entry.retainExplicit === true,
    artifactDirectory: facts.entry.artifactDirectory ?? null,
  };
}

/** 组装清单（dry-run 与真执行共用）。 */
async function buildPlan(
  options: TaskWorkspaceReclaimOptions,
  mode: 'dry-run' | 'execute'
): Promise<TaskWorkspaceReclaimPlan> {
  const logger = options.logger ?? ((): void => undefined);
  const now = (options.now ?? Date.now)();
  const gitOptions: GitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const config = await loadWorkspaceGcConfig(options.dataDir, logger);
  const retentionMs = config.retainDays * DAY_MS;
  const registry = await readTaskWorkspaceRegistry(options.dataDir);

  // 按源检出分组收集仓库事实（每个仓库一次 git 问询）。
  const bySource = new Map<string, TaskWorkspaceRegistryEntry[]>();
  for (const entry of registry) {
    const group = bySource.get(entry.sourceRoot) ?? [];
    group.push(entry);
    bySource.set(entry.sourceRoot, group);
  }
  const repos = new Map<string, Promise<RepoFacts>>();
  for (const [sourceRoot, entries] of bySource) {
    const baseKeys = new Set<string>();
    for (const entry of entries) {
      baseKeys.add(entry.baseRef || 'HEAD');
      if (entry.baseCommit) baseKeys.add(entry.baseCommit);
    }
    repos.set(sourceRoot, collectRepoFacts(sourceRoot, [...baseKeys], gitOptions));
  }

  const items: TaskWorkspaceReclaimItem[] = [];
  for (const entry of registry) {
    const repo = await (repos.get(entry.sourceRoot) ?? Promise.resolve(emptyRepoFacts()));
    const facts = await gatherEntryFacts(entry, { options, repo, now, retentionMs });
    const decision = decideWorkspaceReclaim({
      taskStatus: facts.status,
      retainExplicit: facts.entry.retainExplicit === true,
      envelopeRead: facts.envelopeRead,
      retentionExpired: facts.retentionExpired,
      activeLease: facts.activeLease,
      workspaceExists: facts.workspaceExists,
      branchExists: facts.branchExists,
      branchMerged: facts.branchMerged,
      branchInUse: facts.branchInUse,
      workspaceUnsafe: facts.workspaceUnsafe,
    });
    items.push(toItem(facts, decision));
  }

  const reclaimable = items.filter((item) => item.action !== 'skip').length;
  return {
    mode,
    retentionDays: config.retainDays,
    items,
    reclaimable,
    skipped: items.length - reclaimable,
  };
}

/** 只列清单（dry-run）：零写动作。 */
export async function planTaskWorkspaceReclaim(
  options: TaskWorkspaceReclaimOptions
): Promise<TaskWorkspaceReclaimPlan> {
  return buildPlan(options, 'dry-run');
}

/** 现场保存物目录：<dataDir>/task-artifacts/<taskId>。 */
function artifactDirectory(options: TaskWorkspaceReclaimOptions, taskId: string): string {
  return path.join(options.dataDir, 'task-artifacts', taskId);
}

/** 执行目录里的日志（session.log 的来源）。 */
function executionLogDirectory(options: TaskWorkspaceReclaimOptions, taskId: string): string {
  return path.join(options.dataDir, 'task-workspaces', taskId, 'execution', 'logs');
}

/**
 * 回收前把现场保存物补齐（结果信封快照 / workspace.diff / session.log）。
 *
 * why 必须在删盘**之前**：diff 与日志都在工作区里，删了就只剩登记处那几个字段。
 *   补齐后读口（stratix_task_result / stratix_task_list）读的是 task-artifacts 下的快照，
 *   与工作区在不在盘上无关。
 */
export async function captureTaskWorkspaceArtifacts(
  entry: TaskWorkspaceRegistryEntry,
  options: TaskWorkspaceReclaimOptions,
  gitOptions: GitOptions
): Promise<{ readonly directory: string; readonly captured: readonly string[] }> {
  const directory = artifactDirectory(options, entry.taskId);
  await fs.mkdir(directory, { recursive: true });
  const captured: string[] = [];

  const ensure = async (name: string, content: string): Promise<void> => {
    const target = path.join(directory, name);
    if (!(await pathExists(target))) {
      await fs.writeFile(target, content, 'utf8');
    }
    captured.push(name);
  };

  // workspace.diff / uncommitted.diff / untracked.txt / status.txt：与现场保存器同款口径。
  if (await pathExists(entry.directory)) {
    const diff = await runGit(entry.directory, ['diff', entry.baseCommit, 'HEAD'], gitOptions)
      .catch(() => null);
    if (diff !== null) await ensure(ARTIFACT_WORKSPACE_DIFF, diff);
    const uncommitted = await runGit(entry.directory, ['diff', 'HEAD'], gitOptions).catch(() => null);
    if (uncommitted !== null) await ensure(ARTIFACT_UNCOMMITTED_DIFF, uncommitted);
    const untracked = await runGit(
      entry.directory,
      ['ls-files', '--others', '--exclude-standard'],
      gitOptions
    ).catch(() => null);
    if (untracked !== null) await ensure(ARTIFACT_UNTRACKED, untracked);
    const status = await runGit(entry.directory, ['status', '--porcelain'], gitOptions).catch(() => null);
    if (status !== null) await ensure(ARTIFACT_STATUS, status);
  }

  // session.log：收尾时保存过就用保存过的；没有就从执行目录的日志拼一份。
  if (!(await pathExists(path.join(directory, ARTIFACT_SESSION_LOG)))) {
    const logsDirectory = executionLogDirectory(options, entry.taskId);
    const names = await fs.readdir(logsDirectory).catch(() => [] as string[]);
    const logs = names.filter((name) => name.endsWith('.log')).sort();
    if (logs.length > 0) {
      const parts: string[] = [];
      for (const name of logs) {
        const content = await fs.readFile(path.join(logsDirectory, name), 'utf8').catch(() => '');
        parts.push(`===== ${name} =====\n${content}`);
      }
      await ensure(ARTIFACT_SESSION_LOG, parts.join('\n'));
    }
  }

  // 结果信封快照（调用方给了读口才有）。
  if (options.getTaskEnvelope) {
    const envelope = await options.getTaskEnvelope(entry.taskId).catch(() => null);
    if (envelope !== null && envelope !== undefined) {
      await ensure(ARTIFACT_ENVELOPE, `${JSON.stringify(envelope, null, 2)}\n`);
    }
  }
  return { directory, captured };
}

/** 删工作区：先走 git（顺带清掉 worktree 元数据），失败再退到 rm + prune。 */
export async function removeWorkspace(
  entry: TaskWorkspaceRegistryEntry,
  dataDir: string,
  gitOptions: GitOptions,
  logger: (line: string) => void
): Promise<void> {
  const managed = managedWorkspaceDirectory(dataDir, entry);
  if (!managed) throw new Error('工作区目录形状不合规，拒绝删除');
  await runGit(entry.sourceRoot, ['worktree', 'remove', '--force', managed], gitOptions).catch(
    (error: unknown) => {
      logger(
        `[workspace-reclaim] git worktree remove 失败（${entry.taskId}），退到 rm + prune：${describe(error)}`
      );
    }
  );
  if (await pathExists(managed)) {
    await fs.rm(managed, { recursive: true, force: true });
  }
  await runGit(entry.sourceRoot, ['worktree', 'prune'], gitOptions).catch(() => undefined);
}

/** 删分支：先 `git branch -d`（安全删），失败再 `-D`（合并与否我们已自己判过）。 */
export async function deleteBranch(
  entry: TaskWorkspaceRegistryEntry,
  gitOptions: GitOptions,
  logger: (line: string) => void
): Promise<void> {
  await runGit(entry.sourceRoot, ['branch', '-d', entry.branch], gitOptions).catch((error: unknown) => {
    logger(
      `[workspace-reclaim] git branch -d 失败（${entry.branch}），改用 -D（已核实合并进 base）：${describe(error)}`
    );
    return runGit(entry.sourceRoot, ['branch', '-D', entry.branch], gitOptions);
  });
}

/** 分支是否还被别的活工作区占着（删分支前的最后一道闸）。 */
export async function branchHeldByOtherWorkspace(
  entry: TaskWorkspaceRegistryEntry,
  gitOptions: GitOptions
): Promise<boolean> {
  const text = await runGit(entry.sourceRoot, ['worktree', 'list', '--porcelain'], gitOptions)
    .catch(() => '');
  const holder = parseWorktreeBranches(text).get(entry.branch);
  if (!holder || holder === entry.directory) return false;
  return pathExists(holder);
}

/**
 * 真执行：清单 + 逐条执行。
 *
 * why 先出清单再执行：dry-run 与真执行走的是**同一条** buildPlan 路径，
 *   清单与实际动作天然一致（SPEC 的「dry-run 清单与实际执行一致」由结构保证，不靠人工核对）。
 */
export async function executeTaskWorkspaceReclaim(
  options: TaskWorkspaceReclaimOptions
): Promise<TaskWorkspaceReclaimReport> {
  const logger = options.logger ?? ((): void => undefined);
  const gitOptions: GitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const plan = await buildPlan(options, 'execute');
  const registry = await readTaskWorkspaceRegistry(options.dataDir);
  const items: TaskWorkspaceReclaimItem[] = [];
  let reclaimed = 0;
  let failed = 0;
  let branchesDeleted = 0;

  for (const item of plan.items) {
    if (item.action === 'skip') {
      items.push(item);
      continue;
    }
    const entry = registry.find((candidate) => candidate.taskId === item.taskId);
    if (!entry) {
      items.push({ ...item, executed: false, error: '登记条目已消失' });
      failed += 1;
      continue;
    }
    let artifactDirectoryValue = entry.artifactDirectory ?? null;
    const captured: string[] = [];
    try {
      // ① 现场保全（必须在删盘之前）。
      if (item.action !== 'delete_branch' && await pathExists(entry.directory)) {
        const artifacts = await captureTaskWorkspaceArtifacts(entry, options, gitOptions);
        artifactDirectoryValue = artifacts.directory;
        captured.push(...artifacts.captured);
      }
      // ② 删工作区。
      if (item.action !== 'delete_branch') {
        await removeWorkspace(entry, options.dataDir, gitOptions, logger);
      }
      // ③ 删分支（已合并进 base 才删；删之前再问一次「有没有别的活工作区占着」）。
      let branchDeleted = false;
      if (item.action === 'reclaim_workspace_and_branch' || item.action === 'delete_branch') {
        if (await branchHeldByOtherWorkspace(entry, gitOptions)) {
          logger(
            `[workspace-reclaim] 分支 ${entry.branch} 仍被别的活工作区占用 ⇒ 保留分支（${entry.taskId}）`
          );
        } else {
          await deleteBranch(entry, gitOptions, logger);
          branchDeleted = true;
          branchesDeleted += 1;
        }
      }
      // ④ 工作区与分支处置已成功，剪掉这条登记；未合并分支与 task-artifacts 现场照常保留。
      await removeTaskWorkspaceRegistryEntry(options.dataDir, entry.taskId);
      reclaimed += 1;
      logger(
        `[workspace-reclaim] 已回收 ${entry.taskId}：${item.action}` +
        `${branchDeleted ? '（含分支）' : ''}${captured.length > 0 ? `；现场保存物：${captured.join('、')}` : ''}`
      );
      items.push({
        ...item,
        executed: true,
        artifactDirectory: artifactDirectoryValue,
        ...(captured.length > 0 ? { capturedArtifacts: captured } : {}),
      });
    } catch (error) {
      const detail = describe(error);
      failed += 1;
      logger(`[workspace-reclaim] 回收失败（${entry.taskId}）：${detail}`);
      items.push({
        ...item,
        executed: false,
        error: detail,
        ...(captured.length > 0 ? { capturedArtifacts: captured } : {}),
      });
    }
  }

  return {
    ...plan,
    mode: 'execute',
    items,
    reclaimed,
    failed,
    branchesDeleted,
  };
}
