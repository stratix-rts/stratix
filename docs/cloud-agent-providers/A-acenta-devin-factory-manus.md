# A 线：云端 Agent 服务商评审（Acenta / Devin / Factory / Manus）

访问日期：2026-12-06（全部资料为本地已抓取官方页面，未联网复核）
取证方法：本地文件 `grep` / `sed` 定向检索；openapi 大文件只提端点清单，不整体读入。

---

## 0. 结论速览

| 厂商 | 类别 | 一句话结论 |
|---|---|---|
| Acenta | B | 官方 `acenta.ai/api.md` 确有自助 key 任务 API（`POST /agents/{id}/tasks`、长轮询、cancel），推翻"无 API"旧结论；但只有文本 output、无文件/diff 下载、无 repo 入参、private preview、账号必须 OpenAgents SSO——是否接入需 owner 裁定 |
| Devin (Cognition) | A | v3 Organization API 自助开 service user key，创建/轮询/sleep/terminate/消息/PR/附件下载/结构化输出齐全，有 `max_acu_limit` 预算闸门，首选 |
| Factory (Droid) | A | `POST /api/v0/droid/execute` 单调用起 Droid，Environment 天然一次性隔离，artifacts + 文件下载；但 API 0.1.0、状态无失败终态、若干端点标 "selected organizations only"，需实测 |
| Manus | A | v2 API 最规范：webhook + 签名 + stop/resume + 结构化输出 + 产物下载，限额明示；但是通用办公 Agent，无 git/PR 产物，上传文件 48h 过期 |

---

## 1. Acenta

**类别：B（全托管，任务 API 存在但生命周期有缺口）**。官方指南 `https://acenta.ai/api.md`（文档页 "Working with your agent" 原文指引 "Point your agent to the guide at acenta.ai/api.md"）确实定义了面向普通客户的任务 API；证据：`/tmp/cloud-agent-research/acenta-api.md`、`/tmp/cloud-agent-research/acenta-using-your-agent.txt:54-56`。

> ⚠️ 对「已知结论」的修正：上一轮结论「无证据提供可直接派任务的公开 API」**不成立**。本地资料中**没有任何** `/api/integrations/openagents/` 字样（`grep -r 'integrations/openagents'` 零命中），无法佐证该组接口；而 `acenta-api.md` 明确写着 "You have been given an Acenta API key. With it you can create helper agents in the cloud, give them tasks, collect their answers"，并给出 `POST /agents/{id}/tasks`、`GET /tasks/{task_id}?wait=60`、`POST /tasks/{task_id}/cancel`。但**账号体系仍是 OpenAgents**："Acenta uses your OpenAgents account to sign in; there's no separate password"（account-and-email）、ToS "You need an OpenAgents account to manage your Agent Boxes"。helper 不经 Workspace（"Helpers made with a key have no Workspace; they work only through this API"），是否算 owner 排除的「OpenAgents 通道」需 owner 裁定。

| 项 | 结论 | 证据 |
|---|---|---|
| 1 类别 | B | 见上 |
| 2 任务 API | Base `https://acenta.ai/api/v1`（路径无版本号外的其他版本，版本策略 unknown）；`Authorization: Bearer $ACENTA_API_KEY`；自助开通：dashboard `/dashboard/api-keys` 创建 key。CLI `@acenta/cli`（`acenta login/connect`）是交互式 tmux 通道，不是任务 API | acenta-api.md；acenta-using-your-agent.txt:38-56 |
| 3 提交字段 | 仅 `{"prompt", "session_id"?, "timeout_minutes"?: 1-240, 默认 30}`；**无** repo/branch/commit/附件/环境变量结构化字段（示例在 prompt 里写 "Clone https://github.com/... and list the failing tests"） | acenta-api.md |
| 4 产物 | 任务对象仅 `output`、`error`（文本）；文件留在 helper 的 `/workspace`，**无文件下载/diff/branch/PR 端点**（unknown） | acenta-api.md |
| 5 状态观测 | 轮询 `GET /tasks/{id}?wait=60`（长轮询，单次最多 60s）；`GET /agents/{id}/tasks` 最近 50 条；无 SSE/webhook/日志端点 | acenta-api.md |
| 6 取消 | `POST /tasks/{task_id}/cancel`（queued 或 running）；终态 done/failed/cancelled；取消后不能恢复任务，只能用 `session_id` 延续对话开新任务 | acenta-api.md |
| 7 超时/并发/幂等 | 任务级 `timeout_minutes` 1-240；"An agent runs one task at a time; extra tasks queue"；`Idempotency-Key` 仅注明用于 `POST /agents`（任务级幂等 unknown）；账号 `agent_limit` 见 `GET /account`（数值 unknown，超限 409）；重启后可用 `GET /tasks/{id}`、`GET /agents/{id}/tasks` 对账 | acenta-api.md |
| 8 机器生命周期 | 常驻 Agent Box（非一次性）：`POST /agents`→state `queued`→`ready`（"usually 1-2 minutes"）；`POST /agents/{id}/start` 与 `/stop`（stop 保留文件、"a stopped helper costs nothing"）；`DELETE /agents/{id}` 终止并删文件；状态 queued/ready/stopped/error | acenta-api.md |
| 9 隔离/保留 | 每 agent 独立容器 + 内存/CPU 限额；模型供应商 key 留在管理服务、不进 box；用量记录只含 token 数不含 prompt，按请求记录保留约 7 天；推理代理不保留 prompt 内容日志（ByteCompute 后端承诺省略 prompt，其他供应商 "may have different data-handling practices"）；DigitalOcean 托管；每 agent 10GB 持久存储 | acenta-doc-security-and-privacy.txt；acenta-privacy.txt；acenta-doc-usage-and-limits.txt |
| 10 价格/配额 | Standard $25/月（qwen-3.8-27b）、Smart $45/月（gpt-6.2-sol）、Bring-your-own-agent $10/月；按用量：Standard $0.20/1M tokens、至少 $0.25/清醒日；Smart **页面自相矛盾**：一处 $0.50、一处 $0.75；月含 130M tokens（新输入×2、缓存输入×¼、输出×12 加权）；充值最低 $10；无需企业合同；API helper 只能按用量付费（key 不能充值/开月付，余额空返回 402） | acenta-pricing.txt；acenta-doc-usage-and-limits.txt；acenta-api.md |
| 11 区域/账号 | 运营方 BestAI, LLC；服务处于 **private preview**（ToS 2026-11-07）；区域 unknown（仅知 DigitalOcean）；支付支持卡/Apple Pay/Google Pay/Alipay；限制：每 agent ≤3 workspaces、每 workspace ≤3 agents；模型名/能力 "may change during private preview" | acenta-terms.txt；acenta-privacy.txt；acenta-doc-usage-and-limits.txt |
| 12 Stratix 判断 | **需 owner 裁定（技术上有 API，但产物链路缺口大）**：① 任务 API 不经 Workspace 即可派活，技术上可接入；② 但无 diff/文件下载端点、无结构化 repo/branch 输入、无 webhook/日志，只能拿到文本 output，产物需在 prompt 里要求贴 diff 或另想办法取文件；③ private preview、模型为 qwen/gpt 别名、Smart 定价页面矛盾，稳定性存疑；④ 账号必须 OpenAgents SSO——若 owner 的排除包含「OpenAgents 账号体系」，则结论为不接入 | 综合 |

---

## 2. Devin (Cognition)

**类别：A（全托管 Agent，公开任务 API，创建-状态-取消-产物主链路完整）**。证据：`/tmp/cloud-agent-research/devin-api-overview.raw`、`devin-auth.raw`、`devin-v3-create.raw`、`devin-v3-get.raw`、`devin-v3-messages.raw`、`devin-v3-send.raw`、`devin-v3-delete.raw`、`devin-v3-archive.raw`、`devin-v3-attachments.raw`、`devin-v3-openapi.yaml`、`devin-common.raw`、`devin-pricing.raw`、`devin-security.raw`、`devin-privacy.raw`、`devin-migration.raw`。官方 URL：`https://docs.devin.ai/api-reference/v3/overview`、`https://devin.ai/pricing`、`https://docs.devin.ai/enterprise/security`（2026-12-06）。

| 项 | 结论 | 证据 |
|---|---|---|
| 1 类别 | A | 见上 |
| 2 任务 API | Base `https://api.devin.ai/v3/organizations/*`（Enterprise 另有 `/v3/enterprise/*`，109 条路径，需企业）；OpenAPI `info.version: 3.0.0`；`Authorization: Bearer cog_…`，两种凭据：Service User API Key（Settings > Devin API > Service users，RBAC 角色）或 Personal Access Token；**公开自助开通**。v1/v2 旧 key（`apk_user_`/`apk_`）"deprecated…during the deprecation period"（截止日 unknown）。另有 ACP WebSocket `wss://api.devin.ai/acp/live`（PAT） | devin-api-overview.raw；devin-auth.raw:15-117；devin-migration.raw |
| 3 提交字段 | `POST /v3/organizations/{org_id}/sessions`，必填仅 `prompt`；可选 `attachment_urls[]`、`secret_ids[]`、`session_secrets[]`（内联键值，可当环境变量用）、`knowledge_ids`、`playbook_id`、`max_acu_limit`、`devin_mode`（normal/fast/lite/ultra/fusion/swe-2-medium/high/max）、`bypass_approval`、`platform`（如 windows 或 outpost 池）、`resumable`（默认 true，false=一次性）、`structured_output_schema`（JSON Schema ≤64KB）、`create_as_user_id`、`tags`、`title`、`memory_enabled`。**repo/branch 不是结构化输入**：`repos` 字段 "Read-only: derived from repo tokens in the prompt"，官方示例在 prompt 里写 `Repo: my-org/my-repo (branch: fix-flaky-tests)`；commit 字段无 | devin-v3-create.raw:85-311；devin-v3-openapi.yaml:2430；devin-common.raw:435-450 |
| 4 产物 | `SessionResponse.pull_requests[]{pr_url, pr_state}`；附件：`GET …/sessions/{devin_id}/attachments` → `GET /v3/organizations/{org_id}/attachments/{attachment_id}/{name}`（307 跳转到短时效 URL，"logs, screenshots, generated code"）；`structured_output`（经 schema 校验的 JSON）；`GET …/messages` 游标分页取对话/工具轨迹。原始 diff 端点无（需走 PR） | devin-v3-create.raw:429；devin-common.raw:130-178 |
| 5 状态观测 | 轮询 `GET …/sessions/{devin_id}`：`status` ∈ new/claimed/running/exit/error/suspended/resuming + `status_detail`（working/waiting_for_user/waiting_for_approval/finished/inactivity/usage_limit_exceeded/out_of_credits/…）；`GET …/messages`；ACP WebSocket 可双向流式。**无出站 session 状态 webhook**（OpenAPI 中 webhook 仅为 Automations 的入站触发器） | devin-v3-create.raw:461-503；devin-api-overview.raw |
| 6 取消 | `DELETE …/sessions/{devin_id}` = Terminate："Once terminated, a session cannot be resumed"，记录保留可查；`POST …/sleep` = 挂起（发消息 "automatically resumed if suspended"）；`archive`/`unarchive`（归档并休眠） | devin-v3-delete.raw；devin-v3-archive.raw；devin-v3-send.raw |
| 7 超时/并发/幂等 | 预算：`max_acu_limit`（ACU=计费单位，单价 unknown）；并发：官网对比表 "Concurrent sessions limit" Pro/Max "Up to 150"、Teams "Up to 150 per user"、Enterprise "Unlimited"；速率限制仅见 `429`，数值 unknown；幂等键：v3 OpenAPI 全文无 `idempotency`（unknown）；重启后对账：`GET …/sessions/{id}`、`GET …/sessions`（列表）可行 | devin-pricing.raw；devin-v3-openapi.yaml；devin-api-overview.raw |
| 8 机器生命周期 | 每 session 独立 VM（"clones the repo… runs in its own VM with a shell, browser, and full repo access"）；`resumable=false` 为一次性；`sleep` 保留 VM 状态、发消息自动唤醒；`platform` 可指定 windows/BYOB outpost 池 | devin-common.raw:447；devin-v3-create.raw:254-260 |
| 9 隔离/保留 | AWS；传输与静态加密；SOC 2 Type II（2024-09 起）；"By default, Cognition does not train its models on customer data or code"，**但隐私政策写 "depending on the terms…using User Content to train, fine tune and improve the models"**（两处表述需以合同为准）；保留期 "for the duration of the customer relationship unless specified otherwise"；Enterprise 专用部署数据留在客户租户，可选 VPC 部署 | devin-security.raw；devin-privacy.raw |
| 10 价格/配额 | Free $0（**不含 Devin API**，图标 "Not included"）；Pro $20/月；Max $200/月；Teams $80/月（≤100 成员，自助）；Enterprise 定制（联系销售，含 Enterprise API/RBAC/VPC）。超量按 on-demand credits "consumed at API pricing"，**ACU 单价页面未给（unknown）**。Pro/Max/Teams 是否含 API：行为图标无文本标签，推断包含 | devin-pricing.raw |
| 11 区域/账号 | 数据 "transfer, store, and process…throughout the world, including the EU, UK and the US"；页脚有 "Supported Regions" 链接但内容未抓取（unknown）；ToS 与 Trust Center（SafeBase JS 渲染）未抓到正文（unknown）；Enterprise API 需企业合同 | devin-privacy.raw；devin-terms.raw（仅错误页）；devin-trust.raw |
| 12 Stratix 判断 | **可直接接入**（Teams 或 Pro 自助开 service user key）。理由：主链路完整（创建/轮询/sleep/terminate/消息/PR/附件下载/结构化输出）、有 `max_acu_limit` 预算闸门、`resumable=false` 一次性模式、RBAC 审计、SOC 2。注意：repo/branch 要写进 prompt；无幂等键需自行以 title/tags 去重；ACU 单价与速率上限需实测 | 综合 |

---

## 3. Factory (Droid)

**类别：A（全托管，公开任务 API，主链路完整；但 API 版本 0.1.0、若干端点标注"selected organizations only"，需实测）**。证据：`/tmp/cloud-agent-research/factory-api.raw`、`factory-execute-guide.raw`、`factory-execute.raw`、`factory-openapi.raw`（101 条路径）、`factory-environments.raw`、`factory-run-env.raw`、`factory-computer-overview.raw`、`factory-deploy.raw`、`factory-controls.raw`、`factory-privacy-data.raw`、`factory-terms.raw`、`factory-pricing-*.raw`、`factory-status.raw`。官方 URL：`https://docs.factory.com/api-reference/droid`、`https://docs.factory.com/droid-exec/execute-api`、`https://docs.factory.com/pricing/organizations`（2026-12-06）。

| 项 | 结论 | 证据 |
|---|---|---|
| 1 类别 | A（带保留） | 见上 |
| 2 任务 API | Base `https://api.factory.ai`，OpenAPI `version 0.1.0`，路径前缀 `/api/v0/`；`Authorization: Bearer <key>`：Factory API key（`fk-…`，app.factory.ai/settings/api-keys 自助创建）、Service Account API key 或用户 access token（JWT，可带 `X-Factory-Org-Id`）；**公开自助开通**。CLI `droid exec`/SDK 为本地 headless 模式，与云端 Execute API 是两条路 | factory-api.raw；factory-execute-guide.raw:13-27 |
| 3 提交字段 | `POST /api/v0/droid/execute` 体仅 `prompt`（必填）、`target{kind: environment / computer / session + 对应 ID}`、`model`、`reasoningEffort`（后两者仅新 session 生效）。**无 repo/branch/commit/附件/环境变量字段**：仓库由 Environment（"add repositories, and define setup commands"，构建为可复用快照）或 Droid Computer（`CreateComputerRequestBody.repos[]`）预先决定；分支经 session 设置 `worktree` 对象/UI 选择；附件只能走 `POST /sessions/{id}/messages`（text/images/files，PDF）；密钥走 org computer-secrets/runtime secrets | factory-execute.raw:28-205；factory-environments.raw；factory-openapi.raw |
| 4 产物 | `GET /api/v0/sessions/{id}` 返回 `artifacts[]`（"Integration artifacts (pull requests, issues, pages) the session touched"）；`GET …/messages` 含 text/thinking/tool_use/tool_result（文件内容可出现在 tool_result）；文件下载：`POST /api/v0/computers/{id}/files/{fileName}/create-download` → 时效 URL；`factoryCredits` 用量。无 diff 端点（unknown） | factory-openapi.raw；factory-execute-guide.raw:73-85 |
| 5 状态观测 | 轮询 `GET /api/v0/sessions/{sessionId}?computerId=…`：`status` 仅 idle/pending/running，`completedAt`；完成判定 = `idle` **且** messages 中出现 `id` 在返回 `messageId` 之后的 assistant 消息（官方提醒"do not treat the first idle as completion"）；无 SSE（OpenAPI 0 处 event-stream）；webhook 仅 Automation 入站触发（44 处均为入站/投递日志），**无出站状态回调** | factory-execute-guide.raw:73-90；factory-openapi.raw |
| 6 取消 | `POST /api/v0/sessions/{id}/interrupt`："Interrupts a running agent loop. Idempotent if already idle"（标注 "enabled for selected organizations only"）；`DELETE /api/v0/sessions/{id}` 删除（带 `computerId` 则归档，同样标注 selected orgs）。终态只有 `idle`，**无 failed/cancelled 状态**（unknown）；恢复：以 `target.kind=session` 续发消息即可继续同一 session | factory-openapi.raw |
| 7 超时/并发/幂等 | 预算：`GET /api/billing/limits`（仅付费层返回）、`/api/v0/organization/usage/limits/{global,users,groups,shared}`（credits 限额）；Persistent 池："A session holds its slot while it runs and for 30 minutes after it goes idle"；并发上限数值 unknown；execute 错误码含 402/409/413/424/429/451/503；**无幂等键**（OpenAPI 无 `idempotency`，仅部分端点自称 Idempotent）；重启后对账：`GET /sessions/{id}`、`GET /sessions` | factory-openapi.raw；factory-computer-overview.raw:99 |
| 8 机器生命周期 | 三种算力：Environment（每次 execute 从 active build 开新机，"not listed in your Droid Computers and is cleaned up after it goes idle"）；持久 Droid Computer（"auto-pause when idle and auto-resume when a new session targets them"；`POST /computers` 创建，`providerType` 如 `e2b`/`byom`；`restart`=resume/reboot；`refresh`；`DELETE` 永久删除并归档 session；status provisioning/active/error，providerStatus 含 paused/snapshotting/terminating）；Remote Control（自有机器） | factory-computer-overview.raw:50；factory-openapi.raw |
| 9 隔离/保留 | Factory Managed "Customer content is tenant-isolated"；平台托管机 "block all public inbound traffic… all access routes through the daemon's outbound relay"；会话 transcript 默认同步到 Factory 云（含 tool_result 文件内容），可用 `local-only` 标签/`cloudSessionSync=false` 关闭；`sessionRetentionDays` 14–365；telemetry 可关；企业级模型端点支持零保留（Bedrock/Vertex/Azure OpenAI）；Factory Private（VPC，Private Preview）；EU 独立部署仅 Enterprise | factory-deploy.raw:15-29,188-194；factory-controls.raw:691；factory-privacy-data.raw |
| 10 价格/配额 | Free $0（BYO inference）；Pro $20/月；Plus $100/月（~5x Pro）；Max $200/月（~10x Pro）；Teams $60/月/团队 + $40/月/人（≤10 席）；Business/Enterprise 定制（联系销售，含 ZDR/SSO/审计/数据驻留）。个人档为滚动速率限制（5h/7d/30d 三窗口），Extra Usage 预付 credits 最低 $10；credits 同时计模型与 "compute usage for cloud environments"，**云机单价 unknown** | factory-pricing-page.raw；factory-pricing-individual.raw；factory-pricing-org.raw |
| 11 区域/账号 | 默认 Global（US）；EU 部署 "available to enterprise customers"；Factory Private "in Private Preview"；运营方 The San Francisco AI Factory, Inc.（Delaware），加州法管辖；出口管制/受支持国家条款未在本地资料中找到（unknown）；隐私政策页为 JS 渲染未抓到正文（unknown） | factory-deploy.raw；factory-terms.raw；factory-privacy.raw |
| 12 Stratix 判断 | **可直接接入**（Pro 自助 key；需先在 Settings → Environments 建 Environment 或建持久 Droid Computer）。理由：单调用 `execute` + 轮询 + artifacts + 文件下载链路齐全、Environment 天然一次性隔离、有 credits 限额。风险：API 0.1.0 预稳定；状态无失败/取消终态，需靠 messages 判定；`GET session?computerId`/`interrupt` 标注 "selected organizations only" 必须先用真实账号实测是否开通；仓库/分支非请求级参数 | 综合 |

---

## 4. Manus

**类别：A（全托管，公开任务 API，创建-状态-取消-产物-webhook 主链路完整；但产物是通用文件/网站而非代码 diff/PR）**。证据：`/tmp/cloud-agent-research/manus-intro.raw`、`manus-auth.raw`、`manus-rates.raw`、`manus-create.raw`、`manus-detail.raw`、`manus-send.raw`、`manus-messages.raw`、`manus-stop.raw`、`manus-lifecycle.raw`、`manus-webhooks.raw`、`manus-artifacts.raw`、`manus-file-upload.raw`、`manus-device-list.raw`、`manus-openapi.raw`（42 条路径）、`manus-security.raw`、`manus-status.raw`。官方 URL：`https://open.manus.ai/docs/v2/overview`、`https://open.manus.ai/docs/v2/rate-limits`、`https://manus.im/security`（2026-12-06）。

| 项 | 结论 | 证据 |
|---|---|---|
| 1 类别 | A | 见上 |
| 2 任务 API | Base `https://api.manus.ai`，OpenAPI 3.1.0 / `info.version 2.0.0`，路径 `/v2/*`（v1 "has been deprecated and will be removed"）；认证头 `x-manus-api-key: <key>`（每账号最多 50 把，manus.im/app#settings/developers **公开自助创建**）或 `Authorization: Bearer` OAuth2（第三方应用）；速率限制按用户计、所有 key 共用 | manus-intro.raw；manus-auth.raw |
| 3 提交字段 | `POST /v2/task.create`：`message.content`（字符串或 ContentPart[]：text/file/…，每请求约 5,000 tokens 上限）、`message.connectors/enable_skills/force_skills/task_references`；顶层 `project_id`、`locale`、`interactive_mode`、`agent_profile`（standard/lite/max/flex）、`title`、`structured_output_schema`、`execution_environment{kind: sandbox 或 device, device_id, working_directory, worktree}`、`website`、`share_visibility`。附件三选一：`file_id`（`file.upload` ≤512MB/文件、10GB/账号、**文件寿命 48h**、禁可执行/脚本）、`file_url`（≤20MB）、`file_data`（≤20MB）。**无 repo/branch/commit/环境变量字段**（git 只能靠 connector 或 prompt，unknown） | manus-create.raw:95-335；manus-file-upload.raw |
| 4 产物 | `GET /v2/artifact.list`（Manus Library 产物：website/mobile_app/game/documents/slides/spreadsheets/images/videos/audio，可下载项返回 `url`）；`task.listMessages` 中附件事件带下载 `url`；`structured_output_result`（按 schema 校验的 JSON）；`website.publish`。**无 patch/diff/branch/PR** | manus-artifacts.raw；manus-messages.raw:365,935 |
| 5 状态观测 | 轮询 `GET /v2/task.detail`（`status` ∈ running/stopped/waiting/error/deleted，`has_running_background_jobs`，`credit_usage`）+ `GET /v2/task.listMessages`（`status_update` 事件，含 waiting_for_event_type）；**出站 webhook**：`task_created`/`task_stopped`（完成或需输入）/`task_deleted`，回调须 10s 内返回 200，签名用 `webhook.publicKey` 验证；无 SSE | manus-lifecycle.raw；manus-webhooks.raw；manus-openapi.raw |
| 6 取消 | `POST /v2/task.stop`："The task status will change to `stopped`. A stopped task can still be resumed with task.sendMessage"；`POST /v2/task.delete` 永久删除（运行中需先 stop）。注意 "`stopped` is not always final"——有后台任务时可能被再次唤醒 | manus-stop.raw；manus-lifecycle.raw:29 |
| 7 超时/并发/幂等 | 按用户每分钟限额（"no tier differentiation"）：`task.create` 10/min、`task.sendMessage` 10/min、`task.detail/list/listMessages` 100/min、`task.stop/delete/update` 40/min、`file.upload` 40/min；并发任务上限 unknown；任务超时 unknown；**无幂等键**（OpenAPI 0 处 idempotency）；重启后对账：`task.detail`、`task.list` | manus-rates.raw；manus-openapi.raw |
| 8 机器生命周期 | 默认每任务一个 Manus 云沙箱（一次性）；可指定 `execution_environment.device_id` 跑在用户的云电脑或 Manus Desktop 设备（`device.list` 仅列出，设备需 `online`，`task.create` 不会启动设备；desktop 设备支持 `working_directory`/`worktree`）。**v2 无 device 的 start/stop/terminate 端点**（云电脑生命周期 unknown） | manus-create.raw:262-335；manus-device-list.raw |
| 9 隔离/保留 | 安全页列 SOC 2 Type 2、ISO/IEC 27001:2022、ISO/IEC 27701:2019；"Encryption key access restricted"、"Penetration testing performed"；沙箱域 `manus.computer`。隐私政策与 ToS 页为客户端渲染未抓到正文：训练用途、保留期、托管商均 unknown；仅知上传文件 48h 过期 | manus-security.raw；manus-privacy.raw；manus-terms.raw |
| 10 价格/配额 | 按 credits 计费：`task.credit_usage`、`GET /v2/usage.availableCredits`（余额/订阅周期/刷新）、`usage.list`、`usage.teamLog/teamStatistic`（团队共享池）；**套餐价格与 credit 单价未抓到**（定价页 JS 渲染）→ unknown；无需企业合同即可自助开 key | manus-openapi.raw；manus-pricing.raw |
| 11 区域/账号 | 域名 `api.manus.ai` / 应用 `manus.im`（状态页监控 `api.manus.im`）；数据区域 unknown；出口管制/受支持国家 unknown；支持个人账号与团队子账号（共享 credit 池） | manus-intro.raw；manus-status.raw；manus-openapi.raw |
| 12 Stratix 判断 | **可直接接入**（通用任务场景）。理由：创建/轮询/webhook/stop/删除/产物下载/结构化输出全部公开自助、文档清晰、限额明确。**局限**：它是通用办公 Agent，产物为文件/网站而非 git diff/PR，无 repo/branch 入参，上传文件 48h 过期；若 Stratix 需要"改代码→出 diff→开 PR"闭环，则只能靠 prompt 内指挥 git（成功率 unknown），适配度低于 Devin/Factory | 综合 |

---

## 5. 未知项汇总

| 厂商 | 未知项 |
|---|---|
| Acenta | 任务级幂等键；`GET /account` 的 `agent_limit` 数值；文件取回方式（文档只有文本 output）；托管区域；Smart 按用量单价页面自相矛盾（$0.50 vs $0.75）；`/api/integrations/openagents/` 接口在本地资料中零命中、无法核实 |
| Devin | ACU 单价与 on-demand "API pricing" 具体数字；API 速率上限数值；幂等键（OpenAPI 无）；v1/v2 弃用截止日；Supported Regions、ToS、Trust Center 正文未抓到；Pro/Max/Teams 含 API 仅为图标推断；训练条款两处表述不一致需合同确认 |
| Factory | 云机/compute 的 credit 单价；并发上限；`GET session?computerId`/`interrupt`/`messages POST` 的 "selected organizations only" 是否对自助账号生效；任务失败/取消的终态表达；出口管制与隐私政策正文（JS 渲染未抓到）；Environment 实例 idle 后清理时限 |
| Manus | 套餐价格与 credit 单价（定价页 JS 渲染）；并发任务上限与任务超时；幂等键（OpenAPI 无）；云电脑生命周期（v2 仅 `device.list`，无 start/stop）；隐私政策/ToS 正文（训练用途、保留期、托管区域）；git/repo 接入方式 |

---

## 6. 可接入性排序（4 家）

1. **Devin** — 可直接接入。唯一同时具备 PR 产物 + 结构化输出 + 预算上限（`max_acu_limit`）+ 一次性模式（`resumable=false`）+ SOC 2 的代码专用 Agent；接入前需实测 ACU 单价与速率上限。
2. **Factory** — 可直接接入（需实测门控）。Environment 快照天然适合 Stratix 多任务并行；但 API 版本 0.1.0、状态机只有 idle/pending/running、interrupt 等端点门控不明，排在 Devin 之后。
3. **Manus** — 可直接接入，但仅适合非代码类任务（调研、文档、网站）。工程链路完整、webhook 最规范；若 Stratix 需要 diff/PR 闭环则不适配。
4. **Acenta** — 不建议现阶段接入 / 需 owner 裁定。技术上有自助任务 API，但产物链路缺口（无文件下载）、private preview、模型为托管别名、账号绑定 OpenAgents；若 owner 排除的是"OpenAgents 账号体系"则直接不接入。
