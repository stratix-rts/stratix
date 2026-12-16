# 渲染栈迁移成本评估：Phaser 3.90 现状盘点 × 双路线量级

- 任务：task_1797443968698_11（mission_1797443956105_4，织云）
- 基线：`origin/master`（快照 `93d1a5f9`）
- 性质：**纯研究、零代码改动**。本单不写 `src/`、不写 `package.json`、不切分支、不 push。

## 0. 开工基线

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797443968698_11/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797443968698_11
```

本单所有命令均在本目录执行；除 harness 快照 commit 外不执行任何 commit/push，未写主检出。

---

## 1. 权威输入与本单的引用纪律

| 文件 | 角色 | 本单引用口径 |
|---|---|---|
| `reports/design/spike-report/REPORT.md`（砚青 spike） | **上限实测**：三难点 × 四档 | §2 现状路径 / §3 实测数据 / §4 四档对比 / §5 环境限制 / §6 开源调研 |
| `reports/design/render-review-independent/OPINION.md`（观澜独立复核） | **一致性复核 + 落地约束** | §1 事实一 / §2 事实二 / §3 事实三 / §4 事实四 / §5 事实五 / §6 一致分歧清单 / §7 总结论与落地约束 |

**性能数字纪律（本单自我约束，验收第 3 条）**：
本单**不产生任何新的性能数字**。所有帧耗时 / draw call / fps 口径一律引用上述两份上游报告并带 §号；本单只做**代码面盘点**与**迁移量级判定**。文中出现的 `417ms` / `11.08ms` / `93 draw call` / `1500 draw call` / `66ms` 全部来自 REPORT §3.1 与 §3.2，**非本单实测**。

### 1.1 本单额外引入的一手来源（为路线 B 判定取证）

路线 B（升 Phaser 4.3.0）的逐文件量级需要「v4 里什么变了」的事实。OPINION §4/§7 只覆盖了渲染管线与批处理一侧，**没有覆盖 API 兼容面**。本单因此额外拉取了上游一手来源（2026-12-17 实拉）：

| 来源 | 链接 | 用途 |
|---|---|---|
| **官方 Phaser v3→v4 迁移指南**（`changelog/v4/4.0/MIGRATION-GUIDE.md`，master 分支） | https://raw.githubusercontent.com/phaserjs/phaser/master/changelog/v4/4.0/MIGRATION-GUIDE.md | 22 节破坏性变更，逐条对照本仓使用面 |
| 上游 v4 源码 `src/textures/TextureManager.js` | https://raw.githubusercontent.com/phaserjs/phaser/master/src/textures/TextureManager.js | 核实 `createCanvas` / `addDynamicTexture` / `remove` / `exists` 在 v4 是否仍存在 |
| 上游 v4 源码 `src/textures/CanvasTexture.js` | 同上仓 | 核实 `refresh()` / `getContext()` / `draw()` / `update()` 在 v4 是否仍存在 |
| 上游 v4 源码 `src/textures/Texture.js`、`src/core/Config.js` | 同上仓 | 核实 `setFilter` / `FilterMode` / `roundPixels` / `pixelArt` 默认值 |
| 上游 v4 源码 `src/tweens/TweenManager.js`、`src/time/TimerEvent.js`、`src/animations/AnimationManager.js`、`src/scale/ScaleManager.js` | 同上仓 | 核实 `tweens.add` / `TimerEvent.paused` / `anims.create` / `anims.exists` / `Scale.RESIZE` |
| npm registry API | https://registry.npmjs.org/pixi.js | 独立复核 `pixi.js` latest = `8.23.0`、发布日 `2026-11-11`（与 REPORT §6.1 一致） |
| 仓内 `spike/bench/pages/scenarios/stacking.js`（砚青 spike 留档） | 本仓 | PixiJS v8 真实 API 用法一手佐证：`import { Application, Rectangle, Sprite, Texture }`、`Texture.from(atlas)`、`new Texture({ source, frame })`、`sprite.anchor.set(...)` |

**本单没有独立复核的东西（诚实边界）**：
- 未独立核对 **PixiJS v8 的 `Graphics` API 形态**（保留模式 vs 即时模式）。REPORT §6.2 只说「v8 把 Sprite / 小 Graphics / 小 Mesh / Text 放进同一 default batcher」，OPINION 未涉及。⇒ 凡量级判定依赖「Phaser 即时模式 Graphics 与 Pixi v8 Graphics 形态不一致」这一条的，报告里一律标 **「须核对官方文档后确认」**。
- 未实测任何渲染行为（无 GPU，见 REPORT §5）。路线 B 的两项高风险（canvas 纹理朝向、roundPixels 语义）**只做代码面风险标注，不下运行期结论**。

---

## 2. 检索命令与实际命中数（盘点口径）

全部在 `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797443968698_11/worktree` 执行：

```bash
# 口径一（宽）：任何位置提到 phaser（含注释 / 文档 / 字符串 / 正则字面量）
grep -rli "phaser" src/ | sort | wc -l
# → 239

# 口径二（窄，OPINION §7 用的口径）：任何位置出现 `from 'phaser'`
grep -rln "from ['\"]phaser" src/ | sort | wc -l
# → 35

# 口径三：真实 import 语句（行首 import，且排除正则字面量 / 测试断言）
grep -rlE "^\s*import .*from ['\"]phaser['\"]|^\s*import ['\"]phaser['\"]" src/ --include=*.ts | sort | wc -l
# → 34

# 口径四：import 语句条数
grep -rnE "^\s*import .*from ['\"]phaser['\"]|^\s*import ['\"]phaser['\"]" src/ --include=*.ts | wc -l
# → 34  （29 条值 import + 5 条 `import type`）

# 口径五：宽命中中不含口径二的文件数（纯文本提及面）
comm -23 <(grep -rli "phaser" src/ | sort) <(grep -rln "from ['\"]phaser" src/ | sort) | wc -l
# → 204
```

### 2.1 三个口径的差与它们各自的含义

| 口径 | 命中数 | 含义 | 本单处理 |
|---|---|---|---|
| 宽 `grep -rli` | **239** | 任何位置提到 "phaser"，含纯注释 / README / 测试里的字符串 | 换栈后需一轮**文本清扫**（含 JSDoc 复述旧名被 grep 门禁抓到的同类风险） |
| 窄 `grep -rln "from ['\"]phaser"` | **35** | 含**正则字面量**命中 | 见下「假阳性」 |
| 真实 import 语句 | **34** | **30 个运行时值 import + 4 个 `import type`** = 真正的代码耦合面 | **本单盘点的对象** |
| 宽 − 窄 | **204** | 只在注释/文档/测试字面量里提到 phaser，**不改代码即不受迁移影响** | 换栈后需文本清扫（成本低，但不豁免） |

### 2.2 对 OPINION §7「35 个文件」的精化（一处实质修正）

OPINION §7 落地约束写的是「`src/` 下 **35** 个文件引用 phaser」。本单独立检索复现了口径二的 35，但**其中 1 个是假阳性**：

```
$ sed -n '505,530p' src/hud/__tests__/onboarding-appearance.test.ts
...
test('屏与端口都不 import world / phaser（总线隔离铁律——品牌预设与随机器只能经注入进来）', () => {
  expect(screenSource).not.toMatch(/from 'phaser'/);   # ← 这行被口径二命中
```

`src/hud/__tests__/onboarding-appearance.test.ts` 是**架构护栏测试**：它断言 HUD 屏 / 端口 / 预览服务 **不得** import phaser。它本身是**零 Phaser 依赖**的文件，命中来自正则字面量。

⇒ **真实数值口径**：
- **34** = 真实 import phaser 的文件（29 条值 import + 5 条 `import type`）
- 其中 **16** = 生产代码里的 `src/world/objects/*-layer.ts` 图层（13 个 layer + `unit-layer` + `project-overview-layer` 等，见 §3）
- 其中 **5** = 测试文件（4 个 `import type Phaser` + `jest.mock('phaser')` 组合，见 §3.5）
- 其中 **9** = dev 入口 / dev 场景 / 组合根 / 独立 mini-game

**这条修正的意义**：它把「35 文件」拆成「34 真实 + 1 护栏」，并揭示了一个此前没被点名的事实 —— **HUD ↔ Phaser 的隔离不是靠约定，是有守卫测试钉着的**（`src/hud/__tests__/onboarding-appearance.test.ts:516-525`）。这对路线 A 是个**利好事实**：路线 A 若引入第二渲染栈，HUD 侧**零改动**（HUD 全是 DOM/Vue，不 import phaser），隔离铁律与守卫测试原样保留。

---

## 3. 逐文件分类表（文件 → 用途 → 路线 A 量级 → 路线 B 量级）

### 3.0 量级标尺与两条路线的边界定义

**量级标尺**

| 标 | 含义 |
|---|---|
| **不需要** | 迁移后该文件无需改动 |
| **S** | 局部改写：≤ 数处 API 替换 / 行为等价，文件结构与对外接口不变 |
| **M** | 中等：文件主体重写，或需引入新抽象、改动辐射本文件 + 直接调用方 |
| **L** | 大：重写 + 牵动架构边界 / 多文件联动 |

**路线 A 的边界（本单明确定义）**：「引入 PixiJS v8 第二渲染栈」的边界划在**渲染面**上，不划在引擎 API 上 ——

- **A-1（最小切口，本单的主口径）**：Phaser **保留**「场景编排 + 输入 + 资产加载 + HUD 注入」职责（现状它已是编排器：`BattlefieldScene` 自己不画东西，只编排 16 个 layer）；PixiJS v8 以**独立 `Application` + 独立 canvas + 独立 rAF** 的形式嵌入，**只接管需要 GPU 合批 / 自定义 shader 的重负载像素面**（对应 REPORT §3.3 的草叶档、§3.2 的 stacking 档、§3.4 的打光档）。
- **A-2（逐层替换）**：把 `src/world/objects/*-layer.ts` 逐个从 Phaser 换成 Pixi，Phaser 逐步退场（终局：战场场景整体换 Pixi）。
- 逐文件表的 **A 列按 A-1 给**；A-2 下的差异另见 §3.6。

**路线 B 的边界**：原地升级 `phaser@^3.90.0` → `^4.3.0`，**不换引擎、不换架构**。

### 3.1 主循环 / 组合根 / 场景生命周期（4 个文件）

| 文件 | 行数 | 用途 | A 量级 | B 量级 | 判定依据 |
|---|---|---|---|---|---|
| `src/app/main/main-entry.ts` | 2762 | **组合根 + 主循环宿主**：创建唯一的 `Phaser.Game`（:2304），`preBoot` 回调注入 11 个 registry 键，`game.events.once(Phaser.Core.Events.POST_RENDER)`（:2611）做首帧状态补发，`game.scene` 做场景切换总线，`game.registry` 是 HUD↔world 的**唯一公共面** | **M** | **S** | **A=M**：A-1 下需新增「第二个 canvas + 第二个 rAF + Phaser 相机状态 → Pixi 相机的同步通道」，并把 `POST_RENDER` 首帧握手拆成两套（Phaser 一套、 Pixi 一套）——`BattlefieldScene` 的 `cameras.main`（scroll/zoom/shake）要与 Pixi 相机对齐，否则两个画面的坐标会漂（`main-entry.ts:2077-2080` 已经在直接读 Phaser canvas 的 `clientWidth/clientHeight`）。**B=S**：本文件对 Phaser 的接触面**只有 4 个符号**（`Phaser.Game` / `Phaser.AUTO` / `Phaser.Scale.RESIZE` / `Phaser.Core.Events.POST_RENDER`）——已逐行核过：`Phaser.AUTO` 在 v4 `src/core/Config.js:139` 仍是默认 renderType；`Phaser.Scale.RESIZE` 在 v4 `src/scale/ScaleManager.js:450` 仍在；`game.registry` / `game.scene` / `game.events` 在 v4 仍在。唯一需改的是 **§2 Canvas 弃用**：`type: Phaser.AUTO` 在无 WebGL 时回落 Canvas，而 v4 的 Canvas 渲染器已弃用且不支持 v4 高级渲染特性（迁移指南 §2）⇒ 建议显式 `type: Phaser.WEBGL` + 一条启动期断言，属**配置级改动**。 |
| `src/world/scenes/BattlefieldScene.ts` | 2427 | **战场场景 = 编排器 + 输入端 + 主循环**：`Phaser.Scene.update()`（:2253）是全仓唯一主循环；`this.input.on('pointerdown'/'pointermove'/'pointerup'/'pointerupoutside'/'wheel')`（:754-758）+ `this.input.keyboard?.on('keydown-ESC'/'keydown')`（:762/766）是全部指针/键盘入口；`this.cameras.main` 交给 `CameraController`；`this.registry.get(...)` 读 4 个注入键 | **M** | **M** | **A=M**：A-1 下 Phaser 场景仍须活着（输入 + 编排），但要把「相机状态 / 帧时刻 / 世界坐标↔屏幕坐标」喂给 Pixi 层（`syncFocusLink` 已经有一套世界→屏幕换算，:2265）。**双循环风险集中在此**：`update()` 是 Phaser 的 rAF，Pixi 是自己的 ticker，两个循环的**帧序**会错开（REPORT §3.2 已证明 Pixi 的提交/排序/光栅三段耗时结构与 canvas2d 不同），像素级叠加必须对齐帧边界。**B=M**：迁移指南 **§5 Camera System** 明确「camera matrix 已重写」，本文件用 `cameras.main` 的 scroll/zoom/`setBackgroundColor`/`shake` —— `scrollX/scrollY/zoom/rotation` 属「标准相机属性，官方口径为不需要改」，但 **`cameras.main.shake()`（:1072）是渲染期矩阵偏移而非 scroll 变化**，迁移指南未列 `shake` 的 v4 形态，**须实机核对**；`this.scale.on('resize')`（:771）与 `this.scale.width/height`（:700/1886/1921）在 v4 `ScaleManager` 仍在。**输入面（`this.input.*`）是 v4 未在迁移指南列出的区域**，判定为 M 而非 S。 |
| `src/world/scenes/scene-switch.ts` | 57 | **场景切换策略**：`LobbyScene ⇄ BattlefieldScene` 互斥，`FxAssetScene` 常驻；`sceneManager.start(key, { instanceId })` 是场景数据通道 | **S** | **S** | **A=S**：只碰 `Phaser.Scenes.SceneManager` 一个类型 + `stop/start` 四个调用。若 A-1（Phaser 保留场景编排），本文件**原样保留**；若 A-2（Phaser 退场），须重写为新栈的场景切换，但工作量很小。**B=S**：v4 迁移指南 22 节**没有一条**触及 `SceneManager.start/stop` 或场景数据通道 ⇒ 判定为语义等价。本文件刻意「总是传对象而非 `undefined`」以避免 `instanceId` 残留（:53-56 注释），这个约束在 v4 继续成立。 |
| `src/world/scenes/LobbyScene.ts` | 149 | **战场场景渲染（背景）**：星空点阵 + 地平线光带 + 一个呼吸 tween；`super({ key, active: false })`（:79），`Phaser.Scenes.Events.SHUTDOWN`（:101）是唯一清理钩子 | **S** | **S** | **A=S**：只用 `add.graphics`（:86/90）+ `tweens.add`（:92）+ `cameras.main.setBackgroundColor`（:83）+ `scale.width/height`（:119/137）。若 A-1，**不需要**（Phaser 保留）；若 A-2，本文件是**最便宜的一个**（2 个 Graphics + 1 个 tween，无纹理、无输入）。**B=S**：v4 迁移指南 §12 只给 `Graphics` 新增 `pathDetailThreshold`（性能选项，非破坏）、`Rectangle` 支持圆角；`tweens.add` 在 v4 `TweenManager.add`（:338）仍在；`SHUTDOWN` 事件仍在。**注意**：本文件注释自陈「Phaser 在 shutdown 时**不**清 display list，故手工 destroy」（:66-68）—— 这是 v3 事实，**v4 是否仍如此未在迁移指南中说明**，属实机核对项。 |

### 3.2 资产加载 / 纹理 / 动画（4 个文件）

| 文件 | 行数 | 用途 | A 量级 | B 量级 | 判定依据 |
|---|---|---|---|---|---|
| `src/world/scenes/fx-asset-scene.ts` | 107 | **资产加载（唯一一处）**：`preload()` 里 `this.load.atlas(atlasKey, pngUrl, jsonUrl)`（:64-68）+ `this.load.json(...)`（:75）；`create()` 里再 `load.atlas` 变体 + `this.load.once(Phaser.Loader.Events.COMPLETE)`（:102）+ `this.load.start()`（:105）；`this.cache.json.get(...)`（:89）读烘焙清单 | **M** | **S** | **A=M**：Phaser 的 TexturePacker atlas 解析器（`load.atlas` → 帧表）与 Pixi v8 的 `Assets` 插件不是同一套。`sprite-fx-layer.ts` 依赖 Phaser 帧名（`scene.anims.create({frames:[{key: atlasKey, frame}]})`），若资产面迁 Pixi，**帧名映射要整条重建**。按「Phaser 保留资产加载、只把已加载的 texture source 交给 Pixi」这条最省的走法，可降到 S；但「Phaser 独占资产加载 + Pixi 独占绘制」意味着**同一批 PNG/JSON 要被两套解析器各读一次**，这是路线 A 明确的「双资产体系」成本（见 §4.2）。**B=S**：本文件对 Phaser 的接触面是 `load.atlas` / `load.json` / `cache.json.get` / `load.start()` / `Loader.Events.COMPLETE`，v4 迁移指南**一条都未列** ⇒ 判定为语义等价。**唯一连带项**：`vite.config.ts:145-196` 记录了 Phaser `JSONFile` 对 `text/html` 抛 `Unexpected token '<'` 且 rethrow 会**冻结整个游戏循环**的服务端防线 —— v4 同为 Phaser loader，该防线**不变**（这是好消息，不是风险）。 |
| `src/world/objects/code-fx-layer.ts` | 418 | **战场场景渲染 + 动态纹理**：`scene.textures.createCanvas(textureKey, w, h)`（:276）→ `getContext()`（:282）→ `createImageData`/`putImageData`（:287/377）→ `texture.refresh()`（:379）→ `scene.add.image(x, y, textureKey)`（:289）+ `setScrollFactor(1)`；`scene.textures.remove(textureKey)`（:284/360/387）；`texture.setFilter(Phaser.Textures.FilterMode.NEAREST)`（:279） | **M** | **M** | **A=M**：CPU 逐像素合成 → 动态纹理 → 单 `Image` 显示。若 A-1 保留 Phaser 画这层，则**不需要**；但它是唯一「每帧 `putImageData` + `refresh()`」的路径，正是 REPORT §3.3 指出的「CPU 每帧零几何重建」的反面教材（417ms 档的成因之一），故是 A-2 下最该被 Pixi 接管的一个（Pixi 有 `Texture` + `TextureSource.update()`，但 `putImageData` 语义不同）。**B=M**，两个具体理由：① **迁移指南 §6 纹理坐标 GL 取向**（v4 全面改 GL 取向，Y=0 在底部）—— 本层把 canvas 像素**逐像素写入**再上传，官方只保证「标准图片纹理（PNG/JPG）自动处理」，**未提 canvas 生成纹理**，故 **canvas 内容是否上下翻转属未判定项，须实机复测**（本单不下结论）；② **v4 `TextureManager.createCanvas` 仍在**（上游 v4 `src/textures/TextureManager.js:660` 定义、:698 `new CanvasTexture`），`CanvasTexture#refresh()`（`CanvasTexture.js:522`）/ `getContext()`（:550）/ `draw()`（:228）/ `update()`（:185）**都仍在** ⇒ **API 形状本身大概率不用改**，风险集中在朝向语义。`setFilter` + `Phaser.Textures.FilterMode.NEAREST` 在 v4 `src/textures/Texture.js:606` 仍在 ⇒ 像素宪法条款二（最近邻）**不受影响**。 |
| `src/world/objects/sprite-fx-layer.ts` | 207 | **战场场景渲染 + 资产消费**：`scene.add.sprite(x, y, atlasKey, frameName)`（:124）+ `sprite.play(animKey)`（:128）；`scene.anims.create({key, frames:[{key: atlasKey, frame}], frameRate, repeat})`（:170-176）+ `scene.anims.exists`（:169）；`scene.textures.exists(atlasKey)`（:108/168）；消费 6 个基础 atlas key（`fx:celebrate` / `fx:levelUp` / `fx:error` / `fx:spawn` / `fx:despawn` / `fx:command`）+ 变体 key `fx:${kind}__${variantId}` | **不需要**（A-1） | **M** | **A=不需要**（A-1 下 Phaser 保留绘制）；若走 A-2 则为 M（Phaser 动画系统 → Pixi `AnimatedSprite`，帧名映射重建 + 6 个 atlas 的纹理源交接）。**B=M**，两个具体理由：① 本文件**是全仓唯一使用 `scene.anims` 的文件**（`anims.create` / `anims.exists` / `sprite.play`）—— v4 `AnimationManager` 的 `create`（:535）/ `exists`（:340）**仍在**，但 `frames` 的数据形状与 `repeat` 语义**未在迁移指南中说明**，须核对；② **OPINION §4.2 已确认的 v4 断批代价**：v4 的 `BatchHandlerShape`（SDF 图形批）**不解决精灵合批**，「Lighting changes the shader, so lit and unlit objects can't share a batch」—— 本文件不碰 lighting，故此代价**不落到本文件**。真正的不确定是 **OPINION §4.2「逐对象 uniform 断批病根在 v4 未消除，只是换了形态」**：本文件的每个 Sprite 用的是 atlas 共享 source（同一 `texture.source`），**没有逐对象 uniform**，故该病根**对本文件不成立** —— 这也是 B 只判 M 不判 L 的原因。 |
| `src/app/services/appearance-preview-game.ts` | 177 | **独立 mini-game（第二个 `Phaser.Game`）**：角色外观预览；`new Phaser.Game({type: Phaser.AUTO, parent: host, width:128, height:128, transparent:true, scale:{mode: Phaser.Scale.NONE}, pixelArt, roundPixels, audio:{noAudio:true}, banner:false})`（:134-149）；`textures.createCanvas(PREVIEW_FRAME_TEXTURE_KEY, 64, 64)`（:117）+ `getContext()`/`refresh()`（:88/97）+ `add.sprite`（:119） | **M** | **M** | **A=M**：**同页已有第二个 Phaser.Game 实例**（现状即可见：生产 game + 预览 mini-game 共存），再引入 Pixi 就是**三个渲染上下文**；本文件的帧步进是**自建 `setInterval(125ms)`**（:101-107，因为 LPC 走帧停顿时长不均匀、Phaser 动画系统是等间隔），这段逻辑与 Phaser 无关、可保留，但「把 CPU 画布帧推给 GPU」这一步（`CanvasTexture.refresh()`）是 Phaser 专有的 ⇒ 换 Pixi 要换成 Pixi 的纹理上传路径。**B=M**，两个具体理由：① **迁移指南 §2 Canvas 弃用** —— 本文件用 `Phaser.AUTO`，128×128 小图在某些环境会落 Canvas，v4 Canvas 已弃用；② **迁移指南 §6 GL 朝向** —— 同 code-fx-layer，canvas 生成纹理（`strat-appearance-frame`）的上下翻转未判定。`Scale.NONE` / `AUTO` / `pixelArt` / `roundPixels` 在 v4 仍在（`Config.js:386` `roundPixels` 默认 false、:404-408 `pixelArt` 为 true 时强制 `antialias/antialiasGL=false` + `roundPixels=true`）。 |

### 3.3 战场场景渲染 —— 图层（13 个 `src/world/objects/*-layer.ts`；另 `code-fx-layer` / `sprite-fx-layer` 见 §3.2）

> **共同事实（先说清楚，后面逐文件只写差异）**：这 13 个文件**全部**是 `constructor(scene: Phaser.Scene, ...)` 形态，**全部**用 `scene.add.*` 造对象；其中至少 5 个（`building-layer` / `cloud-layer` / `selection-box` / `director-frame-layer` / `instance-nameplate`）逐字核实过在 `destroy()` 里手工销毁对象（其余文件的销毁路径未逐个核到，此处只陈述已核实的部分）；**没有一个用 `setPipeline` / `postFX` / `preFX` / `PostFXPipeline` / `RenderTexture` / `generateTexture` / `ParticleEmitter` / 自定义 shader**（逐文件 grep 核实，13/13 全为 no）。所有矢量绘制都走 **Phaser 即时模式 `Graphics`**（`lineStyle` / `beginPath` / `fillStyle` / `strokePath` / `arc` / `fillRoundedRect` / `fillPoints` / `fillGradientStyle`）。`add.graphics` 在 `src/world/objects/` 非测试代码里共 **33 处**（`grep -rn "add\.graphics" src/world/objects/ --include=*.ts | grep -v __tests__ | wc -l` → 33；全 `src/` 含 dev 与测试共 42 处）。

| 文件 | 行数 | 用途（视觉职责） | A 量级 | B 量级 | 判定依据 |
|---|---|---|---|---|---|
| `src/world/objects/building-layer.ts` | 390 | 静态设施 + 区域底色：每设施一个 `Container` 装多个 `Graphics`（墙/顶/玻璃分层）+ 每区域一个圆角 `Rectangle` + 选中高亮框 + 区域点亮标签 | **不需要**（A-1）/ **L**（A-2） | **S** | **A-1=不需要**：Phaser 保留绘制。**A-2=L**：本文件是 REPORT §3.2 stacking 档的**真实负载来源**（50 建筑 × 30 层 = 1500 次 draw），OPINION §1 确认 Pixi 的断批条件与纹理上限来源 ⇒ 迁 Pixi 是「1500 sprite → 2 draw call」的唯一兑现点，属高价值但高改动量（分层 Graphics → 图集 Sprite 的资产重制 + `Container` 树重写）。**B=S**：本文件用 `Container` / `Graphics` / `Rectangle`（含 `setRounded`）/ `Text` / `tweens.add` —— v4 迁移指南 **§12 明写「`Rectangle` now supports rounded corners」**（本仓已用 `setRounded`）⇒ 兼容；`Graphics` 只新增 `pathDetailThreshold`（性能项）；`tweens.add` 在 v4 仍在（`TweenManager.add` :338）。 |
| `src/world/objects/unit-layer.ts` | 1887 | **全仓最重的渲染文件**：单位本体 `Arc`（:831 `add.circle`）+ `Ellipse` 推进器（:846）+ `Container` 装配 `rig/face/head/antenna`（:868-899）+ 每帧重画的 `Graphics`：`selectionRing` / `popRing` / `ripple` / `dust` / `focusOutline` / `progressArc` / `alertIcon`（:870-928）+ 3 个 `Text` 名牌（:934-954）+ `Sprite` 贴图（:1382）+ `textures.createCanvas`（:1282）+ `textures.remove`（:819/1364）+ `tweens.add`（:711/769/1120/1163）+ `time.addEvent`（:669/1428/1691）+ `input.setDefaultCursor`（:550）+ `cameras.main.worldView`（:1085）+ `Phaser.Math.DegToRad`（:1579/1588）+ **旋转**（`node.rig.rotation` :1579、`node.antenna.rotation` :1588） | **不需要**（A-1）/ **L**（A-2） | **M** | **A-1=不需要**。**A-2=L**：全仓 Phaser API 触点最密的文件（35 处 `Phaser.*` 符号），且带 `Container` 树 + 运行时生成纹理 + 逐帧 Graphics 清红。**B=M** —— 路线 B 的**唯一实质风险点**：**迁移指南 §16 Round Pixels**：「`roundPixels` only operates when objects are axis-aligned and unscaled, preventing flicker on transforming objects」+ 新增 per-object `GameObject#vertexRoundMode`（默认 `"safeAuto"`）。本文件**既有旋转**（rig/antenna）**又有缩放**（hover 1.1×）⇒ v4 下这些对象**不再被 roundPixels 取整**。本仓的像素宪法（`src/core/theme/pixel-constitution.ts`，`PIXEL_CONSTITUTION.roundPixels === true`，`src/core/theme/__tests__/pixel-constitution.test.ts:86` 钉死）**只钉了配置值，钉不住 v4 的新语义** ⇒ 须新增一条守卫测试（v3/v4 行为对照）。`Phaser.Math.DegToRad` 在 v4 仍在（迁移指南 §14 只动了 `TAU`/`PI2` 常量，本仓这两处都不用）；`scene.input.setDefaultCursor` v4 未在迁移指南列出，**须核对**。 |
| `src/world/objects/ground-layer.ts` | 291 | 静态地面：白色渐层地表 + 深色格网 + 角标刻度与坐标文字 + 四边暗角；**明确「静态层不做每帧重绘」** | **不需要**（A-1）/ **L**（A-2） | **S** | **A-1=不需要**。**A-2=L**：面积最大的静态层，迁 Pixi 需重做 `fillGradientStyle`（**WebGL-only API**，Canvas 渲染器会忽略，本仓有 `fillStyle` 兜底）+ 格线 + 暗角。**B=S**：`Graphics#fillGradientStyle` 在 v4 迁移指南**未被列为移除**；`Text`（`setColor` :256）/`Graphics` 均在。**唯一注意**：本文件是全仓唯一用 `fillGradientStyle` 的地方，若 v4 改其语义须实机核对。 |
| `src/world/objects/task-fx-layer.ts` | 794 | 任务特效：`Container` + `Graphics` + `Text` 三件套若干（排队徽章、命令涟漪、旗帜、弧形环）；`tweens.add` 链式 + `onUpdate` 里重画（:544/551）；`time.addEvent` / `time.delayedCall`（:510/752）；`Phaser.Math.DegToRad`（:702） | **不需要**（A-1）/ **M**（A-2） | **S** | **A-1=不需要**。**A-2=M**（改动量比 unit/building 小：无纹理、无输入、无相机耦合）。**B=S**：接触面是 `Container` / `Graphics` / `Text` / `tweens.add` / `time.delayedCall` / `time.addEvent` / `Math.DegToRad` —— v4 迁移指南逐条核过，**无一条命中**；`time.delayedCall` / `time.addEvent` 在 v4 `TimerEvent` 仍在（v4 `src/time/TimerEvent.js` 有 `paused` 字段 :140/:201，本文件 `TimerEvent.paused` 用法有效）。 |
| `src/world/objects/project-overview-layer.ts` | 653 | 项目总览卡阵：`Container` + `Graphics`（卡片底板/胶囊/点位）+ `Text`（自适应宽度 `fitText` :133）；`cameras.main.worldView`（:319）做视口判定 | **不需要**（A-1）/ **M**（A-2） | **M** | **A-1=不需要**。**A-2=M**。**B=M**：本文件用 `scene.add.text(x, y, text, { ... })` 的**样式对象**（:369）与 `Text.width/height` 做 `fitText` 排版（:133）—— Phaser 的 `TextStyle` 在 v4 有无字段变更，**迁移指南未列 `Text` 章节** ⇒ 须核对；`Container` 数组入参（`scene.add.container(x, y, parts)` :393）依赖 v3 的「display list 数组」语义，v4 是否一致**须核对**。 |
| `src/world/objects/dependency-flow-layer.ts` | 494 | 依赖「接力光路」：流动绿脉冲 + 方向箭头 / 红色断链 ✕ / 灰虚线 / 琥珀审计环；每条边一个 `Graphics`；`time.addEvent` 66ms 共享时钟驱动流动边 | **不需要**（A-1）/ **M**（A-2） | **S** | **A-1=不需要**。**A-2=M**。**B=S**：纯 `Graphics`（`clear`/`lineStyle`/`fillStyle`/`lineBetween`/`fillCircle`）+ `time.addEvent`；几何计算全用原生 `Math`（**不用 `Phaser.Math`**）；`Phaser.Geom` **零使用** ⇒ 迁移指南 §13（`Geom.Point` → `Vector2`）**不命中**。 |
| `src/world/objects/replay-layer.ts` | 247 | 回放头像：每角色一个 `Container`（Graphics + Text）；33ms 共享定时器**每 tick 全量 `graphic.clear()` 重画**所有头像 | **不需要**（A-1）/ **M**（A-2） | **S** | **A-1=不需要**。**A-2=M**。**B=S**：`Container`/`Graphics`/`Text`/`time.addEvent`/`time.now`/`registry`（`readReducedMotion(scene.registry)` :72）—— v4 迁移指南无命中。注意 `registry` 作为注入通道在 v4 仍在（`game.registry` 是 Phaser 的 DataManager，仓库 `src/world/input-focus.ts:36` 注释已称其为「Phaser 的 DataManager」）。 |
| `src/world/objects/speech-bubble-layer.ts` | 246 | 圆角气泡：暗色圆角底 + 尾三角 + 换行文本（≤2 行），按动画曲线缩放/淡入淡出；用**隐藏 `Text` 量文本宽**（:79） | **不需要**（A-1）/ **M**（A-2） | **S** | **A-1=不需要**。**A-2=M**。**B=S**：`Container`/`Graphics`（`fillRoundedRect` :203 / `fillPoints` :204）/`Text`（读 `.width`/`.height` :196-197/:220）/`time.addEvent`/`time.now`。`fillRoundedRect` / `fillPoints` 在 v4 迁移指南未被列为移除；`Text.width`/`.height` 未在迁移指南列出，**属实机核对项**。 |
| `src/world/objects/selection-box.ts` | 139 | 拖拽框选：青色半透明填充 + 2px 霓虹边 + 四角白块，`Container` 原点设在框左上；释放时缩放 + 白闪 + 淡出（`tweens.add` 链） | **不需要**（A-1）/ **M**（A-2） | **S** | **A-1=不需要**。**A-2=M**。**B=S**：`Container`/`Graphics`（`fillRect`/`strokeRect`）/`tweens.add`（:78/:86 链式）—— v4 `TweenManager.add` 仍在，链式 `onComplete` 语义未在迁移指南中变更。 |
| `src/world/objects/focus-link-layer.ts` | 145 | HUD 事件轨 → 当前聚焦单位的**屏幕空间**贝塞尔弧；**每帧重画**（`clear` + `strokePoints`），世界→屏幕换算走 core 的 `worldToScreen`（**不依赖 Phaser**） | **不需要**（A-1）/ **M**（A-2） | **S** | **A-1=不需要**。**A-2=M**。**B=S**：`Graphics`（`strokePoints` :131）/ `tweens.add`（:107）。**跨引擎友好事实**：坐标换算已在 core（不依赖 Phaser），是全仓少数「换栈时天然可移植」的部分。 |
| `src/world/objects/director-frame-layer.ts` | 140 | 导演模式取景框：四角括号 + 「🎬 导演」标签，**屏幕空间**（`scrollFactor = 0`），呼吸 tween | **不需要**（A-1）/ **S**（A-2） | **S** | **A-1=不需要**。**A-2=S**（最便宜：1 Graphics + 1 Text + 1 tween）。**B=S**：`Graphics.setScrollFactor(0)` / `Text.setScrollFactor` / `tweens.add`（注意本文件是通过 `this.graphics.scene.tweens.add` 拿 tween 管理器的，不存 `this.scene`）—— 迁移指南无命中。 |
| `src/world/objects/cloud-layer.ts` | 122 | 一朵环境云：多边形一次性填色，30–60s 漂过一次（`time.addEvent` 排期 + `tweens.add` 线性漂移 + `onComplete` 销毁并重排） | **不需要**（A-1）/ **S**（A-2） | **S** | **A-1=不需要**。**A-2=S**。**B=S**：`Graphics`（`fillPoints(points, true)`）/ `time.addEvent` / `time.now` / `tweens.add` —— 迁移指南无命中。 |
| `src/world/objects/instance-nameplate.ts` | 298 | 「进入实例」仪式：全屏不透明遮罩 `Rectangle` + 三行居中文字（实例名 / 分支路径 / 活跃任务数），600ms 淡出 | **不需要**（A-1）/ **S**（A-2） | **S** | **A-1=不需要**。**A-2=S**。**B=S**：`add.rectangle` / `add.text` / `tweens.add`（:181）/ `scene.scale.width`/`height`（:296）。**注意**：`scale.width/height` 在 v4 `ScaleManager` 仍在（§5 只改相机矩阵，不改 scale manager 的尺寸读法）；`setScrollFactor(0)` / `setOrigin` / `setSize` 均在。 |
| `src/world/objects/unit-layer.ts` | 1887 | （见 §3.3 表首行，已列；此处不重复） | — | — | — |

### 3.4 dev 入口 / dev 场景（8 个文件）

> 8 个 dev 文件全部是 `new Phaser.Game({...})` 或 `Phaser.Scene` 子类，**不进入生产构建**（`vite.config.ts:410-424` 的 `build.rollupOptions.input` 只有 `NEW_ENTRY_HTML` 一个入口）。对应的 4 个 dev HTML 页面**全部用打包器 import 引入，不走 CDN script 标签**（实测：`src/world/dev/world-dev.html:74` `<script type="module" src="./main.ts">`、`animation-dev.html:106` → `animation-main.ts`、`speech-dev.html:103` → `speech-main.ts`、`src/app/dev/hello-loop.html:65` → `hello-loop-entry.ts`）⇒ **换栈不需要改任何 HTML 引入方式**，只要模块导出面不变。故无论哪条路线，它们的绝对工作量都小，但**数量多、写法各异 ⇒ 相对工作量不小**。

| 文件 | 行数 | 用途 | A 量级 | B 量级 | 判定依据 |
|---|---|---|---|---|---|
| `src/app/dev/hello-loop-entry.ts` | 172 | dev 集成回路：HUD 主屏 + 真 `BattlefieldScene` 并排；`new Phaser.Game`（:113）+ `POST_RENDER` 首帧播种（:135）+ `parent: 'battlefield'`（**元素 id 字符串**） | S | S | 接触面仅 `Phaser.Game` / `AUTO` / `Scale.RESIZE` / `POST_RENDER` —— v4 全部仍在。**B=S**。**A=S**：A-1 下需给 dev 页加第二条 Pixi 管线（若 Pixi 层在 dev 也要跑）。 |
| `src/app/dev/fx-code-dev-main.ts` | 471 | code-fx 验收台：`CodeFxSandboxScene extends Phaser.Scene`（:96，`super('codefx-sandbox')` **显式 key**）；`add.graphics`/`add.rectangle`（:117-132）+ `input.on('pointerdown'/'pointerup'/'pointermove')`（:140-154）+ `time.now`（:158）+ `textures.createCanvas`（:267/347）+ `getContext`/`putImageData`/`refresh`（:270-300/348-357）+ `textures.remove`（:309/361）+ `game.registry.get/set`（:208/386/462）+ `game.scene.getScene('codefx-sandbox')`（:218）+ `update()` 覆写（:157） | S | S | **B=S**：`Phaser.Game`/`Scene`/`AUTO`/`Scale.RESIZE`/`Input.Pointer` 在 v4 仍在；`textures.createCanvas`/`refresh`/`getContext` 在 v4 上游源码核实仍在（§3.2 已引行号）⇒ 形状不变。**唯一连带**：canvas 纹理朝向（§6）在这台 dev 台里最容易复现 ⇒ **把它当作路线 B 的「朝向复测台」正好**。**A=S**。 |
| `src/world/dev/main.ts` | 192 | dev 骨架入口（`Phaser.Game`） | S | S | 同上，`Phaser.Game` + `AUTO` + `Scale.RESIZE` 三符号。 |
| `src/world/dev/animation-main.ts` | 78 | 动画 dev 入口 | S | S | 同上。 |
| `src/world/dev/animation-dev-scene.ts` | 157 | 动画 dev 场景（`Phaser.Scene` + `Phaser.Scenes.Events.SHUTDOWN`） | S | S | `SHUTDOWN` 事件在 v4 仍在。 |
| `src/world/dev/speech-main.ts` | 75 | 语音 dev 入口 | S | S | 同上。 |
| `src/world/dev/speech-dev-scene.ts` | 146 | 语音 dev 场景 | S | S | 同上。 |
| `src/world/dev/fx-dev-main.ts` | 261 | 特效 dev 入口（含 `sceneHandle()?.textures.exists(key)` :94） | S | S | `textures.exists` 在 v4 `TextureManager.exists`（:1359）仍在。 |

### 3.5 测试（6 个文件）—— 全部是「mock Phaser + 手搓 fake scene」

> **共同事实（逐文件核实）**：这 6 个文件**没有一个构造真实 Phaser 运行时**（无 `new Phaser.Game`、无真实 WebGL context）。形态是 `jest.mock('phaser', ...)` + 手写 `fakeScene()` / `fakeSceneManager()`。这决定了双路线的测试成本形态**完全不同**：

| 文件 | 行数 | 用途 | A 量级 | B 量级 | 判定依据 |
|---|---|---|---|---|---|
| `src/world/objects/__tests__/project-overview-layer.test.ts` | 1372 | 测 `project-overview-layer`：`jest.mock('phaser', () => ({ __esModule: true, default: {} }))`（:5）+ `import type Phaser`（:10）+ `fakeScene(camera?)`（:141）手搓 `add.container`/`add.text`/`add.graphics` | **M** | **S** | **A=M**：fake 场景模仿的是 **Phaser 的 `scene.add.*` 形状**（`containers`/`texts`/`graphics` 三个数组 :167），换栈后这些 fake 必须整体重写成新栈的形状 ⇒ 不是改断言，是改夹具。**B=S**：v4 迁移指南 22 节**没有一条**触及 `scene.add.container/text/graphics` 的形状 ⇒ fake 可原样复用，只需在实机核对中确认 v4 的 `add.container(x, y, parts)` 数组入参与 `Text` 样式对象未变（这两条迁移指南未列，是 B 判 S 的**未判定残留**）。 |
| `src/world/__tests__/camera-overview.test.ts` | 783 | 测相机总览：`jest.mock('phaser', ...)`（:29）+ `import type Phaser`（:20）+ `fakeScene`（:547/569） | **M** | **S** | 同上结构。**A=M**（fake 重写）。**B=S**：`CameraController` 包裹 `cameras.main`；v4 迁移指南 §5 明确「只用标准相机属性（`scrollX`/`scrollY`/`zoom`/`rotation`）则不用改」⇒ 相机契约面小。 |
| `src/world/__tests__/replay-playback-control.test.ts` | 363 | 测回放播放控制：`jest.mock('phaser', ...)`（:27）+ `fakeScene({reducedMotion})`（:60）手搓 `timers`（:52/:97） | **M** | **S** | **A=M**（fake 重写）。**B=S**：fake 模仿的是 `scene.time.addEvent`/`time.now`/`registry` —— v4 `TimerEvent` 形状（`paused` 字段 :140）仍在，`registry` 仍在。 |
| `src/world/__tests__/scene-switch.test.ts` | 160 | 测场景切换：`jest.mock('phaser', ...)`（:21）+ `import type Phaser`（:53）+ `fakeSceneManager()`（:76）+ 手搓 `atlas`/`json`/`cameras`/`add`（:30-37） | **M** | **S** | **A=M**（fake 重写）。**B=S**：本测试只验 `sceneManager.start/stop` 的调用序列，v4 未改该语义。 |
| `src/world/__tests__/task-queued-badge.test.ts` | 795 | 测排队徽章：`jest.mock('phaser', () => ({ __esModule: true, default: {} }))`（:18）+ `import type Phaser`（:20）+ `scene as unknown as Phaser.Scene`（:180） | **M** | **S** | **A=M**（fake 重写）。**B=S**。 |
| `src/hud/__tests__/onboarding-appearance.test.ts` | 530 | **架构护栏测试**（§2.2）：断言 HUD 屏/端口/预览服务**不 import** world/phaser | **S** | **S** | **A=S**：本测试是**路线 A 的利好事实** —— 它断言的隔离铁律在换栈后**继续成立**（HUD 侧零 Phaser 依赖，换栈不动 HUD）。**B=S**：纯文本断言，与引擎版本无关。 |

### 3.6 路线 A-2（逐层替换）相对 A-1 的差异汇总

A-1 下 **34 个文件的分布 = 不需要 14 + S 10 + M 10**（不需要 = 13 个图层 + `sprite-fx-layer`；S = `scene-switch` / `LobbyScene` + 8 个 dev 文件；M = `main-entry` / `BattlefieldScene` / `code-fx-layer` / `fx-asset-scene` / `appearance-preview-game` + 5 个 mock-Phaser 测试夹具）；A-2 下（图层逐个换 Pixi）变成：

| 场景 | A-1 | A-2 | 差异原因 |
|---|---|---|---|
| `building-layer.ts` | 不需要 | **L** | REPORT §3.2 stacking 档的负载来源，OPINION §1 的合批收益兑现点 |
| `unit-layer.ts` | 不需要 | **L** | 全仓 Phaser 触点最密（35 处 `Phaser.*`） |
| `ground-layer.ts` | 不需要 | **L** | 大面积静态层 + `fillGradientStyle` |
| 其余 10 个图层 | 不需要 | **M** | 图层形状改写（Container 树 → Pixi Container/Graphics） |
| `code-fx-layer.ts` | M | **L** | CPU 逐像素路径要整体重做 |
| `sprite-fx-layer.ts` | 不需要 | **M** | 帧名映射 + 6 个 atlas 交接 |
| `fx-asset-scene.ts` | M | **L** | 双资产解析器共存 / 全量重做 |

---

## 4. 双路线对比

### 4.1 迁移工作量总量

| 维度 | 路线 A（引入 PixiJS v8 第二栈） | 路线 B（升 Phaser 4.3.0） |
|---|---|---|
| **A-1 最小切口** | 需**新建一条渲染管线**：`Application` + 独立 canvas + 独立 rAF + 相机状态同步通道 + 纹理源交接 + 输入归属划界 + 首帧握手拆两套；**34 个文件分布 = 不需要 14 + S 10 + M 10**（M 的 10 个 = `main-entry` / `BattlefieldScene` / `code-fx-layer` / `fx-asset-scene` / `appearance-preview-game` + 5 个 mock-Phaser 测试夹具） | **34 个文件分布 = S 28 + M 6 + 不需要 0**。M 的 6 个 = `BattlefieldScene`（相机矩阵 + `shake` + 输入面）、`unit-layer`（roundPixels 语义）、`code-fx-layer`（GL 朝向）、`sprite-fx-layer`（`anims.create` 帧形状）、`appearance-preview-game`（Canvas 弃用 + 朝向）、`project-overview-layer`（`Text` 样式对象 + `container` 数组入参）。S 的 28 个 = 其余（图层 + dev + 5 个 mock 测试夹具**可原样复用**） |
| **A-2 逐层替换** | 13 个图层文件全部要改（3 个 L + 10 个 M），资产面 L，测试夹具 5 个 M ⇒ **全量重写级** | 不适用（B 就是终点） |
| **依赖面变化** | `package.json` 新增 `pixi.js@^8.23.0`（**Phaser 依赖保留**）；`vite.config.ts:427` 需新增 pixi chunk、`:440` 需追加 `pixi.js` 到 `optimizeDeps.include` | `package.json` 把 `^3.90.0` 改为 `^4.3.0`（**语义化版本跃迁**，非兼容升级）；`vite.config.ts` 的 phaser chunk 与 optimizeDeps **规则不变**（id 里仍含 `phaser`） |
| **守卫测试** | 现有护栏（`onboarding-appearance.test.ts:516-525` 断言 HUD 不 import phaser）**继续成立**；但 5 个 mock-Phaser 测试的夹具要重写 | 现有护栏继续成立；5 个 mock-Phaser 测试**夹具可复用**（v4 迁移指南未动 `scene.add.*` 形状） |
| **文本清扫** | 204 个纯文本提及文件（§2.1）需一轮 grep 清扫 | 同量级 |

### 4.2 共存风险（路线 A 独有）

| 风险 | 具体表现（本仓事实） | 缓解 |
|---|---|---|
| **双循环** | Phaser 的 `Scene.update()`（`BattlefieldScene.ts:2253`，全仓唯一主循环）与 Pixi 的 `Application.ticker` **两个 rAF 并行**。帧序错开 ⇒ 两个 canvas 的叠加内容会有一帧的错位。REPORT §3.2 已实测 Pixi 的一帧是「逐 sprite 更新 / `renderer.render` / 光栅化同步」三段结构（0.32 + 0.60 + 44.18ms），与 Phaser 的 update→render 节奏不同构 | 单 rAF 驱动：让 Pixi 的 ticker 复用 Phaser 的 `update()` 时机，或反过来让 Phaser 场景在 Pixi ticker 里 tick |
| **双输入体系** | Phaser 的输入插件挂在 canvas/window（`src/world/input-focus.ts:5` 注释：「画布的键盘钩子挂在 **window** 上（Phaser 的键盘插件）」）；`BattlefieldScene.ts:754-769` 独占 `pointerdown/move/up/upoutside/wheel` + `keydown-ESC`/`keydown` + `input.mouse.disableContextMenu()`（**全局浏览器副作用**）。再加一个 Pixi 栈 ⇒ **两套键盘/指针监听同时挂在 window 上**，事件被两边各吃一次 | 明确归属：键盘只留 Phaser 一侧（Pixi 层只读状态），或用 `stopPropagation` 排他。**必须有书面边界，否则是隐性 bug 源** |
| **双资产体系** | Phaser `load.atlas`（TexturePacker JSON → Phaser 帧表，`fx-asset-scene.ts:64`）与 Pixi v8 的 `Assets` 插件是两套解析器；同一批 PNG+JSON 要被解析两次，或要写格式转换层 | 格式转换层，或让 Phaser 加载后把 `texture.source` 交给 Pixi（Pixi 侧仍需处理帧矩形映射） |
| **双状态通道** | `game.registry` 是 HUD↔world 的**唯一公共面**（`main-entry.ts` preBoot 注入 11 个键，含 `() => hasInputFocus()`、`() => worldStore.getState()` 等**活探针**）。Pixi 层要么继续走 registry（可行，但等于让 registry 跨引擎），要么另立通道 | 继续走 registry（成本最低），把「跨引擎」这件事显式记在架构文档里 |
| **相机双份** | Phaser `cameras.main`（scroll/zoom/shake/overshoot，`CameraController` 包裹）与 Pixi 相机是两套。`main-entry.ts:2077-2080` 已经在**直接读 Phaser canvas 的 DOM 尺寸**算小地图视口 | 单一相机事实源（建议 core），两个引擎都从它取 |
| **渲染上下文的浏览器上限** | 现状已有 **2 个 `Phaser.Game` 实例**（生产 + `appearance-preview-game.ts` 的预览 mini-game）⇒ 2 个 WebGL context；再加 Pixi = 3 个。`fx-code-dev-main.ts` 还要再开 1 个（dev） | 复用生产 game 的 canvas 或接受 context 数增长（浏览器上限各家不同，须实机核对） |
| **合批上限不是常数** | OPINION §1 已纠正：「16」是官方文档口径且 **dependent on hardware**，运行时真值是 `renderer.limits.maxBatchableTextures` = `min(MAX_TEXTURE_IMAGE_UNITS, 片元着色器 if 数)` ⇒ **不能把 16 写进容量规划** | 容量规划按 `renderer.limits.maxBatchableTextures` 实测值走；纹理数超限时按 REPORT §3.2 B2 的实测形态预期断批（1500 独立纹理 → 93 draw call） |
| **自定义 shader 的 Mesh 永不合批** | OPINION §2（源码级事实，v8.23.0 `src/scene/mesh/shared/Mesh.ts` 的 `batched` getter：`if (this._shader) return false;`）⇒ 草叶这类场景**不能走 Sprite 合批路径** | 按 OPINION §3：走「**单 Mesh + 实例化几何 + 自定义 vertex shader**」，代价是**一次独立 draw call**；官方 `ParticleContainer` 顶点着色器无逐顶点形变通道 ⇒ 不能用现成粒子容器替代 |

### 4.3 路线 B 独有风险（相对 A 小，但有两项**本仓实打实命中**）

| 风险 | 本仓命中证据 | 缓解 |
|---|---|---|
| **roundPixels 语义收窄（迁移指南 §16）** | 本仓显式设 `roundPixels: PIXEL_CONSTITUTION.roundPixels`（`main-entry.ts:2313`、`appearance-preview-game.ts:142`），值恒为 `true`（`src/core/theme/__tests__/pixel-constitution.test.ts:86` 钉死）。v4 把 `roundPixels` 收窄为「**only operates when objects are axis-aligned and unscaled**」，并新增 per-object `vertexRoundMode`（默认 `"safeAuto"`）。本仓 `unit-layer.ts` **既有旋转**（`node.rig.rotation` :1579 / `node.antenna.rotation` :1588）**又有缩放**（hover 1.1×）⇒ v4 下这些对象不再被取整。**像素宪法条款二/三（最近邻 + 整数比）不受影响，但「位置取整」这条受影响** | ① 显式设 `vertexRoundMode`；② **新增一条像素宪法守卫测试**，覆盖「旋转/缩放对象在 v4 的取整行为」；③ 在有 GPU 的机器做像素级 A/B 截图对照 |
| **canvas 生成纹理的 GL 朝向（迁移指南 §6）** | v4 全面改 GL 取向（Y=0 在底部）。本仓有 4 处 canvas 纹理路径：`code-fx-layer.ts:276-380`（`createCanvas` + `putImageData` + `refresh`）、`unit-layer.ts:1282`、`appearance-preview-game.ts:117`、`fx-code-dev-main.ts:267/347`。官方只保证「标准图片纹理（PNG/JPG）自动处理」，**未提 canvas 生成纹理** | **实机复测**（未判定项）。复测台现成：`fx-code-dev-main.ts` 就是 code-fx 的验收入口 |
| **Canvas 渲染器弃用（迁移指南 §2）** | 本仓 **8 处**用 `Phaser.AUTO`（`main-entry.ts` / `appearance-preview-game.ts` / `hello-loop-entry.ts` / `fx-code-dev-main.ts` / `world/dev/{main,animation-main,speech-main,fx-dev-main}.ts`）。AUTO 在无 WebGL 时回落 Canvas，而 v4 的 Canvas 已弃用且不支持 v4 高级渲染特性 | 显式 `type: Phaser.WEBGL` + 启动期断言（与 REPORT §5「本机无 GPU」的现状冲突 ⇒ 恰好说明**必须有 GPU 机器才能验收**） |
| **OPINION §7 的「pipeline/setPipeline/PostFXPipeline 已移除」在本仓不成立** | 本单 grep 全仓：`setPipeline` / `PostFXPipeline` / `postFX` / `preFX` / `PostFX` / `WebGLPipeline` / `PipelineManager` / `add.pipeline` / `game.renderer.pipelines` 在 `src/` 下**命中 0 条**。⇒ 迁移指南 §1（Pipeline → RenderNode，本可称「v4 最大的单项变更」）**对本仓零影响** | 无需动作；本单据此把 OPINION §7 这条从「路线 B 的结构性约束」降级为「**理论约束，本仓不命中**」 |
| **其余 17 项迁移指南条目** | 逐条 grep 核实：§3 FX/Mask（0 命中）、§4 Tint（0）、§5 Camera matrix（**只命中 `cameras.main.worldView` 等标准属性，官方口径「不需要改」**）、§7 RenderTexture/DynamicTexture（0 命中）、§8/§9 Shader/GLSL（0）、§10 Lighting（0）、§11 TileSprite（0）、§12 Graphics/Shape（`Rectangle` 圆角**本仓已在用**，兼容）、§13 `Geom.Point`（**唯一命中是 `src/core/types.ts:226` 的一句注释**，且该注释明确写「避免依赖 Phaser.Geom.Rectangle」）、§14 Math 常量（`TAU`/`PI2` 本仓零使用）、§15 Struct.Set/Map（0）、§17 Mesh/Plane（0）、§19 `generateTexture`（0）、§21 Shader#setTextures（0） | 无需动作 |

### 4.4 性能上限差异（引用上游口径，**本单不造数字**）

| 议题 | 上游口径（带 §） |
|---|---|
| 档 B（嵌入 WebGL 渲染层）能到哪 | REPORT §3.1：**草叶档 417ms → 11.08ms（37.6×）**，**打光档 38.0ms → 27.9ms**，**stacking 合批 1500 draw call → 2**（C1 资产形状变体 B2 下 → 93 draw call）。REPORT §4 结论：**两格守住 66ms，第三格（stacking）在本机超预算** |
| 本机数字的性质 | REPORT §5：**本机无 GPU**（`/dev/dri` 不存在），WebGL 全部跑在 ANGLE-SwiftShader 软件光栅上；偏置**不是单向的**（纯填充 WebGL 快 4.3×，大量小纹理采样 + 回读 WebGL 慢 1.65×）⇒ **「B 档够不够 66ms」在本机无法判定**，须在有 GPU 的机器复测 |
| Phaser 4 能拿到 B 档的上限吗 | **不能自动拿到**。REPORT §6.1 + §6.2：Phaser v3 支持自定义 shader，但**逐对象 uniform 会打断合批**（Dev Log 246：128 sprites = 128 draw calls，正解是改用自定义顶点属性）。OPINION §4.2 进一步确认：**v4.3.0 未消除这个病根，只是换了形态** —— 官方文档原文「Uniforms belong to the node and are shared by every object it draws. For a different value per object, register another node under another name. **Objects on different nodes don't batch together.**」⇒ 草叶的「逐实例风场」在 Phaser 4 上若走逐对象 uniform，仍是 N 次 draw call；官方路径是「自定义 BatchHandler render node + shader addition」或「实例化（`BatchHandlerQuad` / World3D）」——**这是自研工作量，不是升级红利** |
| 结论 | 路线 B **不改变性能上限**（它买的是「消除 v3 技术债 + 拿到 v4 的 SDF 图形批红利」，OPINION §4.2 引 v4.3.0 发布公告实测「1000 个描边圆 25 → 1 draw call，9.22ms → 0.08ms」）；路线 A（尤其 A-2）**才可能逼近 REPORT §3 的档 B 上限**。⇒ **两者不是互斥的替代，而是不同层面的两件事** |

---

## 5. 明确结论

### 5.1 哪条路线量级更小

**路线 B（升 Phaser 4.3.0）量级明显更小。**

量化依据（全部来自本单 §3 逐文件量级，非估计）：

| | 路线 A（A-1 最小切口） | 路线 A（A-2 逐层替换） | 路线 B |
|---|---|---|---|
| **需重写的文件** | **0**（但不新建管线就做不成） | **26**（L×5 + M×11 图层/资产 + M×5 测试夹具） | **0** |
| **需新建的文件** | ≥2（新 Pixi 管线 + 适配层） | ≥2 | **0** |
| **需逐行改 API 的文件** | 10（M×5 非测试 + M×5 测试夹具）；其余 24 个「不需要」 | 26 | **6**（M）+ 28 个 S 级**核对**（不重写） |
| **需重写的测试夹具** | 5 个（M） | 5 个（M） | **0**（夹具可原样复用） |
| **需改的依赖/构建** | `package.json` + `vite.config.ts` ×2 处（新增 pixi chunk + `optimizeDeps.include`） | 同 | `package.json` ×1 行（`^3.90.0` → `^4.3.0`）；`vite.config.ts` 的 phaser chunk 与 optimizeDeps **规则不变** |
| **v4 破坏性变更命中** | —— | —— | 官方迁移指南 22 节中**命中 2 条实质项**（§16 roundPixels、§6 GL 朝向）+ **2 条配置项**（§2 Canvas 弃用、§6 朝向连带）；**其余 18 节零命中** |

**路线 B 小一个数量级的根本原因**：本仓对 Phaser 的耦合**集中度极高、深度极浅** —— 34 个真实 import 文件里，29 个是「`import Phaser from 'phaser'` 拿类型 + 用 `scene.add.*` 造对象」这一种形态（另 5 个是 `import type`，只在类型层），**没有任何一处触碰引擎的渲染管线层**（`setPipeline` / `postFX` / `preFX` / `PostFXPipeline` / `WebGLPipeline` / `PipelineManager` / `RenderTexture` / `generateTexture` / 自定义 shader 全部 0 命中）。也就是说，本仓用的是 Phaser 的**游戏对象模型**，而不是 Phaser 的**渲染器** ⇒ v4 重写渲染器（迁移指南 §1「the single biggest change in v4」）对**本仓几乎无感**。

### 5.2 推荐

**推荐：路线 B 作为主干（把 Phaser 升到 4.3.0），路线 A 只在「草叶 / 风场」这一个明确场景上以最小切口（A-1）试点，不启动 A-2。**

理由（每条挂依据）：

1. **性能上限的缺口是「草叶档」这一个点，不是「整个战场」** —— REPORT §3.1 显示三难点里只有草叶档在 canvas2d 下结构性破预算（417ms，超 66ms 预算 6.3 倍），而 REPORT §4 推荐 1 的原话就是「草叶/风场走 Mesh + 自定义 vertex shader（1 draw call），**不走 Sprite 路径**」。这正是路线 A 的**最小切口**场景，不是全量换栈的理由。
2. **路线 B 不解决上限，路线 A 也不解决上限之外的其余风险** —— §4.4 已列：Phaser 4 的逐对象 uniform 病根仍在（OPINION §4.2），所以「升到 v4 就能拿到草叶档」的推论**不成立**；反过来，「为了草叶档而全量换栈」会让 13 个图层文件变成 L 级改动（§3.6），代价远超收益。
3. **路线 B 把本仓从「v3 末代」带到「v4 稳定版」** —— REPORT §6.1：`3.90.0`（2025-05-23）已是 v3 末代，`4.3.0`（2026-12-10）已稳定；且 v4.3.0 新增的 SDF 图形批（OPINION §4.2 引发布公告：1000 描边圆 25 → 1 draw call，9.22ms → 0.08ms）**对本仓的 Graphics 密集图层是直接红利**（本仓 `add.graphics` 在 `src/world/objects/` 非测试代码里 **33 处**，见 §3.3 共同事实）—— **而这正是路线 A 做不到而路线 B 白拿的**。
4. **路线 A 的双栈成本是长期的、无上限的** —— §4.2 的六项共存风险（双循环 / 双输入 / 双资产 / 双状态通道 / 双相机 / 双 context）每一项都要写设计文档 + 加守卫 + 长期维护；而本仓已有一条**被守卫测试钉着的**干净隔离线（HUD 零 Phaser 依赖，`onboarding-appearance.test.ts:516-525`）⇒ 引入第二栈会主动破坏这条已有的干净边界去换一个问题。

**因此，本单对「优先 PixiJS v8」（REPORT §4 推荐 1 / OPINION §7 总判定）的修正意见**：
上游的「优先 PixiJS v8」是在**「档 B = 嵌入 WebGL 渲染层」**这个选项集里得出的 —— 即「若要引入第二渲染栈，用 PixiJS 而不是别的」。本单不推翻这个选型（PixiJS v8 仍是引入 WebGL 渲染层时的最佳候选，REPORT §6.1 + OPINION §1/§2/§3 均支持）。本单补的是 OPINION §7 自己列的那条前置条件：**换栈的迁移量级究竟是多少**。结论是：**全量换栈（A-2）的量级，远大于上游推荐所隐含的预期；而最小切口（A-1）只覆盖上游推荐真正需要的那一个场景（草叶/风场）**。

### 5.3 前提条件（未判定项清单）

**若走路线 B（推荐路径），必须先满足：**

| # | 前提 | 依据 |
|---|---|---|
| P1 | **须在有 GPU 的机器上复测** —— 本机无 `/dev/dri`，WebGL 全是 ANGLE-SwiftShader 软件光栅；「stacking 是否守住 66ms」**至今未判定** | REPORT §5、OPINION §7 落地约束第三条 |
| P2 | **须实机复测 canvas 生成纹理的上下朝向**（4 处：`code-fx-layer.ts:276-380` / `unit-layer.ts:1282` / `appearance-preview-game.ts:117` / `fx-code-dev-main.ts:267,347`）；官方只保证标准图片纹理自动处理，**未提 canvas 纹理** | 迁移指南 §6 + 本单源码核实 |
| P3 | **须实机复测 roundPixels 对旋转/缩放对象的行为**（`unit-layer.ts:1579/1588` 旋转、hover 缩放），并**新增一条像素宪法守卫测试**；现有守卫只钉配置值，钉不住 v4 新语义 | 迁移指南 §16 + `src/core/theme/pixel-constitution.ts` |
| P4 | **须显式决策 `type: Phaser.AUTO` → `Phaser.WEBGL`**（**8 处**：`main-entry` / `appearance-preview-game` / `hello-loop-entry` / `fx-code-dev-main` / `world/dev/{main,animation-main,speech-main,fx-dev-main}`），并加启动期断言；AUTO 回落已弃用的 Canvas 渲染器 | 迁移指南 §2 |
| P5 | **须核对迁移指南未覆盖的 API 面**：`scene.add.container(x, y, parts)` 数组入参语义、`Text` 样式对象与 `Text.width/height`、`scene.input.setDefaultCursor`、`cameras.main.shake`、`scene.anims.create` 的 `frames`/`repeat` 形状 | 迁移指南 22 节未列；本单按「未列 ⇒ 未判定」处理，不当作「无影响」 |
| P6 | **须补一条 v4 的 SHUTDOWN 语义核对** —— `LobbyScene.ts:65-66` 注释自陈「Phaser **不会**在场景停机时自动清空显示列表（`node_modules/phaser/src/scene/Systems.js` 的 shutdown 只发事件）⇒ 不清就泄漏」，v4 是否仍如此未在迁移指南中说明 | `src/world/scenes/LobbyScene.ts:65-66` |
| P7 | **须复测 v4 的相机矩阵改动对 `CameraController` 的影响** —— 迁移指南 §5 明确矩阵已重写（`Camera#matrix` 不再含 position，scroll 语义变化，`GetCalcMatrix` 增参），本仓 `CameraController` 包裹 `cameras.main`，且 `focus-link-layer.ts` 有「世界→屏幕」换算（该换算在 core，**天然可移植**，是利好项） | 迁移指南 §5 |

**若走路线 A（最小切口试点），额外须先满足：**

| # | 前提 | 依据 |
|---|---|---|
| PA1 | **须先出「双循环 / 双输入 / 双资产 / 双状态通道 / 双相机」边界设计文档**，且输入归属必须有书面排他规则（Phaser 的键盘钩子挂在 window 上，`src/world/input-focus.ts:5`） | §4.2 |
| PA2 | **草叶/风场必须走「单 Mesh + 实例化几何 + 自定义 vertex shader」**（1 次 draw call），并接受「自定义 shader 的 Mesh 永不合批 ⇒ 一次独立 draw call」这个代价；官方 `ParticleContainer` 顶点着色器无逐顶点形变通道，不能替代 | OPINION §3、OPINION §2（源码级）、REPORT §4 推荐 1 |
| PA3 | **容量规划不得把「16 纹理」写死** —— 运行时真值是 `renderer.limits.maxBatchableTextures` = `min(MAX_TEXTURE_IMAGE_UNITS, 片元着色器 if 数)`；「16」是官方文档口径且 dependent on hardware | OPINION §1、§6.1 分歧 4 |
| PA4 | **若走 A-2（C1 资产形态）⇒ 切片必须打进图集** —— REPORT §3.2 B2 实测：1500 张独立纹理 ⇒ draw call 从 2 涨到 93 | REPORT §3.2、§4 |
| PA5 | **须核对 PixiJS v8 `Graphics` 的 API 形态**（保留模式 vs 即时模式）—— 本单的 A-2 量级判定有一处依赖此点，**该点尚未独立核对**，已在 §1.1 标为诚实边界 | 本单 §1.1 |

### 5.4 本单对两份上游报告的补充/修正（供 owner 一并采纳）

| # | 条目 | 上游口径 | 本单实测/核实 | 性质 |
|---|---|---|---|---|
| C1 | 「35 个文件引用 phaser」 | OPINION §7 | **34** 个真实 import（29 条值 import + 5 条 `import type`）；第 35 个 `src/hud/__tests__/onboarding-appearance.test.ts` 是**假阳性** —— 它是断言 HUD **不** import phaser 的护栏测试，命中来自正则字面量 | **精化**（数值口径） |
| C2 | 「v3 的 pipeline / setPipeline / PostFXPipeline 惯用法在 v4 中不存在」是路线 B 的结构性约束 | OPINION §7 | 本仓这些 API **零使用**（全 `src/` 命中 0 条）⇒ 这条**不构成本仓的路线 B 迁移量**。本仓真正命中的 v4 破坏项是 **§16 roundPixels 语义收窄** 与 **§6 GL 朝向** | **修正**（约束指向的对象错了） |
| C3 | 换栈需另出迁移成本评估 | OPINION §7 落地约束 | 本单即该评估。结论：**路线 B 量级小一个数量级**；A-1 最小切口只覆盖上游推荐真正需要的草叶场景；**不建议启动 A-2 全量换栈** | 履行 |
| C4 | HUD ↔ Phaser 隔离 | 上游未点名 | 该隔离**由守卫测试钉死**（`onboarding-appearance.test.ts:505-530`），非仅靠约定 ⇒ 路线 A 换栈时 HUD 侧零改动，且现有护栏继续有效 | **新增利好事实** |
| C5 | 「Phaser 3.90 已有 WebGL 后端（`Phaser.AUTO`）」 | REPORT §2、§4 风险表 | 核实 v4 `src/core/Config.js:139` 仍以 `CONST.AUTO` 为默认 renderType ⇒ 该事实**在 v4 依然成立**，但 v4 的 Canvas 后端已弃用（迁移指南 §2）⇒ 「已有 WebGL 后端」这句话在 v4 需要加限定 | **精化** |
| C6 | 「本仓已深度集成 Phaser 3.90」 | OPINION §7 落地约束 | 「**深度**集成」在**广度**上成立（34 文件 + vite 预打包），但在**深度**上不成立 —— 触点全是游戏对象模型层，**零渲染管线层**。这个差别正是「路线 B 便宜」的根本原因 | **修正**（措辞的实质性） |

---

## 附：自验

```
$ test -f reports/design/render-migration-assessment/ASSESSMENT.md && \
  grep -c "^## " reports/design/render-migration-assessment/ASSESSMENT.md && \
  grep -q "检索命令与实际命中数" reports/design/render-migration-assessment/ASSESSMENT.md && \
  grep -q "逐文件分类表" reports/design/render-migration-assessment/ASSESSMENT.md && \
  grep -q "双路线对比" reports/design/render-migration-assessment/ASSESSMENT.md && \
  grep -q "明确结论" reports/design/render-migration-assessment/ASSESSMENT.md && \
  grep -c "417ms\|11.08ms\|93 draw call\|1500 draw call\|66ms" reports/design/render-migration-assessment/ASSESSMENT.md
```

四块必备结构（检索命令与命中数 / 逐文件分类表 / 双路线对比段 / 明确结论段）齐全；性能数字全部标注来源（REPORT §3.1 / §3.2 / §4 / §5）。
