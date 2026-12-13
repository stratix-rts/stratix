import {
  DEFAULT_MISSION_DUPLICATE_THRESHOLD,
  findMissionDuplicates,
} from '../src/mission-duplicate';

describe('findMissionDuplicates', () => {
  test('returns active title overlaps with explainable evidence', () => {
    const candidates = findMissionDuplicates({
      title: '建单前查重：pending 单创建提示',
      missions: [{
        id: 'mission_active',
        title: '建单查重：pending 单创建重复提示',
        phase: 'pending',
      }],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      id: 'mission_active',
      phase: 'pending',
      evidence: {
        source: 'active_mission',
        exact_title: false,
        title_terms: expect.arrayContaining(['建单', '查重', 'pending']),
        requirement_terms: [],
      },
    });
    expect(candidates[0]!.evidence.score).toBeGreaterThanOrEqual(
      DEFAULT_MISSION_DUPLICATE_THRESHOLD,
    );
  });

  test('matches an identical short title and excludes terminal world-state missions', () => {
    const candidates = findMissionDuplicates({
      title: '查重',
      missions: [
        { id: 'mission_done', title: '查重', phase: 'done' },
        { id: 'mission_cancelled', title: '查重', phase: 'cancelled' },
        { id: 'mission_running', title: '查重', phase: 'running' },
      ],
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      id: 'mission_running',
      evidence: { exact_title: true },
    });
  });

  test('supports requirement-only matches and configurable thresholds', () => {
    const input = {
      title: '改进受理体验',
      requirementText: '跨重启对账、失败必达与结果信封',
      missions: [{
        id: 'mission_requirements',
        title: '历史复核',
        phase: 'awaiting_review',
        requirementText: '补齐跨重启对账、失败必达与结果信封',
      }],
    };

    const candidates = findMissionDuplicates(input);
    expect(candidates[0]).toMatchObject({
      id: 'mission_requirements',
      evidence: {
        title_terms: [],
        requirement_terms: expect.arrayContaining(['重启', '对账', '失败', '信封']),
      },
    });
    expect(findMissionDuplicates({ ...input, threshold: 100 })).toEqual([]);
  });

  test('includes recent terminal tasks and marks their source', () => {
    const candidates = findMissionDuplicates({
      title: '跨重启对账与失败必达',
      missions: [],
      recentDelivered: [{
        id: 'task_recent',
        title: '跨重启对账与失败必达',
        phase: 'completed',
      }],
    });

    expect(candidates).toEqual([{
      id: 'task_recent',
      title: '跨重启对账与失败必达',
      phase: 'completed',
      evidence: {
        source: 'recent_terminal',
        exact_title: true,
        title_terms: expect.any(Array),
        requirement_terms: [],
        score: expect.any(Number),
      },
    }]);
  });

  test('sorts by score and caps the receipt at five candidates', () => {
    const candidates = findMissionDuplicates({
      title: '重复立项检查',
      missions: Array.from({ length: 7 }, (_, index) => ({
        id: `mission_${index}`,
        title: '重复立项检查',
        phase: 'pending',
      })),
    });

    expect(candidates).toHaveLength(5);
    expect(candidates.map((candidate) => candidate.id)).toEqual([
      'mission_0', 'mission_1', 'mission_2', 'mission_3', 'mission_4',
    ]);
  });
});
