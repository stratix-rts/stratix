/**
 * 文件职责：**开发包（dev pack）**的内置数据 —— 六种任务类型的「词表 → 设施配方 → 成果查看」映射。
 * 输入/输出：导出 {@link DEV_PROJECT_TYPE_PACK}（{@link ProjectTypePack} 形状的纯数据），
 *   形状逐字段过 `validateProjectTypePack`；本文件**不接线**、不被任何 runtime 引用。
 *
 * 依据：reports/design/task-214/concepts/INTERACTION-LAYER.md §I.3 ①「开发包（dev，内置默认）」表
 *   （:629 起）—— 六映射权威原文：
 *   research→图书馆/资料库→报告渲染；design→画室→图片预览 / 应用内 HTML；
 *   code→机房→应用内 HTML（diff 视图）；test→实验室→报告渲染；review→评审室→报告渲染；
 *   release→发布台/仓库→变更集（怎么看：原文为「—」，**原文未给查看方式，本文件不猜、不给 viewer**）。
 *   形状与校验器以 `src/core/project-pack.ts` 为准（§I.1，两边形核过、对得上）。
 *
 * 硬规则（沿用 schema 层注释里的 why）：
 *   1. 六种 kind 全部进词表；`order` 只是**街区内槽位序**，不是工序先后
 *      （工序链由 dependsOn 自下而上投影，UBIQUITOUS-LANGUAGE.md「依赖投影」）。
 *   2. 每设施给全六层 `BuildingRecipe`（base/wall/opening/roof/dress/state）；`itemId` 空串 = 该层
 *      无素材占位 —— 素材包**许可未核、未下载**（INTERACTION-LAYER「本文未做的事」），所以六层全占位，
 *      不预挂任何美术资产名。
 *   3. viewer 的 `open` 只用 `VIEWER_OPEN_MODES` 里的合法值；**绝不从 prompt 猜任务类型**。
 *   4. core 零依赖：只 import 同目录 `project-pack` 的类型与常量，不碰 task-engine / app / world。
 *
 * 已知口径含糊处（如实记录；`html` 重叠已由路由层裁决，见下）：
 *   - `html` 成果同时被「报告渲染」（research 的 Markdown / HTML 报告）与「应用内 HTML」
 *     （design 的设计稿 HTML）认领 —— §I.3 原文两边都这么写；两个 viewer 的 match 有重叠是
 *     原文的直接后果，**谁优先已由路由层 `resolveViewer` 裁决**（窄认领优先 ⇒ `html` 开成
 *     「应用内 HTML」；`md` / `markdown` 仍开成「报告渲染」）。本文件只提供数据，不改 match。
 *   - release 的成果（变更集）原文「怎么看」为「—」，故不给 viewer；缺省口径按 mime 回落由接线侧处理。
 */

import {
  PACK_BUILDING_LAYERS,
  type BuildingRecipe,
  type FacilityDef,
  type KindDef,
  type LayerPick,
  type PackBuildingLayer,
  type ProjectTypePack,
  type ViewerDef,
} from './project-pack';

/** 开发包 id（§I.3 ①「开发包（`dev`，内置默认）」）。 */
export const DEV_PACK_ID = 'dev';

/**
 * 占位素材层 —— `itemId` 空串 = 该层无素材（schema 层 `LayerPick` 注释的口径）。
 * why 全占位：建筑素材包许可未核、未下载（INTERACTION-LAYER「附：本文未做的事」），
 *   预挂资产名会让读口以为素材存在。等素材单落地再逐层替换。
 */
function placeholderLayers(): Readonly<Record<PackBuildingLayer, LayerPick>> {
  const layers = {} as Record<PackBuildingLayer, LayerPick>;
  for (const layer of PACK_BUILDING_LAYERS) layers[layer] = { itemId: '', variant: '' };
  return layers;
}

/**
 * 一栋设施的配方骨架 —— 占地恒 48（schema 硬校验），anchor / framePx 沿用回落设施的占位姿势
 * （`fallbackFacilityFor`：anchor 全 0、framePx 64×80），素材层全空串占位。
 */
function placeholderRecipe(facilityId: string): BuildingRecipe {
  return {
    packId: DEV_PACK_ID,
    facilityId,
    layers: placeholderLayers(),
    anchor: { doorX: 0, roofY: 0, signX: 0, signY: 0 },
    footprintPx: 48,
    framePx: { w: 64, h: 80 },
  };
}

/**
 * ① 任务类型词表 —— §I.3 ① 开发包表的六行 kind，全部进词表。
 * label 用中文口径（与 schema 层测试里「写代码 / 跑测试」同风格）；icon 不给（原文无此列，不猜）。
 */
const DEV_KINDS: readonly KindDef[] = [
  { kind: 'research', label: '调研' },
  { kind: 'design', label: '设计' },
  { kind: 'code', label: '写代码' },
  { kind: 'test', label: '跑测试' },
  { kind: 'review', label: '评审' },
  { kind: 'release', label: '发布' },
];

/**
 * ② 设施配方 —— 六映射的设施侧。`order` 是**街区内槽位序**（按 §I.3 ① 表行序排 0–5），
 *   **不是工序先后** —— 工序链由 dependsOn 自下而上投影，这里不预置任何顺序语义。
 * 每设施 `servesKinds` 只含自己的 kind（§I.3 ① 表是一 kind 一设施；多对一是接线侧允许的，本包不发明）。
 */
const DEV_FACILITIES: readonly FacilityDef[] = [
  {
    id: 'library',
    label: '图书馆',
    servesKinds: ['research'],
    order: 0,
    slotCapacity: 4,
    recipe: placeholderRecipe('library'),
  },
  {
    id: 'design-studio',
    label: '画室',
    servesKinds: ['design'],
    order: 1,
    slotCapacity: 4,
    recipe: placeholderRecipe('design-studio'),
  },
  {
    id: 'machine-room',
    label: '机房',
    servesKinds: ['code'],
    order: 2,
    slotCapacity: 4,
    recipe: placeholderRecipe('machine-room'),
  },
  {
    id: 'laboratory',
    label: '实验室',
    servesKinds: ['test'],
    order: 3,
    slotCapacity: 4,
    recipe: placeholderRecipe('laboratory'),
  },
  {
    id: 'review-room',
    label: '评审室',
    servesKinds: ['review'],
    order: 4,
    slotCapacity: 4,
    recipe: placeholderRecipe('review-room'),
  },
  {
    id: 'release-dock',
    label: '发布台',
    servesKinds: ['release'],
    order: 5,
    slotCapacity: 4,
    recipe: placeholderRecipe('release-dock'),
  },
];

/**
 * ③ 成果查看 —— §I.3 ① 表「成果类型 / 怎么看」两列的直译：
 *   - 报告渲染（research 的 Markdown / HTML 报告、test 的测试报告、review 的评审意见）；
 *   - 图片预览（design 的设计稿图）；
 *   - 应用内 HTML（design 的设计稿 HTML；code 的源码 diff 走应用内 HTML 的 diff 视图）；
 *   - release 的成果原文「怎么看」为「—」⇒ **不给 viewer**（不猜）。
 * match 的 ext / mime 按成果类型的常规取值给（md/markdown/html/png/…）；原文没列 mime 明细，
 *   这里按通用 MIME 常识填，接线单若要收紧由它裁决。
 *
 * `video-preview` 是 §I.3 ① 表**之外**补上的第四式内置查看器（漫剧 / 教学包会产视频，
 *   原文表没写「怎么看」就等于视频没出口）；`open` 取 `VIEWER_OPEN_MODES` 里的合法值，
 *   match 认常见视频容器（mp4 / webm / mov / m4v / ogv）与其对应 mime。
 */
const DEV_VIEWERS: readonly ViewerDef[] = [
  {
    id: 'report-render',
    label: '报告渲染',
    match: { ext: ['md', 'markdown', 'html'], mime: ['text/markdown', 'text/html'] },
    open: 'report-render',
  },
  {
    id: 'image-preview',
    label: '图片预览',
    match: {
      ext: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'],
      mime: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'],
    },
    open: 'image-preview',
  },
  {
    id: 'video-preview',
    label: '视频预览',
    match: {
      ext: ['mp4', 'webm', 'mov', 'm4v', 'ogv'],
      mime: ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v', 'video/ogg'],
    },
    open: 'video-preview',
  },
  {
    id: 'in-app-html',
    label: '应用内 HTML',
    match: { ext: ['html', 'htm'], mime: ['text/html'] },
    open: 'in-app-html',
  },
  {
    id: 'diff-view',
    label: 'diff 视图',
    match: { ext: ['diff', 'patch'] },
    open: 'in-app-html',
  },
];

/**
 * 开发包（dev pack）—— 内置默认包（§I.3 ①）。纯数据，形状过 `validateProjectTypePack`。
 * 缺省回落（通用工坊）不在这份数据里 —— 归 `defaultProjectTypePack()` / `resolveKindOrFallback`，
 * 本单不动它们。
 */
export const DEV_PROJECT_TYPE_PACK: ProjectTypePack = {
  id: DEV_PACK_ID,
  name: '开发包',
  version: '1',
  kinds: DEV_KINDS,
  facilities: DEV_FACILITIES,
  viewers: DEV_VIEWERS,
};
