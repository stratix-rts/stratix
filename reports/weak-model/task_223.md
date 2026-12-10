# task_223 执行报告（S3 · OpenClaw 通道 · 砌墨）

**任务**：S3 —— Atlas 投影扩字段：待办数（项目级 / 单位级）与单位五型计数，一路带到 RTS 画布的项目总览项。**纯数据层，不做界面。**

**前情**：原 LRA task_223「Atlas 指标入画布：活跃 / 在制 / 待办直接渲染在地图上」，设计稿（MiniMax-M4，2026-12-07）拆成 S1–S10；本单是其中唯一纯逻辑的一片 —— 给「地图上的指标」备齐数据。分支 `autopilot/mission-223-s3-projection-fields`，基线 = master `3a8f4bb3`。

**结论一句话**：合同 A–E 逐条落地，四条验收命令真实跑完全绿（17 套 166 条 0 失败 · 三段 typecheck 零诊断 · ESLint 零输出 · `git diff --check` 零输出），一个 commit；**7 处自行裁决 / 与合同字面不一致**（第三节），全部列出来等父会话裁决。先把状态画清楚 —— 这一片只负责把「待办几条、五型各几个」算对、标清「未知」，画笔留给后面的施工。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 砌墨（OpenClaw 通道 worker） |
| 模型名 | 环境变量 `ANTHROPIC_MODEL`：**没有**（未设置）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796647803401_4/worktree` |
| 分支 | `autopilot/mission-223-s3-projection-fields` |
| 基线 HEAD（开工时） | `3a8f4bb3`（Merge pull request #128 from stratix-rts/autopilot/task-222-copilot-toolbar-final） |
| 开工时间（UTC） | `2026-12-07T12:50:09Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测；定位 worktree 的同一条命令） |
| 四条验收命令跑完（UTC） | `2026-12-07T13:07:05Z`（同上；第二遍四条全部跑完、`git diff --check` 之后的最后一次实测；第一遍跑完于 `13:01:21Z`，两遍之间只把 `bus-adapter.ts` 的类型 import 换成合同字面的写法，见裁决 1） |
| 交表时间（UTC） | `2026-12-07T13:08:18Z`（同上；收尾阶段实测 —— 四条验收命令第二遍跑完之后、`git add` / `git diff --cached --check` / `git commit` 之前） |
| 质量返修轮数 | 0 |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只含写范围内 3 个源码 + 3 个测试 + 本报告） |
| 既有断言改动 | **0 条**。三个测试文件的 diff **没有一行删除**（`git diff -U0 \| grep '^-[^-]'` 在测试文件上为空）；只在文件末尾 / 既有用例之后**追加** |
| 补过字段的夹具文件 | **1 个**（`src/world/objects/__tests__/project-overview-layer.test.ts`，`item()` 夹具第 78–79 行） |
| `packages/task-engine/**` | 一个字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…`，与 task_222 报告里的一致） |
| `src/core/types.ts` / `src/hud/**` / `src/world/objects/**` / `src/world/scenes/**` / `src/app/**` 的生产代码 | 一个字未动 |

改动统计（写本报告之前，`git diff --stat`）：

```
 src/core/__tests__/atlas-projection.test.ts        | 120 +++++（只追加：既有 import 加 2 个名字 + 新增一行 import + 文件末尾 1 个 describe 5 条用例）
 src/core/project/atlas-projection.ts               |  61 ++-
 src/core/project/instance-display.ts               |  22 +-
 src/world/__tests__/bus-adapter.test.ts            |  84 ++++（只追加：既有 describe 里插入 1 条用例）
 src/world/bridge/bus-adapter.ts                    |  17 +++（纯新增：一行 import type + 接口两个字段 + 两条路各带两个字段）
 src/world/objects/__tests__/project-overview-layer.test.ts |   3 +（夹具补两个字段）
 6 files changed, 305 insertions(+), 2 deletions(-)
新增：reports/weak-model/task_223.md（本报告）
```

全 diff 里**被改写的原有行只有 2 行**，都是 core 源码上的注释 / import（没有一行是可执行逻辑的改写；`bus-adapter.ts` 是纯新增，三个测试文件也是纯新增）：

- `atlas-projection.ts:17`：既有 import 语句加了一个名字（`countQueuedTasks`）；
- `instance-display.ts:3`：文件头注释「四份口径」→「五份口径」（见裁决 2）。

---

## 二、合同 A–E 逐条「做了什么」

### A. `src/core/project/instance-display.ts` ✅

- **`countQueuedTasks`（76 行）**：紧跟在 `countActiveTasks`（53 行）之后新增并导出；签名与合同一致 —— `countQueuedTasks(tasks: readonly CharacterTask[]): number`，只数 `status === 'queued'`。JSDoc 写明「与 countActiveTasks 同一口径 —— 只数相态，不判归属」「是三相之和里 queued 那一相的切片」。
- `countActiveTasks` 函数本体**一个字未动**（diff 里它没有任何改动行）。

### B. `src/core/project/atlas-projection.ts` ✅

1. **`AtlasUnitSummary.queuedTaskCount`（37 行，JSDoc 30–36 行）**：该单位**自己**的排队任务数 —— `task.characterId === unit.characterId` 且 `status === 'queued'`；单位没有 `characterId`（`null` / 缺省 / 空串，与 `resolveAtlasUnitStatus` 同用真值判断）⇒ `0`。JSDoc 写明来源（`summarizeAtlasUnits` 入参的 `CharacterTask` 表）、相位（只有 queued）、缺省（未归属 = 确实为零，不是未知）。
2. **`AtlasInstanceSummary.queuedTaskCount`（65 行，JSDoc 56–64 行）**：`countQueuedTasks(entities.tasks)` —— 来源 = 调用方按副本 scope 过滤后喂进来的 `CharacterTask` 表；与 `activeTaskCount` 同源切分；「缺省不编造」写明：实体没读到（数据源失败 ⇒ 调用方给空表）时就是 0，那种情况看 `anomalies.serviceError`。
3. **`AtlasInstanceSummary.unitStatusCounts`（73 行，JSDoc 66–72 行）**：`Readonly<Record<AtlasUnitStatus, number>>`；来源 = 对 `units`（`summarizeAtlasUnits` 的结果）逐条按**已判好**的 `status` 数出来，不另写状态判定；五个值之和恒等于 `units.length`；没有单位 ⇒ 五个 0。
4. **`countAtlasUnitStatuses`（215–229 行，导出的纯函数）**：入参 `readonly AtlasUnitSummary[]`，初始化五键全 0，逐条 `counts[unit.status] += 1`，结果 `Object.freeze`。`resolveAtlasUnitStatus` 与 `UNIT_COLORS` **一字未动**。
5. **`summarizeAtlasUnits`（190–206 行）**：映射里补 `queuedTaskCount: countUnitQueuedTasks(unit, tasks)`（202 行），同一份 `tasks` 入参。私有助手 `countUnitQueuedTasks`（181–184 行）见裁决 3。
6. **`projectAtlasInstance`（232 行起）**：235 行 `const queuedTaskCount = countQueuedTasks(entities.tasks);`；259–260 行把 `queuedTaskCount` 与 `unitStatusCounts: countAtlasUnitStatuses(units)` 带进冻结摘要。
7. import（17 行）：`countQueuedTasks` 从 `./instance-display` 引入。

### C. `src/world/bridge/bus-adapter.ts` ✅

- **`ProjectOverviewItem`（119 行起）**：新增 `readonly queuedTaskCount: number | null`（131 行）与 `readonly unitStatusCounts: Readonly<Record<AtlasUnitStatus, number>> | null`（136 行），各带 JSDoc 写明「只有当前副本有真实值；非当前副本 ⇒ null（未知），不回落成 0」。
- **当前副本那条路**（现算 `projectAtlasInstance`）：166–167 行 `queuedTaskCount: summary.queuedTaskCount` / `unitStatusCounts: summary.unitStatusCounts`（直接取摘要上的值；`unitStatusCounts` 与摘要共享同一个冻结对象，没有深拷贝）。
- **非当前副本那条路**（读 `instance.overview`）：184–185 行**一律 `null`**（带注释「缓存摘要没有这两项 ⇒ 未知；不拿 0 冒充已知为零」）。`src/core/types.ts` 未改。
- **`AtlasUnitStatus` 类型**：55 行 `import type { AtlasUnitStatus } from '../../core/project/atlas-projection';` —— 单独一条 `import type` 语句，紧跟既有的运行时 import（54 行原样未动）；**不引入任何运行时值**。路径深度见裁决 1。

### D. 测试 ✅（只增）

**`src/core/__tests__/atlas-projection.test.ts`** —— 文件末尾追加一个 describe「Atlas 投影扩字段：排队数与单位五型计数（task_223 / S3）」，5 条用例（243 / 252 / 261 / 291 / 301 行）：

| # | 用例 | 钉住什么 |
|---|---|---|
| 1 | `countQueuedTasks 只数 queued…` | queued ×2 + running + awaiting_approval + completed ⇒ **2**；空数组 ⇒ **0**；附加：failed + cancelled ⇒ 0 |
| 2 | `projectAtlasInstance：同一份任务集 ⇒ …` | `activeTaskCount === 4`（三相之和）、`queuedTaskCount === 2` |
| 3 | `单位摘要只数自己的 queued…` | 甲 1 条 queued + 1 条 running ⇒ `queuedTaskCount === 1` 且 `status === 'executing'`；乙没任务 ⇒ 0；`characterId: null` 的未归属单位 ⇒ 0；表里还有一条「无单位角色」的 queued，不被认领到任何单位头上；副本级 = 2；单位摘要被冻结 |
| 4 | `summarizeAtlasUnits：characterId 为 null / 缺省…`（合同之外多写的一条） | `characterId: null` 与 `characterId: undefined` 两种未归属单位都 ⇒ `queuedTaskCount === 0`，状态色照旧 `idle / gray` |
| 5 | `unitStatusCounts：五个单位覆盖五型…` | 各 1、和 = `units.length` = 5；`Object.keys().sort()` 恰为五键；`Object.isFrozen` 为 true；空单位 ⇒ 五个 0；附加：同型多个要累加（2 idle + 1 executing）、`countAtlasUnitStatuses([])` ⇒ 五个 0 |

**`src/world/__tests__/bus-adapter.test.ts`** —— 既有 describe「全项目总览 state → DTO（task_239_02_01）」第一条用例之后插入 1 条用例（1076 行起），照既有用例的挂法（`createWorldBridge` + `syncProjectOverview` 端口 + `emitState`）：

- state 里混着 wsp_a（当前）/ wsp_b（带旧的四字段 `overview` 缓存）/ wsp_c（无缓存）三个副本，以及 wsp_b 的单位与任务；
- **当前副本** wsp_a：`activeTaskCount: 3`、`queuedTaskCount: 2`、`unitStatusCounts: { idle: 1, executing: 1, failed: 0, completed: 0, offline: 0 }`，且被冻结 —— 证明字段**真的送到了场景端口**，别的副本的单位 / 任务一条都没算进来；
- **非当前副本** wsp_b（缓存摘要只有旧的四个字段）：`toMatchObject({ queuedTaskCount: null, unitStatusCounts: null })` —— 钉住「是 null 不是 0」；
- **连缓存都没有的** wsp_c：同样两项 `null`。

**补字段的夹具**：`src/world/objects/__tests__/project-overview-layer.test.ts` 的 `item()`（69–84 行）补 `queuedTaskCount: null,`（78 行）与 `unitStatusCounts: null,`（79 行，77 行一行注释说明取值）。取值理由见裁决 4。**其它 13 个候选文件一个字没动** —— 它们里面没有手写这三个接口的完整字面量（见第五节「核对」）。

### E. 报告 ✅

本文件。

---

## 三、自行裁决 / 与合同字面不一致（请父会话逐条裁决）

按「影响面从大到小」排，每条带撤回成本。

| # | 事项 | 合同怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| 1 | **`AtlasUnitStatus` 的 import 路径深度** | C：「从 `../../../core/project/atlas-projection` 以 `import type` 引入」 | `import type { AtlasUnitStatus } from '../../core/project/atlas-projection';`（`bus-adapter.ts:55`，**两层** `../`；写法照合同 = 单独一条 `import type` 语句） | `src/world/bridge/` 到 core 是 `../../core/…`，同文件既有 import（54 行）就是这个路径；合同写的三层 `../` 会解析到 `src/` 之外的 `<仓库根>/core/`，那里没有这个文件。写法上合同怎么写就怎么写（中途曾用内联 `type` 修饰符，两种写法 ESLint 实测都是退出码 0，最后换回合同字面的写法） | 不适用（合同路径在现在的文件位置下解析不到） |
| 2 | **`instance-display.ts` 文件头注释改了一行** | A：只说「在 `countActiveTasks` 旁边新增并导出」「`countActiveTasks` 一个字不改」 | 顺手把文件头（3–4 行）的「四份口径的**唯一**出处」改成「五份口径…」并加一行 `@since task_223 / S3` 说明 | 不改的话文件头会说这份文件只有四份口径，与事实不符 —— 下一个人读头注释会被骗。`countActiveTasks` **函数本体**一字未动（合同那句话管的是函数） | 还原 2 行 |
| 3 | **单位级 queuedTaskCount 的数法：复用 A 的函数 + 一次 `filter`** | B.4：「在现有映射里补 `queuedTaskCount`（同一份 `tasks` 入参里数）」 | 私有助手 `countUnitQueuedTasks(unit, tasks)`（`atlas-projection.ts:181–184`）：没有 `characterId` ⇒ 0；否则 `countQueuedTasks(tasks.filter((task) => task.characterId === unit.characterId))` | 「什么算 queued」只有 A 那一处定义 —— 不在 `summarizeAtlasUnits` 里再写一遍 `=== 'queued'`（两处字面量迟早漂移）。代价：每个有 `characterId` 的单位多一次小数组分配，与紧邻的 `resolveAtlasUnitStatus` 既有写法同款；上限 = 64 单位 × 100 任务 = 6400 次比较 / 次投影（`MAX_CHARACTERS_PER_INSTANCE` / `MAX_TASKS`），对每次 state 广播可忽略 | 改成零分配的内联循环（约 6 行） |
| 4 | **`project-overview-layer.test.ts` 夹具补的是 `null`，不是合同兜底说的 0 / 五个 0** | D 夹具规则：「值按该夹具的数据如实填，没有单位 / 任务的就填 0 / 五个 0」 | `item()` 默认夹具补 `queuedTaskCount: null, unitStatusCounts: null` | 「如实」优先于兜底：该夹具默认 `current: false`，且 `active / activeTaskCount / hasAnomaly / directoryMissing` 四个字段都有值 —— 这正是合同 C 里「非当前副本读缓存摘要」那条路，**生产代码在这条路上给的就是 null**。填 0 会让一个非当前夹具带着生产里不可能出现的「已知为零」，还与同文件既有用例「缺失摘要显示未知」（把 `active / activeTaskCount / hasAnomaly` 改成 null）自相矛盾。既有用例 `item({ current: true })` 没动（它继承 null；那条用例不读这两个字段，断言不变） | 改夹具两行 |
| 5 | **新增用例比合同多 1 条、附加断言若干** | D.1 列了 4 组；D.2 列了 1 组 | core 写了 5 条 `it`（多一条 `summarizeAtlasUnits` 直测 `characterId` 为 null / 缺省）；另外在第 1 条里附加 failed / cancelled ⇒ 0，在第 5 条里附加「键恰为五键」「同型累加」「`countAtlasUnitStatuses([])`」 | 都是只增；多出来的那条钉的是「未归属」的两种数据形态（`null` 与字段缺省）—— `UnitView.characterId` 是可选字段，两种都合法 | 删 1 条 `it` / 几行 `expect` |
| 6 | **`bus-adapter` 新用例走 bridge，不直调 `projectOverviewItems`** | D.2：「当前副本的项带真实值；非当前副本 ⇒ 两项都是 null」（没规定怎么拿） | 照既有第一条用例的挂法：`createWorldBridge` + 端口收 `syncProjectOverview` + `emitState`，断言端口收到的三条 | 断言的是**场景端口实际收到的东西**（任务标题说的「带到项目总览项」），而不是函数返回值；副作用：不用动文件顶部的 import 块，diff 是纯插入 | 换成直调（约 10 行） |
| 7 | **core 测试文件顶部的 import 块有改动** | 「只许追加用例与给字面量补字段」 | `atlas-projection.test.ts` 顶部 import 多了 `countAtlasUnitStatuses` / `summarizeAtlasUnits` 两个名字，并新增一行 `import { countActiveTasks, countQueuedTasks } from '../project/instance-display';`（9 行） | 新用例要用这几个符号，属于追加用例的必要接线；不碰任何既有断言 | — |

**不在本单范围、但下游（S4+）会撞上的事实**（只报备，不越界去做）：

- **非当前副本的 `queuedTaskCount` / `unitStatusCounts` 恒为 `null`。** 画布上要给非当前副本也画「待办 N」与五型计数，得先给缓存摘要 `ProjectInstanceOverviewSummary`（`src/core/types.ts:1258`）扩这两个字段，再让填 `instance.overview` 的那一侧算出来 —— 合同明说 `src/core/types.ts` 不改。
- 顺带核对：`src/**` 的**生产代码里没搜到任何写 `instance.overview` 的地方**（`grep -rnE '\boverview\b'`，排除测试与相机全景 `camera.overview`：只有 `src/core/types.ts:1318` 的类型声明与 `bus-adapter.ts` 的读取）。也就是说现在的真实数据走到非当前副本时，`active / activeTaskCount / hasAnomaly` 本来就是 `null`；只有测试夹具 / 外部快照会带缓存摘要。

---

## 四、验证命令的真实输出摘要

按合同顺序**真实执行**（本 worktree 内；CPU 密集命令串行，一条跑完再跑下一条；每条单独取真实退出码，不经管道吞掉）。

### 1) 受影响 + 架构铁律 Jest

```
npx jest src/core/__tests__/atlas-projection.test.ts src/core/__tests__/project-overview-click-runtime.test.ts \
  src/app/__tests__/atlas-projection-service.test.ts src/app/__tests__/persistence/atlas-projection-source-node.test.ts \
  src/app/__tests__/atlas-copilot-service.test.ts src/app/__tests__/rts-focus-search.test.ts \
  src/app/__tests__/rts-overview-chrome.test.ts src/app/__tests__/project-overview-click.test.ts \
  src/hud/__tests__/atlas-screen.test.ts src/hud/__tests__/bus-adapter.test.ts src/world/__tests__/bus-adapter.test.ts \
  src/world/__tests__/project-overview-wiring.test.ts src/world/objects/__tests__/project-overview-layer.test.ts \
  src/hud/components/rts-focus-search/rts-focus-search.test.ts src/architecture --runInBand
```

退出码 **0**（实测时间 `2026-12-07T13:06:18Z`）。末四行：

```
Test Suites: 17 passed, 17 total
Tests:       166 passed, 166 total
Snapshots:   0 total
Time:        9.092 s, estimated 10 s
```

分套（按日志里的 ✓ 计数，合计 166）：`core/atlas-projection` **11**（既有 6 + 新 5）· `world/bus-adapter` **59**（既有 58 + 新 1）· `world/project-overview-layer` 4 · `world/project-overview-wiring` 4 · `core/project-overview-click-runtime` 1 · `app/atlas-projection-service` 2 · `app/atlas-projection-source-node` 2 · `app/atlas-copilot-service` 8 · `app/rts-focus-search` 6 · `app/rts-overview-chrome` 9 · `app/project-overview-click` 2 · `hud/atlas-screen` 20 · `hud/bus-adapter` 9 · `hud/rts-focus-search` 8 · `architecture-laws` 14 · `lint-waivers` 4 · `task-engine-boundary` 3。架构铁律无违规。

> **改动前的基线**（开工后、动代码之前跑的同一条命令）：`Test Suites: 17 passed, 17 total · Tests: 160 passed, 160 total · Time: 10.824 s`，退出码 0。160 + 6 条新用例 = 166，对得上；既有 160 条一条没红。

### 2) 三段 typecheck

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
```

三条退出码都是 **0**（分别实测 `0 / 0 / 0`），三份日志里 `error TS` 计数都是 **0**（tsc 无任何诊断输出）。三条都以 `build:task-engine` 结束，fingerprint 三次相同：

```
fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9
```

（与 task_222 报告里记的一致 ⇒ `packages/task-engine/**` 源码确实没动。）

> **四条命令跑了两遍**：第一遍（`13:00:23Z`–`13:01:21Z`，`bus-adapter.ts` 的类型 import 还是内联写法）四条全绿（Jest `Time: 8.979 s`）；随后把那行换成合同字面的单独 `import type` 语句（源码有变 ⇒ 不拿旧结果充数），**第二遍从第 1 条重新按顺序跑**，上面记的是第二遍的数字（第 2–4 条完成于 `13:07:05Z`）。两遍的套数 / 条数 / 退出码完全相同。

### 3) ESLint（只列三个源码文件）

```
npx eslint --max-warnings 0 src/core/project/atlas-projection.ts src/core/project/instance-display.ts src/world/bridge/bus-adapter.ts
```

退出码 **0**，**输出 0 行**。

### 4) 空白 / 冲突检查

```
git diff --check  → 退出码 0（无输出）
```

（本报告是新文件，`git diff --check` 不覆盖未跟踪文件，所以最后一步先 `git add` 再跑 `git diff --cached --check`，结果见第五节末尾。）

### 5) 补充检查（合同清单之外，不计入交付门禁；**不是**全量 Jest）

合同说不要跑全量 Jest。我只把「直接 import 了被改模块、但不在验收清单里」的测试文件额外跑了一遍（串行），确认新字段没有撞到别处的 `toEqual` / 快照：

```
npx jest <33 个文件：src/app/__tests__ 5 个 · src/app/services/remote-store/__tests__ 2 个 ·
  src/hud/__tests__ 17 个 · src/stratix-gateway/…/world-sync/__tests__ 1 个 · src/world/__tests__ 8 个> --runInBand
→ 退出码 0 · Test Suites: 33 passed, 33 total · Tests: 521 passed, 521 total · Time: 24.134 s
```

---

## 五、写范围核对与「要不要补字段」的盘点

`git status --short`（写本报告之前）：

```
 M src/core/__tests__/atlas-projection.test.ts
 M src/core/project/atlas-projection.ts
 M src/core/project/instance-display.ts
 M src/world/__tests__/bus-adapter.test.ts
 M src/world/bridge/bus-adapter.ts
 M src/world/objects/__tests__/project-overview-layer.test.ts
```

全在写范围内（生产代码 3 个 = 合同点名的 3 个；测试 3 个都在十四个之列；报告 = 新增的本文件）。

**合同列的十四个测试文件逐个核对**（`typecheck:tests` 的 `tsconfig.test.json` 包含 `src/**/*` 全部测试 ⇒ 它零诊断即证明没有漏补的完整字面量）：

| 文件 | 处置 | 说明 |
|---|---|---|
| `src/core/__tests__/atlas-projection.test.ts` | 追加用例 | 第 130 / 141 行两处 `units: [{ … statusColor … }]` 字面量在 `toMatchObject` 里（部分匹配，不要求字段齐），**无需补** |
| `src/world/__tests__/bus-adapter.test.ts` | 追加用例 | 既有的 `expect.objectContaining` 是子集匹配，断言不动 |
| `src/world/objects/__tests__/project-overview-layer.test.ts` | **补字段** | `item()` 返回完整 `ProjectOverviewItem`，必须补（78–79 行） |
| `src/app/__tests__/atlas-projection-service.test.ts` | 未动 | 断言全在 `toMatchObject` 里 |
| `src/app/__tests__/persistence/atlas-projection-source-node.test.ts` | 未动 | 只测数据源，不手写摘要 |
| `src/hud/__tests__/atlas-screen.test.ts` | 未动 | 用真实 `buildAtlasProjection` |
| `src/app/__tests__/atlas-copilot-service.test.ts` | 未动 | 用真实 `buildAtlasProjection` |
| `src/app/__tests__/rts-focus-search.test.ts` | 未动 | 用真实 `projectOverviewItems` |
| `src/app/__tests__/rts-overview-chrome.test.ts` | 未动 | 只读源码文本 |
| `src/app/__tests__/project-overview-click.test.ts` | 未动 | 走真实 bridge |
| `src/hud/__tests__/bus-adapter.test.ts` | 未动 | 不涉及这三个接口 |
| `src/world/__tests__/project-overview-wiring.test.ts` | 未动 | 只读源码文本 |
| `src/core/__tests__/project-overview-click-runtime.test.ts` | 未动 | 不涉及这三个接口 |
| `src/hud/components/rts-focus-search/rts-focus-search.test.ts` | 未动 | 第 22 行的 `activeTaskCount: null` 属于 `RtsFocusSearchProject`（该组件自己的类型），不是 `ProjectOverviewItem` |

**写范围外、带同名字段但属于别的类型的文件**（已逐个看过，都不是这三个接口，无需也不许动）：`src/world/__tests__/instance-ceremony.test.ts`（`InstanceNameplateData`）、`src/core/__tests__/atlas-copilot.test.ts`（`AtlasCopilotProjectContext`）、`src/hud/__tests__/lobby-panel.test.ts`（大厅卡片自己的 `activeTaskCount`）。

**越界补字段：0 个。**

**最终空白检查**（写完本报告之后）：

```
git diff --check              → 退出码 0（无输出；覆盖 6 个已跟踪的改动文件）
git add <七个路径>
git diff --cached --check    → 退出码 0（无输出；把未跟踪的本报告也一并覆盖进来）
```

（对未跟踪文件先单独试过 `git diff --no-index --check /dev/null reports/weak-model/task_223.md`：**输出为空**；它的退出码是 1，那是 `--no-index` 隐含 `--exit-code` 的「两文件有差异」，不是检查失败 —— 对已知干净的 `task_222.md` 跑同一命令同样是退出码 1 + 空输出。另用 `grep -cE '[[:space:]]+$'` 数过本报告的行尾空白行 = 0、制表符行 = 0。）

**提交**：一个 commit，message 含 `task_223` 与 `S3`；提交后 `git status --short` 为空。
