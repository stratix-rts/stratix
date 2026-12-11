# HUD task.steer 执行环接线报告（mission_1797017966689_24 · R1 / task_1797021288691_11）

## 自报家门

- 角色：负暄（openclaw 通道 worker，绑定本地模型）
- 模型标识（本回合运行时注入值）：`newapi/qwen4-35b-a3b`
- `node -v`：`v23.11.1`（mise node@23.11.1，所有 jest / tsc 命令均前置该 PATH）
- pwd：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797021288691_11/worktree`
- 分支：`autopilot/hud-task-steer-wiring`（基线 master f84c3086）

## 做了什么

把 HUD / world-sync 的 `task.steer` 命令接到执行环：`createStratixService` 组合根构造
`createCoreRuntime` 时注入 `taskSteer` 端口，委托**同一个** `taskService.steerTask(taskId, instruction, by)`
（与 MCP 侧 `src/stratix-gateway/index.ts` 的 steerTask 闭包同纪律，不另写相位判定）。

### 注入点与重排点（file:line，改后行号）

- **重排点**：`src/stratix-gateway/service/stratix-service.ts:568`（「④前」段）—— 执行环**构造**
  （`createServiceTaskExecution`，原 ④ 段约 :615 起）逐字前移到 ② core runtime 构造之前。
  构造只是接线（无订阅、无副作用）；**启动**（`taskService.start()` / 开机交还 `requeueOnBoot` /
  调度泵）留在原 ④ 段（:743 起，`if (taskService)` :749），仍晚于 `runtime.start()` ——
  「执行环订阅总线 task.*，晚于 runtime 起否则漏事件」的既有顺序纪律不变。
- **端口闭包**：`src/stratix-gateway/service/stratix-service.ts:664-706` —— `taskSteerPort`：
  - `ok:true` 静默（续轮本身就是反馈）；
  - `ok:false` ⇒ 服务 logger warn 一行（带 code+message，对齐 `TaskSteerOutcome` 失败面）+
    `store.pushNotice`（warn 级、文案带拒因 code 与 message、`source: 'service/stratix-service'`、
    TTL 用 core 的 `NOTICE_TTL_MS`，形状照 `mission-report.ts:141` 既有惯例）—— 不吞成无声失败；
  - reject 分支只是兜底（steerTask 契约「失败面装进 code 不抛」，意外抛错不变成无人接的 rejection）；
  - `TaskSteerPort` 返回 void ⇒ 闭包内部 `void ....then(...)` 把 Promise 收尾。
- **注入点**：`src/stratix-gateway/service/stratix-service.ts:721` ——
  `...(taskSteerPort ? { taskSteer: taskSteerPort } : {})` 挂进 `createCoreRuntime` 选项。
  未配 `options.taskExecution` 的宿主 ⇒ `taskSteerPort === undefined` ⇒ 不挂这个键 ⇒ runtime 走
  `onUnhandled`（与 session.resume / pipeline.start 同一口径，不假装追加成功）。
- 配套小改：`options.taskExecution.dataDir / .persistTask` 两处读取改 `?.`（:784 / :794 附近）——
  ④ 段判据从 `options.taskExecution` 换成 `taskService` 后收窄穿不进去；`taskService` 非空 ⇔
  `options.taskExecution` 给了（同生同死），语义逐字不变。
- `src/app/main/main-entry.ts` **未动**（该进程没有执行环，端口缺席 → 未落地，正确）。

### 接线测试（`src/stratix-gateway/service/__tests__/task-execution.test.ts` 追加 1 个 describe、3 条用例）

describe「HUD task.steer 接线（mission_1797017966689_24 · R1）：组合根把 taskSteer 端口传给 core runtime」：

1. `带执行环：task.steer 经总线真达执行环 —— 当前轮 abort 收尾、续轮拉起、指令进续轮 prompt、全程 running`
   —— gated 脚本把两轮都钉在半路：经 core bus `emitCommand` 发 `task.steer` → 断言当前轮
   `aborted` 收尾、transport 第二轮被拉起、追加指令「改成往东」进续轮 prompt、追加期间任务状态
   `running`、续轮收尾后 `completed`（不新增状态词）。
2. `带执行环：对已终态任务发 task.steer ⇒ 收尾路径不炸（无 unhandled rejection），warn + Notice 可达`
   —— 对 completed 任务发 `task.steer`：进程级 `unhandledRejection` 监听断言 0 条；logger 收到
   `task.steer 未受理（not-running）` 一行；store Notice 里有 warn 级、带拒因 code 与来源的文案。
3. `不带执行环：task.steer 走 onUnhandled（不假装追加成功），任务状态纹丝不动`
   —— 无 taskExecution 的宿主：`onUnhandled` 收到 `{ channel: 'command', type: 'task.steer' }`，
   任务停在 `queued` 纹丝不动。

计数：本文件用例 21 → 24（追加 3）；`src/stratix-gateway/service` 全目录 267 条全过。

## 门禁逐条结论（全部在任务 worktree、Node 23.11.1 下自跑）

| 门禁 | 结论 |
| --- | --- |
| `npm run typecheck` | ✅ exit 0 |
| `npm run typecheck:app` | ✅ exit 0 |
| `npm run typecheck:tests` | ✅ exit 0 |
| `npx eslint src/stratix-gateway/service/stratix-service.ts --max-warnings 0` | ✅ exit 0（无输出） |
| `npx jest src/stratix-gateway/service --runInBand` | ✅ `Test Suites: 31 passed, 31 total / Tests: 267 passed, 267 total / Time: 17.318 s` |
| `npx jest src/architecture --runInBand` | ✅ `Test Suites: 5 passed, 5 total / Tests: 31 passed, 31 total / Time: 6.75 s` |
| `git diff --check` | ✅ 干净（exit 0） |

## 拿不准 / 如实说明

- 用例 a 走的是 **restart** 模式（脚本第一轮不吐 session 事件 ⇒ 无会话 id 台账 ⇒ 重发原合同+追加
  指令）；resume 模式（同会话续轮）在 `src/app/__tests__/task-service.test.ts` 的 S2 用例里已钉住，
  本单钉的是**组合根注入点**这一层，两层各管各的。
- 报告用日志在 `/tmp/hud-steer-wiring_2..7.log`（typecheck×3 / eslint / jest×2）。

## 结论

一句话：组合根把执行环的 `steerTask` 作为 `taskSteer` 端口注入 core runtime（构造前移、启动时序不变），
world-sync / HUD 入口的 `task.steer` 从「命令裁决超时 internal_error」变成真达执行环 —— 追加指令中止
当前轮后续一轮，全程 running；拒绝面 warn+Notice 可见；无执行环宿主照旧走 onUnhandled 不假装成功。
