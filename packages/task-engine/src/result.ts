import type {
  TaskDeliveryFailureCode,
  TaskDeliveryVerificationRecord,
} from './delivery-gates';
import type { TaskStatus } from './types';

export interface TaskResultWorkspace {
  readonly path: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly headCommit: string | null;
  readonly wipCommit: string | null;
}

export interface TaskResultFile {
  readonly path: string;
  readonly added: number | null;
  readonly removed: number | null;
}

export interface TaskResultChanges {
  readonly files: readonly TaskResultFile[];
  readonly untracked: readonly string[];
}

export interface TaskResultVerification {
  readonly command: string | null;
  readonly exitCode: number | null;
  readonly passed: number | null;
  readonly failed: number | null;
  readonly skipped: number | null;
  readonly logPath: string | null;
}

export interface TaskResultArtifacts {
  readonly reportPath: string | null;
  readonly rescueDir: string | null;
  readonly diffPath: string | null;
  readonly sessionLogPath: string | null;
}

export interface TaskResultWriteScope {
  readonly status: 'passed' | 'failed';
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths: readonly string[];
  readonly violations: readonly string[];
  readonly auditPath: string;
}

export interface TaskResultG2 {
  readonly status: 'passed' | 'failed';
  readonly failureCode: TaskDeliveryFailureCode | null;
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly changes: readonly string[];
  readonly verification: readonly TaskDeliveryVerificationRecord[];
  readonly auditPath: string;
}

export interface TaskResultSegment {
  readonly source: 'atlas_dispatch' | 'joint_debug';
  readonly requestId: string;
  readonly segmentId: string;
  readonly instanceId: string | null;
  readonly characterId: string | null;
  readonly taskId: string | null;
  readonly status: string;
  readonly summary: string;
  readonly dependsOnTaskId: string | null;
}

export interface TaskBlockedBy {
  readonly taskId: string;
  readonly status: TaskStatus;
  readonly summary: string;
}

export interface TaskResultEnvelope<TEvaluation = unknown> {
  readonly taskId: string;
  readonly characterId: string;
  readonly instanceId: string | null;
  readonly driver: string | null;
  readonly status: TaskStatus;
  readonly failureCode: string | null;
  readonly workspace: TaskResultWorkspace | null;
  readonly changes: TaskResultChanges;
  readonly verification: TaskResultVerification;
  readonly writeScope?: TaskResultWriteScope | null;
  readonly g2?: TaskResultG2 | null;
  readonly artifacts: TaskResultArtifacts;
  readonly dependsOn: readonly string[];
  readonly blockedBy: TaskBlockedBy | null;
  readonly segments: readonly TaskResultSegment[];
  readonly evaluation?: TEvaluation | null;
}

export function taskFailureCode(record: {
  readonly status: TaskStatus;
  readonly output: string;
}): string | null {
  if (record.status === 'cancelled') return 'cancelled';
  if (record.status !== 'failed') return null;
  const output = record.output;
  const prefixes: readonly [string, string][] = [
    ['写范围越界', 'write_scope_violation'],
    ['交付验证失败', 'verification_failed'],
    ['交付证据不完整', 'delivery_evidence_incomplete'],
    ['空闲超时', 'idle_timeout'],
    ['输出预算耗尽', 'output_budget_exceeded'],
    ['CLI 拉起失败', 'spawn_failed'],
    ['执行超时', 'timeout'],
    ['CLI 异常退出', 'nonzero_exit'],
    ['CLI 报错', 'cli_error'],
    ['已中断', 'aborted'],
  ];
  for (const [label, code] of prefixes) {
    if (output.startsWith(`${label}：`)) return code;
  }
  if (output.includes('未绑定 CLI agent')) return 'character_unbound';
  if (output.includes('CLI 未安装')) return 'agent_not_installed';
  if (output.includes('未找到该角色的档案')) return 'unknown_character';
  if (output.includes('当前离线')) return 'character_offline';
  if (output === '计划被驳回') return 'rejected';
  return 'task_failed';
}

function total(matches: Iterable<RegExpMatchArray>, index = 1): number | null {
  let found = false;
  let sum = 0;
  for (const match of matches) {
    const value = Number(match[index]);
    if (!Number.isSafeInteger(value)) continue;
    found = true;
    sum += value;
  }
  return found ? sum : null;
}

export function taskVerificationCounts(
  text: string,
): Pick<TaskResultVerification, 'passed' | 'failed' | 'skipped'> {
  const matches = (word: string): RegExpMatchArray[] => [
    ...text.matchAll(new RegExp(`\\b(\\d+)\\s+${word}\\b`, 'gi')),
  ];
  return {
    passed: total(matches('passed')),
    failed: total(matches('failed')),
    skipped: total(matches('(?:skipped|pending)')),
  };
}

export const EMPTY_TASK_RESULT_CHANGES: TaskResultChanges = { files: [], untracked: [] };
