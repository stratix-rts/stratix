import type { TaskDeliveryContract } from './types';

export type TaskDeliveryFailureCode =
  | 'verification_failed'
  | 'write_scope_violation'
  | 'node_modules_real_directory'
  | 'delivery_evidence_incomplete'
  | 'size_limit_exceeded';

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

// ── G2 交付体积守卫（@since task_1797390045006_1）────────────────────────────────────
// 事故背景（2026-12-16 09:15 · GH001）：worker 把运行时目录倾倒进交付，单文件 180.34MB，
// GitHub pre-receive 以 GH001（单文件超 100MB 硬墙）拒推，通道被迫 squash 重建历史二次 push。
// why 把闸放在 G2 交付审计而不是等推远端才被发现：门禁拒收只废一次交付，远端拒推要重建历史。

/** 单文件默认阈值：50MB。取 GitHub 100MB 硬墙的一半 —— 预警线，超过即要求显式豁免。 */
export const DEFAULT_DELIVERY_FILE_SIZE_LIMIT_BYTES = 50 * 1024 * 1024;
/** 交付总量默认阈值：200MB。兜住「单文件都小但堆成山」的仓库膨胀形态。 */
export const DEFAULT_DELIVERY_TOTAL_SIZE_LIMIT_BYTES = 200 * 1024 * 1024;
/** 失败人话前缀：taskFailureCode 按「前缀：」锚定串首分类（见 result.ts 前缀表）。 */
export const DELIVERY_SIZE_FAILURE_PREFIX = '交付体积超限';

export interface TaskDeliverySizeViolation {
  readonly path: string;
  readonly bytes: number;
  readonly limitBytes: number;
}

export interface TaskDeliverySizeAudit {
  readonly status: 'passed' | 'failed';
  readonly fileLimitBytes: number;
  readonly totalLimitBytes: number;
  readonly totalBytes: number;
  readonly violations: readonly TaskDeliverySizeViolation[];
}

/** 体积守卫在审计里的留痕字段：仅在「确有超限判定」时写出（failed 或豁免放行），全小不写键 —— 审计形状不变纪律。 */
export interface TaskDeliverySizeGuardAudit extends Omit<TaskDeliverySizeAudit, 'status'> {
  readonly status: 'failed' | 'exempted';
  readonly exempted?: boolean;
}

/**
 * 体积守卫在审计里的形状（node 层局部展开用）：仅「确有超限判定」（failed 或豁免放行）时
 * 出现 `sizeGuard` 键，全小不写 —— 审计形状不变纪律，同 typeCouplingSweep。
 */
export type TaskDeliveryAuditWithSizeGuard = TaskDeliveryAudit & {
  readonly sizeGuard?: TaskDeliverySizeGuardAudit;
};

/**
 * 交付体积纯函数判定：只吃「逐文件字节数」，不碰 fs —— task-engine 包被架构边界测试
 * 禁止 import node:fs，stat IO 留在 src/app/services/task-delivery-node.ts（枚举 changes 后
 * 逐文件取字节数）。文件级违例按体积降序 + 路径升序排：最大的最先看（复盘第一眼即元凶）。
 */
export function auditDeliverySize(
  entries: readonly { readonly path: string; readonly bytes: number }[],
  limits: { readonly fileLimitBytes: number; readonly totalLimitBytes: number },
): TaskDeliverySizeAudit {
  const violations = entries
    .filter((entry) => entry.bytes > limits.fileLimitBytes)
    .map((entry) => ({ path: entry.path, bytes: entry.bytes, limitBytes: limits.fileLimitBytes }))
    .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  const totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  return {
    status: violations.length > 0 || totalBytes > limits.totalLimitBytes ? 'failed' : 'passed',
    fileLimitBytes: limits.fileLimitBytes,
    totalLimitBytes: limits.totalLimitBytes,
    totalBytes,
    violations,
  };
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
    // 豁免登记只条件保留：不传 ⇒ 不出键（既有全形状 toEqual 断言不因新键而红）。
    ...(contract.allowLargeFiles !== undefined ? { allowLargeFiles: contract.allowLargeFiles } : {}),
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

/**
 * 路径前缀判定（段前缀包含或精确相等）—— 写范围审计与 run 工具面判定共用的**一把尺**。
 *
 * @since task-engine-extract-s2：自 core/pipeline/gate-table.ts 原样迁入并对外导出 ——
 *   此前本文件内私有一份、core 侧另有一份，两处同源不同处；现在包内是唯一出处，
 *   core 侧（core/pipeline/gate-table.ts）改为再导出本函数，语义逐字不变。
 */
export function matchesPathPrefix(candidate: string, prefix: string): boolean {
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
  if (review.failureCode === 'size_limit_exceeded') {
    // 回执必须逐文件带字节数与阈值（SPEC：回执写明超限文件清单）；总量超限同样点名。
    const sizeGuard = (review.audit as TaskDeliveryAuditWithSizeGuard).sizeGuard;
    const parts = sizeGuard?.violations.map((violation) =>
      `${violation.path} (${violation.bytes} bytes > ${violation.limitBytes} bytes 阈值)`
    ) ?? [];
    if (sizeGuard && sizeGuard.totalBytes > sizeGuard.totalLimitBytes) {
      parts.push(`总量 ${sizeGuard.totalBytes} bytes > ${sizeGuard.totalLimitBytes} bytes 阈值`);
    }
    return `交付体积超限：${parts.join('；') || '见审计'}；${suffix}`;
  }
  return `交付证据不完整：${review.audit.evidenceError ?? 'base/head/changes/verification/audit 未齐全'}；${suffix}`;
}
