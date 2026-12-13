import {
  associateMissionTokenHistory,
  estimateMissionTokens,
  missionTokenTier,
  unknownMissionTokenEstimate,
} from '../worker-record';

describe('mission token estimate', () => {
  it('joins usage events to missions by task id and sums every round without inventing missing usage', () => {
    expect(associateMissionTokenHistory({
      missions: [{ id: 'mission_a', title: '修复缺陷' }],
      tasks: [
        { taskId: 'task_1', missionId: 'mission_a', endedAt: 10 },
        { taskId: 'task_2', missionId: 'mission_a', endedAt: 20 },
        { taskId: 'task_without_usage', missionId: 'mission_a', endedAt: 30 },
        { taskId: 'task_orphan', missionId: 'mission_missing', endedAt: 40 },
      ],
      usage: [
        { taskId: 'task_1', round: 1, inputTokens: 100, cachedTokens: 20, outputTokens: 30, at: 1 },
        { taskId: 'task_1', round: 2, inputTokens: 50, outputTokens: 10, at: 2 },
        { taskId: 'task_2', round: 1, inputTokens: 200, outputTokens: 40, at: 3 },
        { taskId: 'task_orphan', round: 1, inputTokens: 999, outputTokens: 1, at: 4 },
      ],
    })).toEqual([{
      missionId: 'mission_a',
      title: '修复缺陷',
      labels: [],
      totalTokens: 450,
      endedAt: 20,
    }]);
  });

  it('uses the same-kind median and records its mission sources', () => {
    const estimate = estimateMissionTokens('修复编组确认缺陷', [
      { missionId: 'mission_a', title: '修复旧缺陷', totalTokens: 100_000, endedAt: 1 },
      { missionId: 'mission_b', title: 'bugfix retry gate', totalTokens: 140_000, endedAt: 3 },
      { missionId: 'mission_c', title: '修复回归', totalTokens: 120_000, endedAt: 2 },
      { missionId: 'mission_docs', title: '写文档', totalTokens: 900_000, endedAt: 4 },
    ]);

    expect(estimate).toEqual({
      tier: 'large',
      kind: 'bugfix',
      sampleCount: 3,
      medianTokens: 120_000,
      sourceMissionIds: ['mission_b', 'mission_c', 'mission_a'],
      reason: null,
    });
  });

  it('averages the middle pair for an even sample and applies token-only tiers', () => {
    const estimate = estimateMissionTokens('编写测试', [
      { missionId: 'mission_a', title: 'tests a', totalTokens: 10_000, endedAt: 1 },
      { missionId: 'mission_b', title: 'tests b', totalTokens: 60_000, endedAt: 2 },
    ]);
    expect(estimate.medianTokens).toBe(35_000);
    expect(estimate.tier).toBe('small');
    expect([
      missionTokenTier(null),
      missionTokenTier(50_000),
      missionTokenTier(100_000),
      missionTokenTier(200_000),
      missionTokenTier(200_001),
    ]).toEqual(['unknown', 'small', 'medium', 'large', 'xlarge']);
  });

  it('never invents a median without same-kind history or when the reader is unavailable', () => {
    expect(estimateMissionTokens('全新工作', []).tier).toBe('unknown');
    expect(unknownMissionTokenEstimate('全新工作', 'token-history-reader-unavailable')).toEqual({
      tier: 'unknown',
      kind: 'other',
      sampleCount: 0,
      medianTokens: null,
      sourceMissionIds: [],
      reason: 'token-history-reader-unavailable',
    });
  });
});
