/**
 * 文件职责：core 侧**派生只读投影的快照内记忆**（缓存层，v3.52 / 本任务）—— 把
 *   WorldState 领域快照 → 派生只读投影（战场快照投影 / 会话压缩产物）的映射**记下来**，
 *   供多消费方按同一键复用；`cache.clear` 命令经 runtime 到这里一键清空。
 *
 * ── 缓存语义（本任务先定义，实现自洽，不编造契约）──────────────────────────
 * 缓存什么：**从领域快照派生出来的只读数据**，逐条落位：
 *   ① 战场快照投影：各屏/面板要的「实体集合 → 展示投影」（本文件提供
 *      `projectBattleSnapshot`：任务状态聚合 + 站位形心，多消费方零重复计算）；
 *   ② 会话压缩产物：会话摘要（SessionRecord）数组的**内容缓存键**（`sessionDigestKey`，
 *      同一摘要集只算一次内容键）；③ 派生只读面：`maxTaskPromptLen()`（读契约常量）与
 *      `maxControlGroupSlot()`（读契约常量）——缓存层本身不持、不算任何非派生真相。
 * 不缓存什么：WorldState 本体（store 是唯一真相）、总线契约对象、任何 IO 产物
 *   （core 零 IO 铁律 —— 磁盘/进程缓存归 app 层，core 这一层只做进程内记忆）。
 * 清什么：`clearCache()` 清掉**整张记忆表**（条目集体失效）；将来按域细分时给每条
 *   目登记 domain，clear 支持「只清某域」—— 本任务先交付整表清空。
 * 清完的可观察效果：① store 里缓存水位字段 WorldState.cacheWatermark **回落**
 *   （HUD 与测试看得见）；② 后续重算（compute 前置校验 `cache.has`，命中即跳过；
 *   失效后必然重算）；③ runtime 给用户一条 info Notice（危险动作要有结果反馈）。
 *
 * 禁止事项：
 *   1. 在这里持有第二份业务真相 —— 派生结果**永远**从传入快照出发重算，条目缓存只
 *      记「哪些键算过」（水印是计数不是数据）；本文件没有任何「回读缓存值当真相」的口子；
 *   2. 持有 CoreStore / 世界态引用 —— 本模块与 store 解耦：runtime 是唯一持有者，
 *      调用方把快照（或其特征值）带进来，compute 前置校验 `cache.has(key)`；
 *   3. 任何 IO / DOM / 总线 import —— core 是依赖图底层（同 formation.ts 纪律）；
 *   4. 无界增长 —— 记忆表容量 MAX_CACHE_ENTRIES，超限按插入序 LRU 淘汰
 *      （与 ProjectRegistry 同一口径：缓存也必须有界，perf 铁律）。
 *
 * @since v3.52（mission_1797202241719_21，task_1797248226109_22）：cache.clear 接线。
 */

import type { CharacterTask, SessionRecord } from './types';

/** 记忆表容量上限（条）。超限按插入序淘汰最早条目（LRU-by-insertion）。 */
export const MAX_CACHE_ENTRIES = 128;

/** 域词表（只读，供 clear 按域细分与测试钉住）。当前只有派生投影域。 */
export const CACHE_DOMAINS = ['projection'] as const;

/** 缓存域类型。 */
export type CacheDomain = (typeof CACHE_DOMAINS)[number];

/** 缓存层 Notice 的来源标识（hud/log-drawer 的「来源」列按它分组；与 core/unit 同口径）。 */
export const CACHE_NOTICE_SOURCE = 'core/cache';

/** 缓存层当前的领域快照世代号（进程内单调递增；clearCache 置零重新起算）。 */
let cacheEpoch = 0;

/**
 * 领域快照世代号：条目登记的是「算它时」的世代 —— 世代变了，旧条目一律视为过期。
 * why 需要世代：快照一直在变（总线每秒可能广播多次），内容键无法覆盖全部入参
 *   （投影函数吃的是整个 WorldState）；世代 + 键双闸能把「跨世代复用旧值」这一类
 *   静默脏读整类堵死（条目按内容键登记，世代翻新时旧键连同条目一起作废）。
 */
export function cacheEpochNow(): number {
  return cacheEpoch;
}

/** 缓存层已登记条目数（缓存水位；HUD 与测试据此观察「记了多少、清空归零」）。 */
export function cacheSize(): number {
  return memory.size;
}

/**
 * 登记一次「这个派生键已经算过」。
 * 返回登记时的世代；条目在世代内有效。重复登记同键只保留一份（记忆表是集合不是日志）。
 */
export function cacheRemember(key: string): number {
  touch(key);
  return cacheEpoch;
}

/** 判断某个派生键在**当前世代**内是否已算过（世代不一致 = 未算，必须重算）。 */
export function cacheHas(key: string): boolean {
  const entry = memory.get(key);
  return entry !== undefined && entry.epoch === cacheEpoch;
}

/**
 * 清空缓存（危险区动作 `cache.clear` 的落点）：整张记忆表清零 + 世代翻新。
 * 返回清掉的条目数（0 = 本来就是空的，幂等：连点两次第二次报 0）。
 * why 世代翻新而不是只清表：把「同键已登记」的判断与世代绑定，翻新后所有旧键
 *   一律视为未算 —— 重算前置校验是 `cacheHas`，语义单一，不存在「清了但键还在」的歧义。
 */
export function clearCache(): number {
  const cleared = memory.size;
  memory.clear();
  cacheEpoch += 1;
  return cleared;
}

// ============================================================================
// 派生只读投影（消费方按域登记与复用）
// ============================================================================

/** 战场快照投影（① 战场快照投影）：各屏/面板要的实体集合 → 展示投影。 */
export interface BattleSnapshotProjection {
  /** 任务状态聚合：每档状态的条数（queued / running / awaiting_approval / completed / failed / cancelled）。 */
  readonly taskCounts: Readonly<Record<CharacterTask['status'], number>>;
  /** 任务总量（聚合的校验和；分档数相加必等于它）。 */
  readonly totalTasks: number;
  /** 在场单位数。 */
  readonly unitCount: number;
  /**
   * 站位形心（单位 id 平均到世界坐标；无单位时 null）。
   * why 纪律：core 不持有坐标 —— 这里只对**快照里已有**的位姿做派生聚合（平均），
   * 不判命中、不落位（那些是世界层的职责）；形心是派生值，坐标真相仍在快照里。
   */
  readonly centroid: { x: number; y: number } | null;
}

/** 站位形心的最小形状（WorldState.units 的只读切片，core/types 的 UnitView 即满足）。 */
interface CentroidSource {
  readonly id: string;
  readonly x?: number | null;
  readonly y?: number | null;
}

/**
 * 战场快照投影纯函数（消费方真正的「计算」—— 缓存记的是「算过没有」，不是算的结果）：
 *   入参 = 领域快照切片（任务行 + 带位姿的单位行）；出参 = 展示投影（只读）。
 * 消费协议：调用前先 `cacheHas(projectionKey(...))` —— 命中 = 本世代已算过，跳过重算；
 *   未命中 → 跑本函数 → `cacheRemember(projectionKey(...))` 登记本世代条目。
 * 纯函数纪律：无副作用、不读模块态；同一入参多次调用结果逐字段相等（可单测钉住）。
 */
export function projectBattleSnapshot(
  tasks: readonly CharacterTask[],
  units: readonly CentroidSource[]
): BattleSnapshotProjection {
  const counts: Record<CharacterTask['status'], number> = {
    queued: 0,
    running: 0,
    awaiting_approval: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const task of tasks) {
    counts[task.status] += 1;
  }
  const withPosition = units.filter(
    (unit) => typeof unit.x === 'number' && Number.isFinite(unit.x) && typeof unit.y === 'number' && Number.isFinite(unit.y)
  );
  const centroid =
    withPosition.length === 0
      ? null
      : {
          x: withPosition.reduce((sum, unit) => sum + (unit.x as number), 0) / withPosition.length,
          y: withPosition.reduce((sum, unit) => sum + (unit.y as number), 0) / withPosition.length,
        };
  return {
    taskCounts: counts,
    totalTasks: tasks.length,
    unitCount: units.length,
    centroid,
  };
}

/**
 * 投影条目的内容键（纯函数）：任务（id+status）+ 单位 id 串接。同内容同键 ——
 * 重算跳过判断按**内容**而不是引用（快照引用每广播必新，引用键会把缓存打成摆设）。
 */
export function projectionKey(tasks: readonly CharacterTask[], units: readonly { id: string }[]): string {
  return [
    'projection',
    tasks.map((task) => `${task.id}:${task.status}`).join(','),
    units.map((unit) => unit.id).join(','),
  ].join('|');
}

/** 会话压缩产物的内容缓存键（② 会话压缩产物）：摘要（id+lastEventAt）串接，空 = 'session:empty'。 */
export function sessionDigestKey(sessions: readonly SessionRecord[]): string {
  if (sessions.length === 0) return 'session:empty';
  return `session:${sessions.map((session) => `${session.id}:${session.lastEventAt}`).join(',')}`;
}

// ============================================================================
// 记忆表（模块内私有）
// ============================================================================

/** 记忆表条目：登记世代（键 → 世代）。 */
interface CacheEntry {
  readonly epoch: number;
}

/** 模块级记忆表（进程内；容量 MAX_CACHE_ENTRIES，超限按插入序淘汰）。 */
const memory = new Map<string, CacheEntry>();

/** 触碰一个键：不存在则登记（带当前世代）；已存在则挪到 Map 尾部（LRU 语义）。 */
function touch(key: string): void {
  const existing = memory.get(key);
  if (existing !== undefined) {
    memory.delete(key);
    memory.set(key, { epoch: cacheEpoch });
    return;
  }
  memory.set(key, { epoch: cacheEpoch });
  while (memory.size > MAX_CACHE_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
    break;
  }
}
