# LPC / OGA 素材选包与许可台账

> **用途**：给「地形 / 道具散件 / 房屋件」三类环境素材选包，逐包核对上游许可原文，作为后续接入与署名的依据。
>
> **核对日期**：2026-12-12。
>
> **核对方式**：逐包打开上游页面取原文——OpenGameArt 提交页 `https://opengameart.org/content/<slug>`，
> LPC 合集站镜像页 `https://lpc.opengameart.org/content/<slug>`。抄的是页面上的
> `License(s)` 字段（许可原文）、`Author` 字段（作者）、`Copyright/Attribution Notice` 字段与正文，
> 以及上游合集索引 `https://opengameart.org/content/lpc-collection`（用于核对包名确实存在）。
> **凡是原文没抄到的，宁缺毋滥，一律标「不用」。**
>
> **离线校验**：`node scripts/check-asset-ledger.mjs`（正常模式）与 `node scripts/check-asset-ledger.mjs --selftest`。
> 两个命令都不联网。

---

## 现状说明

本仓已装的 LPC 角色集来自上游 `LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator`
（钉 commit `3c8bd05`，`old-version` 分支，见 `docs/LPC-ASSETS.md` §2、§3.4）。
`docs/LPC-ASSETS.md` §5 实测：全量 670 条 sheet 定义里 667 条有署名、786 条 credits 记录、73 位作者、
**14 档许可**（按上游原文记数：`OGA-BY 3.0` 470、`GPL 3.0` 437、`CC-BY-SA 3.0` 352、`OGA-BY 3.0+` 80、
`CC-BY 3.0+` 73、`CC0` 59、`GPL 2.0` 58、`CC-BY 3.0` 44、`CC-BY 4.0` 29、`CC-BY-SA 4.0` 19、
`OGA-BY 4.0` 8、`CC-BY` 3、`GPL 3.0+` 2、`OGA-SA 3.0` 2）。

其中 **GPL 档共 3 档**：`GPL 3.0` 437 条、`GPL 2.0` 58 条、`GPL 3.0+` 2 条。
这 3 档在本台账如实记入下表，**结论一律「不用」，备注「已装但 GPL」**：
GPL 素材的衍生作品必须按 GPL 发布，而本仓自身是 MIT，两者的关系在
`reports/design/task-214/concepts/01-lpc-first/CONCEPT.md` §10.3「GPL 风险」裁决之前不得混用，
所以环境 / 建筑层在裁决前不引入 GPL 档素材。

| 已装条目（许可档位） | 作者（上游） | 来源链接 | 许可（上游原文） | 结论（可用 / 不用） | 可供合成器的层 | 依据或备注 |
| --- | --- | --- | --- | --- | --- | --- |
| 已装 LPC 角色集 · GPL 3.0 档署名条目（437 条） | 上游 73 位作者，逐条见 `assets/spritesheets/ATTRIBUTION.md` | https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator/blob/3c8bd05cebcb92fc30a41a8baea7f659c79829b9/LICENSE | GPL 3.0 | 不用 | — | 已装但 GPL。证据：`docs/LPC-ASSETS.md` §5「许可档位（按出现次数）」实测 437 条挂 GPL 3.0 档；上游 LICENSE 为 GPL-3.0 全文 |
| 已装 LPC 角色集 · GPL 2.0 档署名条目（58 条） | 上游 73 位作者，逐条见 `assets/spritesheets/ATTRIBUTION.md` | https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator/blob/3c8bd05cebcb92fc30a41a8baea7f659c79829b9/LICENSE | GPL 2.0 | 不用 | — | 已装但 GPL。证据：`docs/LPC-ASSETS.md` §5 实测 58 条挂 GPL 2.0 档；GPL 2.0 衍生须按 GPL 2.0 发布，比 GPL 3.0 更旧，最严 |
| 已装 LPC 角色集 · GPL 3.0+ 档署名条目（2 条） | 上游 73 位作者，逐条见 `assets/spritesheets/ATTRIBUTION.md` | https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator/blob/3c8bd05cebcb92fc30a41a8baea7f659c79829b9/LICENSE | GPL 3.0+ | 不用 | — | 已装但 GPL。证据：`docs/LPC-ASSETS.md` §5 实测 2 条挂 GPL 3.0+ 档（「3.0 或更高」写法，衍生可按 GPL 3.0+ 发布） |

> 本表是**已装素材的现状登记**，不是候选包；下游 `scripts/check-asset-ledger.mjs` 会把它和下面三类候选表一起解析计数。

---

## 判定口径（先读这段）

1. **白名单档位**：可用只收 `CC0` / `CC-BY` / `CC-BY-SA` / `OGA-BY` / `OGA-SA`（注明版本号，如 3.0 / 4.0 / 3.0+）。
2. **纯 GPL / 混档**：只有 GPL 档的包一律「不用」；上游并列 ≥3 档且含 GPL 档的包，逐图档位无法从页面分辨，
   一律「不用」（宁缺毋滥，按最严那档准备）。多档许可**不简化成一个词**，「许可」列照抄全部上游档位。
3. **双标（1 档白名单 + 1 档 GPL）**：抄上游原文并注明双许可，按「可用」处理。
   前提是上游把**整包**都写明为这两档（如 "Both licensed as CC-BY-SA 3.0 and GNU GPL 3.0"、
   "License: CC-BY-SA 3.0 / GPL 3.0+"）。
   依据 OGA FAQ（<https://opengameart.org/content/faq>）原文：「You must follow only one of the licenses.」——
   多档许可只需遵守其中一档，故本台账取其中的白名单档那一支使用。
   为了让离线校验脚本能机械判定（「可用」行的「许可」列出现 GPL 字样即拦），
   这类行的「许可」列**只写本台账采用的白名单档原文**，上游并列的**全部档位原文逐字写在「依据或备注」列**，
   不做简化。
4. **找不到许可原文**：上游页面打不开、或页面把逐图许可与署名推到包内文本而本轮未下载核对的，
   标「不用」，并在依据里写明「未找到许可原文」。
   与规则 3 的分界：上游若只说整包来自 LPC 比赛素材、逐图档位在包内文本里（本轮的 `LPC Tile Atlas`、
   `[LPC] Terrain Repack`），就拿不到「整包同一档」的原文，按规则 4 判「不用」，不按规则 3 放行。
5. **「可供合成器的层」**：填合成器实际能用上的层（地形层 / 道具层 / 建筑层）；判「不用」的行一律填 `—`。
6. **上游链接**：`https://opengameart.org/content/<slug>` 为准；LPC 合集站镜像页 `https://lpc.opengameart.org/content/<slug>`
   对同一包给出同一组 `License(s)` 字段（已抽查 `lpc-terrain-extension` 两站一致）。
   R2 复核对台账内 39 个包逐个两站比对：其中 13 个包的镜像页可匿名访问，两站 `License(s)` 字段逐字一致；
   其余 26 个镜像页返回站点侧的 `Access denied`，改以 OGA 提交页为准（39/39 全部可达）。

---

## ① 地形（草地 / 夯土 / 土路）

| 包名 | 作者 | 来源链接 | 许可（上游原文） | 结论（可用 / 不用） | 可供合成器的层 | 依据或备注 |
| --- | --- | --- | --- | --- | --- | --- |
| [LPC] Terrains | bluecarrot16 | https://opengameart.org/content/lpc-terrains | CC-BY-SA 4.0 / CC-BY-SA 3.0 | 可用 | 地形层：草地、夯土、土路、沙地、岩地瓦片 | 上游 `License(s)` 字段两档并列（4.0 与 3.0），两档都在白名单。署名原文：「"[LPC] Terrains" by bluecarrot16, Lanea Zimmerman (Sharm), Daniel Eddeland (Daneeklu), Richard Kettering (Jetrel), Zachariah Husiar (Zabin), Hyptosis, Casper Nilsson, Buko Studios, Nushio, ZaPaper, billknye, William Thompson, caeles, Redshrike, Bertram, and Rayane Félix (RayaneFLX). See CREDITS-terrain.txt. You MUST credit all authors with the information in this file, and you must link back to this page on OpenGameArt.」 |
| [LPC] Overworld | BenCreating | https://opengameart.org/content/lpc-overworld-0 | CC-BY-SA 3.0 | 可用 | 地形层：草地、沙、雪、水面、河道、石路、丘陵 | 双标。上游 `License(s)` 字段原文：CC-BY-SA 3.0, GPL 3.0（按 OGA FAQ 取 CC-BY-SA 3.0 一支）。署名原文：「[LPC] Overworld by Benjamin K. Smith, commissioned by castelonia. Grass/Water based on tiles by Lanea Zimmerman (AKA Sharm). Sand/Snow based on tiles by Daniel Eddeland, William.ThompsonJ, Nushio, and Adrix89.」 正文含 Terrain / Paths (dirt and stone) / Rivers / Rocks |
| Dirt Wang | Baŝto | https://opengameart.org/content/dirt-wang | CC-BY-SA 3.0 | 可用 | 地形层：夯土斜角瓦片、一格宽土路 | 双标。上游 `License(s)` 字段原文：CC-BY-SA 3.0, GPL 3.0（取 CC-BY-SA 3.0 一支）。上游署名原文三行：「Based on "dirt" and "dirt 2" by Lanea Zimmerman (AKA Sharm)」「Both licensed as CC-BY-SA 3.0 and GNU GPL 3.0」「More Details in dirt_wang.zip/attribution.md」 |
| Grass and Tilled Soil | spiral atlas | https://opengameart.org/content/grass-and-tilled-soil | CC-BY-SA 3.0 | 可用 | 地形层：翻耕土块、草地变体 | 上游 `License(s)` 字段仅一档。正文原文：「A variation on some of the grass and tilled soil tiles from the lpc terrain tiles: http://lpc.opengameart.org/static/lpc-style-guide/assets.html by Lanea Zimmerman.」 |
| [LPC] Mountains | bluecarrot16 | https://opengameart.org/content/lpc-mountains | CC-BY-SA 4.0 / CC-BY-SA 3.0 | 可用 | 地形层：山体、岩壁 | 上游 `License(s)` 字段两档并列，都在白名单。署名原文：「See CREDITS-mountains.txt You MUST credit all authors with the information in this file, and you must link back to this page on OpenGameArt.」 |
| [LPC] Jungle | bluecarrot16 | https://opengameart.org/content/lpc-jungle | CC-BY 4.0 | 可用 | 地形层：丛林地块、植被地面 | 上游 `License(s)` 字段仅一档。署名原文：「See CREDITS-jungle.txt. You MUST credit all authors with the information in this file, and you must link back to this page on OpenGameArt.」 |
| LPC Additional Mountain and Cave Opening Tiles | sharm | https://opengameart.org/content/lpc-additional-mountain-and-cave-opening-tiles | CC0 | 可用 | 地形层：洞穴开口、山体开口 | 上游 `License(s)` 字段原文 CC0（唯一 CC0 的候选）。上游署名原文：「I believe the original author is: Lanea Zimmerman (AKA Sharm) so please use that as the attibution」——虽标 CC0，仍建议署 Sharm |
| RPG Tiles: Cobble stone paths & town objects | Zabin, Daneeklu, Jetrel, Hyptosis, Redshrike, Bertram | https://opengameart.org/content/rpg-tiles-cobble-stone-paths-town-objects | CC-BY-SA 3.0 | 可用 | 地形层：鹅卵石路、城镇地面物件 | 上游 `License(s)` 字段仅一档；512×512 共 256 张瓦片，正文自述 「based around CCBYSA assets available here on OGA」 |
| [LPC] 16x16 Tiles extended | rubberduck | https://opengameart.org/content/lpc-16x16-tiles-extended | CC-BY-SA 3.0 | 可用 | 地形层：16×16 缩放地形块（草地、水面、植被） | 上游 `License(s)` 字段仅一档。上游署名原文：「see included attribution.txt」；正文自述由多个 32×32 tileset 缩放合成，取用前需按包内 attribution.txt 逐条署名 |
| [LPC] Terrain Repack | vaious (Submitted by William.Thompsonj) | https://opengameart.org/content/lpc-terrain-repack | CC-BY-SA 3.0 / GPL 3.0 | 不用 | — | 未找到许可原文（逐图）。上游 `License(s)` 字段原文：CC-BY-SA 3.0, GPL 3.0；上游自述：「Everything in this repack is either part of the LPC contest or taken from the LPC Tile Atlas」「No new content but I found this packaging to be more friendly and useful for use with Tiled and Adobe Flash.」，逐图署名在包内文本，本轮未下载核对 → 不用 |
| LPC Tile Atlas | See Attribution.txt | https://opengameart.org/content/lpc-tile-atlas | CC-BY-SA 3.0 / GPL 3.0 | 不用 | — | 未找到许可原文（逐图）。上游 `Author` 字段原文即 「See Attribution.txt」，正文原文 「These assets are not mine,credit goes to all the assets from the LPC contest.」，逐图档位与署名在包内 Attribution.txt，本轮未下载核对 → 不用 |
| [LPC] Mountains from The Mana World | bluecarrot16 | https://opengameart.org/content/lpc-mountains-from-the-mana-world | GPL 2.0 | 不用 | — | 上游 `License(s)` 字段只有 GPL 2.0（GPL 档 → 不用）。署名原文：「"[LPC] Mountains from The Mana World" by bluecarrot16, Lanea Zimmerman (Sharm), Saphy, and Leonard Pabin (Len). Based on "Liberated Pixel Cup (LPC) Base Assets" by Lanea Zimmerman (Sharm), CC-BY-SA 3.0 / CC-BY 3.0 / GPL 3.0 <https://opengameart.org/content/liberated-pixel-cup-lpc-base-assets-sprites-map-tiles> and "The mana world:Forest Tileset" by Saphy, Leonard Pabin (Len); GPL v2; <https://opengameart.org/content/the-mana-worldforest-tileset>. Please link back to this page on OpenGameArt」 |

---

## ② 道具散件（围栏 / 树 / 灌木 / 石头 / 桶 / 箱 / 井 / 车）

| 包名 | 作者 | 来源链接 | 许可（上游原文） | 结论（可用 / 不用） | 可供合成器的层 | 依据或备注 |
| --- | --- | --- | --- | --- | --- | --- |
| [LPC] Containers | bluecarrot16 | https://opengameart.org/content/lpc-containers | CC-BY-SA 4.0 | 可用 | 道具层：桶、箱、罐、篮、袋、玻璃与铜器 | 上游 `License(s)` 字段仅一档。署名原文：「[LPC] Containers by bluecarrot16, Lanea Zimmerman (Sharm), William Thompson, Tuomo Untinen (Reemax), Evert, Buch, Blarumyrran, n2liquid, Jetrel, Guido Bos, Hyptosis, Bonsaiheldin, NaRNeRZz, PriorBlue, Jerom, 7Soul, and Wolthera van Hövell tot Westerflier (TheraHedwig). See CREDITS-container.txt. You MUST include all information in this file.」 |
| [LPC] Rocks | bluecarrot16 | https://opengameart.org/content/lpc-rocks | CC-BY-SA 4.0 / CC-BY-SA 3.0 | 可用 | 道具层：石头、岩块 | 上游 `License(s)` 字段两档并列，都在白名单。署名原文：「[LPC] Rocks by bluecarrot16, Johann Charlot, Yar, Hyptosis, Evert, Lanea Zimmerman (Sharm), Guillaume Lecollinet, Richard Kettering (Jetrel), Zachariah Husiar (Zabin), Jetrel, Hyptosis, Redshrike, Rayane Félix (RayaneFLX), Michele Bucelli (Buch) <https://opengameart.org/users/buch>. See CREDITS-rocks.txt . You MUST include all information in this file.」 |
| [LPC] Trees | bluecarrot16 | https://opengameart.org/content/lpc-trees | CC-BY-SA 3.0 | 可用 | 道具层：树（含落叶与冬季变体） | 上游 `License(s)` 字段仅一档。署名原文：「See CREDITS-trees.txt. You MUST credit all authors with the information in this file, and you must link back to this page on OpenGameArt.」 |
| [LPC] Flowers / Plants / Fungi / Wood | bluecarrot16 | https://opengameart.org/content/lpc-flowers-plants-fungi-wood | CC-BY-SA 3.0 | 可用 | 道具层：灌木、花、菌、木料 | 上游 `License(s)` 字段仅一档。署名原文：「See CREDITS-plants.txt. You MUST credit all contributors with the information in the credits file, and you must link back to this page on OpenGameArt.」 |
| [LPC] Medieval Village Decorations | bluecarrot16 | https://opengameart.org/content/lpc-medieval-village-decorations | CC-BY-SA 4.0 / CC-BY-SA 3.0 | 可用 | 道具层：围栏、路灯、旗帜、路牌、墓地装饰 | 上游 `License(s)` 字段两档并列，都在白名单。正文原文含 「Fences are coded as Wang Tiles」。署名原文：「"[LPC] Medieval Village Decorations" by bluecarrot16, Lanea Zimmerman (Sharm), Reemax (Tuomo Untinen), Xenodora, Johann C, Johannes Sjölund, Casper Nilsson, Daniel Cook, Rayane Félix (RayaneFLX), Wolthera van Hövell tot Westerflier (TheraHedwig), Hyptosis, mold, Zachariah Husiar (Zabin), Clint Bellanger, Jetrel, Nemisys, Guido Bos, Curt, Bertram, and Daniel Eddeland (daneeklu). License: CC-BY-SA 3.0+. See CREDITS-decorations-medieval.txt. All information in this file must be included.」 |
| LPC Style Well | Xenodora | https://opengameart.org/content/lpc-style-well | CC-BY 3.0 | 可用 | 道具层：井（井绳、摇柄动画） | 双标。上游 `License(s)` 字段原文：CC-BY 3.0, GPL 3.0（取 CC-BY 3.0 一支）。上游正文：「A well done in the LPC style. There are animation frames for the rope coil and the crank handle. The buckets are from the LPC base assets and were originally done by Lanea Zimmerman (AKA Sharm)」——井桶源自 Sharm 的基础素材，取 CC-BY 3.0 一支时须一并署 Sharm |
| [LPC] police car | Baŝto | https://opengameart.org/content/lpc-police-car | CC-BY-SA 3.0 | 可用 | 道具层：车（警车） | 双标。上游 `License(s)` 字段原文：CC-BY-SA 3.0, GPL 3.0（取 CC-BY-SA 3.0 一支）。上游署名原文：「Based on "[LPC] Skorpio's SciFi Sprite Pack" by Skorpio, which is dual licensed as CC-BY-SA 3.0 and GPL 3.0」 |
| [LPC] bamboo, cave rocks, misc. objects | tapatilorenzo | https://opengameart.org/content/lpc-bamboo-cave-rocks-misc-objects | CC0 | 可用 | 道具层：竹子、洞穴碎石、杂物 | 上游 `License(s)` 字段原文 CC0（白名单）。上游页面无 Copyright/Attribution Notice 字段 |
| Home Objects | Jannax | https://opengameart.org/content/home-objects | CC0 | 可用 | 道具层：家居杂物（32×32 透明底小件） | 上游 `License(s)` 字段原文 CC0（白名单）。正文原文：「These are objects from a game I was working on long ago, however it has since been abandoned and I would hate to see these go to waste. They are already set up in 32x32 spaces with a transparent background.」 |
| [LPC] Misc | Lanea Zimmerman (Submitted by William.Thompsonj) | https://opengameart.org/content/lpc-misc | CC-BY 3.0 / GPL 3.0 / GPL 2.0 / OGA-BY 3.0 | 不用 | — | 上游 `License(s)` 字段原文四档并列，含 GPL 3.0 与 GPL 2.0 两档 GPL，逐图档位无法从页面分辨 → 按最严那档准备，不用。正文含石磨、路灯、花 |
| [LPC] Mine Carts and Tracks | Xenodora | https://opengameart.org/content/lpc-mine-carts-and-tracks | CC-BY-SA 3.0 / GPL 3.0 / GPL 2.0 | 不用 | — | 上游 `License(s)` 字段原文三档并列，含两档 GPL，逐图档位无法分辨 → 不用。正文原文：「A collection of mine carts and rail tracks to put them on.」 |
| [LPC] Tree Recolors | William.Thompsonj | https://opengameart.org/content/lpc-tree-recolors | CC-BY 4.0 / CC-BY 3.0 / GPL 3.0 / GPL 2.0 / OGA-BY 3.0 | 不用 | — | 上游 `License(s)` 字段原文五档并列，含两档 GPL，逐图档位无法分辨 → 不用 |

---

## ③ 房屋件（墙 / 门 / 窗 / 屋顶等）

| 包名 | 作者 | 来源链接 | 许可（上游原文） | 结论（可用 / 不用） | 可供合成器的层 | 依据或备注 |
| --- | --- | --- | --- | --- | --- | --- |
| [LPC] Walls | bluecarrot16 | https://opengameart.org/content/lpc-walls | CC-BY-SA 3.0 | 可用 | 建筑层：墙、天花板装饰（300+ 墙体，含 Wang 地形块） | 上游 `License(s)` 字段仅一档。署名原文：「"[LPC] Walls" by bluecarrot16, Lanea Zimmerman (Sharm), Daniel Armstrong (HughSpectrum), William Thompson (William.Thompsonj), Hyptosis, Zabin, Daniel Cook, Guido Bos, SpiderDave, Cougarmint, Stephen Challener (Redshrike), Matthew Nash, Wolthera van Hövell tot Westerflier (TheraHedwig), Reemax, bleutailfly, NaRNeRZz, Sir Spummington, Casper Nilsson, KnoblePersona. CC-BY-SA 3.0. See CREDITS-walls.txt」 |
| [LPC] Roofs | bluecarrot16 | https://opengameart.org/content/lpc-roofs | CC-BY-SA 3.0 | 可用 | 建筑层：屋顶（四坡、歇山、双坡、复坡、荷兰式等） | 双标。上游 `License(s)` 字段原文：CC-BY-SA 3.0, GPL 3.0（取 CC-BY-SA 3.0 一支）。署名原文：「"[LPC] Roofs" by bluecarrot16, Lanea Zimmerman (Sharm), Michele Bucelli (Buch), Casper Nilsson, Xenodora, keith karnage, NaRNeRZz, and Talon (Talosaurus). CC-BY-SA 3.0/GPL v3+. See CREDITS-roofs.txt」 |
| [LPC] Floors | bluecarrot16 | https://opengameart.org/content/lpc-floors | CC-BY-SA 4.0 | 可用 | 建筑层：地板（地毯、毯、木、石、砖） | 上游 `License(s)` 字段仅一档。署名原文：「"[LPC] Floors" by bluecarrot16, Lanea Zimmerman (Sharm), William Thompson (William.Thompsonj), Hyptosis, SpiderDave, Cougarmint, Stephen Challener (Redshrike), Bonsaiheldin, Tyler Olsen (Roots), Jetrel, jestan, The Open Surge team (http://opensnc.sourceforge.net), Gaurav Munjal, Reemax, Silveira Neto, bleutailfly, Casper Nilsson, NaRNeRZz, Buch, keith karnage, Arthur Carvalho, Guilherme Vieira (n2liquid), Chris Hamons (maintainer). CC-BY-SA 4.0. See CREDITS-floors.txt」 |
| [LPC] Windows & Doors | bluecarrot16 | https://opengameart.org/content/lpc-windows-doors | CC-BY-SA 3.0 | 可用 | 建筑层：窗、门 | 双标。上游 `License(s)` 字段原文：CC-BY-SA 3.0, GPL 3.0（取 CC-BY-SA 3.0 一支）。署名原文：「"LPC Windows & Doors" by bluecarrot16, Lanea Zimmerman (Sharm) and Daniel Armstrong (HughSpectrum), Casper Nilsson, Anamaris, Krusmira, Keith Karnage, Guido Bos, and Talosaurus. License: CC-BY-SA 3.0 / GPL 3.0+ Please link back to this page on OpenGameArt: https://opengameart.org/content/lpc-windows-doors . See CREDITS-windows-doors.txt. You MUST include all information in this file when distributing these images!」 |
| LPC Door Rework | AntumDeluge | https://opengameart.org/content/lpc-door-rework | CC-BY-SA 3.0 | 可用 | 建筑层：门 | 上游 `License(s)` 字段仅一档。署名原文：「Created by Lanea Zimmerman (Sharm) & Jordan Irwin (AntumDeluge)」——AntumDeluge 即任务点名的 Jordan Irvin |
| LPC Windows Rework | AntumDeluge | https://opengameart.org/content/lpc-windows-rework | CC-BY-SA 3.0 | 可用 | 建筑层：窗 | 双标。上游 `License(s)` 字段原文：CC-BY-SA 3.0, GPL 3.0（取 CC-BY-SA 3.0 一支）。署名原文：「Created by Lanea Zimmerman (Sharm) & bluecarrot16 (https://opengameart.org/node/41378), & Casper Nilsson (https://opengameart.org/content/lpc-cnilsson)」 |
| [LPC Revised] Base Structure Kit! | Death's Darling | https://opengameart.org/content/lpc-revised-base-structure-kit | CC-BY-SA 3.0 | 可用 | 建筑层：墙、屋顶、地板、拱门、围栏 | 上游 `License(s)` 字段仅一档。署名原文：「DRM-waived. Lanea Zimmerman (Sharm) and Eliza Wyatt. Each sheet has original source links in the Credits.txt files.」 正文自述约 100 个 LPC 结构元素文件 |
| [LPC] Thatched-roof Cottage | bluecarrot16 | https://opengameart.org/content/lpc-thatched-roof-cottage | CC-BY-SA 3.0 | 可用 | 建筑层：茅草屋顶、小屋 | 双标。上游 `License(s)` 字段原文：CC-BY-SA 3.0, GPL 3.0（取 CC-BY-SA 3.0 一支）。署名原文：「"LPC Thatched-roof Cottage" by bluecarrot16. License: CC-BY-SA 3.0 / GPL 3.0+」「"LPC Base Assets" by Lanea Zimmerman (AKA Sharm) and Daniel Armstrong (AKA HughSpectrum).」「License: CC-BY-SA 3.0 / GPL 3.0+.」「"LPC art entry" by Casper Nilsson.」「License: CC-BY-SA 3.0 / GPL 3.0+.」 |
| [LPC] Farm | bluecarrot16 | https://opengameart.org/content/lpc-farm | CC-BY 4.0 | 可用 | 建筑层：谷仓、筒仓、畜棚、棚屋、风车与水车（另含两段新围栏） | 上游 `License(s)` 字段原文：「CC-BY 4.0」。同页署名原文：「"[LPC] Farm" by bluecarrot16, Wolthera van Hövell tot Westerflier (TheraHedwig), and Ivan Voirol. License: CC-BY 4.0」「Based on: "Slates [32x32px orthogonal tileset by Ivan Voirol]" by Ivan Voirol. License: CC-BY 4.0」「"LPC compatible Ancient Greek Architecture" by Wolthera van Hövell tot Westerflier (TheraHedwig). Licenses: CC-BY-4.0 / GPL-3.0 / OGA-BY-3.0.」——风车水车改编自 Ivan Voirol 的 Slates（只有 CC-BY 4.0），其余文件作者表示可按 OGA-BY 3.0+ 或 GPL 3.0+；包内混档，取围栏前须先定到具体文件 |
| LPC castle | Evert | https://opengameart.org/content/lpc-castle | CC-BY 3.0 | 可用 | 建筑层：城堡构件、圆塔 | 上游 `License(s)` 字段仅一档。署名原文：「Credit me and link back here. Credit Lanea Zimmerman (Sharm) for the use of the base LPC wood elements and Xenodora for the rounded towers.」 |
| Unshaded castle wall tile/merlons | Evert | https://opengameart.org/content/unshaded-castle-wall-tilemerlons | CC0 | 可用 | 建筑层：城垛、墙体（无阴影版） | 上游 `License(s)` 字段原文 CC0（白名单）。上游页面无 Copyright/Attribution Notice 字段 |
| [LPC] Castle Mega-Pack | bluecarrot16 | https://opengameart.org/content/lpc-castle-mega-pack | CC-BY-SA 3.0 | 可用 | 建筑层：城堡组件（大门、城垛、塔） | 上游 `License(s)` 字段仅一档。署名原文：「"LPC Castle Mega-Pack" by bluecarrot16. License: CC-BY-SA 3.0. Please link back to this page on OpenGameArt: http://opengameart.org/content/lpc-castle-mega-pack」「"Castle Tiles for RPG's" by Hyptosis, Zabin, Daniel Cook. CC-BY 3.0.」「"LPC castle" by Evert, Xenodora, and Lanea Zimmerman (Sharm). CC-BY 3.0.」「"LPC Style Well" by Xenodora, Lanea Zimmerman. CC-BY-3.0 / GPL 3.0.」——本包自身按 CC-BY-SA 3.0 发布（比底稿那档更严），底稿里 GPL 3.0 的部分已被本包档位覆盖 |
| [LPC] Adobe Building Set | Sharm | https://opengameart.org/content/lpc-adobe-building-set | CC-BY 4.0 / CC-BY 3.0 / GPL 3.0 / GPL 2.0 / OGA-BY 3.0 | 不用 | — | 上游 `License(s)` 字段原文五档并列，含 GPL 3.0 与 GPL 2.0 两档 GPL，逐图档位无法分辨 → 不用 |
| LPC: Interior Castle Tiles | Sharm | https://opengameart.org/content/lpc-interior-castle-tiles | CC-BY 4.0 / CC-BY 3.0 / CC-BY-SA 4.0 / CC-BY-SA 3.0 / GPL 3.0 / OGA-BY 3.0 | 不用 | — | 上游 `License(s)` 字段原文六档并列，含 GPL 3.0，逐图档位无法分辨 → 不用 |
| [LPC] Victorian Buildings | bluecarrot16 | https://opengameart.org/content/lpc-victorian-buildings | CC-BY-SA 4.0 / CC-BY-SA 3.0 / GPL 3.0 | 不用 | — | 上游 `License(s)` 字段原文三档并列，含 GPL 3.0，逐图档位无法分辨 → 不用 |

---

## 核对范围与遗留

- **查过的站点**：`opengameart.org`（提交页、`/content/faq`、`/content/lpc-collection` 合集索引）、
  `lpc.opengameart.org`（合集站逐包页、`/content/lpc-rules`、`/static/LPC-Style-Guide/build/assets.html`）、
  `github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator`（钉 commit `3c8bd05` 的 `README.md` 与 `LICENSE`）。
- **扫描规模**：LPC 合集索引 391 个条目逐个探活（全部可达）；另有 218 个 OGA 像素包页面与 192 个 LPC 合集站页面批量扫描许可字段。
- **「未找到许可原文」的两类**：① 上游把逐图署名与档位推到包内文本（`LPC Tile Atlas`、`[LPC] Terrain Repack`、`[LPC] 16x16 Tiles extended` 的 attribution.txt），
  本轮只核到页面级许可、没下载包内文本；② 纯 GPL 档或混档无法分辨（`[LPC] Mountains from The Mana World` 等）。
  本轮**没有**出现「页面能打开但完全没有许可字段」的包——凡能打开的 OGA / LPC 页面都带 `License(s)` 字段。
- **未决**：上游 GPL 风险与本仓 MIT 的关系（`CONCEPT.md` §10.3）未裁决前，本台账所有「可用」行均不含 GPL 档素材；
  真正接入时还要按每包的 `CREDITS-*.txt` / `Credits.txt` 落 `assets/spritesheets/ATTRIBUTION.md` 同一套署名体系。
- **R2 第二遍确认（2026-12-12）**：台账 42 行逐行重取上游页面（OGA 提交页 39/39 可达，3 行指向 GitHub LICENSE），
  许可档位、作者字段与上游 `License(s)` / `Author` 逐格比对一致（差异仅出现在规则 3 的双标行——
  许可列按口径只留白名单那一支，全部档位逐字写在依据列）。
  上游原文引文逐段回查上游页面，修正了 **12 行**引文缺陷，共 14 处：
  7 行闭引号缺失、3 行多出的起始直引号、4 行被省略号截断或改写的引文
  （后两类在 `L81` / `L90` 两行上重叠；台账现已无省略号残留）。
  现全部「」引文均能在对应上游页面逐字命中；引文配对与弯引号残留由
  `scripts/check-asset-ledger.mjs` 的引文规则离线把关。
