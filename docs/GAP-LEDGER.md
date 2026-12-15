# GAP-LEDGER —— 缺口账本：被拒的 MCP / 界面命令自动计数留样例

> 状态：**K2 / K3 已落地**（2026-12-08，`mission_1796653799589_22`）：MCP 拒绝口与界面命令拒绝口都已入账。
> 依据：Every《Agent-native Architectures: How to Build Apps After the End of Code》——「别猜需求，看 agent 在哪失败」；owner 2026-12-07 22:29 拍板「做成任务，优先级最高」。

## 为什么要有它

今天 Stratix 的缺口全靠人工发现：派单入口被容量守门堵死、拆解子任务落 draft、验收命令依赖 `gh` —— 每一件都是有人撞了墙、再有人读日志才知道。
缺口账本把「撞墙」变成**自动留痕的事实**：每次 MCP 工具调用（K3 起含界面命令）被拒，记一条脱敏事件；`stratix_copilot_status` 给出 Top N 与最近样例；复盘时照着账本立单，而不是猜。

## 记什么

一次被拒 = 一条事件（`<dataDir>/gap-ledger.jsonl`，一行一条，**只追加**）：

| 字段 | 含义 |
|---|---|
| `at` | 发生时间（epoch 毫秒） |
| `surface` | 哪一面被拒：`mcp`（MCP 工具调用）/ `hud`（界面命令） |
| `tool` | MCP：工具名（**未知工具 = 请求里写的名字** —— 这是需求的直接证据）；HUD：命令类型（如 `mission.confirm`） |
| `code` | 错误码：MCP 附录 A 的码 / `unknown_tool` / `missing_tool_name` / core 的拒绝码 |
| `shape` | 关键参数形状：入参名的排序列表（**只有名字**） |
| `args` | 只有白名单字段的值：`character_id` / `target_character_id` / `mission_id` / `parent_id` / `task_id` / `session_id` / `instance_id` / `driver` / `origin` / `decision` / `priority` / `kind` / `action` / `mode` / `wip_limit` / `limit` / `timeout_ms` / `idle_timeout_ms` / `wait_timeout_sec`，以及**驼峰那一份**（MCP 对外参数方言已统一 camelCase）：`characterId` / `targetCharacterId` / `missionId` / `parentId` / `taskId` / `sessionId` / `instanceId` / `wipLimit` / `timeoutMs` / `idleTimeoutMs` |
| `instance_id` | 入参显式给了才有，没给记 `null`（不猜） |

聚合键 = `surface | tool | code | shape`；每个键留最近 3 条样例；Top N 按 `count` 降序 → `last_seen_at` 降序 → 键升序。

## 不记什么（红线）

- **正文一律不进账本**：`prompt` / `message` / `brief` / `persona` / `title` / 密钥一类字段只进「形状」（知道有这个字段），值与长度都不记。
- 白名单字段里**像正文的值**也不记：带空白 / 控制字符，或超过 80 码点的字符串。
- 错误文案（`message` / `hint`）、堆栈、任务输出 —— 都不记。
- **崩溃不入账**：未捕获异常（JSON-RPC `-32603`）与协议层帧错误不是「被拒」，查服务端日志。

## 落盘与读口

- 写：`src/app/services/persistence/gap-ledger-node.ts` 的 `record` 用 `appendFileSync` 只追加；**写失败不抛**（返回 `{ ok: false, error }`、告警一次、把原因留在 `summary().last_write_error`）—— 记账永远不能绑架被拒调用的回执。
- 读：`summary()` 全量读回并聚合。文件不存在 = 0 条（这是事实）；**坏行（空行 / 不是 JSON / 形状不对）与其它读失败一律抛 `GapLedgerReadError`**，绝不吞成「没有缺口」。只有末行没有换行收尾（进程写到一半被杀）算可恢复：跳过并标 `truncated_tail`。
- MCP 拒绝口：`src/stratix-gateway/mcp/server.ts` 的 `tools/call` 分发里（业务失败信封 / 未知工具 / 缺工具名 / 工具自己返回的失败信封），经 `McpHost.gapLedger` 端口；没接端口的宿主（stdio）不记。
- 副驾摘要：`stratix_copilot_status` 的 `data.gap_ledger` 三态 —— `available`（带 `entries` / `total_keys` / `file{events,bytes,truncated_tail}` / `last_write_error`，按请求的实例过滤，`instance_id` 为 `null` 的事件两侧都算）/ `unavailable`（读失败，带 `reason` —— **不表示没有缺口**）/ `not_available`（本进程没有账本存储）。
- 界面命令拒绝口：core 的 mission / task 管理器在每条拒绝路径经 `CommandRejectionPort`（`src/core/command-rejection.ts`）上报 `{ command, code, targetId, instanceId }`；组合根（`src/stratix-gateway/index.ts`）用 `src/app/services/gap-ledger-core-bridge.ts` 把 core 的码映射成账本码：`not-found` → `mission_not_found` / `task_not_found` / `unknown_character`，`limit-exceeded` → `mission_capacity_exceeded` / `task_capacity_exceeded`，`driver-rejected` → `driver_not_active`，`not-queued` → `task_not_cancellable`，空标题 / 空指令 / 指令过长 / 空 note → `invalid_arguments`；`illegal-transition` / `dependencies-unmet` / `children-incomplete` / `decompose-rejected` 原样保留。对人的 Notice 与状态迁移一个字符没动。

## 与其它留痕的分工

| 留痕 | 管什么 | 不管什么 |
|---|---|---|
| 缺口账本（本文） | **被拒**的调用：谁、哪一面、什么码、什么形状 | 成功的调用、任务过程 |
| 编组任务检查点（`stratix_mission_checkpoint`） | 一条编组任务的过程结论 | 别的任务、被拒事实 |
| 会话事件（`session_events` 表） | 互聊 / 外部会话的消息流 | MCP 调用 |
| Atlas 副驾审计（`atlas-copilot-audit.jsonl`） | 副驾自己的调度留痕 | 公共 MCP 端点 |

## 复盘节奏（给自动驾驶）

1. 每轮自动驾驶读一次 `stratix_copilot_status` 的 `gap_ledger`。
2. 同一个键**一天内 ≥ 3 次**，或出现 `unknown_tool`（agent 在找一个不存在的工具）⇒ 立一条编组任务（P1 起，按影响面定级），brief 里贴样例。
3. 立单后在当轮战报里写明「来自缺口账本」；补齐工具或改判 `UI_ONLY` 的当天把账本里对应的键记进任务检查点（账本本身不改写、不清零）。

## 已知边界

- 账本只追加、不轮转；`file.bytes` 随摘要带出，增长看得见。超过 8 MiB 时的归档策略待立单（当前每天只有几十条事件）。
- `instance_id` 只在入参显式给出时记录；按实例过滤时 `null` 的事件两侧都算。
- `mission.assign` 的「忽略了 N 个不存在的单位」是部分成功，不入账；`character.*` / `session.*` 命令的拒绝口尚未接（按复盘需要再补）。
