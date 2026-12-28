# 旧 87 工具 → 新路径 对账台账（由 scripts/design/mcp-surface-derive.ts 生成 —— 不要手改）

> 生成时刻：2026-12-28T21:56:56.641Z；件数：87（映射表行数）。
> 四类处置对应设计 §5：域工具 action / CLI 自举层 / world 侧 / 内部结算面。

| # | 旧工具 | 处置 | 新路径 | 暴露面 | 参数面 | 处置依据 |
|---:|---|---|---|---|---|---|
| 1 | stratix_world_snapshot | domain_action | stratix_field.battlefield_snapshot | main | 等价 | 收编为 stratix_field.battlefield_snapshot（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 2 | stratix_driver_status | domain_action | stratix_driver.status | main | 等价 | 收编为 stratix_driver.status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 3 | stratix_driver_claim | domain_action | stratix_driver.claim | main | 等价 | 收编为 stratix_driver.claim（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 4 | stratix_project_register | rest_internal | 内部/结算面 | main | 旧面自持 | §2.2 未立 project 域 ⇒ 未被域工具收编；仍留主面原名（零功能删除），新路径待 project 域补齐后由本表改写 |
| 5 | stratix_project_list | rest_internal | 内部/结算面 | main | 旧面自持 | 同上：project 域未立，未被域工具收编；仍留主面原名 |
| 6 | stratix_project_update | rest_internal | 内部/结算面 | main | 旧面自持 | 同上：project 域未立，未被域工具收编；仍留主面原名 |
| 7 | stratix_project_archive | rest_internal | 内部/结算面 | main | 旧面自持 | 同上：project 域未立，未被域工具收编；仍留主面原名 |
| 8 | stratix_task_assign | domain_action | stratix_task.assign | main | 等价 | 收编为 stratix_task.assign（S3 增强件 stratix_task_assign_s3 委托旧面 handler，回执只增键不改旧形状） |
| 9 | stratix_task_status | domain_action | stratix_task.status | main | 等价 | 收编为 stratix_task.status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径 |
| 10 | stratix_task_result | domain_action | stratix_task.result | main | 等价 | 收编为 stratix_task.result（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径 |
| 11 | stratix_task_list | domain_action | stratix_task.list | main | 等价 | 收编为 stratix_task.list（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 12 | stratix_task_wait | domain_action | stratix_task.wait | main | 等价 | 收编为 stratix_task.wait（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 13 | stratix_unmerged_deliveries | domain_action | stratix_delivery.unmerged | main | 等价 | 收编为 stratix_delivery.unmerged（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 14 | stratix_task_events | domain_action | stratix_task.events | main | 等价 | 收编为 stratix_task.events（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径 |
| 15 | stratix_reconcile_report | domain_action | stratix_ledger.reconcile_report | main | 等价 | 收编为 stratix_ledger.reconcile_report（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 16 | stratix_queue_status | domain_action | stratix_field.queue_status | main | 等价 | 收编为 stratix_field.queue_status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 17 | stratix_task_discard_delivery | domain_action | stratix_task.discard_delivery | main | 等价 | 收编为 stratix_task.discard_delivery（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 18 | stratix_delivery_merge | domain_action | stratix_delivery.merge | main | 等价 | 收编为 stratix_delivery.merge（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 19 | stratix_task_cancel | domain_action | stratix_task.cancel | main | 等价 | 收编为 stratix_task.cancel（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 20 | stratix_task_steer | domain_action | stratix_task.steer | main | 等价 | 收编为 stratix_task.steer（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 21 | stratix_task_approve | domain_action | stratix_task.approve | main | 等价 | 收编为 stratix_task.approve（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 22 | stratix_task_reject | domain_action | stratix_task.reject | main | 等价 | 收编为 stratix_task.reject（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 23 | stratix_task_ask_progress | domain_action | stratix_task.ask_progress | main | 等价 | 收编为 stratix_task.ask_progress（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 24 | stratix_task_attach_link | domain_action | stratix_task.attach_link | main | 等价 | 收编为 stratix_task.attach_link（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 25 | stratix_mission_create | domain_action | stratix_mission.create | main | 等价 | 收编为 stratix_mission.create（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 26 | stratix_mission_decompose | domain_action | stratix_mission.decompose | main | 等价 | 收编为 stratix_mission.decompose（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 27 | stratix_mission_dualtrack | domain_action | stratix_mission.dualtrack | main | 等价 | 收编为 stratix_mission.dualtrack（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 28 | stratix_dualtrack_synthesize | domain_action | stratix_mission.synthesize | main | 等价 | 收编为 stratix_mission.synthesize（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 29 | stratix_mission_status | domain_action | stratix_mission.status | main | 等价 | 收编为 stratix_mission.status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 30 | stratix_mission_update | domain_action | stratix_mission.update | main | 等价 | 收编为 stratix_mission.update（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 31 | stratix_mission_checkpoint | domain_action | stratix_mission.checkpoint | main | 等价 | 收编为 stratix_mission.checkpoint（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 32 | stratix_mission_confirm | domain_action | stratix_mission.confirm | main | 等价 | 收编为 stratix_mission.confirm（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 33 | stratix_mission_withdraw | domain_action | stratix_mission.withdraw | main | 等价 | 收编为 stratix_mission.withdraw（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 34 | stratix_mission_cancel | domain_action | stratix_mission.cancel | main | 等价 | 收编为 stratix_mission.cancel（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 35 | stratix_mission_complete | domain_action | stratix_mission.complete | main | 等价 | 收编为 stratix_mission.complete（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 36 | stratix_mission_reopen | domain_action | stratix_mission.reopen | main | 等价 | 收编为 stratix_mission.reopen（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 37 | stratix_mission_halt | domain_action | stratix_mission.halt | main | 等价 | 收编为 stratix_mission.halt（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 38 | stratix_chat_send | rest_internal | 内部/结算面 | main | 旧面自持 | 旧面会话发消息，§2.2 无对应域；未被域工具收编；仍留主面原名 |
| 39 | stratix_mission_ready | domain_action | stratix_mission.ready | main | 等价 | 收编为 stratix_mission.ready（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 40 | stratix_copilot_status | domain_action | stratix_field.copilot_status | main | 等价 | 收编为 stratix_field.copilot_status（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 41 | stratix_usage_list | domain_action | stratix_ledger.usage_list | main | 等价 | 收编为 stratix_ledger.usage_list（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 42 | stratix_registry | domain_action | stratix_team.registry | main | 等价 | 收编为 stratix_team.registry（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 43 | stratix_session_list | domain_action | stratix_session.list | main | 等价 | 收编为 stratix_session.list（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 44 | stratix_session_get | domain_action | stratix_session.get | main | 等价 | 收编为 stratix_session.get（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 45 | stratix_session_interrupt | domain_action | stratix_session.interrupt | main | 等价 | 收编为 stratix_session.interrupt（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 46 | stratix_session_resume | domain_action | stratix_session.resume | main | 等价 | 收编为 stratix_session.resume（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 47 | stratix_session_fork | domain_action | stratix_session.fork | main | 等价 | 收编为 stratix_session.fork（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 48 | stratix_character_create | domain_action | stratix_team.roster_create | main | 等价 | 收编为 stratix_team.roster_create（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 49 | stratix_character_delete | rest_internal | 内部/结算面 | main | 旧面自持 | 名册删除面未收编（team 域只收 roster_create / roster_edit）；仍留主面原名 |
| 50 | stratix_character_edit | domain_action | stratix_team.roster_edit | main | 等价 | 收编为 stratix_team.roster_edit（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 51 | stratix_context_get | domain_action | stratix_context.get | main | 等价 | 收编为 stratix_context.get（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径 |
| 52 | stratix_context_append | domain_action | stratix_context.append | main | 等价 | 收编为 stratix_context.append（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 53 | stratix_context_compact | domain_action | stratix_context.compact | main | 等价 | 收编为 stratix_context.compact（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 54 | stratix_dispatch_policy_get | domain_action | stratix_dispatch.policy_get | main | 等价 | 收编为 stratix_dispatch.policy_get（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 55 | stratix_dispatch_policy_set | domain_action | stratix_dispatch.policy_set | main | 等价 | 收编为 stratix_dispatch.policy_set（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 56 | stratix_label_define | domain_action | stratix_label.define | main | 等价 | 收编为 stratix_label.define（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；域面只收 define（分发时把旧面 action 固定补成 add）—— 旧面 list / remove 仍走旧面原名，零功能删除 |
| 57 | stratix_capability_get | domain_action | stratix_executor.capability | main | 等价 | 收编为 stratix_executor.capability（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 58 | stratix_worker_profile_set | rest_internal | 内部/结算面 | main | 旧面自持 | worker 画像写面未收编（team 域只收 registry）；仍留主面原名 |
| 59 | stratix_task_enqueue | domain_action | stratix_task.enqueue | main | 等价 | 收编为 stratix_task.enqueue（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径 |
| 60 | stratix_task_claim | worker_cli | cli:自举层 | main | 旧面自持 | worker 运行时动词 ⇒ CLI 自举层（§4.1 pull）—— worker 不接触 MCP，不进任何域工具 |
| 61 | stratix_task_heartbeat | worker_cli | cli:自举层 | main | 旧面自持 | worker 运行时动词 ⇒ CLI 自举层（§4.1 progress）—— worker 不接触 MCP，不进任何域工具 |
| 62 | stratix_task_complete | worker_cli | cli:自举层 | main | 旧面自持 | worker 运行时动词 ⇒ CLI 自举层（§4.1 done）—— worker 不接触 MCP，不进任何域工具 |
| 63 | stratix_task_fail | domain_action | stratix_task.fail | main | 等价 | 收编为 stratix_task.fail（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径 |
| 64 | stratix_task_question | domain_action | stratix_task.question | main | 等价 | 收编为 stratix_task.question（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形）；worker 面也可见（WORKER_MCP_TOOL_NAMES），编排面另有域 action 路径 |
| 65 | stratix_review_submit | domain_action | stratix_governance.review_submit | main | 等价 | 收编为 stratix_governance.review_submit（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 66 | stratix_goal_get | domain_action | stratix_goal.get | main | 等价 | 收编为 stratix_goal.get（S3 增强件 stratix_goal_get_s3 委托旧面 handler，回执只增键不改旧形状） |
| 67 | stratix_goal_propose | domain_action | stratix_goal.propose | main | 等价 | 收编为 stratix_goal.propose（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 68 | stratix_goal_advance | domain_action | stratix_goal.advance | main | 等价 | 收编为 stratix_goal.advance（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 69 | stratix_program_create | domain_action | stratix_program.create | main | 等价 | 收编为 stratix_program.create（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 70 | stratix_program_get | domain_action | stratix_program.get | main | 等价 | 收编为 stratix_program.get（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 71 | stratix_program_advance | domain_action | stratix_program.advance | main | 等价 | 收编为 stratix_program.advance（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 72 | stratix_camera_enter_overview | world_side | world:订阅扩展 | main | 旧面自持 | world UI 相机控制遗留面 ⇒ 移出主仓 MCP 面，随订阅机制归 world 侧（§5 相机处置）；主仓不依赖 world |
| 73 | stratix_camera_exit_overview | world_side | world:订阅扩展 | main | 旧面自持 | world UI 相机控制遗留面 ⇒ 移出主仓 MCP 面，随订阅机制归 world 侧（§5 相机处置）；主仓不依赖 world |
| 74 | stratix_camera_center | world_side | world:订阅扩展 | main | 旧面自持 | world UI 相机控制遗留面 ⇒ 移出主仓 MCP 面，随订阅机制归 world 侧（§5 相机处置）；主仓不依赖 world |
| 75 | stratix_camera_focus_unit | world_side | world:订阅扩展 | main | 旧面自持 | world UI 相机控制遗留面 ⇒ 移出主仓 MCP 面，随订阅机制归 world 侧（§5 相机处置）；主仓不依赖 world |
| 76 | stratix_vision_describe | domain_action | stratix_vision.describe | main | 等价 | 收编为 stratix_vision.describe（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 77 | stratix_eval_confirm | domain_action | stratix_governance.eval_confirm | main | 等价 | 收编为 stratix_governance.eval_confirm（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 78 | stratix_release_deploy | domain_action | stratix_release.deploy | main | 等价 | 收编为 stratix_release.deploy（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 79 | stratix_release_drift | domain_action | stratix_release.drift | main | 等价 | 收编为 stratix_release.drift（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 80 | stratix_escalate_report | domain_action | stratix_governance.escalate_report | main | 等价 | 收编为 stratix_governance.escalate_report（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 81 | stratix_team_create | domain_action | stratix_team.create | main | 等价 | 收编为 stratix_team.create（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 82 | stratix_team_bootstrap | domain_action | stratix_team.bootstrap | main | 等价 | 收编为 stratix_team.bootstrap（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 83 | stratix_team_wizard | domain_action | stratix_team.wizard | main | 等价 | 收编为 stratix_team.wizard（旧面 handler 原样复用 —— 路由目标即旧工具本体，回执逐字节同形） |
| 84 | stratix_memo_list | rest_internal | 内部/结算面 | copilot | 旧面自持 | 副驾面专有备忘面（ATLAS_MCP_TOOLS + 副驾白名单），不进 18 域编排面；仍以原名在副驾面暴露 |
| 85 | stratix_memo_get | rest_internal | 内部/结算面 | copilot | 旧面自持 | 副驾面专有备忘面（ATLAS_MCP_TOOLS + 副驾白名单），不进 18 域编排面；仍以原名在副驾面暴露 |
| 86 | stratix_memo_set | rest_internal | 内部/结算面 | copilot | 旧面自持 | 副驾面专有备忘面（ATLAS_MCP_TOOLS + 副驾白名单），不进 18 域编排面；仍以原名在副驾面暴露 |
| 87 | stratix_memo_delete | rest_internal | 内部/结算面 | copilot | 旧面自持 | 副驾面专有备忘面（ATLAS_MCP_TOOLS + 副驾白名单），不进 18 域编排面；仍以原名在副驾面暴露 |

