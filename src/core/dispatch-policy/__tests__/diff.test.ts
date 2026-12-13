/**
 * 文件职责：调度策略差异清单（core/dispatch-policy/diff.ts）的单测 —— 改一个权重、加一个池各一例，
 *   以及「键序变了不算变更 / 数组换了顺序算变更 / 相同的两份策略得空清单」这几条边界。
 * 输入：纯函数（零 IO / 零时钟）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 只断言「有变更」—— 每条变更都要断言**字段路径与前后值**（副驾据此判断这次改动该不该批）；
 *   2. 在这里碰 fs —— 差异清单是纯函数，落盘与审计另有单测。
 */

import { diffPolicy } from '../diff';
import type { DispatchPolicy } from '../types';

type Policy = Record<string, unknown>;

/** 设计 §6 的示例策略（YAML 原样翻成 JSON）。 */
function samplePolicy(): Policy {
  return {
    version: 1,
    pools: {
      local: { modelFamilies: ['qwen'], concurrency: 2 },
      'plan-b': { modelFamilies: ['minimax'], concurrency: 2 },
      glm: { modelFamilies: ['glm'], concurrency: 2 },
    },
    priority: { default: ['local', 'plan-b', 'glm'], byKind: { review: ['glm', 'plan-b'] } },
    reserve: { glm: { onlyFor: ['review', 'hard', 'integration'] } },
    claimGraceMs: 60_000,
    balance: 'weighted',
    weights: { local: 3, 'plan-b': 2, glm: 1 },
    budgets: { 'plan-b': { perHour: 200_000, reserveFor: ['review'] } },
    unmatchedTimeoutMs: 600_000,
    respectPoolHint: false,
    tierFloor: {
      simple: ['simple', 'medium', 'hard', 'unknown'],
      medium: ['medium', 'hard'],
      hard: ['hard'],
    },
  };
}

function patched(patch: (policy: Policy) => void): Policy {
  const policy = samplePolicy();
  patch(policy);
  return policy;
}

function section(policy: Policy, key: string): Policy {
  return policy[key] as Policy;
}

/** 两份策略的差异（输入用 JSON 值，diff 只读不冻结）。 */
function diff(before: unknown, after: unknown) {
  return diffPolicy(before as DispatchPolicy, after as DispatchPolicy);
}

describe('调度策略 · 差异清单', () => {
  it('改一个权重：一条 changed，路径指到那个池，前后值都在', () => {
    const changes = diff(samplePolicy(), patched((policy) => {
      section(policy, 'weights').local = 5;
    }));

    expect(changes).toEqual([
      { path: 'weights.local', kind: 'changed', before: 3, after: 5 },
    ]);
  });

  it('加一个池：一条 added（值就是整个池），并把它排在该层其它键之后', () => {
    const changes = diff(samplePolicy(), patched((policy) => {
      section(policy, 'pools').extra = { modelFamilies: ['qwen'], concurrency: 1 };
    }));

    expect(changes).toEqual([
      {
        path: 'pools.extra',
        kind: 'added',
        after: { modelFamilies: ['qwen'], concurrency: 1 },
      },
    ]);
  });

  it('删一个池：一条 removed，带改之前的值', () => {
    const after = patched((policy) => {
      delete section(policy, 'pools').glm;
    });
    const changes = diff(samplePolicy(), after);

    expect(changes).toEqual([
      {
        path: 'pools.glm',
        kind: 'removed',
        before: { modelFamilies: ['glm'], concurrency: 2 },
      },
    ]);
  });

  it('改池的并发数：路径下钻到那个字段（不是整条池）', () => {
    const changes = diff(samplePolicy(), patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: ['qwen'], concurrency: 4 };
    }));

    expect(changes).toEqual([
      { path: 'pools.local.concurrency', kind: 'changed', before: 2, after: 4 },
    ]);
  });

  it('池顺序换了算一条 changed（数组看先后）；键的书写顺序变了不算变更', () => {
    const reordered = patched((policy) => {
      section(policy, 'priority').default = ['plan-b', 'local', 'glm'];
    });
    const changes = diff(samplePolicy(), reordered);
    expect(changes).toEqual([
      {
        path: 'priority.default',
        kind: 'changed',
        before: ['local', 'plan-b', 'glm'],
        after: ['plan-b', 'local', 'glm'],
      },
    ]);

    // 同一份内容、键序不同 ⇒ 空清单。
    const scrambled = Object.keys(samplePolicy()).reverse().reduce<Policy>((policy, key) => {
      policy[key] = samplePolicy()[key];
      return policy;
    }, {});
    expect(diff(samplePolicy(), scrambled)).toEqual([]);
  });

  it('同样的两份策略得空清单（幂等）', () => {
    expect(diff(samplePolicy(), samplePolicy())).toEqual([]);
  });

  it('标量字段：路径就是字段名，前后值原样给出', () => {
    const changes = diff(samplePolicy(), patched((policy) => {
      policy.claimGraceMs = 30_000;
      policy.balance = 'cheapest-first';
      policy.respectPoolHint = true;
    }));

    expect(changes).toEqual([
      { path: 'claimGraceMs', kind: 'changed', before: 60_000, after: 30_000 },
      { path: 'balance', kind: 'changed', before: 'weighted', after: 'cheapest-first' },
      { path: 'respectPoolHint', kind: 'changed', before: false, after: true },
    ]);
  });

  it('多条变更各占一条，顺序固定（同样的两份策略必得同样的清单）', () => {
    const after = patched((policy) => {
      section(policy, 'weights').local = 5;
      section(policy, 'pools').extra = { modelFamilies: ['qwen'], concurrency: 1 };
      policy.unmatchedTimeoutMs = 900_000;
    });

    const first = diff(samplePolicy(), after);
    const second = diff(samplePolicy(), after);
    expect(first).toEqual(second);
    expect(first.map((change) => change.path)).toEqual([
      'pools.extra',
      'weights.local',
      'unmatchedTimeoutMs',
    ]);
  });

  it('fanout 段（SAC W1）：上限改动逐字段下钻；段整体新增 / 删除各一条；byPool 逐池列（顺序与落盘键序同一口径）', () => {
    // 基线 → 提额 + 加逐池覆盖：段内按声明序（maxDepth → maxFanoutPerLevel → byPool）。
    const tightened = patched((policy) => {
      policy.fanout = {
        maxDepth: 5,
        maxFanoutPerLevel: 16,
        byPool: { local: { maxDepth: 2, maxFanoutPerLevel: 2 } },
      };
    });
    expect(diff(samplePolicy(), tightened)).toEqual([
      { path: 'fanout', kind: 'added', after: tightened.fanout },
    ]);

    // 段已在：改上限值 → 逐字段两条（byPool 未动不占条目）。
    const raised = patched((policy) => {
      policy.fanout = { maxDepth: 3, maxFanoutPerLevel: 8, byPool: { local: { maxDepth: 2, maxFanoutPerLevel: 2 } } };
    });
    expect(diff(tightened, raised)).toEqual([
      { path: 'fanout.maxDepth', kind: 'changed', before: 5, after: 3 },
      { path: 'fanout.maxFanoutPerLevel', kind: 'changed', before: 16, after: 8 },
    ]);

    // byPool 整条新增 / 删除：一条 added / removed（值是整组上限）。
    expect(diff(raised, patched((policy) => {
      policy.fanout = { maxDepth: 3, maxFanoutPerLevel: 8, byPool: { glm: { maxDepth: 5, maxFanoutPerLevel: 16 } } };
    }))).toEqual([
      { path: 'fanout.byPool.local', kind: 'removed', before: { maxDepth: 2, maxFanoutPerLevel: 2 } },
      { path: 'fanout.byPool.glm', kind: 'added', after: { maxDepth: 5, maxFanoutPerLevel: 16 } },
    ]);

    // 段删掉：一条 removed，带改之前的值。
    expect(diff(tightened, samplePolicy())).toEqual([
      { path: 'fanout', kind: 'removed', before: tightened.fanout },
    ]);
  });

  it('missionWip 段（task_1797184030939_47）：段整体新增 / 删除各一条；段内 limit 与 byInstance 逐字段下钻', () => {
    // 基线 → 加上在制上限段：段整体一条 added。
    const withWip = patched((policy) => {
      policy.missionWip = { limit: 4, byInstance: { wsp_sandbox: 6 } };
    });
    expect(diff(samplePolicy(), withWip)).toEqual([
      { path: 'missionWip', kind: 'added', after: withWip.missionWip },
    ]);

    // 段已在：改全局上限 → 逐字段一条 changed（byInstance 未动不占条目）。
    const lowered = patched((policy) => {
      policy.missionWip = { limit: 2, byInstance: { wsp_sandbox: 6 } };
    });
    expect(diff(withWip, lowered)).toEqual([
      { path: 'missionWip.limit', kind: 'changed', before: 4, after: 2 },
    ]);

    // 逐实例新增一条（表里的键按码点序）。
    expect(diff(withWip, patched((policy) => {
      policy.missionWip = { limit: 4, byInstance: { wsp_sandbox: 6, wsp_other: 3 } };
    }))).toEqual([
      { path: 'missionWip.byInstance.wsp_other', kind: 'added', after: 3 },
    ]);

    // 段删掉：一条 removed，带改之前的值。
    expect(diff(withWip, samplePolicy())).toEqual([
      { path: 'missionWip', kind: 'removed', before: withWip.missionWip },
    ]);
  });
});
