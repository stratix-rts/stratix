/**
 * 文件职责：**建筑烘焙缓存键** —— 「设施标识 + 变体/配方/种子 + 合成器版本号」三要素。
 *   方案来源：reports/design/task-214/concepts/SYNTHESIS.md §1
 *     （建筑合成器照搬人物合成器：character-composer.ts / part-registry.ts / bake-cache-key.ts）。
 * 输入：设施 id + 变体 + 配方 + 确定性种子（+ 可选版本号）。
 * 输出：缓存键字符串 + 外观指纹（变体 × 配方 × 种子的指纹）。
 * 禁止事项：
 *   1. 碰 DOM / 文件系统 —— 本模块是**纯函数**；
 *   2. 把「变体 / 配方 / 种子」简化掉 —— 三者任一改 ⇒ 像素不同 ⇒ 键必须变
 *      （少算一项 = 换了种子还吃旧图，画面上是另一栋楼）；
 *   3. 引入 npm 依赖 —— 指纹复用 bake-cache-key.ts 的两路哈希（同一套 key 规则）。
 *
 * ★ 为什么键要三要素齐（与人物合成器同一套理由）：
 *   - **设施标识**：缓存是「某栋设施的那几层」，不同设施各自一份（互不覆盖）；
 *   - **变体 × 配方 × 种子**：同一设施换形制 / 换部件组合 / 换种子 ⇒ 键变 ⇒ 旧产物自动作废；
 *   - **合成器版本号**：合成逻辑升级 ⇒ 键变 ⇒ 旧产物自动作废
 *     （否则合成器的 bug 会被烤进缓存里永久存活）。
 */

import { sanitizeKeySegment, textFingerprint } from './bake-cache-key';
import {
  BUILDING_COMPOSER_VERSION,
  BUILDING_COMPOSER_VERSION_SOURCE_FILES,
} from './building-composer-version';
import type { BuildingRecipeId, BuildingVariantId } from './building-part-registry';

/**
 * 缓存键输入（三要素）。
 */
export interface BuildingBakeKeyInput {
  /** 设施标识（= 建筑 id = 任务 id）。 */
  readonly facilityId: string;
  /** 变体（设施类型 → 几何）。 */
  readonly variant: BuildingVariantId;
  /** 配方（部件组合）。 */
  readonly recipe: BuildingRecipeId;
  /** 确定性种子（同种子 ⇒ 同像素）。 */
  readonly seed: number;
  /** 包配方身份与版本签名（有包配方时必给）。 */
  readonly recipeSignature?: string;
  /** 合成器版本号（缺省 = 当前 BUILDING_COMPOSER_VERSION）。 */
  readonly composerVersion?: string;
}

/**
 * 外观的**规范化文本**（指纹的输入）。
 *
 * why 要规范化：缓存键需要跨调用稳定的文本输入，而不是依赖对象序列化细节。
 *   规范化 = 固定字段与固定顺序，于是「同样的配置」永远同一个串。
 */
export function buildingCanonicalForm(input: BuildingBakeKeyInput): string {
  return [
    `variant=${input.variant}`,
    `recipe=${input.recipe}`,
    `recipeSignature=${input.recipeSignature ?? ''}`,
    `seed=${input.seed}`,
  ].join('\n');
}

/**
 * 外观指纹（16 位十六进制）—— 变体 × 配方 × 种子的指纹。
 *
 * why 复用 textFingerprint：与人物外观指纹**同一套 key 规则**（两路 32 位哈希拼 16 位十六进制），
 *   两边的碰撞概率与可读性一致，排查问题时也能用同一把尺子。
 */
export function buildingFingerprint(input: BuildingBakeKeyInput): string {
  return textFingerprint(buildingCanonicalForm(input));
}

/**
 * 缓存键（三要素拼一个串）。
 *
 * 格式：`<设施段>__<外观指纹>__<版本段>`（与人物侧同格式：双下划线分隔三段）。
 */
export function buildingBakeKey(input: BuildingBakeKeyInput): string {
  const version = input.composerVersion ?? BUILDING_COMPOSER_VERSION;
  return [
    sanitizeKeySegment(input.facilityId),
    buildingFingerprint(input),
    sanitizeKeySegment(version),
  ].join('__');
}

/**
 * 层键（缓存键的第四段用：层是独立产物，各层各有一份缓存）。
 *
 * why 层也要进键：六层各自烘焙（切态只改可见层集合），层的产物按
 *   「设施 + 外观 + 版本 + 层」分别缓存 —— 否则切态就得重烘全部六层（就没法增量了）。
 */
export function buildingLayerKey(input: BuildingBakeKeyInput, layer: string): string {
  return `${buildingBakeKey(input)}__${sanitizeKeySegment(layer)}`;
}

/** 版本号与源码清单从这里再导出（调用方只 import 本模块即可拿到全套）。 */
export { BUILDING_COMPOSER_VERSION, BUILDING_COMPOSER_VERSION_SOURCE_FILES };
