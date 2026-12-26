# 三渲二（3D → 像素）技术路线调研 + 可目验小样

> **owner 2026-12-26 11:21 拍板**：放弃体素堆叠（SpriteStack 切片条）路线，转向**三渲二** ——
> 3D 建模 → 渲染时做像素感。
>
> - 本轮交付：① 本调研文档 ② 可目验小样（`~/Work/three-voxel-spike/sanci-samples/`）
> - 证据基础：**本机真实渲染**，不是文献综述。所有性能/用色数字来自
>   `~/Work/three-voxel-spike/sanci-samples/manifest.json` 与 `bench_cpu_postprocess.json`。
> - 模型：`~/Work/three-voxel-spike/glm54.glb`（= `~/Work/voxel-spike-glm-54/` 的 sculta 5.4 产物），
>   33 个纯色材质、无贴图。
> - 复现命令见 §8。

---

## §0 结论速览

| 项 | 结论 |
|---|---|
| **推荐路线** | **预渲 2D 帧**（离线 3D 渲染 → 像素化 → 调色板量化 → 产出 2D sprite sheet）。**Phaser 现有运行时零改动**，沿用 `stratix-sprites` 现有的 sheet/atlas 分发链。依据见 §3、§7。 |
| **运行时真 3D 的处置** | **不做主路线**。同一套像素后处理若每帧在主线程跑，实测 **19.7 ms/帧 @480×270**、**83.3 ms/帧 @960×540**（无头 Chromium + swiftshader），60fps 直接不可能；且运行时要背 8.7 MB 的 glb，而预渲 sheet 实测 272 KB / 24 帧。§3.2 有实测数字。 |
| **视觉推荐参数** | **内部分辨率 270p（480×270）/ 调色板上限 32 色（实际用 23 色）/ 描边强度 1**。见总览图 `samples_overview.png` ① 区第 2 行第 4 格（已标 ★）。 |
| **明确不推荐** | ① **135p + 描边 2**：描边膨胀吃掉像素，角色糊成一团黑（§6.2）。② **16 色**：暗部层次塌掉，脸/衣服分不开。③ **3/4 侧视角**（yaw≈25°）：这个 sculta 模型侧视读不出角色。 |
| **现有资产去留** | `glm54.glb` **留用**（已是调过色的模型，直接当渲染输入）；`stratix-sprites` 的 kling 定稿图 **留用**（仍是美术源头，也是纹理/参考）；ply2d **120 张切片降级**为「体素剖面调试/参考件」，不再作为交付形态。详见 §5。 |
| **案例核验** | 派单给的 4 个案例前提**有 3 条要修正**（§2）：**Dead Cells 核验通过** —— 角色确实是「粗糙 3D 重建 → 低分辨率关抗锯齿 cell shading → 导 2D 帧 + 法线图」，**正面支持本文的预渲推荐**；**Eastward 方向反了**（是 2D→3D 拆层重建，不是 3D→像素）；**Knuckle Sandwich 作品属实但与三渲二无关**（手绘 2D 像素画，不能当案例）；**Octopath 前提对但机制要改**（是「逐像素法线光照」不是 shadow map 采样，且演讲是 Unreal Fest Europe 2019 不是 GDC）。 |
| **下一步建议** | ① owner 在 `samples_overview.png` 上圈定「就要这个味」；② 按 §7 的迁移步骤做**一个角色的 8 方向 × 3 帧**试产；③ 用产出的 sheet 回灌 `stratix-sprites` 现有 meta/provenance 链。 |

---

## §1 背景与范围

### §1.1 为什么换路线

体素 SpriteStack（切片条）路线已被 owner 判「资产没法用」：切片件的读写全靠位移，角色朝向一换，
整套切片与深度关系都要重做，而且拼出来的画面是「一堆方块」，不是像素画。

三渲二把问题倒过来：**先有 3D 资产，再在渲染阶段把画面压成像素**。这样：

- 美术改主意 → 改模型/改渲染参数，不用重画切片；
- 多角度 → 同一个 glb 转任意机位，不用为每个角度做资产；
- 运行时 → 要么吃预渲的 sprite sheet（现有 Phaser 链路零改动），要么吃真 3D（要改渲染层）。

### §1.2 两条子路线的定义

| | **A. 预渲 2D 帧**（本文推荐） | **B. 运行时真 3D** |
|---|---|---|
| 形态 | 离线把 3D 模型渲成多角度 2D 帧 → 像素化 → 调色板量化 → 打进 sprite sheet | 运行时用 Three.js/WebGL 渲 3D，再用后处理 shader 把画面像素化 |
| 交付物 | PNG atlas + meta.json（`stratix-sprites` 现有格式） | glb + 渲染层（Phaser 之外再挂一个 WebGL 上下文） |
| owner 看到的 | 一张 sheet，肉眼就能挑 | 一个跑起来的 demo |

### §1.3 本轮做了什么

- 在既有 spike（`~/Work/three-voxel-spike/`）上加了一条**完整的三渲二后处理管线**（不是只有「低分辨率 + 最近邻」）：
  色阶拉伸 → HSL 分级 → median-cut 调色板量化（Bayer 抖动）→ 轮廓/折边描边 → 最近邻放大。
- 产出 **49 张样本**：干净参考 ×1、主参数矩阵 12 张、内部分辨率 × 色数 × 描边 4×3 全组合、
  toon 光照分段 4 张、24 帧旋转序列、8 方向。
- 产出 **总览图** `sanci-samples/samples_overview.png`（每格带参数标注）。
- 产出 **CPU 基准** `bench_cpu_postprocess.json`（5 档内部分辨率的单帧后处理成本）。
- 做了**业界案例的独立事实核验**（§2 + §9）：派单给的 4 个案例前提有 3 条要修正，
  其中 Dead Cells 的「3D 预渲 2D 帧」核验通过，且正面支持本文的路线推荐。

---

## §2 业界案例拆解

> 口径：本节逐条标核验状态。**派单给的 4 个案例前提里有 3 条需要修正**
> （§2.2 方向反了、§2.3 压根不是这个方向、§2.4 的机制描述与会议来源要改），
> 只有 §2.1 站得住 —— 而且它恰好**正面支持**本文的推荐路线。

### §2.1 Dead Cells（Motion Twin，2018）—— ★ 已核实：角色确实是 3D 预渲成 2D 帧（**核验通过**）

来源：Game Developer 对 Motion Twin 的美术管线深访（Thomas Vasseur，2018-01）+
80.lv 对 Motion Twin 的访谈 + Game Developer《Unlocking the Vault #3》。

- **流程（角色/怪物）**：手绘 2D 像素模型图作**参考** → 在 **3DS Max** 里把角色和骨架
  **粗糙地重建**（刻意做得很糙，因为游戏里角色只有 ~50 px 高）→ 导出 FBX →
  **自研渲染器**把网格以「很小的尺寸、**关闭抗锯齿**」渲染 →
  用**低分辨率 + cell shading（色阶着色）**得到像素观感 →
  每帧导出 **PNG + 法线贴图**，运行时用一个基础 toon shader 按法线做 2D 光照。
- **动画刻意做成 2D 式**：关键帧设计，插值帧「只在关键帧之前或之后补，**绝不补中间**」，
  30 fps，重音交给特效 —— 这与「3D 骨骼动画逐帧烘焙」是**刻意不同**的做法。
- **背景不是 3D 渲染的**（派单前提之外的重要细节）：背景与装饰**在 Photoshop 里手绘**，
  再重绘出法线贴图，由 Motion Twin 的「动态 3D 光照系统」照亮
  （「雕像左边的火把会从正确方向照亮雕像」）。
  → **角色走 3D 预渲、背景走手绘 + 3D 光照**。
- 未核实：二手资料提到的工具名「fbxCruncher」查无此仓（GitHub 搜索 0 结果），
  视为以讹传讹；渲染器的具体像素尺寸、是否有调色板量化步骤，公开资料未述；
  **没有 GDC 的美术管线演讲**（GDC 2019 的 Dead Cells 场次是设计向）。

**对本项目的意义（最重要的一条）**：
Dead Cells 的角色管线 = **低分辨率 + 关闭抗锯齿 + 色阶着色 → 导出 2D 帧 → 运行时用 toon shader 打光**，
与本轮 `sanci/` 管线**同构**（低分辨率渲染 → 色阶 → 量化 → 描边 → 2D 帧）。
它证明这条路商业上跑得通，且**不需要 3D 资产进运行时包**。
另有一条直接可用的工程教训：**动画帧宁少勿多**（不做中间帧），这约束预渲的帧数预算。

### §2.2 Eastward（Pixpil / Chucklefish，2019）—— 已核实，但**方向与派单相反**（2D → 3D）

来源：Game Developer 对 Eastward 团队的访谈 + Red Bull 访谈 + Wikipedia。

- Eastward **不是「3D 渲染降成像素」**，而是**反方向**：概念/设计在 Photoshop，
  像素画由美术 Moran 在 **Aseprite** 里画 →
  把 2D 图层**按结构拆分**（「把屋顶和墙拆成两层」）→ **重建为 3D 几何体** →
  在 bump map 里**逐个手绘**以保证游戏内光照表现 → 导入 Pixpil 自研引擎 **Gii**（与 MOAI 融合）。
- 光照是「通用 deferred shading」，整体呈现是 3D：
  「有意思的是 Eastward 是个 3D 游戏，只是 2D 视角」。
- 背景是**手绘像素画 + 3D 光照 + 视差 + 法线/凹凸数据**得到纵深，**不是 3D 模型渲染成像素**。
- 未核实：具体是否有 SSAO / CRT 滤镜 / LUT 后处理链（仅见于 80.lv，未见于开发者访谈）、
  每层像素密度数值，以及「背景是 3D 渲染的」这一说法 —— **没有任何来源支持后者**。

**对本项目的意义**：Eastward 证明的是「**2D 像素资产 + 3D 引擎给光**」这条路，
与 §2.4 的 HD-2D 同族 → 两者共同指向本文的**混合推荐**（§2.5）。

### §2.3 Knuckle Sandwich —— 已核实：**作品是真的，但与三渲二无关**（手绘 2D 像素画）

- 作品属实：2023 年墨尔本独立开发者 **Andy Brophy** 的单人 RPG，
  Dinko / SUPERHOT PRESENTS 发行（PC/Mac/Switch，2023-11-22；2018 年 Kickstarter 12 小时破 A$25k）。
- 但**所有来源都把它描述为手绘 2D 像素画**：Steam 用户标签是 "Pixel Graphics, 2D"，
  商店页从未提及 3D、shader 或 3D 渲染背景；媒体报道只谈早期 Pokémon/Mario 式的像素画风。
  **找不到任何 3D→像素管线的来源。**（引擎被传为 GameMaker，但**未经证实**。）
- **结论：不作为三渲二的案例引用**；若要保留，只能当作「手绘像素画仍是主流产能形态」的反例。

### §2.4 Octopath Traveler / HD-2D（Square Enix + Acquire，2018）—— 已核实，机制描述要修正

来源：4gamer 日文技术报道（最技术化的一手）+ Unreal Fest Europe 2019 演讲
《The Fusion of Nostalgia and Novelty in Octopath Traveler》+ Wikipedia HD-2D 词条。

- **派单核心前提正确**：角色是 **2D 手绘像素 sprite**，**不是** 3D 模型渲染成 2D。
  角色 sprite 通过 **UE4 的 "Paper FlipBook"** 播放，放进 3D 世界；
  角色由 Square Enix 负责（HD-2D 方向 + 像素角色），环境与 3D 资产、UE4 实现由 **Acquire** 负责。
- **机制要修正**：公开资料支持的是「**基于法线的逐像素光照**」——
  逐像素法线信息让场景灯光**逐个像素地**提亮/压暗 sprite，同时保持硬方边；
  另有**世界锚定的像素网格**控制 sprite 的像素 footprint、对齐与缩放。
  但**没有来源支持「shadow map 被采样到 sprite 像素上」**——
  那个说法更像社区 HD-2D shader 教程的演绎，不是 Square Enix 的披露口径。
- 环境「整体由 3D 实时渲染」；Maya 做 3D 侧；`PostProcessVolume` 承载
  ColorGrading / Bloom / DOF / Bokeh / Lens Flares / Ambient Cubemap / Vinette。
- **演讲来源更正**：**没有 GDC 演讲**，要引的是 **Unreal Fest Europe 2019**
  （含 1:2 室内比例无缝技巧、WorldUV 贴图、圆形 alpha 遮罩、灯笼聚光等细节）。
- **「Cottonfant」不存在**：作为 Square Enix/HD-2D 演示或作品查无此物；
  真正的 OT II 试玩是「OCTOPATH TRAVELER II Prologue Demo」（2023-02-09）。
  若派单引用了「Cottonfant 背景管线」，该引用应作废。

### §2.5 从案例里能借的四条

1. **Dead Cells 直接背书本文推荐的预渲路线**（§2.1）：
   低分辨率 + 关抗锯齿 + 色阶着色 → 2D 帧 → 运行时 toon 打光；
   **且 3D 资产不进运行时包**。本轮 `sanci/` 管线与它同构。
2. **动画帧宁少勿多**（Dead Cells：只补关键帧前后，**不补中间帧**，30 fps）。
   → 预渲的帧数预算按「pose-to-pose」设计，不要默认逐帧插值。
3. **混合优于纯替**（Eastward / HD-2D / Dead Cells 的背景都指向这点）：
   3D 负责**光照一致性**，像素负责**可控性**。
   → Stratix 应走「**角色预渲（3D→像素）** + 背景继续手绘像素、由 3D 光照系统照亮」，
   而不是一次性把 world 全改 3D。
4. **逐像素法线光照**（HD-2D）可移植到预渲路线：
   预渲时一并输出**法线贴图**，运行时用基础 toon shader 按法线打光，
   这样同一批帧能跟随世界光照变化 —— **这正是「运行时真 3D」路线想拿到的收益，
   但不用把 3D 模型带进运行时包**。→ §3.3 的折中方案。

> §2.1–§2.4 的来源清单见 §9。

---

## §3 两条子路线对比

### §3.1 汇总表

| 维度 | **A. 预渲 2D 帧** | **B. 运行时真 3D** |
|---|---|---|
| **改动面** | 生产代码 **零改动**。产出物就是 `stratix-sprites` 现有格式（`sheet.png` + `meta.json` + `provenance.json`），Phaser `scene.anims` 直接吃。加工链是**新增离线脚本**，不碰运行时 | 需要在 Phaser 之外再挂一个 WebGL 上下文（Three.js 或 pixi-spine 之类），并把 3D 资源、相机、光照、骨骼接进渲染层。`src/world` 的渲染抽象要开第二个后端 |
| **性能特征** | 运行时只多一次纹理采样，**与现有 2D 像素角色完全同档**。离线成本一次性：本轮实测 **24 帧 270p 全流程 1.06 s**（无头 Chromium + swiftshader，含 PNG 编码），产出 PNG 合计 670 KB；按内部分辨率 240×135 存图集则是 272 KB | 每帧都要：3D 渲染（GPU）+ 像素化后处理。**后处理若在 CPU 侧就是主线程杀手**：实测 19.7 ms/帧 @480×270、83.3 ms/帧 @960×540（§6.4）。搬到 GPU shader 可解，但 median-cut 调色板量化在 GPU 上难以稳定复现 |
| **资产复用** | 模型只作为**渲染输入**（不进包）。sheet 实测 272 KB / 24 帧 | 模型**进运行时包**：`glm54.glb` 8.7 MB（单角色）。多角色线性膨胀 |
| **动画方案** | **逐帧**。预渲多角度多帧 → atlas，动画 = 换帧。这是与现有 sprite sheet 链路完全一致的机制 | **骨骼动画**（实时插值）任意角度/任意时长，但要额外做绑定与权重；或仍走逐帧渲到动态纹理（那就没有 B 的意义了） |
| **光照/外观可变性** | 固定（渲染那一刻定死）。要换光照要重渲 | 实时：任意角度、实时光照、天气/昼夜 |
| **风险** | ① 角度/光照写死，运行时不可变；② 多角度出图的一致性靠管线保证（同一模型 + 同一光照参数）；③ 资产体积随角度数线性增长 | ① 渲染层改造量最大，且要开第二个渲染后端；② CPU 后处理撑不住帧率（除非全 GPU 化，但量化算法要重写）；③ WebGL 上下文与 Phaser 的共存/焦点/生命周期是长期维护负担；④ 桌面端 OK，Electron 壳下还要处理 GPU 上下文丢失 |

### §3.2 为什么选 A（不只是「改动小」）

1. **性能是硬门槛，不是偏好**。同样的像素后处理，B 路线每帧都要付；A 路线一次付完。
   实测数字见 §6.4 —— 270p 已经是本项目能接受的像素感分辨率（135p 太糊），
   对应 CPU 后处理 19.7 ms/帧，**本身就超过 60fps 的 16.7 ms 预算**。
   换句话说：**B 路线不是「慢一点」，是必须把整套后处理重写成 GPU shader 才有救**，
   而 median-cut 量化 + 抖动在 GPU 上的可复现性是另一个研发项。
2. **资产链已经在位**。`stratix-sprites` 已经有 sheet/meta/provenance/密度锁（人物屏高 120px @ L2）
   这一整套分发与验收口径，A 路线直接复用；B 路线要另起一套。
3. **我们的美术产能瓶颈在 2D 定稿图，不在 3D**。A 路线把 3D 当**产能放大器**：
   同一个过审模型派生多角度/多动作帧，替代「每个角度重画一遍」；
   B 路线则要求 3D 资产本身能替代像素美术 —— 那是个更陡的命题。

### §3.3 什么时候 B 路线才划算

- 需要**运行时任意角度**（玩家能自由旋转角色看）—— 目前产品形态（Phaser 俯视/横版）不需要。
- 需要**实时光照变化**（昼夜、天气、法术染色）—— 若产品要做「像素光照随世界变」，
  那更省事的做法是 **HD-2D 式**：2D 像素 sprite + 3D 场景给光，而不是把角色变成 3D。
- 需要**骨骼动画**（大量动作、程序化混合）—— 前提是 3D 模型有干净的绑定；
  目前 `glm54.glb` 是体素挤出产物（每列挤成板），**没有绑定**，这条路现阶段不成立。

### §3.3.5 折中方案：预渲帧 + 法线贴图（推荐路线里的「运行时光照」入口）

Dead Cells（§2.1）与 HD-2D（§2.4）**都**用同一招：**预渲时多导一张法线贴图**，
运行时用 toon shader 按法线给 2D 帧打光。这样：

- 光照可以随世界变（角色进阴影/被火把照亮），**但运行时包里没有 3D 模型**；
- 帧的**几何**仍是死的（不能任意角度转），这是它与真 3D 的分界线。

→ 若 owner 想要「光照会动」但不想背 3D 资产与渲染层，这是**成本最低**的一条。
本轮 `sanci/` 已具备导出法线图的技术前提（渲染到 `WebGLRenderTarget` 时挂 normal pass），
但**本轮未实现**，列入 §7.2 后续步骤。

---

## §4 工具链盘点

### §4.1 Blender 三渲二工作流（离线预渲的工业标准做法）

| 环节 | 做法 | 注意 |
|---|---|---|
| 建模 | 低面数、硬边（无 smooth shading 或极少量）、平面着色 | 平滑法线在低分辨率渲染后会变成糊面 |
| 描边 | **Freestyle**（渲染期 NPR 线稿引擎，靠网格数据 + Z 深度算线）按 view layer 配 Line Set / Line Style；边类型可选 `Silhouette`/`Crease`/`Border`/`Edge Mark`/`Contour` | **Thickness Mode 必须选 `Absolute`**（按绝对像素数）而不是 `Relative`（`Relative` 按图像高度/480 缩放：480 px 时 1.0、240 px 时 0.5，低分辨率下会细到看不见）。低分辨率出图就设 Absolute=1.0 = 1px 描边。**已知限制**：silhouette 边在开放网格/平面片上会消失；面与面交线检测不到 |
| 光照 | Eevee/Cycles + **Shader to RGB → Color Ramp** 做色阶分段（toon shading） | 色阶数（2/3/4 阶）直接决定像素画的「层数」，是本轮 t0/t2/t3/t4 对比的变量 |
| 渲染分辨率 | **按美术像素分辨率渲**（如 480×270），不要按屏幕分辨率渲再降 | 高清渲再降采样 = 糊的像素画（§6.3 有对照）。这正是 Dead Cells 自研渲染器的做法：低分辨率 + **关抗锯齿**（Workbench 有 `No Anti-Aliasing`；EEVEE 用 TAA；Cycles 用 Adaptive Sampling） |
| 输出 | Image Sequence（PNG 无损，文件名用 `#` 补零编号）；Freestyle 可作为 **Render Pass** 输出再用 Alpha Over 合成 | 不存成 JPG（色带会被二次破坏） |
| 抖动 | 渲染端不抖，抖在量化端 | 渲染端抖动会被量化器二次采样，变成脏噪声 |
| 相机 | 正交相机 + 固定光照 rig（一个 `sun` + 一个 `fill` 打光组） | 所有帧共用同一个光照 rig，才能保证帧间明暗一致 |

### §4.2 sculta → glb → Blender 的桥

现有 `sculta` 管线（`~/Work/voxel-spike-glm-54/`）已经把「过审 2D 定稿图」变成 3D：

```
stratix-sprites/sprites/glm/v2/closeup/frame-idle.png   ← kling 过审定稿图
   └─ sprite.py   量化到 11 色 × 3 级明暗（white/cream/skin/pink/grayL/M/D/navy/slate/black/deep）
   └─ build.py    逐列挤板（per-column slab inflation）→ 体素体积
   └─ → glm54.glb （33 材质 = 11 基色 × 3 明暗档，baseColorFactor，无贴图）
```

- **桥接本身是通的**：`glm54.glb` 是标准 glb（`meshes/materials/nodes` 齐全，无贴图），
  Blender / three.js 都能直接打开。
- **但它不是「干净的三渲二输入」**：逐列挤板导致表面全是细长板条，
  在低分辨率下会互相摩尔纹/自阴影，**必须配平滑光照或加法线平滑**，
  否则渲出来是条纹而不是体块（本轮 `samples_overview.png` ① 区能看到这些条纹）。
  → **给 Blender 的建议**：导入后开 `Shade Smooth`（或自定义法线），
  或在 sculta 侧把挤板半径调大，减少细长面片。
- **好消息**：模型**已经调过色**（11 色 × 3 明暗），
  所以「调色板量化」这一步的压力比一般 3D 模型小得多 —— 实测 32 色上限时实际只用 23 色（§6.1）。

### §4.3 Three.js 实时像素化（已有 spike，本轮扩展）

- 位置：`~/Work/three-voxel-spike/sanci/`（本轮新增），原 spike 的 `shoot.js`/`viewer.html` 保留未动。
- 能力：低分辨率 `WebGLRenderTarget` 渲染 → CPU 侧像素后处理 → 最近邻放大；
  参数（内部分辨率 / 色数 / 描边 / toon 阶数 / 抖动 / 机位）全部可调；
  无头 Chromium + swiftshader 跑，不依赖 GPU。
- 本轮把它从「只能看」升级成「能出片」：加了调色板量化、描边、分级、基准。
- **定位**：这套代码是**离线预渲管线**（A 路线）的参考实现 + 效果预览器。
  若要走 B 路线（运行时），得把 `lib/pixel.js` 里的算法翻译成 GLSL —— 其中
  `stretchLevels` / `posterizeHsl` / `quantize` 都有直接的 shader 对应，
  **只有 median-cut 调色板推导**不好搬到 GPU（可以改成「固定调色板 + 最近邻」来绕）。

### §4.3b 预渲时一并导法线贴图（Dead Cells / HD-2D 的共同手法）

- **Dead Cells**：每帧导出「PNG + 法线贴图」，运行时用基础 toon shader 按法线做 2D 光照。
- **HD-2D**：逐像素法线信息让场景灯光逐像素地提亮/压暗 sprite（**不是** shadow map 采样）。
- **对本项目的意义**：这让「预渲的像素帧」保留**跟随世界光照变化**的能力，
  而**不必**把 3D 模型带进运行时包 —— 是 §3.3 折中方案的技术基础。
- 代价：每帧多一张法线图（体积约与主图相当，可打包成同一 atlas 的第二套纹理），
  且运行时需要一个能按法线打光的 2D shader（Phaser 侧可用自定义 pipeline / 自定义 shader 实现）。
- 本轮 `sanci/` **尚未实现**这一项（当前只出颜色帧），列入 §7.2 后续步骤。

### §4.4 Aseprite 后处理（手工收尾环节）

- 用途：预渲出来的帧，**逐帧手工修**（补 1px 描边、抠掉穿模、调整关键帧），
  以及最终把关调色板。
- 关键功能：`Sprite → Set Loop`、`Image → Color → Palette`（palette locking）、
  `Image → Resize`（**Nearest Neighbor**）、`Filter → Pixelize`（慎用，会破坏已有像素网格）。
- 纪律：**palette locking** 很重要 —— 一批帧必须锁在同一套调色板上，
  否则帧间颜色会漂（这正是 §4.1 里「统一光照 rig」要防的同一类问题的像素侧版本）。
- 本项目已有 `stratix-sprites/palettes/`（色板 json + 指纹），可以复用为 palette lock 的权威源。

### §4.5 调色板量化工具速查

| 工具 | 用法 | 注意 |
|---|---|---|
| ImageMagick | `magick in.png -colors 16 -dither None out.png`；`-remap palette.png` 用指定色板重映射；`-ordered-dither MAP[,LEVELS]` | 内建减色是 **octree**（不是 median cut）；默认抖动是 **Riemersma**，`-dither None` 才是无抖动 |
| GIMP 3.2 | `Image ▸ Mode ▸ Indexed`（optimum palette ≤256 / web / 自定义）；抖动可选 None / Floyd-Steinberg（normal、reduced colour bleeding）/ **Positioned Colour Dithering**（动画友好，不逐帧换位置）；`Colors ▸ Map ▸ Palette Map` | 官方文档明确警告：降色数「可能造成色带等副作用」 |
| pngquant | `pngquant --quality 60-80 --speed 1`；`--nofs` / `--ordered` 关 FS 抖动，`--floyd[=N]`，`--posterize` | 用的是 **median cut 变体**；**没有成文的 `--palette` 选项** → 用它做 palette locking 未经验证 |
| Aseprite CLI | `a.png --palette <file> --color-mode indexed --dithering-algorithm <alg> --dithering-matrix <matrix>` | **没有 `--color-matrix` / `-c`**（这个常见误解）；Lospec 色板分发格式是 **.GPL 与 .HEX** |
| Aseprite GUI | `Image → Color → Palette` + palette locking | 逐帧微调 + 锁色板 |
| 本轮自研 | `sanci/lib/pixel.js` 的 `medianCutPalette`（5bit 直方图 + 加权中位数切分 + 背景显著度降权） | 需要「背景不吃掉调色板名额」时用（本轮实测必需，见 §6.6） |

**实测提醒**（本轮踩到的）：**关抖动 + 少色数 = 明显的色带**；
开 Bayer 有序抖动（幅度 8/255）能把 16 色下的暗部层次救回来一点，但不能让 16 色看起来像 32 色。

---

## §5 与现有资产衔接

### §5.1 资产现状盘点

| 资产 | 位置 | 性质 | 建议 |
|---|---|---|---|
| **sculta glm54.glb** | `~/Work/three-voxel-spike/glm54.glb`（与 `~/Work/voxel-spike-glm-54/` 同源） | 3D，33 材质、无贴图、8.7 MB | **留用为渲染输入**（不进运行时包）。但需先解决「挤板条纹」问题（§4.2） |
| **kling 过验定稿图** | `stratix-sprites/sprites/glm/v2/`（`frame-idle/arms/walk/wave.png`，art 160×128） | 2D 像素画，已过审、有 provenance | **留用**。它既是美术源头，也是 sculta 的输入；预渲管线的**一致性基准**（预渲结果应与定稿图「像同一个角色」） |
| **ply2d 切片资产** | `~/Work/voxel-spike-glm-54/slices/`（120 张 `slice_z000..z119.png` + 1 张 `sheet.png`） | 体素逐层剖面 | **降级保留**：作为「体素剖面调试件 / 建模参考」留档，不再是交付形态。若确定不再走体素堆叠，可归档到 `stratix-docs` 附件或从活跃目录移出 |
| **stratix-sprites 现资产** | `stratix-sprites/sprites/<model>/<ver>/` | 各家模型的手绘 2D 资产 | **不动**。三渲二是「新增产能」，不是替换现有资产 |

### §5.2 衔接方式（关键：不要造第二套事实源）

现有链路已经收敛成一条：

```
kling 定稿图（160×128 art pixels）
   ├─→ sculta：调色板量化 → 逐列挤板 → glm54.glb
   │      └─→ 三渲二预渲 → 多角度 sprite sheet →（本轮新增的产出）
   └─→ stratix-sprites sheet.png + meta.json + provenance.json（现有分发面）
```

建议把三渲二的产出**并进同一条链**：
新增的 sheet 仍然写 `meta.json`（帧定义/锚点/尺寸）+ `provenance.json`
（来源写明「3D 模型 + 渲染参数 + 调色板指纹」），这样：

- `tools/export.mjs` 的打包、密度锁（人物屏高 120px @ L2）**不用改**；
- 合规审计（每个资产要能回答「谁生成的、基于什么、权利状态」）**有地方可写**；
- 不会在仓里出现「手绘资产」与「3D 派生资产」两套口径打架。

**密度锁的对齐**：现有 lock 是「人物屏高 120px @ L2 稳态镜头」。
预渲时必须按同一套规则出图（人物在目标镜头里的屏高 = 120 美术像素），
否则预渲 sheet 接进 world 会跟手绘角色对不齐。**这是本路线第一个必须先定死的规格。**

---

## §6 实测小样与结论

> 全部样本：`~/Work/three-voxel-spike/sanci-samples/`；总览图 `samples_overview.png`；
> 逐张参数与实测用色数：`manifest.json`。

### §6.1 主参数矩阵（12 组）

固定项：toon 4 阶 + HSL 分级（亮度 5 阶 / 饱和度 3 阶）+ Bayer 抖动 8 + 正面机位（elev 10°, yaw 0°）。

| 内部分辨率 | 调色板上限 | 描边 | **实际用色** | 观感 |
|---|---|---|---|---|
| 135p (240×135) | 16 | 0 | 15 | 能看出角色，但暗部糊、脸缺细节 |
| 135p | 16 | 1 | 15 | 加 1px 轮廓后剪影变干净 |
| 135p | 16 | 2 | 14 | **糊成黑团**，描边膨胀吃掉大半像素 |
| 135p | 32 | 0 | 22 | 层次最好但噪点多 |
| 135p | 32 | 1 | 19 | 可用，但本体仍有细条纹噪点 |
| 135p | 32 | 2 | 15 | 糊 |
| 270p (480×270) | 16 | 0 | 14 | 太闷，脸与衣服同色 |
| 270p | 16 | 1 | 14 | 剪影干净但层次仍不够 |
| 270p | 16 | 2 | 14 | 轮廓过粗 |
| 270p | 32 | 0 | 28 | 细节最丰富 |
| **270p** | **32** | **1** | **23** | **★ 推荐**：剪影干净、层次够、暗部不塌 |
| 270p | 32 | 2 | 20 | 轮廓偏粗，可作备选 |

### §6.2 三个反直觉结论

1. **描边强度与内部分辨率必须一起看**。135p 下描边 2px ≈ 把 4 行像素变 2 行黑，
   角色直接糊掉（① 区第 3 行第 1/2 格）；270p 下描边 2px 仍可接受。
   → **描边宽度要按「内部分辨率的 1 像素」定义，而不是按屏幕像素**。
2. **16 色 vs 32 色的差别集中在暗部层次**。270p/16 色时脸仍然读得出，
   但斗篷/衣褶内部几乎并成一坨黑、细节全丢；32 色能把衣服的层次（深蓝 / 灰 / 亮蓝）分开。
   → **色数决定「暗部有没有层次」，描边与分辨率决定「剪影读不读得出」** —— 这两件事要分开评估，
   不要用「看起来更精细」笼统评价。
3. **模型本身的高频几何是主要噪点源**，不是管线。`glm54.glb` 表面是体素挤板，
   在任何分辨率下都会产生细条纹（① 区各格都可见）。
   → 这是**建模侧要解决的问题**（加平滑 / 减挤板半径），不是后处理能救的。

### §6.3 「低分辨率渲染 + 最近邻」vs「高清渲染再降采样」

本轮管线一律是**低分辨率渲染 → 最近邻放大**（像素网格与内部分辨率严格对齐）。
对照就是 `00_clean_reference.png`（960×540 不做像素化）——
它看着「细腻」，但它**不是像素画**；一旦按 270p 缩小，就会出现每像素半灰的糊边。
这就是 §4.1 里「按美术像素分辨率渲」的实测依据：**降采样 ≠ 像素化**。

### §6.4 性能实测（CPU 后处理单帧成本）

`sanci-samples/bench_cpu_postprocess.json`（无头 Chromium + swiftshader，各档 40 次取均值）：

| 内部分辨率 | 像素数 | **单帧后处理耗时** | 60fps 预算占比（16.7 ms） |
|---|---|---|---|
| 240×135 (135p) | 32,400 | **5.03 ms** | 30% |
| 320×180 (180p) | 57,600 | **9.00 ms** | 54% |
| 480×270 (270p) | 129,600 | **19.71 ms** | **118%（已超）** |
| 640×360 (360p) | 230,400 | **35.51 ms** | 213% |
| 960×540 (540p) | 518,400 | **83.33 ms** | 499% |

（测量环境是容器内无头 Chromium/swiftshader，**绝对值偏保守**；相对关系可用。）

**这张表是本轮最硬的一条结论**：
即便把 3D 渲染放到 GPU（那部分本来就不在 CPU 上），
**只要像素后处理留在 CPU 侧，270p 就已经吃掉整个 60fps 帧预算**。
→ 运行时真 3D（B 路线）必须把后处理整体搬到 GPU shader，
或者干脆预渲（A 路线）。**预渲路线把这笔成本一次性付掉，运行时为零。**

### §6.5 旋转帧序列的观感

- `spin24/`：24 帧 × 15°，**135p / 32 色 / 描边 1**；
  `spin24.gif`（480×270 动画）、`spritesheet_24f_240x135.png`（6×4 sheet，1440×540）。
  （本轮序列用 135p 是为了先看「旋转观感」；按 §6.1 的推荐参数，投产时应改用 270p 重出。）
- **正面与背面可用，背面偏糊**：模型的背面（帽檐/斗篷背面）体素堆积最密，
  135p 下已是条纹。→ 背面如果要投产，需要建模侧再处理（§6.2 结论 3）。
- **8 方向**（`dir8/`，俯角 14°）读得出角色，但**方向间角色宽度变化明显**
  （正面最宽、90° 侧视最窄），这是体素挤板模型的必然结果，接进 world 前要确认
  「同一锚点 + 不同宽度」的美术处理规则。

### §6.6 本轮踩过的坑（写下来免得下次再踩）

1. **用亮度 Sobel 做描边 → 满屏描边**。体素密集模型的高频几何让亮度梯度到处超标，
   结果角色糊成一坨黑。**改用「主体 vs 背景」的轮廓检测 + 分级后的色阶折边**才正常。
2. **median-cut 不降权背景 → 调色板被背景吃掉**。大面积背景色会把名额占满，
   主体被压成几坨暗色。**按显著度对背景像素降权**（本轮实现：`bgWeight=0.15`）。
3. **toon 色阶下限压到 0.24 → 暗色材质全黑**。模型大半材质是 navy/black，
   色阶下限必须抬到 ~0.43 才看得见结构。
4. **3/4 侧视角读不出角色**。这个 sculta 模型在 yaw≈25° 时是一团乱麻，
   正视角（yaw 0）才读得出角色。→ **角色渲染的默认机位必须锁正视角**。

---

## §7 推荐方案与迁移步骤

### §7.1 推荐

**走 A（预渲 2D 帧）路线**，把三渲二定位成**手绘像素美术的产能放大器**，而不是替代品：

1. **主路线**：过审定稿图 → sculta 3D → **离线预渲多角度 sprite sheet** → 现有 `stratix-sprites` 分发链。
2. **视觉参数**（本轮实测推荐，owner 可在总览图上调整）：
   内部分辨率 **270p（480×270）**、调色板上限 **32 色**、描边强度 **1**、
   toon **4 阶**、HSL 分级 **亮度 5 阶 / 饱和度 3 阶**、Bayer 抖动 **8**。
3. **暂不做**运行时真 3D。若将来要做「随世界变的光照」，**优先级排序**是：
   ① **预渲帧 + 法线贴图 + 运行时 toon shader**（§3.3.5，Dead Cells / HD-2D 的共同做法，
   运行时包里没有 3D 模型）→ ② HD-2D 式（2D 像素 sprite + 3D 场景给光）→ ③ 真 3D。
   ① 的成本最低，应优先做。

### §7.2 迁移步骤（概要）

| 步 | 做什么 | 产出 / 验收 |
|---|---|---|
| 0 | **owner 在 `samples_overview.png` 上圈定「就要这个味」** | 一句话参数口径 + 一个被圈的格子 |
| 1 | **修建模噪点**：Blender 导入 glm54.glb 后开平滑着色 / 调 sculta 挤板半径；出 4 方向对照图 | 270p 下表面无细条纹 |
| 2 | **固化预渲脚本**：把 `sanci/` 的管线收敛成 `stratix-sprites/tools/render-3d.mjs`（Three.js headless，出 PNG sequence + 参数 JSON + 可选法线图） | 一条命令能从 glb 出全套帧 |
| 3 | **出首个角色的 8 方向 × 3 动作试产**（idle/walk/攻击），走 Aseprite 手工收尾 + palette locking | 一张 8×3×N 帧的 sheet |
| 4 | **对齐密度锁**：按「人物屏高 120px @ L2」出图，写进 `meta.json` | 与现有手绘角色同屏时对齐 |
| 5 | **并入现有分发链**：写 `meta.json` / `provenance.json`（来源 = 3D 模型 + 渲染参数 + 调色板指纹），跑 `tools/export.mjs` | `stratix-sprites` 打包产物含新资产 |
| 6 | **world 接入**：现有 Phaser `scene.anims` 消费 sheet，**零改动** | 在 world 里能跑动、锚点/阴影正确 |
| 6.5 | **（可选）导出法线贴图**：预渲时一并出 normal map，运行时用 toon shader 打光（§3.3.5） | 同一批帧能跟随世界光照，运行时无 3D 资产 |
| 7 | **再评估运行时 3D**：只有当出现「运行时任意角度」的真实需求时才启动；启动前先做 GPU shader 版后处理的可行性验证 | 独立评估文档 |

### §7.3 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 建模侧条纹噪点 | 预渲出来「不干净」 | 步 1 先修建模；后处理只能压不能消 |
| 多角度一致性 | 8 个方向看起来不像同一个人 | 同一模型 + 同一光照 rig + 同一相机距离出全套；Aseprite 锁调色板 |
| 密度锁没对齐 | 接进 world 与手绘角色错位 | 步 4 单独验收 |
| 角度/光照写死 | 后续想动态光照要重渲 | 渲染参数 JSON 存档 + 可复现（步 2） |
| 预渲管线与手绘两套口径 | 资产治理混乱 | 一律写进 `meta.json`/`provenance.json` 同一套口径（步 5） |

---

## §8 附录

### §8.1 文件清单

**小样（`~/Work/three-voxel-spike/`）**

```
sanci/
  README.md                    管线说明 + 参数表
  sanci-viewer.html            渲染 + 后处理主程序（window.__render）
  lib/pixel.js                 分级 / median-cut / 量化 / 描边算法
  sanci-shoot.js               参数扫描 + 旋转帧序列 → sanci-samples/
  sanci-compose.js|.html       拼总览图
  sanci-bench.js               CPU 后处理基准
sanci-samples/
  samples_overview.png         总览图（带参数标注）★ 主看这张
  manifest.json                每张样本的参数 / 实际用色数 / 调色板
  bench_cpu_postprocess.json   性能基准
  00_clean_reference.png       干净参考（不像素化）
  10_matrix_r{135,270}_p{16,32}_o{0,1,2}.png   主参数矩阵 12 张
  20_toon_t{0,2,3,4}.png       toon 分段对比 4 张
  spin24/f00..f23.png          24 帧旋转序列
  spin24.gif                   旋转动画（480×270）
  spritesheet_24f_240x135.png  24 帧 sprite sheet（6×4）
  dir8/d0..d7.png              8 方向
```

**调研文档**：`stratix-docs/docs/research/sanci-3d-to-pixel.md`（本文）

### §8.2 复现命令

```bash
cd ~/Work/three-voxel-spike
node sanci/sanci-shoot.js      # 49 张样本 + manifest.json
node sanci/sanci-compose.js    # samples_overview.png
node sanci/sanci-bench.js      # bench_cpu_postprocess.json
```

依赖：`three@0.160`、`puppeteer-core`、系统 `/usr/bin/chromium`（swiftshader 软件渲染）；
本目录不装依赖，跑在 `../node_modules` 上。

### §8.3 待 owner 决策 / 后续补齐

1. **总览图上圈定目标参数**（步 0）—— 本文所有推荐都基于 270p/32 色/描边 1。
2. **§2 的案例核验已完成**（见 §9）：Dead Cells = 已核实；Eastward = 已核实但方向相反；
   Knuckle Sandwich = 已核实但与三渲二无关；Octopath = 已核实但机制/来源需按 §2.4 更正。
   后续文档引用这 4 条时请直接用 §2 的口径，不要再沿用派单原文。
3. **背景层是否也走 3D**（Dead Cells 式「手绘背景 + 法线图 + 3D 光照系统」）—— 本轮未评估，属下一次范围。
4. **预渲帧 + 法线贴图的运行时 toon shader**（§3.3.5 / §4.3b）—— 技术前提已具备，本轮未实现，需排期验证。
5. **建模侧条纹噪点的修法**（Blender 平滑着色 vs sculta 挤板半径）—— §7.2 步 1，需 owner 拍板走哪条。

---

## §9 来源与核验

> 本节列出 §2 与 §4 中外部事实的来源与核验状态。**本节所有内容为外部资料**，
> 与本文其余章节（本机实测）严格分开 —— 结论以 §6 的实测为准。

### §9.1 案例

| 案例 | 核验状态 | 来源 |
|---|---|---|
| Dead Cells | **已核实**（角色 3D 预渲 2D 帧成立；背景为手绘+法线图+3D 光照） | [Game Developer 美术管线深访](https://www.gamedeveloper.com/production/art-design-deep-dive-using-a-3d-pipeline-for-2d-animation-in-i-dead-cells-i-) · [80.lv Motion Twin 访谈](https://80.lv/articles/interview-with-the-developers-of-dead-cells) · [Unlocking the Vault #3](https://www.gamedeveloper.com/design/the-secrets-of-dead-cells-smart-constraints-unlocking-the-vault-3) |
| Eastward | **已核实**，但方向与派单相反（2D → 3D 拆层重建 + bump 手绘 + deferred shading） | [Game Developer 访谈](https://www.gamedeveloper.com/art/eastward-s-creators-share-insights-on-making-pixel-art-adventures) · [Red Bull 访谈](https://redbull.com/int-en/eastward-interview) · [Wikipedia](https://en.wikipedia.org/wiki/Eastward_(video_game)) |
| Knuckle Sandwich | **已核实为真实作品**，但**与三渲二无关**（手绘 2D 像素画） | [Steam 商店页](https://store.steampowered.com/app/2121940/) · [PC Gamer](https://www.pcgamer.com/au/knuckle-sandwich-the-rpg-about-fast-food-and-cults-smashes-kickstarter-goal-in-12-hours/) · [ABC](https://www.abc.net.au/news/2024-08-13/australia-in-video-games/104053660) |
| Octopath Traveler / HD-2D | **已核实**（2D 像素 sprite + UE4 Paper FlipBook + 逐像素法线光照 + 世界锚定像素网格）；「shadow map 采样」无来源支持；「Cottonfant」不存在 | [4gamer 技术报道](http://business.4gamer.net/article/1810/18101801/) · [Unreal Fest Europe 2019](https://confpad.io/conferences/unreal-fest-europe-2019/the-fusion-of-nostalgia-and-novelty-in-octopath-traveler) · [Wikipedia HD-2D](https://en.wikipedia.org/wiki/HD-2D) · [OT II Prologue Demo](https://square-enix-games.com/en_US/home/octopath-traveler-ii-free-prologue-demo-available-now-new-trailer) |

### §9.2 工具链

| 事实 | 来源 |
|---|---|
| Freestyle 是渲染期 NPR 线引擎（依赖网格数据 + Z 深度）；Line Set / Line Style 配置；边类型 Silhouette/Crease/Border/Edge Mark/Contour；Thickness Mode = Absolute（绝对像素）vs Relative（按高度/480 缩放）；可作为 Render Pass 输出；silhouette 边在开放网格上消失、面交线不检测 | [Freestyle 导言](https://docs.blender.org/manual/en/latest/render/freestyle/introduction.html) · [Line Set](https://docs.blender.org/manual/en/latest/render/freestyle/view_layer/line_set.html) · [渲染设置](https://docs.blender.org/manual/en/latest/render/freestyle/render.html) |
| ImageMagick 内建减色为 octree；`-colors` / `-remap` / `-dither None｜Riemersma｜FloydSteinberg`（默认 Riemersma）/ `-ordered-dither` | ImageMagick 文档仓 `www/quantize/index.html`（`usage.imagemagick.org` 当时不可达） |
| GIMP 3.2 `Image ▸ Mode ▸ Indexed`；抖动 None / Floyd-Steinberg(normal、reduced colour bleeding) / Positioned Colour Dithering；降色数可能造成色带 | GIMP 3.2 官方文档 |
| pngquant 用 median cut 变体；`--quality/--speed/--nofs/--ordered/--floyd/--posterize`；**无成文的 `--palette`** | pngquant 文档 |
| Aseprite CLI `--palette <file> --color-mode indexed --dithering-algorithm --dithering-matrix`；**无 `--color-matrix`**；Lospec 色板为 .GPL / .HEX | Aseprite CLI 文档 |
