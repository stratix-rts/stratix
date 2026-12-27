/**
 * 串行受控集成管线：唯一允许把多个任务分支合成集成分支的 Node 入口。
 *
 * 源检出只执行只读 git 与 worktree add 元数据操作；merge/commit/test 均在独立目录。
 * 跨进程 mkdir 锁 + for-await 顺序合并；冲突未显式解决或测试非零退出都不会宣告成功。
 */

import { exec, execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import type {
  IntegrationMergeRecord,
  IntegrationPipeline,
  IntegrationPipelineInput,
  IntegrationPipelineReport,
  IntegrationPipelineStatus,
  IntegrationSourceSnapshot,
  IntegrationTestRecord,
} from './integration-pipeline';
import { renderIntegrationReport } from './integration-pipeline';
import { excludePresetPaths } from '@stratix-rts/task-engine';
import { prepareWorktreeIgnoredFiles } from './task-workspace-lifecycle-node';

export interface NodeIntegrationPipelineOptions {
  readonly gitTimeoutMs?: number;
  readonly testTimeoutMs?: number;
  readonly maxBuffer?: number;
  readonly logger?: (line: string) => void;
}

interface ProcessResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

type ProcessError = Error & {
  code?: number | string | null;
  killed?: boolean;
  signal?: string | null;
};

const DEFAULT_GIT_TIMEOUT_MS = 30_000;
const DEFAULT_TEST_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function outputText(result: ProcessResult): string {
  return [result.stdout.trimEnd(), result.stderr.trimEnd()].filter((text) => text.length > 0).join('\n');
}

function runGit(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    execFile('git', [...args], {
      cwd,
      timeout: options.timeoutMs,
      maxBuffer: options.maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    }, (error: ProcessError | null, stdout, stderr) => {
      resolve({
        code: error
          ? typeof error.code === 'number' ? error.code : error.killed || error.signal ? -1 : 127
          : 0,
        stdout,
        stderr,
        timedOut: error?.killed === true,
      });
    });
  });
}

async function git(
  cwd: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<string> {
  const result = await runGit(cwd, args, options);
  if (result.code !== 0) {
    throw new Error(
      `git ${args.join(' ')} 失败（exit=${result.code}${result.timedOut ? '，超时' : ''}）：${outputText(result)}`
    );
  }
  return result.stdout;
}

function runTest(command: string, cwd: string, timeoutMs: number, maxBuffer: number): Promise<ProcessResult> {
  return new Promise((resolve) => {
    // testCommands 是操作者显式给出的完整命令；只有测试步骤使用 shell，git 参数始终 execFile。
    exec(command, { cwd, timeout: timeoutMs, maxBuffer, windowsHide: true, encoding: 'utf8' },
      (error: ProcessError | null, stdout, stderr) => {
        resolve({
          code: error
            ? typeof error.code === 'number' ? error.code : error.killed || error.signal ? -1 : 127
            : 0,
          stdout,
          stderr,
          timedOut: error?.killed === true,
        });
      });
  });
}

function safeIntegrationId(value: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(`integrationId 只能含字母、数字、下划线、连字符：${value}`);
  }
}

function safeConflictPath(value: string): void {
  const normalized = path.posix.normalize(value);
  if (
    value.length === 0 || value.includes('\0') || value.includes('\n') ||
    path.posix.isAbsolute(value) || normalized === '..' || normalized.startsWith('../')
  ) {
    throw new Error(`冲突解决路径必须是仓库内相对路径：${value}`);
  }
}

function validateInput(input: IntegrationPipelineInput): void {
  safeIntegrationId(input.integrationId);
  if (input.branches.length === 0) throw new Error('至少选择一个任务分支');
  if (new Set(input.branches).size !== input.branches.length) throw new Error('任务分支不能重复');
  if (input.testCommands.length === 0 || input.testCommands.some((command) => command.trim().length === 0)) {
    throw new Error('至少配置一条非空集成测试命令；不允许跳过测试宣告集成成功');
  }
  for (const conflictPath of Object.keys(input.conflictResolutions ?? {})) safeConflictPath(conflictPath);
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function writeAtomic(filePath: string, text: string): Promise<void> {
  const temporary = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, text, 'utf8');
  await fs.rename(temporary, filePath);
}

async function readSourceSnapshot(
  sourceRoot: string,
  gitOptions: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<IntegrationSourceSnapshot> {
  const [head, status] = await Promise.all([
    git(sourceRoot, ['rev-parse', 'HEAD'], gitOptions),
    git(sourceRoot, ['status', '--porcelain=v1', '--untracked-files=all'], gitOptions),
  ]);
  return { head: head.trim(), status };
}

async function unmergedFiles(
  cwd: string,
  gitOptions: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<string[]> {
  const output = await git(cwd, ['diff', '--name-only', '--diff-filter=U', '-z'], gitOptions);
  return output.split('\0').filter((item) => item.length > 0);
}

async function mergeInProgress(
  cwd: string,
  gitOptions: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<boolean> {
  return (await runGit(cwd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], gitOptions)).code === 0;
}

/** abort 后必须复核 HEAD、status 与 MERGE_HEAD，不能把“执行过 abort”误报成“已恢复”。 */
async function abortAndVerify(
  cwd: string,
  expectedHead: string,
  expectedStatus: string,
  gitOptions: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<void> {
  if (await mergeInProgress(cwd, gitOptions)) await git(cwd, ['merge', '--abort'], gitOptions);
  const [head, status, merging, unmerged] = await Promise.all([
    git(cwd, ['rev-parse', 'HEAD'], gitOptions),
    git(cwd, ['status', '--porcelain=v1', '--untracked-files=all'], gitOptions),
    mergeInProgress(cwd, gitOptions),
    unmergedFiles(cwd, gitOptions),
  ]);
  if (head.trim() !== expectedHead || status !== expectedStatus || merging || unmerged.length > 0) {
    throw new Error(
      `merge abort 复核失败：HEAD=${head.trim()}（预期 ${expectedHead}），` +
      `MERGE_HEAD=${merging ? '存在' : '不存在'}，未解决=${unmerged.join(',') || '无'}，status=${status || '（空）'}`
    );
  }
}

async function applyResolutions(
  cwd: string,
  conflictFiles: readonly string[],
  resolutions: Readonly<Record<string, 'ours' | 'theirs'>>,
  gitOptions: { readonly timeoutMs: number; readonly maxBuffer: number }
): Promise<string[]> {
  const applied: string[] = [];
  for (const conflictPath of conflictFiles) {
    const strategy = resolutions[conflictPath];
    if (strategy !== 'ours' && strategy !== 'theirs') {
      throw new Error(`冲突文件 ${conflictPath} 没有显式 ours/theirs 解决方式`);
    }
    const index = await git(cwd, ['ls-files', '-u', '-z', '--', conflictPath], gitOptions);
    const wantedStage = strategy === 'ours' ? '2' : '3';
    const hasWantedStage = index.split('\0').some((entry) =>
      entry.split('\t', 1)[0].split(/\s+/)[2] === wantedStage
    );
    if (hasWantedStage) {
      await git(cwd, ['checkout', strategy === 'ours' ? '--ours' : '--theirs', '--', conflictPath], gitOptions);
      await git(cwd, ['add', '--', conflictPath], gitOptions);
    } else {
      // delete/modify 冲突中选择“不存在的一侧”就是显式选择删除。
      await git(cwd, ['rm', '--ignore-unmatch', '--', conflictPath], gitOptions);
    }
    applied.push(`${conflictPath}=${strategy}`);
  }
  const remaining = await unmergedFiles(cwd, gitOptions);
  if (remaining.length > 0) throw new Error(`仍有未解决冲突：${remaining.join('、')}`);
  return applied;
}

export function createNodeIntegrationPipeline(options: NodeIntegrationPipelineOptions = {}): IntegrationPipeline {
  const gitOptions = {
    timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
  };
  const testTimeoutMs = options.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;

  return {
    async run(input: IntegrationPipelineInput): Promise<IntegrationPipelineReport> {
      validateInput(input);
      const startedAt = new Date().toISOString();
      const baseRef = input.baseRef ?? 'HEAD';
      const integrationBranch = input.integrationBranch ?? `stratix/integration/${input.integrationId}`;
      const dataDir = path.resolve(input.dataDir);
      const worktree = path.join(dataDir, 'integration-worktrees', input.integrationId, 'worktree');
      const reportDirectory = path.join(dataDir, 'integration-reports', input.integrationId);
      const reportJsonPath = path.join(reportDirectory, 'report.json');
      const reportMarkdownPath = path.join(reportDirectory, 'report.md');
      const lockDirectory = path.join(dataDir, 'integration-pipeline.lock');
      const merges: IntegrationMergeRecord[] = [];
      const tests: IntegrationTestRecord[] = [];
      const errors: string[] = [];
      const remainingRisks: string[] = [];
      let status: IntegrationPipelineStatus = 'failed';
      let sourceRoot: string | null = null;
      let sourceBefore: IntegrationSourceSnapshot | null = null;
      let sourceAfter: IntegrationSourceSnapshot | null = null;
      let sourceUnchanged: boolean | null = null;
      let baseCommit: string | null = null;
      let headCommit: string | null = null;
      let lockHeld = false;
      let completedReport: IntegrationPipelineReport | undefined;

      try {
        // 先只读定位仓库，再写 dataDir；否则 dataDir 放在源检出内会凭空制造 untracked 文件。
        sourceRoot = (await git(input.sourceCwd, ['rev-parse', '--show-toplevel'], gitOptions)).trim();
        if (isInside(sourceRoot, dataDir)) {
          throw new Error(`dataDir 必须位于源检出之外，才能保持主工作区不变：${dataDir}`);
        }
        sourceBefore = await readSourceSnapshot(sourceRoot, gitOptions);
        await fs.mkdir(dataDir, { recursive: true });
        try {
          await fs.mkdir(lockDirectory);
          lockHeld = true;
          await fs.writeFile(path.join(lockDirectory, 'owner.json'), JSON.stringify({
            integrationId: input.integrationId, pid: process.pid, startedAt,
          }) + '\n', 'utf8');
        } catch (error) {
          throw new Error(
            `集成管线已被其他进程占用（${lockDirectory}）；确认无活跃进程后才可人工清理 stale lock：${describe(error)}`
          );
        }
        await fs.mkdir(reportDirectory, { recursive: true });

        await git(sourceRoot, ['check-ref-format', '--branch', integrationBranch], gitOptions);
        baseCommit = (await git(
          sourceRoot, ['rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`], gitOptions
        )).trim();
        // show-ref 的 1 表示分支不存在，是预期；其他非零仍视为失败。
        const existingBranch = await runGit(
          sourceRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${integrationBranch}`], gitOptions
        );
        if (existingBranch.code === 0) throw new Error(`集成分支已存在，拒绝复用：${integrationBranch}`);
        if (existingBranch.code !== 1) throw new Error(`检查集成分支失败：${outputText(existingBranch)}`);
        await fs.mkdir(path.dirname(worktree), { recursive: true });
        await git(sourceRoot, ['worktree', 'add', '-b', integrationBranch, worktree, baseCommit], gitOptions);
        await prepareWorktreeIgnoredFiles(sourceRoot, worktree);
        headCommit = baseCommit;

        let stop = false;
        for (const branch of input.branches) {
          if (stop) break;
          await git(sourceRoot, ['check-ref-format', '--branch', branch], gitOptions);
          const sourceCommit = (await git(
            sourceRoot, ['rev-parse', '--verify', '--end-of-options', `refs/heads/${branch}^{commit}`], gitOptions
          )).trim();
          const headBefore = (await git(worktree, ['rev-parse', 'HEAD'], gitOptions)).trim();
          const statusBefore = await git(
            worktree, ['status', '--porcelain=v1', '--untracked-files=all'], gitOptions
          );
          // 预置目录闸②（@since task_1798177939438_15）：登记了 presetPaths 才改走
          // `--no-commit` 两段式——merge 成功后、落合并提交前，把 merge 带入的预置目录
          // 从索引与工作树剔除再提交；未登记 ⇒ 保持既有 `--no-ff --no-edit` 原样
          // （零回归：merge 语义、冲突路径、输出形状都不动）。
          const presetPaths = input.presetPaths;
          const mergeArgs = presetPaths && presetPaths.length > 0
            ? ['merge', '--no-ff', '--no-edit', '--no-commit', branch]
            : ['merge', '--no-ff', '--no-edit', branch];
          const merged = await runGit(worktree, [
            '-c', 'user.name=Stratix', '-c', 'user.email=stratix@localhost', '-c', 'commit.gpgsign=false',
            ...mergeArgs,
          ], gitOptions);
          const mergeOutput = outputText(merged);
          if (merged.code === 0) {
            if (presetPaths && presetPaths.length > 0) {
              // `--no-commit` 模式下成功 = MERGE_HEAD 在场、合并未落提交。
              // 例外：「Already up to date」分支既不建 MERGE_HEAD 也不改树——
              // 没有合并可落，按既有形态原样记录（不补空提交、不做剔除）。
              if (!(await mergeInProgress(worktree, gitOptions))) {
                headCommit = headBefore;
                merges.push({ branch, sourceCommit, headBefore, headAfter: headCommit, status: 'merged', output: mergeOutput });
                options.logger?.(`[integration] ${branch} → ${headCommit}（已是最新，无合并）`);
                continue;
              }
              // merge 相对 HEAD 的改动清单（含所有阶段）此刻就是 merge 卷入的内容。
              const mergeDiff = (await git(
                worktree, ['diff', '--name-only', '-z', 'HEAD'], gitOptions
              )).split('\0').filter((entry) => entry.length > 0);
              const scan = excludePresetPaths(mergeDiff, presetPaths);
              for (const excludedPath of scan.excluded) {
                // 索引 + 工作树一起清：预置目录永不进集成分支（merge 全语义剔除，非仅去跟踪）。
                const removed = await runGit(worktree, ['rm', '-rf', '--', excludedPath], gitOptions);
                if (removed.code !== 0) {
                  throw new Error(`预置目录剔除失败（${branch}）：${excludedPath} → ${outputText(removed)}`);
                }
              }
              const committed = await runGit(worktree, [
                '-c', 'user.name=Stratix', '-c', 'user.email=stratix@localhost', '-c', 'commit.gpgsign=false',
                'commit', '--no-edit',
              ], gitOptions);
              if (committed.code !== 0) {
                throw new Error(`预置目录剔除后的 merge commit 失败（${branch}）：${outputText(committed)}`);
              }
              const recordOutput = scan.excluded.length > 0
                ? `${mergeOutput}\n[preset-path-exclusion] 排除预置路径: ${scan.excluded.join(', ')}`
                : mergeOutput;
              headCommit = (await git(worktree, ['rev-parse', 'HEAD'], gitOptions)).trim();
              merges.push({
                branch, sourceCommit, headBefore, headAfter: headCommit, status: 'merged',
                output: recordOutput,
              });
              options.logger?.(`[integration] ${branch} → ${headCommit}`);
              if (scan.excluded.length > 0) {
                options.logger?.(
                  `[integration] [preset-path-exclusion] ${branch} 排除预置路径: ${scan.excluded.join(', ')}`,
                );
              }
              continue;
            }
            headCommit = (await git(worktree, ['rev-parse', 'HEAD'], gitOptions)).trim();
            merges.push({ branch, sourceCommit, headBefore, headAfter: headCommit, status: 'merged', output: mergeOutput });
            options.logger?.(`[integration] ${branch} → ${headCommit}`);
            continue;
          }

          const conflictFiles = await unmergedFiles(worktree, gitOptions);
          const conflictStatus = await git(worktree, ['status', '--porcelain=v1'], gitOptions);
          if (conflictFiles.length === 0) {
            if (await mergeInProgress(worktree, gitOptions)) {
              await abortAndVerify(worktree, headBefore, statusBefore, gitOptions);
            }
            merges.push({
              branch, sourceCommit, headBefore, status: 'failed', output: mergeOutput,
              resolution: '非冲突 merge 错误；未推进后续分支与测试',
            });
            errors.push(`${branch} merge 失败：${mergeOutput || `exit=${merged.code}`}`);
            status = 'failed';
            stop = true;
            break;
          }

          let resolution = '未提供完整显式解决方式；不提交冲突结果';
          let resolutionError: string | null = null;
          const resolutions = input.conflictResolutions ?? {};
          const complete = conflictFiles.every((conflictPath) =>
            resolutions[conflictPath] === 'ours' || resolutions[conflictPath] === 'theirs'
          );
          if (complete) {
            try {
              const applied = await applyResolutions(worktree, conflictFiles, resolutions, gitOptions);
              const committed = await runGit(worktree, [
                '-c', 'user.name=Stratix', '-c', 'user.email=stratix@localhost', '-c', 'commit.gpgsign=false',
                'commit', '--no-edit',
              ], gitOptions);
              if (committed.code !== 0) throw new Error(`冲突解决后的 merge commit 失败：${outputText(committed)}`);
              headCommit = (await git(worktree, ['rev-parse', 'HEAD'], gitOptions)).trim();
              merges.push({
                branch, sourceCommit, headBefore, headAfter: headCommit, status: 'merged',
                output: [mergeOutput, outputText(committed)].filter(Boolean).join('\n'), conflictFiles,
                conflictStatus, resolution: `显式解决并提交：${applied.join('，')}`,
              });
              options.logger?.(`[integration] ${branch} 冲突已显式解决 → ${headCommit}`);
              continue;
            } catch (error) {
              resolutionError = describe(error);
              resolution = `显式解决失败：${resolutionError}；执行 abort`;
              errors.push(`${branch} ${resolution}`);
            }
          }

          try {
            await abortAndVerify(worktree, headBefore, statusBefore, gitOptions);
            resolution += '；git merge --abort 已复核：HEAD/status 恢复、无 MERGE_HEAD';
          } catch (error) {
            const abortError = describe(error);
            errors.push(`${branch} ${abortError}`);
            resolution += `；abort 复核失败：${abortError}`;
            resolutionError = abortError;
          }
          headCommit = headBefore;
          merges.push({
            branch, sourceCommit, headBefore, headAfter: headBefore,
            status: resolutionError ? 'failed' : 'conflict', output: mergeOutput,
            conflictFiles, conflictStatus, resolution,
          });
          status = resolutionError ? 'failed' : 'conflict';
          stop = true;
        }

        for (const branch of input.branches) {
          if (!merges.some((record) => record.branch === branch)) {
            merges.push({ branch, status: 'skipped', resolution: '前序合并未成功，禁止推进' });
          }
        }

        if (!stop) {
          for (const command of input.testCommands) {
            const started = Date.now();
            const result = await runTest(command, worktree, testTimeoutMs, gitOptions.maxBuffer);
            const record: IntegrationTestRecord = {
              command, status: result.code === 0 ? 'passed' : 'failed', exitCode: result.code,
              timedOut: result.timedOut, durationMs: Date.now() - started,
              stdout: result.stdout, stderr: result.stderr,
            };
            tests.push(record);
            if (result.code !== 0) {
              status = 'test_failed';
              errors.push(`集成测试失败（exit=${result.code}）：${command}`);
              break;
            }
          }
          if (tests.length === input.testCommands.length && tests.every((test) => test.status === 'passed')) {
            status = 'succeeded';
          }
        }
      } catch (error) {
        errors.push(describe(error));
        if (status !== 'conflict' && status !== 'test_failed') status = 'failed';
        options.logger?.(`[integration] ${input.integrationId} 失败：${describe(error)}`);
      } finally {
        for (const branch of input.branches) {
          if (!merges.some((record) => record.branch === branch)) {
            merges.push({ branch, status: 'skipped', resolution: '管线提前结束，未执行' });
          }
        }
        if (sourceRoot && sourceBefore) {
          try {
            sourceAfter = await readSourceSnapshot(sourceRoot, gitOptions);
            sourceUnchanged = sourceAfter.head === sourceBefore.head && sourceAfter.status === sourceBefore.status;
            if (!sourceUnchanged) {
              errors.push('主检出 HEAD/status 在集成前后发生变化');
              status = 'failed';
            }
          } catch (error) {
            sourceUnchanged = false;
            errors.push(`主检出事后再验证失败：${describe(error)}`);
            status = 'failed';
          }
        }
        headCommit ??= baseCommit;
        if (status === 'conflict') {
          remainingRisks.push('存在未接受的任务分支；冲突已阻断后续合并与测试，集成分支不得合入目标分支');
        } else if (status === 'test_failed') {
          remainingRisks.push('集成测试未全部通过；集成分支只保留用于排障，不得合入目标分支');
        } else if (status === 'failed') {
          remainingRisks.push('管线未完整执行；请依据错误与合并记录排障，不得把当前集成分支当作通过结果');
        }
        if (status === 'succeeded') {
          remainingRisks.push('成功仅表示指定 base、分支与测试组合通过；仍需人工评审后另行合入目标分支');
        }
        if (baseCommit) remainingRisks.push(`集成 worktree 为审计保留：${worktree}；后续需显式回收`);

        completedReport = {
          version: 1, integrationId: input.integrationId, status, startedAt, endedAt: new Date().toISOString(),
          sourceRoot, sourceBefore, sourceAfter, sourceUnchanged, baseRef, baseCommit,
          integrationBranch, headCommit, worktree, merges, tests, errors, remainingRisks,
          reportJsonPath, reportMarkdownPath,
        };
        const report = completedReport;
        try {
          // dataDir 安全校验未通过时不许为了写报告反而污染源检出。
          if (!sourceRoot || !isInside(sourceRoot, dataDir)) {
            await fs.mkdir(reportDirectory, { recursive: true });
            await writeAtomic(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`);
            await writeAtomic(reportMarkdownPath, renderIntegrationReport(report));
          }
        } finally {
          if (lockHeld) await fs.rm(lockDirectory, { recursive: true, force: true });
        }
      }
      if (!completedReport) throw new Error('集成报告初始化失败');
      return completedReport;
    },
  };
}
