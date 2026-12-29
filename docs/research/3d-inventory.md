# World 3D 重建架构盘点（R2）

> 任务：`mission_1798557682980_22` / `task_1798559155043_1`
>
> 盘点对象：`/home/hotjp/Work/stratix-world/src/`，快照 `c36fe238c34b51c9cea4ff20b2da4b4d81cf6595`（盘点时工作树干净，全程只读）。
>
> 覆盖：`src/**/*.ts` 共 **1210** 个文件，含测试与 `.d.ts`；表内路径均相对 `src/`，按路径字典序排列。`packages/contracts` 与 `adapters/phaser` 是专项核验对象，不计入这 1210 行。

## 结论

- **保留 1118（92.40%）**：领域状态、协议、HUD、应用服务、布局/动画/投影纯逻辑均可复用。
- **替换 33（2.73%）**：主要是 Canvas 图像合成端口、相机写回、Canvas2D/ply2d 试验管线及对应测试。
- **重写 59（4.88%）**：直接 Phaser 场景/显示对象/组合根，以及真实导入这些模块或锁定其源码接线的测试。
- 3D 化不需要第二份任务状态：继续由 `WorldState`、`WorldScenePort`、`WorldEventSink` 驱动 Babylon 场景。
- 当前 `assets/` 与 `public/` 没有 GLB、glTF、OBJ、FBX、KTX2、HDR/EXR 或 `.env` 三维资产；可直用的是 2D 纹理、序列帧、字体和音频。

## 分类口径与方法

- **保留**：无 Phaser 场景、显示对象、相机或生命周期耦合。DOM HUD、注入式端口、纯 RGBA/PNG 资产生成也属此类；它们不依赖某个实时渲染引擎。
- **替换**：对外端口和行为可保留，但 Canvas/图片/相机写回/ply2d 实现需要换成 Babylon 纹理、材质、网格或相机实现。对应测试保留行为目标，替换观测替身。
- **重写**：直接 import Phaser、使用 Phaser 类型，或实际导入上述模块形成场景/装配闭包；锁定 `new Phaser.Game`、`game.scene`、Phaser Pointer/POST_RENDER 等源码接线的测试也归入此类。
- 扫描使用 TypeScript AST 区分代码标识符与注释/字符串，辅以本地 value-import 闭包和源码接线测试人工复核。仅在注释中出现“零 Phaser”不算耦合；`hud/__tests__/onboarding-appearance.test.ts` 中禁止 Phaser 的字符串断言也不算耦合。
- 每行给出主要判据。混合测试文件按最高迁移成本归类； barrel 只转出口时不因下游实现而自动升级分类。

## 统计汇总

| 分类 | 文件数 | 占比 |
| --- | ---: | ---: |
| 保留 | 1118 | 92.40% |
| 替换 | 33 | 2.73% |
| 重写 | 59 | 4.88% |
| **合计** | **1210** | **100.00%** |

| 顶层目录 | 保留 | 替换 | 重写 | 合计 |
| --- | ---: | ---: | ---: | ---: |
| `agent-platform` | 23 | 0 | 0 | 23 |
| `app` | 330 | 9 | 7 | 346 |
| `core` | 131 | 0 | 0 | 131 |
| `electron` | 7 | 0 | 0 | 7 |
| `hud` | 295 | 0 | 0 | 295 |
| `spike` | 8 | 5 | 1 | 14 |
| `stratix-agent` | 1 | 0 | 0 | 1 |
| `stratix-core` | 18 | 0 | 0 | 18 |
| `stratix-data-store` | 7 | 0 | 0 | 7 |
| `stratix-database` | 10 | 0 | 0 | 10 |
| `stratix-gateway` | 103 | 0 | 0 | 103 |
| `stratix-openclaw-adapter` | 7 | 0 | 0 | 7 |
| `stratix-orchestration` | 2 | 0 | 0 | 2 |
| `stratix-tailscale` | 2 | 0 | 0 | 2 |
| `world` | 174 | 19 | 51 | 244 |
| **合计** | **1118** | **33** | **59** | **1210** |

## 契约层影响面

### 零渲染器耦合证据

`packages/contracts/src` 共 14 个 TypeScript 文件，导出核心类型/总线、world-sync 协议、任务建筑纯映射、回放优先级、建筑合成器版本和 REST DTO。逐文件 import 清单只有：

- 包内相对引用；
- `mitt`（`core/bus.ts`）；
- `@stratix-rts/task-engine`（核心任务类型、DTO 与回放纯函数）。

AST 代码扫描未命中 `phaser`、Babylon、Canvas、WebGL/WebGPU、DOM、`src/hud` 或 `src/world` import。文本检索出现的 Phaser/World 字样均在注释中，例如 `core/types.ts` 明确禁止引用 Phaser/DOM 类型，`world/task-building.ts` 明确把绘制留给显示层；这些注释不是代码依赖。

`world-sync/protocol.ts:1083-1237` 的 `WorldScenePort` 载荷全部是契约包内的数字、字符串、DTO、Map 或纯词表。`syncCameraShake` 等注释虽以 Phaser 说明当前消费者，签名不含 Phaser 类型，Babylon 可直接实现同一端口。

### 对 3D 重建的影响

- `@stratix/contracts`、`src/core/types.ts` 的兼容门面和 `world/bridge/bus-adapter.ts` 保留。Babylon 场景实现 `WorldScenePort`，交互仍经 `WorldEventSink` 回到既有 core。
- 保留 snapshot 全量覆盖、命令回执、事件上行/下行白名单与 scope 过滤；相机位姿、位置和演出仍是表现事实，不写入第二份任务状态。
- `world/task-building.ts` 的布局与任务相位投影保留，Babylon 只消费其区域、工位、设施和点亮结果。
- 契约若需表达真正的三维坐标，应另行做 additive 版本演进；本次盘点不建议为了 Babylon 把现有 `Point` 的 `{x,y}` 强行改成 `{x,y,z}`。

## HUD 桥零渲染器耦合验证

| 文件 | 实际依赖 | 结论 |
| --- | --- | --- |
| `src/hud/bridge/bus-adapter.ts` | `core/bus`、`core/types`、HUD 主题模块 | 只有 `dispatch/subscribe/mount/latest` 与主题订阅；无 World、Phaser、Babylon、Canvas 或 DOM 对象引用 |
| `src/hud/bridge/gateway-link-port.ts` | 无 import | 三态连通性端口与共享文案，纯数据 |
| `src/hud/bridge/team-preview-client.ts` | HUD `TeamWizardPort`、注入/全局 `fetch` | HTTP DTO 适配，无渲染器类型 |

对这三个文件联合检索 `phaser|babylon|canvas|webgl|webgpu|world import|document|window|HTMLElement` 无代码命中。HUD 的 295 个 `src` 文件全部列入“保留”：DOM/Shadow DOM 与小地图 Canvas 由浏览器承载，数据经端口和快照注入，Babylon 替换不需要重写 HUD 组件体系。这里的零耦合结论专指 HUD 桥；HUD 组件自身的 Canvas 绘制不被误述为“无绘制”。

## Phaser adapter 接口面与 Babylon 最小接口清单

### 现有 `adapters/phaser` 的真实范围

目录只有 `SpriteStack.js` 和 `SpriteStack.d.ts`，是 `ply2d@0.1.1` 的 Phaser 3 适配器；两件均不计入 `src` 的 1210 文件。JS 文件头保留了 Daniel White 的 MIT 许可与上游复制说明。

现有声明面：

| 接口 | 成员 | Babylon 适配要点 |
| --- | --- | --- |
| `PhaserImageLike` | `setRotation`、`setTint`、`setTintFill`、`clearTint`、`setAlpha` |  plane/sprite 的旋转、材质颜色、阴影专用材质与 alpha |
| `PhaserContainerLike` | `x/y/visible`、`setScale`、`setPosition`、`setDepth`、`setVisible`、`add/addAt`、`destroy` | `TransformNode` 层级、缩放/位置、渲染分组或排序、可见性与销毁 |
| `PhaserSceneLike` | `add.container`、`add.image` | 由 Babylon 工厂创建节点、平面/精灵与共享材质 |
| `SpriteStackOptions` | `yaw=0`、`squash=.68`、`spacing=1`、`spread=1`、`z=0`、`autoSpin=0`；阴影开关、颜色、alpha、偏移与高度明暗 | 默认值逐项保留；阴影颜色继续用低对比材质，不抢任务状态与角色轮廓 |
| `SpriteStack` | 构造器、`x/y/z/visible/yaw/squash/spacing/spread/autoSpin`、阴影属性、`setPosition`、`explode`、`resetPose`、`update(dtSec)`、`destroy` | 公共语义保留，内部节点与材质全部由 Babylon 实现 |

Babylon 最小适配器应只暴露上述 `SpriteStack` 语义，不把 Phaser 名称继续带入新接口：

1. **构造与资源**：接收 Babylon `Scene`、纹理键/切片数、初始位置与 options；纹理和材质跨实例共享，节点按实例创建。
2. **变换与层级**：位置、yaw、squash、spacing、spread、visible；明确 Phaser 2D `rotation` 到 Babylon 平面局部轴的映射，以及 `setDepth` 到渲染排序的映射。
3. **外观**：height shade、阴影开关/颜色/alpha/偏移；避免每帧新建颜色、向量、材质或数组。
4. **动作与生命周期**：`setPosition`、`explode`、`resetPose`、`update`、`destroy`；保留 `dtSec <= .05` 钳制，reduced-motion 下禁用 auto-spin 和 explode 弹簧。
5. **可观测性**：测试只观察位置、姿态、节点数、资源释放与状态可读性，不复制 Phaser mock 形状。

### 应用级 Babylon 场景端口

`SpriteStack` 只是单体显示适配器。主场景还必须实现契约包已有的 23 个 `WorldScenePort` 方法：

- 快照：`syncUnits`、`syncSelection`、`syncTasks`、`syncInstanceView`、`syncProjectOverview`、`syncPersonalities`。
- 单位/任务：`syncTaskEvent`、`syncUnitPosition`、`syncUnitSpeaking`、`syncTaskSpeech`、`syncUnitBubble`、`syncLevelUp`、`syncExpGained`。
- 镜头/导演：`syncCameraCenter`、`syncCameraOverview`、`syncCameraExitOverview`、`syncCameraShake`、`syncDemoFocus`、`syncDirectorEvent`、`syncDirectorMode`、`syncFocusUnit`、`syncUnitFocus`。
- 回放：`syncReplayBeat`。

交互出口保留 `WorldEventSink` 的 13 个方法：`unitClick`、`projectClick`、`unitChatOpen`、`selectionBox`、`cameraMoved`、`cameraViewMode`、`flushCamera`、`unitPosition`、`unitMove`、`unitFocusFire`、`unitBubble`、`soundCue`、`directorMode`；`WorldBridge` 另保留 `scope`、`refresh`、`destroy`。这样任务状态仍只有 core/server 一份。

## Assets 可直用清单

“直用”指 Babylon 可作为纹理、序列帧、字体或音频读取，不代表都是三维模型。许可按仓库内证据逐项登记，衍生素材不标 CC0。

| 资产 | 数量 / 规格 | Babylon 用法 | 许可与署名 |
| --- | --- | --- | --- |
| `assets/fx/default/celebrate.{png,json}` | 1400×1400，69 帧 | 序列帧纹理/粒子替代，完成反馈 | pixelfx MIT；保留 `vendor/pixelfx/LICENSE`、`NOTICE.md`，含 Patch / Hugo Duprez 等署名 |
| `command.{png,json}` | 1976×1856，101 帧 | 指令反馈 | 同上；不得标 CC0 |
| `despawn.{png,json}` | 672×552，33 帧 | 下场反馈 | 同上；不得标 CC0 |
| `error.{png,json}` | 1216×1044，65 帧 | 报错反馈，控制亮度与覆盖范围 | 同上；不得标 CC0 |
| `levelUp.{png,json}` | 1536×1360，59 帧 | 升级反馈 | 同上；不得标 CC0 |
| `spawn.{png,json}` | 1664×1500，77 帧 | 入场反馈 | 同上；不得标 CC0 |
| `assets/fonts/fusion-pixel-12px-zh-hans.woff2` | 175528 B，6928 码位子集 | HUD/3D GUI 字体 | Fusion Pixel，TakWolf，SIL OFL 1.1；这是上游子集，须随附 `OFL-FusionPixel.txt` 与版权，衍生字体继续 OFL |
| `public/sfx/{select,dispatch,complete,error,milestone}.mp3` | 5 个音频 | Babylon Audio / 既有 WebAudio | `hud/sound-engine.ts` 逐项登记 Freesound CC0：fs:320181、54405、243701、242503、442943 |
| `public/rts-textures/{cartoon,cyberpunk,fantasy,nature}/*.png` | 44 张，4 主题×11 类；地表 256/1024²，装饰 64/128 级 | 地面 albedo、decal、billboard；不是 PBR 材质包 | `tools/texture-generator` 纯代码生成、无外部素材，随项目 MIT；保留生成器与来源说明 |

补充核对：

- 四个主题的 `ground_base_alt.png` 与各自 `ground_base.png` SHA-256 相同；四主题 `flower.png` 也相同。重建时可去重，减少纹理上传与显存占用。
- `world/README.md` 所述 LPC `assets/spritesheets/` 不入库，当前资产清单不能把它当成已具备的可直用资产；北极星文档也已标记 LPC 退役。
- `src/spike` 下的截图、carve 切片和验证产物属于实验证据，不进入生产直用清单；AIGC 生成物以各自 `provenance.json` 和模型条款为准，不能因入库就标 CC0。
- `docs/research/3d-assets-sources.md` 中的 Kenney、Quaternius、Poly Haven 等是外部候选来源，尚未下载进当前资产目录，不计入“现有可直用”。

## 重建批次建议

| 批次 | 范围 | 主要文件面 | 完成判据 |
| --- | --- | --- | --- |
| **B0 · 契约与基线** | 固定现有状态/事件/布局契约，建立 Babylon 场景端口与测试替身 | `packages/contracts`、`world/bridge`、纯映射与相机数学；不改协议语义 | 同一 `WorldState` 可驱动 fake Babylon port；事件上下行、scope、布局回归通过 |
| **B1 · 引擎壳与最小适配器** | Babylon Engine/Scene、生命周期、相机、资源释放、SpriteStack 最小适配 | 重写 `app/main/main-entry.ts`、场景切换；替换 `camera-controller`；新 Babylon adapter | 空场景→大厅→战场→销毁闭环；`WorldScenePort` 23 方法可接；无每帧对象分配，reduced-motion 生效 |
| **B2 · 地形与静态设施** | 地面、区域、建筑、昼夜材质与可直用纹理 | 重写 `ground-layer`、`building-layer`、`LobbyScene`；复用 `MapBoard`、软件光栅/PNG 生成与 rts 纹理 | 缩略视角下区域/设施轮廓清晰；任务状态不进入第二份存储；纹理去重与资源释放可测 |
| **B3 · 单位、交互与反馈** | 单位、选择、移动、气泡、依赖流、任务/升级 FX、SpriteStack | 重写 `unit-layer`、`task-fx-layer`、`sprite-fx-layer` 等；替换角色 Canvas 合成端口 | 点选/框选/右键移动/聚焦全链路工作；形状+图标+颜色三重状态编码；FX 有池上限与 reduced-motion 降级 |
| **B4 · 回放、导演与整体验收** | 回放、导演、总览、小地图投影、远程同步、实验管线取舍 | 重写 `replay-layer`、`project-overview-layer`、`BattlefieldScene` 剩余面；保留 HUD；替换需要的 spike 管线 | 远程快照/事件无回环，回放与实时一致；HUD 窄屏可读；性能、清理、许可台账和端到端测试通过 |

B2/B3 可并行，但都依赖 B1 的相机、纹理和生命周期约定。Spike 不进生产主线，只有被明确选用的算法或资产管线才进入对应批次。

## 1210 文件逐文件三分类表

| # | 文件（相对 `src/`） | 分类 | 依据 / 重建说明 |
| ---: | --- | --- | --- |
| 1 | `agent-platform/ipc/execution.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 2 | `agent-platform/ipc/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 3 | `agent-platform/ipc/providers.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 4 | `agent-platform/ipc/workflow.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 5 | `agent-platform/orchestration/graph-builder.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 6 | `agent-platform/orchestration/state.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 7 | `agent-platform/providers/adapters/anthropic.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 8 | `agent-platform/providers/adapters/base.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 9 | `agent-platform/providers/adapters/deepseek.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 10 | `agent-platform/providers/adapters/google.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 11 | `agent-platform/providers/adapters/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 12 | `agent-platform/providers/adapters/moonshot.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 13 | `agent-platform/providers/adapters/ollama.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 14 | `agent-platform/providers/adapters/openai.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 15 | `agent-platform/providers/adapters/qwen.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 16 | `agent-platform/providers/adapters/stepfun.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 17 | `agent-platform/providers/registry.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 18 | `agent-platform/providers/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 19 | `agent-platform/workflow/presets/code-review.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 20 | `agent-platform/workflow/presets/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 21 | `agent-platform/workflow/presets/multi-agent-chat.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 22 | `agent-platform/workflow/presets/single-agent.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 23 | `agent-platform/workflow/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 24 | `app/__tests__/agent-manifest-client.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 25 | `app/__tests__/appearance-preview-service.test.ts` | 替换 | 行为断言保留；随 `app/services/appearance-preview-service.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 26 | `app/__tests__/atlas-gateway-port.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 27 | `app/__tests__/battlefield-play-layer.e2e.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 28 | `app/__tests__/camera-view-port.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 29 | `app/__tests__/character-bake-degrade.test.ts` | 替换 | 行为断言保留；随 `app/services/character-bake-service.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 30 | `app/__tests__/character-bake-fixture.test.ts` | 替换 | 行为断言保留；随 `world/appearance/__tests__/helpers/bake-fixture.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 31 | `app/__tests__/character-bake-service.test.ts` | 替换 | 行为断言保留；随 `app/services/character-bake-service.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 32 | `app/__tests__/character-creation-entry.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 33 | `app/__tests__/character-creation-regression-entry.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 34 | `app/__tests__/chat-transport-bridge.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 35 | `app/__tests__/cli-transport-dsh.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 36 | `app/__tests__/code-fx-sources.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 37 | `app/__tests__/copilot-agent-choice.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 38 | `app/__tests__/day-replay.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 39 | `app/__tests__/demo-mode-m0-evidence-reconcile.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 40 | `app/__tests__/demo-task-port.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 41 | `app/__tests__/dev-flags-remote.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 42 | `app/__tests__/gateway-link.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 43 | `app/__tests__/hello-loop.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 44 | `app/__tests__/helpers/creation-assembly.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 45 | `app/__tests__/helpers/fake-process.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 46 | `app/__tests__/helpers/load-budget.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 47 | `app/__tests__/input-focus.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 48 | `app/__tests__/m2-12-lobby-card.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 49 | `app/__tests__/needs-you-port.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 50 | `app/__tests__/onboarding-host.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 51 | `app/__tests__/onboarding-tour-launch.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 52 | `app/__tests__/onboarding-trigger.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 53 | `app/__tests__/peer-turn-timeout.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 54 | `app/__tests__/persistence/character-schema-v9.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 55 | `app/__tests__/persistence/chat-history.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 56 | `app/__tests__/persistence/chat-service-client.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 57 | `app/__tests__/persistence/exp-record.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 58 | `app/__tests__/persistence/exp-service-client.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 59 | `app/__tests__/persistence/game-save-coordinator.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 60 | `app/__tests__/persistence/pipeline-stamp-service-write.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 61 | `app/__tests__/persistence/position-seed-owner.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 62 | `app/__tests__/persistence/unit-position-instance-id.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 63 | `app/__tests__/project-drawer-wiring.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 64 | `app/__tests__/project-overview-click.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 65 | `app/__tests__/remote-scene-state-replay.test.ts` | 重写 | 源码接线断言锁定 Phaser Game、场景生命周期、相机或 Pointer；随 Babylon 组合根/场景重写。 |
| 66 | `app/__tests__/rts-focus-search.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 67 | `app/__tests__/rts-overview-chrome.test.ts` | 重写 | 源码接线断言锁定 Phaser Game、场景生命周期、相机或 Pointer；随 Babylon 组合根/场景重写。 |
| 68 | `app/__tests__/session-compress-config.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 69 | `app/__tests__/session-history.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 70 | `app/__tests__/sync-dev-fallback-guard.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 71 | `app/__tests__/task-214-closed-loop.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 72 | `app/__tests__/task-board-client.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 73 | `app/__tests__/task-shell-ledger.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 74 | `app/__tests__/team-plan-client.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 75 | `app/__tests__/team-preview-guard.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 76 | `app/__tests__/title-provider.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 77 | `app/__tests__/unit-sprite-source.test.ts` | 替换 | 行为断言保留；随 `app/services/unit-sprite-source.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 78 | `app/__tests__/world-focus-navigation-instance-gate.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 79 | `app/__tests__/world-navigation-preferences.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 80 | `app/demo/demo-task-port.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 81 | `app/dev/fx-code-dev-main.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 82 | `app/dev/global.d.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 83 | `app/dev/hello-loop-entry.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 84 | `app/dev/hello-loop-panel.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 85 | `app/entry-paths.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 86 | `app/fx/code-fx-sources.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 87 | `app/fx/fx-code-pixelfx.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 88 | `app/fx/pixelfx.d.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 89 | `app/main/__tests__/client-import-graph.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 90 | `app/main/camera-view-port.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 91 | `app/main/custom-agents-bridge.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 92 | `app/main/day-night-preference.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 93 | `app/main/dev-flags.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 94 | `app/main/input-focus.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 95 | `app/main/main-entry.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 96 | `app/main/needs-you-port.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 97 | `app/main/onboarding-host.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 98 | `app/main/onboarding-tour-launch.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 99 | `app/main/onboarding-trigger.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 100 | `app/main/renderer-process-shim.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 101 | `app/main/team-formation-alignment.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 102 | `app/services/__tests__/world-focus-navigation.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 103 | `app/services/agent-chat-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 104 | `app/services/agent-detector-auth.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 105 | `app/services/agent-detector-record.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 106 | `app/services/agent-detector.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 107 | `app/services/agent-manifest-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 108 | `app/services/appearance-environment.ts` | 替换 | 公开服务接口保留；Canvas/Image 合成与预览实现替换为 Babylon 纹理或离线图像缓冲。 |
| 109 | `app/services/appearance-preview-game.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 110 | `app/services/appearance-preview-service.ts` | 替换 | 公开服务接口保留；Canvas/Image 合成与预览实现替换为 Babylon 纹理或离线图像缓冲。 |
| 111 | `app/services/atlas-agent-move-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 112 | `app/services/atlas-collaboration-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 113 | `app/services/atlas-copilot-audit.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 114 | `app/services/atlas-copilot-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 115 | `app/services/atlas-copilot-session.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 116 | `app/services/atlas-gateway-port.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 117 | `app/services/atlas-instance-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 118 | `app/services/atlas-joint-debug-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 119 | `app/services/atlas-joint-debug-verifier-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 120 | `app/services/atlas-projection-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 121 | `app/services/atlas-xproject-message-store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 122 | `app/services/backend-preferences-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 123 | `app/services/backend-preferences.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 124 | `app/services/channel-heartbeat.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 125 | `app/services/character-bake-service.ts` | 替换 | 公开服务接口保留；Canvas/Image 合成与预览实现替换为 Babylon 纹理或离线图像缓冲。 |
| 126 | `app/services/character-bake-store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 127 | `app/services/chat-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 128 | `app/services/chat-transport-bridge.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 129 | `app/services/cli-transport/adapters/aider.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 130 | `app/services/cli-transport/adapters/capability.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 131 | `app/services/cli-transport/adapters/claude.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 132 | `app/services/cli-transport/adapters/codex.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 133 | `app/services/cli-transport/adapters/custom.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 134 | `app/services/cli-transport/adapters/dsh-probe.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 135 | `app/services/cli-transport/adapters/dsh.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 136 | `app/services/cli-transport/adapters/index.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 137 | `app/services/cli-transport/adapters/kimi.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 138 | `app/services/cli-transport/adapters/minimax.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 139 | `app/services/cli-transport/adapters/openclaw.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 140 | `app/services/cli-transport/adapters/opencode.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 141 | `app/services/cli-transport/cgroup-limit.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 142 | `app/services/cli-transport/claude-mcp-client-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 143 | `app/services/cli-transport/claude-mcp-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 144 | `app/services/cli-transport/claude-transcript.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 145 | `app/services/cli-transport/cli-status-liveness.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 146 | `app/services/cli-transport/death-evidence.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 147 | `app/services/cli-transport/delivery-form-probe.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 148 | `app/services/cli-transport/dsh-endpoint-patch-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 149 | `app/services/cli-transport/dsh-endpoint.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 150 | `app/services/cli-transport/dsh-entry.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 151 | `app/services/cli-transport/dsh-mcp-client-patch-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 152 | `app/services/cli-transport/dsh-mcp-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 153 | `app/services/cli-transport/dsh-node-runtime.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 154 | `app/services/cli-transport/dsh-sandbox-patch.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 155 | `app/services/cli-transport/executor-capabilities.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 156 | `app/services/cli-transport/heap-budget.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 157 | `app/services/cli-transport/index.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 158 | `app/services/cli-transport/kimi-session-log.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 159 | `app/services/cli-transport/lane-warmup.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 160 | `app/services/cli-transport/liveness-probe.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 161 | `app/services/cli-transport/manifest.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 162 | `app/services/cli-transport/mise-tracked-configs.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 163 | `app/services/cli-transport/native-preflight.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 164 | `app/services/cli-transport/node-process.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 165 | `app/services/cli-transport/oomd-exemption.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 166 | `app/services/cli-transport/oomd-kill-evidence.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 167 | `app/services/cli-transport/openclaw-session-events.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 168 | `app/services/cli-transport/pid-namespace-command.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 169 | `app/services/cli-transport/proc-activity.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 170 | `app/services/cli-transport/proc-fs.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 171 | `app/services/cli-transport/proc-reaper.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 172 | `app/services/cli-transport/proc-residue-facts.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 173 | `app/services/cli-transport/rate-limit-breaker.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 174 | `app/services/cli-transport/rate-limit-probe.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 175 | `app/services/cli-transport/runtime.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 176 | `app/services/cli-transport/sandbox-availability.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 177 | `app/services/cli-transport/sandbox-whitelist.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 178 | `app/services/cli-transport/session-event-liveness.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 179 | `app/services/cli-transport/spawn-env.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 180 | `app/services/cli-transport/spawn-failure-evidence.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 181 | `app/services/cli-transport/timeout-reason.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 182 | `app/services/cli-transport/transport.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 183 | `app/services/cli-transport/worker-cgroup-scope.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 184 | `app/services/cli-transport/workspace-git-activity.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 185 | `app/services/context-file.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 186 | `app/services/copilot-agent-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 187 | `app/services/copilot-credential-store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 188 | `app/services/copilot-model-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 189 | `app/services/custom-api-transport.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 190 | `app/services/day-replay.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 191 | `app/services/delivery-gate-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 192 | `app/services/delivery-gate.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 193 | `app/services/dispatch-contract-question-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 194 | `app/services/dispatch-contract-question.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 195 | `app/services/dispatch-cwd.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 196 | `app/services/dispatch-instance-stagger.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 197 | `app/services/dispatch-policy-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 198 | `app/services/dispatch-pump-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 199 | `app/services/eval-optimize-agent.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 200 | `app/services/eval-optimize-evidence-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 201 | `app/services/eval-optimize-loop.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 202 | `app/services/exp-config.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 203 | `app/services/gap-ledger.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 204 | `app/services/gateway-link.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 205 | `app/services/goal-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 206 | `app/services/health-monitor.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 207 | `app/services/idle-timeout-default.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 208 | `app/services/integration-pipeline-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 209 | `app/services/integration-pipeline.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 210 | `app/services/ledger-projection-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 211 | `app/services/llm-title-provider.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 212 | `app/services/memo-context-block.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 213 | `app/services/mission-settlement-ledger-reseed.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 214 | `app/services/mission-settlement-ledger.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 215 | `app/services/node-exec.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 216 | `app/services/persistence/agent-assignment-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 217 | `app/services/persistence/agent-health-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 218 | `app/services/persistence/agent-health-record.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 219 | `app/services/persistence/atlas-copilot-agent-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 220 | `app/services/persistence/atlas-copilot-audit-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 221 | `app/services/persistence/atlas-copilot-session-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 222 | `app/services/persistence/atlas-joint-debug-store-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 223 | `app/services/persistence/atlas-project-contract-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 224 | `app/services/persistence/atlas-projection-source-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 225 | `app/services/persistence/atlas-workspace-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 226 | `app/services/persistence/atlas-xproject-message-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 227 | `app/services/persistence/backend-preferences-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 228 | `app/services/persistence/capability-store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 229 | `app/services/persistence/capacity-limits.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 230 | `app/services/persistence/character-id-map-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 231 | `app/services/persistence/character-id-rewrite.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 232 | `app/services/persistence/character-record.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 233 | `app/services/persistence/chat-history-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 234 | `app/services/persistence/chat-history.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 235 | `app/services/persistence/chat-service-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 236 | `app/services/persistence/custom-agent-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 237 | `app/services/persistence/default-sandbox-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 238 | `app/services/persistence/default-sandbox.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 239 | `app/services/persistence/eval-optimize-loop-store-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 240 | `app/services/persistence/exp-event-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 241 | `app/services/persistence/exp-record.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 242 | `app/services/persistence/exp-service-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 243 | `app/services/persistence/game-save-coordinator.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 244 | `app/services/persistence/game-save-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 245 | `app/services/persistence/instance-loader-mirror.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 246 | `app/services/persistence/instance-loader-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 247 | `app/services/persistence/instance-loader.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 248 | `app/services/persistence/instance-scope.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 249 | `app/services/persistence/label-store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 250 | `app/services/persistence/manual-placement-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 251 | `app/services/persistence/memo-store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 252 | `app/services/persistence/mission-settlement-ledger-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 253 | `app/services/persistence/pipeline-record-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 254 | `app/services/persistence/pipeline-record.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 255 | `app/services/persistence/program-record-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 256 | `app/services/persistence/project-archive-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 257 | `app/services/persistence/project-archive.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 258 | `app/services/persistence/roster-materializer.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 259 | `app/services/persistence/session-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 260 | `app/services/persistence/session-event-archive.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 261 | `app/services/persistence/session-event-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 262 | `app/services/persistence/session-external-ref-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 263 | `app/services/persistence/session-external-ref-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 264 | `app/services/persistence/session-persister.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 265 | `app/services/persistence/session-reader.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 266 | `app/services/persistence/task-continuation-store-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 267 | `app/services/persistence/task-driver-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 268 | `app/services/persistence/task-record-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 269 | `app/services/persistence/task-record.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 270 | `app/services/persistence/task-service-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 271 | `app/services/persistence/task-timeline-dao.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 272 | `app/services/persistence/task-world-adoption.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 273 | `app/services/pipeline-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 274 | `app/services/program-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 275 | `app/services/progression-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 276 | `app/services/project-aggregate.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 277 | `app/services/project-context-loader.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 278 | `app/services/project-context.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 279 | `app/services/project-data-paths.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 280 | `app/services/project-registry.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 281 | `app/services/pull-affinity.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 282 | `app/services/rate-limit-breaker-store-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 283 | `app/services/rate-limit-breaker-store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 284 | `app/services/remote-store/__tests__/m1-15-missing-project-instances.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 285 | `app/services/remote-store/__tests__/remote-seam-task-buildings.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 286 | `app/services/remote-store/__tests__/remote-store-refresh-recovery.test.ts` | 重写 | 源码接线断言锁定 Phaser Game、场景生命周期、相机或 Pointer；随 Babylon 组合根/场景重写。 |
| 287 | `app/services/remote-store/__tests__/remote-store.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 288 | `app/services/remote-store/index.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 289 | `app/services/remote-store/remote-store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 290 | `app/services/requirement-gate.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 291 | `app/services/resume-pump-handoff.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 292 | `app/services/review-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 293 | `app/services/runtime-paths.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 294 | `app/services/secretref/index.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 295 | `app/services/secretref/node-io.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 296 | `app/services/secretref/node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 297 | `app/services/secretref/parse.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 298 | `app/services/secretref/resolve.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 299 | `app/services/secretref/store-registration.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 300 | `app/services/secretref/store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 301 | `app/services/secretref/target-env.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 302 | `app/services/secretref/types.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 303 | `app/services/self-authored-task-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 304 | `app/services/session-compress-config.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 305 | `app/services/session-event-log.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 306 | `app/services/session-history/session-history.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 307 | `app/services/session-reference.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 308 | `app/services/session-title.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 309 | `app/services/stratix-context.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 310 | `app/services/task-artifact-rescue-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 311 | `app/services/task-artifact-rescue.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 312 | `app/services/task-artifacts.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 313 | `app/services/task-board-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 314 | `app/services/task-claim-credential.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 315 | `app/services/task-claim-lock-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 316 | `app/services/task-continuation-store.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 317 | `app/services/task-delivery-base-stale-disk.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 318 | `app/services/task-delivery-base-stale-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 319 | `app/services/task-delivery-base-stale.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 320 | `app/services/task-delivery-coupling.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 321 | `app/services/task-delivery-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 322 | `app/services/task-delivery-queue.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 323 | `app/services/task-delivery-whitespace.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 324 | `app/services/task-delivery.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 325 | `app/services/task-derived-scope-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 326 | `app/services/task-derived-scope.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 327 | `app/services/task-driver.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 328 | `app/services/task-engine-source-fingerprint-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 329 | `app/services/task-envelope-read.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 330 | `app/services/task-execution-environment.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 331 | `app/services/task-path-authorization-ledger.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 332 | `app/services/task-report.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 333 | `app/services/task-result-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 334 | `app/services/task-result.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 335 | `app/services/task-retry.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 336 | `app/services/task-scratch-archive.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 337 | `app/services/task-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 338 | `app/services/task-session-recorder.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 339 | `app/services/task-shell-ledger.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 340 | `app/services/task-timeout-renewal-port.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 341 | `app/services/task-workspace-lifecycle-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 342 | `app/services/task-workspace-lifecycle.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 343 | `app/services/task-workspace-reclaim-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 344 | `app/services/task-workspace-reclaim.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 345 | `app/services/task-workspace-reconcile-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 346 | `app/services/task-workspace-reconcile.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 347 | `app/services/task-workspace-stratix-links-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 348 | `app/services/team-guardrail-contract.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 349 | `app/services/team-intent-matcher.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 350 | `app/services/team-plan-client.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 351 | `app/services/team-plan-execution.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 352 | `app/services/team-plan.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 353 | `app/services/team-preview-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 354 | `app/services/team-request-parser.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 355 | `app/services/unit-sprite-source.ts` | 替换 | 公开服务接口保留；Canvas/Image 合成与预览实现替换为 Babylon 纹理或离线图像缓冲。 |
| 356 | `app/services/usage-ledger-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 357 | `app/services/usage-reading.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 358 | `app/services/vision-describe-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 359 | `app/services/wake-adapter.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 360 | `app/services/worker-context-resolver.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 361 | `app/services/worker-context.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 362 | `app/services/worker-record-service.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 363 | `app/services/worker-record-store-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 364 | `app/services/worker-record.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 365 | `app/services/workspace-lifecycle-ledger-node.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 366 | `app/services/workspace-lifecycle-reclaim.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 367 | `app/services/world-focus-navigation.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 368 | `app/services/world-navigation-preferences.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 369 | `app/services/world-path.ts` | 保留 | 应用服务、远程同步或 DOM 组合逻辑；无 Phaser 渲染对象依赖。 |
| 370 | `core/agent-link/gateway-transport.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 371 | `core/agent-link/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 372 | `core/agent-link/manager.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 373 | `core/agent-link/protocol.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 374 | `core/agent-link/session.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 375 | `core/agent-link/transport.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 376 | `core/agent-link/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 377 | `core/bus.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 378 | `core/cache.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 379 | `core/camera.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 380 | `core/capability/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 381 | `core/capability/match.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 382 | `core/capability/modality.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 383 | `core/capability/patch.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 384 | `core/capability/registry.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 385 | `core/capability/text.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 386 | `core/capability/tier.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 387 | `core/capability/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 388 | `core/capacity.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 389 | `core/character/delete-guard.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 390 | `core/character/growth.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 391 | `core/character/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 392 | `core/character/manager.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 393 | `core/character/name.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 394 | `core/character/persona.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 395 | `core/character/profile.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 396 | `core/character/unit-projection.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 397 | `core/command-rejection.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 398 | `core/custom-agent.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 399 | `core/dispatch/delivery-contract.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 400 | `core/dispatch/extra-repo-audit.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 401 | `core/dispatch/fanout-gate.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 402 | `core/dispatch/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 403 | `core/dispatch/match.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 404 | `core/dispatch/pump.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 405 | `core/dispatch/session-reuse.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 406 | `core/dispatch-policy/defaults.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 407 | `core/dispatch-policy/diff.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 408 | `core/dispatch-policy/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 409 | `core/dispatch-policy/internal.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 410 | `core/dispatch-policy/mission-wip.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 411 | `core/dispatch-policy/pull-reserve.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 412 | `core/dispatch-policy/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 413 | `core/dispatch-policy/usage-class.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 414 | `core/dispatch-policy/validate.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 415 | `core/facility-vocabulary.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 416 | `core/goal/hill-climb.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 417 | `core/goal/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 418 | `core/goal/program-climb.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 419 | `core/goal/score.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 420 | `core/info-layer.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 421 | `core/labels/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 422 | `core/labels/vocabulary.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 423 | `core/ledger/ledger-projection.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 424 | `core/link/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 425 | `core/link/resolve-link.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 426 | `core/locale.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 427 | `core/mission/dualtrack.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 428 | `core/mission/failed-delivery-disposition.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 429 | `core/mission/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 430 | `core/mission/lineage.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 431 | `core/mission/machine.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 432 | `core/mission/manager.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 433 | `core/mission/mission-pipeline.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 434 | `core/mission/queue.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 435 | `core/mission/reevaluation.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 436 | `core/mission/settlement.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 437 | `core/mission/wip-gate.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 438 | `core/mission/wip.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 439 | `core/needs-you/delivery-lineage.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 440 | `core/needs-you/event-packet.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 441 | `core/needs-you/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 442 | `core/needs-you/needs-you-summary.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 443 | `core/needs-you/report-checklist.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 444 | `core/needs-you/unmatched-inbox.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 445 | `core/pipeline/gate-executor.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 446 | `core/pipeline/gate-table.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 447 | `core/preferences.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 448 | `core/progression/curve.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 449 | `core/progression/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 450 | `core/progression/unlocks.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 451 | `core/progression/weights.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 452 | `core/project/atlas-collaboration.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 453 | `core/project/atlas-copilot.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 454 | `core/project/atlas-projection.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 455 | `core/project/atlas-task-dependency.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 456 | `core/project/entity-scope.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 457 | `core/project/instance-display.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 458 | `core/review/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 459 | `core/review/review-task.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 460 | `core/review/verdict.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 461 | `core/runtime.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 462 | `core/session/compress.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 463 | `core/session/context-replay.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 464 | `core/session/executor-capabilities.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 465 | `core/session/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 466 | `core/session/machine.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 467 | `core/session/manager.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 468 | `core/session/reference.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 469 | `core/session/session-tail.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 470 | `core/session/title-provider.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 471 | `core/session/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 472 | `core/store.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 473 | `core/task/claim.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 474 | `core/task/driver.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 475 | `core/task/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 476 | `core/task/machine.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 477 | `core/task/manager.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 478 | `core/task/pipeline.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 479 | `core/task/queue-reason.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 480 | `core/task/run-policy.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 481 | `core/task/wake-ticket.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 482 | `core/task/worker-result.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 483 | `core/theme/bubble-copy.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 484 | `core/theme/demo-render-budget.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 485 | `core/theme/fx-palette.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 486 | `core/theme/motion-spec.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 487 | `core/theme/personality.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 488 | `core/theme/pixel-constitution.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 489 | `core/theme/pixel-palette.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 490 | `core/theme/skin-registry.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 491 | `core/theme/visual-spec.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 492 | `core/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 493 | `core/unit/formation.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 494 | `core/unit/group.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 495 | `core/unit/selection.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 496 | `core/usage/fanout-cost.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 497 | `core/usage/model-switch.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 498 | `core/usage/usage-envelope-scan.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 499 | `core/usage/usage-extract.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 500 | `core/workspace/workspace-lifecycle.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 501 | `electron/__tests__/chat-run-pid-namespace-e2e.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 502 | `electron/__tests__/chat-run-pid-namespace.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 503 | `electron/__tests__/custom-agent-capability-wiring.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 504 | `electron/__tests__/preload-read-channels-kept.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 505 | `electron/__tests__/preload-retired-channels.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 506 | `electron/main.ts` | 保留 | Electron 壳、IPC 或其测试；与战场渲染器无关。 |
| 507 | `electron/preload.ts` | 保留 | Electron 壳、IPC 或其测试；与战场渲染器无关。 |
| 508 | `hud/__tests__/agent-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 509 | `hud/__tests__/agent-panel-pipeline.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 510 | `hud/__tests__/agent-panel.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 511 | `hud/__tests__/appearance-unlock-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 512 | `hud/__tests__/approval-tray-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 513 | `hud/__tests__/battle-report-pr.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 514 | `hud/__tests__/battle-report.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 515 | `hud/__tests__/battle-reserve-band.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 516 | `hud/__tests__/battlefield-approval-tray.e2e.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 517 | `hud/__tests__/battlefield-approval-tray.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 518 | `hud/__tests__/battlefield-dispatch-dialog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 519 | `hud/__tests__/battlefield-task-dialog.cooldown.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 520 | `hud/__tests__/bus-adapter.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 521 | `hud/__tests__/character-appearance-edit.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 522 | `hud/__tests__/character-capabilities.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 523 | `hud/__tests__/character-chat-drawer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 524 | `hud/__tests__/character-creation-regression-wizard.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 525 | `hud/__tests__/character-editor-tabs.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 526 | `hud/__tests__/character-growth-tab.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 527 | `hud/__tests__/character-screen.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 528 | `hud/__tests__/click-health.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 529 | `hud/__tests__/command-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 530 | `hud/__tests__/command-line.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 531 | `hud/__tests__/command-palette.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 532 | `hud/__tests__/command-panel-copilot.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 533 | `hud/__tests__/command-panel.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 534 | `hud/__tests__/control-island.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 535 | `hud/__tests__/copilot-toolbar-model.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 536 | `hud/__tests__/current-task-projection.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 537 | `hud/__tests__/day-replay-now-card.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 538 | `hud/__tests__/day-replay.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 539 | `hud/__tests__/demo-candidate-lister-wiring.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 540 | `hud/__tests__/demo-candidates.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 541 | `hud/__tests__/demo-panel-readability.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 542 | `hud/__tests__/demo-playback.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 543 | `hud/__tests__/demo-result-contract.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 544 | `hud/__tests__/demo-scenario.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 545 | `hud/__tests__/demo-session.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 546 | `hud/__tests__/demo-task-replay-fixtures.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 547 | `hud/__tests__/demo-task-replay.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 548 | `hud/__tests__/director-toggle.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 549 | `hud/__tests__/empty-state.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 550 | `hud/__tests__/error-glow.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 551 | `hud/__tests__/focus-fire-cooldown.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 552 | `hud/__tests__/gateway-banner.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 553 | `hud/__tests__/growth-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 554 | `hud/__tests__/growth-chart.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 555 | `hud/__tests__/helpers/jsdom-styles.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 556 | `hud/__tests__/helpers/shadow-widget.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 557 | `hud/__tests__/hud-accepted-receipt-guard.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 558 | `hud/__tests__/hud-layout.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 559 | `hud/__tests__/icon-system.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 560 | `hud/__tests__/immersive-layer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 561 | `hud/__tests__/interaction-matrix.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 562 | `hud/__tests__/interaction-occlusion.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 563 | `hud/__tests__/lobby-panel.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 564 | `hud/__tests__/log-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 565 | `hud/__tests__/log-drawer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 566 | `hud/__tests__/main-screen-narrow-rail-height.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 567 | `hud/__tests__/main-screen-world-sync-status.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 568 | `hud/__tests__/main-screen.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 569 | `hud/__tests__/markdown.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 570 | `hud/__tests__/marquee.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 571 | `hud/__tests__/milestone.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 572 | `hud/__tests__/minimap-jump-toast.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 573 | `hud/__tests__/minimap.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 574 | `hud/__tests__/mission-confirm.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 575 | `hud/__tests__/mission-detail.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 576 | `hud/__tests__/mode-strip.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 577 | `hud/__tests__/motion-signature.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 578 | `hud/__tests__/motion-token-guard.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 579 | `hud/__tests__/narrow-panel-collapse.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 580 | `hud/__tests__/needs-you-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 581 | `hud/__tests__/needs-you-inbox.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 582 | `hud/__tests__/needs-you-mount.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 583 | `hud/__tests__/new-task-dialog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 584 | `hud/__tests__/onboarding-appearance.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 585 | `hud/__tests__/onboarding-custom-agent.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 586 | `hud/__tests__/onboarding-screen.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 587 | `hud/__tests__/onboarding-tour-backend.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 588 | `hud/__tests__/onboarding-tour-narrow-geometry.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 589 | `hud/__tests__/onboarding-tour.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 590 | `hud/__tests__/onboarding-wizard-state.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 591 | `hud/__tests__/pipeline-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 592 | `hud/__tests__/pixel-icon-set.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 593 | `hud/__tests__/project-drawer-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 594 | `hud/__tests__/project-drawer-polish.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 595 | `hud/__tests__/project-drawer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 596 | `hud/__tests__/prompt-composer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 597 | `hud/__tests__/replay-clock.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 598 | `hud/__tests__/scan-band.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 599 | `hud/__tests__/session-catalog-rows.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 600 | `hud/__tests__/session-panel-drawer-layer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 601 | `hud/__tests__/session-panel-reading-column.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 602 | `hud/__tests__/session-panel.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 603 | `hud/__tests__/settings-screen.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 604 | `hud/__tests__/sfx-service.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 605 | `hud/__tests__/shortcut-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 606 | `hud/__tests__/shortcut-help.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 607 | `hud/__tests__/shortcut-manager.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 608 | `hud/__tests__/shortcut-matrix.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 609 | `hud/__tests__/skin-switch.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 610 | `hud/__tests__/sound-engine.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 611 | `hud/__tests__/sound-id-contract.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 612 | `hud/__tests__/sound-sync.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 613 | `hud/__tests__/state-view-current-only.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 614 | `hud/__tests__/status-screen.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 615 | `hud/__tests__/strat-button-aria-expanded.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 616 | `hud/__tests__/swimlane-axis-rework.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 617 | `hud/__tests__/swimlane-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 618 | `hud/__tests__/swimlane-timeline.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 619 | `hud/__tests__/swimlane.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 620 | `hud/__tests__/task-assign-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 621 | `hud/__tests__/task-board-catalog-backlog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 622 | `hud/__tests__/task-board-filter.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 623 | `hud/__tests__/task-board-r4.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 624 | `hud/__tests__/task-board-real-data.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 625 | `hud/__tests__/task-board-recovery.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 626 | `hud/__tests__/task-board.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 627 | `hud/__tests__/task-output-catalog.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 628 | `hud/__tests__/task-output-panel.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 629 | `hud/__tests__/task-status-line.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 630 | `hud/__tests__/team-builder.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 631 | `hud/__tests__/team-command.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 632 | `hud/__tests__/team-entry-convergence.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 633 | `hud/__tests__/team-onboarding.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 634 | `hud/__tests__/team-wizard-expired.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 635 | `hud/__tests__/team-wizard.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 636 | `hud/__tests__/toast-host.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 637 | `hud/__tests__/topbar-capsule-anchor.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 638 | `hud/__tests__/topbar-task-shrink.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 639 | `hud/__tests__/trophy-wall-pr.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 640 | `hud/__tests__/trophy-wall.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 641 | `hud/__tests__/v34-feature-matrix.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 642 | `hud/bridge/bus-adapter.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 643 | `hud/bridge/gateway-link-port.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 644 | `hud/bridge/team-preview-client.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 645 | `hud/components/battlefield-approval-tray/approval-tray-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 646 | `hud/components/battlefield-approval-tray/battlefield-approval-tray.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 647 | `hud/components/battlefield-dispatch-dialog/battlefield-dispatch-dialog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 648 | `hud/components/battlefield-empty/battlefield-empty.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 649 | `hud/components/battlefield-task-dialog/battlefield-task-dialog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 650 | `hud/components/chat-drawer/chat-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 651 | `hud/components/chat-drawer/chat-drawer.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 652 | `hud/components/chat-drawer/demo-fake-stream.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 653 | `hud/components/command-palette/command-palette.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 654 | `hud/components/demo-mode/battle-report.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 655 | `hud/components/demo-mode/battle-report.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 656 | `hud/components/demo-mode/demo-candidates.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 657 | `hud/components/demo-mode/demo-playback.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 658 | `hud/components/demo-mode/demo-registry.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 659 | `hud/components/demo-mode/demo-replay-controller.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 660 | `hud/components/demo-mode/demo-scenario.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 661 | `hud/components/demo-mode/demo-session.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 662 | `hud/components/demo-mode/demo-task-replay.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 663 | `hud/components/empty-state/empty-state.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 664 | `hud/components/gateway-banner/gateway-banner.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 665 | `hud/components/growth-chart/growth-chart.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 666 | `hud/components/marquee/marquee-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 667 | `hud/components/marquee/marquee.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 668 | `hud/components/marquee/milestone.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 669 | `hud/components/minimap/minimap-projection.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 670 | `hud/components/minimap/minimap.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 671 | `hud/components/mode-strip/mode-strip.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 672 | `hud/components/new-task-dialog/dispatch-budget.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 673 | `hud/components/new-task-dialog/new-task-dialog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 674 | `hud/components/onboarding-tour/onboarding-tour-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 675 | `hud/components/onboarding-tour/onboarding-tour.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 676 | `hud/components/reading-column/__tests__/reading-column.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 677 | `hud/components/reading-column/reading-column.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 678 | `hud/components/reading-column/reading-logic.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 679 | `hud/components/replay/day-replay.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 680 | `hud/components/replay/now-card.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 681 | `hud/components/replay/replay-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 682 | `hud/components/replay/replay-clock.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 683 | `hud/components/replay/replay-controller.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 684 | `hud/components/replay/replay-projection.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 685 | `hud/components/rts-focus-search/rts-focus-search.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 686 | `hud/components/rts-focus-search/rts-focus-search.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 687 | `hud/components/screen-fx/error-glow.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 688 | `hud/components/screen-fx/scan-band.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 689 | `hud/components/screen-fx/screen-fx-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 690 | `hud/components/sfx/sfx-service.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 691 | `hud/components/shortcuts/shortcut-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 692 | `hud/components/shortcuts/shortcut-help.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 693 | `hud/components/shortcuts/shortcut-manager.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 694 | `hud/components/task-output/task-output-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 695 | `hud/components/task-output/task-output-panel.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 696 | `hud/components/team-onboarding/team-onboarding.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 697 | `hud/components/team-wizard/team-wizard-port.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 698 | `hud/components/team-wizard/team-wizard.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 699 | `hud/components/toast/toast-host.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 700 | `hud/dev/hud-dev-entry.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 701 | `hud/global.d.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 702 | `hud/layers/__tests__/info-layer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 703 | `hud/layers/__tests__/layer-switch.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 704 | `hud/layers/__tests__/occlusion.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 705 | `hud/layers/info-layer.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 706 | `hud/layers/layer-switch.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 707 | `hud/layers/occlusion.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 708 | `hud/layout/battle-reserve.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 709 | `hud/layout/hud-layout.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 710 | `hud/layout/narrow-viewport.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 711 | `hud/lib/app-actions.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 712 | `hud/lib/atlas-focus-event.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 713 | `hud/lib/atlas-move-command.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 714 | `hud/lib/command-registry.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 715 | `hud/lib/draft-store.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 716 | `hud/lib/markdown.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 717 | `hud/lib/recent-commands.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 718 | `hud/lib/team-builder.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 719 | `hud/panels/__tests__/task-board-mission-progress.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 720 | `hud/panels/agent-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 721 | `hud/panels/agent-panel.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 722 | `hud/panels/atlas-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 723 | `hud/panels/command-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 724 | `hud/panels/command-panel.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 725 | `hud/panels/command-registry.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 726 | `hud/panels/copilot-toolbar-model.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 727 | `hud/panels/focus-fire-cooldown.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 728 | `hud/panels/log-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 729 | `hud/panels/log-drawer.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 730 | `hud/panels/mission-confirm.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 731 | `hud/panels/needs-you-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 732 | `hud/panels/needs-you-inbox.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 733 | `hud/panels/pipeline-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 734 | `hud/panels/project-drawer-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 735 | `hud/panels/project-drawer.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 736 | `hud/panels/prompt-composer.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 737 | `hud/panels/session-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 738 | `hud/panels/session-panel.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 739 | `hud/panels/swimlane-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 740 | `hud/panels/swimlane-timeline.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 741 | `hud/panels/swimlane.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 742 | `hud/panels/task-assign-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 743 | `hud/panels/task-board-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 744 | `hud/panels/task-board.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 745 | `hud/panels/task-status-line.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 746 | `hud/panels/trophy-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 747 | `hud/panels/trophy-wall.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 748 | `hud/screens/agent-manifest-port.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 749 | `hud/screens/appearance-preview-port.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 750 | `hud/screens/appearance-unlock-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 751 | `hud/screens/backend-preferences-port.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 752 | `hud/screens/character-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 753 | `hud/screens/character-experience.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 754 | `hud/screens/character-growth-data.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 755 | `hud/screens/character-screen-chrome.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 756 | `hud/screens/character-screen-events.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 757 | `hud/screens/character-screen-templates.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 758 | `hud/screens/character-screen.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 759 | `hud/screens/copilot-agent-port.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 760 | `hud/screens/custom-agents-port.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 761 | `hud/screens/growth-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 762 | `hud/screens/lobby-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 763 | `hud/screens/lobby-panel.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 764 | `hud/screens/main-screen-controls.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 765 | `hud/screens/main-screen-layout.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 766 | `hud/screens/main-screen-panels.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 767 | `hud/screens/main-screen-style.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 768 | `hud/screens/main-screen-view.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 769 | `hud/screens/main-screen.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 770 | `hud/screens/onboarding-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 771 | `hud/screens/onboarding-screen.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 772 | `hud/screens/persona-presets.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 773 | `hud/screens/settings-screen.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 774 | `hud/screens/status-catalog.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 775 | `hud/screens/status-screen.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 776 | `hud/sound-engine.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 777 | `hud/theme/__tests__/css-token-parser.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 778 | `hud/theme/__tests__/demo-mode.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 779 | `hud/theme/__tests__/demo-readonly.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 780 | `hud/theme/__tests__/fx-palette-reader.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 781 | `hud/theme/__tests__/layer-tokens.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 782 | `hud/theme/__tests__/pixel-font.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 783 | `hud/theme/__tests__/playwright.config.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 784 | `hud/theme/__tests__/skin-tokens.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 785 | `hud/theme/__tests__/surface-token-cases.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 786 | `hud/theme/__tests__/surface-tokens.browser.spec.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 787 | `hud/theme/__tests__/surface-tokens.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 788 | `hud/theme/__tests__/theme-controller.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 789 | `hud/theme/__tests__/visual-tokens.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 790 | `hud/theme/demo-mode.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 791 | `hud/theme/demo-readonly.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 792 | `hud/theme/fx-palette-reader.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 793 | `hud/theme/layer-tokens.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 794 | `hud/theme/motion-tokens.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 795 | `hud/theme/pixel-font.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 796 | `hud/theme/skin-icons.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 797 | `hud/theme/surface-tokens.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 798 | `hud/theme/theme-controller.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 799 | `hud/theme/type-scale.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 800 | `hud/theme/visual-tokens.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 801 | `hud/widgets/icon-set.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 802 | `hud/widgets/strat-button.ts` | 保留 | DOM HUD、Canvas 小组件或注入端口；不依赖 Phaser 场景，Babylon 化可直接复用。 |
| 803 | `spike/carve-stack/assets.d.ts` | 保留 | 确定性 LOD、像素帧缓冲、体素数据或资源声明；无 Phaser 耦合。 |
| 804 | `spike/carve-stack/main.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 805 | `spike/planet-lod/catalog.ts` | 替换 | LOD/出图/交互管线接口保留；Canvas2D 呈现替换为 Babylon 纹理、网格与拾取。 |
| 806 | `spike/planet-lod/frame.ts` | 保留 | 确定性 LOD、像素帧缓冲、体素数据或资源声明；无 Phaser 耦合。 |
| 807 | `spike/planet-lod/interaction-loop/main.ts` | 替换 | LOD/出图/交互管线接口保留；Canvas2D 呈现替换为 Babylon 纹理、网格与拾取。 |
| 808 | `spike/planet-lod/interaction-loop/orbit-flight.ts` | 保留 | 确定性 LOD、像素帧缓冲、体素数据或资源声明；无 Phaser 耦合。 |
| 809 | `spike/planet-lod/lod.ts` | 保留 | 确定性 LOD、像素帧缓冲、体素数据或资源声明；无 Phaser 耦合。 |
| 810 | `spike/planet-lod/main.ts` | 替换 | LOD/出图/交互管线接口保留；Canvas2D 呈现替换为 Babylon 纹理、网格与拾取。 |
| 811 | `spike/planet-lod/palette.ts` | 保留 | 确定性 LOD、像素帧缓冲、体素数据或资源声明；无 Phaser 耦合。 |
| 812 | `spike/planet-lod/pipeline-canvas2d.ts` | 替换 | LOD/出图/交互管线接口保留；Canvas2D 呈现替换为 Babylon 纹理、网格与拾取。 |
| 813 | `spike/planet-lod/pipeline-ply2d.ts` | 替换 | 公共渲染管线契约保留；ply2d core 实现替换为 Babylon 管线。 |
| 814 | `spike/planet-lod/pipeline.ts` | 保留 | 确定性 LOD、像素帧缓冲、体素数据或资源声明；无 Phaser 耦合。 |
| 815 | `spike/planet-lod/planet-field.ts` | 保留 | 确定性 LOD、像素帧缓冲、体素数据或资源声明；无 Phaser 耦合。 |
| 816 | `spike/planet-lod/volumes.ts` | 保留 | 确定性 LOD、像素帧缓冲、体素数据或资源声明；无 Phaser 耦合。 |
| 817 | `stratix-agent/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 818 | `stratix-core/StratixEventBus.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 819 | `stratix-core/agent/AgentRouter.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 820 | `stratix-core/agent/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 821 | `stratix-core/budget/BudgetController.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 822 | `stratix-core/budget/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 823 | `stratix-core/config/defaults.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 824 | `stratix-core/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 825 | `stratix-core/stratix-protocol.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 826 | `stratix-core/types/event-bus-types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 827 | `stratix-core/types/index.d.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 828 | `stratix-core/types/stratix-types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 829 | `stratix-core/utils/OpenAIEndpointBuilder.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 830 | `stratix-core/utils/StratixConfigValidator.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 831 | `stratix-core/utils/StratixEventBuilder.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 832 | `stratix-core/utils/StratixIdGenerator.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 833 | `stratix-core/utils/StratixRequestHelper.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 834 | `stratix-core/utils/id.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 835 | `stratix-core/utils/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 836 | `stratix-data-store/BackupManager.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 837 | `stratix-data-store/LogStore.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 838 | `stratix-data-store/OpenClawConnectionStore.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 839 | `stratix-data-store/StratixDataStore.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 840 | `stratix-data-store/TemplateLibrary.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 841 | `stratix-data-store/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 842 | `stratix-data-store/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 843 | `stratix-database/AgentCapabilityRepository.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 844 | `stratix-database/AgentChatMessageRepository.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 845 | `stratix-database/AgentRepository.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 846 | `stratix-database/AuditLogRepository.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 847 | `stratix-database/SkillRepository.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 848 | `stratix-database/StratixDatabase.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 849 | `stratix-database/TaskFlowRepository.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 850 | `stratix-database/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 851 | `stratix-database/schema-version.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 852 | `stratix-database/sqlite-adapter.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 853 | `stratix-gateway/agent/AgentOrchestrationService.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 854 | `stratix-gateway/agent/agents/LLMAgent.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 855 | `stratix-gateway/agent/agents/OpenClawAgent.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 856 | `stratix-gateway/agent/agents/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 857 | `stratix-gateway/api/apiKeyStore.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 858 | `stratix-gateway/api/routes/atlas.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 859 | `stratix-gateway/api/routes/drivers.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 860 | `stratix-gateway/api/routes/tasks.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 861 | `stratix-gateway/api/routes/team-plans.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 862 | `stratix-gateway/api/websocket/world-sync/endpoint.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 863 | `stratix-gateway/api/websocket/world-sync/protocol.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 864 | `stratix-gateway/api/websocket/world-sync/session.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 865 | `stratix-gateway/dataStoreService.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 866 | `stratix-gateway/mcp/arg-spelling.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 867 | `stratix-gateway/mcp/args.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 868 | `stratix-gateway/mcp/compact.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 869 | `stratix-gateway/mcp/copilot.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 870 | `stratix-gateway/mcp/dialect.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 871 | `stratix-gateway/mcp/dualtrack-store.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 872 | `stratix-gateway/mcp/envelope.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 873 | `stratix-gateway/mcp/reconcile-report.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 874 | `stratix-gateway/mcp/registry.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 875 | `stratix-gateway/mcp/scope-guard.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 876 | `stratix-gateway/mcp/server.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 877 | `stratix-gateway/mcp/tools/ask-progress.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 878 | `stratix-gateway/mcp/tools/assign-mission-rollback.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 879 | `stratix-gateway/mcp/tools/atlas.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 880 | `stratix-gateway/mcp/tools/breaker-gate.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 881 | `stratix-gateway/mcp/tools/camera.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 882 | `stratix-gateway/mcp/tools/capability.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 883 | `stratix-gateway/mcp/tools/character.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 884 | `stratix-gateway/mcp/tools/chat.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 885 | `stratix-gateway/mcp/tools/common.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 886 | `stratix-gateway/mcp/tools/context-file.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 887 | `stratix-gateway/mcp/tools/contract-consistency.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 888 | `stratix-gateway/mcp/tools/contract-mismatch-audit.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 889 | `stratix-gateway/mcp/tools/deliverable-intent.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 890 | `stratix-gateway/mcp/tools/delivery-convergence.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 891 | `stratix-gateway/mcp/tools/delivery-merge-failed-default.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 892 | `stratix-gateway/mcp/tools/delivery-merge-ledger.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 893 | `stratix-gateway/mcp/tools/dispatch-policy.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 894 | `stratix-gateway/mcp/tools/driver-identity.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 895 | `stratix-gateway/mcp/tools/driver.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 896 | `stratix-gateway/mcp/tools/eval.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 897 | `stratix-gateway/mcp/tools/fanout-cost-preflight.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 898 | `stratix-gateway/mcp/tools/goal.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 899 | `stratix-gateway/mcp/tools/governance.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 900 | `stratix-gateway/mcp/tools/labels.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 901 | `stratix-gateway/mcp/tools/memo.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 902 | `stratix-gateway/mcp/tools/mission-exempt-settle.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 903 | `stratix-gateway/mcp/tools/mission-metadata-store.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 904 | `stratix-gateway/mcp/tools/mission.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 905 | `stratix-gateway/mcp/tools/orchestration.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 906 | `stratix-gateway/mcp/tools/orphan-settle.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 907 | `stratix-gateway/mcp/tools/output-budget.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 908 | `stratix-gateway/mcp/tools/pipeline.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 909 | `stratix-gateway/mcp/tools/program.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 910 | `stratix-gateway/mcp/tools/project.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 911 | `stratix-gateway/mcp/tools/pull.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 912 | `stratix-gateway/mcp/tools/queue.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 913 | `stratix-gateway/mcp/tools/reconcile.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 914 | `stratix-gateway/mcp/tools/registry.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 915 | `stratix-gateway/mcp/tools/release.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 916 | `stratix-gateway/mcp/tools/session.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 917 | `stratix-gateway/mcp/tools/task-links.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 918 | `stratix-gateway/mcp/tools/task.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 919 | `stratix-gateway/mcp/tools/team-bootstrap-guardrails.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 920 | `stratix-gateway/mcp/tools/team-bootstrap.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 921 | `stratix-gateway/mcp/tools/team.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 922 | `stratix-gateway/mcp/tools/unit-balance.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 923 | `stratix-gateway/mcp/tools/unit-roster.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 924 | `stratix-gateway/mcp/tools/usage.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 925 | `stratix-gateway/mcp/tools/verification-output-scope.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 926 | `stratix-gateway/mcp/tools/vision.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 927 | `stratix-gateway/mcp/tools/wip-facts.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 928 | `stratix-gateway/mcp/tools/world.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 929 | `stratix-gateway/mcp/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 930 | `stratix-gateway/mcp/validation.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 931 | `stratix-gateway/service/agent-detection.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 932 | `stratix-gateway/service/boot.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 933 | `stratix-gateway/service/branch-sweep.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 934 | `stratix-gateway/service/cc-channel.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 935 | `stratix-gateway/service/cc-transport.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 936 | `stratix-gateway/service/delivery-merge-node.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 937 | `stratix-gateway/service/extra-repo-audit.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 938 | `stratix-gateway/service/lost-session-residue.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 939 | `stratix-gateway/service/mission-report.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 940 | `stratix-gateway/service/model-request-timeout.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 941 | `stratix-gateway/service/orphan-task-reconcile.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 942 | `stratix-gateway/service/probe-dispatch.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 943 | `stratix-gateway/service/process-death-watchdog.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 944 | `stratix-gateway/service/reconcile-death-channel.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 945 | `stratix-gateway/service/release-deploy-node.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 946 | `stratix-gateway/service/release-drift-node.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 947 | `stratix-gateway/service/retained-workspace-reclaim.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 948 | `stratix-gateway/service/storage.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 949 | `stratix-gateway/service/stratix-service.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 950 | `stratix-gateway/service/task-execution.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 951 | `stratix-gateway/service/task-output-activity.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 952 | `stratix-gateway/service/task-path-authorization.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 953 | `stratix-gateway/service/world-persist.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 954 | `stratix-gateway/service/world-restore.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 955 | `stratix-gateway/service/world-snapshot.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 956 | `stratix-openclaw-adapter/ConnectionPool.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 957 | `stratix-openclaw-adapter/GatewayOpenClawAdapter.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 958 | `stratix-openclaw-adapter/LocalOpenClawAdapter.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 959 | `stratix-openclaw-adapter/RemoteOpenClawAdapter.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 960 | `stratix-openclaw-adapter/WebSocketOpenClawAdapter.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 961 | `stratix-openclaw-adapter/index.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 962 | `stratix-openclaw-adapter/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 963 | `stratix-orchestration/task-queue/TaskItem.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 964 | `stratix-orchestration/task-queue/TaskQueueService.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 965 | `stratix-tailscale/EmbeddedTailscale.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 966 | `stratix-tailscale/types.ts` | 保留 | 领域、协议、存储、网关或服务逻辑；渲染器无关。 |
| 967 | `world/__tests__/ambience-layout.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 968 | `world/__tests__/battlefield-initial-camera.test.ts` | 重写 | 源码接线断言锁定 Phaser Game、场景生命周期、相机或 Pointer；随 Babylon 组合根/场景重写。 |
| 969 | `world/__tests__/battlefield-scene-reset.test.ts` | 重写 | 实际导入重写模块 `world/scenes/BattlefieldScene.ts`；场景装配或其行为测试需同步重建。 |
| 970 | `world/__tests__/battlefield-state-refresh.test.ts` | 重写 | 源码接线断言锁定 Phaser Game、场景生命周期、相机或 Pointer；随 Babylon 组合根/场景重写。 |
| 971 | `world/__tests__/bus-adapter.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 972 | `world/__tests__/camera-nav.test.ts` | 替换 | 相机数学断言保留；`CameraController` 的 scroll 替身与场景接缝改用 Babylon 相机观测面。 |
| 973 | `world/__tests__/camera-overview.test.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 974 | `world/__tests__/camera-shake.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 975 | `world/__tests__/camera.test.ts` | 替换 | 相机数学断言保留；`CameraController` 的 scroll 替身与场景接缝改用 Babylon 相机观测面。 |
| 976 | `world/__tests__/click-semantics.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 977 | `world/__tests__/code-fx-production-wiring.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 978 | `world/__tests__/director-frame.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 979 | `world/__tests__/director.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 980 | `world/__tests__/exp-gain-flow.e2e.test.ts` | 重写 | 实际导入重写模块 `world/scenes/BattlefieldScene.ts`；场景装配或其行为测试需同步重建。 |
| 981 | `world/__tests__/focus-link.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 982 | `world/__tests__/focus-unit-wiring.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 983 | `world/__tests__/ground-layout.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 984 | `world/__tests__/info-layer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 985 | `world/__tests__/input-focus.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 986 | `world/__tests__/instance-ceremony.test.ts` | 重写 | 实际导入重写模块 `world/objects/instance-nameplate.ts`；场景装配或其行为测试需同步重建。 |
| 987 | `world/__tests__/interaction-fx.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 988 | `world/__tests__/interaction-matrix.test.ts` | 重写 | 实际导入重写模块 `world/scenes/BattlefieldScene.ts`；场景装配或其行为测试需同步重建。 |
| 989 | `world/__tests__/keyboard-priority.test.ts` | 重写 | 实际导入重写模块 `world/scenes/BattlefieldScene.ts`；场景装配或其行为测试需同步重建。 |
| 990 | `world/__tests__/lobby-scene.test.ts` | 重写 | 实际导入重写模块 `world/scenes/LobbyScene.ts`；场景装配或其行为测试需同步重建。 |
| 991 | `world/__tests__/motion.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 992 | `world/__tests__/personality-cue.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 993 | `world/__tests__/personality-index.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 994 | `world/__tests__/personality-wiring.test.ts` | 重写 | 实际导入重写模块 `world/scenes/BattlefieldScene.ts`；场景装配或其行为测试需同步重建。 |
| 995 | `world/__tests__/pixel-constitution.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 996 | `world/__tests__/pixel-palette.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 997 | `world/__tests__/progression-unlocks.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 998 | `world/__tests__/project-overview-wiring.test.ts` | 重写 | 源码接线断言锁定 Phaser Game、场景生命周期、相机或 Pointer；随 Babylon 组合根/场景重写。 |
| 999 | `world/__tests__/replay-board.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1000 | `world/__tests__/replay-playback-control.test.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1001 | `world/__tests__/scene-switch.test.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1002 | `world/__tests__/spawn-camera-alignment.test.ts` | 替换 | 相机数学断言保留；`CameraController` 的 scroll 替身与场景接缝改用 Babylon 相机观测面。 |
| 1003 | `world/__tests__/speech-bubble.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1004 | `world/__tests__/speech-trigger.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1005 | `world/__tests__/speech-wiring.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1006 | `world/__tests__/task-building-layout-bounds.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1007 | `world/__tests__/task-building-layout-plan.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1008 | `world/__tests__/task-building.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1009 | `world/__tests__/task-fx.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1010 | `world/__tests__/task-queued-badge.test.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1011 | `world/__tests__/task-speech-snapshot-wiring.test.ts` | 重写 | 实际导入重写模块 `world/scenes/BattlefieldScene.ts`；场景装配或其行为测试需同步重建。 |
| 1012 | `world/__tests__/time-mode.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1013 | `world/__tests__/unit-color.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1014 | `world/__tests__/unit-entrance.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1015 | `world/__tests__/unit-position-seed.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1016 | `world/__tests__/unit-presence.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1017 | `world/__tests__/unit-registry.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1018 | `world/__tests__/unit-sprite-sheet.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1019 | `world/__tests__/unit-task-position-wiring.test.ts` | 重写 | 实际导入重写模块 `world/scenes/BattlefieldScene.ts`；场景装配或其行为测试需同步重建。 |
| 1020 | `world/__tests__/v34-feature-matrix.test.ts` | 重写 | 源码接线断言锁定 Phaser Game、场景生命周期、相机或 Pointer；随 Babylon 组合根/场景重写。 |
| 1021 | `world/__tests__/visual-spec.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1022 | `world/appearance/__tests__/appearance-randomizer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1023 | `world/appearance/__tests__/bake-cache-key.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1024 | `world/appearance/__tests__/brand-presets.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1025 | `world/appearance/__tests__/building-bake-cache-key.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1026 | `world/appearance/__tests__/building-composer-version.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1027 | `world/appearance/__tests__/building-composer.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1028 | `world/appearance/__tests__/building-part-registry.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1029 | `world/appearance/__tests__/building-recipe-schema.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1030 | `world/appearance/__tests__/building-render-pipeline.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1031 | `world/appearance/__tests__/character-bake-fixture.test.ts` | 替换 | 行为断言保留；随 `world/appearance/__tests__/helpers/bake-fixture.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 1032 | `world/appearance/__tests__/character-composer.test.ts` | 替换 | 行为断言保留；随 `world/appearance/character-composer.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 1033 | `world/appearance/__tests__/character-look.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1034 | `world/appearance/__tests__/code-fx-policy.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1035 | `world/appearance/__tests__/code-fx-routing.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1036 | `world/appearance/__tests__/composer-version.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1037 | `world/appearance/__tests__/fx-atlas.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1038 | `world/appearance/__tests__/fx-palette.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1039 | `world/appearance/__tests__/fx-variants.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1040 | `world/appearance/__tests__/helpers/bake-fixture.ts` | 替换 | 行为断言保留；随 `world/appearance/character-composer.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 1041 | `world/appearance/__tests__/helpers/building-sample-recipes.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1042 | `world/appearance/__tests__/helpers/building-sample-writer.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1043 | `world/appearance/__tests__/helpers/composer-version-hash.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1044 | `world/appearance/__tests__/helpers/fakes.ts` | 替换 | 测试接口保留；HTMLCanvas/Image 假件替换为 Babylon 纹理与图像缓冲假件。 |
| 1045 | `world/appearance/__tests__/helpers/scenery-sample-recipes.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1046 | `world/appearance/__tests__/helpers/scenery-sample-writer.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1047 | `world/appearance/__tests__/lpc-node-canvas.test.ts` | 替换 | 行为断言保留；随 `world/appearance/character-composer.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 1048 | `world/appearance/__tests__/lpc-real-assets.test.ts` | 替换 | 行为断言保留；随 `world/appearance/character-composer.ts` 替换 Canvas/相机替身与 Babylon 纹理观测面。 |
| 1049 | `world/appearance/__tests__/part-registry.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1050 | `world/appearance/__tests__/personality-gesture.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1051 | `world/appearance/__tests__/phase-animation.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1052 | `world/appearance/__tests__/scenery-generators.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1053 | `world/appearance/__tests__/spritesheet-path.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1054 | `world/appearance/__tests__/task-animation.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1055 | `world/appearance/__tests__/unit-animation.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1056 | `world/appearance/appearance-randomizer.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1057 | `world/appearance/bake-cache-key.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1058 | `world/appearance/bake-sheet-meta.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1059 | `world/appearance/brand-presets.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1060 | `world/appearance/building-bake-cache-key.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1061 | `world/appearance/building-composer-version.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1062 | `world/appearance/building-composer.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1063 | `world/appearance/building-part-registry.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1064 | `world/appearance/building-recipe-schema.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1065 | `world/appearance/building-render-pipeline.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1066 | `world/appearance/building-sprite-png.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1067 | `world/appearance/building-sprite-raster.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1068 | `world/appearance/character-composer.ts` | 替换 | 角色合成计划与公开方法保留；Canvas/Image 合成实现适配 Babylon 纹理或离线纹理管线。 |
| 1069 | `world/appearance/character-look.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1070 | `world/appearance/code-fx-policy.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1071 | `world/appearance/code-fx-routing.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1072 | `world/appearance/code-fx-sources.ts` | 替换 | 读口形状保留；Phaser registry 与特效源类型改由 Babylon 组合根和端口提供。 |
| 1073 | `world/appearance/composer-version.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1074 | `world/appearance/constants.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1075 | `world/appearance/fx-asset-path.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1076 | `world/appearance/fx-atlas.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1077 | `world/appearance/fx-palette.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1078 | `world/appearance/fx-sources.generated.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1079 | `world/appearance/fx-variants.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1080 | `world/appearance/image-cache.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1081 | `world/appearance/part-config.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1082 | `world/appearance/part-registry.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1083 | `world/appearance/phase-animation.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1084 | `world/appearance/scenery-generators.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1085 | `world/appearance/spritesheet-path.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1086 | `world/appearance/task-animation.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1087 | `world/appearance/types.ts` | 替换 | 部位与合成数据类型保留；`HTMLCanvasElement` 结果类型替换为渲染器中立图像缓冲/Babylon 纹理。 |
| 1088 | `world/appearance/unit-animation.ts` | 保留 | 外观数据、动画/特效映射、注册表或纯 RGBA/PNG 生成；无 Phaser 对象耦合。 |
| 1089 | `world/bridge/bus-adapter.ts` | 保留 | 总线桥、场景端口或人设投影；无渲染器 import，继续连接 core 与 Babylon。 |
| 1090 | `world/bridge/personality-index.ts` | 保留 | 总线桥、场景端口或人设投影；无渲染器 import，继续连接 core 与 Babylon。 |
| 1091 | `world/camera/__tests__/project-overview-layout.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1092 | `world/camera/__tests__/project-overview-marker.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1093 | `world/camera/camera-controller.ts` | 替换 | `CameraController` 接口保留；`scrollX/scrollY` 写回替换为 Babylon 相机位姿与视口映射。 |
| 1094 | `world/camera/camera-math.ts` | 保留 | 相机数学、交互策略、导演宿主或布局数据；不持有 Phaser 对象。 |
| 1095 | `world/camera/camera-nav.ts` | 保留 | 相机数学、交互策略、导演宿主或布局数据；不持有 Phaser 对象。 |
| 1096 | `world/camera/director-policy.ts` | 保留 | 相机数学、交互策略、导演宿主或布局数据；不持有 Phaser 对象。 |
| 1097 | `world/camera/director.ts` | 保留 | 相机数学、交互策略、导演宿主或布局数据；不持有 Phaser 对象。 |
| 1098 | `world/camera/index.ts` | 保留 | 相机数学、交互策略、导演宿主或布局数据；不持有 Phaser 对象。 |
| 1099 | `world/camera/project-overview-layout.ts` | 保留 | 相机数学、交互策略、导演宿主或布局数据；不持有 Phaser 对象。 |
| 1100 | `world/camera/project-overview-marker.ts` | 保留 | 相机数学、交互策略、导演宿主或布局数据；不持有 Phaser 对象。 |
| 1101 | `world/click-semantics.ts` | 保留 | 世界层视觉常量、输入/动效策略或兼容门面；无 Phaser 代码依赖。 |
| 1102 | `world/dev/animation-dev-scene.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1103 | `world/dev/animation-main.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1104 | `world/dev/fx-dev-main.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1105 | `world/dev/main.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1106 | `world/dev/speech-dev-scene.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1107 | `world/dev/speech-main.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1108 | `world/input-focus.ts` | 保留 | 世界层视觉常量、输入/动效策略或兼容门面；无 Phaser 代码依赖。 |
| 1109 | `world/keyboard-priority.ts` | 保留 | 世界层视觉常量、输入/动效策略或兼容门面；无 Phaser 代码依赖。 |
| 1110 | `world/motion.ts` | 保留 | 世界层视觉常量、输入/动效策略或兼容门面；无 Phaser 代码依赖。 |
| 1111 | `world/objects/__tests__/building-layer.test.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1112 | `world/objects/__tests__/code-fx-layer.test.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1113 | `world/objects/__tests__/dependency-flow-downstream.test.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1114 | `world/objects/__tests__/dependency-flow-layer.test.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1115 | `world/objects/__tests__/dependency-flow.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1116 | `world/objects/__tests__/fx-router.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1117 | `world/objects/__tests__/pose-projection.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1118 | `world/objects/__tests__/project-overview-layer.test.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1119 | `world/objects/__tests__/projection-replay-consistency.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1120 | `world/objects/__tests__/replay-pose.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1121 | `world/objects/__tests__/replay-priority.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1122 | `world/objects/__tests__/sprite-fx-touchpoints.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1123 | `world/objects/__tests__/task-building-terminal-split.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1124 | `world/objects/__tests__/task-building-visual-state.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1125 | `world/objects/__tests__/timeline-replay.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1126 | `world/objects/__tests__/unit-frame-runner.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1127 | `world/objects/__tests__/window-light.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1128 | `world/objects/ambience-layout.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1129 | `world/objects/building-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1130 | `world/objects/cloud-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1131 | `world/objects/code-fx-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1132 | `world/objects/dependency-flow-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1133 | `world/objects/dependency-flow.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1134 | `world/objects/director-frame-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1135 | `world/objects/director-frame.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1136 | `world/objects/focus-link-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1137 | `world/objects/focus-link.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1138 | `world/objects/fx-router.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1139 | `world/objects/ground-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1140 | `world/objects/ground-layout.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1141 | `world/objects/instance-nameplate.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1142 | `world/objects/personality-cue.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1143 | `world/objects/pose-projection.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1144 | `world/objects/project-overview-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1145 | `world/objects/replay-board.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1146 | `world/objects/replay-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1147 | `world/objects/replay-priority.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1148 | `world/objects/selection-box.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1149 | `world/objects/speech-bubble-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1150 | `world/objects/speech-bubble.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1151 | `world/objects/speech-trigger.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1152 | `world/objects/sprite-fx-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1153 | `world/objects/task-building.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1154 | `world/objects/task-fx-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1155 | `world/objects/task-fx.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1156 | `world/objects/timeline-replay.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1157 | `world/objects/unit-entrance.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1158 | `world/objects/unit-frame-runner.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1159 | `world/objects/unit-layer.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1160 | `world/objects/unit-object.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1161 | `world/objects/unit-presence.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1162 | `world/objects/unit-registry.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1163 | `world/objects/unit-sprite-sheet.ts` | 保留 | 状态到表现模型、几何、站位或动画纯逻辑；绘制交给 Babylon 层。 |
| 1164 | `world/objects/unit-sprite-source.ts` | 替换 | `UnitSpriteSource` 端口保留；HTMLCanvas 产物改为 Babylon 可上传纹理/图像缓冲。 |
| 1165 | `world/pixel-constitution.ts` | 保留 | 世界层视觉常量、输入/动效策略或兼容门面；无 Phaser 代码依赖。 |
| 1166 | `world/planet-bundle/__tests__/headless.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1167 | `world/planet-bundle/__tests__/helpers/fixtures.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1168 | `world/planet-bundle/__tests__/legacy.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1169 | `world/planet-bundle/__tests__/loader.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1170 | `world/planet-bundle/__tests__/manifest.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1171 | `world/planet-bundle/__tests__/semver.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1172 | `world/planet-bundle/__tests__/stargate-duet.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1173 | `world/planet-bundle/__tests__/walkable.test.ts` | 保留 | 纯逻辑、契约或注入端口测试；无 Phaser 代码依赖，随被测模块保留。 |
| 1174 | `world/planet-bundle/completeness.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1175 | `world/planet-bundle/gamespec.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1176 | `world/planet-bundle/headless.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1177 | `world/planet-bundle/index.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1178 | `world/planet-bundle/legacy.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1179 | `world/planet-bundle/loader.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1180 | `world/planet-bundle/manifest.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1181 | `world/planet-bundle/planet.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1182 | `world/planet-bundle/semver.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1183 | `world/planet-bundle/source.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1184 | `world/planet-bundle/stargate-duet.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1185 | `world/planet-bundle/validate.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1186 | `world/planet-bundle/version.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1187 | `world/planet-bundle/walkable.ts` | 保留 | 星球包数据契约、校验、加载或 headless 状态机；渲染无关。 |
| 1188 | `world/scenes/BattlefieldScene.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1189 | `world/scenes/LobbyScene.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1190 | `world/scenes/fx-asset-scene.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1191 | `world/scenes/scene-switch.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1192 | `world/scenes/spike/lod/lod-atlas.ts` | 替换 | 图集布局接口保留；Canvas atlas 上传改为 Babylon DynamicTexture/纹理数组。 |
| 1193 | `world/scenes/spike/lod/lod-canvas2d.ts` | 替换 | LOD 渲染档位接口保留；Canvas2D 直渲实现替换为 Babylon 材质/网格管线。 |
| 1194 | `world/scenes/spike/lod/lod-main.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1195 | `world/scenes/spike/lod/lod-palette.ts` | 保留 | 场景实验的资产生成、共享数学或纯数据；未持有 Phaser 场景对象。 |
| 1196 | `world/scenes/spike/lod/lod-pixels.ts` | 替换 | 像素绘制与轮廓算法保留语义；`ImageData` blit 接口替换为 Babylon 纹理缓冲。 |
| 1197 | `world/scenes/spike/lod/lod-recipe.ts` | 保留 | 场景实验的资产生成、共享数学或纯数据；未持有 Phaser 场景对象。 |
| 1198 | `world/scenes/spike/lod/lod-rng.ts` | 保留 | 场景实验的资产生成、共享数学或纯数据；未持有 Phaser 场景对象。 |
| 1199 | `world/scenes/spike/lod/lod-scene.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1200 | `world/scenes/spike/lod/lod-town.ts` | 保留 | 场景实验的资产生成、共享数学或纯数据；未持有 Phaser 场景对象。 |
| 1201 | `world/scenes/spike/lod/lod-view.ts` | 保留 | 场景实验的资产生成、共享数学或纯数据；未持有 Phaser 场景对象。 |
| 1202 | `world/scenes/spike/spike-assets.ts` | 保留 | 场景实验的资产生成、共享数学或纯数据；未持有 Phaser 场景对象。 |
| 1203 | `world/scenes/spike/spike-core.ts` | 替换 | ply2d core 封装接口保留；底层画布渲染替换为 Babylon 场景与材质。 |
| 1204 | `world/scenes/spike/spike-main.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1205 | `world/scenes/spike/spike-measure.ts` | 替换 | 测量输入/输出保留；Canvas 像素采样替换为 Babylon 纹理读回或离屏缓冲。 |
| 1206 | `world/scenes/spike/spike-scene.ts` | 重写 | 直接 import Phaser 或使用其类型；Phaser 场景/显示对象/测试桩需按 Babylon 重建。 |
| 1207 | `world/speech-spec.ts` | 保留 | 世界层视觉常量、输入/动效策略或兼容门面；无 Phaser 代码依赖。 |
| 1208 | `world/theme.ts` | 保留 | 世界层视觉常量、输入/动效策略或兼容门面；无 Phaser 代码依赖。 |
| 1209 | `world/time-mode.ts` | 保留 | 世界层视觉常量、输入/动效策略或兼容门面；无 Phaser 代码依赖。 |
| 1210 | `world/visual-spec.ts` | 保留 | 世界层视觉常量、输入/动效策略或兼容门面；无 Phaser 代码依赖。 |
