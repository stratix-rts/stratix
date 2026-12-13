import { exec, execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import type { TaskDeliveryContract } from '../../core/types';

import {
  auditTaskWriteScope,
  normalizeTaskDeliveryContract,
  type TaskDeliveryAudit,
  type TaskDeliveryFailureCode,
  type TaskDeliveryReview,
  type TaskDeliveryVerificationRecord,
} from './task-delivery';
import {
  isTypeCouplingSweepSkipped,
  planTypeCouplingSweep,
} from './task-delivery-coupling';
import { resolveTaskExecutionEnv, type TaskExecutionEnvironment } from './task-execution-environment';

/**
 * 本地扩展（不改 packages/task-engine 里的 `TaskDeliveryVerificationRecord` —— 该目录不在本单允许写入范围）：
 * 合同验证记录不带 `kind`（缺省即 'contract'，向后兼容）；
 * 内置空白检查与类型耦合扫分别显式带 `kind: 'builtin-whitespace'` / `'type-coupling-sweep'`；
 * 写范围失败记录补 `logPath` 指向持久审计。
 */
type TaskDeliveryVerificationRecordWithKind = TaskDeliveryVerificationRecord & {
  readonly kind?: 'contract' | 'type-coupling-sweep' | 'builtin-whitespace';
  readonly locations?: readonly string[];
  readonly logPath?: string;
};

/** 类型耦合扫在审计里的留痕字段；仅在「确有追加」或「扫描被放弃」时出现，空选择不写（形状不变）。 */
type TaskDeliveryAuditWithTypeCouplingSweep = TaskDeliveryAudit & {
  readonly typeCouplingSweep?: {
    readonly status: 'appended' | 'skipped';
    readonly suites: readonly string[];
    readonly truncated: boolean;
    readonly durationMs: number;
    readonly skipReason?: string;
  };
};

interface ProcessError extends Error {
  readonly code?: number | string | null;
  readonly killed?: boolean;
  readonly signal?: string | null;
}

export interface NodeTaskDeliveryOptions {
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
  readonly maxOutputChars?: number;
}

export interface NodeTaskDeliveryReviewInput {
  readonly taskId: string;
  readonly cwd: string;
  readonly baseCommit: string;
  readonly contract: TaskDeliveryContract;
  readonly auditPath: string;
  readonly executionEnvironment?: TaskExecutionEnvironment;
  readonly nodeModulesDependency?: 'symlink' | 'exempt_real';
}

const DEFAULT_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_CHARS = 64_000;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function git(cwd: string, args: readonly string[], maxBuffer: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], {
      cwd,
      timeout: 10_000,
      maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function nulLines(text: string): string[] {
  return text.split('\0').filter((item) => item.length > 0);
}

function boundedOutput(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return {
    text: `${text.slice(0, limit)}\n[输出过长已截断；完整命令退出状态与时长仍如实记录]`,
    truncated: true,
  };
}

function runVerificationCommand(
  command: string,
  cwd: string,
  env: ReturnType<typeof resolveTaskExecutionEnv>,
  timeoutMs: number,
  maxBuffer: number,
  maxOutputChars: number,
): Promise<TaskDeliveryVerificationRecordWithKind> {
  const started = Date.now();
  return new Promise((resolve) => {
    exec(command, {
      cwd,
      env,
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true,
      encoding: 'utf8',
    }, (error: ProcessError | null, stdout, stderr) => {
      const timedOut = error?.killed === true || error?.signal === 'SIGTERM';
      const exitCode = error
        ? typeof error.code === 'number' ? error.code : error.killed || error.signal ? -1 : 127
        : 0;
      const boundedStdout = boundedOutput(stdout, maxOutputChars);
      const boundedStderr = boundedOutput(stderr, maxOutputChars);
      resolve({
        command,
        cwd,
        exitCode,
        timedOut,
        durationMs: Date.now() - started,
        stdout: boundedStdout.text,
        stderr: boundedStderr.text,
        ...(boundedStdout.truncated ? { stdoutTruncated: true } : {}),
        ...(boundedStderr.truncated ? { stderrTruncated: true } : {}),
      });
    });
  });
}

const UNTRACKED_WHITESPACE_SKIP =
  '未跟踪文件：skip（内置检查只覆盖 baseCommit..HEAD 的已提交 diff；未跟踪文件不属于提交，不执行 git add -N）。';

async function runCommittedWhitespaceCheck(
  input: NodeTaskDeliveryReviewInput,
  timeoutMs: number,
  maxBuffer: number,
  maxOutputChars: number,
): Promise<TaskDeliveryVerificationRecordWithKind> {
  const command = `git diff --check ${input.baseCommit}..HEAD`;
  const record = await runVerificationCommand(
    command,
    input.cwd,
    resolveTaskExecutionEnv(process.env, input.executionEnvironment),
    timeoutMs,
    maxBuffer,
    maxOutputChars,
  );
  const stdout = boundedOutput(
    `${UNTRACKED_WHITESPACE_SKIP}${record.stdout ? `\n${record.stdout}` : ''}`,
    maxOutputChars,
  );
  const locations = [...new Set(
    [...`${record.stdout}\n${record.stderr}`.matchAll(
      /^(.+:\d+): (?:trailing whitespace|space before tab in indent)\.\r?$/gm,
    )].map((match) => match[1]!),
  )];
  return {
    ...record,
    kind: 'builtin-whitespace',
    stdout: stdout.text,
    ...(stdout.truncated ? { stdoutTruncated: true } : {}),
    locations,
  };
}

async function hasNodeModulesSymlink(cwd: string): Promise<boolean> {
  try {
    return (await fs.lstat(path.join(cwd, 'node_modules'))).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function hasRealNodeModulesDirectory(cwd: string): Promise<boolean> {
  try {
    return !(await fs.lstat(path.join(cwd, 'node_modules'))).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fs.rename(temporary, filePath);
}

export async function readTaskDeliveryAudit(auditPath: string): Promise<TaskDeliveryAudit | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(auditPath, 'utf8')) as Partial<TaskDeliveryAudit>;
    if (parsed.version !== 1 || !parsed.writeScope || !Array.isArray(parsed.verification)) return null;
    return parsed as TaskDeliveryAudit;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return null;
  }
}

export function createNodeTaskDeliveryReviewer(options: NodeTaskDeliveryOptions = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  const maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;

  return async (input: NodeTaskDeliveryReviewInput): Promise<TaskDeliveryReview> => {
    const startedAt = new Date().toISOString();
    let contract: TaskDeliveryContract;
    try {
      contract = normalizeTaskDeliveryContract(input.contract);
    } catch (error) {
      contract = { allowedPaths: [], forbiddenPaths: [], verificationCommands: [] };
      const audit: TaskDeliveryAudit = {
        version: 1, taskId: input.taskId, status: 'failed', failureCode: 'delivery_evidence_incomplete',
        baseCommit: input.baseCommit, headCommit: '', changes: [], verificationCommands: [], verification: [],
        writeScope: { status: 'failed', allowedPaths: [], forbiddenPaths: [], violations: [] },
        auditPath: input.auditPath, startedAt, endedAt: new Date().toISOString(), evidenceError: describe(error),
      };
      await atomicWriteJson(input.auditPath, audit);
      return { status: 'failed', failureCode: audit.failureCode, auditPath: input.auditPath, audit };
    }

    const verification: TaskDeliveryVerificationRecordWithKind[] = [];
    for (const command of contract.verificationCommands) {
      verification.push(await runVerificationCommand(
        command,
        input.cwd,
        resolveTaskExecutionEnv(process.env, input.executionEnvironment),
        timeoutMs,
        maxBuffer,
        maxOutputChars,
      ));
    }

    const baseCommit = input.baseCommit;
    let headCommit = '';
    let changes: string[] = [];
    let evidenceError: string | undefined;
    let nodeModulesRealDirectory = false;
    try {
      const [tracked, untracked, head, nodeModulesSymlink, realNodeModulesDirectory] = await Promise.all([
        git(input.cwd, ['diff', '--name-only', '--no-renames', '-z', input.baseCommit, '--'], maxBuffer),
        git(input.cwd, ['ls-files', '--others', '--exclude-standard', '-z'], maxBuffer),
        git(input.cwd, ['rev-parse', 'HEAD'], maxBuffer),
        hasNodeModulesSymlink(input.cwd),
        hasRealNodeModulesDirectory(input.cwd),
      ]);
      headCommit = head.trim();
      nodeModulesRealDirectory = realNodeModulesDirectory;
      const untrackedFiles = nulLines(untracked)
        .filter((file) => file !== 'node_modules' || !nodeModulesSymlink);
      changes = [...new Set([...nulLines(tracked), ...untrackedFiles])].sort();
      if (!baseCommit || !headCommit) throw new Error('base/head commit 缺失');
    } catch (error) {
      evidenceError = `无法采集 base/head/changes：${describe(error)}`;
    }

    verification.push(await runCommittedWhitespaceCheck(input, timeoutMs, maxBuffer, maxOutputChars));

    const writeScope = auditTaskWriteScope(changes, contract);
    const nodeModulesExempt = input.nodeModulesDependency === 'exempt_real';
    const contractRecordCount = verification.filter((record) => !record.kind || record.kind === 'contract').length;
    let failureCode: TaskDeliveryFailureCode | null = null;
    if (writeScope.status === 'failed') failureCode = 'write_scope_violation';
    else if (nodeModulesRealDirectory && !nodeModulesExempt) failureCode = 'node_modules_real_directory';
    else if (
      contractRecordCount !== contract.verificationCommands.length ||
      verification.some((record) => record.exitCode !== 0 || record.timedOut)
    ) failureCode = 'verification_failed';
    else if (evidenceError) failureCode = 'delivery_evidence_incomplete';

    // ── 类型耦合扫（mission_1797113821059_71 · G2 增补）───────────────────────────────
    // 触发条件：合同命令、内置空白检查均通过且写入范围无违例（failureCode === null）。
    // 任一前置检查红了（或写入范围违例 / 证据缺失），这里直接跳过，不再追加耦合扫。
    // 聚合命令红了同样判 verification_failed：追加集本身就是验证集的一部分；
    // 它的记录带 kind: 'type-coupling-sweep'，父会话据此与合同命令区分。
    let typeCouplingSweep: TaskDeliveryAuditWithTypeCouplingSweep['typeCouplingSweep'];
    if (failureCode === null) {
      const plan = await planTypeCouplingSweep(changes, input.cwd);
      if (isTypeCouplingSweepSkipped(plan)) {
        // 扫描超预算 / 读目录异常：如实留痕 skipped，不判失败（任务口径：放弃追加 ≠ 失败）。
        typeCouplingSweep = {
          status: 'skipped',
          suites: [],
          truncated: false,
          durationMs: plan.durationMs,
          skipReason: plan.skipReason,
        };
      } else if (plan.suites.length > 0) {
        const suites = [...plan.suites];
        const command = `npx jest ${suites.join(' ')} --silent`;
        const record = await runVerificationCommand(
          command,
          input.cwd,
          resolveTaskExecutionEnv(process.env, input.executionEnvironment),
          timeoutMs,
          maxBuffer,
          maxOutputChars,
        );
        verification.push({ ...record, kind: 'type-coupling-sweep' });
        typeCouplingSweep = {
          status: 'appended',
          suites,
          truncated: plan.truncated,
          durationMs: plan.durationMs,
        };
        if (record.exitCode !== 0 || record.timedOut) failureCode = 'verification_failed';
      }
    }

    const audit: TaskDeliveryAuditWithTypeCouplingSweep = {
      version: 1,
      taskId: input.taskId,
      status: failureCode ? 'failed' : 'passed',
      failureCode,
      baseCommit,
      headCommit,
      changes,
      verificationCommands: contract.verificationCommands,
      verification: writeScope.status === 'failed'
        ? verification.map((record) => ({ ...record, logPath: input.auditPath }))
        : verification,
      writeScope,
      ...(nodeModulesRealDirectory ? {
        nodeModules: {
          status: 'real_directory' as const,
          path: path.join(input.cwd, 'node_modules'),
          exemption: nodeModulesExempt ? 'exempt_real' as const : null,
        },
      } : {}),
      auditPath: input.auditPath,
      startedAt,
      endedAt: new Date().toISOString(),
      ...(evidenceError ? { evidenceError } : {}),
      ...(typeCouplingSweep ? { typeCouplingSweep } : {}),
    };
    try {
      await atomicWriteJson(input.auditPath, audit);
    } catch (error) {
      const failedAudit: TaskDeliveryAudit = {
        ...audit,
        status: 'failed',
        failureCode: 'delivery_evidence_incomplete',
        evidenceError: `审计写入失败：${describe(error)}`,
      };
      return {
        status: 'failed', failureCode: 'delivery_evidence_incomplete', auditPath: input.auditPath, audit: failedAudit,
      };
    }
    return { status: audit.status, failureCode, auditPath: input.auditPath, audit };
  };
}
