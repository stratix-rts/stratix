# SAC 域一 L1：任务账本投影 —— 实现报告

- **日期**：2026-12-10
- **分支**：`sac/l1-ledger-projection`（基线 wave-a 头 `a2822e11`，未 push / 未开 PR / 未 merge）
- **合同**：`designs-2026-12-09/sac/specs/L1-ledger-projection.md`；总设计 §2 域一：`designs-2026-12-10/PLATFORM-DESIGN.md`
- **铁律遵守**：零 token（CLI 是本地进程，全程不经模型）；投影失败绝不影响主事务（fire-and-forget + `logger.warn` 双层兜底）；不改 schema、不加 MCP 工具、不动任务相位取值；未碰 wake-adapter / dispatch / session-reuse。

## 交付清单

### 交付一：渲染器纯模块 —— `src/core/ledger/ledger-projection.ts`（334 行，新增）

零 import（LAW-2 合规），node 23 原生类型剥离可直接载（CLI 复用同一真相）。

| 导出 | 行号 | 职责 |
| --- | --- | --- |
| `LedgerTaskRow` | :63 | 投影输入行（`priority: number \| string`，见偏差 1） |
| `renderLedgerTask` | :169 | 固定 8 段落 md：标题 / phase / pool+priority / depends_on / spec+report / goal / updated_at(ISO) / `## recent trail`（≤3 条或 `- （无）`）；结尾恒一个 `\n` |
| `LedgerTaskSourceRecord` | :104 | 现有任务行的结构子集（tolerant：坏形状丢字段不抛） |
| `ledgerTaskRowFromRecord` | :259 | 行 → LedgerTaskRow；trail 从**任务行自身**派生（见偏差 2）：claim → stage → outcome |
| `ledgerTaskFileName` / `ledgerTaskRelPath` | :296/:301 | 文件名安全化（`[^A-Za-z0-9._-]`→`_`） |
| `extractLedgerNotes` / `composeLedgerFile` / `appendLedgerNote` | :306/:322/:330 | md 契约操作件：notes 段（`## notes` 到 EOF）提取 / 正文+notes 合成 / 追加备注。compose+extract 往返不变式是 rebuild 幂等的根 |
| 常量 | :33-:37 | `LEDGER_LINE_TEXT_MAX_LEN=80`、`LEDGER_TRAIL_MAX_LINES=3`、`LEDGER_TRAIL_LINE_MAX_LEN=120`、`LEDGER_NOTES_HEADING`、`LEDGER_REBUILD_SENTINEL` |

### 交付二：投影服务 —— `src/app/services/ledger-projection-service.ts`（263 行，新增）

`createLedgerProjectionService({ ledgerDir, db?, logger? })` → 三个口：

- `syncTask(row)`（:137）：哨兵在跳过（只告警一次）→ 读现有 notes → compose → tmp(pid)+renameSync 原子写。全 try/catch 只 `logger.warn`，**no-throw**（fire-and-forget 红线）。
- `rebuildAll()`（:198）：写 `.rebuilding` 哨兵 → 三状态视图（active/done/failed = 六态全覆盖）keyset 分页（DAO `listTaskPage`，每页 ≤100）逐行写 → 孤儿 .md 清除 → **成功才撤哨兵**（中断残留 = 可重跑的显式痕迹）→ `{ written, removedOrphans }`。库句柄缺省拒绝。
- `verifyAll()`（:236）：期望 = `compose(库渲染, 现有 notes)` 逐字节比对；漂移三类 `mismatch/missing/orphan` → `{ ok, checked, drift }`。notes 编辑天然不算漂移（期望值就含现有 notes）。

### 交付三：人工救场 CLI —— `scripts/stratix-ledger.mjs`（451 行，新增）

`node scripts/stratix-ledger.mjs <command> [--data-dir <dir>]`：

| 命令 | 行为 | 退出码 |
| --- | --- | --- |
| `list [--phase X]` | 读投影目录，`taskId\tphase\ttitle` 单行 | 0/2 |
| `show <taskId>` | 输出该任务投影全文 | 0/1/2 |
| `rebuild` | 只读库 → 渲染 → 哨兵 → notes 保留 → 孤儿清除 | 0/1/2 |
| `verify` | 哈希级比对；漂移输出 `DRIFT <kind>\t<taskId>` | 0=一致 / 1=有漂移 / 2 |
| `note <taskId> <文本>` | 追加 ISO 时间戳备注，**只改投影文件不回写库** | 0/1/2 |

开库：直接用 sql.js（`initSqlJs` + `new SQL.Database(fs.readFileSync(dbPath))`），只读、close 不落盘（见偏差 4）。渲染/映射/notes 契约全部 import core 纯模块（node 23 类型剥离直载 .ts），CLI 自身只复制裸 SQL 行 coerce 一小段（status 词表外归 failed、priority 只认 P0–P3、task_meta 形状粗筛，与 DAO `parseTaskMeta` 同口径）。

### 接线：`src/stratix-gateway/service/storage.ts`（唯一修改的既有文件）

SQLite 唯一写侧收口（`persistTask` :545 / `persistTaskStrict` :566 承接全部任务写路径），接线在此不造重复事件：

| 位置 | 改动 |
| --- | --- |
| :51-55, :114-115 | import（`createLedgerProjectionService` / `LedgerProjectionService` / `ledgerTaskRowFromRecord`）+ 注释 |
| :265-270 | `ServiceStorageOptions.ledger?: LedgerProjectionService \| false`（显式注入优先——测试打桩；缺省 dataDir 给了就起 `<dataDir>/ledger`；`false` 显式关） |
| :518-532 | 构造：`false→null`；注入优先；dataDir 有则 `createLedgerProjectionService({ ledgerDir: path.join(options.dataDir,'ledger'), db, logger })` |
| :534-543 | `syncLedgerProjection(record)` 助手：`syncTask` 契约 no-throw，仍兜一层 try/catch `logger.warn` |
| :555 | `persistTask`：upsertTask 成功后调用 |
| :572-573 | `persistTaskStrict`：`saveAtomically()` **之后**调用（投影失败绝不混进认领裁决信号） |

### 单测（三个新文件）

- `src/core/ledger/__tests__/ledger-projection.test.ts`（245 行，14 例）：渲染全字段/缺字段/截断/多行压一/trail ≤3、映射 trail 派生顺序/坏形状跳过/updatedAt 链、notes 追加与 compose+extract 往返不变式、文件名安全化。
- `src/app/__tests__/ledger-projection-service.test.ts`（287 行，13 例）：真实 sql.js 适配器 + 临时文件库；原子写无 tmp 残留/notes 保留/目录不可写只告警不抛/幂等；rebuild 全量/幂等逐字节同/哨兵残留重跑/孤儿清除/窗口内 syncTask 跳过；verify 一致/篡改/notes 免疫/missing+orphan；无库句柄拒绝。
- `tests/stratix-ledger-cli.test.ts`（241 行，7 例）：spawn 真实 node 进程端到端：rebuild→list→show、verify 篡改 exit 1 点名、note 追加+rebuild 保留+不回写库（读库 bytes 搜不到备注）、rebuild 幂等+孤儿清除、missing/orphan 漂移、错误面（exit 1/2）、**CLI 全程只读库**（跑完库文件 mtime/size 不变）。

## 门禁真实输出（cpu-lock 串行，node 23.11.1 via mise）

| # | 命令 | 结果 |
| --- | --- | --- |
| 1 | `npm run typecheck` | **exit 0**（core 映射器最终修改后复核） |
| 2 | `npx eslint src/core/ledger/ledger-projection.ts src/app/services/ledger-projection-service.ts src/stratix-gateway/service/storage.ts` | **exit 0**，零 lint 输出（eslint 对干净文件无输出，证据 `/tmp/l1-eslint.json` 仅含 cpu-lock 两行；tests/、scripts/ 在 ignorePatterns 内故不在 lint 清单） |
| 3 | `npx jest <三个新测试> --runInBand` | **exit 0**，`Tests: 34 passed, 34 total`（6.5s） |
| 4 | `npm run test:arch` | **exit 0**，`Tests: 31 passed, 31 total`（6.7s） |
| 5 | `npx jest --maxWorkers=4`（全量） | **exit 0**，`Test Suites: 1 skipped, 595 passed`；`Tests: 19 skipped, 10182 passed, 0 failed`（74.0s） |
| 6 | `git diff --check` | **exit 0**（无空白错误/冲突标记） |

**LAW-5 预检**：20 个新导出名（`LedgerTaskRow`/`renderLedgerTask`/`composeLedgerFile`/…/`createLedgerProjectionService`）全仓 `grep -w` 扫描，定义只存在于 core/app 两处新文件；唯一命中外部的三个名字（`ledgerTaskRowFromRecord`/`LedgerProjectionService`/`createLedgerProjectionService`）在 storage.ts 均为 import 引用，无第二处独立定义。

## 偏差清单（与 SPEC 的显式分歧）

1. **`priority` 类型**：SPEC 写 `priority?: number`；现场权威库是 `P0`–`P3` TEXT（`MissionPriority`）。改为 `number | string` **原样渲染**——做 `P1→1` 换算等于编造第二套口径。
2. **trail 来源**：recent trail 不读 `session_events`（滚动归档会删行 → verify 永不收敛），改为**从任务行自身派生**（`claim`/`pipeline`/终态时间戳）：`claim worker=<id> epoch=<n>[ expired]` → `stage=<s> attempts=<n>[ commit=][ err=首行]` → `outcome <status> at=<ISO>`。权威库不归档 ⇒ rebuild 逐字节可复现。
3. **`specPath`/`reportPath`/`dependsOn`**：现场无对应列，恒渲染 `—`（tolerant 纪律：列来了字段即透传，`LedgerTaskRow` 已留位）。
4. **CLI 开库方式**：直接用 sql.js 而非复用 `sqlite-adapter.ts` —— 该模块 import fs-extra（CJS），node 23 原生类型剥离下命名导出探测不到拒载。同一引擎/同一 wasm 文件/同样只读不落盘，行为等价。
5. **verify 不落静态哈希清单**：每次 verify 从库重算期望值（= `compose(库渲染, 现有 notes)`）逐字节比对。原因：notes 段是人工可编辑资产，静态哈希清单会把合法备注编辑误报成漂移；重算式 verify 对 notes 天然免疫，且不需要额外的清单文件。
6. **「篡改」的精确定义**：`## notes` 段（到 EOF）内的一切差异 = 人工备注、不算漂移；notes 之前的正文任何差异 = mismatch。测试用「正文头部插行」模拟篡改（尾部 append 会被 notes 段语义吃掉）。
7. **孤儿投影**：SPEC 未细说；实现为 rebuild 显式清除（逐个 `logger` 记录）+ verify 计 `orphan` 漂移。

## 已知边界

- 投影目录 owner 已定 dataDir（`<dataDir>/ledger`），不进 git；无数据时 CLI 明确报「权威库不存在」exit 1。
- `syncTask` 的哨兵跳过告警每服务实例只发一次（`warnedSkipWhileRebuilding`），重建收尾后复位。
- CLI `note` 在投影文件缺失时拒绝（exit 1）—— 不给库里不存在的任务凭空造投影。

## 提交

- 单 commit 语义化提交（`feat(sac): L1 任务账本投影 …`），未 push、未开 PR、未 merge、未 amend。
