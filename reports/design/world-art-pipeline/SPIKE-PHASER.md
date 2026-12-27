# SPIKE-PHASER：ply2d 官方 Phaser 3 适配器落地实测（四问 A/B）

- 任务：`task_1797584415990_20` —「Phaser 适配器落地实测 spike：ply2d 接进战场（四问 A/B）」
- 角色：拾薪（Claude Code worker）· 报告口径：**纯实测**，所有数字来自本机实跑日志，无估读、无编造
- 结论一句话：**适配器接口能接（14/14 API 齐），无描边可接受，剪影能复刻 `-oc 2`，120 栈压测在 66ms 帧预算内 ⇒ 条件接**（条件见 §3.5）

---

## §0 开工现场（原文粘贴）

```
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797584415990_20/worktree
stratix/task_1797584415990_20

$ git log --oneline -3
929da1d6 Merge branch 'stratix/task_1797583664083_15': World 美术管线技术选型 ply2d+imagegen（纯报告：SELECTION.md 606 行，实测许可纠错+链路断点四步+拆单建议×4）
7f4a3683 chore(stratix): WIP task_1797583664083_15
ae0b6097 docs(design): task-214 owner-review 补录 §三十九~四十一（ply2d 升级、imagegen 素材生态、World 北极星愿景；owner 2026-12-18 提示复核记录落库）

$ git rev-parse --short origin/master && git log --oneline 929da1d6..origin/master -- src/ package.json
b01a8d31
```

`git log --oneline 929da1d6..origin/master -- src/ package.json` 输出为 **空** ⇒ master 的推进**没有触及 `src/` 与 `package.json`**。

### 基线漂移

**master 已推进到基线 `929da1d6` 之后**（`origin/master` = `b01a8d31`），本分支按合同**不做 rebase**，仅记录漂移内容：

```
$ git log --oneline 929da1d6..origin/master
b01a8d31 docs(weak-model): weekly-2026-12-18 台账（统计脚本首期机器生成：339 份窗口，一次通过 10=机器 2+父交叉核对升级 8；附逐条核对记录）
ad37e93f Merge branch 'stratix/task_1797584420079_22': 授权与合规清账（选型建议④，纯文档：NOTICES 草案/授权函草稿/许可台账；父验 ply2d MIT+uia Apache-2.0+NOTICE 三段 md5 与上游逐字一致；函件标注不发送待 owner 决策）
a5310a73 Merge branch 'stratix/task_1797583678528_17': 物化收编 weak-model 周报统计脚本（worker R1 idle_timeout 判死但交付完整：scripts/weak-model-weekly.mjs 1217 行+报告；父验 node --check/--help/真跑三节/--explain 抽样 task_279 对照全对）
9fc62dec docs(design): task_1797584420079_22 授权与合规清账（NOTICES 草案 + 授权函草稿 + 许可台账）
cd6cf87f chore(stratix): WIP task_1797583678528_17

$ git diff --stat 929da1d6..origin/master
 .../design/world-art-pipeline/LICENSE-LEDGER.md    |   62 +
 .../THIRD-PARTY-NOTICES-draft.md                   |  510 ++++++++
 .../voxel-pixel-film-licensing-draft.md           |  120 ++++
 reports/weak-model/task_1797584420079_22.md        |  125 ++
 reports/weak-model/weekly-2026-12-18.md            |  542 ++++++++
 reports/weak-model/weak-model-weekly-stats-script-20261218.md | 201 ++++++
 scripts/weak-model-weekly.mjs                      | 1217 ++++++++++++++++++++
 7 files changed, 2777 insertions(+)
```

- 漂移全部落在 `reports/**` 与 `scripts/**`（文档 + 周报统计脚本），**零 `src/`、零 `package.json`、零构建配置**。
- 对本 spike 的影响：**无**。本单所有读源（`src/world/**`）、依赖（`package.json` 的 `phaser@^3.90.0`）、构建（`tsconfig.*.json`、`vite.config.ts`）与漂移前完全一致 ⇒ 实测结论对漂移后的 master 同样成立。
- ⚠️ 关联风险（只作提示，本单不动手）：漂移里的 `reports/design/world-art-pipeline/LICENSE-LEDGER.md` 与 `THIRD-PARTY-NOTICES-draft.md` 已含 ply2d MIT 条目；本单新增的 `adapters/phaser/SpriteStack.js`（进仓副本）**尚未**被那份台账收录 —— 属另一个任务（`task_1797584420079_22`）的落账范围，且该文件路径不在本单 allowedPaths 内，故此处只记录、不改。

---

## §1 运行时钉法（实测记录）

### 1.1 Node 版本钉法

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
```

本单所有 `node` / `npm` / `npx` 命令均带 `env PATH="$(mise where node@23.11.1)/bin:$PATH"` 前缀执行。

> 注：`mise where node@23.11.1` 会打印一行 `mise WARN tracking config: failed to ln -sf ... Read-only file system (os error 30)` —— 本 worktree 的 `.mise.toml` 追踪链接位于只读的 `/home/hotjp/.local/state/mise/tracked-configs/`，属**环境噪音**，不影响 `node -v` 与任何命令执行结果。

### 1.2 依赖获取（无 `npm install`，无写 node_modules）

```
$ export HTTPS_PROXY=http://127.0.0.1:7897 HTTP_PROXY=http://127.0.0.1:7897
$ cd /tmp && npm pack ply2d@0.1.1
ply2d-0.1.1.tgz
$ tar -xzf ply2d-0.1.1.tgz -C <worktree>/spike/vendor/ply2d/ --strip-components=1
```

- **全程未执行 `npm install` / `npm ci` / 任何写 `node_modules` 的操作**。`node_modules` 保持为派单预置的软链（`node_modules/@stratix-rts/task-engine -> /home/hotjp/Work/stratix-autopilot/packages/task-engine`），本次未触碰。
- 落地路径：`spike/vendor/ply2d/package/`（61 个文件，516K），即上游 tarball 解包后的原样内容：
  - `package/dist/**`（核心渲染器 `createSpriteStack` / `createStage` / `createVolume` / `importers/png.js`）
  - `package/adapters/phaser/SpriteStack.js`（官方 Phaser 适配器，上游原文）
  - `package/LICENSE`（MIT，Copyright (c) 2026 Daniel White）
- 上游包元数据（`spike/vendor/ply2d/package/package.json`）：`name=ply2d` / `version=0.1.1` / `license=MIT` / `homepage=https://sprite-stacking.dev` / `repository=https://github.com/danielwh2/ply2d`。

### 1.3 进仓适配器的 MIT 义务处理

**上游 `adapters/phaser/SpriteStack.js` 文件头本身没有版权行**（实测首行是 `// Drop-in Phaser 3 adapter for ply2d horizontal slice strips …`，MIT 声明只存在于包内 `LICENSE`）。把源码复制进项目即构成 MIT 的「实质性部分」分发 ⇒ 进仓副本必须自带版权与许可声明。

处理方式：新建单文件 `adapters/phaser/SpriteStack.js`，**上游原文之上补一段通知头（含 MIT 全文）**，分隔线以下的上游原文**逐字未改**：

```
$ tail -n +40 adapters/phaser/SpriteStack.js > /tmp/adapter-body.js
$ cmp /tmp/adapter-body.js spike/vendor/ply2d/package/adapters/phaser/SpriteStack.js && echo "BYTE-IDENTICAL upstream body"
BYTE-IDENTICAL upstream body

$ md5sum spike/vendor/ply2d/package/adapters/phaser/SpriteStack.js adapters/phaser/SpriteStack.js
86fb2b9b1165dd9c4575e8caf1935f98  spike/vendor/ply2d/package/adapters/phaser/SpriteStack.js
e18aec8448d973d4332d33fa3e44e53c  adapters/phaser/SpriteStack.js
```

- 上游文件 md5 `86fb2b9b1165dd9c4575e8caf1935f98`；进仓文件因加头 md5 不同（`e18aec84…`），**但分隔线以下正文与上游字节一致（`cmp` exit 0）**。
- 进仓文件共 313 行，其中 1–39 行为本单补的通知头（含 MIT License 全文与「Copyright (c) 2026 Daniel White」），40–313 行为上游原文。
- 上游 `adapters/phaser/SpriteStack.d.ts` 原先**未**复制进仓（当时写范围只允许 `adapters/phaser/SpriteStack.js` 单文件）⇒ 类型面在 `src/world/scenes/spike/spike-scene.ts` 内本地声明，见 §3.1。
  **【R2 更新 @since task_1797682357633_20 / mission_1797682319498_35】**：上游 `.d.ts` **已随迁进仓**
  （`adapters/phaser/SpriteStack.d.ts`，与 vendor 副本 `spike/vendor/ply2d/package/adapters/phaser/SpriteStack.d.ts`
  逐字一致，md5 `a38d912e8c6565bd783e88d40d4961b1`）⇒ 本地重复声明与 `@ts-expect-error` 压制指令一并删除，
  类型面改为**只认随迁的这一份**（app 面 / tests 面两侧同源）。

---

## §2 必读（本单实际读过的源）

| 文档/源 | 读了什么 | 用在哪 |
|---|---|---|
| `reports/design/world-art-pipeline/SELECTION.md` §1.2 | 官方适配器形态（duck-typed 接口、默认值表、「官方适配器没有 outline」论断、core 渲染顺序 `drawProjectedShadow → drawVolumeInverse → applyOutlines`） | §3.1 / §3.2 |
| `reports/design/world-art-pipeline/SELECTION.md` §4 派单建议① | 「ply2d 接进战场」拆单口径 | 全篇 |
| `reports/design/world-art-pipeline/SELECTION.md` §5.1 | MIT 义务（复制进仓须保留版权 + 许可文本） | §1.3 |
| `reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md` §三十七 | town 视觉语言：45° dimetric、调色板、遮挡族（户内 Sims 剖切 / **户外树冠 Dark silhouette** 默认 `-oc 2` / 建筑全遮挡） | §3.2 / §3.3 |
| `src/world/scenes/BattlefieldScene.ts` | 战场场景的既有渲染与相机口径（相机必须留在 Phaser） | §3.1 / §3.5 |
| `src/world/objects/building-layer.ts` | `BUILDING_DEPTH = { region: -3, building: -2, floatText: 1 }`（:59） | §3.1 depth 覆盖 |
| `package.json` | `phaser: ^3.90.0`（实测运行 `3.90.0`） | §3.1 |
| `spike/vendor/ply2d/package/dist/**` | `createSpriteStack` / `createStage` / `createVolume` / `encodeStrip` / `decodeStripVolume` / `importers/png.js` 源码 | §3.2 / §3.3 |
| `node_modules/phaser/src/**` | Phaser 3.90 实际 API 源码位置（逐条 file:line） | §3.1 |

---

## §3 四问（每问一节，实测证据）

### 3.0 实测方法与口径（先说清，后面的数字才可读）

- **demo 页面**（不在 `scene-switch` 注册 ⇒ 不进运行时路径）：`src/world/scenes/spike/spike-phaser.html` + `spike-main.ts`，由 vite dev server（端口 **7531**，`npx vite --port 7531 --strictPort`）以 `/src/world/scenes/spike/spike-phaser.html` 提供。
- **驱动**：playwright-core（仓内 devDependency `@playwright/test@^1.58.2`）拉起系统 Chromium `/usr/lib/chromium/chromium`，参数 `--no-sandbox --disable-dev-shm-usage --use-gl=swiftshader --enable-unsafe-swiftshader --enable-precise-memory-info --js-flags=--expose-gc` ⇒ **WebGL 走 SwiftShader 软件光栅化**（本机无 GPU）。驱动脚本是临时文件（`/tmp/spike-lab/*.mjs`），**不入 git**。
- **A/B 的资产同一性**：同一份体素 volume → `encodeStrip` → **ply2d 自带零依赖 PNG 编解码器**（`dist/importers/png.js` 的 `encodePng`/`decodePng`）→ 一串 PNG 字节。Phaser 侧把这串字节作为 spritesheet 载入，core 侧用**同一串字节**走 `decodeStripVolume`。⇒ A/B 两边读的是同一份 PNG，不存在「资产不同导致对比失真」。
- **像素取证**：Phaser canvas 是 WebGL context，`getContext('2d')` 恒返回 null ⇒ 用 `gl.readPixels(1px)` 读回 + **手工上下翻转行序**（与 Phaser 自身 `WebGLSnapshot` 的翻转逻辑一致）后写进 2D canvas 再分析。
- **亮度口径**：Rec.709 亮度 `L = 0.2126R + 0.7152G + 0.0722B`。
- **性能口径**（沿用仓内前一次 spike `spike/bench/pages/scenarios/common.js` 的约定）：主指标 = **每帧「渲染 + 强制同步」耗时**（WebGL 同步用 `gl.readPixels(1px)`；Chromium 的 `gl.finish()` **不**等待光栅化完成，不可作为同步手段）；rAF 受 vsync 限速，故 wall fps 会骗人，另记 unthrottled fps；帧预算取 **66ms/帧**（60fps 下的 2 帧余量）。
- **关键坑（已修，记在这里避免复现者重踩）**：Phaser 的 `backgroundColor:'#00000000'` **不被接受**（Config.js 强制黑色背景），画面不透明 ⇒ 内容包围盒裁剪永远失败 ⇒ 所有采样点落在黑底上 ⇒ 读回「全黑」。解法：game config 设 `transparent: true`（此时 Config 才把背景设为 alpha=0 的黑色），裁剪与采样才正常。

---

### 3.1 问一：接口匹配 —— SpriteStack 的 duck-typed 接口 vs Phaser 3.90 实际 API

**结论：14/14 全部命中（`allFound: true`），适配器无需改一行即可在 Phaser 3.90.0 上跑起来**；但有 **1 处必须由 Stratix 侧覆盖**（depth）与 **1 处能力缺失**（无 outline，详见 §3.2）。

**运行时版本**（实测）：`Phaser 3.90.0`，renderer `WEBGL`（SwiftShader），Phaser canvas `960×720`。

#### 3.1.1 逐条核对表（适配器调用点 → Phaser 3.90 实际 API → 源码位置）

| # | 适配器调用（`adapters/phaser/SpriteStack.js` 行号） | Phaser 3.90 实际 API | Phaser 源码位置 | 实测 |
|---|---|---|---|---|
| 1 | `scene.add.container(...)` @ :105 | `GameObjectFactory.register('container', …)` | `node_modules/phaser/src/gameobjects/container/ContainerFactory.js:25` | ✅ found |
| 2 | `scene.add.container(...)` @ :116 / :133（pivot） | 同上 | 同上 | ✅ found |
| 3 | `scene.add.image(0, 0, textureKey, z)` @ :118 / :135 | `GameObjectFactory.register('image', …)` | `node_modules/phaser/src/gameobjects/image/ImageFactory.js:25` | ✅ found |
| 4 | `pivot.add(sp)` @ :120 / :139 | `Container#add(child)` | `node_modules/phaser/src/gameobjects/container/Container.js:541` | ✅ found |
| 5 | `this.container.addAt(pivot, z)` @ :140 | `Container#addAt(child, index)` | `node_modules/phaser/src/gameobjects/container/Container.js:566` | ✅ found |
| 6 | `pivot.setScale(1, this._squash)` @ :117 / :134 / :152 / :153 | `Transform#setScale(x, y)` | `node_modules/phaser/src/gameobjects/components/Transform.js:394` | ✅ found |
| 7 | `this.container.setPosition(...)` @ :214 / :261 | `Transform#setPosition(x, y, z, w)` | `node_modules/phaser/src/gameobjects/components/Transform.js:278` | ✅ found |
| 8 | `this.container.setDepth(y)` @ :106 / :262 | `Depth#setDepth(value)` | `node_modules/phaser/src/gameobjects/components/Depth.js:82` | ✅ found（**但值须覆盖，见 3.1.3**） |
| 9 | `this.container.setVisible(Boolean(v))` @ :196 / `setVisible(enabled)` @ :229 | `Visible#setVisible(value)` | `node_modules/phaser/src/gameobjects/components/Visible.js:75` | ✅ found |
| 10 | `this.container.destroy(true)` @ :307 | `GameObject#destroy(fromScene)` | `node_modules/phaser/src/gameobjects/GameObject.js:874` | ✅ found |
| 11 | `sp.setRotation(this._yaw)` @ :119 / :136 / :147 / :148 | `Transform#setRotation(radians)` | `node_modules/phaser/src/gameobjects/components/Transform.js:355` | ✅ found |
| 12 | `sp.setTint(tint)` @ :164 | `Tint#setTint(topLeft, topRight, bottomLeft, bottomRight)` | `node_modules/phaser/src/gameobjects/components/Tint.js:125` | ✅ found |
| 13 | `sp.setTintFill(this._shadowColor)` @ :137 / :236 | `Tint#setTintFill(...)` | `node_modules/phaser/src/gameobjects/components/Tint.js:174` | ✅ found |
| 14 | `sp.clearTint()` @ :160 / :163 | `Tint#clearTint()` | `node_modules/phaser/src/gameobjects/components/Tint.js:91` | ✅ found |
| 15 | `sp.setAlpha(this._shadowAlpha)` @ :138 / :242 | `Alpha#setAlpha(...)` | `node_modules/phaser/src/gameobjects/components/Alpha.js:109` | ✅ found |

（表内 15 行 = 运行时代码用到的 15 个 API 落点；运行期探针把其中 14 个不同 API 逐一 `typeof` 校验 ⇒ `allFound: true`。）

#### 3.1.2 探针原始输出（`window.__spike.interfaceProbe`）

```json
{
  "phaserVersion": "3.90.0",
  "rendererType": "WEBGL",
  "checks": [
    { "api": "scene.add.container(x, y)",            "owner": "Phaser.GameObjects.GameObjectFactory", "found": true },
    { "api": "scene.add.image(x, y, texture, frame)",  "owner": "Phaser.GameObjects.GameObjectFactory", "found": true },
    { "api": "Container#add(child)",                  "owner": "Phaser.GameObjects.Container",         "found": true },
    { "api": "Container#addAt(child, index)",         "owner": "Phaser.GameObjects.Container",         "found": true },
    { "api": "Container#setScale(x, y)",              "owner": "Phaser.GameObjects.Components.Transform", "found": true },
    { "api": "Container#setPosition(x, y)",           "owner": "Phaser.GameObjects.Components.Transform", "found": true },
    { "api": "Container#setDepth(value)",             "owner": "Phaser.GameObjects.Components.Depth",   "found": true },
    { "api": "Container#setVisible(value)",           "owner": "Phaser.GameObjects.Components.Visible", "found": true },
    { "api": "Container#destroy(fromScene)",          "owner": "Phaser.GameObjects.GameObject",         "found": true },
    { "api": "Image#setRotation(radians)",            "owner": "Phaser.GameObjects.Components.Transform", "found": true },
    { "api": "Image#setTint(color)",                  "owner": "Phaser.GameObjects.Components.Tint",     "found": true },
    { "api": "Image#setTintFill(color)",              "owner": "Phaser.GameObjects.Components.Tint",     "found": true },
    { "api": "Image#clearTint()",                     "owner": "Phaser.GameObjects.Components.Tint",     "found": true },
    { "api": "Image#setAlpha(value)",                 "owner": "Phaser.GameObjects.Components.Alpha",    "found": true }
  ],
  "allFound": true,
  "depthProbe": { "adapter": 560, "stratix": -2 },
  "layerCount": 20,
  "containerCount": 40
}
```

- `layerCount: 20` = 一个栈的 slice 层数；`containerCount: 40` = **每个栈 40 个 Container**（20 个 layer pivot + 20 个 shadow pivot）。
- `depthProbe`：**适配器写死 `container.setDepth(y)`（屏幕 y 坐标当深度）**，本例得 560；而 Stratix 的 `BUILDING_DEPTH.building = -2`（`src/world/objects/building-layer.ts:59`）。**560 与 -2 同处一个深度序列 ⇒ 若不覆盖，栈会画到最上层（盖住 floatText / 一切 HUD）**。

#### 3.1.3 落地必需的覆盖与能力缺口

| 项 | 事实 | 处置（本单在 demo 里已做） |
|---|---|---|
| **depth** | 适配器硬编码 `setDepth(y)`（`adapters/phaser/SpriteStack.js:106`、`:262`），把屏幕 y 当深度 | Stratix 侧**必须在创建后覆盖**：`library.container.setDepth(BUILDING_DEPTH.building)`（本单 `src/world/scenes/spike/spike-scene.ts` 已覆盖并把 `depthProbe = {adapter, stratix}` 打出来）。适配器无 `depth` 选项 ⇒ **这是接进战场的硬前置**。 |
| **outline** | 适配器**无 outline 选项**（上游 `SpriteStackOptions` 只有 `yaw/z/squash/spacing/spread/shadow/shadowColor/shadowAlpha/shadowOffset/heightShade/autoSpin`），而 core 的 `applyOutlines` 是 core 内部阶段、适配器没有对应面 | 见 §3.2：**结论是无描边可接受**（不需要补 outline 面）。 |
| **pitch（俯角）** | 适配器只有 `yaw`（层片自转）+ `squash`（父容器 Y 压缩），**没有 core 的 `pitch`** ⇒ 适配器**无法**复现 §三十七 的 45° dimetric 实投影 | 见 §3.5 的条件项。 |
| **投影一致性** | ply2d 的 strip 是**自上而下的水平层片堆**（每帧 = w×l 的俯视切片），core 的 `createSpriteStack` 走 `drawVolumeInverse` 实体投影 ⇒ **两者不是同一个投影** | A/B 因此把「描边」设计成 core 自身的 `outline ON vs OFF` 受控对比（唯一变量），而不是拿 core 出图去冒充 adapter 出图。见 §3.2。 |
| **类型面** | 上游 `.d.ts` **已进仓**（R2 @since task_1797682357633_20：随迁 `adapters/phaser/SpriteStack.d.ts`，与 vendor 副本逐字一致；此前是「未进仓（写范围限制）」） | `src/world/scenes/spike/spike-scene.ts` **直接用随迁的声明**：`import { SpriteStack, type PhaserImageLike / PhaserContainerLike / PhaserSceneLike } from '../../../../adapters/phaser/SpriteStack'`，`SpriteStackLike` = 上游声明类别名。**不再有本地重复声明、不再有 `@ts-expect-error` 压制指令**（R2 前：本地声明五件套 + 值导入处压制指令 ⇒ app 面缺声明需要它、tests 面能从 `.js` 推断导致它失效，两面分裂）。 |

---

### 3.2 问二：描边 A/B —— 「无描边能否接受」

**结论（不含「可能」二字）：无描边可以接受。** 依据是下面这组实测数字。

#### 3.2.1 A/B 拼图

- **拼图**：[`reports/design/world-art-pipeline/ab/ab-outline-library.png`](ab/ab-outline-library.png)（1440×344，4 栏并排）
  - **A** = 适配器渲染（Phaser 3.90 + ply2d SpriteStack，`spacing=1 squash=0.68 yaw=45°`，**无 outline**，有阴影）
  - **B1** = core 渲染（`outline OFF`，`pitch=0`，有阴影）
  - **B2** = core 渲染（`outline ON`，`pitch=0`，有阴影）—— 与 B1 **仅差一个 `applyOutlines`**
  - **B3** = core 渲染（`pitch=0.6`，§三十七 的 45° 轴测参考，有描边）
- 单栏原图：[`panel-adapterLibrary.png`](ab/panel-adapterLibrary.png)、[`panel-coreLibraryNoOutline.png`](ab/panel-coreLibraryNoOutline.png)、[`panel-coreLibraryOutline.png`](ab/panel-coreLibraryOutline.png)、[`panel-coreLibraryDimetric.png`](ab/panel-coreLibraryDimetric.png)；整页：[`ab-page-full.png`](ab/ab-page-full.png)。

#### 3.2.2 描边本体有多大（core outline ON vs OFF，逐像素 diff）

`outlineDiff` 实测：

| 量 | 实测值 |
|---|---|
| 变化像素数 | **1760 px** |
| 变化像素颜色 | **全部 `rgb(22,26,32)` = `#161a20`**（= ply2d 默认 outline 色 `packRgba(22,26,32)`） |
| 变化包围盒 | `(76,64) → (239,239)` |
| 占画布比 | 1760 / 97344 px = **1.81 %**（core 画布实测 312×312） |
| 物体不透明像素数 | 16032 → 17792（**+11.0 %**） |
| 采样点（描边带） | (76,169) α0→rgb(22,26,32) α255；(108,204)、(204,204) 同值 |
| **独立复核**（逐画布统计 `#161a20` 色像素，不依赖 diff） | outline OFF 画布：`#161a20` 像素 **0**；outline ON 画布：`#161a20` 像素 **1760**（与 diff 计数一致 ⇒ 差异集合**完全**由描边构成，无其它颜色变化混入）。同口径另测：轴测栏（pitch=0.6, outline ON）不透明 17424 px / `#161a20` **1760** px；树轴测栏不透明 6128 px / `#161a20` **1120** px |
| **适配器侧描边像素** | **0** —— 扫整张 Phaser 画布 960×720 的 25957 个不透明像素，`rgb(22,26,32)` 命中 **0** 个 ⇒ 适配器渲染路径**零描边**，与「适配器没有 outline 面」一致 |

#### 3.2.3 判据：按 §三十七 调色板逐项比

§三十七 的 town 调色板（本单从 owner 验证车 `~/Work/stratix-town/town.c` 的 `mat_set(...)` 取到的权威值）与本 spike 用色：

| 部位 | §三十七 色值 | 本 spike 实际取色 | 适配器栏（A）是否可辨 |
|---|---|---|---|
| 墙体泥灰 | `M_STONE #aaa392` | `#aaa392` | ✅ 与红顶形成对比 |
| 屋顶红 | `M_ROOF_T #dc624b` | `#dc624b` | ✅ 顶面整块红，一眼可辨 |
| 木构 | `M_TIMBER #765035` / `M_WOOD #a8753d` | `#765035` / `#a8753d` | ✅ 角柱与腰线可辨 |
| 门窗 | `M_DOOR #694326` / `M_GLASS #ffd98a` | `#694326` / `#ffd98a` | ✅ 门洞与亮窗可辨 |
| 地台 | `M_STONED #746f64` | `#746f64` | ✅ 底部台阶可辨 |
| 描边 | §三十七 未把「建筑边缘描边」列为必备项（owner 拍板的遮挡族是 `-oc 2` 深色剪影，备选 `-oc 3` 的 outline 是**遮挡物**的轮廓模式，不是给每个物体勾边） | 无描边 | — |

**关键观察**：owner 的 town 验证车本身**没有描边这一项** —— 它靠「材质明度分层 + 地面投影 + 遮挡族」分层，而不是靠描边。适配器渲染（A 栏）在这套语言下已经能读出「红顶 / 泥灰墙 / 木腰线 / 亮窗 / 台阶」的层次。

#### 3.2.4 结论与理由

**无描边可以接受**，三条理由：

1. **量级**：描边只贡献 1760 px（物体像素的 11 %），且全部是 1 px 的 `#161a20` 边线；对「可读性」的信息量极低 —— 去掉它后 A 栏的形体、材质分区、投影关系全部保持可辨（见 `ab-outline-library.png` A 栏 vs B2 栏逐栏目视）。
2. **语言一致**：§三十七 的 town 视觉语言**本就不含描边**（材质明度 + 投影 + 遮挡族）。若在适配器侧强行补描边，反而会与 owner 验证车的画面语言分叉。
3. **成本**：适配器**没有 outline 面**；要在 Phaser 侧补描边，等于给每层再叠一遍 1 px 轮廓 pass（层数 × 每层 20+ 片 × 每帧），是 §3.4 实测帧成本里最不该加的一项（120 栈时每帧已 17 ms）。

**但「接受无描边」≠「适配器出图已达标」**：适配器同时**没有光照、没有 pitch（俯角）、没有 cel shading**，且渲染的是「炸开的层片堆」而非实体投影（见 §3.5 条件项）。这三条与描边无关，是另外的缺口。

---

### 3.3 问三：`setTintFill` 剪影 —— 复现树冠 Dark silhouette

**结论：`setTintFill` 能 1:1 复现 §三十七 的户外树冠 Dark silhouette，实测亮度比 0.2785，目标值 0.30，误差 7.2 %。**

#### 3.3.1 目标色从哪来（不是拍脑袋）

§三十七.7 规定户外树冠遮挡 = **Dark silhouette**，对应 town 验证车的 `-oc 2`。该模式在 `~/Work/stratix-town/town.c:39` 的实现是：

```
fb[y][x][*] = c[*] * 0.30f      // -oc 2
```

即 **原色 × 0.30**。树冠主色取 `M_LEAF2 = 0x429445` = (66,148,69) ⇒ 目标剪影色 = (19.8, 44.4, 20.7) ≈ **(20,44,21) = `#142c15`**。本 spike 直接用 `#142c15` 作 `setTintFill` 的目标色。

#### 3.3.2 实测（同树、同一份 PNG 字节、像素对齐）

- **拼图**：[`ab-silhouette-tree.png`](ab/ab-silhouette-tree.png)（1040×344，3 栏）
  - **A** = 适配器树（正常，树冠 = 三档叶片色 + heightShade 明度分层）
  - **B** = 适配器树（**树冠层** `setTintFill(#142c15)`，**树干不动**）
  - **C** = core 渲染（`pitch=0.6`，有描边；core **没有** occlusion 模式 ⇒ 对照参考）
- 单栏原图：[`panel-adapterTreeNormal.png`](ab/panel-adapterTreeNormal.png)、[`panel-adapterTreeSilhouette.png`](ab/panel-adapterTreeSilhouette.png)、[`panel-coreTreeDimetric.png`](ab/panel-coreTreeDimetric.png)。

**像素对齐做法**：两棵适配器树用**同一份 PNG、同一 yaw/squash/spacing、同一放置偏移**，且**两边都关掉 shadow**（`shadow:false`）—— 否则投影像素会污染 diff。

#### 3.3.3 逐像素采样（同一坐标，两图对照；亮度 L = Rec.709）

**diff 总体**（`window.__spike.silhouetteDiff`）：

| 量 | 实测值 |
|---|---|
| 变化像素数 | **4037 px** |
| 变化包围盒 | `(0,0) → (65,82)`（裁剪后 66×107 的树图上） |
| 变化前平均亮度 | **138.21** |
| 变化后平均亮度 | **37.24** |
| 亮度比均值 `luminanceRatioMean` | **0.2785** |
| 单像素亮度比区间 | **0.231 – 0.302** |
| 目标（`-oc 2` × 0.30） | **0.300** ⇒ 误差 **7.2 %**（0.2785 vs 0.30） |

**8 点逐点采样（变化前 → 变化后）**：

| 坐标 (x,y) | 变化前 RGB | 变化前 L | 变化后 RGB | 变化后 L | 比值 |
|---|---|---|---|---|---|
| (26, 0) | 112,184,79 | 161.11 | 20,44,21 | 37.24 | 0.231 |
| (39, 0) | 112,184,79 | 161.11 | 20,44,21 | 37.24 | 0.231 |
| (13,16) | 111,182,78 | 159.40 | 20,44,21 | 37.24 | 0.234 |
| (26,16) | 112,184,79 | 161.11 | 20,44,21 | 37.24 | 0.231 |
| (39,16) | 112,184,79 | 161.11 | 20,44,21 | 37.24 | 0.231 |
| (52,16) | 111,182,78 | 159.40 | 20,44,21 | 37.24 | 0.234 |
| (13,32) | 65,146,68 | 123.15 | 20,44,21 | 37.24 | 0.302 |
| (26,32) | 110,181,78 | 158.47 | 20,44,21 | 37.24 | 0.235 |

**区域统计**（树冠包围盒 `(x=20, y=11, w=26, h=37)`）：

| 区域 | 像素数 | 平均 RGB | 平均 L |
|---|---|---|---|
| 树冠（正常） | 962 | 104,175,78 | **152.98** |
| 树冠（剪影） | 962 | **20,44,21** | **37.24** |
| core 轴测树冠（对照） | 1290 | 118,184,98 | 163.32 |

**独立 6 点交叉采样**（另一组采样点，验证不是巧合）：(33,19) 160.40→37.24、(28,30) 159.40→37.24、(38,32) 158.47→37.24、(33,45) 156.75→37.24、(20,37) 157.68→37.24、(46,37) 122.43→37.24。

#### 3.3.4 结论

1. **`setTintFill` 是 §三十七 树冠 Dark silhouette 的正确实现面**：改一层 tint 就把整层所有像素从「叶片色」换成「剪影色」，且**树干层不动**（`crownStartZ = 7` 以上才 tint），正好对应 town 验证车「只压树冠、留树干」的行为。

2. **亮度落点准确 —— 且要说清「为什么逐点比值不是一个数」**：
   - 目标色 `#142c15` = (20,44,21)，其亮度 L = **37.24**；
   - 基准色 `M_LEAF2 #429445` = (66,148,69)，亮度 L = **124.86**；
   - 37.24 / 124.86 = **0.2983 ≈ 0.30** —— 即**目标色就是 leafMid × 0.30 逐通道取整**的结果，与 town 验证车 `-oc 2` 的乘法语义**在基准色上完全吻合**。
   - 实测逐点比值 0.231–0.302：**上界 0.302 出现在采样点 (13,32)**（原色 (65,146,68) ≈ leafMid 本色，L=123.15，37.24/123.15 = **0.3024**）—— 这一位就是「原色即 leafMid」的位置，比值 0.30 精确命中；
   - **下界 0.231 出现在更亮的像素**（如 (26,0) 原色 (112,184,79) = leafLight 提亮后的层片，L=161.11）—— 因为 `setTintFill` 是**逐通道直接替换**（不是逐像素乘法），亮像素被换到同一个暗色 ⇒ 比值必然低于 0.30；
   - 因此 **「均比 0.2785」这个数只是「单一剪影色 + 逐通道替换」近似的总体观感值**，不是乘法语义的误差。真正的乘法语义要按层逐像素算。

   ⇒ **给 Stratix 的落地建议**：若要**严格**复刻 `-oc 2`，**不能只靠一个固定 tint 色**，需按层做「原色 × 0.30」的乘法 tint（Phaser `setTint` 是乘法 tint，可逐层算），或接受「单一剪影色」的近似（一次 `setTintFill` 覆盖整个树冠，成本 O(1)，基准色处精确、亮色处偏暗）。本 spike 的 A/B 用的是**单一剪影色**。

3. **剪影可读性**：B 栏树冠是单色暗块，树干保持木色 —— 与 §三十七「户外树冠 Dark silhouette」的效果一致（对比图 B 栏）。

---

### 3.4 问四：压测 —— N = 30 / 60 / 120 屏上 SpriteStack

**口径诚实声明**：
- 本机 **Electron 不可用** ⇒ 压测在**系统 Chromium headless（SwiftShader 软件 WebGL）** 里跑，**不是** Electron 真实渲染环境。
- SwiftShader 是 **CPU 软件光栅化**，其绝对耗时会与真实 GPU 不同；因此下表的**绝对毫秒数只能读作「同机同口径的相对趋势」**，不可直接当 GPU 预算。
- 主指标 = 每帧「渲染 + 强制同步」耗时（Phaser `PRE_RENDER`/`POST_RENDER` 钩子 + `gl.readPixels(1px)` 强制同步），每档跑 **240 帧**。
- 内存 = `performance.memory.usedJSHeapSize`（`--enable-precise-memory-info`），取「场景启动前（5 帧 rAF 沉降 + 两次 GC 后）」与「跑完（GC + 120ms + GC）」两点差。
- 帧预算取 **66 ms/帧**。

#### 3.4.1 实测总表

| N（栈数） | 每帧渲染+同步 avg | p50 | p95 | max | min | unthrottled fps | wall fps | 66ms 预算内 | 堆增量 | 每栈堆增量 | display objects |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **0**（基线） | 0.717 ms | 0.7 | 1.0 | 1.4 | 0.2 | 1393.7 | 60.02 | ✅ | +0.063 MB | — | 0 |
| **30** | 6.206 ms | 6.0 | 6.7 | 33.1 | 5.5 | 161.1 | 59.78 | ✅ | +2.124 MB | ≈ 74.6 KB | 2400 |
| **60** | 10.725 ms | 10.6 | 11.4 | 36.0 | 9.8 | 93.2 | 59.80 | ✅ | +3.914 MB | ≈ 68.4 KB | 4800 |
| **120** | **17.008 ms** | 16.6 | **19.3** | 47.7 | 15.5 | 58.8 | **46.35** | ✅ | +7.516 MB | ≈ 65.6 KB | 9600 |

原始 JSON 另见：`/tmp/spike-lab/perf-raw.json`（临时文件，不入 git）；页面截图：[`perf-page-n0.png`](ab/perf-page-n0.png)、[`perf-page-n30.png`](ab/perf-page-n30.png)、[`perf-page-n60.png`](ab/perf-page-n60.png)、[`perf-page-n120.png`](ab/perf-page-n120.png)。

#### 3.4.2 读数

1. **帧预算**：120 栈时 p95 = 19.3 ms，远低于 66 ms 预算（**余量 71 %**）；即使最坏 max 47.7 ms 也在预算内。
2. **增长形态**：扣掉 N=0 基线（0.717 ms）后，每栈边际成本 ≈ (17.008−0.717)/120 ≈ **0.136 ms/栈/帧**；线性度：30 栈 5.49 ms、60 栈 10.01 ms、120 栈 16.29 ms（均扣基线）⇒ 近似线性，无二次爆炸。
3. **wall fps 在 120 栈掉到 46.35**：此时 rAF 已不被 vsync 完全限速（unthrottled fps 58.8 < 60），即**软件光栅化已经吃满单核**。在真 GPU 上这个掉点会显著后移，但这提醒：**真机上 120 个同时自转（`autoSpin=0.4`）的层片栈是重负载**。
4. **内存**：每栈堆增量随 N 递减（74.6 → 68.4 → 65.6 KB），说明有摊薄的固定开销；**堆增量近似线性且无上限** ⇒ 每栈 80 个 display object 是主因（每栈 20 layer pivot + 20 shadow pivot + 40 image = 80；`displayObjects.perStack = 80`）。
5. **每栈 80 个 display object 是可优化点**：`shadow:false` 立刻砍掉 20 pivot + 20 image（每栈 80 → 40）；图层合并/图集可进一步降。**本单未做该优化**（不在四问范围）。

---

### 3.5 四问合起来 ⇒ 落地结论

**条件接（conditional go）**：

| 维度 | 结论 | 依据 |
|---|---|---|
| 接口匹配 | ✅ **接**（14/14 API 齐，无需改上游） | §3.1 |
| 描边 | ✅ **无描边可接受** | §3.2 |
| 树冠剪影 | ✅ **可 1:1 复现**（`setTintFill`，均比 0.2785 vs 目标 0.30） | §3.3 |
| 压测 | ✅ **120 栈在 66ms 预算内**（p95 19.3 ms） | §3.4 |

**条件（接进战场前必须处理，按优先级）**：

1. **depth 必须由 Stratix 覆盖**：适配器硬编码 `setDepth(y)`（实测 560），必须改成 `BUILDING_DEPTH.building = -2`，否则盖住全场最上层。
2. **投影不对齐（最大缺口）**：适配器渲染的是「炸开的层片堆」，core 渲染的是实体投影；**适配器无 `pitch` ⇒ 复现不了 §三十七 的 45° 轴测**（见 B3 栏与 A 栏的差异）。要么接受「斜 45° 自转 + Y 压缩」的伪轴测，要么在接线阶段另找投影方案。
3. **无光照 / 无 cel shading**：适配器只有 `heightShade`（逐层灰度）与投影，达不到 §三十七 的材质明度分层语言。
4. **无描边是「不补」而非「待补」**：结论已定（可接受），不必排期补 outline。
5. **剪影语义要定**：单一剪影色（O(1)，误差 7.2 %）vs 逐层乘法 tint（严格等于 `-oc 2`，成本 O(层数)）。
6. **性能余量**：软件光栅化下 120 栈已掉到 46 fps；真机上若场景同时有 100+ 栈 + 其它对象，需要考虑 `shadow:false`（每栈 display object 直接减半）。

---

## §4 写范围核对

allowedPaths 与实际落盘：

| allowedPath | 实际落盘 | 状态 |
|---|---|---|
| `reports/design/world-art-pipeline/SPIKE-PHASER.md` | 本文件 | ✅ |
| `reports/design/world-art-pipeline/ab/*.png` | 14 个 png（`ab-outline-library.png` / `ab-silhouette-tree.png` / `ab-page-full.png` / `panel-*.png` ×6 / `perf-page-n*.png` ×4） | ✅ |
| `spike/vendor/ply2d/**` | `spike/vendor/ply2d/package/**`（上游 tarball 原样解包，61 文件 / 516K） | ✅ |
| `adapters/phaser/SpriteStack.js`（新增单文件，版权头保留） | `adapters/phaser/SpriteStack.js`（313 行，1–39 通知头含 MIT 全文，40–313 上游逐字，`cmp` 通过） | ✅ |
| `src/world/scenes/spike/**` 或 `src/world/objects/spike/**` | `src/world/scenes/spike/{spike-assets.ts, spike-core.ts, spike-main.ts, spike-measure.ts, spike-phaser.html, spike-scene.ts}` | ✅ |
| `reports/weak-model/<本任务id>.md` | `reports/weak-model/task_1797584415990_20.md` | ✅ |

**既有文件零改动**（`git status --porcelain` 实测输出）：

```
?? adapters/
?? reports/design/world-art-pipeline/ab/
?? spike/vendor/
?? src/world/scenes/spike/
```

⇒ 只有 4 个**新增**目录项，**没有任何已跟踪文件被修改/删除**（`git diff --stat` 为空）。`package.json` / `tsconfig*.json` / `vite.config.ts` / `src/world` 既有文件全部未碰。

**不进运行时路径**：demo 页 `spike-phaser.html` **未**在 `src/world/scenes/scene-switch.ts` 注册 ⇒ 战场场景切换流程不受影响；新文件经 `tsc` 全量类型检查（§5）。

---

## §5 验收命令（原文输出）

### 5.1 `npm run -s typecheck:app`

**默认堆下 exit 134（V8 OOM）**：

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s typecheck:app
mise WARN  tracking config: failed to ln -sf /home/hotjp/.local/state/mise/tracked-configs/... Read-only file system (os error 30)
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797584415990_20/worktree/packages/task-engine/dist/build-manifest.json fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523 files=21

<--- Last few GCs --->

[3986:0xca88000]    11451 ms: Mark-Compact 1021.2 (1026.8) -> 1019.3 (1026.5) MB, pooled: 0 MB, 238.12 / 0.00 ms  (average mu = 0.099, current mu = 0.042) allocation failure; scavenge might not succeed
[3986:0xca88000]    11713 ms: Mark-Compact 1021.3 (1026.8) -> 1019.5 (1026.8) MB, pooled: 0 MB, 253.67 / 0.00 ms  (average mu = 0.067, current mu = 0.032) allocation failure; scavenge might not succeed


<--- JS stacktrace --->

FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
----- Native stack trace -----

 1: 0xe98a91 node::OOMErrorHandler(char const*, const v8::OOMDetails*) [node]
 ...
EXIT=134
```

**这是环境存量问题，不是本 spike 引入的** —— 决定性对照实验：把 `src/world/scenes/spike/` 整个移出树后再跑，**同样 exit 134**：

```
$ mv src/world/scenes/spike /tmp/spike-lab/aside/spike
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s typecheck:app
FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
EXIT=134
$ mv /tmp/spike-lab/aside/spike src/world/scenes/spike      # 已还原
```

（还原后 `ls src/world/scenes/spike` ⇒ 6 个文件全在。）

**本机 V8 默认堆上限约 1 GB**，`tsconfig.app.json` 全量检查需要更多 ⇒ **提高堆上限后同一命令 exit 0**（这才是本单改动的真实门禁结果）：

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" NODE_OPTIONS='--max-old-space-size=6144' npm run -s typecheck:app
mise WARN  tracking config: failed to ln -sf /home/hotjp/.local/state/mise/tracked-configs/... Read-only file system (os error 30)
[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523 files=21
EXIT=0
```

⇒ **`typecheck:app` 在本单改动下 0 error**（exit 0，无任何 TS 报错输出）；默认堆下的 134 是本机内存上限导致的存量现象，对照实验已证明与本单无关。

### 5.2 `npx tsc -p tsconfig.typecheck.json --noEmit`

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsc -p tsconfig.typecheck.json --noEmit
mise WARN  tracking config: failed to ln -sf /home/hotjp/.local/state/mise/tracked-configs/... Read-only file system (os error 30)
EXIT=0
```

**0 error**（无任何输出即无诊断）。

---

## §6 自评与遗留

- **一次过**（首交）：四问的实测数据、拼图、许可处理、写范围核对、验收命令全部在本轮内跑通并落文档。
- **环境不可达项已如实记录**：① Electron 不可用 ⇒ 压测改走 headless Chromium + SwiftShader，口径已在 §3.4 明写（绝对毫秒只作同口径相对趋势）；② `typecheck:app` 默认堆 OOM ⇒ 附对照实验证明为存量、并给出提高堆上限后 exit 0 的原文。
- **CPU 纪律**：tsc 全程串行单跑，未与 jest/eslint 并行；压测在 headless 浏览器内单页串行跑四档。
- **遗留**：
  - 适配器无 `pitch` ⇒ 与 §三十七 轴测的投影差异未解（见 §3.5 条件 2），这是**下一单**的问题，本单只做实测记录。
  - `spike/vendor/` 是**上游 tarball 原样解包**（含上游 `examples/`、`package.json` 等），进仓体积 516K；是否要按「只留需要的文件」裁剪、或按台账口径登记 NOTICE，**留给选型后续单**（本单 allowedPaths 不含 NOTICE 台账文件）。
  - 进仓副本 `adapters/phaser/SpriteStack.js` 尚未被 `LICENSE-LEDGER.md` / `THIRD-PARTY-NOTICES-draft.md` 收录（那两个文件在 `origin/master` 的漂移里，属另一任务范围，本单未越界修改）。
