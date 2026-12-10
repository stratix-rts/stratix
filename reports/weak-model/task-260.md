# task_260 — mcode 配额耗尽归一 + 熔断配额分组（弱模型工程托底验证报告）

## 执行事实

- 任务：`task_260（R1）` —— mcode（MiniMax 官方 CLI，AgentKind=`minimax`）配额耗尽归一成
  `error{code:'rate_limited', rateLimitKind:'quota_exhausted'}` 并进既有熔断的长窗口冷却；
  `claude-code` 与 `minimax` 的**配额熔断可配置成共用一条通道**。
- 实际模型 / Harness：**MiniMax-M3.1-Flash**（Claude Code worker 会话）。
- **返修轮数 = 0**（本 worker 自测期间无合同返修；实现过程中的两次红灯都是**自写测试/类型**的
  自纠，已在下面「自纠记录」如实列出，不计入合同返修轮数）。
- **一次通过率：待父会话复核**（本 worker 不预写结论）。worker 侧事实：合同要求的 5 条验收命令
  本轮实跑**全绿**（输出见「验证」段），但最终判定归父会话。
- **写范围外改动文件数 = 0**。`git status` 实测（本轮提交前）：
  ```
   M src/app/__tests__/cli-transport-rate-limit.test.ts      （合同授权：既有测试文件）
   M src/app/services/cli-transport/adapters/minimax.ts       （合同授权：5 个源码文件之一）
   M src/app/services/cli-transport/rate-limit-breaker.ts     （合同授权：5 个源码文件之一）
   M src/app/services/cli-transport/runtime.ts                （合同授权：5 个源码文件之一）
   M src/app/services/cli-transport/transport.ts              （合同授权：5 个源码文件之一）
   M src/app/services/task-service.ts                         （合同授权：5 个源码文件之一）
  ?? src/app/__tests__/cli-transport-minimax-quota.test.ts    （合同授权：新测试文件）
  ?? reports/weak-model/task-260.md                            （合同授权：本报告）
  ```
- 工作位置（本轮 worktree，**未 push、未开 PR、未 merge、未 rebase、未 amend、未写主检出**）：
  `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796578381194_10/worktree`，
  分支 `autopilot/task-260-mcode-quota`。
- 提交：本轮**一个** commit（message 含 `task_260`；哈希见 `git log --oneline -1`）。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T17:39:01Z`。
- 纪律项：未改依赖 / 未改 lockfile；未调真实 MiniMax / mcode 去撞额度（全部走**假进程夹具**）；
  未碰 `.long-run-agent`；未改 `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`；
  未跑全量 Jest（父会话负责）。

## 事故与根因

- 事故（2026-12-06 23:53，任务 `task_1796572421381_1`）：mcode 路真实调用退出码非 0，
  stderr 原文：
  ```
  mcode exec failed: The run failed: 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056). Retry after the connection recovers.
  ```
  当时任务失败原因被记成「CLI 异常退出：…（2056）…」= `nonzero_exit`。
- 根因有两层，**缺一不可**：
  1. **分类层**：mcode 的 adapter 只认 `mcode login` 一种 stderr，2056 配额文案**不被认出来**
     ⇒ 事件流里没有 `rate_limited`；
  2. **传输层**：runtime 的 stderr 泵**只收 session 事件**，stderr 里的 `error` 一律丢弃
     ⇒ 即使 adapter 认出来了也传不上来。
  3. 于是任务只落 `nonzero_exit` ⇒ **不进熔断** ⇒ 额度没了还继续撞
     （同机 `claude-code` 路同一事故文案已被 `adapters/claude.ts` 归一成 quota_exhausted，
      说明「同一份额度」在 claude-code 路会熔断、在 mcode 路不会）。
- 附加根因（治理层）：`claude-code` 与 `minimax` 在本机**共用同一个 MiniMax Token Plan**，
  而熔断器是**每个 kind 一条独立通道** ⇒ 一条路封住、另一条路照跑，额度被轮流烧穿。

## 做了什么（实现口径）

统一语言沿用既有词表：**AgentKind / TransportEvent / rate_limited / quota_exhausted /
transient / 熔断（breaker）/ half-open / 任务终态**。未新增任务终态、未新增错误码、
未新建第二套调度系统、未自动重试。

### A. minimax adapter：stderr 里的配额耗尽要认出来（`adapters/minimax.ts`）

- `parseMinimaxStderrLine` 的判定顺序：
  1. `mcode login` 行 → `error{code:'cli_error'}`（**顺序在最前**，保持原样）；
  2. 新增配额判定：从该行文本抽括号内数字码（`/\((\d{3,5})\)/g`）组成证据
     `{ numericCodes, typeCodes: [], texts: [该行文本] }`，交给**既有纯函数**
     `rate-limit-breaker.ts` 的 `classifyRateLimitKind`；结果为 `quota_exhausted` 时产**一条**
     `{ type:'error', message: 该行文本, code:'rate_limited', rateLimitKind:'quota_exhausted' }`；
  3. 不构成配额信号的行**一律返回 `[]`**（裸 `(429)` 无配额文案 / 普通日志噪声 / 泛化失败）。
- **没有另写一套正则**（复用既有分类纯函数）；JSDoc 写清「只在 mcode 的 stderr 失败语境生效」。

### B. runtime：失败语境下采纳 stderr 的 rate_limited（`runtime.ts`）

- stderr 泵：除继续收集 `session` 外，把 `error` 且 `code === 'rate_limited'` 收进新数组
  `stderrRateLimits`；**其它 error 事件照旧丢弃**（既有行为不变）。
- 采纳点插在「进程退出 → stderr 排干 → session 上送 → `if (rateLimited) return;` →
  `if (terminateReason) {...}`」之后、`if (exitCode !== 0)` 的 nonzero_exit 分支**之前**：
  `exitCode !== 0 && stderrRateLimits.length > 0` ⇒ `failed = true`；`yield stderrRateLimits[0]`；
  `return`（**不补 done、不补 nonzero_exit**）。
- 退出码为 0 时**绝不**看 `stderrRateLimits`（成功就是成功，不许翻成限流）；
  wall-clock / idle / 取消 / 输出预算的终止仍按第一原因收尾（既有顺序不变）。
- `transport.ts` 只改注释（`parseStderrLine` 的 JSDoc 写明采纳口径），**未改类型**。

### C. 熔断器：配额分组（共用一条通道，`task-service.ts`）

- `RateLimitBreakerOptions` 新增可选 `quotaGroups?: readonly (readonly AgentKind[])[]`。
- 构造期把分组成员登记成 `kind → 通道键`（通道键 = 该组第一个成员）；`stateFor(kind)` 先查登记表
  再查 `channels` ⇒ 同组的所有 kind 落到**同一条** `RateLimitChannel`
  （status / cooldownUntil / failures / quotaFailures / lastKind / generation **全部共享**）。
  `admit` / `settle` / `stateOf` 三处都走 `stateFor`，故共享语义对三处一致。
- 拒绝文案：`「${kind}」` → 分组标签（同组显示 `「claude-code / minimax」`，成员按 ` / ` 连接；
  未分组仍显示 kind 本身）。half-open 的拒绝文案同步为「同通道的并发任务快速失败」。
- 构造期校验（违反即 `throw new Error`，**不静默忽略**）：
  同一个 kind 出现在两个分组 / 某组去重后成员少于 2 个 / 成员不是合法内置 kind（`AGENT_KINDS` 之一）。
- JSDoc 写清自然语义：**half-open 的「只放一路试通」在整组范围内严格单路；一路 done 即整组恢复
  并清零退避**。

### D. 配置入口：环境变量（缺省不分组 = 行为不变）

- 新增纯函数 `parseRateLimitQuotaGroups(raw, validKinds)`（`rate-limit-breaker.ts`）：
  格式 `claude-code+minimax`（`+` 连成员）`,` 分多组；未设置 / 空串 / 全空白 → `[]`；
  非法输入（未知 kind / 单成员组 / 成员重复）→ 抛 Error，消息里列出可用 kind，**不降级成「忽略该组」**。
- 新增 `rateLimitBreakerOptionsFromEnv(env)`（`task-service.ts`）：只读
  `env.STRATIX_RATE_LIMIT_QUOTA_GROUPS`，返回 `{ quotaGroups }`。
- 创建点改为
  `createRateLimitBreaker(deps.rateLimitBreaker ?? rateLimitBreakerOptionsFromEnv(process.env))`
  —— `deps.rateLimitBreaker` **显式给出时忽略环境变量**（保证单测确定）。
- 分组非空时用 `createTaskService` 已有的 `logger` 打一行：
  `[task-service] 限流配额分组：claude-code+minimax（共用熔断）`。

## 测试（新增 + 既有文件增量）

### 新文件 `src/app/__tests__/cli-transport-minimax-quota.test.ts`（23 条，全绿）

1. **adapter**（6 条）：真实 2056 行 → 恰好一条
   `error{code:'rate_limited', rateLimitKind:'quota_exhausted', message=原文}`；
   `mcode login` → `cli_error`；噪声行 → `[]`；裸 `(429)` 无配额文案 → `[]`；
   泛化失败（`(1000)` / 退出码 1）→ `[]`；claude-code 路同一事故文案在 mcode 路也认得。
2. **runtime**（3 条，假进程夹具 `helpers/fake-process`）：非 0 退出 + 2056 stderr 行 →
   以**恰好一条** `rate_limited/quota_exhausted` 收尾（**无** `nonzero_exit`、**无** `done`）；
   非 0 退出 + 无关 stderr → 仍是 `nonzero_exit`；退出码 0 + 2056 stderr 行 → 以 `done` 收尾。
3. **熔断器分组**（5 条，可控时钟）：`quotaGroups:[['claude-code','minimax']]` 下
   minimax 结算 `rate_limited` + `rateLimitKind:'quota_exhausted'` ⇒ `admit('claude-code')` 被拒、
   `rateLimitKind === 'quota_exhausted'`、冷却 = `RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS`（**5h = 18,000,000ms**）；
   不在组里的 `kimi` 仍 `allowed === true`；越过冷却后 `admit('minimax')` 放行（half-open）、
   `admit('claude-code')` 被拒（**整组单路**）；试通 `done` 后两条都 `closed` 且 `quotaFailures` 清零；
   不传 `quotaGroups` 时 minimax 的配额结算**不影响** claude-code。
4. **构造期校验**（3 条）：重复成员（跨组 / 组内重复）→ 抛；单成员组 → 抛；未知 kind → 抛
   （消息含可用 kind）。
5. **配置解析**（6 条）：`'claude-code+minimax'`、`'  claude-code + minimax , kimi+dsh '`、
   `''`、`undefined`、三例非法；`rateLimitBreakerOptionsFromEnv` 的读取口径；
   `createTaskService` 走环境变量时打出那行分组日志。

### 既有文件 `src/app/__tests__/cli-transport-rate-limit.test.ts`（**只新增 1 条用例**）

- 新增用例（放在既有 describe「task-service：按 kind 共享的限流熔断（task_246）」内）：
  **「配额分组：minimax 的配额耗尽让 claude-code 也零 spawn 快速失败（共用一条熔断通道）」**
  —— deps 传 `rateLimitBreaker: { quotaGroups: [['claude-code','minimax']] }`；
  minimax 角色的任务产出 quota_exhausted 后，再派 claude-code 角色的任务：
  `calls` **不增加**（零 spawn）、任务 failed、失败原因含「熔断」与分组标签「claude-code / minimax」、
  且剩余冷却「剩余约 18000 秒」（= 5h 配额窗口，**数值钉死**「不是普通 429 的 1s 短退避」）。
- **既有 53 条用例一字未改**（全部仍绿）。唯一增量：`makeHarness` 追加了一个**只增不改**的
  事件采集口（`Harness.events` + `captureEvents`）—— 纯增量，既有用例不读它、行为逐字不变；
  用途是断言「限流分类不落在任务 output 里，只能在事件层看到」。

## 改动文件（8 个，全部在合同写范围内）

- `src/app/services/cli-transport/adapters/minimax.ts` —— stderr 配额判定 + JSDoc（文件头补真机事实⑤）。
- `src/app/services/cli-transport/runtime.ts` —— stderr 限流的失败语境采纳点 + 注释。
- `src/app/services/cli-transport/rate-limit-breaker.ts` —— `parseRateLimitQuotaGroups`（纯函数）。
- `src/app/services/cli-transport/transport.ts` —— **只改注释**（`parseStderrLine` 的 JSDoc）。
- `src/app/services/task-service.ts` —— `quotaGroups` 选项 / 通道共享 / 构造期校验 / 分组标签 /
  `rateLimitBreakerOptionsFromEnv` / 创建点与分组日志。
- `src/app/__tests__/cli-transport-minimax-quota.test.ts` —— 新测试文件（23 条）。
- `src/app/__tests__/cli-transport-rate-limit.test.ts` —— 新增 1 条用例 + 增量采集口。
- `reports/weak-model/task-260.md` —— 本报告。

## 验证（真实命令与真实输出摘要）

本轮实跑（命令与输出均为真实执行结果）：

```
npx jest src/app/__tests__/cli-transport-minimax-quota.test.ts \
  src/app/__tests__/cli-transport-rate-limit.test.ts \
  src/app/__tests__/cli-transport.test.ts \
  src/app/__tests__/cli-transport-adapters.test.ts \
  src/app/__tests__/task-service.test.ts --runInBand
→ Test Suites: 5 passed, 5 total
  Tests:       234 passed, 234 total        （jest rc=0）

npm run typecheck        → 通过（tsc --noEmit 无报错；rc=0）
npm run typecheck:app    → 通过（tsc -p tsconfig.app.json --noEmit 无报错；rc=0）
npm run typecheck:tests  → 通过（tsc -p tsconfig.test.json --noEmit 无报错；rc=0）

npx eslint --max-warnings 0 src/app/services/cli-transport/adapters/minimax.ts \
  src/app/services/cli-transport/runtime.ts src/app/services/cli-transport/rate-limit-breaker.ts \
  src/app/services/cli-transport/transport.ts src/app/services/task-service.ts
→ 无输出；rc=0

npx eslint --no-ignore --max-warnings 0 --parser-options '{"project":["tsconfig.test.json"]}' \
  src/app/__tests__/cli-transport-minimax-quota.test.ts \
  src/app/__tests__/cli-transport-rate-limit.test.ts
→ 无输出；rc=0

git diff --check         → 无输出；rc=0
```

单文件定向复跑（定位用）：新测试文件 `23 passed`；既有 rate-limit 文件 `54 passed`（53 既有 + 1 新增）。

### 自纠记录（worker 自测期间的红灯，不计入合同返修轮数）

1. 新测试文件里给「未知 kind」传参时 TS 报 `TS2322`（`quotaGroups` 是 `AgentKind[]`）⇒
   改成 `as unknown as AgentKind[]` 的显式越界断言（运行时才拦得住，正是要测的）。
2. `rateLimitBreakerOptionsFromEnv` 的 env 参数类型写成「只有可选属性的对象」⇒
   TS 的弱类型检查拒绝 `ProcessEnv` ⇒ 改成 `Readonly<Record<string, string | undefined>>`。
3. 既有文件新增用例里「快速失败那条 error 也带 quota_exhausted」最初断言成 2 条 rate_limited 事件 ——
   实测只 1 条（熔断器自己的快速失败事件发生在 transport 之外，采集口看不到）⇒ 改为
   **可观测且更硬**的数值断言：「剩余约 18000 秒」（5h 配额窗口，普通短退避只有 1s）。

## 未验证项（如实写明）

- **本轮没有真实耗尽 MiniMax 额度**：禁止调真实 mcode / MiniMax 去撞额度。
  2056 样例来自 **2026-12-06 23:53 事故日志原文**（一字未改写），复现走
  **假进程夹具** `src/app/__tests__/helpers/fake-process.ts`（`createFakeProcessFactory` + `collect`），
  断言的是**我们自己的归一与熔断逻辑**，不是 mcode 的真实行为。
- **mcode 真实 stderr 是否就是这一行形状**属**事故日志事实**（本单采信），未在本轮重跑真机复现；
  若 mcode 改了文案（例如不再带 `(2056)`），分类会退到「文本判据」那条
  （`已达到 Token Plan 用量上限` 仍命中 `QUOTA_EXHAUSTED_TEXT_PATTERNS`）⇒ 仍是 quota_exhausted。
- **`claude-code` 与 `minimax` 在本机是否真的共用同一个 Token Plan**：本单按合同采信该事实，
  分组本身是**可配置**的（默认**不**分组 ⇒ 行为与今天逐字一致），部署侧用
  `STRATIX_RATE_LIMIT_QUOTA_GROUPS=claude-code+minimax` 打开。
- **未跑全量 Jest**（父会话负责）；本轮只跑了合同列出的 5 个测试文件 + 两个单文件定向复跑。
- **未做真机端到端**（真 mcode 进程 → 熔断 → 另一条路快速失败）：需要真实耗尽额度才有意义，
  本轮明确禁止。
- `rateLimitBreakerOptionsFromEnv` 在**渲染层 bundle**里读到的是被 vite define 替换过的
  `process.env`（空对象）⇒ 渲染层等价于「不分组」；分组需在 **service / node 进程**侧设环境变量。
  这是既有事实（`llm-title-provider.ts` / `task-session-recorder.ts` 同款读法），本单未改。

## 复核指引（副驾可自查的点）

1. `src/app/services/cli-transport/adapters/minimax.ts` 搜 `parseMinimaxStderrLine`：
   确认 ① `mcode login` 判定在最前；② 分类走**既有纯函数** `classifyRateLimitKind`
   （没另写正则）；③ 证据是 `{ numericCodes, typeCodes: [], texts: [该行文本] }`；
   ④ 非配额行返回 `[]`。
2. `src/app/services/cli-transport/runtime.ts` 搜 `stderrRateLimits`：确认收集点只收
   `error && code === 'rate_limited'`；采纳点在 `terminateReason` 之后、`exitCode !== 0` 之前；
   条件里带 `exitCode !== 0`（退出码 0 绝不翻成限流）；采纳后 `return`（不补 done / 不补 nonzero_exit）。
3. `src/app/services/task-service.ts` 搜 `groupChannel` / `quotaGroups` / `labelFor`：
   确认同组 kind 走**同一条** channel（`stateFor` 先查登记表）、未分组 kind 逐字未变、
   构造期三类违规都 `throw`、拒绝文案用分组标签。
4. 同文件搜 `rateLimitBreakerOptionsFromEnv` 与创建点：确认
   `deps.rateLimitBreaker ?? rateLimitBreakerOptionsFromEnv(process.env)` —— 显式注入时**不读 env**；
   分组非空时那行 logger 文案与合同一致。
5. `src/app/services/cli-transport/rate-limit-breaker.ts` 搜 `parseRateLimitQuotaGroups`：
   确认空串 / 未设置 → `[]`；三类非法输入 → 抛 Error（消息含可用 kind）。
6. 重跑合同验收命令（预期 5 suites / 234 tests passed）。
7. 核对写范围：应只有上面「改动文件」列的 8 个路径（含本报告），无第 9 个。

## 父会话复核（寻迹，2026-12-07）

- 结论：**一次通过 = 是**；返修轮数 0；越界 0；人工介入 0。
- 逐文件看 diff：5 个源码 + 2 个测试 + 本报告，共 8 个文件，全部在授权写范围内（`git diff --name-status 86d36cab..e53bb49f`）。
  复核要点逐条对照上面的「复核指引」1–5，均成立。
- 父会话实跑（集成分支 `autopilot/task-260-quota-final` = `origin/master 3d2b7d3e` + `e53bb49f`，无冲突）：
  - 合同 5 个测试文件 `--runInBand`：**5 suites / 234 tests passed**；
  - `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`：rc=0；
  - 全量 Jest（并行；在叠加了 task_256 的集成分支 `7156138e` 上跑，task_256 只改一个测试文件）：
    **481 suites passed / 1 skipped，7457 tests passed / 19 skipped / 0 failed**；
  - `git diff --check`：rc=0。
- 部署事实：本机 `claude-code` 与 `minimax` 共用同一份 MiniMax Token Plan（两条路的事故文案一致，见上），
  自动驾驶专用实例以 `STRATIX_RATE_LIMIT_QUOTA_GROUPS=claude-code+minimax` 启用分组；未配置的部署行为逐字不变。
- 仍未验证（如实）：真实耗尽额度后的端到端复现要等额度再次耗尽；本轮只有假进程夹具 + 真实事故文案。
