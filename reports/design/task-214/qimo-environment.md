# task_214_04 · LPC 环境配套设计规范（砌墨 · 独立第二翼）

> 角色：砌墨（character_1796562375340_2 · 游戏开发 / 像素美术，场景与环境方向）
> 分支 `autopilot/task-214-04-openclaw-wing` · 基线 `eb6890d7325af6459c85c0a2790841286ad0e423` · 本单只新增这一个文件
> 口头禅：先把状态画清楚。

## 0. 结论先行

| 项 | 事实 |
|---|---|
| 真实模型 | `newapi/glm-5.4`（会话运行时元数据 "Current model identity: newapi/glm-5.4"；角色档案里标的是 openclaw） |
| 是否真的看了图 | **否。** 两张图的像素都没有进入当前模型的上下文。 |
| 任务状态 | **视觉硬门未通过 → 按失败汇报。** |
| 交付性质 | 第 2 节起是「未经本人目视验证的设计草案」。依据只有三样：仓库源码、机器像素测量、二手文字转述。所有"看起来怎样"的判断都等有视觉能力的验收者核对（§14）。 |
| 独立性 | 没有读取、列目录、复制或引用 `reports/design/` 下任何既有文件；只新建了本文件。 |

### 0.1 硬门为什么没过（逐次如实记录）

1. 用 `read` 直接打开两张 PNG。两次返回原文都是：
   `[Current model does not support images. The image will be omitted from this request.]`
   我这边没有收到任何图像内容。
2. 改用 `view_image`（工具描述 "Inspect image(s) in private model context with available vision"，带可选 `model` / `prompt` 参数）。三次调用返回的都是 **text 内容块**——是另一条视觉通道给出的文字转述。那条通道用的具体型号我看不到，我也没有传 `model`。
3. 所以：当前模型没有图像输入能力。「把图作为图像真实输入给当前模型并看图」这条无法满足。

二手转述顶替不了看图，而且不可靠：同一张图两次转述互相矛盾，且与机器实测不符（§1.3）。

### 0.2 证据标记

- 〔源码〕读仓库源码/文档得到，给 `file:line`。
- 〔实测〕本次脚本对真实文件量出，给数字和复现办法。
- 〔转述〕`view_image` 的二手文字，不是本人目视。
- 〔推断〕由以上事实推出，未经目视验证。

## 1. 视觉证据（可审计）

### 1.1 证据文件

| # | 文件（相对 worktree） | 原始像素尺寸 | 字节 | SHA-256 |
|---|---|---|---|---|
| 图1 | `reports/weak-model/task-213-composed-walk-claude-code.png` | 832 × 256，8-bit RGBA，非隔行 | 19,865 | `8c2013242be6b2a00250f7105e9c3706a4b608d291377172e3ff2f3af0ce025e` |
| 图2 | `reports/ui-ab/2026-12-06/task-239-02-02/A-cross-focus-desktop.png` | 1440 × 900，8-bit RGB，非隔行 | 116,093 | `cb9709361651ac33ea0553853303d1c70d5e9f7deedf4a56f01f1fa1ace805a0` |

### 1.2 我实际拿到的内容

**（a）机器像素测量〔实测〕。** 用 `node_modules/pngjs` 直接解码像素。这不是看图，是量图。脚本放在 worktree 外的 `/tmp/qimo-measure/`（只读、不进仓），核心逻辑见附录 A。

图1（LPC 角色帧）：

- 13 × 4 个 64×64 帧位。第 0–8 列有内容，第 9–12 列全透明；内容宽度占整图 67.3%。
- 背景**透明**：alpha=0 的像素占 81.4%，半透明 2.8%，不透明 15.71%。
- 单帧（第 2 行第 2 列）：全不透明本体包围盒 x16–47、y14–62，即 **32 × 48 px**；脚下另有半透明椭圆影 **30 × 13 px**（y51–63），颜色 `#2f2020` @ α=152。
- 朝向行差异：第 0/2 行本体宽 32 px，第 1/3 行宽 23–28 px（侧面）。
- 颜色：全图不透明像素共 35 种精确颜色。色相分类：暖色 82.7%、暗色 17.0%、蓝青 0.3%。按像素计平均饱和度 58.3%、平均明度 34.9%；明度 < 0.30 的像素占 50.7%。
- 单帧主要颜色（像素数）：`#fdd082` 98 · `#ef7e19` 83 · `#d75b1a` 79 · `#200c0d` 70 · `#281716` 67 · `#ea9f54` 62 · `#b7996a` 51 · `#81310a` 49 · `#301723` 48 · `#63200b` 43。
- **交叉验证**：按列对 4 个朝向帧的不透明像素数求和，得 `4357/4284/4301/4356/4470/4495/4485/4326/4338`，与 `reports/weak-model/task-213-implementation.md` §1 记录的 walk 各帧非透明像素数**逐个完全一致**。我量的确实是那张真实合成图。

图2（当前 RTS 画布截图）：

- 精确颜色 8,050 种。占比最高的是 `#0b1114`（67.16%）、`#161b23`（20.49%）、`#1e252d`（4.36%）。
- **调色板 7 色里 6 色出现 0 像素**：`#0d1126`（background）、`#1a2140`（grid）、`#4fc3f7`、`#f0a020`、`#2ecc71`、`#ff5470` 全是 0；`#8a6bff`（accent）只有 10 px。
- 亮像素（相对亮度 > 0.35）只占 **0.53%**。
- 布局剖面（某种颜色占比 ≥ 50% 的连续区间）：面板色行 y=0–38；画布色行 y=42–800；面板色列只有 x=13–24 与 x=319–330 两段；画布色列 x=332–1439。
- 〔推断〕这张截图里**没有被渲染出来的 Phaser 战场内容**：场景底板色 `#0d1126` 和格网色 `#1a2140` 都是 0 像素。所以它不能当"现有建筑/区域长什么样"的视觉参照，现有外观只能从源码读。

**（b）二手文字转述〔转述〕。** 原文节选，不改写：

- 图1："four horizontal rows of small armored fantasy adventurer sprites… spiky orange hair, orange and brown clothing or armor, boots, gloves, and a round gray shield-like base or shadow beneath the feet… chunky pixels, warm colors, and strong dark outlines."
- 图2："The central canvas is mostly empty, with a muted message in the middle: “RTS 画布 · 隔离测试 WorldState（非生产数据注入）”." 以及 "There are no visible units, buildings, fences, ground tiles, or decorative scenery. No grid lines are visible."

方向上与实测一致（暖色角色、极暗界面、空画布）。

### 1.3 转述可靠性校准

| 项 | 转述①（不带提问） | 转述②③（带提问） | 机器实测 |
|---|---|---|---|
| 图1 有内容的列 | "spaced evenly across the left half"，"right half… mostly empty" | "10 columns × 4 rows… No columns are empty" | 13 个列位；第 0–8 列有内容；9–12 列全透明；占宽 67.3% |
| 图1 背景 | "on a black background" | "Solid black, not transparent" | alpha=0 占 81.4%（透明） |
| 图1 角色在帧内高度 | — | "roughly the middle ~40 px… only an visual estimate" | 本体 48 px 高（不含 13 px 影子） |
| 图1 颜色 | — | 头发 "#A84E12 / #C45A16" 等 | 主色 `#ef7e19` `#d75b1a` `#fdd082` `#ea9f54`（按像素数） |
| 图2 画布底色 | "mostly empty" | "#080A0B" | `#0b1114`（67.16%） |
| 图2 栏面色 | — | "#15181C" | `#161b23`（20.49%） |
| 图2 顶栏高度 | — | "(0, 0, 1440, 39)" | 面板色行 y=0–38，39 px，一致 |
| 图2 画布范围 | — | "(324, 40, 744, 750)" | 画布色 ≥ 50% 的列一直延伸到 x=1439，与"宽 744"不符 |

八项里只有一项对上。结论：转述只能当"大致有什么"的线索，数字一律以实测为准。

### 1.4 复现

```bash
# 在 worktree 根目录执行（脚本只读，不在仓内）
sha256sum reports/weak-model/task-213-composed-walk-claude-code.png \
  reports/ui-ab/2026-12-06/task-239-02-02/A-cross-focus-desktop.png
file reports/weak-model/task-213-composed-walk-claude-code.png \
  reports/ui-ab/2026-12-06/task-239-02-02/A-cross-focus-desktop.png
node /tmp/qimo-measure/measure.cjs    # 帧包围盒 / 颜色 / 截图剖面 / 对比度 / 几何换算
node /tmp/qimo-measure/measure2.cjs   # 列和交叉验证 / 对比度表 / 布局剖面
node /tmp/qimo-measure/frame.cjs      # 单帧 alpha 与颜色组合、逐行范围
node /tmp/qimo-measure/raster.cjs     # §5 的字符画（由矩形表渲染）
node /tmp/qimo-measure/credits-lookup.cjs  # 上游 CREDITS.csv 逐层署名
```

`/tmp` 里的脚本不是交付物（写范围只允许一个文件），重启会丢；附录 A 给了核心算法，关键数字可独立复算。

## 2. 设计约束（事实底座）

### 2.1 几何与比例〔源码 + 实测〕

| 量 | 值 | 出处 |
|---|---|---|
| 战场 | 3200 × 2400 | `src/core/types.ts:170` |
| 区域格 | 7 × 5；每格 457.14 × 480；区域矩形 = 格 − 2×24 = 409.14 × 432 | `src/world/objects/task-building.ts:51-55,234-235` |
| 建筑位次 | 4 列 × 3 行；间距 102.29 × 144；占地边长 48 | `task-building.ts:57-61,337-338` |
| 建筑中心 | 小数坐标（中心格首栋 x = 1446.57） | `task-building.ts:347-348` |
| 角色帧 | 64 × 64；缩放 0.8 得 51.2；origin (0.5, 0.75) | `src/world/appearance/constants.ts:27`；`src/world/objects/unit-sprite-sheet.ts:53`；`src/world/objects/unit-layer.ts:1238-1239` |
| 角色可见本体 | 25.6 × 38.4（实测 32 × 48 再乘 0.8）；脚下影 24 × 10.4 | §1.2 |
| 命中 | 命中半径 20；占位圆半径 16；有形象时脚点半径 5 | `src/world/objects/unit-object.ts:29`；`unit-layer.ts:119,209` |
| 建筑 : 角色 | 占地 48 比帧框 51.2 ≈ 0.94；建筑宽比本体宽 ≈ 1.9；完工楼地面以上 60 比本体高 38.4 ≈ 1.56 | 计算 |

### 2.2 缩放只有三档〔源码〕

| 档 | zoom | 出处 |
|---|---|---|
| **首屏全景** | `min(视口宽/3200, 视口高/2400)`，夹硬护栏 [0.25, 3]。1108×759 视口得 0.316；760×561 得 0.25 | `src/world/camera/camera-nav.ts:69-84`；`camera-math.ts:44`；`src/world/scenes/BattlefieldScene.ts:537` |
| 用户滚轮 | 0.6 – 1.6，每格 ×1.12 | `src/core/theme/visual-spec.ts:594-598`；`camera-nav.ts:39-42` |
| 导演聚焦 | 1.35 | `visual-spec.ts:615` |

**进场第一眼就是全景**（`BattlefieldScene.ts:526-537`）。那时候一栋建筑 12–15 px，一个角色本体 6.4 × 9.6 到 8.1 × 12.1 px，一条 2 px 线只有 0.5–0.63 px〔实测换算〕。所以"缩略视角"不是次要场景，是首屏形态。

### 2.3 屏上空间〔源码 + 实测〕

- HUD 占位：左栏上限 320 px（28vw）、右栏上限 360 px（30vw）、底栏 34% 屏高且上限 300 px、间距 16（`visual-spec.ts:375-390`）。1440×900 下留给战场的大约是 700 × 520 这个量级〔推断〕。
- 图2 实测：顶栏 39 px 高；画布色列从 x=332 一直到右缘。
- 补充测量（**不是必读输入，未目视**）：同目录 `A-cross-focus-narrow.png` 为 640×900，其中画布色占比 ≥ 50% 的列区间为空，行区间只有 y=585–623 与 y=826–837。窄屏下战场可视区非常小。

### 2.4 深度表〔源码〕

| depth | 对象 | 出处 |
|---|---|---|
| −6 | 战场底板（background 填充 + accent 2 px 描边） | `BattlefieldScene.ts:177,183,1880-1892` |
| −5.5 | 地面渐变 | `src/world/objects/ground-layer.ts:43` |
| −5 | 格网 | `ground-layer.ts:45` |
| −3 | 区域底色矩形 | `src/world/objects/building-layer.ts:38` |
| −2.5 | 依赖光路线 | `src/world/objects/dependency-flow-layer.ts:38-44` |
| −2 | 建筑 | `building-layer.ts:40` |
| −1.5 | 缺失审计环 | `dependency-flow-layer.ts:43` |
| −1 | 边缘渐晕（压在建筑之上） | `ground-layer.ts:47` |
| −0.5 | 云 | `src/world/objects/cloud-layer.ts:27` |
| 0 | 单位 | — |
| 1 / 2 | 区域名浮字、脚下脉冲 / 指令特效 | `building-layer.ts:42`；`src/world/objects/task-fx-layer.ts:67-72` |
| 4–5 | 任务浮标 | `task-fx-layer.ts:465,495` |

### 2.5 现状问题清单

全部来自源码与实测，不涉及"好不好看"。

1. **排队/施工只有描边，没有实心剪影。** 地基是 2 px 灰框（`building-layer.ts:416-433`），施工是 2 px 琥珀线（`:436-447`），完工是 36×64 实心块（`:557-585`）。全景 zoom 下 2 px 线只剩 0.5–0.63 px，实心块有 9–11 px。结果是在"正在发生什么"最该被看见的视角里，**完工最显眼，排队和施工最不显眼**。优先级是倒的〔推断〕。
2. **等裁决的任务在地图上找不到。** `awaiting_approval` 与 `running` 同态（`task-building.ts:119-130`）。
3. **被取消的任务冒充故障。** `cancelled` 与 `failed` 同为 `failed: true`（`task-building.ts:132-134`），于是红叉加烟雾（`building-layer.ts:427-431,487-500`）。取消不需要人处理，红叉加烟是假警报。
4. **施工色和角色同一色相带。** 施工色 `progress` `#f0a020` 色相 36.9°；实测角色主色 `#ef7e19` 为 28.3°、`#d75b1a` 为 20.6°。品牌预设里 claude-code 与 openclaw 都是暖橙（`src/world/appearance/brand-presets.ts:22,25`）。全景 zoom 下琥珀框挨着暖橙角色会糊成一片〔推断〕。
5. **建筑坐标是小数，且战场没开像素渲染。** 区域宽 409.14（`task-building.ts:234`），建筑中心落在小数（`:347-348`），容器定位没取整（`building-layer.ts:360,374`）；Phaser 配置只有 type / parent / backgroundColor / scale / scene（`src/app/main/main-entry.ts:1873-1878`），没有 `pixelArt` 或 `roundPixels`。形象预览那台反而开了 `pixelArt: true`（`src/app/services/appearance-preview-game.ts:138`）。
6. **建筑层完全没接 reduced-motion。** 吊臂 tween（`building-layer.ts:459-468`）、高亮呼吸（`:224-231`）、烟雾 timer（`:502-515`）、逐窗链（`:591-606`）、区域点亮与浮字（`:281-330`）都不读开关。单位层、回放层、特效路由早就接了（`unit-layer.ts:381`；`src/world/objects/replay-layer.ts:72`；`BattlefieldScene.ts:473`）。
7. **区域名只浮一次。** 约 2.2 s 后自毁（`building-layer.ts:296-330`，`delay: 1600` 在 `:326`），之后地图上没有区域名。
8. **角色暗部与地面同暗。** 实测轮廓色 `#200c0d` 对背景 `#0d1126` 的对比度是 1.00，`#281716` 是 1.09。
9. **渐晕压在建筑之上。** 深度 −1，透明度 0.55，带宽 180 px（`ground-layer.ts:12-13,47,79`；`src/world/objects/ground-layout.ts:22`）。地图边缘 180 px 带内的状态色被一起压暗。
10. **多任务溢出。** 一个区域超过 12 条任务时向下溢出区域矩形（`task-building.ts:341-343`）；超过 35 个区域后按 32 px 错位叠放（`:233`）。

## 3. 立场 → 规则

| # | 规则 | 为什么 |
|---|---|---|
| R1 | 状态先于氛围。任何氛围元素不得改变状态的色相、明度次序。 | 先把状态画清楚 |
| R2 | 每个状态至少两重编码：剪影 + 颜色，细节档再加图标。 | 色觉差异、缩略、低对比下单通道会失效 |
| R3 | 环境让位：材质明度 ≤ 35%、饱和度 ≤ 45%（例外只有 neutral-200、neutral-100，它们是标记和文字，不是材质）；语义色只出现在固定位置的小面积。 | 角色实测平均饱和度 58.3%、明度 34.9%。环境最亮只到角色的平均明度，最艳比角色平均低 13 个百分点，角色才跳得出来 |
| R4 | 像素纪律：世界坐标取整；形体落在 2 px 网格；描边 1 px；每种材质最多 4 阶色。 | 小数坐标加线性过滤等于发虚 |
| R5 | 只画 `MapBoard` 给的结果，不另存任务真相。 | `task-building.ts` 头注禁令 3 |
| R6 | 性能与降级写进设计，不打补丁。 | 首屏就是全景，常驻动画必须从源头受限 |

品牌预设里角色色相横跨暖橙、黑/深蓝、紫、冷绿、蓝（`brand-presets.ts:20-33`）。所以"环境避开某个色相"不成立，只能靠 R3 的低饱和加明度带让位。

## 4. 色板

语义色**一个都不改**，继续用唯一事实源（`src/core/theme/visual-spec.ts:47-54`，经 `src/world/visual-spec.ts:43-57` 和 `src/world/theme.ts` 门面取用）：

| 语义 | hex | 色相 | 对野外地面 `#1a2140` | 对铺面 `#272f52` |
|---|---|---|---|---|
| unit | `#4fc3f7` | 198.6° | 7.85 | 6.49 |
| progress | `#f0a020` | 36.9° | 7.30 | 6.04 |
| success | `#2ecc71` | 145.4° | 7.48 | 6.19 |
| danger | `#ff5470` | 350.2° | 5.06 | 4.18 |
| accent | `#8a6bff` | 252.6° | 4.21 | 3.49 |

环境色板（新增值；对比度为 WCAG 比值〔实测计算〕）：

| token | hex | 色相 | 饱和度 | 明度 | 对野外 `#1a2140` | 对背景 `#0d1126` | 用途 |
|---|---|---|---|---|---|---|---|
| env-heath（= 既有 grid 值） | `#1a2140` | 229° | 42% | 18% | 1.00 | 1.19 | 野外地面基色 |
| env-heath-hollow | `#151b36` | 229° | 44% | 15% | 1.08 | 1.10 | 野外地面低洼点 |
| env-heath-tuft | `#232b4d` | 229° | 37% | 22% | 1.14 | 1.35 | 野外草簇 |
| env-night-600（地块） | `#202747` | 229° | 38% | 20% | 1.08 | 1.28 | 区域内地块基色 |
| env-earth-pad | `#161a30` | 231° | 37% | 14% | 1.09 | 1.09 | 建筑垫层 |
| env-paved | `#272f52` | 229° | 36% | 24% | 1.21 | 1.43 | 点亮街区铺面 |
| env-paved-dark（= env-stone-dark） | `#1c2240` | 230° | 39% | 18% | 1.01 | 1.20 | 铺面石缝 |
| env-paved-light（= env-stone-light） | `#36406c` | 229° | 33% | 32% | 1.58 | 1.87 | 铺面受光 |
| env-night-700 | `#181d36` | 230° | 38% | 15% | 1.05 | 1.13 | 基座、墙背光 |
| env-night-500 | `#2b3359` | 230° | 35% | 26% | 1.29 | 1.53 | 完工墙体、垫层受光 |
| env-night-400 | `#3e4872` | 228° | 30% | 35% | 1.78 | 2.11 | 墙受光、空芯片描边 |
| env-wood-dark | `#2a2433` | 264° | 17% | 17% | 1.05 | 1.24 | 木背光 |
| env-wood | `#3b3346` | 265° | 16% | 24% | 1.31 | 1.55 | 桩、梁、围栏 |
| env-wood-light | `#50465c` | 267° | 14% | 32% | 1.78 | 2.11 | 木受光 |
| env-stone-dark | `#1c2240` | 230° | 39% | 18% | 1.01 | 1.20 | 在建墙 |
| env-stone-light | `#36406c` | 229° | 33% | 32% | 1.58 | 1.87 | 墙顶受光 |
| env-roof | `#2a345c` | 228° | 37% | 26% | 1.31 | 1.55 | 屋顶 |
| env-roof-light | `#3a4676` | 228° | 34% | 35% | 1.74 | 2.06 | 屋顶受光 |
| env-roof-high | `#3c4773` | 228° | 31% | 34% | 1.75 | 2.08 | 脊瓦 |
| env-ink | `#070912` | 229° | 44% | 5% | 1.26 | 1.06 | 落影、徽标底 |
| neutral-200（既有 `DEFAULT_UNIT_COLOR`） | `#94a3b8` | 215° | 20% | 65% | 6.13 | 7.28 | 中性标记 |
| neutral-100 | `#c9d1e2` | 221° | 30% | 84% | 10.26 | 12.18 | 名牌文字 |

共 18 个新值（`neutral-200`、`env-heath` 是既有值）。它们必须进事实源 `core/theme/visual-spec.ts`，经 world 门面导出；**不在 `building-layer.ts` 里另抄**（`ground-layer.ts:10` 的禁令 3 同口径）。

**地面明度带怎么定的。** 实测角色暗部在不同地面上的对比度：

| 角色实测色 | 背景 `#0d1126` | 野外 `#1a2140` | 地块 `#202747` | 铺面 `#272f52` |
|---|---|---|---|---|
| 轮廓 `#200c0d` | 1.00 | 1.19 | 1.29 | 1.44 |
| 暗部 `#63200b` | 1.55 | 1.30 | 1.21 | 1.08 |
| 暗部 `#81310a` | 2.11 | 1.78 | 1.65 | 1.47 |
| 主色 `#ef7e19` | 6.81 | 5.74 | 5.32 | 4.75 |
| 主色 `#d75b1a` | 4.80 | 4.04 | 3.74 | 3.34 |

地面越亮，黑轮廓越立得起来，但深棕暗部越糊；地面越暗则相反。`#1a2140`（明度 18%）是折中：轮廓 1.19，暗部 1.30–1.78，主色 4.04–10.87。深色着装的角色（kimi、dsh 预设是黑/深蓝）只能靠亮一点的地面才看得见——这条**没有实测证据**（手头只有 claude-code 的合成帧），列入风险。

## 5. 基地建筑：六态

### 5.1 状态映射

| core 状态 | 既有建筑态 | 本方案表现 | 剪影高度（距地面接触线） |
|---|---|---|---|
| queued | foundation | 地基：垫层 + 低基座 + 四根角桩 + 基准线，中性色 | 20 px |
| running | building | 施工：在建墙 + 木框架 + 斜撑 + 吊臂，琥珀只给灯带和吊臂 | 30 px |
| awaiting_approval | building | 同施工体，吊臂静止，左上加紫色沙漏徽标 | 30 px（徽标到 42） |
| completed | done | 完工：墙 + 阶梯屋顶 + 逐窗点亮 + 屋顶灯 | 60 px（灯到 69） |
| failed | foundation + failed | 地基 + 红叉 + 烟 | 20 px |
| cancelled | foundation + failed | 地基只留垫层和基座，无角桩，一道中性划线 | 10 px |

高度递进就是进度隐喻：平 → 半高 → 全高。

`awaiting` 与 `cancelled` 需要在 `MapBuilding` 上加两个**派生只读可选字段**（§11 P0 第一行），与既有 `failed` 同一模式：每次 `sync` 由 `task.status` 直接得出，不存历史，不是第二份任务状态。

### 5.2 锚点与格子

- 锚点 = 48 × 48 格中心，与现有容器一致（`building-layer.ts:374`）。x 向右，y 向下，单位世界 px。
- 地面接触线 y = +12；垫层占满 x、y ∈ [−24, 24)。
- 所有矩形落 2 px 网格；容器位置 `Math.round` 后再摆。
- 每态图元数：地基 16 个 `fillRect`；施工 27 个 `fillRect` + 1 条 `lineBetween`；完工 21 个 `fillRect` + 1 个 `fillCircle`。

### 5.3 矩形表

表里每一行就是 `drawFoundation` / `drawScaffold` / `drawTower` 里的一次 `fillRect`，后画的压先画的。

**垫层（六态共用，5 条）**

| 元素 | x | y | w | h | 色 |
|---|---|---|---|---|---|
| 垫层底 | −24 | −24 | 48 | 48 | env-earth-pad |
| 上缘受光 | −24 | −24 | 48 | 2 | env-night-500 |
| 左缘受光 | −24 | −22 | 2 | 46 | env-night-500 |
| 右缘背光 | 22 | −22 | 2 | 46 | env-ink |
| 下缘落影 | −24 | 22 | 48 | 2 | env-ink |

**地基（queued；failed 在此之上加红叉）**

| 元素 | x | y | w | h | 色 |
|---|---|---|---|---|---|
| 基座 | −20 | 2 | 40 | 10 | env-night-700 |
| 基座上缘 | −20 | 2 | 40 | 2 | env-night-500 |
| 后桩 左 / 右 | −20 / 16 | −8 | 4 | 10 | env-wood |
| 后桩受光列 | −20 / 16 | −8 | 1 | 10 | env-wood-light |
| 后基准线 | −16 | −4 | 32 | 1 | env-wood-dark |
| 前桩 左 / 右 | −20 / 16 | 6 | 4 | 10 | env-wood |
| 前桩受光列 | −20 / 16 | 6 | 1 | 10 | env-wood-light |

**施工（running；awaiting 相同主体）**

| 元素 | x | y | w | h | 色 |
|---|---|---|---|---|---|
| 在建墙 | −20 | 0 | 40 | 12 | env-stone-dark |
| 墙顶受光 | −20 | 0 | 40 | 2 | env-stone-light |
| 立柱 左 / 右 | −20 / 16 | −18 | 4 | 18 | env-wood |
| 左柱受光列 | −20 | −18 | 1 | 18 | env-wood-light |
| 横梁 | −20 | −18 | 40 | 4 | env-wood |
| 梁顶受光 | −20 | −18 | 40 | 1 | env-wood-light |
| 斜撑（`lineBetween`，2 px） | (−16, 0) → (16, −14) | | | | env-wood-dark |
| 工作灯带 | −16 | −14 | 32 | 2 | progress |

吊臂保持现状不动（`building-layer.ts:449-468`）：枢轴 (0, −30)，臂长 30，摆幅 ±15°。

**完工（done）**

| 元素 | x | y | w | h | 色 |
|---|---|---|---|---|---|
| 墙体 | −20 | −30 | 40 | 42 | env-night-500 |
| 墙顶受光 | −20 | −30 | 40 | 2 | env-night-400 |
| 墙左受光 | −20 | −28 | 2 | 40 | env-night-400 |
| 墙右背光 | 18 | −28 | 2 | 40 | env-night-700 |
| 屋檐 | −24 | −36 | 48 | 6 | env-roof |
| 檐口受光 | −24 | −36 | 48 | 2 | env-roof-light |
| 屋身 | −18 | −42 | 36 | 6 | env-roof |
| 屋身受光 | −18 | −42 | 36 | 1 | env-roof-light |
| 屋脊 | −12 | −48 | 24 | 6 | env-roof-light |
| 脊瓦 | −12 | −48 | 24 | 2 | env-roof-high |
| 窗 ×6（坐标不动） | x ∈ {−14, 6} | y ∈ {−30, −14, 2} | 8 | 8 | 未亮 background / 亮 success |
| 屋顶灯（不动） | 圆心 (0, −54) | | | r = 3 | success |

**失败（failed）**：垫层 + 地基全部 + 红叉两笔，坐标与现状一致（`building-layer.ts:430-431`）+ 烟雾（现状 `:538-555`）。

**取消（cancelled）**：垫层 + 基座两条（不要角桩和基准线）+ 一道划线：`lineBetween` (−16, 10) → (16, −6)，2 px，`neutral-200`，透明度 0.8。中性色的线段不会触发按 danger 色计数的既有断言。

### 5.4 图示

由上面的矩形表光栅化而来（`raster.cjs`），2 px 一个字符，每列 24 字符 = 48 px。`. ,` 垫层，`w W v` 木，`s S` 石，`# + =` 墙，`R r h` 屋顶，`o` 窗，`P` 琥珀，`@` 落影与徽标底。

```text
queued  地基                  running  施工                 done  完工
                                                              hhhhhhhhhhhh
                                                              rrrrrrrrrrrr
                                                              rrrrrrrrrrrr
                                                           rrrrrrrrrrrrrrrrrr
                                                           RRRRRRRRRRRRRRRRRR
                                                           RRRRRRRRRRRRRRRRRR
                                                        rrrrrrrrrrrrrrrrrrrrrrrr
                                                        RRRRRRRRRRRRRRRRRRRRRRRR
                                                        RRRRRRRRRRRRRRRRRRRRRRRR
                            @@@@@@                        +++oooo++++++oooo+++
                            @PPPPP                        +##oooo######oooo##=
                            @PP@@P                        +##oooo######oooo##=
,,,,,,,,,,,,,,,,,,,,,,,,    @PP@@P,,,,,,,,,,,,,,,,,,    ,,+##oooo######oooo##=,,
,......................@    @P@@PP.................@    ,.+##################=.@
,......................@    @PPPP@.................@    ,.+##################=.@
,......................@    ,.WWWWWWWWWWWWWWWWWWWW.@    ,.+##################=.@
,......................@    ,.wwwwwwwwwwwwwwwwwwww.@    ,.+##################=.@
,......................@    ,.WwPPPPPPPPPPPPPPPvvw.@    ,.+##oooo######oooo##=.@
,......................@    ,.Ww.............vvvww.@    ,.+##oooo######oooo##=.@
,......................@    ,.Ww...........vvv..ww.@    ,.+##oooo######oooo##=.@
,.Ww................Ww.@    ,.Ww.........vv.....ww.@    ,.+##oooo######oooo##=.@
,.Ww................Ww.@    ,.Ww......vvv.......ww.@    ,.+##################=.@
,.WwvvvvvvvvvvvvvvvvWw.@    ,.Ww....vvv.........ww.@    ,.+##################=.@
,.Ww................Ww.@    ,.Ww..vvv...........ww.@    ,.+##################=.@
,.Ww................Ww.@    ,.SSvvSSSSSSSSSSSSSSSS.@    ,.+##################=.@
,.++++++++++++++++++++.@    ,.ssssssssssssssssssss.@    ,.+##oooo######oooo##=.@
,.::::::::::::::::::::.@    ,.ssssssssssssssssssss.@    ,.+##oooo######oooo##=.@
,.Ww::::::::::::::::Ww.@    ,.ssssssssssssssssssss.@    ,.+##oooo######oooo##=.@
,.Ww::::::::::::::::Ww.@    ,.ssssssssssssssssssss.@    ,.+##oooo######oooo##=.@
,.Ww::::::::::::::::Ww.@    ,.ssssssssssssssssssss.@    ,.+##################=.@
,.Ww................Ww.@    ,......................@    ,......................@
,.Ww................Ww.@    ,......................@    ,......................@
,......................@    ,......................@    ,......................@
,......................@    ,......................@    ,......................@
,......................@    ,......................@    ,......................@
@@@@@@@@@@@@@@@@@@@@@@@@    @@@@@@@@@@@@@@@@@@@@@@@@    @@@@@@@@@@@@@@@@@@@@@@@@
```

### 5.5 徽标与图标（细节档）

只有 running 与 awaiting 挂徽标。徽标是"需要你看一眼"的状态灯，其余状态靠剪影或红叉就够。

- 位置：建筑左上 (−24, −30)，12 × 12。底色 env-ink 一圈，语义底 10 × 10，图标 6 × 6 在 (−21, −27)，用 env-ink 画。图标色对语义底的对比度：琥珀 9.23，紫 5.33〔实测计算〕。
- running：progress 底 + 半充圆。awaiting：accent 底 + 沙漏。图标按横向游程合并，不超过 12 个 `fillRect`。

```text
running 半充圆     awaiting 沙漏
.####.            ######
##..##            .####.
#..###            ..##..
#..###            ..##..
##..##            .####.
.####.            ######
```

zoom ≥ 1.0 图标可辨；0.6–1.0 只剩颜色和剪影〔按尺寸推断〕。

### 5.6 全景档：芯片（zoom < 0.6）

首屏形态。每栋一个 44 × 44 芯片，4 px 外圈在 zoom 0.316 下是 1.26 px，正好一条屏幕线。

| 状态 | 外圈 44 × 44 | 内芯 36 × 36 |
|---|---|---|
| queued | env-night-400 空心（`strokeRect` 线宽 4） | 无，露出垫层 |
| running | env-ink 实心 | progress |
| awaiting | env-ink 实心 | accent |
| done | env-ink 实心 | env-night-500，顶部 36 × 4 一条 success |
| failed | env-ink 实心 | danger |
| cancelled | env-night-400 空心 | 一道 4 px 对角线 neutral-200 |

空芯与实芯先分开"没动工 / 已占位"，再靠颜色分进行中、等裁决、完工、故障。done 用最暗的内芯退到最后。横向 1 px 一个字符、纵向每行 2 px。`W` env-night-400 空心圈，`@` env-ink 外圈，`P` progress，`A` accent，`G` success，`X` danger，`#` env-night-500：

```text
queued                running               awaiting

  WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
  WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWW                                    WWWW      @@@@PPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPP@@@@      @@@@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA@@@@
  WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@
  WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@

done                  failed                cancelled

  @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW
  @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW
  @@@@GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                                    WWWW
  @@@@GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                                    WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                                WWWWWWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                              WWWWWWWWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                            WWWWWWW WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                          WWWWWWW   WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                        WWWWWWW     WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                      WWWWWWW       WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                    WWWWWWW         WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                  WWWWWWW           WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW                WWWWWWW             WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW              WWWWWWW               WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW            WWWWWWW                 WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW          WWWWWWW                   WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW        WWWWWWW                     WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW      WWWWWWW                       WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW    WWWWWWW                         WWWW
  @@@@####################################@@@@      @@@@XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX@@@@      WWWW    WWWWW                           WWWW
  @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW
  @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@      WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW
```

芯片用的是 `fillRect` 与 `strokeRect`，danger / success 在这一档是 `fillRect`，不是 `lineBetween`。既有单测的假场景没有 `cameras`，zoom 缺省按 1 走细节档，所以第 7 个 success `fillRect` 不会出现在断言里。

## 6. 区域：围栏、地块装饰、地面瓦片、九宫格

### 6.1 区域底色（不动）

保留现有矩形与 5% → 12% 的点亮过渡（`building-layer.ts:246-294`）。圆角 12（`:260`）先留着；方角围栏套圆角底色，四角会露 4 px 空缺，5–12% 透明度下应该不显眼，目视觉得别扭再改 0。

### 6.2 围栏

- 尺寸：区域宽高各自向下取到 8 的倍数（409.14 → 408），居中。
- 画法：4 条杆 + 4 根角桩，共 24 个 `fillRect`，画进每个区域一个 `Graphics`（`RegionNode` 加一个字段），创建和改尺寸时各画一次。杆均匀、桩只在四角，所以拉伸不变形；将来要更细的纹理再换成 `NineSlice`（Phaser 3.90.0 可用，`node_modules/phaser/types/phaser.d.ts:27456,21037`），纹理 24 × 24、四边 8 px。
- 杆：横杆 y = +3 / +4，上 1 px env-wood-light、下 1 px env-wood-dark，再下方 1 px env-ink 落影；竖杆同理 x = +3 / +4。x 从 4 到 宽 − 4，与角桩搭接 2 px。
- 角桩 8 × 8 格内 4 × 6：顶 1 px 受光，底 1 px 落影。杆先画，桩压顶。

左上角 16 × 16，1 px 一个字符。`W` env-wood-light，`w` env-wood，`v` env-wood-dark，`@` env-ink：

```text
  WWWW
  wwww
  wwwwWWWWWWWWWW
  wwwwvvvvvvvvvv
  wwww@@@@@@@@@@
  wwww
  @@@@
   Wv@
   Wv@
   Wv@
   Wv@
   Wv@
   Wv@
   Wv@
   Wv@
```

- 点亮（`cleared`）：杆的受光那一像素换成 success（透明度 0.9），重画一次。一个 409 × 432 的区域，绿线周长约 1,680 px，占区域面积不到 1%。
- 颜色是木色，**不是 accent 紫**。紫围栏是高饱和装饰，还会和 opencode 角色撞色。
- 深度 −2.8：在区域底色（−3）之上、依赖光路线（−2.5）之下，光路线压在围栏上仍可见。

### 6.3 九宫格规则

| 条款 | 规定 |
|---|---|
| 单元 | 8 px。48 = 6 × 8，408 = 51 × 8，432 = 54 × 8 |
| 角 | 8 × 8，永不缩放 |
| 边 | 8 px 一段，平铺或保持均匀；不拉伸带纹理的边 |
| 心 | 平铺；围栏这种空心的不画心 |
| 尺寸 | 向下取 8 的倍数；最小 24 × 24 |
| 描边 | 外侧 1 px env-ink，内侧上、左 1 px 受光 |
| 色阶 | 每材质 4 阶：暗 / 基 / 亮 / 高 |

### 6.4 地面瓦片

- 瓦片 32 px，与世界格距 64 对齐（`ground-layout.ts:19`）。纹理 64 × 64 装 2 × 2 块，四邻无缝，周期 64 px 防止看出重复。
- 三种地面，一条明度阶梯：

| 地面 | 位置 | 基色 | 纹理 |
|---|---|---|---|
| 野外 heath | 区域之外的全部战场 | `#1a2140` | 每瓦 ≤ 6 px 草簇 `#232b4d`、≤ 4 px 低洼 `#151b36` |
| 地块 lot | 区域矩形内 | `#202747` | 每瓦 ≤ 3 px 碎石 `#2b3359`，四周 2 px 内描边 |
| 铺面 paved | 已点亮区域 | `#272f52` | 16 px 石块，石缝 `#1c2240`，受光 `#36406c` |

- "街区点亮"于是有了字面意思：地面从土变石，再加既有的底色过渡。
- 画法：野外用一整张 `TileSprite`（3200 × 2400，深度 −5.25，在格网之下）；地块每区域一张（深度 −3.5）。纹理由代码确定性生成（按坐标哈希，不用 `Math.random`，与 `smokePhaseForId` 同一纪律，`building-layer.ts:50-62`）。
- 格网保留。瓦片开着时格网透明度降到 0.5，免得像素地面上面浮一层霓虹线。这一条要目视裁决。

### 6.5 地块装饰

- 位置：区域矩形外、地块格内的 24 px 街道带。不进建筑阵列，不进建筑周围 8 px。
- 密度：每区域 ≤ 4 件，全图 ≤ 140 件。尺寸 8 × 8 或 8 × 16。
- 选型：石堆、木箱、灯柱、灌木，按区域 id 哈希确定性挑选。
- 颜色：只用材质色阶。**装饰里禁止出现五个语义色**，免得被当成状态灯。灯柱玻璃是 neutral-200，入夜时按既有暖度函数向 progress 混 28%（`ambience-layout.ts:119-134`；`visual-spec.ts:734`）——那是材质染色，不是状态。
- 画法：全层合成一个 `Graphics`，静态。
- 优先级 P2，砍掉不影响任何状态可读性。

## 7. 地图氛围

- **光照方向**：左上来光。每种材质上、左受光 1–2 px，右、下背光 1–2 px，建筑脚下 2 px 落影。不做动态光，像素画上不做渐变。
- **色调**：夜色冷调。环境色相 228°–231°（与背景同族），木色 264°–267° 但饱和度只有 14%–17%。
- **昼夜**：只保留既有的暖度标量 `setWarmth(level)`（`ground-layer.ts:123-129`），0 常态、1 入夜，真实时间 19–24 点（`visual-spec.ts:732`；`BattlefieldScene.ts:1738-1741`）。瓦片开着时改用 `setTint`，不重画；混色比例沿用 `warmMix` 0.28（`visual-spec.ts:734`）。**不做昼间模式**：夜是产品识别，多一个氛围态就多一份要维护的配色。暖度只染材质，徽标、红叉、亮窗、围栏灯线不染。
- **渐晕**：建议深度从 −1 下沉到 −2.6，让地面和区域沉下去，建筑及其状态标记保持全对比。这改的是一个常量（`ground-layer.ts:47`），但要目视确认云层（−0.5）和单位（0）观感不变。

## 8. 缩略视角与小屏

- **一个阈值**：`OVERLAY_MIN_ZOOM = 0.6`（`src/world/objects/unit-presence.ts:121`），单位名字标签已在用。zoom < 0.6 走全景档（芯片、无文字、吊臂静止）；≥ 0.6 走细节档。不另立口径。
- zoom 由场景喂：相机 `onChange` 里已经调 `this.unitLayer.setCameraZoom(pose.zoom)`（`BattlefieldScene.ts:540-543`），初始补喂在 `:550`。建筑层照样加一行 `setCameraZoom`，自己不订阅相机（假场景没有 `cameras`）。
- 全景档下的尺寸（zoom 0.25 / 0.316）：建筑 12 / 15.2 px，芯片 11 / 13.9 px，角色本体 6.4 × 9.6 / 8.1 × 12.1 px。
- 细节档下：建筑 28.8–76.8 px，角色本体 15.4 × 23.0 到 41.0 × 61.4 px，徽标 7.2–19.2 px，窗 4.8–12.8 px。
- 小屏：战场被两侧栏和底栏挤压（§2.3），全景 zoom 被硬下限 0.25 托住后世界是 800 × 600，比画布还宽。小屏下能读的只有芯片，所以 §5.6 是小屏的主形态，不是备选。

## 9. 性能预算与 reduced-motion

### 9.1 预算

预算值，未实测，落地时用真实场景量。

| 项 | 上限 | 依据 |
|---|---|---|
| 建筑节点 | 每栋 1 个 Container + 3 个 Graphics | 现状，不加对象（`building-layer.ts:373-394`） |
| 每栋图元 | ≤ 40 | §5.2 |
| 区域围栏 | 每区域 1 个 Graphics，24 个 `fillRect`，≤ 35 个区域 | §6.2 |
| 地面瓦片 | 1 + ≤ 35 张 `TileSprite` | §6.4 |
| 装饰 | 全层 1 个 Graphics，≤ 140 件 | §6.5 |
| 生成纹理 | ≤ 5 张，合计约 68 KB（RGBA 估算） | heath / lot / paved 各 64 × 64，围栏 24 × 24，装饰 64 × 64 |
| 常驻 tween | 仅吊臂；zoom ≥ 0.6、在视口内、非 reduced-motion 才开；同时 ≤ 24 条 | 超出时离视口中心近者优先，每次 `sync` 重算 |
| 常驻 timer | ≤ 1（既有共享烟雾 timer） | `building-layer.ts:502-515` |
| 一次性 | 每次跳变 ≤ 6 个 `delayedCall` + 3 个 tween | 逐窗链、区域点亮、浮字 |
| CPU | 环境层每帧 ≤ 1 ms（60 fps，35 区域 / 120 建筑场景） | 目标值 |

"在视口内"要读 `camera.worldView`；拿不到（假场景）就当在视口内。

### 9.2 reduced-motion

读口现成：`readReducedMotion(this.scene.registry)`（`src/world/motion.ts:34-36`）。在 `sync()` 入口读一次，当次 `sync` 内一致。假场景没有 `registry`，读口返回 false，既有断言不受影响。

| 元素 | 常态 | reduced-motion | 出处 |
|---|---|---|---|
| 吊臂摆动 | ±15°，1600 ms | 静止 0° | `building-layer.ts:459-468` |
| 逐窗点亮 | 6 × 200 ms | 直接全亮，屋顶灯同时亮 | `:591-606` |
| 失败烟雾 | 3 团循环，共享 timer 150 ms | 不开 timer，画 1 团静态烟（透明度 0.5） | `:502-555` |
| 高亮呼吸 | 1 → 0.35，600 ms 往复 | 静止描边 | `:224-231` |
| 区域点亮 | 5% → 12%，1000 ms | 直接 12% | `:281-294` |
| 区域名浮字 | 上浮 + 淡入淡出 2.2 s | 原地显示 2.2 s 后直接消失 | `:296-330` |
| 入夜变暖 | 一次性重画 | 不变 | `ground-layer.ts:123-129` |
| 装饰、瓦片 | 本来就静止 | 不变 | §6 |

全景档（zoom < 0.6）同样关掉吊臂和烟雾：0.3 倍下 30 px 臂端的摆动不到 3 px，只剩闪烁噪声。

## 10. 边界场景

| 场景 | 规定 |
|---|---|
| 空态 | 0 区域时只有地面、格网、装饰为 0。环境层不画任何空态文字——那是 HUD 空态层的活（`BattlefieldScene.ts:423-425`）。 |
| 长文本 | 区域名 = `mission.title`，长度任意（`task-building.ts:255`）。常驻名牌单行 13 px，最大宽 `min(区域宽 − 16, 280)`，超出按像素宽度截断加"…"。瓦片和装饰里不出现文字。 |
| 区域名牌（P1） | 位置区域左上 +（8, 8）；底 env-night-700 透明度 0.88，1 px env-night-400 边，字 neutral-100，字体沿用 `style.fontFamily`（`:124`）。深度 −0.9：在渐晕之上、单位之下。仅 `overlayVisible(zoom)` 为真时显示。`buildingCount > 12` 时后缀" +N"（`task-building.ts:81`）。 |
| 多任务 | 超过 12 条向下溢出、超过 35 个区域叠放（§2.5 第 10 条）。环境层保证垫层不透明、芯片仍画；布局本身不在本单改。 |
| 缩略 | §5.6 芯片。 |
| 小屏 | 同上；名牌在全景档隐藏。 |
| 回放 / 导演 | 导演 zoom 1.35 走细节档。 |
| 高 DPI | 像素图需要 NEAREST 过滤加 `roundPixels`；现状没开，见风险 2。 |

## 11. 最小接入

原则：不新增图层、不新增状态存储、`sync()` 签名不变；每一步可单独回滚；默认路径不碰假场景没有的 API。

### P0 · 零新对象、零新 API

| 改动 | 位置 |
|---|---|
| `MapBuilding` 加可选派生字段 `awaiting?`、`cancelled?`，在 `toBuilding` 里由 `task.status` 得出。设成可选，既有测试的 `makeBuilding` 不必改 | `task-building.ts:85-97,325-351` |
| `BUILDING_STYLE` 加材质色引用与 LOD 阈值 | `building-layer.ts:106-125` |
| `sync()` 入口读一次 reduced-motion | `:182` |
| 容器位置取整 | `:360,374` |
| `drawBuilding` 分支扩成六态并判断档位 | `:396-414` |
| 重写 `drawFoundation` / `drawScaffold` / `drawTower` 的矩形与取色，函数名不动 | `:416-447,557-585` |
| 吊臂、高亮、烟雾 timer、逐窗链、区域点亮与浮字按 §9.2 门控 | `:224-231,281-330,459-468,502-515,591-606` |
| 18 个新色值进事实源，经 world 门面导出 | `src/core/theme/visual-spec.ts:47-54`；`src/world/visual-spec.ts:43-57` |

**必须保住的测试不变量**（`src/world/objects/__tests__/building-layer.test.ts`）：

- 失败工地的红叉 = 地基主体上 danger 色的 `lineBetween`（`:365-369`）→ 红叉两笔的 op、颜色、坐标不动。
- 烟团 = 烟雾画布上的 `fillCircle`（`:372-374`）→ 烟仍画在独立的 `smoke` Graphics 上。
- 全亮后 `node.body` 上 success 色 `fillRect` 恰好 6 个，且有 1 个 success 色 `fillCircle` 屋顶灯（`:596-609`）→ success 色的 `fillRect` 在细节档只能用于 6 扇窗。
- 逐窗链恰好 6 个 `delayedCall`，间隔 `index × windowIntervalMs`（`:582-587`）。
- 共享烟雾 timer 全层至多一个（`:491-553`）。
- 假场景只提供 `add.graphics / container / rectangle / text`、`tweens.add`、`time.delayedCall / addEvent`（`:14-15`）。

### P1 · 全景档与名牌

| 改动 | 位置 |
|---|---|
| `BuildingLayer.setCameraZoom(zoom)`，仿 `unit-layer.ts:1503-1505` | `building-layer.ts` |
| 相机 `onChange` 与初始补喂各加一行 | `BattlefieldScene.ts:540-543,550` |
| `RegionNode` 加名牌 | `building-layer.ts:144-148,246-278` |
| `BUILDING_DEPTH` 加 `regionName: -0.9` | `:36-43` |

### P2 · 瓦片、围栏、装饰（特性开关，默认关）

| 改动 | 位置 |
|---|---|
| `GroundLayerOptions` 加 `tiles?: boolean` | `ground-layer.ts:82-86` |
| `GROUND_DEPTH` 加 `tiles: -5.25` | `:39-48` |
| 构造里加一次性的 `drawTiles()`；`setWarmth` 扩展为同时染瓦片 | `:104-114,123-129` |
| `BUILDING_DEPTH` 加 `regionGround: -3.5`、`regionFence: -2.8` | `building-layer.ts:36-43` |
| `syncRegions` 加地块、围栏、名牌 | `:246-278` |
| 场景显式打开 | `BattlefieldScene.ts:422,487` |

能力探测：`typeof scene.add.tileSprite === 'function'` 且 `scene.textures` 存在才走瓦片路径，否则保持现状。

## 12. 素材与许可清单

### 12.1 已在仓里的：角色

上游 `LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator`，钉在 `3c8bd05cebcb92fc30a41a8baea7f659c79829b9`（`docs/LPC-ASSETS.md` §2）。本次取回的原件：

| 文件 | SHA-256 |
|---|---|
| `CREDITS.csv`（22,779 行数据） | `3da5afd5a800c9c73d081c21acf954fa72e6c8e39adf2e47e2967e3ac5773410` |
| `LICENSE`（GPL 第 3 版全文） | `8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903` |

上游 README「Licensing and Attribution」原文：

- "Each piece of artwork distributed from this project (all images in the `spritesheets` subdirectory) is licensed under one or more of the following supported open license(s)"
- CC0: "Allowed to be used under any circumstances, attribution not required"
- CC-BY-SA: "Must credit the authors, may not encrypt or protect AND Must distribute any derivative artwork or modifications under CC-BY-SA 4.0 or later"
- CC-BY: "Must credit the authors, may not encrypt or protect"
- OGA-BY: "Must credit the authors, can encrypt in DRM protected games"
- GPL: "Must distribute any derivative artwork or modifications under GPL 3.0 or later"
- "you must at least credit all the authors (except for CC0 licensed artwork)."
- "Make sure this credits file is accessible from within your game or app and can be reasonably discovered by users"
- "Importantly, the individual licenses may impose additional restrictions. It's your responsibility to conform to the licenses imposed by the artwork in use."

我自己解析 `CREDITS.csv` 的结果〔实测〕：22,779 行，14 个许可档位。档名与 `docs/LPC-ASSETS.md` §5 完全一致，出现次数的前 11 位排序也一致；末三位（GPL 3.0+、CC-BY、OGA-SA 3.0）因计数口径不同互换了次序（那边按 670 条定义计，我按 PNG 行计）。**许可只有 CC0 的行是 1,556 行，占 6.8%**——九成以上的素材不是 CC0。各档出现次数：OGA-BY 3.0 12,516 · GPL 3.0 12,496 · CC-BY-SA 3.0 8,713 · OGA-BY 3.0+ 4,373 · CC-BY 3.0+ 4,216 · CC0 1,556 · GPL 2.0 1,380 · CC-BY 3.0 835 · CC-BY-SA 4.0 548 · CC-BY 4.0 477 · OGA-BY 4.0 460 · GPL 3.0+ 104 · CC-BY 66 · OGA-SA 3.0 25。

图1 那张角色帧来自 `claude-code` 品牌预设（`brand-presets.ts:56-68,75-84`），10 层。逐层署名取自上游 `CREDITS.csv` 原文：

| 层 | 文件 | 作者（原文） | 许可（原文） |
|---|---|---|---|
| shadow | `shadow/adult/shadow.png` | drjamgo@hotmail.com | CC0 |
| body | `body/bodies/male/amber.png` | bluecarrot16, JaidynReiman, Benjamin K. Smith (BenCreating), Evert, Eliza Wyatt (ElizaWy), TheraHedwig, MuffinElZangano, Durrani, Johannes Sjölund (wulax), Stephen Challener (Redshrike) | OGA-BY 3.0, CC-BY-SA 3.0, GPL 3.0 |
| head | `head/heads/human/male/amber.png` | bluecarrot16, Benjamin K. Smith (BenCreating), Stephen Challener (Redshrike) | OGA-BY 3.0, CC-BY-SA 3.0, GPL 3.0 |
| eyes | `eyes/human/${head}/${expression}/brown.png` | JaidynReiman, Matthew Krohn (makrohn), Stephen Challener (Redshrike) | OGA-BY 3.0, CC-BY-SA 3.0, GPL 3.0 |
| ears | `head/ears/medium/adult/amber.png` | JaidynReiman | OGA-BY 3.0+, CC-BY 3.0+, GPL 3.0 |
| nose | `head/nose/straight/adult/amber.png` | Thane Brimhall (pennomi), laetissima, Matthew Krohn (makrohn) | GPL 3.0, CC-BY-SA 3.0 |
| hair | `hair/parted/adult/chestnut.png` | JaidynReiman, Joe White, Manuel Riecke (MrBeast) | CC-BY-SA 3.0, GPL 3.0 |
| torso | `torso/clothes/longsleeve/longsleeve2_cardigan/male/orange.png` | ElizaWy, JaidynReiman, Stephen Challener (Redshrike), Johannes Sjölund (wulax) | OGA-BY 3.0 |
| legs | `legs/pants/male/tan.png` | bluecarrot16, JaidynReiman, ElizaWy, Matthew Krohn (makrohn), Johannes Sjölund (wulax), Stephen Challener (Redshrike) | OGA-BY 3.0, GPL 3.0, CC-BY-SA 3.0 |
| feet | `feet/shoes/revised/male/brown.png` | JaidynReiman, ElizaWy, Bluecarrot16, Stephen Challener (Redshrike), Johannes Sjölund (wulax) | OGA-BY 3.0, GPL 3.0 |

核对方式：发型、上衣、裤子、鞋四个 `sheet_definitions/*.json` 的 `layer_1.male` 已取回核对；其余六层是按文件名在 `CREDITS.csv` 里匹配的，没有逐一取定义文件。来源 URL 逐条在 `CREDITS.csv` 对应行里。

**图1 这张合成帧是衍生作品**，许可是上面十行的并集，按最严者遵守：必须署名（CC0 的 shadow 除外），衍生艺术作品按 CC-BY-SA 或 GPL 3.0 发布。**它不是 CC0。**

### 12.2 环境素材候选（页面级已核，包内未核）

核实方式：2026-12-06 13:18–13:21 UTC 用 `curl` 取 OGA 内容页，读页面上的 Author 与 License(s) 字段和作者描述。各页 HTML 的 SHA-256 如下（`/tmp` 会丢，所以记在这里）：

```text
4526acff9a175e24af1455318f61bf638113527132d63fb215bda7f564fdfa51  lpc-terrains.html
a4f13c4fe252f3e46ae545453d3a80cfaadcce8de3fb9f3a59eb3afe4c642677  lpc-terrain-repack.html
bca3290908cbd1b6c3a8f2278898e960c89aeee823f77ca63e798857b00a7179  lpc-terrain-extension.html
5df78958d1ad3ac5629eecefed1511d4e4b530b4553fe319f21f41146d943fe7  grass-and-tilled-soil.html
bc57ffbb45d3a8ea963c7514392178d4515f491975c8ef82103f5c85e55e4f21  lpc-farm.html
f8b8f71a0ff28b923b0eed4e0634e906503905aab25441662a40a307adce5dca  lpc-revised-base-structure-kit.html
a68afdc4a992ac951265ebd37efbb24f868269a7502c5e1fcbc8f3082f2217c0  lpc-medieval-village-decorations.html
91e2d2d6c8bffc87d80ced94612be121ea4af5ad388d91b45fd5df1fa75e072d  lpc-misc.html
```
**素材包本身没有下载**，包内逐图明细未核。

| 候选 | 作者（页面字段） | 许可（页面字段原文） | 作者的署名说明（原文节选） | 用途 |
|---|---|---|---|---|
| [LPC] Terrains | bluecarrot16 | CC-BY-SA 4.0, CC-BY-SA 3.0 | "A big set of ground (terrain) tiles in LPC style" | 野外、地块、鹅卵石地面 |
| [LPC] Terrain Repack | vaious（提交者 William.Thompsonj） | CC-BY-SA 3.0, GPL 3.0 | "Attribution Instructions: Please see the text file copied from the LPC Tile Atlas. I take no credit for any of the graphics included here, I only repacked them using Tiled." | 地面重打包 |
| LPC terrain extension | caeles | CC-BY-SA 3.0, GPL 3.0 | "This work extends the LPC terrain tiles. Not by new terrains, but by new kinds of tiles." | 瓦片过渡角 |
| Grass and Tilled Soil | spiral atlas | CC-BY-SA 3.0 | "A variation on some of the grass and tilled soil tiles from the lpc terrain tiles… by Lanea Zimmerman." | 翻耕土地块 |
| [LPC] Farm | bluecarrot16 | CC-BY 4.0 | "Ivan Voirol's Slates set is only available under CC-BY 4.0; however, I am willing to license the rest of this set (e.g. barn.png) under OGA-BY 3.0+ or GPL 3.0+." | 围栏（"Two new fences"）；**包内混档** |
| [LPC Revised] Base Structure Kit! | Death's Darling | CC-BY-SA 3.0 | "Copyright/Attribution Notice: DRM-waived. Lanea Zimmerman (Sharm) and Eliza Wyatt. Each sheet has original source links in the Credits.txt files." | 墙、屋顶、简易围栏 |
| [LPC] Medieval Village Decorations | bluecarrot16 | CC-BY-SA 4.0, CC-BY-SA 3.0 | "License: CC-BY-SA 3.0+. See CREDITS-decorations-medieval.txt. All information in this file must be included." | 路灯、旗帜、路牌、围栏 |
| [LPC] Misc | Lanea Zimmerman（提交者 William.Thompsonj） | CC-BY 3.0, GPL 3.0, GPL 2.0, OGA-BY 3.0 | "Attribution Instructions: Please credit Lanea Zimmerman "Sharm" as graphic artist. If you want to credit me you can list me as a contributor." | 路灯、花、石 |

URL 一律 `https://opengameart.org/content/<slug>`，slug 依次为 `lpc-terrains`、`lpc-terrain-repack`、`lpc-terrain-extension`、`grass-and-tilled-soil`、`lpc-farm`、`lpc-revised-base-structure-kit`、`lpc-medieval-village-decorations`、`lpc-misc`。

要点：

- 八个候选只有五种许可组合，但没有一个可以笼统写 CC0。
- `[LPC] Farm` 同一个包里：风车、水车改编自 Ivan Voirol 的 Slates，**只有 CC-BY 4.0**；其余文件作者表示可按 OGA-BY 3.0+ 或 GPL 3.0+。取围栏前要确认取的是哪一个文件。
- `[LPC] Medieval Village Decorations` 要求把署名文件的全部信息带上。
- `[LPC] Misc` 四档并列。我的理解是可择一遵守，这不是法律意见；拿不准就按最严的 GPL 3.0 准备。
- `Terrain Repack` 自己不含新内容，署名要看包内文本。

### 12.3 本方案的默认路径：自绘

§5、§6 的全部图形是代码画的矩形和线段，**不含任何第三方像素**；色值是按对比度算出来的夜色阶梯，不是从 LPC 调色板抄的。走这条路没有第三方署名义务，也就没有误标许可的可能。

### 12.4 衍生与署名规则

1. 重着色、裁切、缩放、拼接 LPC 素材都是衍生作品，继承原素材许可。
2. CC-BY-SA 3.0 素材的衍生以 CC-BY-SA 3.0 或更高版本发布；GPL 3.0 / 2.0 素材的衍生按 GPL 发布；OGA-BY 3.0 署名即可、允许带 DRM。
3. 一张图里混了多档素材，按最严的那档走（上游 README 脚注称 CC-BY-SA 是最严格的一档）。
4. **衍生素材不得标 CC0。** 只有来源行本身是 CC0 的才可以。
5. 署名要能被用户发现：游戏内 Credits 屏或可见链接（上游 README 要求）。Credits 屏属后续单（`task-213-implementation.md` §7 第 5 条）。

### 12.5 署名落地

`assets/spritesheets/ATTRIBUTION.md` 与 `credits.json` 是生成物，不许手改（`docs/LPC-ASSETS.md` 头注）。环境素材若接入，应新增一份环境素材清单作为生成器输入，由脚本合并生成署名；或另设 `assets/environment/ATTRIBUTION.md` 并接进同一个 Credits 入口。本单不改这些文件，只留位置。

## 13. 未决风险

1. **本人未目视。** 所有视觉判断待验收者用真实渲染截图核对（§14）。
2. **像素渲染口径。** 战场 Phaser 没开 `pixelArt` / `roundPixels`，角色缩放 0.8 又不是整数，LPC 帧本身可能已经在发虚。环境像素图接入前要统一口径；改 Phaser 配置在 app 层，需另行授权。
3. **地面明度是观感级改动。** 从近黑（约 10%）提到 18%，需要 A/B。
4. **深色角色辨识度没有实测。** 手头只有 claude-code 的帧。
5. **瓦片与格网的风格冲突**要目视裁决。
6. **渐晕下沉**没验证对云层和单位的影响。
7. **扩 `MapBuilding` 字段**触及 `task-building.ts` 契约；不接受就回落为现状（等裁决 = 施工，取消 = 故障）。
8. **LOD 依赖场景喂 zoom**；喂不到时一直是细节档，首屏会出现 0.5 px 的线。
9. **多任务溢出与叠放**是布局问题，不在本单。
10. **编组任务级的 cancelled 相位没有表现**：`MapRegion` 只有 `cleared`（`task-building.ts:79`）。
11. **环境素材只核了页面级**，包内逐图明细未核。
12. **上游 `old-version` 分支若被删**，角色素材链会断（`docs/LPC-ASSETS.md` §7）。
13. **测试耦合**：全景档的 success / danger `fillRect`、取消态的中性 `lineBetween` 与既有断言的耦合点见 §5.6、§11。
14. **性能数字是预算**，未实测。
15. **窄屏**：现有证据里窄屏画布几乎不可见，小屏可读性无法确认。
16. **单位自身状态在首屏不可读**：有形象时占位圆缩成半径 5 的脚点（`unit-layer.ts:209`），zoom 0.316 下直径 3.2 px。不在本单范围，记一笔。

## 14. 验收清单（交给有眼睛的人）

每条给一个明确的通过条件，配合截图留档。

1. 全景（约 zoom 0.3）截图：1 秒内能数出红、紫、琥珀芯片各有几个；完工楼明显退后。
2. zoom 0.6 / 1.0 / 1.6 各一张：六态互相可分；1.0 起徽标图标可辨。
3. 同一张截图转灰度：状态仍能靠形状分开。
4. 色觉模拟（红绿色弱）：施工与完工不混淆。
5. 把 claude-code 与 kimi 角色放在地块旁边：角色始终比环境更亮或更饱和，轮廓立得住。
6. 开关 reduced-motion 各一张：关时无常驻运动，终态一致。
7. 窄屏 640×900 一张。
8. 35 区域 × 12 任务的压力场景一张，附环境层每帧耗时。
9. 32 字区域标题一张：名牌截断正常，不压建筑。
10. 地图边缘放一栋失败建筑：红叉对比度不受渐晕影响。

## 附录 A · 测量核心

```js
// pngjs 解码后逐像素统计（frame.cjs / measure.cjs 的核心）
const { PNG } = require('<worktree>/node_modules/pngjs');
const png = PNG.sync.read(require('fs').readFileSync(path));
const px = (x, y) => { const i = (y * png.width + x) * 4; return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]]; };
// 单帧包围盒：帧列 c、行 r，帧边长 64
let minx = 64, miny = 64, maxx = -1, maxy = -1;
for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
  if (px(c * 64 + x, r * 64 + y)[3] === 255) { /* 更新 min/max */ }
}
// 列和交叉验证：每列对 4 个朝向帧求 alpha >= 128 的像素数之和
// 期望 4357/4284/4301/4356/4470/4495/4485/4326/4338
```
