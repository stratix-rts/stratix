# task_224 执行报告（S2a · OpenClaw 通道 · 验潮）

**任务**：task_224 · S2a —— 相机视图态（总览 / 战场）成为世界层事实 + `camera.exit-overview` 命令通路。不做任何 HUD 界面（品牌位双态与读屏播报是下一单 S2b）。

**结论一句话**：合同 A–G 全部落地（6 个源码文件 + 5 个测试文件只追加 + 本报告，一个 commit）。四条验收命令里 **第 2 / 3 / 4 条全绿，第 1 条 Jest 红 1 条** —— 红的是**写范围之外**的 `src/world/__tests__/project-overview-wiring.test.ts:32–37`：它用源码文本钉着旧的调用形式 `this.projectOverviewLayer.setVisible(…)`，与合同 D.1「8 处全部换成 `setProjectOverviewVisible`、旧字面量只剩 1 处」互斥。按合同「不要绕、不要越界、不绿如实记」处理：**那个文件一字未动**，最小改法写在第六节（6 行；我用只读复刻验过建议断言 6/6 成立）。另有 **7 处自行裁决**（第三节），请父会话过目。真机没有看过（第五节）。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（OpenClaw 通道 worker） |
| 模型名 | 环境变量里**没有**任何模型标识（`printenv \| grep -i model` 为空）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796651517692_4/worktree` |
| 分支 | `autopilot/mission-224-s2a-camera-viewmode`（Stratix 已建，未 `checkout -b`） |
| 基线 HEAD（开工时） | `b7f85275`（Merge pull request #131 from stratix-rts/autopilot/m4-s3-s1-final） |
| 开工时间（UTC） | `2026-12-07T13:52:10Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测） |
| 本报告写定时间（UTC） | 2026-12-07T14:17:46Z（同上；终态复跑之后、提交之前） |
| 开发期自修 | 2 次，都在本回合内、提交之前，**都只动了我自己新写的测试，产品代码没有为过测试改过**：① 夹具漏了一个成员的类型声明（`TS2551`）；② 两条行为用例首跑红 —— 我让标记层一上来就可见却没先对账，`lastViewMode` 还是初值 `battlefield`，那次翻转被判成「没变」而不广播。按合同语义这是对的（态以标记层实际可见性为准，但「上一次广播过的态」只在有人对账时才更新），于是把用例改成从真实初态出发的 ESC 开关循环，另补一条「先经 `syncProjectOverview` 对账」的用例把这条语义钉住 |
| 施工期间的 Stratix WIP 提交 | 没有（`git log --oneline -1` 在 14:15:00Z 仍是 `b7f85275`） |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只有合同内 11 个改动文件 + 本报告 1 个新增） |
| 既有断言改动 | **1 条**（`protocol.test.ts:387` 的精确列表，合同 F 点名）。其余 4 个测试文件的 diff 删行数都是 0 |
| `packages/task-engine/**` | 一个字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…` files=9，与 S1 报告一致） |
| `src/hud/**`、`src/world/objects/**`、`src/world/camera/**`、`packages/**`、依赖与 lockfile | 一字未动 |
| `bus-adapter.ts` 约 112–190 行（`ProjectOverviewItem` / `projectOverviewItems`，另有人在改） | 一字未动（本文件 diff 只有 5 处：63、220–225、366–372、586–589、701–704 行） |

改动统计（`git diff --numstat`，本报告为未跟踪新文件，不在其中）：

```
 src/core/types.ts                                              |  29 +-（+29 −0）
 src/core/runtime.ts                                            |  14 +-（+14 −0）
 src/stratix-gateway/api/websocket/world-sync/protocol.ts       |  20 +-（+17 −3）
 src/world/bridge/bus-adapter.ts                                |  23 +-（+23 −0）
 src/world/scenes/BattlefieldScene.ts                           |  86 +-（+75 −11）
 src/world/dev/main.ts                                          |   6 +-（+6 −0）
 src/core/__tests__/camera-overview-runtime.test.ts             |  79 +-（+79 −0，52 → 131 行）
 src/world/__tests__/camera-overview.test.ts                    | 375 +-（+375 −0，82 → 457 行）
 …/world-sync/__tests__/protocol.test.ts                        |  24 +-（+23 −1）
 …/world-sync/__tests__/endpoint.test.ts                        |  15 +-（+15 −0）
 …/remote-store/__tests__/remote-store.test.ts                  |  24 +-（+24 −0）
新增：reports/weak-model/task_224_s2a.md（本报告）
```

`−11`（场景）= 8 处 `setVisible` 旧调用各 1 行 + 头注释 3 行；`−3`（协议）= `PushableWorldEvent` 单行改多行 1 行 + 两行白名单枚举注释；`−1`（协议测试）= 合同点名的那条精确列表。

---

## 二、合同 A–G 逐条「做了什么」（行号为终树行号）

### 登记处清单（A–E 逐项打勾）

| 合同 | 登记处 | 位置（终树） | ✓ |
|---|---|---|---|
| A1 | `HudCommand` 追加 `camera.exit-overview`（带 `@since task_224 / S2a` 注释） | `src/core/types.ts:1657–1663`（紧跟 1656 行的 `camera.overview`） | ✅ |
| A2 | `WorldEvent` 追加 `camera.exit-overview` 与 `camera.viewmode` | `src/core/types.ts:2190–2194`、`2195–2202`（紧跟 2189 行的 `camera.overview`） | ✅ |
| A3 | `export type CameraViewMode = 'overview' \| 'battlefield'`（带注释） | `src/core/types.ts:2141–2148`（紧接 `export type WorldEvent =` 之前） | ✅ |
| A4 | `handleCommand` 加 `case 'camera.exit-overview'` | `src/core/runtime.ts:697–702` | ✅ |
| A5 | world 事件订阅：两条显式接地 | `src/core/runtime.ts:1062–1065`（exit-overview）、`1066–1069`（viewmode） | ✅ |
| B1 | `HUD_COMMAND_TYPE_FLAGS` 加 `'camera.exit-overview': true` | `protocol.ts:432` | ✅ |
| B2 | 下行白名单四处：`PushableWorldEvent` / `PUSHABLE_WORLD_EVENT_FLAGS` / `PUSHABLE_WORLD_EVENT_TYPES` / `isPushableWorldEvent` | `protocol.ts:267–270` / `280` / `287` / `672–673` | ✅ |
| B3 | 上行白名单不动（`ForwardableWorldEvent` / `FORWARDABLE_WORLD_EVENT_*`） | 本文件 diff 不含任何 `FORWARDABLE` 行 | ✅ |
| C1 | `WorldScenePort.syncCameraExitOverview?(): void;` | `bus-adapter.ts:220–225` | ✅ |
| C2 | 事件 switch 加 `case 'camera.exit-overview'` | `bus-adapter.ts:586–589` | ✅ |
| C3 | `cameraViewMode(mode: CameraViewMode): void` 声明 + 实现（直接发，不走合并窗口） | 声明 `bus-adapter.ts:366–372`；实现 `701–704` | ✅ |
| D1 | `setProjectOverviewVisible` / `emitCameraViewMode` / `lastViewMode` / 8 处替换 / `syncProjectOverview` 末尾对账 | `BattlefieldScene.ts:751–754` / `761–766` / `375` / 见下 / `768–773` | ✅ |
| D2 | `syncCameraExitOverview(): void` | `BattlefieldScene.ts:887–902` | ✅ |
| D3 | `onEscape` 变开关 | `BattlefieldScene.ts:1822–1827` | ✅ |
| E | dev 入口事件日志两个 case | `src/world/dev/main.ts:136–141` | ✅ |

说明两处合同里的「约」：

- **C3 的声明落点**：`cameraMoved` 的声明在 `WorldEventSink` 接口里（365 行），而 `WorldBridge extends WorldEventSink` —— 所以 `cameraViewMode` 加在 `WorldEventSink.cameraMoved` 之后，对 `WorldBridge` 同样生效。全仓只有 `createWorldBridge` 构造这个接口的实现（`git grep WorldEventSink` 只有本文件），加必选成员不破别处。
- **D1 的 8 处**（只换调用形式，true / false 与位置一处未改）：`frameFirstTaskRegion` 727、`syncCameraCenter` 866、`onWheel` 1615、`applyPanDelta` 1671、`directorHost.place` 1753、`tweenCameraTo` 1774、`cameraHome` 1876、`cameraHomeNow` 1884。`grep -c "projectOverviewLayer.setVisible(" src/world/scenes/BattlefieldScene.ts` = **1**（752 行，在 `setProjectOverviewVisible` 的方法体里）。

### D 的几个实现细节（供评审对照）

- `emitCameraViewMode()`（761–766）：`mode = this.projectOverviewLayer?.visible === true ? 'overview' : 'battlefield'`；与 `this.lastViewMode` 相同直接 `return`；不同才更新并 `this.bridge.cameraViewMode(mode)`。**没翻转什么都不发。**
- `syncCameraExitOverview()`（887–902）：收尾四句与 `syncCameraOverview` 同一组同顺序（`releaseFollow` / `releaseDirector` / `view.clearOvershoot` / `rubberOffset` 归零）→ `setProjectOverviewVisible(false)` → 落点 `this.mapBuildings[0] ?? this.units.list()[0]?.position ?? 世界中心` → `tweenCameraTo({ center, zoom: CAMERA_METRICS.demoFocusZoom })` → `scheduleCameraFlush()`。方法体里没有 `highlight(`、没有 `this.buildingLayer`（高亮归 `syncDemoFocus`，后者一字未动）。
- `onEscape`（1822–1827）：归属裁决（仪式 / 输入焦点）两条分支一字未动；其后 `this.projectOverviewLayer?.visible === true` ⇒ `syncCameraExitOverview(); return;`，否则 `syncCameraOverview()`。
- `syncProjectOverview`（768–773）：`sync(items)` 之后加 `this.emitCameraViewMode();`。

### F. 测试 ✅ —— 新用例清单（17 条新用例 + 既有用例内追加断言）

| # | 文件 · 行 | 用例 | 断言要点 |
|---|---|---|---|
| 1 | core `camera-overview-runtime.test.ts:64` | `camera.exit-overview` 只转发同名事件，不改 activeInstanceId 或项目数据 | `events` 恰为 `[{ type: 'camera.exit-overview' }]`；`store.getState()` 与转发前同一引用；`activeInstanceId` / `missions` / `tasks` 逐项相等；`states` / `unhandled` 均为空 |
| 2 | core 同文件 `:108` | world 通道上的 `camera.exit-overview` 与 `camera.viewmode` 被显式接地 | 往 world 通道发两次 viewmode（overview / battlefield）+ 一次 exit-overview ⇒ `unhandled` 为空、`states` 为空、状态引用不变 |
| 3 | world `camera-overview.test.ts:110` | `camera.exit-overview` 经真实 runtime 与 bridge 到达场景 | `port.syncCameraExitOverview` 恰好 1 次、`syncCameraOverview` 0 次；`store.getState()` 同一引用；`activeInstanceId` 仍为 `wsp_alpha` |
| 4 | world `:152` | `bridge.cameraViewMode` 直接发 `camera.viewmode`，**不走合并窗口** | 注入冻住的时钟：两次 `cameraMoved` 只到达第一条（对照组，证明合并窗口在起作用）；随后两条 `cameraViewMode` 都当场到达 |
| 5 | world `:189` | 源码接线：离开总览 | `syncCameraExitOverview` 方法体含 `this.setProjectOverviewVisible(false)`、`CAMERA_METRICS.demoFocusZoom`、`this.scheduleCameraFlush()`；不含 `highlight(`、`this.buildingLayer`；四句收尾与 `syncCameraOverview` 逐句对齐 |
| 6 | world `:209` | 源码接线：落点回退链 | 方法体含 `this.mapBuildings[0]`、`this.units.list()[0]?.position`、世界中心的两段算式 |
| 7 | world `:216` | 源码接线：ESC 在两态之间切换 | `onEscape` 方法体同时含 `this.syncCameraExitOverview()` 与 `this.syncCameraOverview()`；仪式 / 输入焦点两分支排在前；回战场排在回全景之前；不含 `taskRegionFraming` |
| 8 | world `:232` | 源码接线：唯一写口 | 整个场景源码 `projectOverviewLayer.setVisible(` 恰好 1 次，且在 `setProjectOverviewVisible` 方法体里；写口必调 `emitCameraViewMode()`；`emitCameraViewMode` 含翻转判定与 `this.bridge.cameraViewMode(mode)`；`syncProjectOverview` 里对账在 `sync(items)` 之后 |
| 9 | world `:322` | **真实场景方法**：ESC 是开关 | 从真实初态（标记不可见、尚未广播）出发：第 1 次 ESC ⇒ 标记可见 + 广播 `overview`；第 2 次 ⇒ 标记隐藏 + 广播 `battlefield`，补间落点是**第一栋任务建筑**（不是第一个单位）、zoom = `demoFocusZoom`、`scheduleCameraFlush` 恰好 1 次；第 3 次 ⇒ 又是 `overview`。每翻一次只广播一次 |
| 10 | world `:364` | 真实桥接层：`camera.exit-overview` 事件 ⇒ 场景 | `emitWorldEvent({ type: 'camera.exit-overview' })` ⇒ 标记隐藏、视图态序列 `[overview, battlefield]` |
| 11 | world `:385` | 态以标记层实际可见性为准 | 标记层构造即可见但没人对账过 ⇒ 不广播；`syncProjectOverview([])` ⇒ 广播 `overview`；此后 ESC ⇒ 回战场并广播 `battlefield`；清单再同步、态没变 ⇒ 不再广播 |
| 12 | world `:409` | 真实 `tweenCameraTo` 也只走唯一写口 | 总览态下调一次**真实的** `tweenCameraTo` ⇒ `tweens.addCounter` 1 次、标记隐藏、广播 `battlefield` |
| 13 | world `:428` | 已在总览态时再点「返回全局」 | 终态仍是总览：标记可见、最后一条视图态是 `overview` |
| 14 | world `:442` | 没翻转什么都不发 | 标记本就不可见时，连做两次 `syncCameraCenter` + `syncCameraExitOverview` + `syncProjectOverview([])` ⇒ 总线上一条视图态都没有 |
| 15 | 协议 `protocol.test.ts:219` | 既有用例 `isHudCommand：只认在册的命令类型名` 内追加 1 行 | `isHudCommand({ type: 'camera.exit-overview' })` 为真 |
| 16 | 协议 `:336–349` | 既有用例 `camera.overview 可作为纯视图事件下行，载荷不含坐标` 内追加 | `camera.exit-overview`：`isPushableWorldEvent` 真、`isEventPushMessage` 真、`createEventPushMessage` 产出载荷只有 type；`camera.viewmode`（两个 mode）`isPushableWorldEvent` 假 |
| 17 | 协议 `:351` | 新 `it`：`camera.viewmode` 既不下行也不上行 | `isPushableWorldEvent` 假、`isEventPushMessage` 假、`createEventPushMessage` 为 null、`isForwardableWorldEvent` 假、`createEventForwardMessage` 为 null；`camera.exit-overview` 不上行（`isForwardableWorldEvent` 假、不在 `FORWARDABLE_WORLD_EVENT_TYPES`） |
| 18 | 协议 `:387` | **合同点名的唯一一处既有断言改动** | `PUSHABLE_WORLD_EVENT_TYPES` 精确列表改为 `['unit.position', 'camera.overview', 'camera.exit-overview']`；用例标题与其余精确列表断言一字未动 |
| 19 | 端点 `endpoint.test.ts:483` | ⑧ `camera.exit-overview` 下行到已注册客户端 | 恰好 1 条 `event.push`；`event` 精确等于 `{ type: 'camera.exit-overview' }`；`Object.keys(event)` 恰为 `['type']` |
| 20 | 远程 store `remote-store.test.ts:364` | ⑧ 下行进本地总线且不回传；`camera.viewmode` 不上行 | `seen` 恰为该事件；`store.emitWorldEvent({ type: 'camera.exit-overview' })` 返回 false 且 0 条 `event.forward`；`store.emitWorldEvent({ type: 'camera.viewmode', mode: 'battlefield' })` 返回 false 且仍 0 条 `event.forward` |

计数口径：新 `test` / `it` 共 17 条（core 2 + world 12 + 协议 1 + 端点 1 + 远程 store 1）；另在 2 条既有用例里追加了断言（#15、#16），改了 1 条既有断言（#18）。合同 F 点名的每一条都在表里：core 两条（#1 #2）、协议四点（#15 #16 #17 #18）、端点 ⑧（#19）、远程 store（#20）、world 三组（#3 #4 与 #5 #7 #8）。

「真实场景方法」那 6 条（#9–#14）的跑法：`jest.mock('phaser', …)` 照 `keyboard-priority.test.ts` 的口径起一个真实 `new BattlefieldScene()`，桥接层用**真实的** `createWorldBridge(scene)`（port 就是场景自己），只把镜头相关成员（`view` / `tweenCameraTo` / `scheduleCameraFlush` / `releaseFollow` / `releaseDirector` / `viewport` / `tweens`）与项目标记层打成桩；`onEscape` / `syncCameraExitOverview` / `syncCameraOverview` / `syncProjectOverview` / `setProjectOverviewVisible` / `emitCameraViewMode` 跑的都是场景里的真实实现。

### G. 报告 ✅

本文件。时间全部取自真实 `date -u`，没有编造。

---

## 三、自行裁决 / 与合同字面不一致（请父会话逐条过目）

| # | 事项 | 合同怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| 1 | **写口方法体的空值守卫写法** | D.1 的方法描述写 `this.projectOverviewLayer?.setVisible(visible)`；同一条又要求 `grep -c "projectOverviewLayer.setVisible("` **必须等于 1** | `if (this.projectOverviewLayer) this.projectOverviewLayer.setVisible(visible);`（752 行） | 两句在字符层面互斥：写成 `?.` 之后旧字面量出现 **0** 次（我第一版就是这么写的，grep 得 0，自查时发现）。带 `if` 守卫的写法正是原来 8 处的调用形式，语义与 `?.` 完全等价（层未装配时不动），又满足「恰好 1 次且在写口里」 | 改 1 行（但会让合同自己的验收口径变红） |
| 2 | **`bus-adapter.ts` 多动 1 行：类型 import** | 「只动下面三处，其余一律不碰」 | 63 行加 `type CameraViewMode,` | 合同给的签名 `cameraViewMode(mode: CameraViewMode): void` 本身就需要这个类型；另一条路是在桥接层内联写 `'overview' \| 'battlefield'`，那是契约名的第二处独立定义（架构铁律 LAW-5 明令禁止）。纯类型 import，编译期擦除 | 删 1 行（同时签名失去类型来源） |
| 3 | **`BattlefieldScene.ts` 头注释 3 处**（纯注释，14–15、42–43、45–46 行） | 未要求 | 「输入」清单补一条 `camera.exit-overview`；「输出」清单补 `camera.viewmode`；ESC 的描述从「回全景」改成「两态切换」 | 头注释是这个文件的输入 / 输出清单，D.3 把 ESC 的语义改了，不更新就是留一句错话。不影响任何测试（没有用例读头注释） | 还原 3 处注释 |
| 4 | **`protocol.ts` 里 3 行白名单枚举注释**（258–261、314–316 行） | B 只列了代码位置 | 把「下行白名单 = `unit.position` / `camera.overview`」的枚举补上 `camera.exit-overview`，并注明 `camera.viewmode` 不进 | 与 #3 同理：不改就是在白名单旁边留一份不完整的清单 | 还原 3 行注释 |
| 5 | **测试比合同清单多** | F 列了 core 2 条、world 3 组、协议 4 点、端点 1 条、远程 store 1 条 | 在此之外多了：world 侧 7 条（源码接线 1 条 #6 + 真实场景方法 6 条 #9–#14），协议 1 条新 `it`（#17）；#4 加了「冻住时钟的 `cameraMoved` 对照组」 | 合同的 world 测试以源码文本为主。文本只能证明「写了这一行」，证明不了「按下去真的翻转、没翻转真的不发、落点真的是第一栋建筑」—— 行为用例把这三件钉成事实。#4 的对照组是为了证明「直接发」不是因为合并窗口没起作用 | 各自删一个 `test` |
| 6 | **测试文件的新 import 一律另起一行追加，既有 import 行不动** | 「只追加」 | 三个测试文件各新增 import 行，原 import 行一字未改（所以这三个文件的 diff 是 `+N −0`） | 「只追加」按字面执行；也避免 `git blame` 上出现一行半新半旧的 import | 合并进既有 import 行 |
| 7 | **`syncProjectOverview` 里那句注释刻意不含 4 个词** | 未要求 | 注释里没有小写 `camera`、`tween`、`this.view`、`overviewPose` | 写范围外的 `project-overview-wiring.test.ts:43` 用正则 `/this\.view\|camera\|tween\|overviewPose/` 断言这个方法体「不读或写相机」；`emitCameraViewMode` 里的 `Camera` 是大写，不命中。写这条是提醒后来人：在这个方法体里加一句带小写 `camera` 的注释就会把那条用例弄红 | — |

另有两点**不算偏差、如实说明**：

- **`camera.viewmode` 的第一次广播在什么时点**：`lastViewMode` 初值是 `battlefield`（合同规定），而项目标记层的 `shown` 初值是 `true`（`src/world/objects/project-overview-layer.ts:40`，本单不改）。所以场景刚建好时「上次广播过的态」与「标记层实际可见性」并不相等，要等第一次对账（`syncProjectOverview`，或任何一次 `setProjectOverviewVisible`）才对齐。桥接层 `applyState` 里 `syncTasks` 排在 `syncProjectOverview` 之前（`bus-adapter.ts` 的 `applyState`），所以同一次状态广播内先可能被一次性取景闸门隐藏、再对账，两种顺序的终态都一致。#11 把这条语义钉住了。它对 S2b 的含义见第五节第 2 点。
- **已在总览态时再点「返回全局」会连发两条**：`cameraHome` 的既有顺序是先 `tweenCameraTo`（它第一手就隐藏标记 ⇒ 广播 `battlefield`）、再 `setProjectOverviewVisible(true)`（⇒ 广播 `overview`）。两条在同一个调用栈里背靠背发出，终态正确。我用一条**临时用例**看过真实 `tweenCameraTo` 路径下的总线序列，是 `["viewmode:battlefield","viewmode:overview"]`、`layer.visible = true`；临时用例看完即删（文件 `cmp` 逐字节复原），**没有保留**，所以报告里这条是「观察到、未用测试钉住」。它来自既有的调用顺序（D.1 规定「不改所在位置」），不是本单引入。

---

## 四、验证命令的真实输出摘要

按合同顺序**真实执行**，每条单独取退出码（重定向到日志文件后再 `echo $?`，不经管道吞掉）。

### 改动前的基线（13:57:08Z – 13:57:18Z，动代码之前）

```
npx jest <合同第 1 条同一串> --runInBand
退出码 0 · Test Suites: 16 passed, 16 total · Tests: 160 passed, 160 total · Time: 9.577 s
```

### 1) 受影响 + 架构铁律 Jest —— **红 1 条**（终态：14:14:15Z – 14:14:25Z）

```
npx jest src/core/__tests__/camera-overview-runtime.test.ts src/world/__tests__/camera-overview.test.ts src/world/__tests__/project-overview-wiring.test.ts src/world/scenes src/stratix-gateway/api/websocket/world-sync src/app/services/remote-store src/architecture --runInBand
退出码 1
FAIL src/world/__tests__/project-overview-wiring.test.ts
Test Suites: 1 failed, 15 passed, 16 total
Tests:       1 failed, 176 passed, 177 total
Snapshots:   0 total
Time:        9.082 s
```

- 基线 160 → 177，**+17 即本单 17 条新用例**；红的 1 条不在其中，是既有用例。
- 失败明细（单跑该文件的输出）：

  ```
  ● 顶栏与 ESC 的公共全景路径显示标记；细节镜头路径隐藏

    expect(received).toContain(expected) // indexOf

    Expected substring: "this.projectOverviewLayer.setVisible(true)"
    Received string:    "private cameraHome(durationMs: number): void {
        this.tweenCameraTo(overviewPose(this.viewport(), DEFAULT_WORLD_BOUNDS), durationMs);
        this.setProjectOverviewVisible(true);
      }"
  ```

  该文件另外 3 条用例现状全绿（`Tests: 1 failed, 3 passed, 4 total`）。**卡点原因、证据与最小改法见第六节。**
- 分套：`camera-overview`（world）14（既有 2 + 新 12）· `camera-overview-runtime`（core）3（既有 1 + 新 2）· `project-overview-wiring` 4（1 红）· 协议 71（既有 70 + 新 1）· 端点 23（既有 22 + 新 1）· 远程 store 12（既有 11 + 新 1）· 架构铁律三套照常全绿（`architecture-laws` / `task-engine-boundary` / `lint-waivers`）—— core 的新导出 `CameraViewMode` 没有与既有定义重名、分层依赖没有新增违规。
- 过程记录：14:04:43Z – 14:04:54Z 的第一遍是 `2 failed suites / 3 failed`（本文件 2 条行为用例首跑红，见第一节「开发期自修 ②」+ wiring 1 条）；14:07:21Z – 14:07:28Z 的第二遍是 `1 failed / 174 passed / 175`；随后又补了 2 条行为用例，才有上面的终态数字。

### 2) 三段 typecheck（14:14:25Z – 14:14:54Z）

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
typecheck 退出码 0 · typecheck:app 退出码 0 · typecheck:tests 退出码 0
```

三份日志里 `error TS` 计数 `0 / 0 / 0`。每段内部先跑 `build:task-engine`，fingerprint 三次相同：

```
fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9
```

（与 S1 报告一致 ⇒ `packages/task-engine/**` 源码确实没动；`dist/` 不进 `git status`。）

> 过程说明：第 1 条 Jest 与几次加跑在工具的默认让出时限处先返回了仍在运行的句柄，我**没有结束回合**，在回合内用 `process poll` 等到退出码、进程退出之后才继续下一条。

### 3) ESLint（只列 6 个源码文件；14:14:54Z – 14:15:00Z）

```
npx eslint --max-warnings 0 src/core/types.ts src/core/runtime.ts src/stratix-gateway/api/websocket/world-sync/protocol.ts src/world/bridge/bus-adapter.ts src/world/scenes/BattlefieldScene.ts src/world/dev/main.ts
退出码 0，输出 0 行
```

### 4) 空白 / 冲突检查（14:15:00Z）

```
git diff --check  → 退出码 0（无输出）
```

终态这四条跑的期间树没有变：11 个 `.ts` 文件的 sha256 在跑前跑后逐个一致；HEAD 仍是 `b7f85275`。

### 写范围核对

```
git status --short
 M src/app/services/remote-store/__tests__/remote-store.test.ts
 M src/core/__tests__/camera-overview-runtime.test.ts
 M src/core/runtime.ts
 M src/core/types.ts
 M src/stratix-gateway/api/websocket/world-sync/__tests__/endpoint.test.ts
 M src/stratix-gateway/api/websocket/world-sync/__tests__/protocol.test.ts
 M src/stratix-gateway/api/websocket/world-sync/protocol.ts
 M src/world/__tests__/camera-overview.test.ts
 M src/world/bridge/bus-adapter.ts
 M src/world/dev/main.ts
 M src/world/scenes/BattlefieldScene.ts
（+ 本报告 reports/weak-model/task_224_s2a.md）
```

⇒ 越界文件数 **0**。未 push / 未开 PR / 未 merge / rebase / amend；未改依赖或 lockfile；未写主检出与 `.long-run-agent`；`node_modules` 符号链接未动；未改 `packages/task-engine/**`；未改 `src/hud/**`、`src/world/objects/**`、`src/world/camera/**`；`reports/weak-model/task_224.md`（S1 报告）未动；**未跑全量 Jest**（父会话负责）。

### 合同清单之外（不计入门禁，供参考）

- **加跑受影响面**（14:09:15Z – 14:09:40Z；`src/world` 全目录 + `src/core` 全目录 + 远程 store + 4 个用到场景 / 桥接层的 app 用例 + `main-screen.test.ts`；不是全量）：

  ```
  npx jest src/world src/core src/app/services/remote-store src/app/__tests__/hello-loop.test.ts src/app/__tests__/project-overview-click.test.ts src/app/__tests__/remote-scene-state-replay.test.ts src/app/__tests__/rts-focus-search.test.ts src/hud/__tests__/main-screen.test.ts --runInBand
  退出码 1 · Test Suites: 1 failed, 1 skipped, 130 passed, 131 of 132 total
  Tests: 1 failed, 6 skipped, 2173 passed, 2180 total · Time: 24.029 s
  ```

  唯一红的还是 `project-overview-wiring.test.ts` 那一条。也就是说，会把场景 `new` 出来跑真实 `onEscape` / `onWheel` / 拖拽的几套既有用例（`keyboard-priority`、`interaction-matrix`、`instance-ceremony`、`battlefield-initial-camera`、`battlefield-scene-reset`、`replay-playback-control`、`personality-wiring`、`bus-adapter`）全部照常全绿 —— ESC 的开关分支没有改变「标记层未装配 / 不可见」时的既有行为。这次加跑在补最后 2 条行为用例**之前**，所以它的数字不含那 2 条。

- **变异检查**（14:10:12Z – 14:10:25Z；每处改完立即还原，`cmp` 逐字节一致，两份源码的 sha256 复原、`git diff --numstat` 与变异前逐行一致）：

  | 变异 | 命令 | 结果 |
  |---|---|---|
  | m1：删掉 `emitCameraViewMode` 里的 `if (mode === this.lastViewMode) return;` | `npx jest src/world/__tests__/camera-overview.test.ts --runInBand` | 退出码 1，`Tests: 3 failed, 9 passed` —— 红的是 #8、#11、#14 |
  | m2：删掉 `syncProjectOverview` 末尾的 `this.emitCameraViewMode();` | 同上 | 退出码 1，`Tests: 2 failed, 10 passed` —— 红的是 #8、#11 |
  | m3：从 `HUD_COMMAND_TYPE_FLAGS` 删掉 `'camera.exit-overview': true,` | `npx tsc --noEmit` | 退出码 2，`error TS` 恰 1 条：`protocol.ts(423,7): error TS2741: Property '"camera.exit-overview"' is missing in type … but required in type 'Readonly<Record<…>>'` |

  m1 / m2 时该文件还是 12 条用例（m1 / m2 在补最后 2 条之前）。m3 证实了合同的说法：这张穷举表漏键会在 typecheck 直接报错。

- **wiring 建议改法的只读验证**（第六节）：旧断言 0/6 成立、建议断言 6/6 成立。

---

## 五、未验证项（如实列出）

1. **真机没有看过。** 本单全部证据是单测与静态检查。「总览态点品牌位 / 按 ESC 真的回到战场、HUD 真的收到 `camera.viewmode`」这句话，我只有 node 下的证据。品牌位本身（`src/hud/screens/main-screen-controls.ts:238`）现在仍然只派 `camera.overview` —— 那是 S2b 的活，本单按合同没碰 HUD。也就是说**在 S2b 落地之前，界面上没有任何入口会发出 `camera.exit-overview`**；本单在真机上唯一可感知的行为变化是「总览态下按 ESC 回战场，而不是回全景」。
2. **开机的真实稳态没有验证。** `camera.viewmode` 如实反映「项目标记层此刻可不可见」。标记层 `shown` 初值为 `true`，而场景既有的两处行为会动它：进副本仪式的收尾 `cameraHome`（显示）与一次性取景闸门 `frameFirstTaskRegion`（隐藏）—— 两者本单都只换了调用形式。开机或进副本之后，用户看到的到底是总览态还是战场态、第一条 `camera.viewmode` 是什么，取决于这两处既有的时序，我没有在真实应用里看过。S2b 做品牌位双态时请以真机为准，不要假设首屏一定是 `battlefield`。
3. **总览态下重复「返回全局」会连发两条视图态**（第三节末「如实说明」第二条）。同一调用栈内先 `battlefield` 后 `overview`，终态正确；S2b 的订阅者如果在两条之间做动画或读屏播报，可能会看到一次一闪而过的「已返回战场」。这是既有调用顺序的结果，要不要把 `cameraHome` 的两句对调属于后续决定，本单没做。
4. **远程模式只过了内存替身。** 端点 ⑧ 与远程 store ⑧ 用的都是内存 WebSocket 替身（不起真端口、不连真 service）。`camera.exit-overview` 经真实 service → 客户端下行这条链路没有跑过。另：`isPushableWorldEvent` 对 `camera.exit-overview` 只验类型名（载荷只有 type，与 `camera.overview` 同一待遇）。
5. **越界的陈旧注释 3 处，未改。** 这三处注释把下行白名单枚举成「`unit.position` / `camera.overview`」，现在少一条：`src/app/services/remote-store/remote-store.ts:32`、`:373`；`src/stratix-gateway/api/websocket/world-sync/endpoint.ts:228`。两个文件都在写范围外，纯注释、不影响行为；最小改法是把枚举补上 `camera.exit-overview`。
6. **统一语言术语表未补。** `/home/hotjp/Work/stratix-docs/docs/UBIQUITOUS-LANGUAGE.md` 在另一个仓库，本单无权改。本单新增了术语「视图态 / `CameraViewMode`」与两个通道词（`camera.exit-overview`、`camera.viewmode`），按该表「新增先改表」的规则应当补词条 —— 请父会话或 owner 处理。
7. 全量 Jest 没跑（合同规定父会话负责）。

---

## 六、卡点：第 1 条 Jest 红的那一条，原因与最小改法

**红的用例**：`src/world/__tests__/project-overview-wiring.test.ts` 的 `顶栏与 ESC 的公共全景路径显示标记；细节镜头路径隐藏`（31–38 行）。

**为什么红 —— 合同内部有两处要求互斥，不是实现漏了**：

- 合同 **D.1** 要求把场景里**全部** 8 处 `this.projectOverviewLayer.setVisible(…)` 改成 `this.setProjectOverviewVisible(…)`，并规定 `grep -c "projectOverviewLayer.setVisible("` **必须等于 1**；F 的 world 测试也要求「整个场景源码里恰好出现 1 次」。
- 那条既有用例的 32–37 行用**源码文本**断言 6 个方法体各自**含有**旧调用形式：

  | 行 | 方法 | 既有断言要求的子串 |
  |---|---|---|
  | 32 | `private cameraHome(durationMs: number): void {` | `this.projectOverviewLayer.setVisible(true)` |
  | 33 | `private cameraHomeNow(): void {` | `this.projectOverviewLayer.setVisible(true)` |
  | 34 | `private tweenCameraTo(` | `this.projectOverviewLayer.setVisible(false)` |
  | 35 | `syncCameraCenter(x: number, y: number): void {` | `this.projectOverviewLayer.setVisible(false)` |
  | 36 | `private applyPanDelta(dx: number, dy: number): void {` | `this.projectOverviewLayer.setVisible(false)` |
  | 37 | `private frameFirstTaskRegion(` | `this.projectOverviewLayer.setVisible(false)` |

  这 6 个方法全在 D.1 的 8 处之内。D.1 做到 ⇒ 这 6 条必然不成立（字面量只剩写口里那 1 处）。

**我为什么没有改它**：写范围规定「唯一允许改的既有断言是 F 里点名的那一条精确列表」，`project-overview-wiring.test.ts` 不在可改的文件清单里；合同又写明「发现必须改别的文件，停下来在报告里写明原因与最小改法，不要越界」「任何一条不绿：不要绕、不要删用例、不要放宽断言」。我也考虑过在 6 个方法里留一句含旧字面量的注释去凑断言 —— 那是绕，会让一条说谎的测试变绿，没做。

**最小改法（越界，请父会话裁决后改；共 6 行，每行只换方法名）**：

```diff
 test('顶栏与 ESC 的公共全景路径显示标记；细节镜头路径隐藏', () => {
-  expect(method('private cameraHome(durationMs: number): void {')).toContain('this.projectOverviewLayer.setVisible(true)');
-  expect(method('private cameraHomeNow(): void {')).toContain('this.projectOverviewLayer.setVisible(true)');
-  expect(method('private tweenCameraTo(')).toContain('this.projectOverviewLayer.setVisible(false)');
-  expect(method('syncCameraCenter(x: number, y: number): void {')).toContain('this.projectOverviewLayer.setVisible(false)');
-  expect(method('private applyPanDelta(dx: number, dy: number): void {')).toContain('this.projectOverviewLayer.setVisible(false)');
-  expect(method('private frameFirstTaskRegion(')).toContain('this.projectOverviewLayer.setVisible(false)');
+  expect(method('private cameraHome(durationMs: number): void {')).toContain('this.setProjectOverviewVisible(true)');
+  expect(method('private cameraHomeNow(): void {')).toContain('this.setProjectOverviewVisible(true)');
+  expect(method('private tweenCameraTo(')).toContain('this.setProjectOverviewVisible(false)');
+  expect(method('syncCameraCenter(x: number, y: number): void {')).toContain('this.setProjectOverviewVisible(false)');
+  expect(method('private applyPanDelta(dx: number, dy: number): void {')).toContain('this.setProjectOverviewVisible(false)');
+  expect(method('private frameFirstTaskRegion(')).toContain('this.setProjectOverviewVisible(false)');
 });
```

这条用例的意图（「公共全景路径显示标记；细节镜头路径隐藏」）一点没变，只是跟随调用形式。

**改法的证据**：

- 我没有改那个文件来跑。取而代之：把该文件的 `method()` 函数**逐字复制**到一个只读脚本里（放在 `/tmp`，不在 worktree 内），对着 worktree 当前的 `BattlefieldScene.ts` 把这 6 条逐一求值。结果：**旧断言成立 0/6，建议断言成立 6/6**。
- 该文件另外 3 条用例在真实 Jest 里现状全绿（见第四节）。
- 推论（不是实跑）：这条用例的函数体只有这 6 条 `expect(...).toContain(...)`，6 条都成立则整条绿 ⇒ 改后该套件 4/4，第 1 条命令预期 16 套全绿、`Tests: 177 passed`。**「改后全绿」这句话我没有实跑过**，因为不能动那个文件。

---

## 终态复跑（合同四条在代码定稿的树上按顺序又跑了一遍；真实 `date -u`）

| 命令 | 结果 |
|---|---|
| 1) 受影响 + 架构铁律 Jest | **退出码 1** · `Test Suites: 1 failed, 15 passed, 16 total` · `Tests: 1 failed, 176 passed, 177 total` · `Snapshots: 0 total` · `Time: 9.082 s`（14:14:15Z – 14:14:25Z）—— 红的即第六节那一条 |
| 2) `typecheck` / `typecheck:app` / `typecheck:tests` | 退出码 0 / 0 / 0（14:14:25Z – 14:14:54Z）；`error TS` 计数 0 / 0 / 0；fingerprint 三次都是 `96c09f5c…` files=9 |
| 3) `npx eslint --max-warnings 0 <6 个源码文件>` | 退出码 0，输出 0 行（14:14:54Z – 14:15:00Z） |
| 4) `git diff --check` | 退出码 0，无输出（14:15:00Z） |

第四节记的就是这一遍的输出。自这一遍以来只新增了本报告这一份 markdown，11 个 `.ts` 文件没有再改（提交前用 sha256 逐个复核）。本报告是未跟踪文件，第 4 条不覆盖它：另查过行尾空白 `grep -cE '[[:space:]]+$'` = 0 行，并在暂存后用 `git diff --cached --check` 把 11 个 `.ts` + 本报告一起查过。

**交付状态如实说**：合同四条里三条全绿、第 1 条红 1 条，红的在写范围外。按合同口径这一单**不算「全绿交付」**，卡点与一行换法都已给出；其余合同项（A–G）全部落地并有测试钉住。

（报告写在提交之前，写不进自己的 commit hash；提交清单以 `git log --oneline -2` 与 `git status --short` 为准。）
