/**
 * 文件职责：**core 任务状态 → 地图建筑 / 区域的纯映射与布局**（task_078）。
 *   方案来源：docs/DEMO-PLAN.md §5「地图：新大陆隐喻」——
 *   「任务 = 地块上的建筑。完成一片区域 → 点亮为『街区』」。
 * 输入：core/types 的 MissionView[]（编组任务）+ CharacterTask[]（角色任务），只读。
 * 输出：MapBoard（对账板）—— sync() 给出区域、建筑、**本次同步新发生的完成/点亮事件**。
 * 禁止事项：
 *   1. import phaser —— 本文件是纯逻辑，画出来是 objects/building-layer.ts 的事（node 单测直接引本文件）；
 *   2. import hud / app / vue / legacy —— 铁律：world 只认识 core/types；
 *   3. 持有第二份任务真相 —— 相位真相在 core（WorldState.missions / WorldState.tasks），
 *      本板只保存「上次同步时的相位」用于**识别状态跳变**（跳变才有动画，静态重绘不需要）；
 *   4. 自己判定业务真相（任务该不该完成）—— 完成与否由 core 的任务状态机说了算，
 *      本文件只把 core 的 status 翻译成「地基 / 施工 / 完工」三种建筑态。
 *
 * ============ 隐喻落到 v3 契约上的对应关系（v2 的「域」已退役，这里给出可落地的替代）============
 *   DEMO-PLAN 原文：项目 = 岛屿，域 = 区域，任务 = 建筑。
 *   v3 的 core 契约里没有「域/项目」（Zone 已在 v3 重构中退役，见 REFACTOR_PLAN_V3 §4），
 *   剩下的两级实体正好一一对应：
 *     - **区域（街区）= MissionView**（编组任务）：有标题（区域名浮字用 mission.title）、
 *       有相位（phase='done' 即整片区域收工）、有归属（unitIds）。
 *     - **建筑 = CharacterTask**（角色任务）：有 status（queued/running/completed/failed），
 *       正好对应三态：地基 → 施工 → 完工。
 *   一条角色任务用 missionId 挂在 mission 上（core/types 的 CharacterTask.missionId，
 *   task_076 加的字段）——这就是「楼在街区里」的归属关系；没挂 mission 的普通派发
 *   落进一块固定的「未归属任务」空地（FREE_REGION_*），不假装它属于某个区域。
 *
 * ============ 布局口径 ============
 *   战场被切成 7×5 = 35 个「地块格」。区域按**创建顺序**占格，
 *   但占格顺序是**从中心向外**（cellOrder）—— 第一个建的区域落在战场正中，
 *   默认镜头正对着那儿，直播时新区域一出现就在画面里（不是甩到角落看不见）。
 *   建筑在所属区域内按 4 列 × 3 行的固定位次排布（位次由任务创建顺序决定，稳定不跳）。
 *
 * ============ 溢出收敛（task_1797208212809_39，承接 task_1797204510339_29）============
 *   旧口径的 usedRows = ceil(任务数 / BUILDING_COLUMNS) **不受 BUILDING_ROWS = 3 约束**：
 *   单区域超过 12 个任务时，第 4 行起越过区域底板、与下方相邻区域的建筑叠在一起
 *   （12 区域 × 120 任务压屏实测，见 reports/ui-ab/2026-12-05/task-210-01/AB-stress.png；
 *   本单实测：单区 16 个任务 ⇒ 底边越界 96px，并与下方区域首行建筑实叠）。
 *   新口径分三档（纯几何、确定性：同输入同输出，零随机、零时钟）：
 *     ① 首屏（≤ 12 个任务）：4 列 × 3 行，**逐位复刻旧坐标**（一个像素都不动）。
 *     ② 单页收敛（13 ~ 单页容量）：在同一个地块格内扩列/扩行，
 *        列数 ≤ floor(页宽 / 占地)、行数 ≤ floor(页高 / 占地)
 *        ⇒ 行距恒 ≥ 占地 ⇒ 建筑互不重叠、恒在页内。
 *     ③ 分页（超出单页容量）：余下的任务摊到**相邻的空格**（每页 = 一个地块格），
 *        区域底板 = 主格 ∪ 页格；每一页都在战场边界内 ⇒ 相机开得到。
 *   红线：页只是**同一批任务的排布切分**，不新增第二份任务真相（任务本身仍只有 core 一份）。
 */

import type { WindowLightState } from '../../core/theme/visual-spec';
import type { Bounds, CharacterTask, MissionView, Point } from '../../core/types';
import type { BuildingVisualState } from '../appearance/building-part-registry';
import {
  phaseKeyForTaskStatus,
  phaseSpec,
  type TaskPhaseKey,
} from '../appearance/phase-animation';
import { DEFAULT_WORLD_BOUNDS } from '../camera/camera-math';

/** 建筑的三态（DEMO-PLAN §5「任务建筑三态」）。 */
export type BuildingState =
  /** 地基：灰描边空框（还没动工）。 */
  | 'foundation'
  /** 施工中：脚手架 + 小吊臂左右摆。 */
  | 'building'
  /** 完成：实心小塔 + 窗户逐个点亮。 */
  | 'done';

/**
 * 地块格列数（区域占位网格）。
 * why 取奇数：奇数列行才能让**正中那一格**的中心正好落在战场中心 ——
 *   默认镜头对着战场中心，第一个建的区域就该落在镜头正中（直播时新区域一出现就在画面里）。
 */
export const REGION_COLUMNS = 7;
/** 地块格行数（区域占位网格；与列数同为奇数，理由同上）。 */
export const REGION_ROWS = 5;
/** 区域矩形相对地块格的内缩（世界坐标 px）。 */
export const REGION_PADDING = 24;
/** 区域内建筑的列数。 */
export const BUILDING_COLUMNS = 4;
/** 区域内建筑的首屏行数（首屏容量 = BUILDING_COLUMNS × BUILDING_ROWS = 12 栋）。 */
export const BUILDING_ROWS = 3;
/** 建筑占地边长（世界坐标 px；与单位命中盒 48px 同尺度）。 */
export const BUILDING_SIZE = 48;
/**
 * 建筑占地之间至少留的横向间隙（px）—— 相邻楼的轮廓不粘连。
 * why 需要：密集排布时两个 48px 楼贴在一起会糊成一团，状态分不清。
 */
const BUILDING_MIN_GAP = 4;
/**
 * 建筑头顶的净空（px）：渲染层把施工吊臂、状态记号（?）、烟都画在建筑**上方**
 *   （building-layer.ts 的 PHASE_MARK_Y = -BUILDING_SIZE/2 - 20，烟更高）——
 *   纵向排布必须给它留位，否则上一行的楼会压住下一行的记号（状态就不可辨了，违背 owner 的「大数据量下状态仍可辨」）。
 */
const BUILDING_HEAD_CLEARANCE = 24;
/** 未挂 mission 的普通派发所占的空地区域 id。 */
export const FREE_REGION_ID = 'stratix:region:unassigned';
/** 未挂 mission 的普通派发所占的空地区域名（区域名浮字用）。 */
export const FREE_REGION_NAME = '未归属任务';

/** 一个区域（街区）的表现模型。 */
export interface MapRegion {
  /** 区域 id（= mission id；空地区域为 FREE_REGION_ID）。 */
  readonly id: string;
  /** 区域名（= mission title；空地区域为 FREE_REGION_NAME）。 */
  readonly name: string;
  /** 区域矩形（世界坐标）。 */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** 是否已点亮（区域内建筑全部完工 / mission 已收工）。 */
  readonly cleared: boolean;
  /** 区域内建筑数。 */
  readonly buildingCount: number;
}

export type FacilityType = 'workshop' | 'library' | 'laboratory' | 'studio';

/** 任务类型 → 设施的固定注册表；多 kind 可共用设施，未知类型回通用工坊。 */
export function facilityTypeForKind(kind?: string): FacilityType {
  switch (kind) {
    case 'research':
    case 'writing':
    case 'teaching':
      return 'library';
    case 'test':
    case 'testing':
    case 'review':
      return 'laboratory';
    case 'design':
    case 'art':
      return 'studio';
    default:
      return 'workshop';
  }
}

/** 下游工位是否可点亮：所有显式上游都存在且 completed；缺失绝不按完成处理。 */
export function taskStationLit(task: CharacterTask, tasks: readonly CharacterTask[]): boolean {
  return (task.dependsOn ?? []).every((dependencyId) =>
    tasks.some((candidate) => candidate.id === dependencyId && candidate.status === 'completed')
  );
}

/** 一栋建筑（= 一条角色任务）的表现模型。 */
export interface MapBuilding {
  /** 建筑 id（= task id）。 */
  readonly id: string;
  /** 所属区域 id。 */
  readonly regionId: string;
  /** 建筑中心（世界坐标）。 */
  readonly x: number;
  readonly y: number;
  /** 建筑态。 */
  readonly state: BuildingState;
  /** 建筑合成器六态（MapBoard 必定投影；可选仅为兼容旧结构化夹具）。 */
  readonly visualState?: BuildingVisualState;
  /**
   * 任务相位（**六相位**，@since mission_1796651148231_6）。
   *
   * why 要带这一维：建筑三态只分得出「地基 / 施工 / 完工」，
   *   分不出「推进中」与「等裁决」、也分不出「失败」与「取消」——
   *   而这两种结局在画面上必须分得开（叉 + 烟 vs 斜杠 + 不冒烟）。
   */
  readonly phase: TaskPhaseKey;
  /**
   * 是否为**失败**工地（表现上给一圈绯红提示 + 出烟，仍是「地基」态）。
   *
   * @since task-214 契约增补③：本字段**只认 failed**（此前它把 failed 与 cancelled 并成一个
   *   布尔 —— 表现层因此分不出「出了问题」与「不做了」）。取消另看 {@link cancelled}。
   * @since mission_1796651148231_6：画面区分的主口径改走 {@link phase}（六相位规格表），
   *   布尔位保留给渲染层的跳变比较（queued↔cancelled 同 state 同 failed 位 ⇒ 必须比 cancelled 才重画）。
   */
  readonly failed: boolean;
  /**
   * 是否为**取消**工地（表现上给一圈灰色提示，仍是「地基」态，**不出烟** —— 取消不是出了问题）。
   *
   * @since task-214 契约增补③：与 {@link failed} 拆开的那一半。
   */
  readonly cancelled: boolean;
  /**
   * 窗光四态（渲染层据此点窗：夜里按状态点亮，白天只有玻璃底色）。
   * why 带上这一维：建筑三态只分得出「地基 / 施工 / 完工」，
   *   分不出「失败」与「取消」—— 合成稿里这两种窗光不同（绯红 vs 灰）。
   */
  readonly windowLight: WindowLightState;
  /** 任务类型与设施语义（设施类型 × kind 的确定映射）。 */
  readonly kind?: string;
  readonly facilityType?: FacilityType;
  /** 真实前置任务声明与当前工位点亮结果（MapBoard 必定投影）。 */
  readonly dependsOn?: readonly string[];
  readonly stationLit?: boolean;
}

/** 一次对账的产物：当前全貌 + 本次新发生的跳变事件。 */
export interface MapSyncResult {
  readonly regions: readonly MapRegion[];
  readonly buildings: readonly MapBuilding[];
  /** 本次同步中「刚变成完工」的建筑 id（渲染层据此逐窗点亮）。 */
  readonly completedBuildingIds: readonly string[];
  /** 本次同步中「刚被认领」的建筑 id（task_077：渲染层据此 3D 翻卡）。 */
  readonly claimedBuildingIds: readonly string[];
  /** 本次同步中「刚点亮」的区域 id（渲染层据此做一次性过渡）。 */
  readonly clearedRegionIds: readonly string[];
}

/**
 * 角色任务状态 → 建筑态。
 *   queued            → 地基（还没动工）
 *   running           → 施工中
 *   awaiting_approval → 施工中（等裁决，工期未停 —— 与 core 的「非终态」口径一致）
 *   completed         → 完工
 *   failed/cancelled  → 地基（工地停了；failed 给红提示、cancelled 给灰提示 —— task-214 契约增补③拆开）
 *
 * @since mission_1796651148231_6：三态的映射改从**六相位规格表**取
 *   （appearance/phase-animation.ts）—— 建筑侧与角色侧共用同一份相位口径。
 */
export function buildingStateFor(task: CharacterTask): BuildingState {
  return phaseSpec(phaseKeyForTaskStatus(task.status)).building;
}

/**
 * 角色任务状态 → 任务相位（六相位）。
 * @param task 角色任务。
 */
export function buildingPhaseFor(task: CharacterTask): TaskPhaseKey {
  return phaseKeyForTaskStatus(task.status);
}

/** 任务 → 建筑合成器六态。 */
export function buildingVisualStateFor(task: CharacterTask): BuildingVisualState {
  return buildingVisualStateForPhase(buildingPhaseFor(task));
}

/** 相位 → 六态；隐藏态由渲染方显式选择，core 不伪造第七种任务状态。 */
export function buildingVisualStateForPhase(phase: TaskPhaseKey): BuildingVisualState {
  switch (phase) {
    case 'running':
    case 'awaiting_approval':
      return 'construction';
    case 'completed':
      return 'complete';
    case 'failed':
      return 'damaged';
    case 'cancelled':
      return 'abandoned';
    default:
      return 'foundation';
  }
}

/**
 * 失败工地（仍是地基态，另作红色提示）。
 *
 * @since task-214 契约增补③：**只认 failed**（此前把 cancelled 也算进来 ——
 *   表现层据此分不出「出了问题」与「不做了」）。取消那一半见 {@link buildingCancelled}。
 */
export function buildingFailed(task: CharacterTask): boolean {
  return task.status === 'failed';
}

/**
 * 取消工地（仍是地基态，另作灰色提示）。
 *
 * @since task-214 契约增补③：与 {@link buildingFailed} 拆开的那一半 ——
 *   取消是「不做了」，不是「出了问题」；窗光已分四态（灰 = 取消），这里把布尔位也分开。
 */
export function buildingCancelled(task: CharacterTask): boolean {
  return task.status === 'cancelled';
}

/**
 * 只有**失败**才冒烟（@since mission_1796651148231_6）。
 *
 * why 把「取消」摘出去：取消是「不做了」，失败是「出了问题」——
 *   两者都冒烟 ⇒ 画面上分不出这两种结局（此前正是如此）。
 *   取消另有记号（斜杠，灰色）。
 */
export function buildingSmokes(task: CharacterTask): boolean {
  return phaseSpec(phaseKeyForTaskStatus(task.status)).smoke;
}

/**
 * 任务状态 → **窗光四态**（task-214 §1：窗的光 = 状态）。
 *
 *   琥珀（progress）= 推进 / 待批 · 翠绿（success）= 完成 · 绯红（danger）= 失败 · 灰（cancelled）= 取消
 *
 * why 与 buildingFailed 分开：失败与取消是两种结局 —— 失败是「出了问题」，
 *   取消是「不做了」。buildingFailed 把两者并成一个布尔（工地停了），
 *   但窗光要分得清这两种光，故另立一个四态映射。
 * why queued 也归 progress：还没开工的工地窗子是暗的，读不出「待办」；
 *   而琥珀在合成稿里本就是「推进 / 待批」这一档（含待批），归一档不新增语义。
 */
export function windowLightStateFor(task: CharacterTask): WindowLightState {
  return windowLightStateForPhase(buildingPhaseFor(task));
}

export function windowLightStateForPhase(phase: TaskPhaseKey): WindowLightState {
  switch (phase) {
    case 'completed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'progress';
  }
}

/**
 * 地块格的中心点序列：**从中心向外**（同环内从上到下、从左到右）。
 * why 中心优先：默认镜头对着战场中心，第一个建的区域要落在镜头里，
 *   否则直播时新区域一出现就在画面外（看得见的建筑才有「进度感」）。
 */
export function regionCellCenters(bounds: Bounds): readonly Point[] {
  const cellWidth = bounds.width / REGION_COLUMNS;
  const cellHeight = bounds.height / REGION_ROWS;
  const centerColumn = (REGION_COLUMNS - 1) / 2;
  const centerRow = (REGION_ROWS - 1) / 2;
  const cells: { point: Point; ring: number }[] = [];
  for (let column = 0; column < REGION_COLUMNS; column += 1) {
    for (let row = 0; row < REGION_ROWS; row += 1) {
      cells.push({
        point: {
          x: bounds.x + (column + 0.5) * cellWidth,
          y: bounds.y + (row + 0.5) * cellHeight,
        },
        ring: Math.max(Math.abs(column - centerColumn), Math.abs(row - centerRow)),
      });
    }
  }
  cells.sort((a, b) => a.ring - b.ring || a.point.y - b.point.y || a.point.x - b.point.x);
  return cells.map((cell) => cell.point);
}

/**
 * 一页（= 一个地块格）的布局计划（纯几何、确定性）。
 *
 * why 要有计划而不是直接算坐标：排布要能被单测断言（回归断言清单写的就是这份计划），
 *   且分页/扩列的决策必须与「画在哪」分开 —— 计划是数据，坐标是投影。
 */
export interface RegionLayoutPlan {
  /** 每页的列数（行距/列距都按占地不重叠推导）。 */
  readonly columns: number;
  /** 每页的行数（行距 = 页高 / 行数）。 */
  readonly pageRows: number;
  /** 每页最多容纳的建筑数（= columns × pageRows）。 */
  readonly pageCapacity: number;
  /** 页数（1 = 单个地块格放得下）。 */
  readonly pages: number;
}

/**
 * 区域布局计划：单区域放 n 个任务怎么排（纯函数、确定性、零 IO）。
 *
 * 三档（task_1797208212809_39）：
 *   ① 首屏（n ≤ 12）：4 列 × 3 行 —— 逐位复刻旧布局，坐标一个像素都不动。
 *   ② 单页收敛（12 < n ≤ 单页容量）：在同一页里扩列/扩行。
 *      列数上限 = floor(页宽 / (占地 + 间隙))、行数上限 = floor(页高 / (占地 + 间隙 + 头顶净空))
 *      ⇒ 列距、行距恒 ≥ 占地 ⇒ 建筑互不重叠、恒在页内（旧口径的越界根因就是行距按 3 切、第 4 行越底）。
 *   ③ 分页（n > 单页容量）：拆成若干页，每页占一个地块格（见 MapBoard 的征格台账）。
 *
 * 硬约束：同输入同输出（无随机、无时钟）；一个任务都不丢（页数向上取整，末页可不满）。
 */
export function planRegionLayout(
  taskCount: number,
  regionWidth: number,
  regionHeight: number
): RegionLayoutPlan {
  const firstScreenCapacity = BUILDING_COLUMNS * BUILDING_ROWS;
  if (taskCount <= firstScreenCapacity) {
    return {
      columns: BUILDING_COLUMNS,
      pageRows: BUILDING_ROWS,
      pageCapacity: firstScreenCapacity,
      pages: 1,
    };
  }
  // 列数：先按「行数上限装得下任务数」算（列上限 = floor(页宽 / (占地 + 间隙))）。
  const maxColumns = Math.max(1, Math.floor(regionWidth / (BUILDING_SIZE + BUILDING_MIN_GAP)));
  // 行数：按列数算（行上限 = floor(页高 / (占地 + 间隙 + 头顶净空))）。
  const maxRows = Math.max(
    1,
    Math.floor(regionHeight / (BUILDING_SIZE + BUILDING_MIN_GAP + BUILDING_HEAD_CLEARANCE))
  );
  const columns = Math.min(maxColumns, Math.max(BUILDING_COLUMNS, Math.ceil(taskCount / maxRows)));
  const pageRows = Math.min(maxRows, Math.max(BUILDING_ROWS, Math.ceil(taskCount / columns)));
  const pageCapacity = columns * pageRows;
  return {
    columns,
    pageRows,
    pageCapacity,
    pages: Math.max(1, Math.ceil(taskCount / pageCapacity)),
  };
}

/**
 * 格坐标（行/列）→ 环序格序号对照表（分页征格按「上下左右」找邻格用）。
 * why 需要：ring 序（从中心向外）里「正下方一格」的序号差不是常数 ⇒ 必须换算回行主序坐标才能定邻居。
 */
function buildCellIndexGrid(bounds: Bounds, cells: readonly Point[]): readonly (readonly number[])[] {
  const cellWidth = bounds.width / REGION_COLUMNS;
  const cellHeight = bounds.height / REGION_ROWS;
  const grid: number[][] = [];
  for (let row = 0; row < REGION_ROWS; row += 1) {
    const line: number[] = [];
    for (let column = 0; column < REGION_COLUMNS; column += 1) {
      const x = bounds.x + (column + 0.5) * cellWidth;
      const y = bounds.y + (row + 0.5) * cellHeight;
      let index = -1;
      for (let i = 0; i < cells.length; i += 1) {
        const cell = cells[i]!;
        if (cell.x === x && cell.y === y) {
          index = i;
          break;
        }
      }
      line.push(index);
    }
    grid.push(line);
  }
  return grid;
}

/** 环序格序号 → 行主序坐标（分页征格找邻格用）。 */
function cellGridPosition(
  bounds: Bounds,
  cells: readonly Point[],
  cellIndex: number
): { row: number; column: number } {
  const cellWidth = bounds.width / REGION_COLUMNS;
  const cellHeight = bounds.height / REGION_ROWS;
  const point = cells[cellIndex]!;
  return {
    row: Math.round((point.y - bounds.y) / cellHeight - 0.5),
    column: Math.round((point.x - bounds.x) / cellWidth - 0.5),
  };
}

export interface MapBoardOptions {
  /** 战场边界（默认 core 的 WORLD_BOUNDS）。 */
  readonly bounds?: Bounds;
}

/**
 * 地图对账板：core 的任务状态 → 区域/建筑布局 + 跳变事件。
 * 纯逻辑（零 Phaser、零 IO、零时钟）—— 时间相关的动画在渲染层，本板只报「跳了」。
 */
export class MapBoard {
  private readonly bounds: Bounds;
  /** 地块格中心序列（从中心向外；构造时算一次，全生命周期不变）。 */
  private readonly cells: readonly Point[];
  /** 格坐标（行/列）→ 环序格序号（分页征格按格坐标找邻格）。 */
  private readonly cellIndexByGrid: readonly (readonly number[])[];
  /** 区域 id → 占用的地块格序号（保证区域位置不随新增任务漂移）。 */
  private readonly regionSlots = new Map<string, number>();
  /** 上次同步时的建筑态（用来识别「刚完工」）。 */
  private readonly lastStates = new Map<string, BuildingState>();
  /** 已点亮的区域（用来识别「刚点亮」，点亮只做一次性过渡）。 */
  private readonly clearedRegions = new Set<string>();
  /**
   * 分页征格台账：格序号 → 征用方区域 id（task_1797208212809_39）。
   * why 持久化：征格是**占位**（跟区域一起跨对账保持，位置不漂移）；
   *   征用方区域消失或任务数回落时由下一次 sync 释放，reset() 全量回收。
   */
  private readonly pageCells = new Map<number, string>();
  private nextSlot = 0;

  constructor(options: MapBoardOptions = {}) {
    this.bounds = options.bounds ?? DEFAULT_WORLD_BOUNDS;
    this.cells = regionCellCenters(this.bounds);
    this.cellIndexByGrid = buildCellIndexGrid(this.bounds, this.cells);
  }

  /**
   * 用一次状态广播对账全图。
   * @param missions 编组任务（= 区域）。顺序即占格顺序。
   * @param tasks 角色任务（= 建筑）。missionId 决定它落在哪个区域里。
   */
  sync(missions: readonly MissionView[], tasks: readonly CharacterTask[]): MapSyncResult {
    const regionIds = new Set<string>();
    const missionById = new Map<string, MissionView>();
    for (const mission of missions) {
      if (!mission.id || regionIds.has(mission.id)) continue;
      regionIds.add(mission.id);
      missionById.set(mission.id, mission);
    }

    // 任务按归属分组：挂着 mission 的进对应区域，其余进「未归属任务」空地。
    const tasksByRegion = new Map<string, CharacterTask[]>();
    const freeTasks: CharacterTask[] = [];
    for (const task of tasks) {
      const missionId = task.missionId ?? null;
      if (missionId !== null && regionIds.has(missionId)) {
        const bucket = tasksByRegion.get(missionId);
        if (bucket) bucket.push(task);
        else tasksByRegion.set(missionId, [task]);
      } else {
        freeTasks.push(task);
      }
    }
    if (freeTasks.length > 0) {
      tasksByRegion.set(FREE_REGION_ID, freeTasks);
    }

    // 区域顺序：mission 在前（保持 core 的数组顺序 = 创建顺序），空地区域垫后。
    const orderedRegionIds: string[] = missions
      .map((mission) => mission.id)
      .filter((id, index, all) => id.length > 0 && all.indexOf(id) === index);
    if (tasksByRegion.has(FREE_REGION_ID)) orderedRegionIds.push(FREE_REGION_ID);

    const cells = this.cells;
    const cellWidth = this.bounds.width / REGION_COLUMNS;
    const cellHeight = this.bounds.height / REGION_ROWS;
    const width = Math.max(BUILDING_SIZE, cellWidth - REGION_PADDING * 2);
    const height = Math.max(BUILDING_SIZE, cellHeight - REGION_PADDING * 2);

    // ① 主格先定：所有区域按创建顺序占格（占格不回收、位置不漂移）。
    //    why 分页之前定：某个区域任务变多要摊到邻格时，不该把别的区域的主格挤走。
    const slotsByRegion = new Map<string, number>();
    for (const regionId of orderedRegionIds) {
      slotsByRegion.set(regionId, this.slotFor(regionId));
    }
    // 主格占用表（格序号 → 区域 id）：分页征格不许碰别人的主格。
    const primaryOwnerByCell = new Map<number, string>();
    for (const [regionId, slot] of this.regionSlots) {
      primaryOwnerByCell.set(slot % cells.length, regionId);
    }

    // ② 释放上一轮征用的页：区域消失 ⇒ 页归还原主（不占着空地）。
    const liveRegionIds = new Set(orderedRegionIds);
    for (const [cellIndex, owner] of Array.from(this.pageCells.entries())) {
      if (!liveRegionIds.has(owner)) this.pageCells.delete(cellIndex);
    }

    const regions: MapRegion[] = [];
    const buildings: MapBuilding[] = [];

    for (const regionId of orderedRegionIds) {
      const slot = slotsByRegion.get(regionId)!;
      const primaryCellIndex = slot % cells.length;

      // 释放本区域上一次征用的页（任务数波动时不留残页）。
      for (const [cellIndex, owner] of Array.from(this.pageCells.entries())) {
        if (owner === regionId) this.pageCells.delete(cellIndex);
      }

      const regionTasks = [...(tasksByRegion.get(regionId) ?? [])].sort(compareTasks);
      // 布局计划（三档：首屏 / 单页收敛 / 分页）—— 纯几何、确定性。
      const plan = planRegionLayout(regionTasks.length, width, height);

      // 分页：单页装不下时，把余下的任务摊到**相邻空格**（每页 = 一个地块格）。
      const pageCellIndices: number[] = [primaryCellIndex];
      if (plan.pages > 1) {
        const claimed = this.claimPageCells(primaryCellIndex, plan.pages - 1, (cellIndex) => {
          if (cellIndex === primaryCellIndex) return false;
          if (this.pageCells.has(cellIndex)) return false; // 别人（或自己上一轮）的页
          if (primaryOwnerByCell.has(cellIndex)) return false; // 别人的主格
          return true;
        });
        for (const cellIndex of claimed) {
          this.pageCells.set(cellIndex, regionId);
          pageCellIndices.push(cellIndex);
        }
      }

      // 每页的任务切片：第 p 页 = [p × 单页容量, (p+1) × 单页容量)（末页可不满）。
      const ranges: { from: number; to: number }[] = [];
      let cursor = 0;
      for (let page = 0; page < pageCellIndices.length; page += 1) {
        const from = cursor;
        const to = Math.min(regionTasks.length, from + plan.pageCapacity);
        ranges.push({ from, to });
        cursor = to;
      }
      // 兜底：战场格被占满且本区域超单页容量 ⇒ 余下的任务挤进最后一页
      //      （行距被压缩：不越界优先于不重叠；这是唯一会触发的极端路径）。
      if (cursor < regionTasks.length && ranges.length > 0) {
        ranges[ranges.length - 1]!.to = regionTasks.length;
      }

      // 逐页排布：页内位次从 0 起（跨页不重复、不跳）。
      const regionBuildings: MapBuilding[] = [];
      let boardLeft = Number.POSITIVE_INFINITY;
      let boardTop = Number.POSITIVE_INFINITY;
      let boardRight = Number.NEGATIVE_INFINITY;
      let boardBottom = Number.NEGATIVE_INFINITY;
      for (let page = 0; page < pageCellIndices.length; page += 1) {
        const cellIndex = pageCellIndices[page]!;
        const cell = cells[cellIndex]!;
        // 占格数超过格子总数时（同格叠加）沿右下错开一点，避免完全重叠。
        const wrapOffset = Math.floor(cellIndex / cells.length) * 32;
        const pageX = cell.x - width / 2 + wrapOffset;
        const pageY = cell.y - height / 2 + wrapOffset;
        boardLeft = Math.min(boardLeft, pageX);
        boardTop = Math.min(boardTop, pageY);
        boardRight = Math.max(boardRight, pageX + width);
        boardBottom = Math.max(boardBottom, pageY + height);

        const range = ranges[page]!;
        for (let index = range.from; index < range.to; index += 1) {
          regionBuildings.push(
            this.toBuilding(
              regionTasks[index]!,
              regionId,
              pageX,
              pageY,
              width,
              height,
              index - range.from,
              range.to - range.from,
              plan.columns,
              plan.pageRows,
              taskStationLit(regionTasks[index]!, tasks)
            )
          );
        }
      }
      buildings.push(...regionBuildings);

      const mission = missionById.get(regionId);
      const allDone =
        regionBuildings.length > 0 && regionBuildings.every((building) => building.state === 'done');
      // 区域点亮的两个口径（任一成立即点亮）：
      //   ① mission 收工（core 的 phase='done' —— 区域整体完工的权威信号）；
      //   ② 区域内每栋建筑都完工（core 尚未翻转 mission 相位时的等价表现）。
      const cleared = mission ? mission.phase === 'done' || allDone : allDone;

      regions.push({
        id: regionId,
        name: mission ? mission.title.trim() || '未命名区域' : FREE_REGION_NAME,
        // 区域底板 = 主格 ∪ 所有页格（分页时底板跟着长，渲染/小地图按矩形投影自动对齐）。
        x: boardLeft,
        y: boardTop,
        width: boardRight - boardLeft,
        height: boardBottom - boardTop,
        cleared,
        buildingCount: regionBuildings.length,
      });
    }

    // 跳变识别：建筑刚完工 / 刚被认领 / 区域刚点亮。
    const completedBuildingIds: string[] = [];
    const claimedBuildingIds: string[] = [];
    const liveIds = new Set<string>();
    for (const building of buildings) {
      liveIds.add(building.id);
      const previous = this.lastStates.get(building.id);
      if (building.state === 'done' && previous !== 'done') completedBuildingIds.push(building.id);
      // 认领（task_077）：从「地基」跳到「施工」= 有人接单了 → 翻卡演出。
      // why 要求 previous 存在：首次对账看到的就是施工中的任务（早于本次会话开工），
      //   那不是"刚刚被认领"，不该翻卡（否则每次进场满屏翻卡）。
      if (
        building.state === 'building' &&
        previous !== undefined &&
        previous !== 'building'
      ) {
        claimedBuildingIds.push(building.id);
      }
      this.lastStates.set(building.id, building.state);
    }
    for (const id of Array.from(this.lastStates.keys())) {
      if (!liveIds.has(id)) this.lastStates.delete(id);
    }

    const clearedRegionIds: string[] = [];
    for (const region of regions) {
      if (region.cleared && !this.clearedRegions.has(region.id)) clearedRegionIds.push(region.id);
      if (region.cleared) this.clearedRegions.add(region.id);
      else this.clearedRegions.delete(region.id);
    }

    return { regions, buildings, completedBuildingIds, claimedBuildingIds, clearedRegionIds };
  }

  /**
   * 析构：把四份表现态清回「刚 new 出来」的样子。
   * why 需要显式析构（对称于 dsh 的 `ctx.effect` / disposer —— 注册即 effect，卸载自动逆序回收）：
   *   Phaser 的 `scene.start` 不重建场景实例 ⇒ 同一个 board 会跨副本复用。
   *   残留的后果：槽位不回收 ⇒ 新副本的区域排到旧格子后面；lastStates 残留 ⇒ 本来就完工的
   *   任务被误判成「刚完工」（多演一次动画）；clearedRegions 残留 ⇒ 点亮过渡被吞掉。
   *   不靠「场景被重建」侥幸回收 —— 析构必须是对称的、显式的。
   */
  reset(): void {
    this.regionSlots.clear();
    this.pageCells.clear();
    this.lastStates.clear();
    this.clearedRegions.clear();
    this.nextSlot = 0;
  }

  /**
   * 分页征格：从主格出发，广度优先找**空格**（邻格、连通、顺序固定）。
   *
   * why 广度优先：征到的页要紧贴主格 ⇒ 区域底板（主格 ∪ 页格）不会横跨半个战场。
   * why 只走空格：页集与主格**连通** ⇒ 底板是紧凑的一片，不夹进别人的主格。
   * why 固定邻居顺序：同输入同输出（不能依赖 Map 的迭代顺序）。
   *
   * @param primaryCellIndex 主格序号（征格的起点）。
   * @param needed 需要的页数（不足则少征 —— 剩下的任务由 sync 兵底挤进最后一页）。
   * @param isFree 判定某格是否可征用。
   */
  private claimPageCells(
    primaryCellIndex: number,
    needed: number,
    isFree: (cellIndex: number) => boolean
  ): number[] {
    const claimed: number[] = [];
    if (needed <= 0) return claimed;
    const visited = new Set<number>([primaryCellIndex]);
    const queue: number[] = [primaryCellIndex];
    while (queue.length > 0 && claimed.length < needed) {
      const current = queue.shift()!;
      const { row, column } = cellGridPosition(this.bounds, this.cells, current);
      // 邻居顺序固定：下 → 上 → 左 → 右（页优先往下长，读图时「下方溢出」最自然）。
      const neighbors: { row: number; column: number }[] = [
        { row: row + 1, column },
        { row: row - 1, column },
        { row, column: column - 1 },
        { row, column: column + 1 },
      ];
      for (const neighbor of neighbors) {
        if (neighbor.row < 0 || neighbor.row >= REGION_ROWS) continue;
        if (neighbor.column < 0 || neighbor.column >= REGION_COLUMNS) continue;
        const cellIndex = this.cellIndexByGrid[neighbor.row]![neighbor.column]!;
        if (visited.has(cellIndex)) continue;
        visited.add(cellIndex);
        if (!isFree(cellIndex)) continue;
        claimed.push(cellIndex);
        queue.push(cellIndex);
        if (claimed.length >= needed) break;
      }
    }
    return claimed;
  }

  /** 区域占格：已占过的沿用旧格（位置不漂移），新区域取下一个空位（跳过被分页征用的格）。 */
  private slotFor(regionId: string): number {
    const existing = this.regionSlots.get(regionId);
    if (existing !== undefined) return existing;
    // 新区域不能压在别人分页征用的格上（task_1797208212809_39）：先到先得，跳过已征格。
    let slot = this.nextSlot;
    while (this.pageCells.has(slot % this.cells.length)) slot += 1;
    this.nextSlot = slot + 1;
    this.regionSlots.set(regionId, slot);
    return slot;
  }

  /**
   * 任务 → 建筑：页内位次 → 页内坐标；相位 → 三态。
   *
   * why 入参收窄到「页内」：旧口径的 usedRows 按**区域内总任务数**算
   *   （ceil(总任务数 / 4)），单区域超过 12 个任务时第 4 行起越过页底，
   *   与下方相邻区域的建筑实叠（12×120 压屏实测）。现在 usedRows 按**页内任务数**算，
   *   行距按实际用到的行数均分页高 ⇒ 恒不越页底。
   */
  private toBuilding(
    task: CharacterTask,
    regionId: string,
    regionX: number,
    regionY: number,
    regionWidth: number,
    regionHeight: number,
    index: number,
    siblingCount: number,
    columns: number,
    pageRows: number,
    stationLit: boolean
  ): MapBuilding {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const spacingX = regionWidth / columns;
    // 用到的行在区域里**纵向居中**：区域底板是固定的地块格（不随任务数变形），
    // 建筑排布跟着实际行数居中 —— 空地多时不会把楼挤在边角上。
    const usedRows = Math.ceil(siblingCount / columns);
    // 行距 = 页高 / 实际用到的行数（页行数作下限：首屏恒 3 行，与旧版逐位一致）。
    // why 不再按 BUILDING_ROWS 切：切 3 份时第 4 行必然越出页底（旧口径的越界根因）。
    const effectiveRows = Math.max(pageRows, usedRows);
    const spacingY = regionHeight / effectiveRows;
    const blockHeight = usedRows * spacingY;
    const blockTop = Math.max(regionY, regionY + (regionHeight - blockHeight) / 2);
    return {
      id: task.id,
      regionId,
      x: regionX + spacingX * (column + 0.5),
      y: blockTop + spacingY * (row + 0.5),
      state: buildingStateFor(task),
      visualState: buildingVisualStateFor(task),
      phase: buildingPhaseFor(task),
      failed: buildingFailed(task),
      cancelled: buildingCancelled(task),
      windowLight: windowLightStateFor(task),
      ...(task.kind !== undefined ? { kind: task.kind } : {}),
      facilityType: facilityTypeForKind(task.kind),
      ...(task.dependsOn !== undefined ? { dependsOn: [...task.dependsOn] } : {}),
      stationLit,
    };
  }
}

/** 任务排序：创建时间优先，同刻按 id 兜底（保证位次稳定）。 */
function compareTasks(a: CharacterTask, b: CharacterTask): number {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id.localeCompare(b.id);
}
