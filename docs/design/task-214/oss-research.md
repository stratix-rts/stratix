# 开源调研清单 —— GBA 画风纪律的可借鉴与可复用

> **状态**：v1（2026-12-17，task_1797470972526_41 落仓）
> **性质**：调研清单 —— 每项带 **项目名 / 许可证 / 可复用部分**（能借鉴的借鉴、能复用的复用）
> **依据**：像素宪法 v2「画风五纪律」（src/core/theme/pixel-constitution.ts）
> **色值借鉴清单**（另一份，不重复）：[docs/PIXEL-PALETTE.md](../../PIXEL-PALETTE.md) §4
> **许可纪律**：沿用 task-214 D8「许可逐包核、**GPL 不用**、署名随包」
> —— 故本单**不把 GPL 素材列为可复用**（LPC 系列即在排除项，见 §3）。
> **术语**：按 [docs/UBIQUITOUS-LANGUAGE.md](../../UBIQUITOUS-LANGUAGE.md)。

---

## 0. 口径先说清

- 「**能借鉴的借鉴**」= 只学结构 / 手法 / 参数（如 16×16 的切法、2 帧动画的做法、色相阶梯的排布），
  **不搬运**受版权保护的图块与角色素材。
- 「**能复用的复用**」= 许可允许把素材本身放进本仓（CC0 最省事；CC-BY 要署名随包）。
- 宝可梦 / 宝可梦红蓝绿宝石系素材**一律不列**：版权不清，且 owner 已拍板角色固定用 LPC、
  不用 AI 出图通道 —— 宝石系只作**色彩语义参照**，不是素材来源。

## 1. 调研清单（6 项）

### 1.1 Tiny 16: Basic —— OpenGameArt

| 项 | 内容 |
|---|---|
| 项目名 | Tiny 16: Basic（作者 Lanea Zimmerman） |
| 许可证 | 页面标注 **CC-BY 4.0 / CC-BY 3.0 / OGA-BY 3.0**；页面另注明「Attribution Instructions: Please credit Lanea Zimmerman」 |
| 能借鉴的借鉴 | **纪律二**：整套按 16×16 切、构图极简（尽量少 tile 也能成场景）；**纪律四**：动画只用 2 帧 —— 少帧 + 整块位移的做法正合 GBA 观感 |
| 能复用的复用 | 字体与图块素材可复用（CC-BY，需署名 Lanea Zimmerman）；本单只借鉴结构，不搬素材 |
| 证据 | https://opengameart.org/content/tiny-16-basic |

### 1.2 Tiny RPG - Forest —— OpenGameArt

| 项 | 内容 |
|---|---|
| 项目名 | Tiny RPG - Forest（作者 ansimuz） |
| 许可证 | 页面标注 **CC0**（作者原文：Public domain and free to use on whatever you want, personal or commercial） |
| 能借鉴的借鉴 | **纪律二**：成套 16×16 地块 + 四方向角色动画的**模块拆分**（地块 / 物件 / 角色分表）；**纪律四**：四方向行走帧的组织方式 |
| 能复用的复用 | **CC0 ⇒ 可直接复用**（署名非必需，许可页写明 credit is not required but appreciated）；且随包带 **Phaser 示例代码**，与本仓技术栈同族，最值得优先试用 |
| 证据 | https://opengameart.org/node/81239 |

### 1.3 Tiny16 Tileset —— OpenGameArt

| 项 | 内容 |
|---|---|
| 项目名 | Tiny16 Tileset（作者 FuwanekoGames） |
| 许可证 | 页面标注 **CC-BY 3.0**；作者原文：可自由使用，署名作者或贴链接即可 |
| 能借鉴的借鉴 | **纪律一**：粉调 Gameboy 系的低饱和色相 + 页面自述「somewhat Pokemon inspired」—— 正是宝石系「自然色打底 + 宝石色点缀」的观感参照；可参考它如何用**少量色**撑起一整套场景 |
| 能复用的复用 | 素材可复用（CC-BY 3.0，需署名 Fuwaneko Games）；本单仍只借观感不搬图 |
| 证据 | https://opengameart.org/node/96345 |

### 1.4 Pixel Platformer —— Kenney

| 项 | 内容 |
|---|---|
| 项目名 | Pixel Platformer（作者 Kenney） |
| 许可证 | **CC0 1.0 Universal**（kenney.nl 资产页与 itch.io 资产页均标 CC0；itch.io 页原文：no need to ask permission，attribution not required） |
| 能借鉴的借鉴 | **纪律二**：成套素材在同一网格上切齐（该包为 **18×18** 格）—— 网格纪律本身可借鉴，格距不必照抄 |
| 能复用的复用 | **CC0 ⇒ 可直接复用**；但它是平台跳跃素材，与本仓「俯视小镇」题材不合 ⇒ 只借结构不搬素材 |
| 证据 | https://kenney.nl/assets/pixel-platformer · https://kenney-assets.itch.io/pixel-platformer |

### 1.5 Tiny Dungeon —— OpenGameArt

| 项 | 内容 |
|---|---|
| 项目名 | Tiny Dungeon（作者 Kenney） |
| 许可证 | 页面标注 **CC0**（含 Tiled 示例文件） |
| 能借鉴的借鉴 | **纪律三**：角色 / 怪物在 16px 高度内靠**轮廓**区分身份的做法（剪影优先的实操样本） |
| 能复用的复用 | **CC0 ⇒ 可直接复用**；题材为地牢，本仓题材不同 ⇒ 只借剪影手法 |
| 证据 | https://opengameart.org/node/140886 |

### 1.6 Pixelorama —— Orama Interactive

| 项 | 内容 |
|---|---|
| 项目名 | Pixelorama（像素画与动画编辑器，Orama Interactive） |
| 许可证 | **MIT**（官网 FAQ 原文：free and open-source software (FOSS)，available under the (very permissive) MIT license） |
| 能借鉴的借鉴 | **纪律二/四**的工作台：tile 模式、onion skinning、像素级对齐线、indexed 色彩模式、帧标签 —— 直接对应「16×16 构图」「帧数定档」两项纪律的制作流程 |
| 能复用的复用 | **工具本体可自由使用与再分发（MIT）**；官方 FAQ 明说用它做的画「可商用」，产物版权归作者 |
| 证据 | https://www.pixelorama.org/faq · https://github.com/Orama-Interactive/Pixelorama |

## 2. 调研清单 ↔ 五纪律对照

| 纪律 | 调研项 | 借鉴落点 |
|---|---|---|
| 一 · 调色盘 | 1.3 Tiny16、1.4 Pixel Platformer | 少量色撑一套场景的观感参照；主盘色值来源仍见 PIXEL-PALETTE.md §4 |
| 二 · 图块化 | 1.1 Tiny 16 Basic、1.2 Tiny RPG、1.6 Pixelorama | 16×16 切法、整数格占位、成套模块拆分 |
| 三 · 剪影优先 | 1.5 Tiny Dungeon、1.6 Pixelorama | 16px 内靠轮廓区分身份；编辑器的 onion skin 辅助定剪影 |
| 四 · 帧数 | 1.1 Tiny 16 Basic（2 帧）、1.2 Tiny RPG（四方向） | 少帧 + 整块位移；四方向帧组织 |
| 五 · 导入铁律 | 1.6 Pixelorama | indexed 色彩 + 像素级对齐，避免导出时被插值糊掉 |

## 3. 不确定项与排除项（如实记账，不装确定）

1. **证据获取方式**：本轮的许可信息来自 `web_search` 检回的一手页面摘录
   （OpenGameArt 节点页 / kenney.nl 资产页 / pixelorama.org FAQ）；**`web_fetch` 因本会话权限
   未放行，未二次打开原页逐字复核** —— 正式入库前应按 §1 各条「证据」链接逐包再核一遍（owner D8 纪律）。
2. **LPC 系列（Universal LPC Spritesheet 及其衍生）**：许可为 GPLv3 + CC-BY-SA 3.0 双轨，
   与 owner「**GPL 不用**」冲突 ⇒ **不列入可复用清单**。本仓角色固定用 LPC 是既有拍板，
   但「用」与「把 LPC 素材再分发进仓」是两件事，此处按后者从严。
3. **Lospec 的 DB16 / DB32**：页面未标注许可（沿用 [PIXEL-PALETTE.md](../../PIXEL-PALETTE.md) §4 的记账），
   故本单只作**结构对照**，不列入可复用。
4. **宝可梦素材**：一律不列 —— 版权不清，且宝石系只作色彩语义参照。
5. **许可会变**：CC-BY / OGA-BY 属「需署名」许可，署名文本要随包留档（署名随包）；
   CC0 最省心但**没有追责兜底**，大批量入库前建议先跑 §1.2（Phaser 同族）做小样验证。

## 4. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1 | 2026-12-17 | 新建（task_1797470972526_41）：6 项开源调研（项目名 / 许可证 / 可复用部分），对齐画风五纪律；GPL 与宝可梦素材列入排除项 |
