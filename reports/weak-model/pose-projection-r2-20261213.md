# unitPoseAt 投影 + worldAt(t) · R2 返修：捡回 3ccf96a9 并收编越界合同

> 任务：task_1797094263180_17（编组任务 mission_1797094250663_5）
> 角色：观澜（受控实验执行员）
> 日期：2026-12-13
> 上轮：task_1797091796106_3（mission_1796651148231_9，**已 cancelled**），wip 提交 `3ccf96a9`

---

## 0. 开工状态（原始输出，未加工）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797094263180_17/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797094263180_17

$ git log --oneline -1
6e2e7755 Merge branch 'stratix/task_1797093090600_11' —— 开机对账落账带 restart_interrupted 标记：...
```

上轮分支 `stratix/task_1797091796106_3` **只读**（本单未对它做任何写操作，未 push，未 merge）。

---

## 1. 上轮差在哪：G2 判 `write_scope_violation`，越界 6 文件

上轮实现本身是绿的（`npx jest src/world src/hud/__tests__/day-replay.test.ts` 1270 通过，wip `3ccf96a9`），
**收尾 G2 判越界**——落盘路径不在上轮合同的 allowed 面上：

| # | 越界文件 | 上轮自己的报告怎么说 |
|---|---|---|
| 1 | `scripts/pose-projection-demo.ts` | 上轮**没有**把它算进「边界外改动清单」 |
| 2 | `src/app/__tests__/persistence/game-save-coordinator.test.ts` | 上轮**没有**把它算进「边界外改动清单」 |
| 3 | `src/app/__tests__/persistence/unit-position-instance-id.test.ts` | 上轮**没有**把它算进「边界外改动清单」 |
| 4 | `src/app/main/main-entry.ts` | 上轮报告 §8 列了（自认边界外，给了理由） |
| 5 | `src/core/types.ts` | 上轮报告 §8 列了（自认边界外，给了理由） |
| 6 | `src/electron/main.ts` | 上轮报告 §8 列了（自认边界外，给了理由） |

### 1.1 根因诊断（本单的核心发现）

**上轮的自查口径不完整**：它只在报告 §8 里交代了**自己意识到**的 3 个文件，
另外 3 个（演示脚本 + 两个用例）落在合同面外却**从未被记账**。
换句话说：上轮不是「明知越界还越界」，而是**自查清单凭印象列、没逐文件对合同核**——
写完实现回头补一份「我记得动过的文件」清单，于是漏了三个。

**这正是本单 §2 那张逐文件对照表要根治的东西**：不是解释一遍就完，
而是把**每个落盘路径**都对上合同面，对不上的要么搬进合同、要么给替代方案。

### 1.2 本单的收编结果

本单合同的 allowed 清单**已经把上轮全部 6 个文件收编进来**
（`src/core/types.ts`、`src/app/main/main-entry.ts`、`src/electron/main.ts`、
`scripts/pose-projection-demo.ts`、`src/app/__tests__`）。
⇒ **同一个实现、同样的落盘路径，在本单合同内是合规的**。
本单**没有**为了"避嫌"而把实现改小或改窄——语义与上轮逐字一致（见 §4）。

---

## 2. 捡回方式

```
$ git log --oneline stratix/task_1797091796106_3 -5
3ccf96a9 chore(stratix): WIP task_1797091796106_3
c4b9d22e fix(gateway): task_list 僵尸残单口径修复——status/cancel 按需收编账本残单（R2）

$ git merge-base --is-ancestor c4b9d22e HEAD && echo "IS ancestor"
IS ancestor

$ git cherry-pick 3ccf96a9
[stratix/task_1797094263180_17 3f0985e7] chore(stratix): WIP task_1797091796106_3
 19 files changed, 1704 insertions(+), 58 deletions(-)
```

**为什么能干净 cherry-pick**（不是碰运气，是先核过）：

- 上轮分支只比基线 `c4b9d22e` 多**一个**提交 `3ccf96a9`；
- `c4b9d22e` 是本单 HEAD（`6e2e7755`）的祖先 ⇒ 两边同源；
- 本单 HEAD 相对 `c4b9d22e` 只在**别的**模块上动过
  （`src/app/services/persistence/instance-loader-node.ts` 与 task-engine 的两个用例），
  与 `3ccf96a9` 触及的 19 个文件**零重叠** ⇒ 无冲突。

上轮分支全程只读：只跑了 `git log` / `git merge-base` / `git show` / `git cherry-pick`
（cherry-pick 是**读**上轮对象、**写**本单分支，不改上轮分支一根指头）。

---

## 3. 【核心交付物】越界 6 文件逐文件对照表

判据一句话：**这个路径不是"顺手改的"，而是缺了它实现就不成立 / 落地就自相矛盾。**

### 3.1 `src/core/types.ts` —— 跨层契约的唯一事实源

| 项 | 内容 |
|---|---|
| **改了什么** | `src/core/types.ts:2291`（`ReplayBeat.pose`）、`:2301`（`UnitPoseSource`）、`:2307`（`UnitPose`）、`:2319`（`CharacterPose`）、`:2328`（`ReplayPoseSnapshot`）、`:2339`（`ReplaySampleFrame`）、`:416`（`TaskStatus` 由 `export type { TaskStatus } from '@stratix-rts/task-engine'` 改为值导入后本地再导出） |
| **为什么必须动** | 投影的**实现**住在 `src/world/objects/pose-projection.ts`，但投影的**产物**要穿过 `hud`（回放控制器消费）与 `world`（ReplayBoard / BattlefieldScene 消费）两层。`hud ↔ world` 互相不许 import（LAW-1，`src/architecture/law-scanner.ts`）⇒ 跨层传递的载荷形状**只能落 core**。仓内既有口径：core/types.ts 是跨层契约的唯一事实源（LAW-5，本单 `npm run arch:scan` 实测未豁免违规 0 条）。 |
| **不动的后果** | 载荷形状只能二选一：定义在 world ⇒ hud 必须 import world（**犯 LAW-1**）；定义在 hud ⇒ world 必须 import hud（**同样犯 LAW-1**）。两条路都被架构铁律堵死。 |
| **改动性质** | **只加不改**：既有契约一字未动（`TaskStatus` 那处是「改写法不改语义」——原本就 re-export，改为值导入 + 本地 `export type { TaskStatus }`，对外仍是同一个类型）。 |

### 3.2 `src/app/main/main-entry.ts` —— 组合根（唯一同时看得见 hud 与 world 的地方）

| 项 | 内容 |
|---|---|
| **改了什么** | `:274-278`（import world 的 `sample60s` / `worldAt` / `ManualPlacement`）、`:1036-1075`（`replayManualPlacements()` / `replayBuildings()` 两个投影输入源）、`:1089-1099`（把实现接给 hud 的 `projection: { worldAt, sample60s }`）、`:1996-1997`（站位种子给投影留一份）、`:110`（import `CHARACTER_UNIT_ID_PREFIX`） |
| **为什么必须动** | hud 声明**端口形状**（`src/hud/components/replay/replay-projection.ts`），world 提供**唯一实现**，两端之间的**线**只能由组合根接——这正是仓内既有口径（如 `DayReplayPort` 由组合根注入）。 |
| **不动的后果** | 线无处可接：hud 自己 import world ⇒ 犯 LAW-1；world 反向 import hud ⇒ 犯 LAW-1；搞个全局注册表 ⇒ 多一份**隐式状态**（与本单「位置不是第二份状态」的主张直接打架）。 |
| **附加价值** | `:1089-1099` 的接线让**回放**这条链路真的吃到了投影：拖动定位喂 `worldAt(t)` 的整图快照，60 秒模式喂 `sample60s` 的采样帧（画面不变的帧压掉）。 |

### 3.3 `src/electron/main.ts` —— 落库通道的属主（声明「这条通道只走手动摆位」）

| 项 | 内容 |
|---|---|
| **改了什么** | `:555-561`——`game:saveUnitPositions` 落库后追加 `getDatabase().markManualUnitPositions(entries)`（把落库的行标成 `pinned = 1`） |
| **为什么必须动** | 渲染侧改了写路径口径（`unit.position` 不再自动落库，只落 `unit.move`）⇒ **走这条通道的行全是用户手动摆的位**。但「这条通道只走手动摆位」是**通道级**事实，由**通道属主**（主进程）声明才作数；落库语句本身归**表结构属主**（`StratixDatabase`，本单 allowed），DAO 那层不在改动面内。 |
| **不动的后果** | `pinned` 列永远是 0 ⇒ 手动摆位**压不过投影**（仲裁的第一铁律作废），且 `pinned` 列白加。 |
| **换过方案（实测撞墙记录）** | 上轮最初走「**载荷带 pinned 标记**」，结果撞上 `src/stratix-gateway/.../ix-02-downlink-e2e.test.ts`——那是 **forbidden** 路径，不能改它的期望 ⇒ 换成「通道级口径 + 主进程统一标 pinned」，**载荷形状不变** ⇒ 两个用例同时绿。 |

### 3.4 `scripts/pose-projection-demo.ts` —— 可见证据（投影是纯函数，看得见才叫证据）

| 项 | 内容 |
|---|---|
| **改了什么** | 新建文件（176 行）：`:20-27`（import **真** `MapBoard` + **真**投影）、`:95` / `:132`（跑 `worldAt`）、`:161`（跑 `sample60s` 验压缩）、`:172`（跑 `unitPoseAt` 验仲裁）、`:148-152`（渲染 ASCII + SVG 落到 `reports/weak-model/`） |
| **为什么必须动** | 本单要交付「看得见的证据」：手写坐标画一张图，证明不了投影与**真板子**的建筑锚点严丝合缝。这个脚本是唯一能当场复算的现场证明。 |
| **不动的后果** | 投影成了一组没人看得见的数字；上轮报告里「ch_a 站在 t1 锚点上、ch_b 手动摆位压过锚点」的两张图无从复现。 |
| **本单复现证据** | 重跑 `npx tsx scripts/pose-projection-demo.ts` ⇒ 产物与提交版**逐字节相同**（`git status` 干净）；PNG 用系统 chromium 重新渲染，与提交版**内容一致**（见 §6）。**不是手画的，是算出来的。** |

### 3.5 `src/app/__tests__/persistence/game-save-coordinator.test.ts` —— 语义变更的**必然后果**

| 项 | 内容 |
|---|---|
| **改了什么** | `:345`（**新增**用例：自动站位 `unit.position` 不再落库 —— 投影不落库）、`:363`（**新增**用例：`unit.move` 落库 ⇒ 走这条通道的行是手动摆位 ⇒ 主进程落 pinned=1）、`:372` / `:397-398` / `:414`（原有三个用例的触发事件从 `unit.position` 换成 `unit.move`） |
| **为什么必须动** | 这个文件测的**就是** `game-save-coordinator.ts`（本单 allowed）的写路径语义。该语义被本任务改了（自动站位不落库、只落手动摆位）⇒ 原断言「`unit.position` 进缓冲 → 落库」**与新语义直接矛盾**。 |
| **不动的后果** | 二选一：用例红（门禁不过）⇒ 或把实现改回旧语义（**投影又变回第二份状态**，本任务的核心主张作废）。**两条路都不接受**，所以断言必须跟着被测语义走。 |
| **测试意图有没有漂** | **没有**。这个文件原本测的是「防抖落库 + 同角色只留最新 + 非角色不入库 + stop 冲刷」——**测的仍然是这四件事**，只是触发事件换了（`unit.position` → `unit.move`）。断言的**被测对象**（落库行为）未变，变的只是**怎样制造一次落库**。 |

### 3.6 `src/app/__tests__/persistence/unit-position-instance-id.test.ts` —— 同一类必然后果

| 项 | 内容 |
|---|---|
| **改了什么** | `:158`（**新增** `unit()` 夹具：手动摆位要过「单位在册」这一关）、`:209-210` 与 `:225`（触发事件 `unit.position` → `unit.move`，附注说明为什么换） |
| **为什么必须动** | 这个文件测的是 **task_210 / M2-11：站位落库带上副本归属**（沙盒副本 A / B 各写各的）。它用 `unit.position` 制造一次落库——新语义下 `unit.position` **不再落库** ⇒ 用例会**空转**（发了事件，但被断言的落库根本不会发生，用例看起来还是绿，实际什么都没测到）。 |
| **不动的后果** | 最坏的一种失败：**用例绿但没测任何东西**——副本归属这条口径从此无人守。 |
| **测试意图有没有漂** | **没有**。被测的是**归属**（instanceId 怎么盖、怎么分副本），断言逐字未动；变的只是「用哪条事件把落库触发出来」。 |

### 3.7 六条对照的一句话总结

| 文件 | 不动的后果（一句话） |
|---|---|
| `src/core/types.ts` | 载荷形状无处安放 ⇒ 必犯 LAW-1 |
| `src/app/main/main-entry.ts` | 投影口接不上 ⇒ 投影只活在单测里，屏幕上看不见 |
| `src/electron/main.ts` | `pinned` 永远是 0 ⇒ 手动摆位压不过投影（第一铁律作废） |
| `scripts/pose-projection-demo.ts` | 投影不可见、不可复现 ⇒ 证据链断 |
| `src/app/__tests__/persistence/game-save-coordinator.test.ts` | 用例红 ⇒ 或实现退回「自动落库」，主张作废 |
| `src/app/__tests__/persistence/unit-position-instance-id.test.ts` | 用例**假绿** ⇒ 副本归属口径从此无人守 |

---

## 4. 本单补齐与收尾

### 4.1 语义不变（对 SPEC「对外行为与上轮实现一致」的逐条核对）

| 对外行为 | 状态 |
|---|---|
| `unitPoseAt` 仲裁口径（pinned > 设施锚点 > 基地待命位） | **逐字未动**（`src/world/objects/pose-projection.ts:242-264`，cherry-pick 原样） |
| `worldAt(t)` 整图快照形状与建筑三态 | **逐字未动**（`pose-projection.ts:293-330`） |
| `sample60s` 压缩规则（60s 网格 / 状态指纹 / 首帧必留） | **逐字未动**（`pose-projection.ts:385-417`） |
| `ReplayBeat.pose` 契约 | **逐字未动**（`src/core/types.ts:2291`） |
| 落库口径（只落 `unit.move` ⇒ pinned=1） | **逐字未动**（`game-save-coordinator.ts:225-259`、`electron/main.ts:561`） |

本单**没有**改动任何一行投影实现或接线逻辑——改动只落在**新增的测试文件**（§4.2）与**报告**。

### 4.2 补齐：上轮未覆盖的**消费端**测试（本单新增）

**发现的缺口**：上轮的 16 条用例全在**投影侧**（`pose-projection.ts` 算得对不对），
但**消费端**——「拍里带的站位怎么变成屏幕上的落位」——**一条用例都没有**：

- `src/world/objects/replay-board.ts:111`（`if (avatar.pose) return {...}` —— 投影落位分支）
- `src/world/objects/replay-board.ts:159-160`（`ReplayBoard.apply` 把 `beat.pose` 存进化身）

**为什么这是真缺口**：投影侧全绿 ≠ 画面上的化身站在投影位置。
这两行任一被改坏（优先级调回老顺序、`pose` 没存下），画面上表现为
「回放化身不站在投影位置」，而**上轮全部 16 条用例依然全绿** ⇒ 缺口正好落在这两行。

**补法**（新增 `src/world/objects/__tests__/replay-pose.test.ts`，4 条用例，全在 allowed 的 `src/world` 内）：

1. 拍带 `pose` ⇒ `ReplayBoard.apply` 把站位存进化身状态（不丢）；
2. 拍不带 `pose` ⇒ 化身状态里没有站位（老路径不变）；
3. 落位优先级钉死：**投影 > 真实单位位置 > 稳定槽位**；
4. 投影来源不影响落位口径（`pinned` 与 `projected` 都照投影走）。

> 注：`src/world/scenes/` 下没有 `__tests__` 目录，场景侧要 Phaser 环境、
> 本仓无该测试骨架 ⇒ 场景侧**不在**可补范围内；能补的是 `replay-board` 这一层纯 TS。

### 4.3 剩余接缝（本单**合同内补不了**，逐条写明位置与出路）

#### 接缝 ①：手动摆位的**读口**还没带 `pinned`（渲染侧运行时手动摆位**尚未**压过投影）

- **现状**：`src/app/main/main-entry.ts:1054-1066` 的 `replayManualPlacements()` 把恢复出来的站位
  **一律按 `pinned: false`** 喂 ⇒ 保守口径（宁可不压投影，也不拿陈旧的自动站位压住投影）。
- **为什么本单补不了**：`pinned` 要从库读到渲染侧，得穿过**两个本单 forbidden 的文件**：
  | 位置 | 缺什么 | 属主 |
  |---|---|---|
  | `src/app/services/persistence/game-save-dao.ts:431` | `SELECT character_id, x, y, instance_id` **少 `pinned` 列** | forbidden（persistence 其它文件） |
  | `src/app/services/persistence/game-save-dao.ts:136` | `PersistedUnitPosition` **少 `pinned` 字段**（preload 的类型也引用它） | forbidden |
  | `src/app/services/persistence/character-record.ts:157` | `buildRestoreInjection` 把站位收进 `positionsByUnitId: Map<string, Point>` —— **点位装不下 pinned 标记** | forbidden |
  - 绕不过去：`RestoreInjection` 的形状定义在 forbidden 文件里，`game-save-coordinator.ts`（allowed）
    只能**照着**它转，拿不到带标记的站位。
- **出路（下一单按此改，三处一起改才算闭环）**：
  1. `game-save-dao.ts:136` 的 `PersistedUnitPosition` 加 `pinned?: boolean`；
  2. `game-save-dao.ts:431` 的 SELECT 带上 `pinned`；
  3. `character-record.ts:157` 的 `RestoreInjection` 带出 pinned 标记；
  4. 然后 `main-entry.ts:1054-1066` 改成**只喂 `pinned=1` 的行**（口径只在这一处，改动 1 行）。
- **现状为什么是安全的**：仲裁的**第一铁律**（手动压投影）在**存档层与单测层已经成立**
  （`StratixDatabase.loadManualUnitPositions()` + `pose-projection.test.ts` 的 pinned 用例），
  缺的只是**渲染侧运行时**这一段读口 ⇒ 行为是**保守**的（宁可不压），不会压错。

#### 接缝 ②：战场**实时侧**还没接 `unitPoseAt`

- **现状**：接缝位置 = `src/world/bridge/bus-adapter.ts:597` → `src/world/scenes/BattlefieldScene.ts:906`
  → `src/world/objects/unit-layer.ts:754`；投影函数已导出且纯，等着接。
- **为什么本单补不了**：实时侧要投影，得同时有 ①当天的**事件集**（现在只有回放模式才有 `replay.beat` 流）、
  ②手动摆位（读口缺 `pinned`，见接缝 ①）、③建筑锚点（场景里有 `MapBoard` ✔）。
  缺 ① 与 ② ⇒ 现在接上去只能造第二份事件源 ⇒ **反而是第二份状态**。
- **出路**：接缝 ① 闭环后，实时侧才具备「喂事件流 + 喂手动摆位」的完整输入；届时在
  `bus-adapter.ts:597` 处把实时事件转成 `ReplayBeat` 喂投影即可。

#### 接缝 ③：60 秒模式的拍数变少了（压缩的必然结果，非缺陷）

采样会跳过画面不变的帧 ⇒ 60 秒模式演的拍数 < 当天条目数（老的 `replayGapMs` 仍按步数摊间隔，节奏不变）。
若产品要「条目一件不落」，把 `src/hud/components/replay/replay-controller.ts:223` 的 `playbackSteps()` 退回逐条即可
（投影口不接就是老口径，见 `:305` 的调用点）。

---

## 5. 验收结果（本机实测，原样贴）

```
$ npm run typecheck          # = build:task-engine && tsc --noEmit
（tsc 无输出 ⇒ 0 错误；exit 0）

$ npx jest src/world src/hud src/app/__tests__/persistence --silent --maxWorkers=2
Test Suites: 1 skipped, 250 passed, 250 of 251 total
Tests:       6 skipped, 3833 passed, 3839 total
Snapshots:   0 total
Time:        20.901 s

$ npx jest --silent --maxWorkers=2
Test Suites: 1 skipped, 672 passed, 672 of 673 total
Tests:       19 skipped, 11158 passed, 11177 total
Snapshots:   1 passed, 1 total
Time:        95.903 s, estimated 127 s

$ npm run arch:scan
合计：8 条违规（未豁免 0 / 已豁免 8）
架构铁律全部通过（未豁免违规 0 条）⇒ 退出码 0

$ npx eslint --cache --max-warnings 200 <10 个非测试改动文件>
（无输出 ⇒ 0 问题；exit 0）
```

> eslint 注：仓规把 `__tests__/` 整目录列入 `ignorePatterns` ⇒ 列测试文件会被判
> "File ignored because of a matching ignore pattern"（warning，非 error）。
> 验收命令按仓规**只列非测试改动文件**。`scripts/` 同样被仓规忽略。

### 5.1 测试数对照

| 口径 | 上轮（task_1797091796106_3） | 本单（task_1797094263180_17） | 差 |
|---|---|---|---|
| 定向（`src/world` + `src/hud` + `src/app/__tests__/persistence`） | 1270 通过（口径窄：只 `src/world` + `src/hud/__tests__/day-replay.test.ts`） | **3833 通过 / 0 失败**（口径按 SPEC 验收命令） | 口径变宽 + 本单新增 4 条 |
| 全量 `npx jest` | 11135 通过 / 0 失败（668 套件） | **11158 通过 / 0 失败**（672 套件） | +23 用例（**基线前移带来 +19**：3 个新合并的 task 各带用例；**本单新增 +4**：replay-pose） |

### 5.2 环境修缮（不算改动，是必要的环境修复）

仓内 `node_modules/@stratix-rts/task-engine` 的软链**原本指向别的任务工作区**
（`task_1797091811197_5/worktree`）⇒ 按惯例重指到本检出并重建
（`ln -sfn … && npm --prefix packages/task-engine run build`）后才跑的验收。
这是**软链指向问题**，不是本单代码问题（`node_modules/` 不在版本控制面内）。

---

## 6. 证据件与可复现性

| 件 | 路径 | 本单复现结果 |
|---|---|---|
| 演示脚本 | `scripts/pose-projection-demo.ts` | `npx tsx scripts/pose-projection-demo.ts` 跑通 |
| ASCII 帧 | `reports/weak-model/pose-projection-20261213-frame.txt` | 重跑后**逐字节相同**（`git status` 干净） |
| SVG 帧 | `reports/weak-model/pose-projection-20261213-frame.svg` | 重跑后**逐字节相同** |
| PNG 截图 | `reports/weak-model/pose-projection-20261213-frame.png` | 用系统 chromium 重新渲染，**内容一致**（`ch_a` 在 t1 锚点 + 红点、`ch_b` 蓝色 pinned 点、t1/t2/t3 三座建筑） |
| 上轮报告 | `reports/weak-model/pose-projection-20261213.md` | 保留（第一轮的事实记录） |
| **本单报告** | `reports/weak-model/pose-projection-r2-20261213.md` | 本文件 |

帧里能一眼看出的三件事（脚本自己打出来的原话）：

```
  ch_a  (1447, 1200)  source=projected  phase=completed
  ch_b  (2400, 300)   source=pinned     phase=running
[采样] 180 秒窗口按 60 秒网格切 3 格 → 保留 2 帧（节拍 5 条 ⇒ 压掉 1 格静止）
[待命位] ch_c 的基地待命位 = (1404, 2280)
[仲裁] ch_b 手动摆位压过设施锚点 ⇒ source=pinned (2400, 300)
```

---

## 7. 边界自检（本单动了什么、没动什么）

### 7.1 落盘路径全清单（vs 本单 allowed 逐条核对）

| 落盘文件 | 在 allowed 里？ | 备注 |
|---|---|---|
| `src/world/objects/pose-projection.ts` | ✔ `src/world` | 上轮实现，原样捡回 |
| `src/world/objects/replay-board.ts` | ✔ `src/world` | 同上 |
| `src/world/scenes/BattlefieldScene.ts` | ✔ `src/world` | 同上 |
| `src/world/objects/__tests__/pose-projection.test.ts` | ✔ `src/world` | 同上 |
| `src/world/objects/__tests__/replay-pose.test.ts` | ✔ `src/world` | **本单新增**（4 条用例） |
| `src/hud/components/replay/replay-projection.ts` | ✔ `src/hud/components/replay` | 上轮实现 |
| `src/hud/components/replay/replay-controller.ts` | ✔ `src/hud/components/replay` | 上轮实现 |
| `src/hud/__tests__/day-replay.test.ts` | ✔ `src/hud/__tests__` | 上轮实现 |
| `src/stratix-database/StratixDatabase.ts` | ✔ 明列 | 上轮实现 |
| `src/app/services/persistence/game-save-coordinator.ts` | ✔ 明列 | 上轮实现 |
| `src/app/main/main-entry.ts` | ✔ 明列 | 上轮实现 |
| `src/core/types.ts` | ✔ 明列 | 上轮实现 |
| `src/electron/main.ts` | ✔ 明列 | 上轮实现 |
| `scripts/pose-projection-demo.ts` | ✔ 明列 | 上轮实现 |
| `src/app/__tests__/persistence/game-save-coordinator.test.ts` | ✔ `src/app/__tests__` | 上轮实现 |
| `src/app/__tests__/persistence/unit-position-instance-id.test.ts` | ✔ `src/app/__tests__` | 上轮实现 |
| `reports/weak-model/*` | ✔ `reports` | 上轮报告 + 帧 + **本单报告** |

⇒ **19 个落盘文件全部在 allowed 内，本单零越界。**

### 7.2 forbidden 清单：**一个都没碰**

| forbidden | 确认 |
|---|---|
| `src/app/services/cli-transport` | 未动（本单改动面里没有该目录的文件） |
| `src/stratix-gateway` | 未动（上轮撞过 `ix-02-downlink-e2e.test.ts` 的期望 ⇒ 换了方案绕开，不是改它的期望） |
| `src/app/services/persistence` 其它文件 | 未动（`game-save-dao.ts` / `character-record.ts` / `instance-loader-node.ts` 等一律未碰） |
| `docs` | 未动 |
| 主检出 / 其它任务工作区 / 上轮分支 | 未动（全程只在 `task_1797094263180_17/worktree` 里落盘；上轮分支只读） |

### 7.3 并行任务避让

本单**没有**碰 `src/app/services/persistence/instance-loader-node.ts`、`character-task-dao.ts`、
`task-service.ts`（S2 对账分流）以及 `src/stratix-gateway`（沙箱）—— 一个字都没动。

### 7.4 自查：有没有踩自己的纪律

- **不准放弃**：上轮失败的是**收尾口径**不是实现 ⇒ 本单先核基线祖先关系（`git merge-base --is-ancestor`）再决定 cherry-pick，
  而不是直接拷文件（拷文件会丢掉上轮 19 个文件之间的相互一致性）。
  接缝 ① 卡在 forbidden 文件 ⇒ **没甩锅**，把三处确切位置（`game-save-dao.ts:136`、`:431`、`character-record.ts:157`）
  和下一单改法逐条写出来。
- **不准甩锅**：本单**主动补**了上轮没测的消费端（§4.2），不是只做捡回 + 写报告。
- **完成必须验证**：typecheck / 定向 jest / 全量 jest / arch:scan / eslint **全跑过并贴原始输出**（§5）；
  演示脚本**跑过**、帧**重跑并验逐字节相同**、PNG**重新渲染验内容一致**（§6）。
- **最小变更**：投影实现与接线**一行未改**；本单只加了一个测试文件 + 一份报告。
- **性能**：投影是纯计算、无 IO；采样是一趟扫描 + 一趟分桶（O(事件数 + 格数)）；
  回放条目仍受 `capReplayEntries`（600 条）封顶 ⇒ 数据不会无限涨。
- **硬件保护**：jest 全程 `--maxWorkers=2`、单跑不并发；typecheck / eslint / jest 串行执行，未并行开 CPU 密集任务。

---

## 8. 一句话总结

**上轮不是实现错，是落盘路径没对合同**（6 个文件越界，且只自查出 3 个）。
本单把实现原样捡回（`3ccf96a9` → cherry-pick `3f0985e7`，语义逐字未变），
给出一张**逐文件**的「为什么必须动 + 不动会怎样」对照表（§3，六个文件全部在本单合同内），
补上了上轮唯一真缺的一环——**消费端**的投影落位测试（4 条），
并把两个补不了的接缝写清楚位置与出路（§4.3）。全绿：typecheck 0 错、定向 3833、全量 11158、0 失败。
