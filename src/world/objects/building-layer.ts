/**
 * 文件职责：**把任务建筑与区域点亮画到战场上**（task_078）—— 三态建筑（地基 / 施工 / 完工）
 *   + 区域点亮过渡（底色 5%→12%，1s）+ 区域名浮字。
 *   方案来源：docs/DEMO-PLAN.md §5「任务建筑三态（05）」+「区域点亮（05）」。
 * 输入：Phaser 场景 + MapBoard 的对账产物（MapSyncResult：区域 / 建筑 / 本次跳变事件）。
 * 输出：与建筑一一对应的显示节点 + 每个区域一块底色矩形 + 点亮时的一次性浮字。
 * 禁止事项：
 *   1. 判定任务相位 —— 相位真相在 core，本层只画 MapBoard 给出的结果；
 *   2. import hud / app / vue —— 铁律：world 不认识 hud（色值走 world/theme 门面）；
 *   3. 每个建筑各开一个常驻定时器 —— 逐窗点亮用「一次性延时链」，
 *      画完即焚（perf：资源必须可清理，节点销毁时定时器一并撤掉）；
 *      失败烟雾是唯一的例外也是唯一的共享 timer（task_210_01）：全层至多一个，
 *      有失败工地才跑，无失败即停掉并置空句柄，重复 sync 不叠加；
 *   4. 重复点亮同一个区域 —— 点亮是**一次性过渡**（MapBoard 只报一次跳变，本层再兜一层已点亮集合）；
 *   5. 只比 state 不比 failed / cancelled 就跳过重画 —— queued↔failed/cancelled 的 state 都是地基，
 *      failed / cancelled 标志变化（红叉/烟雾的增删）必须同样触发重画（task_210_01 修的真实缺陷；
 *      task-214 契约增补③把两个标志拆开后，两跳都要比）。
 *
 * ★ 三态与 core 的对应（见 objects/task-building.ts 头注）：
 *   地基 = queued / failed / cancelled；施工 = running / awaiting_approval；完工 = completed。
 *
 * @since v3.3（task_078）。
 */

import Phaser from 'phaser';

import type { TimeMode, WindowLightState } from '../../core/theme/visual-spec';
import { phaseSpec } from '../appearance/phase-animation';
import {
  DEFAULT_UNIT_COLOR,
  VISUAL_PALETTE,
  WORLD_PALETTE,
  WORLD_TIME_TOKENS,
  WORLD_WINDOW_LIGHT_COLORS,
  hexToRgba,
  numberToHex,
  type WorldTimeTokens,
} from '../theme';


import {
  BUILDING_SIZE,
  type MapBuilding,
  type MapRegion,
  type MapSyncResult,
} from './task-building';

/** 相位记号（等裁决的「?」）的字号与纵向位置（建筑头顶）。 */
const PHASE_MARK_FONT_SIZE = 18;
const PHASE_MARK_Y = -BUILDING_SIZE / 2 - 20;
/** 相位记号的颜色（琥珀 = 推进档的语义色 —— 与窗光「待批」同档）。 */
const PHASE_MARK_COLOR = numberToHex(WORLD_PALETTE.progress);

/** 建筑/区域层的深度（渲染次序：区域底色 < 建筑 < 单位(0)）。 */
export const BUILDING_DEPTH = Object.freeze({
  /** 区域底色（未点亮 5% / 点亮 12%）。 */
  region: -3,
  /** 建筑本体。 */
  building: -2,
  /** 区域名浮字。 */
  floatText: 1,
});

/** 窗户数量（2 列 × 3 行）。 */
export const WINDOW_COUNT = 6;

/**
 * 窗位布局（相对建筑中心的世界坐标）。
 *
 * why 分两套：塔身与工地**不是同一个高度** —— 塔身 64px 高、窗在上面三排；
 *   工地（脚手架 / 地基）只有 48px 见方，窗得小一号、往里收。
 *   建模不动（塔身的窗位与既有实现逐字一致），只把「光」换掉。
 */
export interface WindowLayout {
  /** 窗位列的 x（世界坐标，相对建筑中心）。 */
  readonly columns: readonly number[];
  /** 窗子行的 y（世界坐标，相对建筑中心）。 */
  readonly rows: readonly number[];
  /** 窗子边长（px）。 */
  readonly size: number;
}

/** 塔身窗位（2 列 × 3 行；与既有塔身窗户同位 —— 建模不改）。 */
export const TOWER_WINDOWS: WindowLayout = Object.freeze({
  columns: Object.freeze([-14, 6]),
  rows: Object.freeze([-30, -14, 2]),
  size: 8,
});

/** 工地窗位（脚手架 / 地基通用；更小更靠内）。 */
export const SITE_WINDOWS: WindowLayout = Object.freeze({
  columns: Object.freeze([-12, 4]),
  rows: Object.freeze([-12, 0, 12]),
  size: 6,
});

/** 失败烟雾的烟团数（克制：三团小烟，升起即散 —— 不做浓烟滚滚）。 */
export const SMOKE_PUFF_COUNT = 3;

/**
 * 建筑 id → 烟雾循环内的确定性相位（ms，∈ [0, periodMs)）。
 * why 不用 Math.random：多栋失败工地的烟要错开，但必须可复现（测试可断言、回放可重演）；
 *   FNV-1a 哈希把 id 摊开到相位环上 —— 同一 id 恒定，不同 id 大概率错开。
 */
export function smokePhaseForId(id: string, periodMs: number): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return Math.abs(hash | 0) % periodMs;
}

/** 建筑层样式（可调参数集中一处，改观感只动这里）。 */
export interface BuildingStyle {
  /** 地基框色（中性灰：调色板无灰，取 world/theme 的兜底灰）。 */
  readonly foundationColor: number;
  /** 地基框透明度。 */
  readonly foundationAlpha: number;
  /** 脚手架 / 吊臂色（施工 = 进度琥珀）。 */
  readonly scaffoldColor: number;
  /** 吊臂摆动幅度（度，DEMO-PLAN §5：±15°）。 */
  readonly craneSwingDeg: number;
  /** 吊臂一个来回的时长（ms）。 */
  readonly cranePeriodMs: number;
  /**
   * ~~完工塔身色~~ —— 已由昼夜 token 的 wall 接管（**不再有第二份墙色**）。
   * why 删掉：塔身色若留一份可覆盖的常量，白天/夜里就会各画各的（两份真相）。
   */
  /** 窗户边长（px）。 */
  readonly windowSize: number;
  /** 窗户逐个点亮的间隔（ms，DEMO-PLAN §5：200ms）。 */
  readonly windowIntervalMs: number;
  /** 失败烟雾 tick 的步长（ms）—— 全层共享的那个烟雾 timer 用它计时。 */
  readonly smokeTickMs: number;
  /** 一团烟升起散掉一个循环的时长（ms；须为 smokeTickMs 的整数倍，相位环才无缝）。 */
  readonly smokePeriodMs: number;
  /** 区域底色（装饰紫）。 */
  readonly regionColor: number;
  /** 区域未点亮时的底色透明度（5%）。 */
  readonly regionAlphaFrom: number;
  /** 区域点亮后的底色透明度（12%）。 */
  readonly regionAlphaTo: number;
  /** 点亮过渡时长（ms，DEMO-PLAN §5：1s）。 */
  readonly regionLightDurationMs: number;
  /** 区域名文字色。 */
  readonly regionNameColor: string;
  /** 区域名副标题文字色（装饰色 = 调色板 accent，色值不在本文件另抄）。 */
  readonly regionCaptionColor: string;
  /** 字体族（含中文回退，避免方框字）。 */
  readonly fontFamily: string;
}

/** 默认样式。 */
export const BUILDING_STYLE: BuildingStyle = Object.freeze({
  foundationColor: DEFAULT_UNIT_COLOR,
  foundationAlpha: 0.9,
  scaffoldColor: WORLD_PALETTE.progress,
  craneSwingDeg: 15,
  cranePeriodMs: 1600,
  windowSize: 8,
  windowIntervalMs: 200,
  smokeTickMs: 150,
  smokePeriodMs: 1350,
  regionColor: WORLD_PALETTE.accent,
  regionAlphaFrom: 0.05,
  regionAlphaTo: 0.12,
  regionLightDurationMs: 1000,
  regionNameColor: '#e8f1ff',
  regionCaptionColor: hexToRgba(VISUAL_PALETTE.accent, 1),
  fontFamily: '"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
});

/** 一栋建筑的显示节点。 */
interface BuildingNode {
  readonly container: Phaser.GameObjects.Container;
  readonly body: Phaser.GameObjects.Graphics;
  readonly crane: Phaser.GameObjects.Graphics | null;
  /** 失败烟雾画布（仅失败工地绘制；烟雾 tick 只 clear/重画这一小块，不动建筑主体）。 */
  readonly smoke: Phaser.GameObjects.Graphics;
  /**
   * 相位记号（@since mission_1796651148231_6）：等裁决时头顶的「?」——
   *   「推进中」与「等裁决」在建筑上必须分得开（前者吊臂在转，后者工程暂停）。
   */
  readonly phaseMark: Phaser.GameObjects.Text;
  craneTween: Phaser.Tweens.Tween | null;
  /** 当态模型（重绘时按它取三态与失败标记）。 */
  building: MapBuilding;
  /** 已点亮的窗户数（逐个点亮动画的进度）。 */
  litWindows: number;
  /** 逐窗点亮的延时链（画完即焚，节点销毁时一并撤掉）。 */
  timers: Phaser.Time.TimerEvent[];
}

/** 一个区域的显示节点（底色矩形 + 区域模型）。 */
interface RegionNode {
  readonly rect: Phaser.GameObjects.Rectangle;
  region: MapRegion;
  lit: boolean;
}

export interface BuildingLayerOptions {
  readonly style?: BuildingStyle;
}

/**
 * 建筑层：把 MapBoard 的对账结果画成建筑与区域底色，并驱动三态动画。
 */
export class BuildingLayer {
  private readonly scene: Phaser.Scene;
  private readonly style: BuildingStyle;
  private readonly buildings = new Map<string, BuildingNode>();
  private readonly regions = new Map<string, RegionNode>();
  /** 失败工地的建筑 id 集合（烟雾 tick 只画这些 —— 非失败建筑零开销）。 */
  private readonly failedIds = new Set<string>();
  /** 全层共享的烟雾 timer（至多一个；没有失败工地即停掉并置空）。 */
  private smokeTimer: Phaser.Time.TimerEvent | null = null;
  /** 烟雾 tick 计数（烟雾相位的时钟；共享 timer 重开时归零）。 */
  private smokeTicks = 0;
  private highlightedId: string | null = null;
  private highlightGraphic: Phaser.GameObjects.Graphics | null = null;
  private highlightTween: Phaser.Tweens.Tween | null = null;
  private destroyed = false;
  /**
   * 当前昼夜 token（墙 / 顶 / 窗玻璃）。
   * why 存一份而不是每次现取：token 由场景在下发时算好（过渡动画的中间帧也在算），
   *   层只负责按它画（渲染层不碰时钟与判定）。
   */
  private timeTokens: WorldTimeTokens = WORLD_TIME_TOKENS.night;
  /** 当前昼夜模式（夜里才把窗点亮成「灯」）。 */
  private timeMode: TimeMode = 'night';

  constructor(scene: Phaser.Scene, options: BuildingLayerOptions = {}) {
    this.scene = scene;
    this.style = options.style ?? BUILDING_STYLE;
  }

  /**
   * 对账显示对象：按 MapSyncResult 增删建筑/区域节点，并响应本次跳变事件。
   * 调用时机：场景收到 core 的 missions/tasks 广播之后（每次状态广播一次）。
   */
  sync(result: MapSyncResult): void {
    if (this.destroyed) return;
    this.syncRegions(result.regions);
    this.syncBuildings(result.buildings);

    for (const id of result.completedBuildingIds) this.startWindowLighting(id);
    for (const id of result.clearedRegionIds) this.lightRegion(id);
  }

  /** 释放全部显示对象与定时器（场景 shutdown 时调用）。 */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearHighlight();
    this.stopSmokeTimer();
    this.failedIds.clear();
    for (const node of this.buildings.values()) this.disposeBuilding(node);
    this.buildings.clear();
    for (const node of this.regions.values()) node.rect.destroy();
    this.regions.clear();
  }

  /**
   * 应用昼夜 token（**只换调色覆层：建模、位次、动画节奏都不动**）。
   *
   * what 换：墙（wall）/ 顶（roof）/ 窗玻璃（windowLight）+ 窗光的明暗口径。
   * what 不换：脚手架色（进度 = 琥珀语义色）、区域底色（装饰语义色）、
   *   逐窗点亮的节奏（200ms 一扇）、吊臂与烟雾的演出。
   * why 逐栋重画而不是重建节点：建筑节点带着状态（litWindows / 延时链 / 吊臂 tween），
   *   重建会把这些状态全丢了（perf + 状态）。
   */
  applyTimeTokens(tokens: WorldTimeTokens, mode: TimeMode): void {
    if (this.destroyed) return;
    this.timeTokens = tokens;
    this.timeMode = mode;
    for (const node of this.buildings.values()) this.drawBuilding(node);
  }

  /** M0：高亮一条真实任务建筑；全图只保留一个焦点和一个呼吸 tween。 */
  highlight(buildingId: string): void {
    if (this.destroyed || this.highlightedId === buildingId) return;
    this.clearHighlight();
    const node = this.buildings.get(buildingId);
    if (!node) return;
    this.highlightedId = buildingId;
    const graphic = this.scene.add.graphics();
    const half = BUILDING_SIZE / 2 + 9;
    graphic.lineStyle(3, WORLD_PALETTE.accent, 1);
    graphic.strokeRect(-half, -half, half * 2, half * 2);
    graphic.lineStyle(2, WORLD_PALETTE.unit, 0.9);
    const corner = 12;
    graphic.lineBetween(-half, -half, -half + corner, -half);
    graphic.lineBetween(-half, -half, -half, -half + corner);
    graphic.lineBetween(half, half, half - corner, half);
    graphic.lineBetween(half, half, half, half - corner);
    node.container.add(graphic);
    this.highlightGraphic = graphic;
    this.highlightTween = this.scene.tweens.add({
      targets: graphic,
      alpha: { from: 1, to: 0.35 },
      duration: 600,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
  }

  clearHighlight(): void {
    this.highlightTween?.remove();
    this.highlightTween = null;
    this.highlightGraphic?.destroy();
    this.highlightGraphic = null;
    this.highlightedId = null;
  }

  // ==========================================================================
  // 内部：区域
  // ==========================================================================

  /** 区域底色：有区域就画一块 5% 的底色；区域消失则销节点。 */
  private syncRegions(regions: readonly MapRegion[]): void {
    const live = new Set<string>();
    for (const region of regions) {
      live.add(region.id);
      let node = this.regions.get(region.id);
      if (!node) {
        const rect = this.scene.add.rectangle(
          region.x + region.width / 2,
          region.y + region.height / 2,
          region.width,
          region.height,
          this.style.regionColor,
          this.style.regionAlphaFrom
        );
        rect.setRounded(12);
        rect.setDepth(BUILDING_DEPTH.region);
        node = { rect, region, lit: false };
        this.regions.set(region.id, node);
      }
      node.region = region;
      // 区域矩形可能因区域集合变化而移动/改尺寸，逐次对齐。
      node.rect.setPosition(region.x + region.width / 2, region.y + region.height / 2);
      node.rect.setSize(region.width, region.height);
    }
    for (const [id, node] of Array.from(this.regions.entries())) {
      if (live.has(id)) continue;
      node.rect.destroy();
      this.regions.delete(id);
    }
  }

  /**
   * 区域点亮：底色 5%→12% 渐变 1s + 区域名浮字浮现。
   * 一次性：已点亮的区域不再重复过渡（MapBoard 只报一次跳变，这里再兜一层）。
   */
  private lightRegion(regionId: string): void {
    const node = this.regions.get(regionId);
    if (!node || node.lit) return;
    node.lit = true;
    this.scene.tweens.add({
      targets: node.rect,
      fillAlpha: this.style.regionAlphaTo,
      duration: this.style.regionLightDurationMs,
      ease: 'Cubic.Out',
    });
    const region = this.regions.get(regionId)?.region;
    if (region) this.showRegionName(region);
  }

  /** 区域名浮字：上浮 + 淡入，停留后淡出自毁（一次性）。 */
  private showRegionName(region: MapRegion): void {
    const title = this.scene.add.text(0, -10, region.name, {
      fontFamily: this.style.fontFamily,
      fontSize: '22px',
      color: this.style.regionNameColor,
    });
    title.setOrigin(0.5, 0.5);
    const caption = this.scene.add.text(0, 14, '区域点亮', {
      fontFamily: this.style.fontFamily,
      fontSize: '13px',
      color: this.style.regionCaptionColor,
    });
    caption.setOrigin(0.5, 0.5);

    const centerX = region.x + region.width / 2;
    const centerY = region.y + region.height / 2;
    const container = this.scene.add.container(centerX, centerY, [title, caption]);
    container.setDepth(BUILDING_DEPTH.floatText);
    container.setAlpha(0);

    this.scene.tweens.add({ targets: container, alpha: 1, duration: 300, ease: 'Cubic.Out' });
    this.scene.tweens.add({
      targets: container,
      y: centerY - 24,
      duration: 900,
      ease: 'Sine.easeOut',
    });
    this.scene.tweens.add({
      targets: container,
      alpha: 0,
      delay: 1600,
      duration: 600,
      onComplete: () => container.destroy(),
    });
  }

  // ==========================================================================
  // 内部：建筑
  // ==========================================================================

  /** 建筑节点对账：新建 / 换态或换失败标记重画 / 销节点。 */
  private syncBuildings(buildings: readonly MapBuilding[]): void {
    const live = new Set<string>();
    for (const building of buildings) {
      live.add(building.id);
      let node = this.buildings.get(building.id);
      if (!node) {
        node = this.createBuilding(building);
        this.buildings.set(building.id, node);
        this.applyFailure(node, building.failed);
        this.drawBuilding(node);
        continue;
      }
      // failed / cancelled 标志与 state 同判：queued↔failed/cancelled 的 state 都是地基，
      // 只比 state 会漏掉红叉/烟雾的增删（task_210_01 的真实缺陷）。
      // why 也比 cancelled（task-214 契约增补③）：queued↔cancelled 同 state 同 failed 位，
      //   只比前两者的话「灰叉该出现」这一跳会被漏掉。
      // why 也比相位（@since mission_1796651148231_6）：running ↔ awaiting_approval
      //   的 state 同为「施工」，但一个要转吊臂、一个要挂问号 —— 只比 state 会漏。
      if (
        node.building.state !== building.state ||
        node.building.failed !== building.failed ||
        node.building.cancelled !== building.cancelled ||
        node.building.phase !== building.phase
      ) {
        node.building = building;
        node.litWindows = 0;
        this.stopCrane(node);
        this.applyFailure(node, building.failed);
        this.drawBuilding(node);
      } else {
        node.building = building;
      }
      node.container.setPosition(building.x, building.y);
    }
    for (const [id, node] of Array.from(this.buildings.entries())) {
      if (live.has(id)) continue;
      if (this.highlightedId === id) this.clearHighlight();
      this.disposeBuilding(node);
      this.buildings.delete(id);
    }
    // 兜底对账（幂等）：上面删节点路径可能清空了失败集合，共享 timer 该停就停。
    this.reconcileSmokeTimer();
  }

  /** 建节点：主体 + 吊臂 + 烟雾画布（吊臂/烟雾各自单独 Graphics，重画互不牵连）。 */
  private createBuilding(building: MapBuilding): BuildingNode {
    const container = this.scene.add.container(building.x, building.y);
    container.setDepth(BUILDING_DEPTH.building);
    const body = this.scene.add.graphics();
    container.add(body);
    const crane = this.scene.add.graphics();
    crane.setPosition(0, -BUILDING_SIZE / 2 - 6);
    container.add(crane);
    const smoke = this.scene.add.graphics();
    container.add(smoke);
    // 相位记号（等裁决的「?」）：默认隐藏，由 drawBuilding 按相位裁决。
    const phaseMark = this.scene.add
      .text(0, PHASE_MARK_Y, '?', {
        fontFamily: this.style.fontFamily,
        fontSize: `${PHASE_MARK_FONT_SIZE}px`,
        color: PHASE_MARK_COLOR,
        stroke: '#0f131b',
        strokeThickness: 3,
      })
      .setOrigin(0.5, 0.5)
      .setVisible(false);
    container.add(phaseMark);
    return {
      container,
      body,
      crane,
      smoke,
      phaseMark,
      craneTween: null,
      building,
      litWindows: 0,
      timers: [],
    };
  }

  /** 按建筑态重画主体。 */
  private drawBuilding(node: BuildingNode): void {
    const graphic = node.body;
    graphic.clear();
    const building = node.building;
    // 相位记号（@since mission_1796651148231_6）：只有「等裁决」挂问号。
    const mark = phaseSpec(building.phase).buildingMark;
    node.phaseMark.setVisible(mark === 'pending');

    if (building.state === 'foundation') {
      this.drawFoundation(graphic, building);
      return;
    }

    if (building.state === 'building') {
      this.drawScaffold(graphic, building);
      // 吊臂只在**推进中**转：等裁决 = 工程暂停（吊臂停 + 头顶问号）——
      //   这样「推进中」与「等裁决」在建筑上一眼分得开。
      if (building.phase === 'awaiting_approval') {
        this.stopCrane(node);
      } else {
        this.drawCrane(node);
      }
      return;
    }

    this.drawTower(graphic, node.litWindows, building);
  }

  /** 地基：灰描边空框 + 四角角块（失败画叉 / 取消画斜杠 —— 两种结局分得开）。 */
  private drawFoundation(graphic: Phaser.GameObjects.Graphics, building: MapBuilding): void {
    const half = BUILDING_SIZE / 2;
    const color = this.style.foundationColor;
    graphic.lineStyle(2, color, this.style.foundationAlpha);
    graphic.strokeRect(-half, -half, BUILDING_SIZE, BUILDING_SIZE);
    graphic.fillStyle(color, this.style.foundationAlpha);
    const corner = 10;
    graphic.fillRect(-half, -half, corner, 3);
    graphic.fillRect(half - corner, -half, corner, 3);
    graphic.fillRect(-half, half - 3, corner, 3);
    graphic.fillRect(half - corner, half - 3, corner, 3);
    // 停工工地：失败 = 绯红叉，取消 = 灰斜杠（@since mission_1796651148231_6）。
    // why 记号也要分开：此前两者都是「叉」（只靠颜色分），而取消**不冒烟** ——
    //   叉 + 烟 = 出了事；斜杠 + 不冒烟 = 不做了。
    // why 记号形状取相位规格表、墨色取窗光四态（task-214 契约增补③）：
    //   形状（叉 vs 斜杠）跟相位走，颜色（绯红 vs 灰）跟窗光走 —— 两个维度都来自真实状态。
    const mark = phaseSpec(building.phase).buildingMark;
    if (mark === 'cross' || mark === 'slash') {
      const ink = WORLD_WINDOW_LIGHT_COLORS[building.windowLight];
      graphic.lineStyle(2, ink, 0.9);
      if (mark === 'cross') {
        graphic.lineBetween(-half + 8, -half + 8, half - 8, half - 8);
        graphic.lineBetween(half - 8, -half + 8, -half + 8, half - 8);
      } else {
        // 斜杠（只画一道）：读作「这单被划掉了」。
        graphic.lineBetween(-half + 8, half - 8, half - 8, -half + 8);
      }
    }
    // 未开工的工地：暗一档的琥珀窗光（待办 ⇒ 窗是暗的，推进中才亮）。
    this.drawWindowGrid(
      graphic,
      building.windowLight,
      WINDOW_COUNT,
      SITE_WINDOWS,
      building.failed || building.cancelled ? 0.8 : 0.45
    );
  }

  /** 施工中：脚手架框 + 交叉斜撑 + 琥珀窗光（推进 / 待批）。 */
  private drawScaffold(graphic: Phaser.GameObjects.Graphics, building: MapBuilding): void {
    const half = BUILDING_SIZE / 2;
    const color = this.style.scaffoldColor;
    graphic.lineStyle(2, color, 0.85);
    graphic.strokeRect(-half, -half, BUILDING_SIZE, BUILDING_SIZE);
    graphic.lineStyle(1, color, 0.5);
    graphic.lineBetween(-half, -half, half, half);
    graphic.lineBetween(half, -half, -half, half);
    graphic.lineStyle(2, color, 0.85);
    graphic.lineBetween(-half, -half - 6, half, -half - 6);
    // 在建工地的窗光：琥珀（progress = 推进 / 待批）。
    this.drawWindowGrid(graphic, building.windowLight, WINDOW_COUNT, SITE_WINDOWS, 0.9);
  }

  /** 吊臂：枢轴在脚手架顶上方，臂身左右摆 ±craneSwingDeg。 */
  private drawCrane(node: BuildingNode): void {
    const crane = node.crane;
    if (!crane) return;
    crane.clear();
    crane.lineStyle(2, this.style.scaffoldColor, 0.95);
    crane.lineBetween(0, 0, 30, 0);
    crane.lineBetween(30, 0, 30, 9);
    crane.fillStyle(this.style.scaffoldColor, 0.95);
    crane.fillCircle(0, 0, 2.5);
    if (node.craneTween) return;
    node.craneTween = this.scene.tweens.add({
      targets: crane,
      angle: { from: -this.style.craneSwingDeg, to: this.style.craneSwingDeg },
      duration: this.style.cranePeriodMs,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
  }

  /** 停掉吊臂摆动（建筑离开施工态时；tween 必须停，否则空转烧 CPU）。 */
  private stopCrane(node: BuildingNode): void {
    node.craneTween?.remove();
    node.craneTween = null;
    if (node.crane) {
      node.crane.clear();
      node.crane.angle = 0;
    }
  }

  // ==========================================================================
  // 内部：失败烟雾（task_210_01）—— 全层共享至多一个 timer，tick 只画失败节点
  // ==========================================================================

  /**
   * 失败标记落地：记号由 drawBuilding 画；这里管烟雾的进出场与共享 timer 的开停。
   *
   * @since mission_1796651148231_6：**只有失败才冒烟** ——
   *   取消（不做了）不冒烟（此前两者都冒 ⇒ 画面上分不出这两种结局）。
   */
  private applyFailure(node: BuildingNode, failed: boolean): void {
    const smokes = phaseSpec(node.building.phase).smoke;
    if (failed && smokes) {
      this.failedIds.add(node.building.id);
      this.drawSmoke(node);
    } else {
      this.failedIds.delete(node.building.id);
      node.smoke.clear();
    }
    this.reconcileSmokeTimer();
  }

  /**
   * 共享烟雾 timer 对账：有失败工地才跑（全层至多一个，重复对账不叠加）；
   * 没有失败工地就停掉并置空句柄（不留空转的 tick）。
   */
  private reconcileSmokeTimer(): void {
    if (this.destroyed) return;
    if (this.failedIds.size > 0) {
      if (this.smokeTimer) return;
      this.smokeTicks = 0;
      this.smokeTimer = this.scene.time.addEvent({
        delay: this.style.smokeTickMs,
        repeat: -1,
        callback: () => this.tickSmoke(),
      });
      return;
    }
    this.stopSmokeTimer();
  }

  /** 停掉共享烟雾 timer（句柄必须置空 —— 否则销毁后残留的 timer 还在 tick）。 */
  private stopSmokeTimer(): void {
    if (!this.smokeTimer) return;
    this.smokeTimer.remove(false);
    this.smokeTimer = null;
  }

  /** 烟雾 tick：只重画失败节点的烟雾（一小块 Graphics），非失败建筑零开销。 */
  private tickSmoke(): void {
    if (this.destroyed) return;
    this.smokeTicks += 1;
    for (const id of this.failedIds) {
      const node = this.buildings.get(id);
      if (node) this.drawSmoke(node);
    }
  }

  /**
   * 失败烟雾：SMOKE_PUFF_COUNT 团灰烟从工地上缘升起、随风右偏、顶端淡出。
   * 全部形状由「tick × 步长 + id 相位」解析算出（smokePhaseForId），禁 Math.random —— 测试可复现。
   */
  private drawSmoke(node: BuildingNode): void {
    const smoke = node.smoke;
    smoke.clear();
    const period = this.style.smokePeriodMs;
    const phase = smokePhaseForId(node.building.id, period);
    const t = ((this.smokeTicks * this.style.smokeTickMs + phase) % period) / period;
    const top = -BUILDING_SIZE / 2;
    for (let puff = 0; puff < SMOKE_PUFF_COUNT; puff += 1) {
      const progress = (t + puff / SMOKE_PUFF_COUNT) % 1;
      const x = -4 + puff * 4 + progress * 5;
      const y = top - 4 - progress * 16;
      const radius = 2.5 + progress * 2.5;
      const alpha = Math.sin(Math.PI * progress) * 0.3;
      smoke.fillStyle(this.style.foundationColor, alpha);
      smoke.fillCircle(x, y, radius);
    }
  }

  /** 完工：实心小塔 + 窗户（逐个点亮）+ 屋顶灯（全部点亮后亮起）。 */
  private drawTower(
    graphic: Phaser.GameObjects.Graphics,
    litWindows: number,
    building: MapBuilding
  ): void {
    // 塔身 / 屋顶帽走**昼夜 token**（墙 / 顶）—— 同一套建模，只换灯光。
    const bodyColor = this.timeTokens.wall;
    // 塔身（底边与地基框底边对齐）。
    graphic.fillStyle(bodyColor, 0.92);
    graphic.fillRect(-18, -40, 36, 64);
    // 屋顶帽。
    graphic.fillStyle(this.timeTokens.roof, 1);
    graphic.fillRect(-12, -48, 24, 8);

    // 窗户：2 列 × 3 行，逐个点亮（未点亮的画成当模式的窗玻璃底色）。
    this.drawWindowGrid(graphic, building.windowLight, litWindows, TOWER_WINDOWS, 0.8);

    // 屋顶灯：窗户全亮后才亮（收尾的仪式感）。
    if (litWindows >= WINDOW_COUNT) {
      graphic.fillStyle(WORLD_WINDOW_LIGHT_COLORS[building.windowLight], 1);
      graphic.fillCircle(0, -54, 3);
    }
  }

  /**
   * 画一排窗（**同一套建模，只换光**）。
   *
   * - 点亮的窗 = 任务状态色（琥珀=推进/待批 · 翠绿=完成 · 绯红=失败 · 灰=取消）；
   * - 没点亮的窗 = 当模式的窗玻璃底色（夜里近黑，白天映天光）；
   * - 夜里点亮时 alpha 拉满（灯是亮的），白天压一档（白天的窗是反光，不是灯）。
   *
   * @param state 窗光四态（来自 MapBuilding.windowLight）。
   * @param litCount 已点亮的窗数（逐窗点亮的演出进度）。
   * @param layout 窗位布局（塔身 / 工地两套）。
   * @param dayAlpha 白天模式下点亮窗的透明度（夜里恒为 1）。
   */
  private drawWindowGrid(
    graphic: Phaser.GameObjects.Graphics,
    state: WindowLightState,
    litCount: number,
    layout: WindowLayout,
    dayAlpha: number
  ): void {
    const lightColor = WORLD_WINDOW_LIGHT_COLORS[state];
    const night = this.timeMode === 'night';
    let index = 0;
    for (const y of layout.rows) {
      for (const x of layout.columns) {
        const lit = index < litCount;
        if (lit) {
          graphic.fillStyle(lightColor, night ? 1 : dayAlpha);
        } else {
          graphic.fillStyle(this.timeTokens.windowLight, 1);
        }
        graphic.fillRect(x, y, layout.size, layout.size);
        index += 1;
      }
    }
  }

  /**
   * 逐窗点亮：每 windowIntervalMs（200ms）点亮一扇。
   * 用一次性延时链而不是常驻定时器 —— 画完即焚（perf）。
   */
  private startWindowLighting(buildingId: string): void {
    const node = this.buildings.get(buildingId);
    if (!node) return;
    this.clearTimers(node);
    node.litWindows = 0;
    this.drawBuilding(node);

    for (let index = 0; index < WINDOW_COUNT; index += 1) {
      const timer = this.scene.time.delayedCall(index * this.style.windowIntervalMs, () => {
        node.litWindows = index + 1;
        this.drawBuilding(node);
      });
      node.timers.push(timer);
    }
  }

  /** 撤掉节点上的延时链。 */
  private clearTimers(node: BuildingNode): void {
    for (const timer of node.timers) timer.remove(false);
    node.timers.length = 0;
  }

  /** 销毁节点（显示对象 + 定时器 + 吊臂 tween + 失败集合登记）。 */
  private disposeBuilding(node: BuildingNode): void {
    this.failedIds.delete(node.building.id);
    this.clearTimers(node);
    this.stopCrane(node);
    node.container.destroy();
  }
}
