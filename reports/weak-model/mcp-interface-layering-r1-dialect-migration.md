# MCP 接口分层 · 方言与投影迁移指南（mcp-interface-layering-r1 · 2026-12-15）

> 这份文件回答一个问题：**MCP 工具的调用契约变了什么，调用方要改什么。**
> 仓库内调用方（测试 / 提示词 / 文档）随本单适配；仓库外调用方由父会话在合并窗口同步（清单见主报告）。

## 一、参数方言：camelCase 是唯一拼写

`tools/list` 广播的 `inputSchema` 现在一律 camelCase（`missionId` / `taskId` / `baseRef` / `scopeToken` …）。
下划线拼写**不再被接受**——schema 门按 `additionalProperties: false` 拒收，错误是
`invalid_arguments` +「参数 mission_id 不是已知字段」。**不做拼写变体静默兼容**（硬切换）。

| 旧（下划线） | 新（驼峰） |
|---|---|
| `mission_id` / `mission_ids` | `missionId` / `missionIds` |
| `task_id` / `task_ids` | `taskId` / `taskIds` |
| `base_ref` / `timeout_ms` / `idle_timeout_ms` | `baseRef` / `timeoutMs` / `idleTimeoutMs` |
| `worker_id` / `wake_ticket` / `claim_epoch` | `workerId` / `wakeTicket` / `claimEpoch` |
| `scope_token` | `scopeToken` |
| `instance_id` / `project_id` / `program_id` / `session_id` | `instanceId` / `projectId` / `programId` / `sessionId` |
| `character_id` / `character_ids` / `unit_id` / `unit_ids` | `characterId` / `characterIds` / `unitId` / `unitIds` |
| `reason_code` / `pool_hint` / `goal_text` / `gate_result_ref` | `reasonCode` / `poolHint` / `goalText` / `gateResultRef` |
| `auto_confirm` / `image_gen` / `via_tool` / `max_rounds` | `autoConfirm` / `imageGen` / `viaTool` / `maxRounds` |

**返回值（回执 / 信封）的字段名基本不变**（仍是 `task_id` / `base_ref` 这类下划线形状）——
本单统一的是**入参**方言；回执字段名是既有契约的一部分，不在本次改名面里。

**唯一例外：作用域令牌 `scopeToken`**（认领回执 `stratix_task_claim` 的回执字段）。
它既是**回执字段**、又是后续调用的**入参** —— 同拼写才能被 agent 逐字复制回下一次调用
（写成 `scope_token` 的话，agent 照抄回执就会递一个 schema 门不认的键名）。
所以认领回执里是 `scopeToken`（旧的 `scope_token` 字段已不再出现），调用时也是 `scopeToken`。

### 双别名已下线

`stratix_task_assign` 的 `allow_foreign` 与 `idempotency_key` 两个下划线别名**已删除**
（此前它们与驼峰键并存、两键同给必须一致）。现在只有 `allowForeign` 与 `idempotencyKey`。

## 二、必填最小化：能从上下文推导的，不再必填

按任务寻址的工具（`stratix_task_status` / `_result` / `_heartbeat` / `_complete` / `_fail` /
`_question` / `stratix_review_submit`）在调用方带**作用域令牌**时，`taskId` 可以不传 ——
令牌绑定的那条任务就是它（协议层在 schema 门之前补上）。不带令牌的旧调用方仍须显式传 `taskId`。

`claimEpoch` 同理：带作用域令牌时缺省取令牌绑定的 epoch。

## 三、返回值默认 compact 投影

工具回执默认是 **compact** 投影：

- `null` 字段**整键丢掉**（不是留一个 null）；
- `poll`（"该调哪个工具再查一遍"的回显）丢掉；
- `from_store`（状态来自库还是世界态）丢掉；
- 冗余派生字段 `unit_count` / `automatic_reassign_limit` 丢掉。

要全量就传 `debug: true`（**每件工具都有这个可选入参**，广播在 schema 里）：

```jsonc
{"name": "stratix_task_status", "arguments": {"taskId": "t_1", "debug": true}}
```

`debug: true` 返回**未经投影**的原始载荷（含 null 字段与 poll 回显）。

## 四、双视图：tools/list 按调用方身份广播

| 端点 | 视图 | 工具面 |
|---|---|---|
| `/mcp` | 主视图（开发 / 父会话） | 全套（73 件） |
| `/mcp/copilot` | 副驾视图 | `ATLAS_COPILOT_MCP_TOOL_NAMES`（编排者用） |
| `stratix-mcp.ts`（stdio） | **worker 视图** | `WORKER_MCP_TOOL_NAMES`（10 件） |

worker 视图可见：`stratix_task_enqueue` / `_claim` / `_heartbeat` / `_status` / `_result` /
`_events` / `_complete` / `_fail` / `_question` / `stratix_context_get`。
**不可见**：`stratix_mission_*` 全套、`stratix_world_snapshot`、`stratix_usage_list`、
`stratix_driver_status`、`stratix_dispatch_policy_*`、编排写面（`stratix_delivery_merge` /
`stratix_release_deploy` / `stratix_escalate_report`）、`stratix_session_*`、`stratix_character_*`、
项目域四件（`stratix_project_register` / `_list` / `_update` / `_archive` —— 那是 driver / 副驾的动作）。

## 五、调用方改动清单

1. **入参键**：下划线 → 驼峰（上表）。
2. **负例**：`{ unknown_field: 1 }` 这类"故意不认识的键"的用例**保持下划线或驼峰都行**
   （它本来就要被拒），但断言文案里"参数 X 不是已知字段"的 X 要跟着改。
3. **断言 null 字段**：`expect(data.warning).toBeNull()` → `expect(data).not.toHaveProperty('warning')`。
4. **断言 poll 回显**：改成带 `debug: true` 调用，或断言该键不存在。
5. **作用域令牌用例**：令牌绑定的任务键可不传；`applyTaskScopeDefaults` 现在补的是**驼峰**键
   （`taskId` / `claimEpoch`）。
6. **读认领回执里令牌的代码**：`data.scope_token` → `data.scopeToken`（回执字段已改同拼写）。
7. **`stratix_usage_list` 的 `days`**：形状归一后 `days` 自带逐日序列语义 —— 不再必须配 `series=true`
   （「days 没配 series」这个错误码没有了；其余行为逐字不变）。
