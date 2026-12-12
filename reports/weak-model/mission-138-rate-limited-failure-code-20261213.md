```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797116320881_75/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1796618059911_138
```

# mission_1796618059911_138：上游限流结果信封 failureCode

## 结论

在 `packages/task-engine/src/result.ts:162` 的 `taskFailureCode` 失败文案前缀表新增 `['CLI 触发上游限流', 'rate_limited']`。三类限流失败来源（结构化限流 / stderr 配额行 / 熔断快速失败）共用这一实际前缀，因此结果信封的 `failureCode` 均提取为 `rate_limited`。

只改动运行期纯函数中的既有前缀表，没有新增类型；既有断言 0 改动。新增参数化用例位于 `packages/task-engine/tests/result.test.ts:164-171`。

## 前缀与读口证据

- `src/app/services/task-service.ts:486-495`：`ERROR_LABELS` 已有 `rate_limited: 'CLI 触发上游限流'`（实际前缀在 `:494`），展示层中文标签不缺，无需父会话补集成。
- `src/app/services/task-service.ts:1554-1556`：`taskErrorText` 以 `${ERROR_LABELS[code]}：${message}` 生成失败文案，前缀后使用中文冒号，与 `taskFailureCode` 的 `startsWith(`${label}：`)` 判据一致。
- `src/app/services/task-service.ts:5286-5300`：`transportFailureText` 对限流事件复用 `taskErrorText`；追加上游原文时只在首行之后增加 `上游原文` 行，不改变首行前缀。
- `src/app/services/task-result.ts:9-13`：failureCode 转发层只重导出 `@stratix/task-engine` 的 `taskFailureCode`，无需修改。
- `src/app/services/task-result-node.ts:356-363`：结果信封统一以 `failureCode: taskFailureCode(task)` 投影。
- `src/app/services/task-result-node.ts:411-415` 与 `:430-448`：单条 `get` 和批量 `list` 都调用同一个 `project`，唯一投影差别是 `includeGoalPrompt`，所以单条与批量视图的 `failureCode` 天然一致。
- `src/stratix-gateway/mcp/tools/task.ts:804-815`：`stratix_task_result` 直接返回 `taskResults(host).get(taskId)` 的结果信封。
- `src/stratix-gateway/api/routes/tasks.ts:182-198`：`GET /api/tasks/:id/result` 直接返回 `service.get(taskId)` 的结果信封。
- `src/stratix-gateway/service/mission-report.ts:43-46`、`:278-282`：编组任务回报读取同一个 `taskFailureCode`，没有另写人话前缀判据。
- `src/hud/panels/task-board.ts:749-753`：任务看板直接展示结果信封的 `result.failureCode`，无额外映射。
- `src/hud/__tests__/task-board-real-data.test.ts:116-138`：真实数据测试让 HTTP 路由与看板客户端使用同一个结果服务，并钉住批量与单条信封除 `goalPrompt` 外逐项一致。

## 改动 diff 摘要

```diff
--- a/packages/task-engine/src/result.ts
+++ b/packages/task-engine/src/result.ts
@@
     ['CLI 异常退出', 'nonzero_exit'],
     ['CLI 报错', 'cli_error'],
+    ['CLI 触发上游限流', 'rate_limited'],
```

`packages/task-engine/tests/result.test.ts` 仅追加一个 `it.each`，分别以「结构化限流」「stderr 配额行（含追加的上游原文行）」「熔断快速失败」三种失败文案断言 `rate_limited`。既有测试与既有断言均未修改。

## 验证原始输出

### 1. 定向 result 套件

命令：`npx jest packages/task-engine/tests/result.test.ts --silent`

```text
PASS packages/task-engine/tests/result.test.ts
  task result envelope
    ✓ keeps the complete envelope field shape (2 ms)
    ✓ extracts and sums existing pytest and generic counts without a Jest summary line
    ✓ treats the Jest Tests: summary line as the only source of test-case counts
    ✓ projects failed/skipped Jest summaries from the same Tests: line
    ✓ keeps the pending mapping on the Jest summary line (1 ms)
    ✓ prefers the last Jest Tests: summary when a log holds several runs
    ✓ does not add other occurrences in the log to the Jest summary counts
    ✓ falls back to generic counting when no Jest summary line carries counts
    ✓ does not coerce unsafe numeric matches into test counts (1 ms)
    ✓ keeps failure code and non-failure semantics stable
    ✓ maps the reconcile interrupt prefix to restart_interrupted and keeps the aborted pin (1 ms)
    ✓ maps zero-change delivery to zero_change, including appended artifact notices
    ✓ maps the workspace creation prefix to workspace_unavailable
    ✓ keeps the workspace prefix order-safe against every other prefix (1 ms)
    ✓ maps the 结构化限流 failure prefix to rate_limited
    ✓ maps the stderr 配额行 failure prefix to rate_limited
    ✓ maps the 熔断快速失败 failure prefix to rate_limited

Test Suites: 1 passed, 1 total
Tests:       17 passed, 17 total
Snapshots:   0 total
Time:        3.016 s
```

### 2. task-engine 包内全量

命令：`npx jest packages/task-engine --silent`

```text
PASS packages/task-engine/tests/task-machine.test.ts
  task machine
    ✓ creates the legacy queued shape and preserves optional dispatch fields (4 ms)
    ✓ runs queued -> running -> completed and summarizes output
    ✓ rejects illegal start and complete transitions without changing the reference (1 ms)
    ✓ allows fail from queued, running and awaiting approval, with a non-empty fallback
    ✓ only cancels queued work and never active work
    ✓ supports the existing approval loop and rejection archive (1 ms)
    ✓ rejects every action on all terminal states
    ✓ keeps summary and plan caps unchanged (1 ms)
    ✓ drops only settled history when making room
  task machine · pull claim (SAC A1)
    ✓ createQueuedTask carries the pull fields when given (legacy shape stays byte-identical) (1 ms)
    ✓ claim: queued → running, writes claim + pipeline + characterId in one transition
    ✓ claim without characterId keeps the placeholder characterId and omits claim.characterId
    ✓ claim is rejected unless queued (running / awaiting are someone else's)
    ✓ renewLease extends leaseUntil and keeps everything else
    ✓ renewLease is rejected without a claim and after expiry
    ✓ expireLease: phase stays running, marks expiredAt and bumps epoch; not before the deadline
    ✓ re-claim after an expired round keeps counting epoch and attempts upward

PASS packages/task-engine/tests/decomposition.test.ts
  decomposition contract validation
    ✓ keeps the declared bounds at two..six children (3 ms)
    ✓ accepts a valid two-child plan, preserving input order and normalizing fields (1 ms)
    ✓ accepts legal empty unitIds as a draft to assign (1 ms)
    ✓ accepts a six-child diamond DAG at the maximum
    ✓ rejects one and seven children with a structured count issue
    ✓ rejects any missing brief segment by name
    ✓ rejects empty and duplicate client keys without dropping the input
    ✓ rejects an empty title
    ✓ rejects unknown, self and duplicate dependencies
    ✓ rejects circular dependencies and names the cycle path (1 ms)
    ✓ collects all issues in one structured failure
  decomposition materialization
    ✓ materializes parentId, real dependsOn ids and the audit record (1 ms)
    ✓ keeps legal empty unitIds as draft children (1 ms)
    ✓ treats missing unitIds as an empty list (draft); inheriting the parent units is the caller job (core)
    ✓ lets child specs override priority and instance, otherwise inherits parent values
    ✓ does not mutate the parent or plan inputs (1 ms)
    ✓ rejects id mapping errors without producing a partial tree (1 ms)
    ✓ refuses terminal parents and repeated decomposition (1 ms)
    ✓ rejects an invalid plan instead of materializing it (1 ms)
    ✓ replays the materialized tree through the state machine and gates the parent
  parent aggregation gate
    ✓ keeps childless missions completable
    ✓ blocks while any same-instance child is not done and lists all offenders (1 ms)
    ✓ counts cancelled as incomplete, not done
    ✓ isolates children by instance and coalesces legacy scopes to the sandbox
  parent aggregation gate with decomposition record
    ✓ blocks while a materialized parent has a cross-instance record child running (1 ms)
    ✓ treats awaiting review as incomplete, not done
    ✓ counts cancelled record children as incomplete
    ✓ rejects when a declared record child is missing from the missions array (1 ms)
    ✓ keeps legacy instance isolation for parents without a decomposition record (1 ms)

PASS packages/task-engine/tests/mission-gate-dependency.test.ts
  门依赖的满足判据：只有 done 才算门通过
    ✓ 门依赖 cancelled（门被取消 / 问初交付验证失败派生）⇒ 不满足，带机器可读原因与门种类 (1 ms)
    ✓ 门依赖 awaiting_review / running / confirmed / pending ⇒ 一律不满足 (1 ms)
    ✓ 门依赖 done ⇒ 满足（门过了才放行下游），不带未满足原因
    ✓ 门那条不在名册里（被撤下 / 删了）⇒ 不满足，门没了不等于门过了 (1 ms)
    ✓ 普通依赖的判据一字不变：cancelled 依旧算满足（回归保护，防"为放行而改判定"）
    ✓ 普通依赖未满足时没有 reason 字段（门判据不外溢）
    ✓ 不传门信息参数 ⇒ 行为与旧口径逐字一致（cancelled 的门依赖依旧算满足）
    ✓ 普通依赖与门依赖混在一起：只卡门依赖那条 (1 ms)
  就绪队列：门没过的任务不进 ready
    ✓ 带门信息时，门没过的任务落在 blocked 而不是 ready

PASS packages/task-engine/tests/mission-machine.test.ts
  mission brief and state machine
    ✓ normalizes brief fields and omits an empty brief (1 ms)
    ✓ normalizes dependencies without changing the legacy limits (1 ms)
    ✓ walks draft -> pending -> confirmed -> running -> awaiting_review -> done
    ✓ settle moves running -> awaiting_review and only awaiting_review can be completed (1 ms)
    ✓ reopen moves awaiting_review -> running
    ✓ keeps reassignment, rejection and cancellation behavior unchanged
    ✓ rejects illegal transitions and all terminal actions by reference (1 ms)
    ✓ treats an equivalent assignment as unchanged
    ✓ bounds checkpoints and protects terminal history (1 ms)
  mission dependencies and instance isolation
    ✓ centralizes LRA completion aliases and cancelled dependency settlement
    ✓ resolves terminal, missing and self dependencies with the existing semantics
    ✓ does not resolve dependencies across instances and coalesces legacy rows to sandbox (1 ms)
    ✓ collects only newly unlocked dependents
  mission disposition on task failure
    ✓ holds the mission for workspace creation failures (infrastructure phase)
    ✓ holds the mission for zero-change delivery so it can be reassigned
    ✓ keeps the abort disposition for every other failure code (1 ms)

PASS packages/task-engine/tests/delivery-gates.test.ts
  G1 delivery contract
    ✓ normalizes directory slashes and verification commands (1 ms)
    ✓ rejects empty contracts and commands (6 ms)
    ✓ rejects invalid repo-relative path  (1 ms)
    ✓ rejects invalid repo-relative path .
    ✓ rejects invalid repo-relative path ../escape
    ✓ rejects invalid repo-relative path src/../escape
    ✓ rejects invalid repo-relative path /absolute
    ✓ rejects invalid repo-relative path C:/absolute
    ✓ rejects invalid repo-relative path src\escape
    ✓ rejects invalid repo-relative path .git
    ✓ rejects invalid repo-relative path src/.git/config
    ✓ rejects invalid repo-relative path src//file
    ✓ rejects invalid repo-relative path src/./file
  G2 allowedPaths supplement
    ✓ normalizes and incrementally merges paths without removing existing entries
    ✓ rejects an empty supplement and invalid paths before changing the contract
    ✓ does not let a supplement override forbidden paths
  G2 write scope audit
    ✓ allows exact files and descendants but not similar prefixes (1 ms)
    ✓ gives forbidden paths priority over allowed paths
    ✓ sorts and deduplicates every disallowed changed path

PASS packages/task-engine/tests/mission-queue.test.ts
  mission ready queue
    ✓ sorts ready work by priority, creation time and id while retaining blockages (1 ms)
    ✓ projects confirmed and running work against the WIP limit without mutating missions (1 ms)
    ✓ keeps awaiting_review out of the WIP count and out of the ready queue
    ✓ uses P2 and the default sandbox for legacy mission records

PASS packages/task-engine/tests/gate-consolidation.test.ts
  门禁收编：引擎用例已进常规验收门禁
    ✓ 根 jest 的 roots 收编了引擎用例目录（全量 npx jest 会跑到引擎用例） (134 ms)
    ✓ 根 jest 把 @stratix/task-engine 映射到源码位（根配置下引擎用例编真源码，不是 dist）
    ✓ CI 真跑引擎用例：根配置一条 + 引擎自带 runner 一条（后者即派单合同追加的验收命令）
    ✓ 引擎包自带 test 脚本（派单合同追加的验收命令有落点） (1 ms)

PASS packages/task-engine/tests/result.test.ts
  task result envelope
    ✓ keeps the complete envelope field shape (1 ms)
    ✓ extracts and sums existing pytest and generic counts without a Jest summary line (1 ms)
    ✓ treats the Jest Tests: summary line as the only source of test-case counts (1 ms)
    ✓ projects failed/skipped Jest summaries from the same Tests: line (1 ms)
    ✓ keeps the pending mapping on the Jest summary line
    ✓ prefers the last Jest Tests: summary when a log holds several runs
    ✓ does not add other occurrences in the log to the Jest summary counts
    ✓ falls back to generic counting when no Jest summary line carries counts
    ✓ does not coerce unsafe numeric matches into test counts (1 ms)
    ✓ keeps failure code and non-failure semantics stable (1 ms)
    ✓ maps the reconcile interrupt prefix to restart_interrupted and keeps the aborted pin
    ✓ maps zero-change delivery to zero_change, including appended artifact notices
    ✓ maps the workspace creation prefix to workspace_unavailable
    ✓ keeps the workspace prefix order-safe against every other prefix (1 ms)
    ✓ maps the 结构化限流 failure prefix to rate_limited
    ✓ maps the stderr 配额行 failure prefix to rate_limited (1 ms)
    ✓ maps the 熔断快速失败 failure prefix to rate_limited

PASS packages/task-engine/tests/goal-title.test.ts
  deriveGoalTitle
    ✓ 默认上限是 80 个码位 (1 ms)
    ✓ 第一条非空行在第一个句末标号之前截断（标号不保留） (1 ms)
    ✓ 行首结构记号被剥掉 (1 ms)
    ✓ 行首结构记号叠着数字记号时逐层剥掉
    ✓ 行首方括号全大写机器标记被剥掉
    ✓ 超长按码位截断并追加省略号
    ✓ 自定义上限同样按码位截断
    ✓ 需求全文是空串或纯空白时返回空串

Test Suites: 9 passed, 9 total
Tests:       126 passed, 126 total
Snapshots:   0 total
Time:        3.935 s
```

### 3. 架构铁律

命令：`npx jest src/architecture/__tests__/task-engine-boundary.test.ts --silent`

```text
PASS src/architecture/__tests__/task-engine-boundary.test.ts
  @stratix/task-engine architecture boundary
    ✓ contains no platform, DOM, IO or other Stratix layer dependency (43 ms)
    ✓ re-exports the same task and mission machine implementations (1 ms)
    ✓ reuses package delivery gates and result parsing in app compatibility exports (1 ms)

Test Suites: 1 passed, 1 total
Tests:       3 passed, 3 total
Snapshots:   0 total
Time:        2.95 s
```

### 4. 类型检查

命令：`npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797116320881_75/worktree/packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
```

### 5. diff 与写范围

命令：`git diff --check`

```text
（无输出，退出码 0）
```

命令：`git status --short`（报告写入前）

```text
 M packages/task-engine/src/result.ts
 M packages/task-engine/tests/result.test.ts
```

实现、包内测试与本报告均在合同写范围内；`src/app/**`、`src/hud/**`、`src/stratix-gateway/**` 均只读未改。未 push、未开 PR、未 merge，未调用或依赖 LRA 进程/CLI。
