/**
 * 文件职责：调度策略的缺省值 —— defaultPolicy()（空池的最小合法策略）与档位下限的缺省表。
 * 输入：无。
 * 输出：一份全新的、冻结的策略（每次调用各得一份，互不共享引用）。
 * 禁止事项：
 *   1. 内置任何具体池名 / 模型族 / 任务类别 —— 通用工具不内置池，池由使用者部署时写入；
 *      缺省策略里 pools / byKind / reserve / weights / budgets 全空；
 *   2. 返回共享的单例 —— 调用方拿到的是冻结快照，但每次都得是新对象，免得日后有人图省事原地改；
 *   3. 放校验或 IO —— 校验在 validate.ts，落盘在 app 层。
 */

import { freezePolicyValue } from './internal';
import {
  DISPATCH_POLICY_VERSION,
  type DispatchPolicy,
  type DispatchPolicyTierFloor,
} from './types';

/**
 * 档位下限的缺省表（DESIGN §5.3「档位够」）：简单任务谁都能领（含没评测过的未知档）；
 * 中等任务要中等或难；难任务只要难。
 */
export const DEFAULT_TIER_FLOOR: DispatchPolicyTierFloor = freezePolicyValue({
  simple: ['simple', 'medium', 'hard', 'unknown'],
  medium: ['medium', 'hard'],
  hard: ['hard'],
});

/**
 * 空池的最小合法策略：不含任何池，所以也没有顺序、保留、权重、预算可言。
 * - claimGraceMs 60 秒、unmatchedTimeoutMs 10 分钟：取自 DESIGN §6 的示例值；
 * - balance 取 cheapest-first：空策略没有任何权重，cheapest-first 是只靠 priority.default
 *   就能执行的模式；想按权重分摊的使用者自己把 balance 与 weights 一起写进来；
 * - respectPoolHint 取 false：poolHint 缺省只是建议，不当硬约束。
 */
export function defaultPolicy(): DispatchPolicy {
  return freezePolicyValue({
    version: DISPATCH_POLICY_VERSION,
    pools: {},
    priority: { default: [], byKind: {} },
    reserve: {},
    claimGraceMs: 60_000,
    balance: 'cheapest-first',
    weights: {},
    budgets: {},
    unmatchedTimeoutMs: 600_000,
    respectPoolHint: false,
    tierFloor: DEFAULT_TIER_FLOOR,
  });
}
