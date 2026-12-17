# Phaser 3.90 → PixiJS v8.23.0 迁移成本评估

> 角色：观澜（claude-code 车道）· 任务：task_1797478895454_9（mission_1797477448850_157）
> 性质：**纯研究、零代码改动**。本单除本文件外未改任何 `src/` / 测试 / 配置 / 依赖。
> 目标：为 owner 提供「Stratix 前端渲染栈是否从 Phaser 3.90 迁往 PixiJS v8.23.0」的**拍板依据**。

---

## 0. 开工基线与调研纪律

### 0.1 基线

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797478895454_9/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797478895454_9
$ git log --oneline -1
d6573a9b Merge task_1797477898078_3: worker 自评机制化 R2……
```

### 0.2 输入材料与引用纪律

| 文件 | 角色 | 本单引用口径 |
|---|---|---|
| `reports/design/render-review-independent/OPINION.md`（观澜跨模型复核） | **上游事实**：五事实复核结论 + 「本仓已深度集成 Phaser 3.90」 | §2 的 Pixi/Phaser 侧事实基线；§3.1 的 draw call 病根 |
| `reports/design/spike-report/REPORT.md`（砚青 spike） | **上限实测**：三难点 × 四档 | §5 的收益侧前提（草叶 417→11.1ms 等） |
| 本仓 `src/`（`git grep` 实测） | **现状**：唯一的一手现状来源 | §1 全部计数 |

**本单自我约束**：

1. **不产生任何新的性能数字。** 文中出现的 `417ms` / `11.08ms` / `93 draw call` / `1500 draw call` / `66ms` 全部引自 `spike-report/REPORT.md` §3.1/§3.2/§4，**非本单实测**；本单只做代码面盘点与能力映射。
2. **PixiJS 能力映射必须引一手来源。** 本单对 PixiJS v8.23.0 的每条断言，都核到**官方文档页**（`pixijs.download/v8.23.0/docs/…`）或**上游仓库源码文件**（`raw.githubusercontent.com/pixijs/pixijs/v8.23.0/…`，2026-12-17 拉取）。凡两者皆无，写「**未找到官方对应**」。
3. **不查其他实验组答案。** 仓内 `reports/design/render-migration-assessment/ASSESSMENT.md`（同族任务，织云）已存在于基线中，本单**未读其结论**、未据其调整任何判断；本单所有现状数字均以本单自己的 `git grep` 命令复算。
4. **本单没做的事**（诚实边界）：未跑 jest、未启动应用、未在真机上量帧时间、未改任何依赖、未拉 PixiJS 进本仓依赖树。

---

## 1. 现状盘点

### 1.1 引用规模（`git grep` 实测）

全部命令在上述 worktree 根目录执行：

```bash
$ git grep -l "from ['\"]phaser" -- src/ | wc -l
35
$ git grep -l "from ['\"]phaser" | wc -l
46
$ git grep -l -i "phaser" -- src/ | wc -l
239
$ git grep -l -i "phaser" | wc -l
572
```

| 口径 | 命令 | 数字 | 含义 |
|---|---|---|---|
| **窄 · import** | `git grep -l "from ['\"]phaser" -- src/` | **35** | 真正 `import Phaser from 'phaser'` 的源码文件 —— **与 OPINION §7「35 个文件引用 phaser」完全吻合** |
| 窄 · import（全仓） | `git grep -l "from ['\"]phaser"` | 46 | 含 `e2e-tests/`、`reports/ui-ab/`、`scripts/`、3 篇 `docs/` |
| 宽 · 字面量（`src/`） | `git grep -l -i "phaser" -- src/` | 239 | 含注释 / 文档字符串 / 类型引用 —— **迁移时会被 grep 门禁抓到** |
| 宽 · 字面量（全仓） | `git grep -l -i "phaser"` | 572 | 含 `reports/`、`docs/`、`node_modules` 外的全部 |

> **结论**：本仓对 Phaser 的引用**不是"用了一点点"，而是 35 个源码文件直接 import**。OPINION §7「本仓已深度集成 Phaser 3.90」这条事实成立且可复算。
> 另注：`package.json:122` 声明 `"phaser": "^3.90.0"`（本地 `node_modules/phaser/package.json` 实为 `3.90.0`）；`pixi.js` **当前不是依赖**（`git grep -n "pixi" -- package.json packages/*/package.json` 无命中）⇒ 换栈等于**引入第二套渲染栈**，而非替换一个依赖版本。

### 1.2 按模块分组（35 个 import 文件，17,719 行）

| 模块 | 文件数 | 行数 | 职责 | 用到的 Phaser API 子系统 |
|---|---|---|---|---|
| `src/world/objects/` | **16**（15 运行时 + 1 测试） | 7,843 | 战场图元层：单位 / 建筑 / 地面 / 云 / 特效 / 浮标 / 框选 / 总览 | Graphics 即时模式、Container/Text/Sprite/Circle/Ellipse/Rectangle 工厂、`setDepth`/`setScrollFactor`/`setOrigin`/`setAlpha`/`setTint`/`setText`、`tweens`、`time`、`cameras.main.worldView`、`textures`（createCanvas/remove/exists）、`anims` |
| `src/world/scenes/` | **4** | 2,740 | 战场场景 / 大厅场景 / 特效素材常驻场景 / 场景切换策略 | `Phaser.Scene` 生命周期（init/create/update/preload）、`SceneManager.start/stop`、`Scenes.Events.SHUTDOWN`、`load.atlas/json/start/once`、`anims.create`、`registry`、`cache.json`、`Scale.RESIZE`、`cameras.main`、`tweens.addCounter`、`time.addEvent/delayedCall`、`input.on/keyboard` |
| `src/world/dev/` | **6** | 909 | 动画 / 语音 / 特效 dev 场景与 dev 入口 | 同上（轻量） |
| `src/app/main/main-entry.ts` | **1** | 2,775 | 组合根：创建 Phaser 实例、接线场景切换、订阅 POST_RENDER、读画布尺寸 | `new Phaser.Game({type: Phaser.AUTO, scale: {mode: Phaser.Scale.RESIZE}, parent})`、`game.scene.start/stop`、`Phaser.Core.Events.POST_RENDER`、`game.registry`、canvas 尺寸读 |
| `src/app/dev/` | **2** | 644 | 特效 dev 入口 | `Phaser.Game`、`camera`、`input` |
| `src/app/services/appearance-preview-game.ts` | **1** | 177 | 向导屏里的**独立迷你 Phaser 实例**（形象预览） | `new Phaser.Game`、`createCanvas`、`getContext`、`refresh`、`add.sprite`、`setOrigin`、`setScale` |
| `src/hud/__tests__/onboarding-appearance.test.ts` | **1** | 530 | HUD 铁律断言（**断言"不许 import phaser"**） | 仅字符串断言 |
| `src/world/__tests__/` | **4** | 2,101 | 场景行为测试 | `jest.mock('phaser')` + 自建假件（FakeGraphics/FakeText/FakeContainer/FakeScene/FakeSceneManager/FakeCamera） |

**关键结构性结论**：**HUD 运行时层（`src/hud/**`，不含测试）对 Phaser 的 import 数 = 0**。HUD 只认识 core（铁律），`src/world/bridge/bus-adapter.ts` 的 `WorldScenePort` 就是 world↔core 的边界。⇒ **换栈的改造面完全落在 `src/world/**` + `src/app/**` + 少量 `e2e-tests/`，HUD 与 core 零改动。**

### 1.3 Phaser API 子系统调用面普查（35 个文件内）

去重后的 `Phaser.*` 符号共 **25 个**：

```
Phaser.AUTO  Phaser.Core.Events  Phaser.Game
Phaser.GameObjects.{Arc, Container, Ellipse, GameObject, Graphics, Image, Rectangle, Sprite, Text}
Phaser.Input.Pointer  Phaser.Loader.Events  Phaser.Math.DegToRad
Phaser.Scale.{NONE, RESIZE}  Phaser.Scene  Phaser.Scenes.Events  Phaser.Scenes.SceneManager
Phaser.Textures.{CanvasTexture, FilterMode}  Phaser.Time.TimerEvent  Phaser.Tweens.Tween
```

调用面按子系统（正则逐文件统计，命令见 §1.4 附录）：

| 子系统 | 触碰点数 | 主要出处 | PixiJS v8 有无对应 |
|---|---|---|---|
| Graphics 即时模式（17 个方法） | **192** | unit-layer 33 / task-fx-layer 35 / replay-layer 22 / dependency-flow 20 / ground-layer 20 / building-layer 15 / project-overview 14 / selection-box 9 | **有但语义完全不同**（保留模式） |
| `clear()` / `save()` / `restore()` | **71**（clear 70 / restore 1） | 各图层逐帧重画 | 有（`Graphics.clear()`）但语义变 |
| 显示对象工厂 `add.*` | **75** | graphics 39 / container 17 / text 9 / sprite 3 / image 2 / rectangle 2 / ellipse 2 / circle 1 | 部分有；**shape 类无** |
| GameObject 属性 setter | **218** | setVisible 77 / setDepth 33 / setPosition 27 / setOrigin 24 / setAlpha 20 / setText 14 / setScale 13 / setScrollFactor 6 | 多数有；**setDepth/setScrollFactor 需换范式** |
| 相机（`cameras.main` / `worldView` / `scrollX/Y` / `zoom`） | **84** | BattlefieldScene 6 / project-overview 8 / unit-layer / fx-dev-main | **无官方相机系统** |
| 定时器（`time.now` / `delayedCall` / `addEvent` / `TimerEvent`） | **56** | unit-layer 39 / BattlefieldScene 15 / speech-bubble 5 | **无官方定时器系统** |
| registry / cache（`get`/`set`/`list`/`cache.json.get`） | **40** | main-entry 11 / unit-layer / fx-asset-scene | 需自建（Pixi 无全局键仓） |
| 补间（`tweens.add` / `addCounter` / `Tween` / `getValue`） | **29** | unit-layer 21 / task-fx-layer 6 / BattlefieldScene 3 | **无官方补间系统** |
| 输入（`input.on` / `keyboard` / `Pointer` / 修饰键） | **24** | BattlefieldScene 17 / fx-code-dev-main 5 | 有（`FederatedPointerEvent`），但**专属键事件需自建** |
| 缩放（`scale.width/height/gameSize` / `Scale.RESIZE`） | **24** | dev 入口 7 / BattlefieldScene / LobbyScene | 有（`resizeTo`），但**语义不同** |
| 纹理（`textures.createCanvas/get/exists/remove` / `CanvasTexture` / `FilterMode`） | **23** | code-fx-layer 15 / unit-layer 6 / preview-game 3 | 有（`CanvasSource`/`Texture`），**语义不同** |
| 场景管理（`SceneManager.start/stop` / `SHUTDOWN`） | **18** | scene-switch 13 / main-entry / BattlefieldScene | **无官方场景系统** |
| 加载（`load.atlas/json/start/once`） | **10** | fx-asset-scene 6 / scene-switch 4 | 有（`Assets`），**atlas schema 不同** |
| 动画（`anims.create/exists`） | **2** | sprite-fx-layer | 有（`AnimatedSprite`） |

### 1.4 运行时显示对象画像（单位节点）

`src/world/objects/unit-layer.ts:831-935` 每个单位节点构造：

```
5 个 Container  (container / rig / face / antenna / head)
5 个 形状 GameObject  (body=add.circle → Phaser.GameObjects.Arc, thruster=add.ellipse, eyes×3=add.ellipse, ring=add.ellipse)
8 个 Graphics   (antennaGfx / progressArc / alertIcon / selectionRing / popRing / ripple / dust / focusOutline)
7 个 Text       (zzzIcons×3 / phaseMark / nameTag / lvTag / speakingTag)
0-1 个 Sprite   (LPC 精灵表)
⇒ 约 25 个显示对象 / 单位
```

**逐对象 unique 值的存在（draw call 风险源）**：`unit-layer.ts:476` — `node.body.setFillStyle(desaturate(this.fillColorOf(object), node.grayscale))`；`unit-layer.ts:481` — `node.container.setAlpha(object.online ? 1 : OFFLINE_STYLE_ALPHA)`。即**每个单位的形状填充色与容器 alpha 都不同**。

### 1.5 素材与加载管线

- `src/world/scenes/fx-asset-scene.ts`：**独立常驻场景**专门预载 6 张特效 sheet（`load.atlas`）+ 变体清单（`load.json`）。文件头注释写明了它存在的理由：*"Phaser 的规矩是「场景有 preload → 战场 create() 等素材加载完才跑」… 把素材挪到这个独立场景：战场 create() 依旧同步跑（启动语义不变），素材在旁边并行加载"*。⇒ **这条语义必须在 Pixi 侧复刻**（Pixi 无场景，`Assets.load` 是全局 Promise）。
- atlas JSON 实测格式（`assets/fx/default/celebrate.json`）：**TexturePacker "array" 形态** —— `frames` 是**数组**（每项 `{filename, frame, rotated, trimmed, spriteSourceSize, sourceSize, duration}`），`meta` 含 `{app, version, image, format, size, scale:"1", frameTags, pixelfx}`。
- 帧名口径：`src/world/appearance/fx-atlas.ts` 的 `spriteFxFrameNames()` 依赖 Phaser 的帧名（`"<prefix> <序号>"`）⇒ 帧名映射是迁移的一处硬依赖。

---

## 2. API 映射表

### 2.1 三档定义

| 档 | 含义 | 迁移单价（本单 §4 用） |
|---|---|---|
| **A · 直接对应** | PixiJS v8 有同名同义物，改名 + 改类型即可 | 0.03 人日/触碰点 |
| **B · 需组合自建** | PixiJS 有零件但语义不同或缺一半，要写封装层 | 0.25 人日/触碰点 |
| **C · 无对应需重构** | PixiJS v8 核心**没有这个子系统**，要自己写一套 | 0.6 人日/触碰点 + 子系统固定 6–12 人日 |

> 来源核验纪律：PixiJS 侧每条都核到 v8.23.0 的**官方文档页或上游源码**；核不到的一律写「未找到官方对应」，不臆造。

### 2.2 映射表 —— 渲染对象与图形

| Phaser 3.90 API（引用数） | PixiJS v8.23.0 对应物 | 档 | 来源（官方文档 / v8.23.0 源码） |
|---|---|---|---|
| `scene.add.graphics()`（39） | `new Graphics()` | **A** | https://pixijs.download/v8.23.0/docs/scene.Graphics.html ；`src/scene/graphics/shared/Graphics.ts` |
| `Graphics.fillStyle(c, a)`（36） | `setFillStyle({color, alpha})` + `fill()` | **B** | `src/scene/graphics/shared/Graphics.ts:347` `setFillStyle`；`GraphicsContext.ts:233` |
| `Graphics.lineStyle(w, c, a)`（43） | `setStrokeStyle({width, color, alpha})` + `stroke()` | **B** | `src/scene/graphics/shared/Graphics.ts:405`；`GraphicsContext.ts:247/384` |
| `Graphics.fillCircle(x,y,r)`（19） | `circle(x,y,r)` 后接 `fill()` | **B** | `Graphics.ts:865`；`GraphicsContext.ts:622` |
| `Graphics.strokeCircle`（10）/ `fillRect`（14）/ `strokeRect`（3）/ `fillRoundedRect`（4）/ `strokeRoundedRect`（4） | `circle`+`stroke` / `rect`+`fill` / `rect`+`stroke` / `roundRect`+`fill` / `roundRect`+`stroke` | **B** | `Graphics.ts:681/865/878/901`；`GraphicsContext.ts:606/622/732/752` |
| `Graphics.lineBetween(x1,y1,x2,y2)`（25） | `moveTo(x1,y1)` + `lineTo(x2,y2)` + `stroke()` | **B** | `Graphics.ts:928/975`；`GraphicsContext.ts:651/671` |
| `Graphics.beginPath/closePath/fillPath/strokePath`（19/3/3/7） | `beginPath()` / `closePath()` / `fill()` / `stroke()` | **B** | `Graphics.ts:581/799/461/517`；`GraphicsContext.ts:307/588/320/384` |
| `Graphics.fillGradientStyle`（6） | `fill({ fill: new FillGradient(...) })` | **B** | https://pixijs.download/v8.23.0/docs/scene.FillGradient.html ；`src/scene/graphics/shared/fill/FillGradient.ts` |
| `Graphics.fillPoints`（2）/ `strokePoints`（1） | `poly(points, close)` + `fill()`/`stroke()` | **B** | `Graphics.ts:1125`；`GraphicsContext.ts:769` |
| `Graphics.strokeEllipse`（2） | `ellipse(x,y,rx,ry)` + `stroke()` | **B** | `Graphics.ts:828`；`GraphicsContext.ts:606` |
| **`Graphics.clear()`（70）** | `Graphics.clear()` —— **语义不同** | **B** | `Graphics.ts:1746`；`GraphicsContext.ts:1069`（清 `instructions` + `_activePath` + 复位变换，**不清填充样式**；Phaser 侧 `clear()` 连已设的填充样式一起清，见 `src/world/__tests__/task-queued-badge.test.ts:60`） |
| `scene.add.container()`（17） | `new Container()` | **A** | https://pixijs.download/v8.23.0/docs/scene.Container.html ；`src/scene/container/Container.ts:655` |
| `container.add(...)` / `container.setDepth()`（33） | `addChild(...)` / `child.zIndex` + 父 `sortableChildren = true` | **B** | `Container.ts:983/1052/1071`；`src/scene/container/container-mixins/sortMixin.ts:26/50/87` |
| `scene.add.text()`（9） | `new Text({ text, style })` | **A** | https://pixijs.download/v8.23.0/docs/scene.Text.html ；`src/scene/text/Text.ts` |
| `Text.setText(str)`（14） | `text.text = str` | **A** | `src/scene/text/AbstractText.ts`（`text` setter） |
| `Text.setOrigin(x,y)`（24） | `text.anchor.set(x, y)` | **B** | `AbstractText.ts:252`（`_anchor: ObservablePoint`） |
| `Text.setFontSize(px)`（1） | `text.style.fontSize = px` | **B** | `AbstractText.ts:260`（`_style: TEXT_STYLE`） |
| `Text.setColor(c)`（2） | `text.style.fill = c` | **B** | `AbstractText.ts:260` |
| `scene.add.sprite()`（3）/ `scene.add.image()`（2） | `new Sprite(texture)` —— **Pixi v8 无 `Image` 类** | **A**（Sprite）/ **B**（Image→Sprite） | https://pixijs.download/v8.23.0/docs/scene.Sprite.html ；`src/scene/sprite/Sprite.ts`（v8.23.0 `src/scene/` 下无 `image` 包） |
| `sprite.setOrigin(x,y)`（24，含 Text） | `sprite.anchor.set(x,y)` | **B** | `src/scene/sprite/Sprite.ts` |
| `sprite.setTint(c)`（3） | `sprite.tint = c` | **A** | `src/scene/sprite/Sprite.ts` |
| `sprite.setFrame(name)`（1） | `sprite.texture = frames[name]` | **B** | `src/scene/sprite/Sprite.ts` |
| **`scene.add.circle()`（1）/ `add.ellipse()`（2）/ `add.rectangle()`（2）** —— Phaser 形状 GameObject | **未找到官方对应类**：v8 `src/scene/` 只有 `container/ graphics/ graphics-smooth/ layers/ mesh*/ particle-container/ sprite*/ text*/ view/`，**无 shape 包**。替代路线：`Graphics` 画形状（但失去"逐对象定位/着色/透明"）或自建形状封装 | **C** | 目录清单实测（`git grep` 等价：`api.github.com/repos/pixijs/pixijs/contents/src/scene?ref=v8.23.0`）；`src/maths/shapes/Rectangle.ts` 只是**数学矩形**，不是 GameObject |
| `go.setVisible(b)`（77） | `go.visible = b` | **A** | `Container.ts`（`visible` 属性） |
| `go.setPosition(x,y)`（27）/ `setScale`（13）/ `setAlpha`（20） | `go.position.set(x,y)` / `go.scale.set(s)` / `go.alpha = a` | **A** | `src/scene/container/Container.ts` |
| **`go.setScrollFactor(s)`（6）** | **未找到官方对应**：Pixi v8 无 scrollFactor 概念。替代：把对象放进"世界容器"，用容器 transform 实现相机 | **C** | v8.23.0 `src/scene/` 全树无 `scrollFactor`（源码级检索） |
| `go.destroy()` | `go.destroy({ children: true })` | **A** | `Container.ts` |

### 2.3 映射表 —— 场景 / 相机 / 补间 / 定时器 / 输入

| Phaser 3.90 API（引用数） | PixiJS v8.23.0 对应物 | 档 | 来源 |
|---|---|---|---|
| **`Phaser.Scene`（71 处类型引用）+ 生命周期 `init/create/update/preload`** | **未找到官方对应**：PixiJS v8 **没有场景管理器**（`src/scene/` 是"场景图"不是"游戏场景"）。替代：自建场景管理器（`Application.stage` 下的子容器 + 显式 `create/update` 调度） | **C** | v8.23.0 `src/scene/index.ts` 无 SceneManager；`src/scene/` 目录清单实测 |
| **`Phaser.Scenes.SceneManager.start/stop`（18）** | **未找到官方对应** → 自建（配合上一条） | **C** | 同上 |
| `Phaser.Scenes.Events.SHUTDOWN`（3） | 自建（自建场景管理器的生命周期钩子） | **C** | 同上 |
| **`Phaser.Cameras.Scene2D.Camera` / `cameras.main`（84 触碰点）** | **未找到官方对应**：v8.23.0 **无相机系统**（`src/scene/` 无 `camera` 包；`src/scene/mesh-perspective` 是透视网格，不是相机）。替代：自建相机（世界容器 transform + `worldView` 矩形计算） | **C** | v8.23.0 `src/` 全树无 `camera` 模块（源码树检索） |
| `camera.zoom` / `scrollX` / `scrollY` / `worldView` | 自建（世界容器 `scale`/`position` + `getBounds()` 算视口矩形） | **C** | 同上 |
| **`Phaser.Tweens.Tween` / `tweens.add` / `tweens.addCounter`（29）** | **未找到官方对应**：v8.23.0 **无补间系统**（npm 包 `lib/` 全树无 `class Tween` / `TweenManager`；`src/` 无 tween 包）。替代：自建补间器（需复刻 `addCounter` 的 `from/to/getValue/onUpdate/onComplete` + `'Cubic.Out'`/`'Cubic.easeInOut'` 缓动） | **C** | `grep -rl "class Tween\|TweenManager" lib/` → 无命中；v8.23.0 `src/` 树检索无 tween |
| **`Phaser.Time.TimerEvent` / `time.addEvent` / `time.delayedCall`（56）** | **未找到官方对应**：v8.23.0 无定时器系统。替代：`Ticker`（`https://pixijs.download/v8.23.0/docs/ticker.Ticker.html`）或 `setTimeout` + 生命周期清理 | **B** | `src/ticker/Ticker.ts` |
| `time.now`（15） | `performance.now()` 或 Ticker 的 `lastTime` | **A** | — |
| `Phaser.Input.Pointer`（12 类型引用） | `FederatedPointerEvent` | **A** | https://pixijs.download/v8.23.0/docs/events.FederatedPointerEvent.html ；`src/events/FederatedPointerEvent.ts:49` |
| `pointer.worldX/worldY` | `event.getLocalPosition(worldContainer)` | **B** | `src/events/FederatedEventTarget.ts:463` |
| `pointer.x/y`（屏幕坐标） | `event.global.x / event.global.y` | **B** | `src/events/FederatedEventTarget.ts:354` |
| `pointer.button` / `shiftKey` 等修饰键 | `event.button` / `event.shiftKey` / `ctrlKey` / `altKey` / `metaKey` | **A** | `src/events/FederatedMouseEvent.ts:53-71` |
| `input.on('pointerdown'/'pointermove'/'pointerup'/'pointerupoutside'/'wheel')`（8） | `app.stage.eventMode = 'static'` + `app.stage.hitArea` + `on('pointerdown', …)`；**`'pointerupoutside'` 无对应** → 需自建（监听 `pointerup` 后判定是否仍在画布内） | **B** | `src/events/EventsMixins.d.ts:21-53`（`eventMode` 取值） |
| **`input.keyboard.on('keydown-ESC')`（2）** | **未找到官方对应**：Pixi v8 无键盘插件（无 `KeyboardPlugin`）。替代：DOM `window` 的 `keydown` + `event.key === 'Escape'` 自建 | **C** | v8.23.0 `src/` 全树无 keyboard 插件 |
| `input.keyboard.on('keydown')`（2） | 同上（DOM 自建） | **C** | 同上 |

### 2.4 映射表 —— 加载 / 纹理 / 动画 / 生命周期 / 缩放

| Phaser 3.90 API | PixiJS v8.23.0 对应物 | 档 | 来源 |
|---|---|---|---|
| **`load.atlas(key, png, json)`（2）** | `Assets.load()` + **`Spritesheet`** —— ⚠ **schema 不兼容**：v8 的 `SpritesheetData.frames` 是**字典**（`Dict<SpritesheetFrameData>`，键=帧名），而本仓 atlas 是 **TexturePacker "array" 形态**（`frames` 是数组，每项带 `filename`）。`SpritesheetFrameData` 里**没有 `filename` 字段**。⇒ 必须写**格式适配层**（数组→字典，键取 `filename`） | **B** | `src/spritesheet/Spritesheet.ts:50-95`（`SpritesheetData`/`SpritesheetFrameData`）；`src/spritesheet/spritesheetAsset.ts`（`spritesheetAsset` 解析器）；本仓实测 `assets/fx/default/celebrate.json` |
| `load.json(key, url)`（1） | `Assets.load(url)` → JSON | **A** | https://pixijs.download/v8.23.0/docs/assets.Assets.html ；`src/assets/Assets.ts:282`（`AssetsClass`） |
| `load.start()` / `load.once(COMPLETE)` | `await Assets.load(...)` 的 Promise + `Assets.unload` | **A** | `src/assets/Assets.ts:1097` |
| **`textures.createCanvas(key,w,h)`（3）** | `new CanvasSource({ resource: canvas })` → `new Texture(source)`；**刷新语义不同**：Phaser `texture.refresh()` → v8 `texture.source.update()` | **B** | https://pixijs.download/v8.23.0/docs/rendering.CanvasSource.html ；`src/rendering/renderers/shared/texture/sources/CanvasSource.ts:33` |
| `texture.getContext()` / `texture.refresh()` | `CanvasSource.resource.getContext('2d')` / `source.update()` | **B** | 同上（`CanvasSource.resource`、`TextureSource.ts:550` `update()`） |
| `textures.exists(key)` / `textures.remove(key)` / `textures.get(key)` | `TextureCache.has(key)` / `texture.destroy(true)` / `TextureCache.get(key)` | **B** | `src/rendering/renderers/shared/texture/Texture.ts:155`（`Texture.from`）；`src/rendering/renderers/shared/texture/Texture.ts:234`（构造器） |
| `textures.setFilter(FilterMode.NEAREST)`（1） | `texture.source.scaleMode = 'nearest'` | **A** | https://pixijs.download/v8.23.0/docs/rendering.TextureSource.html ；`src/rendering/renderers/shared/texture/sources/TextureSource.ts:711-719` |
| `anims.create({key, frames, frameRate, repeat})`（2） | `new AnimatedSprite(textures)` + `animationSpeed` / `loop` | **B** | https://pixijs.download/v8.23.0/docs/scene.AnimatedSprite.html ；`src/scene/sprite-animated/AnimatedSprite.ts:293`（`animationSpeed`） |
| `Phaser.Game`（23） | `new Application()` + **`await app.init()`**（v8 起构造器参数已 deprecated，init 是异步） | **B** | https://pixijs.download/v8.23.0/docs/app.Application.html ；`src/app/Application.ts:224`（`deprecation(v8_0_0, 'Application constructor options are deprecated, please use Application.init() instead.')`）、`:248`（`init`） |
| `Phaser.AUTO`（8） | `preference: 'webgl' \| 'webgpu' \| 'canvas'` | **A** | `src/app/Application.ts:106` |
| **`Phaser.Scale.RESIZE`（7）+ `scale.width/height/gameSize`（24）** | `app.init({ resizeTo: … })` —— ⚠ **语义不同**：`resizeTo: window` 观察**窗口**；本仓战场是**嵌在 HUD 布局内**的宿主元素（`battlefieldHost`），必须用 `ResizeObserver` + `renderer.resize(w,h)` 自建 | **B** | `src/app/Application.ts:102`（`resizeTo: window`）；`src/app/Application.ts:418`（`this.emit('resize', …)`） |
| `Phaser.Core.Events.POST_RENDER`（8） | `renderer.runners.postrender.emit(options)` / `renderer.runners.render` | **B** | `src/rendering/renderers/shared/system/AbstractRenderer.ts:400-404` |
| `game.registry.get/set`（40） | **未找到官方对应**（Pixi 无全局键仓）→ 自建 `Map` 或直接用本仓既有 store | **B** | v8.23.0 `src/` 无 registry 模块 |
| `Phaser.Math.DegToRad`（4） | **未找到官方对应**：`degreesToRadians` **不存在于 pixi.js 8.23.0**（`grep -rl "degreesToRadians" lib/` → 无命中）→ 一行自建 `deg * Math.PI / 180` | **B** | npm 包 `pixi.js@8.23.0` `lib/` 全树检索无命中 |
| `Phaser.Geom.Rectangle`（1） | `Rectangle`（数学形状，非 GameObject） | **A** | https://pixijs.download/v8.23.0/docs/maths.Rectangle.html ；`src/maths/shapes/Rectangle.ts` |

### 2.5 汇总：档位分布

| 档 | 触碰点数（约） | 占比 | 说明 |
|---|---|---|---|
| **A · 直接对应** | ≈ 300 | 38% | 工厂改名、属性赋值、Pointer 事件类型 |
| **B · 需组合自建** | ≈ 290 | 37% | Graphics 保留模式、CanvasSource、atlas 适配、Ticker 定时器、resize、zIndex/scrollFactor 范式 |
| **C · 无对应需重构** | ≈ 200 | 25% | **场景管理器、相机、补间、形状 GameObject、键盘插件** 五大子系统 |

**结论**：**约四分之一的触碰点落在「PixiJS v8 核心没有、必须自己写」的子系统上**。这不是"换个 import 路径"的量级。

---

## 3. 风险清单

### 3.1 风险一：draw call 断批（OPINION 事实四）

**上游事实**（`OPINION.md` §1 事实四）：Phaser 逐对象 uniform 会断批 —— 官方 Dev Log 246 原文 *"WebGL is unable to batch together these sprites… it has to draw them between each call, as it needs to reset the uniform values."*；官方解法是属性化，量化差为 128 draw calls → 1。

**本仓的具体落点**（§1.4）：`unit-layer.ts:476` `node.body.setFillStyle(desaturate(...))` —— 每个单位的形状填充色都不同；`unit-layer.ts:481` `node.container.setAlpha(...)`。Phaser 3 的 `Arc`/`Ellipse` 是**独立形状 GameObject**，逐对象颜色走 uniform ⇒ **本来就断批**。

**迁移到 Pixi 的净效果**（两层，对冲）：

- ✅ **利好**：PixiJS v8.23.0 有 `BatchableGraphics`（`src/scene/graphics/shared/BatchableGraphics.ts`），Graphics 可进默认合批路径。
- ❌ **利空**：**Pixi v8 没有形状 GameObject**（§2.2）。要保住"逐对象定位/着色/透明"，只能**自建形状封装**（回到 Phaser 的对象模型 ⇒ 每对象一个独立可着色单元）⇒ 合批收益被模型重构成本直接对冲。
- ❌ **Pixi 侧断批仍然存在**：OPINION §1 事实一已核实 —— v8 合批以「同纹理集 + 同对象类型 + 同 blend mode」为单位，**对象类型交替就断批**。本仓 39 个 `add.graphics()` + 5 个形状 GameObject 交错排布（`unit-layer.ts` 的 rig 内层序：`thruster → body → face → head`），迁过去后**Graphics / Sprite / Text 交替**照样断批。

**净风险判定**：**换栈对 draw call 的净收益未经验证，方向不确定**。OPINION §1 事实一的另一条口径更关键：**Phaser 4 与 Pixi 的纹理上限同源**（都由 GPU 的 `MAX_TEXTURE_IMAGE_UNITS` 决定）⇒ **"Phaser 断批更严、Pixi 更松"这个换栈理由在本仓不成立**。

> ⚠️ 本节**没有真机 draw call 实测**。本机无 GPU（`/dev/dri` 不存在），且本单不做性能实测（§0.2 纪律 1）。此风险**必须在有 GPU 的机器上 A/B 才能定案**。

### 3.2 风险二：canvas / DOM UI 层与 Phaser 场景的耦合点

| # | 耦合点 | 位置 | 迁移影响 | 档 |
|---|---|---|---|---|
| C1 | 读 Phaser 画布的 `clientWidth/clientHeight` 当相机视口尺寸 | `src/app/main/main-entry.ts:2078-2080`（`battlefieldHost.querySelector('canvas')`） | 中 —— Pixi v8 同样产生 `app.canvas`，但挂载时序（`init()` 是异步）会改变「画布何时存在」 | B |
| C2 | `new Phaser.Game({ parent: battlefieldHost, scale: { mode: Phaser.Scale.RESIZE } })` | `main-entry.ts:2304-2314` | 中 —— Pixi 的 `init()` 不接受 `parent`，要自己 `appendChild(app.canvas)`；`resizeTo: window` **不适用**（战场嵌在 HUD 布局内，见 §2.4） | B |
| C3 | HUD 的 minimap / growth-chart / battle-report 是**独立的 canvas 2D**，与 Phaser 画布并列 | `src/hud/components/minimap/minimap.ts`、`growth-chart.ts`、`battle-report.ts` | 低 —— 与渲染栈无关，但共处同一 DOM，迁移后要复查 z-index 与 pointer 事件互斥 | A |
| C4 | HUD ↔ 战场的**架构边界**（HUD 只认识 core） | `src/world/bridge/bus-adapter.ts` 的 `WorldScenePort`；铁律断言 `src/hud/__tests__/onboarding-appearance.test.ts:514-525` | **低（利好）** —— 边界已就位，HUD/core 零改动；只需把断言里的 `from 'phaser'` 改成 `from 'pixi.js'` | A |
| C5 | 向导屏 shadow DOM 宿主里跑**独立的迷你 Phaser 实例** | `src/app/services/appearance-preview-game.ts`（`new Phaser.Game` + `parent: host`） | 中 —— 迁移后要在 shadow DOM 里再起一个 Pixi `Application`（v8 有 `DOMAdapter`，但 shadow root 的挂载/销毁时序要重测） | B |
| C6 | e2e 验收桩把 `phaser` 模块整体换成最小桩 | `e2e-tests/m1-instance-switch/phaser-stub.ts`（含 `events`/`registry`/`cameras.main` 三处**有行为**的实现） | 中 —— 桩要整体重写；Pixi 在 node 下同样起不来（无 window/canvas/GL） | B |
| C7 | Vite 预打包 / 分块与 Phaser 的 JSON 解析假设 | `vite.config.ts:427`（`manualChunks`）、`:440`（`optimizeDeps.include`）、`:145-196`（注释明写 *"Phaser 的 JSONFile 解析 HTML 抛 `Unexpected token '<'`*，会连带打断整个游戏循环 ⇒ 清单接口必须回真 404"） | 中 —— **这段中间件逻辑的注释依据（Phaser 解析器行为）在换栈后失效**，须重新判定 Pixi `Assets.load` 对非 JSON 响应的报错形态，否则素材缺失会从"解析炸掉"变成"静默挂起" | B |
| C8 | `Phaser.Core.Events.POST_RENDER` 承担「首次帧补发 WorldState」的握手职责 | `main-entry.ts:2619-2624`；`fx-asset-scene.ts` 文件头详述了这条依赖 | 中 —— 换栈后首帧握手点要重新挂（`renderer.runners.postrender`），且**时序**（Pixi `init()` 异步 + `Assets.load` 异步）会变 | B |

### 3.3 风险三：world-sync 协议（`ws://world-sync`）对渲染栈的假设

**协议本体**：`src/stratix-gateway/api/websocket/world-sync/protocol.ts`（967 行），纯 JSON over WebSocket。

| 观察 | 证据 | 结论 |
|---|---|---|
| 协议**不含任何渲染栈语义** | 全文件检索 `camera\|canvas\|phaser\|render\|viewport\|zoom` 只命中**视图事件名**，无渲染器耦合 | ✅ **协议层零改动** |
| 视图事件与真相态是分离的 | `protocol.ts:195-196`：*"纯视图事件（camera.moved / replay.beat / fx.sound / unit.bubble …）是本机表现，service 不需要 —— 上行只会拿视图态污染真相"* | ✅ 渲染栈替换不破坏该分层 |
| 相机语义事件**有 5 类** | `camera.overview` / `camera.exit-overview` / `camera.viewmode` / `camera.moved` / `camera.center` / `camera.shake`（`protocol.ts:286-292, 307-313`） | ⚠ **产生方与消费方都要改**：产生方 = 战场场景（自建相机后），消费方 = HUD minimap 的视野框（`main-entry.ts:2085-2093` `minimapViewportRect`）。**事件名与载荷形状不用改** ⇒ 协议不变 |
| 协议里有**带宽假设** | `protocol.ts:196`：*"camera.moved 每 120ms 一条，纯烧带宽"* | ⚠ **自建相机必须复刻 120ms 节流口径**，否则上行量会撞协议假设 |
| 并行栈期会有**两路相机事件** | 场景切换是"停一个起另一个"（`scene-switch.ts:44-49`），A/B 对比时若两栈同场 | ⚠ 并行栈方案需要给相机事件加**来源标记**，否则 HUD 会收到两路 `camera.moved`（§5.2 B 阶段的具体代价） |

**净判定**：**协议层风险低**，但"相机事件的产生方"是迁移的必经之路，且**节流口径必须复刻**。

### 3.4 风险四：`src/world/__tests__/` 场景行为测试对 Phaser API 的依赖面

**依赖面规模**：

```bash
$ git grep -l "from ['\"]phaser" -- src/ | grep __tests__ | wc -l
6            # 直接 import
$ git grep -l "jest.mock('phaser'" -- src/ | wc -l
17           # 桩整个换掉
$ git grep -l "phaser" -- src/world/__tests__/ src/world/objects/__tests__/ src/hud/__tests__/ | wc -l
28           # 含 "phaser" 字样（含注释）
```

**依赖的性质 —— 不是改名，是语义复刻**：

| 假件 | 位置 | 复刻的 Phaser 语义 | 迁移后是否仍成立 |
|---|---|---|---|
| `FakeGraphics` | `src/world/__tests__/task-queued-badge.test.ts:32-73` | `fillStyle` 记录 = "此刻画在这个 graphic 上的东西"；`clear()` **连已设的填充样式一起清**（"同 Phaser 的命令缓冲"，见 `:33` 与 `:60`） | ❌ **不成立** —— v8 `GraphicsContext.clear()`（`GraphicsContext.ts:1069`）只清 `instructions` + `_activePath` + 复位变换，**填充样式随每次 `fill()` 记进指令**，不被清。⇒ 假件与断言都要重写 |
| `FakeText` | 同文件 `:75-101` | `setText` 流水 + "文案没变就不许重写"（纹理级开销）；`setFontSize` 只在跨字号时调用 | ⚠ 部分成立（Pixi 侧同样应做判重），但 API 形态变（`style.fontSize` 赋值） |
| `FakeContainer` | 同文件 `:103+` | `setName` / `setDepth` / `setVisible` / `setAlpha` | ⚠ `setDepth` → `zIndex` + `sortableChildren` ⇒ **排序语义要另立断言** |
| `FakeSceneManager` | `src/world/__tests__/scene-switch.test.ts:76-92` | 记录 `start/stop` 调用；断言 `fxScene.load.atlas` 的调用（`:144`） | ❌ 场景管理器自建后调用面变；`load.atlas` → `Assets.load` |
| `FakeCamera` | `src/world/__tests__/battlefield-initial-camera.test.ts:59`、`battlefield-state-refresh.test.ts:71` | 带真数字的相机：`scrollX/scrollY/width/height/zoom` | ❌ 自建相机后字段名/语义要重新定 |
| `FakeScene` | `src/world/__tests__/replay-playback-control.test.ts:60-97` | 最小场景面（`add` / `tweens.addCounter` / `registry`） | ❌ 补间器自建后要重做 |
| `jest.mock('phaser', () => ({ __esModule: true, default: {} }))` | `task-queued-badge.test.ts:18`、`project-overview-layer.test.ts:5` | 整个 Phaser 换空对象 | ⚠ 换成 `pixi.js` 空对象即可，但导入的模块要跟着换 |

**净判定**：**这是迁移中最容易被低估的一块**。6 个直接依赖的测试文件（4,003 行）里，**至少 3 个（`task-queued-badge` / `scene-switch` / `camera-overview`）的断言前提会因语义差异失效**，必须**重判断言**，不是改个 import。

### 3.5 风险五（本单补充）：素材 atlas 格式不兼容

**实测**：本仓 atlas（`assets/fx/default/*.json`）是 **TexturePacker "array" 形态** —— `frames` 是数组、每项带 `filename`。
**Pixi v8.23.0**：`SpritesheetData.frames` 是 **`Dict<SpritesheetFrameData>`**（键 = 帧名），且 `SpritesheetFrameData` **没有 `filename` 字段**（`src/spritesheet/Spritesheet.ts:50-95`）。
⇒ **必须写格式适配层**（数组 → 字典，键取 `filename`），并核对帧名与 `spriteFxFrameNames()` 推导的 `"<prefix> <序号>"` 是否一致。
**风险档**：B（工作量小，但**卡住整条特效管线**，且是"不写代码就发现不了"的那种）。

---

## 4. 成本估算

### 4.1 估算口径

三层成本模型（本单自定，写明以便复核）：

| 层 | 单价 | 适用 |
|---|---|---|
| **机械替换** | 0.03 人日/触碰点 | 档 A：改名、类型、参数顺序、编译修 |
| **组合自建** | 0.25 人日/触碰点 | 档 B：新封装 + 改调用点 + 局部单测 |
| **无对应重构** | 0.6 人日/触碰点 **+ 子系统固定 6–12 人日** | 档 C：设计 + 实现 + 单测 + 回归 |
| **验证回归** | 模块人日 × 0.25 | 全量 jest + 真机冒烟 + A/B 截图比对 + 文档/门禁同步 |

**人日定义**：1 人日 = 1 人天 = 8 小时。

### 4.2 分模块人日

| ID | 模块 | 文件 | 行 | 触碰点 | 档位构成 | 机械 | 结构 | 回归 | **人日** |
|---|---|---|---|---|---|---|---|---|---|
| **M1** | `world/objects` 运行时 | 15 | 6,471 | ~640 | Graphics 177 + clear/save 58 + 工厂 60 + setter 218 + 补间 21 + 定时 39 + 相机 47 + 纹理 15 + 动画 2 | 18 | ① **形状 GameObject 自建**（每单位 5 个可独立定位/着色/透明的形状，Phaser 模型移植）**8**<br>② **Graphics 即时→保留模式重画语义**（调用顺序反转、`clear()` 语义差、渐变填充）**4** | 7.5 | **37.5** |
| **M2** | `world/scenes` | 4 | 2,740 | 83 | 场景管理 13 + 相机 7 + 定时 15 + 输入 17 + 加载 6 + 缩放 10 + registry 7 | 2.5 | ① **场景管理器**（start/stop 互斥 + scene data 通道 + SHUTDOWN + 常驻场景）**8**<br>② **相机**（scroll/zoom/worldView/pan/shake/follow/overshoot）**8**<br>③ **补间器**（`addCounter` + `Cubic.Out`/`Cubic.easeInOut` + `remove`/`onUpdate`/`onComplete`）**6**<br>④ **定时器**（`delayedCall`/`addEvent` + 生命周期清理）**3**<br>⑤ **输入层**（`keydown-ESC` 专属事件 + `pointerupoutside` + wheel + 修饰键）**4**<br>⑥ **POST_RENDER 首帧握手** **1** | 8 | **40.5** |
| **M3** | 加载与素材管线（`fx-asset-scene` / `code-fx-layer` / `appearance-preview-game` / `unit-layer` 纹理段） | 4 | ~800 | 31 | 纹理 23 + 加载 6 + 动画 2 | 1 | ① **atlas 适配层**（array→dict + 帧名映射核对）**3**<br>② **CanvasTexture → CanvasSource**（`getContext`/`refresh`→`source.update()`）**4**<br>③ **`setFilter(NEAREST)` → `source.scaleMode`** 0.5<br>④ **`anims.create` → `AnimatedSprite`** 2<br>⑤ **"战场不等素材"语义复刻**（Pixi 无场景，`Assets.load` 是全局 Promise，需自建加载调度）**3** | 4 | **17.5** |
| **M4** | `app/main` 组合根 + `app/dev` + `world/dev` | 9 | 4,328 | ~66 | `Phaser.Game` 23 + registry 11 + scale 2 + dev 场景 ~30 | 2 | ① **`new Phaser.Game` → `await app.init()`**（**异步化** → 现有同步启动链要改）**5**<br>② **`game.scene.start/stop` 接线** 2<br>③ **POST_RENDER → `renderer.runners.postrender`** 1<br>④ **6 个 dev 入口场景迁移** 3 | 3 | **16** |
| **M5** | 测试（27 个：`jest.mock('phaser')` 17 个 + 仅字面量 10 个；不含 M7 的 HUD 文件） | 27 | ~3,473 | — | 假件重写 + 语义断言改写 | — | ① **`FakeGraphics` 语义重判**（`clear()` 不清样式 ⇒ 断言要改）**6**<br>② **`FakeScene`/`FakeSceneManager`/`FakeCamera`**（3 个文件）**6**<br>③ **其余 12 个 `jest.mock('phaser')` 文件**（×0.4）**4.8**<br>④ **其余 10 个仅字面量文件**（×0.2）**2.0** | 3 | **21.8** |
| **M6** | e2e 桩（`phaser-stub.ts` + `play-layer/harness.ts`） | 2 | — | — | 桩整体重写（含 `events`/`registry`/`cameras.main` 三处有行为实现） | — | 4 | 1 | **5** |
| **M7** | HUD 铁律断言 | 1 | 530 | — | `from 'phaser'` 正则 → `from 'pixi.js'` | — | 0.3 | 0.1 | **0.5** |
| | **合计** | **35 运行时 + 28 测试 + 2 e2e** | **17,719（运行时 35 文件）** | | | **23.5** | **88.6** | **26.6** | **≈ 139** |

### 4.3 汇总与敏感度

| 口径 | 人日 | 折算（1 人月 = 20 人日） |
|---|---|---|
| **一次性全量迁移（方案 C）** | **≈ 139** | **≈ 7.0 人月** |
| + 15% 缓冲（PM / 协调 / 意外 / 文档 / 门禁同步） | ≈ 160 | ≈ 8.0 人月 |
| + 并行双栈共存期的构建与 CI 双跑 | +5 | +0.25 人月 |
| **全量迁移的现实总量** | **≈ 165** | **≈ 8.3 人月** |

**敏感度**（哪一项估错会最伤）：

| 变量 | 乐观 | 悲观 | 影响 |
|---|---|---|---|
| Graphics 保留模式迁移的**保真度**（M1 的 12 人日结构项） | 截图比对一次过，8 人日 | 每处图形都要人工微调，25 人日 | **±17 人日**（最大变量） |
| 形状 GameObject 自建的深度（M1/M2） | 用 `Graphics` 画形状、放弃逐对象着色（产品可接受）→ 4 人日 | 必须保真 ⇒ 8 人日 | ±4 人日 |
| 相机 / 补间自建的正确性（M2） | 复用既有 `camera-math` / `camera-nav` 纯逻辑层（仓内已有）→ 省 6 人日 | 纯逻辑层与 Phaser 相机耦合深 → 加 8 人日 | ±7 人日 |
| 测试语义重判（M5） | 6 人日 | 30 人日（断言大面积改写） | ±12 人日 |
| **结论** | | | **总区间 ≈ 120 – 190 人日** |

> **注**：`src/world/camera/camera-math.ts`、`camera-nav.ts`、`src/world/motion.ts` 是**渲染无关的纯逻辑层**，迁移时可复用 —— 这是本仓的一个有利条件，但它只降低 M2 的成本，不改变 M1/M2 的结构项判断。

---

## 5. 迁移路线图

### 5.1 方案 A · 渐进替换（逐模块换，Phaser 与 Pixi 长期共存于同一进程）

| 阶段 | 内容 | 人日 | 交付物 |
|---|---|---|---|
| A0 前置 | 抽渲染无关层（`camera-math`/`camera-nav`/`motion`/`bus-adapter` 的接口加固），为双栈留缝 | 2 | 渲染无关边界清单 |
| A1 基础设施 | 自建 5 个子系统：场景管理器 / 相机 / 补间 / 定时器 / 形状封装 | 25 | 可复用自建层 + 单测 |
| A2 图元层 | 迁 `world/objects`（15 文件，M1） | 37.5 | Pixi 战场图元层 |
| A3 场景层 | 迁 `world/scenes`（4 文件，M2） | 40.5 | Pixi 战场/大厅场景 |
| A4 素材管线 | 迁 atlas / CanvasTexture / 动画（M3） | 17.5 | Pixi 素材层 |
| A5 组合根 | 迁 `main-entry` + dev 入口（M4） | 16 | 新启动链 |
| A6 测试 | 27 个测试文件 + 2 个 e2e 桩 + HUD 断言（M5/M6/M7） | 27.3 | 全绿测试树 |
| A7 共存期 | 双栈同仓、构建/依赖/CI 双跑、Phaser 删除前的稳定期 | 5 | 依赖收敛记录 |
| **合计** | | **≈ 171** | **≈ 8.5 人月** |

**优点**：每阶段可独立验证、可独立回滚。
**缺点**：**A1 的 25 人日自建层是纯沉没成本**（若中途叫停，这 25 人日不会产生任何可见收益）；双栈共存期 Phaser 不能删 ⇒ **产物体积不降反升**（`phaser.min.js` 1,196,122 B + `pixi.min.js` 912,519 B，**合计 +912 KB**）；两套输入/事件/资产/主循环并存的 bug 面翻倍。

### 5.2 方案 B · 并行栈（Pixi 与 Phaser 同场并存，先做可比的探针，再决定）

| 阶段 | 内容 | 人日 | 交付物 |
|---|---|---|---|
| B0 基线冻结 | 找一台有 `/dev/dri` 的机器；给**现有战场场景**录一份 draw call / p95 / 截图基线（**现在完全没有** —— spike 测的是假想场景，不是本仓场景） | 10 | 真机基线数据集 + A/B harness（Phaser 侧） |
| B1 Pixi 最小复刻 | 用 Pixi v8 复刻 `unit-layer` 的单位节点（25 个显示对象/单位）+ 一个最小相机 + 自建补间；**不碰生产 `src/`**，走独立目录 | 25 | Pixi 侧单位节点实现 + 截图 |
| B2 同场 A/B | 同 fixture、同视口、同单位数：对比 draw call / p95 / 帧时间 / **截图像素差**；顺带实测三项最大不确定性（§6.2） | 15 | A/B 对比报告 |
| B3 决策复核 | 用 B2 的实测数据回填 §6.1 的 go/no-go 判据，出结论 | 3 | 决策纪要 |
| **合计** | | **≈ 53** | **≈ 2.7 人月** |

**关键性质**：**B 阶段结束时你还没有迁移任何东西，但已经把 ≈140 人日的投资决策变成了 53 人日的事实。** 若 B2 结论是"迁移无收益"（很可能，见 §6.2），则总成本 = 53 人日而不是 165 人日；若结论是"迁移有显著收益"，B1 的自建层与单位节点实现**可直接复用到 A1/A2**（不浪费）。

**B 的两个额外代价（诚实记录）**：
1. **相机事件双发** —— 并行栈同场时 HUD 会收到两路 `camera.moved`（§3.3），需要给视图事件加来源标记，约 1–2 人日（已含在 B1）。
2. **构建与依赖双跑** —— `vite.config.ts` 要同时预打包两套渲染栈（约 0.5 人日，已含）。

### 5.3 方案 C · 大爆炸（一次性全量替换）

| 阶段 | 内容 | 人日 |
|---|---|---|
| C1 全量重写 | §4.2 的 M1–M7 全部 | 139 |
| C2 双跑验证 | 全量 jest + 真机冒烟 + 视觉回归 + 性能对照 | 15 |
| C3 缓冲 | PM / 协调 / 意外 | 10 |
| **合计** | | **≈ 165（8.3 人月）** |

**优点**：无并存期，无双栈 bug 面，产出干净。
**缺点**：**165 人日内零增量交付**；回滚成本 = 另一个 139 人日；期间无法对渲染问题做小步验证；且方案 C 建立在"迁移一定划算"这个**尚未验证**的前提上。

### 5.4 推荐：**方案 B（并行栈探针）先行，随后按实测结果二选一**

**理由（四条）**：

1. **迁移成本的 80% 风险是"保真度"问题，不是"API 名字"问题，而保真度只有画面对比能回答。** §6.2 的三个最大不确定性全部是 B2 一次性可验的。
2. **本机答不了性能问题。** `spike-report/REPORT.md` §5 记录本机 `/dev/dri` 不存在、WebGL 全跑 ANGLE-SwiftShader 软件光栅；因此"B 档更好"是方向性结论，**"stacking 91.9ms 是否真破 66ms"本机判定不了**。迁移"是否更快"这个问题，**必须**在有 GPU 的机器上用同一场景 A/B 回答 —— 这正是方案 B 的形态。
3. **方案 B 的产物即使不迁移也有独立价值。** 它把"未来要不要上 10 万草叶 / HD-2D 打光"（`spike-report` §4 的推荐方向，档 B = **嵌入 WebGL 渲染层**）从"换栈"降级为"给需要的场景加一层"。若 B2 证明"现有场景迁移无收益、但新场景需要 WebGL 能力"，正确答案是**只做档 B 的局部 WebGL 层**，而不是全量换栈 —— 那个方案的成本是 53 人日量级，不是 165。
4. **§6.1 的 go 判据里，"有 GPU 复测能力"与"确定的高负载场景"两条，方案 B 恰好就是用来生产这两条证据的。** 先跑 B 再判 go/no-go，是唯一不违反判据的执行顺序。

**若 owner 拒绝方案 B**（例如不愿再投 53 人日），则**建议直接 no-go**（§6.1 的 no-go 充分条件第 1 条成立：无 GPU 复测能力 ⇒ 迁移理由无法被验证），而不是启动方案 A/C —— 在无法验证收益的前提下投入 165 人日，是本仓当前证据条件下最差的选择。

---

## 6. 决策建议

### 6.1 go / no-go 判据清单

#### 6.1.1 go 的必要条件（**全部**满足才开工全量迁移）

| # | 判据 | 为什么是必要条件 | 当前状态 |
|---|---|---|---|
| **G1** | 在**有 GPU 的机器**上，同场景 A/B 的 **Pixi 版 p95 帧时间 ≤ Phaser 版**，且 draw call 不高于 Phaser 版 | 本仓全部性能数据来自软件光栅（`spike-report` §5）；且 OPINION 事实四/§1 事实一已核实**两引擎纹理上限同源**（GPU 决定）⇒ "Pixi 合批更好"目前只是理论 | ❌ 未验证（无 GPU 数据） |
| **G2** | 业务上**已确定**要做 `spike-report` §3 的三难点之一（10 万级草叶风场 / HD-2D 打光 / 大规模 stacking） | 现有场景是"数十单位 + 数十建筑"，**没有这些负载**；`spike-report` §3 测的是假想场景。⇒ 迁移对**现有**场景拿不到任何可测收益 | ❌ 未见排期 |
| **G3** | 有一个**已定的、可验收的渲染层抽象边界**，让战场能在 Phaser / Pixi 之间切换，且 HUD 不受影响 | 本仓已有雏形（`WorldScenePort`），但需把它升格为契约并加守卫 | ⚠ 已有雏形，未升格 |
| **G4** | owner 接受 **≈165 人日 / 8.3 人月**的不可逆投入 + **双栈并存期**（产物体积 **+912 KB** min bundle、两套输入/事件/资产/主循环） | §4.3 的估算是区间不是点估（120–190 人日） | ❌ 待 owner 确认 |
| **G5** | **WebGPU 是硬需求** | Pixi v8 支持 `preference: 'webgpu'`（`src/app/Application.ts:106`）；Phaser 4.3.0 全仓无 webgpu 路径（OPINION §6.2 一致项：检索命中 0）⇒ 若只要 WebGPU，Pixi 是唯一选项 | ❌ 未见需求 |

#### 6.1.2 no-go 的充分条件（**任一**成立即不启动全量迁移）

| # | 条件 | 推理 |
|---|---|---|
| **N1** | G1 或 G2 不成立 | 收益无法验证 + 收益场景不存在 ⇒ 165 人日换不到可测回报 |
| **N2** | owner 的真实诉求是"渲染性能"而非"技术栈现代化"，而实测显示现有场景不是瓶颈 | 那应该做的是局部优化（合批顺序、材质、裁剪），不是换栈 |
| **N3** | 团队规模撑不住 8 人月的不可逆投入（单人承担 ⇒ 无 A/B 验证能力 ⇒ 落入 N1） | 无验证能力的迁移 = 赌 |
| **N4** | 未来 6 个月有明确的增量交付排期，且渲染栈不是瓶颈 | 迁移会吃掉 6 个月的交付能力；`spike-report` §4 的建议方向是"不启动档 C（整框架替换）" |
| **N5** | 期望靠"迁移后自动更快"来立项 | 两引擎的纹理/合批上限同源（OPINION §1 事实一 + 事实四），"自动更快"没有机制支撑 |

### 6.2 最大的三个不确定性

| # | 不确定性 | 为何最大 | 谁能回答 | 成本 |
|---|---|---|---|---|
| **U1** | **Graphics 即时模式 → 保留模式的迁移保真度** | 192 处 Graphics 调用点全部要改调用顺序与语义。**Phaser 的 `Graphics.clear()` 会连带清掉已设的填充样式**（仓内测试假件就是这么实现的 —— `src/world/__tests__/task-queued-badge.test.ts:60` 原文："与 Phaser Graphics.clear() 同义：命令缓冲清空 —— 此前画的图形与设过的填充样式全都不算数了"），而 **Pixi v8 的 `GraphicsContext.clear()`（`src/scene/graphics/shared/GraphicsContext.ts:1069`）只清 `instructions` + `_activePath` + 复位变换，填充样式是随每次 `fill()` 记进指令的**。⇒ "图形长得一样"这件事**类型系统保证不了**，只能靠截图比对 | **方案 B2** | ≈ 0（已在 B 内） |
| **U2** | **draw call 会不会变差（净收益方向）** | 两层对冲（§3.1）：利好是 v8 有 `BatchableGraphics` 可进默认合批；利空是 v8 **无形状 GameObject** ⇒ 要保住逐对象着色就得自建封装（回到 Phaser 的模型）。且 **Pixi 侧的断批条件（对象类型交替）依然成立** —— 本仓 rig 内层序是 `thruster → body → face → head`（Graphics/Sprite/Text 交错）。⇒ 净收益**方向未知** | **方案 B2** | ≈ 0（已在 B 内） |
| **U3** | **素材 atlas 的 schema 适配** | 本仓 atlas 是 **TexturePacker "array" 形态**（`frames` 是数组、每项带 `filename`），而 **Pixi v8 的 `SpritesheetData.frames` 是字典（键=帧名）且 `SpritesheetFrameData` 没有 `filename` 字段**（`src/spritesheet/Spritesheet.ts:50-95`）⇒ 必须写适配层，并核对帧名与 `spriteFxFrameNames()` 推导的 `"<prefix> <序号>"` 是否一致。**这是"不写代码就发现不了"的典型卡点** | **方案 B1**（可低成本证伪） | ≈ 1–3 |

> **诚实边界**：以上三个不确定性**本单均未实测**。U1/U2 需要真机 A/B，U3 需要读本仓 atlas 生成器的输出格式（本单已确认样本格式，但未验证 6 张 sheet + 变体 sheet 的全量一致性）。

### 6.3 建议 owner 下一步做什么

**按优先级：**

1. **批准方案 B 的最小探针（≈53 人日），但拆成两段独立审批**：
   - **B0（≤10 人日）—— 先做这个，不需要任何渲染决策。**
     ① 找一台有 `/dev/dri` 的机器（这是**唯一的前置条件**，本机跑不出可信结论）；
     ② 给**现有战场场景**录一份 draw call / p95 / 截图基线（**这条数据现在完全不存在** —— `spike-report` 测的是假想场景，不是本仓场景）；
     ③ 搭好同 fixture、同视口的 A/B harness（Phaser 侧）。
     **B0 的产出（基线数据）本身就有价值**：它能回答"现有场景到底是不是瓶颈"，而这是 N1/N2 两条 no-go 判据的直接输入。
   - **B1+B2（≤40 人日）—— 在 B0 的数据出来后再批。** 若 B0 显示现有场景离 66ms 预算还很远，**U1/U2 就没有复测的紧迫性**，可把 B1/B2 推迟到真有高负载场景排期时再做（省 40 人日）。
2. **把 §6.1 的判据写进决策记录**，让"是否迁移"由**判据触发**而不是由"Phaser 老了 / Pixi 更流行"触发。当前 5 条 go 判据里 **G1–G5 全部未满足** ⇒ 按本单的证据，**当前状态是 no-go**（不是 go、不是待定）。
3. **如果 owner 真正想要的是"渲染性能"而不是"换栈"**：按 `spike-report` §4 的推荐方向走**档 B 的局部路线** —— 只给需要的场景加一层 WebGL 渲染层，而不是整栈替换。这条路的成本是 B 方案量级（≈53 人日）而不是全量迁移量级（≈165 人日），且与 Phaser 3.90 可共存（Phaser 本身也可承载 WebGL 层）。
4. **顺手做一件低成本的架构加固（≈2 人日，可与 B0 并行）**：把 `src/world/bridge/bus-adapter.ts` 的 `WorldScenePort` 升格为**显式的渲染层端口契约**并加守卫测试。这样无论最终走不走迁移，world↔core 的边界都会被钉死，HUD 的"只认识 core"铁律（`src/hud/__tests__/onboarding-appearance.test.ts:514-525`）也顺势覆盖到"world 不认识渲染引擎"。

---

## 附 A · 复算命令（全部在 worktree 根目录执行）

```bash
# §1.1 引用规模
git grep -l "from ['\"]phaser" -- src/ | wc -l          # 35
git grep -l "from ['\"]phaser" | wc -l                   # 46
git grep -l -i "phaser" -- src/ | wc -l                 # 239
git grep -l -i "phaser" | wc -l                          # 572

# §1.2 模块分组
git grep -l "from ['\"]phaser" -- src/ | sed 's|/[^/]*$||' | sort | uniq -c | sort -rn

# §1.3 Graphics API（限 35 个 import 文件）
git grep -l "from ['\"]phaser" -- src/ > /tmp/ph35.txt
for m in fillStyle lineStyle fillCircle fillRect lineBetween beginPath strokePath; do
  printf "%-16s %s\n" "$m" "$(xargs grep -oh "\.$m\b" < /tmp/ph35.txt | wc -l)"
done

# §3.4 测试依赖面
git grep -l "from ['\"]phaser" -- src/ | grep __tests__ | wc -l    # 6
git grep -l "jest.mock('phaser'" -- src/ | wc -l                   # 17
git grep -l "phaser" -- src/world/__tests__/ src/world/objects/__tests__/ src/hud/__tests__/ | wc -l  # 28

# §1.5 atlas schema
head -c 300 assets/fx/default/celebrate.json
```

## 附 B · 一手来源清单（2026-12-17 访问）

**PixiJS v8.23.0 官方文档**（`https://pixijs.download/v8.23.0/docs/…`）：

`scene.Graphics.html` · `scene.Container.html` · `scene.Sprite.html` · `scene.Text.html` · `scene.AnimatedSprite.html` · `scene.Mesh.html` · `scene.FillGradient.html` · `app.Application.html` · `assets.Assets.html` · `assets.Spritesheet.html` · `events.FederatedPointerEvent.html` · `ticker.Ticker.html` · `maths.Rectangle.html` · `rendering.TextureSource.html` · `rendering.CanvasSource.html` · `rendering.Renderer.html` · `core-concepts-7.html`（Performance Tips） · `scene-15.html`（Mesh 指南）

**PixiJS v8.23.0 上游源码**（`https://raw.githubusercontent.com/pixijs/pixijs/v8.23.0/…`）：

`src/scene/graphics/shared/Graphics.ts` · `src/scene/graphics/shared/GraphicsContext.ts` · `src/scene/graphics/shared/BatchableGraphics.ts` · `src/scene/graphics/shared/fill/FillGradient.ts` · `src/scene/container/Container.ts` · `src/scene/container/container-mixins/sortMixin.ts` · `src/scene/text/Text.ts` · `src/scene/text/AbstractText.ts` · `src/scene/sprite/Sprite.ts` · `src/scene/sprite-animated/AnimatedSprite.ts` · `src/app/Application.ts` · `src/assets/Assets.ts` · `src/spritesheet/Spritesheet.ts` · `src/spritesheet/spritesheetAsset.ts` · `src/events/FederatedPointerEvent.ts` · `src/events/FederatedMouseEvent.ts` · `src/events/FederatedEvent.ts` · `src/events/FederatedEventTarget.ts` · `src/events/EventsMixins.d.ts` · `src/ticker/Ticker.ts` · `src/maths/shapes/Rectangle.ts` · `src/rendering/renderers/shared/texture/Texture.ts` · `src/rendering/renderers/shared/texture/sources/TextureSource.ts` · `src/rendering/renderers/shared/texture/sources/CanvasSource.ts` · `src/rendering/renderers/shared/system/AbstractRenderer.ts` · `src/scene/mesh/shared/Mesh.ts`

**Phaser 侧**：`https://phaser.io/devlogs/246`（OPINION §4 已逐字核对）· `https://phaser.io/tutorials/phaser-4-rendering-concepts` · `https://phaser.io/news/2026/12/phaser-v4-3-0-arrakis-released`（OPINION §4.2）

**npm 元数据**：`pixi.js@8.23.0`（`dist/pixi.min.js` = 912,519 B）· `phaser@3.90.0`（本地 `node_modules/phaser/dist/phaser.min.js` = 1,196,122 B）

---

## 附 C · 自验

```bash
$ test -f reports/design/phaser-pixi-migration/ASSESSMENT.md && \
  test "$(grep -c '^## ' reports/design/phaser-pixi-migration/ASSESSMENT.md)" -ge 6 && echo OK
OK
$ grep -c '^## ' reports/design/phaser-pixi-migration/ASSESSMENT.md
10
```

（10 个二级标题：0 开工基线与调研纪律 / 1 现状盘点 / 2 API 映射表 / 3 风险清单 / 4 成本估算 / 5 迁移路线图 / 6 决策建议 / 附 A 复算命令 / 附 B 一手来源清单 / 附 C 自验 —— **任务要求的六节齐备且顺序一致**。）

**本单的写范围**：仅 `reports/design/phaser-pixi-migration/ASSESSMENT.md`（本文件）。未改 `src/`、测试、配置、`package.json`、未加依赖、未 commit、未 push。
