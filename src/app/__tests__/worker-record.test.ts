import {
  classifyTaskKind,
  computeWorkerRecord,
  WORKER_RECORD_WINDOW_LAST_N,
  type WorkerRecordKind,
  type WorkerRecordSample,
} from '../services/worker-record';

const BASE_ENDED_AT = Date.parse('2026-12-13T12:00:00.000Z');
const EMPTY_BY_KIND = {
  bugfix: { n: 0, firstPassRate: 0 },
  tests: { n: 0, firstPassRate: 0 },
  docs: { n: 0, firstPassRate: 0 },
  ui: { n: 0, firstPassRate: 0 },
  integration: { n: 0, firstPassRate: 0 },
  other: { n: 0, firstPassRate: 0 },
};

function sample(index: number, patch: Partial<WorkerRecordSample> = {}): WorkerRecordSample {
  return {
    taskId: `task_${index}`,
    status: 'completed',
    failureCode: null,
    firstAttemptPassed: true,
    reworkRounds: 0,
    outOfScope: false,
    timedOut: false,
    durationMs: 1_000,
    kind: 'bugfix',
    model: 'kimi',
    endedAt: new Date(BASE_ENDED_AT + index * 60_000).toISOString(),
    ...patch,
  };
}

function samplesForKinds(
  kinds: readonly WorkerRecordKind[],
  count: number,
  failedIndexes: readonly number[] = [],
): WorkerRecordSample[] {
  return Array.from({ length: count }, (_, index) => sample(index, {
    kind: kinds[index % kinds.length],
    firstAttemptPassed: !failedIndexes.includes(index),
  }));
}

describe('classifyTaskKind', () => {
  it.each([
    { title: '修复断线重连缺陷', labels: [], expected: 'bugfix' },
    { title: 'Add regression tests for retries', labels: [], expected: 'tests' },
    { title: '更新 README 与文档', labels: [], expected: 'docs' },
    { title: '调整 HUD 视觉样式', labels: [], expected: 'ui' },
    { title: '接通 integration pipeline', labels: [], expected: 'integration' },
    { title: '调整派单阈值', labels: [], expected: 'other' },
    { title: '调整派单阈值', labels: ['ui'], expected: 'ui' },
  ])('$title / $labels ⇒ $expected', ({ title, labels, expected }) => {
    expect(classifyTaskKind(title, labels)).toBe(expected);
  });

  it('英文关键词只按完整词匹配，不把 prefix 猜成 fix', () => {
    expect(classifyTaskKind('prefix configuration')).toBe('other');
  });
});

describe('computeWorkerRecord', () => {
  it('无样本 ⇒ unproven / stale / 所有率与均值均为 0', () => {
    expect(computeWorkerRecord('huilan', [])).toEqual({
      characterId: 'huilan',
      window: { lastN: 20 },
      samples: 0,
      firstPassRate: 0,
      avgReworkRounds: 0,
      outOfScopeCount: 0,
      timeoutCount: 0,
      avgDurationMs: 0,
      byKind: EMPTY_BY_KIND,
      tier: 'unproven',
      model: null,
      updatedAt: null,
      stale: true,
    });
  });

  it('5 单全一次过零越界、覆盖 1 类 ⇒ simple，并聚合持续时间', () => {
    const samples = Array.from({ length: 5 }, (_, index) => sample(index, {
      durationMs: (index + 1) * 100,
    }));

    const record = computeWorkerRecord('huilan', samples);

    expect(record).toMatchObject({
      samples: 5,
      firstPassRate: 1,
      avgReworkRounds: 0,
      outOfScopeCount: 0,
      timeoutCount: 0,
      avgDurationMs: 300,
      tier: 'simple',
      model: 'kimi',
      updatedAt: samples[4].endedAt,
      stale: false,
    });
    expect(record.byKind).toEqual({
      ...EMPTY_BY_KIND,
      bugfix: { n: 5, firstPassRate: 1 },
    });
  });

  it('firstPassRate 恰好 0.8 且覆盖 3 类 ⇒ standard，并聚合返修、超时和分类率', () => {
    const samples = samplesForKinds(['bugfix', 'tests', 'docs'], 5, [0]);
    samples[0] = sample(0, {
      kind: 'bugfix',
      status: 'failed',
      failureCode: 'verification_failed',
      firstAttemptPassed: false,
      reworkRounds: 3,
      timedOut: true,
      durationMs: 2_000,
    });

    const record = computeWorkerRecord('huilan', samples);

    expect(record).toMatchObject({
      firstPassRate: 0.8,
      avgReworkRounds: 0.6,
      timeoutCount: 1,
      avgDurationMs: 1_200,
      tier: 'standard',
    });
    expect(record.byKind).toEqual({
      ...EMPTY_BY_KIND,
      bugfix: { n: 2, firstPassRate: 0.5 },
      tests: { n: 2, firstPassRate: 1 },
      docs: { n: 1, firstPassRate: 1 },
    });
  });

  it('firstPassRate 恰好 0.9、覆盖 4 类且含 integration ⇒ advanced', () => {
    const samples = samplesForKinds(['integration', 'bugfix', 'tests', 'docs'], 10, [3]);

    const record = computeWorkerRecord('huilan', samples);

    expect(record.firstPassRate).toBe(0.9);
    expect(record.tier).toBe('advanced');
    expect(record.byKind).toEqual({
      ...EMPTY_BY_KIND,
      integration: { n: 3, firstPassRate: 1 },
      bugfix: { n: 3, firstPassRate: 1 },
      tests: { n: 2, firstPassRate: 1 },
      docs: { n: 2, firstPassRate: 0.5 },
    });
  });

  it('覆盖 4 类但不含 integration ⇒ 只到 standard', () => {
    const samples = samplesForKinds(['bugfix', 'tests', 'docs', 'ui'], 8);

    expect(computeWorkerRecord('huilan', samples).tier).toBe('standard');
  });

  it.each([
    { name: 'advanced 候选', kinds: ['integration', 'bugfix', 'tests', 'docs'], count: 10 },
    { name: 'standard 候选', kinds: ['bugfix', 'tests', 'docs'], count: 5 },
  ] as const)('有越界 ⇒ $name 最高压到 simple', ({ kinds, count }) => {
    const samples = samplesForKinds(kinds, count);
    samples[0] = { ...samples[0], outOfScope: true };

    const record = computeWorkerRecord('huilan', samples);

    expect(record.outOfScopeCount).toBe(1);
    expect(record.firstPassRate).toBe(1);
    expect(record.tier).toBe('simple');
  });

  it.each([
    { count: 4, passed: 4, expected: 'unproven' },
    { count: 5, passed: 4, expected: 'simple' },
    { count: 5, passed: 3, expected: 'unproven' },
  ])('$count 单中 $passed 单一次过、仅覆盖 1 类 ⇒ $expected', ({ count, passed, expected }) => {
    const failed = Array.from({ length: count - passed }, (_, index) => index);
    const samples = samplesForKinds(['bugfix'], count, failed);

    expect(computeWorkerRecord('huilan', samples).tier).toBe(expected);
  });

  it('25 单只按 endedAt 聚合最近 20 单，且不修改输入顺序', () => {
    const old = Array.from({ length: 5 }, (_, index) => sample(index, {
      taskId: `old_${index}`,
      endedAt: new Date(BASE_ENDED_AT - (index + 1) * 86_400_000).toISOString(),
      firstAttemptPassed: false,
      reworkRounds: 9,
      outOfScope: true,
      timedOut: true,
      durationMs: 99_999,
      kind: 'other',
      model: 'old-model',
    }));
    const recent = Array.from({ length: 20 }, (_, index) => sample(index + 10, {
      taskId: `recent_${index}`,
      durationMs: 200,
      model: 'new-model',
    }));
    const input = [...old, ...recent];
    const originalOrder = input.map((item) => item.taskId);

    const record = computeWorkerRecord('huilan', input);

    expect(record).toMatchObject({
      window: { lastN: WORKER_RECORD_WINDOW_LAST_N },
      samples: 20,
      firstPassRate: 1,
      avgReworkRounds: 0,
      outOfScopeCount: 0,
      timeoutCount: 0,
      avgDurationMs: 200,
      tier: 'simple',
      model: 'new-model',
      updatedAt: recent[19].endedAt,
    });
    expect(record.byKind).toEqual({
      ...EMPTY_BY_KIND,
      bugfix: { n: 20, firstPassRate: 1 },
    });
    expect(input.map((item) => item.taskId)).toEqual(originalOrder);
  });

  it('显式 now 只决定 updatedAt，不改变空样本预置 stale', () => {
    const record = computeWorkerRecord('huilan', [], { now: BASE_ENDED_AT });

    expect(record.updatedAt).toBe('2026-12-13T12:00:00.000Z');
    expect(record.stale).toBe(true);
  });
});
