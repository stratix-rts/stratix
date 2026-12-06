# 服务商评审 B 线：Replit Agent / GitHub Copilot coding agent / OpenAI Codex cloud / Google Jules

> 访问日期：2026-12-06（本地已抓取官方资料，只读，不联网）
> 状态：四家均已填完（2026-12-06）。类别速览：Jules = A（准 A）｜Copilot coding agent = B｜Codex cloud = C｜Replit Agent = C。
> 文中 `doc-<hash>.txt` 均指 `/tmp/doc-<hash>.txt`；"unknown" = 本批官方资料里没有，不代表厂商没有。

## 0. 证据来源与 URL 映射
方法：只读本地抓取件；`head -1` 取 URL；`grep -n -i` + `sed -n` 定向取证；搜索结果页（bing/google/duckduckgo，共 12 个文件）不作证据。每个文件第一行为 `URL: <官方地址>`；`developers.openai.com/codex/*` 两件的 FINAL 地址已跳转到 `learn.chatgpt.com`。

被正文引用的证据文件 ⇔ 官方 URL（访问日期均为 2026-12-06）：
```
【Jules】
cee693c5001a  https://jules.google/docs/api/reference/          （Quickstart：alpha、最多 3 把 key、默认自动批准计划）
aa31fe3de005  https://jules.google/docs/api/reference/overview   （base URL、分页、错误码）
2f7434c00fa2  https://jules.google/docs/api/reference/authentication
490d0ee98e8a  https://jules.google/docs/api/reference/sessions   （create/list/get/delete/sendMessage/approvePlan、状态）
855cc08c95ea  https://jules.google/docs/api/reference/activities （list/get、事件类型、artifacts）
10e66b6fab71  https://jules.google/docs/api/reference/sources     （仅 GitHub、只读）
2f87482d155d  https://jules.google/docs/api/reference/types       （Session/SessionState/AutomationMode/GitPatch）
145db8d19605  https://jules.google/docs/running-tasks/            （图片附件、publish branch、issue label "jules"）
659eb15cf0ac  https://jules.google/docs/code/                    （Publish branch/PR、提交作者）
4902aca9c40a  https://jules.google/docs/environment/             （短生命周期 VM、setup script、快照）
2d9904886ec6  https://jules.google/docs/                         （登录、连接 GitHub、VM）
bb9568039ad0  https://jules.google/docs/errors/                  （自动重试、失败原因）
9cf52863f6ef  https://jules.google/docs/usage-limits/            （每日/并发配额、@gmail 限制、18 岁）
0f3df5fddbd2  https://one.google.com/about/google-ai-plans/      （日文动态页，未出现 Jules 月费数字）
【GitHub Copilot coding agent】
9b07347fc83f  https://docs.github.com/en/rest/agent-tasks/agent-tasks   （5 个端点、字段、状态、权限）
a728feefd980  https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api
42d580bddc30  https://docs.github.com/en/copilot/how-tos/use-copilot-agents/coding-agent/create-a-pr  （入口清单）
2eb2ef71f9e1  https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/manage-and-track-agents  （Stop/归档/日志）
53a301ced3ee  https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github  （两种环境、59 分钟、28 天）
b6dc2fccd2d8  https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/about-cloud-sandboxes  （隔离、快照、按量价）
a41200c5a692  https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/session-data
885b78b5d06e  https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/risks-and-mitigations
0ab13ae97af4  https://docs.github.com/en/copilot/get-started/plans   （AI Credits、席位价）
7117fd41850b  https://docs.github.com/en/copilot/concepts/billing/copilot-requests  （legacy premium requests 计量）
【OpenAI Codex cloud】
a48485f375df  https://learn.chatgpt.com/docs/cloud               （Codex Cloud 总览）
cc224282916e  https://learn.chatgpt.com/docs/environments/cloud-environments
b96458339605  https://learn.chatgpt.com/docs/environments/cloud-environment   （Legacy：容器、SHA、12h 缓存）
9998fad01e9e  https://learn.chatgpt.com/docs/cloud/internet-access   （Legacy 出网策略）
ba71b1e7b855  https://learn.chatgpt.com/docs/environments/modes
81b81ed8ac3a  https://learn.chatgpt.com/docs/automations        （定时/事件触发任务）
24b07d670e64  https://learn.chatgpt.com/docs/third-party/slack   （@ChatGPT 云委派、Follow along/Cancel）
a141bf54550d  https://learn.chatgpt.com/docs/auth                （Codex cloud 必须 ChatGPT 登录；API key 仅本地）
74dbbcc4b4ec  https://learn.chatgpt.com/docs/enterprise/access-tokens  （仅本地无人值守；Business/Enterprise）
338caf69d38b  https://learn.chatgpt.com/docs/codex-sdk           （SDK 仅本地线程）
f42234c5182e  https://learn.chatgpt.com/docs/enterprise/compliance-api  （只读审计流）
2987bf8d10a5  https://learn.chatgpt.com/docs/enterprise/chatgpt-work-cloud-security  （VM 沙箱、保留期）
b74c92655fbe  https://developers.openai.com/codex/pricing/     （FINAL: learn.chatgpt.com/docs/pricing；计划价）
a4ff70773e78  https://learn.chatgpt.com/docs/pricing           （共享额度、credits、速率）
d43a918439e0  https://learn.chatgpt.com/llms.txt               （全站索引：无 tasks API 页）
【Replit Agent】
3b2177c8a920  https://docs.replit.com/core-concepts/agent/task-system   （并发 0/1/10/64、Apply/Dismiss）
37bc8effd345  https://docs.replit.com/features/agent/task-lifecycle   （Archive vs Cancel）
a81fa5c69183  https://docs.replit.com/features/agent/overview         （Agent 4、Free Mode 5 小时额度）
25cb15667cc8  https://docs.replit.com/platforms/mcp-server             （MCP URL/OAuth/能力）
cbf3d6f72e7e  https://docs.replit.com/teams/admin-api                  （Enterprise Admin API 范围）
7540576ebb3f  https://docs.replit.com/build/code/working-with-code     （沙箱、草稿 PR 流程）
30d1ff6bc64f  https://docs.replit.com/build/code/security               （microVM 边界、secrets）
47b00a9c9a24  https://docs.replit.com/build/code/git-provider-proxy
126081394af9  https://docs.replit.com/features/chats-and-routines/missions
ae1f8c31950b  https://docs.replit.com/billing/ai-billing                （checkpoint 计费、后台任务表）
3526630574c6  https://docs.replit.com/billing/plans/replit-pro
d81423bcc52d  https://replit.com/pricing                              （Core/Pro/Enterprise 价）
989b6d71288b  https://docs.replit.com/legal-and-security-info/model-improvement
34a59cbd3967  https://docs.replit.com/legal-and-security-info/deleting-your-data
a661b8809046  https://docs.replit.com/features/collaboration/workspace-geography
c2407303191b  https://docs.replit.com/features/security/geography
95368407007d  https://docs.replit.com/legal-and-security-info/usage  （并发 App 20）
7825819b2b6e  https://docs.replit.com/_llms/en/features/features  （features 索引：Package Firewall 默认开）
c950b739ba2d  https://docs.replit.com/llms.txt                         （全站索引：无 Agent API 页）
```
未引用/不可用：`574490ca3e90`（Jules FAQ，抓取时被按文本解码，二进制损坏无法解压）；`72a569f03815`（与 0ab13ae97af4 同页）；`11afe044c16b`、`457c32abb5c4`（HTML 版，内容同 37bc8effd345 / a81fa5c69183）；`187d1e5bdda1`（assign-to-issue，正文已并入 a728feefd980）；`ff7e68d49d3c`（HTML 版 cloud 总览）；`83d9e2485c12`（app-server，仅本地协议）、`8dc643432cee`、`0a5ad328acb5`（企业治理细节）、`24dce1e4d00b`、`c35050f2ca39`、`1f13fce6bfb2`（读过但无额外关键事实）；`/tmp/codex-cloud.txt`、`codex-env-current.txt`、`codex-worktrees.txt` 是 learn.chatgpt.com 三页的 HTML 转文本、无 URL 头，内容与 a48485f375df / cc224282916e 重复（worktrees 页与云端任务 API 无关）。

## 1. Replit Agent
（文档已更新为 "Replit Agent 4"；任务资料里的 "Agent 3.0" 已过时。）

**类别：C（无公开任务 API）**。Replit Agent 是全托管产品（Project Editor 内聊天 + 后台任务 + microVM 沙箱 + 可开草稿 PR），但对外只有：**Replit MCP Server**（建/改/发布 Replit App，OAuth，工具动态发现、无任务 id/轮询/取消契约）与 **Enterprise Admin API**（beta，用量/工作区/成员/预算/审批/合规，**没有 Agent 任务端点**）。docs 索引（llms.txt）无 "Agent API / Tasks API" 页面。

| 项 | 结论 | 证据 |
|---|---|---|
| 1 类别 | C。任务生命周期只在 UI；MCP 是"应用级"入口而非任务 API。 | doc-c950b739ba2d、doc-25cb15667cc8、doc-cbf3d6f72e7e |
| 2 任务 API | **无公开任务 API**。可用面：(a) MCP `https://mcp.replit.com/server/mcp`，Streamable HTTP，OAuth（protected-resource metadata 自动发现，需登录 Replit 并选 workspace），公开自助；(b) Admin API：仅 Enterprise 账号 admin，API key（`rpl_` 前缀，Bearer），beta，参考 `https://api.replit.com/docs`；(c) Compliance API（Enterprise，`compliance:messages:read` 读审计事件背后的提示词）。 | doc-25cb15667cc8、doc-cbf3d6f72e7e |
| 3 提交字段 | 无 API 字段。UI/聊天：提示词 + 计划模式（`/plan`）+ Agent 模式（Free/Power/Max/Auto）+ 模型选择；后台任务由主线程派生，或从 Chat 对已有项目"请求改动"；仓库工作流给 GitHub/GitLab URL 让其 clone 到沙箱；Secrets 经"secure chat flow"或环境 Secrets 提供（Agent 走 `github.replit.internal` 代理，拿不到 token）。 | doc-3b2177c8a920、doc-30d1ff6bc64f、doc-47b00a9c9a24 |
| 4 产物 | 产物是 Replit App / Artifact（web、mobile、slides 等）；后台任务完成后在 UI 审查并 "Apply changes" 回主版本；仓库场景可让它**开草稿 PR**（建贡献分支 → commit → push → 以你的名义开 PR/MR），并可回应评审意见推到同一分支。MCP 侧只能"发布 App 并查发布状态/URL"，无 patch/diff 下载。 | doc-3b2177c8a920、doc-7540576ebb3f、doc-25cb15667cc8 |
| 5 状态与观测 | 任务板四列 Drafts / Active / Ready / Done；状态 Draft、Active、Queued、Ready、Applying、Done；线程视图有实时状态指示；MCP 对 create/update/publish 只说"仍在运行就等、别重试"，publishing 可查状态。无 webhook/SSE/轮询 API。 | doc-37bc8effd345、doc-25cb15667cc8 |
| 6 取消语义 | 仅 UI：**Archive**（仅限尚未开工的 planning 草稿，保留计划，可从 Done 列恢复）与 **Cancel**（Active/Queued/Ready 均可；停止并**丢弃进行中工作**，不应用任何改动，**不可恢复**）。Missions 的 "Clear" 不等于停止后台进程。 | doc-37bc8effd345、doc-126081394af9 |
| 7 超时/并发/幂等/恢复 | 单任务超时 unknown。并发：Starter 0 个后台任务，**Core 1，Pro 10，Enterprise 64**，超限自动排队（Queued）。幂等键 unknown。恢复：靠 checkpoints（每次请求一个 checkpoint，可回滚）+ 已归档计划可恢复；被取消任务不可恢复。 | doc-3b2177c8a920、doc-ae1f8c31950b |
| 8 机器生命周期 | 每个后台任务在项目的"隔离副本"中运行；沙箱 = **microVM**（隔离边界，内部容器不算独立边界），chat 协调、沙箱执行仓库命令；可保存"可复用环境"（预构建镜像）供后续会话复用；主版本在 apply 前不变。**无 provision/start/stop/terminate API**。 | doc-30d1ff6bc64f、doc-7540576ebb3f、doc-3b2177c8a920 |
| 9 隔离与数据保留 | microVM 隔离；Git 凭据留在沙箱外的代理；Package Firewall 默认开；训练数据：Pro 用户可在设置中关闭 "Model Improvement"，**Enterprise 不用客户内容训练**（Starter/Core 的退出选项文档未提）；删除：删账号会清除全部 App/模板/帖子，保留期未写。 | doc-30d1ff6bc64f、doc-989b6d71288b、doc-34a59cbd3967、doc-7825819b2b6e |
| 10 价格/配额 | 按 checkpoint 的"effort-based"计费，付费动作前需确认；第三方模型按供应商公开 API 价从 credits 扣。计划：Starter（无后台任务）、**Core $20/月**（年付 $18，含 $20 credits，Free Mode 约 30 小时聊天/60 个项目）、**Pro $100/月**（年付 $90，含 $100 credits；分档 $90/$215/$425/$825/$2,000 每月；未用 credits 结转 2 个月；最多 15 名协作者）、Enterprise 询价（SSO/SCIM/审计日志/单租户与私有网络选项）。Free Mode 额度每 5 小时刷新并有周限制。无需企业合同即可用 Core/Pro；但 Enterprise 才有 Admin API。 | doc-d81423bcc52d、doc-3526630574c6、doc-ae1f8c31950b、doc-a81fa5c69183 |
| 11 区域与账号限制 | Workspace geography（开发资源）：North America / Europe (EU) / Asia，**仅 Pro 可选**，Free/Core 自动分配，创建后不可改；发布 geography 另设，Enterprise 管理员可强制；并发 Replit Apps 20（硬限制）。 | doc-a661b8809046、doc-c2407303191b、doc-95368407007d |
| 12 Stratix 接入判断 | **不适合 / 仅人工 UI**：无任务 API，无法编程派单、轮询、取消、取 diff；MCP 只能"建/改/发布 App"且改动的生命周期不可观测。仅当 Stratix 愿意用 MCP 做弱集成（触发后靠人看板）才有意义。 | 综合 |

## 2. GitHub Copilot coding agent
（官方现名 "Copilot cloud agent" / "Copilot in the cloud"，仍沿用旧名便于对照。）

**类别：B（全托管，生命周期有缺口）**。**存在公开任务 API**："Agent tasks" REST（`/agents/.../tasks`，public preview），支持创建/列表/查询，但**没有 cancel/stop、没有发消息、没有取日志的端点**；取消只能在 GitHub.com 会话日志页点 "Stop session"。
官方列出的入口：GitHub（issues、Agents 标签页、dashboard、Copilot Chat、失败的 Actions run）、GitHub Mobile、IDE、REST API、GitHub CLI、GitHub MCP Server、Jira/Slack/Teams/Linear 等，以及按计划/事件触发的 automations（doc-42d580bddc30）。

| 项 | 结论 | 证据 |
|---|---|---|
| 1 类别 | B。创建+状态+产物可编程；取消与日志仅 UI。 | doc-9b07347fc83f |
| 2 任务 API | base `https://api.github.com`，头 `X-GitHub-Api-Version`（REST 参考示例 `2026-03-10`，how-to 示例 `2022-11-28`）。认证**仅 user-to-server**：REST 参考列出细粒度 PAT（需 "Agent tasks" 仓库权限，读写才能创建）与 GitHub App user access token，how-to 另提 OAuth app token 与泛称的 personal access token；**不支持 GitHub App installation token**。`POST …/tasks` 文档注明"**仅 Copilot Business / Enterprise 订阅用户可用**"（how-to 页则称所有付费计划可用，以 REST 参考为准）。公开自助（public preview，可能变更）。 | doc-9b07347fc83f、doc-a728feefd980 |
| 3 提交字段 | `POST /agents/repos/{owner}/{repo}/tasks`：`prompt`(必填)、`base_ref`(新分支/PR 的基)、`head_ref`(给已有分支/PR 续写)、`create_pull_request`(默认 false)、`model`(如 claude-sonnet-4.6 / gpt-5.3-codex / gpt-5.4 等，随计划与策略变化，省略=自动选模)、`custom_agent`(.github/agents/*.agent.md 文件名)。**无** commit SHA、附件、环境变量字段。另可走 issues API：GraphQL `createIssue/updateIssue/addAssigneesToAssignable` 把 `copilot-swe-agent` 指派给 issue，带 `agentAssignment{targetRepositoryId,baseRef,customInstructions,customAgent,model}`（需 `GraphQL-Features: coding_agent_model_selection`）。 | doc-9b07347fc83f、doc-a728feefd980 |
| 4 产物 | 任务对象 `artifacts[]{provider:"github", type:"pull", data:{id}}` + `sessions[]{head_ref, base_ref, model, prompt, completed_at}`；即产物是 **PR id**，diff/分支需再调 GitHub PR REST/`git` 取。`create_pull_request=false` 时需在 UI 让其开 PR。提交由 Copilot 署名（Verified），发起人为 co-author，提交信息含会话日志链接。 | doc-9b07347fc83f、doc-2eb2ef71f9e1 |
| 5 状态与观测 | 轮询：`GET /agents/repos/{owner}/{repo}/tasks[?state=&since=&creator_id=&is_archived=&sort=&direction=&per_page=]`、`GET /agents/tasks`、`GET …/tasks/{id}`。状态：queued / in_progress / completed / failed / idle / waiting_for_user / timed_out / cancelled；`since` 支持 ISO8601 增量。**无** webhook、SSE；**API 不返回日志**（会话日志只在 GitHub.com 页面看，显示进度/token 用量/时长）。 | doc-9b07347fc83f、doc-a728feefd980、doc-2eb2ef71f9e1 |
| 6 取消语义 | **REST 无 cancel 端点**（仅 5 个端点：list-repo/start/get-repo/list/get）。UI："Stop session" 结束底层 GitHub Actions run，**保留已 push 的提交**；终态含 `cancelled`/`timed_out`。云会话"可归档不可删除"。（推断、未证实：Actions 型会话或可借 `actions/runs/{id}/cancel` 间接取消，官方未记载。） | doc-9b07347fc83f、doc-2eb2ef71f9e1 |
| 7 超时/并发/幂等/恢复 | 超时：Actions 型会话 **最长 59 分钟**，不可延长，超时即停；cloud sandbox 型时长上限 unknown。并发上限 unknown（本批未抓 usage limits）。幂等键 unknown。恢复：`GET …/tasks/{id}` 轮询 + `since` 增量；云端会话可跨客户端续跑（sandbox 停止后保留快照）。 | doc-53a301ced3ee、doc-b6dc2fccd2d8 |
| 8 机器生命周期 | 两种环境：① **GitHub Actions 型**：临时环境，会话结束即销毁（GitHub-hosted 或自配 runner，可用 `copilot-setup-steps.yml`、更大/self-hosted runner、Windows、OIDC）；② **cloud sandbox 型**：GitHub 托管的隔离 Linux，用户不自己创建/管理，停止时留快照可恢复。**API 无 provision/stop/terminate 端点**，环境由 GitHub 随任务创建。 | doc-b6dc2fccd2d8、doc-a41200c5a692、doc-53a301ced3ee |
| 9 隔离与数据保留 | 每会话隔离；出网受 Copilot cloud agent 防火墙/allowlist 限制（默认限制互联网）；默认不触发工作流，需有写权限者点 "Approve and run workflows"；内置 secret scanning + code review 二次检查。保留：Actions 型聊天数据 **28 天**，sandbox 型"账号存续期"；Actions 型会话**默认共享**给仓库可见者，sandbox 型默认不共享；云会话只能归档不能删除。 | doc-b6dc2fccd2d8、doc-885b78b5d06e、doc-53a301ced3ee、doc-2eb2ef71f9e1 |
| 10 价格/配额 | 现行计量为 **GitHub AI Credits**：Pro $10/月（1,500 credits/月）、Pro+ $39（7,000）、Max $100（20,000）；Business $19/席/月（1,900 credits/人，进共享池）、Enterprise $39/席（3,900），池外 **$0.01/credit**；"Copilot access" $0 席位（GHEC 授权用户）或 $10/人，不含额度。Cloud sandbox 另按量：计算 $0.000024/vCPU·秒、内存 $0.000003/GiB·秒、快照存储 $0.005/GiB·月。**Legacy premium requests**（仅 2026-06-01 前年付 Pro/Pro+ 保留）：cloud agent = 每 session 1 次 × 模型倍率，每条实时 steering 消息再 1 次 × 倍率；超量 $0.04/次。无需企业合同，但 **API 创建任务要求 Business/Enterprise 席位**。 | doc-0ab13ae97af4、doc-7117fd41850b、doc-b6dc2fccd2d8 |
| 11 区域与账号限制 | 仅 GitHub 托管仓库；不适用于 managed user account 拥有的仓库；仓库/组织/企业策略可禁用；仅付费计划可用（Copilot Free 不能用新版云端体验）；Actions 型一次只能一个仓库、一个分支、一个 PR；组织 SSO 要求适用。区域 unknown。 | doc-53a301ced3ee、doc-a728feefd980 |
| 12 Stratix 接入判断 | **可直接接入但带硬缺口**：有 REST 创建/查询，可用 GitHub PR API 补 diff/分支；缺口 = (a) 创建端点要 Business/Enterprise 席位；(b) 只认 user-to-server token，纯 bot installation token 不行；(c) 无 API 取消与日志，需用 `cancelled`/`timed_out` 终态兜底并接受"只能 UI 停"；(d) public preview 可能变更。 | 综合 |

## 3. OpenAI Codex cloud（ChatGPT work / Codex tasks）
（2026-12 官方文档已把 Codex Cloud 并入 ChatGPT："Work in > Cloud"；旧版称 "Codex Cloud (Legacy)"。）

**类别：C（全托管产品，但无公开任务 API）**。云端任务只能从 ChatGPT web/桌面/移动 UI、Codex CLI 的 cloud 子命令、Slack `@ChatGPT`、Linear issue、GitHub 事件/定时任务发起；**未发现任何创建/查询/取消云端任务的 REST 端点**。程序化面只有：本地 Codex SDK / app-server（跑本地线程，不是云端）、企业只读 Compliance API（审计）。
执行环境三选一：Cloud（远端独立工作区）/ This computer / Worktree（doc-ba71b1e7b855）；"Scheduled tasks" 可按时间或在 Gmail/Slack/GitHub PR 事件触发（合格计划、需管理员许可，doc-81b81ed8ac3a）。

| 项 | 结论 | 证据 |
|---|---|---|
| 1 类别 | C。对第三方编排器而言无任务 API；全托管仅体现在执行侧。 | doc-a48485f375df、doc-338caf69d38b、doc-74dbbcc4b4ec |
| 2 任务 API | **无公开 tasks REST API**（本批十余份官方页 + llms.txt 索引均无对应页面；搜索结果页不作为证据）。认证：Codex cloud **必须 ChatGPT 账号登录**；API key 登录只支持本地工作流、**无任何云端功能**（GitHub code review、Slack 等）；"Codex access token"（Business/Enterprise 工作区，admin 控制台生成，7–90 天有效期）只用于本地 `codex exec`/app-server 无人值守。Compliance API（Enterprise，只读审计流，记录保留 30 天）不是任务 API。导航里另有 "Workspace Agents: Trigger published ChatGPT workspace agents"（需 Workspace Agents scope 的 access token）——属另一产品，本批未抓取，端点/能力 unknown。 | doc-a141bf54550d、doc-74dbbcc4b4ec、doc-f42234c5182e、doc-d43a918439e0 |
| 3 提交字段 | 仅 UI：选环境（默认/已发布）+ 提示词；可带仓库（GitHub 自动项目设置；GitLab.com 需建可复用环境）。Legacy 版在提交时选 branch 或 commit SHA，容器内 checkout。环境变量/网络 secret（proxy 替换、限域名 443）、OIDC、Tailscale VPN 均在**环境配置**里设，非任务字段。无 API 字段可谈。 | doc-cc224282916e、doc-b96458339605 |
| 4 产物 | UI 内看 diff 与测试结果，"request follow-up changes, and commit or open a pull request when you're ready"（人工开 PR）；Slack 路径把结果回帖。无 patch/branch 下载 API。 | doc-a48485f375df、doc-24b07d670e64 |
| 5 状态与观测 | UI 会话页；CLI "list recent cloud chats and check their status"（具体命令在本批未抓取）；Slack 有 "Follow along"。无 webhook/SSE/轮询 API。 | doc-a48485f375df、doc-24b07d670e64 |
| 6 取消语义 | 仅 UI / Slack 的 **Cancel** 控件；无 API 终态定义。 | doc-24b07d670e64 |
| 7 超时/并发/幂等/恢复 | 单任务超时 unknown；并发上限 unknown；幂等键不适用；恢复：任务保留自己的已保存文件（含未提交改动），可继续对话；Legacy 容器缓存最多 **12 小时**。 | doc-cc224282916e、doc-b96458339605 |
| 8 机器生命周期 | 新版：每个云任务一个独立工作区，跑在 **VM-backed sandbox**（共享的 OpenAI 托管基础设施，非独占宿主）；"已发布环境"= 预构建文件系统供新任务复用；任务状态快照在停止后保留。Legacy：提交即建容器 → 跑 setup script → 应用网络策略 → agent 循环 → 结束。**无 provision/start/stop/terminate API**。 | doc-2987bf8d10a5、doc-cc224282916e、doc-b96458339605 |
| 9 隔离与数据保留 | 共享基础设施上的 VM 沙箱，执行状态绑定账号用户；出网默认受限（Legacy agent 阶段默认断网，setup 阶段有网；新版可选"全部公网"或域名白名单 + 包管理器预设）。保留（Work Cloud 口径）：对话随工作区保留设置，删除后通常 30 天内永久删除；托管执行状态/快照有独立生命周期，结束任务不会立即清除；Business/Enterprise/Edu 数据默认不用于训练；Enterprise/Edu 有 EKM 与数据驻留控制；非严格 ZDR。 | doc-2987bf8d10a5、doc-9998fad01e9e、doc-b74c92655fbe |
| 10 价格/配额 | 随 ChatGPT 订阅：Free $0（仅桌面 GPT-6 Luna）、Go $8、**Plus $20**（含 web/CLI/IDE/iOS + 云端集成：自动 code review、Slack）、Pro $100/$200/$500、Business $20/人/月（年付 2 人起；月付 $25）、Enterprise/Edu 询价。本地消息与云端任务**共用**额度；Plus/Standard Business 有 5 小时窗口估算，Pro 目前无 5 小时限制，周限制可能适用；Enterprise/Edu flexible pricing 无固定速率限制；credits 计费（标准速率，如 200/10/1,000 credits 每百万 输入/缓存输入/输出 tokens），"一个典型 GPT-6.2 Sol Codex 任务约 2–15 credits"；API key 会话按 API 价且无云端功能。无需企业合同即可用（Plus 起）。 | doc-b74c92655fbe、doc-a4ff70773e78 |
| 11 区域与账号限制 | 必须 ChatGPT 账号；Enterprise 工作区需用已发布且有权访问的环境；共享环境仅 Enterprise；Slack 云委派需工作区共享的已发布环境；数据驻留按 Help Center 另述（本批未抓）；托管区域清单 unknown。 | doc-cc224282916e、doc-24b07d670e64 |
| 12 Stratix 接入判断 | **不适合（仅人工 UI / 事件入口）**：没有可编程的创建-状态-取消-产物链路，Stratix 无法派单、轮询或回收 diff。可退路：(a) 本地 Codex SDK/app-server 自跑（非云端，需自备算力与 ChatGPT 登录）；(b) 若 OpenAI "Workspace Agents" 触发 API 能力被证实覆盖代码任务再评估；(c) Slack/GitHub 事件触发仅能做弱集成。 | 综合 |

## 4. Google Jules
**类别：A（准 A，取消环节有缺口）**。公开 REST 任务 API（版本 `v1alpha`，官方自称 alpha/experimental）：创建 → 状态轮询 → activities（消息/进度/补丁）→ `approvePlan`/`sendMessage` → 产物（PR + unidiff patch）链路完整。缺口：**没有显式 cancel 端点**，只能 `DELETE /v1alpha/sessions/{id}`；状态枚举无 CANCELLED；无 webhook/SSE；超时、幂等、API 速率配额均未文档化。

| 项 | 结论 | 证据 |
|---|---|---|
| 1 类别 | A（准 A）。API 为主链路而非 CLI/插件包装；但需先在 Web 装 Jules GitHub App 才能用 source | doc-cee693c5001a |
| 2 任务 API | base `https://jules.googleapis.com/v1alpha`；认证 = **API key**（请求头 `x-goog-api-key`，在 jules.google.com/settings 自助生成，每账号最多 3 把；非 OAuth）；公开自助开通；登录 Jules 用 Google 账号。 | doc-aa31fe3de005、doc-2f7434c00fa2 |
| 3 提交字段 | `POST /v1alpha/sessions`：`prompt`(必填)、`title`、`sourceContext{source(必填,"sources/…"), githubRepoContext{startingBranch(必填)}}`、`requirePlanApproval`(默认 false=自动批准计划；**API 建的会话默认自动批准**)、`automationMode`(`AUTO_CREATE_PR` 才自动开 PR，默认不开)。**无** commit/SHA、附件、环境变量字段（附件图片仅 Web 首次提交可用；环境靠仓库级 setup script 快照）。 | doc-490d0ee98e8a、doc-2f87482d155d、doc-145db8d19605 |
| 4 产物 | `session.outputs[].pullRequest{url,title,description}`（需 AUTO_CREATE_PR）；`activity.artifacts[].changeSet.gitPatch{baseCommitId, unidiffPatch, suggestedCommitMessage}`；`bashOutput{command,output,exitCode}`；`media`(base64)。不开 AUTO_CREATE_PR 时需在 Web 点 "Publish branch/PR"。无文件下载端点。 | doc-2f87482d155d、doc-855cc08c95ea、doc-659eb15cf0ac |
| 5 状态与观测 | 仅轮询：`GET /sessions`(分页 pageSize 1-100，默认 30)、`GET /sessions/{id}`、`GET /sessions/{id}/activities`(示例里还有未列入参数表的 `createTime=<RFC3339>` 增量过滤)、`GET …/activities/{id}`。状态：QUEUED/PLANNING/AWAITING_PLAN_APPROVAL/AWAITING_USER_FEEDBACK/IN_PROGRESS/PAUSED/FAILED/COMPLETED。无 webhook、无 SSE、无日志流端点。错误为 Google 风格 `error{code,message,status}`，429 = 限流。 | doc-490d0ee98e8a、doc-855cc08c95ea、doc-aa31fe3de005 |
| 6 取消语义 | **无 cancel 端点**；仅 `DELETE /sessions/{id}`（"Deletes a session"，返回空）。是否终止运行中的 VM、是否可恢复：unknown。可用的软手段：Web 上 pause / `sendMessage`。 | doc-490d0ee98e8a |
| 7 超时/并发/幂等/恢复 | 单任务超时 unknown；并发上限见第 10 项；幂等键 unknown（无字段）；重启后可 `GET /sessions/{id}` 轮询恢复；平台自动重试瞬时错误，多次失败后置 FAILED。 | doc-bb9568039ad0 |
| 8 机器生命周期 | 每任务一台"secure, short-lived VM"（Ubuntu，预装 node/python/java 等），clone 仓库、装依赖、改文件；环境快照按仓库复用（Web "Run and Snapshot"）；**API 无 provision/start/stop/terminate 端点**。 | doc-4902aca9c40a、doc-2d9904886ec6 |
| 9 隔离与数据保留 | 官方仅说明"每任务一台短生命周期 VM"；保留期、区域、训练数据使用：unknown（FAQ 抓取文件损坏不可读）。密钥/API key 公开暴露会被自动禁用。 | doc-4902aca9c40a、doc-cee693c5001a |
| 10 价格/配额 | 免费：15 任务/滚动 24h，并发 3，Gemini 2.5 Pro；Jules in Pro：100/24h，并发 15；Jules in Ultra：300/24h，并发 60。付费只能通过 Google AI Pro/Ultra 订阅（**仅个人 @gmail.com 账号**，企业/Workspace 账号需填兴趣表单等待）；Pro/Ultra 月费在本批资料中 unknown；API 单独计费/速率数字 unknown；无需企业合同。 | doc-9cf52863f6ef |
| 11 区域与账号限制 | 仅支持 GitHub 仓库；18 岁以上；付费计划仅个人 Google 账号；来源仓库需 Jules GitHub App 授权；区域限制 unknown。 | doc-10e66b6fab71、doc-9cf52863f6ef |
| 12 Stratix 接入判断 | **可直接接入**（需带降级设计）：API key 即可自助开通，免费档 3 并发可跑通；但要接受 alpha 不稳定、取消只能 DELETE、无 webhook 只能轮询、无 commit 锁定（只有分支名）、无环境变量、仅 GitHub。生产用量受 @gmail 个人订阅限制。 | 综合 |

## 5. 未知项
按厂商列出本批官方资料无法回答的点（均已在上表相应位置标 unknown）：

- **Jules**：① `DELETE sessions/{id}` 是否终止运行中的 VM、能否恢复；无 CANCELLED 终态。② 单任务超时。③ API 速率限制数字、API 是否单独计费。④ 数据保留期、VM 所在区域、是否用于训练（FAQ 文件损坏）。⑤ 幂等键。⑥ `activities?createTime=` 过滤参数的确切语义（示例有、参数表无）。⑦ 图片附件能否经 API 提交（文档只说 Web 初始任务可传）。⑧ Jules in Pro/Ultra 的月费（Google One 页为动态本地化页面，未抓到数字）。
- **Copilot coding agent**：① REST 无取消/发消息/取日志端点；借 `actions/runs/{id}/cancel` 间接取消是否对会话生效（仅推断）。② cloud sandbox 型会话的时长上限。③ 并发上限（usage-limits 页未抓）。④ Agent tasks API 速率限制。⑤ 幂等键。⑥ 环境变量/secrets 能否经 `/rest/agents/secrets`、`/rest/agents/variables` 配置（仅见导航链接，未抓）。⑦ **文档冲突**：REST 参考说 `POST …/tasks` 仅 Business/Enterprise 可用，how-to 说"所有付费计划"。⑧ 托管区域。
- **Codex cloud**：① CLI "cloud 子命令"的具体命令与输出格式（developer-commands 页未抓）。② "Workspace Agents" 触发 API 的端点/能力（导航出现、未抓；可能不等同 Codex 代码任务）。③ 单任务超时、并发上限、云任务状态枚举。④ 托管区域清单。⑤ Legacy 与新版的迁移时间线。⑥ platform.openai.com 侧 "Agents API / Sandbox agents" 页面未抓，不能完全排除存在另一条托管 agent API，但它与 "Codex tasks" 是否同一产品 unknown。⑦ Slack/Linear/GitHub 事件触发的返回契约。
- **Replit Agent**：① 单任务超时。② MCP 工具清单（连接时动态发现）与 create/update 的异步语义、是否有任务 id。③ Starter/Core 能否退出 Model Improvement。④ 数据保留期。⑤ Admin API 端点细节（`api.replit.com/docs` 未抓）。⑥ 资料所称 "Agent 3.0" 与现文档 "Agent 4" 的差异。⑦ 幂等键。

**unknown 最多的项：第 7 项（超时/并发/幂等/恢复）**——四家里"单任务超时"3 家 unknown（仅 Copilot 的 Actions 型有 59 分钟）、"幂等键"4 家全 unknown、"并发上限"2 家 unknown；其次是第 11 项（区域：3 家 unknown）与第 6 项（取消语义：Codex/Replit 仅 UI，Jules 仅 DELETE，Copilot 无 REST 端点）。

## 6. 可接入性排序
排序口径：Stratix 能否"编程派单 → 轮询/观测 → 取消 → 回收 diff/PR"，再看开通门槛与配额。

| # | 服务商 | 类别 | 一句话结论 | 主要缺口 |
|---|---|---|---|---|
| 1 | **Google Jules** | A（准 A） | 唯一一家 API key 自助开通、免费档（3 并发/15 任务每天）即可跑通"创建→轮询→activities 取消息与 unidiff→approvePlan→PR"的服务商 | API 为 alpha；取消只能 DELETE；无 webhook/SSE；无 commit 锁定、无环境变量字段；仅 GitHub；付费与提量仅限个人 @gmail 账号 |
| 2 | **GitHub Copilot coding agent** | B | 有公开 REST（preview）创建/列表/查询，产物为 PR id，可配合 GitHub PR API 取 diff | 创建端点要 Business/Enterprise 席位；仅 user-to-server token；无取消、无日志 API；preview 可能变更 |
| 3 | **Replit Agent** | C | 全托管产品但无任务 API；只有面向 "Replit App" 的 MCP（OAuth，建/改/发布）与 Enterprise Admin API（无任务端点） | 任务生命周期不可编程观测/取消；MCP 目标是 Replit App 而非任意仓库；提量与区域选择需 Pro/Enterprise |
| 4 | **OpenAI Codex cloud** | C | 全托管且环境能力最强（VM 沙箱、secret/VPN），但云端任务没有任何可编程入口，只能 UI/Slack/事件触发 | 无 API；可退路只有本地 Codex SDK/app-server（非云端）或未验证的 Workspace Agents 触发 API |

说明：3/4 两家同属 C，名次可按场景互换——若 Stratix 愿意接受"触发后人盯看板"的弱集成，Replit MCP 是唯一可自助拿到的编程入口；若要的是"代码任务结果回到任意 GitHub 仓库"，两家都不满足，应转向本地 SDK 自托管方案。
