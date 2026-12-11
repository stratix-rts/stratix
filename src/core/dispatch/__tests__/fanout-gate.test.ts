/**
 * 单测：扇出闸（core/dispatch/fanout-gate.ts，SAC W1）—— 纯模块，不起 store、不碰总线。
 * 覆盖（合同验收点名）：
 *   - checkFanout 全分支 + 边界：深度 0 / 1 / =maxDepth 放行 / >maxDepth 拦截；
 *     兄弟 =limit-1 放行 / =limit 拦截；depth 先于 fanout（两者都超时报 depth）；
 *   - missionTreeDepth：根 = 0、链式加深、断链 / 成环 / 不在名册 ⇒ null、终态不影响深度；
 *   - activeFanoutSiblings：终态（completed / failed / cancelled）不计入，其余全算；
 *   - fanoutTreeFacts：两条事实一次取齐；父任务不在 ⇒ null；
 *   - resolveFanoutLimits：无策略 / 策略无 fanout 段 ⇒ 缺省上限；fanout 段基线覆盖；
 *     byPool 按提示序取第一个命中；提示未命中 / 无提示 ⇒ 基线；不认原型链键。
 */

import {
  DEFAULT_FANOUT_LIMITS,
  activeFanoutSiblings,
  checkFanout,
  fanoutTreeFacts,
  missionTreeDepth,
  resolveFanoutLimits,
  type FanoutPolicySource,
  type FanoutTreeMission,
  type FanoutTreeTask,
} from '../fanout-gate';

describe('checkFanout（合同 API：深度与每层并发的硬上限）', () => {
  const DEFAULTS = DEFAULT_FANOUT_LIMITS; // { maxDepth: 3, maxFanoutPerLevel: 8 }

  it('深度边界：父在根（深度 0）放行 —— 新节点第 1 层', () => {
    expect(checkFanout({ depthOfParent: 0, activeSiblingsOfParent: 0 }, DEFAULTS)).toEqual({
      action: 'allow',
    });
  });

  it('深度边界：父在 1 层放行 —— 新节点第 2 层，仍在上限内', () => {
    expect(checkFanout({ depthOfParent: 1, activeSiblingsOfParent: 0 }, DEFAULTS)).toEqual({
      action: 'allow',
    });
  });

  it('深度边界：父在 2 层放行 —— 新节点恰第 maxDepth 层（= 上限，用满预算）', () => {
    expect(checkFanout({ depthOfParent: 2, activeSiblingsOfParent: 0 }, DEFAULTS)).toEqual({
      action: 'allow',
    });
  });

  it('深度边界：父在 maxDepth 层拦截 —— 新节点会到第 maxDepth + 1 层；limit 报深度上限', () => {
    expect(checkFanout({ depthOfParent: 3, activeSiblingsOfParent: 0 }, DEFAULTS)).toEqual({
      action: 'block',
      reason: 'depth',
      limit: 3,
    });
  });

  it('深度边界：父在 maxDepth 之上更拦（传多大都不放 —— 硬上限）', () => {
    expect(checkFanout({ depthOfParent: 9, activeSiblingsOfParent: 0 }, DEFAULTS)).toEqual({
      action: 'block',
      reason: 'depth',
      limit: 3,
    });
  });

  it('并发边界：兄弟 = maxFanoutPerLevel - 1 放行 —— 放行后恰 maxFanoutPerLevel 个', () => {
    expect(checkFanout({ depthOfParent: 0, activeSiblingsOfParent: 7 }, DEFAULTS)).toEqual({
      action: 'allow',
    });
  });

  it('并发边界：兄弟 = maxFanoutPerLevel 拦截 —— 再挂就超；limit 报并发上限', () => {
    expect(checkFanout({ depthOfParent: 0, activeSiblingsOfParent: 8 }, DEFAULTS)).toEqual({
      action: 'block',
      reason: 'fanout',
      limit: 8,
    });
  });

  it('并发边界：兄弟 > maxFanoutPerLevel 同样拦截（不会发生，防御式口径）', () => {
    expect(checkFanout({ depthOfParent: 0, activeSiblingsOfParent: 12 }, DEFAULTS)).toEqual({
      action: 'block',
      reason: 'fanout',
      limit: 8,
    });
  });

  it('优先级：深度与并发都超时报 depth（深度先判 —— 树的位置错了，先砍位置）', () => {
    expect(checkFanout({ depthOfParent: 3, activeSiblingsOfParent: 8 }, DEFAULTS)).toEqual({
      action: 'block',
      reason: 'depth',
      limit: 3,
    });
  });

  it('自定义上限：maxDepth=2 / maxFanoutPerLevel=1 时按给的判，不吃缺省', () => {
    const limits = { maxDepth: 2, maxFanoutPerLevel: 1 };
    expect(checkFanout({ depthOfParent: 1, activeSiblingsOfParent: 0 }, limits)).toEqual({
      action: 'allow',
    });
    expect(checkFanout({ depthOfParent: 2, activeSiblingsOfParent: 0 }, limits)).toEqual({
      action: 'block',
      reason: 'depth',
      limit: 2,
    });
    expect(checkFanout({ depthOfParent: 0, activeSiblingsOfParent: 1 }, limits)).toEqual({
      action: 'block',
      reason: 'fanout',
      limit: 1,
    });
  });
});

describe('missionTreeDepth（深度回溯：根 = 0，坏档不猜）', () => {
  const missions = (list: readonly { readonly id: string; readonly parentId?: string | null }[]): readonly FanoutTreeMission[] =>
    list;

  it('根任务（无 parentId）= 0；parentId 为 null / 空串同根', () => {
    expect(missionTreeDepth(missions([{ id: 'm0' }]), 'm0')).toBe(0);
    expect(missionTreeDepth(missions([{ id: 'm0', parentId: null }]), 'm0')).toBe(0);
    expect(missionTreeDepth(missions([{ id: 'm0', parentId: '' }]), 'm0')).toBe(0);
  });

  it('链式加深：根 → 子 → 孙 = 2（逐级 +1）', () => {
    expect(
      missionTreeDepth(
        missions([
          { id: 'root', parentId: null },
          { id: 'child', parentId: 'root' },
          { id: 'grand', parentId: 'child' },
        ]),
        'grand'
      )
    ).toBe(2);
  });

  it('不在名册 ⇒ null', () => {
    expect(missionTreeDepth(missions([{ id: 'm0' }]), 'ghost')).toBeNull();
  });

  it('链断了（parentId 指着不存在的任务）⇒ null', () => {
    expect(missionTreeDepth(missions([{ id: 'm0', parentId: 'ghost' }]), 'm0')).toBeNull();
  });

  it('成环 ⇒ null（防环：链上最多走 missions.length 步）', () => {
    expect(
      missionTreeDepth(
        missions([
          { id: 'a', parentId: 'b' },
          { id: 'b', parentId: 'a' },
        ]),
        'a'
      )
    ).toBeNull();
  });

  it('终态与否不影响深度（深度是结构事实；终态任务照样当父节点算深度）', () => {
    expect(
      missionTreeDepth(
        missions([
          { id: 'root' },
          { id: 'child', parentId: 'root' },
        ]),
        'child'
      )
    ).toBe(1);
  });
});

describe('activeFanoutSiblings（活跃兄弟计数：终态不占额度）', () => {
  const task = (missionId: string | null | undefined, status: string): FanoutTreeTask => ({
    missionId,
    status,
  });

  it('只数挂在 missionId 名下且相位未收尾的', () => {
    const tasks = [
      task('m0', 'queued'),
      task('m0', 'in_progress'),
      task('m1', 'queued'), // 别家的不算
      task(null, 'queued'), // 没挂父的不算
      task(undefined, 'queued'), // 同上
    ];
    expect(activeFanoutSiblings(tasks, 'm0')).toBe(2);
  });

  it('终态三态（completed / failed / cancelled）不计入', () => {
    const tasks = [
      task('m0', 'completed'),
      task('m0', 'failed'),
      task('m0', 'cancelled'),
      task('m0', 'queued'),
    ];
    expect(activeFanoutSiblings(tasks, 'm0')).toBe(1);
  });

  it('空清单 / 全终态 ⇒ 0', () => {
    expect(activeFanoutSiblings([], 'm0')).toBe(0);
    expect(activeFanoutSiblings([task('m0', 'completed')], 'm0')).toBe(0);
  });
});

describe('fanoutTreeFacts（入队口一次取齐两条事实）', () => {
  it('父深度与活跃兄弟数一次给全', () => {
    const missions: readonly FanoutTreeMission[] = [
      { id: 'root' },
      { id: 'child', parentId: 'root' },
    ];
    const tasks: readonly FanoutTreeTask[] = [
      { missionId: 'child', status: 'queued' },
      { missionId: 'child', status: 'completed' },
      { missionId: 'root', status: 'queued' },
    ];
    expect(fanoutTreeFacts(missions, tasks, 'child')).toEqual({
      depthOfParent: 1,
      activeSiblingsOfParent: 1,
    });
    expect(fanoutTreeFacts(missions, tasks, 'root')).toEqual({
      depthOfParent: 0,
      activeSiblingsOfParent: 1,
    });
  });

  it('父任务不在名册 / 深度数不出来 ⇒ null（调用方不设闸）', () => {
    expect(fanoutTreeFacts([{ id: 'm0' }], [], 'ghost')).toBeNull();
    expect(fanoutTreeFacts([{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }], [], 'a')).toBeNull();
  });
});

describe('resolveFanoutLimits（A2 风格的策略读取口：缺省 → 基线 → 逐池）', () => {
  it('无策略 / 策略无 fanout 段 ⇒ 缺省上限', () => {
    expect(resolveFanoutLimits(null)).toEqual(DEFAULT_FANOUT_LIMITS);
    expect(resolveFanoutLimits(undefined)).toEqual(DEFAULT_FANOUT_LIMITS);
    expect(resolveFanoutLimits({})).toEqual(DEFAULT_FANOUT_LIMITS);
    expect(resolveFanoutLimits({ fanout: undefined })).toEqual(DEFAULT_FANOUT_LIMITS);
  });

  it('fanout 段基线覆盖（没写 byPool = 基线对全部池生效）', () => {
    expect(resolveFanoutLimits({ fanout: { maxDepth: 2, maxFanoutPerLevel: 4 } })).toEqual({
      maxDepth: 2,
      maxFanoutPerLevel: 4,
    });
    expect(
      resolveFanoutLimits({ fanout: { maxDepth: 2, maxFanoutPerLevel: 4 } }, ['local', 'cloud'])
    ).toEqual({ maxDepth: 2, maxFanoutPerLevel: 4 });
  });

  it('byPool 命中提示里的第一个池（提示次序 = 池偏好次序）', () => {
    const policy: FanoutPolicySource = {
      fanout: {
        maxDepth: 3,
        maxFanoutPerLevel: 8,
        byPool: {
          cloud: { maxDepth: 5, maxFanoutPerLevel: 16 },
          local: { maxDepth: 2, maxFanoutPerLevel: 2 },
        },
      },
    };
    expect(resolveFanoutLimits(policy, ['cloud'])).toEqual({ maxDepth: 5, maxFanoutPerLevel: 16 });
    expect(resolveFanoutLimits(policy, ['local', 'cloud'])).toEqual({ maxDepth: 2, maxFanoutPerLevel: 2 });
    expect(resolveFanoutLimits(policy, ['cloud', 'local'])).toEqual({ maxDepth: 5, maxFanoutPerLevel: 16 });
  });

  it('提示都没命中 byPool / 无提示 ⇒ 基线', () => {
    const policy: FanoutPolicySource = {
      fanout: {
        maxDepth: 3,
        maxFanoutPerLevel: 8,
        byPool: { cloud: { maxDepth: 5, maxFanoutPerLevel: 16 } },
      },
    };
    expect(resolveFanoutLimits(policy)).toEqual({ maxDepth: 3, maxFanoutPerLevel: 8 });
    expect(resolveFanoutLimits(policy, ['local'])).toEqual({ maxDepth: 3, maxFanoutPerLevel: 8 });
    expect(resolveFanoutLimits(policy, [null, undefined, ''])).toEqual({ maxDepth: 3, maxFanoutPerLevel: 8 });
  });

  it('不认原型链键（constructor 等自有键之外的不算覆盖）', () => {
    const byPool = { cloud: { maxDepth: 5, maxFanoutPerLevel: 16 } } as Record<string, { maxDepth: number; maxFanoutPerLevel: number }>;
    const policy: FanoutPolicySource = { fanout: { maxDepth: 3, maxFanoutPerLevel: 8, byPool } };
    expect(resolveFanoutLimits(policy, ['constructor'])).toEqual({ maxDepth: 3, maxFanoutPerLevel: 8 });
  });
});
