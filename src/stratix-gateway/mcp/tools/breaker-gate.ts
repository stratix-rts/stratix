/**
 * 文件职责：**派单受理前的熔断前置拒绝**判据（@since task_1797090875678_1）——
 *   目标角色绑定的 CLI 通道正在熔断（冷却中）时，`stratix_task_assign` 直接拒收，
 *   回 retryAfterMs（可重试的错误信封），**不建单、不起 CLI、不动编组任务相位**。
 * 输入：熔断器的只读快照（app 层 task-service 的 `rateLimitSnapshot()`）+ 目标角色的 agent kind。
 * 输出：被拒时的通道信息（进错误信封的 details）；没被拒 = null（放行）。
 * 禁止事项：
 *   1. **不改熔断判据** —— 本文件只**读**既有熔断器的投影：真正的准入裁决仍在 app 层
 *      熔断器那里做（transport spawn 前那一次 admit）。这里既不放宽也不收紧它，
 *      只是把「这条通道正在冷却」这件事在**受理前**说出来，而不是等任务建了、派了、
 *      秒失败、再把父编组任务一起带崩（2026-12-12 事故）。
 *   2. 自己维护第二份熔断态 —— 快照是唯一真相源（本文件零状态、不缓存、不另算冷却）。
 *   3. 把「没建过的通道」当成熔断 —— 快照里没有的通道 = 从没出过事，如实不拦。
 *
 * why 判据与 app 层熔断器的 `admit` 同一口径（这是**镜像**，不是第二份判据）：
 *   app 层（task-service.ts 的 admitInner）：`open` 且未到 `cooldownUntil` ⇒ 拒，
 *   `retryAfterMs = cooldownUntil - now`；到点 ⇒ 转 `half_open` 放行一次探活。
 *   本文件读的是同一份熔断器的投影（`rateLimitSnapshot()`），判据逐条对齐上面那两句。
 */

import type { TaskRateLimitSnapshot } from '../../../app/services/task-service';

/** 被拒时的通道信息（进错误信封的 details）。 */
export interface BreakerGateBlock {
  /** 通道键（配额分组 = 组内首个成员；未分组 = kind 本身）。 */
  readonly channel: string;
  /** 落在这条通道上的全部 kind（配额分组时不止一个 —— 同组共用一份配额）。 */
  readonly kinds: readonly string[];
  /** 冷却还剩多久（ms）—— 来自快照的 `cooldownUntil - now`，不是另算的。 */
  readonly retryAfterMs: number;
  /** 冷却到期时刻（ms 时间戳）。 */
  readonly cooldownUntil: number;
  /** 最近一次限流结算的分类（快照投影；没限流过 = null）。 */
  readonly rateLimitKind: string | null;
}

/**
 * 受理前的熔断前置判定 —— 命中即拒收，不命中即放行。
 *
 * 判据：
 *   - 通道 = 目标 kind 落的那条（配额分组时同组**共享**一条 ⇒ 一个成员熔断，全组拒收）；
 *   - `open` **且**冷却未过 ⇒ 拒（`retryAfterMs = cooldownUntil - now`）；
 *   - `closed` ⇒ 放行；
 *   - `half_open` ⇒ 放行（试通在途；冷却点已过，熔断器自己会放一次探活）；
 *   - `open` 但冷却已过（「陈旧 open」）⇒ 放行（出队时熔断器会转半开放行一次探活）。
 *
 * why 不拦 `half_open` 与「陈旧 open」：那两种状态下熔断器**自己**会放行一次探活
 *   （`admit`：冷却到点 ⇒ 转 `half_open` 放行）⇒ 受理前再拦一道等于把探活也堵死，
 *   通道就再也回不来了。而「冷却中的 open」是**确定**会秒失败的那一种
 *   （`admit` 直接拒、`retryAfterMs` = 剩余冷却）⇒ 受理前就该说清楚，别让它变成一颗雷。
 *
 * @param snapshot 熔断器的只读快照；缺省（宿主没挂这个口）= 放行 ——
 *   没有读口就不替熔断器说话（stdio 等宿主的行为逐字不变）。
 * @param kind 目标角色绑定的 agent kind；空 = 放行（没有 kind 就定位不到通道）。
 */
export function breakerGateBlock(
  snapshot: TaskRateLimitSnapshot | undefined,
  kind: string | null | undefined
): BreakerGateBlock | null {
  if (!snapshot || !kind) return null;
  // 通道键 = 组内首个成员 ⇒ 得按 kinds 找，不是按 key 找（未分组的通道才 key === kind）。
  const channel = snapshot.channels.find((item) => item.kinds.some((member) => member === kind));
  if (!channel) return null; // 没建过的通道 = 从没出过事 ⇒ 不拦（如实不编）。
  const view = channel.view;
  if (view.status !== 'open') return null; // closed = 通；half_open = 试通在途（见上）。
  const remaining = view.cooldownUntil - snapshot.now;
  if (remaining <= 0) return null; // 冷却已过的「陈旧 open」⇒ 熔断器自己会放一次探活 ⇒ 不拦。
  return {
    channel: channel.key,
    kinds: [...channel.kinds],
    retryAfterMs: remaining,
    cooldownUntil: view.cooldownUntil,
    rateLimitKind: view.lastKind ?? null,
  };
}
