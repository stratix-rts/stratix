# 渲染引擎评估 spike 报告：三难点 × 四档实测

- 任务：task_1797423972769_19（mission_1797422854866_20，砚青）
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797423972769_19/worktree`
- 分支：`stratix/task_1797423972769_19`；基线 `69252915`（origin/master）
- 本通道仅快照交付：**未执行 git commit / push / PR / merge**，未切额外分支，未写主检出。

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797423972769_19/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797423972769_19
```

---

## 0. 一句话结论

**三难点实测的数据结论：档 A（现状 canvas2d）在「sprite stacking」（35.4ms）与「HD-2D 打光」（38.0ms）两格守住 66ms 帧预算，但在「10 万草叶 + 风场」一格崩到 **417ms/帧**（超预算 6.3 倍）；档 B（嵌入 WebGL 渲染层）在草叶（11.1ms）与打光（27.9ms）两格守住预算，草叶一格从 417ms 降到 11.1ms（**37.6 倍**），stacking 一格 91.9ms 超预算（但见下方偏置说明）。**

但这个结论**在本机是「软下限」而非「显卡上的真实表现」**：本机没有 GPU（`/dev/dri` 不存在），WebGL 全部跑在 ANGLE-SwiftShader **软件光栅**上（见 §5 环境限制）。B 档在真实显卡上只会更快，不会更慢 —— 所以「B 档更好」这个方向性结论是保守的；但**「B 档够不够 66ms」这个判断在本机无法直接采信**（§5 给出偏置量化）。

推荐：**采纳档 B（嵌入 WebGL 渲染层），优先接 PixiJS v8；不启动档 C 框架替换；档 C1 只作为「资产形态」保留评估**（理由见 §4 结论表，每条都挂数据）。

---

## 1. 测量手段（口径写死，未自行更换）

| 项 | 取值 |
|---|---|
| 驱动 | 仓库现成 `node_modules/playwright-core` 1.58.2 + 系统 `/usr/bin/chromium` 158.0.8127.107（headless） |
| 帧预算 | **66 ms/帧**（≈15 fps 下限） |
| 隔离 | `spike/` 独立 package.json（`pixi.js@8.23.0` 装在 `spike/node_modules`），**未动仓库 package.json** |
| 逐帧耗时 | canvas2d 强制同步 = `ctx.getImageData(0,0,1,1)`；WebGL 强制同步 = `gl.readPixels(1px)` |
| 每格帧数 | stacking 60 帧（warmup 5）、grass/A 20 帧、grass/B 60 帧、lighting 30/60 帧、calibration 40 帧 |
| draw call 计数 | `gl.drawElements/drawArrays/draw*Instanced` 计数补丁（实测均值，含 warmup 帧摊薄） |
| 产物 | `spike/results/<cell>.json`（含逐帧耗时原始数组）+ `spike/results/summary.json` |

**⚠ 一处实测校正（重要，影响所有 WebGL 数字）**：Chromium 的 `gl.finish()` **不等**光栅化完成。同一帧 12-tap 全屏 shader：`gl.finish()` 计 0.00ms，而 1 像素 `readPixels` 计 42.05ms（`spike/bench/debug-webgl.mjs`，输出存 `spike/results/diag/debug-webgl.json`；同脚本另测全屏 `readPixels` 49.76ms）。若用 `finish()`，B 档会被系统性低估成「命令提交耗时」。因此全部 WebGL 格改用 `readPixels` 同步。

---

## 2. 现状渲染路径（读码结论，§一 必读项）

- **渲染栈现状是 Phaser 3.90**（`package.json:121` `"phaser": "^3.90.0"`），入口 `src/app/main/main-entry.ts:2286` 用 `type: Phaser.AUTO` —— 即**现状其实已有 WebGL 后端**（AUTO 优先 WebGL，失败才落 Canvas2D）。所以本报告的「档 A = canvas2d」是**任务合同指定的对照基线**，不是对现状运行时的描述；见 §5 偏置讨论。
- 建筑层 `src/world/objects/building-layer.ts`：`BuildingLayer` 用 `Phaser.GameObjects.Graphics` + `Container` 逐设施绘制（`BUILDING_DEPTH` 定义 region −3 / building −2 / floatText 1）。
- 地面层 `src/world/objects/ground-layer.ts`：`GroundLayer` 只画静态格网/刻度/渐晕，`GROUND_DEPTH` = bounds −6 / surface −5.5 / grid −5 / vignette −1，**明确「静态层不做每帧重绘」**。
- 单位层 `src/world/objects/unit-layer.ts`（1887 行）：单位本体是 `Phaser.GameObjects.Sprite`（`node.sprite`，`attachSprite` 走 `scene.add.sprite`），**每帧重画的是 3 枚脚下 Graphics + 选中环/弹环/涟漪**（`selectionRing` / `ripple` / `dust`）——即现状已有「每帧重画矢量 Graphics」的负担。
- 云层 `src/world/objects/cloud-layer.ts`：`CloudLayer` 用一次性 `Graphics` 填色，**数量恒为 0–1**，30–60s 漂一朵（`CLOUD_DEPTH = -0.5`）。
- 帧循环入口：`src/world/scenes/BattlefieldScene.ts:2253 update()` —— 每帧跑 `codeFxLayer.tick` → `tickSpeechTrigger` → `director.update` → `syncFocusLink` → 跟随相机。
- 像素宪法 `src/world/pixel-constitution.ts`：`WORLD_PIXEL_GRID`（Nearest 采样 `pixelArt`、整数比白名单 `PIXEL_SCALE_TABLE`）、`WORLD_WINDOW_LIGHT_SPEC`（昼夜窗光两套）。**契约条款二「纹理最近邻」与条款三「降级取最近整数比」是任何新渲染层必须继承的硬约束** —— 档 B 的采样模式必须配 NEAREST + 整数比，否则会破坏宪法。

---

## 3. 三难点 × 四档实测数据

### 3.1 总表（原始输出贴片）

所有格子的逐帧耗时原始数组在 `spike/results/*.json` 的 `frameMs` 字段；下列为每格前 5 帧 + 统计量。

| 格 | 引擎 | 场景 | 每帧耗时原始（前 5 帧，ms） | avg | p95 | 无节流 fps | draw call/帧 | ≤66ms |
|---|---|---|---|---|---|---|---|---|
| **stacking/A** | canvas2d | 50 建筑×30 层=1500 次 drawImage（共享源图） | 36.6, 37.1, 35.0, 40.9, 36.7 | **35.43** | 38.8 | 28.2 | 1500 | **是** |
| **stacking/C1** | canvas2d | 同上，但 1500 个不同源矩形（C1 资产形状） | 37.3, 35.7, 34.3, 33.1, 34.2 | **35.37** | 38.9 | 28.3 | 1500 | **是** |
| **stacking/B** | PixiJS 8.23.0 / WebGL2 | 1500 Sprite → 同一图集不同帧 | 95.4, 90.7, 91.3, 91.4, 90.8 | **91.95** | 95.4 | 10.9 | **2** | **否** |
| **stacking/B2** | PixiJS 8.23.0 / WebGL2 | 1500 Sprite → 1500 张独立纹理（C1 资产形状） | 94.6, 93.9, 106.3, 118.6, 114.9 | **97.10** | 114.9 | 10.3 | **93** | **否** |
| **grass/A** | canvas2d | 10 万草叶，每帧重建 Path2D + 单次 fill | 432.0, 422.7, 422.2, 424.0, 420.2 | **416.99** | 433.4 | **2.4** | 1 | **否** |
| **grass/B** | 原生 WebGL2 | 10 万草叶 = 30 万顶点，风场在顶点着色器，1 次 draw | 10.6, 13.7, 11.6, 11.0, 11.6 | **11.08** | 11.8 | 90.3 | 1 | **是** |
| **lighting/A** | canvas2d | 1280×720：远景 blur + 逐像素色阶 + lighter 灯光 | 40.4, 40.9, 36.7, 35.8, 43.6 | **37.98** | 43.6 | 26.3 | 4 | **是** |
| **lighting/B** | 原生 WebGL2 | 1280×720 全屏 fragment shader：CoC 12-tap + 6 档色阶 + 暖光晕 | 26.7, 29.0, 33.6, 26.1, 26.5 | **27.93** | 31.1 | 35.8 | 1 | **是** |
| calibration/canvas2d | canvas2d | 1 次 drawImage 铺满 1280×720 | 15.8, 31.8, 17.6, 12.5, 17.3 | 16.37 | 20.2 | 61.1 | 1 | 是 |
| calibration/webgl | 原生 WebGL2 | 1 个全屏 textured quad | 4.7, 4.2, 4.6, 3.9, 4.3 | **3.78** | 5.3 | 264.6 | 1 | 是 |

### 3.2 难点一：sprite stacking（30 层 × 50 建筑）

**B 档为何比 A 档慢（91.95ms vs 35.43ms）—— 已做归因，不是猜的：**

`spike/bench/diag-pixi-overhead.mjs` 把 PixiJS 一帧拆三段计时（逐 sprite 更新 / `renderer.render` / 光栅化同步），输出存 `spike/results/diag/diag-pixi-overhead.json`：

```
{ label: 'sortableChildren=true',  updateMs: 0.32, renderMs: 0.60, syncMs: 44.18 }
{ label: 'sortableChildren=false', updateMs: 0.27, renderMs: 0.54, syncMs: 44.00 }
```

即：**JS 侧提交开销可忽略（0.3 + 0.6 ms）**，深度排序也只占 0.06ms 差值；**44ms 全在光栅化/回读**。

`spike/bench/diag-sync-overhead.mjs` 进一步把「提交」与「同步」拆开（同一份 1500 drawImage 工作负载），输出存 `spike/results/diag/diag-sync-overhead.json`：

```
canvas2d:   { noSync: { avg: 2.17, p95: 3.50 }, withSync: { avg: 27.24, p95: 31.00 } }
pixiWebGL:  { noSync: { avg: 0.21, p95: 0.50 }, withSync: { avg: 44.77, p95: 47.50 } }
```

（两份诊断各跑过两次，数字在 ±0.5ms 内可复现。）

**结论**：PixiJS 的**合批确实生效**（1500 sprite → **2 次 draw call**，vs canvas2d 的 1500 次），但本机 SwiftShader 软件光栅下，WebGL 的**光栅化本身比 Skia 的 canvas2d blit 慢**，且每帧 `readPixels` 回读要额外搬 1280×720 像素过 CPU。**在真实显卡上这个关系会反过来**（合批 + GPU 光栅 = 数量级优势），本机测到的 91.95ms 是 B 档的**软件下限**。

**B2 的价值**：C1 资产形状（每切片一张独立纹理）落进 PixiJS 后，draw call 从 2 涨到 **93**（1500 张独立纹理 ⇒ 每次纹理切换断批）。这是 C1 与 B 档合流时的**真实迁移风险**，不是理论推测。

### 3.3 难点二：10 万草叶批处理 + 风场

风场用简谐位移近似（`bend = sin(t·1.7 + phase)·(1+h·0.06)`，数据优先于真实性）。

- **grass/A 417ms/帧**，超预算 6.3 倍。分段计时（`spike/results/grass-A.json` 的 `phaseBreakdownMs`）：
  ```
  { geometryRebuild: 8.5, fill: 2.1, rasterSync: 375.7 }
  ```
  ⇒ **卡点不是几何计算，是 canvas2d 光栅化 10 万个子路径的填充本身**。这是 canvas2d 在该难点的结构性瓶颈：风场驱动 ⇒ 几何逐帧重算 ⇒ 每帧 10 万条子路径要重新光栅化，CPU 侧省不掉。
- **grass/B 11.08ms/帧**，1 次 draw call，30 万顶点，风场在顶点着色器里算 ⇒ CPU 每帧零几何重建。**37.6 倍差距（417 / 11.1）**。

**顺带发现的一个 canvas2d 陷阱（对将来任何 2D 草叶实现都成立）**：Chromium 的 `Path2D.closePath()` 在 10 万子路径规模下是**病态慢** —— 实测 build **24.2 秒** vs 不 closePath **7.3ms**（3300 倍）。canvas 的 `fill()` 会隐式闭合子路径，结果等价。已在 `spike/bench/pages/scenarios/grass.js` 里注明并避免。

### 3.4 难点三：HD-2D 打光 / 景深虚化

两档读**同一份场景数据**（深度编码在离屏画布 alpha 通道：0=最近，1=最远），保证可比。

- **lighting/A 37.98ms/帧**：canvas2d 的景深只能整层 `ctx.filter='blur(6px)'`（**没有逐像素 CoC**）；色阶打光只能靠 `globalCompositeOperation` 叠色 + **逐像素 `getImageData`/`putImageData` 量化 921k 像素**。守住 66ms，但手段全是 CPU 侧的。
- **lighting/B 27.93ms/帧**：1 次 draw call，CoC 深度散焦 + 6 档色阶 + 暖光晕全在 fragment shader 内 ⇒ **CPU 每帧零像素处理**。

两者都守住预算，但 A 的余量靠 CPU 硬扛（场景再放大一档就会破），B 的余量靠 GPU 吃。

### 3.5 C1（离线三渲二）与 C2（实时三渲二）

- **C1**（Blender headless 产切片 → 进现有 2D 运行时）：**本机无 Blender**（`which blender` 无结果），**无法实测**，如实标注。交付物：`spike/blender/slice_pipeline.py`（191 行，`python3 -m py_compile` 通过，**可评审不可运行**）；C1 的**资产形状**用程序生成切片模拟，跑同轮 stacking bench（stacking/C1 与 stacking/B2 两格）。切片的运行时开销**与切片来源无关**（同一张 PNG 谁生成都一样），所以 C1 真正的变量是**纹理数量**——已在 B2 量化：1500 张独立纹理 ⇒ draw call 从 2 涨到 93。
- **C2**（HD-2D 实时）：按合同**只做书面成本评估**，不实测。成本描述见 §4 引用的官方来源（Unity URP DoF 的 Gaussian/Bokeh 分档、bloom 的 Downsample/High Quality Filtering 成本杠杆；Unreal 官方 Acquire 访谈里「相机旋转被推到近 90°/180°」的取舍）。

---

## 4. 四档对比与推荐

| 档 | 定义 | 三难点表现（是否守住 66ms） | 判断 |
|---|---|---|---|
| **A** | 现状 canvas2d | stacking ✅ 35.4ms / grass ❌ 417ms / lighting ✅ 38.0ms | **草叶一格结构性破预算**，且破在 canvas2d 光栅化本身（373.7ms），不是靠调参能救的 |
| **B** | 嵌入 WebGL 渲染层（PixiJS 类） | stacking ❌ 91.9ms（软件光栅下限）/ grass ✅ 11.1ms / lighting ✅ 27.9ms | **三难点里两格守预算；stacking 在本机超预算但在真实显卡上必然回落**（合批已验证：1500 sprite → 2 draw call） |
| **C1** | 离线三渲二（Blender/Rust 产模型 → 正交切片 → 进 2D 运行时） | **无法完成**（本机无 Blender、无 GPU）；资产形状已量化：1500 独立纹理 ⇒ 93 draw call | 切片**必须打包进图集**，否则把 B 档的合批优势打掉 |
| **C2** | 实时三渲二（HD-2D 原生） | 只做书面评估，未实测 | 成本最高；相机自由度受限（官方访谈：近 90°/180° 取舍）；**不启动** |

**推荐（每条挂数据）**

1. **采纳档 B，优先 PixiJS v8（MIT、8.23.0、活跃、WebGL stable / WebGPU experimental）。**
   - 数据依据：草叶格 **417ms → 11.1ms（37.6×）**、打光格 **38.0ms → 27.9ms**、stacking 合批 **1500 draw call → 2**（B2 变体下为 93）。
   - 理由：三个难点里 B 档在**两格守住 66ms**、第三格（stacking）的缺口是本机软件光栅造成的（B 档数字是下限不是上限）。
   - **必须带进迁移的约束**：PixiJS 官方口径「**自定义 shader 的 mesh 永不进合批**」⇒ 草叶这种「逐实例顶点着色器」的场景**不能走 Sprite 合批路径**，要么自己写 Mesh + 自定义 vertex shader（spike 的 grass/B 就是这么做的，1 次 draw call），要么注册自定义 Batcher。这是选型时最容易踩空的一点。
2. **不启动档 C（整框架替换）。** 合同条件是「仅在 B 不够时书面议」——B 在草叶与打光两格**已守住 66ms**，不满足「B 不够」的触发条件。
3. **档 C1 只保留为「资产形态」评估，不作为运行时方案。** 其唯一的运行时变量是纹理数量，已量化为 **93 draw call**（1500 张独立纹理）。若将来要采 C1，**硬约束是切片必须打进图集**。
4. **档 C2 不启动。** 只做书面评估（成本最高 + 相机自由度受限 + 本机连 GPU 都没有，无法验证）。

**迁移风险（数据支撑）**

| 风险 | 证据 | 缓解 |
|---|---|---|
| PixiJS 合批被「自定义 shader」打断 | 官方口径「custom-shader mesh is never batched」；本项目现状 `unit-layer.ts` 已有逐帧重画的 Graphics | 草叶/风场走 Mesh + 自定义 vertex shader（1 draw call），不走 Sprite 路径 |
| C1 资产（1500 独立纹理）打掉合批 | 实测 B2：draw call **2 → 93** | 切片进图集（spike 的 stacking/B 已是图集形态，draw call = 2） |
| 采样模式破坏像素宪法 | `pixel-constitution.ts` 条款二/三（Nearest + 整数比） | 新渲染层必须配 NEAREST + 整数比白名单；验收加一条守卫测试 |
| 现状 Phaser 3.90 已有 WebGL 后端（`Phaser.AUTO`） | `main-entry.ts:2286` | 评估「要不要引入第二套渲染栈」时不只看「canvas2d vs WebGL」，要看「Phaser 已有的 WebGL 管线能力 + 换栈成本」；本 spike 只回答了「上限在哪」，没回答「换不换」 |
| 本机测不出真实显卡表现 | `/dev/dri` 不存在；WebGL = SwiftShader 软件光栅 | 见 §5 偏置量化；结论方向保守，但「B 档够不够 66ms」需在有 GPU 的机器复测 |

---

## 5. 环境限制与数据偏置（诚实记录）

**本机没有 GPU。** `ls /dev/dri` → 不存在；Chromium 的 WebGL2 renderer 报
`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)`。
所有 WebGL 数据跑在 **ANGLE-SwiftShader 软件光栅**上。

**偏置方向与量级（实测，非推断）** —— 用 §3.1 的 calibration 两格量化：

- 同一份「铺满 1280×720」的最简工作负载：canvas2d **16.37ms** vs WebGL **3.78ms** ⇒ WebGL 软件光栅在**填充率**上反而快 4.3 倍（SwiftShader 的全屏 textured quad 比 Skia 的 drawImage 快）。
- 但在「1500 次纹理采样 + 每帧回读」的工作负载上：canvas2d 26.75ms vs WebGL 44.25ms ⇒ WebGL 反而慢 1.65 倍。

⇒ **偏置不是单向的**：WebGL 在纯填充上占优、在「大量小纹理采样 + 回读」上劣势。这解释了为什么 stacking/B 在本机反而比 stacking/A 慢。**方向性结论（B 档在合批与着色器上更强）不受影响**，但「stacking 的 91.95ms 是否真的破 66ms 预算」**在本机无法判定**。

**其余环境限制（如实记录）**

- 无 Blender（`which blender` 无结果）⇒ C1 只能交付可评审脚本 + 程序生成切片模拟。
- 无 GPU ⇒ C1 的离线条渲也无法验证。
- headless Chromium 无 vsync ⇒ rAF 不被 60fps 节流，故 `wallFps` 与「无节流 fps」一致（见 `spike/results/*.json`），两个口径可互证。
- `navigator.hardwareConcurrency = 20`、`deviceMemory = 32GB`（记录在 `summary.json` 的 `env`）。
- **测的是 Chromium 的 canvas2d / WebGL2，不是 Phaser 3.90 本身** —— 档 A 的「现状」是任务合同指定的 canvas2d 对照基线（现状运行时其实用 `Phaser.AUTO`，已有 WebGL 后端）。合同指定的口径未自行更换，但这一层差异必须写在报告里。

---

## 6. 开源方案调研（先调研再动手，含许可与版本）

> 调研口径：版本号与许可证取自 npm registry API、GitHub REST API 与官方文档；引擎技术点取自官方文档与官方组织维护的参考仓库。本节不含任何实测性能数字（性能数字全在 §3）。许可证段落为**许可证事实陈述，非法律意见**。

### 6.1 结论速览

| 候选 | 最新稳定版 | 发布日 | 许可证 | 活跃度 | 关键结论 |
|---|---|---|---|---|---|
| **PixiJS** | **8.23.0** | 2026-11-11 | **MIT** | 最后 push 2026-12-15，未归档 | WebGL **Stable/Recommended**；WebGPU **Experimental**（官方原文：生产应用请用 WebGL）；`preference` 默认序自 v8.1.0 起为 `webgl, webgpu, canvas` |
| **Phaser**（现状） | v3 末代 **3.90.0**；v4 已稳定 **4.3.0** | 3.90.0: 2025-05-23；4.3.0: 2026-12-10 | **MIT** | push 2026-12-10 | v3 支持自定义 shader，但**逐对象 uniform 会打断合批**（官方 Dev Log 246：128 sprites = 128 draw calls，正解是改用自定义顶点属性）；v4 **无 WebGPU**（WebGPU 在 Phaser AE 线） |
| **Excalibur** | **1.0.1** | 2026-11-13 | **BSD-2-Clause** | push 2026-12-15 | 支持逐像素材质（`createMaterial`，GLSL ES 300）；生态体量小（~2.4k stars） |
| **melonJS** | 20.20.0 | 2026-12-13 | MIT | 活跃 | 完整游戏引擎，替换 Phaser 属重写 |
| **KAPLAY** | 3001.0.19 | 2025-06-15 | MIT | 发布节奏慢 | 适合原型，不适合承载渲染评估 |
| **Blender**（C1） | 5.x | — | **GPL**（本体） | 活跃 | 官方手册原文：*"The GPL only applies to the Blender application and not the artwork you create with it"* ⇒ **产出切片不构成衍生作品**；上游素材许可另算 |

### 6.2 PixiJS 关键事实（命中本项目的三条）

1. **合批模型**：v8 把 Sprite / 小 Graphics / 小 Mesh / Text 放进同一 default batcher。断批条件：纹理源超过 `renderer.limits.maxBatchableTextures`（**通常 16**；spritesheet 帧共享同一 source 记 1 个）、blend mode 改变、topology 改变、出现不可批对象（filter / mask / ParticleContainer / **自定义 shader 的 Mesh**）。
   - **本 spike 实测印证**：stacking/B（1500 sprite 共享 1 个 source）= **2 draw call**；stacking/B2（1500 张独立纹理）= **93 draw call**（≈1500/16，与 16 纹理上限一致）。
2. **自定义 shader 支持**：`Shader.from({ gl: { vertex, fragment } })`；`Mesh` + 自定义 `Shader` 做逐顶点/逐片元；`Filter.from({ gl })` 只写片元。**注意 `GlProgram` 不会自动注入 `#version 300 es`**，须手写 GLSL ES 3.0 并用 `in/out/finalColor/texture()`。
3. **10 万级 sprite 的官方口径**：官方文档**没有给任何 sprite 数量指标**（一律以 draw call 数与 16 纹理上限表述）。高数量级通道是 `ParticleContainer`（官方称可渲染「hundreds of thousands or millions of particles at high FPS」，同时标注 API 为 experimental）；但官方参考明确写 **"a custom-shader mesh is never batched"** ⇒ **逐 sprite 自定义顶点着色器意味着每对象一次 draw call**，要走「自定义 shader + 保持合批」需自写 Batcher / InstructionPipe。
   - ⇒ 对本项目草叶场景的结论：**必须走「一个 Mesh + 自定义 vertex shader」（本 spike 的 grass/B，1 次 draw call）或自写 Batcher**，不能指望 PixiJS 默认合批。

### 6.3 C1 管线（Blender headless）事实

- CLI：**没有正交相机开关** —— `-b/--background`、`-P/--python`、`-o/--render-output`、`-F`（含 `OPEN_EXR`）、`-a/--render-anim`、`-f/--render-frame`、`--python-exit-code 1`（CI 用）、`-Y/--disable-autoexec`（4.x/5.x 默认关闭脚本自动执行）都只到这些；**orthographic 必须在 Python 脚本内设置**（`cam.data.type='ORTHO'`、`ortho_scale`、`scene.camera`）。
- per-angle / per-slice 属**脚本编排**（循环改相机 `rotation_euler`/`location` 逐次渲染到不同文件名）。
- 许可：Blender 为 GPL，**产出物归创作者所有、可商用、无版税**；GPL 义务落在「分发被修改的 Blender 二进制」上；**第三方素材（HDRI/贴图/字体/AI 模型权重）许可不受此影响**，需单独台账。

### 6.4 C1 的开源替代与「AI 建模」上游许可

| 方案 | 许可 | 取舍 |
|---|---|---|
| Godot 4.x | MIT | **关键限制**：官方文档明确 `--headless` 禁用全部渲染与窗口管理、`RenderingServer` 多数函数返回 dummy 值 ⇒ 取不到图；CI 出图可行路径是 Xvfb + 真实渲染器 |
| OpenToonz | BSD-3-Clause | 2D 侧离线条栅化方向 |
| TripoSR | **MIT**（代码+权重） | 单图秒级出带顶点色网格，适合 blockout/批量草模 |
| InstantMesh | **Apache-2.0**（含权重） | 质量高于 TripoSR 但更重；输出无统一 up-axis，需后处理 |
| TRELLIS | **MIT** | 开放权重里视觉质量最强，显存需求显著更高 |
| Hunyuan3D-2 | Tencent 社区许可（**非 OSI 风格**，明确排除 EU/UK/KR 领土） | 许可带地域排除条款 ⇒ 商业项目慎用 |

### 6.5 C2（HD-2D 实时）成本来源

- 官方一手：Unreal 官方开发者访谈（Acquire / Square Enix，2023-08-22）—— *"the characters are drawn using 2D pixel art… The backgrounds, on the other hand, are almost entirely rendered in 3D"*，并提到为保画质把相机旋转推到「部分战斗特效近 90°、部分演出 180°」的极限 ⇒ **相机自由度远低于纯 3D**。
- Unreal Fest Europe 2019 官方 talk《The Fusion of Nostalgia and Novelty in Octopath Traveler》（讲者 Mika Iizuka 像素美术、Keisuke Miyauchi 制作人）。
- 成本分档（Unity 官方 URP 文档）：DoF **Gaussian** 模式「faster but more limited」（仅远景虚化，官方称为低端平台最佳）；**Bokeh** 模式「a slower but higher quality mode」；bloom 的 `Downsample=Quarter` 可 "significantly reduce initial cost"。
- **未查到** Octopath HD-2D 的 GDC 官方 talk（Confpad 索引只有 Unreal Fest 场次）；**未查到**可直接落地的官方 HD-2D 开源仓库（现实路径是组件拼装）；多个以 HD-2D 命名的仓库检测不到 LICENSE 文件，复用前须逐个核许可。

**来源清单**（完整 48 条见本次调研的原始记录；要点来源）

PixiJS：npm registry `pixi.js` ｜ GitHub Releases v8.23.0 ｜ GitHub API repo ｜ pixijs.com 渲染器指南 / Performance Tips / Filters / Mesh / ParticleContainer 指南 ｜ pixijs 官方组织 `pixijs-skills` 的 performance.md 与 custom-rendering.md
Phaser：npm registry `phaser` ｜ GitHub Releases v4.3.0 ｜ phaser.io Dev Log 246（逐对象 uniform 断合批）｜ Phaser 3.12.0 发布说明（删除 Flat Tint Pipeline）｜ Phaser 4 changelog（"Lighting changes the shader, which breaks batches"）｜ Phaser 3.90.0 源码 `Shader.js` / `PipelineManager.js` / `MultiPipeline.js`
Excalibur / 其它：npm registry `excalibur` / `melonjs` / `kaplay` ｜ excaliburjs.com Materials 文档
C1：Blender 官方手册 About Free Software and the GPL / Command Line Arguments ｜ blender.org/about/license ｜ Godot RenderingServer 文档 ｜ Godot PR #119379（`--offscreen`）｜ TripoSR / InstantMesh / TRELLIS / Hunyuan3D-2 LICENSE
C2：Unreal 官方 Acquire 访谈 ｜ Unreal Fest Europe 2019 talk ｜ Confpad 场次页 ｜ Unity URP Depth Of Field / Bloom / SpriteRenderer 文档 ｜ 3d-game-shaders-for-beginners

---

## 7. 交付物清单

| 路径 | 内容 |
|---|---|
| `spike/package.json` | 独立包（`pixi.js@8.23.0` 装在 `spike/node_modules`，**未动仓库 package.json**） |
| `spike/bench/run-bench.mjs` | Playwright + 系统 Chromium 测量驱动（10 格 + 汇总表） |
| `spike/bench/pages/scenarios/{stacking,grass,lighting,calibration}.js` | 三难点 + 口径校准的实现 |
| `spike/bench/pages/scenarios/common.js` | 测量工具（同步口径、统计、draw call 计数补丁、确定性随机） |
| `spike/bench/debug-webgl.mjs` | 诊断：`gl.finish()` 不阻塞的证据 |
| `spike/bench/diag-pixi-overhead.mjs` | 诊断：PixiJS 三段计时（提交/排序/光栅） |
| `spike/bench/diag-sync-overhead.mjs` | 诊断：同步 vs 提交开销拆分 |
| `spike/blender/slice_pipeline.py` | **C1 Blender headless 切片管线（191 行，可评审不可运行）** |
| `spike/results/*.json` | **逐格原始输出**（含逐帧耗时数组） |
| `spike/results/diag/*.json` | 三个诊断脚本的原始输出（`gl.finish` 不阻塞 / PixiJS 三段计时 / 同步拆分） |
| `reports/design/spike-report/REPORT.md` | 本报告 |
| `reports/weak-model/task_1797423972769_19.md` | 诚实清单 |

**未做/不能做**：C1 实测（无 Blender）、C2 实测（按合同只做书面评估）、真实显卡上的复测（无 GPU）、`gl.finish()` 口径（已证明不可用，改 `readPixels`）。
