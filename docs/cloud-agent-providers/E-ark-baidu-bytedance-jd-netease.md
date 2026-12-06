# E 线服务商评审：火山方舟 / 百度 / 字节 Trae·Coze / 京东 JoyAgent / 网易 CodeWave

> 取证来源：`/tmp/agent-research/` 本地已抓取的官方原始资料；访问日期 2026-12-06。
> 方法：只读本地文件，`grep -n` 定向搜索 + `sed -n` 局部读取；未联网、未注册、未调用付费 API。
> 缺证据一律写 `unknown`，不做推测性补全。

## 评审口径

| 类别 | 定义 |
|---|---|
| A | 全托管 Agent：公开/授权的任务 API，可提交任务→轮询/SSE/webhook 取状态→取产物，机器生命周期由服务商托管 |
| B | 全托管，但生命周期有缺口（如无取消、无幂等、无 webhook、仅企业白名单等） |
| C | 仅 IDE、模型 API、Agent 开发平台或沙箱；不是可由 Stratix 直接投递任务的托管 Worker |

## 目录

0. 火山方舟 Agent（字节）— 见第 0 节（证据最丰富，最详细）
1. 百度 Comate / 文心 / 千帆 AppBuilder
2. 字节 Trae
3. 字节 扣子 Coze
4. 京东 JoyAgent
5. 网易 CodeWave
6. 未知项汇总
7. 可接入性排序
8. 看似 Agent 但实际不是全托管 Worker

---

## 0. 火山方舟 Agent（字节）— 产品名「方舟 Managed Agents」

**类别：A（全托管 Agent，公开自助开通的会话/任务 API）**。官方原话：「方舟 Managed Agents 是火山方舟平台推出的全托管 Agent 服务」（`ark-define-agent.txt`）。它不是 IDE、不是工作流编排器、也不是裸模型 API：平台托管 AgentLoop、云沙箱、事件持久化与断点续跑（`ark-overview.txt`）。国内六家里唯一具备完整「创建 → 事件流 → webhook → 取消 → 产物 → 沙箱生命周期 → 配额/计费」文档闭环的候选。

证据 URL（均访问于 2026-12-06；本地文件 `/tmp/agent-research/<名>.txt`）：overview=https://docs.volcengine.com/docs/ark/overview · define-agent=…/docs/ark/define-agent · quick-start-code=…/ark/quick-start-code · start-session=…/ark/start-session · manage-session=…/ark/manage-session · session-event-stream=…/ark/session-event-stream · receive-webhook-events=…/ark/receive-webhook-events · upload-and-mount-files=…/ark/upload-and-mount-files · configure-cloud-environment=…/ark/configure-cloud-environment · cloud-sandbox-reference=…/ark/cloud-sandbox-reference · sandbox-instance-overview=…/ark/sandbox-instance-overview · schedule-agent-runs=…/ark/schedule-agent-runs · background-tool-tasks=…/ark/background-tool-tasks · persistent-memory=…/ark/persistent-memory · model-pricing=…/ark/model-pricing（`…`=https://docs.volcengine.com/docs）

| 项 | 结论与证据 |
|---|---|
| 1 类别 | **A**。资源模型 Agent（可版本化模板）→ Environment（沙箱模板）→ Session（一次任务实例）→ Events（只增不删、服务端持久化）（`ark-overview.txt`） |
| 2 任务 API | Base `https://ark.cn-beijing.volces.com/api/v3`（路径版本 v3）；认证 `Authorization: Bearer $ARK_API_KEY`；**公开自助开通**：API Key 管理页自助建 Key +「Managed Agents 开通页面」开通服务 + 开通管理页开通模型服务；需 IAM 预设策略 `ArkAgentDevAccess` 或更高，仅有该权限的子账号不能自建/查看 API Key（`ark-quick-start-code.txt`、`ark-start-session.txt`） |
| 3 提交字段 | 无单一「任务」端点，是三步：`POST /agents`（name、model.id、system、tools、skills、mcp_servers）→ `POST /environments`（config.type=cloud、networking、spec、packages、env、build_script、setup_script、tos）→ `POST /sessions`（agent、environment_id、`initial_events`≤50 条 user.message、`resources`≤100 文件、vault_ids、sandbox.sandbox_id）；也支持一次请求内联创建（`ark-start-session.txt`）。任务体是 `POST /sessions/{id}/events` 的 `user.message` content 块（text/image/document/video）。**无 repo/branch/commit 字段**；代码输入三条路：(a) Files API `purpose=agent` 上传后 `resources[{type:file,file_id,mount_path}]` 只读挂载到 `/mnt/session/uploads/`；(b) TOS 目录挂载 `/mnt/session/storage/`；(c) 沙箱预装 git 且可 `networking.type=unrestricted`，由 Agent 自行 clone（**推断**，文档无 clone 示例）（`ark-upload-and-mount-files.txt`、`ark-cloud-sandbox-reference.txt`） |
| 4 产物 | **无 patch/diff/branch/PR 原语**。Agent 写入 `/mnt/session/outputs/` 的文件自动注册到 Files API；`GET /files?scope_id=<session_id>&purpose=agent` 列表，`download_url` 为**有时效的预签名地址**；可配 `config.tos` 落自有 Bucket（前缀 `{prefix}outputs/{env-id}/{session-id}/`）（`ark-upload-and-mount-files.txt`）。`ark-persistent-memory.txt` 提到「代码仓库资源」，但抓取资料内无对应 resources 类型定义 → unknown |
| 5 状态与观测 | **SSE**：`GET /sessions/{id}/events/stream`，先等 `: ready` 再发消息；只推建连后事件、**不回放历史、不支持断点续传**；`event_deltas` 预览帧不入历史。**轮询**：`GET /sessions/{id}` 返回 status、usage（active_seconds、input/output_tokens）、stats。**历史**：`GET /sessions/{id}/events?limit=200&order=asc&page=`。**Webhook**：`POST /webhook_endpoints`，事件含 `session.status_run_started/idled/terminated`、`session.error`、`session.deleted` 等；HMAC-SHA256 头 `webhook-id/timestamp/signature`（`v1,` 前缀，5 分钟时间窗）；单次 5 秒超时、最多 3 次（间隔 5s/30s）、24 小时截止、连续 20 次最终失败自动停用；事件记录可查 7 天但不支持重放。**完成判据**：必须是 `session.status_idle` 且 `stop_reason.type=end_turn`（`requires_action`=待确认、`retries_exhausted`=重试耗尽），HTTP 200/`agent.message`/连接关闭都不算结束。日志：`agent.tool_use/agent.tool_result`、`span.*`、后台任务 `result.meta_info`（含 stdout/stderr 路径）；控制台有 Session 时间线与追踪视图（`ark-session-event-stream.txt`、`ark-receive-webhook-events.txt`、`ark-manage-session.txt`） |
| 6 取消/超时/并发/幂等/对账 | 取消：向 events 接口发 `{"type":"user.interrupt"}`（清空待处理队列）；后台任务 `POST /sessions/{id}/tasks/{task_id}/cancel`（HTTP 200 ≠ 已停，需按 `state` 复查）；`POST /sessions/{id}/archive`（须 idle，幂等）、`DELETE /sessions/{id}`。超时：**单轮最长运行时长 unknown**（文档未载；示例 `--max-time 600` 只是客户端 curl 参数）；待处理队列满返回 409。并发：**Session 级并发上限 unknown**；每 Session ≤32 个工具任务、≤100 个挂载文件；每账号 ≤1000 个 Agent；每项目 ≤20 个 webhook 接入点；Deployment 配置快照 1 MiB。幂等：`POST /sessions` 是否支持 `Idempotency-Key` **unknown**（示例未带）；独立沙箱实例 create/pause/resume/snapshot 与 `environments/{id}/builds` 示例带 `Idempotency-Key`；归档幂等；webhook 管理**不支持**；Deployment「立即运行」**明确不幂等**。重启后对账：**可做**——`GET /sessions/{id}` + 历史事件按事件 ID 去重 + webhook 触发核查；官方脚本 `run_session_turn` 即「先建新流、再翻历史补窗」（`ark-manage-session.txt`、`ark-background-tool-tasks.txt`、`ark-schedule-agent-runs.txt`） |
| 7 机器生命周期 | 默认**一次性**：Session 内置沙箱创建时自动准备，每轮结束 idle 时保存快照，连续 idle 21 天 → `terminated` 并回收；状态机 `initializing/idle/running/rescheduling/upgrading/failed/terminated`，暂时性错误平台自动 rescheduling。可选**常驻**：独立沙箱实例 `POST /sandbox_instances`（异步，轮询 `status=ready`）→ `/pause`（保留磁盘、进程不保留，暂停期不计运行费但磁盘计费）→ `/resume` → `POST /sandbox_snapshots`（保留 180 天）/`restore` → `DELETE`；`ttl_seconds` 默认 86400，`expiration_policy=pause\|delete`。规格 1x–8x（2–16 vCPU / 4–32 GiB），约 10 GiB 磁盘，Ubuntu 22.04，**无 Docker**（`ark-manage-session.txt`、`ark-sandbox-instance-overview.txt`、`ark-cloud-sandbox-reference.txt`） |
| 8 隔离与保留 | 每 Session 独立 Linux 容器，文件系统互不共享；`/mnt/memory`、`/mnt/skills`、`/mnt/session/uploads` 只读；火山 IAM + Vaults 注入凭据，「密钥不会进入沙箱进程」；出网 `unrestricted` 或 `limited`+`allowed_hosts`(≤64)。保留：Session 记录不删则一直在；完整事件 6 个月；沙箱 idle 21 天；产物默认在方舟公共 TOS（**TTL unknown**，删 Session 即清理），自有 TOS 不受影响；webhook 事件 7 天；快照 180 天。**例外**：多 Session 绑同一独立沙箱实例时共享文件系统，「平台不提供跨 Session 的文件隔离」（`ark-configure-cloud-environment.txt`、`ark-sandbox-instance-overview.txt`） |
| 9 价格/配额 | 费用 = 模型 token（按模型；价格页「在线推理（常规）」表 Doubao-Seed-2.1-pro 输入 6.00 / 缓存命中 1.20 / 输出 30.00 元/M token）+ Agent 运行时 **0.5 元/小时**（仅 `running` 计费，精确到秒）+ 工具调用（web_search 0.02 元/次，web_fetch 限时免费）。首次开通赠 **30 小时运行时 + 500 次 web_search**，每账号一次、2 年有效（`ark-model-pricing.txt`）。配额见第 6 项。`ark-price.txt` 是 JS 壳页无内容 |
| 10 区域/账号 | 所有示例仅 `ark.cn-beijing.volces.com`，其他地域 unknown；自有 TOS Bucket 必须与 Managed Agents 同地域；只见中国站，国际站 unknown。账号：火山引擎账号 + API Key + IAM `ArkAgentDevAccess` |
| 11 Stratix 判断 | **可直接接入，需自建适配层**（仅读文档，未实测）。全链路端点公开、按 running 计费、有 webhook 与历史回放。适配点：(1) 无 repo/branch/commit，需打包挂载或约定 Agent `git clone`；(2) 无 patch/PR 原语，需约定 Agent 把 `.diff` 写入 outputs，由 Stratix 侧拉取校验后落 PR；(3) Session 创建幂等键与并发上限未载，需业务侧用 `title`/标签去重并 `GET /sessions?agent_id=` 对账；(4) Agent 树模型提供方必须为方舟（豆包系），不能自带模型 |

---

## 1. 百度 Comate（文心快码）/ 文心 / 千帆 AppBuilder

**类别：C（IDE + 本地 CLI + 模型订阅 / Agent 开发平台 / 模型 API），不是全托管 Worker**。百度这三条线都没有「提交代码任务 → 服务端起机器 → 回传 patch」的公开 API。

证据 URL（访问于 2026-12-06；百度文档快照未含 canonical，只能定位到文档根 + 页面标题）：Comate 文档根 https://cloud.baidu.com/doc/COMATE/index.html（子页「CLI 快速入门」`baidu-doc-cli.txt`、「Mission Mode」`baidu-doc-mission.txt`、「Automation」`baidu-doc-automation.txt`、「产品定价」`baidu-doc-pricingdoc.txt`、「数据安全」`baidu-doc-datasec.txt`）；千帆文档根 https://cloud.baidu.com/doc/qianfan/index.html 与 API 参考 https://cloud.baidu.com/doc/qianfan-api/s/（「Agent」`baidu-qianfan-agentapi.txt`、「A2A接口文档」`baidu-qianfan-a2a.txt`、「应用调用」`baidu-qianfan-sdkcall.txt`、「深度研究Agent」`baidu-qianfan-deepapi.txt`/`-deepapp.txt`）

三条产品线分别是什么：
- **Comate / 文心快码**：IDE 插件 + Comate AI IDE。Mission Mode 是 IDE 内的「任务模式」（左上角切模式、`Cmd+N` 新建任务、必须关联本地工作区）；Automation 是 IDE 面板里的定时规则（`/create-automation`）。两者文档只描述界面操作，**没有 API**。
- **ComateCLI**：`npm i -g @comate/comatecli`，**跑在用户自己机器上**的终端助手（Node ≥ 20.10），不是托管服务。headless 入口 `comatecli run -q "…"`，stdout 出结果、退出码 0/1；`--cwd` 指定本地工作区、`--spawn-mode LOCAL|WORKTREE`、`-d task-json|delta-stream|event-stream`、`--retry N --retry-query`、`--background-timeout <秒>`（不设=无限等）、`-l <license>` 一次性鉴权（CI 用）；`serve` 是「本机 HTTP SSE 服务」。
- **千帆 AppBuilder / 模型 API**：低代码搭建 Agent 应用并发布，调用面是对话。AppBuilderClient `run(app_id, conversation_id, query, stream, file_ids)`，默认网关 `https://qianfan.baidubce.com`；A2A 遵循 Google A2A 0.2.6：`GET /v2/a2a/${appId}/.well-known/agent.json`（curl 示例 HOST `appbuilder.baidu.com`）、`POST /v2/${appId}`（文档 curl 示例写作 `POST /a2a/${appId}`，HOST `qianfan.baidubce.com`；JSON-RPC `message/stream`），鉴权 `X-Appbuilder-Authorization: Bearer <AppBuilder API Key>`。官方 Agent 仅四类：代码解释器、浏览器使用、深度研究、AI 助手。

| 项 | 结论与证据 |
|---|---|
| 1 类别 | **C**。Comate = IDE/本地 CLI；千帆 = Agent 开发平台 + 模型 API |
| 2 任务 API | 无「代码任务」API。千帆对话 API 公开自助：`https://qianfan.baidubce.com`、路径 `/v2`、API Key（AppBuilder API Key）；需百度智能云账号 + 实名认证 + 开通按量后付费（`baidu-qianfan-deepapi.txt`）。Comate CLI 鉴权是设备码登录或 License |
| 3 提交字段 | 千帆：`app_id`、`conversation_id`、`query`、`stream`、`file_ids`、`tools`；**无 repo/branch/commit**。Comate CLI：`-q`、`--cwd`（本地路径）、`--attach-file`、`--append-system-prompt`；仓库只能是你本机上的目录 |
| 4 产物 | 千帆：对话文本 + Artifact（A2A 协议字段 `artifacts`）；无 patch/branch/PR。Comate CLI：本地文件改动（`--spawn-mode WORKTREE` 开隔离 worktree）；`/ide` 可看 diff，但都在本机 |
| 5 状态与观测 | 千帆：流式/非流式对话；A2A Task 状态 `submitted/working/input-required/completed/canceled/failed/rejected`；官方 Agent 有「查询对话状态」「流式对话恢复」。Comate CLI：`-d event-stream`、退出码。均无面向代码任务的 webhook |
| 6 取消/超时/并发/幂等/对账 | 千帆：有「对话中断」接口；并发见第 9 项；幂等键 unknown；重启后 reconcile unknown。Comate CLI：Esc/`/clear` 取消；审批门默认 30 秒超时（`COMATE_APPROVAL_TIMEOUT_MS`）；`--background-timeout`。CLI 侧无服务端可对账对象 |
| 7 机器生命周期 | 千帆：**无用户可见机器**；代码解释器沙箱生命周期 unknown。Comate：**机器就是你本机**，无 provision/terminate |
| 8 隔离与保留 | Comate：模型全托管在百度智能云千帆，基础设施「都在中国境内部署」；注销账号后 30 天内完全删除数据（`baidu-doc-datasec.txt`）。千帆会话/文件保留期 unknown |
| 9 价格/配额 | Comate 个人标准版免费（首次赠 7 天 5000 积分）、专业版 ¥70/月、旗舰 ¥280/月；企业专业 ¥150/人/月、旗舰 ¥358/人/月、专属 ¥2500/人/年（100 人起购）；私有化预约报价；智能体「消耗额度 = Tokens × 模型单价」（`baidu-doc-pricingdoc.txt`）。深度研究 Agent ¥2.5/4.5/8.0 元每次，默认 3 QPS，免费 50 次（`baidu-qianfan-deepapi.txt`） |
| 10 区域/账号 | 仅中国境内（百度智能云）；百度/百度智能云账号；千帆按量付费需实名认证；Comate 私有化需联系 comate@baidu.com |
| 11 Stratix 判断 | **不适合**作为全托管 Worker。ComateCLI 只能在「自备 runner」模式下当本地 CLI 后端（同 Claude Code 模式），不满足 E 线「托管」目标；千帆只能当模型提供方，Agent 循环与沙箱仍需自建 |

百度 unknown 项：Comate 是否有云端/远程执行（文档快照侧栏出现独立产品「智能体沙箱 AX」https://cloud.baidu.com/doc/AX/index.html，但未抓取）；Mission/Automation 有无 API；千帆「异步执行工作流 Agent」的取消/超时/幂等/保留；代码解释器 Agent 的沙箱生命周期与配额。

---

## 2. 字节 Trae（TRAE IDE / TraeWork / SOLO / Cloud Agent / TRAE CLI 2.0）

**类别：B（有真·全托管云端 Agent，但没有任何任务 API，只能人工 UI）**。它不是「假的 Agent」——云端任务有并发配额、有云端沙箱、有自动化定时任务；缺口是 Stratix 无法程序化投递。

证据 URL（访问于 2026-12-06）：Agent 窗口 https://docs.trae.cn/ide_get-started-with-the-agent-window（`trae-agentwindow.txt`）· 自动化任务 https://docs.trae.cn/work_automated-tasks（`trae-autotasks.txt`）· 云端环境 https://docs.trae.cn/ide_set-up-your-cloud-environment（`trae-cloudenv.txt`）· 企业版 OpenAPI https://docs.trae.cn/enterprise_trae-cn-enterprise-api（`trae-openapi.txt`）· SOLO https://docs.trae.cn/ide_solo-mode（`trae-solo.txt`）· CLI https://docs.trae.cn/cli_about-trae-code-cli-2（`trae-cli.txt`）· 隐私模式 https://docs.trae.cn/ide_privacy-mode（`trae-privacy.html`）· 定价 https://www.trae.cn/pricing（`trae-pricing.html`）· 企业版 https://www.trae.cn/enterprise（`trae-enterprise.html`）

| 项 | 结论与证据 |
|---|---|
| 1 类别 | **B**。Agent 窗口支持四类运行环境：云端（云端隔离环境执行）、本地、工作树、SSH；官方称「云端智能体（Cloud Agent）」 |
| 2 任务 API | **无公开任务 API**。唯一公开的是「企业版 OpenAPI」：Base `https://console.enterprise.trae.cn`（或企业专属域名）+ 路径前缀 `/openapi/v1/`，`app_id`+`app_secret` 换 `access_token`，`Authorization: Bearer {access_token}`；**仅旗舰版套餐**可用；模块只有人员管理、部门管理、数据分析、用量管理、日志管理，**不含任务执行**；读 5 QPS、写 3 QPS，超限 429 + `Retry-After`（`trae-openapi.txt`） |
| 3 提交字段 | 全部是 UI 操作：Agent 窗口输入框 + 运行环境菜单（本地/云端/工作树/SSH）+ 上下文（本地附件、项目文件、已有产物、飞书文档/通讯录、命令/插件/技能）+ 审批模式 + 模型。自动化任务弹窗字段：任务名称、触发时间、任务内容、运行模式（Work/Code）、运行环境（云端/本地）、输出内容存储位置；创建后不可改后三项。**无 repo/branch/commit 字段**；云端任务的代码来源 unknown（云环境 install 脚本「代码 clone 完成后」触发，说明服务端会 clone，但从哪拉、怎么授权未载） |
| 4 产物 | UI：文件面板、浏览器预览、任务摘要；「代码变更」Diff 页签**只适用于本地、工作树任务，不含云端**。自动化任务输出到选定「存储位置」（是什么 unknown）。无 patch/branch/PR API |
| 5 状态与观测 | 仅 UI：任务摘要（待办、上下文）、自动化「执行历史」页签。无 SSE/webhook/轮询 API。TRAE CLI 2.0 有 `/status`、`/doctor`、日志，但那是本机 |
| 6 取消/超时/并发/幂等/对账 | 并发：**云端任务并发** 免费 2 / Lite 2 / Pro 10 / Pro+ 10 / Ultra 20（`trae-pricing.html`）。取消、单任务超时、幂等键、重启后对账：均无 API，unknown |
| 7 机器生命周期 | 云端隔离环境，随「活动会话期间」临时存在；自定义云环境：官方 all-in-one 镜像（**不支持自定义镜像**）、预装 Python/Node/Go/Rust/Java/Ruby/PHP/Swift 版本、环境变量 ≤100、敏感变量 ≤50（KMS 加密）、install 脚本 ≤10KB（clone 后阻塞执行）、start 脚本、terminals ≤10；网络策略仅白名单常用依赖源（npm/pypi/maven/goproxy/rubygems/packagist/crates/docker/github/gitlab）。无 provision/start/stop/terminate API（`trae-cloudenv.txt`）。文档出现 `GET /api/v1/environment_configs/supported_versions`，鉴权与 Base 未载，是否公开 unknown |
| 8 隔离与保留 | 「云端隔离环境」；企业版营销口径「数据全链路加密传输，云端零存储」「不训练模型」。个人版默认对话/代码片段/输出可能用于数据分析、产品优化与模型训练，需手动开「隐私模式」；代码库文件不用于训练（`trae-privacy.html`）。云端沙箱与产物保留期 unknown |
| 9 价格/配额 | 免费 ¥0（500 积分/月）；Lite ¥49/月（首月 ¥39，2000 积分）；Pro ¥99/月（首月 ¥69，4000 积分）；Pro+ ¥239/月（首月 ¥219，12000 积分）；Ultra ¥699/月（首月 ¥629，40000 积分）。企业版 SaaS / VPC 两种部署，价格需咨询（`trae-pricing.html`、`trae-enterprise.html`） |
| 10 区域/账号 | 仅中国站（trae.cn、docs.trae.cn、console.enterprise.trae.cn），国际版 unknown；运营主体北京春田知韵科技有限公司。TRAE CLI 2.0 与企业 OpenAPI **仅企业版旗舰套餐**可用 |
| 11 Stratix 判断 | **仅人工 UI**。云端 Agent 是真的，但没有提交/状态/产物 API，Stratix 接不进去；除非走企业合作拿未公开接口。TRAE CLI 2.0（`traecli exec` 非交互、ACP、沙箱模式与审批策略）是**本地终端 Agent**，只能在自备 runner 上当 CLI 后端 |

Trae unknown 项：云端任务的代码来源与授权方式；云端任务产物如何导出；云端沙箱规格/时长/保留；是否有未公开的任务 API；SOLO 多任务并行是否可编程触发。

---

## 3. 字节 扣子 Coze（coze.cn）

**类别：C（Agent / 办公应用搭建平台 + 工作流编排），本地快照未显示任何全托管代码 Worker**。注意：三家抓取里 Coze 证据最薄——`coze.html`、`coze-docs2.html`、`coze-pricing.html` 都是 SPA 空壳，正文为 JS 渲染，本地只有路由表和 meta，以下结论均限于这两类证据。

证据 URL（访问于 2026-12-06）：首页 https://www.coze.cn/（`coze.html`）· 文档站（`coze-docs2.html`，自身 URL 未从快照还原）· 定价页 canonical=https://www.coze.cn（`coze-pricing.html`）

| 项 | 结论与证据 |
|---|---|
| 1 类别 | **C**。meta 自述「基于 AI Agent 的智能办公平台，提供 AI 写作、PPT 生成、网页开发与 AI 设计」「扣子空间」；路由表含 `space/(space_id)/workflow/(workflow_id)`、`template/workflow/(id)`、`work_flow/layout`（工作流编排），`space/(space_id)/plugin`、`store`、`space/(space_id)/memory`、`organization/…/voiceprint`、`space/(space_id)/ui-builder-preview`、`space/(space_id)/job/(job_id)/task`（计划任务） |
| 2 任务 API | 代码任务 API：**unknown**（无文档正文）。只能看到开放授权入口：`open/oauth/*`、`open/oauth/pats/page`（个人访问令牌 PAT）、`oauth/device-activation`、`oauth/consent-volcano`。Base URL、版本 unknown |
| 3 提交字段 | unknown。无 repo/branch/commit 证据 |
| 4 产物 | unknown。路由仅见应用模板/项目/工作流/插件等搭建对象，无 patch/PR 证据 |
| 5 状态与观测 | unknown |
| 6 取消/超时/并发/幂等/对账 | 全部 unknown |
| 7 机器生命周期 | unknown。路由有 `inlineCodeWorker`（前端构建 worker，非沙箱证据） |
| 8 隔离与保留 | unknown |
| 9 价格/配额 | unknown（定价页正文未渲染） |
| 10 区域/账号 | 中国站 coze.cn；国际版 coze.com 证据未抓取；路由含 `enterprise/(enterprise_id)`（企业空间）与 `oauth/consent-volcano`（火山引擎账号授权） |
| 11 Stratix 判断 | **不适合**（按现有证据）。它是搭建平台 + 工作流编排 + 办公 Agent，没有可投递代码任务的托管 Worker 证据。京东 README 也把 Coze 归为「SDK 类，依赖火山引擎平台」（`jd-readme.txt`）。字节系里真正带托管会话 API 的是第 0 节的方舟 Managed Agents |

Coze unknown 项（几乎全部）：是否有面向代码仓的沙箱/Cloud Worker；工作流异步执行 API 的取消/超时/幂等；PAT/OAuth 鉴权的具体接口；定价。需联网重抓文档正文才能定案。

---

## 4. 京东 JoyAgent

**类别：C（企业智能体平台 + 开源自部署多智能体产品），不是全托管 Worker**。京东这边有两条线：(a) 闭源「JoyAgent 企业智能体平台」控制台；(b) GitHub 开源 `jd-opensource/joyagent-jdgenie`。两条都不提供托管代码任务 API。

证据 URL（访问于 2026-12-06）：控制台壳 `joy.html`（title「JoyAgent 企业智能体平台」，静态资源在 `s3.cn-north-1.jdcloud-oss.com/work-front/console/admin/`，自身域名未从快照还原）；控制台前端 JS `jd-http.txt`（axios 封装 `baseURL:"/console/api"`）、`jd-js.txt`（UI 文案）；开源仓库 README `jd-readme.txt` → https://github.com/jd-opensource/joyagent-jdgenie

| 项 | 结论与证据 |
|---|---|
| 1 类别 | **C**。控制台文案：「企业智能体平台，构建企业级 AI 能力入口」「统一管理企业上下文，实现运行时与搭建平台解耦」「可换芯、可展业、可控量、可治理」「端云皆有」「下载试用」「该平台安装包暂未发布，请稍后再试」——是企业内部署/私有化产品形态，不是公开托管任务服务 |
| 2 任务 API | **无公开任务 API 文档**。控制台只看得到内部前缀 `/console/api`（登录走 `/console/api/v1/gateway/login-auth/oauth2/start`，`withCredentials` 会话鉴权，axios 超时 30 秒）；这是自家前端用的私有接口，不是面向开发者的任务 API |
| 3 提交字段 | unknown。开源版是自部署：`docker run -d -p 3000:3000 -p 8080:8080 -p 1601:1601`，jdk17 + python3.11，需自填 `OPENAI_API_KEY`/`OPENAI_BASE_URL`/`DEFAULT_MODEL`（或 DeepSeek），浏览器访问 `localhost:3000` 对话 |
| 4 产物 | 开源版交付物：报告/网页/PPT/Markdown/HTML（报告生成、代码、PPT、文件等子智能体），无 patch/branch/PR 证据 |
| 5 状态与观测 | 开源版「全链路流式输出」；托管侧 unknown |
| 6 取消/超时/并发/幂等/对账 | 开源版自称「高并发 DAG 执行引擎」；取消/超时/幂等/对账全部 unknown |
| 7 机器生命周期 | 开源版：你自己起 docker；托管侧 unknown |
| 8 隔离与保留 | unknown |
| 9 价格/配额 | 控制台入口：「定价」「联系产品专家」「企业购买咨询」「可定制化套餐包」——未公开标价；开源版免费（需自带模型额度） |
| 10 区域/账号 | 京东云（cn-north-1）托管控制台；企业采购制；开源仓库公开 |
| 11 Stratix 判断 | **不适合**作为托管 Worker；最多算「可自部署的多智能体应用」，与 Stratix 要找的「投递代码任务、回传 patch」托管服务不是一回事 |

京东 unknown 项：企业版是否有 API/SDK；是否有云端沙箱；定价；开源版代码智能体能否对任意仓库出 patch。

---

## 5. 网易 CodeWave

**类别：C（智能低代码开发平台），与托管 Agent Worker 无关**。三个快照 `codewave.html`、`codewave-docs.html`、`codewave-price.html` 字节级完全相同，都是 1908 字节的 Vue SPA 壳（`<title>codewavegw</title>`，`#app` 空节点），没有正文。

证据 URL（访问于 2026-12-06）：快照无 canonical，资源域 `seo-cdn.codewave.163.com`；官方入口按产品名为 https://codewave.163.com/（**未能从快照确认**，需复核）

| 项 | 结论与证据 |
|---|---|
| 1 类别 | **C**。meta 原文：「CodeWave 智能低代码开发平台基于网易智能模型底座产品架构，为企业级应用提供更加智能化研发的软件生产方式，IT 人员可以轻易实现从智能生成到可视化拖拽调整的全栈低代码应用搭建」 |
| 2–8 任务 API / 提交 / 产物 / 观测 / 取消并发幂等 / 机器 / 隔离保留 | **全部 unknown**（无正文） |
| 9 价格/配额 | unknown（定价页同样是空壳） |
| 10 区域/账号 | 中国站，网易（163）域名；企业客户导向 |
| 11 Stratix 判断 | **不适合**。产品定位是低代码搭建平台，不是可投递代码任务的托管 Agent；没有任务 API 证据 |

网易 unknown 项：全部 2–9。需联网重抓文档站才能判断是否有「AI 生成应用」以外的 API。

---

## 6. 未知项汇总

**按项看，unknown 最集中的是第 6 项「取消/超时/并发/幂等/对账」与第 8 项「隔离与保留」**：6 家里只有方舟有实质证据，其余 5 家基本全空；其次是第 9 项「价格/配额」（Coze、京东、网易无公开数字）与第 7 项「机器生命周期」（仅方舟有 provision/pause/resume/terminate 语义，Trae 只有会话级临时沙箱描述）。

| 厂商 | 仍 unknown 的关键点 |
|---|---|
| 火山方舟 | `POST /sessions` 是否支持 `Idempotency-Key`；单轮最长运行时长；Session 级并发上限；除 cn-beijing 外的地域与国际站；方舟公共 TOS 产物 TTL；是否存在文档提及的「代码仓库资源」类型 |
| 百度 | Comate 是否有云端执行（侧栏独立产品「智能体沙箱 AX」未抓）；Mission/Automation 有无 API；千帆「异步工作流 Agent」的取消/超时/幂等/保留；代码解释器 Agent 的沙箱生命周期与配额 |
| 字节 Trae | 云端任务的代码来源与授权；云端产物如何导出；云端沙箱规格/时长/保留；是否有未公开的任务 API；`GET /api/v1/environment_configs/supported_versions` 是否公开 |
| 字节 Coze | 第 2–9 项几乎全部（快照是 SPA 空壳） |
| 京东 | 企业版是否有 API/SDK；是否有云端沙箱；定价；开源版代码智能体能否对任意仓库出 patch |
| 网易 | 第 2–9 项全部（快照是 SPA 空壳）；官方入口域名需复核 |

取证缺口（本轮只读本地文件，无法补）：Coze、网易、京东三家缺文档正文；百度文档快照无 canonical，只能定位到文档根 + 页面标题。

---

## 7. 可接入性排序（Stratix 直接接入视角）

1. **火山方舟 Managed Agents — A，可直接接入（需自建适配层）**。唯一具备公开 REST 全链路（创建/事件流/webhook/取消/历史回放/产物下载/沙箱回收/计费）的候选；成本仅 running 计费 0.5 元/小时 + token，首开赠 30 小时。适配层四件事：仓库挂载或约定 clone、约定 diff 写 outputs、业务侧幂等与对账、接受豆包系模型。
2. **字节 Trae — B，仅人工 UI**。云端 Agent 是真的（免费版都有 2 个云端任务并发，Ultra 20 个），但企业 OpenAPI 只管人员/部门/用量/日志，没有任务接口；要程序化只能走企业合作。
3. **百度千帆 / Comate — C，不适合**。千帆可当模型提供方；ComateCLI（`comatecli run -q … -d task-json -l <license>`）只能在自备 runner 上当本地 CLI 后端。
4. **京东 JoyAgent — C，不适合**。企业采购/私有化 + 开源自部署应用，无托管任务 API。
5. **字节 Coze — C，不适合（证据不足）**。搭建平台 + 工作流编排；需联网重抓文档才能排除未公开能力。
6. **网易 CodeWave — C，不适合**。低代码平台，与代码任务 Worker 无关。

---

## 8. 看似 Agent 但实际不是全托管 Worker

| 厂商/产品 | 实际是什么 | 为什么不是托管 Worker |
|---|---|---|
| 百度 Comate Mission Mode | AI IDE 内的任务模式 | 必须关联本地工作区，Cmd+N 在 IDE 里建任务，无 API（`baidu-doc-mission.txt`） |
| 百度 Comate Automation | IDE 面板里的定时规则 | `/create-automation` 对话创建，仅界面操作（`baidu-doc-automation.txt`） |
| 百度 ComateCLI | 本地终端编码助手 | `--cwd` 是本机目录、`--spawn-mode LOCAL\|WORKTREE` 是本机工作树；机器是你自己的（`baidu-doc-cli.txt`） |
| 百度千帆 AppBuilder「代码解释器 Agent」「异步工作流 Agent」 | Agent 开发平台的对话/工作流接口 | 调用面是 `run(app_id, conversation_id, query, stream)`，无 repo 字段、无 patch 产物（`baidu-qianfan-agentapi.txt`、`-sdkcall.txt`） |
| 百度千帆 A2A | 协议适配层 | 把已发布应用包成 A2A 0.2.6 服务，Task 状态是协议字段，不对应代码任务（`baidu-qianfan-a2a.txt`） |
| 字节 TRAE CLI 2.0 / SOLO | 本地终端 Agent / IDE 模式 | CLI「运行在本地终端里」且仅企业旗舰可用；SOLO 是 IDE 左上角切模式（`trae-cli.txt`、`trae-solo.txt`） |
| 字节 TraeWork Automation | 产品内的定时任务 | 有「云端」运行环境选项，但创建入口只有面板与对话，无 API（`trae-autotasks.txt`） |
| 字节 Coze | Agent/办公应用搭建平台 + 工作流编排 | 路由只有 workflow/plugin/store/memory/job 等搭建对象，无代码沙箱或任务 API 证据 |
| 京东 JoyAgent-JDGenie | 开源自部署多智能体应用 | docker 自己跑、自带模型 Key、访问 localhost:3000（`jd-readme.txt`） |
| 京东 JoyAgent 企业智能体平台 | 企业采购的智能体平台 | 「下载试用」「安装包暂未发布」「联系产品专家」，无公开任务 API |
| 网易 CodeWave | 智能低代码平台 | meta 自述「可视化拖拽调整的全栈低代码应用搭建」 |

**唯一例外**：字节 Trae 的 Cloud Agent **是**全托管 Worker（云端隔离环境 + 并发配额），它的问题不是「不是 Worker」，而是「没有 API」——所以归 B 而不进本表。
