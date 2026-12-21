# Stratix World 北极星：产品与技术描述整合 + 版本情报 + 追问清单 + 拆解草案

- 任务：task_1797829264102_15（编组任务 mission_1797827415163_13，角色：照野 · `newapi/glm-5.4`）
- 性质：**纯文档单**（零代码、零 npm 安装、零依赖变更；不 push / 不开 PR / 不 merge）
- 日期：2026-12-21；外部版本情报抓取时点：**2026-12-21 13:04 CST**（Asia/Shanghai）
- 上游依据（只读）：
  - [OWNER-REVIEW-2026-12-14.md](../../reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md) §二十九–§四十一（重点 §三十 / §三十三 / §三十七 / §三十八 / §三十九 / §四十 / §四十一）
  - world-art-pipeline 五件：[SELECTION.md](../../reports/design/world-art-pipeline/SELECTION.md) / [SPIKE-LOD-MAP.md](../../reports/design/world-art-pipeline/SPIKE-LOD-MAP.md) / [SPIKE-PHASER.md](../../reports/design/world-art-pipeline/SPIKE-PHASER.md) / [LICENSE-LEDGER.md](../../reports/design/world-art-pipeline/LICENSE-LEDGER.md) / [THIRD-PARTY-NOTICES-draft.md](../../reports/design/world-art-pipeline/THIRD-PARTY-NOTICES-draft.md)
  - [SYNTHESIS.md](../../reports/design/task-214/concepts/SYNTHESIS.md) / [PLAY-LAYER.md](../../reports/design/task-214/concepts/PLAY-LAYER.md) / [innovation-proposals.md](../../reports/design/task-214/ab-m4/innovation-proposals.md)
  - [`docs/hud-redesign-proposal.html`](../hud-redesign-proposal.html)（v3.4 前置 · HUD 布局重构论证）
  - Stratix World 仓（`/home/hotjp/Work/stratix-world`，只读）：`README.md` / `AGENTS.md` / `package.json` / `adapters/phaser/` / `packages/contracts/src/world-sync/protocol.ts`

## 0. 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797829264102_15/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797829264102_15
```

**怎么读这篇**：§A 是「做成什么样、用什么做」，§B 是「外部件现在什么版本、能不能用」，§C 是「拆单前必须问 owner 的事」，§D 是「第一批怎么拆」。每个外部事实都带来源链接与抓取日期；推断都标「推断」，没核的都标「未核」。本单**没有跑任何渲染、没有出任何截图**——所有像素/帧时间数字都引自仓内已有 spike 报告并注明出处，不伪造视觉证据。

---

## §A 产品与技术描述

### A.1 产品愿景

> **把「一台电脑里所有 agent 的活」画成一颗可以无限缩放的星球：缩到最远是一颗完整的星球，放大到任何一个工位上的任务条，中间不切场、不换视觉语言。**（§四十一 owner 定；Stratix World 之名即为此）

三条支撑，每条都有 owner 拍板的出处：

| # | 支撑 | 内容 | 出处 |
| --- | --- | --- | --- |
| 1 | **一种视觉语言贯穿七层** | 体素天生是 3D；星球 = 体素球，sprite stacking 本身就是分层体素的 2D 投影 ⇒ 从轨道到工位保持同一种「假 3D 像素」语汇（§四十一）。画风纪律 = §二十九 更正后的五条（调色盘 / 图块化 / 剪影 / 帧数 / 导入过滤），配色参照宝可梦宝石系 | §二十九、§四十一 |
| 2 | **真相唯一，层层都是投影** | World 仓是视图壳、没有大脑；mission / task 的相位只在 server；画布上任何一层都是 server `WorldState` 的只读投影（含回放 `worldAt(t)` 同一纯函数） | §三十八、SYNTHESIS §0/§2、World `AGENTS.md` §0–§1 |
| 3 | **单机极致，不做云端协同** | 产品收窄到「在一台电脑里干好活」：本机多个 CLI agent 并行 → 星球 = 本机；不做多机协同、不做编排协议、不做分布式队列 | `docs/PRODUCT-atlas.md` 第 4 行「定位：单机产品」（在 `docs/product-atlas` 分支，**不在 master**；本单 `git show origin/docs/product-atlas:docs/PRODUCT-atlas.md` 读出） |

与 MVP 的关系（必须说清）：**北极星不改变 MVP 优先级**。§三十四 的战略转向「用户面优先、尽快上线」仍然有效——MVP 是阶梯的 L2–L5（小镇到工坊），L0–L1（星球/区域）是通过 spike 证明可行后再**往上加**的层，不是上线前置。

照野（HUD 视觉 worker）的一条设计输入：**读数先于氛围**。每一层先回答「缩略视角下一眼必须读出什么」（见 A.2 的「一眼读出」列），再谈氛围；性能与 reduced-motion 降级是设计的一部分，不是补丁。

### A.2 缩放阶梯七层

七层来自 §四十一；ZM 轴来自 §三十七.5（1.0 镇区沙盘 / 1.6 街景 / 2.6 工位剖切 / 4.x 任务条）——L2–L6 与现有四档一一对应，L0–L1 是新增的更远端。**L0/L1 的「数据来源」是待契约定稿的（见 Q6/Q7），表内给的是默认假设。**

| # | 层 | 画面上看到什么 | 一眼必须读出（缩略视角） | ZM | 渲染路径（建议） | LOD / 几何技术 | 数据来源 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| L0 | **星球** | 一颗完整体素球（轨道视角）：海陆、大陆、亮点 | 本机产线总览：哪里有活、几个项目在跑（亮点 = 活跃小镇） | 新增（远于 1.0） | **新渲染面**（候选见 D.1 三臂）；低精度 icosphere 体素壳 → 屏幕空间 | ①球面 LOD（icosphere / cube-sphere quadtree 分块）②星球尺度浮点精度（camera-relative rendering / origin rebasing）④流式加载（按视野锥预载）⑤确定性程序生成（种子化） | 聚合：项目列表 + 活跃度摘要（**待契约**，Q7） |
| L1 | **区域** | 大陆轮廓、biome、小镇之间的路网 | 项目分组：哪些项目同属一区域；跨项目依赖/流向 | 新增 | 同上，精度提一级（地表中体素） | 同上 + ⑤细节层手工/agent 打磨 | 项目元数据 + 依赖图（待契约） |
| L2 | **小镇** | 六设施围合广场 + 调度钟楼 + 编组任务看板（§三十七.2 域模型） | 项目健康度：哪些设施在忙、哪里堵（评审紫顶等专属色三件套） | 1.0 | 设施 = ply2d `SpriteStack`（切片条）；屋顶关（§三十 远景） | ③层间无缝过渡（体素密度连续变化 vs cross-fade） | mission / 任务状态聚合（world-sync 快照） |
| L3 | **街景** | 街道、树、角色（点选尺寸） | 哪个 agent 在哪、往哪走（位置即状态，§十一） | 1.6 | ply2d 栈 + 环境层（imagegen 地表贴图，A.4 ②） | 视口裁剪；树冠 Dark silhouette（`setTintFill`，SPIKE-PHASER §3.3） | `unitPoseAt` 位置投影（纯函数，不落库） |
| L4 | **剖切** | 掀顶 + 拆近侧两墙（Sims 剖切，§三十七.4） | 屋里有谁、哪个工位空/忙 | 2.6 | ply2d 掀顶（`spread` / `explode()`）+ **自研拆墙**（按格剔除，方案未定 Q9） | 几何级剔除；worker 被近墙遮挡时该墙自动降透明 | 设施内工位占用 |
| L5 | **工坊** | 工坊内景：工位、设备、身份道具（书堆/画架/天线…） | 每个工位的任务相位（六态） | 2.6–4.x | 2D 室内层（tile / 切片条）；可走 core 渲染双管线（A.3） | 室内场景独立加载 | 任务列表 + 状态 |
| L6 | **工位 / 任务条** | 单个工位：任务条、agent 名、进度、产物 | 这单卡在哪、等谁批准 | 4.x | **不在画布内** —— HUD/DOM 层（Vue），走 `hud-redesign-proposal` 的信息三层级 | HUD 脏检查而非全量重建（World `AGENTS.md` §2） | 任务详情（REST / WS） |

五项核心技术项（§四十一）落到层上的对应：①球面 LOD → L0/L1；②浮点精度 → L0→L2 的连续缩放；③层间过渡 → 全部层间缝；④流式加载 → L0/L1；⑤确定性程序生成 → L0/L1（小镇位置/形态可复现）。

参照系（§四十一）：Google Earth（球面 LOD）、Spore（星球→生物缩放）、Outer Wilds（连续尺度）、No Man's Sky（确定性程序生成星球）。

### A.3 渲染架构

#### A.3.1 引擎与渲染基线（现状事实）

| 事实 | 出处 |
| --- | --- |
| 现役引擎 Phaser `^3.90.0`（World 仓 `package.json`；本机共享检出 `node_modules/phaser` 实装 3.90.0） | World `package.json`；本单 `grep` 实测 |
| **大地图 LOD 的生产路径 = A-1「Phaser 3.90 WebGL 切口」**：N=1000（1918 个显示对象）p95 **37.9 ms**（66 ms 预算内，余量 43%），1918 个显示对象被 MultiPipeline 合批成 **1 次 `gl.drawArrays`** | SPIKE-LOD-MAP §3.1 / §6.2 |
| canvas2d 直渲 = **有条件 fallback**：必须显式写 `willReadFrequently`（否则帧索引 101 处一次性退化 2.5×–9.6×），并加钉子测试；canvas2d 压测 ≥ 150 帧 | SPIKE-LOD-MAP §3.3 / §6.3 / §6.4 |
| 该三选一结论**只覆盖「大地图这一处」的渲染需求，不是引擎选型已定** | SPIKE-LOD-MAP §6.0 |
| ply2d = 「单个可旋转物体的实时显示内核」，不是整场美术管线；镜头、缩放、点选全部仍走 Phaser（**两套相机不能并存**） | SELECTION §0.2 / §1.3 |
| 适配器硬编码 `setDepth(y)`（实测 560）≠ Stratix 的 `BUILDING_DEPTH.building = -2` ⇒ 接进战场前**必须覆盖 depth**，否则盖住全场最上层 | SPIKE-PHASER §3.1.2–3.1.3 |
| 渲染热路径纪律：不许每帧分配 / 每帧新建对象 / 每帧字符串拼接 | World `AGENTS.md` §2 |

#### A.3.2 ply2d 三判断

「三判断」= 决定 ply2d 能不能当 L2–L5 实时内核的三个 go/no-go，全部以仓内实测为据（不是读 README 脑补，SELECTION §4 拆单原则）：

| # | 判断 | 结论 | 实测依据 | 遗留条件 |
| --- | --- | --- | --- | --- |
| ① | **接不接**（接口 + 性能） | ✅ **接**（条件接） | 接口 14/14 命中 Phaser 3.90，上游零改动（SPIKE-PHASER §3.1）；N=120 栈 avg 17.0 ms / p95 19.3 ms / max 47.7 ms，均在 66 ms 预算内；每栈边际 ≈ 0.136 ms/帧；堆 ≈ 65.6–74.6 KB/栈（§3.4） | depth 覆盖；每栈 80 个 display object（`shadow:false` 直接减半）；压测为 **SwiftShader 软件光栅化口径**，120 栈时 wall fps 已掉到 46.35，绝对值不可当 GPU 预算 |
| ② | **描边缺口**（视觉语言） | ✅ **建筑尺度：无描边可接受**；⚠️ **星球尺度：待重测** | 适配器无 outline 面（整张 Phaser 画布 `#161a20` 像素 = 0）；core 描边只贡献 1760 px = 物体像素的 11%、1 px 单色；§三十七 town 视觉语言本就不含描边（靠材质明度 + 投影 + 遮挡族）（§3.2） | 北极星把场景从「一屏几栋」推到「缩略星球」，像素预算更小 ⇒ 描边对剪影可读性的贡献要在新尺度重测（A.3.3 计划） |
| ③ | **投影缺口**（几何） | ⚠️ **未解，是接进 L2–L5 前的最大未决项** | 适配器只有 `yaw` + `squash`，无 `pitch` / `roll` / `lightDir`；渲染的是「层片堆」而非 core 的实体投影 ⇒ 复现不了 §三十七 的 45° dimetric（B3 栏 vs A 栏，§3.1.3 / §3.5） | 三条路：接受伪轴测 / core 渲染双管线 / fork 适配器加 pitch（MIT 允许，须保留版权头并标注修改，Q10） |

另三条 SELECTION §0.2 的判断一并收录：ply2d 不必自研（MIT 直用）；§三十七 的 Sims 剖切 ply2d **不直接给**（掀顶可近似、拆墙无 API）；imagegen 链路断在图像模型这一环（见 A.4）。

#### A.3.3 outline 缺口对策：实测计划（自研描边 vs core 渲染双管线）

> 这是**计划**，本单未执行。建筑尺度的结论已由 SPIKE-PHASER §3.2 关闭（不补描边）；本计划只在北极星的新尺度上重开问题，并一次把「自研描边」与「core 双管线」放到同一张 A/B 里量。

**实验臂**（同一份体素 → `encodeStrip` → 同一串 PNG 字节，沿用 SPIKE-PHASER §3.0 的资产同一性做法）：

| 臂 | 做法 | 预期成本 | 适用层 |
| --- | --- | --- | --- |
| **0 · 基线** | 适配器现状，无描边 | 0 | 全部 |
| **1 · 自研描边（离线预烘）** | 离线用 core 的 `applyOutlines` 把 1 px 轮廓烘进切片条 PNG，运行时零额外 pass | 贴图字节 ↑（每层轮廓像素数）；旋转时层间描边可能叠成双线 | 全部 |
| **1′ · 自研描边（运行时 pass）** | Phaser 侧每层再叠一遍轮廓 pass | SPIKE 已点名「最不该加的一项」（120 栈已 17 ms/帧） | 只测 N=30 给数字，不作候选 |
| **2 · core 渲染双管线** | ply2d core（2D canvas，无 WebGL）每帧渲染单个栈 → 贴进 Phaser 纹理 → 场景里是一个 Image；自带 outline / pitch / cel lighting / `lightDir` | 每帧 CPU 光栅化 + 纹理上传；只适合少量主角物体 | L4 剖切态选中设施、L5 工坊内景 |

**量法**：
- 尺度 × 背景：物体屏幕高 **96 / 32 / 12 px**（对应 L4 / L3 / L2 典型占比）× 三种背景（草地亮 / 树冠暗剪影 / 室内暗）。
- 帧预算：p95 帧时间，口径沿用 SPIKE-PHASER §3.0（`PRE_RENDER`/`POST_RENDER` + `gl.readPixels` 强制同步）；目标 16.7 ms，同时记 66 ms 口径以便与旧数据可比。
- 可读性（照野本职）：**缩略剪影可辨率** —— A/B 拼图由**有视觉能力的模型**盲判「物体边界 / 朝向 / 屋顶–墙体分区」是否可辨，记一致率；本机主会话模型 `glm-5.4` 无图像输入，**不能由主会话自看自评**（派给有视觉的翼或 `view_image` 转述并注明）。
- 像素证据：描边像素占比、与 §三十七 town.c 参考帧的逐像素 diff；贴图字节与堆增量。

**决策规则**（先定规则再测，避免事后解释）：臂 1 在 12 px 尺度可辨率较基线提升 ≥ 10 个百分点且贴图增量 ≤ 25% ⇒ 采臂 1；提升 < 5 个百分点 ⇒ 维持臂 0；臂 2 只用于「选中 / 剖切态」单物体，不进批量。

#### A.3.4 星球层（L0/L1）渲染面与降级

- L0/L1 **不是 sprite stacking 的强项**（ply2d 面向单/少量物体），是新渲染面。候选三臂放进 D.1 的 spike 一起量：(i) Phaser 3.90 内 GPU 批；(ii) 独立 WebGL 层嵌在 Phaser 画布之下；(iii) **Phaser 4.3.0 `SpriteGPULayer` / `TilemapGPULayer` 对照臂**（v4.0.0 发布说明：百万精灵单次 draw call、整层 tilemap 单 quad）——这一臂同时是 B.2 升级触发条件的证据。
- **reduced-motion 降级**：关闭连续缩放动画与 cross-fade ⇒ 直接切层 + 静帧；星球自转关（与 innovation-proposals 提案 5「静帧 + 音效」同口径）。
- **无 GPU / 低端降级**：L2+ 走 canvas2d 有条件 fallback（须 `willReadFrequently` + 钉子测试）；L0/L1 降为低精度球或静态贴图。
- 任何 canvas2d 路径的压测 ≥ 150 帧（断点在帧索引 101，≤ 100 帧会漏）。

### A.4 资产管线三层

| 层 | 工具 | 产物 | 服务的阶梯层 | 现状 | 断点 | 解法 |
| --- | --- | --- | --- | --- | --- | --- |
| **① 实时层** | ply2d 0.1.1（输入 `.glb` / `.obj` / `.vox` / `.aseprite` / PNG 切片条 / 4 视图 `carve`） | `SpriteStack` 切片条 + `ply2d-stack/1` manifest | L2–L5 | 适配器已进 World 仓（`adapters/phaser/SpriteStack.{js,d.ts}`，含补加的 MIT 头）；目前只被 spike 页引用（6 个文件），未进运行时路径 | (a) **素材链断裂**：现役建筑是程序合成，无 3D 模型 / 4 视图；(b) pitch 缺口；(c) 剖切需自研；(d) 每栈 80 个 display object；(e) 适配器不在 npm exports 面，须复制源码进仓 | 建「4 视图 → carve → 切片条」或「.vox → 切片条」素材链（SELECTION 拼缝 A）；剖切选型（Q9）；`shadow:false` 减半；锁版本（API 极新） |
| **② 环境层** | imagegen：`universal-imagegen-agent` 0.1.2（后端可换的 CLI + 提示词库）+ 任一 OpenAI-compatible 图像后端；`image-cockpit` 仅作本地工作台参考 | 环境图 / 地表贴图 / 四视图 → 降采样 + 调色板量化 | L1–L5 背景与地表；也是 ① 的素材源（四视图） | new-api `/v1/images/generations` 路由通（403 非 404），但 `/v1/models` 8 个模型全是 chat/embedding/vision，**无图像模型**，token 对 `dall-e` 无权 | (a) **图像模型空缺**；(b) **像素化缺口**：两件套都不提供「降采样 + 量化到调色板」；(c) image-cockpit 硬绑本地 Codex CLI，且 npm 无此包；(d) 环境层与 sprite 层投影/光源必须同源，否则「一眼假」 | 后端选型（Q2）；自研像素化步 = 确定性整数比降采样 + OKLab 最近色量化到 32 色盘 + 1 px 描边归一 + 每材质 ≤ 3 阶明暗（innovation-proposals §1.2）；光源固定自上而下；风格靠 `--style/--palette/--lighting` 三槽位固化 + 编辑不变量（SELECTION §3.4） |
| **③ 离线层** | voxel-pixel-film（纯 C 离线渲染器 + Python 工具） | 1080p60 宣传片 / 小剧场 / 静帧 | **不服务实时阶梯**（演出）；但 §三十七 的视觉语言是在它的 `town.c` 上定稿的 | 本地自用（`~/Work/stratix-town`、`~/Work/voxel-pixel-film` 单 commit `ea7d4bc`）；授权函草稿**未发送** | (a) **无 LICENSE = 待获**（唯一阻断分发的红项）；(b) 仓库存续风险：单 commit、9★、0 fork；(c) 「.vox 模型互换」这条交汇点依赖该引擎产物能否分发 | 授权 / 仅本地自用 / 净室重写三选一（Q4）；本地快照留档 |

三层的**交汇点**（SELECTION §2.3）：共享视觉语言（体素叠层 + 正交 + 像素 + 描边/网点抖动）；共享模型（`vox.h` → `.vox` → `ply2d/importers/vox`）；流程纪律同源（「先出静帧自己看，再往下走」；验收沿用本仓 A/B 拼图 + 数值证据那一套）；成片与产品共享同一批资产与色板。

**不重叠划线**（SELECTION §2.4）：交互 / Phaser 场景内显示只归 ①；视频编码、音效合成、草海风场、粒子烟火、时间线关键帧、逐帧检查只归 ③；② 只管不旋转、不剖切的背景与地表。

### A.5 许可与红线

状态词沿用 LICENSE-LEDGER §0（已获 / 待获 / 明确排除）。本单对前四项做了 12-21 复核（来源列），其余为 12-18 台账结论原样收录。

| 组件 | 许可（实测） | 状态 | 义务摘要 | 红线 / 处置 | 12-21 复核来源 |
| --- | --- | --- | --- | --- | --- |
| **ply2d** | MIT（Copyright (c) 2026 Daniel White） | 已获 | 随包附 MIT 全文；**复制进仓的适配器文件必须带版权行**——上游该文件本身无版权头 ⇒ 须「补加」（World 仓副本已补）；fork / 修改须标注 | 锁版本（npm 包 12-17 才发布，API 可能继续变） | npm `license = MIT`；GitHub API `spdx_id = MIT` |
| **universal-imagegen-agent** | **Apache-2.0**（§四十 写 MIT，须更正） | 已获 | 附 Apache-2.0 全文 + **NOTICE 全文**（保留 `Copyright 2026 SnowSky1`）+ 修改文件标注改动 + 注明改编自 OpenAI Codex imagegen skill；npm 包不含 `upstream/`，落仓须补指针 | 只当 CLI 跑义务很轻；复制提示词库 / SKILL 进仓则义务全触发 | npm `license = Apache-2.0`；GitHub API `spdx_id = Apache-2.0` |
| **image-cockpit** | MIT（**仅仓库内容**） | 已获（代码）/ **明确排除**（生成产物、`public/samples/` 17 PNG、DemonBlade 游戏美术、暗示与 OpenAI 关联） | 附 MIT 全文 | 样例素材**不随 Stratix 分发**；npm 无此包（两名字均 E404） | GitHub API `spdx_id = MIT`；npm E404 |
| **voxel-pixel-film** | **无 LICENSE / COPYING / NOTICE** ⇒ 默认保留全部权利 | **待获** | —— | ⛔ 未获书面授权前不得分发代码或衍生（`engine/*.h`、`town.c` 静帧/影片、引擎补丁）；✅ 本地自用不受限。**派单基线「仓库已 404」本单未复现**（HTTP 200，详见 B.4）—— 红线等级不变，但处置路径变了（Q4） | GitHub API `license = null`；根目录清单无 LICENSE |
| Phaser 3.90.0 | MIT | 已获 | 依赖随包 | —— | npm `license = MIT`；GitHub API `spdx_id = MIT` |
| phaserjs/examples（官方示例仓） | README 明示「代码 MIT、素材不是」；仓根无 LICENSE | 已获（仅代码）/ 明确排除（素材） | 附 MIT 全文 | **素材一律不用**（SPIKE-LOD-MAP §4.2） | 未复核（沿用 12-18） |
| AIGC 模型（若走 ComfyUI） | Flux.1-dev 系非商用；SDXL/SD1.5 系 CreativeML OpenRAIL++-M；像素 LoRA 各异 | 待定 | 逐模型记名 + sha256 + 许可全文 | 商用分发 ⇒ Flux.1-dev 系不可用；生成物不得标 CC0；AIGC 与 LPC 不混层（innovation-proposals §1.2） | 未复核（清单待 owner，Q1） |
| LPC 素材 | 各包不同（CC-BY-SA 3.0 / GPL v3+ / OGA-BY…） | 逐包核 | 保留 `CREDITS-*.txt`；衍生按 CC-BY-SA | **GPL 不用**；衍生素材不得标 CC0（SYNTHESIS D8） | 未复核（Q3） |

**四条红线一句话**：① voxel-pixel-film 待获——唯一阻断分发的红项；② image-cockpit 的生成产物面被上游明确排除；③ AIGC 模型许可随「商用分发计划」而定；④ 许可台账与 THIRD-PARTY-NOTICES **仍是草案、未生效**，落仓与生效由父会话复核后决定。

### A.6 与 server 仓契约边界

**现状契约**（World `README.md` §2 / `AGENTS.md` §1、§4，只读实测）：

| 关注点 | 归属 | 契约 |
| --- | --- | --- |
| 真相源（WorldState / mission / task 相位） | server | World **只读** WS `world-sync` 全量快照；重连**全量覆盖**不做增量合并（铁律 1） |
| 写操作 | server 裁决 | World 发 `HudCommand`（`command.forward`）→ server 状态机裁决落点 |
| 共享类型 | `@stratix/contracts` | 协议版本、DTO、world-sync 帧；**不复制契约** |
| 协议版本 | `WORLD_SYNC_PROTOCOL_VERSION = 3`（`packages/contracts/src/world-sync/protocol.ts:48`） | 整数协商；server N 支持 World N 与 N−1，反之亦然；不兼容回 `unsupported_version` 并 close 1002 |
| SQLite / MCP / 裁决 | server 独占 | World 不碰 SQLite、不实现 MCP tool、不裁决状态、不生产打包 server |
| 变更顺序 | —— | **contracts → server → World**，反过来会让旧 server 静默丢功能 |

**北极星增量——哪些碰契约、哪些不碰**：

| 增量 | 碰不碰契约 | 说明 |
| --- | --- | --- |
| 缩放 / LOD / 相机 / ply2d 渲染 / 剖切 / 程序化星球外观 | **不碰** | 纯视图层；「从星球跳到某小镇」是纯视图操作 |
| **分层快照 / 按需细节** | **碰**（Q7） | 全量快照在星球尺度会膨胀：L0/L1 只需聚合（项目列表 + 活跃度），L2+ 才要 mission / 任务细节 ⇒ 新增 REST 端点或 world-sync 帧类型（只能 additive，破坏性另立主版本），或维持全量由 server 保证有界 |
| **星球 ↔ 域实体映射** | 可能碰（Q6） | 星球 = 单 server 实例的全部项目（默认假设）；若要跨实例则超出单机定位 |
| **回放跨项目时间轴** | 可能碰（Q14） | `worldAt(t)` 现以单项目事件集为输入；星球层回放需要跨项目时间轴（契约/存储） |
| **从星球层发起的新命令**（如新建项目） | **碰** | 新 `HudCommand` ⇒ server 认识才能生效 |

**边界铁律不因北极星改变**：裁决在 server；World 任何一层都不缓存真相、不本地改状态；ply2d / Phaser / 体素程序生成只存在于 World；dev 回退树只服务本地门禁，不进生产包。

---

## §B 版本情报表

抓取方式：`npm view <pkg>`（registry.npmjs.org）+ GitHub REST API（`api.github.com`，经本机代理 `127.0.0.1:7897`，直连亦 200）。**抓取日期统一为 2026-12-21（13:04 CST）**，逐行再标一次以合验收③。

### B.1 总表

| # | 工具 | 最新版 | 发布 / 最近提交 | 许可 | 与本仓兼容性判断 | 来源 | 抓取日期 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **ply2d** | **0.1.1**（npm `dist-tags.latest`；versions 共 3：`0.0.0-stage` / `0.1.0` / `0.1.1`） | npm 0.1.1 发布 2026-12-17T23:14:03Z；GitHub 最后推送 2026-12-17T23:12:35Z（末提交 `d375859` "0.1.1"）；**2969★ / 234 fork**；仓库建于 2026-11-20 | **MIT** | **兼容（有条件）**：Phaser 3 适配器 14/14 API 命中 3.90.0、无需改上游；须覆盖 depth；无 outline / pitch；适配器不在 npm exports 面（17 键无 `./adapters/phaser`）⇒ 复制源码进仓（World 仓已做）；`engines.node >=20`、`peerDependencies.react >=18 <20`（World 是 Vue，React 适配器无关）；**无 Phaser 4 适配器**（README 仅列 Phaser 3）；API 极新 ⇒ 锁版本 | [npm](https://www.npmjs.com/package/ply2d) · [GitHub](https://github.com/danielwh2/ply2d) · [API](https://api.github.com/repos/danielwh2/ply2d) · [README 适配器表](https://github.com/danielwh2/ply2d#readme) | 2026-12-21 |
| 2 | **universal-imagegen-agent** | **0.1.2** | npm `time.modified` 2026-10-11T15:05:27Z；GitHub `pushed_at` 2026-10-11T15:07:42Z（**约 71 天无提交**）；233★ | **Apache-2.0**（非 §四十 所写 MIT） | **兼容但链路未通**：走 OpenAI Images API 形状（`images.generate/edit`，`base_url` 可配），可指向 new-api；但本机 new-api **无图像模型**（SELECTION §3.3）⇒ 断在后端；Qwen / ComfyUI / SGLang 后端未内置，需兼容网关或新增 provider（Q2） | [npm](https://www.npmjs.com/package/universal-imagegen-agent) · [GitHub](https://github.com/SnowSky1/universal-imagegen-agent) · [API](https://api.github.com/repos/SnowSky1/universal-imagegen-agent) | 2026-12-21 |
| 3 | **image-cockpit** | **npm 查无**（`image-cockpit`、`image-cockpit-for-codex-workflows` 均 E404）；GitHub 仓 `dreiachse-cyber/image-cockpit-for-codex-workflows` | GitHub `pushed_at` 2026-07-28T18:57:59Z（**约 5 个月无推送**）；315★；建于 2026-06-23 | MIT（仅仓库内容；生成产物明确排除） | **不直接兼容**：不调任何图像 API，硬绑本地 Codex CLI（`codex exec` + imagegen skill，`codex-handoff/{inbox,assets,outbox}`）；World 仓不依赖它，仅作像素画工作台参考（Q13） | [GitHub](https://github.com/dreiachse-cyber/image-cockpit-for-codex-workflows) · [API](https://api.github.com/repos/dreiachse-cyber/image-cockpit-for-codex-workflows) · npm E404 | 2026-12-21 |
| 4 | **Phaser** | **4.3.0「Arrakis」**（2026-12-10T16:12:15Z）；**3.x 线最新仍 3.90.0**（2025-05-23，已 19 个月无新版） | 4.0.0 2026-04-10；4.1.0 2026-04-30；4.2.0 2026-06-19；4.3.0 2026-12-10（32 新特性 / 34 变更 / 175 修复）；repo `pushed_at` 2026-12-10T16:40:27Z；41112★ | MIT | **现役 3.90 保持，4.3.0 暂不升级**（判断与触发条件见 B.2）；ply2d 适配器只覆盖 Phaser 3 | [npm](https://www.npmjs.com/package/phaser) · [v4.3.0 release](https://github.com/phaserjs/phaser/releases/tag/v4.3.0) · [v4.0.0 release](https://github.com/phaserjs/phaser/releases/tag/v4.0.0) · [迁移指南](https://github.com/phaserjs/phaser/blob/master/changelog/v4/4.0/MIGRATION-GUIDE.md) | 2026-12-21 |
| 5 | **voxel-pixel-film** | 单 commit `ea7d4bc`（2026-12-14T11:29:22Z）；仓库 `pushed_at` 2026-12-14T12:07:49Z；**9★ / 0 fork** | 建于 2026-12-14T11:55:54Z；之后无提交 | **无 LICENSE**（GitHub API `license = null`；根目录只有 `.gitignore / README.md / SKILL.md / assets/ / engine/ / examples/ / tools/`） | **不可分发**（待获）；本地自用 OK；**派单基线「仓库已 404」未复现**：API、用户页、网页页 **HTTP 200**（代理与直连均 200）；本地副本 `/home/hotjp/Work/voxel-pixel-film`（`ea7d4bc`）与 `~/Work/stratix-town` 健在（见 B.4、Q4） | [GitHub](https://github.com/juneins/voxel-pixel-film) · [API](https://api.github.com/repos/juneins/voxel-pixel-film) | 2026-12-21 |

### B.2 Phaser 3.90 vs 4.3.0 升级判断

**事实**（全部 2026-12-21 抓取）：

- 4.0.0 是「Phaser 史上最大版本」：WebGL 渲染器**从零重建**（v3 Pipeline 体系整体移除 → RenderNode 架构）；统一 Filter 系统；`SpriteGPULayer`（单次 draw call 渲染百万精灵）；`TilemapGPULayer`（整层 tilemap 单 quad，4096² tile 无损）；6 种 tint 模式；`sprite.setLighting(true)` 自阴影；自带 **Quantize / Pixelate** 等 filter；内置 AI agent skills（含 v3→v4 迁移 skill）。
- 4.3.0 破坏性变更（发布说明原文）：Matter 静止阈值变化；**相机 follow lerp 改为帧率无关**（60fps 下不变，高刷屏上调过的 lerp 会变慢）；Timeline `COMPLETE` 语义变化；`TweenChain.remove` → `removeTween`；Graphics / Shape 有破坏性变更（正文被 release 篇幅截断，**本单未读全，标未核**）。
- v4 迁移指南与本仓直接相关的条目：**`setTintFill()` 与 `tintFill` 已移除** → `setTint(c).setTintMode(Phaser.TintModes.FILL)`；`setTint()` 不再隐式关闭 fill 模式；**`roundPixels` 默认值 true → false**；自定义 WebGL pipeline 须重写为 render node；Canvas 渲染器标记 deprecated；`Mesh` / `Plane` 移除；直接 `gl` 调用须走 `Extern`。
- 包体：4.3.0 unpacked 121.6 MB vs 3.90.0 146.9 MB；4.3.0 运行时依赖 `eventemitter3 ^5.0.4`。
- **World 仓迁移面实测**（`grep -rE` over `src/` + `adapters/`，2026-12-21）：`setTintFill` 4 文件 / 10 处；`setTint(` 4 文件 / 6 处；`pixelArt|roundPixels` 13 文件 / 54 处（且 `main-entry.ts` 从 `PIXEL_CONSTITUTION` 显式下配置 ⇒ 默认值翻转被覆盖）；`SpriteStack` 6 文件 / 37 处、`ply2d` 8 文件 / 26 处；import phaser 的文件 39 个；**自定义 pipeline / FX / Mask / RenderTexture / Mesh / Plane / generateTexture / Geom.Point / Math.PI2 / Phaser.CANVAS / Struct.Set / DynamicTexture 全部 0 命中**。

**判断：现在不升，但 spike 必须带一条 v4 对照臂。**

| 项 | 结论 |
| --- | --- |
| **不升的理由** | ① 现役大地图路线 A-1 在 3.90 下 N=1000 p95 37.9 ms、余量 43%，**没有换栈理由**（SPIKE-LOD-MAP §6.2 已判「升 v4 不成立」）；② ply2d 官方适配器**只覆盖 Phaser 3**，升级即失去上游同步、须 fork 适配器；③ v4 是渲染器整体重建，v3 的「1 次 drawArrays 合批」口径不能沿用，必须重测；④ 迁移面虽小（`setTintFill` 10 处 + 适配器 fork + roundPixels 默认 + camera lerp 语义），但每一处都要真测，且 release 的 Graphics/Shape 破坏性条目本单未读全 |
| **升级触发条件**（任一成立即立单） | ① 星球 LOD spike 在 3.90 上达不到 60fps，而 v4 的 `SpriteGPULayer` / `TilemapGPULayer` 能达；② ply2d 上游出 Phaser 4 适配器；③ 3.x 出现阻断性 bug 且无 backport（3.x 已 19 个月无新版本，这条风险在涨） |
| **升级时的已知迁移清单（World 仓）** | `setTintFill` → `setTint + setTintMode(FILL)`（10 处）；fork `SpriteStack.js` 改写并保留 MIT 头 + 标注修改；`roundPixels` 默认 false → 已显式配置，需确认 v4 下 `pixelArt` + `roundPixels` 的取整行为（v4 仅在对象轴对齐且未缩放时取整；ply2d 适配器自己做 `Math.round`，部分自保）；`camera-controller.ts` 若用 `startFollow` lerp 需按帧率无关语义重调（**未核**是否使用）；合批 draw call 重新实测；Timeline `COMPLETE` / TweenChain 调用点自查 |
| **成本量级** | **未估**（不在本单范围）。§三十八 的「Phaser 迁移 165 人日」是整框架迁移的旧估算，不适用于同框架 3.90→4.3，但也不能据此认为便宜 —— 需单独 spike |

### B.3 ply2d 适配器覆盖面

来源：ply2d README「Engine adapters」表（12-21 抓取，行 30 / 175）+ World 仓 `adapters/phaser/SpriteStack.d.ts`（与上游逐字一致的部分）+ SELECTION §1.2 + SPIKE-PHASER §3。

| 能力 | core（`ply2d` 主包 / vanilla） | React | **Phaser 3 适配器** | Godot 4 | Unity | 对 World 的意义 |
| --- | --- | --- | --- | --- | --- | --- |
| **描边 outlines** | ✅ `applyOutlines`（`color` / `crease` / `sliceRim` / `creaseDepth`） | ✅ | **❌** | ❌ | ❌ | 缺口（A.3.3 实测计划） |
| **pitch / roll / 光向** | ✅ `rotZXY(yaw, pitch, roll)`、`lightDir: Vec3` | ✅ | **❌**（仅 `yaw` + `squash`） | ❌ | ❌ | 复现不了 §三十七 45° dimetric（A.3.2 ③） |
| 阴影 / 高度光影 | 投影阴影 + cel lighting + 网点抖动（`ShadowConfig{dither, stride}`） | ✅ | `shadow` / `shadowColor` / `shadowAlpha` / `shadowOffset` + `heightShade`（默认 0.12） | `shadow` / `shadow_color` / `height_shade` | 同 | 基本够用；剪影靠 `setTintFill`（SPIKE 实测均比 0.2785 vs 目标 0.30） |
| 切片分离 / 自转 | `autoSpin`、`explode()` | `autoSpin`、`ref.explode()` | `autoSpin`、`explode()`、`spread` | `auto_spin`、`explode()` | `autoSpinDegrees`、`Explode()` | 掀顶可近似；拆墙无 API |
| manifest 加载 | `loadVolume` | `src` prop | **❌ 手填 `slices`** | `load_manifest` | TextAsset manifest | 切片数自己维护 |
| 模型导入 | `.glb` / `.obj` / `.vox` / `.aseprite` / PNG 切片条 / 4 视图 `carve` | 同（产物切片条） | **仅 PNG 切片条（spritesheet, `pixelArt: true`）** | — | — | 素材链前置（A.4 ①） |
| 拾取 | `ply2d/scene` `pick` | — | ❌（走 Phaser 点选） | — | — | 镜头 / 点选仍走 Phaser |
| 调色板量化 | CLI `--colors` 默认 32 | — | — | — | — | 与 GBA 32 色主盘天然对上 |
| 导出面 | npm exports 17 键，**无 `./adapters/phaser`** | `./react` | **须复制源码进仓** | — | — | World 仓已复制（含补加 MIT 头） |
| 选项面 | —— | —— | `yaw` / `z` / `squash` / `spacing` / `spread` / `autoSpin` / `shadow` / `shadowColor` / `shadowAlpha` / `shadowOffset` / `heightShade` | —— | —— | 无 `depth` 选项 ⇒ 构造后必须 `setDepth(BUILDING_DEPTH.building)` |
| 方法面 | —— | —— | `setPosition(x,y,z?)` / `explode()` / `resetPose()` / `update(dtSec)` / `destroy()`；只读 `container` / `layers` / `pivots` / `shadowLayers` | —— | —— | 剪影走公开面 `layers[z].setTintFill()` |
| 每栈 display object | —— | —— | **80**（20 layer pivot + 20 shadow pivot + 40 image；`shadow:false` → 40） | —— | —— | 性能优化点 |
| **Phaser 4** | —— | —— | **❌ 无适配器** | —— | —— | 升 v4 即须 fork（B.2） |

### B.4 与派单基线的差异（更正，如实记录）

| 派单基线（§1，「12-21 已核」） | 本单 13:04 CST 复核 | 性质 |
| --- | --- | --- |
| ply2d 2965★，高频更新 | **2969★**；「高频」指 12-17 当晚（22:48–23:12 约 25 分钟 8 提交，含发版），**之后至抓取时点无新推送**（`pushed_at` 2026-12-17T23:12:35Z，约 3.3 天静默） | 数值漂移 + 措辞收紧；不影响结论 |
| universal-imagegen-agent 0.1.2，10-11 后未更 | 一致（npm 2026-10-11T15:05:27Z；GitHub `pushed_at` 2026-10-11T15:07:42Z） | ✅ 复核通过 |
| image-cockpit npm 查无 | 一致（两名字均 E404）；GitHub 仓健在、MIT、315★、07-28 后无推送 | ✅ 复核通过 |
| Phaser 最新 4.3.0，本仓现役 3.90 | 一致（4.3.0 = 2026-12-10；3.x 最新 = 3.90.0 = 2025-05-23） | ✅ 复核通过 |
| **voxel-pixel-film 仓库已 404（源头失联）** | **未复现**：`api.github.com/repos/juneins/voxel-pixel-film` HTTP 200；`github.com/juneins/voxel-pixel-film` 网页 HTTP 200（`<title>GitHub - juneins/voxel-pixel-film`）；`api.github.com/users/juneins` HTTP 200；**代理与直连两种路径都 200**。仓库元数据：public、未 archived、未 disabled、单 commit `ea7d4bc`、9★ | ⚠️ **基线与实测冲突**。可能来源（推断，未证实）：① 取证时网络失败被读成 404；② 仓库曾短暂私有/下线后恢复；③ 取证的不是这个 URL。**本单不能替基线判定是哪一种**，只能如实并列两条记录（Q4 请 owner/副驾确认取证方式） |

**对红线的影响**：许可状态**不变**——仍是无 LICENSE ⇒ 待获、不得分发。变的是处置路径：「源头失联」会逼出「只能净室重写」；「仓健在」则多出「发授权函」「开 issue 请求加 LICENSE」两条更便宜的路。**存续风险仍在**（单 commit、9★、0 fork，随时可能消失）⇒ 本地快照留档这条无论哪种结论都该做。

---

## §C 追问清单（16 条，两级）

标 ★ 的五条为派单必含。每条给「为什么阻塞 / 默认假设」，不答时拆解按默认假设走、但要在对应里程碑标「假设待证」。

### C.1 阻塞拆解（10 条）

| # | 问题 | 为什么阻塞 | 默认假设（不答则按此拆） |
| --- | --- | --- | --- |
| **Q1 ★ ComfyUI 模型清单** | 是否有可用的 ComfyUI 实例（地址 / 端口 / 本机可达性）？已装 **checkpoint（名 + 许可 + sha256）、LoRA（名 + 许可 + 是否像素风）、ControlNet（名 + 许可）**？显存与单张 1024² 出图耗时？**另：owner 2026-12-08 09:08 拍板「不用 ComfyUI 出图」，§四十（12-18）又把 imagegen 生态纳入管线——该拍板是否已被取代？** | 决定资产管线②的后端路线与整张模型许可清单；商用分发计划直接决定 Flux.1-dev 系能否用（innovation-proposals §1.2） | 按「无 ComfyUI」拆：环境层先用 new-api 图像通道，模型许可清单后补 |
| **Q2 ★ imagegen 图像模型选型** | (a) **new-api 配置**：收编一个图像后端（云端 API 或本地 Qwen-Image 经 OpenAI-compatible 网关）→ `universal-imagegen-agent` 指过去；(b) **ComfyUI 直连**：`scripts/gen-env-assets.ts` 走 `/prompt`、`/history`、`/view`；(c) **universal-imagegen-agent** 本身只是 CLI + 提示词层，**不是后端**，与 (a)/(b) 不互斥。请定：后端是谁、是否允许生成参数（提示词 / seed）入库 | SELECTION §4 派单建议 2 的拆法完全取决于后端；现状 new-api 无图像模型、token 无权（§3.3） | (a)：new-api 加 channel + 授权，uia 作提示词层 |
| **Q3 ★ LPC 是否固定** | owner 2026-12-08 拍板「角色固定用 LPC」+ §三十二「角色皮肤是唯一保护对象」；但北极星若全走体素，LPC 2D 精灵带会是七层里**唯一非体素元素**。选项：**A** 维持 LPC 到 L6（L0–L2 不可见）；**B** 角色也体素化（4 视图 → carve），LPC 只作皮肤参考；**C** 双轨（近景 LPC，L2–L3 用体素替身） | 决定资产管线①的素材清单、A.4 三层是否真能「一种视觉语言」 | A：LPC 不动 |
| **Q4 ★ voxel-pixel-film 失联处置** | 派单基线称「仓库已 404」，本单复核 **HTTP 200**（B.4）。请确认 404 的取证方式；并定处置：**A** 发送授权函草稿（需 owner 填署名 / 渠道 / 期限）；**B** 判定「仅本地自用，产物不进发行物与 World 仓」，并把 §三十七 `town.c` 静帧从任何公开材料撤下；**C** 依 README 公开的技术描述（共享深度缓冲 / 深度不加偏置 / 高光柔压 V=m/(1+0.68m) / 世界锁定 4×4 Bayer）**净室重写**，不读不抄 `engine/*.h`（需 owner 拍板，本单不给法律意见）；**D** 开 issue 请作者补 LICENSE | 决定资产管线③能否进里程碑（M6）；也决定 §三十七 定稿用的参考帧能否出现在任何对外材料里 | B：仅本地自用、不分发；本地快照留档；M6 不排期 |
| **Q5 ★ 星球世界观主题** | L0/L1 画成什么？**A** 中世纪奇幻星球（与小镇同世界观：大陆 = 项目分组，biome 按项目类型包）；**B** 程序化抽象星球（无叙事，纯数据地形）；**C** owner 给参考图 | spike 的「可读性」判据需要参考图与色盘延伸方向（GBA 32 色主盘 → 星球子盘）、biome 生成提示词、噪声参数 | B：抽象数据星球，色盘沿用 §二十九 宝石系 |
| Q6 星球 ↔ 域实体映射 | 星球 = 本机全部项目？区域 = 项目分组 / 目录？小镇 = 项目、街区 = mission（SYNTHESIS §0：项目 = 小镇，Mission = 街区）？ | 决定 L0/L1 数据来源与契约增量 | 星球 = 单 server 实例全部项目；小镇 = 项目；街区 = mission |
| Q7 分层快照契约 | `world-sync` 现为全量快照覆盖；星球尺度是否改为「聚合层 + 按需细节」（新增帧类型 / REST，additive，升 v4）？或维持全量、由 server 保证有界？ | 决定 M2（数据契约）怎么拆、要不要动 server | 维持全量快照；M2 先量快照体积再定 |
| Q8 60fps 判据的硬件口径 | 在哪台机 / 哪个渲染器上算？本机无 GPU，SPIKE 全是 SwiftShader 软件光栅化口径（绝对值不可当 GPU 预算）；是否接受「软件光栅化只读相对趋势 + 标注」？ | 决定 D.1 的判据能不能判「过」 | 两种口径都记录；软件口径只作相对趋势；有 GPU 机器为准则以其为准 |
| Q9 剖切方案 | **两套素材**（剖切版 / 完整版切换，零代码侵入、资产成本翻倍）vs **单套素材运行时按格剔除**（用 ply2d 体素占用信息自研，工程量大） | 决定 L4 的素材量与对 ply2d 内部的依赖深度 | spike 阶段用 `spread/explode` 近似掀顶；正式选型立单（M4 前置） |
| Q10 ply2d 投影缺口处置 | 接受「斜 45° 自转 + Y 压缩」伪轴测 / core 渲染双管线 / fork 适配器加 pitch（MIT 允许，须保留版权头并标注修改） | A.3.2 ③，接进 L2–L5 前的最大未决项 | M1 实测三路后定；spike 先用伪轴测 |

### C.2 可后置（6 条）

| 问题 | 后置理由 | 建议默认 |
| --- | --- | --- |
| Q11 Phaser v4 是否预排 spike 对照臂 | 不阻塞 M0 开工；但 B.2 的触发条件需要它的证据 | 是：D.1 第 (iii) 臂 |
| Q12 reduced-motion 下降级形态 | 降级是设计的一部分，但形态可在 M0 出画面后定 | 静止星球 + 直接切层、无 cross-fade |
| Q13 image-cockpit 是否进工具链 | 硬绑 Codex CLI、npm 无包、5 个月无推送；World 不依赖它 | 不进，仅作参考 |
| Q14 回放是否要跨项目时间轴 | 星球层回放是增强，不是 MVP | 后置到 M2 之后评估 |
| Q15 星球层是否要昼夜 / 天气 | SYNTHESIS D7「昼夜随系统 token 切换」是否延伸到 L0/L1 | 后置；先做白日态 |
| Q16 中景（§三十 两级之外的第三级）是否纳入阶梯 | §三十 只拍板两级；LOD-MAP §8.2 遗留 1 | 暂不纳入；L2/L3 之间靠 ZM 连续缩放覆盖 |

---

## §D 拆解草案

拆单原则（SELECTION §4 + §三十一 纪律）：**先证伪最贵的假设，再扩大**；每项开工前先盘开源方案（借鉴清单 / 许可逐项标注）；不自己造轮子。

### D.1 第一批：体素星球 LOD 原型 spike（M0）

**目标**：证明「球面 → 小镇 → 室内」三档连续缩放在 60fps 判据下可行（§四十一 第一步建议）。**三档不是七档**——七档里的 L0/L1 合成「球面档」、L2 单独成「小镇档」、L4/L5 合成「室内档」；L3 街景与 L6 任务条不在本 spike 射程。

| 档 | 内容 | 等价层 |
| --- | --- | --- |
| **A · 球面** | 一颗可旋转、可缩放的体素球：种子化大陆 + 若干「小镇亮点」（亮 = 活跃） | L0 / L1 |
| **B · 小镇** | 从球面某亮点连续放大到六设施围合广场；设施 = ply2d `SpriteStack`（或占位体素），屋顶关 | L2 |
| **C · 室内** | 继续放大到设施掀顶剖切，工位与「有人/无人」可见（`spread/explode` 近似掀顶，拆墙不做） | L4 / L5 |

三档之间**连续缩放，不切场、不黑屏**。

**60fps 判据**（先定后测）：

| 判据 | 口径 |
| --- | --- |
| 帧预算 | 连续缩放过程中 **p95 帧时间 ≤ 16.7 ms**（60fps）；沿用 SPIKE-PHASER §3.0 口径（`PRE_RENDER`/`POST_RENDER` + `gl.readPixels` 强制同步；`gl.finish()` 不可作同步手段）；同时记 66 ms 口径以便与 LOD-MAP 数据可比；每档 ≥ 240 帧（canvas2d 路径 ≥ 150 帧是下限，不是目标） |
| 硬件口径 | 本机无 GPU（SwiftShader）⇒ 绝对值只作相对趋势并标注（Q8）；若 owner 给有 GPU 的机器则以其为准；两种口径都入报告 |
| 无缝性 | 三档切换无黑屏 / 跳变；缩放跨度 ≥ 10³ 倍下相机抖动 ≤ 1 px（camera-relative / origin rebasing 不漂移） |
| 可读性（照野本职） | 档 A：活跃亮点 3 秒内可数；档 B：六设施靠体量剪影 + 专属色两两可辨；档 C：工位占用一眼可辨 —— A/B 拼图由**有视觉能力的模型**盲判，主会话不自看自评 |
| 确定性 | 同种子两次生成逐像素 diff = 0（`lod-rng` mulberry32 同纪律） |
| 内存 | 缩放往返一轮后 JS 堆 + 纹理增量 ≤ 10%（无单调增长） |

**方法（候选技术，spike 内择优）**：球面 LOD 用 icosphere 分块（cube-sphere 六面 quadtree 备选），按相机距离选体素精度档（轨道粗体素 → 地表中体素）；浮点精度用 camera-relative rendering + origin rebasing；层间过渡做「体素密度连续变化 vs cross-fade」两臂；流式加载（按视野锥预载）可放到第二周；确定性程序生成种子化，小镇位置由项目列表哈希决定（spike 用合成数据）。**渲染面三臂**：(i) Phaser 3.90 内 GPU 批；(ii) 独立 WebGL 层嵌在 Phaser 画布之下；(iii) Phaser 4.3.0 `SpriteGPULayer` / `TilemapGPULayer` 对照臂（B.2 触发条件的证据，Q11）。

**交付**：可运行 demo 页（**不进运行时路径**，`scene-switch` 不注册）+ 性能 JSON（含每帧原始序列，可复算）+ 三档截图拼图 + 一页结论（可行 / 不可行 / 条件可行 + 交给下一单的三个问题）。

**不做**：真实数据接入（合成数据）、七档全做、imagegen 环境层、拆墙自研细节、Electron 打包、v4 正式迁移。

**纪律**：禁 `npm install` / `npm ci`（node_modules 为共享检出软链）；CPU 密集任务串行单跑；测量期间不并行跑 tsc/jest；每条结论带数字出处；先量再画。

### D.2 后续里程碑排序

| 里程碑 | 内容 | 前置 | 粗估 | 出口判据 |
| --- | --- | --- | --- | --- |
| **M0 星球 LOD spike** | D.1 | Q5、Q8（默认假设下可开工） | 1–2 周 | 三档 60fps 判据全量 + 结论页 |
| **M1 ply2d 投影 + 描边实测** | A.3.2 ③ 三路 + A.3.3 四臂 A/B | Q10（可带默认臂并行于 M0） | 1 周 | 投影选型落定；描边按决策规则判；数字 + 目视记录齐 |
| **M2 分层快照契约** | contracts → server → World：聚合层 + 按需细节（additive，升 v4）或证明全量有界 | Q6、Q7 | 1–2 周（含 server 侧） | 协议两侧契约测试绿（同一份文件逐字节相同） |
| **M3 素材链打通** | 4 视图 → carve → 切片条；`.vox` → 切片条；六设施各一套；像素化步自研 | Q1、Q2、Q3 | 2 周 | 六套切片条 + 风格一致性数字（色板收拢率 / 轮廓一致度） |
| **M4 剖切与工坊内部（L4/L5）** | 剖切选型落地 + 近墙自动降透明 + 工坊内景 + 工位六态 | Q9；M1、M3 | 2–3 周 | 掀顶 / 拆墙可运行；六态在工位层可读 |
| **M5 环境层（imagegen）** | 环境图 → 像素化 → 背景层；光源同源 | Q1、Q2、Q5；M3 | 2 周 | 环境图与 sprite 同屏不「假」（目视 + 调色板收拢率） |
| **M6 离线演出（voxel-pixel-film）** | 小剧场 / 宣传片 | **Q4 授权结论先行**；未获授权不启动 | 待定 | 授权已获或改为净室实现 |
| **M7 降级与收尾** | reduced-motion、无 GPU fallback、性能预算回归钉子测试、许可台账与 NOTICES 生效落仓 | Q12、Q13；M0–M5 | 1 周 | 降级路径有钉子测试；NOTICES 落仓根并随发行版 |

**排序理由**：M0 ∥ M1 先把两条最贵的假设证伪（星球 LOD 可行性、ply2d 投影）；M2 是数据契约，按 contracts → server → World 顺序走，可与 M0/M1 并行推进问答；M3 素材链依赖 Q1–Q3 的 owner 决定；M4/M5 依赖 M1 与 M3 的产物；M6 卡在授权；M7 收尾。**MVP（L2–L5）不依赖 M0 的结论**——若星球层 spike 失败，M3→M4→M5 仍可独立交付小镇到工位的阶梯。

### D.3 拆解前必须清掉的三件事

1. **Q1–Q5 五条 owner 决定**（否则 M2/M3/M6 只能按默认假设开工，并在报告里标「假设待证」）。
2. **许可台账与 THIRD-PARTY-NOTICES 仍是草案**（LICENSE-LEDGER 头注、NOTICES 草稿头注）—— M3 一旦把 imagegen 产物与 ply2d fork 放进 World 仓，草案就该生效。
3. **voxel-pixel-film 基线冲突的取证方式**（B.4）—— 在弄清 404 怎么来之前，不要在任何材料里写「源头失联」。

---

## 附录 · 证据索引（可复现）

| 证据 | 命令 / 路径 | 时点 |
| --- | --- | --- |
| ply2d npm 元数据 | `npm view ply2d version license time.modified time.0.1.1 repository.url dist-tags peerDependencies engines`；`npm view ply2d versions time --json`；`npm view ply2d exports --json` | 2026-12-21 13:04 CST |
| ply2d 仓库元数据 | `curl https://api.github.com/repos/danielwh2/ply2d`（`stargazers_count` 2969 / `pushed_at` 2026-12-17T23:12:35Z / license MIT）；`/commits?per_page=8`；`/contents/adapters` → `godot, phaser, unity`；`raw …/main/README.md` grep `phaser`（行 30 / 175 / 191 / 194，仅 Phaser 3） | 同上 |
| uia | `npm view universal-imagegen-agent version license time.modified repository.url`；`api.github.com/repos/SnowSky1/universal-imagegen-agent` | 同上 |
| image-cockpit | `npm view image-cockpit` / `npm view image-cockpit-for-codex-workflows`（均 E404）；`api.github.com/repos/dreiachse-cyber/image-cockpit-for-codex-workflows` | 同上 |
| Phaser | `npm view phaser version dist-tags license time.modified`；`npm view phaser time --json`（3.90.0 / 4.0.0 / 4.1.0 / 4.2.0 / 4.3.0）；`npm view phaser@4.3.0 engines dependencies dist.unpackedSize`；`api.github.com/repos/phaserjs/phaser/releases/tags/v4.3.0` 与 `/v4.0.0`；`raw …/master/changelog/v4/4.0/MIGRATION-GUIDE.md` | 同上 |
| voxel-pixel-film | `api.github.com/repos/juneins/voxel-pixel-film`（HTTP 200；`license: null`；`pushed_at` 2026-12-14T12:07:49Z）；`/contents/`（无 LICENSE）；`/commits?per_page=5`（单 commit `ea7d4bc`）；`github.com/juneins/voxel-pixel-film` 网页 HTTP 200；代理与直连各测一次；本地 `/home/hotjp/Work/voxel-pixel-film`（`git log` = `ea7d4bc`）与 `/home/hotjp/Work/stratix-town` 存在性 | 同上 |
| World 仓迁移面 | `/home/hotjp/Work/stratix-world`：`package.json`（`phaser ^3.90.0`）；`grep -rE` 统计 `setTintFill` / `setTint(` / `pixelArt` 与 `roundPixels` / `SpriteStack` / `ply2d` 及 12 类 v4 破坏性 API；`adapters/phaser/SpriteStack.d.ts` 选项面；`packages/contracts/src/world-sync/protocol.ts:48`（`WORLD_SYNC_PROTOCOL_VERSION = 3`）；`src/app/main/main-entry.ts:2334-2335`（`pixelArt` / `roundPixels` 显式下配置） | 同上 |
| 仓内 spike 数字 | `reports/design/world-art-pipeline/SPIKE-PHASER.md` §3.0–§3.5；`SPIKE-LOD-MAP.md` §3.1 / §3.3 / §6.0–§6.4 / §8.2；`SELECTION.md` §0.2 / §1.2–§1.5 / §2 / §3.3–§3.5 / §4 / §5；`LICENSE-LEDGER.md` §1 | 本单只读引用 |
| 本仓基线 | 本仓（server 仓）`package.json` 里 `phaser` 仅出现在 `keywords`（第 122 行；依赖声明已随拆仓迁至 World 仓 `package.json` 的 `"phaser": "^3.90.0"`）；本机共享检出 `node_modules/phaser/package.json` 实装 `3.90.0` | 同上 |

**纪律自证**：本单只新建 `docs/north-star/NORTH-STAR.md` 与 `reports/weak-model/task_1797829264102_15.md` 两个文件；未改 `src/` `packages/` `scripts/` `package.json`；未执行任何 `npm install` / `npm ci`；未 push、未开 PR、未 merge；单 commit、禁 amend。外部仓库只读元数据，未 clone。
