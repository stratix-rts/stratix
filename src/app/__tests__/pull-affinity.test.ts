/**
 * 回归测试：人设倾向排序（app 层接线）—— task_1797240350850_1。
 *
 * 覆盖验收项：**人设倾向影响排序但不构成硬门槛** ——
 *   工程型人设面对创意单照样能领（排在后面），一条候选都不删；
 *   优先级仍是第一排序键（倾向不改优先级语义）。
 */

import {
  missionPriorityRank,
  rankPullCandidatesByAffinity,
  resolveWorkerAffinityProfile,
} from '../services/pull-affinity';

interface Candidate {
  readonly id: string;
  readonly createdAt: number;
  readonly priority: string;
  readonly labels: { readonly kind: string };
}

const candidate = (id: string, kind: string, priority = 'P2', createdAt = 1): Candidate => ({
  id,
  createdAt,
  priority,
  labels: { kind },
});

describe('人设倾向排序（task_1797240350850_1）', () => {
  const engineeringProfile = resolveWorkerAffinityProfile(
    [
      {
        id: 'char_engineer',
        name: '疾锋',
        persona: '我是后端工程师：写 TypeScript 接口、重构性能、跑单测与回归。',
      },
    ],
    'char_engineer',
  );

  it('认领者的人设画像按名册取（拿不到 ⇒ 零倾向）', () => {
    expect(engineeringProfile.personaText).toContain('后端工程师');
    const unknown = resolveWorkerAffinityProfile(
      [{ id: 'char_engineer', name: '疾锋', persona: '后端工程师' }],
      'worker_unknown',
    );
    expect(unknown.personaText).toBe('');
  });

  it('倾向影响次序，但不构成硬门槛（创意单仍在候选里）', () => {
    const dev = candidate('task_dev', 'kind:dev');
    const creative = candidate('task_creative', 'kind:creative');
    const ranked = rankPullCandidatesByAffinity([creative, dev], engineeringProfile);

    // 工程型人设 ⇒ 开发单排前面。
    expect(ranked[0]?.id).toBe('task_dev');
    // 但创意单**没有被排除** —— 工程型也能领创意单，只是靠后。
    expect(ranked.map((item) => item.id)).toContain('task_creative');
    expect(ranked).toHaveLength(2);
  });

  it('优先级仍是第一排序键（倾向不改优先级语义）', () => {
    const creativeP0 = candidate('task_creative_p0', 'kind:creative', 'P0');
    const devP1 = candidate('task_dev_p1', 'kind:dev', 'P1');
    const ranked = rankPullCandidatesByAffinity([devP1, creativeP0], engineeringProfile);

    expect(ranked[0]?.id).toBe('task_creative_p0');
    expect(missionPriorityRank('P0')).toBeLessThan(missionPriorityRank('P1'));
  });

  it('画像为空 ⇒ 次序逐字不变（不猜人设）', () => {
    const empty = resolveWorkerAffinityProfile([], 'worker_x');
    const first = candidate('task_a', 'kind:dev');
    const second = candidate('task_b', 'kind:creative');
    const ranked = rankPullCandidatesByAffinity([first, second], empty);

    expect(ranked.map((item) => item.id)).toEqual(['task_a', 'task_b']);
  });
});
