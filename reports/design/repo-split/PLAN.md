# Stratix World 拆仓规划

> 角色：衡镜（Stratix 高级产品与工程 worker）· 任务：`task_1797484483100_13`
> 性质：纯报告、零代码改动；唯一交付物为本文件。
> 定案前提：现有 `stratix` 留服务端（core / service / gateway / MCP / task-engine / CLI，直接推广）；新仓 **Stratix World** 放 UI / HUD / Electron / 画布。

**开工基线与证据纪律**

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797484483100_13/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797484483100_13
$ git rev-parse HEAD origin/master
8987c666385f78b02245cbdabcc822c50ceae7c5
8987c666385f78b02245cbdabcc822c50ceae7c5
```

本报告的源码、计数和清单均锚定 `origin/master@8987c666`。输入结论直接引用，不重复复核：

- `reports/design/phaser-pixi-migration/ASSESSMENT.md` §1：35 个 `src/` 文件直接 import Phaser；World 改造面为 `world/**`、`app/**` 和少量 e2e，HUD 运行时没有 Phaser import。
- `docs/SERVICE-SPLIT-PLAN.md` §5：七条铁律；尤其真相唯一、裁决在 core、HUD/world 只依赖契约、SQLite 独占写、保留 dev 回退。
- `reports/design/render-review-independent/OPINION.md` §7：渲染栈选型与拆仓是两项决策；本计划不包含 Phaser→Pixi 的迁移工作。

## 归属盘点

### 统计口径与复算命令

文件数只算 Git 跟踪文件；LOC 用 `git grep -I` 统计文本行，二进制文件计入文件数、不计 LOC；包含仓内测试和夹具。core 耦合度写作 **F/S**：F = 含指向 `src/core` 的 import/export 的文件数，S = 对应语句数；`stratix-core` 不算 `core`。文档中的代码片段不算真实依赖。

```bash
# src 明细（ROOT=origin/master；下述循环逐目录执行）
git ls-tree -d --name-only origin/master:src
git ls-tree -r --name-only origin/master -- src/<dir> | wc -l
git grep -I -h '^' origin/master -- src/<dir> | wc -l
git grep -I -l -E "['\"](@/core|(\.\./)+core)(/|['\"])" origin/master -- src/<dir> | wc -l
git grep -I -E "['\"](@/core|(\.\./)+core)(/|['\"])" origin/master -- src/<dir> | wc -l

# 根目录同理；scripts/tests/e2e 的 core 路径用 (@/core|../src/core)
git ls-tree -d --name-only origin/master
git ls-tree -r --name-only origin/master -- <dir> | wc -l
git grep -I -h '^' origin/master -- <dir> | wc -l
git grep -I -l -E "['\"](@/core|(\.\./)+src/core)(/|['\"])" origin/master -- <dir> | wc -l
git grep -I -E "['\"](@/core|(\.\./)+src/core)(/|['\"])" origin/master -- <dir> | wc -l

# 仓根文件（33 个，19,175 行）
git ls-tree origin/master | awk '$2 == "blob" {n++} END {print n}'
git ls-tree origin/master | awk '$2 == "blob" {print $4}' |
  while IFS= read -r f; do git grep -I -h '^' origin/master -- "$f"; done | wc -l
```

### `src/` 每个一级目录

| 目录 | 归属 | 文件 | LOC | core F/S | 拆仓判断 |
|---|---|---:|---:|---:|---|
| `src/agent-platform` | server 留守 | 35 | 3,067 | 0/0 | Agent 提供商与执行基础。 |
| `src/app` | **拆分** | 586 | 184,030 | 301/724 | `main/dev/demo/fx` 和客户端适配器迁 World；执行、编排、存储服务留 server。 |
| `src/architecture` | 按被测对象拆分 | 12 | 2,122 | 2/4 | 架构测试随被测模块走；跨仓规则进契约 CI。 |
| `src/core` | server 留守 + 契约发包 | 229 | 63,259 | 1/2¹ | runtime/store/managers 留 server；`types.ts` 等纯契约进 `@stratix/contracts`。 |
| `src/electron` | World 迁移 | 6 | 2,574 | 2/3 | 可重启视图壳；生产不得持有写库和执行环。 |
| `src/hud` | World 迁移 | 293 | 103,932 | 212/361 | HUD 全部迁移；只经契约和客户端端口取数。 |
| `src/stratix-agent` | server 留守 | 52 | 10,668 | 0/0 | Agent runtime。 |
| `src/stratix-core` | server 留守 | 50 | 6,936 | 0/0 | 旧核心服务/协议，和新 `src/core` 分开处理。 |
| `src/stratix-data-store` | server 留守 | 8 | 1,734 | 0/0 | 数据访问。 |
| `src/stratix-database` | server 留守 | 11 | 4,135 | 0/0 | SQLite；只能由 service 写。 |
| `src/stratix-gateway` | server 留守 + 契约发包 | 265 | 103,372 | 156/475 | gateway/service/MCP/REST/WS 全留；仅 world-sync 纯契约发包。 |
| `src/stratix-lra-bridge` | server 留守 | 3 | 358 | 0/0 | LRA 桥。 |
| `src/stratix-nocodb` | server 留守 | 3 | 563 | 0/0 | 后端集成。 |
| `src/stratix-openclaw-adapter` | server 留守 | 10 | 2,385 | 0/0 | OpenClaw 适配。 |
| `src/stratix-orchestration` | server 留守 | 16 | 3,760 | 0/0 | 编排遗留模块按冻结架构继续留 server。 |
| `src/stratix-tailscale` | server 留守 | 6 | 943 | 0/0 | 网络与节点能力。 |
| `src/world` | World 迁移 | 207 | 51,720 | 127/211 | 画布、场景、外观、`WorldScenePort` 全迁移。 |

¹ `src/core` 自身的 1/2 是仓内跨路径引用，不表示对外耦合；core 内部相对 import 不重复计数。

`src/app` 必须再细分，不能整目录归任一仓：

| 子目录 | 归属 | 文件 | LOC | core F/S |
|---|---|---:|---:|---:|
| `src/app/main` | World | 11 | 4,125 | 7/19 |
| `src/app/dev` | World | 6 | 987 | 3/7 |
| `src/app/demo` | World | 1 | 139 | 0/0 |
| `src/app/fx` | World | 3 | 284 | 2/2 |
| `src/app/services` | 按文件组拆分 | 301 | 88,689 | 144/292 |
| `src/app/__tests__` | 按被测对象拆分 | 262 | 89,733 | 145/404 |

### 全仓根目录

“拆分”表示按后面的精确映射进入两仓，不是再建第三个产品仓；契约源码由 server 持有并发布 npm 包。

| 根目录 | 归属 | 文件 | LOC | core F/S |
|---|---|---:|---:|---:|
| `.github` | 双仓拆分 | 3 | 95 | 0/0 |
| `.opencode` | server 为主，World 复制必要开发配置 | 28 | 3,182 | 0/0 |
| `.vscode` | 双仓拆分 | 1 | 22 | 0/0 |
| `assets` | World | 15 | 9,265 | 0/0 |
| `bin` | server（CLI） | 1 | 54 | 0/0 |
| `docs` | 按主题拆分；契约文档随 server | 1,110 | 201,296 | 0/0† |
| `e2e-tests` | 按验收边界拆分 | 71 | 14,974 | 7/14 |
| `features` | server | 1 | 186 | 0/0 |
| `packages` | server；task-engine 发 npm | 49 | 9,814 | 0/0 |
| `playwright-report` | 生成物，双仓各自重建 | 1 | 85 | 0/0 |
| `plugins` | server | 10 | 1,167 | 0/0 |
| `public` | World | 49 | 0（二进制） | 0/0 |
| `pythagora-core` | server 数据遗产 | 1 | 0（二进制） | 0/0 |
| `reports` | 按主题拆分 | 2,995 | 624,764 | 16/24† |
| `scripts` | 按职责拆分 | 94 | 28,329 | 18/31 |
| `spike` | World（渲染实验） | 28 | 3,373 | 0/0 |
| `src` | 见上表 | 1,792 | 545,558 | 见上表 |
| `tests` | 按被测对象拆分 | 145 | 39,571 | 3/3 |
| `texture-previews` | World 生成证据 | 61 | 0（二进制） | 0/0 |
| `tools` | World（纹理生成器） | 56 | 2,557 | 0/0 |
| `vendor` | World（`vendor/pixelfx`） | 302 | 46,323 | 4/6 |
| 仓根文件 | 双仓拆分 | 33 | 19,175 | — |

† `docs/reports` 的命中可能是示例代码，不作为运行依赖；搬移时仍按主题归档，不能借“零运行依赖”把契约文档全部塞进 World。

## 契约化方案

### world-sync 协议现状与守卫

实现源：`src/stratix-gateway/api/websocket/world-sync/protocol.ts`；传输源：同目录 `session.ts`、`endpoint.ts`；规范：`docs/WORLD-SYNC.md`。

当前协议为 **v3，接受 v1–v3**，端点 `/ws/world-sync`，JSON 文本帧。消息型共 7 个：

| 消息 | 方向 | 当前语义 |
|---|---|---|
| `hello` | World→server | `protocolVersion + clientId` 注册；成功立即发全量 snapshot。 |
| `snapshot` | server→World | 全量 `WorldStateWire + seq`，`selectionGroups` 从 Map 摊平为数组；`delta` 恒 null。 |
| `command.forward` | World→server | `HudCommand` 唯一命令写口。 |
| `command.ack` | server→World | 点对点回执；失败必有 error，成功不得带 error。 |
| `event.forward` | World→server | 世界事件上行，fire-and-forget。 |
| `event.push` | server→World | core 裁决结果/视图指令下行，fire-and-forget。 |
| `error` | server→World | 信封错误；版本不兼容则报错并断开。 |

源码中的事件白名单是：

- 上行 6 条：`unit.click`、`selection.box`、`unit.move`、`camera.director`、`unit.chat.open`、`unit.focus-fire`。
- 下行 11 条：`unit.position`、`camera.overview`、`camera.exit-overview`、`unit.focus`、`focus.unit`、`camera.center`、`camera.shake`、`task.retry.requested`、`task.retry.succeeded`、`task.retry.failed`、`exp.gained`。
- 两集合由 `UpstreamDownstreamEventOverlap` 在编译期强制互斥，防止 service→client→service 回环。
- `docs/WORLD-SYNC.md` 仍写上行 5 条、下行 7 条，已经落后于源码；拆仓前必须从常量生成文档清单，不能再手抄。

已有守卫可原样抽入契约包：封闭消息词表、6 个错误码、`isWorldSyncMessage` 及各消息守卫、`isHudCommand` 的命令词表门、上行/下行载荷形状门、ack 不变式、协议版本区间、Map↔wire 转换、`encodeMessage` / `decodeMessage` / `decodeMessageBytes`、session 的方向门和“先 hello 再写”门。

拆仓必须补的守卫：

1. **单源包**：上述纯函数与 `core/types.ts` 同包发布；server 的 endpoint 和 World 的 remote-store 都 import 同一版本，禁止复制协议文件。
2. **golden frames**：v1/v2/v3 每种消息各留合法帧、坏形状帧、错误方向帧；两仓 CI 对同一 fixtures 跑 encode/decode。
3. **版本能力门**：当前 `session.ts` 只校验版本区间，没有保存协商版本并裁剪下行消息。M0 必须保存 `negotiatedProtocol`，v1 连接不收 `event.forward` 能力对应的写入口，v1/v2 连接不收 `event.push`；否则“接受旧版”只是握手口号。
4. **词表一致性**：编译期穷尽断言继续保留；CI 校验消息数组、文档生成物、MCP 工具数和 REST 路由快照。
5. **跨仓 e2e**：重连全量覆盖、未附着不伪装空态、ack 超时不重发、事件白名单互斥、SQLite 仅 service 写。
6. **WorldScenePort**：留在 World 的 `world/bridge/bus-adapter.ts`，作为画布端口；HUD 不 import Phaser、World 不 import server 内部 service。其现有快照/事件分组已足够作为拆仓缝，不把 Phaser 类型泄入契约包。

复算：

```bash
git grep -n -E 'WORLD_SYNC_PROTOCOL_VERSION|WORLD_SYNC_MIN_PROTOCOL_VERSION|WORLD_SYNC_MESSAGE_TYPES' origin/master -- src/stratix-gateway/api/websocket/world-sync/protocol.ts
for kind in FORWARDABLE_WORLD_EVENT_TYPES PUSHABLE_WORLD_EVENT_TYPES; do git show origin/master:src/stratix-gateway/api/websocket/world-sync/protocol.ts | awk -v kind="$kind" '$0 ~ "export const " kind {on=1;next} on&&/^\] as const;/{on=0} on&&/,/{n++} END{print n}'; done  # 6 / 11
git grep -n -E '^export function (is|decode|encode|toWire|fromWire)' origin/master -- src/stratix-gateway/api/websocket/world-sync/protocol.ts
```

### MCP 工具面清单

MCP 协议版本为 `2024-11-05`；`serverInfo.name = "stratix"`，当前 `MCP_SERVER_VERSION=0.1.0`。注册表保证确定性排序、重名失败、统一 schema 门；中央 scope guard 是授权边界，worker/copilot 白名单只是可用性边界。

主面 `/mcp` 的 `DEFAULT_MCP_TOOLS` 共 **76** 件，按域展开如下（前缀 `stratix_` 省略）：

- 世界/驱动：`world_snapshot`；`driver_status`、`driver_claim`。
- 项目：`project_register`、`project_list`、`project_update`、`project_archive`。
- 任务与交付：`task_assign`、`task_status`、`task_result`、`task_list`、`task_wait`、`unmerged_deliveries`、`task_events`、`reconcile_report`、`task_discard_delivery`、`delivery_merge`、`task_cancel`、`task_steer`、`task_approve`、`task_reject`。
- 编组任务：`mission_create`、`mission_decompose`、`mission_dualtrack`、`dualtrack_synthesize`、`mission_status`、`mission_update`、`mission_checkpoint`、`mission_confirm`、`mission_withdraw`、`mission_cancel`、`mission_complete`、`mission_reopen`、`mission_halt`。
- 对话/编排状态：`chat_send`、`mission_ready`、`copilot_status`、`usage_list`、`registry`。
- 会话：`session_list`、`session_get`、`session_interrupt`、`session_resume`、`session_fork`。
- 角色：`character_create`、`character_delete`、`character_edit`。
- 上下文：`context_get`、`context_append`、`context_compact`。
- 调度与能力：`dispatch_policy_get`、`dispatch_policy_set`、`label_define`、`capability_get`、`worker_profile_set`。
- 拉取式工作：`task_enqueue`、`task_claim`、`task_heartbeat`、`task_complete`、`task_fail`、`task_question`、`review_submit`。
- goal：`goal_get`、`goal_propose`、`goal_advance`。
- program：`program_create`、`program_get`、`program_advance`。
- 相机：`camera_enter_overview`、`camera_exit_overview`、`camera_center`、`camera_focus_unit`。
- 其它：`vision_describe`、`eval_confirm`、`release_deploy`、`escalate_report`。

扩展注册表 `ATLAS_MCP_TOOLS` 另有 **12** 件：`atlas_snapshot`、`atlas_agent_move`、`atlas_joint_debug_start`、`atlas_joint_debug_status`、`atlas_joint_debug_advance`、`atlas_dispatch`、`atlas_dispatch_status`、`integration_run`，以及副驾专用 `memo_list/get/set/delete`。全部唯一 ToolSpec 合计 88 件。

三个实际视图：

| 视图 | 件数 | 口径 |
|---|---:|---|
| 主面 HTTP `/mcp` | 76 | 全量 `DEFAULT_MCP_TOOLS`。 |
| 副驾 HTTP `/mcp/copilot` | 60 | `ATLAS_COPILOT_MCP_TOOL_NAMES` 白名单；含 Atlas、memo，排除 worker 认领/结局等工具。 |
| worker stdio | 10 | `task_enqueue/claim/heartbeat/status/result/events/complete/fail/question` + `context_get`。 |

复算：

```bash
git show origin/master:src/stratix-gateway/mcp/__tests__/server-version.test.ts | awk '/toBe\([0-9]+\)/{print}'
git grep -h -E "name: 'stratix_" origin/master -- 'src/stratix-gateway/mcp/tools/*.ts' | awk -F"'" '{print $2}' | sort -u | wc -l  # 88
git show origin/master:src/stratix-gateway/mcp/copilot.ts | awk "/^[[:space:]]*'stratix_/{n++} /^[[:space:]]*\.\.\.MEMO_MCP_TOOL_NAMES/{n+=4} END{print n}"  # 56 个字面项 + 4 个 memo = 60
git show origin/master:src/stratix-gateway/mcp/worker.ts | awk "/^export const WORKER_MCP_TOOL_NAMES/{on=1;next} on&&/^\];/{on=0} on&&/'stratix_/{n++} END{print n}"  # 10
```

拆仓后这些工具仍全部由 server 持有；World 不内嵌 MCP server。`tools/list` 快照和 76/60/10 三个数量钉子必须在 server CI 保留，契约变更时同时跑真实 `initialize` 和 `tools/call`，不能只检查 TypeScript。

### REST API 清单

实测 `src/stratix-gateway` 有 **147** 个 `router/app.(get|post|put|patch|delete)` 注册点，其中 145 个 REST 注册点、2 个 MCP 传输方法。`agent.ts` 的 14 个处理器同时挂载到 `/api/stratix/agent` 和 `/api/stratix/config/agent`，下表只展开一次。

| 挂载前缀 | 数 | 方法与相对路径（同组方法合并写） |
|---|---:|---|
| `/health`、`/api/health` | 2 | GET 两个健康探针。 |
| `/api/stratix/agent`（另双挂载 `/api/stratix/config/agent`） | 14 | POST `/create`,`/test-connection`,`/chat`；PUT `/save`,`/update`；GET `/get`,`/list`,`/transcript`,`/usage`,`/:agentId/messages/search`,`/:agentId/messages`；DELETE `/delete`,`/:agentId/messages`。 |
| `/api/agent` | 5 | GET `/:agentId/tasks`；POST `/:agentId/tasks/claim`,`/:agentId/tasks/:taskId/start`,`/:agentId/tasks/:taskId/complete`,`/:agentId/tasks/:taskId/fail`。 |
| `/api/agents/orchestration` | 10 | POST `/register`,`/start`,`/stop/:agentId`,`/pause/:agentId`,`/resume/:agentId`,`/stop-all`；GET `/state/:agentId`,`/usage/:agentId`,`/active`,`/project/:zoneId`。 |
| `/api/stratix/command` | 4 | POST `/execute`,`/cancel`；GET `/commands`,`/status`。 |
| `/api/stratix/config/template` | 10 | GET `/list`,`/preset`,`/custom`,`/:agentId`；POST `/create`,`/apply/:type`,`/import`,`/export`；PUT `/:agentId`；DELETE `/:agentId`。 |
| `/api/stratix/texture` | 3 | POST `/upload`；GET `/check/:filename`；DELETE `/:filename`。 |
| `/api/stratix/openclaw` | 16 | POST `/connect`,`/ws-connect`,`/disconnect`,`/connections`,`/connections/check`,`/connections/:id/connect`,`/connections/:id/disconnect`；GET `/test`,`/connections`,`/connections/list`,`/connections/:id`,`/tailscale/nodes`,`/status`,`/status/:id`；PUT `/connections/:id`；DELETE `/connections/:id`。 |
| `/api/lra` | 8 | POST `/init`,`/tasks`,`/tasks/:taskId/claim`,`/tasks/:taskId/heartbeat`,`/tasks/:taskId/publish`；PUT `/tasks/:taskId/status`；GET `/tasks`,`/tasks/:taskId`。 |
| `/api/tasks` | 6 | POST `/:id/evaluation`,`/:id/evaluation/confirmation`,`/:id/evaluation/halt`；GET `/:id/result`,`/:id/wait`,`/`。 |
| `/api/rate-limit` | 1 | GET `/channels`。 |
| `/api/needs-you` | 1 | GET `/`。 |
| `/api/copilot-events` | 1 | GET `/`。 |
| `/api/escalation-chain` | 1 | GET `/deliveries`。 |
| `/api/team-plans` | 3 | POST `/`,`/:id/execute`；GET `/:id`。 |
| `/api/team-previews` | 3 | POST `/`,`/:id/confirm`；GET `/:id`。 |
| `/api/drivers` | 3 | GET `/`,`/:instanceId`；PUT `/:instanceId`。 |
| `/api/preferences` | 8 | GET `/`,`/context`,`/onboarding`,`/model`；PUT `/context`,`/onboarding`,`/model`；POST `/model/test`。 |
| `/api/agents` | 1 | GET `/manifests`。 |
| `/api/skills` | 19 | GET `/builtin`,`/builtin/categories`,`/`,`/:skillId`,`/installs/:agentId`,`/learned/:agentId`,`/audit`,`/audit/:agentId`,`/audit/log/:logId`；POST `/`,`/installs`,`/learned`；PUT `/:skillId`,`/learned/:skillId/:agentId/practice`,`/learned/:skillId/:agentId/certify`；DELETE `/:skillId`,`/installs`,`/learned/:skillId/:agentId`,`/audit`。 |
| `/api/atlas` | 13 | GET `/`,`/joint-debug`,`/joint-debug/:orchestrationId`,`/copilot-agent`,`/copilot/audit`,`/copilot/history`,`/copilot/:requestId`；POST `/instances`,`/joint-debug`,`/copilot`,`/agents/:unitId/move`；PUT `/copilot-agent`；PATCH `/instances/:instanceId`。 |
| `/api/storage` | 13 | 读：GET `/tasks/:id/output`,`/chat/:characterId`,`/tasks/:characterId`,`/task-stats`,`/exp-events/:characterId`,`/growth-overview`,`/sessions`,`/sessions/:id/events`；写：POST `/chat`,`/exp-events`,`/tasks`,`/task-timeline`,`/manual-placements`。 |
| `/mcp`、`/mcp/copilot` | 2 注册点 | 两个挂载各 POST `/`（调用）和 GET `/`（能力/传输信息）；业务仍属 MCP，不计入 REST 工具数。 |

另有静态 `GET /textures/*` 和前端静态文件 fallback，不在上述路由正则计数内。拆仓后纹理上传/检查/删除仍是 server API；World 通过可配置 URL 读 `/textures/*`，不得依赖两仓共享文件系统。

复算：

```bash
git grep -n -E '(router|app)\.(get|post|put|patch|delete)\(' origin/master -- src/stratix-gateway
git grep -E '(router|app)\.(get|post|put|patch|delete)\(' origin/master -- src/stratix-gateway | wc -l  # 147
git grep -n 'app.use(' origin/master -- src/stratix-gateway/index.ts
```

### 共享类型与独立发包策略

World 侧（`app/hud/world/electron`）对 `core/types` 的实测耦合为 **486 文件、509 条 import/export 语句、129 个符号**。符号清单如下（包含该文件导出的类型、常量和纯函数）：

```text
AGENT_KINDS, APPEARANCE_BODY_TYPES, AgentDetectionStatus, AgentDetectionTier,
AgentKind, AgentLinkPhase, AgentLinkView, AppearanceBodyType,
AppearancePartSelection, AppearancePartValue, ArchiveResult, Bounds,
BuiltinAgentKind, CAPABILITY_DIMENSIONS, CameraState, CameraViewMode,
CapabilityDimension, CharacterAppearance, CharacterPose, CharacterTask,
CharacterView, ClickMods, ConfirmDecision, CustomAgentKind,
DEFAULT_CLAIM_LEASE_MS, DEFAULT_GOAL_MAX_ROUNDS, DEFAULT_INSTANCE_ID,
DEFAULT_MISSION_PRIORITY, DEFAULT_TASK_IDLE_TIMEOUT_MS,
DEFAULT_TASK_MAX_OUTPUT_EVENTS, DEFAULT_TASK_TIMEOUT_MS, DETECTABLE_AGENT_KINDS,
DetectableAgentKind, DetectedAgent, ExpSource, GoalPhase, HudCommand, InfoLayer,
InstanceInspection, InstanceLoaderPort, LinkState, LocaleId, MAX_CHARACTERS,
MAX_CHARACTER_NAME_LEN, MAX_CONTROL_GROUP_SLOT, MAX_EXTERNAL_SESSION_ID_LEN,
MAX_GOAL_RATIONALE_LEN, MAX_GOAL_ROUNDS, MAX_GOAL_TEXT_LEN, MAX_MISSIONS,
MAX_PROJECT_INSTANCES, MAX_SESSIONS, MAX_TASKS, MAX_TASK_PROMPT_LEN,
MIN_CONTROL_GROUP_SLOT, MISSION_PRIORITIES, MISSION_TITLE_PENDING,
ManualPlacementRecord, ManualPlacementScope, MissionBrief, MissionCheckpoint,
MissionPhase, MissionPriority, MissionView, NOTICE_TTL_MS, Notice, NoticeLevel,
PULL_TASK_UNASSIGNED_CHARACTER_ID, PipelineSpec, PipelineStepSpec, Point,
PortResult, ProjectArchivePort, ProjectInstanceId, ProjectInstanceView,
ProjectStatus, ProjectView, REPLAY_CONTROL_BEAT_KIND, ReplayBeat, ReplayBeatKind,
ReplayControlKind, ReplayPoseSnapshot, ReplaySampleFrame,
STRATIX_CONTEXT_TOGGLE_KEY, STRATIX_NAMETAGS_TOGGLE_KEY,
STRATIX_NOTIFICATIONS_TOGGLE_KEY, ScreenId, SelectionState, SessionKind,
SessionRecord, SessionStatus, SoundCue, TASK_DIFFICULTIES, TASK_FAMILIES,
TASK_PLAN_WAIT_MARKER, TASK_RISKS, TaskClaim, TaskDeliveryContract,
TaskDifficulty, TaskFamily, TaskGoal, TaskLabels, TaskLinkRecord, TaskPipeline,
TaskRetryResult, TaskRisk, TaskSource, TaskSpec, TaskStatus, TaskTimelineEntry,
TaskTimelineEventType, TaskWorkspaceSpec, UnitCapabilitiesView, UnitPose,
UnitStatus, UnitView, ViewportSize, WORLD_BOUNDS, WorldEvent, WorldState,
appearancePartItemId, appearancePartVariant, buildCustomAgentKind,
customAgentIdOf, isBindableAgentKind, isCustomAgentKind, isGoalPhase,
isLinkState, taskTimelineDay
```

此外还有显著运行时耦合：`core/store` 142 语句/141 文件、`core/bus` 115/113、`core/runtime` 24/24。故不能只把 `types.ts` 拷给 World 就宣布完成：remote-store 所需的初始状态和本地事件总线要抽成纯客户端运行件；`core/runtime` 和 server managers 则由 service 端口替代。

复算脚本（直接读 Git 对象，去注释后解析 import/export）：

```bash
python - <<'PY'
import re, subprocess
rev='origin/master'; roots=['src/app','src/hud','src/world','src/electron']; out=set(); type_files=set(); statements=0
files=subprocess.check_output(['git','ls-tree','-r','--name-only',rev,'--',*roots],text=True).splitlines()
pat=re.compile(r"\b(?:import|export)\b([^;]*?)\s+from\s*['\"](?:@/core|(?:\.\./)+core)/types['\"]",re.S)
for f in files:
  if not f.endswith(('.ts','.tsx','.js','.mjs')): continue
  text=subprocess.check_output(['git','show',f'{rev}:{f}'],text=True)
  text=re.sub(r'/\*[\s\S]*?\*/|//[^\n]*','',text)
  for m in pat.finditer(text):
    type_files.add(f); statements += 1
    b=re.search(r'\{([\s\S]*)\}',m.group(1))
    if b:
      for x in b.group(1).split(','):
        x=re.sub(r'^\s*type\s+','',x.strip()).strip()
        if re.match(r'^[A-Za-z_$][\w$]*(?:\s+as\s+[A-Za-z_$][\w$]*)?$',x): out.add(x.split()[0])
print(f'files={len(type_files)} statements={statements} symbols={len(out)}')  # 486 / 509 / 129
PY
for m in store bus runtime; do
  git grep -I -l -E "['\"](@/core|(\.\./)+core)/$m['\"]" origin/master -- src/app src/hud src/world src/electron | wc -l
  git grep -I -E "['\"](@/core|(\.\./)+core)/$m['\"]" origin/master -- src/app src/hud src/world src/electron | wc -l
done
```

**三选一决策：npm 包。** 由 server 仓发布私有或公共 npm 包 `@stratix/contracts`，World 在 lockfile 中精确钉版；同时发布既有 `@stratix-rts/task-engine`，contracts 对它声明精确依赖。理由：

- 单一源码、SemVer、CI 可缓存、可回溯，最适合 129 个符号和 world-sync 双消费者。
- 打包副本会在每次修复后产生第二个事实源，正是本次要消除的漂移。
- git submodule 能固定 SHA，却没有语义版本和独立 API 门禁，双仓发布会退化为手工同步提交指针。

包的边界：

1. `@stratix/contracts`：`core/types.ts`、world-sync 纯协议、wire DTO、共享冻结常量、`CoreStore`/`StateListener` 等接口、无 IO 的初始状态与本地 bus 小运行件；不得 import Electron、DOM、Phaser、Express、SQLite 或 Node IO。
2. `@stratix-rts/task-engine`：任务/编组任务类型和状态机，继续由 server 持有。
3. `@stratix/service`（内部 dev 包）：server 构建产物，仅供 World 的 `STRATIX_REMOTE!=1` 本地回退模式使用，作为 devDependency；生产 World 只依赖 contracts + WS/REST，CI 禁止把 service/core runtime 打进 Electron 生产包。
4. REST 共享 DTO：`app/services/task-result.ts` 的返回信封、`team-plan*.ts` 的请求/响应类型和 `session-history` 常量拆到 contracts；`team-plan` 的 core 执行逻辑和 `team-plan-execution.ts` 留 server。其它 `core/**` 不整树发包，按 import closure 逐项判为纯契约或 server 端口。

### 客户端—服务端版本兼容矩阵

版本分四层，不拿应用版本替代协议版本：

- `world-sync` 整数协议：新增消息型升主版本；可选字段/事件能力按 additive 规则演进并显式协商。
- contracts SemVer：破坏性类型/wire 变化升 major，additive 升 minor，守卫/文档修复升 patch。
- MCP：传输协议 `2024-11-05` + `serverInfo.version`；工具通过 `tools/list` 发现，客户端不得硬编码 76/60/10 为永久承诺。
- REST：当前无 URL 版本；M0 在健康响应增加 `apiVersion=1`、`serverVersion`、`contractsVersion`，additive 不改 v1，破坏性另立 `/api/v2`，旧面至少保留一个 server 大版本。

world-sync 目标矩阵：

| World ↓ / server → | v1 | v2 | v3（当前） |
|---|---|---|---|
| v1 | 基本 snapshot/command | 基本能力可用 | 基本能力可用；server 不得下推 v2/v3 专属帧 |
| v2 | `unsupported_version`，不静默降级 | +`event.forward` | +`event.forward`；不得下推 `event.push` |
| v3 | `unsupported_version` | `unsupported_version` | +`event.push` 全能力 |
| 高于 server 当前版 | `unsupported_version` + close 1002 | 同左 | 同左 |

发布支持窗口为 **server N 支持 World N 与 N-1；World N 支持 server N 与 N-1**。`hello` 可 additive 增加 `clientVersion/contractsVersion/capabilities`，snapshot 可 additive 增加 `serverVersion/contractsVersion/capabilities`；不新增 `hello.ack` 消息型。缺字段按旧版处理，不伪造能力。不兼容、contracts major 不匹配或必需能力缺席时，World 显示明确的不可用原因。

## 拆仓步骤

### 阶段 0：冻结与搬移清单

1. 打 `pre-world-split` 标签，保留原仓只读镜像；记录 `origin/master` SHA、所有在途分支/WIP 和 npm 依赖锁。
2. 先收编审计链 R3 与千问车道 WIP，或明确把它们完整迁移为 server 新仓分支；历史重写期间暂停新 merge。
3. 生成 `move-manifest.tsv`：`原路径、目标仓、目标路径、类别`；用集合校验“并集=原跟踪文件、交集=空”，生成物单独列入删除/重建清单。
4. 先生成跨仓契约测试并在原仓跑通，再删除任何文件。原仓 CI 保留到双仓各至少 3 次主干全绿。

### 阶段 1：机械搬移（目录→目标仓）

**server 仓：**

- 整目录保留：`src/{core,agent-platform,stratix-agent,stratix-core,stratix-data-store,stratix-database,stratix-gateway,stratix-lra-bridge,stratix-nocodb,stratix-openclaw-adapter,stratix-orchestration,stratix-tailscale}`。
- `src/app/services/**` 默认留 server，**扣除下面 World 清单和 contracts 清单**；包括 `cli-transport/**`、Node persistence、task/mission/dispatch/atlas/integration/goal/program 等服务。
- `packages/task-engine/**`、`bin/**`、`plugins/**`、`features/**`、`pythagora-core/**` 留 server。
- `src/app/__tests__`、`src/architecture`、`tests` 中以上述 server 源码为被测对象的测试留 server；`tests/{agent-platform,runtime,stratix-agent,stratix-core,stratix-data-store,stratix-database,stratix-gateway,stratix-openclaw-adapter,stratix-orchestration}` 直接留 server。
- 脚本留 server：`stratix-*`、`sac-*`、`detect-agents.ts`、`dsh-endpoint-smoke.ts`、`migrate-*`、`rehearse-*`、`verify-*`、`start-gateway-verified.mjs`、`restart-backend.sh`、`smoke-{agent-link,chat-service,cli-transport,service,session-storage,storage,world-sync}.ts/mjs`、`runtime-paths.mjs` 及对应 `__tests__`。
- 文档保留 service/core/gateway/MCP/LRA/agent/dispatch/governance/storage 主题；`docs/{SERVICE-SPLIT-PLAN,WORLD-SYNC,MCP-SPEC}.md` 随 server/contracts。报告保留 weak-model、release、capability、sac 和服务端设计。

**World 仓：**

- 整目录迁移：`src/{hud,world,electron}`、`src/app/{main,dev,demo,fx}`、`assets/**`、`public/**`、`spike/**`、`tools/**`、`vendor/pixelfx/**`。其中 `main-entry.ts` 先拆成两个组合根：生产远程路径只 import World 客户端和 contracts；本地回退路径才动态 import 同版 `@stratix/service`，不得把现有 task/chat/pipeline/progression/health-monitor 等 server 静态 import 原样带入生产包。
- `src/app/services` 中迁移这些客户端文件：
  - `remote-store/**`；
  - `appearance-environment.ts`、`appearance-preview-game.ts`、`appearance-preview-service.ts`、`character-bake-service.ts`、`character-bake-store.ts`、`unit-sprite-source.ts`；
  - `backend-preferences.ts`、`backend-preferences-client.ts`、`world-focus-navigation.ts`、`world-navigation-preferences.ts`、`day-replay.ts`；
  - HTTP/IPC 客户端：`agent-manifest-client.ts`、`atlas-gateway-port.ts`、`gateway-link.ts`、`task-board-client.ts`、`team-plan-client.ts`、`copilot-agent-client.ts`、`chat-transport-bridge.ts`、`session-history/**`（共享 DTO/常量先抽 contracts）；
  - UI 纯解析/展示：`task-report.ts`、`team-request-parser.ts`；所需的 server 记录类型先抽 DTO，不能反向 import task-service/chat-service 实现；
  - 本地回退的 renderer persistence 适配：`persistence/{agent-health-record,character-record,chat-history,exp-record,game-save-coordinator,pipeline-record,session-external-ref-client,task-record}.ts`。
- `src/app/__tests__` 中以上述 World 文件、`hud/world/electron` 或 Phaser 为被测对象的测试迁 World；同时 import server 内部实现的集成测试移到跨仓 e2e，不复制 server 源码进 World 单测。
- `tests/{asset-pipeline,texture-management}`、`e2e-tests/{demo-flow,lobby-empty-card,m0-project-context,m1-instance-switch,m2-end-to-end,perf-baseline,play-layer,qa-full-flow,session-domain}` 及 UI fixtures/lib 迁 World。
- `e2e-tests/service-resident` 拆成 server 的 headless 部分和 World 的“杀壳恢复”跨仓部分；`probes` 按被测面归属。
- World 脚本：`bundle-electron.js`、`fix-electron-require.js`、`bake-fx-release.ts`、`bench-pixelfx-runtime.mjs`、`build-pixel-font-subset.py`、`check-asset-ledger.mjs`、`check-hud-*`、`demo-mode-m0-acceptance.ts`、`download-icons.py`、`generate-{ground-tiles,lpc-attribution,palette-cards,pixelfx-sheets}.*`、`pose-projection-demo.ts`、`preview-textures.html`、`probe-lpc-composition.ts`、`render-textures.ts`、`setup-{lpc-assets,textures}.sh`、`smoke-{electron,onboarding,production,remote-store}.*`、`measure-unit-state-latency.cjs`。
- UI/HUD/render/appearance/perf/ui-ab/ui-evidence/shots 文档与报告迁 World；本报告及拆仓决策留 server，World 放链接。

**contracts（源码在 server，发布产物供两仓）：**

- `src/core/types.ts` 及经审查的纯 bus/初始状态接口与实现；`src/stratix-gateway/api/websocket/world-sync/protocol.ts` 移为包内 `world-sync` 子路径，gateway 保留 re-export 以缩小首轮 import 改动。
- 从 `app/services/task-result.ts` 抽 DTO，从 `team-plan.ts`/`team-plan-execution.ts` 抽请求/响应类型，从 `session-history` 抽 URL 常量；`task-artifacts.ts` 的纯格式化/解析和 `task-retry.ts` 的纯 bus 助手也进入 contracts，业务实现不迁。
- `packages/task-engine` 独立构建发包，contracts 以精确版本依赖它。

**根配置：** server 得后端 `package.json/tsconfig.build.json/nodemon.json/Dockerfile/compose.yaml`；World 得 `index.html/vite.config.ts/tsconfig.app.json/tsconfig.electron.json/electron.config.json/playwright.config.ts`；`jest.config.js`、ESLint、锁文件、CI 各按依赖重建。`.nvmrc/.mise.toml/LICENSE` 两仓保持一致。`playwright-report` 和纹理预览由 World CI 重建，不作为源码搬移。

### 阶段 2：git 历史保全

**选择 `git filter-repo`，不选新仓干净起步。** 545,558 行 `src`、大量任务状态机和协议断言需要可追责的 blame/bisect；干净起步会把排障成本和回滚证据一次抹掉。filter-repo 的路径清单成本低于后续历史不可查的成本。

执行方式（仅规划，不在本单执行）：

1. 从同一 `pre-world-split` 镜像各克隆一个临时仓，分别用上述 manifest 生成正路径清单，执行 `git filter-repo --paths-from-file <manifest>`；server/World 不互相覆盖。
2. app services 和测试采用互补路径清单；每次 filter 后用 `git ls-tree -r --name-only` 与 manifest 对账。
3. 原仓镜像永久保留完整历史；新仓首轮推送前核对 blob、提交数、tag、分支和最近 20 个关键提交，不直接改写原远端 master。
4. 在途分支以同一基线重放；未提交 WIP 不入 filter 输入，先形成提交或补丁并登记。

### 阶段 3：CI 拆分

| 现有面 | server CI | World CI | 跨仓必跑 |
|---|---|---|---|
| Jest | core/app services/gateway/agent/task-engine/scripts 及 server `tests` | hud/world/客户端适配器/World 工具测试 | contracts golden frames 两仓各跑 |
| typecheck/build | task-engine、contracts、`tsc` backend、`npm pack` 安装烟测 | `tsc -p tsconfig.app/electron`、Vite、Electron builder | 两仓消费同一 contracts tarball 编译 |
| 架构门 | 无 DOM/Electron/Phaser；SQLite 单写；MCP 76/60/10；REST 快照 | HUD 不 import server 内部/Phaser；生产不包 service | 禁止跨仓相对路径 import |
| e2e | headless service、MCP/REST/CLI、无 Electron 执行任务 | UI Playwright、画布、远程 remote-store | 起真 server + World；杀/重启壳；v1–v3 兼容矩阵 |
| 视觉/性能 | 服务端性能基线 | Phaser 画面、纹理、帧预算 | 同一 fixture 对账 snapshot 与画面 |

跨仓 CI 由 World 仓编排：checkout server 的指定 tag/SHA，安装同一 contracts 版本，启动真 service，再跑 World e2e。server 的 contracts 变更触发 World 兼容工作流；失败时禁止发布该 contracts 版本。

### 阶段 4：双仓发版流程

1. **contracts/task-engine 先行**：server 仓跑全部契约测试，发 `x.y.z-rc.N`；World 指向 RC 并跑兼容矩阵。
2. **server 发布**：additive 协议先让 server 同时接受旧/新客户端；打 `contracts-x.y.z`、`task-engine-x.y.z`、`server-x.y.z` 和正式 npm 版本，记录 buildId/git SHA。
3. **World 发布**：lockfile 精确升级 contracts，跨仓验收后打 `world-x.y.z`，Electron 产物记录 server 最低/最高已验版本。
4. **独立修复**：无契约变化的 server/World patch 可各自发布；契约 breaking 必须走上述顺序，不允许两仓同一天各自手改类型。
5. **回退**：World 只回退 lockfile 和 Electron 产物；server 回退二进制和 npm dist-tag，绝不 unpublish 已发 contracts。SQLite 路径和 schema 不随 World 发版变化。

## 在途功能落点

| 在途单 | 证据与当前状态 | 归属 | 拆仓时序判断 |
|---|---|---|---|
| 备忘录管线 R2 | `reports/weak-model/metrics-2026-12-17.md` 记录已合并 `617c790f`；主体为 `app/services/{memo-context-block,persistence/memo-store,task-service}`、gateway boot/MCP | **server** | 已在基线，**不受影响、无需等拆仓**。任务级 audience 的待裁定语义仍属 server 后续单，不在 World 改。 |
| 审计链 R3 | `origin/master` 日报记录 R3 已派；分支 `stratix/task_1797483782690_8` 有 `42c7f4bc` 报告，产品/断言改动在 `6ad38a48` 及上游 WIP，尚未进入本基线 | **server**：task-engine、gateway mission/service、app 测试 | **拆前收编**。R3 报告五项验收已绿，先形成确定 master 基线再 filter-repo；功能不需要 World，也不应等 World 建成。 |
| 千问车道恢复 | 分支 `stratix/task_1797483518554_3` 的 `5f524725` WIP：`cli-transport/lane-warmup.ts`、runtime/transport、task-service 与 3 个测试，共 7 文件 | **server**：派单、spawn、看门狗 | **拆前收编或完整转成 server 分支**，不迁 World；功能本身不受拆仓影响。若验收尚未完成，不得借拆仓夹带未验 WIP。 |
| 观察员模板 | 本基线 `src/docs/reports` 未找到同名实现或报告；按“模板”性质应落派单/观察模板与文档，而非画布 | **server**（模板、脚本、治理文档；若另有展示需求再开 World 子单） | **建议等 server M2 独立后做**，这是四单中唯一明确排在拆仓后的；开工先把实际文件写域钉死，避免模板落进 World。 |

另外，Phaser→Pixi 不是拆仓前置条件。若未来通过其 go/no-go 判据，应在 World M3 之后独立排期；`ASSESSMENT.md` 的约 165 人日不得算进本拆仓工期。

## 风险与回滚

| 风险 | 具体失败形态 | 预防/发现 | 回滚动作 |
|---|---|---|---|
| 双仓不一致 | server 新字段已广播，World 旧解码器静默丢功能；REST DTO 各自修改 | 单一 contracts 包、精确锁版、N/N-1 矩阵、跨仓 CI、版本/能力可见 | World 回到上一 lockfile/产物；server 保持旧协议面，不按 latest 浮版。 |
| 类型漂移 | `core/types`、task-engine、world-sync 三份拷贝逐渐不等 | 禁止副本和 submodule；包导出快照、golden frames、两仓编译 | 回退 contracts dist-tag 和两仓精确版本；不用 unpublish 掩盖。 |
| 协议“假兼容” | v1/v2 握手成功却收到不认识的 `event.push` | M0 保存协商版本、按连接裁剪消息；真实旧客户端测试 | 关闭新能力广播，恢复上一 server 补丁；客户端重连全量覆盖。 |
| e2e 空窗 | 旧仓测试已删，新仓只会各自 mock，跨进程链路无人跑 | 原仓跨仓剧本先行；双跑至少 3 次主干全绿；service-resident 强制跨仓 | 恢复原仓 CI/制品，暂停切流；不以单仓绿代替跨仓绿。 |
| 历史重写丢在途工作 | filter-repo 后 R3/lane 分支无落点，未提交 WIP 消失 | 先收编/登记全部 refs 和补丁；原仓只读镜像；manifest 对账 | 从 `pre-world-split` 镜像重新生成双仓，不在坏历史上继续补丁。 |
| server 真相被复制 | World 打包 core runtime，出现第二状态机或 SQLite 第二写者 | 生产依赖扫描；service 仅 devDependency；SQLite 写口审计 | 立即切 `STRATIX_REMOTE=1` 并停用问题 World；server 数据目录保持唯一写者。 |
| 静态资源断链 | World 迁走后 `/textures`、atlas、上传目录指向旧仓文件系统 | URL 配置化；纹理 API 留 server；生产从真实 HTTP 路径验收 | 回退资源 base URL 或上一 World 包；不上传重复副本当修复。 |
| 本地回退行为变化 | dev 直接模式被误删，或生产误用直接模式 | dev 包保留 `STRATIX_REMOTE` 开关；生产构建排除 service；两模式分别烟测 | dev 钉回同版 `@stratix/service`；生产回退到纯远程 World 制品。 |
| 发版顺序错误 | World 先上线依赖的新命令/事件，旧 server 拒绝 | RC→server→World 顺序；发布前能力检查 | World 回退；server 无需跟着回滚已兼容的 additive 改动。 |

总回滚单位是“**同一基线的一组制品**”：`server SHA + contracts version + World SHA + Electron artifact + 数据目录`。切流前保存这五件。回滚 World 不碰数据库；回滚 server 前先停止新写入口并备份 SQLite/WAL，再恢复上一 server 制品。任一红线出现即停止推进：壳重启状态丢失、无 Electron 时 agent 停止、MCP 世界为空却假装成功、SQLite 出现第二写者、跨仓 golden frames 不一致。

## 时间线与里程碑

估算单位：1 人日=8 小时。工作量依据是 1,792 个 `src` 文件/545,558 LOC、301 个 app services 文件的二次归属、129 个共享符号、88 个 MCP ToolSpec、147 个路由注册点和 71 个 e2e 文件；不是按目录数拍脑袋。Phaser→Pixi 的独立迁移成本不在其中。

| 里程碑 | 内容 | 人日 | 累计 | 出口标准 |
|---|---|---:|---:|---|
| M0 冻结与契约基线 | 在途单收编、move manifest、golden frames、协商版本裁剪、原仓跨仓剧本 | 2 | 2 | 原仓跨仓测试通过，所有文件有唯一落点。 |
| M1 contracts/task-engine 发包 | 抽类型/协议/客户端小运行件、REST DTO、npm pack 双消费者烟测 | 4 | 6 | 两仓临时消费同一 tarball，golden frames 与类型测试全绿。 |
| **M2 server 可独立推广** | server filter/build/CLI/MCP/REST/SQLite CI、内部 service dev 包 | 3 | **9** | 无 Electron 派单完成；MCP 见真 units；健康/存储 API 可用；SQLite 单写。**这是服务端最早可推广时点。** |
| **M3 World 首个可运行版** | World filter、HUD/画布/Electron 迁移、remote-store、资源 URL、生产依赖门 | 5 | **14** | `STRATIX_REMOTE=1` 显示真实画布/HUD；命令有 ack；杀壳重连全量恢复。**这是 World 首个可运行里程碑。** |
| M4 全量切换 | 两仓 Jest/typecheck/e2e 分工、v1–v3 矩阵、Electron 构建、历史对账 | 4 | 18 | 双仓 CI 与跨仓 C1 全绿；旧客户端可用；manifest 无漏项。 |
| M5 双跑与正式发版 | 3 次主干双跑、RC→server→World 演练、回滚演练、文档收尾 | 4 | 22 | 发布和回滚各走通一次，原仓进入只读。 |
| 风险缓冲 | app/services 隐性依赖、资源路径、历史/CI 意外，约 23% | 5 | **27** | 只用于已识别风险，不用于扩功能。 |

**总工作量：27 人日（合理区间 24–32 人日）。** 服务端最早在第 9 人日推广，World 在第 14 人日首次可运行；单人串行约 5–6 周，两人按 contracts/server 与 World 分工可压缩日历时间，但 M1 和跨仓验收不能被并行掉。

### 交付自检

```bash
test -f reports/design/repo-split/PLAN.md && test "$(grep -c '^## ' reports/design/repo-split/PLAN.md)" -ge 6
```

本单写范围仅 `reports/design/repo-split/PLAN.md`；未改源码、测试、配置或依赖，未 push、未开 PR、未 merge。
