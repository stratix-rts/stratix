/**
 * 任务级 git worktree 的 Node 实现：task → workspace → branch。
 *
 * 主检出只被读取并用于 `git worktree add/remove`；所有 add/commit 都在租约目录执行。
 * 登记处 = <dataDir>/task-workspaces/registry.json，回收只删目录，不删分支或登记。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import type { TaskDeliveryContract } from '../../core/types';

import type { TaskArtifactRescue } from './task-artifact-rescue';
import type { TaskDeliveryAudit, TaskDeliveryReview } from './task-delivery';
import { createNodeTaskDeliveryReviewer, type NodeTaskDeliveryReviewInput } from './task-delivery-node';
import type { TaskExecutionEnvironment } from './task-execution-environment';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLeaseRef,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
  TaskWorkspaceSettlement,
  TaskWorkspaceSettleInput,
} from './task-workspace-lifecycle';
import { ledgerWorkspaceClaimed, ledgerWorkspaceDestroyed } from './workspace-lifecycle-ledger-node';

export interface NodeTaskWorkspaceLifecycleOptions {
  readonly dataDir: string;
  readonly rescueTaskArtifacts: TaskArtifactRescue;
  readonly logger?: (line: string) => void;
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
  /**
   * 交付复核执行器（@since task_279，可选）：缺省走 `createNodeTaskDeliveryReviewer(...)`。
   *
   * why 可注入：G2 与验尸门禁**共用同一个执行器**（不复制第二份命令执行器）——
   *   注入一个 spy 就能证明两条门禁调的是同一个函数（只换 auditPath）。
   */
  readonly reviewDelivery?: NodeTaskDeliveryReviewer;
}

/** G2 / 验尸门禁共用的交付复核执行器（= `createNodeTaskDeliveryReviewer()` 的返回值形状）。 */
export type NodeTaskDeliveryReviewer = (
  input: NodeTaskDeliveryReviewInput
) => Promise<TaskDeliveryReview>;

export interface TaskWorkspaceRegistryEntry {
  readonly taskId: string;
  readonly sourceRoot: string;
  readonly directory: string;
  readonly branch: string;
  readonly baseRef: string;
  readonly baseCommit: string;
  readonly retainRequested: boolean;
  readonly state: 'active' | 'retained' | 'recycled';
  readonly createdAt: string;
  readonly endedAt?: string;
  readonly outcome?: 'completed' | 'failed';
  readonly headCommit?: string;
  readonly artifactDirectory?: string | null;
  readonly error?: string;
  readonly delivery?: TaskDeliveryContract;
  readonly deliveryAudit?: TaskDeliveryAudit;
}

interface RegistryFile {
  readonly version: 1;
  readonly tasks: readonly TaskWorkspaceRegistryEntry[];
}

const EMPTY_REGISTRY: RegistryFile = { version: 1, tasks: [] };
const DEFAULT_GIT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
const MAX_INCLUDE_FILE_BYTES = 1024 * 1024;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<string> {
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

function safeTaskId(taskId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(taskId)) throw new Error(`非法 taskId：${taskId}`);
  return taskId;
}

function includePath(line: string): string {
  const normalized = path.posix.normalize(line.trim());
  if (
    normalized.length === 0 || normalized === '.' || path.posix.isAbsolute(normalized) ||
    normalized === '..' || normalized.startsWith('../')
  ) {
    throw new Error(`.worktreeinclude 含非法相对路径：${line}`);
  }
  return normalized;
}

/** Claude Code 风格的依赖软链 + .worktreeinclude 小文件复制。 */
export async function prepareWorktreeIgnoredFiles(sourceRoot: string, directory: string): Promise<void> {
  const sourceModules = path.join(sourceRoot, 'node_modules');
  const targetModules = path.join(directory, 'node_modules');
  if (await pathExists(sourceModules)) {
    if (!(await pathExists(targetModules))) {
      await fs.symlink(await fs.realpath(sourceModules), targetModules, 'dir');
    }
  }

  const includeFile = path.join(sourceRoot, '.worktreeinclude');
  if (!(await pathExists(includeFile))) return;
  const text = await fs.readFile(includeFile, 'utf8');
  const entries = text.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map(includePath);
  for (const relative of entries) {
    const source = path.join(sourceRoot, ...relative.split('/'));
    const target = path.join(directory, ...relative.split('/'));
    const stat = await fs.stat(source);
    if (!stat.isFile()) throw new Error(`.worktreeinclude 只支持普通文件：${relative}`);
    if (stat.size > MAX_INCLUDE_FILE_BYTES) {
      throw new Error(`.worktreeinclude 文件超过 1MiB：${relative}`);
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(source, target);
  }
}

async function readRegistry(filePath: string): Promise<RegistryFile> {
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as Partial<RegistryFile>;
    if (parsed.version !== 1 || !Array.isArray(parsed.tasks)) throw new Error('登记处形状非法');
    return parsed as RegistryFile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return EMPTY_REGISTRY;
    throw error;
  }
}

async function writeRegistry(filePath: string, registry: RegistryFile): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(registry, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, filePath);
}

/** 读取登记处（验收/排障共用，不需要理解 worktree 内部结构）。 */
export async function readTaskWorkspaceRegistry(
  dataDir: string
): Promise<readonly TaskWorkspaceRegistryEntry[]> {
  return (await readRegistry(path.join(dataDir, 'task-workspaces', 'registry.json'))).tasks;
}

/**
 * 分支可用性探针的结果（@since task_1797096446632_29；R2 判据修正 @since task_1797100435829_3）。
 *
 * why 是探针而不是布尔：派单方（人 / 外部 driver）需要知道**为什么**被拒 ——
 * 「分支已被别的任务的工作区占用」与「分支已存在但没有工作区」是两回事，处置也不同
 * （前者先回收占用，后者换个分支名）。
 */
export interface BranchAvailabilityProbe {
  readonly branch: string;
  /** 分支在仓库里**已存在**（refs/heads/<branch> 可解析）。 */
  readonly exists: boolean;
  /** 该分支上的 worktree 目录（活的；陈旧登记不算）。 */
  readonly worktreePath: string | null;
  /** 占用该分支的任务 id（工作区登记处里**任何 state** 的那条，见 occupiedByTaskState）。 */
  readonly occupiedByTaskId: string | null;
  /** 占用者那条登记的 state（active / retained / recycled）；null = 登记处里没有归属。 */
  readonly occupiedByTaskState: 'active' | 'retained' | 'recycled' | null;
  /**
   * **信息位**：该分支上是否挂着一个**无归属**的活 worktree（可回收重建的迹象）。
   *
   * why 不再是放行判据（R2 真机事故 2026-12-13 02:1x）：旧判据
   *   `reusable = exists && worktreePath !== null && occupiedByTaskId === null`
   *   是**虚构**的 —— 创建路径（`task-service`）永远 `git worktree add -b <分支> <新路径>`，
   *   从不复用既有目录/分支 ⇒ 分支已存在时 `worktree add -b` **必败**。
   *   真机证据：对已存在分支 assign ⇒ 前置校验放行 ⇒ 创建相位秒败 ⇒ 任务落 failed
   *   （task_1797099434081_7）。故本字段只当**理由细节**用，不参与 available 判定。
   */
  readonly reusable: boolean;
  /**
   * **放行判据（单源）**：分支不存在 ⇒ 可用；分支已存在 ⇒ 不可用（无论目录在不在盘、
   * 登记处有没有占用行）—— 与创建行为逐字一致。
   */
  readonly available: boolean;
  /** 人话原因（available=false 时给派单方看）；null = 没理由（可用）。 */
  readonly reason: string | null;
}

/**
 * 探一次分支可用性（@since task_1797096446632_29）—— 派单**受理前**的前置校验用。
 *
 * why 只读不写：探针跑在受理之前，任何写动作（建 worktree / 改登记处）都不许发生 ——
 *   零副作用铁律：拒绝面上一条单都不建。
 *
 * why 探不出来时**放行**（fail-open，不是 fail-closed）：探针失败（不是 git 仓库 / git 不在）
 *   时拒绝全部派单会把整条链路打死；而工作区创建失败的**后果**已经被分类码
 *   `workspace_unavailable` 兜住（任务如实 failed、编组任务不被连带取消）⇒ 放行是安全的。
 *
 * 判据（R2 @since task_1797100435829_3）：**分支已存在 ⇒ 一律不可用**（refs/heads 可 verify
 *   即算），与创建行为逐字一致 —— 创建路径永远 `git worktree add -b <分支> <新路径>`，
 *   从不复用既有分支/目录。旧的「可复用就放行」判据是虚构的（真机事故 2026-12-13 02:1x）。
 */
export async function probeBranchAvailability(input: {
  readonly sourceCwd: string;
  readonly branch: string;
  /** 数据目录（读工作区登记处，判「谁占着这个分支」）；缺省 = 不判占用。 */
  readonly dataDir?: string;
}): Promise<BranchAvailabilityProbe> {
  const branch = input.branch;
  const gitOptions = {
    timeoutMs: DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: DEFAULT_MAX_BUFFER,
  };
  let exists = false;
  let worktreePath: string | null = null;
  try {
    await runGit(input.sourceCwd, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `refs/heads/${branch}`,
    ], gitOptions);
    exists = true;
  } catch {
    exists = false;
  }
  if (exists) {
    worktreePath = await findWorktreeForBranch(input.sourceCwd, branch, gitOptions);
  }
  let occupiedByTaskId: string | null = null;
  let occupiedByTaskState: 'active' | 'retained' | 'recycled' | null = null;
  if (input.dataDir) {
    try {
      const registry = await readTaskWorkspaceRegistry(input.dataDir);
      const owner = pickBranchOwner(registry, branch);
      occupiedByTaskId = owner?.taskId ?? null;
      occupiedByTaskState = owner?.state ?? null;
    } catch {
      occupiedByTaskId = null;
      occupiedByTaskState = null;
    }
  }
  // 信息位（不参与放行判定）：分支上是否挂着一个**无归属**的活 worktree。
  const reusable = exists && worktreePath !== null && occupiedByTaskId === null;
  if (!exists) {
    return {
      branch,
      exists,
      worktreePath,
      occupiedByTaskId,
      occupiedByTaskState,
      reusable,
      available: true,
      reason: null,
    };
  }
  // 判据（R2）：分支已存在 ⇒ 一律不可用 —— 与创建行为（永远 `git worktree add -b <分支> <新路径>`）
  // 逐字一致；目录在不在盘、登记处有没有占用行都**不改变**这个结论。
  const reason = occupiedByTaskId
    ? `分支「${branch}」已存在，且由任务 ${occupiedByTaskId} 的工作区占用（state=${occupiedByTaskState}）`
    : worktreePath
      ? `分支「${branch}」已存在（该分支上挂着活工作区 ${worktreePath}）`
      : `分支「${branch}」已存在（可能是遗留分支或陈旧 worktree）`;
  return {
    branch,
    exists,
    worktreePath,
    occupiedByTaskId,
    occupiedByTaskState,
    reusable,
    available: false,
    reason,
  };
}

/**
 * 在工作区登记处里找这个分支的**归属者**（@since task_1797100435829_3）。
 *
 * why 不再只数 `state === 'active'`（R2 真机事故 2026-12-13 02:1x）：
 *   保留态（retained）的工作区同样占着这个分支 —— 旧口径把它当「无主」⇒ 前置校验放行 ⇒
 *   创建相位 `git worktree add -b` 秒败 ⇒ 任务落 failed。故**任何 state** 的条目都算「有归属」。
 *
 * why 优先 active：同一个分支上若有在办任务，报在办任务（处置=先回收/等它收尾）；
 *   否则取最近登记的那条（retained / recycled），并把 state 写进 reason（处置=回收工作区）。
 */
function pickBranchOwner(
  registry: readonly TaskWorkspaceRegistryEntry[],
  branch: string
): TaskWorkspaceRegistryEntry | null {
  const candidates = registry.filter((item) => item.branch === branch);
  if (candidates.length === 0) return null;
  const rank = (state: TaskWorkspaceRegistryEntry['state']): number =>
    state === 'active' ? 0 : state === 'retained' ? 1 : 2;
  return [...candidates].sort(
    (left, right) =>
      rank(left.state) - rank(right.state) ||
      (left.createdAt < right.createdAt ? 1 : left.createdAt > right.createdAt ? -1 : 0)
  )[0] ?? null;
}

/**
 * 找出挂在某个分支上的 worktree 目录（`git worktree list --porcelain` 的解析）。
 *
 * why 只认**目录还在**的那条：陈旧登记（目录已被删）不算占用 —— 它可回收，不是活占用。
 */
async function findWorktreeForBranch(
  sourceCwd: string,
  branch: string,
  gitOptions: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<string | null> {
  let text: string;
  try {
    text = await runGit(sourceCwd, ['worktree', 'list', '--porcelain'], gitOptions);
  } catch {
    return null;
  }
  const target = `refs/heads/${branch}`;
  let current: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      current = line.slice('worktree '.length).trim();
      continue;
    }
    if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      if (ref === target && current) {
        return await pathExists(current) ? current : null;
      }
    }
  }
  return null;
}

export function createNodeTaskWorkspaceLifecycle(
  options: NodeTaskWorkspaceLifecycleOptions
): TaskWorkspaceLifecycle {
  const dataDir = options.dataDir;
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const gitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const reviewDelivery = options.reviewDelivery ?? createNodeTaskDeliveryReviewer({
    ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
  });
  // 同一执行环内的 registry read-modify-write 串行；agent 执行本身仍跨角色并行。
  let mutations: Promise<void> = Promise.resolve();
  const mutate = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = mutations.then(operation, operation);
    mutations = result.then(() => undefined, () => undefined);
    return result;
  };

  const updateEntry = async (entry: TaskWorkspaceRegistryEntry): Promise<void> => {
    const registry = await readRegistry(registryPath);
    const tasks = registry.tasks.filter((item) => item.taskId !== entry.taskId);
    tasks.push(entry);
    await writeRegistry(registryPath, { version: 1, tasks });
  };

  const prepare = (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => mutate(async () => {
    const taskId = safeTaskId(input.taskId);
    const sourceRoot = (await runGit(input.sourceCwd, ['rev-parse', '--show-toplevel'], gitOptions)).trim();
    const baseRef = input.workspace.baseRef ?? 'HEAD';
    const branch = input.workspace.branch ?? `stratix/${taskId}`;
    const retainRequested = input.workspace.retain ?? true;
    await runGit(sourceRoot, ['check-ref-format', '--branch', branch], gitOptions);
    const baseCommit = (await runGit(
      sourceRoot,
      ['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`],
      gitOptions
    )).trim();
    const directory = path.join(dataDir, 'task-workspaces', taskId, 'worktree');
    const registry = await readRegistry(registryPath);
    const collision = registry.tasks.find((item) =>
      item.state === 'active' && (item.directory === directory || item.branch === branch)
    );
    if (collision) {
      throw new Error(`工作区/分支已被并行任务 ${collision.taskId} 占用：${branch}`);
    }

    let created = false;
    try {
      await fs.mkdir(path.dirname(directory), { recursive: true });
      await runGit(sourceRoot, ['worktree', 'add', '-b', branch, directory, baseCommit], gitOptions);
      created = true;
      await prepareWorktreeIgnoredFiles(sourceRoot, directory);
      const executionRoot = path.join(dataDir, 'task-workspaces', taskId, 'execution');
      const executionEnvironment = {
        dataDir: path.join(executionRoot, 'data'),
        logDir: path.join(executionRoot, 'logs'),
      };
      await Promise.all([
        fs.mkdir(executionEnvironment.dataDir, { recursive: true }),
        fs.mkdir(executionEnvironment.logDir, { recursive: true }),
      ]);
      const entry: TaskWorkspaceRegistryEntry = {
        taskId, sourceRoot, directory, branch, baseRef, baseCommit, retainRequested,
        state: 'active', createdAt: new Date().toISOString(),
        ...(input.workspace.delivery ? { delivery: input.workspace.delivery } : {}),
      };
      await updateEntry(entry);

      // SAC W2 交付二：认领建 worktree ⇒ 落账 active（登记处里该任务上一轮是 archived 时
      // 由落账侧判成返修重开 ⇒ restored）。记账是旁路：钩子自身不抛（no-throw 纪律），
      // 这里再兜一层 catch —— 账本任何异常都不得把已经成功的认领翻成失败。
      try {
        await ledgerWorkspaceClaimed(
          dataDir,
          { taskId, path: directory, branch, baseCommit },
          (line) => options.logger?.(line),
        );
      } catch (ledgerError) {
        options.logger?.(`[task-workspace] 工作区落账异常（${taskId}）：${describe(ledgerError)}`);
      }

      return buildLease(entry, executionEnvironment);
    } catch (error) {
      if (created) {
        await runGit(sourceRoot, ['worktree', 'remove', '--force', directory], gitOptions).catch(
          (cleanupError: unknown) => options.logger?.(
            `[task-workspace] 创建失败后清理失败（${taskId}）：${describe(cleanupError)}`
          )
        );
      }
      throw error;
    }
  });

  /**
   * 由登记条目造一条租约（首发与恢复**共用**这一份 ⇒ 幂等语义一致）。
   *
   * why 抽出来：恢复接缝要找回"同一个 active 租约"——若另写一份租约逻辑，
   *   reviewDelivery / settle 的幂等承诺就会分叉（终态可能提交两次）。
   *   同一份实现 ⇒ 恢复出来的租约与首轮那条**行为一致**。
   */
  const buildLease = (
    entry: TaskWorkspaceRegistryEntry,
    executionEnvironment: TaskExecutionEnvironment
  ): TaskWorkspaceLease => {
    let current = entry;
    let review: Promise<TaskDeliveryReview | null> | null = null;
    let settlement: Promise<TaskWorkspaceSettlement> | null = null;
    let postMortemReview: Promise<TaskDeliveryReview | null> | null = null;
    const lease: TaskWorkspaceLease = {
      cwd: current.directory,
      branch: current.branch,
      baseCommit: current.baseCommit,
      executionEnvironment,
      reviewDelivery: (): Promise<TaskDeliveryReview | null> => {
        if (!current.delivery) return Promise.resolve(null);
        review ??= mutate(async () => {
          const result = await reviewDelivery({
            taskId: current.taskId,
            cwd: current.directory,
            baseCommit: current.baseCommit,
            contract: current.delivery!,
            auditPath: path.join(dataDir, 'task-artifacts', current.taskId, 'delivery.json'),
            executionEnvironment,
          });
          current = { ...current, deliveryAudit: result.audit };
          await updateEntry(current);
          return result;
        });
        return review;
      },
      settle: (settleInput: TaskWorkspaceSettleInput): Promise<TaskWorkspaceSettlement> => {
        settlement ??= mutate(() => settle(current, lease, settleInput));
        return settlement;
      },
      /**
       * 验尸门禁（@since task_279）：对**已现场保存的提交**跑一遍与 G2 同一份门禁。
       *
       * why 与 G2 共用 `reviewDelivery`（不复制第二份执行器）：两条门禁只差 auditPath 与
       *   审计文件落点，命令怎么跑、写范围怎么审必须只有一份实现 —— 否则两边会漂移。
       * why 不写登记项的 deliveryAudit：那是 G2 的位置；验尸是旁路，不能冒充 G2。
       */
      postMortem: (): Promise<TaskDeliveryReview | null> => {
        if (!current.delivery) return Promise.resolve(null);
        postMortemReview ??= mutate(async () => {
          // 工作区已回收（retain=false）⇒ 没有现场保存提交可审。
          if (!(await pathExists(current.directory))) return null;
          return reviewDelivery({
            taskId: current.taskId,
            cwd: current.directory,
            baseCommit: current.baseCommit,
            contract: current.delivery!,
            auditPath: path.join(dataDir, 'task-artifacts', current.taskId, 'post-mortem.json'),
            executionEnvironment,
          });
        });
        return postMortemReview;
      },
    };
    return lease;
  };

  /**
   * 恢复接缝（@since task_249）：从登记处找回**同一个 active 租约**。
   *
   * 判定「同一个」的四项：taskId / 目录 / 分支 / 基点全等，且登记状态仍是 active、
   * worktree 目录还在。任一不符 ⇒ 返回 null（上层据此诚实失败，不自动续发）。
   *
   * why 不新建 worktree：登记处是唯一真相源（首轮建的目录、分支、基点都在那），
   *   恢复只是"把租约找回来"，不是"再建一份"。
   */
  const restore = async (ref: TaskWorkspaceLeaseRef): Promise<TaskWorkspaceLease | null> => {
    const registry = await readRegistry(registryPath);
    const entry = registry.tasks.find((item) => item.taskId === ref.taskId);
    if (!entry) return null;
    if (entry.state !== 'active') return null;
    if (entry.directory !== ref.directory) return null;
    if (entry.branch !== ref.branch) return null;
    if (entry.baseCommit !== ref.baseCommit) return null;
    if (!(await pathExists(entry.directory))) return null;
    return buildLease(entry, ref.executionEnvironment ?? {});
  };

  const settle = async (
    entry: TaskWorkspaceRegistryEntry,
    lease: TaskWorkspaceLease,
    input: TaskWorkspaceSettleInput
  ): Promise<TaskWorkspaceSettlement> => {
    const { directory, sourceRoot, baseCommit, taskId } = entry;
    let headCommit = baseCommit;
    let artifactDirectory: string | null = null;
    let retained = true;
    let errorText: string | undefined;
    try {
      // 只有托管目录允许自动 WIP commit；sourceRoot 永远不执行 add/commit。
      await runGit(directory, ['add', '-A'], gitOptions);
      const staged = await new Promise<boolean>((resolve, reject) => {
        execFile('git', ['diff', '--cached', '--quiet'], {
          cwd: directory, timeout: gitOptions.timeoutMs, windowsHide: true,
        }, (error) => {
          if (!error) resolve(false);
          else if ((error as NodeJS.ErrnoException & { code?: number }).code === 1) resolve(true);
          else reject(error);
        });
      });
      if (staged) {
        await runGit(directory, [
          '-c', 'user.name=Stratix', '-c', 'user.email=stratix@localhost',
          'commit', '-m', `chore(stratix): WIP ${taskId}`,
        ], gitOptions);
      }
      headCommit = (await runGit(directory, ['rev-parse', 'HEAD'], gitOptions)).trim();
      const rescued = await options.rescueTaskArtifacts({
        taskId, cwd: directory, sessionLog: input.sessionLog,
        baseCommit, includeClean: true,
      });
      if (!rescued) throw new Error('commit/diff/log 保存失败；为避免丢失现场，工作区转为保留');
      artifactDirectory = rescued.directory;

      if (!entry.retainRequested) {
        await runGit(sourceRoot, ['worktree', 'remove', '--force', directory], gitOptions);
        retained = false;
      }
    } catch (error) {
      errorText = describe(error);
      retained = true;
      options.logger?.(`[task-workspace] 收尾失败（${taskId}）：${errorText}`);
    }

    const finalEntry: TaskWorkspaceRegistryEntry = {
      ...entry,
      state: retained ? 'retained' : 'recycled',
      endedAt: new Date().toISOString(),
      outcome: errorText && entry.deliveryAudit ? 'failed' : input.outcome,
      headCommit,
      artifactDirectory,
      ...(errorText ? { error: errorText } : {}),
    };
    // 登记失败不能伪装成回收成功；目录若已删，git 分支上的 commit 仍在。
    await updateEntry(finalEntry);
    // SAC W2 交付二：删盘成功（recycled）⇒ 事后记账 destroyed。这是既有删盘路径的记账，
    // 不是新的删盘决策；同样兜一层 catch —— 记账异常不得把回收收尾翻成失败。
    if (!retained) {
      try {
        await ledgerWorkspaceDestroyed(dataDir, taskId, (line) => options.logger?.(line));
      } catch (ledgerError) {
        options.logger?.(`[task-workspace] 工作区销毁落账异常（${taskId}）：${describe(ledgerError)}`);
      }
    }
    return {
      directory: lease.cwd, branch: lease.branch, headCommit, retained, artifactDirectory,
      ...(errorText ? { error: errorText } : {}),
    };
  };

  return { prepare, restore };
}
