# World 美术管线技术选型（ply2d + imagegen）

- 任务：task_1797583664083_15（编组任务 mission_1797583550170_19，角色：验潮）
- 性质：**纯调研报告单**（无代码改动、无依赖安装）
- 调研日期：2026-12-18
- 上游依据：`reports/design/task-214/concepts/OWNER-REVIEW-2026-12-14.md` §三十七 / §三十九 / §四十 / §四十一

---

## 0. 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797583664083_15/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797583664083_15
```

## 0.1 本报告用词（本表未收录的词，就地定义）

| 词 | 本报告口径 |
| --- | --- |
| **World** | Stratix World 用户端（本仓当前为服务端，World 仓规划见 §三十八）。World 画布 = World 仓的实时渲染画布。 |
| **sprite 管线** | 从素材源到战场上屏的整条链路：素材合成/导入 → 切片/帧规格 → 纹理注册 → 场景显示对象。本仓现役 sprite 管线 = LPC 精灵带（`src/world/appearance/`）+ Phaser 显示层（`src/world/objects/*-layer.ts`）。 |
| **设施** | 六设施（research→图书馆 / design→画室 / code→机房 / test→实验室 / review→评审室 / release→发布台）+ 调度钟楼 + 编组任务看板（§三十七.2）。 |
| **剖切** | Sims 式开顶剖切：掀顶 + 拆近侧两墙（+x/+y），远墙作受光背景（§三十七.4）。 |
| **环境层** | 不参与旋转/剖切的背景与纹理层（天空、远景、地面材质）。与实时 sprite 层相对。 |

## 0.2 一句话结论

**ply2d 值得接，但接的是「单个可旋转物体的实时显示内核」，不是「整场美术管线」；imagegen 那条链路的四环里，new-api 网关这一环已通、图像模型这一环空着；另有一处必须先解决的授权红线（voxel-pixel-film 仓库无 LICENSE）。**

三件可执行判断：

1. **ply2d 可用，但官方 Phaser 3 适配器不提供 outline**（README 适配器表与 `.d.ts` 双重实锤），而 §三十七 的 fake-3D 读数依赖描边与自遮挡 —— 描边要么自研、要么改用 core 渲染器双管线，**必须实测后再定，不能照 README 脑补**。
2. **§三十七 的「Sims 剖切」ply2d 不直接给**。ply2d 的切片分离（`spread` / `explode()`）能近似「掀顶」，但「拆近侧两墙」是几何级剔除，ply2d 无此 API。
3. **imagegen 链路当前断在图像模型这一环**：new-api 的 `/v1/images/generations` 路由通（实测 403 而非 404），但 `/v1/models` 列出的 8 个模型全是 chat/embedding/vision，**无任何图像模型**。

---

## 1. ply2d 用于 Stratix World 实时画布的可行性

### 1.1 事实基线（实测）

`npm view ply2d`（2026-12-18 实测）：

```text
ply2d@0.1.1 | MIT | deps: none | versions: 3
Zero-WebGL 2.5D pixel-art engine (6.9 KiB gzip), model importers, and React components for games and the web.
https://sprite-stacking.dev

keywords: sprite-stacking, pixel-art, 2.5d, voxel, canvas, game-engine, gamedev, react, zero-webgl, orthographic, isometric, magicavoxel, aseprite, gltf, obj

bin: ply2d
dist.unpackedSize: 364.7 kB
maintainers: danielwh2 <danielwh.work@gmail.com>
dist-tags: latest: 0.1.1
published 9 hours ago by danielwh2
```

`npm view ply2d license engines peerDependencies dependencies`：

```text
license = 'MIT'
engines = { node: '>=20' }
peerDependencies = { react: '>=18 <20' }
```

GitHub 元数据（`api.github.com/repos/danielwh2/ply2d`）：

```json
{"full_name":"danielwh2/ply2d","stargazers_count":2689,"forks_count":219,
 "pushed_at":"2026-12-17T23:12:35Z","created_at":"2026-11-20T14:32:43Z",
 "archived":false,"default_branch":"main","homepage":"https://sprite-stacking.dev"}
license: MIT | MIT License
```

**⚠️ 与 §三十九 的两处偏差（如实记录）**

| §三十九 原文 | 实测 | 性质 |
| --- | --- | --- |
| GitHub `danielwh2/sprite-stacking` | 仓库已**改名**为 `danielwh2/ply2d`；旧名 clone 时自动重定向（本次 clone 即走重定向）。上游提交 `Update repository links after renaming to danielwh2/ply2d`（2026-12-17）。 | 指针更新，不影响结论 |
| 2643★ | 2689★（2026-12-18） | 数值漂移 |

`LICENSE` 全文首行：`MIT License / Copyright (c) 2026 Daniel White`。

### 1.2 官方 Phaser 3 适配器形态（源码级）

适配器位于 `adapters/phaser/SpriteStack.js` + `SpriteStack.d.ts`，**零 Phaser 全局依赖**（duck-typed 结构接口）。

**类签名摘录（`adapters/phaser/SpriteStack.d.ts`）：**

```ts
export declare class SpriteStack {
  constructor(
    scene: PhaserSceneLike,
    x: number, y: number,
    textureKey: string,
    slices: number,
    opts?: SpriteStackOptions,
  );
  setPosition(x: number, y: number, z?: number): this;
  explode(strength?: number): this;   // 阻尼弹簧式切片分离
  resetPose(): this;
  update(dtSec: number): void;       // 推进 autoSpin 与 explode 弹簧
  destroy(): void;
  readonly container: PhaserContainerLike;
  readonly layers: PhaserImageLike[];
}
```

**Phaser 侧结构接口（适配器不 import phaser）：**

```ts
export interface PhaserSceneLike {
  add: {
    container(x?: number, y?: number): PhaserContainerLike;
    image(x: number, y: number, texture: string, frame?: string | number): PhaserImageLike;
  };
}
export interface PhaserImageLike {
  setRotation(radians?: number): this;
  setTint(topLeft?: number): this;
  setTintFill(topLeft?: number): this;
  clearTint(): this;
  setAlpha(topLeft?: number): this;
}
```

**选项默认值（`SpriteStackOptions`，摘录）：**

| 选项 | 默认 | 含义 |
| --- | --- | --- |
| `squash` | `0.68` | 垂直正交俯仰压缩（`(0.1..1]`） |
| `yaw` | `0` | 初始偏航（弧度） |
| `spacing` / `spread` | `1` / `1` | 每层垂直像素间距 / 切片分离倍率 |
| `z` | `0` | 初始高度偏移（切片单位） |
| `autoSpin` | `0` | 持续自转（弧度/秒） |
| `shadow` / `shadowColor` / `shadowAlpha` / `shadowOffset` | `true` / `0x141a24` / `0.28` / `[0.4, 0.22]` | 投影剪影 |
| `heightShade` | `0.12` | 底→顶压暗强度（`[0..0.5]`） |

**实现要点（读 `SpriteStack.js` 源码）**：每个切片 = 一个 Phaser 容器 `pivot`（`setScale(1, squash)`）内嵌一张 `scene.add.image(0,0,textureKey, z)`；yaw 施加在**子 image**上、squash 施加在**父容器**上 —— 注释写明「先转切片再压父容器，转向时不会横向剪切」。阴影是同批切片的副本，用 `setTintFill(shadowColor)` + `setAlpha(shadowAlpha)`；高度光影用 `setTint()` 施加自底向顶的灰阶渐变（`shadeTint(z, slices, heightShade)`）。

**官方用法（README 摘录）：**

```ts
// Copy adapters/phaser/SpriteStack.js (and SpriteStack.d.ts) into your project.
import { SpriteStack } from "./SpriteStack.js";
// In create(), after loading the strip as a spritesheet with pixelArt: true:
this.car = new SpriteStack(this, 240, 160, "car", 14, { autoSpin: 0.4 });
// In update(time, delta):
this.car.update(delta / 1000);
```

**★ 关键实测：官方 Phaser 适配器没有 outline。**

README 的「Engine adapters」表逐行对照（原文）：

| Target | Entry | Manifest loader | Shadow and shading | Spin and explode |
| --- | --- | --- | --- | --- |
| Vanilla DOM | `ply2d`（`createSpriteStack`） | via `loadVolume` | Projected shadow, cel lighting, **outlines** | `autoSpin`, `explode()` |
| React 18 / 19 | `ply2d/react` | `src` prop | Projected shadow, cel lighting, **outlines** | `autoSpin`, `ref.explode()` |
| Godot 4 | `adapters/godot/SpriteStack2D.gd` | `load_manifest(path)` | `shadow`, `shadow_color`, `height_shade` | `auto_spin`, `explode()` |
| **Phaser 3** | `adapters/phaser/SpriteStack.js` + `.d.ts` | **manual `slices`** | `shadow`, `shadowColor`, `heightShade` | `autoSpin`, `explode()` |
| Unity | `adapters/unity/SpriteStack.cs` | `TextAsset manifest` | `shadow`, `shadowColor`, `heightShade` | `autoSpinDegrees`, `Explode()` |

描边只存在于 **core 渲染器**：`src/index.ts` 导出 `applyOutlines(stage, outlineOpts)`，且 `src/controller.ts` 的 `createSpriteStack` 有完整描边配置：

```ts
export interface OutlineConfig {
  color?: ColorInput; crease?: ColorInput; sliceRim?: ColorInput; creaseDepth?: number;
}
export interface ShadowConfig {
  near?: ColorInput; far?: ColorInput; offset?: Vec2; dither?: boolean; stride?: number;
}
```

core 渲染顺序（`controller.ts` 的 `render()`）：`drawProjectedShadow` → `drawVolumeInverse` → **`applyOutlines(stage, outlineOpts)`**。描边是**帧内后处理**，不是素材属性。

> **推论（须在原型实测）**：`encodeStrip(vol, {normals, materials, emissive})` 只编码颜色/法线/材质/自发光四张 strip，**不烘描边**。因此把切片 PNG 喂给 Phaser 适配器时，描边**不会随素材带过来**。想要描边，只有三条路：(a) 用 core 渲染器出整帧再贴进 Phaser（双渲染管线）；(b) 自研「切片条 + 描边」预烘（吃 core 的 `applyOutlines` 或另写）；(c) 放弃描边、改用 `heightShade` + 剪影阴影表达体积（**会偏离 §三十七 的 fake-3D 读数**）。

### 1.3 与现有 sprite/场景管理的关系

**Stratix 现状（只读实测）：**

| 事实 | 出处 |
| --- | --- |
| Phaser `^3.90.0` | `package.json:123` |
| `optimizeDeps.include: ['vue','axios','phaser','mitt']`；`manualChunks` 把 `phaser` 单独切块 | `vite.config.ts` |
| 场景：`BattlefieldScene.ts` / `LobbyScene.ts` / `fx-asset-scene.ts` / `scene-switch.ts` | `src/world/scenes/` |
| 显示层：`building-layer.ts` / `ground-layer.ts` / `unit-layer.ts` / `project-overview-layer.ts` 等 30+ 层 | `src/world/objects/` |
| 深度档：`BUILDING_DEPTH = { region: -3, building: -2, floatText: 1 }` | `src/world/objects/building-layer.ts` |
| 镜头：`camera-controller.ts` + `camera-math.ts`（纯数学，可 node 单测）+ `director.ts` | `src/world/camera/` |
| 像素宪法：整数缩放白名单 `PIXEL_SCALE_TABLE`、GBA 主盘 32 色、场景子盘 | `src/world/pixel-constitution.ts` |
| 角色 sprite 管线：LPC 精灵带 5 组行（walk/idle/emote/hurt/sit），`FRAME_SIZE` 单一事实源 | `src/world/objects/unit-sprite-sheet.ts` |

**适配点（逐一对照）：**

1. **可以接进现有 Phaser 场景**。适配器只要求 `scene.add.container()` 与 `scene.add.image()`，Phaser 3.90 直接满足；产物是 Phaser 原生容器 + Image，`SpriteStack.container` 可直接挂进 `BattlefieldScene`。
2. **深度排序要改一处**。适配器构造函数里写死 `this.container.setDepth(y)`（按屏幕 y 排序），与 Stratix 的 `BUILDING_DEPTH` 分档（region -3 / building -2）**不是同一套**。接入时需在构造后显式 `container.setDepth(BUILDING_DEPTH.building)`，否则设施会与区域层/浮字层抢深度档。
3. **相机不要换**。ply2d 自带 `ply2d/scene`（`createCamera` 的 `quantizedOrigin/project/unproject/depthOf/follow/snap`、`createScene` 的 `add/remove/pick/render`、`resolveOverlaps2D`、`createLoop` 固定步长），但 Stratix 的镜头真相源是 `camera-math.ts` + Phaser camera。**两套相机不能并存** —— 正确接法是把 ply2d 降级成「Phaser 场景里的一个显示对象」，镜头、缩放、点选全部仍走 Phaser。
4. **整数像素对齐是加分项**。适配器对容器坐标做 `Math.round`，与 Stratix 像素宪法（整数缩放白名单）以及 ply2d 自己的 `quantizedOrigin`（量化子像素平移）同源。
5. **素材侧要换轨**。现役 sprite 管线是 LPC 精灵带 + `building-composer` **程序合成**建筑（recipe → part registry → render pipeline），不是 3D 模型。ply2d 的输入是切片条 PNG / `.glb` / `.obj` / `.vox` / `.aseprite`，或 4 正交视图（`carve` 导入器做 visual-hull 体素雕刻）。⇒ **要接 ply2d，素材必须先有「切片条」或「4 视图」**。
6. **体积无压力**。渲染器 gzip 6.9 KiB；含交互控制器的 `createSpriteStack` 7.9 KiB；`ply2d/scene` 7.0 KiB；`ply2d/fx` 2.0 KiB；`ply2d/rig` 4.9 KiB（README 实测表）。对 Electron 包体无实质影响。

### 1.4 shaded + outlined fake-3D 与 §三十七 视觉语言的契合度

逐条对照 §三十七（owner 逐轮拍板的视觉语言）与 ply2d 能力：

| §三十七 条款 | ply2d 对应机制 | 契合度 | 说明 |
| --- | --- | --- | --- |
| ① 45° 偏航轴测正交（dimetric） | `yaw`（弧度）+ `squash`（垂直正交俯仰压缩，默认 0.68）；core 用 `rotZXY(yaw, pitch, roll)` | **高** | 正交 + 俯仰压缩正是轴测读数的数学形式；45° 对应 `yaw ≈ 0.785` |
| ② 建筑清单 = 域模型（六设施） | 无对应（ply2d 不管内容） | **无关** | 域模型是 Stratix 侧的事 |
| ③ 每类建筑三件套（体量剪影 + 专属色 + 身份道具） | 切片条可分别承载「剪影」「色」「道具」；专属色靠 `setTint` / 调色板量化 | **中高** | 道具需作者画进 4 视图，不是自动的 |
| ④ 内部可读 = Sims 剖切（掀顶 + 拆近侧两墙 +x/+y） | 切片分离 `spread` / `explode()` 可把上部切片抬起 ≈ **掀顶**；「拆墙」= 几何级剔除 | **中 / 低** | 掀顶可近似；拆墙**无 API**，需自研或做两套素材切换 |
| ⑤ RPG 比例 + 相机缩放轴 ZM（1.0/1.6/2.6/4.x） | `squash`/`spacing`/`spread` 随缩放档需同步调；`project`/`unproject` 在 core 有 | **中** | 缩放四档需要 ply2d 侧参数随档联动，Phaser 适配器无 `pitch/roll`，只有 yaw+squash |
| ⑥ 色板基调（GBA 主盘 32 色） | 切片条本身是像素图；`--colors` 调色板量化（CLI 默认 32，`0`=精确） | **高** | CLI 的 32 色量化与 GBA 主盘 32 色天然对上 |
| ⑦ 室外树冠 = Dark silhouette 深色剪影（默认 `-oc 2`） | 适配器阴影副本用 `setTintFill(color)` + `setAlpha` = **单色剪影** | **高** | `setTintFill` 就是现成的深色剪影实现，机制同构 |
| ⑦ 建筑遮挡 = 全遮 | Phaser 深度排序天然全遮 | **高** | 与现有 `BUILDING_DEPTH` 对接即可 |

**结论**：**投影、剪影、调色板、像素对齐四项高度契合；描边（outline）一项在官方 Phaser 适配器上缺失；Sims 剖切一项需自研。**

其中「深色剪影」这条值得单独说：§三十七.7 把室外树冠定为 Dark silhouette，官方 Phaser 适配器的 `setTintFill(shadowColor) + setAlpha(shadowAlpha)` 恰好就是「把 sprite 压成单色」的 Phaser 原生机制 —— 这是本次调研里**吻合度最高的一处**。

### 1.5 风险与门槛（诚实列出）

| # | 风险 | 证据 | 影响 |
| --- | --- | --- | --- |
| R1 | **Phaser 适配器不在 npm 导出面上** | `npm view ply2d exports` 列出的键：`.` `./fx` `./rig` `./cache` `./react` `./scene` `./importers` `./importers/{glb,obj,png,vox,carve,aseprite,voxelize}` `./style.css` —— **无 `./adapters/phaser`** | `import 'ply2d/adapters/phaser'` 会 ERR_PACKAGE_PATH_NOT_EXPORTED。README 自己给的解法是「Copy … into your project」，即**复制源码进仓**（须保留 MIT 版权行，见 §5） |
| R2 | **无 outline** | README 适配器表 + `.d.ts` 无 outline 选项 + `applyOutlines` 只在 core | fake-3D 读数偏离 §三十七，须实测后定方案 |
| R3 | **剖切需自研** | 无逐格/逐面剔除 API | §三十七.4 的生产化规则（worker 近墙遮挡时该墙自动降透明）自研量不可小觑 |
| R4 | **Phaser 适配器参数弱于 core** | 只有 yaw + squash；无 `pitch`/`roll`/`lightDir`/`outline` | §三十七.5 缩放四档若需换投影角，适配器只能靠 squash 近似 |
| R5 | **素材链断裂** | 现役建筑是程序合成，无 3D 模型/4 视图 | 需先建「4 视图 → carve → 切片条」或「.vox → 切片条」的素材链 |
| R6 | **Alpine Cottage 示例不在仓内** | `examples/` 只有 `vanilla/`、`game-drift/`、`import-models.ts`、`react.tsx`；`media/` 只有宣传图/gif；无模型文件 | §三十九 说的「示例含 Alpine Cottage 建筑渲染」指的是**托管画廊**（`sprite-stacking.dev/gallery`）与 README 的 turntable gif 字幕（"Monaco F1 car, alpine cottage, headland lighthouse, riviera villa, and superyacht"），**不是仓内可跑的示例工程** |
| R7 | **上游活跃度** | 仓库 created 2026-11-20、pushed 2026-12-17（v0.1.1 发布当天），npm `published 9 hours ago` | 极新 ⇒ API 可能继续变；引入需锁版本 |
| R8 | **Phaser 适配器手动填 `slices`** | README 表：Phaser 行的 manifest loader = `manual slices` | 切片数要自己维护，manifest（`ply2d-stack/1`）的自动读取只有 Godot/Unity 有 |

---

## 2. ply2d 与离线 voxel-pixel-film 管线的分工边界

### 2.1 两条管线的实测画像

| 维度 | ply2d（实时） | voxel-pixel-film（离线出片） |
| --- | --- | --- |
| 形态 | TypeScript 包（npm `ply2d@0.1.1`）+ 引擎适配器 | 纯 C 离线渲染器 + 若干 Python 工具 |
| 出处 | `danielwh2/ply2d`（MIT，2689★） | `github.com/juneins/voxel-pixel-film`（单 commit `ea7d4bc`） |
| 渲染 | CPU 2D canvas（**无 WebGL**），深度缓冲多轴光栅化 | C 软件光栅器，**共享深度缓冲**，480×270 画布 4× 最近邻放大到 1080p60 |
| 产物 | 交互式画面 / 切片条 PNG + `ply2d-stack/1` manifest | **1080p60 视频**（`tools/render.sh` 出 mp4）+ 音效合成 + 逐帧检查 |
| 场景规模 | 单/少量物体，逐帧可交互（拖拽、hover 倾斜、拾取） | 整场演出：机甲 18 部件骨架、步兵、**十万级草丝/麦秆**、粒子/烟火/曳光弹/爆炸、震屏、镜簧 |
| 交互 | 有（`interactive: {drag, tilt, light, shatter, keyboard}`；`ply2d/scene` 有 `pick`） | 无（纯时间线 + 关键帧） |
| 后期 | 描边、投影阴影、网点阴影（`ShadowConfig.dither/stride`）、decals | `post.h`：描边、辉光、高光柔压（V = m/(1+0.68m)）、输出 |
| 依赖 | 浏览器/Electron；Node ≥ 20 | gcc + ffmpeg + Python3（numpy/scipy/Pillow） |
| 方法论 | skill `sprite-stacking`：**「Never ship a stack you have not rendered and looked at」** | skill `voxel-film-scene`：研究参考 → 调田地静帧 → 建模型 → 写时间线 → 关键帧检查 → 整片渲染 → 逐帧检查 |

### 2.2 分工边界（一句话各自）

- **ply2d 管「World 画布里那些能被点、被转、被缩放、被剖切的东西」** —— 设施、角色、树、道具。产物是**可交互的实时显示对象**。
- **voxel-pixel-film 管「那些只能看、不能动的成片」** —— 宣传片、小剧场、教学演示、赛事花絮。产物是**视频文件**。

### 2.3 交汇点（四处，按耦合强度排序）

1. **共享视觉语言 —— 最强交汇**。两者都是「体素叠层 + 正交投影 + 像素 + 描边 + 网点抖动」：ply2d 有 `applyOutlines` 与 `ShadowConfig{ dither, stride }`；voxel-pixel-film 的 `core.h` 有世界锁定 4×4 Bayer 网点，`post.h` 有描边。**同一套「假 3D 像素」语汇**，因此在同一部作品里并置不会打架 —— 这正是 §三十九 「离线出片、ply2d 实时交互」互补论的技术依据。
2. **共享模型 —— 素材可互换**。voxel-pixel-film 的 `vox.h`（`mbox/mell/mcap/mplane/mmirror_y` + `mfinish` 表面提取）产出的体素模型可导出 `.vox` → 直接进 ply2d 的 `ply2d/importers/vox`（支持 `SIZE`/`XYZI`/调色板/`MATL` 金属玻璃自发光/`nTRN`/`nGRP`/`nSHP`）。反向：ply2d 的切片条可作为离线片子的建模参考或转台素材。
3. **流程纪律同源**。两边都要求「先出静帧自己看，再往下走」；ply2d 的 skill 更狠：「Never ship a stack you have not rendered and looked at」。**验收方法论可直接复用本仓已有的 A/B 拼图 + 数值证据那一套**。
4. **叠放位置 —— 成片与产品的关系**。离线片是「宣传 World 的片子」，实时画布是「产品本体」；两者共享同一批资产（设施模型、角色形象、色板），所以离线管线做的美术决策能直接喂给实时管线，反之亦然。

### 2.4 不重叠的部分（明确划线，避免双份投入）

| 只在 ply2d | 只在 voxel-pixel-film |
| --- | --- |
| 交互（点选、拖拽、hover）、Phaser 场景内显示、浏览器/Electron 运行 | 1080p60 视频编码、**音效合成**（`tools/synth.py`）、草海风场（240Hz 弹簧）、粒子烟火体量、时间线/镜簧关键帧、逐帧检查（`check_frames.py`） |
| 与 Phaser 3 的显示对象对接 | 整场多对象的共享深度缓冲渲染 |

### 2.5 ⚠️ 本节唯一的红色未决项：授权

`/home/hotjp/Work/voxel-pixel-film`（`origin https://github.com/juneins/voxel-pixel-film`）**仓库内没有 LICENSE / COPYING 文件**，只有 README 末尾的「致谢」段落：

> 渲染思路（共享深度缓冲、深度不加偏置、高光柔压 V = m/(1+0.68m)、世界锁定 4×4 Bayer 抖动）来自 [@BeyondTheBoxCN](https://x.com/BeyondTheBoxCN/status/2132076497749917759) 的技术拆解，这里是从零重新实现的一版。

**这意味着**：若 Stratix World 要分发该引擎的代码、或把 `town.c` 的衍生产物（静帧/影片）放进发行版，**必须先向作者 juneins 取得明确书面授权**。这不是「先记着」，是**发布前的硬门槛**。（§三十七 提到「验证载体：~/Work/stratix-town（voxel-pixel-film 引擎补丁副本 + 自写场景 town.c）」—— 本地自用没问题，随产品分发则是另一回事。）

---

## 3. imagegen 环境图的链路形态

### 3.1 两个组件的实测画像与**定位纠正**

| | universal-imagegen-agent | image-cockpit |
| --- | --- | --- |
| npm | ✅ `universal-imagegen-agent@0.1.2`，**deps: 1**（`smol-toml`），unpackedSize 89.0 kB | ❌ **npm 上不存在**（`npm view image-cockpit` → E404） |
| 许可 | **Apache-2.0**（非 §四十 写的 MIT） | MIT（仅仓库内容） |
| 仓库 | `SnowSky1/universal-imagegen-agent` | `dreiachse-cyber/image-cockpit-for-codex-workflows`（MIT，316★，created 2026-06-23，pushed 2026-07-28） |
| 定位 | **无后端绑定的生图 CLI + 提示词库** | **本地像素画生产工作台**（交互式 UI） |
| 实际调用 | 官方 OpenAI Python SDK：`client.images.generate(**payload)` / `client.images.edit(**payload)`，`base_url` 可配 | **不直接调任何图像 API**；走**本地 Codex handoff**（`codex exec` + imagegen skill），写 `codex-handoff/{inbox,assets,outbox}` |
| 需要 | 任意 OpenAI-compatible 图像端点 + `IMAGEGEN_API_KEY` | **本机装了 Codex CLI 且 `codex exec` 能用 imagegen skill**；否则只有确定性 procedural fallback PNG（README 明说「不是主质量路径」） |

**`image-cockpit` 的原话（README，逐字）**：

> The app itself does not call OpenAI APIs and does not require an API key. Pixel art generation is routed through the local Codex handoff. When `codex exec` can use the `imagegen` skill / built-in `image_gen` path, complex prompts can produce real raster images and return them to `codex-handoff/outbox/`.
> When `IMAGE_COCKPIT_CODEX_AUTORUN=1`, the local handoff server will try to start `codex exec` after writing a job.

> For development and fallback checks, the app also includes a built-in procedural PNG generator. It is local and deterministic, meant to keep API and import flows testable without external services. **It is not the primary image-quality path and is not a replacement for Codex imagegen.**

**⇒ 定位纠正**：§四十 把两者并列成「可复用件」，但它们**不是同一层的东西**。`universal-imagegen-agent` 是**后端可换的 CLI**（可接 new-api → Qwen-Image），`image-cockpit` 是**硬绑 Codex CLI 的人工工作台**。若本地没有 Codex CLI + imagegen skill，image-cockpit 的真实生图路径**走不通**。

**DemonBlade Pixel 的核实（§四十 的说法属实）**：README 首段给出 Steam 链接（app 4927090），「It launches on Steam on November 12, 2026」，游戏名 *DemonBlade Pixel: Hyakki Senkou*（妖刀ピクセル：百鬼潜行），2D bullet-hell action roguelite —— 与「2026-11 上架」一致。**但同一 README 写着**：*Game artwork in this section belongs to DemonBlade Pixel: Hyakki Senkou and is not covered by this repository's MIT license.* ⇒ 该仓的样例美术**不能**当 Stratix 的素材直接用。

### 3.2 调用链路（端到端）

```text
┌─ 提示词与不变量层 ────────────────────────────────────────────┐
│  universal-imagegen-agent                                    │
│  · 结构化槽位: --scene/--subject/--style/--palette/--lighting │
│               /--composition/--constraints/--avoid/--text      │
│  · 编辑不变量: "change only X; keep Y unchanged" + 每轮重述    │
│               identity/geometry/framing/layout/text/background│
│  · 任务决策: --use-case / --asset-type                        │
└───────────────────────────┬──────────────────────────────────┘
                            │  HTTP (OpenAI Images API 形状)
                            │  POST {base_url}/images/generations   ← generate
                            │  POST {base_url}/images/edits         ← edit (multipart: image/mask)
                            ▼
┌─ 网关层 ─────────────────────────────────────────────────────┐
│  new-api  http://127.0.0.1:3000/v1                          │
│  · /v1/images/generations 路由实测存在（见 3.3）              │
│  · 当前 /v1/models 无任何图像模型 ⇒ 通道缺                  │
└───────────────────────────┬──────────────────────────────────┘
                            ▼
┌─ 后端层 ─────────────────────────────────────────────────────┐
│  Qwen-Image 本地部署（OpenAI-compatible images 端点）         │
│  或其它可被 new-api 收编的图像后端                            │
└───────────────────────────┬──────────────────────────────────┘
                            ▼
┌─ 产物层 ─────────────────────────────────────────────────────┐
│  PNG → output/imagegen/（uia 默认 out-dir）→ World 素材目录    │
│  image-cockpit（可选）：PNG → 动画帧 → sprite sheet / 动画包  │
└──────────────────────────────────────────────────────────────┘
```

**uia 的实际 HTTP 面（源码 `src/universal_imagegen/provider.py` 逐字）：**

```python
class OpenAICompatibleProvider:
    def _get_client(self):
        from openai import OpenAI
        self._client = OpenAI(
            api_key=self.settings.api_key,
            base_url=self.settings.base_url,
            timeout=self.settings.timeout_seconds,
            max_retries=self.settings.max_retries,
            default_headers=self.settings.default_headers or None,
        )
    def generate(self, payload): return self._get_client().images.generate(**payload)
    def edit(self, payload, *, images, mask):
        request["image"] = handles if len(handles) > 1 else handles[0]
        if mask is not None: request["mask"] = stack.enter_context(mask.open("rb"))
        return client.images.edit(**request)
```

**uia CLI 表面（`src/universal_imagegen/cli.py` 子命令与参数，逐字摘录）：**

| 子命令 | 关键参数 |
| --- | --- |
| 全局 | `--config <TOML>` `--base-url` `--model` `--output-dir` |
| `generate` | `--prompt` `--prompt-file` `--no-augment` `--use-case` `--asset-type` `--scene` `--subject` `--style` `--composition` `--lighting` `--palette` `--materials` `--text` `--constraints` `--avoid` `--out` `--n 1..10` `--size` `--quality` `--output-compression` `--moderation` `--force` `--dry-run` |
| `edit` | `--image`（可重复，必填） `--mask` `--input-fidelity low\|high` + 上表的 `--out/--n/--size/--quality/--force/--dry-run` |
| `batch` | `--out-dir`（必填） `--concurrency` `--force` `--dry-run` `--fail-fast`（JSONL 任务流） |

**uia 配置默认值（`src/universal_imagegen/config.py`）：** `DEFAULT_BASE_URL = "https://api.openai.com/v1"`、`DEFAULT_MODEL = "gpt-image-2.5-sunburst"`、`DEFAULT_OUTPUT_DIR = "output/imagegen"`、`api_key_env = "IMAGEGEN_API_KEY"`、`timeout 180s`、`max_retries 2`、`concurrency 4`、`output_format "png"`；配置来源优先级 = 命令行 > `IMAGEGEN_CONFIG` 指向的 TOML > 环境变量 > 默认值。

**接 Stratix 的 new-api 只需改两个值**（不贴任何密钥进聊天）：

```bash
export IMAGEGEN_API_KEY="$(cat ~/.openclaw/newapi-key)"      # 0600 文件，不落盘明文
imagegen-agent generate "..." \
  --base-url http://127.0.0.1:3000/v1 \
  --model <new-api 上的图像模型 id> \
  --palette "<GBA 32 色主盘>" --style "<画风>" \
  --out output/imagegen/<名字>.png
```

### 3.3 实测：当前链路的断点在哪（**这是本节最重要的事实**）

本机 new-api provider 配置（`~/.openclaw/openclaw.json` 读出）：

```json
{"name":"Local new-api","baseUrl":"http://127.0.0.1:3000/v1","api":"anthropic-messages",
 "apiKey":{"source":"file","provider":"newapi","id":"value"}}
```

两个只读探针（2026-12-18 实测）：

```text
$ GET /v1/models
model count: 8
all: ['MiniMax-M3.1-Flash','MiniMax-M4','bge-m3:latest','glm-5.3-flash','glm-5.4',
      'heretic:9b-vision','kimi/k3.1-pro','qwen4-35b-a3b']
image-ish: ['qwen4-35b-a3b']      ← 这是聊天模型 qwen4-35b，不是图像模型
```

```text
$ POST /v1/images/generations  {}          # 空体，只为探路由存在性，不触发生成
HTTP 403
{"error":{"code":"","message":"This token has no access to model dall-e
 (request id: 202612180849380831817738268d9d6TZlXBpeE)","type":"new_api_error"}}
```

**读出来的三件事：**

1. **路由是通的** —— new-api 确实代理 OpenAI Images API（未指定模型时回落到 `dall-e`，说明通道名映射存在）。这与 §四十 「与 stratix 的 new-api 网关天然兼容」一致。
2. **但没有图像模型** —— `/v1/models` 里 8 个全是 chat / embedding / vision，**没有任何图像模型**。
3. **但 token 对图像模型无权限** —— 403 明说无 `dall-e` 访问权（也意味着任何图像模型 id 都会被拒）。

⇒ **要打通 §四十 的链路，缺的是这四步（不是「改个 URL」）：**

| 步 | 动作 | 说明 |
| --- | --- | --- |
| ① | 本地部署 Qwen-Image，暴露 **OpenAI-compatible images 端点** | uia 内置的是 OpenAI Images API 适配层；README 明说「Qwen 本地 Diffusers、ComfyUI 或 SGLang 推理后端尚未直接内置，需要通过兼容网关接入或新增 provider adapter」 |
| ② | 在 new-api 里把该部署收编为**新 channel**（模型 id 映射） | 否则 `/v1/models` 永远列不出图像模型 |
| ③ | 给所用 token 授该图像模型的访问权 | 否则仍是 403 |
| ④ | uia 指向 `--base-url http://127.0.0.1:3000/v1 --model <new-api 图像模型 id>` | 密钥走 `IMAGEGEN_API_KEY` 文件，不落明文 |

### 3.4 风格一致性靠什么约束

**不是靠「多生成几次挑一张」，而是靠三层约束叠加**（uia 的原话为准）：

**第一层 · 编辑不变量（`references/prompting.md` 的 `## Edits` 段，逐字）：**

- `State "change only X; keep Y unchanged".`
- `Repeat identity, geometry, framing, layout, text, and background invariants on every iteration.`
- `Label each input by index and role.`
- `Treat a style reference as generation unless the user asks to modify it.`

迭代纪律（同文件 `## Iteration`）：*Start with a clean prompt. Inspect the result, then request one targeted change at a time while restating all critical invariants.*

**第二层 · 结构化槽位固化模板。** `build_prompt()` 把请求拆成固定小节：`Use case / Asset type / Primary request / Input images / Scene-backdrop / Subject / Style-medium / Composition-framing / Lighting-mood / Color palette / Materials-textures / Text (verbatim) / Constraints / Avoid`。⇒ **风格一致性 = 把 §二十九/§三十七 的画风与色板固化成 `--style` / `--palette` / `--lighting` 三个槽位，每张图都填同一份**。这是可脚本化的。

**第三层 · 下游可校验约束（Stratix 自己的）。** §二十九 的 GBA 32 色主盘与像素宪法的整数缩放白名单，是**生成后可机器校验**的硬指标（色板收拢率、是否整数缩放），属于「出图后判退」的闸门，**不该指望模型自觉**。

> 补一条实测偏差：`references/prompting.md` 建议的书写顺序是「scene → subject → key details → exact text → constraints/invariants → intended use」，而 `build_prompt()` 实际拼出的顺序把 `Use case`/`Asset type` 提到最前、`Text`/`Constraints`/`Avoid` 放最后。两者不冲突，但**做风格模板时要按 `build_prompt()` 的实际顺序写槽位**，否则模板与代码不一致。

**补充**：uia 的 `## Exact text` 段给了文字资产的硬规矩（引号包裹、逐字渲染、不加多余词、指定字体与位置、难名字逐字母拼）—— 对 World 里的招牌/悬匾/门牌这类带字资产直接适用。

### 3.5 与 ply2d 管线怎么拼（环境层 vs 实时 sprite 层）

| 层 | 内容 | 产出者 | ply2d 参与？ |
| --- | --- | --- | --- |
| **环境层** | 天空、远景、地表材质、贴图、氛围 | **imagegen**（uia / image-cockpit） | 否（不旋转、不剖切，作为背景与地表贴图） |
| **实时 sprite 层** | 六设施、角色、树、道具 | **ply2d**（切片条 → Phaser `SpriteStack`） | 是 |

**两条拼缝（一条已通、一条要修）：**

**✅ 拼缝 A（已通，最有价值）：imagegen 出 4 视图 → ply2d `carve` → 切片条 → Phaser。**
`ply2d/importers/carve` 能把「顶/侧/前/后」四张正交视图做 visual-hull 雕刻成体素（支持 `round` 椭圆 lathe 与 `bevel`）；而 ply2d 自带的 skill `sprite-stacking` 里就有一张现成的**四视图生成提示词**（严格正交、1×4 排布、同一比例、纯白底、无投影、无网格线）。⇒ **imagegen 出四视图、ply2d 雕体素、切片条上屏，这条链把 §三十九 与 §四十 直接串起来**，也正好对上 §三十七.2 的「建筑清单 = 域模型」（六设施各出一套四视图）。这是本次调研里**最值得先做原型**的一条。

**⚠️ 拼缝 B（要修）：环境层与 sprite 层的投影/光源必须同源，否则不同源。**
- 环境图若是斜投影/透视，而 sprite 是正交轴测，两者同屏会「一眼假」。
- ply2d core 有 `lightDir: Vec3` 可配光向；**但官方 Phaser 适配器没有 `lightDir`**，只有 `heightShade`（纯纵向明暗渐变）。⇒ 现实约束：**环境图的光源方向必须固定为「自上而下」，或者接受与 sprite 的光向不一致**。
- ply2d 的切片分离 `spread`/`explode()`（≈掀顶）会改变物体轮廓，环境层若画了固定投影的地面阴影，两者会脱节 ⇒ 地面阴影应交给 sprite 侧的投影（适配器自带）或干脆不做。
- 像素化缺口：imagegen 出的是 1024 级连续图，World 要像素风 ⇒ 需要**降采样 + 量化到调色板**这一步。**两件套都不直接提供这一步**（ply2d 的 `--colors` 量化是给 3D 模型导入用的，不是给环境图用的）；这是需要自研或另找工具的缺口。

---

## 4. 下一步接入原型怎么拆单

> 拆单原则：**先证伪再扩大**。三条最贵的假设（Phaser 适配器能不能在 Phaser 3.90 上跑、描边缺失怎么办、剖切要不要自研）都必须在原型里用真图真数字回答，不能靠读文档下结论。

### 派单建议 1 ·「Phaser 适配器落地实测」（1 天，最高优先）

- **目标**：在独立 worktree 里把一个 ply2d 切片条接进 Stratix 的 Phaser 3.90 战场，产出对比截图 + 数字。
- **做什么**：拿 ply2d 的 `.vox` 或 4 视图 sheet 经 `ply2d convert` 出切片条 + `ply2d-stack/1` manifest → 复制 `adapters/phaser/SpriteStack.js` 进仓（保留 MIT 版权行）→ 在 `BattlefieldScene` 里起 1 个 `SpriteStack`，`setDepth(BUILDING_DEPTH.building)` → 出图。
- **必须回答的四问**：
  1. duck-typed 接口与 Phaser 3.90 实际 API 是否匹配（适配器是 3.90 之前写的）？
  2. **描边缺失的实际观感** —— 用 §三十七 的色板/参考图做 A/B 对比（适配器 vs core 渲染器出图），回答「无描边能否接受」，不能只写「可能」。
  3. `setTintFill` 深色剪影能否复现 §三十七.7 的 tree-crown dark silhouette（数值对比 + 像素采样）。
  4. 同屏 N 个 `SpriteStack`（N = 30 / 60 / 120）的帧率与内存曲线（Phaser 3.90 + Electron 实测）。
- **交付**：A/B 拼图 + 数字表 + 一页结论（接 / 不接 / 条件接）。**不 push、不开 PR、不 merge。**

### 派单建议 2 ·「imagegen → 4 视图 → carve → 切片条」全链路打通

- **目标**：证明 §3.5 的拼缝 A 真的能跑通（这条链一旦通，素材生产就闭环了）。
- **做什么**：本地部署 Qwen-Image（或先用 new-api 上任一可用出图后端）→ new-api 加 channel + 授权（补 3.3 的 ①②③）→ uia `--base-url http://127.0.0.1:3000/v1 --model <id>` 用 ply2d skill 的四视图提示词出图（**一次出六设施各一套**）→ `ply2d convert` + carve → 切片条 → 接进派单建议 1 的 Phaser 壳。
- **必须回答**：uia 的 `--style/--palette` 槽位固化后，六张四视图之间的风格一致性如何量化（色板收拢率 / 轮廓一致度）；new-api 的图像通道稳定性（失败率、重试行为、`max_retries=2` 是否够）。
- **交付**：一条可复跑的脚本 + 六套切片条 + 同屏对比图 + 一致性数字。**不 push、不开 PR、不 merge。**

### 派单建议 3 ·「§三十七 剖切方案选型」

- **目标**：在两条路线里给 §三十七.4（Sims 剖切 + 近墙自动降透明）选一条，并给出可运行原型。
- **路线 A（轻）**：做**两套素材**（剖切版 / 完整版），按 worker 所在格切换显示 —— 零代码侵入，但资产成本翻倍。
- **路线 B（重）**：用 ply2d 的体素占用信息（`bevelOccupancy` / `computeNormals` / 表面提取）**自研按格剔除**，单套素材运行时切 —— 契合 §三十七.4 的「生产化规则」，但工程量大。
- **交付**：选型报告 + 两条路线的最小原型 + 数字（资产成本 vs 工时 vs 运行时开销）。**不 push、不开 PR、不 merge。**

### 派单建议 4 ·「授权与合规清账」（可与 1–3 并行，纯文档）

- **目标**：把 §5 的授权问题在开工前清掉，不要留到发版前。
- **做什么**：① 向 `juneins` 取得 voxel-pixel-film 的书面授权（或确认「仅本地自用、不随产品分发」的边界，并据此决定 §三十七 的 `town.c` 产物能否进 World 仓）② 确认 image-cockpit 的 `public/samples/` 素材**不随 Stratix 分发**（README 明说 MIT 不覆盖生成产物与游戏美术）③ 起草 `THIRD_PARTY_NOTICES.md` 草案（ply2d MIT + uia Apache-2.0 NOTICE + image-cockpit MIT）。
- **交付**：授权结论（已获 / 待获 / 明确排除）+ NOTICES 草案。**不 push、不开 PR、不 merge。**

---

## 5. 许可与署名

### 5.1 ply2d —— MIT（实测）

- **出处**：npm `ply2d@0.1.1`（`npm view ply2d license` → `MIT`）；仓库 `https://github.com/danielwh2/ply2d`（原名 `sprite-stacking`，已改名）；站点 `https://sprite-stacking.dev`
- **版权行**（`LICENSE` 首行原文）：`MIT License` / `Copyright (c) 2026 Daniel White`
- **MIT 义务**：分发「本软件的所有副本或实质性部分」时，**必须包含上述版权声明与许可声明全文**。
- **Stratix 侧要做什么**：
  1. 发行版随附 MIT 全文（例如 `THIRD_PARTY_NOTICES.md` 或发行包内 `licenses/`）。
  2. **因为官方用法是「把适配器源码复制进项目」**（R1），那份 `SpriteStack.js` 进仓时**文件头必须保留 MIT 版权行与许可声明** —— 复制进仓的文件属于「实质性部分」，删掉版权行即违规。
  3. 若使用 `ply2d` 包本体（`.` / `./scene` / `./rig` 等子路径），同一条 NOTICE 要求照办。
  4. MIT 无署名展示义务、无 copyleft、无专利授权要求、无 source-disclosure 要求 —— 这也是它比 Apache-2.0 轻的地方。

### 5.2 universal-imagegen-agent —— **Apache-2.0（§四十 写 MIT，须更正）**

- **出处**：npm `universal-imagegen-agent@0.1.2`（`npm view` → `Apache-2.0`）；仓库 `https://github.com/SnowSky1/universal-imagegen-agent`
- **⚠️ 更正**：§四十 原文「universal-imagegen-agent（npm，MIT）」与实测不符 —— 实际是 **Apache-2.0**。这直接影响分发义务（见下）。
- **版权/归属**：仓库 `NOTICE` 文件原文（逐字）：

  ```text
  Universal ImageGen Agent
  Copyright 2026 SnowSky1

  This project is an independently adapted derivative of the OpenAI Codex
  "imagegen" skill. The unmodified source snapshot used for the adaptation is
  preserved under upstream/imagegen/.

  The adaptation was made on September 24, 2026. Major changes include:
  - replacing Codex-only built-in-tool assumptions with a runtime-neutral CLI;
  - adding provider, model, base URL, header, and credential configuration;
  - adding a reusable Python library interface and machine-readable output;
  - adding a zero-Python Node.js CLI and JavaScript library distributed through
    npm and pnpm;
  - adding a validated, one-command installer for the accompanying
    `universal-imagegen` agent skill;
  - adding tests, packaging, security guidance, and agent integration docs;
  - updating the default model used by new configurations while keeping it
    fully overridable.

  The upstream files and this derivative are distributed under the Apache
  License 2.0. See LICENSE and upstream/imagegen/LICENSE.txt.
  ```

- **Apache-2.0 的义务（与 MIT 的差别就在这）**：
  1. 保留 **LICENSE 全文**（Apache-2.0 全文）。
  2. **保留 NOTICE 文件内容**（含 `Copyright 2026 SnowSky1` 与「派生于 OpenAI Codex imagegen skill」的说明）—— 随分发一起给出。
  3. 若**修改了文件**，须**在被修改文件中标注变更**（§4(b)）。
  4. 专利授权与专利诉讼终止条款（§3）—— 作为被许可方通常无需额外动作，但若 Stratix 对其做修改并分发，要能说明「修改由我方作出且不因此主张商标授权」。
  5. **对 `upstream/imagegen/` 快照**：同仓自带 `upstream/imagegen/LICENSE.txt`（Apache-2.0），无额外传染性问题。
- **对 Stratix 的实际影响**：
  - 若 Stratix **只把它当 CLI 工具在开发机上跑**（不改代码、不再分发）→ 义务很轻（Apache-2.0 §4 的分发义务不触发于「仅内部使用」）。
  - 若把它的 **提示词库 / SKILL.md / 脚本复制进 Stratix World 仓**（很可能，因为 World 仓会独立发展）→ **必须**：(a) 附 Apache-2.0 全文；(b) 附 NOTICE 内容；(c) 在被改文件里标注改动；(d) 注明「改编自 OpenAI Codex imagegen skill，原始快照保留于 upstream/imagegen/」。
  - **不要**把 NOTICE 里的「Copyright 2026 SnowSky1」抹掉改写成 Stratix 自己的版权 —— Apache-2.0 明确要求保留。

### 5.3 image-cockpit —— MIT，但有三处额外限制（实测）

- **出处**：npm 上**不存在**（`npm view image-cockpit` → E404）⇒ 要用只能 `git clone https://github.com/dreiachse-cyber/image-cockpit-for-codex-workflows`。
- **许可**：仓库 MIT（`api.github.com` 实测 `licenseInfo.key = "mit"`）。
- **⚠️ 限制一（README 原文）**：

  > The MIT license in this repository covers the repository contents. It does not license, assign, or clear rights for generated images, sprites, animation sheets, animation packs, or other user outputs. Generated outputs are user-controlled. Image Cockpit does not provide legal clearance or guarantee copyrightability, exclusivity, non-infringement, or commercial suitability of generated assets.

  ⇒ **MIT 只覆盖仓库内容，不覆盖生成产物**。用 image-cockpit 产出的素材进 Stratix 产品，**授权需自行厘清**（含上游模型服务的条款）。

- **⚠️ 限制二（README 原文）**：*Game artwork in this section belongs to DemonBlade Pixel: Hyakki Senkou and is not covered by this repository's MIT license.* ⇒ 该仓 `public/samples/` 里的演示素材**不得**当 Stratix 自有资产分发；若仅作本地参考亦应标注出处。

- **⚠️ 限制三（README 原文）**：*This project is unofficial and not affiliated with OpenAI.* ⇒ 分发/引用时**不得**暗示与 OpenAI 存在关联。

- **义务**：分发其代码时保留 MIT 版权行与许可声明全文。

### 5.4 voxel-pixel-film —— **无 LICENSE 文件，红色未决项**

- **出处**：`https://github.com/juneins/voxel-pixel-film`（本地 `/home/hotjp/Work/voxel-pixel-film`，单 commit `ea7d4bc`）
- **事实**：仓库内**没有** `LICENSE` / `COPYING` / `LICENSE.md`；README 末尾只有「致谢」段落（渲染思路来自 `@BeyondTheBoxCN`，声明「从零重新实现的一版」）。
- **判断**：无明示许可 = **默认保留全部权利**，未经作者许可不得分发代码或衍生作品。
- **对 Stratix 的影响**：§三十七 的验证载体是 `~/Work/stratix-town`（voxel-pixel-film 引擎补丁副本 + 自写场景 `town.c`）。**本地自用/内部验证没问题**；一旦要把该引擎代码或其产物（`town.c` 出的静帧、影片、乃至引擎补丁）放进 World 仓或随产品分发，**必须先取得作者书面授权**。
- **动作**：见派单建议 4 ① —— 开工前清掉，不要留到发版前。

### 5.5 汇总表

| 组件 | 许可（实测） | 分发时必须附带 | Stratix 现状 |
| --- | --- | --- | --- |
| ply2d | **MIT**（`Copyright (c) 2026 Daniel White`） | MIT 全文 + **复制进仓的适配器文件保留版权行** | 未引入；引入时按 5.1 办 |
| universal-imagegen-agent | **Apache-2.0**（**非 §四十 所写 MIT**，须更正） | Apache-2.0 全文 + **NOTICE 全文** + 修改文件标注改动 | 未引入；**若把提示词库/SKILL 复制进 World 仓则义务全触发** |
| image-cockpit | **MIT**（仅仓库内容） | MIT 全文；**生成产物与游戏美术不在 MIT 覆盖内**；不得暗示与 OpenAI 有关联 | 未引入；npm 无此包 |
| voxel-pixel-film | **无 LICENSE**（默认保留全部权利） | —— | **本地已用；分发前必须取得作者书面授权**（唯一红色项） |

---

## 6. 证据索引（可复现）

| 证据 | 命令 / 路径 |
| --- | --- |
| ply2d 包元数据 | `npm view ply2d` / `npm view ply2d exports` / `npm view ply2d license engines peerDependencies dependencies` |
| ply2d 仓库元数据 | `curl -s https://api.github.com/repos/danielwh2/ply2d` |
| ply2d 源码 | `git clone --depth 1 https://github.com/danielwh2/sprite-stacking.git` → `/tmp/xc-verify/sprite-stacking`（**临时目录，用完删**）；关键文件：`adapters/phaser/SpriteStack.{js,d.ts}`、`src/{index,controller,types,volume,raster,scene,rig,cli}.ts`、`README.md`、`LICENSE`、`package.json` |
| ply2d 适配器表 | `README.md` 的「Engine adapters」表 + 「Subpath exports」表 |
| ply2d 编码签名 | `src/volume.ts:626` `encodeStrip(vol, { normals, materials, emissive })` |
| universal-imagegen-agent | `npm view universal-imagegen-agent`；`git clone --depth 1 https://github.com/SnowSky1/universal-imagegen-agent.git` → `/tmp/xc-verify/uia`；关键文件：`src/universal_imagegen/{cli,config,provider,prompting,models}.py`、`references/prompting.md`、`NOTICE`、`LICENSE` |
| image-cockpit | `npm view image-cockpit`（E404）；`curl -s https://api.github.com/repos/dreiachse-cyber/image-cockpit-for-codex-workflows`；`git clone --depth 1 https://github.com/dreiachse-cyber/image-cockpit-for-codex-workflows.git` → `/tmp/xc-verify/ic`；关键文件：`README.md`、`src/lib/{officialAnimations,motionRecipes,motionPilot,sprite}.ts`、`server/{index,local-generator}.ts` |
| voxel-pixel-film | 本地 `/home/hotjp/Work/voxel-pixel-film`（`origin https://github.com/juneins/voxel-pixel-film`）；关键文件：`README.md`、`SKILL.md`、`engine/{core,field,vox,fx,post}.h`、`tools/render.sh` |
| Stratix 侧 | `package.json:123`（phaser `^3.90.0`）、`vite.config.ts`、`src/world/{pixel-constitution,visual-spec}.ts`、`src/world/scenes/`、`src/world/objects/{building-layer,unit-sprite-sheet,unit-sprite-source}.ts`、`src/world/camera/{camera-math,camera-controller}.ts` |
| new-api 实测 | `curl http://127.0.0.1:3000/v1/models`、`curl -X POST http://127.0.0.1:3000/v1/images/generations -d '{}'`（**只读探针，未触发生成**）；provider 配置读自 `~/.openclaw/openclaw.json` |

**纪律自证**：本单只新建了 `reports/design/world-art-pipeline/SELECTION.md` 与 `reports/weak-model/task_1797583664083_15.md` 两个文件；未改 `src/` `packages/` `scripts/` `package.json`；未安装任何依赖进仓；外部仓库只 clone 到 `/tmp/xc-verify/`（临时目录）；未 push、未开 PR、未 merge。
