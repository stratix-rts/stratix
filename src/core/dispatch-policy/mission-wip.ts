/**
 * 文件职责：调度策略里的**在制上限**怎么读 —— resolveMissionWipLimit(policy, instanceId) 给出
 *   某个项目实例当前生效的在制（mission WIP）上限。纯函数、零 IO。
 * 输入：一份策略快照（policy）+ 项目实例 id。
 * 输出：在制上限（正整数）。
 * 禁止事项：
 *   1. 碰 IO / 时钟 —— 读盘在 app 层（dispatch-policy-service），这里只认一份策略快照；
 *   2. 读盘之外再藏一层缓存 —— 人手改了策略文件要立刻生效（服务每次调用都重读盘）；
 *   3. 补缺省 —— 没配这一段时回落缺省上限（DEFAULT_MISSION_WIP_LIMIT），那是**回落到缺省**，
 *      不是替策略编一个值（缺字段不补缺省的纪律）。
 *
 * 口径（task_1797184030939_47）：逐实例覆盖优先于全局 limit；都没有 = 缺省上限（2，现行为不变）。
 */

import { DEFAULT_MISSION_WIP_LIMIT } from '../types';

import { policyHasOwn } from './internal';
import type { DispatchPolicy } from './types';

/**
 * 某个项目实例当前生效的在制上限。
 *
 * - 策略里有 missionWip.byInstance[instanceId] → 用它；
 * - 否则有 missionWip.limit → 用它；
 * - 否则（策略里没有这一段 / 这一段里没有这个实例）→ 缺省上限（DEFAULT_MISSION_WIP_LIMIT = 2）。
 *
 * why 逐实例覆盖优先：副驾给某个实例单独放宽车道时，全局 limit 是「其余实例的上限」，
 *   不是「所有实例的上限」。
 */
export function resolveMissionWipLimit(policy: DispatchPolicy, instanceId: string): number {
  const section = policy.missionWip;
  if (!section) return DEFAULT_MISSION_WIP_LIMIT;
  const byInstance = section.byInstance;
  // 只认自有键：实例 id 是外部字符串，当键用时不能走原型链（'__proto__' 一类）。
  if (byInstance && policyHasOwn(byInstance, instanceId)) {
    const perInstance = byInstance[instanceId];
    if (typeof perInstance === 'number') return perInstance;
  }
  return section.limit;
}
