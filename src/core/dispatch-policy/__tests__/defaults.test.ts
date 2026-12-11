/**
 * 文件职责：调度策略缺省值（core/dispatch-policy/defaults.ts）的单测 —— 空池的最小合法策略自己过得了
 *   校验、不含任何具体池名、各缺省值就是设计里写的那几个、返回的是冻结快照且每次各得一份；
 *   档位下限缺省表由 A0 的 tierCovers 生成（wave-a 评审收修 A2-6：档位判定只有一份实现）。
 * 输入：纯函数（零 IO / 零时钟）。
 * 输出：jest 断言。
 * 禁止事项：不断言「不抛」就完事 —— 缺省策略必须逐字段等于写明的值（它是不配置时的生效行为）。
 */

import { COMPETENCE_TIERS, tierCovers } from '../../capability';
import { DEFAULT_FANOUT_LIMITS } from '../../dispatch/fanout-gate';
import { DEFAULT_TIER_FLOOR, defaultPolicy } from '../defaults';
import { DISPATCH_POLICY_DIFFICULTIES } from '../types';
import { validatePolicy } from '../validate';

describe('调度策略 · 缺省值', () => {
  it('缺省策略自己通过校验，且规范化前后逐字相同', () => {
    const validation = validatePolicy(defaultPolicy());
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(JSON.stringify(validation.policy)).toBe(JSON.stringify(defaultPolicy()));
  });

  it('是空池的最小合法策略：各字段逐个等于设计里的缺省值', () => {
    expect(defaultPolicy()).toEqual({
      version: 1,
      pools: {},
      priority: { default: [], byKind: {} },
      reserve: {},
      claimGraceMs: 60_000,
      balance: 'cheapest-first',
      weights: {},
      budgets: {},
      unmatchedTimeoutMs: 600_000,
      respectPoolHint: false,
      tierFloor: {
        simple: ['simple', 'medium', 'hard', 'unknown'],
        medium: ['medium', 'hard'],
        hard: ['hard'],
      },
      fanout: { maxDepth: 3, maxFanoutPerLevel: 8, byPool: {} },
    });
  });

  it('fanout 段（SAC W1）：缺省上限的唯一出处是 core/dispatch/fanout-gate，这里不另抄一份', () => {
    const policy = defaultPolicy();
    expect(policy.fanout).toEqual({ ...DEFAULT_FANOUT_LIMITS, byPool: {} });
    expect(policy.fanout?.maxDepth).toBe(DEFAULT_FANOUT_LIMITS.maxDepth);
    expect(policy.fanout?.maxFanoutPerLevel).toBe(DEFAULT_FANOUT_LIMITS.maxFanoutPerLevel);
    expect(policy.fanout).not.toBe(DEFAULT_FANOUT_LIMITS); // 不共享引用（缺省策略每次各得一份）
  });

  it('档位下限缺省表单独导出（泵与工具说明引用同一份）', () => {
    expect(DEFAULT_TIER_FLOOR).toEqual(defaultPolicy().tierFloor);
    expect(Object.isFrozen(DEFAULT_TIER_FLOOR)).toBe(true);
    expect(Object.isFrozen(DEFAULT_TIER_FLOOR.hard)).toBe(true);
  });

  it('不含任何具体池名 / 模型族 / 类别：通用工具不内置池', () => {
    const policy = defaultPolicy();
    expect(Object.keys(policy.pools)).toEqual([]);
    expect(Object.keys(policy.priority.byKind)).toEqual([]);
    expect(policy.priority.default).toEqual([]);
    expect(Object.keys(policy.reserve)).toEqual([]);
    expect(Object.keys(policy.weights)).toEqual([]);
    expect(Object.keys(policy.budgets)).toEqual([]);
    for (const forbidden of ['local', 'plan-b', 'glm', 'qwen', 'minimax', 'review', 'integration']) {
      expect(JSON.stringify(policy)).not.toContain(`"${forbidden}"`);
    }
  });

  it('返回的是深冻结快照，且每次调用各得一份（不共享引用）', () => {
    const first = defaultPolicy();
    const second = defaultPolicy();
    expect(first).not.toBe(second);
    expect(first.priority).not.toBe(second.priority);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.priority)).toBe(true);
    expect(Object.isFrozen(first.priority.default)).toBe(true);
    expect(Object.isFrozen(first.tierFloor.simple)).toBe(true);
    expect(Object.isFrozen(first.pools)).toBe(true);
    expect(Object.isFrozen(first.fanout)).toBe(true);
    expect(Object.isFrozen(first.fanout?.byPool)).toBe(true);
  });

  it('档位下限缺省表由 tierCovers 生成（wave-a 评审收修 A2-6）：逐难度逐档与 A0 同结论，且仍是设计里那张表', () => {
    for (const difficulty of DISPATCH_POLICY_DIFFICULTIES) {
      // 保持 COMPETENCE_TIERS 的次序：A0 有几档、这里就有几档，不多不少。
      expect([...DEFAULT_TIER_FLOOR[difficulty]]).toEqual(
        COMPETENCE_TIERS.filter((tier) => tierCovers(tier, difficulty))
      );
      // 逐档反查：表里收不收这一档，与 tierCovers 的结论一字不差。
      for (const tier of COMPETENCE_TIERS) {
        expect(DEFAULT_TIER_FLOOR[difficulty].includes(tier)).toBe(tierCovers(tier, difficulty));
      }
    }
    // 钉住取值本身（它是不配置时的生效行为）：规则要改，这里要有意识地跟着改。
    expect(DEFAULT_TIER_FLOOR).toEqual({
      simple: ['simple', 'medium', 'hard', 'unknown'],
      medium: ['medium', 'hard'],
      hard: ['hard'],
    });
    expect(Object.isFrozen(DEFAULT_TIER_FLOOR)).toBe(true);
    expect(Object.isFrozen(DEFAULT_TIER_FLOOR.hard)).toBe(true);
    // 缺省策略带的就是这张表（B05 的匹配在策略没写 tierFloor 时也回落到它）。
    expect(defaultPolicy().tierFloor).toBe(DEFAULT_TIER_FLOOR);
  });
});
