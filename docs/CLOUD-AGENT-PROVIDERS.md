# 全托管云端 Agent 服务商调研（国内 + 海外）

> 评审日期 / 访问日期：2026-12-06 ｜ 状态：文档调研完成，**未实测**
> 范围：提供「全托管云端 Agent」的服务商，国内与海外。Acenta 只在 §10 作为边界出现。
> 方法：只读公开资料（官方文档、OpenAPI、定价、条款）；未注册、未购买、未调用付费 API。`unknown` = 公开资料未说明，不作推断。官方文档自相矛盾处照实标注。
> 证据：七份分线原始报告入库在 `docs/cloud-agent-providers/`（A–G），每条结论附证据文件与官方 URL。本文件是合并稿，逐格证据以分线报告为准。
> 相关文档：`OPENAGENTS.md` §0 第 3 条有 Acenta 更正；`AGENT-COMPAT.md` §7 的 `AgentAdapter` 是预留扩展点。

## 1. 结论先行

1. **能直接接入的（A 类）**：海外是 Devin、Cursor / Grok Build Cloud Agents、Factory（带保留）、Manus（非代码任务）、Google Jules（没有 cancel 端点）；国内是阿里百炼 Managed Agents、阿里 Qoder Cloud Agents、火山方舟 Managed Agents、智谱 GLM Managed Agents、Kimi Hosted Agents。
2. **全托管但有生命周期缺口（B 类）**：腾讯 WorkBuddy Managed Agents、GitHub Copilot coding agent、Sourcegraph Amp Orbs、Acenta（是否可用待 owner 裁定）。
3. **看似 Agent，实际接不进去（C 类）**：OpenAI Codex cloud、Replit Agent、字节 Trae 是全托管产品，但没有任何任务 API；通义灵码、华为 CodeArts、百度 Comate / 千帆、扣子 Coze、京东 JoyAgent、网易 CodeWave、MiniMax 只是 IDE、模型 API 或开发平台；Runloop、Daytona、E2B、Modal 是沙箱基础设施，不自带 agent 循环。
4. **建议授权实测顺序**：Devin → Qoder Cloud Agents → Kimi Hosted Agents → 阿里百炼 Managed Agents → Cursor v1；备选火山方舟、智谱（§7）。
5. **对 Stratix 的定位约束**：云端 Agent 只能是显式选择的远程执行后端，需要独立的 `CloudWorkerAdapter`（submit / status / watch / cancel / result / reconcile、远程 run 映射、披露审计、恢复），不能塞进本地 `CliAdapter`。本机失败时不得静默切云；私有代码外传必须取得 owner 对披露范围的明确授权；远程「已完成」自述不等于本地 G2 或真实验证；不引入 OpenAgents 作中间层。
6. **普遍空白**：单任务超时、会话并发上限、数据保留期与训练用途，绝大多数厂商没有公布；幂等键只有 Qoder、Kimi、Acenta（仅建 agent）、Cursor（agentId 冲突语义）和 E2B 有。

## 2. 分层定义

| 类别 | 定义 |
|---|---|
| A | 全托管 Agent，有公开或授权的任务 API，创建、状态、取消、产物主链路完整。备注里写明缺口（如 Jules 无 cancel）。 |
| B | 全托管，但生命周期有明显缺口：无取消、无产物、无销毁、无非幂等等。 |
| C | 仅 IDE、模型 API、开发平台、工作流编排或沙箱；或虽有全托管产品但没有任何任务 API，无法编程接入。 |

## 3. 海外总表

| 厂商 / 产品 | 类别 | API base 与版本 | 认证与开通 | 创建→状态→取消→产物 | 价格是否公开 | 直接接入判断 |
|---|---|---|---|---|---|---|
| Devin（Cognition） | A | v3 Organization API | service user key，自助 | 齐全：创建、轮询、消息、PR、附件下载；有 `max_acu_limit` 预算闸门 | ACU 单价 unknown | 首选 |
| Cursor / Grok Build Cloud Agents | A | `https://api.cursor.com/v1`，Public Beta | API key（Basic 或 Bearer），个人或 team service account | 齐全：agents / runs / SSE / cancel / archive；产物为 branch、PR、artifact（无 unified diff 端点） | 是（Premium $30、Super $100、Ultra $200 月付） | 可直接接入，需自管超时、对账、限流退避 |
| Factory（Droid） | A（带保留） | `/api/v0/…`，API 0.1.0 | unknown | `POST /api/v0/droid/execute` 单调用起 Droid；状态无失败终态；`interrupt`、`GET session?computerId` 仅 selected organizations | 见分线 A | 需实测门控 |
| Manus | A | v2 API | unknown | 创建、轮询、stop / resume、签名 webhook、结构化输出；无 git / PR 产物，上传文件 48 小时过期 | 是 | 仅非代码任务 |
| Google Jules | A（无 cancel） | `https://jules.googleapis.com/v1alpha`，alpha | API key（`x-goog-api-key`），每账号最多 3 把 | create、get / list、activities、`approvePlan`、`sendMessage`；产物 PR + `gitPatch`；**无 cancel 端点**，只能 `DELETE sessions/{id}`；无 webhook / SSE | 见分线 B | 可直接接入，免费档即可跑通 |
| GitHub Copilot coding agent | B | REST `/agents/repos/{owner}/{repo}/tasks` 等，public preview | 仅 user-to-server token；创建端点按 REST 参考需 Business / Enterprise 席位（与 how-to 页冲突） | 可创建、列表、查询，产物是 PR；无取消、无发消息、无取日志端点 | 按 premium requests 计量 | 可接入但缺口硬 |
| Sourcegraph Amp Orbs | B | `https://ampcode.com/api/v2` | PAT 或 service account PAT；M2M 不能创建和发消息 | 创建 thread、轮询 metadata、读 messages；无稳定 REST cancel、无 thread artifact API、无幂等键 | 是（Individual $20/月含 45,000 Orb 分钟） | 仅受限直连 |
| Acenta | B（待裁定） | `https://acenta.ai/api/v1` | API key 自助 | helper agents：创建、start / stop / terminate、tasks（`wait=60` 长轮询）、cancel；产物只有文本 `output` | 是（Standard $25、Smart $45、BYO $10 月付；按用量页自相矛盾） | 账号绑 OpenAgents，待 owner 裁定（§10） |
| OpenAI Codex cloud | C | 无公开 tasks REST API | — | 云端任务只能从 ChatGPT UI、Codex CLI、Slack、Linear、GitHub 事件发起 | — | 不适合 |
| Replit Agent | C | 只有 MCP Server 与 Enterprise Admin API（beta） | OAuth | 无任务 id、轮询、取消契约 | — | 仅 MCP 弱集成 |
| Runloop / Daytona / E2B / Modal | C | 各自沙箱 API | API key | 无 agent 循环；作 Stratix 自带 agent 的远程执行后端排序：Daytona > E2B > Runloop > Modal | 是 | 不当全托管 Agent 接入 |

## 4. 国内总表

| 厂商 / 产品 | 类别 | API base 与版本 | 认证与开通 | 创建→状态→取消→产物 | 价格是否公开 | 区域 / 站点限制 | 直接接入判断 |
|---|---|---|---|---|---|---|---|
| 阿里百炼 Managed Agents | A | `…cn-beijing.maas.aliyuncs.com/api/v1/agentstudio` | API Key 自助 | git 分支 / 提交检出、SSE + 事件历史、签名 Webhook、interrupt / archive / delete | 是（运行时 0.5 元/小时，赠 10 小时；token 另算） | 仅 `cn-beijing` | 国内首选 |
| 阿里 Qoder Cloud Agents | A（Beta） | CN `api.qoder.com.cn`，国际 `api.qoder.com` | 个人 PAT（官方不建议生产），企业 SA | 有 `cancel`（202 / 200）、`Last-Event-ID` 续传、`Idempotency-Key`、Git 挂载与 `gh pr create` 示例；会话级 `environment_variables`、`budget.max_credit_cost` + `budget_reached` | 否（Credits 单价不公开） | CN / 国际站账号隔离 | 可直接接入 |
| 火山方舟 Managed Agents | A | `https://ark.cn-beijing.volces.com/api/v3` | Bearer API Key，自助（需 IAM 策略 `ArkAgentDevAccess`） | `POST /agents` → `/environments` → `/sessions`；SSE（不回放）、轮询、历史事件分页（6 个月）、签名 Webhook；取消发 `user.interrupt`；产物是 `/mnt/session/outputs/` 文件，无 patch / PR | 是（运行时 0.5 元/小时，仅 running 时计费，赠 30 小时） | 仅 `cn-beijing` 有证据 | 可直接接入，需自建适配层 |
| 智谱 GLM Managed Agents | A | `https://agent-api.bigmodel.cn/api/agent/managed` | 自助 | HTTP + SSE（不续传），生命周期完整；无幂等键、无会话级 env、`budget` 恒 null | 否（沙箱限时免费已过期，现行价格 unknown） | unknown | 可接入，先确认价格 |
| Kimi Hosted Agents | A（`-beta`） | 见分线 F | API Key | `Idempotency-Key`（24 小时重放）、SSE 游标续传、`/continue` 恢复、Webhook 签名、产物版本化 | 是（沙箱 ¥0.072/小时） | unknown | 可直接接入 |
| 腾讯 WorkBuddy Managed Agents | B | 新版 WMA（旧版 AgentOS 已标 legacy） | 公测自助（赠 500 Credit + 20 小时）；开通门槛两线说法不一（§9） | 建会话 → ACP 流式 → 取消 → 物料下载；会话无销毁接口、无空闲回收；提交字段无 repo / branch；取消后 `stop_reason` 仍是 `end_turn`；创建非幂等、无超时 | 否（Session Hour 单价 unknown） | 国内 | 可接入，需自建补齐 |
| 字节 Trae | C（分线判 B，口径见 §9） | 无任务 API | — | Cloud Agent 是全托管，但只能人工 UI | — | — | 接不进去 |
| 通义灵码 / 百炼模型 API | C | — | — | 已并入 Qoder CN 系列，只有 IDE / CLI / 桌面 / 插件 | — | — | 仅可作模型 provider |
| 华为 CodeArts | C | 无任务 API | — | 官方 FAQ 只列六种形态（AI IDE、桌面、网页、CLI-TUI、JetBrains、VSCode 插件） | — | — | 不适合；证据不足（§8） |
| 百度 Comate / 千帆 AppBuilder | C | — | — | IDE + 本地 CLI；对话式 Agent 开发平台 | — | — | 千帆最多当模型提供方 |
| 扣子 Coze | C | — | — | 搭建平台 + 工作流编排 | — | — | 不适合 |
| 京东 JoyAgent | C | — | — | 企业采购平台 + 开源自部署应用 | — | — | 不适合 |
| 网易 CodeWave | C | — | — | 智能低代码平台 | — | — | 不适合 |
| MiniMax | C | 仅模型 API | — | 无会话、沙箱、任务 API | — | — | 仅可作模型 provider |

## 5. 生命周期能力矩阵

✓ 有 ｜ ✗ 无 ｜ △ 有但带缺口 ｜ unknown = 公开资料未说明。依据为各分线报告结论。

| 厂商 | 创建 | 轮询 | 流式 | Webhook | 取消 | 幂等键 | 产物 | 机器生命周期 | 预算闸门 | 超时 / 并发公布 | 价格公开 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Devin | ✓ | ✓ | unknown | unknown | unknown | ✗ | PR、附件下载 | ✓ sleep / terminate | ✓ `max_acu_limit` | 并发 150（Pro/Max）；超时 unknown | ✗（ACU 单价） |
| Cursor v1 | ✓ | ✓ | ✓ 可续传 | ✗（标注 coming soon） | ✓ 终态 `CANCELLED` | △ `agentId` 冲突返回 409 | branch、PR、artifact | △ 仅 agent archive / delete | unknown | API 限流已公布；超时 unknown | ✓ |
| Factory | ✓ | ✓ | unknown | unknown | △ interrupt 仅部分组织 | ✗ | artifacts、文件下载 | ✓ Environment | unknown | unknown | 见分线 A |
| Manus | ✓ | ✓ | unknown | ✓ 带签名 | ✓ stop / resume | unknown | 文件（48 小时过期） | unknown | ✓ 限额明示 | unknown | ✓ |
| Jules | ✓ | ✓ | ✗ | ✗ | △ 只能 DELETE session | unknown | PR、`gitPatch` | unknown | unknown | 并发 3 / 15 / 60；超时 unknown | ✓ |
| Copilot coding agent | ✓ | ✓ | ✗ | unknown | ✗ | unknown | PR | unknown | 按 premium requests | 超时 unknown | ✓ |
| Amp Orbs | ✓ | ✓ | △ 实验性 | ✗ | ✗ | ✗ | △ messages + 有界 repo diff | △ archive 实验性 | unknown | unknown | ✓ |
| Acenta | ✓ | ✓ | ✗ | ✗ | ✓ | △ 仅建 agent | 仅文本 | ✓ start / stop / terminate | △ 余额制（402） | 超时 1–240 分钟可设 | ✓ |
| 阿里百炼 | ✓ | ✓ | ✓ | ✓ 带签名 | ✓ interrupt | unknown | git 分支 / 提交 | ✓ archive / delete | unknown | unknown | ✓ |
| Qoder | ✓ | ✓ | ✓ 可续传 | ✓ | ✓ 幂等 | ✓ | DeliverArtifacts、Git 挂载 | ✓ session delete | ✓ `budget_reached` | 并发两线冲突；超时 unknown | ✗ |
| 火山方舟 | ✓ | ✓ | ✓ 不回放 | ✓ 带签名 | ✓ `user.interrupt` | unknown | outputs 文件，无 patch / PR | ✓ 独立实例可暂停 / 快照 | unknown | unknown | ✓ |
| 智谱 | ✓ | ✓ | ✓ 不续传 | unknown | ✓ | ✗ | 文件 | ✓ 沙箱 | ✗（`budget` 恒 null） | unknown | ✗ |
| Kimi HA | ✓ | ✓ | ✓ 可续传 | ✓ 带签名 | ✓ | ✓ 24 小时重放 | 版本化产物、GitHub 集成 | ✓ 沙箱 | unknown | 限速表已公布；超时 unknown | ✓ |
| 腾讯 WMA | ✓ | ✓ | ✓ ACP | unknown | △ 终态不真实 | ✗ | 物料下载 | △ 无会话销毁 | unknown | 超时无 | ✗ |

## 6. `CloudWorkerAdapter` 接入时要自己补的能力

| 能力 | 为什么要补 | 涉及厂商 |
|---|---|---|
| 幂等与对账 | 多数厂商没有幂等键 | 本地生成确定性 task id，创建前落 outbox；冲突或超时后按 list / get 对账。仅 Qoder、Kimi、Acenta（建 agent）、Cursor 有原生语义 |
| 超时与取消后终态 | 单任务超时几乎都不公布 | 本地 deadline + cancel + 轮询确认终态。腾讯 WMA 取消后 `stop_reason` 仍是 `end_turn`；Jules 只能 DELETE；Cursor 取消不可恢复原 run |
| 产物转换成 patch | 只有一部分厂商有 branch / PR 类产物 | Devin、Cursor、Jules、Copilot、Qoder、Kimi 有；火山方舟、智谱、Manus、Acenta 只有文件或文本，需约定把 diff 写进输出目录，本地生成 patch |
| 远程 run 与本地 task 映射 | 远程多为会话级，无常驻 VM 控制 | accepted 与执行终态分离，外部 id 保持 opaque |
| 披露审计 | 远程自述不等于本地验证 | 远程结果回本地 G2；私有代码外传需 owner 对范围授权；未知费用 / 配额不得记为 0 |

## 7. 授权实测前 5 名

| 排名 | 厂商 | POC 验证点 | 账号 / 合同 / 费用前置 |
|---|---|---|---|
| 1 | Devin | 创建 → 轮询 → PR → 附件下载；`max_acu_limit`；取消与超时行为 | Organization 账号 + service user key；按 ACU 计费，单价 unknown |
| 2 | Qoder Cloud Agents | `Idempotency-Key` 重放、cancel 幂等、`budget_reached`、`environment_variables` 注入、Git 挂载与 PR | 个人 PAT 可做 POC（官方不建议生产），生产走企业 SA；Credits 计价 unknown；Beta |
| 3 | Kimi Hosted Agents | SSE 续传、`/continue`、Webhook 验签、产物版本 | 开放平台 Key；`-beta`；ZDR 明确不覆盖 Hosted Agents |
| 4 | 阿里百炼 Managed Agents | git 检出、interrupt、签名 Webhook、区域限制 | API Key 自助；0.5 元/小时 + token；仅 `cn-beijing` |
| 5 | Cursor v1 | `agentId` 冲突对账、SSE 410 回源、artifact 15 分钟 URL 转存、`autoCreatePR` | Premium 及以上套餐或 Team service account；Public Beta |

备选：火山方舟（没有 repo 入参和产物原语，要约定 clone 与 outputs）、智谱（现行价格 unknown）。腾讯 WMA 排在其后，要先补会话销毁、diff 自管、取消标记和超时看门狗。

## 8. 未知项与取证缺口

- **普遍缺**：单任务超时、会话并发上限、幂等键、数据保留期与训练用途。四家国内 A 类里没有一家公布单轮最长时长或会话并发上限。
- **MiniMax**：开放平台只有模型 API；「远程控制」「Headless 与 CI」页正文未抓到；各档价格在抓取的 HTML 中未渲染。
- **智谱**：沙箱现行价格、会话时长与并发、Webhook 细节、保留期、AutoGLM 关系、国际站；`webhooks.md` 未在本地资料中。
- **华为 CodeArts**：`support.huaweicloud.com` 对本机全程返回人机验证页，未能进一步证伪。
- **扣子 Coze、网易 CodeWave、京东 JoyAgent**：缺文档正文，结论基于可得页面。
- **百度**：侧栏有独立产品「智能体沙箱 AX」，本次未抓取。
- **Jules**：FAQ 抓取件损坏，数据保留与区域信息缺失。
- **Devin**：ACU 单价、速率数值、v1 弃用日、Supported Regions / ToS / Trust 正文；训练条款两处表述不一致。
- **腾讯**：Session Hour 单价；新版 OpenAPI 目录里没有创建定时任务的接口。
- **Amp**：取消是否在服务端生效、`awaiting_approval` 的等待上限、创建幂等。

**官方文档自身矛盾**（已在分线报告标注）：Copilot 创建端点的席位要求；Devin 安全页「不训练」与隐私政策；Cursor v0 的 DELETE 是 archive 还是永久删除；Amp Orb 保留 7 天与保留至 thread 删除；Daytona Tier 1 内存 10GiB 与 20GiB；E2B `timeout` 默认 300 秒与 SDK 注释 10 分钟。

## 9. 来源间冲突与口径

1. **Qoder 并发上限**：D 线写 unknown，F 线写「同一 Agent 并发 Session 没有硬性限制」。两线说法，待核实。
2. **Trae 归类**：E 线判 B，但 Trae 没有任何任务 API；同样「全托管但无任务 API」的 Codex cloud 和 Replit 在 B 线判 C。本文件按统一口径处理为 C（接不进去），保留争议标注。
3. **腾讯开通门槛**：`OPENAGENTS.md` §5.3 写「需要企业 key」，D 线写「公开自助开通、零支付，但须绑定企业身份和 WorkBuddy 企业版席位」。两线说法，待核实。
4. **Acenta 价格**：A 线抓到的定价页是 Standard $25、Smart $45、BYO $10 月付（Smart 按用量页自相矛盾 $0.50 与 $0.75）；`OPENAGENTS.md` §4.4 引的是 pilot 页 $29/月、试点 $23.20/月。
5. **Acenta 结论**：`OPENAGENTS.md` §0 第 3 条的「无公开 API」已被同条更正推翻，A 线独立佐证。

## 10. 边界：Acenta 与 OpenAgents

- Acenta 官方文档（`https://acenta.ai/api.md`）写明了一套 Platform API：helper agents 的创建、start / stop / terminate、tasks（`prompt`、`session_id?`、`timeout_minutes?` 1–240，默认 30）、`GET /tasks/{task_id}?wait=60`、`POST /tasks/{task_id}/cancel`、`GET /account`。
- 限制同样写在文档里：任务对象只有文本 `output`，没有文件 / diff 下载端点，没有 repo / branch 入参，一个 agent 同时只跑一个任务，按用量从余额扣费。
- ToS 写明处于 private preview，且「需要 OpenAgents 账号」才能管理 Agent Box。**它算不算 owner 已排除的 OpenAgents 通道，需要 owner 裁定。**

## 11. 来源清单

全部访问于 2026-12-06。分线报告：`docs/cloud-agent-providers/A-…` 至 `G-…`。

| 分线 | 厂商 | 主要官方来源 |
|---|---|---|
| A | Acenta、Devin、Factory、Manus | `acenta.ai/api.md`、`docs.devin.ai`、`docs.factory.ai`、`docs.manus.im` |
| B | Replit、Copilot coding agent、Codex cloud、Jules | `docs.replit.com`、`docs.github.com`、`learn.chatgpt.com`、`jules.google/docs` |
| C | Runloop、Daytona、E2B、Modal | `docs.runloop.ai`、`daytona.io/docs`、`e2b.dev/docs`、`modal.com/docs` |
| D | 腾讯、阿里、华为 | 腾讯云文档、`help.aliyun.com`、Qoder CN / 国际站文档、`support.huaweicloud.com`（未通过人机验证） |
| E | 火山方舟、Trae、百度、扣子、京东、网易 | `www.volcengine.com/docs`、各厂商文档站 |
| F | 智谱、Kimi、MiniMax、Qoder CN | `bigmodel.cn`、Kimi 开放平台文档、MiniMax 开放平台、`qoder.com` |
| G | Cursor / Grok Build、Amp | `docs.grok.com/build/agents-window/cloud-agent`、`ampcode.com/api/v2` |
