import type { DispatchPolicy, DispatchPolicyUsageClass } from './types';

/** 池用途缺省：kimi 只接钉死任务与看图评审，其余池接普通任务。 */
export function poolUsageClassOf(pool: string, policy: DispatchPolicy): DispatchPolicyUsageClass {
  return policy.pools[pool]?.usageClass ?? (pool === 'kimi' ? 'pinned-only' : 'standard');
}
