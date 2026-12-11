# SAC W5 报告：ledger CLI schema 预检 —— 对未迁移库先探测再查询

- 分支 `sac/w5-ledger-preflight`（基线 master 头 `4a2d96d9`，未 push / 未开 PR / 未 merge）
- 被测提交：`388a979a`（五条门禁在它上面跑；工作树与提交零差异，`git status --porcelain` 仅剩本报告）
- 合同：`designs-2026-12-09/sac/specs/W5-ledger-schema-preflight.md`（来源 R5 评审遗留：L1-M3
  边界外情况 —— CLI 对未迁移库裸报 `no such column: priority`，用户分不清「库太旧」还是「程序坏了」）
- 日期：2026-12-11 ｜ 运行时 Node `v23.11.1`（mise，cpu-lock 串行跑门禁）
- 铁律遵守：只动了 `scripts/stratix-ledger.mjs` 与 `tests/stratix-ledger-cli.test.ts` 两个文件；
  不碰 core/ledger 渲染器与引擎迁移逻辑（`schema-version.ts` 只 import 不改）；测试不删不 skip
  （既有 12 条零改动，全量 jest 19 条 skipped 与批次基线相同）。

## 0. 结论

ledger CLI 五条命令（list / show / rebuild / verify / note）连库后、任何投影查询前先跑 schema
预检：`PRAGMA table_info(character_tasks)` 探测投影所需 8 列，缺列 ⇒ 人话文案 exit 1，不再裸抛
SQL 错误。版本探测优先读 `schema_version` 表（与引擎 `getSchemaVersion` 同一条 SQL），读不到
（表缺失）退回列探测口径并在文案里如实说明。预检所需列与查询 SELECT 同源（同一常量拼装），
版本号引用 `TARGET_SCHEMA_VERSION`（SAC D12 建的唯一事实源 leaf）。五条门禁全绿（全量 jest
10644 条 0 失败），旧库 fixture 真实进程实测五命令全拦且零副作用。

## 一、交付了什么

### 交付一：预检函数（纯逻辑）+ 探测 IO（scripts/stratix-ledger.mjs，+133 行）

| 函数 | 职责 |
|------|------|
| `missingProjectionColumns(required, actual)` | 纯逻辑：所需列集合 vs 实际列集合的 diff。缺列清单**保持 required 顺序**（文案里清单顺序稳定，不随 PRAGMA 行序漂）；空数组 = 放行 |
| `preflightMessage(version, missing)` | 纯逻辑：报错文案三态 —— 版本已知且低于 target（「该库 schema 版本 X 低于投影所需的 v21（缺列：…）。请先启动服务让引擎完成迁移，或用 --data-dir 指向正确数据目录」）/ 版本未知（schema_version 表读不到，按列探测缺列…，不编版本号）/ 版本到位但列缺（半迁移状态，照拦但不冤枉版本号） |
| `readTaskTableColumns(db)` | `PRAGMA table_info(character_tasks)` → 列名数组；**表不存在 → 空数组不抛**（放行给既有查询错误路径） |
| `readSchemaVersion(db)` | `SELECT MAX(version) as version FROM schema_version`（引擎同一条 SQL）；表缺失 → null（降级列探测口径）；表在但空 → 0（引擎同口径：无已应用版本 = 基线未迁移） |
| `preflightSchema(db)` | 入口编排：探测 → diff → 缺列 `fail()` exit 1；列全 / 无表放行 |

两个单一事实源：

- `PROJECTION_COLUMNS`（frozen 8 列常量）**同时**喂预检 diff 与 `queryTaskPage` 的 SELECT 拼装
  —— 预检与查询从根上不会漂移（原来 SELECT 是手写列清单，预检若另抄一份迟早两处各改各的）。
  WHERE（status）与 ORDER BY（created_at, id）引用的列都在清单内，注释已说明。
- 版本号 `TARGET_SCHEMA_VERSION` import 自 `src/stratix-database/schema-version.ts`（零依赖
  leaf，SAC D12 专为 node 直载脚本建的进口）—— 不在 CLI 里抄第二份数字。

### 交付二：CLI 五命令接线

| 命令 | 接线方式 |
|------|------|
| rebuild / verify | 本来就自开库 —— `openReadonlyDb` 之后、副作用（mkdir / 落哨兵 / 首条查询）之前插一行 `preflightSchema(db)` |
| list / show / note | 原本**不碰库** —— 经 `withPreflight` 包装（开库 → 预检 → 跑命令 → 关库）。语义理由：旧库渲染出的投影是过期形状，指错 `--data-dir` 读旧库的 list/show/note 照样要拦；这正是合同「全走预检」的字面要求 |

未知命令（default 分支）不连库 —— 用法错误 exit 2 的语义不依赖库的状态（既有测试钉住）。

### 交付三：旧 schema fixture 实测（真实进程 + 真实旧库）

fixture（`makeLegacyFixture`）：先用引擎同款 DAO（sqlite-adapter + ensureCharacterTasksTable +
upsertTask）建全量新库带数据，再在内存态降级 —— `ALTER TABLE ... DROP COLUMN` 掉投影列 +
schema_version 打回旧值（或 `DROP TABLE IF EXISTS` 走降级路径），save 落盘后关连接，CLI 独立
进程读文件。DROP COLUMN 实测可用（sql.js 3.49.1 = SQLite 3.49）。

真实机实测输出（v12 旧库，五命令逐条跑，exit 码为进程真实退出码）：

```
### rebuild → exit=1 / list → exit=1 / verify → exit=1 / show → exit=1 / note → exit=1
[stratix-ledger] 该库 schema 版本 12 低于投影所需的 v21（缺列：priority, task_meta）。请先启动服务让引擎完成迁移，或用 --data-dir 指向正确数据目录
```

零副作用实证：五命令跑完后 dataDir 里只有 `stratix.db.sqlite`，`ledger/` 目录与 `.rebuilding`
哨兵都不存在（rebuild 的 mkdir / 落哨兵都在预检之后）。

### 交付四：测试（+5 条，17/17 全绿，既有 12 条零改动）

| 用例 | 钉住 |
|------|------|
| 旧库（缺 priority/task_meta）五命令全拦 | 人话文案逐句（版本 12 / 缺列清单 / 行动指路）+ `not.toContain('no such column')` + 无副作用（ledger/ 不存在）+ list/show/note 也被拦（它们修前不碰库） |
| schema_version 表缺失降级路径 | 「该库 schema 版本未知」+「schema_version 表读不到」+「按列探测缺列：priority」+ 不编版本号 |
| 版本到位但列缺 = 半迁移态 | `schema 版本 21 但投影所需列缺失` +「半迁移状态」照样拦 |
| 新库放行 + 无表库走既有路径 | 新库 list 照常（为预检连库但零阻塞）；0 字节库预检放行 → 既有 `no such table` 文案（既有哨兵时序钉子继续成立） |
| list 连库的代价 | 库文件缺失 → 照旧「权威库不存在」exit 1（行为变更显式钉住，见偏差 5） |

## 二、与 SPEC 的偏差与取舍（歧义裁决留痕）

1. **「投影所需的 v20」→ 实际引用 TARGET_SCHEMA_VERSION = 21**：合同写作时引擎目标版本是 20，
   落地时 `schema-version.ts` 已是 21。文案模板逐字保留，版本号参数化引用唯一事实源 —— 若在
   CLI 里抄死 20/21，引擎下次升版文案就撒谎。拦截判定只看列，版本号只进文案，所以引擎升版
   不会产生误拦。
2. **合同列清单「source/priority/labels/spec 等」→ 落地为查询实际需要的 8 列**：`labels` /
   `spec` 在 `character_tasks` 表里不存在（合同笔误 / 评审记忆偏差）；`source` 不在本 CLI 的
   查询投影里。所需列从单一事实源（`queryTaskPage` 的 SELECT）推导而不是抄合同字面清单 ——
   预检的定义就是「投影用列」，清单跟着真实查询走。
3. **版本号不参与拦截判定**：合同「版本探测优先读 schema_version 表」落在**文案层**——预检
   判定只看列 diff。理由：版本与列在半迁移 / 手工动过的库上可能互相矛盾，列是「投影能不能跑」
   的直接事实；version 高但列缺照样拦（第三种文案如实说明），version 低但列全（引擎纯加列
   未占版本号的历史先例，如 mission_id）照常放行，不产生假阳性。
4. **表不存在放行给既有 `no such table` 路径**：0 字节库 / 指错目录是「没有库」工况，「库太旧」
   是另一种工况，文案应分开；且既有测试「坏库中断不残留」逐字钉死 `no such table` 文案。
   预检只管「表在但列缺」。
5. **list / show / note 现在要连库（行为变更）**：修前这三条不碰库，库文件缺失也照常跑；
   修后为预检连库，库缺失 → 「权威库不存在」exit 1（显式测试钉住）。这是合同「五命令全走
   预检」的直接代价：预检必须有库可探测。若有人把投影目录拷走单独用 list，会被拒并指路
   （先启动引擎落一次库，或 --data-dir 指对目录）。
6. **fixture 用 DROP COLUMN 降级真实新库，不手抄旧 DDL**：降级库与真实旧库的列序 / 形状可能
   不同，但预检只看列集合，等价；且降级路径复用引擎同款 DAO 建库，比手写 DDL 更贴近真实。
   fixture 里 schema_version 表需自建（`CREATE TABLE IF NOT EXISTS`）—— sqlite-adapter 的
   `initialize()` 不建它（那是 StratixDatabase 层的活），两支路径都用显式语句表达意图，
   不依赖「恰好没有」。
7. **实现注记（过程坑，已修不留尾巴）**：`record()` 工厂按 `id.slice(-2)` 派生 createdAt，
   fixture 初版用 `task_old1` 得 `Number('l1') = NaN` → NOT NULL failed；改 `task_o01`。

## 三、门禁（五条真实跑，cpu-lock 串行，Node 23.11.1）

| 门禁 | 命令 | 结果 |
|------|------|------|
| typecheck ×3 | `npx tsc --noEmit` / `-p tsconfig.app.json` / `-p tsconfig.test.json` | 三条 exit 0，零输出 |
| eslint | `npx eslint --cache scripts/stratix-ledger.mjs` | exit 0；JSON 取证：`errorCount 0 / warningCount 1`，该 1 条 = 「File ignored because of a matching ignore pattern」—— `scripts` 与 `tests` 整目录在 ignorePatterns，**本切片改动文件无 lint 面**（诚实记录：这条门禁对改动文件是空转，与「eslint 验收别列测试文件」同一教训的正反面） |
| 定向 jest | `npx jest tests/stratix-ledger-cli.test.ts --maxWorkers=1` | 1 suite / **17 passed** / 0 fail（12 既有零改动 + 5 新增） |
| 全量 jest | `npx jest --maxWorkers=4` | **621 suites passed（1 skipped 存量）/ 10644 passed / 19 skipped（存量）/ 0 failed**，86.5s |
| `git diff --check` | exit 0（无尾随空白 / 冲突标记） |

真实机证据（fixture 实测）：见交付三 —— v12 旧库五命令 exit 1 + 人话文案逐字 + 零副作用；
三态文案（版本已知 / 未知 / 半迁移）各自在 jest 用例里逐句钉住。

## 四、已知尾巴（留给评审）

1. **「投影所需的 vN」的语义精度**：文案里的版本号是引擎迁移终点（TARGET_SCHEMA_VERSION），
   不是「投影列首次齐备的版本」。拦截判定只看列所以无假阳性；但当缺列是更早版本引入的
   （如 priority 在 v7 时代就有）时，「版本 12 低于投影所需的 v21」里 21 是偏保守的表述 ——
   精确信息在缺列清单本身。要更精确需要再维护一个「投影最低版本」数字（第二份事实源，得不
   偿失），留给评审裁量。
2. **list 的连库代价**（偏差 5）：投影目录单独使用场景若真实存在，需要评审确认是否给
   list 加「无库时降级只读投影」的逃生口 —— 本切片按合同字面全拦，不加特例。
3. **fixture 覆盖的是「列缺」工况**：「列在但类型不对」（如 priority 是 INTEGER）不在预检
   范围 —— coerce 层已有词表兜底（词表外归一 failed），真实库不存在该工况的已知案例，
   不扩预检。

## 五、提交清单

`388a979a` feat(sac): W5 ledger CLI schema 预检（scripts/stratix-ledger.mjs + tests/stratix-ledger-cli.test.ts，2 文件 +253 −5）；
本报告在其之后单独提交。
