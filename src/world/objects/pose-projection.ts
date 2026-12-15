/**
 * 文件职责：**单位站位 / 整图快照的纯投影**（mission_1796651148231_9）。
 *   设计依据：reports/design/task-214/concepts/SYNTHESIS.md §1–2（中世纪小镇：
 *   设施 = 工作地点、任务 = 工位、窗光 = 状态）。
 *
 * ============ 这份文件要解决什么 ============
 *   战场的单位站在哪。以前有两个来源：
 *     ① unit_positions 表（落库的站位）—— 那是**第二份状态**：数据库说他在哪，
 *        战场说他在哪，两份会漂；刷新一次就漂一次。
 *     ② 实时广播的 unit.position —— 那是**当下的**位置，不是「那一刻他在哪」。
 *   本文件把位置收成**一个来源**：**投影**（projection）——
 *     给定「当天的节拍集 + 手动摆位 + 建筑锚点」，算出任意时刻每个单位在哪。
 *   - 投影**不落库**（算出来的东西不存 ⇒ 没有第二份状态）；
 *   - 投影**幂等**（同输入必同输出 ⇒ 刷新 / 重算不会漂）；
 *   - 只有**用户手动摆位**才进 unit_positions（pinned=1）—— 那是用户的显式决定，
 *     仲裁时**压过**投影（手动 > 自动）。
 *
 * ============ 铁律 ============
 *   1. **纯函数**：不读库、不碰总线、不看时钟（时间由入参 t 给）⇒ 同输入同输出。
 *   2. **不发明第二份布局**：建筑锚点直接用 objects/task-building 的 MapBuilding（x/y）
 *      —— 同一套建筑落位，不另画一份；相位用 appearance/phase-animation 的六相位规格表；
 *      稳定散列用 objects/replay-board 的 stableHash（同一份哈希）。
 *   3. **相位词表不另立**：拍（ReplayBeatKind）→ 任务相位（TaskStatus 六值）。
 *   4. import world 之外的东西一律禁止（world 只认识 core/types）；不 import phaser
 *      （本模块 node 单测直接跑）。
 *   5. 数据由**调用方喂进来**（本模块不读库、不读表）。
 *
 * ============ 四个入口 ============
 *   facilityStationPosition(geometry, facilityType, kind?)                 —— 设施内工位坐标；
 *   unitPoseAt(characterId, t, dayEvents, manualPlacements, buildings?) —— 一个角色在 t 时刻的站位；
 *   worldAt(t, dayEvents, manualPlacements, buildings?)                    —— 整图快照（谁在哪 + 建筑态）；
 *   sample60s(dayEvents, window, options?)                                —— 60 秒网格采样（压缩规则见下）。
 *
 * @since mission_1796651148231_9。
 */

import { stationSemanticsFor } from '../../core/facility-vocabulary';
import type { WindowLightState } from '../../core/theme/visual-spec';
import type {
  Bounds,
  CharacterPose,
  CharacterTask,
  Point,
  ReplayBeat,
  ReplayBeatKind,
  ReplaySampleFrame,
  TaskStatus,
  UnitPose,
} from '../../core/types';
import { phaseSpec, type TaskPhaseKey } from '../appearance/phase-animation';
import { taskPhaseView } from '../appearance/task-animation';
import { DEFAULT_WORLD_BOUNDS } from '../camera/camera-math';

import { stableHash } from './replay-board';
import {
  resolveByPriority,
  type ReplayPriorityResolution,
  type ReplayPrioritySource,
  type ReplayVersionSource,
  type TimelineVersionAt,
} from './replay-priority';
import {
  BUILDING_SIZE,
  windowLightStateForPhase,
  type BuildingState,
  type FacilityType,
  type MapBuilding,
} from './task-building';

/**
 * 手动摆位（unit_positions 里 pinned=1 的行）。
 *
 * why 带 pinned 字段而不是「传进来的就都是手动摆位」：
 *   调用方手上可能是一张**混着历史行**的表（老库里自动写的行 pinned=0）。
 *   本模块自己按 pinned 裁决 ⇒ 口径只有一处（调用方不必先过滤一遍）。
 */
export interface ManualPlacement {
  /** 角色 id（= unit_positions.character_id）。 */
  readonly characterId: string;
  /** 世界坐标 x。 */
  readonly x: number;
  /** 世界坐标 y。 */
  readonly y: number;
  /** 是否用户手动摆位（pinned=1）。**只有 true 压过投影**。 */
  readonly pinned: boolean;
}

/** 投影的取景窗口（60 秒网格覆盖的时段）。 */
export interface PoseWindow {
  /** 窗口起点（ms）。 */
  readonly from: number;
  /** 窗口终点（ms）。 */
  readonly to: number;
}

/** 整图快照里的一座建筑（锚点 + 相位 + 建筑三态）。 */
export interface BuildingPose {
  /** 建筑 id（= task id）。 */
  readonly id: string;
  /** 建筑中心 x（锚点）。 */
  readonly x: number;
  /** 建筑中心 y（锚点）。 */
  readonly y: number;
  /** 那一刻的相位（六相位）。 */
  readonly phase: TaskPhaseKey;
  /** 那一刻的建筑三态（地基 / 施工 / 完工）。 */
  readonly state: BuildingState;
  readonly windowLight: WindowLightState;
  readonly stationLit: boolean;
  readonly dependsOn?: readonly string[];
  readonly kind?: string;
  readonly facilityType?: FacilityType;
  // 版本/优先级旁路（@since task_1797294485098_1 · R3）：**可字段化**的盖章 ——
  //   调用方没给版本时这些字段缺席，快照保持旧形状（toEqual / 浅比较守卫不吃惊）。
  /** 相位来自哪一档（事件 > 快照兜底 > 双缺省底 —— 证据字段，裁决归 replay-priority）。 */
  readonly phaseSource?: ReplayPrioritySource;
  /** 包版本号（事件带了按事件；旧时间点回退当前事实源）。 */
  readonly packageVersion?: string;
  /** 配方版本号（同上）。 */
  readonly recipeVersion?: string;
}

/** 整图快照（worldAt(t)）。 */
export interface WorldSnapshot {
  /** 这一刻（真实时刻，ms）。 */
  readonly at: number;
  /** 在场角色（按角色 id 升序 —— 顺序稳定 ⇒ 输出可复现）。 */
  readonly units: readonly CharacterPose[];
  /** 建筑（按传入顺序）。 */
  readonly buildings: readonly BuildingPose[];
  /** 包版本号（t 时刻生效的；版本旁路没挂 ⇒ 字段缺席，快照保持旧形状）。 */
  readonly packageVersion?: string;
  /** 配方版本号（同上）。 */
  readonly recipeVersion?: string;
  /** 版本来自哪一档（事件带了按事件 / 旧时间点回退当前事实源）。 */
  readonly versionSource?: ReplayVersionSource;
}

/** 采样帧的可选上下文（带了就给帧里的节拍补上站位投影）。 */
export interface PoseProjectionContext {
  /** 建筑锚点（MapBuilding[]）。 */
  readonly buildings?: readonly MapBuilding[];
  /** 手动摆位（pinned 行）。 */
  readonly manualPlacements?: readonly ManualPlacement[];
  /** 战场边界（待命位按它摆）。 */
  readonly bounds?: Bounds;
}

/** 60 秒网格的格长（ms）—— 一格 = 真实时间的一分钟。 */
export const POSE_SAMPLE_GRID_MS = 60_000;

/** 基地待命位排布的列数（待命位按角色哈希散开，避免叠在一起）。 */
const STANDBY_COLUMNS = 8;

/** 待命位与待命位之间的间距（px）。 */
const STANDBY_SPACING = 56;

/** 设施朝向（顺时针角度）；缺省 0 表示局部坐标的右、下与世界坐标一致。 */
export type FacilityOrientation = 0 | 90 | 180 | 270;

/** 设施中心、占地与朝向；工位偏移按占地比例计算。 */
export interface FacilityGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly orientation?: FacilityOrientation;
}

/** 工位语义 → 设施局部归一化偏移；kind 与设施的对应关系只由 core 词表裁决。 */
const STATION_LOCAL_OFFSETS: Readonly<Record<string, Point>> = {
  施工工位: { x: 0, y: 0 },
  调研工位: { x: -0.25, y: -0.25 },
  写作工位: { x: 0, y: -0.25 },
  教学工位: { x: 0.25, y: -0.25 },
  测试工位: { x: -0.25, y: 0.25 },
  评审工位: { x: 0, y: 0.25 },
  设计工位: { x: 0.25, y: 0.25 },
  美术工位: { x: 0.25, y: 0 },
};

/**
 * 设施 × kind → 设施内工位世界坐标（纯投影）。
 * 非法组合沿用 core 词表的施工工位缺省；未知工位语义也回设施中心，不抛错、不落库。
 */
export function facilityStationPosition(
  geometry: FacilityGeometry,
  facilityType: string | undefined,
  kind?: string
): Point {
  const semantics = stationSemanticsFor(facilityType, kind);
  const offset = STATION_LOCAL_OFFSETS[semantics.station] ?? STATION_LOCAL_OFFSETS.施工工位!;
  const localX = offset.x * geometry.width;
  const localY = offset.y * geometry.height;
  switch (geometry.orientation ?? 0) {
    case 90:
      return { x: geometry.x - localY, y: geometry.y + localX };
    case 180:
      return { x: geometry.x - localX, y: geometry.y - localY };
    case 270:
      return { x: geometry.x + localY, y: geometry.y - localX };
    default:
      return { x: geometry.x + localX, y: geometry.y + localY };
  }
}

/**
 * 拍（ReplayBeatKind）→ 任务相位（TaskStatus 六值）。
 * why 不另立词表：画面上「在干什么」只有六种说法（core 的 TaskStatus 冻结契约），
 *   回放拍只是**表现层的四种节奏**，映射过去即可。
 */
export function phaseForBeatKind(kind: ReplayBeatKind): TaskStatus {
  switch (kind) {
    case 'spawn':
    case 'work':
      return 'running';
    case 'done':
      return 'completed';
    case 'error':
      return 'failed';
    default:
      // 'reset' 是控制流不是内容 ⇒ 没有相位（待命）。
      return 'queued';
  }
}

/** 这一拍的精确相位；时间线携带 taskStatus，旧四拍回放按 kind 映射。 */
function phaseForBeat(beat: ReplayBeat): TaskStatus {
  return beat.taskStatus ?? phaseForBeatKind(beat.kind);
}

/** 这一拍算不算「内容拍」（reset 是控制流、控制拍不产生相位）。 */
function isContentBeat(beat: ReplayBeat): boolean {
  return !beat.control && beat.kind !== 'reset';
}

/** 这一拍算不算「派发拍」（派发拍才把角色钉到某座设施的锚点上）。 */
function isDispatchBeat(beat: ReplayBeat): boolean {
  return beat.kind === 'spawn' || beat.kind === 'work';
}

/**
 * 基地待命位：没有派发事件时角色默认站的地方。
 *
 * why 落在战场下缘：建筑群在战场中部（见 objects/task-building 的布局口径），
 *   待命位挤在建筑上会盖住工地；下缘一排读起来像「营地」。
 * why 按哈希散开：同一角色永远同一格（幂等），不同角色不叠在一起。
 */
export function baseStandbyPosition(
  characterId: string,
  bounds: Bounds = DEFAULT_WORLD_BOUNDS
): Point {
  const hash = stableHash(characterId);
  const column = hash % STANDBY_COLUMNS;
  const row = Math.floor(hash / STANDBY_COLUMNS) % 2;
  return {
    x: bounds.x + bounds.width / 2 + (column - (STANDBY_COLUMNS - 1) / 2) * STANDBY_SPACING,
    y: bounds.y + bounds.height - 120 - row * STANDBY_SPACING,
  };
}

/**
 * 找「≤ t 的最后一拍内容拍」。
 *
 * why 自己扫而不是 sort：事件集通常已经是按时刻排的（回放目录排过），
 *   但本模块**不假设**入参有序 —— 同 `at` 时按入参顺序取后者（后到的覆盖先到的）。
 *   不排序 ⇒ 不改入参、也不花 O(n log n)。
 */
function lastContentBeat(
  characterId: string,
  t: number,
  dayEvents: readonly ReplayBeat[]
): ReplayBeat | null {
  let best: ReplayBeat | null = null;
  for (const beat of dayEvents) {
    if (beat.at > t) continue;
    if (!isContentBeat(beat)) continue;
    if (beat.characterId !== characterId) continue;
    if (best === null || beat.at >= best.at) best = beat;
  }
  return best;
}

/** 找「≤ t 的最后一拍**派发**拍」（决定角色被钉在哪座设施上）。 */
function lastDispatchBeat(
  characterId: string,
  t: number,
  dayEvents: readonly ReplayBeat[]
): ReplayBeat | null {
  let best: ReplayBeat | null = null;
  for (const beat of dayEvents) {
    if (beat.at > t) continue;
    if (!isContentBeat(beat)) continue;
    if (!isDispatchBeat(beat)) continue;
    if (beat.characterId !== characterId) continue;
    if (best === null || beat.at >= best.at) best = beat;
  }
  return best;
}

/** 手动摆位（pinned=1）里该角色的那条。 */
function pinnedPlacementOf(
  characterId: string,
  manualPlacements: readonly ManualPlacement[]
): ManualPlacement | null {
  let found: ManualPlacement | null = null;
  for (const placement of manualPlacements) {
    if (!placement.pinned) continue;
    if (placement.characterId !== characterId) continue;
    found = placement;
  }
  return found;
}

/**
 * **一个角色在 t 时刻的站位与相位**（纯投影）。
 *
 * 仲裁口径（SPEC 的铁律）：
 *   1. **pinned 优先** —— 用户手动摆位压过投影（`source='pinned'`）；
 *   2. 否则**投影** —— running 落设施内对应工位，awaiting_approval 保持建筑锚点
 *      （`source='projected'`）；
 *   3. 事件缺省 ⇒ **基地待命位**（同角色永远同一格）。
 *
 * why pinned 只压**位置**不压相位：手动摆位说的是「他站哪」，不是「他在干什么」——
 *   相位仍然按事件推（他在跑单 ⇒ 相位就是 running）。
 *
 * @param characterId 角色 id。
 * @param t 那一刻（真实时刻，ms）。
 * @param dayEvents 当天的回放节拍集（core 契约的 ReplayBeat[]）。
 * @param manualPlacements 手动摆位（pinned 行；非 pinned 的行本模块自己忽略）。
 * @param buildings 建筑锚点（MapBuilding[]；不给 ⇒ 没有设施锚点，一律回待命位）。
 * @param bounds 战场边界（待命位按它摆）。
 */
export function unitPoseAt(
  characterId: string,
  t: number,
  dayEvents: readonly ReplayBeat[],
  manualPlacements: readonly ManualPlacement[] = [],
  buildings: readonly MapBuilding[] = [],
  bounds: Bounds = DEFAULT_WORLD_BOUNDS
): UnitPose {
  const beat = lastContentBeat(characterId, t, dayEvents);
  // 三档优先级（task_1797294485098_1 · R3）：事件相位 > 快照兜底 > 双缺省底「排队中」。
  //   收敛在 replay-priority 的同一个仲裁口 —— 实时与回放共用这一份（不另立口径）。
  const phase = resolveByPriority<TaskStatus>({
    event: beat ? phaseForBeat(beat) : null,
    fallback: 'queued',
  }).value;
  const posture = phase === 'running' ? 'work' : phase === 'awaiting_approval' ? 'awaiting' : 'idle';

  const pinned = pinnedPlacementOf(characterId, manualPlacements);
  if (pinned) return { x: pinned.x, y: pinned.y, source: 'pinned', phase, posture };

  if (phase === 'running' || phase === 'awaiting_approval') {
    const dispatch = lastDispatchBeat(characterId, t, dayEvents);
    if (dispatch?.taskId) {
      const building = buildings.find((item) => item.id === dispatch.taskId);
      if (building) {
        if (phase === 'awaiting_approval') {
          return { x: building.x, y: building.y, source: 'projected', phase, posture };
        }
        const station = facilityStationPosition(
          {
            x: building.x,
            y: building.y,
            width: BUILDING_SIZE,
            height: BUILDING_SIZE,
          },
          building.facilityType,
          building.kind
        );
        return { x: station.x, y: station.y, source: 'projected', phase, posture };
      }
    }
  }
  const standby = baseStandbyPosition(characterId, bounds);
  return { x: standby.x, y: standby.y, source: 'projected', phase, posture };
}

/**
 * 实时任务快照 → 当前站位。只负责把任务清单归一成一拍，再交给 {@link unitPoseAt}；
 * 设施坐标、广场位与姿态仍由同一个投影裁决，实时路径不另存布局规则。
 */
export function unitPoseForTasks(
  characterId: string,
  tasks: readonly CharacterTask[],
  buildings: readonly MapBuilding[] = [],
  bounds: Bounds = DEFAULT_WORLD_BOUNDS
): UnitPose {
  const view = taskPhaseView(tasks, characterId);
  const task = view.taskId ? tasks.find((item) => item.id === view.taskId) : undefined;
  if (!task) return unitPoseAt(characterId, 0, [], [], buildings, bounds);

  const at = task.endedAt ?? task.startedAt ?? task.createdAt;
  const kind: ReplayBeatKind = task.status === 'completed'
    ? 'done'
    : task.status === 'failed'
      ? 'error'
      : task.status === 'queued'
        ? 'spawn'
        : 'work';
  const beat: ReplayBeat = {
    at,
    kind,
    characterId,
    taskId: task.id,
    taskStatus: task.status,
  };
  return unitPoseAt(characterId, at, [beat], [], buildings, bounds);
}

/**
 * 该任务在 t 时刻的相位仲裁结果（**值 + 档位一起给**）：
 * 有事件按事件（`event`）；没事件沿用建筑板给的相位（`snapshot`）；
 * 板也没给 ⇒ 双缺省底「排队中」（`fallback-default`）。
 *
 * why 返回整个 resolution 而不是只返回值：{@link BuildingPose.phaseSource} 要如实标注
 *   这份相位来自哪一档 —— R4 修正：此前 worldAt 在外层又包了一层 resolveByPriority，
 *   把本函数的返回值当「事件档」再仲裁一次 ⇒ 无事件时档位被误标成 `event`。
 *   仲裁只发生一次，档位原样透出（表驱动测试钉住三档各自可见）。
 */
function buildingPhaseAt(
  taskId: string,
  t: number,
  dayEvents: readonly ReplayBeat[],
  fallback: TaskPhaseKey
): ReplayPriorityResolution<TaskPhaseKey> {
  let best: ReplayBeat | null = null;
  for (const beat of dayEvents) {
    if (beat.at > t) continue;
    if (!isContentBeat(beat)) continue;
    if (beat.taskId !== taskId) continue;
    if (best === null || beat.at >= best.at) best = beat;
  }
  // 三档优先级（R3）：事件相位 > 快照兜底（建筑板给的相位）> 双缺省底「排队中」。
  return resolveByPriority<TaskPhaseKey>({
    event: best ? phaseForBeat(best) : null,
    snapshot: fallback,
    fallback: 'queued',
  });
}

function stationLitAt(
  building: MapBuilding,
  t: number,
  dayEvents: readonly ReplayBeat[],
  buildings: readonly MapBuilding[]
): boolean {
  return (building.dependsOn ?? []).every((dependencyId) => {
    const upstream = buildings.find((candidate) => candidate.id === dependencyId);
    return upstream !== undefined
      && buildingPhaseAt(dependencyId, t, dayEvents, upstream.phase).value === 'completed';
  });
}

/**
 * **整图快照**（纯投影）：某一刻的全局状态 —— 谁在哪、在干什么 + 每座建筑到哪一步了。
 *
 * @param t 那一刻（真实时刻，ms）。
 * @param dayEvents 当天的回放节拍集。
 * @param manualPlacements 手动摆位（pinned 行）。
 * @param buildings 建筑锚点与相位（MapBuilding[]）。
 * @param bounds 战场边界（待命位按它摆）。
 * @param version 版本旁路（R3；给了才盖章 packageVersion/recipeVersion/versionSource ——
 *   不给 ⇒ 快照保持旧形状，既有逐字节口径不受影响）。
 */
export function worldAt(
  t: number,
  dayEvents: readonly ReplayBeat[],
  manualPlacements: readonly ManualPlacement[] = [],
  buildings: readonly MapBuilding[] = [],
  bounds: Bounds = DEFAULT_WORLD_BOUNDS,
  version?: TimelineVersionAt
): WorldSnapshot {
  const characters = new Set<string>();
  for (const beat of dayEvents) {
    if (beat.at > t) continue;
    if (!isContentBeat(beat)) continue;
    if (beat.characterId) characters.add(beat.characterId);
  }
  for (const placement of manualPlacements) {
    if (placement.pinned) characters.add(placement.characterId);
  }

  const units: CharacterPose[] = Array.from(characters)
    .sort()
    .map((characterId) => {
      const pose = unitPoseAt(characterId, t, dayEvents, manualPlacements, buildings, bounds);
      return { characterId, ...pose };
    });

  const buildingPoses: BuildingPose[] = buildings.map((building) => {
    // 三档优先级（R3/R4）：仲裁只在 buildingPhaseAt 一处发生（事件 > 板相位 > 「排队中」），
    //   值与档位一起透出 —— phaseSource 如实标注，不再被外层二次仲裁盖成 event。
    const phaseResolution = buildingPhaseAt(building.id, t, dayEvents, building.phase);
    const phase = phaseResolution.value;
    return {
      id: building.id,
      x: building.x,
      y: building.y,
      phase,
      // 建筑三态走六相位规格表（唯一事实源）—— 不另写一份 status → state 的映射。
      state: phaseSpec(phase).building,
      windowLight: windowLightStateForPhase(phase),
      stationLit: stationLitAt(building, t, dayEvents, buildings),
      ...(building.dependsOn !== undefined ? { dependsOn: [...building.dependsOn] } : {}),
      ...(building.kind !== undefined ? { kind: building.kind } : {}),
      facilityType: building.facilityType,
      phaseSource: phaseResolution.source,
      ...(version?.packageVersion !== undefined ? { packageVersion: version.packageVersion } : {}),
      ...(version?.recipeVersion !== undefined ? { recipeVersion: version.recipeVersion } : {}),
    };
  });

  return {
    at: t,
    units,
    buildings: buildingPoses,
    ...(version?.packageVersion !== undefined ? { packageVersion: version.packageVersion } : {}),
    ...(version?.recipeVersion !== undefined ? { recipeVersion: version.recipeVersion } : {}),
    ...(version?.versionSource !== undefined ? { versionSource: version.versionSource } : {}),
  };
}

/** 采样用的角色状态（压缩判据：相位 + 当前派发落在哪张单子上）。 */
interface SampledCharacterState {
  readonly phase: TaskStatus;
  readonly taskId: string | null;
}

/** 状态指纹（用来判「与前一帧全同」）。 */
function stateFingerprint(state: ReadonlyMap<string, SampledCharacterState>): string {
  const parts: string[] = [];
  for (const key of Array.from(state.keys()).sort()) {
    const item = state.get(key);
    if (!item) continue;
    // 分隔符用转义写法（\u0000 / \u0001）：源码里不留裸控制字符
    // （裸控制字符会让 grep / diff 把这个文件当成二进制）。
    parts.push(`${key}\u0000${item.phase}\u0000${item.taskId ?? ''}`);
  }
  return parts.join('\u0001');
}

/** 把一拍并进采样状态。 */
function applyBeatToState(
  state: Map<string, SampledCharacterState>,
  beat: ReplayBeat
): void {
  const characterId = beat.characterId;
  if (!characterId) return;
  const previous = state.get(characterId);
  state.set(characterId, {
    phase: phaseForBeat(beat),
    taskId: isDispatchBeat(beat) ? beat.taskId ?? null : previous?.taskId ?? null,
  });
}

/**
 * **60 秒网格采样**（纯函数）：把窗口切成 60 秒一格，逐格取一帧。
 *
 * ============ 压缩规则（写进契约，别改口径） ============
 *   ① **网格**：窗口按 60_000ms 切格（格长 = POSE_SAMPLE_GRID_MS）；
 *      一格里的事件按 `at` 归桶（越界的事件不入桶）。
 *   ② **帧**：一格 = 一帧。帧的内容 = 该格里的事件（按时刻升序）+ 该格末尾时刻的状态。
 *   ③ **压缩**：**跳过与前一帧全同的帧** —— 判据是**状态指纹**
 *      （每个角色的相位 + 当前派发落在哪张单子上）逐字相同。
 *      why 比「事件条数」而不是比事件本身：一整段没人干活的时间，
 *      事件集是空的，但**画面不变**才是压缩的真正理由（不必为静止的画面再演一帧）。
 *      why 指纹里带 taskId：角色换单子干 ⇒ 相位可能不变（都在 running），
 *      但人已经挪到另一座设施上了 ⇒ 那不是同一帧。
 *   ④ **首帧必留**：它是「起幅」（后面全同的帧靠它兜底）。
 *   ⑤ **空帧只在状态真变了时留**：状态没变 ⇒ 这一格什么都不演。
 *
 * @param dayEvents 当天的回放节拍集。
 * @param window 取景窗口（from/to）。
 * @param context 可选上下文：给了建筑锚点与手动摆位 ⇒ 帧里的节拍会带上站位投影（pose）。
 */
export function sample60s(
  dayEvents: readonly ReplayBeat[],
  window: PoseWindow,
  context: PoseProjectionContext = {}
): readonly ReplaySampleFrame[] {
  const from = window.from;
  const to = Math.max(window.to, window.from);
  const bucketCount = Math.max(1, Math.ceil((to - from) / POSE_SAMPLE_GRID_MS));
  const buckets: ReplayBeat[][] = Array.from({ length: bucketCount }, () => []);
  for (const beat of dayEvents) {
    if (!isContentBeat(beat)) continue;
    if (beat.at < from || beat.at > to) continue;
    const index = Math.min(bucketCount - 1, Math.floor((beat.at - from) / POSE_SAMPLE_GRID_MS));
    buckets[index].push(beat);
  }

  const state = new Map<string, SampledCharacterState>();
  const frames: ReplaySampleFrame[] = [];
  let previousFingerprint: string | null = null;

  for (let index = 0; index < bucketCount; index += 1) {
    const beats = buckets[index];
    beats.sort((a, b) => a.at - b.at);
    for (const beat of beats) applyBeatToState(state, beat);
    const fingerprint = stateFingerprint(state);
    // 与前一帧全同 ⇒ 跳过（画面不变，不必再演一帧）。
    if (frames.length > 0 && fingerprint === previousFingerprint) continue;
    const at = beats.length > 0 ? beats[beats.length - 1].at : from + index * POSE_SAMPLE_GRID_MS;
    frames.push({ at, beats: withPoses(beats, dayEvents, context) });
    previousFingerprint = fingerprint;
  }
  return frames;
}

/**
 * 给一批节拍补上站位投影（每一拍用**那一拍**的时刻算）。
 * why 不在帧上补：帧里的拍各自有时刻，位置得按各自时刻算。
 * why 传整天的节拍集而不是帧内的那几拍：投影要看**那一刻之前**发生的所有事
 *   （一帧里只有最后几拍，前面的相位/派发就丢了 ⇒ 位置会跳）。
 */
function withPoses(
  beats: readonly ReplayBeat[],
  dayEvents: readonly ReplayBeat[],
  context: PoseProjectionContext
): readonly ReplayBeat[] {
  const buildings = context.buildings ?? [];
  const manualPlacements = context.manualPlacements ?? [];
  if (buildings.length === 0 && manualPlacements.length === 0) return beats;
  return beats.map((beat) => {
    if (!beat.characterId) return beat;
    const pose = unitPoseAt(
      beat.characterId,
      beat.at,
      dayEvents,
      manualPlacements,
      buildings,
      context.bounds ?? DEFAULT_WORLD_BOUNDS
    );
    return { ...beat, pose };
  });
}
