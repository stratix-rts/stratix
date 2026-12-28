# Stratix MCP 接口参考（候选面 v2 · A2 调优版）

> 本文是 Stratix MCP 服务的完整接口参考。你是 Stratix 编排系统的副驾 Agent。
> **本版相对初版的调优**（依据盲测共识摩擦）：补全全部返回体与 id 字段、新增 task/mission 两张状态机表、新增 6 个补口 action（task.reopen / task.checkpoint / mission.resume / goal.close / goal.link / field.deploy）、assign 参数拆分（characterId+driverName）、全部 filter/枚举给出字段表、术语统一（执行体 executor；车道 driver lane）、附 4 条端到端 runbook。

---

## 0. 名词与调用约定

- **编组任务（mission）**：一组相关工作的容器。**任务（task）**：单个执行单元，worker 领取执行。**角色（character）**：worker 的档案（名字+人设+绑定的执行体）。**执行体（executor）**：CLI agent 类型（claude-code/dsh/kimi/minimax 等）。**车道（driver lane）**：执行体的并发槽位（角色 claim 车道后才能被 assign 到该执行体）。
- **术语约定**：`characterId` 永远指角色 id；`executorName` 指 CLI 类型名；`driver` 指车道句柄（= 角色占用的执行体槽）。assign 同时收两者。
- **通用返回体**：所有写操作返回 `{ ok, id, state }`——`id` 为本操作产生对象的 id（mission→`missionId`，task→`taskId`，…），`state` 为操作后状态。查询操作返回领域对象 + `ids` 索引。错误返回 `{ ok:false, code, message }`；**全部写操作幂等**（重复调用同参数返回首次结果，不重复生效）。
- **调用方视图**：本参考标注 [copilot] / [worker] / [both]。worker 视图只能看到 §10；跨视图调用返回 `{ok:false, code:"view_forbidden"}`。

---

## 1. 状态机

### 1.1 任务（task）状态机

```
pending ──enqueue(assign)──▶ assigned ──worker claim──▶ running ──complete──▶ done
   │                            │                          │ ├──fail──▶ failed
   │                            │                          │ ├──reject──▶ rejected
   └──cancel──▶ cancelled       └──cancel──▶ cancelled     │ ├──escalate hold──▶ held
                                                            └──(idle/失联判死)──▶ failed
failed ──reopen──▶ pending；rejected ──reopen──▶ pending；held ──resume──▶ 原状态
done/rejected/cancelled 为终态；failed/held 非终态。
```

| 状态 | 允许的 action |
|---|---|
| pending | assign, cancel |
| assigned | cancel, (worker claim 自动迁移) |
| running | steer, ask_progress(发起), question(回答), heartbeat, complete, fail, hold, cancel |
| failed | reopen(→pending), approve(人工改判→done，需 notes 理由), discard_delivery, merge |
| held | resume(→原状态) |
| done | ——（终态；交付可 merge） |

### 1.2 编组任务（mission）状态机

```
pending ──confirm──▶ running ──complete──▶ done
 running ──halt──▶ halted ──resume──▶ running
 pending/running ──cancel/withdraw──▶ cancelled
 cancelled ──reopen──▶ pending
 done/cancelled 终态。
```

| 状态 | 允许的 action |
|---|---|
| pending | confirm, cancel, update |
| running | 全部编排 action + halt + complete |
| halted | resume, escalate_report, status |
| done/cancelled | reopen(→pending) |

**连坐规则**：worker 任务 fail 时，若编组处于 running，编组被置为 `cancelled`（连坐），其下其余任务**保持原状态不连锁**。恢复路径：`mission reopen(→pending) → confirm(→running)`，其下任务不受影响可继续；误判 failed 的任务本身用 `task reopen` 或 `task approve(带 notes)` 翻案。

---

## 2. 编排视图工具 [copilot]

### 2.1 stratix_mission
| action | 必填参数 | 可选 | 返回 |
|---|---|---|---|
| create | title, brief{requirements*, acceptance*, deliverables*, constraints?} | priority(缺省 P2), units?(角色 id 数组，建组即入战场), autoConfirm(**缺省 true**=直接 running) | missionId |
| confirm | missionId | —— | state=running |
| decompose | missionId, tasks[{title, brief}] | —— | taskIds[] |
| dualtrack | missionId | —— | trackA/trackB 任务 id |
| dualtrack_synthesize | missionId, winnerTrackTaskId?, notes? | —— | synthesis 摘要 |
| checkpoint | missionId, text | —— | checkpointId |
| update | missionId, patch(brief/_priority 子集) | —— | state |
| status | missionId? | —— | 单条或列表（含 state/tasks/linkedGoalId） |
| ready | —— | —— | 就绪队列 |
| complete | missionId | —— | state=done（要求全部子任务终态非失败） |
| halt | missionId, reason | —— | state=halted |
| resume | missionId | —— | state=running（halt 的配对解除） |
| reopen | missionId | —— | state=pending（仅终态可调） |
| withdraw | missionId, reason | —— | state=cancelled |
| cancel | missionId, reason | —— | state=cancelled |

**建任务三条路径的关系**：`create(units=[])` 一次建组带全部子任务（批量）；`decompose` 对已建编组补拆解；`enqueue` 零散追加单个任务。混用不产生重复（各返回独立 taskId），但推荐一单一径。

### 2.2 stratix_task（编排面）
| action | 必填参数 | 可选 | 返回 |
|---|---|---|---|
| enqueue | missionId, title, brief, **repository**(缺省主仓), **writeAllowlist**?(路径数组), **acceptanceCwd**?(验收命令工作目录，缺省=repository 检出) | priority | taskId |
| assign | taskId, **characterId**, **driverName** | —— | state=assigned |
| status | taskId? | —— | 单条（含 state/sessionId/lastHeartbeatAt/pausedOn）或列表 |
| list | filter{missionId?, state?, repository?, characterId?} | —— | 列表 |
| result | taskId | —— | 交付对象（含 commit/url/wipSummary） |
| events | taskId, since? | —— | 事件列表（含 `steer_received`/`verification`/`checkpoint` 类型） |
| wait | taskId, timeoutSec | —— | 终态或 timeout |
| approve | taskId, notes? | **允许对 failed 直接人工改判**（需 notes 说明理由） | state=done |
| reject | taskId, reason | —— | state=rejected |
| reopen | taskId, reason | —— | state=pending（failed/rejected/held 可调） |
| cancel | taskId, reason | —— | state=cancelled（同时释放车道） |
| fail | taskId, reason | —— | state=failed（触发连坐：见 §1.2） |
| steer | taskId, instruction | —— | **返回 ack{deliveredAt, receivedByWorker?}**；仅对 running 生效；送达后事件流必有 `steer_received` |
| discard_delivery | taskId | —— | 交付账务作废（**不删分支/工作区**） |
| checkpoint | taskId, text | —— | checkpointId（任务级留痕） |
| attach_link | taskId, url | —— | linkId |
| question | taskId, answer | —— | 任务从 pausedOn=ask 恢复到 running（回答 worker 停机提问的正式出口） |

### 2.3 其余编排工具（结构同上：action 枚举 + 返回体）
- `stratix_pipeline`：create{missionId, stages[{id,kind,title,brief?}]} / advance(pipelineId)——**每次推进一个阶段；阶段内有 failed 任务时 advance 被拒**，先处理失败（重派承接或 escalate）再推进 / query(pipelineId?)
- `stratix_program`：create{goalId?, missions[]?} / advance(programId) / get(programId)
- `stratix_goal`：propose(text) → goalId / advance(goalId)——**推进一步并返回 progress** / get(goalId)——返回 {state, progress, linkedMissionIds[]} / **close(goalId, summary)**——目标收口 / **link(goalId, missionId)**——目标↔编组显式绑定
- `stratix_session`：fork(spec)→sessionId / get(sessionId)——返回 {state, lastHeartbeatAt, taskId}（task↔session 显式关联）/ interrupt(sessionId)——**打断后任务转 held** / list() / resume(sessionId)
- `stratix_delivery`：merge(taskId)——返回 {mergedCommit}（前置：任务 state=done） / unmerged()
- `stratix_executor`：probe(executorName) / verify(executorName) / capability(executorName)
- `stratix_team`：bootstrap(config) / create(config) / roster_create{name, archetype, persona, executorName}——**建档即入战场** / roster_edit{characterId, ...} / roster_delete{characterId} / registry{query?}——返回含 characterId 字段
- `stratix_field`：battlefield_snapshot{filter{characterId?, state?}}——返回含**每角色 state（idle/claimed/running）** / queue_status / copilot_status / **deploy{characterId}——把名册角色放入战场（名册即战场，通常无需调用；仅角色被移出后重新入场用）**
- `stratix_driver`：claim{characterId, executorName}——角色占执行体车道；被占时返回 code=`lane_busy` 不阻塞 / release{characterId}——释放车道（任务 cancel/complete 时自动释放） / status
- `stratix_dispatch`：policy_get / policy_set{policy}
- `stratix_release`：deploy{releaseId} / drift
- `stratix_observe`→已拆分：`stratix_ledger`：reconcile_report{scope?} / usage_list{filter{missionId?, characterId?, since?}}——返回按角色/任务聚合的 input/output/total tokens
- `stratix_governance`：review_submit{taskId, verdict(pass/fail), notes}——**只留评审记录，不改任务状态**（改状态用 task.approve/reject） / escalate_report{level(owner|ops), text}——**返回 escalateId；不保证 owner 已读**，owner 回复经 task.question 或外部渠道回传 / eval_confirm{evalId}
- `stratix_context`：append{text} / compact / get
- `stratix_label`：define{name, appliesTo}
- `stratix_copilot_status` / `stratix_registry`{query?}（= team.registry 别名，保留兼容）

### 2.4 枚举表
| 枚举 | 取值 |
|---|---|
| priority | P0 / P1 / P2 / P3 |
| task.state | pending / assigned / running / held / done / failed / rejected / cancelled |
| mission.state | pending / running / halted / done / cancelled |
| character.state（战场） | idle / claimed / running |
| governance.verdict | pass / fail |
| escalate.level | owner / ops |

### 2.5 三条高频 Runbook

**R-派单**：`mission create(autoConfirm:true)` → `task enqueue(repository, writeAllowlist, acceptanceCwd)` → `driver claim(characterId, executorName)` → `task assign(characterId, driverName)` → `task checkpoint(text)` → `task wait` → `task approve` → `delivery merge`。
**R-收割**：`task status/events/result` → `task approve(notes)` → `delivery merge` → `delivery unmerged`（复核无挂账）→ `mission checkpoint` → `mission complete`。
**R-连坐恢复**：`task status`（确认误判）→ `task approve(notes=理由)` 或 `task reopen(reason)` → `delivery merge` → `mission reopen` → `mission confirm` → `mission checkpoint(因果链)` → `mission complete`。
**R-卡单干预**：`task status/events`（区分卡死 vs 停机提问：pausedOn=ask 用 `question`，否则 `steer`）→ `steer(指令)` → 看 events 确认 `steer_received` → 仍无进展 `session interrupt`（任务转 held）→ `session resume` / `task fail` 转重派。

---

## 3. Worker 运行时视图 [worker]（仅此两工具 + 域选配）

### 3.1 stratix_work
| action | 参数 | 返回 |
|---|---|---|
| claim | characterId | taskId + 任务全文（无可领时 code=`no_task`） |
| heartbeat | taskId | —— |
| status | taskId | 自己任务的状态与 brief |
| complete | taskId, summary | state=done |
| fail | taskId, reason | state=failed |

### 3.2 stratix_task_ask_progress
参数：taskId, question。**任务暂停（pausedOn=ask）**，副驾用 `task.question` 回答后恢复。

### 3.3 域选配
- `stratix_camera`：enter_overview / exit_overview / center{x,y} / focus_unit{unitId}——截图评审 Agent 的战场取景动作（[域工种]）。

---

## 4. 采样约定
- `filter` 对象键值见各 action 行；不传 filter = 全量；
- 所有 `?` 后缀参数可省略（省略即用缺省值，缺省值已标注）；
- 无 `?` 且无「可选」标注 = 必填；
- `<...>` 占位符 = 上一步返回体中的 id 字段值。
