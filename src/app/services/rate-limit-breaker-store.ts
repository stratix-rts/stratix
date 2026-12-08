/**
 * 文件职责：**限流熔断状态的持久化端口 + 纯校验**（@since task_1796755150215_15）。
 *
 * ============ 为什么要有这一层 ============
 * 熔断器（task-service 的 createRateLimitBreaker）的通道态只在**内存 Map**里 ⇒ 进程一重启，
 * 冷却保护就没了：发版重启后同一通道读口回 `channels: []`，再派给它的任务照常 spawn ⇒
 * 立刻 429 ⇒ failed，并把挂着的编组任务打成 cancelled。
 * 本层把「上次落盘的快照」定义成一份**版本化的纯数据** + 一个最小端口：
 *   - 熔断器只在**通道态确实变了**的时候 `save`，启动时 `load` 一次；
 *   - 文件是熔断器的**快照**，不是第二个真相源 —— 裁决（admit / settle）永远只在熔断器里。
 *
 * ============ 记录形状（版本化） ============
 * - `version` 固定 1：形状演进靠版本号，旧版本文件**不猜、不自动迁移** ⇒ 读出来是 null
 *   （= 没有可恢复的状态，通道按全通启动），不假装恢复成功。
 * - 只存 `open` / `half_open` 的通道：closed = 没有熔断，不存（全关时写空清单）。
 * - `key` 是**通道键**（分组 = 组内首个成员；未分组 = kind 本身）。快照**不存 kinds**：
 *   分组是配置、会变，恢复时一律按**当前配置**重新落位（不信任旧分组）。
 * - `cooldownUntil` 是**绝对时刻**（ms 时间戳，熔断器时钟的口径）⇒ 已过期的冷却在恢复时被丢弃。
 *
 * ============ 校验口径（parseRateLimitBreakerSnapshot） ============
 * 任一字段**形状**不合法 ⇒ **整份判损坏返回 null**（不半恢复）—— 半份快照会让人以为「该封的都封了」，
 * 实际漏了几条。唯一的例外是通道键的**取值**：`key` 只校验「是字符串」，它是不是当前认识的
 * agent 种类由熔断器在恢复时裁决（不认识的**跳过并记日志**，其余通道照常恢复）——
 * 否则一次「内置 kind 改名 / 删除」会把所有还生效的冷却一起判成损坏，重启后全部放行。
 * 纯函数、零 IO：Node 实现与单测共用同一份口径。
 */

import type { AgentKind } from '../../core/types';

import type { RateLimitKind } from './cli-transport/transport';

/** 快照版本号（形状演进靠它，旧版本不猜不迁）。 */
export const RATE_LIMIT_BREAKER_SNAPSHOT_VERSION = 1;

/** 一条通道的可持久化状态（只可能是 open / half_open —— closed 不落盘）。 */
export interface RateLimitBreakerSnapshotChannel {
  /** 通道键（分组 = 组内首个成员；未分组 = kind 本身）。 */
  readonly key: AgentKind;
  readonly status: 'open' | 'half_open';
  /** 冷却到什么时候（ms 绝对时刻）。 */
  readonly cooldownUntil: number;
  readonly failures: number;
  readonly quotaFailures: number;
  /** 最近一次限流结算的分类；没限流过 = null。 */
  readonly lastKind: RateLimitKind | null;
  readonly generation: number;
}

/** 熔断器的落盘快照（熔断器内存态在某一刻的投影）。 */
export interface RateLimitBreakerSnapshot {
  readonly version: 1;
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
  if (!isNonNegativeNumber(raw.failures)) return null;
  if (!isNonNegativeNumber(raw.quotaFailures)) return null;
  if (raw.lastKind !== null && !RATE_LIMIT_KINDS.includes(raw.lastKind as RateLimitKind)) return null;
  if (!isNonNegativeNumber(raw.generation)) return null;
  return {
    key: raw.key as AgentKind,
    status: raw.status as RateLimitBreakerSnapshotChannel['status'],
    cooldownUntil: raw.cooldownUntil,
    failures: raw.failures,
    quotaFailures: raw.quotaFailures,
    lastKind: raw.lastKind as RateLimitKind | null,
    generation: raw.generation,
  };
}

/**
 * 把未知 JSON 校验成快照（纯函数；Node 实现与单测共用同一份口径）。
 *
 * 任一字段**形状**不合法 ⇒ **整份判损坏返回 null**（不半恢复）：
 *   不是对象 / 版本不是 1 / 缺字段 / status 不在 open·half_open 里 / 数值为负或非有限数 /
 *   lastKind 不在词表里 / key 不是字符串 / 同一个通道键出现两次。
 * `key` 的**取值**（是不是当前认识的 agent 种类）不在这里裁决 —— 熔断器恢复时跳过并记日志。
 * 认识之外的多余字段**不致命**（版本号才是形状演进的闸），返回的是**归一后的新对象**。
 */
export function parseRateLimitBreakerSnapshot(raw: unknown): RateLimitBreakerSnapshot | null {
  if (!isPlainObject(raw)) return null;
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
