/**
 * 文件职责：调度策略的差异清单 —— diffPolicy(before, after) 逐字段列出「改了什么」，给副驾看
 *   （改之前引擎回显 diff，DESIGN §6），也是审计行里 diff 字段的内容。纯函数、零 IO。
 * 输入：改之前与改之后的两份策略。
 * 输出：DispatchPolicyChange[] —— 每条带字段路径、变更种类（added / removed / changed）与前后值。
 * 禁止事项：
 *   1. 碰 IO / 时钟 —— 同样的两份策略必得同一份清单（顺序也固定）；
 *   2. 把「只是键的书写顺序变了」算成变更 —— 表按码点序比较，数组（池顺序）才看先后；
 *   3. 做业务判断（这次改动好不好、合不合规）—— 那是 validatePolicy 与人的事，这里只陈述差异。
 */

import {
  DISPATCH_POLICY_BUDGET_FIELDS,
  DISPATCH_POLICY_FANOUT_FIELDS,
  DISPATCH_POLICY_MISSION_WIP_FIELDS,
  DISPATCH_POLICY_POOL_FIELDS,
  DISPATCH_POLICY_PRIORITY_FIELDS,
  DISPATCH_POLICY_RESERVE_FIELDS,
  DISPATCH_POLICY_TIER_FLOOR_FIELDS,
  DISPATCH_POLICY_TOP_LEVEL_FIELDS,
  isPolicyRecord,
  orderedPolicyKeys,
  policyHasOwn,
} from './internal';
import type { DispatchPolicy } from './types';

/** 变更种类：新增（before 没有这个键）/ 删除（after 没有）/ 改值。 */
export type DispatchPolicyChangeKind = 'added' | 'removed' | 'changed';

/** 一处变更。 */
export interface DispatchPolicyChange {
  /**
   * 字段路径，相对策略根（与 validatePolicy 的问题路径同一写法），如 weights.glm、
   * pools.plan-b、pools.local.concurrency、priority.default。
   */
  readonly path: string;
  readonly kind: DispatchPolicyChangeKind;
  /** 改之前的值（kind 为 added 时没有这个键）。 */
  readonly before?: unknown;
  /** 改之后的值（kind 为 removed 时没有这个键）。 */
  readonly after?: unknown;
}

/** JSON 值的深比较（数组看先后，对象只看键值对、不看键序）。 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (isPolicyRecord(a) && isPolicyRecord(b)) {
    const keysOfA = Object.keys(a);
    const keysOfB = Object.keys(b);
    if (keysOfA.length !== keysOfB.length) return false;
    return keysOfA.every((key) => policyHasOwn(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

/** 这个路径上的对象按哪张字段清单排（与落盘键序同一口径）；表（池名 / 类别名为键）没有清单 ⇒ 按码点序。 */
function fieldOrderFor(path: string): readonly string[] {
  if (path === '') return DISPATCH_POLICY_TOP_LEVEL_FIELDS;
  if (path === 'priority') return DISPATCH_POLICY_PRIORITY_FIELDS;
  if (path === 'tierFloor') return DISPATCH_POLICY_TIER_FLOOR_FIELDS;
  if (path === 'fanout') return DISPATCH_POLICY_FANOUT_FIELDS;
  if (path === 'missionWip') return DISPATCH_POLICY_MISSION_WIP_FIELDS;
  if (path.startsWith('pools.')) return DISPATCH_POLICY_POOL_FIELDS;
  if (path.startsWith('reserve.')) return DISPATCH_POLICY_RESERVE_FIELDS;
  if (path.startsWith('budgets.')) return DISPATCH_POLICY_BUDGET_FIELDS;
  return [];
}

function childPath(parentPath: string, key: string): string {
  return parentPath === '' ? key : `${parentPath}.${key}`;
}

/** 递归比较两个值，把变更追加到 out。 */
function diffValue(path: string, before: unknown, after: unknown, out: DispatchPolicyChange[]): void {
  if (isPolicyRecord(before) && isPolicyRecord(after)) {
    const order = fieldOrderFor(path);
    const beforeKeys = orderedPolicyKeys(before, order);
    const afterKeys = orderedPolicyKeys(after, order);
    for (const key of beforeKeys) {
      const keyPath = childPath(path, key);
      if (!policyHasOwn(after, key)) {
        out.push({ path: keyPath, kind: 'removed', before: before[key] });
        continue;
      }
      diffValue(keyPath, before[key], after[key], out);
    }
    for (const key of afterKeys) {
      if (policyHasOwn(before, key)) continue;
      out.push({ path: childPath(path, key), kind: 'added', after: after[key] });
    }
    return;
  }
  if (!deepEqual(before, after)) {
    out.push({ path, kind: 'changed', before, after });
  }
}

/**
 * 逐字段的变更清单。
 * - 固定结构的对象按声明顺序逐字段下钻（version → pools → priority → …）；
 * - 表（pools / priority.byKind / reserve / weights / budgets）按键码点序，整条新增 / 删除算一条，两边都有的再下钻；
 * - 数组与标量整体比较：池顺序调换了算 priority.default 一条 changed。
 * 两份策略相同 ⇒ 空清单。顺序固定：同样的输入必得同样的清单。
 */
export function diffPolicy(
  before: DispatchPolicy,
  after: DispatchPolicy
): readonly DispatchPolicyChange[] {
  const changes: DispatchPolicyChange[] = [];
  if (isPolicyRecord(before) && isPolicyRecord(after)) {
    diffValue('', before, after, changes);
  } else {
    changes.push({ path: 'policy', kind: 'changed', before, after });
  }
  return changes;
}
