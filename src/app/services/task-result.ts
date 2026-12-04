/**
 * Agent 优先的任务结果契约。所有字段都是 core/SQLite、worktree registry、现场或
 * Atlas 编排记录的即时投影；本文件只定义形状与纯解析，不保存第二份展示状态。
 */

import type { TaskDeliveryFailureCode, TaskDeliveryVerificationRecord } from './task-delivery';
import type { TaskResultEvaluation } from './eval-optimize-loop';
import type { PersistedTaskRecord, PersistedTaskStatus } from './persistence/task-record-dao';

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
  readonly status: PersistedTaskStatus;
  readonly summary: string;
}

export interface TaskResultEnvelope {
  readonly taskId: string;
  readonly characterId: string;
  readonly instanceId: string | null;
  /** 谁发起了这条任务；null 仅用于 driver 字段落地前的历史行。 */
  readonly driver: string | null;
  readonly status: PersistedTaskStatus;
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
  /** task_186：自循环轮次/共享预算/人工确认点；普通任务为 null。 */
  readonly evaluation?: TaskResultEvaluation | null;
}

export interface TaskResultRelation {
  readonly dependsOn: readonly string[];
  readonly segments: readonly TaskResultSegment[];
}

export interface TaskResultListFilter {
  readonly view: 'active' | 'done' | 'failed';
  readonly instanceId?: string;
  readonly driver?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface TaskResultListPage {
  readonly tasks: readonly TaskResultEnvelope[];
  readonly nextCursor: string | null;
}

export interface TaskWaitResult {
  readonly result: TaskResultEnvelope;
  /** true = 等待预算耗尽；result.status 仍是读取时的真实相位，不是伪造的失败。 */
  readonly timedOut: boolean;
}

export interface TaskResultService {
  get(taskId: string): Promise<TaskResultEnvelope | null>;
  list(filter: TaskResultListFilter): Promise<TaskResultListPage>;
  wait(taskId: string, timeoutMs: number): Promise<TaskWaitResult | null>;
}

/** 从既有失败文案/相位提取稳定机器码；无法进一步分类时以 task_failed 如实兜底。 */
export function taskFailureCode(record: Pick<PersistedTaskRecord, 'status' | 'output'>): string | null {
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

/**
 * 从既有 CLI 全文/真实验证 stdout 提取测试计数。只识别明确的 Jest/pytest 风格
 * 计数；识别不到就是 null，绝不把 completed 解释成“测试通过”。
 */
export function taskVerificationCounts(text: string): Pick<TaskResultVerification, 'passed' | 'failed' | 'skipped'> {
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
