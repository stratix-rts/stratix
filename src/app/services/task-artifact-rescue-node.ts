/**
 * 文件职责：失败任务工作区现场的 **Node 真实实现**（git + fs）。
 *
 * 只被 service 进程的任务执行接线引用；task-service 本体只依赖纯端口，避免把
 * child_process / fs 带进渲染层 bundle。所有 git 调用都不经过 shell、都有超时与输出上限。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import type {
  TaskArtifactRescue,
  TaskArtifactRescueResult,
} from './task-artifact-rescue';

export interface NodeTaskArtifactRescueOptions {
  /** Stratix 数据目录；现场写入其 task-artifacts 子目录。 */
  readonly dataDir: string;
  readonly logger?: (line: string) => void;
  /** 单条 git 命令超时（默认 10s）。 */
  readonly gitTimeoutMs?: number;
  /** 单条 git 命令输出上限（默认 64MiB，防异常大工作区拖垮内存）。 */
  readonly maxBuffer?: number;
}

const DEFAULT_GIT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function runGit(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<string> {
  return new Promise((resolve, reject) => {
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
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      }
    );
  });
}

/**
 * 造失败现场保存器。任何异常都在边界内吞掉并记日志，返回 null；绝不向任务执行环倒灌。
 */
export function createNodeTaskArtifactRescue(
  options: NodeTaskArtifactRescueOptions
): TaskArtifactRescue {
  const timeoutMs = options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  const gitOptions = { timeoutMs, maxBuffer };

  return async ({ taskId, cwd, sessionLog, baseCommit, includeClean }): Promise<TaskArtifactRescueResult | null> => {
    try {
      // taskId 会进入文件路径；core 生成的 id 天然安全，这里挡住外部注入的目录穿越。
      if (!/^[A-Za-z0-9_-]+$/.test(taskId)) {
        throw new Error(`非法 taskId，拒绝作为现场目录名：${taskId}`);
      }

      // 非 git 目录会在这里以非零退出，统一走下方 best-effort 降级。
      const status = await runGit(cwd, ['status', '--porcelain'], gitOptions);
      const changes = status.split(/\r?\n/).filter((line) => line.length > 0).length;
      if (changes === 0 && !includeClean) return null;

      // 两项读取互不依赖，并行度固定为 2；diff HEAD 同时覆盖 staged 与 unstaged 的已跟踪改动。
      const [diff, untracked] = await Promise.all([
        runGit(cwd, ['diff', 'HEAD'], gitOptions),
        runGit(cwd, ['ls-files', '--others', '--exclude-standard'], gitOptions),
      ]);

      const directory = path.join(options.dataDir, 'task-artifacts', taskId);
      await fs.mkdir(directory, { recursive: true });
      const writes: Array<Promise<void>> = [
        fs.writeFile(path.join(directory, 'status.txt'), status, 'utf8'),
        fs.writeFile(path.join(directory, 'uncommitted.diff'), diff, 'utf8'),
        fs.writeFile(path.join(directory, 'untracked.txt'), untracked, 'utf8'),
        fs.writeFile(path.join(directory, 'session.log'), sessionLog, 'utf8'),
      ];
      let headCommit: string | undefined;
      if (baseCommit) {
        const [commit, workspaceDiff] = await Promise.all([
          runGit(cwd, ['log', '-1', '--format=%H%n%h %s'], gitOptions),
          runGit(cwd, ['diff', baseCommit, 'HEAD'], gitOptions),
        ]);
        headCommit = commit.split(/\r?\n/, 1)[0];
        writes.push(
          fs.writeFile(path.join(directory, 'commit.txt'), commit, 'utf8'),
          fs.writeFile(path.join(directory, 'workspace.diff'), workspaceDiff, 'utf8')
        );
      }
      // 文件集合有界；任何写失败都不返回“已保存”。
      await Promise.all(writes);
      return { directory, changes, ...(headCommit ? { headCommit } : {}) };
    } catch (error) {
      options.logger?.(
        `[task-artifact-rescue] 保存失败（${taskId}/${cwd}）：${describe(error)}`
      );
      return null;
    }
  };
}
