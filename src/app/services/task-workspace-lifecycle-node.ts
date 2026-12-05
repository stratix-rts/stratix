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
import { createNodeTaskDeliveryReviewer } from './task-delivery-node';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
  TaskWorkspaceSettlement,
  TaskWorkspaceSettleInput,
} from './task-workspace-lifecycle';

export interface NodeTaskWorkspaceLifecycleOptions {
  readonly dataDir: string;
  readonly rescueTaskArtifacts: TaskArtifactRescue;
  readonly logger?: (line: string) => void;
  readonly gitTimeoutMs?: number;
  readonly maxBuffer?: number;
}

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

export function createNodeTaskWorkspaceLifecycle(
  options: NodeTaskWorkspaceLifecycleOptions
): TaskWorkspaceLifecycle {
  const dataDir = options.dataDir;
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const gitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const reviewDelivery = createNodeTaskDeliveryReviewer({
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
      let entry: TaskWorkspaceRegistryEntry = {
        taskId, sourceRoot, directory, branch, baseRef, baseCommit, retainRequested,
        state: 'active', createdAt: new Date().toISOString(),
        ...(input.workspace.delivery ? { delivery: input.workspace.delivery } : {}),
      };
      await updateEntry(entry);

      let review: Promise<TaskDeliveryReview | null> | null = null;
      let settlement: Promise<TaskWorkspaceSettlement> | null = null;
      const lease: TaskWorkspaceLease = {
        cwd: directory,
        branch,
        baseCommit,
        executionEnvironment,
        reviewDelivery: (): Promise<TaskDeliveryReview | null> => {
          if (!entry.delivery) return Promise.resolve(null);
          review ??= mutate(async () => {
            const result = await reviewDelivery({
              taskId,
              cwd: directory,
              baseCommit,
              contract: entry.delivery!,
              auditPath: path.join(dataDir, 'task-artifacts', taskId, 'delivery.json'),
              executionEnvironment,
            });
            entry = { ...entry, deliveryAudit: result.audit };
            await updateEntry(entry);
            return result;
          });
          return review;
        },
        settle: (settleInput: TaskWorkspaceSettleInput): Promise<TaskWorkspaceSettlement> => {
          settlement ??= mutate(() => settle(entry, lease, settleInput));
          return settlement;
        },
      };
      return lease;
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
    return {
      directory: lease.cwd, branch: lease.branch, headCommit, retained, artifactDirectory,
      ...(errorText ? { error: errorText } : {}),
    };
  };

  return { prepare };
}
