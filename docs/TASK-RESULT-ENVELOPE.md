# Agent 任务结果读口（task_182）

## HTTP

- `GET /api/tasks/:id/result`：单条结果信封。
- `GET /api/tasks?view=active|done|failed&instance=<id>&cursor=<cursor>&limit=<1..100>`：批量信封；`nextCursor` 原样带入下一页。游标绑定 view/instance，不能跨筛选复用。
- `GET /api/tasks/:id/wait?timeout=<0..60000>`：终态立即返回；超时仍是 200，`data.timedOut=true`，任务相位不被改写。

响应沿用 gateway 的 `{ success, data }` 信封。`result` 的 `data` 就是结果信封；`wait` 的 `data` 为 `{ result, timedOut }`。

## MCP

- `stratix_task_result(task_id)`：与 HTTP 单条结果共用同一服务。
- `stratix_task_list(view, instance, cursor, limit)`：批量结果；返回 `next_cursor`。
- `stratix_task_wait(task_id, timeout)`：终态等待；返回结果字段及 `timed_out`。
- `stratix_task_assign(..., idempotencyKey)`：也接受 `idempotency_key`。同键重放返回首次 `task_id`，`idempotent_replay=true`，不再次入队。

## 字段来源与未知值

- 状态、角色、实例、失败原因：core / `character_tasks`；`failureCode` 从既有失败分类文案提取。
- workspace：既有 `task-workspaces/registry.json` 与实际 git 检出；`wipCommit` 只认既有 WIP 提交标题。
- changes：实际 `git diff --numstat <baseCommit>` 与 untracked 清单；目录不可用时读 rescue diff，普通无 worktree 任务读既有成果物 JSON。
- verification：Atlas 联调记录提供命令与退出码；测试计数仅从既有输出中的明确 passed/failed/skipped 计数解析。没有证据的命令、退出码与计数均为 `null`。
- artifacts：仅返回实际存在的报告、rescue、diff 与 session log 路径。
- dependsOn / segments：既有 Atlas 有序派单或三段式联调状态；`blockedBy` 只在依赖任务真实 failed/cancelled 时出现。
- postMortem（@since task_279）：失败任务的**验尸门禁**；来源是既有审计文件 `task-artifacts/<taskId>/post-mortem.json`（对现场保存提交跑的同一份 verificationCommands + 写范围审计）；没跑 / 没有审计文件 ⇒ `null`。它与 `g2` 同形但**不是 G2**：不改任务终态，也不冒充 G2（`g2` 仍是 G2 自己的位置）。

结果读口不新建或保存展示状态，也不推进编排、派新单。
