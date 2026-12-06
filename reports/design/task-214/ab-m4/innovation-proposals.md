# task_214 · 「让 RTS 整体可用」的创新性设计改进（副驾视角 / MiniMax-M4）

- 作者：minimax/MiniMax-M4（mcode 0.8.4），2026-12-06 23:40–23:55（GMT+08:00）
- 工作目录：`autopilot/task-214-04-openclaw-wing` worktree
- 写入范围：只新增 `reports/design/task-214/ab-m4/innovation-proposals.md` 与 `reports/design/task-214/ab-m4/fx-strips/` 下 13 个文件（12 张 PNG + manifest.json）；未改任何已跟踪文件，未 `git add` / commit / push / 切分支；脚本放 `/tmp/fx-strips.cjs`
- 与两稿的关系：两稿（`kimi-environment.md` / `qimo-environment.md`）与评审（`qimo-environment-review-m4.md` I1–I19 / M1–M17）都聚焦「环境画法」，本文**不重复**其中的已知问题，只回答「整体可用还缺什么」

## 0. 结论先行

### 0.1 三个点名问题的现状裁决

| # | owner 的问题 | 裁决 | 一句话证据 |
|---|---|---|---|
| Q1 | 能否用另一台设备的 ComfyUI + 模型生成建筑 / 环境 / 场景资产 | **完全忽略了** | 全仓 `grep -rniE "comfy|AIGC|diffusion|文生图|LoRA|ControlNet"` 无任何真实命中（命中的全是 `checkpoint` 与「扩散涟漪」）；`assets/` 只有 `fonts` 与 `fx`；建筑与地面 100% 是 Phaser `Graphics` 矢量（`building-layer.ts:130-133`、`ground-layer.ts:100,165`） |
| Q2 | 交互特效是否足够细腻，能否更优 | **部分考虑，但方向错位** | 特效有护栏、有双路由、有 6 类 sheet（`fx-sources.generated.ts:15-118`），但**帧数已经很多**（33–101 帧 @20fps），问题在像素密度与描边语言：sheet 帧 112–256px 被非整数缩到 46–106px 显示，与 64px 角色不在同一像素网格上，且六类**没有一条**有 LPC 角色的 1px 深色外描边 |
| Q3 | 角色状态动画是否与 agent 工作状态绑定 | **只绑了一半，且绑错了层** | 状态绑定做在**程序化姿态层**（`unit-animation.ts:274-296` 前倾 / 微颤 / 进度弧 / 灰度 / zzz），**没有绑到 LPC 动画行**：运行时纹理带只注册了 4 个方向 × walk 8 列（`unit-layer.ts:1188-1200`），且一个 125ms 定时器让**除离线外的所有单位无条件步进 walk 帧**（`unit-layer.ts:1282-1298`）—— 工作 / 卡住 / 摸鱼的单位都在原地踏步 |

### 0.2 离「整体可用」最大的 3 个缺口

1. **数据面没接上，表现层再细也是空转。** 实机证据图 `reports/ui-ab/2026-12-06/task-239-02-02/A-cross-focus-desktop.png`（本轮**未目视**，引用 qimo 稿 §1.2 的实测与评审 §2.2 的目视记录）：顶栏「0 任务 1 单位 0 会话」、左栏「未选中单位」、红字「任务结果读取口未附着」、画布中央「RTS 画布 · 隔离测试 WorldState（非生产数据注入）」，画布里**没有任何一个像素属于语义色**。这是可用性的第一缺口，且**两稿都没有提**。
2. **三种像素密度并存，没有统一的像素网格。** 角色 64px 源帧 × 0.8（`unit-sprite-sheet.ts:53`）、特效 112–256px 源帧 × 0.3–0.7（`fx-sources.generated.ts`）、建筑与地面是矢量 `Graphics`（无像素网格）。评审已指出「Phaser 未开 `pixelArt` / `roundPixels`，角色 0.8 非整数缩放」（`qimo-environment.md` §13-2）。**没人把「1 世界像素 = 1 源像素」写成全局宪法**。
3. **状态表达有「姿态」没有「动作」。** 任务相位只映射到 3 个（running / completed / failed，`task-animation.ts:94-115`；queued / awaiting_approval / cancelled 一律 `'none'`），而 LPC 素材里躺着 15 个动画行（`constants.ts:62-78`：spellcast / thrust / walk / slash / shoot / hurt / climb / idle / jump / sit / emote / run / combat_idle / backslash / halfslash）**一行都没用上**。

### 0.3 本轮目视范围（如实）

- **已目视**：`fx-strips/all-runtime-x3.png`（六类特效按运行时缩放降采样后的帧条，每行最左为 LPC 角色帧作对照）——本文 Q2 的全部视觉结论只来自这一张。
- **已生成但未目视**：`fx-strips/*-native-x3.png`（6 张）与 `*-runtime-x3.png`（6 张）单行图；`set1/shot-02.png`、`shot-03.png`、`A-cross-focus-desktop.png`、`task-213-composed-walk-claude-code.png`。原因：单次运行的内联图像配额。**这些图本文不给目视结论**，只引用两稿 / 评审的实测数字并标注出处。
- 第一轮我曾目视 5 条单行帧条，但那一轮脚本有降采样 bug（只截到每帧左上角而非降采样），**不作视觉证据**，已修复重生成。
- 帧条的生成参数、逐帧不透明像素统计、空帧数见 `fx-strips/manifest.json`（脚本 `/tmp/fx-strips.cjs`，pngjs，透明底合成到 `#0b1114`，×3 最近邻）。

---

## 1. Q1 · 用 ComfyUI + 模型生成建筑 / 环境 / 场景资产

### 1.1 现状查证（已证实）

| 事实 | 证据 |
|---|---|
| 仓库里**没有**任何 AIGC / 扩散模型 / 文生图管线（无脚本、无任务单、无文档） | `grep -rniE "comfy|ComfyUI|AIGC|diffusion|文生图|text2img|图生视频|LoRA|ControlNet"` 全仓命中全部是 `AgentCheckpoint` / `mission.checkpoint` / 「点击涟漪扩散」这类假阳性；`assets/` 仅 `fonts`、`fx`（依赖项未逐项核对，标为**推断**） |
| 建筑**没有任何贴图**，全是矢量 | `building-layer.ts:130-133`（`body` / `crane` / `smoke` 均为 `Phaser.GameObjects.Graphics`）、`drawFoundation:416`、`drawScaffold:436`、`drawTower:557` |
| 地面也是矢量，且用了 WebGL 专有渐变 | `ground-layer.ts:100,165,175`；`ground-layer.ts:218` 注释自述 `fillGradientStyle` 是 WebGL 专有、Canvas 渲染器会忽略 |
| 角色素材是 LPC 开源包，1.3G，`gitignore` 排除，靠脚本安装 | `constants.ts:13-21`、`docs/LPC-ASSETS.md` 头注（`assets/spritesheets/ATTRIBUTION.md` 与 `credits.json` 是**生成物，不许手改**） |
| 特效素材是 pixelfx（MIT，vendor 进仓） | `docs/DESIGN-asset-pipelines.md:20` |
| 资产管线总纲只规划了**两条**烘焙管线（特效 pixelfx / 角色 CharacterComposer），**没有第三条「环境 / 建筑」管线** | `docs/DESIGN-asset-pipelines.md:8-14`，并写死「两条烘焙管线禁止互卷」铁则 |

**两稿各自的素材路线与许可约束：**

- **绘岚（Kimi）稿 = 开源 LPC 包路线。** 素材来自 OpenGameArt 的 LPC 系列（`kimi-environment.md` §11.2 列出 `[LPC] Walls`、`[LPC] Roofs` 等，原文许可 `CC-BY-SA 3.0/GPL v3+`、要求保留 `CREDITS-*.txt` 全部信息）；衍生继续 `CC-BY-SA 3.0`；并明确「一旦改自 LPC 素材或与其形成衍生图集，就按 CC-BY-SA 义务处理，不能因『只改了几个像素』而转标 MIT / CC0」（`kimi-environment.md:266-271`）。
- **砌墨（qimo）稿 = 自绘路线为默认。** 原文 `§12.3 本方案的默认路径：自绘` ——「全部图形是代码画的矩形和线段，**不含任何第三方像素**；色值是按对比度算出来的夜色阶梯，不是从 LPC 调色板抄的。走这条路没有第三方署名义务」（`qimo-environment.md:719-721`）。同时列了 8 个 LPC 候选包作备选（`qimo-environment.md:698-717`），指出 `[LPC] Farm` **包内混档**（风车/水车仅 CC-BY 4.0，其余可 OGA-BY 3.0+ / GPL 3.0+）、`[LPC] Misc` 四档并列、「八个候选没有一个可以笼统写 CC0」；`§12.4` 定下「衍生素材不得标 CC0」「一张图混多档按最严那档」（`qimo-environment.md:723-729`）。这些候选「素材包本身没有下载，包内逐图明细未核」（`qimo-environment.md:696`）。

**一句话**：owner 的问题**在两稿里都没有被考虑** —— 两稿只在「开源 LPC 包 vs 自绘代码图形」之间选。qimo 的自绘路线恰好是 AIGC 最容易接上的位置（同样无第三方署名义务），但它把「无第三方像素」当成了终点，而不是「可替换的素材来源」。

### 1.2 设计：一条「离线作者步骤」的 ComfyUI 资产管线

**定位**：这是**第三条烘焙管线**，与 pixelfx / CharacterComposer 并列、互不共享代码路径（沿用 `DESIGN-asset-pipelines.md:14` 的铁则）。**运行时零依赖 ComfyUI**：产物 PNG + 生成参数入库，运行时只读整图。

#### 管线形态

```
scripts/gen-env-assets.ts        # 离线作者步骤，Node，HTTP 调 ComfyUI
  ├─ workflows/<proto>.json      # workflow JSON（入仓，版本化）
  ├─ POST /prompt                # 提交（client_id + workflow）
  ├─ GET  /history/<prompt_id>   # 轮询直到 status.completed
  ├─ GET  /view?filename=...     # 取图
  ├─ pixelize.ts                 # 确定性后处理（见下）
  └─ assets/env/<proto>/<layer>.png + <proto>.gen.json
```

- **生成参数与产物同入库**：`<proto>.gen.json` 记 workflow 文件名与 sha256、seed、checkpoint 文件名与 sha256、LoRA / ControlNet 名与权重、正/负提示词、采样器与步数、CFG、输出原始尺寸、后处理参数版本。满足 task_214_03 的「原始 PNG 必须可由源码 / 生成步骤复现且体积受控」——**复现性靠 seed 钉死 + 参数入库 + 后处理确定性**（与 `DESIGN-asset-pipelines.md:27` 「烘焙确定性：同输入必同输出」同一条纪律）。
- **体积受控**：入库的是**像素化后的 64×80 / 48×48 / 32×32 PNG**（每张几 KB），原始 1024² 出图**不入库**，只入库 sha256 + 参数。这是硬约束，否则数十张 1024² RGBA 会直接撑爆仓库。
- **CI 门**：`npm run env:verify` 校验 `gen.json` 的参数哈希与 PNG 的 sha256 对得上，对不上就红。不要求 CI 真跑 ComfyUI（那台设备不一定可达）。

#### 像素化（这是成败关键，不是「跑个 img2img」）

高分辨率生成 → **确定性降采样** → **调色板量化** → **描边归一**：

1. **降采样**：固定整数比最近邻（1024 → 64 是 16:1；非整数比会产生不均匀像素宽度，禁止）。建筑 64×80 / 占地 48×48（沿用两稿一致的几何：`kimi-environment.md` §3.1、qimo §2.1）；地面瓦片 32×32。
2. **调色板量化**：对齐 `src/core/theme/visual-spec.ts:47-55` 的七色语义色 + 两稿的环境材质色阶（qimo §4.2 的草地 / 土石 / 木材 / 墙顶三阶）。用固定调色板的最近色（OKLab 距离），**不允许引入调色板外的颜色** —— 这是 AIGC 素材与 LPC 角色同语言的最重要一步。语义色（`#4fc3f7` / `#f0a020` / `#2ecc71` / `#ff5470` / `#8a6bff`）**只准出现在状态件上**，不得被材质吸走（两稿都写了这条：`kimi-environment.md` §4.1、qimo §4.2）。
3. **描边归一**：外轮廓统一 1px 深色描边（与 LPC 角色的 `#200c0d` 一带同语言），材质交界 1px，**2px 只用于外轮廓 / 失败叉 / 焦点**（`kimi-environment.md` §3.2）。生成模型不会给出干净描边，这一步必须是算法：alpha 通道 4-邻域膨胀一圈 → 涂描边色。
4. **每材质最多 3 阶明暗**（`kimi-environment.md` §3.2）：量化后按亮度分 3 档重排，超出的合并。

#### 六态同楼：分层 / 掩码方案（**不要六次独立生成**）

核心：**只生成完工态一张，再拆层**；六态是同一张图的**层的显影组合**，因此不可能出现「六张图对不齐 / 跳位」，也**不新增第二份任务状态**（真相仍是 core 的 `task.status`，渲染只做投影 —— 与两稿 §12 的口径一致）。

| 层 | 内容 | 生成方式 |
|---|---|---|
| L0 地基 | 48×48 四角地基 + 垫层 | **代码画**（复用 qimo §5 的矩形表，零 AIGC） |
| L1 墙体 | 主体墙面 | 完工态整图 → 按高度带切出 |
| L2 屋顶 | 屋顶 + 屋脊 | 同上 |
| L3 窗 | 窗洞 / 窗框 | 同上；窗灯是**独立发光层**（success 色） |
| L4 灯光 | 窗灯 / 屋顶灯 | 代码画（`#2ecc71` / `#f0a020`） |

六态 = 层的显影规则：

- `queued` = L0（地基层）。
- `running` = L0 + **按真实进度逐层显影**：`progress` 0–33% 只显 L1 下半（从底往上逐行 reveal），33–66% 显到 L1 全 + L2 骨架，66–100% 显 L1+L2+窗框。**进度来源是 core 的真实进度**，不是动画循环 —— 这比 qimo 的「施工体 + 吊臂摆动」信息量高得多：用户一眼看出「这单干了多少」。
- `awaiting_approval` = running 的当前显影 + **吊臂停摆** + 紫色 `?` 徽章（`#8a6bff`）。qimo §12.1 与 `kimi-environment.md:279-281` 已指出 `MapBuilding` 需要新增只读派生 `awaitingApproval` / `terminal`，本方案沿用，不改契约。
- `completed` = L0–L4 全显 + 窗灯逐个点亮（`DEMO-PLAN.md:83` 的「200ms 间隔」）。
- `failed` = L0 + **塌陷掩码**：对 L1/L2 施加一张固定的「塌陷」alpha 掩码（自上而下斜切 + 若干缺口），露出地基与断墙；配 `#ff5470` 叉。掩码是**一张手工画的 64×80 单色 PNG**，不是生成物。
- `cancelled` = L0 + 去饱和 + 中性灰斜线（qimo §5.6 的语义）。

**为什么这套比六次生成好**：① 一致性（同一栋楼六态同一像素）；② 体积（1 张 64×80 RGBA + 5 层 = 十几 KB）；③ 可复现（一次生成 + 确定性切层）；④ 状态与进度的**真实**绑定。

#### 模型许可（必须进素材清单）

| 路线 | 许可 | 风险 | 建议 |
|---|---|---|---|
| Flux.1-dev 系 | 非商用（Non-Commercial） | **高**：Stratix 若有商业分发即不可用 | 不用，或只在内部试验 |
| SDXL / SD1.5 系基础模型 | CreativeML OpenRAIL++-M | 中：允许商用但有使用限制条款，衍生素材的署名义务要逐模型看 | 首选；记模型名 + sha256 + 许可全文 |
| Civitai 上的像素风 LoRA | **各异**（CC0 / CC-BY / 仅限个人 / 禁止转售模型本身…） | **高**：LoRA 许可常与基础模型许可叠加，且页面许可会变 | 每个 LoRA 单独记：URL、作者、许可原文、下载日期；商用前逐个核 |
| ControlNet（canny / lineart / depth） | 多为 MIT / Apache-2.0（**待核实**，按具体权重文件） | 低 | 记文件名 + sha256 |

**落地规则**（接 `docs/LPC-ASSETS.md` 的既有机制，不手改生成物）：

- 新增 `assets/env/ATTRIBUTION.md` + `credits.json` 的**生成器输入**（每条：素材名 — 全部作者 — 所选许可 — 来源 URL — Stratix 修改说明），由脚本合并进现有 Credits 入口（qimo §12.5 已给出这个位置）。
- **AIGC 素材与 LPC 素材不得出现在同一张图里**：一旦混层，就按最严那档（CC-BY-SA）走（qimo §12.4 第 3 条）。因此本方案的建筑**只用 AIGC + 代码图形**，不叠 LPC 瓦片。
- 生成物**不得标 CC0**（qimo §12.4 第 4 条）；标「AIGC 生成 + Stratix 修改 + 所用模型许可」。

#### 建筑类型 × 任务类型：让外观编码任务原型

现在 `MapBuilding` 只有位置与三态，**建筑外观不携带任何任务语义**（`src/world/objects/task-building.ts` —— 本轮未直读，标为**推断**，依据是两稿 §12.1 对其字段的描述）。可编码的维度：

- **任务原型 → 建筑形制**：写代码 = 工坊（烟囱 / 齿轮）、调研 = 观测塔（望远镜 / 天窗）、评审 = 议事厅（拱门 / 旗）、设计 = 画室（大窗）、运维 = 锅炉房。**形制差异要靠剪影，不靠颜色**（颜色已被状态语义占满）。
- **优先级 / 规模 → 层高或占地面积**：高优 = 加一层。
- **归属 agent → 门楣徽记 / 旗色**（qimo §14-5 关心深色角色辨识度）。
- **依赖关系 → 地面管线**：前置未解锁的建筑之间画暗色管道，解锁后通亮（`docs/MCP-SPEC.md` 已有「依赖解锁」概念，`isMissionUnlocked` 现算）。这是**两稿都没有**的信息层，直接提升「整体可用性」——用户能看出「为什么这单还没开始」。

**风险**：形制编码会让 64×80 的像素预算更紧；建议**先只做 3 个原型**，且剪影差异必须过灰度测试（评审 §7.2 已证明灰度下六态塌成 5 种外观，形制不能再塌）。

#### 首个试点（最小可行清单）

| # | 资产 | 尺寸 | A/B 验收镜头 |
|---|---|---|---|
| 1 | 建筑原型「工坊」完工态 + 5 层切分 | 64×80 | 与 `task-213-composed-walk-claude-code.png` 角色同屏，zoom 1.0 / 0.6 / 0.3 各一张 |
| 2 | 建筑原型「观测塔」完工态 + 5 层 | 64×80 | 同上 + 灰度版（形制仍可分） |
| 3 | 建筑原型「议事厅」完工态 + 5 层 | 64×80 | 同上 + 红绿色弱版 |
| 4 | 围栏件（直段 / 转角 / 门） | 16×24 / 32×24 | 与 qimo §6.2 的矢量围栏同屏对照 |
| 5 | 地面瓦片组（草地 / 土石 / 铺面，各 3 阶） | 32×32 | 全景 0.3 + 细节 1.0，检查与格网 `#1a2140` 的冲突（评审 M10） |

每个试点都要配「A = 现有矢量 / B = AIGC 像素」同数据对照，并按评审 §7 的口径出灰度 / 色弱 / 窄屏三张。**不生成成功、不编译通过都不算验收**（`kimi-environment.md` §12.4 第 5 条）。

#### 需要 owner 提供的输入（缺一个就只能停在设计）

1. ComfyUI 的地址与端口（形如 `http://<host>:8188`），以及**本机能否访问**（是否需要 Tailscale / SSH 隧道；仓库已有 `stratix-tailscale` 模块）。
2. 已装模型清单：checkpoint（名 + 许可）、LoRA（名 + 许可 + 是否像素风）、ControlNet（名 + 许可）。
3. 那台设备的显存与单张 1024² 出图耗时（决定一次生成几张、是否需要队列）。
4. 商用 / 非商用的分发计划（直接决定 Flux.1-dev 系能不能用）。
5. 是否允许把生成参数（提示词 / seed）入库（涉及是否泄露内部资产命名）。

---

## 2. Q2 · 交互特效是否足够细腻，能否更优

### 2.1 现状盘点（已证实）

**三条来源：**

1. **pixelfx sheet（6 类，MIT，vendor 进仓，build 期烘焙）** —— `src/world/appearance/fx-sources.generated.ts:15-118`（生成物，`scripts/generate-pixelfx-sheets.ts` 产出，`npm run fx:generate`）。六类全部 `fps: 20`、`loop: false`：

| kind | 帧数 | 源帧 | 运行时 scale | 运行时尺寸 | 时长 | 平均覆盖率 | 全空帧 |
|---|---|---|---|---|---|---|---|
| celebrate | 69 | 200×140 | 0.45 | 90×63 | 3450ms | **3.9%** | 3 |
| levelUp | 59 | 256×136 | 0.40 | 102×54 | 2950ms | 11.0% | 4 |
| error | 65 | 152×116 | 0.70 | 106×81 | 3250ms | 13.2% | 6 |
| spawn | 77 | 208×150 | 0.45 | 94×68 | 3850ms | 13.7% | 5 |
| despawn | 33 | 112×92 | 0.60 | 67×55 | 1650ms | 11.2% | 5 |
| command | 101 | 152×232 | **0.30** | **46×70** | **5050ms** | 13.5% | 3 |

（帧数 / 尺寸 / scale / 时长来自 `fx-sources.generated.ts`；覆盖率与空帧数是本轮 `/tmp/fx-strips.cjs` 对 `assets/fx/default/*.png` 的实测，见 `fx-strips/manifest.json`。）

2. **代码路由（运行时逐像素算）** —— 目前**只有一条**生产分流规则：`levelUp → heal`（`code-fx-routing.ts:56-58`）；其余五类「永远走 sheet」（同文件 :17-18）。dev 入口 `src/app/dev/fx-code-dev-main.ts`。护栏 `code-fx-policy.ts`：准入（面积 / 并发）、自适应降频、挤最老实例、离屏停。
3. **task_077 手写交互特效（纯算术 + Graphics 绘制）** —— 框选 / 指令流线 / 翻卡 / 插旗 / 集火五件（`task-fx.ts:302-470`：`selectionWaveSchedule`、`flowDashSegments`、`cardFlipScaleX`、`flagClothScale`、`INTERACTION_FX_STYLE`），绘制在 `task-fx-layer.ts`。规格见 `DEMO-PLAN.md:64-73`（每 40ms 弹一个选择环、800ms 流线淡出、双重涟漪 300ms、旗杆 0.5s + Back.Out 旗面）。
4. **音效** —— Web Audio 振荡器合成（`AUDIO_SYSTEM_DESIGN.md:353-355`：`OscillatorProvider` 为默认，「零依赖，像素风」）。**注意**：文档提到的 `src/stratix-rts/audio/SoundEffects.ts`（5 种合成音效）所在目录 `src/stratix-rts` **在本 worktree 已不存在**（实测 `ls` 失败）—— 音效链的实际落地状态**未核实**。

**预算护栏数值（唯一事实源 `src/core/theme/visual-spec.ts`）：**

- `SPRITE_FX_METRICS`（:541-548）：`maxConcurrent: 4`、`offscreenMarginPx: 96`、`depth: 3`。
- `CODE_FX_METRICS`（:566-580）：`maxConcurrent: 2`、`maxCanvasAreaPx: 40_960`（256×160）、`renderHz: 30`、`minRenderHz: 10`、`frameBudgetMs: 4`、`offscreenMarginPx: 96`、`depth: 3`。
- 触发映射：`fxKindForTaskPhase`（`task-fx.ts:289-300`）—— `completed → celebrate`、`failed → error`、**`started` 与 `awaiting_approval` 不上特效**（理由：头顶浮标已在说这件事）。

### 2.2 真看帧条后的判断

目视对象：`reports/design/task-214/ab-m4/fx-strips/all-runtime-x3.png`（六行，每行 = 1 个 LPC 角色帧（0.8 缩放）+ 该类 10 个等间隔帧，按运行时 scale 降采样后 ×3）。

**跨类结论（只有看过像素才写得出来的）：**

1. **六类没有一条有深色外描边。** 角色有清楚的 1px 近黑描边（评审 §2.1 记为 `#200c0d` 一带），特效全是「无描边的发光 / 点阵 / 柔光」。这是风格不一致的**第一根因**。
2. **多类用渐变与柔光**（error 的穹顶是粉→蓝抗锯齿渐变 + 1px 水平扫描线；levelUp 有柔光晕），而 LPC 是 3 阶平涂。**第二根因**。
3. **像素密度不对齐**：角色 1 源像素 ≈ 0.8 屏幕像素（`unit-sprite-sheet.ts:53`），celebrate ≈ 0.45，command ≈ 0.30。**同一屏里三种像素网格**，细线会被洗成灰边（qimo §13-2 已指出 Phaser 未开 `pixelArt` / `roundPixels`）。**这是「不细腻」的真正原因 —— 不是帧数不够。**
4. **节奏不对齐**：特效 20fps、角色 walk 8fps（`unit-sprite-sheet.ts:47`）。
5. **每类有 3–6 帧完全空白**（实测），纹理与时长都在浪费；`command` 101 帧 / 5.05s 对一次「指令确认」太长。

**逐 kind 结论：**

| kind | 目视所见（`all-runtime-x3.png`） | 判断 |
|---|---|---|
| **celebrate** | 只有散开的 1px 彩色碎点，没有体块、没有描边；平均覆盖率 **3.9%**（六类最低），3 帧全空。运行时 90×63。 | **最该换。** 读起来像噪点 / 灰尘，不像「庆祝」；与角色并排时重量级差一个数量级。帧数（69）完全不是问题。 |
| **levelUp** | 金色点阵椭圆环 + 一根竖直光柱；语义可读（光环），但环在 0.4 缩放下断续成点。 | **可留作底。** 改成 2px 连续描边环 + 3 阶平涂光柱，去掉柔光晕。 |
| **error** | 带水平扫描线的半球穹顶 + 闪电 + 散点；抗锯齿渐变。 | **语义与风格双错，必须重做。** 它是「EMP 冲击」，不是「任务失败」；且是六类里与 LPC 语言冲突最明显的一类。 |
| **spawn** | 紫色传送阵椭圆 + 竖刺 + 扩散环；紫色与 `accent #8a6bff` 同族，是**唯一**与战场调色板对上的。 | **保留。** 环改连续描边、竖刺加 1px 深描边。 |
| **despawn** | 白 / 灰团块烟云，是六类里最「像素画」的一类（体块清楚、有明暗）。 | **保留形状，压暗。** 近纯白在 `#0b1114` 上比角色还刺眼；压到中性灰 + 加 1px 深描边。 |
| **command** | 一根 1px 竖线 + 顶端小闪光，运行时仅 46×70。 | **换掉或大幅缩短。** 战场里几乎看不见；5.05s 对指令确认过长（应 < 1s）。 |

**「是否足够细腻」的直答**：**帧数与时长维度已经过度**（33–101 帧、20fps、1.65–5.05s），**像素维度严重不足**（缩放 0.30–0.70、无描边、有渐变）。继续加帧、继续调 pixelfx 参数都不会让它变细腻 —— 要改的是**渲染口径**（原生目标尺寸烘焙 + 整数缩放 + 描边归一）。

### 2.3 升级路线（每条含许可 / 成本 / 风险）

| 路线 | 做法 | 许可 | 成本 | 风险 |
|---|---|---|---|---|
| **A. 原生尺寸烘焙（推荐先做）** | 让 pixelfx 按**目标运行时尺寸**烘焙（建筑旁特效约 64×64、指令 32×48），运行时 `scale = 1`；把 `frameSize` 与 `scale` 一起改 | pixelfx MIT（不变） | **低**：改 `scripts/generate-pixelfx-sheets.ts` 的输出尺寸 + 重跑 `npm run fx:generate` | 需重做 6 类的视觉调校；索引与 `assets/fx/*.json` 要同步（生成物，不手改） |
| **B. 描边与平涂后处理（推荐同做）** | 烘焙后加一遍确定性后处理：alpha 外轮廓 1px 深色描边 + 亮度量化到 3 阶 + 去渐变 | 自有代码 | 低–中 | 粒子类（celebrate）描边会糊成团 → 粒子应改成「2–3px 方块 + 1px 描边」而不是 1px 点 |
| **C. 关键瞬间手绘补帧** | 只对 `error`（语义错）与 `command`（太细）做手绘像素帧；其余靠 A/B | 自绘，无第三方义务（qimo §12.3 同口径） | 中（每类 8–12 帧） | 手绘件与程序化件风格漂移 → 必须过同一套「描边 / 3 阶 / 网格」检查 |
| **D. ComfyUI 生成像素特效帧序列** | 图生视频 / 帧序列生成 → 抽帧 → 与 Q1 同一套像素化管线 | 取决于模型（同 §1.2 许可表） | 中–高 | **高风险**：帧间闪烁、时序不连贯、风格漂移；建议只用于「烟雾 / 尘土」这类容忍抖动的素材，**不要**用于语义件（error / command） |
| **E. 开源像素特效包** | 候选：OpenGameArt 的 LPC 风格特效 / Kenney particle pack / 0x72 DungeonTileset II 特效件 | **全部待核实**（本轮未核任何一家许可原文） | 低（若许可可用） | 许可与风格都可能不合；接入前必须逐文件核 credits（照 qimo §12.2 的做法） |

**不建议**：继续调 pixelfx 参数追求「更细」。实测已经说明细不下去 —— 1 源像素 = 0.30–0.45 屏幕像素时，任何参数改善都会被降采样吃掉。

### 2.4 怎么验

1. **同数据 A/B 帧条**（本轮已建立方法）：`fx-strips/all-runtime-x3.png` 的形态即验收件 —— 每类一行、角色帧作对照、运行时缩放、`#0b1114` 底。A = 现状，B = 新烘焙，同帧号对齐。
2. **逐 kind 判定项**：① 是否有 1px 深描边；② 是否 3 阶平涂（无渐变 / 无柔光）；③ 1 源像素是否 = 1 屏幕像素；④ 语义是否对（error 必须读成「失败」）；⑤ 空帧数 = 0；⑥ 时长是否合理（指令 < 1s）。
3. **录屏镜头**：完成 / 失败 / 上场 / 下场 / 下指令各一段 2s 录屏，与角色 walk 同屏，检查节奏（20fps vs 8fps）与重量级。
4. **护栏回归**：6 类同屏触发时核 `SPRITE_FX_METRICS.maxConcurrent = 4` 与 `CODE_FX_METRICS`（并发 2 / 面积 ≤ 40,960 / `frameBudgetMs` 4ms）仍成立；reduced-motion 下代码路由不播（`DESIGN-asset-pipelines.md:33`）。
5. **像素口径**：确认真实 Phaser 的过滤方式（`pixelArt` / `roundPixels` 是否开启），否则本轮所有最近邻结论在实机上会更糊（qimo §13-2、评审 §6 第 7 项）。

---

## 3. Q3 · 角色状态动画是否与 agent 工作状态绑定

### 3.1 现状查证（已证实）

**LPC 素材里有 15 个动画行**（`constants.ts:62-78`）：`spellcast`(row 0) / `thrust`(4) / `walk`(8) / `slash`(12) / `shoot`(16) / `hurt`(20) / `climb`(21) / `idle`(22) / `jump`(26) / `sit`(30) / `emote`(34) / `run`(38) / `combat_idle`(42) / `backslash`(46) / `halfslash`(50)，每个占 4 行（上下左右），帧数与循环序列在 `ANIMATION_CONFIGS`（:85-101，例如 `idle: { num: 4, cycle: [0,0,1] }`、`emote` 15 步、`sit: cycle [0]`）。

**运行时到底接了哪几行 —— 答案：只有 walk。**

- `unit-sprite-sheet.ts:33-38`：`UNIT_WALK_CYCLE` = `ANIMATION_CONFIGS.walk.cycle` = `[1,2,3,4,5,6,7,8]`；`UNIT_SHEET_COLUMNS = 9`；`UNIT_SHEET_ROWS = 4`（只有 4 个方向行）。
- `unit-sprite-sheet.ts:67-69`：`unitFrameName(direction, column)` 的帧名是「方向-列号」两段，**帧名里没有动画名**。
- `unit-layer.ts:1188-1200`：纹理带建好后，只为 `row ∈ [0,4)` × `column ∈ UNIT_WALK_CYCLE` 注册帧。**其余 14 个动画行既没被烘进带、也没被注册，运行时不存在。**
- `unit-layer.ts:1282-1284`：一个 `delay: 1000 / UNIT_WALK_FPS`（=125ms）的定时器调 `advanceFrames()`。
- `unit-layer.ts:1289-1298`：`advanceFrames` 遍历全体单位，**除 `online === false` 外无条件** `frameIndex + 1` 并 `setFrame`。**结论：工作 / 卡住 / 摸鱼 / 待机的单位全都在原地走 walk 帧。**

**working 基态对 LPC 角色是换帧还是程序化姿态？—— 纯程序化，整图变换。**

`unit-animation.ts:274-296`：

- `working` = `leanDeg`（前倾）+ `tremorOffsetX`（±1px 微颤）+ `progressArc`（头顶环形进度弧，起点按单位 id 错开）+ `workingSquashScaleY`（每 1.5s 一次 0.9→1.05→1.0）。
- `stuck` = `grayscale` + `alertOffsetY`（❗ 每 2s 弹跳）+ `shakeOffsetX`。
- `slacking` = `zzzSequence`（z→Z→Z 上升淡出）。
- `completed`（:307-321，与基态**正交**的瞬态）= squash → 原地跳 20px → 落地星尘。
- `unit-layer.ts:44-55`：这些值写进 `rig`（旋转 / 位移 / 缩放）与 `head`（进度弧 / ❗ / z）；并且**明确自述**「眨眼 / 天线只对代码绘制形态（占位体）兑现……故有形象的单位保留其余七态，脸部的两件套不叠加（取舍写在这里，别后来人以为是漏做）」。
- 灰度走 `node.sprite.setTint(...)`（`unit-layer.ts:415-417`）。

**相位绑定（`unit-animation.ts:418-427` `resolveBase`）优先级**：`offline → idle`（生命感全停）> 任务相位 `failed` → `stuck` > `status 'error'` → `stuck` > 相位 `running` **或** `status 'busy'` → `working` > 相位 `completed` → `idle` > `idle 且无任务` → `slacking` > 其余 `idle`。

**任务相位只有 3 个**（`task-animation.ts:94-115`）：`running` / `completed` / `failed`；**`queued` / `awaiting_approval` / `cancelled` 一律返回 `'none'`**（:113-114 原文「queued / awaiting_approval / cancelled → 不算忙」），口径对齐 core 的 `syncUnitWorkingStatus`（`task-animation.ts:83-84` 引用 `core/task/manager.ts`；**本轮未直读 `manager.ts`**，标为引用）。

**task_210_03_01 的个性动作 —— 在本 worktree 不存在。**

- `src/core/theme/` 实际只有：`bubble-copy.ts`、`fx-palette.ts`、`motion-spec.ts`、`skin-registry.ts`、`visual-spec.ts`（+ `__tests__`）。**没有 `personality.ts`。**
- `find src -name '*personality*' -o -name '*catchphrase*'` → 无；`grep -rn "task_210_03_01"` 全仓 → 无命中。
- 最接近的现存物：`DEMO-PLAN.md:60`「性格彩蛋池（20% 概率替换，只作用于状态池）：『咖啡呢？』『996 也是要充电的』『又是元气满满的一天』」，实现落在 `src/core/theme/bubble-copy.ts`（`DEMO-PLAN.md:56`）。**这是文案彩蛋，不是动作。**
- 因此「敬礼 / 转圈 / 挠头」这类个性动作**既没有 LPC 换帧，也没有变换** —— 它们不存在。任务书对此的前提与仓库现状不符，如实记录。

### 3.2 矩阵：任务相位 / 单位状态 → 现在的表现 → LPC 可用行 → 建议绑定

| 相位 / 状态 | 现在的表现（已证实） | LPC 表里可用的行 | 建议绑定 |
|---|---|---|---|
| `running` | 原地**走 walk 帧**（125ms 定时器）+ rig 前倾 8° + ±1px 微颤 + 头顶琥珀进度弧 + 1.5s squash；无换帧 | `idle`（3 帧，cycle `[0,0,1]`）作底；`sit`（cycle `[0]`，静帧）表示久坐干活；`spellcast` / `thrust` 作「敲键盘 / 敲锤」的近似 | **停止 walk 步进**；running = `idle` 行（慢放）+ 进度弧 + 工具件叠加（见 §3.3）。任务原型决定用哪一行（写代码 → `sit`；调研 → `idle` + 望远镜件；评审 → `emote`） |
| `awaiting_approval` | **与 idle 完全相同**（`taskPhaseView` 返回 `'none'`，`resolveBase` 落到 `idle` / `slacking`）；头顶无专属标记；`fxKindForTaskPhase` 不播特效（`task-fx.ts:296-298`） | `emote`（15 步循环，适合「举手 / 疑问」）；`idle` | `emote` 行 + 紫色 `?` 气泡（`#8a6bff`）+ **停止一切工作态叠加**（吊臂停摆、进度弧冻结在当前值）。这是当前**最大的语义空洞**：等待审批与闲置在战场上不可分 |
| `completed`（瞬态） | squash → 跳 20px → 落地星尘（`unit-animation.ts:307-321`）；基态仍是 `idle`；另播 `celebrate` sheet（`task-fx.ts:292-293`） | `jump`（cycle `[0,1,2,3,4,1]`）——**现成的跳跃帧**；`emote` | 用 `jump` 行替代程序化抛物线（像素更干净），保留落地星尘；`celebrate` 特效按 §2.3 重做 |
| `failed` | `stuck`：灰度 + ❗ 每 2s 弹跳 + 抖动；`error` sheet（`task-fx.ts:294-295`） | `hurt`（6 帧）——**现成的受击帧** | 进入 `failed` 时播一次 `hurt`（一次性），之后停在 `hurt` 末帧 + 灰度 + ❗。语义从「EMP 穹顶」改成「角色受击」 |
| `cancelled` | 与 idle / slacking 相同（相位 `'none'`） | `idle` + 去饱和 | 短促 `emote` 一次 + 去饱和 + 中性灰标记；与 `failed` 靠颜色 + 形状双编码区分（评审 M12 / M13 的教训） |
| `queued` | 与 idle / slacking 相同（相位 `'none'`） | `idle` | `idle` + 头顶「排队序号」小徽章（真实队列位次，来自 core），让「排着队」与「没活儿」可分 |
| `idle`（有任务） | walk 原地踏步 + 悬浮 bob | `idle` 行（本来就有 3 帧呼吸） | `idle` 行 + 保留 bob（bob 可降为 0，因为 `idle` 帧自带呼吸） |
| `offline` | `resolveBase` → `idle` 基态但生命感全停；**停止步进**（`unit-layer.ts:1293-1295`）；灰显由渲染层叠加 | `sit`（cycle `[0]` 单帧） | `sit` 单帧 + 灰度 + 名字标签半透明。「坐着不动」比「站姿冻结」更像掉线 |
| `error` / `stuck`（agent-link 远端真相） | 与 `failed` 同（`resolveBase` :422） | `hurt` | 同 `failed`，但用**不同徽章形状**区分「任务失败」与「连接故障」（评审已证明只靠颜色不够） |
| `slacking`（无任务空闲） | z→Z→Z 上升淡出；walk 原地踏步 | `sit` / `idle` | `sit` 单帧 + zzz。**关键**：现在 slacking 与 idle 的区别只有头顶 zzz，角色动作完全一样 |
| `selected` / `hover` / `clicked` | 脚下青色旋转虚线环（直径 64px、2s/圈、12 段虚线，`visual-spec.ts:438-439`）；hover 1.1× + 喷口微光；点击白圈 200ms 涟漪 + squash（`visual-spec.ts:440-441`） | 无需换帧 | 保持。**但 hover 放大 1.1× 是非整数缩放**，与 §2 的像素口径冲突 —— 建议改为 1px 白色外描边或 1.25×（整数比） |
| 移动中 | walk 8 帧 @8fps，4 方向；`faceDirection` 就近取轴（`unit-layer.ts:959-969`） | `run`（8 帧）/ `walk` | **保持 walk**（正确）。仅在「急行军」时切 `run` |
| `status 'busy'`（无任务相位） | `working`（`resolveBase` :423） | 同 running | 同 running，但用 `idle` 而非 `sit`（busy 是状态快照，语义更弱） |

**矩阵里最刺眼的三行**：`awaiting_approval` / `queued` / `cancelled` 三个相位**在角色身上完全不可分**（都是 `'none'`），而它们恰好是「agent 到底在干什么」的高频状态。

### 3.3 绑定设计

**分层原则（沿用现有骨架，不推翻）**：`unit-layer.ts:44-55` 已把属性面分成 `container`（移动）/ `rig`（姿态）/ `head`（头顶覆盖）/ `selectionRing`。**新增一层「动画行选择」**，写在 `unit-sprite-sheet.ts`（纯函数）与 `unit-layer.ts`（贴图）之间，不动 `unit-animation.ts` 的姿态层：

1. **相位 → 动画行映射表**放 `unit-sprite-sheet.ts`（纯数据，可单测）：`{ running: 'idle', awaiting_approval: 'emote', completed: 'jump', failed: 'hurt', offline: 'sit', slacking: 'sit', idle: 'idle', moving: 'walk' }`，帧序取 `ANIMATION_CONFIGS[name].cycle`（事实源已在 `constants.ts:85-101`，不另编序列 —— `unit-sprite-sheet.ts:8-13` 已把这条写成禁止事项）。
2. **精灵带扩容**：现在每张带 = 9 列 × 4 行 × 64px ≈ 576×256 ≈ 0.6MB（`unit-sprite-sheet.ts:56-60`），上限 24 张 ≈ 14MB。若加入 `idle`(3 帧) / `emote`(3 帧) / `sit`(1) / `hurt`(6) / `jump`(6) 五行，**每张带约 2.4×**（≈1.4MB），24 张 ≈ 34MB。**必须重新定预算**：要么把 `MAX_UNIT_SHEET_TEXTURES` 降到 12（≈17MB），要么按「常用行」裁剪（例如 `hurt` 只留 2 帧）。**这是硬约束，不解决就会超显存预算**（`PERFORMANCE_GUIDELINES` 的「纹理不许无限增长」）。
3. **步进改为相位驱动**：把 `advanceFrames` 的无条件步进改成「按当前行的 cycle 步进，且只在需要动画的相位步进」；`running` 期间步进 `idle` cycle、`sit` / `offline` 静止。定时器**保留单一**（125ms），不新增常驻时钟（perf 纪律：world 不自己开定时器）。
4. **叠加件补「缺的 LPC 帧」**：LPC **没有**「敲键盘 / 挥锤 / 看望远镜」这些行。补法三选一：
   - **叠加件（推荐）**：做一个 16×16 的「工具件」小图集（键盘 / 锤 / 望远镜 / 放大镜 / 文档），挂在 `rig` 上、角色手部位置，随 `idle` 帧轻微上下。成本最低、风格可控（自绘，无许可问题）。
   - **ComfyUI 生成**：走 §1.2 的同一套像素化管线。**风险高**：LPC 角色的 15 行是逐帧手绘的，生成件很难与任意角色层对齐；只适合做「通用道具」而非「角色动作」。
   - **采购**：LPC 生态有扩展动作包，但许可要逐个核（照 qimo §12.2 的做法），且**待核实**。
5. **reduced-motion 退到哪**：`world/motion.ts` 口径 + `DESIGN-asset-pipelines.md:33`（reduced-motion 不播代码路由）。建议：reduced-motion 下**所有动画行停在 cycle 首帧**（`sit` / `idle` 第 0 帧），保留 ① 灰度 ② 头顶徽章（`?` / `!` / 进度弧的**静态**值）③ 1px 描边。**状态必须仍然可读**（评审 §6 第 1 项的口径）。
6. **帧率 / 图集预算**：角色帧率维持 8fps（`UNIT_WALK_FPS`），不提高到 20fps 去追特效 —— 相反，**特效应降到 10–12fps** 与像素动画同族（见 §2.2 结论 4）。图集预算见第 2 点。

---

## 4. 更多创新改进提案（两稿都没有、且在三个点名问题之外）

按「对整体可用性的影响 ÷ 落地成本」排序。

### 提案 1 · 像素宪法：1 世界像素 = 1 源像素（影响最大 / 成本中）

- **解决哪个缺口**：缺口 2（三种像素密度并存）—— 它同时是 Q2「特效不细腻」和 Q3「换帧会撕裂」的根因。
- **具体做法**：写一份 `docs/PIXEL_CONSTITUTION.md` 并在 `visual-spec.ts` 落成可断言的常量：① 战场开 `pixelArt: true` + `roundPixels: true`（**app 层配置，需另行授权** —— qimo §13-2 已指出）；② 所有素材按目标世界尺寸**原生烘焙**，运行时 `scale` 只允许 1 或 0.5（整数比）；③ 角色 `UNIT_SPRITE_SCALE` 从 0.8 改为 1（64px 帧，本体 32×48，与占位圆直径 32px 的量级关系需重调）—— **建议 1**，代价是角色在屏幕上变大 25%，需与建筑 48×48 占地重新对比例；④ 特效按 §2.3 路线 A 重烘；⑤ 建筑 / 地面从 `Graphics` 矢量改为像素图（或至少把矢量件的线宽锁到整数像素）。
- **落在哪一层**：app（Phaser 配置）+ world/appearance（烘焙参数）+ 一份新文档。
- **与两稿的关系**：两稿都在「像素纪律」里写了 nearest / 关闭平滑（`kimi-environment.md` §3.2、qimo §13-2），但**都只约束自己新画的素材**，没有约束既有角色与特效。本提案把纪律提到全局。
- **风险**：改 `pixelArt` 会让**现有全部矢量件**（建筑 / 地面 / 围栏 / 选择环 / 进度弧）观感变化，需全量回归截图；角色放大 25% 会改变所有布局密度。
- **验证**：同一 WorldState 在「宪法前 / 后」各出一套 5 档 zoom（0.25 / 0.3 / 0.6 / 1.0 / 1.6）截图 + 灰度 + 色弱，逐张核 1px 线是否被洗成灰边。

### 提案 2 · 状态语义补全：把 6 个任务相位全部落到角色与建筑上（影响大 / 成本低）

- **解决哪个缺口**：缺口 3（状态表达有姿态没有动作）+ Q3 矩阵里 `awaiting_approval` / `queued` / `cancelled` 三态不可分。
- **具体做法**：① `task-animation.ts` 的 `taskPhaseView` 从 3 相位扩到 6 相位（`queued` / `running` / `awaiting_approval` / `completed` / `failed` / `cancelled`）—— **仍只做投影，不持第二份真相**（`task-animation.ts:29-31` 的禁止事项）；② `resolveBase` 增加 `awaiting` / `queued` / `cancelled` 三个基态；③ 建筑侧同步（两稿 §12.1 已给出 `awaitingApproval` / `terminal` 派生字段方案）；④ 角色按 §3.3 换行。
- **落在哪一层**：world/appearance（纯逻辑）+ world/objects（贴图）+ core 契约**零改动**（只加只读派生）。
- **与两稿的关系**：两稿都提了「`MapBuilding` 需要 `awaitingApproval` / `terminal` 派生字段」（`kimi-environment.md:279-281`、qimo §12.1），但**只做到建筑**；本提案把它推到角色层，并补上 `queued` / `cancelled`。
- **风险**：相位变多 → 灰度 / 色弱下更容易塌（评审 §7.2 已证明 6 态在灰度下塌成 5 种外观）。**必须同时加形状编码**：每个相位一个**独特剪影**的 16×16 徽章，而不是只换色。
- **验证**：6 相位 × {zoom 1.0, 0.6, 0.3} × {正常, 灰度, 红绿色弱} = 18 张同数据截图，全部两两可分才 PASS（沿用评审 §7.3 的判定口径）。

### 提案 3 · 依赖与流向可视化：让「为什么这单还没开始」看得见（影响大 / 成本中）

- **解决哪个缺口**：缺口 1 的一个前置 —— 即使数据接上了，RTS 也只显示「状态」，不显示「关系」。
- **具体做法**：`docs/MCP-SPEC.md` 已有「依赖解锁」概念（`isMissionUnlocked` 现算、**不是新相位**）。在战场上把依赖画成**地面管线**：前置未解锁 → 暗色虚线；解锁 → 通亮并流向下游建筑；被阻塞 → 红色节点。配合 Q1 的「建筑外观编码任务原型」，用户能一眼看出「这栋观测塔在等工坊」。
- **落在哪一层**：world/objects（新增只读 `DependencyLayer`）+ core **零改动**。
- **与两稿的关系**：两稿都在处理「区域 / 围栏 / 建筑」的静态外观，**没有任何一稿画过任务之间的关系**。这是本文新增的信息层。
- **风险**：依赖图在 35 区域 × 12 任务下会变成蛛网。**必须限量**：只画「当前选中 / hover 的建筑」的上下游（默认不画全图），并遵守离屏停绘。
- **验证**：一个 4 任务链（3 依赖）的实机截图：选中末端任务时 3 条管线高亮；前置完成后管线变色；灰度下仍可读。

### 提案 4 · 溢出与导航：任务多了怎么办（影响中 / 成本中）

- **解决哪个缺口**：两稿都把「每区 > 12 栋 / 全图 > 35 区域会重叠」列为未决风险（`kimi-environment.md` §14 第 4 条、qimo §13 第 9 条），并明确「不能偷偷用分页掩盖」。这是**可用性**问题，不是画法问题。
- **具体做法**：① 小地图加**状态热图**（每区域一个 6 相位色块，1 秒内数出各类数量 —— 评审 §14-1 已把这条写成验收条件，但没人做小地图）；② 区域级「折叠 / 展开」：> 12 栋时区域显示聚合徽章「+N」，点击展开；③ 键盘导航（`Tab` 循环异常任务、`Space` 跳到下一个 `awaiting_approval`）；④ 列表-地图双向联动（任务看板 hover → 战场镜头定位）。
- **落在哪一层**：hud（列表 / 快捷键）+ world（镜头 API）。
- **与两稿的关系**：两稿只给了「不隐藏、不改写、降级装饰」的底线，本提案给交互解法。
- **风险**：折叠会隐藏真实数量 → 必须显示确切数字；快捷键与既有 HUD 快捷键是否冲突**未核实**。
- **验证**：35 区域 × 12 任务压力场景（评审 §14-8 已列）：一张全景 + 一次 `Tab` 循环录屏 + 环境层每帧耗时 p95 ≤ 1ms。

### 提案 5 · 音效与特效同源 + reduced-motion 的「静帧 + 音效」降级（影响中 / 成本低）

- **解决哪个缺口**：表现层各链孤立 —— 特效有 `fxKindForTaskPhase` 单一裁决表（`task-fx.ts:289-300`），音效却另走 Web Audio 振荡器（`AUDIO_SYSTEM_DESIGN.md:353-355`），两条链没有共同的事件表；且 reduced-motion 下「不播代码路由」后**没有任何替代反馈**。
- **具体做法**：把 `fxKindForTaskPhase` 扩成 `fxAndSoundForTaskPhase`（同一张表同时给出特效 kind 与音效 id），让「开工 / 等待 / 完成 / 失败 / 取消」在音画两侧口径一致；reduced-motion 时不播动画，但**播一声短音效 + 显示静态徽章**，保证状态变化仍被感知。
- **落在哪一层**：world/objects/task-fx.ts（表）+ audio provider。
- **与两稿的关系**：两稿完全没提音效。
- **风险**：音效链在本 worktree 的实际落地状态**未核实**（`src/stratix-rts/` 已不存在，见 §2.1）；需先确认 `SoundService` 是否仍是活路径。
- **验证**：6 相位各触发一次，录屏同时录系统音轨；reduced-motion 开关各一次，核「静帧 + 徽章 + 音效」三者齐备。

---

## 5. 建议落地顺序

### 5.1 进 task_214_03 最终 SPEC 的（都是「画法」范畴，与两稿同层）

1. **像素宪法条款**（提案 1 的文档部分）：1 世界像素 = 1 源像素、整数缩放、1px 深描边、3 阶平涂、语义色只给状态件 —— 作为所有新素材的**准入条件**写进 SPEC。**不改 Phaser 配置**（那是另一单）。
2. **六态同楼的分层 / 掩码方案**（§1.2）：L0–L4 分层 + 显影规则 + 塌陷掩码。这是纯素材结构约定，不依赖 ComfyUI 是否到位 —— 用自绘也能落。
3. **状态徽章的形状编码表**（提案 2 的第 ④ 点）：6 相位 6 个独特剪影，灰度 / 色弱下两两可分。评审 M12 / M13 已证明只靠颜色不够。
4. **特效验收口径**（§2.4 的 6 条判定项）+ 原生尺寸烘焙（§2.3 路线 A）的参数约定。
5. **AIGC 素材的许可与署名规则**（§1.2 的许可表 + `assets/env/` 清单位置 + 「不得标 CC0」「不与 LPC 混层」两条）。

### 5.2 另开 LRA 任务（各给一句话任务描述）

| 建议任务 | 一句话描述 |
|---|---|
| task_214_05 · 像素宪法落地 | 开启战场 Phaser 的 `pixelArt` / `roundPixels`，把角色 `UNIT_SPRITE_SCALE` 与六类特效 scale 收敛到整数比，并对全部矢量件做 5 档 zoom 回归截图。 |
| task_214_06 · 角色动画行绑定 | 把单位精灵带从「4 方向 × walk」扩到含 `idle` / `emote` / `sit` / `hurt` / `jump` 五行，步进改为相位驱动（工作态不再原地踏步），并重定 `MAX_UNIT_SHEET_TEXTURES` 预算。 |
| task_214_07 · 六相位投影 | 把 `taskPhaseView` 从 3 相位扩到 6 相位（补 `queued` / `awaiting_approval` / `cancelled`），`resolveBase` 增三个基态，建筑侧同步加 `awaitingApproval` / `terminal` 只读派生；core 契约零改动。 |
| task_214_08 · 特效重烘 | 按原生运行时尺寸重烘 6 类 pixelfx sheet（`scale` 收敛到 1），加 1px 深描边 + 3 阶量化后处理；`error` 与 `command` 两类手绘重做；出同数据 A/B 帧条。 |
| task_214_09 · ComfyUI 资产管线 | 实现 `scripts/gen-env-assets.ts`（提交 workflow → 轮询 history → 取图）+ 确定性像素化后处理 + `gen.json` 参数入库 + `npm run env:verify` 哈希校验；先跑通 3 个建筑原型 × 完工态的试点。 |
| task_214_10 · 依赖流向层 | 新增只读 `DependencyLayer`，按 `isMissionUnlocked` 画选中建筑的上下游管线（默认不全图绘制），离屏停绘。 |
| task_214_11 · 溢出与导航 | 小地图状态热图 + 区域 `>12` 栋折叠（显示确切 `+N`）+ `Tab` / `Space` 异常任务导航 + 任务看板与战场镜头双向联动。 |
| task_214_12 · 音画同源 | 把 `fxKindForTaskPhase` 扩成同时给出特效 kind 与音效 id 的单表，并给 reduced-motion 加「静帧 + 徽章 + 短音效」降级；先核实音效链在当前 worktree 的活路径。 |

### 5.3 立刻能做的两件小事（不需新任务）

1. **修 `advanceFrames`**：工作 / 卡住 / 摸鱼 / 待机单位不该原地走 walk 帧 —— 至少让 `working` / `stuck` / `slacking` 三个基态**停止步进**（`unit-layer.ts:1289-1298`）。这是一行级改动，却能立刻消掉「所有 agent 都在走路」这个最伤可信度的表现。
2. **补 `awaiting_approval` 的头顶标记**：现在它与 idle 完全不可分（`task-fx.ts:296-298` 明确不播特效，`taskPhaseView` 返回 `'none'`）。哪怕先加一个紫色 `?` 气泡，也比现在强。

---

## 附录 A · 本轮证据清单

**目视（1 张）**：`fx-strips/all-runtime-x3.png`。

**生成物（13 个文件，均在 `reports/design/task-214/ab-m4/fx-strips/`）**：`all-runtime-x3.png`、6 张 `<kind>-native-x3.png`、6 张 `<kind>-runtime-x3.png`、`manifest.json`（每类的帧数 / fps / 帧尺寸 / 运行时 scale / 时长 / 逐帧不透明像素统计 / 空帧数 / 帧条取样帧号）。生成脚本 `/tmp/fx-strips.cjs`（pngjs，透明底合成到 `#0b1114`，先按运行时 scale 做最近邻降采样再 ×3；第一版有「只截左上角」的 bug，已修复重生成）。

**读过的源码**：`src/world/appearance/constants.ts`、`unit-animation.ts`、`task-animation.ts`、`fx-sources.generated.ts`、`code-fx-policy.ts`、`code-fx-routing.ts`、`src/world/objects/unit-sprite-sheet.ts`、`unit-layer.ts`（部分）、`task-fx.ts`（部分）、`building-layer.ts`（部分）、`ground-layer.ts`（部分）、`src/core/theme/visual-spec.ts`（部分）。

**读过的文档**：`docs/DESIGN-asset-pipelines.md`、`docs/DEMO-PLAN.md`（§2–§5）、`docs/AUDIO_SYSTEM_DESIGN.md`（部分）、`docs/LPC-ASSETS.md`（头注）、`docs/MCP-SPEC.md`（依赖解锁部分）、两份竞速稿 + 评审。

## 附录 B · 未核实 / 推断（如实标注）

1. **`src/core/task/manager.ts` 的 `syncUnitWorkingStatus` 未直读**，「只有 running 才算忙」引自 `task-animation.ts:83-84` 的注释。
2. **`src/world/objects/task-building.ts` 未直读**，`MapBuilding` 字段现状引自两稿 §12.1 的描述。
3. **`src/core/theme/personality.ts` 不存在**（已实测），任务书关于 task_210_03_01 口头禅与个性动作的前提与本 worktree 不符；「敬礼 / 转圈 / 挠头」在仓库中无实现。
4. **`src/stratix-rts/` 已不存在**，`AUDIO_SYSTEM_DESIGN.md` 提到的 `SoundEffects.ts`（5 种合成音效）是否仍是活路径未核实；`SoundService` 是否接线未核实。
5. **`package.json` / lockfile 未逐项核对**是否含 AIGC 相关依赖（按 `assets/` 只有 `fonts` + `fx` 推断为无）。
6. **OpenGameArt / Kenney / 0x72 等开源像素特效包的许可全部「待核实」**，本轮未核任何一家原文。
7. **Flux.1-dev / SDXL / Civitai LoRA 的许可条款**为通识性判断，**未逐条核对原文**；商用前必须逐个核。
8. **`set1/shot-02.png` / `shot-03.png` / `A-cross-focus-desktop.png` / `task-213-composed-walk-claude-code.png` 本轮未目视**（内联图像配额），相关判断均标注为引用两稿或评审的实测 / 目视记录。
9. **模型许可与 `docs/PERFORMANCE_GUIDELINES.md` 的具体条款未逐条对照**，纹理预算（24 张 × 1.4MB ≈ 34MB）为本轮推算，需按该文件核实上限。
