/**
 * 文件职责：**任务时间线 → 回放投影输入**的纯转换（mission_102「worldAt(t) 读取口：
 * timeline + pinned」）。
 *
 * ============ 这份文件解决什么 ============
 * 回放投影要三样输入（world/objects/pose-projection 的 worldAt(t)）：
 *   ① **节拍集**（谁在什么时候做了什么）—— 时间线事件流转出来的；
 *   ② **手动摆位**（用户显式摆的位 ⇒ 压过投影）；
 *   ③ **建筑锚点**（设施在哪）。
 * 此前 ① 只有「某一天 / 某一条任务」的圈小读口（task_timeline DAO），
 * ② 根本没有落库读口（手动摆位刷新一次就丢一次，回放无从复现）。
 * 本文件把三样**并成一份输入**，让 worldAt(t) 的输入口径只有一处。
 *
 * ============ 铁律 ============
 *   1. **纯函数**：不读库、不碰总线、不看时钟 ⇒ 同输入必同输出（回放可复现）。
 *   2. **不改 worldAt 本身**：本文件只**准备输入**，投影口径仍只有 pose-projection 一份
 *      （实时与回放同函数口径不变 —— 回放不吃一套弱化版规则）。
 *   3. **顺序稳定**：节拍按输入顺序、建筑按输入顺序 ⇒ 输出可复现（页与页之间不跳）。
 *
 * 输入：时间线条目（task_timeline 全量）+ 手动摆位记录（core 契约）+ 建筑锚点。
 * 输出：worldAt(t) 的输入包（节拍 / 手动摆位 / 建筑）与整图快照。
 *
 * @since mission_102（worldAt(t) 读取口：timeline + pinned）。
 */

import type {
  Bounds,
  ManualPlacementRecord,
  ReplayBeat,
  TaskStatus,
  TaskTimelineEntry,
} from '../../core/types';

import {
  worldAt,
  type ManualPlacement,
  type WorldSnapshot,
} from './pose-projection';
import {
  resolveTimelineVersion,
  timelineVersionAt,
  type TimelineVersionAt,
} from './replay-priority';
import type { MapBuilding } from './task-building';

interface TimelineProjectionPayload {
  readonly kind?: unknown;
}

function payloadOf(entry: TaskTimelineEntry): TimelineProjectionPayload {
  if (!entry.payload) return {};
  try {
    const parsed: unknown = JSON.parse(entry.payload);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as TimelineProjectionPayload
      : {};
  } catch {
    return {};
  }
}

function replayStatus(type: TaskTimelineEntry['type']): TaskStatus | null {
  switch (type) {
    case 'queued':
    case 'enqueued':
      return 'queued';
    case 'claimed':
    case 'started':
    case 'approved':
      return 'running';
    case 'awaiting_approval':
    case 'rejected':
    case 'resubmitted':
      return 'awaiting_approval';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return null;
  }
}

export function taskTimelineEntryToReplayBeat(entry: TaskTimelineEntry): ReplayBeat | null {
  const taskStatus = replayStatus(entry.type);
  if (taskStatus === null) return null;
  const payload = payloadOf(entry);
  return {
    at: entry.at,
    kind: taskStatus === 'completed'
      ? 'done'
      : taskStatus === 'failed' || taskStatus === 'cancelled'
        ? 'error'
        : taskStatus === 'queued'
          ? 'spawn'
          : 'work',
    characterId: entry.characterId,
    taskId: entry.taskId,
    taskStatus,
    ...(typeof payload.kind === 'string' ? { taskKind: payload.kind } : {}),
  };
}

export function taskTimelineToReplayBeats(
  entries: readonly TaskTimelineEntry[]
): ReplayBeat[] {
  return entries
    .map(taskTimelineEntryToReplayBeat)
    .filter((beat): beat is ReplayBeat => beat !== null);
}

/**
 * worldAt(t) 的**输入包**（节拍 / 手动摆位 / 建筑锚点）。
 *
 * why 是一份包而不是三个散参：回放侧喂 worldAt 时要把三样**一起**给
 *   （漏给手动摆位 = 用户摆的位被投影盖掉；漏给节拍 = 画面空着）——
 *   打成一份包 ⇒ 漏不了，顺序也固定。
 */
export interface ReplayProjectionInput {
  /** 节拍集（时间线事件流转出来的；按输入顺序）。 */
  readonly beats: readonly ReplayBeat[];
  /** 手动摆位（角色级；只有 pinned 的才压过投影 —— 裁决归 pose-projection）。 */
  readonly manualPlacements: readonly ManualPlacement[];
  /** 建筑锚点（已并入手动摆过的建筑坐标）。 */
  readonly buildings: readonly MapBuilding[];
  /**
   * 版本旁路（@since task_1797294485098_1 · R3；可选 —— 空时间线不挂，保持旧形状）。
   *   与节拍**并行**的旁路结构：节拍形状一个字段都不加（taskTimelineToReplayBeats
   *   的输出口径不变 —— 既有 `toEqual(taskTimelineToReplayBeats(...))` 守卫不吃惊）。
   */
  readonly versions?: readonly TimelineVersionAt[];
}

/** 组装投影输入所需的原料。 */
export interface ReplayProjectionSource {
  /** 时间线条目（**全量**：跨天跨任务的事件流；缺页就少画面，别圈小）。 */
  readonly entries: readonly TaskTimelineEntry[];
  /** 手动摆位记录（core 契约；scope 区分角色摆位与建筑摆位）。 */
  readonly placements?: readonly ManualPlacementRecord[];
  /** 建筑锚点（MapBuilding[]；没给 ⇒ 没有设施锚点，投影一律回待命位）。 */
  readonly buildings?: readonly MapBuilding[];
}

/**
 * 组装 worldAt(t) 的输入（**纯函数**：同输入必同输出）。
 *
 * 口径：
 *   ① 节拍 = 时间线事件按序转出来的拍（词表外的事件自然落空 —— 不编造节拍）；
 *   ② 角色摆位 = scope='unit' 的手动摆位（pinned 标记原样带过去 ——
 *      「手动压自动」的裁决只在 pose-projection 一处，这里不另判）；
 *   ③ 建筑摆位 = scope='building' 的手动摆位**覆盖**同名建筑的锚点坐标
 *      （用户把建筑摆哪 ⇒ 建筑就在哪；没摆过的建筑照旧用锚点）。
 *   ④ 版本旁路（R3）= 每条时间线事件的版本解析（事件带了按事件；旧事件回退
 *      当前事实源）—— 与节拍并行的旁路，节拍形状一个字段都不加。
 */
export function buildReplayProjectionInput(
  source: ReplayProjectionSource
): ReplayProjectionInput {
  const placements = source.placements ?? [];
  const manualPlacements: ManualPlacement[] = [];
  const buildingOverrides = new Map<string, { x: number; y: number }>();
  for (const placement of placements) {
    if (placement.scope === 'unit') {
      manualPlacements.push({
        characterId: placement.targetId,
        x: placement.x,
        y: placement.y,
        pinned: placement.pinned,
      });
      continue;
    }
    if (placement.scope === 'building') {
      buildingOverrides.set(placement.targetId, { x: placement.x, y: placement.y });
    }
  }
  const buildings = (source.buildings ?? []).map((building) => {
    const override = buildingOverrides.get(building.id);
    return override ? { ...building, x: override.x, y: override.y } : building;
  });
  const versions = source.entries.length > 0
    ? source.entries.map((entry) => ({ at: entry.at, ...resolveTimelineVersion(entry) }))
    : undefined;
  return {
    beats: taskTimelineToReplayBeats(source.entries),
    manualPlacements,
    buildings,
    ...(versions ? { versions } : {}),
  };
}

/**
 * 按时间线 + 手动摆位取整图快照（worldAt(t) 的**回放入口**）。
 *
 * why 只是把输入组装好再交给 worldAt：投影口径仍只有 pose-projection 一份
 *   （实时与回放同函数口径不变 —— 本文件不复制任何仲裁规则）。
 *
 * @param t 那一刻（真实时刻，ms）。
 * @param input 组装好的投影输入（{@link buildReplayProjectionInput} 的产物）。
 * @param bounds 战场边界（待命位按它摆）。
 */
export function worldAtFromTimeline(
  t: number,
  input: ReplayProjectionInput,
  bounds?: Bounds
): WorldSnapshot {
  // 版本三档（R3）：t 时刻的版本（事件档 ≤t 最后一条 / 快照兜底流首 / 双缺省不挂）。
  const version = timelineVersionAt(input.versions, t);
  const snapshot = bounds === undefined
    ? worldAt(t, input.beats, input.manualPlacements, input.buildings)
    : worldAt(t, input.beats, input.manualPlacements, input.buildings, bounds);
  return version === undefined
    ? snapshot
    : {
        ...snapshot,
        packageVersion: version.packageVersion,
        recipeVersion: version.recipeVersion,
        versionSource: version.versionSource,
      };
}
