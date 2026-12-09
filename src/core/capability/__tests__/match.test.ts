/**
 * 文件职责：任务与 worker 的硬条件匹配（core/capability/match）的单测 —— 档位够不够的真值表、
 *   unknown 档必须过评审、模态缺口。
 * 输入：纯数据（能力档、模态声明、任务族 / 难度 / 需要的模态）。
 * 输出：jest 断言。
 * 禁止事项：打桩 —— 被测对象是纯函数，直接调。
 */

import { canTakeDifficulty, modalityGap } from '../match';
import { COMPETENCE_TIERS, TASK_DIFFICULTIES, unknownCompetence, type CompetenceTier } from '../types';

/** 只在某个任务族上设档，其余族保持 unknown。 */
function withTier(family: 'code', tier: CompetenceTier): { competence: ReturnType<typeof unknownCompetence> } {
  return { competence: { ...unknownCompetence(), [family]: tier } };
}

describe('canTakeDifficulty：档位够不够', () => {
  it.each(COMPETENCE_TIERS)('简单任务：档位是 %s 也能领', (tier) => {
    expect(canTakeDifficulty(withTier('code', tier), 'code', 'simple').ok).toBe(true);
  });

  it.each([
    ['unknown', false],
    ['simple', false],
    ['medium', true],
    ['hard', true],
  ] as const)('中等任务：档位是 %s ⇒ %s', (tier, expected) => {
    expect(canTakeDifficulty(withTier('code', tier), 'code', 'medium').ok).toBe(expected);
  });

  it.each([
    ['unknown', false],
    ['simple', false],
    ['medium', false],
    ['hard', true],
  ] as const)('难任务：档位是 %s ⇒ %s', (tier, expected) => {
    expect(canTakeDifficulty(withTier('code', tier), 'code', 'hard').ok).toBe(expected);
  });

  it('unknown 档领简单任务：够得着，但 requireReview=true（必须过评审）', () => {
    expect(canTakeDifficulty(withTier('code', 'unknown'), 'code', 'simple')).toEqual({
      ok: true,
      tier: 'unknown',
      requireReview: true,
    });
  });

  it('已知档不用因 unknown 而强制评审（requireReview=false）', () => {
    for (const tier of ['simple', 'medium', 'hard'] as const) {
      for (const difficulty of TASK_DIFFICULTIES) {
        expect(canTakeDifficulty(withTier('code', tier), 'code', difficulty).requireReview).toBe(false);
      }
    }
  });

  it('档位按任务族分开记：code 是 hard，不代表 docs 也行', () => {
    const record = withTier('code', 'hard');
    expect(canTakeDifficulty(record, 'code', 'hard').ok).toBe(true);
    expect(canTakeDifficulty(record, 'docs', 'hard')).toEqual({ ok: false, tier: 'unknown', requireReview: true });
    expect(canTakeDifficulty(record, 'docs', 'simple')).toEqual({ ok: true, tier: 'unknown', requireReview: true });
  });

  it('回执回显 worker 在这个族上的档位', () => {
    expect(canTakeDifficulty(withTier('code', 'medium'), 'code', 'medium').tier).toBe('medium');
    expect(canTakeDifficulty(withTier('code', 'medium'), 'code', 'hard')).toEqual({
      ok: false,
      tier: 'medium',
      requireReview: false,
    });
  });
});

describe('modalityGap：任务需要、worker 不具备的模态', () => {
  const record = {
    modalities: {
      vision: { native: true },
      image_gen: { native: false, viaTool: 'image_generate', granted: true },
      browser: { native: false, viaTool: 'browser_use', granted: false },
    },
  };

  it('都具备 ⇒ 空缺口', () => {
    expect(modalityGap(record, ['vision', 'image_gen'])).toEqual([]);
    expect(modalityGap(record, [])).toEqual([]);
  });

  it('不具备的列出来（没声明的、声明了但没授权的）；保持顺序、去重', () => {
    expect(modalityGap(record, ['video_gen', 'vision', 'browser', 'video_gen'])).toEqual([
      'video_gen',
      'browser',
    ]);
  });
});
