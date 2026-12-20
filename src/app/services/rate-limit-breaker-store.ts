/**
 * 文件职责：**通道观察态 + 心跳排期的持久化端口 + 纯校验**（@since task_1796755150215_15；
 *   @since mission_1797720454678_8 形状升到 v2：带观察态与心跳相位）。
 *
 * ============ 为什么要有这一层 ============
 * 通道态只在**内存 Map**里 ⇒ 进程一重启，观察态就没了：发版重启后同一条通道读口回
 *   `channels: []`，再派给它的任务照常 spawn ⇒ 立刻 429，并把挂着的编组任务打成 cancelled。
 * 本层把「上次落盘的快照」定义成一份**版本化的纯数据** + 一个最小端口：
 *   - 熔断器只在**通道态确实变了**的时候 `save`，启动时 `load` 一次；
 *   - 文件是熔断器的**快照**，不是第二个真相源 —— 裁决（admit / settle / heartbeat）永远只在熔断器里。
 *
 * ============ 记录形状（版本化） ============
 * - `version` = 2（@since mission_1797720454678_8）：多了**观察态 + 心跳相位**
 *   （`nextHeartbeatAt` / `heartbeatFailures` / `lastHeartbeatAt` / `lastHeartbeatOk` /
 *   `unavailable` / `unavailableNotified`）——
 *   这几项就是「重启后仍记得这条通道上次探到没有、什么时候该再探」的**全部**依据。
 * - **v1 快照仍读**（机械升级，不猜）：v1 的 `open` / `half_open` 一律映射成
 *   观察态 `degraded`，心跳排期取 `min(cooldownUntil, quotaProbeAt ?? cooldownUntil)`
 *   （配额通道的探测相位在 v1 里是 `quotaProbeAt`，不取它就会把长窗口通道的探测推到 5 小时后）。
 *   其余字段逐字搬运；**版本号不认识 ⇒ 整份判损坏**（返回 null，不半恢复）。
 * - 只存**异常**通道（closed = 健康 = 没有排期，不必存；全关时写空清单）。
 * - `key` 是**通道键**（分组 = 组内首个成员；未分组 = kind 本身）。快照**不存 kinds**：
 *   分组是配置、会变，恢复时一律按**当前配置**重新落位（不信任旧分组）。
 * - `cooldownUntil` 是**退避提示**（上游给的恢复时刻；@since mission_1797720454678_8 起
 *   **不参与受理裁决** —— 受理看 `nextHeartbeatAt`）。
 *
 * ============ 校验口径（parseRateLimitBreakerSnapshot） ============
 * 任一字段**形状**不合法 ⇒ **整份判损坏返回 null**（不半恢复）—— 半份快照会让人以为
 * 「该记的都记了」，实际漏了几条。唯一的例外是通道键的**取值**：`key` 只校验「是字符串」，
 * 它是不是当前认识的 agent 种类由熔断器在恢复时裁决（不认识的**跳过并记日志**，其余通道照常恢复）。
 * 纯函数、零 IO：Node 实现与单测共用同一份口径。
 */

import type { AgentKind } from '../../core/types';

import type { RateLimitKind } from './cli-transport/transport';

/** 快照版本号（形状演进靠它；v1 仍读，机械升级到 v2）。 */
export const RATE_LIMIT_BREAKER_SNAPSHOT_VERSION = 2;

/** 仍读的旧版本号（v1 = 没有观察态的那一版）。 */
export const RATE_LIMIT_BREAKER_SNAPSHOT_VERSION_V1 = 1;

/**
 * 一条通道的可持久化状态（只可能是异常通道 —— 健康通道不落盘）。
 *
 * @since mission_1797720454678_8：`nextHeartbeatAt` 与心跳计数**进了快照** ——
 *   「重启后保留观察态」靠的就是这几项。
 */
export interface RateLimitBreakerSnapshotChannel {
  /** 通道键（分组 = 组内首个成员；未分组 = kind 本身）。 */
  readonly key: AgentKind;
  readonly status: 'open' | 'half_open';
  /** 退避提示：上游给的恢复时刻（ms 绝对时刻）；**不参与受理裁决**。 */
  readonly cooldownUntil: number;
  /** 下一次心跳到期时刻（ms 绝对时刻）—— 受理判据用它。 */
  readonly nextHeartbeatAt: number;
  readonly failures: number;
  readonly quotaFailures: number;
  /** 连续心跳失败次数（达阈值 ⇒ 疑似永久不可用）。 */
  readonly heartbeatFailures: number;
  /** 最近一次心跳探测时刻（ms；0 = 从没探过）。 */
  readonly lastHeartbeatAt: number;
  /** 最近一次心跳探测结果（true = 上游有响应；null = 从没探过）。 */
  readonly lastHeartbeatOk: boolean | null;
  /** 这条通道是不是「疑似永久不可用」。 */
  readonly unavailable: boolean;
  /** 「疑似永久不可用」的一次性通知已发没有（防重复打扰）。 */
  readonly unavailableNotified: boolean;
  /** 最近一次限流结算的分类；没限流过 = null。 */
  readonly lastKind: RateLimitKind | null;
  readonly generation: number;
}

/** 熔断器的落盘快照（熔断器内存态在某一刻的投影）。 */
export interface RateLimitBreakerSnapshot {
  readonly version: 2;
  /** 写这份快照的时刻（ms；只做审计，不参与恢复裁决）。 */
  readonly savedAt: number;
  readonly channels: readonly RateLimitBreakerSnapshotChannel[];
}

/** 熔断器 ↔ 落盘之间的最小端口（同步：状态变了的那一拍就要写下去，进程随时可能被杀）。 */
export interface RateLimitBreakerPersistence {
  /** 读上次落盘的快照；文件缺失 / 损坏 / 版本不认识 ⇒ null（由实现方记日志）。 */
  load(): RateLimitBreakerSnapshot | null;
  /** 原子写（实现方保证 tmp + rename）。 */
  save(snapshot: RateLimitBreakerSnapshot): void;
}

const RATE_LIMIT_KINDS: readonly RateLimitKind[] = ['transient', 'quota_exhausted'];
const SNAPSHOT_STATUSES: readonly RateLimitBreakerSnapshotChannel['status'][] = ['open', 'half_open'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 数值字段：有限且不为负（负数 / NaN / Infinity / 非数一律不合法）。 */
function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function parseChannel(raw: unknown): RateLimitBreakerSnapshotChannel | null {
  if (!isPlainObject(raw)) return null;
  // key 只校验**类型**（字符串）：取值合不合法由熔断器在恢复时裁决（不认识的跳过并记日志）——
  //   在这里整份判损坏，会让一个旧版本才有的 kind 把其余还生效的冷却一起带走。
  if (typeof raw.key !== 'string') return null;
  if (!SNAPSHOT_STATUSES.includes(raw.status as RateLimitBreakerSnapshotChannel['status'])) return null;
  if (!isNonNegativeNumber(raw.cooldownUntil)) return null;
  if (!isNonNegativeNumber(raw.nextHeartbeatAt)) return null;
  if (!isNonNegativeNumber(raw.failures)) return null;
  if (!isNonNegativeNumber(raw.quotaFailures)) return null;
  if (!isNonNegativeNumber(raw.heartbeatFailures)) return null;
  if (!isNonNegativeNumber(raw.lastHeartbeatAt)) return null;
  if (raw.lastHeartbeatOk !== null && typeof raw.lastHeartbeatOk !== 'boolean') return null;
  if (typeof raw.unavailable !== 'boolean') return null;
  if (typeof raw.unavailableNotified !== 'boolean') return null;
  if (raw.lastKind !== null && !RATE_LIMIT_KINDS.includes(raw.lastKind as RateLimitKind)) return null;
  if (!isNonNegativeNumber(raw.generation)) return null;
  return {
    key: raw.key as AgentKind,
    status: raw.status as RateLimitBreakerSnapshotChannel['status'],
    cooldownUntil: raw.cooldownUntil,
    nextHeartbeatAt: raw.nextHeartbeatAt,
    failures: raw.failures,
    quotaFailures: raw.quotaFailures,
    heartbeatFailures: raw.heartbeatFailures,
    lastHeartbeatAt: raw.lastHeartbeatAt,
    lastHeartbeatOk: raw.lastHeartbeatOk,
    unavailable: raw.unavailable,
    unavailableNotified: raw.unavailableNotified,
    lastKind: raw.lastKind as RateLimitKind | null,
    generation: raw.generation,
  };
}

/**
 * 把未知 JSON 校验成快照（纯函数；Node 实现与单测共用同一份口径）。
 *
 * 任一字段**形状**不合法 ⇒ **整份判损坏返回 null**：
 *   不是对象 / 版本不是 1·2 / 缺字段 / status 不在 open·half_open 里 / 数值为负或非有限数 /
 *   lastKind 不在词表里 / key 不是字符串 / 同一个通道键出现两次。
 * `key` 的**取值**（是不是当前认识的 agent 种类）不在这里裁决 —— 熔断器恢复时跳过并记日志。
 * 认识之外的多余字段**不致命**（版本号才是形状演进的闸），返回的是**归一后的新对象**。
 */
export function parseRateLimitBreakerSnapshot(raw: unknown): RateLimitBreakerSnapshot | null {
  if (!isPlainObject(raw)) return null;
  if (raw.version === RATE_LIMIT_BREAKER_SNAPSHOT_VERSION_V1) {
    return upgradeV1Snapshot(raw);
  }
  if (raw.version !== RATE_LIMIT_BREAKER_SNAPSHOT_VERSION) return null;
  if (!isNonNegativeNumber(raw.savedAt)) return null;
  if (!Array.isArray(raw.channels)) return null;
  const channels: RateLimitBreakerSnapshotChannel[] = [];
  const seen = new Set<string>();
  for (const item of raw.channels) {
    const channel = parseChannel(item);
    if (channel === null) return null;
    // 同一个通道键出现两次 = 这份快照自相矛盾（熔断器一条通道只有一个态）⇒ 整份判损坏。
    if (seen.has(channel.key)) return null;
    seen.add(channel.key);
    channels.push(channel);
  }
  return {
    version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
    savedAt: raw.savedAt,
    channels,
  };
}

/**
 * v1 快照 → v2（**机械升级，不猜**）—— @since mission_1797720454678_8。
 *
 * 逐字段的对应关系：
 *   - `open` / `half_open` ⇒ 观察态 `degraded`（v1 没有观察态这一层：非 closed 就是异常）；
 *   - 心跳排期 = `min(cooldownUntil, quotaProbeAt ?? cooldownUntil)`
 *     —— v1 里配额通道的**探测相位**另存在 `quotaProbeAt` 里；不取它，
 *     重启后那条通道的下一次探测会被推到长窗口末尾（5 小时后）而不是 15 分钟后；
 *   - 连续心跳失败 = `quotaProbeFailures ?? 0`（v1 只有配额探测有失败计数）；
 *   - 其余字段（冷却提示 / 计数 / 分类 / 世代）逐字搬运。
 *
 * 任一字段形状不合法 ⇒ 整份判损坏（返回 null）—— 与 v2 同一把尺。
 */
function upgradeV1Snapshot(raw: Record<string, unknown>): RateLimitBreakerSnapshot | null {
  if (!isNonNegativeNumber(raw.savedAt)) return null;
  if (!Array.isArray(raw.channels)) return null;
  const channels: RateLimitBreakerSnapshotChannel[] = [];
  const seen = new Set<string>();
  for (const item of raw.channels) {
    if (!isPlainObject(item)) return null;
    if (typeof item.key !== 'string') return null;
    if (!SNAPSHOT_STATUSES.includes(item.status as RateLimitBreakerSnapshotChannel['status'])) return null;
    if (!isNonNegativeNumber(item.cooldownUntil)) return null;
    if (!isNonNegativeNumber(item.failures)) return null;
    if (!isNonNegativeNumber(item.quotaFailures)) return null;
    if (item.lastKind !== null && !RATE_LIMIT_KINDS.includes(item.lastKind as RateLimitKind)) return null;
    if (!isNonNegativeNumber(item.generation)) return null;
    const probeAt = item.quotaProbeAt;
    const probeFailures = item.quotaProbeFailures;
    const hasProbeAt = isNonNegativeNumber(probeAt);
    const hasProbeFailures = isNonNegativeNumber(probeFailures);
    // quotaProbeAt / quotaProbeFailures 在 v1 里是**可选**字段（只有配额通道才有）——
    //   给了就必须合法（形状不对 ⇒ 整份判损坏），没给就当没有。
    if (probeAt !== undefined && !hasProbeAt) return null;
    if (probeFailures !== undefined && !hasProbeFailures) return null;
    if (seen.has(item.key)) return null;
    seen.add(item.key);
    channels.push({
      key: item.key as AgentKind,
      status: item.status as RateLimitBreakerSnapshotChannel['status'],
      cooldownUntil: item.cooldownUntil,
      nextHeartbeatAt: hasProbeAt ? Math.min(item.cooldownUntil, probeAt) : item.cooldownUntil,
      failures: item.failures,
      quotaFailures: item.quotaFailures,
      heartbeatFailures: hasProbeFailures ? probeFailures : 0,
      lastHeartbeatAt: 0,
      lastHeartbeatOk: null,
      unavailable: false,
      unavailableNotified: false,
      lastKind: item.lastKind as RateLimitKind | null,
      generation: item.generation,
    });
  }
  return {
    version: RATE_LIMIT_BREAKER_SNAPSHOT_VERSION,
    savedAt: raw.savedAt,
    channels,
  };
}
