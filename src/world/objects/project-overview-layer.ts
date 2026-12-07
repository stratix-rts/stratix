/**
 * 文件职责：RTS 画布总览态的**项目标记 2.0**（@since task_223 / S4b）—— 照 S4a 的数据模型
 *   `projectMarkerModel` 把每个项目画成一张卡片：活跃竖条 / 在办与待办胶囊 / 异常胶囊 /
 *   Agent 点阵 / 底部行；活跃项目超过 4 个时降级成轻量形态（只画 底板 / 竖条 / 标题 / 在办 / 异常红点）。
 *   卡片**屏幕尺寸恒定**：排版在屏幕空间做（世界边界 × zoom），容器落回世界坐标并按 1 / zoom 缩放 ——
 *   镜头缩到 0.3 倍，卡片在屏幕上还是 320×120、文字还是 18px。旧卡片是世界空间的 640×200，
 *   总览态文字只剩 7–8px，不可读（设计稿 task_223 图 B/C）。
 * 输入：`sync(items)` 的总览项清单；场景在相机位姿变化时喂的镜头缩放（`setCameraZoom`）。
 * 输出：世界坐标里的容器（`hitTest` 继续吃世界坐标，语义不变）。
 * 禁止事项：
 *   1. 不自己拼文案、不自己判「未知」—— 槽位里画什么一律取模型，这里只管落笔；
 *   2. 不新造颜色（只用 WORLD_PALETTE / VISUAL_PALETTE / NAMETAG_STYLE）、不做动画、不读写任何 store；
 *   3. 不新增第二份任务状态 —— 层里只有「最近一次清单」与「当前 zoom」两份渲染缓存。
 *   先把状态画清楚。
 */

import Phaser from 'phaser';

import type { AtlasUnitStatus } from '../../core/project/atlas-projection';
import type { Bounds } from '../../core/types';
import type { ProjectOverviewItem } from '../bridge/bus-adapter';
import {
  layoutProjectOverview,
  truncateProjectName,
  type ProjectOverviewLayout,
} from '../camera/project-overview-layout';
import {
  PROJECT_MARKER_AGENT_DOTS_MAX,
  PROJECT_MARKER_NARROW_VIEWPORT,
  PROJECT_MARKER_SIZE,
  projectMarkerModel,
  type ProjectMarkerContext,
  type ProjectMarkerForm,
  type ProjectMarkerMetric,
  type ProjectMarkerModel,
} from '../camera/project-overview-marker';
import { VISUAL_PALETTE, WORLD_PALETTE } from '../theme';
import { hexToNumber } from '../visual-spec';

import { NAMETAG_STYLE } from './unit-presence';

const PROJECT_OVERVIEW_DEPTH = 500;

/** 镜头缩放变化超过它才值得重排重画。 */
const ZOOM_REDRAW_EPSILON = 0.002;
/** 窄屏系数 k：视口宽 ≤ PROJECT_MARKER_NARROW_VIEWPORT 时，槽位表的 x / y / 宽高 / 字号都乘它。 */
const NARROW_SCALE = 0.9;
const DESKTOP_SCALE = 1;
/** 字号下限（屏幕像素）：乘完 k 与排版压缩比之后不足它的按它算 —— 本单要修的就是「7px 不可读」。 */
const MIN_FONT_SIZE = 11;
/** 描边宽下限（屏幕像素）：卡片被挤得再小，轮廓也不能细到消失。 */
const MIN_STROKE_WIDTH = 1;
/** 胶囊描边宽：比底板的 2px 细一档，二级信息不抢底板的轮廓。 */
const CAPSULE_STROKE_WIDTH = 1.5;
/** 标题与右侧异常胶囊 / 红点之间的缝。 */
const TITLE_ANOMALY_GAP = 8;
/** 标题的保底宽度 = 标题字号 × 它：异常文案再长，也得给项目名留这么多。 */
const TITLE_MIN_WIDTH_FACTOR = 3;
/** 标题行有异常胶囊时，标题先缩到这么多字让位。 */
const TITLE_CHARACTERS_WITH_ANOMALY = 8;
/** 轻量形态里目录丢失的后缀（底部行不画了，「不可进入」的语义由它承担）。 */
const LIGHT_DIRECTORY_SUFFIX = ' · 目录丢失';
/** Agent 点阵（屏幕像素）：起点 x / 圆心行 y / 直径 / 相邻圆心距；「+N」紧跟最后一个点右侧 GAP。 */
const AGENT_DOTS_X = 176;
const AGENT_DOTS_CENTER_Y = 66;
const AGENT_DOT_DIAMETER = 10;
const AGENT_DOT_PITCH = 14;
const AGENT_OVERFLOW_GAP = 4;
const AGENT_EMPTY_TEXT = '暂无 Agent';
const AGENT_EMPTY_Y = 58;

/** 点阵五色（沿用 AtlasUnitStatusColor 五色口径）：在干活绿 / 空闲灰 / 失败红 / 完成蓝 / 离线暗。 */
const AGENT_DOT_COLORS: Readonly<Record<AtlasUnitStatus, number>> = Object.freeze({
  executing: WORLD_PALETTE.success,
  idle: hexToNumber(NAMETAG_STYLE.lvColor),
  failed: WORLD_PALETTE.danger,
  completed: WORLD_PALETTE.unit,
  offline: WORLD_PALETTE.grid,
});

export function canEnterProject(item: ProjectOverviewItem): boolean {
  return !item.archived && !item.directoryMissing;
}

function known(value: boolean | null, yes: string, no: string): string {
  return value === null ? '未知' : value ? yes : no;
}

export function projectOverviewStatusLines(item: ProjectOverviewItem): readonly [string, string] {
  const current = item.current ? '当前 · ' : '';
  const activity = `${current}活跃 ${known(item.active, '是', '否')} · 在办 ${item.activeTaskCount ?? '未知'} · 异常 ${known(item.hasAnomaly, '有', '无')}`;
  const access = item.archived
    ? '已归档 · 不可进入'
    : item.directoryMissing
      ? '不可进入'
      : '点击进入';
  return [activity, `目录 ${item.directoryMissing ? '丢失' : '正常'} · ${access}`];
}

/** 标题颜色：目录丢失红 / 已归档暗 / 当前副本主色 / 其余亮色。 */
function titleColorOf(item: ProjectOverviewItem): string {
  return item.directoryMissing
    ? VISUAL_PALETTE.danger
    : item.archived
      ? NAMETAG_STYLE.lvColor
      : item.current
        ? VISUAL_PALETTE.unit
        : NAMETAG_STYLE.nameColor;
}

/** 胶囊里的数字：> 0 亮色；= 0 与未知都是暗色（「0」和「—」同色不同字，文案负责区分）。 */
function metricColorOf(metric: ProjectMarkerMetric): string {
  return metric.value !== null && metric.value > 0 ? NAMETAG_STYLE.nameColor : NAMETAG_STYLE.lvColor;
}

/** 槽位字号：表上的字号 × 单位，不足下限的按下限算。 */
function screenFontSize(tableSize: number, unit: number): number {
  return Math.max(MIN_FONT_SIZE, tableSize * unit);
}

/**
 * 文字超宽时按字符截断并补「…」—— 量的是真实排版宽度（`text.width`），不是估字符数。
 * `suffix` 原样留在末尾（轻量形态的「 · 目录丢失」是状态，截断只能截名字那一段）。
 * why 二分：每改一次文案 Phaser 都要重排一次文字纹理，逐字符收是 O(n) 次重排，二分只要 O(log n) 次。
 */
function fitText(text: Phaser.GameObjects.Text, maxWidth: number, suffix = ''): void {
  const characters = Array.from(text.text);
  const cuttable = characters.length - Array.from(suffix).length;
  if (cuttable <= 1 || text.width <= maxWidth) return;
  // 落「…」前先去掉前缀尾部的空白：「…待审批 …」里那个悬空空格是截断的副产品，不是信息。
  const render = (keep: number): void => {
    text.setText(`${characters.slice(0, keep).join('').trimEnd()}…${suffix}`);
  };
  let lowest = 1;
  let highest = cuttable - 1;
  render(lowest);
  // 连「1 个字 + … + 后缀」都放不下：没有更短的形态了，原样留着（宁可压线，不留成空串）。
  if (text.width > maxWidth) return;
  while (lowest < highest) {
    const middle = Math.floor((lowest + highest + 1) / 2);
    render(middle);
    if (text.width <= maxWidth) lowest = middle;
    else highest = middle - 1;
  }
  render(lowest);
}

export class ProjectOverviewLayer {
  private readonly scene: Phaser.Scene;
  private readonly bounds: Bounds;
  private objects: Array<Phaser.GameObjects.Container | Phaser.GameObjects.Text> = [];
  /** 世界坐标里的落点（屏幕空间的排版结果 ÷ zoom）：`hitTest` 吃世界坐标，语义不变。 */
  private layouts: readonly ProjectOverviewLayout<ProjectOverviewItem>[] = [];
  private emptyText: Phaser.GameObjects.Text | null = null;
  private shown = true;
  private destroyed = false;
  /** 当前镜头缩放（初值 1；场景在相机位姿变化时喂）。 */
  private zoom = 1;
  /** 最近一次 `sync` 收到的清单；null = 没收到过 / 已清空。 */
  private items: readonly ProjectOverviewItem[] | null = null;
  /** 隐藏期间镜头变过（等 `setVisible(true)` 时再按最新 zoom 重画，不可见时不白画）。 */
  private zoomChangedWhileHidden = false;

  constructor(scene: Phaser.Scene, bounds: Bounds) {
    this.scene = scene;
    this.bounds = bounds;
  }

  get visible(): boolean {
    return this.shown;
  }

  get markerCount(): number {
    return this.layouts.length;
  }

  get empty(): boolean {
    return this.emptyText !== null;
  }

  sync(items: readonly ProjectOverviewItem[] | null): void {
    if (this.destroyed) return;
    this.items = items;
    this.zoomChangedWhileHidden = false;
    this.clearObjects();
    if (items === null) return;

    // —— 排版在屏幕空间做：边界与卡片上限都是屏幕像素，结果再换算回世界坐标 ——
    const viewportWidth = this.bounds.width * this.zoom;
    const markerContext: ProjectMarkerContext = {
      activeProjectCount: items.filter((item) => item.active === true).length,
      viewportWidth,
    };
    const narrow = viewportWidth <= PROJECT_MARKER_NARROW_VIEWPORT;
    // 形态与模型同一判断（活跃项目数 > PROJECT_MARKER_LIGHT_OVERFLOW ⇒ light）：直接取模型给的 form。
    const form: ProjectMarkerForm = items.length > 0
      ? projectMarkerModel(items[0], markerContext).form
      : 'full';
    const size = PROJECT_MARKER_SIZE[form][narrow ? 'narrow' : 'desktop'];
    const screenLayouts = layoutProjectOverview(items, this.screenBounds(), {
      maxCardWidth: size.width,
      maxCardHeight: size.height,
    });
    this.layouts = screenLayouts.map((layout) => this.toWorldLayout(layout));
    if (items.length === 0) {
      // 「暂无项目」是世界空间的文字，字号不变；纹理仍按 1 / zoom 渲染，缩到总览态不糊。
      this.emptyText = this.scene.add.text(
        this.bounds.x + this.bounds.width / 2,
        this.bounds.y + this.bounds.height / 2,
        '暂无项目',
        {
          fontFamily: NAMETAG_STYLE.fontFamily,
          fontSize: `${NAMETAG_STYLE.nameFontSize * 4}px`,
          color: NAMETAG_STYLE.lvColor,
          resolution: this.textResolution(),
        },
      ).setOrigin(0.5).setDepth(PROJECT_OVERVIEW_DEPTH);
      this.objects.push(this.emptyText);
    }
    for (const layout of screenLayouts) this.createMarker(layout, markerContext);
    this.applyVisibility();
  }

  /** 喂当前镜头缩放（场景在相机位姿变化时调用）。变化超过 0.002 才重排重画；非有限数或 ≤ 0 一律忽略。 */
  setCameraZoom(zoom: number): void {
    if (this.destroyed) return;
    if (!Number.isFinite(zoom) || zoom <= 0) return;
    if (Math.abs(zoom - this.zoom) <= ZOOM_REDRAW_EPSILON) return;
    this.zoom = zoom;
    if (!this.shown) {
      this.zoomChangedWhileHidden = true;
      return;
    }
    this.redraw();
  }

  setVisible(visible: boolean): void {
    if (this.destroyed || this.shown === visible) return;
    this.shown = visible;
    // 隐藏期间镜头变过 ⇒ 现在可见了，按最新 zoom 重排一次（redraw 里的 sync 会同步可见性）。
    if (visible && this.zoomChangedWhileHidden) this.redraw();
    this.applyVisibility();
  }

  hitTest(x: number, y: number): ProjectOverviewItem | null {
    if (!this.shown || this.destroyed) return null;
    const hit = this.layouts.find((layout) =>
      x >= layout.x && x <= layout.x + layout.width
      && y >= layout.y && y <= layout.y + layout.height
    );
    return hit?.item ?? null;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearObjects();
  }

  /** 用最近一次的清单按当前 zoom 重排重画。 */
  private redraw(): void {
    if (this.items === null) return;
    this.sync(this.items);
  }

  /** 世界边界投影到屏幕上的矩形（像素）。 */
  private screenBounds(): Bounds {
    const { x, y, width, height } = this.bounds;
    return { x: x * this.zoom, y: y * this.zoom, width: width * this.zoom, height: height * this.zoom };
  }

  /** 屏幕像素的排版结果 → 世界坐标（÷ zoom）。 */
  private toWorldLayout(
    layout: ProjectOverviewLayout<ProjectOverviewItem>,
  ): ProjectOverviewLayout<ProjectOverviewItem> {
    return Object.freeze({
      ...layout,
      x: layout.x / this.zoom,
      y: layout.y / this.zoom,
      width: layout.width / this.zoom,
      height: layout.height / this.zoom,
    });
  }

  /** 文字纹理按 1 / zoom 倍渲染、再由容器缩小 —— 镜头缩下去字才不糊。 */
  private textResolution(): number {
    return Math.max(1, 1 / this.zoom);
  }

  private addText(
    x: number,
    y: number,
    text: string,
    fontSize: number,
    color: string,
  ): Phaser.GameObjects.Text {
    return this.scene.add.text(x, y, text, {
      fontFamily: NAMETAG_STYLE.fontFamily,
      fontSize: `${fontSize}px`,
      color,
      resolution: this.textResolution(),
    });
  }

  private createMarker(
    layout: ProjectOverviewLayout<ProjectOverviewItem>,
    context: ProjectMarkerContext,
  ): void {
    const { item } = layout;
    const model = projectMarkerModel(item, context);
    const narrow = context.viewportWidth <= PROJECT_MARKER_NARROW_VIEWPORT;
    /**
     * 槽位表的单位：k（窄屏 0.9 / 桌面 1）× 排版压缩比 `layout.scale`。
     * 卡片被排版挤小（同屏项目多、视口小）时内容整体等比缩，保证不出卡；字号另有 11px 保底。
     */
    const unit = (narrow ? NARROW_SCALE : DESKTOP_SCALE) * layout.scale;
    const parts = model.form === 'light'
      ? this.lightParts(item, model, layout.width, layout.height, unit)
      : this.fullParts(item, model, layout.width, layout.height, unit);
    // 容器落在世界坐标、按 1 / zoom 缩放：镜头缩放多少倍，卡片就被抵消多少倍 ⇒ 屏幕尺寸恒定。
    const container = this.scene.add.container(layout.x / this.zoom, layout.y / this.zoom, parts)
      .setScale(1 / this.zoom)
      .setDepth(PROJECT_OVERVIEW_DEPTH);
    this.objects.push(container);
  }

  /** 完整形态（桌面 320×120 / 窄屏 288×104）的全部槽位，自下而上。 */
  private fullParts(
    item: ProjectOverviewItem,
    model: ProjectMarkerModel,
    cardWidth: number,
    cardHeight: number,
    unit: number,
  ): Phaser.GameObjects.GameObject[] {
    const parts: Phaser.GameObjects.GameObject[] = [this.drawPlate(item, cardWidth, cardHeight, unit, 12)];
    const strip = this.drawActiveStrip(model, cardHeight, unit, 12, 12);
    if (strip !== null) parts.push(strip);
    const titleFontSize = screenFontSize(18, unit);
    // 异常胶囊先定位（第 1 行右对齐），标题才知道自己还能占多宽。
    const anomaly = model.anomaly === null
      ? null
      : this.drawAnomalyCapsule(model.anomaly, cardWidth, unit, titleFontSize);
    const titleRightEdge = anomaly === null
      ? cardWidth - 12 * unit
      : anomaly.x - TITLE_ANOMALY_GAP * unit;
    // 有异常胶囊时标题先缩到 8 字让位。
    const titleText = anomaly === null
      ? model.title
      : truncateProjectName(item.projectName, TITLE_CHARACTERS_WITH_ANOMALY);
    parts.push(this.drawTitle(titleColorOf(item), titleText, unit, titleFontSize, 24, 12, titleRightEdge, ''));
    if (anomaly !== null) parts.push(...anomaly.parts);
    parts.push(
      ...this.drawMetricCapsule(24, 52, 64, 28, unit, 13, WORLD_PALETTE.accent, model.metrics[0]),
      ...this.drawMetricCapsule(96, 52, 64, 28, unit, 13, WORLD_PALETTE.grid, model.metrics[1]),
      ...this.drawAgentDots(model, unit),
    );
    const bottomLine = this.addText(
      24 * unit,
      90 * unit,
      model.bottomLine,
      screenFontSize(12, unit),
      canEnterProject(item) ? VISUAL_PALETTE.accent : VISUAL_PALETTE.danger,
    );
    fitText(bottomLine, cardWidth - 48 * unit);
    parts.push(bottomLine);
    return parts;
  }

  /** 轻量形态（桌面 320×64 / 窄屏 288×64）：只画 底板 / 活跃竖条 / 标题 / 在办胶囊 / 异常红点。 */
  private lightParts(
    item: ProjectOverviewItem,
    model: ProjectMarkerModel,
    cardWidth: number,
    cardHeight: number,
    unit: number,
  ): Phaser.GameObjects.GameObject[] {
    const parts: Phaser.GameObjects.GameObject[] = [this.drawPlate(item, cardWidth, cardHeight, unit, 10)];
    const strip = this.drawActiveStrip(model, cardHeight, unit, 10, 8);
    if (strip !== null) parts.push(strip);
    const hasAnomalyDot = model.anomaly !== null;
    // 标题的右界：有异常红点时让到红点左边，否则留 12 的边距。
    const titleRightEdge = hasAnomalyDot
      ? cardWidth - 12 * unit - 8 * unit - TITLE_ANOMALY_GAP * unit
      : cardWidth - 12 * unit;
    parts.push(this.drawTitle(
      titleColorOf(item),
      model.title,
      unit,
      screenFontSize(16, unit),
      22,
      10,
      titleRightEdge,
      item.directoryMissing ? LIGHT_DIRECTORY_SUFFIX : '',
    ));
    parts.push(...this.drawMetricCapsule(22, 34, 64, 22, unit, 12, WORLD_PALETTE.accent, model.metrics[0]));
    if (hasAnomalyDot) {
      // 异常红点：直径 8，左上角 (卡宽 − 12 − 8, 12)。
      const diameter = 8 * unit;
      const dot = this.scene.add.graphics();
      dot.fillStyle(WORLD_PALETTE.danger, 1);
      dot.fillCircle(cardWidth - 12 * unit - diameter / 2, 12 * unit + diameter / 2, diameter / 2);
      parts.push(dot);
    }
    return parts;
  }

  /** 底板：圆角矩形 + 一圈描边（当前副本 6、其余 2；目录丢失红 / 当前主色 / 已归档暗 / 其余紫）。 */
  private drawPlate(
    item: ProjectOverviewItem,
    cardWidth: number,
    cardHeight: number,
    unit: number,
    radius: number,
  ): Phaser.GameObjects.Graphics {
    const borderColor = item.directoryMissing
      ? WORLD_PALETTE.danger
      : item.current
        ? WORLD_PALETTE.unit
        : item.archived
          ? WORLD_PALETTE.grid
          : WORLD_PALETTE.accent;
    const plate = this.scene.add.graphics();
    plate.fillStyle(WORLD_PALETTE.background, 0.94);
    plate.fillRoundedRect(0, 0, cardWidth, cardHeight, radius * unit);
    plate.lineStyle(Math.max(MIN_STROKE_WIDTH, (item.current ? 6 : 2) * unit), borderColor, 1);
    plate.strokeRoundedRect(0, 0, cardWidth, cardHeight, radius * unit);
    return plate;
  }

  /** 活跃竖条：宽 6、左上角 (x, y)、高 = 卡高 − 2y；true 青 / false 灰 / null 不画（未知不冒充否）。 */
  private drawActiveStrip(
    model: ProjectMarkerModel,
    cardHeight: number,
    unit: number,
    x: number,
    y: number,
  ): Phaser.GameObjects.Graphics | null {
    if (model.activeStrip === null) return null;
    const strip = this.scene.add.graphics();
    strip.fillStyle(model.activeStrip ? WORLD_PALETTE.unit : WORLD_PALETTE.grid, 1);
    strip.fillRect(x * unit, y * unit, 6 * unit, cardHeight - y * 2 * unit);
    return strip;
  }

  /**
   * 标题（两种形态共用）。`x` / `y` 是槽位表的落点；可用宽度 = rightEdge − x。
   * 超出可用宽度就按字符截断补「…」（`suffix` 留在末尾）—— 异常胶囊 / 红点再宽也不许压到标题。
   */
  private drawTitle(
    color: string,
    text: string,
    unit: number,
    fontSize: number,
    x: number,
    y: number,
    rightEdge: number,
    suffix: string,
  ): Phaser.GameObjects.Text {
    const title = this.addText(
      x * unit,
      y * unit,
      `${text}${suffix}`,
      fontSize,
      color,
    );
    fitText(title, rightEdge - x * unit, suffix);
    return title;
  }

  /**
   * 异常胶囊（完整形态）：第 1 行右对齐，高 22、y=11、圆角 11、左右内边距 8；宽 = 文字宽 + 16。
   * 它最长只许占到「标题保底宽度」为止 —— 再长就按字符截断补「…」，两边都读得到。
   */
  private drawAnomalyCapsule(
    text: string,
    cardWidth: number,
    unit: number,
    titleFontSize: number,
  ): { readonly parts: Phaser.GameObjects.GameObject[]; readonly x: number } {
    const padding = 8 * unit;
    const height = 22 * unit;
    const label = this.addText(0, 0, text, screenFontSize(12, unit), VISUAL_PALETTE.danger).setOrigin(0.5);
    const capsuleMaxWidth = cardWidth - 12 * unit - 24 * unit - TITLE_ANOMALY_GAP * unit
      - TITLE_MIN_WIDTH_FACTOR * titleFontSize;
    fitText(label, capsuleMaxWidth - padding * 2);
    const width = label.width + padding * 2;
    const x = cardWidth - 12 * unit - width;
    const capsule = this.scene.add.graphics();
    capsule.lineStyle(Math.max(MIN_STROKE_WIDTH, CAPSULE_STROKE_WIDTH * unit), WORLD_PALETTE.danger, 1);
    capsule.strokeRoundedRect(x, 11 * unit, width, height, height / 2);
    label.setPosition(x + width / 2, 11 * unit + height / 2);
    return { parts: [capsule, label], x };
  }

  /** 在办 / 待办胶囊：只描边不填充，文字居中。 */
  private drawMetricCapsule(
    x: number,
    y: number,
    width: number,
    height: number,
    unit: number,
    tableFontSize: number,
    strokeColor: number,
    metric: ProjectMarkerMetric,
  ): Phaser.GameObjects.GameObject[] {
    const capsule = this.scene.add.graphics();
    capsule.lineStyle(Math.max(MIN_STROKE_WIDTH, CAPSULE_STROKE_WIDTH * unit), strokeColor, 1);
    capsule.strokeRoundedRect(x * unit, y * unit, width * unit, height * unit, height * unit / 2);
    const label = this.addText(
      (x + width / 2) * unit,
      (y + height / 2) * unit,
      metric.text,
      screenFontSize(tableFontSize, unit),
      metricColorOf(metric),
    ).setOrigin(0.5);
    return [capsule, label];
  }

  /** Agent 点阵：最多 8 个点、五型五色；溢出紧跟「+N」；已知但一个单位都没有 ⇒「暂无 Agent」。 */
  private drawAgentDots(model: ProjectMarkerModel, unit: number): Phaser.GameObjects.GameObject[] {
    if (model.agentStatuses === null) return [];
    const parts: Phaser.GameObjects.GameObject[] = [];
    const statuses = model.agentStatuses.slice(0, PROJECT_MARKER_AGENT_DOTS_MAX);
    if (statuses.length > 0) {
      const dots = this.scene.add.graphics();
      const radius = (AGENT_DOT_DIAMETER * unit) / 2;
      statuses.forEach((status, index) => {
        dots.fillStyle(AGENT_DOT_COLORS[status], 1);
        dots.fillCircle(
          AGENT_DOTS_X * unit + AGENT_DOT_PITCH * unit * index + radius,
          AGENT_DOTS_CENTER_Y * unit,
          radius,
        );
      });
      parts.push(dots);
    }
    if (model.agentOverflow > 0) {
      const afterLastDot = AGENT_DOTS_X * unit
        + AGENT_DOT_PITCH * unit * Math.max(0, statuses.length - 1)
        + AGENT_DOT_DIAMETER * unit;
      parts.push(this.addText(
        afterLastDot + AGENT_OVERFLOW_GAP * unit,
        AGENT_DOTS_CENTER_Y * unit,
        `+${model.agentOverflow}`,
        screenFontSize(12, unit),
        NAMETAG_STYLE.lvColor,
      ).setOrigin(0, 0.5));
    }
    if (model.agentEmpty) {
      parts.push(this.addText(
        AGENT_DOTS_X * unit,
        AGENT_EMPTY_Y * unit,
        AGENT_EMPTY_TEXT,
        screenFontSize(12, unit),
        NAMETAG_STYLE.lvColor,
      ));
    }
    return parts;
  }

  private applyVisibility(): void {
    for (const object of this.objects) object.setVisible(this.shown);
  }

  private clearObjects(): void {
    for (const object of this.objects) object.destroy();
    this.objects = [];
    this.layouts = [];
    this.emptyText = null;
  }
}
