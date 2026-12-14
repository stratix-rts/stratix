/**
 * 文件职责：**建筑合成器「配方数据文件」的 schema 与校验器**（D5/D6 口径：配方 = 数据文件）。
 *   权威口径：
 *     1. OWNER-REVIEW-2026-12-14.md §六-② —— 包/配方版本号写进 timeline 事件
 *        （旧时间点按事件携带版本渲染）⇒ 配方**必须带版本号**；
 *     2. docs/UBIQUITOUS-LANGUAGE.md —— 「变体（variant）= 设施类型」；
 *        变体 id 见 src/world/appearance/building-part-registry.ts:241（BuildingVariantId）
 *        与 :289（BUILDING_VARIANTS）。
 *     3. kind 词表两个事实源：
 *        src/core/facility-vocabulary.ts:48（facilityTypeForKind 的合法返回值 = FacilityType）
 *        与 src/core/types.ts:729（AGENT_KINDS 词表）。
 * 输入：一份**未经信任**的配方数据（unknown）。
 * 输出：结构化对象（合法时原样返回）或可读拒收原因数组（不抛裸错）。
 * 禁止事项：
 *   1. 探素材文件是否存在 —— 存在性是**加载层**的 IO 职责；本模块零 IO、纯函数；
 *   2. 改 BUILDING_VARIANTS / BUILDING_RECIPES 的既有数据与类型 —— 本模块只**引用**它们；
 *   3. 接渲染管线 —— 消费接线是后续单；这里只落 schema + 校验器；
 *   4. 新增任务相位取值 —— 本模块与任务相位无关；
 *   5. 在 core 加词表 —— 词表的**定义**留在 core（facility-vocabulary.ts / types.ts），
 *      本模块只**引用**，不另立一份真相。
 *
 * ★ 为什么配方要带版本号（版本必填的由来）：
 *   timeline 事件按「事件携带的版本」渲染旧时间点 —— 同一个配方 id 在不同版本下
 *   可能是不同素材/结构的组合。没有版本号，历史时间点无从还原当时的长相。
 *
 * ★ 与既有 `BuildingRecipeSpec` 的区别（别混）：
 *   building-part-registry.ts:368 的 `BuildingRecipeSpec` = **代码内**的「每层用哪些部件」
 *   （部件组合，靠代码写死，程序化绘制，零外部素材）；
 *   本模块的 `BuildingRecipeData` = **数据文件**里的一条配方（结构 + 素材引用 + kind 词表引用
 *   + 版本号），供项目类型包按需下发。两者形状不同、用途不同，故不共用名字。
 *
 * ★ kind 词表口径（照 SPEC 字面执行，边界写明）：
 *   合法 kind = facilityTypeForKind 的合法返回值（FacilityType：workshop / library /
 *   laboratory / studio）∪ AGENT_KINDS 词表（core 的内置 agent 种类）。
 *   词表**不在本模块另抄一份**：FacilityType 用 `Record<FacilityType, true>` 做编译期
 *   穷举（core 加了新设施类型 ⇒ 本文件编译不过，逼着同步），AGENT_KINDS 直接引 core 的运行时词表。
 */

import type { FacilityType } from '../../core/facility-vocabulary';
import { AGENT_KINDS } from '../../core/types';

import { BUILDING_VARIANTS, type BuildingVariantId } from './building-part-registry';

/* ------------------------------------------------------------------ *
 * 词表
 * ------------------------------------------------------------------ */

/**
 * facilityTypeForKind 的合法返回值（= FacilityType 全集）的运行时清单。
 *
 * why 用 `Record<FacilityType, true>` 而不是一个普通数组：
 *   Record 的键必须**恰好**覆盖 FacilityType 全集 —— core 加了新的设施类型而本文件没跟上，
 *   **编译期就红**（不是运行期悄悄漂移）。这是一份「编译期锁死」的镜像，不是第二份真相。
 */
const FACILITY_TYPE_VALUES: Readonly<Record<FacilityType, true>> = Object.freeze({
  workshop: true,
  library: true,
  laboratory: true,
  studio: true,
});

/**
 * 配方可引用的 kind 词表（facilityTypeForKind 合法返回值 ∪ AGENT_KINDS）。
 *
 * why 显式导出：校验器只做词表裁决，词表本身要能被单测与调用方直接看见、逐项比对。
 */
export const BUILDING_RECIPE_KIND_VOCABULARY: readonly string[] = Object.freeze([
  ...Object.keys(FACILITY_TYPE_VALUES),
  ...AGENT_KINDS,
]);

/** 变体词表（BUILDING_VARIANT id）—— 直接取自登记表，本模块不另抄。 */
export const BUILDING_RECIPE_VARIANT_IDS: readonly BuildingVariantId[] = Object.freeze(
  BUILDING_VARIANTS.map((variant) => variant.id)
);

/** semver 形态（严格语义化版本：major.minor.patch，可带预发布/构建后缀）。 */
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/* ------------------------------------------------------------------ *
 * 类型
 * ------------------------------------------------------------------ */

/** 素材引用（路径形态）。存在性由加载层 IO 校验，本模块只管结构。 */
export interface BuildingRecipeAssetRef {
  /** 相对素材根的路径（如 'body/bodies/male/walk/light.png'）。 */
  readonly path: string;
}

/** 一条配方数据文件条目（= 一栋设施的「怎么造出来」）。 */
export interface BuildingRecipeData {
  /** 配方 id（同一份配方文件内唯一）。 */
  readonly id: string;
  /** 版本号（必填，semver 形态）—— timeline 事件按它还原旧时间点。 */
  readonly version: string;
  /** 变体引用（BUILDING_VARIANT id：tower / hall / annex）。 */
  readonly variant: BuildingVariantId;
  /** kind 词表引用（设施类型词表 ∪ agent 种类词表）。 */
  readonly kind: string;
  /** 素材引用清单（非空）。 */
  readonly assets: readonly BuildingRecipeAssetRef[];
}

/** 单条配方的校验结果。 */
export type BuildingRecipeValidation =
  | {
      /** 合法。 */
      readonly ok: true;
      /** 原样返回的结构化对象（与传入同一引用 —— 校验器不改写、不归一化）。 */
      readonly recipe: BuildingRecipeData;
    }
  | {
      /** 非法。 */
      readonly ok: false;
      /** 可读拒收原因（逐条；空数组不会出现在非法分支）。 */
      readonly reasons: readonly string[];
    };

/** 一组配方的校验结果（额外承担「重复 id」裁决）。 */
export type BuildingRecipeSetValidation =
  | {
      readonly ok: true;
      /** 合法配方（各条原样返回）。 */
      readonly recipes: readonly BuildingRecipeData[];
    }
  | {
      readonly ok: false;
      readonly reasons: readonly string[];
    };

/* ------------------------------------------------------------------ *
 * 校验器
 * ------------------------------------------------------------------ */

/**
 * 校验一条配方（纯函数，零 IO）。
 *
 * @param input 未经信任的配方数据。
 * @returns 合法 → 原样返回结构化对象；非法 → 可读拒收原因数组（不抛错）。
 */
export function validateBuildingRecipe(input: unknown): BuildingRecipeValidation {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, reasons: ['配方必须是对象'] };
  }
  const raw = input as Record<string, unknown>;
  const reasons: string[] = [];

  // id —— 同一份配方文件内唯一（唯一性在集合级校验里裁决）。
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0) {
    reasons.push('配方 id 缺失或为空');
  }

  // version —— 必填 + semver 形态。
  const version = raw.version;
  if (version === undefined || version === null) {
    reasons.push('配方 version 缺失（必填）');
  } else if (typeof version !== 'string') {
    reasons.push('配方 version 必须是字符串');
  } else if (version.trim().length === 0) {
    reasons.push('配方 version 缺失（必填）');
  } else if (!SEMVER_PATTERN.test(version)) {
    reasons.push(`配方 version 不是合法 semver："${version}"`);
  }

  // variant —— 必须是 BUILDING_VARIANT id。
  const variant = raw.variant;
  if (typeof variant !== 'string' || variant.length === 0) {
    reasons.push('配方 variant 缺失');
  } else if (!BUILDING_RECIPE_VARIANT_IDS.includes(variant as BuildingVariantId)) {
    reasons.push(
      `配方 variant 不在变体词表内："${variant}"（合法值：${BUILDING_RECIPE_VARIANT_IDS.join(' / ')}）`
    );
  }

  // kind —— 必须在词表内（facilityTypeForKind 合法返回值 ∪ AGENT_KINDS）。
  const kind = raw.kind;
  if (typeof kind !== 'string' || kind.length === 0) {
    reasons.push('配方 kind 缺失（kind 词表引用必填）');
  } else if (!BUILDING_RECIPE_KIND_VOCABULARY.includes(kind)) {
    reasons.push(
      `配方 kind 超词表："${kind}"（合法值：${BUILDING_RECIPE_KIND_VOCABULARY.join(' / ')}）`
    );
  }

  // assets —— 素材引用清单非空 + 每条路径形态合法（存在性不在本模块职责内）。
  const assets = raw.assets;
  if (!Array.isArray(assets)) {
    reasons.push('配方 assets 缺失或不是数组');
  } else if (assets.length === 0) {
    reasons.push('配方 assets 为空（素材引用清单不得为空）');
  } else {
    assets.forEach((asset, index) => {
      if (typeof asset !== 'object' || asset === null || Array.isArray(asset)) {
        reasons.push(`素材引用[${index}] 必须是对象`);
        return;
      }
      const path = (asset as Record<string, unknown>).path;
      if (typeof path !== 'string' || path.trim().length === 0) {
        reasons.push(`素材引用[${index}] path 缺失或为空`);
        return;
      }
      if (!isRelativeAssetPath(path)) {
        reasons.push(
          `素材引用[${index}] path 不是相对路径形态："${path}"（禁绝对路径 / 协议头 / 越级 ..）`
        );
      }
    });
  }

  if (reasons.length > 0) {
    return { ok: false, reasons };
  }
  // 原样返回：同一引用，不改写、不归一化。
  return { ok: true, recipe: input as BuildingRecipeData };
}

/**
 * 校验一组配方（纯函数，零 IO）—— 额外承担「重复 id」裁决。
 *
 * @param inputs 未经信任的配方数据数组。
 * @returns 合法 → 各条原样返回；非法 → 可读拒收原因数组。
 */
export function validateBuildingRecipeSet(inputs: readonly unknown[]): BuildingRecipeSetValidation {
  const reasons: string[] = [];
  const recipes: BuildingRecipeData[] = [];
  const firstIndexById = new Map<string, number>();

  inputs.forEach((input, index) => {
    const result = validateBuildingRecipe(input);
    if (!result.ok) {
      for (const reason of result.reasons) {
        reasons.push(`第 ${index} 项：${reason}`);
      }
      return;
    }
    const id = result.recipe.id;
    const firstIndex = firstIndexById.get(id);
    if (firstIndex !== undefined) {
      reasons.push(`第 ${index} 项与第 ${firstIndex} 项配方 id 重复："${id}"`);
      return;
    }
    firstIndexById.set(id, index);
    recipes.push(result.recipe);
  });

  if (reasons.length > 0) {
    return { ok: false, reasons };
  }
  return { ok: true, recipes };
}

/* ------------------------------------------------------------------ *
 * 内部
 * ------------------------------------------------------------------ */

/**
 * 素材路径形态判定（相对路径、无协议头、无越级）。
 *
 * why 这里只判**形态**：文件在不在是加载层 IO 的事，校验器不碰文件系统。
 */
function isRelativeAssetPath(path: string): boolean {
  if (path !== path.trim()) return false;
  if (path.length === 0) return false;
  if (path.startsWith('/')) return false;
  if (path.includes('\\')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(path)) return false;
  if (path.split('/').includes('..')) return false;
  return true;
}
