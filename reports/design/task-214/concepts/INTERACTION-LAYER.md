# Stratix RTS「互动与叙事层」设计书

> 作者：minimax/MiniMax-M4（mcode 0.8.4）· 分支 `autopilot/task-214-04-openclaw-wing` · 2026-12-07
> 写入范围：只新增 `reports/design/task-214/concepts/INTERACTION-LAYER.md`（+ 可选 mock 两个文件）；未改任何已跟踪文件，未 `git add` / commit / push / 切分支。
> 全文区分 **【已证实】**（当前 worktree 可复核的 file:line）与 **【推断】**（设计判断 / 待核实）。全文中文。
> 与既有三份概念书的关系：01-lpc-first / 02-aigc-first / 03-remetaphor 讲「画什么」，本文讲「**谁在哪、什么时候在哪、为什么长这样**」——即互动与叙事层。三份概念书的结论在本文只被引用与对齐，不被改写。

---

## 0. 结论先行

### 0.1 推荐方案（一句话）

**建筑 = 设施（facility），由「项目类型包」按任务类型 `kind` 配方拼出来；任务 = 设施里的工位（slot）；agent 的位置不是被记录的第二份真相，而是 `unitPoseAt(characterId, t)` 这个纯函数在「任务相位 + 设施工位」上的投影——实时与回放共用同一个函数，所以一天不开前端也能完整重演。**

拆成四句：

1. **建筑语义**：采纳**混合甲**——「设施 = 工作地点」（调研去图书馆、开发去机房），「任务 = 设施里的工位」，**不是**「建筑 = 任务 / 交付物」。理由：乙方案（调研 = 盖一座图书馆）会让建筑数量随任务数线性增殖（现状已是 35 区 × 12 任务 = 420 栋），且与 core 的 `CharacterTask` 一对一绑定后无法表达「一个任务也没有的设施」与「同类型任务并发」。
2. **移动**：位置 = f(任务相位, 设施工位)，**只做投影不落库**。现有 `unit_positions` 表（`src/stratix-database/StratixDatabase.ts:798-808`）保留给**用户手动摆放**（右击移动 `unit.move`，`src/core/types.ts:2148-2151`），任务驱动的走位**不写它**——否则回放无法重算。
3. **回放**：数据源从「只有 4 类 session 事件」升级为「**任务生命周期事件全量落盘**」，回放 = 对当天事件集做一次 `worldAt(t)` 纯函数求值；60 秒模式 = 在虚拟时间轴上按压缩规则采样同一个函数。
4. **防增殖**：建筑数 = 街区数 × 包内设施数（**有硬顶**），任务只增工位不增楼；历史街区进「编年史」不再占地图。

### 0.2 需要 owner 拍板的 5 个决定

| # | 决定 | 选项 | 代价 / 风险 | 我的建议 |
|---|---|---|---|---|
| D1 | **建筑语义** | (甲) 设施 = 工作地点 + 任务 = 工位；(乙) 建筑 = 任务/交付物；(丙) 建筑 = Mission（03 稿的灯楼） | 甲：要改 `MapBuilding` 的语义（现在是 `id = task id`，`src/world/objects/task-building.ts:85-95`），01/02 两稿的「楼 = 任务」需重画；乙：建筑数随任务线性涨，30 天必失控；丙：任务无独立形体，工位拥挤时看不出并发 | **甲**（与丙可叠加：街区仍是一块地，楼是设施，窗/工位是任务） |
| D2 | **位置真相** | (a) 纯投影，不落库；(b) 投影 + 把结果写进 `unit_positions` | (a) 回放可重算，但用户手动摆位与任务走位会打架，需要「手动优先」仲裁；(b) 写库简单，但**回放就退化成读快照**——一天不开前端时当天走位全丢（因为没人算过） | **(a)**，并给 `unit_positions` 加一个 `pinned`（手动钉住）位 |
| D3 | **任务事件落盘** | (a) 扩 `session_events`（现有每任务 50 条上限，`src/app/services/task-session-recorder.ts:41`）；(b) 新建 `task_timeline` 表（append-only，无上限、按天分区）；(c) 不落盘，回放只用 `character_tasks` 的 `createdAt/startedAt/endedAt` | (a) 50 条上限在大日子会截断中间过程（只留终态），且要改 recorder；(b) 新表 = 新迁移（schema v16），但回放质量最好；(c) 零成本，但**回放只剩三段时间戳**，演不出「谁在哪个设施」 | **(b)**，且 (c) 作为没有 (b) 时的降级路径 |
| D4 | **设施数量上限** | (a) 每街区固定「工序槽」≤ 6（按包词表顺序）；(b) 按实际出现的 `kind` 动态建，最多 = 词表大小 | (a) 数量可预测（35 × 6 = 210 栋封顶），空槽显示为「未启用」；(b) 灵活但词表大时街区会挤爆 | **(a)**，空槽画成围栏空地 |
| D5 | **二进制成果（图 / 视频）进不进 git** | (a) 直接进仓库；(b) Git LFS；(c) 仓内只放清单（哈希 + 提示词 + 种子 + workflow），原件放产物目录 | 见 §I.4 对比表 | **(c)**，配 `npm run artifacts:verify` 校验哈希 |

### 0.3 owner 追加三条的处置（优先级高于本文其它设想）

| owner 原话 | 本文处置 |
|---|---|
| 教学 / 漫剧 / 调研项目也能支持；建筑能否像 LPC 拼人物一样拼 | §H 建筑合成器（照搬 `character-composer` / `part-registry` / `bake-cache-key` 三件套的模式）；§I 项目类型包（词表 + 设施配方 + 成果查看器，**只有这三样**） |
| 「你想复杂了，一个项目就是一个文件夹，课程就是 agent 生成的课程 html，模型生成的视频图片就是下载下来的文件」 | **遵守**：本文**不提出任何「流程模板」抽象**。现有管线（任务 → worktree → 改文件 → 评审 → 合并）内容无关，教学 / 漫剧 / 调研原样走它；课程 = 落进项目文件夹的 HTML，图与视频 = 落进项目文件夹的文件。§E 的「工序链」不是模板，只是**任务类型词表在一条 Mission 里实际出现顺序**的可视化 |
| 建筑目前没法做这么灵活 | 承认：建筑灵活性来自**合成器**（层 × 变体 × 种子），不是来自「每种项目类型重画一套楼」。首批变体来源与许可见 §H.5 |

---

## A. 建筑 ↔ 工作的语义

### A.1 现状（【已证实】）

| 事实 | 证据 |
|---|---|
| 区域 = `MissionView`，建筑 = `CharacterTask`（一对一） | `src/world/objects/task-building.ts:24-31`（头注「隐喻落到 v3 契约上的对应关系」）、`:68-95`（`MapRegion.id = mission id` / `MapBuilding.id = task id`） |
| 建筑态只有三态：地基 / 施工 / 完工 | `task-building.ts:38-46`（`BuildingState`）、`:119-129`（`buildingStateFor`）、`:132`（`buildingFailed`） |
| 35 个地块格（7×5），每区 4 列 × 3 行楼位，楼 48px | `task-building.ts:51-61`（`REGION_COLUMNS/ROWS`、`BUILDING_COLUMNS/ROWS`、`BUILDING_SIZE`） |
| 区域按创建顺序从中心向外占格；超 35 个后**同格叠加**、右下错开 32px | `task-building.ts`（`slotFor` / `cellOrder` / `wrapOffset = Math.floor(slot / cells.length) * 32`） |
| 楼位由任务创建顺序决定（`compareTasks`：`createdAt` 优先，同刻按 id） | `task-building.ts`（文件末 `compareTasks`） |
| 建筑没有贴图，全是 `Phaser.GameObjects.Graphics` 矢量 | `src/world/objects/building-layer.ts:402-412`（`drawFoundation` / `drawScaffold` / `drawTower`）、`:416` / `:436` |
| **core 里没有任务类型字段** | `packages/task-engine/src/types.ts:81-96`（`CharacterTask` 全部字段：`id / characterId / prompt / status / createdAt / startedAt / endedAt / output / plan? / missionId? / instanceId? / timeoutMs? / idleTimeoutMs? / maxOutputEvents? / idempotencyKey? / driver? / workspace?`）——三份概念书已各自指出（01 §6.0、02 §6.0、03 §6.1） |
| 任务与单位位置**今天没有任何关联** | 单位位置真相在 world 层（`src/world/objects/unit-object.ts:1-30` 头注：core 的 `UnitView` 不含坐标）；新单位按网格落位（`src/world/objects/unit-registry.ts:24-27` `SPAWN_GAP=96` / `SPAWN_MARGIN=96`，`:320` `nextSpawnPosition`）；移动只来自右击（`src/core/types.ts:2148-2151` `unit.move`）与状态广播（`unit-layer.ts:666` `applyUnitPosition`） |

**结论：owner 的第一个问题（「agent 在地图上不会移动」）在代码里成立——任务相位只驱动头顶浮标与动画姿态（`src/world/objects/task-fx.ts:158-257`、`src/world/appearance/task-animation.ts`），从不驱动坐标。**

### A.2 两种隐喻的五维打分

| 维度 | (甲) 设施 = 工作地点，任务 = 工位 | (乙) 建筑 = 任务 / 交付物 | (丙) 建筑 = Mission，任务 = 窗（03 稿） |
|---|---|---|---|
| **人类理解** | ★★★★☆ 「去图书馆查资料」是零解释成本；但「一个任务是一扇窗」需要一句话 | ★★★☆☆ 「调研 = 盖图书馆」把**动作**画成**成果**，新手会问「为什么每次调研都要重新盖一座」 | ★★★★☆ 汇总/明细分层最省认知（35 栋楼一眼扫完）；但「任务没有形体」在并发时看不出 |
| **防增殖** | ★★★★★ 楼数 = 街区 × 包内设施数，**与任务数无关** | ★☆☆☆☆ 楼数 = 任务数，现状 420 栋且随天增长；`wrapOffset` 叠加是已经在发生的失控（`task-building.ts` `sync`） | ★★★★★ 楼数 = Mission 数（≤35），任务只增窗 |
| **与 core 映射** | ★★★★☆ 需要给 `CharacterTask` 加一个**可选 `kind?: string`**（词表由包定义），facility 由 `kind` 派生；`status` 仍驱动工位态 | ★★★★★ 现状即此（`MapBuilding.id = task.id`），零契约改动 | ★★★★☆ `MapRegion.id = mission.id` 现状已成立；窗仍需 `kind` 才有类型视觉 |
| **与三份概念书兼容** | 01（楼 = 任务，`01-lpc-first/CONCEPT.md` §1.4 / §5）**冲突**；02（楼 = 任务，`02-aigc-first/CONCEPT.md` §1.1 / §1.2）**冲突**；03（楼 = Mission、窗 = 任务）**兼容**（设施 = 楼里的一个功能层 / 一栋附属楼） | 01 / 02 **完全兼容**（它们就是按这个写的）；03 **冲突** | 03 **完全兼容**；01 / 02 的「四类楼原型」需降级为「四类窗/道具」 |
| **资产成本** | ★★★☆☆ 每种 `kind` 一套配方（层 × 变体），首批可只做 4–6 种；楼体可复用同一套墙体/屋顶变体 | ★★☆☆☆ 楼 = 任务 ⇒ 每栋楼都要有独立外观才不重复，420 栋不可能；只能全部长一样（现状） | ★★★☆☆ 楼体只需 1 种（灯楼）+ 窗型变体，最省；代价是「不同项目类型」无法靠楼形区分 |

**推荐：甲为主、丙为骨架的混合**——

- **街区（Mission）仍是一块地**（现状 `MapRegion` 不动）；
- **地里长的是设施（facility），不是任务**；设施种类由「项目类型包」的设施配方决定，每街区每种 `kind` 最多一栋（D4-a）；
- **任务 = 设施门口的工位（slot）**，工位有六态（地基桩 / 施工 / 待审批 / 完工 / 失败 / 取消），工位上放「成果物件」；
- **agent 走到工位上干活**（§B），这就是移动的全部理由。

为什么不是纯丙：丙 把「任务」压成窗，agent 就没有「站在哪」的问题——但 owner 的第一个问题正是「agent 该移动到任务所在的地方」。工位是**地面上的一个位置**，窗不是；移动叙事需要地面落点。

### A.3 关系模型表（core 类型 → 视觉对象 → file:line）

| core 类型 / 字段 | 视觉对象 | 现状 file:line | 本文建议 |
|---|---|---|---|
| `ProjectInstanceId`（一个项目 = 一个文件夹 = 一张地图） | 整张战场 | `packages/task-engine/src/types.ts:10`、`src/world/objects/unit-registry.ts:39`（按副本分区的站位种子键） | 不变；**项目类型包**挂在这里（§I） |
| `MissionView` | 街区（地块 + 围栏 + 名牌） | `src/world/objects/task-building.ts:68-83`（`MapRegion`）、`building-layer.ts:261`（区域底板）、`:281`（`lightRegion` 点亮） | 不变；街区按「工序槽」排设施（§E） |
| `MissionView.dependsOn` / `decomposition` | 街区间光路 / 道路 | `src/world/objects/dependency-flow.ts`、`dependency-flow-layer.ts` | 道路 = 依赖；成果物件沿路流动（§E） |
| `CharacterTask` | **工位**（不再是楼） | `task-building.ts:85-95`（`MapBuilding`）→ 需改语义 | `MapSlot`：`{ id: taskId, facilityId, x, y, state, failed }` |
| `CharacterTask.kind`（**新增可选**） | 设施种类 | **不存在**（`packages/task-engine/src/types.ts:81-96`） | `readonly kind?: string`；缺省 → 包内「通用工坊」 |
| `CharacterTask.status` | 工位六态 | `task-building.ts:119-129`（三态映射） | 扩到六态（queued / running / awaiting_approval / completed / failed / cancelled），与 03 稿 §5.1 的六态口径对齐 |
| `CharacterTask.missionId` | 工位归属哪个街区 | `packages/task-engine/src/types.ts:91` | 不变 |
| `CharacterTask.workspace` / `delivery` | 工位上的「成果物件」 | `packages/task-engine/src/types.ts:66-79`（`TaskWorkspaceSpec` / `TaskDeliveryContract`） | 成果物件 = 交付契约的视觉（§E.2） |
| `UnitView` / `CharacterView` | agent 像素人 | `src/world/objects/unit-object.ts`、`unit-layer.ts` | 不变；**位置改为投影**（§C） |
| `unit.position` 事件 / `unit_positions` 表 | 手动摆位 | `src/core/types.ts:2142-2145`、`src/stratix-database/StratixDatabase.ts:798-808` | 只存**手动钉住**的位置（§C.4） |
| `agent.online` / `agent.offline` + `agent_health_events` | 单位灰显 / 掉线 | `src/app/services/health-monitor.ts:163-164`、`src/app/services/persistence/agent-health-dao.ts:41-47` | 回放时用同一张表还原「谁当时掉线」（§D） |

---

## B. Agent 移动规则

### B.0 一句话

**位置 = f(任务相位, 设施工位)。** agent 不「被指派到一个点」，而是**当前任务相位决定他该站在哪个工位上**；渲染层用一条 tween 从当前位置走到目标点（复用现有 `applyUnitPosition` 的 300px/s 口径，`src/world/objects/unit-layer.ts:178`）。

### B.1 逐相位：人在哪、走哪条路

| 任务相位 | agent 在哪 | 移动 | 视觉 |
|---|---|---|---|
| 无任务（idle） | 自己的**待命位**（当前所在位置不动；若无历史位置则用 `nextSpawnPosition` 网格位，`unit-registry.ts:320`） | 不动 | 呼吸微动画（现状，`unit-presence.ts`） |
| `queued`（已派未开工） | **设施门口排队位**（工位左侧 1 格，排队按 `createdAt` 序） | 从待命位走到排队位 | 工位是「地基桩」；agent 站着等 |
| `running` | **工位上**（工位中心偏下，站到设施门口的操作位） | 从排队位走到工位（短距离，通常 < 96px） | 头顶进度环（现状 `task-fx` ring 变体）+ 走路帧停摆（见 B.5） |
| `awaiting_approval` | **工位上，但退到「门口黄线」外半步** | 小位移（≤ 24px） | 头顶 `?`（现状 `task-fx.ts` awaiting）；设施挂告示牌 |
| `completed` | 原地庆祝 1.2s（现状 `task-animation.ts` `completedTtlMs`），随后**把成果物件推到街道**（§E.2）并回到待命位 | 走到街道成果位（设施正下方 1 格） | ✓ 浮标 1.5s 淡出 |
| `failed` | **工位上驻留**，❗ 常驻直到下一条任务事件覆盖（现状 `task-animation.ts` 语义） | 不动 | 设施冒 3 团烟（现状 `building-layer.ts:49` `SMOKE_PUFF_COUNT = 3`） |
| `cancelled` | 回到待命位 | 走回 | 工位恢复空桩 |

**路径**：两点一线（当前点 → 目标点），**不做寻路**。理由：① 街区内地块是空地（现状无障碍物）；② 寻路要引入导航网格 = 新增第二份世界真相 + 性能预算；③ 直线 + 4 方向朝向（`unit-entrance.ts` `entranceDirection`：0=上 1=左 2=下 3=右）已经和现有精灵表 4 行一致。若将来要绕开设施，只在**目标点选择**上做文章（把目标点放在设施门口的「可达侧」），不改路径算法。

**速度与路途时间**：沿用 `MOVE_SPEED_PX_PER_SEC = 300`、`Sine.easeOut`、位移 ≤ 2px 直接贴齐、最短 120ms（`unit-layer.ts:178-180`、`:666-696`）。路途时间 = `max(120, dist / 300 * 1000)` ms。跨街区（最远 3200×2400 战场对角 ≈ 4000px）要 13 秒——**太长**。规则：**超过 1200px 的位移不播放走路过程**（改用「淡出 → 在目标点淡入」，与入场/下场同一套 260ms 口径，`unit-entrance.ts:23` `UNIT_EXIT_DURATION_MS`）。镜头不跟（跟镜头是导演模式的事，`src/world/camera/director.ts`）。

### B.2 与现有入场走位（unit-entrance）如何统一

现状入场：单位形象就位后，从**可视区域外沿**走到格位，800ms `Sine.easeInOut`（`unit-entrance.ts:20` `UNIT_ENTRANCE_DURATION_MS = 800`、`:56-73` `entranceStartPosition`、`unit-layer.ts:1003` `beginEntrance`）。

统一口径：**入场走位 = 「目标点尚无历史位置」时的特例**。

```
目标点 = poseAt(characterId, now)        // §C.2 的纯函数
if (单位从未有过位置)  → 走入场走位（现有 beginEntrance，800ms，从视野外沿）
else if (dist ≤ 2px)   → 贴齐（现有分支）
else if (dist ≤ 1200)  → 走 tween（现有 applyUnitPosition，300px/s）
else                   → 淡出 + 目标点淡入（新增，260ms，对称于 beginExit）
```

这样「上场」与「去干活」是**同一条管线**，只是起点的来源不同；`entranceDirection` 的朝向口径（4 方向）继续是唯一一份（`unit-entrance.ts:80-89`，`unit-layer.ts` 的 `faceDirection` 已经在复用它）。

### B.3 同设施多任务 / 拥挤 / 并发

- **工位容量 = 1**（一个工位 = 一条任务）。同设施多任务 → 多个工位并排（每设施最多 4 个工位，超出则第 5 条任务**排队在设施外的排队位**，不新建楼——这是防增殖的第二道闸）。
- **拥挤裁决（纯函数，可单测）**：目标点 = 工位中心 + `slotOffset(index)`；`index` 由「同设施内按 `createdAt` 排序的名次」决定（`compareTasks` 口径，`task-building.ts` 文件末）。同一时刻两个 agent 目标点重合时，后者偏移 `(rank % 3) * 14px` 横向错开——**确定性偏移，不用随机**，否则回放不可复现。
- **并发上限**：一个 agent 同时只有一条 `running` 任务（core 的任务状态机口径），所以「一个人同时在两个工位」不会出现；**不需要**做 agent 分身。
- **单位数上限**：现状按 ≤ 50 单位设计（`unit-layer.ts:30` 注释、`unit-presence.ts:56` presence tick 60ms）。移动 tween 是每单位一条（`unit-layer.ts:266` `moveTween`），50 条 tween 在预算内；**不做**每单位独立定时器。

### B.4 reduced-motion 怎么退

沿用现有口径：`readReducedMotion(scene.registry)`（`unit-layer.ts:381`）为真时，**入场直接落位**（`unit-layer.ts:1003` `beginEntrance` 的降级分支）、**下场直接移除**（`:1044` `beginExit`）。新增的「任务走位」照抄：**reduced-motion 下所有相位切换直接 `container.setPosition(target)`**，不播 tween、不播淡入淡出；镜头不震动（现状 `clampShake` 已有钳制）。表现上仍要**可读**：直接落位 + 头顶浮标变化即可（浮标不是位移，不受 reduced-motion 管辖）。

### B.5 走路帧的现状 bug（顺带记一条，不在本次改动范围）

`advanceFrames`（`unit-layer.ts:1289-1298`）**无条件**推进所有在线单位的 walk 帧——工作 / 卡住 / 摸鱼的单位都在原地踏步（`innovation-proposals.md` §0.1 Q3 已指出）。移动规则落地时**必须**顺手修：只有 `isMoving(node)`（`:946-950`）为真时才步进走路帧，否则播 `idle` 行（LPC 有 idle / sit / emote 等 15 行，`src/world/appearance/constants.ts:62-78`，目前一行没用）。这条与移动叙事直接相关：站着干活的人不该迈步。

### B.6 离线单位怎么处理

- 离线判定来自 `UnitView.online === false`（`unit-object.ts` `get online()`，缺省 true 不误伤老档），真相源是 `agent.offline` / `agent.online` 事件（`src/app/services/health-monitor.ts:163-164`），并落 `agent_health_events` 表（`src/app/services/persistence/agent-health-dao.ts:41-47`）。
- 规则：**离线单位不参与移动**（不走向新工位；已在工位上的原地灰显）。理由：掉线的 CLI 不会真的去干活，让它「走过去站着」是假动作；且现状离线时呼吸与走路帧都停（`unit-layer.ts:1289-1298` 的 `online === false` 早退）。
- 但**位置投影仍要算**（`unitPoseAt` 不看 online）：这样它一恢复在线，下一拍就走到正确的工位，不需要补数据。
- 回放时：`agent_health_events` 提供「t 时刻是否在线」，离线段落在回放里画成灰显静止（与实时同一视觉档位：`OFFLINE_STYLE_ALPHA = 0.55` + 灰 tint，`unit-layer.ts` 离线常量）。

---

## C. 数据规划与触发

### C.1 需要哪些带时间戳的事件（逐个列：已有 / 缺失）

| # | 事件 | 现状 | file:line | 缺不缺 |
|---|---|---|---|---|
| 1 | 任务创建（`createdAt`） | `CharacterTask.createdAt`（落 `character_tasks`） | `packages/task-engine/src/types.ts:86` | ✅ 已有 |
| 2 | 任务开工（`startedAt`） | `CharacterTask.startedAt` | `packages/task-engine/src/types.ts:87` | ✅ 已有 |
| 3 | 任务结束（`endedAt`） | `CharacterTask.endedAt` | `packages/task-engine/src/types.ts:88` | ✅ 已有 |
| 4 | 任务排队（`task.queued`） | world 通道事件 | `src/core/types.ts:2163` | ✅ 已有（**未落盘**） |
| 5 | 开工 / 完成 / 失败 | `task.started` / `completed` / `failed` | `src/core/types.ts:2164-2166` | ✅ 已有（未落盘为事件；只有终态写进会话） |
| 6 | 取消（`task.cancelled`） | world 通道事件 | `src/core/types.ts:2173` | ✅ 已有（**未落盘**；会话侧明确不落终态事件，`task-session-recorder.ts` 头注「cancelled 不落终态事件」） |
| 7 | 审批挂起 / 批准 | `task.awaiting_approval` / `task.approved` | `src/core/types.ts:2180-2188` | ✅ 已有（**未落盘**；会话事件词表里没有这两类） |
| 8 | `approvedAt` / `cancelledAt` 时间戳 | **不存在** | `packages/task-engine/src/types.ts:81-96` | ❌ **缺失**（回放无法知道「什么时候批的」「什么时候取消的」） |
| 9 | 会话事件 `task_started` / `step` / `output_tail` / `completed` / `failed` | 落 `session_events`（append-only） | `src/app/services/task-session-recorder.ts`（`begin` `:250` / `step` `:265` / `finish`）、`src/app/services/persistence/session-event-dao.ts`（DDL `session_id/seq/type/payload/created_at/instance_id`） | ✅ 已有，但**每任务 50 条上限**（`DEFAULT_TASK_EVENT_CAP = 50`，`:41`；env `SX_TASK_EVENT_CAP`） |
| 10 | 单位上下线 | `agent.online` / `agent.offline` + `agent_health_events` 表 | `src/app/services/health-monitor.ts:163-164`、`src/app/services/persistence/agent-health-dao.ts:41-47` | ✅ 已有（含 `createdAt`） |
| 11 | 单位位置 | `unit.position` 事件 → `unit_positions` 表（防抖写） | `src/core/types.ts:2142-2145`、`src/stratix-database/StratixDatabase.ts:798-808` | ✅ 已有，但**只代表手动摆位**（D2） |
| 12 | 经验 / 升级 | `exp.gained` / `level.up` | `src/core/types.ts`（world 通道，`exp_events` 表） | ✅ 已有（回放里可做「升级」演出） |
| 13 | **任务类型 `kind`** | **不存在** | — | ❌ **缺失**（三份概念书一致指出；本文建议 `kind?: string`，词表由包定义） |
| 14 | **成果物件清单**（交付了什么文件 / 哈希） | `TaskWorkspaceSpec.delivery`（`allowedPaths` / `forbiddenPaths` / `verificationCommands`） | `packages/task-engine/src/types.ts:66-79` | 🟡 半有：**没有「实际产出了哪些文件 + 哈希 + 时间」的事件** |
| 15 | **成果查看器入口**（HTML / 图 / 视频） | 不存在 | — | ❌ 缺失（§I.3） |
| 16 | `step` 的**语义标签**（哪一步是「调研」还是「测试」） | `step { label, detail? }` 自由文本 | `task-session-recorder.ts:69` | 🟡 有字段无词表——回放里只能显示原文 |

**缺口汇总（必须补的 4 个）**：⑧ `approvedAt` / `cancelledAt`；⑬ `kind`；⑭ 成果清单事件；⑮ 成果查看器入口。其余都能从现有数据推。

### C.2 位置不作为第二份真相：`unitPoseAt` 纯函数

**核心纪律**：位置**不进库**（除手动钉住），它是「t 时刻的投影」。

```ts
// 纯函数：零 IO、零 Phaser、零全局状态 —— 实时与回放共用同一份
interface UnitPose {
  readonly x: number;
  readonly y: number;
  readonly direction: 0 | 1 | 2 | 3;   // 0=上 1=左 2=下 3=右（unit-entrance.ts 口径）
  readonly moving: boolean;             // 是否正在路上（决定播 walk 还是 idle 帧）
  readonly at: number;                  // 投影时刻
}

/**
 * @param characterId 角色 id
 * @param t           时刻（ms，epoch）—— 实时传 Date.now()，回放传虚拟时刻
 * @param world       当天的事件集 + 静态布局（见 D.1），纯数据
 */
function unitPoseAt(characterId: string, t: number, world: WorldTimeline): UnitPose {
  // ① 手动钉住优先（用户右击摆位 / 拖拽）—— 唯一允许覆盖投影的东西
  const pinned = world.pinnedPositionAt(characterId, t);      // 来自 unit_positions + pinned 位
  if (pinned) return { ...pinned, moving: false, at: t };

  // ② 找出 t 时刻这个角色「当前生效的任务」：
  //    按事件集扫描，取最后一条 status 迁移事件（queued/started/awaiting/approved/
  //    completed/failed/cancelled），且该任务在 t 时刻尚未被下一条事件覆盖。
  const task = world.currentTaskAt(characterId, t);
  if (!task) {
    // 无任务：待命位 = 上一次所在位置（由 ③ 的前一时刻投影给出），没有则网格落位
    return { ...world.restPositionOf(characterId, t), moving: false, at: t };
  }

  // ③ 目标点 = 设施工位（由 kind → 设施 → 工位坐标，纯布局函数）
  const slot = facilitySlotAt(task, world.layout);             // { x, y, rank }
  const target = {
    x: slot.x + crowdOffsetX(slot.rank),                      // 确定性错位（§B.3）
    y: slot.y + PHASE_Y_OFFSET[task.statusAt(t)],             // 排队位 / 工位 / 门口黄线 / 成果位
  };

  // ④ 从「上一时刻的位置」走到 target：位移决定 moving
  const from = world.previousPoseOf(characterId, t);          // 上一条相位事件时刻的投影
  const since = t - world.phaseChangedAt(characterId, t);     // 相位切换后经过的 ms
  const travel = Math.max(120, (dist(from, target) / 300) * 1000);  // 300px/s（unit-layer.ts:178）
  const moving = dist(from, target) > 2 && since < travel && dist(from, target) <= 1200;

  if (dist(from, target) > 1200) {
    // 超远：不播走路过程 —— 260ms 淡出/淡入（UNIT_EXIT_DURATION_MS 口径）
    return { ...target, direction: entranceDirection(from, target), moving: false, at: t };
  }
  // ⑤ 线性插值（实时由 Phaser tween 做同一件事；回放里直接算）
  const k = moving ? clamp01(since / travel) : 1;
  const pos = lerp(from, target, easeOutSine(k));
  return { x: pos.x, y: pos.y, direction: entranceDirection(from, target), moving, at: t };
}
```

**为什么这样设计**：
- **实时**（`t = now`）：每帧/每 tick 调一次，喂给 `unit-layer.applyUnitPosition`（`unit-layer.ts:666`）——tween 只是渲染过渡，位置真相仍是「投影」而非「某个被写进库的数字」。
- **回放**（`t = 虚拟时刻`）：同一个函数、同一份事件集 ⇒ **不需要任何实时记录**。这就是「一天不开前端也能回放」的数学保证。
- **离线**（`agent_health_events`）：`unitPoseAt` 不看 online（§B.6），离线只影响渲染档位。
- **确定性**：无随机、无 `Date.now()`、无闭包状态 ⇒ 同输入必同输出（与 `bake-cache-key.ts` 的确定性纪律同源）。

### C.3 触发点：两条路，都走现有接线

现状已有两条数据流（`src/world/appearance/task-animation.ts` 头注写得很清楚）：**① 事件路**、**② 快照路**。移动规则**不新增第三条**：

| 路 | 现状 | 移动怎么接 |
|---|---|---|
| **① 事件路** `task.started` / `completed` / `failed`（world 通道） | `src/world/bridge/bus-adapter.ts:469-482` → `port.syncTaskEvent?.(task, phase)`（`:179`）→ 场景 `syncTaskEvent` → `applyTaskFxEvent`（`src/world/objects/task-fx.ts:257`）按 `characterId` 反查单位 | **同一个 `syncTaskEvent` 钩子里加一行**：把 `(characterId, t=now)` 交给 `unitPoseAt` 求目标点 → `unitLayer.applyUnitPosition`。**不改事件类型、不改 core 契约** |
| **② 快照路** `WorldState.missions` + `tasks` | `bus-adapter.ts:441` → `port.syncTasks?.(missions, tasks)`（`:218`）→ 场景 `syncTasks` → `MapBoard.sync`（`task-building.ts`） | 快照到达时对**相位发生跳变的任务**重算目标点（与 `task-animation.ts` 的「快照路只演跳变、不补演」同口径） |

**与 `task-fx` / `task-animation` 的关系**：
- `task-fx.ts`（头顶浮标）与 `task-animation.ts`（姿态相位）是**同一批事件**的两个消费者；移动是**第三个消费者**，三者共用 `characterId → 单位` 的反查（复用 `applyTaskFxEvent` 的命中集合口径）。
- 属性面不冲突：移动 tween 写 `container.x/y`、呼吸写 `sprite.scaleY`、动画写 `rig` 旋转/位移/缩放（`unit-layer.ts:41-50` 骨架注释）——移动**只写 container 坐标**，与现有三者正交。

### C.4 契约增补清单

| 增补 | 位置 | 形状 | 迁移口径 | 老数据怎么办 |
|---|---|---|---|---|
| `kind` | `packages/task-engine/src/types.ts` `CharacterTask` | `readonly kind?: string`（**字符串，词表由包定义**；**不写死** `'dev'|'test'|...`） | 可选字段，无 DB 迁移（`character_tasks` 若有 JSON 列则零成本；否则加可空列 `kind TEXT`） | 缺省 → 包内「通用工坊」；**绝不从 `prompt` 猜**（三份概念书一致口径：01 §5.2「绝不从 prompt 猜」） |
| `approvedAt` / `cancelledAt` | 同上 | `readonly approvedAt?: number | null` / `cancelledAt?: number | null` | 可空列；不回填 | 老任务这两个时刻为 `null` → 回放里该段按「无审批门」渲染（不画告示牌） |
| `pinned`（手动钉住位） | `unit_positions` 表加一列 | `pinned INTEGER DEFAULT 0` | 加列（可空 / 默认 0） | 老行 `pinned=0` → 全部走投影（**这正是我们要的**：老数据立刻获得可回放的走位） |
| 任务生命周期事件落盘 | 新表 `task_timeline`（D3-b） | `{ id, taskId, characterId, missionId, instanceId, type, at, payload }`，append-only，索引 `(at)` + `(characterId, at)` | 新表（新 schema 版本），**不迁移旧数据** | 旧日子回放降级到 `character_tasks` 三时间戳 + `session_events`（D.2 的降级路径） |
| 成果清单事件 | `task_timeline` 的一种 `type='artifact'` | `{ path, sha256, bytes, mime, prompt?, seed?, workflow? }` | 无 | 无 |
| 会话事件上限 | `SX_TASK_EVENT_CAP`（`task-session-recorder.ts:41`） | 建议：`step` / `output_tail` 仍受 50 限制，但**生命周期事件不受限**（与 `reference` 已有的豁免同理由，`:76`） | 无迁移 | — |

**铁律检查**：新增事件类型**不进 core 契约**（core 只加两个可选时间戳字段 + `kind`），落盘在 app/service 侧；world 层只读投影。分层不倒挂。

---

## D. 回放的后计算

### D.1 回放算法：输入当天事件集 → 输出任意虚拟时刻 t 的世界快照

```
输入（全部来自 service 独占写的库，前端只读）：
  ① task_timeline（当天，append-only）        ← 生命周期事件（queued/started/awaiting/approved/completed/failed/cancelled）
  ② session_events（当天，kind=task_run）      ← 过程事件（step / output_tail），受 50 条/任务上限
  ③ character_tasks（快照）                   ← 兜底：createdAt / startedAt / endedAt / missionId / kind
  ④ agent_health_events（当天）                ← 谁在 t 时刻在线
  ⑤ exp_events（当天）                        ← 升级演出（可选）
  ⑥ 静态布局：MapBoard（区域 / 设施 / 工位坐标）  ← 由 missions + tasks 纯函数推出

输出：worldAt(t) = {
  regions:   MapRegion[]（含 cleared）           ← 由 t 时刻各任务终态聚合（现有 MapBoard.sync 口径）
  facilities: Facility[]（含 state / 六态层可见性）
  slots:     MapSlot[]（工位六态）
  units:     { characterId → unitPoseAt(characterId, t, timeline) }
  effects:   由事件推导的演出（见 D.4）
}

算法：
  1. 建索引：把 ① 按 (characterId, at) 排序；把 ②④⑤ 按 at 排序（一次 O(n log n)）。
  2. 对每个 characterId 维护一个游标（单调前进）—— seek(t) 向前时 O(Δ)，向后时重置重扫（拖动回退是低频操作）。
  3. worldAt(t)：对每个角色取「最后一条 at ≤ t 的生命周期事件」⇒ 当前任务 + 相位；
     工位态 = 任务相位；设施态 = 该设施下工位聚合；区域 cleared = mission.phase==='done' 或全部工位 done（现有口径，task-building.ts sync）。
  4. 单位姿态 = unitPoseAt(characterId, t, timeline)（§C.2）。
  5. 演出 = 由事件推导的纯函数（§D.4），无事件 ⇒ 无演出（绝不编造）。
```

**关键点**：现在的回放**只演 4 类节拍**（`EVENT_KIND`：`task_started→spawn` / `step`+`output_tail`→`work` / `completed`→`done` / `failed`→`error`，`src/app/services/day-replay.ts:78`），化身落在**稳定哈希槽位**或真实单位位置（`src/world/objects/replay-board.ts` `replayAvatarPosition` / `replaySlotPosition`，8×6=48 格，`src/core/theme/visual-spec.ts:832`）。**它演的是「谁干了什么」，不是「谁在哪」**。本文要补的正是「在哪」——用同一个 `unitPoseAt`。

### D.2 「一天不开前端」为什么也能完整回放

- **service 独占写**（存储铁律）：事件在任务执行时就落库（`task-session-recorder` 是旁路埋点，`finish` 幂等；`session_events` append-only，`session-event-dao.ts` 禁止 update/delete）。**前端是否打开与落库无关** ⇒ 事件集完整。
- **位置不落库**（D2-a）⇒ 没有「前端没开所以没人算位置」的空洞；位置是 `worldAt(t)` 的**后计算**结果。
- **建筑/工位态不落库** ⇒ 同样后算（现有 `MapBoard` 本来就是纯映射，`task-building.ts` 禁止事项 3「不持有第二份任务真相」）。
- **唯一会丢的**是「纯表现」：说话气泡（`speech-bubble`）、点击涟漪、框选波浪——它们**本来就不该回放**（不是「发生过什么」）。D.4 明确区分。

**降级路径**（若 D3 选 (c) 不建新表）：只用 `character_tasks` 的三时间戳 + `session_events` ⇒ 回放退化为「开工 / 完成」两拍 + `step` 文本，**没有**审批门与取消；此时 `unitPoseAt` 仍可算（相位只有 queued/running/completed/failed），只是精度低。**这是可接受的最低档**，但要在 UI 上明说「简化回放」。

### D.3 60 秒模式的压缩规则

现状（`src/hud/components/replay/replay-catalog.ts:129-140`）：`replayGapMs(n) = clamp(60000 / n, 500, 2000)`（`sixtySecondTargetMs 60000` / `minEventGapMs 500` / `maxEventGapMs 2000`，`visual-spec.ts:813-816`）——**按事件数摊间隔**，条目数封顶 600（`maxEntries: 600`，`visual-spec.ts:830`，`capReplayEntries` 留最新，`replay-catalog.ts:181-188`）。

问题：**按事件条数摊间隔 ≠ 按时间压缩**。一个大日子 3000 条事件 → 间隔被夹到 500ms ⇒ 总时长 1500s（25 分钟），根本不是「60 秒」。而且「一个任务刷 50 条 step」会把时间轴灌爆（热力条已经改用**角色数**而非事件数来对抗这点，`replayHeatBuckets`，`replay-catalog.ts:99-121`）。

**新压缩规则（三层）**：

1. **第一层 · 事件折叠**：同一 `(characterId, taskId)` 的连续 `step` / `output_tail` 折叠成**一个「干活」区间** `[firstAt, lastAt]`（保留首条 label）。生命周期事件（queued/started/awaiting/approved/completed/failed/cancelled）**永不折叠**——它们是走位与建筑态的骨架。
2. **第二层 · 时间分桶**：把活跃时段（`replaySpan`，首末事件 ±60s，`replay-catalog.ts:80-87`）切成 `K` 个桶（建议 `K = 60`，与「60 秒」同构；热力条 96 桶保持不变）。每个桶的**虚拟时刻**取桶内事件的**中位时刻**。⇒ 虚拟时间轴总长恒为 60s，与真实事件数无关。
3. **第三层 · 单位可见性预算**：每桶最多演 `M` 个角色（建议 `M = 6`，对齐 6 人工位预算）；超出时按「该桶内事件数降序」取前 M，其余只进热力条不演。

**采样输出**：对每个桶的虚拟时刻 `t_k`，直接调 `worldAt(t_k)`——所以 60 秒模式演的是**快照序列**（60 个快照），不是「逐事件节拍」。这比现在的「逐拍 emitBeat」更适合走位：单位在桶间是**位置插值**（由 `unitPoseAt` 在相邻 `t_k` 之间的 `moving` 位决定播不播走路帧）。

### D.4 截断风险与对策（现有上限）

| 上限 | 位置 | 大日子风险 | 对策 |
|---|---|---|---|
| **每任务 50 条事件** | `task-session-recorder.ts:41`（`DEFAULT_TASK_EVENT_CAP`，env `SX_TASK_EVENT_CAP`） | 超限后只记 `completed` / `failed`（头注明写），中间 `step` / `output_tail` 全丢 ⇒ 回放里「干活」区间可能只剩首尾 | ① **生命周期事件不受 cap**（与 `reference` 同级豁免，`:76`）；② `step` 折叠成区间后**只需要首条** ⇒ 50 条上限天然够用；③ 面板显示「过程已截断」标记 |
| **单会话只取 200 条事件** | `src/app/services/day-replay.ts:36`（`EVENT_PAGE_LIMIT = 200`）且 `readSessionEvents`（`:205`）**只取一页、不翻页** | 一天里某个长任务超过 200 条事件 ⇒ **尾部全丢**（且 `includeRaw=1` 展开后更多） | ① 用 `beforeSeq` 游标翻页（`session-event-dao.ts` 的 `SessionEventPageOptions` 已支持）直到取完；② 或直接改读 `task_timeline`（新表无此问题） |
| **会话列表 200 × 5 页 = 1000** | `day-replay.ts:32,34`（`SESSION_PAGE_LIMIT=200` / `MAX_SESSION_PAGES=5`） | 一天超过 1000 个 `task_run` 会话 ⇒ 更早的会话整段丢失（且判据是 `lastEventAt ≥ from`，翻页遇整页无今日即停） | ① 服务端加 `?from=&to=` 过滤（按 `last_event_at` 索引）；② `sessions` 表已有 `last_event_at` / `event_count` 列（`session-dao.ts:122-132`），足够做范围查询 |
| **回放条目 600 封顶** | `visual-spec.ts:830` / `replay-catalog.ts:181-188`（留最新） | 一天 3000 条事件 ⇒ 只剩最后 600 条，早上的活儿全没了 | ① 折叠后条目数通常 < 600；② 超限时**必须可视提示**（「仅显示最近 600 条 / 共 N 条」），不能静默截断；③ 加「预计算日摘要」（下） |
| **并发 4** | `day-replay.ts:38`（`MAX_EVENT_CONCURRENCY = 4`） | 不是正确性风险，是性能护栏 | 保持 |
| **回放槽位 48 格** | `replay-board.ts` / `visual-spec.ts:832`（8×6） | 角色 > 48 时「复用哈希位」（宁可重叠也不丢角色） | 走位落地后**回放化身不再用槽位网格**（改用 `unitPoseAt` 的真实投影），槽位仅作「角色不在场且无任务」时的兜底 |

**预计算日摘要（推荐）**：service 侧每天结束（或首次读取时）算一份 `day_summary`：`{ day, taskCount, characterCount, byKind: {...}, firstAt, lastAt, truncated: boolean }`，写进一张小表。作用：① 回放面板顶部一句话（「今天 12 个任务 · 4 位 agent · 3 条失败」）；② **截断时能诚实地说「还有 N 条没演」**；③ 一天没开前端时，这份摘要让「今天到底有没有活儿」不依赖前端。

### D.5 哪些演出可由事件推导，哪些必须另有记录

| 演出 | 可否由事件推导 | 依据 / 缺什么 |
|---|---|---|
| **单位走位**（去工位 / 回待命位） | ✅ 纯推导 | `unitPoseAt`（§C.2）——**这是本文的核心收益** |
| **工位 / 设施 / 街区态** | ✅ 纯推导 | `MapBoard` 已是纯映射（`task-building.ts`）；六态由 `status` 投影 |
| **头顶浮标 / 姿态相位** | ✅ 纯推导 | `task-fx.ts` / `task-animation.ts` 的相位镜像（快照路同口径） |
| **审批门（? 浮标 / 告示牌）** | 🟡 需 `approvedAt` + `awaiting_approval` 落盘 | 现状只有内存事件（`src/core/types.ts:2180-2188`）；不落盘则回放里审批门消失 |
| **取消（灰封条）** | 🟡 需 `cancelledAt` 落盘 | 同上 |
| **升级 / 经验** | ✅ 纯推导 | `exp_events` 表 + `level.up` 事件 |
| **离线灰显** | ✅ 纯推导 | `agent_health_events`（`agent-health-dao.ts:41-47`） |
| **成果物件流动**（沿街道流向下一站） | 🟡 半推导 | 路径可由 `mission.dependsOn` + `kind` 工序序推导；**「交付了什么」必须有成果清单事件**（C.1 ⑭） |
| **设施升级**（楼从毛坯变精装） | ❌ 必须另有记录 | 「升级」是**派生事实**（累计完工数），可由事件聚合推导；但「哪一栋升级到第几级」若要跨天稳定，需落 `facility_level` 或每次重算（重算可行 ⇒ 归入 ✅，代价是每天重算一次） |
| **烟与灯**（失败烟 / 完工逐窗点亮） | ✅ 纯推导 | 烟由 `failed` 态驱动（现状 `SMOKE_PUFF_COUNT = 3`，`building-layer.ts:49`）；窗灯由 `done` 态 + `windowIntervalMs = 200`（`:115`）驱动——回放时按 `(t - completedAt) / 200` 算亮几扇 |
| **说话气泡** | ❌ 不回放 | 气泡是即时交互表现，不是「发生过什么」；`speech-spec.ts` 有 5s 冷却与同屏 ≤3 的预算，回放里重放会挤爆 |
| **点击涟漪 / 框选波浪 / 镜头震动** | ❌ 不回放 | 同上（用户操作痕迹） |
| **镜头导演** | 🟡 可推导但要限流 | 导演跟 `task.started/completed/failed`（`src/world/camera/director.ts`、`bus-adapter.ts:249`）；回放时按同一规则跟，但 60 秒模式下**每桶最多一次镜头移动** |

---

## E. 流程串联

> **前置声明（遵守 owner 追加意见）**：本节**不提出「流程模板」**。现有管线（任务 → worktree → 改文件 → 评审 → 合并）是内容无关的，教学 / 漫剧 / 调研项目原样走它；课程 = agent 生成的 HTML，图与视频 = 落进项目文件夹的文件。本节的「工序链」只是**任务类型词表在一条 Mission 里实际出现的顺序**的可视化——**顺序来自真实数据**（`createdAt` / `mission.dependsOn`），不是被预设的模板。

### E.1 设施怎么排布

- 一条 Mission = 一块街区（`MapRegion`，`task-building.ts:68-83`）。
- 街区内按**包内设施配方的固定顺序**排 `N` 个设施槽（开发包 `N=6`：调研 / 设计 / 开发 / 测试 / 评审 / 发布；教学包 `N` = 学科教室数 + 图书馆；漫剧包 `N=5`：编剧室 / 导演棚 / 分镜画室 / 剪辑台 / 配音间；调研包 `N=2`：资料库 / 分析室）。**槽位固定 ⇒ 建筑数 = 街区数 × N，D4-a 的硬顶成立。**
- **实际有任务的 `kind` 才「长出」设施**；没有任务的槽画成**围栏空地**（不占楼位、不进图集）。这样「一个街区只有 2 种任务」时不会长出 6 栋空楼。
- 设施沿街区的**主干道两侧**排布（每侧 3 栋，6 栋正好）；主道是**成果物件的流动管道**（§E.2）。

### E.2 成果物件怎么沿街道流动

- **成果物件 = 一条任务的交付物的视觉**（一份 HTML、一张图、一段视频、一份报告）。数据来自成果清单事件（C.1 ⑭）。
- **产生**：任务 `completed` → agent 把物件从工位推到主道（1 格位移，§B.1）。
- **流动**：物件沿主道流向「下一站」——下一站 = **依赖它的任务所在的设施**（由 `mission.dependsOn` / 任务创建顺序推导；无依赖时停在**街区仓库位**）。
- **仓库**：街区右下角一个固定仓库位，物件堆叠显示（**聚合**：超过 6 个只显示「×N」计数牌，不逐个画——防增殖第三道闸）。
- **不跨街区流动**：跨 Mission 的依赖用现有 `dependency-flow` 光路表达（`src/world/objects/dependency-flow.ts`），**不搬物件**（搬物件要跨图寻路，收益低）。

### E.3 依赖与阻塞怎么画

| 关系 | 画法 | 数据 |
|---|---|---|
| 任务依赖任务（同街区） | 工位之间的**虚线脚印**（沿主道） | 任务创建顺序 + `dependsOn` |
| Mission 依赖 Mission | 街区间光路（现状已有） | `MissionView.dependsOn`（`packages/task-engine/src/types.ts:51`） |
| **阻塞**（前序未完成） | 后序工位画**灰桩 + 一把锁**；前序工位画琥珀「等它」箭头指向后序 | 由 `status` 推导：前序非终态 + 后序 `queued` |
| **等审批** | 工位挂告示牌 + 头顶 `?`（现状已有浮标） | `awaiting_approval` |
| **失败** | 工位冒 3 团烟 + ❗（现状已有） | `failed` |
| **取消** | 工位灰封条 | `cancelled`（需落盘） |

### E.4 人怎么一眼看出「卡在哪一站」

**规则：一条街上最多允许一个「最亮」的阻塞信号。** 具体：

1. 街区名牌下方一条**工序进度条**（N 格，对应 N 个设施槽）：每格的颜色 = 该设施的聚合态（绿=全完工 / 琥珀=在干 / 灰=未开始 / 红=有失败 / 紫=等审批）。
2. **卡住的那一站**：进度条上该格**闪烁**（唯一允许闪烁的元素；reduced-motion 下改为加粗描边），并且街区的**路灯只照那一栋**。
3. 镜头：导演模式下 `task.failed` / `awaiting_approval` 触发一次聚焦（现状已有导演钩子，`bus-adapter.ts:249`、`src/world/camera/director.ts`），60 秒回放里每桶最多一次（§D.5）。

### E.5 「工序 × 视觉」表

| 工序（以开发包为例，**词表由包定义，不是硬编码**） | 设施 | 任务类型 `kind` | 工位上的动作 | 成果物件 | 阻塞信号 |
|---|---|---|---|---|---|
| 调研 | 图书馆 / 资料库 | `research` | 翻卷轴（道具） | 报告（书卷图标） | 灰桩 + 锁 |
| 设计 | 画室 / 分镜画室 | `design` | 画架 | 蓝图 / 分镜图 | 同上 |
| 开发 | 机房 / 写字楼 | `code` | 敲终端 | 代码包（箱） | 同上 |
| 测试 | 实验室 | `test` | 对勾板 | 测试报告 | 同上 |
| 评审 | 评审室 | `review` | 印章 | 批准章 | **等审批 = 告示牌 + `?`** |
| 发布 | 仓库 / 发布台 | `release` | 推车 | 成品（进仓库聚合计数） | — |
| （缺省） | **通用工坊** | `undefined` / 未知词 | — | 通用箱 | — |

### E.6 与三份概念书任务类型视觉的对齐 / 冲突

| 概念书 | 它的任务类型视觉 | 与本文关系 |
|---|---|---|
| **01-lpc-first** §6.1–§6.4 | 四类**楼原型**（学者小屋 / 铁匠铺 / 染坊 / 工棚），楼 = 任务 | **冲突**：楼不再是任务。**可复用**：四类楼的**外观配方**（墙体 / 屋顶 / 招牌）直接成为本文设施配方的首批变体（§H.5）——**资产不浪费** |
| **02-aigc-first** §6.1–§6.3 | 四种建筑原型（AI 生成），楼 = 任务；六态用**分层遮罩**（`base` / `frame` / `dress` / `light`） | **部分冲突**（楼 = 任务），**高度兼容**：它的四层遮罩方案就是本文 §H 的**层模型**雏形（本文把「六态」实现为「哪几层可见」而不是「六张整图」） |
| **03-remetaphor** §6.1–§6.4 | 楼 = Mission、**窗 = 任务**；类型用**窗型 + 窗内剪影**编码，**不占色相** | **兼容**：本文的「工位」= 03 的「窗」落到地面；03 的「形状编码类型、颜色编码状态」原则本文**全盘采纳**（§H.3 配方不碰语义色） |
| **innovation-proposals** 提案 2 / 3 / 4 | 提案 2「把 6 个任务相位全部落到角色与建筑上」；提案 3「依赖与流向可视化」；提案 4「溢出与导航：任务多了怎么办」 | **同向**：本文的六态工位 = 提案 2 的落地；§E.2 成果流动 = 提案 3 的落地；§F 防增殖 = 提案 4 的落地（**本文给出了具体公式与上限**） |


---

## F. 防无限增殖

### F.1 建筑数量公式

``
设施数(地图) = min(街区上限, 活跃街区数) × 包内设施槽数 N   （≤ 35 × N；开发包 N=6 ⇒ ≤ 210 栋）
工位数(地图) = 当前未归档的任务数（一任务一工位，不新建楼）
每设施工位上限 = 4（第 5 条起排队在设施外，不新建楼、不新建工位）
仓库物件显示 = min(实际物件数, 6) + 计数牌
``

**四道闸**：① 楼不随任务长（任务只增工位）；② 工位有上限（超出排队）；③ 成果进仓库聚合计数；④ 历史进编年史（`mission.phase === 'done'` 且超保留窗口后街区整体摘除）。

### F.2 现状为什么必然失控（【已证实】）

- 区域占格超过 35 个后**同格叠加、右下错开 32px**（`task-building.ts` 的 `sync`：`wrapOffset = Math.floor(slot / cells.length) * 32`）——**已经在代码里的失控路径**。
- 楼位由任务创建顺序决定且只增不减（`MapBoard` 的 `lastStates` 只在建筑消失时清理；`reset()` 仅在场景析构时调用）。
- 35 × 12 = **420 栋**同尺寸方块（03 稿 `0 已算出同一数字）。

### F.3 地图规模估算：35 区域 × 12 任务、连续 30 天

**假设**：每天 10 条任务、每天新增 2 条 Mission；保留窗口 7 天，其余进编年史。

| 指标 | 现状（30 天后） | 本文方案（30 天后） |
|---|---|---|
| Mission 总数 | 60（25 个挤在 35 格之外，叠加错位） | 60（35 在图 / 25 进编年史） |
| 楼 / 设施数 | **420 栋**（= 任务数，随天数线性涨） | **≤ 210 栋**（35 × 6 槽）；实际 ≈ **60–90 栋** |
| 工位数 | 0（楼即任务） | 活跃任务数 ≈ **70** |
| Phaser 显示对象 | 420 Container ×（body/crane/smoke 三 Graphics，`building-layer.ts:133`）≈ **1700+** | 90 设施 × (1 Container + 6 层 Image) + 70 工位 ≈ **700** |
| 占地像素 | 420 × 48² = **967,680 px²**（战场 7,680,000 px² 的 **12.6%**） | 90 × 64×80 = **460,800 px²**（**6.0%**）+ 工位 161,280 px²（**2.1%**） |
| 建筑纹理显存 | **0**（纯矢量 Graphics） | 64×80×4B ≈ **20 KB/张**；按层图集 48 张 ≈ **1 MB**；每栋唯一烘焙 210 张 ≈ **4.3 MB** |
| 单位纹理显存（不变） | 24 张 × 576×256×4B ≈ 0.6 MB/张 ⇒ **14 MB**（`unit-sprite-sheet.ts:60-66`） | 同左 **14 MB** |
| **显存合计** | ≈ **14 MB** | ≈ **15–19 MB**（有硬顶） |
| 回放条目 | 30 天 × 10 任务 × 50 事件 = **15,000**（当天 600 封顶会截断） | 折叠后当天 ≈ **50–150** |

**代价要诚实说**：现状建筑是矢量（零显存），换贴图会**增加**显存——必须用图集 + LRU 封顶（`H.4）。

### F.4 归档（编年史）口径

- **触发**：`mission.phase === 'done'` 且 `endedAt` 距今 > 7 天；槽位紧张时按 `endedAt` 最老的先归档。
- **动作**：街区从 `MapBoard` 移除、槽位回收（`slotFor` 的 `regionSlots` 删键）；数据进「编年史」列表（年 → 月 → 街区名 + 成果计数）。
- **不删 core 数据**；编年史里可只读回放（同一个 `worldAt(t)`）。UI 给一次 toast + 常驻入口。

---

## G. 验证方案

**原则**：同数据 A/B——同一份 `WorldState` / 同一份事件集，只切「移动开/关」「回放模式」「增殖压力」。

| # | 场景 | 怎么造 | 看什么 | 判定 |
|---|---|---|---|---|
| V1 | 移动前后 A/B（截图 + 录屏） | 1 Mission、4 任务（queued/running/awaiting/completed 各一）、2 agent | agent 是否到工位；走路帧是否只在移动时播（`B.5）；入场与任务走位是否同一管线；浮标是否仍正确 | 位置 == `unitPoseAt` 输出；reduced-motion 无 tween |
| V2 | 回放 60 秒模式 | 造一天事件：10 任务 / 4 角色 / 2 失败 / 1 审批 / 1 取消 ≈ 300 条 | 是否真的 60 秒（现状按事件数摊间隔会超时）；单位是否走到当时工位；截断是否明说 | 60±2s；无静默截断；与实时同一函数 |
| V3 | 「一天不开前端」 | service 独占写跑一天，**全程不开前端**，次日点「看完今天」 | 事件集是否完整；走位是否可重算；有空洞否 | 条目数 == 落库事件数 |
| V4 | 增殖压力（30 天模拟） | 60 Mission / 300 任务 / 10 角色；A=现状 B=本文 | 楼数、对象数、FPS、纹理数/字节 | B：楼 ≤ 210、纹理 ≤ 上限、FPS ≥ 50 |
| V5 | 拥挤 / 并发 | 同设施 6 任务（超 4 工位）+ 3 agent | 排队位、重叠、新建楼 | 无重叠（确定性错位）、楼数不变 |
| V6 | 离线单位 | offline → 派任务 → online | 离线不移动且灰显；恢复后下一拍到位；回放里灰显 | 与 `B.6 一致 |
| V7 | 建筑合成器 | 同 `(包, kind, 区域 id)` 烘两次；换 seed 再烘 | 确定性；六态切态不跳位（占地底边/屋顶顶点/招牌锚点逐像素一致）；缓存键命中 | 像素 diff = 0；LRU 淘汰后不崩 |
| V8 | 四个包各一张地图 | 开发/教学/漫剧/调研各 1 实例 + 3 任务 | 设施按配方出现；未知 `kind` 回落「通用工坊」；查看器可点 | 未知 kind 不报错、不猜 prompt |

**工具**：截图沿用 `ab-m4/render-*.cjs` 的做法；对象数 / FPS / 纹理数在 `BattlefieldScene` 加**只读观察口**。**性能硬约束**：V4 单独跑，不与 jest / tsc / eslint 并行。

---

## H. 建筑合成器（照搬人物合成器的模式）

### H.1 为什么能照搬

| 人物侧 | 文件 | 建筑侧照搬成 |
|---|---|---|
| 合成器（按 z 序叠层） | `src/world/appearance/character-composer.ts`（`LAYER_Z_POSITIONS`，`constants.ts:156`） | `BuildingComposer`（叠层 → 64×80 设施帧） |
| 部位注册表（元数据 + 路径 + 类别别名 + 模板变量） | `src/world/appearance/part-registry.ts`（`CATEGORY_ALIASES`、`LPC_TEMPLATE_PATTERN`） | `BuildingPartRegistry`（层：基座/墙体/门窗/屋顶/附属物/状态件） |
| 烘焙缓存键（三要素） | `src/world/appearance/bake-cache-key.ts`（`appearanceCanonicalForm` / `appearanceFingerprint` / `characterBakeKey`） | `buildingBakeKey({ packId, facilityId, layers, regionHash, composerVersion })` |
| 缓存上限 | `src/world/appearance/image-cache.ts:18`（`MAX_CACHE_SIZE = 100`） | `MAX_BUILDING_TEXTURES = 64` |

**照搬三条纪律**：合成器零 DOM（画布/图片工厂由 app 层注入）；缓存键三要素齐（换层/换版本 ⇒ 键变 ⇒ 旧图作废）；无上限缓存一律 LRU。

### H.2 层模型与数据形状

| 层 | 内容 | 变体来源 | 六态可见性 |
|---|---|---|---|
| `base` 基座 | 地块贴合 + 投影 | 代码绘制 | 全态可见 |
| `wall` 墙体 | 正面墙 + 侧面 | LPC 墙 / 自绘 / ComfyUI | 施工态不可见；完工可见 |
| `opening` 门窗 | 门 / 窗 / 招牌 | LPC 门窗 / 自绘 | 完工可见 |
| `roof` 屋顶 | 屋顶 + 烟囱 | LPC 屋顶 / 自绘 / ComfyUI | 完工可见；施工态只显示半截框架 |
| `dress` 附属物 | 类型道具（书架/终端/实验台/画架/摄影机） | 小图贴固定锚点 | 完工可见 |
| `state` 状态件 | 脚手架/吊臂/告示牌/封条/塌陷掩码/窗灯 | 代码绘制 + 少量小图 | 按态可见 |

**六态 = 哪几层可见**（不做六张整图；02 稿 `2.4 已论证分层优于六次生成）：

| 态 | base | wall | opening | roof | dress | state |
|---|---|---|---|---|---|---|
| `foundation`（queued） | ✅ | ❌ | ❌ | ❌ | ❌ | 桩 + 灰描边 |
| `building`（running） | ✅ | ❌ | ❌ | 🟡 半截框架 | ❌ | 脚手架 + 吊臂 |
| `awaiting` | ✅ | ✅ | ✅ | ✅ | ✅ | 告示牌 + 琥珀灯 |
| `done` | ✅ | ✅ | ✅ | ✅ | ✅ | 窗灯逐个点亮（`windowIntervalMs = 200`，`building-layer.ts:115`） |
| `failed` | ✅ | ✅ | ✅ | ✅ | ✅ | 塌陷掩码 + 3 团烟（`SMOKE_PUFF_COUNT = 3`，`building-layer.ts:49`） |
| `cancelled` | ✅ | ❌ | ❌ | ❌ | ❌ | 灰封条 |

``ts
type BuildingLayer = 'base' | 'wall' | 'opening' | 'roof' | 'dress' | 'state';
type BuildingState6 = 'foundation' | 'building' | 'awaiting' | 'done' | 'failed' | 'cancelled';
interface LayerPick { readonly itemId: string; readonly variant: string; }   // 与人物侧 PartSelection 同形
interface BuildingRecipe {
  readonly packId: string;
  readonly facilityId: string;
  readonly layers: Readonly<Record<BuildingLayer, LayerPick>>;
  readonly anchor: { doorX: number; roofY: number; signX: number; signY: number };
  readonly footprintPx: 48;                      // 沿用 BUILDING_SIZE（task-building.ts:61）
  readonly framePx: { readonly w: 64; readonly h: 80 };
}
``

### H.3 配方怎么从「包 + 任务类型 + 区域 id 哈希」推出

1. `recipe = pack.facilityFor(kind)`（缺省 → 通用工坊）。
2. 每层在包允许的变体集合里，用 `hash(packId, facilityId, regionId, layer)` 取模选一个变体。
3. **同区域同设施永远同一外观**（幂等 ⇒ 回放稳定）；换区域可能换变体；**同一条街内同类设施外观一致**。
4. 哈希口径复用 `replay-board.ts` 的 `stableHash`（FNV-1a 32 位变体）——**不新造第二套哈希**；种子 = `stableHash(packId + '|' + facilityId + '|' + regionId)`，**不用 `Math.random()`**（否则回放与实时不一致）。
5. **不碰语义色**：类型靠形状 / 剪影 / 招牌编码，颜色留给状态（03 稿 `3.1、02 稿 `3.3 一致口径）。

### H.4 烘焙缓存键、几何与预算

- **缓存键**：`sanitize(packId)__facilityFingerprint__regionHash__BUILDING_COMPOSER_VERSION`；指纹 = 各层 `itemId:variant` 按层名排序的规范化文本，两路哈希拼 16 位十六进制（与 `bake-cache-key.ts` 同构）。
- **几何**：占地 **48×48**（`BUILDING_SIZE`）；帧 **64×80**（屋顶向上溢出 32px，与 02 稿 `2.1 一致）；**帧底中点对齐占地下缘**；招牌锚点固定。
  与人物 64×64 帧 × **0.8 非整数缩放**（`unit-sprite-sheet.ts:53`）不在同一像素网格——已知问题（innovation 提案 1「像素宪法」）。建议：**建筑帧 1 世界 px = 1 源 px 不缩放**，人物侧 0.8 单独修。
- **预算**：

| 项 | 单张 | 上限 | 合计 |
|---|---|---|---|
| 设施帧 64×80×4B | 20 KB | `MAX_BUILDING_TEXTURES = 64` | **1.3 MB** |
| 工位标记 48×48×4B | 9.2 KB | 6 态 × 4 变体 = 24 | **0.22 MB** |
| 单位精灵表（现状） | 0.6 MB | `MAX_UNIT_SHEET_TEXTURES = 24` | **14 MB** |
| **合计** | — | — | **≈ 15.5 MB**（LRU 封顶） |

- **图集 vs 单张**：建议**按层建图集**（6 层 × 8 变体 = 48 张），设施 = 6 个 `Image` 叠放。理由：显存与栋数脱钩；六态切态只改层可见性、零重烘。**代价**：90 栋 ≈ 540 draw call；FPS 不足时退回「每栋合成一张 + 六态共 6 张」（显存 ×6 ≈ 4.3 MB，仍可控）。

### H.5 首批变体来源

| 来源 | 内容 | 许可 | 状态 |
|---|---|---|---|
| LPC 分层素材（墙 / 屋顶 / 门窗） | `[LPC] Walls` / `[LPC] Roofs` 等 | 常见 `CC-BY-SA 3.0 / GPL v3+`，需保留 `CREDITS-*.txt`；衍生继续 CC-BY-SA；**不得标 CC0**；混档按最严 | **许可待核实**（未下载、逐图未核） |
| 自绘（代码绘制层） | `base` / `state`（基座/脚手架/告示牌/封条/烟） | 自有，无第三方义务 | ✅ 现状已是（`building-layer.ts:416-557`） |
| ComfyUI 生成**某一层的新变体**（不生成整栋楼） | 如「实验室屋顶」 | 模型许可须进素材清单 | 校验口径见下 |

**ComfyUI 变体校验口径**（沿用 02 稿 `2.4 四工序 + innovation `1.2）：
1. 固定 seed + 固定 prompt 模板，1024² 原图；**原图不入库**，只入库像素化后的 64×80 PNG + `<layer>.gen.json`（workflow 文件名与 sha256 / seed / checkpoint 与 sha256 / LoRA / 提示词 / 采样器 / 后处理版本）。
2. 像素化：整数比最近邻（1024→64 = 16:1，**禁止非整数比**）→ 调色板量化（≤ 24 色，不用自适应）→ 描边归一（alpha 边界外扩 1px，内部半透明硬化）。
3. **层内验收**：该层锚点坐标（占地底边 / 屋顶顶点 / 招牌位）与同层其它变体**逐像素一致**，偏差 > 0 不入库。
4. **CI 门**：`npm run building:verify` 校验 `gen.json` 参数哈希与 PNG sha256；**不要求 CI 真跑 ComfyUI**。
5. 体积：入库的是像素化 PNG（几 KB/张）。

---

## I. 项目类型包（Project Type Pack）

> **硬约束（owner 追加）**：包**只含三样**——① 任务类型词表；② 设施配方；③ 成果怎么看。**不含流程模板**：管线内容无关，教学 / 漫剧 / 调研原样走「任务 → worktree → 改文件 → 评审 → 合并」。课程 = agent 生成的 HTML；图与视频 = 落进项目文件夹的文件。

### I.1 数据形状

``ts
interface ProjectTypePack {
  readonly id: string;                 // 'dev' | 'teaching' | 'comic' | 'research'
  readonly name: string;
  readonly version: string;
  readonly kinds: readonly KindDef[];              // ① 任务类型词表（kind 是字符串，词表由包定义）
  readonly facilities: readonly FacilityDef[];    // ② 设施配方（哪种 kind 进哪种楼）
  readonly viewers: readonly ViewerDef[];         // ③ 成果怎么看
  readonly personaTemplates?: readonly PersonaTemplate[];  // 可选：角色人设模板（不含流程）
}
interface KindDef { readonly kind: string; readonly label: string; readonly icon?: string; }
interface FacilityDef {
  readonly id: string; readonly label: string;
  readonly servesKinds: readonly string[];         // 哪些 kind 进这栋楼
  readonly order: number;                          // 街区内槽位序
  readonly recipe: BuildingRecipe;
  readonly slotCapacity: number;                   // 默认 4
}
interface ViewerDef {
  readonly id: string; readonly label: string;
  readonly match: { readonly mime?: readonly string[]; readonly ext?: readonly string[] };
  readonly open: 'in-app-html' | 'image-preview' | 'video-preview' | 'report-render';
  readonly withAgentChat?: string;                 // 老师 agent 对话入口（教学包）
}
``

**缺省口径**：`kind` 未定义 / 不在词表 / 字段缺失 → **「通用工坊」**（每包内置 fallback）。**绝不从 `prompt` 猜类型**。

### I.2 包怎么选

**建议：项目文件夹里的清单文件** `.stratix/pack.json`（先查 `docs/DESIGN-project-map.md` 是否已有清单文件，避免造第二个）：

``json
{ "pack": "teaching", "version": "1", "overrides": { "facilities": [ ... ] } }
``

| 方案 | 优点 | 代价 | 建议 |
|---|---|---|---|
| **项目文件夹里的清单文件** | 与「一个项目 = 一个文件夹」心智一致；随 git 版本化；agent 可读 | 需解析 + 校验 | ✅ **推荐** |
| 数据库字段（`instances.pack_id`） | 查询方便 | 与文件夹心智不一致；换包要写库 | 🟡 备选（做缓存） |
| 全局设置 | 最简单 | 所有项目同一类型，违背「教学/漫剧/调研都能支持」 | ❌ |

**读取优先级**：清单文件 > 实例元数据缓存 > 内置默认包（`dev`）。`version` 用于配方升级时的缓存失效。

### I.3 四个包的「任务类型 → 设施 → 成果类型」表

**① 开发包（`dev`，内置默认）**

| `kind` | 设施 | 成果类型 | 怎么看 |
|---|---|---|---|
| `research` | 图书馆 / 资料库 | Markdown / HTML 报告 | 报告渲染 |
| `design` | 画室 | 设计稿（图 / HTML） | 图片预览 / 应用内 HTML |
| `code` | 机房 | 源码 diff | 应用内 HTML（diff 视图） |
| `test` | 实验室 | 测试报告 | 报告渲染 |
| `review` | 评审室 | 评审意见 | 报告渲染 |
| `release` | 发布台 / 仓库 | 变更集 | — |
| （缺省） | **通用工坊** | 任意 | 按 mime 回落 |

**② 教学包（`teaching`）**

| `kind` | 设施 | 成果类型 | 怎么看 |
|---|---|---|---|
| `lesson` | 教室（按学科变体：数学 / 物理 / 历史…） | **课程 HTML** | **应用内打开 + 老师 agent 对话入口** |
| `exercise` | 练习室 | 练习 HTML / 题库 JSON | 应用内 HTML |
| `research` | 图书馆 | 资料汇编 | 报告渲染 |
| `review` | 教研室 | 评审意见 | 报告渲染 |
| （缺省） | 通用工坊 | 任意 | 按 mime 回落 |

**③ 漫剧包（`comic`）**

| `kind` | 设施 | 成果类型 | 怎么看 |
|---|---|---|---|
| `script` | 编剧室 | 剧本 Markdown | 报告渲染 |
| `storyboard` | 分镜画室 | **分镜图 PNG** | **图片预览** |
| `direct` | 导演棚 | 镜头表 / 调度说明 | 报告渲染 |
| `voice` | 配音间 | **音频文件** | 应用内播放器（**待定**：现有管线无音频查看器） |
| `edit` | 剪辑台 | **视频 MP4** | **视频预览** |
| （缺省） | 通用工坊 | 任意 | 按 mime 回落 |

**④ 调研包（`research`）**

| `kind` | 设施 | 成果类型 | 怎么看 |
|---|---|---|---|
| `collect` | 资料库 | 数据快照（CSV / JSON） | 表格预览（**待定**） |
| `analyze` | 分析室 | 分析报告（HTML / Markdown） | 报告渲染 |
| `track` | 观测站 | 持续跟踪简报（按日期多份） | 报告渲染（时间序列） |
| （缺省） | 通用工坊 | 任意 | 按 mime 回落 |

**四个包共用一条管线**——差别只有「词表 / 设施配方 / 成果查看器」，正是 owner 说的「一样可以用现有管线管理，还支持版本控制和协作编辑」。

### I.4 二进制成果（图 / 视频）进不进 git

| 方案 | 优点 | 代价 | 适用 |
|---|---|---|---|
| (a) 直接进仓库 | 最简单；`git log` 完整；clone 即得 | **仓库体积爆炸**（1024² PNG ≈ 1–2 MB，10s 视频 ≈ 5–20 MB）；clone/fetch 变慢；diff 无意义 | 小图（< 200 KB）与文本类 |
| (b) Git LFS | 大文件不进对象库；版本化 + 协作都在 | 需 LFS 服务端与配额；**agent 产物在 worktree 里，LFS 指针合并时易冲突**；CI 要装 LFS | 中等规模、强协作 |
| (c) **仓内只放清单**（哈希 + 提示词 + 种子 + workflow，原件放产物目录） | **仓库永远小**；产物**可复现**；与 innovation `1.2「原图不入库、只入库 sha256 + 参数」同纪律 | 需产物目录 + 校验脚本；**原件丢失不可恢复**（除非可按清单重生成） | ✅ **推荐**（生成类产物） |

**推荐 (c) 为主 + (a) 例外**：

- 清单 `artifacts/<slug>.artifact.json`：`{ path, sha256, bytes, mime, prompt?, seed?, workflow?, model?, generatedAt, generatedBy }` —— **进 git**。
- 原件放产物目录（本地 `~/.stratix/artifacts/<instanceId>/` 或对象存储），**不进 git**。
- **例外**：< 200 KB 的图（如 64×80 建筑层变体）**直接进仓**——它们本就是「源码级资产」（`H.5）。
- 校验：`npm run artifacts:verify` 校验清单哈希与原件；缺失时区分「可按清单重生成」与「需重新下载」。
- 与回放的关系：成果清单事件（C.1 ⑭）就是这份清单的**事件化**——回放里「成果物件流动」演的就是它。

---

## 附录

### 附录 A · 事件 / 时间戳清单（已有 / 缺失）

| 事件 / 字段 | 时间戳 | 落盘 | file:line | 状态 |
|---|---|---|---|---|
| `CharacterTask.createdAt` | ✅ | `character_tasks` | `packages/task-engine/src/types.ts:86` | 已有 |
| `CharacterTask.startedAt` | ✅ | 同上 | `:87` | 已有 |
| `CharacterTask.endedAt` | ✅ | 同上 | `:88` | 已有 |
| `approvedAt` | ❌ | — | — | **缺失** |
| `cancelledAt` | ❌ | — | — | **缺失** |
| `kind`（任务类型） | — | — | — | **缺失**（建议 `kind?: string`，词表由包定义） |
| `task.queued` | ✅ | ❌ | `src/core/types.ts:2163` | 半有 |
| `task.started` / `completed` / `failed` | ✅ | 🟡 终态进 `session_events` | `src/core/types.ts:2164-2166` | 半有 |
| `task.cancelled` | ✅ | ❌（recorder 明确不落终态事件） | `src/core/types.ts:2173` | **缺失落盘** |
| `task.awaiting_approval` / `task.approved` | ✅ | ❌ | `src/core/types.ts:2180-2188` | **缺失落盘** |
| 会话 `task_started` / `step` / `output_tail` / `completed` / `failed` | ✅ | ✅ `session_events`（append-only） | `task-session-recorder.ts:41,250,265` | 已有（**每任务 50 条上限**） |
| 会话 `created` / `reference` / `closed` | ✅ | ✅ | `task-session-recorder.ts` 头注 | 已有（回放不收，`day-replay.ts:78`） |
| `agent.online` / `agent.offline` | ✅ | ✅ `agent_health_events` | `src/app/services/health-monitor.ts:163-164`、`persistence/agent-health-dao.ts:41-47` | 已有 |
| `unit.position` | ✅ | ✅ `unit_positions`（防抖写） | `src/core/types.ts:2142-2145`、`StratixDatabase.ts:798-808` | 已有（**仅手动摆位**） |
| `exp.gained` / `level.up` | ✅ | ✅ `exp_events` | `src/core/types.ts`（world 通道） | 已有 |
| 成果清单（文件 + 哈希 + 生成参数） | ❌ | ❌ | — | **缺失** |
| 成果查看器入口 | — | — | — | **缺失** |
| `day_summary`（预计算日摘要） | — | ❌ | — | **缺失**（建议） |

### 附录 B · `unitPoseAt` 伪代码（完整版见 `C.2）

``ts
function unitPoseAt(characterId: string, t: number, world: WorldTimeline): UnitPose {
  const pinned = world.pinnedPositionAt(characterId, t);      // 手动钉住优先（unit_positions + pinned 位）
  if (pinned) return { ...pinned, moving: false, at: t };
  const task = world.currentTaskAt(characterId, t);            // 最后一条 at ≤ t 的生命周期事件
  if (!task) return { ...world.restPositionOf(characterId, t), moving: false, at: t };
  const slot = facilitySlotAt(task, world.layout);             // kind → 设施 → 工位坐标（纯布局）
  const target = { x: slot.x + crowdOffsetX(slot.rank), y: slot.y + PHASE_Y_OFFSET[task.statusAt(t)] };
  const from = world.previousPoseOf(characterId, t);           // 上一相位时刻的投影
  const since = t - world.phaseChangedAt(characterId, t);
  const d = dist(from, target);
  if (d > 1200) return { ...target, direction: entranceDirection(from, target), moving: false, at: t };  // 超远：淡出/淡入
  const travel = Math.max(120, (d / 300) * 1000);              // 300px/s（unit-layer.ts:178）
  const moving = d > 2 && since < travel;
  const k = moving ? clamp01(since / travel) : 1;
  const pos = lerp(from, target, easeOutSine(k));
  return { x: pos.x, y: pos.y, direction: entranceDirection(from, target), moving, at: t };
}
// 确定性：无随机、无 Date.now()、无闭包状态 —— 实时（t=now）与回放（t=虚拟时刻）共用同一函数
``

### 附录 C · core 契约增补建议（汇总）

| # | 增补 | 位置 | 形状 | 迁移 | 老数据 |
|---|---|---|---|---|---|
| C1 | `kind` | `CharacterTask`（`packages/task-engine/src/types.ts:81-96`） | `readonly kind?: string` | 可空列 / JSON 列，零回填 | 缺省 → 通用工坊；**绝不从 prompt 猜** |
| C2 | `approvedAt` | 同上 | `readonly approvedAt?: number \| null` | 可空列 | `null` → 回放不画审批门 |
| C3 | `cancelledAt` | 同上 | `readonly cancelledAt?: number \| null` | 可空列 | `null` → 回放不画封条 |
| C4 | `pinned` | `unit_positions` | `pinned INTEGER DEFAULT 0` | 加列 | `0` → 全走投影（老数据立刻可回放） |
| C5 | `task_timeline` 表 | app/service 侧 | `{ id, taskId, characterId, missionId, instanceId, type, at, payload }`，append-only，索引 `(at)` / `(characterId, at)` | 新 schema 版本，**不迁移旧数据** | 旧日子走降级路径 |
| C6 | 生命周期事件豁免 eventCap | `task-session-recorder.ts:41` | 生命周期事件不受 `SX_TASK_EVENT_CAP` 限制（与 `reference` 同级，`:76`） | 无 | — |
| C7 | `day_summary` | app/service 侧 | `{ day, taskCount, characterCount, byKind, firstAt, lastAt, truncated }` | 新表 | 无 |
| C8 | 成果清单事件 | `task_timeline` 的一种 `type` | `{ path, sha256, bytes, mime, prompt?, seed?, workflow?, model? }` | 无 | 无 |

**分层检查**：C1–C3 是 core 的**可选字段**（不新增事件类型、不新增通道）；C4–C8 全在 app/service 侧；world 只读投影。**不违反**「world 不认识 hud/app」「service 独占写」「append-only」三条铁律。

---

## 附：本文未做的事（如实）

- **未改任何源码**（写入范围只允许新增本文件与可选 mock）。
- **未跑测试 / 未渲染实机**：`G 的验证方案**尚未执行**；所有「现状」结论来自 file:line 阅读。
- **许可未核**：LPC 建筑素材包未下载、逐图许可未核（标「待核实」）；ComfyUI 模型许可未核。
- **未目视** `ab-m4/set1/*.png`、`A-cross-focus-desktop.png` 等既有截图（本文视觉判断只引用三份概念书与 innovation-proposals 的实测记录）。
- **未生成 mock**（`interaction-mock.cjs` / `interaction-mock.png`）：本轮时间预算用于把 A–I 九节与附录写到可落地，未做 960×720 示意渲染。
- **待 owner 拍板**：D1–D5（`0.2）。D1（建筑语义）与 D3（事件落盘）不定，A–F 的落地顺序无法排。

