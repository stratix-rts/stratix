/**
 * 文件职责：**建筑合成器** —— 把部件按层叠成一栋设施（SYNTHESIS §1 的「建筑合成器」）。
 *   方案来源：reports/design/task-214/concepts/SYNTHESIS.md §1
 *     （照搬人物合成器：character-composer.ts / part-registry.ts / bake-cache-key.ts）。
 * 输入：一栋设施的**配置**（变体 × 配方 × 确定性种子 × 六态 × 窗位表）。
 * 输出：六层的绘制指令（每层一份产物）+ 可见层集合 + 烘焙缓存键。
 * 禁止事项：
 *   1. import phaser / 碰 DOM —— 合成器只出**绘制指令**（纯数据），
 *      落笔是渲染层（objects/building-layer.ts）的活；
 *   2. 判任务状态 —— 态由调用方从 core 的相位投影而来，合成器只认「态」；
 *   3. 无上限缓存 —— 层产物进 LRU（上限见 MAX_LAYER_CACHE_SIZE），换设施/换态时能回收；
 *   4. 用 Math.random —— 同一种子必须逐字节复现（单测钉住），随机一律走种子流。
 *
 * ★ 六层 × 六态的关系（SYNTHESIS §1：「六态 = 哪几层可见，不画六张整图」）：
 *   六层各烘焙一份产物；切态只改**可见层集合**，没变的层**原样复用**（缓存命中，
 *   连重新合成都不做）—— 这就是增量更新路径（updateState）。
 *
 * ★ 烘焙缓存键（与人物侧同一套 key 规则）：设施 id + 变体×配方×种子指纹 + 合成器版本号
 *   —— 见 building-bake-cache-key.ts。
 */

import type { WindowLightState } from '../../core/theme/visual-spec';
import { WORLD_WINDOW_LIGHT_COLORS } from '../theme';

import { textFingerprint } from './bake-cache-key';
import { buildingBakeKey, buildingLayerKey } from './building-bake-cache-key';
import {
  BUILDING_LAYER_KEYS,
  BUILDING_MAX_SLOTS,
  BUILDING_PART_SPECS,
  BUILDING_RECIPES,
  BUILDING_VARIANTS,
  visibleLayersFor,
  type BuildingDrawOp,
  type BuildingLayerKey,
  type BuildingRecipeId,
  type BuildingStatusMark,
  type BuildingVariantId,
  type BuildingVariantSpec,
  type BuildingVisualState,
} from './building-part-registry';

/**
 * 层产物缓存上限（条）。
 *
 * why 要上限：一栋设施六层产物，全场 35 区 × 最多 210 栋 ⇒ 上千条；
 *   不设上限就是无界增长（perf 硬约束）。320 与人物侧位图缓存同量级：
 *   一条产物是几十条绘制指令（几百字节），320 条 ≈ 百 KB 级。
 */
export const MAX_LAYER_CACHE_SIZE = 320;

/** 合成配置（一栋设施的全部输入）。 */
export interface BuildingComposeSpec {
  /** 设施标识（= 建筑 id = 任务 id；缓存键第一要素）。 */
  readonly facilityId: string;
  /** 变体（设施类型 → 几何）。 */
  readonly variant: BuildingVariantId;
  /** 配方（部件组合）。 */
  readonly recipe: BuildingRecipeId;
  /** 确定性种子（同种子 ⇒ 同像素）。 */
  readonly seed: number;
  /** 六态（= 哪几层可见）。 */
  readonly state: BuildingVisualState;
  /** 各窗的光（窗 = 任务，光 = 任务状态）。 */
  readonly windowLights: readonly WindowLightState[];
  /** 已点亮的窗数（逐窗点亮进度）。 */
  readonly litWindows: number;
  /** 本栋自己的窗光（塔灯用）。 */
  readonly ownLight: WindowLightState;
  /** 墙色（昼夜 token 的 wall）。 */
  readonly wallColor: number;
  /** 顶色（昼夜 token的 roof）。 */
  readonly roofColor: number;
  /** 窗玻璃底色（昼夜 token 的 windowLight）。 */
  readonly glassColor: number;
  /** 点亮窗的透明度（夜间 1；缺省也为 1，便于纯像素烘焙）。 */
  readonly windowAlpha?: number;
}

/** 一层的产物（绘制指令 + 规范编码）。 */
export interface BuildingLayerArtifact {
  /** 层键。 */
  readonly layer: BuildingLayerKey;
  /** 绘制指令。 */
  readonly ops: readonly BuildingDrawOp[];
  /** 规范编码（逐字节可比 —— 确定性的凭据）。 */
  readonly bytes: Uint8Array;
}

/** 一次合成的产物。 */
export interface BuildingComposition {
  /** 烘焙缓存键。 */
  readonly key: string;
  /** 本次合成用的配置（增量更新时复用）。 */
  readonly spec: BuildingComposeSpec;
  /** 可见层集合（六态 → 哪几层可见）。 */
  readonly visibleLayers: readonly BuildingLayerKey[];
  /** 六层的产物（不可见层也产出，便于切态时直接复用）。 */
  readonly layers: Readonly<Record<BuildingLayerKey, BuildingLayerArtifact>>;
}

/** 切态的结果。 */
export interface BuildingStateUpdate {
  /** 新产物。 */
  readonly composition: BuildingComposition;
  /** 相对上一份产物**变了**的层（可见性变了或内容重算了）。 */
  readonly changedLayers: readonly BuildingLayerKey[];
}

/** 合成器构造选项。 */
export interface BuildingComposerOptions {
  /** 层产物缓存上限（条）。 */
  readonly maxCacheSize?: number;
}

/**
 * 建筑合成器。
 */
export class BuildingComposer {
  /** 层产物缓存（键 = 烘焙缓存键 + 层 + 该层的参数指纹）。 */
  private readonly cache = new Map<string, BuildingLayerArtifact>();
  private readonly maxCacheSize: number;

  constructor(options: BuildingComposerOptions = {}) {
    this.maxCacheSize = Math.max(1, Math.floor(options.maxCacheSize ?? MAX_LAYER_CACHE_SIZE));
  }

  /** 当前缓存条数（诊断用）。 */
  get cacheSize(): number {
    return this.cache.size;
  }

  /** 清空层产物缓存（换设施集 / 释放内存时调用）。 */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * 合成一栋设施。
   *
   * @param spec 配置。
   */
  compose(spec: BuildingComposeSpec): BuildingComposition {
    const key = buildingBakeKey(spec);
    const mark = statusMarkFor(spec.state);
    const layers = {} as Record<BuildingLayerKey, BuildingLayerArtifact>;
    for (const layer of BUILDING_LAYER_KEYS) {
      layers[layer] = this.composeLayer(spec, layer, mark);
    }
    return {
      key,
      spec,
      visibleLayers: visibleLayersFor(spec.state),
      layers,
    };
  }

  /**
   * 切态（**增量更新路径**）。
   *
   * what 换：只重算**参数变了**的层；其余层从缓存命中、产物**原样复用**
   *   （同一实例 —— 没重新合成，更没重画）。
   * what 报告：changedLayers = 可见性变了 ∪ 内容重算了的层。
   *
   * @param composition 上一份产物。
   * @param patch 要改的配置片段（态 / 窗光 / 点亮数…）。
   */
  updateState(
    composition: BuildingComposition,
    patch: Partial<BuildingComposeSpec>
  ): BuildingStateUpdate {
    const next = this.compose({ ...composition.spec, ...patch });
    const changed: BuildingLayerKey[] = [];
    for (const layer of BUILDING_LAYER_KEYS) {
      const before = composition.layers[layer];
      const after = next.layers[layer];
      const visibilityChanged =
        composition.visibleLayers.includes(layer) !== next.visibleLayers.includes(layer);
      if (visibilityChanged || before !== after) changed.push(layer);
    }
    return { composition: next, changedLayers: changed };
  }

  /**
   * 合成一层（缓存命中即复用）。
   *
   * @param spec 配置。
   * @param layer 层键。
   * @param mark 状态记号（只有状态件层用它）。
   */
  private composeLayer(
    spec: BuildingComposeSpec,
    layer: BuildingLayerKey,
    mark: BuildingStatusMark
  ): BuildingLayerArtifact {
    const flavor = layerFlavor(spec, layer, mark);
    const cacheKey = `${buildingLayerKey(spec, layer)}__${textFingerprint(flavor)}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      // 命中：刷新 LRU 次序（Map 的插入序 = LRU 序），产物原样复用。
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached;
    }

    const ops = this.buildLayerOps(spec, layer, mark);
    const artifact: BuildingLayerArtifact = { layer, ops, bytes: encodeOps(ops) };
    this.cache.set(cacheKey, artifact);
    while (this.cache.size > this.maxCacheSize) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      this.cache.delete(oldest.value);
    }
    return artifact;
  }

  /**
   * 造一层的绘制指令（纯代码绘制，无外部素材）。
   *
   * @param spec 配置。
   * @param layer 层键。
   * @param mark 状态记号。
   */
  private buildLayerOps(
    spec: BuildingComposeSpec,
    layer: BuildingLayerKey,
    mark: BuildingStatusMark
  ): readonly BuildingDrawOp[] {
    const ops: BuildingDrawOp[] = [];

    if (layer === 'status') {
      ops.push(...statusMarkOps(mark));
      return ops;
    }

    const recipe = BUILDING_RECIPES.find((entry) => entry.id === spec.recipe);
    const partIds = recipe?.parts[layer] ?? [];
    for (const partId of partIds) {
      const part = BUILDING_PART_SPECS[partId];
      if (!part) continue;
      ops.push(
        ...part.draw({
          variant: variantSpecOf(spec.variant),
          recipe: recipe ?? BUILDING_RECIPES[0],
          random: createRandom(seedForLayer(spec.facilityId, spec.seed, layer)),
          windowLights: spec.windowLights.slice(0, BUILDING_MAX_SLOTS),
          litWindows: spec.litWindows,
          ownLight: spec.ownLight,
          wallColor: spec.wallColor,
          roofColor: spec.roofColor,
          glassColor: spec.glassColor,
          windowAlpha: spec.windowAlpha ?? 1,
          mark,
        })
      );
    }
    return ops;
  }
}

/**
 * 态 → 状态记号（状态件层的内容）。
 *
 * why 记号随态：记号**就是**态的投影（受损 = 绯红叉，废弃 = 灰斜杠）——
 *   其余五层的产物在切态时原样复用，只有这一层重算。
 *
 * @param state 建筑态。
 */
export function statusMarkFor(state: BuildingVisualState): BuildingStatusMark {
  switch (state) {
    case 'damaged':
      return 'cross';
    case 'abandoned':
      return 'slash';
    default:
      return 'none';
  }
}

/**
 * 状态记号的绘制指令（叉 = 两笔，斜杠 = 一笔）。
 *
 * @param mark 记号。
 */
export function statusMarkOps(mark: BuildingStatusMark): readonly BuildingDrawOp[] {
  const half = 24;
  if (mark === 'cross') {
    return [
      {
        kind: 'line',
        x1: -half + 8,
        y1: -half + 8,
        x2: half - 8,
        y2: half - 8,
        color: WORLD_WINDOW_LIGHT_COLORS.danger,
        alpha: 0.9,
        lineWidth: 2,
      },
      {
        kind: 'line',
        x1: half - 8,
        y1: -half + 8,
        x2: -half + 8,
        y2: half - 8,
        color: WORLD_WINDOW_LIGHT_COLORS.danger,
        alpha: 0.9,
        lineWidth: 2,
      },
    ];
  }
  if (mark === 'slash') {
    return [
      {
        kind: 'line',
        x1: -half + 8,
        y1: half - 8,
        x2: half - 8,
        y2: -half + 8,
        color: WORLD_WINDOW_LIGHT_COLORS.cancelled,
        alpha: 0.9,
        lineWidth: 2,
      },
    ];
  }
  return [];
}

/**
 * 层的参数指纹（缓存键的第四段）。
 *
 * why 逐层算：各层依赖不同（墙吃墙色、窗吃窗光与点亮数…），
 *   把无关参数塞进指纹会让「只改了窗光」也把墙层作废（缓存命中不了，增量路径就废了）。
 *
 * @param spec 配置。
 * @param layer 层键。
 * @param mark 状态记号。
 */
export function layerFlavor(
  spec: BuildingComposeSpec,
  layer: BuildingLayerKey,
  mark: BuildingStatusMark
): string {
  switch (layer) {
    case 'wall':
      return `wall=${spec.wallColor}`;
    case 'openings':
      return [
        `lights=${spec.windowLights.join(',')}`,
        `lit=${spec.litWindows}`,
        `glass=${spec.glassColor}`,
        `alpha=${spec.windowAlpha ?? 1}`,
      ].join('|');
    case 'roof':
      return [
        `roof=${spec.roofColor}`,
        `lit=${spec.litWindows}`,
        `count=${Math.min(spec.windowLights.length, BUILDING_MAX_SLOTS)}`,
        `own=${spec.ownLight}`,
      ].join('|');
    case 'status':
      return `mark=${mark}`;
    default:
      return 'plain';
  }
}

/**
 * 设施的确定性种子（由设施 id 摊出来）。
 *
 * why 由 id 摊：同一条任务在每次对账里都要合成出**同一栋楼**（不能每次刷新都换一栋）；
 *   而不同任务要长得不一样（街区里一排一模一样的方块 = 原型感）。
 *
 * @param facilityId 设施标识。
 */
export function facilitySeed(facilityId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < facilityId.length; index += 1) {
    hash ^= facilityId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 变体（按种子摊）：同一设施恒定，不同设施大概率不同。
 *
 * @param seed 种子。
 */
export function variantForSeed(seed: number): BuildingVariantId {
  const index = (seed >>> 0) % BUILDING_VARIANTS.length;
  return BUILDING_VARIANTS[index].id;
}

/**
 * 配方（按种子摊）：同一设施恒定，不同设施大概率不同。
 *
 * @param seed 种子。
 */
export function recipeForSeed(seed: number): BuildingRecipeId {
  const index = (seed >>> 0) % BUILDING_RECIPES.length;
  return BUILDING_RECIPES[index].id;
}

/**
 * 变体规格（从登记册取）。
 *
 * @param id 变体键。
 */
function variantSpecOf(id: BuildingVariantId): BuildingVariantSpec {
  const found = BUILDING_VARIANTS.find((variant) => variant.id === id);
  if (!found) throw new Error(`建筑变体不认识：${id}`);
  return found;
}

/**
 * 某层的随机流种子（每层一条独立流）。
 *
 * why 分层：同层的部件增删不该挪动别层的随机序列 ——
 *   否则「加了个围挡」会把屋檐的齿数也改了（不相关的东西跟着变 = 不可复现）。
 *
 * @param facilityId 设施标识。
 * @param seed 设施种子。
 * @param layer 层键。
 */
function seedForLayer(facilityId: string, seed: number, layer: BuildingLayerKey): number {
  return fnv1a(`${facilityId}|${seed}|${layer}`);
}

/** FNV-1a 32 位哈希（与既有 smokePhaseForId 同一套口径）。 */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 确定性随机源（mulberry32）。
 *
 * why 不用 Math.random：同一种子必须逐字节复现（单测钉住确定性），
 *   而「每次刷新长得不一样」是**另一件事**（那要靠改种子，不靠随机源）。
 *
 * @param seed 种子。
 */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 绘制指令的**规范编码**（逐字节可比）。
 *
 * why 要编码：确定性不能只靠「两个数组看起来一样」—— 断言得落在**字节**上
 *   （本函数是字节流的唯一出处，单测拿它比对两次合成）。
 *
 * @param ops 绘制指令。
 */
export function encodeOps(ops: readonly BuildingDrawOp[]): Uint8Array {
  const size = ops.reduce((total, op) => total + opBytes(op), 0);
  const buffer = new Uint8Array(size);
  const view = new DataView(buffer.buffer);
  let offset = 0;
  for (const op of ops) {
    switch (op.kind) {
      case 'fillRect': {
        view.setUint8(offset, 0);
        offset += 1;
        offset = writeNumbers(view, offset, [op.x, op.y, op.width, op.height, op.color, op.alpha]);
        break;
      }
      case 'strokeRect': {
        view.setUint8(offset, 1);
        offset += 1;
        offset = writeNumbers(view, offset, [
          op.x,
          op.y,
          op.width,
          op.height,
          op.lineWidth,
          op.color,
          op.alpha,
        ]);
        break;
      }
      case 'fillCircle': {
        view.setUint8(offset, 2);
        offset += 1;
        offset = writeNumbers(view, offset, [op.x, op.y, op.radius, op.color, op.alpha]);
        break;
      }
      case 'line': {
        view.setUint8(offset, 3);
        offset += 1;
        offset = writeNumbers(view, offset, [
          op.x1,
          op.y1,
          op.x2,
          op.y2,
          op.lineWidth,
          op.color,
          op.alpha,
        ]);
        break;
      }
    }
  }
  return buffer;
}

/**
 * 整栋设施的**烘焙字节流**（六层按层序拼起来）。
 *
 * why 要一个总字节：确定性断言要落在「这栋楼的像素」这个粒度上，
 *   而不是逐层比对（层序变了、层增减了，总字节都会变）。
 *
 * @param composition 合成产物。
 */
export function compositionBytes(composition: BuildingComposition): Uint8Array {
  const parts = BUILDING_LAYER_KEYS.map((layer) => composition.layers[layer].bytes);
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    buffer.set(part, offset);
    offset += part.length;
  }
  return buffer;
}

/** 一条指令的字节数。 */
function opBytes(op: BuildingDrawOp): number {
  switch (op.kind) {
    case 'fillRect':
      return 1 + 6 * 8;
    case 'strokeRect':
      return 1 + 7 * 8;
    case 'fillCircle':
      return 1 + 5 * 8;
    case 'line':
      return 1 + 7 * 8;
  }
}

/** 写一串数（float64，固定宽度 ⇒ 编码稳定）。 */
function writeNumbers(view: DataView, offset: number, values: readonly number[]): number {
  let cursor = offset;
  for (const value of values) {
    view.setFloat64(cursor, value);
    cursor += 8;
  }
  return cursor;
}
