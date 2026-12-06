# 服务商评审 D 线：腾讯 CodeBuddy / 阿里通义灵码·百炼 / 华为 CodeArts

访问日期：2026-12-06（以下所有"官方 URL"均在该日访问或引用本地抓取件）。
证据文件路径均在 `/tmp/` 下；标注 `[新抓]` 的为本次新抓，其余为上游已抓取件。

状态：三节均已完成（2026-12-06）。

速览：

| 厂商 / 产品 | 类别 | 任务 API | 取消 | 产物 | 价格 | 接入结论 |
|---|---|---|---|---|---|---|
| 腾讯 WorkBuddy Managed Agents（新版） | B | 腾讯云 API `2026-07-09` / OpenAPI + ACP 数据面 | `session/cancel`（stop_reason 仍 end_turn） | 会话物料预签名下载；无 patch/PR | 公测赠 500 Credit + 20h；单价 unknown | 可接入，需自建补齐 |
| 腾讯 AgentOS API（旧版） | B（legacy） | `www.codebuddy.cn/v2/agentos` | `session/cancel` | artifact-releases | unknown | 不建议新接 |
| 阿里 百炼 Managed Agents | **A** | `…cn-beijing.maas.aliyuncs.com/api/v1/agentstudio` | `interrupt` 事件 | Files；git push/PR 自理 | 0.5 元/小时 + 模型/工具按量 | **可直接接入（首选）** |
| 阿里 Qoder Cloud Agents（CN / 国际） | **A**（Beta） | `api.qoder.com.cn` / `api.qoder.com` `/api/v1/cloud` | `POST /sessions/{id}/cancel`（202/200） | Files 预签名；`gh pr create` 官方示例 | Credits（单价 unknown） | 可直接接入（备选） |
| 阿里 通义灵码 / 百炼模型 API | C | 无任务 API | — | — | — | 不适合 |
| 华为 CodeArts（码道代码智能体） | C | 未见任务 API | unknown | unknown | unknown | 不适合 |

## 0. 评审口径

- 类别 A：全托管 Agent —— 公开/授权的任务 API，且"创建 → 状态 → 取消 → 产物"主链路完整。
- 类别 B：全托管，但生命周期有缺口（如无取消、无产物下载、仅 IDE 触发等）。
- 类别 C：仅 IDE 插件、模型 API、工作流平台或沙箱。
- 缺证据一律写 `unknown`，不凭印象补端点与价格。

## 1. 腾讯 CodeBuddy（含 Managed Agents / 云端 Agent / AgentOS / CNB）

**一句话**：新版 WorkBuddy Managed Agents（WMA）有公开文档的"建会话 → ACP 流式 → 取消 → 物料下载"主链路，但会话无销毁接口、无空闲回收、提交字段无 repo/branch、取消与正常结束不可区分，判 **B**。

证据（访问 2026-12-06）：
- 上游已抓：`/tmp/managed-agent-python.md`、`managed-agent-url.md`、`managed-agent-example.md`（SDK 文档仓库 https://cnb.cool/codebuddy/managed-agent-doc）；`/tmp/codebuddy-cloud-agent-python.md`（旧版 `codebuddy-cloud-agent-sdk` v0.3.4）；`/tmp/codebuddy-agentos-api.yaml`（旧版 AgentOS OpenAPI）；`/tmp/codebuddy-api.yaml`（腾讯云代码助手 API）；`/tmp/codebuddy-new-api.txt`（https://cloud.tencent.com/document/product/1831/140342）；`/tmp/codebuddy-pricing.txt`（https://www.codebuddy.cn/docs/ide/Account/pricing）；`/tmp/codebuddy-security.html`（https://www.codebuddy.cn/docs/ide/Support/security-privacy）；`/tmp/codebuddy-open-platform.md`（来源 URL unknown）。
- [新抓] `/tmp/vendor-d/tc-1831-*.txt`：134407 产品介绍、140272 开通指南、140043 自动化任务 Webhook 投递、139534 Agent Manifest 字段说明、140352 获取会话物料下载链接、140278 自动化任务、140277 渠道接入（均 https://cloud.tencent.com/document/product/1831/<id>）。

1. **类别：B**（新版 WMA）。旧版 AgentOS API 同为 B 且官方已标 legacy；腾讯云代码助手管理 API（`/api/v1`）为 **C**（仅成员/License/用量/模型/技能/连接器/可观测，无任务端点）。
2. **任务 API**：控制面二选一——(a) 腾讯云 API `workbuddyenterprise`，Version `2026-07-09`，接入点 `workbuddyenterprise.ap-beijing.tencentcloudapi.com`（`ap-guangzhou` 实测可达），TC3 签名，子账号 SecretId/SecretKey 且须绑定企业身份；(b) WorkBuddy OpenAPI `https://www.workbuddy.cn/v2/enterprises/{enterpriseId}/managedagent`，`pt_` 应用 Key 走 `Authorization: Bearer`，`ck_` 个人 Key 走 `X-Api-Key` 或 Bearer；`client_credentials` 换的 access_token 不能建会话；网关单 IP 默认 600 次/秒，超限 429。数据面为 ACP over HTTP（GET 建 SSE + POST JSON-RPC + DELETE 关连接），地址由 `EndpointSet` 下发（`https://<AgentId>.ma.workbuddy.cn/v1/agents/acp`），token 经 `POST /user-access-token` 换取（用户级，到期前 5 分钟刷新）。**公开自助开通**：腾讯云控制台"立即开通"→ 手机验证 → 关联已有企业（零支付）或新建企业（免费），无需合同，但须绑定 WorkBuddy 企业版席位。SDK：`@tencent-ai/managed-agent-sdk`、`managed-agent-sdk`(Py)；旧版 `@tencent-ai/cloud-agent-sdk`。旧版 AgentOS：`https://www.codebuddy.cn/v2/agentos`（OpenAPI 3.0.3，Bearer JWT/PAT），官方提示"升级新版后请切换，旧版短期内仍可调用但仅适用于旧数据"。
3. **提交字段**：新版 `POST /agents/{agentId}/sessions` 仅 `VersionId`（可选，缺省按路由分流）；任务内容在数据面 `session/prompt`：`input`（text / image / `resource_link`）、`artifact_ids`（先 `upload_attachment` 上传，云 API 链路默认上限 5 GiB）、`_meta["codebuddy.ai"].model`（本轮模型）、`X-MCP-Key`（连接器动态 Key）、`trace_id`。**无 repo/branch/commit 字段**：Manifest v2.0 顶层只有 `version`/`system_prompt`/`skills`/`experts`/`mcp_servers`/`metadata`（secrets、envs），未知顶层键静默丢弃。环境即 `secret(key,value)`、`env_var`、skills/experts/connectors。旧版 AgentOS 才有 `ManifestWorkspace{name, repository, ref(分支/tag/commit), depth, include_submodules, download_url, init_shell_command}` + `sandboxType(E2B/CVM/CS/AGS)` + `sandboxSpec{cpu,memory}` + `metadata`，请求头 `X-Enterprise-Id`、`X-Source-App`。`/tmp/codebuddy-open-platform.md` 示例 `POST /v2/backgroundagent/agentmgmt/agents` 带 `repoConfig{repo, branch, token, provider}`、`sandboxType:"cvm"`——未在 yaml/SDK 得到印证，**未证实**。
4. **产物**：会话物料——Agent 登记文件后下发 `_codebuddy.ai/artifact`；`GET /sessions/{sessionId}/artifacts` 列表、`POST /artifacts/{artifactId}/download-url` 签发限时预签名 GET（默认 3600s，范围 60–86400s，返回 `downloadUrl`/`fileName`/`fileSizeBytes`/`fileSha256`）、`POST /artifacts/delete`。回复文本只在 SSE `agent_message_chunk` 或事后 `GET /message-events` 里，`prompt()` 返回值仅 `stop_reason`/`usage`。**patch/diff/branch/PR：无原生对象**，只能作为普通文件物料；旧版 `/artifact-releases` 仅发布 web/COS 静态站点，非代码 PR。
5. **状态与观测**：轮询 `GET /agents/{agentId}/sessions/{sessionId}`（`Status`/`EndpointSet`…）、`GET /sessions?AgentId=`、`session.messages()`（USER/ASSISTANT/TOOL 事件，含 ToolCall 状态与按轮 TokenUsage）。SSE：ACP `session/update` 共 11 种通知（`agent_message_chunk`/`tool_call`/`plan`/`usage_update`…），支持 `last_event_id` 续传，SDK 自动重连。Webhook：仅自动化任务终态投递 `task_success`/`task_failed`/`task_timeout`，`X-Webhook-Signature`=HMAC-SHA256(原始 body)，10 秒超时，**不自动重试**，主动取消的任务不投递，内网 URL 被拒。日志：旧版 scheduler 有 `listTaskLogs`/`getTaskLogDetail`；企业对话 Trace 查询需超管开启，近 30 天、单次跨度 ≤7 天。
6. **取消/超时/并发/幂等/reconcile**：取消 `session.cancel()` → ACP `session/cancel`，幂等、约 2 秒，**但 `stop_reason` 仍为 `end_turn`**（非 `cancelled`），需调用方自记标记。`prompt` 服务端**无超时**，SDK 单请求 30s（上传 300s、旧版建 Runtime 120s），心跳 45s，官方 demo 自设 180s 上限。同会话多 `prompt` 自动排队；**并发上限 unknown**（仅有 600 次/秒/IP 限频与企业总额度 429 refusal）。`CreateAgentSession` **非幂等**（每次拉沙箱并计费），**无幂等键**，SDK 不自动重试，官方要求"先 list 再创建"。重启后：会话常驻，可 `GET /sessions` 按 `createdTime` 复用，SSE 以 `last_event_id` 续传。
7. **机器生命周期**：新版"1 Session : 1 独享沙箱"，`sessions.create()` 即拉起并常驻；`disconnect()` 不释放；**无销毁接口、无空闲回收**，只能 `DELETE /agents/{agentId}` 级联删除版本与会话；`migrate()` 在原沙箱热更新配置。产品页宣称"自动休眠、唤醒 P95 ≤300ms、闲置不计费"，与 SDK 文档"无空闲回收"并存，接入应以后者操作语义为准。旧版 Runtime 状态 `CREATING/RUNNING/PRE-STOPPED/STOPPED/FAILED`，有 `/runtimes/{id}/delete`（软删）、fork、checkpoint/restore。
8. **隔离与保留**：按 `enterpriseId` 硬隔离，跨企业调用中间件拒绝；不同 `X-Source-App` 的 Runtime 互不可见；`ck_`/`pt_` 仅在签发环境有效；Manifest 不接受明文凭据，MCP 鉴权由系统运行时完成；消息内容对凭证与内部路径脱敏；专享/私有化可用自有域名与 VPC，可观测域私有化暂不支持。**数据保留天数 unknown**（IDE 安全页仅写"敏感信息有限保留期"）。
9. **价格/配额**：公测无门槛，赠 500 Credit + 20h Session Hour；用尽后前者扣 WorkBuddy 企业 Credit、后者扣腾讯云账户余额（**Session Hour 单价 unknown**）。企业版：SaaS 旗舰版 198 元/人/月（1 席起，含 2000 积分/人/月团队共享），专享版 316 元/人/月（100 席起）；个人版免费/99/199/999 元/月；加量包 6 个月 2000 积分 100 元起。**无需企业合同**即可公测开通。
10. **区域/账号**：控制面仅 `ap-beijing`（国际站是否有 WMA：unknown）；产品文档为中国站，`copilot.tencent.com`（国内）与 `codebuddy.ai`（国际）分属两套 Profile；数据面域名 `.ma.workbuddy.cn`；需腾讯云账号 + 企业身份，子账号须绑定；专享/私有化租户必须用自有 endpoint。
11. **Stratix 判断：可直接接入（B 级，需自建补齐）**。理由：自助开通、公开 API、流式/取消/物料齐备；但 Stratix 须 (a) 自管"用完删 Agent"或接受沙箱堆积计费，(b) 自行以附件/连接器带入代码并自行生成 diff（无 repo/branch/PR 字段），(c) 自实现取消标记与超时看门狗。若要 git 仓库原生托管执行，只有已 legacy 的旧版 AgentOS 提供 `repository/ref`，不建议新接。

## 2. 阿里通义灵码 / 百炼（云端 / 托管 Agent 部分）

**一句话**：阿里侧真正可接的不是通义灵码（已并入 Qoder CN 系列，IDE/CLI/桌面端 → **C**），而是两条全托管任务 API——**百炼 Managed Agents API（agentstudio）** 与 **Qoder Cloud Agents**，两者"创建 → 状态 → 取消/中断 → 产物 → 归档/删除"主链路均完整，判 **A**；百炼侧价格公开、仅 `cn-beijing`；Qoder 侧 Beta、Credits 计价、CN 站与国际站独立。

证据（访问 2026-12-06）：
- 上游已抓：`/tmp/qoder-research/*.md`（33 篇，https://docs.qoder.cn/cloud-agents/*）；`/tmp/vendor-d/lingma-index.txt`（https://help.aliyun.com/zh/lingma/）、`lingma-product.txt`（https://lingma.aliyun.com/）、`bailian-index.txt`（https://help.aliyun.com/zh/model-studio/what-is-model-studio）。
- [新抓] `/tmp/vendor-d/bailian-agent-api-reference.txt`（https://help.aliyun.com/zh/model-studio/agent-api-reference/）、`bailian-ma-quickstart.txt`（/zh/model-studio/managed-agents-quickstart/）、`bailian-ma-billing.txt`（/managed-agents-billing/）、`bailian-ma-session-ops.txt`（/managed-agents-session-operations/）、`bailian-ma-session-event.txt`（发起会话，/managed-agents-session-event/）、`bailian-ma-git.txt`（/managed-agents-git-repository/）、`bailian-ma-webhook.txt`、`bailian-ma-deployment.txt`、`bailian-ma-file.txt`、`bailian-ma-event-stream.txt`、`bailian-ma-streaming.txt`、`bailian-ma-hosting.txt`、`bailian-managed-agents-auth.txt`（均 https://help.aliyun.com/zh/model-studio/managed-agents-*）；`qoder-cn-llms.txt`（https://docs.qoder.cn/llms.txt）、`qoder-intl-llms.txt`（https://docs.qoder.com/llms.txt）、`qoder-intl-billing.md` / `qoder-intl-api-overview.md` / `qoder-intl-data-and-access.md`（https://docs.qoder.com/cloud-agents/*）。`/zh/model-studio/managed-agents-overview/`、`/managed-agents-api/` 返回 404。

**2.1 百炼 Managed Agents API（agentstudio）**
1. **类别：A**。官方定义"智能体托管运行时，由平台托管会话、沙箱、工具执行与事件流"；2026-08-17 09:00 起正式商业化计费。
2. **任务 API**：`https://{workspace_id}.cn-beijing.maas.aliyuncs.com/api/v1/agentstudio`，版本 `v1`，OpenAPI 风格 REST + SSE；认证 `Authorization: Bearer <百炼 API Key>`（`sk-` 前缀，控制台 API Key 页自助创建；RAM 子账号需授权）。SDK：DashScope Python ≥1.26.2 / Java ≥2.22.24（`pip install dashscope`）；另有 CLI `bl managed-agent ...`。**公开自助开通**：开通百炼 + 创建 API Key 即可，无需合同。
3. **提交字段**：`POST /sessions`——`agent{id, type:"agent"}`（可带 `patch` 覆盖 system/工具/MCP/技能）、`environment_id`（必填，`config.type=cloud` 托管沙箱，可预装 apt/pip/npm 包，需预热）、`title`、`resources[]`（`file{file_id,mount_path}`、`git_repository{url, authorization_token, mount_path, checkout{type:branch|commit,name|sha}}`、记忆库）、`mcp_configs`（会话级 MCP Header）、`sandbox{enable_snapshot, snapshot_persistent_seconds 86400–2592000}`。Git 仓库仅 HTTPS、仅创建时绑定、单会话最多 10 个、必须同时开启沙箱持久化；任务内容经 `POST /sessions/{id}/events` 的 `input[{role:"user",type:"message",content[{type:"text"}]}]` 提交，HTTP 200 仅表示入队。
4. **产物**：`POST /files`（multipart）/ `GET /files/{id}`；文件单个 ≤50 MB、工作空间 ≤100 GB、保存 30 天；沙箱产物需"同步"后才跨运行保留（取回流程在 `/managed-agents-data-analysis`，本次未抓 → 细节 unknown）。**patch/diff/branch/PR 无原生对象**，由 Agent 在沙箱内 `git push`/建 PR，令牌需写权限。
5. **状态与观测**：轮询 `GET /sessions/{id}`（`status` + `stop_reason`：`null`/`end_turn`/`requires_action`/`retries_exhausted`）、`GET /sessions/{id}/events`（分页 `limit≤100`、`order=desc`）。SSE `GET /sessions/{id}/events/stream`（`Accept: text/event-stream`），**不回放历史**，断线后按官方做法先 `GET /sessions/{id}` 再倒序分页拉事件补齐。Webhook：工作空间级 `POST /webhook_endpoints`，32 个具名事件（Session/Agent/Deployment/Environment/Vault/Credential），验签用 `webhook-id`/`webhook-timestamp`/`webhook-signature` + Signing Secret，5 秒内回 2xx，至少一次、不保证顺序，408/425/429/5xx 重试 3 次（10s/30s/1min），连续 20 次失败自动禁用，投递记录保留 7 天。用量 `POST /usage/summary`、`/usage/trend`。
6. **取消/超时/并发/幂等/reconcile**：取消为发送 `{"role":"user","type":"interrupt"}`（中断本轮或结束待审批批次），之后回到 `idle` + `end_turn`（无独立 `cancelled` 状态）。超时：服务端轮次超时 unknown；SDK 示例自设 120s 读超时并把结果视为 UNKNOWN。并发上限、限流阈值 unknown（错误码表仅列 429"请求过于频繁"、409 状态冲突）。幂等键 unknown（已抓页面未出现 Idempotency-Key）；官方要求超时后先查状态与历史、不自动重发。重启后 reconcile：Session ID 持久、事件历史可分页回放，可行。
7. **机器生命周期**：Session 绑定托管沙箱；未开持久化时"沙箱在会话空闲后回收，再次运行重新初始化"；开持久化后空闲达回收条件即存快照并释放沙箱，保留期内从快照恢复（进程不保留）；`POST /sessions/{id}/archive`（→ `terminated` 终态，历史保留）、`DELETE /sessions/{id}`（硬删）。
8. **隔离与保留**：按工作空间（`ws_`）隔离，"一个 Key 可访问其归属工作空间下全部资源"，警告 API Key 具账号级权限；Git 令牌只经 `authorization_token` 传递且可 API 轮转；会话配置快照化，改 Agent 不影响已有会话；事件历史随归档保留、随删除清除；文件 30 天自动清理。数据驻留声明未抓 → unknown（地域仅 `cn-beijing`）。
9. **价格/配额**：会话运行时费 **0.5 元/小时**（仅 running 计费，精确到实际时长）；模型调用按百炼公开按量价（示例 qwen-plus Input 0.004 / Output 0.012 元/千 Token）；工具/MCP 另计（web_search 0.03 元/次，web_fetch 限时免费）；沙箱持久化 0.003 元/个/小时；赠送 10 小时运行时（30 天内）。**无需企业合同**。
10. **区域/账号**：Endpoint 地域"当前仅支持 `cn-beijing`"；需阿里云账号开通百炼 + 工作空间 ID；国际站是否有同款 → unknown。
11. **Stratix 判断：可直接接入（A，优先级最高）**——理由：自助开通、人民币公开单价、git 分支/提交检出、SSE + 事件历史 + 签名 Webhook、interrupt/archive/delete 齐全；需自建：断线补齐（无 Last-Event-ID）、超时看门狗、diff 产出与并发限流（未知）。

**2.2 Qoder Cloud Agents（CN 站 `api.qoder.com.cn` / 国际站 `api.qoder.com`）**
1. **类别：A**（API 标注 Beta）。
2. **任务 API**：Managed Mode `https://api.qoder.com.cn/api/v1/cloud`（国际站 `https://api.qoder.com/api/v1/cloud`），版本 `v1`；认证 `Authorization: Bearer <PAT|SA Key|SAT>`——PAT 在 Qoder 控制台"设置 → 个人访问令牌"自助创建；SA Key 由组织管理员在 Service Account 详情页创建，可直接调 Managed API，或经 `POST https://openapi.qoder.com.cn/api/v1/serviceToken/exchange` 换 SAT（≤43200s，scope `qca.access`）。SDK：Python/TypeScript/Go/Java。**公开自助开通**（个人空间 PAT 即可）；另有 Forward Mode（自托管 worker 走 Work API poll/ack/heartbeat）。
3. **提交字段**：`POST /sessions`——`agent{id,type,version}`、`environment_id`（必填，无预置默认环境）、`budget{type:"limit",max_credit_cost}`、`title`、`metadata`、`environment_variables`（≤64 条）、`resources[]`（`file`、`github_repository{url,authorization_token,mount_path,checkout{branch|commit}}`、`git_repository{url,password,checkout}`（GitLab/Gitee/Bitbucket 等）、`memory_store`）、`vault_ids`；任务内容经 `POST /sessions/{id}/events` 的 `user.message`（text/image/file 块），`busy_mode: reject|steer`。
4. **产物**：`GET /files/{file_id}/content` 返回限时预签名 URL（需 `downloadable=true`）；代码产出靠 Agent `git push` + `gh pr create`（镜像内置 git/gh，平台自动注入 `GH_TOKEN`），**不主动 push 则修改只留在容器临时盘**（连续 24 小时不活跃可能被回收）；无原生 patch/PR 对象。
5. **状态与观测**：轮询 `GET /sessions/{id}`（`status`: `idle`/`running`/`rescheduling`/`terminated` + `archived_at`）、`GET /sessions/{id}/events`（游标分页）。SSE `GET /sessions/{id}/events/stream`，支持 **`Last-Event-ID` 断线续传**（含在途 delta），心跳注释保活。Webhook：`session.status_run_started/idled/rescheduled/terminated`、`deployment.*`，`Webhook-Id` 去重，每事件每端点最多投递 3 次（5–10s、10–20s），2xx 即成功，端点数量有上限（409）。
6. **取消/超时/并发/幂等/reconcile**：`POST /sessions/{id}/cancel`——活跃轮 202、空闲 200 幂等 no-op，响应体固定 `"status":"canceling"`，之后回到 `idle` 可继续；`busy_mode=steer` 可运行中插话。超时：服务端轮次上限 unknown（沙箱 setup 10 分钟、startup 5 分钟为环境脚本上限）。并发/限流："其他 API 当前没有应用层限流"，仅 Metadata Search 10 个在途；网关突发抑制可能 429/503；**并发 Session 上限 unknown**。幂等：SDK 写方法支持 `Idempotency-Key`（同键异体返回错误），SDK 自动重试仅限 GET/HEAD/带幂等键请求。重启后：`Last-Event-ID` + 事件列表可完整恢复，关闭流不停止云端执行。
7. **机器生命周期**：Session 沙箱可暂停/恢复（保留磁盘不保留进程，`startup_script` 每次启动执行）；容器临时存储 24 小时不活跃回收；`POST /sessions/{id}/archive`（终态）、`DELETE /sessions/{id}`（`session_deleted`）；Self-hosted Environment 不起托管容器。
8. **隔离与保留**：CN 站与国际站"独立运行，不进行账号互通、数据同步或流量转发"；CN 站平台资源、沙箱数据、模型推理均在中国大陆境内，国际站在新加坡；不同 Session 沙箱网络隔离；MCP/Webhook 走公示固定出站 IP；Agent/Environment/Session/事件历史/Files/Vault 在账号存续期保留直至主动删除，不因闲置或归档自动删除；删除空闲 Session 后沙箱回收；凭据只写不回显；企业空间按业务空间隔离，SA 仅可访问显式绑定空间。
9. **价格/配额**：Credits 计量——模型按 Token 折算（简单问答 1–3、复杂任务 20–50 Credits 参考）、沙箱按 `running` 秒计费（2026-08-10 起正式收费，约占 5–10%），存储限时免费；个人空间 Credits 预付费（阿里云国内 Teams 资源包，需 Qoder 账号 + 1 个 Teams 席位）；企业空间 SA **按量后付费**（阿里云 Qoder 控制台为组织开启，单价以控制台为准 → **具体单价 unknown**），可按 SA 设 Credits 上限。**无需企业合同**，但生产用建议 Teams/Enterprise 组织。
10. **区域/账号**：CN 站 `qoder.cn` / `api.qoder.com.cn` / `openapi.qoder.com.cn`（中国大陆）；国际站 `qoder.com` / `api.qoder.com`（新加坡）；企业空间仅 Teams/Enterprise 组织的管理员、配置管理员可用，普通成员只能用个人空间。
11. **Stratix 判断：可直接接入（A）**——理由：取消语义清晰、`Last-Event-ID` 续传、幂等键、签名 Webhook、GitHub/通用 Git 挂载与 PR 流程官方示例齐全；扣分项：Beta、单价不公开、国际站与 CN 站账号隔离需二选一。

**2.3 通义灵码与百炼模型 API**：help.aliyun.com 已将通义灵码归入"Qoder CN 系列"（IDE/JetBrains/VS Code 插件、Qoder CN CLI、QoderWork CN 桌面端），提供企业标准版/专属版快速入门，未见任何云端任务 API → **C**；百炼模型 API（`https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`，Bearer `DASHSCOPE_API_KEY`）为 OpenAI/Anthropic 兼容推理接口 → **C**。

## 3. 华为 CodeArts

**一句话**：华为云"码道 CodeArts 代码智能体"官方只列 IDE/桌面/网页/CLI-TUI/插件六种形态，全部公开页面未见任何云端任务 API；文档站 `support.huaweicloud.com` 对本机全程返回 EdgeOne 人机验证页，无法取证 → 判 **C**（其余 unknown）。

证据（访问 2026-12-06）：
- [新抓] `/tmp/vendor-d/codearts-site.txt`（https://codearts.huaweicloud.com/，含页面内嵌 FAQ 数据）；`codearts-product-2.txt`（https://www.huaweicloud.com/product/codearts.html）；`agentarts.txt`（https://www.huaweicloud.com/product/agentarts.html）；`cloudide.txt`、`codeartside.txt`（同域产品页）。`www.huaweicloud.com` 首次返回 JS 挑战页，按页面脚本计算 cookie（`__tst_status`、`EO_Bot_Ssid`）后重取成功。
- [失败] `support.huaweicloud.com/*`（CodeArts/AgentArts 文档与下载页）均返回"Security Verification / Protected by Tencent Cloud EdgeOne"验证码页；OpenClaw `web_fetch` 对该域名被网关策略拦截（解析到 fake-IP）。上一轮 `/tmp/vendor-d/codearts-*.html` 亦为验证码/挑战页，无有效内容。

1. **类别：C**（IDE / 桌面 / 网页 / CLI / 插件形态 + IDE Online 云开发环境 + AgentArts 智能体平台，均未见公开任务 API）。
2. **任务 API**：**unknown / 未见**。码道官方 FAQ："支持哪些产品形态？——AI IDE、桌面端、网页端、CLI/TUI、JetBrains IDE 插件、VSCode 插件"，无 API/OpenAPI/SDK 字样；"Agent Space 智能体协作空间"为 Web 端多会话管理界面。是否公开自助开通：产品可免费体验，但无任务 API 可言。CodeArts 其余子服务（Pipeline/Repo/Build 等）为 DevOps 工作流平台，不在本评审"任务 API"口径内。
3. **提交字段**：unknown（无任务 API）。
4. **产物**：unknown。
5. **状态与观测**：unknown。
6. **取消/超时/并发/幂等/reconcile**：unknown。
7. **机器生命周期**：unknown（产品页宣称"网络沙箱双重隔离与行为检测"，但无生命周期 API 证据）。
8. **隔离与保留**：官方 FAQ：代码上下文"仅用于当次交互，不会被存储在服务器"；"不会对当前项目目录以外的文件进行读写"；点文件（`.env`、`.gitignore`）受保护；输出代码版权归用户；"零信任架构严控访问权限，数据本地存储与加密传输"。以上均为本地 IDE 场景表述，云端 Agent 的保留策略 unknown。
9. **价格/配额**：码道代码智能体为"个人版/企业版"积分套餐，积分按月发放、按月清零，**单价 unknown**（定价页为 JS 渲染，未取到）；CodeArts 平台套餐：基础版 60 元/月/人、专业版 200 元/月/人、企业版 600 元/月/人，扩展包（并发 21 元/月起、执行时长 4.8 元/100 分钟/月等）。企业账号购买限主账号操作。
10. **区域/账号**：中国站与国际站分属两套账号（站点提示"检测到您已登录华为云国际站账号"）；AgentArts 控制台出现在 `region=cn-southwest-2`；是否需企业实名：unknown。
11. **Stratix 判断：不适合（无任务 API）**。若华为后续开放云端任务 API（或 AgentArts 暴露运行时 API），需重新评估；当前只能人工 UI。
- 尝试过的官方 URL（均 2026-12-06）：`https://support.huaweicloud.com/devcloud/index.html`、`/usermanual-codeartsdoer/index.html`、`/productdesc-agentarts/agentarts_03_0002.html`、`/download_codeartsagent/index.html`（验证码页）；`https://www.huaweicloud.com/product/codearts.html`、`/product/agentarts.html`、`/product/cloudide.html`、`/product/codeartside.html`（成功）；`/product/codeartsdoer.html`、`/product/codeartsagent.html`、`/product/codearts/pangu.html`、`/product/codearts/doctor.html`、`/intl/zh-cn/product/codearts.html`（404）。

## 4. 未知项汇总

**腾讯**：① 新版 WMA 并发/在途 Session 上限与限流阈值；② Session Hour 单价与沙箱计费明细；③ 数据保留天数（IDE 页仅"有限保留期"）；④ 国际站（`codebuddy.ai`）是否提供 WMA；⑤ 自动化任务在新版 OpenAPI 目录中无创建接口（仅控制台 + Webhook 投递），API 创建能力 unknown；⑥ 新版是否有任何方式以 git 仓库作为工作区（Manifest v2.0 无 workspaces）；⑦ 取消后 `stop_reason=end_turn` 是否会修正；⑧ 企业开放平台文档 `repoConfig{repo,branch}` 的 BackgroundAgent API 是否仍存在。

**阿里**：① 百炼 Managed Agents 的并发/限流阈值、幂等键、服务端轮次超时；② 百炼数据驻留/合规声明页（未抓）；③ 百炼产物"同步/取回"细节（`managed-agents-data-analysis` 未抓）；④ 百炼国际站是否有同款；⑤ Qoder Credits 单价（文档只给参考消耗）；⑥ Qoder 服务端轮次超时与并发 Session 上限；⑦ Qoder 与百炼 Managed Agents 两条产品线的关系（API 形态高度相似，官方未说明）；⑧ 通义灵码"企业专属版"是否含任何服务端任务接口（未见）。

**华为**：① 是否存在任何云端任务 API（文档站不可达，无法证伪）；② 码道个人版/企业版价格；③ AgentArts 是否对外暴露运行时 API；④ 数据保留、隔离、区域细节。

## 5. 可接入性排序

1. **阿里 · 百炼 Managed Agents API（agentstudio）——可直接接入，首选**。A 类；人民币公开单价（0.5 元/小时运行时 + 10 小时赠送）；API Key 自助开通；git 分支/提交检出、SSE、事件历史、签名 Webhook、interrupt、archive/delete 齐全。短板：仅 `cn-beijing`、SSE 不可续传、并发与幂等未文档化。
2. **阿里 · Qoder Cloud Agents——可直接接入，备选**。A 类（Beta）；取消 202/200 语义清晰、`Last-Event-ID` 续传、`Idempotency-Key`、GitHub/通用 Git 挂载 + PR 官方示例；企业空间 SA 后付费自助开通。短板：Credits 单价不公开、Beta、CN/国际站账号隔离。
3. **腾讯 · WorkBuddy Managed Agents——可接入但需自建补齐**。B 类；自助公测开通、ACP 流式、物料下载可用；但会话无销毁/无空闲回收（需删 Agent 兜底）、无 repo/branch 字段、取消不可辨识、无超时、`CreateAgentSession` 非幂等。适合对话型/办公型 Agent，不适合作为"按任务一次性沙箱"的 Stratix 执行后端。
4. **华为 CodeArts——不适合**。C 类；无任务 API，文档站不可达。

排序依据：主链路完整性（A > B > C）＞ 自助开通与公开价格 ＞ 代码仓挂载/产物链路 ＞ 幂等/续传等工程友好度。
