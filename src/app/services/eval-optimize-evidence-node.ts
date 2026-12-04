/** task_186 Node 证据口：真实命令验证与 git diff；不读写 agent 会话，不合并/清理 worktree。 */

import { exec, execFile } from 'child_process';

import type {
  EvalOptimizeDiff,
  EvalOptimizeDiffReader,
  EvalOptimizeVerificationRecord,
  EvalOptimizeVerifier,
} from './eval-optimize-loop';
import type { TaskResultFile } from './task-result';

interface ProcessError extends Error {
  readonly code?: number | string | null;
  readonly killed?: boolean;
  readonly signal?: string | null;
}

export interface NodeEvalOptimizeEvidenceOptions {
  /** 单条命令仍受循环传入的剩余共享 deadline 截断；这里只是防御性上限。 */
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
  /** 审计 diff 的字符上限；超出保留截断标记，真实 worktree 不动。 */
  readonly maxDiffChars?: number;
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
const DEFAULT_MAX_DIFF_CHARS = 256_000;

function git(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number; readonly signal?: AbortSignal; readonly allowExitOne?: boolean },
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], {
      cwd,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer,
      ...(options.signal ? { signal: options.signal } : {}),
      windowsHide: true,
      encoding: 'utf8',
    }, (error: ProcessError | null, stdout) => {
      if (error && !(options.allowExitOne && error.code === 1)) reject(error);
      else resolve(stdout);
    });
  });
}

function parseNumstat(text: string): TaskResultFile[] {
  return text.split(/\r?\n/).flatMap((line): TaskResultFile[] => {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(line);
    if (!match) return [];
    return [{
      path: match[3]!,
      added: match[1] === '-' ? null : Number(match[1]),
      removed: match[2] === '-' ? null : Number(match[2]),
    }];
  });
}

function outputLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function createNodeEvalOptimizeVerifier(
  options: NodeEvalOptimizeEvidenceOptions = {},
): EvalOptimizeVerifier {
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  const defensiveTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    async run(input): Promise<readonly EvalOptimizeVerificationRecord[]> {
      const records: EvalOptimizeVerificationRecord[] = [];
      // 任一失败立即停，后续成功不能掩盖前面的失败；缺记录会被状态机拒绝判 pass。
      for (const command of input.commands) {
        if (input.signal.aborted) break;
        const startedAt = Date.now();
        const timeoutMs = Math.max(1, Math.min(defensiveTimeoutMs, input.remainingMs));
        const record = await new Promise<EvalOptimizeVerificationRecord>((resolve) => {
          exec(command, {
            cwd: input.cwd,
            timeout: timeoutMs,
            signal: input.signal,
            maxBuffer,
            windowsHide: true,
            encoding: 'utf8',
          }, (error: ProcessError | null, stdout, stderr) => {
            const timedOut = error?.killed === true || (error?.signal === 'SIGTERM' && timeoutMs <= input.remainingMs);
            const exitCode = error
              ? typeof error.code === 'number' ? error.code : error.killed || error.signal ? -1 : 127
              : 0;
            resolve({
              command,
              status: exitCode === 0 ? 'passed' : 'failed',
              exitCode,
              timedOut,
              durationMs: Date.now() - startedAt,
              stdout,
              stderr,
            });
          });
        });
        records.push(record);
        if (record.status === 'failed') break;
      }
      return records;
    },
  };
}

export function createNodeEvalOptimizeDiffReader(
  options: NodeEvalOptimizeEvidenceOptions = {},
): EvalOptimizeDiffReader {
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  const defensiveTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxDiffChars = options.maxDiffChars ?? DEFAULT_MAX_DIFF_CHARS;
  return {
    async capture(input): Promise<EvalOptimizeDiff> {
      const gitOptions = {
        timeoutMs: Math.max(1, Math.min(defensiveTimeoutMs, input.remainingMs)),
        maxBuffer,
        signal: input.signal,
      };
      const [patch, numstat, untracked, headCommit] = await Promise.all([
        git(input.cwd, ['diff', '--no-ext-diff', '--no-color', input.baseCommit, '--'], gitOptions),
        git(input.cwd, ['diff', '--no-ext-diff', '--numstat', input.baseCommit, '--'], gitOptions),
        git(input.cwd, ['ls-files', '--others', '--exclude-standard'], gitOptions),
        git(input.cwd, ['rev-parse', 'HEAD'], gitOptions),
      ]);
      const untrackedFiles = outputLines(untracked);
      const untrackedPatches: string[] = [];
      // git diff <base> 不含未跟踪文件内容；逐文件补 /dev/null diff，reviewer 才能看到真实新增实现。
      for (const file of untrackedFiles) {
        const patch = await git(input.cwd, [
          'diff', '--no-index', '--no-color', '--', '/dev/null', file,
        ], { ...gitOptions, allowExitOne: true });
        untrackedPatches.push(patch);
      }
      const untrackedNote = untrackedFiles.length > 0
        ? `\n# Untracked files (contents remain in the retained worktree):\n${untrackedFiles.map((file) => `# ?? ${file}`).join('\n')}\n`
        : '';
      const fullPatch = `${patch}${untrackedPatches.join('')}${untrackedNote}`;
      return {
        baseCommit: input.baseCommit,
        headCommit: headCommit.trim(),
        patch: fullPatch.length <= maxDiffChars
          ? fullPatch : `${fullPatch.slice(0, maxDiffChars)}\n[diff 过长已截断；完整现场保留在 worktree]`,
        truncated: fullPatch.length > maxDiffChars,
        changes: { files: parseNumstat(numstat), untracked: untrackedFiles },
      };
    },
  };
}
