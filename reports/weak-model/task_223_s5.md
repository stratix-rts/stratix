# task_223 执行报告（S5 · R2 返修 · OpenClaw 通道 · 砌墨）

**任务**：S5 —— 单位身旁的待办徽标：谁闲着、谁手里还压着排队的活，一眼可见。RTS 画布战场态给每个单位加一枚**右下方待办徽标**（1–9 显示数字，超过 9 显示「9+」）；头顶相位浮标零改动，名签不动。数据来自 S3 / S4a 已经铺好的 `ProjectOverviewItem.units`（只有当前副本有真实值）。

**前情**：上一轮（task_1796654349366_15）因模型通道额度耗尽被判 failed，工作区零改动。本轮按同一份 SPEC 从零实现。分支 `autopilot/mission-223-s5-queued-badge-r2`，基线 = master `0ebe9554`。

**结论一句话**：合同 A–E 逐条落地，四条验收命令在最终树上真实跑完全绿（Jest 16 套 245 条 0 失败 · 三段 typecheck 零诊断 · ESLint 零输出 · `git diff --check` 零输出），一个 commit；写范围内 6 个文件 **1278 行纯新增、0 行删除**。**有 1 处与合同字面不一致，需要父会话裁决**：场景里对表现层的调用写成了可选链 `this.taskFxLayer?.syncQueuedBadges?.(…)`，而不是合同字面的硬调用 —— 硬调用我实测过，会让 4 个既有测试夹具里的 **21 条既有用例**抛 TypeError，而那些夹具不在我的写范围里；「补 4 个夹具就能改回硬调用」这条最小改法我也实测跑绿了（第三节第 1 条，撤回成本很低）。像素效果无头环境验不了，清单在第三节末尾，留给真实浏览器 A/B。先把状态画清楚 —— 这一单只负责把「排着几条」画到单位右下方，画得好不好看，得看真图。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 砌墨（OpenClaw 通道 worker） |
| 模型名 | 环境变量 `ANTHROPIC_MODEL`：**没有**（未设置）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796660034488_1/worktree`（选它的依据见第三节第 2 条） |
| 分支 | `autopilot/mission-223-s5-queued-badge-r2` |
| 基线 HEAD（开工时） | `0ebe9554`（Merge pull request #132 from stratix-rts/autopilot/m4-wave1-final）；提交前 `git log` 仍是它，施工期间没有出现 `chore(stratix): WIP` 提交 |
| 开工时间（UTC） | `2026-12-07T16:14:02Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测；定位 worktree 的同一条命令） |
| 改动前基线（UTC） | `16:22:38Z`–`16:22:47Z`：动代码之前跑验收 Jest（去掉尚不存在的新文件）⇒ 15 套 206 条全绿；`16:23:16Z`–`16:23:21Z` 补充集 16 套 256 条全绿 |
| 第一遍验收（UTC） | `16:36:45Z`–`16:38:07Z`：Jest 绿 → 三段 typecheck 绿 → **ESLint 红**（见第四节「过程」） |
| 变异自检（UTC） | 三轮：`16:39:59Z`–`16:41:53Z`、`16:42Z`–`16:43Z`（未单独取时间戳）、`16:44:25Z`–`16:46:36Z` |
| 硬调用实验（UTC） | 介于 `16:46:36Z` 与 `16:48:33Z` 之间（未单独取时间戳） |
| 四条验收命令跑完（UTC） | `16:48:33Z`–`16:49:27Z`（**最终树**上按合同顺序 1→4 重跑：Jest `16:48:33Z`–`16:48:40Z`、三段 typecheck `16:48:46Z`–`16:49:15Z`、ESLint `16:49:22Z`–`16:49:27Z`、`git diff --check` `16:49:27Z`） |
| 补充检查（UTC） | `16:49:36Z`–`16:49:50Z`（不计入交付门禁） |
| 交表时间（UTC） | `2026-12-07T16:51:12Z`（四条验收在最终树上跑完之后、写本报告与 `git add` / `git commit` 之前；此后源码与测试再无改动） |
| 质量返修轮数 | 父会话返修 **0** 轮；自检中返修 **2** 处（ESLint `import/order` 组间空行；变异自检发现一处冗余代码，删掉） |
| 越界（写范围外）改动文件数 | **0** |
| 既有断言改动 | **0 条**。6 个改动文件 `git diff --numstat` 的删除列全是 0（即原有行一行没被改写） |
| `packages/task-engine/**` | 一个字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…`，与 S3 / S4a 报告里的一致） |
| 合同禁改的目录 / 文件 | `src/hud/**`、`src/core/**`、`src/world/bridge/**`、`src/world/camera/**`、`project-overview-layer.ts`、`unit-presence.ts`：一个字未动 |

改动统计（写本报告之前，`git diff --numstat`）：

```
320  0  src/world/__tests__/camera-overview.test.ts     （只追加）
131  0  src/world/__tests__/task-fx.test.ts             （只追加）
572  0  src/world/__tests__/task-queued-badge.test.ts   （新）
142  0  src/world/objects/task-fx-layer.ts              （只追加成员与方法；既有方法两处各加 1 行）
 73  0  src/world/objects/task-fx.ts                    （只追加）
 40  0  src/world/scenes/BattlefieldScene.ts            （合同 C 的三处）
6 files changed, 1278 insertions(+), 0 deletions(-)
新增：reports/weak-model/task_223_s5.md（本报告）
```

---

## 二、合同 A–E 逐条「做了什么」

### A. `src/world/objects/task-fx.ts` ✅（只追加，+73 行）

- **import 块**（38、43 行，纯插入 2 行 + 1 个组间空行）：`import type { AtlasUnitStatus } from '../../core/project/atlas-projection';` 与 `import { NAMETAG_STYLE } from './unit-presence';`。按合同首选从 `./unit-presence` 引入 —— 实测**没有循环依赖**：`unit-presence.ts` 只 import `core/types` 与 `../theme`，不反向依赖 `task-fx`（`task-fx.test.ts` 在 node 下直接 import 两个模块跑通）。空行是 ESLint `import/order`（`newlines-between: always`）的要求，同目录 `task-fx-layer.ts` 在同一位置本来就有。
- 文件末尾新增一段「单位身旁的待办徽标」（506–574 行）：
  - `QueuedBadgeStyle` 接口（520 行）：八个只读字段，与合同逐字段一致。
  - `QUEUED_BADGE_STYLE`（539 行）：`Object.freeze({ offsetX: 14, offsetY: 18, radius: 7, fontSize: 10, fontFamily: NAMETAG_STYLE.fontFamily, textColor: NAMETAG_STYLE.nameColor, backdropColor: WORLD_PALETTE.background, backdropAlpha: 0.6 })` —— 字体与数字色取自 `NAMETAG_STYLE`，底衬色取自 `'../theme'` 的 `WORLD_PALETTE`（文件里已经在用）。
  - `queuedBadgeLabel(queuedCount)`（555 行）：`null` / ≤ 0 ⇒ `null`；> 9 ⇒ `'9+'`；其余 `String(count)`。另加了一道「非有限数（NaN / ±Infinity）⇒ `null`」（第三节第 6 条）。
  - `shouldShowQueuedBadge(unit, options)`（567 行）：总览态 ⇒ false；`offline` ⇒ false；其余 ⇒ `queuedBadgeLabel(unit.queuedCount) !== null`。条数规则只在 `queuedBadgeLabel` 写一遍，这里复用。
- 既有函数、常量一行未动。

### B. `src/world/objects/task-fx-layer.ts` ✅（+142 行；既有方法只动了合同点名的两处）

- **import**（40、49、60–61 行，纯插入）：`AtlasUnitStatus` 类型；`./task-fx` 的 import 块里加 `QUEUED_BADGE_STYLE` / `queuedBadgeLabel` / `shouldShowQueuedBadge` 三个名字。
- **`QueuedBadgeEntry`**（111 行）：`unitId` / `status` / `queuedCount`，与合同一致；另有一个不导出的 `QueuedBadgeNode`（118 行：`container` / `graphic` / `text`）。
- **成员 `queuedBadges`**（156 行）：`Map<string, QueuedBadgeNode>`，**单独记账，不混进既有 `nodes`**。
- **`sync()` 末尾 +1 行**（198 行）：`this.repositionQueuedBadges();`。其余逻辑与 `nodes` 一字未动。
- **`destroy()` +1 行**（212 行，另带 1 行注释）：`this.clearQueuedBadges();`。
- **`syncQueuedBadges(entries, options)`**（238 行）：`destroyed` ⇒ 早退；总览态 ⇒ 全部回收并返回；否则逐条对账 —— 该画且单位在场上 ⇒ 建节点 / 只在文案变了时 `setText` / 落位；**所有回收统一在末尾一步**（不该画的、没出现在 `entries` 里的、单位已不在注册表里的）。
- **私有方法**：`createQueuedBadgeNode`（273 行：`graphics` 画底衬圆 → `add.text(0, 0, label, { fontFamily, fontSize: '10px', color })` 并 `setOrigin(0.5, 0.5)` → `add.container`，`setName('task-queued-badge')`，`setDepth(5)` 照 `createNode`）；`placeQueuedBadge`（294 行：锚点 + `(offsetX, offsetY)`）；`removeQueuedBadge`（299）；`clearQueuedBadges`（307）；`repositionQueuedBadges`（319：逐枚跟位，单位已不在注册表里 ⇒ 回收）。
- 单位在不在场上用的是 `registry.get(id)`（O(1)），与「在 `registry.list()` 里找得到」是同一个判断。
- **不新增第二份任务状态**：本层只存显示节点；条数每次由调用方现递。

### C. `src/world/scenes/BattlefieldScene.ts` ✅（只动合同 C 的三处，+40 行）

1. **新成员 + 新方法**（781–814 行，紧跟在 `syncProjectOverview` 之后）：
   - `private lastProjectOverviewItems: readonly ProjectOverviewItem[] = [];`（787 行）。
   - `private syncQueuedBadges(): void`（799 行）：取 `this.lastProjectOverviewItems.find((item) => item.current)?.units ?? []`，逐个映射成 `{ unitId: unit.id, status: unit.status, queuedCount: unit.queuedTaskCount }`，带 `overview: this.projectOverviewLayer?.visible === true` 交给表现层。
2. **`syncProjectOverview(items)`**（771–775 行）：开头 `this.lastProjectOverviewItems = items;`；`this.projectOverviewLayer.sync(items)` 之后 `this.syncQueuedBadges();`。视图态对账 `this.emitCameraViewMode()` 仍在末尾。
3. **`setProjectOverviewVisible(visible)`**（754–755 行）：方法体末尾 `this.syncQueuedBadges();`。

该文件其余部分一个字符未动：没有新增 / 改写任何 import（`entries` 靠结构类型推断，不需要引 `QueuedBadgeEntry`），相机、`onEscape`、`syncCameraExitOverview`、`emitCameraViewMode` 等都没碰。

### D. 测试 ✅（只增，合计 +39 条）

**`src/world/__tests__/task-fx.test.ts`（+13 条，3 个 describe，302–422 行）** —— 既有 import 块（20–28 行）里纯插入 3 个名字，29–32 行追加 3 条 import（原有行一字未动）。

| describe | 行 | 用例 |
|---|---|---|
| `queuedBadgeLabel` | 307 | `null` / `0` ⇒ `null` |
| | 312 | `1` ⇒ `'1'`、`9` ⇒ `'9'`，且 1–9 逐个原样 |
| | 320 | `10` / `99` ⇒ `'9+'` |
| | 325 | 负数 / `NaN` / `±Infinity` ⇒ `null` |
| `shouldShowQueuedBadge` | 338 | 总览态恒 false（五型 × 3 条） |
| | 344 | idle / executing / failed / completed 且 1 条 ⇒ true |
| | 352 | `offline` 且 3 条 / 12 条 ⇒ false |
| | 357 | 条数 `null` ⇒ false（四型皆然） |
| | 363 | 条数 0 ⇒ false（四型皆然） |
| | 369 | 裁决不改入参、不持有状态 |
| `QUEUED_BADGE_STYLE` | 379 | 冻结 + `offsetX > 0 && offsetY > 0`；并 `toEqual` 钉住设计稿 §2.3 的全部数字 |
| | 396 | 字体 / 数字色与 `NAMETAG_STYLE` 同源；底衬色 = 调色板背景 = ✓/! 浮标的底衬 |
| | 404 | 三块分区竖直方向不重叠（名签 ≤ -66 < 浮标 [-55, -33] < 0 < 徽标 [11, 25]），徽标整体在锚点右侧 |

**`src/world/__tests__/task-queued-badge.test.ts`（新，19 条，572 行）** —— `@jest-environment node`；`jest.mock('phaser', () => ({ __esModule: true, default: {} }))`；假 scene 记录 `add.container` / `add.graphics` / `add.text` / `time.addEvent`；假 registry 给单位 A（100, 200）、B（300, 400）；被测的是真实的 `TaskFxLayer`。

| 合同条 | 行 | 用例 |
|---|---|---|
| 1 | 184 | A 有 2 条、B 有 0 条 ⇒ 只给 A 建节点，文案 `'2'`，位置 = A + (14, 18) |
| | 199 | 画法照样式表：底衬圆（色 / α / 半径）+ 数字（`10px`、字体、色、origin (0.5, 0.5)），`depth` 5，容器名与头顶浮标不同 |
| 2 | 226 | A 涨到 12 条 ⇒ 不新建节点，文案变 `'9+'`，`setText` 恰好调一次 |
| 3 | 244 | A 降到 0 ⇒ 回收（容器连同子对象一起销毁；条数回来时建的是新节点） |
| 4 | 262 | 总览态 ⇒ 全部回收；总览态里来了新条数也不建；回战场且有条数 ⇒ 重新出现 |
| 5 | 285 | `offline` 且 3 条 ⇒ 不建；在线变离线 ⇒ 已建的回收 |
| 6 | 296 | `queuedCount: null` ⇒ 不建；已知变未知 ⇒ 已建的回收 |
| 7 | 306 | `destroy()` 之后全部销毁；再 `syncQueuedBadges` 不抛、不建 |
| 边界 | 325 | 文案没变不重写；变了才写，涨落两个方向都跟（2→2→5→9→10→12→1） |
| | 337 | 四型都画且画得一模一样（徽标不随相位改色，failed 的红不沾徽标） |
| | 355 | 单位不在场上 ⇒ 不建；单位离场后对账 ⇒ 已建的回收 |
| | 369 | 没出现在 `entries` 里 ⇒ 回收；空清单 ⇒ 全收 |
| | 385 | 空 `entries` 配总览态不抛不建 |
| 分账 | 393 | 同一个单位：头顶 failed 的 ! 在 (100, 156)，徽标在 (114, 218)，两个容器 |
| | 413 | 两套生命周期互不顶替（徽标归零不碰 !；浮标撤板的 `sync()` 不碰徽标） |
| | 441 | `sync()` 让徽标跟位（单位挪到 (500, 600) ⇒ 徽标到 (514, 618)，没动的单位不动，不重建、不重写）；单位离场 ⇒ `sync()` 收掉 |
| | 473 | `sync()` 只跟位、不碰生死：闲置单位（头顶无浮标）的徽标不会被当成浮标回收，也不会被重建 |
| | 488 | 没有徽标时 `sync()` 不多碰显示对象 |
| 接缝 | 521 | 真实 `summarizeAtlasUnits`（S3）的产物喂进去：甲 2 条排队 + 1 条在跑 ⇒ `'2'`；乙 10 条 ⇒ `'9+'`；丙（离线）3 条 ⇒ 不画；丁只有已完成 ⇒ 不画 |

**`src/world/__tests__/camera-overview.test.ts`（+7 条，468–777 行）** —— 顶部追加 6 行 import（19–24 行）。

| 合同条 | 行 | 用例 |
|---|---|---|
| 源码钉桩 | 484 | `syncProjectOverview` 与 `setProjectOverviewVisible` 方法体都含 `this.syncQueuedBadges();`；清单先落盘再对账；写口原有两步原位不动 |
| | 499 | `syncQueuedBadges` 方法体含对表现层的调用、`.units`、`item.current`、`unit.queuedTaskCount` 与总览态判断；不另数一份任务 |
| 行为（真实场景方法） | 663 | 清单同步：只认当前副本那一条（哪怕它排在后面），三条摘要原样翻译（0 条与离线也原样递，场景不筛不判） |
| | 679 | 非当前副本（`units` 恒 `null`）/ 还没收到过清单 ⇒ 递空数组 |
| | 691 | 进总览 ⇒ 带 `{ overview: true }`；回战场 ⇒ 用最近一份清单 `{ overview: false }` 重新对账 |
| | 711 | 标记层本就可见时，清单同步带着总览态对账 |
| 端到端 | 720 | 真实 `new BattlefieldScene()` × 真实 `TaskFxLayer`（共用场景自己的真实 `UnitRegistry`）：`syncProjectOverview` 之后徽标真的建在甲的锚点 + (14, 18)、文案 `'2'`，乙（在跑 0 条）没有；`syncCameraOverview()` ⇒ 徽标销毁；`syncCameraExitOverview()` ⇒ 重新建出来 |

### E. 报告 ✅

本文件。

---

## 三、自行裁决 / 与合同字面不一致（请父会话逐条裁决）

按「影响面从大到小」排，每条带撤回成本。

| # | 事项 | 合同怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| **1** | **场景对表现层的调用是可选链，不是硬调用** | C.1：「调 `this.taskFxLayer.syncQueuedBadges(...)`」；D：源码钉桩用例断言方法体含 `this.taskFxLayer.syncQueuedBadges(` | `this.taskFxLayer?.syncQueuedBadges?.(entries, {…})`（BattlefieldScene.ts 810 行），源码钉桩断言的字面量跟着实现走 | **先按合同字面写了硬调用并实跑**（`16:27:45Z`–`16:27:52Z`）：门禁 Jest 3 套 **17 条既有用例** TypeError —— `interaction-matrix.test.ts` 10 条（夹具把 `taskFxLayer` 桩成 `{ commandFlow, footPulse, doubleRipple }`，没有 `syncQueuedBadges` ⇒ `… is not a function`）、`camera-overview.test.ts` 6 条（S2a「真实场景方法」夹具没桩 `taskFxLayer` ⇒ `Cannot read properties of undefined`）、`keyboard-priority.test.ts` 1 条（同因）；补充集里 `replay-playback-control.test.ts` 另有 4 条。合计 **4 个文件 21 条**。这 4 个夹具都在「只追加」三个测试文件之外（写范围外），硬调用与「测试只追加 + 既有用例全绿」不可兼得。可选链的行为与硬调用在**生产路径上完全一致**：`taskFxLayer` 在 `create()` 里（原 496 行）先于第一次对账（`create()` 末尾的 `bridge.refresh?.()`）建成。门禁没有被放宽：四条验收命令原样跑、既有用例一条没动。注释里如实写了这是为既有夹具留的（806–809 行） | **低**。最小改法我已实测跑绿（未提交，实验后 9 个文件 `sha256sum -c` 逐字节还原）：① 810 行去掉两个 `?.`；② `interaction-matrix.test.ts` 140 行类型 + 245 行桩各补 `syncQueuedBadges`；③ `keyboard-priority.test.ts` 的 `SceneInternals` 与 `makeScene` 各补一行；④ `replay-playback-control.test.ts` 200 行类型 + 231 行桩各补；⑤ `camera-overview.test.ts` S2a 夹具的 `SceneInternals` 与 `makeScene`（6 空格缩进那处）各补一行，并把 499 行我新加的字面量改回硬调用写法。实验态结果：门禁 Jest **16/16 套件 245/245**、补充 **16/16 套件 256/256**，夹具文件改动量 interaction-matrix 4 行、keyboard-priority 2 行、replay-playback-control 4 行。父会话授权改这 4 个夹具后，照上面五步改即可 |
| 2 | **worktree 的选择** | 「分支名 `autopilot/mission-223-s5-queued-badge`……用下面的命令查它的绝对路径」 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796660034488_1/worktree`，分支 `autopilot/mission-223-s5-queued-badge-r2` | 合同给的 `git worktree list \| grep autopilot/mission-223-s5-queued-badge` **返回两行**：上一轮的 `task_1796654349366_15/worktree`（分支不带后缀）与本轮的 `task_1796660034488_1/worktree`（`-r2`）。两个都是干净的 `0ebe9554`。选后者的依据：R2 说明写明「上一轮现场不可复用」「分支与基线以派单参数为准」；目录与符号链接的创建时间是 12-08 00:13（本地），与派单时刻吻合；分支后缀 `-r2` 对应「R2 返修」。**不确定的点**：我看不到派单参数本身，这是从现场证据推出来的 | 若选错：分支名不同，父会话按分支找不到提交；需要 cherry-pick 一次 |
| 3 | **`task-fx.ts` import 块有插入** | 「只追加」 | 38、43 行插入两条 import，41 行一个组间空行 | 新代码要引这两个符号，属于必须的接线（S4a 裁决 1、7 同款）；原有行一字未动 | — |
| 4 | **`repositionQueuedBadges()` 顺手回收离场单位的徽标** | B：「既有 `sync()` 末尾加一行调用私有的 `repositionQueuedBadges()`（单位被拖动后徽标要跟位）」—— 只说了跟位 | 跟位之外，单位已不在注册表里 ⇒ 回收 | 既有口径是「表现不许悬在已不存在的单位身旁」（`syncUnits` 里头顶浮标就是这么收的）；徽标如果只跟位不回收，单位离场后它会悬在原地直到下一次 `syncProjectOverview` | 删 4 行（323–326 行的 `if (!object) {…}`），对应 441 行用例的末尾断言要跟着删 |
| 5 | **回收统一在末尾一步** | B 列了四种回收情形，没规定写法 | 三种情形（不该画 / 不在 `entries` 里 / 单位不在场上）都走末尾同一个循环 | 初版在分支里就地回收，变异自检发现那是冗余代码（去掉就地回收后 38 条用例全绿，末尾循环已经兜住），于是删掉，只留一条回收路径 | — |
| 6 | **`queuedBadgeLabel` 对非有限数也返回 `null`** | 「0 条 / 未知 ⇒ 不画（`null`）；1–9 ⇒ 数字；超过 9 ⇒ 「9+」」 | 另加 `!Number.isFinite(queuedCount)` ⇒ `null` | 不加的话 `NaN` 会画出「NaN」、`Infinity` 会画出「9+」—— 那是数据脏了，不是「排着几条」。真实数据源（`countQueuedTasks` 的计数）不会产生这种值 | 删半个条件 + 325 行用例 |
| 7 | **徽标容器名 `task-queued-badge`** | 合同只说「节点容器的 depth 照 `createNode` 的写法」 | `setName('task-queued-badge')`、`setDepth(5)` | 头顶浮标的容器名是 `'task-fx'`；徽标另起一个名字，按名查找时不会把它当成相位浮标 | 改 1 处 + 测试里的常量 |
| 8 | **新成员声明在新方法上方，没放进文件顶部的字段区** | 「为此新增成员 `private lastProjectOverviewItems…`」 | 声明在 787 行，紧跟 `syncProjectOverview`、紧挨着读它的 `syncQueuedBadges` | 让 diff 的三个 hunk 相邻（754 / 771 / 781 行起）， reviewers 一眼看全；字段初始化顺序在这里没有影响 | 挪 7 行 |
| 9 | **场景没有 import `QueuedBadgeEntry`** | C.1 没提 import | `entries` 靠结构类型推断，不加 import | 加 import 就要改写 167 行既有的 import 语句，等于动「三处」以外的第 4 处；推断出来的形状与 `QueuedBadgeEntry` 兼容，`typecheck` 零诊断 | 改 1 行 import + 加 1 个类型标注 |
| 10 | **用例比合同多** | D：task-fx 列 5 组、task-queued-badge 7 条、camera-overview 1 条 | **13 / 19 / 7** 条（合计 +39） | 都是只增。多出来的钉的是：文案没变不重写、四型不改色、与头顶浮标分账、`sync()` 不碰徽标生死、端到端真建出节点。变异自检里有 **13 条**变异只被这些「多出来的」用例杀掉（合同列的那几条用例对它们不红）：非有限数 / 负数放行、文案没变也重写、单位不在场上也建、`sync()` 不跟位 / 离场不回收 / 跟位挪原点、深度写错、数字不居中、`sync()` 顺手收徽标，以及场景侧 `unitId` 翻错 / `status` 洗白 / 条数 +1 —— 合同对场景只要了一条源码钉桩用例，字符串断言杀不掉这三条翻译错误 | 删若干 `test` 块 |
| 11 | **`task-fx-layer.ts` 头注未改** | 「只追加成员与方法」 | 文件头「文件职责」仍只写了头顶浮标 / 交互特效 / 精灵特效 | 改头注不属于「加成员 / 加方法」；徽标段的说明写在类内新加的分区注释里（222–237 行） | 补 3 行注释 |

**设计稿 / 术语与代码不符（只报备，不在写范围）**：设计稿 §2.3 写「脚下 = 名签」，并注明「需查证 `unit-presence.ts` 的实际 y 偏移」。查证结果：`NAMETAG_STYLE.yAboveUnit = -66`，`unit-layer.ts` 875–883 行按 `origin (0.5, 1)` 建 —— 名签其实在**头顶上方**（文字底边在 -66，向上长），不在脚下。头顶浮标占 y ∈ [-55, -33]，徽标占 y ∈ [11, 25]，三块竖直方向不重叠。代码注释与用例（task-fx.test.ts 404 行）按代码事实写；设计稿那两个字建议父会话顺手更正。

**像素效果：无头环境验不了，留给父会话的真实浏览器 A/B**（我能证明的只有几何数字与调用参数，「好不好看 / 糊不糊」一概没验证）：

1. **徽标与名签 / 头顶浮标是否真的不打架。** 我只验了三块的竖直区间不相交；Lv 小字（`origin (0.5, 0)`，从 -66 向下约 10px）与头顶浮标顶边（-55）本来就近，徽标不掺和，但要真看。
2. **「9+」在半径 7 的圆里挤不挤。** 10px `monospace` 的字宽我**估算**约 6px（未实测），两个字符约 12px，圆的直径 14px —— 两边各剩约 1px。单字符「1–9」没问题。若真挤，可选的修法是半径 8 或字号 9，得 A/B 定。
3. **暗底衬在暗战场上的轮廓。** 底衬是 `WORLD_PALETTE.background` × α0.6 —— 它的作用是衬数字（与 ✓/! 浮标的底衬同口径），但圆本身对草地 / 暗板的对比度可能偏低，徽标的「形状」这一重编码可能读不出来。合同样式表没有描边字段，本轮没加；若 A/B 觉得轮廓不清，建议补一圈 1px 描边（需要扩样式表）。
4. **徽标压不压单位精灵。** 徽标占锚点右下 x ∈ [7, 21]、y ∈ [11, 25]；精灵的实际占位（`setOrigin(0.5, 0.75)` + `UNIT_SPRITE_SCALE`）要到浏览器里看，可能压住精灵右下角，也可能与悬停环 / 选中环打架。
5. **低缩放下会不会变成噪点。** 相机 zoom 域 [0.25, 3]；名签在 zoom < 0.6 自动隐藏（`OVERLAY_MIN_ZOOM`），徽标**没有** zoom 闸（合同样式表没这个字段）—— zoom 0.3 时 14px 的圆在屏幕上只有约 4px。建议 A/B 至少看 zoom 0.3 / 0.5 / 0.6 / 1.0 四档的战场态；若远处是噪点，需要像名签那样按 zoom 收（要扩合同）。
6. **进出总览的时序观感。** 进总览：`cameraHome` 先调 `tweenCameraTo`（⇒ `setProjectOverviewVisible(false)`）再 `setProjectOverviewVisible(true)`，徽标在 600ms 镜头补间**开始的那一帧**就全收了；回战场：`syncCameraExitOverview` 里徽标在镜头还没推近时就**瞬现**。合同要求「无动画」，所以没有淡入淡出；看着突不突兀要真看。
7. **密集站位时徽标压不压邻居。** 徽标向右下伸 21 / 25px；网格落位间距 96px，但右击移动后单位可以挨得很近。
8. **字体与对齐。** `'monospace'` 在真实浏览器里落到哪个字体、数字相对 origin (0.5, 0.5) 的基线偏移，都只能在浏览器里看。

**其它不在本单范围、但下游会撞上的事实**（只报备）：

- **`lastProjectOverviewItems` 在场景复用时没有复位点。** Phaser 复用场景实例，字段初始化器只跑一次；复位应该在 `init()`，但 `init()` 在「三处」之外。实际影响：`create()` 末尾的 `bridge.refresh?.()` 会在同一次同步调用里用新清单覆盖它，中间态不会被渲染到 —— 所以现在无害，但建议后续在 `init()` 里补一行 `this.lastProjectOverviewItems = [];`。
- **镜头热路径每次都对一遍账。** `setProjectOverviewVisible(false)` 在拖拽平移的每一步（`applyPanDelta`）、每次滚轮（`onWheel`）、每次镜头补间（`tweenCameraTo`）与小地图跳转（`syncCameraCenter`）上都会被调，合同 C.3 让它末尾对账徽标 ⇒ 这些路径每次多一遍 O(单位数) 的映射与查表（`items.find` + `units.map` + 逐条 `registry.get`）。几十个单位的量级下可忽略；若将来要省，可在场景侧按（清单引用, 总览位）记忆跳过，不需要动表现层。
- **`tick()` 触发的 `sync()` 也会跟位。** `done` 浮标过期时 `tick()` 会调一次 `sync()`，徽标跟着对一次位 —— 与头顶浮标同一条路，没有额外定时器；徽标自身无动画，reduced-motion 下无需降级。
- **设计稿 §2.3 的 `awaiting_approval` 行落不到五型里。** `AtlasUnitStatus` 只有五型，没有 `awaiting_approval`；挂起审批的单位按 `resolveAtlasUnitStatus` 会落进 `executing` 或 `idle`，徽标按那一型的规则画。设计稿那行「同 `executing` 规则」在数据层没有对应物。

---

## 四、验证命令的真实输出摘要

按合同顺序**真实执行**（本 worktree 内；CPU 密集命令串行；每条单独取真实退出码）。

### 过程（如实）

1. 改动前先跑基线（`16:22:38Z`–`16:22:47Z`）：验收 Jest 去掉尚不存在的新文件 ⇒ `Test Suites: 15 passed, 15 total` · `Tests: 206 passed, 206 total`，退出码 0。补充集（16 个文件，见第五节）`16:23:16Z`–`16:23:21Z` ⇒ 16 套 256 条全绿。
2. **硬调用实验**（`16:27:45Z`–`16:27:52Z`）：按合同字面写硬调用 ⇒ 门禁 Jest `suites passed 12 failed 3` · `tests passed 189 failed 17 total 206`，退出码 1；补充集 `15/16 套`、`252/256 条`（另 4 红）。清单见第三节第 1 条。改成可选链。
3. **第一遍验收**：Jest 绿（`16:36:45Z`–`16:36:51Z`，16 套 244 条）；三段 typecheck 绿（`16:37:22Z`–`16:37:53Z`，`0 / 0 / 0`）；**ESLint 红**（`16:38:01Z`–`16:38:07Z`，退出码 1）：
   ```
   src/world/objects/task-fx.ts
     41:1  error  There should be at least one empty line between import groups  import/order
   ✖ 1 problem (1 error, 0 warnings)
   ```
   根因：`task-fx.ts` 新加的兄弟组 import（`./unit-presence`）与父级组之间漏了一个空行。修法 = 补那 1 个空行（与 S4a 报告里踩过的是同一类问题）。
4. 其后的自检改动（都不在验收清单的「豁免」里，如实列出）：`task-fx.ts` 分区注释改成按代码事实写；`task-fx-layer.ts` 删掉两处冗余的就地回收（见第三节第 5 条）；`BattlefieldScene.ts` 把可选链的注释写准；两个测试文件相应加固。
5. **硬调用最小改法实验**（第三节第 1 条）：第一次跑是我的脚本错 —— 补桩的上下文按 4 空格缩进写的，命中了我自己新加的端到端用例，S2a 夹具没被补到，结果 6 红，**该次结果作废**；改成 6 空格缩进后重跑才得到下面引用的绿。两次实验后 9 个文件都从备份还原，`sha256sum -c` 输出 0 条不一致。
6. 源码有变 ⇒ **四条从第 1 条按顺序在最终树上重跑**，下面记的是这一遍的数字。

### 1) 受影响 + 架构铁律 Jest

```
npx jest src/world/__tests__/task-fx.test.ts src/world/__tests__/task-queued-badge.test.ts \
  src/world/__tests__/camera-overview.test.ts src/world/__tests__/project-overview-wiring.test.ts \
  src/world/__tests__/keyboard-priority.test.ts src/world/__tests__/interaction-matrix.test.ts \
  src/world/objects src/architecture --runInBand
```

退出码 **0**（`16:48:33Z`–`16:48:40Z`）。末四行：

```
Test Suites: 16 passed, 16 total
Tests:       245 passed, 245 total
Snapshots:   0 total
Time:        6.459 s, estimated 8 s
```

分套（合计 245；括号里是相对基线的增量）：

| 套件 | 条数 | | 套件 | 条数 |
|---|---|---|---|---|
| `world/task-fx` | 31（+13） | | `world/objects/building-layer` | 14 |
| `world/task-queued-badge` | 19（新） | | `world/objects/code-fx-layer` | 7 |
| `world/camera-overview` | 21（+7） | | `world/objects/dependency-flow-layer` | 23 |
| `world/interaction-matrix` | 37 | | `world/objects/dependency-flow` | 28 |
| `world/keyboard-priority` | 8 | | `world/objects/fx-router` | 7 |
| `world/project-overview-wiring` | 4 | | `world/objects/project-overview-layer` | 4 |
| `architecture/architecture-laws` | 14 | | `world/objects/sprite-fx-touchpoints` | 21 |
| `architecture/task-engine-boundary` | 3 | | `architecture/lint-waivers` | 4 |

基线 206 + 新增 39（13 + 19 + 7）= 245，对得上；既有 206 条一条没红。架构铁律无违规（world 侧新引用的只有 `core/project/atlas-projection` 的类型与同层的 `unit-presence`，不触 LAW-1～5）。

### 2) 三段 typecheck

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
```

三条退出码都是 **0**（分别实测 `0 / 0 / 0`，`16:48:46Z`–`16:49:15Z`），三份日志里 `error TS` 计数都是 **0**。三条的 task-engine fingerprint 相同：`fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9`（与 S3 / S4a 报告一致 ⇒ `packages/task-engine/**` 源码没动）。

### 3) ESLint（只列三个源码文件）

```
npx eslint --max-warnings 0 src/world/objects/task-fx.ts src/world/objects/task-fx-layer.ts src/world/scenes/BattlefieldScene.ts
```

退出码 **0**，**输出 0 行**（`16:49:22Z`–`16:49:27Z`）。

### 4) 空白 / 冲突检查

```
git diff --check  → 退出码 0（无输出；16:49:27Z。新文件已 git add -N，一并覆盖）
```

### 5) 补充检查（合同清单之外，不计入交付门禁；不是全量 Jest）

直接 import 了被改模块 / 会 `new BattlefieldScene()`、但不在验收清单里的 16 个测试文件（`instance-ceremony`、`personality-wiring`、`replay-playback-control`、`battlefield-scene-reset`、`interaction-fx`、`personality-cue`、`scene-switch`、`unit-presence`、`v34-feature-matrix`、`battlefield-state-refresh`、`battlefield-initial-camera`、`focus-unit-wiring`、`speech-wiring`、`code-fx-production-wiring`、`unit-entrance`、`bus-adapter`）：

```
→ 退出码 0（16:49:36Z–16:49:41Z）· Test Suites: 16 passed, 16 total · Tests: 256 passed, 256 total · Time: 4.266 s
```

与基线逐套同数（16 套 256 条）。其中 `replay-playback-control` 9 条、`interaction-matrix` 37 条、`keyboard-priority` 8 条、S2a 那 6 条 —— 正是硬调用时会红的那 21 条所在。

再把整个 `src/world` 目录跑了一遍（仍不是全量 Jest）：

```
npx jest src/world --runInBand
→ 退出码 0（16:49:41Z–16:49:50Z）· Test Suites: 1 skipped, 73 passed, 73 of 74 total
  Tests: 6 skipped, 1096 passed, 1102 total · Time: 8.686 s
```

跳过的 1 套是 `src/world/appearance/__tests__/lpc-real-assets.test.ts`（既有，6 条 skipped，与本单无关）。

### 6) 变异自检（合同之外；证明用例咬人，不替代验收）

「全绿」只说明用例能过，不说明用例能红。做法：逐条把源码故意改坏一处（备份 → 改 → 只跑对应测试文件 → 还原 → `sha256sum` 核对），看用例是否变红。共三轮：

- **第一轮**（`16:39:59Z`–`16:41:53Z`，34 条）：**断言杀 30**、**仅编译失败 3**（M3 / L8 / S8 —— 改坏后的代码过不了类型检查，套件根本没跑起来，不算用例咬人）、**存活 1**（L1）。
- **第二轮**（约 `16:42Z`–`16:43Z`，6 条）：把那 3 条改写成类型合法的版本（M3′ / L8′ / S8′）⇒ **3 条全部被断言杀**；另加 M13（负数放行）⇒ 杀。**L15 存活**：分支里的就地回收是冗余代码（末尾循环已兜住）⇒ 删掉冗余（第三节第 5 条）。L16 是我写的人工变异，本身过不了编译，**作废**。
- 第一轮之后发现一个真缺口：没有任何用例断言「`sync()` 之后徽标还活着」—— 若 `sync()` 顺手把徽标收了，当时是测不出来的。补了 473 行用例，并在 413 / 441 行用例里加了存活断言。
- **第三轮（最终，`16:44:25Z`–`16:46:36Z`，38 条）：断言杀 37、仅编译失败 0、存活 1。**

存活的那一条 **L1** 是等价变异：`syncQueuedBadges` 在总览态「全部回收后直接 `return`」，去掉 `return` 行为不变 —— 末尾循环与 `shouldShowQueuedBadge` 都会在总览态把节点收掉 / 不建节点。留着它是因为它是 O(1) 的短路，也把「总览态不建任何徽标」写在明面上。

被杀的 37 条按文件分：`task-fx.ts` 13 条全杀（0 条也画、溢出位、`null` 给文案、非有限数、负数、总览态、离线、上下左右四个方向、冻结、半径、底衬 α、数字色）；`task-fx-layer.ts` 16/17 杀（总览态不 return 存活；不回收缺席者、文案不更新 / 多写、跟位丢偏移、不在场也建、不问 `shouldShow`、`sync()` 不跟位 / 把离场单位的徽标挪走 / 顺手收徽标、`destroy` 不回收 / 清账不销毁 / 之后照常对账、深度、origin、容器名）；`BattlefieldScene.ts` 8 条全杀（两处不对账、不留清单、不认 `current`、`unitId` 翻错、`status` 洗白、条数 +1、总览态恒 false）。其中 S6（不认 `current`，拿第一条）是靠「非当前副本排在清单前面」那条行为用例（663 行）与源码钉桩里的 `item.current` 断言（499 行）一起杀掉的 —— 合同对源码钉桩只要求断言调用与 `.units`，那两个字面量对 S6 不红。

37 条里有 **13 条只被合同清单之外的用例杀掉**（清单见第三节第 10 条）—— 换句话说，只写合同点名的那几条用例，下面这些 bug 会漏网：非有限数 / 负数画出文案、文案没变也重写、单位不在场上也建节点、`sync()` 不跟位 / 离场不回收、跟位挪到原点、深度与 origin 写错、`sync()` 顺手收徽标、场景把 `unitId` / `status` / 条数翻错。

三轮跑完，6 个源码 / 测试文件都与变异前的备份核对过；最终树四条验收跑在这份还原后的代码上。

---

## 五、写范围核对与提交

`git status --short`（写本报告之前）：

```
 M src/world/__tests__/camera-overview.test.ts
 M src/world/__tests__/task-fx.test.ts
 A src/world/__tests__/task-queued-badge.test.ts      （git add -N 的意向添加，提交前会完整 git add）
 M src/world/objects/task-fx-layer.ts
 M src/world/objects/task-fx.ts
 M src/world/scenes/BattlefieldScene.ts
```

全在写范围内（生产代码 3 个 = 合同点名的 3 个；测试 3 个都在点名之列；报告 = 新增的本文件）。**需要补桩却没补的既有夹具：0 个被改**（4 个需要补桩的夹具见第三节第 1 条，本轮未动）。**越界改动：0 个。**

| 文件 | 处置 | 说明 |
|---|---|---|
| `src/world/objects/task-fx.ts` | 只追加 | +73 / −0：import 块插入 2 行 + 1 空行；文件末尾一段 |
| `src/world/objects/task-fx-layer.ts` | 只追加 | +142 / −0：既有方法里 `sync()` +1 行、`destroy()` +1 行（另 1 行注释） |
| `src/world/scenes/BattlefieldScene.ts` | 合同 C 的三处 | +40 / −0：三个相邻 hunk（754 / 771 / 781 行起） |
| `src/world/__tests__/task-fx.test.ts` | 追加用例 | +131 / −0：import 块纯插入 + 末尾 3 个 describe 13 条 |
| `src/world/__tests__/task-queued-badge.test.ts` | 新 | 572 行，19 条 |
| `src/world/__tests__/camera-overview.test.ts` | 追加用例 | +320 / −0：顶部追加 6 行 import + 末尾 2 个 describe 共 7 条 |
| `reports/weak-model/task_223_s5.md` | 新 | 本报告 |

**提交步骤（写完本报告之后执行，按合同顺序）**：`git add` 以上七个路径 → `git diff --cached --check` → `git commit`（一个 commit，message 含 `task_223` 与 `S5`）→ `git status --short` 为空。本报告是提交内容的一部分，所以这几步的真实结果不在报告里 —— 以分支上的提交与干净的 `git status` 为准。

---

## R3 打磨（「9+」胶囊 + 底衬 α0.85）

**任务**：task_223 · S5 R3（打磨，范围很小）。只修 S5 新引入的两处扣分：① 「9+」两个字挤在半径 7 的圆里；② 底衬 α0.6 时地形网格线透出。分支 `autopilot/mission-223-s5-queued-badge-r3`，基线 = S5 的 `92b6f922`。

**结论一句话**：合同 A–D 落地，四条验收命令在最终代码树上按顺序真实跑完全绿（Jest 16 套 253 条 0 失败 · 三段 typecheck 零诊断 · ESLint 零输出 · `git diff --check` 零输出），写范围内 5 个代码 / 测试文件 +374 / −22，越界 0。**与合同字面不一致、需要父会话裁决的有 3 处**（都在「偏差与自裁」里，最要紧的一条：既有断言改了 4 处，其中 2 处合同没点名，但不改必红）。像素效果无头环境验不了 —— 复看清单在最后一节。

先转一圈。验收通过。

### R3.0 执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（OpenClaw 通道 worker） |
| 模型名 | 环境变量 `ANTHROPIC_MODEL` 等：**没有**（未设置）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796665095749_14/worktree` |
| 分支 | `autopilot/mission-223-s5-queued-badge-r3` |
| 基线 HEAD（开工时） | `92b6f922`（`git log --oneline -1` 实测）；写本节之前 `git log` 仍是它 —— 施工期间没有出现 `chore(stratix): WIP` 提交 |
| 开工时间（UTC） | `2026-12-07T17:44:31Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测；定位 worktree 的同一条命令） |
| 改动前基线（UTC） | `17:45:08Z`–`17:45:20Z`：动代码之前跑合同 Jest 集 ⇒ 16 套 245 条全绿 |
| 第一遍 Jest（UTC） | `17:50:01Z`–`17:50:05Z`：只跑 3 个受影响的测试文件 ⇒ **红**（见 R3.4「过程」） |
| 第二遍 Jest（UTC） | `17:50:36Z`–`17:50:39Z`：同样 3 个文件 ⇒ 3 套 79 条全绿 |
| 变异自检（UTC） | `17:51:26Z`–`17:52:25Z`：18 条，全部被断言杀 |
| 四条验收（UTC） | Jest `17:53:44Z`–`17:53:51Z` → 三段 typecheck `17:53:54Z`–`17:54:24Z` → ESLint `17:54:28Z`–`17:54:32Z` → `git diff --check` `17:54:32Z`（**最终代码树**上按合同顺序 1→4） |
| 补充检查（UTC） | `17:54:48Z`–`17:54:59Z`（整个 `src/world`，不是全量 Jest；不计入交付门禁） |
| 交表时间（UTC） | `2026-12-07T17:56:26Z`（四条验收在最终代码树上跑完之后、写本节与 `git add` / `git commit` 之前；此后源码与测试再无改动） |
| 本轮内返修 | 父会话返修 **0** 轮；自检返修 3 处，全在我自己新写的用例里（R3.4「过程」）；生产代码没有为此改动 |
| 越界（写范围外）改动文件数 | **0** |
| 合同禁改的目录 / 文件 | `packages/task-engine/**`、`src/hud/**`、`src/core/**`、`src/world/bridge/**`、`src/world/camera/**`、`project-overview-layer.ts`、`unit-presence.ts`、`BattlefieldScene.ts`、依赖与 lockfile：一个字未动（`git status --short -- <这些路径>` 无输出） |

改动统计（写本节之前，`git diff --numstat`）：

```
  1   0  src/world/__tests__/camera-overview.test.ts   （只加一个空桩方法）
 63   3  src/world/__tests__/task-fx.test.ts
212   7  src/world/__tests__/task-queued-badge.test.ts
 53  10  src/world/objects/task-fx-layer.ts              （只动待办徽标那几个方法 + import + 节点类型）
 45   2  src/world/objects/task-fx.ts                    （只动待办徽标那一段）
```

### R3.1 合同 A–C 逐条「做了什么」

#### A. `src/world/objects/task-fx.ts` ✅（只动待办徽标那一段）

| 合同条 | 落点（行号 = 本提交后的文件） | 做了什么 |
|---|---|---|
| A.1 三个新字段 | 540–547 行 | `QueuedBadgeStyle` 追加 `pillWidth` / `pillHeight` / `pillRadius`（接口末尾，只追加） |
| A.1 取值 | 564–566 行 | `QUEUED_BADGE_STYLE` 补 `pillWidth: 22` / `pillHeight: 14` / `pillRadius: 7` |
| A.1 α | 563 行（取值）+ 535–538 行（字段注释） | `backdropAlpha` `0.6` → `0.85`；字段注释写明 why（强视觉模型看图指出 α0.6 时地形网格线透出） |
| A.1 不变的四个数 | 556–559 行 | `offsetX: 14` / `offsetY: 18` / `radius: 7` / `fontSize: 10` 原样 |
| A.2 类型与纯函数 | 595–598 行、600–606 行 | `QueuedBadgeBackdrop`（circle｜pill 判别联合）、`queuedBadgeBackdrop(label)`：`[...label].length <= 1` ⇒ 圆，否则 ⇒ 胶囊 |
| A.3 纯函数 | 608–617 行 | `queuedBadgeOffset(backdrop)`：圆 `(offsetX, offsetY)`；胶囊 `(offsetX + (width − 2·radius) / 2, offsetY)` = `(18, 18)` |

另有两处纯注释改动（数值一个没动）：`offsetX` 的字段注释加了一句「胶囊的中心在此基础上右移，左缘不动」（注释块 520–524 行，新增的是 523 行）；`QUEUED_BADGE_STYLE` 的文档注释加一行 R3 说明（553 行）。

#### B. `src/world/objects/task-fx-layer.ts` ✅（只动待办徽标那几个方法）

| 合同条 | 落点 | 做了什么 |
|---|---|---|
| import | 60 / 62 / 66 行 | 加 `queuedBadgeBackdrop`、`queuedBadgeOffset`、`type QueuedBadgeBackdrop`（按字母序插在既有成员之间） |
| B.3 节点记住形状 | 129 行 | `QueuedBadgeNode` 追加可写字段 `backdrop: QueuedBadgeBackdrop`（其余三个字段仍 readonly） |
| B.2 换文案 | 268–279 行 | 文案变了时先算新形状：`kind` 没变 ⇒ 只 `setText`（现状）；`kind` 变了 ⇒ **同一个 graphic** `clear()` → `drawQueuedBadgeBackdrop` → 回写 `node.backdrop`，再 `setText`。不新建 container / graphic / text |
| B.1 建节点 | 290–310 行 | `createQueuedBadgeNode(label)`：底衬按 `queuedBadgeBackdrop(label)` 画；节点结构不变（一个 container 里一个 graphic + 一个 text）；返回值多带一个 `backdrop` |
| B.1 私有画法 | 312–331 行 | 新增 `drawQueuedBadgeBackdrop(graphic, backdrop)`：`fillStyle` + 圆 `fillCircle(0, 0, radius)` / 胶囊 `fillRoundedRect(−w/2, −h/2, w, h, r)` |
| B.3 落点 | 333–340 行 | `placeQueuedBadge` 改用 `queuedBadgeOffset(node.backdrop)` |
| B.4 不动的 | `removeQueuedBadge` / `clearQueuedBadges` / `repositionQueuedBadges` / `destroy` | **一个字符都没动**（`git diff` 里没有它们的 hunk） |

`syncQueuedBadges` 的文档注释加了一行半句（240–241 行：形状变了只在原 graphic 上重画），对账规则本身没动。

#### C. 测试 ✅（只增 + 合同点名的两处改写）

**`src/world/__tests__/task-fx.test.ts`（31 → 34 条）**

- 合同 C.1：387–399 行的 `toEqual`（旁注在 385–386 行）里 `backdropAlpha` `0.6` → `0.85`，并补上三个新键（`toEqual` 是全等比较，不加必红）；409 行 `toBe` → `toBeGreaterThan(TASK_FX_STYLE.marker.backdropAlpha)`，旁注 why。`radius: 7` 等其余数值断言不变。
- 新增 `describe('待办徽标：底衬形状与落点（task_223 / S5 R3）')`（432–482 行），3 条：
  - 440 行：`'2'` / `'9'` ⇒ 圆（半径 7）；`'9+'` ⇒ 胶囊（22 × 14、圆角 7）；1–9 条全圆、10 / 999 条全胶囊。
  - 452 行：`queuedBadgeOffset` 圆 `(14, 18)`、胶囊 `(18, 18)`；胶囊左缘 `18 − 11 = 7` = 圆左缘 `14 − 7`；右缘 21 → 29；胶囊高 = 圆直径；圆角 = 半个高。
  - 476 行：两个纯函数幂等、不改入参。

**`src/world/__tests__/task-queued-badge.test.ts`（18 → 23 条）**

- 合同 C.2.1：`FakeGraphics` 补 `fillRoundedRect(x, y, w, h, r)`（记进 `roundedRects`，49 行）与带计数、会清空的 `clear()`（60 行）；新增 `clearCalls`（38 行）。
- 合同 C.2.2：既有「底衬圆」断言（单数字 ⇒ 一个 `fillCircle`、半径 7、α = 样式表）原样保留（224–228 行，只把注释里的「α0.6」改成「样式表的 α」）。
- 新增 `describe('syncQueuedBadges：底衬形状随文案（task_223 / S5 R3）')`（354–527 行），5 条：
  - ① 355 行：首次就是「9+」⇒ 一个 `fillRoundedRect`（宽 22 高 14，中心 = 容器原点）、没有圆；容器 = 锚点 + `(18, 18)`；左缘 7、右缘 29；数字仍居中；`sync()` 跟位后仍是 `+18`。
  - ② 402 行：「2」→「9+」⇒ `add.container` / `add.graphics` / `add.text` 的创建数不变、还是原来那三个对象；原 graphic `clear()` 一次并重画成胶囊；`clear()` 之后填充样式重发；文字只写一次；位置 `114 → 118`。
  - ③ 434 行：「9+」→「8」⇒ 同一个 graphic 重画回圆，位置回到 `114`。
  - ④ 460 行：「5」→「6」⇒ 不 clear、不重画、`fillStyle` 不重发，只换文字；「9+」→「9+」（10 → 15 条）连文字都不写。
  - ⑤ 498 行（合同之外）：`9 → 10 → 12 → 99 → 8 → 5 → 9 → 10` 一条链，每跨一次形状 clear 一次（累计 0/1/1/1/2/2/2/3），中心随之在 114 / 118 之间落。

**`src/world/__tests__/camera-overview.test.ts`（18 条，一条没动）**：515 行的 `BadgeFakeGraphics` 加 `fillRoundedRect(): this { return this; }` 一个空方法（见「偏差」第 1 条）。

### R3.2 既有断言改了哪几处（请父会话逐条过目）

一共 4 处取值改动，没有删用例、没有放宽：

| # | 文件:行 | 原来 | 现在 | 为什么 |
|---|---|---|---|---|
| 1 | `task-fx.test.ts:395` 及同一段（387–399） | `backdropAlpha: 0.6`，无 pill 三键 | `0.85` + 三个新键 | 合同 C.1 点名 |
| 2 | `task-fx.test.ts:409` | `toBe(marker.backdropAlpha)` | `toBeGreaterThan(…)` | 合同 C.1 点名。改对了地方：变异自检 M05（α 退回 0.6）在这两个徽标测试文件里只有这两条能杀 —— 旧的 `toBe` 在 α0.6 时是**绿**的 |
| 3 | `task-queued-badge.test.ts:259` | 「A 涨到 12 条」位置 `[114, 218]` | `[118, 218]` | **合同没点名，但不改必红**：B.3 规定落点走 `queuedBadgeOffset(backdrop)`，2 → 12 跨了形状（圆 → 胶囊），中心右移 4。用例标题同步改成「…文案换成「9+」（R3：底衬随之换成胶囊，中心右移到 +18）」，「不新建节点」的断言一条没动 |
| 4 | `task-queued-badge.test.ts:774` | 接缝用例里乙（10 条）的位置 `[314, 418]` | `[318, 418]` | 同上：乙的「9+」是胶囊。同用例里甲（2 条）的 `[114, 218]` 不变 |

另有 2 处纯注释 / 标题同步（`task-queued-badge.test.ts` 224 行注释里的「α0.6」改成「样式表的 α（R3 起 0.85）」；文件头「覆盖」清单加一行）。

### R3.3 验证命令的真实输出摘要

**1) 合同指定的 Jest 集**（`17:53:44Z`–`17:53:51Z`，退出码 0）

```
npx jest src/world/__tests__/task-fx.test.ts src/world/__tests__/task-queued-badge.test.ts
  src/world/__tests__/camera-overview.test.ts src/world/__tests__/project-overview-wiring.test.ts
  src/world/__tests__/keyboard-priority.test.ts src/world/__tests__/interaction-matrix.test.ts
  src/world/objects src/architecture --runInBand
→ Test Suites: 16 passed, 16 total · Tests: 253 passed, 253 total · Snapshots: 0 total · Time: 6.35 s
```

与开工前的基线（16 套 245 条）相比多出 8 条，正好是本轮新增的（`task-fx.test.ts` 31 → 34、`task-queued-badge.test.ts` 18 → 23；`camera-overview.test.ts` 18 → 18）。`src/architecture` 三套（架构铁律 / lint waivers / task-engine 边界）全绿。

**2) 三段 typecheck**（`17:53:54Z`–`17:54:24Z`，`npm run typecheck && npm run typecheck:app && npm run typecheck:tests`，退出码 0）

```
→ 三段各跑一次 build:task-engine + tsc --noEmit，tsc 零诊断
→ fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9（三段相同，与上面 R2 报告里的 96c09f5c… 一致）
```

**3) ESLint**（`17:54:28Z`–`17:54:32Z`，退出码 0，零输出）

```
npx eslint --max-warnings 0 src/world/objects/task-fx.ts src/world/objects/task-fx-layer.ts
→ （无输出）
```

只列了两个源码文件（本仓 ESLint ignore 了测试文件）。

**4) `git diff --check`**（`17:54:32Z`，退出码 0，零输出）。本节写完之后会再跑一次（覆盖本文件），仍须零输出才提交。

**补充检查（合同清单之外，不计入门禁）**：`npx jest src/world --runInBand`（`17:54:48Z`–`17:54:59Z`，退出码 0）⇒ `Test Suites: 1 skipped, 73 passed, 73 of 74 total · Tests: 6 skipped, 1104 passed, 1110 total`。与 R2 报告里同一条命令（1096 passed / 1102 total）相比正好 +8；跳过的仍是既有的 `lpc-real-assets.test.ts` 6 条。**全量 Jest 没跑**（按合同留给父会话）。

### R3.4 过程（如实）

**第一遍是红的**（`17:50:01Z`–`17:50:05Z`，只跑 3 个受影响的测试文件）：`Test Suites: 2 failed, 1 passed`、`Tests: 1 failed, 44 passed`。三处全是我自己新写的用例的错：

1. ① 里拿「甲的胶囊左缘」去跟「乙的圆徽标左缘」比 —— 两个单位锚点差 200，断言本身比错了对象（收到 107 = 118 − 11，生产值是对的）。改成在同一个锚点上比。
2. `queuedBadgeBackdrop(queuedBadgeLabel(count))` 过不了类型：`queuedBadgeLabel` 返回 `string | null`，而合同的签名是 `label: string`（TS2345 ×3）。**没有为测试去放宽生产签名**，改成测试里一个 `backdropFor(count)` 帮手，拿到 null 当场抛。
3. `Object.freeze({…}) as const` 不合法（TS1355），写成 `Object.freeze({…} as const)`。

改完第二遍（`17:50:36Z`–`17:50:39Z`）3 套 79 条全绿。另外第一次写 `createQueuedBadgeNode` 时把 `const style = QUEUED_BADGE_STYLE` 一并删了（文字还在用它），当场看出来补回。

**变异自检**（合同之外；证明用例咬人，不替代验收。脚本在 `/tmp/r3-mut/mutate.py`，不进 worktree；原文件内容读进内存当备份）：逐条把源码故意改坏一处 → 只跑两个徽标测试文件 → 还原 → sha256 核对。`17:51:26Z`–`17:52:25Z`，共 18 条：**断言杀 18、仅编译失败 0、存活 0**。跑完两个源码文件的 sha256 与变异前一致。

| 文件 | 条数 | 改坏了什么（全部被杀） |
|---|---|---|
| `task-fx.ts` | 8 | 形状恒圆 / 恒胶囊；胶囊不右移 / 右移整段差值；α 退回 0.6；`pillWidth` / `pillHeight` / `pillRadius` 各改一个数 |
| `task-fx-layer.ts` | 10 | 跨形状不重画；同形状也 clear + 重画；重画前不 clear；重画后不回写 `node.backdrop`；先画后 clear；落点不看节点形状；胶囊 x / 圆角写错；底衬 α 写死 1；新建一律画胶囊 |

只有少数用例能杀的三条，记在这里备查：

- **M05 α 退回 0.6**：只有 `task-fx.test.ts` 的两条能杀（样式全等 + `toBeGreaterThan`）。显示层用例对 α 是符号引用（`QUEUED_BADGE_STYLE.backdropAlpha`），天然杀不了它。
- **M10 同形状也 clear + 重画**：只有新增的 ④ ⑤ 两条能杀 —— 也就是「5 → 6 不重画」这条约束，在本单之前没有用例守着（旧的 `clear()` 是空桩，不计数）。
- **M12 重画后不回写 `node.backdrop`**、**M14 落点不看节点形状**：靠 ② ③ ④ ⑤ 与两条既有位置断言（R3.2 的第 3 / 4 条）一起杀 —— 如果 R3.2 那两处照旧写 `[114, 218]` / `[314, 418]`，反而会把正确的实现判红。

### R3.5 偏差与自裁（请父会话逐条裁决）

1. **`camera-overview.test.ts` 只加了一个空方法，不是合同说的两个。** 合同写「补 `fillRoundedRect` 与 `clear()` 两个空方法」；基线的 `BadgeFakeGraphics`（511–517 行）里 **`clear()` 已经在了**，缺的只有 `fillRoundedRect`。没有重复添加。该文件 18 条用例一条没动；它的端到端用例只画「2」（圆），实际走不到胶囊分支，加桩是照合同做的前置保险。
2. **既有断言改了 4 处，其中 2 处合同没点名**（R3.2 的第 3 / 4 条）。它们钉的是「换文案后位置不动」，与合同 B.3「落点走 `queuedBadgeOffset(backdrop)`」直接冲突，二者只能留一个。我按合同 B.3 改了断言取值（`+14 → +18`），没有删用例、没有改成「位置随便」之类的宽松写法。若父会话认为胶囊应当以圆心为中心（左右各伸 4，左缘 3）而不是「左缘不动」，需要同时改 `queuedBadgeOffset` 的公式、`task-fx.test.ts` 452 行的落点用例，以及新增用例里的 `18` / `118` / 左缘 `7`。
3. **`FakeGraphics.clear()` 连 `fills` 一起清**（合同只写了清 `circles` / `roundedRects` 并计数）。依据：本仓 Phaser 是 3.90.0，`Graphics.clear()` 清的是命令缓冲（源码 `this.commandBuffer.length = 0`），清过之后不重发 `fillStyle` 就画不出底衬色。把 `fills` 的语义定为「此刻画在这个 graphic 上的」之后，② ③ 里「重画后 `fills` 恰好一条、且等于样式表」就同时钉住了「`clear()` 之后填充样式重发过」（真 Phaser 里不重发就画不出底衬色）。副作用：`fills` 不再是调用流水；既有用例只在新建节点上断言 `fills`（一条），不受影响，已跑绿。
4. **`queuedBadgeOffset` 公式里的 `radius` 取 `style.radius`（圆的半径），不是 `pillRadius`。** 两者都是 7，数值无差；取圆的半径是因为「左缘不动」参照的是圆的左缘 —— 日后有人只改 `pillRadius` 时，胶囊左缘仍不会往单位身上挪。
5. **多做的（都是只增，不影响合同判定）**：⑤ 用例；① 里的 `sync()` 跟位断言（胶囊徽标跟位时不回落到 `+14`）；纯函数幂等用例；变异自检；`src/world` 补充集。
6. **没验的：像素效果。** 无头环境画不出真图，下面四条只能留给父会话重新截图交强视觉模型复看：
   - 「9+」胶囊 22 × 14、两端半圆，数字居中。按合同给的「两个字占圆直径 86%」推算，左右留白各约 5 个游戏像素（原来约 1），「9」的墨迹随中心右移 4 —— **这几项是算出来的，不是量出来的**。
   - **胶囊右缘从锚点 +21 挪到 +29**：会不会碰到右侧相邻元素（邻座单位、它的名签或徽标），真图上看。
   - α0.85 压在网格线上的样子：网格线应基本不可见；与头顶 ✓/! 浮标（仍是 α0.6）同屏时底衬深浅不一，是否可接受。
   - 条数跨过 9 时徽标在原位换形（圆 → 胶囊向右伸出），肉眼是否觉得跳。
7. **提交步骤（写完本节之后执行）**：`git diff --check` 复跑 → `git add` 上表 5 个文件 + 本文件 → `git diff --cached --check` → `git commit`（一个 commit，message 含 `task_223` / `S5` / `R3`）→ `git status --short` 为空。这几步的真实结果不在本文件里 —— 以分支上的提交与干净的 `git status` 为准。不 push、不开 PR、不 merge。
