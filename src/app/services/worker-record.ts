import type { MissionTokenEstimate, MissionTokenEstimateTier } from '@stratix-rts/task-engine';

import type { UsageEvent } from '../../core/usage/usage-extract';

import type { TaskResultEnvelope } from './task-result';

export const WORKER_RECORD_WINDOW_LAST_N = 20;
export const WORKER_RECORD_MIN_SAMPLES = 5;

export const WORKER_RECORD_KINDS = [
  'bugfix',
  'tests',
  'docs',
  'ui',
  'integration',
  'other',
] as const;

export type WorkerRecordKind = typeof WORKER_RECORD_KINDS[number];
export type WorkerRecordTier = 'unproven' | 'simple' | 'standard' | 'advanced';

export interface WorkerRecordSample {
  readonly taskId: string;
  readonly status: TaskResultEnvelope['status'];
  readonly failureCode: TaskResultEnvelope['failureCode'];
  readonly firstAttemptPassed: boolean;
  readonly reworkRounds: number;
  readonly outOfScope: boolean;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly kind: WorkerRecordKind;
  readonly model: string;
  /** ISO 时间戳；窗口按它倒序取最近 20 单。 */
  readonly endedAt: string;
}

export interface WorkerRecordKindStats {
  readonly n: number;
  readonly firstPassRate: number;
}

export interface WorkerRecord {
  readonly characterId: string;
  readonly window: { readonly lastN: typeof WORKER_RECORD_WINDOW_LAST_N };
  readonly samples: number;
  readonly firstPassRate: number;
  readonly avgReworkRounds: number;
  readonly outOfScopeCount: number;
  readonly timeoutCount: number;
  readonly avgDurationMs: number;
  readonly byKind: Record<WorkerRecordKind, WorkerRecordKindStats>;
  readonly tier: WorkerRecordTier;
  readonly model: string | null;
  readonly updatedAt: string | null;
  readonly stale: boolean;
}

export interface ComputeWorkerRecordOptions {
  /** 聚合时刻（ms）；缺省取窗口最新 endedAt，不读取系统时钟。 */
  readonly now?: number;
}

export interface WorkerRecordTierRule {
  readonly tier: Exclude<WorkerRecordTier, 'unproven'>;
  readonly minFirstPassRate: number;
  readonly minCoveredKinds: number;
  readonly requiresIntegration: boolean;
  readonly requiresZeroOutOfScope: boolean;
}

/** 从高到低匹配；simple 允许越界是「outOfScopeCount > 0 ⇒ 最高 simple」的显式上限口径。 */
export const WORKER_RECORD_TIER_RULES: readonly WorkerRecordTierRule[] = [
  {
    tier: 'advanced',
    minFirstPassRate: 0.9,
    minCoveredKinds: 4,
    requiresIntegration: true,
    requiresZeroOutOfScope: true,
  },
  {
    tier: 'standard',
    minFirstPassRate: 0.8,
    minCoveredKinds: 3,
    requiresIntegration: false,
    requiresZeroOutOfScope: true,
  },
  {
    tier: 'simple',
    minFirstPassRate: 0.8,
    minCoveredKinds: 0,
    requiresIntegration: false,
    requiresZeroOutOfScope: false,
  },
];

/** 依据 S1 的五类明示信号做窄匹配；多义词和模糊语义不纳入，认不出统一归 other。 */
export const TASK_KIND_KEYWORDS: Readonly<Record<Exclude<WorkerRecordKind, 'other'>, readonly string[]>> = {
  integration: ['integration', 'integrate', 'e2e', '集成', '联调', '端到端'],
  bugfix: ['bugfix', 'bug', 'fix', '修复', '缺陷'],
  tests: ['tests', 'test', 'testing', '测试', '单测', '用例'],
  docs: ['docs', 'documentation', 'readme', '文档'],
  ui: ['ui', 'ux', 'hud', '界面', '样式', '视觉', '像素', '美术'],
};

function containsKeyword(text: string, keyword: string): boolean {
  if (!/^[a-z0-9]+$/i.test(keyword)) return text.includes(keyword);
  return new RegExp(`(?:^|[^a-z0-9])${keyword}(?:$|[^a-z0-9])`, 'i').test(text);
}

export function classifyTaskKind(title: string, labels: readonly string[] = []): WorkerRecordKind {
  const entries = Object.entries(TASK_KIND_KEYWORDS) as readonly [
    Exclude<WorkerRecordKind, 'other'>,
    readonly string[],
  ][];
  for (const text of [...labels, title]) {
    for (const [kind, keywords] of entries) {
      if (keywords.some((keyword) => containsKeyword(text, keyword))) return kind;
    }
  }
  return 'other';
}

function emptyKindStats(): Record<WorkerRecordKind, { n: number; firstPassRate: number }> {
  return {
    bugfix: { n: 0, firstPassRate: 0 },
    tests: { n: 0, firstPassRate: 0 },
    docs: { n: 0, firstPassRate: 0 },
    ui: { n: 0, firstPassRate: 0 },
    integration: { n: 0, firstPassRate: 0 },
    other: { n: 0, firstPassRate: 0 },
  };
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function selectTier(
  firstPassRate: number,
  outOfScopeCount: number,
  byKind: Readonly<Record<WorkerRecordKind, WorkerRecordKindStats>>,
): WorkerRecordTier {
  const coveredKinds = WORKER_RECORD_KINDS.filter((kind) => byKind[kind].n > 0).length;
  return WORKER_RECORD_TIER_RULES.find((rule) =>
    firstPassRate >= rule.minFirstPassRate &&
    coveredKinds >= rule.minCoveredKinds &&
    (!rule.requiresIntegration || byKind.integration.n > 0) &&
    (!rule.requiresZeroOutOfScope || outOfScopeCount === 0)
  )?.tier ?? 'unproven';
}

export function computeWorkerRecord(
  characterId: string,
  samples: readonly WorkerRecordSample[],
  options: ComputeWorkerRecordOptions = {},
): WorkerRecord {
  const recent = [...samples].sort((left, right) =>
    Date.parse(right.endedAt) - Date.parse(left.endedAt) || right.taskId.localeCompare(left.taskId)
  ).slice(0, WORKER_RECORD_WINDOW_LAST_N);
  const byKind = emptyKindStats();
  let firstPassCount = 0;
  let reworkRounds = 0;
  let outOfScopeCount = 0;
  let timeoutCount = 0;
  let durationMs = 0;

  for (const sample of recent) {
    if (sample.firstAttemptPassed) firstPassCount += 1;
    if (sample.outOfScope) outOfScopeCount += 1;
    if (sample.timedOut) timeoutCount += 1;
    reworkRounds += sample.reworkRounds;
    durationMs += sample.durationMs;
    byKind[sample.kind].n += 1;
  }
  for (const kind of WORKER_RECORD_KINDS) {
    const passed = recent.filter((sample) => sample.kind === kind && sample.firstAttemptPassed).length;
    byKind[kind].firstPassRate = ratio(passed, byKind[kind].n);
  }

  const firstPassRate = ratio(firstPassCount, recent.length);
  return {
    characterId,
    window: { lastN: WORKER_RECORD_WINDOW_LAST_N },
    samples: recent.length,
    firstPassRate,
    avgReworkRounds: ratio(reworkRounds, recent.length),
    outOfScopeCount,
    timeoutCount,
    avgDurationMs: ratio(durationMs, recent.length),
    byKind,
    tier: recent.length < WORKER_RECORD_MIN_SAMPLES
      ? 'unproven'
      : selectTier(firstPassRate, outOfScopeCount, byKind),
    model: recent[0]?.model ?? null,
    updatedAt: options.now === undefined
      ? recent[0]?.endedAt ?? null
      : new Date(options.now).toISOString(),
    stale: recent.length === 0,
  };
}

export interface MissionTokenHistorySample {
  readonly missionId: string;
  readonly title: string;
  readonly labels?: readonly string[];
  readonly totalTokens: number;
  readonly endedAt: number;
}

export interface MissionTokenHistoryPort {
  readonly readMissionTokenHistory?: () =>
    | readonly MissionTokenHistorySample[]
    | Promise<readonly MissionTokenHistorySample[]>;
}

export function missionTokenTier(tokens: number | null): MissionTokenEstimateTier {
  if (tokens === null) return 'unknown';
  if (tokens <= 50_000) return 'small';
  if (tokens <= 100_000) return 'medium';
  if (tokens <= 200_000) return 'large';
  return 'xlarge';
}

function median(values: readonly number[]): number {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 1
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

export function unknownMissionTokenEstimate(title: string, reason: string): MissionTokenEstimate {
  return {
    tier: 'unknown',
    kind: classifyTaskKind(title),
    sampleCount: 0,
    medianTokens: null,
    sourceMissionIds: [],
    reason,
  };
}

export function estimateMissionTokens(
  title: string,
  history: readonly MissionTokenHistorySample[],
): MissionTokenEstimate {
  const kind = classifyTaskKind(title);
  const samples = history
    .filter((sample) => classifyTaskKind(sample.title, sample.labels) === kind)
    .filter((sample) => Number.isFinite(sample.totalTokens) && sample.totalTokens >= 0)
    .sort((left, right) => right.endedAt - left.endedAt || right.missionId.localeCompare(left.missionId))
    .slice(0, WORKER_RECORD_WINDOW_LAST_N);
  if (samples.length === 0) return unknownMissionTokenEstimate(title, 'no-same-kind-token-history');
  const medianTokens = median(samples.map((sample) => sample.totalTokens));
  return {
    tier: missionTokenTier(medianTokens),
    kind,
    sampleCount: samples.length,
    medianTokens,
    sourceMissionIds: samples.map((sample) => sample.missionId),
    reason: null,
  };
}

export interface MissionTokenHistoryTask {
  readonly taskId: string;
  readonly missionId?: string | null;
  readonly endedAt?: number | null;
  readonly labels?: readonly string[];
}

export function associateMissionTokenHistory(input: {
  readonly missions: readonly { readonly id: string; readonly title: string }[];
  readonly tasks: readonly MissionTokenHistoryTask[];
  readonly usage: readonly UsageEvent[];
}): MissionTokenHistorySample[] {
  const usageByTask = new Map<string, number>();
  for (const event of input.usage) {
    usageByTask.set(
      event.taskId,
      (usageByTask.get(event.taskId) ?? 0)
        + event.inputTokens + (event.cachedTokens ?? 0) + event.outputTokens,
    );
  }
  const missionById = new Map(input.missions.map((mission) => [mission.id, mission]));
  const byMission = new Map<string, {
    title: string;
    labels: readonly string[];
    totalTokens: number;
    endedAt: number;
  }>();
  for (const task of input.tasks) {
    if (!task.missionId || !missionById.has(task.missionId)) continue;
    const totalTokens = usageByTask.get(task.taskId);
    if (totalTokens === undefined) continue;
    const mission = missionById.get(task.missionId)!;
    const current = byMission.get(task.missionId);
    byMission.set(task.missionId, {
      title: mission.title,
      labels: [...(current?.labels ?? []), ...(task.labels ?? [])],
      totalTokens: (current?.totalTokens ?? 0) + totalTokens,
      endedAt: Math.max(current?.endedAt ?? 0, task.endedAt ?? 0),
    });
  }
  return [...byMission.entries()].map(([missionId, sample]) => ({ missionId, ...sample }));
}
