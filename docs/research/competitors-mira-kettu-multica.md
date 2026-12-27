# 竞品补调研：Mira / Kettu / Multica

> 调研：寻迹，2026-12-27 23:0x。owner 指定补研三家。检索源：官方文档/GitHub/评测文（快照 2026-12-27）。
> 纪律提醒：本文仅供内部，对外物料不提竞品（USER.md 推广边界）。

## 总览对比

| | Mira | Kettu | Multica |
|---|---|---|---|
| 定位 | 个人 AI 助理（研究编排向） | **多编码 Agent 桌面工作台** | **Agent 团队任务协作平台**（issue-driven） |
| 形态 | CLI + 桌面 UI + 网关 + 自托管 | Electron 桌面应用（macOS/Win/Linux）+ 移动端/网页 | Go CLI + 云 workspace + 本地 daemon + web 看板 |
| 开源 | 文档公开（mira-intelligence.github.io，中文文档） | AGPL-3.0（github zxgnobody1230/Kettu） | 开源（multica-ai/multica，**61k stars**，v0.17.1 活跃） |
| 热度 | 小众/新 | 2026-12 起社交曝光 | **61k★，FARS 评分 61** |
| 与 Stratix 重叠 | 中 | **高（镜像级）** | **高（61k★ 压制级）** |

---

## 1. Mira（mira-intelligence）

**是什么**：「Personal AI Assistant」——`mira` CLI（onboard/gateway/serve/agent/research/status/channels）+ MiraUI 桌面 + docker-compose 自托管团队共享。中文文档齐全，主打科研场景（临床/影像组）。

**核心能力**：
- `mira agent`（BaseAgentLoop 轻量单请求）与 `mira research`（ResearchAgentLoop：auto-mode 多轮、agent profile engineer/research、task_plan.json 协作、automation_policy 自动停止、**跨 round token budget**）双循环；
- `mira gateway` + `mira serve`（OpenAI 兼容 API）+ `mira workflow`（WorkflowService，与模块 UI 同源）；
- **channels**：飞书/Slack/Telegram——agent 直接在工作群里响应（与我们 channels 概念完全同构）；
- 三类用法分层：桌面 UI（研究者）/ CLI（开发者/CI）/ 自托管（团队）。

**与 Stratix 对照**：
- 同构点：gateway+serve+channels+workflow+桌面/CLI 双形态——架构词汇表几乎一致；
- 差异点：场景收窄在「研究助理」（papers/实验/影像组），无 worktree/交付门禁/血统概念，无 worker 名册编排；
- 值得借鉴：**双循环拆分**（轻 agent loop vs 重研究编排 loop 的显式分离）、**跨 round token budget** 的编排内预算管理、文档的「三类典型用法」分层叙事。

## 2. Kettu（zxgnobody1230/Kettu，AGPL-3.0）

**是什么**：「多编码 Agent 桌面工作台」——**不实现任何 Agent**，把本机已装的 CLI（49 款：Claude Code/Codex/OpenCode/Pi/Cline…）包进一个 Electron 窗口；复用用户自己的订阅/账号/模型服务商，不收钱不接管密钥。本机与局域网功能免注册。

**核心能力**（与 Stratix 逐项对）：
- 并排分屏（最多 9 个）+ **自动 Git Worktree 隔离**（每会话一个）——= 我们的 worktree 隔离；
- 改动前 Diff 审批 + 风险命令标红 + 多步提问收成**选项卡片**一键点选——= 我们的审批门 + 停机提问，交互形态更成熟；
- 跨 Agent 交接/分叉/**运行中插话**——= 我们的 steer/handoff；
- **可视化工作流**：流程图编排多 Agent 流水线，节点绑定所需能力（编码/出图/评审），中间插**人工把关节点**——= 我们的 pipeline/workflow；
- **Routines** 定时巡检 + **Usage 圆环看板**（各账号套餐额度消耗、限流窗口）——= 我们的 autopilot + usage；
- **Marketplace**：插件/Skills/MCP/工作流装一次全 Agent 共用（官方已覆盖 Linear/飞书/Sentry/GitHub）；
- 移动端/iOS/Android/鸿蒙/网页端到端加密接力：多机会话聚合收件箱、看 Diff、答提问、发新任务；
- Artifacts 圈选批注/导出 Word/PPT/发布 kettu.page；内置浏览器+设备画面+计算机操控。

**威胁评级：最高**。它是「如果 Stratix 有竞品团队、颜值和移动端都很强」的那个镜像。差异点只剩：Stratix 有**任务状态机+交付门禁+血统结算**的编排纵深（Kettu 是工作台不是编排状态机），以及无 AGPL 传染问题。

**值得借鉴**：选项卡片式停机提问交互、Routines+Usage 的额度圆环、Marketplace 一次装全 Agent 共用、移动端收件箱聚合。

## 3. Multica（multica-ai/multica，61k★）

**是什么**：「把编码 Agent 当队友管理」的开源平台——issue 分配给 Agent/人/小队，Agent 领单-汇报-交评审。Go 写的服务端 + 本地 daemon + CLI + web 看板。**daemon 自动探测 PATH 上的 agent CLI（claude/codex/copilot/openclaw/opencode/kimi/gemini/pi/cursor-agent 等 20 款）**。

**核心能力**：
- Issue CRUD 分配给 Agent/人/Squad（多 Agent 协作小队）；
- **Autopilot**（cron 式自动任务）+ 聊天平台触发（Slack/Lark/DingTalk/WeCom）+ 直派；
- daemon 记录**每次工具调用带时间戳**、issue 下汇报进度、**token 用量追踪 + 评审门 + 收件箱人工决策通知**；
- 任何 Git host（GitHub/GitLab/Gitea/Forgejo）；skills library 团队知识沉淀；audit trail（谁派了什么、结果如何）；
- **Agent 也能反过来通过同一 CLI 驱动 Multica**（agent-first 设计的极致）；
- 生态已起势：agent-fleet（声明式 YAML/TOML 编排层，deps 竞速+汇报聚合）等第三方在其上生长。

**与 Stratix 对照**：
- 同构点：issue=任务、autopilot=我们的 cron、review gate=交付门禁、usage=usage、audit trail=血统、daemon 自动探测 CLI=我们的 driver 探测、**看板**=同名物；
- 差异点：Multica 是**云 workspace + 团队协作**叙事（issue 流程、多人看板），偏 SaaS；Stratix 收窄单机、纵深在状态机/门禁/血统/交付结算；
- 威胁：61k★ 的引力场 + 已把 **openclaw 列为受管 agent CLI**——OpenClaw agent 可以直接当 Multica 的 worker 被别人编排（既是威胁也是潜在生态位）；
- 值得借鉴：**agent-first CLI**（Agent 用 CLI 驱动平台本身）、audit trail 的一等公民化、issue 生命周期作为通用任务协议（第三方可编程）。

## 4. 对 Stratix 的战略含义（内部判断）

1. **Kettu 证明「工作台」形态已被做穿**：拼桌面颜值/移动端/分屏我们赢不了先发；我们的纵深必须在**编排状态机+交付门禁+血统结算**——这是三家都没有的（Kettu 无状态机、Multica 是 issue 流不是门禁状态机、Mira 无交付概念）；
2. **Multica 证明「agent-first CLI」是真需求**（61k★）——与我们刚定的 omakase「Agent 是第一用户」完全同向，参数面审计应参考其 CLI 设计；
3. **三家都在往「channels+工作流+用量看板」收敛**——这部分是 table stakes，不构成差异化；
4. **生态位机会**：Multica/agent-fleet 这类编排层在找「被编排的 agent」——OpenClaw/Stratix worker 可以作为它们生态里的一个可接入执行体存在（被编排方），与「自己做编排」不冲突，反而扩大 single-machine 叙事的触点；
5. 反哺 MCP 面设计：Multica 的 issue 生命周期协议 + agent-fleet 的声明式 YAML，正是我们 MCP/CLI 映射表的对照样本（Q9 goal 联动的参考实现）。

## 5. 来源

- Mira: mira-intelligence.github.io/docs, /docs/cli-reference；mira.pro/writing/agent-orchestration-orca-t3-code-mira（含 Orca/T3 Code 对照）；npm mira-cli-ts
- Kettu: github zxgnobody1230/Kettu；aitrack.cc/agents Kettu 条目；CSDN 评测 172307393；X @hailaobao666
- Multica: github multica-ai/multica；github Vignesh-Thangamariappan/multica；followagents.com/en/agents/multica；sendwealth.github.io Ob-wiki；github okssusucha/agent-fleet
