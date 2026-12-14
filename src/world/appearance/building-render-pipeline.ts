/**
 * 文件职责：**建筑合成器的程序化渲染管线**（D8 · mission_98）——
 *   「配方（数据文件，schema 校验通过）→ 逐层取部件 → 程序化绘制 → sprite 产物」。
 *   方案来源：mission_98 任务书「①管线」；上游锚点：
 *     - 配方输入：building-recipe-schema.ts（BuildingRecipeData + 纯函数校验器）；
 *     - 部件表：building-part-registry.ts（BUILDING_PARTS 的程序化 draw()，不存素材路径）；
 *     - 绘制指令与编码：building-composer.ts（createRandom / encodeOps / statusMarkFor）；
 *     - 像素宪法常量：src/world/pixel-constitution.ts（WORLD_PIXEL_GRID）。
 * 输入：一份**未经信任**的配方数据 + 渲染参数（态 / 昼夜 / 窗光 / 种子）。
 * 输出：sprite 产物（内存态：像素缓冲 + 规范字节 + 产物键）；文件态由
 *   building-sprite-png.ts 编成 PNG 字节（落盘由调用方做）。
 * 禁止事项：
 *   1. 引外部素材 —— 本管线**程序化生成**，零素材 IO（素材引用只当「层/部件清单」读，
 *      不读文件、不进网络；许可合规见交付报告）；
 *   2. 跳过 schema 校验 —— 坏配方必须**拒收**（返回可读原因，不抛裸错）；
 *   3. 产物键漏掉配方版本 —— 配方版本变 ⇒ 键变 ⇒ 旧产物自动作废重算
 *      （否则 timeline 事件按旧版本回放时拿到的是新配方的长相）；
 *   4. 用 Math.random —— 同配方 + 同版本必须逐字节复现（单测钉住）；
 *   5. 改既有合成器 / 缓存键 —— 本管线**只引用**既有模块，不改它们（既有键规则不动）。
 *
 * ★ 配方的素材引用清单怎么用（口径说明，勿误读）：
 *   BuildingRecipeData.assets 是「素材相对路径引用」（schema 层只判形态，不探存在性）。
 *   本管线把这份清单当作**逐层的部件清单**读：路径形如 `<层>/<部件>.png`
 *   （如 `base/base.plot.png` → 层 `base` 用部件 `base.plot`）。
 *   ★ 管线**不读这些文件**（不引外部素材、不碰文件系统）—— 部件一律由
 *     building-part-registry 的 draw() 程序化画出；路径只是「这层用哪个部件」的声明。
 *
 * ★ 六态 = 哪几层可见（沿用 building-part-registry 的唯一真相）：
 *   本管线按态取可见层集合，只把可见层的指令落成像素；不可见层照样合成并记字节
 *   （切态时可复用），但**不画**。
 */

import type { TimeMode, WindowLightState } from '../../core/theme/visual-spec';
import { WORLD_TIME_TOKENS } from '../theme';

import { sanitizeKeySegment, textFingerprint } from './bake-cache-key';
import {
  createRandom,
  encodeOps,
  facilitySeed,
  statusMarkFor,
  statusMarkOps,
} from './building-composer';
import { BUILDING_COMPOSER_VERSION } from './building-composer-version';
import {
  BUILDING_LAYER_KEYS,
  BUILDING_PART_SPECS,
  BUILDING_RECIPES,
  variantSpec,
  visibleLayersFor,
  type BuildingDrawOp,
  type BuildingLayerKey,
  type BuildingPartContext,
  type BuildingRecipeId,
  type BuildingRecipeSpec,
  type BuildingVisualState,
} from './building-part-registry';
import {
  validateBuildingRecipe,
  type BuildingRecipeData,
} from './building-recipe-schema';
import {
  BUILDING_SPRITE_ORIGIN,
  BUILDING_SPRITE_SIZE,
  rasterizeBuildingOps,
} from './building-sprite-raster';

/* ------------------------------------------------------------------ *
 * 请求 / 结果
 * ------------------------------------------------------------------ */

/** 渲染请求（配方 + 渲染参数）。 */
export interface BuildingSpriteRequest {
  /** 未经信任的配方数据（数据文件里的一条配方）。 */
  readonly recipe: unknown;
  /** 建筑态（缺省 `complete`）—— 决定哪几层可见。 */
  readonly state?: BuildingVisualState;
  /** 昼夜模式（缺省 `day`）—— 决定墙 / 顶 / 玻璃底色。 */
  readonly mode?: TimeMode;
  /** 各窗的光（窗 = 任务，光 = 任务状态）。 */
  readonly windowLights?: readonly WindowLightState[];
  /** 已点亮的窗数（缺省 = 窗数，即全亮）。 */
  readonly litWindows?: number;
  /** 本栋自己的窗光（塔灯用；缺省 `progress`）。 */
  readonly ownLight?: WindowLightState;
  /** 确定性种子（缺省 = 由配方 id 摊出来的种子）。 */
  readonly seed?: number;
}

/** 一层的产物。 */
export interface BuildingSpriteLayerArtifact {
  /** 层键。 */
  readonly layer: BuildingLayerKey;
  /** 该层的绘制指令。 */
  readonly ops: readonly BuildingDrawOp[];
  /** 该层的规范字节（逐字节可比）。 */
  readonly bytes: Uint8Array;
}

/** sprite 产物（内存态）。 */
export interface BuildingSpriteArtifact {
  /** 产物键（**含配方版本** —— 版本变 ⇒ 键变 ⇒ 旧产物作废）。 */
  readonly key: string;
  /** 通过校验的配方（原样引用）。 */
  readonly recipe: BuildingRecipeData;
  /** 画布宽（px）。 */
  readonly width: number;
  /** 画布高（px）。 */
  readonly height: number;
  /** RGBA8 像素（行优先）—— 产物的像素态。 */
  readonly pixels: Uint8Array;
  /** 规范字节（= 像素缓冲）—— 确定性的凭据。 */
  readonly bytes: Uint8Array;
  /** 可见层集合（态决定）。 */
  readonly visibleLayers: readonly BuildingLayerKey[];
  /** 六层的产物（不可见层也产出，便于切态复用）。 */
  readonly layers: readonly BuildingSpriteLayerArtifact[];
}

/** 渲染结果。 */
export type BuildingSpriteRender =
  | {
      readonly ok: true;
      readonly artifact: BuildingSpriteArtifact;
    }
  | {
      readonly ok: false;
      /** 可读拒收原因（逐条；坏配方不抛错）。 */
      readonly reasons: readonly string[];
    };

/* ------------------------------------------------------------------ *
 * 层计划（配方 → 每层用哪些部件）
 * ------------------------------------------------------------------ */

/** 层计划（每层的部件 id 清单）。 */
export interface BuildingLayerPlan {
  readonly parts: Readonly<Record<BuildingLayerKey, readonly string[]>>;
}

/** 层计划解析结果。 */
export type BuildingLayerPlanResult =
  | { readonly ok: true; readonly plan: BuildingLayerPlan }
  | { readonly ok: false; readonly reasons: readonly string[] };

/**
 * 把配方的素材引用清单解析成「逐层部件清单」。
 *
 * why 走素材引用而不是另设字段：配方的形状由 schema 定死（D5/D6：配方 = 数据文件），
 *   本管线不扩 schema（那属上游单的口径），于是把已有的 `assets` 当清单读。
 *
 * @param recipe 通过校验的配方。
 */
export function resolveRecipeLayerPlan(recipe: BuildingRecipeData): BuildingLayerPlanResult {
  const parts: Record<BuildingLayerKey, string[]> = {
    base: [],
    wall: [],
    openings: [],
    roof: [],
    accessory: [],
    status: [],
  };
  const reasons: string[] = [];
  const seen = new Set<string>();

  recipe.assets.forEach((asset, index) => {
    const path = asset.path;
    const segments = path.split('/');
    if (segments.length !== 2) {
      reasons.push(`素材引用[${index}] 路径必须形如 "<层>/<部件>.png"："${path}"`);
      return;
    }
    const [layerSegment, fileName] = segments as [string, string];
    if (!isBuildingLayerKey(layerSegment)) {
      reasons.push(
        `素材引用[${index}] 的层段不认识："${layerSegment}"（合法层：${BUILDING_LAYER_KEYS.join(' / ')}）`
      );
      return;
    }
    if (!fileName.endsWith('.png')) {
      reasons.push(`素材引用[${index}] 的文件名必须以 .png 结尾："${fileName}"`);
      return;
    }
    const partId = fileName.slice(0, -'.png'.length);
    const part = BUILDING_PART_SPECS[partId];
    if (!part) {
      reasons.push(`素材引用[${index}] 的部件不认识："${partId}"`);
      return;
    }
    if (part.layer !== layerSegment) {
      reasons.push(
        `素材引用[${index}] 的部件属于层 "${part.layer}"，与层段 "${layerSegment}" 不符："${partId}"`
      );
      return;
    }
    const dedupeKey = `${layerSegment}/${partId}`;
    if (seen.has(dedupeKey)) {
      reasons.push(`素材引用[${index}] 与前面的引用重复："${path}"`);
      return;
    }
    seen.add(dedupeKey);
    parts[layerSegment].push(partId);
  });

  if (reasons.length > 0) {
    return { ok: false, reasons };
  }
  return { ok: true, plan: { parts } };
}

/* ------------------------------------------------------------------ *
 * 管线
 * ------------------------------------------------------------------ */

/**
 * 跑一遍渲染管线：配方 → 逐层取部件 → 程序化绘制 → sprite 产物。
 *
 * @param request 渲染请求。
 * @returns 成功 → 产物；失败 → 可读拒收原因（坏配方不抛错）。
 */
export function renderBuildingSprite(request: BuildingSpriteRequest): BuildingSpriteRender {
  const validation = validateBuildingRecipe(request.recipe);
  if (!validation.ok) {
    return { ok: false, reasons: validation.reasons };
  }
  const recipe = validation.recipe;

  const planResult = resolveRecipeLayerPlan(recipe);
  if (!planResult.ok) {
    return { ok: false, reasons: planResult.reasons };
  }
  const plan = planResult.plan;

  const state = request.state ?? 'complete';
  const mode = request.mode ?? 'day';
  const windowLights = request.windowLights ?? [];
  const litWindows = request.litWindows ?? windowLights.length;
  const ownLight = request.ownLight ?? 'progress';
  const seed = request.seed ?? facilitySeed(recipe.id);

  const tokens = WORLD_TIME_TOKENS[mode];
  const variant = variantSpec(recipe.variant);
  const mark = statusMarkFor(state);
  const syntheticRecipe: BuildingRecipeSpec = {
    id: codeRecipeIdForPlan(plan),
    label: `${recipe.kind} · ${recipe.variant}`,
    parts: plan.parts,
  };

  const layers: BuildingSpriteLayerArtifact[] = BUILDING_LAYER_KEYS.map((layer) => {
    const ops = buildLayerOps({
      layer,
      recipe,
      plan,
      variant,
      syntheticRecipe,
      state,
      windowLights,
      litWindows,
      ownLight,
      wallColor: tokens.wall,
      roofColor: tokens.roof,
      glassColor: tokens.windowLight,
      seed,
      mark,
    });
    return { layer, ops, bytes: encodeOps(ops) };
  });

  const visibleLayers = visibleLayersFor(state);
  const visibleOps = layers
    .filter((entry) => visibleLayers.includes(entry.layer))
    .flatMap((entry) => entry.ops);
  const canvas = rasterizeBuildingOps(visibleOps, BUILDING_SPRITE_SIZE, BUILDING_SPRITE_SIZE);

  const artifact: BuildingSpriteArtifact = {
    key: buildingSpriteKey({ recipe, plan, state, mode, windowLights, litWindows, ownLight, seed }),
    recipe,
    width: canvas.width,
    height: canvas.height,
    pixels: canvas.pixels,
    bytes: canvas.pixels,
    visibleLayers,
    layers,
  };
  return { ok: true, artifact };
}

/* ------------------------------------------------------------------ *
 * 产物键
 * ------------------------------------------------------------------ */

/** 参与产物键的渲染输入（内部用）。 */
interface BuildingSpriteKeyInput {
  readonly recipe: BuildingRecipeData;
  readonly plan: BuildingLayerPlan;
  readonly state: BuildingVisualState;
  readonly mode: TimeMode;
  readonly windowLights: readonly WindowLightState[];
  readonly litWindows: number;
  readonly ownLight: WindowLightState;
  readonly seed: number;
}

/**
 * 渲染输入的**规范化文本**（指纹的输入）。
 *
 * why 规范化：同一份配方在不同 JSON 顺序下要得到同一个键 ⇒ 字段与顺序都固定。
 *   ★ 版本号必须在里面 —— 配方版本变 ⇒ 指纹变 ⇒ 键变 ⇒ 旧产物自动作废重算。
 */
export function buildingSpriteCanonicalForm(input: BuildingSpriteKeyInput): string {
  const partLines = BUILDING_LAYER_KEYS.map(
    (layer) => `${layer}=${input.plan.parts[layer].join(',')}`
  );
  return [
    `recipe=${input.recipe.id}`,
    `version=${input.recipe.version}`,
    `variant=${input.recipe.variant}`,
    `kind=${input.recipe.kind}`,
    `parts=${partLines.join('|')}`,
    `state=${input.state}`,
    `mode=${input.mode}`,
    `lights=${input.windowLights.join(',')}`,
    `lit=${input.litWindows}`,
    `own=${input.ownLight}`,
    `seed=${input.seed}`,
    `composer=${BUILDING_COMPOSER_VERSION}`,
  ].join('\n');
}

/**
 * 产物键（三段：配方 id __ 外观指纹 __ 配方版本）。
 *
 * why 版本单独占一段：版本是人读的（要随 timeline 事件留存），
 *   指纹是机器比的（外观变了就变）—— 两段分开，一眼能看出是「换配方版本」还是「换长相」。
 */
export function buildingSpriteKey(input: BuildingSpriteKeyInput): string {
  return [
    sanitizeKeySegment(input.recipe.id),
    textFingerprint(buildingSpriteCanonicalForm(input)),
    sanitizeKeySegment(input.recipe.version),
  ].join('__');
}

/* ------------------------------------------------------------------ *
 * 内部
 * ------------------------------------------------------------------ */

/** 造一层的绘制指令。 */
function buildLayerOps(args: {
  readonly layer: BuildingLayerKey;
  readonly recipe: BuildingRecipeData;
  readonly plan: BuildingLayerPlan;
  readonly variant: ReturnType<typeof variantSpec>;
  readonly syntheticRecipe: BuildingRecipeSpec;
  readonly state: BuildingVisualState;
  readonly windowLights: readonly WindowLightState[];
  readonly litWindows: number;
  readonly ownLight: WindowLightState;
  readonly wallColor: number;
  readonly roofColor: number;
  readonly glassColor: number;
  readonly seed: number;
  readonly mark: ReturnType<typeof statusMarkFor>;
}): readonly BuildingDrawOp[] {
  // 状态件层只画态记号（与合成器同一口径：记号就是态的投影）。
  if (args.layer === 'status') {
    return statusMarkOps(args.mark);
  }
  const context: BuildingPartContext = {
    variant: args.variant,
    recipe: args.syntheticRecipe,
    // 每层一条独立的随机流（与合成器同一套种子口径：facilityId|seed|layer）。
    random: createRandom(facilitySeed(`${args.recipe.id}|${args.seed}|${args.layer}`)),
    windowLights: args.windowLights,
    litWindows: args.litWindows,
    ownLight: args.ownLight,
    wallColor: args.wallColor,
    roofColor: args.roofColor,
    glassColor: args.glassColor,
    windowAlpha: 1,
    mark: args.mark,
  };
  const ops: BuildingDrawOp[] = [];
  for (const partId of args.plan.parts[args.layer]) {
    const part = BUILDING_PART_SPECS[partId];
    if (!part) continue;
    ops.push(...part.draw(context));
  }
  return ops;
}

/** 层键判定（只认登记册的六层）。 */
function isBuildingLayerKey(value: string): value is BuildingLayerKey {
  return (BUILDING_LAYER_KEYS as readonly string[]).includes(value);
}

/**
 * 把层计划折回**代码配方 id**（登记册里的 standard / landmark / yard 三形态）。
 *
 * why 需要折：部件上下文（BuildingPartContext.recipe）的类型是「代码内配方」，
 *   而本管线吃的是「数据文件配方」。折得上的（层计划与某条代码配方逐层相同）
 *   就用它；折不上的用 `standard` 占位。
 *   ★ 诚实记账：**登记册里没有任何部件读 context.recipe**（部件只用 variant / 随机 /
 *     窗光 / 颜色），所以这个字段只用于满足上下文类型，不影响长相 ——
 *     真正决定「这层画哪个部件」的是层计划（parts），不是这个 id。
 *
 * @param plan 层计划。
 */
function codeRecipeIdForPlan(plan: BuildingLayerPlan): BuildingRecipeId {
  const match = BUILDING_RECIPES.find((recipe) =>
    BUILDING_LAYER_KEYS.every(
      (layer) => recipe.parts[layer].join(',') === plan.parts[layer].join(',')
    )
  );
  return match?.id ?? 'standard';
}

/** 画布原点（导出给调用方做坐标换算用；事实源在 building-sprite-raster）。 */
export { BUILDING_SPRITE_ORIGIN, BUILDING_SPRITE_SIZE };
