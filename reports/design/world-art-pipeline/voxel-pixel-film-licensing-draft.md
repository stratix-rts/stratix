# voxel-pixel-film 授权请求函 —— 草稿

> # ⚠️ 草稿 · 不发送 · 需 owner 决策后人工发送
>
> **草稿 · 不发送 · 需 owner 决策后人工发送**
>
> - ❌ **本单未发送任何外部请求** —— 未发邮件、未开 GitHub issue、未发评论、未发任何 IM。
> - 📌 本文件**只提供可供人工发送的信件正文**；发送与否、发送渠道、署名与落款主体由 **owner 决策**。
> - 🔒 收件人：`juneins`（voxel-pixel-film 作者，<https://github.com/juneins/voxel-pixel-film>）。

- 任务：task_1797584420079_22（编组任务 mission_1797584253707_30，角色：试墨）
- 性质：**纯文档单**
- 日期：2026-12-18
- 上游依据：[SELECTION.md](SELECTION.md) §5.4（行 572-578）、§4 派单建议 4
- 关联：[THIRD-PARTY-NOTICES-draft.md](THIRD-PARTY-NOTICES-draft.md)、[LICENSE-LEDGER.md](LICENSE-LEDGER.md)

---

## 1. 信头与要点（Draft header）

| 字段 | 内容 |
| --- | --- |
| **To** | juneins（voxel-pixel-film author） |
| **From** | `<待 owner 填写：Stratix 项目名 / 署名 / 联系方式>` ⚠️ **留空待填** |
| **Subject** | Permission request: voxel-pixel-film engine + rendered outputs of our own `town.c` scene (Stratix World) |
| **Date** | `<待 owner 填写：发送日期>` ⚠️ **留空待填** |
| **Reply by** | `<待 owner 决定：是否设回复期限>` ⚠️ **留空待填** |
| **Channel** | `<待 owner 决定：GitHub issue / Discussions / 邮件 / 其他>` ⚠️ **留空待填** |

**本函请求的三个层次（英文正文 §2 逐条对应）**：

| 层 | 请求内容 | 若获准 | 若未获准的退路 |
| --- | --- | --- | --- |
| **A** | 在 World 仓内**使用引擎源码**（`engine/*.h`） | 引擎可随 World 仓分发 | 引擎继续留在本地外部目录，不进仓 |
| **B** | 允许**我方自写场景 `town.c` 的渲染产物**（静帧 / 影片）进 World 仓并随产品分发 | 演出素材可进 World 仓 | **产物一律不进 World 仓、不随产品分发**（= 现状） |
| **C** | 允许**我方自写场景文件 `town.c` 本体**进 World 仓 | 场景源码可进仓 | 场景源码留在本地外部目录 |

> ⚠️ **B 是本函的核心问题**，也是 owner 最需要拍板的一条。A 与 B 的性质不同，**必须分开问** —— 合并成一个请求会让作者难以分别答复，也容易把「允许用引擎」误读成「允许发产物」。

---

## 2. 英文正文（Letter body · 草案）

> **Subject: Permission request: voxel-pixel-film engine + rendered outputs of our own `town.c` scene (Stratix World)**
>
> Dear juneins,
>
> I am writing on behalf of the Stratix team. Stratix is a local-first workbench for running multiple coding agents together, and **Stratix World** is its user-facing real-time canvas — a pixel-art medieval town where agent work is staged as visible buildings, characters and tasks.
>
> **How we came to your project.** We discovered voxel-pixel-film while researching rendering techniques for a very different kind of task: our own town scene. Your renderer came up repeatedly because its shared-depth-buffer approach, its 2.5D voxel look and your offline, frame-by-frame discipline matched the visual language we were trying to reproduce in a real-time canvas. We cloned your repository locally and used it as a *reference and as a local-only tool*: we wrote our own scene file `town.c` in our own working directory, rendered still frames and a short clip on our own machine, and studied the output. **Nothing from your project has been distributed, published, or included in any product or release we ship.**
>
> **Why we are writing.** Your repository has no LICENSE file, so we are treating it as *all rights reserved* by default rather than assuming permission. We would like to do two specific things, and we would like your written answer before we do either.
>
> **(1) Use of the engine source code.** Would you be willing to allow us to include parts of your engine (the headers under `engine/`) in the Stratix World repository under a permissive open-source license such as MIT or Apache-2.0, with your copyright and license notice preserved in the files and in our third-party notices file? We would also be happy to send you our patch, if any, before publishing it, and to list you as a contributor where that is accurate.
>
> **(2) The rendered output of our own `town.c` scene.** This is the part we most need clarity on. The scene file `town.c` is **our own original work** — we wrote it ourselves against your engine's API, and it contains no assets, models, code or audio taken from your repository. What we would like to distribute are the **results**: still frames and a short video produced by rendering our own scene with your engine, to be committed into the Stratix World repository and shipped as showcase footage with the product. May we do that? Please note we would be asking this even if our scene were entirely original, because the *rendering* is done by your engine and we do not want to assume that output is ours to distribute merely because the input scene is.
>
> **(3) Our scene file itself.** Separately from the frames: may we include our `town.c` source in the World repository? We believe it is ours, but since it is written against your engine's interface, we would rather ask than assume.
>
> **What we will provide.** For any use you grant, we will:
> - include your copyright notice and the license text alongside the files, and add a third-party notices entry naming voxel-pixel-film and your repository URL;
> - credit your project by name and link to <https://github.com/juneins/voxel-pixel-film> in the relevant README and in the credits screen of the shipped footage;
> - keep the acknowledgement you already make in your README, crediting `@BeyondTheBoxCN` for the rendering ideas that your project credits to them, and note in our own README that our implementation is a reimplementation inspired by that public technical breakdown;
> - not present any of it as your work, and not imply that you endorse Stratix.
>
> **If you would rather we did not.** That is completely fine, and we would like to offer a smaller alternative: a short written note that local, private, non-commercial use of the engine for our own research and validation is acceptable. If you prefer that we stop using it entirely, say so and we will remove it from our workflow — we do not want to keep using someone's work without their consent. Under that fallback we would keep the engine as a local-only external tool, our `town.c` scene and all of its rendered frames would stay in a local directory outside our repositories, **no engine code and no frames would be included in the World repository or in any distributed product**, and we would record the boundary in our own license ledger as "local use only, not redistributed".
>
> **What we are not asking for.** We are not asking for exclusive rights, we are not asking you to warrant that any part of the project does not infringe third-party rights, and we are not asking you to assign rights you may not hold. We are also happy to adapt our request, or to put it in whatever form you consider appropriate — a license file, a written email reply, or a short note in the repository's Discussions or an issue.
>
> To make it easy to answer, it would help us most if you could reply on the three points separately: (1) engine source in our repository, (2) rendered frames of our own scene distributed with the product, (3) our scene source file.
>
> Thank you for your time, and for the work you have put into the project.
>
> Best regards,
>
> `<待 owner 填写：姓名 / 职位>`
> `<待 owner 填写：Stratix 项目名 · 团队 / 公司>`
> `<待 owner 填写：联系邮箱 / GitHub 主页>`

---

## 3. 中文对照说明

### 3.1 逐段对照（英文段 → 中文意图）

| 英文段 | 中文对应 | 意图 / 为什么这么写 |
| --- | --- | --- |
| 开头自我介绍 | 我们是 Stratix 团队；Stratix World 是面向用户的实时画布，像素风中世纪小镇，Agent 的工作被具象化为建筑、角色与任务 | 让作者知道**用途是产品里的演出素材**（对应派单要求的「用途」），且我们的场景题材（小镇）本就源自你的引擎 |
| How we came to your project | 说明我们是**本地克隆 + 本地渲染**，并**如实承认**已本地使用、**尚未**分发任何内容 | 主动披露既成事实，避免作者事后发现「其实早就用了」而失去信任；「未分发」这句同时是请求的事实基础 |
| Why we are writing | 仓库无 LICENSE ⇒ 我们**按默认保留全部权利**处理，不敢默认有授权 | 表态我们读过且尊重版权；把「提问」定位成「补手续」而非「试探底线」 |
| (1) 引擎源码 | 请求 A：允许把 `engine/` 头文件放进 World 仓，许可用 MIT / Apache-2.0，保留版权行与第三方声明；并主动提出**发布前先给你看我们的 patch** | 给出可执行的许可选项，降低作者决策成本；「先给 patch」是姿态，不增加作者负担 |
| (2) `town.c` 渲染产物 | 请求 B（**核心**）：场景文件是我们原创、不含你的资产；但**渲染由你的引擎完成**，所以我们不敢假定产物可分发 | 这是最容易被误解的一点，必须写清「输入是我的、渲染器是你的」。一句话把「产物权利」这个真问题摆上桌，避免作者稀里糊涂答应 |
| (3) 场景文件本体 | 请求 C：允许把我方 `town.c` 源码进 World 仓 | 与 B 分开问。因为它写在你的接口上，作者可能有不同意见 |
| What we will provide | 承诺四件事：随附版权与许可文本、加第三方声明条目、按名署名并链接仓库、在成片中保留你对 `@BeyondTheBoxCN` 的致谢并注明我们是从零重新实现 | 让作者拿到**确定的收益**。特别保留 `@BeyondTheBoxCN` 的致谢链条 —— 你的 README 已声明渲染思路来自该公开技术拆解，我们不把功劳揽到自己头上，这既准确也避免二次侵权争议 |
| If you would rather we did not | 替代选项：只要一句「本地私有非商用使用可以」的书面确认；若你希望我们完全停用，我们就停用；退路是引擎仅作本地外部工具、`town.c` 与全部帧留在仓库外的本地目录、**不进 World 仓、不随产品分发**，并在我们的许可台账里记为「仅本地使用、不再分发」 | 对应派单要求的**替代选项**。措辞上是**三档**退让（书面确认 → 完全停用 → 仅本地不分发），让作者有梯度可选；同时把台账口径先讲清，将来好落账 |
| What we are not asking for | 不要独占权、不要权利担保、不要权利转让 | 主动免责，避免作者担心「签字后要担责」；这是取得书面授权最常见的心理障碍 |
| 结尾三问 | 请按 (1)(2)(3) 分别回复 | **分别答复**是效率关键：一次「yes」解决不了三种不同的授权 |
| 落款 | 全部留空待 owner 填 | 署名主体、联系方式、是否代表公司，**只有 owner 能定** |

### 3.2 发送前 owner 必须决策的事项（⚠️ 本单未代决）

| # | 待决项 | 说明 |
| --- | --- | --- |
| D1 | **署名主体与落款** | 个人 / 公司 / 团队？用真名还是项目名？留空会让函件无法发送 |
| D2 | **发送渠道** | GitHub issue / Discussions / 邮件 / 其他。**选 Discussions 更稳**：公开可见、可留时间戳，且与「请求公开授权」的诉求匹配 |
| D3 | **请求范围（必选）** | A/B/C 三层**全要**，还是只要 B（产物）？**建议全要但允许逐条否决** —— 只问 B 会让作者以为我们要抄引擎 |
| D4 | **是否设回复期限** | 建议**不设**。设期限会显得催促，且这是无偿请求 |
| D5 | **退路档位** | 若作者明确拒绝，是否接受「完全停用」？这会影响 Stratix 后续素材路线（§四十 那条链要重排） |
| D6 | **是否公开引用授权结果** | 若作者同意，是否把回复内容引用进 World 仓的 NOTICES / 致谢屏？建议**要**，这正是 [THIRD-PARTY-NOTICES-draft.md](THIRD-PARTY-NOTICES-draft.md) 需要的证据 |
| D7 | **许可选择** | 若作者选 MIT / Apache-2.0 / 「随便但要署名」，分别对应台账第 4 行的义务差异（Apache-2.0 还需逐文件标注改动） |

### 3.3 纪律声明（如实记录）

- ❌ **本单未发送本函**：无邮件、无 GitHub issue、无 Discussions 帖、无评论、无任何对外请求。
- ✅ 本单只在隔离 worktree 内**起草**文本，未触网联系作者（网络动作仅限 npm registry 取包 + git clone 取上游原文，均为只读取上游）。
- 🔒 若 owner 决定发送，请**人工发送**并把回复回填到 [LICENSE-LEDGER.md](LICENSE-LEDGER.md) 第 4 行（状态：待获 → 已获），同时把授权凭证落进 NOTICES 草案 §2 的许可清单。

---

*本文件为草稿，未生效、未发送。发送与否由 owner 决策后人工执行。*
