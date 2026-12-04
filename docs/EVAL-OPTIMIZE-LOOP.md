# 评估-优化自循环（task_186）

实现位置：`src/app/services/eval-optimize-loop.ts`。生产由 `service/boot.ts` 装配，worker 与 reviewer 复用同一套 CLI transport，但必须是不同 characterId，且每次调用都是独立会话。

## 护栏

- 默认最多 **3 个实施轮次（含首轮）**，可用 `maxAttempts` 配置，上限 20。
- `timeoutMs` 是整个循环的统一硬 deadline，覆盖实施、真实验证、diff 和复核；下一轮拿到的是剩余时间，不是新超时。
- `maxOutputEvents` / `maxCostUnits` 跨轮累计。生产 CLI 直接计量 output events；cost units 留给能提供真实计量的适配器，不能用估算值冒充费用。
- 所有配置的验证命令必须按序真实执行且 `exitCode=0`。实现者的 `claimedCompleted` 只是审计字段；测试失败时 reviewer 的 `pass` 也会被降为 `rework`。
- reviewer 只能提交 `{decision, summary, differences}` JSON。身份不符、自由文本或坏结构都不会放行。
- rework 携带结构化差异、真实 stdout/stderr 和当前 diff（含未跟踪新文件内容），在原 `cwd + branch` 续作。
- 超轮次、预算、deadline 或执行异常进入 `needs_human`。通过也只是 `completed + humanAction.kind=merge`，服务没有 merge/push/rebase/cleanup 端口。
- `halt(loopId)` / `haltForTask(taskId)` 会 abort 当前进程并保留 worktree、已产出和 JSON 审计。

审计文件：`<dataDir>/eval-optimize-loops/<loopId>.json`。结果信封的 `evaluation` 字段投影同一状态；看板展示每轮验证、差异、共享预算与人工确认点。

## HTTP

启动（taskId 必须已有结果记录，worktree 必须已经由调用方明确准备）：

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
  "maxOutputEvents": 100
}
```

一键停止：

```http
POST /api/tasks/:taskId/evaluation/halt
```

API 不隐式创建 worktree、不切分支、不合并主干。调用方应复用既有 task workspace/审批流程准备现场和处理最终合并。
