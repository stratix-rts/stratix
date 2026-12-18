# 许可台账（LICENSE LEDGER）—— World 美术管线

> # ⚠️ 草案 · 未生效 · 父会话复核后落仓根
>
> 本台账是 [THIRD-PARTY-NOTICES-draft.md](THIRD-PARTY-NOTICES-draft.md) 的结论索引。两份文件均为**草案**，未生效。

- 任务：task_1797584420079_22（编组任务 mission_1797584253707_30，角色：试墨）
- 性质：**纯文档单**
- 日期：2026-12-18
- 上游依据：[SELECTION.md](SELECTION.md) §5「许可与署名」（master `929da1d6` 已含）
- 许可全文：见 [THIRD-PARTY-NOTICES-draft.md](THIRD-PARTY-NOTICES-draft.md)

---

## 0. 状态词表

| 状态 | 口径 |
| --- | --- |
| **已获** | 许可已由上游明示授予（MIT / Apache-2.0 自动授权），无需另行谈判即可在满足义务的前提下使用 |
| **待获** | 上游未明示授权，**必须**先取得作者书面授权才能分发 |
| **明确排除** | 上游明示该项**不在**其许可覆盖范围内，Stratix **不得**按该许可使用 |

## 0.1 义务强度三档（与 NOTICES §0.2 同口径）

- **不触发** —— 仅本地使用、不随产品/World 仓/发行版分发。
- **随包随附** —— 第三方代码随产品分发 ⇒ 发行包内随附许可全文。
- **逐文件加头** —— 第三方源码被复制进仓 ⇒ 被复制文件的文件头必须带版权行 + 许可声明。

---

## 1. 结论表（四组件）

| # | 组件 | 许可（实测） | **状态** | 义务摘要 | 依据（SELECTION.md §5 行号 + 上游文件路径） |
| --- | --- | --- | --- | --- | --- |
| 1 | **ply2d** | **MIT**（Copyright (c) 2026 Daniel White） | **已获** | ① 随包随附：发行包内随附 MIT 全文；② **逐文件加头**：复制 `adapters/phaser/SpriteStack.js` / `.d.ts` 进 World 仓时，文件头必须带版权行 + 许可声明 —— **且上游该文件本身没有版权头（实测零匹配），故须「补加」而非「保留」**；③ 仅本地跑不触发分发义务；④ MIT 无署名展示 / copyleft / 专利授权 / 源码公开要求 | SELECTION.md §5.1 行 504-514（出处 506 / 版权行 507 / MIT 义务 508 / 侧义务 509）<br>上游 `ply2d@0.1.1` npm tarball → `package/LICENSE`（1069 B，md5 `ba9c4ed0a9ed865b94325d076f41e6ee`）<br>`package/adapters/phaser/SpriteStack.js`（无版权行，实测 grep 零匹配）<br>`package/package.json` 的 `exports`（17 键，**无** `./adapters/phaser`）与 `files`（含 `"adapters"`）<br>`package/README.md:194`「Copy adapters/phaser/SpriteStack.js (and SpriteStack.d.ts) into your project.」 |
| 2 | **universal-imagegen-agent** | **Apache-2.0**（Copyright 2026 SnowSky1）<br>⚠️ **更正**：§四十 原写 MIT，实测为 Apache-2.0 | **已获** | ① 随包随附：Apache-2.0 **全文** + **NOTICE 全文**；② 复制提示词库 / `SKILL.md` / 脚本进 World 仓 ⇒ 义务全触发（附全文 + 附 NOTICE + **在每个被改文件标注改动**（§4(b)）+ 注明改编自 OpenAI Codex imagegen skill）；③ **不得**改写 NOTICE 中的 `Copyright 2026 SnowSky1`；④ 专利条款（§3）作为被许可方通常无需额外动作；⑤ 仅本地当 CLI 跑 ⇒ 义务很轻 | SELECTION.md §5.2 行 515-554（出处 517 / **更正** 518 / NOTICE 原文 521-543 / Apache 义务 545-550 / 实际影响 551）<br>上游 `universal-imagegen-agent@0.1.2` npm tarball → `package/LICENSE`（10776 B，md5 `0bfdc0ac8ba46ed583d8fccc1e347dff`）、`package/NOTICE`（1026 B，md5 `3a3f939e9e3c49a031f5d1c5148969a1`）<br>⚠️ npm 包内**不含** `upstream/` 目录（解包 25 条目实测），NOTICE 指向的 `upstream/imagegen/LICENSE.txt` 只在 GitHub 仓存在 ⇒ 落仓须补指针、NOTICE 照抄不改 |
| 3 | **image-cockpit** | **MIT**（Copyright (c) 2026 dreiachse-cyber）<br>⚠️ **仅覆盖「仓库内容」** | **已获**（仓库代码部分）<br>**明确排除**（生成产物 / `public/samples/` / 暗示 OpenAI 关联） | ① 随包随附：MIT 全文；② **明确排除**：MIT **不覆盖** generated images / sprites / **animation sheets** 等生成产物 —— Stratix 用它产出的素材权利须自行厘清（含所用模型服务条款）；③ **明确排除**：该仓 README 的游戏美术（《DemonBlade Pixel: Hyakki Senkou》）不在 MIT 覆盖内；④ **明确排除**：**不得**暗示与 OpenAI 存在关联（上游自述 unofficial and not affiliated with OpenAI）；⑤ **`public/samples/`（17 个 PNG）不随 Stratix 分发** | SELECTION.md §5.3 行 556-570（出处 558 / 限制一 560-564 / 限制二 566 / 限制三 568 / 义务 570）<br>上游 `https://github.com/dreiachse-cyber/image-cockpit-for-codex-workflows` @ `d837e0d8a4a69ed372256b2a2065594312c9cf1e` → `LICENSE`（1072 B，MIT 全文）、`package.json:5`（`"license": "MIT"`）<br>`README.md:5`（非官方）、`README.md:17`（游戏美术不在 MIT 内）、`README.md:44`（samples 定位为演示/审计/QA 夹具）、`README.md:51`（**生成产物不在 MIT 内**）、`README.md:53`（不提供合法性担保）<br>`docs/qa/official-animation-batch-2-to-10.md:29-36`、`docs/qa/official-animation-next-5.md:33-37`（samples 的 Codex 生成来源）<br>npm `npm view image-cockpit` → **E404**（本单复核） |
| 4 | **voxel-pixel-film** | **无 LICENSE / COPYING / NOTICE** ⇒ 无明示许可 = **默认保留全部权利** | **待获** | ⛔ **未获作者书面授权前**：不得分发其代码或衍生作品 —— 包括 `engine/*.h` 引擎源码、`town.c` 渲染出的静帧 / 影片、以及任何随产品或 World 仓发布的产物。✅ **本地自用 / 内部验证不受此限**（未发生分发）。本单已起草授权函，**未发送** | SELECTION.md §5.4 行 572-578（出处 574 / 事实 575 / 判断 576 / 动作 578）<br>上游 `https://github.com/juneins/voxel-pixel-film`（本地 `/home/hotjp/Work/voxel-pixel-film`，单 commit `ea7d4bc`）→ 实测在 `git ls-files` 全量清单中检索 licen / copying / notice 三类文件名，**零命中**；`README.md` 末段「致谢」原文（逐字，见下方 §2）<br>授权函草稿：[voxel-pixel-film-licensing-draft.md](voxel-pixel-film-licensing-draft.md) |

---

## 2. voxel-pixel-film · README「致谢」段原文（逐字 · 作为「无许可声明」的佐证）

上游 README 末尾**只有**这段致谢，**没有**任何许可授予条款 —— 这是「默认保留全部权利」判断的直接依据。

<!-- BEGIN VERBATIM: voxel-pixel-film README 致谢段 -->
```text
渲染思路（共享深度缓冲、深度不加偏置、高光柔压 V = m/(1+0.68m)、世界锁定 4×4 Bayer 抖动）
来自 [@BeyondTheBoxCN](https://x.com/BeyondTheBoxCN/status/2132076497749917759) 的技术拆解，这里是从零重新实现的一版。
```
<!-- END VERBATIM -->

---

## 3. 一句话结论

**三组件已获、一组件待获、且 image-cockpit 的「生成产物面」被上游明确排除。**
当前唯一阻断 World 素材链分发的红色项是 **voxel-pixel-film**：授权函已备好但**未发送**，需 owner 决策后人工发送；在此之前该组件一律按「仅本地自用、不分发」执行。

---

*本文件为草案，未生效。落仓与生效由父会话复核后决定。*
