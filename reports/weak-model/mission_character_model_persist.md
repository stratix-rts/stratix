# 角色级模型绑定落库：characters 增 model 列（schema v18）— 施工报告

- 任务：`mission_1796737326195_6`（P1）｜工作区目录 `task_1796749156425_1`｜分支 `autopilot/mission-character-model-persist`
- 自报模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）
- 运行时：`node v23.11.1` / `npm 10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
- 基线：HEAD = `origin/master` = `1196bb9c`，无漂移
- 轮数：第 1 轮；一次通过率待父会话复核

## 0. 先看这里：本单做完，「重启后还在」在专用服务拓扑下**仍不成立**

SQLite 落库层已做完、五条验收全绿。但还有两处接线在写范围外，本单不许改：

1. **改绑 / 解绑不写库**。`src/stratix-gateway/service/stratix-service.ts:386-413` 的同步写穿包装层只包了五条写命令（建档 / 改名 / 人设 / 外观 / 开关），**没包 `updateModel`** ⇒ `stratix_character_edit` 改 model / 解绑后 store 变了、SQLite 不变（专用服务拓扑里 characters 表没有别的写入点）。
2. **重启按快照文件优先恢复，快照不带 model**。`src/stratix-gateway/service/world-snapshot.ts:109`（`buildWorldSnapshot`）与 `:293`（`parseCharacterRecord`）的角色记录都没有 model；`src/stratix-gateway/service/boot.ts:711` 先用快照水合 store，`:723` 再把快照角色回写 SQLite，`:767` 的库恢复对已在 store 的 id 跳过 ⇒ 重启后运行态是「未绑定」。`src/stratix-gateway/index.ts:278` 的 `snapshotPath` 恒给。

后果：合并本单后真机重启验证**预计仍失败** —— 建档带 model 是「库里有、运行态没有」，改绑 / 解绑是「库里也没有」。

证明（暂存补丁，已还原）：临时给 `stratix-service.ts` 的包装层补上 `updateModel` 写穿后，`character-write-through.test.ts:278` 那条【现状缺口】用例变红，失败信息是 `Expected: "newapi/qwen4-35b-a3b"` / `Received: "newapi/glm-5.3-flash"`，即接上后库行立即是新值。`git hash-object` 前后同为 `f3a9026839cc3c0c9f50039efd46ad75401c4405`。

后续建议（均写范围外，需父会话另派）：
- `stratix-service.ts` 包装层补 `updateModel`（照 `:409-413` 的 `updateContextEnabled` 再写 5 行）。
- `world-snapshot.ts` 的 `buildWorldSnapshot` / `parseCharacterRecord` 带 model（照同函数里 `instanceId` 的写法；加键是加法，老档缺键 = 未绑定，不必升 `WORLD_SNAPSHOT_VERSION`）。
- 两处接上后，把本单两条【现状缺口】用例（`character-write-through.test.ts:278`、`:307`）翻成严格口径 —— 它们会先变红提醒。

## 1. 改动文件清单（18 个 + 本报告）

源码（3）：
- `src/stratix-database/StratixDatabase.ts`：文件头 v18 说明（`:122` 起）；`TARGET_SCHEMA_VERSION = 18`（`:137`）；老库建表 DDL 加列（`:795`）；ALTER ADD 兜底（`:814-816`）；`createTables` DDL 加列（`:1580`）。
- `src/app/services/persistence/game-save-dao.ts`：文件头说明（`:45` 起）；记录类型加 `model?`（`:132`）；DDL 加列（`:200`）；兜底调用（`:222`）与 `ensureModelColumn`（`:248`）；upsert 列清单（`:286`）与冲突写 `model = excluded.model`（`:301`）、绑定 `r.model ?? null`（`:321`）；SELECT 与行映射（`:372`）。
- `src/app/services/persistence/character-record.ts`：记录 → 视图（`:101`）；视图 → 记录（`:128`）。

测试（15）：
- 新建 `src/app/__tests__/persistence/character-schema-v18.test.ts`（5 条，`:106` / `:152` / `:182` / `:206` / `:229`）。
- `src/app/__tests__/persistence/game-save-dao.test.ts`：只追加一个 describe（`:102` 起，4 条）。
- `src/stratix-gateway/service/__tests__/character-write-through.test.ts`：`expectRowMatchesView` 追加 `model`（`:70`）；既有「五条写命令」用例里追加建档带 model（`:143` 起）；新增两条【现状缺口】用例（`:278`、`:307`）。
- 12 个文件只改版本断言（见 §2）。

## 2. 改了哪些既有断言（逐文件计数）

`git grep -n "toBe(17)" -- src scripts` 改前命中 12 个文件 31 处，与合同一致；改后剩 0 处，`toBe(18)` 共 31 处。

| 文件（`src/app/__tests__/persistence/`） | 处数 |
|---|---|
| `agent-health-schema-v10.test.ts` | 2 |
| `character-role-id-and-id-map.test.ts` | 4 |
| `character-schema-v9.test.ts` | 2 |
| `custom-agent-dao.test.ts` | 2 |
| `exp-schema-v12.test.ts` | 3 |
| `instance-id-column.test.ts` | 3 |
| `session-external-refs.test.ts` | 3 |
| `session-schema-v13.test.ts` | 3 |
| `task-schema-v6.test.ts` | 1 |
| `task-schema-v7.test.ts` | 4 |
| `task-schema-v8.test.ts` | 1 |
| `tasks-schema-v17.test.ts` | 3 |

- 行尾原本带注释的 13 行追加了「；v18 = characters 增 model 列」，其余 18 行只动数字。
- `task-schema-v6.test.ts:96` 写的是 `expect(version.v).toBe(17)`（不是 `versionOf(…)`），一并改。
- 除此之外没有任何既有断言被改、删、skip；`game-save-dao.test.ts` 的夹具 `record()` 没动。

## 3. 偏差（原条款 / 做法 / 理由）

**偏差 1 —— 空值不带键（合同 §1 表 B、§2 B/C 的字面是 `?? null`）。**
- 原条款：行映射 `model: row.model ?? null`；`characterViewToRecord` 写 `model: character.model ?? null`。
- 做法：`game-save-dao.ts:372`、`character-record.ts:101` 与 `:128` 三处都是「有值才带键」，空 = 不带键 ≡ NULL ≡ 未绑定（合同 §2 C 括号里认可的同口径）。
- 理由：带键必红两处既有全形状断言，而合同 §3 不许为变绿改既有断言 —— 写范围外 `game-save-coordinator.test.ts:133`（`expect(back).toEqual({ ...record, createdAt: 42 })`）与写范围内 `game-save-dao.test.ts` 的 `:65` / `:79` / `:169` 三条 `toEqual`。三处写法与同函数里 `instanceId` / `roleId` 的往返保真先例同构。
- 功能等价：带值写值、空落 NULL、解绑（显式 null）能落库（`:301` 是直接覆盖，不是 `instance_id` 那种 `COALESCE` —— 那会把解绑当成「没带」，旧模型永远清不掉）。
- 若父会话坚持带键：改上述三处表达式，并同步 4 处既有全形状断言的期望（`game-save-dao.test.ts` ×3 在写范围内，`game-save-coordinator.test.ts:133` 在写范围外）。

**偏差 2 —— 写穿用例只追加了建档一条严格断言（合同 §2 D）。**
- 原条款：在既有「五条写命令」用例里追加建档带 model、改 model、解绑三条命令返回后立即查库的严格断言。
- 做法：建档那条照做（`character-write-through.test.ts:143` 起）；改 / 解绑两条因 §0 第 1 点未接线，严格断言现在必红，另立一条断言现状的用例（`:278`）。

**偏差 3 —— 新增用例比合同清单多 3 条。**
- `character-schema-v18.test.ts` 的 `:206`（DAO 兜底）与 `:229`（恢复翻译：库里的绑定能还原成视图上的 model）；`character-write-through.test.ts:307`（钉住 §0 第 2 点）。前两条是变异抽检自查时补的 —— 「库 → 视图」这一环原先没有用例钉。

**与派单描述不符的事实。**
- `git grep model -- src/app/services/persistence` 不是零命中：`backend-preferences-node.ts:18` 到 `:91` 共 10 行，是 Copilot 模型配置，与角色档案无关；角色档案相关确实零命中。
- 行号与 `origin/master` 核对一致（v9 兜底 `:789-795`、建表 DDL `:1535-1553`）。

## 4. 验收（最后一次代码改动之后，按派单顺序）

2026-12-08T17:14:09Z – 17:16:13Z（`date -u` 实测）；跑前 `nproc` = 20，load average 4.37 / 3.78 / 2.41，未与其它重命令并行。

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 三条各自 0 |
| 2 | `npx jest src/app/__tests__/persistence src/stratix-gateway/service/__tests__/character-write-through.test.ts src/core/__tests__/character-model.test.ts --runInBand` | 0 | `Test Suites: 51 passed, 51 total`；`Tests: 423 passed, 423 total`；17.7 s |
| 3 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total`；`Tests: 31 passed, 31 total` |
| 4 | `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 530 passed, 530 of 531 total`；`Tests: 19 skipped, 8614 passed, 8633 total`；50.9 s |
| 5 | `git diff --check` | 0 | 无输出（暂存后又查一次 `git diff --cached --check`，同样 0） |

- 改动前基线：typecheck 三连 0；命令 2 是 `50 suites / 412 tests`。落盘后 `51 / 423`，增量 +1 suite / +11 tests，恰好等于新增用例数（v18 文件 5 + `game-save-dao` 4 + 写穿 2）。
- 全量 jest 没有单独跑改动前基线。19 条 `skipped` 的用例名（web_search / httpbin / 执行 JavaScript / spritesheets 元数据等）不在本单改动的文件里，jest 配置未动。

## 5. 变异抽检（写报告之前做，改坏后已从备份恢复，`cmp` 一致）

| 变异 | 对应用例 | 结果 |
|---|---|---|
| M1 `StratixDatabase.ts:814` 的 v18 兜底改成不可达 | v17 老库迁移 | 杀死（1 failed） |
| M2 删掉 `game-save-dao.ts:301` 的 `model = excluded.model` | 改绑、解绑 | 杀死（2 failed） |
| M3 `character-record.ts:101` 记录 → 视图的 model 强制为 null | 恢复翻译 | 杀死（1 failed） |
| M4 `character-record.ts:128` 视图 → 记录的 model 强制为 null | 五条写命令 ⑥、现状缺口 | 杀死（2 failed） |
| M5 `game-save-dao.ts:372` 行映射的 model 强制为 null | 带 model 读回一致、改绑 | 杀死（2 failed） |
| M6 `TARGET_SCHEMA_VERSION` 改回 17 | v18 文件三条 | 杀死（3 failed） |

首轮 M3 / M4 / M5 用「整行换成 `{}`」的改法，对象字面量语法不合法，套件报 `Test suite failed to run`，不算杀死；换成类型合法的改法后重跑如上。M3 另用「展开空对象」的改法复核一次，同样杀死。

## 6. 第 2 步 E：只读 PRAGMA 的真实输出

对象是我自己的测试用临时库（手工造的 v17 形状老库 + 一行存量数据），没有打开专用实例的库。

```
--- BEFORE migrate (hand-built v17 library): schema_version(MAX) = 17; column count = 15
cid|name|type|notnull|dflt_value|pk
(no column named model)
--- AFTER StratixDatabase.initialize(): schema_version(MAX) = 18; column count = 16
cid|name|type|notnull|dflt_value|pk
15|model|TEXT|0|null|0
row after: [{"id":"c_old","name":"old","kind":"codex","persona":"p","level":1,"exp":0,"appearance":null,"body_type":null,"skin_id":null,"external_session_id":null,"context_enabled":1,"created_at":100,"updated_at":100,"instance_id":null,"role_id":null,"model":null}]
```

## 7. 已知限制

1. §0 的两处写范围外接线没做，「重启后还在」未达成。
2. 回写窗口期：`world-snapshot.ts` 接线之前，每次服务重启的 `writeBackRestoredCharacters`（`boot.ts:723`）用不带 model 的快照记录 upsert，会把库里的 model 清回 NULL；接线后不再发生。
3. `roster-materializer.ts` 的建行 INSERT 不带 model，行落 NULL = 未绑定（合同规定不改）。
4. 真机「重启后还在」没验证（合同不许碰专用实例的库）。
5. `src/core/__tests__/character-model.test.ts` 只跑没改（命令 2 里全绿）。

## 8. 时间戳

- Stratix 时间戳：工作区目录 `task_1796749156425_1` = 2026-12-08T16:59:16Z；编组任务 `createdAt` 1796737326195 = 2026-12-08T13:42:06Z。
- 本机 `date -u` 实测：核对任务号 16:59:45Z；最终验收 17:14:09Z – 17:16:13Z。
