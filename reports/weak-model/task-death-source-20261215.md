# task_run 死亡来源链留证与回放（R6 返修 / 负暄）

- 任务：task_1797337285920_1（死亡来源链 R6 返修：从 47328250 续完留证+回放）
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797337285920_1/worktree`
- 分支：`autopilot/task-death-source-r6`
- base：`47328250`（R5 被兜底巡检强杀时的续作点，父会话代为落盘的 WIP）
- 前序：task_1797332800898_54（R5，死于硬超时被兜底巡检强杀，reason="硬超时到点仍未结算"）

## 状态

| 阶段 | 状态 |
|------|------|
| 开工骨架落盘 | ✅ |
| 考据：读 runtime.ts / task-service.ts / death-evidence.ts 埋点 + typecheck | ✅（起点 typecheck 0） |
| 留证收口（四类死因区分） | ⏳ |
| 查询口（按 task id 回放死因） | ⏳ |
| 单测（SIGTERM / idle超时 / 额度429） | ⏳ |
| 报告补完 | ⏳ |

## 起点盘点（47328250 已有什么）

- `src/app/services/cli-transport/death-evidence.ts`：信号死亡四要素证据（信号名 / 来源判定 /
  存活时长 / 死前输出），来源判定分支 self-exit / agent-kill / oom / sandbox-teardown /
  external-signal / unknown（查不到如实写 unknown，不编造）。
- `src/app/services/cli-transport/runtime.ts`：死亡来源链（`DeathSourceChain`）结构化留证 ——
  逐路判定 driver / cgroup / audit / journal / dmesg + 计时器状态（idle / wall / reason）；
  六条失败终局都挂 `deathChain` 独立字段（事件正文逐字不变）：
  1. 结构化限流杀树（`assembleRateLimitChain`，同步组装：进程未死 ⇒ 退出码 null 如实）；
  2. 终止路径（取消 / 超时 / **idle_timeout** / 输出预算）；
  3. stdio 排干超时；
  4. stderr 限流采纳；
  5. 失败诊断采纳的限流；
  6. 普通非零退出（含 **SIGTERM 外部击杀** 的信号死亡形态）。
- `src/app/services/cli-transport/transport.ts`：`DEATH_SOURCE_CHAIN_LABEL`（'死亡来源链'）
  单一来源 + error 事件 `deathChain` 可选字段。
- `src/app/services/task-service.ts`：四处埋点把 `event.deathChain` 记成会话 step
  （拉取式回合 / 续轮 / 首发 / 审批续段的失败路径）。

## 还缺什么（开工时列出）

1. **查询口**：按 task id 回放死因（与现有 task-result 查询同型）—— 无。
2. **单测**：SIGTERM / idle超时 / 额度429 三类死因各至少 1 例 —— 无。
3. **报告**：本文件当时还是 R2 旧骨架 —— 重写（本节即重写）。

## 考据（追加中）

（待填）

## R5 自证案例（待补完）

R5（task_1797332800898_54）死于硬超时被兜底巡检强杀（reason="硬超时到点仍未结算"），
代码成形但没收口 —— 正是本特性「task_run 非零退出或被外部击杀时留证可查」要防的形态：
死因（谁杀的、为什么杀、死前干了什么）必须在死的那一刻落成结构化证据，而不是事后翻日志。

## 验收输出

（待填）
