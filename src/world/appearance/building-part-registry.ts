/**
 * 文件职责：**静态设施部件登记**（建筑合成器的部件表）—— 六层 × 变体 × 配方。
 *   依据 OWNER-REVIEW-2026-12-14.md §二十三：设施外观由包配方决定，
 *   任务相位不决定可见层、窗色、施工件或状态记号。
 * 输入：无（常量表 + 纯函数）。
 * 输出：层序表 / 变体（设施类型）表 / 配方（部件组合）表 / 部件目录。
 * 禁止事项：
 *   1. import phaser —— 登记册是**纯数据**；绘制由合成器出「绘制指令」，渲染层落笔
 *      （world 层零 DOM，也零渲染引擎依赖）；
 *   2. 存素材路径 —— 建筑部件全部**程序化占位**（纯代码绘制），不引外部素材；
 *   3. 在这里判任务状态 —— 登记册只描述静态设施部件，不接收任务相位。
 *
 * ★ 六层（base / wall / openings / roof / accessory / status）只定义叠放次序；
 *   实际可见层完全由配方的部件清单决定，空层不显示。
 *
 * ★ 变体 × 配方 × 种子 各管一段（照搬人物合成器的「部位 × 变体 × 随机化」三段式）：
 *   变体（variant）= **设施类型**（图书馆 / 机房 / 实验室 / 画室 / 广场 / 仓库）→ 决定**几何**；
 *   配方（recipe）= **部件组合**（这一层用哪些部件）→ 决定**长相**；
 *   种子（seed）  = 确定性随机 → 决定**细节**（测量桩、屋檐齿数、天线高度…）。
 *
 * ★ 植被与地面 tile（@since task_1797628041597_1，LPC 环境③）：
 *   地面 tile（草地 / 土路 / 石板 / 水岸）与植被（圆润树冠乔木 / 草丛花簇）
 *   **不另立一套合成器** —— 它们就是本目录里的部件（配方每层挑的那些东西），
 *   生成逻辑在 scenery-generators.ts；owner 2026-12-15 §二十九「配色补充·范围扩展」
 *   的落地位置写的就是「建筑合成器配方体系扩展植被与地面 tile 生成器」。
 */

import { SCENERY_PARTS } from './scenery-generators';

/**
 * 建筑层键（六层）。
 *
 * why 用英文键 + 中文标签：键进缓存键与单测断言（英文好打），标签给人看（中文好读）。
 */
export type BuildingLayerKey =
  /** 基座：地块台面（框线 + 四角角块 + 围挡）。 */
  | 'base'
  /** 墙体：楼身实体。 */
  | 'wall'
  /** 门窗：固定窗阵，颜色只随昼夜环境色变化。 */
  | 'openings'
  /** 屋顶：屋顶帽、天线与环境色塔灯。 */
  | 'roof'
  /** 附属物：配方选择的静态附属设施。 */
  | 'accessory'
  /** 状态件：可选静态记号层；默认配方为空。 */
  | 'status';

/**
 * 绘制指令（合成器产物 → 渲染层落笔）。
 *
 * why 自带指令集而不是直接调 Phaser：合成器在 world/appearance（零 DOM、零渲染引擎），
 *   渲染层（objects/building-layer.ts）把指令翻译成 Graphics 调用 —— 同一条指令两处都能画
 *   （Phaser 的 Graphics 与本仓的像素光栅器），于是「四窗色两两可辨」这类断言能在单测里跑。
 */
export type BuildingDrawOp =
  /** 实心矩形。 */
  | {
      readonly kind: 'fillRect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly color: number;
      readonly alpha: number;
    }
  /** 描边矩形。 */
  | {
      readonly kind: 'strokeRect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly color: number;
      readonly alpha: number;
      readonly lineWidth: number;
    }
  /** 实心圆。 */
  | {
      readonly kind: 'fillCircle';
      readonly x: number;
      readonly y: number;
      readonly radius: number;
      readonly color: number;
      readonly alpha: number;
    }
  /** 线段。 */
  | {
      readonly kind: 'line';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly color: number;
      readonly alpha: number;
      readonly lineWidth: number;
    };

/** 层序表的一项。 */
export interface BuildingLayerSpec {
  /** 层键。 */
  readonly key: BuildingLayerKey;
  /** 层的中文名（基座 / 墙体 / 门窗 / 屋顶 / 附属物 / 状态件）。 */
  readonly label: string;
  /** 叠放次序（小的先画 = 压在底下）。 */
  readonly z: number;
}

/**
 * 六层的层序表（叠放次序 = 基座 → 墙体 → 门窗 → 屋顶 → 附属物 → 状态件）。
 *
 * why 状态件排最后：配方若选择静态记号，应压在最上面才看得见；
 *   附属物排在屋顶之上，保持既有六层叠放契约。
 */
export const BUILDING_LAYERS: readonly BuildingLayerSpec[] = Object.freeze([
  { key: 'base', label: '基座', z: 0 },
  { key: 'wall', label: '墙体', z: 1 },
  { key: 'openings', label: '门窗', z: 2 },
  { key: 'roof', label: '屋顶', z: 3 },
  { key: 'accessory', label: '附属物', z: 4 },
  { key: 'status', label: '状态件', z: 5 },
]);

/** 层键列表（按层序）。 */
export const BUILDING_LAYER_KEYS: readonly BuildingLayerKey[] = Object.freeze(
  BUILDING_LAYERS.map((layer) => layer.key)
);

/** 配方实际使用的层就是可见层；空层不占显示节点。 */
export function visibleLayersForRecipe(
  parts: Readonly<Record<BuildingLayerKey, readonly string[]>>
): readonly BuildingLayerKey[] {
  return BUILDING_LAYER_KEYS.filter((layer) => parts[layer].length > 0);
}

/** 设施变体（类型）。 */
export type BuildingVariantId =
  /** 塔楼（默认形制）。 */
  | 'tower'
  /** 厂房 / 仓库（宽体平顶）。 */
  | 'hall'
  /** 附属用房（小体：机房 / 画室 / 实验室）。 */
  | 'annex';

/** 变体的一项（= 一类设施的几何口径）。 */
export interface BuildingVariantSpec {
  /** 变体键。 */
  readonly id: BuildingVariantId;
  /** 变体中文名。 */
  readonly label: string;
  /** 楼身宽（px，相对建筑中心）。 */
  readonly bodyWidth: number;
  /** 楼身高（px）。 */
  readonly bodyHeight: number;
  /** 楼身下沿 y（px，相对中心；恒为 +24 —— 建筑占地 48px 见方）。 */
  readonly bodyBottom: number;
  /** 窗位列的 x 偏移（px，相对中心）。 */
  readonly windowColumns: readonly number[];
  /** 首行窗的 y 偏移（px，相对中心）。 */
  readonly windowFirstRowY: number;
  /** 行间距（px）。 */
  readonly windowRowStep: number;
  /** 窗子边长（px）。 */
  readonly windowSize: number;
  /** 屋顶帽宽（px）。 */
  readonly roofWidth: number;
  /** 屋顶帽高（px）。 */
  readonly roofHeight: number;
  /** 屋顶帽上沿 y（px，相对中心）。 */
  readonly roofTop: number;
  /** 塔灯的 y（px，相对中心）。 */
  readonly lampY: number;
  /** 塔灯半径（px）。 */
  readonly lampRadius: number;
}

/**
 * 变体表（SYNTHESIS §1 的设施类型：图书馆 / 机房 / 实验室 / 画室 / 广场 / 仓库 ——
 *   这里先落三种**形制**：几何不同、语义标签按设施类型再分）。
 *
 * why 形制而非直接六种设施各画一套：R4（粗糙版）先把「体量差异」做出来 ——
 *   宽体厂房 / 高瘦塔楼 / 小附属房，三种轮廓足以让街区不再是一排一模一样的方块；
 *   六种设施的具体外观留到后续版本按同一套变体口径扩。
 */
export const BUILDING_VARIANTS: readonly BuildingVariantSpec[] = Object.freeze([
  {
    id: 'tower',
    label: '塔楼',
    bodyWidth: 36,
    bodyHeight: 64,
    bodyBottom: 24,
    windowColumns: Object.freeze([-14, 6]),
    windowFirstRowY: -30,
    windowRowStep: 16,
    windowSize: 8,
    roofWidth: 24,
    roofHeight: 8,
    roofTop: -48,
    lampY: -54,
    lampRadius: 3,
  },
  {
    id: 'hall',
    label: '厂房',
    bodyWidth: 44,
    bodyHeight: 52,
    bodyBottom: 24,
    windowColumns: Object.freeze([-16, -2, 12]),
    windowFirstRowY: -18,
    windowRowStep: 14,
    windowSize: 8,
    roofWidth: 48,
    roofHeight: 6,
    roofTop: -34,
    lampY: -40,
    lampRadius: 3,
  },
  {
    id: 'annex',
    label: '附属用房',
    bodyWidth: 28,
    bodyHeight: 48,
    bodyBottom: 24,
    windowColumns: Object.freeze([-8, 2]),
    windowFirstRowY: -16,
    windowRowStep: 10,
    windowSize: 6,
    roofWidth: 32,
    roofHeight: 6,
    roofTop: -30,
    lampY: -36,
    lampRadius: 2.5,
  },
]);

/** 变体键 → 规格。 */
export const BUILDING_VARIANT_SPECS: Readonly<Record<BuildingVariantId, BuildingVariantSpec>> =
  Object.freeze(
    Object.fromEntries(BUILDING_VARIANTS.map((variant) => [variant.id, variant])) as Record<
      BuildingVariantId,
      BuildingVariantSpec
    >
  );

/**
 * 取变体规格。
 *
 * @param id 变体键。
 */
export function variantSpec(id: BuildingVariantId): BuildingVariantSpec {
  return BUILDING_VARIANT_SPECS[id];
}

/** 合成配方（= 每层用哪些部件）。 */
export type BuildingRecipeId =
  /** 标准：地块 + 楼身 + 窗 + 屋顶帽。 */
  | 'standard'
  /** 地标：加围挡与天线（街区里的地标楼）。 */
  | 'landmark'
  /** 场院：加围挡（带院子的设施）。 */
  | 'yard';

/** 配方的一项（= 各层的部件 id 清单）。 */
export interface BuildingRecipeSpec {
  /** 配方键。 */
  readonly id: BuildingRecipeId;
  /** 配方中文名。 */
  readonly label: string;
  /** 每层用的部件 id（层键 → 部件 id 列表）。 */
  readonly parts: Readonly<Record<BuildingLayerKey, readonly string[]>>;
}

/** 配方表。 */
export const BUILDING_RECIPES: readonly BuildingRecipeSpec[] = Object.freeze([
  {
    id: 'standard',
    label: '标准',
    parts: Object.freeze({
      base: Object.freeze(['base.plot']),
      wall: Object.freeze(['wall.shell']),
      openings: Object.freeze(['openings.grid']),
      roof: Object.freeze(['roof.cap']),
      accessory: Object.freeze([]),
      status: Object.freeze([]),
    }),
  },
  {
    id: 'landmark',
    label: '地标',
    parts: Object.freeze({
      base: Object.freeze(['base.plot', 'base.fence']),
      wall: Object.freeze(['wall.shell']),
      openings: Object.freeze(['openings.grid']),
      roof: Object.freeze(['roof.cap', 'roof.antenna']),
      accessory: Object.freeze([]),
      status: Object.freeze([]),
    }),
  },
  {
    id: 'yard',
    label: '场院',
    parts: Object.freeze({
      base: Object.freeze(['base.plot', 'base.fence']),
      wall: Object.freeze(['wall.shell']),
      openings: Object.freeze(['openings.grid']),
      roof: Object.freeze(['roof.cap']),
      accessory: Object.freeze([]),
      status: Object.freeze([]),
    }),
  },
]);

/** 配方键 → 规格。 */
export const BUILDING_RECIPE_SPECS: Readonly<Record<BuildingRecipeId, BuildingRecipeSpec>> =
  Object.freeze(
    Object.fromEntries(BUILDING_RECIPES.map((recipe) => [recipe.id, recipe])) as Record<
      BuildingRecipeId,
      BuildingRecipeSpec
    >
  );

/**
 * 取配方规格。
 *
 * @param id 配方键。
 */
export function recipeSpec(id: BuildingRecipeId): BuildingRecipeSpec {
  return BUILDING_RECIPE_SPECS[id];
}

/**
 * 窗位上限（一栋设施固定绘制六扇环境色窗）。
 *
 * why 6：沿用既有 48px 设施几何与工序槽上限，任务数量不再决定窗数或窗色。
 */
export const BUILDING_MAX_SLOTS = 6;

/**
 * 合成上下文（部件绘制时能拿到的一切）。
 *
 * why 用上下文对象而不是一堆位置参数：部件多了以后位置参数会串位；
 *   上下文是**具名**的（窗光从哪来、墙色从哪来），改字段不会静默串错。
 */
export interface BuildingPartContext {
  /** 变体几何。 */
  readonly variant: BuildingVariantSpec;
  /** 配方（部件组合）。 */
  readonly recipe: BuildingRecipeSpec;
  /** 确定性随机源（同一种子恒定产出同一串数）。 */
  readonly random: () => number;
  /** 墙色（昼夜 token 的 wall）。 */
  readonly wallColor: number;
  /** 顶色（昼夜 token 的 roof）。 */
  readonly roofColor: number;
  /** 窗玻璃与屋顶灯的环境色（只随昼夜 token 变化）。 */
  readonly glassColor: number;
}

/** 部件目录的一项（= 一个程序化占位部件）。 */
export interface BuildingPart {
  /** 部件 id。 */
  readonly id: string;
  /** 所属层。 */
  readonly layer: BuildingLayerKey;
  /** 部件中文名。 */
  readonly label: string;
  /** 程序化绘制（纯代码，不引外部素材）。 */
  readonly draw: (context: BuildingPartContext) => readonly BuildingDrawOp[];
}

/**
 * 部件目录（**程序化占位**：全部由代码画，不引外部素材、不调 ComfyUI）。
 *
 * why 部件与层分开：层是「叠放次序 + 可见性」，部件是「画什么」——
 *   配方（recipe）就是「每层挑哪些部件」的清单，于是「变体 × 配方」两组正交轴才咬得上。
 *
 * ★ 尾部并入植被与地面 tile 部件（scenery-generators.ts）：
 *   同一份目录 = 同一份配方参数化面 —— 地面 tile 挂 `base`（地块台面），
 *   植被挂 `accessory`（压在基座与墙体之上，俯视里树在前），**不新增层**。
 */
export const BUILDING_PARTS: readonly BuildingPart[] = Object.freeze([
  {
    id: 'base.plot',
    layer: 'base',
    label: '地块台面',
    draw: (context) => {
      const half = 24;
      const color = BUILDING_PLOT_COLOR;
      const ops: BuildingDrawOp[] = [
        {
          kind: 'strokeRect',
          x: -half,
          y: -half,
          width: half * 2,
          height: half * 2,
          color,
          alpha: 0.9,
          lineWidth: 2,
        },
      ];
      const corner = 10;
      for (const [x, y] of [
        [-half, -half],
        [half - corner, -half],
        [-half, half - 3],
        [half - corner, half - 3],
      ] as const) {
        ops.push({ kind: 'fillRect', x, y, width: corner, height: 3, color, alpha: 0.9 });
      }
      // 测量标记（种子决定数量与位置）：让同一片地上的楼各不相同。
      const marks = 1 + Math.floor(context.random() * 3);
      for (let index = 0; index < marks; index += 1) {
        const x = Math.round((context.random() * 2 - 1) * (half - 12));
        const y = Math.round((context.random() * 2 - 1) * (half - 12));
        ops.push({ kind: 'fillRect', x, y, width: 3, height: 3, color, alpha: 0.55 });
      }
      return ops;
    },
  },
  {
    id: 'base.fence',
    layer: 'base',
    label: '院墙',
    draw: (context) => {
      const half = 24;
      const ops: BuildingDrawOp[] = [];
      const dashes = 4 + Math.floor(context.random() * 3);
      for (let index = 0; index < dashes; index += 1) {
        const x = -half + 4 + index * 8;
        ops.push({
          kind: 'fillRect',
          x,
          y: half - 6,
          width: 5,
          height: 2,
          color: BUILDING_PLOT_COLOR,
          alpha: 0.45,
        });
      }
      return ops;
    },
  },
  {
    id: 'wall.shell',
    layer: 'wall',
    label: '楼身',
    draw: (context) => {
      const variant = context.variant;
      const top = variant.bodyBottom - variant.bodyHeight;
      const ops: BuildingDrawOp[] = [
        {
          kind: 'fillRect',
          x: -variant.bodyWidth / 2,
          y: top,
          width: variant.bodyWidth,
          height: variant.bodyHeight,
          color: context.wallColor,
          alpha: 0.92,
        },
      ];
      // 腰线（种子决定高度与粗细）：同一形制的楼也不是一个模子。
      const bandY = top + 8 + Math.floor(context.random() * Math.max(1, variant.bodyHeight - 24));
      ops.push({
        kind: 'fillRect',
        x: -variant.bodyWidth / 2,
        y: bandY,
        width: variant.bodyWidth,
        height: 2,
        color: context.wallColor,
        alpha: 0.62,
      });
      return ops;
    },
  },
  {
    id: 'openings.grid',
    layer: 'openings',
    label: '窗阵',
    draw: (context) => {
      const variant = context.variant;
      const ops: BuildingDrawOp[] = [];
      for (let index = 0; index < BUILDING_MAX_SLOTS; index += 1) {
        const column = index % variant.windowColumns.length;
        const row = Math.floor(index / variant.windowColumns.length);
        ops.push({
          kind: 'fillRect',
          x: variant.windowColumns[column],
          y: variant.windowFirstRowY + row * variant.windowRowStep,
          width: variant.windowSize,
          height: variant.windowSize,
          color: context.glassColor,
          alpha: 1,
        });
      }
      return ops;
    },
  },
  {
    id: 'roof.cap',
    layer: 'roof',
    label: '屋顶帽',
    draw: (context) => {
      const variant = context.variant;
      const ops: BuildingDrawOp[] = [
        {
          kind: 'fillRect',
          x: -variant.roofWidth / 2,
          y: variant.roofTop,
          width: variant.roofWidth,
          height: variant.roofHeight,
          color: context.roofColor,
          alpha: 1,
        },
      ];
      ops.push({
        kind: 'fillCircle',
        x: 0,
        y: variant.lampY,
        radius: variant.lampRadius,
        color: context.glassColor,
        alpha: 1,
      });
      return ops;
    },
  },
  {
    id: 'roof.antenna',
    layer: 'roof',
    label: '天线',
    draw: (context) => {
      const variant = context.variant;
      const height = 6 + Math.round(context.random() * 6);
      return [
        {
          kind: 'line',
          x1: 0,
          y1: variant.roofTop,
          x2: 0,
          y2: variant.roofTop - height,
          color: context.roofColor,
          alpha: 0.9,
          lineWidth: 1,
        },
      ];
    },
  },
  {
    id: 'accessory.scaffold',
    layer: 'accessory',
    label: '脚手架',
    draw: (_context) => {
      const half = 24;
      const color = BUILDING_SCAFFOLD_COLOR;
      const ops: BuildingDrawOp[] = [
        {
          kind: 'strokeRect',
          x: -half,
          y: -half,
          width: half * 2,
          height: half * 2,
          color,
          alpha: 0.85,
          lineWidth: 2,
        },
        {
          kind: 'line',
          x1: -half,
          y1: -half,
          x2: half,
          y2: half,
          color,
          alpha: 0.5,
          lineWidth: 1,
        },
        {
          kind: 'line',
          x1: half,
          y1: -half,
          x2: -half,
          y2: half,
          color,
          alpha: 0.5,
          lineWidth: 1,
        },
        {
          kind: 'line',
          x1: -half,
          y1: -half - 6,
          x2: half,
          y2: -half - 6,
          color,
          alpha: 0.85,
          lineWidth: 2,
        },
      ];
      return ops;
    },
  },
  // —— 植被与地面 tile（LPC 环境③ · task_1797628041597_1）——
  // 生成逻辑在 scenery-generators.ts；这里只把它们**并进既有部件目录** ——
  // 配方体系里「每层挑哪些部件」的清单因此多出地面与植被两族。
  ...SCENERY_PARTS,
]);

/** 部件 id → 部件。 */
export const BUILDING_PART_SPECS: Readonly<Record<string, BuildingPart>> = Object.freeze(
  Object.fromEntries(BUILDING_PARTS.map((part) => [part.id, part]))
);

/**
 * 部件中文名。
 *
 * @param id 部件 id。
 */
export function partLabel(id: string): string {
  return BUILDING_PART_SPECS[id]?.label ?? id;
}

/**
 * 地块台面色（中性灰 —— 与既有地基框同色，不另抄一份色值真相）。
 *
 * why 写在登记册而不是从 theme 取：这块是**建筑自身的构件色**（不是语义色），
 *   与既有实现的「地基框 = 兜底灰」同值，合成器与渲染层共用一处。
 */
export const BUILDING_PLOT_COLOR = 0x94a3b8;

/** 脚手架色（进度琥珀 —— 与既有脚手架同色：施工 = 推进档）。 */
export const BUILDING_SCAFFOLD_COLOR = 0xf0a020;

/*
 * 窗光四态的色值：**只从 world/theme 门面取**，登记册里不再另起一份同名导出。
 *
 * why：契约名 `WINDOW_LIGHT_COLORS` 的唯一事实源在 core/theme/visual-spec.ts（十六进制字符串），
 *   world 侧的数字色版本叫 `WORLD_WINDOW_LIGHT_COLORS`（同门面转出）——
 *   这里再导出一次同名的「数字色 WINDOW_LIGHT_COLORS」就是第二处同名定义（LAW-5），
 *   而且同名不同值（字符串 vs 数字）比改名更容易漂移。故本文件一律用带 WORLD_ 前缀的数字色表。
 */

