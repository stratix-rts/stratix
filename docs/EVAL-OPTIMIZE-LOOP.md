# 评估-优化自循环（task_186 / task_187 / task_209）

实现位置：`src/app/services/eval-optimize-loop.ts`。生产由 `service/boot.ts` 装配，worker 与 reviewer 复用同一套 CLI transport，但必须是不同 characterId。**会话策略（task_209 起不再"每次调用都是独立会话"）**：实现者首轮 `sessionId=null`，从 transport 的 `session` / `done.sessionId` 收集真实会话 id 存入该轮 `implementation.sessionId`；**同一 loop/task 的后续返修轮**把上一轮实现者会话 id 显式传入 `SpawnOptions.sessionId`（Claude `--resume` / Codex `resume` / Kimi `--session` 由各 transport 完成）；**跨 task/loop 一律新会话**（凭据只按 loop 内上一轮传递，不按 characterId 共享，无全局复用）。**reviewer 每轮都是独立会话**（`sessionId` 恒为 null），且不注入实现者上下文，保证独立复核。超轮次、超预算与合并确认由项目当前活跃 driver 决策，而不是默认等待人类。

## Worker 分层上下文与只读展开口（task_209）

启动时可传可选 `workerContext`，经 `src/app/services/worker-context.ts` 归一（坏形状在路由层 400 / `start` 时抛错）后持久化进 loop state，并只注入**实现者** prompt。注入顺序固定：**角色人设 → 项目目标 → 父任务 → 已完成兄弟摘要 → 本子任务合同（即 `prompt` 原文，返修轮附带上轮差异）**。

各层预算（超限截断并在原层标注 `[...已截断...]` / `[...已省略 N 个已完成兄弟任务...]`，不静默丢弃）：

| 层 | 上限 |
| --- | --- |
| `projectGoal` | 2000 字符 |
| `parentTask.title` / `parentTask.contractSummary` | 300 / 2000 字符 |
| 兄弟 `title` / `deliverySummary`（单个） | 300 / 2000 字符 |
| 已完成兄弟条数 / 摘要总长 | 5 条 / 8000 字符（超出记入 `omittedSiblings`） |
| 摘要层合计 | 20000 字符（本子任务合同与返修差异不在此预算内，各有既有限制） |

归一化只保留白名单字段（`taskId`/`title`/`contractSummary`/`deliverySummary`/`projectGoal`），原始思维链等未知字段不进 state 也不进 prompt。服务不核实、不编造父/兄弟完成状态——「已完成」语义由调用方的输入合同保证。

**摘要与可展开的只读查询口必须同时存在**（渐进披露）。实现者 prompt 末尾列出既有 Stratix 只读 MCP 通道与真实 id（不是新写的工具）：

- 父任务全文：`stratix_mission_status {"mission_id":"<父任务id>"}`
- 兄弟 diff/结果信封（workspace、changes、artifacts）：`stratix_task_result {"task_id":"<兄弟task id>"}`（逐个兄弟一条）
- 本任务结果信封（evaluation/artifacts/sessionLogPath，返修轮含上轮失败日志）：`stratix_task_result {"task_id":"<当前task id>"}`（返修轮必须出现）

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
    "projectGoal": "项目目标的有界摘要（≤2000 字符）",
    "parentTask": {
      "taskId": "<真实父任务 id>",
      "title": "父任务标题",
      "contractSummary": "MissionBrief 四段合同摘要（≤2000 字符）"
    },
    "completedSiblings": [
      { "taskId": "<已完成兄弟任务 id>", "title": "标题", "deliverySummary": "结构化交付摘要（≤2000 字符）" }
    ]
  }
}
```

`workerContext` 可选；形状非法（非对象、字段类型错误、兄弟项缺 id）返回 400。调用方只提供结构化摘要与真实任务 id；不要 diff 全文、原始输出或思维链。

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
