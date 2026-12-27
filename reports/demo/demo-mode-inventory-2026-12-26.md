# 演示模式现状盘点与 M1 范围定义（2026-12-26）

> 任务：`task_1798272638439_88`（R2 返修·零代码）· worker：试墨（mcode 通道）
> 性质：**零代码盘点** —— 只写 `reports/**`；主仓与 world 仓源码全程只读，未碰、未回滚、未提交他人在途脏文件。
> 上轮 `task_1798268852485_80` 被执行器看门狗误杀（model_request_timeout），按 **infra** 记，不计模型失败。

## 0. 现场确认（开工时原样输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798272638439_88/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798272638439_88
$ git merge-base origin/master HEAD
43b0e85c230ad7d25eb97a1bc5c71bb1212ab2fc
```

## 1. 口径与事实源

**引用前缀**（避免两个仓的同路径混淆）：

- `w:` = world 仓 `/home/hotjp/Work/stratix-world`（演示模式实现代码全在这里；HEAD `b9a9678`，共享检出内有并行脏文件，本单只读）
- `m:` = 主仓本 worktree（`.md` 文档与验收证据在这里）

**三份事实源，各管一段**：

| 事实源 | 位置 | 管的段 |
|---|---|---|
| 草案（产品意图） | `m:docs/DEMO-MODE.md`（不在 world 仓，仅主仓有） | 七个冲击点、M0 范围、明确不做 |
| 旧视觉规格 | `m:docs/DEMO-PLAN.md` v3.3（不在 world 仓） | 度量常量与视觉语言（`REPLAY_METRICS` 等的唯一规格原文） |
| 实现现状 | `w:src/**` | 代码现实 |

> ⚠️ **「M1」一词有两套口径**。world 仓源码里的「M1①/M1②/M1④」（w:src/world/objects/dependency-flow.ts:2、w:src/hud/components/demo-mode/demo-replay-controller.ts:5）是 **v3.3 任务链口径**（task_210_xx），与草案口径的 M0/M1 **不是一回事**。本报告「M1」一律指**草案口径**（DEMO-MODE.md §3 之后的下一刀）。

## 2. 现状清单

### 2.0 总表：七冲击点 × 现状

| # | 冲击点 | 现状判定 | 一句话 |
|---|---|---|---|
| 1 | 基地即状态图 | **已按设计退役** | 逐任务建筑三态被 owner 评审砍掉并用守卫测试钉死；现只剩区域点亮 + 单位浮标 |
| 2 | 演示模式·剧本回放 | **已实现** | 四段剧本 + 真信封 + 真镜头 + 只读守门齐备；缺可拖时间轴（草案没要求） |
| 3 | 战报卡与分享图 | **部分实现** | 卡片、像素渲染、PNG 导出全真；**PR 字段在仓里根本不存在** |
| 4 | 联调接力赛 | **部分实现** | 光路四态 + 断红真；没有接力棒，「下游灰化」只灰了线 |
| 5 | 镜头语言 | **部分实现** | 镜头推进 + 高亮 + 平滑补间真；「Atlas 双击」入口已下线，多项目非多战场 |
| 6 | 角色个性 | **已实现** | 口头禅 + 敬礼/转圈/挠头三手势全链路通；无「跳跃」手势 |
| 7 | 战果墙 | **已实现** | 五枚像素勋章（代码画 SVG）；PR 数勋章按诚实口径写「未记录」 |

### 2.1 冲击点 1 · 基地即状态图 —— **已按设计退役（不是没做，是被砍了）**

草案 §2 冲击点 1 承诺「地块=任务：待建/施工中/亮灯/冒烟」。代码现实是**反过来**的：

- w:src/world/objects/building-layer.ts:4 —— 「依据 OWNER-REVIEW-2026-12-14.md §二十三：设施只按包配方、昼夜色板与稳定种子合成；任务相位、认领、完成、失败、取消均不进入建筑渲染」
- w:src/world/objects/building-layer.ts:6 —— 「任务锚点只用于单位落位与既有选择高亮，**不产生逐任务建筑或特效**」
- w:src/world/objects/task-building.ts:13 —— 「任务相位只用于区域点亮与工位依赖判定，**不进入设施外观**」
- w:src/world/objects/task-building.ts:23 —— 「供单位站位与选择高亮使用；**status 不再生成建筑三态**」
- w:src/world/objects/task-building.ts:111 —— `MapBuilding` 只剩工位锚点（id/regionId/x/y/kind/facilityType/dependsOn/stationLit），**无 phase 字段**
- w:src/world/objects/task-building.ts:126 —— `MapFacility`「同区域同设施类型只出现一次，**不含任何任务相位**」
- w:src/world/objects/building-layer.ts:278 —— `syncBuildings(` 只遍历 `result.facilities`（静态设施去重），不逐任务建楼
- w:src/world/appearance/__tests__/phase-animation.test.ts:64 —— 守卫测试「相位规格**不再**携带建筑三态、建筑记号或冒烟字段」
- w:src/app/__tests__/task-214-closed-loop.test.ts:110 —— 守卫断言建筑项**不得**带 phase / windowLight / stationLit
- w:src/world/pixel-constitution.ts:173 —— `WORLD_WINDOW_LIGHT_SPEC` 仍在，但全仓**只有测试消费**（w:src/world/__tests__/pixel-constitution.test.ts:104）⇒ 残留规格，无活的「亮灯」
- w:src/world/objects/building-layer.ts:230 —— 唯一的亮灯是 `lightRegion()`：区域底板 alpha 补间 + 浮字，**区域级，非逐建筑**
- w:src/world/appearance/building-composer.ts:327 —— `smokePhaseForId` 只剩注释残影；w:src/world/objects/dependency-flow.ts:309 同款 ⇒ **无冒烟/粒子系统**

**残留的「状态→外观」面只有三处**（都不是建筑）：

- w:src/world/objects/task-building.ts:105 —— `taskStationLit()`：工位点亮 = 所有显式上游都存在且 completed
- w:src/world/objects/task-fx.ts:165 —— `TaskMarkerKind = 'working' | 'done' | 'failed' | 'awaiting'`：单位**头顶浮标**
- w:src/world/objects/task-fx.ts:162 —— `TaskFxPhase = 'started' | 'completed' | 'failed' | 'awaiting_approval'`

**缺口**：草案这一条是**逆向**的 —— 现在建筑是「区域 × 设施类型」的静态物，任务状态改由单位浮标 + 一次区域点亮表达。复活三态 = 翻一次 owner 评审 + 改守卫测试，**不是填坑，是推倒一条已冻结的架构决策**。

### 2.2 冲击点 2 · 剧本回放 —— **已实现**

- w:src/hud/components/demo-mode/demo-task-replay.ts:79 —— `DemoReplayStage = 'accepted' | 'construction' | 'verification' | 'terminal'`
- w:src/hud/components/demo-mode/demo-task-replay.ts:86 —— 阶段文案：接单 / 施工 / 验证 / 完工 / 失败（与草案 §3 四段一致）
- w:src/hud/components/demo-mode/demo-task-replay.ts:94 —— `MAX_DEMO_PROCESS_STEPS = 24`：单任务过程拍硬顶，均匀抽样且保留首末
- w:src/hud/components/demo-mode/demo-task-replay.ts:95 —— `DEMO_REPLAY_STEP_MS = 1400`：每拍停留
- w:src/hud/components/demo-mode/demo-replay-controller.ts:29 —— `DEMO_REPLAY_SPEEDS = [0.5, 1, 2, 4]`（草案 §3「播放/暂停/速度」齐）
- w:src/hud/components/demo-mode/demo-replay-controller.ts:3 —— 「只发 replay.beat 表现事件；**从不发 task.***，因此不会重新执行或改写任务」
- w:src/app/demo/demo-task-port.ts:78 —— 数据源是真 HTTP：`GET /api/tasks/<id>/result`；w:src/app/demo/demo-task-port.ts:63 —— 全程只发 GET
- w:src/app/demo/demo-task-port.ts:12 —— 会话分页有界：`SESSION_PAGE_LIMIT=200`、`MAX_SESSION_PAGES=5`
- w:src/hud/components/demo-mode/demo-scenario.ts:46 —— 候选档位序 completed > failed > cancelled（同档取最近终态）
- w:src/hud/components/demo-mode/demo-scenario.ts:141 —— 无数据时的诚实空态文案「接单 → 施工 → 验证 → 完工 / 失败」
- w:src/world/scenes/BattlefieldScene.ts:1451 —— 回放拍里高亮真实任务建筑
- w:src/world/scenes/BattlefieldScene.ts:1464 —— `this.focusReplay(position)`：镜头跟到这一拍的角色身上
- w:src/world/scenes/BattlefieldScene.ts:1477 —— 气泡半频（`REPLAY_METRICS.bubbleEveryN`）
- w:src/hud/theme/demo-readonly.ts:10 —— 演示态**只读守门**：33 条业务写命令黑名单
- w:src/hud/bridge/bus-adapter.ts:91 —— 守门挂在唯一命令入口：`demoMode.enabled && isDemoWriteCommand(command)` ⇒ 拦截并回执

**缺口**：草案 §3 的「时间线」在实现里是**步进**（阶段名 + `N/M` 计数 + 上一条/下一条），**不是可拖动的 scrubber**。但草案 §3 交互清单也没要求 scrubber ⇒ 不算欠账。

### 2.3 冲击点 3 · 战报卡与分享图 —— **部分实现（PR 字段无数据源）**

- w:src/hud/components/demo-mode/battle-report.ts:20 —— 卡面 960×540；w:src/hud/components/demo-mode/battle-report.ts:185 —— `drawBattleReport()` 用浏览器原生 Canvas 画像素格 + 角标
- w:src/hud/components/demo-mode/battle-report.ts:116 —— `battleReportChangesText()` 渲染「N 文件 · +a / -b · 未跟踪 M」（草案要的 +a/-b ✅）
- w:src/hud/components/demo-mode/battle-report.ts:273 —— `battleReportPngBlob()` → `canvas.toBlob(...,'image/png')`，**真实导出**
- w:src/hud/components/demo-mode/demo-playback.ts:368 —— 「导出 PNG」按钮在卡上；w:src/hud/components/demo-mode/demo-playback.ts:426 —— 点了真调 `battleReportPngBlob`；w:src/hud/components/demo-mode/demo-playback.ts:427 —— `URL.createObjectURL` + 下载
- w:src/hud/components/demo-mode/battle-report.ts:249 —— PR 行渲染的是 `model.branch ?? '结果信封未提供 PR / 分支'` ⇒ **印的是分支名，不是 PR**
- w:packages/task-engine/src/result.ts:124 —— `TaskResultEnvelope` 全字段：status / changes / verification / artifacts / dependsOn / segments —— **没有 PR URL 字段**
- w:src/hud/components/demo-mode/demo-task-replay.ts:22 —— 模型里唯一的 workspace 字段是 path/branch/baseCommit/headCommit/wipCommit

**缺口**：不是「忘了接线」，是**信封里根本没有 PR 这个字段** ⇒ 不改契约就不可实现。

### 2.4 冲击点 4 · 联调接力赛 —— **部分实现（光路真，接力棒无）**

- w:src/world/objects/dependency-flow.ts:2 —— 「**依赖接力光路的纯投影**（task_210_02 / M1②）—— core 真实的任务依赖声明」
- w:src/world/objects/dependency-flow.ts:43 —— `DependencyFlowState = 'flowing' | 'broken' | 'blocked' | 'missing'`
- w:src/world/objects/dependency-flow-layer.ts:3 —— 四态口径：成功接通=青绿流光 / 失败断红=绯红断线（中间断口 + ✕）/ 未完成=灰色虚线 / 缺失=琥珀紫虚线环 + 感叹号
- w:src/world/objects/dependency-flow-layer.ts:233 —— `drawFlowing()`：底色线 + **静态方向箭头** + 3 颗流动脉冲
- w:src/world/objects/dependency-flow-layer.ts:263 —— `drawBroken()`：断红
- w:src/world/objects/dependency-flow-layer.ts:285 —— `drawBlocked()`：灰虚线 + 灰箭头
- w:src/world/objects/dependency-flow-layer.ts:301 —— `drawMissing()`：只在一端画审计环，**不猜方向**
- w:src/world/scenes/BattlefieldScene.ts:666 —— `new DependencyFlowLayer(this)`；w:src/world/scenes/BattlefieldScene.ts:834 —— 与建筑层同一批状态广播驱动
- w:src/world/objects/dependency-flow-layer.ts:16 —— 性能硬约束：「**全层至多一个共享流光时钟**」，有 flowing 边才跑；静态边零每帧开销

**缺口**：交付的是**依赖流向图**，不是**赛跑** —— 没有接力棒、没有跑者、没有赛道与终点线。更具体的落差：**「下游灰化」现在只灰了那条线**（drawBlocked 灰的是线），下游建筑与单位不会跟着降饱和。

### 2.5 冲击点 5 · 镜头语言 —— **部分实现（入口已漂移，多战场未做）**

- w:src/world/scenes/BattlefieldScene.ts:1567 —— `syncDemoFocus()`：找到项目任务建筑 ⇒ 高亮
- w:src/world/scenes/BattlefieldScene.ts:1577 —— `tweenCameraTo({ center, zoom: CAMERA_METRICS.demoFocusZoom })`
- w:src/core/theme/visual-spec.ts:760 —— `demoFocusZoom: 1.35`（唯一事实源）
- w:src/core/theme/visual-spec.ts:332 —— 镜头补间口径：`Cubic.easeInOut` / 600ms
- w:src/app/services/world-focus-navigation.ts:144 —— 焦点事件出口 `type: 'demo.focus'`
- w:src/world/bridge/bus-adapter.ts:629 —— world 侧收到 `demo.focus` ⇒ `port.syncDemoFocus(...)`
- w:src/hud/panels/atlas-catalog.ts:2 —— 「原 Atlas 全局地图的纯视图模型……**Atlas 页已于 task_226 下线**」⇒ 草案 §3「Atlas 双击项目格」**入口已不存在**
- m:docs/DEMO-MODE-M0.md:16 —— 当前口径已改写：「Atlas 双击项目格会进入项目并平滑推进镜头」
- w:src/app/main/main-entry.ts:1023 —— 代码里明写：「项目抽屉「进入」后的镜头推进（**原 Atlas 卡片双击**）」
- w:src/app/services/world-focus-navigation.ts:232 —— 跨项目是**切换实例**（`project.enter`），不是同屏多战场
- w:src/world/camera/project-overview-layout.ts:91 —— 多项目目前只有**卡片总览网格**（N 个 marker 排布）

**缺口**：草案 §2 冲击点 5 的「多项目如多战场」**未实现**（实例是切进去的）；「Atlas 双击」入口**已下线**，现入口是项目抽屉「进入」。

### 2.6 冲击点 6 · 角色个性 —— **已实现**

- w:src/core/theme/personality.ts:39 —— 人设文本解析口径：行首「口头禅：」标记
- w:src/core/theme/personality.ts:61 —— `PersonalityGestureKind = 'salute' | 'twirl' | 'scratch'`（敬礼 / 转圈 / 挠头）
- w:src/core/theme/personality.ts:83 —— 手势绑事件：敬礼→接单开工 / 转圈→完工收工 / 挠头→搞砸了
- w:src/core/theme/personality.ts:55 —— 口头禅按码点截断上限 12
- w:src/world/objects/personality-cue.ts:46 —— `gestureCueFor()`：三道闸（声明了 / 手势与事件对得上 / 真相位跃迁）⇒ 不会重复演
- w:src/world/appearance/unit-animation.ts:153 —— 手势是**叠加姿态**（不改基态、不改完成演出）
- w:src/world/appearance/unit-animation.ts:462 —— 降级动效（reduced-motion）时输出**静态峰值帧**（保表达、不产生运动）
- w:src/world/objects/unit-layer.ts:1578 —— 手势落到 rig：`rotation += tiltDeg`、`y += offsetY`、`scaleX *= flipX`
- w:src/world/scenes/BattlefieldScene.ts:1220 —— 完工时把口头禅念出来（`speechLayer.speakText`）
- w:src/core/theme/skin-registry.ts:23 —— 皮肤是**独立轴**（`SkinId` 资源键）⇒ 草案 §5「不与皮肤系统耦合」已满足

**缺口**：草案写的是「敬礼/跳跃/挠头」，实现是**敬礼/转圈/挠头**（无「跳跃」手势）；手势是程序化姿态叠加，不是三套动画资源。

### 2.7 冲击点 7 · 战果墙 —— **已实现（PR 勋章按诚实口径空着）**

- w:src/hud/panels/trophy-wall.ts:2 —— 「战果墙（像素勋章墙）面板 —— **演示态的视觉冲击点 7「战果墙」落点**」
- w:src/hud/panels/trophy-catalog.ts:23 —— 五枚勋章：changed-lines / tests-passed / deliveries / green-streak / completed-tasks
- w:src/hud/panels/trophy-catalog.ts:270 —— 中文名：累计改动行数 / 测试通过数 / 交付数 / 连续绿档天数 / 完成任务数
- w:src/hud/panels/trophy-catalog.ts:299 —— `resolveTrophyWall()`：五枚全部从真实 `TaskResultEnvelope[]` 派生
- w:src/hud/panels/trophy-catalog.ts:207 —— 「PR 链接未记录（结果信封无 PR URL 字段）」⇒ **PR 数勋章按设计空着**
- w:src/hud/panels/trophy-catalog.ts:68 —— `TROPHY_UNRECORDED = '未记录'`：缺证据画灰章，**不装成 0**
- w:src/hud/panels/trophy-wall.ts:70 —— 像素勋章是**代码画的 SVG 网格**（不新增位图资产）
- w:src/hud/panels/trophy-wall.ts:50 —— `MAX_PAGES_PER_VIEW = 2`、w:src/hud/panels/trophy-wall.ts:52 —— `PAGE_LIMIT = 20` ⇒ 统计窗口有界（脚注写「每个视图最近 40 条」）

**缺口**：草案要的「PR 数」这一格按诚实口径是「未记录」；且统计窗口是**近 40 条快照**，不是真·全时累计。

### 2.8 渲染预算现状 —— **只有零散硬顶，没有演示模式的帧预算**

**A. 没有「演示模式渲染预算」这个东西**：

- w:src/app/main/main-entry.ts:2326 —— `new Phaser.Game({...})` 全配置：`pixelArt` / `roundPixels` / `scale: RESIZE` —— **无 fps / maxFPS / antialias / resolution / 目标帧率**
- w:src/world/objects/replay-layer.ts:38 —— `TICK_MS = 33`（30fps）；w:src/world/objects/speech-bubble-layer.ts:44 —— 同为 33
- w:src/core/theme/visual-spec.ts:1004 —— `REPLAY_METRICS.maxEntries = 600`（「数据不许无限增长」）
- w:src/core/theme/visual-spec.ts:992 —— `bubbleEveryN = 2`（气泡半频）
- w:src/hud/components/demo-mode/demo-task-replay.ts:94 —— `MAX_DEMO_PROCESS_STEPS = 24`（长过程日志硬顶，注释明写「避免渲染预算失控」）
- w:src/hud/components/demo-mode/demo-candidates.ts:31 —— `DEMO_CANDIDATE_HISTORY_LIMIT = 5`（有界拉取）
- w:src/core/theme/visual-spec.ts:760 —— `demoFocusZoom = 1.35`（镜头推进倍率上限口径）
- w:scripts/demo-mode-m0-evidence.mjs:65 —— `measureFps()` 已经在回放前后采样 meanFps / p95FrameMs —— **但全仓没有任何阈值断言**
- w:scripts/demo-mode-m0-evidence.mjs:305 —— 字段对账守卫（卡字段 ↔ `GET /api/tasks/<id>/result`）已经存在并会打印 fps 对照

**B. 仓里唯一的数值帧预算在别处**（LOD spike 与 NORTH-STAR，且是软件光栅下测的）：

- w:src/world/scenes/spike/lod/lod-main.ts:43 —— `FRAME_BUDGET_MS = 66`（60fps 的 2 帧余量），按 p95 判
- w:docs/north-star/NORTH-STAR.md:291 —— 60fps 判据：连续缩放 p95 帧时间 ≤ 16.7ms

**C. 纪律型预算（比数字更实用）**：

- w:src/world/objects/dependency-flow-layer.ts:16 —— 全层至多一个共享流光时钟
- w:src/hud/components/demo-mode/demo-replay-controller.ts:209 —— 单一计时器，间隔 `DEMO_REPLAY_STEP_MS / speed`
- w:src/world/scenes/BattlefieldScene.ts:1502 —— 退场清场（化身 / 气泡 / 旗子 / 建筑高亮）一把收

**D. 主仓那份 `docs/PERFORMANCE_GUIDELINES.md` 是开发纪律，不是运行时帧预算**：

- m:docs/PERFORMANCE_GUIDELINES.md:45 —— 「动画和实时渲染（Phaser/Canvas）：帧率低于 30fps 时必须有降级策略」—— 原则，**无数值**
- m:docs/PERFORMANCE_GUIDELINES.md:11 —— 「性能预算制：每个功能在设计和实现阶段就必须定义资源消耗上限」—— 正好是 M1 的立论依据

**结论**：草案 §1.3「遵守既有渲染预算」与 §3 验收「回放不影响正在运行的任务与渲染预算」——**「既有渲染预算」并不存在**。硬顶散在代码常量里，但**没有一处能回答「回放期间掉到多少帧算不合格」** ⇒ 这条 M0 验收当前不可证伪。

## 3. M1 范围定义

**M1 的定位**：M0 已经把「**能演**」做完了（真机取证 + 战报卡字段对账守卫，w:scripts/demo-mode-m0-evidence.mjs:305）。M1 应把「**能演且说得清**」补齐 —— 即**真实性（信封有字段）+ 可核查（预算有阈值）+ 承诺兑现（灰化到下游）**，而不是加新场面。理由：草案目标是「让不懂技术的人一眼看懂」（m:docs/DEMO-MODE.md:4），对观众来说「数字是真的、承诺是兑现的」远比多一个特效值钱。

### 3.1 M1 必做

**M1-A · 演示模式渲染预算落地为可执行门禁（建议第一个做）**

- 要做的：把 §2.8 里那组散落的硬顶收成一份「演示模式渲染预算」唯一事实源（拍数上限 / 事件条数上限 / 在场化身上限 / 计时器数 = 1 / 气泡半频 / fps 阈值），并补一条门禁断言：回放期间 p95 帧时间不超阈值、在办任务不掉帧。
- 理由：草案 §1.3 与 §3 验收都依赖「既有渲染预算」，而它**不存在**；w:scripts/demo-mode-m0-evidence.mjs:65 的 `measureFps` 已经在测，只是**没有断言**。不先立这条，M1 后续任何新增动画都没有护栏。
- 成本：最低（只加事实源 + 断言，不动渲染逻辑）。

**M1-B · 冲击点 4 的「下游灰化」补齐**

- 要做的：上游断红 / 未完成时，**下游区域建筑与单位一起降饱和**（复用既有 dependency-flow 投影，不新增业务门、不新增定时器）。
- 理由：草案 §2 冲击点 4 白纸黑字写「失败断红、**后段灰化**」；现在 w:src/world/objects/dependency-flow-layer.ts:285 只灰了线。这是**唯一一条已经铺好 80% 的承诺** —— 投影在、四态渲染在、方向箭头在，只差最后一层表现。成本小、兑现度高、观众感知强。

**M1-C · 结果信封补 PR 字段 ⇒ 同时解锁冲击点 3 的 PR 行与冲击点 7 的 PR 勋章**

- 要做的：契约面给 `TaskResultEnvelope`（w:packages/task-engine/src/result.ts:124）补 PR/合并请求 URL，写入侧在推 PR 后回填；战报卡 PR 行与战果墙「PR 数」勋章同步解锁（w:src/hud/components/demo-mode/battle-report.ts:249、w:src/hud/panels/trophy-catalog.ts:207 两处同步改）。
- 理由：草案 §2 的冲击点 3（「+a/-b、测试、PR」）与冲击点 7（「PR 数」）**各点名了 PR**，这是全表唯一一处「不是没接线、是数据源不存在」的缺口 —— 不补契约，两个冲击点各差一个字段，且观众看得见。
- 注意：这是**契约面 + 写入侧**改动，风险最高，单独排期、单独评审。

**M1-D · 演示态入口与验收口径对齐**

- 要做的：把草案 §3 的「Atlas 双击项目格」更新成当前入口（项目抽屉「进入」→ 镜头推进，w:src/app/main/main-entry.ts:1023）；把「一条 completed + 一条 failed 各回放一次、战报卡字段与信封逐项对账」固化成常驻回归（w:scripts/demo-mode-m0-evidence.mjs:305 的对账守卫已是雏形）。
- 理由：草案是 2026-12-04 的，而 Atlas 页已在 task_226 下线（w:src/hud/panels/atlas-catalog.ts:2）—— **照草案原文去验收会验收不到**。口径漂移比缺功能更伤演示。

### 3.2 M1 不做（及理由）

1. **冲击点 1 的「待建/施工中/亮灯/冒烟」复活 —— 不做。** 这不是缺口，是**已冻结架构决策的倒退**：w:src/world/objects/building-layer.ts:4 记着 OWNER-REVIEW-2026-12-14 §二十三，代码口径同步（w:src/world/objects/task-building.ts:13、w:src/world/objects/task-building.ts:23），且有守卫测试钉死（w:src/world/appearance/__tests__/phase-animation.test.ts:64、w:src/app/__tests__/task-214-closed-loop.test.ts:110）。要复活 = 翻 owner 评审 + 改守卫测试 ⇒ **必须 owner 单独拍板，不能塞进 M1**。M1 维持现状口径：**区域点亮**（w:src/world/objects/building-layer.ts:230）+ **单位浮标**（w:src/world/objects/task-fx.ts:165）+ **工位点亮**（w:src/world/objects/task-building.ts:105）。若 owner 仍要，建议另开一单，范围只限「工位锚点 → 一层施工态外观」，且**先改守卫测试再动实现**。
2. **冲击点 4 的「接力棒 / 赛跑」隐喻本体 —— 不做。** 光路 + 断红 + 灰线 + 静态方向箭头（w:src/world/objects/dependency-flow-layer.ts:3）已讲清「产出→消费→集成」；接力棒要新资产 + 顺序动画 + 赛道终点线，成本远高于收益，且与「全部视觉由代码绘制」的像素宪法相冲（w:src/world/appearance/building-composer.ts:327 同一套 FNV 种子口径）。
3. **15 秒演示短片导出（GIF/MP4）—— 不做。** 草案 §4 自己就把它列在「后续（不在第一刀）」。编码管线 + 体积 + 浏览器兼容是另一场仗，留 M2。
4. **冲击点 5 的「多项目 = 多战场」同屏 —— 不做。** 现在是多实例**切换**（w:src/app/services/world-focus-navigation.ts:232），同屏多战场要动世界态与渲染层，越出演示模式范围；多项目目前只有卡片总览网格（w:src/world/camera/project-overview-layout.ts:91）。
5. **可拖动时间轴 scrubber —— 不做。** 草案 §3 的交互清单里没有它；`REPLAY_METRICS.heatBuckets/stripHeightPx`（w:src/core/theme/visual-spec.ts:983）属 v3.3「当日回放」另一条线。演示 M1 是**单任务四段剧本**，步进 + 速度已够。
6. **演示态放开写操作 / 与皮肤耦合 / 3D 引擎重写 / 新增位图资产 —— 不做。** 草案 §5 已明确；只读守门已完备（w:src/hud/theme/demo-readonly.ts:10 + w:src/hud/bridge/bus-adapter.ts:91），人格与皮肤已是两条独立轴（w:src/core/theme/skin-registry.ts:23）。

### 3.3 M1 建议顺序与验收

**顺序：A → B → D → C。** A 成本最低且给后面所有动画上护栏；B 兑现度最高；D 顺手把口径钉住；C 是契约面 + 写入侧，风险最高，放最后单独排期。

**M1 完成判据**：

- 渲染预算：回放期间 p95 帧时间 ≤ 阈值（建议目标 16.7ms / 降级线 33ms，与 w:src/world/objects/replay-layer.ts:38 的 30fps 同频），且在办任务不掉帧
- 守门：演示态下 33 条写命令仍全部拦截（w:src/hud/theme/demo-readonly.ts:10）
- 战报卡：PNG 字段与 `GET /api/tasks/<id>/result` 逐项对账，**含新增 PR 行**
- 战果墙：「PR 数」勋章从「未记录」变为有数（w:src/hud/panels/trophy-catalog.ts:207）
- 灰化：上游断红时下游建筑与单位确实降饱和
- 回归：typecheck 0 错 + 全量 jest 0 失败 + 写范围零越界

### 3.4 需 owner 拍板的三个问题

1. **冲击点 1 要不要翻 OWNER-REVIEW-2026-12-14 §二十三**（复活逐任务建筑三态）？翻 ⇒ 另开一单且要先改守卫测试；不翻 ⇒ M1 维持「区域点亮 + 单位浮标」口径。
2. **PR 字段走哪条路**：改契约加 PR URL（解锁冲击点 3 + 7 两个字段），还是把草案里的「PR」降级成「分支」（只改草案一行）？
3. **渲染预算阈值定多少**：16.7ms（60fps）/ 33ms（30fps 降级）二选一，还是按机型分档？

## 4. 未验证与风险

- **未跑 jest、未启动应用**：本单是只读盘点（且按硬件保护纪律不做全量测试）。文中「已实现」= **代码路径存在且已接线**，不等于运行时验证通过。
- **草案与旧规格不在 world 仓**：`docs/DEMO-PLAN.md`、`docs/DEMO-MODE.md`、`docs/DEPRECATION-atlas.md`、`docs/PERFORMANCE_GUIDELINES.md` 均**不在 world 仓检出里**（在主仓或拆仓前），本文引用以主仓副本为准。
- **world 仓共享检出有并行脏文件**（w:packages/contracts/src/core/types.ts、w:src/app/__tests__/battlefield-play-layer.e2e.test.ts 等），本单只读、未碰、未回滚、未暂存。
- **契约面未独立审计**：`TaskResultEnvelope` 定义在 `@stratix-rts/task-engine` 包内（w:packages/task-engine/src/result.ts:124），本文据该文件源码判断「无 PR 字段」；包内是否存在别处定义的 PR 字段未做二次穷举（已用 grep 全仓 `pullRequest|prUrl|pr_url|mergeRequestUrl` 零命中交叉验证）。
- **草案 §3 的「一条 completed + 一条 failed 各回放一次」**在本单未实机复演（验收证据沿用 m:reports/demo-mode-m0/acceptance.json 的既有真机取证，本单未重跑）。
