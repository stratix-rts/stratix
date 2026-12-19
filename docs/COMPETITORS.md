# COMPETITORS —— Stratix 竞品调研

> 调研日期：2026-12-05
>
> 输入：抖音《求问，怎么让 Codex、反重力和 DSH 协同起来呀》正文与评论线索；已有挖掘见 [USER-RESEARCH.md](USER-RESEARCH.md)。
>
> 范围：OpenBot、Orca、Ensemble、AgentHub、Codeg、T3 Code，以及 Antigravity / DSH 的可编程调用。
>
> 方法：限时检索官网、官方文档、GitHub 仓库与 Release；DSH 另做了本机 CLI 帮助核验。**“已核实”不等于已安装并完成真实模型端到端测试。**

## 0. 结论先行

1. **截图里的三个主要产品都找到了，不再只是传闻。** OpenBot 高置信对应 [nightly-labs/openbot](https://github.com/nightly-labs/openbot)，其费用面板与截图高度吻合；Orca 是 [stablyai/orca](https://github.com/stablyai/orca)；Ensemble 高置信对应 [Kerim-Sabic/ensemble](https://github.com/Kerim-Sabic/ensemble)，其 network/brain view 与巨型扇出图高度吻合。
2. **原帖“Codex + Antigravity + DSH 协同”现成答案里，Codeg 证据最直接。** 三者都是内置 agent，且都在可发起委派、可被委派的名单中；T3 Code 也可实现，但 DSH 要按自定义 ACP provider 接入，不能宣称三者开箱即互派。
3. **截图数字和演示图不能按字面当成生产事实。** OpenBot、Codeg、T3 Code 的美元金额都是 **API 等价/列表价估算，不是订阅真实账单**；Ensemble 官方明确标注多张大型 network/brain 图使用 scripted demo team 或虚构节点；Orca 的 Run/Task/Dispatch 结构化编排仍标为 **Experimental**。
4. **AgentHub 不能唯一消歧。** 至少有 nicechencs、MUHUIX、jamesrochabrun 三个相关同名产品：前两者偏统一管理，第三者有 Claude/Codex 并行编排但没有 Antigravity/DSH。没有原评论链接或图标时，不应指定其中一个就是评论所指。
5. **Stratix 不应再做一层“把所有聊天窗口放一起”的同质化外壳。** Codeg、T3 Code、Orca 已在多 CLI 接入、手机/远程、会话聚合、diff/PR 上很成熟。Stratix 更应守住：**项目/Atlas 可视化、任务合同与交付门禁、独立复核、弱模型托底、面向小白的可解释指挥**。
6. **Antigravity 和 DSH 都能被指挥，但 MCP 不是它们的 worker 控制面。** 推荐 `agy -p --output-format stream-json` 与 `dsh --profile headless --json`；持续双向控制分别走 ACP/SDK。两者的 MCP 支持首先是连接外部 MCP Server 的 **client**，不能把 `agy acp` 或 `dsh --profile acp` 写成 MCP Server。

### 证据等级

- **已核实**：官网、官方文档、仓库、Release 或本机 CLI 帮助能直接支撑；文中附 URL。
- **仅传闻**：只有评论、截图或第三方桥接说明，不能据此追加官方能力。
- **查不到 / 未验证**：本轮未找到可靠证据，或无法确认截图与产品的对应关系。

“未找到”只表示本轮限时检索结果，不证明功能永远不存在。

## 1. 总对照表

| 对象 | 产品身份与可用状态 | 多 agent 协同与记录 | 成本面板 | 证据判定 | 对 Stratix 的主要启示 |
|---|---|---|---|---|---|
| **OpenBot** | Nightly Labs 本地优先桌面工作台；macOS / Windows / Linux，另有服务器与移动端；[官网](https://openbot.run/) · [仓库](https://github.com/nightly-labs/openbot) · [下载](https://openbot.run/download) | 持久 agent、独立 workspace/session、共享频道、单一 task owner、显式委派、agent 间消息；未核实自动任务树 | **有**；按模型/助手/日期/技能拆分的 API 等价估算 | 产品与面板**已核实**；`US$74.21` 具体数值**仅属截图** | 做“花了多少、花在哪、数据是否完整”的明白账 |
| **Orca** | Stably AI Agent IDE；桌面、移动、远程运行时；[官网](https://orca.dev/) · [仓库](https://github.com/stablyai/orca) · [下载](https://orca.dev/download) | Run / Task / Dispatch / supervised worker / inbox / DAG / decision gate；组地址与持久过程记录；结构化编排为 Experimental | 有限额、余额和部分模型的本地价格估算 | 产品能力**已核实**；截图三个成员名与官方固定模板的关系**未验证** | 学习 dispatch 尝试、消息 ack、worker 回收和决策门 |
| **Ensemble** | 免费桌面团队编排；Windows 为主，macOS 轻度测试；[仓库](https://github.com/Kerim-Sabic/ensemble) · [Releases](https://github.com/Kerim-Sabic/ensemble/releases) | lead 拆任务，agent 可继续建 agent；Ultra / Go crazy、多区域 network/brain view、独立 judges 与 goal checker | 显示账户额度，不是美元账单 | 产品及图形**已核实**；大规模真实运行效果**未被演示图证明** | 借鉴 Council、独立目标检查和子树聚合，不抄无限扇出 |
| **AgentHub** | 多个同名产品；详见 §5 | nicechencs / MUHUIX 偏安装、技能、用量、记忆和连接管理；jamesrochabrun 有 Claude/Codex 并行编排 | 三个候选都有不同粒度的用量/成本能力 | 候选产品**已核实**；评论具体所指**查不到唯一答案** | 能力探测与统一管理值得抄；不能把“多 agent 管理”误写成“协同执行” |
| **Codeg** | 多 agent coding workspace；桌面、server/Docker、移动端；[仓库](https://github.com/spacering-net/codeg) · [文档](https://docs.codeg.app) · [Releases](https://github.com/spacering-net/codeg/releases) | lead 通过 `@` 或工具委派；并行 fan-out、嵌套 sub-team、完整子会话；To-dos 独立 worktree + review | **有**；token、缓存、项目/agent/模型维度及 API 列表价估算 | **已核实** | 会话聚合续接、冷启动任务包、人工验收停点、委派深度默认值 |
| **T3 Code** | 开源 coding-agent 控制面；桌面、Web、CLI、iOS/Android；[官网](https://t3.codes) · [仓库](https://github.com/pingdotgg/t3code) · [下载](https://t3.codes/download) | T3 delegated + provider-native subagents；父子线程；Labs durable workflows；活动日志与外部 MCP 控制 | **有**；API-equivalent 估算与订阅额度 | **已核实** | 权限继承、父停子停、持久 workflow、分级 MCP 授权 |
| **Antigravity** | Google App / CLI / IDE / SDK；[下载](https://antigravity.google/download/) · [文档](https://antigravity.google/docs/getting-started?tab=cli) | subagents、Swarm、Teamwork、独立验证角色、Artifacts；既可作 harness 也可作 worker | 有 usage/credits；本文不据此声称统一跨 agent 账单 | **已核实** | 补 headless NDJSON + JSON Schema 适配，MCP 与 ACP 不混写 |
| **DSH** | DeepSeek Harness，插件化 harness，Developer Preview；[仓库](https://github.com/deepseek-ai/deepseek-harness) · [npm](https://www.npmjs.com/package/@deepseek-ai/dsh) | 可委派、可选 Agent Teams、持久 Session JSONL、工具事件；Web / headless / ACP / SDK | 未核实统一成本面板 | **已核实**；版本兼容性风险仍在 | 现有 headless adapter 路径正确；锁版本并做契约冒烟 |

## 2. OpenBot：费用面板已坐实，金额不是实际扣费

### 是什么、是否上线

高置信目标是 **Nightly Labs OpenBot**，不是 CopilotKit 的同名 OpenBot。判断依据不是单纯重名，而是前者确有中文“费用”面板、USD 估算、按助手/模型/日期/技能拆分和两位小数格式。

- 官网称 “Run a team of AI agents on your computer”；支持 Codex、Claude、Grok、OpenCode、Gemini、Kimi 等，每个 agent 有独立 workspace 和 conversation。
- 已提供 macOS、Windows、Linux AppImage，官方文档另有 self-hosted server、Docker 和移动端入口。
- [v0.84.0 Release](https://github.com/nightly-labs/openbot/releases/tag/v0.84.0) 于 2026-12-04 发布，证明“已上线、可下载”。
- 许可证是 **PolyForm Noncommercial 1.0.0**，应称 source-available；商业使用限制不能直接写成“MIT/OSI 开源”。

官方证据：[README](https://github.com/nightly-labs/openbot#readme)、[安装说明](https://github.com/nightly-labs/openbot#install)。

### 协同、任务树与记录

官方明确支持：

- 持久 agent、独立会话与工作区；
- FIFO 队列、暂停/恢复/取消、崩溃后持久化；
- agent-to-agent 消息、回复、文件传输；
- 共享桌面频道：**一个 task owner + 显式委派 + shared history**，并有 Stop / Resume / Reassign / Archive / Restore。

本轮**未找到足够官方证据**把它进一步描述为“自动 commander-worker 拆解”或“依赖任务树”。“共享频道”与“小组”吻合，但不能从截图推出自动编排拓扑。

共享历史、诊断导出和服务器审计界面属于可检查记录；不直接等同合规级不可篡改审计。

### 成本面板的准确口径

官方中文语言文件直接包含：

- `usage.metric.cost = 费用`；
- `usage.costEstimate = API 估算 · USD`；
- `usage.dailyCost = 每日费用`；
- `usage.column.costUsd = 费用 · USD`。

更关键的是官方说明：**按 API 等价价格计算的 token 费用属于估算，不是订阅扣费；工具与媒体单独费用未计入，未知价格和缺失用量会显示不可用，总额可能偏低。**

证据：[中文 usage 文案](https://github.com/nightly-labs/openbot/blob/main/packages/i18n/src/messages/zh/usage.ts)、[用量面板](https://github.com/nightly-labs/openbot/blob/main/src/renderer/src/features/usage/AgentUsagePanel.tsx)。因此截图 `US$74.21` 的显示形式合理，但该具体数值及其对应真实支出仍**未验证**。

### 与 Stratix 的差异

**值得借鉴：**

1. 用量事实按项目、agent、模型、任务/技能、日期聚合，同时展示 input/output/cache 与数据缺失覆盖率。
2. “估算金额”“供应商余额”“订阅额度”“真实账单”分栏，不用一个 `$` 混为一谈。
3. 共享频道保留 owner、委派、改派与恢复记录，降低“到底谁负责”的理解成本。

**Stratix 更聚焦、但不能称全面更强：**现有 worktree 隔离、worker 不暴露 push/merge、共享超时预算、幂等派单、独立 reviewer 与活跃副驾合并确认，治理路径更清晰；见 [MISSION-GOVERNANCE.md](MISSION-GOVERNANCE.md)。OpenBot 在持久队友、移动/服务器和成熟用量报表上更完整。

**安全反例：**OpenBot README 明确警告首次同意后 agent 以 `danger-full-access`、`approvalPolicy: never` 运行。Stratix 不应为“配置省事”复制这一默认，应把低风险模板与高风险显式授权分开。

## 3. Orca：结构化 Run/Task/Dispatch 很接近工程编排，但仍是 Experimental

### 是什么、是否上线

Orca 是 Stably AI 的 Agent IDE / 多 agent 运行环境，MIT，可复用已有 Claude Code、Codex、Grok、Antigravity、DSH 等本地 agent。

- [官方仓库](https://github.com/stablyai/orca)与[下载页](https://orca.dev/download)可核实 macOS、Windows、Linux 与移动 companion。
- [v1.4.290 Release](https://github.com/stablyai/orca/releases/tag/v1.4.290) 于 2026-12-04 发布。
- 远程 Orca Server、SSH worktree、移动审批、diff/PR、CLI 自动化均有官方文档，通用 IDE 面比 Stratix 更宽。

### 指挥者—工人、小组、任务树与攻关记录

[Orchestration 官方文档](https://orca.dev/docs/cli/orchestration)定义：

| 概念 | 实际职责 |
|---|---|
| Run | 持久命名空间与 coordinator inbox |
| Task | 带 spec、依赖、状态的工作项；支持 DAG |
| Dispatch | Task 在某个 terminal 上的一次执行尝试，拥有 worker_done / heartbeat 生命周期权威 |
| Message | status、dispatch、worker_done、escalation、question、heartbeat 等可 ack 邮件 |
| Decision gate | coordinator 拥有、阻断任务直到记录决策的问题 |

worker 可用 `--agent`、`--model`、`--effort`，可继续启动 helper workers；支持 `@all`、`@idle`、`@claude`、`@codex` 等组地址。`worker-read`、`worker-stop`、`worker-release`、`worker-retain` 把“读结果、停止、回收、保留调试现场”分开，值得直接借鉴。

Run/Task/Dispatch、消息、问题、心跳和 gate 构成接近“攻关记录”的过程链；另有 [Agents feed](https://orca.dev/docs/activity) 与 [Session History](https://orca.dev/docs/agents/session-history)。但“审计”若指合规不可抵赖日志，本轮证据不足。

**限制：**文档把 Orchestration 标为 **Experimental**，旧 `orca orchestration run` 等命令已退役，应按现行 `run-create + task-create + worker-start` 路径理解，不能把全部能力写成稳定 GA。

截图中的 `GPT-6.2-Sol`、`GPT-6.2-Astra`、`GPT-6.1 Terra` 未在本轮官方资料中确认为固定内置小组；它们只能保留为截图成员标签。

### 成本与 MCP 边界

[Usage & rate-limit tracking](https://orca.dev/docs/agents/usage-tracking)可显示限额窗口、重置时间、部分供应商 credit/balance，以及 Stats 中部分模型的估算成本。官方明确本地价格表不是供应商实时账单，未定价模型会被排除；这与 Stratix 需要的“数据完整性”口径一致。

“让 agent 调用 Orca 的 MCP”有两种含义：

1. **Orca 内 agent 消费 MCP Server**：官方支持，见 [Skills registry & MCP](https://orca.dev/docs/cli/skills)。
2. **外部 agent 通过 MCP 控制 Orca**：有第三方 [BuildContext/orca-mcp](https://github.com/BuildContext/orca-mcp)，其 README 自称 community stopgap，提供 `dispatch → await → release`。本轮未找到官方原生 `orca mcp` Server 文档，不能写成官方已上线能力。

### 与 Stratix 的差异

**值得借鉴：**Dispatch 与 Task 分 id、消息重放到 ack、完成与释放分离、显式 decision gate、保留 worker 现场，以及把组寻址和跨 worktree feed 做成一等概念。

**Stratix 已有且更聚焦：**独立 reviewer 与实现者分离、worker 无 merge 权限、活跃副驾确认合并、弱模型评估和 RTS/Atlas 项目视图。Orca 在 DAG、远程运行时、移动、IDE 与 CLI 完整性上更成熟；Stratix 不应以“也有任务列表”自称整体领先。

## 4. Ensemble：巨型图已找到，但官方叫 network/brain view，且含演示数据

### 是什么、是否上线

高置信目标是 [Kerim-Sabic/ensemble](https://github.com/Kerim-Sabic/ensemble)：免费、MIT 的桌面应用，把已有 Claude / ChatGPT 账户组成团队。

- [v4.1.0 Release](https://github.com/Kerim-Sabic/ensemble/releases/tag/v4.1.0) 提供 Windows 与 macOS 安装包。
- Windows 10/11 是主要平台；macOS 被作者标为 “new, lightly tested”。
- 安装包当时仍未签名，下载可用不等于分发与签名已经成熟。

### 指挥者—工人与巨型扇出

官方 README 明确：

- lead 拆任务、写 brief、检查结果；agents 可继续启动 helpers；
- builder、critic、tester、fact-checker、judge 可分布在不同账户/模型；
- Ultra 最多 20 个额外 agents；Go crazy 无固定 agent 数，普通聊天两层、Ultra 三层、Go crazy 最深八层；
- 官方截图描述包括 lead、8 scouts、4 builders 及其 critics/testers、三层 fact-checker 和 judges；brain-view 示例有 33 agents、四层。

这与“巨型任务树扇出”截图高度吻合。**准确名称是实时 agent/hand-off network 或 brain view**；本轮没有足够证据把它称为带依赖与汇流语义的 task DAG。

关键证据：[README 顶部与 network 图](https://github.com/Kerim-Sabic/ensemble#readme)、[network-active.png](https://github.com/Kerim-Sabic/ensemble/blob/main/docs/screenshots/network-active.png)。

**演示限制：**官方明确说部分图使用随应用提供的 scripted demo team，另一些规模图使用 made-up agents/tasks。因此图片证明 UI 和编排概念，**不能证明真实模型已成功完成同等规模任务**。

### 小组、成本与过程记录

- Go crazy 按 research / building / judging / memory 划分区域，每区有 lead 和团队；区域显示工作 agent 数，属于大扇出下的聚合视图。
- Council 让每个模型独立回答，lead 比较；独立 judges 没参与实现，goal checker 读取实际运行记录并把缺失项退回 lead。
- Mission Control 显示账户 session/weekly/top-model allowance，不是美元成本面板。
- 无人值守运行有权限限制和“决策记录被事后修改会显示”的说明；可称可检查记录，严格合规审计仍需另证。

### 与 Stratix 的差异

**值得借鉴：**

1. **Council → 比较合成 → 独立 judge**：与 [USER-RESEARCH.md](USER-RESEARCH.md) 的“双轨方案 + 异议记录”直接吻合，可落成方案阶段的第二意见与采纳/未采纳理由。
2. **Fresh goal checker**：每轮由未参与实现者读取真实运行记录，不只听 lead 自述。
3. **区域聚合与 lead 接管**：大团队只看区域汇总；额度耗尽时带摘要接管，而不是整树失败。

**Stratix 更聚焦：**工程任务的 worktree、交付条件、独立 reviewer、合并权威和弱模型基准更明确。Ensemble 的通用回答、视觉网络和多账户接管更突出，但“扇出数量”不是 Stratix 应追逐的指标。

**不抄：**不固定上限的 Go crazy。沿用现有约束：默认拆 **2–6** 个子任务，更多需副驾显式批准；先补子树预算、整支取消、失败阻断与批量复核，再考虑扩大扇出。

## 5. AgentHub：相关搜索词无法唯一消歧

“agenthub”只是抖音相关搜索词，没有产品图标或链接。本轮至少核实到以下三个相关对象：

| 候选 | 已核实产品与下载 | 协同能力 | 成本 / MCP / 记录 | 判断 |
|---|---|---|---|---|
| [nicechencs/AgentHub](https://github.com/nicechencs/AgentHub) · [官网](https://agenthub.qooo.io/) · [Releases](https://github.com/nicechencs/AgentHub/releases) | Tauri + React + Rust，Windows/macOS/Linux；GUI + `agenthub` CLI；管理 Claude、Codex、Kimi、Grok、Pi、WorkBuddy、ZCode、DSH、Kiro、Cursor | 统一安装、连接、Skills、项目、会话和 Chat；**未核实 leader-worker、任务树或自动小组** | 本地日志用量与成本估算；MCP 当前只读扫描，官方明确不能安装/写入 | 与“三者统一管理”很相关，但不是现成协同编排器 |
| [MUHUIX/AgentHub](https://github.com/MUHUIX/AgentHub) · [v2.7.0](https://github.com/MUHUIX/AgentHub/releases/tag/v2.7.0) | Windows 桌面 + Docker；技能、用量、额度、记忆、提示词、转发六模块 | **未核实指挥者—工人或任务树**；共享记忆不等于任务协同 | 23 源 token/费用、CSV、同步日志；Markdown 记忆经 MCP 注入；本地 OpenAI/Anthropic 兼容网关 | 名字和三者数据源吻合，但不能回答“自动协同执行” |
| [jamesrochabrun/AgentHub](https://github.com/jamesrochabrun/AgentHub) · [v2.16.0](https://github.com/jamesrochabrun/AgentHub/releases/tag/v2.16.0) | macOS 签名、公证应用 | Claude/Codex 多会话、worktree、Smart mode AI-planned orchestration | token/成本/活动统计；读取 Claude/Codex MCP 配置 | 有真编排，但未见 Antigravity/DSH，和原帖三者名单不吻合 |

其他同名项目还存在，进一步说明不能“搜到一个就定案”。证据等级：**候选产品已核实；评论所指未验证。**

### 与 Stratix 的差异

**值得借鉴：**

- nicechencs 的 `doctor / env / agent / provider / account / skill / usage / backup / run / config` CLI 与 GUI 共用 core，以及明确展示每家能力边界；
- MUHUIX 的 MCP 接入三级校验：“配置存在 → bridge 能拉起并列工具 → agent 真的调用过”，比“写入成功”更接近真实验收；
- jamesrochabrun 的 Smart mode 说明用户对“一句话自动编队”确实有需求，但 provider 范围必须如实显示。

**Stratix 更聚焦：**以上前两者主要是管理中台，并不具备 Stratix 的任务合同、worktree 交付、独立复核与合并门。AgentHub 的用量、技能、记忆管理值得吸收，但账号池/反代不应成为 Stratix 的合规默认路径。

## 6. Codeg：原帖三者协同的最直接现成方案

### 是什么、是否上线

[Codeg](https://github.com/spacering-net/codeg) 是 Apache-2.0 的多 agent coding workspace，官方文档与 [v0.51.1 Release](https://github.com/spacering-net/codeg/releases/tag/v0.51.1) 可核实其已上线。提供 macOS、Windows、Linux、self-hosted server / Docker，文档另列 iOS、Android 与聊天渠道。

[Supported Agents](https://docs.codeg.app/guide/supported-agents)列出 20 个内置 agent与任意 ACP agent；Codex、Google Antigravity、DeepSeek Harness 均在内。

### 指挥者—工人、小组与任务记录

[Multi-Agent Collaboration](https://docs.codeg.app/guide/multi-agent)明确：当前 lead 把自包含子任务交给另一个 agent，worker 是独立实时 session，非阻塞执行，lead 可并行 fan-out 并收集结果。

- `@` mention 是最可靠的显式委派方式；也可由 lead 自行调用工具。
- 17 个内置 agent 可发起委派，**Codex、Antigravity、DSH 都在名单**；全部 20 个可作为 worker。
- `Maximum delegation depth` 默认 **1**，最高 8；提高后 worker 可继续组 sub-team。
- 子会话可递归展开，lead activity timeline 保存目标、状态和结果，worker 有完整 transcript。
- 委派能力经 `codeg-mcp` companion + ACP 注入；哪些 agent 不能 lead 及原因会显示，避免“看起来支持、实际没工具”。

普通委派 worker **默认共享 lead 工作目录，不自动获得独立 worktree**。需要隔离时应显式分配 worktree，或使用 [To-dos](https://docs.codeg.app/guide/tasks)：每任务独立 worktree/branch，固定状态链，完成后必须进入 review，默认不会自行合并。

这套“嵌套子会话”不是 Orca 那种显式依赖 DAG，不能混称。

### 成本、会话聚合与 MCP

[Token Usage](https://docs.codeg.app/guide/token-usage)读取 agent 自己记录的 token，按 folder / agent / model / session 统计，含缓存与趋势；美元金额按 models.dev **API 列表价估算**，不是订阅账单，缺价部分必须显示覆盖比例。

[Conversation Aggregation](https://docs.codeg.app/guide/aggregation)尤其值得重视：按需扫描本机各 agent 的历史会话，搜索、导入、续接原 agent；也可 `@` 引用另一 agent 的历史摘要，给当前 agent 做跨产品交接。它不是把全文盲目复制，而是提供紧凑、只读的近期视图。

[MCP Servers](https://docs.codeg.app/guide/mcp)可统一查看和编辑各 agent 的 stdio / HTTP / SSE 配置，写入前预览变更；MCP 工具仍由 agent 调用，Codeg 是管理和协同层。

### 与 Stratix 的差异

**值得借鉴：**

1. 本机历史会话发现、导入、原 agent 续接与跨 agent 摘要引用，显著降低“迁移到 Stratix 就丢历史”的阻力。
2. worker 冷启动，lead 必须写完整任务包；委派立即返回 task handle，之后显式收集，不把“已接收”当“已完成”。
3. 默认委派深度 1、To-do 默认每目录并发 2、完成必须过 review，属于克制且可解释的默认。
4. 对每家 adapter 做安装、登录、协议、MCP 兼容性预检，并把“不能 lead / 只能 worker”的原因对人可见。

**Stratix 已有且更聚焦：**Codeg 的 review 停点与 Stratix G3/G4 同向；Stratix 进一步强调结果信封、真实测试、独立 reviewer、worker 无 merge 权限和副驾确认。Codeg 在 adapter 数量、历史聚合、移动/渠道与用量报表上明显更成熟。Stratix 的 allowedPaths / G2 越界校验仍是“要补”，不能提前写成已有优势。

## 7. T3 Code：控制面与外部 MCP 授权值得重点拆解

### 是什么、是否上线

[T3 Code](https://github.com/pingdotgg/t3code) 是 MIT 的 coding-agent 控制面，官网为 [t3.codes](https://t3.codes)，可下载桌面端、运行 `t3` CLI/Web server，并有 iOS/Android。[v0.1.13 稳定 Release](https://github.com/pingdotgg/t3code/releases/tag/v0.1.13)可核实其已上线。

它复用用户已经登录的 agent，不转售 token；内置 Codex、Claude、Antigravity 等，并支持 ACP Registry 和本地 ACP 命令。

### 多 agent、任务树与记录

[Subagents and delegation](https://github.com/pingdotgg/t3code/blob/main/docs/user/subagents.md)区分：

- **T3-delegated**：通过 `delegate_task` 指定另一 provider/model、独立 worktree，甚至 linked machine；子线程可交互。
- **Provider-native**：Claude、Codex、Antigravity 等自己创建的 subagent，通常只读展示，审批向父线程冒泡。

停止父线程会同时停止 delegated subagents；子 agent 权限不能超过父线程。父子线程与 Agents 时间线提供嵌套活动记录，但本轮不把它称为完整依赖任务树。

[Workflows](https://github.com/pingdotgg/t3code/blob/main/docs/user/workflows.md)（Labs）则提供 durable TypeScript 工作流：串联 agent、代码步骤、schedule、webhook、issue/PR trigger 和人工审批；每步 checkpoint、服务重启续跑、启动幂等 key、并发池、问题/回答记录和取消。它比单纯“树状动画”更接近 Stratix 需要的可靠编排。

[Activity log](https://github.com/pingdotgg/t3code/blob/main/docs/user/activity-log.md)记录 shell、编辑、搜索、工具输入/状态/exit code/output、diff、审批、问题与错误。

### 三者协同、成本与 MCP

Codex 和 Antigravity 是内置 provider；DSH 未列为内置，但 [ACP providers](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-acp.md)直接以 `dsh --profile acp` 为自定义 ACP 示例。因此组合路径存在，实际委派仍需做小规模兼容性实测。

[Usage and limits](https://github.com/pingdotgg/t3code/blob/main/docs/user/usage.md)聚合 token、缓存、API-equivalent 估算和订阅额度，仍不是实际订阅账单。

[Outside agents](https://github.com/pingdotgg/t3code/blob/main/docs/user/outside-agents.md)是本轮最值得 Stratix 对照的 MCP 设计之一：

- T3 自身作为 MCP Server，外部 Claude Code、Codex、ChatGPT 可读取项目/线程、启动和消息线程、等待结果、订阅事件；
- 授权分 **Read only / Supervised / Full access**；
- sign-in 有 30 天期限，可撤销；
- 本机另有 `t3 thread start/send/show/list --wait --json`，不必为本地脚本强行走 OAuth。

### 与 Stratix 的差异

**值得借鉴：**权限只能向子级收窄、父停子停、workflow checkpoint 与幂等启动、外部 MCP 分级授权和过期撤销、同一工具面同时服务 GUI/CLI/外部 agent。

**Stratix 更聚焦：**单机项目地图与 Atlas、任务治理和弱模型托底是差异点；T3 Code 在跨设备、跨机器、通用 Git/PR、provider 覆盖、durable workflow 和外部控制面上更成熟。Stratix 应先复用自身 MCP/REST/WS 与任务事实源，不另造一套平行 workflow 数据库。

## 8. Antigravity 与 DSH：到底能不能被另一个 agent 指挥

### 可编程调用对照

| 产品 | 本地 CLI / 结构化输出 | MCP | ACP / SDK / API | 协同与记录 | 结论 |
|---|---|---|---|---|---|
| **Antigravity (`agy`)** | `agy -p "task"`；`--output-format text/json/stream-json`；NDJSON 工具事件与 usage；`--json-schema`；`--continue` / `--conversation <id>`；stdin stream-json 可持续多轮 | **Client**：stdio、Streamable HTTP；`agy mcp` / 配置管理。未核实把 agent 自身暴露为 MCP Server | `agy acp` 是 **ACP Server**；本地 Python SDK `google-antigravity`；云端另有 Gemini Interactions API，不能与本机控制混写 | subagents、Swarm、Teamwork、独立验证角色、Artifacts、截图/录制/walkthrough | **可指挥性高**。Stratix 首选 headless stream-json，持续控制再评估 ACP |
| **DSH (`dsh`)** | `dsh --profile headless "task"`；`--json` NDJSON；`--session-id` 续接；stdin；权限与 add-dir 参数 | **Client 插件**：`@deepseek-ai/dsh-mcp-client`，stdio、Streamable HTTP；默认无 server。未核实 DSH agent 自身 MCP Server | `dsh --profile acp`；`sdk` / `sdk-minimal` 为 SDK JSON-RPC stdio；Python SDK | Web 可 delegate/plan；标准 sdk 可启用 Agent Teams；Session JSONL 与工具事件 | **可指挥性高但版本漂移大**。沿用 headless adapter，锁版本做契约测试 |

### Antigravity 证据与接入建议

- [Headless mode](https://antigravity.google/docs/cli/headless/)：官方明确面向脚本和 CI，stdout 与诊断 stderr 分离；JSON 信封含 `conversation_id/status/response/error/usage/num_turns`，也支持最终答案 JSON Schema。需先交互登录并复用缓存凭据。
- [ACP](https://antigravity.google/docs/cli/acp/)：`agy acp` 通过 stdin/stdout JSON-RPC 给编辑器等 ACP client 使用，**不是 MCP**。
- [MCP](https://antigravity.google/docs/mcp/)：官方语义是 Antigravity 连接外部 MCP Server；支持工具与 MCP Apps。
- [Python SDK](https://antigravity.google/docs/sdk/overview/)：本地 runtime 管工具、会话、安全策略、hooks、持久化和 subagents。
- [云端 Antigravity Agent](https://ai.google.dev/gemini-api/docs/antigravity-agent)：由 Gemini Interactions API 托管，和本机 `agy` 是不同控制面。

**对 Stratix：**新增 adapter 时先采固定版本的真实 NDJSON 样例，保留 conversation id、usage、工具事件和最终结构化结果；不要仅因“支持 MCP”就错误地写一个 `agy mcp serve` 假设。

### DSH 证据与接入建议

- [官方仓库](https://github.com/deepseek-ai/deepseek-harness)明确 MIT、everything-is-a-plugin、**Developer Preview 必有兼容性破坏变更**。
- 本机只读帮助核验到 `dsh 0.2.2-rc.5`：`headless --json --session-id --permission-mode --approval-policy --add-dir`；`acp` 帮助明确 “Serve automation clients over Agent Client Protocol stdio”。未登录、未执行模型任务。
- [CLI 文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/README.md)确认 web/headless/acp/sdk/sdk-minimal profile；[Python SDK](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/python-sdk.md)确认 JSON-RPC stdio 与持久会话。
- [MCP client](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md)确认消费外部 MCP tools/resources，默认不启用 server。
- [架构文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md)确认 Session log、工具管线、Agent Teams 与插件能力面。

**对 Stratix：**[AGENT-MATRIX.md](AGENT-MATRIX.md)与 [DSH-INTEGRATION-PLAN.md](DSH-INTEGRATION-PLAN.md)选择的 `headless --json` worker 路线仍成立。主要风险不是“能不能调用”，而是 preview 版本漂移；应锁定已验证版本、保存真实事件样例，并在升级时跑契约冒烟。

### 对原帖问题的直接回答

- **想少搭建、尽快三者互派：**优先实试 Codeg；三者都是内置且官方列为可 lead / 可 worker。
- **想远程、手机和外部 MCP 控制：**评估 T3 Code，DSH 走自定义 ACP，先验证委派兼容性。
- **想用 Stratix 做主控：**让 Gemini/Claude 等副驾只挂 Stratix MCP；Stratix 再把任务通过现有 CLI transport 分派给 Codex、`agy` headless、`dsh` headless，统一回收 run receipt、结果信封、验证与审计。**不是让 Gemini 找一个不存在的“agy/dsh MCP Server”。**

## 9. 对 Stratix 最值得借鉴的三件事

### 1. 做“统一明白账”，但严格分开四种数字

**来源：**OpenBot、Codeg、T3 Code、Orca、AgentHub。

落地为一个按 **项目 / agent / 模型 / mission / task / 日期** 筛选的用量视图：

- token：input、output、cache write、cache read；
- **API 等价估算**：标明价格源、未定价与缺失用量覆盖率；
- **订阅额度与重置时间**：和美元估算分开；
- **真实账单**：只有供应商提供时才显示，绝不从 token 推算后冒称扣款。

再与现有 budget/timeout 合并：每个任务同时看到“上限、已消耗、剩余、哪次 dispatch 花掉的”。OpenBot 的“数据不完整时总额可能偏低”应成为 Stratix 的硬性口径，而不是小字脚注。

### 2. 把“攻关记录”落成可复核证据链，并加入方案双轨

**来源：**Orca 的 Run/Task/Dispatch/message/gate，Ensemble 的 Council/judges/goal checker，Codeg 的完整子会话。

落到 Stratix 现有任务事实源：

- `Task` 与每次 `Dispatch` 分 id；保留接收、心跳、工具事件、结果、ack、释放/重试；
- 每个 reviewer / gate 记录**谁基于什么证据、接受了什么、拒绝了什么、为什么**；
- 方案阶段支持两个模型独立出方案，副驾逐项合成并留下采纳/未采纳理由；
- 由未参与实现的 checker 读取真实测试/diff/线上核验证据，防止“主控自称完成”。

这比单纯增加一张漂亮网络图更有价值，也直接承接 [USER-RESEARCH.md](USER-RESEARCH.md) 和 [MISSION-GOVERNANCE.md](MISSION-GOVERNANCE.md)。

### 3. 把接入与持续控制做成“低配置但不假装万能”的产品能力

**来源：**Codeg 的历史聚合/能力预检，T3 Code 的分级 MCP 授权与 durable workflow，Antigravity/DSH 的 headless/ACP 契约。

具体动作：

1. 扫描本机 agent、已有登录和历史会话；显示**可 lead / 仅 worker / 只能本地跑 / 支持何种结构化输出 / 不能接入的原因**。
2. 支持导入并续接原 CLI 会话；跨 agent 交接默认给有界摘要，不静默复制全部隐私上下文。
3. 对副驾和外部 agent 使用同一 Stratix MCP 工具面，授权分只读、受监督、完全访问，支持过期与撤销；所有派单返回 receipt，完成另查同一 run/task id。
4. 持久 workflow 复用现有 mission/task store，逐步 checkpoint、幂等启动、父停子停、子级权限不扩大，不另建一套结果数据库。

“配置省事”应来自发现、复用和清晰降级，而不是默认 `danger-full-access` 或隐藏协议不兼容。

## 10. 明确不优先抄

- **不为显得能并行而做巨型扇出。** 先能预算、取消、复核、集成，再谈规模；默认 2–6 个子任务的约束保留。
- **不抄危险默认权限。** 首次同意后永久 full-access 虽省事，却与 Stratix 的权限和审计基线冲突。
- **不把账号池、反代、多开当核心卖点。** 只走正规 OAuth/Key，并显式提示平台条款风险。
- **不先追手机、远程、无限画布等外围功能。** 这些竞品已经很强；Stratix 当前更应补齐成本、证据链、接入可靠性和弱模型托底。
- **不把“MCP 支持”当一句勾选项。** 必须写清 Client/Server、stdio/HTTP、协议版本、工具范围、授权，以及 ACP/SDK 与 MCP 的区别。

---

### 证据边界汇总

- 已核实的是官方公开产品、文档、Release 与部分本机 CLI 契约；本轮没有逐一安装并对所有产品发起真实模型任务。
- OpenBot 截图的具体 `US$74.21`、Orca 截图的三个成员名、AgentHub 的唯一所指仍未验证。
- Ensemble 的官方演示图不能作为真实大规模运行成功率证据。
- 本文对 Stratix 的“已有/要补”按 [MISSION-GOVERNANCE.md](MISSION-GOVERNANCE.md)等仓库记录区分；设计方案不写成已上线功能。

## 追加调研（2026-12-19）：herdr —— 定位最接近、量级最大的竞品

> 触发：owner 发现（2026-12-19）。调研：GitHub 检索 + 主仓 README/官网文档结构核读，未实测安装。
> 证据等级：**已核实**（README、官网 herdr.dev、仓库、生态仓库均可公开核验）；端到端未实测。

### 产品身份

**herdr**（[herdrdev/herdr](https://github.com/herdrdev/herdr)）★55,879 · Rust · Apache-2.0 · [herdr.dev](https://herdr.dev)（有[简体中文 README](https://github.com/herdrdev/herdr/blob/main/README.zh-CN.md)）。口号：**"the runtime your coding agents live on"**——coding agent 的终端运行时。Homebrew + curl 一键装 + Windows beta，单 Rust 二进制、无 Electron。

### 它做什么（README 已核实能力）

- **detach 不停活**：关客户端/断 SSH 后台 server 继续跑，重启后恢复布局与受支持的 agent 会话
- **多机一窗**：本地 + SSH 机器聚合一份 agent list，独立重连
- **状态三态**：每 pane 标 working / blocked / idle——"never hunt for the stuck one"，agent 停下要人时明确告诉你
- **agent-native**：agent 经 CLI + socket API 驱动 herdr：可 spawn pane、互发 prompt、**等对方真 blocked 才继续**
- **不包装不替换**：claude code / codex / cursor / opencode / grok 照跑，herdr 只拥有它们的终端
- tmux 键位与鼠标双一等、插件市场

### 生态（成熟度信号）

herdr-app 桌面端 ★4.2k · herdr-core ★1.3k；第三方：reviewr（终端审 diff 回评 ★1.1k）、herdr-annotate（★844）、herdrm（macOS 控制台 ★796）、herdr-remote（菜单栏/手机/Telegram 驱动 ★461）、shepherdr（跨机器多 agent ★1.2k）。主仓 push 停在 12-05，生态仓 12-16~19 仍日更。

### 与 Stratix 的关系：层不同，伞有重叠

| 维度 | herdr（终端运行时层） | Stratix（编排层） |
|---|---|---|
| 管的对象 | pane / 终端会话 | mission / 任务 / 交付 |
| 统一状态 | ✅ agent list + 三态标注 | ✅ 看板（重叠面） |
| agent 驱动 agent | ✅ socket API 互发 prompt（轻量端重叠） | ✅ 指挥官编排 + 派单语义 |
| 任务拆解/角色派单/LRA 认领锁 | ❌ | ✅ |
| 隔离 worktree / 写范围合同 / 交付门禁 | ❌ | ✅ |
| 跨模型池调度 / 审批门 / 执行回收治理 | ❌ | ✅ |
| 跨机器 / 移动驱动 | ✅ | 部分（飞书 DM 承担） |

**威胁评估**：对推广叙事 L1「统一接入/可见性」层威胁**高**（55k 星信用 + 一键安装 + 中文文档，会把「统一看住所有 agent」的伞先撑走）；L2「指挥官编排」威胁**中**（有 agent 互发 primitives，无 mission/派单/验收语义）。herdr 的 blocked 检测证明「失联必达/状态保真」是这一类的桌面级基本功——我们刚立的失联必达单（mission_1797644469925_20）价值被竞品反向确认。

### 对 Stratix 的动作建议

1. **防杠口径立刻加一行**（README/落地页/评估稿 §2.4）：「herdr 是终端运行时，管 pane 与会话；Stratix 是编排服务，管任务与验收——层级不同，可叠加使用（Stratix 派出的任务跑在 herdr 的 pane 里）」。
2. 两个 README PR（#219/#220）**合并前**补「vs herdr」两行——55k 星产品必然会被用户拿来问。
3. 推广时序不变；L1 层物料措辞避免与 herdr 正面撞词（少用「统一看住」，多用「派活-验收-回收」语义）。
4. 第 6 期需求监测把 herdr 纳入常规跟踪（发版/生态动向）。
