# task_223 执行报告（S4a · OpenClaw 通道 · 砌墨）

**任务**：S4a —— 总览项 DTO 补全（`units` / `anomalyLabels`）+ 项目标记 2.0 的数据模型（纯函数，不画图）。**纯数据层，不碰 Phaser。**

**前情**：原 LRA task_223「Atlas 指标入画布」，设计稿（MiniMax-M4，2026-12-07，`dispatch-specs/m4-design-223/design-m4-atlas-to-canvas.md` §2）拆片施工。S3（PR #131）已经把 `queuedTaskCount` 与 `unitStatusCounts` 带到 `ProjectOverviewItem`；本单再补两个字段，并新写一个不依赖 Phaser 的模型模块，把一条总览项翻译成「标记上每个槽位该画什么」。画图是下一单 S4b。分支 `autopilot/mission-223-s4a-marker-model`，基线 = master `b7f85275`。

**结论一句话**：合同 A–F 逐条落地，四条验收命令在最终树上真实跑完全绿（9 套 142 条 0 失败 · 三段 typecheck 零诊断 · ESLint 零输出 · `git diff --check` 零输出），一个 commit；**8 处自行裁决 / 与合同字面不一致**（第三节），全部列出来等父会话裁决。中途 ESLint 红过一次（新文件漏了一个组间空行），修掉后四条从头重跑，没有拿旧结果充数。先把状态画清楚 —— 这一片只负责把「0」和「—」分清、把「未知」原样带到模型里，画笔留给 S4b。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 砌墨（OpenClaw 通道 worker） |
| 模型名 | 环境变量 `ANTHROPIC_MODEL`：**没有**（未设置）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796651517709_6/worktree` |
| 分支 | `autopilot/mission-223-s4a-marker-model` |
| 基线 HEAD（开工时） | `b7f85275`（Merge pull request #131 from stratix-rts/autopilot/m4-s3-s1-final） |
| 开工时间（UTC） | `2026-12-07T13:52:05Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测；定位 worktree 的同一条命令） |
| 改动前基线（UTC） | `2026-12-07T13:53:28Z`（动代码之前跑同一条验收 Jest：8 套 101 条全绿） |
| 四条验收命令跑完（UTC） | `2026-12-07T14:09:02Z`（同上；**最终树**上按合同顺序 1→4 重跑的最后一次实测 —— Jest `14:08:06Z`–`14:08:13Z`、三段 typecheck `14:08:20Z`–`14:08:51Z`、ESLint `14:08:59Z`、`git diff --check` `14:09:02Z`） |
| 交表时间（UTC） | `2026-12-07T14:11:07Z`（同上；四条验收在最终树上跑完之后、补充检查与变异自检之后、写本报告与 `git add` / `git commit` 之前） |
| 质量返修轮数 | 父会话返修 **0** 轮；自检中返修 **1** 轮（ESLint `import/order` 组间空行，见第四节 3） |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只含写范围内 3 个源码 + 4 个测试 + 本报告） |
| 既有断言改动 | **0 条**。7 个改动文件里**被改写的原有行只有 2 行**，都是 `bus-adapter.ts` 的 import（54–55 行，各加名字）；其余全部是纯新增（`git diff -U0 \| grep '^-[^-]'` 在另外 6 个文件上为空） |
| 补过字段的夹具文件 | **1 个**（`src/world/objects/__tests__/project-overview-layer.test.ts`，`item()` 夹具 81–82 行） |
| `packages/task-engine/**` | 一个字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…`，与 S3 / task_222 报告里的一致） |
| `src/world/objects/project-overview-layer.ts` / `src/world/scenes/**` / `src/hud/**` / `src/app/**` 的生产代码 | 一个字未动 |

改动统计（写本报告之前，`git diff --stat`）：

```
 src/core/__tests__/atlas-projection.test.ts        |  80 ++++（只追加：import 块纯插入 2 行 + 文件末尾 1 个 describe 6 条用例）
 src/core/project/atlas-projection.ts               |  23 ++++（只追加：文件末尾 1 个导出；原有行零改写）
 src/world/__tests__/bus-adapter.test.ts            |  77 ++++（只追加：S3 用例之后插入 1 条用例）
 src/world/bridge/bus-adapter.ts                    |  20 +-（import 2 行各加名字 + 接口两个字段 + 两条路各带两个字段）
 src/world/camera/__tests__/project-overview-marker.test.ts | 500 ++++（新）
 src/world/camera/project-overview-marker.ts        | 198 ++++（新）
 src/world/objects/__tests__/project-overview-layer.test.ts |   3 +（夹具补两个字段 + 1 行注释）
 7 files changed, 899 insertions(+), 2 deletions(-)
新增：reports/weak-model/task_223_s4a.md（本报告）
```

---

## 二、合同 A–F 逐条「做了什么」

### A. `src/core/project/atlas-projection.ts` ✅（只追加一个导出）

- **`atlasAnomalyLabels`（297–304 行，JSDoc 284–296 行）**：文件末尾追加，签名与合同一致 —— `(summary: Pick<AtlasInstanceSummary, 'anomalies' | 'directoryMissing'>): readonly string[]`。三个 `if` 各自只认严格的 `=== true`，按 目录丢失 → 服务异常 → 待审批 收集；结果 `Object.freeze`（空数组也冻结）；不改入参。目录丢失读的是摘要顶层 `directoryMissing`（合同原文）。
- 既有函数、既有常量一行未动（该文件 diff 里删除行数 = 0）。

### B. `src/world/bridge/bus-adapter.ts` ✅

- **import（54–55 行）**：54 行 `import { atlasAnomalyLabels, projectAtlasInstance } from '../../core/project/atlas-projection';`（名字加进既有的那一条语句，紧挨着 `projectAtlasInstance`）；55 行既有的 `import type` 多带一个 `AtlasUnitSummary`（`units` 字段的类型要用）。
- **`ProjectOverviewItem`（137–147 行）**：`unitStatusCounts` 之后追加 `readonly units: readonly AtlasUnitSummary[] | null;`（142 行）与 `readonly anomalyLabels: readonly string[] | null;`（147 行）。文档注释用的是合同给的两句，另加 `@since task_223 / S4a` 与「不回落成空数组（空数组 = 确实没有，是另一种事实）」。
- **当前副本那条路**（现算 `projectAtlasInstance`）：179 行 `units: summary.units`（与摘要共享同一个冻结数组，不深拷贝）、180 行 `anomalyLabels: atlasAnomalyLabels(summary)`。
- **非当前副本那条路**（读 `instance.overview`）：200–201 行两项**一律 `null`**，199 行注释写明「缓存摘要同样没有单位明细、没有异常分项 ⇒ 未知（null）；不编造（空数组会被读成『确实没有』）」。
- 接口的其余字段、函数的其余部分一字未动。

### C. 新模块 `src/world/camera/project-overview-marker.ts` ✅（198 行，不 import Phaser）

运行时 import 只有一条：`truncateProjectName`（`./project-overview-layout`，20 行）；另两条是 `import type`（17 行 `AtlasUnitStatus`、18 行 `ProjectOverviewItem`，编译后擦除）。实测依赖链 = marker → layout → `world/theme`（纯颜色换算）→ `core/theme/skin-registry`，全程没有 Phaser：新测试文件**没有 mock Phaser**，在 `testEnvironment: 'node'` 下直接跑通。

导出的名字与形状照合同抄，**没有多导出任何东西**（共 11 个导出）：

| 行 | 导出 | 说明 |
|---|---|---|
| 22 | `type ProjectMarkerForm = 'full' \| 'light'` | |
| 25–36 | `const PROJECT_MARKER_SIZE` | full 桌面 320×120 / 窄屏 288×104；light 桌面 320×64 / 窄屏 288×64；逐层 `Object.freeze` |
| 39 | `const PROJECT_MARKER_LIGHT_OVERFLOW = 4` | |
| 41 | `const PROJECT_MARKER_NARROW_VIEWPORT = 720` | |
| 43 | `const PROJECT_MARKER_AGENT_DOTS_MAX = 8` | |
| 45–51 | `const PROJECT_MARKER_AGENT_STATUS_ORDER` | `['executing', 'failed', 'idle', 'completed', 'offline']`，类型 `readonly AtlasUnitStatus[]` |
| 53 | `type ProjectMarkerMetricKey` | `'activeTasks' \| 'queuedTasks'` |
| 55–59 | `interface ProjectMarkerMetric` | `key` / `value` / `text` |
| 61–80 | `interface ProjectMarkerModel` | 11 个只读字段，与合同逐字段一致 |
| 82–87 | `interface ProjectMarkerContext` | `activeProjectCount` / `viewportWidth` |
| 174–197 | `function projectMarkerModel(item, context): ProjectMarkerModel` | 见下 |

私有（不导出）：`SEPARATOR = ' · '`（90）、`UNKNOWN_PLACEHOLDER = '—'`（92，U+2014）、`TITLE_MAX_CHARACTERS = 12`（94）、`METRIC_LABELS`（96）、`markerMetric`（102）、`anomalyText`（116）、`agentDotStatuses`（130）、`markerBottomLine`（152）。

规则 1–7 的落点：

1. `form`：`activeProjectCount > PROJECT_MARKER_LIGHT_OVERFLOW ? 'light' : 'full'`（175–176 行）；`width/height` 取 `PROJECT_MARKER_SIZE[form][viewportWidth <= 720 ? 'narrow' : 'desktop']`（177–178 行）。
2. `activeStrip: item.active`（190 行，原样，null 不变 false）。
3. `metrics`：`Object.freeze([markerMetric('activeTasks', item.activeTaskCount), markerMetric('queuedTasks', item.queuedTaskCount)] as const)`（180–183 行）—— 恒两项、顺序固定、值原样带出；`text` 在 `value === null` 时写「—」（106 行）。
4. `anomaly`（`anomalyText`，116–123 行）：`anomalyLabels` 非 null ⇒ 非空就 `join(' · ')`、空数组 ⇒ `null`；为 null 时 `hasAnomaly === true` ⇒ `'异常'`，`=== false` ⇒ `null`，其余（null）⇒ `'异常 未知'`。
5. `agentStatuses`（`agentDotStatuses`，130–143 行）：`units === null` ⇒ `null`；否则按 `PROJECT_MARKER_AGENT_STATUS_ORDER` **分桶**（同型保持原顺序），收满即停，取前 8，`Object.freeze`。`agentOverflow = units ? Math.max(0, units.length - PROJECT_MARKER_AGENT_DOTS_MAX) : 0`（194 行）；`agentEmpty = units !== null && units.length === 0`（195 行）。
6. `bottomLine`（`markerBottomLine`，152–165 行）：进入语义（归档优先于目录丢失）+ 未记录段（`活跃` / `在办` / `待办` 里值为 null 的那几项，按序连接后接 ` 未记录`），中间 ` · ` 连接；没有 null ⇒ 不拼后一段。
7. 纯函数与冻结：不写入参；返回对象 `Object.freeze`（185 行），`metrics` 元组、每个 metric、`agentStatuses` 也都冻结。

### D. 测试 ✅（只增）

**`src/world/camera/__tests__/project-overview-marker.test.ts`（新，34 条，9 个 describe）**

| describe | 条数 | 行 | 钉住什么 |
|---|---|---|---|
| 常量表 | 3 | 112–138 | 尺寸表四个值 + 逐层冻结；三个阈值（4 / 720 / 8）；五型优先级恰好五型不重复 |
| 规则 1：形态与屏幕尺寸 | 5 | 140–174 | **4 个活跃仍是 full、5 个才是 light**；0 个也是 full；full 桌面 320×120 / 窄屏 288×104（边界 721 桌面、720 窄屏）；light 桌面 320×64 / 窄屏 288×64；轻量形态下其余槽位照常给值 |
| 规则 2、3：竖条与胶囊 | 5 | 176–225 | **当前副本全 0**（`active false` ⇒ 竖条 false 不是 null；在办 0 / 待办 0；无异常 ⇒ null）；**当前副本有值**（true / 在办 4 / 待办 2 / 「服务异常」）；metrics 恒两项顺序固定 + 冻结；**null ⇒ `在办 —` / `待办 —`（U+2014）且 value 保留 null**；`active` null ⇒ 竖条 null |
| 规则 4：异常胶囊 | 5 | 227–253 | **三项 ⇒ `目录丢失 · 服务异常 · 待审批`**；两项按给定顺序；**`anomalyLabels: []` ⇒ null**；`anomalyLabels` 为 null 时 `hasAnomaly` true / false / null ⇒ `'异常'` / null / `'异常 未知'`；分项优先于汇总位 |
| 规则 5：Agent 点阵 | 5 | 256–315 | **10 个单位 ⇒ 8 个点、顺序 executing → failed → idle → completed → offline、溢出 2**；恰好 8 个溢出 0、9 个溢出 1；入参数组不被重排、结果是冻结的新数组；**0 个单位 ⇒ `agentEmpty` true**；`units: null` ⇒ 点阵 null、溢出 0、`agentEmpty` false |
| 规则 6：底部行 | 6 | 317–349 | **有缓存摘要 ⇒ `目录 正常 · 点击进入 · 待办 未记录`**；**无缓存 ⇒ `… · 活跃 · 在办 · 待办 未记录`**；**已归档且全未知 ⇒ `已归档 · 不可进入 · …`**；**目录丢失 ⇒ `目录 丢失 · 不可进入`**、归档优先；全部已知不拼未记录；未记录段按 活跃 → 在办 → 待办 排序且只列 null 的 |
| 标题 | 1 | 351–362 | 复用 `truncateProjectName`：12 字原样、13 字 ⇒ 前 11 字 +「…」（ASCII 与按码点截断各验一组）、trim、空白 ⇒「未命名项目」 |
| 规则 7：纯函数与冻结 | 3 | 364–403 | **不改入参**（item / context 调用前后深相等，单位数组顺序与元素引用不动，且先证明夹具本身没被冻结）；返回对象 / 元组 / 每项 / 点阵冻结；两次调用深相等但不是同一个对象 |
| 接缝（合同之外） | 1 | 405–499 | 真实 `projectOverviewItems` 的三条产物直接喂模型：当前副本（在办 4 / 待办 2 / 点阵 `['executing','idle']` / 异常 `'待审批'`）、有缓存（在办 7 / 待办 — / `'异常'` / 底部行带「待办 未记录」）、无缓存（两个 — / `'异常 未知'` / 三连未记录），三条都是 full |

**`src/core/__tests__/atlas-projection.test.ts`** —— 文件末尾追加 describe「异常分项文案 atlasAnomalyLabels（task_223 / S4a）」，6 条（合同要求 ≥ 4）：

| # | 行 | 用例 |
|---|---|---|
| 1 | 358 | 三项同真 ⇒ `['目录丢失', '服务异常', '待审批']`（摘要来自真实 `projectAtlasInstance`，`directoryMissing` / `serviceError` 显式给真 + 一条 `awaiting_approval`）；结果冻结 |
| 2 | 376 | 全假 ⇒ `[]` 且冻结 |
| 3 | 385 | 只缺目录 ⇒ 只有 `'目录丢失'`；显式探测与注册表 `missing` 快照两条来源都落成这一条 |
| 4 | 393 | 单项 / 双项也按固定顺序 |
| 5 | 400 | 只认严格 `=== true`：`1`、`'true'`、`undefined` 这类脏位不算异常 |
| 6 | 409 | 入参没有被改（深比较前后相等，先证明夹具可变） |

**`src/world/__tests__/bus-adapter.test.ts`** —— S3 那条用例之后追加 1 条（1160 行起），挂法照既有用例（`createWorldBridge` + `syncProjectOverview` 端口 + `emitState`）：当前副本 `units` 是非空数组、每项带 `status` 与 `queuedTaskCount`（逐项 `toEqual`：executing / idle / offline 三个单位，各自的 `queuedTaskCount` 0 / 2 / 0）、`anomalyLabels` 是数组且等于 `['待审批']`；有缓存摘要的那个与连缓存都没有的那个，两项都是 `null`。既有用例一字未动（该文件 diff 删除行数 = 0）。

**补字段的夹具**：`src/world/objects/__tests__/project-overview-layer.test.ts` 的 `item()` 补 `units: null,`（81 行）与 `anomalyLabels: null,`（82 行，80 行一行注释）。取值理由同 S3 的裁决 4：该夹具默认 `current: false`，走的正是生产里给 `null` 的那条路。`typecheck:tests` 零诊断 ⇒ **没有第二个需要补字段的文件**。

### E. 报告 ✅

本文件。

---

## 三、自行裁决 / 与合同字面不一致（请父会话逐条裁决）

按「影响面从大到小」排，每条带撤回成本。

| # | 事项 | 合同怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| 1 | **`bus-adapter.ts` 两行既有 import 被改写** | 写范围：「只动 `ProjectOverviewItem` 接口与 `projectOverviewItems` 两处，其余一律不碰」；B 又要求「从 `'../../core/project/atlas-projection'` 引入，紧挨着已有的 `projectAtlasInstance` import」 | 54 行既有语句里加 `atlasAnomalyLabels`；55 行既有 `import type` 里加 `AtlasUnitSummary`。**没有**新增第二条 import 语句 | 不加无法编译（函数要引、字段类型要用）。加进既有语句比另起一行更贴近「紧挨着」，也不制造同一模块的第二条 import。全仓被改写的原有行就这 2 行 | 不适用（必须的接线） |
| 2 | **常量在运行时也冻结** | C 只给了字面量（`export const … = 4` / `[...]`） | `PROJECT_MARKER_SIZE` 逐层 `Object.freeze`；`PROJECT_MARKER_AGENT_STATUS_ORDER` = `Object.freeze([...])` | S4b 拿到的是一张改不动的表；类型形状与合同完全一致（有用例逐项 `toEqual` 钉住四个尺寸与五型顺序） | 改 2 处 |
| 3 | **点阵用分桶，不用 `sort`** | 规则 5：「按 `PROJECT_MARKER_AGENT_STATUS_ORDER` 排序（稳定：同型保持原顺序）后取前 8 个」 | 按优先级逐型扫一遍入参数组、收满即停（`agentDotStatuses`，130–143 行） | 结果与稳定排序相同，但不依赖引擎排序稳定性、不用给五型各发序号、不新建带下标的中间数组；最多 64 个单位 × 5 型，每次同步可忽略 | 换成 `sort`（约 6 行） |
| 4 | **仓里多了第二个 `12`** | `title: truncateProjectName(item.projectName, 12)` | 本地常量 `TITLE_MAX_CHARACTERS = 12` 显式传进去（94、189 行） | 合同要求显式传 12；`project-overview-layout.ts` 的 `MAX_NAME_CHARACTERS` 没导出，导出它要改写范围外的文件。显式传的代价是这里有一个独立的 `12`（标题用例钉住 12 / 13 的分界）；好处是标记标题不跟着 layout 的默认值走（layout 的截断上限会随 `scale` 变，标记 2.0 是屏幕空间恒定，不该跟着变） | 导出 `MAX_NAME_CHARACTERS` 并改成引用（动 2 个文件） |
| 5 | **用例比合同多，且有一条「接缝」用例** | D 列了 12 组；A 要求 ≥ 4 条；B 要求 1 条 | marker **34** 条、core **6** 条、bus-adapter 1 条（合计 +41） | 都是只增。多出来的钉的是边界（720 / 721、8 / 9 / 10 个点、归档 vs 目录丢失的优先级）和「不洗值」。**接缝用例**（marker 测试 405 行）让真实 `projectOverviewItems` 的产物直接过一遍模型 —— 代价：这个测试文件在运行时 import 了 `bridge/bus-adapter`（**仅测试文件**；被测模块本身只 `import type`） | 删若干 `test` 块 |
| 6 | **「严格 `=== true`」被钉成用例** | A：`summary.anomalies.serviceError === true ⇒ …`（字面是严格相等） | 用例 400 行：`1` / `'true'` / `undefined` 这类脏位不算异常 | 合同字面如此；也符合「不编造」。但它钉的是实现口径而不是行为 —— 类型正确的数据上，真值判断与严格相等等价。父会话若觉得钉得过死，删这一条 `it` 即可，不影响其它 | 删 1 条 `it` |
| 7 | **core 测试文件顶部 import 块有插入** | 「只追加一个 `describe`」 | `atlas-projection.test.ts` 顶部 import 块纯**插入** 2 行（`atlasAnomalyLabels,`、`type AtlasInstanceSummary,`），原有行一字未动 | 新用例要用这两个符号，属于追加用例的必要接线（S3 报告裁决 7 同款，那次是改写，这次连改写都没有） | — |
| 8 | **两个字段的文档注释比合同多一句** | B 给了两句注释 | 合同两句原样保留，另加 `@since task_223 / S4a` 与「不回落成空数组」 | 接口里相邻两个 S3 字段都带 `@since`；「null ≠ 空数组」是这次新加的那条分支注释想表达的同一件事，写在类型上比只写在函数里可靠 | 改注释 |

**不在本单范围、但下游（S4b 及之后）会撞上的事实**（只报备，不越界去做）：

- **非当前副本在真实数据里恒为「全未知」。** 生产里 `units` / `anomalyLabels` 恒 `null`（缓存摘要 `ProjectInstanceOverviewSummary` 没这两项；且按 S3 报告的核对，生产代码里没有写 `instance.overview` 的地方）。落到画布上就是：非当前副本的标记 = 不画竖条 + 两个「—」+「异常 未知」+ 不画点阵 + 底部行三连「未记录」。这是合同要的「不编造」，但视觉上会是一片未知 —— 要不要给缓存摘要扩字段、由谁算，得另开一单决定。
- **设计稿 §2.4 的 DTO 目标形状比本单大。** 还有 `driver`、`branch`、`path`、`currentTaskId`、`lastActivityAt` 没加（本单合同只要 `units` + `anomalyLabels`）。底部行的「· 外部驱动 `<driver>`」靠 `driver` —— S4b 若要画这个后缀，得先补 DTO。
- **轻量形态（§2.2）要的两样东西在模型里的位置。** 「异常点」= `model.anomaly !== null`；「标题后缀 · 目录丢失」要读 `item.directoryMissing` —— 模型按合同没有重复带 `archived` / `directoryMissing` / `current`，S4b 手上同时有 `item` 与 `model`。
- **轻量形态下模型不删槽位。** `metrics[1]` / `agentStatuses` / `bottomLine` 在 light 下照常给值（合同没让模型按形态裁），画不画由 S4b 按 `form` 决定 —— 有用例（168 行）钉住这一点，免得两边都以为对方裁了。
- **新模块没进 `src/world/camera/index.ts` 桶文件。** 桶文件不在写范围；同目录的 `project-overview-layout.ts` 同样没进桶，S4b 直接按路径 import 即可。

---

## 四、验证命令的真实输出摘要

按合同顺序**真实执行**（本 worktree 内；CPU 密集命令串行，一条跑完再跑下一条；每条单独取真实退出码）。

### 过程（如实）

1. 改动前先跑基线（`13:53:28Z`）：同一条验收 Jest ⇒ `Test Suites: 8 passed, 8 total · Tests: 101 passed, 101 total`，退出码 0。
2. 第一遍验收：Jest 绿（`14:02:13Z`，9 套 142 条）；三段 typecheck 绿（`14:05:48Z`–`14:06:17Z`，`0 / 0 / 0`）；**ESLint 红**（`14:06:25Z`，退出码 1）：
   ```
   src/world/camera/project-overview-marker.ts
     18:1  error  There should be at least one empty line between import groups  import/order
   ✖ 1 problem (1 error, 0 warnings)
   ```
   根因：新文件里父级组（两条 `../`）与兄弟组（`./project-overview-layout`）之间漏了一个空行（`newlines-between: always`；同目录 `bus-adapter.ts` 在这个位置本来就有空行）。修法 = 补那 1 个空行（源码只有这一处空白改动；测试文件的 import 同步补了一个空行）。补完后单跑 ESLint 转绿（`14:07:57Z`，退出码 0、输出 0 行）。
3. 源码有变 ⇒ **四条从第 1 条按顺序在最终树上重跑**，下面记的是这一遍的数字。

### 1) 受影响 + 架构铁律 Jest

```
npx jest src/world/camera/__tests__/project-overview-marker.test.ts src/world/__tests__/bus-adapter.test.ts \
  src/world/objects/__tests__/project-overview-layer.test.ts src/world/__tests__/project-overview-wiring.test.ts \
  src/core/__tests__/atlas-projection.test.ts src/app/__tests__/atlas-projection-service.test.ts src/architecture --runInBand
```

退出码 **0**（`14:08:06Z`–`14:08:13Z`）。末四行：

```
Test Suites: 9 passed, 9 total
Tests:       142 passed, 142 total
Snapshots:   0 total
Time:        6.302 s, estimated 11 s
```

分套（合计 142）：`world/camera/project-overview-marker` **34**（新）· `world/bus-adapter` **60**（既有 59 + 新 1）· `core/atlas-projection` **17**（既有 11 + 新 6）· `world/project-overview-layer` 4 · `world/project-overview-wiring` 4 · `app/atlas-projection-service` 2 · `architecture-laws` 14 · `lint-waivers` 4 · `task-engine-boundary` 3。`✕` / `●` 计数 0。架构铁律无违规（新导出的名字与既有契约名不重名）。

基线 101 + 新增 41（34 + 6 + 1）= 142，对得上；既有 101 条一条没红。

### 2) 三段 typecheck

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
```

三条退出码都是 **0**（分别实测 `0 / 0 / 0`，`14:08:20Z`–`14:08:51Z`），三份日志里 `error TS` 计数都是 **0**。三条的 task-engine fingerprint 相同：`fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9`（与 S3 报告一致 ⇒ `packages/task-engine/**` 源码没动）。`typecheck:tests` 零诊断同时证明：没有第二个手写整条 `ProjectOverviewItem` 字面量的测试夹具。

### 3) ESLint（只列三个源码文件）

```
npx eslint --max-warnings 0 src/world/camera/project-overview-marker.ts src/world/bridge/bus-adapter.ts src/core/project/atlas-projection.ts
```

退出码 **0**，**输出 0 行**（`14:08:59Z`）。

### 4) 空白 / 冲突检查

```
git diff --check  → 退出码 0（无输出；`14:09:02Z`。此时两个新文件已 `git add -N`，一并覆盖）
```

（本报告是新文件，这一步跑在写报告之前，所以报告本身的空白检查放在最后一步 `git add` 之后的 `git diff --cached --check`，结果见第五节末尾。）

### 5) 补充检查（合同清单之外，不计入交付门禁；**不是**全量 Jest）

合同说不要跑全量 Jest。我只把「直接 import 了被改模块、但不在验收清单里」的测试文件额外跑了一遍（串行 39 个文件：`src/app/__tests__` 9 个 · `src/app/services/remote-store/__tests__` 2 个 · `src/hud/__tests__` 19 个 · `src/stratix-gateway/…/world-sync/__tests__` 1 个 · `src/world/__tests__` 8 个），确认 DTO 多两个字段没有撞到别处的 `toEqual` / 快照：

```
→ 退出码 0（14:09:56Z–14:10:19Z）· Test Suites: 39 passed, 39 total · Tests: 575 passed, 575 total · Time: 21.73 s
```

### 6) 变异自检（合同之外；证明用例咬人，不替代验收）

「全绿」只说明用例能过，不说明用例能红。我逐条把源码故意改坏一处（备份 → 改 → 只跑对应测试文件 → 还原），看用例是否变红。共 **37 条变异，最终 37 条全杀**：

```
第一轮 21 条（在第一遍 Jest 之后、第一遍 typecheck 之前）—— 20 杀 1 活：
  M1  空异常数组也画                 → 3 条红      M2  null 洗成 0（文案）        → 2 条红
  M3  null 的 value 洗成 0           → 1 条红      M4  点阵不排优先级            → 3 条红
  M5  轻量阈值 > 写成 >=             → 1 条红      M6  窄屏 <= 写成 <             → 2 条红
  M7  底部行不拼未记录段             → 6 条红      M8  竖条 null 洗成 false       → 2 条红
  M9  hasAnomaly true 写成「异常 未知」→ 2 条红    M10 hasAnomaly null 不写未知   → 2 条红
  M11 返回对象不冻结                 → 1 条红      M12 元组不冻结                → 2 条红
  M13 点阵不冻结                     → 3 条红      M14 点阵上限写死 6            → 2 条红
  M15 归档让位给目录丢失             → 1 条红      M16 agentEmpty 把 null 也算空  → 2 条红
  M17 标题不截断                     → 1 条红
  A1  目录丢失与服务异常换序         → 2 条红      A3  待审批漏收集              → 2 条红
  A4  返回不冻结                     → 2 条红
  A2  服务异常改真值判断             → 存活（17 条全绿）

第二轮 16 条 —— 16 杀 0 活：
  A2  服务异常改真值判断（修用例后） → 1 条红      A2b 待审批改真值判断          → 1 条红
  A2c 目录丢失改真值判断             → 1 条红
  M18 溢出不扣上限                   → 3 条红      M19 hasAnomaly false 不回落   → 1 条红
  M20 两个胶囊的值对调               → 4 条红      M21 桌面/窄屏判断对调         → 2 条红
  M22 标题截断写成 11                → 1 条红      M23 胶囊标签对调              → 6 条红
  M24 未记录段顺序对调               → 4 条红      M25 点阵优先级 idle 提到 failed 前 → 3 条红
  M26 尺寸表 light 窄屏高写成 104    → 2 条红
  B1  非当前副本 units 给空数组      → 1 条红      B2  非当前副本 anomalyLabels 给空数组 → 1 条红
  B3  当前副本 anomalyLabels 给空数组 → 1 条红     B4  当前副本 units 给空数组    → 1 条红
```

A2 存活的原因在我写的用例：「只认严格 `=== true`」那条原先拿 `undefined` 当脏值 —— 它在真值判断下也是假，杀不死变异。改成 `1` / `'true'`（真值但不是布尔 `true`）之后补杀（就是第三节裁决 6 那一条用例的最终形态）。两轮跑完，三个源码文件都与备份 **逐字节一致**（`cmp` + sha256 核对过）；之后第四节 1–4 的最终树重跑跑在这份还原后的源码上。

---

## 五、写范围核对与「要不要补字段」的盘点

`git status --short`（写本报告之前）：

```
 M src/core/__tests__/atlas-projection.test.ts
 M src/core/project/atlas-projection.ts
 M src/world/__tests__/bus-adapter.test.ts
 M src/world/bridge/bus-adapter.ts
 M src/world/objects/__tests__/project-overview-layer.test.ts
?? src/world/camera/__tests__/project-overview-marker.test.ts
?? src/world/camera/project-overview-marker.ts
```

全在写范围内（生产代码 3 个 = 合同点名的 3 个；测试 4 个都在点名之列；报告 = 新增的本文件）。

| 文件 | 处置 | 说明 |
|---|---|---|
| `src/core/project/atlas-projection.ts` | 只追加 | 文件末尾 1 个导出（23 行新增，0 行改写） |
| `src/world/bridge/bus-adapter.ts` | 接口 + 函数 + 2 行 import | 删除行数 2（都是 import 加名字）、新增 18 |
| `src/world/camera/project-overview-marker.ts` | 新 | 198 行，11 个导出 |
| `src/core/__tests__/atlas-projection.test.ts` | 追加用例 | import 块纯插入 2 行 + 末尾 1 个 describe 6 条；0 行改写 |
| `src/world/__tests__/bus-adapter.test.ts` | 追加用例 | S3 用例之后 1 条；0 行改写 |
| `src/world/objects/__tests__/project-overview-layer.test.ts` | **补字段** | `item()` 夹具 81–82 行补 `units: null, anomalyLabels: null`；断言一字不动 |
| `src/world/camera/__tests__/project-overview-marker.test.ts` | 新 | 34 条 |
| `reports/weak-model/task_223_s4a.md` | 新 | 本报告；`reports/weak-model/task_223.md`（S3）未动 |

**需要补字段却没补的文件：0 个**（`typecheck:tests` 零诊断）。**越界补字段：0 个。**

**最终空白检查与提交**（写完本报告之后）：

```
git diff --check               → 退出码 0（无输出）
git add <八个路径>
git diff --cached --check      → 退出码 0（无输出；把两个新文件与本报告一并覆盖进来）
git commit                     → 一个 commit，message 含 task_223 与 S4a
git status --short             → 空
```
