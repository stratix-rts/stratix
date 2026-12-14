import type { TaskDeliveryContract } from './types';

export type TaskDeliveryFailureCode =
  | 'verification_failed'
  | 'write_scope_violation'
  | 'node_modules_real_directory'
  | 'delivery_evidence_incomplete';

export interface TaskDeliveryVerificationRecord {
  readonly command: string;
  readonly cwd: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated?: boolean;
  readonly stderrTruncated?: boolean;
}

export interface TaskDeliveryWriteScopeAudit {
  readonly status: 'passed' | 'failed';
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly violations: readonly string[];
}

export interface TaskDeliveryNodeModulesAudit {
  readonly status: 'real_directory';
  readonly path: string;
  readonly exemption: 'exempt_real' | null;
}

export interface TaskDeliveryAudit {
  readonly version: 1;
  readonly taskId: string;
  readonly status: 'passed' | 'failed';
  readonly failureCode: TaskDeliveryFailureCode | null;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly changes: readonly string[];
  readonly verificationCommands: readonly string[];
  readonly verification: readonly TaskDeliveryVerificationRecord[];
  readonly writeScope: TaskDeliveryWriteScopeAudit;
  readonly nodeModules?: TaskDeliveryNodeModulesAudit;
  readonly auditPath: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly evidenceError?: string;
}

export interface TaskDeliveryReview {
  readonly status: 'passed' | 'failed';
  readonly failureCode: TaskDeliveryFailureCode | null;
  readonly auditPath: string;
  readonly audit: TaskDeliveryAudit;
}

export function normalizeRepoRelativePath(raw: string): string {
  const value = raw.trim();
  if (
    value.length === 0 || value.includes('\0') || value.includes('\\') ||
    value.startsWith('/') || /^[A-Za-z]:/.test(value)
  ) {
    throw new Error(`路径必须是非空 repo-relative POSIX 路径：${raw}`);
  }
  const withoutTrailingSlash = value.replace(/\/+$/, '');
  const segments = withoutTrailingSlash.split('/');
  if (
    withoutTrailingSlash.length === 0 || withoutTrailingSlash === '.' ||
    segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')
  ) {
    throw new Error(`路径不能包含空段、. 或 ..：${raw}`);
  }
  if (segments.includes('.git')) {
    throw new Error(`.git 永远禁止出现在写范围合同中：${raw}`);
  }
  return withoutTrailingSlash;
}

function normalizeTaskContractPath(raw: string): string {
  const path = normalizeRepoRelativePath(raw);
  if (path.endsWith('/**')) {
    const prefix = path.slice(0, -3);
    if (!prefix.includes('*') && !prefix.includes('?')) return prefix;
  }
  if (path.includes('*') || path.includes('?')) {
    throw new Error(`写范围路径含不支持的通配符：${path}；仅允许结尾的 /** 展开为目录前缀，其它 * 或 ? 形态请改用纯前缀`);
  }
  return path;
}

export function normalizeTaskDeliveryContract(contract: TaskDeliveryContract): TaskDeliveryContract {
  if (contract.allowedPaths.length === 0) throw new Error('allowedPaths 必须是非空数组');
  if (contract.verificationCommands.length === 0) {
    throw new Error('verificationCommands 必须是非空数组');
  }
  const allowedPaths = contract.allowedPaths.map(normalizeTaskContractPath);
  const forbiddenPaths = contract.forbiddenPaths.map(normalizeTaskContractPath);
  const verificationCommands = contract.verificationCommands.map((command) => command.trim());
  if (verificationCommands.some((command) => command.length === 0)) {
    throw new Error('verificationCommands 不能包含空命令');
  }
  // 依赖形态登记只认两个词表值：拼错的登记值必须当场拒收（不能默默当成「已豁免」，
  // 也不能默默当成「未登记」—— 后者会让派单方以为豁免生效了）。
  if (
    contract.nodeModulesDependency !== undefined &&
    contract.nodeModulesDependency !== 'symlink' &&
    contract.nodeModulesDependency !== 'exempt_real'
  ) {
    throw new Error(
      `nodeModulesDependency 只允许 'symlink' 或 'exempt_real'：${String(contract.nodeModulesDependency)}`
    );
  }
  return {
    allowedPaths,
    forbiddenPaths,
    verificationCommands,
    ...(contract.allowEmptyDelivery !== undefined
      ? { allowEmptyDelivery: contract.allowEmptyDelivery }
      : {}),
    ...(contract.nodeModulesDependency !== undefined
      ? { nodeModulesDependency: contract.nodeModulesDependency }
      : {}),
  };
}

export interface TaskAllowedPathsSupplement {
  readonly contract: TaskDeliveryContract;
  readonly addedPaths: readonly string[];
}

export function supplementTaskAllowedPaths(
  contract: TaskDeliveryContract,
  additionalPaths: readonly string[],
): TaskAllowedPathsSupplement {
  if (additionalPaths.length === 0) throw new Error('allowed_paths 必须是非空数组');
  const current = normalizeTaskDeliveryContract(contract);
  const addedPaths = [...new Set(additionalPaths.map(normalizeRepoRelativePath))]
    .filter((candidate) => !current.allowedPaths.includes(candidate));
  return {
    contract: normalizeTaskDeliveryContract({
      ...current,
      allowedPaths: [...current.allowedPaths, ...addedPaths],
    }),
    addedPaths,
  };
}

function matchesPathPrefix(candidate: string, prefix: string): boolean {
  return candidate === prefix || candidate.startsWith(`${prefix}/`);
}

export function auditTaskWriteScope(
  changes: readonly string[],
  contract: Pick<TaskDeliveryContract, 'allowedPaths' | 'forbiddenPaths'>,
): TaskDeliveryWriteScopeAudit {
  const normalized = normalizeTaskDeliveryContract({
    ...contract,
    verificationCommands: ['true'],
  });
  const violations = [...new Set(changes.filter((candidate) => {
    if (normalized.forbiddenPaths.some((prefix) => matchesPathPrefix(candidate, prefix))) return true;
    return !normalized.allowedPaths.some((prefix) => matchesPathPrefix(candidate, prefix));
  }))].sort();
  return {
    status: violations.length === 0 ? 'passed' : 'failed',
    allowedPaths: normalized.allowedPaths,
    forbiddenPaths: normalized.forbiddenPaths,
    violations,
  };
}

export function taskDeliveryFailureText(review: TaskDeliveryReview): string {
  const suffix = `审计：${review.auditPath}`;
  if (review.failureCode === 'write_scope_violation') {
    return `写范围越界：${review.audit.writeScope.violations.join(', ') || '见审计'}；${suffix}`;
  }
  if (review.failureCode === 'node_modules_real_directory') {
    return `依赖实目录未登记豁免：${review.audit.nodeModules?.path ?? 'node_modules'}；${suffix}`;
  }
  if (review.failureCode === 'verification_failed') {
    const failed = review.audit.verification
      .filter((record) => record.exitCode !== 0 || record.timedOut)
      .map((record) => `${record.command} (exit=${record.exitCode}, timedOut=${record.timedOut})`);
    return `交付验证失败：${failed.join('；') || '验证记录不完整'}；${suffix}`;
  }
  return `交付证据不完整：${review.audit.evidenceError ?? 'base/head/changes/verification/audit 未齐全'}；${suffix}`;
}
