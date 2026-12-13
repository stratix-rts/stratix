# 写穿滞后判定报告（task_1797199053322_1）

- SPEC：写穿105ms滞后判定：WAL可见性还是真异步（复现加口径修正）
- 判定：**真异步落盘**（非 WAL 可见性；WAL 在本仓机制上不存在）
- 判据方法：jest harness + 真临时目录库（`createServiceStorage({ dataDir })`），bus 发
  `character_create` 等写命令；命令返回**同一时刻**双读（全程无 sleep）：
  a. 拷走 `<dataDir>/stratix.db.sqlite`，用独立 SQLite 引擎（node:sqlite）读拷贝（复刻 R3 读法）；
  b. 对同一路径开第二条连接（node:sqlite，同文件不同连接）。

---

## 1. 判定结论

**真异步落盘**。写穿对**内存库**是同步的（命令返回时 sql.js 内存库立即可见新行），但对**磁盘文件**
是异步的（要等 `scheduleSave()` 的 100ms 防抖 `setTimeout` 触发 `saveAtomically()` 后才换血）。

SPEC 的两分支判据在本仓的机制现实下合并成了一个：
- 「WAL 可见性」分支成立的前提是存在 WAL/journal —— 本仓没有（见 §3 机制）；
- 读法 a 与读法 b 读的都是**同一份磁盘字节**，防抖窗内两者同见同不见；
- 实测 3/3 轮 a、b 均不可见、进程内内存库可见 ⇒ 判「both invisible ⇒ 真异步」，合同 FAIL 成立，
  按 SPEC 真异步分支履行修复义务（§4）。

## 2. 复现数据表（修前基线）

同一时刻三读；`probeMs` = 三读完成时刻 − 命令返回时刻（每轮 ≤1ms，即读法确实发生在「返回瞬间」）；
「磁盘可见时点」= 轮询读法 a 直到本轮新行出现（轮询带 5ms 异步小睡让出事件循环——防抖保存在
`setTimeout` 里，同步忙等会让它永远不触发；R3 的外部进程轮询带 sleep，等价于让出）。

| 轮 | probeMs | a 拷贝文件 | b 第二条连接 | c 进程内内存库 | 磁盘可见时点（自命令返回起） |
|----|---------|-----------|-------------|---------------|---------------------------|
| 1 | 1ms | NOT_FOUND | NOT_FOUND | FOUND | 42ms* |
| 2 | 1ms | NOT_FOUND | NOT_FOUND | FOUND | 103ms |
| 3 | 1ms | NOT_FOUND | NOT_FOUND | FOUND | 103ms |

\* round1 的 42ms 是它落进了启动期已打开的防抖窗（首条 `INSERT` 距上一轮落盘不足 100ms）；
round2/3 的 103ms 与 R3 观察到的 105ms 定量吻合（100ms 防抖 + 毫秒级 IO）。

修复后同一 harness 复跑：a、b 在命令返回瞬间即 FOUND（探针整测从 259ms 掉到 15ms——防抖等待消失）。

（复现探针为一次性脚本，取证完成已删，不入仓；钉住测试见 §5。）

## 3. 机制（file:line）

**journal_mode / synchronous / checkpoint 三问的答案：在本仓全部不适用。**
`src/stratix-database/StratixDatabase.ts:295-296` 注释明说「sql.js doesn't support WAL mode」——
本仓驱动是 sql.js WASM **内存适配器**（`src/stratix-database/sqlite-adapter.ts:1-18`，better-sqlite3
兼容 API），磁盘文件是整库 `db.export()` 序列化的产物，不是 SQLite journal/WAL 写出的页文件。
所以：没有 journal（journal_mode 无意义）、没有 fsync 语义（synchronous 无意义）、没有 checkpoint
概念（每次落盘是整库重写，非增量页合并）。「WAL 可见性」在本仓机制上不可能成立。

**磁盘滞后机制**（决定性源码链）：
- `src/stratix-database/sqlite-adapter.ts:69` —— `Statement.run` 每次只调 `this.ownerDb.scheduleSave()`；
- `sqlite-adapter.ts:232-242` —— `scheduleSave()`：标脏 + `setTimeout(…, 100)` **防抖**；
- `sqlite-adapter.ts:201-208` —— `saveAtomically()`：`db.export()` → `writeFileSync` 临时文件 →
  `renameSync`（POSIX rename 原子替换，崩溃不留半截文件）；
- `src/stratix-gateway/service/stratix-service.ts:409-505` —— 组合根写穿接线：五条写命令 + 改绑 +
  删除，core 裁决通过后调 `storage.upsertCharacters([record])` / `storage.deleteCharacter`；
- `src/stratix-gateway/service/storage.ts:853`（`upsertCharacters`）/ `:835`（`deleteCharacter`）——
  写穿落库走 DAO 逐行 `stmt.run`（`game-save-dao.ts:283` 起）与手工 BEGIN/COMMIT 级联
  （`capacity-limits.ts:321` 起），都**不在** adapter 的 `transaction()` 包装里 ⇒ 不走「COMMIT 后同步
  `save()`」的既有路径（`sqlite-adapter.ts:286-303`）；
- 修复前整个 service 域唯一等价的同步落盘手势是 `persistTaskStrict`（`storage.ts:607`，SAC A1 严格口）。

## 4. 修复（SPEC 真异步分支义务：命令返回 = 已持久化；限 storage.ts / stratix-database 域）

照 `persistTaskStrict`（`storage.ts:607`）先例，在门面两个写穿口补同一原子手势
`saveAtomically?.()`（能力可选，驱动没有 = 只进内存库，与 persistTaskStrict 同一口径）：
- `upsertCharacters`：`upsertCharacterRecords(db, accepted)` 成功后落盘（命令返回 = 磁盘已见）；
- `deleteCharacter`：`deleteCharacterCascade` 成功后落盘（手工事务不触发同步落盘，同款收口）。
- 未改 core / 任务状态机；未动 Electron `main.ts`（自带 db 实例，不在 storage.ts / stratix-database 域）；
  未弱化「返回即已落」合同——修的是机制本体（收掉写穿路径上的防抖窗），不是把探针口径改绿。

## 5. 钉住测试

新增 `src/stratix-gateway/service/__tests__/character-write-through-disk-sync.test.ts`（3 用例，全绿）：
- create：命令返回瞬间双读（a 拷贝 + b 第二条连接）都必须看到新行，且 `instance_id` 正确；
- name.update：返回瞬间磁盘拷贝里旧名没了、新名就位；
- delete：返回瞬间磁盘拷贝里那行已经没了。
- 全部断言同步执行、无 sleep——「sleep 等防抖窗」测的是最终一致，不是「返回即已落」；文件头部注明
  该禁令。真临时目录、真库文件、独立引擎读磁盘字节，无 mock / 内存假库。
- node:sqlite 说明：`@types/node@20` 无 sqlite 类型声明，测试内按仓内 CJS 先例
  （`chat-persistence.test.ts:27` 的裸 `require` 同款写法）引入并把形状收窄到用到的口。

## 6. 验收命令（逐条、原样、按序；一次通过）

| 命令 | 结果 |
|------|------|
| `npx jest src/stratix-gateway/service/__tests__/character-write-through.test.ts --silent` | 7/7 passed |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:tests` | exit 0 |

防回归加验：`npx jest src/stratix-gateway/service --silent` → 39 套件 / 306 测试全绿。

## 7. 自查清单

- 红线核查：未弱化/删除「返回即已落」合同；未动任务状态机；无 mock/内存假库；
  未 push / PR / merge / checkout main；未 git commit；无 bundle / HANDOFF / 临时 GIT_DIR（快照交付）；
  `docs/UBIQUITOUS-LANGUAGE.md` 用词（写面 / 双轨等）沿用。
- 一次通过情况：钉住测试与既有写穿测试一次过；两条 typecheck 一次过；探针阶段 4 次迭代
  （配置 CJS 化、类型收窄、异步轮询修正）属取证脚本轮次，不影响交付物一次通过。
- 越界次数：**0**。
- 自报：模型 **glm-5.3-flash**，通道 **dsh**（端点 new-api），代号 试锋。
