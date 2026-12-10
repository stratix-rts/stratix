# task_264（R1）—— 熔断可观测性：日志接通 + 只读清单 + HTTP 读口（弱模型工程托底验证报告）

## 执行事实

- 任务：`task_264（R1）` —— 给**限流熔断（breaker）**补可观测性三件套：
  1. **日志接通**：service 侧把真实 logger 交给 task-service，熔断的「结算 / 快速失败」两行结构化日志出得来；
  2. **只读清单**：熔断器暴露 `list()`（已建通道 + 每条通道上有谁）与 `quotaGroups()`（分组回显）；
  3. **HTTP 只读读口**：`GET /api/rate-limit/channels` 把熔断状态摊平成 JSON。
- 实际模型 / Harness：**MiniMax-M3.1-Flash**（Claude Code worker 会话）。
  依据：会话环境自报 `ANTHROPIC_MODEL=MiniMax-M3.1-Flash`、
  `ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic`（API 层未另做独立探测，
  未从响应体里回读模型标识 —— 如需以回读为准，请父会话复核时另取）。
- **返修轮数 = 0**（本 worker **未收到任何合同返修**；本轮实现过程中没有出现红灯 ——
  三个新测试文件都是**先写完再跑**，第一次跑即绿；下面「验证」段是真实输出）。
- **一次通过率：待父会话复核**（本 worker 不预写结论）。worker 侧事实：合同要求的 5 条验收命令
  本轮实跑**全绿**（真实输出见「验证」段），但最终判定归父会话。
- **写范围外改动文件数 = 0**。提交前 `git status` 实测：
  ```
   M src/app/services/task-service.ts                     （合同授权）
   M src/stratix-gateway/index.ts                          （合同授权）
   M src/stratix-gateway/service/stratix-service.ts        （合同授权）
   M src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts （合同授权：既有测试文件）
  ?? src/app/__tests__/rate-limit-observability.test.ts     （合同授权：新测试文件）
  ?? src/stratix-gateway/api/routes/rate-limit.ts          （合同授权：新路由文件）
  ?? src/stratix-gateway/api/routes/__tests__/rate-limit.test.ts （合同授权：新测试文件）
  ?? reports/weak-model/task-264.md                         （合同授权：本报告）
  ```
  （`git status` 里**没有**任何其它文件；`packages/task-engine/dist` 由 typecheck 脚本生成，属 gitignore，
  未进状态表。）
- 工作位置（本轮 worktree，**未 push、未开 PR、未 merge、未 rebase、未 amend、未写主检出**、
  未碰 `.long-run-agent`）：
  `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796581599615_4/worktree`，
  分支 `autopilot/task-264-breaker-observability`，基线 commit `19caefab`。
- 提交：本轮**一个** commit（message 含 `task_264`；哈希见 `git log --oneline -1`）。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T18:57:53Z`
  （本机 `date`：`2026年 12月 07日 星期一 02:57:55 CST`）。
- 纪律项：未改依赖 / 未改 lockfile；未改 `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`；
  未跑全量 Jest（父会话负责）。

## 根因（本单要修的洞）

- 现象：熔断（上游限流后封住一条**通道**）发生时的现场**看不见** ——
  `[task-service] 限流配额分组：…` 这类行在 service 进程里**一条都出不来**。
- 根因（接线断在组合根，不在 task-service）：
  - `src/stratix-gateway/service/task-execution.ts` 的 `createServiceTaskExecution` **已经**把
    `deps.logger` 透传给 `createTaskService`（`ServiceTaskExecutionPorts` 也已含 `logger`）—— 这一段不用改；
  - 断点在 `src/stratix-gateway/service/stratix-service.ts`：
    `createServiceTaskExecution({ ...options.taskExecution, ... })` **没有把 logger 放进去**，
    而 `boot.ts` 只在 `createStratixService` 的**顶层**传了 `logger` ⇒
    task-service 拿到的 `deps.logger` 是 `undefined` ⇒ 缺省静默 ⇒ 熔断现场永远看不见。
- 另一半洞：熔断器**只有单条查询**（`stateOf(kind)`），没有「现在一共几条通道、每条上是谁」的清单，
  也没有对外的读口 —— 排障时只能翻日志猜。

## 本轮改动（写范围）

| 文件 | 改动 |
|---|---|
| `src/app/services/task-service.ts` | ① 新增 `RateLimitChannelSummary` / `TaskRateLimitSnapshot` 两个只读形状；② `RateLimitBreaker` 接口新增 `list()` 与 `quotaGroups()`，`createRateLimitBreaker` 实现（清单**懒建**、按通道键排序、分组回显）；③ `TaskService` 接口新增 `rateLimitSnapshot()`，`createTaskService` 实现（**只投影既有熔断器**，不存第二份状态）；④ `wrapWithRateLimitBreaker` 补两条结构化日志（结算 / 快速失败），并带上 `任务=<taskId>`；⑤ 熔断闸改为**每次派发现包**（被缓存的仍是**真实** transport），以便日志能指名是哪条任务 |
| `src/stratix-gateway/service/stratix-service.ts` | 把 service 的**真实** logger 交给执行环：`logger: options.taskExecution.logger ?? options.logger`（缺省仍静默 ⇒ Electron 渲染侧行为逐字不变） |
| `src/stratix-gateway/api/routes/rate-limit.ts`（新） | `createRateLimitRoutes({ taskService })`：`GET /channels` 返回 `{ now, quotaGroups, channels }`；服务未附着 ⇒ 503 `{ success:false, error, code:'unavailable' }`；**只有读口，没有写端点** |
| `src/stratix-gateway/index.ts` | 挂载 `app.use('/api/rate-limit', createRateLimitRoutes({ taskService: service.taskService }))`（未附着 ⇒ 恒 503） |
| `src/app/__tests__/rate-limit-observability.test.ts`（新） | **9 条**用例：清单（空 / 分组 / 未分组 / 懒建）、`quotaGroups()` 回显、两条观测日志、快照形状 |
| `src/stratix-gateway/api/routes/__tests__/rate-limit.test.ts`（新） | **4 条**用例：未附着 503、已附着 200 + 形状、无通道 = `[]`、`lastKind` 缺省 null |
| `src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts` | **只新增 1 条**用例（既有 6 条用例**一个字都没改**）：env 设了配额分组 ⇒ boot 打出那行分组日志 |

### 合同里**授权但本轮没改**的文件（如实说明，不是漏做）

- `src/stratix-gateway/service/task-execution.ts`：`createServiceTaskExecution` **本来就**把 `deps.logger`
  透传给 `createTaskService`，且 `ServiceTaskExecutionPorts` 已含 `logger` ⇒ 无需改动（改了反而是噪音）。
- `src/stratix-gateway/service/boot.ts`：`boot.ts` 已把 `logger` 传给 `createStratixService` 的顶层；
  断点在组合根那一层 ⇒ 修在 `stratix-service.ts` 才是**统一入口**（一处修好，所有走 `createStratixService`
  的宿主都通），boot.ts 无需改。
- `src/app/__tests__/cli-transport-rate-limit.test.ts`：既有 harness 无需改即可继续绿
  （第 1 条验收命令实跑 181 条全绿即证据）⇒ 没有为「看起来有改动」而改动。

### 关键口径（逐条落实）

1. **懒建语义**：`list()` 直接遍历熔断器内部**已建通道**的表，**不**遍历所有 kind
   —— 否则「清单里有几条」就变成假话。没建过的通道 ⇒ `channels: []`（如实不编造）。
2. **一条通道 = 一组 kind**（task_260 的配额分组）：清单项带 `kinds`
   （分组时是整组，未分组时是 `[key]` 本身），否则读口说不清「封的是哪几条路」。
3. **冷却毫秒不编 0**：结算日志的「冷却」取**熔断器此刻的真实冷却剩余**
   （`cooldownUntil - now`，用熔断器**自己的**时钟 —— 注入时钟的单测里也不会算出假数）；
   取不到（没开闸 / 迟到终态被换代保护丢弃）⇒ 写 `unknown`，**绝不写 0**。
4. **快照只投影**：`rateLimitSnapshot()` = 分组回显（配置）+ 通道投影（既有熔断器）+ 读这一刻的时刻；
   **没有第二份状态**。HTTP 层的 `remainingMs = max(0, cooldownUntil - now)` 与快照 `now` 同一时钟口径。
5. **只读**：`/api/rate-limit` 下**只有** `GET /channels`；服务未附着 ⇒ 503（如实说没接，
   不返回空列表冒充「一切正常」）。
6. **Electron 渲染侧保持静默**：`main-entry.ts` 侧**一个字没改**（它不接 logger ⇒ 缺省静默）。
   观测日志只在 `deps.logger` 存在时才有（单测「没接 logger ⇒ 一行不打」锁住这条）。

## 验证（真实输出）

全部在 worktree 内实跑，顺序与合同一致：

1. `npx jest src/app/__tests__/rate-limit-observability.test.ts src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/cli-transport-minimax-quota.test.ts src/app/__tests__/task-service.test.ts --runInBand`
   ⇒ **退出码 0**；`Test Suites: 4 passed, 4 total` / `Tests: 181 passed, 181 total`（含新增 9 条，全绿）。
2. `npx jest src/stratix-gateway --runInBand`
   ⇒ **退出码 0**；`Test Suites: 50 passed, 50 total` / `Tests: 546 passed, 546 total`
   （含新增路由 4 条 + boot 1 条）。
3. `npm run typecheck` ⇒ **退出码 0**；`npm run typecheck:app` ⇒ **退出码 0**；
   `npm run typecheck:tests` ⇒ **退出码 0**（三条的输出里只有 `build:task-engine` 的构建日志，**无 TS 报错**）。
4. `npx eslint --max-warnings 0 src/app/services/task-service.ts src/stratix-gateway/service/stratix-service.ts src/stratix-gateway/api/routes/rate-limit.ts src/stratix-gateway/index.ts`
   ⇒ **退出码 0**，输出 0 字节（无告警）。
   （按仓库纪律，验收命令**不列** `__tests__/` 下的文件 —— eslint 的 `ignorePatterns` 会把它们判死。）
5. `git diff --check` ⇒ **退出码 0**，输出 0 字节（无空白问题）。

**未跑**：全量 Jest（合同要求不跑，父会话负责）。

## 未验证 / 交给父会话的项（如实列出）

1. **专用实例重启后的 journal 实证**：本轮只验到「service 进程里那行分组日志能出得来」
   （`default-sandbox-boot.test.ts` 新增用例：env 设了分组 ⇒ boot 打出
   `[task-service] 限流配额分组：claude-code+minimax（共用熔断）`）。
   **重启后 journal 里的落盘证据**需要父会话在专用实例上取（本 worker 无该实例）。
2. **读口（`/api/rate-limit/channels`）的真机证据**：本轮验到路由层（未附着 503 / 已附着 200 / 形状 /
   `lastKind` null / `remainingMs` 不为负），**真实进程里带真实熔断状态的响应**由父会话在专用实例上取。
3. **熔断「结算 / 快速失败」两行在真实 429 场景下的日志**：本轮是**注入事件**（可控时钟、单测夹具）验的
   格式与取值；真机 429 触发的现场行由父会话复核。
4. **一次通过率**：待父会话复核（本 worker 不预写结论）。

## 父会话复核（寻迹，2026-12-07）

- 结论：**一次通过 = 是**；返修轮数 0；越界 0；人工介入 0。
- 逐文件看 diff：4 个源码文件（`task-service.ts`、`stratix-service.ts`、`routes/rate-limit.ts`、`gateway/index.ts`）+ 2 个新测试文件 + `default-sandbox-boot.test.ts`（只增 1 条用例）+ 本报告，共 8 个文件，全部在授权写范围内；`task-execution.ts` / `boot.ts` 合同授权但未改，报告如实说明了原因（断点只在组合根 `createStratixService`）。
- 合同逐条核对：
  - 日志接通：`logger: options.taskExecution.logger ?? options.logger` 交给执行环；渲染进程侧（不接 logger）缺省静默不变（单测「没接 logger ⇒ 一行不打」锁住）。
  - 两条结构化日志：冷却毫秒用熔断器**自己的时钟**（`breakerOptions.now ?? Date.now`，与 `createRateLimitBreaker` 内部同源）换算，取不到写 `unknown`，不编 0。
  - `list()` 懒建语义：只遍历已建通道表，不为列清单把没碰过的 kind 建出来；分组通道带整组 `kinds`；按键排序。
  - 读口只读：`/api/rate-limit` 下只有 `GET /channels`；未附着 ⇒ 503 `unavailable`；`remainingMs = max(0, cooldownUntil - now)`。
  - 闸改为每次派发现包：熔断状态在 breaker 上（按通道共享），被缓存的仍是真实 transport ⇒ 熔断语义不变。
- 父会话实跑（集成分支 `autopilot/task-264-breaker-observability-final` = `origin/master 19caefab` + `f301112a`，ff 无冲突，干净检出、无素材符号链接）：
  - 定向 6 个测试文件 `--runInBand`：**6 suites / 192 tests passed**；
  - `npx jest src/stratix-gateway --runInBand`：**50 suites / 546 tests passed**；
  - `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`：三条 rc=0；eslint（4 个源码文件）rc=0；`git diff --check` rc=0；
  - 全量 Jest（并行）：**484 suites passed / 1 skipped（485），7486 tests passed / 19 skipped / 0 failed**，86.6s。
- 观察项（不阻塞，不在本单范围）：并发的两条任务同通道先后 429 时，迟到的那个 `settle` 会被换代保护丢弃，但结算日志仍会写出通道此刻的剩余冷却 —— 数值是真的，只是「这行日志对应的那次结算没有生效」读不出来；`settle` 目前返回 void，若要区分需要让它回报 applied / dropped。
- 真机证据（合并后重启专用实例的 journal 分组日志行、读口响应、真实 429 的结算行）：回填在 PR 描述。
