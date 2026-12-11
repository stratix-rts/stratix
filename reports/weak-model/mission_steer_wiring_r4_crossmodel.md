# steerTask 接线 R4 跨模型评审（dsh / new-api 通道 · 试锋）

## 开工现场

- `pwd`：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797019471959_28/worktree`
- 分支：`autopilot/steer-wiring-r4-review`，HEAD = `cb9b76fc`（与任务书基线一致）
- 评审对象：集成分支 `autopilot/steer-wiring-integration` = WIP `c3410d91` + 收尾 `7bab0f0e`，基线 `cb9b76fc`
- 集成检出 `/tmp/steer-wiring-int` 已不存在（`git worktree list` 标记 prunable）；但两个提交对象与
  `autopilot/steer-wiring-integration` 分支引用都在本仓库对象库内，全部评审动作改用
  `git diff cb9b76fc..autopilot/steer-wiring-integration` / `git show` 完成，内容一致性不受影响
- 实现方：砌墨（openclaw 通道，运行模型自报 `newapi/qwen4-35b-a3b`）；评审方试锋（dsh 通道）未参与实现 —— 跨模型约束满足
- 本次未改任何代码；只新增本报告文件

## 评审范围与逐行 diff 结论

`git diff cb9b76fc..autopilot/steer-wiring-integration --stat`：4 文件 +120 行（`index.ts` +18、
`context.ts` +14、`task.test.ts` +27、报告 +61），纯增量、零删除，无既有行为改写。

### ① index.ts：闭包 + 两处 spread，与 stopTask 先例逐字对齐

- `src/stratix-gateway/index.ts:500-502` —— `steerTask` 闭包，口径照 `stopTask`（index.ts:488-489）：
  `service.taskService` 在场才定义，缺省 `undefined` ⇒ spread 不挂键。箭头参数与返回值直通
  `service.taskService!.steerTask`，与 `TaskService.steerTask(taskId, instruction, by): Promise<TaskSteerOutcome>`
  （src/app/services/task-service.ts:2340 接口声明、:5219 实现、:5400 导出）签名一致。
- `src/stratix-gateway/index.ts:597`（公共端点）与 `:634`（副驾端点）—— 两处 host options 各加
  `...(steerTask ? { steerTask } : {})`，位置紧跟 `...(stopTask ? { stopTask } : {})`（:594 / :631），
  挂载面与姊妹端口逐字同款；公共 /mcp 与副驾 /mcp/copilot 两面都挂，无漏面。
- 行内注释把「为什么接执行环、缺省不挂键 ⇒ 工具如实报 internal_error」写清，与 types.ts:438-449
  的 stopTask 端口纪律（缺省不挂键、绝不假装停掉）同口径。

### ② context.ts：options 字段 + 条件挂载，口径照 stopTask

- `src/stratix-gateway/mcp/context.ts:85` —— `CoreMcpHostOptions.steerTask?`：
  `(taskId: string, instruction: string, by: string) => Promise<TaskSteerOutcome>`，与
  `src/stratix-gateway/mcp/types.ts:460` 的 host 接口逐字一致；`TaskSteerOutcome` 经
  context.ts:37 从 task-service 导入（该类型在 task-service.ts:1855 既有导出，非本分支新增）。
- `src/stratix-gateway/mcp/context.ts:301` —— `...(options.steerTask ? { steerTask: options.steerTask } : {})`，
  紧跟 stopTask 的 :297 同款写法；缺省不挂键，工具层 `if (!host.steerTask)` 分支（tools/task.ts:1258-1262）
  据此如实报 internal_error —— 与任务书要求的「缺省不挂键口径」一致。

### ③ tools/task.ts（S3 契约，本分支未改动，对照基准）

- 工具 handler 第 ④ 步 `if (!host.steerTask)`（tools/task.ts:1258-1262）→ `internal_error`
  「本进程没有任务执行环」；`host.steerTask(taskId, instruction, driver)`（:1264）参数个数与
  顺序 = 组合根闭包提供的 `(taskId, instruction, by)` —— 签名一致。
- 挂载面：`stratix_task_steer` 既有地注册在公共工具表；副驾白名单
  `ATLAS_COPILOT_MCP_TOOL_NAMES` 含 `stratix_task_steer`（copilot.ts:28），与接线两面（:597 / :634）对得上。
- outcome 映射：not-found → `task_not_found`（:1266-1271）、invalid-instruction → `invalid_arguments`
  （:1272-1277）、其余拒因统一 `task_not_steerable` 带 details（:1278-1284），与 types.ts:206 与
  工具 description 的错误清单（tools/task.ts:1177）一致。

### ④ 测试：组装断言 + 行为断言，一头一尾

行为断言（S3 既有组，describe 从 task.test.ts:2366 起）：
- running 受理 → 回执带 mode/at/instructionChars（resume / restart 两档都有用例）；
- `task_not_found`（不存在 / 不在当前副本）、`driver_not_active`、`invalid_arguments` 各档齐；
- awaiting_approval → `task_not_steerable`（details 带拒因原文）、已终态 → `task_not_steerable`；
- 「宿主没有执行环」→ `internal_error`（task.test.ts:2656；断言 code（:2669）与
  `toContain('执行环')` 文案（:2671，R4 补））。

组装断言（R4 新增 describe，task.test.ts:2705-2723）：
- `task.test.ts:2712-2713` —— options 给了 `steerTask` ⇒ `'steerTask' in host === true` 且
  `host.steerTask === steerPort`（同一函数引用，防「挂了个壳」）；
- `task.test.ts:2719` —— options 没给 ⇒ `'steerTask' in host === false`，
  工具据此如实报 internal_error，与 2656 行行为断言一头一尾。

**是否钉住症状**：症状 = 组合根悄悄不挂 `steerTask` 键 ⇒ 真机 steer 全数 internal_error。
行为断言证明「键缺失时工具如实报错」（症状可观测），组装断言钉住「options ⇒ host 键」这段；
index.ts 组合根那一段（service.taskService ⇒ options）没有被直接断言，但全仓对姊妹端口
`stopTask` 也没有 index 级断言（`git grep "'stopTask' in"` 零命中），本单与先例口径一致，
不算缺口。若未来要把「组合根接线」整体钉死，可在 index 的 gateway 装配测试里对
`host` options 断言 `'steerTask' in options`，但那是新增覆盖建议，不是本改动缺陷。

## Findings

- **[info] src/stratix-gateway/index.ts:500-502,597,634** —— 接线三件套（闭包 / 两处 spread）与
  stopTask 先例（index.ts:488-489,594,631）逐字同口径，签名直通 TaskService.steerTask
  （task-service.ts:2340）；挂载面（公共 /mcp + 副驾）与缺省不挂键口径均一致。无缺陷。
- **[info] src/stratix-gateway/mcp/context.ts:85,301** —— options 字段与 types.ts:460 host 接口
  吻合；条件挂载紧跟 stopTask 的 :297 同款；缺省不挂键 ⇒ tools/task.ts:1258-1262 如实报
  internal_error，纪律一致。无缺陷。
- **[low] src/stratix-gateway/mcp/__tests__/task.test.ts:2705-2723** —— 新增组装断言只钉住
  `createCoreMcpHost`（context.ts）这一段；症状的另一半（index.ts 组合根 service.taskService ⇒
  options 段）无直接断言，若该闭包或 spread 被误删只能靠人工核对发现。全仓对姊妹端口 stopTask
  同样没有 index 级断言（grep 零命中），本单与先例一致，不构成 request_changes；建议后续在
  gateway 装配测试补 `'steerTask' in options` 断言（同样建议给 stopTask 补，一起钉）。
- **[low] 提交边界** —— `c3410d91` 是 WIP 提交（message 为 `chore(stratix): WIP task_1797016846570_6`），
  与收尾 `7bab0f0e` 合起来看是同一份改动的两段；对评审无实质影响（合并 diff 已逐行看过），
  仅提交历史可读性建议：WIP 提交进集成线时建议 squash 或改写 message，避免回溯时误判改动范围。
  属流程建议，不指向代码缺陷。

## Verdict

**approve** —— 两个提交把「组合根悄悄回退」的症状真正钉住了：接线三件套与 stopTask 先例
逐字同口径（签名 / 挂载面 / 缺省不挂键），组装断言 + 行为断言一头一尾夹住键的有无
（task.test.ts:2712/2713/2719 + 2656/2669/2671），两条 [low] 均是与先例一致的覆盖建议与
流程建议，不构成合入阻塞。
