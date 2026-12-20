/**
 * 文件职责：**拉取保留槽**（R4「派单式 C−N」口径）的缺省值与纯读口 ——
 *   「这一拍生效的保留槽数 N 是多少」。
 *
 * 输入：此刻生效的策略（`DispatchPolicy.pullReserveSlots`）+ 可选的运行期覆盖值。
 * 输出：非负整数 N（缺省 {@link DEFAULT_PULL_RESERVE_SLOTS} = 1；配 0 = 关闭保留）。
 * 禁止事项：
 *   1. 在这里判池容量 —— 那是 core/dispatch/match.ts 的池容量门（`poolGate`）的事；
 *      这里只回答「N 是多少」，判据只有一处。
 *   2. 改策略 —— 本模块是**纯读口**（只读不写）。以前服务层那个 `withPullReserveSlots`
 *      一边读一边**改**策略（把 N 加进每个池的 concurrency）⇒ 那不是「保留」，是「扩容」：
 *      池的总容量口径被悄悄改掉，派单式与拉取式都能用到那 N 个位。
 *      R4 起池容量门自己按「C−N」算那把尺，服务层只把 N 读出来递给它。
 *   3. 碰 IO / 时钟 —— core 是零 IO 纯逻辑层（架构铁律 LAW-2）。
 */

import type { DispatchPolicy } from './types';

/**
 * 拉取保留槽的**缺省数**（每个池给拉取式保底留的并发位）。
 *
 * why 缺省是 1 而不是 0：池的并发额度是一池总账，派单式（push，角色直派）把在办占满时，
 *   拉取式（pull，待领池）结构性饿死（2026-12-20 试点实证：WIP 4/4 全被 push 占满）。
 *   缺省 1 = 每个池至少给拉取式留一位。配 0 = 关闭保留（派单式与拉取式同用 C）。
 */
export const DEFAULT_PULL_RESERVE_SLOTS = 1;

/**
 * 这一刻生效的保留槽数 N（纯读口；不改入参）。
 *
 * 取值次序：**运行期覆盖值 → 策略里的 `pullReserveSlots` → 缺省 1**。
 * - 运行期覆盖值（`override`）是服务层的配置面（`DispatchPumpSettings.pullReserveSlots`）：
 *   显式给了就以它为准（含显式 0 = 关闭保留）；
 * - 没给覆盖值时读策略里那一份（副驾改策略即可生效，不用改代码、不用重启）；
 * - 两处都没有 ⇒ 缺省 {@link DEFAULT_PULL_RESERVE_SLOTS}。
 *
 * 非法值不猜：不是数（NaN / 非数）⇒ 回落缺省 1；负数 ⇒ 夹到 0（= 关闭保留）；
 *   小数 ⇒ 向下取整。保留槽是「让位」而不是「扩容」，猜大了会把派单式挤没。
 */
export function pullReserveSlotsOf(policy: DispatchPolicy, override?: number): number {
  const raw = override ?? policy.pullReserveSlots ?? DEFAULT_PULL_RESERVE_SLOTS;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_PULL_RESERVE_SLOTS;
  return Math.max(0, Math.floor(raw));
}
