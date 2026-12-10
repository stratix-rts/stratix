# SAC E15 · goal 爬山循环（接手班次）

> 2026-12-10。上一班（GLM 5h 窗口 429 打断）在同一 worktree / 分支上做了一半，本班次接手续完。
> 合同：`~/.openclaw/workspace/research/designs-2026-12-09/sac/specs/E15-goal-hillclimb.md`；
> 分支 `sac/e15-goal-hillclimb`（基线 = E14 合入后的 wave-a 头 `a2822e11`）。
> 接手时现场核实：实现层基本写完（20 modified + 12 untracked、无提交），欠的是收尾 —— 测试修复、
> 版本断言适配、门禁五条、报告、提交。本报告覆盖全量改动（上一班的实现 + 本班的收尾）。

## 1. 合同逐条去向

### 1.1 schema v20 —— `character_tasks` 增可空 `goal` 列 ✅

- `src/stratix-database/StratixDatabase.ts`：`TARGET_SCHEMA_VERSION` 19 → **20**；v20 = 纯加列
  `ALTER TABLE character_tasks ADD COLUMN goal TEXT`（可空、无 DEFAULT，**不重建表、不动 status CHECK**）；
  全新库 `createTables` 建表即带 `goal` 列；注释写明 why 升版本号（goal 是「这张表认不认爬山循环」的机器可读标记）。
- `src/app/services/persistence/task-record-dao.ts`：DAO 侧同构 —— CREATE TABLE 带 `goal TEXT`（排在 `task_meta`
  之后、表尾）+ `ensureCharacterTasksTable` 兜底补列；`serializeGoal` / `parseGoal`（读口不抛：NULL / 坏 JSON /
  形状不对 ⇒ 不带键，绝不把半截状态泄给消费方）；upsert 的 `goal = COALESCE(excluded.goal, …)` 保网关快照不抹值。
- `packages/task-engine/src/types.ts` + `src/core/types.ts`：`TaskGoal`（text / version / phase / maxRounds /
  round / bestScore / 可选 trailFile）、`GOAL_PHASES`（climbing / converged / stalled / aborted）、
  `isGoalPhase`、`DEFAULT_GOAL_MAX_ROUNDS = 5` / `MAX_GOAL_ROUNDS = 50` / `MAX_GOAL_TEXT_LEN = 20000` /
  `MAX_GOAL_RATIONALE_LEN = 2000`；core 再导出。
- **铁律落实**：`goal.phase` 是 goal 自己的字段（`GOAL_PHASES`），**不新增任务相位**；`GOAL_PHASES ∩ TaskStatus = ∅`
  有聚合门禁测试钉住（`hill-climb.test.ts` 末尾）。
- 波及适配：15 个 persistence 套件的版本断言随目标版本走（`toBe(19)` → `toBe(20)`，全部核验为
  `versionOf / version.v / MAX(version)` 断言后才替换）；版本史尾注补「v20 = character_tasks 增 goal 列（SAC E15）」；
  `task-pull-fields.test.ts` 的 DDL 列序断言 `slice(-4)` → `slice(-5)`（表尾 = `… task_meta, goal`）；
  两处「版本升 19」的用例名 / 头注改 20。新增 `task-goal-column.test.ts`（v19 老库补列 + 新库即带 + 往返）。

### 1.2 `computeGoalScore(gateResult, reviewVerdict)` ✅

`src/core/goal/score.ts`（75 行，纯函数）：门禁五条全绿 = **60 基座**（任何一条红 = **0 分**，该轮直接不采纳）；
评审 approve = **+40**；request_changes 按 blocker **−25** / major **−12** / minor **−3** 计负，**下限 0**。
与合同逐字一致；`__tests__/score.test.ts` 钉全组合。

### 1.3 爬山状态机（纯模块）✅

`src/core/goal/hill-climb.ts`（185 行，零 IO 零依赖）：`accept`（**严格更优**才采纳，version + 1）/
`reject-keep`（保留原文）/ `converged`（满分收口）/ `stalled`（轮次触顶，如实上报不假装收敛）/
`aborted`（外部取消）。轮次推进、轨迹行、bestScore 更新全部纯判定；`__tests__/hill-climb.test.ts` 钉全迁移面。

### 1.4 CLI 三命令 ✅

- `scripts/stratix-goal.ts`（203 行薄入口：argv 解析 / 开库 / 打印 / 退出码 0/1/2）+
  `src/app/services/goal-cli.ts`（235 行逻辑体，可测）。
- `stratix goal set <taskId> --text "…" [--max-rounds N]`：挂 goal（version=1 / climbing / round=0 /
  bestScore=null）；已有 climbing goal ⇒ `goal_already_climbing` 拒（**不偷偷覆盖爬到一半的目标**）；
  终态 goal 允许重新挂；`trailFile` 不写（缺省路径规则只在 goal-service 一处）。
- `show`：快照 + 轨迹尾部（最多 10 行）；`abort`：置 phase=aborted，幂等（no-op 如实说明）。
- abort **真迁移**才发 `goal_aborted` 事件包进共享档案（`emitGoalAbortedEvent`，`transitioned` 标记防重复广播）；
  半轮取消分数无从谈起 ⇒ 事件 context 不带 score / round 键（不冒充 0）。
- 可见性边界（脚本头注明）：CLI 直写 SQLite，运行中的网关到下次启动装载才看见挂上的 goal。

### 1.5 MCP 三工具 ✅

`src/stratix-gateway/mcp/tools/goal.ts`：`stratix_goal_get`（只读）/ `stratix_goal_propose`（只提案，
**不采纳** —— 采纳与否状态机说了算）/ `stratix_goal_advance`（带证据推进一轮；证据读不到 ⇒
`goal_evidence_unreadable` fail closed）。注册表 46 件（order 29.94 / 29.95 / 29.96，排在 review_submit 29.93
之后）；副驾白名单三件全开（`copilot.ts`）；错误码 `goal_not_found` / `goal_not_climbing` /
`goal_evidence_unreadable` 进附录 A（retryable 口径与目录共享语义一致）。
波及适配：`pull-result.test.ts`（清单末 8 件含 goal 三件 + 错误码段序）、`registry.test.ts`（46 件）。

### 1.6 泵接线（合同铁律要求的注明）✅

`GoalPumpHooks = { onGateOutcome / onVerdictApplied / onRoundWithoutVerdict }`（`goal-service.ts` 导出），
三个钩子**全部可选注入**：

- `src/stratix-gateway/service/boot.ts`（+9 行）：`ServiceBootOptions.goalRounds?` 选项，给了才透传给执行环；
- `src/stratix-gateway/service/task-execution.ts`（+8 行）：`goalRounds?` 依赖，给了才透传给 task-service；
- `src/app/services/task-service.ts`：门禁管线出裁决处 `onGateOutcome`（fire-and-forget，抛错不绑架交付回执）；
- `src/app/services/review-service.ts`：裁决应用处 `onVerdictApplied`（approve 与 request_changes 都应用，
  负分计负）、无可用裁决收场处 `onRoundWithoutVerdict`。

**不给钩子 = 行为与 E15 之前逐字一致**（缺省不接 = 泵不推进 goal；单测 / 嵌入式用法走这条）。
**未碰** wake-adapter / dispatch-pump-service / session-reuse / core/ledger —— 泵接线只加了上面这些钩子位。

### 1.7 D11 事件衔接 ✅

- **修了 `src/core/needs-you/event-packet.ts` 的真 bug**：`GoalCycleInput` 声明了 score / round / goalVersion
  但 `buildEventPacket` 从不消费（死输入）—— 现在装填进 context 的 `goalScore` / `goalRound` / `goalVersion`
  三键；分数要有限数、轮次 / 版本要非负整数，否则不带键（**缺省即事实不存在，不冒充 0**）。
- `GET /api/copilot-events` 路由挂载（`src/stratix-gateway/api/routes/copilot-events.ts` + 组合根
  `index.ts` `app.use('/api/copilot-events', …)`）—— D11 报告明说留给集成者的那一步；limit 缺省 50 上限 500，
  未附档案 503（不冒充「没有事件」）。
- 共享存档实例 `src/app/services/persistence/copilot-events-archive-node.ts`：`createCopilotEventsArchive(dataDir)`，
  组合根建一个实例，goal-service 的 emitEvent（写）与路由（读）共用；每次读重读文件（文件是真相 ——
  CLI / 泵可能追加过），追加进程内 promise 链串行化；泵自己的懒加载存档并存，写同一份文件。
- 四个状态变化：`goal_accepted` / `goal_converged` / `goal_stalled` 经 goal-service `advanceScored` →
  `emitEvent`；`goal_aborted` 经 CLI abort 成功处追加共享档案。**reject-keep 不发事件**（text / version /
  phase 全没变，不是状态变化；轮次事实在轨迹 jsonl 里）。
- **防双记账**：门禁绿的轮只在「裁决应用」或「无裁决收场」**之一**推进；`task.completed` 不推进；
  钩子推进读 store 当前 goal（防陈旧快照）。`docs/SAC-EVENTS.md` 增量（§1.1 四状态表 / context 三键 /
  路由挂载状态）已写。

### 1.8 文档 ✅

`docs/MCP-SPEC.md` → **v1.37**：TOC / §2.38–§2.40 三节全文 / §3.1 表 / §3.4 只读与写清单 / 附录 A 三行错误码 /
§4.2 动词登记 / §5.5 版本行（newest-first）。`docs/SAC-EVENTS.md` 如 1.7 所列。

### 1.9 测试 ✅（不删、不 skip）

新增 8 个套件文件：`score.test.ts` / `hill-climb.test.ts` / `goal-service.test.ts` / `goal-cli.test.ts` /
`task-goal-column.test.ts` / `mcp/__tests__/goal.test.ts` / `api/routes/__tests__/copilot-events.test.ts` /
`event-packet.test.ts` 增 goal 四状态 describe（4 用例）。
接手班修复的失败用例（修复，非删改语义）：goal-cli.test.ts 的 fs 导入错误；goal-service.test.ts 三条
（`expect.any` 不能进 JSON.stringify、夹具种子任务查错、钩子推进读 store 防双记账 —— 判定实现正确、重写夹具按
store 状态连续驱动）；mcp goal.test.ts 的 readonly 数组与 retryable 期望。
`git diff HEAD` 无任何 `.skip` 增行；全量的 1 skipped 套件 / 19 skipped 用例为既有（修复前后计数一致）。

## 2. 写范围外的必要偏差（一件，非 E15 功能改动）

**`src/stratix-gateway/service/__tests__/dispatch-pump-wiring.test.ts`（12 行）—— wave-a 合并缝隙修复（E14 已修过一次，本分支重修）。**
全量 jest 收尾时暴露：该套件「pass」后进程以 exit 1 崩溃。两条根因都在 HEAD（与本切片无关，git 取证）：

1. **孤儿续体**：FIX4b R3-01（`8e288763`）的用例把 async 回调交给 `withWakeSwitch` 却没 `return` / `await`
   —— jest 在 2ms 判定通过，用例体在套件结束后继续跑，断言失败变成 unhandled rejection 在收尾时崩进程
   （`Ran all test suites` 之后才炸，套件计数永远显示 pass）。
2. **B06b 缺省开**：用例断言真唤醒 spawn 的是 `openclaw agent exec …`，但 B06b ②（`b04624d8`，比 R3-01
   **晚 2 分钟**提交）把真唤醒缺省改成 bwrap 只读根沙箱 —— 实际 spawn 的是 `bwrap … stratix-pid-guard …
   openclaw agent exec …`。

**这个坑 E14 班次已经定位并修过**（`c9247b23`，提交于 16:35，在 `sac/wave-a` 上）—— 但本分支基线
`a2822e11`（15:36）早于它切出，基线里没有这个修复，于是本班重修。处理方式：**逐字采用 `c9247b23`
的后镜像**（本文件基线 blob 与其 pre-image 同为 `f7ed4d3f`，该提交只动了这一个文件；`git diff c9247b23`
对本文件为空）—— 修复 = `await withWakeSwitch(...)` + 进程环境钉 `STRATIX_SANDBOX_RO=0`（用完还原；
exec 形态归本用例，沙箱形态另有 B06b 专门用例，先例 wake-e2e.test.ts:230）。逐字同版的价值：未来
`wave-a → e15` 合入时这段 hunks 两侧相同，自动消解、不产生冲突。

**不改任何泵 / adapter 实现**；铁律「不碰 dispatch-pump」指实现域 —— 挡住门禁④的测试缝隙不修，
五条门禁永远 exit 1，按合并收尾适配先例处理并在本节如实记录。

## 3. 明确没做的事

- **没接** gates_exhausted / task_question / worker_exited_without_result 三路真出口（D11 §4 列明在写范围外，
  E15 只接 goal 四 kind）。
- **没做** goal 的 Web UI / 评审面板 —— 合同面只有 CLI + MCP。
- **没碰** wake-adapter / dispatch-pump-service / session-reuse / core/ledger 实现。
- **没动** 既有 MCP 工具的参数语义（goal 三件是纯追加）。

## 4. 门禁（五条，全部经 cpu-lock 串行，Node 23.11.1）

### 附录 A · typecheck（门禁 ①）

```
bash cpu-lock.sh sh -c 'npm run typecheck && npm run typecheck:app && npm run typecheck:tests'
[cpu-lock] 结束 exit=0
[task-engine dist] 清单已写入 …/build-manifest.json fingerprint=3ac02f… files=9
```

### 附录 B · eslint（门禁 ②）

```
npx eslint --cache <21 个改动源码文件>   # 只列源码，不列 __tests__ / scripts / tests（ignorePatterns 判死坑）
[cpu-lock] 结束 exit=0（无输出 = 干净）
```

21 个文件 = `packages/task-engine/src/types.ts` + `src/app/services/**`（persistence 2、goal-service、
goal-cli、copilot-events-archive-node）+ `src/core/**`（event-packet、types）+ `src/stratix-gateway/**`
（index、mcp 6、api/routes/copilot-events、mcp/tools/goal、boot、task-execution）。

### 附录 C · 定向 jest + architecture（门禁 ③）

```
npx jest src/core/goal src/core/needs-you/__tests__/event-packet.test.ts \
        src/app/__tests__/goal-service.test.ts src/app/__tests__/goal-cli.test.ts \
        src/app/__tests__/persistence/task-goal-column.test.ts \
        src/stratix-gateway/mcp/__tests__/goal.test.ts \
        src/stratix-gateway/api/routes/__tests__/copilot-events.test.ts --runInBand
Test Suites: 8 passed … Tests: 121 passed …   exit=0

npx jest src/architecture --runInBand
Test Suites: 5 passed … Tests: 31 passed …   exit=0
```

（MCP 波及套件 registry / pull-result / review-submit / transport / character-edit 在全量里绿。）

### 附录 D · 全量 jest（门禁 ④）

```
npx jest --maxWorkers=4
Test Suites: 1 skipped, 599 passed, 599 of 600 total
Tests:       19 skipped, 10255 passed, 10274 total
Time:        43.09 s        exit=0
```

收尾过程（如实记）：第一轮全量 17 套件 43 用例失败 —— ① 15 个 persistence 套件硬编码 `toBe(19)`
（逐处核验均为版本断言后批量 19→20）；② `pull-result.test.ts` 两处清单 / 错误码段序断言；③
`SessionRuntime` duration 计时偶发（重跑判定绿）。第二轮剩一处：`exp-event-dao.test.ts` 报失败但失败栈指向
`dispatch-pump-wiring.test.ts` —— 孤儿续体误归属（记忆坑原样命中），定位为 §2 的 wave-a 合并缝隙并修复；
第三轮全量如上 exit=0。

### 附录 E · git diff --check（门禁 ⑤）

```
git diff --check origin/master..HEAD
（无输出 = 无空白错误、无冲突标记）     exit=0
```

（暂存后预检 `git diff --check --cached origin/master` exit=0 → 提交后提交区间复跑 exit=0 →
报告回填 amend 后再次复跑 exit=0，以本提交的最终形态为准。）

## 5. 三句话结论

E15 全部合同项落地：任务可带 goal 爬山（schema v20 纯加列）、五条门禁 + 评审打分（60 基座 / +40 / 负分下限 0）、
纯状态机按严格更优采纳（accept / reject-keep / converged / stalled / aborted），CLI 三命令 + MCP 三工具
（propose 只提案）+ 泵钩子（可选注入，不给 = 行为逐字不变）+ D11 四状态事件全接线。
门禁五条经 cpu-lock 串行全绿（typecheck / eslint / 定向+架构 / 全量 10255 用例 / diff --check）；
写范围外只有一件偏差（dispatch-pump-wiring 测试的 wave-a 合并缝隙修复，实现零改动），已 §2 如实记录。
铁律逐条守住：goal.phase 不新增任务相位、propose 不采纳、无测试删除或 skip、既有工具语义未动、
wake-adapter / dispatch-pump / session-reuse / core/ledger 实现零接触。
