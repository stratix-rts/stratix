# 第三方许可与署名声明（THIRD-PARTY NOTICES）—— 草案

> # ⚠️ 草案 · 未生效 · 父会话复核后落仓根
>
> **本文件是草案，尚未生效。** 生效条件：父会话（Stratix）复核通过后，才由 owner 决定是否落仓到仓库根目录并随发行版分发。
> 当前状态下**不得**据此对外分发任何第三方代码或素材。

- 任务：task_1797584420079_22（编组任务 mission_1797584253707_30，角色：试墨）
- 性质：**纯文档单**（不引入依赖、不改代码、不发任何外部请求）
- 日期：2026-12-18
- 上游依据：[SELECTION.md](SELECTION.md) §5「许可与署名」（本仓，master `929da1d6` 已含）
- 结论表另见：[LICENSE-LEDGER.md](LICENSE-LEDGER.md)

---

## 0. 本文件的效力与用法

1. **适用范围**：Stratix **World**（用户端；World 仓 = 独立仓库，World 画布 = 其实时渲染画布）引入的第三方代码与素材。
2. **义务强度分档**（这是本文件的核心口径）：

   | 档 | 触发条件 | 义务 |
   | --- | --- | --- |
   | **不触发** | 仅本地开发机使用，不随产品/World 仓/发行版分发 | 无文本随附义务（但仍不得对外声称获得授权） |
   | **触发 · 随包随附** | 该第三方代码随产品或 World 仓分发 | 发行包内随附该许可全文 |
   | **触发 · 逐文件加头** | 该第三方源码被**复制进仓** | 被复制文件的文件头必须带版权行与许可声明 |

3. **三条硬红线**（任一触发即阻断发布）：

   - ❌ 不得把「生成产物 / 演示素材」当作 MIT 覆盖的资产分发（见 §3.2、§3.3）。
   - ❌ 不得改写 Apache-2.0 NOTICE 里的第三方版权归属（见 §2.3）。
   - ❌ 不得在未取得作者书面授权前分发 voxel-pixel-film 的代码或产物（见 [voxel-pixel-film-licensing-draft.md](voxel-pixel-film-licensing-draft.md)）。

---

## 1. ply2d —— MIT

### 1.1 归属与版权行

| 项 | 值 | 出处 |
| --- | --- | --- |
| 包名 / 版本 | `ply2d@0.1.1`（npm） | npm registry 元数据 |
| 许可 | MIT | `npm view ply2d license` → `MIT`；`package.json` 的 `license` 字段 |
| 仓库 | <https://github.com/danielwh2/ply2d>（原名 `sprite-stacking`，已改名） | SELECTION.md:506 |
| 站点 | <https://sprite-stacking.dev> | SELECTION.md:506 |
| 版权行 | `MIT License` / `Copyright (c) 2026 Daniel White` | 上游 `LICENSE` 首两行；SELECTION.md:507 |

### 1.2 LICENSE 全文（逐字 · 上游 `ply2d@0.1.1` tarball 内 `package/LICENSE`）

<!-- BEGIN VERBATIM: ply2d LICENSE -->
```text
MIT License

Copyright (c) 2026 Daniel White

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
<!-- END VERBATIM -->

### 1.3 用法条目与 Stratix 侧义务

| # | 用法 | 是否触发义务 | 义务 |
| --- | --- | --- | --- |
| U1 | **复制 `adapters/phaser/SpriteStack.js` + `SpriteStack.d.ts` 进 World 仓**（上游 README 明写「Copy … into your project」） | ✅ 触发「逐文件加头」 | 复制进仓的文件属于「本软件的实质性部分」，**文件头必须带 MIT 版权行 + 许可声明**；删掉即违规 |
| U2 | 以 npm 依赖方式使用 `ply2d` / `ply2d/scene` / `ply2d/rig` / `ply2d/fx` / `ply2d/importers/*` | ✅ 触发「随包随附」 | 发行包内随附 MIT 全文（即本文件 §1.2）即可，无需逐文件加头 |
| U3 | 仅在开发机上本地跑，不随产品/World 仓分发 | ❌ 不触发 | 无文本随附义务；对外不得声称已获授权 |
| U4 | 用 ply2d **处理**素材（切片条 PNG / `.vox` / 四视图 carve） | ❌ 不触发（就「处理」这一动作） | ply2d 只消费素材、不生成素材；素材本身的著作权与素材来源另算 |

> **⚠️ 实测纠错（须写进落仓动作）：上游适配器文件本身没有版权头。**
>
> 本单逐字核对了 npm `ply2d@0.1.1` tarball 内的 `package/adapters/phaser/SpriteStack.js`：对 `Copyright` / `MIT` / `Licen` 三个关键词做全文检索，**零匹配** —— 该文件首行是功能性注释（"Drop-in Phaser 3 adapter for ply2d horizontal slice strips…"），**不含任何版权行**。
>
> ⇒ 结论：**U1 的正确做法不是「保留」上游版权头（上游没有），而是「进仓时补加」**。
> 落仓时应在文件顶部补写：
>
> ```text
> // Portions copyright (c) 2026 Daniel White
> // Used under the MIT License. See THIRD-PARTY-NOTICES.md for the full license text.
> // Upstream: https://github.com/danielwh2/ply2d  (npm: ply2d@0.1.1)
> // Adaptation note: copied from upstream adapters/phaser/SpriteStack.js; local changes: <逐条列明>
> ```
>
> 这一条比 SELECTION.md §5.1「保留版权行」的措辞更严 —— 因为上游该文件**本身就没带**，单纯「保留」会得到一个没有版权头的进仓文件。

> **附带事实（与许可无关，但决定 U1/U2 的选择）**：`ply2d@0.1.1` 的 `package.json` 的 `exports` 映射里**没有** `./adapters/phaser` 这一条（实测导出面共 17 个键：`.`、`./cache`、`./rig`、`./fx`、`./scene`、`./importers`、`./importers/{vox,aseprite,obj,glb,voxelize,carve,png}`、`./react`、`./style.css`），因此 `import 'ply2d/adapters/phaser'` 会报 `ERR_PACKAGE_PATH_NOT_EXPORTED`；tarball 的 `files` 字段含 `"adapters"`（文件随包发布，但不在导出面上）。⇒ **U1 是当前唯一可行的接法**，也正因如此，U1 的「补加版权头」义务是硬性的。

### 1.4 引用写法（发行版 / 文档内引用时）

```text
ply2d — https://github.com/danielwh2/ply2d — MIT License — Copyright (c) 2026 Daniel White
```

---

## 2. universal-imagegen-agent —— Apache-2.0

> **⚠️ 许可更正（承接 SELECTION.md §5.2）**：owner 概念文档 §四十 原文写「universal-imagegen-agent（npm，MIT）」，**与实测不符** —— 实际是 **Apache-2.0**（`npm view universal-imagegen-agent license` → `Apache-2.0`；`package.json` 的 `license` 字段亦为 `Apache-2.0`）。义务更重，必须按 Apache-2.0 办。

### 2.1 归属

| 项 | 值 | 出处 |
| --- | --- | --- |
| 包名 / 版本 | `universal-imagegen-agent@0.1.2`（npm） | npm registry 元数据 |
| 许可 | **Apache-2.0** | `npm view`；`package.json` → `license: "Apache-2.0"` |
| 仓库 | <https://github.com/SnowSky1/universal-imagegen-agent> | SELECTION.md:517 |
| 版权归属 | `Copyright 2026 SnowSky1` | 上游 `NOTICE` 第 2 行 |
| 血缘 | 独立改编自 OpenAI Codex `imagegen` skill | 上游 `NOTICE` 第 4-5 行 |

### 2.2 LICENSE 全文（逐字 · 上游 `universal-imagegen-agent@0.1.2` tarball 内 `package/LICENSE`）

<!-- BEGIN VERBATIM: universal-imagegen-agent LICENSE -->
```text
Apache License
Version 2.0, January 2004
http://www.apache.org/licenses/

TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

1. Definitions.

   "License" shall mean the terms and conditions for use, reproduction,
   and distribution as defined by Sections 1 through 9 of this document.

   "Licensor" shall mean the copyright owner or entity authorized by
   the copyright owner that is granting the License.

   "Legal Entity" shall mean the union of the acting entity and all
   other entities that control, are controlled by, or are under common
   control with that entity. For the purposes of this definition,
   "control" means (i) the power, direct or indirect, to cause the
   direction or management of such entity, whether by contract or
   otherwise, or (ii) ownership of fifty percent (50%) or more of the
   outstanding shares, or (iii) beneficial ownership of such entity.

   "You" (or "Your") shall mean an individual or Legal Entity
   exercising permissions granted by this License.

   "Source" form shall mean the preferred form for making modifications,
   including but not limited to software source code, documentation
   source, and configuration files.

   "Object" form shall mean any form resulting from mechanical
   transformation or translation of a Source form, including but
   not limited to compiled object code, generated documentation,
   and conversions to other media types.

   "Work" shall mean the work of authorship, whether in Source or
   Object form, made available under the License, as indicated by a
   copyright notice that is included in or attached to the work
   (an example is provided in the Appendix below).

   "Derivative Works" shall mean any work, whether in Source or Object
   form, that is based on (or derived from) the Work and for which the
   editorial revisions, annotations, elaborations, or other modifications
   represent, as a whole, an original work of authorship. For the purposes
   of this License, Derivative Works shall not include works that remain
   separable from, or merely link (or bind by name) to the interfaces of,
   the Work and Derivative Works thereof.

   "Contribution" shall mean any work of authorship, including
   the original version of the Work and any modifications or additions
   to that Work or Derivative Works thereof, that is intentionally
   submitted to Licensor for inclusion in the Work by the copyright owner
   or by an individual or Legal Entity authorized to submit on behalf of
   the copyright owner. For the purposes of this definition, "submitted"
   means any form of electronic, verbal, or written communication sent
   to the Licensor or its representatives, including but not limited to
   communication on electronic mailing lists, source code control systems,
   and issue tracking systems that are managed by, or on behalf of, the
   Licensor for the purpose of discussing and improving the Work, but
   excluding communication that is conspicuously marked or otherwise
   designated in writing by the copyright owner as "Not a Contribution."

   "Contributor" shall mean Licensor and any individual or Legal Entity
   on behalf of whom a Contribution has been received by Licensor and
   subsequently incorporated within the Work.

2. Grant of Copyright License. Subject to the terms and conditions of
   this License, each Contributor hereby grants to You a perpetual,
   worldwide, non-exclusive, no-charge, royalty-free, irrevocable
   copyright license to reproduce, prepare Derivative Works of,
   publicly display, publicly perform, sublicense, and distribute the
   Work and such Derivative Works in Source or Object form.

3. Grant of Patent License. Subject to the terms and conditions of
   this License, each Contributor hereby grants to You a perpetual,
   worldwide, non-exclusive, no-charge, royalty-free, irrevocable
   (except as stated in this section) patent license to make, have made,
   use, offer to sell, sell, import, and otherwise transfer the Work,
   where such license applies only to those patent claims licensable
   by such Contributor that are necessarily infringed by their
   Contribution(s) alone or by combination of their Contribution(s)
   with the Work to which such Contribution(s) was submitted. If You
   institute patent litigation against any entity (including a
   cross-claim or counterclaim in a lawsuit) alleging that the Work
   or a Contribution incorporated within the Work constitutes direct
   or contributory patent infringement, then any patent licenses
   granted to You under this License for that Work shall terminate
   as of the date such litigation is filed.

4. Redistribution. You may reproduce and distribute copies of the
   Work or Derivative Works thereof in any medium, with or without
   modifications, and in Source or Object form, provided that You
   meet the following conditions:

   (a) You must give any other recipients of the Work or
       Derivative Works a copy of this License; and

   (b) You must cause any modified files to carry prominent notices
       stating that You changed the files; and

   (c) You must retain, in the Source form of any Derivative Works
       that You distribute, all copyright, patent, trademark, and
       attribution notices from the Source form of the Work,
       excluding those notices that do not pertain to any part of
       the Derivative Works; and

   (d) If the Work includes a "NOTICE" text file as part of its
       distribution, then any Derivative Works that You distribute must
       include a readable copy of the attribution notices contained
       within such NOTICE file, excluding those notices that do not
       pertain to any part of the Derivative Works, in at least one
       of the following places: within a NOTICE text file distributed
       as part of the Derivative Works; within the Source form or
       documentation, if provided along with the Derivative Works; or,
       within a display generated by the Derivative Works, if and
       wherever such third-party notices normally appear. The contents
       of the NOTICE file are for informational purposes only and
       do not modify the License. You may add Your own attribution
       notices within Derivative Works that You distribute, alongside
       or as an addendum to the NOTICE text from the Work, provided
       that such additional attribution notices cannot be construed
       as modifying the License.

   You may add Your own copyright statement to Your modifications and
   may provide additional or different license terms and conditions
   for use, reproduction, or distribution of Your modifications, or
   for any such Derivative Works as a whole, provided Your use,
   reproduction, and distribution of the Work otherwise complies with
   the conditions stated in this License.

5. Submission of Contributions. Unless You explicitly state otherwise,
   any Contribution intentionally submitted for inclusion in the Work
   by You to the Licensor shall be under the terms and conditions of
   this License, without any additional terms or conditions.
   Notwithstanding the above, nothing herein shall supersede or modify
   the terms of any separate license agreement you may have executed
   with Licensor regarding such Contributions.

6. Trademarks. This License does not grant permission to use the trade
   names, trademarks, service marks, or product names of the Licensor,
   except as required for reasonable and customary use in describing the
   origin of the Work and reproducing the content of the NOTICE file.

7. Disclaimer of Warranty. Unless required by applicable law or
   agreed to in writing, Licensor provides the Work (and each
   Contributor provides its Contributions) on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
   implied, including, without limitation, any warranties or conditions
   of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
   PARTICULAR PURPOSE. You are solely responsible for determining the
   appropriateness of using or redistributing the Work and assume any
   risks associated with Your exercise of permissions under this License.

8. Limitation of Liability. In no event and under no legal theory,
   whether in tort (including negligence), contract, or otherwise,
   unless required by applicable law (such as deliberate and grossly
   negligent acts) or agreed to in writing, shall any Contributor be
   liable to You for damages, including any direct, indirect, special,
   incidental, or consequential damages of any character arising as a
   result of this License or out of the use or inability to use the
   Work (including but not limited to damages for loss of goodwill,
   work stoppage, computer failure or malfunction, or any and all
   other commercial damages or losses), even if such Contributor
   has been advised of the possibility of such damages.

9. Accepting Warranty or Additional Liability. While redistributing
   the Work or Derivative Works thereof, You may choose to offer,
   and charge a fee for, acceptance of support, warranty, indemnity,
   or other liability obligations and/or rights consistent with this
   License. However, in accepting such obligations, You may act only
   on Your own behalf and on Your sole responsibility, not on behalf of
   any other Contributor, and only if You agree to indemnify,
   defend, and hold each Contributor harmless for any liability
   incurred by, or claims asserted against, such Contributor by reason
   of your accepting any such warranty or additional liability.

END OF TERMS AND CONDITIONS

APPENDIX: How to apply the Apache License to your work.

   To apply the Apache License to your work, attach the following
   boilerplate notice, with the fields enclosed by brackets "[]"
   replaced with your own identifying information. (Don\'t include
   the brackets!)  The text should be enclosed in the appropriate
   comment syntax for the file format. We also recommend that a
   file or class name and description of purpose be included on the
   same "printed page" as the copyright notice for easier
   identification within third-party archives.

Copyright [yyyy] [name of copyright owner]

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```
<!-- END VERBATIM -->

### 2.3 NOTICE 原文（逐字 · 上游 tarball 内 `package/NOTICE`）

<!-- BEGIN VERBATIM: universal-imagegen-agent NOTICE -->
```text
Universal ImageGen Agent
Copyright 2026 SnowSky1

This project is an independently adapted derivative of the OpenAI Codex
"imagegen" skill. The unmodified source snapshot used for the adaptation is
preserved under upstream/imagegen/.

The adaptation was made on September 24, 2026. Major changes include:
- replacing Codex-only built-in-tool assumptions with a runtime-neutral CLI;
- adding provider, model, base URL, header, and credential configuration;
- adding a reusable Python library interface and machine-readable output;
- adding a zero-Python Node.js CLI and JavaScript library distributed through
  npm and pnpm;
- adding a validated, one-command installer for the accompanying
  `universal-imagegen` agent skill;
- adding tests, packaging, security guidance, and agent integration docs;
- updating the default model used by new configurations while keeping it
  fully overridable.

The upstream files and this derivative are distributed under the Apache
License 2.0. See LICENSE and upstream/imagegen/LICENSE.txt.
```
<!-- END VERBATIM -->

### 2.4 Stratix 侧义务

| # | 情形 | 义务 |
| --- | --- | --- |
| A1 | 只当 CLI 工具在开发机上跑（不改代码、不再分发） | **义务很轻**：Apache-2.0 §4 的分发义务不触发于「仅内部使用」 |
| A2 | 把**提示词库 / `SKILL.md` / 脚本复制进 World 仓**（World 仓会独立发展，此路径很可能发生） | **义务全触发**：① 附 Apache-2.0 全文（§2.2）；② 附 NOTICE 内容（§2.3）；③ **在被改文件里标注改动**（Apache-2.0 §4(b)）；④ 注明「改编自 OpenAI Codex imagegen skill，原始快照保留于 `upstream/imagegen/`」 |
| A3 | 专利条款（§3） | 作为被许可方通常无需额外动作；若 Stratix 对其做修改并分发，须能说明「修改由我方作出，且不因此主张商标授权」 |
| A4 | `upstream/imagegen/` 快照 | 仓内自带 `upstream/imagegen/LICENSE.txt`（Apache-2.0），无额外传染性问题 |

> **⚠️ 实测补记（落仓时的实操坑）**：npm tarball `universal-imagegen-agent@0.1.2` 里**不含 `upstream/` 目录**（实测解包文件清单共 25 个条目，无任何 `upstream/*`）。而 NOTICE 第 27 行指向 `upstream/imagegen/LICENSE.txt` —— **该路径只在 GitHub 仓里存在，npm 包里不存在**。
>
> ⇒ 若 Stratix 从 npm 包复制材料进 World 仓，则 NOTICE 所指的「原始快照许可证文件」**无法随包带出**。落仓时须：
> - 在 World 仓的 `licenses/` 或 NOTICES 中**额外补一个指针**，写明 `upstream/imagegen/LICENSE.txt` 的来源（GitHub 仓对应路径）；
> - 并把 NOTICE 里那句「See LICENSE and upstream/imagegen/LICENSE.txt」**照抄保留**，不得删改。

> **⛔ 禁止事项**：**不得**把 NOTICE 里的 `Copyright 2026 SnowSky1` 抹掉改写成 Stratix 自己的版权 —— Apache-2.0 §4(d) 明确要求保留归属声明。

### 2.5 引用写法

```text
universal-imagegen-agent — https://github.com/SnowSky1/universal-imagegen-agent — Apache License 2.0 — Copyright 2026 SnowSky1
Independent derivative of the OpenAI Codex "imagegen" skill; the unmodified upstream snapshot is preserved under upstream/imagegen/.
```

---

## 3. image-cockpit —— MIT（附三处额外限制）

### 3.1 归属与获取方式

| 项 | 值 | 出处 |
| --- | --- | --- |
| 获取方式 | **npm 上不存在**（实测 `npm view image-cockpit` → `E404 404 Not Found`）⇒ 只能 `git clone` | SELECTION.md:558；本单实测复核 |
| 仓库 | <https://github.com/dreiachse-cyber/image-cockpit-for-codex-workflows> | SELECTION.md:558 |
| 许可 | MIT（`package.json` 的 `license` 字段 = `MIT`；仓内 `LICENSE` 为 MIT 全文） | 上游 `package.json:5`、`LICENSE` |
| 版权行 | `MIT License` / `Copyright (c) 2026 dreiachse-cyber` | 上游 `LICENSE` 首两行 |
| 仓库内许可文件 | 仅 `LICENSE` 一个，**无 `NOTICE`** | 全仓 `find -iname 'LICENSE*' -o -iname 'NOTICE*'` |

### 3.2 LICENSE 全文（逐字 · 上游仓 `LICENSE`）

<!-- BEGIN VERBATIM: image-cockpit LICENSE -->
```text
MIT License

Copyright (c) 2026 dreiachse-cyber

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
<!-- END VERBATIM -->

### 3.3 三处额外限制（摘要 + 原文出处）

上游 README 把 MIT 的适用范围写得很窄 —— **MIT 只覆盖「仓库内容」本身**，以下三类明确不在覆盖内。分发/引用时必须同时满足这三处的约束。

#### 限制一 · 生成产物不在 MIT 覆盖内

> **原文**（上游 `README.md:51`）：
>
> > The MIT license in this repository covers the repository contents. It does not license, assign, or clear rights for generated images, sprites, animation sheets, animation packs, or other user outputs.
>
> **原文**（上游 `README.md:53`）：
>
> > Generated outputs are user-controlled. Image Cockpit does not provide legal clearance or guarantee copyrightability, exclusivity, non-infringement, or commercial suitability of generated assets. Users are responsible for their prompts, input images, provider terms, project requirements, and jurisdiction-specific legal review.

**摘要**：用 image-cockpit 产出的图/精灵/动画表**不由 MIT 授权**，权利归生成者（Stratix 自己）但**上游不提供任何合法性担保**，也不代为清理上游模型服务的条款。⇒ **Stratix 若把 image-cockpit 的产出用于 World，必须自行厘清权利来源（含所用模型服务的条款），不能拿 image-cockpit 的 MIT 当依据。**

#### 限制二 · 游戏美术不在 MIT 覆盖内

> **原文**（上游 `README.md:17`）：
>
> > _Game artwork in this section belongs to DemonBlade Pixel: Hyakki Senkou and is not covered by this repository's MIT license._

**摘要**：该仓 README「Production Context」段出现的《DemonBlade Pixel: Hyakki Senkou》（妖刀ピクセル：百鬼潜行）游戏美术属该游戏作者，**不在本仓 MIT 覆盖内**。⇒ Stratix 分发/引用时不得把这些游戏美术当作 image-cockpit 的可再分发资产。

#### 限制三 · 非官方、不得暗示与 OpenAI 有关联

> **原文**（上游 `README.md:5`）：
>
> > This project is unofficial and not affiliated with OpenAI. It is a local workspace for generating pixel art, then turning selected pixel-art assets into animation frames and sprite sheets.

**摘要**：该仓是**非官方**项目，与 OpenAI 无隶属关系。⇒ Stratix 在任何文档、NOTICES、发行说明、界面文案里**不得**暗示 image-cockpit 与 OpenAI 存在关联，也不得借它的名字为自家产品背书。

### 3.4 结论：`public/samples/` **不随 Stratix 分发**

> **结论（写入本文件，具有约束力）**：image-cockpit 的 `public/samples/` 目录（实测 17 个受版本控制的 PNG 动画表）**不得**随 Stratix 产品、World 仓或发行版分发，也**不得**当作 Stratix 自有资产使用。

**依据（逐条可复核）**：

| # | 依据 | 出处 |
| --- | --- | --- |
| E1 | 这些文件是**生成产物**（Codex imagegen 本地交接任务的输出），而 README 明写 MIT **不覆盖** generated images / sprites / **animation sheets** | 上游 `README.md:51`；生成来源见 `docs/qa/official-animation-batch-2-to-10.md:29-36`（每张表对应一个 `codex-job-<ts>` 任务 ID）与 `docs/qa/official-animation-next-5.md:33-37`（源图 `basic-androgynous-traveler.png` / `forest-mage-idle.png` 等） |
| E2 | 上游自己声明这些文件只是 **README 演示素材 / 发版审计夹具 / 本地导入 QA 输入**，**不是**受支持的内建动画库面 | 上游 `README.md:44`（"Bundled animation sheets under `public/samples/` are retained as README demo assets, release-audit fixtures, and local import QA inputs. The in-app Official Animation Library remains hidden for now, so these files are not presented as a supported built-in library surface."） |
| E3 | 生成产物由生成者自行负责，上游不提供合法性担保 | 上游 `README.md:53` |
| E4 | 若这些演示素材同时属于《DemonBlade Pixel: Hyakki Senkou》游戏美术，则另受限制二约束 | 上游 `README.md:17` |

> **📌 对 SELECTION.md §5.3 的一处精度补正（不是推翻，是把依据换准）**：SELECTION.md:566 把「`public/samples/` 不得分发」挂在**限制二**（游戏美术不在 MIT 覆盖）之下。本单逐文件核对了这些 PNG 的生成来源（`docs/qa/` 里的 Codex job 记录），它们是**通用角色/法师素材（basic-androgynous-traveler、forest-mage-idle、basic-village-child 等）**，不是《DemonBlade Pixel》的游戏美术 —— 所以限制二不是它们的直接依据。**直接依据是限制一**（生成的 animation sheets 不在 MIT 覆盖内，README.md:51），**限制二是补强依据**（万一某张确属该游戏美术，则再叠加一条）。结论方向不变，但挂错的依据会让落仓人误以为「只要不是 DemonBlade 的图就能用」，因此在本文件里改正。

**落仓动作（交给父会话执行）**：

- ⛔ 不复制 `public/samples/` 任何文件进 Stratix 任何仓库；
- ✅ 若需本地参考，标注出处「image-cockpit `public/samples/`，上游 `dreiachse-cyber/image-cockpit-for-codex-workflows`，生成产物，未获 MIT 覆盖」；
- ✅ World 的美术资产**必须走 Stratix 自己的产出链**（§四十 路线：new-api 图像通道 + uia / ply2d carve），不借用 image-cockpit 的素材。

### 3.5 引用写法

```text
image-cockpit — https://github.com/dreiachse-cyber/image-cockpit-for-codex-workflows — MIT License — Copyright (c) 2026 dreiachse-cyber
MIT covers the repository contents only. Generated outputs and game artwork are NOT covered by the MIT license. This project is unofficial and not affiliated with OpenAI.
```

---

## 4. 落仓动作清单（交给父会话 / owner）

- [ ] **L1** · 复核本草案三处许可文本与上游逐字一致（父会话 diff 抽查上游原文）。
- [ ] **L2** · 决定是否把本文件改名为 `THIRD-PARTY-NOTICES.md` 并落到**仓库根**，随发行包分发。
- [ ] **L3** · 若 World 仓引入 ply2d：给每个复制进仓的适配器文件**补加** MIT 版权头（§1.3 的 U1 纠错项），并在文件内标注本地改动。
- [ ] **L4** · 若 World 仓引入 uia 材料：附 Apache-2.0 全文 + NOTICE 全文，且**不改** NOTICE 中的 `Copyright 2026 SnowSky1`；标注所有被改文件。
- [ ] **L5** · 若 World 仓引入 image-cockpit 代码：附 MIT 全文；**不复制 `public/samples/`**；文档中不暗示与 OpenAI 关联。
- [ ] **L6** · voxel-pixel-film：先取得作者书面授权（见授权函草稿），再决定 `town.c` 产物能否进 World 仓。**未获授权前，默认按「仅本地自用、不分发」执行。**
- [ ] **L7** · 发行前跑一遍「三处红线」检查（§0.3）。

---

## 5. 本草案未决与未覆盖项（如实记录）

1. **voxel-pixel-film 的授权尚未取得** —— 本单**未发送任何外部请求**（邮件 / GitHub issue / 评论一律未发），只起草了授权函草稿，见 [voxel-pixel-film-licensing-draft.md](voxel-pixel-film-licensing-draft.md)。授权取得前，该组件在台账上记为「待获」。
2. **上游模型服务的条款未清** —— image-cockpit 的产出要商用，权利链不止于仓库 MIT（限制一），还牵涉所用图像模型服务的条款；本单**未**代为清这条（超出写范围与本单定位）。
3. **ply2d 的 GitHub 仓与 npm 包一致性未逐文件比对** —— 本单取的是 npm `ply2d@0.1.1` 发布件（用户指定的取原文路径）。若上游仓后续提交给适配器补了版权头，以 npm 发布件为准的结论需要复核。
4. **uia 的 `upstream/imagegen/` 快照未取原文** —— 本单按派单指定的 npm 解包路径取件，而 npm 包内不含该目录（§2.4）。该快照的 `LICENSE.txt` 内容**未**逐字核对。
5. **image-cockpit 未打版本标签引用** —— 上游 HEAD 为 `d837e0d8a4a69ed372256b2a2065594312c9cf1e`（2026-07-29），落仓时应把该 commit 钉进 NOTICES。

---

*本文件为草案，未生效。落仓与生效由父会话复核后决定。*
