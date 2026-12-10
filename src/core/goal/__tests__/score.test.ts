/**
 * 单测：goal 爬山的分数汇总（core/goal/score.ts，SAC E15）—— 纯函数，零 IO。
 * 覆盖 computeGoalScore 全分支：
 *   - 门禁红（passed !== true）= 0 基座，吞掉一切评审加分（SPEC：一条红直接不采纳改写）；
 *   - 门禁证据缺失（null / undefined）按红算（fail-closed）；
 *   - 门禁绿 + 无评审结论 = 60 基座（缺评审不算 approve）；
 *   - 门禁绿 + approve = 100（满分 = 收敛判据的唯一来源）；
 *   - 门禁绿 + request_changes：blocker -25 / major -12 / minor -3 逐条计负，下限 0；
 *   - goalFindingPenalty 三档词表与未知档（类型外输入按 0 兜底不了 —— 词表外 severity 在
 *     goalFindingPenalty 里没有分支，靠 C08 schema 在上游挡住；这里只钉三档合法值）。
 */

import { computeGoalScore, goalFindingPenalty } from '../score';

describe('computeGoalScore', () => {
  it('门禁红 = 0 基座：无论评审 approve 还是 request_changes，一分不给', () => {
    const red = { passed: false };
    expect(computeGoalScore(red, { decision: 'approve', findings: [] })).toBe(0);
    expect(
      computeGoalScore(red, {
        decision: 'request_changes',
        findings: [{ severity: 'minor', note: '小问题' }],
      }),
    ).toBe(0);
  });

  it('门禁证据缺失（null / undefined / 形状不对）按红算 —— fail-closed', () => {
    expect(computeGoalScore(null)).toBe(0);
    expect(computeGoalScore(undefined)).toBe(0);
    expect(computeGoalScore({} as unknown as { passed: boolean })).toBe(0);
    expect(computeGoalScore({ passed: 'yes' as unknown as boolean })).toBe(0);
    expect(computeGoalScore({ passed: 1 as unknown as boolean })).toBe(0);
  });

  it('门禁绿 + 无评审结论 = 60 基座（缺评审既不加分也不计负）', () => {
    expect(computeGoalScore({ passed: true })).toBe(60);
    expect(computeGoalScore({ passed: true }, null)).toBe(60);
    expect(computeGoalScore({ passed: true }, undefined)).toBe(60);
  });

  it('门禁绿 + approve = 100 满分（收敛判据的唯一来源）', () => {
    expect(computeGoalScore({ passed: true }, { decision: 'approve', findings: [] })).toBe(100);
  });

  it('门禁绿 + request_changes：逐条按 blocker -25 / major -12 / minor -3 计负', () => {
    expect(
      computeGoalScore({ passed: true }, {
        decision: 'request_changes',
        findings: [{ severity: 'blocker', note: '硬伤' }],
      }),
    ).toBe(35);
    expect(
      computeGoalScore({ passed: true }, {
        decision: 'request_changes',
        findings: [
          { severity: 'major', note: 'a' },
          { severity: 'major', note: 'b' },
          { severity: 'minor', note: 'c' },
        ],
      }),
    ).toBe(33);
    expect(
      computeGoalScore({ passed: true }, {
        decision: 'request_changes',
        findings: [],
      }),
    ).toBe(60);
    expect(
      computeGoalScore({ passed: true }, {
        decision: 'request_changes',
      } as unknown as { decision: 'request_changes'; findings: [] }),
    ).toBe(60);
  });

  it('计负下限 0：3 条 blocker（-75）压过 60 基座后不出现负分', () => {
    expect(
      computeGoalScore({ passed: true }, {
        decision: 'request_changes',
        findings: [
          { severity: 'blocker', note: 'a' },
          { severity: 'blocker', note: 'b' },
          { severity: 'blocker', note: 'c' },
        ],
      }),
    ).toBe(0);
  });

  it('整份 GateRunSummary 也能当门禁结果用（只要 passed 字段）', () => {
    const summary = {
      gates: [],
      passed: true,
      score: 41,
    } as unknown as Parameters<typeof computeGoalScore>[0];
    expect(computeGoalScore(summary, { decision: 'approve', findings: [] })).toBe(100);
  });
});

describe('goalFindingPenalty', () => {
  it('三档词表各计各的负分', () => {
    expect(goalFindingPenalty({ severity: 'blocker' })).toBe(25);
    expect(goalFindingPenalty({ severity: 'major' })).toBe(12);
    expect(goalFindingPenalty({ severity: 'minor' })).toBe(3);
  });
});
