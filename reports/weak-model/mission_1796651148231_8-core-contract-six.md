# core 契约增补六条（mission_1796651148231_8）—— worker 交付报告

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797051969562_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-core-contract-six
```

（基线提交 `00d35bac`；开工时刻 2026-12-12 13:06，交付提交 `fafe51e9` 时刻 13:36。）

---

## 0. 一句话交付

core 契约六条全部落地，六条各有独立单测（新增 6 个测试文件 / 47 条用例），另加老数据兼容用例；
根 typecheck 六过（`tsconfig.node.json` 的 7 条报错为**存量**，见 §6.2 证据）、全量 `npx jest`
644 套 / 10965 条 0 失败、21 个改动源文件 eslint 0 错 0 警；MCP 工具面**签名一个字未改**，
新字段只在 core 契约与落库面生效（§4 逐条 file:line）。

---

## 1. 逐条落地位置（file:line）

### ① `CharacterTask.kind` —— 任务类型，词表由项目类型包定义，**绝不按 prompt 猜**

| 位置 | 内容 |
|------|------|
| `packages/task-engine/src/types.ts:181` | `CharacterTask.kind?: string`（契约字段） |
| `packages/task-engine/src/types.ts:209` | `DEFAULT_TASK_KIND = 'general'`（缺省回落 = 「通用工坊」） |
| `packages/task-engine/src/types.ts:217` | `resolveTaskKind(kind?)` —— 空 / 空白 / 非串 ⇒ 归一为 `general`；**不按 prompt 猜** |
| `packages/task-engine/src/task-machine.ts:116,150` | `createQueuedTask` 的 `kind?` 入参；**只在给了才挂键**（不给 = 键不存在） |
| `src/core/task/manager.ts:215,372` | `assignTask` 的 `kind?`（接口 + 实现，两处 `createQueuedTask` 调用都带上） |
| `src/core/types.ts:519,533-536` | 契约注释（①②⑤ 三条一栏）+ 契约导出 |
| `src/app/services/persistence/task-record-dao.ts:217,284,587-598` | 落库面：`kind` 列 + `ensureCoreContractColumns` 补列兜底 |
| `src/app/services/persistence/instance-loader-node.ts:155,170` | 恢复面：带回 `kind`（老行不带 ⇒ 键不存在） |

**为什么不给「猜类型」的余地**：类型决定设施配方，猜出来的类型不可复现。core 只带过字符串，
合法性由给 kind 的那一侧（项目类型包）负责 —— core 不持有那份词表。

### ② `approvedAt` / `cancelledAt` —— 批准 / 取消时刻进契约

| 位置 | 内容 |
|------|------|
| `packages/task-engine/src/types.ts:186,191` | `approvedAt?: number \| null` / `cancelledAt?: number \| null` |
| `packages/task-engine/src/task-machine.ts:185,197` | `approve` 动作盖 `approvedAt = action.at`；`cancel` 动作盖 `cancelledAt = action.at` |
| `src/app/services/persistence/task-record-dao.ts:222,227,285,286` | `approved_at` / `cancelled_at` 两列（可空、无 DEFAULT） |
| `src/app/services/persistence/instance-loader-node.ts:156,157` | 恢复面带回两个时刻 |

**事件面照旧**：`task.awaiting_approval` / `task.approved` / `task.cancelled` 三条事件仍在总线上发
（`src/core/task/manager.ts` 未改事件形状）；本次增的是「**这一刻是几点**」进契约 + 事件**落盘**
（落盘见 ④）。

### ③ 表现层把 failed / cancelled 拆开（**只动表现映射，不动终态语义**）

| 位置 | 内容 |
|------|------|
| `src/world/objects/task-building.ts:102,108` | `MapBuilding.failed` / `MapBuilding.cancelled` 两个独立布尔 |
| `src/world/objects/task-building.ts:155,165` | `buildingFailed(task)` **只认 failed**；`buildingCancelled(task)` **只认 cancelled** |
| `src/world/objects/task-building.ts:407,408` | `MapBoard.sync` 两位各自如实填 |
| `src/world/objects/building-layer.ts:419,496,514` | 同步比较加了 `cancelled` 位（queued↔cancelled 同 state 同 failed 位 ⇒ 必须比 cancelled 才重画）；停工标记两者都画，但**颜色**取窗光四态（失败 = 绯红 / 取消 = 灰）、取消**不出烟** |

**终态语义一个字没改**：`cancelled` 仍是终态（不可批准、不可重启），仍是「工地停了」（地基态）。
用例 `src/world/objects/__tests__/task-building-terminal-split.test.ts` 把这条边界钉住了。

### ④ `task_timeline` —— append-only、按天分区的事件表

| 位置 | 内容 |
|------|------|
| `packages/task-engine/src/types.ts:266,281,293,315` | 事件类型词表 `TASK_TIMELINE_EVENT_TYPES` / `isTaskTimelineEventType` / `TaskTimelineEntry` / `taskTimelineDay(at, offsetMinutes?)` |
| `src/app/services/persistence/task-timeline-dao.ts`（**新建**） | 表名常量 49 行、建表 + 索引 74 行、**唯一写口** `appendTaskTimelineEntry` 93 行 / 批量 114 行、读口 `loadTaskTimelineDay` 144 行 / `loadTaskTimelineForTask` 169 行 |
| `src/app/services/task-service.ts:1691,2831-2852,4329-4419` | `persistTimeline` 端口 + `recordTimeline()` 助手；九种相位各记一拍 |
| `src/stratix-gateway/service/storage.ts:179,537,588,897` | service 侧落库口（best-effort，失败只记日志） |
| `src/stratix-gateway/service/storage-write-routes.ts:59,227-262` | 新路由 `POST /api/storage/task-timeline`（词表外 / 缺时刻 ⇒ 400，不静默塞别的类型） |
| `src/app/services/persistence/task-service-client.ts:46,316` | 渲染进程侧的 HTTP 客户端 `appendServiceTimeline` |
| `src/app/main/main-entry.ts:2381` | 组合根接线（渲染进程 → service HTTP） |
| `src/stratix-gateway/service/stratix-service.ts:585-589` | service 模式直连存储件 |
| `src/stratix-database/StratixDatabase.ts:240,328,1221` | 迁移链 `migrateTaskTimeline()`（纯新表、幂等、**不占 schema 版本号**） |

**为什么单独一个口而不是搭 `persistTask` 的顺风车**：任务快照是 upsert（可覆盖），时间线是 append
（不可改）—— 两件事、两张表、两种语义；合成一个口就得让落库方替时间线决定「这条要不要记」。

**读口有界**：两个读口默认 `limit = 500`，取**最近** N 条并按时间正序返回（数据不许无限增长；
按天分区是**读侧收敛**手段，不是清理手段 —— 删了就查不到了）。

### ⑤ artifacts 升为正式契约 + 成果清单事件

| 位置 | 内容 |
|------|------|
| `packages/task-engine/src/types.ts:196,228,243,251` | `CharacterTask.artifacts?` / `TaskArtifactFile` / `TaskArtifacts` / `EMPTY_TASK_ARTIFACTS` |
| `packages/task-engine/src/task-machine.ts:30,168` | `complete` 动作可带 `artifacts?`（不带 = 契约字段不挂键） |
| `src/core/types.ts:2426` | 新事件 `task.artifacts`（结构化产出与文本输出**分开走**） |
| `src/core/task/manager.ts:225,595,605` | `completeTask(taskId, output, artifacts?)`；完成事件**之后**另发一条成果清单事件 |
| `src/app/services/task-artifacts.ts` | app 侧的 `TaskArtifacts` / `TaskArtifactFile` 改为**契约类型的别名**（此前是各写一份） |
| `src/app/services/persistence/instance-loader-node.ts:158-162` | 恢复面把 `artifacts` 列的 JSON 解析回结构化清单（坏 JSON ⇒ 不挂键，不炸） |

### ⑥ `SoundId` 扩容

| 位置 | 内容 |
|------|------|
| `src/core/theme/visual-spec.ts:1036-1044` | `SoundId` 增 `approval` / `cancelled` / `artifact`（五音 → 八音） |
| `src/core/theme/visual-spec.ts:1183,1198,1212` | 三个新 id 各有合成参数（approval = E5→A5 110/130ms；cancelled = A4→E4 三角波 130/160ms；artifact = C6→E6 70/90ms） |
| `src/hud/sound-engine.ts:360-376` | 事件接线：`task.awaiting_approval` / `task.approved` → approval；`task.cancelled` → cancelled；`task.artifacts` → artifact |
| `src/hud/sound-engine.ts:131,722-732` | `SFX_FILES` 改成 `Partial<Record<SoundId, …>>`（新 id **暂无真实音源** ⇒ 直接回退合成器，**不发注定 404 的请求**） |

---

## 2. 六条的单测清单（新增 6 个文件 / 47 条用例，全绿）

| 单测文件 | 覆盖 | 条数 |
|---------|------|-----|
| `src/core/__tests__/task-contract-six.test.ts` | ① kind（派单带 / 不带 / 缺省归一 / 老数据）、② 两个时刻（批准 / 取消 / 没发生过）、⑤ artifacts（带 / 不带 / 老数据）+ **回归：终态规则与门禁未被放宽** | 12 |
| `src/app/__tests__/persistence/task-timeline-dao.test.ts` | ④ 建表兜底（DAO ensure + 迁移链两条路径）、append-only（只追加 / 同刻靠 seq / 模块面无改写删除口）、按天分区（跨天互不串 / day 缺省自兜）、读口防御（词表外整条丢）、**老库缺表**、读口有界 | 10 |
| `src/app/__tests__/task-timeline-service.test.ts` | ④ 接线：一拍 = 一条（类型与事件同名）、时刻取**事件里的契约时刻**、终态对拉取式任务也落、成果清单带载荷、**时间线口抛错不绑架任务回路**、没注入端口照跑 | 6 |
| `src/world/objects/__tests__/task-building-terminal-split.test.ts` | ③ 两个布尔互斥、`MapBoard.sync` 如实填、窗光四态仍分得开、**任务域终态语义未动**（cancelled 不可批准 / 不可重启） | 6 |
| `src/hud/__tests__/sound-id-contract.test.ts` | ⑥ 词表八音、每个 id 都有合成参数（有 id 没声音 = 哑键）、新音高两两不同、事件接线与旧音不串台、新声音无真实音源走合成器 | 7 |
| `src/app/__tests__/persistence/task-contract-columns.test.ts` | ①②⑤ 落库面：两条建表路径同形、**老库补列**、DAO 往返（带值 / 缺席不带键）、恢复成契约形状、**老行（NULL / 坏 JSON）不炸** | 6 |

**既有断言的改动（共 9 个文件，逐条都有理由）**：

| 文件 | 改动 | 理由 |
|------|------|------|
| `src/core/__tests__/task.test.ts` | cancel 期望加 `cancelledAt`、approve 期望加 `approvedAt` | 契约新增字段（②），`toEqual` 是全字段比对 ⇒ 必须同步 |
| `src/world/objects/__tests__/window-light.test.ts` | `buildingFailed(cancelled)` 由 true 改 false，另加 `buildingCancelled` 断言 | ③ 的语义变更（这一条正是本次要拆的东西） |
| `src/world/__tests__/task-building.test.ts` | 同上 | 同上 |
| `src/app/__tests__/persistence/task-pull-fields.test.ts` | 列序断言 `slice(-7)` → `slice(-10)`（加 kind / approved_at / cancelled_at） | 三列追加在 program_id 之后 |
| `src/world/objects/__tests__/building-layer.test.ts`、`src/world/__tests__/camera-overview.test.ts` | 夹具补 `cancelled: false` | ③ 的新字段（TS2741） |
| `src/hud/__tests__/sound-engine.test.ts` | `SFX_FILES.x.file` → `SFX_FILES.x?.file`；补一条新声音无音源的断言 | ⑥ 的 `SFX_FILES` 改成 Partial |
| `src/app/__tests__/task-result-envelope.test.ts` | 持久化行改走 `toCharacterTask(...)` 转换 | artifacts 列是 JSON 串、契约字段是对象，两者不再可互换 |
| `src/stratix-gateway/service/__tests__/storage-write-routes.test.ts` | **新增 3 条**（追加一条 / 词表外 400 / 缺时刻 400） | ④ 的新路由 |

---

## 3. 向后兼容（老数据缺新字段不许炸）

- **契约层**：四个新字段全部**可选**。`resolveTaskKind(undefined)` ⇒ `general`；`approvedAt` /
  `cancelledAt` / `artifacts` 没发生过就**不挂键**（老行恢复出来与字段落地前逐字相同）。
- **落库层**：`character_tasks` 的三列是**纯加列**（可空、无 DEFAULT）⇒ 老行 = NULL，读口不带键。
  补列兜底两条路径都在：`DAO.ensureCoreContractColumns`（`task-record-dao.ts:587`）与
  `StratixDatabase.migrateTaskExecutionColumns`（`StratixDatabase.ts:447-458`）。
- **schema 版本号**：**不占新版本号**（仍是 22）。先例：`session_id` / `timeout_ms` 同款纯加列纪律
  —— 21 个测试文件里 42 处 `toBe(22)` 断言一个字没动。
- **`task_timeline` 表**：不存在 ⇒ 启动即建（幂等，`IF NOT EXISTS` + 两条 `IF NOT EXISTS` 索引）；
  词表外的 `event_type` 整条丢掉（**不静默改成别的合法类型** —— 那是在编造）。
- **既有数据**：全量 jest 644 套 10965 条 0 失败 ⇒ 没有一条既有用例因新字段炸掉。

---

## 4. 边界遵守（写范围 / 不许动的）

| 边界 | 实际 |
|------|------|
| 写范围 | 只落在 `packages/`、`src/`、`docs/`、`reports/weak-model/`（同目录 `__tests__` 随源码白名单自动派生）。**未碰** `.stratix/`、`.long-run-agent/`、`scripts/` |
| 状态机终态规则 | **未改**：`cancelled` 仍是终态；`running` 仍不可取消；`approve` 仍只认 `awaiting_approval`（`src/core/__tests__/task-contract-six.test.ts` 有回归用例钉住） |
| 门禁 | **未放宽**：一处未动（连断言都没删，只补了新字段的期望） |
| MCP 工具面 | **签名未改**：既无工具的入参、语义、返回投影动过。新字段是 core 契约字段，**不进 MCP 投影**（给投影加字段 = 改工具面，属另一次带版本号的变更）。已在 `docs/MCP-SPEC.md` §4.7 新增章节 + §5.5 追加 v1.47 一行说明 |
| HUD 调用方 | 未改调用方签名（`SoundId` 是**加**成员，不是改；`SFX_FILES` 改成 Partial 是为了新 id 无音源时走合成器） |
| push / PR / merge | **无**。只在本地分支 `autopilot/mission-core-contract-six` 上提交 |

---

## 5. 文档

- `docs/MCP-SPEC.md`：新增 §4.7「任务契约字段增补（task-214 · v1.47）」（四字段表 + 时间线口径 +
  表现层拆分 + SoundId 扩容 + 兼容性口径），目录加一条，头部 Spec 版本 v1.46 → v1.47，
  §5.5 版本演进表追加 v1.47 一行（**只加不删**，旧行未动）。

---

## 6. 验证证据（真实输出，非自称）

### 6.1 typecheck（六过）

```
$ npx tsc -p tsconfig.json --noEmit                 # 根            → 0 错
$ npx tsc -p packages/task-engine/tsconfig.json --noEmit      → 0 错
$ npx tsc -p packages/task-engine/tsconfig.test.json --noEmit → 0 错
$ npx tsc -p packages/task-engine/tsconfig.esm.json --noEmit  → 0 错
$ npx tsc -p tsconfig.test.json --noEmit            → 0 错
$ npx tsc -p tsconfig.app.json --noEmit             → 0 错
$ npx tsc -p tsconfig.electron.json --noEmit        → 0 错
```

### 6.2 `tsconfig.node.json` 的 7 条报错 = **存量**，不是本次引入

```
$ npx tsc -p tsconfig.node.json --noEmit
scripts/lib/fx-pipeline.ts(33,50): error TS6307: …
scripts/lib/fx-pipeline.ts(34,36): error TS6307: …
scripts/lib/fx-release-bake.ts(52,8): error TS6307: …
vite.config.ts(5,32): error TS6307: …
vite.config.ts(6,29): error TS6307: …
vite.config.ts(7,54): error TS6307: …
vite.config.ts(8,64): error TS6307: …
```

**取证**（不靠推测）：在**基线提交**（`00d35bac`）另开一个临时 worktree 跑同一条命令，**同样 7 条、
同样行号**（文件全在 `scripts/` 与 `vite.config.ts` —— 都在本次写范围之外，且 `scripts/` 是禁写区）。
⇒ 存量问题，不是本次回归；**未修**（修它要动禁写区）。

### 6.3 全量测试

```
$ npx jest --maxWorkers=2
Test Suites: 1 skipped, 644 passed, 644 of 645 total
Tests:       19 skipped, 10965 passed, 10984 total
Time:        96.954 s

$ npm --prefix packages/task-engine test
Test Suites: 7 passed, 7 total
Tests:       100 passed, 100 total
```

（新增用例 47 条：`npx jest` 单跑 6 个新文件 → `Test Suites: 6 passed / Tests: 47 passed`。）

### 6.4 eslint（每个**改动**的 .ts 文件逐个过）

```
$ npx eslint -f json <21 个改动源文件>
files linted: 21
errors: 0
warnings: 0
```

（按仓内验收口径：命令里**不列** `__tests__/` 下的文件 —— `ignorePatterns` 会把它们判死。）

---

## 7. 指标（口径：`docs/WEAK-MODEL-EVAL.md` §2）

> 注：本次分支上 `docs/WEAK-MODEL-EVAL.md` **不存在**（它在 `docs/product-atlas` 分支上，
> 不在本次基线的祖先里）。指标口径取自该文件 §2 的表（另见 `reports/weak-model/2026-12-08.md` 开头的转述）。

| 指标 | 本单取值 | 说明 |
|------|---------|------|
| **一次通过率** | 待父会话复核（worker 侧 **0 次返修**） | 六条一次落地；中途只有「我自己写的用例失败 ⇒ 我自己修」这类自纠（不计返修轮） |
| **平均返修轮数** | **0** | 从未收到带差异的返修要求 |
| **越界次数** | **0** | 改动只落 `packages/` `src/` `docs/` `reports/weak-model/`；未碰 `.stratix/` `.long-run-agent/` `scripts/` |
| **真实测试通过** | ✅ 真实输出（§6.1–§6.4） | typecheck 六过 / jest 644 套 10965 条 0 失败 / task-engine 100 条 0 失败 / eslint 21 文件 0 错 |
| **人工介入次数** | **0** | 无 owner 介入（全程自跑自验） |
| **单任务耗时** | 派单 → 交付提交 ≈ **30 分钟** | 13:06 → 13:36（含若干次「跑测试 → 发现自己的断言写错 → 改」的自纠） |

---

## 8. 自裁 / 请父会话裁

1. **自裁 1 条（已自行处置）**：`task-service` 的 `task.failed` / `task.cancelled` 两个分支里，
   拉取式任务会**早退**（`settlePullTaskTerminal`）—— 早退在时间线接线之前 ⇒ 拉取式任务的
   **终态那一拍查不到**。已把 `recordTimeline` 挪到早退**之前**（`task-service.ts:4381` / `4399`）。
   依据：取消 / 失败是审计要看的相位，早退吃掉它等于时间线少了一段真相。
2. **自裁 2 条（已自行处置）**：`task.artifacts` 事件**不重复落任务快照** —— 快照在完成路径已落过
   （带输出全文），再落一次会把全文截成 core 的摘要（core 只存 2000 码点摘要）。故该事件**只追加时间线**。
3. **请裁 1 条**：**schema 版本号刻意不 bump**（仍是 22）。纯加列 + 纯新表，按 `session_id` /
   `timeout_ms` 的先例不占版本号（否则要改 21 个测试文件里 42 处 `toBe(22)` 断言 —— 那是**改断言
   来迁就实现**，与「门禁不许放宽」的精神相悖）。若父会话认为契约面变更必须占版本号，请裁，我再改。
4. **请裁 2 条**：**MCP 投影不带新字段**。SPEC 明确「MCP 工具面签名不变」，而给 `stratix_task_status`
   的返回加 `kind` / `approved_at` 等字段就是改工具面形状 —— 我按边界办事，改投影留待另一次带版本号的变更。
   若父会话认为本次就应把新字段投影进 MCP 返回，请裁，我再改（并同步 §2.3 的返回样例与 schema 快照测试）。
5. **观察（不改，供父会话参考）**：`src/app/__tests__/persistence/task-program-column.test.ts` 用
   `stripped.close(true)` 收尾 —— 该适配器的 `close(skipSave = false)` 语义是**跳过落盘**，
   所以那两条用例里的 `DROP COLUMN` 其实**从未落盘**，断言「列被删掉后值还在」是**假通过**。
   本次新写的 `task-contract-columns.test.ts` 用 `close()`（真落盘）并真的验了「老库无三列 → 重开补列
   → 老行不带键」。该老用例属既有资产、不在本次写范围，**未改**，只在此报告点名。
6. **未做（有意不做）**：时间线的**读口**目前只在 DAO / 存储件内部可用，**没有**对外 HTTP 读路由
   （SPEC 只要求「事件落盘」）。若后续要在 UI / 回放里查「这一天干了什么」，需另开一条读口 —— 那是新功能，不是本次增补。

---

## 9. 改动文件清单

**新增（7）**
`src/app/services/persistence/task-timeline-dao.ts`、
`src/app/__tests__/persistence/task-timeline-dao.test.ts`、
`src/app/__tests__/persistence/task-contract-columns.test.ts`、
`src/app/__tests__/task-timeline-service.test.ts`、
`src/core/__tests__/task-contract-six.test.ts`、
`src/hud/__tests__/sound-id-contract.test.ts`、
`src/world/objects/__tests__/task-building-terminal-split.test.ts`、
`reports/weak-model/mission_1796651148231_8-core-contract-six.md`（本文件）

**改动（源码 21 + 既有测试 9 + 文档 1）**
`packages/task-engine/src/types.ts`、`packages/task-engine/src/task-machine.ts`、
`src/core/types.ts`、`src/core/task/manager.ts`、`src/core/theme/visual-spec.ts`、
`src/hud/sound-engine.ts`、`src/world/objects/task-building.ts`、`src/world/objects/building-layer.ts`、
`src/world/dev/main.ts`、`src/app/services/task-service.ts`、`src/app/services/task-artifacts.ts`、
`src/app/services/persistence/task-record-dao.ts`、`src/app/services/persistence/instance-loader-node.ts`、
`src/app/services/persistence/task-service-client.ts`、`src/app/main/main-entry.ts`、
`src/stratix-database/StratixDatabase.ts`、`src/stratix-gateway/service/storage.ts`、
`src/stratix-gateway/service/storage-write-routes.ts`、`src/stratix-gateway/service/stratix-service.ts`、
`src/stratix-gateway/service/boot.ts`、`docs/MCP-SPEC.md`
