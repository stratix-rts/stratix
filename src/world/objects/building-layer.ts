/**
 * 文件职责：**静态设施与区域底色的 Phaser 显示层**。
 *
 * 依据 OWNER-REVIEW-2026-12-14.md §二十三：设施只按包配方、昼夜色板与稳定种子
 * 合成；任务相位、认领、完成、失败、取消均不进入建筑渲染。任务锚点只用于
 * 单位落位与既有选择高亮，不产生逐任务建筑或特效。
 */

import Phaser from 'phaser';

import { facilityTypeForKind, type FacilityType } from '../../core/facility-vocabulary';
import type { TimeMode } from '../../core/theme/visual-spec';
import {
  BuildingComposer,
  facilitySeed,
  type BuildingComposeSpec,
  type BuildingComposition,
} from '../appearance/building-composer';
import {
  BUILDING_LAYER_KEYS,
  type BuildingDrawOp,
  type BuildingLayerKey,
  type BuildingRecipeId,
  type BuildingVariantId,
} from '../appearance/building-part-registry';
import {
  resolveRecipeLayerPlan,
} from '../appearance/building-render-pipeline';
import {
  validateBuildingRecipe,
  type BuildingRecipeData,
} from '../appearance/building-recipe-schema';
import {
  DEFAULT_UNIT_COLOR,
  VISUAL_PALETTE,
  WORLD_PALETTE,
  WORLD_TIME_TOKENS,
  hexToRgba,
  type WorldTimeTokens,
} from '../theme';

import {
  BUILDING_SIZE,
  facilityIdFor,
  type MapFacility,
  type MapRegion,
  type MapSyncResult,
} from './task-building';

export const BUILDING_DEPTH = Object.freeze({
  region: -3,
  building: -2,
  floatText: 1,
});

export interface BuildingStyle {
  readonly regionColor: number;
  readonly regionAlphaFrom: number;
  readonly regionAlphaTo: number;
  readonly regionLightDurationMs: number;
  readonly regionNameColor: string;
  readonly regionCaptionColor: string;
  readonly fontFamily: string;
}

export const BUILDING_STYLE: BuildingStyle = Object.freeze({
  regionColor: WORLD_PALETTE.accent,
  regionAlphaFrom: 0.05,
  regionAlphaTo: 0.12,
  regionLightDurationMs: 1000,
  regionNameColor: '#e8f1ff',
  regionCaptionColor: hexToRgba(VISUAL_PALETTE.accent, 1),
  fontFamily: '"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
});

const DEFAULT_VARIANT: Readonly<Record<FacilityType, BuildingVariantId>> = Object.freeze({
  workshop: 'hall',
  library: 'tower',
  laboratory: 'annex',
  studio: 'tower',
});

const DEFAULT_RECIPE: Readonly<Record<FacilityType, BuildingRecipeId>> = Object.freeze({
  workshop: 'yard',
  library: 'landmark',
  laboratory: 'standard',
  studio: 'landmark',
});

interface BuildingNode {
  readonly container: Phaser.GameObjects.Container;
  readonly layers: Readonly<Record<BuildingLayerKey, Phaser.GameObjects.Graphics>>;
  facility: MapFacility;
  composition: BuildingComposition;
}

interface RegionNode {
  readonly rect: Phaser.GameObjects.Rectangle;
  region: MapRegion;
  lit: boolean;
}

export interface BuildingLayerOptions {
  readonly style?: BuildingStyle;
  /** 当前项目类型包下发的设施配方；按 FacilityType 取第一条合法匹配。 */
  readonly recipes?: readonly BuildingRecipeData[];
}

export class BuildingLayer {
  private readonly scene: Phaser.Scene;
  private readonly style: BuildingStyle;
  private readonly recipes: readonly BuildingRecipeData[];
  private readonly composer = new BuildingComposer();
  private readonly buildings = new Map<string, BuildingNode>();
  private readonly regions = new Map<string, RegionNode>();
  private readonly facilityIdByTaskId = new Map<string, string>();
  private highlightedId: string | null = null;
  private highlightGraphic: Phaser.GameObjects.Graphics | null = null;
  private highlightTween: Phaser.Tweens.Tween | null = null;
  private destroyed = false;
  private timeTokens: WorldTimeTokens = WORLD_TIME_TOKENS.night;

  constructor(scene: Phaser.Scene, options: BuildingLayerOptions = {}) {
    this.scene = scene;
    this.style = options.style ?? BUILDING_STYLE;
    this.recipes = options.recipes ?? [];
  }

  sync(result: MapSyncResult): void {
    if (this.destroyed) return;
    this.facilityIdByTaskId.clear();
    for (const anchor of result.buildings) {
      this.facilityIdByTaskId.set(
        anchor.id,
        facilityIdFor(anchor.regionId, anchor.facilityType ?? facilityTypeForKind(anchor.kind))
      );
    }
    this.syncRegions(result.regions);
    this.syncBuildings(result.facilities);
    for (const id of result.clearedRegionIds) this.lightRegion(id);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearHighlight();
    for (const node of this.buildings.values()) node.container.destroy();
    this.buildings.clear();
    for (const node of this.regions.values()) node.rect.destroy();
    this.regions.clear();
    this.facilityIdByTaskId.clear();
    this.composer.clearCache();
  }

  applyTimeTokens(tokens: WorldTimeTokens, _mode: TimeMode): void {
    if (this.destroyed) return;
    this.timeTokens = tokens;
    for (const node of this.buildings.values()) this.refreshComposition(node);
  }

  /** 接受任务锚点 id 或设施 id；高亮的是设施，不附加任务状态。 */
  highlight(buildingId: string): void {
    if (this.destroyed) return;
    const facilityId = this.facilityIdByTaskId.get(buildingId) ?? buildingId;
    if (this.highlightedId === facilityId) return;
    this.clearHighlight();
    const node = this.buildings.get(facilityId);
    if (!node) return;
    this.highlightedId = facilityId;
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
      node.rect.setPosition(region.x + region.width / 2, region.y + region.height / 2);
      node.rect.setSize(region.width, region.height);
    }
    for (const [id, node] of Array.from(this.regions.entries())) {
      if (live.has(id)) continue;
      node.rect.destroy();
      this.regions.delete(id);
    }
  }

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
    this.showRegionName(node.region);
  }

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

  private syncBuildings(facilities: readonly MapFacility[]): void {
    const live = new Set<string>();
    for (const facility of facilities) {
      live.add(facility.id);
      let node = this.buildings.get(facility.id);
      if (!node) {
        node = this.createBuilding(facility);
        this.buildings.set(facility.id, node);
        continue;
      }
      node.facility = facility;
      node.container.setPosition(facility.x, facility.y);
      this.refreshComposition(node);
    }
    for (const [id, node] of Array.from(this.buildings.entries())) {
      if (live.has(id)) continue;
      if (this.highlightedId === id) this.clearHighlight();
      node.container.destroy();
      this.buildings.delete(id);
    }
  }

  private createBuilding(facility: MapFacility): BuildingNode {
    const container = this.scene.add.container(facility.x, facility.y);
    container.setDepth(BUILDING_DEPTH.building);
    const layers = {} as Record<BuildingLayerKey, Phaser.GameObjects.Graphics>;
    for (const layer of BUILDING_LAYER_KEYS) {
      const graphic = this.scene.add.graphics();
      layers[layer] = graphic;
      container.add(graphic);
    }
    const composition = this.composer.compose(this.composeSpecFor(facility));
    const node: BuildingNode = { container, layers, facility, composition };
    for (const layer of BUILDING_LAYER_KEYS) {
      this.renderLayer(layers[layer], composition.layers[layer].ops);
      layers[layer].setVisible(composition.visibleLayers.includes(layer));
    }
    return node;
  }

  private composeSpecFor(facility: MapFacility): BuildingComposeSpec {
    const seed = facilitySeed(facility.id);
    const base = {
      facilityId: facility.id,
      seed,
      wallColor: this.timeTokens.wall,
      roofColor: this.timeTokens.roof,
      glassColor: this.timeTokens.windowLight,
    };
    const recipe = this.recipes.find((entry) => entry.kind === facility.facilityType);
    if (recipe && validateBuildingRecipe(recipe).ok) {
      const plan = resolveRecipeLayerPlan(recipe);
      if (plan.ok) {
        return {
          ...base,
          variant: recipe.variant,
          recipe: DEFAULT_RECIPE[facility.facilityType],
          parts: plan.plan.parts,
          recipeSignature: JSON.stringify({
            id: recipe.id,
            version: recipe.version,
            variant: recipe.variant,
            assets: recipe.assets,
          }),
        };
      }
    }
    return {
      ...base,
      variant: DEFAULT_VARIANT[facility.facilityType],
      recipe: DEFAULT_RECIPE[facility.facilityType],
    };
  }

  private refreshComposition(node: BuildingNode): void {
    const update = this.composer.updateState(node.composition, this.composeSpecFor(node.facility));
    for (const layer of update.changedLayers) {
      const graphic = node.layers[layer];
      graphic.setVisible(update.composition.visibleLayers.includes(layer));
      if (node.composition.layers[layer] !== update.composition.layers[layer]) {
        this.renderLayer(graphic, update.composition.layers[layer].ops);
      }
    }
    node.composition = update.composition;
  }

  private renderLayer(
    graphic: Phaser.GameObjects.Graphics,
    ops: readonly BuildingDrawOp[]
  ): void {
    graphic.clear();
    for (const op of ops) {
      switch (op.kind) {
        case 'fillRect':
          graphic.fillStyle(op.color, op.alpha);
          graphic.fillRect(op.x, op.y, op.width, op.height);
          break;
        case 'strokeRect':
          graphic.lineStyle(op.lineWidth, op.color, op.alpha);
          graphic.strokeRect(op.x, op.y, op.width, op.height);
          break;
        case 'fillCircle':
          graphic.fillStyle(op.color, op.alpha);
          graphic.fillCircle(op.x, op.y, op.radius);
          break;
        case 'line':
          graphic.lineStyle(op.lineWidth, op.color, op.alpha);
          graphic.lineBetween(op.x1, op.y1, op.x2, op.y2);
          break;
      }
    }
  }
}
