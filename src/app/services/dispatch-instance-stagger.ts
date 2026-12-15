/**
 * 文件职责：**跨实例的池错峰判据**（@since task_1797322410195_8 · mission_1797235013353_49）——
 *   「同一池的多实例任务错峰」的**唯一判据出处**：一个池（= 一组共用上游配额的模型通道）
 *   在**多个项目副本**之间共用一份并发额度 ⇒ 某一本副本已经把这个池占满时，
 *   别的副本要往这个池上再加活，就得**等**（错峰），而不是各算各的把共享额度烧穿。
 *
 * ============ 考据：既有单池错峰机制（不在这里另起炉灶）============
 *   ① **池的并发额度**：`DispatchPolicyPool.concurrency`（src/core/dispatch-policy/types.ts:66）
 *      ——「这个池同时最多能跑几个任务」；core 的调度泵据此判 `pool_full`
 *      （src/core/dispatch/match.ts:470：`state.capacity > 0 && state.inFlight >= state.capacity`）。
 *   ② **池的唤醒间隔（单池时间维度的错峰）**：`DispatchPolicyPool.wakeIntervalMs`
 *      （同文件 :71）+ 泵的 `pool_throttled`（src/core/dispatch/match.ts:458）——
 *      「一个池一拍只放一条」。
 *   ③ **配额/退避/熔断**：池级 `budgets.perHour`、`pool_backoff`、`pool_breaker_open`
 *      （同文件 :93 起 / match.ts:458-486）—— 上游配额与冷却也是**跨副本共享**的。
 *
 *   ★ 缺口（这就是本单补的那一块）：①②③ 全是**整份部署共用**的池级事实，
 *     而 core 泵算「这个池现在在办几个」时用的是**当前副本**的任务
 *     （src/core/dispatch/pump.ts:909-913：`inFlight` 数的是**本副本**的活）。
 *     ⇒ 副本一多，同一个池的并发额度会被**按副本各算一份**（N 本副本 ⇒ 超发 N 倍），
 *     共享配额被烧穿。**本模块把这份账按「跨实例」口径算出来**（扩 instance 维度，
 *     数据模型仍是既有那份：池 + concurrency + 在办任务，不新增策略段、不改 core）。
 *
 * ============ 判据（只有一条，逐字）============
 *   **这个池的跨实例在办合计 ≥ 它在策略里的并发上限，且此刻还有「别的副本」占着这个池
 *     ⇒ 错峰（这条先不加活，等一等）。**
 *
 *   why 要「还有别的副本占着」这个条件：单副本部署（只沙盒一本）里，这个池占满是
 *     **既有语义**（core 的 `pool_full` 在派活时判、任务照排队）——本判据不能去改它。
 *     只有当**别的副本**也在占这个池时，才谈得上「跨实例争用共享额度」。
 *     ⇒ 单副本部署的行为**逐字不变**（本模块永远放行）；多副本时才算跨实例的账。
 *   why 是「≥」而不是「>」：上限 N = 同时最多跑 N 条 ⇒ 第 N+1 条就该等（与 core 的
 *     `pool_full` 判据同一条口径：src/core/dispatch/match.ts:470）。
 *   why 跨实例而不是单实例：共享配额是**整个部署共用**的 —— 一本副本占满了，
 *     别的副本再加就是超发（这正是本单要补的缺口）。
 *   why 未知池放行、未知入队方副本也放行：不知道就不猜、不拦（fail-open：受理前的闸
 *     不把调度链打死，也不改变既有行为）。
 *
 * ============ 本模块的边界（诚实声明）============
 *   1. **这是受理前的先拒（pre-check），不是调度泵的裁决**——core 的认领 / 派活裁决
 *      一字未动（`src/core/**` 是禁改区）。它回答的是「此刻该不该往这个池上再加活」。
 *   2. **任务落在哪个池是估计值**：任务点名了池（pool_hint）就用它；没点名就按策略的
 *      缺省首选池算（`policy.priority.default[0]`）。实际派活时能力对不上会顺延到别的池
 *      ⇒ 估计可能与真实落点有偏差。**本判据按「宁可多算、别把超发当没发生」取向**：
 *      宁可多挡一次（可重试），也不放行一次真实的超发。
 *   3. **只认「点了名的池」**：没点名池的任务不进错峰判据（不知道它会去哪个池 ⇒ 不猜）。
 *   4. **已入队的存量不在判据里**：本判据看的是「此刻在办」（running / awaiting_approval）。
 *      在饱和之前入队的排队任务，仍可能被各副本的泵同时派出去（core 泵数的是本副本）
 *      ⇒ 跨实例超发在**派活侧**仍未根治（core 是禁改区）。本单补的是**受理侧**的闸。
 *
 * 输入：跨实例的在办任务事实（instanceId + pool_hint + status）+ 当前生效的调度策略。
 * 输出：逐池的跨实例用量 + 一条错峰判据结论。**纯函数、零 IO、零时钟**（core 是零 IO 铁律，
 *   app 层同款纪律：这里只算，不读盘、不取时钟）。
 */

import { poolCapacityOf } from '../../core/dispatch';
import type { DispatchPolicy } from '../../core/dispatch-policy';

/** 一条在办任务的事实（够判池错峰的那几个字段；来源 = 任务库的行）。 */
export interface PoolUsageTaskFact {
  /** 任务归属的项目实例 id（COALESCE 归一后的：旧行归默认沙盒）。 */
  readonly instanceId: string;
  /** 任务点名的池（pool_hint）；没点名 ⇒ 这个键缺省。 */
  readonly poolHint?: readonly string[];
  /** 任务相位（在办 = running / awaiting_approval；终态不进账）。 */
  readonly status: string;
}

/** 在办相位（与既有读口同一词表：listTaskPage 的 active 视图减去 queued）。 */
const IN_FLIGHT_STATUSES: readonly string[] = ['running', 'awaiting_approval'];

/** 一个池的跨实例用量。 */
export interface PoolUsage {
  /** 池名。 */
  readonly pool: string;
  /** 池的同时在办上限（策略里没配这个池 ⇒ 0 = 不限）。 */
  readonly capacity: number;
  /** 跨实例在办合计。 */
  readonly inFlight: number;
  /** 逐实例在办数（哪本副本占着这个池）。 */
  readonly byInstance: Readonly<Record<string, number>>;
}

/** 错峰判据的结论。 */
export interface StaggerVerdict {
  /** true = 可以往这个池上加活；false = 错峰（等一等）。 */
  readonly ok: boolean;
  /** 不 ok 时的原因（受控词表；ok 时缺省）。 */
  readonly reason?: 'pool_capacity_reached';
  /** 不 ok 时的一句人话（给调用方看的原因）。 */
  readonly detail?: string;
  /** 判据用到的池（ok 且池未知时为 null）。 */
  readonly pool: string | null;
  /** 该池此刻的跨实例在办数（判据的证据）。 */
  readonly inFlight: number;
  /** 其中**别的副本**占着的在办数（跨实例争用的证据；0 = 只有入队方自己占着）。 */
  readonly otherInFlight: number;
  /** 该池的并发上限（0 = 不限）。 */
  readonly capacity: number;
}

/**
 * 池的同时在办上限 —— **直接复用 core 的唯一一份口径**
 * （`poolCapacityOf`，src/core/dispatch/pump.ts）。
 *
 * why 复用而不是另写一份：池的并发额度是**既有契约**（`DispatchPolicyPool.concurrency`），
 *   另写一份就是同一口径的第二处定义（LAW-5 契约单一事实源）。
 *
 * why 第三参数传空数组（`groups = []`）：core 那份的兜底是「策略里没写这个池 ⇒ 池内各 worker
 *   记录的名额之和」—— worker 组是**调度泵的运行期事实**，app 层拿不到（本单不碰泵）；
 *   传空 ⇒ 策略没配的池容量为 0 = **不限**（fail-open：判不准就不拦）。
 */
function staggerCapacityOf(policy: DispatchPolicy, pool: string): number {
  return poolCapacityOf(pool, policy, []);
}

/**
 * 这条任务算在哪个池的账上（**估计**，口径见文件头「边界」第 2 条）。
 *
 * - 点了名（pool_hint 非空）⇒ 就用它（点名是作者显式说的意图）；
 * - 没点名 ⇒ 策略的缺省首选池（`priority.default[0]`）；连它都没有 ⇒ null（不知道，不猜）。
 */
export function taskPoolOf(
  task: Pick<PoolUsageTaskFact, 'poolHint'>,
  policy: DispatchPolicy
): string | null {
  const hinted = task.poolHint?.[0];
  if (typeof hinted === 'string' && hinted.length > 0) return hinted;
  const preferred = policy.priority?.default?.[0];
  return typeof preferred === 'string' && preferred.length > 0 ? preferred : null;
}

/**
 * 跨实例的池用量（把在办任务按池归堆，**跨实例合计**）。
 *
 * why 只数在办：终态任务不占池的并发额度（core 的 `pool_full` 判的也是在办数）。
 * why 逐实例也留着：错峰要能说清「是**哪本副本**占着这个池」——不然副驾只知道堵了，
 *   不知道该先收哪本。
 */
export function crossInstancePoolUsage(
  tasks: readonly PoolUsageTaskFact[],
  policy: DispatchPolicy
): ReadonlyMap<string, PoolUsage> {
  const inFlight = new Map<string, number>();
  const byInstance = new Map<string, Map<string, number>>();
  for (const task of tasks) {
    if (!IN_FLIGHT_STATUSES.includes(task.status)) continue;
    const pool = taskPoolOf(task, policy);
    if (pool === null) continue;
    inFlight.set(pool, (inFlight.get(pool) ?? 0) + 1);
    const perInstance = byInstance.get(pool) ?? new Map<string, number>();
    perInstance.set(task.instanceId, (perInstance.get(task.instanceId) ?? 0) + 1);
    byInstance.set(pool, perInstance);
  }
  const usage = new Map<string, PoolUsage>();
  for (const [pool, count] of inFlight) {
    usage.set(pool, {
      pool,
      capacity: staggerCapacityOf(policy, pool),
      inFlight: count,
      byInstance: Object.fromEntries([...(byInstance.get(pool) ?? new Map<string, number>())].sort(
        (left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)
      )),
    });
  }
  return usage;
}

/**
 * 错峰判据：此刻能不能往这个池上再加一条活。
 *
 * 判据（只有一条，逐字）：
 *   **跨实例在办合计 ≥ 并发上限，且此刻还有别的副本占着这个池 ⇒ 错峰（不加活，等一等）。**
 *
 * @param usage 跨实例的池用量（crossInstancePoolUsage 的产物）
 * @param policy 当前生效的调度策略（池的并发上限取自它）
 * @param pool 这条任务算在哪个池的账上（null = 不知道 ⇒ 放行，不猜）
 * @param requesterInstance 入队方所在的副本（null/缺省 = 不知道 ⇒ 放行）：
 *   用来分辨「跨实例争用」与「单副本自争用」——后者是既有语义（core 的 `pool_full`
 *   在派活时判），本判据不碰它。
 */
export function staggerVerdict(
  usage: ReadonlyMap<string, PoolUsage>,
  policy: DispatchPolicy,
  pool: string | null,
  requesterInstance: string | null = null
): StaggerVerdict {
  if (pool === null) {
    return { ok: true, pool: null, inFlight: 0, otherInFlight: 0, capacity: 0 };
  }
  const capacity = staggerCapacityOf(policy, pool);
  const current = usage.get(pool);
  const inFlight = current?.inFlight ?? 0;
  const byInstance = current?.byInstance ?? {};
  // 「别的副本占着几个」：入队方自己占的不算（那是单副本自争用，core 管）。
  // 入队方副本未知（null）⇒ 一律算 0 ⇒ 不拦（fail-open，既有行为逐字不变）。
  const otherInFlight =
    requesterInstance === null
      ? 0
      : Object.entries(byInstance).reduce(
          (sum, [instanceId, count]) => (instanceId === requesterInstance ? sum : sum + count),
          0
        );
  if (capacity <= 0 || inFlight < capacity || otherInFlight <= 0) {
    return { ok: true, pool, inFlight, otherInFlight, capacity };
  }
  const holders = Object.entries(byInstance)
    .filter(([, count]) => count > 0)
    .map(([instanceId, count]) => `${instanceId}×${count}`)
    .join('、');
  return {
    ok: false,
    reason: 'pool_capacity_reached',
    detail:
      `池「${pool}」的并发上限是 ${capacity}，此刻跨实例在办已有 ${inFlight}` +
      `（${holders}）—— 同一池的多实例任务错峰：先等这一波收尾`,
    pool,
    inFlight,
    otherInFlight,
    capacity,
  };
}
