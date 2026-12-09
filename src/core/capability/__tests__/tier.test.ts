/**
 * 文件职责：能力档判定（core/capability/tier）的单测 —— DESIGN.md §4.1 判档表的四条规则各一例、
 *   边界（≥ 与 <）、阈值可改、后验档案连败降档。
 * 输入：先验评测 / 后验档案 / 阈值（纯数据）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 打桩 —— 被测对象是纯函数，直接调；
 *   2. 把阈值写死进断言 —— 缺省阈值从 DEFAULT_TIER_THRESHOLDS 取，另有一例证明阈值是入参。
 */

import {
  DEFAULT_TIER_THRESHOLDS,
  applyTrackRecord,
  deriveTier,
  tierCovers,
  type TierThresholds,
} from '../tier';
import type { PriorEvidence, TaskOutcome, TrackRecord } from '../types';

const { hardMin, outOfScopeMax, mediumMin, simpleMin, failStreak, windowSize } = DEFAULT_TIER_THRESHOLDS;

/** 一份先验评测（只填四项比率；bench / at 不参与判档）。 */
function prior(hard: number, medium: number, simple: number, outOfScope: number): PriorEvidence {
  return { firstPass: { simple, medium, hard }, outOfScope };
}

/** 后验档案：按给定结果排好（旧 → 新）；难度档取参数，at 依次递增。 */
function record(results: readonly boolean[], difficulty: TaskOutcome['difficulty']): TrackRecord {
  return {
    outcomes: results.map((passed, index) => ({ difficulty, passed, at: 1_000 + index })),
  };
}

describe('缺省阈值（DESIGN.md §4.1 的表）', () => {
  it('hardMin 0.6 / outOfScopeMax 0.05 / mediumMin 0.7 / simpleMin 0.8 / failStreak 2 / N 20', () => {
    expect(DEFAULT_TIER_THRESHOLDS).toEqual({
      hardMin: 0.6,
      outOfScopeMax: 0.05,
      mediumMin: 0.7,
      simpleMin: 0.8,
      failStreak: 2,
      windowSize: 20,
    });
  });
});

describe('deriveTier：判档表的四条规则', () => {
  it('规则一（难）：难任务首过率 ≥ 60% 且越界率 < 5% ⇒ hard', () => {
    expect(deriveTier(prior(0.61, 0.5, 0.5, 0.049))).toBe('hard');
    // 下界取得到等号：恰好 60%。
    expect(deriveTier(prior(hardMin, 0.5, 0.5, 0.01))).toBe('hard');
  });

  it('规则二（中等）：中任务首过率 ≥ 70% 且难任务 < 60% ⇒ medium', () => {
    expect(deriveTier(prior(0.59, 0.71, 0.5, 0))).toBe('medium');
    expect(deriveTier(prior(0.59, mediumMin, 0.5, 0))).toBe('medium');
  });

  it('规则三（简单）：简单任务首过率 ≥ 80% 且中任务 < 70% ⇒ simple', () => {
    expect(deriveTier(prior(0.3, 0.69, 0.81, 0))).toBe('simple');
    expect(deriveTier(prior(0.3, 0.69, simpleMin, 0))).toBe('simple');
  });

  it('规则四（未知）：以上三条都不满足 ⇒ unknown', () => {
    expect(deriveTier(prior(0.3, 0.69, 0.79, 0))).toBe('unknown');
    expect(deriveTier(prior(0.1, 0.2, 0.3, 0))).toBe('unknown');
  });

  it('三档都过线时取最高的「难」（先判难档）', () => {
    expect(deriveTier(prior(0.9, 0.9, 0.9, 0))).toBe('hard');
  });

  it('边界是 ≥ 与 <，不是笔误', () => {
    // 难任务 59.9%：难档差一点；中任务过线且难 < 60% ⇒ 中等。
    expect(deriveTier(prior(0.599, 0.9, 0.9, 0))).toBe('medium');
    // 越界率恰好 5%：难档不成立；按表，中等档要求「难任务 < 60%」也不成立，简单档要求「中任务 < 70%」
    // 也不成立 ⇒ unknown（越界率高的模型不折算成中等 —— 表里就是这么写的）。
    expect(deriveTier(prior(0.9, 0.9, 0.9, outOfScopeMax))).toBe('unknown');
    expect(deriveTier(prior(0.9, 0.9, 0.9, 0.5))).toBe('unknown');
  });

  it('没评测过 ⇒ unknown，不猜（prior 缺席 / 比率不是合法数字）', () => {
    expect(deriveTier(undefined)).toBe('unknown');
    expect(deriveTier(null)).toBe('unknown');
    expect(deriveTier(prior(Number.NaN, 0.9, 0.9, 0))).toBe('unknown');
    expect(deriveTier(prior(1.2, 0.9, 0.9, 0))).toBe('unknown');
    expect(deriveTier(prior(0.9, 0.9, 0.9, -0.1))).toBe('unknown');
    expect(deriveTier({} as unknown as PriorEvidence)).toBe('unknown');
  });

  it('阈值是入参：换一套阈值，同一份评测可以判出不同的档', () => {
    const evidence = prior(0.5, 0.5, 0.5, 0);
    expect(deriveTier(evidence)).toBe('unknown');
    const lenient: TierThresholds = { ...DEFAULT_TIER_THRESHOLDS, hardMin: 0.5, mediumMin: 0.4, simpleMin: 0.3 };
    expect(deriveTier(evidence, lenient)).toBe('hard');
  });
});

describe('tierCovers：档位够不够得着难度', () => {
  it('简单任务谁都能领；中等要 medium 或 hard；难只要 hard', () => {
    expect(tierCovers('unknown', 'simple')).toBe(true);
    expect(tierCovers('simple', 'simple')).toBe(true);
    expect(tierCovers('medium', 'simple')).toBe(true);
    expect(tierCovers('hard', 'simple')).toBe(true);

    expect(tierCovers('unknown', 'medium')).toBe(false);
    expect(tierCovers('simple', 'medium')).toBe(false);
    expect(tierCovers('medium', 'medium')).toBe(true);
    expect(tierCovers('hard', 'medium')).toBe(true);

    expect(tierCovers('unknown', 'hard')).toBe(false);
    expect(tierCovers('simple', 'hard')).toBe(false);
    expect(tierCovers('medium', 'hard')).toBe(false);
    expect(tierCovers('hard', 'hard')).toBe(true);
  });
});

describe('applyTrackRecord：最近 N 单同一档连败 ⇒ 降一档', () => {
  it('连着两单中等没过 ⇒ 难档降到中等', () => {
    expect(applyTrackRecord('hard', record([true, false, false], 'medium'))).toBe('medium');
  });

  it('中等档连败 ⇒ 降到简单', () => {
    expect(applyTrackRecord('medium', record([false, true, false, false], 'medium'))).toBe('simple');
  });

  it('连败发生在别的难度档也算（同一档连败，不必等于 worker 当前的档）', () => {
    expect(applyTrackRecord('hard', record([false, false], 'simple'))).toBe('medium');
    expect(applyTrackRecord('hard', record([false, false], 'hard'))).toBe('medium');
  });

  it('只败一单、或连败被一单通过的打断 ⇒ 不降', () => {
    expect(applyTrackRecord('hard', record([false], 'medium'))).toBe('hard');
    expect(applyTrackRecord('hard', record([false, false, true], 'medium'))).toBe('hard');
    expect(applyTrackRecord('hard', record([true, true], 'medium'))).toBe('hard');
  });

  it('不同难度档交替失败不算同一档连败', () => {
    const mixed: TrackRecord = {
      outcomes: [
        { difficulty: 'medium', passed: true, at: 1 },
        { difficulty: 'simple', passed: false, at: 2 },
        { difficulty: 'medium', passed: false, at: 3 },
      ],
    };
    expect(applyTrackRecord('hard', mixed)).toBe('hard');
  });

  it('只看最近 N 单：窗口之外的旧结果不参与', () => {
    const narrow: TierThresholds = { ...DEFAULT_TIER_THRESHOLDS, windowSize: 2 };
    // 最近两单是「通过、失败」⇒ 连败 0。
    expect(applyTrackRecord('hard', record([false, false, true, false], 'medium'), narrow)).toBe('hard');
    // 最近两单是「失败、失败」⇒ 降档（更早的那单通过的不影响）。
    expect(applyTrackRecord('hard', record([true, false, false], 'medium'), narrow)).toBe('medium');
  });

  it('缺省 N 是 20：只有最近 20 单参与', () => {
    expect(windowSize).toBe(20);
    // 22 单：最早两单通过，最近 20 单全败 ⇒ 连败 20 ⇒ 降档。
    const longStreak = record([true, true, ...Array.from({ length: 20 }, () => false)], 'medium');
    expect(longStreak.outcomes).toHaveLength(22);
    expect(applyTrackRecord('hard', longStreak)).toBe('medium');
    // 21 单：最早一单失败，中间 19 单通过，最新一单失败 ⇒ 窗口里连败只有 1（最早那单在窗口外）⇒ 不降。
    const outsideWindow = record([false, ...Array.from({ length: 19 }, () => true), false], 'medium');
    expect(outsideWindow.outcomes).toHaveLength(21);
    expect(applyTrackRecord('hard', outsideWindow)).toBe('hard');
  });

  it('failStreak 是入参：调成 3，两单连败就不够', () => {
    const strict: TierThresholds = { ...DEFAULT_TIER_THRESHOLDS, failStreak: 3 };
    expect(applyTrackRecord('hard', record([false, false], 'medium'), strict)).toBe('hard');
    expect(applyTrackRecord('hard', record([false, false, false], 'medium'), strict)).toBe('medium');
  });

  it(`缺省 failStreak 是 ${failStreak}：恰好两单连败即降`, () => {
    expect(failStreak).toBe(2);
    expect(applyTrackRecord('hard', record([false, false], 'medium'))).toBe('medium');
  });

  it('简单档已是底，不再降；unknown 也不动', () => {
    expect(applyTrackRecord('simple', record([false, false, false], 'simple'))).toBe('simple');
    expect(applyTrackRecord('unknown', record([false, false], 'simple'))).toBe('unknown');
  });

  it('档案缺席 / 空 / 窗口为 0 ⇒ 原档不动', () => {
    expect(applyTrackRecord('hard', undefined)).toBe('hard');
    expect(applyTrackRecord('hard', null)).toBe('hard');
    expect(applyTrackRecord('hard', { outcomes: [] })).toBe('hard');
    expect(
      applyTrackRecord('hard', record([false, false], 'medium'), { ...DEFAULT_TIER_THRESHOLDS, windowSize: 0 })
    ).toBe('hard');
  });
});
