/**
 * 文件职责：熔断冷却到期后的**派单前置探针**（纯决策层，@since mission_1798208597515_20 · R1）。
 *
 * ============ 背景（2026-12-25 两度烧损实证）============
 *   - 20:20:17 窗口翻新点前探派 429；22:20 R4（task_1798208031343_10）首派 429 进延后档。
 *   - epoch 教训：`cooldownUntil` 到期 ≠ 配额恢复 —— Token Plan 5h 滚动窗口的
 *     **边界翻新点**才可靠。
 *   - 猜测口径被实证否掉：冷却点到期那一刻通道仍标不可用（`unavailable=true` 或
 *     `lastHeartbeatOk=false`）⇒ 上游 5h 滚动窗口没翻新 ⇒ 首个真实派单烧 1 次 429 才发现。
 *
 * ============ 探针语义（R1 验收口径）============
 *   冷却到期但通道仍标不可用 ⇒ 派单受理面在放行真实任务前先打一次 **1-token 探针**：
 *   - 探针成功 ⇒ 放行派单；
 *   - 探针失败 ⇒ 任务留在延后档，deferred 死因 `probe_failed:<reason>`，冷却顺延；
 *   - 通道健康（`lastHeartbeatOk === true` 且未标 unavailable）或仍在冷却期内
 *     ⇒ **不触发探针**，零开销直走既有路径。
 *
 * ============ 边界纪律 ============
 *   - 纯决策层：**不 spawn 进程** —— 真调用经 {@link RateLimitProbeExecutor} 注入；
 *   - **只加前置门信号**：不改既有熔断器对外语义与冷却计算 ——
 *     {@link decideRateLimitProbe} 只读输入、不写状态；
 *   - 冷却顺延沿用既有退避节奏（默认窗口 × 退避倍数、受上限封顶，
 *     与 {@link ./rate-limit-breaker} 的 `resolveQuotaRecovery` 同构），
 *     不发明新参数。
 *
 * @since mission_1798208597515_20
 */

import type { ChannelHeartbeatState } from '../channel-heartbeat';
import type { RateLimitKind, TransportErrorCode } from './transport';

// ============================================================================
// 常量（与本域既有常量并列）
// ============================================================================

/**
 * 探针失败的死因前缀：deferred 死因写成 `probe_failed:<reason>`。
 *
 * why 常量而非散写字面量：**词表只有一份** —— 实现与四条测试钉住同一个串，
 *   读口按它 grep「探针死因」时口径唯一。
 */
export const RATE_LIMIT_PROBE_FAILURE_PREFIX = 'probe_failed:';

/**
 * 前置探针 executor 的**缺省有界等待上限**（ms）。
 *
 * why 60s：与既有熔断器心跳探测的等待上限（`RATE_LIMIT_HEARTBEAT_TIMEOUT_MS`）同档 ——
 *   探针是心跳的**需求驱动提前量**，不是另一种更长等待；不发明新节奏。
 */
export const RATE_LIMIT_PROBE_DEFAULT_TIMEOUT_MS = 60_000;

// ============================================================================
// 输入快照（探针判定要看的全部通道事实）
// ============================================================================

/**
 * 前置探针判定用的**通道观察态快照**（判定只认这份输入 —— 派单受理面在裁定时刻
 *   从熔断器读口抄一份进来，不回调熔断器）。
 *
 * why 用 {@link ChannelHeartbeatState} 的两格：观察态三档与 `lastHeartbeatOk`
 *   的**词表同源** —— 判定不发明新的状态字段。
 */
export type RateLimitProbeChannelState = Pick<
  ChannelHeartbeatState,
  'observation' | 'lastHeartbeatOk'
>;

// ============================================================================
// executor 端口与回执
// ============================================================================

/**
 * 探针 executor 的回执（与车道预热 `LaneWarmupOutcome` 同构、字段更窄）。
 *
 *   - `attempted`：这一轮有没有真的发过探针；
 *   - `ok`：探针是否拿到回复（1-token 级成功）；
 *   - `elapsedMs`：实耗（ms）；
 *   - `reason`：失败原因（一行人话；成功时不设）—— deferred 死因拼成
 *     `probe_failed:<reason>`；
 *   - `errorCode` / `rateLimitKind`：本轮 executor 实际收到的结构化错误证据；
 *     成功、非错误终态与旧调用方不设，接线层不得拿历史准入分类代填。
 */
export interface RateLimitProbeOutcome {
  readonly attempted: boolean;
  readonly ok: boolean;
  readonly elapsedMs: number;
  readonly reason?: string;
  readonly errorCode?: TransportErrorCode;
  readonly rateLimitKind?: RateLimitKind;
}

/** executor 的入参：有界等待上限（executor 内部自管中止，本模块不 spawn 进程）。 */
export interface RateLimitProbeExecutorOptions {
  readonly timeoutMs?: number;
}

/**
 * 探针 executor 端口（**真调用**从这里注入 —— 本模块不 spawn 进程）。
 *
 * why 单方法端口：与车道预热 `LaneWarmupTransport` 同构 —— 复用车道预热/
 *   复探的代码路径时，executor 侧直接走既有「spawn + 事件判成败」口径。
 *
 * why 永远 resolve：探针失败**不许**把派单链带崩（executor 抛错由接线层收口）。
 */
export type RateLimitProbeExecutor = (
  options?: RateLimitProbeExecutorOptions
) => Promise<RateLimitProbeOutcome>;

// ============================================================================
// 前置门：要不要探（纯函数 —— 四条验收钉的前两条在这里判）
// ============================================================================

/** 前置门的裁定（三态 —— R1 验收口径的「探 / 不探」二分再加可审计的死因）。 */
export type RateLimitProbeGate =
  /** 通道健康（心跳成功态）⇒ 不探，零开销直走既有路径。 */
  | 'skip_healthy'
  /** 仍在冷却期内 ⇒ 不探，零开销直走既有路径（既有冷却语义一字不改）。 */
  | 'skip_cooldown'
  /** 冷却到期且通道仍标不可用 ⇒ 先打一次 1-token 探针再放行。 */
  | 'probe_now';

/** 前置门判定的入参（全部只读）。 */
export interface RateLimitProbeGateInput {
  /** 当前时刻（ms；调用方注入）。 */
  readonly now: number;
  /** 通道冷却点（ms 绝对时刻；0 = 没有冷却）。 */
  readonly cooldownUntil: number;
  /** 通道观察态快照（熔断器读口在裁定时刻的投影；没给 = 视作健康）。 */
  readonly channel?: RateLimitProbeChannelState | null;
}

/**
 * 判「冷却到期但通道仍标不可用」⇒ 要不要前置探针（**纯函数**，只读不写）。
 *
 * 口径（与 R1 验收四钉一一对应）：
 *   - 通道健康（观察态 healthy 且 `lastHeartbeatOk === true`，或快照缺失）⇒ `skip_healthy`
 *     （健康态零探针开销直走既有路径）；
 *   - 仍在冷却期内（`now < cooldownUntil`）⇒ `skip_cooldown`（冷却语义一字不改）；
 *   - 其余（冷却到期 + 观察态 degraded/unavailable 或 `lastHeartbeatOk` 非 true）
 *     ⇒ `probe_now`。
 *
 * why「lastHeartbeatOk 非 true 就算不可用」：null（从没探过）也是「没有健康证据」——
 *   前置探针赌的是**上游已恢复**，没有健康证据就不该赌（宁窄勿宽）。
 */
export function decideRateLimitProbe(input: RateLimitProbeGateInput): RateLimitProbeGate {
  const observation = input.channel?.observation ?? 'healthy';
  const lastHeartbeatOk = input.channel?.lastHeartbeatOk ?? null;
  const healthy = observation === 'healthy' && lastHeartbeatOk === true;
  if (healthy) return 'skip_healthy';
  if (input.now < input.cooldownUntil) return 'skip_cooldown';
  return 'probe_now';
}

// ============================================================================
// 探针回执的处置（纯函数 —— 失败 ⇒ 延后档死因 + 冷却顺延）
// ============================================================================

/** 探针回执的处置：放行（探针成功）或留延后档（探针失败）。 */
export type RateLimitProbeDisposition =
  | { readonly action: 'proceed'; readonly outcome: RateLimitProbeOutcome }
  | {
      readonly action: 'defer';
      /** deferred 事件带的死因：`probe_failed:<reason>`（词表见 {@link RATE_LIMIT_PROBE_FAILURE_PREFIX}）。 */
      readonly failureCode: string;
      /** 冷却顺延的时长（ms；沿用既有退避节奏，受上限封顶）。 */
      readonly extendCooldownMs: number;
      /** 顺延后的冷却点（ms 绝对时刻）。 */
      readonly cooldownUntil: number;
      /** 一行人话（写日志 / 检查点备注）。 */
      readonly detail: string;
      readonly outcome: RateLimitProbeOutcome;
    };

/** 处置判定的入参（探针失败的冷却顺延口径全部显式注入 —— 不发明新参数）。 */
export interface RateLimitProbeDispositionInput {
  /** 探针回执（executor 的产出）。 */
  readonly outcome: RateLimitProbeOutcome;
  /** 当前时刻（ms；调用方注入）。 */
  readonly now: number;
  /** 顺延前的冷却点（ms 绝对时刻）。 */
  readonly cooldownUntil: number;
  /** 顺延的基准窗口（ms；调用方传既有退避档 —— 缺省 60s，见 {@link probeCooldownExtensionMs}）。 */
  readonly baseCooldownMs?: number;
  /** 顺延的上限（ms；缺省 30 分钟，与既有 `RATE_LIMIT_MAX_COOLDOWN_MS` 同档）。 */
  readonly maxCooldownMs?: number;
  /** 退避倍数（缺省 2，与既有 `RATE_LIMIT_QUOTA_BACKOFF_MULTIPLIER` 同档）。 */
  readonly backoffMultiplier?: number;
  /** 连续探针失败次数（≥ 1；第 1 次 = 刚失败）。 */
  readonly failures: number;
}

/**
 * 探针失败的**冷却顺延**时长（纯函数）：
 *   `min(base × multiplier^(failures-1), max)` —— 与既有退避节奏同构（有界、不发明新参数）。
 *
 * 缺省档（调用方没给时）：
 *   - 基准窗 60s（与既有 `RATE_LIMIT_HEARTBEAT_TIMEOUT_MS` 同档 —— 探针是心跳的
 *     需求驱动提前量，顺延也从这一档起步）；
 *   - 上限 30 分钟（与既有 `RATE_LIMIT_MAX_COOLDOWN_MS` 同档 —— 有界封顶）；
 *   - 倍数 2（与既有 `RATE_LIMIT_QUOTA_BACKOFF_MULTIPLIER` 同档）。
 */
function probeCooldownExtensionMs(input: {
  readonly baseCooldownMs?: number;
  readonly maxCooldownMs?: number;
  readonly backoffMultiplier?: number;
  readonly failures: number;
}): number {
  const base = Math.max(0, input.baseCooldownMs ?? RATE_LIMIT_PROBE_DEFAULT_TIMEOUT_MS);
  const max = Math.max(base, input.maxCooldownMs ?? 30 * 60_000);
  const multiplier = Math.max(1, input.backoffMultiplier ?? 2);
  const grown = base * multiplier ** Math.max(0, input.failures - 1);
  return Math.min(grown, max);
}

/**
 * 探针回执 ⇒ 处置（**纯函数**）。
 *
 * 口径：
 *   - 探针成功（`outcome.ok === true`）⇒ `proceed`（放行派单）；
 *   - 探针失败 ⇒ `defer`：任务留在延后档，死因 `probe_failed:<reason>`，
 *     冷却顺延（基准窗口 × 退避倍数，受上限封顶 —— 既有退避节奏，不发明新参数）。
 *
 * why 顺延的锚点是**此刻**而不是旧冷却点：旧冷却点已经到期（正是这次探针的触发条件），
 *   拿它当锚会算出 0 顺延 ⇒ 立刻再撞一次上游 —— 与「顺延冷却」的语义相反。
 */
export function handleRateLimitProbeOutcome(
  input: RateLimitProbeDispositionInput
): RateLimitProbeDisposition {
  if (input.outcome.ok) return { action: 'proceed', outcome: input.outcome };
  const reason = input.outcome.reason ?? '未知原因';
  const failureCode = `${RATE_LIMIT_PROBE_FAILURE_PREFIX}${reason}`;
  const extendCooldownMs = probeCooldownExtensionMs(input);
  return {
    action: 'defer',
    failureCode,
    extendCooldownMs,
    cooldownUntil: input.now + extendCooldownMs,
    detail: `前置探针失败，顺延冷却 ${extendCooldownMs}ms：${reason}`,
    outcome: input.outcome,
  };
}
