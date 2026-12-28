# MCP 工具面派生产物（由 scripts/design/mcp-surface-derive.ts 生成 —— 不要手改）

> 生成时刻：2026-12-28T21:56:56.641Z；事实源 = src/stratix-gateway/mcp/legacy-tool-mapping.ts（映射表）+ DEFAULT_MCP_TOOLS（注册表）。
> 门禁：npx tsx scripts/design/mcp-surface-derive.ts --check（本文件与已发布面有差异即红）。

## 件数口径

| 口径 | 件数 |
|---|---:|
| 主面注册表（DEFAULT_MCP_TOOLS） | 103 |
| /mcp 端点实际 tools/list（主面 + 管线三件 + 执行体上架两件） | 108 |
| 副驾面（ATLAS_COPILOT_MCP_TOOL_NAMES） | 81 |
| worker 面（WORKER_MCP_TOOL_NAMES） | 10 |
| 18 域工具 | 18 |
| 旧工具（映射表行数） | 87 |

## MCP-TOOL-MATRIX（派生）

| 位次 | MCP 工具 | 域 | 动作 | 排序位 | 读写 |
|---:|---|---|---|---:|---|
| 1 | `stratix_world_snapshot` | world | snapshot | 1 | 只读 |
| 2 | `stratix_driver_status` | driver | status | 1.1 | 只读 |
| 3 | `stratix_driver_claim` | driver | claim | 1.2 | 写 |
| 4 | `stratix_project_register` | project | register | 1.3 | 写 |
| 5 | `stratix_project_list` | project | list | 1.4 | 只读 |
| 6 | `stratix_project_update` | project | update | 1.5 | 写 |
| 7 | `stratix_project_archive` | project | archive | 1.6 | 写 |
| 8 | `stratix_task_assign` | task | assign | 2 | 写 |
| 9 | `stratix_task_status` | task | status | 3 | 只读 |
| 10 | `stratix_task_result` | task | result | 3.1 | 只读 |
| 11 | `stratix_task_list` | task | list | 3.2 | 只读 |
| 12 | `stratix_task_wait` | task | wait | 3.3 | 只读 |
| 13 | `stratix_unmerged_deliveries` | task | unmerged_deliveries | 3.4 | 只读 |
| 14 | `stratix_task_events` | task | events | 3.45 | 只读 |
| 15 | `stratix_reconcile_report` | task | report | 3.46 | 只读 |
| 16 | `stratix_queue_status` | task | status | 3.47 | 只读 |
| 17 | `stratix_task_discard_delivery` | task | discard | 3.5 | 写 |
| 18 | `stratix_delivery_merge` | task | merge | 3.55 | 写 |
| 19 | `stratix_task_cancel` | task | cancel | 4 | 写 |
| 20 | `stratix_task_steer` | task | steer | 4.1 | 写 |
| 21 | `stratix_task_approve` | task | approve | 4.2 | 写 |
| 22 | `stratix_task_reject` | task | reject | 4.3 | 写 |
| 23 | `stratix_task_ask_progress` | task | ask_progress | 4.4 | 写 |
| 24 | `stratix_task_attach_link` | task | attach-link | 4.4 | 写 |
| 25 | `stratix_mission_create` | mission | create | 5 | 写 |
| 26 | `stratix_mission_decompose` | mission | decompose | 5.5 | 写 |
| 27 | `stratix_mission_dualtrack` | mission | dualtrack | 5.6 | 写 |
| 28 | `stratix_dualtrack_synthesize` | dualtrack | synthesize | 5.7 | 写 |
| 29 | `stratix_mission_status` | mission | status | 6 | 只读 |
| 30 | `stratix_mission_update` | mission | update | 6.5 | 写 |
| 31 | `stratix_mission_checkpoint` | mission | checkpoint | 7 | 写 |
| 32 | `stratix_mission_confirm` | mission | confirm | 8 | 写 |
| 33 | `stratix_mission_withdraw` | mission | withdraw | 8.5 | 写 |
| 34 | `stratix_mission_cancel` | mission | cancel | 9 | 写 |
| 35 | `stratix_mission_complete` | mission | complete | 9.1 | 写 |
| 36 | `stratix_mission_reopen` | mission | reopen | 9.15 | 写 |
| 37 | `stratix_mission_halt` | mission | halt | 9.2 | 写 |
| 38 | `stratix_chat_send` | chat | send | 10 | 写 |
| 39 | `stratix_mission_ready` | mission | ready | 10.1 | 只读 |
| 40 | `stratix_copilot_status` | copilot | status | 10.2 | 只读 |
| 41 | `stratix_usage_list` | usage | list | 10.3 | 只读 |
| 42 | `stratix_registry` | registry | list | 11 | 只读 |
| 43 | `stratix_session_list` | session | list | 12 | 只读 |
| 44 | `stratix_session_get` | session | get | 13 | 只读 |
| 45 | `stratix_session_interrupt` | session | interrupt | 14 | 写 |
| 46 | `stratix_session_resume` | session | resume | 15 | 写 |
| 47 | `stratix_session_fork` | session | fork | 16 | 写 |
| 48 | `stratix_character_create` | character | create | 17 | 写 |
| 49 | `stratix_character_delete` | character | delete | 18 | 写 |
| 50 | `stratix_character_edit` | character | edit | 19 | 写 |
| 51 | `stratix_context_get` | context | get | 28.1 | 只读 |
| 52 | `stratix_context_append` | context | append | 28.2 | 写 |
| 53 | `stratix_context_compact` | context | compact | 28.3 | 写 |
| 54 | `stratix_dispatch_policy_get` | dispatch_policy | get | 29.1 | 只读 |
| 55 | `stratix_dispatch_policy_set` | dispatch_policy | set | 29.2 | 写 |
| 56 | `stratix_label_define` | label | define | 29.3 | 写 |
| 57 | `stratix_capability_get` | capability | get | 29.4 | 只读 |
| 58 | `stratix_worker_profile_set` | worker | set | 29.5 | 写 |
| 59 | `stratix_task_enqueue` | task | enqueue | 29.6 | 写 |
| 60 | `stratix_task_claim` | task | claim | 29.7 | 写 |
| 61 | `stratix_task_heartbeat` | task | heartbeat | 29.8 | 写 |
| 62 | `stratix_task_complete` | task | complete | 29.9 | 写 |
| 63 | `stratix_task_fail` | task | fail | 29.91 | 写 |
| 64 | `stratix_task_question` | task | question | 29.92 | 写 |
| 65 | `stratix_review_submit` | task | review | 29.93 | 写 |
| 66 | `stratix_goal_get` | task | get | 29.94 | 只读 |
| 67 | `stratix_goal_propose` | task | propose | 29.95 | 写 |
| 68 | `stratix_goal_advance` | task | advance | 29.96 | 写 |
| 69 | `stratix_program_create` | program | create | 29.97 | 写 |
| 70 | `stratix_program_get` | program | get | 29.98 | 只读 |
| 71 | `stratix_program_advance` | program | advance | 29.99 | 写 |
| 72 | `stratix_camera_enter_overview` | camera | enter | 30 | 写 |
| 73 | `stratix_camera_exit_overview` | camera | exit | 30.1 | 写 |
| 74 | `stratix_camera_center` | camera | center | 30.2 | 写 |
| 75 | `stratix_camera_focus_unit` | camera | focus | 30.3 | 写 |
| 76 | `stratix_vision_describe` | vision | describe | 31 | 只读 |
| 77 | `stratix_eval_confirm` | eval | confirm | 32 | 写 |
| 78 | `stratix_release_deploy` | release | deploy | 33 | 写 |
| 79 | `stratix_release_drift` | release | drift | 33.5 | 只读 |
| 80 | `stratix_escalate_report` | escalate | report | 34 | 写 |
| 81 | `stratix_escalate_get` | escalate | get | 34.1 | 只读 |
| 82 | `stratix_escalate_wait` | escalate | wait | 34.2 | 只读 |
| 83 | `stratix_team_create` | team | create | 36 | 写 |
| 84 | `stratix_team_bootstrap` | team | bootstrap | 36.5 | 写 |
| 85 | `stratix_team_wizard` | team | wizard | 36.6 | 写 |
| 86 | `stratix_mission` | mission | create/confirm/decompose/dualtrack/synthesize/status/update/checkpoint/ready/complete/halt/reopen/withdraw/cancel/suspend/resume/events | 37 | 写 |
| 87 | `stratix_task` | task | enqueue/assign/status/list/result/events/wait/approve/reject/steer/ask_progress/attach_link/discard_delivery/cancel/fail/question/checkpoint/reopen/update/get/retry/log/verify/dispatch/hold/resume | 37.1 | 写 |
| 88 | `stratix_pipeline` | pipeline | create/query/advance | 37.2 | 写 |
| 89 | `stratix_goal` | goal | propose/advance/get/link/close | 37.3 | 写 |
| 90 | `stratix_session` | session | fork/get/interrupt/list/resume | 37.4 | 写 |
| 91 | `stratix_driver` | driver | claim/status | 37.5 | 写 |
| 92 | `stratix_delivery` | delivery | merge/unmerged | 37.6 | 写 |
| 93 | `stratix_release` | release | deploy/drift | 37.7 | 写 |
| 94 | `stratix_executor` | executor | probe/verify/capability | 37.8 | 只读 |
| 95 | `stratix_dispatch` | dispatch | policy_get/policy_set | 37.9 | 写 |
| 96 | `stratix_program` | program | create/advance/get | 37.91 | 写 |
| 97 | `stratix_team` | team | bootstrap/create/wizard/roster_create/roster_edit/registry | 38 | 写 |
| 98 | `stratix_context` | context | append/compact/get | 38.1 | 写 |
| 99 | `stratix_field` | field | battlefield_snapshot/queue_status/copilot_status | 38.2 | 只读 |
| 100 | `stratix_ledger` | ledger | usage_list/reconcile_report | 38.3 | 只读 |
| 101 | `stratix_governance` | governance | review_submit/escalate_report/eval_confirm | 38.4 | 写 |
| 102 | `stratix_vision` | vision | describe | 38.5 | 只读 |
| 103 | `stratix_label` | label | define | 38.6 | 写 |

