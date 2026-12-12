/**
 * 文件职责：**世界状态 → 小地图快照**的纯投影（只装配，不渲染）。
 *   小地图要「忠实投影当前画布状态与视口」⇒ 它的数据必须与 RTS 画布同源：
 *     单位清单与业务态 —— core 的 WorldState.units（**与主画布同一份清单、同一套副本过滤口径**）；
 *     单位坐标 —— 世界层（core 契约里没有坐标）：组合根从 unit.position 事件累积后注入；
 *     任务相位 —— world 的相位板口径（组合根注入查询函数，这里只搬运，不另判一份）；
 *     任务地块与建筑 —— world 对账板（MapBoard）算出的区域 / 建筑几何，组合根注入；
 *     视口矩形 —— 相机位姿（camera.moved）+ 视口尺寸换算（core/camera.worldToScreen 的逆映射）。
 * 输入：core 契约类型（UnitView / SelectionState / CameraState / ViewportSize）+ 组合根注入的
 *   坐标表与相位查询。
 * 输出：MinimapScene（单位点 / 任务建筑 / 任务地块 / 视口矩形）—— 组件（minimap.ts）只渲染它。
 * 禁止事项：
 *   1. import world / app / phaser —— 铁律：hud 只认识 core（坐标真相由组合根注入）；
 *   2. 在这里判定任务相位 / 任务态 —— 那些口径在 world（taskPhaseView / MapBoard），
 *      这里抄一份必然漂移；本文件只**搬运**组合根给的结果；
 *   3. 编造坐标 —— 位置未知的单位不画（主画布没有的东西不许在小地图上凭空出现）；
 *   4. 持有跨帧的可变状态 —— 投影是纯函数，帧与帧之间的连续性由组合根注入的坐标表负责。
 *
 * @since 2026-12-08（小地图忠实投影当前画布状态与视口）。
 */

import type {
  Bounds,
  CameraState,
  Point,
  SelectionState,
  UnitStatus,
  UnitView,
  ViewportSize,
} from '../../../core/types';

/**
 * 单位任务相位（与 world 的 UnitTaskPhase **同词表**：主画布单位头顶的相位徽标就这几个值）。
 * why 这里只做词表镜像、不做判定：判定口径在 world/appearance/task-animation 的 taskPhaseView，
 *   组合根把它注入进来（phaseOf）—— 两处各判一份必然漂移（"在跑"与"排着"差一格就会看错人）。
 *
 * @since mission_1796651148231_06：扩到**六相位**（与 core 的 TaskStatus 一一对应）——
 *   此前排队 / 待裁决 / 取消一律塌成 'none'，小地图上看不出「这单还没开工 / 在等你批 / 被取消了」。
 */
export type MinimapTaskPhase =
  | 'none'
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

/**
 * 任务建筑三态（与 world 的 BuildingState 同词表：地基 / 施工 / 完工）。
 * why 镜像而不另立：主画布的建筑层用这三个词区分「派了没 / 干到哪 / 干完了」，
 *   小地图换一套词就等于换了一套业务语义。
 */
export type MinimapBuildingState = 'foundation' | 'building' | 'done';

/** 小地图上的单位点（世界坐标）。 */
export interface MinimapUnit {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly skinId?: string | null;
  readonly online?: boolean;
  /** 单位忙闲（idle / busy / offline / error）—— 缺省 = 未知，按皮肤色画。 */
  readonly status?: UnitStatus;
  /** 是否被选中（主画布给选中环，小地图同步给一圈）。 */
  readonly selected?: boolean;
  /** 任务相位（缺省 = 'none' = 无相位信息）。 */
  readonly phase?: MinimapTaskPhase;
}

/** 小地图上的任务建筑（= 一条角色任务）。 */
export interface MinimapBuilding {
  readonly id: string;
  /** 建筑中心（世界坐标）。 */
  readonly x: number;
  readonly y: number;
  /** 建筑边长（世界坐标 px）—— 缩到画布上按它算方块大小。 */
  readonly size: number;
  /** 建筑态（地基 / 施工 / 完工）。 */
  readonly state: MinimapBuildingState;
  /** 是否是失败 / 取消的工地（主画布给红圈提示，小地图给红块）。 */
  readonly failed: boolean;
}

/** 小地图上的任务地块（= 一个编组任务）。 */
export interface MinimapRegion {
  readonly id: string;
  /** 地块左上角（世界坐标）。 */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** 是否已点亮（区域内建筑全完工 / 编组任务收工）。 */
  readonly cleared: boolean;
}

/** 小地图的一帧快照 —— 组件只认它（数据面与渲染面之间唯一的口子）。 */
export interface MinimapScene {
  readonly units: readonly MinimapUnit[];
  readonly buildings: readonly MinimapBuilding[];
  readonly regions: readonly MinimapRegion[];
  /** 视口矩形（世界坐标）；null = 视口未知，不画框。 */
  readonly viewport: Bounds | null;
}

/** 空快照（组件初值）—— 冻结，免得调用方就地改。 */
export const EMPTY_MINIMAP_SCENE: MinimapScene = Object.freeze({
  units: Object.freeze([]),
  buildings: Object.freeze([]),
  regions: Object.freeze([]),
  viewport: null,
});

/**
 * 相机位姿 + 视口尺寸 → 世界坐标的视口矩形。
 *
 * 口径 = core/camera.worldToScreen 的**逆映射**（屏幕 → 世界）：
 *   世界矩形 = 相机中心 ± 视口尺寸 / (2 × zoom)。
 * why 不另抄一份：worldToScreen 是 core 的唯一换算口（core/types.ts CameraState 注释钦定），
 *   两边口径必须一致 —— 小地图的框偏一点，用户按框找单位就找不到。
 * why 容错：zoom 非正 / 尺寸非法 → 回落 zoom=1、尺寸 0（画一个空框，不吐 NaN）。
 */
export function viewportRect(camera: CameraState, viewport: ViewportSize): Bounds {
  const zoom = Number.isFinite(camera.zoom) && camera.zoom > 0 ? camera.zoom : 1;
  const width = Number.isFinite(viewport.width) ? Math.max(0, viewport.width) : 0;
  const height = Number.isFinite(viewport.height) ? Math.max(0, viewport.height) : 0;
  const centerX = Number.isFinite(camera.center.x) ? camera.center.x : 0;
  const centerY = Number.isFinite(camera.center.y) ? camera.center.y : 0;
  return {
    x: centerX - width / (2 * zoom),
    y: centerY - height / (2 * zoom),
    width: width / zoom,
    height: height / zoom,
  };
}

/** 单位快照投影的输入。 */
export interface MinimapUnitProjectionInput {
  /** 当前副本的单位清单（core 的 WorldState.units，已按副本过滤 —— 与主画布同一份）。 */
  readonly units: readonly UnitView[];
  /** 单位 id → 世界坐标（组合根从 unit.position 事件累积；位置真相在世界层）。 */
  readonly positions: ReadonlyMap<string, Point>;
  /** 当前选择集（core 的 WorldState.selection）。 */
  readonly selection: SelectionState;
  /** 任务相位查询（组合根注入 world 的相位板口径 —— 本文件不另判一份）。 */
  readonly phaseOf: (unit: UnitView) => MinimapTaskPhase;
}

/**
 * 单位清单 → 小地图单位点。
 *
 * why 位置未知的单位**不画**：坐标真相在世界层，core 不持有 —— 拿不到位置就不画，
 *   绝不在小地图上编一个点（那会让用户按着假位置找单位）。
 * why 选中态要投影：主画布给被选中的单位画选中环，小地图不给 ⇒ 两处对不上，
 *   用户在小地图上点选时看不到自己选中了谁。
 */
export function projectMinimapUnits(input: MinimapUnitProjectionInput): MinimapUnit[] {
  const selected = new Set(input.selection.unitIds);
  const preview = new Set(input.selection.previewUnitIds);
  const units: MinimapUnit[] = [];
  for (const unit of input.units) {
    const at = input.positions.get(unit.id);
    if (!at) continue;
    units.push({
      id: unit.id,
      x: at.x,
      y: at.y,
      skinId: unit.skinId,
      online: unit.online,
      status: unit.status,
      selected: selected.has(unit.id) || preview.has(unit.id),
      phase: input.phaseOf(unit),
    });
  }
  return units;
}

function sameViewport(a: Bounds | null, b: Bounds | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function sameUnits(a: readonly MinimapUnit[], b: readonly MinimapUnit[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((unit, index) => {
    const other = b[index];
    return (
      unit.id === other.id &&
      unit.x === other.x &&
      unit.y === other.y &&
      unit.skinId === other.skinId &&
      unit.online === other.online &&
      unit.status === other.status &&
      unit.selected === other.selected &&
      unit.phase === other.phase
    );
  });
}

function sameBuildings(a: readonly MinimapBuilding[], b: readonly MinimapBuilding[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((building, index) => {
    const other = b[index];
    return (
      building.id === other.id &&
      building.x === other.x &&
      building.y === other.y &&
      building.size === other.size &&
      building.state === other.state &&
      building.failed === other.failed
    );
  });
}

function sameRegions(a: readonly MinimapRegion[], b: readonly MinimapRegion[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((region, index) => {
    const other = b[index];
    return (
      region.id === other.id &&
      region.x === other.x &&
      region.y === other.y &&
      region.width === other.width &&
      region.height === other.height &&
      region.cleared === other.cleared
    );
  });
}

/**
 * 两帧快照是否实质相同（组件的重绘闸门）。
 * why 要这个闸门：state 通道每次广播都会推一份新快照（引用必不同），
 *   逐帧重画 200×120 的画布纯属浪费（perf：没变就不重绘）。
 */
export function sameMinimapScene(a: MinimapScene, b: MinimapScene): boolean {
  return (
    sameViewport(a.viewport, b.viewport) &&
    sameUnits(a.units, b.units) &&
    sameBuildings(a.buildings, b.buildings) &&
    sameRegions(a.regions, b.regions)
  );
}
