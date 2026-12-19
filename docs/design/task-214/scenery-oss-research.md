# 开源调研清单 —— 植被与地面 tile 生成器（LPC 环境③）

> **状态**：v1（2026-12-19，task_1797628041597_1 落仓）
> **性质**：调研清单 + **许可与署名台账** —— 每项带 **项目名 / 许可证 / 可复用部分**
> **依据**：owner 2026-12-15 §二十九·配色补充·范围扩展（「落地位置：建筑合成器配方体系扩展
>   植被与地面 tile 生成器」）+ §三十一（**开工前先调研开源方案**：能借鉴的借鉴、
>   能复用的复用、不自己造轮子）
> **上游清单**（画风五纪律的通用调研，另见）：[oss-research.md](oss-research.md)
> **成文法**：[docs/PIXEL-CONSTITUTION.md](../../PIXEL-CONSTITUTION.md) ·
> **色表**：[docs/PIXEL-PALETTE.md](../../PIXEL-PALETTE.md)
> **术语**：按 [docs/UBIQUITOUS-LANGUAGE.md](../../UBIQUITOUS-LANGUAGE.md)。

---

## 0. 口径先说清

- 「**能借鉴的借鉴**」= 只学结构 / 手法 / 参数（如 16px 的切法、规则引擎的做法、色相阶梯排布），
  **不搬运**受版权保护的图块与角色素材。
- 「**能复用的复用**」= 许可允许把**代码 / 素材本身**放进本仓（CC0 最省事；CC-BY 要署名随包；
  MIT 要带许可声明）。
- **GPL 一律不列为可复用**（owner D8 纪律「GPL 不用」）—— 本单只作**结构借鉴**。
- **本单的生成器是零外部素材的程序化绘制**（见 src/world/appearance/scenery-generators.ts），
  故下表的「可复用」列多数是**「本轮未取用」** —— 如实记账，不把「读了文档」写成「复用了代码」。

## 1. 调研清单（4 项 + 1 项沿用）

| # | 项目名 | 许可证（**一手证据**） | 能借鉴的借鉴 | 能复用的复用 | 证据 |
|---|---|---|---|---|---|
| 1 | **Wave Function Collapse**（作者 Maxim Gumin / mxgmn） | **MIT** —— 上游 `LICENSE` 首行原文「MIT License」+「Copyright (c) 2016 Maxim Gumin」 | **纪律二**：「重叠约束 + 约束传播」的连贯铺法 —— 地面 tile 不是各铺各的，而是一致地铺；本单据此把 3×3 地面做成**同一张 16px 格网**（间距恒 16）而不是随手拼 | **MIT ⇒ 可复用**（若日后引入须随包附 MIT 声明）；**本轮未取用代码**（自研 20 行铺陈逻辑已足） | `https://raw.githubusercontent.com/mxgmn/WaveFunctionCollapse/master/LICENSE` |
| 2 | **LDtk**（作者 deepnight / 平台 Godot） | **MIT** —— GitHub 仓库元数据 `license.spdx_id = "MIT"` | **纪律二**：「自动层规则（auto-layer rules）」把「地面按规则拼」落成**数据**而不是代码分支；本单据此把地形差异做成**部件（配方项）**而不是 if-else | **MIT ⇒ 可复用**；**本轮未取用代码**（本仓的部件目录 + 配方清单已是同一套形状） | `https://api.github.com/repos/deepnight/ldtk` |
| 3 | **Tiled**（作者 mapeditor / Thilo Schulz 等） | **GPL** —— 上游 `COPYING` 原文列明「Tiled / src/tiled → **GPL**」 | **纪律二**：「地形刷（terrain brush）」与 **blob / wang 变体规则**（16 格 wang / 47 格 blob）—— 地面过渡的经典做法；本单的水岸「陆 → 浪花带 → 水面」三段过渡即沿这条思路 | **GPL ⇒ 不可复用**（与 owner「GPL 不用」冲突）。**只借鉴思路，不引代码、不引素材** | `https://raw.githubusercontent.com/mapeditor/tiled/master/COPYING` |
| 4 | **Godot Engine**（作者 godotengine / Juan Linietsky 等） | **MIT** —— GitHub 仓库元数据 `license.spdx_id = "MIT"` | **纪律一/四**：`FastNoiseLite` 的**连贯噪声**思路 —— 「地形变化由种子驱动 ⇒ 同种子同地形」；本单据此让地面斑块、树冠高光位、花色全部走**同一份确定性随机流**（context.random），换种子即换长相 | **MIT ⇒ 可复用**；**本轮未取用代码**（本仓已有 mulberry32 确定性随机，见 building-composer.ts 的 createRandom） | `https://api.github.com/repos/godotengine/godot` |
| 5 | **Tiny RPG - Forest**（作者 ansimuz，OpenGameArt） | **CC0**（沿用 [oss-research.md](oss-research.md) §1.2 的既有台账：作者原文「Public domain and free to use on whatever you want, personal or commercial」） | **纪律二**：地块 / 物件 / 角色**分表**的模块拆分 —— 地面与植被各自成套 | **CC0 ⇒ 可直接复用**（署名非必需）；**本轮未取用素材**（本单零外部素材），仅作「植被与地块成套拆分」的观感参照 | [oss-research.md §1.2](oss-research.md) |

## 2. 调研结论 ↔ 本单落点对照

| 调研项 | 借鉴落点 | 本单实现位置 |
|---|---|---|
| 1 WFC | 地面铺陈落在**同一张 16px 格网**（间距恒 16，整片同余） | `scenery-generators.ts` 的 `groundFieldOps`（机检断言见 `scenery-generators.test.ts`「3×3 个 16px tile」） |
| 2 LDtk | 地形差异 = **部件（配方项）**，不是代码分支 | `building-part-registry.ts` 的 `BUILDING_PARTS` 尾部并入 `SCENERY_PARTS` |
| 3 Tiled | 水岸 = 陆（4 个 8px 子行）→ 浪花带（1 个子行，**碎块**不连片）→ 水面（2 个子行，深蓝斑压深浅）的**三段过渡** | `scenery-generators.ts` 的 `watersideFieldOps` |
| 4 Godot | 全部细节走**同一份确定性随机流**（同种子同像素） | `scenery-generators.ts` 的 `context.random`；机检见「确定性」describe 块 |
| 5 Tiny RPG | 地面与植被**各自成套**（四地面 + 两植被） | `SCENERY_PARTS` 六件 |

## 3. 许可与署名台账（如实记账）

| 素材 / 代码 | 来源 | 许可 | 是否入库 | 署名要求 | 备注 |
|---|---|---|---|---|---|
| **本单全部生成器像素** | 自研（src/world/appearance/scenery-generators.ts） | 本仓自有 | **是**（程序化，不入素材文件） | 无 | 零外部素材、零素材 IO |
| 色值（主盘 32 色） | AxulArt 32 Color Palette（itch.io 页标 CC BY 4.0） | CC BY 4.0 | 已在库（core/theme/pixel-palette.ts） | 已署名（docs/PIXEL-PALETTE.md §4） | 本单只**扩充子盘**（仍 ⊆ 主盘），未引入新色值来源 |
| Wave Function Collapse | mxgmn | MIT | **否**（只读文档） | — | 若日后引入须随包附 MIT 声明 |
| LDtk | deepnight | MIT | **否**（只读文档） | — | 同上 |
| Tiled | mapeditor | **GPL** | **否** | — | **禁入库**（GPL）；只借鉴思路 |
| Godot Engine | godotengine | MIT | **否**（只读文档） | — | 同上 |
| Tiny RPG - Forest | ansimuz | CC0 | **否**（只读观感） | 非必需 | 同上 |

## 4. 排除项与不确定项（如实记账，不装确定）

1. **Kenney Nature Pack（kenney.nl / itch.io）**：本轮按 owner D8「许可逐包核」纪律去查，
   但 **kenney.nl 返回 403（机器人校验页）、itch.io 资产页为 JS 渲染未取到许可原文**
   ⇒ **未核到一手许可证据 ⇒ 不列入台账、不入库**（不把「听说 CC0」写成「CC0」）。
2. **LPC 系列（Universal LPC Spritesheet 及其衍生）**：GPLv3 + CC-BY-SA 3.0 双轨，
   与 owner「GPL 不用」冲突 ⇒ **不入库**（与 [oss-research.md](oss-research.md) §3.2 同口径）。
3. **宝可梦素材**：一律不列 —— 版权不清，且宝石系只作**色彩语义参照**，不是素材来源
   （owner 2026-12-15 §二十九）。本单生成的植被配色参照的是**丰缘系的观感**，
   不含任何宝可梦像素。
4. **许可会变**：CC-BY / MIT 属「需随包留声明」许可；CC0 没有追责兜底。
   本单**零外部素材**，故上述风险当前不落到产物上。

## 5. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1 | 2026-12-19 | 新建（task_1797628041597_1）：4 项开源方案（项目 / 一手许可证据 / 借鉴落点）+ 1 项沿用台账；许可与署名台账、排除项（Kenney 未核 ⇒ 不列、LPC GPL、宝可梦） |
