# worker 误杀治理：输出预算按池下限 + idle keepalive 免疫补口径

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797595459003_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797595459003_1
```

## 0. 结论（TL;DR）

两条修法，分别堵住两类误杀/漏杀：

1. **输出预算按池下限（受理面，MCP）**：`claude-code` 池显式传入的小预算（< 2000）在受理时抬升到 2000，留痕（stderr warn）且回执 `max_output_events` 为生效值；缺省 `0 → 10000` 与「缺省不限」两条既有默认**不动**；其余池（dsh/minimax/openclaw/kimi/codex）不设下限。
2. **idle keepalive 免疫补口径（执行面，runtime）**：CC 在上游 API 僵持期间持续吐 `system/api_retry` 重试通知行，此前每一行都刷新 idle 计时 ⇒ idle 窗无限重启、静默账永不清算、豁免封顶永不裁决 ⇒ 看门狗「有牙咬不到」，只能靠墙钟硬超时兜底（R3 实证）。改为：retry-notice（keepalive）行**不再刷新 idle 计时**（也不算首 token），真实产出行照旧刷新；判死只被推迟到既有豁免封顶（静默预算 4×窗 / 连豁 2 次 / 顺延 2×窗，取先到），从不取消。

## 1. 现状（file:line）

### 1.1 默认值与上限

- `packages/contracts/src/core/types.ts:176` `DEFAULT_TASK_TIMEOUT_MS = 600_000`；`:179` `DEFAULT_TASK_IDLE_TIMEOUT_MS = 180_000`；`:182` `DEFAULT_TASK_MAX_OUTPUT_EVENTS = 10_000`（`src/core/types.ts` 经 `export * from '@stratix/contracts'` 转出）。
- MCP 受理面 `src/stratix-gateway/mcp/tools/task.ts:279` `MAX_TASK_TIMEOUT_MS = 3_600_000`；`:281` `MAX_TASK_OUTPUT_EVENTS = 1_000_000`。
- 归一口径 `task.ts:1843-1854`：`undefined → 不启用/不限`；`0 → DEFAULT`；`> 0 → 原样`。

### 1.2 受理 → 落库 → 执行的透传链

- `task.ts:2255-2263`：`resolveCharacterInstanceOrNull → guardCharacter → agentKind`；按池均衡挪单位后 `agentKind` 随之更新（`:2281-2283`）。
- `task.ts:2577-2590`：`host.dispatchCommand({ type: 'task.assign', idleTimeoutMs, maxOutputEvents, ... })`（fire-and-forget，回读差分取 created）。
- core 落库：`src/core/task/manager.ts:185-186/345-346`（入参）与 `:450-451/550-551`（`createQueuedTask` 原样带过）。
- 受理回执：`task.ts:331-384` `assignmentReceipt` —— `max_output_events: task.maxOutputEvents ?? null`（读落库值，即生效值）。
- 执行面：`src/app/services/task-service.ts:3545-3561` `executionOptionsFor`（`task.maxOutputEvents ?? deps.maxOutputEvents`），三个 spawn 点（首发 `:7545-7555` / steer `:7272-7276` / pull 回合 `:5492-5496`）与车道画像补值（任务值优先）。
- `pull.ts` 无 `max_output_events` 受理，无需同步。

### 1.3 runtime 强制点（`src/app/services/cli-transport/runtime.ts`）

- `:2244-2255` `admitOutputEvent`：未设/≤0 不限；`count >= max → terminate('output_budget_exceeded')`。
- `:2377-2403` jsonl 主循环：**任何非空 stdout 行先 `noteOutputActivity(true)`**（`:2381`），再 `isRetryNotice` 诊断（`:2387`）与 `safeParse → pumpEvents`。
- `:2228-2240` `noteOutputActivity`：刷新 `lastOutputAt`（静默清账）、置 `sawFirstOutput`（首 token）、豁免连续计数与顺延起点归零、整窗重启。
- `:1846-2192` `onIdleDeadline` 裁决链：冷启动宽限 → git 提交活性 → 三级探活 → 豁免封顶（缺省体制：静默预算 `4×窗`（`:739` `IDLE_EXEMPTION_SILENCE_FACTOR = 4`）＋ 连豁 `2` 次（`:755`）＋ 顺延 `2×窗`（`:765`），取先到；车道体制：唯一封顶 = 车道豁免预算）。
- 关键组合：**豁免封顶全部以「裁决发生」为前提** —— 只要 idle 窗被持续刷新，`onIdleDeadline` 一拍都不触发，封顶全部失效。

### 1.4 CC adapter 的 api_retry 语义（`src/app/services/cli-transport/adapters/claude.ts`）

- `:405-416` `isClaudeRetryNotice`：`type === 'system' && subtype === 'api_retry'`（快路径 `line.includes('"api_retry"')`）。
- `:177-184` `isApiRetryPending`：`attempt < max_retries` 的**重试中**通知 ⇒ `parseSystem`（`:521-530`）返回 `[]` —— 不上送、不计预算（上送面此前已免疫）。
- 即：**api_retry 行「刷新 idle 计时但不计产出」是现状**；缺口在「刷新计时」这半边。

## 2. 事故证据链（core 落库实证，`stratix.db.sqlite` · `character_tasks`）

### 2.1 预算误杀：`task_1797584415990_20`（拾薪 / claude-code）

- `max_output_events = 400`、`idle_timeout_ms = 300000`、实跑 `1,585,803ms`（约 26.4 分钟）后 `failed`。
- 失败文案（`output` 字段）：`输出预算耗尽：输出事件数超过预算 400，已终止进程`。
- 实测速率 ≈ 400 条 / 26.4 分钟 ≈ 15.1 条/分钟 ⇒ 60 分钟合法单最多 ≈ 910 条 ⇒ **400 的预算必然截杀合法长任务**；交付 36 文件（该工作区 `workspace.diff` 194KB，交付已另单收编）。
- 全库分布：`max_output_events` 显式值 40/60/200/400/500 合计 26 条，10_000 默认 128 条，**971 条不限** —— 误杀面集中在「显式小预算」这一撮。

### 2.2 idle 失效（keepalive 续命）：`task_1797581072386_12`（观澜 / claude-code，R3）

- `idle_timeout_ms = 300000`、`timeout_ms = 2400000`、不限预算。
- 实跑 `2,401,498ms`（≈ 40 分钟，恰为墙钟 2400s 到点）后 `failed`；失败文案：`执行超时：调用超时，已终止进程`。
- **idle 看门狗全程未裁决**（300s 窗口在 40 分钟里本应裁决 ~480 拍）⇒ API 僵持期间 CC 持续吐 `api_retry` 行刷新计时，与 §1.3/§1.4 的机制完全吻合；墙钟是唯一兜底。

### 2.3 真静默判死对照（说明看门狗本体没坏）：`task_1797583678528_17`（验潮 / openclaw）

- 「weak-model 周报指标统计脚本」单：`idle_timeout_ms = 300000`、不限预算，实跑 `905,887ms` 后 `failed`，文案 `空闲超时：连续 300000ms 无输出，已终止本地 CLI 进程`。
- 对照结论：非 CC 池、真静默的判死链路工作正常；问题被精确隔离在「CC + 重试通知行」这个组合。

## 3. 修法设计

### 3.1 受理面：按池输出预算下限（新文件 `src/stratix-gateway/mcp/tools/output-budget.ts`）

- 纯函数 + 常量表，无 IO：

  ```ts
  export const OUTPUT_EVENT_BUDGET_FLOORS: Readonly<Record<string, number>> = {
    'claude-code': 2000,   // 实证：400 条 ≈ 26.4 分钟即截杀合法长任务（§2.1）；60min 合法单 ≈ 910 条
  };
  export function resolveOutputEventBudget(
    requested: number | undefined,
    agentKind: string | null,
  ): { requested: number | undefined; effective: number | undefined; liftedFrom: number | null };
  ```

- 口径：
  - `requested === undefined`（缺省不限）⇒ 原样放行（971 条不限的现状不动）；
  - `requested >= floor` 或该池无下限 ⇒ 原样放行；
  - `0 < requested < floor` 且池为 `claude-code` ⇒ 抬升为 `floor`，`liftedFrom` 记原值；
  - 未登记池 / `agentKind` 为 null ⇒ 一律不抬（fail-open，不误伤未知池）。
- 接线点（`task.ts`）：**按池均衡块之后（agentKind 已定稿）、`dispatchCommand` 之前** —— 挪池后的单位决定下限。抬升发生时 `console.warn` 一行留痕（谁、从多少抬到多少、为什么）；`dispatchCommand` 传生效值 ⇒ 落库 ⇒ 受理回执 `max_output_events` 自然显示生效值。
- schema 文案（`task.ts:1650` 与 `:1733`）同步：写明 claude-code 池 2000 下限与「回执为生效值」。
- 为什么下限取 2000：60 分钟合法单 ≈ 910 条（§2.1 实测速率），2000 ≈ 2.2 倍余量；与参照分支 `stratix/task_1797586366805_34` 的结论量级一致（其 floor=2000，考据相同），但本单按任务要求以「按池默认」落点自行实现，不引入其 driver 下限表全表。

### 3.2 执行面：retry-notice（keepalive）不刷新 idle 计时（`runtime.ts` jsonl 主循环）

- 改动一行语义：主循环里 `noteOutputActivity(true)` 之前先问 `isRetryNotice(adapter, line, logger)`（复用既有纯函数，CC 适配器已提供；其他适配器未提供 ⇒ 恒 false ⇒ 行为逐字不变）：
  - retry-notice 行：**不刷新 idle 计时、不清静默账、不算首 token**；诊断转写路径（`diagnoseRetry`）与 `parseLine`（pending ⇒ `[]` 不计预算）**零变化**；
  - 其余非空行：照旧 `noteOutputActivity(true)`（真实产出刷新计时的既有口径不动）。
- 判死兜底：retry 风暴期间 idle 窗到点后走既有裁决链（探活 + 豁免封顶）——CC 重试期无生产性子进程，三级探活按证据裁决；即便探活判活顺延，缺省体制的连豁 2 次 / 顺延 2×窗封顶也在数个窗口内强收。**判死只推迟，从不取消**（门禁口径与既有各豁免段一致）。
- 非 jsonl 模式（`:2411`）不动：text/json 模式的适配器均未提供 `isRetryNotice`，语义上不存在这类心跳行。

### 3.3 派单脚本：帮助文案同步（`scripts/stratix-dispatch.py`）

- `--max-output-events` 的 docstring 补一行：claude-code 池显式低于 2000 的值会被 MCP 按池下限抬升为 2000（受理回执为生效值）。脚本不自行展开，权威门禁留在 MCP（既有分工不变）。

### 3.4 不改什么（红线）

- 「缺省不限」与「0 → 10000」两条默认不动（§2.1 全库分布显示误杀面只在显式小预算）；
- runtime 的探活分级、双条件判死、冷启动宽限、git 活性、车道体制、全部豁免常量不动；
- 非 CC 适配器与非 jsonl 模式行为逐字不变；
- 上送面（pending api_retry 不上送不计预算）不变；
- 禁碰清单（`stratix-gateway/service/**`、`world/**`、`package.json` 等）不碰。

## 4. 测试计划

- `src/app/services/cli-transport/__tests__/retry-heartbeat-idle.test.ts`（新）：
  ① api_retry 风暴 + 无生产性子进程 + 探活判不了 ⇒ idle 判死**发生**（旧代码永不裁决）；
  ② retry 与真实产出交错 ⇒ 真实产出照旧刷新计时，正常收尾不误杀；
  ③ pending api_retry 行不计入输出预算（钉住上送面 `[]` 语义不变）。
- `src/stratix-gateway/mcp/tools/__tests__/task-output-budget-floor.test.ts`（新，真实 core runtime 夹具，同 task-timeout-default-warning.test.ts 纪律）：
  claude-code 显式 400 ⇒ 回执 2000 + warn 留痕；显式 5000 ⇒ 原样；缺省 ⇒ null；`0` ⇒ 10000；kimi 400 ⇒ 400 不动。
- 既有相关套件回归：cli-transport idle 系列、`src/app/__tests__/cli-transport.test.ts` 预算用例、mcp task 相关。

## 5. 验证记录

环境：worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797595459003_1/worktree`，分支 `stratix/task_1797595459003_1`，Node 23.11.1（mise 钉法）。

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npm run typecheck:app` | 0 | 通过（含新增两份测试） |
| `npx jest src/app/services/cli-transport/__tests__/retry-heartbeat-idle.test.ts --maxWorkers=1` | 0 | 1 suite / 4 tests 全过（风暴判死 / 封顶强收 / 交错不误杀 / 预算面） |
| `npx jest src/stratix-gateway/mcp/tools/__tests__/task-output-budget-floor.test.ts --maxWorkers=1` | 0 | 1 suite / 14 tests 全过（纯函数 8 + 真实 core 夹具 6） |
| `npx jest src/app/__tests__/cli-transport.test.ts --maxWorkers=1` | 0 | 1 suite / 30 tests 全过 |
| `npx jest src/app/services/cli-transport/__tests__/{transient-overload-recognition,cc-channel-idle-evidence,wall-clock-three-channel-guard}.test.ts --maxWorkers=1` | 0 | 3 suites / 21 tests 全过（重试守卫 R1/R2 语义不变） |
| `npx jest src/app/services/cli-transport/__tests__/{idle-child-activity,idle-silence-budget,idle-liveness-probe,idle-cold-start-grace,idle-lane-budget,idle-workspace-git-activity,session-silence,idle-activity-grading}.test.ts --maxWorkers=1` | 0 | 8 suites / 62 tests 全过（idle 裁决链全族不变） |
| `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/tools/__tests__/task-timeout-default-warning.test.ts --maxWorkers=1` | 0 | 2 suites / 107 tests 全过 |
| `npx jest src/stratix-gateway/mcp/__tests__/task-contract-consistency.test.ts --maxWorkers=1` | 0 | 1 suite / 57 tests 全过 |
| `python3 scripts/tests/test_stratix_dispatch.py` | 0 | 44 tests OK（脚本 docstring 变更零行为影响） |

实现要点（与 §3 设计的对应）：
- `task.ts` 接线点在按池均衡块之后（拿到 `agentKind` 才能判池），预算展开成
  `const maxOutputEvents`（既有归一链不动）+ `let maxOutputEventsEffective`（抬升回写），
  派单命令带 `maxOutputEventsEffective`；落库与回执都是生效值。
- 新增测试钉住：探活判死时**第一拍就杀**（双条件 silent AND dead；R3 形态）、
  探活判活时**连豁 2 次封顶强收**（`[{exempt},{exempt},{kill}]`，判死只推迟不取消）、
  静默账按心跳行不刷新（kill 拍 `silenceMs ≥ 一整窗`）、
  retry 行零上送零计数（预算 2 下 5 条 retry 不动账、3 条真实产出才超）、
  下限抬升三方一致（落库 / 回执 / warn 一行）。

## 6. 探针记录

**背景约束**：本任务（试锋 / dsh）在办期间，试锋名下排队必被 `character_busy` 压住——
第一次探针（`task_1797597449433_8`，派给试锋自己）排队 600s 没轮上，已 `stratix_task_cancel`
取消。改派空闲角色。另：claude-code 池当时整体熔断（quota_exhausted，冷却约 7052s，
派观澜被 `rate_limit_breaker_open` 拒）——改用 kimi 池（keepalive 修复在共享 runtime，
`task_1797581072386_12` 的机制结论同样覆盖）。

| 项 | 值 |
| --- | --- |
| 探针单 | `task_1797598111593_11`（wsp_sandbox / character_1796529290183_1 绘岚 / kimi 池 / driver external:xunji） |
| 命令 | `python3 scripts/stratix-dispatch.py assign --instance wsp_sandbox --character character_1796529290183_1 --title '误杀治理验证探针 task_1797595459003_1' --prompt-file <探针> --allowed-path reports/ops --verification-command 'node -e "console.log('"'"'probe-verify-ok'"'"')"' --timeout-ms 500000 --idle-timeout-ms 60000 --allow-empty-delivery --wait --wait-timeout 420` |
| 结果 | `completed`，端到端 27.6s（`startedAt` 1797598111595 → `endedAt` 1797598139747），无误杀 |
| 交付 | `reports/ops/probe-heartbeat-task_1797595459003_1.md`，G2 passed（verify exit 0，输出 `probe-verify-ok`） |
| 清理 | `stratix_task_discard_delivery {taskId, driver: external:xunji, reason: …}` ⇒ `status: discarded / verdict: unmerged`，台账 `delivery-discards.json` + `delivery-discards-audit.jsonl` 留痕 |

废弃探针留痕：`task_1797597449433_8`（试锋排队死锁，已 cancel）。

## 7. R4 越界事故与收编记录

### 7.1 事故（R4 · `task_1797595459003_1`）

- 现象：R4（试锋 / dsh）`failed = write_scope_violation`。SPEC 横跨三层（gateway 受理面 +
  app cli-transport 执行面 + `scripts/stratix-dispatch.py` 文案），但合同 `allowed_paths`
  只给了 gateway 侧 ⇒ worker 按 SPEC 干活被交付门禁判越界，任务失败。
- 连坐链：`task_1797595459003_1`（failed）⇒ 编组 `mission_1797588610610_1`（cancelled）。
- 定性：**worker 无过错，产出有效** —— 改动全部逐字对齐 SPEC，越界根因是合同缺列。
- 收编：派单侧将全部产出收编进本分支（tip `39e6325c`，两个 WIP commit，基线 `98e53a21`）：
  - `e5d23600`（合同域内 5 文件 565 行）：`output-budget.ts`（+71）、`task.ts`（+29/-3）、
    `task-output-budget-floor.test.ts`（+220）、本报告（+165）、weak-model 报告（+83）。
  - `39e6325c`（原越界 3 文件 233 行）：`scripts/stratix-dispatch.py`（+4）、
    `src/app/services/cli-transport/runtime.ts`（+16/-3）、
    `retry-heartbeat-idle.test.ts`（+233，检出后实测 215 行）。

### 7.2 越界域 file:line（收编后实际行号，本分支工作区）

| 越界文件 | 位置 | 内容 |
| --- | --- | --- |
| `scripts/stratix-dispatch.py:35-38` | `--max-output-events` 帮助文案 | 按池下限说明（claude-code < 2000 由 MCP 受理抬升；脚本不自行展开，权威门禁留在 MCP，回执为准） |
| `src/app/services/cli-transport/runtime.ts:2392-2395` | jsonl 主循环 | `const retryNotice = isRetryNotice(adapter, line, logger); if (!retryNotice) noteOutputActivity(true);` —— retry-notice 行不刷新 idle 计时（不刷 `lastOutputAt` / 不清豁免记账 / 不算首 token） |
| `src/app/services/cli-transport/__tests__/retry-heartbeat-idle.test.ts` | 全文件 4 用例 | 风暴判死 / 封顶强收 / 交错不误杀 / 预算面零计数 |

### 7.3 治理结论

R5 合同 `allowed_paths` 已补列 `scripts/stratix-dispatch.py` 与 `src/app/services/cli-transport/**`
—— 这是 R4 失败根因（合同缺列）的修复；其余边界不变。**教训**：SPEC 域与合同域必须同源校验
（contract-consistency 预检已覆盖验收命令引用路径，SPEC 叙述性提及的文件域仍靠派单侧人工对齐）。

## 8. R5 收口验证记录（本单 `task_1797598600955_15`）

### 8.1 逐文件审读结论（8 个收编文件，可用则续用 · 判断依据）

1. `src/app/services/cli-transport/runtime.ts`（retry-notice 分支 × 既有豁免封顶交互）：**自洽，续用**。
   - `isRetryNotice` 每行至多问一次，`retryNotice` 判真 ⇒ 不调 `noteOutputActivity`（不刷新
     `lastOutputAt` / 不清豁免记账 / 不算首 token）；判假 ⇒ 走原路径（与改动前逐字相同）。
     识别失败当 false（纯函数），未申报的适配器恒 false ⇒ 零变化钉子。
   - `deathOutput` 与诊断分支复用同一结论 ⇒ 行为与旧代码的「`isRetryNotice(...) && 诊断`」逐字等价，
     无二次识别的行为漂移。
   - 与豁免封顶的交互：判死只被既有豁免体制**推迟**（静默预算 4×窗 / 连豁 2 次 / 顺延 2×窗，
     取先到），从不取消 —— 测试 ①b 以 `[{exempt},{exempt},{kill}]` 三拍强收钉死。
2. `src/stratix-gateway/mcp/tools/output-budget.ts` + `task.ts`（按池下限 × MCP 权威门禁一致性）：**自洽，续用**。
   - 只抬显式小预算：`undefined → 不限` 与 `0 → 10000` 两条既有默认在 `task.ts:1853-1856`
     归一链展开后才进 `resolveOutputEventBudget`（`:2314`），逐字不动。
   - 接线点 `task.ts:2314-2323` 在按池均衡块**之后**（agentKind 已是落点单位定稿值，挪池按新池算）、
     `dispatchCommand` **之前**；派单命令带生效值（`task.ts:2602`，全文件唯一派单传值点）⇒
     落库与受理回执 `max_output_events` 自然是生效值；`MAX_TASK_OUTPUT_EVENTS`（1000000）上限校验
     在本表之前，不放宽。
   - 未登记池 / agentKind 判不出 ⇒ fail-open 原样放行（本单探针在 kimi 池实机复核了这一方向）。
3. `scripts/stratix-dispatch.py:35-38`：**自洽，续用**。文案与 MCP 帮助口径一致，脚本不自行展开
   （与既有「0 不展开、权威门禁留在 MCP」的分工一致）。
4. 两份测试（`retry-heartbeat-idle.test.ts` 4 用例 / `task-output-budget-floor.test.ts` 14 用例）：
   **自洽，续用**。夹具纪律与既有同域测试一致（假工厂短窗压分钟级口径 / 真实 core 不打桩），
   断言逐条对齐实现口径（①b 三拍强收、静默账不按心跳刷新、pending retry 零上送零计数、
   抬升三方一致 + fail-open 两向）。

### 8.2 验证矩阵（全部真实跑，Node 23.11.1 mise 钉法）

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npx jest src/app/services/cli-transport/__tests__/retry-heartbeat-idle.test.ts src/app/services/cli-transport/__tests__/idle-silence-budget.test.ts --maxWorkers=1` | 0 | 2 suites / 6 tests 全过 |
| `npx jest src/stratix-gateway/mcp/tools/__tests__/task-output-budget-floor.test.ts --maxWorkers=1` | 0 | 1 suite / 14 tests 全过 |
| `npx jest src/app/services/cli-transport/__tests__/ --maxWorkers=1`（runtime 既有相邻测试全目录） | 0 | 26 suites / 226 tests 全过 |
| `npm run typecheck:app` | 0 | 通过（exit 0） |

### 8.3 真实探针（SPEC ④ 原样：outputs 较多的 echo 型自验任务）

| 项 | 值 |
| --- | --- |
| 探针单 | `task_1797598955868_17`（wsp_sandbox / character_1796529290183_1 绘岚 / kimi 池 / driver external:xunji；不带 --mission-id） |
| 派单前提 | claude-code 池当日整体熔断（quota_exhausted，冷却 ~6212s，`rate_limit_breaker_open` 拒派织云）⇒ 派 kimi 池：keepalive 修复在共享 runtime，机制结论同样覆盖；且 kimi 未登记下限 ⇒ 显式 400 原样生效，实机同时验证 fail-open 方向 |
| 命令 | `python3 scripts/stratix-dispatch.py assign --instance wsp_sandbox --character character_1796529290183_1 --title '误杀治理验证探针 task_1797598600955_15' --prompt-file .probe-prompt-task_1797598600955_15.md --allowed-path reports/ops --verification-command 'node -e "console.log('"'"'probe-verify-ok'"'"')"' --timeout-ms 500000 --idle-timeout-ms 60000 --max-output-events 400 --allow-empty-delivery --wait --wait-timeout 420` |
| 结果 | `completed`，端到端 75.4s（core 落库 `character_tasks`：`status=completed` / `failure_code=None` / `max_output_events=400` / `idle_timeout_ms=60000` / `timeout_ms=500000` / `started_at=1797598955871` → `ended_at=1797599031303`）；G2 passed（verify exit 0，stdout `probe-verify-ok`，29ms）；write_scope passed（violations=[]）；**零 `output_budget_exceeded`、零 `idle_timeout` 误杀** |
| 交付 | `reports/ops/probe-heartbeat-task_1797598600955_15.md`（探针工作区自验报告，未合并） |
| 清理 | `stratix_task_discard_delivery {task_id: task_1797598955868_17, driver: external:xunji, reason: 误杀治理验证探针…}` ⇒ `status: discarded / verdict: unmerged`（台账 `delivery-discards.json` + `delivery-discards-audit.jsonl` 留痕，at=1797599105322） |

### 8.4 开工环境与快照交付纪律

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797598600955_15/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797598600955_15
```

- 本通道（dsh）仅快照交付：worker 不直接执行 git commit（本 worktree 的 git 元数据在
  `/home/hotjp/Work/stratix/.git/worktrees/worktree444`，沙箱只读；实测 commit 被环境拒绝，
  与通道契约一致）—— 全部改动留在工作区，**Stratix 收尾自动生成含任务号的 WIP 快照 commit**。
- 继承的两个 WIP commit（`e5d23600` / `39e6325c`）原样未动，未 amend / 未 rebase /
  未 push / 未开 PR / 未 merge；禁碰清单（gateway index/service、world、构建链、
  check-build-green.mjs）零触碰。
