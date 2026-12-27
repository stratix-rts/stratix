/**
 * 文件职责：**回放/实时共用的三档优先级纯函数 + 时间线版本字段的事实源**。
 *   设计依据：reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md :76
 *   （优先级规则：「事件写进 timeline 的按事件渲染；快照只是兜底、不覆盖事件」）
 *   与 reports/design/task-214/concepts/SYNTHESIS.md §10 :105
 *   （「包/配方版本号写进 timeline 事件（旧时间点按事件携带版本渲染）」）。
 *
 * ============ 三档优先级（唯一收敛口） ============
 *   ① **事件档**（`event`）：时间线事件里写了的东西（如版本号、任务种类）—— 最高优先，
 *      有事件就用事件，快照**不许覆盖**；
 *   ② **快照兜底档**（`snapshot`）：事件没写时才看的快照状态（如建筑板当前的相位）；
 *   ③ **双缺省底**（`fallback`）：前两档都缺省 ⇒ 底线值（如「排队中」相位 / 当前版本号）。
 *
 * why 收成一个函数：实时（unitPoseForTasks → unitPoseAt）与回放（worldAtFromTimeline →
 *   worldAt → unitPoseAt）走**同一个**仲裁口 —— 实时不许有一套弱化版规则（LAW 口径，
 *   见 server 仓 timeline-replay.ts 文件头的铁律 2）。
 *
 * ============ 版本字段（R3 增补） ============
 *   包/配方版本号随 timeline 事件的 payload JSON 落库（键 `packageVersion` / `recipeVersion`，
 *   与 task-214 闭环测试已预埋的键名同一套约定）。读侧 `resolveTimelineVersion`：
 *   事件带了版本 ⇒ 按事件渲染（`versionSource='event'`）；旧事件没带 ⇒ 回退**当前**事实源
 *   （`versionSource='fallback-current'`）—— 回退值只来自本文件声明的常量，不运行时读文件。
 *
 * ============ 铁律 ============
 *   1. **纯函数**：不读库、不碰总线、不看时钟 ⇒ 同输入必同输出（回放可复现）。
 *   2. **版本号只声明、不计算**：与 building-composer-version 同一纪律 ——
 *      运行时算哈希/读 package.json 都禁止（本模块会被回放链路同步消费）。
 *   3. **词表不另立**：优先级来源只用 `ReplayPrioritySource` 三值；版本来源只用
 *      `ReplayVersionSource` 两值。
 *
 * @since task_1797294485098_1（worldAt(t) 纯函数回放 + 快照兜底优先级 R3）。
 * @since task_1797695801906_4（G2 拆仓下沉）：本体自 src/world/objects/replay-priority.ts
 *   迁入 @stratix/contracts（服务端闭包跨到它，见 reports/design/split-m2/build-face.md
 *   §3.4）；`TaskTimelineEntry` 类型改从同仓 `@stratix-rts/task-engine` 取（contracts 的
 *   core/types.ts 已是同一口径）；原路径只留兼容 shim。
 */

import type { TaskTimelineEntry } from '@stratix-rts/task-engine';

import { BUILDING_COMPOSER_VERSION } from './building-composer-version';

/**
 * 包版本号（`@stratix-rts/task-engine` 的版本，packages/task-engine/package.json 的 `version`）。
 *
 * why 白名单内声明常量而不是运行时读 package.json：铁律 2 —— 版本是**事实源声明**，
 *   改包版本时这里同步 bump（漏 bump 会被本文件的表驱动测试钉住吗？不会自动，
 *   但读侧 fallback 的口径永远只有这一处，不会出现第二份拷贝）。
 */
export const TASK_ENGINE_PACKAGE_VERSION = '0.1.0';

/** 优先级的**来源档位**词表：事件 > 快照兜底 > 双缺省底。 */
export type ReplayPrioritySource = 'event' | 'snapshot' | 'fallback-default';

/** 版本字段的**来源**词表：事件带了版本 / 旧事件回退当前事实源。 */
export type ReplayVersionSource = 'event' | 'fallback-current';

/** 三档仲裁的结果：值 + 它来自哪一档（调用方按档位决定要不要展示/落盘）。 */
export interface ReplayPriorityResolution<T> {
  readonly value: T;
  readonly source: ReplayPrioritySource;
}

/**
 * **三档优先级仲裁**（唯一收敛口，实时与回放共用）。
 *
 * 口径：
 *   ① `event` 非 null/undefined ⇒ 用事件（快照不许覆盖 —— owner 评审的裁决原文）；
 *   ② 否则 `snapshot` 非 null/undefined ⇒ 快照兜底；
 *   ③ 否则 ⇒ 双缺省底 `fallback`。
 *
 * 注意：只有 `null` / `undefined` 算「缺省」—— 空串、0 等**是合法值**（词表字段
 *   不可能有空串，但泛型口不替调用方做值域假设）。
 */
export function resolveByPriority<T>(options: {
  readonly event?: T | null;
  readonly snapshot?: T | null;
  readonly fallback: T;
}): ReplayPriorityResolution<T> {
  if (options.event !== undefined && options.event !== null) {
    return { value: options.event, source: 'event' };
  }
  if (options.snapshot !== undefined && options.snapshot !== null) {
    return { value: options.snapshot, source: 'snapshot' };
  }
  return { value: options.fallback, source: 'fallback-default' };
}

/**
 * **时间线版本字段**（事件 payload JSON 里的键；与闭环测试预埋的键名同一套约定）。
 */
export interface TimelineVersionFields {
  readonly packageVersion?: string | null;
  readonly recipeVersion?: string | null;
}

/**
 * 一条时间线事件的**版本解析结果**（`fallback-current` = 旧事件没带版本，回退当前事实源）。
 */
export interface ResolvedTimelineVersion {
  readonly packageVersion: string;
  readonly recipeVersion: string;
  readonly versionSource: ReplayVersionSource;
}

/** 「回退当前」的底线值（包版本 + 建筑合成器版本，都来自本文件 import/声明的常量）。 */
export function currentTimelineVersion(): ResolvedTimelineVersion {
  return {
    packageVersion: TASK_ENGINE_PACKAGE_VERSION,
    recipeVersion: BUILDING_COMPOSER_VERSION,
    versionSource: 'fallback-current',
  };
}

/** 从已解析的 payload 对象里取一个**非空字符串**字段（形状不对 / 空串都算没带）。 */
function stringField(parsed: unknown, key: string): string | null {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const value = (parsed as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * **一条时间线事件的版本解析**（读侧；纯函数）。
 *
 * 三档落点：
 *   ① 事件档 —— payload 带了版本键 ⇒ 按事件渲染（`versionSource='event'`）；
 *      只带一半键时，缺的那半**回退当前**（不编造，但整条仍算事件档 —— 事件在说话）；
 *   ② 快照兜底档 —— 对版本字段而言就是「回退当前事实源」（回放时间线上没有
 *      独立的版本快照面 ⇒ 与③同底，`versionSource='fallback-current'`）；
 *   ③ 双缺省底 —— payload 缺失/坏 JSON/无版本键 ⇒ 当前常量。
 *
 * @param entry 时间线条目（payload 是 JSON 字符串；可能没有）。
 * @param fallback 可选的兜底值（缺省用 {@link currentTimelineVersion}）。
 */
export function resolveTimelineVersion(
  entry: TaskTimelineEntry | null | undefined,
  fallback?: ResolvedTimelineVersion
): ResolvedTimelineVersion {
  const bottom = fallback ?? currentTimelineVersion();
  let packageVersion: string | null = null;
  let recipeVersion: string | null = null;
  if (entry?.payload) {
    try {
      const parsed: unknown = JSON.parse(entry.payload);
      packageVersion = stringField(parsed, 'packageVersion');
      recipeVersion = stringField(parsed, 'recipeVersion');
    } catch {
      // 坏 JSON = 旧事件没带版本 ⇒ 整条回退当前（不猜、不部分采用）。
    }
  }
  if (packageVersion === null && recipeVersion === null) {
    return { packageVersion: bottom.packageVersion, recipeVersion: bottom.recipeVersion, versionSource: 'fallback-current' };
  }
  return {
    packageVersion: packageVersion ?? bottom.packageVersion,
    recipeVersion: recipeVersion ?? bottom.recipeVersion,
    versionSource: 'event',
  };
}

/**
 * **写侧版本盖章**：把当前包/配方版本并进时间线条目的 payload JSON
 *   （保留既有键 —— `kind` / `resubmissionCount` 等一个不丢）。
 *
 * why 收成一个助手：main-entry（app 侧写口）与 stratix-gateway/service/storage
 *   （service 侧写口）共用同一份合并实现 —— 合并口径只有一处（铁律：不发明第二份）。
 *
 * 注意：payload 不是合法 JSON 时**原样保留**（不覆盖旧内容 —— 版本字段宁可缺失，
 *   读侧自会回退当前；不能为了盖章毁掉旧事件的载荷）。
 */
export function withTimelineVersionFields(entry: TaskTimelineEntry): TaskTimelineEntry {
  let existing: Record<string, unknown> | null = null;
  let payloadPresent = false;
  if (entry.payload) {
    payloadPresent = true;
    try {
      const parsed: unknown = JSON.parse(entry.payload);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        existing = { ...(parsed as Record<string, unknown>) };
      }
      // 合法 JSON 但不是对象（如 `"x"` / `[]`）：existing 保持 null ⇒ 原样保留。
    } catch {
      // 坏 JSON：existing 保持 null ⇒ 原样保留（见上注）。
    }
  }
  // payload 在且不是可合并的对象 ⇒ 原样保留（不为盖章毁掉旧载荷）。
  if (payloadPresent && existing === null) return entry;
  const current = currentTimelineVersion();
  return {
    ...entry,
    payload: JSON.stringify({
      ...(existing ?? {}),
      packageVersion: current.packageVersion,
      recipeVersion: current.recipeVersion,
    }),
  };
}

/**
 * 回放输入包里的**版本旁路条目**（与节拍并行 —— 节拍形状一个字段都不加，
 * 既有 `expect(input.beats).toEqual(...)` 口径不变）。
 */
export interface TimelineVersionAt {
  readonly at: number;
  readonly packageVersion: string;
  readonly recipeVersion: string;
  readonly versionSource: ReplayVersionSource;
}

/**
 * **t 时刻的版本**（读侧三档）：
 *   ① 事件档 —— ≤ t 的最后一条版本条目（同刻多条取输入靠后的那条，顺序稳定）；
 *   ② 快照兜底档 —— t 早于流首（没有任何 ≤ t 的条目）⇒ 用**流首条目**的版本
 *      （时间线快照隐含的起流版本 —— 不覆盖事件、也不编造未来版本；
 *      来源重标 `fallback-current`：快照层的问题是「这版本哪来的」，答案是兜底）；
 *   ③ 双缺省底 —— 版本条目集为空（时间线全空）⇒ `undefined`，
 *      调用方拿不到版本字段就不挂（快照保持旧形状，逐字节口径不变）。
 */
export function timelineVersionAt(
  versions: readonly TimelineVersionAt[] | undefined,
  t: number
): TimelineVersionAt | undefined {
  if (!versions || versions.length === 0) return undefined;
  let best: TimelineVersionAt | null = null;
  for (const item of versions) {
    if (item.at > t) continue;
    if (best === null || item.at >= best.at) best = item;
  }
  if (best !== null) return best;
  // ② 快照兜底档：来源重标为「回退当前/流首」—— 见上注。
  return { ...versions[0], versionSource: 'fallback-current' };
}
