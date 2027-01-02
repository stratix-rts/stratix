# 评估-优化自循环（task_186 / task_187 / task_209）

实现位置：`src/app/services/eval-optimize-loop.ts`。生产由 `service/boot.ts` 装配，worker 与 reviewer 复用同一套 CLI transport，但必须是不同 characterId。**会话策略（task_209 起不再"每次调用都是独立会话"）**：实现者首轮 `sessionId=null`，从 transport 的 `session` / `done.sessionId` 收集真实会话 id 存入该轮 `implementation.sessionId`；**同一 loop/task 的后续返修轮**把上一轮实现者会话 id 显式传入 `SpawnOptions.sessionId`（Claude `--resume` / Codex `resume` / Kimi `--session` 由各 transport 完成）；**跨 task/loop 一律新会话**（凭据只按 loop 内上一轮传递，不按 characterId 共享，无全局复用）。**reviewer 每轮都是独立会话**（`sessionId` 恒为 null），且不注入实现者上下文，保证独立复核。超轮次、超预算与合并确认由项目当前活跃 driver 决策，而不是默认等待人类。

## Worker 分层上下文与只读展开口（task_209；R2 起摘要事实由服务端水合）

启动时可传可选 `workerContext`，遵循「**id 由调用方给、事实由服务端水合**」：

- **调用方只提供**：可选 `projectGoal`（项目目标不在服务端）、`parentTask.taskId`（真实父 mission id）、`completedSiblings[].taskId`（真实兄弟任务 id）。调用方传入的 `title` / `contractSummary` / `deliverySummary` 等摘要字段**一律忽略、不透传**——伪造值进不了 loop state，也进不了实现者 prompt。
- **生产路由 `POST /api/tasks/:id/evaluation` 在启动前**经 `src/app/services/worker-context-resolver.ts`（可注入端口，生产由 `stratix-gateway/index.ts` 装配，复用既有 store 与 `TaskResultService`，不新增 MCP 工具）按真实 id 水合：
  - 父任务：读 core store 的真实 `MissionView`，取 title 与 MissionBrief 四段（需求/验收/交付/约束）生成有界合同摘要；
  - 兄弟：经 `TaskResultService.get(taskId)` 读真实结果信封，结合 task 记录生成有界交付摘要（status、改动文件、新增未跟踪、验证结果等结构化事实；不含 diff 全文/原始输出/思维链）。
- 只有真实 `status === 'completed'` 的兄弟可进入 `completedSiblings`。父 mission 缺失、兄弟缺失或未完成（running/failed/…）在启动前**显式拒绝（HTTP 400）**：不静默丢、不拿调用方摘要顶替，实现器不会启动。
- 水合产物交给 `eval-optimize-loop.start` 做唯一一次归一（白名单 + 逐层截断），持久化进 loop state，并只注入**实现者** prompt；reviewer 不注入。注入顺序固定：**角色人设 → 项目目标 → 父任务 → 已完成兄弟摘要 → 本子任务合同（即 `prompt` 原文，返修轮附带上轮差异）**。
- 未接水合口的路由收到带 `workerContext` 的调用返回 503（不静默丢上下文照跑）；不带 `workerContext` 的旧调用保持兼容。直接调用 loop 服务（不经 HTTP）的旧合同同样保持：仍可传完整摘要结构，由归一化白名单处理。

各层预算（超限截断并在原层标注 `[...已截断...]` / `[...已省略 N 个已完成兄弟任务...]`，不静默丢弃）：

| 层 | 上限 |
| --- | --- |
| `projectGoal` | 2000 字符 |
| `parentTask.title` / `parentTask.contractSummary` | 300 / 2000 字符 |
| 兄弟 `title` / `deliverySummary`（单个） | 300 / 2000 字符 |
| 已完成兄弟条数 / 摘要总长 | 5 条 / 8000 字符（超出记入 `omittedSiblings`） |
| 摘要层合计 | 20000 字符（本子任务合同与返修差异不在此预算内，各有既有限制） |

归一化只保留白名单字段（`taskId`/`title`/`contractSummary`/`deliverySummary`/`projectGoal`），原始思维链等未知字段不进 state 也不进 prompt。

**摘要与可展开的只读查询口必须同时存在**（渐进披露）。实现者 prompt 末尾列出既有 Stratix 只读 MCP 通道与真实 id（不是新写的工具）：

- 父任务全文：`stratix_mission_status {"missionId":"<父任务id>"}`
- 兄弟 diff/结果信封（workspace、changes、artifacts）：`stratix_task_result {"taskId":"<兄弟task id>"}`（逐个兄弟一条）
- 本任务结果信封（evaluation/artifacts/sessionLogPath，返修轮含上轮失败日志）：`stratix_task_result {"taskId":"<当前task id>"}`（返修轮必须出现）

某层没有父/兄弟时对应摘要段与展开口可省略；老持久化 state 缺 `workerContext` / `implementation.sessionId` 字段时按 null 兼容读取。

## 护栏

- 默认最多 **3 个实施轮次（含首轮）**，可用 `maxAttempts` 配置，上限 20。
- `timeoutMs` 是整个循环的统一硬 deadline，覆盖实施、真实验证、diff 和复核；下一轮拿到的是剩余时间，不是新超时。
- `maxOutputEvents` / `maxCostUnits` 跨轮累计。生产 CLI 直接计量 output events；cost units 留给能提供真实计量的适配器，不能用估算值冒充费用。
- 所有配置的验证命令必须按序真实执行且 `exitCode=0`。实现者的 `claimedCompleted` 只是审计字段；测试失败时 reviewer 的 `pass` 也会被降为 `rework`。
- reviewer 只能提交 `{decision, summary, differences}` JSON。身份不符、自由文本或坏结构都不会放行。
- rework 携带结构化差异、真实 stdout/stderr 和当前 diff（含未跟踪新文件内容），在原 `cwd + branch` 续作。
- 超轮次、超预算、合并进入 `needs_driver` 并由当前活跃 driver 决策：`continue` / `rework` / `abort` / `approve_merge`。继续或返修可追加轮次、输出预算、成本预算；只有合并确认点接受 `approve_merge`。
- 内置 `ui-copilot` 由常驻副驾会话返回严格 JSON 决策。外部 driver 可通过确认 API 提交同一契约；没有进程内自动通道时保持 `needs_driver`，不会冒名自动放行。
- 只有没有活跃 driver（包括任务没有 `instanceId`）时，这三类确认点才升级为 `needs_human`。deadline 与执行异常仍按安全护栏转人工；人可随时 halt 接管，但不是自循环的必经环节。
- 确认者身份必须匹配当前活跃 driver，且不能是实现者本人。`approve_merge` 只是授权事实；服务没有 merge/push/rebase/cleanup 端口，自循环仍不能自行合并。
- `halt(loopId)` / `haltForTask(taskId)` 会 abort 当前进程（包括内置副驾确认）并保留 worktree、已产出和 JSON 审计。

每次请求与决策都落在 `driverAction` / `confirmations` 和 `driver_confirmation_requested` / `driver_decided` 审计事件中。审计文件：`<dataDir>/eval-optimize-loops/<loopId>.json`。结果信封的 `evaluation` 字段投影同一状态；看板展示“待副驾确认”、确认者 id、决策、每轮验证、差异与共享预算。仅人工升级路径显示“待人工”。

## 确认回执里的预算段（副驾裁决后回什么）

副驾给出 continue / rework / abort / approve_merge 之后，回执必须能回答一件事：**这条自循环的预算还「可证明」吗**。
上游没报成本时引擎记成持久事实 `budget.costUnitsUnknown`（未知无法证明不超限；有 `maxCostUnits` 时走既有 `budget_exceeded` 待副驾路径，追加 `additionalCostUnits` 洗不白）。
回执据此**条件展开**一个标志键 —— 只在真发生过未知成本时才有：

| 键 | 出现条件 | 含义 |
| --- | --- | --- |
| `max_output_events` | 恒在 | 输出预算上限 |
| `used_output_events` | 恒在 | 已消耗输出预算 |
| `max_cost_units` | 恒在 | 成本预算上限（无上限时为 `null`） |
| `used_cost_units` | 恒在 | **已知**的那部分成本消耗 |
| `cost_units_unknown` | **仅当**这条自循环真发生过未知成本（`budget.costUnitsUnknown === true`） | 出现即表示「预算已不可证明」；此时 `used_cost_units` 只是已知部分，不能当总量读 |

**键集纪律**：从未发生过未知成本时，这个键**不存在** —— 不写 `false`、不写 `null`（老记录无此键按已知读，语义不变）。
既有的 max/used 四键的**顺序与数值逐字不变**，老消费者不受影响。

三个出口的同一事实（同一份 `state.budget`，没有第二份账）：

| 出口 | 位置 | 键名 |
| --- | --- | --- |
| MCP `stratix_eval_confirm` 成功回执 | `data.budget` | `cost_units_unknown`（snake_case，与该工具其余键同形） |
| HTTP `POST /api/tasks/:taskId/evaluation/confirmation` 回执 | `data.budget` | `costUnitsUnknown`（camelCase，随整份 next state 原样回，不由路由裁剪） |
| 任务结果信封 | `evaluation.budget` | `costUnitsUnknown`（整份 `state.budget` 投影，已含该可选事实） |


## 审批绑定 commit（审查改造① 第 1 片）

`approve_merge` 批的不是「当前现场」，而是**副驾被请求确认那一刻的被复核 commit**：被复核那一轮 attempt 的 `diff.headCommit`。它在三处可见：

- 确认请求：`driverAction.headCommit`；
- 确认记录：`confirmations[].headCommit`（老 version=1 审计没有该字段，读作 null；**null 不等于已绑定**）；
- 副驾证据：确认 prompt 的 `latest_attempt.head_commit`（与 `diff` 补丁并列）。

**什么时候失效**：决策时刻的现场 HEAD 与被复核 commit 不同（或副驾在请求体里声明的 `headCommit` 与被复核 commit 不同）⇒ 这次 `approve_merge` 被拒。

**失效后的行为**：

- 拒绝用结构化字段给：`code: 'approval_stale'`，带 `expectedCommit`（被复核 commit）与 `actualCommit`（决策时刻的实际 HEAD / 副驾声明的 commit）；HTTP 确认口返回 409 并带同样三个字段。
- **不落** `driver_decided` 审计、**不写** `confirmations`、**不置** `completed`；循环仍停在 `needs_driver`、确认点保留，之后可以再次请求确认。
- 其余决策种类与既有校验一个字不变；`driverConfirmer` 的确认点序列仍是 `['max_attempts:…', 'merge_confirmation:…']`，没有新增确认点类型。

**从严口径**：取不到当前 HEAD ⇒ 无法证明批准仍绑定被复核 commit ⇒ 拒绝，`code: 'approval_head_unavailable'`（`actualCommit: null`）；没有带 diff 的 attempt（绑定对象不可确定）⇒ `code: 'approval_review_commit_missing'`。绝不因为「读不到」而假装通过。

**当前 HEAD 的事实源**：复用既有 `diffReader` 端口（Node 侧实时 `git rev-parse HEAD`，与每轮 `attempt.diff.headCommit` 同一个口），不新建第二套真相、不落新状态、不 charge 预算。

确认请求体新增**可选** `headCommit`（副驾声明「我批的是哪个 commit」）：给了就必须是字符串，且必须等于被复核 commit；缺省不声明时绑定对象仍由服务端判定。既有校验与既有请求体形状不受影响。

## 引擎用例已入门禁（task_1797095573995_23）

引擎用例（`packages/task-engine/tests`）此前只在引擎包自己的 runner 里跑，**根 `npx jest` 与 CI 都不覆盖它** ——
改引擎时五条交付验收命令与全量 jest 一条都不会执行引擎自己的用例。现已收编：

- 根 `jest.config.js` 的 `roots` 追加 `packages/task-engine/tests`（根配置把 `@stratix-rts/task-engine` 映射到源码位，
  不是 dist）⇒ 全量 `npx jest`（含本循环的 `verificationCommands` 里任何一条全量 jest）与 CI 的引擎切片都覆盖引擎用例；
- CI（`.github/workflows/ci.yml`）另跑两条：`npx jest packages/task-engine --runInBand`（根配置，证明 roots 收编生效）
  与 `npm --prefix packages/task-engine run test`（引擎自带 runner，即派单合同要追加的那条显式命令）；
- **派单合同的推荐口径**：`verificationCommands` 固定追加一条 `npm --prefix packages/task-engine run test`
  —— 根 jest 覆盖的是「仓里有这些用例」，显式命令覆盖的是「**本次交付的这份 worktree 里**引擎用例真跑过」。

细节与取舍见 `docs/SAC-GATES.md` §二「引擎用例已入门禁」。

## HTTP

启动（taskId 必须已有结果记录，worktree 必须已经由调用方明确准备）。服务端从任务结果读取 `instanceId` 并定位项目活跃 driver，调用方不能伪造：

```http
POST /api/tasks/:taskId/evaluation
Content-Type: application/json

{
  "prompt": "修复实现直到真实测试通过",
  "implementerId": "worker-character",
  "reviewerId": "reviewer-character",
  "workspace": {
    "cwd": "/absolute/existing/worktree",
    "branch": "stratix/task_123",
    "baseCommit": "<base-commit>"
  },
  "verificationCommands": ["npm test -- --runInBand"],
  "maxAttempts": 3,
  "timeoutMs": 600000,
  "maxOutputEvents": 100,
  "workerContext": {
    "projectGoal": "项目目标的有界摘要（≤2000 字符，调用方提供）",
    "parentTask": {
      "taskId": "<真实父 mission id>"
    },
    "completedSiblings": [
      { "taskId": "<真实已完成兄弟任务 id>" }
    ]
  }
}
```

`workerContext` 可选；形状非法（非对象、字段类型错误、兄弟项缺 id、兄弟 id 超过 20 个）返回 400（带具体原因）。父任务/兄弟的 title 与摘要字段即使传入也会被服务端忽略——摘要事实只来自服务端水合（真实 `MissionView` + 真实 `TaskResultEnvelope`）；父 mission 缺失、兄弟缺失或兄弟未完成返回 400 且实现器不启动。不要 diff 全文、原始输出或思维链。

外部活跃 driver 提交确认（`driverId` 必须与当前活跃 driver 完全一致）：

```http
POST /api/tasks/:taskId/evaluation/confirmation
Content-Type: application/json

{
  "driverId": "external:openclaw",
  "decision": "continue",
  "summary": "失败差异可修，追加一轮与 20 条输出预算",
  "additionalAttempts": 1,
  "additionalOutputEvents": 20
}
```

一键停止（人类可选 override）：

```http
POST /api/tasks/:taskId/evaluation/halt
```

API 不隐式创建 worktree、不切分支、不合并主干。调用方应复用既有 task workspace/审批流程准备现场和处理最终合并。
