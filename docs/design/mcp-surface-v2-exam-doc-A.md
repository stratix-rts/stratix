# Stratix MCP 接口参考（候选面 v2 · A 版）

> 本文档是 Stratix MCP 服务的接口参考。你是 Stratix 编排系统的副驾 Agent。
> 名词：**编组任务（mission）**=一组相关工作的容器；**任务（task）**=单个执行单元，worker 领取执行；**角色（character）**=worker 的档案（名字+人设+绑定的 CLI agent）；**执行体（executor）**=CLI agent 的类型（claude-code/dsh/kimi 等）。

---

## stratix_mission —— 编组任务生命周期
参数：`action`（必填）+ 各 action 对应参数。
| action | 参数 | 说明 |
|---|---|---|
| create | title, priority(P0-P3), brief{requirements, acceptance, deliverables, constraints}, units? , autoConfirm? | 建编组任务。autoConfirm=false 停在 pending 待 confirm |
| confirm | missionId | 放行 pending 的编组任务到 running |
| decompose | missionId, tasks[] | 拆解为子任务 |
| dualtrack | missionId | 开双轨 |
| dualtrack_synthesize | missionId | 双轨合成收口 |
| checkpoint | missionId, text | 写检查点留痕 |
| update | missionId, patch | 改 brief/元数据 |
| status | missionId? | 查状态（缺省=全部） |
| ready | —— | 就绪队列 |
| complete | missionId | 显式关单 |
| halt | missionId, reason | 暂停 |
| reopen | missionId | 重开终态编组任务 |
| withdraw | missionId, reason | 撤回 |
| cancel | missionId, reason | 取消 |

## stratix_task —— 任务编排面
| action | 参数 | 说明 |
|---|---|---|
| enqueue | missionId, title, brief | 挂载任务 |
| assign | taskId, driver | 派给执行体 |
| status | taskId? | 查状态 |
| list | filter? | 列任务 |
| result | taskId | 读结果/交付 |
| events | taskId | 读事件流 |
| wait | taskId, timeout | 等终态 |
| approve | taskId | 验收通过 |
| reject | taskId, reason | 验收驳回 |
| cancel | taskId, reason | 撤单 |
| fail | taskId, reason | 标记失败 |
| steer | taskId, instruction | 运行中补投指令 |
| discard_delivery | taskId | 交付作废清账 |
| attach_link | taskId, url | 给任务挂链接 |
| question | taskId, answer | 回答 worker 的停机提问 |

## stratix_work —— worker 运行时（仅 worker 视图）
| action | 参数 | 说明 |
|---|---|---|
| claim | characterId | 领取可做任务 |
| heartbeat | taskId | 活着的心跳 |
| status | taskId | 查自己任务 |
| complete | taskId, summary | 交卷 |
| fail | taskId, reason | 报告失败 |

## stratix_task_ask_progress —— 运行中向 owner 停机提问
参数：taskId, question。会暂停任务等回答。

## stratix_pipeline —— 管线
action: create(config) / advance(pipelineId) / query(pipelineId?)

## stratix_program —— 程序
action: create(config) / advance(programId) / get(programId)

## stratix_goal —— 目标
action: propose(text) / advance(goalId) / get(goalId)

## stratix_session —— 会话
action: fork(spec) / get(sessionId) / interrupt(sessionId) / list() / resume(sessionId)

## stratix_driver —— 执行体车道
action: claim(characterId, driverName) / status()

## stratix_dispatch —— 派单策略
action: policy_get() / policy_set(policy)

## stratix_release —— 发版
action: deploy(releaseId) / drift()

## stratix_delivery —— 交付结算
action: merge(taskId) / unmerged()

## stratix_executor —— 执行体
action: probe(executorName) / verify(executorName) / capability(executorName)

## stratix_team —— 团队与名册
action: bootstrap(config) / create(config) / roster_create(name,archetype,persona,model?) / roster_edit(characterId,...) / roster_delete(characterId) / registry(query?)

## stratix_context —— 上下文
action: append(text) / compact() / get()

## stratix_field —— 态势
action: battlefield_snapshot(filters?) / queue_status() / copilot_status()

## stratix_ledger —— 审计
action: reconcile_report(scope?) / usage_list(filter?)

## stratix_governance —— 质量治理
action: review_submit(taskId, verdict, notes) / escalate_report(level, text) / eval_confirm(evalId)

## stratix_vision —— 看图
参数：imagePath, question, model?

## stratix_label —— 标签
参数：name, appliesTo

## stratix_world —— 世界快照
action: snapshot(filters?)
