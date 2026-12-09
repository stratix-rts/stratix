# 设计前取证 · worker 追加指令并接管 steer · S0b（互斥 / 审计先例 / 六处登记）（mission_1796770596115_10 · task_1796799809850_21）

- 模型标识：newapi/qwen4-35b-a3b（运行时 Current model identity）
- 运行时：`node -v` → v23.11.1（`env PATH="$(mise where node@23.11.1)/bin:$PATH"` 前置）
- 工作目录：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796799809850_21/worktree`
- 分支：`autopilot/mission-steer-s0b`
- 基线提交：`a465a4b61f3a921276e0f74f17d5a9c44b9116f5`（= `origin/master` 同点，开工时零漂移：`git log origin/master..HEAD` 与反向均空）
- 行号口径：全部取自本 worktree 内 `grep -n` / `sed -n` 输出，基线即上述提交。

## 第 1 项：中止与在途控制请求的互斥（S2 照抄）

### 1.1 stopTask 与停止幂等表

- `stopTask(taskId, rawReason)` 入口：`src/app/services/task-service.ts:3406`（`const stopTask = async (taskId: string, rawReason: string): Promise<TaskStopOutcome> => {`）。
- 幂等表：`stopRequests` 定义于 `task-service.ts:3295`（`Map<string, { reason; at; previousStatus }>`）；上限 `MAX_STOP_RECORDS = 200` 于 `:3300`，超限淘汰最老一条（`:3303-3305`）。
- 受理写入：`recordStopRequest` 于 `:3302`（`stopRequests.set(taskId, ...)` 在 `:3307`）；幂等判定读取：`stopRequestOf` 于 `:3311`（`stopRequests.get(taskId) ?? null` 在 `:3314`）。
- 幂等重入点：`task-service.ts:3410-3411` —— 注释「① 幂等：已受理过的停止直接回（不再二次 abort / 不再二次 settle）」，`const accepted = stopRequestOf(taskId)`，命中即返回受理那一刻的 `previousStatus`。
- running 分支必须有本进程执行现场：`task-service.ts:3468`（`activeRuns.get(task.characterId)`），无现场拒 `no-active-run`（`:3472`），受理后 `active.controller.abort(reason)` 于 `:3479`。

### 1.2 审批链

- `awaitingTasks`（挂单表，`Map<string, AwaitingEntry>`）定义：`task-service.ts:1950`；写：`:2239`（挂起落表）、`:3095`；读：`:2224`（去重）、`:2688`、`:2718`、`:2760`、`:3445`、`:3624`、`:3641`。
- `continuingTasks`（续段去重闸，`Set<string>`）定义：`task-service.ts:1955`；读写：`:2759`（`has` 判重入）、`:2766`（`add`）、`:2771`（失败回滚 `delete`）。
- `releaseAwaitingHold` 定义：`task-service.ts:2717`（内部 `awaitingTasks.get/delete` 于 `:2718-2719`）。
- `resumeApprovedTask` 定义：`task-service.ts:2755`（注释「重复 / 并发批准只续发一次（continuingTasks 闸）」于 `:2752`；`:2760` 取挂单或恢复批准记录；`:2765` 删挂单）。
- 事件分支：`handleEvent` 内 `case 'task.approved'` 于 `task-service.ts:2676`（`:2679` 调 `resumeApprovedTask`）；`case 'task.failed'` 于 `:2681`（`:2688-2689` 若挂单中则 `releaseAwaitingHold`）。

### 1.3 运行中句柄

- `ActiveTaskRun` 接口（含 `controller: AbortController`）：`task-service.ts:1904-1908`。
- `activeRuns` 定义：`task-service.ts:1911`（**按 characterId 键控**，非 taskId；注释「运行中的那一条仍由 activeRuns 负责 abort 与现场保存」于 `:1902`）。
- `trackActiveRun` 定义：`task-service.ts:2914`；`new AbortController()` 于 `:2919`；`activeRuns.set` 于 `:2923`。
- `abort()` 调用点：`:3479`（stopTask 内）与 `:3628`（stopForAssignmentMove，`TASK_ASSIGNMENT_MOVE_STOP_REASON`）。

### 1.4 自循环（eval-optimize-loop）标识与 MCP 拒停

- 前缀常量：`TEAM_PLAN_EVALUATION_TASK_PREFIX = 'team-plan-evaluation:'` 于 `task-service.ts:1691`；`idempotencyKey` 字段于 `:316`（可选）。
- 服务内探测：`task.queued` 分支按前缀跳过入队 `task-service.ts:2659`；另有 `:2891`、`:3501`、`:3547` 按同一前缀过滤/拒绝。
- MCP 侧：`probeActiveEvaluation` 定义于 `src/stratix-gateway/mcp/tools/task.ts:790`（读 `host.taskResults.get(taskId)` 信封的 `evaluation?.status === 'running'`；读不到/读崩 = `unavailable` 不放行）；`taskCancelTool` handler 调用于 `task.ts:964`，`running` ⇒ 抛 `task_not_cancellable` 拒停于 `:965-972`，`unavailable` 且宿主有 `stopTask` ⇒ fail-closed 抛 `internal_error`（`:985` 起注释「读口不可用 ⇒ 无法确认 ⇒ 宁可不停止」）。

### 1.5 结论：有没有「同一时刻只允许一个在途控制请求」的锁？

**没有统一锁。** 现有互斥全是分域幂等闸，各管各的：

- 停止域：`stopRequests`（`:3295`）先受理后幂等重入返回原记录（`:3410-3411`）。
- 批准域：`continuingTasks`（`:1955`）Set 闸，重复/并发批准只续发一次（`:2759`）。
- 执行域：`activeRuns`（`:1911`）按 characterId 保证一角色一执行现场。

`steerTask` 该照抄的是 **stopTask 的「受理表 + 幂等重入」模式**（`stopRequests` / `recordStopRequest` / `stopRequestOf` 三件套，`:3295-3314`），外加 stopTask ⑤ 的 fail-closed 纪律（无本进程执行现场就如实拒，`:3468-3474`）；不需要也不应新建第二套全局锁。

## 第 2 项：审计落盘先例（steer.jsonl 该复用谁）

### 2.1 task-artifacts 现有文件的写入处

- `delivery.json`：auditPath 由 `src/app/services/task-workspace-lifecycle-node.ts:291` 拼出（`path.join(dataDir, 'task-artifacts', current.taskId, 'delivery.json')`）传给 `reviewDelivery`；**实际落盘**在 `src/app/services/task-delivery-node.ts:115` 与 `:199`（`await atomicWriteJson(input.auditPath, audit)`；`atomicWriteJson` 定义 `:79`，临时文件+rename 写于 `:82`）。
- `post-mortem.json`：auditPath 拼出于 `task-workspace-lifecycle-node.ts:321`；实际落盘同走 `task-delivery-node.ts:115/:199`（同一 `reviewDelivery` 执行器，注释「两条门禁只差 auditPath」于 lifecycle-node `:305-307`）。
- rescue 四件（`src/app/services/task-artifact-rescue-node.ts`）：`status.txt` `:89`、`session.log` `:92`、`commit.txt` `:102`、`workspace.diff` `:103`（同批还写 `uncommitted.diff` `:90`、`untracked.txt` `:91`；均为 `fs.writeFile(path.join(directory, ...))`）。

### 2.2 「往 jsonl 追加一行」的现成写法（两处）

- `src/app/services/persistence/atlas-copilot-audit-node.ts:24`：`fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'a' });`
- `src/app/services/persistence/gap-ledger-node.ts:72`：`fs.appendFileSync(filePath, serializeGapEvent(event), { encoding: 'utf8', flag: 'a' });`（文件名常量 `GAP_LEDGER_FILE_NAME = 'gap-ledger.jsonl'` 于 `:29`；同款写法另有 `requirement-gate-node.ts:62`，常量于 `:23`）。

### 2.3 TaskServiceDeps 与 dataDir

- `TaskServiceDeps` 接口定义于 `task-service.ts:1469`；**没有 dataDir 字段**（全文件 `dataDir` 仅出现 1 次，是 `:1581` 的注释提 `<dataDir>/rate-limit-breaker.json`，非 deps 成员）。
- 服务内落库出口是回调：`persistTask?` 于 `:1491`、`onTaskSettled?` 于 `:1497`（都收 `TaskPersistRecord`，走持久化层而非直接写文件）。
- 含义：`steer.jsonl` 若要在服务内落盘，要么照 audit/gap-ledger 先例做成独立 node 文件、dataDir 由组合根注入，要么给 deps 新增回调 —— 服务现状拿不到 dataDir。

## 第 3 项：六处登记的行号（S3 要逐处改）

- ① `src/core/types.ts`：HudCommand 联合定义起 `:1615`；`| { type: 'task.cancel'; taskId: string }` `:1979`；`task.approve` `:1987`；`task.reject` `:1994`。
- ② `src/core/runtime.ts`：`case 'task.cancel':` `:860`。
- ③ `src/architecture/command-parity-ledger.ts:44`：`{ command: 'task.cancel', status: 'COVERED', tool: 'stratix_task_cancel' },`；`docs/COMMAND-PARITY.md:54`：`| \`task.cancel\` | COVERED | \`stratix_task_cancel\` | — | — |`。
- ④ `src/stratix-gateway/mcp/server.ts`：import 行 `:25`（`import { taskAssignTool, taskCancelTool, ... } from './tools/task'`）；注册行 `:86`（`taskCancelTool, // §2.4`）；工具总数注释 `:54`（「缺省 = 全套二十七件工具」）与 `:68`（「工具面（二十七件，按清单位次注册」）。⚠️ 见「拿不准」。
- ⑤ `src/stratix-gateway/mcp/copilot.ts:26`：白名单条目 `'stratix_task_cancel',`。
- ⑥ `docs/MCP-SPEC.md`：抬头版本行 `:3`（「状态：第一期工具面冻结（**Spec v1.25**）」）；§2.4 标题行 `:406`（`### 2.4 \`stratix_task_cancel\``）；附录 A 总表起 `:2190`，task_cancel 相关错误码行 `:2210`（`invalid_arguments`）、`:2217`（`task_not_found`）、`:2218`（`task_not_cancellable`）、`:2220`（`driver_not_active`）、`:2228`（`internal_error`）；§5.5 版本演进表标题 `:1722`、表头 `:1726`、**第一行（现版本号）`:1728` = v1.25（2026-12-09）**。
- 附加 `src/stratix-gateway/mcp/tools/task.ts`：`taskCancelTool` 定义起始 `:847`（`export const taskCancelTool: ToolSpec = {`，name 行 `:848`）；`errors:` 数组起始 `:884`（含 `task_not_found` / `task_not_cancellable` / `driver_not_active` / `invalid_arguments` / `internal_error`）；`handler` 起始 `:892`；`probeActiveEvaluation` 定义 `:790`。

## 未核实 / 拿不准的

1. **工具总数注释与实际不一致（已核实为事实，非猜测）**：`server.ts:54`/`:68` 注释写「二十七件」，但注册表实际条目数 `grep -c "Tool,"` 数出 **31**，且 MCP-SPEC §5.5 各版本行的兼容性列也写「既有三十一件工具」。S3 加 steer 工具时这两处注释（:54、:68）必须一并改口，但「二十七」是笔误还是另有口径（如不含 governance 两件）未核实 —— 建议 S3 动手前数一遍注册数组再定文案。
2. `stopForAssignmentMove`（`task-service.ts:3623-3641` 一带）与 steer 的交互未深挖：它在 busy/active/awaiting 三态上循环等待（`:3641`），steerTask 若占用控制通道是否会被它排队挡住，未核实。
3. 未查 `src/core/runtime.ts` 里 `task.approve` / `task.reject` 的 case 行号（派单只点名 `task.cancel` 一处）；S3 如需对照可自行 grep。
