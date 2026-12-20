import { defaultPolicy } from '../defaults';
import { poolUsageClassOf } from '../usage-class';

describe('调度策略 · 池用途缺省与覆盖', () => {
  it('kimi 缺省 pinned-only，其余池缺省 standard，三类均可由 pools.*.usageClass 覆盖', () => {
    const policy = {
      ...defaultPolicy(),
      pools: {
        kimi: { modelFamilies: ['kimi'], concurrency: 1 },
        minimax: { modelFamilies: ['minimax'], concurrency: 1 },
        dsh: { modelFamilies: ['glm'], concurrency: 1, usageClass: 'vision-review' as const },
        glm: { modelFamilies: ['glm'], concurrency: 1, usageClass: 'pinned-only' as const },
      },
    };
    expect(poolUsageClassOf('kimi', policy)).toBe('pinned-only');
    expect(poolUsageClassOf('minimax', policy)).toBe('standard');
    expect(poolUsageClassOf('dsh', policy)).toBe('vision-review');
    expect(poolUsageClassOf('glm', policy)).toBe('pinned-only');
    expect(poolUsageClassOf('kimi', {
      ...policy,
      pools: { ...policy.pools, kimi: { ...policy.pools.kimi, usageClass: 'standard' as const } },
    })).toBe('standard');
  });
});
