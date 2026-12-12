# 警觉单21：工作区创建失败前置拒绝 + 判瞬态不连带 cancel

- 任务：task_1797096446632_29（编组任务 mission_1797087400249_21）
- 角色：验枢（claude-code 通道）
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797096446632_29/worktree`
- 分支：`stratix/task_1797096446632_29`（基线 `0d410ae9`）

## 0. 事故背景（派单原文复述）

2026-12-12 22:5x 真机：assign 指定已存在分支 `--branch stratix/task_1797084819244_12`
（该分支被 R5 工作区占用）⇒ 受理成功建单，worker 未跑任何一步，工作区创建
`git worktree add -b` 即败（分支已存在），任务落 failed，并把 `mission_1797084794236_11`
连带打成 cancelled —— 而该编组下 R5 任务已完成、正待复核。

两类缺口：

- ① assign 不前置校验分支/工作区可用性（可零副作用拒绝）；
- ② 工作区创建相位（基础设施）失败被归为 worker failed 并连带 cancel 有已完成任务的编组。

## 1. 落地范围（file:line）

### ① 前置拒绝（assign 受理前，零副作用）

| 位置 | 作用 |
|------|------|
| `src/app/services/task-workspace-lifecycle-node.ts:188` | `BranchAvailabilityProbe`（探针结果形状：exists / worktreePath / occupiedByTaskId / reusable / reason） |
| `src/app/services/task-workspace-lifecycle-node.ts:219` | `probeBranchAvailability(...)` —— 真 git 只读探针（`rev-parse --verify refs/heads/<branch>` + `git worktree list --porcelain` + 工作区登记处） |
| `src/stratix-gateway/mcp/types.ts:485` | `McpHost.branchAvailability` 端口（可选；缺省 = 没挂探针的宿主行为逐字不变） |
| `src/stratix-gateway/mcp/types.ts:405` | `McpBranchAvailability`（MCP 面形状） |
| `src/stratix-gateway/mcp/context.ts:85` / `:335` | `createCoreMcpHost` 选项 → host 装配 |
| `src/stratix-gateway/mcp/tools/task.ts:683` | **拒绝点**：受理前校验；命中 ⇒ `invalid_arguments` + hint（换分支名 / 先回收占用）+ details（`reason=branch_unavailable`、branch、exists、reusable、occupiedByTaskId） |
| `src/stratix-gateway/index.ts:593` | 组合根接线：探针闭包（项目根用执行环同一把尺子 `booted.resolveDispatchRoot`；探针失败 ⇒ 放行并 warn 日志） |
| `src/stratix-gateway/index.ts:661` / `:708` | 公共 `/mcp` 与副驾 `/mcp/copilot` 两个 host 挂同一把尺子 |
| `src/stratix-gateway/service/boot.ts:324`（`BootedStratixService.resolveDispatchRoot`） | 把派发链的项目根解析口交出（执行环的 `cwdProvider` 就是它） |

**零副作用**：拒绝点落在 `dispatchCommand` **之前**（`tools/task.ts:683` 早于派单命令），
不建单、不派活、不动编组任务相位；幂等重放路径在更早处返回原回执，不受本段影响。

**缺省分支逐字不变**：只查**显式指定**的 `workspace.branch`；缺省走 `stratix/<task_id>`
（按任务号唯一生成，不会被占着）⇒ 本段整段跳过，探针都不会被调用。

**判据（可复用 worktree 的定义）**：`git worktree add -b <branch>` 在分支已存在时**必败**，
故拒绝面 = 「分支已存在 **且** 没有可复用的工作区」。本单把「可复用」定义为
「该分支上有一个**目录仍在**的 worktree，且工作区登记处里**没有 active 条目**持有它（无主 ⇒ 可回收重建）」
（`task-workspace-lifecycle-node.ts:224` 的 `reusable`）。命中可复用档 ⇒ 放行，
后续失败由 ② 的分类码兜住（任务落 failed、编组任务不被连带取消）。

### ② 相位归类（基础设施相位失败 ⇒ 不连带 cancel）

| 位置 | 作用 |
|------|------|
| `packages/task-engine/src/result.ts:122` | `WORKSPACE_UNAVAILABLE_FAILURE_CODE = 'workspace_unavailable'`（单一出处，三处引用同一份定义） |
| `packages/task-engine/src/result.ts:153` | 前缀表新增 `['隔离工作区创建失败', 'workspace_unavailable']` |
| `packages/task-engine/src/mission-machine.ts:104` | `MissionTaskFailureDisposition = 'abort' \| 'hold'` |
| `packages/task-engine/src/mission-machine.ts:112` | `HOLD_ON_TASK_FAILURE_CODES`（hold 名单；往后新增基础设施相位失败只改这一处） |
| `packages/task-engine/src/mission-machine.ts:121` | `missionDispositionForTaskFailure(failureCode)` —— 编组处置判据（唯一一份） |
| `src/app/services/task-service.ts:200` | 引入引擎的 `taskFailureCode` + `missionDispositionForTaskFailure` |
| `src/app/services/task-service.ts:1730` | 新端口 `onMissionInfrastructureFailure`（与 `onMissionSettled` 分开：那个口的语义是「终态 ⇒ 落相位」，这一档**不落任何相位**） |
| `src/app/services/task-service.ts:4307` | **分流点**：hold ⇒ 不调 `onMissionSettled`（⇒ 不中止编组任务）+ 调 `onMissionInfrastructureFailure` 留痕 + Notice 写明「不连带中止」 |
| `src/stratix-gateway/service/mission-report.ts:206` | `holdMissionForInfrastructureFailure(...)` —— 检查点 + Notice + warn 日志 + `infrastructure_failure` 结果 |
| `src/stratix-gateway/service/mission-report.ts:277` | `settleMissionFromTaskReport` 里的 hold 分支（failed + hold 分类码 ⇒ 不 cancel） |
| `src/stratix-gateway/service/mission-report.ts:162` | 回报落空留痕抽成共用 helper（两条路同一口径） |
| `src/stratix-gateway/service/stratix-service.ts:647` | service 组合根接线（hold 口 → mission-report 的 hold 分支 ⇒ 检查点写上编组任务） |
| `src/stratix-gateway/service/task-execution.ts:376` | 执行环把端口透传给 app 层 task-service |

**前缀注入点（app 侧）**：工作区创建失败写 output 的那一处已经带人话前缀 ——
`src/app/services/task-service.ts:3124`（拉取式认领路径）与 `:4802`（常规派发路径）
写的是 `隔离工作区创建失败：${describe(error)}`，与 `result.ts` 的前缀表逐字对齐 ⇒
分类码自动成立（`taskFailureCode` 认前缀即判）。

**相位词表不变**：任务照实落 `failed`；编组任务**不动**（留在原相位，可重派）——
`hold` 不是新相位，只是**不触发**那条 failed → cancelled 的转移。
检查点 / 审计写明「基础设施相位失败，不连带中止」。

**普通 worker 失败照旧 cancel**：`missionDispositionForTaskFailure` 对名单外的码一律 `abort`
（fail-closed：拼错的码 `workspace_unavailable_typo` 也是 abort），既有中止语义逐字不变。

## 2. 分类码与顺序安全论证

新增前缀：`隔离工作区创建失败` ⇒ 分类码 `workspace_unavailable`。

匹配锚定在串首且带「：」（`result.ts:165`：`output.startsWith(`${label}：`)`）。
两个前缀 L1、L2 能同时命中同一串，当且仅当 `L1 + '：'` 是 `L2 + '：'` 的前缀，
即 **L1 是 L2 的前缀**（L1 ≠ L2）。因此只要表内任一前缀不是另一的前缀，
表内**次序不影响判定结果**。

逐条核对既有 11 个前缀
（`写范围越界` / `交付验证失败` / `交付证据不完整` / `空闲超时` / `输出预算耗尽` /
`CLI 拉起失败` / `执行超时` / `CLI 异常退出` / `CLI 报错` / `重启中断` / `已中断`）：

- 新前缀 `隔离工作区创建失败` **不以**任何一个既有前缀开头（既有前缀里最长的
  `交付证据不完整` / `CLI 异常退出` 与它首字不同）；
- 任何一个既有前缀也**不以** `隔离工作区创建失败` 开头；
- 故新前缀与既有前缀**互不为前缀** ⇒ 安全加入，位置放在 `CLI 拉起失败` 之后、
  `执行超时` 之前纯属可读性（表内次序不影响判定）。

该论证已被单测钉住（`packages/task-engine/tests/result.test.ts`：
「keeps the workspace prefix order-safe against every other prefix」逐条断言互不为前缀，
并实证「既有前缀仍判各自的码」+「新前缀不被别的前缀抢走」）。

失败分类码不改相位：`taskFailureCode` 只产出**分类码**（`failureCode` 字段），
任务相位仍是既有词表里的 `failed`。

## 3. 测试清单

新增（4 个文件 / 20 条用例）：

| 文件 | 覆盖 |
|------|------|
| `packages/task-engine/tests/result.test.ts` | 新前缀 ⇒ `workspace_unavailable`；尾部追加不破坏判定；与既有前缀互不为前缀（顺序安全）；没带前缀仍是 `task_failed` |
| `packages/task-engine/tests/mission-machine.test.ts` | `workspace_unavailable` ⇒ `hold`；其余分类码 / `null` / 拼错码 ⇒ `abort`（防回归） |
| `src/stratix-gateway/mcp/__tests__/workspace-branch-precheck.test.ts` | ① 拒绝面：分支已存在+无可复用 worktree ⇒ `invalid_arguments` + 零副作用（不建单）；被在办任务占用 ⇒ 说清占用者；放行面：分支可用 ⇒ 照旧受理；缺省分支 ⇒ 不探；没挂探针 ⇒ 行为逐字不变；探针抛错 ⇒ 放行 |
| `src/stratix-gateway/service/__tests__/mission-report-workspace-failure.test.ts` | ② 工作区创建失败 ⇒ 不 cancelled（留在 running）+ 检查点 + Notice；普通 worker 失败 ⇒ 照旧 cancelled（防回归）；completed ⇒ awaiting_review；直接走 hold 口同口径；编组已不存在 ⇒ unknown_mission |
| `src/app/__tests__/task-workspace-failure-hold.test.ts` | app 侧：任务 failed + 分类码 `workspace_unavailable` + worker 一步没跑 + 编组任务留在 running + 基础设施失败端口收到 + Notice；防回归：普通失败仍 cancelled |
| `src/app/__tests__/task-workspace-branch-probe.test.ts` | 探针真 git：分支不存在 / 已存在无 worktree / 活 worktree 无主（可复用）/ 被在办任务占用（说清占用者）/ 探针只读（仓库状态不变） |

回归（受影响套件定向跑，全绿）：
`src/app/__tests__/task-service.test.ts`、`src/app/__tests__/task-workspace-lifecycle.test.ts`、
`src/stratix-gateway/mcp/__tests__/task.test.ts`、`src/stratix-gateway/mcp/__tests__/tool-contract.test.ts`、
`src/stratix-gateway/service/__tests__/mission-report.test.ts`、
`src/stratix-gateway/service/__tests__/mission-report-channel-transient.test.ts`。

门禁：
- `npm run typecheck` ⇒ **0 错**（含 `packages/task-engine` 的 cjs/esm/test 三套 tsconfig）；
- `npx jest`（仓内，roots = tests/ + src/）⇒ **0 失败**；
- `packages/task-engine` 自带 jest（`npx jest --config jest.config.cjs`）⇒ **0 失败**（117 条）。

## 4. 已知边界（照实写明，不藏）

1. **app（Electron）侧没有检查点，只有 Notice**：app 组合根是
   `src/app/main/main-entry.ts:2452`（`createTaskService`），它在**合同 forbidden** 里
   （`src/app 其它文件`），故本单没法给它接 `onMissionInfrastructureFailure`。
   结果：app 侧工作区创建失败时 —— 编组任务**照样不被连带取消**（分流在 task-service 里，
   不依赖组合根）、Notice 照发（写明「不连带中止」）、日志照留；
   缺的只是**编组任务上的那一行检查点**。谁拥有 main-entry.ts，补一行
   `onMissionInfrastructureFailure: (record) => holdMissionForInfrastructureFailure(...)` 即可补齐。
2. **工作区**恢复**失败**（`工作区恢复失败：…` / `工作区登记不一致…`）不在本单分类内：
   SPEC 的注入点是「工作区创建失败」，本单按该口径只覆盖创建相位。
   如需覆盖，要另立一个前缀（同样加进 `result.ts` 前缀表 + hold 名单）。
3. **探针 fail-open**：探不到（不是 git 仓库 / git 不在 / 探针抛错）⇒ 放行。
   理由：拒绝全部派单会把整条链路打死，而工作区创建失败的**后果**已被 ② 的分类码兜住
   （任务 failed、编组任务不被连带取消）。
4. **「可复用 worktree」档放行后仍会失败**：本单只做前置拒绝，不代做回收
   （回收是执行环的事，且改回收时机超出本单范围）⇒ 那一档失败时由 ② 兜底。
5. **本单不改熔断语义**（熔断前置拒绝是另一条单在管），也不动 `docs/`。

## 5. 结论

验收通过。
