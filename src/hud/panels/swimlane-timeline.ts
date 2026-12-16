/**
 * 泳道时序映射与依赖边几何（第二刀 · docs/PRODUCT-task-cards.md §5）。
 *
 * 两块纯函数：
 *   1. **时序映射**：把「组内段」映到一张 *行 = 泳道 / 列 = 依赖步序* 的网格；
 *      列号 = 组内拓扑序 ⇒ 同一条依赖链上的段天然左→右对齐（同一水平时序轴上）。
 *   2. **依赖边几何**：上游卡右缘 → 下游卡左缘的折线（SVG path），供 view 直接画箭头。
 *
 * why 纯函数：时序映射与连线几何都不该依赖 DOM —— jsdom 里量不到布局，
 *   放进纯函数才能被守卫真正钉住（测的是「谁在第几列第几行」与「路径从哪到哪」）。
 */

import type { SwimlaneGroup } from './swimlane-catalog';

/** 一段在时序网格里的位置。 */
export interface SwimlaneTimelineCell {
  readonly taskId: string;
  /** 行号 = 泳道序号（0 起，上到下）。 */
  readonly rowIndex: number;
  /** 列号 = 依赖步序（0 起，左到右）。 */
  readonly columnIndex: number;
}

/** 一组的时序网格。 */
export interface SwimlaneTimeline {
  /** 行数 = 泳道数。 */
  readonly rowCount: number;
  /** 列数 = 可见段数（每列至多一段 —— 一段就是一条依赖链上的一步）。 */
  readonly columnCount: number;
  readonly cells: readonly SwimlaneTimelineCell[];
  /** 时序轴的列标签（步骤 1..N）。 */
  readonly axisLabels: readonly string[];
  /** 时序轴的**列头明细**（第三刀）：每列 = 一步 = 一段 ⇒ 列头带段标题。 */
  readonly axis: readonly SwimlaneAxisEntry[];
}

/**
 * 一列的列头明细（第三刀）。
 *
 * why 列头要带段名：轴上只有「步骤 N」时，读者得在卡面与段序链之间来回找「这一步是谁」。
 *   列 = 步序 = 一段 ⇒ 列头直接写这段的标题 ⇒ 轴自己说得清（v2 裁决 §5 的 N3 债）。
 */
export interface SwimlaneAxisEntry {
  /** 步序（1 起）。 */
  readonly step: number;
  /** 列标签（步骤 1..N）。 */
  readonly label: string;
  /** 该列对应的段（列 = 步序 = 一段）。 */
  readonly taskId: string;
  /** 段标题**逐字**全文（悬停 / 展开层里给的就是它）。 */
  readonly title: string;
  /** 列头显示用的标题（长名截断）。 */
  readonly displayTitle: string;
  /** 显示标题是不是截断过的（true ⇒ 需要悬停 / 展开才看得到全文）。 */
  readonly truncated: boolean;
}

/** 列头标题的显示上限（超出截断；逐字全文在悬停 title 与展开层里）。 */
export const SWIMLANE_AXIS_TITLE_MAX = 14;

/**
 * 列头标题截断。
 *
 * why 截断而不是省略号硬塞：列宽有下限（240px），标题比列宽长时硬塞会把相邻列推歪；
 *   截断后长度有界（≤ max），而逐字全文仍由悬停 title / 展开层给出 ⇒ 不丢信息。
 */
export function truncateAxisTitle(title: string, max = SWIMLANE_AXIS_TITLE_MAX): string {
  const trimmed = title.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

/**
 * 时序映射：列 = 拓扑序（依赖先后），行 = 泳道。
 *
 * why 列用「可见段里的第几位」而不是段自己的 order：order 是组内**全量**拓扑序，
 *   段数超上限被折叠时 order 会跳号 ⇒ 直接当列号会画出空列。
 *   这里按可见段重新编号 ⇒ 列号连续、每列恰好一段。
 * why 排序带 taskId 兜底：同一份数据两次取数必须画出同一张图（确定性）。
 */
export function resolveSwimlaneTimeline(group: SwimlaneGroup): SwimlaneTimeline {
  const rowIndex = new Map<string, number>();
  group.lanes.forEach((lane, index) => rowIndex.set(lane.key, index));

  const ordered = group.lanes
    .flatMap((lane) => lane.segments)
    .sort((a, b) => a.order - b.order || a.taskId.localeCompare(b.taskId));

  const cells: SwimlaneTimelineCell[] = ordered.map((segment, columnIndex) => ({
    taskId: segment.taskId,
    rowIndex: rowIndex.get(segment.laneKey) ?? 0,
    columnIndex,
  }));

  // 列头明细（第三刀）：列 = 步序 = 一段 ⇒ 列头带这一段的标题（长名截断，全文随悬停/展开给出）。
  const axis: SwimlaneAxisEntry[] = ordered.map((segment, index) => {
    const displayTitle = truncateAxisTitle(segment.title);
    return {
      step: index + 1,
      label: `步骤 ${index + 1}`,
      taskId: segment.taskId,
      title: segment.title,
      displayTitle,
      truncated: displayTitle !== segment.title,
    };
  });

  return {
    rowCount: group.lanes.length,
    columnCount: ordered.length,
    cells,
    axisLabels: axis.map((entry) => entry.label),
    axis,
  };
}

/** 查一段在时序网格里的位置（找不到就是 null —— 不猜位置）。 */
export function timelineCellOf(
  timeline: SwimlaneTimeline,
  taskId: string,
): SwimlaneTimelineCell | null {
  return timeline.cells.find((cell) => cell.taskId === taskId) ?? null;
}

/** 矩形（相对时序网格左上角）。 */
export interface SwimlaneEdgeRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** 一条依赖边的画法。 */
export interface SwimlaneEdgeGeometry {
  /** SVG path 的 d（不含 fill/stroke —— 颜色由 view 决定）。 */
  readonly path: string;
  /** 箭头三角形的三点（SVG polygon points）。 */
  readonly arrow: string;
  /** 箭头尖端坐标（应贴住下游卡的左缘）。 */
  readonly tipX: number;
  readonly tipY: number;
}

/** 箭头三角形边长（px）。 */
const ARROW_SIZE = 9;

/**
 * 依赖边几何：上游卡右缘 → 下游卡左缘（折线 + 箭头）。
 *
 * why 折线走在**列间空隙**里：时序网格里每列至多一段 ⇒ 折线的竖直段落在空列区，
 *   不会横穿别人的卡面（横穿会读成「依赖了中间那张卡」）。
 * why 终点贴住下游卡左缘：箭头尖 = 依赖指向的那一段，位置不含糊。
 */
export function swimlaneEdgeGeometry(
  from: SwimlaneEdgeRect,
  to: SwimlaneEdgeRect,
): SwimlaneEdgeGeometry {
  const fromY = (from.top + from.bottom) / 2;
  const toY = (to.top + to.bottom) / 2;
  // 空隙宽度：夹在 2..12px 之间（列间距通常 12px ⇒ 竖直段贴在上游卡右缘外侧）。
  const span = to.left - from.right;
  const room = Math.max(2, Math.min(12, span - 2));
  const elbowX = Math.max(from.right, to.left - room);
  const arrowSize = Math.min(ARROW_SIZE, Math.max(4, room));
  const endX = Math.max(elbowX, to.left - arrowSize);

  return {
    path: `M ${from.right} ${fromY} H ${elbowX} V ${toY} H ${endX}`,
    arrow: `${to.left},${toY} ${to.left - arrowSize},${toY - arrowSize / 2} ${to.left - arrowSize},${toY + arrowSize / 2}`,
    tipX: to.left,
    tipY: toY,
  };
}
