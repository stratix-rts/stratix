# 渲染选型跨模型独立复核意见书（PixiJS v8 vs Phaser）

> 角色：观澜（claude-code 车道）· 任务：task_1797443083226_5 / mission_1797427296170_31
> 检索日期：2026-12-17（所有 URL 均为该日实际访问）

## 0. 开工基线与检索纪律

开工时在本任务工作区执行：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797443083226_5/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797443083226_5
```

纪律声明（按派单前半程要求执行）：

1. 本文件第 1~5 节（事实一~事实五）**在打开 `reports/design/spike-report/REPORT.md` 之前**写定，内容全部来自本车道独立检索的一手来源（官方文档页 + 上游仓库源码 + 官方博客/教程 + LICENSE 原文）。
2. 第 6 节（一致/分歧清单）与第 7 节（总结论）是在上述判断写定**之后**才打开原报告逐条对照产出的。
3. 检索方式：`curl` 拉取 GitHub API / `raw.githubusercontent.com` 原文（源码、许可证、官方示例），`WebFetch` 抓取官方文档与官方博客页面。未使用训练记忆作为结论依据；凡记忆与文档冲突处，以文档/源码为准并在正文标出。
4. 版本锚点：PixiJS 取 `v8.23.0` 标签（2026-12 时的 v8 最新版）；Phaser 取 npm `4.3.0`（发布 2026-12-10）与 `v3.90.0` 标签；Excalibur 取 `main` 分支。

---

## 1. 事实一：PixiJS v8 合批模型与「16 纹理」断批上限

### 一手来源

- **官方文档（Performance Tips，v8）** — https://pixijs.download/v8.23.0/docs/core-concepts-7.html
  - 原文：“**Sprites can be batched with up to 16 different textures (dependent on hardware)**”
  - 断批条件原文：“`sprite / sprite / graphic / graphic` produces 2 draw calls, while `sprite / graphic / sprite / graphic` produces 4” — “**each type change breaks the batch**”
  - 混合模式原文：“**Different blend modes break batches, just like mixing object types**”；示例 “`Screen / Screen / Normal / Normal` = 2 draw calls”
  - 优化建议原文：“Group similar object types together in the scene graph.” / “Use Spritesheets where possible to minimize total textures” / “Group objects with the same blend mode together”
- **官方源码 v8.23.0** — https://github.com/pixijs/pixijs/blob/v8.23.0/src/rendering/batcher/gl/utils/maxRecommendedTextures.ts
  ```ts
  maxTexturesPerBatchCache = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
  maxTexturesPerBatchCache = checkMaxIfStatementsInShader(maxTexturesPerBatchCache, gl);
  ```
  （注释自述已 deprecated，指向 `Renderer.limits.maxBatchableTextures`）
- **官方源码 v8.23.0** — `src/rendering/renderers/gl/GlLimitsSystem.ts`
  ```ts
  this.maxTextures = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
  this.maxBatchableTextures = checkMaxIfStatementsInShader(this.maxTextures, gl);
  ```
- **官方源码 v8.23.0** — `src/rendering/batcher/shared/Batcher.ts`：`maxTextures` 自 v8.8.0 起为必填选项（`defaultOptions.maxTextures = null` → 运行时自动探测）。

### 判断

- **合批模型口径成立**：PixiJS v8 的 sprite 合批以「同纹理集 + 同对象类型 + 同 blend mode」为单位；对象类型交替、blend mode 交替都会断批，与官方文档示例完全一致。
- **「16」需要修正为「硬件相关上限」**：文档写的是 “up to 16 different textures **(dependent on hardware)**”，源码也证明**没有硬编码的 16 常量**——真实上限 = `min(gl.MAX_TEXTURE_IMAGE_UNITS, 片元着色器可容纳的 if 语句数)`，由 `renderer.limits.maxBatchableTextures` 在 context 初始化时探测。桌面 WebGL2 实测常见 32、移动端常见 8（经验值，未逐机实测）。
- **结论**：若任何一方把「16」当作 PixiJS 写死的硬上限陈述，**属于口径错误**，须改为「官方文档口径 16（dependent on hardware），实际由 GPU 纹理单元数决定，v8 暴露为 `renderer.limits.maxBatchableTextures`」。

---

## 2. 事实二：自定义 shader 的 Mesh 是否永不进合批

### 一手来源

- **官方源码 v8.23.0** — https://github.com/pixijs/pixijs/blob/v8.23.0/src/scene/mesh/shared/Mesh.ts （`get batched()`，行号按 v8.23.0 标签）
  ```ts
  get batched()
  {
      if (this._shader) return false;                    // ← 自定义 shader 直接出局

      // The state must be compatible with the batcher pipe.
      // It isn't compatible if depth test or culling is enabled.
      if ((this.state.data & 0b001100) !== 0) return false;

      if (this._geometry instanceof MeshGeometry)
      {
          if (this._geometry.batchMode === 'auto')
          {
              return this._geometry.positions.length / 2 <= 100;
          }
          return this._geometry.batchMode === 'batch';
      }
      return false;
  }
  ```
- **官方文档（Mesh 指南，v8）** — https://pixijs.download/v8.18.0/docs/scene-15.html ：该页**通篇没有合批语句**（已通读核对）。文中有 “The PixiJS `Mesh` system gives you full control over geometry, UVs, indices, shaders, and WebGL/WebGPU state.”

### 判断

- **结论成立，但必须限定三处，且它不是“文档口径”而是“源码口径”**：
  1. 判据是「**该 Mesh 挂了自定义 shader**」⇒ `batched === false` ⇒ 该 Mesh 永不合批；不是「场景里出现 shader 就整场景不批」——同批次的普通 Sprite 照常合批。
  2. 即使**不**挂自定义 shader，Mesh 也要同时满足：`geometry instanceof MeshGeometry`、state 无深度测试/剔除、`batchMode` 为 `'batch'`（`'auto'` 时顶点 ≤ 100）才进批；否则 `return false`。
  3. **官方文档页没有这句话**。任何把它标成「官方文档口径」并给出 docs 链接的表述，链接都站不住；应标为「PixiJS v8 源码级事实：`src/scene/mesh/shared/Mesh.ts` 的 `batched` getter」。
- 反向提醒：自定义 shader 的 Mesh 是**独立一次 draw call**，这正是事实三里草叶方案必须做成「单 Mesh + 实例化」的原因。

---

## 3. 事实三：草叶类场景的正解 = Mesh + 自定义 vertex shader？

### 一手来源

- **官方示例仓库 v8 源码**（PixiJS 主仓库自带 examples）— https://github.com/pixijs/pixijs/tree/v8.23.0/examples/mesh_custom_instanced_geometry
  - `index.ts` 首行注释：“**This example demonstrates how to create and animate instanced geometry using custom shaders.**”
  - 做法：`new Geometry({ attributes: { aPosition, aUV, aPositionOffset: { buffer: instancePositionBuffer, instance: true } }, instanceCount: totalTriangles })` + `Shader.from({ gl, gpu, resources })` + **单个** `new Mesh({ geometry, shader })`，1000 个实例一次绘制；`.vert` 里把实例偏移加到顶点位置：
    ```glsl
    in vec2 aPosition; in vec2 aUV; in vec2 aPositionOffset;
    gl_Position = vec4((mvp * vec3(aPosition + aPositionOffset, 1.0)).xy, 0.0, 1.0);
    ```
  - 同时提供 `.frag` 与 `.wgsl`（WebGL + WebGPU 双栈）。
- **官方示例站** — https://pixijs.com/8.x/examples ：Mesh 分区 13 例，含 “Custom instanced geometry”。官方示例仓库另有 `mesh-and-shaders/instanced-geometry.js`（v7 写法）。
- **官方文档 Mesh 指南** — https://pixijs.download/v8.18.0/docs/scene-15.html ：`MeshSimple` 是 “A minimal wrapper over `Mesh` that accepts vertex, UV, and index arrays directly”，推荐用于 “fast static or dynamic meshes”；`MeshPlane` “suitable for distortion or grid-based warping”。
- **官方粒子容器着色器 v8.23.0** — `src/scene/particle-container/shared/shader/particles.vert`：属性只有 `aVertex / aUV / aColor / aPosition / aRotation`，顶点级只有旋转与位移，**没有逐顶点摇摆/形变通道**。
- **官方 examples 仓库全树检索**（`main` 与 `gh-pages` 两棵树递归遍历）：路径中只有 `assets/bg_grass.jpg`、`assets/tilemaps/grass.png` 两条与草有关的素材，**没有任何名为 grass 的渲染示例**。

### 判断

- **方向成立，但表述需要「修正」而不是照抄**：官方**没有**以「草叶示例」形式给出推荐路径（已用全树检索证实）；官方给出的等价路径是 **「一个 Mesh + 实例化几何属性 + 自定义 vertex shader（uTime 驱动摇摆）」**。
- **必须修正的关键点（与事实二交叉）**：如果按字面「每根草叶一个 Mesh + 自定义 shader」，则每片叶子一次独立 draw call（自定义 shader 的 Mesh 永不进批），N 片叶子 = N 次 draw call，这正是官方 `mesh_custom_instanced_geometry` 示例用**单 Mesh + 实例化属性**规避掉的问题。
- **现成零件不可替代**：官方 `ParticleContainer` 的顶点着色器只支持逐粒子位置/旋转，无法做逐顶点弯曲，草叶摆动不能靠现成粒子容器实现（除非改粒子着色器）。
- **结论**：事实三应表述为 **「单 Mesh + 实例化几何 + 自定义 vertex shader（一次 draw call）」**；原结论若写成「Mesh + 自定义 vertex shader」而不含「单 Mesh / 实例化」，属**表述不完整导致的实现级风险**。

---

## 4. 事实四：Phaser 逐对象 uniform 断批（Dev Log 246）与 v4.3.0 现状

### 4.1 Dev Log 246（Phaser 3.50，2020-01-29）

一手来源：https://phaser.io/devlogs/246 （Dev Logs 索引 https://phaser.io/devlogs/ 确认编号与日期）

原文引用：

- “The above approach works fine if you don't have a large number of Game Objects that require unique values.”
- “However, if each Game Object needs, for example, a different hue speed or grayscale factor” → “**WebGL is unable to batch together these sprites**” → “**it has to draw them between each call, as it needs to reset the uniform values.**”
- 官方解法（shader attributes 随顶点缓冲走）：“**Just 7 gl operations for the whole Scene and 1 draw call.**”；对照 uniform 方式：“it would have been **128 draw calls** and I dread to think how many gl ops in total.”
- 附带：uniform 缓存机制 “if you call a function such as `set1f`, it will first check to see if the value is any different” → “If the value is the same then it just silently bails out, spending no WebGL operations at all”

**判断：成立。** 这是「Phaser 逐对象 uniform 导致断批」的一手官方口径，且官方同时给出了 attribute 化的对症解法与量化差（1 vs 128 draw calls）。

### 4.2 v4.3.0 现状（npm 发布 2026-12-10，`dist-tags.latest = 4.3.0`）

一手来源：

- **官方教程 Phaser 4 Rendering Concepts** — https://phaser.io/tutorials/phaser-4-rendering-concepts
  - 架构：“Each kind of Game Object hands its vertices to a **batch handler**, a render node that owns one shader and one vertex layout.”；“Objects using the same handler can batch together.”；“Switch to a different handler and the current batch has to be drawn first.”
  - 纹理上限：“The tiles cycle through 32 textures, and **this GPU binds 16 at a time**”；“uses at most 16”；“the `maxTextures` render config option lets you lower it”；移动端 “the `autoMobileTextures` config option (on by default) limits Phaser to one texture per entry”，实测 “20,000 Images using 8 textures made 20,000 draw calls on a mobile device”
  - **断批清单**：“The blend mode changes.” / “**Lighting changes the shader, so lit and unlit objects can't share a batch.**” / “The quad shader needs a different variant.” / “An object has filters.” / “The batch is full.”（默认 `batchSize` = 16,384 quads）
  - 实测：一张 atlas → “The whole frame is 1 draw call”；不排序的 16 张纹理 → “Now it takes 16 draw calls”；混合 sprite/shape → 241 draw calls，分组后 → “Three draw calls instead of 241”
- **官方发布公告 v4.3.0 “Arrakis”** — https://phaser.io/news/2026/12/phaser-v4-3-0-arrakis-released
  - SDF 图形批处理：“Under WebGL, the Graphics and Shape Game Objects are now drawn with signed distance fields.”；1000 个描边圆 “25 draw calls → 1 draw call”，“9.22 ms → 0.08 ms”，三角形 “398,000 → 2,000”；整帧 “11.7 ms → 1.4 ms”
  - 填充矩形/多边形仍走三角形批（`BatchHandlerTriFlat`），描边路径每条线一个 quad
  - World3D 实例化：“Meshes which share a shape and a texture are drawn in one instanced draw call, however many of them there are.”
  - 光照性能：“Rendering 4000 lit Images with 12 Lights” 38.08 ms → 0.69 ms（**该公告未给 lit 场景的 draw call 数字**）
- **官方 API 文档 BatchHandlerShape** — https://phaser.io/oss/docs/api-documentation/class/renderer-webgl-rendernodes-batchhandlershape
  - “A render node that draws flat-shaded shapes in batches, using the WebGL renderer.”；“It draws three sorts of thing in the same batch.”；渐变共享同一张 ramp 纹理（16→256 行）故“differently-gradiented objects still batch together”；“**Optionally supports dynamic lighting, in the same way as `BatchHandlerTriFlat`.**”
- **官方仓库 skills/custom-rendering**（Phaser 官方仓库内文档） — https://github.com/phaserjs/phaser/blob/master/skills/custom-rendering/SKILL.md
  - “**Uniforms belong to the node and are shared by every object it draws. For a different value per object, register another node under another name. Objects on different nodes don't batch together.**”
  - “Each Shader ends the current batch and is a draw call of its own.”（`this.add.shader` 自带 draw call）
  - “A different shader on many sprites, still batched → Custom BatchHandler render node”（扩展 `BatchHandlerQuad` + shader addition）
- **官方源码 v4** — `src/renderer/webgl/renderNodes/BatchHandlerQuad.js`：`verticesPerInstance: 4` / `indicesPerInstance: 6`（内部走实例化）；纹理数 `Math.min(count, renderer.maxTextures)`；lighting 开关通过 `MakeApplyLighting` shader addition 切换 program（`oldRenderOptions.lighting !== newRenderOptions.lighting` → 换 addition）。

### 判断

- **Dev Log 246 口径成立**（见 4.1）。
- **v4.3.0 现状的三点结论**：
  1. **逐对象 unique 值的断批病根在 v4 未消除**，只是换了架构与官方解法：uniform 归节点所有，想按对象不同就得起新节点，而“Objects on different nodes don't batch together”。v4 的官方路径是「自定义 BatchHandler 节点 + shader addition」或「实例化（BatchHandlerQuad / World3D）」。→ “Phaser 4 修好了逐对象 uniform 断批” 这一说法**不成立**。
  2. **lighting 确实引入新的断批维度**：官方教程明写 “Lighting changes the shader, so lit and unlit objects can't share a batch.”；源码层面 lighting 开关切换着色器变体（shader addition enable/disable）⇒ 断批。这与 v4.3.0 新增的 SDF `BatchHandlerShape`（可选支持动态光照）一致：**同一批内 lit/unlit 混排会各拆一批**。
  3. **纹理口径与 Pixi 同源**：Phaser 4 同样按 GPU 纹理单元（文档口径 16，可降），移动端 `autoMobileTextures` 默认把批次拆到“一纹理一条目”，实测 20,000 Images = 20,000 draw calls；Phaser 3.90 同理走 `renderer.maxTextures`（`gl.MAX_TEXTURE_IMAGE_UNITS`）。因此“Phaser 纹理上限更宽/Pixi 更严”这类比较**不成立**——两者都是 GPU 决定。

---

## 5. 事实五：许可矩阵复核

### 一手来源（LICENSE 原文 + npm 元数据，2026-12-17 拉取）

| 项目 | 一手 LICENSE 链接 | 原文抬头 | npm 元数据 |
|---|---|---|---|
| PixiJS | https://github.com/pixijs/pixijs/blob/dev/LICENSE （`dev` 分支，文件名 `LICENSE` 无扩展名） | “**The MIT License** / Copyright (c) 2013-2023 Mathew Groves, Chad Engler” | `pixi.js@8.23.0` → license `MIT` |
| Phaser | https://github.com/phaserjs/phaser/blob/master/LICENSE.md | “**The MIT License (MIT)** / Copyright (c) 2026 Richard Davey, Phaser Studio Inc.” | `phaser@4.3.0` → license `MIT` |
| Excalibur | https://github.com/ExcaliburJS/Excalibur/blob/main/LICENSE.md | “**BSD 2-Clause License** / Copyright (c) 2013, Erik Onarheim” | `excalibur@1.0.1` → license `BSD-2-Clause`；GitHub API license 识别亦为 `bsd-2-clause` |

### 判断

- **PixiJS MIT / Phaser MIT 成立**，无异议。
- **Excalibur「BSD」成立但需精确到 BSD-2-Clause**，且**义务清单与 MIT 不同**，须在意见书中写明（原文只有两条款 + 免责）：
  1. “Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.”
  2. “Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.”
  3. 免责 + 侵权责任条款（“IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE…”）。
- **与 MIT 的实质差异**：BSD-2-Clause 额外要求**二进制分发时在文档/材料中复现版权声明与免责条款**（MIT 无此要求）；而 Excalibur 这份 LICENSE.md **文本中不含** “Neither the name of the copyright holder … may be used to endorse or promote products” 那句（标准 BSD-2-Clause 模板含之），故本项目实际承担的是「保留声明 + 二进制复现 + 免责」三项，**不含**额外的禁止背书条款。若原结论只写「Excalibur BSD」而未说明该义务差异，属**表述不完整**。
- 附带口径核对：Excalibur npm 最新版为 `1.0.1`，与 Phaser/Pixi 的 v8/v4 主线成熟度不在同一量级（选型时值得单列，但不属许可问题）。

---

## 6. 与原结论的一致 / 分歧清单（逐条对照）

> 对照对象：`reports/design/spike-report/REPORT.md`（task_1797423972769_19，砚青）。
> **本节是在第 1~5 节的独立判断写定之后才打开原报告完成的**，对照结论不反向修改前面的独立判断。
> 原报告自身的关键事实（实测数据）不在本车道五条复核范围内，不作重测、不作推翻。

### 6.0 总览

| # | 事实 | 原报告口径（§4 / §6.2 / §6.1） | 本车道独立结论 | 判定 |
|---|---|---|---|---|
| 1 | Pixi v8 合批模型与 16 纹理上限 | §6.2.1：「断批条件：纹理源超过 `renderer.limits.maxBatchableTextures`（**通常 16**）…blend mode 改变…出现不可批对象」；B2 实测 93 draw call「≈1500/16，与 16 纹理上限一致」 | 断批条件一致；「16」是**文档口径 + 硬件相关**，源码级真值为 `min(MAX_TEXTURE_IMAGE_UNITS, 片元着色器 if 语句数)` | **一致**（补 1 条源码细化） |
| 2 | 自定义 shader 的 Mesh 永不进合批 | §4 风险表：「官方口径『custom-shader mesh is never batched』」；§6.2.3 引「pixijs 官方组织 `pixijs-skills` 的 performance.md 与 custom-rendering.md」 | 结论**成立**（源码 `Mesh.ts` 的 `batched` getter：`if (this._shader) return false;`），但**不是官方文档口径**——官方 Mesh 指南页通篇无合批语句；且原结论漏了三条限定 | **修正**（来源标注 + 限定条件） |
| 3 | 草叶正解 = Mesh + 自定义 vertex shader | §4 缓解：「草叶/风场走 Mesh + 自定义 vertex shader（1 draw call），不走 Sprite 路径」；§6.2.3：「必须走『一个 Mesh + 自定义 vertex shader』…或自写 Batcher」 | 方向一致；需精确为**「单 Mesh + 实例化几何 + 自定义 vertex shader」**，并补一手出处（官方 v8 仓内示例）；官方**不存在**「grass 示例」，勿把「官方推荐」当既成事实引用 | **一致**（补出处与措辞） |
| 4 | Phaser 逐对象 uniform 断批 + v4.3.0 现状 | §6.1 表格：「v3 支持自定义 shader，但逐对象 uniform 会打断合批（官方 Dev Log 246：128 sprites = 128 draw calls，正解是改用自定义顶点属性）；v4 **无 WebGPU**」；来源清单引 Phaser 4 changelog「Lighting changes the shader, which breaks batches」 | Dev Log 246 口径**成立**（逐字核对）；lighting 断批**成立**；但**v4.3.0 现状描述不完整**：逐对象 uniform 的病根在 v4 **仍在**（uniform 归节点所有，不同节点不合批），官方解法换成自定义 BatchHandler / 实例化；另有 v4.3.0 的 SDF 批处理与纹理口径未提 | **一致 + 修正（补现状）** |
| 5 | 许可矩阵 | §6.1 表格：PixiJS MIT / Phaser MIT / Excalibur BSD-2-Clause | 全部成立；Excalibur 需精确到 **BSD-2-Clause** 并列出义务差异（二进制分发需复现声明与免责条款；该文本不含背书条款） | **一致**（补义务差异） |

**推翻项：0 条。** 主结论（采纳档 B、优先 PixiJS v8、不启动档 C）**未被本车道推翻**。

### 6.1 逐条分歧/补充明细

**分歧 1（事实 2，来源标注错误）**
- 原报告写「**官方口径**『custom-shader mesh is never batched』」并把来源指向 `pixijs-skills` 的参考文档（该仓库是官方组织下的 AI 技能参考，不是官方文档站）。
- 独立核对结论：官方文档页（https://pixijs.download/v8.18.0/docs/scene-15.html ，2026-12-17 通读）**没有**任何合批语句；真正的官方依据是**源码**：`src/scene/mesh/shared/Mesh.ts` 的 `get batched()`。该 getter 同时给出原报告未提的三条限定：
  1. 判据是「**该 Mesh 挂了自定义 shader**」，不是「场景里出现 shader 就整场景不批」；
  2. 即便不挂自定义 shader，也还需 `MeshGeometry` + 无深度/剔除 + `batchMode`（`'auto'` 时顶点 ≤ 100）才进批；
  3. 故「自定义 shader ⇒ 一次独立 draw call」应作为**代价**写入迁移约束，而不仅是「不进合批」这半句。
- 要求的修订：把「官方口径」改为「**PixiJS v8 源码级事实**（`src/scene/mesh/shared/Mesh.ts` 的 `batched` getter，v8.23.0）」，并附源码链接。

**分歧 2（事实 3，出处与措辞）**
- 原报告的工程结论（草叶走「一个 Mesh + 自定义 vertex shader」，1 次 draw call）**正确**，本车道独立复核**支持**。
- 补充一手出处：官方 v8 仓库自带示例 `examples/mesh_custom_instanced_geometry/`（v8.23.0），首行注释「This example demonstrates how to create and animate instanced geometry using custom shaders.」，用**单 Mesh + 实例化属性 `aPositionOffset`（`instance: true`）+ `Shader.from`** 一次绘制 1000 个实例 —— 与原报告实测的 grass/B（单 mesh 30 万顶点、1 次 draw）同属「不进默认合批、但自己保证 1 次 draw」的两条正确路径之一。
- 措辞修正：官方示例仓库（`main` 与 `gh-pages` 两棵树递归检索）**没有**名为 grass 的渲染示例（只有 `assets/bg_grass.jpg`、`assets/tilemaps/grass.png` 两条素材），因此后续文档不得写「官方推荐的草叶做法」；应写「按官方 Mesh + 实例化 + 自定义 shader 的通用路径推导」。
- 补充事实（可作为迁移约束）：官方 `ParticleContainer` 的顶点着色器（`src/scene/particle-container/shared/shader/particles.vert`）只有 `aPosition/aRotation/aColor`，**没有逐顶点形变通道** ⇒ 草叶弯曲不能靠现成粒子容器实现。

**分歧 3（事实 4，v4.3.0 现状不完整）**
- 成立部分（逐字核对 Dev Log 246，2026-12-17）：「WebGL is unable to batch together these sprites」「it has to draw them between each call, as it needs to reset the uniform values.」；官方解法是属性化，对照数字「1 draw call」vs「128 draw calls」——与原报告转述完全一致。
- 成立部分：Phaser 4 的 lighting 断批。原报告引 changelog 句「Lighting changes the shader, which breaks batches」；本车道在**官方教程**（Phaser 4 Rendering Concepts）复核到更完整的一句：「**Lighting changes the shader, so lit and unlit objects can't share a batch.**」；源码侧亦印证（`BatchHandlerQuad.js` 用 `MakeApplyLighting` shader addition 切 program，lighting 开关即换变体）。
- **需修正（不推翻）**：原报告把 v4 的状态写成「v3 逐对象 uniform 断批」+「v4 无 WebGPU」，**没有交代 v4 里这个病根是否还在**。独立结论：**还在**，只是换了形态 —— 官方仓库文档（`skills/custom-rendering/SKILL.md`）原文：「Uniforms belong to the node and are shared by every object it draws. For a different value per object, register another node under another name. Objects on different nodes don't batch together.」；v4 的官方解法是「自定义 BatchHandler 节点 + shader addition」或「实例化（`BatchHandlerQuad` / World3D）」。若后续有人把「Phaser 4 解决了逐对象 uniform 断批」当作可选项型理由，将是**错误前提**。
- 补充（v4.3.0 新增，原报告未提，属选型相关）：新增 `BatchHandlerShape`，Graphics/Shape 在 WebGL 下走 SDF，单个 quad 一个形状 —— 官方发布公告实测「1000 个描边圆：25 draw calls → 1 draw call，9.22 ms → 0.08 ms」，整帧「11.7 ms → 1.4 ms」；渐变走共享 ramp 纹理，故不同渐变对象仍可同批；该节点「Optionally supports dynamic lighting, in the same way as `BatchHandlerTriFlat`」。**注意其适用范围**：它优化的是矢量图形批，**不解决精灵合批**，也不改变 lit/unlit 分批这一代价。
- 补充（纹理口径，原报告 Phaser 行缺）：Phaser 4 与 Pixi 同源 —— 纹理单元数由 GPU 决定（官方教程：「this GPU binds 16 at a time」，可用 `maxTextures` 降级），移动端 `autoMobileTextures` 默认「一张纹理一个条目」，官方实测「20,000 Images using 8 textures made 20,000 draw calls on a mobile device」。⇒ 「Phaser 纹理上限更宽 / Pixi 更严」这类跨引擎比较**不成立**。

**分歧 4（事实 1 的一处口径细化 + 一处待复核）**
- 一致部分：原报告写「通常 16」并点名 `renderer.limits.maxBatchableTextures`，措辞正确；B2 的 93 draw call 也确实指向「纹理数触顶断批」。
- 细化：真实上限 = `min(gl.MAX_TEXTURE_IMAGE_UNITS, 片元着色器可容纳的 if 语句数)`（`maxRecommendedTextures.ts` / `GlLimitsSystem.ts`），桌面 WebGL2 实测常见 32、移动端常见 8（经验值，未逐机实测） ⇒ 「16」是文档口径而非引擎常量，**不能作为容量规划上限**写死。
- 待复核（提请原报告作者，非推翻）：`ceil(1500/16) = 94`，与实测 93 差 1；差异可能来自首/尾批次合并或计数口径，建议在有 GPU 的机器复测时顺带核对上限值与批次数是否严格自洽。

**分歧 5（许可矩阵的义务层）**
- 三项许可与版本全部核对无误，**无分歧**。唯一补充：Excalibur 的 BSD-2-Clause 与 MIT 的实质差异是「**二进制分发时须在文档/材料中复现版权声明、条件与免责条款**」；该 LICENSE.md 文本中**不含** “Neither the name of the copyright holder … may be used to endorse or promote products” 一句，故实际义务为「保留声明 + 二进制复现 + 免责」三项。原报告表格只写「BSD-2-Clause」不构成错误，但选型文档应补义务差异一行。

### 6.2 顺带核对（原报告版本/事实性条目，独立复核通过）

| 条目 | 原报告 | 独立核对（2026-12-17） | 判定 |
|---|---|---|---|
| PixiJS 8.23.0 发布日 | 2026-11-11 | npm registry `time['8.23.0']` = 2026-11-11 | 一致 |
| Phaser 3.90.0 发布日 | 2025-05-23 | npm `time['3.90.0']` = 2025-05-23 | 一致 |
| Phaser 4.3.0 发布日 | 2026-12-10 | npm `time['4.3.0']` = 2026-12-10 | 一致 |
| Excalibur 1.0.1 发布日 | 2026-11-13 | npm `time['1.0.1']` = 2026-11-13 | 一致 |
| 「v4 无 WebGPU（WebGPU 在 Phaser AE 线）」 | §6.1 表格 | phaserjs/phaser `master` 全树路径检索 `webgpu` 命中 **0** 条 | 一致 |
| 实测数据（417ms / 11.08ms / 93 draw call 等） | §3 | 超出本单五条复核范围，**未重测、不作背书** | 不评 |

---

## 7. 总结论：采纳/修正/推翻

**总判定：采纳原结论的主方向（档 B 嵌入 WebGL 渲染层、优先 PixiJS v8、不启动档 C 框架替换）；五条事实中**两处作实质「修正」**（事实二的来源标注、事实四的 v4.3.0 现状），**三处作「细化补充」**（事实一的上限口径、事实三的路径与出处、事实五的义务差异）；**无「推翻」项**。**

逐条最终口径（建议以此替换/补入原报告 §4 与 §6.2）：

1. **事实一（Pixi 合批模型与纹理上限）——采纳 + 细化**：断批条件（对象类型交替、blend mode 交替、不可批对象、纹理数触顶）经官方文档与源码双向确认；「16」须标注为「官方文档口径、dependent on hardware」，运行时真值是 `renderer.limits.maxBatchableTextures` = `min(MAX_TEXTURE_IMAGE_UNITS, 片元着色器 if 数)`。
2. **事实二（自定义 shader 的 Mesh 永不进合批）——修正**：结论成立，但来源须从「官方口径 / pixijs-skills」改为**源码**（`src/scene/mesh/shared/Mesh.ts` 的 `batched` getter，v8.23.0），并补齐三条限定（单 Mesh 判据 / 无 shader 时的其余合批条件 / 代价 = 独立 draw call）。
3. **事实三（草叶正解）——采纳 + 补出处**：维持「Mesh + 自定义 vertex shader，1 次 draw call，不走 Sprite 合批路径」；精确为「**单 Mesh + 实例化几何 + 自定义 vertex shader**」；出处写官方 v8 仓内示例 `examples/mesh_custom_instanced_geometry`，并注明**官方无 grass 示例**；另记「官方 ParticleContainer 无逐顶点形变通道」。
4. **事实四（Phaser 逐对象 uniform 与 v4.3.0）——采纳 + 修正现状**：Dev Log 246 口径逐字成立（uniform ⇒ 无法合批、须逐次重设 uniform；官方解法 = 属性化，128 draw calls → 1）；lighting 断批成立（lit 与 unlit 不能同批）；**修正**：v4.3.0 并未消除逐对象 uniform 断批（uniform 归节点所有、跨节点不合批），官方解法改为自定义 BatchHandler / 实例化；补记 v4.3.0 的 `BatchHandlerShape`（SDF 图形批，1000 描边圆 25→1 draw call）与 Phaser 4 的纹理/移动端口径（`autoMobileTextures` 默认一纹理一条目）。
5. **事实五（许可矩阵）——采纳 + 补义务**：PixiJS MIT / Phaser MIT / Excalibur **BSD-2-Clause**；补一行义务差异（Excalibur 二进制分发须复现版权声明与免责条款；该文本不含背书条款）。

**落地约束（本车道新增，随结论一并生效）**

- 本仓库现状**已深度集成 Phaser 3.90**（`package.json` 依赖 `phaser@^3.90.0`；`src/` 下 35 个文件引用 phaser；`vite.config.ts` 有 phaser 预打包白名单），而 **pixi.js 目前不是依赖**。因此「优先 PixiJS v8」在工程上等于**引入第二套渲染栈**（两套循环/事件/资产/输入体系并存）。原报告 §4 风险表已自陈「本 spike 只回答了上限在哪，没回答换不换」——本车道据此把该条从「风险」升级为**选型决议的前置条件**：换栈须另出一份迁移成本评估，否则「采纳档 B」只等于「采纳上限判断」。
- 若改选 Phaser 4.3.0：须先解决「逐对象 unique 值必须按节点分组或走实例化」这一结构性约束（否则同一效果在 Phaser 4 上仍是 N 次 draw call），并接受 lit/unlit 强制分批；同时 v4 为主版本跃迁（3.90 → 4.3.0），v3 的 pipeline / setPipeline / PostFXPipeline 惯用法在 v4 中**不存在**（官方 v4 文档明列这些为已移除），迁移量与「引入 Pixi 第二栈」不可直接比大小。
- 本机无 GPU（`/dev/dri` 不存在，ANGLE-SwiftShader），原报告 §5 的偏置量化与「B 档数字是软件下限」的判断成立；**「stacking 是否守住 66ms」仍属未判定**，须在有 GPU 的机器复测。

**本意见书的效力边界**：以上五条均为**独立检索的一手来源复核**（官方文档页 + 上游仓库源码 + 官方教程/发布公告 + LICENSE 原文 + npm registry 元数据，检索日期 2026-12-17）。原报告的**实测性能数字不在本次复核范围**，本车道未重测、不为其背书，也未发现与之矛盾之处。**不推翻原结论**。

---

## 附：自验

```
$ test -f reports/design/render-review-independent/OPINION.md && \
  grep -q "采纳/修正/推翻" reports/design/render-review-independent/OPINION.md && \
  grep -c "^## " reports/design/render-review-independent/OPINION.md
9
```

（本文件含 9 个二级标题：0 基线与纪律 / 1 事实一 / 2 事实二 / 3 事实三 / 4 事实四 / 5 事实五 / 6 一致分歧清单 / 7 总结论 / 附：自验 —— `grep -c` 实测 9，门槛要求的「来源引证 / 一致分歧清单 / 总结论」三节齐备。）

