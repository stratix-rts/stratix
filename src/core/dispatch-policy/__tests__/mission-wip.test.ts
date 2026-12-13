/**
 * 文件职责：调度策略里的在制上限怎么读（core/dispatch-policy/mission-wip.ts）的单测 ——
 *   逐实例覆盖优先于全局 limit；都没配 = 缺省上限（2，现行为不变）。
 * 输入：纯函数（零 IO / 零时钟）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 在这里碰 fs —— 落盘与坏文件降级另有单测（app/__tests__/dispatch-policy-service.test.ts）；
 *   2. 手搓一份没校验过的策略对象 —— 走 validatePolicy 造出真快照（本模块只认校验过的那份）。
 */

import { resolveMissionWipLimit } from '../mission-wip';
import { validatePolicy } from '../validate';

type Policy = Record<string, unknown>;

function samplePolicy(): Policy {
  return {
    version: 1,
    pools: { local: { modelFamilies: ['qwen'], concurrency: 2 } },
    priority: { default: ['local'], byKind: {} },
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
  };
}

/** 造一份校验过的策略快照（missionWip 可选）。 */
function policyWith(wip?: { limit: number; byInstance?: Record<string, number> }) {
  const input = samplePolicy();
  if (wip) input.missionWip = wip;
  const validation = validatePolicy(input);
  if (!validation.ok) throw new Error(`样本策略不该非法：${JSON.stringify(validation.errors)}`);
  return validation.policy;
}

describe('调度策略 · 在制上限怎么读', () => {
  it('策略里没有这一段：回落缺省上限 2（现行为不变）', () => {
    expect(resolveMissionWipLimit(policyWith(), 'wsp_sandbox')).toBe(2);
  });

  it('有全局 limit：这个实例没被逐个覆盖时走它', () => {
    const policy = policyWith({ limit: 4, byInstance: { wsp_other: 6 } });
    expect(resolveMissionWipLimit(policy, 'wsp_sandbox')).toBe(4);
    expect(resolveMissionWipLimit(policy, 'wsp_other')).toBe(6);
  });

  it('逐实例覆盖优先于全局 limit', () => {
    const policy = policyWith({ limit: 4, byInstance: { wsp_sandbox: 6 } });
    expect(resolveMissionWipLimit(policy, 'wsp_sandbox')).toBe(6);
  });

  it('查表只认自有键：实例 id 像 __proto__ 时不取原型上的成员', () => {
    const policy = policyWith({ limit: 3 });
    expect(resolveMissionWipLimit(policy, '__proto__')).toBe(3);
    expect(resolveMissionWipLimit(policy, 'constructor')).toBe(3);
  });
});
