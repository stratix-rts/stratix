# task_278 执行报告（弱模型验证轮 R1b）

**任务**：P1 —— Claude adapter：`system/api_retry` 是重试通知不是终局 429，不再首个重试通知就杀树

> **归档说明（父会话寻迹，2026-12-07 09:33）**：本轮 worker（OpenClaw 通道 / 砌墨）把实现与测试写完之后，被 OpenClaw 网关的重复输出保护中止，**没有来得及写报告、也没有自行提交**。本报告的「执行事实」由父会话根据 Stratix 的结果信封、session.log 与现场保存提交**如实重建**；「父会话复核」是父会话亲跑的证据。worker 的任务终态是 `failed`，不是 `completed` —— 这一点不粉饰。

---

## 一、执行事实（父会话重建）

| 项 | 值 |
|---|---|
| 执行者 | 砌墨（OpenClaw 通道 worker，`character_1796562375340_2`） |
| 实际模型身份 | `unknown`（worker 未留报告；网关默认链首选 `newapi/glm-5.4`，但未经 worker 自报，不倒推） |
| Stratix 任务 | `task_1796605688737_16`（R1b） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796605688737_16/worktree` |
| 分支 | `autopilot/task-278-claude-api-retry-r1b` |
| 基线 HEAD（开工时） | `82e8a39a4e2c74521edff7e7eefdd1f3063e654e`（= 专用实例 master `82e8a39a`，PR #117 之后） |
| 起止 | 09:08:08 → 09:27:03（本地），约 19 分钟 |
| 任务终态 | **`failed` / `nonzero_exit`** —— 「CLI 异常退出：openclaw 退出码 1」；output_tail 原文：`Repetitive output stopped. Shorten or rephrase your request before retrying.` |
| 现场保存提交 | `3b14a078`（`chore(stratix): WIP task_1796605688737_16`，Stratix 自动提交） |
| 质量返修轮数 | **0**（实现一次写成，父会话复核未要求任何改动） |
| 一次通过率 | **否（流程未闭环）** —— 代码一次过复核，但 worker 未写报告、未自行提交，任务终态为 failed；人工介入 **1 次**（父会话代写报告 + 在集成分支提交） |
| 越界（写范围外）改动文件数 | **0**（现场保存提交只含写范围内的 2 个文件；Stratix 的写范围审计因 CLI 非零退出没有运行，本项由父会话按 diff 人工核对） |
| G2 | **未运行**（信封 `verification` / `g2` / `writeScope` 全为 `null`）—— 已记 LRA **task_279**（失败后的现场保存 WIP 过验尸门禁） |

改动统计（现场保存提交 `3b14a078`，`git diff --numstat 82e8a39a..3b14a078`）：

```
297   0  src/app/__tests__/cli-transport-rate-limit.test.ts
 40   0  src/app/services/cli-transport/adapters/claude.ts
```

合计 **2 个文件、337 增 0 删**，既有断言 **0 改动**（测试文件只在文件头新增夹具常量、在文件尾部追加三组 `describe`）。

### 轮次沿革（如实）

| 轮 | 通道 / 执行者 | 时间 | 结果 |
|---|---|---|---|
| R1 | OpenClaw / 砌墨 `task_1796601407058_12` | 07:56 → 08:08 | `cli_error`：「All models failed (4): newapi/glm-5.4 429（type 1310）| kimi/k3.1-pro 429 | …」，**零改动** —— 通道事故 |
| R1b | OpenClaw / 砌墨 `task_1796605688737_16` | 09:08 → 09:27 | 实现与测试写完；被 OpenClaw 网关重复输出保护中止，`nonzero_exit`；现场保存提交 `3b14a078` |

R1 是通道事故，不计返修。

---

## 二、A–B 逐条「做了什么」（父会话按现场保存提交核对）

### A. 重试通知不算终局限流 ✅

**改的文件**：`src/app/services/cli-transport/adapters/claude.ts`（+40）

- 新增 `isApiRetryPending(event)`（带 why 注释 142–168 行，函数在 160 行）：只认 `type=system` + `subtype=api_retry`；`attempt` 与 `max_retries` 都是有限正数才比较，`attempt < max_retries` ⇒ 仍是「重试未耗尽」的通知；任一缺失 / 非正 / 不是数字 ⇒ 按「没耗尽」处理（宁可放过：真到终局时 CLI 仍会吐终局形状，既有判据接得住）。
- `detectRateLimit`（254 行）开头早退（256 行）：`if (isApiRetryPending(event)) return null;` —— 不产 `error{rate_limited}`。
- `parseSystem`（425 行）开头早退（426 行）：整行不上送（`[]`）—— 既不产 error，也不拿它捎带的 `session_id` 重复上送「会话建立」。
- 重试耗尽（`attempt >= max_retries`）与其它形状（`system/api_error` 的 `status=429`、终局 assistant、`result` 的 `api_error_status=429`）一字未改。
- 文件头事件形状注释与 why 注释带 `@since task_278`。

### B. 测试 ✅

**改的文件**：`src/app/__tests__/cli-transport-rate-limit.test.ts`（+297，文件尾新增三组 `describe`）

1. adapter：`CLAUDE_API_RETRY_429`（真机原文夹具，仅 `session_id` 换成显式占位）⇒ `parseLine` 返回 `[]`（B1）。
2. adapter：`attempt=10 / max_retries=10` ⇒ 恰好一条 `error{rate_limited}`、分类 `transient`、上游原文留证（B2）；`attempt=11` 同样算耗尽、`attempt=9` 还不算（B2 补）。
3. adapter：`attempt` 或 `max_retries` 缺失 ⇒ `[]`（B3）；0 / 负数 / 字符串 / null 一律按没耗尽（B3 补）。
4. adapter：既有三条终局形状（`SYSTEM_API_ERROR` / `ASSISTANT_RATE_LIMIT` / `RESULT_API_ERROR`）仍各判 `rate_limited`（B4，既有断言 0 改动）；耗尽的通知若不是限流形状（529 overloaded）⇒ 不产 error。
5. runtime：假 CLI 先吐 `api_retry`（attempt 1 / 10）再正常收尾 ⇒ 不被杀、无 error、以 `done` 收尾（B5）；连续三条重试通知（1 → 2 → 3）同样放过（B5 补）；对照的终局 `api_error` 429 仍立刻杀树（既有用例）。
6. 熔断器：真实 transport 吃假进程原始行、外套 `wrapWithRateLimitBreaker` —— 「api_retry → done」路径零「限流结算」、通道 `closed`、两类失败计数都是 0（B6）；对照终局 `api_error` 走同一条链 ⇒ 有「限流结算」、通道 `open`（观测口是灵的）。

---

## 三、父会话复核（寻迹，2026-12-07 09:30–09:33）

- 结论：**代码一次过复核，质量返修 0 轮、越界 0 次；但流程未闭环（人工介入 1 次）**。
- 集成分支 `autopilot/task-278-claude-api-retry-final` = `origin/master 82e8a39a` + 单提交 `701eb1a5`（= 现场保存提交 `3b14a078` 的原样 cherry-pick，只把提交说明从 `chore(stratix): WIP …` 改写为正式说明；`git diff 3b14a078^..3b14a078` 与 `git diff 701eb1a5^..701eb1a5` 逐字节相同）。
- 父会话实跑（`verify-278-d0ce21a5.log`）：三段 typecheck 退出码 0；`eslint --max-warnings 0` 0 problems；受影响 + 架构铁律 **6 套 161/161**；`git diff --check` rc=0。
- **全量 jest**（`full-jest-278-701eb1a5.log`）：**488 套通过（1 套既有 skip）、7671 条通过、19 条既有 skip、0 失败**。
- 合同核对：A / B 逐条对上（见上节）。合同字面里「`attempt >= max_retries` = 重试已耗尽」是派单时定下的口径 —— Claude Code 的 `attempt` 是「即将进行的第几次重试」，到第 10 次通知时就判耗尽会少让 CLI 做最后一次重试；这是有意的取舍（连续 9 次 429 后不再等），不是实现偏差，记录在此。
- **未验证项（如实）**：真机上「上游瞬时抖动 → CLI 自己重试后任务完成」要等专用服务重启到含本提交的 master 后，在下一次真实 `api_retry` 出现时观察（session.log 里应不再出现以 `api_retry` 为上游原文的 failed）；届时回填 PR 评论。
- **产品缺口 → LRA task_279（P2）**：worker 被自身 agent 运行时的保护机制中止时，Stratix 只给 `nonzero_exit`、G2 不跑，副驾得人工取现场保存提交重跑门禁。要求失败收尾路径对非空的现场保存提交跑一遍验尸门禁并把结果放进结果信封。
