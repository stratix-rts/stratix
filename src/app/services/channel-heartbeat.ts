/**
 * 文件职责：**通道观察态 + 心跳节奏的纯策略**（@since mission_1797720454678_8）。
 *
 * ============ 为什么要有这一层 ============
 * owner 2026-12-20 定调：通用系统**不应在通道之上再套计时逻辑去「猜」通道何时满 / 何时恢复** ——
 *   通道管理收敛为「**观察态 + 心跳**」：通道只记录**观察状态**（健康 / 异常），
 *   异常时启用心跳探测，**心跳 OK 即派活**；没有封禁 / 解禁这套语义。
 * 本文件把这套语义写成**纯函数**（零 IO、零时钟读取、零进程）：
 *   - 观察态的迁移（healthy ⇄ degraded ⇄ unavailable）；
 *   - 心跳节奏（缺省 15 / 30 分钟两档、退避有上限、连续失败达阈值 ⇒ 疑似永久不可用）。
 *
 * ============ 三档观察态 ============
 *   `healthy`    —— 最近一次心跳 OK（或这条通道从没出过事）⇒ **受理**。
 *   `degraded`   —— 最近一次证据是异常（上游拒绝 / 心跳失败）⇒ 通道状态**未知**，
 *                   等下一次心跳给证据；心跳到期时放**一路**当探针（那一路就是心跳本身）。
 *   `unavailable`—— **连续心跳失败 ≥ 阈值** ⇒ 标注「疑似永久不可用」：
 *                   一律不受理，但**心跳永不停止**（退避到上限档继续探），
 *                   恢复后撤标注回岗（并通知）。
 *
 * ============ 纪律 ============
 *   1. 本文件**不读时钟** —— 时刻一律由调用方注入（单测用可控时钟）；
 *   2. 本文件**不记状态** —— 状态的持有者是熔断器（task-service 的 createRateLimitBreaker），
 *      这里只给出「给定旧状态 + 一个事件 ⇒ 新状态」的纯函数；
 *   3. 本文件**不 spawn 进程** —— 心跳探测的执行在 task-service 的调度器里。
 */

import type { AgentKind } from '../../core/types';

// ============================================================================
// 常量
// ============================================================================

/**
 * 心跳的**缺省第一档间隔**（15 分钟）—— @since mission_1797720454678_8。
 *
 * why 15 分钟：owner 定调的缺省节奏档（15 / 30 分钟）。它替代了旧的
 *   「本地指数退避 60s → 120s → …」—— 那套是**猜**上游何时恢复；
 *   心跳是**问**上游还在不在（拿得到证据才算数）。
 */
export const CHANNEL_HEARTBEAT_BASE_INTERVAL_MS = 15 * 60_000;

/**
 * 心跳的**缺省上限档**（30 分钟）—— 退避涨到它为止（**有界**）。
 *
 * why 要上限：通道可能永久坏（凭据失效 / 账号停用）⇒ 心跳间隔不许无限增长，
 *   否则「越坏越久才探一次」会变成事实上的停止探活。
 */
export const CHANNEL_HEARTBEAT_MAX_INTERVAL_MS = 30 * 60_000;

/**
 * 心跳间隔的**退避倍数**（8）—— 与上限档共同把缺省节奏定成两档：
 *   第 1 次失败 ⇒ 15 分钟；第 2 次及以后 ⇒ min(15min × 8ⁿ, 30min) = **30 分钟**。
 *
 * why 用大倍数而不是 2：缺省只要两档（15 / 30），大倍数一步到顶；
 *   需要更细的档位时由配置面（env / 注入参数）给。
 */
export const CHANNEL_HEARTBEAT_INTERVAL_MULTIPLIER = 8;

/**
 * 连续心跳失败**多少次**后标注「疑似永久不可用」（缺省 3 次）。
 *
 * why 是 3：一次失败可能是网络抖动，两次可能是上游短时维护；
 *   三次连续失败（跨着 15 / 30 分钟两档）才够格说「这条通道大概坏了」——
 *   而标注只是**提示 + 改道**，不是终局（心跳继续探，恢复了自动回岗）。
 */
export const CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD = 3;

/**
 * 零产出判死的**通道健康账**进账阈值（缺省 3 次）—— @since task_1798549269842_121。
 *
 * what：「零产出判死」= **受理后零产出**的运营死因族（失败分类码 `idle_timeout`：
 *   空闲看门狗判死 / 空闲零产出豁免连坐到顶强制收尸 / openclaw 受理段
 *   provision_timeout 主动 fail-fast —— 死亡链 cat 不同，任务级失败码同源）。
 *   同一条通道累计这么死够阈值 ⇒ 这条车道**不再进派单均衡的候选**（挪过去就是再烧一单
 *   ⇒ 白派），心跳**继续探**（恢复即回岗）。
 *
 * why 是 3：与 {@link CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD} 同款口径 ——
 *   一次判死可能是个别单子的问题，两次可能是赶上了通道抖动的尾巴；
 *   **三单连续零产出判死**（2026-12-29 openclaw 车道真机实证：三连
 *   provision_timeout，m143/m150 连坐）才够格说「这条车道坏了」。
 *   与心跳账**同册不同格**：这个计数只进**均衡排除**的判据，
 *   不改观察态三档（unavailable 仍是心跳账专属的档），也不占失败退避档位。
 */
export const LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD = 3;

/**
 * 心跳探测的**最短间隔**（30 秒）—— @since mission_1797720454678_8。
 *
 * why 要这道地板：心跳间隔被配得很小（甚至 0）时，若照排期立刻再探，
 *   就是**探针自旋**（每次探测都真打一次上游）⇒ 白烧额度还占 CPU。
 *   地板只管**探测频率**（不影响受理判据 —— 受理看的是观察态，不是探测）。
 */
export const CHANNEL_HEARTBEAT_MIN_INTERVAL_MS = 30_000;

// ============================================================================
// 类型
// ============================================================================

/**
 * 通道的**观察态**（对外判据）—— 健康 / 异常 / 疑似永久不可用。
 *
 * why 只有三档：观察态回答的是「这条通道**现在能不能派活**」，
 *   不回答「它被关了多久」—— 后者属于封禁语义，本设计里不存在。
 */
export type ChannelObservationStatus = 'healthy' | 'degraded' | 'unavailable';

/** 心跳节奏的可调项（缺省见上面的常量）。 */
export interface ChannelHeartbeatTuning {
  /** 第一档间隔（ms）。 */
  readonly baseIntervalMs: number;
  /** 间隔上限（ms；退避涨到它为止）。 */
  readonly maxIntervalMs: number;
  /** 退避倍数（间隔 = base × multiplier^(失败次数-1)）。 */
  readonly intervalMultiplier: number;
  /** 连续失败多少次 ⇒ 标注疑似永久不可用。 */
  readonly unavailableThreshold: number;
  /**
   * 连续**零产出判死**多少次 ⇒ 派单均衡排除这条车道（@since task_1798549269842_121；
   * 缺省 {@link LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD}）。
   */
  readonly zeroOutputThreshold: number;
  /**
   * 两次探测之间的**地板**（ms）—— @since mission_1797720454678_8。
   *
   * why 独立一项：它约束的是**探测频率**（防探针自旋），
   *   与「间隔上限」（约束退避多稀）是两件事 —— 提前探也受它约束。
   */
  readonly minIntervalMs: number;
}

/** 心跳的可调项缺省值。 */
export const DEFAULT_CHANNEL_HEARTBEAT_TUNING: ChannelHeartbeatTuning = {
  baseIntervalMs: CHANNEL_HEARTBEAT_BASE_INTERVAL_MS,
  maxIntervalMs: CHANNEL_HEARTBEAT_MAX_INTERVAL_MS,
  intervalMultiplier: CHANNEL_HEARTBEAT_INTERVAL_MULTIPLIER,
  unavailableThreshold: CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD,
  zeroOutputThreshold: LANE_ZERO_OUTPUT_UNAVAILABLE_THRESHOLD,
  minIntervalMs: CHANNEL_HEARTBEAT_MIN_INTERVAL_MS,
};

/**
 * 一条通道的**心跳态**（观察态的持有者）。
 *
 * why 心跳态与「近端探测记账」分开：近端记账（谁占着试通名额）会随任务生死来去，
 *   心跳态是**观察结论**（这条通道现在什么状态）—— 两者生命周期不同，混在一份里
 *   就会出现「任务一停，观察态就跟着回健康」这种假象。
 */
export interface ChannelHeartbeatState {
  /** 观察态（healthy / degraded / unavailable）。 */
  readonly observation: ChannelObservationStatus;
  /** 下一次心跳到期时刻（ms；null = 没有排期 = 通道健康，不必探）。 */
  readonly nextHeartbeatAt: number | null;
  /** 当前档位间隔（ms）—— 最近一次排期用的那一档（读口要看得见节奏）。 */
  readonly intervalMs: number;
  /** 连续心跳失败次数（成功即清零；达阈值 ⇒ 疑似永久不可用）。 */
  readonly failures: number;
  /** 最近一次心跳探测的时刻（ms；null = 从没探过）。 */
  readonly lastHeartbeatAt: number | null;
  /** 最近一次心跳探测的结果（true = 上游有响应；null = 从没探过）。 */
  readonly lastHeartbeatOk: boolean | null;
  /** 「疑似永久不可用」的一次性通知**已发**没有（防重复打扰）。 */
  readonly unavailableNotified: boolean;
  /** 副驾传参覆盖的间隔（ms；null = 用缺省档）。 */
  readonly overrideIntervalMs: number | null;
  /**
   * 连续**零产出判死**次数（@since task_1798549269842_121）——
   * 通道健康账的另一个格子：成功心跳 / 人工复位**清零**；
   * 达阈值 ⇒ 派单均衡排除该车道（判据在消费面，见 gateway assign 与调度泵）。
   */
  readonly zeroOutputDeaths: number;
}

/** 心跳结算的结局（与熔断结算同词表：done / rate_limited / failed）。 */
export type ChannelHeartbeatOutcome = 'done' | 'rate_limited' | 'failed';

/** 心跳结算的结果：状态迁移 + 本次是否跨过了关键档（供调用方发通知）。 */
export interface ChannelHeartbeatResult {
  /** 迁移后的心跳态。 */
  readonly state: ChannelHeartbeatState;
  /** 本次结算**跨过了**「疑似永久不可用」这道档（false ⇒ 连续失败还没到阈值）。 */
  readonly becameUnavailable: boolean;
  /** 本次结算把通道**救回**健康（true ⇒ 撤标注 + 通知回岗）。 */
  readonly recovered: boolean;
}

// ============================================================================
// 纯函数
// ============================================================================

/** 造一条**健康**通道的心跳态（从没出过事 ⇒ 没有排期）。 */
export function createChannelHeartbeatState(): ChannelHeartbeatState {
  return {
    observation: 'healthy',
    nextHeartbeatAt: null,
    intervalMs: DEFAULT_CHANNEL_HEARTBEAT_TUNING.baseIntervalMs,
    failures: 0,
    lastHeartbeatAt: null,
    lastHeartbeatOk: null,
    unavailableNotified: false,
    overrideIntervalMs: null,
    zeroOutputDeaths: 0,
  };
}

/**
 * 第 n 档的心跳间隔（ms）—— `base × multiplier^(n-1)`，封顶 `maxIntervalMs`。
 *
 * why 封顶：间隔不许无限增长（否则「越坏越久才探一次」= 事实上停探）。
 * @param failures 连续失败次数（第 1 次失败 ⇒ 第 1 档）。
 */
export function heartbeatIntervalFor(
  failures: number,
  tuning: ChannelHeartbeatTuning = DEFAULT_CHANNEL_HEARTBEAT_TUNING
): number {
  const base = Math.max(0, tuning.baseIntervalMs);
  const max = Math.max(base, tuning.maxIntervalMs);
  const multiplier = Math.max(1, Math.trunc(tuning.intervalMultiplier));
  const level = Math.max(1, Math.trunc(failures));
  return Math.min(base * multiplier ** (level - 1), max);
}

/**
 * 排下一次心跳（把到期时刻推到 `at + 当前档位间隔`）。
 *
 * why 排期只认「当前档位」：档位由**连续失败次数**决定（成功清零），
 *   于是「一次成功 ⇒ 回到第一档」这件事是自然发生的，不用另设复位分支。
 *
 * why 受地板约束（`minIntervalMs`）：间隔被配成 0 时照排期就是**探针自旋**
 *   （每次探测都真打一次上游）⇒ 白烧额度还占 CPU。
 */
export function scheduleHeartbeat(
  state: ChannelHeartbeatState,
  at: number,
  tuning: ChannelHeartbeatTuning = DEFAULT_CHANNEL_HEARTBEAT_TUNING
): ChannelHeartbeatState {
  const intervalMs =
    state.overrideIntervalMs !== null
      ? Math.max(0, state.overrideIntervalMs)
      : heartbeatIntervalFor(state.failures, tuning);
  const effectiveMs = Math.max(intervalMs, Math.max(0, tuning.minIntervalMs));
  return {
    ...state,
    nextHeartbeatAt: at + effectiveMs,
    intervalMs,
  };
}

/**
 * 把通道标成**异常**（观察态 degraded）并排下一次心跳。
 *
 * why 异常时不立刻排「马上探」：刚被上游拒绝的那一刻再探一次多半还是拒绝
 *   （那是白烧一次配额）—— 排期落在**下一档**（缺省 15 分钟）。
 */
export function markDegraded(
  state: ChannelHeartbeatState,
  at: number,
  tuning: ChannelHeartbeatTuning = DEFAULT_CHANNEL_HEARTBEAT_TUNING
): ChannelHeartbeatState {
  return scheduleHeartbeat({ ...state, observation: 'degraded' }, at, tuning);
}

/**
 * 把通道标成**异常**并保证**有排期**（已排好的**不推迟**）。
 *
 * why 要「不推迟」这一档：心跳是**永不停止**的证据来源 ——
 *   若每次新证据（又一条 429）都把排期推到「再过 15 分钟」，
 *   连续的 429 会把心跳**永远推后** ⇒ 心跳事实上停了（而它恰恰是最该探的时候）。
 *   所以口径是：**没有排期才排期；已有排期就让它按原计划走**。
 *
 * @param at 这一刻（ms；调用方注入）。
 */
export function ensureHeartbeatScheduled(
  state: ChannelHeartbeatState,
  at: number,
  tuning: ChannelHeartbeatTuning = DEFAULT_CHANNEL_HEARTBEAT_TUNING
): ChannelHeartbeatState {
  // 「疑似永久不可用」**不降级**：新证据不会把标注抹掉（只有心跳成功才撤标注）。
  const degraded: ChannelHeartbeatState =
    state.observation === 'healthy' ? { ...state, observation: 'degraded' } : state;
  if (degraded.nextHeartbeatAt !== null && degraded.nextHeartbeatAt > at) return degraded;
  return scheduleHeartbeat(degraded, at, tuning);
}

/**
 * **零产出判死进账**（@since task_1798549269842_121）—— 专用窄口，与 429 的
 *   {@link ensureHeartbeatScheduled} 分开。
 *
 * 口径：
 *   - 计数 +1 **先于一切早退**：每一笔判死都要落到账上（漏一笔 = 漏一次车道故障证据）；
 *   - 观察态拉 degraded（**不动** unavailable 档 —— 那是心跳账专属）；
 *   - 排期兜底：没有**未到期**的排期才排（已有排期不推迟 —— 心跳永不停止，
 *     账满也一样，恢复路径不因账满而断）。
 *
 * why 不复用 {@link ensureHeartbeatScheduled}：那扇门同时被 429 结算走
 *   （「没排期才排期」的原语义）—— 在里面 +1，每笔限流都会给零产出账记账，
 *   两本账互不顶替的口径就破了。
 *
 * @param at 这一刻（ms；调用方注入）。
 */
export function noteZeroOutputDeathState(
  state: ChannelHeartbeatState,
  at: number,
  tuning: ChannelHeartbeatTuning = DEFAULT_CHANNEL_HEARTBEAT_TUNING
): ChannelHeartbeatState {
  const degraded: ChannelHeartbeatState =
    state.observation === 'healthy' ? { ...state, observation: 'degraded' } : state;
  const withDeaths: ChannelHeartbeatState = {
    ...degraded,
    zeroOutputDeaths: degraded.zeroOutputDeaths + 1,
  };
  if (withDeaths.nextHeartbeatAt !== null && withDeaths.nextHeartbeatAt > at) return withDeaths;
  return scheduleHeartbeat(withDeaths, at, tuning);
}

/**
 * 这条通道是不是被**零产出判死账**推到了「均衡排除」档（@since task_1798549269842_121）。
 *
 * why 单独一把尺：阈值判据只有一份（消费面 import 本文件的常量与这一条判据，
 *   不许各写一份散落漂移）。
 */
export function isLaneZeroOutputUnhealthy(
  state: Pick<ChannelHeartbeatState, 'zeroOutputDeaths'>,
  tuning: ChannelHeartbeatTuning = DEFAULT_CHANNEL_HEARTBEAT_TUNING
): boolean {
  return state.zeroOutputDeaths >= Math.max(1, tuning.zeroOutputThreshold);
}

/**
 * 心跳结算 ⇒ 新状态。
 *
 * 口径：
 *   - `done`（上游有响应）⇒ **观察态 healthy**（受理恢复）、失败计数清零、
 *     不再排期（健康就不必探）、疑似不可用的标注撤掉；
 *   - `rate_limited` / `failed` ⇒ 连续失败 +1、排下一次心跳（退避一档）；
 *     连续失败**达阈值** ⇒ 观察态 **unavailable**（疑似永久不可用），
 *     心跳**继续**（排期照旧，只是退避到上限档）。
 *
 * @param at 本次探测的时刻（ms；调用方注入）。
 */
export function applyHeartbeatResult(
  state: ChannelHeartbeatState,
  outcome: ChannelHeartbeatOutcome,
  at: number,
  tuning: ChannelHeartbeatTuning = DEFAULT_CHANNEL_HEARTBEAT_TUNING
): ChannelHeartbeatResult {
  if (outcome === 'done') {
    const recovered = state.observation !== 'healthy';
    return {
      state: {
        observation: 'healthy',
        nextHeartbeatAt: null,
        intervalMs: state.intervalMs,
        failures: 0,
        lastHeartbeatAt: at,
        lastHeartbeatOk: true,
        unavailableNotified: false,
        overrideIntervalMs: state.overrideIntervalMs,
        // 成功心跳 = 上游最新证据说这条通道能用 ⇒ 零产出判死账一并清零（车道回岗）。
        zeroOutputDeaths: 0,
      },
      becameUnavailable: false,
      recovered,
    };
  }
  const failures = state.failures + 1;
  const becameUnavailable = failures >= Math.max(1, tuning.unavailableThreshold);
  const next = scheduleHeartbeat(
    {
      ...state,
      observation: becameUnavailable ? 'unavailable' : 'degraded',
      failures,
      lastHeartbeatAt: at,
      lastHeartbeatOk: false,
    },
    at,
    tuning
  );
  return { state: next, becameUnavailable, recovered: false };
}

/**
 * 心跳**到期**没有（`at` ≥ 到期时刻 ⇒ 到期）。
 *
 * why 这样判：到期时刻是**排期**出来的（缺省 15 / 30 分钟两档），
 *   判「到期」用同一口径 —— 排期与判到期必须同源，否则会出现「排了期却永远不到期」。
 */
export function heartbeatDue(state: ChannelHeartbeatState, at: number): boolean {
  if (state.nextHeartbeatAt === null) return false;
  return at >= state.nextHeartbeatAt;
}

/** 这条通道此刻**能不能派活**（观察态健康 ⇒ 能）。 */
export function isChannelUsable(state: ChannelHeartbeatState): boolean {
  return state.observation === 'healthy';
}

/**
 * 把心跳到期时刻**提前到此刻**（副驾 / 派单需求「先探一下」）。
 *
 * why 需要：心跳节奏是缺省档（15 / 30 分钟），但派单需求不该等那么久 ——
 *   把到期时刻提前到此刻，等于「现在就探一次」，探完照旧按档位续排。
 *
 * why 受地板约束（`minIntervalMs`）：提前探是**需求驱动**的，可能连着来 ——
 *   没有地板就会变成「每个被拒的派单都立刻探一次」⇒ 探针自旋、白烧额度。
 *   地板保证两次探测之间至少隔 `minIntervalMs`。
 *
 * @returns 新状态；**排期没变**时原样返回（通道健康 ⇒ 本来就没有排期 ⇒ 无事可做）。
 */
export function requestHeartbeatNow(
  state: ChannelHeartbeatState,
  at: number,
  tuning: ChannelHeartbeatTuning = DEFAULT_CHANNEL_HEARTBEAT_TUNING
): ChannelHeartbeatState {
  if (state.nextHeartbeatAt === null) return state;
  const floor =
    state.lastHeartbeatAt === null
      ? at
      : Math.max(at, state.lastHeartbeatAt + Math.max(0, tuning.minIntervalMs));
  // 已经在更早的时候探过了 ⇒ 不动（提前探不许把排期推后）。
  if (state.nextHeartbeatAt <= floor) return state;
  return { ...state, nextHeartbeatAt: floor };
}

/**
 * 副驾传参覆盖某条通道的心跳节奏（intervalMs）。
 *
 * why 覆盖值单独存而不是直接改 baseIntervalMs：baseIntervalMs 是**全局缺省档**，
 *   覆盖是**单通道**的临时调整 —— 两者混在一起就没法「撤掉覆盖回到缺省」。
 *
 * @param intervalMs 新间隔（ms）；null = 撤掉覆盖（回到缺省档）。
 */
export function setHeartbeatIntervalOverride(
  state: ChannelHeartbeatState,
  intervalMs: number | null
): ChannelHeartbeatState {
  return { ...state, overrideIntervalMs: intervalMs };
}

/** 通道键（分组 = 组内首个成员；未分组 = kind 本身）—— 读口与通知里用的那个键。 */
export type ChannelKey = AgentKind;
