# 编组任务（mission）相位生命周期

> 本仓的**编组任务相位契约**。相位词表的唯一出处在
> [`packages/task-engine/src/types.ts`](../packages/task-engine/src/types.ts)（`MISSION_PHASES`），
> 相位裁决的唯一出处在
> [`packages/task-engine/src/mission-machine.ts`](../packages/task-engine/src/mission-machine.ts)（`applyMissionAction`）。
> 上层（core / 网关 / HUD / MCP）只调用，不另写一份。

## 为什么有 `awaiting_review`

真机证据（2026-12-07，专用实例 `aea2050b`）：挂 `mission_id` 的角色任务
`task_1796618154059_10` 一进 `completed`，编组任务 `mission_1796617930506_135` **同一拍**
就 `phase=done`；而父会话的复核、合并、发版验证全都发生在 `done` 之后 ——
**板上 done 不等于已落地**。

2026-12-12 又观测到连带伤害：确认后从未派出任务的编组任务停在 `running` 占住 WIP 名额
（`mission_1796770596115_10`、`mission_1796617749404_46`，0 条任务，44h+），
父会话只能手动收尾释放容量。

因此本相位机把「活儿干完了」与「父会话复核后显式关单」拆成两拍：

- 任务完成回报 ⇒ 编组任务落到 **`awaiting_review`（待复核）**，不是 `done`；
- `done` 只认**复核后的显式关闭**（`stratix_mission_complete` / `mission.complete` 命令）。

## 相位图

```
                    createMission(unitIds 非空)
   draft ──assign──► pending ──decide(accept)──► confirmed ──start──► running
     │                  │                                                   │
     │                  │                                        任务 completed │
     │                  │                                        （settle）    ▼
     │                  │                                              awaiting_review
     │                  │                                                   │
     │                  │                                    显式关单 complete │
     │                  │                                                   ▼
     │                  │                                                  done
     │                  │                                                   ▲
     │                  │                          返修派任务 assign（reopen） │
     │                  │                                                   │
     │                  │                                        ┌──────────┘
     │                  │                                        │
     │                  ▼                          任务 completed │
     │                  │                                     （settle）    ▼
     │                  │                                  awaiting_review
     │                  │                                        │
     │                  │                          显式关单 complete │
     │                  │                                                   ▼
     └──────────────► cancelled ◄── cancel（任意非终态相位）────── done / cancelled
```

文字版（每条边的触发者）：

| 边 | 触发者 | 落点 | 备注 |
|----|--------|------|------|
| `draft → pending` | `stratix_mission_assign`（core `mission.assign`，名单非空） | 任务待确认 | 名单为空则退回 `draft` |
| `pending → confirmed` | `stratix_mission_confirm`（core `mission.confirm`，accept） | 接单 | 依赖未满足时 core 拒绝 |
| `confirmed → running` | 同一次 confirm 合并（accept ⇒ 接单即开工） | 在办 | HUD 只看最终态 |
| `running → awaiting_review` | **角色任务 completed 的回报**（core `mission.settleMission` / 引擎动作 `settle`） | 待复核 | 任务完成 ≠ 关单；需求门没过时**不落本相位** |
| `awaiting_review → done` | **显式关单**：`stratix_mission_complete` / `mission.complete` 命令 | 已完成 | 唯一的 done 入口；running 上直接关单是 `illegal-transition` |
| `awaiting_review → running` | **返修派任务**：给这条编组任务继续派带 `mission_id` 的角色任务（core `mission.reopenMission` / 引擎动作 `reopen`） | 在办 | 不取消不重建；检查点记新任务 id |
| `draft/pending/confirmed/running/awaiting_review → cancelled` | `stratix_mission_cancel`（core `mission.cancel`） | 已取消 | 留墓碑；`awaiting_review` 也可放弃 |
| `draft/pending → （移除）` | `stratix_mission_cancel`（core `mission.remove`） | 从战场消失 | 只认从未开工的相位 |

## `awaiting_review` 的口径

| 口径 | 值 | 理由 |
|------|-----|------|
| 终态？ | **否**（`isTerminalPhase` = false，`isActivePhase` = true） | 还要被父会话复核、还可能返修 |
| 可移除？ | **否**（`canRemoveMission` 仍只认 `draft` / `pending`） | 开工过的任务撤不掉，只能放弃留墓碑 |
| 占 WIP？ | **否**（`mission-queue` 的 `inProgress` 仍只数 `confirmed` / `running`） | 复核不是 worker 的活在制 —— 父会话一复核，别的任务就不该没名额开工 |
| 进就绪队列？ | **否**（`ready` 只收 `pending`） | 待复核不是「可开工」；它单列在 `stratix_mission_ready` 的 `awaiting_review` 段与编组看板的 `awaiting_review` 档 |

## 呈现面

| 读口 | 呈现 |
|------|------|
| `stratix_mission_status` | `phase` 如实给 `awaiting_review`；名下角色任务照旧全列 |
| `stratix_mission_ready` | `awaiting_review` 单列一段（`count` + `items`），不进 `items`、不占 `in_progress` |
| `stratix_copilot_status`（编组看板） | `awaiting_review` 单列一档，不并进 `running`、也不并进 `done` |
| `stratix_world_snapshot` | 相位过滤词表与相位机同一份（含 `awaiting_review`） |
| 世界态快照落盘 / 恢复 | 相位词表与相位机同一份 —— 待复核的任务重启后不会因为「词表里没有」被当成脏数据丢掉 |
| HUD | 相位标签「待复核」；活跃任务计数含 `awaiting_review`（它未收尾） |

## 与其它单的边界

- **需求门**（`mission_1796617749310_16`，本仓 `src/app/services/requirement-gate.ts`）：
  需求门**先于**本相位机判定 —— 门没过时角色任务 completed **不落任何相位**（编组任务留在 `running`，
  写一条检查点，回报结果是 `gate_held`）；门过了才走 `settle` 落 `awaiting_review`。
  关单守门端口（`missionCompletionGuard`）也跟着改口径：只在 `awaiting_review` 时被问 ——
  否则这道门在新链路上永远不会被问到（`complete` 已不从 `running` 出发）。
- **`mission_1796617843257_126`（failed → cancelled 中止语义）**：**不碰**。
  任务 `failed` 仍然是 `cancelMission` → `cancelled`，中止语义逐字不变。
- **`mission_1796794939427_1`（「零改动 completed 的交付物非空门」）**：**不碰**。
  交付物非空判定仍在任务收尾侧，与本相位机正交。
- **`mission_1797008090482_13`（WIP 计数与僵尸可撤性）**：**不碰**。
  本单只保证 `awaiting_review` 不占 `inProgress`（口径本来就不占）；
  「确认后从未派出任务的编组任务停在 `running` 占位」这个僵尸问题仍是那条单的域。
  本单**不**放宽 `canRemoveMission`（`awaiting_review` 不可撤），
  也**不**把 `running` 的僵尸自动清理。
- **纯文档单（没有任何角色任务）**：本单严格按「`done` 只认复核后的显式关闭」执行，
  因此 `running` 上不能直接关单；这类编组任务需要先落 `awaiting_review`
  （派一条挂它的角色任务并完成，或由父会话按返修回路推进）才能显式关单。
  这是本相位机口径的**已知代价**，记在这里供父会话裁决。

## 相关实现

| 文件 | 职责 |
|------|------|
| `packages/task-engine/src/types.ts` | `MISSION_PHASES` 词表（唯一出处） |
| `packages/task-engine/src/mission-machine.ts` | 相位机：`assign` / `decide` / `start` / `settle` / `reopen` / `complete` / `cancel` |
| `packages/task-engine/src/mission-queue.ts` | 就绪队列与在制计数（`awaiting_review` 两样都不进） |
| `src/core/mission/manager.ts` | 写入面：`settleMission` / `reopenMission` / `completeMission`（守门 + 父聚合验收门） |
| `src/core/runtime.ts` | 命令转译 + 返修回路接线（派任务 ⇒ 待复核的编组任务拉回 `running`） |
| `src/stratix-gateway/service/mission-report.ts` | 任务终态回报落点（completed ⇒ `settle`；failed ⇒ `cancel`） |
| `src/stratix-gateway/mcp/tools/mission.ts` | `stratix_mission_complete`（显式关单）/ `stratix_mission_cancel`（放弃待复核） |
| `src/stratix-gateway/mcp/tools/governance.ts` | `stratix_mission_ready` / 编组看板的 `awaiting_review` 段 |
