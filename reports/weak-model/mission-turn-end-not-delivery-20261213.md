```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797142763029_8/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797142763029_8
```

# mission_1796617749602_94 · 回合提前结束不算交付

## 1. 结论与取舍

- G2 已判 `verification_failed`，且 worker 无提交、无 `reports/` 文件、settle 只落下自动 WIP 时，任务 output 现在以 `回合提前结束：` 开头，任务级 `failureCode=turn_ended_without_delivery`。
- G2 / postMortem 的 `TaskDeliveryFailureCode` 与审计内容不改，仍为 `verification_failed`；只有结果信封顶层的任务级分类细化。
- 不实现自动重派、不实现自动 steer。新码与人话证据只负责让父会话可辨、可裁决；重派权仍属父会话。
- OpenClaw 的传输终止路径已经先等待 `chat.abort` 回执，再交 error 给 failed 收尾，无需补第二份中止逻辑。正常 `done` 后的 G2 失败不是传输终止路径；本单不伪造一次未发生的 `chat.abort`，详见第 5 节边界。

## 2. 检测条件落点

检测函数位于 `src/app/services/task-service.ts:4197-4208`，接线位于 `src/app/services/task-service.ts:4224-4243` 与 `src/app/services/task-service.ts:4304-4306`。

同时满足以下条件才改写 output：

1. `audit.status === 'failed'` 且 `audit.failureCode === 'verification_failed'`（`src/app/services/task-service.ts:4202`）。
2. G2 采集时 `audit.headCommit === audit.baseCommit`，证明 review 前没有 worker 提交；settle 后 `settlement.headCommit` 改变，证明本次收尾落了新提交（`src/app/services/task-service.ts:4203-4204`）。
3. `audit.changes` 没有任何 `reports/` 路径（`src/app/services/task-service.ts:4205`）。审计只给路径清单、不给新增/修改状态，因此这里宁窄勿宽：任何 `reports/` 路径都视为报告证据，不进入新分类。

满足后生成的首行是（`src/app/services/task-service.ts:4206-4207`）：

```text
回合提前结束：worker 无提交无报告，CLI 正常回执；headCommit=wipCommit=<settle 后提交>，交付审计为 verification_failed
```

原 `交付验证失败：…` 与工作区现场通知保留在后续行，前缀在 `manager.failTask` 前写入（`src/app/services/task-service.ts:4237-4243`、`:4264`），与零改动交付共用同一收尾路径。G2 审计对象没有被改写。

## 3. wipCommit 等式依据与必要修正

settle 的事实链：

- `src/app/services/task-workspace-lifecycle-node.ts:991-1015`：仅在有暂存改动时创建 `chore(stratix): WIP <taskId>` 提交。
- `src/app/services/task-workspace-lifecycle-node.ts:1028`：随后读取 `HEAD` 作为 settlement 的 `headCommit`。
- `src/app/services/task-result-node.ts:157-168`：结果信封读取同一个 `HEAD`；当提交主题恰为该自动 WIP 主题时，令 `wipCommit=headCommit`。
- `src/app/services/task-result-node.ts:373-378`：两个值一起进入信封 workspace 段；`:396-400` 只回填 G2 的最终 head，不改审计 failureCode。

**SPEC 中“worker 提交过时该等式必不成立”不能直接成立。** 若 worker 已提交，又留下未提交改动，settle 会在 worker 提交之上再落自动 WIP，最终仍有 `headCommit == wipCommit`。因此实现没有只靠这个等式判断“无 worker 提交”，而是额外要求 G2 时的 `audit.headCommit === audit.baseCommit`（`src/app/services/task-service.ts:4203-4204`）。反向用例明确覆盖“有 worker 提交，最终还有自动 WIP”（`src/app/__tests__/turn-ended-without-delivery.test.ts:173-181`），防止误分类。

## 4. 前缀表 diff 与穷尽消费点自查

前缀表 diff：

```diff
+export const TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE = 'turn_ended_without_delivery';
+export const TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX = '回合提前结束';
 ...
+[TURN_ENDED_WITHOUT_DELIVERY_FAILURE_PREFIX, TURN_ENDED_WITHOUT_DELIVERY_FAILURE_CODE],
```

落点为 `packages/task-engine/src/result.ts:165-167`、`:185-189`。新前缀与表内所有既有前缀互不为前缀；逐项钉子位于 `packages/task-engine/tests/result.test.ts:162-174`，追加现场通知后仍命中新码的钉子位于 `:150-160`。

消费点逐项核对：

- 结果信封顶层：`src/app/services/task-result-node.ts:362-369` 直接调用 `taskFailureCode(task)`，无码白名单，新码可流入 `failureCode`。
- G2 / postMortem：`src/app/services/task-result-node.ts:257-269` 原样投影审计码，`:397-403` 两段共用该投影；这里没有任务级码白名单，无需修改，本文件保持只读。
- worker 记录：`src/app/services/worker-record-service.ts:75-83` 透传信封码或以同一个 `taskFailureCode` 兜底；只有 `timeout` 的布尔统计分支，无穷尽 switch。
- worker 上下文：`src/app/services/worker-context-resolver.ts:152-156` 对任意非空码做文本投影。
- 编组处置：`packages/task-engine/src/mission-machine.ts:112-127` 仅把 `workspace_unavailable` / `zero_change` 特判为 `hold`，其余码走既有 `abort` 处置；新码未擅自加入 hold 名单。`src/app/services/task-service.ts:4390-4429` 复用这一判据，没有另一份任务码词表。
- 全仓搜索未发现任务级 `failureCode` 的穷尽 switch / 映射过滤。`TaskResultEnvelope.failureCode` 本身是 `string | null`（`packages/task-engine/src/result.ts:111-118`），不是封闭词表。
- 审计级 `TaskDeliveryFailureCode` 定义与 `delivery-gates.ts` 完全未动，满足 G2 词表不变合同。

## 5. OpenClaw 中止接线证据与验证边界

既有链路已经接通，本轮未改 `openclaw.ts` 或 `runtime.ts`：

1. `src/app/services/cli-transport/adapters/openclaw.ts:704-721`：网关形态成对提供 stop 钩子；`:707-718` 生成 `gateway call chat.abort`，参数为 `agent:<stopAgentId>:explicit:<sessionId>`。
2. `src/app/services/cli-transport/adapters/openclaw.ts:567-617`：解析中止回执；`:598-611` 只有退出码 0 且 `aborted:true` 才确认，非 0 一律不采信。
3. `src/app/services/cli-transport/runtime.ts:694-731`：取消、墙钟超时、idle、输出预算四条终止路径，在终局 error 之前等待 `stopRemoteRun`；没有独占会话时不误伤别人的会话，未确认则明确告警。
4. `src/app/services/task-service.ts:5125-5132`：task-service 收到这个终局 error 后才进入 `failTaskWithRescue`，因此“先中止、后 failed 收尾”的顺序成立。
5. 真进程回归 `src/app/__tests__/cli-transport-openclaw-stop.test.ts:850-879` 使用磁盘假 `openclaw` + 真实 `child_process`，逐项核对第二次调用确为同一 session 的 `chat.abort`，并确认主命令及后代进程均消失；`:883-914` 覆盖中止命令卡死时的有界 kill 与无残留进程。

正常 CLI `done` 后才发现的 G2 失败不经过 `terminateReason` 分支。此时正常回执代表 agent run 已结束，本单没有新增一次无回执依据的 abort，也不把它写成“已确认中止”。事故中 worker 自行留下的后台冒烟进程是否还会继续写 worktree，不能由既有 `chat.abort` 单测推出。

父会话若要做真机停写复验，可在 failed 落账时记录 `HEAD`、porcelain 状态与检查点时间戳，并在 +3/+10/+20 秒重复读取：三者均不变化，同时网关会话为 killed / 无在途 run，才可判定“收尾后无新增写入”。本任务边界禁止碰运行实例与 MCP，因此本轮没有伪报这项真机结果；现有证据是上述真进程假 CLI 测试，不是专用实例实测。

## 6. 用例证据

新增 `src/app/__tests__/turn-ended-without-delivery.test.ts`：

- 正向：无 worker 提交、只有自动 WIP、无报告、G2 verification_failed ⇒ output 人话前缀 + 任务级新码，审计码不变（`:153-171`）。
- 反向：有 worker 提交且最终还有 WIP ⇒ 既有 `verification_failed`（`:173-181`）。
- 反向：有 `reports/` 文件 ⇒ 既有 `verification_failed`（`:182-186`）。
- 反向：settle 未落 WIP ⇒ 既有 `verification_failed`（`:187-191`）。
- 反向：G2 为 `write_scope_violation` ⇒ 既有分类不动（`:192-196`）。
- 全绿交付：仍 completed，不进入新分类（`:211-229`）。

前缀、顺序安全与信封投影另有 `packages/task-engine/tests/result.test.ts:150-174`、`src/app/__tests__/task-result-envelope.test.ts:394-402` 钉子。

定向命令原始汇总：

```text
Test Suites: 4 passed, 4 total
Tests:       71 passed, 71 total
Snapshots:   0 total
Time:        20.053 s
Ran all test suites matching /packages\/task-engine\/tests\/result.test.ts|src\/app\/__tests__\/turn-ended-without-delivery.test.ts|src\/app\/__tests__\/task-result-envelope.test.ts|src\/app\/__tests__\/cli-transport-openclaw-stop.test.ts/i.
```

## 7. 合同验证原始输出

`npm run typecheck`：

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797142763029_8/worktree/packages/task-engine/dist/build-manifest.json fingerprint=eb8318c394543c063924627e068bd89d5baeae71ded03739668988b03d33fcb2 files=9
```

`npx jest --silent`（亲自全量运行，退出码 0；原始末尾汇总）：

```text
Test Suites: 1 skipped, 709 passed, 709 of 710 total
Tests:       19 skipped, 11626 passed, 11645 total
Snapshots:   1 passed, 1 total
Time:        196.21 s
```

`git diff --check`：退出码 0，无输出。

补充源码检查 `npx eslint --max-warnings 0 packages/task-engine/src/result.ts src/app/services/task-service.ts`：退出码 0，无输出。

## 8. 写范围自查

实际改动仅：

- `packages/task-engine/src/result.ts`
- `packages/task-engine/tests/result.test.ts`
- `src/app/services/task-service.ts`
- `src/app/__tests__/turn-ended-without-delivery.test.ts`（新增）
- `src/app/__tests__/task-result-envelope.test.ts`
- `reports/weak-model/mission-turn-end-not-delivery-20261213.md`（本报告）

`task-result-node.ts`、`task-result.ts`、`openclaw.ts` 均只读未改；`delivery-gates.ts`、mission-machine、workspace lifecycle、task-delivery、integration pipeline、worker-record、gateway、HUD、world、scripts、docs 均未改。未 push、未开 PR、未 merge，未写主检出或其它 worktree，未碰运行实例，未调用 MCP。typecheck 生成的 dist 文件没有进入 git 状态，无遗留测试产物需清理。

## 9. R2 收口记录（task_1797144792873_24）

开工实测：

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797144792873_24/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797144792873_24
```

R1 两次失败均源于派单合同把 `**` 通配符交给纯前缀匹配器及运行中补授权不覆盖首收尾，交付物本身无缺陷；R2 已按纯前缀合同复核，R1 单提交 `4d50a300` 恰含上述 6 文件，三件功能与报告完整，无需补码。

### 三道验证原始输出

`npm run typecheck`（退出码 0）：

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797144792873_24/worktree/packages/task-engine/dist/build-manifest.json fingerprint=eb8318c394543c063924627e068bd89d5baeae71ded03739668988b03d33fcb2 files=9
```

`npx jest --silent`（亲自全量运行，退出码 0；原始末尾汇总）：

```text
Test Suites: 1 skipped, 709 passed, 709 of 710 total
Tests:       19 skipped, 11626 passed, 11645 total
Snapshots:   1 passed, 1 total
Time:        177.136 s
```

`git diff --check`：退出码 0，无输出。

### 相对 R1 头的 diff 状态

验证前 `HEAD` 与 R1 头 `4d50a300` 完全一致，`git diff --exit-code 4d50a300..HEAD` 退出码 0、无输出，工作树干净。本节是 R2 唯一追加内容；相对 R1 头代码零改动，仅本报告新增「R2 收口记录」。未 push、未开 PR、未 merge，未写主检出或其它 worktree，未碰运行实例，未调用 MCP。
