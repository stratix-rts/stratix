# GBA 画风调色盘 —— 主盘 32 色 · 场景子盘 · 借鉴清单

> **状态**：v2（2026-12-19，task_1797628041597_1「LPC 环境③」扩植被/地面两张子盘 + 增生成器许可台账；
> v1 于 2026-12-16 由 task_1797423991219_21 / mission_1797422138564_15 落仓）
> **性质**：色值与借鉴来源的**成文口径**（配套成文法：[PIXEL-CONSTITUTION.md](PIXEL-CONSTITUTION.md)「画风五纪律」章）
> **事实源**：`src/core/theme/pixel-palette.ts`（叶子常量）→ 单一出口 `src/core/theme/visual-spec.ts`
> → world 门面 `src/world/pixel-constitution.ts`（数字色换算）
> **色卡**：[reports/design/palette-cards/](../reports/design/palette-cards/)（脚本产出：
> `scripts/generate-palette-cards.ts`，改主盘后重跑即更新）
> **术语**：按 [UBIQUITOUS-LANGUAGE.md](UBIQUITOUS-LANGUAGE.md)；行文不出现「那个页面/这个面板」式指代。

---

## 0. 一句话口径

**画面上只能有 32 种颜色**（主盘），场景另立三张子盘（建筑 / 植被 / 地面），
子盘里的每一个色都必须来自主盘 —— 场景可以换，**颜色不许自己长出来**。

## 1. 主盘 32 色（宝石系自然色）

| # | 色键 | 色值 | 中文名 | 语义角色 |
|---|------|------|--------|----------|
| 1 | `voidBlack` | `#000000` | 墨影 | shadow |
| 2 | `nightSlate` | `#1b1d34` | 夜岩 | shadow |
| 3 | `deepIndigo` | `#292f65` | 深靛 | shadow |
| 4 | `duskViolet` | `#635d96` | 暮紫 | stone |
| 5 | `clay` | `#cdbbab` | 陶土 | stone |
| 6 | `snow` | `#fcfcfc` | 雪白 | highlight |
| 7 | `morningMist` | `#c4c7ee` | 晨雾 | highlight |
| 8 | `amethyst` | `#9a8fe0` | 紫晶 | accent |
| 9 | `violetGem` | `#8056d4` | 紫宝 | accent |
| 10 | `violetWood` | `#5a3b96` | 紫檀 | timber |
| 11 | `sapphire` | `#5069e4` | 宝蓝 | water |
| 12 | `abyssBlue` | `#2e44ae` | 深蓝 | water |
| 13 | `skyBlue` | `#589ffc` | 晴蓝 | sky |
| 14 | `shallows` | `#7be1f6` | 浅滩 | sky |
| 15 | `wine` | `#964968` | 酒红 | accent |
| 16 | `rose` | `#cf5d8b` | 蔷薇 | accent |
| 17 | `mauve` | `#a759b9` | 藕紫 | accent |
| 18 | `dustyRose` | `#a6858f` | 灰玫 | stone |
| 19 | `brick` | `#b2696f` | 陶红 | stone |
| 20 | `coral` | `#dd867d` | 珊瑚 | stone |
| 21 | `sakura` | `#ffbae1` | 樱粉 | accent |
| 22 | `orchid` | `#e687c5` | 兰紫 | flora |
| 23 | `honey` | `#ffe3ae` | 蜜光 | highlight |
| 24 | `sunGold` | `#f6c65e` | 日金 | metal |
| 25 | `amber` | `#e49057` | 琥珀 | timber |
| 26 | `copper` | `#c46833` | 赤铜 | timber |
| 27 | `apricot` | `#ffb482` | 杏橙 | stone |
| 28 | `lichen` | `#b0d07e` | 地衣 | flora |
| 29 | `leaf` | `#66aa5d` | 叶绿 | flora |
| 30 | `jade` | `#52b5ab` | 翡翠 | water |
| 31 | `pine` | `#2a8379` | 松青 | flora |
| 32 | `mossDark` | `#1c5659` | 暗苔 | flora |

**语义角色**（不是「好看不好看」，是「这个色在画面里承担什么职责」）：
`shadow`（影） / `stone`（石与墙） / `timber`（木与暖结构） / `flora`（植被）
/ `water`（水与冷结构） / `sky`（天与光） / `metal`（金属与贵重） /
`accent`（强调） / `highlight`（高光与最亮）。

**为什么是 32 色**：GBA 系的观感来自「同一材质的多级明暗 + 少量宝石色点缀」，
而不是「有很多颜色」。32 色能撑起三组场景主色 + 六级明暗，超过就会退回碎色感。

## 2. 场景子盘（建筑 / 植被 / 地面）

子盘**列主盘色键**，色值由主盘查表派生（`SCENE_SUB_PALETTE_HEX`）——
结构上不可能出现主盘之外的颜色。

| 子盘 | 色数 | 色键 |
|------|------|------|
| 建筑 `building` | 13 | `voidBlack` `nightSlate` `deepIndigo` `duskViolet` `clay` `brick` `coral` `apricot` `copper` `amber` `sunGold` `sapphire` `snow` |
| 植被 `vegetation` | 12 | `violetWood` `copper` `mossDark` `pine` `leaf` `lichen` `sunGold` `sakura` `orchid` `rose` `morningMist` `jade` |
| 地面 `ground` | 13 | `voidBlack` `nightSlate` `deepIndigo` `duskViolet` `clay` `amber` `copper` `mossDark` `leaf` `lichen` `jade` `abyssBlue` `snow` |

**两处扩充的由来（2026-12-19，task_1797628041597_1「LPC 环境③」）**：主盘 32 色**未动**，
只把主盘里**已有的**色键补进两张子盘 —— 子盘 ⊆ 主盘是结构保证（色值从主盘查表派生），
补色不改变「画面上只有 32 色」这条纪律。

| 子盘 | 补进的色键 | 为什么 |
|------|-----------|--------|
| 植被 | `violetWood` `copper`（timber 族） | 树**冠**可从 flora 族取，树**干**却是木 —— 原十色里没有木色，不补就得拿 flora 族硬凑（绿树干 = 画风破口） |
| 地面 | `jade` `abyssBlue`（water 族）`snow`（highlight 族） | 地面 tile 要画「**水岸**」：水面得是 water 族的 teal（GBA 检查清单 §1「水面落在 water 族」），浪花高光得是 highlight 族；原十色无水色，不补就没法画水岸 |

色卡图：`reports/design/palette-cards/sub-building.svg`、`sub-vegetation.svg`、`sub-ground.svg`
（每张标注子盘名、每格色值十六进制、中文名与语义角色）。

## 3. 图块规格与帧规格

| 项 | 值 | 出处 |
|----|----|------|
| 构图基础格 | 16px | `TILE_SPEC.baseTilePx` |
| 细节子格 | 8px | `TILE_SPEC.subTilePx` |
| autotile 图集 | 48px（3×3 变体） | `TILE_SPEC.autotileSheetPx` |
| 建筑占位档 | 小 2×2 / 中 3×3 / 大 4×4（格） | `TILE_SPEC.buildingFootprintTiles` |
| 地块边缘留白 | 1 格 | `TILE_SPEC.edgeMarginTiles` |
| 待机 | 4 帧 @ 8fps（循环） | `FRAME_SPEC.idle` |
| 行走 | 6 帧 @ 12fps（循环） | `FRAME_SPEC.walk` |
| 施工 | 4 帧 @ 10fps（一次性） | `FRAME_SPEC.work` |
| 完工 | 6 帧 @ 12fps（一次性） | `FRAME_SPEC.celebrate` |
| 单动作帧数上限 | 8 帧 | `FRAME_SPEC.maxFramesPerAction` |

色卡图：`reports/design/palette-cards/tile-and-frame-spec.svg`。

## 4. 借鉴清单（来源 · 许可 · 用途）

本单**只借鉴色值与色相结构**，不搬运任何受版权保护的图块素材。

| 来源 | 许可（页面原文口径） | 用途 | URL |
|------|----------------------|------|-----|
| AxulArt 32 Color Palette（作者 AxulArt；Lospec 页描述：模拟街机与 GBA 游戏的 32 色调色板） | itch.io 资产页写明 “This work is licensed under a Creative Commons Attribution 4.0 International License”（CC BY 4.0）；Lospec 页未标许可 | **主盘 32 色的色值来源**（按「宝石系自然色」重新命名与定角色） | https://lospec.com/palette-list/axulart-32-color-palette · https://axulart.itch.io/axulart-32-color-palette |
| DawnBringer 32（DB32；作者 Richard “DawnBringer” Fhager） | Lospec 页**未标注**许可（色值列表通常由作者宽松共享，署名是惯例） | 结构对照：色相偏移的 ramp 排布（暗部偏蓝紫、亮部偏黄的六级明暗） | https://lospec.com/palette-list/dawnbringer-32 |
| DawnBringer 16（DB16） | 同上（Lospec 页未标许可） | 结构对照：更小的 16 色阶梯版本 | https://lospec.com/palette-list/dawnbringer-16 |
| GameBoy Style Dark Forest Tileset（作者 Cluly） | 资产页原文 “Not for resale, Commercial usage is fine. Credit would be nice, but not needed.”（自定义许可，非 CC0） | 风格参照：4 色 Game Boy 系的图块化密度（**不搬素材**） | https://cluly.itch.io/gameboy-style-dark-forest-tileset |
| Gameboy Background/Pattern Pack（作者 2bitcrook，160×144 GB Studio 图案 200 张） | 资产页 “Asset license: Creative Commons Attribution v4.0 International”（CC BY 4.0） | 风格参照：低分辨率图案化的构图密度（**不搬素材**） | https://2bitcrook.itch.io/gameboy-pattern-pack |

**不确定项（如实记账，不装确定）**：

1. 派单提到的「itch.io **CC0** Game Boy 素材包」：本次在线检索（itch.io `tag-gameboy` 免费标签页 +
   关键词检索）**未找到明确标注 CC0 的 Game Boy 素材包** —— 该标签下的包多为 CC BY 4.0
   （如上表 2bitcrook 一项）或自定义许可（如 Cluly 一项）。故本单引用的是**许可已核验**的两项，
   没有把「据说 CC0」写成「CC0」。
2. DB16 / DB32 在 Lospec 页未标许可，只按「色值列表 + 署名」处理，未按 CC0 宣称。
3. Game Boy 原机（DMG）4 色盘未在线核验到权威页面，因此**未逐色引用**，只作风格背景知识。
4. 宝可梦「宝石系」仅作**色彩语义参照**（自然色分区、宝石色点缀的观感来源）；
   仓内不存、不引用任何宝可梦素材与受版权保护的图块。

## 5. 色卡与脚本

- 脚本：`scripts/generate-palette-cards.ts`（`npx tsx scripts/generate-palette-cards.ts`）——
  从唯一事实源读色值并生成 SVG，**脚本里不硬写任何色值**。
- 产物：`reports/design/palette-cards/`（`master-32.svg` / `sub-building.svg` /
  `sub-vegetation.svg` / `sub-ground.svg` / `tile-and-frame-spec.svg`）。

## 6. 植被与地面 tile 生成器：许可与署名台账

> **成文落点**：[design/task-214/scenery-oss-research.md](design/task-214/scenery-oss-research.md)
> —— 4 项开源方案（项目 / 一手许可证据 / 借鉴落点）+ 许可与署名台账 + 排除项。

要点（细则见那份文档）：

1. **本单零外部素材** —— 植被（圆润树冠乔木 / 草丛花簇）与地面 tile（草地 / 土路 / 石板 / 水岸）
   全部是**程序化生成**（src/world/appearance/scenery-generators.ts），不搬任何图块素材。
2. **色值来源未变** —— 仍只有 AxulArt 32 色盘一处（CC BY 4.0，署名见 §4）；本单只**补子盘**。
3. **GPL 不入库** —— Tiled（GPL）只借鉴「地形刷 / blob-wang 变体」的思路；
   LPC 系列（GPLv3 + CC-BY-SA）按 owner D8 纪律排除。
4. **未核到许可 ⇒ 不列** —— Kenney Nature Pack 的许可页本轮取不到一手证据（403 / JS 渲染），
   故不列入台账、不入库（如实记账，不把「听说 CC0」写成「CC0」）。

## 7. 变更记录

| 版本 | 日期 | 变更 |
|------|------|------|
| v2 | 2026-12-19 | 扩两张场景子盘（task_1797628041597_1「LPC 环境③」）：植被 +`violetWood`/`copper`（树干木色）、地面 +`jade`/`abyssBlue`/`snow`（水岸）；主盘 32 色未动；新增 §6 植被与地面生成器的许可与署名台账（落点：design/task-214/scenery-oss-research.md）；色卡图重生成 |
| v1 | 2026-12-16 | 新建（task_1797423991219_21）：主盘 32 色 + 三张场景子盘 + 图块/帧规格 + 借鉴清单与许可核验；色值落 `src/core/theme/pixel-palette.ts`，单一出口 `src/core/theme/visual-spec.ts` |
