/**
 * 文件职责：**建筑合成器版本号** —— 建筑烘焙缓存键的第三要素。
 *   权威定义：docs/DESIGN-asset-pipelines.md §2.2 纪律 1
 *   （缓存键 = 设施标识 + 外观 + Composer 版本号；版本变 ⇒ 旧产物自动失效重烘）。
 *   设计取舍与依据见 docs/DESIGN-asset-pipelines.md §2.1 / §2.2。
 * 输入：无（常量 + 常量表）。
 * 输出：BUILDING_COMPOSER_VERSION（版本号字符串）+ 参与源码哈希的文件清单。
 * 禁止事项：
 *   1. 在运行时算哈希 —— 本文件要进渲染层 bundle，不能 import fs / crypto；
 *      哈希**离线**算（见 __tests__/helpers/composer-version-hash.ts 的 computeSourceHash），
 *      本文件只**声明**当前值；两者不一致时那条单测会红 ——
 *      这正是「改了合成器却忘了失效缓存」被自动拦下的执行机制。
 *   2. 与人物侧的 COMPOSER_VERSION 混用 —— 两套合成器各有各的产物，
 *      版本号各自 bump（人物侧的 bump 不该让建筑侧的缓存全废，反之亦然）。
 *
 * ★ 版本号格式：`r<手工位>-<源码哈希前 8 位>`（与人物侧同一套格式，理由见 composer-version.ts）：
 *   手工位给**素材/形制升级**用，源码哈希给**合成逻辑升级**用。
 */

export const BUILDING_COMPOSER_VERSION = 'r1-c6208f72';

/**
 * 参与源码哈希的建筑合成器源码文件（相对本目录，顺序固定）。
 *
 * why 只这三份：它们决定**同一份配置合成出来的像素**
 *   （层的内容 / 缓存键的拼法 / 登记册的常量表）。
 * why 顺序固定：哈希与拼接顺序有关；固定顺序让「同样的源码永远同一个版本号」成立。
 */
export const BUILDING_COMPOSER_VERSION_SOURCE_FILES = [
  'building-composer.ts',
  'building-part-registry.ts',
  'building-bake-cache-key.ts',
] as const;
