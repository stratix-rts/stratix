/**
 * 文件职责：**ply2d Phaser 适配器在 Stratix 战场 Phaser 3.90 里的落现场景**（spike；不进生产路径）。
 *
 * 做的是哪一段：把切片条 PNG 当 **spritesheet** 装进 Phaser → 用上游
 *   `adapters/phaser/SpriteStack.js`（已复制进仓 `adapters/phaser/SpriteStack.js`）
 *   在**真实 Phaser 3.90 场景**里起 SpriteStack 显示对象。
 *
 * 三条纪律：
 *   1. **不改任何既有文件**：本场景不进 scene-switch 注册表，只是 dev 页面自己 new 出来的；
 *   2. **深度口径按 Stratix 的**：适配器构造时写死 `container.setDepth(y)`（按屏幕 y 排序），
 *      与 `BUILDING_DEPTH`（region -3 / building -2 / floatText 1）不是同一套 ⇒ 构造完必须
 *      显式 `setDepth(BUILDING_DEPTH.building)`，否则设施会跟区域层抢深度档
 *      （SELECTION.md §1.3.2 已记，本 spike 现场复核）。
 *   3. **duck-typed 接口要显式转**：上游 `SpriteStack.d.ts` 的 `PhaserSceneLike` /
 *      `PhaserImageLike` 是**结构接口**（上游为了不依赖 Phaser 全局而这么写），
 *      真实的 `Phaser.Scene` 的 `add.image()` 收的是 `GameObject`，
 *      结构上并不双向可赋值 ⇒ 只能显式断言后传入（断言点集中在本文件，便于复核）。
 */

import Phaser from 'phaser';

// @ts-expect-error —— 上游 `SpriteStack.d.ts` 没有随迁（写范围只允许
// `adapters/phaser/SpriteStack.js` 这一个文件；上游 .d.ts 仍在 vendor 副本
// `spike/vendor/ply2d/package/adapters/phaser/SpriteStack.d.ts`）。故此处按上游
// .d.ts 的形状在本地声明类型（见下方接口），值仍取仓内那份上游原文副本。
import { SpriteStack as RawSpriteStack } from '../../../../adapters/phaser/SpriteStack';
import { BUILDING_DEPTH } from '../../objects/building-layer';
import type { SpikeStripAsset } from './spike-assets';

/**
 * 上游 `SpriteStack.d.ts` 的结构接口（逐字照抄上游形状，只抄本 spike 触及的部分）。
 *
 * why 值得抄一份：适配器是**结构化（duck-typed）**的 —— 上游为了不依赖 Phaser 全局，
 *   把 `scene.add` / `image` / `container` 抽象成了这几个接口。真实 Phaser 的
 *   `GameObjectFactory.image()` 收的是 `GameObject`，与上游的结构接口**并不双向可赋值**
 *   ⇒ 只能显式断言后传入（断言点集中在本文件，便于复核）。
 */
export interface PhaserImageLike {
  setRotation(radians?: number): this;
  setTint(topLeft?: number): this;
  setTintFill(topLeft?: number): this;
  clearTint(): this;
  setAlpha(topLeft?: number): this;
}

export interface PhaserContainerLike {
  x: number;
  y: number;
  depth: number;
  visible: boolean;
  setScale(x?: number, y?: number): this;
  setPosition(x?: number, y?: number): this;
  setDepth(value: number): this;
  setVisible(value: boolean): this;
  add(child: PhaserImageLike | PhaserContainerLike): this;
  addAt(child: PhaserImageLike | PhaserContainerLike, index?: number): this;
  destroy(fromScene?: boolean): void;
}

export interface PhaserSceneLike {
  add: {
    container(x?: number, y?: number): PhaserContainerLike;
    image(x: number, y: number, texture: string, frame?: string | number): PhaserImageLike;
  };
}

/** 适配器公开面（本 spike 用到的部分）。 */
export interface SpriteStackLike {
  readonly container: PhaserContainerLike;
  readonly layers: PhaserImageLike[];
  setPosition(x: number, y: number, z?: number): this;
  explode(strength?: number): this;
  resetPose(): this;
  update(dtSec: number): void;
  destroy(): void;
}

/** 适配器构造签名（与上游 .d.ts 同形）。 */
export interface SpriteStackCtor {
  new (
    scene: PhaserSceneLike,
    x: number,
    y: number,
    textureKey: string,
    slices: number,
    opts?: {
      squash?: number;
      yaw?: number;
      spacing?: number;
      spread?: number;
      z?: number;
      autoSpin?: number;
      shadow?: boolean;
      shadowColor?: number;
      shadowAlpha?: number;
      shadowOffset?: [number, number];
      heightShade?: number;
    },
  ): SpriteStackLike;
}

/** 仓内那份上游原文副本（类型按上面本地声明收敛）。 */
const SpriteStack = RawSpriteStack as unknown as SpriteStackCtor;

/** 场景启动数据（由 spike-main 组装后经 scene data 通道递进来）。 */
export interface SpikeSceneData {
  readonly assets: {
    readonly library: SpikeStripAsset;
    readonly tree: SpikeStripAsset;
  };
  /** 'ab' = A/B 出图模式；'perf' = 同屏 N 个的压测模式。 */
  readonly mode: 'ab' | 'perf';
  /** 压测模式下的 SpriteStack 个数。 */
  readonly count: number;
  /** 显示放大倍数（整数；core 渲染器用同一倍数，两边才同尺度）。 */
  readonly scale: number;
  /** 偏航角（弧度）：§三十七.1 的 45° 轴测。 */
  readonly yaw: number;
  /** 垂直俯仰压缩（core 与适配器同口径）。 */
  readonly squash: number;
}

/** A/B 模式下一个适配器堆的落位（屏幕坐标 + 用途标签）。 */
export interface AdapterStackPlacement {
  readonly label: string;
  readonly x: number;
  readonly y: number;
}

/** A/B 模式的三处落位（左右拼图按这个顺序排）。 */
export const SPIKE_AB_PLACEMENTS: readonly AdapterStackPlacement[] = Object.freeze([
  { label: 'adapter:library', x: 150, y: 560 },
  { label: 'adapter:tree-normal', x: 470, y: 560 },
  { label: 'adapter:tree-silhouette', x: 790, y: 560 },
]);

export const SPIKE_SCENE_KEY = 'spike-phaser-scene';

/**
 * 树冠剪影用的单色（§三十七.7「Dark silhouette 深色剪影」）。
 *
 * 数值口径：owner 的离线引擎 `~/Work/stratix-town/town.c` 的 `-oc 2`（深色剪影）实现是
 *   `fb[y][x][*] = c[*] * 0.30f` —— 即「被遮挡像素 = 原色 × 0.30」。
 *   本 spike 把树冠中档叶色（town.c:76 M_LEAF2 = #429445 = rgb(66,148,69)）× 0.30
 *   取整 ⇒ rgb(20,44,21) = #142c15，作为 setTintFill 的目标色。
 *   ⇒ 实测「剪影明度 / 正常明度」应当落在 0.30 附近（见 SPIKE-PHASER.md 第三问）。
 */
export const SPIKE_SILHOUETTE_COLOR = 0x142c15;

export class SpikePhaserScene extends Phaser.Scene {
  private spikeData!: SpikeSceneData;

  /** 建好的适配器堆（key = 用途标签），供页面侧取用与销毁。 */
  readonly stacks = new Map<string, SpriteStackLike>();

  /**
   * 深度口径探针：适配器构造时自己写的 depth（按屏幕 y 排序）vs Stratix 的分档值。
   * 现场复核 SELECTION.md §1.3.2 的结论 —— 两者不是同一套，必须显式覆写。
   */
  depthProbe: { adapter: number; stratix: number } | null = null;

  constructor() {
    super(SPIKE_SCENE_KEY);
  }

  init(data: SpikeSceneData): void {
    this.spikeData = data;
  }

  preload(): void {
    const { assets } = this.spikeData;
    this.load.spritesheet(assets.library.name, URL.createObjectURL(
      new Blob([assets.library.pngBytes as BlobPart], { type: 'image/png' }),
    ), { frameWidth: assets.library.frameWidth, frameHeight: assets.library.frameHeight });
    this.load.spritesheet(assets.tree.name, URL.createObjectURL(
      new Blob([assets.tree.pngBytes as BlobPart], { type: 'image/png' }),
    ), { frameWidth: assets.tree.frameWidth, frameHeight: assets.tree.frameHeight });
  }

  create(): void {
    if (this.spikeData.mode === 'perf') {
      this.createPerfGrid();
      return;
    }
    this.createAbStacks();
  }

  /** A/B 模式：图书馆 + 树（正常）+ 树（setTintFill 剪影）三个适配器堆。 */
  private createAbStacks(): void {
    const { assets, scale, yaw, squash } = this.spikeData;
    const scene = this as unknown as PhaserSceneLike;

    const library = new SpriteStack(scene, SPIKE_AB_PLACEMENTS[0].x, SPIKE_AB_PLACEMENTS[0].y,
      assets.library.name, assets.library.slices,
      { yaw, squash, spacing: 1, spread: 1, shadow: true, shadowColor: 0x141a24, shadowAlpha: 0.28 });
    library.container.setScale(scale, scale);
    // ★ 深度口径覆写：适配器默认按屏幕 y 排序，Stratix 用 BUILDING_DEPTH 分档。
    const adapterDepth = library.container.depth;
    library.container.setDepth(BUILDING_DEPTH.building);
    this.depthProbe = { adapter: adapterDepth, stratix: BUILDING_DEPTH.building };
    this.stacks.set(SPIKE_AB_PLACEMENTS[0].label, library);

    // ★ 两版树都关投影阴影：剪影 A/B 要逐像素对齐，阴影会让两版的内容包围盒不同。
    const treeNormal = new SpriteStack(scene, SPIKE_AB_PLACEMENTS[1].x, SPIKE_AB_PLACEMENTS[1].y,
      assets.tree.name, assets.tree.slices,
      { yaw, squash, spacing: 1, spread: 1, shadow: false });
    treeNormal.container.setScale(scale, scale);
    treeNormal.container.setDepth(BUILDING_DEPTH.building);
    this.stacks.set(SPIKE_AB_PLACEMENTS[1].label, treeNormal);

    const treeSilhouette = new SpriteStack(scene, SPIKE_AB_PLACEMENTS[2].x, SPIKE_AB_PLACEMENTS[2].y,
      assets.tree.name, assets.tree.slices,
      { yaw, squash, spacing: 1, spread: 1, shadow: false });
    treeSilhouette.container.setScale(scale, scale);
    treeSilhouette.container.setDepth(BUILDING_DEPTH.building);
    // ★ 剪影：只把**树冠那几层**（crownStartZ 起）压成单色，其余层（树干）保持原色。
    //   走的是适配器的公开面 `layers`（PhaserImageLike[]）+ Phaser 原生 `setTintFill`。
    for (let z = assets.tree.crownStartZ; z < treeSilhouette.layers.length; z += 1) {
      treeSilhouette.layers[z].setTintFill(SPIKE_SILHOUETTE_COLOR);
    }
    this.stacks.set(SPIKE_AB_PLACEMENTS[2].label, treeSilhouette);
  }

  /** 压测模式：同屏 count 个 SpriteStack（网格铺开，互不重叠）。 */
  private createPerfGrid(): void {
    const { assets, count, yaw, squash } = this.spikeData;
    const scene = this as unknown as PhaserSceneLike;
    const columns = Math.max(1, Math.ceil(Math.sqrt(count * 1.6)));
    const rows = Math.ceil(count / columns);
    const cellW = 1280 / columns;
    const cellH = 760 / rows;

    for (let i = 0; i < count; i += 1) {
      const col = i % columns;
      const row = Math.floor(i / columns);
      const stack = new SpriteStack(
        scene,
        Math.round(cellW * col + cellW / 2),
        Math.round(cellH * row + cellH - 4),
        assets.library.name,
        assets.library.slices,
        { yaw, squash, spacing: 1, spread: 1, shadow: true, shadowColor: 0x141a24, shadowAlpha: 0.28, autoSpin: 0.4 },
      );
      stack.container.setDepth(BUILDING_DEPTH.building);
      this.stacks.set(`perf:${i}`, stack);
    }

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      for (const stack of this.stacks.values()) stack.destroy();
      this.stacks.clear();
    });
  }

  /** 压测模式：每帧推进自转（模拟活场景）。 */
  override update(_time: number, delta: number): void {
    if (this.spikeData.mode !== 'perf') return;
    const dt = delta / 1000;
    for (const stack of this.stacks.values()) stack.update(dt);
  }
}
