# 海外全托管云 Agent 调研：Cursor Cloud Agents 与 Sourcegraph Amp

- **资料截止／访问日期：2026-12-06**
- **范围：** 只读公开资料；不注册、不购买、不调用付费 API、不执行外部写操作，不运行仓库代码、不安装依赖。
- **对象：** Cursor Background/Cloud Agents（现官方文档称 Grok Build Cloud Agents）与 Sourcegraph Amp（`sourcegraph.com/amp` 现跳转 `ampcode.com`）。未强制增补其他厂商。
- **证据原则：** 优先官方文档、OpenAPI、定价、安全、条款和状态页。`unknown` 表示公开资料未说明，不作推断。文中的 `[C#]`、`[A#]` 对应文末官方来源；**所有来源均访问于 2026-12-06**。

## 一、结论摘要

本报告的 A/B/C 分类是为本次适配比较明确界定：

- **A：** 全托管云执行，且有公开任务 API，创建、状态、取消和结果/制品主体链路完整。
- **B：** 全托管云执行，有公开或授权任务 API，但取消、制品、幂等或机器生命周期等关键语义有明显缺口。
- **C：** 无可用公开云任务 API，只能人工 UI/CLI/编辑器，或不适合 CloudWorkerAdapter。

| 服务商 | 类别 | 现行云任务 API | Stratix 直接 CloudWorkerAdapter 判断 |
|---|---|---|---|
| Cursor / Grok Build Cloud Agents | **A** | `https://api.cursor.com/v1`，Public Beta；另有 legacy `v0` | **可直接接入，优先 v1。** 具备 repo/ref 输入、run 状态、轮询/SSE、取消、branch/PR 与 artifact 输出。需自行补任务超时、冲突后 reconcile、限流退避；不能把它当作常驻 VM API。[C1][C2][C3] |
| Sourcegraph Amp / Amp Orbs | **B** | `https://ampcode.com/api/v2`；另有 TypeScript/Python SDK | **可做受限直连，不宜宣称完整适配。** 用 workspace service account PAT 可创建 Orb thread、轮询状态、读消息；但没有稳定 REST cancel、没有 thread artifact API、创建无幂等键，M2M 不能创建/发消息。若 Stratix 合约硬性要求这些能力，则需 Amp 合作补能力/授权，或判定当前不适合完整生产接入。[A1][A2][A3] |

**对“Amp 是否仅 CLI/编辑器/无公开任务 API”的核实结论：否。** 截至本次访问，Amp 已有全托管 Orbs、公开 External API v2 和 SDK；`POST /api/v2/threads` 可在 Amp built-in Orb 中异步启动任务。旧结论已过时，但其 API 生命周期能力弱于 Cursor v1。[A1][A2][A4]

**Cursor 品牌/文档变化：** `cursor.com/docs/cloud-agent` 现重定向到 `docs.grok.com/build/agents-window/cloud-agent`，正文使用 Grok Build，注明 Cloud Agents 前称 Background Agents；但 Cloud Agents API 主机仍是 `api.cursor.com`，agent Web URL 仍示例为 `cursor.com/agents/...`。报告以现行 v1 为主，保留 v0 只用于迁移核对。[C1][C2][C3]

---

## 二、Cursor Background / Cloud Agents（现 Grok Build）

### 2.1 服务形态与类别

- **类别 A。** 每个 agent 由服务商 provision 独立云 VM，克隆仓库、安装依赖、运行工具，并将进度、输出和 artifacts 回传；本地机器无需在线。运行结束后 VM 资源会 hibernate 再删除，不是常驻主机。[C1][C7]
- 隔离边界是 **每 agent 一个 Firecracker-based microVM**，且云 Agent VM 位于与生产基础设施分离的 AWS account；传输 TLS 1.2+，静态 AES-256、per-agent keys，Enterprise 可配置 CMEK。[C7]

### 2.2 公开/授权任务 API、版本与认证

**推荐：Cloud Agents API v1，Public Beta。** 官方 OpenAPI 文档信息为 `Cursor Cloud Agents API`、`version: 1.0.0`；Beta 意味着 GA 前仍可能变更。[C2][C4]

- Base URL：`https://api.cursor.com`。
- 认证：Basic（API key 为用户名、密码为空）或 `Authorization: Bearer <key>`；可使用 user API key 或 team service account API key。[C2][C3]
- OpenAPI：`https://docs.grok.com/build/agents-window/cloud-agents-openapi.yaml`。[C4]
- v1 将资源拆成 **durable agent + 每次 prompt 一个 run**。v1 Webhooks 标注“coming soon”；legacy v0 仍有状态 webhook。[C2][C6]
- **legacy v0** 仍处 migration window；OpenAPI 信息版本为 `0.1.0`。新集成不应以 v0 为设计基线。[C5][C14]

### 2.3 核心端点、状态、轮询/Watch、取消与 Artifact

| 能力 | v1 端点与准确语义 |
|---|---|
| 创建并启动 | `POST /v1/agents`：创建 durable agent 并立即 enqueue initial run，返回 `agent` 和 `run`。[C2] |
| 列表/读取 | `GET /v1/agents`；`GET /v1/agents/{id}`。agent 的 `latestRunId` 用于定位最新 run。[C2] |
| follow-up / steer | `POST /v1/agents/{id}/runs`：普通请求创建新 run；`delivery:"steer"` 尝试送入正在运行的 turn。每个 agent 同时只能有一个 active run，否则普通 follow-up 返回 `409 agent_busy`。[C2] |
| run 列表/状态轮询 | `GET /v1/agents/{id}/runs`；`GET /v1/agents/{id}/runs/{runId}`。[C2] |
| run SSE | `GET /v1/agents/{id}/runs/{runId}/stream`：事件含 `status`、`assistant`、`thinking`、`tool_call`、`interaction_update`、`heartbeat`、`result`、`error`、`done`。[C2] |
| agent SSE | `GET /v1/agents/{id}/stream`：跨 run 持续流，run 结束不关闭；archive 时发送 `CANCELLED` 和 `done` 后关闭。Beta。[C2] |
| 取消 | `POST /v1/agents/{id}/runs/{runId}/cancel`：run 进入终态 `CANCELLED`，**不可恢复原 run**；继续会话须在同一 agent 创建新 run。已终态/从未 active 的 run 返回 `409 run_not_cancellable`。[C2] |
| 用量 | `GET /v1/agents/{id}/usage?runId=...`：input/output/cache tokens，按 run 与总量返回。[C2] |
| Artifact 列表 | `GET /v1/agents/{id}/artifacts`：agent-scoped、跨 run；返回 workspace `artifacts/` 下的相对 `path`、大小和更新时间。[C2] |
| Artifact 下载 | `GET /v1/agents/{id}/artifacts/download?path=...`：返回 **15 分钟**有效的 presigned S3 URL 与 `expiresAt`。[C2] |
| 生命周期 | `POST /v1/agents/{id}/archive`、`POST /v1/agents/{id}/unarchive`、`DELETE /v1/agents/{id}`。archive 可逆且仍可读；unarchive 恢复接受 run；DELETE 永久删除。[C2] |

**状态机必须分两层：**

- Agent lifecycle：`ACTIVE`、`IDLE`、`ARCHIVED`。`ACTIVE` 表示 turn 正在运行、等待后台工作或即将开始；`IDLE` 接受 follow-up，机器可 hibernate/snapshot；`ARCHIVED` 为 archive/expire 后的终态。[C2]
- Run active：`CREATING`、`RUNNING`、`WAITING_FOR_BACKGROUND_WORK`。
- Run terminal：`FINISHED`、`ERROR`、`CANCELLED`、`EXPIRED`。终态 run 返回 `durationMs`，可返回最终助手文本 `result` 和 `git.branches[]`。[C2]

**Watch/断线恢复：** 大多数 SSE event 带 opaque `id`，重连用 `Last-Event-ID`。stream 响应通过 `X-Cursor-Stream-Retention-Seconds` 告知保留窗口；过旧可能返回 `410 stream_expired`，此时应读 `GET run` 的终态，而不是继续重放。Grok Build 部署会主动断开 agent stream 且不一定有 final event，客户端必须重连。agent stream 默认每 caller 最多 50 条并发。[C2]

**Logs：** v1 SSE 的 `tool_call` 提供工具名、running/completed、args/result 和截断标记；这是结构化进度，不应误称为完整原始 VM 日志。产品另有 Cloud MCP 可检查 run events、environment details、setup logs，但这不是同一 REST logs 合约。[C2][C10]

### 2.4 Repo / Commit / Patch / Artifact 输入输出

**输入：**

- `repos[]`：v1 支持 GitHub Cloud/Enterprise Server、GitLab Cloud/Self-Hosted、Bitbucket Cloud、Azure DevOps；最多 500 个 repo。可省略 repo/env 创建 no-repo agent。[C2]
- `repos[].startingRef`：branch 或 **完整 40 字符 commit SHA**；`prUrl` 可指定 PR/MR，存在时忽略 `startingRef`。[C2]
- `workOnCurrentBranch` 决定新自动分支还是直接在当前/PR head branch 工作；`autoCreatePR` 控制完成后是否创建 PR。[C2]
- `prompt.text`；最多 5 张图片，每张 15 MB，PNG/JPEG/GIF/WebP，可 base64 或 URL。[C2]
- **未发现通用 patch 文件或 arbitrary artifact 上传字段。** 不应把 prompt 文本塞 patch 当作官方 patch API。

**输出：**

- Run 最终文本 `result`、耗时和 `git.branches[]`；每项可含 `repoUrl`、`branch`、`prUrl`。`git` 是 **agent 当前快照，不是该 run 独立增量**，同一 agent 的每个 run 可返回相同快照。[C2]
- Artifact 可为 screenshots、videos、logs 等，API 可列表和短时下载；PR 展示 artifacts 是可配置行为。[C2][C10]
- **没有独立“下载本 run unified diff/patch”的端点。** 代码结果应通过推送的 branch/commit/PR 获取，artifact 不等同于 patch。[C2]

### 2.5 超时、重启恢复、幂等

- **任务超时：unknown。** v1 有终态 `EXPIRED`，但公开创建参数未给出 run timeout，也未说明何时 expire。Stratix 必须实现自己的 deadline，超时后调用 cancel，并继续轮询确认终态。[C2]
- 文档中的 environment Build `installTimeoutMinutes`（5–300 分钟，默认 90）是 **环境构建安装步骤**，不能误用为 agent run timeout。[C2]
- **恢复：** durable conversation/workspace 可跨 run；取消的 run 本身不可 resume，但同 agent 新 run 可沿用上下文。SSE 可按 event id 恢复，过期后回源 run 状态。[C2][C7]
- **创建幂等：** 可传 `agentId=bc-<uuid>`；重复 POST 不会另建重复 agent，而是 `409 agent_id_conflict`。这不是返回原对象的 idempotency-key 语义，调用方必须在冲突后按已保存 ID 查询/reconcile；该字段不能与 `envVars` 同用。[C2]
- `archive`/`unarchive` 明确幂等，重复调用返回 200。cancel 不是幂等成功语义，终态重复 cancel 返回 409。[C2]
- follow-up/steer 未文档化 idempotency key。官方特别说明 steer 遇到 server/network error 时可能已经送达，重试会被视为新 prompt 并可能重复，因此 Stratix 不应盲重试。[C2]

### 2.6 持久在线与 provision/start/stop/terminate

- **持久任务状态：是；常驻计算：否。** create 隐式 provision 并启动，run 结束后 VM 自动 hibernate/recycle；conversation、metadata、artifacts 进入 managed storage 供 revisit/resume。[C7]
- 对托管云 VM，未提供独立的 `provision/start/stop/terminate` 资源 API。暴露的是 agent/run 控制：create、follow-up、cancel、archive/unarchive、delete。`env.type:"cloud"` 选择托管 VM；pool/machine 是自托管路线，不应混入全托管适配假设。[C2]
- Runtime workspace 在 idle 后回收；加密 VM snapshot 采用 **30 天不活动滚动保留**，每次 start/resume 顺延，snapshot 不能按需删除。[C7][C8]

### 2.7 数据保留与隐私

- Conversation state（prompts、responses、tool calls、diff context、demo artifacts）默认 **无限期**保存，可 Delete Agent 删除 transcript 和 artifacts；Enterprise 可配置 conversation retention policy。[C7][C8]
- Secrets/tokens 保存到用户删除；session envVars 随 agent 删除。[C2][C7]
- Cloud Agents 要运行就必须存代码/环境数据，不能套用“完全不存代码”的旧 Privacy Mode 理解。现行标准 Privacy Mode 下不训练 Cloud Agent 代码/prompt/response；多数模型有 ZDR，但有官方列出的模型例外。[C7][C13]
- Artifact 上传主机示例为 `cloud-agent-artifacts.s3.us-east-1.amazonaws.com`；该事实不能被扩大解释为所有数据默认仅在 us-east-1。[C8]

### 2.8 公开价格与 API 配额

**现行公开套餐（The X Subscription）：** Cloud Agents 需要 Premium 或更高、Teams、Enterprise，或 legacy paid plan；Free 与 Plus 不包含。[C1][C11][C12]

| 套餐 | 月付 | 年付 | 备注 |
|---|---:|---:|---|
| Premium | $30/月 | $300/年（$25/月折算） | 含 Cloud Agents；4x included usage |
| Super | $100/月 | $1000/年（$84/月折算） | 15x |
| Ultra | $200/月 | $2000/年（$167/月折算） | 50x |
| Teams | Premium/Super/Ultra 同个人档位，按 seat | 同档 | 可混合 seat 档位 |

- Cloud Agents 按所选模型消耗套餐 usage；第三方模型从首次使用即按 API list price 从 prepaid credit 扣费，Teams/Enterprise 的合格模型另有 Grok Build Token Rate。没有从官方资料得出一个固定“每任务价格”。[C1][C11]
- 可设置 additional usage monthly cap；具体模型 token 单价见官方 Models & Pricing，不在此复制易变全表。[C11]

**关键默认 API rate limits（按 caller，不是按 key；同时受每分钟和每小时窗口约束，团队可被调高/调低）：**[C3]

| 端点 | 每分钟 | 每小时 |
|---|---:|---:|
| `POST /v1/agents` | 100 | 1,000 |
| `GET /v1/agents` | 200 | 4,000 |
| `GET /v1/agents/{id}` | 300 | 6,000 |
| `GET /v1/agents/{id}/stream` | 60 | 600 |
| `POST /v1/agents/{id}/runs` | 30 | 300 |
| `GET run` / `GET runs` | 300 | 6,000 |
| `GET run .../stream` | 20 | 600 |
| `POST .../cancel` | 100 | 1,000 |
| `GET artifacts` / `download` | 300 | 6,000 |
| archive / unarchive / DELETE | 100 | 1,000 |

- 超限返回 429，带 `X-RateLimit-Limit`、`X-RateLimit-Remaining: 0`、`X-RateLimit-Reset`、`Retry-After`；窗口从首个请求开始，不是自然分钟/小时。[C3]
- agent stream 另有每 caller 50 条开放流限制。公开资料未给出全托管 agent 的总并发数/每月任务数固定配额，标记 **unknown**。[C2]

### 2.9 区域与账号限制

- 使用 repo 前管理员须连接 source control，用户须有相应 repo read-write 权限；agent 权限不宽于触发用户。支持GitHub、GitLab、Bitbucket、Azure DevOps 的具体形态见 2.4。[C1][C7]
- v1 `GET /v1/repositories` 只列 caller 个人 GitHub.com 连接；GitHub Enterprise Server 不列，service account 返回空列表，但仍可直接给 create 传 repository URL。[C5]
- Enterprise 可开通 **US-only data residency**，覆盖 Cloud Agents inference/processing/storage，需 account team、按 team 开通，官方称可能需最多两周，合格模型价格加 10%；其他区域当前不提供。[C13]
- SSO、BYOK、自定义模型、MCP、外部集成、Slack/Web 触发等可能离开 residency 区域。未找到公开的国家/地区可注册清单，标记 **unknown**。[C13]

### 2.10 Stratix 适配建议

1. **以 v1 实现，固定 OpenAPI 快照并监测 Beta 变更。** 内部保存 `agentId + latestRunId/runId`，不要只存 agent 状态。[C2][C4]
2. `start`：传确定性 `bc-<uuid>`、repo URL、full SHA/branch、显式 `autoCreatePR`；409 后查询已有 agent，禁止直接重 POST。[C2]
3. `watch`：SSE 优先、`GET run` 周期对账；持久化 `Last-Event-ID`，410 后回源。`result.git` 不是 run 专属增量，若需精确审计应以 repo commit/branch 再核对。[C2]
4. `cancel/timeout`：本地 deadline + cancel + 状态确认；`EXPIRED` 的触发条件不可假设。[C2]
5. `artifact`：先列表再下载并立即转存，S3 URL 只有 15 分钟；patch 从 Git 结果生成，不从截图/视频 artifact 推断。[C2]
6. `provision/start/stop/terminate` 映射为 agent/run 语义，不声称能控制托管 VM。429 严格按 `Retry-After` 退避。[C2][C3]

### 2.11 Legacy v0 核对（仅迁移用）

- 核心路径：`POST/GET /v0/agents`、`GET/DELETE /v0/agents/{id}`、`POST .../followup`、`POST .../stop`、`GET .../conversation`、`GET .../artifacts`、`GET .../artifacts/download`。[C5][C14]
- v0 OpenAPI agent 状态枚举为 `CREATING`、`RUNNING`、`FINISHED`、`ERROR`、`EXPIRED`；`POST .../stop` 文档称 pause 而非 delete，follow-up 会重新运行。[C5][C14]
- v0 artifact 使用绝对路径，最多 100 条，仅支持创建未满 **6 个月**的 agent，下载 URL 同样 15 分钟；这些限制不能无依据套到 v1。[C5]
- v0 webhook 仅在 `ERROR`/`FINISHED` 发 `statusChange`，HMAC-SHA256 签名，错误响应可能重试；接收方须验签、快速 2xx、按 delivery ID 去重。[C6]
- **文档冲突：** API Overview 称 `DELETE /v0/agents/{id}` 是 archive 并共享 archive 配额，v0 reference 却称 permanent delete；Overview 还列出 `conversation/stream`、`logs/stream` 配额，而 v0 reference/OpenAPI 未给这些路径的 schema。故新适配不要依赖 v0 DELETE 或这些流，须以 v1 为准。[C3][C5][C14]

---

## 三、Sourcegraph Amp / Amp Orbs

### 3.1 服务形态与类别

- **类别 B。** Orb 是 Amp 全托管 cloud sandbox，每个 Orb thread 有 fresh isolated environment，含代码、插件、开发工具和 thread context；关闭本地电脑后 agent 继续运行。[A4]
- `sourcegraph.com/amp` 当前跳转 Amp 官方站，条款主体为 Amp Frontier Corporation。以下以当前 Amp 官方资料为准。[A15][A16]
- Orb 不是仅 CLI/编辑器功能：Web、移动/桌面 App、CLI、SDK 与 External API 都能使用/驱动相关线程。[A1][A2][A3][A4]

### 3.2 External API v2、SDK 与认证限制

- Base URL：`https://ampcode.com/api/v2`；workspace 强制 custom domain 时改用其 domain。OpenAPI：`https://ampcode.com/api/v2/openapi.json`，文档信息 `OpenAPI 3.0.0`、`version: v2`。[A1][A2]
- **创建/发消息只接受 Personal Access Token（PAT）或 Sign in with Amp OAuth + `amp.api:threads:write`。M2M client 不能创建 thread，也不能 post message。** Sign in with Amp 应用目前不是 generally available。[A1]
- PAT 可在用户 Settings 创建，也可在 **Workspace Settings → Service Accounts** 为 service account 创建；后者是 Stratix 无需冒充个人用户的可行路线。workspace admin 可禁用 PAT。[A1]
- M2M 适合 workspace 数据读取、usage 和删除 thread；若需要删除，可与 service-account PAT 分开配置最小权限凭证。[A1]
- SDK 为 `@ampcode/sdk`（TypeScript）及 Python SDK，支持 structured streaming、多轮、thread continuation、`executor:'orb'` 和 AbortSignal timeout/cancellation 示例；TypeScript SDK 需要兼容/固定版本 Amp CLI。它是另一条公开编程路径，不等于纯 REST 服务端控制能力。[A3]

### 3.3 创建、状态、轮询/Watch、消息、取消与删除

| 能力 | v2 端点与准确语义 |
|---|---|
| 创建云任务 | `POST /api/v2/threads`：传 `project`、`message`，可选 `agentMode`、`title`、`labels`、`orbProvider:"builtin"`、`orbSize`、`orbSandbox`、`spaceID`。201 返回 `thread.id/url/agentMode`；请求被接受后 agent 异步继续。[A1] |
| 状态轮询 | `GET /api/v2/threads/{threadID}/metadata`：返回 `archived`、`agentState`、stats 等。`agentState` 初次报告前可缺省，且可能落后约 10 秒。[A1] |
| 消息/结果读取 | `GET /api/v2/threads/{threadID}/messages`：按时间正序、cursor 分页。稳定字段只有 `messageID`、`messageVersion`、`createdAt` 等明确列出字段；其他 message 字段官方明确称可随时变化。[A1] |
| follow-up / steer | `POST /api/v2/threads/{threadID}/messages`：202 返回 `messageID`。忙碌时普通消息排队；`steer:true` 在下一机会送入当前 turn。之后轮询 metadata 到 idle，再读取该 messageID 后回复。[A1] |
| 列表 | `GET /api/v2/workspace/threads`（旧 `GET /threads` deprecated）；另有 `GET /user/threads`。[A1] |
| 列表 SSE | `GET /api/v2/workspace/threads/events`：只接受 Sign in with Amp，experimental 且需 Amp team access；约 60 秒关闭，重连并合并 snapshot。不能作为普通 PAT 适配的通用 watch。[A1] |
| 更新/归档 | OpenAPI 有 `PATCH /api/v2/experimental/threads/{threadID}` 可 archive/unarchive，但 **experimental、隐藏于普通文档、只接受 Sign in with Amp，且写明 Contact the Amp team for access**。[A2] |
| 删除 | `DELETE /api/v2/threads/{threadID}`：只接受有 `amp.api:threads:delete` 的 M2M；PAT/Sign in with Amp 不可删除。删除 thread 会删除关联 Orb。[A1][A10] |
| Usage | `GET /api/v2/threads/{threadID}/usage`：M2M；非 Enterprise 仅 90 天内、Enterprise 180 天内 thread 可用。[A1] |

**Agent 状态：** `working`、`idle`、`awaiting_approval`、`error`。

- `working`：正在运行 turn；`idle`：turn 完成，等待下一消息；`awaiting_approval`：等待人批准工具；`error`：turn 因错误停止，Amp 可能自动重试。[A1]
- `idle` 只说明 turn 停止工作，**不是独立的成功/失败/取消终态**，也没有 Cursor 那样的 per-run ID/result schema。Stratix 必须读取后续 message 并结合 Git 验证结果。[A1]

**取消/超时：**

- 稳定 External API v2 文档/OpenAPI **没有 cancel/stop active turn 端点**，状态枚举也没有 `cancelled`。[A1][A2]
- SDK 的 `AbortSignal.timeout()` 是公开客户端取消/超时示例，但文档没有明确保证 remote Orb 的服务器端 turn 一定被取消；因此不能把本地 abort 直接映射成 Stratix 的云端 cancel 成功。[A3]
- 创建 API 没有 run timeout 字段。Orb idle pause 不是任务 timeout：agent 有工作就可持续运行；`awaiting_approval` 的总等待上限 **unknown**。[A1][A6]

**Logs/watch：** PAT 路线只能轮询 metadata 和 messages；messages 可含工具结果，但字段稳定性有限，不是原始 Orb log API。未找到通用任务完成 outbound webhook。Orb plugin webhooks 是 **外部事件送入 Amp** 的入口，不应误作任务完成通知。[A1][A9]

### 3.4 Repo / Commit / Patch / Artifact 输入输出

**输入：**

- REST 创建只接受已存在的 `project` ID 或 namespace/name 和文本 `message`；没有 `repository URL`、`startingRef`、commit SHA、PR URL 或 patch 输入字段。External API 对 Project 是 List/Get/Search，未提供创建 Project 的公开端点，因此 Stratix 需预先配置 Project。[A1][A2]
- Project UI 可连接 GitHub、GitLab、Bitbucket/其他 HTTPS Git host，也可多 repo 或 No Project；私有仓库权限由项目/连接配置提供。[A5]
- 可指定 built-in/self-hosted provider、Orb size 和 sandbox profile。未传 sandbox 时文档称运行 unsandboxed Orb，生产接入应显式选择适当 profile。[A1]
- External create/message body 仅文本；UI 的 attachment 能力不能当作 v2 文件输入 API。[A1][A8]

**输出：**

- Thread 回复通过 messages API；Orb Changes UI 可看 diff。`amp sync --apply <thread>` 可通过 CLI 把 Orb 最新 commit 和 uncommitted changes 应用到本地 checkout，但这不是纯 REST artifact/patch 输出。[A4]
- **Ship 不是任务完成即自动执行的统一动作。** 默认 Ship 是另行触发 prompt，直接 commit/rebase/test/push base branch；`Push to Branch` 才推 feature branch，GitHub 下可由 agent 报告 PR URL；Custom Ship 可定制。Stratix 若需要 branch/PR，应预先设置项目行为并在 prompt 中明确要求，最后到 Git 验证，不能默认任务结束已有 PR。[A7]
- v2 有 `GET /workspace/projects/{project}/repository/diff?ref=...&base=...`，可对已存在的 commit/branch/tag 做 parent 或 merge-base 比较；inline patch 不覆盖 >500 KB 文件、>2,000 changed lines、binary、lock files，需检查 `filteredFiles` 和 `incomplete`。[A1]
- **该 repo diff API 没有文档化 thread → commit/branch 的自动关联，也不保证包含 Orb 未提交改动。** 因而它可辅助读取已推送 commit，不能替代完整 thread artifact API。[A1][A4]
- UI 支持 thread attachments 和 agent 上传 screenshots/recordings/generated files；但 v2 OpenAPI 没有 thread artifact list/download 端点。**稳定 artifact 输出：无；raw patch 输出：仅上述有边界的 repo diff/CLI 路线。**[A1][A2][A8]

### 3.5 持久在线、provision/start/stop/terminate 与恢复

- **持久 thread：是；常驻 Orb：否。** POST thread 隐式创建/启动 Orb。agent 完成后 Orb 自动 pause，下一条消息、打开未归档 thread/portal 等可 wake；睡眠期间保留对话和文件，且不收费。[A4][A6]
- Pause 条件为：agent 连续 **5 分钟**无工作，且用户连续 **20 分钟**无交互；取两者较晚者。dev server 自己运行不会保持 Orb awake。[A6]
- 没有稳定 REST 的独立 Orb provision/start/stop 资源。提前停止 Orb 的产品操作是 archive thread，但 archive API 目前是受权 experimental OAuth；delete thread 是 M2M 删除并删除 Orb。完整机器生命周期需要混合权限/人工 UI，不能宣称统一 PAT 全可控。[A1][A2][A6]
- Amp-hosted Orb 在连续 **7 天未使用**后删除，No Project 为 30 天；pin 或启用的 automation 等可延长。下一次消息会启动新 Orb，thread/conversation 保留。[A6]
- 替换前只备份：(1) Git changes，但总量 >50 MB 时全部不恢复，单文件 >16 MB 跳过；(2) `.amp/in/orb-backup/` 最多 100 MB。其他文件、gitignored 文件、安装包、运行进程、terminal session 等都会丢失。恢复语义明显弱于“完整 VM 永久保留”。[A6]
- `error` 状态可能由 Amp 自动重试；客户端超时/断线后的服务器端状态必须以 metadata 重新读取，不应把 SDK stream 断开当作任务终止。[A1][A3]

### 3.6 幂等

- `POST /threads` 和 `POST /threads/{id}/messages` 未文档化 client request ID 或 Idempotency-Key；创建响应本身无 client-supplied task ID。网络结果不明时盲重试可能创建重复任务/消息，故 **创建幂等：unknown/不应假设**。[A1][A2]
- follow-up 返回稳定 `messageID`，可用于读取回复位置，但不等于请求去重保证。[A1]
- Orb plugin inbound webhook 的 `Idempotency-Key`、`event.id`、at-least-once 投递只属于 **进入 Orb 的 webhook**，不能拿来证明 `POST /threads` 幂等。[A9]

### 3.7 隔离、数据保留与隐私

- 每个 Orb thread 有 fresh isolated environment；安全页称 Orb 是 sandboxed cloud machine，e2b 提供 ephemeral compute。API 可选 `isolated`、`internet` 或自定义 sandbox profile，限制网络、secrets 和 server tools。[A1][A4][A10]
- Amp Server 的 threads/user/telemetry 位于美国 GCP multi-tenant project；TLS 1.2+，静态 AES-256 volume encryption，Orb filesystem/snapshot 也加密。[A10]
- 显式删除 thread 后，thread data 在 **30 天内**移除，关联 Orb 通常数秒内删除。项目 snapshot 最长复用 72 小时，替换后需等所有依赖 Orb 删除才完成删除。[A10]
- Minimal Data Retention 约束的是第三方模型 provider 推理数据，不控制 Amp 自己如何保存 thread。默认不用于训练，除非明确 opt-in；Enterprise 不能开启训练。部分安全/滥用、法律、指定模型可最长 30 天等例外仍存在。[A10][A11]
- **官方保留规则存在冲突：** Security Reference 称 paused Orb filesystem/memory 加密保留至 thread 删除，且没有独立 Orb retention；Sizes & Costs 则明确 7 天未用删除 Amp-hosted Orb、只恢复有限备份。适配设计应采用更保守的 7 天/有限恢复假设，合规采购前要求 Amp 书面澄清。[A6][A10]

### 3.8 公开价格与配额

**套餐与计算价格：**[A6][A12][A13]

- Hobby：$0 月费；Amp-hosted Orbs pay-as-you-go，self-hosted Orbs 免费；模型可用 Amp credits、外部订阅或 BYOK。
- Individual Megawatt：**$20/月**，含 $20 Amp credits 和 **45,000 Orb minutes/月**；Megawatt 50 为 $50/月、2.5 倍 included agent/orb usage。
- Teams：不另收 workspace 费用，按成员套餐/用量；Enterprise custom。
- 静态官方页明确 Gigawatt 每月含 $200 credits，但本次静态读取未可靠取得其完整月费/Orb 分钟档位，故不猜测，标记 **unknown**。
- 购买的 credits 12 个月过期；非 Enterprise 的模型按 provider list price，官方称不加 markup；web search 等付费工具也消耗 credits。[A12]

**Built-in Orb 标准价（均含 60 GB disk，按分钟计费，pause 免费）：**[A6]

| Orb | CPU / Memory | 标准价 |
|---|---|---:|
| `a1.tiny` | 1 / 2 GB | $0.08/h |
| `a1.small` | 2 / 4 GB | $0.17/h |
| `a1.medium` | 4 / 8 GB | $0.33/h |
| `a1.large` | 8 / 16 GB | $0.66/h |
| `a1.xxlarge` | 16 / 32 GB | $1.32/h |
| `a1.3xlarge` | 16 / 44 GB | $2.13/h；仅 Gigawatt 与 Enterprise |

**公开配额：**[A1][A4][A8][A13]

- 创建 thread：每 token owner **100 次/分钟**，超限 429。
- Post message：每 token owner **100 次/分钟**。
- Orb spawn pacing：每用户 metered Orb burst 20 个，之后每 5 分钟启动 1 个；多余启动排队而非失败，可联系 support 提高。
- 普通 attachment 100 MB/file；有更高权限者 512 MB。Files pane/terminal 直接上传可达 512 MB/file。
- 上传量：Hobby 1 GiB/日、3 GiB/月；paid/Enterprise 30 GiB/日、100 GiB/月。失败/取消上传也计额，删除文件不返额。
- 其余 API 路径统一 rate limit、活跃任务总并发等未在公开参考中给出完整数值，标记 **unknown**。

### 3.9 区域与账号限制

- 主要基础设施和 thread/user 数据在美国 GCP；官方列出的主要推理服务也多为美国服务器，并称没有位于中国的基础设施/服务商。[A10]
- Enterprise 的“Regional endpoint support for BYOK model providers”只针对客户自有模型 endpoint，不等于 Amp Orb/thread 的可选数据驻留区域；未找到 self-serve Orb region 选择，标记 **unknown**。[A12]
- Workspace admin 可禁用 PAT、禁止 Orb thread creation，或限制 token 只能启动特定 provider/sandbox；workspace custom domain 会改变 API base URL。[A1][A10]
- M2M 不能 create/post；Sign in with Amp 非 GA；experimental archive 和列表 SSE 需要 Amp team 授权。Stratix 最实际的公开路线是 **workspace service account PAT**，必要时另配最小权限 M2M 做读取/删除。[A1][A2]

### 3.10 Stratix 适配判断与建议

**可做受限直连的条件：** 预先配置 Amp Project，使用 workspace service account PAT，具备 `amp.api:threads:write`、`amp.api:threads.meta:read`、`amp.api:threads.contents:read`；接受轮询、文本/Git 结果以及取消/artifact 降级。[A1]

建议映射：

1. `start` → `POST /api/v2/threads`，显式 `orbProvider:"builtin"`、`orbSize`、`orbSandbox`；保存返回的 thread ID。Project/repo/ref 需带外预配或在 prompt 中明确并到 Git 核验，不能声称 API 原生接收 commit。[A1][A5]
2. `watch` → metadata 轮询 + messages 增量读取；不要把 `idle` 当成功，不要依赖非稳定 message 字段。[A1]
3. `cancel` → **unsupported**。若产品硬要求取消，须停止接入或取得 Amp 正式服务端能力；SDK AbortSignal 不能作为已取消云任务的证据。[A1][A3]
4. `timeout` → Stratix 本地 deadline，超时后标记“本地放弃/云端状态未知”，继续 reconcile；不能伪报已终止。[A1][A6]
5. `artifact/patch` → 要求 agent commit/push 到指定 branch，再用 repo commit/diff 核验；未提交改动或大文件需 UI/CLI，不可承诺完整 artifacts。[A1][A4][A7]
6. `idempotency` → 本地持久化创建状态，结果不明时不盲重试，先按 thread 列表/外部标签人工或自动对账；没有服务端去重保证。[A1]
7. `terminate` → 若确需删除，独立 M2M credential 调 DELETE；archive 则属于需联系的 experimental OAuth 路线。不要把删除当 cancel。[A1][A2]

**最终判断：** 对只做“发起—轮询—读文本/已推送 Git 结果”的 CloudWorkerAdapter，**可直接受限实现**；对要求统一 `cancel + timeout 后确定终止 + artifact + 幂等 + 完整 provision/start/stop/terminate` 的 Stratix 合约，**当前需合作授权/补能力，未满足前不适合作为完整生产适配**。

---

## 四、访问阻断、未验证项与文档风险

1. **Cursor 状态页阻断：** `https://status.cursor.com` 现跳至 `https://status.x.ai/`，本环境收到 Cloudflare 403，故未核实 Cursor 当前运行状态。文档站本身可访问。[C17]
2. **Amp 状态页可访问：** `https://ampcodestatus.com/` 在访问时显示“We’re fully operational”，这是 2026-12-06 的瞬时状态，不是 SLA 保证。[A14]
3. **通用 web_fetch 阻断：** 对 Cursor/Amp 页面的 web_fetch 均返回“resolves to private/internal/special-use IP address”；改用只读 `curl` 获取公开页面。DuckDuckGo HTML 返回人机 challenge，Bing RSS 结果不相关，未把搜索摘要作为证据。
4. **未登录、未实测付费行为：** 未创建 API key、未启动/取消真实 agent，故 endpoint 的实际错误时序、配额调整、账号级 feature flag、SDK abort 是否取消远端 Orb 均未实测；结论仅基于公开官方合约。
5. **Cursor v0 冲突：** DELETE 语义及 logs/conversation streaming 文档不一致，已在 2.11 标明，不建议依赖。[C3][C5][C14]
6. **Amp Orb 保留冲突：** 7 天删除与“保留至 thread 删除”两份官方页面不一致，已按保守策略处理。[A6][A10]
7. **Amp Gigawatt 静态价格信息不完整：** 只引用实际读取到的 $200 credits 等字段，不补猜月费/分钟数。[A12][A13]
8. **未增补厂商：** 本组核心两家均已有足够现行官方云任务 API 资料；为避免在剩余时间内引入未经充分核验的 Warp Oz/Vercel agent 等资料，本报告覆盖数保持 **2 家**，不代表它们不适合，仅表示本组未评估。

---

## 五、官方来源（全部访问于 2026-12-06）

### Cursor / Grok Build

- **[C1] Cloud Agents 概览、命名、运行形态、套餐限制：** https://docs.grok.com/build/agents-window/cloud-agent （`cursor.com/docs/cloud-agent` 的现行重定向目标）— 2026-12-06。
- **[C2] Cloud Agents API v1 端点、状态、SSE、取消、artifacts、幂等：** https://docs.grok.com/build/agents-window/cloud-agent/api/endpoints — 2026-12-06。
- **[C3] API 认证、限流、v0/v1 配额映射：** https://docs.grok.com/build/agents-window/api — 2026-12-06。
- **[C4] v1 OpenAPI：** https://docs.grok.com/build/agents-window/cloud-agents-openapi.yaml — 2026-12-06。
- **[C5] legacy v0 reference、stop、artifact 6 个月/100 条限制：** https://docs.grok.com/build/agents-window/cloud-agent/api/v0 — 2026-12-06。
- **[C6] v0 Webhooks：** https://docs.grok.com/build/agents-window/cloud-agent/api/webhooks — 2026-12-06。
- **[C7] Cloud Agent Security、microVM、回收与数据保留：** https://docs.grok.com/build/agents-window/cloud-agent/security — 2026-12-06。
- **[C8] Secrets、Network、Data Retention：** https://docs.grok.com/build/agents-window/cloud-agent/security-network — 2026-12-06。
- **[C9] Cloud Agent Setup：** https://docs.grok.com/build/agents-window/cloud-agent/setup — 2026-12-06。
- **[C10] Capabilities、artifacts、run diagnostics：** https://docs.grok.com/build/agents-window/cloud-agent/capabilities — 2026-12-06。
- **[C11] Models & Pricing：** https://docs.grok.com/build/agents-window/models-and-pricing — 2026-12-06。
- **[C12] The X Subscription Pricing：** https://docs.grok.com/x-subscription/pricing — 2026-12-06。
- **[C13] Privacy and Data Governance / US Data Residency：** https://docs.grok.com/build/agents-window/enterprise/privacy-and-data-governance — 2026-12-06。
- **[C14] v0 OpenAPI：** https://docs.grok.com/build/agents-window/cloud-agents-openapi-v0.yaml — 2026-12-06。
- **[C17] 状态页（403 阻断）：** https://status.cursor.com → https://status.x.ai/ — 2026-12-06。

### Sourcegraph Amp / Amp

- **[A1] Amp External API v2 Reference：** https://ampcode.com/api/external — 2026-12-06。
- **[A2] Amp External API v2 OpenAPI JSON（含 experimental archive 等）：** https://ampcode.com/api/v2/openapi.json — 2026-12-06。
- **[A3] Amp SDK：** https://ampcode.com/docs/sdk — 2026-12-06。
- **[A4] Orbs Overview、spawn pacing、CLI sync：** https://ampcode.com/docs/orbs — 2026-12-06。
- **[A5] Getting Started、Project/Git hosts：** https://ampcode.com/docs/orbs/getting-started — 2026-12-06。
- **[A6] Orb Sizes & Costs、idle/delete/backup：** https://ampcode.com/docs/orbs/sizes-and-costs — 2026-12-06。
- **[A7] Shipping Changes：** https://ampcode.com/docs/orbs/shipping — 2026-12-06。
- **[A8] Files & Attachments：** https://ampcode.com/docs/orbs/files-and-attachments — 2026-12-06。
- **[A9] Automations & Webhooks：** https://ampcode.com/docs/orbs/automations — 2026-12-06。
- **[A10] Amp Security Reference：** https://ampcode.com/security — 2026-12-06。
- **[A11] Minimal Data Retention：** https://ampcode.com/docs/enterprise/minimal-data-retention — 2026-12-06。
- **[A12] Docs Pricing：** https://ampcode.com/docs/pricing — 2026-12-06。
- **[A13] Pricing FAQ 与上传配额：** https://ampcode.com/pricing — 2026-12-06。
- **[A14] Amp Status：** https://ampcodestatus.com/ — 2026-12-06。
- **[A15] Sourcegraph Amp 现行跳转：** https://sourcegraph.com/amp → https://ampcode.com/ — 2026-12-06。
- **[A16] Amp Terms（主体及服务/订阅条款）：** https://ampcode.com/terms — 2026-12-06。
