/**
 * 文件职责：**把依赖接力光路画到战场上**（task_210_02 / M1②）——
 *   成功接通 = 青绿流光（循环流动）、失败断红 = 绯红断线（中间断口 + ✕）、
 *   未完成 = 灰色虚线（下游灰化）、缺失 = 琥珀紫虚线环 + 感叹号（诚实标缺失，不猜位置）；
 *   flowing / blocked / broken 三态一律在 segment.to 补**静态方向箭头**（R2 父复核返修：
 *   方向不能只靠流动脉冲暗示 —— 静态截图也必须能读出「上游 → 下游」；missing 不猜方向，
 *   仍只在已知端画审计环）。
 *   方案来源：task_210_02 任务卡「演示 M1②：联调依赖接力光路」+ 父 A/B 复核返修单（R2）。
 * 输入：Phaser 场景 + objects/dependency-flow.ts 的投影产物（DependencyFlowEdge[]）。
 * 输出：与光路边一一对应的显示节点（每边一块独立 Graphics）+ 全层共享至多一个流光时钟。
 * 禁止事项：
 *   1. 判定依赖真相 —— 边的 id/方向/类型/状态真相在纯投影（dependency-flow.ts）与 core，
 *      本层只画投影给的结果，不自己补边、不自己改状态；
 *   2. import hud / app / vue —— 铁律：world 不认识 hud（色值走 world/theme 门面）；
 *   3. 每条边各开一个常驻定时器 —— **全层至多一个共享流光时钟**（perf 硬约束）：
 *      有 flowing 边才跑，无活动光路即停掉并置空句柄，重复 sync 不叠加
 *      （与 building-layer 失败烟雾的共享 timer 同一套纪律）；tick 只重画 flowing 边，
 *      静态边（断红 / 灰线 / 缺失环）只在 sync 时重画，零每帧开销；
 *   4. 画缺失边的方向 —— 缺失一端的坐标是 null（投影已保留缺失事实），本层只在
 *      **已知一端**画审计环，绝不朝猜出来的方向补线；
 *   5. 用 Math.random —— 流光相位按边 id 确定性错开（flowPhaseForId），测试可复现。
 *
 * @since v3.3（task_210_02）。
 */

import Phaser from 'phaser';

import { DEFAULT_UNIT_COLOR, WORLD_PALETTE } from '../theme';

import {
  flowPhaseForId,
  type DependencyFlowEdge,
  type FlowSegment,
} from './dependency-flow';
import { BUILDING_SIZE } from './task-building';

/** 光路层的深度（渲染次序：区域底色(-3) < 光路线(-2.5) < 建筑(-2) < 缺失标记(-1.5) < 单位(0)）。 */
export const DEPENDENCY_FLOW_DEPTH = Object.freeze({
  /** 光路线：从街区之间穿过，两端收在区域边界，线头不压在建筑正下。 */
  line: -2.5,
  /** 缺失审计环：要看得见，不能被楼盖住（但仍在单位之下）。 */
  marker: -1.5,
});

/** 缺失审计环的半径（世界坐标 px）：略大于一栋建筑，环住区域中心的楼位。 */
export const MISSING_RING_RADIUS = BUILDING_SIZE / 2 + 12;

/** 光路层样式（可调参数集中一处，改观感只动这里；色值全部取自 world/theme 门面）。 */
export interface DependencyFlowStyle {
  /** 流光色（成功接通 = 完成翠绿）。 */
  readonly flowColor: number;
  /** 流光底线透明度（暗线常驻，脉冲在其上流动）。 */
  readonly flowBaseAlpha: number;
  /** 流光脉冲透明度。 */
  readonly flowPulseAlpha: number;
  /** 流光脉冲半径（px）。 */
  readonly flowPulseRadius: number;
  /** 每条流光边上的脉冲数（沿边等距错开）。 */
  readonly flowPulseCount: number;
  /** 线宽（px）。 */
  readonly lineWidth: number;
  /** 断红颜色（失败 = 报错绯红）。 */
  readonly brokenColor: number;
  /** 断红线透明度。 */
  readonly brokenAlpha: number;
  /** 中间断口占线长的比例（0..0.5）。 */
  readonly brokenGapRatio: number;
  /** 断口 ✕ 记号的半臂长（px）。 */
  readonly breakMarkSize: number;
  /**
   * 方向箭头单臂沿线的长度（px；R2 父复核返修新增）。尖端落在 segment.to
   * （该点已在目标区域边界外 EDGE_PAD 处），两臂向来向张开 —— 不压建筑主体。
   */
  readonly arrowArmLengthPx: number;
  /** 方向箭头两臂的半开距（px，垂直于线方向；两臂 = 一枚「>」形箭头头部）。 */
  readonly arrowArmSpreadPx: number;
  /** 未完成灰线的颜色（中性灰 = 地基灰，不冒充任何状态色）。 */
  readonly blockedColor: number;
  /** 灰虚线透明度。 */
  readonly blockedAlpha: number;
  /** 虚线段长（px）。 */
  readonly dashLengthPx: number;
  /** 虚线间隔（px）。 */
  readonly dashGapPx: number;
  /** 缺失标记色（事件流 / 装饰紫 —— 是审计旗，不是失败红）。 */
  readonly missingColor: number;
  /** 缺失环透明度。 */
  readonly missingAlpha: number;
  /** 缺失环上的虚线段数（整环等分）。 */
  readonly missingRingDashes: number;
  /** 共享流光时钟的 tick 步长（ms）。 */
  readonly flowTickMs: number;
  /** 流光一个循环的时长（ms；须为 flowTickMs 的整数倍，相位环才无缝）。 */
  readonly flowPeriodMs: number;
}

/** 默认样式。 */
export const DEPENDENCY_FLOW_STYLE: DependencyFlowStyle = Object.freeze({
  flowColor: WORLD_PALETTE.success,
  flowBaseAlpha: 0.3,
  flowPulseAlpha: 0.9,
  flowPulseRadius: 3,
  flowPulseCount: 3,
  lineWidth: 2,
  brokenColor: WORLD_PALETTE.danger,
  brokenAlpha: 0.6,
  brokenGapRatio: 0.12,
  breakMarkSize: 6,
  arrowArmLengthPx: 8,
  arrowArmSpreadPx: 4,
  blockedColor: DEFAULT_UNIT_COLOR,
  blockedAlpha: 0.4,
  dashLengthPx: 8,
  dashGapPx: 7,
  missingColor: WORLD_PALETTE.accent,
  missingAlpha: 0.85,
  missingRingDashes: 12,
  flowTickMs: 66,
  flowPeriodMs: 1320,
});

/** 一条光路边的显示节点（每边一块独立 Graphics，互不牵连）。 */
interface FlowNode {
  readonly graphic: Phaser.GameObjects.Graphics;
  /** 当态模型（重绘判据：state 或端点变了才重画静态边）。 */
  edge: DependencyFlowEdge;
}

export interface DependencyFlowLayerOptions {
  readonly style?: DependencyFlowStyle;
}

/**
 * 依赖接力光路层：把纯投影的光路边画成流光 / 断红 / 灰线 / 缺失环，并驱动共享流光时钟。
 */
export class DependencyFlowLayer {
  private readonly scene: Phaser.Scene;
  private readonly style: DependencyFlowStyle;
  private readonly nodes = new Map<string, FlowNode>();
  /** 正在流动（flowing）的边 id 集合 —— 共享时钟 tick 只重画这些边。 */
  private readonly flowingIds = new Set<string>();
  /** 全层共享的流光时钟（至多一个；没有 flowing 边即停掉并置空）。 */
  private flowTimer: Phaser.Time.TimerEvent | null = null;
  /** 流光 tick 计数（流光相位的时钟；共享时钟重开时归零）。 */
  private flowTicks = 0;
  private destroyed = false;

  constructor(scene: Phaser.Scene, options: DependencyFlowLayerOptions = {}) {
    this.scene = scene;
    this.style = options.style ?? DEPENDENCY_FLOW_STYLE;
  }

  /**
   * 对账显示对象：按投影结果增删光路节点；状态或端点变化才重画静态边。
   * 调用时机：场景收到 core 的 missions/tasks 广播之后（每次状态广播一次）。
   */
  sync(flows: readonly DependencyFlowEdge[]): void {
    if (this.destroyed) return;
    const live = new Set<string>();
    for (const edge of flows) {
      live.add(edge.id);
      const existing = this.nodes.get(edge.id);
      // 新节点必须画第一帧：不标 created 的话，「只有跳变才重画」的判据会把首画漏掉
      // （刚创建的节点 edge 与入参是同一份，sameVisual 恒真 ⇒ 首次 sync 整层空白）。
      const node = existing ?? this.createNode(edge);
      const visualChanged = existing === undefined || !sameVisual(existing.edge, edge);
      node.edge = edge;
      if (visualChanged) this.drawNode(node);
    }
    for (const [id, node] of Array.from(this.nodes.entries())) {
      if (live.has(id)) continue;
      node.graphic.destroy();
      this.nodes.delete(id);
    }
    this.reconcileFlowingIds();
    this.reconcileFlowTimer();
  }

  /** 释放全部显示对象与共享时钟（场景 shutdown 时调用；幂等）。 */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopFlowTimer();
    this.flowingIds.clear();
    for (const node of this.nodes.values()) node.graphic.destroy();
    this.nodes.clear();
  }

  // ==========================================================================
  // 内部：绘制（全部确定性，无 Math.random）
  // ==========================================================================

  /** 建节点：一块独立 Graphics + 按状态定深度（缺失标记在建筑之上，光路线在建筑之下）。 */
  private createNode(edge: DependencyFlowEdge): FlowNode {
    const node: FlowNode = { graphic: this.scene.add.graphics(), edge };
    node.graphic.setDepth(this.depthFor(edge));
    this.nodes.set(edge.id, node);
    return node;
  }

  /**
   * 深度只由**当前**状态决定（R2 父复核返修）：缺失审计环在建筑之上（marker），
   * 光路线在建筑之下（line）。why 每次重画都要重设：createNode 只在新建时定一次深，
   * 同一条边 missing ↔ 非 missing 状态翻转后若不重设，深度残留 ——
   * missing→其余停在 marker（光路盖到建筑上），其余→missing 停在 line（审计环被楼盖住）。
   */
  private depthFor(edge: DependencyFlowEdge): number {
    return edge.state === 'missing' ? DEPENDENCY_FLOW_DEPTH.marker : DEPENDENCY_FLOW_DEPTH.line;
  }

  /** 按边的状态画一遍（静态边只在 sync 时画；flowing 边另受 tick 驱动）。 */
  private drawNode(node: FlowNode): void {
    // 深度跟现态重设（见 depthFor）—— 重画是状态切换的必经之路，在这里设一次，
    // 新建路径（createNode）与翻转路径（复用节点重画）就都收敛到同一口径。
    node.graphic.setDepth(this.depthFor(node.edge));
    switch (node.edge.state) {
      case 'flowing':
        this.drawFlowing(node);
        return;
      case 'broken':
        this.drawBroken(node);
        return;
      case 'blocked':
        this.drawBlocked(node);
        return;
      case 'missing':
        this.drawMissing(node);
        return;
    }
  }

  /** 成功接通：暗色底线 + 静态方向箭头 + 沿线流动的脉冲（脉冲位置由共享 tick × id 相位解析算出）。 */
  private drawFlowing(node: FlowNode): void {
    const segment = node.edge.segment;
    if (!segment) return;
    const graphic = node.graphic;
    graphic.clear();
    this.drawBaseLine(graphic, segment, this.style.flowColor, this.style.flowBaseAlpha);
    // 静态方向箭头（R2）：脉冲只在流动时暗示方向，静态截图也要读得出上游 → 下游。
    this.drawArrowHead(
      graphic,
      segment,
      this.style.flowColor,
      this.style.flowPulseAlpha
    );
    const style = this.style;
    const period = style.flowPeriodMs;
    const phase = flowPhaseForId(node.edge.id, period);
    const t = ((this.flowTicks * style.flowTickMs + phase) % period) / period;
    for (let index = 0; index < style.flowPulseCount; index += 1) {
      const progress = (t + index / style.flowPulseCount) % 1;
      const x = segment.from.x + (segment.to.x - segment.from.x) * progress;
      const y = segment.from.y + (segment.to.y - segment.from.y) * progress;
      graphic.fillStyle(style.flowColor, style.flowPulseAlpha);
      graphic.fillCircle(x, y, style.flowPulseRadius);
    }
  }

  /**
   * 失败断红：绯红实线从两端画到中间断口为止，断口处一枚 ✕（铁律：失败不许看着像通），
   * segment.to 一枚红箭头 —— 失败也要读得出「是**这条**上游 → 下游断了」（R2 父复核返修）。
   */
  private drawBroken(node: FlowNode): void {
    const segment = node.edge.segment;
    if (!segment) return;
    const graphic = node.graphic;
    graphic.clear();
    const style = this.style;
    const halfGap = Math.min(Math.max(style.brokenGapRatio, 0), 0.5) / 2;
    const color = style.brokenColor;
    graphic.lineStyle(style.lineWidth, color, style.brokenAlpha);
    this.drawSubSegment(graphic, segment, 0, 0.5 - halfGap);
    this.drawSubSegment(graphic, segment, 0.5 + halfGap, 1);
    // 断口 ✕：两笔短斜线交叉（与建筑工地红叉同一语言；标记级全透明度）。
    const mid = pointAt(segment, 0.5);
    const arm = style.breakMarkSize;
    graphic.lineStyle(style.lineWidth, color, 1);
    graphic.lineBetween(mid.x - arm, mid.y - arm, mid.x + arm, mid.y + arm);
    graphic.lineBetween(mid.x + arm, mid.y - arm, mid.x - arm, mid.y + arm);
    // 断红箭头：同为标记级全透明度（与 ✕ 同一档），颜色跟随 broken 状态。
    this.drawArrowHead(graphic, segment, color, 1);
  }

  /** 未完成：灰色虚线（下游灰化 —— 还没被放行，不发亮）+ 灰色方向箭头（R2）。 */
  private drawBlocked(node: FlowNode): void {
    const segment = node.edge.segment;
    if (!segment) return;
    const graphic = node.graphic;
    graphic.clear();
    const style = this.style;
    graphic.lineStyle(style.lineWidth, style.blockedColor, style.blockedAlpha);
    this.drawDashedSegment(graphic, segment);
    // 灰箭头与灰虚线同色同透明度 —— 未完成不冒充成功，但方向必须可读。
    this.drawArrowHead(graphic, segment, style.blockedColor, style.blockedAlpha);
  }

  /**
   * 诚实缺失：只在**已知一端**画虚线审计环 + 感叹号（缺失一端坐标为 null ——
   * 绝不朝猜出来的方向补线）。两端都缺失时无处可标，什么都不画（缺失事实留在投影里可审计）。
   */
  private drawMissing(node: FlowNode): void {
    const graphic = node.graphic;
    graphic.clear();
    // from 缺失 → 已知端是 to（下游声明的依赖查无此任务 / 父的 child 缺失）；
    // to 缺失 → 已知端是 from；both → 两端坐标都不可知，不画。
    const anchor =
      node.edge.missingEnd === 'to'
        ? node.edge.from
        : node.edge.to;
    if (!anchor) return;
    const style = this.style;
    graphic.lineStyle(style.lineWidth, style.missingColor, style.missingAlpha);
    // 环：missingRingDashes 段虚线沿圆周等分（直线段逼近，不依赖 path API，桩可断言）。
    const radius = MISSING_RING_RADIUS;
    const dashes = Math.max(style.missingRingDashes, 4);
    const step = (Math.PI * 2) / dashes;
    const dashArc = step * 0.6;
    for (let index = 0; index < dashes; index += 1) {
      const start = index * step;
      graphic.lineBetween(
        anchor.x + Math.cos(start) * radius,
        anchor.y + Math.sin(start) * radius,
        anchor.x + Math.cos(start + dashArc) * radius,
        anchor.y + Math.sin(start + dashArc) * radius
      );
    }
    // 感叹号：环顶正上方一竖一点（审计旗：这块街区的依赖声明查不到对手方）。
    const barTop = anchor.y - radius - 16;
    const barBottom = anchor.y - radius - 7;
    graphic.lineStyle(style.lineWidth, style.missingColor, style.missingAlpha);
    graphic.lineBetween(anchor.x, barTop, anchor.x, barBottom);
    graphic.fillStyle(style.missingColor, style.missingAlpha);
    graphic.fillCircle(anchor.x, barBottom + 5, 1.5);
  }

  /** 暗色底线（流光的常驻衬线）。 */
  private drawBaseLine(
    graphic: Phaser.GameObjects.Graphics,
    segment: FlowSegment,
    color: number,
    alpha: number
  ): void {
    graphic.lineStyle(this.style.lineWidth, color, alpha);
    graphic.lineBetween(segment.from.x, segment.from.y, segment.to.x, segment.to.y);
  }

  /** 画线段 [p0, p1] 区间（参数 ∈ [0,1]）—— 断红的两半共用。 */
  private drawSubSegment(
    graphic: Phaser.GameObjects.Graphics,
    segment: FlowSegment,
    from0: number,
    to1: number
  ): void {
    const a = pointAt(segment, from0);
    const b = pointAt(segment, to1);
    graphic.lineBetween(a.x, a.y, b.x, b.y);
  }

  /** 沿线段画虚线（dash/gap 交替；确定性走段，末尾不足一段画到头为止）。 */
  private drawDashedSegment(graphic: Phaser.GameObjects.Graphics, segment: FlowSegment): void {
    const dx = segment.to.x - segment.from.x;
    const dy = segment.to.y - segment.from.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) return;
    const ux = dx / length;
    const uy = dy / length;
    const { dashLengthPx, dashGapPx } = this.style;
    const stepLength = dashLengthPx + dashGapPx;
    let walked = 0;
    while (walked < length) {
      const dashEnd = Math.min(walked + dashLengthPx, length);
      graphic.lineBetween(
        segment.from.x + ux * walked,
        segment.from.y + uy * walked,
        segment.from.x + ux * dashEnd,
        segment.from.y + uy * dashEnd
      );
      walked += stepLength;
    }
  }

  /**
   * 方向箭头头部（R2 父复核返修）：尖端落在**既有 segment.to**（投影已把该点收在目标
   * 区域边界外 EDGE_PAD 处 ⇒ 箭头天然不压建筑主体），两臂沿来向向后张开成「>」形 ——
   * 整枚箭头几何上恒指向 segment.to。颜色/透明度由调用方按边状态给（跟随该边状态）。
   * 零长 / 非有限长度线段方向未定义：不画箭头、不抛错（防御，正常布局不发生）。
   */
  private drawArrowHead(
    graphic: Phaser.GameObjects.Graphics,
    segment: FlowSegment,
    color: number,
    alpha: number
  ): void {
    const dx = segment.to.x - segment.from.x;
    const dy = segment.to.y - segment.from.y;
    const length = Math.hypot(dx, dy);
    if (!(length > 0)) return;
    const ux = dx / length;
    const uy = dy / length;
    const { arrowArmLengthPx, arrowArmSpreadPx, lineWidth } = this.style;
    // 两臂共用底边中点：尖端向来向回退 armLen，再垂直张开 ±spread。
    const baseX = segment.to.x - ux * arrowArmLengthPx;
    const baseY = segment.to.y - uy * arrowArmLengthPx;
    const perpX = -uy;
    const perpY = ux;
    graphic.lineStyle(lineWidth, color, alpha);
    graphic.lineBetween(
      segment.to.x,
      segment.to.y,
      baseX + perpX * arrowArmSpreadPx,
      baseY + perpY * arrowArmSpreadPx
    );
    graphic.lineBetween(
      segment.to.x,
      segment.to.y,
      baseX - perpX * arrowArmSpreadPx,
      baseY - perpY * arrowArmSpreadPx
    );
  }

  // ==========================================================================
  // 内部：共享流光时钟（全层至多一个 —— perf 硬约束，纪律同 building-layer 烟雾 timer）
  // ==========================================================================

  /** 对账 flowing 集合（与节点表严格一致；节点删了集合也摘掉）。 */
  private reconcileFlowingIds(): void {
    for (const id of Array.from(this.flowingIds)) {
      if (this.nodes.get(id)?.edge.state !== 'flowing') this.flowingIds.delete(id);
    }
    for (const [id, node] of this.nodes.entries()) {
      if (node.edge.state === 'flowing') this.flowingIds.add(id);
      else this.flowingIds.delete(id);
    }
  }

  /**
   * 共享流光时钟对账：有 flowing 边才跑（全层至多一个，重复对账不叠加）；
   * 没有活动光路就停掉并置空句柄（不留空转的 tick）。
   */
  private reconcileFlowTimer(): void {
    if (this.destroyed) return;
    if (this.flowingIds.size > 0) {
      if (this.flowTimer) return;
      this.flowTicks = 0;
      this.flowTimer = this.scene.time.addEvent({
        delay: this.style.flowTickMs,
        repeat: -1,
        callback: () => this.tickFlow(),
      });
      return;
    }
    this.stopFlowTimer();
  }

  /** 停掉共享流光时钟（句柄必须置空 —— 否则销毁后残留的 timer 还在 tick）。 */
  private stopFlowTimer(): void {
    if (!this.flowTimer) return;
    this.flowTimer.remove(false);
    this.flowTimer = null;
  }

  /** 流光 tick：只重画 flowing 边（各自一块小 Graphics），静态边零触碰。 */
  private tickFlow(): void {
    if (this.destroyed) return;
    this.flowTicks += 1;
    for (const id of this.flowingIds) {
      const node = this.nodes.get(id);
      if (node) this.drawFlowing(node);
    }
  }
}

/** 线段参数 t（∈ [0,1]）处的点。 */
function pointAt(segment: FlowSegment, t: number): { x: number; y: number } {
  return {
    x: segment.from.x + (segment.to.x - segment.from.x) * t,
    y: segment.from.y + (segment.to.y - segment.from.y) * t,
  };
}

/** 两次同步之间「画面没变」的判据：状态与两端坐标都没动就不重画（弱化高频重绘）。 */
function sameVisual(a: DependencyFlowEdge, b: DependencyFlowEdge): boolean {
  if (a.state !== b.state) return false;
  if (a.kind !== b.kind) return false;
  return pointEquals(a.from, b.from) && pointEquals(a.to, b.to);
}

function pointEquals(
  a: { readonly x: number; readonly y: number } | null,
  b: { readonly x: number; readonly y: number } | null
): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y;
}
