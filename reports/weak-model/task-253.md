# task_253（R1）—— Kimi 配额耗尽进熔断：失败后读会话日志取证

## 结论先说

- 合同 A–E **全部做完**，写范围内的事一件没落。
- **越界文件数 = 0**（改动 3 个源码文件 + 2 个新建源码/夹具 + 1 个新建测试文件 + 本报告，
  全部在合同写范围内；**没有**改任何既有测试文件、**没有**改 `task-service.ts`）。
- 合同点名的 **4 组验证命令全绿**（jest 14 套 / 372 条全过；三段 typecheck 各 exit 0、0 条 TS 报错；
  eslint 四个源码文件 exit 0 无输出；`git diff --check` exit 0 无输出）。
- **返修轮数 = 0**（本轮是首次执行；见「开发过程中的失败尝试」—— 过程中出现的**两次红灯都在
  新建的测试文件自身**，且都发生在正式验收命令之前；三个源码文件**一次写对、零返修**）。
- **一次通过率：待父会话复核**（不预写）。worker 侧事实：本轮四组验证命令**全绿**。
- ⚠️ 有一条**未验证项**必须由父会话在专用实例上验：真实 kimi 配额耗尽时，本单这条
  「读会话日志 ⇒ `error{rate_limited, quota_exhausted}` ⇒ 进熔断」的链路是否真的打通 ——
  本轮**没有真实运行 kimi CLI**（合同明令），见「未验证项」。

## 执行事实

| 项 | 值 |
|---|---|
| 任务 | `task_253`（R1，P1）—— Kimi 配额耗尽进熔断：失败后读会话日志取证 |
| 实际模型标识 | `MiniMax-M3.1-Flash`（读自本会话环境变量 `ANTHROPIC_MODEL`；旁证 `ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic`）。环境里另有 `ANTHROPIC_DEFAULT_SONNET_MODEL=glm-5.3-flash` 一类**映射**变量，那不是本会话实际驱动的模型，未采用。 |
| agent 种类（角色档案） | `kimi`（本仓 worker 的档案 kind；**不等于**底层模型，见上一行） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796614926384_10/worktree`（由 `git -C /home/hotjp/Work/stratix-autopilot worktree list \| grep autopilot/task-253-kimi-quota-breaker` 查得） |
| 分支 | `autopilot/task-253-kimi-quota-breaker` |
| 基线 | `db7b0e85`（`Merge pull request #121 … task-254-02-model-passthrough-final`）—— 接手时工作区干净 |
| 返修轮数 | **0** |
| 越界文件数 | **0** |
| 提交 | 一个 commit，message 含 `task_253`（哈希见 `git log --oneline -1`） |
| 时间戳 | `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-07T03:48:50Z`（本节写入前取的） |

工作纪律核对：只在 Stratix 建好的本 worktree 工作（**没有** `git checkout -b`）；**没有** push / 开 PR /
merge / rebase / amend；**没有**写主检出与 `.long-run-agent`；**没有**改依赖与 lockfile；**没有**改
`packages/task-engine/**`；**没有**改 `src/app/services/task-service.ts`（合同只要求确认它会原样采纳
`error{rate_limited}`，确认结论见下）；**没有真实运行 `kimi` CLI**（合同明令由父会话做）。

## A–E 逐条：做了什么

### A. 传输层契约：加一个**可选**的失败后诊断钩子（`src/app/services/cli-transport/transport.ts`）

| 位置 | 内容 |
|---|---|
| `transport.ts:375-402` | 新增一节「失败后诊断（@since task_253）」+ **`export interface CliFailureContext`**（`:393`）。五个字段与合同逐字一致：`exitCode` / `stderrTail` / `cwd`（`string \| undefined`）/ `spawnOptions`（`SpawnOptions`）/ `startedAt`（ms）。JSDoc 写清 why（kimi 配额耗尽时 stdout/stderr 一个字都不露 ⇒ 纯解析钩子永远看不到证据）与口径（`cwd` 是子进程**实际**拿到的工作目录、`spawnOptions` 是 prepare **之后**那份生效入参）。 |
| `transport.ts:511-537` | `CliAdapter` 新增**可选**成员 `diagnoseFailure?(context: CliFailureContext): Promise<TransportEvent \| null>`（`:537`）。JSDoc 逐条写明：① **什么时候**被调用（只在「进程非 0 退出、且没有被结构化限流 / 终止原因 / stderr 限流抢先判定」的失败语境；退出码 0 永远不调用）；② **返回值怎么被采纳**（只采纳 `type:'error'` 且 `code:'rate_limited'`；采纳后即终局，取代 `nonzero_exit`；返回 null / 其它事件 / 抛错 / 超时 ⇒ 一律回落 `nonzero_exit`）；③ **IO 边界**（纯解析仍留在 adapter 的纯函数里；**文件 IO 只允许出现在这个钩子背后**；kimi 的读口单独成文件 `cli-transport/kimi-session-log.ts`）；④ why 值得单开一个口子（塞进 `parseStderrLine` 会让 adapter 不再是纯函数、且每行输出都可能触发 IO）。 |
| 其余 | 其它类型、既有导出一个字未动（`git diff --numstat`：`transport.ts +59/-0`）。 |

### B. 运行时调用钩子（`src/app/services/cli-transport/runtime.ts`）

| 位置 | 内容 |
|---|---|
| `runtime.ts:80` | 新增并导出 **`export const FAILURE_DIAGNOSIS_TIMEOUT_MS = 2000`**。JSDoc 写明 why 要上界（钩子背后是真实文件 IO；FS 卡住时本轮收尾不能被拖死；到点按「没诊断出来」处理 ⇒ **不编造**结论）与 why 是 2s。 |
| `runtime.ts:100-106` | `CliTransportDeps` 加**可选** `failureDiagnosisTimeoutMs?: number`（`:106`；缺省用上面的常量，供单测注入小值）。 |
| `runtime.ts:117-118` | `const diagnosisTimeoutMs = deps.failureDiagnosisTimeoutMs ?? FAILURE_DIAGNOSIS_TIMEOUT_MS;` |
| `runtime.ts:164-169` | 拉起子进程处：`const spawnCwd = resolveCwd(effective);`（**只算一次**，既传给 `deps.factory` 也留给诊断钩子）+ `const startedAt = Date.now();`（**在 `deps.factory(...)` 之前**）。 |
| `runtime.ts:445-475` | 收尾处插入诊断：**位置在「stderr 限流采纳之后、`nonzero_exit` 之前」**（`if (exitCode !== 0)` 分支内）。`try/catch` 由模块级 helper 承担；返回值是 `error{rate_limited}` ⇒ `failed = true; yield 它; return;`（**不补 `nonzero_exit`、不补 `done`**）；其余情况原样落到既有的 `nonzero_exit` 分支。 |
| `runtime.ts:505-544` | 新增模块级 helper **`async function diagnoseFailure(adapter, context, timeoutMs, logger)`**（`:517`）：用 `Promise.race` 加**有界等待**（到点按「没诊断出来」处理）；`finally` 里清定时器；异常 / 超时**只 `logger(...)` 一行，绝不抛出**；返回 null / 其它事件 ⇒ 调用方回落到 `nonzero_exit`。JSDoc 写明 why 用 `Promise.race` 而不是 `AbortSignal`（fs 读不可中断 ⇒ 只能「到点不等它」）。 |
| 三种「不许调钩子」 | 由插入位置自然满足：结构化限流已命中（`rateLimited` ⇒ `:407` 早就 `return`）、`terminateReason` 已设（`:411` 早就 `return`）、退出码为 0（进不了 `if (exitCode !== 0)` 分支）；stderr 限流已采纳（上一段就 `return`）。 |
| 未动的部分 | `pumpEvents`、stderr 收割、终止路径（`terminate` / `killTree` / KILL 兜底）**一个字未动**。 |

### C. Kimi 会话日志读口（新文件 `src/app/services/cli-transport/kimi-session-log.ts`，本单唯一做文件 IO 的地方）

| 位置 | 内容 |
|---|---|
| `kimi-session-log.ts:53-61` | `export interface KimiSessionLogLocator { cwd: string; sinceMs: number; sessionId?: string }`（与合同逐字一致）。 |
| `kimi-session-log.ts:63-69` | `export interface KimiSessionLogHit { sessionId: string; logText: string }` |
| `kimi-session-log.ts:92-94` | `export function defaultKimiSessionsDir(): string` ⇒ `path.join(os.homedir(), '.kimi-code', 'sessions')` |
| `kimi-session-log.ts:111-124` | `export function findKimiSessionLog(sessionsDir, locator): KimiSessionLogHit \| null` —— 外层 `try/catch` 包住全部 IO，**任何抛错 ⇒ 返回 `null`（本函数自己不抛）**。 |
| `kimi-session-log.ts:126-176` | 选会话口径逐条落地：① 只看 `wd_` 开头的目录、再看其中 `session_` 开头的会话目录，**会话目录总数封顶 2000**（`MAX_SESSION_DIRS`）；② 读每个会话的 `state.json`，**最多读 16 KiB**（`readFileHead` 用 `openSync`+`readSync`），读不到 / 不是 JSON / 形状不对 ⇒ **跳过这个会话，不抛**；③ 命中条件 `path.resolve(state.cwd) === path.resolve(locator.cwd)` **且**（给了 `sessionId` ⇒ `state.id === sessionId`；没给 ⇒ `state.createdAt >= sinceMs - 5000`）；④ 多个命中 ⇒ 取 **`updatedAt` 最大**的那个，读它 `logs/kimi-code.log` 的**尾部 64 KiB**（`readFileTail`，文件小就整读）；⑤ 根目录不存在 / 无命中 / 任何 IO 抛错 ⇒ `null`。 |
| `kimi-session-log.ts:178-252` | 私有工具：`readSessionState` / `listDirectories` / `readFileHead` / `readFileTail` / `closeQuietly` —— 全部 `try/catch` 兜底，**不抛**。 |
| 明确不读的东西 | 文件头写明：stderr 里指的那个全局日志 `~/.kimi-code/logs/kimi-code.log` **不读**（不持久 + 被并发进程共用，分不清是谁的）。 |

### D. Kimi adapter：纯翻译 + 钩子接线（`src/app/services/cli-transport/adapters/kimi.ts`）

| 位置 | 内容 |
|---|---|
| `adapters/kimi.ts:229-236` | `export interface KimiFailureLogEntry { atMs: number \| null; errorName: string; statusCode: number \| null; errorMessage: string \| null }` |
| `adapters/kimi.ts:264-282` | **纯函数** `parseKimiFailureLogLine(line)`：只认**含 `llm request failed`** 的行；抽出行首 ISO 时间戳（→ ms）、`errorName`（`errorName=<token>`）、`statusCode`（`statusCode=<整数>`）、`errorMessage`（`errorMessage="…"` 双引号串）；**抽不出 `errorName` ⇒ `null`**。 |
| `adapters/kimi.ts:285-296` | `KIMI_RATE_LIMIT_TYPE_CODES` = `rate_limit` / `rate_limited` / `rate_limit_error` / `rate_limit_exceeded` / `too_many_requests`（与合同逐字一致；**与配额族分开列** —— 配额走长窗口、普通限流走短退避）。 |
| `adapters/kimi.ts:318-354` | **纯函数** `kimiFailureToRateLimitEvent(failure, sinceMs)`：<br>① 限流家族判据（宁窄勿宽）= `statusCode === 429` **或** `errorName` 归一化（`normalizeTypeCode`）后落在 `QUOTA_EXHAUSTED_TYPE_CODES` ∪ `KIMI_RATE_LIMIT_TYPE_CODES`；不满足 ⇒ `null`（`network_error` / `500` / `502` / `401` **仍是 `nonzero_exit`**）；<br>② 时效：该行时间戳 `< sinceMs - 5000` ⇒ `null`（续接会话里上一轮的旧失败不许冒领）；<br>③ `rateLimitKind` 用**既有分类器** `classifyRateLimitKind({ numericCodes, typeCodes, texts })` 裁决（**不另写一套正则**）；<br>④ `message` = `Kimi 上游限流（<errorName> / <statusCode>）：<errorMessage>`；<br>⑤ `evidence` = `buildRateLimitEvidence({ source: 'kimi-code session log', errorName, statusCode, errorMessage })`；<br>⑥ **不带 `resetAt`、不带 `retryAfterMs`**（kimi 只说「7 天窗口结束时重置」，没给确切时刻 ⇒ **不编造**）。 |
| `adapters/kimi.ts:367-395` | **导出** `diagnoseKimiFailure(context: CliFailureContext, sessionsDir: string): Promise<TransportEvent \| null>`：调 C 找日志 → 取日志里**最后一条**能被 `parseKimiFailureLogLine` 认出的行 → 翻译；找不到 / 抛错 ⇒ `null`（自己不抛）。`cwd` 为 `undefined`（继承本进程 cwd）时用 `process.cwd()` 去认会话。 |
| `adapters/kimi.ts:406-413` | `KimiAdapterOptions` 加**可选** `sessionsDir?: string`（缺省 `defaultKimiSessionsDir()`）。 |
| `adapters/kimi.ts:441-447` | `createKimiAdapter` 返回的对象加 `diagnoseFailure: (context) => diagnoseKimiFailure(context, options.sessionsDir ?? defaultKimiSessionsDir())`。 |
| **一行没改** | 现有 `buildArgs` / `parseLine` / `parseStderrLine` / `prepare` **一字未动**（`git diff --numstat`：`adapters/kimi.ts +212/-0`）；stdout / stderr 的解析口径**没有**按猜测扩形状。 |
| 未动的文件 | `adapters/index.ts` 与 `cli-transport/index.ts` **一律没改**（合同明令）—— 测试直接按文件路径 import。 |

### E. 测试（只增不改既有测试文件）

| 文件 | 内容 |
|---|---|
| `src/app/services/cli-transport/adapters/__fixtures__/task-253/kimi-code-quota-429.log`（新建） | 事故当次的会话日志**全文三行**（逐字照抄，无凭据）。 |
| `src/app/__tests__/cli-transport-kimi-quota.test.ts`（新建，704 行 / **24 条用例**） | 六组：<br>① **纯翻译** 5 条 —— 夹具第三行 ⇒ 恰好一条 `error{rate_limited, quota_exhausted}`；`evidence` 含 `quota_exhausted` 与 `429`；事件上**没有** `resetAt` / `retryAfterMs` 键（`hasOwnProperty` 断言）；`message` 含上游原话；解析器抽出的四样东西逐项对上。<br>② **宁窄勿宽** 6 条 —— `network_error`/`502`、`server_error`/`500`、`auth_error`/`401` ⇒ `null`；不含 `llm request failed` 的行（夹具前两行）⇒ 解析器 `null`；空串 / 空白 ⇒ `null`；时间戳早于 `sinceMs - 5000` ⇒ `null`。<br>③ **普通限流** 1 条 —— `rate_limit_exceeded` + 429 +「Too many requests」⇒ `rate_limited` 且 `rateLimitKind:'transient'`。<br>④ **读口** 5 条 —— 同 cwd 但太旧 + 另一个 cwd + 目标 cwd ⇒ 选中目标；给 `sessionId` ⇒ 按 id 选；`state.json` 损坏 ⇒ 被跳过不抛且不影响其它会话；根目录不存在 ⇒ `null`；缺省根目录 = `~/.kimi-code/sessions`。<br>⑤ **runtime 采纳** 5 条 —— `createKimiAdapter({ sessionsDir: 临时目录 })` + `createFakeProcessFactory`，stdout 推 `{"role":"meta","type":"system.version","version":"2.8.1"}`、stderr 推那两行、`close(1)` ⇒ 事件流**恰好一条** `rate_limited / quota_exhausted`（无 `nonzero_exit`、无 `done`）；同样输出但 `close(0)` ⇒ 以 `done` 收尾、**零 error**；会话目录里没有命中 ⇒ 仍是 `nonzero_exit`；钩子**抛错** ⇒ 仍是 `nonzero_exit`；钩子**永不 resolve**（注入 `failureDiagnosisTimeoutMs: 20`）⇒ 仍是 `nonzero_exit` 且测试不挂。<br>⑥ **task-service 接线（kimi kind）** 2 条 —— 新文件里搭了一份最小 `makeHarness`（两个 `agentKind:'kimi'` 的角色 + `detectedAgents` 里的 kimi 探测记录 + 可控时钟）：第一条任务以 `error{rate_limited, quota_exhausted}` 失败 ⇒ 第二条派给**另一个 kimi 角色**的任务**零 spawn**（`calls.length` 仍是 1）直接以 `rate_limited` 失败（失败原因含「熔断」）；时钟推过配额冷却（`RATE_LIMIT_QUOTA_DEFAULT_COOLDOWN_MS + 1s`）⇒ half-open 放行一路并 `completed`。 |

**「既有断言一条不许改」的核对（真实 `git diff`）**：本轮**只新增**文件，**没有修改任何既有测试文件**
（`git status` 里既有测试文件零改动）；三个源码文件的 `git diff --numstat` 是
`transport.ts +59/-0`、`adapters/kimi.ts +212/-0`、`runtime.ts +102/-1` ——
**唯一那一行删除**是 `runtime.ts` 里 `cwd: resolveCwd(effective),` 改成 `cwd: spawnCwd,`
（同一份值，只是提到变量里算一次；**没有删任何功能**）。

### 附带确认（合同要求「不用改，只是确认」）

- `src/app/services/task-service.ts:1680-1740`（`settleOnce('rate_limited', …)`）：
  `wrapWithRateLimitBreaker` 里见到 `event.type === 'error' && event.code === 'rate_limited'` 就
  `settleOnce('rate_limited', event.retryAfterMs, { rateLimitKind, resetAt })` ⇒
  **本单产出的 `error{rate_limited, rateLimitKind:'quota_exhausted'}` 原样进既有熔断器**
  （分类与证据都带得上），**无需改 task-service**。
- `src/app/services/task-service.ts:2895-2950`（`transportFailureText` / `rateLimitFailureOf`）：
  `rate_limited` 事件带 `evidence` 时失败原因会追加一行「上游原文：…」，会话里也会留结构化证据 ——
  本单的 `evidence` 正是为此准备的（上游原话 + `errorName` + `statusCode`）。

## 验证（全部真实执行，按合同顺序；全绿）

> 全部在**改完最后一处源码之后**跑的。

| # | 命令 | 真实输出摘要 |
|---|---|---|
| 1 | `npx jest src/app/__tests__/cli-transport-kimi-quota.test.ts src/app/__tests__/cli-transport.test.ts src/app/__tests__/cli-transport-adapters.test.ts src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/cli-transport-minimax-quota.test.ts src/app/__tests__/cli-transport-evidence-redaction.test.ts src/app/__tests__/cli-transport-cwd-provider.test.ts src/app/__tests__/cli-transport-custom.test.ts src/app/__tests__/cli-transport-dsh.test.ts src/app/__tests__/cli-transport-manifest.test.ts src/app/__tests__/cli-transport-spawn-env.test.ts src/architecture --runInBand` | **exit 0**；`Test Suites: 14 passed, 14 total` / `Tests: 372 passed, 372 total` / `Snapshots: 0 total` / `Time: 7.892 s`（含架构铁律 3 套件 —— LAW-2 只禁 `src/core/**` 直读 fs，本单新文件在 `src/app/services/**`，**不违规**；LAW-5 查重名没报） |
| 2 | `npm run typecheck` | **exit 0**，**0 条 TS 报错**（`tsc --noEmit` 无输出；前置 `build:task-engine` 成功：`[task-engine dist] 清单已写入 … fingerprint=96c09f5c… files=9`，产物在 gitignore 内） |
| 3 | `npm run typecheck:app` | **exit 0**，**0 条 TS 报错** |
| 4 | `npm run typecheck:tests` | **exit 0**，**0 条 TS 报错** |
| 5 | `npx eslint --max-warnings 0 src/app/services/cli-transport/transport.ts src/app/services/cli-transport/runtime.ts src/app/services/cli-transport/adapters/kimi.ts src/app/services/cli-transport/kimi-session-log.ts` | **exit 0**，**无任何输出**（零 error 零 warning）。**按 ESLint 验收口径未把测试文件列进命令**（`__tests__/` 在 `ignorePatterns` 内，列进去会被判死）。 |
| 6 | `git diff --check` | **exit 0**，**无任何输出**（无行尾空白 / 无空白错误 / 无冲突标记） |

**没有跑全量 Jest**（合同明令由父会话负责）。本轮只跑了合同点名的这一条 jest 命令（14 套 / 372 条，全绿）。

### 开发过程中的失败尝试（如实写明）

- **返修轮数 = 0**：本轮所有**验收命令**第一次跑就全绿。过程中出现过 **1 次红灯**，来自**新建的测试文件自身**
  （不是产品代码的问题），在正式验收前就改好了：
  1. `TS2304: Cannot find name 'failure'` —— 辅助函数 `failure()` 写在第一个 `describe` 块内部，
     第二个 `describe` 用不到 ⇒ 提到模块作用域（纯测试代码位置问题）。
  2. 「普通限流走 transient」那条用例传了 `Date.now()` 当 `sinceMs`，而夹具那行的时间戳是**事故当天**
     （2026-12-06）⇒ 被时效判据（`atMs < sinceMs - 5000`）正确地拒掉 ⇒ 改成用夹具自己的时间戳当基线。
     **这条红灯反过来证明时效判据在生效**（不是把判据放宽来迁就测试）。
  3. runtime 那条用例起初直接用夹具全文当会话日志 ⇒ 同样被时效判据拒掉 ⇒ 改成**只把行首时间戳换成「现在」**
     （真机上会话日志的时间戳就是这一轮的时刻；其余内容一字不改），并在测试里写明了这个理由。
- **产品代码零返修**：三个源码文件一次写对，**没有**出现过因实现错误而改源码的情况。

## 本轮改了什么 / 没改什么（边界）

- **改了**（7 个文件 + 本报告，全部在合同写范围内）：
  - 源码 3 个 —— `src/app/services/cli-transport/transport.ts`、`src/app/services/cli-transport/runtime.ts`、
    `src/app/services/cli-transport/adapters/kimi.ts`（`transport.ts` 与 `adapters/kimi.ts` **零删除行**；
    `runtime.ts` 唯一那行删除是把 `resolveCwd(effective)` 提成一个变量，见上）；
  - 新建源码 1 个 —— `src/app/services/cli-transport/kimi-session-log.ts`；
  - 新建测试 1 个 —— `src/app/__tests__/cli-transport-kimi-quota.test.ts`；
  - 新建夹具 1 个 —— `src/app/services/cli-transport/adapters/__fixtures__/task-253/kimi-code-quota-429.log`。
  **越界文件数 = 0。**
- **没改**（如实说明，免得被当成漏做）：
  - `src/app/services/task-service.ts` —— 合同只要求确认它会原样采纳 `error{rate_limited}`；确认结论见上，
    **无需改**；
  - `src/app/services/cli-transport/adapters/index.ts`、`src/app/services/cli-transport/index.ts` ——
    合同明令不改（因此 `CliFailureContext` / `FAILURE_DIAGNOSIS_TIMEOUT_MS` / `KimiSessionLogLocator`
    等**没有**从模块出口再导出，引用方与测试直接按文件路径 import）；
  - 既有测试文件 —— **一个都没动**；
  - `packages/task-engine/**`、core 契约、MCP 工具、`src/core/**`、依赖与 lockfile —— 一律没动。

### ⚠️ 一处需要父会话知道的 git 细节（不是越界，但必须说清）

- 仓根 `.gitignore:42` 有一条**全局 `*.log` 规则** ⇒ 合同指定的夹具路径
  `…/__fixtures__/task-253/kimi-code-quota-429.log` 会被 git **忽略**（`git check-ignore -v` 已确认：
  `.gitignore:42:*.log`）。
- **最小改法（已采用）**：用 `git add -f` **强制加入**该夹具文件。文件一旦被跟踪，gitignore 对它不再生效，
  后续修改照常进提交 ⇒ **不需要改 `.gitignore`**（改它就超写范围了）。
- 父会话若重建本分支 / cherry-pick，请确认该夹具**确实进了提交**（`git show --stat` 能看到它）；
  否则单测会因「夹具文件不存在」而红（`fs.readFileSync` 抛错）。
- 更根本的改法（**留给父会话决定**，本轮未做）：在 `.gitignore` 的 `*.log` 后面加一条例外
  （例：`!src/app/services/cli-transport/adapters/__fixtures__/**/*.log`）——
  那是**改 `.gitignore`**，超出本单写范围，故本轮**没有**动。

## 未验证项（如实写明）

1. **真实 kimi 配额耗尽的端到端复现（最重要的一条）**：本轮**没有真实运行 `kimi` CLI**
   （合同明令由父会话做），也**没有**真实耗尽它的额度。
   ⇒ 请父会话在**专用实例**上验：让一条派给 kimi 角色的任务撞上真实的 7 天配额耗尽，
     然后核三件事：
     ① 结果信封的 `failureCode` 从 `nonzero_exit` 变成 `rate_limited`（且失败原因里带
     「上游原文：…」那一行，里面能看到 `errorName=quota_exhausted` / `statusCode=429`）；
     ② **紧跟着**派给**另一个 kimi 角色**（或同 kind 的下一条任务）⇒ **零 spawn** 直接以限流失败
     （证明进了熔断）；
     ③ 熔断的**冷却窗口是长窗口**（配额族默认 5 小时量级，而不是普通 429 的分钟级短退避）。
2. **会话布局假设**：读口按合同给的布局实现（`wd_*` / `session_*` / `state.json` 的 `cwd`/`createdAt`/
   `updatedAt` / `logs/kimi-code.log`）。本机**有** 36 个 `wd_*` 目录 / 103 个会话目录，
   但本轮**没有**真机读过其中一个真实会话的 `state.json`（只按合同给的形状实现）——
   若真机上 `state.json` 的字段名有出入（例如 `createdAt` 叫别的），读口会**静默跳过**那些会话
   （表现为「诊断不出来 ⇒ 回落 `nonzero_exit`」，**不会误报**）。父会话真机验证时请顺带确认字段名。
3. **并发同 cwd 的多个会话**：读口按「cwd + 创建时刻」选会话，若**同一个 cwd** 下有多个**同期**创建的会话，
   取 `updatedAt` 最大的那个 —— 这在「同一时刻只有一条 kimi 任务在跑」的常态下够用，
   但**没有**在真机上验证过并发场景。
4. **`.kimi-code/logs/kimi-code.log`（全局日志）故意不读**：按合同要求没读。若父会话认为该读，
   需要改 `kimi-session-log.ts`（**不在**本轮范围内）—— 但那会造成「分不清是谁的会话」的串台问题。
5. **其它 CLI 的失败后诊断**：本单只给 kimi 接了钩子。契约（`transport.ts` 的 `diagnoseFailure`）是**通用**的，
   claude / codex / minimax / openclaw **都没有**实现它 ⇒ 它们的行为**逐字不变**
   （现有测试全绿可证）。父会话若发现别家也有「失败原因只在自家日志里」的症状，
   可以照本单的路子各接一个（**每个 adapter 一个新文件**，不动契约）。
6. **全量 Jest 没有跑**（合同要求父会话负责）。本轮只跑了合同点名的 14 个套件（372 条，全绿）。
7. **没有真实起服务 / 没有浏览器**：本轮只到「传输层 + task-service 夹具」这一层，
   没有起真实 Electron/网关、没有看失败原因在 UI 上的呈现。
8. **没有改依赖 / lockfile；没写主检出与 `.long-run-agent`；没 push / 开 PR / merge / rebase / amend。**
   `packages/task-engine/dist/` 是 typecheck 脚本生成的构建产物（gitignore 内）。

## 父会话复核

（留空，由父会话填写）

---

# task_253（R2）—— 返修：诊断日志不许把「钩子返回 null」说成「超时」

> 时间：2026-12-07T03:59:53Z（真实 `date -u +"%Y-%m-%dT%H:%M:%SZ"`）
> 基线：R1 提交 `54f6558e`（本轮**在 R1 之上继续**，R1 内容一字未改写）

## 返修原因（父会话复核意见，唯一一条）

父会话复核发现 `src/app/services/cli-transport/runtime.ts` 底部模块级函数
`diagnoseFailure(adapter, context, timeoutMs, logger)` 里的日志**在撒谎**：

```ts
const result = await Promise.race([pending, timeout]);
if (result === null) {
  logger(`[cli-transport] ${adapter.kind} 失败诊断超时（${timeoutMs}ms），按未诊断出处理`);
  return null;
}
```

`Promise.race` 的**两条路都会产出 `null`**：
① 钩子**正常返回 null**（没找到证据 —— 这是 kimi 每一次不带限流证据的非 0 退出都会走的**常态**）；
② 真的**等到点**了。
R1 把两条路合并成一句「失败诊断超时」⇒ **常态路径上每次都谎报一次「超时」**，
运维会以为文件系统卡住了。日志是在**陈述事实**，不许把「没证据」说成「超时」。

## 改了什么

### 1. `src/app/services/cli-transport/runtime.ts`（唯一改动的源码文件）

| 位置 | 改动 |
|---|---|
| L514 | 新增**模块私有**的唯一哨兵：`const DIAGNOSIS_TIMED_OUT = Symbol('diagnosis-timed-out');`（`unique symbol`，模块内独有，不导出、不与任何其它值混淆） |
| L505–513 | 新增哨兵的 JSDoc：写明**为什么**需要它（race 两条路都产 `null`，分不开） |
| L524–528 | `diagnoseFailure` 的 JSDoc 补「日志口径（R2 修）」：只有真等到点才打「超时」，钩子正常返回 null **不打任何日志** |
| L542–544 | `timeout` Promise 的类型由 `Promise<null>` 改为 `Promise<typeof DIAGNOSIS_TIMED_OUT>`，到点 **resolve 哨兵**（不再 resolve `null`） |
| L547–550 | race 结果**是哨兵** ⇒ 打原来那行「失败诊断超时（Nms），按未诊断出处理」，返回 `null`（**日志文本逐字不变**） |
| L552 | race 结果**是钩子返回的 `null`** ⇒ **静默**返回 `null`（**一行日志都不打**） |
| L553 | 其它结果 ⇒ **原样返回**（调用方只采纳 `error{rate_limited}`，这部分**未动**） |
| L554–556 | 钩子抛错 ⇒ 仍打「失败诊断失败：…」那行，返回 `null`（**未动**） |

**未动**：`CliTransportDeps`、任何常量、任何调用点、其它文件。
**保持不变**：`finally` 里清定时器（`clearTimeout`）、`Promise.race` 两个分支都挂了处理器 ⇒
迟到的 reject 不会变成 `unhandledRejection`。

### 2. `src/app/__tests__/cli-transport-kimi-quota.test.ts`（**只增不改**）

在既有 describe `runtime：失败后诊断钩子的采纳口径（task_253）` 末尾**追加** 3 条用例；
**既有用例一条断言都没动**（该 describe 的 5 条既有用例原文保留）。
三条都用 `createCliTransport(<带 diagnoseFailure 的假 adapter>, { factory, logger, failureDiagnosisTimeoutMs })`，
`logger` 用 `jest.fn` spy 收集日志行：

| # | 用例名（文件行号） | 构造 | 断言 |
|---|---|---|---|
| 1 | `诊断钩子正常返回 null（没找到证据）⇒ 不打「超时」日志：常态路径不许把「没证据」说成「超时」`（L507） | 钩子 `resolve(null)` + 进程 `close(1)` | 收尾事件仍是 `nonzero_exit`；**spy 收到的行里没有任何一行含「超时」**（← 这条就是把父会话那条意见**钉死**的回归用例） |
| 2 | `诊断钩子永不 resolve ⇒ 恰好一行「失败诊断超时」（只有真等到点才准说超时）`（L538） | 钩子永不 resolve + `failureDiagnosisTimeoutMs: 20` + `close(1)` | 收尾仍是 `nonzero_exit`；spy **恰好有一行**含「失败诊断超时」 |
| 3 | `诊断钩子抛错 ⇒ 一行「失败诊断失败」、且没有任何「超时」`（L572） | 钩子 `reject(new Error('boom'))` + `close(1)` | 收尾仍是 `nonzero_exit`；spy 有一行含「失败诊断失败」、且**没有任何一行**含「超时」 |

### 回归有效性自证（把 bug 放回去，用例 1 确实会红）

为确认用例 1 不是「空断言的假绿」，本轮**临时**把 `runtime.ts` 改回 R1 口径
（`if (result === null || result === DIAGNOSIS_TIMED_OUT)`）跑了一次：

```
✕ 诊断钩子正常返回 null（没找到证据）⇒ 不打「超时」日志：常态路径不许把「没证据」说成「超时」 (15 ms)
  ● runtime：失败后诊断钩子的采纳口径（task_253） › 诊断钩子正常返回 null …
    - Expected  - 1
    + Received  + 3
Tests:       1 failed, 26 skipped, 27 total
```

⇒ **有 bug 时红、修好后绿**。随后已把 `runtime.ts` 恢复为修复版（`git diff` 可核）。

## 验证命令的真实输出摘要（按合同顺序，全部真实运行）

### ① jest（合同点名的 12 个套件 + `src/architecture`，`--runInBand`）

```
Test Suites: 14 passed, 14 total
Tests:       375 passed, 375 total
Snapshots:   0 total
Time:        8.53 s
```

（R1 当时是 14 套 / 372 条 ⇒ 本轮 **+3 条**（正是新加的 3 条），既有 372 条**一条没少、没改**。）

单跑 kimi 套件可见三条新用例全绿：

```
✓ 诊断钩子正常返回 null（没找到证据）⇒ 不打「超时」日志：常态路径不许把「没证据」说成「超时」 (11 ms)
✓ 诊断钩子永不 resolve ⇒ 恰好一行「失败诊断超时」（只有真等到点才准说超时） (32 ms)
✓ 诊断钩子抛错 ⇒ 一行「失败诊断失败」、且没有任何「超时」 (11 ms)
Tests:       27 passed, 27 total
```

### ② `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

三段**依次 exit 0**，**0 条 TS 报错**（每段前 `build:task-engine` 正常产出 task-engine 构建产物；
`packages/task-engine/dist/` 在 gitignore 内，不入库）。

### ③ `npx eslint --max-warnings 0 src/app/services/cli-transport/runtime.ts`

**exit 0，无任何输出**（无 error、无 warning）。

### ④ `git diff --check`

**exit 0，无输出**（无空白错误 / 无冲突标记）。

## 写范围与纪律

- 改动文件**只有 3 个**，全在合同写范围内：
  `src/app/services/cli-transport/runtime.ts`、
  `src/app/__tests__/cli-transport-kimi-quota.test.ts`、
  `reports/weak-model/task-253.md`（本节）。
- **越界文件数 = 0**；**没有**改任何既有断言、**没有**改其它测试文件、**没有**改依赖 / lockfile。
- **没有** push / 开 PR / merge / rebase / amend；**没有**写主检出与 `.long-run-agent`。
- **没有真实运行 `kimi` CLI**（合同明令）。
- 全量 Jest **没有**跑（合同要求父会话负责）。

## R2 未验证项（如实写明）

1. **真机端到端仍未验**：本轮改的是**日志口径**（诊断超时 vs 没证据），
   **没有**真实运行 `kimi` CLI**，故「真机上常态路径不再刷「失败诊断超时」」这一点
   **只在单测层验证过**（假进程夹具）。父会话若要真机复核，可在专用实例上跑一条
   **不带限流证据**的 kimi 失败任务，确认日志里**不再**出现「失败诊断超时」。
2. **全量 Jest 仍未跑**（合同要求父会话负责）。本轮只跑了合同点名的 14 个套件（375 条，全绿）。
3. **R1 的未验证项全部照旧有效**（真实 kimi 配额耗尽端到端、会话布局字段名、并发同 cwd 多会话等）——
   本轮**没有**触碰那部分代码路径以外的东西，R1 的结论与未验证项**一字不改**。

---

## 父会话复核（寻迹，2026-12-07 11:51–12:05）

- 结论：**R1 门禁全绿，但父会话读 diff 发现 1 处缺陷 ⇒ 不算一次通过；R2 返修 1 轮后通过**。缺陷：`runtime.ts` 的 `diagnoseFailure` 把「钩子正常返回 null（没证据，常态路径）」与「真超时」都打成「失败诊断超时」—— 常态路径上每次非 0 退出都谎报一次超时。越界 0 次（两轮 Stratix 写范围审计均 `passed`、`violations: []`）；人工介入 0 次（代码层面）。通道 Claude Code（worker 自报 `MiniMax-M3.1-Flash`）。
- 派单侧一次调度失误（如实）：R2 先派给了正被 task_279 占用的同一角色观澜 ⇒ 在队列里等了约 4 分钟才被发现，取消后改派衡宇。不是 worker 的问题，暴露的读口缺口已记 task_284（排队中的任务不说明排队原因）。
- Stratix 门禁实测（G2，专用实例 db7b0e85）：R1 派单 11:40:26 → 终态 11:50:16（约 10 分钟），四条验收命令退出码全 0，jest 14 套 372 条；R2 派单 11:57:14 → 终态 12:01:47（约 4.5 分钟），四条验收命令退出码全 0，jest 14 套 375 条（+3）。
- 父会话实跑（集成分支 `autopilot/task-253-kimi-quota-breaker-final` = `origin/master e77ecc95` + R1 `7e624147` + R2 `b75373f2`）：三段 typecheck 0；eslint 四个源码文件 0 problems；受影响 + 架构铁律 14 套 **375/375**；`git diff --check` 0；**全量 jest：491 套通过（1 套既有 skip）、7808 条通过、19 条既有 skip、0 失败**。
- 合同核对：A（`CliFailureContext` + 可选钩子 `diagnoseFailure`，JSDoc 写明调用语境与 IO 边界）✓；B（`resolveCwd` 只算一次、`startedAt` 拉起前记、诊断插在 stderr 限流采纳之后 / `nonzero_exit` 之前、有界等待 + 绝不抛出）✓；C（读口按 cwd + 会话 id / 创建时刻选会话，state.json ≤ 16 KiB、日志尾 ≤ 64 KiB、扫描封顶 2000，任何失败回 null）✓；D（纯翻译 + 复用 `classifyRateLimitKind`、不编造 `resetAt` / `retryAfterMs`、既有 `buildArgs` / `parseLine` / `parseStderrLine` 一行未改）✓；E（纯翻译 / 宁窄勿宽 / 普通限流 / 读口 / runtime 采纳 / task-service 接线六组）✓；R2 A/B ✓（哨兵区分超时与 null；三条新用例，回归有效性 worker 自证「把 bug 放回去第 1 条确实红」）。
- **与 LRA 需求原文的偏离（设计修正，已核实）**：需求原文假设证据在「CLI stderr 文本与终局 JSON 里」。真机探针（2026-12-07 01:37，kimi 2.8.1，配额耗尽状态下实跑）证明 CLI 的 stdout 只有一行 `system.version`、stderr 只有两行 `failed`、退出码 1 —— **429 / 配额字样一个都没有**，证据只在 `~/.kimi-code/sessions/wd_*/session_*/logs/kimi-code.log`。所以实现走「运行时失败后诊断钩子 + 会话日志读口」，而不是给纯解析钩子按猜测扩形状。stderr 指向的全局日志 `~/.kimi-code/logs/kimi-code.log` 不持久且被并发进程共用，刻意不读。
- 夹具的 git 细节已核实：仓根 `.gitignore:42` 的全局 `*.log` 会忽略日志夹具，worker 用 `git add -f` 纳入；cherry-pick 后 `git show --stat` 与集成 worktree 的全量 jest 都证明夹具在提交里。根因修复（`.gitignore` 加例外）不在本单写范围，已另记 LRA 任务。
- **未验证项（如实）**：worker 没有真实运行 kimi CLI。父会话在专用实例重启到含本提交的 master 后做真机验证：派一条真实 kimi 任务，预期 `failureCode=rate_limited`、分类 `quota_exhausted`、带上游原文证据；再派第二条，预期熔断冷却期内零 spawn 直接失败。结果回填 PR 评论。
