# 泳道编排视图（PRODUCT-task-cards §5/§7 的第一刀）

> 关联：`docs/PRODUCT-task-cards.md`（产品方案，在 `docs/product-atlas` 分支上，尚未并入 master）
> 实施：task_1797434559915_12
> 落点：`src/hud/panels/swimlane-catalog.ts`（纯投影）+ `src/hud/panels/swimlane.ts`（视图）+ `src/app/main/main-entry.ts`（挂载）

---

## 1. 这一刀做了什么

| 产品方案条目 | 本单落点 | 状态 |
|---|---|---|
| §5 编排泳道图：段间依赖用箭头/连线表达 | 依赖边投影（`SwimlaneEdge`）+ 段上的「依赖上游」+ 组内段序链 | **半程**（文字表达，连线待做） |
| §5 泳道可切换：按项目 / 按 Agent | `resolveSwimlane(..., { laneMode })`，视图头栏一键切 | ✅ |
| §5 阻断直接画在图上 | 上游失败/取消 ⇒ 下游 `state='blocked'` + 琥珀色左边框 + 写明被谁挡住 | ✅ |
| §7 泳道图是独立视图，不挤占主界面 | 挂 `#hud-side` 的覆盖层，**默认收起**，入口 = 任务看板头栏『编排』 | ✅ |
| §3 卡片铁律：每个字段都能从后端已有数据推出 | 全部读既有 `TaskResultEnvelope`（+ `WorldState` 只补显示名） | ✅ |
| §4 允许的看板动作（取消/重派/去审批/查看现场） | 本单**不下沉**到泳道段（看板上已有） | 未做 |

**没有新增第二份状态源**：泳道与任务看板读的是**同一台 service 的同一批任务结果信封**
（同一个 `TaskBoardReadPort` 形状、同一个客户端 `createTaskBoardClient`）。

## 2. 数据从哪来（段 = 一条任务）

编排的两份既有契约都以**任务 id 串段**，所以泳道的「段」就是一条任务：

| 契约 | 字段 | 含义 |
|---|---|---|
| 联合调试三段式 / Atlas 派单分段 | `TaskResultEnvelope.segments[]` | 每段一个 `taskId` + `dependsOnTaskId` + `summary` + `status` |
| 工序链「先 A 后 B」 | `TaskResultEnvelope.dependsOn[]` | 任务级前置任务 id |
| 依赖阻断 | `TaskResultEnvelope.blockedBy` | 前置未完成 ⇒ 本条被挡住（含原因摘要） |

**组 = 依赖图的连通分量**（并查集）。只有**至少有一条依赖边**的组才算「多段编排」，
孤立任务不进泳道（它们在任务看板里看）。

**依赖边来源有两处**：信封的 `dependsOn[]`，以及信封 `segments[]` 里段与段之间的 `dependsOnTaskId`。

## 3. 投影规则（`swimlane-catalog.ts`）

1. **段事实只从该段自己的信封读**：改动量 / 验证 / 交付物 / 时间。
   那一批结果里没有这条段的信封 ⇒ 写「未记录 / 证据未取回」，**不写「未运行」**
   （「没跑到」与「没取到证据」是两件事，混起来就是撒谎）。
2. **阻断优先级高于自身相位**：上游 failed / cancelled ⇒ 本段 `blocked`；
   信封自带 `blockedBy` ⇒ 本段 `blocked`，原因取 `blockedBy.summary`。
   「本段自己也 failed」与「被上游挡住」在词表里是两个值，不会混淆。
3. **组内顺序 = 拓扑序**（依赖在前），**不是到达序**：
   取数分 active / done / failed 三批到，到达序会变；用到达序排 ⇒ 同一份数据两次打开次序不同。
   （本单实测踩过：组标题一度随取数批次在「接口与契约定义」与「按契约改调用方」之间跳。）
4. **段事实合并而非先到先得**：一条任务可能先以「别人的依赖端点」出现（只有 id），
   稍后才带着摘要与段状态到达 ⇒ 先到先得会把摘要永久丢掉（同一类坑，已由守卫钉住）。
5. **有界**：每组最多 24 段（超出折叠成「还有 n 段」），最多 12 组；视图每次打开最多翻
   3 个视图 × 2 页。

## 4. 挂载与入口

```
组合根（src/app/main/main-entry.ts）
  └─ mountSwimlane({ port: taskBoard, subscribe: adapter.subscribe }, hudSide)
        ↑ #hud-side：主屏每次重绘都重写 #hud-root，挂里面会被抹掉（与项目抽屉同一纪律）

任务看板头栏『编排』按钮（src/hud/panels/task-board.ts）
  └─ document.dispatchEvent(new CustomEvent('strat:swimlane:toggle'))
        ↑ 泳道是**视图**，不是状态转移 ⇒ core 不该知道「用户想看编排图」
```

## 5. 已知边界（下一刀的清单）

1. **没有真时间轴**：信封的 `TaskResultSegment` 不带段级时间戳（契约在 `packages/task-engine`，
   本轮禁写范围外）⇒ 现在的横轴是**段序**不是时间。段上写的时间是**该段信封自己的**时间。
2. **依赖是文字不是连线**：R2（见 `reports/ui-ab/2026-12-16-swimlane/verdict.md` §5）。
3. **「依赖上游」写裸 id**：R1（同上）—— 应写上游段标题。
4. **活实例上没有多段编排数据**：本机 service 7724 的 202 条信封里 `segments/dependsOn/blockedBy` 全为 0
   ⇒ 泳道在活数据上是诚实的空态。泳道的「有内容」形态目前只在夹具里取证过。
5. **泳道段上没有动作按钮**（去返修 / 重派 / 去审批）：看板上已有，本单没下沉。
