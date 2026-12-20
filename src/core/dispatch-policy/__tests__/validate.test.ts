/**
 * 文件职责：调度策略校验（core/dispatch-policy/validate.ts）的单测 —— 四类必报的错（缺池 / 重复池 /
 *   负数 / 未知字段）文案含字段名，缺省策略与设计 §6 的示例策略通过校验，规范化后的策略键序固定且冻结；
 *   池名规范（wave-a 评审收修 A2-3：池名只有一种写法，画像的 pool 要逐字对上它）。
 * 输入：纯函数（零 IO / 零时钟）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 只断言「不通过」—— 每一类拒绝都要断言**字段路径与文案**（模型据此决定改哪里）；
 *   2. 在这里碰 fs —— 落盘与坏文件降级另有单测（app/__tests__/dispatch-policy-service.test.ts）。
 */

import {
  DISPATCH_POLICY_MAX_INSTANCES,
  DISPATCH_POLICY_MAX_ISSUES,
  DISPATCH_POLICY_MAX_POOLS,
  DISPATCH_POLICY_POOL_NAME_MAX_LENGTH,
  DISPATCH_POLICY_POOL_NAME_PATTERN,
  formatPolicyIssues,
  validatePolicy,
  type DispatchPolicyIssue,
} from '../validate';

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

/** 断言不合法，返回问题清单与拼好的文案。 */
function expectInvalid(policy: unknown): { readonly errors: readonly DispatchPolicyIssue[]; readonly text: string } {
  const validation = validatePolicy(policy);
  if (validation.ok) throw new Error('期望校验不通过，但策略是合法的');
  expect(validation.errors.length).toBeGreaterThan(0);
  return { errors: validation.errors, text: formatPolicyIssues(validation.errors) };
}

describe('调度策略 · 校验', () => {
  it('设计 §6 的示例策略通过校验，值原样保留', () => {
    const validation = validatePolicy(samplePolicy());
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(validation.policy).toEqual(samplePolicy());
  });

  it('规范化：只含已知字段的副本、键序固定、深冻结，且不改动输入', () => {
    const input = samplePolicy();
    // 故意打乱键的书写顺序。
    const scrambled = Object.keys(input).reverse().reduce<Policy>((policy, key) => {
      policy[key] = input[key];
      return policy;
    }, {});
    const before = JSON.stringify(scrambled);

    const validation = validatePolicy(scrambled);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(JSON.stringify(scrambled)).toBe(before);
    expect(Object.keys(validation.policy)).toEqual([
      'version', 'pools', 'priority', 'reserve', 'claimGraceMs', 'balance',
      'weights', 'budgets', 'unmatchedTimeoutMs', 'respectPoolHint', 'tierFloor',
    ]);
    expect(Object.keys(validation.policy.pools)).toEqual(['glm', 'local', 'plan-b']);
    expect(validation.policy).not.toBe(scrambled);
    expect(validation.policy.pools).not.toBe(scrambled.pools);
    expect(Object.isFrozen(validation.policy)).toBe(true);
    expect(Object.isFrozen(validation.policy.pools.local)).toBe(true);
    expect(Object.isFrozen(validation.policy.pools.local.modelFamilies)).toBe(true);
    expect(Object.isFrozen(validation.policy.priority.byKind.review)).toBe(true);
  });

  it('缺池：priority / reserve / weights / budgets 引用了 pools 里没有的池，文案含字段名', () => {
    for (const [text, field] of [
      [patched((policy) => { section(policy, 'priority').default = ['local', 'gpt']; }), 'priority.default[1]'],
      [patched((policy) => { section(policy, 'priority').byKind = { review: ['gpt'] }; }), 'priority.byKind.review[0]'],
      [patched((policy) => { policy.reserve = { gpt: { onlyFor: ['review'] } }; }), 'reserve.gpt'],
      [patched((policy) => { section(policy, 'weights').gpt = 1; }), 'weights.gpt'],
      [patched((policy) => { policy.budgets = { gpt: { perHour: 100 } }; }), 'budgets.gpt'],
    ] as Array<[Policy, string]>) {
      const { errors, text: message } = expectInvalid(text);
      expect(errors[0].path).toBe(field);
      expect(message).toContain(`${field} 引用了不存在的池「gpt」`);
      expect(message).toContain('现有池：glm / local / plan-b');
    }
  });

  it('缺池且一个池都没有：提示先去 pools 里定义', () => {
    const { text } = expectInvalid(patched((policy) => {
      policy.pools = {};
      policy.priority = { default: ['local'], byKind: {} };
      policy.reserve = {};
      policy.weights = {};
      policy.budgets = {};
    }));
    expect(text).toContain('priority.default[0] 引用了不存在的池「local」（现在没有任何池：先在 pools 里定义）');
  });

  it('重复池：同一份名单里同一个池出现两次', () => {
    const { errors, text } = expectInvalid(patched((policy) => {
      section(policy, 'priority').default = ['local', 'plan-b', 'local', 'glm'];
    }));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('priority.default[2]');
    expect(text).toBe('priority.default 里「local」出现了两次');
  });

  it('负数 / 零 / 非有限 / 非数字：数字必须为正且有限，文案含字段名', () => {
    const { text: negative } = expectInvalid(patched((policy) => { section(policy, 'weights').local = -3; }));
    expect(negative).toBe('weights.local 必须是正数（收到 -3）');

    const { text: zero } = expectInvalid(patched((policy) => { section(policy, 'pools').local = { modelFamilies: ['qwen'], concurrency: 0 }; }));
    expect(zero).toBe('pools.local.concurrency 必须是正数（收到 0）');

    const { text: infinite } = expectInvalid(patched((policy) => { policy.claimGraceMs = Infinity; }));
    expect(infinite).toBe('claimGraceMs 必须是有限数字（收到 Infinity）');

    const { text: notANumber } = expectInvalid(patched((policy) => { policy.unmatchedTimeoutMs = NaN; }));
    expect(notANumber).toBe('unmatchedTimeoutMs 必须是有限数字（收到 NaN）');

    const { text: notNumber } = expectInvalid(patched((policy) => { policy.unmatchedTimeoutMs = '10m'; }));
    expect(notNumber).toBe('unmatchedTimeoutMs 必须是数字（收到 字符串）');

    const { text: negativeBudget } = expectInvalid(patched((policy) => {
      policy.budgets = { 'plan-b': { perHour: -1 } };
    }));
    expect(negativeBudget).toBe('budgets.plan-b.perHour 必须是正数（收到 -1）');
  });

  it('未知字段：顶层 / 池 / 保留规则 / 预算条目多出的键一律拒绝，文案含字段名', () => {
    const { errors, text } = expectInvalid(patched((policy) => { policy.unmatchedTimeout = 1; }));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('unmatchedTimeout');
    expect(text).toContain('unmatchedTimeout 不是已知字段（这一层只认：version / pools / priority / reserve');

    const nested = expectInvalid(patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: ['qwen'], concurrency: 2, perHour: 1 };
      policy.reserve = { glm: { onlyFor: ['review'], until: 'friday' } };
      policy.budgets = { 'plan-b': { perHour: 200_000, perDay: 5 } };
      policy.priority = { default: ['local'], byKind: {}, first: 'glm' };
    }));
    expect(nested.errors.map((error) => error.path).sort()).toEqual([
      'budgets.plan-b.perDay',
      'pools.local.perHour',
      'priority.first',
      'reserve.glm.until',
    ]);
    expect(nested.text).toContain('pools.local.perHour 不是已知字段（这一层只认：modelFamilies / concurrency / wakeIntervalMs / usageClass）');
    expect(nested.text).toContain('reserve.glm.until 不是已知字段（这一层只认：onlyFor）');
    expect(nested.text).toContain('budgets.plan-b.perDay 不是已知字段（这一层只认：perHour / reserveFor）');
    expect(nested.text).toContain('priority.first 不是已知字段（这一层只认：default / byKind）');
  });

  it('缺字段：十一个必填字段缺哪个就报哪个', () => {
    for (const field of [
      'version', 'pools', 'priority', 'reserve', 'claimGraceMs', 'balance',
      'weights', 'budgets', 'unmatchedTimeoutMs', 'respectPoolHint', 'tierFloor',
    ]) {
      const { errors, text } = expectInvalid(patched((policy) => { delete policy[field]; }));
      expect(errors).toHaveLength(1);
      expect(errors[0].path).toBe(field);
      expect(text).toBe(`${field} 缺失`);
    }
  });

  it('池级唤醒间隔（SAC FIX3 · A2-5）：可选字段，写了才验；正数保留、显式缺省回落，0 / 负数 / 非数字按路径拒绝', () => {
    // 写了：规范化结果按字段顺序保留（modelFamilies → concurrency → wakeIntervalMs）；没写的池不出这个键。
    const valid = validatePolicy(patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: ['qwen'], concurrency: 2, wakeIntervalMs: 1_500 };
    }));
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(Object.keys(valid.policy.pools.local)).toEqual(['modelFamilies', 'concurrency', 'wakeIntervalMs']);
    expect(valid.policy.pools.local.wakeIntervalMs).toBe(1_500);
    expect(valid.policy.pools['plan-b']).toEqual({ modelFamilies: ['minimax'], concurrency: 2 });

    // 显式 undefined 与没写一样：可选字段，不落键（泵侧回落全局可调项）。
    const absent = validatePolicy(patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: ['qwen'], concurrency: 2, wakeIntervalMs: undefined };
    }));
    expect(absent.ok).toBe(true);
    if (!absent.ok) return;
    expect(absent.policy.pools.local).toEqual({ modelFamilies: ['qwen'], concurrency: 2 });

    const { text: zero } = expectInvalid(patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: ['qwen'], concurrency: 2, wakeIntervalMs: 0 };
    }));
    expect(zero).toBe('pools.local.wakeIntervalMs 必须是正数（收到 0）');

    const { text: negative } = expectInvalid(patched((policy) => {
      section(policy, 'pools').glm = { modelFamilies: ['glm'], concurrency: 2, wakeIntervalMs: -1 };
    }));
    expect(negative).toBe('pools.glm.wakeIntervalMs 必须是正数（收到 -1）');

    const { text: notNumber } = expectInvalid(patched((policy) => {
      section(policy, 'pools').glm = { modelFamilies: ['glm'], concurrency: 2, wakeIntervalMs: '5s' };
    }));
    expect(notNumber).toBe('pools.glm.wakeIntervalMs 必须是数字（收到 字符串）');
  });

  it('池用途 usageClass：三个受控值原样保留，词表外取值按字段路径拒绝', () => {
    const valid = validatePolicy(patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: ['qwen'], concurrency: 2, usageClass: 'pinned-only' };
      section(policy, 'pools').glm = { modelFamilies: ['glm'], concurrency: 2, usageClass: 'vision-review' };
    }));
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(valid.policy.pools.local.usageClass).toBe('pinned-only');
    expect(valid.policy.pools.glm.usageClass).toBe('vision-review');
    expect(valid.policy.pools['plan-b'].usageClass).toBeUndefined();
    expect(Object.keys(valid.policy.pools.local)).toEqual([
      'modelFamilies', 'concurrency', 'usageClass',
    ]);

    const { text } = expectInvalid(patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: ['qwen'], concurrency: 2, usageClass: 'fallback' };
    }));
    expect(text).toBe('pools.local.usageClass 只能是：standard / pinned-only / vision-review（收到 fallback）');
  });

  it('嵌套的必填字段也一样：池的 modelFamilies / concurrency、priority 的 default / byKind、reserve 的 onlyFor', () => {
    const { text } = expectInvalid({
      version: 1,
      pools: { local: {} },
      priority: {},
      reserve: { local: {} },
      claimGraceMs: 60_000,
      balance: 'weighted',
      weights: {},
      budgets: {},
      unmatchedTimeoutMs: 600_000,
      respectPoolHint: false,
      tierFloor: { simple: ['simple'], medium: ['medium'], hard: ['hard'] },
    });
    expect(text).toContain('pools.local.modelFamilies 缺失');
    expect(text).toContain('pools.local.concurrency 缺失');
    expect(text).toContain('priority.default 缺失');
    expect(text).toContain('priority.byKind 缺失');
    expect(text).toContain('reserve.local.onlyFor 缺失');
  });

  it('version 必须是 1：别的版本是读不了的格式，不猜着往下读', () => {
    const { errors, text } = expectInvalid(patched((policy) => { policy.version = 2; }));
    expect(errors).toHaveLength(1);
    expect(errors[0].path).toBe('version');
    expect(text).toBe('version 必须是 1（收到 2）—— 本版本只认 1');
  });

  it('balance 只能是三个取值之一，报错回显收到的值', () => {
    const { text } = expectInvalid(patched((policy) => { policy.balance = 'wieghted'; }));
    expect(text).toBe('balance 只能是：cheapest-first / weighted / manual（收到 wieghted）');
    for (const balance of ['cheapest-first', 'weighted', 'manual']) {
      expect(validatePolicy(patched((policy) => { policy.balance = balance; })).ok).toBe(true);
    }
  });

  it('concurrency 必须是正整数：小数、字符串、负数都不行', () => {
    for (const [concurrency, message] of [
      [1.5, 'pools.local.concurrency 必须是正整数（收到 1.5）'],
      ['2', 'pools.local.concurrency 必须是数字（收到 字符串）'],
      [-2, 'pools.local.concurrency 必须是正数（收到 -2）'],
    ] as Array<[unknown, string]>) {
      const { text } = expectInvalid(patched((policy) => {
        section(policy, 'pools').local = { modelFamilies: ['qwen'], concurrency };
      }));
      expect(text).toBe(message);
    }
  });

  it('毫秒字段：正且有限即可（小数合法）；权重可以是小数', () => {
    expect(validatePolicy(patched((policy) => { policy.claimGraceMs = 500.5; })).ok).toBe(true);
    expect(validatePolicy(patched((policy) => { policy.unmatchedTimeoutMs = 0.25; })).ok).toBe(true);
    expect(validatePolicy(patched((policy) => { section(policy, 'weights').local = 0.5; })).ok).toBe(true);
  });

  it('respectPoolHint 必须是布尔值（字符串 "false" 不行）', () => {
    const { text } = expectInvalid(patched((policy) => { policy.respectPoolHint = 'false'; }));
    expect(text).toBe('respectPoolHint 必须是布尔值（true / false；收到 字符串）');
    expect(validatePolicy(patched((policy) => { policy.respectPoolHint = true; })).ok).toBe(true);
  });

  it('名字的形状：池名 / 类别名 / 保留类别名只认字母数字开头的 1–64 位', () => {
    const { text: poolName } = expectInvalid(patched((policy) => {
      section(policy, 'pools')['my pool'] = { modelFamilies: ['qwen'], concurrency: 1 };
    }));
    expect(poolName).toContain('pools.my pool「my pool」不是合法的名字');

    const { text: dotted } = expectInvalid(patched((policy) => {
      section(policy, 'pools')['a.b'] = { modelFamilies: ['qwen'], concurrency: 1 };
    }));
    expect(dotted).toContain('不是合法的名字');

    const { text: tooLong } = expectInvalid(patched((policy) => {
      section(policy, 'pools')[`p${'x'.repeat(64)}`] = { modelFamilies: ['qwen'], concurrency: 1 };
    }));
    expect(tooLong).toContain('不是合法的名字');

    const { text: kindName } = expectInvalid(patched((policy) => {
      section(policy, 'priority').byKind = { 'kind:review': ['glm'] };
    }));
    expect(kindName).toContain('priority.byKind.kind:review「kind:review」不是合法的名字');

    const { text: onlyForName } = expectInvalid(patched((policy) => {
      policy.reserve = { glm: { onlyFor: ['very hard'] } };
    }));
    expect(onlyForName).toContain('reserve.glm.onlyFor[0]「very hard」不是合法的名字');

    const { text: emptyName } = expectInvalid(patched((policy) => {
      section(policy, 'pools')[''] = { modelFamilies: ['qwen'], concurrency: 1 };
    }));
    expect(emptyName).toContain('pools.「」不是合法的名字');
  });

  it('模型族：至少一个、不带空白、不超过 64 码点、不重复', () => {
    const { text: empty } = expectInvalid(patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: [], concurrency: 2 };
    }));
    expect(empty).toBe('pools.local.modelFamilies 至少要有一个模型族（没有模型族的池永远匹配不到 worker）');

    const { text: spaced } = expectInvalid(patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: ['qwen', 'mini max'], concurrency: 2 };
    }));
    expect(spaced).toBe('pools.local.modelFamilies[1] 必须是不带空白的非空字符串（不超过 64 码点；收到 字符串）');

    const { text: repeated } = expectInvalid(patched((policy) => {
      section(policy, 'pools').local = { modelFamilies: ['qwen', 'qwen'], concurrency: 2 };
    }));
    expect(repeated).toBe('pools.local.modelFamilies 里「qwen」出现了两次');
  });

  it('有池时 priority.default 至少一个池；没有池时 default 只能为空', () => {
    const { text } = expectInvalid(patched((policy) => {
      section(policy, 'priority').default = [];
    }));
    expect(text).toBe('priority.default 至少要有一个池（现在定义了 3 个池；按谁先领的顺序写）');

    const noPools = patched((policy) => {
      policy.pools = {};
      policy.priority = { default: [], byKind: {} };
      policy.reserve = {};
      policy.weights = {};
      policy.budgets = {};
    });
    expect(validatePolicy(noPools).ok).toBe(true);
  });

  it('byKind：每个类别至少一个池', () => {
    const { text } = expectInvalid(patched((policy) => {
      section(policy, 'priority').byKind = { review: ['glm'], docs: [] };
    }));
    expect(text).toBe('priority.byKind.docs 至少要有一个池（不想给这个类别单独排序，就删掉 priority.byKind.docs）');
    // 空的 byKind 表合法。
    expect(validatePolicy(patched((policy) => { section(policy, 'priority').byKind = {}; })).ok).toBe(true);
  });

  it('reserve：键必须是已存在的池，onlyFor 至少一类', () => {
    const { text: empty } = expectInvalid(patched((policy) => {
      policy.reserve = { glm: { onlyFor: [] } };
    }));
    expect(empty).toBe('reserve.glm.onlyFor 至少要写一类活（不想保留这个池，就删掉 reserve.glm）');

    const { text: repeated } = expectInvalid(patched((policy) => {
      policy.reserve = { glm: { onlyFor: ['review', 'review'] } };
    }));
    expect(repeated).toBe('reserve.glm.onlyFor 里「review」出现了两次');
  });

  it('budgets：perHour 与 reserveFor 都可选（空条目合法），写了就得合规', () => {
    expect(validatePolicy(patched((policy) => { policy.budgets = { 'plan-b': {} }; })).ok).toBe(true);
    expect(validatePolicy(patched((policy) => { policy.budgets = { 'plan-b': { perHour: 1 } }; })).ok).toBe(true);
    expect(validatePolicy(patched((policy) => { policy.budgets = { 'plan-b': { reserveFor: ['review'] } }; })).ok).toBe(true);

    const { text } = expectInvalid(patched((policy) => {
      policy.budgets = { 'plan-b': { perHour: 200_000, reserveFor: [] } };
    }));
    expect(text).toBe('budgets.plan-b.reserveFor 至少要写一类活（不想保留，就不写这个字段）');
  });

  it('tierFloor：三个难度都要有，值只能是四个档位，至少一个且不重复', () => {
    const missing = expectInvalid(patched((policy) => { delete section(policy, 'tierFloor').hard; }));
    expect(missing.errors[0].path).toBe('tierFloor.hard');
    expect(missing.text).toBe('tierFloor.hard 缺失');

    const unknownKey = expectInvalid(patched((policy) => {
      policy.tierFloor = { ...section(policy, 'tierFloor'), unknown: ['simple'] };
    }));
    expect(unknownKey.text).toContain('tierFloor.unknown 不是已知字段（这一层只认：simple / medium / hard）');

    const badTier = expectInvalid(patched((policy) => { section(policy, 'tierFloor').hard = ['expert']; }));
    expect(badTier.text).toBe('tierFloor.hard[0]「expert」不是合法的档位（只能是：simple / medium / hard / unknown）');

    const empty = expectInvalid(patched((policy) => { section(policy, 'tierFloor').hard = []; }));
    expect(empty.text).toBe('tierFloor.hard 至少要有一个档位（空着，这个难度的任务就没人能领）');

    const repeated = expectInvalid(patched((policy) => { section(policy, 'tierFloor').medium = ['hard', 'hard']; }));
    expect(repeated.text).toBe('tierFloor.medium 里「hard」出现了两次');
  });

  it('形状不对：该是对象的给了数组、该是数组的给了字符串，都说清收到的是什么', () => {
    const { text } = expectInvalid(patched((policy) => {
      policy.pools = [];
      policy.priority = { default: 'local', byKind: [] };
      policy.weights = null;
    }));
    expect(text).toContain('pools 必须是对象（池名 → { modelFamilies, concurrency, wakeIntervalMs?, usageClass? }；收到 数组）');
    expect(text).toContain('priority.default 必须是数组（收到 字符串）');
    expect(text).toContain('priority.byKind 必须是对象（收到 数组）');
    expect(text).toContain('weights 必须是对象（收到 null）');
  });

  it('根不是对象：一条问题说清收到的是什么', () => {
    for (const [policy, received] of [
      [[], '数组'],
      [null, 'null'],
      ['policy', '字符串'],
      [undefined, '未给'],
    ] as Array<[unknown, string]>) {
      const { errors } = expectInvalid(policy);
      expect(errors).toEqual([{ path: 'policy', message: `调度策略必须是对象（收到 ${received}）` }]);
    }
  });

  it('一次报出全部问题（不是只报第一条），但有条数上限', () => {
    const policy = samplePolicy();
    const pools: Policy = {};
    for (let index = 0; index < 300; index += 1) {
      pools[`p${index}`] = { modelFamilies: ['family'], concurrency: -1 };
    }
    policy.pools = pools;

    const { errors, text } = expectInvalid(policy);
    expect(errors).toHaveLength(DISPATCH_POLICY_MAX_ISSUES);
    expect(text).toContain('pools.p0.concurrency 必须是正数（收到 -1）');
    // 池名按码位序排（p0 / p1 / p10 / p100 …），窗口末尾落在 p140，不是 p47。
    expect(text).toContain('pools.p140.concurrency 必须是正数（收到 -1）');
    // 窗口之后的池不再逐条列出（上限真的截住了，不是一路刷到底）。
    expect(text).not.toContain('pools.p141.concurrency');
    // 301 条问题（300 个池各一条 + 池数超限一条）里列了 49 条，其余 252 条只报个数。
    expect(errors[errors.length - 1].message).toBe('另有 252 处问题没有列出（先改上面这些，再重新校验）');
  });

  it('池的个数有上限', () => {
    const policy = samplePolicy();
    const pools: Policy = {};
    for (let index = 0; index < DISPATCH_POLICY_MAX_POOLS + 1; index += 1) {
      pools[`p${index}`] = { modelFamilies: ['family'], concurrency: 1 };
    }
    policy.pools = pools;
    policy.priority = { default: Object.keys(pools), byKind: {} };
    policy.reserve = {};
    policy.weights = {};
    policy.budgets = {};

    const { text } = expectInvalid(policy);
    expect(text).toContain(`pools 最多 ${DISPATCH_POLICY_MAX_POOLS} 个池（收到 ${DISPATCH_POLICY_MAX_POOLS + 1} 个）`);
  });

  it('查表只认自有键：名字像 constructor / toString 的池不会被原型上的成员顶替', () => {
    const hasOwn = (object: object, key: string): boolean =>
      Object.prototype.hasOwnProperty.call(object, key);

    // pools 里有叫 constructor 的池：合法，规范化后它是一个自有键。
    const defined = patched((policy) => {
      section(policy, 'pools')['constructor'] = { modelFamilies: ['x'], concurrency: 1 };
      section(policy, 'weights')['constructor'] = 1;
    });
    const validation = validatePolicy(defined);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    expect(hasOwn(validation.policy.pools, 'constructor')).toBe(true);
    expect(hasOwn(validation.policy.weights, 'constructor')).toBe(true);

    // pools 里没有、weights 里引用：必须报「池不存在」，不能因为 Object.prototype.constructor 而放行。
    const { text } = expectInvalid(patched((policy) => {
      section(policy, 'weights')['constructor'] = 1;
      section(policy, 'priority').default = ['local', 'toString'];
    }));
    expect(text).toContain('weights.constructor 引用了不存在的池「constructor」');
    expect(text).toContain('priority.default[1] 引用了不存在的池「toString」');
  });

  it('__proto__ 当池名：不崩、不污染原型，按名字形状拒绝', () => {
    const policy = patched((current) => {
      // 经 JSON 造出自有的 __proto__ 键（直接赋值只会改原型，造不出自有键）。
      Object.assign(current, { pools: JSON.parse('{"__proto__": {"modelFamilies": ["x"], "concurrency": 1}}') });
    });
    const { text } = expectInvalid(policy);
    expect(text).toContain('「__proto__」不是合法的名字');
    expect(Object.prototype).not.toHaveProperty('modelFamilies');
    expect(Object.prototype).not.toHaveProperty('concurrency');
  });

  it('formatPolicyIssues：用「；」把问题拼成一句话', () => {
    expect(formatPolicyIssues([
      { path: 'a', message: 'a 缺失' },
      { path: 'b', message: 'b 必须是正数（收到 -1）' },
    ])).toBe('a 缺失；b 必须是正数（收到 -1）');
    expect(formatPolicyIssues([])).toBe('');
  });

  it('池名规范（wave-a 评审收修 A2-3）：pools 的键只认「小写字母开头，其后小写字母 / 数字 / -，1–40 位」', () => {
    const singlePool = (name: string): Policy => ({
      ...samplePolicy(),
      pools: { [name]: { modelFamilies: ['qwen'], concurrency: 1 } },
      priority: { default: [name], byKind: {} },
      reserve: {},
      weights: {},
      budgets: {},
    });
    expect(DISPATCH_POLICY_POOL_NAME_MAX_LENGTH).toBe(40);
    const longest = `p${'x'.repeat(DISPATCH_POLICY_POOL_NAME_MAX_LENGTH - 1)}`;
    expect(longest).toHaveLength(DISPATCH_POLICY_POOL_NAME_MAX_LENGTH);
    // 合法：单个字母、带数字、带连字符、恰好 40 位。
    for (const name of ['a', 'p0', 'plan-b', longest]) {
      const validation = validatePolicy(singlePool(name));
      expect(validation.ok).toBe(true);
      if (!validation.ok) throw new Error(`池名「${name}」应判合法，却报：${formatPolicyIssues(validation.errors)}`);
      expect(name).toMatch(DISPATCH_POLICY_POOL_NAME_PATTERN);
    }
    // 不合法：大写 / 数字开头 / 下划线 / 点 / 连字符开头 / 41 位。
    for (const name of ['Mini', '1pool', 'my_pool', 'a.b', '-pool', `${longest}x`]) {
      const { text } = expectInvalid(singlePool(name));
      expect(text).toContain(`pools.${name}「${name}」不是合法的名字（池名`);
      expect(name).not.toMatch(DISPATCH_POLICY_POOL_NAME_PATTERN);
    }
  });

  it('池名规范只管 pools 的键：类别名 / 保留类别名仍是宽规范（64 位、可有大写与下划线）；引用处写错大小写 ⇒ 池不存在', () => {
    const wideKinds = patched((policy) => {
      section(policy, 'priority').byKind = { Kind_1: ['local'], '99': ['glm'] };
      policy.reserve = { glm: { onlyFor: ['Kind_1', 'a_b', '99'] } };
    });
    // 41 位、64 位的类别名都合法（池名到不了这个长度）。
    const kind41 = `k${'x'.repeat(40)}`;
    const kind64 = `k${'x'.repeat(63)}`;
    const byKind = section(wideKinds, 'priority').byKind as Policy;
    byKind[kind41] = ['local'];
    byKind[kind64] = ['local'];
    const validation = validatePolicy(wideKinds);
    expect(validation.ok).toBe(true);
    if (!validation.ok) throw new Error(`宽规范的类别名应判合法，却报：${formatPolicyIssues(validation.errors)}`);

    // 池名在策略里只能写成 local；引用处写成 Local / LOCAL ⇒ 那个池不存在。
    for (const wrong of ['Local', 'LOCAL']) {
      const { text } = expectInvalid(patched((policy) => {
        section(policy, 'priority').default = ['plan-b', 'glm', wrong];
      }));
      expect(text).toContain(`priority.default[2] 引用了不存在的池「${wrong}」`);
    }
  });

  it('fanout 段（SAC W1，可选）：没写不出键（旧档照旧合法），写了整段验、值原样保留、键序固定且冻结', () => {
    // 没写：规范化输出没有 fanout 键 —— 旧的 dispatch-policy.json（无 fanout 段）逐字合法。
    const legacy = validatePolicy(samplePolicy());
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) return;
    expect(Object.keys(legacy.policy)).not.toContain('fanout');

    // 写了（基线覆盖）：值原样保留，段内键序固定，顶层 fanout 排在最后。
    const withFanout = patched((policy) => { policy.fanout = { maxFanoutPerLevel: 10, maxDepth: 5 }; });
    const valid = validatePolicy(withFanout);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    const fanout = valid.policy.fanout;
    expect(fanout).toEqual({ maxDepth: 5, maxFanoutPerLevel: 10 });
    if (!fanout) return;
    expect(Object.keys(fanout)).toEqual(['maxDepth', 'maxFanoutPerLevel']);
    expect(Object.keys(valid.policy)[Object.keys(valid.policy).length - 1]).toBe('fanout');
    expect(Object.isFrozen(fanout)).toBe(true);

    // 显式 undefined 与没写一样：可选段不落键。
    const absent = validatePolicy(patched((policy) => { policy.fanout = undefined; }));
    expect(absent.ok).toBe(true);
    if (!absent.ok) return;
    expect('fanout' in absent.policy).toBe(false);
  });

  it('fanout 段：写了就必须写全两个上限值（缺字段不补缺省 —— 不做半截覆盖）', () => {
    const { errors: missingDepth, text: depthText } = expectInvalid(patched((policy) => {
      policy.fanout = { maxFanoutPerLevel: 10 };
    }));
    expect(missingDepth[0].path).toBe('fanout.maxDepth');
    expect(depthText).toContain('fanout.maxDepth 缺失');

    const { errors: missingFanout, text: fanoutText } = expectInvalid(patched((policy) => {
      policy.fanout = { maxDepth: 5 };
    }));
    expect(missingFanout[0].path).toBe('fanout.maxFanoutPerLevel');
    expect(fanoutText).toContain('fanout.maxFanoutPerLevel 缺失');
  });

  it('fanout 段：上限必须是正整数；未知字段整段拒绝，文案含字段名', () => {
    const { text: fractional } = expectInvalid(patched((policy) => {
      policy.fanout = { maxDepth: 2.5, maxFanoutPerLevel: 10 };
    }));
    expect(fractional).toBe('fanout.maxDepth 必须是正整数（收到 2.5）');

    const { text: zero } = expectInvalid(patched((policy) => {
      policy.fanout = { maxDepth: 0, maxFanoutPerLevel: 10 };
    }));
    expect(zero).toBe('fanout.maxDepth 必须是正数（收到 0）');

    const { text: notNumber } = expectInvalid(patched((policy) => {
      policy.fanout = { maxDepth: 5, maxFanoutPerLevel: 'ten' };
    }));
    expect(notNumber).toBe('fanout.maxFanoutPerLevel 必须是数字（收到 字符串）');

    const { errors, text: unknown } = expectInvalid(patched((policy) => {
      policy.fanout = { maxDepth: 5, maxFanoutPerLevel: 10, byKind: {} };
    }));
    expect(errors[0].path).toBe('fanout.byKind');
    expect(unknown).toContain('fanout.byKind 不是已知字段（这一层只认：maxDepth / maxFanoutPerLevel / byPool）');
  });

  it('fanout.byPool：键必须引用已定义的池，每条整组覆盖；没写不出键', () => {
    // 合法：整组覆盖（两条值都写），池名引用 pools 里已定义的。
    const valid = validatePolicy(patched((policy) => {
      policy.fanout = {
        maxDepth: 3,
        maxFanoutPerLevel: 8,
        byPool: { glm: { maxDepth: 5, maxFanoutPerLevel: 16 }, local: { maxDepth: 2, maxFanoutPerLevel: 2 } },
      };
    }));
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    // 表键按码点序，条目键序固定。
    expect(Object.keys(valid.policy.fanout?.byPool ?? {})).toEqual(['glm', 'local']);
    expect(valid.policy.fanout?.byPool?.glm).toEqual({ maxDepth: 5, maxFanoutPerLevel: 16 });
    expect(Object.isFrozen(valid.policy.fanout?.byPool)).toBe(true);

    // 引用不存在的池：与 priority / weights 同一把尺（文案含字段路径与现有池清单）。
    const { errors, text } = expectInvalid(patched((policy) => {
      policy.fanout = { maxDepth: 3, maxFanoutPerLevel: 8, byPool: { gpt: { maxDepth: 5, maxFanoutPerLevel: 16 } } };
    }));
    expect(errors[0].path).toBe('fanout.byPool.gpt');
    expect(text).toContain('fanout.byPool.gpt 引用了不存在的池「gpt」');
    expect(text).toContain('现有池：glm / local / plan-b');

    // 条目半截覆盖：byPool 条目同样必须写全两个值。
    const { text: half } = expectInvalid(patched((policy) => {
      policy.fanout = { maxDepth: 3, maxFanoutPerLevel: 8, byPool: { local: { maxDepth: 2 } } };
    }));
    expect(half).toContain('fanout.byPool.local.maxFanoutPerLevel 缺失');
  });

  it('missionWip 段（task_1797184030939_47，可选）：没写不出键（旧档照旧合法），写了整段验、值原样保留、键序固定且冻结', () => {
    // 没写：规范化输出没有 missionWip 键 —— 旧的 dispatch-policy.json（无这一段）逐字合法。
    const legacy = validatePolicy(samplePolicy());
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) return;
    expect(Object.keys(legacy.policy)).not.toContain('missionWip');

    // 写了（全局上限 + 逐实例覆盖）：值原样保留，段内键序固定，顶层 missionWip 排在最后。
    const withWip = patched((policy) => {
      policy.missionWip = { byInstance: { wsp_sandbox: 6 }, limit: 4 };
    });
    const valid = validatePolicy(withWip);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    const wipSection = valid.policy.missionWip;
    expect(wipSection).toEqual({ limit: 4, byInstance: { wsp_sandbox: 6 } });
    if (!wipSection) return;
    expect(Object.keys(wipSection)).toEqual(['limit', 'byInstance']);
    expect(Object.keys(valid.policy)[Object.keys(valid.policy).length - 1]).toBe('missionWip');
    expect(Object.isFrozen(wipSection)).toBe(true);
    expect(Object.isFrozen(wipSection.byInstance)).toBe(true);

    // 显式 undefined 与没写一样：可选段不落键。
    const absent = validatePolicy(patched((policy) => { policy.missionWip = undefined; }));
    expect(absent.ok).toBe(true);
    if (!absent.ok) return;
    expect('missionWip' in absent.policy).toBe(false);
  });

  it('missionWip 段：写了就必须写全 limit（缺字段不补缺省 —— 不做半截覆盖）', () => {
    const { errors, text } = expectInvalid(patched((policy) => {
      policy.missionWip = { byInstance: { wsp_sandbox: 6 } };
    }));
    expect(errors[0].path).toBe('missionWip.limit');
    expect(text).toContain('missionWip.limit 缺失');
  });

  it('missionWip 段：上限必须是 1..100 的整数；0 / 负数 / 超大 / 小数都拒绝，文案含字段名', () => {
    const { text: zero } = expectInvalid(patched((policy) => { policy.missionWip = { limit: 0 }; }));
    expect(zero).toBe('missionWip.limit 必须是正数（收到 0）');

    const { text: negative } = expectInvalid(patched((policy) => { policy.missionWip = { limit: -1 }; }));
    expect(negative).toBe('missionWip.limit 必须是正数（收到 -1）');

    const { text: oversized } = expectInvalid(patched((policy) => { policy.missionWip = { limit: 101 }; }));
    expect(oversized).toBe('missionWip.limit 不能超过 100（收到 101）');

    const { text: fractional } = expectInvalid(patched((policy) => { policy.missionWip = { limit: 2.5 }; }));
    expect(fractional).toBe('missionWip.limit 必须是正整数（收到 2.5）');

    const { text: notNumber } = expectInvalid(patched((policy) => { policy.missionWip = { limit: 'four' }; }));
    expect(notNumber).toBe('missionWip.limit 必须是数字（收到 字符串）');

    // 段的形状不对：该是对象的给了数组。
    const { text: notObject } = expectInvalid(patched((policy) => { policy.missionWip = [4]; }));
    expect(notObject).toContain('missionWip 必须是对象（收到 数组）');
  });

  it('missionWip 段：未知字段整段拒绝，文案含字段名', () => {
    const { errors, text } = expectInvalid(patched((policy) => {
      policy.missionWip = { limit: 4, byKind: {} };
    }));
    expect(errors[0].path).toBe('missionWip.byKind');
    expect(text).toContain('missionWip.byKind 不是已知字段（这一层只认：limit / byInstance）');
  });

  it('missionWip.byInstance：键是项目实例 id、值是 1..100 的整数；条数有上限', () => {
    // 合法：逐实例覆盖，键按码点序。
    const valid = validatePolicy(patched((policy) => {
      policy.missionWip = { limit: 2, byInstance: { wsp_sandbox: 6, wsp_other: 3 } };
    }));
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    expect(Object.keys(valid.policy.missionWip?.byInstance ?? {})).toEqual(['wsp_other', 'wsp_sandbox']);

    // 逐实例的值同样要 1..100。
    const { text: zero } = expectInvalid(patched((policy) => {
      policy.missionWip = { limit: 2, byInstance: { wsp_sandbox: 0 } };
    }));
    expect(zero).toBe('missionWip.byInstance.wsp_sandbox 必须是正数（收到 0）');

    const { text: oversized } = expectInvalid(patched((policy) => {
      policy.missionWip = { limit: 2, byInstance: { wsp_sandbox: 101 } };
    }));
    expect(oversized).toBe('missionWip.byInstance.wsp_sandbox 不能超过 100（收到 101）');

    // 键的形状：实例 id 只认字母 / 数字 / _ / -（1–64 位）。
    const { errors, text } = expectInvalid(patched((policy) => {
      policy.missionWip = { limit: 2, byInstance: { 'bad key': 4 } };
    }));
    expect(errors[0].path).toBe('missionWip.byInstance.bad key');
    expect(text).toContain('missionWip.byInstance.bad key「bad key」不是合法的名字');

    // 条数有上限（why：一段塞进成千上万个实例键，落盘与 diff 都要照单全收）。
    const many = validatePolicy(patched((policy) => {
      const byInstance: Record<string, number> = {};
      for (let index = 0; index <= DISPATCH_POLICY_MAX_INSTANCES; index += 1) {
        byInstance[`wsp_${index}`] = 4;
      }
      policy.missionWip = { limit: 2, byInstance };
    }));
    expect(many.ok).toBe(false);
  });
});
