# 像素宪法（Pixel Constitution）—— 战场像素渲染的成文法

> **状态**：v3.1（2026-12-19，task_1797628041597_1「LPC 环境③」条款十补落地锚点；
> v3 于 2026-12-17 由 task_1797470972526_41 按 owner 2026-12-15 拍板口径收敛画风五纪律，
> 增条款十四「已作废与只记方向」；v2 于 2026-12-16 由 task_1797423991219_21 增「画风五纪律」条款九~十三；
> v1 于 2026-12-14 由 task_1797262065908_56 落仓）
> **性质**：规范文档 —— 条款的机器可执行形态在 core 常量模块；world 侧门面在
> [src/world/pixel-constitution.ts](../src/world/pixel-constitution.ts)
> **配套文档**：[PIXEL-PALETTE.md](PIXEL-PALETTE.md)（主盘 32 色色表 · 场景子盘 · 借鉴清单与许可核验）
> —— 本文说「纪律」，那篇说「色值与出处」，互为对方的事实源。
> **入库前过检清单**：[design/task-214/gba-style-checklist.md](design/task-214/gba-style-checklist.md)
> **开源调研清单**：[design/task-214/oss-research.md](design/task-214/oss-research.md)
> **权威口径**：[reports/design/task-214/concepts/SYNTHESIS.md](../reports/design/task-214/concepts/SYNTHESIS.md) §4
> 「表现层基建」第 0 步（:38 像素宪法条、:56 第 0 步清单）；昼夜口径 D7
> 「昼夜随系统 token 切换」（SYNTHESIS.md:71，owner 2026-12-07 拍板，取代早期「固定夜」提案）。
> **术语**：按 [docs/UBIQUITOUS-LANGUAGE.md](UBIQUITOUS-LANGUAGE.md)；行号对齐分支
> `stratix/task_1797262065908_56`（HEAD `6d132243`）。表文与实现不一致时以代码为准。

---

## 0. 病因：三种像素网格并存

「特效不细腻」与「换帧撕裂」的共同根因是**三层像素网格各走各的**（SYNTHESIS.md:38）：

1. **源网格** —— 素材是 64px 一格的 LPC 像素格（`sourceCellSize: 64`，
   src/core/theme/pixel-constitution.ts:83）；
2. **渲染器网格** —— 画布曾按设备像素比缩放 + 线性插值放大素材（糊）；
3. **精灵网格** —— 单位精灵再乘一个非整数比（如 0.8），换一帧就跳。

宪法的任务：把三层收成一条 —— **1 世界像素 = 1 源像素**，运行期只允许**整数比**缩放。

---

## 条款一：1 世界像素 = 1 源像素

战场坐标系里 1 个世界像素对应素材的 1 个源像素（LPC 一格 64px 即 64 世界像素）。
世界像素网格 = 源素材网格，不允许出现「源格 64px、世界格 51.2px」这类错位。

- 常量锚点：`PIXEL_CONSTITUTION.sourceCellSize`
  （src/core/theme/pixel-constitution.ts:75-84，:83 为 sourceCellSize 行）。
- 烘焙语境锚点：素材按目标尺寸原生烘焙、层产物带烘焙缓存键
  （src/world/appearance/building-composer.ts:1-24 头部注释「烘焙缓存键」段、
  src/world/appearance/bake-cache-key.ts）。

## 条款二：采样 —— pixelArt + roundPixels

渲染器必须开纹理最近邻（`pixelArt: true`，像素素材不被线性插值糊掉）与
显示位置取整（`roundPixels: true`，对象不落在半像素上 ⇒ 换帧不抖）。

- 取值唯一事实源：`PIXEL_CONSTITUTION.pixelArt` / `.roundPixels`
  （src/core/theme/pixel-constitution.ts:79、:81）。
- 接线锚点（两处消费同一份取值，不许各写一个 true）：
  - 战场入口：src/app/main/main-entry.ts:2278-2279；
  - 形象预览：src/app/services/appearance-preview-game.ts:141-142。

## 条款三：素材按目标尺寸原生烘焙

尺寸变换在**烘焙期**完成（合成器出绘制指令、烘焙成层产物），**运行期不再变换**。
换态只改可见层集合，没变的层原样复用缓存（增量更新路径）。

- 锚点：src/world/appearance/building-composer.ts:16-24（「六态 = 哪几层可见，
  不画六张整图」与烘焙缓存键说明）、src/world/appearance/building-bake-cache-key.ts。

## 条款四：运行期只允许整数比缩放

资产在世界里的缩放倍率只认**整数比白名单**五档：`1:3 / 1:2 / 1:1 / 2:1 / 3:1`
（整数比 = 比例两端都是整数 ⇒ 采样是整块取整，不出半像素）。
非整数比（如 0.8 = 4:5）**拒绝**，降级到**最近的**整数比（不是一律向下取 ——
向下取会把单位缩得过小），降级结果带 `ok=false` + 理由，调用方打进控制台，不静默。

- 白名单：`PIXEL_SCALE_TABLE` / `PIXEL_SCALE_ALLOWED`
  （src/core/theme/pixel-constitution.ts:47-59）。
- 校验与降级：`validatePixelScale` / `resolvePixelScale` / `isAllowedPixelScale`
  （src/core/theme/pixel-constitution.ts:117、:131、:168）。
- 措辞纪律：是「整数**比**」不是「整数」—— 1:2（倍率 0.5）也是整数比
  （src/core/theme/pixel-constitution.ts:31-33 禁止事项第 2 条）。

## 条款五：网格收敛规则

三种网格并存收敛为一套网格规范：**以源网格（条款一）为唯一基准**。

- 渲染器网格：采样开关收编进条款二的两个布尔，战场与预览共用同一份（条款二锚点）；
- 精灵网格：资产缩放一律过条款四的白名单校验，非法值走降级；
- 演出类缩放不属「资产缩放」（见条款六豁免），但**不得**借豁免之名常态化。

## 条款六：已知豁免（如实记账，不假装没有）

1. **表演缩放**（rig 的 squash-stretch / hover 放大）：作用在整具骨架（含矢量形体）上，
   量级 ≤ 5%，是演出不是摆位；它会让像素精灵短暂非整数缩放 —— 这是**已知违例**，
   不是本宪法认可的常态。
   锚点：src/core/theme/pixel-constitution.ts:22-24（表演缩放豁免记账）；
   表演度量锚点：`UNIT_ANIMATION_METRICS`（src/core/theme/visual-spec.ts:525 起）。
2. **相机取景放大**：相机放大的是整个世界，不改变「素材像素 ↔ 世界坐标」对应关系；
   但它让采样倍率非整数 —— 像素模式下靠最近邻 + roundPixels 保持稳定
   （静止时恒定映射 ⇒ 不闪；只在缩放动画过程中有采样抖动）。
   锚点：src/core/theme/pixel-constitution.ts:25-27；缩放区间
   `CAMERA_METRICS.zoomMin/zoomMax`（src/core/theme/visual-spec.ts:732、:734，0.6–1.6）。

## 条款七：窗光语义色表（昼/夜两套，随 DAY_NIGHT_TOKENS 切换）

窗 = 角色任务，窗光 = 任务状态（SYNTHESIS §1 建筑合成器语境；
src/world/appearance/building-composer.ts:65-69 的 `windowLights` / `litWindows` /
`ownLight` 三字段即此语义的输入面）。

**D7 权威口径：昼夜随系统 token 切换**（SYNTHESIS.md:71；owner 2026-12-07 拍板，
取代早期「固定夜」提案 —— 编组 brief 里「D7 固定为夜」的括注按权威口径作废）。
昼/夜两套都要写、都要能切换，不得只落一套。

### 未点亮窗（玻璃底色，随昼夜 token）

| 模式 | 色值 | 语义 | 锚点 |
|---|---|---|---|
| 昼 `day` | `#a9c0de` | 映天光的浅色玻璃（不点亮） | src/core/theme/visual-spec.ts:117-125（DAY_NIGHT_TOKENS.day.windowLight，:124 行） |
| 夜 `night` | `#0e1226` | 未点亮的暗窗 | src/core/theme/visual-spec.ts:117-133（DAY_NIGHT_TOKENS.night.windowLight，:132 行） |

### 点亮窗（四态语义色，昼/夜同一套）

| 态 | 色值 | 语义 | 锚点 |
|---|---|---|---|
| `progress` | `#f0a020`（琥珀） | 推进 / 施工 / 待批 | src/core/theme/visual-spec.ts:151-156（WINDOW_LIGHT_COLORS）；色值源 :47-55（VISUAL_PALETTE.progress） |
| `success` | `#2ecc71`（翠绿） | 完成 | 同上（WINDOW_LIGHT_COLORS.success ← VISUAL_PALETTE.success） |
| `danger` | `#ff5470`（绯红） | 失败 | 同上（WINDOW_LIGHT_COLORS.danger ← VISUAL_PALETTE.danger） |
| `cancelled` | `#94a3b8`（灰） | 取消（不做了） | src/core/theme/visual-spec.ts:79（NEUTRAL_GRAY，唯一事实源） |

why 点亮窗四态复用同一批语义色、不另立色相：任务类型不占色相是 task-214 的硬约束
（src/core/theme/visual-spec.ts:148-149 注释）。`failed` 与 `cancelled` 是两种结局：
失败是「出了问题」（绯红），取消是「不做了」（灰），不许合并成一个布尔
（src/core/theme/visual-spec.ts:139-141 注释）。

### 昼夜切换的读口与过渡（world 侧）

- 模式判定：`resolveTimeMode`（偏好优先，auto 按本地整点 6:00–19:00 为昼）
  —— src/world/time-mode.ts:69；registry 键 `DAY_NIGHT_MODE_KEY` —— src/world/time-mode.ts:30；
  读口 `readTimeMode`（无组合根退回按本地时间）—— src/world/time-mode.ts:79。
- 边界与过渡度量：`DAY_NIGHT_METRICS`（入夜 19:00、过渡 900ms、12 档重绘、
  reduced-motion 直切）—— src/core/theme/visual-spec.ts:167-181。
- 插值：`interpolateTimeTokens`（走 core 的 `blendOver`，混色公式只此一份）
  —— src/world/time-mode.ts:122；world 数字色换算门面 `WORLD_TIME_TOKENS` /
  `toWorldTimeTokens` —— src/world/visual-spec.ts:83、:100。

## 条款八：调色板纪律 —— 色值真相只在 core 一处

七色语义调色板（`VISUAL_PALETTE`）与全部 token 的**唯一事实源**是
src/core/theme/visual-spec.ts:47-55；world 侧只许**引用 + 换算**（门面），
不许就地复制色值：

- world 门面（数字色换算）：`WORLD_PALETTE` / `WORLD_TIME_TOKENS` /
  `WORLD_WINDOW_LIGHT_COLORS` —— src/world/visual-spec.ts:57、:83、:91；
- world 取色入口收敛：src/world/theme.ts:58-83（门面再导出）；
- 反面教材（正面向例）：`DEFAULT_UNIT_COLOR` 从 core 的 `NEUTRAL_GRAY` 换算而来，
  注释明写「两处各写一份 '#94a3b8' 就是两份色值真相」—— src/world/theme.ts:16-23。

宪法常量模块 [src/world/pixel-constitution.ts](../src/world/pixel-constitution.ts)
受同一条纪律约束：全部色值 import 自 core，本模块只做规格编排（昼/夜窗光表、
整数比档引用），零色值字面量、零 phaser/hud import。

## 画风五纪律（条款九~十三）

> 这五条是**画风层**的纪律，管「画面长什么样」；条款一~八是**技术层**的纪律，管
> 「画面怎么被采样与缩放」。两条线的分工：技术层保证像素不糊、不错位；画风层保证
> 像素**长成同一种画风**。色值表与借鉴清单见 [PIXEL-PALETTE.md](PIXEL-PALETTE.md)。
>
> **口径来源**：owner 2026-12-15 拍板（§二十九及更正 + §三十一 + §三十二）——
> 机器可执行形态在 `PIXEL_DISCIPLINE_TABLE` / `PIXEL_STYLE_DISCIPLINES`
> （src/core/theme/pixel-constitution.ts）；条目编号 1~5 与本文条款九~十三一一对应。
> 素材入库前过检清单见 [design/task-214/gba-style-checklist.md](design/task-214/gba-style-checklist.md)。

### 条款九：调色盘纪律 —— 画面上只有主盘那 32 色

场景可以换（建筑 / 植被 / 地面各一张子盘），**颜色不许自己长出来**：
主盘恰 32 色，场景子盘 ⊆ 主盘。

- 主盘事实源：`GBA_MASTER_PALETTE` / `SCENE_SUB_PALETTES`
  —— src/core/theme/pixel-palette.ts（单一出口：src/core/theme/visual-spec.ts）；
- 色表、语义角色与色卡：docs/PIXEL-PALETTE.md；
- 与条款八的区别：条款八管「**源码里**色值只有一处」，条款九管「**画面里**颜色只有 32 种」；
  一条防漂移，一条防碎色。

### 条款十：图块化构成 —— 一切按 16px 格拼

场景元素按 16px 构图格拼装，细节下探到 8px；建筑占地按整数格排（2×2 / 3×3 / 4×4），
对齐靠网格，不靠手工像素微调。

- 规格常量：`TILE_SPEC`（baseTilePx / subTilePx / autotileSheetPx / buildingFootprintTiles /
  edgeMarginTiles）—— src/core/theme/pixel-palette.ts。
- **已有落地锚点**（task_1797628041597_1「LPC 环境③」）：地面 tile 生成器把 3×3 个 16px tile
  铺成一张 48px 地面（tile 内结构碎格 = 8px），接在**建筑合成器的配方体系**里
  —— src/world/appearance/scenery-generators.ts；
  机检见 src/world/appearance/__tests__/scenery-generators.test.ts。

### 条款十一：剪影优先 —— 角色 16~32px 轮廓可读

角色的辨识度由**轮廓**承担，不由细节堆砌承担：先定剪影，再补色与细节；
剪影认不出时，添多少像素都没用（细节只是噪声）。

**尺寸口径（owner 2026-12-15 拍板，纪律三）**：角色剪影的可读区间是 **16~32px** ——
低于 16px 轮廓糊成一团，高于 32px 应当靠格子缩放而不是继续堆细节。

- 规格常量：`PIXEL_SILHOUETTE_DISCIPLINE`（minPx / maxPx / readableAtQuarterScale）
  与判定函数 `isSilhouetteSizeCompliant` —— src/core/theme/pixel-constitution.ts；
- 既有口径（缩小到 1/4 仍能认出来）与新口径不冲突，一并保留；
- why 属画风层而非技术层：像素画在低分辨率下「细节」是最贵的东西 ——
  每一笔都要与既有两级明暗协调，剪影则一次定死全局。

### 条款十二：帧数纪律 —— 档位是定数，不是「看着办」

**档位（owner 2026-12-15 拍板，纪律四）**：**walk 4-6 帧 / idle 2-4 帧**；
**单个动作不超过 8 帧**，超了就是「一段动画塞了两件事」，拆开。

**现行选档**：待机 4 帧 @ 8fps（循环）、行走 6 帧 @ 12fps（循环）、施工 4 帧 @ 10fps（一次性）、
完工 6 帧 @ 12fps（一次性）—— 两者分属「档位」与「选档」，由守卫测试钉住选档落在档位内。

- 档位常量：`PIXEL_FRAME_DISCIPLINE`（walk / idle 区间 + maxFramesPerAction）
  与判定函数 `isFrameCountWithinDiscipline` —— src/core/theme/pixel-constitution.ts；
- 选档常量：`FRAME_SPEC` —— src/core/theme/pixel-palette.ts；
- why 一次性动作不许循环：循环播放会让人以为动作没做完（施工 / 完工都在等一个「结束」）。

### 条款十三：导入铁律 —— Nearest/Point 采样 + 关 Mipmap

条款二的 `pixelArt: true` 管的是**渲染器采样**；**代码逐像素画出来的纹理**（canvas / 纹理生成）
还必须在生成侧显式设最近邻过滤，否则缩放时照样被线性插值糊掉。

**Mipmap 也要关（owner 2026-12-15 拍板，纪律五）**：小尺寸像素图一旦生成 mipmap，
缩小采样时硬边缘被混成灰糊 —— 与「Nearest 采样」是同一件事故的两半，故合称「导入铁律」。

- 取值唯一事实源：`PIXEL_CONSTITUTION.pixelArt` / `.mipmap`，纪律形态 `PIXEL_IMPORT_DISCIPLINE`
  —— src/core/theme/pixel-constitution.ts；
- 既有接线锚点（代码路由纹理的最近邻设置）：src/world/objects/code-fx-layer.ts:279；
- 现状偏差：仓内渲染配置**尚未见显式 mipmap 关闭接线** —— 常量已立，接线与素材导入流程属另立单。

## 条款十四：已作废与只记方向（如实记账，不假装没有）

owner 2026-12-15 更正与补充决议（机器可执行形态：`PIXEL_CONSTITUTION_RESOLUTIONS`，
src/core/theme/pixel-constitution.ts）：

1. **240×160 分辨率锚定条：作废** —— web 画布分辨率**维持现状**，宪法不锚定分辨率。
   作废原因：桌面 Web/Electron 战场按窗口自适应，把 GBA 原生 240×160 写成宪法锚定，
   等于给一个并不存在的产品形态套分辨率枷锁，还会反过来污染「整数比缩放」的档位推导。
   旧宪法若曾有此锚定条，已删除；宪法常量里**不留任何分辨率字段**（守卫测试断言）。
2. **伪 3D sprite stacking：只记方向** —— 纳入「配方技法」方向（多层图块按配方叠出
   伪 3D 体量，与现有建筑合成器六层模型同构）；**本轮只记录方向，不做实现**
   （实现牵动建筑合成器与烘焙管线，属另立单）。

---

## 违宪示例（见到就是 bug）

1. **就地抄色值**：在 world / hud 里写 `'#f0a020'` 字面量当窗光色，
   而不是 import `WINDOW_LIGHT_COLORS.progress` —— 改一处另一处不变（条款八）。
2. **非整数比缩放**：给资产 `setScale(0.8)` 不过 `validatePixelScale`，
   画面回到半像素采样（条款四；0.8 的降级结果应是 1:1，src/core/theme/pixel-constitution.ts:131-166）。
3. **关像素采样**：任何 Phaser 配置里自写 `pixelArt: false` 或第二份
   `pixelArt/roundPixels` 取值 —— 取值只有 core 一处（条款二）。
4. **运行期再缩放**：烘焙产物在运行期按容器尺寸二次 scale 到非整数比，
   而不是按目标尺寸原生烘焙（条款三）。
5. **只落夜间一套窗光**：拿「D7 固定为夜」当口径只写 night token ——
   权威口径是昼夜随系统 token 切换，两套都写（条款七；SYNTHESIS.md:71）。
6. **把窗光 failed/cancelled 合并**：一个布尔表达两种结局，窗子分不出
   「停工」与「撤回」（条款七；src/core/theme/visual-spec.ts:139-141）。
7. **把「整数比」写成「整数」**：白名单里塞进 0.5 却注释成「允许整数缩放」，
   或反过来把 1:2 档当违宪拒掉（条款四措辞纪律；
   src/core/theme/pixel-constitution.ts:31 禁止事项第 2 条）。
8. **画面长出主盘之外的色**：在场景里现写一个色值当「这个材质专用色」，
   或让子盘出现主盘之外的色 —— 画面就不再是同一套画风（条款九；
   守卫：src/core/theme/__tests__/pixel-palette.test.ts 的「场景子盘 ⊆ 主盘」）。
9. **子盘手抄色值**：子盘只许列主盘色键，色值从主盘查表派生 —— 手抄一份就多一个真相源（条款九）。
10. **不用格子拼**：建筑占地按 12×10px 这类非整数格排、靠手调像素对齐 —— 画面一换分辨率就散架（条款十）。
11. **靠细节认角色**：剪影认不出、只能靠帽子/花纹区分 —— 缩小即糊成一团（条款十一）。
12. **动作帧数随手加**：一个动作做到 12 帧、或把「施工」循环播放 —— 骨骼对齐成本暴涨，
    且循环会让人以为没干完（条款十二）。
13. **代码纹理忘了最近邻**：canvas 逐像素画完后不设最近邻过滤就上屏 ——
    渲染器开关管不到它，缩放时照样被插值糊掉（条款十三）。
14. **开了 Mipmap**：给小尺寸像素图开了 mipmap —— 缩小采样时硬边缘被混成灰糊
    （条款十三导入铁律；`PIXEL_CONSTITUTION.mipmap` 恒为 false）。
15. **剪影超尺寸**：角色画到 33px 以上还靠加细节撑辨识度 —— 超出 16~32px 区间
    就该靠格子缩放（条款十一；`isSilhouetteSizeCompliant`）。
16. **帧数超档位**：walk 做到 7 帧、idle 做到 5 帧 —— 档位是 4-6 / 2-4，
    超档说明一段动画塞了两件事（条款十二；`isFrameCountWithinDiscipline`）。

---

## 变更记录

| 版本 | 日期 | 变更 |
|------|------|------|
| v3.1 | 2026-12-19 | 条款十补「已有落地锚点」一行：地面 tile 生成器（3×3 个 16px tile = 48px，碎格 8px）接在建筑合成器的配方体系里（task_1797628041597_1「LPC 环境③」） |
| v3 | 2026-12-17 | 按 owner 2026-12-15 拍板口径收敛画风五纪律（剪影 16~32px / walk 4-6 · idle 2-4 档位 /
       导入铁律加「关 Mipmap」）；增条款十四（240×160 锚定作废 · 伪 3D sprite stacking 只记方向）与违宪示例 14~16；
       互链入库前过检清单与开源调研清单（task_1797470972526_41） |
| v2 | 2026-12-16 | 增「画风五纪律」（条款九~十三：调色盘纪律 / 图块化构成 / 剪影优先 / 帧数纪律 / Nearest 过滤）+ 对应违宪示例 8~13；互链 PIXEL-PALETTE.md（task_1797423991219_21） |
| v1 | 2026-12-14 | 新建（task_1797262065908_56）：SYNTHESIS §4 第 0 步尾欠落仓 —— 八条条款 + 违宪示例 + 现状代码锚点；配套 world 侧常量门面 src/world/pixel-constitution.ts 与守卫测试 src/world/__tests__/pixel-constitution.test.ts |
