/**
 * 文件职责：调度策略缺省值（core/dispatch-policy/defaults.ts）的单测 —— 空池的最小合法策略自己过得了
 *   校验、不含任何具体池名、各缺省值就是设计里写的那几个、返回的是冻结快照且每次各得一份。
 * 输入：纯函数（零 IO / 零时钟）。
 * 输出：jest 断言。
 * 禁止事项：不断言「不抛」就完事 —— 缺省策略必须逐字段等于写明的值（它是不配置时的生效行为）。
 */

import { DEFAULT_TIER_FLOOR, defaultPolicy } from '../defaults';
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
    });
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
  });
});
