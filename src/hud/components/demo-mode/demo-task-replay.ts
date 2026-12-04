/**
 * M0 演示回放的只读数据契约与纯时间线投影。
 *
 * 结果信封决定任务身份、终态、改动与验证；task_run 会话事件补充标题、步骤与时刻。
 * 缺哪一路就明确写“未记录”，绝不编造 PR、耗时、验证或施工细节。
 */

import type { ReplayBeat, TaskStatus } from '../../../core/types';

export interface DemoTaskResultFile {
  readonly path: string;
  readonly added: number | null;
  readonly removed: number | null;
}

export interface DemoTaskResult {
  readonly taskId: string;
  readonly characterId: string;
  readonly instanceId: string | null;
  readonly status: TaskStatus;
  readonly failureCode: string | null;
  readonly workspace: {
    readonly path: string;
    readonly branch: string;
    readonly baseCommit: string;
    readonly headCommit: string | null;
    readonly wipCommit: string | null;
  } | null;
  readonly changes: {
    readonly files: readonly DemoTaskResultFile[];
    readonly untracked: readonly string[];
  };
  readonly verification: {
    readonly command: string | null;
    readonly exitCode: number | null;
    readonly passed: number | null;
    readonly failed: number | null;
    readonly skipped: number | null;
    readonly logPath: string | null;
  };
  readonly artifacts: {
    readonly reportPath: string | null;
    readonly rescueDir: string | null;
    readonly diffPath: string | null;
    readonly sessionLogPath: string | null;
  };
  readonly dependsOn: readonly string[];
  readonly blockedBy: {
    readonly taskId: string;
    readonly status: TaskStatus;
    readonly summary: string;
  } | null;
  readonly segments: readonly unknown[];
}

/** 与当日回放条目同构；app 读取口经结构对齐接入，不让 HUD 反向依赖 app。 */
export interface DemoTaskReplayEntry {
  readonly at: number;
  readonly kind: 'spawn' | 'work' | 'done' | 'error';
  readonly characterId: string;
  readonly taskId: string;
  readonly label: string;
  readonly sessionId: string;
}

export interface DemoTaskReplayData {
  readonly result: DemoTaskResult;
  readonly entries: readonly DemoTaskReplayEntry[];
  /** 会话读取失败时仍可按结果信封回放；警告必须让观众看见。 */
  readonly warning?: string;
}

export interface DemoTaskReadPort {
  load(taskId: string): Promise<DemoTaskReplayData>;
}

export type DemoReplayStage = 'accepted' | 'construction' | 'verification' | 'terminal';

export interface DemoReplayStep {
  readonly stage: DemoReplayStage;
  readonly beat: ReplayBeat;
  /** true = 会话有原事件；false = 仅把结果信封/缺失事实翻成一拍。 */
  readonly fromSession: boolean;
}

export const DEMO_REPLAY_STAGE_LABELS: Readonly<Record<DemoReplayStage, string>> = Object.freeze({
  accepted: '接单',
  construction: '施工',
  verification: '验证',
  terminal: '完工 / 失败',
});

/** 单条任务的过程拍硬顶；超过时均匀抽样并始终保留首末，避免长日志拖垮演示。 */
export const MAX_DEMO_PROCESS_STEPS = 24;
export const DEMO_REPLAY_STEP_MS = 1400;

const VERIFICATION_PATTERN = /(?:^|[\s:：·_-])(验证|测试|验收|检查|verify|verification|test|tests|jest|pytest|typecheck|lint|build)(?:$|[\s:：·_-])/i;

export function isTerminalDemoStatus(status: TaskStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

function sortedEntries(entries: readonly DemoTaskReplayEntry[], taskId: string): DemoTaskReplayEntry[] {
  return entries
    .filter((entry) => entry.taskId === taskId && Number.isFinite(entry.at))
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.at - b.entry.at || a.index - b.index)
    .map(({ entry }) => entry);
}

function beatFor(entry: DemoTaskReplayEntry, label = entry.label): ReplayBeat {
  return {
    at: entry.at,
    kind: entry.kind,
    characterId: entry.characterId,
    taskId: entry.taskId,
    label,
  };
}

function envelopeBeat(
  result: DemoTaskResult,
  kind: 'spawn' | 'work' | 'done' | 'error',
  at: number,
  label: string,
): ReplayBeat {
  return {
    at: Number.isFinite(at) ? at : 0,
    kind,
    characterId: result.characterId,
    taskId: result.taskId,
    label,
  };
}

function sample<T>(items: readonly T[], limit: number): T[] {
  if (items.length <= limit) return [...items];
  if (limit <= 1) return [items[0]!];
  const output: T[] = [];
  for (let index = 0; index < limit; index += 1) {
    const sourceIndex = Math.round(index * (items.length - 1) / (limit - 1));
    output.push(items[sourceIndex]!);
  }
  return output;
}

function hasVerificationEvidence(result: DemoTaskResult): boolean {
  const verification = result.verification;
  return verification.command !== null
    || verification.exitCode !== null
    || verification.passed !== null
    || verification.failed !== null
    || verification.skipped !== null
    || verification.logPath !== null;
}

export function verificationSummary(result: DemoTaskResult): string {
  const verification = result.verification;
  if (!hasVerificationEvidence(result)) return '结果信封未记录验证';
  const command = verification.command?.trim() || '命令未记录';
  const exitCode = verification.exitCode === null ? '退出码未记录' : `exit ${verification.exitCode}`;
  return `${command} · ${exitCode}`;
}

/**
 * 真实事件 + 结果信封 → 四段剧本。没有过程事件时仍展示“缺失”本身，
 * 但每一拍的角色、任务、终态与验证文案都来自结果信封，不生成假事件。
 */
export function buildDemoReplaySteps(data: DemoTaskReplayData): DemoReplayStep[] {
  const { result } = data;
  const entries = sortedEntries(data.entries, result.taskId);
  const accepted = entries.find((entry) => entry.kind === 'spawn') ?? null;
  const terminal = entries.find((entry) =>
    (result.status === 'completed' && entry.kind === 'done')
    || (result.status !== 'completed' && entry.kind === 'error')) ?? null;
  const work = entries.filter((entry) => entry.kind === 'work');
  const construction = work.filter((entry) => !VERIFICATION_PATTERN.test(entry.label));
  const verification = work.filter((entry) => VERIFICATION_PATTERN.test(entry.label));
  const fallbackAt = terminal?.at ?? accepted?.at ?? entries[0]?.at ?? 0;

  const steps: DemoReplayStep[] = [{
    stage: 'accepted',
    beat: accepted ? beatFor(accepted) : envelopeBeat(result, 'spawn', fallbackAt, `接单 · ${result.taskId}`),
    fromSession: accepted !== null,
  }];

  const constructionBudget = verification.length > 0 ? 16 : MAX_DEMO_PROCESS_STEPS;
  if (construction.length === 0) {
    steps.push({
      stage: 'construction',
      beat: envelopeBeat(result, 'work', accepted?.at ?? fallbackAt, '施工 · 会话未记录步骤详情'),
      fromSession: false,
    });
  } else {
    for (const entry of sample(construction, constructionBudget)) {
      steps.push({ stage: 'construction', beat: beatFor(entry), fromSession: true });
    }
  }

  if (verification.length > 0) {
    const budget = Math.max(1, MAX_DEMO_PROCESS_STEPS - Math.min(construction.length, constructionBudget));
    for (const entry of sample(verification, budget)) {
      steps.push({ stage: 'verification', beat: beatFor(entry, `验证 · ${entry.label}`), fromSession: true });
    }
  } else {
    steps.push({
      stage: 'verification',
      beat: envelopeBeat(result, 'work', terminal?.at ?? fallbackAt, `验证 · ${verificationSummary(result)}`),
      fromSession: false,
    });
  }

  const terminalKind = result.status === 'completed' ? 'done' : 'error';
  const terminalLabel = result.status === 'completed'
    ? '完工 · completed'
    : result.status === 'cancelled'
      ? '已取消 · cancelled'
      : `失败 · ${result.failureCode ?? 'failed'}`;
  steps.push({
    stage: 'terminal',
    beat: terminal ? beatFor(terminal) : envelopeBeat(result, terminalKind, fallbackAt, terminalLabel),
    fromSession: terminal !== null,
  });
  return steps;
}

/** 战报标题只认 task_started 摘要；没有就用真实 task id，而不是编一个任务名。 */
export function demoTaskTitle(data: DemoTaskReplayData): string {
  const accepted = sortedEntries(data.entries, data.result.taskId).find((entry) => entry.kind === 'spawn');
  return accepted?.label.trim() || data.result.taskId;
}

/** 耗时只由 task_started → completed/failed 的真实时刻计算。 */
export function demoTaskDurationMs(data: DemoTaskReplayData): number | null {
  const entries = sortedEntries(data.entries, data.result.taskId);
  const accepted = entries.find((entry) => entry.kind === 'spawn');
  const terminal = entries.find((entry) => entry.kind === 'done' || entry.kind === 'error');
  if (!accepted || !terminal) return null;
  const duration = terminal.at - accepted.at;
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
}
