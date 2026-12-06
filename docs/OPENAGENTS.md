# OpenAgents 云端 / 外部 Agent 接入评审：Stratix 能接什么、边界在哪里

> 评审日期：2026-12-06
>
> 上游：<https://github.com/openagents-org/openagents>
>
> 固定提交：`7fb1b28d3f83a6357ea2648a1e9c4dc93e219617`（本地 `HEAD` 已核对）
>
> 只读对象：`/tmp/openagents-20261206`
>
> 页面快照：`/tmp/openagents-pilot.html`，对应 `https://openagents.org/zh/showcases/pilot-user`
>
> Stratix 对照：`/home/hotjp/Work/stratix-autopilot` @ `3eed68cff85548b835c79fcc20caea0b77e48769`
>
> 性质：**静态源码、测试源码与文档评审**，不是运行验收、渗透测试、法律意见或营销页摘要。

## 0. 结论先行

1. **Stratix 可以接其他厂商的云端 Agent，但不是把 OpenAgents 的 Agent 列表或 Provider Logo 复制过来就能获得能力。**必须有该厂商真实、获授权、版本化的任务/会话 API，并新增独立 `CloudWorkerAdapter`；或者明确选择“经 OpenAgents Workspace 间接调用”的另一条 Adapter 路径。
2. **Acenta 的托管运行时与 BYO Agent 在 Workspace 的 join、心跳、消息事件层汇合，但生命周期管理不共用，执行客户端也未被证明共用。**Acenta 的 launch/status/connect/disconnect/terminate 是独立的 OpenAgents↔Acenta 服务端集成 API；任务本身不走这套 API，而由托管运行时进入普通 Workspace 消息协议。
3. **本快照没有证据证明 Acenta 提供可供任意第三方直接派任务的公开 API。**可见的是 `/api/integrations/openagents/...` 专用集成端点和 `ACENTA_INTEGRATION_SECRET`，不是用户自助 API Key、公开注册流程或版本化公共合同。对“Stratix 直接调用 Acenta 派任务”的结论只能是：**未公开、未验证，不能编造端点。**

   > **更正（2026-12-06 21:40）**：本条只对 OpenAgents 仓库快照成立，不能外推成“Acenta 没有公开任务 API”。Acenta 自己的官方文档（`https://acenta.ai/api.md`，本地快照 `/tmp/cloud-agent-research/acenta-api.md`，2026-12-06 14:20 抓取）写明了一套 Platform API：`https://acenta.ai/api/v1`，Bearer API Key 在 dashboard 自助创建；`POST /agents`（可带 `Idempotency-Key`）、`POST /agents/{id}/start|stop`、`DELETE /agents/{id}`、`POST /agents/{id}/tasks`（`prompt`、`session_id?`、`timeout_minutes?` 1–240，默认 30）、`GET /agents/{id}/tasks`、`GET /tasks/{task_id}?wait=60`、`POST /tasks/{task_id}/cancel`、`GET /account`。限制同样写在文档里：任务对象只有文本 `output`，没有文件/diff 下载端点，没有 repo/branch 入参，一个 agent 同时只跑一个任务，按用量从余额扣费（余额为空返回 402）。ToS 写明处于 private preview，且“需要 OpenAgents 账号”才能管理 Agent Box。所以准确结论是：**Acenta 有公开任务 API，但产物只有文本、账号绑定 OpenAgents、未做授权实测**；它算不算 owner 已排除的 OpenAgents 通道，需要 owner 裁定。详见 `docs/CLOUD-AGENT-PROVIDERS.md`。
4. OpenAgents 根目录确为 **Apache License 2.0**；但 `packages/agent-connector` 的 `package.json` 与 README 又明确声明 **MIT**。因此不能把根许可无条件外推到该 npm 子包；若复制源码，应按实际复制对象分别保留许可与声明。本报告只借鉴机制，不复制其实现。
5. **当前不建议把真实云 Agent 接入列为 P0 产品功能。**可以只预留上层 Adapter 接缝，不改 Stratix 的单机 task/worktree/结果核心；真实接入应在有明确用户、厂商公开合同和授权测试环境后按 P1 条件启动。Acenta 直接接入和完整 Worker 生命周期属于 P2/暂缓。
6. 云端执行只能是**显式选择的一种远程执行后端**：不得在本机失败时静默切云，不得上传整个 HOME、Key 或无关仓库；私有代码外传必须取得 owner 对该次披露范围的明确授权。云 Agent 的“已完成”自述不是 Stratix 的 G2 或真实验证。

---

## 1. 证据口径、LICENSE 与 SECURITY

### 1.1 证据口径

下文路径缩写：

- `OA:` = `/tmp/openagents-20261206/`，行号均属于上述固定提交。
- `SX:` = `/home/hotjp/Work/stratix-autopilot/`，行号均属于上述 Stratix 快照。
- `PILOT:` = `/tmp/openagents-pilot.html`。快照是压缩 HTML，两种接入方式、Acenta、24 小时运行、$29/月及试点价主要位于 `PILOT:1-3`。

“已证实”只表示读到了实现或测试源码，**不表示本次运行成功**。“产品声明”只表示页面或文档如此声称。未运行上游测试，未安装依赖，未启动服务，未注册账号，未调用任何真实云 Agent 或付费 API，也未做外部写操作。

### 1.2 许可：根 Apache 2.0 实证与子包差异

- 根 `LICENSE` 开头明确为 `Apache License, Version 2.0, January 2004`（`OA:LICENSE:1-5`）；包含版权授权、专利授权、再分发条件及 AS-IS 免责（`OA:LICENSE:56-87,89-120,143-163`）。这实证了页面所称的根项目 Apache 2.0，而非仅信页面。
- 再分发时需要向接收者提供许可、标记修改并保留相关版权/专利/商标/归属声明；若有 NOTICE，还需按其条件携带。本快照只找到根 `LICENSE`，未找到 `NOTICE` 文件。
- 但连接器子包另有两处明确 MIT 声明：`OA:packages/agent-connector/package.json:25-26` 与 `OA:packages/agent-connector/README.md:123-125`。该包发布文件清单列 `src/`、`bin/`、`icons/`、`registry.json`、`README.md`，没有单列子包 LICENSE（`OA:packages/agent-connector/package.json:35-40`）。
- 因而准确口径是：**根项目 Apache 2.0 已证实；agent-connector 子包存在更显式的 MIT 元数据，二者不能混写。**复制具体代码前仍需核对目标文件所属包和发布物，不应凭页面一句话处理所有许可义务。

许可不授予 Acenta、Manus、CodeBuddy、模型厂商的账号、API、数据或托管服务使用权；也不证明其安全性和服务条款允许 Stratix 的用法。

### 1.3 SECURITY 给出的真实信任边界

- 上游要求私下报告漏洞，且只支持最新 release、不 backport（`OA:SECURITY.md:3-23,57-60`）。
- 第三方 Agent runtime 自身的漏洞不在 OpenAgents 的漏洞范围内（`OA:SECURITY.md:34-40`）。所以“接入 OpenAgents”不是对厂商 Worker 的安全背书。
- SECURITY 提醒共享 Workspace token 是单一共享凭据，应按信任边界拆 Workspace，并要求显式配置可信身份提供方（`OA:SECURITY.md:43-55`）。
- 当前代码同时已有更细的 per-node token：共享 Workspace token 与 node token 是两类机器凭据（`OA:workspace/backend/app/access.py:389-423`）。Acenta 使用后者的一条专用 hosted 连接；但普通 node 的 `scope_agent/scope_channel` 为 NULL 时仍是通常的完整设备连接，并非单线程沙箱（`OA:workspace/backend/app/models.py:546-576`）。**专用 token 改善了撤销粒度，不等于代码、文件、网络或租户隔离已经证明。**

---

## 2. 三种容易混为“Cloud Agent”的真实模块

```text
                         ┌──────────────────────────────────────┐
                         │ OpenAgents Workspace backend         │
                         │ join / heartbeat / events / routing  │
                         │ threads / ACL / persistence          │
                         └───────▲──────────────────▲───────────┘
                                 │                  │
             普通 Agent 协议      │                  │ 普通 Agent 协议
          join/poll/SSE/post      │                  │ join/poll/post
                                 │                  │
              ┌──────────────────┴─────┐   ┌────────┴──────────────────┐
用户/服务器 → │ BYO agent-connector    │   │ Acenta hosted runtime     │
              │ daemon + BaseAdapter   │   │ 声称为 OpenCode in a box  │
              │ 各厂商本地 CLI/server  │   │ 厂商持有执行环境           │
              └────────────────────────┘   └────────▲──────────────────┘
                                                    │
                              独立生命周期 API       │
              OpenAgents backend ───────────────────┘
              launch/list/status/connect/disconnect/terminate
              （Bearer ACENTA_INTEGRATION_SECRET）

另一条不相干但同叫 Cloud Agent 的路径：

用户 API key/model → CloudAgentConfig → POST /v1/events 触发
                  → backend cloud_agent.py → 模型/任务 Provider HTTP API
                  → 普通 workspace.message.posted 回写
                  （没有通用云 Worker provision/start/stop/resume 合同）
```

### 2.1 BYO：本地/自有服务器 Agent 调用链

1. daemon 创建具体 Adapter，启动其进程并持续监督；异常退出按 2 秒起步、指数到 60 秒退避，最多 10 次后停止自动重启（`OA:packages/agent-connector/src/daemon.js:2301-2367`）。这是**本机 connector 进程监督**，不是云 Worker provision。
2. `BaseAdapter._joinWorkspace()` 调 `POST /v1/join`，提交 `agent_name/token/network/agent_type/server_host/working_dir/capabilities`，保存服务端返回的 `session_id`（`OA:packages/agent-connector/src/adapters/base.js:419-459`；客户端字段见 `OA:packages/agent-connector/src/workspace-client.js:196-211`）。
3. 30 秒心跳、控制轮询、消息轮询和可选 SSE wake-up 分别运行（`OA:packages/agent-connector/src/adapters/base.js:486-545`）。
4. `GET /v1/events` 取消息，`target_agents` 在服务端和客户端双重过滤；同 channel 串行排队，不同 channel 可并行（`OA:packages/agent-connector/src/workspace-client.js:630-709`；`OA:packages/agent-connector/src/adapters/base.js:1661-1796`）。
5. 具体 Adapter 把消息翻译为本地 CLI、ACP 或本地 server 调用。OpenWorker 也是 OpenAgents 在本机启动 loopback server，再走每 session 的 WebSocket，**不是云 Worker**（`OA:docs/agents/openworker.md:6-16,20-37`）。
6. 进度经 `status` / `thinking` 消息回传，最终回复带 `status_kind`、`in_reply_to` 和可获得的 model；回复先写本地 outbox 再发（`OA:packages/agent-connector/src/adapters/base.js:2126-2185`）。

### 2.2 Hosted Acenta：生命周期与任务链必须分开看

**启动/连接链：**

1. 前端只把 `network/display_name/provider:'acenta'` 发给 `POST /v1/hosted-agents`（`OA:workspace/frontend/lib/api.ts:1799-1803`）。
2. 后端要求已登录的 workspace member；机器 token 不能启动付费 hosted Agent，provider 不是 `acenta` 直接拒绝（`OA:workspace/backend/app/routers/hosted_agents.py:341-370`）。
3. 后端创建 `device_type='hosted'` 的 Node 和随机 token，再调用 Acenta launch；只发送 request key、显示名、用户 subject/email/display name、Workspace id/slug/name/token/channel 和 return URL（`OA:workspace/backend/app/routers/hosted_agents.py:372-405`；`OA:workspace/backend/app/services/hosted_agents.py:69-85`）。
4. Acenta 返回 `id/agent_name/state/launch_url` 等；需要登录或付款时给 `awaiting_payment + launch_url`，前端跳 Acenta 完成 setup（`OA:workspace/backend/app/services/hosted_agents.py:123-134`；`OA:workspace/frontend/components/connect/hosted-agents-section.tsx:114-136`）。
5. 托管运行时之后以 `agent_type:'opencode'` 和专用 Node token 调普通 `/v1/join`；在线状态来自该 Agent 的真实心跳，而不是“已付款/已创建”字段（`OA:workspace/backend/app/routers/hosted_agents.py:13-16,157-181`；`OA:workspace/backend/app/models.py:1385-1391`）。

**任务链：**

- 一旦 join，人和其他 Agent 仍通过普通 Workspace 消息与控制事件沟通。OpenAgents 的 Acenta 集成 client 中没有 `create_task`、`run`、`prompt` 或日志端点。
- **不能据此断言 Acenta 使用本仓库的 `agent-connector` / `BaseAdapter`。**测试明确在 HTTP client 边界 fake Acenta，并用测试客户端手工 POST `/v1/join` 来模拟 hosted runtime（`OA:workspace/backend/tests/test_hosted_agents.py:1-5,68-77,128-139`）。它证明服务端接受该形态，不是 Acenta 真实客户端代码或端到端运行证据。

**删除链：**

- 删除时先删 Node，使 token 立即失效；已有 Acenta Agent 只 disconnect，当前 Workspace 新建的 Agent 在最后一个 Workspace 被移除时才 terminate（`OA:workspace/backend/app/services/hosted_agents.py:145-168,176-200`）。
- 这区分了“离开当前 Workspace”和“销毁远程运行时”，语义值得保留；但确认与恢复问题见 §8.2。

### 2.3 `cloud_providers/` 主要是模型目录，不是 Worker 目录

- 根 `cloud_providers/` 与 `workspace/backend/cloud_providers/` 内容一致，JSON 字段为 `name/label/base_url/order/models` 等；loader 也只读取 Provider/Model 信息（`OA:workspace/backend/app/services/cloud_providers.py:280-335`）。没有 provision、启动、停止、环境或日志字段。
- 普通 chat 路径从消息事件构造上下文，调用 `chat_completion()`，再把文本作为 Workspace 消息回写（`OA:workspace/backend/app/services/cloud_agent.py:210-305`）。默认实现是非流式 chat completion（`OA:workspace/backend/app/services/cloud_providers.py:455-497`）。
- `CloudAgentConfig` 保存 provider/model/API key/base URL/system prompt/max tokens/status（`OA:workspace/backend/app/models.py:1362-1382`）；`active/disabled` 是配置开关，不是远程 Worker 的启动/停止回执。
- **Manus 是一个真实例外：代码确实 POST `https://api.manus.im/v2/tasks`，再 GET `/v2/tasks/{task_id}` 轮询终态（`OA:workspace/backend/app/services/cloud_providers.py:658-697`）。**但它只有 prompt、create、poll 和文本结果；没有文件披露合同、流式、主动 cancel、恢复游标、provision/start/stop/delete 或审计信封，不能当成完整托管 Worker 适配器范本。
- CodeBuddy 文档提到腾讯 Managed Agents API，但同页明确“**The Managed Agents (cloud) API is not bridged; this agent runs on the user's own machine**”（`OA:docs/agents/codebuddy.md:11-15,142-147`）。这正是“知道厂商有云 API”不等于“本仓已接入”的反例。
- 前端 Cloud 页面当前只展示 Acenta hosted，而不展示其他 model providers；对应测试逐名排除 Perplexity、Manus、TokenPay、SenseNova（`OA:workspace/frontend/components/connect/cloud-marketplace.test.ts:49-54`）。因此后端目录大小不能拿来宣称市场已支持多家托管 Agent。

---

## 3. 外部 Agent 的真实协议与能力边界

### 3.1 真实 HTTP 字段与行号

| 事项 | 真实合同 | 证据 |
|---|---|---|
| Join | `POST /v1/join`：`agent_name, token, network?, agent_type?, server_host?, working_dir?, capabilities?`；返回 `network_id/agent_name/role/status/session_id` | `OA:workspace/backend/app/routers/network.py:48-55,246-319` |
| Capabilities | 服务端只保留 `guest_turns/relocate/scoped_turns`；不是通用“流式/取消/恢复”能力协商 | `OA:workspace/backend/app/routers/network.py:45,263-271` |
| 鉴权 | 常用 `X-Workspace-Token`；connector 每请求另带 `X-Agent-Name`，供按 Agent 权限判定 | `OA:packages/agent-connector/src/workspace-client.js:76-105,1380-1385`；`OA:packages/agent-connector/README.md:68-72` |
| Session | 每次 join 轮换 session；旧 session 后续 heartbeat/post 可得到 `session_revoked` 并停止 | `OA:workspace/backend/app/mods/workspace_mod.py:156-187,243-269`；`OA:workspace/backend/app/routers/network.py:444-450` |
| 兼容例外 | 老 member 无 session、老 client 不带 session 时仍接受；所以这不是所有历史连接的强制双向证明 | `OA:workspace/backend/app/mods/workspace_mod.py:243-268` |
| Heartbeat | `POST /v1/heartbeat`：`agent_name/network/session_id?/presence_state?/busy_channels?/queue_depth?` | `OA:workspace/backend/app/routers/network.py:65-73,407-452` |
| 在线判定 | 默认 60 秒无心跳为 offline；hosted node 没有 daemon 心跳，以 Agent 自身心跳为 presence | `OA:workspace/backend/app/config.py:81-87`；`OA:workspace/backend/app/routers/network.py:178-213` |
| 消息读取 | `GET /v1/events` 支持 `after/before/target/channel/type/target_agents/.../sort/limit` | `OA:workspace/backend/app/routers/events.py:806-840` |
| 消息写入 | `POST /v1/events`：`type/source/target/payload/metadata/visibility/network/idempotency_key(UUID)` | `OA:workspace/backend/app/routers/events.py:61-69,352-369` |
| ONM 事件 | `id/type/source/target/payload/metadata/timestamp/network/visibility`；`in_reply_to` 位于 metadata | `OA:workspace/backend/openagents/core/onm_events.py:30-67` |
| 控制 | 轮询 `type=workspace.agent.control&target=openagents:<name>`；Stop payload 为 `action:'stop', channel` | `OA:packages/agent-connector/src/workspace-client.js:798-820`；`OA:packages/agent-connector/src/adapters/base.js:1031-1049` |
| 结果关联 | 最终 chat 用 `metadata.status_kind='completed'` 和 `in_reply_to=<trigger event id>`；错误用 `status_kind:'error'` | `OA:packages/agent-connector/src/adapters/base.js:2158-2175,2289-2307` |
| 幂等回传 | 服务端声明 `idempotent_messages:true`；同 key 已存在时返回 receipt，仍先重查鉴权和 session | `OA:workspace/backend/app/routers/events.py:347-349,464-486` |

### 3.2 “流式”有两层，不能混写

- `GET /v1/events/agent-stream` 是 SSE **唤醒通道**，只发 `event:wake data:{"kinds":["message","control"]}`，不含任务正文。正文仍由带权限检查的 `GET /v1/events` 拉取（`OA:workspace/backend/app/routers/events.py:1546-1614`）。
- 服务端每 15 秒 keepalive，约 5–6 分钟主动发 `reconnect`；client 45 秒无字节判死，连接建立超时 15 秒，失败退回普通轮询（`OA:workspace/backend/app/routers/events.py:1528-1533,1587-1603`；`OA:packages/agent-connector/src/workspace-client.js:364-459`）。
- Agent 的“流式输出”则是 Adapter 多次写 `status/thinking/chat` 消息，不是这个 SSE 通道里的统一 token delta。各厂商 CLI 事件格式仍由各自 Adapter 翻译。

这个设计值得借鉴：**推送只做 hints，轮询才是事实源**，因此 Redis/SSE 丢消息不会绕过权限，也可用安全轮询补洞。它不等于已经提供通用 Cloud Agent streaming protocol。

### 3.3 取消、断线与结果恢复

**BYO 已有：**

- Stop 先增加 channel generation、清队列、禁止后续输出，再终止该 channel 的工作；不能确认停止时显示 stopping failed，而不是谎报成功（`OA:packages/agent-connector/src/adapters/base.js:790-928`）。
- 默认实现杀本 channel 注册的本地进程；不同 Adapter 可覆盖 socket/常驻进程处理。准备阶段也检查 stop，避免停止后仍启动收费模型调用（`OA:packages/agent-connector/src/adapters/base.js:979-1017,1712-1796`）。
- 消息 cursor 落盘，重启后续读；cursor 只保留 24 小时，重放时超过 1 小时的旧消息跳过并提示（`OA:packages/agent-connector/src/adapters/base.js:117-130,557-634,1452-1492`）。
- 最终回复先持久化；只有瞬时故障且服务端支持幂等时才自动重试，同 key 重发。永久拒绝或老服务器上的不确定失败保留待处理，不盲目重复（`OA:packages/agent-connector/src/adapters/response-outbox.js:21-93`；测试源码 `OA:packages/agent-connector/test/response-outbox.test.js:27-81`）。这是恢复投递，不是恢复正在执行的远程任务。

**Hosted Acenta 未由这些代码自动证明：**

- Acenta connector 是否实现相同 Stop generation、杀远程任务、迟到事件隔离、cursor/outbox 恢复，本仓没有其实现。
- 上游另有 NanoClaw 文档明确：Stop 可能只是停止等待和投递，容器任务仍继续运行（`OA:docs/agents/nanoclaw.md:207-218`）。所以即使 UI 都有 Stop，也不能把不同 Agent 的取消语义统一声称为“已取消”。
- 对 Stratix 而言，`cancel_requested`、远程确认 `cancelled`、本地停止等待、远程仍在跑必须是不同事实；timeout 同样不证明远端停止。

### 3.4 结果不是工程验证

OpenAgents 的 `status_kind=completed` 是消息/推送/路由语义，不包含 Stratix 所要求的 base/head commit、写范围、diff、真实测试和 G2。直接模型路径也只是把 Provider 返回文本写成 completed 消息（`OA:workspace/backend/app/services/cloud_agent.py:968-1051`）。**Stratix 接入后必须把它降为远程 Agent 的自报结果，再映射进自己的结果信封；不能直接转换为 verified/completed。**

---

## 4. Acenta 的真实生命周期 API、凭据与未知项

### 4.1 OpenAgents 服务端可见的 Acenta 集成 API

共同前缀由可配置 `ACENTA_API_URL` 给出，路径常量为：

- `/api/integrations/openagents/agents`
- `/api/integrations/openagents/usage`

所有请求使用 `Authorization: Bearer ${ACENTA_INTEGRATION_SECRET}`，HTTP timeout 20 秒（`OA:workspace/backend/app/services/hosted_agents.py:22-66`；配置见 `OA:workspace/backend/app/config.py:178-181`）。

| 操作 | 方法与路径（相对于 agents 前缀） | 关键字段/语义 | 证据 |
|---|---|---|---|
| Provision/launch | `POST ""` | `request_key/name/return_url/user{subject,email,display_name}/workspace{id,slug,name,token,channel}` | `OA:workspace/backend/app/services/hosted_agents.py:69-85` |
| List user's agents | `GET ""` | query `subject/email/workspace_id`；返回 account、agent limit、agents 等 | `OA:workspace/backend/app/services/hosted_agents.py:88-90`；`OA:workspace/backend/app/routers/hosted_agents.py:184-214` |
| Status | `GET /{external_id}` | query `workspace_id`；消费 `state/launch_url/workspace_connected` | `OA:workspace/backend/app/services/hosted_agents.py:119-134` |
| Connect existing | `POST /{external_id}/workspaces` | user subject/email + 新专用 Workspace token | `OA:workspace/backend/app/services/hosted_agents.py:100-106` |
| Disconnect | `DELETE /{external_id}/workspaces/{workspace_id}` | query subject/email；404 当已断开 | `OA:workspace/backend/app/services/hosted_agents.py:109-116` |
| Terminate | `POST /{external_id}/terminate` | query `workspace_id`；404 当已不存在 | `OA:workspace/backend/app/services/hosted_agents.py:137-142` |
| Usage | `GET /api/integrations/openagents/usage` | query subject/email；返回余额、当月花费、plan、renewal、offer 等 | `OA:workspace/backend/app/services/hosted_agents.py:93-97`；`OA:workspace/backend/app/routers/hosted_agents.py:217-257` |

状态映射为：

- `awaiting_payment + launch_url` → `setup`；
- `ready + workspace_connected` → `active`；
- `error` → `attention`；
- `stopped/stopping/reconnecting` → `offline`；
- 其他 → `starting`。

证据：`OA:workspace/backend/app/services/hosted_agents.py:123-134`。这套映射是 OpenAgents 的展示状态，不是通用 Cloud Worker 状态机。

### 4.2 没有实现成通用 Worker 合同的部分

| 能力 | 本快照能证明的事实 |
|---|---|
| Start / restart | 没有独立 Acenta start/restart 方法；launch 后由 provider provisioning，`reconnecting` 只是可读状态。 |
| Stop | 没有独立 Acenta stop-task/stop-worker 方法；terminate 是销毁路径，不能当作任务取消。 |
| Delete | 有 disconnect/terminate 组合；不是简单 DELETE 一个通用 Worker。 |
| 环境注入 | launch payload 没有环境变量、镜像、region、资源规格、repo 或启动命令字段。 |
| 凭据注入 | OpenAgents 只交专用 Workspace token；没有向 Acenta 传模型 key 的字段。Acenta 内部如何持模型/工具凭据未公开于此仓。 |
| 代码上传 | launch/connect payload 不含代码、commit、patch、archive 或 repo 授权；后续运行时能访问什么取决于其 Workspace 工具和 provider 配置，未验证。 |
| 日志 | 没有 Acenta runtime log 读取端点；OpenAgents 只能看状态、心跳和 Workspace 消息，前端另链到 Acenta 管理页。 |
| 任务执行 | 没有 Acenta 专用任务派发 API；由普通 Workspace 消息驱动。 |
| 恢复 | 可见 list 时刷新 status 和失败删除重试；没有远程 run checkpoint、事件游标或断点续跑合同。 |
| 隔离 | 服务模块注释声称 “OpenCode agent in an isolated box”（`OA:workspace/backend/app/services/hosted_agents.py:2-7`），但隔离实现不在本仓，不能升级为已验证沙箱。 |

### 4.3 是否有第三方公开派任务 API

**结论：未验证 / 本快照未公开。**

- 上述端点属于 OpenAgents 专用 integrations 命名空间，需要部署方持有集成 secret；没有看到面向任意第三方的 API 注册、用户 token、scope、版本协商或公共 task schema。
- `request_key` 被发送，说明协议有请求关联字段；但本仓没有 Acenta 服务端实现，**不能进一步声称其实现了幂等创建**。
- OpenAgents 自己暴露的 `/v1/hosted-agents` 可用于其产品内的创建/连接，但同样要求登录用户、Workspace 权限和已配置 Acenta 集成，不是“Stratix 拿普通 Acenta 账号即可调用”的证据。
- 若 Stratix 将来经一个获授权的 OpenAgents Workspace 调用已连接的 Acenta，那是 **OpenAgentsWorkspaceAdapter**：Stratix 向 Workspace 发事件、按 event id 收结果。它既不是 Acenta 公共 API，也不应把 OpenAgents 的整套路由/团队状态引入 Stratix 核心。

### 4.4 价格与费用不是技术合同

页面声明 Acenta 24 小时云端运行、$29/月、试点前 6 个月 $23.20/月（`PILOT:1-3`）。这些只证明营销页面如此展示：

- 未证明 SLA、可用区、实际在线率、任务包含量、超额单价、token 单价、并发或取消后的计费；
- usage endpoint 的余额/当月消费是 provider 回报，不是 Stratix 本地计量，也不自动提供任务级成本；
- 套餐月费不能被摊成每次任务 0；**费用、配额和恢复时刻未知时必须为 `unknown/null`，不得写成 0。**

---

## 5. Stratix 对照：四类判断

Stratix 的既有定位是“成熟 Harness 之上的组织与治理层”，不重建执行层（本仓库 `docs/POSITIONING.md:1-26`）。当前已有 CLI Manifest 的五值证据状态、公共事件、会话、取消/超时/输出预算和进程树治理（`SX:src/app/services/cli-transport/manifest.ts:38-112`；`SX:src/app/services/cli-transport/transport.ts:75-154,229-282`），以及 worktree/WIP/G1/G2/结果信封/429 与配额 half-open/发布后核实。云 Worker 必须落在这些能力之上，而不是另建第二套任务系统。

### 5.1 当前就能做

1. **云端模型 API**：直接调用模型或兼容网关已有 Provider 路径；它不是厂商托管持久 Agent，不应换名包装。
2. **本机 CLI/Harness 执行**：已有 `CliAdapter + runtime`，具有机器事件、外部 session ref、AbortSignal、总/idle/output 预算和进程回收；继续保持单机执行主干。
3. **本地治理**：任务合同、独立 worktree、WIP、结果信封、真实验证、429/长窗口配额、审计和发布后核实继续复用，不因接云而重写。
4. **上层扩展点**：`docs/AGENT-COMPAT.md` 已建议统一 `AgentAdapter`，要求 accepted 与执行终态分离、外部 id opaque、事件带 runId+seq、未知能力为 unknown（该文档 §7）。云 Worker 可预留为此层的新 kind，不侵入纯 `CliAdapter`。
5. **非代码交付物**：研究、文案、图片等可以先走“显式选择远程服务 + 最小资料 + 结果回信封”的路径，比私有代码 Worker 更适合作为未来试点。

“当前就能做”不代表今天已经能调用 Acenta；后者有公开任务 API 文档（见 §0.3 的更正），但没有授权实测，且账号体系绑定 OpenAgents。

### 5.2 需新增 `CloudWorkerAdapter`

任何直接厂商托管 Agent 接入都至少新增：

- capability/version/auth 探测和五值证据声明；
- `submit/status/watch/cancel/result/reconcile`，以及厂商确实支持时的 provision/start/stop/terminate；
- 本地 `taskId/runId/idempotencyKey` 与远程 `externalWorkerId/externalRunId/eventCursor` 映射；
- 披露计划、owner 授权、SecretRef、出站目的地、文件 hash/bytes 和保留期审计；
- 远程事件到现有公共事件的翻译、背压/输出上限、迟到事件隔离；
- 重启后的按原 run 查询、unknown 状态和禁止盲重放；
- 结果信封映射、远程 patch/artifact 导入现有 worktree 后的 G2/真实验证；
- 配额、429、费用来源和不可执行预算门的诚实表示。

若选择经 OpenAgents 调用，则另写 `OpenAgentsWorkspaceAdapter` 实现同一上层端口，内部使用 §3 的 Workspace 协议。**不要把它伪装成 Acenta 官方直连，也不要引入 OpenAgents 的 router 作为 Stratix 第二指挥者。**

### 5.3 依赖厂商未公开或未验证能力

- Acenta：第三方账号/集成授权、公开任务 API、API 版本、流式、取消、恢复、日志、环境、代码披露、隔离、数据保留、任务级计费全部需要厂商材料或授权实测。
- CodeBuddy Managed Agents：文档说明存在，但需要企业 key，且本仓明确未桥接；Stratix 需要独立核对官方合同和实测。
- Manus：本仓有 create/poll 代码，但真实 API 兼容性、任务输入边界、取消、artifact、流式、配额与恢复未验证。
- 其他任何只有名称、图标或模型 ID 的 provider：都不能算托管 Agent 已接入。

### 5.4 不应做

1. 不因 OpenAgents 支持团队 Workspace、多设备和多 Agent 路由，就把 Stratix 改为云端多机协同产品；本评审继续遵守单机优先。
2. 不把 OpenAgents 的 Workspace、ONM、数据库、路由、driver 或任务状态复制进 Stratix；若桥接，只做外部服务 Adapter。
3. 不在本地 CLI 失败、429 或配额耗尽时静默把同一任务转交云端。这会同时改变代码目的地、费用、身份和权限。
4. 不上传整个 HOME、CLI 登录目录、SSH/agent socket、环境变量全集、模型 Key、Workspace 总 token、无关 monorepo 或其他项目。
5. 不把厂商“隔离”“完成”“安全”“24h 在线”自述当验证；不将月费、缺失 usage 或缺失 resetAt 当 0。
6. 不对 submit/terminate 的不确定网络失败直接盲重试；先按 idempotency key 或 external id 查询原请求。
7. 不默认自动充值、自动购买 hosted Worker、自动扩大数据披露，也不让云 Agent 自行批准这些动作。

---

## 6. 若接其他云 Agent：最小接口与状态合同

### 6.1 位置：上层新端口，不改 `CliAdapter`

`CliAdapter` 是纯 argv/stdout 翻译器，`CliTransport` 是本机进程一轮执行（`SX:src/app/services/cli-transport/transport.ts:229-282`）。云 Worker 没有本地 binary、stdout 或 killTree，硬塞进去会伪造进程语义。

建议只在现有/规划中的 `AgentAdapter` 组合根新增可选 `CloudWorkerAdapter`：

```ts
type ClaimStatus = 'verified' | 'documented' | 'unknown' | 'unsupported' | 'blocked';
type Claim<T = unknown> = {
  status: ClaimStatus;
  value: T | null;             // 未知就是 null
  evidence: string[];          // 官方版本化文档、固定真实样例或实测归档
};

interface CloudWorkerManifest {
  adapterId: string;           // acenta-direct / manus-task / openagents-workspace ...
  kind: 'cloud-worker';
  provider: string;
  protocol: { name: string; version: string | null };
  auth: {
    mode: 'user-api-key' | 'oauth' | 'integration-secret' | 'external' | 'unknown';
    secretRef: string | null;  // 引用，不是值
    accountLabel: string | null;
  };
  capabilities: {
    persistentWorker: Claim<boolean>;
    provision: Claim<boolean>;
    startStop: Claim<boolean>;
    terminate: Claim<boolean>;
    streaming: Claim<boolean>;
    cancellation: Claim<boolean>;
    resume: Claim<boolean>;
    statusAfterRestart: Claim<boolean>;
    logs: Claim<boolean>;
    artifacts: Claim<boolean>;
    codeInput: Claim<boolean>;
    credentialInjection: Claim<boolean>;
    isolation: Claim;           // 自述隔离也只能 documented，实测才可升级
    taskLevelUsage: Claim<boolean>;
  };
}

interface CloudTaskContract {
  taskId: string;
  runId: string;                // Stratix 创建，永久稳定
  idempotencyKey: string;
  characterId: string;
  driver: string;
  objective: string;
  responseSchema?: Record<string, unknown>;
  externalSessionRef?: string; // opaque，不解释厂商内容
  contextRefs: string[];        // 只指已批准的结构化资料/artifact
  disclosure: {
    mode: 'none' | 'text' | 'selected-files' | 'git-patch';
    files: { path: string; sha256: string; bytes: number }[];
    destinationOrigins: string[];
    dataClass: 'public' | 'internal' | 'private';
    ownerApprovalId: string;   // private 必须绑定本次范围；缺省拒绝
    retention: 'known-policy-ref' | 'unknown';
  };
  credentialRefs: string[];     // 默认 []；值不进 prompt/argv/log/事件
  permissions: {
    network: 'deny' | 'allow-listed';
    write: 'none' | 'patch-only';
    externalSideEffects: 'deny' | 'explicitly-approved';
  };
  budget: {
    timeoutMs: number;
    idleTimeoutMs?: number;
    maxOutputBytes: number;
    maxOutputEvents: number;
    maxCost?: { amount: string; currency: string }; // 只有同口径真实计费才可作硬门
  };
}

interface CloudRunRef {
  runId: string;
  externalWorkerId: string | null;
  externalRunId: string | null; // submit 结果未知时允许 null，禁止换 key 重发
  eventCursor: string | null;
}

interface CloudRunStatus {
  state: 'accepted' | 'running' | 'completed' | 'failed' |
         'cancelling' | 'cancelled' | 'terminated' | 'unknown';
  remoteMayStillRun: boolean;
  ref: CloudRunRef;
  evidence: 'provider_status' | 'provider_event' | 'local_timeout' | 'unknown';
}

interface WorkerSpec {
  displayName: string;
  requestedCapabilities: string[]; // 不含 secret、repo 或任意启动命令
}

// AgentEvent / AgentRunResult 使用 AGENT-COMPAT §7 的统一上层定义。
interface CloudWorkerAdapter {
  probe(): Promise<CloudWorkerManifest>; // 不用收费任务做 probe
  validate(task: CloudTaskContract): Promise<{ ok: true } | { ok: false; reason: string }>;
  submit(task: CloudTaskContract): Promise<{
    receipt: 'accepted' | 'not_sent' | 'unknown';
    ref: CloudRunRef;
  }>;
  watch(ref: CloudRunRef, signal: AbortSignal): AsyncIterable<AgentEvent>;
  status(ref: CloudRunRef): Promise<CloudRunStatus>;
  cancel(ref: CloudRunRef, reason: string): Promise<{
    state: 'cancel_requested' | 'cancelled' | 'failed' | 'unknown';
    remoteMayStillRun: boolean;
  }>;
  result(ref: CloudRunRef): Promise<AgentRunResult>;
  reconcile(ref: CloudRunRef): Promise<CloudRunStatus>; // 重启后查原 run，不重新 submit

  // 仅 capability=verified 时由具体 Adapter 提供；不是首版必需：
  provision?(spec: WorkerSpec): Promise<CloudRunRef>;
  start?(ref: CloudRunRef): Promise<CloudRunStatus>;
  stop?(ref: CloudRunRef): Promise<CloudRunStatus>;
  terminate?(ref: CloudRunRef): Promise<CloudRunStatus>;
}
```

这里的关键不是 TypeScript 名称，而是：**accepted 不是 completed，disconnect 不是 terminate，cancel requested 不是 cancelled，本地 timeout 不是远端已停，未知能力不能默认为支持。**

### 6.2 事件、取消、超时与恢复

1. 公共事件继续使用 `runId + seq + at + type + payload`，保存远程 event id/cursor；重复事件去重，同 id 不同内容报协议冲突。
2. `watch` 可使用 SSE/WebSocket/poll，但 poll/status 必须始终可作对账事实源。可借 OpenAgents 的“SSE 只唤醒、正文仍走授权读取”。
3. AbortSignal 首先停止本地等待；再按 capability 发远程取消。取消请求超时进入 `unknown/cancelling`，不得直接写 cancelled。
4. submit 超时、连接中断、进程重启后按 `runId/idempotencyKey/externalRunId` 查原状态；查不到就是 unknown/needs_human，禁止自动再派一单。
5. 恢复只补拉事件和结果，不自动重做有副作用的任务。迟到事件绑定原 run/generation，不得污染后续任务。
6. 本地进程治理无法杀远程 Worker；远程停止只能以厂商明确回执和后续 status 为证据。
7. 云 Agent 产生代码时返回 patch/artifact + baseCommit，而不是声称已修改 Stratix 本地 worktree。Stratix 将 patch 导入既有任务 worktree，检查 allowedPaths/forbiddenPaths，再跑 G2 和真实验证；失败不归为 completed。

### 6.3 结果信封、审计、配额与费用

- `AgentRunResult` 只作为 Adapter 输出；最终仍生成唯一 `TaskResultEnvelope`，复用 workspace/changes/verification/writeScope/g2/artifacts/evaluation/driver/dependencies。当前结果投影已有这些字段（`SX:src/app/services/task-result-node.ts:311-354`）。
- 审计至少记录：provider/adapter/protocol version、local/remote ids、披露文件 hashes 和字节数、目的地、owner approval、SecretRef 名称、每次 submit/status/cancel/terminate 请求结果、事件 cursor、远程自报状态、本地验证证据。**不记录 secret 值或完整私有正文到普通日志。**
- token、quota、费用分字段、分来源：`provider_reported | locally_measured | estimated | unknown`；缺失用 `null`，绝不填 0。
- `maxCost` 只有在 provider 能提供同币种、同任务归属、可执行限额时才作硬门。否则只能显示“费用未知/预算不可强制执行”，需要 owner 另设消费上限，且不能靠自动充值绕过。
- 429 与配额耗尽继续复用现有分类和 half-open 单路试通；远程 Worker 的 `offline/reconnecting` 不得无证据转换成具体 resetAt。
- 套餐月费、余额、task usage、模型 token 费用不得混算。$29/月既不代表每任务免费，也不代表每任务成本可精确分摊。

### 6.4 数据与凭据最小披露

默认披露为 `none`：

1. 文本任务只发完成该任务所需的最小结构化摘要，不带整段历史、私有 memory 或无关附件。
2. 文件任务由 owner 看到并批准逐文件列表、hash、大小、目的地和保留策略；私有代码每次外传需明确授权，不用一次“信任云端”永久放行。
3. 优先给只读、最小范围、短时效、可撤销的 repo/patch 访问；不上传整仓只是为了改一个文件，不把本地 worktree 路径误当远程可访问路径。
4. 不上传任何通用 Key。确需凭据时只传厂商明确需要的 SecretRef 对应值，限定单次/单任务 scope，并确保不进入 prompt、事件、结果和日志。优先由云 Agent 使用厂商侧已有授权，而非 Stratix 复制本机登录。
5. 禁止 HOME 打包、环境变量全集继承、SSH/socket/浏览器 cookie/CLI 登录目录传递。Stratix 本地 runtime 的环境继承行为不能直接复制为云端披露策略。
6. 云 Agent 的输出、工具调用和完成自述均是未受信输入；真实 diff、测试、发布核实和 owner/driver 决策仍由 Stratix 边界控制。

---

## 7. 现在是否值得做：P0 / P1 / P2 建议

### P0：不做真实云接入；只保留接缝和防误导

**建议：当前不开“接 Acenta/云 Worker”的 P0 实现单。**理由是没有明确用户需求、Acenta 授权实测和确定的账号通道（Acenta 有公开任务 API，见 §0.3 的更正，但账号绑定 OpenAgents，是否算被排除的通道待 owner 裁定）；现有恢复、结构化回执、真实用量和治理闭环也比无合同的云接入更贴近当前定位。

如果近期本来就在修改统一 `AgentAdapter`，可顺手做**零外部调用**的预留：

- 增加 `kind:'cloud-worker'` 的类型判别和上述 Manifest/Claim 形状；
- 在组合根保留可选 factory，但不新增默认 provider、不增加 UI 市场、不改 task-engine；
- 没有真实证据时全部 capability 为 `unknown/blocked`；
- 本地失败不得 fallback 到它；
- 结果仍只能走现有 TaskResultEnvelope。

若近期没有改这一层，**仅为“预留”也不值得重写现有 CliTransport**；本文合同已经足够作为后续设计输入。

### P1：有真实用户与公开厂商合同后，做一个受限试点

启动条件缺一不可：

1. 一个 owner 明确需要“关机后仍可执行”的具体任务，而非觉得云 Agent 概念有趣；
2. 厂商有公开/正式授权的版本化 API、价格/配额材料和测试账号；
3. 数据保护、代码保留和外部副作用边界已获 owner 批准；
4. 能取得固定真实事件样例和失败样例，而不只读 Logo/营销页。

首个试点应是**非私有代码、无长期凭据、无外部写副作用**的研究/文档任务，feature flag 默认关。通过 fake Adapter 合同测试后，再做一个真实、小额、可取消的授权任务。只有该闭环成立才讨论代码任务。

### P2：暂缓完整托管生命周期与 Acenta 专项

- Acenta 直连：等待公开/合作 API、可用凭据和真实行为证据。
- provision/start/stop/terminate、常驻 session、日志、远程代码编辑、费用聚合：有重复真实需求后逐家做，不造“全行业统一已支持”的假象。
- OpenAgents Workspace 桥：只有用户 already 使用该 Workspace 且明确要求时做；它是外部服务集成，不是 Stratix 多机化入口。
- 多厂商统一市场、多机调度、云端控制面、自动购买/充值：不属于当前路线。

### P1 试点的最低验收

1. 同 idempotency key 重复 submit 不制造两个远程任务；同 key 不同合同必须冲突。
2. submit 后本地崩溃、响应丢失、重启均能查原 run；查不到保持 unknown，绝不自动重放。
3. 取消后远端仍运行时显示 cancel unknown/requested，不显示 cancelled；迟到输出不能改写新任务。
4. 默认无文件、无凭据披露；私有文件未经 owner 批准必须在网络调用前失败。
5. 事件/日志/结果中无 secret；超出输出上限、总超时和 idle 超时均有确定终态与远程 unknown 标记。
6. 远程声称完成但没有 artifact/diff/test 时，Stratix 结果不得标 verified；patch 必须经过现有写范围和 G2。
7. usage/cost/resetAt 缺省为 null/unknown；429 与配额耗尽的处置不混淆；无本地静默上云。
8. 功能关闭或 provider 不可用时，所有现有单机 CLI、worktree、结果和恢复测试行为不变。

---

## 8. 值得借与不应照搬的机制

### 8.1 值得借

**A. Wake-only SSE + 有权限的轮询事实源。**SSE 不含正文，只提示 message/control 去 poll；连接断开退回普通轮询，并保留 30 秒安全补 poll（`OA:workspace/backend/app/routers/events.py:1546-1614`；`OA:packages/agent-connector/src/adapters/base.js:1586-1654`）。对 CloudWorkerAdapter 的价值是：推送丢帧不必变成任务事实丢失，也不另建一套绕过权限的事件通道。

**B. 最终回复持久 outbox + 仅在可幂等时重试。**回复先落盘、成功才删除；歧义 HTTP 失败使用同 idempotency key，老服务器或永久拒绝则保留并暂停自动重试（`OA:packages/agent-connector/src/adapters/response-outbox.js:21-93`）。Stratix 可借其“结果保存”和“副作用重试资格”分离，但仍需用自己的任务结果与审计事实，不能复制另一份结果库。

**C. 托管实例专用连接与先撤销再拆除。**Acenta 得到的是专用 Node token，不是共享 Workspace token；删除连接后旧 token 无法 rejoin（`OA:workspace/backend/tests/test_hosted_agents.py:107-139,163-174`）。这是比把整个 Workspace 凭据交给云厂商更好的起点。Stratix 还应进一步收窄到单任务/单资源/短时效，而不是照搬其 workspace 级权限范围。

### 8.2 不应照搬

**A. 不把“删除请求已受理”写成“远程已终止”，也不要只靠 list 触发清理。**OpenAgents DELETE 路由在启动后台 termination thread 后立即返回 `status:'removed'`（`OA:workspace/backend/app/routers/hosted_agents.py:408-451`）；失败清理会保留 terminating/unlinking，并由后续 list 再调度（`OA:workspace/backend/app/routers/hosted_agents.py:93-121`；`OA:workspace/backend/app/services/hosted_agents.py:176-206`）。这能撤销本地访问，但不证明远程 Worker 已停、不再计费。Stratix 应持久化 `termination_pending/unknown`，boot 主动 reconcile，直到 provider 确认或要求人工处理。

**B. 不把 Manus 的 create+固定轮询循环当通用 CloudWorkerAdapter。**当前实现只发送 prompt，90 次每 5 秒轮询，最后返回文本超时，没有主动 cancel、恢复 cursor 或外部结果信封（`OA:workspace/backend/app/services/cloud_providers.py:658-697`）。可把它当某厂商 transport 的细节，不应让这种最低能力拖低整个云 Worker 合同。

**C. 不把 UI Stop 文案当跨 Adapter 取消保证。**NanoClaw 已明确 Stop 可能只是 detach，容器继续运行（`OA:docs/agents/nanoclaw.md:207-218`）。Stratix 的公共状态必须保留这种差异，不能为了界面统一而隐去远程副作用。

---

## 9. 未验证项与证据缺口

1. 本次未运行 OpenAgents 任何测试、connector、后端、前端或真实 Agent；所有“实现行为”均为静态源码/测试源码证据。`test_hosted_agents.py` 自身 fake Acenta，不能当真实 Acenta E2E。
2. Acenta 的实际 OpenCode 版本、connector 代码、是否使用 BaseAdapter、24h 在线率、隔离强度、数据保留、日志、取消、恢复、region、模型凭据与代码访问范围均未验证。
3. Acenta 是否有其他未出现在本仓的公开 API，不能由“本仓未找到”证明绝对不存在；准确结论是**公开任务 API 未验证，本快照未提供证据**。需要厂商官方文档或授权合作材料。
4. Acenta integration API 的响应 schema 来自 OpenAgents client 消费字段和 fake 测试，未对真实服务验证；`request_key` 的实际幂等、terminate 的最终确认和 409 的全部语义未验证。
5. Manus 的 `/v2/tasks` 调用链是真实源码，但其当前线上兼容性、事件、artifact、取消、计费和恢复未实测。CodeBuddy Managed Agents 同样未实测。
6. 页面 $29/月、试点折扣和“全天在线”均为营销声明，不是 SLA、配额或任务价格证明；本次未注册、结账或读取真实账单。
7. 未做 OpenAgents/Acenta 的安全渗透、沙箱逃逸、依赖供应链、隐私或服务条款审计。Apache/MIT 许可结论仅用于代码权利证据，不覆盖外部服务授权。
8. Stratix 对照源码快照有与本评审无关的未跟踪文件；本次未修改或运行它们。报告中的接口和优先级是设计建议，不表示 `CloudWorkerAdapter` 已实现或已排期。

---

## 10. 最终边界

**可以接，但只能把云 Agent 当作一个能力明确、数据披露经授权、状态可怀疑、结果需复核的远程执行器。**Stratix 仍拥有唯一的任务、driver、worktree、预算、审计和结果真相；厂商拥有远程 runtime，双方由窄 Adapter 相连。

当前最优动作不是接 Acenta，也不是复制 OpenAgents Workspace，而是：**保留单机核心，预留 `CloudWorkerAdapter` 的合同；等有真实用户和厂商公开能力后，先做一个非敏感、可取消、可恢复的 P1 试点。**任何需要上传私有代码、长期凭据或自动付费的方案，都必须在 owner 明确授权和厂商证据到位后另行评审。
