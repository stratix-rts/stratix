# F线：国内云端 Agent 会话 API 服务商评审（智谱 / Kimi / MiniMax / Qoder）

> 访问日期：2026-12-06（全部来自本地已抓取的官方原始资料，未联网、未注册、未调用任何 API）
> 证据目录：`/tmp/agent-research-20261206/`（智谱 `zhipu-*`、Kimi `kimi-ha-*`、MiniMax `minimax-*`）、`/tmp/qoder-research/`（Qoder Cloud Agents CN）
> 分类标准：**A** 全托管 Agent（创建-状态-取消-产物主链路完整）/ **B** 全托管但生命周期有缺口 / **C** 仅模型 API、IDE 或平台

## 0. 总览

| 服务商 | 类别 | 一句话结论 |
|---|---|---|
| 智谱 GLM Managed Agents | **A** | 公开自助、HTTP+SSE、生命周期完整；无幂等键、无 env 变量、沙箱现行价格已过免费期 unknown。 |
| Kimi Hosted Agents | **A** | 契约最完备（幂等键、续传游标、Webhook、continue、产物版本）；`-beta` 版本、ZDR 明确不覆盖 HA。 |
| MiniMax Agent / Coding Plan | **C** | 只有模型 API + 桌面 Agent 应用 + 订阅额度，无云端任务 API，不适合。 |
| Qoder Cloud Agents CN | **A** | 原生 env 变量、会话预算、幂等键、Webhook、GitLab/Gitee；Beta、Credits 单价 unknown、生产需企业 SA。 |

## 1. 智谱 GLM Managed Agents（含 AutoGLM）

官方文档：`https://docs.bigmodel.cn/cn/managed-agents/overview.md`（证据：`zhipu-ma-*.md`、`zhipu-ma-openapi.json`、`zhipu-terms.md`、`zhipu-pricing.md`）

| 项 | 结论 |
|---|---|
| 1 类别 | **A**。创建 → 发事件 → SSE/历史 → interrupt → 归档/删除 → 产物下载，主链路完整（`zhipu-ma-api-ref.md` 端点总表）。**AutoGLM 本身未见任何 API**，抓到的 `zhipu-autoglm.html` 仅是「超级报告助手」前端壳（C），AutoGLM 与 MA 的关系 unknown。 |
| 2 任务 API | Base `https://agent-api.bigmodel.cn/api/agent/managed`，路径 `/v1/*`；头 `zai-version: 2026-05-26` + `zai-beta: managed-agents-2026-09-22`；`Authorization: Bearer <开放平台 API Key>`。文档明言「API 与控制台均已全量开放」，前置仅「开放平台账号 + API Key」，个人可自助（`zhipu-ma-overview.md` L11、`zhipu-ma-quickstart.md` L20-23）。纯 HTTP+SSE，不依赖 CLI/SDK。 |
| 3 提交字段 | `POST /v1/sessions`：`agent`(必填，可钉版本/会话级覆盖 system/model/tools/mcp/skills)、`environment_id`(必填)、`title`、`metadata`(≤16 键)、`initial_events`(≤50 条 user.message，非空即自动执行)、`resources`(file ≤500、memory_store ≤8、`github_repository`)、`vault_ids`(≤20)。仓库：`{url, authorization_token(必填 PAT), mount_path, checkout:{branch\|commit+sha}}`（`zhipu-ma-github.md`）。**环境变量：无会话级 env 字段**；OpenAPI 中 `environment_variable` 仅是 Vault 凭据类型，且「沙箱无法读取原文」（`zhipu-ma-overview.md` L114）。 |
| 4 产物 | 无原生 patch/diff/PR 对象。产物靠 Agent 写 `/mnt/session/outputs` → `GET /v1/files?scope_id=$SESSION_ID` 列出 → `GET /v1/files/:id/content` 下载；`/workspace` 中间文件**不可下载**（`zhipu-ma-files.md` L107-131）。要拿 diff 须让 Agent 自己 `git diff` 写到 outputs。 |
| 5 状态与观测 | `GET /v1/sessions/:id`（status: idle/running/rescheduling/terminated）；SSE `GET /v1/sessions/:id/events/stream`（**live-only，不回放**，15s ping）；历史 `GET /v1/sessions/:id/events`（分页、按 types/processed_at 过滤）；可选 `event_deltas[]=agent.message`。结束判据 `session.status_idle.stop_reason.type ∈ end_turn/requires_action/retries_exhausted/refusal`。Webhook：文档引用 `webhooks.md`（会话空闲/定时触发/凭据异常，不传逐步输出），**该页未抓取，细节 unknown**。 |
| 6 取消语义 | `POST .../events` 发 `{type:"user.interrupt"}`，接口立即返回（仅代表接纳），平台停模型响应 + 命令 ~3s 宽限后强杀，以 `session.status_idle(end_turn)` 收口；可带 `session_thread_id` 只停子线程。之后**同一 session 可继续发 user.message**（`zhipu-ma-events.md` L190-196）。终态：`POST /v1/sessions/:id/archive`（非 running 才行）→ 只读；`DELETE` 永久删除。「取消不保证撤销已产生的外部副作用」。 |
| 7 超时/并发/幂等/对账 | 限流（按组织）：读突发 100/恢复 50 每秒；写突发 20/恢复 10；events/deployment run/建会话 写 100/50。429 看 `ratelimit-*`/`retry-after`（`zhipu-ma-api-ref.md` L45-53）。**会话最长时长、并发会话上限、幂等键：均 unknown**（OpenAPI 无 idempotency 字段；文档只说「创建/提交结果未知时先核对历史，不要直接重复提交」）。会话级 `budget` 恒 `null`。对账：事件服务端持久化，重启后 `GET /v1/sessions?statuses[]=running` + 历史事件可重建；SSE 断线按 `processed_at` gte 补拉、按 id 去重。 |
| 8 机器生命周期 | 按会话供给云沙箱，「会话结束即释放」；`idle` 时「尚未供给沙箱」，首个事件触发供给；`rescheduling` = 平台恢复/迁移沙箱。跨轮保留：outputs 始终保留；`/workspace` 需 `x-checkpoint: true`（TTL 1–30 天，默认 30，只保留磁盘不保留进程）。无 start/stop/terminate 独立端点；Environment 仅是蓝图，无 ready 字段。Agent 以 **root** 运行（`zhipu-ma-sandbox.md` L75）。 |
| 9 隔离与数据 | 出站仅 80/443，受 Environment `networking(unrestricted/limited+allowed_hosts)` 控制；镜像不含凭据。可选 `x-events-encrypted: true` 客户密钥落库加密（非 E2E，平台执行时临时解密）。**仓库缓存按 customer 隔离，同 customer 多会话可复用含私有代码的缓存**（`zhipu-ma-github.md` L67）。训练用途：「未经您的单独同意，原则上不会将您的数据用于模型训练或优化」，例外为合规安全审核与排障反馈（`zhipu-terms.md` L364）。**无 ZDR 承诺**。数据保留期 unknown。文件配额 500GB/组织。 |
| 10 价格/配额 | 按开放平台 API **按量计费，不支持 Coding Plan 额度**。模型价：GLM-5.3 输入 8 / 输出 28 元/百万 tokens，缓存命中 2；GLM-5.3-Flash 0.8/2.8/0.23；GLM-5.3-FlashX 2/7/0.57（`zhipu-pricing.md` L37-39）。沙箱与运行环境「限时免费至 2026-10-31」，Web Search/Fetch 同——**该日期已过，现行沙箱价格 unknown**。 |
| 11 区域/账号 | 域名 `bigmodel.cn`（国内站）。API 不强制实名（`zhipu-auth.md`）。个人/企业账号均可，企业可对公打款；组织管理员可看全部会话数据。国际站（z.ai）是否提供 MA：unknown。 |
| 12 Stratix 判断 | **可直接接入**。理由：公开自助、HTTP+SSE 无 SDK 依赖、生命周期完整、可挂 GitHub 工作树、事件服务端持久化便于重启对账。需自建：让 Agent 把 `git diff` 产物写到 outputs 并自解为 patch；取消后需自行确认 `status_idle`；无幂等键需用 `metadata` 存任务 ID 做去重；沙箱现行价格需先确认。 |

## 2. Kimi Hosted Agents

官方文档：`https://platform.kimi.com/docs/hosted-agents/overview.md`（证据：`kimi-ha-*.md`、`kimi-ha-openapi.yaml`、`kimi-pricing-*.md/html`、`kimi-zdr.md`、`kimi-account.md`）

| 项 | 结论 |
|---|---|
| 1 类别 | **A**。创建 → 发事件 → 可续传 SSE/历史 → interrupt → continue → 归档 → 删除 → 文件/产物下载 + Webhook + 幂等键，生命周期是四家中最完整的。 |
| 2 任务 API | Base `https://api.moonshot.cn`，路径已含 `/v1`；头 `kimi-api-version: 2026-09-01-beta`（缺省即 400）；`Authorization: Bearer sk-...`（`kimi-ha-openapi.yaml` L9-45）。前置：注册开放平台账号 + 组织管理里建 API Key（`kimi-ha-quickstart.md` L17-23）。kha CLI 只是可选封装，云端任务 API 独立公开。**注意** GitHub 文档写「具有托管智能体访问权限的 Kimi API Key」（`kimi-ha-github.md` L17），该权限是否默认开通 unknown。版本号带 `-beta`，「行为可能在同一版本内调整」。 |
| 3 提交字段 | `POST /v1/sessions`：`agent_id`、`environment_id`（必填，需有 `ready` 版本）、`agent_version`、`title`(≤256)、`metadata`(≤16)、`agent_overrides`(mcp_servers/skills/plugins/tools/model/system/roster)、`resources`(file / vault ≤16 / memory_store ≤8 / github_repository「当前实现默认 ≤4」)。仓库：`{url, checkout(branch 或 commit), mount_path, authorization_token(私有仓才需)}`，克隆到 `/workspace/<repo>/`；创建后不可增删改。**环境变量：无会话级 env 字段**，但 Vault 支持「环境变量凭据」——「以环境变量形式暴露给沙箱、并在出站时替换的秘密值」（`kimi-ha-openapi.yaml` L8765），须在建会话时绑定 vault。 |
| 4 产物 | 无原生 patch/PR（「仓库资源不会自动配置 GitHub MCP 或创建 Pull Request」，`kimi-ha-github.md` L285）。两条取回路径：(a) `GET /v1/sessions/{id}/filesystem?prefix=output` 列目录 → `GET .../filesystem/raw?path=` 下载；(b) Agent 用 `save_artifact` 交付为不可变版本产物 → `GET /v1/artifacts?session_id=` / `GET /v1/artifacts/{id}/content` / `/versions`。会话文件「不保证完全持久化」，官方建议用 artifact。 |
| 5 状态与观测 | `GET /v1/sessions/{id}`（idle/running/stopping/terminated）；SSE `GET .../events/stream?cursor=now`，**支持断点续传**（`cursor=<最后 SSE id>` 或 `Last-Event-ID`），30s `: hb`，`include_deltas=true` 可拿增量；历史 `GET .../events?page_size&page_token`（返回 `stream_cursor` 用于接实时流）。`session.status` + `data.stop_reason.type ∈ end_turn/requires_action`。**Webhook**：`POST /v1/webhooks`（≤32/项目，签名密钥 `whsec_`，事件如 `session.status_idled/status_run_started/status_terminated/error/usage`），与 SSE 独立。 |
| 6 取消语义 | `POST /v1/sessions/{id}/events` 发 `{type:"user.interrupt"}`（必须单独一条）→ 202 → `stopping` → 回 `idle`，「仍可发送新的输入」；`terminated` 再发返回 400 `failed_precondition_error`。另有 `POST /v1/sessions/{id}/continue` 恢复「空闲且已中断」的会话（不添消息，保留排队输入）。终态：`POST /archive` → `terminated`（只读、不可逆、仍可读事件/下载文件；running 400、stopping 409）→ `DELETE` 永久删除（仅 terminated 可删）。 |
| 7 超时/并发/幂等/对账 | **幂等键**：`Idempotency-Key` ≤255 字节，覆盖建会话/发事件/加资源/传文件等，响应 24h 原样重放，同键异体 409（`kimi-ha-openapi.yaml` L87-93）。限流：429 `rate_limit_reached_error` 带 `Retry-After`；配额耗尽 `exceeded_current_quota_error`。模型 429/5xx/超时平台自动重试 ≤20 次。平台级 Tier 表（`kimi-pricing-limits.html`）：Tier0 ¥0 并发 1/RPM 3/TPM 50 万/TPD 150 万；Tier1 ¥50 → 15/100/200 万/无限；Tier3 ¥500 → 50/200/300 万；Tier5 ¥2 万 → 100/300/500 万——**该表是否直接约束 HA 会话数 unknown**。单轮最长时长、会话并发上限 unknown。对账：事件服务端持久化，`GET /v1/sessions?statuses=running` + 历史事件可重建；工作区靠 checkpoint 恢复（含未提交修改和未 push 的本地 commit）。 |
| 8 机器生命周期 | 每会话一个独立云沙箱（Debian 13 / 2 核 / 4 GB / 20 GB），按运行时长计费，idle 即停止累计；无显式 provision/start/stop 端点，首条事件触发。环境是带版本的镜像蓝图，`build_status ∈ building/ready/failed`，可 `setup_script`(≤65536 字符) + `packages`(apt/pip/npm/go/cargo 各 ≤128 条)。自托管环境（worker 租约 `lease_ttl_ms`）仅企业认证用户可用。 |
| 9 隔离与数据 | 出站 `unrestricted`(默认)/`limited`+`allowed_hosts`(≤128，可 wildcard)+`proxy`；不同会话不共享工作目录。凭据库「秘密值只写不读」。**ZDR 明确不覆盖 Hosted Agents**：「使用 Kimi Hosted Agents 托管智能体处理的数据，无法保证零数据留存」（`kimi-zdr.md` L43）；但「默认不使用企业客户数据训练模型」。数据保留期 unknown。文件配额 10 GiB/组织。 |
| 10 价格/配额 | `总费用 = 沙箱时长 × ¥0.072/小时（最小按秒）+ 模型 token + 插件按次`（`kimi-pricing-ha.md` L9）。模型：kimi-k3.1-pro 输入 ¥13 / 输出 ¥68 / 缓存命中 ¥1.30 每 MTok；kimi-k3 ¥20/¥100（`kimi-pricing-chat.html`）。插件 ¥0.001–¥14/次。开放平台按量计费、无订阅制，与 Kimi 会员/Kimi Code 不通用。可设「项目日消费预算」硬上限（约 10 分钟延迟）。 |
| 11 区域/账号 | 域名 `moonshot.cn`/`platform.kimi.com`（国内站，开票主体北京月之暗面）。个人认证可充值（微信/支付宝），企业认证走对公打款；**不支持账号注销**。Inference Hook「仅企业认证用户定向开放」，自托管环境仅企业。国际站（moonshot.ai）是否有 HA unknown。 |
| 12 Stratix 判断 | **可直接接入**（四家中接入契约最完备）。理由：幂等键 + 可续传游标 + Webhook 签名通知 + continue 恢复 + 产物版本化 + 自动重试，几乎覆盖 Stratix 重启对账所需。需自建：diff/PR 要靠 Agent 配 GitHub MCP + vault；env 变量须走 Vault；`-beta` 版本需锁头并容忍行为变化；确认 HA 访问权限是否随注册默认开通。 |

## 3. MiniMax Agent / Coding Plan

（实际产品名：M Plan 订阅 + MiniMax Code 桌面/网页 Agent）
官方文档：`https://platform.minimaxi.com/docs/api-reference/overview.md`、`https://platform.minimaxi.com/docs/m-plan/intro.md`（证据：`minimax-api-overview.md`、`minimax-mplan-*.md`、`minimax-llms.txt`、`minimax-code-docs.html`、`minimax-agent.html`、`minimax-pricing.md`、`minimax-account.md`、`minimax-privacy.md`）

| 项 | 结论 |
|---|---|
| 1 类别 | **C**。开放平台只有模型推理 API（文本/视频/图片/语音/音乐）+ 文件管理 + 服务端搜索工具；`minimax-llms.txt` 全目录中**没有任何 Agent 会话 / 云端沙箱 / 任务编排 API 页面**。唯一叫「Agent 任务」的接口是「视频 Agent」= 模板化视频生成（`POST /v1/video_template_generation`、`GET /v1/query/video_template_generation`），与编码 Agent 无关。MiniMax Code 是「面向桌面端的 AI Agent 应用」，M Plan 是「专为个人打造的 AI 订阅」。 |
| 2 任务 API | 模型 API：Bearer API Key，HTTP / Anthropic SDK（推荐）/ OpenAI SDK 三种接入（`minimax-api-overview.md` L18-31）。两类 Key：按量付费 API Key、M Plan「订阅 Key」（与按量 Key 相互独立）。MiniMax Code 网页端 `agent.minimax.cn` 写明可「发起云端任务」，但**未见任何公开 API/Token/SDK**（`minimax-agent.html` 仅前端壳）。MiniMax Code 文档导航只有本地能力：CLI Headless 与 CI / TypeScript·Python SDK / ACP 集成 / 扩展 API(Hook) / 定时任务 / 远程控制 / IM 连接（`minimax-code-docs.html` 侧栏）。 |
| 3–9 生命周期 | **全部 unknown / 不适用**：无会话 API，故无提交字段、产物、状态流、取消、幂等、沙箱、隔离可言。「远程控制」页（`/code/automation/remote-control`）与「Headless 与 CI」页（`/cli/automation`）正文未抓取，是否提供可编程云端会话接口 unknown。 |
| 9 隔离与数据（模型 API 层面） | 隐私政策：个人信息「存储于中华人民共和国境内」，「仅在为提供服务之目的所必需的期间内保留」，注销/删除后删除、销毁或匿名化（`minimax-privacy.md`）。**是否用于模型训练：隐私政策中未找到明确表述，unknown**；无 ZDR 承诺。 |
| 10 价格/配额 | 按量：MiniMax-M4 输入 ¥5 / 输出 ¥20 / 缓存读取 ¥0.30 元/百万 tokens；M3.1-Flash ¥1 / ¥4 / ¥0.10（`minimax-pricing.md` L67-68）。M Plan 四档 Go / Explore / Build / Scale，用量相对 Go 为 1× / 3× / 12× / 33×，5 小时窗口 + 周窗口，Scale 仅周窗口；**各档价格数字在抓取的 HTML 中未渲染，unknown**。订阅 Key 与按量 Key「不能混用」；官方建议「用于生产环境时，可使用普通按量计费 API Key」。 |
| 11 区域/账号 | 国内站 `platform.minimax.cn` / `platform.minimaxi.com`；个人/企业认证均可，对公汇款仅企业，个人账号不能开企业发票。国际站（minimax.io）unknown。 |
| 12 Stratix 判断 | **不适合**（作为云端任务 API 候选）。理由：无公开的创建-状态-取消-产物链路；M Plan 是给本地 IDE/CLI 用的订阅额度，不是任务 API。可作为 Stratix 的**模型 provider**（Anthropic 兼容接口）使用，但这属于模型层而非全托管 Agent 层。若要接 MiniMax Code 云端任务，需走企业合作/等其开放 API。 |

## 4. Qoder Cloud Agents CN

官方文档：`https://docs.qoder.cn/cloud-agents/overview.md`（证据：`/tmp/qoder-research/` 全套 40 份）

| 项 | 结论 |
|---|---|
| 1 类别 | **A**。创建 → 发事件 → SSE(Last-Event-ID 续传)/历史 → cancel(幂等) → archive → delete → DeliverArtifacts 产物 + Webhook + 幂等键 + 会话预算，主链路完整。API 整体处于 **Beta**。 |
| 2 任务 API | Base `https://api.qoder.com.cn/api/v1/cloud`（Managed）/ `.../api/v1/forward`（Forward）；国际站 `api.qoder.com`，两站「独立运行，不进行账号互通」。无版本头；`Authorization: Bearer <PAT \| SA Key \| SAT>`。个人：控制台「设置 → 个人访问令牌」自助建 PAT（`pt-` 前缀，`api-authentication.md` L36-46）；企业：SA Key 或置换短期 SAT。前置仅「Qoder 账号 + curl/jq」（`quickstart.md` L17-22）。四种官方 SDK（Python/TS/Go/Java）。 |
| 3 提交字段 | `POST /sessions`：`agent`(id 或 {id,type,version})、`environment_id`（必填）、`budget`(`{"type":"limit","max_credit_cost":"100.00"}`)、`title`、`metadata`、**`environment_variables`**（会话级，`{"NAME":"value"}`，≤64 条、单值 ≤8 KiB、总 ≤64 KiB，禁 `CAW_`/`QODER_` 前缀）、`resources`(file / `github_repository` / **`git_repository`**（GitLab、Gitee、Bitbucket，用户名写 URL + `password`）/ memory_store)、`vault_ids`（`sessions-create.md` L29-52）。checkout 支持 `branch`/`commit`。**四家中唯一原生支持会话级 env 变量和非 GitHub Git 源的**。 |
| 4 产物 | 产物：Agent `Write` 到 `/data/` → 调 `DeliverArtifacts` → `agent.artifact_delivered` 事件（含 `file_id`）→ `GET /files?scope_id=sess_...` → `GET /files/{id}/content` 返回带 `expires_at` 的预签名 URL（`files.md` L162-185）。PR：官方明示 Agent 可 `git push` + `gh` CLI 建 PR，需 fine-grained PAT（`api__sessions__resources__github-repositories.md` L9-31）。无原生 patch/diff 对象。 |
| 5 状态与观测 | `GET /sessions/{id}`（idle/running/rescheduling/terminated；归档用 `archived_at` 标识）；SSE `GET .../events/stream`（`Last-Event-ID` 从 buffered 事件之后续传，`event_deltas[]` 可选）；历史 `GET .../events`；`stop_reason.type` 8 种：end_turn/requires_action/max_tokens/max_turns/cancelled/error/retries_exhausted/budget_reached。**Webhook**：`POST /webhook_endpoints {url, events:["session.status_idled"]}`，返回 `signing_secret`，重试沿用 `Webhook-ID` 供去重。运行中默认 `busy_mode: reject`（409），`steer`(Beta) 可插话。 |
| 6 取消语义 | `POST /sessions/{id}/cancel`：有活跃 turn → 202，已 idle → 200 幂等 no-op；响应体固定 `"status":"canceling"`（非持久化状态）；turn 中止后回 `idle`，「Session 保持可用，直接发送下一条 user.message 即可继续」（`sessions.md` L329）。终态：`POST .../archive`（只读、拒绝新事件）→ `DELETE /sessions/{id}` → `{"type":"session_deleted"}`。仅 archived/terminated 为终态。 |
| 7 超时/并发/幂等/对账 | **幂等键**：`Idempotency-Key` 头（SDK 文档明确，`sdk__go.md` L362、`sdk__java.md` L422），同键异体 409 `conflict_error`（`api-errors.md` L182）。限流：除 Metadata Search 外「当前没有应用层限流」，网关 429/503，建议退避 1s→2s→4s ≤3 次。同一 Agent 并发 Session「没有硬性限制」。单轮/会话最长时长 unknown。`budget.max_credit_cost` 可设会话级硬上限。对账：事件持久化 + `Last-Event-ID` 续传 + `GET /sessions?statuses=`。请求体 ≤4 MB。 |
| 8 机器生命周期 | 按会话供给容器（Ubuntu 22.04，Python 3.12/Node 20/Go 1.22/Java 21/Rust），工作目录 `/data`。**可暂停/恢复**：恢复保留磁盘不保留进程，`startup_script`（5 min）每次恢复重跑，`setup_script`（10 min）仅首次。**容器临时存储连续 24 小时未活跃可能被回收**，回收后唤醒会重建并重新 clone，未提交产物丢失（`container-reference.md` L120-128）。无 start/stop/terminate 独立端点。 |
| 9 隔离与数据 | 全部数据（含沙箱内文件、env 变量、推理）驻留**中国大陆境内**；Session 间网络隔离；凭据只写不回显。留存：资源「在账号存续期内持续保留，直至主动删除」，「不会仅因闲置或归档自动删除会话历史」；删除后按标准周期清理，备份副本随周期覆写。**是否用于模型训练：文档未述，unknown**；无 ZDR。 |
| 10 价格/配额 | 以 **Credits** 计量：模型按 token 折算，沙箱按 `running` 秒计费（2026-08-10 起正式收费），存储限时免费。典型消耗：简单问答 1–3、文档 10–15、复杂任务 20–50 Credits（估算）。**1 Credit 的人民币单价 unknown**（文档指向阿里云控制台）。个人模式：预付费，需经阿里云买 Qoder Teams 资源包再分配给 PAT 用户（需 Teams 席位）；官方明示「个人模式不建议使用个人 PAT 进行正式生产调度，建议仅用于测试或 POC」。企业：SA 按量后付费（阿里云控制台开通），可设 SA Credits 上限。 |
| 11 区域/账号 | 国内站 `api.qoder.com.cn`，与阿里云深度绑定。个人空间（所有用户，PAT）vs 企业空间（仅 Teams/Enterprise 的管理员/配置管理员，需绑定 SA）；普通成员只能用个人空间。国际站独立。 |
| 12 Stratix 判断 | **可直接接入（POC 用个人 PAT）；正式生产建议走企业 SA**。理由：env 变量、会话预算、幂等键、Webhook 验签、Last-Event-ID 续传、`budget_reached` 终态、GitLab/Gitee 原生支持，契约对自动化调度最友好。需自建：diff 取回靠 DeliverArtifacts 或 git push；24h 不活跃沙箱回收需及时取产物；Beta 需锁版本；Credits 单价与 Teams 席位成本需先核算。 |

## 5. 未知项

按家列出，均为「本地资料中找不到官方表述」，需联网或实测确认：

**智谱**
- 沙箱与运行环境的现行价格（文档写「限时免费至 2026-10-31」，访问日已过期）
- 会话最长运行时长、同账号并发会话上限
- Webhook 细节（`webhooks.md` 页未抓取，仅知存在且不传逐步输出）
- 幂等键：OpenAPI 与文档均未见 `Idempotency-Key`
- 数据保留期限；是否提供 ZDR
- AutoGLM 与 Managed Agents 的关系；AutoGLM 是否有 API
- 国际站（z.ai）是否提供 Managed Agents

**Kimi**
- 「具有托管智能体访问权限的 API Key」是否随注册默认开通，还是需申请
- 平台 Tier 限速表（并发/RPM/TPM/TPD）是否直接约束 HA 会话数
- 单轮最长时长、会话并发上限
- 数据保留期限；除 ZDR 外是否有其他不留存选项
- 国际站（moonshot.ai）是否有 HA
- 认证后赠送的 15 元代金券（可用于 K3.1 Pro / K3）能否抵扣 HA 沙箱费：unknown

**MiniMax**
- 是否有任何云端任务 API（网页端「发起云端任务」与「远程控制」「Headless 与 CI」页面正文未抓取）
- 模型 API 输入是否用于训练（隐私政策未找到表述）
- M Plan 各档价格数字（HTML 未渲染）

**Qoder**
- 1 Credit 的人民币单价；Teams 资源包价格
- 单轮/会话最长时长
- 模型推理输入是否用于训练
- Beta 的退役/变更通知期限
- PAT 是否有免费 Credits 可用于首次验证

## 6. 可接入性排序与理由

**1. Qoder Cloud Agents CN（A）** — 契约对「自动化调度器」最贴合：唯一原生支持会话级 `environment_variables`、`budget.max_credit_cost` 硬上限 + `budget_reached` 终态、`cancel` 幂等（idle 返回 200）、`Idempotency-Key`、Webhook 验签、`Last-Event-ID` 续传、GitLab/Gitee 原生 `git_repository`。扣分：Beta；Credits 单价不透明；个人 PAT 官方不建议生产，正式接入需 Teams/Enterprise 组织 + 阿里云开通 SA 后付费。

**2. Kimi Hosted Agents（A）** — 工程成熟度最高：幂等键 24h 重放、SSE 游标续传、`continue` 恢复、产物版本化（artifacts）、模型层自动重试 ≤20 次、沙箱按秒计费 idle 停表、价格公开透明（沙箱 ¥0.072/h，kimi-k3.1-pro ¥13/¥68 每 MTok）。扣分：版本号 `-beta` 且「同一版本内行为可能调整」；env 变量只能走 Vault；HA 权限是否默认开通存疑；ZDR 明确不覆盖 HA。

**3. 智谱 GLM Managed Agents（A）** — 完全公开自助、事件持久化 + 历史补拉可对账、可挂 GitHub 工作树、模型价格透明。扣分：同样带 `zai-beta` 头且「Beta 期间计费规则可能调整」；无幂等键（官方只说「结果未知时先核对再重试」）、无 env 变量、无 continue、SSE 不续传、沙箱现行价格 unknown（免费期已过）、`budget` 字段恒 null 无法设会话上限。

**4. MiniMax Agent / Coding Plan（C）** — 不适合作为云端任务 API：无会话 API。仅可作为 Stratix 的模型 provider（Anthropic 兼容）接入。

**接入优先级建议**：先用 Qoder 个人 PAT 做端到端 POC（env 变量 + 预算 + 幂等最贴合 Stratix 门禁模型），同时用 Kimi HA 做对照（价格最透明）；智谱作为第三候选，待确认沙箱价格后再评估。若 Stratix 需要接 GitLab/Gitee 私有仓，Qoder 是唯一有官方文档支持的选项。
