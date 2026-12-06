# 交付报告 · task_246 · CLI Token Plan 429 熔断与 half-open 恢复

- **执行者**：拾薪（Claude Code worker · 弱模型 MiniMax-M3.1-Flash 工程托底验证）
- **分支**：`autopilot/task-246-rate-limit-circuit-r3`
- **基线 commit**：`bfe27bc2be6397d047e39569119fed4401f3f2e9`（派单时的 `origin/master`，已核实一致）
- **R1 commit（被 cherry-pick）**：`002bbd64285f86a918b56909ff7e777c06e2469e`
- **R3 集成 commit**：`440b1d5c`（cherry-pick 结果）
- **worktree**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796515327559_4/worktree`
- **报告时间**：2026-12-06 08:04 CST（系统 `date` 读取，非编造）

---

## 0. 轮次历史与本轮状态自评

### 0.1 三轮的真实经过（据实，不美化）

| 轮次 | 提交 | 终态 | 事实 |
|---|---|---|---|
| **R1** | `002bbd64` | **failed / write_scope_violation** | 实现本身完成且当时自测全绿，但 `src/app/services/chat-service.ts` 的 1 行穷举标签**未获授权**就写了 ⇒ 判写范围违规。**不是代码失败**，是范围失败。 |
| **R2** | 无新提交 | **task_failed** | 另一轮 Gateway 重启导致任务中断。分支 `autopilot/task-246-rate-limit-circuit-r2` 相对 R1 的 commit **增量 diff 为空**（已用 `git diff --stat 002bbd64 <r2-branch>` 核实为空）⇒ **零 diff**，**不是代码失败**，是基础设施失败。 |
| **R3（本轮）** | `440b1d5c` | 待父会话终审 | 从最新 `origin/master`(`bfe27bc2`) 建分支 → cherry-pick R1 → 解决 `runtime.ts` 冲突（保住 master 的 task_241 修复）→ 跑完全部必过门禁 → 修正本报告。 |

### 0.2 本轮状态自评

| 项 | 事实 |
|---|---|
| 一次通过率 | **0/3** —— R1 写范围失败、R2 Gateway 重启零 diff，**R3 才是首轮跑完全部必过门禁的轮次**（本轮无返修轮次） |
| 返修轮数 | **2**（R1 → R2 → R3；R2 的失败不是代码引起） |
| 越界次数 | **1**（R1 写 `chat-service.ts` 1 行时未获授权）。**R3 该行已获正式授权**，见 §5.1 |
| 人工介入 | **0** |
| 禁止动作 | 未 push、未开 PR、未 merge/rebase/amend、未写 `.long-run-agent/`、未动主检出与依赖/lockfile |

> ⚠️ **本报告不预写「通过」**：上表所有数字都对应真实发生过的轮次；
> R3 自身的门禁结果见 §3，全部为**本 worktree 实跑输出**。

---

## 1. 根因（事故链）

2026-12-06 04:49 与 04:55 两个 Claude Code 任务分别出现 **10 次** Token Plan 429 后才失败，共 20 次。
逐层拆开看，是四个缺口串起来的结果：

1. **识别层缺口** —— `claude.ts` 的 `parseSystem` 只取 `session_id`，`api_error` 信封里的
   `error.status=429` 被整个丢掉；`parseResult` 只看 `is_error`，`api_error_status=429` 落到
   `cli_error`；终局 assistant 的 `error=rate_limit` 也没人认。
   ⇒ **限流被当成普通 CLI 失败**，上层拿不到可分类的信号。
2. **进程层缺口** —— `runtime.ts` 收到 error 事件只 `yield` 出去，**不杀进程**：
   CLI 内部的重试循环（10 次）跑完才退出，进程与配额被一起空转。
3. **编排层缺口** —— `task-service.ts` 只在**最后**把任务置 failed；
   同 kind 的下一个任务**没有共享冷却状态**，于是换个任务再撞一轮（20 次 = 2 × 10）。
4. **契约层缺口** —— 公共 `TransportErrorCode` 没有「限流」这个码，
   error 事件也带不了上游的建议等待时间 ⇒ 上层没法做「按 kind 的共享闸」。

**本次交付把四层缺口一次补齐**：可分类的 `rate_limited` 码 → 立刻杀树 → 按 kind 共享的
熔断闸（冷却期快速失败，不创建 CLI 进程）→ half-open 单路试通 + 有界指数退避。

---

## 2. 实现（逐条对 SPEC）

### 2.1 `TransportErrorCode` 增 `rate_limited`，error 事件带可选 `retryAfterMs`

`src/app/services/cli-transport/transport.ts`
- `TransportErrorCode` 增 `| 'rate_limited'`（附 why：限流是「通道暂不可用」，不是「CLI 坏了」）。
- error 事件增可选 `retryAfterMs?: number`（只在 `rate_limited` 时有值）。

### 2.2 claude adapter 统一分类三种真机 429 形状

`src/app/services/cli-transport/adapters/claude.ts`
- 新增 `detectRateLimit(event)`：**结构化优先，文本兜底**。
  - 结构化判据：`error.status === 429` / `api_error_status === 429` /
    `error`（或 `message.error`）的 type/code/subtype 是 `rate_limit`|`rate_limit_error`。
  - 文本兜底：三条正则，**都要求 429 与限流语义同时在场**
    （`rate_limit_error` 错误码除外）—— 单独的 `429` 数字不构成限流信号。
- 三种真机形状各自落点：
  - `system/api_error` → `parseSystem` 产 `error{rate_limited}`（session 照旧上送：会话确实建立过）；
  - 终局 `assistant`（`error=rate_limit` + `API Error: Request rejected (429)`）→ `parseAssistant` 产 `error{rate_limited}`；
  - `result` 带 `api_error_status=429` → `parseResult` **先判限流**再判 `cli_error`。
- **误判防护（两条，都是真实风险）**：
  - `429 suites`（测试计数）不匹配任何一条正则 → 照旧产 message；
  - agent 在正文里**汇报**「刚才撞了 429 Too Many Requests」**不算限流**
    （assistant 的文本兜底只认终局文案 `API Error: ... (429)` 这一种形状；
    成功的 result 只因正文提到 429 也不翻脸）—— 否则正常任务会被打成失败并白白熔断通道。
- `retryAfterMs` 提取：`retryAfterMs`/`retry_after_ms` 认毫秒，`retryAfter`/`retry_after` 认秒
  （HTTP Retry-After 口径），换算后带上。

### 2.3 runtime 收到结构化 429 立刻 killTree，终态只有一个失败语义

`src/app/services/cli-transport/runtime.ts`（**R3 已按最新 master 重新合并，详见 §2.6**）
- 抽出 `killTree()`（**含 master 上 task_241 的「TERM 之后有界 KILL 兜底」**），
  事件上送抽成共用的 `pumpEvents()`。
- `pumpEvents` 见到 `error{code:'rate_limited'}` → 置 `rateLimited` → **立刻 killTree** →
  上送这条事件 → 本批到此为止（后续事件不再上送）。
- 收尾处 `if (rateLimited) return;` 落在 `terminateReason` 与 `exitCode !== 0` **之前**：
  - 不补 done（不重复补终态）；
  - 不补第二条 error（只有一个失败语义）；
  - killTree 造成的非 0 退出（143）**不改写分类**（不被 `nonzero_exit` 覆盖）。

### 2.4 task-service：唯一 `transportFor` 处包共享熔断闸

`src/app/services/task-service.ts`
- 新增 `createRateLimitBreaker(options)`（同文件内导出，可单测）：
  - **closed**：正常放行，行为不变（`settle` 在非 half-open 状态下是 no-op）。
  - **首次 429**：`open` + 记有界冷却（默认 60s，上限 30min）。
  - **冷却期内**：新任务在 `admit` 阶段就被拒 —— **在调用真实 `transport.spawn` 之前**快速失败，
    **不创建 CLI 进程**（产出 `error{rate_limited}`，走既有 failed 收尾路径）。
  - **冷却到期 → half_open**：只放**一路**真实任务试通；同 kind 的并发另一路快速失败。
  - **half_open done → closed**：通道恢复并**清零退避**（下次 429 从第一档重新算）。
  - **再次 429**：有界指数退避（base × mult^(n-1)，封顶 maxCooldownMs）；
    上游给了 `retryAfterMs` 就**采纳**它（不许短于本地退避、不许超过上限）。
  - **换代保护**：`generation` 每次开闸 +1 —— 更早那批任务的迟到终态（尤其**旧任务的成功**）
    不许覆盖更新的 429 状态。
  - **half-open 试通失败（但不是 429）**：退回 `open` 重新冷却 —— 名额不会永久卡死。
- `transportFor(kind)` 是**唯一**取 transport 的地方，缓存的 transport 一创建就包上闸
  ⇒ 首发 `runTask` 与审批续段 `runContinuation` 两条派发路径都受同一道闸管；
  闸状态随「按 kind 缓存的 transport」一起活着 ⇒ 同 kind 的下一个任务共享冷却状态。
- 新增注入项 `TaskServiceDeps.rateLimitBreaker?: RateLimitBreakerOptions`
  （含 `now` —— **可注入时钟，单测不真睡**）。

### 2.5 纪律保持

- 不自动重跑 failed 任务（失败即终态，手动重派是 UI 动作）—— 快速失败同样**不重试**。
- 终态不改写（`manager.failTask` 走的仍是既有唯一相位路径）。
- **不引入依赖**、**不新增持久化**、**不改 UI**。

### 2.6 R3 集成：cherry-pick 到最新 master 并保住 task_241 的修复

**冲突**：`git cherry-pick 002bbd64` 只在 `src/app/services/cli-transport/runtime.ts` 报一处
「双方修改」冲突（其余 6 个文件自动合并）。原因是 R1 基于 `4f8a03d8`，而最新 master 上
**task_241 的 process-cleanup 修复也改过同一个文件**。

冲突的具体形状：两边都要改「杀进程树」这一块 ——
- master（task_241）：`terminate()` 里内联 `SIGTERM` + **有界 `SIGKILL` 兜底**
  （`KILL_ESCALATION_DELAY_MS = 2000`，收尾 `finally` 里 `clearTimeout(killTimer)`）；
- R1（task_246）：把 `killTree()` 抽成独立函数，因为「结构化限流」那条路径要**立刻杀树**，
  而它**不走 `terminate()`**。

**解法（两边都保住，未牺牲任何一方）**：保留 master 的 `killTimer` 声明与
「`SIGTERM` → 2s 后 `SIGKILL`」的兜底逻辑，把这一段整体收进 R1 抽出的 `killTree()` 函数里，
`terminate()` 改为调用 `killTree()`。

```
killTree()  ──► SIGTERM ──► (2s 后有界) SIGKILL     ← task_241 的兜底，原样保留
   ▲
   ├── terminate('aborted'|'timeout'|'idle_timeout'|'output_budget_exceeded')   ← master 的取消/超时路径
   └── pumpEvents 命中 error{rate_limited}                                     ← task_246 的限流路径（不走 terminate）
```

**附带收益**：限流路径因此**也拿到了 master 的 KILL 兜底** —— CLI 若忽略 `SIGTERM`，
2s 后会被 `SIGKILL` 收掉，`await handle.exit` 不会挂死；R1 原实现只发 `SIGTERM`，
在「CLI 忽略软信号」时会退化成等待。

**核实（逐条比对 master，命令见 §3）**：
- `git diff origin/master -- src/app/services/cli-transport/node-process.ts` → **无差异**
  （task_241 的「本任务独立进程组 / PID namespace」实现原样在位）；
- `git diff origin/master -- src/app/services/cli-transport/pid-namespace-command.ts` → **无差异**；
- `git diff origin/master -- src/app/services/cli-transport/runtime.ts` → 仅含
  task_246 的限流语义 + 上述 `killTree` 抽取；master 的 `KILL_ESCALATION_DELAY_MS`、
  `killTimer`、`finally` 里的 `clearTimeout(killTimer)` **全部在位**；
- task_241 的其余修复文件本单**未触碰**。

**未重构**：除上述冲突解法外，实现逻辑与 R1 一字未改（SPEC「不重构实现」）。

---

## 3. 测试（真实输出）

新增文件：`src/app/__tests__/cli-transport-rate-limit.test.ts`（23 个用例）

| 块 | 覆盖的 SPEC 断言点 |
|---|---|
| adapter 分类（10 例） | 三种真机形状各自命中；`429 suites` 不误判；agent 汇报 429 不误判；成功 result 提到 429 不翻脸；`retry_after` 秒 → 毫秒；普通 result 错误仍是 `cli_error`；system/init 仍只上送 session |
| runtime（2 例） | **首个结构化 429 即 killTree**；429 之后只有 1 条事件、无 done、无 `nonzero_exit` |
| 熔断器状态机（9 例） | 首次 429 开闸并记有界冷却；冷却期准入被拒；**half-open 只放一路**；done 后关闭并清零退避；**再次 429 退避有界增长**（1 档 → 4 档 → 8 档封顶）；`retryAfterMs` 采纳且封顶；**换代保护**（旧任务成功不覆盖新 429）；不同 kind 独立 |
| task-service 接线（3 例） | **当前任务 failed**；**冷却期后续同 kind 任务不增加真实 spawn 次数**（`calls.length` 不变）；**可控时钟下只有单路 half-open**；**done 后恢复**；试通又 429 退避增长仍不建进程 |

时钟口径：熔断器 `now` 由单测注入（`now: () => at`），推进用 `at += N`，
**没有任何用例真等冷却时间**。

### 3.1 R3 实跑命令与结果（全部在本 worktree 执行，输出为真实结果）

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npx jest src/app/__tests__/cli-transport.test.ts src/app/__tests__/cli-transport-adapters.test.ts src/app/__tests__/task-service.test.ts src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/chat-service.test.ts src/app/__tests__/health-monitor.test.ts src/app/__tests__/agent-chat-service.test.ts src/app/__tests__/chat-transport-bridge.test.ts src/app/__tests__/task-process-cleanup.test.ts --runInBand` | **9 suites / 278 tests 全过**，耗时 12.868 s ✓ |
| 2 | `npx jest src/app/__tests__/cli-transport-rate-limit.test.ts --runInBand`（新增文件单跑） | **23 passed / 23 total**，耗时 2.36 s ✓ |
| 3 | `npm run typecheck` | **exit 0** ✓ |
| 4 | `npm run typecheck:app` | **exit 0** ✓ |
| 5 | `npm run typecheck:tests` | **exit 0** ✓ |
| 6 | `npx eslint --max-warnings 0`（5 个改动源码文件，见 §6） | **exit 0，0 error 0 warning** ✓ |
| 7 | `npx eslint --no-ignore --max-warnings 0 --parser-options '{"project":["tsconfig.test.json"]}' src/app/__tests__/cli-transport-rate-limit.test.ts` | **exit 0** ✓（见 §3.2 注） |
| 8 | `git diff --check origin/master HEAD` | **exit 0**（无空白问题）✓ |
| 9 | `git diff --check`（工作区） | **exit 0** ✓ |
| 10 | `git diff origin/master -- src/app/services/cli-transport/node-process.ts src/app/services/cli-transport/pid-namespace-command.ts` | **无输出** ⇒ task_241 的 PID namespace / 进程组实现**未被覆盖** ✓ |

**未跑**：全仓 `npm test`（全量 Jest）—— 按派单要求**由父会话复跑**，本轮不擅自扩大 CPU 消耗。

### 3.2 关于 ESLint 口径（如实记录一处过程事实）

首次把测试文件与源码文件一起传给 `eslint --max-warnings 0` 时，得到
`File ignored because of a matching ignore pattern` 的 warning 并使退出码为 1。
原因是仓库 `.eslintrc.cjs` 的 `ignorePatterns` 明确排除
`**/__tests__/**` 与 `**/*.test.ts`（且 `tsconfig.eslint.json` 继承 `tsconfig.json` 的 exclude）。
⇒ **仓库的「适用配置」不覆盖测试文件**；因此分两条跑：
源码文件走适用配置（#6，0 error 0 warning），
测试文件用 `--no-ignore` + `tsconfig.test.json` 显式补一遍（#7，exit 0）。

资源纪律：jest 恒 `--runInBand`；jest / 三向 typecheck / eslint **全程串行**，无并行 CPU 密集任务；
lint 只跑改动文件（未全量 lint 整个仓）。

---

## 4. 验收对照（SPEC §必须真实通过）

- ✅ **公共 `TransportErrorCode` 增加 `rate_limited`，error 事件可带可选 `retryAfterMs`**
  —— `transport.ts`；两处 `Record<TransportErrorCode, string>` 的穷举标签同步补齐（见 §5.1）。
- ✅ **Claude adapter 对三种真实 429 形状统一分类；`429 suites` 不误判**
  —— `adapters/claude.ts`；6 个分类用例 + 2 个误判防护用例。
- ✅ **runtime 收到结构化 `rate_limited` 后立刻 killTree；终局只有一个失败语义，不重复补 done/error，不被后续 nonzero_exit 覆盖分类**
  —— `runtime.ts`；2 个 runtime 用例（断言 `kills === ['SIGTERM']`、事件数恰为 1、无 done、无 `nonzero_exit`）。
- ✅ **复用已缓存的 per-kind transport，在唯一 `transportFor` 处包共享 circuit breaker**
  —— `task-service.ts`；闸包在 `transportFor` 里，缓存命中即复用同一闸状态。
- ✅ **closed 正常并发、行为不变** —— `settle` 在非 half_open 时是 no-op；既有用例零回归（278 tests 全过）。
- ✅ **首次 429 打开该 AgentKind 的通道并记录有界冷却** —— 熔断器用例「首次 429 开闸并记有界冷却」。
- ✅ **冷却内的新任务在调用真实 transport.spawn 之前快速失败，不创建 CLI 进程**
  —— task-service 用例断言 `calls.length` 不变（真实 spawn 次数不增）。
- ✅ **冷却后 half-open 只允许一个真实任务试通，同 kind 的并发另一路快速失败**
  —— task-service 用例（两个同 kind 角色并发）+ 熔断器用例。
- ✅ **half-open done 后 closed，清零退避** —— 熔断器用例 + task-service 用例（恢复后新任务正常拉起 CLI）。
- ✅ **再次 429 用有界指数退避；有 retryAfterMs 时采用并设上限** —— 熔断器两例。
- ✅ **可注入 clock 与合理默认参数，单测不得真睡** —— `RateLimitBreakerOptions.now`；默认 base 60s / 上限 30min / 倍数 8。
- ✅ **用 generation 防止旧任务成功覆盖更新的 429 状态** —— 熔断器「换代保护」用例。
- ✅ **保持「失败任务不自动重试、终态不改写」；不自动重跑 failed 任务、不引入依赖、不新增持久化、不改 UI** —— 见 §2.5。
- ✅ **集成最新 master 且保住 task_241 的进程终态回收 / KILL 兜底 / PID namespace 修复** —— 见 §2.6 与 §3.1 #10。
- ✅ **报告写 `reports/weak-model/task-246.md`** —— 本文件。

---

## 5. 范围说明与遗留说明（据实记录）

1. **`src/app/services/chat-service.ts` 的 1 行 `rate_limited: '触发上游限流'` 标签**：
   - **R1**：此行**未获授权**就写了 ⇒ R1 终态判 `write_scope_violation`。
   - **R3**：该 1 行**已获正式授权**，本轮合法写入。
   - **为何它是必然连带**：该文件与 `task-service.ts` 的 `ERROR_LABELS` 都是
     `Readonly<Record<TransportErrorCode, string>>`（**穷举**类型）—— 公共码表一加
     `rate_limited`，这两处不补标签就**编译不过**（typecheck 直接红）。
   - 除这 1 行标签外，chat-service 的逻辑**零改动**（diff 仅 `1 +`）。
2. **未新增源码文件**：熔断器实现放在 `task-service.ts` 内（而不是新开
   `cli-transport/rate-limit-breaker.ts`），以免越出 SPEC 给的「建议改动位置」清单；
   导出为 `createRateLimitBreaker`，单测可直接对它做纯状态机断言。
3. **health-monitor 未动**：`isUnhealthyTransportExit(code)` 是 `code !== 'aborted'`，
   故 `rate_limited` 会记一条 unhealthy 审计（`recordTransportFailure` 只累加计数与审计，
   **不**把 agent 判离线），这是既有通用口径，与本单语义相容，未扩范围改动。
4. **`retryAfterMs` 的秒/毫秒字段口径**由本单定义（`retryAfter`/`retry_after` = 秒），
   真机 Claude 的 429 信封里**当前不带**该字段 ⇒ 线上走的是本地退避（60s 起），
   有字段时才采纳上游建议。
5. **未做真机 429 复现**：真机撞 429 需要真实 Token Plan 配额耗尽，本轮无法安全制造；
   单测用**真机形状的 JSONL**（事故原文的字段名与结构）驱动 adapter 与 runtime，
   分类与杀树链路是真实代码路径。父会话若要端到端确认，可在一个小任务上人工触发配额上限。
6. **熔断器作用域**：每个 `createTaskService` 实例一条（**不跨进程共享**）。
   渲染进程与服务进程各有一份 task-service 时，两边的冷却状态互不可见 ——
   这与「同 kind 的下一个任务」在同一执行环内共享的诉求一致；跨进程共享需要持久化，
   SPEC 明确禁止，故不做。
7. **未做全仓全量 Jest**：见 §3.1 末尾（由父会话复跑）。本轮只跑派单列出的 9 个 suite。

---

## 6. 改动清单（`git diff --stat origin/master HEAD`，真实输出）

产品代码与测试文件（**行数稳定，不含本报告自身**）：

```
 src/app/__tests__/cli-transport-rate-limit.test.ts | 571 +++++++++++++++++++++
 src/app/services/chat-service.ts                   |   1 +
 src/app/services/cli-transport/adapters/claude.ts  | 186 ++++++-
 src/app/services/cli-transport/runtime.ts          |  79 ++-
 src/app/services/cli-transport/transport.ts        |  25 +-
 src/app/services/task-service.ts                   | 269 +++++++++-
```

另有 `reports/weak-model/task-246.md` —— 本文件，**R3 整体重写**（R1 版本 207 行，
R3 版本约 290 行；行数随本文件自身内容浮动，故不计入上面的稳定统计）。
合计 **7 files changed**。

> `runtime.ts` 由 R1 的 `73 +` 变为 `79 ++-`：差额来自 §2.6 的冲突解法
> （把 master 的 KILL 兜底收进 `killTree()` 并补上说明注释）。

无依赖变更、无 lockfile 变更、无 UI 变更、无持久化变更。
