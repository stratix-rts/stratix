# Stratix MCP 接口设计规范（第一期工具面 + 扩展规范）

> **状态**：第一期工具面冻结（Spec v1.82）＋ §6 v2 设计章（**未实现**，见 §6 抬头）　**性质**：规范文档（不含实现代码）
> **适用范围**：Stratix 对外提供的 MCP server 及其工具面（tool surface）
> **取代**：`docs/MCP_SERVER_DESIGN.md`（v2 Zone 时代草案 —— Zone 已按 `docs/REFACTOR_PLAN_V3.md` D5 决策砍掉，其中 `stratix.list_zones` 等工具面不再成立）
> **维护责任**：见 [§5.4](#54-规范文档的维护责任)
> **版本演进**：见 [§5.5](#55-版本演进记录只加不删)（只加不删 —— 每一行变更都追加，旧行不改不删）

---

## 目录

- [0. 设计前提](#0-设计前提)：[0.1 消费者与心智模型](#01-消费者与心智模型)｜[0.2 权威依据](#02-权威依据)｜[0.3 范围与非目标](#03-范围与非目标)｜[0.4 术语](#04-术语)｜[0.5 拓扑定位](#05-拓扑定位新旧拓扑对比)
- [1. 工具设计五原则](#1-工具设计五原则)：[1.1 动词 + 资源命名，单动作工具](#11-原则一动词--资源命名单动作工具)｜[1.2 合并发生在工具内部](#12-原则二合并发生在工具内部)｜[1.3 返回 meaningful context](#13-原则三返回-meaningful-context)｜[1.4 token 效率](#14-原则四token-效率)｜[1.5 描述工程](#15-原则五描述工程)
- [2. 第一期工具面](#2-第一期工具面)：[2.0 通用约定](#20-通用约定)（[2.0.1 参数方言](#201-参数方言camelcase-硬切换)｜[2.0.2 返回投影](#202-返回投影compact-缺省--debug-全量)｜[2.0.3 双视图](#203-双视图toolslist-按调用方身份分面)）｜[2.1 world_snapshot](#21-stratix_world_snapshot)｜[2.2 task_assign](#22-stratix_task_assign)｜[2.3 taskStatus](#23-stratix_task_status)｜[2.4 task_cancel](#24-stratix_task_cancel)｜[2.5 mission_create](#25-stratix_mission_create)｜[2.6 mission_status](#26-stratix_mission_status)｜[2.7 chat_send](#27-stratix_chat_send)｜[2.8 registry](#28-stratix_registry)｜[2.9 mission_checkpoint](#29-stratix_mission_checkpoint)｜[2.10 session_list](#210-stratix_session_list)｜[2.11 session_get](#211-stratix_session_get)｜[2.12 session_interrupt](#212-stratix_session_interrupt)｜[2.13 session_resume](#213-stratix_session_resume)｜[2.14 mission_confirm](#214-stratix_mission_confirm)｜[2.15 mission_cancel](#215-stratix_mission_cancel)｜[2.16 character_create](#216-stratix_character_create)｜[2.17 character_delete](#217-stratix_character_delete)｜[2.18 character_edit](#218-stratix_character_edit)｜[2.19 driver_status](#219-stratix_driver_status)｜[2.20 driver_claim](#220-stratix_driver_claim)｜[2.21 mission_decompose](#221-stratix_mission_decompose)｜[2.22 mission_complete](#222-stratix_mission_complete)｜[2.23 context_get](#223-stratix_context_get)｜[2.24 context_append](#224-stratix_context_append)｜[2.25 context_compact](#225-stratix_context_compact)｜[2.26 dispatch_policy_get](#226-stratix_dispatch_policy_get)｜[2.27 dispatch_policy_set](#227-stratix_dispatch_policy_set)｜[2.28 label_define](#228-stratix_label_define)｜[2.29 capability_get](#229-stratix_capability_get)｜[2.30 worker_profile_set](#230-stratix_worker_profile_set)｜[2.31 task_enqueue](#231-stratix_task_enqueue)｜[2.32 task_claim](#232-stratix_task_claim)｜[2.33 task_heartbeat](#233-stratix_task_heartbeat)｜[2.34 task_complete](#234-stratix_task_complete)｜[2.35 task_fail](#235-stratix_task_fail)｜[2.36 task_question](#236-stratix_task_question)｜[2.37 review_submit](#237-stratix_review_submit)｜[2.38 goal_get](#238-stratix_goal_get)｜[2.39 goal_propose](#239-stratix_goal_propose)｜[2.40 goal_advance](#240-stratix_goal_advance)｜[2.41 program_create](#241-stratix_program_create)｜[2.42 program_get](#242-stratix_program_get)｜[2.43 program_advance](#243-stratix_program_advance)｜[2.44 task_steer](#244-stratix_task_steer)｜[2.45 mission_halt](#245-stratix_mission_halt)｜[2.46 task_approve](#246-stratix_task_approve)｜[2.47 task_reject](#247-stratix_task_reject)｜[2.48 camera_enter_overview](#248-stratix_camera_enter_overview)｜[2.49 camera_exit_overview](#249-stratix_camera_exit_overview)｜[2.50 camera_center](#250-stratix_camera_center)｜[2.51 camera_focus_unit](#251-stratix_camera_focus_unit)｜[2.52 task_result](#252-stratix_task_result)｜[2.53 task_list](#253-stratix_task_list)｜[2.54 task_wait](#254-stratix_task_wait)｜[2.55 unmerged_deliveries](#255-stratix_unmerged_deliveries)｜[2.56 mission_dualtrack](#256-stratix_mission_dualtrack)｜[2.57 dualtrack_synthesize](#257-stratix_dualtrack_synthesize)｜[2.72 mission_reopen](#272-stratix_mission_reopen)｜[2.73 reconcile_report](#273-stratix_reconcile_report)｜[2.74 team_create](#274-stratix_team_create)｜[2.76 release_drift](#276-stratix_release_drift)｜[2.77 ask_progress](#277-stratix_task_ask_progress)｜[2.78 team_bootstrap](#278-stratix_team_bootstrap)｜[2.80 team_wizard](#280-stratix_team_wizard)
- [3. 一致性铁律](#3-一致性铁律)：[3.1 投影而非新功能层](#31-投影而非新功能层)｜[3.2 状态机约束](#32-状态机约束对-mcp-同样生效)｜[3.3 不暴露的能力](#33-mcp-不暴露的能力)｜[3.4 只读与写的分界](#34-只读面与写面的分界)｜[3.5 任务工作区回收口径](#35-任务工作区回收口径)｜[3.6 编组相位语义：运营死因改道](#36-编组相位语义运营死因改道)｜[3.7 worker 侧合同修订回路](#37-worker-侧合同修订回路v184-新增--mission_1797734977554_72)
- [4. 扩展规范](#4-扩展规范)：[4.1 工具注册表架构](#41-工具注册表架构)｜[4.2 域前缀与命名位](#42-域前缀与命名位)｜[4.3 新工具上线流程](#43-新工具提案到上线的流程)｜[4.4 MCP server 接入方式](#44-mcp-server-的接入方式)｜[4.5 作用域令牌与中央 scope guard](#45-作用域令牌与中央-scope-guard)｜[4.6 端点鉴权（可选 Bearer token）](#46-端点鉴权可选-bearer-token)｜[4.7 任务契约字段增补（task-214）](#47-任务契约字段增补task-214)
- [5. 版本与演进](#5-版本与演进)：[5.1 变更原则](#51-工具面变更原则)｜[5.2 重命名与废弃](#52-重命名与废弃)｜[5.3 变更分类](#53-变更分类与流程)｜[5.4 维护责任](#54-规范文档的维护责任)｜[5.5 演进记录](#55-版本演进记录只加不删)
- [6. v2 设计章](#6-v2-设计章四条工程模式草案--未实现)（**未实现**）：[6.0 四模式总览](#60-四模式总览)｜[6.1 waterfall 工具管线](#61-waterfall-工具管线)｜[6.2 capability seam 三件套](#62-capability-seam-三件套)｜[6.3 事件日志 + 投影](#63-事件日志--投影)｜[6.4 可逆注册](#64-可逆注册)｜[6.5 交叉约束与落地顺序](#65-四模式的交叉约束与落地顺序)
- [附录](#附录-a返回信封与错误码总表)：[A 信封与错误码](#附录-a返回信封与错误码总表)｜[B description 模板](#附录-bdescription-写作模板)｜[C 评审清单](#附录-c新工具评审清单)

---

## 0. 设计前提

### 0.1 消费者与心智模型

Stratix 是本地 agent 团队指挥台：角色绑定 CLI agent（Claude Code / Codex / OpenCode / Kimi / OpenClaw …），task 派单，mission 编组。MCP server 的消费方**不是人**，而是**CLI agent harness** —— 已跑在 Claude Code / OpenCode / OpenClaw 里的模型实例。三条取向随之而来：

1. **形状对齐，不做创新**：模型后训练已熟悉 Claude Code 系工具风格（动词 + 资源、参数直白、错误自解释）。接口相似即零学习成本迁移；为"更优雅"发明新范式是负收益。
2. **模型是调用者，不是终端用户**：返回值的第一读者是模型，它要据此决定**下一步调什么**。故返回必须带"状态 + 查法"，而不是给人看的漂亮文本。
3. **上下文预算是硬约束**：任务窗口里有系统提示、人设、战场快照、工具清单。工具返回多一个字段都是乘数 → 默认摘要、展开按需。

### 0.2 权威依据

| 依据 | 我们从中取的规则 |
|------|------------------|
| MCP 官方规范（server/tools）+ 官方 server 实现惯例 | 工具以 `name` / `description` / `inputSchema` 描述，`inputSchema` 是 JSON Schema；工具执行错误用结果里的 `isError` 表达，协议/参数错误走 JSON-RPC error；分页列表结果顺序必须稳定（游标语义），否则客户端无法缓存；工具名用 `snake_case`（官方 filesystem server 的 `read_file` / `list_directory` / `move_file` 是既成事实） |
| Anthropic《Writing effective tools for agents》 | 工具粒度贴合 agent 的真实决策点；描述写清"何时用 / 何时不用"；返回给 agent 下一步所需的信息，且省 token |
| Stratix 仓库既有铁律 | 工具是 `core` 总线契约（`HudCommand` / `WorldState`）的投影，不是新功能层（§3） |
| [SERVICE-SPLIT-PLAN.md](SERVICE-SPLIT-PLAN.md) §2 / §5 铁律 1·2·6 | 真相唯一（MCP 与 service 同进程同实例，见 [§0.5](#05-拓扑定位新旧拓扑对比)）；裁决在 core（写走 `emitCommand`）；存储独占（写在本进程，其余经 API 读） |

> 本文档不逐条引用规范原文。涉及"规范要求"的表述以强度标注：**须** = 违反即打回；**宜** = 默认做法，偏离须在评审记录里说明理由。

### 0.3 范围与非目标

**范围内**：工具的命名、参数、返回、错误语义；工具与 Stratix 内部状态机的映射；扩展与演进流程。

**范围外（第一期明确不做）**：❌ MCP resources / prompts 暴露（第一期只做 tools，resources/prompts 取舍待第二期单独评审）；❌ 未开放的渲染层操作（选择集、小地图、编组槽位、主题色，见 §3.3；v1.48 起仅开放相机总览 / 对中 / 聚焦四件）；❌ 文件系统读写（agent 自带文件工具，Stratix 的磁盘不是共享工作面）；❌ 流式推送（MCP 是请求-响应模型，实时流靠轮询快照获得）。

### 0.4 术语

**域（domain）** = 命名空间与工具名前缀（`world` / `task` / `mission` / `chat` / `registry`，未来的 `zone` / `pipeline` …）；**动作（verb）** = 工具做的那个动作（取自受控词表 `list` / `get` / `create` / `assign` / `send` / `cancel` / `snapshot` …）；**资源（resource）** = 动作作用的实体（`task` / `mission` / `character` / `world`）；**受理回执** = 写操作成功后返回的"状态句"（标识 + 状态 + 下一步查法）；**通道（channel）** = 调用进来的通路（`ui` / `mcp` / `script` / `agent`，进审计用）。

**依赖解锁（dependency unlock）** = 某条编组任务的**前置任务全部进入终态**（`done` / `cancelled`）后，这条任务**变为可被确认**。解锁**不是新相位** —— 真相在相位上，判定现算即得（`isMissionUnlocked`）；"解锁"只是"允许确认"的结论，且**不自动确认**（谁来确认仍需显式动作）。**brief（任务正文契约）** = 挂在编组任务上的结构化正文（需求 / 验收标准 / 交付物 / 约束），是关于"这件事要做成什么样"的长期事实，与「派单 prompt」（派给执行者的一句话指令）分开。**检查点（checkpoint）** = 编组任务上的一条 **append-only 记账行**（这一刻发生了什么），**不改相位**，终态任务不再接受记账。

**撤掉（remove）** vs **叫停（cancel）** = 同一件事的两种收尾：**撤掉**针对**从未开工**的编组任务（`draft` / `pending`）—— 它什么都还没发生，世界态里不必留墓碑，撤掉即从战场消失（占用的单位一并释放）；**叫停**针对**已经开跑**的编组任务 —— 得有个"被叫停了"的交代，故留一条 `cancelled` 终态墓碑（历史不改写）。判据只有一份（core 的 `canRemoveMission`，§2.15）。

### 0.5 拓扑定位（新旧拓扑对比）

> **真相源**：[SERVICE-SPLIT-PLAN.md](SERVICE-SPLIT-PLAN.md)（目标拓扑 §2 + 迁移期双模式 §8）｜[WORLD-SYNC.md](WORLD-SYNC.md)（视图侧 WS 协议）

本规范说的是**工具面**（MCP tools）。工具面挂在哪儿、真相在谁身上，是拓扑问题 —— 说清楚它，工具的返回值才有确定口径。

#### 新拓扑（现行）：MCP 与 service 同进程，见真状态

```
                    ┌────────────────────────────────────────┐
                    │  Service（gateway 进程，常驻 daemon）    │
                    │  core runtime ── mission/task 状态机    │
                    │  task-service（执行环，直接 spawn CLI）   │
                    │       │                                 │
                    │       ▼                                 │
                    │  cli-transport ──► claude / kimi 子进程 │
                    │  SQLite（独占写）                        │
                    │  ┌──────────┬──────────┬──────────┐     │
                    │  │ MCP      │ REST API │ WS       │     │
                    └──┴────▲─────┴────▲─────┴────▲─────┴─────┘
                           │stdio      │HTTP      │WS (world-sync)
        ┌──────────────────┘           │          └───────────────┐
        ▼                              ▼                          ▼
  外部 MCP client               浏览器/API client          Electron 壳（可选）
  （Claude Code 等）                                        hud/world 纯视图
```

对 MCP 这一侧的三个要点：

1. **同进程同实例**：gateway 启动时**先 boot service 再挂 `/mcp` 路由**（`src/stratix-gateway/index.ts`），故 `createCoreMcpHost({ store: service.store })` 拿到的是 service 持有的那份 core store —— **工具看见的是真战场**（改造前是空 store，`units` 恒为 0）。
2. **写只有一条路**：工具的写操作一律 `emitCommand` 投给 core 状态机裁决（§3.2），MCP 不自己改 store。派单后回读状态核对结果，命令没人接管时报 `internal_error`（明说"没落地"），**绝不假装成功**。
3. **大件走 REST 不走广播**：任务全文只从 SQLite 读（§2.3），跨进程读走 `GET /api/storage/tasks/:id/output`；world-sync 的 `snapshot` 只带摘要 —— 与 §3.1「投影而非新功能层」同口径。

#### 旧拓扑（改造前 · 已退役）：MCP 与战场不同进程，看不见战场

```
┌──────────────────────── Electron 进程 ────────────────────────┐
│  ┌──────────────────────────────┐                             │
│  │  渲染进程 = 组合根            │                             │
│  │  core runtime（世界态住在渲染里）│                             │
│  │  task-service                 │                             │
│  └───────────┬──────────────────┘                             │
│              │ IPC（chat:run / chat:abort）                   │
│  ┌───────────▼──────────────────┐                             │
│  │  Electron main               │                             │
│  │  CLI spawn（唯一 spawn 点）    │                             │
│  │  SQLite 写（多进程开同一文件） │                             │
│  └──────────────────────────────┘                             │
└───────────────────────────────────────────────────────────────┘
        ▲ 关掉窗口 = 大脑停机（agent 一起死）
        │
   gateway /mcp（挂在空 store 上 → units 恒为 0，看不见战场）
```

旧拓扑的四处要害 —— 与新拓扑逐条对照：

| 维度 | 旧拓扑 | 新拓扑 |
|------|--------|--------|
| 大脑（core runtime） | 渲染进程 | **service 常驻进程** |
| 关掉 Electron | agent 一起停机 | **只丢视图，agent 照跑** |
| CLI spawn 点 | Electron main（经 IPC 中转） | **service 直接 spawn** |
| 存储 | 多进程开同一个 SQLite | **service 独占写，其余经 API 读** |
| MCP 能否见战场 | 看不见（units 恒为 0） | **同进程真态** |
| 视图数据源 | 进程内直连 core store | **WS world-sync 全量快照** |
| 客户端数量 | 一个 Electron | **多客户端（MCP / REST / WS / 多个壳）** |

> **旧路径的退役标记**（只注不删，铁律 7）：`src/electron/main.ts` 的 CLI spawn 职责段、`src/app/main/main-entry.ts` 的本地直连装配/开关段、`src/stratix-gateway/mcp/context.ts` 里已过时的跨进程拓扑说明段 —— 三处均已打 `@deprecated` 并写明迁移指引。迁移期双模式（远程 `STRATIX_REMOTE=1` / 本地回退不设）见 [SERVICE-SPLIT-PLAN.md §8](SERVICE-SPLIT-PLAN.md#8-收尾节迁移期双模式)。

---

## 1. 工具设计五原则

每条给出：**规则**（可判定）→ **正例** → **反例**。正反例全部取自 Stratix 真实场景并给出代码依据位置。

### 1.1 原则一：动词 + 资源命名，单动作工具

**规则**：① 名称形态 `stratix_<域>_<动词>_<资源>`（单域工具可省域，如 `stratix_registry`），全小写 `snake_case`；② 一个工具**只对应一个状态迁移或一个只读查询**；③ **禁止 `action` 万能参数** —— 不得出现 `action: 'create' | 'cancel' | 'status'` 这类把多动作压进一个枚举的写法；④ 允许的参数化维度是**过滤/选择**（`filters`、`includeOutput`）而非动作分支 —— 过滤器不改变状态，且各有独立 schema 描述。

**正例**：`stratix_task_assign` / `stratix_task_status` / `stratix_task_cancel` 是三个工具，因为它们对应三条互不相同的世界状态迁移：派单 → `HudCommand.task.assign`（`src/core/types.ts` 第 1133 行起，联合类型定义在第 964 行起）；取消 → `task.cancel`（第 1146 行）；查状态 → 只读 `WorldState.tasks`，未命中再回读 `character_tasks` 库行。三者的参数与边界完全不同：取消这条工具**分两段边界**（@since task_252）—— `queued` 走 core 状态机的 `cancel` 分支（`src/core/task/machine.ts` 的 `applyTaskAction`），`running` / `awaiting_approval` 走 app 层注入端口 `TaskService.stopTask`（受控停止：中止那一轮执行 → 进程树被杀 → 既有 `failed` 收尾），终态一律拒（历史不改写）—— 拆成三个工具，"取消不了"这条边界就写在 `stratix_task_cancel` 的 description 里，模型看到就知道该先 `stratix_task_status`。

**反例**：

// ❌ action 万能参数
{ "name": "stratix_task", "inputSchema": { "properties": {
    "action": { "enum": ["assign", "status", "cancel"] }, "id": { "type": "string" },
    "prompt": { "type": "string" } } } }
```

① **参数条件无法表达**：`prompt` 只在 `assign` 时必填，`id` 只在 `status`/`cancel` 时必填；JSON Schema 只能全写可选，于是 `assign` 不给 prompt 也过校验，直到运行时才报错。② **枚举猜错成本高**：模型须先猜对 `action` 字面量，猜错得到的是"非法枚举值"而不是"你少了一步"。③ **边界语义被稀释**："仅 queued 可取消"藏在某个分支里，模型读 description 读不到，只能试错。

### 1.2 原则二：合并发生在工具内部

**规则**：① 一个工具可把**多个既有状态迁移串起来**完成一个业务动作（多步 workflow 合成一次调用）；② 合并是"内部串起既有迁移"，**不是**"把多动作塞进一个工具的枚举参数"（与原则一互为反面）；③ 合并必须**原子** —— 串中任一步非法则整次调用失败，不留半截状态；④ 合并步骤必须在 description 里写出来（模型要知道一次调用背后发生了什么）。

**正例**：`stratix_mission_create(title, units, autoConfirm=true)` 一次调用完成三件事 —— 建任务 `mission.create`（`src/core/types.ts` 第 1016 行）→ 指派编组 `mission.assign`（第 1009 行）→ 接单开工 `mission.confirm(decision='accept')`（第 1010 行）。关键在第三步：`src/core/mission/manager.ts` 的 `decideMission` 在 `accept` 时把 `decide` 与 `start` 两个状态机动作**合并进同一次写入**（`[{ type: 'decide', decision }, { type: 'start' }]`），落点即 `running`；同文件的 `commit` 是**原子**口径 —— 串中任一步非法则整条作废、状态原样返回。业务上这叫"发起一个已接单开工的编组任务"，在人类语境里就是一句话，不该拆成三次调用。

**反例**：

// ❌ 多动作塞一个工具
{ "name": "stratix_mission", "inputSchema": { "properties": {
    "action": { "enum": ["create", "assign", "confirm", "cancel"] }, "missionId": { "type": "string" },
    "title": { "type": "string" }, "unitIds": { "type": "array" } } } }
```

调用方被迫自己记顺序："先 create（拿 missionId）→ 再 assign → 再 confirm"。而 `confirm` **只认 `pending` 相位**（`src/core/mission/machine.ts` 的 `decide` 分支，`current.phase !== 'pending'` 即拒），顺序错了只得到 `illegal-transition`，且错误不告诉你"漏了上一步"。更糟的是 `create` 与 `assign` 拆开后，`create` 产生的**草稿任务**（`unitIds` 为空 → `phase='draft'`）会滞留战场 —— 调用方在两次调用之间中断，就留下一条永远没人接的孤儿任务。

### 1.3 原则三：返回 meaningful context

**规则**：① **禁止裸成功返回**（`{ "ok": true }` / `"done"` 一律不接受）；② 写操作必须返回**受理回执**，至少含三要素 —— **标识**（`taskId` / `missionId`）、**状态**（落点相位 + 被作用对象的名字）、**状态查询方法**（`poll: { tool, args }`，机器可执行）；③ 只读操作必须返回**可直接使用的结论**，而不是原始数据块；④ 失败返回必须带**机器可读错误码** + 一句话 `message` + 下一步建议 `hint`。

**正例**（完整样例见 §2.2）：`{ "ok": true, "data": { "taskId": "task_1754..._3", "character": { "id": "ch_kimi", "name": "Kimi" }, "status": "queued", "missionId": null, "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1754..._3" } } } }` —— 模型据此知道：单号是什么、派给了谁、现在在排队、想看结果调哪个工具带什么参数，**下一次调用的参数不需要模型去猜或回忆**。

**反例**：`{ "ok": true }` —— 模型：任务 id 呢？我怎么查它？`{ "ok": false, "message": "派单失败" }` —— 没绑定 agent？角色不存在？队列满了？三种情况的补救完全不同。

### 1.4 原则四：token 效率

**规则**：① **默认摘要，展开按需** —— 任何可能很大的字段（任务输出全文、任务指令全文、角色人设、聊天历史）默认只回摘要，全文用显式参数按需展开；② **列表默认有界** —— 任何列表返回带截断标记（`truncated` + `returned` / `total`）；③ **不回内部噪声** —— 不返回数据库主键、内部序号、渲染用 id、协议行（如 `PLAN_WAIT` 标记）；④ **默认响应体量目标**：单工具默认响应 ≤ **约 800 token**；⑤ **不重复上下文里已有的东西** —— 快照类工具不重复回灌模型刚拿到的回执。

**正例**：`stratix_task_status` 默认返回**摘要**输出 —— Stratix 本身就这样设计：`CharacterTask.output` 在 core 里**只存摘要**（上限 `MAX_TASK_SUMMARY_LEN = 2000`，`src/core/types.ts` 第 82 行），全文落 SQLite 的 `tasks` 表（第 351 行注）；MCP 沿用这个分寸，`includeOutput=true` 才去取全文。`stratix_world_snapshot` 同理：`missions` 上限 100（`MAX_MISSIONS`）、`tasks` 上限 100（`MAX_TASKS`）、`characters` 上限 64（`MAX_CHARACTERS` —— **每副本**口径：单副本的名册上限；跨副本的落库总量上限是另一条线，落库层的 `MAX_CHARACTERS_TOTAL`），一次全量回灌必然撑爆上下文，故默认按 `filters` 切片 + `limit` 收口。

**反例**：`{ "ok": true, "data": { "characters": [/* 64 个角色，含完整人设 */], "tasks": [/* 100 条任务，含每条完整输出全文 */], "missions": [/* 100 条，含指派名单 */], "notices": [/* 50 条 */] } }` —— 这是把 `WorldState` 整个 JSON 化发给模型：几万 token，且九成内容与当前决策无关。模型真正需要的通常只是"现在谁在忙、有什么在办"。

### 1.5 原则五：描述工程

**规则**：每个工具的 `description` 须含四要素，缺一不可 —— **何时用**（解决哪类问题、典型场景；反例写法："任务相关工具"）、**何时不用**（明确排除的场景，指向正确工具；不写 → 模型乱用）、**边界情况**（相位限制、上限、默认值、截断行为；不写 → 模型只能试错）、**错误语义**（会遇到哪些错误码、含义、是否可重试；不写 → 模型把可重试错误当致命错误）。**风格**：祈使句、点名具体对象、不寒暄、不重复工具名 —— 像 Claude Code 的工具说明那样，写"用这个做 X，用那个做 Y"。

**正例**（`stratix_task_assign` 的完整 description 见 §2.2）：四要素齐备 —— "何时用"给出典型场景（写代码 / 查资料 / 审阅），"何时不用"点名替代工具（`stratix_chat_send` / `stratix_mission_create`），"边界"写明并发度、超时上限、`missionId` 的回报语义，"错误"逐条列出错误码并标注可重试性。

**反例**："这个工具用于任务相关的操作。" —— 四要素全缺，模型只能靠猜或试错消耗轮次。"这是一个非常强大的工具，可以帮助你完成各种任务分配工作！" —— 形容词不携带任何决策信息。

---

## 2. 第一期工具面

### 2.0 通用约定

**命名**：全部 `stratix_` 前缀 + `snake_case`，禁止 `stratix.` 点号分隔（点号不是合法标识符字符，且 MCP 生态惯例是下划线）。

**工具清单的确定性顺序**：`tools/list` 按每件工具自己的**排序位**（`ToolSpec.order` = 工具在清单里的位次）稳定返回；同位再按工具名**码位序**兜底（不用 `localeCompare` —— locale 相关排序跨环境不稳定）。不排序或按注册顺序排会让客户端提示词缓存随服务重启抖动 —— 顺序稳定是缓存友好的前提，也是 MCP 分页游标语义的前提。

**排序位 ≠ 本文档的条目号**：两者**不再逐一对应**，是两套编号。条目号按「只加不删」递增（新条目永远追加在末尾，如 §2.9）；排序位按**域聚拢**（`mission` 域的工具挨在一起）。新增工具时：条目号取当前最大条目号 +1，排序位插进自己域的位置 —— 既有工具之间的相对次序不变。

**注册工具矩阵（103 件）**：下表由 `DEFAULT_MCP_TOOLS` 经 `buildToolRegistry` 的实际排序生成，`src/stratix-gateway/mcp/__tests__/registry.test.ts` 逐行钉住；不要手改。在仓库根目录运行以下命令，用输出替换标记之间的内容：

```bash
npx tsx -e "import { DEFAULT_MCP_TOOLS } from './src/stratix-gateway/mcp/server'; import { buildToolRegistry } from './src/stratix-gateway/mcp/registry'; const tools = buildToolRegistry(DEFAULT_MCP_TOOLS).listTools(); console.log('| 位次 | MCP 工具 | 域 | 动作 | 排序位 | 读写 |'); console.log('|---:|---|---|---|---:|---|'); tools.forEach((tool, index) => console.log('| ' + (index + 1) + ' | \`' + tool.name + '\` | ' + (tool.domain ?? '—') + ' | ' + (tool.verb ?? '—') + ' | ' + (tool.order ?? '—') + ' | ' + (tool.readOnly ? '只读' : '写') + ' |'));"
```

<!-- MCP-TOOL-MATRIX:START -->
| 位次 | MCP 工具 | 域 | 动作 | 排序位 | 读写 |
|---:|---|---|---|---:|---|
| 1 | `stratix_world_snapshot` | world | snapshot | 1 | 只读 |
| 2 | `stratix_driver_status` | driver | status | 1.1 | 只读 |
| 3 | `stratix_driver_claim` | driver | claim | 1.2 | 写 |
| 4 | `stratix_project_register` | project | register | 1.3 | 写 |
| 5 | `stratix_project_list` | project | list | 1.4 | 只读 |
| 6 | `stratix_project_update` | project | update | 1.5 | 写 |
| 7 | `stratix_project_archive` | project | archive | 1.6 | 写 |
| 8 | `stratix_task_assign` | task | assign | 2 | 写 |
| 9 | `stratix_task_status` | task | status | 3 | 只读 |
| 10 | `stratix_task_result` | task | result | 3.1 | 只读 |
| 11 | `stratix_task_list` | task | list | 3.2 | 只读 |
| 12 | `stratix_task_wait` | task | wait | 3.3 | 只读 |
| 13 | `stratix_unmerged_deliveries` | task | unmerged_deliveries | 3.4 | 只读 |
| 14 | `stratix_task_events` | task | events | 3.45 | 只读 |
| 15 | `stratix_reconcile_report` | task | report | 3.46 | 只读 |
| 16 | `stratix_queue_status` | task | status | 3.47 | 只读 |
| 17 | `stratix_task_discard_delivery` | task | discard | 3.5 | 写 |
| 18 | `stratix_delivery_merge` | task | merge | 3.55 | 写 |
| 19 | `stratix_task_cancel` | task | cancel | 4 | 写 |
| 20 | `stratix_task_steer` | task | steer | 4.1 | 写 |
| 21 | `stratix_task_approve` | task | approve | 4.2 | 写 |
| 22 | `stratix_task_reject` | task | reject | 4.3 | 写 |
| 23 | `stratix_task_ask_progress` | task | ask_progress | 4.4 | 写 |
| 24 | `stratix_task_attach_link` | task | attach-link | 4.4 | 写 |
| 25 | `stratix_mission_create` | mission | create | 5 | 写 |
| 26 | `stratix_mission_decompose` | mission | decompose | 5.5 | 写 |
| 27 | `stratix_mission_dualtrack` | mission | dualtrack | 5.6 | 写 |
| 28 | `stratix_dualtrack_synthesize` | dualtrack | synthesize | 5.7 | 写 |
| 29 | `stratix_mission_status` | mission | status | 6 | 只读 |
| 30 | `stratix_mission_update` | mission | update | 6.5 | 写 |
| 31 | `stratix_mission_checkpoint` | mission | checkpoint | 7 | 写 |
| 32 | `stratix_mission_confirm` | mission | confirm | 8 | 写 |
| 33 | `stratix_mission_withdraw` | mission | withdraw | 8.5 | 写 |
| 34 | `stratix_mission_cancel` | mission | cancel | 9 | 写 |
| 35 | `stratix_mission_complete` | mission | complete | 9.1 | 写 |
| 36 | `stratix_mission_reopen` | mission | reopen | 9.15 | 写 |
| 37 | `stratix_mission_halt` | mission | halt | 9.2 | 写 |
| 38 | `stratix_chat_send` | chat | send | 10 | 写 |
| 39 | `stratix_mission_ready` | mission | ready | 10.1 | 只读 |
| 40 | `stratix_copilot_status` | copilot | status | 10.2 | 只读 |
| 41 | `stratix_usage_list` | usage | list | 10.3 | 只读 |
| 42 | `stratix_registry` | registry | list | 11 | 只读 |
| 43 | `stratix_session_list` | session | list | 12 | 只读 |
| 44 | `stratix_session_get` | session | get | 13 | 只读 |
| 45 | `stratix_session_interrupt` | session | interrupt | 14 | 写 |
| 46 | `stratix_session_resume` | session | resume | 15 | 写 |
| 47 | `stratix_session_fork` | session | fork | 16 | 写 |
| 48 | `stratix_character_create` | character | create | 17 | 写 |
| 49 | `stratix_character_delete` | character | delete | 18 | 写 |
| 50 | `stratix_character_edit` | character | edit | 19 | 写 |
| 51 | `stratix_context_get` | context | get | 28.1 | 只读 |
| 52 | `stratix_context_append` | context | append | 28.2 | 写 |
| 53 | `stratix_context_compact` | context | compact | 28.3 | 写 |
| 54 | `stratix_dispatch_policy_get` | dispatch_policy | get | 29.1 | 只读 |
| 55 | `stratix_dispatch_policy_set` | dispatch_policy | set | 29.2 | 写 |
| 56 | `stratix_label_define` | label | define | 29.3 | 写 |
| 57 | `stratix_capability_get` | capability | get | 29.4 | 只读 |
| 58 | `stratix_worker_profile_set` | worker | set | 29.5 | 写 |
| 59 | `stratix_task_enqueue` | task | enqueue | 29.6 | 写 |
| 60 | `stratix_task_claim` | task | claim | 29.7 | 写 |
| 61 | `stratix_task_heartbeat` | task | heartbeat | 29.8 | 写 |
| 62 | `stratix_task_complete` | task | complete | 29.9 | 写 |
| 63 | `stratix_task_fail` | task | fail | 29.91 | 写 |
| 64 | `stratix_task_question` | task | question | 29.92 | 写 |
| 65 | `stratix_review_submit` | task | review | 29.93 | 写 |
| 66 | `stratix_goal_get` | task | get | 29.94 | 只读 |
| 67 | `stratix_goal_propose` | task | propose | 29.95 | 写 |
| 68 | `stratix_goal_advance` | task | advance | 29.96 | 写 |
| 69 | `stratix_program_create` | program | create | 29.97 | 写 |
| 70 | `stratix_program_get` | program | get | 29.98 | 只读 |
| 71 | `stratix_program_advance` | program | advance | 29.99 | 写 |
| 72 | `stratix_camera_enter_overview` | camera | enter | 30 | 写 |
| 73 | `stratix_camera_exit_overview` | camera | exit | 30.1 | 写 |
| 74 | `stratix_camera_center` | camera | center | 30.2 | 写 |
| 75 | `stratix_camera_focus_unit` | camera | focus | 30.3 | 写 |
| 76 | `stratix_vision_describe` | vision | describe | 31 | 只读 |
| 77 | `stratix_eval_confirm` | eval | confirm | 32 | 写 |
| 78 | `stratix_release_deploy` | release | deploy | 33 | 写 |
| 79 | `stratix_release_drift` | release | drift | 33.5 | 只读 |
| 80 | `stratix_escalate_report` | escalate | report | 34 | 写 |
| 81 | `stratix_escalate_get` | escalate | get | 34.1 | 只读 |
| 82 | `stratix_escalate_wait` | escalate | wait | 34.2 | 只读 |
| 83 | `stratix_team_create` | team | create | 36 | 写 |
| 84 | `stratix_team_bootstrap` | team | bootstrap | 36.5 | 写 |
| 85 | `stratix_team_wizard` | team | wizard | 36.6 | 写 |
| 86 | `stratix_mission` | mission | create/confirm/decompose/dualtrack/synthesize/status/update/checkpoint/ready/complete/halt/reopen/withdraw/cancel/suspend/resume/events | 37 | 写 |
| 87 | `stratix_task` | task | enqueue/assign/status/list/result/events/wait/approve/reject/steer/ask_progress/attach_link/discard_delivery/cancel/fail/question/checkpoint/reopen/update/get/retry/log/verify/dispatch/hold/resume | 37.1 | 写 |
| 88 | `stratix_pipeline` | pipeline | create/query/advance | 37.2 | 写 |
| 89 | `stratix_goal` | goal | propose/advance/get/link/close/attach | 37.3 | 写 |
| 90 | `stratix_session` | session | fork/get/interrupt/list/resume | 37.4 | 写 |
| 91 | `stratix_driver` | driver | claim/status | 37.5 | 写 |
| 92 | `stratix_delivery` | delivery | merge/unmerged | 37.6 | 写 |
| 93 | `stratix_release` | release | deploy/drift | 37.7 | 写 |
| 94 | `stratix_executor` | executor | probe/verify/capability | 37.8 | 只读 |
| 95 | `stratix_dispatch` | dispatch | policy_get/policy_set | 37.9 | 写 |
| 96 | `stratix_program` | program | create/advance/get | 37.91 | 写 |
| 97 | `stratix_team` | team | bootstrap/create/wizard/roster_create/roster_edit/registry | 38 | 写 |
| 98 | `stratix_context` | context | append/compact/get | 38.1 | 写 |
| 99 | `stratix_field` | field | battlefield_snapshot/queue_status/copilot_status | 38.2 | 只读 |
| 100 | `stratix_ledger` | ledger | usage_list/reconcile_report | 38.3 | 只读 |
| 101 | `stratix_governance` | governance | review_submit/escalate_report/eval_confirm | 38.4 | 写 |
| 102 | `stratix_vision` | vision | describe | 38.5 | 只读 |
| 103 | `stratix_label` | label | define | 38.6 | 写 |
<!-- MCP-TOOL-MATRIX:END -->

**87→18 域收敛完成**（17 域已落地 + program 在 S2b）。本单落 S2c 第三批七域标记；S2b 合并后由编排者统一确认最终 18 域面。

**返回信封**：统一信封，成功 `ok=true`；失败 `ok=false` 且 MCP 结果带 `isError=true`（业务失败），**协议级/参数级失败**走 JSON-RPC error（不设 `isError`）。完整定义见[附录 A](#附录-a返回信封与错误码总表)；传输层各类失败的具体错误码见 [§4.4 传输层错误信封](#44-mcp-server-的接入方式)。

// 成功
{ "ok": true, "data": { /* 工具特有载荷 */ } }
// 失败（isError = true）
{ "ok": false, "error": { "code": "character_offline", "message": "「Kimi」当前离线，任务无法执行",
                          "retryable": true, "hint": "等 CLI 恢复在线后重新派单，或换一位在线角色" } }
```

**core / app 错误码 → MCP 错误码映射**（MCP 码是 core 码的稳定超集，映射只在附录 A 一处维护）：

| core / app 侧来源 | MCP 错误码 |
|--------------------|-----------|
| `MissionRejectionCode.not-found`（`src/core/mission/manager.ts` 第 44 行） | `mission_not_found` |
| `MissionRejectionCode.empty-title` / `TaskRejectionCode.empty-prompt` / `prompt-too-long` | `invalid_arguments` |
| `MissionRejectionCode.limit-exceeded` / `TaskRejectionCode.limit-exceeded` | `mission_capacity_exceeded` / `task_capacity_exceeded` |
| `MissionRejectionCode.illegal-transition` / `MissionErrorCode.illegal-transition` | `illegal_transition` |
| 终态拒绝（`appendMissionCheckpoint` 的终态分支，`src/core/mission/machine.ts`） | `mission_terminal` |
| 拆解被拒（`MissionRejectionCode.decompose-rejected`：拆解合同 / DAG / id 冲突类 issue，`src/core/mission/manager.ts`）—— MCP 侧先用包的**同一份** `validateMissionDecomposition` 纯函数预校验（§2.21），不合法在派发命令前即回 `invalid_arguments`；漏到 core 才拒的（容量 / 撞 id）按文案分别落 `mission_capacity_exceeded` / `illegal_transition` | `invalid_arguments` / `mission_capacity_exceeded` / `illegal_transition` |
| `TaskRejectionCode.not-found` | `task_not_found` |
| `TaskRejectionCode.illegal-transition` / `TaskCancelOutcome.code='not-queued'` | `task_not_cancellable` |
| `TaskSteerOutcome.code`（app 层 `task-service` 的 `steerTask`；v1.46）—— `not-running` / `no-active-run` / `already-steering` / `stopping` / `evaluation-active` 五码统一并进 `task_not_steerable`（失败信封带 `details`：`code` = 拒因原文，`reason` = 服务给的原话）；`not-found` → `task_not_found`；`invalid-instruction` → `invalid_arguments` | `task_not_steerable` / `task_not_found` / `invalid_arguments` |
| `guardTaskCharacter` → `TASK_MSG_NO_PROFILE`（`src/app/services/task-service.ts`） | `unknown_character` |
| MCP 角色守门（`guardCharacter`，`src/stratix-gateway/mcp/tools/common.ts`；v1.22）：`state.characters` 里没有、但 characters 表里有（宿主接了 `findCharacterRecord`）—— 角色在档，只是被整份替换换出了活跃副本的世界态 | `character_not_in_active_instance` |
| MCP 角色守门：`state.characters` 与 characters 表**两处都没有**（或宿主没接 `findCharacterRecord`） | `unknown_character` |
| `guardTaskCharacter` → `TASK_MSG_UNBOUND` / `TASK_MSG_NOT_INSTALLED` / `taskOfflineReason(...)` | `character_unbound` / `agent_not_installed` / `character_offline` |
| 会话读口查到 id 不存在（`SessionReadPort.readSession` 回 null，`src/app/services/persistence/session-reader.ts:44`） | `session_not_found` |
| `SessionRejectionCode.not-found`（会话写面：`src/core/session/manager.ts`） | `session_not_found` |
| `SessionRejectionCode.illegal-transition`（core/session/machine.ts 的 interrupt 分支） | `illegal_transition` |
| 会话 kind 不在工具面允许的集合内（本工具面的 kind 边界，见 §2.12 / §2.13） | `unsupported_kind` |
| `ContextFileError.capacity_exceeded`（追加后会超过 2000 码点，`src/app/services/context-file.ts`） | `context_capacity_exceeded` |
| `DispatchPolicyError.invalid_policy`（策略内容不合规，逐字段的问题清单按「；」拼在 `message` 里、不带 `details`；`src/app/services/dispatch-policy-service.ts`，v1.27） | `dispatch_policy_invalid` |
| `core/labels` 的 `validateLabels` / `removeLabel` 报 `unknown_label`（标签不在词表里，`src/core/labels/vocabulary.ts`）；`core/capability` 的 `applyCapabilityPatch` 报 `unknown_label`（`patch.labels` 不在词表里，`src/core/capability/patch.ts`）（v1.28） | `unknown_label` |
| `core/capability` 的 `applyCapabilityPatch` 报 `unknown_pool`（`patch.pool` 不是调度策略里已有的池名，判据 `isKnownPool` 由工具层从 `host.dispatchPolicy` 造；`src/core/capability/patch.ts`；失败信封带 `details { pool }`，§2.30）（v1.31） | `unknown_pool` |
| `core/capability` 的 `findCapability` 查不到 key（`stratix_capability_get`，§2.29）（v1.28） | `capability_not_found` |
| `core/labels` 的 `invalid_label` / `duplicate_label` / `label_capacity_exceeded` / `label_in_use`；`core/capability` 的 `invalid_key` / `invalid_patch` / `registry_full`（core 侧拒绝码，只在工具层翻译、不对调用方露出；`label_in_use` 的失败信封带 `details { label, tasks, profiles }`，§2.28）（v1.28） | `invalid_arguments` |
| `TaskClaimOutcome.code='illegal-transition'` / `'not-found'`（`src/core/task/manager.ts` 的 `claimTask`：任务不在状态里，或相位不是 `queued` —— 已被领走 / 已终态 / 不是拉取式任务；v1.29） | `task_not_claimable` |
| `PullClaimOutcome.code`（app 层 `task-service` 的 `claimPullTask`；v1.29）—— `wake_ticket_invalid` / `claim_conflict` / `task_not_claimable` / `no_claimable_task` 四码原样透出，`wake_receipt_mismatch` 同样原样透出（v1.37，回执唯一绑定）；`workspace_unavailable` / `persist_failed` / `invalid_request` 三码并进 `internal_error` | 同名五码 / `internal_error` |
| `PullHeartbeatOutcome.code='not-claimable'`（app 层 `task-service` 的 `heartbeatPullTask`：不是认领持有中的拉取式任务，或租约已过期；v1.29） | `task_not_claimable` |
| `PullCompleteOutcome` / `PullFailOutcome` / `PullQuestionOutcome` 的 `code`（app 层 `task-service` 的 `completePullTask` / `failPullTask` / `askPullTaskQuestion`；v1.30）—— `task_not_found` / `task_not_held` / `claim_epoch_mismatch` / `wake_ticket_invalid` 四码原样透出（持有校验在 `core/task/worker-result.ts` 的 `adjudicatePullTaskHolder`）；`invalid_request` 并进 `invalid_arguments` | 同名四码 / `invalid_arguments` |

**origin 审计字段**：所有写类工具接受可选 `origin`，取值 `ui` | `mcp` | `script` | `agent`。

- 缺省时服务端按**调用通道**自动标注：经 MCP 进来的记 `mcp`。
- **经 MCP 派单且派单方本身是 agent 时，必须显式传 `origin='agent'`** —— 审计面要能区分"人派的单"和"agent 派的单"；这是审计要求而非装饰，不显式标注则所有经 MCP 的派单都记成 `mcp`，事后无法追责。
- 传其它值 → `invalid_arguments`。**允许的显式值是 `mcp` / `agent` / `script`**：`mcp` 与缺省同义（显式传它也合法 —— schema 的 `default` 必须在自己的 `enum` 内，否则那张 schema 自相矛盾、严格模式的校验器会直接拒收），`ui` 拒绝 —— UI 通道的事实不许由 MCP 冒充。

### 2.0.1 参数方言（广播 camelCase · 解析双拼写都收）

**广播面只有一种拼写**：所有工具广播出去的入参键一律 camelCase（`missionId` / `taskId` / `scopeToken` / `workerId` / `timeoutMs` …）——
`tools/list` 的 schema 里下划线拼写一个都不许剩（契约类型口径不变）。

**解析面两种拼写都收**（v1.79 · task_1797576437869_4）：运行期 schema 门（`src/stratix-gateway/mcp/validation.ts`）
**之前**先过一道拼写归一层（`src/stratix-gateway/mcp/arg-spelling.ts`）—— 下划线拼写（`mission_id` / `timeout_ms` /
`workspace.base_ref` …）归一成驼峰后进实现。归一表**从已声明的驼峰键推出来**（`snake(已声明键)`），不是猜的：
表外的键（`mission_ids` / `missionID` / `allowedpaths` …）原样透传，由 schema 门照旧回 `invalid_arguments`
（"参数 mission_ids 不是已知字段"）—— 不静默忽略、不猜、不兜底这条铁律不变。

- **事故背景（2026-12-18 部署 859ae7b2 之后派单链阻断）**：对外广播的 schema 由契约包的 TS 类型驱动、键名是驼峰，
  而 `scripts/stratix-dispatch.py` 实发的是下划线拼写（`mission_id` / `timeout_ms` / `workspace.base_ref`）——
  `additionalProperties:false` 的门照旧拒收下划线拼写 ⇒ 派单请求被拒在受理之前。两种口径都不是错：
  驼峰是对外契约，下划线是脚本层的既成事实 ⇒ **边界上收两种拼写**是唯一不改动任一侧既有代码的收法
  （广播仍驼峰、脚本一个字不动）。
- **两拼写同时给 ⇒ 取驼峰并回执留痕**：取驼峰（与广播 schema 同一口径），回执载荷带 `argument_spelling` 键
  （`status=resolved` + 逐条 `conflicts`：驼峰键 / 下划线键 / 参数路径 / `chosen=camel`）——
  静默取一个 = 调用方以为自己改的那份生效了。

**落在协议边界，不落在 103 份工具实现里**：对外广播的 schema（`tools/list`）与运行期 schema 门用的是**同一份驼峰 schema**
（`src/stratix-gateway/mcp/dialect.ts` 的 `planDialect`）；工具实现内部读什么键是实现细节（core 侧的数据面本来就是 camelCase）。
门放行之后，方言层把驼峰键转回实现内部的键（`toInternal`），业务代码一个字不动 —— 换契约不必换 21k 行工具代码。
归一层（协议边界另一侧）负责把下划线拼写收进驼峰口径 —— 一处覆盖全部契约驱动工具，不逐工具打补丁。

**错误文案与"下一跳参数"跟同一口径**：工具报错时说的键名会被改写成驼峰（否则调用方听到一个它拼不出的名字）；
回执里的 `poll` / `next` / `wait` / `status_check` 段里那一份 **args 是下一次调用的入参** —— 照抄就得能调通，因此同样是驼峰。

**必填最小化**：能从上下文推导出来的字段不再必填（带作用域令牌时，任务键由令牌绑定推导 —— `stratix_task_heartbeat` /
`_complete` / `_fail` / `_question` 的 `taskId` 缺省即可）。"不传 = 走缺省路径"，"传错 = invalid_arguments"，两者不混。

**回执字段的口径**：回执的字段名沿用各工具的既有拼写（下划线），**唯一例外是作用域令牌 `scopeToken`** ——
它既是回执字段、又是后续调用的入参，同拼写才能被 agent 逐字复制回下一次调用（见 §4.5）。

### 2.0.2 返回投影（compact 缺省 + debug 全量）

**缺省 compact**：回执里去掉四类噪声 —— `poll` 回显、`from_store`、`unit_count` / `automatic_reassign_limit` 这类冗余派生字段，
以及值为 `null` 的字段（"没这个事实"不必占一个键）。去掉的是**键**，不是事实：同一件事在 `debug: true` 下仍能取到。

**`debug: true` 取全量**：每件工具都接受可选的 `debug` 布尔入参（写进广播的 schema，调用方看得见），带它就回全量投影。
投影做在**协议层一处**（`src/stratix-gateway/mcp/compact.ts`），不是逐工具各写一套 —— 103 份口径必然漂移。

### 2.0.3 双视图（tools/list 按调用方身份分面）

| 面 | 入口 | 工具集 | 面向 |
|---|---|---|---|
| worker 面 | stdio（`src/stratix-gateway/mcp/bin/stratix-mcp.ts`） | 10 件 worker 协议工具（`WORKER_MCP_TOOL_NAMES`） | 拉一条活、干完、报结局的 worker |
| 副驾面 | HTTP `/mcp/copilot` | 副驾白名单 81 件（`ATLAS_COPILOT_MCP_TOOL_NAMES`，含 world_snapshot 与 18 件域工具：S2a 四域、S2b 七域、S2c 七域） | 编排者：派单 / 编组 / 收尾 |
| 主面 | HTTP `/mcp` | 全量（`DEFAULT_MCP_TOOLS`，103 件）；该端点另挂管线三件 `PIPELINE_MCP_TOOLS` 与执行体上架两件 `EXECUTOR_ONBOARD_MCP_TOOLS`，`/mcp` 的 tools/list 实际 108 件 | 开发与父会话 |

> 件数口径（task_1798433676158_24 纠偏；task_1798435694482_36 与 task_1798436504035_39 再各加七件）：本文与 `scripts/design/compat-matrix-check.mjs` 的「主面件数」一律指 **`DEFAULT_MCP_TOOLS` 注册表件数**（101 = 83 件逐动作工具 + 18 件域工具：S2a 四域 + S2b 七域 + S2c 七域）；`/mcp` 端点在组合根另挂管线三件与执行体上架两件，实际 tools/list 为 106 件 —— 两套数字不混写。副驾白名单 81 = 63 + 18 件域工具。

worker 面的可见集是**显式白名单**（不是"全量减去黑名单"）：新增工具默认**不**给 worker 看，要开是人显式开一条。
worker 看不见：编组任务面（`stratix_mission_*`）、世界快照、用量台账、驱动者状态、调度策略、编排写面
（交付并回 / 发版部署 / 升级上报）、会话与角色管理、项目域。worker 看得见：入队 / 认领 / 续租、自己任务的只读面
（状态 / 结果 / 终态事件清单）、结局三件 + 提问、合同读取（`stratix_context_get`）。

**白名单不是安全边界**：它是**可用性**边界（少给 worker 看不该看的东西）；真正的授权边界是中央 scope guard
（作用域令牌 + 各工具自己的持有校验，§4.5）。
worker 面的**位置约定**：stdio 入口默认跑在**仓根**（worker 的 cwd = 仓库根目录），文件引用按仓根相对路径解释；
vendored 产物（如 ply2d 的 `dist/`，task_1797591970648_7 实证 48 文件被根 `.gitignore:9` 全局 `dist/` 整目录拦截）
确需入库时，**作用域例外先行**（在 `.gitignore` 对应规则之后加 `!<目录>/` 与 `!<目录>/**` 取反行），
临时文件走 `.stratix-scratch/` 或 /tmp —— 带 mission_id 派单时 `stratix_task_assign` 会在回执带
`deliverable_ignore_conflict` 警告（非阻断）提前点名这类落点。

**冷启动判据**（验收金标准）：零上下文的新 agent 只凭 `tools/list` 的 schema，就能在 worker 面上把一条样例任务
从头走到尾，每一步**第一次调用就成功**（不重试、不试错）—— `src/stratix-gateway/mcp/__tests__/cold-start.test.ts`
是它的自动化形态（真 core + 真 task-service + 真 stdio 传输）；双视图断言在同目录的 `dual-view.test.ts`。

### 2.1 `stratix_world_snapshot`

**description**

> 读取战场现状快照：当前在场的单位（agent）、在办与历史任务、角色名册。
> **何时用**：派单前确认"谁现在空闲"、判断某任务的进展、汇报当前战况。
> **何时不用**：只想看一条任务的细节 —— 用 `stratix_task_status`；只想看某条编组任务 —— 用 `stratix_mission_status`。
> **边界**：只读，不改变任何状态。默认只回计数与精简条目（每段最多 `limit` 条，默认 20、上限 100）；被截断时 `truncated=true` 且 `returned < total`。不返回角色人设全文与任务输出全文。
> **characters 段的 `pool`（@since task_1797381363436_13 · 池归属与容量约束）**：每个角色条目带一个 `pool`（string 或 `null`）—— 这个角色继承的 **worker 画像**（能力登记表）上标注的池。口径：**池归属由画像的 `pool` 标注逐字决定**（A2-4；策略里 `pools` 的键名是池的唯一权威），角色引用某个模型就继承那份画像 ⇒ 画像键 = `<通道>+<模型>`（= 角色的 `agent_kind` + `model`）。**纯投影**：不新增状态源、不回写、不缓存；宿主没挂画像表 / 画像表读不出来 / 没有对应画像 / 画像没标池 ⇒ 一律 `null`（**如实 null**，不按策略、模型族或角色名反推一个池出来）。
> **回执的 `server` 段（@since task_1797448002857_5 · Agent 兼容 P0-5）**：宿主挂了版本发现口（`McpHost.serverIdentity`，可选端口）时，回执**顶层**带一个 `server` 段 —— `build` = 构建指纹（部署方 `STRATIX_BUILD_ID` 注入优先，缺省 git 推断的 commit；都拿不到 = `unknown`，与 `/api/health` 的 version 口径一致）、`started_at` = 进程启动时刻（epoch ms）、`tool_count` = 注册表件数（= `tools/list` 会列出的件数）。**纯投影**：不新增状态源、不进 `totals`（totals 只记被请求的段）；没挂这个口 ⇒ 回执**不发 `server` 键**（回执形状与此前逐字一致）。
> **错误**：`invalid_arguments`（过滤器取值非法）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "filters": {
      "type": "object",
      "properties": {
        "domains": { "type": "array", "items": { "type": "string", "enum": ["units", "missions", "tasks", "characters"] }, "description": "要哪几段。缺省 = 全部四段。" },
        "unitIds": { "type": "array", "items": { "type": "string" }, "description": "只看这些单位。" },
        "unitStatus": { "type": "array", "items": { "type": "string", "enum": ["idle", "busy", "offline", "error"] } },
        "missionPhase": { "type": "array", "items": { "type": "string", "enum": ["draft", "pending", "confirmed", "running", "done", "cancelled"] } },
        "taskStatus": { "type": "array", "items": { "type": "string", "enum": ["queued", "running", "awaiting_approval", "completed", "failed", "cancelled"] } },
        "characterIds": { "type": "array", "items": { "type": "string" } },
        "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20 }
      },
      "additionalProperties": false
    }
  },
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "taken_at": 1754000000000, "totals": { "units": 6, "missions": 2, "tasks": 3, "characters": 4 },
  "server": { "build": "df1069a9", "started_at": 1754000000000, "tool_count": 103 },
  "units": { "returned": 6, "total": 6, "truncated": false, "items": [
    { "id": "unit_kimi", "name": "Kimi", "status": "busy", "online": true, "character_id": "ch_kimi", "mission_id": "mission_1753..._1" } ] },
  "missions": { "returned": 2, "total": 2, "truncated": false, "items": [
    { "id": "mission_1753..._1", "title": "重构路由层", "phase": "running", "unit_count": 2 } ] },
  "tasks": { "returned": 3, "total": 3, "truncated": false, "items": [
    { "id": "task_1754..._3", "character_id": "ch_kimi", "status": "running", "created_at": 1754000000000, "summary": "补一条单测覆盖…" } ] },
  "characters": { "returned": 4, "total": 4, "truncated": false, "items": [
    { "id": "ch_kimi", "name": "Kimi", "agent_kind": "kimi", "model": null, "pool": null, "level": 7, "online": true } ] } } }
```

**映射**：只读 `WorldState`（`src/core/types.ts` 第 894 行）的投影，不落任何命令。`characters` 段的 `pool` 是**附加投影**：现读现算能力登记表（`McpHost.capabilityStore`，可选端口 —— 没挂就没有池，一律 `null`），不新增任何状态源；截断与 `limit` 语义不动（`pool` 是条目内的一个字段，不影响 `returned` / `total` / `truncated`）。`server` 段（@since task_1797448002857_5）同理是**附加投影**：现读现算 `McpHost.serverIdentity`（可选端口，`buildId` 为 null 时兜 `unknown`）；没挂端口 ⇒ 整段缺席。主面 `/mcp` 与副驾 `/mcp/copilot` 的宿主都挂了同一个取值器 ⇒ 两个 HTTP 端点的 world_snapshot 都带版本面（worker stdio 面看不见 world_snapshot，不受影响）。

### 2.2 `stratix_task_assign`

**description**

> 派一条角色任务：把一段自由文本指令交给指定角色，由该角色绑定的 CLI agent 执行，产出文本结果。
> **何时用**：需要某个角色干一件具体的事（写代码、查资料、审阅）。
> **何时不用**：只问一句话或要一次讨论 —— 用 `stratix_chat_send`；要编组多人协同 —— 用 `stratix_mission_create`。
> **边界**：每个角色串行执行（并发 1），入队即返回、不等执行完。`timeoutMs` 是这条任务每轮 CLI 执行的超时（缺省 600000，上限 3600000），超时判失败。`idleTimeoutMs` 是连续无输出判死阈值（缺省不启用；传 0 用推荐默认 180000，正整数为自定义阈值，上限 3600000）。`provisionTimeoutMs`（可选，@since task_1798591680085_7）是 openclaw 型执行体的**受理段（provision）快速失败窗口**（毫秒，下限 1、上限 3600000）—— 受理段＝首个非 accepted 事件之前的窗口，到点且三信号（输出事件 / 工作区变更 / 会话事件推进）皆零才判死；缺省不发送 ⇒ 用运行时缺省 120000ms（冷启动慢的执行体可显式放宽）。`maxOutputEvents` 是输出事件数预算（缺省不限；传 0 用默认 10000，正整数为自定义上限，上限 1000000）。`missionId` 给了就把该任务挂在这条编组任务上，任务终态自动回报给它（完成 → 编组任务收尾；失败 → 按中止收尾）；`missionId` 不存在一律拒收（`mission_not_found`，零副作用）。`driver` 标识派单来源；同一项目只有当前活跃 driver 可派单，外部 agent 先调 `stratix_driver_claim` 显式接管。`workspace` 必填并声明隔离工作区（`baseRef` 缺省 HEAD、`branch` 缺省 `stratix/<taskId>`、`retain` 缺省 true）；**`workspace.targetRepo`（可选，@since task_1798354347777_3）= 目标仓**：这条单的 worktree 物化在哪**一份**仓 —— 取值 `server`（缺省语义）或 `world`（下划线拼写 `target_repo` 也收），词表外取值 `invalid_arguments` 拒收；**缺省（不给这个键）不物化** ⇒ 受理、派发、回执与本字段引入前**逐字相同**（= server，Stratix 主仓，零回归：不读归属清单、不做归属判定、回执不带 `target_repo` 键）；显式声明时受理面按拆仓归属清单（`scripts/repo-split/manifest.json`）交叉校验派单方声明的 `allowedPaths`：**纯其它归属**的精确路径或前缀 ⇒ `invalid_arguments` **零副作用拒收**（details `reason=write_scope_outside_target_repo`，报错含仓归属与改派建议；清单判定口径：world 仓是整仓镜像，混合归属的前缀不判死、清单外路径放行）；清单判不了（缺文件 / 不可读 / 坏 JSON / 词表外归属）⇒ **fail-open** 放行并 `console.warn` 留痕（派单链照走）；world 单的派单根解析先按原始实例 id 直查 projectRegistry（字面量直登）、未命中再走 canonical 旧映射；组合根接线缺省白名单（`DEFAULT_WIRING_SCOPE_PATHS`，拆仓后 8 文件）**不并入**归属校验（仍只校验派单方声明的 `allowedPaths`）；回执顶层 `target_repo` 键**显式声明才出现**；脚本侧 `--target-repo` 原样透传；**`workspace.extraRwPaths`（可选，@since task_1797877158370_79）= 附加可写仓路径** —— 这条任务要在**任务工作区之外**的另一个仓里干活（world 仓 / LPC 素材仓）时点名它（绝对路径数组；禁 `..` 段、禁 `.git` 段、禁 `/`、禁落在 `/proc`·`/dev` 之下，非法即 `invalid_arguments` 零副作用拒收）⇒ 沙箱给那些仓各开一个**可写**洞，worker 在里面 `git switch -c` / `git commit` 写 `.git/refs` 不再撞只读根（真机 `task_1797865668123_59`：m97「工作区即 world 仓」任务连提两问阻塞，父会话只能手工把 world 仓克隆进 `execution/data/world-clone` 才解堵）；缺省（不给这个键）= 不带 ⇒ 沙箱可写清单与本字段引入前**逐字相同**（零回归）；它只扩**可写面**，写范围审计（G2）语义一字不动 —— G2 仍只判**任务工作区内**的越界，附加可写仓里的改动不在那个 diff 里；**附加可写仓里的改动另有归属**：由**附加仓改动审计**按仓留痕（@since task_1797886639168_12 —— 派单时拍基线 ⇒ 交付时算差集 + 并上提交面路径，按仓记未跟踪 / 已跟踪脏改 / 提交面三段路径事实与计数，零改动如实记零且**交付回执不带键**）；`workspace.extraRwScope`（可选）可按仓声明「只许改这些子路径」⇒ 落在声明之外的路径记越界项（没声明的仓 ⇒ 整仓合法，只留痕不判死）；该审计**不改写 G2 的判定**，只是把 G2 看不见的那一面补上留痕（该条仓的交付仍由那条仓自己的流程验收）；`allowedPaths`（非空）与 `verificationCommands`（非空）必填、`forbiddenPaths` 可缺省 `[]`，它们是持久化交付合同（worker done 后在 worktree **仓根**逐条真实执行 —— 命令里的相对路径按仓根写：正例 `python3 scripts/tests/test_x.py`，反例 `tests/test_x.py`）。**写范围通配口径（v1.77）**：仅支持**尾缀** `dir/**` —— 合同入参面归一化时展开为等价目录前缀 `dir`（裸 `**`、`dir**`、`reports/*`、段中间 `**`、`*.md` 等其它含 `*` / `?` 形态 `invalid_arguments` 拒收并点名原条目）；覆盖判定按**路径段**前缀比（`src/a` 压住 `src/a/b/c`，不压住 `src/a/bc`），预检判定层（`deliverable-intent.isPathPrefix`）对尾缀 glob 条目按同一语义折叠（`dir/**` ⇔ `dir`、裸 `**` ⇔ 仓根全仓），其余通配一律按字面（不做完整 glob 引擎）—— 归一层与判定层同一把尺。
> **错误**：`unknown_character` / `character_not_in_active_instance` / `character_unbound` / `agent_not_installed` / `character_offline`（可重试）/ `task_capacity_exceeded`（可重试）/ `driver_not_active` / `mission_not_found` / `invalid_arguments`（prompt 为空或超长、title 为空 / 含换行 / 超 80 码点、timeoutMs / idleTimeoutMs / provisionTimeoutMs / maxOutputEvents / baselineCommandTimeoutMs 越界、origin 非法、顶层未知字段 —— 下划线拼写（mission_id / timeout_ms）会被拼写归一层归一成驼峰后照收，schema 之外的真未知字段一律拒收）。
> **组合根接线缺省写域**（@since task_1797513034002_65）：合同面缺省放行一组「接线常客」文件（渲染/Electron 组合根、网关组合根、服务启动与任务执行接线、MCP 工具注册与端口类型）——显式清单已盖住的不重复追加（幂等），`forbiddenPaths` 盖住（或落在其内）的不放行（forbidden 压制优先），其余按普通路径前缀授权：门禁的 forbidden 优先与越界判死语义一字不动，禁写文件与清单外文件照旧判 `write_scope_violation`。清单与派生纯函数在 `src/core/dispatch/delivery-contract.ts`（`DEFAULT_WIRING_SCOPE_PATHS` / `deriveDefaultWiringScopePaths`），`stratix_task_assign` 与 `stratix_task_enqueue`/`stratix_task_claim` 两条派单通道同源装配。
> **脚手架临时目录**（@since task_1797609965342_7）：验证脚手架临时文件放 `<仓根>/.stratix-scratch/` 或 `/tmp`，不要裸放工作区根 —— `.stratix-scratch/` 按约定**允许产生、不入交付**（仓根 `.gitignore` 已忽略；写范围审计整目录豁免并留痕 `scratchExclusions`），收尾时自动清空；目录外其余路径照旧按合同判 `write_scope_violation`。
> **环境产物排除 `workspace.environment_excludes`**（@since task_1798573079346_1 · mission_1798572022726_45）：prepWorkspace 相位把**已知环境产物模式**写进任务 worktree 真正认的 git exclude 文件（主检出共用目录的 `info/exclude`，与凭据预置同一写口与落点解析）—— worker 的 `git add -A` 增量提交纪律不再把验收链物化的环境噪声卷进 WIP 提交（实证 task_1798569526236_40：`npm run -s typecheck` 物化 dev-fallback-manifest.json + node_modules 软链 + `.git-local/`，54+25 例全绿的业务交付被环境噪声连坐拒收）。**默认清单代码内置**（合同不写死）：`node_modules`、`scripts/repo-split/dev-fallback-manifest.json`、`.git-local/`、`.stratix-scratch/` —— 每条 prep 任务**无条件**写入（幂等：重复 prep 不重复写行；已有 exclude 内容追加不覆盖）。`workspace.environment_excludes`（可选，请求键 camelCase `workspaceExcludePaths` 也收）是**追加**清单：形状 `[{ pattern: "worktree 内相对路径" }]`（目录条目带尾斜杠整树排除；禁绝对路径 / `..` 段 / `.git` 段 / 反斜杠，**未知键当场 `invalid_arguments` 拒收** —— 与 `parseTaskCredentialPresets` 同一范式，上限 32 条）。生效机制是 **git 自己认 exclude** ⇒ 产物根本不进索引与 untracked 枚举（`ls-files --others --exclude-standard` 认 exclude），G2 交付审计的触点集合因此不含环境产物 —— **审计尺一字未动**：这是「产物没被写进 git」的事实结果，不是给越界开后门（forbidden 优先与越界判死语义不变，业务路径照旧判罚）。排除写不进去 ⇒ fail-fast，任务不派出（与凭据预置同一铁律）。脚本侧 `--workspace-exclude-path` 透传（可重复，trim 后原样透传，形态裁决留在 MCP）。
> **派单前交付路径预检**：带 `missionId` 时，只从该编组 `brief.deliverables` 结构化字段（**有效值** —— 世界态建单值 ⊕ `stratix_mission_update` 改过的那几段）保守提取 repo-relative 文件与目录 token，**按读 / 写意图分档**后逐条检查 `allowedPaths` 路径段前缀覆盖；任一漏列即 `invalid_arguments` 零副作用拒派并点名条目，不扫描 `requirements` / `acceptance`，提取不到路径则不拦。
> **通配残段守卫**（@since task_1798577569358_3 · mission_1798575544564_13）：`brief.deliverables` 分词面**不支持 glob 形态**（仅尾缀 `/**` 折叠是 allowedPaths 授权面的写法，不属于本分词）—— 散文里 `package*.json` 这类通配词元内部的断点残段（如 `.json/vendor/`）不是真路径，**不提取**：候选起锚处前字符是 glob 元字符（`*` / `?`）**且**再往前紧贴 ASCII 字母/数字/下划线（「字词直接粘着星号」的通配断点）⇒ 跳过；强调记号（`*reports/x.md*`）的前字符虽是 `*` 但再往前是空白/标点，真路径照常提取。why 不是放宽校验：真非法通配符（`package*.json` 进写范围合同）由合同归一层（`normalizeTaskDeliveryContract`）照旧拒收，判据一字不动 —— 这道守卫只管「散文分词不产幻影」，幻影项因此不进派单预检与交付点验清单。事故原型（mission_1798572022726_45 checkpoint 三连）：`禁止碰 package*.json/vendor/主检出。` 被旧分词切成幻影 token `.json/vendor/` ⇒ ①派单回退「brief.deliverables 交付路径未被 allowedPaths 覆盖：「.json/vendor/」」②交付点验假缺项「缺 1/4 项交付物：.json/vendor/」。判据两侧同源（`src/stratix-gateway/mcp/tools/deliverable-intent.ts` 的 `followsWildcardMetacharacter` 与 `scripts/stratix-dispatch.py` 的 `_follows_wildcard_metacharacter`），同一份合同两层看到同一批 token。
> **读 / 写意图分档**（v1.69，@since mission_1797384301306_34 · task_1797386391433_32）：判据只有一份（`src/stratix-gateway/mcp/tools/deliverable-intent.ts`）—— ① **显式 readPaths 段**（`readPaths:` / `read_paths:` / `只读路径:`，或三个反引号包着的 readPaths 围栏块）段内的路径一律读语义；② **行内读语义标记**（先读 / 只读 / 仅读 / 通读 / 阅读 / 查阅 / 参考 / 参照 / 术语按 / 术语以 / 遵循 / 依照 / 比照）：该行**只有**读标记 ⇒ 行内路径全算读；该行同时有写标记（交付 / 产出 / 输出 / 生成 / 新建 / 创建 / 修改 / 改动 / 改写 / 删除 / 追加 / 提交 / 发布 / 合入 / 落地 / 写入 / 写）⇒ 按「路径前面最后一个标记」定（读标记 ⇒ 读、写标记 ⇒ 写）；③ 一行里没有任何标记 ⇒ 全算写（**与旧口径逐字一致** —— 认不出的情形宁可多拒一次，也不放过真越界）。**读语义路径不是写授权**：只被**分开记账**（拒派时 `details.readDeliverables` 如实列出），**不会**被并进 `allowedPaths` —— G2 交付审计（`auditTaskWriteScope`）的裁决口径逐字不变（真写那些路径照样判 `write_scope_violation`）。既有拒单场景一个都不放宽：写语义路径漏列仍照旧拒。
> **派单前验收命令输出副作用预检**（v1.78，@since task_1797515427097_81 · mission_1797506992990_50）：验收命令**自己**往仓里写文件同样撞写范围审计 —— 实证 `task_1797504576321_19`：worker 按合同跑 `scripts/check-python-selftests.mjs`，该脚本自身往仓内 `reports/release-acceptance/` 落了 10 份取证文件；合同 `allowedPaths` 未含该根 ⇒ `write_scope_violation` ⇒ 任务 failed、编组 `mission_1797503725679_13` 连坐 cancelled（整轮白跑约 18 分钟）。既有交付路径预检只看 `brief.deliverables`，看不见验收命令自己的落点（fail-open 盲区）。判据只有一份（`src/stratix-gateway/mcp/tools/verification-output-scope.ts`；脚本层 `scripts/stratix-dispatch.py` 同名判定与文案**逐字同源**），按**分型**裁：① **显式输出路径**（`default_root` 之外的 `explicit_output` 分型：命令用 `--out` / `--json` 把仓内路径写死成输出、且该路径不在 `allowedPaths` 内）⇒ `invalid_arguments` **零副作用**拒派，`details.reason=verification_output_scope_violation`、`details.findings` 逐条点名（命令 / 脚本 / 输出路径）；② **已知检查脚本的缺省报告根**（命令触发的脚本，其仓内报告输出根不在 `allowedPaths` 内 —— 起步映射：`scripts/check-python-selftests.mjs` ⇒ `reports/release-acceptance`，别名 `verify:python-selftests`）⇒ **警告放行**（脚本落点随 `STRATIX_DATA_DIR` 与参数变，预检判不准它会不会真写进仓 —— 宁少支持、不误杀），`console.warn` 留痕且回执带 `verification_output_scope` 键（`status=warned` / `findings` / `warning` 原文）；零命中时**连键都不带**（回执形状与旧版逐字不变）。识别不出已知脚本 ⇒ 零命中（放行，不误伤既有合同）。G2 交付审计（`auditTaskWriteScope`）的事后裁决语义一字不动。
> **派单前合同↔验收一致性预检**（v1.83，@since task_1797734010972_71 · mission_1797725381009_5）：从**验收命令 + 交付要求**反推「必须动」的**强制触点**，与生效 `allowedPaths` 求差 —— 差集非空 ⇒ **警告 + 补合同建议**（**非阻断**，单照派；`console.warn` 留痕 + 回执带 `contract_acceptance_consistency` 键：`status=warned` / `findings`（逐条点名路径 + 成因 + 证据）/ `forbidden_conflicts` / `suggested_allowed_paths` / `auto_extended` / `warning` 原文），差集为空 ⇒ 零干扰零告警（回执**连键都不带**，形状与旧版逐字不变）。判据只有一份（`src/stratix-gateway/mcp/tools/contract-consistency.ts` 的「合同↔验收一致性预检」一节 —— 纯判定层，仓内容由调用方注入的仓视图提供），五条反推规则：① **零残留 `git grep` 命中面**（验收命令里的否定式断言 `! git grep …` / `git grep … && exit 1` / `-z "$(git grep …"` ⇒ 命中文件必须改；散文目录 `docs/**` / `reports/**` 不判）；② **交付要求点名的落点**（任务指令 + `brief` 的 requirements / acceptance / deliverables 三段；**意图分档**（与 `deliverable-intent.ts` 的读/写分档同源）：禁改语境（红线）与**纯读引用**（跑 / 读 / 参照 / 按 XX 文档 / 术语按 / 对照 / 实证引用、命令参数形态如 `npx tsc -p tsconfig.x.json`）**都不算落点**；写域声明（「只许动：…」= 许可范围）也不算落点；**目录级提及被同正文的精确文件路径收窄**（不推断整目录是强制触点）；占位符与仓外路径不提取。纯读引用降级成 `readReferences`（**看得见但不进差集、不连坐**）；**引文**（历史证据引用：路径是**历史工件形态** —— `reports` 之下 `artifacts/<task_id>/…` 或文件名就是历史任务号（`reports/weak-model/task_<id>.md`）—— **且**所在句是实证 / 背景 / 必读清单这类**引用语境**）**也不算落点**（同样降级成 `readReferences`，**不进** `suggested_allowed_paths`；实证 m4：brief 里的「交付信封 changes=[]、workspace.diff 空」是**信封字段名**提及，被「裸词 ⇒ 仓内唯一同名文件」解析到一份历史探针工件上 ⇒ 误建议扩写域）；写标记**直接支配**该路径时（「产出 reports/x.md」）⇒ 仍是写落点（降噪不许降过头）；③ **路由挂载连带面**（需求点名的新路由文件按网关约定落 `src/stratix-gateway/api/routes/<name>.ts`；被拆路由的挂载字面量 ⇒ 钉着该挂载点的文件）；④ **编译依赖闭包**（真的 `import` / `jest.mock` 了强制触点模块的文件）；⑤ **验收 0 失败波及的测试**（引用强制触点模块的测试文件）。事故三连：① `task_1797684978433_28`（R4 一句话建队向导）真机证据目录 `reports/live/**` 不在合同 ⇒ 15 个文件越界、编组连坐 cancelled；② `mission_1797713884137_13` R1（`task_1797712743974_1`）合同漏列 `adapters/dsh.ts`（还把它列进了 `forbiddenPaths`）⇒ 合同自相矛盾；③ `mission_1797693619888_90`（`task_1797723473637_3`）零残留验收强制改 `api/routes/lra.ts` / `tests/contract/rest-face.test.ts` / `tests/stratix-gateway/AgentOrchestrationService.test.ts` 三个合同外文件。**红线不动**：落在 `forbiddenPaths` 内的强制触点只报「合同自相矛盾」，**永不放宽**、也不并进 `allowedPaths`。**自动并入**是可选开关 `autoExtendAllowedPaths`（布尔，**缺省 false** = 只警告不改合同；显式 true 才把建议并进 `allowedPaths`，并的只是写范围，红线项照旧不并）。判不了（不在 git 仓 / git 不可用）⇒ 空仓视图 ⇒ 只判文本面、零误伤。G2 交付审计（`auditTaskWriteScope`）的事后裁决语义一字不动。
> **基线预检 `baselinePreflight`**（v1.67，@since mission_1797349682683_64 · baseline-preflight-default-fast）：字符串枚举 `fast | all | off`，**缺省 `fast`**。`fast` 只在 `baseRef` 对应的临时基线 worktree 里串行实跑「快速档」验收命令 —— 判据是确定性前缀表（trim 后整词前缀）：`npm run typecheck` / `tsc` / `npx tsc` / `npx eslint` / `eslint` 五条；`npm run typecheck:clean` 这类只共享前缀字符的命令不算（脚本名词表开放，秒级无法静态担保）；jest / `npm test` / build 等长套件一律跳过（不实跑、不算失败），它们仍由 G2 交付门禁在任务 worktree 内真实执行 —— 预检跳过 ≠ 验收放水。`all` 全部命令实跑（旧 `true` 语义，长套件场景显式选它）；`off` 完全不跑（旧 `false` 语义，回退口径）。**`baselineCommandTimeoutMs`**（下划线别名 `baseline_command_timeout_ms`）控制实跑的每条命令独立上限：整数，合法区间 **[1000, 600000] 毫秒**，缺省 **300000**；全树 `npx tsc -p tsconfig.build-backend.json --noEmit` 实测约 60–90 秒，缺省 300 秒用于容纳环境波动。非整数或越界即 `invalid_arguments` 零副作用拒收。任一实跑命令非 0 或超时同样零副作用拒派，`details.reason=baseline_verification_failed` 不变，`details.results` 带每条序号 / 命令 / 退出码 / `timedOut`（超时杀为 `true`，真失败为 `false`），失败 message 区分「命令超时」与「退出码」；临时基线 worktree 与产物用后即清。`true` / `false` 旧拼写按未知值 `invalid_arguments` 拒收（键名逐字纪律同样适用于取值，不做静默兼容）。
> **报告落盘纪律（边跑边写 · v1.88 补 · @since task_1797854573942_16）**：任务指令 / `brief.deliverables` 里点名报告落点（如 `reports/weak-model/<taskId>.md`）时，同时写明「**报告在门禁通过后、快照前落盘（边跑边写）**」—— 门禁一过就写第一版报告、提交前把报告落盘、全程边跑边写，不要攒到最后一次写。why：真机 m35（`task_1797849834803_21`）门禁全绿后死在「写交付报告」步（墙钟 38min 判死）——那一刻**交付快照已成形**（登记处 head 提交 `d3d0f3a9` 在册）但**报告还没落盘**，父会话手里只有一份口头交代；报告先落盘 ⇒ 快照里就带着报告，复核与并回都有据可依。落点必须在 `allowedPaths` 里，否则撞 `write_scope_violation`（门禁裁决语义一字不动）。相位判据与并回通道见 §3.8 与 §2.64。
> **凭据预检**：claude-code 属登录态/配置文件通道，`requiredEnv` 为空名单；本机 Claude CLI 认证由 `~/.claude/settings.json` 的 env 提供，不依赖服务进程环境变量。
> **写路径参数化 `instance`**（@since task_1797322410195_8 · mission_1797235013353_49）：显式给出 = 本次派单要落在**哪本项目副本** —— 按那一本副本取名册、判容量（每副本口径）、判驱动权；并要求承接角色**确实归属**那一本，不是 ⇒ `invalid_arguments` **零副作用**拒收（`details.reason=character_instance_mismatch`，details 带 `requested_instance` / `character_instance` / `characterId`）—— 派下去落在别的副本 = 写路径失真。**不给 = 沿用既有口径**（按角色归属副本解析），行为与回执**逐字不变**（回执里没有 `instanceId` 这个键）。空串按参数错误拒收（空串 ≠ 缺省：缺省会悄悄按角色归属派出去）。落点仍由 core 的规则说了算（`target.instanceId ?? scopeOf(state.activeInstanceId)`，`src/core/task/manager.ts`）—— 本参数是**显式声明 + 校验**，不改 core 契约。
> **角色「不存在」分两档**（v1.22）：`unknown_character` = `state.characters` 与 characters 表两处都查不到；`character_not_in_active_instance` = 角色**在档**、但不在当前活跃副本的世界态里（有界面客户端切走了副本 / 退到大厅，整份替换把它换出了 store）。两档**都是拒绝**（守门不放宽）；后者 `retryable:false`，失败信封的 `error` 在四元组之外带 `details`（`characterId` / `character_instance` / `active_instance`，后两者可为 `null`），hint =「让界面切回该角色所在的副本，或重启服务（开机会从快照与库整份恢复名册）；不要换 id 重试」。

**inputSchema**

{
  "type": "object",
  "properties": {
    "character": { "type": "string", "description": "角色 id（见 stratix_registry）。" },
    "prompt": { "type": "string", "minLength": 1, "maxLength": 20000, "description": "任务指令原文。上限 20000 码点（MAX_TASK_PROMPT_LEN）。" },
    "title": { "type": "string", "description": "目标标题（可选）：trim 后 1..80 码点、不含换行。给了就作为需求全文的首行一级标题（\"# <标题>\" + 空行 + prompt 原文）随任务落库，任务看板与结果信封的 goalTitle 用它；不给时 prompt 逐字节不变，标题由 prompt 首句推导。长度按 trim 后的码点裁决（在本工具的 handler 里做一次；schema 不再按原值判长度）。" },
    "missionId": { "type": ["string", "null"], "description": "关联的编组任务 id（必须来自 stratix_mission_create 的回执或 stratix_world_snapshot 的 missions 列表）；缺省 = 普通派发。id 不存在 → mission_not_found（拒收，不建单）。键名写 missionId 或等价的下划线拼写 mission_id 都收（拼写归一层归一后进实现）；两个拼写同时给取 missionId 并在回执里点名。" },
    "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 3600000, "default": 600000, "description": "这条任务每轮 CLI 执行的超时（毫秒），首轮与续段都生效；缺省 600000，上限 3600000。" },
    "idleTimeoutMs": { "type": "integer", "minimum": 0, "maximum": 3600000, "description": "连续无输出判死阈值（毫秒）。缺省不启用；传 0 使用推荐默认 180000；正整数为自定义阈值，上限 3600000。" },
    "provisionTimeoutMs": { "type": "integer", "minimum": 1, "maximum": 3600000, "description": "openclaw 型执行体的受理段（provision）快速失败窗口（毫秒，可选，@since task_1798591680085_7）。受理段＝首个非 accepted 事件之前的窗口；缺省不发送 → 运行时缺省 120000ms；正整数原样透传，上限 3600000。" },
    "maxOutputEvents": { "type": "integer", "minimum": 0, "maximum": 1000000, "description": "非终态输出事件数预算。缺省不限；传 0 使用默认 10000；正整数为自定义上限，上限 1000000。" },
    "workspace": {
      "type": "object",
      "properties": {
        "baseRef": { "type": "string", "description": "基点 ref，缺省 HEAD；派发时固定为 commit。" },
        "branch": { "type": "string", "description": "新分支名，缺省 stratix/<taskId>。" },
        "retain": { "type": "boolean", "default": true, "description": "终态后是否保留目录；false = 保存现场后回收（分支与登记不删）。" },
        "extraRwPaths": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "附加可写仓路径（绝对路径数组，可选，@since task_1797877158370_79）：这条任务要在**任务工作区之外**的另一个仓里干活（world 仓 / LPC 素材仓）时点名它 —— 沙箱给这些仓各开一个**可写**洞（worker 在里面 git switch / commit 写 .git/refs 不再撞只读根）。校验：必须绝对路径、禁 \"..\" 段、禁 \".git\" 段、禁 \"/\"、禁落在 /proc 与 /dev 之下；非法即 invalid_arguments 零副作用拒收（不建单、不建工作区、不起 CLI）。缺省（不给这个键）= 不带 ⇒ 沙箱可写清单与本字段引入前逐字相同。下划线拼写 extra_rw_paths 也收（拼写归一层归一后进实现）。" },
        "extraRwScope": { "type": "array", "items": { "type": "object", "properties": { "repo": { "type": "string", "minLength": 1, "description": "附加仓绝对路径（必须已列进 extraRwPaths）。" }, "scopePaths": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "该仓内允许改动的路径前缀（仓内相对；尾缀 /** 折成目录前缀）。" } }, "required": ["repo", "scopePaths"], "additionalProperties": false }, "description": "附加仓的**写域声明**（可选，@since task_1797886639168_12）：声明某个附加可写仓里**允许改动的子路径** —— 交付时对附加仓的改动扫描按这份声明判越界（落在声明之外 ⇒ 越界并留痕；没声明的仓 ⇒ 整仓合法，只留痕不判死）。形状：[{ repo: \"/abs/path\", scopePaths: [\"assets\", \"src/foo/**\"] }]；repo 必须**已列进** extraRwPaths（没点名过的仓沙箱不开洞），scopePaths 是**仓内相对**路径前缀（尾缀 /** 折成目录前缀；禁绝对路径 / \"..\" 段 / 其它通配）。下划线拼写 extra_rw_scope / scope_paths 也收。缺省（不给这个键）= 不声明 ⇒ 各附加仓整仓合法。" },
        "targetRepo": { "type": "string", "enum": ["server", "world"], "description": "目标仓（可选，@since task_1798354347777_3）：这条单的 worktree 物化在哪**一份**仓 —— server（缺省语义，Stratix 主仓）或 world（Stratix World 仓：拆仓规划的 UI / HUD / Electron / 画布份，worktree 物化在 projectRegistry 按 projectId 直登的 world 项目检出）。词表外取值 invalid_arguments 拒收；下划线拼写 target_repo 也收（拼写归一层归一后进实现）。缺省（不给这个键）= 不物化 ⇒ server 语义，受理、派发、回执与本字段引入前逐字相同（零变化：不读归属清单、不做归属判定、回执不带 target_repo 键）。显式声明时受理面按拆仓归属清单（scripts/repo-split/manifest.json）交叉校验派单方声明的 allowedPaths：纯其它归属的精确路径或前缀（清单判定口径：world 仓是整仓镜像，混合归属的前缀不判死、清单外路径放行）⇒ invalid_arguments 零副作用拒收（报错含仓归属与改派建议）；清单判不了（缺文件 / 不可读 / 坏 JSON / 词表外归属）⇒ 放行留痕（派单链照走）。回执顶层 target_repo 键显式声明才出现。" }
      },
      "additionalProperties": false
    },
    "allowedPaths": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "允许写入的 repo-relative 精确文件或目录前缀；仅尾缀 dir/** 支持通配（归一化展开为等价目录前缀 dir），reports/*、段中间 **、*.md 等其它含 * 或 ? 的形态 invalid_arguments 拒收并点名原条目；禁止绝对路径、..、反斜杠和 .git。" },
    "forbiddenPaths": { "type": "array", "items": { "type": "string", "minLength": 1 }, "default": [], "description": "禁止写入的 repo-relative 精确文件或目录前缀；仅尾缀 dir/** 支持通配（归一化展开为等价目录前缀 dir），其余含 * 或 ? 的形态拒收；优先级高于 allowedPaths，缺省 []。" },
    "verificationCommands": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "worker done 后在任务 worktree 仓根逐条真实执行的交付验证命令；全部 exit 0 才可 completed。路径按仓根写：正例 python3 scripts/tests/test_x.py，反例 tests/test_x.py（缺 scripts/ 前缀）。" },
    "baselinePreflight": { "type": "string", "enum": ["fast", "all", "off"], "default": "fast", "description": "基线预检档位（v1.67）：fast（缺省）只在临时基线 worktree 实跑快速档命令（npm run typecheck / tsc / npx tsc / npx eslint / eslint 整词前缀），jest / npm test 等长套件跳过不实跑（仍由交付门禁 G2 真实验收）；all 全部实跑（旧 true 语义，长套件场景显式选它）；off 完全不跑（旧 false 语义）。任一实跑命令非 0 或超时即 invalid_arguments 零副作用拒收，details.results 带各条退出码与 timedOut 归因。true / false 旧拼写拒收。" },
    "baselineCommandTimeoutMs": { "type": "integer", "minimum": 1000, "maximum": 600000, "default": 300000, "description": "基线预检每条实跑命令的独立上限（毫秒），合法区间 [1000, 600000]，缺省 300000。全树 npx tsc -p tsconfig.build-backend.json --noEmit 实测约 60–90 秒，缺省 300 秒可留出环境波动余量。非整数或越界即 invalid_arguments 零副作用拒收。" },
    "autoExtendAllowedPaths": { "type": "boolean", "default": false, "description": "「合同↔验收一致性预检」的自动并入开关（v1.83）：显式 true 时，把验收命令 / 交付要求蕴含的强制触点（零残留 grep 命中面、点名的落点、路由挂载连带面、编译依赖闭包、测试影响面）自动并进 allowedPaths（回执 contract_acceptance_consistency 记 auto_extended 与并入清单）。缺省 false = 只警告 + 给补合同建议，不改合同。forbiddenPaths 里的强制触点**永不放宽**（只报「合同自相矛盾」，请派单方裁决）。差集为空 ⇒ 零告警、回执连键都不带。" },
    "origin": { "type": "string", "enum": ["mcp", "agent", "script"], "default": "mcp", "description": "审计来源（取值 mcp / agent / script；ui 不接受）。缺省按调用通道记为 mcp；agent 经 MCP 派单必须显式传 agent。" },
    "idempotencyKey": { "type": "string", "minLength": 1, "maxLength": 200, "description": "幂等派单键；同键重复提交返回首次任务。" },
    "idempotencyKey": { "type": "string", "minLength": 1, "maxLength": 200, "description": "idempotencyKey 的 snake_case 别名。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份。" },
    "instance": { "type": "string", "minLength": 1, "description": "本次派单要落在哪本项目副本（写路径参数化，@since task_1797322410195_8）。显式给出时按那一本副本取名册、判容量、判驱动权，并要求承接角色确实归属那一本 —— 不是 ⇒ invalid_arguments 零副作用拒收（details.reason=character_instance_mismatch）。不给 = 按角色归属副本解析（既有口径逐字不变）。空串按参数错误拒收。" }
  },
  "required": ["character", "prompt", "workspace", "allowedPaths", "verificationCommands"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1754..._3",
  "character": { "id": "ch_kimi", "name": "Kimi", "agent_kind": "kimi" },
  "status": "queued",
  "title": "熔断可观测口补齐",
  "mission_id": null,
  "driver": "external:mcp",
  "origin": "agent",
  "idempotency_key": null,
  "idempotent_replay": false,
  "timeout_ms": 600000,
  "idle_timeout_ms": null,
  "max_output_events": null,
  "workspace": {
    "base_ref": "HEAD", "branch": "stratix/task_1754..._3", "retain": true,
    "allowed_paths": ["src/app"], "forbidden_paths": [], "verification_commands": ["npm test"] },
  "queued_at": 1754000000000,
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1754..._3" } },
  "wait": { "tool": "stratix_task_wait", "args": { "taskId": "task_1754..._3" } } } }
```

（`title` = 派单方给的目标标题（trim 后）；没给为 `null`，此时标题由需求全文首句推导。`idempotent_replay` = true 表示这是同一幂等键的重放，回执只回显**本次调用**给的 `title`。`instanceId` = 本次派单落在哪本项目副本 —— **只在显式传了 `instance` 时才出现**（不给时没有这个键，既有回执逐字不变）。）
**`run_receipt` 条件附加段（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）**

> **何时出现**：**幂等命中重放**（`idempotent_replay=true`）且那条单**跑过 run** 时才带 —— 重放要回答「我那次派单到底受理了没、原 run 是哪个」；答不上来就**如实不带**（键整个缺席，**绝不造**默认回执）。首派（`idempotent_replay=false`）**不带**这一段（那一刻还没起 run）。
> **两条腿**：① **进程内腿** —— app 层 task-service 的那本台账（组合根经新可选端口 `McpHost.runReceiptByIdempotencyKey` 注入；公共端点与副驾端点同一个实例）；② **跨重启腿** —— 工具层直读持久层 `task_run_receipts` 表（按**幂等键**查「**首次**派发那一轮」）。进程内那份**新于**库里那份时**以进程内为准**（受理那一刻就落库 ⇒ 库里的行可能停在受理那一刻）。
> **判不了就说判不了**：表还没建 / 库不可用 / 行坏了 ⇒ 如实「没有回执」，**不打断**重放，也**绝不造**默认回执（回执是**旁挂**事实）。

| 键 | 形状 | 说明 |
|---|---|---|
| `run_id` | `string` | 本轮（最近一次派发）的 runId —— 传输层事件上的那个。 |
| `first_run_id` | `string` | 该任务**首次**派发那一轮的 runId（幂等重放口径：回查指回**原 run**，不是最新那次）。 |
| `state` | `"accepted"` \| `"done"` \| `"error"` | 受理 ≠ 完成：`accepted` = 进程已拉起、本轮在跑；`done` = 本轮成功收尾；`error` = 出错收尾。 |
| `kind` | `string` | 受理时的 adapter 种类。 |
| `seq_max` | `number` | 该 run 观测到的最大 seq（流内从 1 连续递增）。 |
| `event_count` | `number` | 该 run 观测到的事件条数。 |
| `accepted_at` | `number`（条件键） | 受理时刻（epoch ms）—— 有受理事实才有。 |
| `settled_at` | `number`（条件键） | 收尾时刻（epoch ms）—— `done` / `error` 才有。 |
| `updated_at` | `number` | 回执更新时间（落库时刻，epoch ms）。 |

**映射**：`HudCommand.task.assign`（`src/core/types.ts` 第 1133 行）→ `core/task/manager` → app 层 `task-service` 出队执行。

**边界补充**：`timeoutMs` 是**执行期**超时，属 app 层执行器口径（`src/app/services/task-service.ts` 的 `DEFAULT_TASK_TIMEOUT_MS = 600_000`），不进 core 契约（core 契约文件零 IO，见 `src/core/types.ts` 文件头禁止事项 4）；若执行器尚未支持单任务超时，服务端按缺省 600000 执行并在回执里回显实际生效值。**守门说明**：core / app 侧守门（`guardTaskCharacter`）在**出队时**裁决，不满足时任务落 `failed`（状态里看得见原因）；MCP 侧在**入队前**做同一份守门的前置检查，不满足直接以错误码拒绝 —— 省一次轮询、错误更明确，且**不改变 app 层的裁决权**（app 侧仍会再守一次）。

### 2.3 `stratix_task_status`

**description**

> 读取一条角色任务的当前状态与结果摘要。
> **何时用**：派单后查进展；任务回报完成时取结果。
> **何时不用**：只想知道"还有谁在忙" —— 用 `stratix_world_snapshot`；要取消一条排队中的任务 —— 用 `stratix_task_cancel`。
> **边界**：`includeOutput=false`（缺省）时 `output` 是**摘要**（core 侧 `CharacterTask.output` 本就只存摘要，上限 2000 码点）；`includeOutput=true` 时取 SQLite 里的**全文**（可能很长，仅在确需原文时用）。任务处于 `awaiting_approval` 时额外返回 `plan`（计划草稿，待用户裁决；此时任务不会自行继续）。
> **库兜底**：优先读 `WorldState.tasks`；在办残单沿用既有按需收编，终态或不可收编的 id 再按 id 回读 SQLite 的 `character_tasks` 同一行。库行命中返回与 store 版同形的信封并标 `from_store=false`（store 命中为 `true`），`status` / `failureCode` / `output` / `missionId` 等字段从库行投影；库兜底只读，不改写、不装载任务。store 与库两处都没有（含 GC 已删除库行）才回 `task_not_found`。
> **错误**：`task_not_found` / `internal_error`（库读失败）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string" },
    "includeOutput": { "type": "boolean", "default": false, "description": "true = 返回执行结果全文；false = 只回摘要。" },
    "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…，认领回执里的 scopeToken）的第二种载体：没有 Authorization 头载体能力的调用方随每次调用携带（v1.40 起本工具也声明，SAC FIX5 · R3-03 半边）。与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）。" }
  },
  "required": ["taskId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1754..._3",
  "character": { "id": "ch_kimi", "name": "Kimi" },
  "status": "completed", "failureCode": null, "from_store": true, "mission_id": "mission_1753..._1",
  "created_at": 1754000000000, "started_at": 1754000010000, "ended_at": 1754000075000,
  "output": "已补 3 条单测：…（摘要，截断至 2000 码点）", "output_truncated": true, "plan": null,
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1754..._3" } } } }
```

**映射**：优先只读 `WorldState.tasks`（`src/core/types.ts` 第 937 行）；在办残单按需收编，终态或不可收编的 id 未命中时回读 SQLite 的 `character_tasks` 表。`includeOutput=true` 时读取库行全文。
**`run_receipt` 条件附加段（@since task_1797970004686_6 · Agent 兼容 S4 读面接线）**

> **何时出现**：这条任务**跑过 run** 时才带（键与字段清单与 §2.2 的 `run_receipt` 段**同一份**）—— 让查单的人直接看见「这一轮受理了没、跑到第几个 seq」。**没跑过 run ⇒ 连键都不带**（零回退：没回执的任务详情形状与此前**逐字不变**）。
> **两条腿**：① **进程内腿** —— app 层 task-service 的那本台账（新可选端口 `McpHost.runReceipt`；公共端点与副驾端点同一个实例）；② **跨重启腿** —— 工具层直读持久层 `task_run_receipts` 表（按 taskId）。进程内那份**新于**库里那份时**以进程内为准**；读不出来（表还没建 / 库不可用 / 行坏了）⇒ 如实「没有回执」，**不打断**查询。

**`reconcile_death` 条件附加段（task_1797404420493_35 · R1；本节由 task_1797413847832_41 R2 续作补齐文档）**

> **何时出现**：三个条件**同时**满足才带 —— ① 任务死于跨重启对账（`output` 串首前缀 `重启对账判死：` ⇒ `failureCode` 自动读出 `reconciled_after_restart`）；② 宿主挂了对账判死只读读口 `taskReconcileDeaths`（生产实现 = gateway 组合根在 restore 对账时的回执快照，容量上限 200 条，裁最旧）；③ 该读口对这条任务查到回执。任一不满足 ⇒ 字段整个不出现（**缺口如实**：绝不造默认值假装对过账）。字段缺省不代表「没对过账」，只代表「本进程没有判死留痕可给」。
>
> **形状**：`reconcile_death` = 判死回执的 `details` 逐键展开 + 顶层 `reason`（从回执顶层带过来）。判死回执顶层与手工 `stratix_task_cancel` 成功回执的 8 字段（`task_id` / `status` / `previous_status` / `stopped` / `idempotent` / `reason` / `output` / `poll`）字段级同形 —— 新字段全部收在 `details`，顶层零新增。

| 键 | 形状 | 说明 |
|---|---|---|
| `channel` | 常量 `"workspace_reconcile"` | 走的哪条通道。 |
| `reconcile_reason` | `string` | 机器可读死因码（判据 six-bucket 的 reason，如 `worker_gone_no_wip`）。 |
| `reconcile_detail` | `string` | 人话补充（判据的 detail）。 |
| `applied` | `boolean` | `true` = 本通道落的库；`false` = 既有通道已落终态，本通道只留痕。 |
| `terminal_before_channel` | `boolean`（条件键） | `true` = 通道跑到时行已是终态（绝不改写历史）。`applied=false` 的幂等命中时给出；applied 分支不带。 |
| `observed_status` | `string`（条件键） | 通道观测到的相位（行已终态时给）。applied 分支不带。 |
| `evidence` | `object` | 三方证据摘要（判死那一拍的事实快照）。 |
| `observed_at` | `string`（ISO 8601） | 本通道留痕时刻。 |
| `reason` | `string` | 失败原因（= 回执顶层 `reason`，带对账时刻与三方证据摘要；与 `output` 同文）。 |

`evidence` 键清单（名册 / 进程 / 工作区三方）：

| 键 | 录型 |
|---|---|
| `roster_status` | `TaskStatus \| null`（名册相位） |
| `worker_pid` | `number \| null`（`null` = 无存活 worker） |
| `session_id` | `string \| null` |
| `ledger_active` | `boolean`（投递台账是否记在途） |
| `worktree_directory` | `string \| null` |
| `worktree_branch` | `string \| null` |
| `has_work_evidence` | `boolean`（工作区是否有干活痕迹） |

> **notes**：① 字段方言遵守 §2.0.1 —— 入参 camelCase（`taskId`），返回键 snake_case（`task_id` / `reconcile_death` 内的键同款）；② `reconcile_death` 缺席 ≠ 没对过账，只代表本进程没有判死留痕可给；③ 判死回执的完整形状守卫见 `src/stratix-gateway/mcp/__tests__/reconcile-death-channel.test.ts`。

### 2.4 `stratix_task_cancel`

**description**

> 取消或停止一条角色任务：排队中的直接撤掉；在跑的**受控停止**（真的叫停 CLI 进程）。
> **何时用**：派错了单、任务不再需要（排队中 → 撤掉）；任务卡住 / 长时间没产出，想让它停下来（在跑 → 受控停止）。
> **何时不用**：任务已终态 —— 历史不改写（回 `task_not_cancellable`）；要停一条**评估自循环** —— 自循环走既有 evaluation halt（`POST /api/tasks/:taskId/evaluation/halt`），本工具不代劳、也不冒名。
> **边界**：`queued` → 撤掉（不产生结果输出，`output` 恒为「任务在排队时被取消」）；`running` / `awaiting_approval` → 受控停止：中止那一轮执行 → CLI 进程树被杀 → 任务按既有语义收尾为 `failed`（**不新增状态**），现场（worktree / diff / log）保留，角色占位释放后同角色队列继续跑。停止需要**当前副本的活跃 driver 身份**（否则 `driver_not_active`）与副本归属（不在当前副本的任务按 `task_not_found` 拒）。重复停止是幂等的 —— 第二次不会二次收尾，回执里 `idempotent=true`。挂着**进行中的评估自循环**时拒绝普通停止（`task_not_cancellable`，自循环的停止归既有 evaluation halt）；自循环状态**读口不可用**时同样拒绝停止（`internal_error`）—— 确认不了「没有进行中的自循环」就不停（fail-closed，不靠猜测放行）。
> **错误**：`task_not_found` / `task_not_cancellable` / `driver_not_active` / `invalid_arguments` / `internal_error`（本进程没有执行环，或自循环状态读口不可用）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "description": "任务 id（派单回执里给的那个）。" },
    "reason": { "type": "string", "maxLength": 200, "description": "停止原因（一句话，会写进任务失败原因 ⇒ 审计可见）；缺省 = 「任务已被受控停止」。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份。" }
  },
  "required": ["taskId"],
  "additionalProperties": false
}
```

**返回（成功 · 排队取消）**

{ "ok": true, "data": {
  "task_id": "task_1754..._4", "status": "cancelled", "previous_status": "queued",
  "output": "任务在排队时被取消",
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1754..._4" } } } }
```

**返回（成功 · 受控停止）**

{ "ok": true, "data": {
  "task_id": "task_1754..._4", "status": "failed", "previous_status": "running",
  "stopped": true, "idempotent": false, "reason": "任务已被 driver「external:mcp」请求停止：卡住了",
  "output": "已中断：任务已被 driver「external:mcp」请求停止：卡住了",
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1754..._4" } } } }
```

**映射**：
- `queued` → `HudCommand.task.cancel`（`src/core/types.ts` 第 1146 行）→ `core/task/manager.ts` 的 `cancelTask`，其结构化结果区分 `not-found` 与 `not-queued`（`TaskCancelOutcome`）。
- `running` / `awaiting_approval` → app 层注入端口 `TaskService.stopTask`（`src/app/services/task-service.ts`）—— **权威实现只有这一份**：它持有那一轮执行的 `AbortController`，中止后走既有传输层语义（`AbortSignal` → `killTree` → `error{code:'aborted'}` → 既有失败收尾），因此终态是既有的 `failed`，失败原因前缀沿用既有的「已中断：」（结果信封的 `failureCode` 仍是既有的 `aborted`，不新增错误码）。`awaiting_approval` 没有 CLI 在跑 ⇒ 释放审批占位、消费 continuation，按既有失败路径收尾一次。
- **评估自循环边界（fail-closed）**：停止前先读同进程任务结果读口（`McpHost.taskResults`）确认这条任务**没有**进行中的自循环 —— 读口只有**明确**回报「没有」才放行；读口缺席 / 抛错 / 读不到该任务的结果信封 ⇒ **无法确认** ⇒ 拒绝停止（`internal_error`，任务状态不改写），因为「任务已死、自循环还在跑」是半截现场。宿主连 `stopTask` 都没有（既缺读口又缺执行环）⇒ 走既有的「本进程没有执行环」错误，不新增状态、不新增工具。

### 2.5 `stratix_mission_create`

**description**

> 新建一条编组任务（mission）并指派给一组战场单位；默认一次性完成"建任务 → 指派 → 接单开工"，直接进入 `running`。
> **何时用**：需要多个角色协同完成一件事（一个写代码、一个审阅、一个出文档）。
> **何时不用**：只派一个人 —— 用 `stratix_task_assign`；只想查现有编组任务 —— 用 `stratix_mission_status`；任务已经建好、只是卡在待确认 —— 用 `stratix_mission_confirm` 放行；建错了要撤掉 —— 用 `stratix_mission_cancel`。
> **边界**：`units` 是战场单位 id 列表（可空；空 = 草稿任务，不会自己开工）。战场单位 id 是 `unit_character_` 前缀（用 `stratix_registry` 查 `units` 段）；传**角色 id**（`character_` 前缀）也能建 —— 名册里**唯一**命中就自动映射成它的战场单位（回执的 `units_mapped` 记下这次映射），**解析不到 / 匹配到多个 ⇒ 明确拒绝**并列出候选 id（不再静默落一条没人能确认的草稿）；形状既不像单位 id 也不像角色 id ⇒ `invalid_arguments`（hint 指名该传什么）。单位 id 不存在时**静默剔除**并在 `dropped_units` 里报数（不猜、不报错）。`autoConfirm=false` 时任务停在 `pending` 待确认 —— 用 `stratix_mission_confirm` 放行开工、用 `stratix_mission_cancel` 撤掉（core 口径：`confirm` 只认 `pending`）。`autoConfirm=true` 时若有效名单为空（`units` 为空或单位 id 全不存在），任务接不了单 —— **不建档**（零副作用：名册里不留孤儿草稿），回 `illegal_transition` 并说明为什么没建成；建档后才暴露的失败一律回滚撤下，错误里带 `missionId` 供调用方收尾。编组任务上限 100 条，超限拒绝新建。
> **units 的解析口径**（`src/stratix-gateway/mcp/tools/unit-roster.ts`，mission_1797351184284_76）：名册里真实存在的单位 id 原样用；`character_` 前缀当**角色 id** 解析（精确 id 命中 ⇒ 唯一；否则按角色名 / id 前缀匹配，一个都没匹配上 ⇒ 解析不到，匹配到多个 ⇒ 不唯一）；`unit_` 前缀当战场单位 id（战场上没有的按既有口径静默剔除）；其它形状 ⇒ 拒绝。**只做映射与拒绝，不建档** —— 失败零副作用。
> **正文与依赖**：`brief` 是这条任务的结构化正文契约（`requirements` 需求 / `acceptance` 验收标准 / `deliverables` 交付物 / `constraints` 约束），四段皆可选，**只记不校验**（不会自动写进派单 prompt）。`dependsOn` 是前置编组任务 id 列表（上限 32）：**带依赖的编组会在依赖满足前拒绝 `confirm`** —— 任务停在 `pending`，回执的 `blocked_by_dependencies` 报出还差哪几个前置（这是**正常结果**，不是失败：任务已建成，只是还不能开工）。
> **错误**：`invalid_arguments`（title 为空或超长 / brief 段名非法或超长 / `dependsOn` 超 32 条 / `units` 条目形状不对或角色 id 解析不到、匹配到多个）/ `mission_capacity_exceeded`（可重试；容量口径与 core 同一把尺子：上限按**每副本**只数**在办**编组任务 —— 终态历史（done / cancelled）不算满，由 core 在建单时先丢终态腾位；全是在办任务、腾不出位置才拒）/ `illegal_transition`。

**inputSchema**

{
  "type": "object",
  "properties": {
    "title": { "type": "string", "minLength": 1, "maxLength": 200, "description": "任务标题。core 只校验非空，200 码点上限是 MCP 侧自设（防超长标题进状态广播）。" },
    "units": { "type": "array", "items": { "type": "string" }, "maxItems": 256, "description": "指派的战场单位 id 列表（unit_character_ 前缀；用 stratix_registry 查 units 段）。上限 256（MAX_SELECTION_SIZE）。传 character_ 前缀的**角色 id**也行：名册里唯一命中就自动映射成它的战场单位。" },
    "autoConfirm": { "type": "boolean", "default": true, "description": "true = 内部完成建任务→指派→接单开工（落到 running）；false = 停在 pending 待确认（用 stratix_mission_confirm 放行）。" },
    "brief": {
      "type": "object",
      "properties": {
        "requirements": { "type": "string", "maxLength": 500, "description": "需求：要做什么（做什么算满足需求）。" },
        "acceptance": { "type": "string", "maxLength": 500, "description": "验收标准：怎样算做完 —— 这条任务\"算不算做完\"的判据。" },
        "deliverables": { "type": "string", "maxLength": 500, "description": "交付物：交什么出来（文件 / 报告 / 结论）。" },
        "constraints": { "type": "string", "maxLength": 500, "description": "约束：不能碰什么 / 必须怎么做。" }
      },
      "additionalProperties": false,
      "description": "任务本身的结构化正文契约（四段皆可选；只记不校验，不会自动写进派单 prompt）。"
    },
    "dependsOn": { "type": "array", "items": { "type": "string" }, "maxItems": 32, "description": "前置编组任务 id 列表（上限 32）。前置未收尾时本任务不被允许确认（core 守门）。" }
  },
  "required": ["title"],
  "additionalProperties": false
}
```

> brief 四段各 500 码点上限是 **MCP 侧自设**（与 title 的 200 码点同理）：正文随 `MissionView` 进状态全量广播，而编组任务上限 100 条 —— 四段无界的正文能把一次广播撑爆。

**返回（成功）**

{ "ok": true, "data": {
  "mission_id": "mission_1753..._1", "title": "重构路由层", "phase": "running", "auto_confirm_applied": true,
  "units": [ { "id": "unit_kimi", "name": "Kimi" }, { "id": "unit_codex", "name": "Codex" } ],
  "dropped_units": 0, "created_at": 1754000000000,
  "brief_fields": [ "requirements", "acceptance" ],
  "depends_on": [ "mission_1752..._1" ],
  "next": { "tool": "stratix_task_assign", "args": { "missionId": "mission_1753..._1" }, "hint": "派具体任务时带上 mission_id，任务终态会自动回报到这条编组任务" },
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1753..._1" } } } }
```

**返回（成功 · 传了角色 id，发生映射）**

```json
{ "ok": true, "data": {
  "mission_id": "mission_1753..._3", "title": "重构路由层", "phase": "running", "auto_confirm_applied": true,
  "units": [ { "id": "unit_character_1753..._1", "name": "砚青" } ],
  "dropped_units": 0,
  "units_mapped": [ { "from": "character_1753..._1", "to": "unit_character_1753..._1", "character_id": "character_1753..._1", "character_name": "砚青" } ],
  "created_at": 1754000000000,
  "next": { "tool": "stratix_task_assign", "args": { "mission_id": "mission_1753..._3" }, "hint": "派具体任务时带上 mission_id，任务终态会自动回报到这条编组任务" },
  "poll": { "tool": "stratix_mission_status", "args": { "mission_id": "mission_1753..._3" } } } }
```

- `units_mapped` 是**审计说明**（mission_1797351184284_76）：调用方给了角色 id、工具把它映射成战场单位时，逐条记下"给了什么 → 映射成什么 → 对应哪个角色"—— 事后查"这条单到底派给了谁"不用猜。**没发生映射就不出这个键**。

**返回（成功 · 依赖未满足，`confirm` 被 core 拒绝）**

{ "ok": true, "data": {
  "mission_id": "mission_1753..._2", "title": "进攻北门", "phase": "pending", "auto_confirm_applied": false,
  "units": [ { "id": "unit_codex", "name": "Codex" } ],
  "dropped_units": 0, "created_at": 1754000000000,
  "depends_on": [ "mission_1752..._1" ],
  "blocked_by_dependencies": [ "mission_1752..._1" ],
  "next": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1753..._2" }, "hint": "前置任务收尾后用 stratix_mission_confirm 放行这条（依赖未满足时确认会被 core 拒绝）" },
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1753..._2" } } } }
```

- `auto_confirm_applied` 的口径是"**autoConfirm 真的生效了吗**"（落到 `running` 才算生效）—— 依赖未满足时它是 `false`，不糊报"已自动开工"。
- `brief_fields` 只报**记了哪几段**（段名列表）：正文是调用方刚发来的，原样回灌是浪费上下文（§1.4）。
- `dependsOn` 回**core 实际记下的**那一份（归一后：去重 / 丢自依赖 / 截断到 32）。

**映射**（一次调用内部串起三步，见 §1.2）：

```
mission.create ──▶ mission.assign ──▶ mission.confirm(accept)
                                         └─ core 内部合并 decide + start → running
```

对应 `HudCommand` 的 `mission.create` / `mission.assign` / `mission.confirm`（`src/core/types.ts` 第 1009–1016 行）。`brief` / `dependsOn` 随 `mission.create` 命令透传给 core（`mission.create` 的载荷字段 `brief` / `dependsOn`），归一（trim / 丢空段 / 去重 / 丢自依赖）在 core 的 `machine.ts` 里做 —— MCP 不另写一份规则。

**`autoConfirm=false` 时这条链只走到 `mission.assign`**（任务停在 `pending`）：放行由 `stratix_mission_confirm`（§2.14）接手 —— 走的是**同一条** `mission.confirm` 命令、同一套 core 守门；建错了要撤掉则由 `stratix_mission_cancel`（§2.15）接手。

### 2.6 `stratix_mission_status`

**description**

> 读取编组任务（mission）的状态；带 `missionId` 读单条，不带则列出最近的编组任务。
> **何时用**：查一条编组任务的进展与它下面的角色任务；回话前确认"这件事推进到哪了"。
> **何时不用**：查单个角色的任务 —— 用 `stratix_task_status`；查全场忙闲 —— 用 `stratix_world_snapshot`。
> **边界**：只读。列模式默认返回最近 20 条（`limit` 可调，上限 100），按创建时间倒序；被截断时 `truncated=true`。单条模式附带该任务下的角色任务摘要（任务 id、承接角色、状态），并读回 `brief`（结构化正文）与 `checkpoints`（append-only 记账行，全量，上限 64 条）—— 写进去的契约与记账都读得回来。
> **父子审计读回面（v1.14）**：单条模式同时回 `parent_id`（作为子任务时）/ `instanceId`（有才出现）/ `decomposition`（core 原样审计记录，有才出现）/ `children`（按记录顺序投影 `key / id / title / phase / dependsOn / instanceId`；记录声明但名册缺失的子任务以 `missing:true` 标出，不静默消失）/ `aggregation`（调 core 的同一份 `evaluateParentMissionCompletion`：`allowed` + 完整 `incomplete_child_ids`，含 cancelled / 缺失 / 跨副本子任务；无子任务恒 `allowed=true`、空数组）。列表模式每条可附 `parent_id` / `child_count`（均为单值，无界输出零风险）。
> **保留期（v1.53 补齐，task_1797182697845_38）**：名册**每副本 100 条**（`MAX_MISSIONS`，广播体积铁律）—— **在办的一条不丢**，终态历史按**收尾先后**排队，腾位子（建单 / 拆解）时丢的是**最早收尾**的那条。因此：① 刚关单（`done`）的编组任务**立刻可查**（§2.22 回执里的 `poll` 建议成立）；② 早已收尾、被挤出名册的历史查不到，回 `mission_not_found`（错误文案与 `hint` 说清这一条，不让调用方猜）；③ `stratix_world_snapshot` 的 `missions` 段与本工具读的是**同一份名册** ⇒ 可见集合一致（仅排序口径不同：本工具列表模式按创建时间倒序，snapshot 按名册序）。
> **读哪本副本（R3 · task_1798717413810_4）**：本工具与 `stratix_mission_ready` / `stratix_copilot_status` / `stratix_unmerged_deliveries` **同一口径** —— 缺省读**驾驶面沙盒**（`wsp_sandbox`），**不随界面当前所在副本 / 大厅态变**（界面退大厅那一刻活 store 被整份换空，这份读数照样是沙盒那份；显式给 `instanceId` 才读目标副本）。why：读面若跟着界面视图态走，界面一切副本 / 一退大厅，整份读数就被换空（2026-12-31 真机事故：`stratix_mission_ready` 从 7 条 pending 变 0）。**写面不在这条口径内** —— 会改相位 / 改交付的那些工具仍读活 store（写哪本看哪本）。
> **错误**：`mission_not_found` / `invalid_arguments`。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionId": { "type": ["string", "null"], "description": "缺省 = 列出最近若干条编组任务。" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20 },
    "instanceId": { "type": "string", "description": "项目实例 id（副本）；缺省为驾驶面沙盒（wsp_sandbox）—— 不随界面当前所在副本 / 大厅态变（R3 · task_1798717413810_4）。" }
  },
  "additionalProperties": false
}
```

**返回（成功 · 单条）**

{ "ok": true, "data": {
  "mission": { "id": "mission_1753..._1", "title": "重构路由层", "phase": "running", "unit_count": 2, "created_at": 1754000000000,
    "units": [ { "id": "unit_kimi", "name": "Kimi" }, { "id": "unit_codex", "name": "Codex" } ],
    "brief": { "requirements": "拆掉旧总线", "acceptance": "单测全绿" },
    "checkpoints": [ { "at": 1754000000000, "note": "派两人出门，先探北门" } ],
    "checkpoint_count": 1, "checkpoint_limit": 64 },
  "tasks": [
    { "id": "task_1754..._3", "character": { "id": "ch_kimi", "name": "Kimi" }, "status": "completed" },
    { "id": "task_1754..._4", "character": { "id": "ch_codex", "name": "Codex" }, "status": "running" } ],
  "task_totals": { "total": 2, "completed": 1, "running": 1, "failed": 0 } } }
```

**映射**：只读 `WorldState.missions` + 按 `CharacterTask.missionId` 关联 `WorldState.tasks`。

**读回面（v1.8 补齐）**：单条模式回 `brief` 正文与 `checkpoints` 全量（`brief` 缺省时该字段不出现；`checkpoints` 恒为数组，未记账时为空数组；顺序即记账顺序，旧 → 新）。**brief 读回的是有效值（v1.69 增补）** = 世界态的建单值 ⊕ `stratix_mission_update` 改过的那几段（账本里的 brief 覆盖，逐段合成，口径唯一一份 `mergeMissionBrief`）—— 改过的 brief 读得回来，`stratix_task_assign` 的交付路径预检判的也是这份。why 必须有这一面：经 MCP 写进去的契约与记账若读不回来，就成了"只写不读"的审计流 —— 调用方只能靠 create 回执里那句 `brief_fields`（只报段名）猜正文。`checkpoint_limit` 与 `stratix_mission_checkpoint` 回执里的 `checkpoint_limit` 同值（core 的 `MAX_MISSION_CHECKPOINTS` = 64，超限丢最旧；读面另兜一层尾截断，只回最新 64 条）。

**父子审计读回面（v1.14 补齐，随 §2.21）**：`stratix_mission_decompose` 写进去的父子树同样要读得回来 —— 单条模式的 `decomposition`（core 原样审计记录）/ `children`（按记录顺序投影）与 `aggregation`（父聚合验收门的实时判定，**与 core `completeMission` 落库前守门是同一个函数** `evaluateParentMissionCompletion`，读回说 allowed 与 core 放行 complete 是同一份口径；v1.57 起分两层 —— 读回 = **证据面**照实列、关单 = **裁决面**剔已结算，两份出处都在 `src/core/mission/machine.ts`，见 §2.22）。声明但缺失的 child 以 `missing:true` 可读：父任务卡在聚合门时，调用方必须能看见"是谁挡的"，不能"看不见就当没有"。

### 2.7 `stratix_chat_send`

**description**

> 给指定角色发一轮对话，等这一轮回复回来。
> **何时用**：提问、讨论、澄清需求 —— 需要来回对话而不是一次性交付。
> **何时不用**：要一份确定的产出物 —— 用 `stratix_task_assign`（任务有结果摘要、有超时、有归档）；要多人讨论 —— 先 `stratix_mission_create` 编组，再各自发消息。
> **边界**：本工具**同步等一轮**（受服务端单轮超时约束），返回该轮回复文本（超过 2000 码点截断并标 `reply_truncated`）。同一角色同时只允许一轮在跑；已有轮次在跑时返回 `chat_busy`，**不静默丢弃**。对话历史不随本工具返回（历史在 UI 抽屉与落库表里）；MCP 侧目前没有读对话历史的工具，别去找不存在的名字。
>
> **注（v1.8 修正）**：本描述原先指向"扩展位 `stratix_chat_history`" —— 该工具只在 §4.2 的**预留命名位**表里登记，**尚未实现**，tools/list 里没有它（悬空引用：agent 会按图索骥扑空）。也不能改指 `stratix_session_get`：角色对话的消息本体在 `chat_messages` 表里，不在会话事件流里（会话侧只有一条空的 `round` 记账事件），`session_get` 读不到对话正文。
> **错误**：`unknown_character` / `character_not_in_active_instance` / `character_unbound` / `agent_not_installed` / `character_offline`（可重试）/ `chat_busy`（可重试）/ `invalid_arguments`。
> **角色「不存在」分两档**（v1.22，与 §2.2 同一份守门）：在档但不在当前活跃副本的世界态里 ⇒ `character_not_in_active_instance`（`retryable:false`，信封带 `details`）；两处都查不到 ⇒ `unknown_character`。

**inputSchema**

{
  "type": "object",
  "properties": {
    "character": { "type": "string", "description": "角色 id（见 stratix_registry）。" },
    "message": { "type": "string", "minLength": 1, "maxLength": 8000 }
  },
  "required": ["character", "message"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "message_id": "msg_1754..._7",
  "character": { "id": "ch_kimi", "name": "Kimi" },
  "status": "completed",
  "reply": "路由层重构已完成，改动集中在 src/hud/bridge/bus-adapter.ts…",
  "reply_truncated": false, "duration_ms": 8420, "session_id": "sess_9f2c…" } }
```

**映射**：app 层 `chat-service`（`src/app/services/chat-service.ts` 的 `ChatService.send(characterId, text)`）；单轮超时沿用其默认档（`DEFAULT_CHAT_ROUND_TIMEOUT_MS`），超时的轮次按失败语义回报（`status` 非 `completed`，附失败原因）。注意 `HudCommand.chat.send`（`src/core/types.ts` 第 1081 行）是**给外部会话（link）**用的，不是给角色发消息 —— 两者不可混用，MCP 侧只走角色会话。

### 2.8 `stratix_registry`

**description**

> 列出工作台上"可操作的对象"：可用的 CLI agent、角色名册、战场单位名册。
> **何时用**：第一次派单前查"有哪些角色、分别绑的是哪个 CLI、谁在线"；拿到 `unknown_character` 错误后查该用哪个 id。
> **何时不用**：查任务进展 —— 用 `stratix_task_status` / `stratix_mission_status`；查总体忙闲分布 —— 用 `stratix_world_snapshot`。
> **边界**：只读。返回三段：`agents`（本地 CLI agent 探测结果）、`characters`（角色名册：id、名字、绑定的 agent 种类、等级、在线位）、`units`（战场单位：id、名字、关联角色、忙闲）。**不含**角色人设全文与外部会话凭据。列表按 id 字典序稳定排序。
> **活跃副本**（v1.22）：`active_instance_id` = 当前活跃副本的 id（大厅态为 `null`）。名册只列**活跃副本世界态里**的角色 —— 角色在档、但它所在的副本被切走了时，它不在这份名册里（派单 / 对话会得到 `character_not_in_active_instance`，见 §2.2）。
> **错误**：`internal_error`。

**inputSchema**

{ "type": "object", "properties": { "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…，认领回执里的 scopeToken）的第二种载体：没有 Authorization 头载体能力的调用方随每次调用携带（v1.40 起本工具也声明，SAC FIX5 · R3-03 半边）。与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）。" } }, "additionalProperties": false }
```

**返回（成功）**

{ "ok": true, "data": {
  "agents": [
    { "kind": "claude-code", "tier": "T1", "installed": true, "status": "installed", "version": "2.1.0" },
    { "kind": "kimi", "tier": "T1", "installed": true, "status": "installed", "version": null } ],

  "characters": [
    { "id": "ch_kimi", "name": "Kimi", "agent_kind": "kimi", "level": 7, "online": true, "unit_id": "unit_kimi" } ],
  "units": [ { "id": "unit_kimi", "name": "Kimi", "character_id": "ch_kimi", "status": "busy", "online": true } ],
  "totals": { "agents": 2, "characters": 1, "units": 1 },
  "active_instance_id": "wsp_sandbox" } }
```

**映射**：只读 `WorldState.detectedAgents` / `WorldState.characters` / `WorldState.units`（`src/core/types.ts`）；`active_instance_id` 读 `WorldState.activeInstanceId`（v1.22）。

### 2.9 `stratix_mission_checkpoint`

> **排序位**：第 7 位（插在 `mission_status` 之后、`registry` 之前 —— `mission` 域的工具聚在一起；条目号 §2.9 按「只加不删」追加在末尾）。

**description**

> 往一条编组任务上记一条检查点 —— append-only 的一行记账（这一刻发生了什么）。
> **何时用**：长任务推进过程中留下可追溯的痕迹 —— 派了谁、卡在哪一步、阶段性结论是什么。
> **何时不用**：想写任务本身的契约（需求 / 验收标准 / 交付物）—— 那是 `brief`（`stratix_mission_create` 的 `brief` 段），不是记账；只想看任务当前相位 —— 用 `stratix_mission_status`。
> **边界**：记账**不改相位**（`draft` / `pending` / `confirmed` / `running` 都能记）；终态（`done` / `cancelled`）拒绝，回 `mission_terminal`（终态不改写历史，与 core 的终态铁律同口径）。`note` 上限 500 码点（MCP 侧自设，防超长文本进状态广播）；每条任务最多留 64 条（core 的 `MAX_MISSION_CHECKPOINTS`，超限丢最旧）。记账是**静默**的（成功与否都不发通知 —— 记账是高频后台动作，逐条通知会冲垮通知队列）。
> **错误**：`mission_not_found`（任务不存在）/ `mission_terminal`（任务已收尾）/ `invalid_arguments`（`note` 为空或超长）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionId": { "type": "string", "minLength": 1, "description": "编组任务 id（见 stratix_mission_status）。" },
    "note": { "type": "string", "minLength": 1, "maxLength": 500, "description": "这一刻发生了什么（一行记账）。上限 500 码点（MCP 侧自设）。" }
  },
  "required": ["missionId", "note"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "mission_id": "mission_1753..._1", "title": "重构路由层", "phase": "running",
  "note": "派两人出门，先探北门", "at": 1754000000000,
  "checkpoint_count": 1, "checkpoint_limit": 64,
  "next": { "tool": "stratix_task_assign", "args": { "missionId": "mission_1753..._1" }, "hint": "派具体任务时带上 mission_id，任务终态会自动回报到这条编组任务" },
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1753..._1" } } } }
```

**映射**：`HudCommand` 的 `mission.checkpoint`（`src/core/types.ts`）→ core 的 `mission.checkpointMission`（追加一条 `{ at, note }`，不改相位，终态由 core 拒绝）。**回执自己核实**：core 的记账是**静默**的（成功与否都不发通知），所以工具在命令之后**回读状态**核对这条记账真的落上了 —— 没落上就如实报 `internal_error`，绝不假装成功（与 `stratix_mission_create` 的"回读核对"同一口径）。

**读侧缺口已补齐（v1.8）**：本节原先记着"只读面暂未暴露 `checkpoints` 全量"的缺口 —— `stratix_mission_status` 的单条模式现已回 `checkpoints` 全量（与 `brief` 正文一起，见 §2.6），记账不再是只写不读的审计流。

---

### 2.10 `stratix_session_list`

> **排序位**：第 10 位（`session` 域新开 —— 排在既有九件之后，既有工具之间的相对次序不变；条目号 §2.10 按「只加不删」追加在末尾）。

**description**

> 列出工作台上的会话（会话域摘要）—— 按种类 / 状态过滤，分页取一段。
> **何时用**：想看"最近发生过哪些会话" —— 哪场互聊卡住了、哪条会话被中断了、哪条任务会话跑完了；想拿到一个会话 id 再去拉它的明细。
> **何时不用**：查任务本身的进展与产出 —— 用 `stratix_task_status`；查编组任务 —— 用 `stratix_mission_status`；拉某条会话的事件明细 —— 用 `stratix_session_get`。
> **边界**：只读，不改变任何状态。kind 五选一（`character_chat` 聊天 / `peer_chat` 互聊 / `task_run` 任务 / `mission_run` 编队 / `shell_link` 连接）、status 四选一（`active` / `idle` / `interrupted` / `closed`）；都不给 = 不过滤。按创建时间倒序（最新的在前）；limit 默认 20、上限 100；offset 是**位置**（0 起），给了负数按 `invalid_arguments` 报错而不是悄悄夹成 0。这里只给摘要 —— 事件正文（消息 / 轮次 / 中断原因）不在列表里，要明细用 `stratix_session_get`。
> **错误**：`invalid_arguments`（kind / status 词表外 / limit 越界 / offset 为负）/ `internal_error`（本进程没有会话读口 —— 不回空列表冒充"没有会话"）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "kind": { "type": "string", "enum": ["character_chat", "peer_chat", "task_run", "mission_run", "shell_link"], "description": "只看这一类会话；缺省 = 全部五类。" },
    "status": { "type": "string", "enum": ["active", "idle", "interrupted", "closed"], "description": "只看这一种状态的会话；缺省 = 不按状态过滤。" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20, "description": "本页最多返回几条（默认 20，上限 100）。" },
    "offset": { "type": "integer", "minimum": 0, "default": 0, "description": "从第几条开始（0 起；是位置，不是窗口 —— 负数报错）。" }
  },
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "sessions": { "returned": 2, "total": 5, "truncated": true,
    "items": [
      { "id": "session_peer_chat_1753..._1", "kind": "peer_chat", "title": "互聊：侦察北门",
        "status": "active", "participants": ["agent-a", "agent-b"], "ref_id": null,
        "event_count": 12, "created_at": 1754000000000, "last_event_at": 1754000010000 }
    ] },
  "limit": 20, "offset": 0,
  "next": { "tool": "stratix_session_get", "args": { "sessionId": "session_peer_chat_1753..._1" },
            "hint": "拉这条会话的详情与事件流；要另一条就把 session_id 换成列表里的 id" } } }
```

**分页口径**：`returned` = 本页条数；`total` = 命中过滤条件的总条数；`truncated` = **本页之后还有**别的会话（`total > offset + returned`）—— 只看"本页条数 < 总数"会把翻到最后一页也说成"还有更多"（骗模型的翻页判断）。

**查法链**：`stratix_session_list` → `next` 指向 `stratix_session_get`（拉明细）→ `stratix_session_get` → `poll` 指向它自己（会话推进时再调一次就能看到新事件）。

**映射**：读口 = core 的 `SessionReadPort`（`src/core/session/types.ts:182`）—— **纯回调契约，core 不认存储实现**（零 IO 铁律，与 `SessionPersistPort` 同一纪律）。生产实现 = service 侧 SQLite 的**同进程直读**（`src/stratix-gateway/mcp/context.ts:89` → `src/app/services/persistence/session-reader.ts:44`），数据与 service 侧只读 API `GET /api/storage/sessions` 是同一份。

> **为什么读库而不读 WorldState**：WorldState.sessions 只带**在办会话的摘要**（上限 `MAX_SESSIONS = 200`，且裁掉已关闭的最旧会话），而**事件本体根本不入广播**（性能铁律：广播体积必须有界）。外部 agent 要看的是「发生过什么」，故读面以库为准。
>
> **拓扑合法性**：MCP 与 service 同进程（§0.5）→ 同进程读自己开的库，**不是**第二个进程开同一个库，故不违反铁律 6（SQLite 只由 service 进程打开写）。跨进程读（浏览器 / 外部 client）走 service 侧只读 API。
>
> **stdio 独立入口的例外**：`stratix-mcp --transport stdio` 拉起的是**另一个进程**（没有 service，也没有库）—— 那里的会话工具报 `internal_error`（库未初始化），会话面请在 HTTP 入口（gateway 的 `/mcp`，与 service 同进程）使用。

---

### 2.11 `stratix_session_get`

> **排序位**：第 11 位（`session` 域第二件，紧跟 `session_list`）。

**description**

> 读一条会话：会话摘要 + 事件流的一段（按 seq 正序，从旧到新）。
> **何时用**：想看某场互聊 / 某条会话"到底发生了什么"；查它被中断的原因；往前翻更早的事件。
> **何时不用**：只想知道有哪些会话 —— 用 `stratix_session_list`；查任务的产出全文 —— 用 `stratix_task_status`；查角色档案 —— 用 `stratix_registry`。
> **边界**：只读，不改变任何状态。事件按 seq 正序返回（seq 会话内单调，从 1 起）；limit 默认 50、上限 200；`beforeSeq` 是**游标**（取该序号**之前**的一段，用于往前翻页 —— 把返回的最早一条的 seq 再传回来即可继续往前翻）；会话里更早还有事件时 `has_more=true`。事件正文按事件类型原样返回（`message` 事件带 author / text，`interrupt` 事件带 reason），MCP 不做总结。
> **错误**：`session_not_found`（会话 id 不存在）/ `invalid_arguments`（`sessionId` 为空 / `beforeSeq` 非正整数 / limit 越界）/ `internal_error`（本进程没有会话读口）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "sessionId": { "type": "string", "minLength": 1, "description": "会话 id（见 stratix_session_list）。" },
    "beforeSeq": { "type": "integer", "minimum": 1, "description": "游标：只取 seq 小于它的那些事件；缺省 = 取最新的一段。" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 50, "description": "本页最多返回几条事件（默认 50，上限 200）。" }
  },
  "required": ["sessionId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "session": { "id": "session_peer_chat_1753..._1", "kind": "peer_chat", "title": "互聊：侦察北门",
               "status": "active", "participants": ["agent-a", "agent-b"], "ref_id": null,
               "event_count": 12, "created_at": 1754000000000, "last_event_at": 1754000010000,
               "closed_at": null },
  "events": { "returned": 2, "total": 12, "limit": 50, "before_seq": null, "has_more": true,
              "items": [
                { "seq": 1, "type": "created", "payload": { "title": "互聊：侦察北门", "participants": ["agent-a"] }, "at": 1754000000000 },
                { "seq": 2, "type": "message", "payload": { "author": "agent-a", "text": "北门有人" }, "at": 1754000000500 }
              ] },
  "poll": { "tool": "stratix_session_get", "args": { "sessionId": "session_peer_chat_1753..._1" } } } }
```

**事件分页口径**：事件流按 `seq` **正序**返回（从旧到新）；`total` 取会话摘要的事件计数（会话域的权威计数），`has_more` = 本页最早一条的 seq 不为 1（更早还有事件，可把该 seq 作为下一次调用的 `beforeSeq` 继续往前翻）。

**映射**：同 §2.10 —— 读口 = core 的 `SessionReadPort`（`src/core/session/types.ts:182`），生产实现 = 同进程直读 SQLite（`src/stratix-gateway/mcp/context.ts:89` → `src/app/services/persistence/session-reader.ts:44`）；事件读面用 `SessionEventView`（`src/core/session/types.ts:136` —— 载荷是 `unknown`：读路径不替库校验形状，脏行不该炸掉整页读取）。

**写面缺席（有意）**：本工具**只读**。收尾会话（close）仍不开放（会话域内部的事）—— 只读面与写面的分界见 §3.4。会话域的**写面**工具是 `stratix_session_interrupt`（§2.12）与 `stratix_session_resume`（§2.13）。

---

### 2.12 `stratix_session_interrupt`

> **排序位**：第 12 位（`session` 域第三件，紧跟 `session_get`；条目号 §2.12 按「只加不删」追加在末尾）。

**description**

> 中断一条会话：把进行中 / 空闲的会话显式转成 interrupted，并落一条中断标记事件（会话不再"悄悄没了"）。
> **何时用**：一场互聊卡住或超时了，想让它停下来并留下可见、可查的痕迹；想确认某条会话还活着、要不要叫停。
> **何时不用**：只是想知道有哪些会话、发生过什么 —— 用 `stratix_session_list` / `stratix_session_get`；要取消一条排队中的角色任务 —— 用 `stratix_task_cancel`（中断会话停不住任务）；要断开一条 agent 连接 —— 连接由 agent-link 命令管，MCP 不提供。
> **边界**：只认**互聊**会话（`peer_chat`）—— 其余四类一律 `unsupported_kind`：`character_chat` 是每角色一条长生命周期记录（背后没有在跑的对局可停），`task_run` / `mission_run` 是任务 / 任务单实体的生命周期镜像（随实体终态自动收尾，中断它停不住任务），`shell_link` 是 agent-link 连接的投影（中断它不断开连接）；只有 `active` / `idle` 可中断（已中断 / 已收尾的会话重复中断一律拒绝，历史不改写）；中断只改会话状态并记一条 `interrupt` 事件 —— 不杀进程、不回滚已经产生的消息；中断不等于恢复（续聊是另一件事，本工具不做）。
> **错误**：`session_not_found`（会话 id 不在本进程的状态里）/ `unsupported_kind`（该类会话不支持中断）/ `illegal_transition`（会话已中断或已收尾）/ `invalid_arguments`（`sessionId` 为空）/ `internal_error`（命令没人接管）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "sessionId": { "type": "string", "minLength": 1, "description": "会话 id（见 stratix_session_list）。" }
  },
  "required": ["sessionId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "session_id": "session_peer_chat_1753..._1", "kind": "peer_chat", "title": "互聊：侦察北门",
  "status": "interrupted", "previous_status": "active",
  "event_count": 13, "last_event_at": 1754000020000,
  "poll": { "tool": "stratix_session_get", "args": { "sessionId": "session_peer_chat_1753..._1" } } } }
```

**映射**：落点 = `HudCommand.session.interrupt`（`src/core/types.ts`）→ core runtime 裁决 → `core/session/manager.ts` 的 `interruptSession`（**原子地**「记一条 `interrupt` 事件 + 迁移到 interrupted」）。MCP 侧不另写一套相位判定 —— 投完命令读回 `WorldState.sessions` 核对结果（与 `stratix_task_cancel` 同一纪律）。

**为什么写面看 WorldState、读面看库**：会话**历史**在库（`sessions` / `session_events` 两张表，事件本体不进广播）；而中断的**裁决与落点**在本进程的状态里（manager 写的正是这份 `WorldState.sessions`）—— 库里那条会话本进程未必还在跑（服务重启后不在内存、已收尾被 FIFO 淘汰），对一条不在跑的会话发命令没有意义。故本工具以 `WorldState.sessions` 为存在性判据，找不到即 `session_not_found`（不拿库里那条"历史"冒充"现在在跑"）。

**kind 边界（为什么只认 peer_chat）**：中断的含义是"叫停一场正在进行的对话"，而互聊是唯一一种**会话记录与"正在跑的那场对话"一一对应**的 kind（`agent-chat-service` 开场建会话、超时 / 取消时把它转 `interrupted` —— 这正是"超时即丢"的解药）。其余四类会话背后没有"在跑的东西"：中断它们只会给出误导性的"已中断"。口径与 core 的 resume 策略一致（方案 §8 第一期只做 `peer_chat`）；放宽是纯增量（只加不删），将来别的 kind 真有可停的东西时再放开。

> **与 §3.2 的关系**：MCP 没有"更宽松的通道"这回事 —— 状态机（`core/session/machine.ts` 的 interrupt 分支：只认 `active` / `idle`）对 MCP 同样生效，已中断 / 已收尾的会话一律 `illegal_transition`（历史不改写）。本工具额外加的 kind 边界是**工具面**的收紧（不是放宽），不与状态机冲突。

---

### 2.13 `stratix_session_resume`

> **排序位**：第 13 位（`session` 域第四件，紧跟 `session_interrupt`；条目号 §2.13 按「只加不删」追加在末尾）。

**description**

> 恢复一条被中断的互聊会话：把它转回 active，并把回灌的上文重新喂给参与者（续跑）。
> **何时用**：一场互聊超时 / 被中断了，想让它从断的地方接着聊；想确认这条被中断的会话还能不能续上。
> **何时不用**：只是想知道有哪些会话、发生过什么 —— 用 `stratix_session_list` / `stratix_session_get`；要重新开始一场**新**讨论 —— 恢复是接着原来的聊（带上下文），新开一场不是；要取消一条排队中的角色任务 —— 用 `stratix_task_cancel`（恢复会话停不住任务）。
> **边界**：只认**互聊**会话（`peer_chat`）—— 其余四类一律 `unsupported_kind`：`character_chat` 是每角色一条长生命周期记录（背后没有对局可续），`task_run` / `mission_run` 是任务实体的生命周期镜像（续跑 = 重跑任务），`shell_link` 是 agent-link 连接的投影（续跑 = 重连）；只有 `interrupted` 可恢复（`active` / `idle` / `closed` 一律拒绝，历史不改写）；恢复只改会话状态、回灌上文并重启轮转 —— 不回滚已经产生的消息，也不凭空补写没发生过的发言。
> **错误**：`session_not_found`（会话 id 不在本进程的状态里）/ `unsupported_kind`（该类会话不支持恢复）/ `illegal_transition`（会话不是被中断的）/ `invalid_arguments`（`sessionId` 为空）/ `internal_error`（命令没人接管，或会话历史未接入、回灌不出上文）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "sessionId": { "type": "string", "minLength": 1, "description": "会话 id（见 stratix_session_list）。" }
  },
  "required": ["sessionId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "session_id": "session_peer_chat_1753..._1", "kind": "peer_chat", "title": "互聊：侦察北门",
  "status": "active", "previous_status": "interrupted",
  "event_count": 15, "last_event_at": 1754000030000,
  "poll": { "tool": "stratix_session_get", "args": { "sessionId": "session_peer_chat_1753..._1" } } } }
```

**映射**：落点 = `HudCommand.session.resume`（`src/core/types.ts`）→ core runtime 转发给**恢复端口**（注入件）→ 会话域的 `manager.resume`（`src/core/session/manager.ts`）：**原子地**「翻状态位 `interrupted → active` + 记一条 `resumed` 事件 + 由事件流构建上下文快照」。MCP 侧不另写一套准入判定 —— 投完命令读回 `WorldState.sessions` 核对结果（与 `stratix_session_interrupt` 同一纪律）。

**恢复端口的两副面孔（进程拓扑的必然）**：`session.resume` 的落点是**注入件**，谁持有互聊引擎谁注入 —— 渲染进程注入的是**引擎级**恢复（回灌上文后重启轮转，`src/app/services/agent-chat-service.ts` 的 `resume`）；service 进程注入的是 **core 级**恢复（只翻状态位 + 建快照，互聊引擎不在该进程，见 `src/stratix-gateway/service/stratix-service.ts`）。MCP server 与 service 同进程，故 MCP 走的是 core 级那一档：状态回 `active`、事件流里多一条 `resumed`；**对话本身**由持有引擎的那一侧接着跑。

**没有事件源就不恢复（不空转）**：回灌的前提是能读到这条会话的**事件流**（`manager.resume` 的 `read` 口）。读口缺席时 core **如实拒绝**（状态纹丝不动），MCP 侧据此报 `internal_error` 并说明"会话历史未接入、无法回灌上文" —— 绝不回一个"已恢复"的假回执。

**kind 边界（为什么只认 peer_chat）**：与 §2.12 同一口径（方案 [SESSION-PLAN.md](SESSION-PLAN.md) §8「resume 第一期只做 peer_chat」）：续跑的前提是"背后有一场能接着跑的对局"，互聊是唯一一种会话记录与"正在跑的那场对话"一一对应的 kind。

> **与 §3.2 的关系**：MCP 没有"更宽松的通道"—— 状态机（`core/session/machine.ts` 的 resume 分支：只认 `peer_chat` + `interrupted`）对 MCP 同样生效；不是被中断的会话一律 `illegal_transition`（历史不改写）。

---

### 2.14 `stratix_mission_confirm`

> **排序位**：第 8 位（插在 `mission_checkpoint` 之后 —— `mission` 域的工具聚在一起；条目号 §2.14 按「只加不删」追加在末尾）。
> **v1.9 新增**：`mission` 域的**确认面**（此前确认权只在 UI 面板，外部 agent 造出的 `pending` 编组任务是死路）。

**description**

> 确认一条待确认的编组任务（mission，`pending` 相位）并让它开工 —— 直接落到 `running`。
> **何时用**：`stratix_mission_create` 用了 `autoConfirm=false`（或前置依赖当时没满足）造出停在 `pending` 的编组任务，现在条件具备了，放它开工。
> **何时不用**：任务还没指派任何人（`draft` 相位）—— 没有可确认的编组，调用会被拒并说明；任务已经确认过或在跑 —— 重复确认会被拒（回 `illegal_transition`）；任务已收尾（`done` / `cancelled`）—— 回 `mission_terminal`；想放行一条**角色任务** —— 用 `stratix_task_assign`。
> **边界**：只认 `pending` 相位（core 的 `decide` 口径，工具不另写一套）；确认 = 接单并开工（core 内部合并 `decide` + `start`），不产生终态墓碑。前置依赖未满足时 core 拒绝确认 —— 这**不是失败**：任务还在 `pending`，回执的 `blocked_by_dependencies` 报出还差哪几个前置，等前置收尾后再确认一次即可。确认不派活：确认只是让编组任务开工，具体做什么仍要派带 `missionId` 的角色任务。
> **错误**：`mission_not_found`（任务不存在）/ `illegal_transition`（相位不对：`draft` 无编组可确认 / 已确认过）/ `mission_terminal`（任务已收尾）/ `invalid_arguments`（`missionId` 为空）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionId": { "type": "string", "minLength": 1, "description": "编组任务 id（见 stratix_mission_status）。" }
  },
  "required": ["missionId"],
  "additionalProperties": false
}
```

**返回（成功 · 已开工）**

{ "ok": true, "data": {
  "mission_id": "mission_1753..._1", "title": "重构路由层", "phase": "running", "confirmed": true,
  "units": [ { "id": "unit_kimi", "name": "Kimi" }, { "id": "unit_codex", "name": "Codex" } ],
  "next": { "tool": "stratix_task_assign", "args": { "missionId": "mission_1753..._1" }, "hint": "派具体任务时带上 mission_id，任务终态会自动回报到这条编组任务" },
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1753..._1" } } } }
```

**返回（成功 · 前置依赖未满足，`confirm` 被 core 拒绝）**

{ "ok": true, "data": {
  "mission_id": "mission_1753..._2", "title": "进攻北门", "phase": "pending", "confirmed": false,
  "blocked_by_dependencies": [ "mission_1752..._1" ],
  "next": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1753..._2" }, "hint": "前置任务收尾后再调一次 stratix_mission_confirm（依赖未满足时确认会被 core 拒绝）" },
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1753..._2" } } } }
```

- `confirmed` 的口径是"**确认真的生效了吗**"（相位从 `pending` 走到了 `running` 才算生效）—— 依赖未满足时它是 `false`，不糊报"已开工"。

**映射**：`HudCommand.mission.confirm`（`decision: 'accept'`）→ core 的 `mission.confirmMission`（`decide` + `start` 内部合并 → `running`）。**回执自己核实**：工具在命令之后**回读状态**，比对确认前后的相位 —— 只有"`pending` → `running`"才报成功；相位没动说明这次确认**没生效**（core 拒绝了），按"依赖未满足"或"相位不对"分别如实回报，**绝不假装成功**（与 `stratix_mission_create` / `stratix_mission_checkpoint` 的"回读核对"同一纪律）。

**依赖判定不另写一份**：回执里 `blocked_by_dependencies` 报的是 core 的 `findMissingDependencies`（`core/mission/machine.ts`）算出来的结果 —— MCP 不自己判断"前置满没满"。

---

### 2.15 `stratix_mission_cancel`

> **排序位**：第 9 位（紧跟 `stratix_mission_confirm`；条目号 §2.15 按「只加不删」追加在末尾）。
> **v1.9 新增**：`mission` 域的**撤掉面**（此前外部 agent 造出来的悬空 / 探针编组任务在 MCP 内**无法清理**）。

**description**

> 撤掉一条**还没开工**的编组任务（mission，`draft` / `pending` 相位）—— 它从战场移除，`world_snapshot` 里不再出现；挂着需求门、门卡住了的 `running` 任务走这条工具的**放弃出口**（任务转 `cancelled`，留墓碑）。
> **何时用**：自己建的任务不要了 —— 建错了、只是探针、前置依赖永远等不到的悬空任务；清理掉，别让它挂在战场上。
> **何时用（放弃出口）**：`running` 的编组任务挂着需求门且门没过 —— 待答问题没人能回答、对照被打回又没法返修；放弃后任务转 `cancelled` 留墓碑，门仍在账本里。
> **何时不用**：任务已经开工（`confirmed` / `running`）且不在放弃出口内（没挂需求门，或门已 `passed`）—— 撤任务不等于撤活儿（角色任务还在跑），调用会被拒并说明；任务已收尾（`done` / `cancelled`）—— 终态不改写历史（回 `mission_terminal`）；想放行一条待确认的任务 —— 用 `stratix_mission_confirm`；只想查 —— 用 `stratix_mission_status`。
> **边界**：撤掉只认**从未开工**的相位（`draft` / `pending`，core 的 `canRemoveMission` 守门，工具不另写一套）；放弃出口只认 `running` + 挂着未通过的需求门（按需求门账本查），派的是 core 既有的 `mission.cancel`；撤掉的是任务本身 —— 它占用的单位一并释放，它身上的检查点记账也随任务一起消失（需要留痕就派一条带 `missionId` 的角色任务，别指望编组任务的记账行当历史）。
> **错误**：`mission_not_found`（任务不存在）/ `illegal_transition`（已开工且不在放弃出口内，撤不掉；或叫停没被 core 落地）/ `mission_terminal`（任务已收尾）/ `invalid_arguments`（`missionId` 为空）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionId": { "type": "string", "minLength": 1, "description": "编组任务 id（见 stratix_mission_status）。" }
  },
  "required": ["missionId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "mission_id": "mission_1753..._3", "title": "v3.6 读回验证探针", "previous_phase": "pending",
  "removed": true, "units_released": 0,
  "note": "这条编组任务已从战场移除（world_snapshot 里不再出现），它占用的单位已释放。",
  "poll": { "tool": "stratix_world_snapshot", "args": { "filters": { "domains": ["missions"] } } } } }
```

**返回（放弃出口成功，v1.21）** —— 任务相位是 `running` 且挂着未通过的需求门（`open` / `awaiting_answers` / `rejected` / `malformed`）时：

{ "ok": true, "data": {
  "mission_id": "mission_1796..._7", "title": "挂门的在办编组", "previous_phase": "running",
  "abandoned": true, "gate": { "kind": "requirement-match", "status": "rejected" },
  "note": "这是需求门卡住时的放弃出口：编组任务已叫停（running → cancelled，留墓碑），门仍在需求门账本里。",
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1796..._7" } } } }
```

**映射**：`HudCommand.mission.remove`（v3.6 新增）→ core 的 `mission.removeMission`（守门 `canRemoveMission`：只认 `draft` / `pending`）。**回执自己核实**：工具在命令之后**回读状态** —— 这条编组任务不见了才算撤成功；还在 = core 拒绝了，按当前相位如实回报 `illegal_transition`，绝不假装撤掉。**放弃出口（v1.21）**派的是 `HudCommand.mission.cancel` → core 既有的 `cancelMission`（`running` → `cancelled`，留墓碑）；回读相位不是 `cancelled` 就落到同一条 `illegal_transition` 报错路径，不新造错误码，也绝不假装放弃。

**与 core 的 `mission.cancel` 的分工（两个动作不是一回事，别混用）**：

| 动作 | 语义 | 相位 | 留下什么 |
|------|------|------|---------|
| `mission.remove`（本工具） | **撤掉** —— 这条任务从没开工，什么都没发生，世界态里不必留墓碑 | 只认 `draft` / `pending` | **不留痕**（任务从世界态消失，占用的单位释放） |
| `mission.cancel`（core 既有；UI 的「停止任务」走这条；v1.21 起 MCP 只经本工具的**放弃出口**走它） | **叫停** —— 任务已经开跑过，得有个"被叫停了"的交代 | 任意非终态 → `cancelled`（MCP 面只对「running + 未通过的需求门」派发） | 留一条终态墓碑（历史不改写） |

why 拆成两个动作：**撤任务不等于撤活儿** —— 已开工的任务背后有角色任务在跑，`remove` 一律拒绝（`illegal_transition`）；而终态是历史，改写不得。MCP 只暴露"撤掉从未开工的任务"这一件 —— 外部 agent 的清理需求（清理自己造的悬空 / 探针任务）到此为止，"叫停在跑的编组"是 UI 面板的活儿（§3.3：渲染层操作不通过 MCP 暴露）。**唯一的例外是放弃出口（v1.21，mission_1796698998842_32 R1）**：需求门把一条 `running` 的任务拦下、又没人能回答问题时，撤掉（`mission.remove` 只认未开工）与关单（§2.22 被同一道门拦）都走不通，任务会一直占着在制名额 —— 这时本工具派 `mission.cancel` 让它落到 `cancelled`。通用的叫停（没挂门 / 门已 `passed` 的在跑任务）仍是 UI 面板的活儿，见 `docs/COMMAND-PARITY.md`。

---

### 2.16 `stratix_character_create`

> **排序位**：第 17 位（排在 `stratix_session_fork` 之后 —— `character` 域目前只有这一件；条目号 §2.16 按「只加不删」追加在末尾）。
> **v1.10 新增**：**名册供给面**（此前 MCP 只能读名册不能建名册 —— 空实例上 agent 连派单都发不出去：`task_assign` 必然 `unknown_character`，`mission_create` 只能造永不开工的 `draft`）。

**description**

> 新建一个 agent 角色档案：起名、绑定一种本地 CLI agent（原型）、给一份人设提示词，角色随即出现在名册与战场上。
> **何时用**：名册是空的（或缺人手）时要开工 —— 先建角色，再派单 / 建编组；这是 MCP 侧唯一的名册供给入口。
> **何时不用**：只想看现有名册 —— 用 `stratix_registry`；只想看战场忙闲 —— 用 `stratix_world_snapshot`；角色已经在了、只是要改人设或改名 —— 本工具只建档，不改档（改档走界面）。
> **边界**：`name` 必填（trim 后非空，≤ 24 码点；与现有名册重名按大小写不敏感判定，**重名直接拒绝**）。`archetype` 缺省 `claude-code`（= 绑定的 CLI agent 种类，也就是名册里的 `agent_kind`）；`skinId` 缺省 `default`；`persona` 缺省套 core 的默认人设模板（≤ 2000 码点，MCP 侧自设）。初始等级恒为 1、经验恒为 0（core 建档口径，MCP 不另设参数）。建档即上场：角色落库的同时在战场上多一个单位（`unitId` 一并回给你），可直接拿去指派。
> **错误**：`invalid_arguments`（名字缺失 / 超长 / 重名 / 人设超长 / 原型或皮肤取值非法 / 名册已满）/ `internal_error`。

**inputSchema**

{
  "type": "object",
  "properties": {
    "name": { "type": "string", "minLength": 1, "maxLength": 24, "description": "角色名（必填）。trim 后非空、≤ 24 码点；与现有名册重名（大小写不敏感）会被拒绝。" },
    "archetype": { "type": "string", "enum": ["claude-code", "codex", "opencode", "kimi", "openclaw", "dsh"], "default": "claude-code", "description": "角色原型 = 绑定哪种本地 CLI agent（= 名册里的 agent_kind）。缺省 claude-code。绑定未安装的 CLI 时派单会被拒。" },
    "persona": { "type": "string", "maxLength": 2000, "description": "人设提示词（选填）。缺省 / 空串 → 套 core 的默认人设模板；≤ 2000 码点（MCP 侧自设）。" },
    "skinId": { "type": "string", "enum": ["default", "pixel", "crimson", "forest", "ocean", "sunset", "mono", "aurora"], "default": "default", "description": "皮肤资源键（渲染侧染色用）。缺省 default。" }
  },
  "required": ["name"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "character_id": "character_1753..._1", "unit_id": "unit_character_1753..._1",
  "character": { "id": "character_1753..._1", "name": "Neo", "persona": "你是一名在 Stratix 工作台里干活的本地 coding agent：…",
                 "level": 1, "experience": 0, "agent_kind": "claude-code", "skin_id": "default",
                 "external_session_id": null, "appearance": null, "context_enabled": null },
  "next": { "tool": "stratix_mission_create", "args": { "units": ["unit_character_1753..._1"] }, "hint": "给它起个任务标题就能开工（units 传这个角色的战场单位 id）" },
  "poll": { "tool": "stratix_registry", "args": {} } } }
```

**映射**：`HudCommand.character.create` → core 的 `character/manager.ts` 的 `createCharacter`（建档合法性在 `character/profile.ts` 的纯函数）。**回执自己核实**：工具在命令之后**回读状态** —— 名册里多出新角色才算建成功；没多出来（命令没人接管）按 `internal_error` 如实回报，绝不假装建成功。

**"建档即上场"是 core 的既有语义，不是 MCP 加的**：角色落库的**同一次** `setState` 里，core 把角色投影成战场单位（`character/unit-projection.ts`，单位 id = `unit_<角色 id>`）—— 一次广播两侧同时看到「角色 + 单位」。因此本工具**不需要**另配一件 `stratix_unit_create`：战场单位是角色的投影，不是独立的可建实体。

**准入判定只有一份**：重名与名册上限的**权威裁决**在 core 的 `createCharacter`（同一次 `setState` 内判，防并发抢名）；工具只在发命令**前**做一次快筛（口径直接复用 core 的 `hasDuplicateCharacterName`），好让调用方立刻拿到可读的拒绝理由，而不是"建了但没建成"。

**错误码不新增**：名册已满（`MAX_CHARACTERS = 64` —— **每副本**口径，即当前副本的名册上限；跨副本的落库总量上限另在落库层 `MAX_CHARACTERS_TOTAL`）没有对应的专用错误码（附录 A 只有 `mission_capacity_exceeded` / `task_capacity_exceeded`），故按附录 A 的"不新增码"纪律复用 `invalid_arguments`，并在 `hint` 里说清下一步（先移除不需要的角色再试）—— 复用码的代价是这一档不叫"容量已满"，靠 message / hint 把它说清楚。

**持久化边界**：角色档案的落库由 core 的存档协调器（`app/services/persistence/game-save-coordinator.ts`）按名册 diff 写回 SQLite —— 那条链路挂在**渲染进程**一侧。纯 headless 的 gateway 进程里，MCP 建的角色只存在于内存世界态（进程重启即失），这是 §0.5 拓扑的既有分界，**不是**本工具引入的偏差。

---

### 2.17 `stratix_character_delete`

> **排序位**：第 18 位（排在 `stratix_character_create` 之后 —— `character` 域两件写面挨在一起；条目号 §2.17 按「只加不删」追加在末尾）。
> **v1.11 新增**：**名册清理面**（`stratix_character_create` 的逆向工具 —— 此前名册只进不出：试错 / 评估型 agent 建出来的废角色永远留在名册里，顶到 `MAX_CHARACTERS` 就连正常建档都建不出来）。

**description**

> 删除一个 agent 角色档案：角色从名册消失，它在战场上的单位也一并撤下。
> **何时用**：名册里留着试错 / 废弃 / 出错的角色要清掉（角色建错了、重复了、CLI 换掉了）；名册满了建不出新角色时，先删掉用不上的那些。
> **何时不用**：只想看现有名册 —— 用 `stratix_registry`；只想改角色的名字 / 人设 / 形象 —— 那是改档不是删档；想停掉角色手头的活 —— 用 `stratix_task_cancel`（在跑的任务走受控停止，@since task_252），删角色不撤任务。
> **边界**：`characterId` 必填（要删的角色 id，用 `stratix_registry` 查）。**占用中的角色删不掉**（会先说清原因，不静默跳过）：① 在任务中（还有没收尾的任务 / 战场单位还在执行编组任务）；② 在线（该角色有在办会话、正在对话）。删除后名册与战场同时少一位（不会出现"名册没了、战场上还留个单位"的幽灵单位）。删一个不存在的 id → 报 `unknown_character`（明确说没有这条角色），不当成删成功。
> **错误**：`invalid_arguments`（characterId 缺失）/ `unknown_character`（名册里没有这个 id）/ `illegal_transition`（角色在任务中）/ `chat_busy`（角色在线、有在办会话）/ `internal_error`。

**inputSchema**

{
  "type": "object",
  "properties": {
    "characterId": { "type": "string", "minLength": 1, "description": "要删除的角色 id（必填）。用 stratix_registry 查名册里的真实 id。" }
  },
  "required": ["characterId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "character_id": "character_1753..._1", "name": "Neo",
  "removed_unit_id": "unit_character_1753..._1",
  "next": { "tool": "stratix_registry", "args": {},
            "hint": "名册已更新（角色与它的战场单位都已撤下）—— 用 stratix_registry 复核" } } }
```

**映射**：`HudCommand.character.delete` → core 的 `character/manager.ts` 的 `deleteCharacter`（占用裁决在 `character/delete-guard.ts` 的纯函数）。**回执自己核实**：工具在命令之后**回读状态** —— 名册里不再有这个角色才算删成功；还在（命令没人接管）按 `internal_error` 如实回报，绝不假装删成功。

**占用判定只有一份**：核心在 `character/delete-guard.ts` 的 `findCharacterDeleteBlock`（纯函数，读 `WorldState`）判「在任务中 / 在线」；core 的 manager 在**同一次** `setState` 内用它做权威裁决，工具只在发命令**前**用它做一次快筛并把原因说清 —— 两处共用同一份口径，不会一个说"在任务中"、一个说"在忙"。

**"占用"怎么定义（口径写在这里，免得各猜各的）**：
- **在任务中** = 该角色还有未收尾的角色任务（`queued` / `running` / `awaiting_approval`），**或**它的战场单位仍挂在一条编组任务上（`unit.missionId` 非空）/ 单位状态不是 `idle`；
- **在线** = 该角色有**在办会话**（`character_chat` 会话处于 `active`，即正在对话）。
  why 不拿 `units[].online`（CLI 进程健康态，**缺省即在线**）当闸门：拿它当闸门会把名册里绝大多数角色都锁死 —— 等于没有删除工具。真正占着这个角色的是"在办会话"。

**错误码不新增**（附录 A 的"不新增码"纪律，与 §2.16 同一条）：角色不存在 → 复用 `unknown_character`；在任务中 → 复用 `illegal_transition`（message / hint 里说清"在任务中"与下一步）；在线 → 复用 `chat_busy`（角色正忙的既有档）。复用码的代价是这一档不叫"删不掉"，靠 message / hint 把它说清楚。

**持久化边界**：与 §2.16 同一条分界 —— 角色档案的落库在**渲染进程**一侧的存档协调器（按名册 diff 写回 SQLite），纯 headless 的 gateway 进程里角色只存在于内存世界态（进程重启即失）。本工具删的是**世界态里的角色**；渲染进程一侧的名册同步走既有 diff 链路。

### 2.18 `stratix_character_edit`

> **排序位**：第 19 位（排在 `stratix_character_delete` 之后 —— character 域三件写面挨在一起；条目号 §2.18 按「只加不删」追加在末尾）。
> **v1.12 新增**：**名册维护面**（`stratix_character_create` 的改档侧 —— 此前改档只能走界面，外部 agent 建完档就再也无法自主维护自己的档；§2.16 补了建档、§2.17 补了删档，改档面始终是缺口）。

**description**

> 改一个已有 agent 角色档案：改名、换人设提示词、开关角色的上下文注入。改完立即生效。
> **何时用**：角色建好了但档案要维护 —— 名字起错了要改、人设要按新任务调、上下文块要关掉；外部 agent 建完档后要自主维护自己的档（此前改档只能走界面，MCP 侧无从下手）。
> **何时不用**：只想看现有名册 —— 用 `stratix_registry`；只想看战场忙闲 —— 用 `stratix_world_snapshot`；角色还不存在 —— 先用 `stratix_character_create` 建档；要删角色 —— 用 `stratix_character_delete`（删档不是改档）。
> **边界**：`characterId` 必填；`name` / `persona` / `contextEnabled` 至少给一个（都给就是一次改多项）。`name`：trim 后非空、≤ 24 码点；与**其它**角色重名（大小写不敏感）直接拒绝；与自己当前名字相同 → 幂等成功、不写库不广播（只改大小写算真改名）；战场单位名同步刷新。`persona`：整份替换（不是追加）；trim 后非空、≤ 2000 码点（MCP 侧上限，与 §2.16 建档同一口径）；与现有人设相同 → 幂等成功。`contextEnabled`：true = 对话 / 任务首发附带战场现状块，false = 不带；与当前值相同 → 幂等成功。**任务中 / 在线的角色同样可改**（与界面口径一致）：改名立刻生效，人设与上下文开关下一轮对话生效，不打断在跑的那一轮。**受保护字段**（`skinId` / `archetype` / `agent_kind` / `level` / `experience` / `appearance`）一律拒绝并说明原因：皮肤与绑定 CLI 建档后不可改，等级 / 经验由成长曲线裁决，形象按等级解锁（走界面改）。逐项下发并逐项回读核对：某个字段没改进去会如实报错（不假装改成功），后面的字段也不再下发。
> **错误**：`invalid_arguments`（characterId 缺失 / 没有要改的字段 / 字段值非法 / 未知或受保护字段）/ `unknown_character`（名册里没有这个 id）/ `internal_error`（命令没人接管）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "characterId": { "type": "string", "minLength": 1, "description": "要改的角色 id（必填）。用 stratix_registry 查名册里的真实 id。" },
    "name": { "type": "string", "maxLength": 24, "description": "新名字（选填）。trim 后非空、≤ 24 码点；与其它角色重名会被拒绝；与自己当前名字相同 → 幂等成功。" },
    "persona": { "type": "string", "maxLength": 2000, "description": "新人设提示词（选填，整份替换）。trim 后非空、≤ 2000 码点；与现有人设相同 → 幂等成功。" },
    "contextEnabled": { "type": "boolean", "description": "角色级上下文注入开关（选填）：true = 附带战场现状块，false = 不带。" }
  },
  "required": ["characterId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "character_id": "character_1753..._1",
  "changed": ["name", "persona"], "unchanged": [],
  "character": { "id": "character_1753..._1", "name": "Neo改", "persona": "你是负责重构的老手", "persona_truncated": false, "level": 1, "experience": 0, "agent_kind": "claude-code", "skin_id": "default", "external_session_id": null, "appearance": null, "context_enabled": true },
  "next": { "tool": "stratix_registry", "args": {}, "hint": "名册已更新（改完即生效）—— 用 stratix_registry 复核" },
  "poll": { "tool": "stratix_registry", "args": {} } } }
```

**映射**：`HudCommand.character.name.update` / `character.persona.update` / `character.contextEnabled.update` → core 的 `character/manager.ts` 的 `updateName` / `updatePersona` / `updateContextEnabled`（**既有命令**，core 契约零增补）。**回执自己核实**：每个字段下发后**回读状态**核对 —— 状态里的值与期望值一致才算改成功；不一致则如实报错（名字那条还区分「被别人抢了同名」与「命令没人接管」两种原因），绝不假装改成功。

**可编辑字段以 UI 侧为准**：本工具开放的字段 = 界面角色编辑中心（`hud/screens/character-screen.ts`）实际开放的字段 —— 「档案」tab 的改名、「人设」tab 的全文编辑，外加 agent-panel 角色卡上的上下文开关（task_053）。**形象（appearance）不在其中**：它的部位按角色等级解锁（`hud/screens/appearance-unlock-catalog.ts`），解锁门槛是界面约束、core 明确不判（见 `core/types.ts` 的 `character.appearance.update` 注释）—— MCP 侧开放原样写入等于给外部 agent 开了绕过门槛的后门，故不开放，改为说清去哪改。

**运行期不加锁**：改档**没有**「在任务中 / 在线就锁住」的保护（与 §2.17 的删档占用闸门不同）—— 界面上的改名与人设编辑对在跑的任务 / 在跑的对话都不设限（人设本来就"下次对话生效"），MCP 侧另加一把锁就是凭空发明一条 UI 没有的策略。

**幂等口径**：同值不写库不广播（core 的"引用未变即不广播"约定），回执用 `changed` / `unchanged` 两段说清"哪些真改了、哪些本来就一样"。注意**只改大小写算真改名**（`Neo → NEO`），与 core 的 `updateName` 同一口径。

**错误码不新增**（附录 A 的"不新增码"纪律）：角色不存在 → 复用 `unknown_character`；参数问题（缺字段 / 未知字段 / 受保护字段 / 值非法）→ 复用 `invalid_arguments`（message 里说清"为什么不能改"）；命令没人接管 → 复用 `internal_error`。

**持久化边界**：与 §2.16 / §2.17 同一条分界 —— 角色档案的落库在**渲染进程**一侧的存档协调器（按名册 diff 写回 SQLite），纯 headless 的 gateway 进程里角色只存在于内存世界态（进程重启即失）。本工具改的是**世界态里的角色**；渲染进程一侧的名册同步走既有 diff 链路。

---

### 2.19 `stratix_driver_status`

只读查询项目当前活跃驱动者。可选 `instance`；缺省列出所有显式记录，未登记的项目默认 `ui-copilot`。不同项目可有不同 driver，同一项目只有一个活跃编排者。

### 2.20 `stratix_driver_claim`

显式接管项目驱动权，必填 `instance` 与 `driver`。传 `ui-copilot` 可交还内置副驾。切换只改当前编排权，不改写历史任务的 driver；任务、结果信封与审计仍由同一后端提供。`stratix_task_assign` 不会隐式接管，非活跃调用方返回 `driver_not_active`。

---

### 2.21 `stratix_mission_decompose`（v1.14 新增）

**description**

> 把一条既有编组任务（mission）一次拆解成 2–6 个带完整 brief 与依赖关系（DAG）的子任务 —— 父子树一次原子落库，不产生半棵树。
> **何时用**：父任务太大、要拆成几个先后相依的小任务分头去做（先研究、再实现、再验收）。
> **何时不用**：任务还没建 —— 用 `stratix_mission_create`；只想看已有子任务与聚合进度 —— 用 `stratix_mission_status`（单条模式回 parent / children / decomposition / aggregation）；一条独立小任务直接 `stratix_mission_create` 即可，不必拆。
> **边界**：`missionId` 必须指向既存、未收尾、且没拆解过的编组任务（终态拒绝、拆过拒绝）；`children` 2–6 条，每条 `key`（≤64 码点、本次拆解内唯一）/ `title`（≤200 码点）/ `brief` 四段（`requirements / acceptance / deliverables / constraints`，每段必填、≤500 码点）必填，`units`（不传 = 继承父任务的单位；传 `[]` = 待指派草稿）/ `priority`（P0–P3，缺省继承父任务）/ `instanceId`（缺省继承父任务）/ `dependsOnKeys`（≤5 条，只能引用本次拆解内的其他 key，禁止自依赖 / 重复 / 成环）可选；未知字段一律拒绝（不在 MCP 静默去重或截断依赖）。
> **需求门**：`children[i].gate` 把子任务登记成需求门（`requirement-clarify` 需求澄清 / `requirement-match` 需求对照），由需求守门角色把关；门没过时这条编组任务不会被角色任务 completed 自动关单，也不能用 `stratix_mission_complete` 人工关单。本进程没有需求门账本（stdio 等宿主）时带 `gate` 的拆解在派发前被拒。
> 合同与 DAG 在派发命令前用 core 同一份纯函数预校验（不合法回 `invalid_arguments`，零副作用）；实际落库只经 `mission.decompose` 命令由 core 原子裁决 —— 子任务**没传 `units` ⇒ 继承父任务的 units 并落 `pending`**（与 `priority` / `instanceId` 的缺省继承同一口径；父任务自己没有单位、或它的单位都已不在战场上时仍是 `draft`，并播报一条 info 通知），显式 `units: []` ⇒ 待指派草稿（`draft`），留给确实想先拆后点的调用方；**不擅自 confirm**，用 `stratix_mission_confirm` 放行、`stratix_mission_cancel` 撤掉。继承来的名单同样按既有口径对账：不存在的单位 id 剔除并在 `dropped_units` 里报数。拆解后父任务带上拆解审计记录（`decomposition`），它的收尾要等全部子任务 done（父聚合验收门，见 §2.6 的 aggregation 读回）；**已拆解的父任务不再出现在 `stratix_mission_ready` 的就绪队列里**（它的活已分给子任务，自己只做聚合验收 —— 要确认开工的是它的 pending 子任务；`stratix_mission_status` 对它的读数不变）。父任务名单上的单位仍挂在父任务名下（`unit.missionId` 指向父任务，不被子任务抢走）。回执的 `dependency_edges` 方向：`from` = 依赖方子任务（被阻塞的一方），`to` = 它的前置子任务（要先完成的一方）。
> **错误**：`mission_not_found`（父任务不存在）/ `mission_terminal`（父任务已收尾）/ `illegal_transition`（父任务已拆解过，或 core 拒绝了这次拆解）/ `mission_capacity_exceeded`（子任务归属副本的编组任务数已满，可重试）/ `invalid_arguments`（children 数量、key / title / brief / dependsOnKeys 的形状长度非法，或依赖 DAG 不合法）/ `internal_error`（命令没人接管，未落地）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionId": { "type": "string", "minLength": 1, "description": "要拆解的既有父编组任务 id（见 stratix_mission_status）。" },
    "children": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "key": { "type": "string", "minLength": 1, "maxLength": 64, "description": "客户端 key：本次拆解内稳定且唯一（≤64 码点），依赖用它互相引用，落库后进父任务的 decomposition 审计记录。" },
          "title": { "type": "string", "minLength": 1, "maxLength": 200, "description": "子任务标题（≤200 码点，与 stratix_mission_create 同一上限）。" },
          "units": { "type": "array", "items": { "type": "string" }, "maxItems": 256, "description": "指派的战场单位 id 列表（可选，上限 256）。不传 = 继承父任务的 units，子任务落在 pending 待确认；传 [] = 待指派草稿（draft）。不存在的单位 id 由 core 按既有口径静默剔除并在 dropped_units 里报数。" },
          "priority": { "type": "string", "enum": ["P0", "P1", "P2", "P3"], "description": "子任务优先级 P0–P3；缺省继承父任务的 priority。" },
          "instanceId": { "type": "string", "maxLength": 128, "description": "子任务归属副本 id（可选，≤128 码点）；缺省继承父任务的副本归属。" },
          "brief": {
            "type": "object",
            "properties": {
              "requirements": { "type": "string", "minLength": 1, "maxLength": 500 },
              "acceptance": { "type": "string", "minLength": 1, "maxLength": 500 },
              "deliverables": { "type": "string", "minLength": 1, "maxLength": 500 },
              "constraints": { "type": "string", "minLength": 1, "maxLength": 500 }
            },
            "required": ["requirements", "acceptance", "deliverables", "constraints"],
            "additionalProperties": false
          },
          "dependsOnKeys": { "type": "array", "items": { "type": "string", "minLength": 1, "maxLength": 64 }, "maxItems": 5, "description": "前置兄弟任务的 key 列表（可选，≤5 条）。只能引用本次拆解内的其他 key；自依赖 / 重复 / 引用拆解外的 key / 成环一律拒绝。落库时映射成真实子任务 mission id 写进 dependsOn。" },
          "gate": { "type": "string", "enum": ["requirement-clarify", "requirement-match"], "description": "把这条子任务登记成需求门（可选）：requirement-clarify 需求澄清（开工前）/ requirement-match 需求对照（交付后），由需求守门角色把关。门没过时这条编组任务不会被角色任务 completed 自动关单。" }
        },
        "required": ["key", "title", "brief"],
        "additionalProperties": false
      },
      "maxItems": 6
    }
  },
  "required": ["missionId", "children"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "parent_id": "mission_1753..._1", "parent_phase": "draft",
  "children": [
    { "key": "implementation", "mission_id": "mission_1754..._2", "title": "实现子任务", "phase": "pending",
      "depends_on": [ "mission_1754..._3" ], "unit_ids": [ "unit_kimi" ], "instance_id": "wsp_sandbox" },
    { "key": "research", "mission_id": "mission_1754..._3", "title": "研究子任务", "phase": "pending",
      "depends_on": [], "unit_ids": [ "unit_codex" ], "instance_id": "wsp_sandbox" } ],
  "decomposition": { "at": 1754000000000,
    "children": [ { "key": "implementation", "mission_id": "mission_1754..._2" },
                  { "key": "research", "mission_id": "mission_1754..._3" } ] },
  "dependency_edges": [ { "from": "mission_1754..._2", "to": "mission_1754..._3" } ],
  "dropped_units": 0,
  "gates": [ ],
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1753..._1" } } } }
```

**映射**：只发**一条** `HudCommand.mission.decompose`（`missionId` + `specs`，specs 复用 `@stratix-rts/task-engine` 的 `MissionDecompositionSpec`）；合同校验 / DAG 判定 / 物化 / 每副本容量 / 原子写入全在 core（`src/core/mission/manager.ts` 的 `decomposeMission` → 包里的 `validateMissionDecomposition` / `materializeMissionDecomposition` 纯函数）。MCP 在派发前调**同一份** `validateMissionDecomposition` 做领域预校验（规则只有一份，只为把非法合同挡在零副作用处），不复制、不改写任何 DAG / 物化 / 聚合规则；`children` 的 `dependsOn` / `dependency_edges` / `decomposition` 一律由 core 实际落库的状态投影，不从入参反推。

**失败口径**：core 的拒绝走 Notice（同步落库），工具在派发前记录既有通知 id、派发后比对 —— "命令后状态没变"绝不当成功：有拒绝 Notice 时把真实文案报出去（容量 → `mission_capacity_exceeded`，其余 → `illegal_transition`），一条新 Notice 都没有 = 命令没人接管 → `internal_error`（与 §2.5 create 的诚实口径一致）。core 的拆解是**原子**的（任一步失败整条作废），不存在半棵树。

**需求门（v1.20，mission_1796617749310_16 R2）**：`children[i].gate` 可选；给了就把这条子任务登记成需求门。① `gate` **不进** `mission.decompose` 的 specs（core 的 `MissionDecompositionSpec` 没有这个字段），工具在条目上单独带着；取值非法 ⇒ `invalid_arguments`（报错带路径 `children[i].gate`）。② 派发前先看本进程有没有需求门账本（`host.requirementGates`）：有子任务要挂门而没有账本 ⇒ **派发前拒绝**（`internal_error`，与「数据面端口未接」同一口径；零副作用）—— 拆完才发现没地方登记，留下的就是一棵挂不上门的树。③ 拆解落地后按**审计记录顺序**把带 `gate` 的条目对回真实子任务 id，登记 `{ missionId: 子任务 id, kind: gate, parentMissionId: 父任务 id, instanceId: core 实际落库的副本 }`；登记冲突（账本拒绝）⇒ `internal_error`，并说清「拆解已落地、门没挂上」（登记是拆解之后的另一步，**不回滚拆解**）。④ 回执：`gates = [{ key, missionId, kind }]`（没有门时为空数组）；带门的 children 条目多一个 `gate` 字段（没挂门的条目不出现这个键）。

**门没过会怎样**：挂了门的编组任务，角色任务 completed 时 service 先解析需求守门角色写在交付里的裁定并记进账本 —— 门没过就写检查点、**不自动关单**；`stratix_mission_complete` 同样在派发前拒绝（§2.22）。协议（澄清单 / 对照单的围栏代码块）见 `docs/REQUIREMENT-GATE.md`。

---

### 2.22 `stratix_mission_complete`（v1.16 新增）

> **排序位**：第 9.1 位（紧跟 `stratix_mission_cancel`；条目号 §2.22 按「只加不删」追加在末尾）。
> **v1.16 新增**：`mission` 域的**人工关单面**（此前没有挂角色任务的编组任务 —— 纯文档单、人工推进的单 —— 在界面与 MCP 都**关不掉**）。

**description**

> 把一条**待复核**（awaiting_review）的编组任务（mission）显式关单 —— 相位变成 done。
> **何时用**：这条编组任务的活儿已经做完，父会话复核（合并 / 发版验证）也过了 —— done 只认这一次显式关闭。
> **何时不用**：还在跑的（running）—— 挂了 missionId 的角色任务完成时把它带到 awaiting_review，那时再来关；还没开工（draft / pending / confirmed）—— 没得关；任务已收尾（done / cancelled）—— 终态不改写历史（回 mission_terminal）。
> **边界**：只认 awaiting_review；父任务还有未收尾（未终态）的子任务时聚合验收不过，core 会拒绝并回一条说明（illegal_transition，文案带 core 的原话）。**已结算口径（v1.57）**：子任务进终态即视为已结算 —— `done` 与 **`cancelled`** 都不再挡关单；审计记录声明但 missions 里缺失的 child 仍挡（不"看不见就放行"）。
> **需求门**：挂了需求门的编组任务，门没过就不放行 —— 需求澄清还有待答问题 / 需求对照被打回 / 裁定无法解析时拒绝关单，并说明差在哪、下一步怎么办（任务完成 ≠ 门通过）。
> 常规路径仍然优先：给角色任务带上 missionId，任务 completed 时编组任务落到 awaiting_review（待复核，不占在制名额），复核通过后用本工具显式关单。
> **关单后仍可查（v1.53 补齐，task_1797182697845_38）**：关掉的那条编组任务**留在名册里可查**（done 相位）—— 名册容量挤位时丢的是**最早收尾**的终态单（不是刚关的这条），所以回执里的 `poll` 建议当场成立；它被挤出名册后（本副本再收尾 100 条编组任务）才回 `mission_not_found`。
> **错误**：mission_not_found（任务不存在）/ illegal_transition（没开工，聚合验收未过，或需求门未过）/ mission_terminal（任务已收尾）/ invalid_arguments（missionId 为空）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionId": { "type": "string", "minLength": 1, "description": "编组任务 id（见 stratix_mission_status）。" }
  },
  "required": ["missionId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "mission_id": "mission_1796..._3", "title": "人工推进的单", "previous_phase": "awaiting_review", "phase": "done",
  "closed": true,
  "note": "这条编组任务已关单（awaiting_review → done）。",
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1796..._3" } } } }
```

**映射**：`HudCommand.mission.complete`（mission_1796653799586_19 K2 新增）→ core 的 `mission.completeMission`（`src/core/mission/manager.ts`）。守门 = 终态机只认 `awaiting_review → done` + 父任务聚合验收门 `evaluateParentMissionCompletion` —— 与「挂了 missionId 的角色任务 completed 自动收尾」是同一个函数，**不存在绕过聚合门的完成通道**（有未收尾的子任务时 `commit` 回 `children-incomplete`，manager 打一条 warn Notice、相位不变）。**两层口径分工（v1.57）**：读回的 `aggregation` 是**证据面**（`incomplete_child_ids` 照包函数原样列出全部未 `done` 的子任务，含 `cancelled` —— 调用方要看见「是谁挡的」）；core 关单吃的是**裁决面**（子任务进终态 = 已结算，只剩已结算子任务时放行；缺失 child 仍挡）—— 证据与放行同一出处（`src/core/mission/machine.ts`），只是各取所需。工具只发命令、回读状态，**不另写一套相位规则**。**回执自己核实**：命令之后回读 —— 相位真的变成 `done` 才算关单成功；没变 = core 拒绝了，把派发后新增的那条 warn Notice 原话带出去（`illegal_transition`），绝不把「命令后状态没变」当成功。

| 错误码 | 触发 |
|--------|------|
| `mission_not_found` | `missionId` 不在世界态里（查出来的，不是判出来的） |
| `mission_terminal` | 任务已是终态（`done` / `cancelled`）—— 历史不改写 |
| `illegal_transition` | 任务不在待复核相位（`running` / `draft` / `pending` / `confirmed`），或父任务聚合验收未过（有未收尾的在办子任务 / 缺失的 child；**cancelled 算已结算，不挡**）—— 文案带 core 的拒绝原话；或挂了需求门且门未过（v1.20，派发前拒绝，相位不变）—— 文案带门的类型与状态，`hint` 按状态给下一步 |
| `invalid_arguments` | `missionId` 缺失 / 非字符串 / 为空 |
| `internal_error` | 任务在关单过程中从世界态消失（不应发生） |

**常规路径优先**：给角色任务带上 `missionId`，角色任务 `completed` 时编组任务落到待复核（awaiting_review），父会话复核过了再用本工具显式关单（组合根调的 `settleMission` 与这里的 `completeMission` 是同一条链上的两步）；`stratix_mission_complete` 只是给「没有挂角色任务的编组任务」补一个出口，不是收尾的常规手段。与 §2.15 `stratix_mission_cancel` 的分工：`cancel` 是**撤掉**从未开工的任务（走 `mission.remove`，不留痕）；本工具是**关单**在跑的任务（走 `mission.complete`，落 `done` 终态、留下历史）。叫停在跑的编组任务（`mission.cancel`，落 `cancelled`）在 MCP 面只开了一个口 —— 需求门卡住的 `running` 任务经 §2.15 的放弃出口（v1.21）；通用叫停仍只在界面侧，见 `docs/COMMAND-PARITY.md`。

**需求门拦截（v1.20，mission_1796617749310_16 R2）**：存在性与终态预检之后、派发之前，工具按需求门账本（`host.requirementGates`）查这条编组任务的门 —— 登记了门且最近一次裁定不是 `passed` ⇒ 拒绝关单（一条命令都不发，相位不变）。`awaiting_answers`（回答待答问题后让需求守门重新裁定）/ `rejected`（按差距返修后重新对照）/ `malformed`（交付里要有可解析的裁定代码块）/ `open`（还没有裁定）四种未通过状态各有一句下一步，写在 `hint` 里；待答问题与差距也写在 `hint` 里。⚠️ 过渡口径：错误码暂借 `illegal_transition`（与本工具对 core 聚合验收门拒绝的报法同一口径）—— 专用码 `requirement_gate_not_passed` 尚未启用（结构化 `details` 自 v1.22 起启用；本处的借码不动，仍是过渡口径），见 §5.5 的 v1.20 行。core 的关单守门端口（`MissionManagerOptions.completionGuard`）是同一道门的兜底：gateway 装配时注入，没注入的宿主靠工具这一层拦。

**交付血统关单门（mission_1797133068050_9）**：派发之后 core 的 `completeMission` 还要问一道**交付血统守门** —— 编组内**含代码改动**的交付，其 commit 若不是 `origin/master` 的祖先（`git merge-base --is-ancestor` 不成立）⇒ **拒绝关单**，相位原样停在 `awaiting_review`，并回一条 `illegal_transition`（非法迁移语义，不是 `internal_error`），正文里逐条点名**任务 id ↔ commit**（core 的 warn Notice 原话由本工具带出）。**纯报告交付**（改动全在 `reports/` 下）与合同声明 `allowEmptyDelivery` 的交付豁免；`origin/master` 缺失等判不了的情形**跳过校验**（不误杀）。口径全文见 `docs/MISSION-GOVERNANCE.md`。⚠️ **逃生门 `allow_off_master` 暂未在本工具开参**（入参仍只有 `missionId`）—— 今天只能程序化强关（core `completeMission(id, { allowOffMaster: true })`，放行但审计留痕）；开这个 MCP 参数要动本工具与 `src/core/runtime.ts`，属合同外文件，需另立一单。

### 2.23 `stratix_context_get`（v1.17 新增）

> **排序位**：第 28 位（排序位 28.1，排在工具清单**末尾** —— `context` 域本次新开；条目号 §2.23 按「只加不删」追加在末尾）。
> **v1.17 新增**：**项目级上下文读面** —— agent 每轮醒来先读它（≤ 2000 码点），不必重读大量历史才能恢复上下文。

**description**

> 读取一个项目实例的项目级上下文文件（context.md）全文与长度。
> 何时用：每轮工作开头 —— 先读它再决定做什么；它是跨会话累积的「下一轮要知道」的短结论。
> 何时不用：查任务级进度用 stratix_mission_status（编组任务检查点是任务级、随任务走）；查项目进度用 stratix_copilot_status。
> 边界：只读、按 instanceId 隔离；全文上限 2000 码点；文件还没有时 content 为空串、exists=false（这是事实，不是读失败 —— 读失败会报 internal_error）。
> 写：追加一条用 stratix_context_append；满了先压短再用 stratix_context_compact 替换（旧文归档进 context-history.md，不丢）。
> 错误：invalid_arguments / internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "instanceId": { "type": "string", "description": "项目实例 id；缺省为当前活跃实例，无活跃实例时为默认沙盒。" }
  },
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "instance_id": "wsp_sandbox", "exists": true,
  "content": "- 2026-12-07T22:42Z [autopilot] 下一轮从 X 接\n",
  "length": 40, "limit": 2000, "remaining": 1960, "line_count": 1,
  "updated_at": 1765137720000,
  "history_file": "context-history.md" } }
```

**映射与落点**：落点 = 新的 `ContextFileStore`（`src/app/services/context-file.ts` 纯逻辑 + `src/app/services/persistence/context-file-node.ts` 落盘），经 `McpHost.contextFile` 端口注入（`src/stratix-gateway/index.ts` 的 `createCoreMcpHost({ contextFile })`）。**这是一条新的文件型持久化面** —— 不进 `WorldState`、不进 SQLite，由 service 进程（它管 `dataDir`）独占写；端口缺省 = 本进程没有上下文存储，工具如实报 `internal_error`，绝不回一个空文件假装「没有上下文」。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `instanceId` 给了但不是字符串 |
| `internal_error` | 本进程没有接 `contextFile` 端口（stdio 等宿主）；或读文件失败（`ContextFileError.code='io'`） |

**与编组任务检查点的分工（任务级 vs 项目级）**：

| 面 | 载体 | 生命周期 | 工具 |
|----|------|----------|------|
| 编组任务检查点 | 一条 mission 的记账行（`HudCommand.mission.checkpoint`） | 随那条任务走，任务撤掉时账也一起消失 | `stratix_mission_checkpoint`（§2.9） |
| 项目级上下文 | `<dataDir>/<instanceId>/context.md` | 跨任务、跨会话，只增不删 | `stratix_context_get` / `_append` / `_compact`（§2.23 / §2.24 / §2.25） |

why 分开：任务级记账回答「这条任务走到哪了」，项目级上下文回答「这个项目下一轮该知道什么」—— 后者要跨任务存活；把两件事塞进同一个面，会让任务收尾时误删项目级的结论。

---

### 2.24 `stratix_context_append`（v1.17 新增）

> **排序位**：第 29 位（排序位 28.2，紧跟 `stratix_context_get`；条目号 §2.24 按「只加不删」追加在末尾）。
> **v1.17 新增**：**项目级上下文写面（追加）** —— 一轮结束时只写「下一轮要知道」的结论。

**description**

> 给一个项目实例的项目级上下文文件（context.md）追加**一行**结论（带 UTC 时间与来源）。
> 何时用：一轮工作结束时，只写「下一轮要知道」的结论（在途任务 id、卡点、已拍板的决定、踩过的坑）。
> 何时不用：任务级的过程记录用 stratix_mission_checkpoint（随编组任务走）；过程性的长文不要写进来 —— 上限只有 2000 码点。
> 边界：只追加、不改写、不删行；一行一条，单条 ≤ 400 码点；追加后超过 2000 码点即拒绝（context_capacity_exceeded），文件不变。
> 何时压缩：回执里 remaining 不足 200 码点，或追加被 context_capacity_exceeded 拒绝 —— 先 stratix_context_get 读全文，压成更短的版本，用 stratix_context_compact 替换，再追加。
> 错误：invalid_arguments（空行 / 多行 / 单条超长 / 来源标记非法）/ context_capacity_exceeded（会超上限）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "instanceId": { "type": "string", "description": "项目实例 id；缺省为当前活跃实例，无活跃实例时为默认沙盒。" },
    "text": { "type": "string", "minLength": 1, "maxLength": 400, "description": "一条结论：单行、非空白、不超过 400 码点。" },
    "source": { "type": "string", "minLength": 1, "maxLength": 32, "description": "来源标记：谁写的（如 autopilot / copilot / 角色名）；1–32 位小写字母、数字、_ . : -。" }
  },
  "required": ["text", "source"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "instance_id": "wsp_sandbox", "exists": true,
  "content": "- 2026-12-07T22:42Z [autopilot] 下一轮从 X 接\n",
  "length": 40, "limit": 2000, "remaining": 1960, "line_count": 1,
  "updated_at": 1765137720000,
  "appended": "- 2026-12-07T22:42Z [autopilot] 下一轮从 X 接",
  "warning": null } }
```

**映射与落点**：同 §2.23 —— 新的 `ContextFileStore`（`src/app/services/context-file.ts` 纯逻辑 + `src/app/services/persistence/context-file-node.ts` 落盘），经 `McpHost.contextFile` 端口注入。**这是一条新的文件型持久化面** —— 不进 `WorldState`、不进 SQLite，由 service 进程独占写。追加是**只增不改**：每次写一行 `- <UTC 分钟> [<source>] <text>`，写文件用「临时文件 + rename」原子替换。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `text` 缺失 / 非字符串 / 为空或纯空白（`blank`）/ 含换行（`multiline`）/ 超 400 码点（`entry_too_long`）；`source` 缺失或不在 `1–32 位小写字母 / 数字 / _ . : -` 词表内（`invalid_source`）；`instanceId` 非法形状（`invalid_instance`） |
| `context_capacity_exceeded` | 追加后全文会超过 2000 码点上限 —— **文件一个字都不改**（why 单列一码：模型据此去「先压缩再追加」，而不是把自己的文本改短一点再撞一次同样的墙） |
| `internal_error` | 本进程没有接 `contextFile` 端口（stdio 等宿主）；或写文件失败（`ContextFileError.code='io'`） |

**为什么上限到了要先压缩**：全文上限 2000 码点、单条上限 400 码点。写满了以后**必须先压短才能继续追加**。**压缩由调用方（agent）自己读完再压** —— 本工具不调模型、不做自动摘要：自动摘要会把「哪些结论可丢、谁写的」这两件事交给一个看不见上下文的过程；调用方先用 `stratix_context_get` 读全文，自己判断哪些结论还值得留，压短后交给 `stratix_context_compact`。旧文**原样追加**到同目录的 `context-history.md`（只增不删）—— 压短不是删历史。

---

### 2.25 `stratix_context_compact`（v1.17 新增）

> **排序位**：第 30 位（排序位 28.3，紧跟 `stratix_context_append`；条目号 §2.25 按「只加不删」追加在末尾）。
> **v1.17 新增**：**项目级上下文写面（压缩替换）** —— 用更短的正文整体替换，旧文归档不丢。

**description**

> 把一个项目实例的项目级上下文文件（context.md）整体替换成调用方压好的更短正文，旧文归档。
> 何时用：stratix_context_append 被 context_capacity_exceeded 拒绝，或 stratix_context_get 回执里 remaining 不足 200 码点。
> 何时不用：只想追加一条结论用 stratix_context_append；压缩要自己读完再压（本工具不调模型、不做自动摘要）。
> 边界：新正文必须比现在的短且不超过 2000 码点；旧全文原样追加到同目录的 context-history.md（只增不删）；文件为空时拒绝（没有可压的内容）。
> 错误：invalid_arguments（正文为空 / 超上限 / 不比现在短 / 文件为空）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "instanceId": { "type": "string", "description": "项目实例 id；缺省为当前活跃实例，无活跃实例时为默认沙盒。" },
    "content": { "type": "string", "minLength": 1, "maxLength": 2000, "description": "压缩后的新正文（可多行），必须比现在的全文短。" },
    "source": { "type": "string", "minLength": 1, "maxLength": 32, "description": "来源标记：谁写的（如 autopilot / copilot / 角色名）；1–32 位小写字母、数字、_ . : -。" }
  },
  "required": ["content", "source"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "instance_id": "wsp_sandbox", "exists": true,
  "content": "- 2026-12-07T22:42Z [autopilot] 下一轮从 X 接\n",
  "length": 40, "limit": 2000, "remaining": 1960, "line_count": 1,
  "updated_at": 1765137720000,
  "previous_length": 214,
  "history_file": "context-history.md" } }
```

**映射与落点**：同 §2.23 —— 新的 `ContextFileStore`（`src/app/services/context-file.ts` 纯逻辑 + `src/app/services/persistence/context-file-node.ts` 落盘），经 `McpHost.contextFile` 端口注入。**这是一条新的文件型持久化面** —— 不进 `WorldState`、不进 SQLite，由 service 进程独占写。压缩的顺序是：**先校验、再归档、最后替换** —— 任一校验不过（正文为空 / 超上限 / 不比现在短 / 文件为空），`context.md` 与 `context-history.md` **都不动**。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | 正文为空或只有空行（`invalid_content`）/ 超 2000 码点（`invalid_content`）/ 不比现在的全文短（`not_smaller`）/ 文件是空的没东西可压（`nothing_to_compact`）；`source` 非法（`invalid_source`）；`instanceId` 非法形状（`invalid_instance`） |
| `internal_error` | 本进程没有接 `contextFile` 端口（stdio 等宿主）；或写文件 / 写归档失败（`ContextFileError.code='io'`） |

**旧文归档到哪**：压缩时把**旧全文原样**追加到同一实例目录下的 `context-history.md`（只增不删），每次压缩前加一个标题行 `## 压缩于 <UTC 分钟>（来源 <source>）`。压缩不丢历史 —— 只是把「上下文正文」这个短文件换成了更短的版本。

---

### 2.26 `stratix_dispatch_policy_get`（v1.27 新增）

> **排序位**：第 32 位（排序位 29.1，紧跟 `stratix_context_compact` 的 28.3；条目号 §2.26 按「只加不删」追加在末尾）。
> **v1.27 新增**：**调度策略读面** —— 读当前生效的调度策略（哪个池先领 / 强池留给谁 / 各池怎么分摊 / 预算多少），并说清它是从哪来的（落盘的那份 / 缺省 / 文件坏了之后的降级）。调度代码化：引擎不内置任何池顺序，策略是一份配置，副驾与人商量后经工具改它。

**description**

> 读取当前生效的调度策略：哪个池先领（priority）、强池留给谁（reserve）、各池怎么分摊（balance / weights）、预算多少（budgets）。
> 何时用：和人商量池的用法之前先看现状；用 stratix_dispatch_policy_set 改完之后核对落盘的结果。
> 何时不用：查某个 worker 的能力、并发、归属池不在这里。
> 边界：只读。回执带 source —— file（落盘的那份）/ default（还没有策略文件，用的是不含任何池的缺省策略）/ degraded（策略文件坏了，降级用的缺省策略，problem 写明哪里不对：这时读到的不是你落盘的那份）。已经认领的任务不受策略变更影响。
> 在制上限段（missionWip，可选，v1.54）：回执里的 policy 带这一段时，说明在制（mission WIP）上限被改过 —— `stratix_mission_ready` / `stratix_copilot_status` 不传 `wipLimit` 时就按它算容量（逐实例覆盖优先于全局 limit）；没有这一段 = 沿用缺省上限 2。
> 鉴权（v1.32 起，SAC FIX2 · A2-2；**v1.72 补 driver 入参**，task_1797399499333_14）：与 stratix_task_assign 同一把尺、同一个判定函数 —— 行使身份必须是项目的活跃驱动者，否则 driver_not_active（不可重试）。**身份取「driver 入参 → 端点的缺省 driver」**（都没给按公共端点 external:mcp / 副驾端点 ui-copilot 算）；`stratix_driver_claim` 不会隐式接管。
> **driver 入参（可选 · v1.72 补）**：`driver`（string，1..100 码点）—— 行使身份。端点缺省身份是**端点属性**、不是调用方属性：公共端点被外部 agent（父会话）复用时它不是项目的活跃 driver ⇒ 真实调用方会被 driver_not_active 挡死（2026-12-16 真机事故）。给了就按它判，不给就回落端点缺省身份。**形状不合规当场 `invalid_arguments`**（不静默回落成端点身份）。
> 错误：driver_not_active / invalid_arguments / internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。" }
  },
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "policy": {
    "version": 1,
    "pools": { "glm": { "modelFamilies": ["glm"], "concurrency": 1, "wakeIntervalMs": 45000 },
               "local": { "modelFamilies": ["qwen"], "concurrency": 2 } },
    "priority": { "default": ["local", "glm"], "byKind": { "review": ["glm", "local"] } },
    "reserve": {},
    "claimGraceMs": 60000,
    "balance": "weighted",
    "weights": { "glm": 1, "local": 3 },
    "budgets": {},
    "unmatchedTimeoutMs": 600000,
    "respectPoolHint": false,
    "tierFloor": { "simple": ["simple", "medium", "hard", "unknown"], "medium": ["medium", "hard"], "hard": ["hard"] } },
  "source": "file",
  "problem": null,
  "audit_file": "dispatch-policy-audit.jsonl" } }
```

- `policy`：现在生效的策略，是规范化后的样子（只含已知字段、固定结构的键按声明顺序、池名等表的键按码位序）。`source` 为 `default` / `degraded` 时它是**缺省策略** —— 不含任何池：`pools` / `priority.byKind` / `reserve` / `weights` / `budgets` 全空，`balance` 为 `cheapest-first`，`claimGraceMs` 60000，`unmatchedTimeoutMs` 600000，`respectPoolHint` false。`missionWip` 是可选段（v1.54）：没写就不出这个键（缺省上限 2），写了就是 `{ limit, byInstance? }`。
- `source`：`file`（落盘的那份）/ `default`（还没有策略文件）/ `degraded`（策略文件坏了，降级用的缺省策略）。
- `problem`：降级的原因 —— `source` 为 `degraded` 时有内容（不是合法 JSON，或不是合法策略 + 至多 5 条逐字段的问题），其余为 `null`。
- `audit_file`：审计账本的文件名（相对 dataDir），只是指路；本工具不读账本。

**映射与落点**：新的 `DispatchPolicyService`（`src/app/services/dispatch-policy-service.ts`）—— 读 `<dataDir>/dispatch-policy.json`，`JSON.parse` 后过 core 的 `validatePolicy`（`src/core/dispatch-policy`，零 IO 纯模块：types / defaults / validate / diff）；经 `McpHost.dispatchPolicy` 端口注入，组合根（`src/stratix-gateway/index.ts`）在接了 `dataDir` 的同进程宿主上接它。**这是一条新的文件型配置面** —— 不进 `WorldState`、不进 SQLite，由 service 进程独占写；与 `context.md`（每个项目实例一份）不同，调度策略是**整个部署共用**的一份配置，不按项目实例隔离。每次调用都重新读盘（不缓存）。

**坏文件怎么处理**：文件存在但不合法（不是合法 JSON / 校验不过）⇒ 回缺省策略 + `source: "degraded"` + `problem` 写明哪里不对，同时打一行告警（`[dispatch-policy] …已降级为默认策略`；同一个坏文件只告警一次，内容换了再报）—— 一份坏配置不该让读口跟着失败，但回执必须让人看得出「现在生效的不是你落盘的那份」。文件读不出来（权限 / 不是普通文件 / 超过 4 MiB 上限）同样按 `degraded` 回，`problem` 写明原因。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `driver` 形状不合规（不是字符串 / 含空白或控制字符 / 超过 100 码点）；其它未知字段由 §4.1 的统一 schema 门在 handler 之前拒收 |
| `driver_not_active` | 行使身份不是项目的活跃驱动者（v1.32 起，SAC FIX2 · A2-2；v1.72 起身份取「driver 入参 → 端点缺省」）—— 判定在 handler 最前，只读、零副作用；`message` / `hint` 与 `stratix_task_assign` 的同一条拒绝一字不差 |
| `internal_error` | 本进程没有接 `dispatchPolicy` 端口（stdio 等宿主）—— 如实报错，**不回一份缺省策略充数**（「读不到」与「策略是空的」是两件事） |

---

### 2.27 `stratix_dispatch_policy_set`（v1.27 新增）

> **排序位**：第 33 位（排序位 29.2，紧跟 `stratix_dispatch_policy_get`；条目号 §2.27 按「只加不删」追加在末尾）。
> **v1.27 新增**：**调度策略写面（整份替换 + 两段式确认）** —— 不带 `confirm` 只校验、只回 diff；带 `confirm` 才落盘，并往审计账本追加一行（谁、为什么、改了什么）。

**description**

> 改调度策略（整份替换）。不带 confirm 只预览，带 confirm 才落盘；落盘的那一次追加一行审计（谁、为什么、改了什么）。
> 何时用：人和你商量好了池的用法（如「MiniMax 额度恢复了，多用它」）—— 改 weights 或 priority.default；策略是一份配置，调度泵按它派活，改策略不用改代码、不用重启。
> 何时不用：只想看现在的策略用 stratix_dispatch_policy_get；改某个 worker 的并发或归属池不在这里。
> 怎么用：先不带 confirm 发一次 —— 只校验并回 diff，回执标 policy_preview，什么都不写；diff 与预期一致后，带上 confirm=true 把同样的 policy 与 reason 再发一次才落盘（回执标 policy_applied）。
> 边界：policy 是完整的新策略，不是补丁 —— 十一个必填字段都得给，不认识的字段拒绝；引用不存在的池、数字不是正数、priority.default 为空等一律不落盘，文案逐字段说明。previous_source 为 degraded 时 diff 是相对缺省策略算的（策略文件坏了），这次落盘会顺手把它修好。本工具只落盘与记审计，不派活：策略什么时候起作用取决于调度泵，已经认领的任务不受影响。
> 在制上限段（missionWip，可选，v1.54）：`{"limit": 4, "byInstance": {"wsp_sandbox": 6}}` —— `limit` 是全实例缺省的在制上限（1..100），`byInstance` 按项目实例 id 逐个覆盖（1..100）。它是调度策略里唯一按实例分列的一段：改它不用改代码、不用重启，`stratix_mission_ready` / `stratix_copilot_status` 不传 `wipLimit` 时就按它算容量（**调度泵照旧调工具，泵侧不用改**）。不写这一段 = 沿用缺省上限 2（现行为不变）；写了就要写全 `limit`，`byInstance` 可选。
> 鉴权（v1.32 起，SAC FIX2 · A2-2；**v1.72 补 driver 入参**，task_1797399499333_14）：与 stratix_task_assign 同一把尺、同一个判定函数 —— 行使身份必须是项目的活跃驱动者，否则 driver_not_active（不可重试）；不带 confirm 的预览与带 confirm 的落盘都要过，不是活跃驱动者连预览的 diff 也不给。**身份取「driver 入参 → 端点的缺省 driver」**（都没给按公共端点 external:mcp / 副驾端点 ui-copilot 算），**审计行的 actor 就是过鉴权的那个身份**。
> **driver 入参（可选 · v1.72 补）**：`driver`（string，1..100 码点）—— 行使身份。端点缺省身份是**端点属性**、不是调用方属性：公共端点被外部 agent（父会话）复用时它不是项目的活跃 driver ⇒ 真实调用方连读带写全被挡死（2026-12-16 真机事故：活跃 driver 是 external:xunji 时，父会话配不了池，dispatch-policy.json 的 pools 至今为空）。给了就按它判，不给就回落端点缺省身份。**形状不合规当场 `invalid_arguments`**（不静默回落成端点身份）。
> 错误：driver_not_active（当前端点不是项目的活跃驱动者，不可重试）/ invalid_arguments（参数形状不对 / reason 为空或超过 500 码点）/ dispatch_policy_invalid（策略内容不合规）/ internal_error（本进程没有调度策略服务，或写文件、记审计失败 —— 记不上审计时策略文件退回原样）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "policy": { "type": "object", "additionalProperties": true, "description": "完整的新策略（整份替换，不是补丁）。池名只认小写字母开头，其后小写字母 / 数字 / -（最长 40 位；worker 画像的 pool 要逐字对上它）。必填字段：version / pools / priority / reserve / claimGraceMs / balance / weights / budgets / unmatchedTimeoutMs / respectPoolHint / tierFloor。可选段：fanout（扇出闸）、missionWip（在制上限：{ limit: 1..100, byInstance?: { 项目实例 id: 1..100 } }；不写 = 缺省上限 2）。" },
    "reason": { "type": "string", "minLength": 1, "maxLength": 500, "description": "为什么改：一句话，不超过 500 码点，原样进审计账本。" },
    "confirm": { "type": "boolean", "description": "缺省 false：只校验并回 diff，不落盘。看过预览的 diff 没问题后，带上 confirm=true 把同样的 policy 与 reason 再发一次才落盘。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。" }
  },
  "required": ["policy", "reason"],
  "additionalProperties": false
}
```

`policy` 在 schema 门这一层是自由对象（`additionalProperties: true`）—— 它的形状由 core 的 `validatePolicy` 逐字段把关，不合规报专用码 `dispatch_policy_invalid`（文案逐字段），而不是 `invalid_arguments`（那一码留给「参数形状不对」）。

**返回（成功）**

// 不带 confirm（缺省）：只校验、只回 diff，什么都没写
{ "ok": true, "data": {
  "status": "policy_preview",
  "diff": [
    { "path": "pools.glm", "kind": "added", "after": { "modelFamilies": ["glm"], "concurrency": 1, "wakeIntervalMs": 45000 } },
    { "path": "pools.local", "kind": "added", "after": { "modelFamilies": ["qwen"], "concurrency": 2 } },
    { "path": "priority.default", "kind": "changed", "before": [], "after": ["local", "glm"] },
    { "path": "priority.byKind.review", "kind": "added", "after": ["glm", "local"] },
    { "path": "balance", "kind": "changed", "before": "cheapest-first", "after": "weighted" },
    { "path": "weights.glm", "kind": "added", "after": 1 },
    { "path": "weights.local", "kind": "added", "after": 3 } ],
  "previous_source": "default",
  "problem": null } }

// confirm=true：已落盘并追加一行审计
{ "ok": true, "data": {
  "status": "policy_applied",
  "diff": [ /* 与预览回给的是同一份 */ ],
  "previous_source": "default",
  "problem": null,
  "actor": "external:mcp",
  "audit_file": "dispatch-policy-audit.jsonl" } }
```

- `status`：`policy_preview`（只校验、只回 diff，**什么都没写**）/ `policy_applied`（已落盘并记审计）。预览回执**没有** `actor` / `audit_file` 这两个键。
- `diff`：逐字段的变更清单，相对**改之前生效的策略**算。每条 `{ path, kind, before?, after? }` —— `path` 是相对策略根的字段路径（`weights.glm` / `pools.local.concurrency` / `priority.default[1]`），`kind` 为 `added`（没有 `before`）/ `removed`（没有 `after`）/ `changed`；表（`pools` / `priority.byKind` / `reserve` / `weights` / `budgets`）整条新增或删除算一条；数组与标量整体比较（池顺序调换算 `priority.default` 一条 `changed`）；只是键的书写顺序变了不算变更。两份策略相同 ⇒ `[]`。顺序固定：同样的输入必得同样的清单。
- `previous_source` / `problem`：改之前生效的策略从哪来、（降级时）为什么 —— 取值同 §2.26 的 `source` / `problem`。
- `actor`：审计行里记的「谁改的」—— **过鉴权的那个身份**（v1.72）：入参给了 `driver` 就是它，没给就是端点的缺省身份（`McpHost.defaultDriver`，没标就是公共端点的 `external:mcp`）。身份取法与判定只有一份（`tools/driver-identity.ts` + `authorizeDriver`）。

**映射与落点**：同 §2.26 的 `DispatchPolicyService`（`preview()` / `set()`，同一个 `McpHost.dispatchPolicy` 端口）。**两段式走的是同一条代码路径** —— `preview()` 就是 `set()` 去掉写盘那两步，所以预览时校验通不通过、diff 是什么，落盘时就还是什么。`confirm=true` 的顺序是：**先校验、再读现状算 diff、写盘、最后记审计**：

1. **校验**：`validatePolicy`（core）不合法 ⇒ `dispatch_policy_invalid`，策略文件与审计账本**都不动**（连 diff 都不算）；
2. **读现状**：现有文件读不出来（权限 / 不是普通文件 / 超过 4 MiB 上限）⇒ `internal_error`，不拿新策略盖掉读不到的东西；
3. **写盘**：`JSON.stringify(policy, null, 2)` 先写临时文件再 `rename` —— 磁盘上任何时刻要么是旧文件、要么是新文件，没有写了一半的中间态；
4. **记审计**：往 `<dataDir>/dispatch-policy-audit.jsonl` **追加**一行 `{ at, actor, reason, diff }`（`at` 为写入时刻的 epoch 毫秒，`diff` 与回执里的同一份）。审计行写不进去 ⇒ 把策略文件退回改之前的样子（字节原样；原来没有文件就删掉），报 `internal_error`，文案里写明「这次改动不算数」—— 没有审计行的改动不算数。账本只追加，没有轮转，也没有读它的工具（要看历史直接读这个文件）。

全程同步、没有 `await`，两次 `confirm` 天然一前一后，不会交错写坏文件。

**内容守门（core 的 `validatePolicy`，全有或全无）**：不静默兜底 —— 缺字段不补缺省、未知字段不丢弃、非法数字不取整，一律报出来由调用方改。

- 十一个必填字段一个不能少：`version`（现只认 `1`）/ `pools` / `priority` / `reserve` / `claimGraceMs` / `balance` / `weights` / `budgets` / `unmatchedTimeoutMs` / `respectPoolHint` / `tierFloor`（`simple` / `medium` / `hard` 三个难度各一份非空的档位名单；**缺省表由 A0 的 `tierCovers` 生成**、只有这一份实现 —— 简单任务四档都够（含 unknown）、中等要 medium / hard、难只要 hard，v1.31 起）；每一层不认识的字段都拒绝（文案点名这一层认哪些字段）。
- 名字（v1.31 起池名与类别名分两套规范）：**池名**（`pools` 的键）只允许小写字母 / 数字 / `-`，1–40 位，以小写字母开头（`^[a-z][a-z0-9-]{0,39}$`）—— 池名只有一种写法，大写、下划线、点、数字开头、41 位一律 `dispatch_policy_invalid`（文案带「池名」两个字与这条规范）；它是池的**唯一出处**，worker 画像的 `pool` 必须逐字等于它（§2.30）。**任务类别名**（`priority.byKind` 的键与 `reserve.*.onlyFor` / `budgets.*.reserveFor` 里的项）仍只允许字母 / 数字 / `_` / `-`，1–64 位，以字母或数字开头。池名、名单里的项不许重复。
- 引用：`priority.default` / `priority.byKind.*` 的项与 `reserve` / `weights` / `budgets` 的键必须是 `pools` 里已有的池；有池时 `priority.default` 至少要有一个池。
- 数字：`claimGraceMs` / `unmatchedTimeoutMs` / `weights.*` / `budgets.*.perHour` / `pools.*.wakeIntervalMs` 必须是正的有限数；`concurrency` 必须是正整数；`balance` 只能是 `cheapest-first` / `weighted` / `manual`。
- 池的可选字段（v1.33 起，SAC FIX3 · A2-5）：`pools.*.wakeIntervalMs` —— 这个池两次唤醒之间的最小间隔（毫秒），调度泵逐池取它，**不写 = 回落泵的全局可调项**（`tuning.poolWakeIntervalMs`，服务按节拍填）；显式 `undefined` 与不写一样。可选字段不落键：校验通过的策略里，没写它的池没有这个键。
- 在制上限段（`missionWip`，可选段，v1.54）：**没写不出键**（写这一段之前落盘的策略文件必须仍然合法 —— 缺字段不补缺省的纪律只对「写了的段」生效），写了就要写全 `limit`（正整数 1..100；`0` 与负数都拒绝 —— 上限 0 等于「永远不派活」，不该由一份配置静悄悄地定下来）；`byInstance` 可选（不写不出键），键是**项目实例 id**（只认字母 / 数字 / `_` / `-`，1–64 位），值同样是 1..100 的整数，逐实例覆盖优先于全局 `limit`；条数上限 64。读侧口径在 `core/dispatch-policy/mission-wip.ts`（逐实例覆盖 → 全局 `limit` → 缺省 2），`stratix_mission_ready` / `stratix_copilot_status` 与调度泵读的是同一份。
- 上限：池 / 类别 / 各类名单的条数各不超过 64；模型族是不带空白的非空字符串（不超过 64 码点）。
- 问题清单逐字段写进 `message`（每条以字段路径开头，用「；」隔开，至多 50 条，超出的只报条数）。`pools` 自己不合规时跳过「引用了不存在的池」那一类检查 —— 否则每个引用都会跟着报一条，把真正的问题淹掉。

**边界**：

- `policy` 是**完整的新策略，不是补丁**：不存在「没写的字段沿用它原来的值」，所以先用 `stratix_dispatch_policy_get` 读现状、在它基础上改，再整份发回来。
- 现有文件坏了（不是合法 JSON / 校验不过）：`previous_source` 为 `degraded`、`problem` 写明哪里不对，diff 相对**缺省策略**算；预览不修文件，`confirm` 落盘的那一次顺手把它修好。
- 与现值完全相同的策略带 `confirm`：照常写盘并记一行审计（`diff` 为 `[]`）—— `confirm` 是一次明确的「就这么定」，不是「有变化才写」。
- `reason` 去掉首尾空白后不能为空、不超过 500 码点，原样进审计行；它是调用方自述的说明，**不作为信任凭据**（同 §2.24 的 `source`）。
- 本工具只落盘与记审计，**不派活、不动任务**：策略什么时候起作用取决于调度泵；已经认领的任务不受策略变更影响。
- 在制上限（v1.54）：改 `missionWip` 段就是改「同时允许多少条编组任务在制」—— 调度泵与就绪队列读的都是这一份（读口每次重读盘，改完立即生效，不用重启）。整份替换的纪律对它一视同仁：不写这一段 = 回落缺省上限 2（**不是**「沿用原来的上限」）。
- 服务自身的文件读写上限是 4 MiB（合法策略各项顶格实测约 194 万字节，一定写得进去也读得回来）；经 HTTP `/mcp` 发送时还受 MCP 侧 1mb 的帧上限约束（§4.4）。

**鉴权**：与 `stratix_task_assign` 同一把尺（活跃 driver 判定；v1.32 起，SAC FIX2 · A2-2）—— **不是活跃驱动者一律 `driver_not_active`**，预览与落盘都要过。身份取「driver 入参 → 端点缺省」（v1.72 补入参，见上文）。除这道闸外，约束靠三件事：必填的 `reason`、两段式 `confirm`、只追加的审计账本。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `policy` 不是对象或缺失；`reason` 缺失、全是空白或超过 500 码点；`confirm` 不是布尔；`driver` 形状不合规（不是字符串 / 含空白或控制字符 / 超过 100 码点）；未知字段；宿主标的来源（审计行的 `actor`）为空或超过 100 码点（`DispatchPolicyError.code='invalid_meta'`） |
| `dispatch_policy_invalid` | `policy` 内容不合规（`DispatchPolicyError.code='invalid_policy'`）：缺必填字段 / 不认识的字段 / 引用不存在的池 / 数字不是正数 / `priority.default` 为空等，`message` 逐字段列出（每条以字段路径开头）；**不带 `confirm` 与带 `confirm` 都一样报**，策略文件与审计账本都不动 |
| `driver_not_active` | 行使身份不是项目的活跃驱动者（v1.32 起，SAC FIX2 · A2-2；v1.72 起身份取「driver 入参 → 端点缺省」）—— 预览与落盘都要过；判定在 handler 最前，策略文件与审计账本一个字都不写，也不替调用方改驱动者注册表 |
| `internal_error` | 本进程没有接 `dispatchPolicy` 端口（stdio 等宿主）；或现有策略文件读不出来（权限 / 不是普通文件 / 超过 4 MiB 上限）；或写文件 / 写审计失败（`DispatchPolicyError.code='io'`；审计写不进去时策略文件已退回原样，文案里说明） |

---

### 2.28 `stratix_label_define`（v1.28 新增）

> **排序位**：第 34 位（排序位 29.3，排在工具清单**末尾** —— `label` 域本次新开；条目号 §2.28 按「只加不删」追加在末尾）。
> **v1.28 新增**：**受控标签词表的维护面**（调度代码化 A0）—— 任务要什么、worker 擅长什么，都只能取自这份词表；词表外的标签后续一律拒收（`unknown_label`）。**不走状态机**（§3.4）。

**description**

> 维护受控标签词表：加标签、移除标签、列出词表。标签形式是 <命名空间>:<名字>，命名空间四种：kind（活的样子）/ lang（语言）/ domain（模块）/ skill（技能）。
> 何时用：入队任务或改 worker 画像前先看有哪些标签可用（action=list）；要用的标签不在词表里（拿到 unknown_label）就先加进去（action=add）；一个标签确实没人用了再移除（action=remove）。
> 何时不用：查某个 worker 擅长什么 —— 用 stratix_capability_get；词表只回答「有哪些标签」，不回答「谁有这个标签」。
> 边界：action=list 不接受 labels；add / remove 必须带 labels（一次最多 64 个），整批要么全成要么全不成（有任何一个被拒，文件一个字不改）；
> 已在词表里的标签不能再加（invalid_arguments）；移除前查引用，仍有任务或画像在用的标签不能移除；单个命名空间最多 128 个标签。
> 词表是调度配置（label-vocabulary.json），不进世界态，改了立即生效、不用重启。
> 错误：invalid_arguments（标签形式不对 / 已在词表里 / action 与 labels 不匹配 / 仍有引用）/ unknown_label（要移除的标签不在词表里）/ internal_error（本进程没有词表存储，或写文件失败）。

> ⚠️ **`action` 是切片合同点名的参数形状**（`add` / `remove` / `list`），与[附录 C](#附录-c新工具评审清单)「无 `action` / `op` / `mode` 这类万能枚举参数」不一致。取舍：三个取值围绕同一份词表、共用同一套参数（只有 `labels`），不是「一个取值一套参数」的万能枚举；切片合同逐字给了工具名与参数，拆成三件不在本切片写范围 —— 记在这里供评审裁决。

**inputSchema**

{
  "type": "object",
  "properties": {
    "action": { "type": "string", "enum": ["add", "remove", "list"], "description": "add = 把标签加进词表；remove = 从词表移除（先查引用）；list = 列出全部标签。" },
    "labels": { "type": "array", "items": { "type": "string", "minLength": 1, "maxLength": 100, "description": "一个标签：<命名空间>:<名字>。" }, "maxItems": 64,
                "description": "add / remove 必填：要加或要移除的标签（一次最多 64 个）；list 不接受。" }
  },
  "required": ["action"],
  "additionalProperties": false
}
```

**返回（成功）**

// action=list（从没写过盘：回内置的起始词表，不落盘）
{ "ok": true, "data": {
  "action": "list",
  "vocabulary": { "kind": ["bugfix", "docs", "evidence", "feature", "integration", "release-verify", "review", "tests", "ui-tweak"],
                  "lang": ["css", "python", "ts"],
                  "domain": ["docs", "engine", "gateway", "hud", "mcp"],
                  "skill": ["integration", "release", "review", "vision"] },
  "total": 21, "file": "label-vocabulary.json" } }
```

// action=add（action=remove 把 added 换成 removed，其余同形）
{ "ok": true, "data": {
  "action": "add", "added": ["domain:scheduler"],
  "vocabulary": { /* 改后的整份词表（四类齐全、各按码位序），形状同上 */ },
  "total": 22, "file": "label-vocabulary.json",
  "poll": { "tool": "stratix_label_define", "args": { "action": "list" } } } }
```

**映射与落点**：落点 = 新的 `LabelStore`（纯逻辑在 `src/core/labels/vocabulary.ts`：解析 / 校验 / 增删全是纯函数；落盘 `src/app/services/persistence/label-store.ts`），经 `McpHost.labelStore` 端口注入（`src/stratix-gateway/index.ts` 的 `createCoreMcpHost({ labelStore })`）。**这是一条新的文件型持久化面** —— `<dataDir>/label-vocabulary.json`（`{ version, savedAt, labels: { kind, lang, domain, skill } }`；文件里的键叫 `labels`，线上回执里叫 `vocabulary`），不进 `WorldState`、不进 SQLite，由 service 进程（它管 `dataDir`）独占写，写文件用「同目录临时文件 + rename」原子替换。**不发 `HudCommand`、不走状态机**（§3.4）：工具只做「读盘 → 逐个算 → 落盘」，读-算-写之间没有 `await` —— 一批标签里任何一个被拒就不写盘，**文件一个字都不改**。

**「空」是什么**：词表不是从零长出来的 —— 文件不存在（从没写过：**不落盘、不记日志**）与文件损坏都回到**起始词表**（内置基线 21 个：kind 9 / lang 3 / domain 5 / skill 4，`INITIAL_LABEL_VOCABULARY`），不是四个空清单。坏文件（读不出来 / JSON 坏 / 版本或字段不合法）降级时**打一行带文件路径的日志**，文件原样不动，下一次成功写盘把它盖掉 —— 丢的只是「后加的标签」，内置的那批还在。

**引用计数**：移除前经端口 `McpHost.countLabelReferences(label) → { tasks, profiles }` 查还有多少任务、多少画像在用它；`tasks` 或 `profiles` 大于 0 ⇒ 拒。v1.31 起组合根挂上了真实计数（`src/stratix-gateway/service/label-ports.ts` 的 `createLabelReferenceCounter`）：`tasks` = 世界态里 `labels.kind` 对应的 `kind:<名字>`、或 `requires` / `excludes` 含它的任务数（**任何相位都算**，含已收尾的历史任务 —— 移除一个还被任务单引用的标签，那张任务单的筛选条件就永久失效；世界态的任务列表有上限，被挤掉的旧任务不计）；`profiles` = 能力登记表里 `labels` 含它的记录数。stdio 等没挂这个端口的宿主仍用恒回 0 的缺省实现（`noLabelReferences`）。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `action` 缺失或不在 `add` / `remove` / `list` 内；`list` 带了 `labels`；`add` / `remove` 没带 `labels` 或是空数组；`labels` 超过 64 个或有非字符串 / 空串项；标签**形式不合法**（命名空间不在四种内 / 名字不是 `[a-z0-9-]+` / 大小写不对 / 带空白 —— **原样读入、不 trim**：`kind:tests ` 带尾空格是「不合法」，不会被洗成 `kind:tests` 加进去）；要加的标签已在词表里；命名空间到了 128 个的上限；要移除的标签仍有引用（失败信封带 `details { label, tasks, profiles }`）—— 以上**文件一个字都不改** |
| `unknown_label` | 要移除的标签不在词表里（失败信封带 `details.unknown`；**文件不变**） |
| `internal_error` | 本进程没有接 `labelStore` 端口（stdio 等宿主）；或写文件失败（**本次修改没有落盘**，词表还是改动前的样子） |

---

### 2.29 `stratix_capability_get`（v1.28 新增）

> **排序位**：第 35 位（排序位 29.4，紧跟 `stratix_label_define`；条目号 §2.29 按「只加不删」追加在末尾）。
> **v1.28 新增**：**能力登记表读面**（调度代码化 A0）—— 一个「通道 + 模型」能做什么：能力档 / 模态 / 标签 / 池 / 并发 / 提示词模板。

**description**

> 读能力登记表：不带 key 列出全部 worker 画像的摘要；带 key 读一条的全文（模态声明、证据、提示词模板）。
> 何时用：派活前看哪个 worker 擅长什么（能力档、模态、标签、池、并发）；拿到 capability_not_found 后确认 key 的写法；改画像前先读回现状。
> 何时不用：改画像用 stratix_worker_profile_set；查有哪些标签可用用 stratix_label_define（action=list）。
> 边界：只读。记录按 key 码位序稳定排序；key 的形式是 <通道>+<模型>（如 openclaw+newapi/qwen4-35b-a3b）。列表只回摘要，章程与剧本正文要带 key 才读。
> 能力档按任务族分开记（code / docs / ui / analysis），unknown 表示没评测过（只能领简单任务且必须过评审）。
> 错误：invalid_arguments / capability_not_found（登记表里没有这个 key）/ internal_error（本进程没有能力登记表存储）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "key": { "type": "string", "minLength": 1, "maxLength": 200, "description": "能力记录的键：<通道>+<模型>；缺省列出全部记录的摘要。" },
    "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…，认领回执里的 scopeToken）的第二种载体：没有 Authorization 头载体能力的调用方随每次调用携带（v1.40 起本工具也声明，SAC FIX5 · R3-03 半边）。与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）。" }
  },
  "additionalProperties": false
}
```

**返回（成功）**

不带 `key` —— 列全部记录的摘要（登记表最多 64 条，整份回，`truncated` 恒 `false`）：

{ "ok": true, "data": {
  "records": [
    { "key": "openclaw+newapi/qwen4-35b-a3b", "runtime": "openclaw", "model": "newapi/qwen4-35b-a3b",
      "competence": { "code": "medium", "docs": "hard", "ui": "simple", "analysis": "unknown" },
      "modalities_supported": ["vision"], "labels": ["kind:tests", "lang:ts"],
      "pool": "local", "concurrency": 2,
      "evidence": { "evaluated_at": null, "stale": false },
      "templates": { "charter": true, "playbook_count": 1 } } ],
  "returned": 1, "total": 1, "truncated": false, "file": "capability-registry.json" } }
```

带 `key` —— 一条记录的全文（摘要之外多出模态声明、证据明细、章程与剧本正文；缺席的可选项回 `null`，不出 `undefined`）：

{ "ok": true, "data": { "record": {
  "key": "openclaw+newapi/qwen4-35b-a3b", "runtime": "openclaw", "model": "newapi/qwen4-35b-a3b",
  "competence": { "code": "medium", "docs": "hard", "ui": "simple", "analysis": "unknown" },
  "evidence": { "evaluated_at": null, "stale": false, "prior": {}, "record": {} },
  "modalities": { "vision": { "native": false, "via_tool": "image_reader", "granted": true, "probe": "probe-48 @ 2026-12-09 通过" } },
  "modalities_supported": ["vision"],
  "labels": ["kind:tests", "lang:ts"],
  "pool": "local", "concurrency": 2,
  "templates": { "charter": "交付前自测；报告写明没做的事", "playbooks": { "kind:tests": "先跑定向测试再交" } } } } }
```

| 字段 | 说明 |
|------|------|
| `competence` | 四个任务族（`code` / `docs` / `ui` / `analysis`）的能力档，恒四键齐全：`simple` / `medium` / `hard` / `unknown` |
| `modalities` | 六项模态（`vision` / `imageGen` / `videoGen` / `audioGen` / `browser` / `computerUse`）里**声明了的**那几项；每项 `{ native, viaTool, granted, probe }`。没声明 = 不支持 |
| `modalities_supported` | **具备**的模态：`native: true`，或 `viaTool` 非空且 `granted: true`（经工具授权支持）。只声明了工具但没授权的不在列（声明了 ≠ 具备） |
| `labels` | 擅长哪类活，取自受控词表（§2.28）；码位序、已去重 |
| `evidence`（全文） | `evaluated_at`（没有回 `null`）、`stale`（没有回 `false`），外加两份明细：`prior[族] = { first_pass: { simple, medium, hard }, out_of_scope, bench, at }`（先验评测）、`record[族] = { outcomes: [{ difficulty, passed, at }] }`（后验档案）。**只由评测写入**（`stratix_capability_eval` 留给后续切片）—— v1.28 里没有工具写它，经 `stratix_worker_profile_set` 新建的记录证据恒为空（`prior` / `record` 回 `{}`、`evaluated_at` 回 `null`） |
| `evidence`（摘要） | 只有 `evaluated_at` 与 `stale` 两个读数 |
| `templates` | 全文回 `{ charter, playbooks }` 正文；摘要只回 `{ charter: 是否有, playbook_count: 份数 }` |

**映射与落点**：落点 = 新的 `CapabilityStore`（纯逻辑在 `src/core/capability/`；落盘 `src/app/services/persistence/capability-store.ts`），经 `McpHost.capabilityStore` 端口注入。**这是一条新的文件型持久化面** —— `<dataDir>/capability-registry.json`（`{ version, savedAt, records: [...] }`，最多 64 条、按 key 码位序），不进 `WorldState`、不进 SQLite，由 service 进程独占写。文件不存在 ⇒ 空表（**不记日志**：从没登记过是事实，不是故障）；读不出来 / JSON 坏 / 版本或字段不合法 / **任意一条记录校验不过 / 同一个键出现两次** ⇒ **整份判损坏、降级为空表并打日志**（不半恢复：半张表会让调度以为「没有别的 worker」），不报错。端口缺省 = 本进程没有登记表存储，如实报 `internal_error`，不回一个空列表冒充读到了。

**线上格式与落盘格式**：线上按 MCP 惯例 snake_case（`viaTool` / `first_pass` / `out_of_scope` / `evaluated_at` / `modalities_supported` / `playbook_count`），落盘文件按领域格式 camelCase（`viaTool` / `firstPass` / `outOfScope` / `evaluatedAt`）。翻译只在工具层，core 与落盘不认识线上键名。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `key` 给了但不是字符串 / 超 200 码点（schema 门）。只有空白的 `key` **不报错** —— 读参时先 trim（`src/stratix-gateway/mcp/args.ts` 的 `optionalString`，与既有工具同一口径），trim 完是空串就按「没给」处理 ⇒ 列全部；查找用的也是 trim 后的 `key` |
| `capability_not_found` | 带 `key` 读而登记表里没有这条记录 —— `key` 形状不对（如少了 `+`）也是这一码：读面不猜、不回一个空记录。失败信封带 `details.key` |
| `internal_error` | 本进程没有接 `capabilityStore` 端口（stdio 等宿主） |

---

### 2.30 `stratix_worker_profile_set`（v1.28 新增）

> **排序位**：第 36 位（排序位 29.5，紧跟 `stratix_capability_get`；条目号 §2.30 按「只加不删」追加在末尾）。
> **v1.28 新增**：**worker 画像的声明部分写面**（调度代码化 A0）—— 按 `key` 写入：在就改、不在就新建。证据不在这里改（只由评测写入）。**不走状态机**（§3.4）。

**description**

> 改一个 worker 画像的声明部分：能力档、模态、标签、池、并发、提示词模板。key 在登记表里就改，不在就新建（新建的记录四个任务族都是 unknown）。
> 何时用：新通道 / 新模型接进来时登记它能做什么；评测评出结果后把某个任务族的档位写上；授予或撤掉一项模态（如看图）；调整它所在的池与并发；挂上章程与剧本。
> 何时不用：只看画像用 stratix_capability_get；加标签用 stratix_label_define（这里的 labels 必须已在词表里）。证据（先验评测 / 后验档案）不在这里改，它只由评测写入。
> 边界：key 的形式是 <通道>+<模型>。patch 里给了的字段才动：competence / modalities 逐键合并，某个键给 null 即清除（族回到 unknown、模态撤掉声明）；
> labels 整体替换；pool / concurrency / templates.charter 给 null 即清掉；templates.playbooks 逐标签合并，给 null 删那一份。空 patch 被拒。
> pool 必须是调度策略里已定义的池名（池的唯一权威是 stratix_dispatch_policy_get 看到的 pools；画像上的 pool 只是「这个 worker 属于哪个池」的标注）；池名以小写字母开头，其后小写字母 / 数字 / -，最长 40 位。
> labels 最多 64 个且必须在词表内；章程不超过 6000 码点，单份剧本不超过 3000 码点，一条记录最多 16 份剧本。
> 回执的 changed 列出真正改变了取值的字段（值没变的不列）；重复发同一个 patch 不会产生第二条记录。
> 鉴权（**v1.72 补**，task_1797399499333_14）：与 stratix_dispatch_policy_set 同一把尺 —— 行使身份必须是本项目的活跃 driver，否则 driver_not_active（不可重试）。**身份取「driver 入参 → 端点的缺省 driver」**（都没给按公共端点 external:mcp / 副驾端点 ui-copilot 算）。画像是整个部署共用的登记表，「谁能改它」与「谁能改调度策略」是同一类问题 —— 策略面自 v1.32 起守门，画像面此前**没有**这道闸（文件头自认「不做 per-tool 的 driver 守门」），v1.72 起两道闸口径一致。
> **driver 入参（可选 · v1.72 补）**：`driver`（string，1..100 码点）—— 行使身份。给了就按它判，不给就回落端点缺省身份。**形状不合规当场 `invalid_arguments`**（不静默回落成端点身份）。
> 错误：driver_not_active（当前端点不是本项目的活跃 driver，不可重试）/ invalid_arguments（key 或 patch 形状不对、越界、空 patch、登记表已满）/ unknown_label（labels 里有不在词表里的标签，details.unknown 列出是哪些）/ unknown_pool（pool 不在调度策略里，details.pool 是那个池名；不可重试；hint 按 pools 配置形态自解释 —— pools 未配置 ⇒ 指路「先在 dispatch-policy.json 配 pools 再设画像」，有 pools 但键不命中 ⇒ 列出现有池名，见下方错误表）/ internal_error（本进程没有存储或调度策略，或写文件失败）。

**inputSchema**（等价缩写：四个任务族、六项模态各只把形状写一遍，逐字的 schema 以 `tools/list` 为准）

{
  "type": "object",
  "properties": {
    "key": { "type": "string", "minLength": 1, "maxLength": 200, "description": "能力记录的键：<通道>+<模型>（如 openclaw+newapi/qwen4-35b-a3b）；不在登记表里就新建。" },
    "patch": {
      "type": "object",
      "properties": {
        "competence": {
          "type": "object",
          "properties": {
            // code / docs / ui / analysis 各一项，形状相同（description 只在末尾注明是哪个族）；enum 含 null（v1.31：允许 null 的可枚举字段必须把 null 写进 enum）
            "code":     { "type": ["string", "null"], "enum": ["simple", "medium", "hard", "unknown", null], "description": "能力档：simple / medium / hard / unknown；unknown = 没评测过（只能领简单任务且必须过评审）；null = 这个族回到 unknown。（code 族）" },
            "docs":     { "type": ["string", "null"], "enum": ["simple", "medium", "hard", "unknown", null], "description": "……（docs 族）" },
            "ui":       { "type": ["string", "null"], "enum": ["simple", "medium", "hard", "unknown", null], "description": "……（ui 族）" },
            "analysis": { "type": ["string", "null"], "enum": ["simple", "medium", "hard", "unknown", null], "description": "……（analysis 族）" }
          },
          "additionalProperties": false,
          "description": "按任务族写能力档；没给的族不动。"
        },
        "modalities": {
          "type": "object",
          "properties": {
            // vision / imageGen / videoGen / audioGen / browser / computerUse 各一项，形状相同
            "vision":       { "type": ["object", "null"], "required": ["native"], "additionalProperties": false,
                              "description": "模态声明：native 原生支持；或 { native: false, viaTool: 工具名, granted: true } 经工具授权支持；null = 撤掉这项声明。",
                              "properties": {
                                "native":   { "type": "boolean", "description": "是否原生支持。" },
                                "viaTool": { "type": ["string", "null"], "maxLength": 128, "description": "经哪个工具支持（工具名）；原生支持时省略或给 null。" },
                                "granted":  { "type": "boolean", "description": "这个工具当前是否已授权；经工具支持必须为 true 才算具备。" },
                                "probe":    { "type": ["string", "null"], "maxLength": 500, "description": "探针证据（如「probe-48 @ 2026-12-09 通过」）；声明要有证据。" } } },
            "imageGen": { /* 同 vision */ },
            "videoGen": { /* 同 vision */ },
            "audioGen": { /* 同 vision */ },
            "browser":       { /* 同 vision */ },
            "computerUse": { /* 同 vision */ }
          },
          "additionalProperties": false,
          "description": "模态声明，逐项合并；某一项给 null 即撤掉这项声明。"
        },
        "labels": { "type": "array", "items": { "type": "string", "minLength": 1, "maxLength": 100, "description": "一个词表内的标签：<命名空间>:<名字>。" }, "maxItems": 64,
                    "description": "这个 worker 擅长哪类活（整体替换）；必须都在词表内。" },
        "pool": { "type": ["string", "null"], "minLength": 1, "maxLength": 64, "description": "所在的池（小写字母、数字、._-）；null = 清掉。" },
        "concurrency": { "type": ["integer", "null"], "minimum": 1, "maximum": 64, "description": "最多同时接几条任务（1..64）；null = 清掉。" },
        "templates": {
          "type": "object",
          "properties": {
            "charter":   { "type": ["string", "null"], "maxLength": 6000, "description": "章程正文（边界、交付协议、报告格式；不超过 6000 码点）；null = 清掉。" },
            "playbooks": { "type": "object", "additionalProperties": true, "description": "剧本：{ \"<任务标签>\": 正文 }，逐标签合并；某个标签给 null 即删掉这份剧本。" }
          },
          "additionalProperties": false
        }
      },
      "additionalProperties": false
    },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。" }
  },
  "required": ["key", "patch"],
  "additionalProperties": false
}
```

**patch 语义**（一句话：**给了的字段才动，映射逐键合并，null 清除**）

| 字段 | 语义 | 给 `null` |
|------|------|----------|
| `competence` | 按任务族逐键合并；族、档不在词表内或是个空对象 ⇒ 拒。**inputSchema 的 `enum` 含 `null`**（v1.31）：type 允许 null 的可枚举字段必须把 `null` 写进 enum —— 否则合规的客户端侧校验器（ajv / zod / 各家 MCP client）会按 enum 拒掉服务端其实收的 `null`；schema 门的 enum 对 `null` 同样生效（enum 含 `null` 才收），两边一个口径 | 这个族回到 `unknown` |
| `modalities` | 逐项合并；六项之外的名字 ⇒ 拒；声明形状 `{ native（必填）, viaTool?, granted?, probe? }`，空对象 ⇒ 拒 | 撤掉这项声明（= 不支持） |
| `labels` | **整体替换**（去重、码位序；空数组 = 清空这条记录的标签）；必须都在词表内（§2.28），有词表外的 ⇒ `unknown_label` | 不接受（schema 门拒） |
| `pool` / `concurrency` | 整体替换；**pool 必须逐字命中调度策略 `pools` 里已有的池名**（v1.31：池名以小写字母开头，其后小写字母 / 数字 / `-`，最长 40 位 —— 策略里定义不出别的写法；形状预检仍放宽到小写字母 / 数字 / `._-`、≤ 64 位，过得了形状却对不上策略的 ⇒ `unknown_pool`）/ 并发是 1..64 的整数 | 清掉 |
| `templates.charter` | 整体替换；非空白正文 ≤ 6000 码点（按码点算，不 trim） | 清掉章程 |
| `templates.playbooks` | 逐标签合并；键必须是合法标签、值是非空白正文 ≤ 3000 码点；一条记录最多 16 份（合并后超了 ⇒ 拒） | 删掉这份剧本（删光后 `playbooks` 键整个消失；章程还在时 `templates` 留下章程） |

**返回（成功）**（受理回执：`record` 是改后记录的摘要，形状同 §2.29 列表里的 `records[]` 每一条）

{ "ok": true, "data": {
  "key": "openclaw+newapi/qwen4-35b-a3b", "created": true,
  "changed": ["competence", "modalities", "labels", "pool", "concurrency", "templates"],
  "record": { "key": "openclaw+newapi/qwen4-35b-a3b", "runtime": "openclaw", "model": "newapi/qwen4-35b-a3b",
              "competence": { "code": "medium", "docs": "hard", "ui": "simple", "analysis": "unknown" },
              "modalities_supported": ["vision"], "labels": ["kind:tests", "lang:ts"],
              "pool": "local", "concurrency": 2,
              "evidence": { "evaluated_at": null, "stale": false },
              "templates": { "charter": true, "playbook_count": 1 } },
  "poll": { "tool": "stratix_capability_get", "args": { "key": "openclaw+newapi/qwen4-35b-a3b" } } } }
```

**映射与落点**：同 §2.29 的 `CapabilityStore`，另经 `McpHost.labelStore` 读词表（`patch.labels` 必须都在词表里）。合并的裁决全在 core 的 `applyCapabilityPatch`（`src/core/capability/patch.ts`，纯函数、不改入参）：工具只做「读盘 → 算 → 落盘」。顺序是 **先校验（`key` → patch 形状 → 词表 → 容量）、再合并、最后落盘** —— 任一步被拒，`capability-registry.json` **一个字都不改**；读-算-写之间没有 `await`，单进程里并发的两次调用不会互相盖掉对方的修改。

**`key` 的形式**：`<通道>+<模型>`，在第一个 `+` 处切（模型名里可以再有 `+`）；通道是小写字母、数字、`._:-`（以字母或数字开头，≤ 64 位），模型非空、不含空白、≤ 128 位，整个 `key` ≤ 200 位。读参时先 trim（同 §2.29，`requireString`）：回执里的 `key` 是 trim 后的；trim 完是空串（如只给空白）⇒ `invalid_arguments`。形状不对 ⇒ `invalid_arguments`（不拼一个解析不回来的键）。

**幂等**：重复发同一个 patch ⇒ 第二次回 `created: false, changed: []`（值没变的不列），**不产生第二条记录**（§3.4）。

**证据只由评测写入**：`evidence`（先验评测 / 后验档案 / 评测时刻 / `stale`）在 patch 里**没有入口**（带了 ⇒ 不认识的字段，拒）。`stratix_capability_eval` 留给后续切片 —— v1.28 里登记表上的证据恒为空，能力档靠人 / 副驾经本工具声明。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `key` / `patch` 缺失；`key` 形状不对；patch 是空对象或带不认识的字段（含 `evidence`）；`driver` 形状不合规（不是字符串 / 含空白或控制字符 / 超过 100 码点）；上表任一形状 / 上限不满足（不认识的族 / 档 / 模态、空对象、标签形式不合法或超过 64 个、池名 / 并发越界、剧本超过 16 份、正文空白或超长、`viaTool` / `probe` 超长）；登记表已有 64 条记录且 `key` 是新的（登记表没有删除工具：确认真的用满了，手动整理 `dataDir` 下的 `capability-registry.json`）—— 以上**文件一个字都不改** |
| `driver_not_active` | 行使身份不是本项目的活跃驱动者（v1.72 补，task_1797399499333_14）—— 判定在 handler 最前（零副作用的先拒），`capability-registry.json` **一个字都不改**；`retryable: false` |
| `unknown_label` | `patch.labels` 里有不在词表里的标签（失败信封带 `details.unknown`：保持 patch 里的顺序、已去重；**文件不变**） |
| `unknown_pool` | `patch.pool` 给了非 null 的值，却不是调度策略 `pools` 里已有的池名（v1.31；池的唯一权威是策略）。失败信封带 `details.pool`（那个池名）；**文件不变**。**hint 按 pools 配置形态自解释（v1.73，task_1797401552356_26）**：pools 未配置（策略文件还没落盘，或落了盘但没有任何池；用 stratix_dispatch_policy_get 可确认）⇒ hint 指路「先在 dispatch-policy.json 配 pools（或经 stratix_dispatch_policy_set 落盘一份带 pools 的策略）再设画像，配好后重发同一个 patch」；有 pools 但键不命中 ⇒ hint 列出现有池名（码位序，一行一个，超过 300 码点按整行截断、尾部指向 stratix_dispatch_policy_get 看全量）与改法（对照现有池名改 patch.pool，或先用 stratix_dispatch_policy_set 定义新池）。码 / message / details / retryable 两种形态**逐字不变**，变只有 hint（文案层） |
| `internal_error` | 本进程没有接 `capabilityStore` 或 `labelStore` 端口（stdio 等宿主）；或 `patch.pool` 给了非 null 的值而本进程没有接 `dispatchPolicy` 端口（核对不了就不落盘）；或写文件失败（**本次修改没有落盘**，画像还是改动前的样子） |

---

### 2.31 `stratix_task_enqueue`（v1.29 新增）

> **排序位**：第 37 位（排序位 29.6，紧跟 `stratix_worker_profile_set` 的 29.5；条目号 §2.31 按「只加不删」追加在末尾）。
> **v1.29 新增**：**拉取式任务的入队面** —— 把一件带 SPEC 的活放进待领池，不派给任何角色；承接人到 worker 用 `stratix_task_claim`（§2.32）认领时才定。

**description**

> 把一件活放进待领池（拉取式任务）：只入队、不派给任何角色，等 worker 用 stratix_task_claim 认领时才定承接人。
> 何时用：副驾和人商量出一件可独立交付的活（有明确的 SPEC、写范围与验收命令），交给池里的 worker 去干。
> 何时不用：要指定某个角色立刻去干 —— 用 stratix_task_assign。
> 边界：入队即返回，不等开工。title 必填（trim 后 1..80 码点、单行）；prompt 是 SPEC 全文（不含标题行）；
> 落库的需求全文 = "# <title>" + 空行 + prompt，拼接后整体上限 20000 码点。
> kind 必填，传裸名字（如 tests / feature / review，不带 kind: 前缀）；requires / excludes 是 <命名空间>:<名字> 形状的标签（如 lang:ts）。
> kind / requires / excludes 必须在受控词表里（不在 ⇒ unknown_label，details.unknown 列出是哪些；先用 stratix_label_define 查词表 / 加标签）。
> delivery 必填：allowedPaths（非空）与 verificationCommands（非空），forbiddenPaths 可缺省为 []；认领时 Stratix 据此建隔离 worktree，baseRef 缺省 origin/master。
> verificationCommands 一律从任务 worktree **仓根**执行 —— 命令里的相对路径按仓根写：正例 `python3 scripts/tests/test_x.py`，反例 `tests/test_x.py`（缺 `scripts/` 前缀，仓根执行必失败；task_1797439388320_5 事故原型）。派单工具对这种缺前缀写法有警告放行的启发式预检（scripts/stratix-dispatch.py，识别得出才警告，不拦派单不改写命令）。
> allowedPaths / forbiddenPaths 每项只能是一条不含空白的路径；多条路径必须写成独立数组项。条目含空白时 invalid_arguments 零副作用拒收并点名条目，不按空白猜测拆分；泵收到既存坏池条目时记结构化审计并不派单。
> **组合根接线缺省写域**（@since task_1797513034002_65）：`delivery` 缺省放行一组「接线常客」文件（与 `stratix_task_assign` 同一份清单、同一条派生口径：显式已盖住的不重复追加，forbidden 盖住的不放行）；缺省条目不参与认领面的写范围排他判定（共享授权），其余排他语义逐字不变。
> 引擎用例已入门禁（task_1797095573995_23）：交付合同的 `verificationCommands` **固定追加一条** `npm --prefix packages/task-engine run test`（引擎自带 runner，在任务 worktree 内真实执行）；引擎用例同时已被根 jest 的 `roots` 收编（`packages/task-engine/tests`），故全量 `npx jest` 与 CI 的引擎切片都自动覆盖它 —— 但那条显式命令不可省：根 jest 覆盖的是「仓里有这些用例」，显式命令覆盖的是「**本次交付的这份 worktree 里**引擎用例真跑过」。
> priority（P0–P3）是候选排序的第一键，缺省按 P2；family / difficulty / risk / needs / poolHint 原样落在任务上，匹配与池策略由后续切片读。
> timeoutMs 缺省 600000、上限 3600000；idleTimeoutMs 缺省不启用，传 0 用推荐默认 180000。
> 任务落进当前活跃副本（回执 instanceId），计入该副本的在办任务上限；入队后相位 queued、pipeline.stage = queued。
> driver 是入队方的项目活跃驱动者标识（缺省 = 当前 MCP 端点身份）；外部 agent 先用 stratix_driver_claim 显式接管再携同一 driver 入队。
> missionId 给了就把任务挂在那条编组任务上；编组任务不存在时拒收（mission_not_found），零副作用：不建单。
> 任务树扇出闸（fanout，v1.43）：带 missionId 的入队，深度或每层活跃并发超上限会被拒（fanout_blocked，details 说明撞的是哪条）——
> 上限缺省深度 3 层 / 每层 8 个，调度策略的 fanout 段可整体与逐池覆盖；被拦就砍枝（收子任务或挂更浅的父任务）或提额后重试。
> 错误：invalid_arguments（title / prompt / kind / 标签形状 / 交付合同 / 超时越界、顶层或 delivery 内的未知字段）/
> unknown_label（kind / requires / excludes 不在受控词表，不可重试：先 stratix_label_define）/ driver_not_active（不可重试）/ mission_not_found（不可重试）/ fanout_blocked（不可重试：任务树扇出超上限，砍枝或提额后再入队）/ task_capacity_exceeded（可重试：在办任务到了上限）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "title": { "type": "string", "minLength": 1, "description": "任务标题（必填）：trim 后 1..80 码点、单行。落库的需求全文 = \"# <title>\" + 空行 + prompt；候选清单与任务看板用这个标题。" },
    "prompt": { "type": "string", "minLength": 1, "maxLength": 20000, "description": "SPEC 全文（任务指令原文，不含标题行）；拼接标题后整体上限 20000 码点。" },
    "kind": { "type": "string", "minLength": 1, "maxLength": 100, "description": "任务类型（必填），传裸名字，如 tests / feature / review；不带 kind: 前缀。" },
    "family": { "type": "string", "enum": ["code", "docs", "ui", "analysis"], "description": "任务族（决定比哪一维的能力档）：code / docs / ui / analysis；缺省不标。" },
    "difficulty": { "type": "string", "enum": ["simple", "medium", "hard"], "description": "难度档：simple / medium / hard；缺省不标。" },
    "risk": { "type": "string", "enum": ["low", "medium", "high", "critical"], "description": "风险类：low / medium / high / critical；缺省不标。" },
    "priority": { "type": "string", "enum": ["P0", "P1", "P2", "P3"], "description": "优先级 P0–P3，候选排序的第一键；缺省按 P2。" },
    "needs": { "type": "array", "items": { "type": "string", "minLength": 1 }, "maxItems": 32, "description": "需要的模态能力（如 vision）；每项一个名字。" },
    "requires": { "type": "array", "items": { "type": "string", "minLength": 1 }, "maxItems": 32, "description": "worker 必须有的标签，<命名空间>:<名字>，如 [\"lang:ts\"]。" },
    "excludes": { "type": "array", "items": { "type": "string", "minLength": 1 }, "maxItems": 32, "description": "worker 不能有的标签，<命名空间>:<名字>。" },
    "poolHint": { "type": "array", "items": { "type": "string", "minLength": 1 }, "maxItems": 32, "description": "池提示（副驾与人商量后的建议，如 [\"local\"]）；每项一个名字。" },
    "baseRef": { "type": "string", "minLength": 1, "maxLength": 255, "description": "隔离工作区的基点 ref（分支 / 标签 / 提交号）；缺省 origin/master。" },
    "timeoutMs": { "type": "integer", "minimum": 1000, "maximum": 3600000, "default": 600000, "description": "这条任务每轮 CLI 执行的超时（毫秒）；缺省 600000，上限 3600000。" },
    "idleTimeoutMs": { "type": "integer", "minimum": 0, "maximum": 3600000, "description": "连续无输出判死阈值（毫秒）。缺省不启用；传 0 使用推荐默认 180000；正整数为自定义阈值。" },
    "missionId": { "type": ["string", "null"], "description": "关联的编组任务 id（必须来自 stratix_mission_create 的回执或 stratix_world_snapshot 的 missions 列表）；缺省 = 不挂编组任务。id 不存在 → mission_not_found（拒收，不建单）。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份。" },
    "delivery": {
      "type": "object",
      "description": "交付合同（必填）：allowedPaths（非空）与 verificationCommands（非空），forbiddenPaths 可缺省为 []。认领时 Stratix 据此建隔离 worktree。",
      "properties": {
        "allowedPaths": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "允许写入的 repo-relative 精确文件或目录前缀；每项一条、不含空白，多条路径写独立数组项；禁止绝对路径、..、反斜杠和 .git。" },
        "forbiddenPaths": { "type": "array", "items": { "type": "string", "minLength": 1 }, "default": [], "description": "禁止写入的 repo-relative 精确文件或目录前缀；每项一条、不含空白，多条路径写独立数组项；优先级高于 allowedPaths，缺省 []。" },
        "verificationCommands": { "type": "array", "items": { "type": "string", "minLength": 1 }, "description": "worker done 后在任务 worktree 内逐条真实执行的交付验证命令；全部 exit 0 才可 completed。" }
      },
      "required": ["allowedPaths", "verificationCommands"],
      "additionalProperties": false
    }
  },
  "required": ["title", "prompt", "kind", "delivery"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1765..._12",
  "title": "给 MCP 网关补错误码文档",
  "status": "queued",
  "source": "pull",
  "instance_id": "wsp_sandbox",
  "kind": "docs",
  "requires": ["lang:ts"], "excludes": [], "needs": [], "pool_hint": [],
  "family": "docs", "difficulty": "simple", "risk": "low",
  "priority": "P2",
  "mission_id": null,
  "driver": "ui-copilot",
  "pipeline": { "stage": "queued", "attempts": 0 },
  "workspace": {
    "base_ref": "origin/master",
    "allowed_paths": ["docs"], "forbidden_paths": [], "verification_commands": ["npm run typecheck"] },
  "timeout_ms": 600000,
  "idle_timeout_ms": null,
  "queued_at": 1765137720000,
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1765..._12" } },
  "claim": { "tool": "stratix_task_claim" } } }
```

（`priority` 回的是**生效**的那一档 —— 没给就是缺省的 P2。`claim` 只指工具、不给 `args`：认领的入参是 worker 自己的凭据（唤醒票或 `workerId`），入队方没有也不该有。回执没有 `character` / `wait` —— 没有承接角色可等，开工与否用 `poll` 查相位。）

**映射与落点**：`HudCommand.task.assign` + `source: 'pull'`（`src/core/types.ts`）→ `src/core/runtime.ts` 同步直调 `core/task/manager` 的**入队分支**。与派单分支的差别只有三处 —— 不找承接人（任务挂在占位承接人 `pool:unclaimed` 名下，认领时才定）、任务落进**当前副本**（没有角色可跟随归属）、发 `task.enqueued` 而**不发 `task.queued`** —— 角色队列的泵只认 `task.queued`，拉取式任务不会被泵领走。core 契约**只增不改**：`task.assign` 多一组可选字段（`source` / `spec` / `labels` / `family` / `difficulty` / `needs` / `risk` / `priority` / `poolHint` / `pipeline`）与两条事件（`task.enqueued` / `task.claimed`），不新增命令、不新增相位。**不新增 `HudCommand`** —— 入队复用既有命令链路（§5.3「加参数优于改语义」：缺省行为逐字不变，`source` 缺省 = 派单式）。

**落库**：`character_tasks` 增 `source` / `priority` / `task_meta` 三列（schema v18 → v19；纯加列，可空无 DEFAULT，存量行不迁）。旧库 / 旧快照里的任务读出来一律按派单式归一（`source` 缺省即 `push`）。

**鉴权与容量**：与 `stratix_task_assign` 同一把尺 —— 发命令前先做零副作用的先拒（`driver_not_active` / `task_capacity_exceeded`，上限 `MAX_TASKS=100`，**每副本**口径），core 入队分支会再守一次；命令通道是 fire-and-forget，工具靠**状态差分**确认落地（回读新出现的拉取式任务），没落地时按 core 的拒收 Notice 分辨原因，不谎报成成功。

**跨实例的池错峰先拒**（@since task_1797322410195_8 · mission_1797235013353_49）：池 = 一组共用上游配额的模型通道，它的并发额度是**整个部署共用**的；而 core 的调度泵算「这个池此刻在办几个」时数的是**当前副本**的活（`src/core/dispatch/pump.ts`）⇒ 副本一多，同一个池的额度被按副本各算一份（超发共享配额）。本工具在**受理前**按跨实例口径先拒：**点名了池**（`poolHint` 非空）且这个池的**跨实例在办合计 ≥ 它在策略里的并发上限**，且此刻**还有别的副本**占着这个池 ⇒ 本条不入队（`task_capacity_exceeded`，`details.reason=pool_staggered`，带 `pool` / `in_flight` / `other_in_flight` / `capacity`，**可重试**）。判据只有一份（`src/app/services/dispatch-instance-stagger.ts`）；没点名池就不猜、不拦（fail-open）；**只有本副本占着这个池时照旧放行**（那是既有单副本语义 —— core 的 `pool_full` 在派活时判、任务照排队，本闸不碰它）。

**副驾白名单**：本工具在 Atlas 副驾专用端点（`/mcp/copilot`，`src/stratix-gateway/mcp/copilot.ts`）的白名单里 —— **副驾只入队**；`stratix_task_claim` / `stratix_task_heartbeat` 不在（认领与续租是 worker 的事，§2.32 / §2.33）。公共端点 `/mcp` 三件都有。v1.31 起副驾端点另加了调度配置五件（§2.26–§2.30：`stratix_dispatch_policy_get` / `_set` / `stratix_label_define` / `stratix_capability_get` / `stratix_worker_profile_set`；评测 `stratix_capability_eval` 仍只在公共端点），词表校验与引用计数两个端口在两个端点上是同一份实现。

**幂等**：本工具**不带幂等键**，也没有 `origin` / `character` 参数（未知字段一律拒收）—— 重复调用产生重复任务，遵守 §3.4 的通则。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `title` 空白 / 含换行 / 超过 80 码点；`prompt` 缺失或拼接标题后超过 20000 码点；`kind` 不是裸名字（含空白或冒号）；`requires` / `excludes` 不是 `<命名空间>:<名字>` 形状或每类超过 32 项；`needs` / `poolHint` 的项不是单个名字；`delivery` 缺失，或 `allowedPaths` / `verificationCommands` 为空、路径不合规（绝对路径 / `..` / 反斜杠 / `.git` / 条目含空白，含空白时点名字段与数组下标且不猜测拆分）；`baseRef` 不是合法 ref（`-` 开头 / 含空白或控制字符 / 超过 255 码点）；`timeoutMs` / `idleTimeoutMs` 越界；枚举字段取值非法；顶层或 `delivery` 内的未知字段（运行期 schema 门） |
| `unknown_label` | `kind`（按 `kind:<名字>`）/ `requires` / `excludes` 里有不在受控词表里的标签（v1.31 起组合根挂了词表校验口；service 进程的 HTTP 端点一定查）。失败信封带 `details.unknown`（不在词表里的完整标签）；零副作用：不建单。不可重试 —— 先 `stratix_label_define`（action=list 看词表 / action=add 加标签）或改成已有的标签（§2.28） |
| `driver_not_active` | 入队方的 `driver` 不是项目活跃驱动者 —— 发命令前的零副作用先拒；命令发出后没落地且复查发现 driver 在这一拍被换掉，也回它（不可重试） |
| `mission_not_found` | `missionId` 在编组任务名册里不存在（零副作用：不建单；不可重试） |
| `task_capacity_exceeded` | 当前副本的在办任务到了上限 100（每副本口径；可重试：等在办任务收尾后重试）；或**跨实例的池错峰先拒**（`details.reason=pool_staggered`：这个池的跨实例在办已达并发上限、且还有别的副本占着它 —— 可重试：等这一波收尾，或换一个池 `poolHint`） |
| `internal_error` | 命令发出后回读不到新任务、也没有 core 的拒收 Notice（本进程没有 core 运行时接管这条命令）；或回读到一条工具层没预期的 core 拒收 Notice（入队口与 core 的驱动者口径对不上）—— 按原话带回，不改参数重试 |

---

### 2.32 `stratix_task_claim`（v1.29 新增）

> **排序位**：第 38 位（排序位 29.7）。
> **v1.29 新增**：**拉取式任务的认领面** —— worker 一步到位拿到 SPEC 全文、交付合同与隔离工作区；认领是**原子**的。

**description**

> 从待领池认领一件拉取式任务：一步到位拿到 SPEC 全文、交付合同与隔离工作区（worktree 路径 / 分支 / 基点提交）；认领是原子的。
> 何时用：worker（池里的执行者）有空位、要领活干。带泵签发的唤醒票（wakeTicket）；没有票时自报 workerId，
> 鉴权退回 driver 授权（与 stratix_task_assign 同一把尺），回执 identity = driver-fallback。
> 何时不用：只看池里有什么、先不领 —— 传 claim:false（仍要带 wakeTicket 或 workerId：候选对每名 worker 不一样）。
> 把活放进池里用 stratix_task_enqueue。
> 边界：幂等 —— 同一张票重复认领、或同一 worker 已有在办任务时，回的是同一份回执（identity 标的是那条认领当时凭的凭据，不随这次调用改写），拿到的都能直接开工。
> scopeToken：作用域令牌（st_…，明文只随这份回执给一次；同一张票重放回的是同一枚），与这份租约同寿。
> 后续调用把它放进 Authorization: Bearer，或以 scopeToken 入参随每次调用携带（v1.33 起；两种载体同一校验，头优先）—— 带它的调用只能动这一条任务、只能调作用域白名单里的工具（查状态 / 结果、续租、交付 / 失败 / 提问）；过期或已吊销后带它的调用一律被拒。
> 本进程没接凭据口时 scopeToken 为 null。
> 认领成功后任务相位 running、pipeline.stage = implementing；租约缺省 15 分钟，到期前用 stratix_task_heartbeat 续租，
> 否则被标过期并递增 claimEpoch（旧 epoch 的后续调用一律作废）。
> limit（1–3，缺省 1）只在 claim:false 时生效：最多回几条候选；返回带 returned / total / truncated。
> 错误：wake_ticket_invalid（票未知 / 过期 / 已回收，或与 workerId 不是同一个 worker；不可重试）/
> claim_conflict（可重试：票面的任务已被别人领走或占住；details.next_candidate 是此刻最合适的下一条，带 workerId 或新票重新认领）/
> task_not_claimable（不可重试：票面的任务都领不了 —— 依赖未满足 / 写范围互斥 / 已不在排队，见 details.tasks）/
> no_claimable_task（可重试：没有可领的 —— 无候选或全被排除，details.reason 说明是哪种）/
> driver_not_active（没有票、driver 不是活跃驱动者）/ invalid_arguments / internal_error（工作区托管器缺失或同步落库失败：任务原样留在池里）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "wakeTicket": { "type": "string", "minLength": 1, "maxLength": 512, "description": "泵签发的唤醒票（签发时只回给 worker 的那一份）。带了票 ⇒ worker 身份来自票。" },
    "workerId": { "type": "string", "minLength": 1, "maxLength": 100, "description": "没有票时的身份（自报）：鉴权退回 driver 授权，回执 identity = driver-fallback。带了票时必须与票是同一个 worker。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识（只在没有票时用于鉴权）；缺省使用当前 MCP 端点身份。" },
    "claim": { "type": "boolean", "default": true, "description": "false = 只看候选，不认领。" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 3, "default": 1, "description": "claim:false 时最多回几条候选（1–3）；认领时不起作用。" },
    "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…，认领回执里的 scopeToken）的第二种载体：没有 Authorization 头载体能力的调用方随每次调用携带。与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）；带了它 ⇒ 只能调作用域白名单里的工具、taskId 必须是令牌绑定的那一个，校验不过一律被拒（不退回无令牌路径）。" }
  },
  "additionalProperties": false
}
```

（没有 `required`：`wakeTicket` 与 `workerId` 二选一由 handler 裁决，都没给回 `invalid_arguments`。）

**返回（成功 —— 认领到）**

{ "ok": true, "data": {
  "task_id": "task_1765..._12",
  "identity": "wake_ticket",
  "worker_id": "worker-7",
  "workspace": { "path": "<worktree 绝对路径>", "branch": "stratix/task_1765..._12", "baseCommit": "3f2a91c..." },
  "spec": { "text": "# 给 MCP 网关补错误码文档\n\n...", "version": 1 },
  "delivery": { "allowedPaths": ["docs"], "forbiddenPaths": [], "verificationCommands": ["npm run typecheck"] },
  "verification_commands": ["npm run typecheck"],
  "scope_token": "st_<id>.<secret>",
  "claim_epoch": 1,
  "lease_until": 1765138620000,
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1765..._12" } },
  "heartbeat": { "tool": "stratix_task_heartbeat", "args": { "taskId": "task_1765..._12" } } } }
```

（`identity` = 这条认领当时凭的凭据：`wakeTicket`（票）或 `driver-fallback`（没有票、自报 `workerId`）。`delivery` 是任务上的交付合同对象原样透出 —— 键是任务字段的 camelCase；`verification_commands` 是它的 snake_case 副本，没声明交付合同时为 `[]`。任务没声明工作区合同时（不经 MCP 入队的待领任务）`workspace` / `delivery` 为 `null`、不备 worktree。）

**`scopeToken`（v1.31 起）**：认领成功处签发的作用域令牌（§4.5），明文只随这份回执给出一次、落盘只存哈希；绑定这条任务 / 这名 worker / 这个 `claimEpoch`，有效期 = 这次认领的租约时长 **+ 5 分钟余量**（v1.32 起；此前 = 租约时长）；`stratix_task_heartbeat` 续租成功时**同步续这枚令牌**（仍是同一枚，不重签），令牌始终比当前租约多活 5 分钟。同一张票重放、同一 worker 已有在办任务时回的是同一份回执（同一枚令牌）。为 `null` 的两种情形：本进程没接凭据口；这条在办任务不是本进程认领的（明文不在本进程，不另签一枚）。签不出来（凭据登记表写失败 / 在期凭据满）时认领按失败收尾（任务 `failed`，回 `internal_error` 并说明任务去向）—— 没有令牌的认领不开工。

**令牌的两种载体（v1.33 起，SAC B05b；v1.40 起补齐只读侧）**：后续调用把令牌放 `Authorization: Bearer` 头（§4.5），**或**放进白名单里已实现工具的入参 `scopeToken` —— worker 协议五件（`stratix_task_claim`（仅 `claim:false`）/ `_heartbeat` / `_complete` / `_fail` / `_question`）+ `stratix_review_submit`（v1.36 起）+ 四件只读（`stratix_task_status` / `stratix_task_result` / `stratix_registry` / `stratix_capability_get`，v1.40 起）—— 给没有头载体能力的 worker（如泵经嵌入式 exec 起的无头进程）。两种载体**同一校验、同一口径**（哈希 / 有效期 / 任务绑定 / 白名单全一样，`scope-guard.ts` 的一处判定），头优先于入参；键不存在时行为与 v1.32 之前逐字一致（legacy 判定不变）。白名单外的工具不声明这个入参键（运行期 schema 门会拒）—— 它们仍可用头载体；stdio 没有 `Authorization` 头，所以 stdio 宿主上入参载体是唯一能让带票 worker 落进作用域约束的路。修前（v1.33–v1.39）只读四件没声明这个键，带令牌查状态会被 schema 门拒成 `invalid_arguments`（「参数 scopeToken 不是已知字段」）—— worker 认领后第一步查状态就被逼着把令牌摘掉，退回 legacy 全权（R3 的 E4-C 实测），R3-03 的安全面原地归零。

**返回（成功 —— `claim:false` 只看候选）**

{ "ok": true, "data": {
  "claim": false,
  "candidates": [
    { "task_id": "task_1765..._12", "title": "给 MCP 网关补错误码文档", "kind": "docs", "priority": "P2", "waitingMs": 900000 } ],
  "excluded": [ { "task_id": "task_1765..._13", "reason": "scope_conflict" } ],
  "returned": 1, "total": 1, "truncated": false } }
```

**映射与落点**：**不经 core 命令总线** —— 经宿主端口 `McpHost.claimPullTask` 直达 app 层 `task-service` 的 `claimPullTask`（`src/app/services/task-service.ts`），由它调 core 的 `TaskManager.claimTask`。读-判-写在**一个同步段**里完成，次序是：

1. **校验票** —— 带了票，worker 身份来自票；同时自报的 `workerId` 与票不是同一个 worker ⇒ 当票无效（不泄露票的归属）。没有票 ⇒ 身份自报，鉴权退回 driver 授权（与 `stratix_task_assign` 同一把尺）。
2. **重读任务 + 重算候选与互斥**（纯函数，`src/core/task/claim.ts`）—— 候选 = 当前副本里 `queued` 的拉取式任务；排除原因三种：`dependency_unmet`（挂的编组任务依赖未满足）/ `scope_conflict`（`allowedPaths` 与任何**在办**任务前缀重叠）/ `held_for_other`（别的 worker 的票把这条任务点作首选、90 秒软预留还没过）。排序：`priority`（P0 → P3，缺省 P2）→ 入队时间 → id。
3. **定目标** —— 票面有任务提示 ⇒ 只领票面上的（首选 → 备选）；没有提示 ⇒ 按排名领第一条。
4. **工作区前提**（提交之前）—— 任务声明了交付合同就要有项目根与 worktree 托管器才领；缺件**不认领**（任务原样留在池里，不因环境缺件被判失败）。
5. **原子提交**（`claimTask`，一次 `setState`）—— 重读 → 状态机裁相位（只认拉取式的 `queued`）→ 提交前复核互斥 / 软预留 / 依赖 → **同步落库**（抛错 = 没落上，整次认领作废：状态原引用返回，任务仍是 `queued`，票不消费）→ 写入认领记录 `claim { workerId, epoch, leaseUntil, wakeTicketId? }`、相位 `queued → running`；事件 `task.claimed` 在**落库与写入之后**才发。
6. **提交之后**（只有赢家走到这里）—— 准备隔离工作区（worktree / 分支 / 基点提交），回执。

**原子性**：从进 `claimPullTask` 到 `claimTask` 返回**没有任何 `await`**（唯一的异步段在第 6 步、认领提交之后）—— 同一事件循环里并发认领同一件任务恰好一个成功，后来者重读到的相位已经不是 `queued`。同步落库失败时回执失败（`internal_error`），任务仍是 `queued`。

**提交后工作区备不出来**：认领此刻已经落地（内存 + 库都是 `running`，状态机没有「退认领」）—— 走派单式同一处置：任务如实 `failed`；回 `internal_error`，hint 写明「这次认领已提交、任务已按失败收尾」；票不退（一票至多一次认领）。

**唤醒票**：`issueWakeTicket({ workerId, taskHints, ttlMs, bindTaskId? })` → `{ id, secret, expiresAt }`（`src/core/task/wake-ticket.ts`）—— 票台缺省 10 分钟有效、**一次性**，幂等键是票 id；调度泵签票时显式给 `ttlMs` = 首个租约（15 分钟）+ 10 分钟 = 25 分钟（`PUMP_WAKE_TICKET_TTL_MS`，v1.32 起）。**回执唯一绑定（v1.37，SAC FIX5 · R4-01）**：泵签票时带 `bindTaskId` = 计划点名的那条首选任务，认领入口按它校验 —— 票面绑定了任务而这次认领要回的是另一条在办任务的回执 ⇒ `wake_receipt_mismatch`（认领没提交、票不消费、worker 不受罚）；等副驾（`needs_copilot`）的在办任务不再被绑定票的认领当作占位（否则泵叫醒的 worker 会被旧任务的回执顶掉，新任务永远领不到 —— 与调度泵的并发位口径同一句）。泵侧每拍按票据日志对账：票被换成了绑定之外的任务 ⇒ `task.wake_receipt_mismatch` 事件 + 撤票、绑定任务当拍重排。票是凭据：**只进不出**（secret 不进回执 / Notice）。票台在内存（每个服务实例一张，进程重启即清空）；本切片只提供签发函数与内存表，**泵在后续切片调用**。

**会话复用（SAC E14）**：泵给 worker 起会话的复用决策由开关 `STRATIX_SESSION_REUSE` 管（SAC E16 起**缺省 on**；显式 `=0` 时全链路冷启动、spawn 形态与旧版逐字节一致）。五槽缓存结构与决策器常数见 [SAC-SESSION-REUSE.md](SAC-SESSION-REUSE.md)—— 本开关不改任何 MCP 工具的入参语义。

**工作链会话衔接（SAC E16）**：派单前泵先做链判定（`resolveLink` 三分支 continue / reapproach / fresh；参数 `REWORK_KILL_ROUNDS` / `RETAIN_TTL_MS`）—— `continue` / `reapproach` 时本单的会话归属由链决定，`fresh` 才交给上一句的池级决策器。链模型、记账位点与 owner 例子对照见 [SAC-SESSION-LINKS.md](SAC-SESSION-LINKS.md)—— 本判定同样不改任何 MCP 工具的入参语义。

**幂等（§3.4 通则的例外）**：重复**认领**不产生第二个实体，回的是**同一份回执**而不是错误 —— ① 同一张票重复调用 ⇒ 回那一次的结果（票过期之后再重放 ⇒ `wake_ticket_invalid`）；② 同一 worker 已有在办的拉取式任务 ⇒ 直接回那条任务的回执（票不消费）。两种情况下 `identity` 标的都是**那条认领当时**凭的凭据，不随这次调用改写。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | 既没有 `wakeTicket` 也没有 `workerId`（只看候选也要身份：候选对每名 worker 不一样）；`workerId` / `driver` 含空白或控制字符、超过 100 码点；`limit` 不在 1–3；未知字段（运行期 schema 门） |
| `wake_ticket_invalid` | 票未知 / 已过期 / 已回收，或与同时给出的 `workerId` 不是同一个 worker（不可重试；不带 `details`） |
| `claim_conflict` | 票面的任务已被别的 worker 领走或占住（可重试）：`details.tasks` 逐条给票面任务的去向（`claimed_by_other` / `held_for_other` / `dependency_unmet` / `scope_conflict` / `unavailable`），`details.next_candidate` 是此刻对这名 worker 最合适的下一条（没有 = `null`） |
| `task_not_claimable` | 票面的任务都领不了、且不是被人拿走（依赖未满足 / 写范围互斥 / 已不在排队）—— 带 `details.tasks` 与 `details.next_candidate`；或提交前复核不通过（任务在提交前被领走 / 已不在排队）—— 这种不带 `details`（不可重试） |
| `no_claimable_task` | 没有票（或票面没有任务提示）时没有可领的（可重试）：`details.reason` = `no_candidates`（待领池里没有排队的拉取式任务）或 `all_excluded`（有但全被排除），`details.excluded` 逐条给排除原因，`details.next_candidate` = `null` |
| `wake_receipt_mismatch` | 票绑定的任务与这次认领要对上的任务不一致：回执作废、认领没提交、票不消费（不可重试；不带 `details`；v1.37）—— 向编排方报告换票，别拿同一张票反复重试，也别改干别的任务 |
| `driver_not_active` | 没有票、`driver` 不是项目活跃驱动者（不可重试） |
| `internal_error` | 本进程没接认领口（与 service 不同进程的宿主）；任务声明了交付合同但执行环没有项目根 / worktree 托管器 —— **认领没提交**，任务仍在队列里；同步落库失败 —— 认领没提交，任务仍是 `queued`；提交后隔离工作区备不出来 —— 认领已提交，任务已按失败收尾。后三种 hint 各自写明是哪一种 |

**「池空」与「被抢走」是两个码**：不带票的 worker 来晚了（任务已被别人领走、池里没有别的可领）回 `no_claimable_task`（`reason = no_candidates`）—— 这不是冲突，是「此刻没活」；带票的 worker 发现票面的任务被别人领走或占住才回 `claim_conflict`，并尽量给下一条候选（「输了不白跑」）。

---

### 2.33 `stratix_task_heartbeat`（v1.29 新增）

> **排序位**：第 39 位（排序位 29.8）。
> **v1.29 新增**：**拉取式任务的续租面** —— 给自己认领持有中的任务延长租约。

**description**

> 给一条自己认领中的拉取式任务续租（stratix_task_claim 拿到的 taskId）：把租约再延一个缺省周期（15 分钟）。
> 何时用：活还在干、离 lease_until 快到了 —— 在到期前调一次。
> 何时不用：还没认领（先用 stratix_task_claim）；任务不是拉取式、或不在认领持有中。
> 边界：续租不改变相位与 claimEpoch。租约到期后没续 ⇒ 任务被标过期并递增 claimEpoch，之后续租被拒（task_not_claimable）。
> 续租成功时同步续这条任务的作用域令牌（v1.32 起）：令牌有效期 ≥ 续租后的租约 + 5 分钟，仍是同一枚令牌。
> 本工具不校验调用方身份（没有 workerId / epoch 入参）—— 持有校验由后续能力接。
> 错误：task_not_found（任务不存在，不可重试）/ task_not_claimable（不是认领持有中的拉取式任务，或租约已过期；不可重试）/
> invalid_arguments / internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "minLength": 1, "description": "要续租的任务 id（stratix_task_claim 回执里的 taskId）。" },
    "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…，认领回执里的 scopeToken）的第二种载体：没有 Authorization 头载体能力的调用方随每次调用携带。与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）；带了它 ⇒ 只能调作用域白名单里的工具、taskId 必须是令牌绑定的那一个，校验不过一律被拒（不退回无令牌路径）。" }
  },
  "required": ["taskId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1765..._12", "status": "running", "claim_epoch": 1,
  "lease_until": 1765139520000, "lease_ms": 900000,
  "heartbeat": { "tool": "stratix_task_heartbeat", "args": { "taskId": "task_1765..._12" } } } }
```

**映射与落点**：经宿主端口 `McpHost.heartbeatPullTask` 直达 app 层 `task-service` 的 `heartbeatPullTask`（先顺带扫一遍到期的租约）→ core 的 `renewTaskLease`：任务在 `running`、持认领记录、租约未过期才续（`leaseUntil = now + leaseMs`，缺省 `DEFAULT_CLAIM_LEASE_MS = 900000`）；不改相位、不改 `claimEpoch`；续租后的认领记录落盘（尽力落一次）。

**租约**：认领后租约缺省 15 分钟，到期前续租。到期没续 ⇒ app 层的巡检（每 60 秒一趟；认领与心跳入口也顺带扫）把任务**标过期并递增 `claimEpoch`**（认领记录上落 `expiredAt`；相位不变、不重排、不收进程 —— 重排与收尾由后续切片接）；过期之后旧 worker 的 epoch 作废，续租被拒。**例外（v1.30）**：停在 `needs_copilot` 等回答的阻塞提问（§2.36）**不计租约** —— 这一轮已经结束、没人心跳，巡检也不把它标过期（标过期会把挂起的提问一并抹掉，任务就从「需要你」里消失）；认领与 `claimEpoch` 保持有效，阶段挪出 `needs_copilot` 后恢复计租约。

**边界**：本工具**不校验调用方身份**（没有 `workerId` / epoch 入参）—— 持有校验（作用域令牌）由后续能力接；不在副驾白名单里（副驾只入队，§2.31）。

| 错误码 | 触发 |
|--------|------|
| `task_not_found` | 任务 id 不在状态里（不可重试） |
| `task_not_claimable` | 不是认领持有中的拉取式任务（不是拉取式 / 不在 `running` / 没有认领记录），或租约已过期（不可重试；不带 `details`） |
| `invalid_arguments` | `taskId` 缺失 / 空白；未知字段（运行期 schema 门） |
| `internal_error` | 本进程没接续租口（与 service 不同进程的宿主） |

---

### 2.34 `stratix_task_complete`（v1.30 新增）

> **排序位**：第 40 位（排序位 29.9）。
> **v1.30 新增**：**worker 协议的交付面** —— 拉取式任务的结局只能由 worker **显式声明**；会话结束了却没有结果，不算交付（SAC B04）。

**三件结局工具共用的口径**（§2.34 / §2.35 / §2.36）：

- **只对调用方持有的在办 pull 任务生效**，与 `stratix_task_claim` 同一把尺判 worker 身份：带 `wakeTicket` ⇒ 身份来自票、不问 driver，且 `taskId` 必须**等于这张票换来的那条任务**（票已换成别的任务 ⇒ `wake_ticket_invalid`）；没有票 ⇒ 自报 `workerId`，鉴权退回 driver 授权（`driver_not_active`）。带 `st_…` 作用域令牌（§4.5）时，`taskId` 必须等于令牌绑定的任务，否则入口的中央 scope guard 直接回 `task_scope_violation`（此时身份仍要带 `wakeTicket` 或 `workerId`：守门不把令牌里的身份交给工具）。
- **持有校验**（`core/task/worker-result.ts` 的 `adjudicatePullTaskHolder`，读-判-写在 app 层 `task-service` 的一个同步段里）：任务不在 ⇒ `task_not_found`；不是 pull 任务 / 不在 `running` / 没有认领记录 / 在别的 worker 名下 ⇒ `task_not_held`（`details.reason` 说明是哪一种）；租约已过期（`claimEpoch` 已递增）或给出的 epoch 对不上 ⇒ `claim_epoch_mismatch`（DESIGN §9.6：旧 epoch 的结局一律作废）。「给出的 epoch」取自三处之一：入参 `claimEpoch`（`stratix_task_claim` 回执里的那个）、调用带的唤醒票（票换来的那次认领的 epoch）、调用带的作用域令牌（守门放行时已把它绑定的 epoch 补成入参的 `claimEpoch`，§4.5）。同一个 worker 租约过期后重新认领时，旧回合还活着、自报的还是同一个 `workerId` —— 只比 worker id 挡不住，靠它挡。**fencing 是必选项（v1.32 起，SAC FIX2 · F-04）**：任务的认领记录带 epoch 而三处一处都没给到 ⇒ 同样 `claim_epoch_mismatch`（此前不带只按 worker id 与租约状态判）；认领记录本身没有 epoch 的老任务不比对。
- **不在副驾白名单里**：这三件是 worker 用的（副驾只入队，§2.31）。
- **回合结束不算交付**：`source = pull` 的任务，transport 结束时若没收到显式的 complete / fail，收尾成 `failed`、原因 `worker_exited_without_result`、`pipeline.attempts + 1`、output 带输出尾部 —— 这条规则**不是 MCP 工具**，是 app 层 `task-service` 的服务入口 `endPullTaskRound`（纯函数裁决 `adjudicateWorkerRoundEnd`）；push 任务不受影响。阻塞提问挂起（`pipeline.stage = needs_copilot`）时回合结束**不判失败**（worker 在等回答）。调用方**必带**这一轮起跑时的认领 epoch（`claimEpoch`，v1.38 起 fencing 必选，SAC FIX5 · R4-03 收口 R3-02 的半边）：任务已被重新认领 ⇒ 这一轮是旧回合，不动它（`stale_round`，记一笔归档轨迹、不改任务状态）；租约到点了但还没人重新认领的，仍按失败收。**发起方（v1.32 起，SAC FIX2 · F-05）**：app 层 `task-service` 的 `runPullTaskRound({ taskId, claimEpoch?, agentKind? })` —— 给认领持有中的 pull 任务跑一轮 worker transport，transport 一结束（`done` / `error` / 流结束 / 抛错）就带上起跑时的 epoch 调 `endPullTaskRound`；同一条任务在一个进程里至多一轮在途。它不是 MCP 工具；谁去叫它开工（泵的唤醒适配器）是后续切片的事。

**description**

> 交付：显式声明「这条拉取式任务做完了」—— 任务收尾成 completed，output 是 summary，pipeline.stage = delivered，提交号记进任务现场。
> 何时用：worker（stratix_task_claim 认领到任务的那一方）做完了、验收也过了 —— 在回合结束前调一次。
> 何时不用：还没做完（继续干，到期前用 stratix_task_heartbeat 续租）；干不成 —— 用 stratix_task_fail；
> 有阻塞问题要问 —— 用 stratix_task_question。
> 边界：只对调用方持有的在办 pull 任务生效（与 claim 同一把尺：带票 ⇒ 身份来自票，且 taskId 必须是这张票换来的那条；
> 没有票 ⇒ 自报 workerId，鉴权退回 driver 授权；或只带作用域令牌（scopeToken 入参，v1.34 起：守门校验通过即身份，workerId / epoch 取自令牌））。本工具说交付就是交付 —— 这里不评审（评审不在本工具）。
> 回合结束不算交付：会话结束了却没调本工具或 stratix_task_fail ⇒ 任务按失败收（worker_exited_without_result）。
> 错误：task_not_held（不可重试：不是 pull 任务 / 不在办 / 在别的 worker 名下，见 details.reason）/
> claim_epoch_mismatch（不可重试：租约已过期、epoch 已递增，或入参 claimEpoch 与当前认领对不上，或入参 / 唤醒票 / 作用域令牌一处都没带 claimEpoch；重新认领后再报）/
> task_not_found（不可重试）/ wake_ticket_invalid（不可重试）/
> driver_not_active（没有票、driver 不是活跃驱动者）/ invalid_arguments / internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "minLength": 1, "description": "要交付的任务 id（stratix_task_claim 回执里的 taskId）。" },
    "summary": { "type": "string", "minLength": 1, "maxLength": 2000, "description": "交付摘要（成为任务的 output，最长 2000 字）：做了什么、怎么验证的。" },
    "commit": { "type": "string", "minLength": 1, "maxLength": 100, "description": "提交号（可选）：记进任务现场（pipeline.commit）。" },
    "wakeTicket": { "type": "string", "minLength": 1, "maxLength": 512, "description": "认领时用的唤醒票：带了 ⇒ worker 身份来自票，且只对这张票换来的那条任务生效。" },
    "workerId": { "type": "string", "minLength": 1, "maxLength": 100, "description": "没有票时的身份（自报）：鉴权退回 driver 授权。带了票时必须与票是同一个 worker。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识（只在没有票时用于鉴权）；缺省使用当前 MCP 端点身份。" },
    "claimEpoch": { "type": "integer", "minimum": 1, "description": "认领回执里的 claimEpoch。给了就必须等于任务当前的认领 epoch，对不上 ⇒ claim_epoch_mismatch —— 租约过期后任务被重新认领时，挡住旧回合晚到的结局。入参 / wakeTicket / 作用域令牌三处至少要给得到一处（带作用域令牌调用时入口自动补上）；一处都没有 ⇒ claim_epoch_mismatch。" },
    "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…，认领回执里的 scopeToken）的第二种载体：没有 Authorization 头载体能力的调用方随每次调用携带。与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）；带了它 ⇒ 只能调作用域白名单里的工具、taskId 必须是令牌绑定的那一个，校验不过一律被拒（不退回无令牌路径）。" }
  },
  "required": ["taskId", "summary"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1765..._12", "status": "completed", "stage": "delivered", "commit": "abc1234",
  "claim_epoch": 1, "identity": "driver-fallback",
  "result": { "tool": "stratix_task_result", "args": { "taskId": "task_1765..._12" } } } }
```

没给 `commit`（或只给了空白）⇒ 回执 `commit: null`，`pipeline` 里不落 `commit` 键。

**映射与落点**：经宿主端口 `McpHost.completePullTask` 直达 app 层 `task-service` 的 `completePullTask` → core 的 `completeTask`：相位 `running → completed`、output = `summary`；**不经 core 命令总线**。`pipeline` 先于相位落地（`stage = delivered`、带 `commit`、清掉上一次的 `lastError`），所以收尾事件（`task.completed`）带出去的就是最终那份现场；给了 `commit` 时往这条任务的会话流记一条 `task_complete` 步骤。终态收尾与既有路径同一份：工作区租约结清、回流 / 编组任务回报照常。

| 错误码 | 触发 |
|--------|------|
| `task_not_held` | 不是 pull 任务（`details.reason = not_pull`）/ 不在 `running`（`not_running`；终态不改写历史）/ 没有认领记录（`no_claim`）/ 在别的 worker 名下（`other_worker`，文案不泄露持有者是谁）；`details` 另带 `taskId` 与任务此刻的 `status`（不可重试） |
| `claim_epoch_mismatch` | 租约已过期（认领记录上落了 `expiredAt`、`claimEpoch` 已递增）：旧 epoch 的结局一律作废；或入参 `claimEpoch` 与任务当前的认领 epoch 对不上（同一个 worker 重新认领后，旧回合晚到的结局）；或任务的认领记录带 epoch、而入参 / 唤醒票 / 作用域令牌一处都没给到（v1.32 起：fencing 必选）；`details` 带 `taskId` 与 `status`（不可重试） |
| `task_not_found` | 任务 id 不在状态里（不可重试） |
| `wake_ticket_invalid` | 票未知 / 已回收，或这张票换来的是**别的**任务（`taskId` 与票绑定的任务不符）（不可重试；不带 `details`）。**票过期不算无效**（v1.32 起）：换过任务的票过期后仍可用来对它换来的那条任务报结局（有效期只管「能不能拿它认领」），没换过任务的票过期即无效 |
| `driver_not_active` | 没有票、`driver`（缺省 = 当前 MCP 端点身份）不是项目活跃驱动者 |
| `invalid_arguments` | `taskId` / `summary` 缺失或空白；`summary` 超过 2000 码点；`commit` 含空白或超过 100 码点；既没有票也没有 `workerId`；未知字段 |
| `internal_error` | 本进程没接结局口（与 service 不同进程的宿主） |

---

### 2.35 `stratix_task_fail`（v1.30 新增）

> **排序位**：第 41 位（排序位 29.91 —— 位次是数字，`29.10` 就是 `29.1`，会排到 `29.2` 之前，所以 `29.9` 之后用 `29.91` / `29.92`）。
> **v1.30 新增**：**worker 协议的失败面** —— 干不成要**显式**报，原因码才准；不报就结束回合同样按失败收（原因记成 `worker_exited_without_result`）。

**description**

> 干不成：显式声明「这条拉取式任务做不下去」—— 任务收尾成 failed，pipeline.lastError 同步成「原因码：说明」。
> 何时用：worker（stratix_task_claim 认领到任务的那一方）确认做不成 —— SPEC 说不清、复现不了、被写范围挡住、环境起不来……
> 何时不用：只是有个问题想确认、但还能往下做 —— 用 stratix_task_question（blocking:false）；
> 不做了想撒手 —— 同样本工具（原因码按实情选），别让回合空结束。
> 边界：只对调用方持有的在办 pull 任务生效（与 claim 同一把尺：带票 ⇒ 身份来自票，且 taskId 必须是这张票换来的那条；
> 没有票 ⇒ 自报 workerId，鉴权退回 driver 授权；或只带作用域令牌（scopeToken 入参，v1.34 起：守门校验通过即身份，workerId / epoch 取自令牌））。回合结束同样不算交付：没调本工具或 stratix_task_complete 就结束，
> 任务也按失败收（原因 worker_exited_without_result）—— 所以干不成要显式报，原因码才准。
> 错误：task_not_held（不可重试：不是 pull 任务 / 不在办 / 在别的 worker 名下，见 details.reason）/
> claim_epoch_mismatch（不可重试：租约已过期、epoch 已递增，或入参 claimEpoch 与当前认领对不上，或入参 / 唤醒票 / 作用域令牌一处都没带 claimEpoch；重新认领后再报）/
> task_not_found（不可重试）/ wake_ticket_invalid（不可重试）/
> driver_not_active（没有票、driver 不是活跃驱动者）/ invalid_arguments / internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "minLength": 1, "description": "要报失败的任务 id（stratix_task_claim 回执里的 taskId）。" },
    "reasonCode": { "type": "string", "enum": ["spec_unclear", "cannot_reproduce", "out_of_scope_blocked", "environment", "other"], "description": "原因码：spec_unclear（SPEC 说不清）/ cannot_reproduce（复现不了）/ out_of_scope_blocked（被写范围挡住）/ environment（环境问题）/ other（以上都不是）。" },
    "detail": { "type": "string", "minLength": 1, "maxLength": 2000, "description": "具体说明（卡在哪、试过什么；成为 output 的一部分，最长 2000 字）。" },
    "wakeTicket": { "type": "string", "minLength": 1, "maxLength": 512, "description": "认领时用的唤醒票：带了 ⇒ worker 身份来自票，且只对这张票换来的那条任务生效。" },
    "workerId": { "type": "string", "minLength": 1, "maxLength": 100, "description": "没有票时的身份（自报）：鉴权退回 driver 授权。带了票时必须与票是同一个 worker。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识（只在没有票时用于鉴权）；缺省使用当前 MCP 端点身份。" },
    "claimEpoch": { "type": "integer", "minimum": 1, "description": "认领回执里的 claimEpoch。给了就必须等于任务当前的认领 epoch，对不上 ⇒ claim_epoch_mismatch —— 租约过期后任务被重新认领时，挡住旧回合晚到的结局。入参 / wakeTicket / 作用域令牌三处至少要给得到一处（带作用域令牌调用时入口自动补上）；一处都没有 ⇒ claim_epoch_mismatch。" },
    "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…，认领回执里的 scopeToken）的第二种载体：没有 Authorization 头载体能力的调用方随每次调用携带。与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）；带了它 ⇒ 只能调作用域白名单里的工具、taskId 必须是令牌绑定的那一个，校验不过一律被拒（不退回无令牌路径）。" }
  },
  "required": ["taskId", "reasonCode", "detail"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1765..._12", "status": "failed", "reason_code": "environment",
  "claim_epoch": 1, "identity": "driver-fallback",
  "status_check": { "tool": "stratix_task_status", "args": { "taskId": "task_1765..._12" } } } }
```

**映射与落点**：经宿主端口 `McpHost.failPullTask` 直达 app 层 `task-service` 的 `failPullTask` → core 的 `failTask`：相位 `running → failed`、output = `<reasonCode>：<detail>`（没写说明 = 只有原因码）。`pipeline.lastError` 同步成同一份文本（阶段与 `attempts` 不动）；往这条任务的会话流记一条 `task_fail` 步骤。失败**不自动重试、不重排**（§3.2）；返修轮的重排由后续切片接。

| 错误码 | 触发 |
|--------|------|
| `task_not_held` / `claim_epoch_mismatch` / `task_not_found` / `wake_ticket_invalid` / `driver_not_active` | 与 §2.34 同一张表（持有校验是三件共用的同一份） |
| `invalid_arguments` | `taskId` / `detail` 缺失或空白；`reasonCode` 缺失或不在五个枚举值里；`detail` 超过 2000 码点；既没有票也没有 `workerId`；未知字段 |
| `internal_error` | 本进程没接结局口 |

---

### 2.36 `stratix_task_question`（v1.30 新增）

> **排序位**：第 42 位（排序位 29.92）。
> **v1.30 新增**：**worker 协议的提问面** —— 记一条 `task.question_asked` 事件；阻塞的进「需要你」（`needs_you` 新类别 `task_question`），非阻塞的只记事件、worker 继续干。

**description**

> 提问：记一条 task.question_asked 事件（任务 id / 问题原文 / 是否阻塞 / 假设）。任务相位不动。
> 何时用：worker（stratix_task_claim 认领到任务的那一方）干的过程中有问题。
> blocking:true（阻塞）—— 不问清楚没法往下做：pipeline.stage = needs_copilot，这条进「需要你」汇总（类别 task_question，
> stratix_copilot_status 的 needs_you 段），worker 这一轮可以结束（不会被当成「没结果就走了」）。
> blocking:false（非阻塞）—— 只记事件，worker 按自己的假设（assumption）继续干；不进「需要你」。
> 何时不用：做完了 —— 用 stratix_task_complete；做不成 —— 用 stratix_task_fail（都不是「问一句」）。
> 边界：只对调用方持有的在办 pull 任务生效（与 claim 同一把尺：带票 ⇒ 身份来自票，且 taskId 必须是这张票换来的那条；
> 没有票 ⇒ 自报 workerId，鉴权退回 driver 授权；或只带作用域令牌（scopeToken 入参，v1.34 起：守门校验通过即身份，workerId / epoch 取自令牌））。本工具只管问，不管答：回答（steer）不在本工具。
> 错误：task_not_held（不可重试：不是 pull 任务 / 不在办 / 在别的 worker 名下，见 details.reason）/
> claim_epoch_mismatch（不可重试：租约已过期、epoch 已递增，或入参 claimEpoch 与当前认领对不上，或入参 / 唤醒票 / 作用域令牌一处都没带 claimEpoch；重新认领后再报）/
> task_not_found（不可重试）/ wake_ticket_invalid（不可重试）/
> driver_not_active（没有票、driver 不是活跃驱动者）/ invalid_arguments / internal_error。

> **worker 侧落地（v1.84 注记 · mission_1797734977554_72）**：本工具是**网关 MCP 协议工具** ——
>   worker（CC / DSH / minimax 通道）的会话工具集里**没有**它（worker 侧没有 MCP 客户端接线）⇒
>   派单合同里那句「落点越出写域先 stratix_task_question 请父会话裁决」对 worker 是**死信**：
>   合同漏列落点时 worker 只能硬写 ⇒ 交付审计 `write_scope_violation` ⇒ 编组任务连坐 cancelled
>   （实证 task_1797732901932_65 / task_1797399499333_14 / task_1797645446676_17）。
>   worker 侧那条**能走通**的回路是**合同修订回路**（落盘提问）—— 见 §3.7：
>   worker 落盘提问 ⇒ 派单泵拾取 ⇒ **抬成一条真提问（本工具这条记账路径）** ⇒ 父会话在 needs_you
>   里看得见 ⇒ 父会话用 `stratix_task_steer` 的补授权模式裁决扩域 ⇒ 回执回传 ⇒ worker 按裁决继续干。
>   本工具的入参 / 返回 / 错误码**逐字未动**（回路走的是它那条记账路径，不是另一套语义）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "minLength": 1, "description": "要提问的任务 id（stratix_task_claim 回执里的 taskId）。" },
    "question": { "type": "string", "minLength": 1, "maxLength": 2000, "description": "问题原文（最长 2000 字）：要人回答的那一件事。" },
    "blocking": { "type": "boolean", "description": "true = 阻塞（不答没法往下做，进「需要你」）；false = 非阻塞（只记事件，worker 继续干）。必填。" },
    "assumption": { "type": "string", "minLength": 1, "maxLength": 2000, "description": "worker 打算按哪个假设继续（可选；阻塞时也可以写上「你不答我就按这个来」的打算）。" },
    "wakeTicket": { "type": "string", "minLength": 1, "maxLength": 512, "description": "认领时用的唤醒票：带了 ⇒ worker 身份来自票，且只对这张票换来的那条任务生效。" },
    "workerId": { "type": "string", "minLength": 1, "maxLength": 100, "description": "没有票时的身份（自报）：鉴权退回 driver 授权。带了票时必须与票是同一个 worker。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识（只在没有票时用于鉴权）；缺省使用当前 MCP 端点身份。" },
    "claimEpoch": { "type": "integer", "minimum": 1, "description": "认领回执里的 claimEpoch。给了就必须等于任务当前的认领 epoch，对不上 ⇒ claim_epoch_mismatch —— 租约过期后任务被重新认领时，挡住旧回合晚到的结局。入参 / wakeTicket / 作用域令牌三处至少要给得到一处（带作用域令牌调用时入口自动补上）；一处都没有 ⇒ claim_epoch_mismatch。" },
    "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…，认领回执里的 scopeToken）的第二种载体：没有 Authorization 头载体能力的调用方随每次调用携带。与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）；带了它 ⇒ 只能调作用域白名单里的工具、taskId 必须是令牌绑定的那一个，校验不过一律被拒（不退回无令牌路径）。" }
  },
  "required": ["taskId", "question", "blocking"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1765..._12", "status": "running", "stage": "needs_copilot", "blocking": true,
  "claim_epoch": 1, "identity": "driver-fallback", "event": "task.question_asked",
  "needs_you": "task_question",
  "next": "这一轮可以结束：任务停在 needs_copilot 等回答，不会被当成「没结果就走了」。拿到回答后继续，做完调 stratix_task_complete。" } }
```

`blocking:false` 时回执不带 `needs_you`，`stage` 保持原值，`next` 提醒回合结束前必须显式报结局。

**映射与落点**：经宿主端口 `McpHost.askPullTaskQuestion` 直达 app 层 `task-service` 的 `askPullTaskQuestion`：**不改相位**（仍是 `running`）。记事件 = 往这条任务的会话流记一条 `task.question_asked` 步骤（载荷 = 任务 id / 问题原文 / 是否阻塞 / 假设），并把结构化的提问落进 `pipeline.question`（`text` / `assumption?` / `askedAt`）；阻塞的另把 `pipeline.stage` 置为 `needs_copilot`。

**阻塞提问进「需要你」**：`stratix_copilot_status` 的 `needs_you` 段追加第六路 `task_question` —— 入列条件 = 在办（`running`）+ `pipeline.stage = needs_copilot` + 有挂起的 `pipeline.question`；`blockedKind = question`；`since` 取提问时刻 `askedAt`；`action` 指向 `stratix_task_status`（回答 steer 不在本版）；窗口保底表同步加键（上限 20，与待批准同）。非阻塞提问不入列。

挂起期间**不计租约**（§2.33 的例外）：回合结束、没有心跳也不会被标过期，回执 `next` 里「拿到回答后继续」才成立 —— 带着原来的 `claimEpoch` 接着做，做完调 `stratix_task_complete`。代价：这条认领一直在，同一个 worker 领不了别的拉取式任务（§2.32：已有在办的直接回那条）；不打算等了就用 `stratix_task_fail` 报失败放手（非阻塞提问照常计租约）。回答提问的切片把阶段挪出 `needs_copilot` 时要顺带续一次租（或让 worker 先心跳），否则下一次巡检会把早已到点的租约标过期。

**阻塞提问超时（v1.32 起，SAC FIX2 · F-03）**：等得太久要有个头 —— 自提问时刻（`pipeline.question.askedAt`）起超过 `questionTimeoutMs`
（缺省 **4 小时**，`DEFAULT_QUESTION_TIMEOUT_MS`；服务级可配：执行环选项 `taskExecution.questionTimeoutMs`，配成 0 / 负数 / 非数回落缺省）
还没回答 ⇒ app 层的租约巡检（每 60 秒一趟；认领与心跳入口也顺带扫）把任务**按失败收**：相位 `failed`、`pipeline.attempts + 1`、
`pipeline.lastError = question_timeout`、output 以 `question_timeout：` 开头；收尾走既有的那条路（落快照、关会话、清认领簿记、收工作区），
worker 位随之释放，`needs_you` 里的 `task_question` 一项消失（它只读在办任务）。差一毫秒不算、恰好到点算。这不是 MCP 工具，也不是 worker
自报的原因码（`stratix_task_fail` 的 `reasonCode` 枚举不变）；收尾之后旧 worker 的续租 / 结局一律不受理。

| 错误码 | 触发 |
|--------|------|
| `task_not_held` / `claim_epoch_mismatch` / `task_not_found` / `wake_ticket_invalid` / `driver_not_active` | 与 §2.34 同一张表（持有校验是三件共用的同一份） |
| `invalid_arguments` | `taskId` / `question` 缺失或空白；`blocking` 缺失或不是布尔（**不设缺省**：缺省会把阻塞问题悄悄变成非阻塞）；`question` / `assumption` 超过 2000 码点；既没有票也没有 `workerId`；未知字段 |
| `internal_error` | 本进程没接结局口 |

---

### 2.37 `stratix_review_submit`（v1.36 新增）

> **排序位**：第 43 位（排序位 29.93）。
> **v1.36 新增**：**worker 协议的评审裁决面（SAC C08）** —— 评审 worker 对自己在办的 `kind=review` 任务显式交一份结构化裁决；裁决暂存在评审服务里，评审任务**收尾交付**（`stratix_task_complete`）时生效，驱动被评审任务的下一程（approve → `review_passed`；request_changes → 返修）。

**description**

> 评审裁决提交：worker（stratix_task_claim 认领到 kind=review 评审任务的那一方）对自己在办的评审任务
> 显式交一份结构化裁决 —— decision（approve / request_changes）+ 逐条 findings（severity + note，file / line 可选）+ 总体 note。
> 裁决在评审任务收尾（stratix_task_complete 交付）时生效：approve ⇒ 被评审任务 pipeline.stage = review_passed；
> request_changes ⇒ 被评审任务返修（findings 并进它的 SPEC 附注；上一轮工作区按 C07 同一份实现归档、workspace 合同改写为新分支 + 上一轮 HEAD —— v1.39 起，下一轮认领在同一工作区路径从上一轮落点接着干、不再撞旧分支名；两轮返修用完进「需要你」）。
> 何时用：评审做完了、结论想结构化地交（评审指令默认要求的方式）。
> 何时不用：评审还没做完（继续读代码与 diff）；结构性意见之外还想留正文 —— 正文写进交付摘要（结尾可再放一份等价的 JSON）。
> 边界：只对调用方持有的在办 kind=review 任务生效（与结局三件同一把持有校验）。身份两种：自报 workerId（鉴权退回 driver 授权）
> 或作用域令牌（scopeToken 入参：守门校验通过即身份，workerId / epoch 取自令牌）。唤醒票不支持 —— 票绑定在实现者任务的认领上，评审提交不走票。
> 没调本工具也可以交裁决：交付摘要结尾放一份 {"decision":...,"findings":[...]} 的 JSON，服务读回时解析（结构化字段不猜文本）。
> 错误：task_not_held（不可重试：不在办 / 在别的 worker 名下，见 details.reason）/ claim_epoch_mismatch（不可重试：租约已过期、
> epoch 已递增，或入参 / 作用域令牌一处都没带 claimEpoch；重新认领后再报）/ task_not_found（不可重试）/
> driver_not_active（自报 workerId 且 driver 不是活跃驱动者）/ invalid_arguments（裁决结构不合法：decision 词表外、findings 条目缺 severity / note、
> 超长，或 taskId 不是评审任务）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "minLength": 1, "description": "评审任务的 id（stratix_task_claim 认领 kind=review 任务回执里的 taskId）。" },
    "decision": { "type": "string", "enum": ["approve", "request_changes"], "description": "approve = 交付过评审（被评审任务 review_passed）；request_changes = 要改（被评审任务按 findings 返修）。必填。" },
    "findings": { "type": "array", "maxItems": 32, "items": { "type": "object", "properties": { "file": { "type": "string", "maxLength": 200, "description": "相关文件（相对被评审任务工作区根的路径，可选）。" }, "line": { "type": "integer", "minimum": 1, "description": "相关行号（可选）。" }, "severity": { "type": "string", "enum": ["blocker", "major", "minor"], "description": "blocker = 不改不能过；major = 应当改；minor = 可改可不改。" }, "note": { "type": "string", "minLength": 1, "maxLength": 600, "description": "这条发现的一句话说明（最长 600 字）：写清在哪、什么问题、为什么。" } }, "required": ["severity", "note"], "additionalProperties": false }, "description": "逐条发现（必填；approve 时给空数组）。request_changes 时每条并进被评审任务的 SPEC 附注。" },
    "note": { "type": "string", "maxLength": 2000, "description": "总体意见（可选，最长 2000 字）：给被评审任务 worker 看的返修说明（request_changes 时排在 findings 前）。" },
    "workerId": { "type": "string", "minLength": 1, "maxLength": 100, "description": "身份（自报）：鉴权退回 driver 授权。带了作用域令牌时必须与令牌是同一个 worker。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识（只在自报 workerId 时用于鉴权）；缺省使用当前 MCP 端点身份。" },
    "claimEpoch": { "type": "integer", "minimum": 1, "description": "认领回执里的 claimEpoch。给了就必须等于评审任务当前的认领 epoch，对不上 ⇒ claim_epoch_mismatch —— 租约过期后任务被重新认领时，挡住旧回合晚到的裁决。自报 workerId 时必给（入参 / 作用域令牌至少一处带得到）；令牌身份时缺省取令牌绑定的 epoch。" },
    "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…，认领回执里的 scopeToken）的第二种载体：没有 Authorization 头载体能力的调用方随调用携带。与 Authorization: Bearer 头同一校验（有效期、任务绑定），头里有令牌时这份被忽略（头优先）；校验不过一律被拒（不退回无令牌路径）。**不声明 wakeTicket** —— 唤醒票绑定在实现者任务的认领上，评审提交不走票。" }
  },
  "required": ["taskId", "decision", "findings"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_review_1", "decision": "request_changes", "findings_count": 1,
  "note": "总体要改", "reviewer": "openclaw+pro-a3b#0", "reviewed_at": 1796883676305,
  "next": "裁决已收下：评审任务收尾（回合结束前调 stratix_task_complete 交付）时按它驱动被评审任务 —— approve ⇒ review_passed，request_changes ⇒ 返修。" } }
```

**裁决的生效时机（本工具不驱动）**：`submitVerdict` 只做**持有校验 + 结构归一 + 暂存**（裁决挂在评审任务的认领上，有界 64 条、满了丢最旧）；真正驱动被评审任务发生在评审任务经总线收尾时（`task.completed` / `task.failed`）：交付 ⇒ 读暂存（没有暂存就从交付摘要尾部的 JSON 解析，读不出 ⇒ 被评审任务 `needs_copilot`）→ `approve` ⇒ `pipeline.stage = review_passed`；`request_changes` ⇒ 被评审任务返修（`note` + findings 并进 SPEC 附注、回收保留的工作区、spec version +1、`status = queued`、认领 epoch +1、`pipeline.stage = queued`、`attempts + 1` 为下一轮）；评审任务失败（没交付就收场）⇒ 被评审任务 `needs_copilot`（评审没做成，不是被评审任务的问题）。

**映射与落点**：经宿主端口 `McpHost.reviewService` 直达 app 层 `createReviewService`（`src/app/services/review-service.ts`，组合根 `src/stratix-gateway/index.ts` 装配）；持有校验复用 `core/task/worker-result.ts` 的 `adjudicatePullTaskHolder`（与结局三件同一把尺，kind 检查在持有校验之后 —— 不向非持有者泄露任务形状）；`not_review_task` 归 `invalid_arguments`（持有都过了、只是任务形状不对）。评审任务的入队在交付门禁：`gates_passed` 时追加一次 `enqueueReviewTask`（`requires: ['skill:review']`，实现者线索 `reviewOf` = 实现者的池与模型族，跨模型排除语义 = FIX3 族排除：同族 worker 被调度拒、判不出实现者族就不排除）。**副驾白名单不含本工具**（裁决是 worker 的出口）；副驾 host 不挂评审口。

| 错误码 | 触发 |
|--------|------|
| `task_not_held` | 与 §2.34 同一把持有校验：不在办 / 在别的 worker 名下（details 带 `reason`） |
| `claim_epoch_mismatch` | 入参 / 作用域令牌一处都没带 claimEpoch，或与当前认领对不上 |
| `task_not_found` | 任务 id 不存在 |
| `invalid_arguments` | `taskId` / `decision` / `findings` 缺失；`decision` 词表外；`findings` 不是数组 / 条目缺 `severity` / `note` / 超过 32 条 / `severity` 词表外 / 超长；`note` 超 2000 码点；既没有 `workerId` 也没有 `scopeToken`；任务不是 `kind=review`（details 带 `taskId` / `status`）；未知字段 |
| `driver_not_active` | 自报 workerId 且 driver 不是活跃驱动者 |
| `internal_error` | 本进程没接评审口 |

---

### 2.38 `stratix_goal_get`（v1.41 新增）

> **排序位**：第 44 位（排序位 29.94）。
> **v1.41 新增**：**goal 爬山循环的读面（SAC E15）** —— 读一条任务的 goal（爬山循环状态）：goal 文本与版本、goal 自己的相位（`climbing` / `converged` / `stalled` / `aborted`，**不是任务相位**）、轮次与触顶上限、历史最优分，外加轨迹文件最近几行。主要供给**副驾**：接手带 goal 的任务前先看爬到哪了。

**description**

> goal 只读快照：查一条任务的爬山循环状态 —— goal 文本与版本、相位（climbing / converged / stalled / aborted）、
> 轮次与触顶上限、历史最优分，外加轨迹文件最近几行（每轮一条：round / goalVersion / score / verdict / accepted / at）。
> 何时用：接手带 goal 的任务前先看爬到哪了；一轮推进后核对状态机把它带到了哪。
> 何时不用：要改 goal —— propose 只管提案、advance 才推进；goal 还没挂的任务（先确认 taskId）。
> 边界：纯只读，不改任何状态；任务不存在或没挂 goal 报 goal_not_found；轨迹文件还没落（挂载后没跑过轮）时 trail_tail 为空。
> 错误：goal_not_found（不可重试）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "minLength": 1, "description": "任务 id（带 goal 字段的那一条）。" }
  },
  "required": ["taskId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_g",
  "goal": { "text": "让所有测试变绿", "version": 2, "phase": "climbing", "max_rounds": 5, "round": 1, "best_score": 60 },
  "trail_tail": [ { "round": 1, "goal_version": 1, "score": 0, "verdict": null, "accepted": false, "at": 1797000000000 } ],
  "pending_proposals": 1,
  "trail_file": "<dataDir>/task-artifacts/task_g/goal-trail.jsonl" } }
```

**映射与落点**：经宿主端口 `McpHost.goalService` 直达 app 层 `createGoalService` 的 `describeGoal`（`src/app/services/goal-service.ts`，组合根 `src/stratix-gateway/index.ts` 装配）；只读 `WorldState` 投影里的 `task.goal` 与轨迹文件（读不了 = `trail_tail` 空，不报错 —— 挂载后没跑过轮是常态）。本进程没接 goal 口（stdio 等宿主）⇒ `internal_error`（三件 goal 工具同此守门）。

| 错误码 | 触发 |
|--------|------|
| `goal_not_found` | 任务 id 不存在，或任务没挂 goal（details 无；goal 是可选字段，没有 = 没挂） |
| `internal_error` | 本进程没接 goal 口 |

---

### 2.39 `stratix_goal_propose`（v1.41 新增）

> **排序位**：第 45 位（排序位 29.95）。
> **v1.41 新增**：**goal 爬山循环的提案面（SAC E15）** —— 副驾跟进任务时提议下一版 goal 文本。**只提案，不采纳**：提案进服务端暂存（同一条任务只留最新一份，latest-wins），下一轮 `stratix_goal_advance` 或泵的自动推进时，状态机按那轮的分数裁决 —— 严格更优才采纳（`version + 1`）。**采纳权在泵的状态机手里，agent 不能既爬山又改山。**

**description**

> goal 改写提案：认为这条任务的 goal 文本应当改成什么样，就随提案交上来 —— 只提案，**不采纳**。
> 提案进服务端暂存（同一条任务只留最新一份），下一轮 goal_advance（或泵的自动推进）时状态机会看到它：
> 只有当那轮严格更优（score > 0 且 > 历史最优）才会被采纳并 version + 1；平分、更差、门禁红一律保留原文。
> 何时用：干完一轮发现 goal 文本本身该改（方向要收窄 / 验收要改写）。
> 何时不用：goal 文本没问题、只是这轮没干好（不用提案，下一轮照原文爬）；goal 已终态（提案也没轮次可消费）。
> 边界：采纳与否不由提案者决定 —— 状态机按打分裁决（agent 不能既爬山又改山）；rationale 只是给人看的附注，
> 不进轨迹行也不进分数。任务不存在 / 没挂 goal 报 goal_not_found；goal 不在 climbing 报 goal_not_climbing。
> 错误：goal_not_found（不可重试）/ goal_not_climbing（不可重试）/ invalid_arguments（proposedText 空白或超长）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "minLength": 1, "description": "任务 id（goal 相位为 climbing 的那一条）。" },
    "proposedText": { "type": "string", "minLength": 1, "maxLength": 20000, "description": "提议的下一版 goal 文本（最长 20000 字）；空白视同没有提议（采纳不了）。" },
    "rationale": { "type": "string", "maxLength": 2000, "description": "提案附注（可选，最长 2000 字）：为什么该这么改 —— 给人与评审看，不进分数。" }
  },
  "required": ["taskId", "proposedText"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_g", "against_version": 2, "rationale": "方向收窄，先过门禁",
  "next": "提案已暂存（只提案，未采纳）：下一轮 goal_advance 或泵的自动推进时，状态机按那轮的分数裁决 —— 严格更优才采纳（version + 1）。" } }
```

**映射与落点**：经宿主端口 `McpHost.goalService` 直达 app 层 `createGoalService` 的 `proposeGoal`；提案暂存在**进程内存**（`Map<taskId, 提案>`，有界 64 条、latest-wins、advance 即消费 —— 与 C08 裁决暂存同一款有界纪律），**不进 `WorldState`、不落库**：提案不是状态，采纳后的 goal 才是（由状态机写）。rationale 只进回执与日志（轨迹行的字段面是冻结的），超预算按码点截尾。goal 不在 `climbing`（终态）⇒ `goal_not_climbing`（`details.phase` 带具体相位）。

| 错误码 | 触发 |
|--------|------|
| `goal_not_found` | 任务 id 不存在，或任务没挂 goal |
| `goal_not_climbing` | goal.phase 已是 `converged` / `stalled` / `aborted` 之一（`details.phase`） |
| `invalid_arguments` | `proposedText` 缺失 / 空白 / 超 20000 码点；`rationale` 超 2000 码点；未知字段 |
| `internal_error` | 本进程没接 goal 口 |

---

### 2.40 `stratix_goal_advance`（v1.41 新增）

> **排序位**：第 46 位（排序位 29.96）。
> **v1.41 新增**：**goal 爬山循环的推进面（SAC E15）** —— 交证据、打分、让状态机裁决一轮：门禁证据（gates.json，顶层布尔 `passed`）必给，评审裁决（C08 verdict JSON）可选。打分口径：门禁全绿 = 60 基座（红 / 缺证据 = 0，fail-closed）+ approve 40 / request_changes 按 blocker −25 / major −12 / minor −3 计负。泵在门禁 / 评审出口会**自动**推进 —— 本工具是副驾手动推进与补记的口，别与泵抢跑双记账。

**description**

> goal 推进一轮：交证据、打分、让状态机裁决 —— 门禁证据（gates.json，带布尔 passed）必给，
> 评审裁决（C08 verdict JSON）可选。打分口径：门禁全绿 = 60 基座（红 / 缺证据 = 0）+ approve 40 /
> request_changes 按 blocker -25 / major -12 / minor -3 计负。裁决：满分收敛（converged）；触顶如实上报（stalled）；
> 有提案且严格更优才采纳改写（version + 1）；其余保留原文只记轮次与最优分。
> 何时用：这轮的证据文件在手（gates.json 由交付门禁落盘在 <dataDir>/task-artifacts/<taskId>/gates/），
> 想立即推进一轮；或复现 / 补记泵漏掉的推进。
> 何时不用：任务在泵的常规流水里（泵会在门禁 / 评审出口自动推进，别抢跑双记账）；证据还没落盘；goal 已终态。
> 边界：只应传**这条任务自己的**证据文件路径；ref 读不了或形状不对报 goal_evidence_unreadable（details.ref）。
> 错误：goal_not_found（不可重试）/ goal_not_climbing（不可重试）/ goal_evidence_unreadable（换有效证据重试）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "minLength": 1, "description": "任务 id（goal 相位为 climbing 的那一条）。" },
    "gateResultRef": { "type": "string", "minLength": 1, "description": "门禁证据文件路径（这条任务的 gates.json —— 交付门禁落盘的那份，顶层要有布尔 passed 字段）。" },
    "reviewVerdictRef": { "type": "string", "minLength": 1, "description": "评审裁决文件路径（可选：C08 verdict JSON，{ decision, findings, note? }）；缺省 = 本轮没有评审结论（只算门禁基座）。" }
  },
  "required": ["taskId", "gateResultRef"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_g", "action": "accept", "score": 57,
  "goal": { "text": "收窄范围", "version": 3, "phase": "climbing", "max_rounds": 5, "round": 2, "best_score": 57 } } }
```

**打分与裁决（唯一实现，两处调用）**：分数 = `computeGoalScore(gateResult, reviewVerdict)`（`src/core/goal/score.ts` 纯函数 —— 门禁红或没证据恒 0；绿基座 60；approve +40；request_changes 逐条计负，下限 0）。裁决 = `advanceGoalRound`（`src/core/goal/hill-climb.ts` 纯状态机 —— 满分收敛 `converged`、轮次触顶 `stalled`、有提案且严格更优 `accept`（version + 1）、其余 `reject-keep`）。**泵的自动推进走同一个函数**：task-service 在门禁管线出结果处回调 `onGateOutcome`（绿等评审 / 红按 0 推进），review-service 在裁决应用处回调 `onVerdictApplied`、无裁决收场回调 `onRoundWithoutVerdict`，总线 `task.failed` 由 goal-service 自订阅按 0 推进 —— 一轮只在**一个**出口记账（门禁绿的轮只在「裁决应用」或「无裁决收场」之一推进），MCP 手动口是补记 / 复现用，别与泵抢跑。推进副作用：store 的 `task.goal` 更新 + 同步落库（`character_tasks.goal` 列）+ 轨迹 jsonl 追加一行（`<dataDir>/task-artifacts/<taskId>/goal-trail.jsonl`，字段面冻结：round / goalVersion / score / verdict / accepted / at）+ 状态变化发副驾事件包（`goal_accepted` / `goal_converged` / `goal_stalled` / `goal_aborted` 四 kind —— reject-keep 不是状态变化，不发）。**本工具不改任务相位**：goal.phase 是 goal 自己的字段（GOAL_PHASES 四值），任务 `status` 词表与状态机一字不动。

| 错误码 | 触发 |
|--------|------|
| `goal_not_found` | 任务 id 不存在，或任务没挂 goal |
| `goal_not_climbing` | goal.phase 已是终态（`details.phase`） |
| `goal_evidence_unreadable` | `gateResultRef` / `reviewVerdictRef` 读不了、不是 JSON、形状不对（门禁证据要顶层布尔 `passed`；评审证据要过 C08 verdict 校验）（`details.ref` 带回读不了的路径；可重试 —— 换有效证据） |
| `invalid_arguments` | `gateResultRef` 缺失；未知字段 |
| `internal_error` | 本进程没接 goal 口 |

---

### 2.41 `stratix_program_create`（v1.44 新增）

> **排序位**：第 47 位（排序位 29.97）。
> **v1.44 新增**：**program 级 goal 编组的建档面（SAC W4）** —— goal 挂在 program 层（爬山单位 = 目标版本），task 只挂 SPEC 合同：一个 program 下挂多个叶子任务（`character_tasks.programId`，schema v22 新列），program 的收敛 = **全部叶子收敛 + 人审节点通过**。建档即 `climbing`（round 0、goalVersion 1、人审未过）；叶子经服务面 `attachTask` 挂入（不占工具位），叶子结局上报（终态事件）驱动聚合推进。与 E15 task 级 goal 的分界：单条任务的爬山用 `stratix_goal_*`（§2.38–§2.40），一族任务朝同一目标收敛才用 program。

**description**

> 建 a program（program 级 goal 编组，SAC W4）：goal 挂在 program 层，task 只挂 SPEC 合同 ——
> 一个 program 下挂多个叶子任务，program 的收敛 = 全部叶子收敛 + 人审节点通过。
> 建档即 climbing（round 0、人审未过）；叶子经服务面 attachTask 挂入，叶子结局上报时自动聚合推进。
> 何时用：一族相关任务要朝同一个目标收敛（wave / 里程碑），想在目标层看进度与收敛，而不是逐条任务看。
> 何时不用：单条任务的爬山 —— 用 stratix_goal_*（task 级 goal，E15）；只是派一批不相干的活 —— 直接入队，不用编组。
> 边界：goalText 非空白、最长 20000 码点；maxRounds 正整数（缺省 5，上限 50）—— 聚合轮数触顶如实 stalled；
> 建档不改任何任务（叶子后挂），也不跑任何一轮聚合。
> 错误：invalid_arguments（goalText 空白或超长）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "goalText": { "type": "string", "minLength": 1, "maxLength": 20000, "description": "program 级目标文本（最长 20000 字）：这族任务共同朝它收敛的一句话目标。" },
    "maxRounds": { "type": "integer", "minimum": 1, "maximum": 50, "description": "聚合轮数上限（可选，缺省 5，上限 50）：触顶仍未收敛如实 stalled。" }
  },
  "required": ["goalText"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "program": { "id": "program_1", "goal_text": "把 W4 的目标治理 v2 落地", "goal_version": 1, "goal_phase": "climbing",
               "max_rounds": 5, "round": 0, "score_history": [], "human_review": { "passed": false },
               "created_at": 1000, "updated_at": 1000 },
  "next": "program 已建档（climbing，round 0，人审未过）：把叶子任务挂进来（服务面 attachTask），叶子结局上报时自动聚合推进。" } }
```

**落点**：经宿主端口 `McpHost.programService` 直达 app 层 `createProgramService` 的 `createProgram`；programs 表落一行（schema v22 新实体，DDL 同构两处：`StratixDatabase.migratePrograms` + DAO `ensureProgramsTable`）。**建档不改任何任务**：program 是新实体，叶子后挂 —— 编组入口（`attachTask`）是服务面 / 后续 CLI 的缝，不在 MCP 工具面（合同工具面就三件）；program 的 `goalPhase` 复用 E15 的 `GoalPhase` 四值词表（climbing / converged / stalled / aborted），是 program 自己的字段，**任务相位词表零改动**（§3.2 口径同样适用）。

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `goalText` 空白或超 20000 码点；`maxRounds` 非 1–50 正整数；未知字段 |
| `internal_error` | 本进程没接 program 口 |

---

### 2.42 `stratix_program_get`（v1.44 新增）

> **排序位**：第 48 位（排序位 29.98）。
> **v1.44 新增**：**program 只读快照** —— goal 文本与相位、轮次与触顶上限、每轮聚合分（score_history）、人审节点状态，外加叶子列表（id / 任务相位 / 最新分数信号）与聚合轨迹最近 10 行（每轮一条：round / goalVersion / score / action / leaves / converged / at）。

**description**

> program 只读快照：查一个 program 的编组状态 —— goal 文本与相位（climbing / converged / stalled / aborted）、
> 轮次与触顶上限、每轮聚合分（score_history）、人审节点状态，外加叶子列表（id / 任务相位 / 最新分数信号）
> 与聚合轨迹最近几行（每轮一条：round / goalVersion / score / action / leaves / converged / at）。
> 何时用：接手一个 program 前先看编到哪了；一轮聚合后核对状态机把它带到了哪；人审前看叶子是否全收敛。
> 何时不用：要推进 —— advance 才聚合推进；要看单条任务的爬山细节 —— 用 stratix_goal_get（task 级）。
> 边界：纯只读，不改任何状态；program 不存在报 program_not_found；建档后没聚合过时 trail_tail 为空。
> 错误：program_not_found（不可重试）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "programId": { "type": "string", "minLength": 1, "description": "program id（stratix_program_create 建档回执里的那一个）。" }
  },
  "required": ["programId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "program_id": "program_1",
  "program": { "id": "program_1", "goal_text": "把 W4 的目标治理 v2 落地", "goal_version": 1, "goal_phase": "climbing",
               "max_rounds": 5, "round": 1, "score_history": [70], "human_review": { "passed": false },
               "created_at": 1000, "updated_at": 2000 },
  "leaves": [ { "id": "task_a", "state": "completed", "score": 70 }, { "id": "task_b", "state": "running" } ],
  "trail_tail": [ { "round": 1, "goal_version": 1, "score": 70, "action": "advance", "leaves": 2, "converged": 1, "at": 2000 } ],
  "trail_file": "<dataDir>/program-artifacts/program_1/program-trail.jsonl" } }
```

**读口**：经宿主端口直达 `describeProgram` —— programs 表一行 + 任务面按 `programId` 捞叶子（store 过滤）+ 叶子分数**只读**各叶子的 goal 轨迹最新一行（E15 的 `readLatestGoalTrailLine`，不推进叶子）+ 轨迹文件尾部解码（坏行跳过）。终态 program 照常可读（get 是只读面）。**叶子无 goal ⇒ 不带 `score` 键**（没有分数信号 ≠ 0 分——0 分只在聚合行里出现）。

| 错误码 | 触发 |
|--------|------|
| `program_not_found` | program id 不存在（details 无） |
| `invalid_arguments` | `programId` 缺失；未知字段 |
| `internal_error` | 本进程没接 program 口 |

---

### 2.43 `stratix_program_advance`（v1.44 新增）

> **排序位**：第 49 位（排序位 29.99）。
> **v1.44 新增**：**program 聚合推进一轮** —— 捞叶子 → 聚合裁决（core 纯状态机，泵同款）→ 落库 + 轨迹。人审证据（可选）传顶层布尔 `passed` 的 JSON：`passed=true` 翻人审节点（`at` 取证据值，缺省取时钟），下一轮聚合即可收敛；不给 = 不动人审字段，只聚合叶子事实。**泵在叶子结局上报时会自动聚合 —— 本工具是人审后立即收敛 / 补记用的口，别与泵抢跑双记账。**

**description**

> program 聚合推进一轮：捞叶子 → 聚合裁决 → 落库 + 轨迹。裁决词表（core 纯状态机，泵同款）：
> advance（有叶子在爬）/ converged（全叶子 completed 且人审已过）/ blocked-human-review
> （全叶子已收敛但人审未过 —— 只差人点头，phase 保持 climbing）/ stalled（轮次触顶或无叶可爬且未收敛）。
> humanReviewRef 给人审证据文件（顶层布尔 passed 的 JSON）：passed=true 翻人审节点，
> 下一轮聚合即可收敛；不给 = 不动人审字段，只聚合叶子事实。
> 何时用：人审完成想立即看 program 收敛；或复现 / 补记泵漏掉的聚合（叶子结局上报时泵会自动聚合，别抢跑双记账）。
> 何时不用：program 在泵的常规流水里（叶子终态事件自动触发聚合）；program 已终态（不再聚合）。
> 边界：只应传这份人审自己的证据文件路径；ref 读不了或形状不对报 program_evidence_unreadable（details.ref）；
> 聚合分 = 有分数信号的叶子取平均（没有 = 0），分数不参与收敛判据（收敛只看叶子相位 + 人审事实）。
> 错误：program_not_found（不可重试）/ program_not_climbing（不可重试，details.phase）/
> program_evidence_unreadable（换有效证据重试）/ internal_error。

**inputSchema**

{
  "type": "object",
  "properties": {
    "programId": { "type": "string", "minLength": 1, "description": "program id（goal_phase 为 climbing 的那一个；终态 program 不再聚合）。" },
    "humanReviewRef": { "type": "string", "minLength": 1, "description": "人审证据文件路径（可选：一份顶层带布尔 passed 的 JSON，可选 at 毫秒时间戳）；passed=true 翻人审节点（converged 的必要条件之一）。" }
  },
  "required": ["programId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "program_id": "program_1", "action": "advance", "score": 70,
  "program": { "id": "program_1", "goal_text": "把 W4 的目标治理 v2 落地", "goal_version": 1, "goal_phase": "climbing",
               "max_rounds": 5, "round": 1, "score_history": [70], "human_review": { "passed": false },
               "created_at": 1000, "updated_at": 2000 },
  "leaf_summary": { "total": 2, "converged": 1, "climbing": 1 } } }
```

**裁决（唯一实现，两处调用）**：裁决 = `advanceProgramRound`（`src/core/goal/program-climb.ts` 纯状态机 —— 优先序：全叶子 completed + 人审已过 `converged` → 全叶子 completed + 人审未过 `blocked-human-review`（phase 保持 climbing，等人审）→ 轮次触顶 / 无叶可爬且未收敛 `stalled` → 其余 `advance`）。聚合分 = `aggregateProgramScore`（同文件纯函数 —— 有分数信号的叶子取平均、四舍五入、夹 0–100，没有信号 = 0 fail-closed；**分数不参与收敛判据**，收敛只看叶子相位 + 人审事实）。**泵的自动聚合走同一个函数**：program-service 自订阅总线 `task.completed` / `task.failed` / `task.cancelled`（带 `programId` 且 program 在 climbing 时聚合推进），MCP 手动口是人审后立即收敛 / 补记用 —— 一轮只在一处记账。推进副作用：programs 表 upsert（同 id 全字段覆盖）+ 轨迹 jsonl 追加一行（`<dataDir>/program-artifacts/<programId>/program-trail.jsonl`，字段面冻结）。**本工具不改任务相位**：叶子任务的 `status` / goal 一字不动（E15 task 级 goal 零改动），program 的 `goalPhase` 是 program 自己的字段。终态 program（converged / stalled / aborted）拒绝推进（`program_not_climbing`，details.phase）。

| 错误码 | 触发 |
|--------|------|
| `program_not_found` | program id 不存在 |
| `program_not_climbing` | program.goalPhase 已是终态（`details.phase`） |
| `program_evidence_unreadable` | `humanReviewRef` 读不了、不是 JSON、形状不对（要顶层布尔 `passed`，可选数 `at`）（`details.ref` 带回读不了的路径；可重试 —— 换有效证据） |
| `invalid_arguments` | `programId` 缺失；未知字段 |
| `internal_error` | 本进程没接 program 口 |

### 2.44 `stratix_task_steer`（v1.46 新增；v1.50 增补 G2 补授权复验；v1.118 增补跨副本 instanceId）

> **排序位**：第 50 位（排序位 4.1，紧跟 `stratix_task_cancel`）。
> **v1.46 新增**：**运行中追加指令**（steer）—— 给一条**正在跑**的任务追加一条新指令：中止当前那一轮，按新指令再跑一轮；任务全程仍是 `running`（**不新增状态词**）。落点 = app 层 `TaskService.steerTask`（经宿主端口 `McpHost.steerTask`）—— 与 `stratix_task_cancel` 的受控停止同一纪律：中止当前轮 + 接一轮要真的**杀进程 / 换会话**，那是 app 层执行环的事（core 零 IO，碰不到进程）。
> **v1.50 增补**：同一工具新增 **G2 补授权复验**分路（`allowedPaths + reason`，与 `instruction` 互斥）：父会话可对 `running`、所属编组 `awaiting_review`，或因 `write_scope_violation` 失败的任务增量增补 `allowedPaths`；不删既有条目、不改 `forbiddenPaths`。已有交付审计时，在原登记工作区复跑同一套 G2，不重派任务、不新建 worktree、不改任务相位或原失败历史。落点 = `TaskPathAuthorizationService`（经宿主端口 `McpHost.authorizeTaskPaths`）。
> **v1.97 增补（行为变更 · 工具面不变）**：补授权受理成功后，**`running` 任务的墙钟按剩余工作量续期**（下限 = 该任务既有 timeout-ms ⇒ 受理那一刻起至少还有一个完整合同预算）。why：扩域只改合同、不刷新墙钟 ⇒ worker「批了也做不完」（实证 `task_1798078110915_12`：11:05:15 扩域受理、11:08:31 墙钟到点杀进程，扩域后只剩 3.5 分钟）。续期走既有 `extendTaskTimeout`（与兜底巡检共用同一拍绝对到期时刻，在飞轮次同一时刻重排 —— 不另起计时器）；续期失败（任务不在 `running` / 本进程没有执行环）**不阻断受理**，只在授权审计行留痕（`timeoutRenewal` 栏）。**工具回执形状不变**（不新增键）：续期事实看 `<dataDir>/task-artifacts/<taskId>/path-authorizations.jsonl`（补授权行带 `timeoutRenewal` 栏，墙钟延长另起一行 `kind: 'timeout_extension'`）。**无补授权时墙钟行为逐字不变**。
> **v1.118 增补（行为变更 · 工具面不变）**：新增**跨副本**分路 —— 入参多一个选填的 `instanceId`（任务归属的那本副本）。
> **why 需要它（事故）**：`wsp_world` 工作区里的任务在 sandbox 侧补授权报 `task_not_found` —— 旧 steer 只认「界面当前站的那本副本」，跨副本那条任务它**根本看不见**；而绕过去的旧路子（切副本 `project.enter`）**曾诱发 P0**（PR#241 / #242 已修快照、活任务与大厅读面）⇒ **禁止再切 UI 副本绕过**，只能让工具按副本取数。
> **语义（逐条）**：① 缺省（不传 `instanceId`）⇒ **旧口径逐字不变**（当前活跃副本；零参数老调用零变化）；② 传了 ⇒ 对**那一本副本**里的那条任务动手，**三条分路**（`instruction` / `allowedPaths` / `timeoutMs`）都按那一本副本来；③ **不切界面**、**不改当前活跃副本**、**不把别的副本的任务插进当前 live store**（写回只写它所属副本的镜像桶）；④ **driver 按任务归属副本鉴权**（sandbox 的 driver 不能操作 world 的任务 —— driver 不是全局通行证）；⑤ 显式副本里查不到那条任务 ⇒ `task_not_found`（不能借显式副本越权查别本副本的任务）；⑥ 本进程没接跨副本执行环 ⇒ `internal_error`（**结构化拒收**，不「先受理再 not-found」）。
> **入参面**：只多一个选填的 `instanceId`（广播面 camelCase；下划线拼写 `instance_id` 由 §2.0.1 的拼写归一层收下）—— 工具件数、注册顺序、错误码总表**均未动**。

**description**

> 给任务追加一条指令、为 G2 写范围合同增补 allowedPaths，或延长运行中任务的墙钟（timeoutMs）。
> 必填 taskId、by；instruction 与 allowedPaths+reason 二选一不可同给 —— 写错时 invalid_arguments 的 hint 会一次性带全参数契约，照它改一轮就能对，不用试错。
> 普通追加（instruction）：中止当前那一轮，按新指令再跑一轮（同会话续一轮 resume / 重发原合同 restart），任务全程仍是 running。
> 补授权（allowedPaths + reason）：只增量合并允许写入的 repo-relative 路径，不删除既有条目、不修改 forbiddenPaths；落授权审计。已有 G2 审计时，在同一 worktree 重跑全部 verificationCommands 与写范围门禁。
> 墙钟延长（timeoutMs + reason）：只延不缩 —— 收的是增量，合同期限只会更晚；延限 1..3600000ms，只认运行中且算得出绝对到期时刻的任务；受理即落授权审计（与补授权同一写口）。
> 何时用：运行中改口径用 instruction；SPEC 漏授权导致或可能导致 write_scope_violation 时用 allowedPaths；worker 快到墙钟还在干活时用 timeoutMs。
> 何时不用：三种字段不能同时给；任务还没开跑（queued）或已经收尾且不是 G2 写范围失败 —— 不接追加（task_not_steerable）；要停一条任务用 stratix_task_cancel；要新派一条用 stratix_task_assign。
> 边界：缺省只对当前副本生效（给了 instanceId 才按那一本副本动手 —— 见下面「跨副本」那条）；普通追加还要求本进程有执行现场。补授权接受 running、所属编组 awaiting_review，或已有 write_scope_violation 审计的 failed 交付；其它失败不能借补授权翻绿。
> 门禁不放宽：增补只覆盖列出的 allowedPaths；清单外路径、forbiddenPaths 命中、验证命令失败或证据不完整仍然 failed。复验不改写任务相位或原失败历史，只更新最新 G2 审计。
> 追加指令最长 8000 码点；补授权理由最长 2000 码点；同一时刻只受理一条普通追加指令。
> 自循环任务不接普通追加；任务已受理停止时也不接（task_not_steerable）。
> 归属：三种操作都需要**任务归属副本**的活跃 driver 身份（driver_not_active）与副本归属（缺省口径下不在当前副本按 task_not_found 拒）。
> 跨副本（@since task_1798725039410_7）：给 instanceId 就对**那一本副本**里的任务动手 —— 不切界面、不改当前活跃副本；driver 按**任务归属副本**鉴权（sandbox 的 driver 不能操作 world 的任务）；查不到那条任务按 task_not_found 拒。三条分路（instruction / allowedPaths / timeoutMs）都按那一本副本动手；底层取不到 ⇒ 结构化拒收，不先受理再 not_found。缺省不传 instanceId ⇒ 沿用旧口径（当前活跃副本），零参数老调用逐字不变。
> 错误：task_not_found / task_not_steerable / driver_not_active / invalid_arguments / internal_error（本进程没有对应执行环 / 没有按副本取数的读面）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "description": "任务 id（派单回执里给的那个）。" },
    "instruction": { "type": "string", "minLength": 1, "maxLength": 8000, "description": "普通追加指令；与 allowedPaths 二选一。trim 后 1..8000 码点。" },
    "allowedPaths": {
      "type": "array", "items": { "type": "string", "minLength": 1 },
      "description": "G2 补授权路径；与 instruction 二选一。只增量合并，禁止绝对路径、..、反斜杠和 .git。"
    },
    "reason": { "type": "string", "minLength": 1, "maxLength": 2000, "description": "补授权理由（allowedPaths 必填，会写进授权审计）；最长 2000 码点。" },
    "by": { "type": "string", "minLength": 1, "maxLength": 100, "description": "追加者标识（= 发起方 driver，会写进审计）；不含空白与控制字符，最长 100 字。" },
    "timeoutMs": { "type": "integer", "minimum": 1, "maximum": 3600000, "description": "墙钟延长毫秒数（增量，只延不缩）；与 instruction / allowedPaths 三选一，必带 reason。1..3600000。" },
    "instanceId": { "type": "string", "minLength": 1, "description": "任务归属的副本 id（@since task_1798725039410_7 · 跨副本 steer）：给了就对那一本副本里的任务动手（不切界面、不改当前活跃副本）；缺省沿用旧口径（当前活跃副本）。driver 按**任务归属副本**鉴权。" }
  },
  "required": ["taskId", "by"],
  "additionalProperties": false
}
```

**返回（成功 · 普通追加）**

{ "ok": true, "data": {
  "taskId": "task_1", "mode": "resume", "at": 1765000000000, "instructionChars": 12,
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1" } } } }
```

**返回（成功 · 补授权复验）**

{ "ok": true, "data": {
  "taskId": "task_1", "taskStatus": "failed",
  "addedPaths": ["src/app/__tests__/helpers"],
  "allowedPaths": ["src/app", "src/app/__tests__/helpers"],
  "forbiddenPaths": [], "at": 1765500000000,
  "auditPath": "<dataDir>/task-artifacts/task_1/path-authorizations.jsonl",
  "workspace": { "path": "<dataDir>/task-workspaces/task_1/worktree", "branch": "stratix/task_1", "baseCommit": "c263e54a" },
  "g2": {
    "status": "passed", "failureCode": null, "violations": [],
    "auditPath": "<dataDir>/task-artifacts/task_1/delivery-recheck.json"
  },
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1" } } } }
```

`running` 且尚无交付审计时 `g2 = null`：只增补合同，不伪造尚未发生的复验结果。已有交付审计时，`g2.status = failed` 仍是一次成功受理的补授权（工具回 `ok: true`），表示复验如实完成但门禁没有通过；`violations` 列出仍未授权或命中 `forbiddenPaths` 的路径。

**裁决（唯一实现）**：普通追加 = `TaskService.steerTask`（app 层 `src/app/services/task-service.ts`）；补授权 = `createTaskPathAuthorizationService`（`src/stratix-gateway/service/task-path-authorization.ts`）；墙钟延长 = `TaskService.extendTaskTimeout`。工具只做**归属闸**（副本 / driver）、几种入参互斥与结果映射，**不在工具侧另写一套相位或 G2 判定**。

- **跨副本的三个落点**（@since task_1798725039410_7）：live store 一次只装一本副本的实体 ⇒ 别的副本的任务**不在** live store 里（只在 app 层各副本镜像桶里）⇒ 跨副本要经三个按副本的口：**读**（`readWorldState(host, instance)` / app 层 `readTaskRowInInstance`）、**写**（app 层 `writeTaskRowInInstanceView` —— 活动副本写 live store，非活动副本写**该副本的镜像桶**，绝不把别的副本的任务插进当前 live store）、**执行环**（`McpHost.steerTaskInInstance` / `McpHost.extendTaskTimeoutInInstance`；组合根没接 ⇒ 工具结构化拒收 `internal_error`，**不先受理再 not-found**）。
- **driver 按任务归属副本鉴权**：`driver_not_active` 的判据是「发起方是不是**那条任务所属副本**的活跃 driver」—— driver 不是全局通行证（sandbox 的 driver 不能操作 world 的任务）。
- **补授权写回也按副本**：`TaskPathAuthorizationInput.instanceId` ⇒ 任务与编组相位都按**那一本副本**读（活动副本给 live store、其它副本给镜像桶），写回只写那一本；跨副本补授权的 G2 复验仍在**原 worktree** 复跑同一套 `verificationCommands`（不改判据、不改 forbiddenPaths）。

- **resume**（= 同会话短指令）：这条任务**有会话 id**（S1 落库）⇒ 续轮在同一会话上下文里只发追加指令（**不重发原合同** —— 同会话里已有原合同，重发会重复注入）；原合同仍是交付依据。
- **restart**（= 重发原合同 + 追加段 + 半成品尾部）：这条任务**没有会话 id** ⇒ 续轮重发原合同 + 「追加指令」段 + 【任务工作区】块；首轮被中止时已产出的文本**不丢**（带尾部，上限 2000 字）。
- **自循环任务拒收**：自循环（评估-优化循环）走既有 evaluation halt 那套状态机，普通追加**不冒名** —— 按 `task_not_steerable` 拒（fail-closed）。
- **全程 running**：普通追加受理 = 中止当前轮 + 接一轮，任务相位**不变**（不新增状态词）；审计落 `<dataDir>/task-artifacts/<taskId>/steer.jsonl`（`who` / `instruction` / `at` / `mode`）。
- **补授权只增不删**：`supplementTaskAllowedPaths` 归一、去重并追加路径；既有 `allowedPaths`、`forbiddenPaths`、`verificationCommands` 均保留，重复增补只记 `addedPaths: []`。`forbiddenPaths` 永远优先，不能用更宽的 allowed 前缀盖住禁写路径。
- **同一交付复验**：服务把新合同同步进任务快照 / SQLite 与 `<dataDir>/task-workspaces/registry.json`，随后在该条目原有的 `directory` 上以原 `baseCommit` 调同一个 `createNodeTaskDeliveryReviewer`；最新结果写 `<dataDir>/task-artifacts/<taskId>/delivery-recheck.json` 并回写登记处。不重派、不新建 worktree，任务 `status` 与原失败审计不改写。
- **补授权审计**：每次受理追加一行 `<dataDir>/task-artifacts/<taskId>/path-authorizations.jsonl`，字段含 `taskId` / `at` / `by` / `reason` / `addedPaths` / 完整新合同 / 原工作区坐标 / `previousG2` / `g2`。
- ⚠️ **通道实测边界**：`resume` 需要通道在运行中回报会话 id —— claude-code 通道流式回报（可 resume）；openclaw 通道的会话 id 在 CLI 返回时才回报 ⇒ **运行中只能走 restart**。codex / opencode 的续接**未实测**，本版不写「支持」。

| 错误码 | 触发 |
|--------|------|
| `task_not_found` | 任务不存在；或不在当前副本（`scopeOf` 归属闸，与 `stratix_task_cancel` 同一口径）；**跨副本口径**（给了 `instanceId`）：那条任务不在**那一本副本**里（借显式副本越权查别本副本的任务 ⇒ 同样 not-found） |
| `task_not_steerable` | 普通追加不接：`not-running` / `no-active-run` / `already-steering` / `stopping` / `evaluation-active`；补授权不接：`not-authorizable`（相位不符）/ `workspace-unavailable`（无托管工作区交付合同）/ `not-write-scope-violation`（failed 但不是 G2 写范围失败）—— 失败信封带 `details`（`code` = 拒因原文，`reason` = 服务给的原话） |
| `driver_not_active` | 追加方（`by`）不是该项目的活跃 driver（**跨副本口径**：不是**那条任务所属副本**的活跃 driver —— driver 不是全局通行证） |
| `invalid_arguments` | `taskId` / `by` 缺失或非法；普通追加的 `instruction` 缺失、空白或超 8000 码点；补授权的 `allowedPaths` 为空或路径非法、`reason` 缺失或超 2000 码点；三种操作混用；`by` 含空白或控制字符；`instanceId` 给了空串 |
| `internal_error` | 本进程没有对应执行环（普通追加没接 `steerTask`，或补授权没接 `authorizeTaskPaths` 端口；**跨副本口径**：没接 `steerTaskInInstance` / `extendTaskTimeoutInInstance` ⇒ 结构化拒收，不先受理再 not-found） |


### 2.45 `stratix_mission_halt`（v1.48 新增）

> **排序位**：第 20 位（排序位 9.2，紧跟 `stratix_mission_complete`）。
> **v1.48 新增**：**通用叫停** —— 任意**非终态**的编组任务 → `cancelled` 并留终态墓碑（core 既有 HudCommand `mission.cancel`），与界面顶栏「停止任务」同一个动作。此前 MCP 侧只有 `stratix_mission_cancel`（**撤掉**没开工的 + 两条窄口），通用的叫停只有界面能点 —— 对等账本 `mission_1796679285548_11` 的第一条 GAP。
> **与 `stratix_mission_cancel` 的分工**（两件工具，语义不重叠）：`_cancel` 撤的是**从未开工**的任务（`mission.remove`，从名册消失、不留墓碑）+ 两条窄口（需求门放弃出口 / 挂载结清释放口）；`_halt` 叫停的是**任意非终态**的任务（`mission.cancel`，留终态墓碑）。
> **与可逆挂起（suspend）的分工**（v1.108 · task_1798491435656_7）：**可逆挂起**（confirmed / running / awaiting_review → halted，带 haltedAt / haltedFrom / haltPolicy 账，配对 `resume` 回原相位）**不在本工具上** —— 它是 `stratix_mission` 域工具的独立 action `suspend`（写面 = missionLifecycle.suspendMission，见 §2.81 与 §5.5 v1.106 / v1.108）。本工具的语义是「cancelled 终态墓碑」（不可逆），与 suspend（可逆）不重叠：调用方要「暂停还能接着跑」走 `stratix_mission{action:"suspend"}`，要「终止留痕」才走本工具。

**description**

> 叫停一条编组任务（mission）：任何非终态相位（draft / pending / confirmed / running / awaiting_review）→ cancelled 并留终态墓碑 —— 与界面顶栏「停止任务」是同一个动作。
> **halt = 取消墓碑、不可恢复**：任务被打成终态 `cancelled`（回执的 `previous_phase` 只记被打成终态前的那一相位）；halt 没有配对的 resume —— 原相位不保留、任务不进 `halted` 挂起态、挂起账（`haltedAt` / `haltedFrom`）不写；要接着干是另一条独立动作（`stratix_mission_reopen` 的 cancelled → pending 受控复活，回 pending 后重新确认）。
> 何时用：这条编组任务不要了，但已经发生过什么、需要留痕（撤掉会让它从名册消失、不留墓碑）；任务卡在某个相位上、占着在制名额又没法收尾。
> 何时不用：**想暂停一条在办的编组任务、保留现场等下接着跑** —— 用 `stratix_mission { action: "suspend" }`（可逆挂起：confirmed / running / awaiting_review → halted，带 `haltedFrom` 恢复落点，配对 `resume` 回原相位）；任务还没开工、想让它从名册里消失（不留痕）—— 用 `stratix_mission_cancel`（撤掉）；任务已收尾（done / cancelled）—— 终态不改写历史（回 `mission_terminal`）；要放行一条待确认的任务 —— 用 `stratix_mission_confirm`；要人工关单收尾 —— 用 `stratix_mission_complete`。
> 边界：只认非终态（终态任务回 `mission_terminal`）；叫停 = 转 `cancelled` 留墓碑（在制名额随终态归还）；叫停**不停**挂载的角色任务 —— 名下还在跑 / 待批准的角色任务照跑（core 的 `mission.cancel` 只改编组任务相位）；回执里的 `mounted_tasks` 报出还没收尾的挂载任务（要停它们逐条用 `stratix_task_cancel`）；本工具只发 core 既有的 `mission.cancel` 命令，**不**另写一套相位规则。
> 错误：`mission_not_found`（任务不存在）/ `mission_terminal`（任务已收尾）/ `illegal_transition`（叫停没被 core 落地）/ `invalid_arguments`（`missionId` 为空）/ `internal_error`（叫停过程中任务从名册消失）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionId": { "type": "string", "minLength": 1, "description": "编组任务 id（见 stratix_mission_status）。" }
  },
  "required": ["missionId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "mission_id": "mission_1", "title": "摸清北门部署", "previous_phase": "running", "phase": "cancelled",
  "halted": true,
  "mounted_tasks": { "total": 1, "active": [{ "id": "task_1", "status": "running" }] },
  "note": "编组任务已叫停（running → cancelled，留终态墓碑）；名下还有 1 条挂载任务没收尾（在跑）—— 叫停不停挂载任务（撤任务不等于撤活儿），要停它们逐条用 stratix_task_cancel。",
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1" } } } }
```

| 错误码 | 触发 |
|--------|------|
| `mission_not_found` | 编组任务不存在 |
| `mission_terminal` | 编组任务已收尾（done / cancelled）—— 终态不改写历史 |
| `illegal_transition` | 叫停没被 core 落地（回读到的相位不是 `cancelled`） |
| `invalid_arguments` | `missionId` 缺失 / 为空 |
| `internal_error` | 叫停过程中编组任务从名册消失（不应发生；查 core 运行时） |

---

### 2.46 `stratix_task_approve`（v1.48 新增）

> **排序位**：第 11 位（排序位 4.2，紧跟 `stratix_task_steer`）。
> **v1.48 新增**：**批准**一条待批准（`awaiting_approval`）的角色任务的执行计划 —— core 既有 HudCommand `task.approve`（`awaiting_approval → running`，发 `task.approved` 事件，app 层 task-service 听见后续执行）。此前只有界面能点（HUD agent 面板的「批准」按钮）—— 对等账本 `mission_1796679285548_11` 的第二条 GAP。

**description**

> 批准一条**待批准**的角色任务的执行计划 —— 放行它继续执行（与界面 agent 面板的「批准」同一个动作）。
> 何时用：角色提交了执行计划（任务停在 `awaiting_approval`），计划看着没问题，放它开工；外部 agent 接手一条挂起等批准的任务（此前只有界面能点，agent 只能干等）。
> 何时不用：计划不对 —— 用 `stratix_task_reject`（保持 `awaiting_approval` 并写 `rejectedAt`，可修订后重提）；任务还没提交计划（queued / running）—— 没有可批的计划（回 `illegal_transition`）；要停一条在跑的任务 —— 用 `stratix_task_cancel`；要追加指令 —— 用 `stratix_task_steer`。
> 边界：只认 `awaiting_approval` 相位（core 的状态机裁决，工具不另写一套）；批准 = 任务回 `running` 续执行（app 层听 core 的 `task.approved` 事件接手续执行 —— 工具不自己起执行环）；批准需要当前副本的**活跃 driver 身份**（`driver_not_active`）与副本归属（不在当前副本的任务按 `task_not_found` 拒）；批准不改任务的目标 / 合同内容（那要用 `stratix_task_steer` 追加指令）。
> 错误：`task_not_found`（任务不存在 / 不在当前副本）/ `illegal_transition`（任务不在待批准相位）/ `driver_not_active` / `invalid_arguments` / `internal_error`（本进程没有 core 运行时接管这条命令）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "description": "任务 id（待批准的那条角色任务）。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份。" }
  },
  "required": ["taskId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1", "status": "running", "previous_status": "awaiting_approval", "approved": true,
  "note": "计划已批准：任务回到 running 续执行（core 状态机裁决，app 层听 task.approved 事件接手）。",
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1" } } } }
```

| 错误码 | 触发 |
|--------|------|
| `task_not_found` | 任务不存在；或不在当前副本（`scopeOf` 归属闸，与 `stratix_task_cancel` 同一口径） |
| `illegal_transition` | 任务不在待批准相位（queued / running / 终态都没有可批的计划）；重复批准同一条任务也走这一码 |
| `driver_not_active` | 发起方不是该项目的活跃 driver |
| `invalid_arguments` | `taskId` 缺失或为空 |
| `internal_error` | 派发前后任务都还在待批准相位 —— 本进程没有 core 运行时接管这条命令（不假装批准成功） |

---

### 2.47 `stratix_task_reject`（v1.48 新增）

> **排序位**：第 12 位（排序位 4.3，紧跟 `stratix_task_approve`）。
> **v1.48 新增**：**驳回**一条待批准（`awaiting_approval`）的角色任务的执行计划 —— core 既有 HudCommand `task.reject`，计划原文留在 `task.plan`。此前只有界面能点（HUD agent 面板的「驳回」按钮）—— 对等账本 `mission_1796679285548_11` 的第三条 GAP。**v1.61 起**：驳回保持 `awaiting_approval` 并写 `rejectedAt`，可修订后重提。
> **与 `stratix_task_cancel` 的分工**：驳回是「看过计划后说不行」的显式裁决；取消是「排错了队」的撤单 —— core 的两条命令，语义与可重提性都不同。

**description**

> 驳回一条**待批准**的角色任务的执行计划 —— 计划不对，说不行，任务保持 `awaiting_approval`（与界面 agent 面板的「驳回」同一个动作）。
> 何时用：角色提交了执行计划（任务停在 `awaiting_approval`），计划跑偏 / 不合要求，别让它开工；外部 agent 接手一条挂起等批准的计划（此前只有界面能点，agent 只能干等）。
> 何时不用：计划没问题 —— 用 `stratix_task_approve`；任务还没提交计划（queued / running）—— 没有可驳的计划（回 `illegal_transition`）；要撤掉一条排队的任务 —— 用 `stratix_task_cancel`（那是撤单，不是裁决计划）。
> 边界：只认 `awaiting_approval` 相位（core 的状态机裁决，工具不另写一套）；驳回 = 任务保持 `awaiting_approval` 并写 `rejectedAt`（计划原文留在 `task.plan`，可修订后重提）；驳回需要当前副本的**活跃 driver 身份**（`driver_not_active`）与副本归属（不在当前副本的任务按 `task_not_found` 拒）。
> 错误：`task_not_found`（任务不存在 / 不在当前副本）/ `illegal_transition`（任务不在待批准相位）/ `driver_not_active` / `invalid_arguments` / `internal_error`（本进程没有 core 运行时接管这条命令）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "description": "任务 id（待批准的那条角色任务）。" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份。" }
  },
  "required": ["taskId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1", "status": "awaiting_approval", "previous_status": "awaiting_approval", "rejected": true,
  "rejected_at": 1765737600000,
  "note": "计划已驳回：任务保持 awaiting_approval，可修订后重提；rejectedAt 与重提计数进入时间线。",
  "poll": { "tool": "stratix_task_status", "args": { "taskId": "task_1" } } } }
```

| 错误码 | 触发 |
|--------|------|
| `task_not_found` | 任务不存在；或不在当前副本（`scopeOf` 归属闸） |
| `illegal_transition` | 任务不在待批准相位 |
| `driver_not_active` | 发起方不是该项目的活跃 driver |
| `invalid_arguments` | `taskId` 缺失或为空 |
| `internal_error` | `rejectedAt` 未新增或未更新 —— 本进程没有 core 运行时接管这条命令 |

---

### 2.48 `stratix_camera_enter_overview`（v1.48 新增）

> **排序位**：第 54 位（排序位 30，相机域新开的第一件）。
> **v1.48 新增**：**相机域**（`camera`）新开 —— 四件工具把镜头对到要看的地方，截图型 agent 此前只能看着界面能点、自己做不了。对应 core 既有 HudCommand `camera.overview`（core 转发同名 WorldEvent，世界层落位）。
> **相机域的共同口径**（四件都一样）：core **不持有相机状态** —— `WorldState` 里没有相机字段，相机位姿的真相在世界层；因此这四件的回执只报「命令已投递」，**不报镜头位姿**（§3.1：投影而非新功能层）。

**description**

> 把战场镜头切到**总览**（俯瞰全局）—— 与界面顶栏的「总览」是同一个动作。
> 何时用：截图型 agent 要一眼看全局布阵；要看整片战场的态势，而不是某个单位的特写。
> 何时不用：要看清某一个单位 —— 用 `stratix_camera_focus_unit`；要把镜头对到某个坐标 —— 用 `stratix_camera_center`；已经进总览、要回到战场视角 —— 用 `stratix_camera_exit_overview`。
> 边界：只切镜头，不改任何任务 / 角色 / 单位的业务状态；命令走 core → world 通道（core 只转发同名事件，世界层执行落位）；本工具不报镜头位姿 —— 相机位姿的真相在世界层（`WorldState` 里没有相机字段），回执只说「命令已投递」。
> 错误：`invalid_arguments`（带了本工具不认的字段）。

**inputSchema**

{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "command": "camera.overview", "view": "overview", "dispatched": true,
  "note": "命令已投递到 core → world 通道：镜头落位由世界层执行（core 不持有相机状态，WorldState 里没有相机字段）—— 本回执只报「已投递」，不报镜头位姿。",
  "next": { "tool": "stratix_camera_exit_overview", "hint": "看完总览要回到战场视角时用它" } } }
```

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | 带了本工具不认的字段（schema 门） |

---

### 2.49 `stratix_camera_exit_overview`（v1.48 新增）

> **排序位**：第 55 位（排序位 30.1，紧跟 `stratix_camera_enter_overview`）。
> **v1.48 新增**：从总览态退回战场视角 —— core 既有 HudCommand `camera.exit-overview`。与进入总览分成两件工具（不是一个带 `mode` 参数的工具）—— §1.1「一个工具只做一个动作」。

**description**

> 从**总览**态退回战场视角 —— 与界面顶栏总览位上的「返回战场」是同一个动作。
> 何时用：在总览里看完了，要回到正常视角继续盯某处。
> 何时不用：还没进总览 —— 用 `stratix_camera_enter_overview`；要看某个单位 —— 用 `stratix_camera_focus_unit`；要把镜头对到某个坐标 —— 用 `stratix_camera_center`。
> 边界：只切镜头，不改任何任务 / 角色 / 单位的业务状态，也不改编组任务相位；落位由世界层执行（core 只转发同名事件），本工具不报镜头位姿。
> 错误：`invalid_arguments`（带了本工具不认的字段）。

**inputSchema**

{
  "type": "object",
  "properties": {},
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "command": "camera.exit-overview", "view": "battlefield", "dispatched": true,
  "note": "命令已投递到 core → world 通道：镜头落位由世界层执行（core 不持有相机状态，WorldState 里没有相机字段）—— 本回执只报「已投递」，不报镜头位姿。",
  "next": { "tool": "stratix_camera_enter_overview", "hint": "要再看一眼全局时用它" } } }
```

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | 带了本工具不认的字段（schema 门） |

---

### 2.50 `stratix_camera_center`（v1.48 新增）

> **排序位**：第 56 位（排序位 30.2，紧跟 `stratix_camera_exit_overview`）。
> **v1.48 新增**：把战场镜头对到**世界坐标** (x, y) —— core 既有 HudCommand `camera.center`（core 用 `core/camera.ts` 的 `clampWorldPoint` 钳进世界边界 `0..3200 × 0..2400` 后转发同名 WorldEvent）。

**description**

> 把战场镜头对到**世界坐标** (x, y) —— 与界面小地图上点一下跳转是同一个动作。
> 何时用：知道要看的位置的世界坐标（世界边界 0..3200 × 0..2400），要精确取景。
> 何时不用：只知道单位名 —— 用 `stratix_camera_focus_unit`；要全局俯瞰 —— 用 `stratix_camera_enter_overview`；要给单位描边 + 引导弧线 —— 那是界面内部的单位联动（`focus.unit`），不经 MCP 暴露。
> 边界：坐标超出世界边界时**不拒收**，由 core 钳回边界内（回执的 `center` 是钳制后的落点，`clamped` 标记是否真的钳过）；只动镜头，不改任何状态；世界层会按视口再钳一次（视口比世界边界小）。
> 错误：`invalid_arguments`（`x` / `y` 缺失，或不是有限数字）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "x": { "type": "number", "description": "世界坐标 x（世界边界 0..3200；超界由 core 钳回边界内）。" },
    "y": { "type": "number", "description": "世界坐标 y（世界边界 0..2400；超界由 core 钳回边界内）。" }
  },
  "required": ["x", "y"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "command": "camera.center", "requested": { "x": 1200, "y": 800 },
  "center": { "x": 1200, "y": 800 }, "clamped": false, "dispatched": true,
  "note": "命令已投递到 core → world 通道：镜头落位由世界层执行（core 不持有相机状态，WorldState 里没有相机字段）—— 本回执只报「已投递」，不报镜头位姿。" } }
```

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `x` / `y` 缺失，或不是有限数字（`NaN` / `Infinity` 不收） |

---

### 2.51 `stratix_camera_focus_unit`（v1.48 新增）

> **排序位**：第 57 位（排序位 30.3，相机域末件）。
> **v1.48 新增**：把战场镜头对到**某个单位** —— core 既有 HudCommand `unit.focus`（core 转发同名 WorldEvent，世界层按 `unitId` 查单位并把镜头对过去）。与界面 agent 卡片上的「聚焦」是同一个动作。

**description**

> 把战场镜头对到**某个单位** —— 与界面 agent 卡片上的「聚焦」是同一个动作（只动镜头）。
> 何时用：截图型 agent 要看某个单位的近景；要把镜头落在某个角色身上。
> 何时不用：只知道坐标 —— 用 `stratix_camera_center`；要全局俯瞰 —— 用 `stratix_camera_enter_overview`；要给单位描边 + 引导弧线 —— 那是界面内部的单位联动（`focus.unit`），不经 MCP 暴露。
> 边界：单位不在当前副本的名册里就拒收（`invalid_arguments`，不派一条注定不落位的命令）；单位在场但世界层没落位时，世界层不动镜头（不猜位置）—— 这一层的事实只有世界层有；只动镜头，不改任务 / 角色 / 单位的业务状态。
> 错误：`invalid_arguments`（`unitId` 缺失，或不是名册里的单位 id）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "unitId": { "type": "string", "minLength": 1, "description": "单位 id（stratix_world_snapshot 的 units 段里那个）。" }
  },
  "required": ["unitId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "command": "unit.focus", "unit_id": "unit_kimi",
  "unit": { "id": "unit_kimi", "name": "Kimi", "status": "idle" }, "dispatched": true,
  "note": "命令已投递到 core → world 通道：镜头落位由世界层执行（core 不持有相机状态，WorldState 里没有相机字段）—— 本回执只报「已投递」，不报镜头位姿。" } }
```

| 错误码 | 触发 |
|--------|------|
| `invalid_arguments` | `unitId` 缺失 / 为空，或不是当前副本名册里的单位 id（用 `stratix_world_snapshot` 的 units 段列真实 id） |

---

### 2.52 `stratix_task_result`（v1.49 补齐既有工具规范）

> **排序位**：第 6 位（排序位 3.1，紧跟 `stratix_task_status`）。
> **既有工具**：拉取一条角色任务的结构化结果信封；v1.49 只补齐规范条目，不新增工具、不改变入参或返回。

**description**

> 读取结构化任务结果信封：状态 / `failureCode`、`workspace`、`changes`、真实 `verification`、`writeScope` / `g2` 门状态与违规路径、`artifacts` 和编排依赖；G2 数据来自持久审计，服务重建后仍可读取。失败任务另有 `postMortem` 段（对现场保存提交跑的验尸门禁，与 `g2` 同形；没跑则为 `null`）。
> **何时用**：任务完成后读取交付文件、提交、验证结果和失败原因；需要机器可处理的完整交付证据，而不是 `stratix_task_status` 的输出摘要。
> **何时不用**：只看任务当前相位与输出摘要 —— 用 `stratix_task_status`；批量浏览多条任务 —— 用 `stratix_task_list`；等待任务到终态 —— 用 `stratix_task_wait`。
> **边界**：只读；经宿主端口 `McpHost.taskResults.get` 读取，宿主未接结果读口时回 `internal_error`，不以 `WorldState` 摘要伪造完整信封。单条结果可含 `goalPrompt`（需求全文），批量列表不带它。带作用域令牌的 worker 可经 `scopeToken` 入参读取自己绑定的任务；`taskId` 与令牌绑定不一致时由中央 scope guard 拒绝。
> **错误**：`invalid_arguments` / `task_not_found` / `internal_error`。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "description": "任务 id。" },
    "scopeToken": { "type": "string", "minLength": 1, "maxLength": 512, "description": "作用域令牌（st_…）的入参载体；与 Authorization: Bearer 头同一校验，头优先。" }
  },
  "required": ["taskId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "taskId": "task_1754..._3", "characterId": "ch_kimi", "instanceId": "wsp_sandbox",
  "driver": "external:mcp", "status": "completed", "failureCode": null,
  "workspace": { "path": "/…/worktree", "branch": "stratix/task_1754..._3", "baseCommit": "3c721e44", "headCommit": "0036de99", "wipCommit": null },
  "changes": { "files": [], "untracked": [] },
  "verification": { "command": "npm test", "exitCode": 0, "passed": 12, "failed": 0, "skipped": 0, "logPath": null },
  "writeScope": null, "g2": null, "artifacts": { "reportPath": null, "rescueDir": null, "diffPath": null, "sessionLogPath": null },
  "dependsOn": [], "blockedBy": null, "segments": [], "postMortem": null } }
```

> 示例只展示信封主要字段；完整类型以 `packages/task-engine/src/result.ts` 的 `TaskResultEnvelope` 与 `src/app/services/task-result.ts` 的扩展为准。`goalPrompt` 只在单条读口出现；`evaluation`、`goalTitle` 与起止时间按持久记录如实返回，读不到为 `null`，不编造。

**映射**：只读 `McpHost.taskResults.get(taskId)`（`src/stratix-gateway/mcp/tools/task.ts` 的 `taskResultTool`）→ app 层 `TaskResultService`（`src/app/services/task-result.ts`）。不经过 core 命令总线，不改任务相位。

---

### 2.53 `stratix_task_list`（v1.49 补齐既有工具规范）

> **排序位**：第 7 位（排序位 3.2，紧跟 `stratix_task_result`）。
> **既有工具**：批量拉取结构化结果信封；v1.49 只补齐规范条目。

**description**

> 按 `view=active|done|failed|aggregate` 与可选 `instance` / `driver` 读取批量结果信封；`next_cursor` 非空时原样作为下一次调用的 `cursor` 继续翻页。
> **何时用**：浏览当前在办、已完成或失败的一批任务；需要逐条交付证据但还不需要等待某一条终态。
> **何时不用**：已知道任务 id、要读完整单条结果（含 `goalPrompt`）—— 用 `stratix_task_result`；要等某条任务结束 —— 用 `stratix_task_wait`；只看世界态摘要 —— 用 `stratix_task_status`。
> **边界**：只读；`view` 缺省 `active`，`limit` 缺省 20、范围 1..100；游标必须与当前 `view` / `instance` / `driver` 过滤条件配套，失效或不匹配回 `invalid_arguments`，不静默从第一页重读。批量信封不带 `goalPrompt`，避免列表体积随需求全文膨胀。宿主未接结果读口回 `internal_error`。
> **跨实例聚合视图 `view=aggregate`**（@since task_1797322410195_8 · mission_1797235013353_49）：一次看**全部项目副本**的任务面 —— 按副本分组给三档计数（在办 = running / awaiting_approval；就绪 = queued；终态 = completed / failed / cancelled），每本副本再带至多 5 条在办 / 就绪任务的摘要（taskId / 角色 / 状态 / 标题 / 编组 id / 起止时刻），末尾给一份合计（`totals`）。给 `instance` 则只看那一本（合计随之只算那一本）；给 `driver` 则只数该来源发起的任务。**它不翻页**（`cursor` 不适用 —— 它是一张分组表，不是一页信封；带 `cursor` 回 `invalid_arguments`）；明细仍走 `view=active|done|failed` + `instance`。`read_scope.instance` 为 `null`（跨副本视图没有「本次读的那本副本」这一格）、`cancel_reachable` 恒为 `false`（本端点管不了别的副本的收尾）。宿主没有跨副本聚合读口（如 stdio 独立端点）⇒ 如实回 `internal_error`，不装作有。
> **错误**：`invalid_arguments` / `internal_error`。

**inputSchema**

{
  "type": "object",
  "properties": {
    "view": { "type": "string", "enum": ["active", "done", "failed", "aggregate"], "default": "active" },
    "instance": { "type": "string", "description": "可选：只读指定副本。" },
    "cursor": { "type": "string", "description": "上一页返回的 next_cursor，原样传入。" },
    "driver": { "type": "string", "description": "可选：只读指定来源发起的任务。" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20 }
  },
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "tasks": [
    { "taskId": "task_1754..._3", "characterId": "ch_kimi", "instanceId": "wsp_sandbox",
      "driver": "external:mcp", "status": "running", "failureCode": null,
      "workspace": null, "changes": { "files": [], "untracked": [] },
      "verification": { "command": null, "exitCode": null, "passed": null, "failed": null, "skipped": null, "logPath": null },
      "artifacts": { "reportPath": null, "rescueDir": null, "diffPath": null, "sessionLogPath": null }, "dependsOn": [], "blockedBy": null, "segments": [] }
  ],
  "next_cursor": "cursor_…" } }
```

`next_cursor=null` 表示没有下一页；非空时保持其它过滤参数不变继续翻页。

**`view=aggregate` 的返回（成功）**

{ "ok": true, "data": {
  "view": "aggregate",
  "instances": [
    { "instance_id": "wsp_sandbox", "title": "默认沙盒", "in_flight": 1, "ready": 2, "terminal": 7,
      "tasks": [ { "task_id": "task_1754..._3", "character_id": "ch_kimi", "status": "running",
                   "mission_id": null, "title": "熔断可观测口补齐",
                   "created_at": 1754000000000, "started_at": 1754000010000, "ended_at": null } ] },
    { "instance_id": "wsp_uc_other", "title": "另一本副本", "in_flight": 0, "ready": 1, "terminal": 3, "tasks": [] }
  ],
  "totals": { "instances": 2, "in_flight": 1, "ready": 3, "terminal": 10 },
  "read_scope": { "instance": null, "status_reachable": true, "cancel_reachable": false } } }
```

（每本副本的 `tasks` 至多 5 条 —— 它是「现在谁在忙」的调度面，不是历史流水；完整明细走 `view=active|done|failed` + `instance`。
`totals` 是**本次视图范围内**的合计：给了 `instance` 就只算那一本。）

**映射**：只读 `McpHost.taskResults.list({ view, instanceId, driver, cursor, limit })`；不经过 core 命令总线。
`view=aggregate` 另走 `McpHost.taskResults.aggregate({ limit, driver })`（app 层 `task-result-node.ts`）——
跨副本的任务面**只存在于任务库**（世界态一次只装一本副本的实体），所以聚合读口从库按副本分组数；宿主没挂这个口 ⇒ `internal_error`。

---

### 2.54 `stratix_task_wait`（v1.49 补齐既有工具规范）

> **排序位**：第 8 位（排序位 3.3，紧跟 `stratix_task_list`）。
> **既有工具**：有界长等待一条任务并返回结构化结果；v1.49 只补齐规范条目。

**description**

> 长等待一条任务到 `completed` / `failed` / `cancelled`，终态立即返回完整结果信封，调用方无需手写轮询。`timeout` 为毫秒（0..60000，缺省 30000）；超时返回 `timed_out=true` 与当时真实相位。
> **何时用**：派单或认领后需要等这一条任务收尾，再读取交付结果；不希望自行实现轮询循环。
> **何时不用**：只想立即查一次 —— 用 `stratix_task_result` / `stratix_task_status`；要同时浏览多条任务 —— 用 `stratix_task_list`。
> **边界**：只读，不因为等待而修改任务；最长等待 60000ms。超时**不是**任务失败，也不取消任务，返回当时的结果信封并标 `timed_out=true`；任务已到终态时立即返回 `timed_out=false`。宿主未接结果读口回 `internal_error`。
> **错误**：`invalid_arguments` / `task_not_found` / `internal_error`。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "description": "任务 id。" },
    "timeout": { "type": "integer", "minimum": 0, "maximum": 60000, "default": 30000, "description": "最长等待毫秒数；0 表示不等待。" }
  },
  "required": ["taskId"],
  "additionalProperties": false
}
```

**返回（成功 · 已到终态）**

{ "ok": true, "data": {
  "taskId": "task_1754..._3", "characterId": "ch_kimi", "instanceId": "wsp_sandbox",
  "driver": "external:mcp", "status": "completed", "failureCode": null,
  "workspace": null, "changes": { "files": [], "untracked": [] },
  "verification": { "command": "npm test", "exitCode": 0, "passed": 12, "failed": 0, "skipped": 0, "logPath": null },
  "artifacts": { "reportPath": null, "rescueDir": null, "diffPath": null, "sessionLogPath": null }, "dependsOn": [], "blockedBy": null, "segments": [],
  "timed_out": false } }
```

超时形状相同，但 `status` 是当时真实相位、`timed_out=true`；完整信封字段同 §2.52。

**映射**：只读 `McpHost.taskResults.wait(taskId, timeout)`；不经过 core 命令总线。

---

### 2.55 `stratix_unmerged_deliveries`（v1.53 新增）

> **排序位**：第 9 位（排序位 3.4，紧跟 `stratix_task_wait`，task 域只读面）。
> **新增工具**（task_1797175679268_3）：未并回交付的**只读判定清单** —— 判据 `git merge-base --is-ancestor <head> <base>`（head / base 取每条交付自己的结果信封 `workspace`），退出码 0 = 已并回、1 = 未并回、其它 = 判不了（不猜）。

**description**

> 列出已完成（`completed`）但尚未并回基线的任务交付：交付提交不是交付时基线的祖先（`git merge-base --is-ancestor` 判定）。每条带任务号 / 标题 / 工作区分支 / 基线与末端提交 / 完成时间与 `verdict=unmerged`。只读判定：不合并、不推送、不改任何引用。
> **何时用**：收尾盘点哪些任务的活儿干完了但分支还悬着没并回（如父会话复核后忘了合并）；交付前确认当前副本没有悬空交付。
> **何时不用**：读单份任务的完整结果信封 —— 用 `stratix_task_result`；看收尾状态总览 —— 用 `stratix_copilot_status`；手动确认要不要合并 —— 那是人的裁决，工具只给证据。
> **failed 交付也进清单（v1.88 补 · @since task_1797854573942_16）**：失败但**留下了交付快照**的任务（`workspace.headCommit ≠ baseCommit`）同样进未并回清单 —— 这类交付不是「没做完」，是「做完了但任务死在交付报告那一步」（真机 m35：门禁全绿、快照 `d3d0f3a9` 在册，父会话靠手工 `git merge` + `stratix_delivery_merge rescue=true` 补台账才并回）。现在这类交付可经 `stratix_delivery_merge merge_failed=true` **产品原生并回**（§2.64）；并回后台账行是**第二类排除事实** ⇒ 该交付随即不再出现在清单里。failed 任务**没有**快照的（零交付）不进清单、也不混进 `unknown_count`（压根没有交付）。
> **边界**：只读；按 `instanceId` 隔离；**上限与分页**：单页 `limit` 1..200（缺省 50），扫描窗口最多翻 200 条已完成结果，`next_cursor` 非空则原样传入续读；`completedAfter` / `completedBefore`（毫秒时间戳）按完成时间过滤；已并回的不列，探针判不了（基线不可达、git 不可用、信封没记提交）的也不列，只在 `unknown_count` 如实报数（不猜结论）；完成时间缺失的条目 `age_unknown=true`、排序时排最后（不编造时间）。宿主未接任务结果读口或血统探针回 `internal_error`。
> **错误**：`invalid_arguments` / `internal_error`。

**inputSchema**

{
  "type": "object",
  "properties": {
    "instanceId": { "type": "string", "description": "项目实例 id（副本）；缺省为驾驶面沙盒（wsp_sandbox）—— 不随界面当前所在副本 / 大厅态变（R3 · task_1798717413810_4）。" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 200, "default": 50, "description": "单页条数上限。" },
    "cursor": { "type": "string", "description": "上一页返回的 next_cursor，原样传入。" },
    "completedAfter": { "type": "number", "description": "只列完成时间晚于该毫秒时间戳的（不含等于）。" },
    "completedBefore": { "type": "number", "description": "只列完成时间不晚于该毫秒时间戳的（含等于）。" }
  },
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "instance_id": "wsp_sandbox",
  "items": [
    { "task_id": "task_1754..._3", "title": "修门槛", "branch": "stratix/task_1754..._3",
      "base_commit": "abc1234", "head_commit": "def5678", "completed_at": 1765432100000,
      "verdict": "unmerged", "age_unknown": false }
  ],
  "returned": 1, "unmerged_count": 1, "unknown_count": 0, "scanned_count": 3,
  "next_cursor": "…" } }
```

`unmerged_count` = 本副本扫描窗口内判成未并回的总数（含本页之外）；`unknown_count` = 判不了的条数（不冒充任何结论）；`scanned_count` = 本次翻到的已完成信封总数；`next_cursor` 非空时保持其它过滤参数不变继续翻页。

**映射**：只读 `McpHost.taskResults.list({ view: 'done', … })` + `McpHost.deliveryLineage(head, base)`（app 层 `createGitDeliveryLineageProbeNode`，正结论缓存跨调用存活）；不经过 core 命令总线。口径说明见 [UNMERGED-DELIVERY.md](UNMERGED-DELIVERY.md)。

### 2.56 `stratix_mission_dualtrack`（v1.56 新增）

> **排序位**：第 16 位（排序位 5.6，紧跟 `stratix_mission_decompose`，mission 域写面）。
> **新增工具**（task_1797188373044_1）：**方案双轨派生** —— 把**同一份方案需求**同时派给 2–3 个**不同 agentKind** 的角色独立解题（每条解法线 = 一条**轨道**），一次原子落库。

**description**

> 把**同一份方案需求**同时派给 2–3 个**不同 agentKind** 的角色独立解题（每条解法线 = 一条轨道）—— 一次原子落库，N 条轨道子任务要么全建出来、要么一条都不建。
> **何时用**：一份方案有两种以上值得比的解法（架构 vs 实现、不同模型族的两种思路）—— 双轨拿两份独立交付，副驾对比后合成一份总裁决，全程留痕可回放。
> **何时不用**：一条独立小任务 —— 用 `stratix_mission_create`；把一条大任务拆成有先后依赖的小任务 —— 用 `stratix_mission_decompose`（拆解有依赖、双轨无依赖且必须互不同族）；只是查已有双轨的状态 —— 用 `stratix_mission_status`。
> **边界**：missionId 必须指向既存、未收尾、且还没被双轨派生过的编组任务；tracks 2–3 条，每条 characterId（角色必须在册、且已绑定 agent 种类）+ label（本次派生内唯一，≤32 码点）；brief 是**共享**方案的四段合同（requirements / acceptance / deliverables / constraints，每段必填、≤500 码点）—— 四段是两条轨道的同一份需求，缺一段就不可比对。
> **硬要求：不同轨道必须是不同 agentKind**（不同模型族）—— 同族两条轨道不是双轨，合成退化成「确认」而不是「对比」，一律拒（`dualtrack_rejected`）。角色没绑定 agent 种类同样拒（无从判互异）。
> 每条轨道的 brief 会被 core 自动加上轨道标注（requirements 头部 `【双轨·<label>】`）与独立解题铁条（constraints 尾部「独立解题：禁止读取另一轨道的分支/工作区/结果」）—— 双轨的全部价值在于两份真独立的解法，铁条随合同派下去。
> 轨道子任务落在 pending（待确认）—— **不擅自 confirm**；用 `stratix_mission_confirm` 分别放行。轨道角色没有战场单位时停在 draft 待指派。**confirm 只让轨道进入 running，不产生执行体** —— 每条轨道还需补派执行单才能真正跑起来（见下文「轨道执行单派发」）。父任务的收尾要等全部轨道进终态（聚合验收门；v1.57 起已结算口径 = `done` / `cancelled` 都算收尾，见 §2.22）。
> **错误**：`mission_not_found`（编组任务不存在）/ `invalid_arguments`（tracks 条数、字段形状、brief 四段不合法）/ `dualtrack_rejected`（轨道数越界、标签重复、角色不在册、agentKind 撞车、共享 brief 不全、父任务已收尾或已双轨过 —— 逐条理由见 `details.issues`）/ `mission_capacity_exceeded`（本副本编组任务数已满，可重试）/ `internal_error`（本进程没有编组任务写入面）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionId": {
      "type": "string", "minLength": 1, "maxLength": 128,
      "description": "要派生双轨的既有编组任务 id（见 stratix_mission_status）。"
    },
    "tracks": {
      "type": "array", "minItems": 2, "maxItems": 3,
      "items": {
        "type": "object",
        "properties": {
          "characterId": {
            "type": "string", "minLength": 1, "maxLength": 64,
            "description": "承接这条轨道的角色 id；角色必须在册且已绑定 agent 种类（双轨要求不同模型族）。"
          },
          "label": {
            "type": "string", "minLength": 1, "maxLength": 32,
            "description": "轨道标签（本次派生内唯一，≤32 码点）：进子任务标题、brief 标注与合成记录。"
          }
        },
        "required": ["characterId", "label"],
        "additionalProperties": false
      },
      "description": "轨道清单（2–3 条，按输入顺序落库与返回）。两条轨道的 agentKind 必须互异。"
    },
    "brief": {
      "type": "object",
      "properties": {
        "requirements": { "type": "string", "minLength": 1, "maxLength": 500, "description": "需求（两条轨道共享的同一份方案要做什么；必填，≤500 码点）。" },
        "acceptance": { "type": "string", "minLength": 1, "maxLength": 500, "description": "验收标准（怎样算做完；必填，≤500 码点）。" },
        "deliverables": { "type": "string", "minLength": 1, "maxLength": 500, "description": "交付物（交什么出来；必填，≤500 码点）。" },
        "constraints": { "type": "string", "minLength": 1, "maxLength": 500, "description": "约束（不能碰什么 / 必须怎么做；必填，≤500 码点）。core 会在其后追加独立解题铁条。" }
      },
      "required": ["requirements", "acceptance", "deliverables", "constraints"],
      "additionalProperties": false,
      "description": "**共享**方案的结构化正文契约 —— 四段全部必填（两条轨道解的必须是同一件事）。"
    }
  },
  "required": ["missionId", "tracks", "brief"],
  "additionalProperties": false
}
```

**轨道执行单派发（v1.58 增补；2026-12-14 真机实测 mission_1797194474411_8）**

派生与确认都**不产生执行体**：`stratix_mission_dualtrack` 只物化轨道子任务（pending），`stratix_mission_confirm` 只让对应轨道子任务进入 `running` —— 此后轨道停在 `running` 但**没有任何角色任务在跑**（confirm 不派活，同 §2.14 的口径；双轨派生本身也不派单）。真正把活干起来的是**每条轨道一张的执行单**，经派单脚本补派：

```bash
scripts/stratix-dispatch.py assign \
  --instance <实例id> \
  --character <轨道角色id，形如 character_<id>> \
  --prompt-file <轨道需求文件> \
  --mission-id <轨道子任务id，即 tracks[].taskId> \
  --allowed-path <本轨道写范围> \
  --verification-command <验收命令>
```

完整时序：**① 派生**（`stratix_mission_dualtrack`，一次拿回全部 `tracks[].taskId`）→ **② 逐轨确认**（`stratix_mission_confirm`，只认 `pending`）→ **③ 逐轨补派执行单**（`stratix-dispatch.py assign --mission-id <轨道id>`，把角色任务挂到该轨道上；轨道角色没有战场单位时先停在 draft 待指派，指派单位后再派）→ **④ 各轨独立解题**（互不读对方分支/工作区/结果）→ **⑤ 全轨终态后合成**（§2.57）。缺第 ③ 步的双轨：父任务聚合门看到的只有两条停在 `running` 的空轨道，合成工具也不会放行（轨道未终态）—— 整条双轨**看似在跑、实际无人干活**，这是调用方最容易漏的一步。执行单的写范围 / 验收命令 / 预算按轨道各自的需求与交付合同给（脚本旗标 `--allowed-path` / `--forbidden-path` / `--verification-command`，至少各一条 —— 脚本不伪造缺省白名单与测试命令）。本工具与 §2.14 / §2.57 都**不**代派执行单 —— 派单是带写范围合同的写操作，走派单脚本这一条受审计的口子。

**返回（成功）**

{ "ok": true, "data": {
  "mission_id": "mission_1760000000000_1",
  "parent": { "id": "mission_1760000000000_1", "title": "登录流程重构", "phase": "running" },
  "tracks": [
    { "label": "架构师", "character_id": "ch_kimi", "character_name": "Kimi",
      "agent_kind": "kimi", "task_id": "mission-2", "unit_ids": ["u_kimi"], "phase": "pending" },
    { "label": "实现者", "character_id": "ch_codex", "character_name": "Codex",
      "agent_kind": "codex", "task_id": "mission-3", "unit_ids": ["u_codex"], "phase": "pending" }
  ],
  "twins": [["mission-2", "mission-3"]],
  "next": { "tool": "stratix_mission_confirm", "args": { "missionId": "mission-2" },
            "hint": "分别确认每条轨道子任务（stratix_mission_confirm），随后每条轨道用 scripts/stratix-dispatch.py assign --mission-id <轨道id> 补派执行单 —— confirm 只让轨道进入 running，不产生执行体，不补派则轨道空转" },
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission-1760000000000_1" } } } }
```

`twins` = 互为 twin 的子任务 id 对（两条轨道 = 1 对；三条轨道 = 3 对，两两配对 —— 每一对都是可比对的，单列「主副」会把其中一轨降级成陪跑）。`agent_kind` 是角色绑定的模型族 —— 回执里如实带出，合成时用它核对两条轨道确实不同族。

**映射**：写入面 = `McpHost.missionWriter.dualTrackMission`（core 的 `MissionManager` **窄口** —— 只暴露这一个方法，见 `src/core/mission/manager.ts`）。**原子性**在 core 那一侧：N 条轨道子任务在**同一次状态迁移**里物化，任一条建不出来（容量满 / id 撞车）⇒ 整体回滚，名册里一条都不多（与 `decomposeMission` 的原子性同一先例）。**不走 HudCommand**：双轨派生是程序化写面，`HudCommand` 的契约文件（`src/core/types.ts`）不在本单范围内 —— 走窄口端口既不改总线契约，也不让 MCP 层绕过 core 的写面（§3.1 投影而非新功能层）。**双轨元数据**（轨道 + twin 对 + 派生时刻）落在 core 的模块级登记处（`src/core/mission/dualtrack.ts`）；它的**持久副本**由 §2.57 的合成工具落盘到 `<dataDir>/dualtrack/<missionId>/`。

---

### 2.57 `stratix_dualtrack_synthesize`（v1.56 新增）

> **排序位**：第 17 位（排序位 5.7，紧跟 `stratix_mission_dualtrack`，新开 `dualtrack` 域的第一件）。
> **新增工具**（task_1797188373044_1）：**合成记录落盘与审计** —— 把双轨两条轨道的对比结论固化成一份合成记录 + 追加一行审计账本。

**description**

> 把双轨两条轨道的对比结论**落盘并留痕**：逐条记录这个议题采纳了谁、没采纳谁、为什么，外加总裁决与双方异议。
> **何时用**：两条轨道都跑完、副驾对比完两份交付之后 —— 把结论固化下来（可回放、可审计）。
> **何时不用**：还没派双轨 —— 用 `stratix_mission_dualtrack`；轨道还没跑完（工具会拒）；只是想读已有的合成记录 —— 读 `<dataDir>/dualtrack/<missionId>/synthesis.json`。
> **本工具不做语义合成**：sections / decision / dissent 是调用方（副驾）裁好的结论，工具只负责校验前提、落盘与留痕 —— 合成是模型活，工具只做确定性的事。
> **边界**：missionId 必须是**双轨派生**的编组任务，且**每条轨道都已进终态**（done / cancelled）—— 否则拒（`dualtrack_rejected`）；sections 1–64 条，每条 topic（≤200 码点）/ adopted（布尔）/ sourceTrack（adopted=true 时必填，须是真实轨道标签）/ reason（≤500 码点）；decision 必填（≤2000 码点）；dissent 选填（≤2000 码点）；madeBy 选填（署名，缺省 `unspecified` —— 不编造是谁合成的）。
> **落盘**：合成记录写 `<dataDir>/dualtrack/<missionId>/synthesis.json`（覆盖写，**version 每次递增**）；审计账本 `<dataDir>/dualtrack/<missionId>/audit.jsonl` **append-only**，每次调用追加一行（入参摘要 + 那一稿合成文件的 sha256）—— 事后能核对「审计里那一行对应的是哪一稿文件」。重复调用 = 新版本，历史全在审计账本里。
> **错误**：`mission_not_found`（编组任务不存在）/ `invalid_arguments`（sections / decision 的形状长度、sourceTrack 不是真实轨道标签）/ `dualtrack_rejected`（不是双轨派生的任务，或还有轨道没收尾）/ `internal_error`（本进程没有落盘目录，或写盘失败）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionId": {
      "type": "string", "minLength": 1, "maxLength": 128,
      "description": "双轨派生过的那条编组任务 id（见 stratix_mission_status）。"
    },
    "sections": {
      "type": "array", "minItems": 1, "maxItems": 64,
      "items": {
        "type": "object",
        "properties": {
          "topic": { "type": "string", "minLength": 1, "maxLength": 200, "description": "这个议题在比什么（≤200 码点）。" },
          "adopted": { "type": "boolean", "description": "true = 采纳了 sourceTrack 那侧的做法；false = 两侧都没采纳。" },
          "sourceTrack": { "type": "string", "minLength": 1, "maxLength": 32, "description": "采纳自哪条轨道（adopted=true 时必填；必须是真实轨道标签）。" },
          "reason": { "type": "string", "minLength": 1, "maxLength": 500, "description": "为什么这样裁（≤500 码点）—— 审计账本里的依据。" }
        },
        "required": ["topic", "adopted", "reason"],
        "additionalProperties": false
      },
      "description": "逐条合成结论（1–64 条，按输入顺序落盘）。"
    },
    "decision": { "type": "string", "minLength": 1, "maxLength": 2000, "description": "总裁决（采纳了谁的总说法；≤2000 码点）。" },
    "dissent": { "type": "string", "maxLength": 2000, "description": "双方异议（没被采纳的那一方的意见；选填，≤2000 码点）。" },
    "madeBy": { "type": "string", "maxLength": 64, "description": "谁做的合成（署名；缺省 unspecified —— 工具不替调用方编造署名）。" }
  },
  "required": ["missionId", "sections", "decision"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "mission_id": "mission_1760000000000_1",
  "version": 1,
  "synthesis_path": "/…/dualtrack/mission_1760000000000_1/synthesis.json",
  "synthesis_sha256": "…",
  "synthesis_bytes": 812,
  "audit_path": "/…/dualtrack/mission_1760000000000_1/audit.jsonl",
  "audit_entries": 1,
  "tracks": [ { "label": "架构师", "character_id": "ch_kimi", "agent_kind": "kimi", "task_id": "mission-2", "branch": "stratix/task_…", "base_commit": "abc1234", "head_commit": "def5678" } ],
  "sections": [ { "topic": "分层边界", "adopted": true, "source_track": "架构师", "reason": "…" } ],
  "decision": "…", "dissent": "…", "made_by": "copilot", "made_at": 1760000000000 } }
```

`synthesis_sha256` = 落盘那一刻 `synthesis.json` 的字节哈希，与审计账本那一行里记的哈希**逐字一致** —— 事后能核对「审计里那一行对应的是哪一稿文件」。`version` 每次调用递增（第一稿 = 1）；`audit_entries` 是追加后的账本总行数。轨道交付的 `branch` / `base_commit` / `headCommit` 读自任务结果信封，**读不到就留 `null`，不编**（编一个等于给审计账本塞假事实）。

**映射**：前提判定 = core 的 `checkDualTrackSynthesisReady`（与任何别的读口**同一份**答案 —— 「能不能合成」是确定性的事实，不该有两个口径）；落盘 = `McpHost.dataDir` 下的 `src/stratix-gateway/mcp/dualtrack-store.ts`（**覆盖写 + 版本递增 + append-only 审计 + sha256** 四条口径都在这一处实现）。**不走状态机**：合成记录与审计账本都不进 `WorldState`、不进 SQLite（同 §2.28 / §2.30 的文件面写工具那一类）。`missionId` 拼路径前**必过形状白名单**（字母 / 数字 / `.` / `_` / `-`，≤128 字符，不得含 `..`）—— 防目录穿越。

### 2.58 `stratix_vision_describe`（v1.61 新增）

> **排序位**：第 61 位（排序位 31，新开 `vision` 域的第一件，排在相机域 30.x 之后）。
> **新增工具**（task_1797212020026_48，mission_1796617749504_76）：**受限白名单内的截图给视觉模型看** —— 让任意模型借一只「眼睛」问一张真帧一个具体问题。

**description**

> 让视觉模型看一张**受限白名单内**的截图，回答一个具体问题，回一段描述文本（设计评审时当「另一双眼睛」用）。
> **何时用**：手上有一张真帧（`reports/` 下的 A/B 帧、评审证据图），想先问一嘴具体问题（「左下角那排按钮写的什么」「画面里有几个单位、各自头顶标记是什么」）；或要给弱模型补一条画面事实。
> **何时不用**：要看的是**世界态 / 任务 / 角色**这类结构化事实 —— 用 `stratix_world_snapshot` / `stratix_task_status` / `stratix_registry`；要**动手改界面** —— 截图看不出交互，本工具只描述、不评价、不建议改法；要找某张特定的图 —— 本工具不搜目录，先把路径给它。
> **边界**：只读、无副作用（不写文件、不改状态、不派单）。图片路径必须落在仓库的 `reports` / `workspace` 目录（或 env 里显式配置的额外根）内，**越界回 `invalid_arguments`**（校验用 realpath + 真前缀比较，软链接与 `..` 一并挡住）；单图上限 8MB；只认 png / jpg / webp / gif / bmp（按**魔数**判，不信扩展名）。网关不可达 / 本机没凭据 / 上游报错 ⇒ 回 `internal_error`（`details.reason` 写明是哪一种：`no_credentials` / `gateway_unreachable` / `upstream_error` / `bad_response`），**不会**反复重试。
> **本工具不取代真看图**：`description` 是**模型说的**，不是已核对的事实 —— 评审结论仍需真看图证据（人 / 父会话自己看同一张图再落笔）。
> **错误**：`invalid_arguments`（`imagePath` / `question` 缺失或为空；路径越界 / 不是图片 / 太大）、`internal_error`（网关或凭据问题）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "imagePath": {
      "type": "string", "minLength": 1,
      "description": "图片路径。相对路径按**仓库根**解析（如 reports/ui-ab/…/AB-full-01-settled-950ms.png）；绝对路径必须落在白名单目录内。不接受目录、不接受非图片。"
    },
    "question": {
      "type": "string", "minLength": 1,
      "description": "要问的问题（中文即可）。问得具体些：「画面里有几个单位、各自头顶标记是什么」优于「描述一下」。"
    },
    "model": {
      "type": "string", "minLength": 1,
      "description": "可选：覆盖默认视觉模型名（默认取 SX_VISION_LLM_MODEL，缺省 glm-5.4）。"
    }
  },
  "required": ["imagePath", "question"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "description": "画面里有 2 个单位，头顶各挂一个圆形标记。",
  "model": "glm-5.4",
  "source": "new-api",
  "endpoint": "http://127.0.0.1:3000/v1/chat/completions",
  "image": { "path": "reports/ui-ab/…/AB-full-01-settled-950ms.png", "bytes": 274343, "mime_type": "image/png" },
  "usage": { "prompt_tokens": 4804, "completion_tokens": 94, "total_tokens": 4898 },
  "note": "本工具是「另一双眼睛」：description 是视觉模型对截图的描述，不是已核对的事实；评审结论仍需真看图证据（人 / 父会话自己看同一张图再落笔）。" } }
```

`model` 是**网关回显的名字** —— 不是本机独立确认过的上游身份（渠道别名会让「网关叫它 glm-5.4」与「上游确实是 GLM」是两件事，诚实口径见 [reports/weak-model/glm-vision-probe-20261214.md](../reports/weak-model/glm-vision-probe-20261214.md)）。`endpoint` 只回端点，不回显任何凭据。

**映射**：读盘（白名单 / 魔数 / 字节上限）与网关调用（凭据 / 超时 / 错误码翻译）都在 app 层服务 `src/app/services/vision-describe-service.ts`（`createVisionDescribeService`）；工具层只做入参翻译与信封翻译（路径类失败 → `invalid_arguments`，服务类失败 → `internal_error` + `details.reason`）。端点与凭据从 env / 本机既有配置读（`SX_VISION_LLM_URL` / `SX_VISION_LLM_KEY` / `SX_VISION_LLM_KEY_FILE` / `SX_VISION_LLM_MODEL`）—— **凭据不落仓库**；服务只发**一次**请求，不自动重试。

**未验证项 / 已知缺口**：

- **组合根接线未做** —— `McpHost.visionDescribe` 端口已加（`src/stratix-gateway/mcp/types.ts`），但组合根（`src/stratix-gateway/index.ts`）不在本单写范围内，未注入服务；工具层在宿主没注入时按 env / 本机配置惰性造一份**同款语义**的服务（造不出凭据就如实回 `internal_error` / `no_credentials`）。后续单把组合根接线补上即可，行为不变。
- **上游身份未独立确认** —— 见上：`model` 是网关回显名。实测记录见 [reports/weak-model/glm-vision-probe-20261214.md](../reports/weak-model/glm-vision-probe-20261214.md)。

### 2.59 `stratix_mission_update`（v1.59 新增）

> **排序位**：第 19 位（排序位 6.5，mission 域写面，排在 `stratix_mission_status` 之后、`stratix_mission_checkpoint` 之前）。
> **新增工具**（mission_1797126419047_14 R2）：**批量改编组任务的优先级与任务级标签** —— 一张单修两个缺口：① 标签词表已存在（kind / lang / domain / skill 四个命名空间，能挂 worker 画像），但**任务本体（mission）此前没有 label 字段** —— UI 任务聚合只能靠标题关键词 grep；② mission 的优先级**只在建单时定**，此前没有任何工具能改既有 mission 的 priority（批量调整不存在）。

**description**

> 改既有编组任务（mission）的优先级、任务级标签、指派名单（units）与/或 brief 四段正文（`requirements` / `acceptance` / `deliverables` / `constraints`），支持一次改多条（批量）。
> **何时用**：某几条编组任务的优先级定错了（要批量提上来 / 压下去）；要给任务打标签，让 UI 能按标签聚合任务（不用再 grep 标题）；**指派名单派错了车道**（上游限流 / 车道故障后要换人重派）—— 改 `units`，不必撤单重建；**brief 写错了**（路径写漏、验收判据写歪、交付物清单写坏）—— 改这一段，不必将整条任务撤掉重建。
> **何时不用**：建单时就想定好 —— 用 `stratix_mission_create` 的 `priority` / `labels` / `units` / `brief` 参数；只查 —— 用 `stratix_mission_status`；**放行**待确认的编组任务 —— 用 `stratix_mission_confirm`（它只放行，不改名单）。
> **边界**：只碰四个字段（`priority` / `labels` / `units` / `brief`）—— **终态一个字都不改**（收尾照旧走 `stratix_mission_complete` / `stratix_mission_cancel`）；`priority` 只能是 P0/P1/P2/P3；`labels` 是**替换**语义（传什么就是什么，传空数组 = 清空标签），标签必须在受控词表里（§2.28 的四个命名空间 kind / lang / domain / skill）；**brief 是逐段覆盖**（部分更新：只传要改的那几段，没传的段一个字都不动；某段传空串 = 该段清空）；**units 是替换语义**（传什么就是什么；传空数组 = 清空名单，任务退回待指派草稿 draft）：每一项都须为名册里**真实存在**的战场单位 id（`unit_character_` 前缀；用 `stratix_registry` 查 units 段），上限 256 条；传 `character_` 前缀的**角色 id**也行（名册里唯一命中就自动映射成它的战场单位，回执 `units_mapped` 记下这次映射）；**不存在的单位 id ⇒ `invalid_arguments`**（改名单**不静默剔除** —— 与建单口径不同：建单剔未知单位并在 `dropped_units` 里报数，改名单是「这单必须落在这些单位上」的合同动作，静默剔人等于派错车道）；改名单只在 **draft / pending** 相位可做（`confirmed` / `running` 的名单**已经生效** ⇒ 拒收，`details.code=mission_units_locked`）：要给在跑的编组任务换车道，先用 `stratix_mission_withdraw` 撤回确认（running 且名下零挂载）退回 pending，再改 units；**整批要么全成要么全不成**（有一条不在名册 / 已收尾 / 标签不合法 / 名单里有不存在的单位 / 相位不允许改名单 ⇒ 一条都不改，账本一个字都不动）。
> **错误**：`invalid_arguments`（`missionIds` 缺失 / 为空 / `priority` 不在 P0–P3 / `labels` 不是数组或超上限 / `units` 不是数组或超上限 / `units` 里的单位 id 在战场上不存在 / 相位不允许改名单 / `brief` 段不是字符串或超长 / 四项都没给）、`mission_not_found`（id 不在名册里）、`mission_terminal`（已收尾，终态不改写）、`unknown_label`（标签不在受控词表里）、`internal_error`（本进程没有数据目录，或账本读不出来）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "missionIds": {
      "type": "array", "items": { "type": "string", "minLength": 1 },
      "minItems": 1, "maxItems": 64,
      "description": "要改的编组任务 id 列表（批量；上限 64 条；重复的 id 只算一条）。"
    },
    "priority": {
      "type": "string", "enum": ["P0", "P1", "P2", "P3"],
      "description": "新的优先级：P0 最高、P3 最低。**不传 = 不改优先级**。"
    },
    "labels": {
      "type": "array", "items": { "type": "string", "minLength": 1, "maxLength": 100 },
      "maxItems": 16,
      "description": "新的标签清单（**替换**语义：传什么就是什么；传空数组 = 清空标签）。上限 16 个；不在受控词表里 ⇒ unknown_label。"
    },
    "brief": {
      "type": "object",
      "properties": {
        "requirements": { "type": "string", "maxLength": 500, "description": "需求正文（要做什么）。**不传 = 不动这一段**；传空串 = 清空这一段。" },
        "acceptance": { "type": "string", "maxLength": 500, "description": "验收标准（怎样算做完）。**不传 = 不动这一段**；传空串 = 清空这一段。" },
        "deliverables": { "type": "string", "maxLength": 500, "description": "交付物清单（交什么出来）。**不传 = 不动这一段**；传空串 = 清空这一段。只读参考路径写成「先读 xxx」「参考 xxx」或单列 readPaths 段 —— 派单预检只判写语义路径，读语义路径不判写授权。" },
        "constraints": { "type": "string", "maxLength": 500, "description": "约束（不能碰什么 / 必须怎么做）。**不传 = 不动这一段**；传空串 = 清空这一段。" }
      },
      "additionalProperties": false,
      "description": "要改的 brief 四段（逐段覆盖 —— 只传改的那几段，没传的段沿用原值）。改完用 stratix_mission_status 读回；派单预检判的也是改过之后的 brief。"
    },
    "units": {
      "type": "array", "items": { "type": "string", "minLength": 1 },
      "maxItems": 256,
      "description": "新的指派名单（**替换**语义：传什么就是什么；传空数组 = 清空名单，任务退回待指派草稿 draft）。每一项都须为名册里**真实存在**的战场单位 id（unit_character_ 前缀；用 stratix_registry 查 units 段），上限 256 条；传 character_ 前缀的**角色 id**也行（名册里唯一命中就自动映射成它的战场单位，回执 units_mapped 记下这次映射）。**不传 = 不改名单**；不存在的单位 id ⇒ invalid_arguments（不静默剔除）；只在 draft / pending 相位可改。"
    }
  },
  "required": ["missionIds"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "updated_count": 2,
  "updated": [
    { "id": "mission_1797..._1", "title": "重构路由层", "phase": "pending", "priority": "P0", "labels": ["kind:feature"], "units": [{ "id": "unit_character_..._1", "name": "执矩" }] },
    { "id": "mission_1797..._2", "title": "补文档", "phase": "running", "priority": "P0", "labels": ["kind:feature"], "units": [{ "id": "unit_character_..._1", "name": "执矩" }] }
  ],
  "priority": "P0",
  "labels": null,
  "brief": { "constraints": "纯报告零代码；allowed=reports/perf/ 与 reports/weak-model/" },
  "units": null,
  "poll": { "tool": "stratix_mission_status", "args": { "missionId": "mission_1797..._1" } },
  "next": { "tool": "stratix_mission_ready", "args": {}, "hint": "优先级改了之后用就绪队列看新的排序（改过的优先级真的进排序）" } } }
```

**映射与落点**：**不走 `HudCommand`** —— 编组任务的 `priority` / `labels` 在 core 侧没有通道（`mission.create` 命令只带 `priority` / `brief` / `dependsOn`；`HudCommand` 的契约文件 `src/core/types.ts` 与 core 的任务域写入面 `src/core/mission/**` 均不在本单写范围），因此本工具在工具层开一条**文件面持久化**：`<dataDir>/mission-metadata.json`（`{ version, savedAt, missions: { <missionId>: { priority?, labels?, updatedAt } } }`，原子替换写，条数上限 512、按 `updatedAt` 淘汰最旧的）。**相位仍在 core 世界态里**（真相唯一），本账本只管两个**非相位**字段 —— 与 §2.28 的标签词表、§2.57 的双轨合成记录同一类文件面（不进 `WorldState`、不进 SQLite）。读面一律**先合账本再回**：有效优先级 = 账本值 ?? 世界态值；`stratix_mission_status`（§2.6）回显 `labels`，`stratix_mission_ready` 与 `stratix_copilot_status` 的就绪队列按**有效优先级**排序（改过的优先级真的进排序）。域规则（只碰两个字段、终态不改写）由 `@stratix-rts/task-engine` 的 `applyMissionMetadata` 裁决 —— 工具层不另写一份。

**`stratix_mission_create` 的 `labels`（v1.59 同步）**：建单时可带 `labels`（可选数组，形状与词表校验与本节的 `labels` 同口径）—— 建档**之前**校验（不在词表里 ⇒ `unknown_label`，这次调用**一条编组任务都不建**，零副作用），建档成功后落进同一份账本；`stratix_mission_status` 的单条与列表模式都回显 `labels`（没挂标签时是空数组）。

**brief 覆盖（v1.69 增补 · @since mission_1797384301306_34）**：本工具新增可选入参 `brief`（四段皆可选，`additionalProperties: false`）—— **逐段覆盖**、部分更新语义（只传改的那几段；某段传空串 = 该段清空）。**为什么也走文件面**：brief 的真相在 core 世界态（`mission.create` 命令带进来的），而 core 侧改 brief 的通道要过 `HudCommand` 的契约文件（`src/core/types.ts`）与 MCP 端口契约（`src/stratix-gateway/mcp/types.ts`）—— 两份契约文件都不在本单写范围；因此与 `priority` / `labels` 同一款做法，在工具层开一条**文件面**：同一份 `<dataDir>/mission-metadata.json` 里多带一段 `brief`（形状 `{ requirements?, acceptance?, deliverables?, constraints? }`，存的是**覆盖补丁**不是副本）。**读面一律先合账本再回**：有效 brief = 世界态的建单值 ⊕ 账本里的覆盖（逐段，`mergeMissionBrief` 唯一一份口径）—— `stratix_mission_status`（§2.6）读回的是**有效 brief**；`stratix_task_assign`（§2.2）的交付路径预检判的也是**有效 brief**（改完能派、没改完照样拒）。**终态不改写**（`done` / `cancelled` ⇒ `mission_terminal`，与 `priority` / `labels` 同一道门）。**界面投影仍读 core 世界态**（HUD 任务详情面板显示的是建单时的原文 —— 与 `priority` / `labels` 的账本面同一款口径差异，MCP 读面是权威面）。

**units 覆盖（v1.94 增补 · @since task_1798080315930_23）**：本工具新增可选入参 `units`（数组，字符串项，`maxItems: 256`）—— **替换**语义（传什么就是什么；传空数组 = 清空名单）。**为什么走 core 而不是账本**：名单**有** core 侧通道（`mission.assign` 命令），且名单的真相本来就住在 core 世界态（`mission.unitIds`）—— 派单面的「units 钉死点名角色」判定（§2.2 的 `reroute_blocked_by_mission_units`）、`stratix_mission_status`（§2.6）与 `stratix_mission_confirm`（§2.14）的读回面都读那一份；另开文件面 ⇒ 两份真相必然漂移。（`priority` / `labels` / `brief` 没有 core 通道才走账本，本节其余三项的落点不变。）**与建单口径的差别**：形状与角色 id 映射复用 `stratix_mission_create` 的**同一份**解析（`tools/unit-roster.ts` 的 `resolveUnitsArgument`；`character_` 前缀的角色 id 唯一命中 ⇒ 自动映射成战场单位，回执 `units_mapped` 逐条留痕）；但**存在性校验更严** —— 场上没有的单位 id ⇒ `invalid_arguments`（改名单**不静默剔除**：建单剔未知单位并在 `dropped_units` 里报数，改名单是「这单必须落在这些单位上」的合同动作，静默剔人等于派错车道）。**相位闸**：只在 `draft` / `pending` 相位可改（core 的 `mission.assign` 动作本身就只认这两相）；`confirmed` / `running` 的名单**已经生效** ⇒ 拒收（`invalid_arguments` + `details.code=mission_units_locked`，零副作用），要换车道先用 `stratix_mission_withdraw` 撤回确认退回 `pending` 再改。`draft` ⇄ `pending` 之间会随名单移动（core 的指派口径）。**回执**：`data.units` 与 `data.updated[].units` 都是 `[{ id, name }]`（与 `stratix_mission_confirm` 同一形状 —— 两入口不许各说各话），发生了角色 id 映射时另带 `data.units_mapped`；没改名单时 `data.units` 为 `null`。**守卫**：`src/stratix-gateway/mcp/__tests__/mission-units-update.test.ts`。

**副驾白名单**：本工具**在**副驾白名单内（`stratix_mission_update`）—— 副驾要批量调优先级就得能调。

### 2.60 `stratix_usage_list`（v1.60 新增）

> **何时用**：想知道「这几天 token 花在哪儿」—— 哪个实例 / 哪个角色 / 哪个项目 / 哪个池 / 哪条任务用量最大、缓存命中怎么样；接了 mission token 预算之后想核对实际消耗。
> **何时不用**：看编组任务的预估余额 —— 用 `stratix_copilot_status`（mission token 预算段）；看单条任务的结果与产出 —— 用 `stratix_task_result` / `stratix_task_status`。

读取 **token 用量台账**（SAC L2 · usage 域第一件，排序位 10.3，插在 `stratix_copilot_status` 与 `stratix_registry` 之间，既有工具之间的相对次序不变）：总计 + 按实例 / 角色 / 任务 / 项目 / 池的分组聚合，定位烧 token 的热点。**只回聚合，不回事件级明细**（事件行对模型没有再读的价值）；**token-only** —— 账目只记 token，本工具不碰 `costUsd`、不做任何成本换算。数据面是 `McpHost.readUsageLedger` 端口（权威实现 `src/app/services/usage-reading.ts` 的 `createUsageLedgerReader`：usage 账 `readAll` + 任务结果信封翻页 join 出 character / instance 维；生产装配见 context.ts 缺省组装 —— 有 taskResults 才装，与 missionTokenHistory 同款）；stdio 等无 service 宿主不挂这个键 ⇒ 工具如实报 `internal_error`，不回空报告冒充「没有用量」。

**分组维词表（五维）**：`instance`（项目实例，缺维如实 `(unknown)`）/ `character`（角色）/ `task`（任务单，键 = taskId）/ `project`（逻辑项目，@since task_1797270333466_103 R2）/ **`pool`（worker 池，@since task_1797381363436_13 · 池归属与容量约束）**。`pool` 维的键 = **账目事件上的池名**（落账时由挂接点从 `plan.worker.pool` 补给），**零 join** —— 与 core 聚合的 `byPool` 同一把尺（同一个 `USAGE_UNGROUPED_KEY` = `(unknown)`）；没带池的旧账目事件如实归 `(unknown)`，**不按角色 / 实例反推池**。**既有四维的缺省行为与回执形状逐字不变**：`pool` 组只在显式点名 `group_by=pool` 时出现（缺省 `group_by=instance` 时输出与既有版逐字一致），逐日序列同样只按被点名的那一维拆组。**过滤**：`day`（本地日期 `YYYY-MM-DD`，与账目文件名同键；不传 = 全部天）；`instanceId`（缺省归 `wsp_sandbox` 口径 —— 复用 core 的 COALESCE 双边归一；不传 = 全部实例；**组键仍报账本原始维度**，过滤归一不改写归属）。**截断**：组条目默认 20、上限 100，超额按组键**码位序**截断并带 `truncated`（组键排序稳定，顶部组就是用量最大的组）。聚合是纯函数（`summarizeUsageByDimensions`），cachedRatio 复用 core 的唯一定义（`cachedRatioOf`：命中 /（未命中输入 + 命中），零除 ⇒ 0，不产 NaN）。

**错误**：`invalid_arguments`（`day` 不是 `YYYY-MM-DD` / `limit` 越界 / `groupBy` 词表外）/ `internal_error`（本进程没有账目读口 —— 未接 `readUsageLedger` 端口，或账目读不出来）。

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/usage.ts`；聚合纯函数与读口 `src/app/services/usage-reading.ts`（SAC L2 —— 聚合零 IO，工具层直接复用）；账目写面在任务收尾链路（派单式走 wake-adapter 的 exec 信封逐行捕获，拉取式走 task-service 的 `onPullRoundUsage` 端口），两侧落同一份 `<dataDir>/usage/` 账，读侧只消费 —— 与派单记录的对账钉在 `src/app/__tests__/usage-reconciliation.test.ts`。**只读**：`readOnly=true`、零副作用、不新增错误码、不新增相位。

---

### 2.61 `stratix_eval_confirm`（v1.61 新增）

> **何时用**：你是活跃副驾，一条评估-优化自循环停在 `needs_driver` 等你裁决 —— `needs_you` 投影（eval_loop 条目）或 `stratix_copilot_status` 把你指到这条工具；四选一：`approve_merge`（真实验证与独立复核都通过，确认合并）/ `continue`（追加预算继续下一轮，只在该自循环的 `max_attempts` 确认点受理）/ `rework`（带指令返修当前轮）/ `abort`（喊停，现场与已产出保留）。
> **何时不用**：你不是这条自循环登记在案的确认副驾（确认者是请求里写明的那一个，实现者本人永远不行）—— 先 `stratix_driver_claim` 接管成为活跃副驾；只是想看自循环进展 —— 用 `stratix_copilot_status`（只读）；自循环归人工通道（`needs_human`）—— 那是人审面，不在这件工具的受理范围。

给停在 `needs_driver` 的**评估-优化自循环**（eval-optimize loop，§0 术语之外的独立服务态 —— 实现者多轮解题、独立复核、真实验证，卡在需要副驾显式裁决的确认点）交一份**副驾裁决**（eval 域写面，排序位 32 —— 追加在 vision 之后，既有工具之间的相对次序不变）。**落点唯一**：与 HTTP 确认口（`POST /api/tasks/:taskId/evaluation/confirmation`）是**同一个** `EvalOptimizeLoopService.decideForTask` —— MCP 层不写第二套裁决，本工具只做「确认者是谁」与「现在能不能确认」的守门，裁决语义全部归服务（确认点配对：`merge_confirmation` 确认点只收 `approve_merge` / `rework` / `abort`；其余确认点拒 `approve_merge`）。自循环本身**不执行合并**：`approve_merge` 只是把自循环收尾成 `completed`，真并回仍走任务收尾链路。

**边界**：确认者必须与这条自循环登记在案的 `driverAction.driverId` **且**此刻的活跃副驾**双方一致**（实现者本人冒充副驾确认自己的自循环 = 禁自批，一律拒）；确认请求登记时的活跃副驾是 `automatic=true`（自动副驾在途）⇒ 此刻只拒不裁（`eval_decision_conflict`，可重试 —— 自动回执的修复通道与人工确认不并发）；`headCommit` 只随 `approve_merge` 受理，必须等于「被复核那一轮」的现场 commit（服务按证据读口现场重读，不一致 = `approval_stale` 拒）；追加预算三项（`additionalAttempts` / `additionalOutputEvents` / `additionalCostUnits`）都必须是正安全整数，总轮次仍受 20 上限约束。

**错误**：`eval_loop_not_found`（taskId 没有对应自循环）/ `eval_loop_not_confirmable`（自循环不在 `needs_driver`，或没有待确认的 driverAction —— 失败信封带 `details.status` = 当前的真实状态，**可重试**：状态挪走后重试可能成功）/ `eval_self_approval_forbidden`（实现者本人确认自己的自循环）/ `driver_not_active`（driverId 不是登记在案的确认副驾）/ `eval_decision_conflict`（自动副驾确认在途或上一份决策正在续作，**可重试**）/ `eval_decision_rejected`（服务拒了这份裁决 —— 失败信封带 `details.reason` = 服务拒因原文）/ `internal_error`（本进程没有裁决端口 —— 未接 `evalLoopDecisions`）。

**入参**：

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `taskId` | string | ✅ | 自循环绑定的任务 id（自循环按任务寻址；`needs_you` 投影的 action args 带的就是它） |
| `decision` | `'approve_merge' \| 'continue' \| 'rework' \| 'abort'` | ✅ | 四选一副驾裁决 |
| `driverId` | string | ✅ | 确认者（活跃副驾）id —— 必须与确认请求登记的 driverAction 一致 |
| `summary` | string | ✅ | 裁决理由（入确认记录，人读） |
| `headCommit` | string | ❌ | 仅 `approve_merge`：确认的 commit（40 位 SHA）—— 必须与被复核那一轮的现场 HEAD 一致，不一致 = `approval_stale` 拒 |
| `additionalAttempts` | number | ❌ | 仅 `continue` / `rework`：追加轮次（正安全整数） |
| `additionalOutputEvents` | number | ❌ | 仅 `continue` / `rework`：追加输出事件预算（正安全整数） |
| `additionalCostUnits` | number | ❌ | 仅 `continue` / `rework`：追加成本预算（正安全整数） |

**成功 data 示例**（`approve_merge` 收尾；`continue` / `rework` 回执带下一轮的 `attempt` / `status='running'`，`abort` 回 `status='halted'`）：

{
  "ok": true,
  "data": {
    "task_id": "task_eval",
    "loop_id": "eval_wsp_1",
    "status": "completed",
    "attempt": 3,
    "max_attempts": 3,
    "decision": "approve_merge",
    "driver_id": "copilot-a",
    "confirmations": [{ "decision": "approve_merge", "driver_id": "copilot-a", "reason": "merge_confirmation", "head_commit": "7f3e…" }]
  }
}
```

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/eval.ts`；守门与裁决的语义全部在服务 `EvalOptimizeLoopService`（`src/app/services/eval-optimize-loop.ts` 的 `applyDriverDecision` / `decideForTask`）—— MCP 工具与 HTTP 确认口是同一落点的两个入口；工具直调单测 `src/stratix-gateway/mcp/__tests__/eval-confirm.test.ts`，服务级四决策两拒绝直测 `src/app/__tests__/eval-confirm-service.test.ts`（approve_merge 用真 git worktree + 真 diffReader 验 headCommit 绑定）。**写面**：`readOnly=false`、经 `decideForTask` 改自循环状态（确认记录入账）。

### 2.62 `stratix_task_discard_delivery`（v1.62 新增；task_1798853564347_31 增补跨副本 instanceId）

> **排序位**：第 10 位（排序位 3.5，紧跟 `stratix_unmerged_deliveries`，task 域写面）。
> **新增工具**（task_1797304699299_13）：**交付废弃的受控标记口** —— 把一条**已完成但还没并回基线**的交付宣告作废（写一行废弃账本 + 一行审计），并让后续续 WIP 派单预检不再把这份交付留下的未提交改动算成越界触点。
> **跨副本增补**（task_1798853564347_31）：选填 `instanceId` 可直接清理目标副本的交付，无需切换 UI 活跃副本。缺省不传仍是当前活跃副本旧语义；显式传值时任务定位、driver 鉴权、账本/审计与回执都指向同一目标副本，全程不调用 `project.enter` / `project.exit`，不改 `activeInstanceId` 或世界快照。

**description**

> 把一条已完成、尚未并回基线的任务交付宣告作废（废弃标记）：写一行废弃账本 + 一行审计（谁、什么时候、哪条任务、为什么），并让后续续 WIP 派单预检不再把这份交付留下的未提交改动算成越界触点。
> **何时用**：探针单 / 半成品 / 与主线冲突的方案交付完却没并回，且它压着的改动正挡着下一单派单（续 WIP 预检判 `wip_touched_outside_allowed`）—— 先宣告作废，下一单才派得出去。
> **何时不用**：交付没问题只是还没并回（照常并回）；已并回的没有可废弃的东西（本工具拒收）；只是想知道哪些交付悬着没并回 —— 用 `stratix_unmerged_deliveries`（只读清单）。
> **边界**：只作废「交付」这一层 —— **不改任务相位、不合并、不推送、不删工作区也不删分支**（那些是并回收尾面的事）。判据是「这条交付现在还没并回基线」；判不了（探针缺席 / 提交不可达）时按「未判成已并回」处理，并在回执里如实标 `verdict=unknown`（不猜结论）。缺省调用仍只认当前活跃副本；显式 `instanceId` 指向另一副本时可跨副本清理，但错副本、未知副本或任务实际属于另一副本仍按 `task_not_found` 拒。
> **入参**：`taskId`（必填）、`reason`（必填，≤500 码点，**逐字落审计**）与 `instanceId`（选填，交付所属目标副本；下划线 `instance_id` 由 §2.0.1 拼写归一层收下）。顶层 `additionalProperties: false` —— 未知字段在 schema 门就被拒（先于必填检查）。
> **幂等**：重复标记同一条任务是**幂等的** —— 回执 `status=already_discarded` / `changed=false`，**历史标记不改**（时刻 / 归属 / 理由都留第一次那一份），审计**另记一行** `outcome=already_discarded`（追得到谁又标了一次）。
> **鉴权**：与 `stratix_task_assign` 同一把尺 —— 行使身份必须是目标副本的活跃 driver，否则 `driver_not_active`（不可重试）。显式 `instanceId` 不会让 sandbox 身份放行 world，也不能绕过目标副本的 `driver_not_active`。**身份取「driver 入参 → 端点的缺省 driver」**（都没给按公共端点 external:mcp / 副驾端点 ui-copilot 算），**审计行的 actor 与废弃账本的 `by` 都是过鉴权的那个身份**。
> **driver 入参（可选 · v1.72 补 · task_1797399499333_14）**：`driver`（string，1..100 码点）—— 行使身份。端点缺省身份是**端点属性**、不是调用方属性：公共端点被外部 agent（父会话）复用时它不是项目的活跃 driver ⇒ 真实调用方被挡死（2026-12-16 真机事故）。给了就按它判，不给就回落端点缺省身份。**形状不合规当场 `invalid_arguments`**（不静默回落成端点身份）。
> **错误**：`driver_not_active`（行使身份不是目标副本的活跃 driver，不可重试）/ `task_not_found`（没有这条任务、它没有已完成的交付，或交付不属于指定副本）/ `illegal_transition`（这条任务还没跑完，或它的交付已并回基线 —— 没有可废弃的东西）/ `invalid_arguments`（参数形状不对：taskId / reason 缺失或 reason 超长、`driver` 形状不合规，或 `instanceId` 为空）/ `internal_error`（本进程没有 dataDir / 任务结果读口 / 血统探针，或写账本记审计失败）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": {
      "type": "string", "minLength": 1,
      "description": "要废弃的交付的任务号（stratix_unmerged_deliveries 清单里的 taskId）。"
    },
    "reason": {
      "type": "string", "minLength": 1, "maxLength": 500,
      "description": "废弃理由（必填；逐字落审计账本；上限 500 码点）。"
    },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。" },
    "instanceId": { "type": "string", "minLength": 1, "description": "交付所属的目标副本 id（选填）；缺省保持当前活跃副本旧行为。显式传值时按该副本定位任务并核其活跃 driver，不切换 UI 副本。" }
  },
  "required": ["taskId", "reason"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1797..._3",
  "status": "discarded",
  "changed": true,
  "verdict": "unmerged",
  "reason": "探针单，结论作废",
  "by": "xunji",
  "at": 1765432100000,
  "ledger_file": "delivery-discards.json",
  "audit_file": "delivery-discards-audit.jsonl",
  "poll": { "tool": "stratix_unmerged_deliveries", "args": { "instanceId": "project-a" } } } }
```

`status` = `discarded`（本次真标记了）/ `already_discarded`（之前已标记，幂等，历史不改）；`changed` 同步报本次有没有改写标记；`verdict` = `unmerged`（判成未并回）/ `unknown`（判不了，如实标，不冒充结论）；`poll` 给出**查法**（回 `stratix_unmerged_deliveries` 读那条交付的当前状态）。

显式 `instanceId` 调用时，成功与幂等回执都带 `instance_id=<目标副本>`，对应账本记录和审计行也带同一 `instance_id`；缺省调用不新增这些键。原始 ToolSpec 的 `poll.args.instance_id` 同样指向目标副本；注册面按 §2.0.1 的下一跳入参投影规则显示为 `poll.args.instanceId`，两种拼写都可用于下一次调用。

**落盘（两份文件，有界）**：

| 文件（`<dataDir>` 下） | 作用 | 有界口径 |
|---|---|---|
| `delivery-discards.json` | **权威集合**：`{version, savedAt, discards:{taskId:{taskId,at,by,reason}}}` | ≤256 条；超了按标记时刻淘汰最旧的 |
| `delivery-discards-audit.jsonl` | **append-only 审计**：一行一次标记动作 `{at,actor,taskId,reason,outcome}` | ≤500 行；超了整档重写只留最近若干行 |

为什么两份：废弃标记是**收尾治理决定**（谁宣告作废、为什么），与交付产物 `delivery.json` 生命周期不同（产物一次写完，治理决定可追加）—— 混在一份文件里会让「产物」被「决定」改写。集合与审计又必须分开：审计要滚动（历史可追但有界），集合要稳（读口与预检都问它）—— 审计滚掉不该把「现在还废弃着」的判定一起滚掉。

落盘纪律：集合**原子替换**（同目录临时文件 `wx` + `rename`），审计**纯追加**（常态 O(1) 写，触发上限才整档重写）；**先写账本再记审计，审计记不上 ⇒ 账本退回原样并抛错**（记不上审计就不算落过账）。读口 fail-open（账本坏了按空集继续 + 如实报 `degraded`），写面**不** fail-open（坏账本整体拒写，不许拿空账本覆盖坏数据）。

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/governance.ts` 的 `deliveryDiscardTool`；判据 = `McpHost.taskResults.get`（任务结果信封）+ `McpHost.deliveryLineage`（血统探针，与 `stratix_unmerged_deliveries` **同一份**并回判定 —— 同一件事不许有两个口径）；归属闸 = `authorizeDriver`（与 `stratix_task_assign` / `stratix_dispatch_policy_set` **同一个判定函数**；显式副本通过只读目标副本上下文鉴权，不改 live store）；落盘 = `McpHost.dataDir` 下的两个文件（**不走状态机**、不进 `WorldState`、不进 SQLite，同 §2.57 合成记录那一类文件面写工具）。**写面**：`readOnly=false`。

**读口同步**：`stratix_unmerged_deliveries`（仍是只读工具，分类未变）每个条目多一个**状态位** `discarded: boolean`，废弃了的条目另带 `discard: {by, at, reason}` —— **废弃了也照列**（悄悄从清单里除名就是「冒充消失」）；总数 `discarded_count` 与账本状态 `discard_ledger_state`（`ok` / `missing` / `degraded` / `unavailable`）一并如实报出。

---

### 2.63 `stratix_task_events`（v1.64 新增）

> **排序位**：3.45（task 域只读面，插在 `stratix_unmerged_deliveries` 与 `stratix_task_discard_delivery` 之间）。
> **新增工具**（task_1797332795253_52）：**终态事件非阻塞清单** —— completed / failed / cancelled 三种终态的信封摘要按结束时刻降序翻页，立即返回、绝不等待（等单是 `stratix_task_wait` 的活）。

**description**

> completed / failed / cancelled 三种终态的信封摘要按结束时刻降序翻页，立即返回、绝不等待 —— 编排器要「现在有哪些单子收尾了」时用它，不要挂住等下一单。
> **何时用**：编排循环每轮开头扫一次收尾面（谁完成了 / 谁失败了），决定推进还是升级；**何时不用**：等某一条特定任务出结果（那是 `stratix_task_wait` 的活），或在办任务的进度（那是 `stratix_task_list view=active` 的活）。
> **怎么用**：可选 `taskIds` 过滤（给了就只回这些 id 里有终态的，顺序仍按结束时刻降序，全都不在终态就是空页）；可选 `instance` 切副本（缺省 = 本端点服务的那本）；`next_cursor` 非空时原样传回继续翻页。
>
> **taskIds 直读面（task_1798171189942_1 · R1 修复）**：给 `taskIds` 时**不再走全表扫描后置过滤**（旧实现游标早已越过的任务恒查不到）—— 对每个 id 直调任务结果读口的单条读口（`taskResults.get`）读终态信封：只保留 `status ∈ completed / failed / cancelled` 的信封；条目投影与扫描路**同一份函数**（两路口径不许漂）；按 `ended_at` 降序排、`limit` 截断；**`next_cursor` 恒 `null`（直读面无翻页，命中即返回）**；全都不在终态就是空页，且**不再回扫**。`taskIds` 上限 100 个（复用 limit 上限），超出报 `invalid_arguments`（直读面按 id 逐条读，不设上限会无界放大）。
>
> **cursor 与 taskIds 互斥**：同时给出 ⇒ `invalid_arguments`（直读面不翻页 —— 游标语义只属于无过滤的扫描面）。
>
> **debug 诊断面（可选）**：`debug: true` 时回执多一个 `debug` 键 —— `mode`（`direct` 直读面｜`scan` 扫描面）、`wanted`（过滤键实际取值，无过滤时空数组）、`hit_count`（命中条数）；扫描路另带 `scan_views`（done / failed 两个服务视图当前是否还有活游标）。`debug` 缺省或 `false` 时**整个键不存在**（回执既有键集逐字不变）。
> **边界**：只读 —— 不改相位、不回执、不触发收尾链；条目是信封的收尾面投影（taskId / 状态 / 失败码 / reason / 起止时刻 / workspace 摘要），完整结果仍走 `stratix_task_result` 单条读口。
> **错误**：`invalid_arguments`（limit 越界 / cursor 无效或与过滤条件不匹配）/ `internal_error`（本进程没有任务结果读口 —— stdio 等宿主）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskIds": { "type": "array", "items": { "type": "string", "minLength": 1 }, "maxItems": 100,
      "description": "可选：只看这些任务 id 里有终态的（其余忽略；不给 = 全部终态任务）" },
    "instance": { "type": "string", "description": "可选：切到指定项目实例读（缺省 = 本端点服务的那本副本）" },
    "cursor": { "type": "string", "description": "翻页游标（上一页回执里的 next_cursor 原样传回；与 taskIds 互斥 —— 同给回 invalid_arguments）" },
    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 50 },
    "debug": { "type": "boolean", "description": "可选：诊断开关 —— true 时回执多一个 debug 键（mode / wanted / hit_count；扫描路另带 scan_views），缺省或 false 时整个键不存在" }
  },
  "required": []
}
```

**返回（成功）**

{ "ok": true, "data": {
  "events": [ { "task_id": "task_1797..._7", "status": "failed", "failure_code": "model_error",
    "reason": "模型通道超时", "title": "修 typecheck", "ended_at": 1765432100000,
    "workspace": { "path": "…", "branch": "…", "baseCommit": "…", "headCommit": "…", "wipCommit": null } } ],
  "next_cursor": null,
  "read_scope": { "instance": "wsp_main", "reachable": true } } }
```

`next_cursor` 非空 = 还有下一页（原样传回 `cursor` 续读；**带 taskIds 时恒为 null** —— 直读面无翻页）；游标跨终态统一 `[ended_at, taskId]` keyset（**自编**，不透传服务的单视图游标）。`read_scope.reachable=false` = 本宿主没有任务结果读口（工具已在此前如实报 `internal_error`，这个键只在可达时出现为 true）。服务侧视图游标在模块内续着（进程内状态）—— 两个视图都耗尽 ⇒ `next_cursor=null`；不带 cursor 重新调用会起新一轮扫（新收尾的任务从新一轮可见）。

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/orchestration.ts` 的 `taskEventsTool`；无过滤读口 = `McpHost.taskResults.list`（done / failed 两视图各按服务 keyset 翻页，按 `[endedAt, taskId]` 全局降序归并）；**taskIds 直读读口 = `McpHost.taskResults.get`**（逐 id 直读终态信封，只**调用**既有端口、不改服务）；无落盘、无状态机迁移，**纯读**（`readOnly=true`）。

### 2.64 `stratix_delivery_merge`（v1.64 新增）

> **排序位**：3.55（task 域写面，插在 `stratix_task_discard_delivery` 与 `stratix_task_cancel` 之间）。
> **新增工具**（task_1797332795253_52）：**交付并回动作口** —— 把一条已完成任务的交付分支并回基线（git merge --no-ff）；门禁只读信封证据不重跑，合并失败现场保留、绝不回退也不重试。

**description**

> 把一条已交付任务的分支并回基线（git merge --no-ff）：先核对信封里的 G2 门禁证据（status=passed 且 verification 有 exitCode=0 的记录），过了才真正动手 —— 证据不足就拒收，绝不并没验过的交付。
> **何时用**：任务 completed、交付门禁已过、要把成果收进主线时（编排链的收尾步）；**何时不用**：任务还在跑或刚失败（先 `stratix_task_result` 看证据）、门禁证据缺失或未过（那是 `illegal_transition`，要先补验）、或只是想看并没并回（用 `stratix_unmerged_deliveries` 只读清单）。
> **怎么用**：taskId 必填；working tree 不干净（有未提交改动）会回 `status=dirty_tree` 拒收 —— 先处理现场再来；已并回回 `status=already_merged`（幂等回执，动作不重发）。
> **边界**：只在 working tree 干净时动手 —— 绝不 stash / checkout / reset 别人的现场；不 push、不改引用、不重写历史；合并失败的现场（冲突 / 未合并路径）原样保留，错误信封带 detail + scene（现场目录），人工接手后重试；同一时刻只放一个合并进仓（进程内串行化）。
> **鉴权**：与 `stratix_task_assign` 同一把尺 —— 行使身份必须是本项目的活跃 driver，否则 `driver_not_active`（不可重试）；任务信封不在当前副本作用域按 `task_not_found` 拒收。**身份取「driver 入参 → 端点的缺省 driver」**（都没给按公共端点 external:mcp / 副驾端点 ui-copilot 算），**审计行的 actor 就是过鉴权的那个身份**。
> **driver 入参（可选 · v1.72 补 · task_1797399499333_14）**：`driver`（string，1..100 码点）—— 行使身份。端点缺省身份是**端点属性**、不是调用方属性：公共端点被外部 agent（父会话）复用时它不是项目的活跃 driver ⇒ 真实调用方被挡死（2026-12-16 真机事故）。给了就按它判，不给就回落端点缺省身份。**形状不合规当场 `invalid_arguments`**（不静默回落成端点身份）。
> **failed 交付的原生并回通道（v1.88 补 · @since task_1797854573942_16）**：任务已 failed 但这次失败**留下了交付快照**（工作区分支长出过提交）⇒ 交付是可以并回基线的（典型形态：门禁全绿后死在「写交付报告」步，真机 m35）—— 传 `merge_failed=true`，本产品直接把交付并回基线并记台账，**取代**「父会话手工 git merge + rescue=true 补台账」两步绕路，回执带 `source=failed_merged`。资格门三道缺一不可：① **快照成形**（信封 `workspace.headCommit ≠ baseCommit`）；② **门禁证据不是红的**（信封里有 `g2` / `postMortem` 段且 `status ≠ 'passed'` ⇒ 拒；**没有**门禁段 ⇒ **放行**，由父会话用 `merge_failed=true` 这一显式动作裁决 —— failed 任务多半死在交付复核之前，压根没有机器可核的门禁段，真机 m35 就是这一形态：worker 自跑门禁全绿但信封里没有 `g2` 段；这与 completed 主路那把「必须有绿证据」的尺**故意不同**）；③ **失败分类码不是门禁红 / 人为否决**（`verification_failed` / `write_scope_violation` / `delivery_evidence_incomplete` / `size_limit_exceeded` / `proxy_rejected` / `aborted`）。任一不满足即拒（`illegal_transition`）—— **被门禁判死**的失败交付绝不进主线（但「没验过」不拒）。**`rescue=true` 的既有窄门（只补台账、绝不跑 git）逐字不变**：不传 `merge_failed` 时 failed 交付的拒收文案与错误码照旧。
> **假红裁决通道（v1.115 补 · @since task_1798569526236_40 · R2）**：资格门把 `verification_failed` 列入显式拒绝（道 ③ 的失败码名单 + 道 ② 的红证据），而**验收命令自身的缺陷**也会产出同一个码 —— 实证 task_1798565207495_26：验收命令 `test -n "$(git status --porcelain docs/ reports/)"` 只看未提交改动，worker 按合同提交后恒空 ⇒ `verification_failed` 假红；交付内容完整（父会话 diff 抽查通过）却被窄门照拒，只剩整轮 R2 零内容重交付。⇒ 只带 `review_override=true` + `review_evidence`（对象：`reviewer` 复核人 / `sampled_scope` 抽查范围 / `reason` 理由；三字段 trim 后非空、各 ≤500 码点、不许表外键）**直调强行并回并留痕**（failed 交付快照成形 ⇒ 走正门默认档，资格门 ②③ 由 override 强开）。**开门范围只有 verification_failed 形态那一支**：道 ③ 的任务失败码必须是 `verification_failed`（`write_scope_violation` / `delivery_evidence_incomplete` / `size_limit_exceeded` / `proxy_rejected` / `aborted` 等其余码一律不放宽），道 ② 的红证据自己标的 `failureCode` 也必须是 `verification_failed`；道 ①（快照成形）与落盘侧全部守卫（dirty tree / detached / docs 路由 / 幂等门）不因它放宽。**不给 override 时行为逐字不变**（照拒、错误信息不变）；给了但不适用 ⇒ 照拒（错误正文与不给时相同，`details.review_override.applied=false` + 不适用原因）。**留痕三处**：回执多一个 `review_override` 键（来源 / 复核人 / 抽查范围 / 理由 / 被强开的失败码）、台账行多一个 `reviewOverride` 附加键、任务挂了编组时自动记一条 `mission.checkpoint`（并回提交 + 复核证据）；任务保持 `failed`（`failed_is_truth`，completed/failed 状态机不动）。**互斥照 supersede 先例**：`review_override` 与 `rescue=true` / `merge_failed=true` / `supersede=true` 同给 ⇒ `invalid_arguments`（零副作用拒收）；`review_evidence` 不能单独给（同样 `invalid_arguments`）；`dry_run` 预检不消费 override（它如实报红证据）；两道门本来就放行时 override **不被消费、不留痕**（留痕只记「真的开了门」的事实）。
> **错误**：`driver_not_active` / `task_not_found`（没有这条任务，或它不在当前副本作用域）/ `illegal_transition`（任务没跑完 / 门禁证据不足 / 信封缺 workspace / 合并失败 —— 现场保留）/ `invalid_arguments`（taskId 缺失 / override 形状不合规或与 rescue / merge_failed / supersede 同给）/ `internal_error`（本进程没有合并端口或任务结果读口）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "taskId": { "type": "string", "minLength": 1,
      "description": "要并回的交付的任务号（stratix_unmerged_deliveries 清单里的 taskId）" },
    "instance": { "type": "string", "description": "可选：切到指定项目实例的作用域（缺省 = 本端点服务的那本副本）" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。" },
    "mergeFailed": { "type": "boolean", "default": false, "description": "可选：true = failed 交付的原生并回（这次失败留下了交付快照 ⇒ 直接并回基线并记台账；没快照 / 门禁判死（门禁证据是红的）/ 失败码被门禁或人工否决一律拒；没有门禁证据 ⇒ 由你这次显式调用裁决）。缺省 false = 既有主路（completed 交付并回），failed 交付照旧拒收。" },
    "reviewOverride": { "type": "boolean", "default": false, "description": "可选：true = 假红裁决通道（资格门因 verification_failed 拒收、父会话复核 diff 确认是验收命令自身缺陷 ⇒ 强开并回并留痕；只开 verification_failed 形态，快照成形与落盘侧守卫不放宽）。与 mergeFailed / rescue / supersede 互斥（同给 invalid_arguments）；必须与 reviewEvidence 同给。缺省 false = 行为逐字不变。" },
    "reviewEvidence": { "type": "object", "description": "复核裁决证据（reviewOverride=true 时必给）：reviewer 复核人 / sampledScope 抽查范围 / reason 理由，三字段 trim 后非空、各 ≤500 码点、不许表外键。" }
  },
  "required": ["taskId"]
}
```

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_1797..._7", "status": "merged", "branch": "autopilot/task-…",
  "base_commit": "abc1234", "merge_commit": "def5678", "detail": null, "scene": null,
  "audit_file": "delivery-merges-audit.jsonl",
  "poll": { "tool": "stratix_task_result", "args": { "taskId": "task_1797..._7" } } } }
```

failed 原生并回（`mergeFailed=true`）的回执形状与上面**逐字同款**，只多两个键：
`"source": "failed_merged"`（回执来源标记；completed 主路不带 `source` 键）与
`"poll": { "tool": "stratix_unmerged_deliveries", "args": {} }`
（并回后的下一步是「确认它已从未并回清单里排除」，不是再读一次任务结果）。

假红裁决通道（只带 `review_override=true` + `review_evidence` 直调）的回执形状与
failed 正门默认档（`source=delivered-from-failed`）**逐字同款**，只多一个键：

{ "ok": true, "data": {
  "task_id": "task_1798..._26", "status": "merged", "branch": "stratix/task_1798..._26",
  "base_commit": "abc1234", "merge_commit": "def5678", "detail": null, "scene": null,
  "source": "delivered-from-failed",
  "review_override": { "source": "review_override",
    "reviewer": "寻迹（父会话）", "sampled_scope": "docs/ 与 reports/ 全部增量 diff",
    "reason": "验收命令 test -n \"$(git status --porcelain docs/ reports/)\" 在 worker 提交后恒空 —— 假红",
    "override_failure_code": "verification_failed" },
  "audit_file": "delivery-merges-audit.jsonl",
  "poll": { "tool": "stratix_unmerged_deliveries", "args": {} } } }
```

最小调用（方言归一后 wire 上就是这两个 snake 键）：

```
stratix_delivery_merge { "taskId": "task_1798..._26",
  "reviewOverride": true,
  "reviewEvidence": { "reviewer": "寻迹（父会话）", "sampledScope": "docs/ 与 reports/ 全部增量 diff",
                      "reason": "验收命令提交后恒空 —— 假红" } }
```

`status` = `merged`（真合并了）/ `already_merged`（已在基线里，幂等回执）/ `dirty_tree`（工作区不干净，拒收不动手）。合并失败的**错误信封**：`illegal_transition` + `details.taskId` / `branch` / `base_commit` / `scene`（现场目录）—— 现场只保留不清洗（绝不自动 reset / stash / checkout），人工接手后重试。

> **detached 场景行为（v1.95 补 · @since task_1798154863587_1）**：发版部署把项目根置于游离头（detached HEAD）是有意行为。主根 detached 时，**已并回的交付照回 `already_merged` 幂等回执**（merge-base 祖先 / 同树两个探针与主正路同一把尺，零副作用零引用变化，先问幂等再拒）—— 门零不再拦在幂等门前面（2026-12-25 06:4x 实证：completed 交付在门零被拒、幂等门走不到 ⇒ 收割死锁，父会话被迫做三步引用手术）。**真未并回才拒收**（游离头上不产没有引用指向的孤儿合并提交），死因在 detached at <sha> 之外**必须含回落根变量名 `STRATIX_DELIVERY_MERGE_DEV_CHECKOUT` 与一行修复线索**（设为开发检出路径并重启服务走回落正门，或将交付人工并回基线）。
>
> **回落根语义（@since task_1797783090699_42 · task_1798154863587_1 补文档）**：环境变量 `STRATIX_DELIVERY_MERGE_DEV_CHECKOUT` 指向主仓的开发检出（同一仓 `git worktree add` 出的检出，HEAD 在分支上）——主根 detached 且真未并回时，合并改在这个检出里执行（同一套守卫 + 同一套 no-ff 合并流），回执 `scene` 写实际合并根。**没配（空白归一为没配）⇒ 不猜旁门**：已并回走幂等（见上），真未并回按上面拒收信封报「回落根未配置」；配了但回落检出不在分支上 / 判不了 ⇒ 照 failed 落，死因写明回落检出的毛病。

**门禁证据（只读信封，不重跑）**：信封有 `g2` 段 ⇒ `g2.status='passed'` 且 `g2.verification` 至少一条 `exitCode=0`；没有 g2 的老信封 ⇒ 回落 `verification.exitCode===0`；证据不足 = `illegal_transition`（不重新跑门禁 —— 门禁是执行环的职责，本工具只读它的结论）。

> **强开只在工具层（v1.115 补）**：`review_override` 的资格门强开（②③ 两道因 `verification_failed` 拒收那一支）全部发生在**工具层**（orchestration.ts 的 handler）；落盘侧合并端口对 override **一条守卫都不放宽**（dirty / detached / docs 路由 / 幂等门照旧）、合并动作与提交说明一字不变，只在真跑 `git merge` 的那一刻留一行进程日志。留痕三处（回执键 / 台账 `reviewOverride` 附加键 / mission checkpoint）全归工具层。

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/orchestration.ts` 的 `deliveryMergeTool`；执行面 = `McpHost.mergeDelivery`（生产实现 `createDeliveryMergeNode({ cwd: () => booted.resolveDispatchRoot(), fallbackCwd: () => booted.resolveDeliveryMergeDevCheckout() })`，组合根接线，公共端点与副驾端点同一实例；串行化归工具层的进程内 promise 链）；审计 = `<dataDir>/delivery-merges-audit.jsonl`（≤500 行滚动，append-only，先动作后审计 —— git 动作回退不了，审计缺记只告警不拦）。**写面**：`readOnly=false`。

### 2.65 `stratix_release_deploy`（v1.64 新增）

> **排序位**：33（release 域新开，位次排在 vision / eval 之后）。
> **新增工具**（task_1797332795253_52）：**发版动作口** —— 重启通道（读显式登记的 pid 文件，自己的 pid 永不杀）→ health.commit 固定预算核对 → 结构化回执；核对失败现场保留、绝不自动回滚。

**description**

> 把当前运行中的实例推成一次「发版」：重启通道（读显式注册的 pid 登记文件；**自己的 pid 永不杀** —— 重启自己不可能）→ health.commit 固定预算核对 → 结构化回执；核对失败现场保留、绝不自动回滚。
> **何时用**：编排链的终步 —— 任务交付都并回了，要把运行中的实例切到新提交上并留下核对回执；**何时不用**：只想看现在跑的是哪个提交（GET /api/health 就有，不用发版）、或没把握这次改动能健康起得来（先在别处验证）。
> **怎么用**：expectedCommit 可选（给了就必须核对上才算 deployed；不给 = 核对可达性）；instance 可选（缺省 = 本实例；**别的实例本原语不覆盖**）。健康实例只回 `status=verify_only`（幂等：健康实例绝不杀；要真重启先在进程管理器里停掉它）。
> **边界**：重启通道只走显式注册的 pid 登记文件（scripts/dev.mjs 的 dev-processes.json）；health 不可达且没有登记文件就如实报 failed（绝不自作主张 SIGKILL 别的进程或猜 pid）；SIGTERM 是唯一信号（预算内没退完就如实报，不升级信号）；pid 登记文件属于别的仓根也不动；health 轮询固定预算（缺省 10s/500ms）。
> **鉴权**：与 `stratix_task_assign` 同一把尺 —— 行使身份必须是本项目的活跃 driver，否则 `driver_not_active`（不可重试）。**身份取「driver 入参 → 端点的缺省 driver」**（都没给按公共端点 external:mcp / 副驾端点 ui-copilot 算），**审计行的 actor 就是过鉴权的那个身份**。
> **driver 入参（可选 · v1.72 补 · task_1797399499333_14）**：`driver`（string，1..100 码点）—— 行使身份。端点缺省身份是**端点属性**、不是调用方属性：公共端点被外部 agent（父会话）复用时它不是项目的活跃 driver ⇒ 真实调用方被挡死（2026-12-16 真机事故）。给了就按它判，不给就回落端点缺省身份。**形状不合规当场 `invalid_arguments`**（不静默回落成端点身份）。
> **错误**：`driver_not_active` / `illegal_transition`（instance 不是本端点服务的副本 —— 本原语不跨实例动手）/ `internal_error`（通道缺席 / health 不可达 / commit 核对不一致 —— 回执 details 带 restarted / observed_commit）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "instance": { "type": "string", "description": "可选：目标实例 id（缺省 = 本实例；别的实例本原语不覆盖）" },
    "expectedCommit": { "type": "string", "description": "可选：期望的运行中提交（40 位或短 SHA；给了就必须核对上）" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。" }
  },
  "required": []
}
```

**返回（成功）**

{ "ok": true, "data": {
  "status": "deployed", "restarted": true, "observed_commit": "def5678",
  "commit_matched": true, "elapsed_ms": 3210, "detail": null,
  "audit_file": "release-deploys-audit.jsonl" } }
```

`status` = `deployed`（重启 + 核对通过）/ `verify_only`（实例本来就健康 —— 幂等，通道不重发）/ 失败走**错误信封** `internal_error` + `retryable:false` + `details.restarted` / `observed_commit` / `expectedCommit` / `detail`（现场保留，绝不自动回滚；人工核对后重试或用进程管理器重启）。

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/orchestration.ts` 的 `releaseDeployTool`；执行面 = `McpHost.releaseDeploy`（生产实现 `createReleaseDeployNode({ ownPid: process.pid })`，pid 登记文件走缺省 XDG state 口径 —— 与 scripts/runtime-paths.mjs 的 `stateDir` 同一份 dev-processes.json）；审计 = `<dataDir>/release-deploys-audit.jsonl`（≤500 行滚动，先动作后审计，审计缺记只告警不拦）。**写面**：`readOnly=false`。

### 2.66 `stratix_escalate_report`（v1.64 新增）

> **排序位**：34（escalate 域新开，位次排在末尾）。
> **新增工具**（task_1797332795253_52）：**升级上报受控投递** —— 编排循环判出「要升级」的事件时，按 level 投递并留痕；分级**规则**不在本工具里（属于编排策略，调用方自己判）。

**description**

> 把一条编排事件按 level 投递出去并留痕：level=copilot 走副驾事件档案的追加口（copilot-events.jsonl 同一面，事件包 append 是 fire-and-forget），level=human 落人类通道台账（escalations.jsonl + escalations/human/ 落点文件）；回执带台账 / 审计文件名与落点，可追溯。
> **何时用**：编排循环里判出「要升级」的事件（任务反复失败 / 门禁不过 / 发版核对不一致 / 依赖死锁）；**何时不用**：日常进度汇报（那是事件档案自己的事，不走这个口）—— 分级**规则**不在本工具里，它属于编排策略（调用方自己判）。
> **怎么用**：event 必填（机器可读的短标识，如 verification_loop_failed）；level 必填（copilot / human）；taskId 可选（升级归属的任务号）；context 可选（面向人的一句话死因，≤500 码点，逐字落台账）。
> **边界**：只做**投递动作与留痕** —— 不做重试策略、不做分级规则、不阻塞调用方（投递失败如实报 internal_error，账本回退，不静默吞掉）。
> **鉴权**：与 `stratix_task_assign` 同一把尺 —— 行使身份必须是本项目的活跃 driver，否则 `driver_not_active`（不可重试）。**身份取「driver 入参 → 端点的缺省 driver」**（都没给按公共端点 external:mcp / 副驾端点 ui-copilot 算），**审计行的 actor 就是过鉴权的那个身份**。
> **driver 入参（可选 · v1.72 补 · task_1797399499333_14）**：`driver`（string，1..100 码点）—— 行使身份。端点缺省身份是**端点属性**、不是调用方属性：公共端点被外部 agent（父会话）复用时它不是项目的活跃 driver ⇒ 真实调用方被挡死（2026-12-16 真机事故）。给了就按它判，不给就回落端点缺省身份。**形状不合规当场 `invalid_arguments`**（不静默回落成端点身份）。
> **错误**：`driver_not_active` / `invalid_arguments`（event / level 缺失或形状不对 / context 超长）/ `internal_error`（本进程没有落盘目录，或写台账 / 审计失败 —— 账本已回退）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "event": { "type": "string", "minLength": 1, "maxLength": 120,
      "description": "机器可读的事件短标识（如 verification_loop_failed）" },
    "level": { "type": "string", "enum": ["copilot", "human"],
      "description": "投递通道：copilot = 副驾事件档案；human = 人类通道台账 + 落点文件" },
    "taskId": { "type": "string", "description": "可选：升级归属的任务号" },
    "context": { "type": "string", "maxLength": 500,
      "description": "可选：面向人的一句话死因（≤500 码点，逐字落台账）" },
    "driver": { "type": "string", "minLength": 1, "maxLength": 100, "description": "项目活跃驱动者标识；缺省使用当前 MCP 端点身份（公共端点 external:mcp，副驾端点 ui-copilot）。" }
  },
  "required": ["event", "level"]
}
```

**返回（成功）**

{ "ok": true, "data": {
  "status": "delivered", "level": "human", "event": "verification_loop_failed",
  "task_id": "task_1797..._7", "delivered_to": "escalations/human/1765432100000-verification_loop_failed.jsonl",
  "escalation_file": "escalations.jsonl", "audit_file": "escalations-audit.jsonl",
  "at": 1765432100000, "by": "xunji" } }
```

`level=copilot` 时 `delivered_to=null`（事件包只记档案，扇出给副驾是档案口的既有语义）；`level=human` 时另落一份人类可读的落点文件（台账行同形状）。**落盘一致性**（discard 同款纪律）：台账先写、审计后记；审计记不上 ⇒ **账本回退**（刚追加那行撤掉，历史行不受影响）并抛 `internal_error` —— 投递没落账就不算投出去（不静默吞掉）；连失败审计都记不上时只靠进程日志。

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/orchestration.ts` 的 `escalateReportTool`；落盘 = `<dataDir>/escalations.jsonl`（台账，整档重写保尾 ≤500 行）+ `<dataDir>/escalations-audit.jsonl`（审计，≤500 行滚动）+ `escalations/human/<ts>-<event>.jsonl`（人类落点）；投递串行化归工具层的进程内 promise 链。**写面**：`readOnly=false`。

---

### 2.67 `stratix_project_register`（v1.65 新增）

> **排序位**：1.3（project 域新开，位次排在 `stratix_driver_claim` 之后、`stratix_task_assign` 之前）。
> **新增工具**（task_1797345040499_19）：**项目注册原语** —— 把一个本机 git 检出**纳管成一个项目**。

**description**

> 注册一个**项目**（Project）：把一个本机 git 检出纳管成受管项目，并绑定它的仓库检出路径（派单 worktree 的基址）。
> **何时用**：想把第二个仓库纳管进来时（此前只有宿主自身的仓库可用）；派单要落在别的仓库时先注册它。
> **何时不用**：改已注册项目的字段 —— 用 `stratix_project_update`；收起一个项目 —— 用 `stratix_project_archive`；查有哪些项目 —— 用 `stratix_project_list`。
> **边界**：一个服务进程可以管 N 个项目，注册一次即全局可见（不再需要「一项目一进程」）。注册校验三条：① 检出路径必须是 git 仓（不是就**零副作用拒收**）；② 检出路径不与其它已注册项目重叠（互为子目录即冲突，按**路径段**比而不是字符串前缀）；③ 项目 id 形状合法（小写字母/数字/`_`/`-`，1–64 位，字母或数字开头）。通过校验后写入项目注册表（原子写）并追加一条审计（append-only）。
> **副驾派活只报 projectId** —— 路径解析是系统的活，不需要（也不该）由调用方传原始路径。
> **错误**：`invalid_arguments`（id 形状 / 名字 / 检出不是 git 仓 / 路径重叠 / 项目已存在）/ `internal_error`（注册表落盘失败 / 本进程没有项目注册表）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "projectId": { "type": "string", "description": "项目 id（规范名）：小写字母 / 数字 / _ / -，字母或数字开头，1–64 位" },
    "name": { "type": "string", "description": "项目名（人看的，非空，≤120 字）" },
    "checkoutPath": { "type": "string", "description": "仓库检出路径（本机绝对路径；必须是 git 仓）" },
    "dataDir": { "type": "string", "description": "可选：项目数据目录（缺省 = <dataDir>/projects/<projectId>）" },
    "lanePolicy": { "type": "object", "description": "可选：车道策略（项目内并发与标签约束）",
      "properties": { "maxConcurrent": { "type": "integer" }, "labels": { "type": "array", "items": { "type": "string" } } },
      "additionalProperties": false },
    "typePack": { "type": "string", "description": "可选：类型包名（项目自带的任务类型集合）" },
    "defaultRoles": { "type": "array", "items": { "type": "string" }, "description": "可选：该项目的默认角色 id 列表" },
    "scopeToken": { "type": "string", "description": "可选：作用域令牌" }
  },
  "required": ["projectId", "name", "checkoutPath"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "registered": true,
  "project": { "project_id": "lra", "name": "长跑代理", "checkout_path": "/home/…/long-run-agent",
    "data_dir": null, "lane_policy": null, "type_pack": null, "default_roles": null,
    "status": "active", "created_at": "2026-12-15T00:00:00.000Z", "updated_at": "2026-12-15T00:00:00.000Z" } } }
```

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/project.ts` 的 `projectRegisterTool`；注册表落盘 = `<dataDir>/project-registry.json`（原子写，tmp + rename），审计 = `<dataDir>/project-registry-audit.jsonl`（append-only）；校验口径只有一份（在 app 层 `src/app/services/project-registry.ts`，工具层零 fs / 零子进程）。**写面**：`readOnly=false`。

### 2.68 `stratix_project_list`（v1.65 新增）

> **排序位**：1.4（project 域只读面）。
> **新增工具**（task_1797345040499_19）：**项目清单 + 项目维度聚合读口**。

**description**

> 列出**项目**（Project）清单：每个项目的 id、名字、仓库检出路径、状态。
> **何时用**：派单前确认目标项目 id；查某个仓库有没有被纳管；看项目是否被归档。
> **何时不用**：查项目里正在跑哪些任务 —— 用 `stratix_task_list`（带 `project` 过滤）；登记新项目 —— 用 `stratix_project_register`。
> **边界**：只读。缺省列全部项目（含已归档，`status` 字段区分）；给 `projectId` 则只列那一个（不存在 = 空数组，不编造）。检出路径是**本进程自己登记的**（不是用户输入的任意路径）。清单按 `projectId` 字典序稳定排序。
> **聚合读口**：`projects_tasks` 段是**按项目维度**的在办 / 就绪 / 终态计数 + 至多若干条在办摘要 —— 一次调用就能看清「每个项目各自在办多少」（两个项目同时派活时副驾靠这一段分辨）。读不到聚合面（宿主没接任务库读口）时该段为 `null`，**不拿空表冒充「都没有在办」**（`aggregate_readable=false`）。
> **迁移映射读口**：`legacy_id_map` 给出旧 id（迁移期的内部兼容别名）→ 项目 id 的一次性映射（`wsp_sandbox` → `stratix`；`wsp_demo` 已退役，见 `retired_legacy_ids`）—— 「旧 id 现在算哪个项目」有一份可查的答案。
> **错误**：`invalid_arguments`（`projectId` 形状非法的参数）/ `internal_error`（本进程没有项目注册表）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "projectId": { "type": "string", "description": "可选：只看这一个项目；不给 = 全部项目" },
    "scopeToken": { "type": "string", "description": "可选：作用域令牌" }
  },
  "required": [],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "projects": [ { "project_id": "stratix", "name": "Stratix 宿主", "checkout_path": "/home/…/stratix",
    "data_dir": null, "lane_policy": null, "type_pack": null, "default_roles": null,
    "status": "active", "created_at": "…", "updated_at": "…" } ],
  "total": 1, "total_registered": 1,
  "projects_tasks": [ { "project_id": "stratix", "instance_ids": ["wsp_sandbox"],
    "in_flight": 1, "ready": 0, "terminal": 2,
    "tasks": [ { "task_id": "task_…", "character_id": "ch-a", "status": "running", "title": "在办一条" } ] } ],
  "aggregate_readable": true,
  "legacy_id_map": { "wsp_sandbox": "stratix", "wsp_demo": "stratix" },
  "retired_legacy_ids": ["wsp_demo"] } }
```

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/project.ts` 的 `projectListTool`；注册表读口 = `<dataDir>/project-registry.json`；聚合读口 = `McpHost.taskResults.aggregate`（按实例分组 → 按项目归并，见 app 层 `src/app/services/project-aggregate.ts`，每项目摘要至多 5 条，回执体积有界）。**只读面**：`readOnly=true`。

### 2.69 `stratix_project_update`（v1.65 新增）

> **排序位**：1.5（project 域写面）。
> **新增工具**（task_1797345040499_19）：改已注册项目的字段。

**description**

> 更新一个已注册**项目**（Project）的字段：名字、检出路径、数据目录、车道策略、类型包、默认角色。
> **何时用**：项目搬了家（改检出路径）；要调项目内并发上限；改名。
> **何时不用**：登记新项目 —— 用 `stratix_project_register`；收起项目 —— 用 `stratix_project_archive`。
> **边界**：只改给了的字段（不给 = 不改）。改检出路径时**重跑注册校验**（新路径必须是 git 仓、不能与其它项目重叠）—— 校验不过**零副作用拒收**（注册表一个字都不改）。变更追加一条审计（append-only，含变更前后）。
> **错误**：`invalid_arguments`（项目未注册 / 字段形状非法 / 检出不是 git 仓 / 路径重叠）/ `internal_error`（注册表落盘失败）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "projectId": { "type": "string", "description": "要更新的项目 id" },
    "name": { "type": "string", "description": "可选：新名字（非空，≤120 字）" },
    "checkoutPath": { "type": "string", "description": "可选：新的仓库检出路径（必须是 git 仓；重跑重叠校验）" },
    "dataDir": { "type": "string", "description": "可选：新的项目数据目录" },
    "lanePolicy": { "type": "object", "description": "可选：车道策略",
      "properties": { "maxConcurrent": { "type": "integer" }, "labels": { "type": "array", "items": { "type": "string" } } },
      "additionalProperties": false },
    "typePack": { "type": "string", "description": "可选：新的类型包名" },
    "defaultRoles": { "type": "array", "items": { "type": "string" }, "description": "可选：新的默认角色 id 列表" },
    "scopeToken": { "type": "string", "description": "可选：作用域令牌" }
  },
  "required": ["projectId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": { "updated": true, "project": { "project_id": "lra", "name": "长跑代理", "…": "…" } } }
```

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/project.ts` 的 `projectUpdateTool`；落盘与审计同 §2.67。**写面**：`readOnly=false`。

### 2.70 `stratix_project_archive`（v1.65 新增）

> **排序位**：1.6（project 域写面）。
> **新增工具**（task_1797345040499_19）：收起 / 恢复一个项目（**不删数据**）。

**description**

> 归档 / 取消归档一个**项目**（Project）。
> **何时用**：项目暂时不用了（收起）；之后要用再取消归档。
> **何时不用**：删项目 —— 本工具**不删数据**（归档只是收起，任务 / 账本 / 工作区都留着）；改项目字段 —— 用 `stratix_project_update`。
> **边界**：只切换状态（`active` ⇄ `archived`），**绝不**删除检出目录、账本、任务或工作区。归档不影响已经在跑的任务。变更追加一条审计。
> **错误**：`invalid_arguments`（项目未注册 / `archived` 不是布尔）/ `internal_error`（注册表落盘失败）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "projectId": { "type": "string", "description": "要归档的项目 id" },
    "archived": { "type": "boolean", "default": true, "description": "true = 归档（缺省）；false = 取消归档" },
    "scopeToken": { "type": "string", "description": "可选：作用域令牌" }
  },
  "required": ["projectId"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": { "archived": true, "project": { "project_id": "lra", "status": "archived", "…": "…" } } }
```

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/project.ts` 的 `projectArchiveTool`；落盘与审计同 §2.67。**写面**：`readOnly=false`。

---

### 2.71 `stratix_mission_withdraw`（v1.68 新增）

> **排序位**：8.5（插在 `stratix_mission_confirm`（8）之后、`stratix_mission_cancel`（9）之前 —— 「确认 → 撤回确认 → 撤掉 → 叫停」的生命周期动作按语义距离聚拢；条目号按「只加不删」追加在末尾）。
> **新增工具**（mission_1797317009199_101）：`mission` 域的**确认撤回面** —— confirmed → pending 的受控回退，收回「已确认、还没开工」的决定。

**description**

> **撤回确认**一条编组任务（mission）：confirmed → pending 的受控回退 —— 收回「已确认、还没开工」的决定，任务回到待确认（可再次确认）。
> **何时用**：确认之后反悔了、条件还没备齐、想先把这条退回待确认清单 —— 但还不想把它从名册里撤掉或叫停。
> **何时不用**：还没确认过（`draft` / `pending`）—— 没有可撤回的确认（回 `illegal_transition`）；名下还有未结算的挂载任务（`running` / `queued` 等非终态角色任务）—— 已开工的活儿不跟着回退，core 拒绝并报清单（回 `illegal_transition`，`details.mounted_tasks` 列出还差哪几条）；想让它从名册里消失 —— 用 `stratix_mission_cancel`（撤掉）；想留痕收尾 —— 用 `stratix_mission_halt`（叫停）。
> **边界**：只认 `confirmed` 相位；回退**可逆** —— 任务不消失、不进终态、不释放单位占用，回到 `pending` 后用 `stratix_mission_confirm` 可再次确认；回执里的 `mounted_tasks` 是撤回那一刻名下挂载任务的快照（零挂载时全为 0）；本工具只发 core 的 `mission.withdraw-confirm` 命令，**不**另写一套相位或守门规则。
> **错误**：`mission_not_found`（任务不存在）/ `mission_terminal`（任务已收尾）/ `illegal_transition`（相位不对或名下有未结算挂载，core 没有落地撤回）/ `invalid_arguments`（`mission_id` 为空）/ `internal_error`（撤回过程中编组任务从名册消失）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "mission_id": { "type": "string", "minLength": 1, "description": "编组任务 id（见 stratix_mission_status）。" }
  },
  "required": ["mission_id"],
  "additionalProperties": false
}
```

**返回（成功）**

{ "ok": true, "data": {
  "mission_id": "mission_1797..._1", "title": "摸清北门部署", "previous_phase": "confirmed", "phase": "pending", "withdrawn": true,
  "mounted_tasks": { "total": 0, "active": [] },
  "note": "确认已撤回（confirmed → pending）；名下挂载任务已全部收尾，可用 stratix_mission_confirm 再次确认。",
  "poll": { "tool": "stratix_mission_status", "args": { "mission_id": "mission_1797..._1" } } } }
```

- `withdrawn` 的口径是「**撤回真的生效了吗**」—— 只有"撤回前是 `confirmed` 且撤回后落在 `pending`"才报 `true`；core 静默拒绝（相位不对 / 名下挂载未结算）时相位没动，工具按 `illegal_transition` 如实回报，**绝不假装成功**。

**映射**：`HudCommand.mission.withdraw-confirm`（v1.68 新增）→ core 的 `mission.withdrawMissionConfirmation`。**两层守门分工**：相位机（`task-engine` 的 `applyMissionAction`）只认 `confirmed` —— 其余相位一律 `illegal-transition`；「名下有没有未结算的挂载任务」这道门在 manager 层（`findUnsettledMissionTasks`，判据单源 `isTerminalTaskStatus` —— `completed` / `failed` / `cancelled` 不挡门）—— 名下有活儿 ⇒ 新拒绝码 `withdraw-mount-not-settled`，相位纹丝不动。工具不复刻任何一层：只发命令、回读核对（比对撤回前后的相位），挂载快照取自撤回**前**的世界态（回执报「撤回那一刻」的名下状态）。

**与撤掉 / 叫停的分工（三个动作不是一回事，别混用）**：

| 动作 | 语义 | 相位 | 留下什么 |
|------|------|------|---------|
| `mission.withdraw-confirm`（本工具） | **撤回确认** —— 决定收回来，任务退回待确认清单 | 只认 `confirmed` → `pending` | 任务还在名册里，**可逆**（可再次确认；单位占用不释放） |
| `mission.remove`（§2.15 的撤掉路径） | **撤掉** —— 这条任务从没开工，世界态里不必留墓碑 | 只认 `draft` / `pending` | **不留痕**（任务从世界态消失，占用的单位释放） |
| `mission.cancel`（§2.45 叫停 / §2.15 放弃出口） | **叫停** —— 任务已经开跑过，得有个"被叫停了"的交代 | 任意非终态 → `cancelled` | 留一条终态墓碑（历史不改写） |

why 撤回不是撤掉也不是叫停：`remove` 一律拒绝已开工相位、`halt` 落的是**终态**墓碑 —— 两者都不可逆；而「确认了但还没开工」的反悔是日常操作，值得一条可逆的受控回退，不必用终态绕路（叫停再重建丢失全部检查点记账）。挂载守门保证回退不会把已开工的活儿悬空：名下还有非终态角色任务时 core 拒绝撤回，先收尾（或撤掉）那些任务再撤回确认。

---

### 2.72 `stratix_mission_reopen`（R3 续交付 · task_1797386946409_35 / task_1797384993509_29）

> **排序位**：9.15（插在 `mission_complete`（9.1）之后、`mission_halt`（9.2）之前 —— 「关单 / 叫停」是复核的两种结局，重开是复核的第三种结局（还没验完、继续干），生命周期动作按语义距离聚拢；条目号 §2.72 按「只加不删」追加在末尾）。
> **落库通道（有意不走 `HudCommand`）**：总线没有 `mission.reopen` 命令（core 只在 task.assign 之后自动拉回），新增一条总线命令要改 core 契约并动 runtime 接线 —— 超出返修单写范围；本工具与双轨（§2.56）同一先例，经**窄口端口** `McpHost.missionWriter`（v1.69 扩为 `DualTrackMissionWriter & MissionReopener`，只增 `reopenMission` 一个方法）直调 core 的 `MissionManager.reopenMission`。生产宿主由 `createCoreMcpHost` 用同一份 store 的 manager 组装，**天然含 `reopenMission`**；缺省 = 不挂端口 ⇒ 工具如实回 `internal_error`，绝不「自己在 MCP 层写状态」。
> **何时用**：复核未完待续验 / 返修单续派 —— 把一条**待复核**（`awaiting_review`）的编组任务拉回**在办**（`running`），续派用 `stratix_task_assign` 带 `mission_id`；或取消后决定恢复原编组 —— 把 `cancelled` 受控复活为 `pending`，再用 `stratix_mission_confirm` 放行。
> **何时不用**：任务还没确认（`draft` / `pending`）—— 用 `stratix_mission_confirm` 放行（回 `illegal_transition`）；还在跑的（`running`）—— 本来就在办，没有重开一说（回 `illegal_transition`）；想让它从名册里消失 —— 用 `stratix_mission_cancel`（撤掉）；想留痕收尾 —— 用 `stratix_mission_halt`（叫停）。
> **边界**：只认 `awaiting_review` / `cancelled`，其余相位一律**显式拒绝**（回 `illegal_transition`，**不静默**）；`done` 回 `mission_terminal`（completed 不可逆）。`awaiting_review → running` 仍走原 `reopen` / 达限人工评审的 `release-manual-review` 路径；`cancelled → pending` 走独立 `revive` 迁移边，自动派单不触发。复活保留原检查点，追加一条重开检查点，并复用 append-only 台账底座把 `mission_reopen` 事件写入 `<dataDir>/mission-reopens.jsonl`；原终态记录不改。无 `dataDir` 时取消复活不写状态，回 `internal_error`。重开检查点含操作者身份与 `reason` 原文，`reason` 上限 500 码点。
> **错误**：`mission_not_found`（任务不存在）/ `mission_terminal`（任务已 done）/ `illegal_transition`（相位不对或 core 没有落地这次重开）/ `invalid_arguments`（`mission_id` / `reason` 缺失为空或超长）/ `internal_error`（本进程没有编组任务写入面，或取消复活没有台账落点）。

**入参**（`mission_id` / `reason` 必填，`task_id` 选填；`additionalProperties: false`）：

```jsonc
{ "mission_id": "mission_1797..._1", "reason": "评审意见回来了：边界分支没覆盖，接着改", "task_id": "task_re_1（可选：本次返修对应的角色任务 id）" }
```

**回执**（`data`）：

```jsonc
{ "ok": true, "data": { "mission_id": "mission_1797..._1", "title": "摸清北门部署", "previous_phase": "awaiting_review",
  "phase": "running", "reopened": true, "manual_review_cleared": false,
  "checkpoint": { "note": "重开（awaiting_review → running）：评审意见回来了：边界分支没覆盖，接着改（操作者 external:mcp，2026-12-16T10:40:00.000Z）", "at": 1797386946409, "count": 1, "limit": 64 },
  "note": "已重开（awaiting_review → running）：…… 续派用 stratix_task_assign 带 mission_id，任务完成会把它再次带到待复核。",
  "poll": { "tool": "stratix_mission_status", "args": { "mission_id": "mission_1797..._1" } } } }
```

- **回执自己核实**（与 `stratix_mission_confirm` / `stratix_mission_checkpoint` 同一纪律）：core 的 `reopenMission` 静默返回 null 时不假装成功（回 `illegal_transition`）；检查点是**静默记账**，工具投 `mission.checkpoint` 命令后**回读核对**「最后一条检查点 = 自己写的那条」才报成功 —— 留痕没记上时如实回 `internal_error`（相位已动是事实，调用方可拿 `stratix_mission_checkpoint` 手工补一条）。
- **留痕**：检查点仍是 `{ at, note }`，身份与时间写进文本 —— `重开（<原相位> → <目标相位>）：<reason 原文>（操作者 <driver>，<ISO 时间>）`；操作者取宿主端点的 `defaultDriver`，缺省 `external:mcp`。`reason` 已限 500 码点，前缀仍可能把整条 note 顶过界 —— 超界按检查点同款保头截尾加省略号，**不因留痕溢出而回滚重开**。取消复活另写 `mission_reopen{mission_id,from_phase,to_phase,task_id,reason,by,at}` 到 append-only 的 `mission-reopens.jsonl`；写失败如实报「相位已变、台账缺失」，不冒充完整成功。
- **`manual_review_cleared` 的口径**：只有「重开前 `manualReviewReason === 'automatic-reassign-limit'` 且重开后标记已清」才报 `true` —— 自动重派达上限转人工评审的任务，手动重开走 core 的 release-manual-review 路径显式放行；放行不清账（`automaticReassignCount` 保留，与 core 直调同款）。

**映射**：core 的 `MissionManager.reopenMission`（**窄口端口** `McpHost.missionWriter`，非 `HudCommand`）→ `awaiting_review` 走手动 `reopen` / 达限转人工评审的 `release-manual-review`，`cancelled` 走手动 `revive → pending`；MCP 层先查相位做**显式拒绝**（`draft` / `pending` / `confirmed` / `running` ⇒ `illegal_transition`，`done` ⇒ `mission_terminal`），写之后回读核对，见 §3.4。

### 2.73 `stratix_reconcile_report`（跨重启对账报告只读快照 · task_1797418339990_4 · v1.74）

**一句话**：读**最近一次**跨重启工作区对账（restore 对账）的报告快照 —— 六个判定桶里对外可见的四桶（判死 `deaths` / 打捞 `rescues` / 打捞落点 `rescued` / 孤儿 `orphans`）加回收建议（`reclaim_suggestions`）、统计计数与起止时刻，**只读，不触发对账**。

**描述（四要素）**：

- 是什么：开机自动跑的 workspace 三方对账（名册在途 / 台账 / 盘上 worktree，判据在 app 层 `task-workspace-reconcile-node.ts`）结束后，组合根留下的**最近一份有界内存快照** —— 各桶 ≤200 条裁最旧，超出置 `truncated=true` 如实标注；
- 何时用：开机对账跑完后想看「谁被判死 / 谁被打了捞 / 哪些工作区成了孤儿、既有回收判据给了什么建议」；何时不用：单份任务的判死回执与三方证据用 `stratix_task_status` 的 `reconcile_death` 字段（§2.3，同一批判死在那边有逐条回执）、要**现在**重新对一遍账 —— 本工具只回最近一次开机对账的快照；
- 怎么用：**无参数**，直接调；回执是全景投影（不翻页 —— 各桶有 200 条上限兜底）；
- 边界：**只读** —— 不触发对账、不判死、不回收、不写任何文件；回收建议只是**建议**（`action=skip` 照列），真回收仍走既有受控通道，本工具绝不代办；`orphans` 桶是判定条目，`reclaim_suggestions` 是既有回收判据（app 层 `task-workspace-reclaim.ts` 同一份口径）对孤儿给出的动作建议，两桶互补、不互替。

**入参**：无（`inputSchema = { type: 'object', additionalProperties: false, properties: {}, required: [] }`）。

**回执**（`data`）：

```jsonc
{ "ok": true, "data": {
  "started_at": "2026-12-17T08:00:00.000+08:00", "finished_at": "2026-12-17T08:00:01.500+08:00",
  "stats": { "roster_inflight": 2, "ledger_active": 1, "live_workers": 1, "workspaces": 3, "rescues": 1, "deaths": 1, "orphans": 1 },
  "deaths": [ { "kind": "task_live_process_dead", "task_id": "task_x1", "status": "running", "pid": null,
    "session_id": "sess-1", "directory": "/ws/task_x1", "branch": "stratix/task_x1",
    "reason": "worker_gone_no_wip", "detail": "登记在途但进程没了，工作区也没有痕迹 ⇒ 判死",
    "has_work_evidence": false, "ledger_active": true } ],
  "rescues": [ { "kind": "process_dead_work_alive", "task_id": "task_x2", "status": "running", "pid": 4321,
    "session_id": null, "directory": "/ws/task_x2", "branch": "stratix/task_x2",
    "reason": "workspace_back_with_worker", "detail": "进程活着但工作区曾消失，已回到原位", "has_work_evidence": true, "ledger_active": false } ],
  "rescued": [ { "task_id": "task_x2", "directory": "/ws/task_x2", "saved": true,
    "artifact_directory": null, "changes": 3, "gap": null } ],
  "orphans": [ { "kind": "orphan_workspace", "task_id": "task_x3", "status": null, "pid": null,
    "session_id": null, "directory": "/ws/task_x3", "branch": "stratix/task_x3",
    "reason": "unregistered_workspace", "detail": "盘上有工作区但名册与台账都没有这条", "has_work_evidence": true, "ledger_active": false } ],
  "reclaim_suggestions": [ { "task_id": "task_x3", "directory": "/ws/task_x3", "branch": "stratix/task_x3",
    "action": "reclaim_workspace", "reason": "merged_done_retention_expired", "detail": null, "registered": true } ],
  "truncated": false } }
```

**字段来源**（全部是既有事实的投影，工具层不加工、不判任何新结论）：`deaths` / `rescues` / `orphans` = 对账报告三个漂移桶条目的 snake_case 投影（源头 `TaskWorkspaceDriftItem`：`kind` 判定类、`status` 名册相位、`pid` 存活进程、`has_work_evidence` 干活痕迹、`ledger_active` 台账在途）；`rescued` = 规则①打捞动作的真实落点（源头 `TaskWorkspaceRescueOutcome`：`saved` 是否落了现场、`artifact_directory` 现场目录、`changes` 未提交改动条数、`gap` 缺口 —— 或然字段缺失如实 `null`）；`reclaim_suggestions` = 既有回收判据给出的建议（源头 `TaskWorkspaceReclaimSuggestion`：`action` / `reason` 是既有 CLI 的同一份口径，`registered=false` 表示登记处外、既有回收 CLI 覆盖不到）；`stats` = 报告计数（`roster_inflight` 名册在途 / `ledger_active` 台账在途 / `live_workers` 存活进程 / `workspaces` 工作区数 + 三桶计数）；`started_at` / `finished_at` = 对账起止时刻（ISO 8601）。

**数据面（方案 a · 内存快照）**：组合根（gateway `index.ts`）在 restore 对账 `.then` 里、判死通道的空桶早退**之前**捕获 `captureReconcileReportSnapshot(report)`（`src/stratix-gateway/mcp/reconcile-report.ts`），经可选端口 `McpHost.taskReconcileReport` 挂给工具（公共端点与副驾端点同一份快照）。**工具层零 fs** —— 读的就是这份快照，不碰 `reconcile-audit.jsonl`（那是判死通道自己的留痕，只带判死证据行）也不碰 `reconcile-suggestions.json`。尚无对账（端口缺席或快照为 `null`）⇒ **如实 `internal_error`**，不回空报告冒充「对过账且一切一致」。

**错误**：`internal_error`（本进程没有对账报告读口或尚未跑过对账 —— stdio 等宿主；`invalid_arguments` 在 `errors` 词表内备而不用 —— 本工具无参数）。零新增错误码。

**建议 → 执行接线（§6.3③ · task_1797421491856_15 · v1.75）**：开机对账的回收建议清单不再只是只读投影 —— 组合根在**同一个 `.then`** 里、快照捕获之后、判死通道空桶早退之前，把 `reclaimSuggestions` 喂给既有 reclaim 执行链（`src/stratix-gateway/service/reconcile-suggestion-feeder.ts` → `executeTaskWorkspaceReclaim`）。接线壳**零判定语义**：候选转换只收 `registered=true` 且目录形状合规（`managedWorkspaceDirectory` 单一事实源预检）的建议；拒收条目（登记处外 / 形状不合规 / 执行链判 skip 含 `unsafe_directory` / `envelope_not_read` 等既有否定判据）**原样留在建议清单**，如实计进回执与审计；执行链本体仍是全量扫登记处，壳按建议清单内 `taskId` 过滤统计（清单外条目的处置不冒领）。审计留痕与保留工作区回收共用 `<dataDir>/workspace-reclaim-audit.jsonl`（append-only，200 行轮转），行带 `source: 'reconcile-suggestions'`（来源 = 对账建议清单）与建议条目数。`tools/list` 件数不变（七十六件，无新工具）；`stratix_reconcile_report` 本身的只读语义逐字未变。

### 2.74 `stratix_team_create`（一句话建队服务端工具面 · task_1797772802273_4 · v1.87）

**一句话**：给一句人话目标 → 自动选队形模板 → 批量生成 agent 角色（名字 / 人设 / 绑定 CLI 走既有角色契约）→ 落一条**带护栏合同**的编组任务并接单开工 —— 队伍随即在名册（`stratix_registry`）、战场与看板上可见，且生成的角色**可接单**。

**描述（四要素）**：

- 是什么：**M2「一句话建队」的 MCP 工具面**（`docs/AGENT-LOOPS.md` §2 / §3）。本工具走**两条生成路径**：① **四类向导模板**（按步骤来 / 几件事一起干 / 你看着分工 / 做完自己改到通过）的队形解析 / 拟名 / 人设 / 护栏 / plannedCommands **全部**由既有的团队预览服务产出（`src/app/services/team-preview-service.ts`）—— 工具层只把 MCP 宿主（core 总线 + 世界态）适配成该服务要的三个写面端口（建档 / 立编组 / 接单开工 —— 全是既有 `HudCommand`），**一个字不重写**；② **缺省三件套**（编排者 + 工人 + 复核者）—— 既有链的兜底是「认不出就不建队」（no-template-match ⇒ 整条链拒），表达不了「认不出 ⇒ 落三件套」这一档；扩那条链要改 `src/app/services/team-*.ts`（**超出本单合同写范围**，已按合同修订回路提问、未获回执 ⇒ 不硬写）⇒ 这一档在 MCP 工具面自带一份**最小生成路径**（命名口径与角色职责句与既有链逐字对齐，守卫钉住）。两条路径都只把预览 / 确认结果翻译成 MCP 回执（snake_case）。**不新造写面、不新造状态源**；
- 何时用：手上有一句目标（「把搜索页也顺手做掉」「做完自己改到通过」）需要一支能自己干活的队伍时；名册空着或现有人手不够分工时。何时不用：只想看现有名册 → `stratix_registry`；只想给现成的角色派一条活 → `stratix_task_assign`；只想规划不想落盘 → 同一件工具把 `confirm` 留成 false（缺省）就是零写的计划面；
- 怎么用：`goal`（必填，一句话，≤ 200 字）＋ 可选 `formation`（队形模板）/ `confirm`（是否落盘）/ `instanceId`（项目实例）/ `idempotencyKey`（幂等键）。**显式 `formation` 必须与句中信号一致** —— 向导模板只有「句中认得出」那一条路可走（既有链自己调意图匹配器），不一致就**拒**（不悄悄换一支队伍）；**人数与职责写在目标句里**（「三人队」「负责前端」）就会生效，不用另传参数；
- 边界：**硬前置如实说清** —— 建队需要本项目有**活跃 driver**（确认者）与**非空名册**（拟名要查重、绑定 CLI 从现有名册继承），与界面向导同一套守门，不是本工具另加的；**护栏合同**随队生成并写进编组任务的 brief ⇒ 落进世界态、重启后仍读得回（读回口 `GET /api/team-guardrails/:missionId`），其中**允许写范围刻意为空**（白名单须按任务真实目标与项目实际结构给定，不得虚构默认值）；**写后失败如实回执**（建档被拒就说清是哪一位、已建了几个角色，不回滚、不编造 id）。

**入参**：

| 参数 | 类型 | 缺省 | 说明 |
| --- | --- | --- | --- |
| `goal` | string（1..200 码点） | —— | 一句话建队目标（必填）；人数与职责写在句子里即生效 |
| `formation` | enum | `auto` | `auto` / `implement-review-copilot` / `step-by-step` / `parallel` / `orchestrator-workers` / `evaluator-optimizer` |
| `confirm` | boolean | `false` | false = **零写**（只回计划）；true = 按计划落盘 |
| `instanceId` | string | 当前活跃实例 | 项目实例 id（下划线拼写 `instance_id` 由协议边界归一层收下） |
| `idempotencyKey` | string（1..200 码点） | 自生成 | 同一个 key 重复调用 ⇒ 回放首次回执、不再建第二支队（台账有界，满了淘汰最老一条）。⚠️ **台账在进程内**：网关重启即清空，重启后同键会**再建一队**（拟名带「一」后缀）—— 跨重启幂等需换键或先查 `stratix_world_snapshot` |

**回执**（`data`）：

```jsonc
{ "ok": true, "data": {
  "status": "planned",            // planned（零写）/ succeeded（落盘）
  "goal": "把搜索页也顺手做掉，你看着分工",
  "template": "orchestrator-workers", "template_label": "你看着分工（编排者-工人）",
  "template_source": "goal-signal",  // explicit / goal-signal / default-trio（如实标队形怎么来的）
  "template_source_label": "从这句话里认出来的",
  "formation": { "size": 3, "summary": "编排者-工人：一名编排者按依赖动态派工，2 名工人执行",
                 "seats": [ { "role": "orchestrator", "role_label": "编排者", "count": 1 } ] },
  "members": [ { "role": "worker", "role_label": "工人", "name": "把搜索页也顺手做工人一",
                 "agent_kind": "claude-code", "persona": "…", "duty_source": "template-default" } ],
  "guardrails": { "wip_limit": 2, "max_rework_rounds": 0, "timeout_ms": 1800000,
                  "max_output_events": 64, "single_driver": true, "confirmed_by": "ui-copilot",
                  "halt_endpoint": "POST /api/tasks/:taskId/evaluation/halt",
                  "verification_stop_condition": "真实验证作停止条件：…",
                  "verification_commands": [ { "name": "typecheck", "command": "npm run typecheck" } ],
                  "write_scope": { "allowed_paths": [], "forbidden_paths": [".github", "…"] } },
  "planned_commands": [ { "key": "character.create#1", "command": "character.create" },
                        { "key": "mission.create", "command": "mission.create" } ],
  "idempotent_replay": false,
  "next": { "tool": "stratix_team_create", "args": { "goal": "…", "confirm": true } } } }
```

落盘那一面额外带 `characters`（每条含 `id` / `name` / `unit_id`）、`mission_id`、`mission_phase`。

**错误**：`invalid_arguments`（目标为空 / 超长 / 认出多类建队方式 / 显式队形与句中信号不一致 / 队形人数不合法 / 名册为空 / 拟名被拒 / 名册已满）、`driver_not_active`（没有活跃 driver 或确认者对不上）、`internal_error`（core 没接管命令；写后失败带 `details.failed_key` / `character_ids` / `mission_id`）。**零新增错误码**（全在附录 A 总表内）。

### 2.76 `stratix_release_drift`（发版漂移只读查询面 · task_1797886721654_14 · v1.91）

> **排序位**：33.5（release 域只读面，位次紧跟发版动作口 §2.65 —— 同域聚拢：先看漂移，再决定要不要发版）。
> **新增工具**（task_1797886721654_14）：**发版漂移可观测的只读面** —— 运行中实例的提交（与 `GET /api/health` 的 `health.commit` **同源**）vs `origin/master` 的落后合并清单（短 sha + subject 摘要）。**只读**：不 fetch、不重启、不改任何 git 引用。

> （条目号 §2.75 已由 `stratix_queue_status` 占用（task_1797849834803_21），其规范条目待补 —— 与 `stratix_session_fork` 同一处置。）

**description**

> 发版漂移只读面：运行中实例的提交（与 GET /api/health 的 health.commit 同源）vs origin/master 的落后合并清单 —— 落后几个合并、分别是谁，一眼看清。
> **何时用**：编排链收尾想确认「跑着的实例是不是已经落后主线了」、或怀疑「派新单时带的还是旧语义」时用它；**何时不用**：只想知道实例现在跑的是哪个提交（GET /api/health 的 health.commit 就够，不必拉清单）、要真的把实例切到新提交（那是 `stratix_release_deploy` 的执行面 —— 本工具只读，绝不重启）。
> **怎么用**：无参数，直接调；回执七键恒在：`runtime_commit`（实例运行提交）/ `origin_master_commit`（基线提交）/ `origin_master_source`（基线取自哪条引用：`refs/remotes/origin/master` 或 `refs/heads/master`，就新者胜）/ `behind_merge_count`（落后的合并提交数，全量计数）/ `behind_merges`（落后合并清单：短 sha + subject 摘要，最多 20 条）/ `behind_merges_truncated`（清单被上限裁过）/ `in_sync`（实例提交与基线提交是否逐字相同）。
> **边界**：只读 —— 不 fetch（远端追踪引用保持原样，基线是**本地已知的** origin/master，不是远端实时状态；想要远端实时请人工 fetch）、不重启、不改任何文件与 git 引用；清单口径 = 基线首父链上并进来的合并提交（master 并了谁 —— 发版漂移的计数单位），最多回 20 条，超出置 `behind_merges_truncated=true`（如实标注残缺，不冒充全景）。
> **错误**：`internal_error`（本进程没有漂移读口 —— stdio 等宿主；或本仓没有 master 引用、没有可比对的基线；或实例提交不在本仓里 —— 这几种都如实报「算不出」，不回空清单冒充同步）。**零新增错误码**（全在附录 A 总表内）。

**inputSchema**

{
  "type": "object",
  "properties": {},
  "required": []
}
```

**返回（成功）**

{ "ok": true, "data": {
  "runtime_commit": "aaa9250700000000000000000000000000000000",
  "origin_master_commit": "5f32c7900000000000000000000000000000000",
  "origin_master_source": "refs/remotes/origin/master",
  "behind_merge_count": 2,
  "behind_merges": [
    { "sha": "078b9a21", "subject": "merge(m78-R2.1): …" },
    { "sha": "5f32c790", "subject": "merge(m45): …" }
  ],
  "behind_merges_truncated": false,
  "in_sync": false } }
```

**七键恒在**：`compact` 投影会丢掉值为 `null` 的键（§2.0.2）—— 漂移面**不用 `null` 表示「不可知」**：拿不到实例提交 / 拿不到基线 ⇒ 探针直接报失败（`internal_error` + `details.reason`），**不出快照** ⇒ 成功路径形状恒定（落后态与同步态逐字同构）。

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/release.ts` 的 `releaseDriftTool`；数据面 = `McpHost.releaseDrift`（生产实现 `createReleaseDriftNode({ runtimeCommit, cwd })`，见 `src/stratix-gateway/service/release-drift-node.ts`；组合根接线见 `src/stratix-gateway/index.ts`）—— **只读 git**（只用 `rev-parse` / `merge-base --is-ancestor` / `log`；**绝不 fetch**、绝不 push / merge / checkout / reset）；运行提交取 `captureRuntimeIdentity()` 的 `commit`（与 `GET /api/health` 的 `health.commit` **同一份**）。**只读面**：`readOnly=true`；**零新增错误码**（`invalid_arguments` / `internal_error` 均在附录 A 总表内）。

**验收面**：`src/stratix-gateway/mcp/__tests__/release-drift.test.ts`（两态形状 + 失败态 + 只读性守卫 + compact 七键不丢）与 `src/stratix-gateway/service/__tests__/release-drift-node.test.ts`（探针层：基线就新者胜 / 清单上限裁剪 / 失败死因）。


### 2.77 `stratix_task_ask_progress`（标准问进度动作 · task_1798252386551_8 · mission_1798252243929_3）

> **排序位**：4.4（task 域末位，紧跟 `stratix_task_reject` 4.3 —— 批准 / 驳回之后就是「问进度」）。
> **新增工具**（task_1798252386551_8）：**活体问进度 / 死后验尸**的**一个动作** —— 按执行体能力自动分派到四条支路之一，回执带**分派留证**（能力判定 + 实际走的支路 + 内容来源）。依据 `reports/design/executor-capability-matrix.md` §2.2（session_tail schema v1）/ §2.3（分派伪码）。

**description**

> 问一条任务「现在干到哪了」—— 活体问进度、死后验尸，**一个动作**覆盖两种情形。
> **何时用**：任务在跑但迟迟没产出，想知道它卡在哪；任务死了想知道死在哪（配额？工具？上下文？）；想在不打断任务的前提下看它自己的会话尾部。
> **何时不用**：只想看任务状态与产出摘要 —— 用 `stratix_task_status`；要看整条会话事件流 —— 用 `stratix_session_get`；要**追加**一条新指令（不是问进度）—— 用 `stratix_task_steer`；要停一条任务 —— 用 `stratix_task_cancel`。
> **怎么用**：给 `task_id`；分派到投喂支路时还要给 `by`（发起方 driver 标识）。回执恒带：`task_id` / `task_status` / `executor`（执行体标识，认不得时为 null）/ `capability`（`can_steer` / `can_read_session` / `can_probe` / `known` —— **能力判定留证**）/ `branch`（**实际走的支路**）/ `content_source`（`session_tail` / `output_tail` / `none`）/ `session_id` / `session_tail`（执行体自己会话存储的尾部；没有 ⇒ null）/ `output_tail`（stdout 尾部；兜底来源）/ `steer`（投喂受理回执，其余支路恒为 null）/ `poll` / `next`（查法引导）。
> **四条支路（按执行体能力自动选）**：① 活体 + 支持旁支提问（kimi / openclaw / opencode）⇒ **投喂**「报告当前进度（不中断主轮）」（**openclaw 例外**：通道面无旁支注入口 ⇒ 实际走既有 steer 通道，必然续轮重开，见下方**边界**）；② 活体 + 不支持（claude-code / dsh / minimax 通道面）⇒ **只读尾部**，不打扰；③ 死体（completed / failed / cancelled）⇒ **验尸读尾**（与活体同一 schema）；④ 其余相位（queued / awaiting_approval）或读不到尾部 ⇒ 回既有 `output_tail`（stdout 尾部）。
> **尾部是什么**：执行体**自己会话存储**的尾部（jsonl / sqlite），不是 stdout —— 配额耗尽这类真因只写在会话里，stdout 一字不提（截断口径见本节末「session_tail 事件与截断口径」）。
> **边界**：读口缺席 / 读不到会话 ⇒ 如实报「没有尾部」（`content_source=none`），**不编**；投喂支路走**既有 steer 通道**（该通道的语义是「中止当前那一轮 + 按新指令再跑一轮」—— 各执行体真正的旁支注入口 `pending_inputs` / `session_inbox` / `btw` 是它们自己存储面的事，本工具先经既有通道；**openclaw 判定口径（v1.107 纠偏，task_1798486258579_37）**：openclaw 的 `canSteer=yes` 判的是**存储面**注入口（`session_pending_inputs` 表，通道面 0 流量），而本工具**唯一接线**是既有 steer 通道（`host.steerTask`），openclaw adapter `steer: 'none'`（CliAdapter 契约无 steer 钩子，无旁支注入口可接）⇒ steerTask 无论判定 resume / restart 都先 `abort` 当前轮再起续轮 ⇒ **对 openclaw 问进度必然续轮重开、违背「不中断主轮」承诺**——已知缺口如实记，runbook 引用口径即此句；投喂需要 `by` 标识发起方（driver）且要求当前副本的活跃 driver。
> **错误**：`task_not_found`（任务不在本进程状态里）/ `invalid_arguments`（投喂支路缺 `by`，或 `by` 含空白控制字符）/ `task_not_steerable`（投喂支路被拒：没在跑 / 已终态 / 上一条追加还没被接手）/ `driver_not_active`（当前副本没有活跃 driver）/ `internal_error`（本进程没有执行环 ⇒ 投喂通道缺席）。**零新增错误码**（全在附录 A 总表内）。

**inputSchema**

{
  "type": "object",
  "properties": {
    "task_id": {
      "type": "string",
      "minLength": 1,
      "description": "任务 id（派单回执里给的那个）。"
    },
    "by": {
      "type": "string",
      "minLength": 1,
      "maxLength": 100,
      "description": "发起方 driver 标识；不含空白与控制字符，最长 100 字（如 external:mcp）。只在投喂支路必填。"
    }
  },
  "required": ["task_id"],
  "additionalProperties": false
}

**返回（成功）**

{ "ok": true, "data": {
  "task_id": "task_…",
  "task_status": "running",
  "executor": "kimi",
  "capability": { "can_steer": "yes", "can_read_session": "yes", "can_probe": "yes", "known": true },
  "branch": "steer",
  "content_source": "session_tail",
  "session_id": "sess-…",
  "session_tail": {
    "executor": "kimi",
    "executor_session_ref": "…",
    "tail": "assistant: …",
    "tail_count": 20,
    "source_time": 1798250000000,
    "truncated": true },
  "output_tail": "…",
  "steer": { "accepted": true, "mode": "resume", "instruction": "报告当前进度（不中断主轮）：…" },
  "poll": { "tool": "stratix_task_status", "args": { "task_id": "task_…" } },
  "next": { "tool": "stratix_session_get", "args": { "session_id": "sess-…" }, "hint": "拉这条会话的事件流看尾部原文" } } }
```

**恒在键**：`capability` / `branch` / `content_source` / `poll` / `next` 恒在（`branch` 取值四选一：`steer` / `read_tail` / `autopsy` / `fallback`）；`session_tail` 没有时为 `null` ⇒ **compact 投影下该键不存在**（§2.0.2），其余键恒在。

**session_tail 事件与截断口径（schema v1）**

`session_tail` 是**第六种会话事件类型**（与 `task_started` / `step` / `output_tail` / `completed` / `failed` 同级；**来源正交** —— `output_tail` 是 worker 的 stdout 尾部，`session_tail` 是**执行体自己会话存储**的尾部）。事件信封沿用既有形状（`sessionId` / `seq` / `type` / `payload` / `createdAt`），载荷 v1：

| 字段 | 类型 | 含义 |
|------|------|------|
| `executor` | string | 执行体标识 |
| `executorSessionRef` | string | 执行体侧会话引用 |
| `tail` | string | 尾部正文（多行） |
| `tailCount` | number | 计入尾部的条数 |
| `sourceTime` | number | 尾事件时间（执行体侧最新事件时间戳 ms） |
| `truncated` | boolean | 尾部是否被截断 |

**截断规则（v1）**：尾部 N 条（N = 20 缺省；env `SX_SESSION_TAIL_N` 可调，合法区间 [1, 200]）⇒ 每条取 type/role + 正文前 **200 码点**，超出打 `…` ⇒ 总长上限 **8000 码点**，超出**从头部丢条、保尾部**（不切半条 —— 半条是残句，比少一条更难读）。zstd blob **先解压后截断**（截断的是解压后的文本）。**死体（failed / cancelled）与活体同一 schema** ⇒ 「问进度」与「验尸」共用一个读口。**旧读口安全**：既有五种事件类型与既有读口（day-replay / session-history）**行为不变** —— 新事件类型不认识就跳过或透传，不崩。

**能力枚举（单源模块）**：`src/core/session/executor-capabilities.ts` 是**唯一事实源**（六个执行体 × `canSteer` / `canReadSession` / `canProbe`；取值抄 `reports/design/executor-capability-matrix.md` §2.1）—— 工具层只**执行**分派结果（`planAskProgress`），不另抄一份表、不另写一套分派规则（规则与执行分家 ⇒ 规则能被单测钉住）。

**映射与落点**：工具 `src/stratix-gateway/mcp/tools/ask-progress.ts` 的 `taskAskProgressTool`；分派规则在 core（`planAskProgress` / `resolveExecutorCapabilities`，`src/core/session/executor-capabilities.ts`）；截断口径在 core（`buildSessionTailText` / `resolveSessionTailLimit` / `pickLatestSessionTail`，`src/core/session/session-tail.ts`）；读口 = `McpHost.readSessions`（`SessionReadPort`；可选方法 `findSessionByRefId` 按 `ref_id` 直查 task_run 会话，生产实现 `createSessionReader`，`src/app/services/persistence/session-reader.ts`）；写口 = `TaskSessionRecorder.sessionTail`（`src/app/services/task-session-recorder.ts`）。**未新增 HudCommand**、**未新增持久化表**（复用既有 session_events 表）、**未新增状态词**。

**验收面**：`src/stratix-gateway/mcp/__tests__/ask-progress.test.ts`（四条支路各一例 + 回执留证 + 拒收三态）、`src/core/session/__tests__/executor-capabilities.test.ts`（能力表 18 格 + 分派计划用例）、`src/core/session/__tests__/session-tail.test.ts`（截断规则用例）、`src/app/services/__tests__/session-tail-old-reader.test.ts`（旧读口安全四态）。


### 2.78 `stratix_team_bootstrap`（一句话建队向导一键入口 · task_1798260696683_40 · v1.100）

**一句话**：给一句人话目标 → 自动选队形模板 → 组出「1 编排者 + N 工人 + 1 复核者」→ 装配护栏默认值（超时 / 预算 / 审批）→ 立一条带护栏合同的编组任务并接单开工 → 建队过程逐步记进编组任务的检查点事件流（看板可回放）。

**描述（四要素）**：

- 是什么：**M2「一句话建队向导」的 MCP 一键入口**（`docs/AGENT-LOOPS.md` §2 / §3）。它与 §2.74 的 `stratix_team_create` **分工不同、不重复**：`team_create` 是**两段式**（`confirm` 缺省 false = 零写计划面，队形 / 拟名 / 人设 / 护栏全部由既有团队预览服务产出）；本工具是**一键式**（一句话直接给出「所选模板 + 角色清单 + 护栏默认值 + 编组任务 id」），且产出的是**组合队形** —— §2 四类模板各给一半（编排者-工人没有复核者位、评估-优化没有编排者位），向导产物恒为**编排者-工人 + 评估-优化循环**合成的一队；护栏多了 §3 的**超时 / 预算 / 审批**三档默认值（既有链只落了队形合同三项）；建队过程逐步记进**编组任务的检查点事件流** ⇒ 看板可回放。**队形解析 / 队形规格 / 人数解析 / 队形合同 / 核心写面全部复用既有事实源**，不新造状态源、不新造写面；
- 何时用：手上有一句目标、需要**一句话**拉起一支队伍时（而不是一句句手工 `stratix_character_create`）。何时不用：只想看现有名册 → `stratix_registry`；只想建一个角色 → `stratix_character_create`；想要**先看计划再落盘** → `stratix_team_create`（两段式）；
- 怎么用：`goal`（必填，一句话，≤ 200 字）＋ 可选 `template`（队形模板）/ `workerCount`（工人数）/ `timeoutMs`（超时）/ `budgetTokens`（预算）/ `approvalBy`（审批拍板者）/ `confirm`（是否落盘）/ `instanceId`（项目实例）/ `idempotencyKey`（幂等键）。**显式 `template` 必须与句中信号一致** —— 不一致就**拒**（不悄悄换一支队伍）；认不出建队方式 ⇒ 落**默认组合**（编排者-工人 + 评估-优化）并在回执里标 `template_source=default-combined`；**人数与职责写在目标句里**即生效（「五人队」「负责前端和后端」），优先级是「入参 › 句中明说人数 − 2 › 句中点名职责数 › 模板缺省」；
- 边界：**硬前置如实说清** —— 建队需要本项目有**活跃 driver**（确认者 / 审批拍板者）与**非空名册**，与界面向导同一套守门；**审批确认者恒为当前活跃 driver**（§3.5 单 driver：合并进主干 / 超预算 / 超轮次由副驾拍板，默认不等人类；显式 `approvalBy` 与活跃 driver 不一致就拒）；**护栏合同**随编组任务 brief 落进世界态、重启后仍读得回（队形合同块 `[team-guardrails-v1]` 走既有读回口 `GET /api/team-guardrails/:missionId`，自循环护栏块 `[team-bootstrap-guardrails-v1]` 是本工具新增，两块字段不重叠、**刻意不改既有合同的形状与版本号**）；**写后失败如实回执**（建档被拒就说清是哪一位、已建了几个角色、编组任务停在哪个相位，不回滚、不编造 id）。**幂等合同（task_1798860272026_1）**：同一个 `idempotencyKey` 重复调用 ⇒ 回放首次的**完整终回执**（不新增角色 / mission / program；回放标记 `idempotent_replay: true`）。作用域 = **实例 id + 幂等键** ⇒ 不同实例用同一个键各建各的，互不串回执。台账落点随宿主：挂了持久账的宿主（网关 / service）⇒ 账落在 `<dataDir>/team-idempotency.json`、**跨进程重建可恢复**（网关重启后同键回放，不再复制一支队）；没有 `dataDir` 的宿主（stdio 等）⇒ 回落**进程级**内存台账（**仅进程级**，网关重启即清空 —— 工具描述不宣称跨重启）。台账有界（32 条 FIFO，**只淘汰已完成记录**；未决记录一条都不丢）。写面先落 pending 意图、再执行建队、最后以原子替换写最终终回执：**pending 写失败 ⇒ 零副作用拒收**（一条命令都没发出去）；**完成写失败 ⇒ `internal_error` 且保留 pending** ⇒ 同键后续调用一律 fail-closed（不再建一队）；**建队部分失败也是一份终回执** ⇒ 同键回放它（防止重试继续复制半支队；要真正重做须换键）。`confirm=false`（零写计划面）与 `audit=true`（审计干跑）**完全不落幂等账**。

**入参**：

| 参数 | 类型 | 缺省 | 说明 |
| --- | --- | --- | --- |
| `goal` | string（1..200 码点） | —— | 一句话建队目标（必填）；队形与人数都从这句话里认 |
| `template` | enum | `auto` | `step-by-step` / `parallel` / `orchestrator-workers` / `evaluator-optimizer`；显式指定时必须与句中信号一致 |
| `workerCount` | integer（1..6） | 推导 | 干活的位（工人）数；缺省按「句中明说人数 − 2 › 句中点名职责数 › 模板缺省」推导 |
| `timeoutMs` | integer | 既有事实源 | 自循环单任务硬超时（毫秒）；缺省 = 评估-优化自循环的既有超时口径 |
| `budgetTokens` | integer | 既有事实源 | 自循环共享预算（token，跨轮共享不每轮重置）；缺省 = 编组任务 token 预算缺省 |
| `approvalBy` | string | 当前活跃 driver | 审批拍板者；显式给的名字必须与当前活跃 driver 一致（§3.5 单 driver） |
| `confirm` | boolean | `true` | 缺省 true = 直接落盘；false = **零写**（只回计划） |
| `instanceId` | string | 当前活跃实例 | 项目实例 id（下划线拼写 `instance_id` 由协议边界归一层收下） |
| `idempotencyKey` | string（1..200 码点） | 自生成 | 同一个 key 重复调用 ⇒ 回放首次的**完整终回执**、不再建第二支队（作用域含**实例 id** ⇒ 不同实例同键各建各的）。台账有界（32 条 FIFO，只淘汰已完成记录）。台账落点随宿主：挂了持久账的宿主（网关 / service）⇒ 落在 `<dataDir>/team-idempotency.json`、**跨重启可恢复**；没有 `dataDir` 的宿主（stdio 等）⇒ **仅进程级**（网关重启即清空，重启后同键会**再建一队**，拟名带「一」后缀）。同键的建队没走完 ⇒ 后续同键调用 fail-closed（不再建一队），要真正重做请换键 |

**回执**（`data`）：

```jsonc
{ "ok": true, "data": {
  "status": "succeeded",            // planned（零写）/ succeeded（落盘）
  "goal": "修掉登录页的崩溃，你看着分工",
  "template": "orchestrator-workers", "template_label": "你看着分工（编排者-工人）",
  "template_source": "goal-signal",  // explicit / goal-signal / default-combined（如实标队形怎么来的）
  "template_source_label": "从这句话里认出来的",
  "formation": { "size": 4, "summary": "编排者-工人 + 评估-优化循环：1 名编排者 + 2 名工人 + 1 名复核者（你看着分工（编排者-工人））",
                 "seats": [ { "role": "orchestrator", "role_label": "编排者", "count": 1 },
                            { "role": "worker", "role_label": "工人", "count": 2 },
                            { "role": "reviewer", "role_label": "复核者", "count": 1 } ] },
  "members": [ { "role": "worker", "role_label": "工人", "name": "修掉登录页的崩溃工人一",
                 "agent_kind": "claude-code", "persona": "…", "duty": null } ],
  "guardrails": { "timeout_ms": 600000, "budget_tokens": 200000, "max_rework_rounds": 3,
                  "max_output_events": 10000, "wip_limit": 2,
                  "approval": { "decided_by": "ui-copilot",
                                "checkpoints": [ "merge-to-main", "over-budget", "over-rework-rounds" ],
                                "escalation": "仅当没有活跃 driver 或副驾主动上交时才升级给人；人可随时介入但不是必经环节" },
                  "template_extras": { "dispatchPolicy": "…", "reworkStopPolicy": "…" },
                  "verification_commands": [ { "name": "typecheck", "command": "npm run typecheck" } ],
                  "write_scope": { "allowed_paths": [], "forbidden_paths": [".github", "…"] } },
  "characters": [ { "id": "character_…", "name": "修掉登录页的崩溃工人一", "unit_id": "unit_character_…" } ],
  "mission_id": "mission_…", "mission_phase": "running",
  "events": [ { "step": "mission.create", "detail": "mission_…" },
              { "step": "character.create:修掉登录页的崩溃工人一", "detail": "character_…" } ],
  "idempotent_replay": false,
  "next": { "tool": "stratix_registry", "args": {} } } }
```

**建队事件流**（看板可回放）：编组任务**先立**（草稿态、暂不挂人）⇒ 每一步都能记成它自己的一条检查点（检查点只能记在已存在的编组任务上）；事件序列落 `mission.checkpoints[]`（世界态里 ⇒ 看板可回放），回执的 `events` 段同源：`选队形` → `建档` ×N → `派工` → `护栏已装配` → `开工`。

**错误**：`invalid_arguments`（目标为空 / 超长 / 认出多类建队方式 / 显式队形与句中信号不一致 / 人数撑不起队形 / 名册为空 / 名册已满 / 拟名被拒 / 审批拍板者与活跃 driver 不一致）、`driver_not_active`（没有活跃 driver）、`internal_error`（core 没接管命令；写后失败带 `failed_step` / `error` / 已落地的 `characters` / `mission_id`）。**零新增错误码**（全在附录 A 总表内）。

### 2.80 `stratix_team_wizard`（一句话建队向导 · 行业模板入口 · task_1798423742012_33 · v1.102）

**一句话**：给一句人话目标 → 关键词匹配**内置行业模板表**（游戏开发队 / 通用工程队两类；未命中 ⇒ 通用工程队并注明）→ 组出定死的「1 编排者 + 2 工人 + 1 复核者」→ 带上**硬编码**的护栏默认值（最大返修 3 轮 / 在制品上限 / 真实验证停止条件）→ 建档 ×4 + 立编组任务 + 派工 + 接单开工 → 再为这句话立一份**目标层 program**。团队 + 角色落世界态，看板读面可列出。

**描述（四要素）**：

- 是什么：AGENT-LOOPS **M2-M1「一句话建队向导」的行业模板入口**（`docs/AGENT-LOOPS.md` §2 / §3）。它与 §2.78 的 `stratix_team_bootstrap` **分工不同、不重复**：`team_bootstrap` 回答「**怎么分工**」（四类队形模板；人数 / 超时 / 预算 / 审批可调），本工具回答「这支队**为谁活、验收看什么**」（行业模板）—— 队形定死（编排者-工人 + 评估-优化循环）、人数定死（1 + 2 + 1）、护栏**不可覆盖**。行业与队形是**两个正交的轴**：既有队形模板表（意图匹配器）一个字不动，本工具的行业模板表只补行业那一轴。**建队链一个字不重写** —— 队形装配 / 拟名 / 人设 / 护栏合同 / 写面（立编组 → 建档 ×N → 派工 → 检查点 → 接单开工）/ 幂等台账全部经 `runTeamBootstrap`（§2.78 那一次建队调用的实现，本单把它从 handler 里抽成可组合入口；`stratix_team_bootstrap` 的 handler 行为**逐字不变**），本工具只做它没有的两件事：把「一句话」翻成行业模板、把队形定死，再以 `domain` 注入行业侧重。**program** 走既有 `stratix_program_create` 同一个口（`host.programService.createProgram`，program 级 goal 编组，§2.41）：队建成后为这句话立一份目标层编组（climbing · round 0 · 叶子后挂），program id 记一条编组任务检查点；不新增状态通道、不新增 HudCommand；
- 何时用：手上只有一句话、不想懂队形与护栏（小白路径，AGENT-LOOPS §2「小白只需选一句人话」）。何时不用：要调队形 / 人数 / 超时 / 预算 / 审批 → `stratix_team_bootstrap`；想**先看计划再落盘** → `stratix_team_create`（两段式）；只想建一个角色 → `stratix_character_create`；
- 怎么用：`goal`（必填，一句话，≤ 200 字）＋ 可选 `confirm` / `instanceId` / `idempotencyKey`。**没有**队形 / 人数 / 护栏的覆盖入参（给了就被 schema 门拒收，零副作用）。行业模板按**命中的不同关键词个数**选：两类命中数不同 ⇒ 多者胜（`wizard.template_source = matched`，可能是游戏开发队也可能是通用工程队）；零命中、或两类打平 ⇒ 落**通用工程队**（`fallback`）并带 `wizard.note` 注明原因（不替用户选、也不装作认出来了）。CJK 关键词子串命中；纯 ASCII 词按**词边界**命中（`ci` 不会撞进 `specific`，`api` 不会撞进 `rapid`）。句子里点名的职责（「负责 X 和 Y」）照旧落在工人位（来路标 `用户指定`）；没点名才用行业模板的**缺省工人职责**（来路如实标 `模板缺省`，不把模板补位说成用户说的）；
- 边界：**护栏默认值硬编码** —— 最大返修 **3 轮**（`TEAM_GUARDRAIL_FACTS.maxReworkRounds` = `DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS`，§3.2「默认 3 轮，达到即停并转副驾确认」）/ **在制品上限**（`DEFAULT_MISSION_WIP_LIMIT`，§3.4）/ **真实验证停止条件**（§3.1「验收命令全部 exit 0 才算完成，不得以任何成员自述完成代替真实验证」）—— 数值只引用既有事实源、不另造数，由守卫钉住（`team-wizard.test.ts`：事实源一改即红），随编组任务 brief 落进世界态（两块护栏合同块与 §2.78 同款：`[team-guardrails-v1]` + `[team-bootstrap-guardrails-v1]`，读回口照旧）。**硬前置**同 §2.78（本项目要有活跃 driver 与非空名册）。**program 缺位如实说、不拖累建队**：服务未接入（stdio 等宿主）/ 建档被拒 / 零写 / 幂等回放 ⇒ `program: null` + `program_note` 说清原因；program 只在「本次真的建成了队」之后挂（不给没建成的队留孤儿 program）。**幂等合同同 §2.78**（task_1798860272026_1）：同一个 `idempotencyKey` 重复调用 ⇒ 回放首次的**完整终回执**，**不再建第二支队、不再建 program**，且**原样带回首次的 `program` / `program_note`** —— 改前那句「回放不带 program 段（台账里存的是建队回执）」是对调用方的谎：program 明明建过，回放是「原样再给一次首次的终回执」，不是「按 id 重建一份近似品」。作用域 = **实例 id + 幂等键**；台账随宿主（挂了持久账的宿主跨重启可恢复；无 `dataDir` 的宿主仅进程级）；台账有界（32 条 FIFO，只淘汰已完成记录）；pending 写失败 ⇒ 零副作用拒收；完成写失败 ⇒ `internal_error` 且保留 pending ⇒ 同键后续调用 fail-closed；`confirm=false` 零写且**完全不落幂等账**。**写后失败如实回执**（与 §2.78 同款：说清建到哪一步、已建了几个角色、编组任务停在哪个相位，不回滚、不编造 id）。

**入参**：

| 参数 | 类型 | 缺省 | 说明 |
| --- | --- | --- | --- |
| `goal` | string（1..200 码点） | —— | 一句话目标（必填）；行业模板从这句话里认 |
| `confirm` | boolean | `true` | 缺省 true = 直接落盘（建队 + 立目标层 program）；false = **零写**（只回计划，不建 program） |
| `instanceId` | string | 当前活跃实例 | 项目实例 id（下划线拼写 `instance_id` 由协议边界归一层收下） |
| `idempotencyKey` | string（1..200 码点） | —— | 同一个 key 重复调用 ⇒ 回放首次的**完整终回执**（含 `program`）、不再建第二支队也不建 program。作用域含**实例 id**（不同实例同键各建各的）。台账随宿主：挂了持久账的宿主跨重启可恢复；没有 `dataDir` 的宿主**仅进程级**（网关重启即清空，重启后同键会**再建一队**） |

> **没有覆盖位**（刻意）：`template` / `workerCount` / `timeoutMs` / `budgetTokens` / `approvalBy` 一概不收 —— 护栏默认值与队形是本工具的合同，不是入参。要调它们用 §2.78 的 `stratix_team_bootstrap`。

**回执**（`data`）：

```jsonc
{ "ok": true, "data": {
  "status": "succeeded",            // planned（零写）/ succeeded / failed（与 §2.78 同款）
  "goal": "做一个像素风平台跳跃游戏，有两关和一个 boss",
  "template": "orchestrator-workers", "template_label": "你看着分工（编排者-工人）",
  "template_source": "wizard-fixed", // 向导定死队形、不从这句话里认（§2.78 的来源标注多这一档）
  "formation": { "size": 4, "summary": "编排者-工人 + 评估-优化循环：1 名编排者 + 2 名工人 + 1 名复核者（…）",
                 "seats": [ { "role": "orchestrator", "role_label": "编排者", "count": 1 },
                            { "role": "worker", "role_label": "工人", "count": 2 },
                            { "role": "reviewer", "role_label": "复核者", "count": 1 } ] },
  "members": [ { "role": "worker", "role_label": "工人", "name": "做一个像素风平台跳跃工人一",
                 "agent_kind": "claude-code", "persona": "…按「游戏开发队」模板协作…行业侧重：…职责：玩法与逻辑实现（模板缺省）。",
                 "duty": "玩法与逻辑实现" } ],
  "guardrails": { "timeout_ms": 600000, "budget_tokens": 200000, "max_rework_rounds": 3,
                  "max_output_events": 10000, "wip_limit": 2, "approval": { "…": "…（与 §2.78 同款）" },
                  "template_extras": { "…": "…" }, "verification_commands": [ { "name": "typecheck", "command": "npm run typecheck" } ],
                  "write_scope": { "allowed_paths": [], "forbidden_paths": [".github", "…"] } },
  "characters": [ { "id": "character_…", "name": "…", "unit_id": "unit_character_…" } ],
  "mission_id": "mission_…", "mission_phase": "running",
  "events": [ { "step": "mission.create", "detail": "mission_…" }, { "step": "…", "detail": "…" } ],
  "wizard": {                       // 本工具自己的那一段
    "template": "game-dev", "template_label": "游戏开发队",
    "template_source": "matched",   // matched（关键词认出来的）/ fallback（没命中或打平 ⇒ 通用工程队）
    "matched_keywords": [ "游戏", "像素", "boss", "平台跳跃" ],
    "note": null,                   // fallback 时注明原因，例「这句话没命中任何行业模板 ⇒ 落通用工程队」
    "formation_locked": "orchestrator-workers", "worker_count": 2,
    "guardrail_defaults": { "max_rework_rounds": 3, "wip_limit": 2,
                            "verification_stop_condition": "真实验证作停止条件：验收命令全部 exit 0 才算完成，不得以任何成员自述完成代替真实验证。" },
    "guardrail_overridable": false },
  "program": { "id": "program_…", "goal_phase": "climbing", "round": 0, "max_rounds": 5 },  // 缺位 = null，看 program_note；幂等回放**原样带回**首次的那一份
  "program_note": "program 已为这句话建档（climbing · round 0 · 叶子后挂）：…",
  "idempotent_replay": false,
  "next": { "tool": "stratix_mission_status", "args": { "mission_id": "mission_…" } } } }
```

**内置行业模板表**（先内置两类；未命中 ⇒ 通用工程队）：

| 模板 id | 标签 | 关键词（节选，全表见 `src/stratix-gateway/mcp/tools/team-wizard.ts`） | 缺省工人职责（×2） | 行业验收口径（追加到 brief 验收段） |
| --- | --- | --- | --- | --- |
| `game-dev` | 游戏开发队 | 游戏 / 关卡 / 玩法 / 像素 / 体素 / 精灵图 / sprite / npc / boss / phaser / godot / unity / unreal / shader / 着色器 / 三渲二 / 音效 / 回合制 / rpg / 平台跳跃 / 游戏引擎 / 美术管线 | 玩法与逻辑实现 · 场景与美术资源 | 构建 0 错误之外，关键画面留截图目验（玩法走通一遍 + 画面无破图） |
| `general-engineering` | 通用工程队 | 接口 / api / 服务 / 后端 / 前端 / 数据库 / sql / 缓存 / 重构 / 修复 / bug / 测试 / 单测 / 部署 / 流水线 / 脚本 / ci / cli / 性能 / 日志 / 监控 / sdk / 类型 / 文档 / 运维 / 迁移 / 登录 | 功能实现 · 测试与自动化验证 | 类型检查与相关测试全绿之外，改动面逐条对照需求说清做了什么 |

**可见性**：团队 = 那条编组任务（4 个单位 + 建队检查点事件流 + 两块护栏合同），`stratix_mission_status` 列得出；角色 = 名册里的 4 位新角色，`stratix_registry` 列得出；目标层 program 在 `stratix_program_get` 里读得到。不新增读口。

**错误**：`invalid_arguments`（目标为空 / 超长 / 名册为空 / 名册已满 / 拟名被拒 / 传了没有的覆盖入参）、`driver_not_active`（没有活跃 driver）、`internal_error`（core 没接管命令；写后失败带 `failed_step` / `error` / 已落地的 `characters` / `mission_id`）。program 建档失败**不抛**（团队已建成，回执 `program: null` + `program_note`）。**零新增错误码**（全在附录 A 总表内）。

### 2.81 `stratix_mission` / §2.82 `stratix_task` / §2.83 `stratix_pipeline` / §2.84 `stratix_goal`（S2a 域工具化第一批 · task_1798433676158_24 · v1.103）

> 四件同批、同一机制，合写一节；条目号仍按「只加不删」各占一个（§2.81–§2.84），排序位 37 / 37.1 / 37.2 / 37.3 追加在清单末位（既有 83 件的位次不动）。设计依据：`docs/design/mcp-surface-final-spec.md` §2.2「编排视图（copilot）」与 §8 S2。

**一句话**：把 mission / task / pipeline / goal 四域的 **36 件逐动作旧工具收进 4 个域工具** —— 一个工具 + `action` 参数选动作。**新旧并存金丝雀**：旧工具一个不删、签名与行为逐字不变；域工具的回执 = 对应旧工具的回执（经同一道方言层 + schema 门 + handler，JSON-RPC 整帧逐字节一致，`src/stratix-gateway/mcp/__tests__/domain-tools.test.ts` 的对账表钉住）。

**机制**（`src/stratix-gateway/mcp/tools/domain.ts`）：

- 路由：`DOMAIN_ROUTES_BY_TOOL` = 域工具名 → { `action` → 旧 `ToolSpec` }，是测试对账与战报映射表的**唯一来源**（不手抄第二份）；
- 域级 `inputSchema` = `action`（enum = 本域 action 清单，必填）+ 各 action 入参的**并集**（类型 / 枚举取最宽并集、必填只剩 `action`、驼峰 / 下划线双拼写归一到驼峰一键）—— 全部由旧工具的 `inputSchema` **派生**（旧工具改参数，域工具自动跟随）；逐 action 的必填 / 边界 / 「别的 action 的参数」仍由**旧工具自己的 schema 门**裁决：分发前摘掉 `action`，其余入参原样交给旧工具的全套包装，拒收文案与旧面同一份；
- 描述即文档：工具描述逐 action 一段（一句话语义 + 必填 / 可选清单 + 旧面正文）；每个参数的说明写明「用于哪些 action、哪些必填」并逐字带旧面说明；`action` 枚举自己的说明也逐 action 写了一句话语义；
- `verb` 字段 = 整张 action 清单（`create/confirm/…`，矩阵「动作」列照此显示），不是单词动词；v3 信封（§2.4）的具名主键按**本次** `action` 桥接（`domainActionOfCall`：`stratix_mission{action:"create"}` → `mission.create`）；
- 作用域：域工具**不进** worker 作用域白名单（`TASK_SCOPE_WHITELIST`）—— 带作用域令牌调域工具按越界（`task_scope_violation`）拒收；worker 运行时动词（`claim` / `heartbeat` / `complete`）按设计 §5 归 CLI 自举层，不进域工具；`review_submit` 不进 `stratix_task`，后续由 S2c 合同点名归入 `stratix_governance`（§2.89；旧面金丝雀期照常可调）；
- 面可见性：主面 `/mcp` 与副驾面 `/mcp/copilot`（`ATLAS_COPILOT_MCP_TOOL_NAMES` 追加四件）都看得见；worker 面（stdio）看不见。

**action → 旧工具映射**（§2.2 列了但旧面没有实现的 action 已由 S3 新增能力批 §6 收口：S3 T1 收 `task.checkpoint` / `reopen` / `update` / `get`，S3 T2 收 `task.retry` / `verify`（核实件路由到自成实现件）/ `goal.link`；S3 T4（task_1798476695694_22）收 `mission.resume` / `events`、`task.hold` / `dispatch` / `resume`、`goal.close` —— 路由目标都是自成的新实现件，见 §5.5 演进行；不再有「留给新增能力批」的缺列）：

| 域工具 | action → 旧工具（规范条目） |
| --- | --- |
| `stratix_mission`（14） | `create` → `stratix_mission_create`（§2.5）· `confirm` → §2.14 · `decompose` → §2.21 · `dualtrack` → §2.56 · `synthesize` → `stratix_dualtrack_synthesize`（§2.57；§2.2 未列，按 §0.4「功能零损失」收编）· `status` → §2.6 · `update` → §2.59 · `checkpoint` → §2.9 · `ready` → `stratix_mission_ready` · `complete` → §2.22 · `halt` → §2.45 · `reopen` → §2.72 · `withdraw` → §2.71 · `cancel` → §2.15 |
| `stratix_task`（16） | `enqueue` → §2.31 · `assign` → §2.2 · `status` → §2.3 · `list` → §2.53 · `result` → §2.52 · `events` → §2.63 · `wait` → §2.54 · `approve` → §2.46 · `reject` → §2.47 · `steer` → §2.44 · `ask_progress` → §2.77（§2.2 未列，同上收编）· `attach_link` → `stratix_task_attach_link` · `discard_delivery` → `stratix_task_discard_delivery`（§2.62）· `cancel` → §2.4 · `fail` → §2.35 · `question` → §2.36 |
| `stratix_pipeline`（3） | `create` / `query` / `advance` → `stratix_pipeline_create` / `_query` / `_advance`（`PIPELINE_MCP_TOOLS`，task_1798220727984_47；注册在 gateway 组合根，不在 `DEFAULT_MCP_TOOLS`） |
| `stratix_goal`（3） | `propose` → §2.39 · `advance` → §2.40 · `get` → §2.38 · `link` → `stratix_goal_link`（S3 T2 新增件，§5.5 v1.105）· `close` → `stratix_goal_close`（S3 T4 新增件，§5.5 v1.106）· `attach` → `stratix_goal_attach`（发版验收缺口 B 新增件，§5.5 v1.109 —— 判据与 CLI `stratix goal set` 同源，写面 `GoalService.attachGoal`） |

**入参**：`action`（必填，enum 见上表）；其余参数**与旧面逐动作工具同名同义**（广播面同一套驼峰拼写）—— 逐参数说明（用于哪些 action、是否必填、旧面说明）以 `tools/list` 广播的 `inputSchema.properties[].description` 为准，本文不手抄第二份。

**回执**：与对应旧工具**同形**（含 `next` / `poll` 下一跳与 `links` 装饰）。`readOnly=false`（四件都含写动作）；`errors` = 各 action 错误码的并集（零新增错误码，全在附录 A 总表内）。

**已知的两面差异（仅此一类，如实记）**：**未知字段**的拒收 —— 两面同为 `invalid_arguments`、message 同为「参数 X 不是已知字段」；但 hint 列出的「本工具这一层只接受这些参数」在域面是**域级并集键集**、在旧面是该旧工具的键集（域级门先于旧工具的门拒收）。其它路径（必填缺失 / 类型 / 边界 / 不存在 / 相位）文案逐字一致。

**错误**：`invalid_arguments`（缺 `action` / 未知 `action` / 未知字段 / 旧工具门的全部拒收）+ 各 action 旧工具的错误码并集。

### 2.85 `stratix_session` / §2.86 `stratix_driver` / §2.87 `stratix_delivery` / §2.88 `stratix_release` / §2.89 `stratix_executor` / §2.90 `stratix_dispatch` / §2.91 `stratix_program`（S2b 域工具化第二批 · task_1798435694482_36 · v1.104）

> 七件同批、与 §2.81–§2.84 **同一机制**（`tools/domain.ts` 的装配框架一字不改，只加路由与域配置），合写一节；条目号仍按「只加不删」各占一个（§2.85–§2.91），排序位 37.4 / 37.5 / 37.6 / 37.7 / 37.8 / 37.9 / 37.91 追加在 S2a 四件之后（清单末位；既有 87 件的位次不动）。设计依据：`docs/design/mcp-surface-final-spec.md` §2.2 与 §8 S2。

**一句话**：把 session / driver / delivery / release / executor / dispatch / program 七域的 **19 件逐动作旧工具收进 7 个域工具** —— 一个工具 + `action` 参数选动作。**新旧并存金丝雀**：旧工具一个不删、签名与行为逐字不变；域工具的回执 = 对应旧工具的回执（经同一道方言层 + schema 门 + handler，JSON-RPC 整帧逐字节一致，`src/stratix-gateway/mcp/__tests__/domain-tools-s2b.test.ts` 的对账表钉住 24 条：读面 / 拒收面同宿主 17 条 + 写面孪生宿主 6 条 + 会话写面真链路 1 条）。

**action → 旧工具映射**（§2.2 列了但旧面没有实现的 action —— `session.diagnose`、`driver.release`、`release.create`（§2.2「本轮新增能力」列）—— 不进枚举，留给新增能力批 §6，不造没有实现的 action）：

| 域工具 | action → 旧工具（规范条目） |
| --- | --- |
| `stratix_session`（5） | `fork` → `stratix_session_fork` · `get` → §2.11 · `interrupt` → §2.12 · `list` → §2.10 · `resume` → §2.13 |
| `stratix_driver`（2） | `claim` → `stratix_driver_claim` · `status` → `stratix_driver_status`（driver 域两件，排序位 1.1 / 1.2） |
| `stratix_delivery`（2） | `merge` → §2.64（`stratix_delivery_merge`，旧面注册在 task 域 verb=merge）· `unmerged` → §2.55（`stratix_unmerged_deliveries`，旧面注册在 task 域 verb=unmerged_deliveries） |
| `stratix_release`（2） | `deploy` → §2.65 · `drift` → §2.76 |
| `stratix_executor`（3） | `probe` → `stratix_executor_probe`（`EXECUTOR_ONBOARD_MCP_TOOLS`，注册在 gateway 组合根）· `verify` → `stratix_executor_verify`（同上）· `capability` → §2.29（`stratix_capability_get`，旧面 domain=capability verb=get） |
| `stratix_dispatch`（2） | `policy_get` → §2.26（`stratix_dispatch_policy_get`，旧面 domain=dispatch_policy verb=get）· `policy_set` → §2.27 |
| `stratix_program`（3） | `create` → §2.41 · `advance` → §2.43 · `get` → §2.42 |

**入参**：`action`（必填，enum 见上表）；其余参数**与旧面逐动作工具同名同义**（广播面同一套驼峰拼写）—— 逐参数说明（用于哪些 action、是否必填、旧面说明）以 `tools/list` 广播的 `inputSchema.properties[].description` 为准，本文不手抄第二份。同名不同形的并集如实取最宽：`stratix_executor` 的 `kind` 在 `probe` 是字符串（单家）、在 `verify` 是字符串数组（多家）⇒ 域面 `type: ["string", "array"]`，精确形状仍由旧工具的门裁决。

**回执**：与对应旧工具**同形**（含 `next` / `poll` 下一跳）。`readOnly` 按本域 action 实况派生：`stratix_executor` 三件全只读 ⇒ 只读；其余六域含写动作 ⇒ 写。`errors` = 各 action 错误码的并集（零新增错误码，全在附录 A 总表内）。

**v3 信封的具名主键（§2.4，按回执实况核对 —— S1 §1.1 口径，不立假契约）**：写面进桥接表 —— `session.interrupt` / `session.resume` / `session.fork` → `sessionId`（源键 `session_id`；fork 回的是**新会话**的 id）、`driver.claim` → `driverName`（源键 `driver`，值即名字）、`delivery.merge` → `taskId`（源键 `task_id`）、`program.create` → `programId`（旧面回执顶层只有 `program` 视图、**没有**平铺的 `program_id` ⇒ S2b 把源改指嵌套的 `program.id`；S1 原指 `program_id` 是核对失准，源键不在载荷里 ⇒ 桥接静默不生效）、`program.advance` → `programId`（源键 `program_id`）。读面（list / get / status / unmerged / drift / capability / policy_get）与无主键动作（`release.deploy` 是一次性动作、`dispatch.policy_set` 回执是 diff 预览）不进表 —— `releaseId` 随 `release.create` 的实现（§6）再立。

**已知的两面差异（仅此一类，与 §2.81 同）**：**未知字段**的拒收 —— 两面同为 `invalid_arguments`、message 同为「参数 X 不是已知字段」；但 hint 列出的「本工具这一层只接受这些参数」在域面是**域级并集键集**、在旧面是该旧工具的键集（域级门先于旧工具的门拒收）。其它路径（必填缺失 / 类型 / 边界 / 不存在 / 相位）文案逐字一致。

**面可见性**：主面 `/mcp` 与副驾面 `/mcp/copilot`（`ATLAS_COPILOT_MCP_TOOL_NAMES` 追加七件）都看得见；worker 面（stdio）看不见。注意：本批把此前**不在**副驾白名单的旧面动作也带进了编排面（driver 两件 / `unmerged_deliveries` / `release_drift` / `executor` probe·verify）—— 设计 §2.2 本就把七域列为编排视图；要收窄就删白名单七行 + 本文副驾面件数 74 → 67。

**错误**：`invalid_arguments`（缺 `action` / 未知 `action` / 未知字段 / 旧工具门的全部拒收）+ 各 action 旧工具的错误码并集。
### 2.85 `stratix_team` / §2.86 `stratix_context` / §2.87 `stratix_field` / §2.88 `stratix_ledger` / §2.89 `stratix_governance` / §2.90 `stratix_vision` / §2.91 `stratix_label`（S2c 域工具化第三批 · task_1798436504035_39 · v1.104）

> 七件同批，复用 §2.81–§2.84 的 `tools/domain.ts` 装配；排序位 38–38.6，给 S2b 并行批预留 37.x 后续位次。旧 83 件逐动作工具与 S2a 四域工具的名字、入参、行为、相对次序不变。

**一句话**：把 team / context / field / ledger / governance / vision / label 七域的 **19 个旧动作**收进 **7 个域工具**。action 枚举只收旧面已有实现：`context.search`、`governance.escalate_get/wait` 等 S3 新能力不进枚举；`claim` / `heartbeat` / `complete` 等 worker 动词不进域工具。`review_submit` 按本批合同点名进入 governance，是 S2a 排除规则的显式例外。

| 域工具 | action → 旧工具 | 读写与主键 |
| --- | --- | --- |
| `stratix_team`（§2.85） | `bootstrap` → `stratix_team_bootstrap` · `create` → `stratix_team_create` · `wizard` → `stratix_team_wizard` · `roster_create` → `stratix_character_create` · `roster_edit` → `stratix_character_edit` · `registry` → `stratix_registry` | 混合读写；前三个 v3 主键 `missionId`（源 `mission_id`），roster 两个为 `characterId`（源 `character_id`） |
| `stratix_context`（§2.86） | `append` → `stratix_context_append` · `compact` → `stratix_context_compact` · `get` → `stratix_context_get` | 混合读写；同一份项目级 context.md，不新增状态 |
| `stratix_field`（§2.87） | `battlefield_snapshot` → `stratix_world_snapshot` · `queue_status` → `stratix_queue_status` · `copilot_status` → `stratix_copilot_status` | 全只读；`battlefield_snapshot` 是 world_snapshot 的域面收编，旧名保留 |
| `stratix_ledger`（§2.88） | `usage_list` → `stratix_usage_list` · `reconcile_report` → `stratix_reconcile_report` | 全只读；不触发对账，不虚构设计中的新 filter / scope 参数 |
| `stratix_governance`（§2.89） | `review_submit` → `stratix_review_submit` · `escalate_report` → `stratix_escalate_report` · `eval_confirm` → `stratix_eval_confirm` | 混合读写；v3 分别为 `taskId`（源 `task_id`）与 `evalId`（源 `loop_id`）；escalate 自 v1.105 起回执带 `escalate_id`（台账行同键，老台账行不回填），`escalate.report / get / wait` 三动进 v3 桥接表（`escalateId`，源 `escalate_id`）—— `escalate_get` / `escalate_wait` 是独立小工具；v1.110 起两者在有 `task.question` 关联时同帧返回 `question{task_id,escalate_id,question,blocking,asked_at,by,pending}`，原文取关联台账，pending 取任务实况 |
| `stratix_vision`（§2.90） | `describe` → `stratix_vision_describe` | 全只读；描述不是已核对事实 |
| `stratix_label`（§2.91） | `define` → `stratix_label_define` 的固定 `action=add` | 写；域 schema 为 `action=define + labels`，不泄出旧面的 add/remove/list 枚举 |

**label 同名 action 的适配**：旧 `stratix_label_define` 自身以 `action=add/remove/list` 选择操作，与域级分发键同名。装配层通过 `fixedLegacyArgs.define={action:'add'}` 在摘掉域 action 后补回旧面固定入参；该固定键不进入域级参数并集与必填清单。域面只收「定义 / 新增标签」，列词表与移除仍走金丝雀旧面，不把 `define` 错传给旧 schema 门。

**共同契约**：域级 schema、逐 action 描述与错误集均从旧 `ToolSpec` 派生；分发后仍经过旧工具的方言层 + schema 门 + handler。默认面回执与旧工具同形，15 条端到端 JSON-RPC 整帧逐字节对账见 `src/stratix-gateway/mcp/__tests__/domain-tools-s2c.test.ts`；19 个 action 全部有真实调用，每域至少两次。v3 仅桥接源码中真实存在的主键；无可靠 id 的读面 / 动作只带 `envelope_at`，不发明主键。

**可见性与计数**：七域进入 `DEFAULT_MCP_TOOLS`（87 → 94）与副驾白名单（67 → 74），worker 白名单仍为 10；`/mcp` 组合根实际 99 件（DEFAULT 94 + 管线 3 + 执行体上架 2）。本批矩阵区标记「**87→18 域收敛完成**（17 域已落地 + program 在 S2b）」，最终确认待 S2b 合并后由编排者统一执行。

**错误**：`invalid_arguments`（缺 / 未知 action、未知字段、旧 schema 门拒收）+ 各 action 旧错误码并集；零新增错误码、HudCommand、持久化表、状态机或第二份任务状态。

### 2.92 `stratix_mission_archive`（v1.112 新增 · mission 域只读面 · task_1798562255951_13）

> **名册挤出后的历史查询面**（只读旁路）—— 编组任务被名册容量挤掉之后，`stratix_mission_status`（§2.6）回 `mission_not_found`；本工具把「名册之外」还能查到的三面拼成一条回执。

**一句话**：查一条**不在名册里**的编组任务 —— 它的终态事实（收尾台账）、名册条目（归档档）、名下交付（生产库 `character_tasks`）都还在，本工具把三面拼起来回给你。

**入参**（三个都可缺省）：

| 参数 | 形状 | 缺省 | 作用 |
| --- | --- | --- | --- |
| `mission_id` | string | 缺省 = 列最近若干条 | 查单条；缺省按收尾时刻倒序列出 |
| `limit` | integer 1..100 | 20 | 列模式条数（被截断时回 `truncated: true`） |
| `instance_id` | string | 缺省 = 不按副本过滤 | 只对**带副本信息**的条目生效（没有副本信息的条目照常返回 —— 判不了 ≠ 判没了） |

**三源**：

| 源 | 落点 | 提供 | 读口 |
| --- | --- | --- | --- |
| 收尾台账 | `<dataDir>/mission-settlements.jsonl` | 终态相位（done / cancelled）+ 收尾时刻 | core 登记处 `MissionSettlementLedgerPort`（登记处缺席时读**同一份文件**的只读读口） |
| 名册条目归档 | `<dataDir>/mission-archive.jsonl` | title / brief 建单值 / unitIds / dependsOn / parentId / createdAt | 本版新建（B 段在终态迁移那一拍追加）；**缺失时优雅降级**（不报错） |
| 名下交付 | 生产库 `character_tasks`（`mission_id` 列） | 名下角色任务（角色 / 状态 / 产出摘要） | **只读**打开（库不在 / 驱动缺席 ⇒ 如实降级并带原因） |

**双源真相口径（写死，不许含糊）**：**名册为准、归档只补历史**。还在名册里的那条字段取名册（回执标 `source: "roster"`）；已被挤掉的取归档（`source: "archive"`）；只有终态事实、连归档条目都没有的（归档面上线前的历史）标 `source: "settlement"`。同一 id 两处都有 ⇒ **以名册为准**，不把归档字段悄悄合进来（**不静默合并**）。

**边界（铁律）**：纯只读 —— 不发命令、不改相位、不写任何文件、不碰生产库（只读打开）；**绝不参与任何关单裁决** —— 关单守门读的是收尾台账（`core/mission/machine.ts` 的 `evaluateParentMissionCompletionWithSettlementRuling`），**读回与关单不同源**（正面写死在 [DATA-RETENTION.md](DATA-RETENTION.md)）。

**保留期**：归档档每副本 512 条（按收尾时刻淘汰最旧并留淘汰水位）；收尾台账与归档档**都会老化** ⇒ **可查深度有界**，不是永久档案。回执的 `sources` 段如实带出各源状态（`ok` / `missing` / `degraded`）、条数与淘汰水位。

**可见性与装配**：进副驾白名单（编排者要用它查被挤掉的历史）；**worker 白名单不开**（worker 面默认不给看编排面读口）。排序位 29.93（mission 域末段，既有工具之间的相对次序不变）。装配在组合根自装 —— `mcp/server.ts` 的 `DEFAULT_MCP_TOOLS` 不在本单写范围内（照管线三件 / 执行体上架两件的既有先例）：主面 `/mcp` 一百零八 → 一百零九件，`DEFAULT_MCP_TOOLS` 本身**逐字未动**。

**错误**：`internal_error`（本进程没有数据目录）。不新增错误码。


## 3. 一致性铁律

### 3.1 投影而非新功能层

**MCP 工具不是新功能，是 core 总线契约的投影。** 所有写操作最终落到既有的 `HudCommand`（`src/core/types.ts` 第 964 行起的联合类型）或既有 app 层服务；MCP **不新增**状态字段、**不新增**持久化表、**不新增**状态机。工具返回的一切都能在 `WorldState`（或其 SQLite 投影）里对上 —— MCP 不持有自己的真相源。最常见的违反形态是"MCP 侧自己记一张表以支持分页"：一旦如此，MCP 的视图就会和战场漂移，而 MCP 是**没有人看**的那一侧，漂移不会有人发现。

| MCP 工具 | 落点 | 说明 |
|----------|------|------|
| `stratix_task_assign` | `HudCommand.task.assign` | app 层 `task-service` 出队执行 |
| `stratix_task_cancel` | `queued` → `HudCommand.task.cancel`；`running` / `awaiting_approval` → app 层注入端口 `TaskService.stopTask` | core 状态机裁决排队取消；受控停止由 app 层执行环裁决（中止那一轮 → 既有 `failed` 收尾） |
| `stratix_task_steer`（v1.46；v1.50 增补；v1.118 增补跨副本） | 普通追加：`HudCommand.task.steer` → app 层注入端口 `TaskService.steerTask`（**跨副本**：给了 `instanceId` ⇒ 走 `McpHost.steerTaskInInstance` → `TaskService.steerTask(taskId, instruction, by, instanceId)`）；补授权：`McpHost.authorizeTaskPaths` → `TaskPathAuthorizationService`（**跨副本**：入参带 `instanceId` ⇒ 任务与编组相位按那一本副本读、写回只写那一本）；墙钟延长：`TaskService.extendTaskTimeout`（**跨副本**：`McpHost.extendTaskTimeoutInInstance`） | 普通追加中止当前轮 + 接一轮；补授权只增量改交付合同、落审计并在原 worktree 复跑 G2；墙钟延长只延不缩。都不新增状态词。跨副本三路都按**任务归属副本**动手（不切界面、不改当前活跃副本、不把别的副本的任务插进当前 live store），driver 按任务归属副本鉴权，见 §2.44 |
| `stratix_mission_create` | `HudCommand.mission.create` + `.assign` + `.confirm` | 内部串起，见 §1.2 |
| `stratix_mission_checkpoint` | `HudCommand.mission.checkpoint` | core 追加一条 append-only 记账（不改相位） |
| `stratix_mission_confirm` | `HudCommand.mission.confirm` | core 状态机裁决（只认 `pending`）；回读核对是否真的落到 `running` |
| `stratix_mission_cancel` | `HudCommand.mission.remove`；放弃出口走 `HudCommand.mission.cancel`（v1.21） | core 守门（只认没开工的 `draft` / `pending`）；撤掉后这条任务从世界态消失；`running` 且挂着未通过需求门的任务经 `mission.cancel` 转 `cancelled`（留墓碑），见 §2.15 |
| `stratix_mission_decompose` | `HudCommand.mission.decompose` | core 一次原子拆解（合同 / DAG / 物化 / 容量 / 写入全在 core，MCP 只发一条命令并投影落库结果，见 §2.21） |
| `stratix_mission_dualtrack` | core 的 `MissionManager.dualTrackMission`（**窄口端口** `McpHost.missionWriter`，非 HudCommand） | core 一次原子双轨派生（轨道校验 / 互异 / brief 四段 / 物化 N 条子任务 / 单位占用投影 / 容量全在 core，见 §2.56） |
| `stratix_dualtrack_synthesize` | 文件面：`McpHost.dataDir` 下的 `<dataDir>/dualtrack/<missionId>/` | 前提判定走 core 的 `checkDualTrackSynthesisReady`；落盘与审计在 MCP 层（core 零 IO），不进 `WorldState`、不进 SQLite，见 §2.57 |
| `stratix_task_discard_delivery` | 文件面：`McpHost.dataDir` 下的 `<dataDir>/delivery-discards.json` + `delivery-discards-audit.jsonl` | 前提判定走 `McpHost.taskResults.get` + `McpHost.deliveryLineage`（与 `stratix_unmerged_deliveries` 同一份并回判定）；归属闸走 `authorizeDriver`（与 `stratix_task_assign` 同一个判定函数）；落盘与审计在 MCP 层（core 零 IO），不进 `WorldState`、不进 SQLite、**不改任务相位**，见 §2.62 |
| `stratix_chat_send` | app 层 `chat-service.send` | 角色会话（非 link 会话） |
| `stratix_session_interrupt` | `HudCommand.session.interrupt` | core 状态机裁决相位（只认 active / idle） |
| `stratix_session_resume` | `HudCommand.session.resume` | core 会话域裁决准入（只认 peer_chat + interrupted）+ 回灌上下文快照 |
| `stratix_character_create` | `HudCommand.character.create` | core 的 character manager 裁决（同名 / 上限 / 合法性）+ 建档即上场（投影战场单位） |
| `stratix_character_delete` | `HudCommand.character.delete` | core 的 character manager 裁决（占用：在任务中 / 在线）+ 同一次 `setState` 里撤下角色与它的战场单位 |
| `stratix_team_create`（v1.87） | `HudCommand.character.create` ×N + `HudCommand.mission.create` + `HudCommand.mission.confirm` | 一句话建队：队形 / 拟名 / 人设 / 护栏由**既有**的团队预览服务产出（app 层 `team-preview-service`），工具层只做「一句话 → 队形模板」的翻译与宿主适配；护栏合同随编组任务 brief 落进世界态（读回口 `GET /api/team-guardrails/:missionId`），见 §2.74 |
| `stratix_team_bootstrap`（v1.100） | `HudCommand.mission.create` + `HudCommand.character.create` ×N + `HudCommand.mission.assign` + `HudCommand.mission.checkpoint` ×(N+4) + `HudCommand.mission.confirm` | 一句话建队向导（一键式）：组合队形（1 编排者 + N 工人 + 1 复核者）+ 超时/预算/审批三档自循环护栏 + 建队事件流（检查点落在编组任务上 ⇒ 看板可回放）；队形解析/人数解析/队形合同全部复用既有事实源，见 §2.78 |
| `stratix_team_wizard`（v1.102） | 经 `runTeamBootstrap`（§2.78 同一条写面：`HudCommand.mission.create` + `HudCommand.character.create` ×4 + `HudCommand.mission.assign` + `HudCommand.mission.checkpoint` ×(N+4) + `HudCommand.mission.confirm`）+ `HudCommand.mission.checkpoint` ×1（目标层 program id）+ app 层 `programService.createProgram`（与 §2.41 同一个口） | 一句话建队向导的行业模板入口：关键词选行业模板（游戏开发队 / 通用工程队，未命中落通用并注明）+ 定死 1 编排者 + 2 工人 + 1 复核者 + 硬编码护栏（返修 3 轮 / 在制品上限 / 真实验证停止条件）+ 目标层 program；建队链不重写（组合 §2.78），见 §2.80 |
| `stratix_dispatch_policy_get` / `stratix_dispatch_policy_set` | app 层 `dispatch-policy-service`（`get` / `preview` / `set`，`src/app/services/dispatch-policy-service.ts`） | 文件型配置面（§2.26 / §2.27，v1.27）：读 / 预览 / 落盘 `<dataDir>/dispatch-policy.json` 并往审计账本追加一行；守门是 core 的 `validatePolicy`（`src/core/dispatch-policy`），不发 `HudCommand`、不进 `WorldState` |
| `stratix_task_enqueue`（v1.29） | `HudCommand.task.assign` + `source: 'pull'` | core 的 task manager 走**入队分支**：不找承接人（占位 `pool:unclaimed`）、落进当前副本、发 `task.enqueued` 而不发 `task.queued`（角色队列的泵不出队）；工具靠状态差分确认落地，见 §2.31 |
| `stratix_task_claim`（v1.29） | app 层 `task-service.claimPullTask`（经宿主端口 `McpHost.claimPullTask`）→ core 的 `TaskManager.claimTask` | **不经 core 命令总线**：读-判-写与同步落库在一个同步段里完成；相位由同一个状态机裁决（只认拉取式的 `queued`），提交前复核互斥 / 软预留 / 依赖，同步落库成功才算认领，见 §2.32 |
| `stratix_task_heartbeat`（v1.29） | app 层 `task-service.heartbeatPullTask`（经宿主端口 `McpHost.heartbeatPullTask`）→ core 的 `TaskManager.renewTaskLease` | 认领持有中才续（到期的租约先被巡检标过期）；不改相位，见 §2.33 |
| `stratix_task_complete` / `stratix_task_fail` / `stratix_task_question`（v1.30） | app 层 `task-service` 的 `completePullTask` / `failPullTask` / `askPullTaskQuestion`（经宿主端口 `McpHost.completePullTask` / `failPullTask` / `askPullTaskQuestion`）→ core 的 `completeTask` / `failTask`（提问不改相位） | **不经 core 命令总线**：持有校验（只对调用方持有的在办 pull 任务生效）+ 读-判-写在一个同步段里完成；`pipeline`（`delivered` / `lastError` / `needs_copilot` / `question` / `commit`）与相位在同一段里落地，见 §2.34–§2.36 |
| `stratix_review_submit`（v1.36） | app 层 `createReviewService` 的 `submitVerdict`（经宿主端口 `McpHost.reviewService`）→ 暂存裁决，评审任务收尾时由同一服务经总线驱动被评审任务 | **不经 core 命令总线**：持有校验（复用 `adjudicatePullTaskHolder`，只对调用方持有的在办 `kind=review` 任务生效）+ 结构归一在一个同步段里完成；驱动（`review_passed` / 返修 / `needs_copilot`）在评审任务交付 / 失败事件里落地，见 §2.37 |
| `stratix_goal_get` / `stratix_goal_propose` / `stratix_goal_advance`（v1.41） | app 层 `createGoalService` 的 `describeGoal` / `proposeGoal` / `advanceGoal`（经宿主端口 `McpHost.goalService`）→ `computeGoalScore` + `advanceGoalRound`（core/goal 纯函数）裁决后写 `WorldState` 的 `task.goal` + 同步落库 + 轨迹 jsonl + 副驾事件包 | **不经 core 命令总线**：读-判-写在同步段里完成；改的是 goal 自己的相位（GOAL_PHASES 四值，任务的 `goal` 字段），**任务相位（TaskStatus）一字不动** —— goal.phase 不是任务相位（§3.2 口径同样适用）；propose 只进内存暂存（不进 WorldState、不落库），采纳权在状态机。泵在门禁 / 评审出口自动走同一函数（一轮只在一处记账），见 §2.38–§2.40 |
| `stratix_program_create` / `stratix_program_get` / `stratix_program_advance`（v1.44） | app 层 `createProgramService` 的 `createProgram` / `describeProgram` / `advanceProgram`（经宿主端口 `McpHost.programService`）→ `advanceProgramRound` + `aggregateProgramScore`（core/goal/program-climb 纯函数）裁决后 upsert programs 表 + 轨迹 jsonl | **不经 core 命令总线**：读-判-写在同步段里完成；改的是 program 自己的相位（GoalPhase 四值，programs 表新实体），**任务相位（TaskStatus）与 E15 的 task.goal 一字不动** —— 叶子分数只读叶子的 goal 轨迹（`readLatestGoalTrailLine`），不推进叶子；挂叶子（`attachTask`）是服务面 / 编组入口缝，不占工具位。泵在叶子结局上报（终态事件）自动走同一函数（一轮只在一处记账），见 §2.41–§2.43 |
| `stratix_mission_halt`（v1.48） | `HudCommand.mission.cancel` | core 状态机裁决（任意**非终态** → `cancelled` 留墓碑）；与界面顶栏「停止任务」同一个动作；叫停**不停**挂载任务（回执报出还在跑的挂载任务），见 §2.45 |
| `stratix_mission_withdraw`（v1.68） | `HudCommand.mission.withdraw-confirm` | core 两层守门：相位机只认 `confirmed`（→ `pending`，可逆回退）；manager 另挡「名下挂载未结算」（core 码 `withdraw-mount-not-settled`，映射 `illegal_transition` 并报清单）；工具回读核对前后相位，见 §2.71 |
| `stratix_mission_reopen`（v1.69；v1.110 增 cancelled 复活） | core 的 `MissionManager.reopenMission`（**窄口端口** `McpHost.missionWriter`，非 `HudCommand`） | `awaiting_review → running` 原路径不变；`cancelled → pending` 走手动 `revive` 并追加 `mission_reopen` 到 `mission-reopens.jsonl`；`done` ⇒ `mission_terminal`，其余非法相位 ⇒ `illegal_transition`；写之后回读核对，见 §2.72 |
| `stratix_mission` / `stratix_task` / `stratix_pipeline` / `stratix_goal`（v1.103） | **不新增落点**：`action` → 上列 36 件旧工具的 handler（`tools/domain.ts` 的 `DOMAIN_ROUTES_BY_TOOL`；分发前摘掉 `action`，其余入参原样交给旧工具的「方言层 + schema 门 + handler」全套包装） | S2a 域工具化第一批：四域工具只是**路由层**，写面 / 读面 / 状态机 / 服务口全部是上列旧工具自己的落点；回执与旧面整帧逐字节一致，见 §2.81–§2.84 |
| `stratix_session` / `stratix_driver` / `stratix_delivery` / `stratix_release` / `stratix_executor` / `stratix_dispatch` / `stratix_program`（v1.104） | **不新增落点**：`action` → 上列 19 件旧工具的 handler（同一张 `DOMAIN_ROUTES_BY_TOOL`；同一套「摘 action 后原样交旧工具全套包装」的分发） | S2b 域工具化第二批：七域工具同样只是**路由层**；v3 信封桥接表按回执实况补 session 三写面 / delivery.merge，并把 program.create 的源改指嵌套 program.id，见 §2.85–§2.91 |
| `stratix_team` / `stratix_context` / `stratix_field` / `stratix_ledger` / `stratix_governance` / `stratix_vision` / `stratix_label`（v1.104） | **不新增落点**：`action` → 上列 19 件旧工具的 handler；label.define 仅固定补旧面 `action=add`，其余入参与包装路径相同 | S2c 域工具化第三批：七域只复用旧 handler 与既有状态；15 条整帧对账 + 19 action 真实调用，见 §2.85–§2.91 |
| `stratix_task_approve` / `stratix_task_reject`（v1.48） | `HudCommand.task.approve` / `HudCommand.task.reject` | core 状态机裁决（只认 `awaiting_approval`）；批准后 app 层 task-service 听 core 的 `task.approved` 事件接手续执行（工具不自己起执行环），见 §2.46 / §2.47 |
| `stratix_task_ask_progress`（v1.99） | 无（读面 + 既有 app 层端口） | **问进度是一个动作、不是一条命令** —— 读面 = 会话库投影（`session_tail` 事件 / 既有 `output_tail`）；投喂支路 = app 层 `TaskService.steerTask`（经宿主端口 `McpHost.steerTask`，与 `stratix_task_steer` 同一份语义）；分派规则在 core（`planAskProgress`）⇒ **不发 HudCommand**、不改任务相位；回执带**分派留证**（能力判定 + 支路 + 内容来源），见 §2.77 |
| `stratix_camera_enter_overview` / `stratix_camera_exit_overview` / `stratix_camera_center` / `stratix_camera_focus_unit`（v1.48） | `HudCommand.camera.overview` / `.exit-overview` / `.center` / `HudCommand.unit.focus` | core **只转发同名 WorldEvent**，世界层落位（core 不持有相机状态，`WorldState` 里没有相机字段）；回执只报「命令已投递」，见 §2.48–§2.51 |
| `stratix_task_result` / `stratix_task_list` / `stratix_task_wait` | app 层 `TaskResultService.get` / `.list` / `.wait`（经宿主端口 `McpHost.taskResults`） | 只读结构化结果信封；单条 / 批量 / 有界等待三种读法，均不改任务相位，见 §2.52–§2.54 |
| `stratix_release_drift`（v1.91） | 无（只读） | **真相源是 git 与运行身份，不是 `WorldState`** —— 读本仓 git 只读面（`rev-parse` / `merge-base --is-ancestor` / `log`）+ `captureRuntimeIdentity()` 的 `commit`（与 `GET /api/health` 的 `health.commit` 同一份）；**不 fetch / 不重启 / 不改任何 git 引用**（执行面仍是 `stratix_release_deploy`）；回执是 git 事实的投影，不进 `WorldState`、不进 SQLite，见 §2.76 |
| 其余只读工具 | 无（只读） | 读 `WorldState` 投影、会话库投影或各自只读服务；完整清单见 §2.0 注册工具矩阵 |

> （`stratix_session_fork` 已上线、规范条目待补 —— 它同样落在既有 `HudCommand.session.*` 面上，不改变本表的投影口径。）
>
> **相机域四件是「投影」的一种例外形态**（v1.48，§2.48–§2.51）：它们既不改 `WorldState`、也不写任何持久化表 —— core 只转发同名 WorldEvent、世界层落位（相机位姿的真相在世界层）。因此这四件的回执**没有任何可在 `WorldState` 里对上的字段**：只报「命令已投递」+ 钳制后的落点（`camera.center`）—— 读不出来的位姿就不编（编一个「镜头已对过去」就是撒谎）。

### 3.2 状态机约束对 MCP 同样生效

**MCP 没有"更宽松的通道"这回事。** 核心状态机在 `src/core/mission/machine.ts` 与 `src/core/task/machine.ts`（纯函数、唯一裁决点），MCP 触发的迁移与 UI 触发的迁移走**同一套**状态机、同一条判定 —— 状态机约束对 MCP 同样生效。

| 约束 | 事实位置 | MCP 侧表现 |
|------|---------|-----------|
| 任务取消只认 `queued`，且不杀在跑的任务 | `core/task/machine.ts` 的 `cancel` 分支 | `task_not_cancellable` + 回当前相位 |
| 编组任务确认只认 `pending` | `core/mission/machine.ts` 的 `decide` 分支 | `illegal_transition`（`stratix_mission_confirm` 对 `draft`（没编组可确认）与已确认过 / 在跑的任务一律拒绝） |
| 编组任务的「撤掉」只认**从未开工**（`draft` / `pending`） | `core/mission/machine.ts` 的 `canRemoveMission` + `core/mission/manager.ts` 的 `removeMission` | `stratix_mission_cancel` 对已确认 / 在跑的任务拒绝（`illegal_transition`；例外：`running` 且挂着未通过需求门的走 `mission.cancel` 放弃出口，转 `cancelled`，§2.15），对终态拒绝（`mission_terminal`）—— 撤任务不等于撤活儿 |
| 带依赖的编组任务在**依赖满足前不被允许确认** | `core/mission/machine.ts` 的 `findMissingDependencies` + `core/mission/manager.ts` 的 confirm 守门 | `stratix_mission_create` / `stratix_mission_confirm` 的 `confirm` 被拒 → 任务停在 `pending`，回执 `blocked_by_dependencies` 报出还差哪几个（**不是失败**：任务已建成） |
| **编组任务只有 `running` 才能被回报完成** | `core/mission/machine.ts` 的 `complete` 分支（仅认 `running`） | 不存在"直接置完成"的 MCP 工具；完成只能由 `running → done` 到达 |
| **拆解过的父任务收尾需全部子任务 done（父聚合验收门）** | `core/mission/manager.ts` 的 `completeMission` 前置 `evaluateParentMissionCompletion`（记录权威：含 cancelled / 记录声明但缺失 / 跨副本子任务） | 不存在绕过聚合门的完成通道；`stratix_mission_decompose`（§2.21）只拆不完成，`stratix_mission_status`（§2.6）的 `aggregation` 读回与这道守门是**同一个函数** |
| **已拆解的父任务不进就绪队列** | `stratix-gateway/mcp/tools/governance.ts` 的 `confirmableReady`：带 `decomposition` 记录的 pending 父任务不列（`stratix_mission_ready` 与 `stratix_copilot_status` 的 ready 段读的是同一份队列、同一口径） | 已拆解的父任务不出现在 ready 清单里（活已分给子任务，自己只做聚合验收）；要确认开工的是它的 pending 子任务，父子关系用 `stratix_mission_status`（§2.6）读回。父任务**不会**在最后一个子任务 done 时自动关单：`complete` 只认 `running`，停在 `pending` 的父任务要先经 `stratix_mission_confirm` 进 `running` 才能 `stratix_mission_complete`，不打算收尾的用 `stratix_mission_cancel` 撤掉 |
| **需要你收件箱是只读投影** | `stratix-gateway/mcp/tools/governance.ts` 的 `needs_you` 拼装（把世界态 / 需求门账本 / 自循环读口翻成入参）→ `core/needs-you` 的 `buildNeedsYouSummary` | `stratix_copilot_status` 的 `needs_you` 段不改相位、不发命令；`action` 只是处理它的工具名与参数（v1.24） |
| **在制上限以调度策略为准**（v1.54） | `core/dispatch-policy/mission-wip.ts` 的 `resolveMissionWipLimit`（逐实例覆盖 → 全局 `limit` → 缺省 2）+ `core/dispatch-policy/validate.ts` 的 `missionWip` 段守门（1..100） | `stratix_mission_ready` / `stratix_copilot_status` 不传 `wipLimit` 时按策略值算 `capacity_available`（调度泵照旧调读口，**泵侧零改动**）；传了 `wipLimit` 以入参为准；策略里没有这一段 = 缺省 2（现行为不变） |
| **自循环的副驾裁决只有 `needs_driver` 能受理，MCP 与 HTTP 是同一落点**（v1.61） | app 层 `eval-optimize-loop.ts` 的 `applyDriverDecision` / `decideForTask`（确认点配对、确认者三方一致、`approval_stale` 绑定校验全在服务） | `stratix_eval_confirm`（§2.61）与 `POST /api/tasks/:taskId/evaluation/confirmation` 调**同一个** `decideForTask` —— MCP 层不写第二套裁决；非 `needs_driver` 回 `eval_loop_not_confirmable` + `details.status`（如实回当前状态，不编）；确认点已不在时裁决零副作用 |
| **任务计划批准 / 驳回只认 `awaiting_approval`**（v1.48；v1.61 驳回可重提） | `core/task/machine.ts` 的 `approve` / `reject` 分支 | `stratix_task_approve` / `stratix_task_reject` 对其它相位回 `illegal_transition`；批准后回 running，驳回保持待批并写 rejectedAt，重提走 core manager 的 resubmitTask |
| **编组任务的「叫停」认任意非终态**（v1.48） | `core/mission/machine.ts` 的 `cancel` 分支（终态守卫在 `applyMissionAction` 入口） | `stratix_mission_halt` 对终态回 `mission_terminal`；**撤掉**（从名册消失、不留墓碑）仍只认从未开工的相位 —— 那是 `stratix_mission_cancel`（§2.15），两件事不同物 |
| 终态不改写历史 | 两个 machine 的终态守卫 | 重复取消 / 重复回报一律拒绝；终态任务不接受检查点记账 → `mission_terminal` |
| 失败不自动重试 | `core/task/machine.ts`（无 retry 动作） | 重派 = 新的一次 `stratix_task_assign` |
| 队列/历史上限 | `MAX_TASKS=100` / `MAX_MISSIONS=100` / `MAX_CHARACTERS=64`（**每副本**口径 = 单副本名册上限；跨副本总量上限另在落库层 `MAX_CHARACTERS_TOTAL`） | 满则拒绝并回 `*_capacity_exceeded`，绝不静默挤掉在办条目（角色名册满 → `invalid_arguments` + hint 先移除不需要的角色，§2.16） |
| **拉取式任务只有 `queued` 能被认领，认领与同步落库是一次原子迁移**（v1.29） | `core/task/machine.ts` 的 `claim` 分支 + `core/task/manager.ts` 的 `claimTask`（一次 `setState`：重读 → 复核 → 同步落库 → 写入） | `stratix_task_claim` 对已被领走 / 已终态 / 不是拉取式的任务回 `task_not_claimable`；同步落库失败时认领**不提交**、任务仍是 `queued`（回 `internal_error`，§2.32）；**租约过期只标认领记录、不改相位**（`expireLease` 分支），过期后续租回 `task_not_claimable`（§2.33） |
| **拉取式任务的结局只能由 worker 显式声明，回合结束不算交付**（v1.30） | `core/task/worker-result.ts` 的 `adjudicatePullTaskHolder` / `adjudicateWorkerRoundEnd`（纯函数）+ app 层 `task-service` 的 `completePullTask` / `failPullTask` / `askPullTaskQuestion` / `endPullTaskRound` / `runPullTaskRound`（v1.32：回合执行环，transport 结束处调回合收尾） | 对非本人 / 非在办 / 非 pull 任务的结局调用回 `task_not_held`（`details.reason`），租约过期的回 `claim_epoch_mismatch`，认领记录带 epoch 而入参 / 唤醒票 / 作用域令牌一处都没给到的也回它（v1.32：fencing 必选）；`source = pull` 的任务 transport 结束时没有显式 complete / fail ⇒ `failed` + `worker_exited_without_result` + `attempts + 1`（阻塞提问挂起时除外；带了这一轮的认领 epoch 而任务已被重新认领 ⇒ 不动）；push 任务不受影响；终态不改写 |

**"非 running 不能被回报完成"要特别说清**：第一期**不提供**任何"把 mission 置为完成"的工具。编组任务的收尾只有一条路径 —— 挂在它下面的角色任务到达终态，由 app 层 `task-service` 的终态回报链（`task_076` 引入的 `missionId` 关联）驱动 `completeMission` / `cancelMission`。MCP 想让一条 mission 收尾，正确做法是派一条带 `missionId` 的任务，而不是找一个"直接完成"的工具 —— 后者若存在，就等于给 MCP 开了一条绕过状态机的后门。

### 3.3 MCP 不暴露的能力

| 不暴露 | 理由 |
|--------|------|
| 未开放的渲染层操作（选择集、小地图、编组槽位、主题色） | 渲染层交互默认只给人用，不暴露实现机制。v1.48 仅按对等账本开放相机总览 / 对中 / 聚焦四件（§2.48–§2.51）；它们只投既有 HudCommand、不暴露镜头位姿。单位坐标仍在世界层，MCP 不把渲染细节另存成真相源 |
| Electron 生命周期（启动、退出、重载、更新） | 桌面壳的操作权属于用户；agent 进程不该有能力关掉用户的应用 |
| 文件系统（读写仓库、读日志文件） / 流式推送（订阅 WorldState 广播） | agent 自带文件工具，Stratix 的磁盘不是共享工作面（文件面也无法做有界广播）；MCP 工具调用是请求-响应，实时流靠轮询快照获得，暴露订阅会带来"连接常驻 + 断线补偿"一整套协议负担 |

一句话：**MCP 暴露"业务动作"，不暴露"实现机制"。**

### 3.4 只读面与写面的分界

- **只读工具**（`stratix_world_snapshot` / `stratix_task_status` / `stratix_task_result` / `stratix_task_list` / `stratix_task_wait` / `stratix_project_list`（v1.65） / `stratix_unmerged_deliveries`（v1.53）/ `stratix_reconcile_report`（v1.74 —— 读最近一次对账的内存快照，**不触发对账**）/ `stratix_mission_status` / `stratix_registry` / `stratix_session_list` / `stratix_session_get` / `stratix_context_get` / `stratix_dispatch_policy_get` / `stratix_capability_get` / `stratix_goal_get`（v1.41）/ `stratix_program_get`（v1.44））：读投影，无副作用，可随时调用、可并发调用。
- **写工具**（`stratix_task_assign` / `stratix_task_cancel` / `stratix_mission_create` / `stratix_mission_checkpoint` / `stratix_mission_confirm` / `stratix_mission_withdraw`（v1.68）/ `stratix_mission_cancel` / `stratix_mission_complete` / `stratix_mission_reopen`（v1.69）/ `stratix_mission_decompose` / `stratix_mission_dualtrack`（v1.56）/ `stratix_chat_send` / `stratix_session_interrupt` / `stratix_session_resume` / `stratix_character_create` / `stratix_character_delete` / `stratix_context_append` / `stratix_context_compact` / `stratix_dispatch_policy_set` / `stratix_label_define` / `stratix_worker_profile_set` / `stratix_task_enqueue` / `stratix_task_claim` / `stratix_task_heartbeat` / `stratix_goal_propose` / `stratix_goal_advance`（v1.41）/ `stratix_program_create` / `stratix_program_advance`（v1.44）/ `stratix_task_approve` / `stratix_task_reject` / `stratix_mission_halt`（v1.48）/ `stratix_dualtrack_synthesize`（v1.56）/ `stratix_eval_confirm`（v1.61）/ `stratix_task_discard_delivery`（v1.62）/ `stratix_delivery_merge` / `stratix_release_deploy` / `stratix_escalate_report`（v1.64）/ `stratix_project_register` / `stratix_project_update` / `stratix_project_archive`（v1.65）：产生状态迁移（或记账写入），须遵守 §3.2 的状态机约束。
- **相机域四件**（`stratix_camera_enter_overview` / `stratix_camera_exit_overview` / `stratix_camera_center` / `stratix_camera_focus_unit`，v1.48）：**既不产生状态迁移，也不写 `WorldState`** —— core 只转发同名 WorldEvent、世界层落位（相机位姿的真相在世界层，`WorldState` 里没有相机字段）。它们是 §3.1「投影而非新功能层」的极端形态：回执只报「命令已投递」，**不报镜头位姿**（报不出来就不编）。

> `stratix_context_append` / `stratix_context_compact` / `stratix_dispatch_policy_set` 是 v1.27 时**仅有的三件不走状态机**的写工具 —— 前两件写的是项目级上下文文件（§2.24 / §2.25），第三件写的是调度策略文件（§2.27），都不进 `WorldState`、不进 SQLite，因此没有「相位迁移」可言；前两件的守门是**内容守门**（单行 / 非空白 / ≤400 码点 / 全文 ≤2000 码点 / 压缩后必须更短），第三件的守门是**活跃 driver 判定**（v1.32 起，SAC FIX2 · A2-2 —— 与 `stratix_task_assign` 同一把尺，不是活跃驱动者连预览的 diff 也不给）加 core 的 `validatePolicy` 逐字段校验，拒绝时文件一个字都不改。
>
> v1.28 起另有 `stratix_label_define` / `stratix_worker_profile_set`（§2.28 / §2.30）**同样不走状态机** —— 它们写的是调度配置文件（`label-vocabulary.json` / `capability-registry.json`），不进 `WorldState`、不进 SQLite，没有「相位迁移」可言；守门同样是**内容守门**（标签形式 / 词表内 / 引用计数 / patch 形状与上限），拒绝时文件一个字都不改。这两件没有状态机可拒，下一段的幂等要求靠「先查后写」保证：往词表里加一个已在词表里的标签 ⇒ 拒（`invalid_arguments`）；同一个 patch 重复发 ⇒ 第二次回 `created: false, changed: []`（值没变），**不产生第二个实体**。
>
> v1.56 起 `stratix_dualtrack_synthesize`（§2.57）**也不走状态机** —— 它写的是合成记录与审计账本（`<dataDir>/dualtrack/<missionId>/synthesis.json` / `audit.jsonl`），不进 `WorldState`、不进 SQLite。守门是**前提守门**（这条编组任务得是双轨派生的、每条轨道都得已终态 —— 判据在 core 的 `checkDualTrackSynthesisReady`，与任何别的读口同一份口径）加**内容守门**（sections / decision 的形状与长度、sourceTrack 必须是真实轨道标签）。它与前两件不同的一点是**不靠「先查后写」保证幂等**：重复调用**有意**产生新版本（`synthesis.json` 覆盖写、version +1、审计账本追加一行）—— 合成记录的「历史」不在文件里，在 append-only 的审计账本里。
>
> v1.62 起 `stratix_task_discard_delivery`（§2.62）**同样不走状态机** —— 它写的是废弃集合与审计账本（`<dataDir>/delivery-discards.json` / `delivery-discards-audit.jsonl`），不进 `WorldState`、不进 SQLite，**不改任务相位**（作废的是「交付」这一层，不是任务本身）。守门是**归属闸**（活跃 driver 判定，与 `stratix_task_assign` 同一把尺）加**前提守门**（这条任务得已跑完、且它的交付**还没并回**基线 —— 判据与 `stratix_unmerged_deliveries` 同一份血统探针，不猜）+**内容守门**（taskId / reason 的形状与长度上限）。它与 §2.57 不同的一点是**幂等走的是另一条路**：重复标记**不产生新版本也不改历史** —— 回执回 `already_discarded` / `changed=false`（原标记的时刻 / 归属 / 理由原样保留），审计另记一行 `outcome=already_discarded`（追得到谁又标了一次）。**不产生第二个实体**：废弃集合按 `taskId` 唯一键存，同一条任务永远只有一条标记。

> v1.64 起**编排原语三件写面**（§2.64–§2.66）**同样不走状态机** —— `stratix_delivery_merge` 做的是 git 合并动作（只读信封门禁 + git，审计落 `<dataDir>/delivery-merges-audit.jsonl`）；`stratix_release_deploy` 做的是重启通道 + health 核对（审计落 `<dataDir>/release-deploys-audit.jsonl`）；`stratix_escalate_report` 写的是升级台账与审计（`<dataDir>/escalations.jsonl` / `escalations-audit.jsonl` + human 落点文件）—— 都不进 `WorldState`、不进 SQLite，没有「相位迁移」可言。守门同是**归属闸**（活跃 driver 判定，与 `stratix_task_assign` 同一把尺）加各自的**前提守门**（merge 的门禁证据只读信封；deploy 的实例归属核对；escalate 的 level 词表与 context ≤500 码点）。失败现场**只保留不清洗**（merge 不 reset / stash；deploy 绝不自动回滚；escalate 审计记不上 ⇒ 账本回退、如实报错），回执 `retryable=false`、由人工接手后重试。

> v1.65 起**项目域三件写面**（§2.69 / §2.70）**同样不走状态机** —— `stratix_project_register` / `stratix_project_update` / `stratix_project_archive` 写的是**项目注册表**（`<dataDir>/project-registry.json`，原子写）与**注册表审计**（`<dataDir>/project-registry-audit.jsonl`，append-only），不进 `WorldState`、不进 SQLite。守门是**前提守门**（注册校验三条：检出必须是 git 仓、检出路径不与其它项目重叠、项目 id 形状合法 —— 判据只有一份，在 app 层 `project-registry.ts`）加**内容守门**（名字非空 ≤120 字 / 车道策略与默认角色形状 / 类型包 ≤64 字）。校验不过 ⇒ **零副作用拒收**（注册表与审计一个字都不改）；兼容别名层同步失败 ⇒ **整个登记回滚**（注册表写回旧内容）—— 半登记的项目比没登记更难查。

**幂等要求**：同一个写调用重复发出，第二次应被状态机以明确错误码拒绝（`illegal_transition` / `task_not_cancellable` / `mission_not_found`），**不得产生第二个实体**。MCP 不提供"幂等键"机制 —— 重复调用产生重复实体的风险，由"模型用回执里的 id 去查、去取消"来消解，而不是靠服务端猜。

> **拉取式认领是这条要求的例外（v1.29，§2.32）**：重复**认领**不产生第二个实体，但回的不是错误而是**同一份回执** —— 同一张唤醒票重复调用、或同一 worker 已有在办任务时再调，拿到的都是那一次认领的结果（票是一次性凭据，重放拿回同一份，调用方不必区分「刚领到」与「重放」）。入队（§2.31）仍是上面的通则：`stratix_task_enqueue` 不带幂等键，重复调用产生重复任务。

### 3.5 任务工作区回收口径

> **v1.52 新增（task_1797157995728_13）**。这一节约束的是**读口**：工作区（git worktree）被回收之后，
> `stratix_task_result` / `stratix_task_list` 仍然返回**完整的结果信封与 workspace.diff** ——
> 读口不依赖工作区是否还在盘上。

**背景**：每条任务建一条独立 worktree，终态后一律保留（`retain=true`）。2026-12-07 实测专用仓库
`git worktree list` 320 条，其中 243 条是 task-workspaces 下的任务工作区，绝大多数分支早已合并进
master 或整轮回滚 —— 每条都拖慢 git 的 worktree 枚举 / gc / status，还占着分支名。

**回收判据（单一判据，纯函数）**：判据住在 `@stratix-rts/task-engine` 的 `decideWorkspaceReclaim`
（app 层只负责把事实查出来喂进去），四条同时成立才回收：

| 条件 | 口径 | 为什么 |
|------|------|--------|
| 任务终态 | `completed` / `failed` / `cancelled`（任务真相源读到的相位，不是登记处里的 outcome） | 还在跑 / 还在审批的工作区随时要接着干 |
| 结果信封已被读走 **或** 超过保留期 | 保留期复用 `<dataDir>/workspace-gc.json` 的 `retainDays`（缺省 7 天） | 没人读走结果就删现场 = 提前清掉还没人验收的东西；超期则不再等 |
| 非显式 retain | 只有**显式** `workspace.retain = true` 才受保护；缺省保留的工作区照样会被回收 | 人工说「别删」优先于一切自动策略 |
| 无在途租约 | 执行环还持着租约 ⇒ 跳过 | 收尾中的现场不许动 |

**动作**：分支**已合并进 base** ⇒ 连分支一起删；**未合并** ⇒ 只删工作区、分支留着（那是没合并的成果，
删了就没了）；工作区目录形状不合规（不在 `<dataDir>/task-workspaces/<taskId>/worktree*` 之内）⇒
跳过且**不删**（登记损坏也不删根外任何东西）。

**现场保全（读口保证的前提）**：回收**之前**把现场保存物留在 `task-artifacts/<taskId>/` ——
结果信封快照（`envelope.json`）、`workspace.diff`（+ `uncommitted.diff` / `untracked.txt` /
`status.txt`）、`session.log`。回收后读口读的是这些快照，**不是**工作区目录 ⇒
`stratix_task_result` / `stratix_task_list` 的信封、`changes`、`artifacts.diffPath` 与回收前一致。

**入口**：本版本**不开 MCP 工具** —— 回收是运维动作（删盘、删分支），不是 agent 的业务动作
（§3.3「MCP 不暴露实现机制」）。入口是 app 层服务（`planTaskWorkspaceReclaim` 干跑 /
`executeTaskWorkspaceReclaim` 真执行）与 CLI（`src/app/services/task-workspace-reclaim-cli.ts`，
默认干跑）。干跑清单与真执行走**同一条**判据路径 ⇒ 清单与实际动作不会漂移。

**与既有工作区 GC 的分工**：GC（`gcTaskWorkspaces`）按「保留期 + 容量上限」删盘、**不删分支**；
本节的回收按「终态 + 信封被读走」删盘**并**按「是否已合并进 base」决定删不删分支。两者共用同一把
删盘形状尺（`managedWorkspaceDirectory`）与同一份保留期配置。

**gateway 产品路径的调度参数（配置面 · @since task_1797613105450_7）**：上面那个回收入口是
app 层服务 + CLI（运维手动跑）；gateway **产品路径**那条（开机跑一次 + 周期清扫，判据在
`src/stratix-gateway/service/retained-workspace-reclaim.ts`）的调度参数由组合根
（`src/stratix-gateway/index.ts`）在 boot 时传下去：

| 配置键（`GatewayServiceOptions.retainedWorkspaceReclaim`） | 含义 | 缺省 |
|---|---|---|
| `enabled` | 完全不跑回收（嵌入式 / 单测用） | 跑（开机一轮 + 周期清扫） |
| `intervalMs` | 清扫周期（毫秒）；`0` = 只在开机跑一次 | 30 分钟 |
| `graceMs` | 静默期（收尾后多久才回收） | 30 分钟 |
| `limit` | 单轮回收上限 | 200 |
| `dryRun` | 只列清单不删（排障用） | 真删 |
| `honorExplicitRetain` | 是否认「显式 `retain` ⇒ 永不动」 | 认（true） |
| `branchSweep.deleteBranches` | 分支清扫删支闸：回收工作区时**真删**其未合并分支 | 关（false = 只出清单不删） |

- **缺省零变化**：不配置 ⇒ 组合根**一个键都不传给 boot** ⇒ 行为与现状逐字一致
  （`boot.ts` 的选项块早已存在，此前是「谁都不传」⇒ 开关在真机上是死代码 ——
  `reports/ops/workspace-reclaim-stall.md` §4 修法②；本条把它接上）。
- **运维口径开关**：`honorExplicitRetain: false` ⇒ 显式 `retain` 的工作区也进回收考察
  （存量批量清理用）。**只接线不启用** —— 何时真跑属 owner 拍板后的运维动作。
- **环境变量后备**：`STRATIX_RECLAIM_HONOR_EXPLICIT_RETAIN`（`0/false/no/off` = 关）——
  真机是 systemd 用户级服务，组合根的显式入参没人传，只有环境变量能让部署方够到这个开关。
  显式入参优先于环境变量；认不出来的值按「没配置」处理（不猜、不改生产口径）。
- **删支闸开关（`branchSweep.deleteBranches` · @since task_1797643767869_3）**：回收工作区时
  **真删**其未合并分支（缺省关 = 只出清单不删，设计稿 §4.3）。**环境变量后备**：
  `STRATIX_RECLAIM_BRANCH_SWEEP_DELETE`（`0/false/no/off` = 关）—— 口径同 `honorExplicitRetain`：
  显式入参优先于环境变量；认不出来的值按「没配置」处理（不猜、不改生产口径）。
  `branchSweep.limit` / `gate2Enabled` 不从配置面接（gate2 0 正样本不放闸）。
- 翻译与接线的实现：`src/stratix-gateway/service/retained-workspace-reclaim-config.ts`
  （纯函数，判据本体与 boot 选项定义一字未动）。

### 3.6 编组相位语义：运营死因改道（v1.82 新增 · mission_1797729295653_32）

**这一节记的是**「编组任务（mission）的相位在什么情况下会回 `pending`」——
工具面**零新增**（tools/list 七十六件不变），但**一个既有工具的行为口径变了**。

**问题**：角色任务 failed 时，既有语义是**连坐** —— 编组任务被打成 `cancelled` 墓碑。
但有三类失败的死因在**环境 / 预算 / 时序**，不在「这单做砸了」：

| 分类码 | 归因 | 真机实证 |
|---|---|---|
| `spawn_failed` | 车道拉起失败（CLI 压根没起来，worker 一步没跑） | `mission_1797729184028_24` |
| `timeout` | 墙钟截断（3600s 到点） | `mission_1797712759344_10` |
| `output_budget_exceeded` | 输出预算耗尽（误配预算 60） | `mission_1797679097860_13` |

**白名单成员（运营死因名单，单源）**：`spawn_failed` / `timeout` / `output_budget_exceeded`
（`OPERATIONAL_FAILURE_CODES`，`packages/task-engine/src/mission-deferral.ts`）。
`idle_timeout` **不在**名单里 —— 它另有治理语义（通道病自动改道 → `awaiting_review` +
改道计数 + 达上限转人工），挪进来会丢掉那道守门。

**相位语义（改道条件）**：失败分类码 ∈ 名单 **且** 该编组下**无其他在办挂载任务**
（在办 = `running` / `awaiting_approval`）⇒ 编组相位**回 `pending`**，**保留 brief / units / labels**；
同编组下还有在办挂载任务 ⇒ **相位不动**（那一单死因不连坐，但整条编组继续跑）。

**改了哪个工具的行为**：

| 工具 | 变化 |
|------|------|
| `stratix_mission_confirm`（§2.14） | **入参 / 返回形状 / 迁移规则一律不变**（仍只认 `pending` → `running`）。变化在**可确认的来源变多了**：`pending` 现在还可能是「运营死因改道」退回来的 ⇒ 父会话可对**同一条编组任务**再次确认并重派（同一份 brief、同一批单位），不必重建编组 |
| `stratix_mission_status`（§2.6） | 读回**不变**（相位仍是既有词表 `draft` / `pending` / `confirmed` / `running` / `awaiting_review` / `done` / `cancelled`）。改道后的编组读回来是 `phase=pending` + 检查点里一条含 `mission_deferred` 的留痕 |
| `stratix_mission_cancel`（§2.15）/ `stratix_mission_halt`（§2.45） | **不变**（撤掉 / 叫停的相位守卫逐字未动） |
| 其余全部工具 | **不变**（工具名 / 入参 / 语义 / 返回形状全不变；未新增错误码 / HudCommand） |

**审计事件名**：`mission_deferred`（编组任务的检查点留痕里；文案同时带死因分类码、任务 id、编组 id）。
同编组下还有在办任务而**未改道**时，留痕文案**不含**这个事件名（没改道就不冒事件名）。

**其余 failed 的连坐语义逐字不变**：交付验收失败 / 越界 / 零改动 / 限流 … 仍然
「任务 failed ⇒ 编组任务 `cancelled`」。

**判据与写面**：判据（名单 + 改道条件）住在 `@stratix-rts/task-engine`
（`missionDeferralDecision` / `applyMissionDeferral`）；编组账的写入只有一处
（core 的 mission manager 的 `deferMission`）；app 层 `task-service.ts` 只做编排，
**不走**那条会把编组打成 cancelled 的回报路径。真实宿主（desktop / gateway）都把整个 core
mission manager 当窄口传进 `missionReassign` 端口 ⇒ 自动接线，组合根零改动。

治理口径见 [docs/MISSION-GOVERNANCE.md「运营死因改道」小节](MISSION-GOVERNANCE.md)。

### 3.7 worker 侧合同修订回路（v1.84 新增 · mission_1797734977554_72）

**缺口**：派单合同（`allowedPaths`）漏列了 worker 必须写的落点时，SPEC 的逃生口是「先
`stratix_task_question` 请父会话裁决」。但 `stratix_task_question` 是**网关 MCP 协议工具**，
worker 会话工具集里没有它（worker 侧没有 MCP 客户端接线）⇒ 那句逃生口对 worker 是**死信** ⇒
worker 只能硬写 ⇒ 交付审计 `write_scope_violation` ⇒ 编组任务连坐 cancelled。

**回路（三段，全部复用既有面，不新增工具 / 不新增错误码）**：

| 段 | 谁做 | 落点 | 既有面 |
|---|---|---|---|
| ① 提问 | worker | 自己工作区的 `.stratix-scratch/contract-question.json` | 落盘（该目录已被写范围审计豁免、`.gitignore` 忽略、收尾清理） |
| ② 拾取 | 派单泵（每拍） | 抬成一条**真提问** | 拉取式任务走 `askPullTaskQuestion`（§2.36 的记账路径：持有校验 + `task.question_asked` 事件 + `pipeline.question` + 阻塞的 `stage = needs_copilot`）；派单式任务挂同一形状的 `pipeline`（同一份纯函数 `pipelineAfterQuestion`） |
| ③ 裁决 + 回传 | 父会话 → 派单泵 | 合同扩域 + 回执 | 父会话用 `stratix_task_steer` 的补授权模式（`allowed_paths` + `reason` + `by`）⇒ `TaskPathAuthorizationService` 改合同 + 复验 G2 + 落授权审计（§2.44）；泵看到写范围已覆盖所请路径 ⇒ 写 `.stratix-scratch/contract-answer.json`（`granted` / `partial`）｜**跨副本闭环（@since task_1798725039410_7）**：worker 在 **world 工作区**落盘提问时，那条任务不在界面当前站的那本副本里 ⇒ ① 泵经跨副本任务读口（`readInstanceTasks`）**看得见**那条提问；② 父会话在 sandbox 侧用 `instance_id = world` 补授权（§2.44 跨副本分路）；③ 扩域写回 **world 那本副本**（镜像桶），G2 仍在原 worktree 复跑；④ 泵经跨副本流水线写口（`writeInstanceTaskPipeline`）清位；⑤ **回执按各副本任务自己的登记工作区路由** ⇒ 写回**原 world 工作区**（不是 sandbox 的）。全程**不** `project.enter` / `project.exit`（不切副本） |

**父会话可见面**：`pipeline.stage = needs_copilot` + `pipeline.question` ⇒ 「需要你」投影
（`stratix_copilot_status` 的 needs_you 段，类别 `task_question`）—— 与 worker 直接调
`stratix_task_question` 的可见面**逐字同款**（同一个投影、同一个 kind）。

**与「合同↔验收一致性预检」的关系（互补，互为兜底）**：预检（v1.83，§2.2）管**派单方**的合同
缺口 —— 派单那一刻就能从验收命令 / 交付要求反推出强制触点；回路管**worker 侧**才发现的缺口 ——
合同漏列的落点要等干活时才知道。预检的报告文案现在显式指向本回路为运行时兜底。

**权限面**：提问文件必须落在**该任务自己的工作区**且 `task_id` 与本任务一致（串号即拒）；
所请路径按合同补授权同一把尺校验（绝对路径 / `..` / 反斜杠 / `.git` 一律拒）；拉取式任务
还要过持有校验（只有当前认领持有者能问）。**被拒的提问有留痕**（`<dataDir>/task-artifacts/<taskId>/contract-questions.jsonl`）。

**留痕有界（v1.85 补 · R2 返修）**：同一个拒绝码最多留 `MAX_CONTRACT_QUESTION_ATTEMPTS`（3）段，
到顶后静默（换一个拒绝码 = 新的一段，重新计预算）。
why：提问文件是 **worker 写的**，泵**不替人删证据**（文件留着不动）⇒ 一个写坏的文件会一直躺在
盘上 ⇒ 若每拍都写一行留痕 + 报一次警，这条 jsonl 与告警流就是**无界增长**（10 秒一拍 ⇒ 一天
8,640 行/条任务）⇒ 真告警被淹掉、审计文件撑大。口径与「抬升被拒」那条路同款（那边本来就有界）。

**边界**：本回路只管「提问能被父会话看见 + 裁决能落地 + 回执能回到 worker」；**扩域本身**由既有
补授权通道裁决（父会话仍是唯一裁决方，worker 不自批）；不动 forbiddenPaths（红线不动）；
不改任何工具的入参 / 返回 / 错误码（tools/list 七十六件不变）。

### 3.8 编组相位语义：交付状态维度（failed 交付 · v1.88 新增 · task_1797854573942_16）

**这一节记的是**「角色任务 failed 时，编组任务（mission）落哪个相位」——
工具面**零新增**（tools/list 七十七件不变），但**既有工具的行为口径变了**（多一维判据 + 一条并回通道）。

**缺口**：既有判据**只看失败分类码**（答「谁的责任」），看不见**交付状态**（答「留下了什么」）——
两维合起来才是完整的相位判据。真机三连：

| 真机 | 形状 | 旧口径 | 新口径 |
|---|---|---|---|
| R1（`task_1797853659237_7`） | dsh 车道凭据缺失 ⇒ `nonzero_exit`、**零改动零快照** | `abort` ⇒ 编组连坐 `cancelled` 墓碑 | `pending`（可再次确认重派）—— 零交付没有可复核的东西，连坐是误伤 |
| m35（`task_1797849834803_21`） | 门禁全绿后死在「写交付报告」步（墙钟判死）、**快照已成形** | 运营死因改道 ⇒ `pending`（成果被留在原地、重派等于重跑一遍），父会话靠手工 `git merge` + `rescue=true` 补台账才并回 | `awaiting_review`（不重派、不连坐）+ 交付可经 `stratix_delivery_merge merge_failed=true` **原生并回** |
| m5-R1（`task_1797822442958_5`） | 墙钟判死、**零交付** | 运营死因改道 ⇒ `pending` | `pending`（既有口径逐字不变） |

**判据单源**：`src/core/mission/failed-delivery-disposition.ts`
（`failedDeliveryState` 判三态：`formed` 快照成形 / `none` 零交付 / `unknown` 判不了；
`missionDispositionForFailedTask` 出最终档位）。分类码维的判据**一个字没动**
（`packages/task-engine/src/mission-machine.ts` 的 `missionDispositionForTaskFailure` 与
`packages/task-engine/src/mission-deferral.ts` 的 `OPERATIONAL_FAILURE_CODES`）——
新维度只**追加**档位，既有档位在没有新事实时逐字不变。逐条判据表与 file:line 出处见
[MISSION-GOVERNANCE](MISSION-GOVERNANCE.md)「failed 交付的编组相位判据（交付状态维度）」小节。

**相位词表不变**（`draft` / `pending` / `confirmed` / `running` / `awaiting_review` / `done` / `cancelled`）——
只是「哪些 failed 会落到哪个相位」的判据多了一维。

**交付事实不止「有没有提交」这一条**（v1.88 补 · @since task_1797854573942_16）：
复核对每次失败还能给出两条**更硬**的事实，两条都进判据（判据单源同上一段那个文件）：

| 事实 | 含义 | 效果 |
|---|---|---|
| 内容级判空（`hasContent=false`） | 复核说**改动清单是空的** | 内容比提交数权威 ⇒ 哪怕分支上长过一个**空提交**（`head ≠ base`），这份交付仍算**零交付** ⇒ 回 `pending` 可重派 |
| 交付级门禁红（`gateFailureCode`） | 验尸 / 交付复核把**这份交付**判死了 | 被否定的交付不落待复核 ⇒ 照旧连坐 `cancelled`（任务级分类码看不出门禁红时，这条事实兜底） |

两条事实**只在复核真跑过时**才有值（null = 判不了 = 落回既有结论）。

**改了哪个工具的行为**：

| 工具 | 变化 |
|------|------|
| `stratix_mission_confirm`（§2.14） | **入参 / 返回形状 / 迁移规则一律不变**（仍只认 `pending` → `running`）。变化在**可确认的来源变多了**：零交付的 failed 也会把编组退回 `pending` ⇒ 父会话可对**同一条编组任务**再次确认并重派 |
| `stratix_mission_status`（§2.6） | 读回**不变**（相位仍是既有词表）。改道后读回来是 `phase=pending` + 检查点里一条含 `mission_deferred` 的留痕；快照成形那次读回来是 `phase=awaiting_review` + 一条指名交付提交的留痕 |
| `stratix_delivery_merge`（§2.64） | **新增一个可选入参** `mergeFailed`（布尔，缺省 false）⇒ failed 交付的**原生并回**通道（§2.64 新增段落）；既有 completed 主路与 `rescue=true` 窄门**逐字不变** |
| `stratix_unmerged_deliveries`（§2.55） | 扫描窗口**多看 failed 结果**（此前只扫 `done`）：失败但有快照的交付也进清单；并回后（台账行）随即被排除 |
| `stratix_mission_cancel`（§2.15）/ `stratix_mission_halt`（§2.45） | **不变**（撤掉 / 叫停的相位守卫逐字未动） |
| 其余全部工具 | **不变**（工具名 / 入参 / 语义 / 返回形状全不变；未新增错误码 / HudCommand） |

**留痕**：零交付改道记检查点（文案含 `事件=mission_deferred` + 死因分类码 + 任务 id + 编组 id）；
快照成形那次记检查点并**指名交付提交**（审计链不许只说「有交付」）。两档都**不连坐 `cancelled`**。

**边界**：判据要落在**终态也拿得到的事实**上（登记处结算落点的 head 提交 vs 基点）——
拿不到事实的调用方（老信封 / 直接调回报面的调用方）一律落回既有结论（`zero_change` ⇒ hold，其余 ⇒ abort），
**判不了 ≠ 判没了**。

### 3.9 合同派生写范围：import 贯通面派生（v1.96 新增 · mission_1798122373512_138）

**缺口**：派单合同的 `allowedPaths` 全靠**人肉枚举**，而「改了谁就必须改谁」这张表
枚举不出来 —— worker 改了 A（合同内），A `import` 的 B（合同外）往往也必须跟着改
（签名 / 类型 / 导出面）。漏掉的那条在 G2 交付审计就是 `write_scope_violation`
⇒ 好交付被冤杀 ⇒ 整轮白烧（_82 R1 实证：worker 必改的 scripts 三件套不在合同）。
既有两条补法都不够：**派单面**的「合同↔验收一致性预检」（§2.2）管的是**派单那一刻**
能反推出的强制触点（验收命令引用的文件、需求点名的落点）—— 「改了谁就必须改谁」
要等干活时才知道；**worker 侧**的合同修订回路（§3.7）是**人工兜底**（父会话逐条裁决，
一轮问一句）。本节把那张表改成**现算**：按 worker 的改动集与 import 图推导派生路径，
与人工白名单合并成**生效写范围**，派生放行逐条留痕可审计。

**派生规则（四条，逐条可审计）**：

| 条 | 规则 | 为什么 |
|---|---|---|
| ① **种子** | 改动集 ∩ 人工白名单（且不在禁止清单内）的文件 | 只有**合同内的改动**才有资格引出别的路径；合同外的改动引出的东西照样判越界 |
| ② **贯通** | 沿 import 边（改动集内部的「A import B」）从种子广度优先，可传递（A→B→C 都算） | 「改了谁就必须改谁」是传递关系（改 A 改 B ⇒ B 的下游也得跟着改） |
| ③ **禁止清单压制优先** | `forbiddenPaths` 盖住的路径一条都不派生 | 补进去会让合同自相矛盾；红线不动 |
| ④ **只开改动集内的面** | 派生路径必须是 worker 真改过的文件 | 不凭空开面；「没碰过就不在范围外」这层含义不变 |
| ⑤ **基点已存在** | 派生目标必须在**派单基点**就存在于仓里（`git ls-tree` 读基点文件树核对） | worker 凭空造出来的新文件**不派生** —— 否则「自己写一条 import」就能把新文件塞进交付；基点文件树读不出来 ⇒ 一条都不派生（放行是往外开面，判不出就不能开） |

**落点**（判定面唯一）：

| 段 | 落点 | 职责 |
|---|---|---|
| 纯判定面 | `src/app/services/task-derived-scope.ts` | 派生规则、import 说明符 → 仓内路径解析、生效写范围合并（零 fs / 零子进程） |
| node 实现 | `src/app/services/task-derived-scope-node.ts` | 读改动集内的 import 图（读盘量有界：只读改动集内的源码文件、单文件 1 MiB 上限、改动集 200 文件上限）、派生求解、台账落盘 |
| 交付审计接线 | `src/app/services/task-delivery-node.ts` | G2 写范围审计前先求派生面 ⇒ 生效写范围 = 人工白名单 ∪ 派生路径 |
| 收尾接线 | `src/app/services/task-workspace-lifecycle-node.ts` | 收尾暂存范围与「写域外交接」单列都吃**生效写范围**（派生出来的贯通面文件必须进 WIP 提交，否则压根不在交付里） |

**留痕（派生放行必须可审计）**：
- 交付审计 JSON 新增 `derivedScope` 键（**仅在确有派生放行时出现** —— 形状不变纪律）：
  `entries`（每条含 `path` / `importedBy` / `specifier` / `chain` 依据链）、
  `derivedPaths`、`truncated`；
- 审计台账 `<dataDir>/task-artifacts/<taskId>/derived-scope.jsonl`（append-only，一行一条）：
  历次派生放行的流水（哪条派生路径 ← 哪个改动文件引出、说明符原文、依据链）；
- 生效写范围落在审计的 `writeScope.allowedPaths` 里（人工白名单 ∪ 派生路径）。

**边界（红线）**：
- **只补白名单**：`auditTaskWriteScope`（G2 的裁决函数）**一字不改** —— 派生只是把该并进
  白名单的那几条并进去；`forbiddenPaths` 判定、失败码词表（`write_scope_violation` 等）
  逐字不动；与 import 图无关的真越界路径**照旧拒收**；
- **判不出 ≠ 判没了**：读盘失败 / 改动集过大（扫读被截断）⇒ 按「无派生」继续，
  门禁照旧判（派生是白名单的补充，不是放行口）；截断事实记进 `derivedScope.truncated`；
- **派单受理面不变**：§2.2 的合同一致性预检、续 WIP 派单预检（碰撞检测语义）、
  §3.7 的 worker 侧合同修订回路**逐字不变** —— 本节是**事后**派生（交付审计 + 收尾暂存），
  不改派单那一刻的合同形状；
- **工具面零变化**：`tools/list` 件数不变、零新错误码、零入参变化。


---

## 4. 扩展规范

### 4.1 工具注册表架构

工具面由一张**注册表**统一描述，新增工具 = 注册一条，不改既有工具。

| 注册项（ToolSpec）字段 | 说明 |
|------|------|
| `name` | `stratix_<域>_<动词>_<资源>`，全局唯一，`snake_case` |
| `domain` / `verb` | 域前缀与动作词（域表见 §4.2） |
| `description` | 按[附录 B](#附录-bdescription-写作模板)写全四要素 |
| `inputSchema` | JSON Schema；必填项少、可选项多、每个参数带 `description` |
| `handler` | 实现：把参数翻译成既有命令/服务调用，返回信封 |
| `errors` | 该工具可能返回的错误码子集（必须 ⊆ 附录 A 总表） |
| `readOnly` | 是否只读（只读工具可被客户端缓存、可并发调用） |

**分层**（建议结构，实现时对齐仓库既有分层习惯）：

```
src/stratix-gateway/mcp/
├── server.ts      # MCP server 实例装配（协议层）
├── registry.ts    # 工具注册表：ToolSpec 集合 + 按名查找 + 确定性排序（注册时包 schema 门）
├── validation.ts  # 运行期 schema 校验门（v1.15：有界 JSON Schema 子集校验，纯函数）
├── envelope.ts    # 成功/失败信封与错误码映射（附录 A 的唯一实现处）
├── transport/     # stdio.ts（stdio）· http.ts（Streamable HTTP，仅 JSON；GET 回 405 —— 第一期不提供 SSE 推送端点）
└── tools/         # world.ts · task.ts · mission.ts · chat.ts · registry.ts（按域一文件）
```

**注册表的确定性**：`tools/list` 按每件工具自己的**排序位**（`ToolSpec.order`）返回（不是注册顺序、不是文件顺序）；同位再按 `name` 码位序兜底。顺序稳定 = 客户端提示词缓存稳定。排序位与本文档条目号是两套编号（见 §2.0）。

**运行期 schema 门（v1.15 起，task_201_06）**：`inputSchema` 不只是广播给客户端的文档 —— 注册表在**注册时**用统一校验门包装 handler（`registry.ts` 的 `registerTool` → `validation.ts` 的 `withSchemaValidationGate`），HTTP（`/mcp`）、stdio（`stratix-mcp`）、Atlas Copilot（`/mcp/copilot`）与一切经注册表的调用共享同一道门。执行规则：

| 规则 | 说明 |
|------|------|
| 校验的 schema 子集 | 顶层/嵌套 `type: object` 与 `properties` / `required` / `additionalProperties`；`string` / `integer` / `number` / `boolean` / `array` / `object` / `null`（含 `type: ["string","null"]` 联合）；`enum` / `items` / `minimum` / `maximum` / `minLength` / `maxLength` / `maxItems`；`additionalProperties: true` 的显式自由对象（Atlas 自由 input 合同，不误伤） |
| `default` 只是元数据 | 校验器**不注入缺省值、不修改 arguments**；缺省回落仍是 handler 内既有读取器的职责 |
| 未知字段最优先 | `additionalProperties: false` 的层（顶层与嵌套同规则递归）上，未知字段在 `required` / 类型检查**之前**拒绝；错误指名道姓（含嵌套路径，如 `children[0].brief.extra`），码为 `invalid_arguments`（业务信封 + `isError`，不进 JSON-RPC error 层） |
| 显式 null 由 `type` 决定 | `required` 判键是否存在（键值 `undefined` 视同缺失）；显式 `null` 只有 type 声明了 `'null'` 才合法 |
| 长度按码点 | `minLength` / `maxLength` 按 Unicode 码点计数（与各 handler 的既有口径同一把尺），不是 UTF-16 code unit |
| 有界校验 | 递归深度固定上界（现实现 8 层，现役最深 3 层），只报告**首个**错误；零 npm 依赖、零 IO、纯函数 |
| 入口归一 | 非 object 的 `tools/call arguments` 先按协议归一为 `{}` 再过门（缺 `required` 报 `invalid_arguments`，不崩） |
| 逐参数提示 | `ToolSpec.argumentHints`（可选，键 = 顶层参数名）：违约路径落在那个参数上时，把该参数的补充说明**追加到错误 hint**（如 `stratix_mission_create` 的 `units` 传了对象数组 ⇒ 补「须为 `unit_character_` 前缀的战场单位 id，可用 `stratix_registry` 查」）；别参数的错不捎上这句 —— 形状不对的入参到不了 handler，提示素材只能挂在 spec 上 |

契约纪律：不得为绕开门拒收而改工具的公开 schema；`task_assign` 的 `idempotencyKey` / `idempotency_key` 双别名是既有公开合同（两个字段都在 schema 里），不受"拼写变体不静默兼容"影响。工具**不得**再自备第二份字段词表来拒未知字段（历史局部词表已于 v1.15 收敛进统一门）—— handler 内只保留 schema 不覆盖的领域校验（DAG / 数量 / 依赖 / 状态机）。

### 4.2 域前缀与命名位

**v1.103 增量（S2a 域工具化第一批 · task_1798433676158_24）**：新增**域工具**命名形态 `stratix_<域>`（不带动词段）—— `mission` 域 `stratix_mission`（§2.81）、`task` 域 `stratix_task`（§2.82）、`pipeline` 域 `stratix_pipeline`（§2.83）、`goal` 域 `stratix_goal`（§2.84）。动词由入参 `action` 给出（设计 §2.2「一个工具 + action 参数化分发」），`ToolSpec.verb` 因此是整张 action 清单（`create/confirm/…`）而不是单词动词；逐 action 的落点与语义**仍以各旧工具的条目为准**（§2.81–§2.84 的映射表），不另立第二份动词定义。金丝雀期两种形态并存；legacy 形态的退役归 0.3.0（设计 §0 实施目标）。

**v1.104 增量（S2b 域工具化第二批 · task_1798435694482_36）**：同一命名形态 `stratix_<域>` 再添七域 —— `session` 域 `stratix_session`（§2.85）、`driver` 域 `stratix_driver`（§2.86）、`delivery` 域 `stratix_delivery`（§2.87）、`release` 域 `stratix_release`（§2.88）、`executor` 域 `stratix_executor`（§2.89）、`dispatch` 域 `stratix_dispatch`（§2.90）、`program` 域 `stratix_program`（§2.91）。`ToolSpec.verb` 同样是整张 action 清单；**域工具的域名与旧工具的 domain 字段不总是一致**（旧面 `stratix_delivery_merge` / `stratix_unmerged_deliveries` 注册在 `task` 域、`stratix_dispatch_policy_*` 在 `dispatch_policy` 域、`stratix_capability_get` 在 `capability` 域）—— 域工具的域名以 §2.2 的域划分为准，逐 action 的落点仍以各旧工具条目为准（§2.85–§2.91 的映射表）。金丝雀期两种形态并存。

**已占用域**（第一期）：`world`（`stratix_world_snapshot`）、`driver`（`_status` / `_claim`，项目级单活跃驱动者）、`task`（`_assign` / `_status` / `_result` / `_list` / `_wait` / `_unmerged_deliveries`（§2.55 —— 未并回交付只读清单，v1.53） / `_reconcile_report`（§2.73，v1.74 —— **跨重启对账报告只读快照**：最近一次 restore 对账的四桶判定 + 回收建议 + 统计，只读不触发对账）/ `_discard_delivery`（§2.62，v1.62 —— **交付废弃受控标记口**：把一条已完成但还没并回基线的交付宣告作废，留痕 + 可重标 + 能被续 WIP 预检读到；**只作废交付这一层**，不改任务相位）/ `_cancel` / `_steer` / `_approve` / `_reject` / `_ask_progress`（§2.77，v1.99 —— **标准问进度动作**：活体问进度 / 死后验尸的**一个动作**，按执行体能力分派到投喂 / 只读尾 / 验尸 / 兜底四条支路之一，回执带**分派留证**）等，完整清单见 §2.0；`_steer` 见 §2.44 —— **运行中追加指令**：给一条正在跑的任务追加一条新指令，中止当前轮后续一轮，任务相位不变）、`mission`（`_create` / `_status` / `_checkpoint` / `_confirm` / `_withdraw` / `_cancel` / `_complete` / `_reopen`（v1.69），§2.5 / §2.6 / §2.9 / §2.14 / §2.71 / §2.15 / §2.22 / §2.72 —— 编组域的建 / 查 / 记账 + **生命周期收尾**：确认开工、**撤回确认（confirmed → pending 受控回退，v1.68）**、撤掉没开工的、人工关单、**受控重开（awaiting_review → running 返修回路，v1.69）**；`_dualtrack`，§2.56 —— **双轨派生**：把同一份需求派给 2–3 个不同模型族的角色独立解题，一次原子落库）、`dualtrack`（`_synthesize`，§2.57 —— **合成记录落盘与审计**：把双轨两条轨道的对比结论固化成一份合成记录并追加一行 append-only 审计账本；**不做语义合成** —— 结论是调用方裁好的，工具只做确定性的事）、`chat`（`_send`）、`session`（`_list` / `_get` / `_interrupt` / `_resume`，§2.10 / §2.11 / §2.12 / §2.13 —— 会话域的读面 + 写面）、`context`（`_get` / `_append` / `_compact`，§2.23 / §2.24 / §2.25 —— 项目级上下文：读 / 追加 / 压缩）、`character`（`_create`，§2.16 —— **名册供给**：建一个 agent 角色档案，建档即上场；`_delete`，§2.17 —— **名册清理**：删掉一个角色档案，角色与它的战场单位一并撤下；`_edit`，§2.18 —— **名册维护**：改一个已有角色档案的名字 / 人设 / 上下文开关）、`dispatch_policy`（`_get` / `_set`，§2.26 / §2.27 —— 调度策略：读当前生效的策略 / 整份替换，先预览 diff、确认后落盘并记审计）、`label`（`_define`，§2.28 —— **受控标签词表**：加 / 移除 / 列，任务与画像的标签只能取自这份词表）、`capability`（`_get`，§2.29 —— **能力登记表读面**：列摘要 / 读全文）、`worker`（`_profile_set`，§2.30 —— **画像声明写面**：按 key 写能力档 / 模态 / 标签 / 池 / 并发 / 模板）、`camera`（`_enter_overview` / `_exit_overview` / `_center` / `_focus_unit`，§2.48–§2.51 —— **镜头面**：把镜头对到要看的地方；core 只转发同名 WorldEvent、世界层落位（**不持有相机状态** —— `WorldState` 里没有相机字段）、回执只报「命令已投递」；`unit` 域**仍空着** —— `unit.move` / `unit.select` 等留给次批 `mission_1796679285548_11`，本批不预占它）、`vision`（`_describe`，§2.58 —— **视觉面**：把白名单内的截图交给视觉模型看，回一段描述文本；**只读**、无副作用，且**不取代真看图** —— 描述是模型说的，不是已核对的事实）、`usage`（`_list`，§2.60，v1.60 —— **token 用量台账聚合只读面**：总计 + 实例 / 角色 / 任务三维分组，只回聚合不回明细；动词取既有受控词表的 `list`，不新增扩展动词）、`eval`（`_confirm`，§2.61，v1.61 —— **自循环确认面**：给停在 `needs_driver` 的评估-优化自循环交活跃副驾的显式裁决；域内仅此一件 —— 自循环裁决不是任务域的结局申报、也不是编组域的相位操作，归独立域）、`team`（`_create` / `_bootstrap`，§2.74 / §2.78 —— **一句话建队服务端工具面**：一句人话目标 ⇒ 自动选队形模板 ⇒ 批量生成角色 + 落带护栏合同的编组任务；队形 / 拟名 / 人设 / 护栏由既有团队预览服务产出，工具层只做翻译与宿主适配；`_bootstrap` 是**一键式向导入口** —— 组合队形（1 编排者 + N 工人 + 1 复核者）+ 超时/预算/审批三档自循环护栏 + 建队事件流）、无域（`stratix_registry`）。

**预留命名位**：

| 预留域 / 位 | 规划中的工具 | 说明 |
|------------|-------------|------|
| `zone` | `stratix_zone_list` / `_create` / `_enter` / `_status` | **工作区域**。Zone 概念在 v3 已按 D5 砍掉，但"把若干角色圈进一个上下文/工位"是未来明确会有的能力，命名位先留出来，避免将来占用 `stratix_work_*` 或 `stratix_ctx_*` 之类与其它域撞车。**预留 ≠ 已实现**：`stratix_zone_*` 出现即表示该能力已上线，未上线前不得出现同名工具 |
| `pipeline` | `stratix_pipeline_start` / `_status` | 多 agent 流水线（core 已有 `PipelineSpec` 与 `pipeline.start` 命令，`src/core/types.ts` 第 1171 行）—— 第二期候选，第一期不实现 |
| `chat`（扩展位） | `stratix_chat_history` | 拉取某角色的历史消息（游标分页） |

> **已转正（原预留位）**：`stratix_mission_confirm` —— 原为 `mission` 域的预留命名位（"人工确认编组任务（第一期确认权留给 UI）"）；**v1.9 起已实现**（§2.14），预留位转正，命名位按 §4.2 的"预留 ≠ 已实现"规矩撤销占用。

**动作词受控表**：新增工具优先取自 `list` / `get` / `create` / `update` / `assign` / `send` / `cancel` / `start` / `status` / `snapshot` / `search` / `claim`。确需新动词时先在本节登记再用 —— 动词词表膨胀会让"同类工具"失去可预测性。

**已登记的扩展动词**：`describe`（`stratix_vision_describe`，§2.58 —— 让视觉模型看一张受限白名单内的截图，回答一个具体问题）。登记理由：它与 `get` / `snapshot` **都不是同一件事** —— `get` 读的是**结构化事实**（账本 / 世界态 / 会话），本工具读的是**一张图**，而这份读的边界是一整套独立纪律（白名单目录、realpath 防逃逸、魔数判型、字节上限）；`snapshot` 是「把某个东西拍平成一张快照」，方向正好相反（它是**从状态生成图**，本工具是**从图取描述**）。用 `get` 硬套会让模型以为可以拿它读任意文件，而文件面必须被白名单管住。

**已登记的扩展动词**：`checkpoint`（`stratix_mission_checkpoint`，§2.9）—— 在一条编组任务上追加一条 append-only 记账行（不改相位）。登记理由：它是"写一条记账"这一个动作，与 `create`（立任务）、`assign`（派活）都不是同一件事；不登记就得用 `update` 硬套，而 `update` 的语义是"改字段"，会把"只追加不改写"的记账语义说糊。

`edit`（`stratix_character_edit`，§2.18）—— 改一个**已存在**的角色档案的若干字段（名字 / 人设 / 上下文开关）。登记理由：它与 `update` **不是同一件事** —— `update` 的语义是"改字段"（改一条任务的状态、改一条会话的标题），而 `edit` 的语义是"改档"：一次动作里可以同时改多个字段（名字 + 人设 + 开关），改的是**角色这份档案**本身而不是某个对象的某条属性；用 `update` 硬套会把"改一份档案"与"改一条记录"混成一个动词，模型分不清该不该一次性带上多个字段。

`interrupt`（`stratix_session_interrupt`，§2.12）—— 把一条在办会话显式转成"已中断"（并落一条中断标记事件）。登记理由：它与 `cancel`（取消一条排队中的任务）**不是同一件事** —— `cancel` 撤的是一条还没开跑的任务，`interrupt` 叫停的是一场**正在跑**的对话；用 `cancel` 硬套会把"取消排队"与"打断进行中"混成一个动词，模型分不清该在什么时候用哪个。

`resume`（`stratix_session_resume`，§2.13）—— 把一条被中断的会话接回进行中（回灌上文 + 重启轮转）。登记理由：它与 `start`（开一场新讨论）**不是同一件事** —— `start` 是"从头开始"，`resume` 是"从断的地方接着"，后者必须带上文；用 `start` 硬套会让模型以为可以丢掉上下文重开，而那正是"恢复"要避免的事。

`confirm`（`stratix_mission_confirm`，§2.14）—— 把一条**待确认**的编组任务放行开工（`pending → running`）。登记理由：它与 `assign`（派活给具体执行者）**不是同一件事** —— `assign` 派的是"谁去干什么"，`confirm` 放行的是"这条编组本身准不准开工"（core 侧合并了 `decide` + `start`）；也不该用 `start` 硬套 —— `start` 意味着"从头开一件事"，而 `confirm` 是对**已经建好、已经编组、已经挂起等裁决**的那条任务盖章放行，它的前提条件（`pending` 相位）是 core 守门的，模型不必自己判断。

`delete`（`stratix_character_delete`，§2.17）—— 把一个角色档案从名册里删掉。登记理由：它与 `cancel`（撤掉一条还没开跑的活）**不是同一件事** —— `cancel` 撤的是"任务"，`delete` 删的是"角色"；一个角色可能手上一条活都没有（试错留下的废角色），那就没有可 `cancel` 的东西，只能删。用 `cancel` 硬套会把"撤活"与"删人"混成一个动词，模型分不清该撤任务还是该清名册。

`complete`（`stratix_mission_complete`，§2.22）—— 把一条**在跑**的编组任务人工关单（`running → done`），落一个终态。登记理由：它与 `cancel`（撤掉一条还没开工的任务，任务从世界态消失）和 `status`（只读查相位）**都不是同一件事** —— `complete` 是「活儿做完了，盖章收尾」，留下 `done` 的终态历史；也不该用 `update` 硬套 —— `update` 的语义是"改字段"，而这里是走状态机的相位迁移，守门（只认 `running` + 父任务聚合验收）在 core。

`append`（`stratix_context_append`，§2.24 —— 追加一条 append-only 记账行，与 `checkpoint` 同类，但载体是项目级文件而不是某条任务）。登记理由：它与 `checkpoint` 是**同一个动作形状**（只追加一行、不改写既有内容），但**不是同一件事** —— `checkpoint` 记的是「一条编组任务走到哪了」，载体是那条任务；`append` 记的是「这个项目下一轮要知道什么」，载体是跨任务跨会话的 `context.md`。不登记就得用 `update` 硬套，而 `update` 的语义是"改字段"，会把"只追加不改写"的记账语义说糊。

`compact`（`stratix_context_compact`，§2.25 —— 用更短的正文整体替换并把旧文归档）。登记理由：它与 `update` **不是同一件事** —— `update` 改字段，这里是「压短全文且不丢历史」：一次动作里替换的是**整份正文**，同时把旧全文原样归档进 `context-history.md`；用 `update` 硬套会把"改一条记录"与"压短整份上下文"混成一个动词，模型分不清该在什么时候用哪个。

`set`（`stratix_dispatch_policy_set`，§2.27 —— 整份替换调度策略；不带 `confirm` 只预览差异，带 `confirm` 才落盘并记审计）。登记理由：它与 `update` **不是同一件事** —— `update` 的语义是"改字段"（改一条任务的状态、改一条会话的标题），暗示「只传要改的那几个」；而这里的 `policy` 是**完整的一份设定、不是补丁**，这个动作是"把整份配置设定成这样"，与 `update` 的暗示正好相反 —— 用 `update` 硬套会把模型往「只传要改的字段」上带，而那会被内容守门以「缺必填字段」拒收。

`define`（`stratix_label_define`，§2.28 —— 往受控词表里加一个标签 / 移除一个 / 列出全部）。登记理由：它与 `create` **不是同一件事** —— `create` 是「立一个实体」（任务 / 角色 / 编组，有生命周期、有状态迁移），`define` 是「给词表定一个取值」：标签不是一个对象，是别的对象（任务 / 画像）引用的一个**受控取值** —— 加进去只是让它「可以被引用」，移除之前还要先查有没有人引用（否则留下悬空引用）。用 `create` 硬套会让模型以为可以像删任务那样随手删标签。

`set`（`stratix_worker_profile_set`，§2.30 —— 按 key 写一个 worker 画像的声明部分，key 在就合并、不在就新建）。登记理由：它与 `update` / `edit` **不是同一件事** —— `update` 是「改字段」、`edit` 是「改档」且对象**必须已存在**；这里是「按 key 写入一份声明」：不存在的 key 就新建，并且**不碰证据**（证据只由评测写入，这里没有入口）。用 `update` / `edit` 硬套会让模型以为得先有一个「建画像」的工具，而登记一个新 worker 恰恰就是这一步。⚠️ 语序是 `<域>_<资源>_<动词>`（`worker` / `profile` / `set`，与 `stratix_atlas_dispatch_status` 同一语序），与附录 C 模板 `<域>_<动词>_<资源>` 相反 —— 名字由切片合同逐字给定；域登记为 `worker`、动词登记为 `set`。

`steer`（`stratix_task_steer`，§2.44 —— 普通追加是给一条**正在跑**的任务追加一条新指令：中止当前那一轮，按新指令再跑一轮，任务全程仍是 `running`；v1.50 同工具增补 G2 补授权复验分路）。登记理由：它与 `update` / `assign` / `cancel` **都不是同一件事** —— `update` 的语义是"改字段"（改一条任务的某条属性），`assign` 是"派活"（把活交给某个角色），`cancel` 是"撤掉一条还没开跑的活"；`steer` 的普通追加是「活儿已经在跑了，我要当场改口径」—— 它做的是**中止当前轮 + 接一轮**；补授权则只增补交付合同并复验，不中止执行、不重派任务，也不借 `update` 伪装成任意字段修改。

**v1.99 增量（标准问进度 · task_1798252386551_8）**：`task` 域新增 `_ask_progress`（§2.77 —— **活体问进度 / 死后验尸**的一个动作：按执行体能力分派到投喂 / 只读尾 / 验尸 / 兜底四条支路之一；**openclaw 的投喂支路经既有 steer 通道 = 中止当前轮再续一轮（必然续轮重开，v1.107 纠偏口径，见 §2.77 边界）**）；动词 `ask_progress` 登记如下。

`ask_progress`（`stratix_task_ask_progress`，§2.77 —— 问一条任务「现在干到哪了」，回执带**分派留证**：能力判定 + 实际走的支路 + 内容来源）。登记理由：它与 `status` / `result` / `steer` **都不是同一件事** —— `status` 读的是**任务的相位与产出摘要**（世界态投影），`result` 读的是**终态信封**，`steer` 是「**改口径**」（追加一条新指令、要中止当前轮）；`ask_progress` 是「**问一句现在到哪了**」—— 它在活体上可能**投喂**一句固定问句（走既有 steer 通道；**openclaw 走 steer 通道必然续轮重开**——v1.107 纠偏口径，见 §2.77 边界），在不能旁投的执行体上**只读尾部不打扰**，在死体上**验尸读尾**，在读不到尾部时**兜底**回既有 `output_tail`。用 `status` 硬套会让模型以为回执里的尾部是任务属性（其实那是执行体**自己会话存储**的尾巴 —— 配额耗尽这类真因只写在会话里，stdout 一字不提）；用 `steer` 硬套会让模型以为「问进度」就是「追加指令」（那是改口径，不是问现状）。不登记就得让模型在 `status` / `steer` 之间猜 —— 而这两条路各会做错一件相反的事（要么看不到真因，要么把问现状变成改口径）。

**v1.100 增量（一句话建队向导一键入口 · task_1798260696683_40）**：`team` 域新增 `_bootstrap`（§2.78 —— 一句话目标 ⇒ 一键拉起一支队伍：选模板 / 组队 / 装护栏 / 立编组 / 接单开工 / 记事件流，一次动作做完）；动词 `bootstrap` 登记如下。

`bootstrap`（`stratix_team_bootstrap`，§2.78）—— 一句话目标 ⇒ **一键拉起一支队伍并开工**（建档 ×N + 立编组 + 派工 + 接单开工 + 建队事件流），回执直接给出「所选模板 + 角色清单 + 护栏默认值 + 编组任务 id」。登记理由：它与 `create`（**立一个实体** —— 任务 / 角色 / 编组，有生命周期有状态迁移）、与 `start`（**开一场新讨论**，§2.13 会话域）**都不是同一件事** —— `create` 立完就停、不带任何后续动作，而本工具的动作是「一句话 ⇒ 一整套编排链跑完并落到 running」；用 `create` 硬套会让模型以为立完任务就完事（还得多轮手动建档、派工、接单），用 `start` 硬套会把它说成「开一件事」而不是「拉起一支有角色有护栏的队伍」。不登记就得让模型在 `create` / `start` 之间猜 —— 而这两个猜法都少了「组队 + 装护栏 + 记事件流」这三件本工具真正做的事。

**v1.102 增量（一句话建队向导 · 行业模板入口 · task_1798423742012_33）**：`team` 域新增 `_wizard`（§2.80 —— 一句话目标 ⇒ 按关键词选**行业模板**、定死「1 编排者 + 2 工人 + 1 复核者」、带硬编码护栏建队并挂目标层 program）；动词 `wizard` 登记如下。

`wizard`（`stratix_team_wizard`，§2.80）—— 一句话目标 ⇒ **不用懂队形与护栏就拉起一支带行业侧重的队**（关键词选行业模板 + 定死队形与人数 + 硬编码护栏 + 建队 + 目标层 program，回执给出「行业模板 + 角色清单 + 护栏默认值 + 编组任务 id + program id」）。登记理由：它与 `bootstrap`（§2.78 —— **怎么分工**：队形四选一、人数 / 超时 / 预算 / 审批可调）**不是同一件事** —— 本工具回答的是「这支队**为谁活、验收看什么**」（行业模板），且**刻意没有**任何覆盖位；用 `bootstrap` 硬套会让模型以为还得替用户挑队形、调护栏（那正是小白路径要省掉的两步），用 `create` 硬套会漏掉「行业模板 + 护栏硬编码 + 目标层 program」三件本工具真正做的事。

**v1.49 规范补齐（拉取结果三件）**：`result`（`stratix_task_result`，§2.52）是读取一条任务的结构化结果信封，与 `status` 的相位 / 输出摘要不同；`wait`（`stratix_task_wait`，§2.54）是有界等待一条任务到终态并读回结果，与 `get` / `status` 的立即读取不同。`list`（`stratix_task_list`，§2.53）已在受控词表内。这三件均为既有只读工具，本次只补登记，不改变工具面。

**v1.53 增量（task_1797175679268_3）**：`task` 域新增 `_unmerged_deliveries`（§2.55 —— 未并回交付的只读清单）；动词 `unmerged_deliveries`（snake_case 多词动词，与 §2.51 相机 `focus_unit` 同款命名法，资源与动作合一）登记如下。

`unmerged_deliveries`（`stratix_unmerged_deliveries`，§2.55 —— 按副本 / 时间窗列出已完成但尚未并回基线的任务交付）。登记理由：它与 `result` / `list` / `wait` **都不是同一件事** —— `result` 读一条信封、`list` 批量翻信封、`wait` 等一条到终态；`unmerged_deliveries` 是**按血统判据筛过的视图**（`git merge-base --is-ancestor`，只列判成未并回的，判不了的不猜、如实报数）。不登记就得用 `list` 硬套（批量信封不带并回结论，模型只能自己去跑 git —— 那是写口之外不该做的事）。

**v1.74 增量（task_1797418339990_4）**：`task` 域新增 `_reconcile_report`（§2.73 —— 跨重启对账报告的只读快照）；动词 `report` 登记如下。

`report`（`stratix_reconcile_report`，§2.73 —— 读最近一次跨重启工作区对账的报告快照：四个漂移桶 + 回收建议 + 统计，只读）。登记理由：它与 `get` / `status` / `snapshot` **都不是同一件事** —— `get` / `status` 读的是**某一个对象**的现在（一条任务 / 一份策略），`snapshot` 是「把某个东西拍平成一张快照」（拍的是**世界态 / 名册**这类常态结构）；`report` 读的是**一次批处理动作自己的结论书**（对账这件事跑完留下的六桶判定全景）—— 它有起止时刻、有按桶的判定与建议，读的不是对象的属性而是**一次操作的产出**。用 `get` 硬套会让模型以为传个 id 就能查某一次对账（它只回最近一次、无参可传）；用 `snapshot` 硬套会把「世界态快照」与「对账结论书」混成一个词。

**v1.56 增量（方案双轨 · task_1797188373044_1）**：**新增域** `dualtrack`；`mission` 域新增 `_dualtrack`；两个新动词 `dualtrack` / `synthesize` 逐个登记如下。

`dualtrack`（`stratix_mission_dualtrack`，§2.56 —— 把同一份方案需求派给 2–3 个**不同模型族**的角色独立解题，一次原子落库）。登记理由：它与 `create` / `decompose` **都不是同一件事** —— `create` 是「立一条编组任务」（一条解题线），`decompose` 是「把一条大任务拆成有先后依赖的小任务」（依赖是 DAG）；而 `dualtrack` 是「**同一份需求同时派给互不同族的多条解题线**」（轨道之间**无依赖**，且硬要求不同模型族 —— 同族两条轨道合成时退化成「确认」而不是「对比」，机制白做）。用 `decompose` 硬套会让模型以为轨道之间有先后、以为同族也算双轨；用 `create` 硬套只能派一条线，双轨的核心（多线互异 + 原子回滚）就没了。

`synthesize`（`stratix_dualtrack_synthesize`，§2.57 —— 把双轨各轨道的对比结论落成一份合成记录并追加一行审计账本）。登记理由：它与 `complete` / `checkpoint` / `update` **都不是同一件事** —— `complete` 是「活儿做完了，盖章收尾」（走状态机），`checkpoint` 是「在一条任务上追加一条记账行」（不改相位），`update` 是「改字段」；`synthesize` 是「把**对比结论**固化下来」—— 它既不改任何字段、也不改相位，落的是一份**新文件**（`synthesis.json` 覆盖写、version 递增）+ 一行 append-only 审计。用 `complete` 硬套会让模型以为合成完任务就收尾了（合成之后轨道任务还要各自收尾）；用 `checkpoint` 硬套会让合成记录落在任务上（它落在 `<dataDir>/dualtrack/<missionId>/`，是跨重启可回看的落盘件）。

**v1.48 增量（对等缺口首批 · mission_1796679285548_11）**：**新增域** `camera`（§2.48–§2.51 —— 镜头面）；`mission` 域新增 `_halt`（§2.45），`task` 域新增 `_approve` / `_reject`（§2.46 / §2.47）；七个新动词（`halt` / `approve` / `reject` / `enter` / `exit` / `center` / `focus`）逐个登记如下。

`halt`（`stratix_mission_halt`，§2.45 —— 通用叫停：任意**非终态**的编组任务 → `cancelled` 留终态墓碑）。登记理由：它与 `cancel` **不是同一件事** —— `cancel` 撤的是一条**从未开工**的任务（撤掉后从名册消失、不留墓碑），`halt` 叫停的是**任意非终态**的任务（转 `cancelled`、留墓碑）：一个是「这活儿还没开始，删掉」，一个是「这活儿停在这儿，记一笔留痕」。用 `cancel` 硬套会让模型以为叫停后任务会从名册里消失（它不会 —— 墓碑要留着查）；用 `remove` 硬套更糟（core 的 `mission.remove` 只认 `draft` / `pending`，叫停在跑的任务会直接被状态机拒）。

`approve`（`stratix_task_approve`，§2.46 —— 批准一条待批准的执行计划）。登记理由：它与 `confirm`（§2.14 的编组任务放行）**不是同一件事** —— `confirm` 放行的是「这条编组本身准不准开工」，`approve` 放行的是「这个角色交上来的执行计划准不准执行」；也不该用 `update` 硬套（`update` 的语义是"改字段"，这里是走状态机的相位迁移：`awaiting_approval → running`）。core 本来就把 `task.approve` / `task.reject` 分成两条命令 —— 合成一件带枚举参数的工具会让模型分不清"批了"还是"毙了"。

`reject`（`stratix_task_reject`，§2.47 —— 驳回一条待批准的执行计划）。登记理由：它与 `cancel` **不是同一件事** —— `cancel` 是派单的一方撤掉一条排队中的任务（§2.4 的 `stratix_task_cancel`），`reject` 是**看过计划之后的裁决**（保持 `awaiting_approval` 并写 `rejectedAt`，计划原文留在 `task.plan`，可修订后重提）：一个是"排错了队"，一个是"计划不行"。用 `cancel` 硬套会把"裁决计划"说成"撤单"，也会丢掉驳回与重提的审计轨迹。

`enter`（`stratix_camera_enter_overview`，§2.48 —— 进总览）与 `exit`（`stratix_camera_exit_overview`，§2.49 —— 退出总览回战场）。登记理由：这两件是**一对**动作（进 / 出总览态），共享同一份资源（总览视角）；§1.1 要求「一个工具只做一个动作」—— 用一件带 `mode` / `op` 枚举参数的工具会让模型在"进还是出"上猜，而进 / 出在界面上本来就是两个按钮。用 `start` / `stop` 硬套会把"切一个视角"说成"开 / 关一件事"（进总览不创建任何东西，退出也不销毁任何东西）。

`center`（`stratix_camera_center`，§2.50 —— 把镜头对到世界坐标）。登记理由：它与 `focus`（§2.51 把镜头对到某个单位）**不是同一件事** —— `center` 的入参是**世界坐标**（x / y），落点由 core 钳进世界边界后交给世界层；`focus` 的入参是**单位 id**，坐标换算只能在世界侧做（core 不持有单位坐标）。用 `focus` 硬套会让模型以为传坐标也行；用 `update` 硬套会把"动镜头"说成"改字段"。

`focus`（`stratix_camera_focus_unit`，§2.51 —— 把镜头对到某个单位）。登记理由：它与 `select`（选择单位）**不是同一件事** —— `select` 改的是**选择态**（哪些单位被选中，影响后续的移动 / 编组命令），`focus` 只动**镜头**（单位选没选中都一样）；也不该用 `center` 硬套（坐标只有世界层有）。注意与 UI_ONLY 的 `focus.unit`（§3.4 之外的界面单位联动：描边 + 引导弧线，不动镜头）区分：那条命令不进 MCP，本条只动镜头。

**v1.29 增量（SAC A1，拉取式任务面）**：`task` 域新增 `_enqueue` / `_claim` / `_heartbeat`（§2.31 / §2.32 / §2.33 —— 把活放进待领池 / 从待领池原子认领 / 给认领持有中的任务续租）；没有新开域。

`enqueue`（`stratix_task_enqueue`，§2.31 —— 把一件活放进待领池，不派给任何角色，承接人到 worker 认领时才定）。登记理由：它与 `assign` **不是同一件事** —— `assign` 派的是「谁去干什么」（指定承接角色，任务进那个角色的 FIFO 队列等泵），`enqueue` 只是把活放进池里等 worker 来领；用 `assign` 硬套就得凭空给一个承接角色，任务还会被泵领走、轮不到认领。

`heartbeat`（`stratix_task_heartbeat`，§2.33 —— 给认领持有中的任务续租，把租约到期时刻往后延一个周期）。登记理由：它与 `update` / `status` **都不是同一件事** —— `update` 改的是业务字段，`status` 只读，而续租是「我还在干」的心跳：只动租约、不改相位与任何业务字段；用 `update` 硬套会让模型以为可以顺手改任务的其它字段。

**v1.30 增量（SAC B04，worker 协议）**：`task` 域新增 `_complete` / `_fail` / `_question`（§2.34 / §2.35 / §2.36 —— 显式交付 / 显式失败 / 提问）；没有新开域。

`fail`（`stratix_task_fail`，§2.35 —— worker 显式声明「这条拉取式任务做不下去」，带原因码收尾成 `failed`）。登记理由：它与 `cancel` **不是同一件事** —— `cancel` 是派单的一方撤掉一条排队中的任务，`fail` 是**干活的 worker** 报告自己没做成；用 `cancel` 硬套会让模型以为可以替别人撤单，也会丢掉「为什么没做成」的原因码。本版不自动重试、不重排。

`question`（`stratix_task_question`，§2.36 —— worker 就一条在办的拉取式任务提问：阻塞的进「需要你」，非阻塞的只记事件）。登记理由：它与 `send` / `status` **都不是同一件事** —— `send` 是发一轮对话，`status` 只读；提问是「我卡住了 / 我要确认一件事」的一次记账，不改相位、不要回复帧。回答（steer）不在本版。

`review`（`stratix_review_submit`，§2.37 —— 评审 worker 对自己在办的 `kind=review` 任务显式交一份结构化裁决）。登记理由：它与 `complete` / `update` **都不是同一件事** —— `complete` 是把任务收尾（这里收尾仍走 `stratix_task_complete`，裁决只是它生效的依据），`update` 是"改字段"；评审裁决是「交一份结论」这一个动作（decision + findings + note 三件结构化载荷），被评审任务怎么改（返修 / 放行）由评审服务按裁决驱动，worker 本身不碰被评审任务。不登记就得用 `complete` 硬套，而 `complete` 不带结构化结论，模型会把裁决文本塞进交付摘要里丢掉结构。

**v1.41 增量（SAC E15，goal 爬山循环）**：`task` 域新增 `_goal_get` / `_goal_propose` / `_goal_advance`（§2.38 / §2.39 / §2.40 —— 读爬山状态 / 提案下一版 goal 文本 / 推进一轮）；没有新开域（goal 是任务上的可选字段，工具名按 `stratix_goal_*` 三段语序，资源词 `goal` 在域与动词之间 —— 与 `stratix_worker_profile_set` 同款语序）。

`propose`（`stratix_goal_propose`，§2.39 —— 副驾对一条任务的 goal 提议下一版文本，**只提案不采纳**）。登记理由：它与 `update` / `edit` **都不是同一件事** —— `update` 是"改字段"（改了就生效），`propose` 交的是一份**待裁决的提案**：进暂存等下一轮打分，严格更优才被状态机采纳（version + 1），平分更差一律保留原文。采纳权在泵的状态机（「agent 不能既爬山又改山」）；用 `update` 硬套会让模型以为提案即生效。

`advance`（`stratix_goal_advance`，§2.40 —— 给一条任务的爬山循环交证据推进一轮：打分 → 状态机裁决 → 落轨迹与事件）。登记理由：它与 `complete` / `update` **都不是同一件事** —— `advance` 不收尾也不改字段，是「这一轮到此为止，按分数走下一步」的一次裁决推进（可能 accept / reject-keep / converged / stalled）；泵在门禁 / 评审出口会自动推进，手动口是补记与复现用。用 `update` 硬套会把"改 goal 字段"与"跑一轮裁决"混成一个动词，模型分不清该不该带证据文件。

**v1.44 增量（SAC W4，program 级 goal 编组）**：新增 **`program` 域** `stratix_program_create` / `_get` / `_advance`（§2.41 / §2.42 / §2.43 —— 建一个 program 编组 / 读编组快照 / 聚合推进一轮）；三个动词（`create` / `get` / `advance`）都已在受控表内，**没有新动词**。登记理由（域）：`program` 不是 `mission` 的别名 —— mission 是「一条编组任务」的任务树节点（子任务收尾驱动父任务聚合验收），program 是「一族任务共挂的一个目标档」：goal 挂在 program 层、叶子任务只挂 SPEC 合同，收敛判据是「全叶子收敛 + 人审节点通过」（W4 目标治理 v2，与 mission 的 DAG 验收互不替代）。`advance` 在此域的语义收窄为**聚合裁决**（全 program 一轮，不接证据打分 —— 与 task 级 `advance` 的「交证据打分」不同物，共享动词但域不同）。

**`complete` 已在受控词表内**，但两处用它的工具语义各自收窄、互不重叠：`stratix_mission_complete`（§2.22）是**人工**给一条在跑的编组任务关单（`running → done`，父任务聚合验收），`stratix_task_complete`（§2.34）是**worker** 给自己认领持有中的拉取式任务报交付（`running → completed`，不评审）。


**`claim` 已在受控词表内**，但两处用它的工具语义各自收窄、互不重叠：`stratix_driver_claim`（§2.20）接管的是**项目级的驱动者身份**，`stratix_task_claim`（§2.32）认领的是**待领池里的一条任务** —— 前者改的是「谁有权派单」，后者改的是「这条活归谁干」。

**`cancel` 已在受控词表内**，但两处用它的工具语义各自收窄、互不重叠：`stratix_task_cancel` 撤的是一条**排队中**的角色任务（§2.4；@since task_252 起，在跑 / 待批准的任务改走同一条工具的**受控停止**分支 —— 那是「停止在跑的活儿」，不是「撤销一条已开跑的任务单」），`stratix_mission_cancel` 撤的是一条**从未开工**的编组任务（§2.15，撤掉后任务从世界态消失）—— 编组任务**任何时候都不动已经在跑的东西**。

**v1.61 增量（自循环副驾确认 · task_1797248612698_26）**：**新增域** `eval`；`eval` 域新增 `_confirm`（§2.61 —— 给停在 `needs_driver` 的评估-优化自循环交活跃副驾的显式裁决：approve_merge / continue / rework / abort 四选一 + 可选追加预算三项）；动词 `confirm` 已在受控词表内（§2.14），**没有新动词**。

**`confirm` 第二处收窄（v1.61）**：`stratix_mission_confirm`（§2.14）放行的是「这条编组任务准不准开工」（core 状态机的相位迁移，只认 `pending`），`stratix_eval_confirm`（§2.61）交的是「这条评估-优化自循环怎么往下走」的副驾裁决（app 层 `EvalOptimizeLoopService` 的确认记录，MCP 与 HTTP 确认口同一落点，只认 `needs_driver`）—— 前者改的是编组任务的相位，后者改的是自循环的确认状态；域登记为 `eval`，与编组域的 `confirm` 互不重叠。

**v1.62 增量（交付废弃受控标记 · task_1797304699299_13）**：`task` 域新增 `_discard_delivery`（§2.62 —— 把一条已完成但还没并回基线的交付宣告作废：写废弃集合 + 一行审计，并让续 WIP 派单预检不再把这份交付的遗留改动算成越界触点）；**新动词** `discard` 登记如下。

`discard`（`stratix_task_discard_delivery`，§2.62 —— 宣告一份交付作废）。登记理由：它与 `cancel` / `delete` **都不是同一件事** —— `cancel` 撤的是一条**还没开跑**的活（§2.4 的 `stratix_task_cancel` 撤排队中的任务，§2.15 的 `stratix_mission_cancel` 撤从未开工的编组任务，两处都不留墓碑），`delete` 删的是一份**档案**（§2.17 的 `stratix_character_delete` 把角色从名册里抹掉）；而「宣告一份交付作废」这三者都不是 —— 它撤不掉任何任务（**任务相位一字不改**）、也删不掉任何档案，它落的是一条**收尾治理决定**（谁宣告作废、什么时候、为什么），且这份决定要**留痕**（append-only 审计账本逐字记 who / when / taskId / reason）、要**可重标**（同一份交付再标一次是幂等回执，历史标记不改，审计另记一行追得到谁又标了一次）、还要**能被预检读到**（续 WIP 派单预检读同一份废弃集合，据此跳过这份交付留下的未提交改动 —— 这三件事是 `cancel` / `delete` 都不提供的）。用 `cancel` 硬套会让模型以为作废会把任务从名册里消失（它不会 —— 交付照列在清单里，只多一个 `discarded` 状态位）；用 `delete` 硬套更糟（`delete` 的语义是「从名册里抹掉」，而废弃是「留痕地宣告无效」，两者方向相反）。

**v1.68 增量（确认撤回 · mission_1797317009199_101）**：`mission` 域新增 `_withdraw`（§2.71 —— confirmed → pending 的受控回退）；**新动词** `withdraw` 登记如下。

**v1.69 增量（受控重开 · task_1797386946409_35 / task_1797384993509_29）**：`mission` 域新增 `_reopen`（§2.72 —— awaiting_review → running 的返修回路）；**复用既有动词** `reopen`，**没有新动词**（§4.1 的动词资源命名形态 `stratix_<域>_<动词>` 本就容纳 `mission_reopen`，不占任何预留命名位）；**落库通道与双轨同一先例**（窄口端口 `McpHost.missionWriter`，非 `HudCommand`）。

`withdraw`（`stratix_mission_withdraw`，§2.71 —— 撤回一条已确认、还没开工的编组任务的**确认**，任务退回待确认）。登记理由：它与 `cancel` / `halt` **都不是同一件事** —— `cancel` 撤的是一条**从未开工**的编组任务（撤掉后从名册消失、不留痕），`halt` 叫停的是**任意非终态**的任务（转 `cancelled`、留**终态**墓碑，不可逆）；而「撤回确认」三头都不沾：任务**还在名册里**、相位退回 `pending`（不是终态）、**可逆**（可再次确认），它收回的是一个**还没兑现的决定**而不是一条任务或一条命。用 `cancel` 硬套会让模型以为反悔就得把任务整个删掉重建（丢检查点记账）；用 `halt` 硬套会造出一条本不必存在的终态墓碑（叫停再重建，历史平白多一笔）。守门分工照 §2.71：相位机只认 `confirmed`，「名下挂载未结算」的门在 manager 层 —— 已开工的活儿不跟着回退。

### 4.3 新工具提案到上线的流程

**Step 1 · 提案**：写清"要解决 agent 的哪个决策点"、"为什么现有工具做不到"、"是否落在 §3.3 的禁区"（一页提案，可放 PR 描述）。

**Step 2 · 规范评审**：对照[附录 C](#附录-c新工具评审清单)逐条过，评审人是本规范维护者（§5.4）。**评审通过前不写实现代码** —— 避免"先实现再补规范"，那会让工具面长成实现的历史遗留。

**Step 3 · 注册**：按 §4.1 落一条 ToolSpec，放在对应 `tools/<域>.ts`，`registry.ts` 汇总；新增域则新建 `tools/<域>.ts` 并在 §4.2 域表登记。

**Step 4 · description 撰写**：按[附录 B](#附录-bdescription-写作模板)写全四要素。**description 是工具的一部分，不是注释** —— 它进客户端提示词，是模型唯一的使用说明。

**Step 5 · 测试**（最低要求）：

| 测试 | 断言 |
|------|------|
| schema 快照测试 | `inputSchema` 与提交的快照一致（改 schema 必须改快照，防止静默改契约） |
| 成功路径测试 | 正常入参 → 成功信封 + 关键字段（尤其**回执含 id 与 poll**） |
| 错误路径测试 | 本工具声明的每个错误码各一条；写操作另须有一条"重复调用被状态机拒绝"的用例（§3.4 幂等要求） |
| 边界测试 | 上限值（长度上限、列表上限、队列满）与空值 |
| MCP 面契约测试（v1.113） | `npx jest tests/contract/mcp-face.test.ts`——改 `src/stratix-gateway/mcp/` 下的工具源 / 白名单 / 清单源（`tools/`、`copilot.ts`、`worker.ts`、`registry.ts`、`server.ts`）任一处必跑；新工具源进白名单时，契约测试的 known 集合同步拼源（先例：`PIPELINE_MCP_TOOLS` / `MISSION_ARCHIVE_MCP_TOOLS`）。派单方写 brief 时的触发判据与写范围配套见 `docs/rubric/agent_acceptance_presets.md` §3.1 |

**Step 6 · 文档同步**：本规范同步更新（§4.2 域表 / §2 工具条目 / 附录 A 错误码），与实现**同一个 PR** 提交 —— 规范与实现分两次提交，中间那一刻规范就是假的。

**新人照着做**：提案 → 评审 → 注册 → 写 description → 补五类测试 → 同步本规范，六步走完即可上线一个新工具，无需改动既有工具。

### 4.4 MCP server 的接入方式

**位置**：MCP server 作为 **gateway 内的一个模块**（`src/stratix-gateway/mcp/`），与业务网关同进程，复用 core 的总线与 store，不新开状态通道。

> 前后端分离后，这句「同进程」的准确含义见 [§0.5 拓扑定位](#05-拓扑定位新旧拓扑对比)：gateway 进程**就是** service 进程（先 boot service 再挂 `/mcp`），故 MCP 与 service 同进程同实例、MCP 看见的是真战场。

**为什么放 gateway 而不是 core**：core 是"引擎无关、零 IO、纯逻辑"（`src/core/README.md` 的 Allowed / Forbidden 铁律），而 MCP server 要开 socket、处理协议帧、管会话 —— 放进 core 会直接破掉 core 的分层铁律；且 MCP 工具要读写 core 的状态，需要一个**在 core 之上**的应用层，gateway 正是那个位置（`docs/REFACTOR_PLAN_V3.md` §2 里 gateway 是"业务网关与外部 agent 连接"的所在）。

| 模式 | 端点 | 用途 | 要点 |
|------|------|------|------|
| **stdio** | `stratix-mcp --transport stdio` | 本机 MCP client 拉起子进程（Claude Code / OpenCode 等） | 一进程一 client；stdout 只输出协议帧，日志走 stderr |
| **HTTP** | `POST /mcp`（Streamable HTTP，仅 JSON） | 远程 / 多 client 共享 | 默认只监听 `127.0.0.1`；只收 POST 的 JSON 帧 —— GET（含 `/mcp/sse`）回 405，**第一期不提供 SSE 推送端点**（老 client 请走 stdio 或 JSON POST） |

两种模式**共享同一份注册表与 handler** —— 传输层只负责收发帧，工具语义完全一致。这是硬要求：stdio 下跑通的行为，HTTP 下必须一模一样（否则调试时永远在怀疑"是不是 transport 的问题"）。

**安全边界**（第一期）：MCP client 与 Stratix 同机同用户，**不做多租户鉴权**；但 HTTP 端点**必须**绑 `127.0.0.1`（不绑 `0.0.0.0`）—— 工作台的数据面（角色档案、任务内容）不应暴露到局域网。v1.45 起部署方可**可选**开启传输层 Bearer token 门（§4.6）—— 那是部署方给自己的资源门，不改变单租户模型；不开（缺省）则端点行为与本节逐字一致。工具入参一律走 schema 校验后再落命令，不允许"万能透传"绕过 core 的守门（v1.15 起这道校验由注册表的统一 schema 门在 handler 之前真实执行，见 §4.1）；origin 字段用于审计留痕，但**不作为信任凭据**（它由调用方自称，不构成鉴权）。

**传输层错误信封（协议级失败一律 JSON-RPC 帧）**：MCP 端点上的**任何**失败都必须长成 JSON-RPC 帧 —— 绝不允许把宿主框架的裸错误体（如 `{"code":500,"message":"Internal server error"}`）漏给 client。漏出去等于把"可判定的错误码"降级成一句"内部错误"，agent 无法据此决定"重试 / 改参 / 查日志"，只能盲重试。

| 失败点 | 响应形状 | 错误码 |
|--------|----------|--------|
| `Authorization` 未通过端点鉴权（**仅 token 配置后**，§4.6 —— 资源门，不是协议失败） | **HTTP 401** + `WWW-Authenticate: Bearer` + JSON-RPC error 帧，`id: null` | `-32000`（实现自定义 server error 区段） |
| 请求体不是合法 JSON（截断 / 畸形） | JSON-RPC error 帧，`id: null` | `-32700` Parse error |
| 请求体顶层是裸标量（`123` / `"x"`）—— **是合法 JSON**，只是顶层不是对象/数组 | JSON-RPC error 帧，`id: null` | `-32700` Parse error（strict 口径） |
| 请求体为空（没有可解析的帧） | JSON-RPC error 帧，`id: null` | `-32600` Invalid Request |
| `Content-Type` 缺 / 不是 `application/json` | JSON-RPC error 帧，`id: null` | `-32600` Invalid Request |
| `Accept` 未包含 `application/json`（本端点只回 JSON 帧，不推 SSE） | JSON-RPC error 帧，`id: null` | `-32600` Invalid Request |
| 请求体超上限（MCP 侧 1mb） | JSON-RPC error 帧，`id: null` | `-32600` Invalid Request |
| 帧不是合法 JSON-RPC 2.0 请求（缺 `jsonrpc` / 缺 `method` / `id` 类型不对 / 顶层是数组） | JSON-RPC error 帧，`id: null` | `-32600` Invalid Request |
| 未知方法 | JSON-RPC error 帧 | `-32601` Method not found |
| `tools/call` 缺工具名 / 未知工具 | JSON-RPC error 帧 | `-32602` Invalid params |
| 工具抛**未捕获异常**（不是 `McpToolError`） | JSON-RPC error 帧 | `-32603` Internal error |
| 工具**主动**抛 `McpToolError`（含 `internal_error`） | 失败信封 + `isError: true` | 附录 A 的业务码 |

**文案必须与真实触发条件一一对应（task_132 / N3）**：协议层拒绝一个请求时，`message` 说清**真实原因**，
`data.hint` 说清**怎么改**，`data.received` / `data.reason` 给出机器可读的细节。反例（已修）：
`Content-Type: text/plain` 的**合法** JSON-RPC 帧被拒时，文案写的是「请求帧不是合法的 JSON-RPC 2.0 请求」——
帧其实是合法的，真实原因是 Content-Type，agent 照着这个文案会去查帧格式（方向错）。
同理：空 body 不能报成 `received:"object"`（那是空）、JSON 数组不能报成 `received:"object"`（那是 array）、
裸标量不能说成「不是合法 JSON」（它**是**合法 JSON，只是顶层形状不对）。


三条硬约束：

1. **HTTP 状态码恒 200**（通知类请求 202 空体）—— 判据是帧里的错误码；用 4xx/5xx 承载协议错误会让部分 client 直接判"传输失败"，连帧都读不到。**唯一的例外是 §4.6 的端点鉴权拒绝（HTTP 401）**：那不是协议错误 —— 门拦在**帧被读取之前**（资源访问没放行，协议层根本没开工），401 是 HTTP 语义里"未通过资源鉴权"的正确表达，也是 MCP 客户端（Streamable HTTP）已识别的状态；401 帧体仍长成 JSON-RPC error，让 client 有可读的信封。
2. **未捕获异常 ≠ 业务失败** —— 只有工具主动抛的 `McpToolError` 才走失败信封；崩溃一律 `-32603`。把崩溃报成 `internal_error` 会让 agent 以为"业务上拒绝"，从而去改参数重试，而不是查服务端日志。
3. **挂载位次是硬约束** —— `/mcp` 必须挂在宿主的全局 body 解析器**之前**：否则畸形 JSON 在到达 MCP 路由之前就被全局解析器抛掉，错误绕过 MCP 路由、落到宿主 app 级错误处理器（裸 500）。MCP 路由自带解析器（1mb 上限）并自己把解析错误读成 `-32700`。

### 4.5 作用域令牌与中央 scope guard（SAC A3 新增）

worker 会话只能操作它认领的那一个任务（DESIGN §10「隔离与凭据」）。本节是**凭据与守门**两件事的规范；认领处签发令牌自 v1.31 起接上（`stratix_task_claim` 回执的 `scopeToken`，见 §2.32）—— 签发点在 `claimPullTask` 认领成功路径的收尾处（工作区备好之后、回执之前），只在成功路径上签发，与这次认领的租约同寿。收尾处吊销（`revokeTaskClaimCredential`）仍未接线：令牌到期靠有效期收口（= 租约时长 + 5 分钟余量；心跳续租时经 `extendTaskClaimCredential` 同步续，v1.32 起），`epoch` 换代时由下一次签发顺带吊销旧 epoch 的在期令牌。

**凭据（`src/app/services/task-claim-credential.ts`）**：

- `issueTaskClaimCredential({ taskId, workerId, characterId?, epoch, ttlMs })` → `st_<id>.<secret>`。**明文只在这一次返回**；落盘 `<dataDir>/task-claim-credentials.json` **只存 sha256(token)**，带 `epoch` / `issuedAt` / `expiresAt` / `revokedAt`。
- `extendTaskClaimCredential({ taskId, epoch, ttlMs })`（v1.32 起）：把该任务、该 epoch 的在期令牌续到「不早于此刻 + ttlMs」，**只延不缩**，回本次续了的条数（没有可续的在期令牌 ⇒ 0、不写盘）。why 续而不重签：明文只在签发那一次返回，重签等于把 worker 手里那枚作废。
- `verifyTaskClaimCredential(token)`：过期（`now >= expiresAt`）与吊销都判无效；不通过的原因分五档 `malformed` / `unknown` / `expired` / `revoked` / `unverifiable`。
- `revokeTaskClaimCredential(taskId)`：吊销该任务全部在期令牌（幂等，回本次吊销条数）。给同一任务签发**新 epoch** 的令牌时，旧 epoch 的在期令牌自动一并吊销（DESIGN §9.6）。
- 登记表坏了（不是 JSON / 形状不对 / 记录不合法 / id 重复）⇒ 整份降级为空，所有令牌判无效；读不出来（IO 错）⇒ 校验回 `unverifiable`、签发 / 吊销抛错不覆盖写。登记表有界（在期 512 条上限；失效记录按 24h 保留期与 256 条裁剪）。

**principal**（`src/stratix-gateway/mcp/scope-guard.ts`）：

| principal | 来源 | 待遇 |
|---|---|---|
| `task` | 两种载体之一里的 `st_…` 校验通过：`Authorization: Bearer st_…`（v1.26 起）或工具入参 `scopeToken`（v1.33 起，**头优先** —— 头里有令牌时入参这份被忽略；头里不是令牌形状的凭据时才轮到入参） | 只许白名单，且 `taskId` 必须是令牌绑定的那一个；调结局三件而入参没带 `claimEpoch` 时，补入令牌绑定的 epoch（v1.32 起） |
| `legacy` | 两种载体都没有 `st_` 作用域令牌（没带 `Authorization`、凭据不以 `st_` 开头、入参也没有 `scopeToken` 键） | 原路径，全权，行为不变 |
| `invalid_scope_token` | 任一载体带了 `st_` 凭据但校验不过（格式不对 / 没签发过 / 过期 / 已吊销 / 本进程没有凭据校验口） | 一律拒 —— **不退回 legacy**（否则令牌一过期，权限反而变大） |

`st_` 前缀自此**保留给作用域令牌**：凭据以 `st_` 开头（不论 scheme 写成 `Bearer` / `bearer` / 别的）就按作用域令牌处理，写歪的判格式不合法而拒掉，不会变回 legacy。

**入参载体（v1.33 起，SAC B05b；v1.40 起白名单补齐只读侧）**：白名单工具的 inputSchema 声明了可选入参 `scopeToken`（string，1–512 码点）—— 名单与 §2.1「令牌的两种载体」同一份（一处判定，改这里必须同步那里）：worker 协议五件（`stratix_task_claim`（仅 `claim:false`）/ `_heartbeat` / `_complete` / `_fail` / `_question`）+ `stratix_review_submit`（v1.36 起）+ 四件只读（`stratix_task_status` / `stratix_task_result` / `stratix_registry` / `stratix_capability_get`，v1.40 起）—— 给没有头载体能力的 worker（如泵经嵌入式 exec 起的无头进程，DESIGN §9.3）。校验**仍在守门这一处**：`resolveMcpPrincipal` 先看头、头里没有令牌形状的凭据才看入参；键存在就按令牌处理（写歪 / 类型不对 ⇒ malformed 拒，**不静默变回 legacy**）。白名单外的工具不声明这个键（运行期 schema 门会拒）—— 它们仍可用头载体。legacy 判定不受影响：两种载体都没有 `st_` 令牌的调用与 v1.32 之前逐字一致。

**结局三件的令牌身份（v1.34 起，SAC B05b）**：`stratix_task_complete` / `_fail` / `_question` 在调用方**既没带 `wakeTicket` 也没自报 `workerId`、只带 `scopeToken`** 时，令牌本身就是身份（不再是仅约束白名单的守门判定）：工具层在守门之后用同一凭据口再验一次（哈希查表、无副作用；到得了工具层 = 守门已验过、绑定本 `taskId`），取令牌绑定的 `workerId` 与 `epoch` 组持有校验的 holder（服务层的 `adjudicatePullTaskHolder` 口径不变：workerId 必须对上、epoch 必须对上）；调用方显式给了 `claimEpoch` 就以调用方的为准（给错了由服务层 fencing 判 `claim_epoch_mismatch`，不静默改写）。**边界**：`Authorization` 头载体的调用，工具层拿不到头（handler 只看得见入参）—— 头载体报结局仍要 `wakeTicket` / `workerId`（v1.33 之前的行为不变）；回执的 `identity` 标 `driver-fallback`（令牌核出的 workerId 与自报在服务层同一条路，标签不细分）。带票 / 自报 workerId 的既有分支次序不变（票最优先，其次自报 + driver 授权），最后才是令牌支路。

**守门只在 `tools/call` 一处**（`server.ts` —— HTTP 与 stdio 共用的唯一分发点；stdio 没有 `Authorization` 头，但 v1.33 起可以走入参 `scopeToken` 载体 —— 两种载体都汇到同一处判定）。principal 为 `task` 时三条都满足才放行：

| 条件 | 说明 |
|---|---|
| ① 工具在白名单内 | `stratix_task_claim`（仅显式 `claim:false`）、`stratix_task_status`、`stratix_task_result`、`stratix_task_heartbeat`、`stratix_task_complete`、`stratix_task_fail`、`stratix_task_question`、`stratix_review_submit`、`stratix_registry`（只读）、`stratix_capability_get`。**按名字判定**，与注册表无关：名单里尚未实现的工具不影响判定（在白名单但没注册的，照常回 `-32602` 未知工具） |
| ② `taskId` 一致 | 入参里出现的 `taskId` / `taskId` 都必须等于令牌绑定的 taskId（严格相等；别的类型、`null`、空串都算不符） |
| ③ 按任务寻址的工具必须显式带 `taskId` | 状态 / 结果 / 心跳 / 交付 / 提问 / 评审裁决这几件：handler 的入参里没有 principal，不带 `taskId` 无从证明说的是哪个任务 |

其余一律拒：**`task_scope_violation`**（附录 A），`retryable:false`，`message` 说清是哪几条不满足（一次报全），`hint` 给下一步。守门排在注册表查找**之前**：不在白名单的工具名不区分「没注册」与「不许调」，拿作用域令牌探不出工具面。越界调用入缺口账本（码 = `task_scope_violation`，与其它 MCP 拒绝口同一口径），handler 零执行、一条命令都不发。

**放行之后的缺省补入（v1.32 起，SAC FIX2 · F-04）**：principal 为 `task`、工具是结局三件（`stratix_task_complete` / `_fail` / `_question`）、入参**没带** `claimEpoch` ⇒ 先补上令牌绑定的 epoch 再交给 handler（`applyTaskScopeDefaults`，仍在 `tools/call` 这一处）。带作用域令牌的 worker 因此不必自己带 `claimEpoch` —— 令牌本身就是 fencing 凭据；入参自己带了 ⇒ 原样交出，对不对由持有校验判（令牌 epoch 与入参不一致不会因此放行）。legacy 调用与别的工具入参原样不动（同一个引用）。

**不受 guard 影响的**：`initialize` / `ping` / `tools/list`（`tools/list` 目前**不按 principal 过滤** —— 带作用域令牌的调用方仍看得到全部工具清单，只是调不动）；legacy principal 的一切调用。

**安全边界不变（§4.4）**：legacy 是**缺省** —— 不带 `st_` 凭据的调用就是全权。作用域令牌约束的是「带着令牌进来的 MCP 调用」，**不是网络边界**：worker 进程若绕开 MCP client、不带令牌直接打 `POST /mcp`，仍是 legacy 全权。把这条路堵上靠后续切片的沙箱（按通道收窄工具面与网络），不在本节范围；v1.45 起 §4.6 的端点 token 门把"裸 POST"再收一道 —— 配置了 token 的部署里，没过门凭据的裸请求在传输层就被 401，到不了本节的 scope guard。

### 4.5.1 写面调用方身份门（caller-guard · v1.71 新增）

中央 scope guard 之外的第二道门（`src/stratix-gateway/mcp/caller-guard.ts`），管的是**可归因性**：配置了名单的部署上，写面工具（`readOnly === false`）的调用必须带**调用方身份**凭据，受理即落审计。与 scope guard 的分工：令牌（`st_…`）管「这份凭据能操作哪条任务」，caller-guard 管「**谁**在调用」—— `st_` 令牌不算身份（它归 §4.5 判），身份凭据不校验有效期（名单比对，拼错的身份按「不在名单」拒而不冒充别人记账）。

| 配置 | 行为 |
|------|------|
| **未配置**（缺省） | 门不存在 —— 写面与只读全部与此前**逐字一致**（stdio 无头通道恒不设门；Agent 匿名兼容不回退） |
| **配置了 `STRATIX_MCP_CALLER`** | 写面工具要求 `Authorization: Bearer <调用方身份>`：**缺失 ⇒ 拒**（`write_caller_required`，`details.required_config` 点名配置方式）；**不在名单 ⇒ 拒**（同一码，文案说「不被本端点接受」）；**在名单 ⇒ 放行**，身份追加进缺口账本（`write_call_accepted`，tool = `工具名::身份`）。**只读工具不受影响**（匿名照常，不记账） |

**身份载体**：只有 `Authorization: Bearer` 头（非 `st_` 前缀的凭据原文；全空白凭据不算）。入参 `scopeToken` 是作用域令牌载体，不当身份用（同一份凭据不许在两道门里冒充两种东西）。stdio 没有 `Authorization` 头，且协议层以「调用上下文在不在」识别无头通道（`handlePayload` 不传第二参数）—— stdio 与端点内部装配恒不受这道门影响。名单配置与 A34 同一口径：显式入参（`CoreMcpHostOptions.mcpWriteCallers`）优先、环境变量 `STRATIX_MCP_CALLER`（逗号分隔，逐条 trim）后备，两处都没有 = 未配置。

**门的位置与次序**：在 `tools/call` 唯一入口（`server.ts`），中央 scope guard **之后**、注册表查找之前先探一次 `readOnly`——只对写面工具收身份；scope guard 拒绝优先（带 `st_` 令牌的越界调用回 `task_scope_violation`，不落 write_caller 账）；未知工具名照旧 `-32602`，不进门。拒因入缺口账本：`write_caller_missing`（没带身份）/ `write_caller_unknown`（不在名单）—— 账本 code 是自由字符串（`unknown_tool` 先例），**附录 A 只登记信封码 `write_caller_required` 一枚**。

### 4.6 端点鉴权（可选 Bearer token）（A34 · v1.45 新增）

HTTP 端点（`/mcp` 与 `/mcp/copilot` 两个挂载点，**同一把尺**）支持**可选**的传输层 Bearer token 门。设计取向是"配了才拦"：

| 配置 | 行为 |
|------|------|
| **未配置**（缺省） | 门不存在 —— 端点行为与未鉴权时代**逐字一致**（OpenClaw 集成与一切既有调用方零改动） |
| **配置了 token** | **全部**请求（不限方法：POST / GET 一视同仁 —— 没过门连 GET 的 405 都看不见）须带 `Authorization: Bearer <token>`；**缺 / 错 / 非 Bearer 形状** 一律 **HTTP 401** + `WWW-Authenticate: Bearer realm="stratix-mcp"` + JSON-RPC error 帧（`id: null`，code `-32000`，`data.received_authorization` 只报 `missing` / `malformed` / `bearer` 三种形状，**不回显凭据**） |

**凭据来源（SecretRef 风格 —— 敏感值不落配置文件明文）**：显式入参 `GatewayServiceOptions.mcpAuthToken` 优先；环境变量 **`STRATIX_MCP_TOKEN`** 后备（systemd `LoadCredential=` 导入的环境同样生效，见 `service/credential-import.ts` —— 凭据值只走进程环境）。配置值 trim 首尾空白后为空 = 未配置。改 token 需重启 gateway（启动时读定，不逐请求读环境）。

**两个豁免开关（都只在 token 已配置时有意义；缺省都关 —— 安全保守）**：

| 开关 | 缺省 | 配置 | 语义 |
|------|------|------|------|
| **tools/list 豁免** | **不豁免**（`tools/list` 与其它方法同样要验 —— 好让调用方第一帧 `initialize` 就撞见 401，而不是拿到工具清单之后才发现） | `GatewayServiceOptions.mcpAuthExemptMethods`（方法名数组）或环境变量 `STRATIX_MCP_AUTH_EXEMPT_METHODS`（逗号分隔） | 名单内的**单对象帧**（按帧的 `method` 字段判定）不带凭据也放行。**批量数组帧、畸形 body 一律不豁免**（看不清整批内容就不开门）；豁免判定只在 token 校验已失败时才解析 body —— 带对凭据的请求零额外开销 |
| **回环豁免** | 关 | `GatewayServiceOptions.mcpAuthAllowLoopback` 或环境变量 `STRATIX_MCP_AUTH_ALLOW_LOOPBACK`（`1` / `true` 为开） | **没带** Bearer 凭据的回环请求（`127.0.0.0/8`、`::1`，含 IPv4-mapped 形状）放行 —— 本机 UI / 脚本不须配 token。**带了凭据（哪怕错）仍 401**：显式给错的凭据不豁免。判定只认 `req.socket.remoteAddress`，不看代理头（本数据面不设信任代理） |

**与 §4.5 作用域令牌的关系**：端点门在 scope guard **之前**（传输层资源门 → 协议层工具守门，两道各管各的）。端点 token 开启后，worker 的 `Authorization: Bearer st_…` 头会被端点门 401（它不是端点 token）—— 配了端点 token 的部署里，worker 须把端点 token 放进 Authorization 头（对 scope guard 而言非 `st_` 凭据 = legacy，工具调用照常走）；要保留 `st_` 头载体的部署别开端点 token（或给 worker 换入参 `scopeToken` 载体，§4.5）。**端点 token 不要用 `st_` 前缀**：那是作用域令牌的保留形状，撞了形状的端点 token 会在 scope guard 被按作用域令牌校验（必拒）。

**比较的实现约束**：凭据比对走 SHA-256 摘要 + `timingSafeEqual`（常数时间；逐字节短路比较会随匹配前缀长度泄漏时序）。实现处 `src/stratix-gateway/mcp/transport/bearer-auth.ts`（唯一），挂载与配置解析在组合根（`src/stratix-gateway/index.ts`）。



### 4.7 任务契约字段增补（task-214 · v1.47 新增）

本节记的是 **core 任务契约的字段增补**（`@stratix-rts/task-engine` 的 `CharacterTask` + `src/core/types.ts`）。
按 §5.3「改变状态机约束 → core 契约变更」的口径：**工具面签名一个字没改**，本节只把新字段的语义、
来源与落盘口径写清楚，让读这份规范的人知道「任务现在多了什么、这些字段准不准」。

**工具面不变（重要）**：本次增补**不改任何 MCP 工具的入参 / 返回形状**。新字段是 core 契约字段，
MCP 工具的返回投影（§2.2 / §2.3 / §2.31–§2.35）**暂不带**它们 —— 给投影加字段就是改工具面
（§5.1「只加不删」允许纯增量，但那是另一次带版本号的变更，不夹带在本次契约增补里）。
下表的「MCP 可见性」列写的就是这一点。

| 字段 | 类型 | 语义 | 来源 / 落盘 | MCP 可见性 |
|------|------|------|------------|------------|
| `kind` | `string`（可选） | 任务类型（例：`development` / `teaching`）。**词表由项目类型包定义**，core 只搬运字符串、**绝不按 prompt 猜类型**；缺省归一为 `general`（`DEFAULT_TASK_KIND`） | `stratix_task_assign` / `stratix_task_enqueue` 之外的派单路径（core `assignTask`）传入；落 `character_tasks.kind`（可空列，老行 = NULL） | 暂不带（工具面未变） |
| `approvedAt` | `number`（可选，毫秒） | 批准时刻 —— `awaiting_approval → running` 的那一刻 | core 状态机 `approve` 动作盖上；落 `character_tasks.approved_at` | 暂不带 |
| `cancelledAt` | `number`（可选，毫秒） | 取消时刻 —— `queued → cancelled` 的那一刻 | core 状态机 `cancel` 动作盖上；落 `character_tasks.cancelled_at` | 暂不带 |
| `artifacts` | `{ files: {path, added?, removed?}[], summary }`（可选） | 成果清单：这单**产出了什么**的正式契约（此前只有 DB 列，契约面没有 ⇒ 读侧只能看到一段文本输出） | `complete` 动作可带；完成时另发一条 `task.artifacts` 事件（成果清单事件） | 暂不带 |

**时间线（`task_timeline`）**：任务生命周期事件（queued / started / claimed / awaiting_approval /
approved / completed / failed / cancelled / artifacts）此前**只走总线**——发出去就没了，落库的只有
「任务行」的最新快照，于是「这单中间发生过什么」查不到。增补一张 **append-only、按天分区**的
事件表（`task_timeline`，`day` 列 = 本地日历日，索引 `(day, at)` 与 `(taskId, at)`）：

| 口径 | 内容 |
|------|------|
| 只追加 | 模块面**只提供 INSERT**，没有 UPDATE / DELETE 口（改写一条已落的时间线 = 毁证） |
| 按天分区 | `day` 圈小一天的读面；读口**有界**（默认 500 条 / 次，取最近 N 条并按时间正序返回） |
| 与任务行并存 | 时间线回答「经过了什么」，`character_tasks` 回答「现在是什么」—— 两份都在是刻意的 |
| 老库兼容 | 表不存在 ⇒ 启动即建（幂等）；老数据缺新字段 ⇒ 读出来缺省即缺省，不炸 |

**表现层 failed / cancelled 拆分（只动表现映射，不动终态语义）**：`MapBuilding.failed` 此前把
「失败」与「取消」并成一个布尔 ⇒ 表现层分不出「出了问题」与「不做了」。增补把两者拆成
`failed` / `cancelled` 两个布尔（取消 = 灰提示、**不出烟**），**任务域的终态规则一个字没改**
（cancelled 仍是终态：不可批准、不可重启）。

**SoundId 扩容**：`select / command / complete / error / milestone` 之外增 `approval`（挂起 / 批准）、
`cancelled`（取消）、`artifact`（成果清单）—— 此前这三种拍是哑的（事件面有了，声音面不跟上）。

**向后兼容**：以上新增字段全部**可选**，旧数据缺这些字段时不炸、缺省即缺省（读口按缺省归一，
不编造值）；`character_tasks` 的三列是**纯加列**（可空、无 DEFAULT），不占 schema 版本号
（与 `sessionId` 同款纪律）。

**契约⑦ rejected（v1.61）**：`CharacterTask.rejectedAt?: number | null` 落 `character_tasks.rejected_at`；
`task.rejected` 保持 `awaiting_approval`，不进入 failed、不触发失败结算。驳回后可经 core manager
`resubmitTask` 重提，`task.resubmitted` 携带 `resubmissionCount`，timeline 追加 `rejected` /
`resubmitted` 两拍，重提拍 payload 记录计数值。`stratix_task_reject` 返回新增可选 `rejected_at`，
成功判据改为该时刻新增或更新，不再要求任务离开待批。

**契约⑧ dependsOn（v1.61）**：`CharacterTask.dependsOn?: readonly string[]` 是角色任务真实前置依赖，
随 `task_meta` 持久化；工序链自下而上投影，项目类型包不定义顺序。`MapBoard` 与 `worldAt(t)` 都以
「全部上游存在且 completed」点亮下游工位，缺失或未完成一律不亮。

**v1.61 兼容性**：既有六条语义不改；TaskStatus 仍六值，驳回只是新增事件与时刻，不新增第七相。
`rejected_at` 为纯加列，老行 NULL；`dependsOn` / `resubmissionCount` 缺省即无键。其余工具入参不变，
`stratix_task_reject` 返回只增 `rejected_at`。



---

---

## 5. 版本与演进

### 5.1 工具面变更原则

**只加不删**：工具一旦发布**不删除** —— client 侧提示词里可能已硬编码工具名，删掉会让那些 client 在运行时才发现工具消失（要么报错，要么更糟：静默换了一个行为不同的工具）。**加参数优于改语义**：给已有工具加**可选**参数（缺省行为不变）允许，改变已有参数的含义或缺省行为不允许。**加工具优于改工具**：能力扩展优先走新工具，而不是把旧工具改成多形态。

### 5.2 重命名与废弃

重命名走 **alias 过渡期**：① 新名与旧名**同时注册**（旧名作为 alias 指向同一 handler），过渡期**至少两个发布周期**；② 过渡期内旧名的 `description` 开头标注 `【已废弃，将于 <版本> 移除，请改用 <新名>】`；③ 新名上线时同步更新本规范、§4.2 域表、相关文档示例；④ 过渡期结束移除旧名，并在变更日志记一笔。

### 5.3 变更分类与流程

| 变更类型 | 允许 | 流程 |
|---------|------|------|
| 新增工具 | ✅ | §4.3 全流程 + §2 增条目 + 附录 A 错误码核对 |
| 新增可选参数 | ✅ | 缺省行为必须与旧版一致；schema 快照测试同步更新 |
| 新增错误码 | ✅（总表已有则复用） | 附录 A 更新；相关工具的 `errors` 声明同步 |
| 重命名工具 | ⚠️ | §5.2 的 alias 过渡期 |
| 删除工具 / 参数 | ❌ | 不允许（§5.1） |
| 改变已有参数语义 | ❌ | 不允许；须新开工具 |
| 改变状态机约束 | ⚠️ | 属 core 契约变更：先改 `src/core/types.ts` 的契约注释与状态机，再改 MCP 描述，两者同 PR |

### 5.4 规范文档的维护责任

| 项 | 责任 |
|----|------|
| 文档 owner / 变更触发 | Stratix 工作台维护者（与 `src/core/types.ts` 契约 owner 同一人）；触发条件：工具面任何增删改、core 状态机约束变化、错误码总表变化 |
| 同步要求 | 实现与本规范**同一个 PR**；CI 校验"改了 `src/stratix-gateway/mcp/tools/**` 必须同时改 `docs/MCP-SPEC.md`" |
| 版本号 | 本文档头部 Spec 版本；工具面发生**破坏性**变更时主版本 +1（破坏性变更按 §5.2 走过渡期，实际很少发生） |
| 冲突裁决 | 文档与实现不一致时以**代码**为准并**立刻修文档** —— 文档撒谎比文档缺失更贵 |

### 5.6 版本发现（@since task_1797448002857_5 · Agent 兼容 P0-5）

外部 agent 判断「这面工具面跑的是哪个构建」不必翻日志，三个口径都开给外部：

1. **world_snapshot 的 `server` 段**（最直接）：任一 HTTP 端点调一次 world_snapshot，读回执顶层的
   `server` 段。三个字段的取值口径：
   - `build` —— 构建指纹。部署方用环境变量 `STRATIX_BUILD_ID` 显式注入（systemd 凭据 / CI 注入；只走环境，
     不落配置明文）⇒ **逐字用注入值**（部署指纹优先于 git 推断）；没注入 ⇒ 回**组合根启动时捕获的 git
     commit**；两者都拿不到 ⇒ `unknown`（与 `/api/health` 的 version `unknown` 同口径，不编造指纹）。
   - `started_at` —— 进程启动时刻（epoch ms，`captureRuntimeIdentity` 的 `startedAt`）。
   - `tool_count` —— 注册表件数（= `tools/list` 会列出的件数，当前 103；口径见 §2.0.3 件数说明）。
   端口缺席形态只有一种：宿主没挂 `McpHost.serverIdentity`（可选端口）⇒ 回执不发 `server` 键；
   挂了端口则三字段**全部在场**（build 拿不到兜 `unknown`，绝不丢字段 —— compact 投影丢 null 值键）。
2. **initialize 的 `serverInfo`**：MCP 握手回执的 `serverInfo`（`MCP_SERVER_NAME` / `MCP_SERVER_VERSION`）——
   语义层版本号，粒度比 build 粗；与 server 段的 build 互补。
3. **`GET /api/health` 对照**：`version` 字段 = package.json 语义版本、`commit` 字段 = git commit ——
   与 server 段的 `build`（注入优先、缺省 commit）互为印证。

**协议版本（与上面三个构建口径互补）**：MCP 协议版本 `2024-11-05`（`src/stratix-gateway/mcp/server.ts` 的
`MCP_PROTOCOL_VERSION`；`initialize` 回执里的 `protocolVersion` **逐字同值**）—— 上面三个口径答的是「跑的是哪个
**构建**」，本行答的是「讲的是哪版**协议**」（构建指纹会随每次发布变，协议版本只随协议演进变）。
外部 agent 判断兼容性的一号事实即此行，公布表见 `docs/agent-compat-matrix.md` §1。

**协议版本暴露面**：`initialize` 回执的 `protocolVersion` 字段是**唯一**一处 —— world_snapshot 的 `server` 段
（`build` / `started_at` / `tool_count` 三键）与 `GET /api/health`（`version` / `commit`）**都不带**协议版本。
why：协议版本只随协议演进变、不随发版变，放进「跑的是哪个构建」那一族会误导读者；它自己的位置就是握手回执。

**传输矩阵三视图**（同一套工具语义，三个入口；server 段口径一致 —— 挂了版本发现口的宿主都能报）：

| 入口 | 传输 | 工具面 | world_snapshot 版本面 |
| --- | --- | --- | --- |
| `/mcp`（主面） | HTTP `POST` JSON（Streamable HTTP；GET 回 405） | 全套 103 件 | ✅ 有 `server` 段（挂了取值器） |
| `/mcp/copilot`（副驾面） | HTTP `POST` JSON（同一台 HTTP 路由） | 副驾白名单 81 件（`ATLAS_COPILOT_MCP_TOOL_NAMES`，含 world_snapshot、S2a 四域工具与 S2b 七域工具） | ✅ 有 `server` 段（同一个取值器） |
| `/mcp/copilot`（副驾面） | HTTP `POST` JSON（同一台 HTTP 路由） | 副驾白名单 74 件（`ATLAS_COPILOT_MCP_TOOL_NAMES`，含 world_snapshot 与 11 件域工具） | ✅ 有 `server` 段（同一个取值器） |
| `stratix-mcp --transport stdio`（worker 面） | stdio | worker 白名单 10 件 | ——（白名单不含 world_snapshot，看不见这段） |

三种入口共享同一份 handler（server.ts 单一分发），工具语义完全一致；worker stdio 面的版本事实走
`GET /api/health` 与进程侧日志（其白名单没有 world_snapshot）。

**验收面**：`src/stratix-gateway/mcp/__tests__/server-version.test.ts` —— 指纹判定三态（注入跟随 / 回
commit / 双缺回 null）、server 段形状与 `unknown` 兜底、端口缺席不发键、compact 后三键存活、
tool_count 恒等注册表件数（103）、结果面唯一性（result 动词只有一件，无第二个读结果工具）。

### 5.5 版本演进记录（只加不删）

本表**只追加**：每次工具面变更**新增一行**，旧行不改、不删、不重写（§5.1「只加不删」在文档层的自证 —— 演进史本身也是一段只增不改的历史）。本表从 v1.1 起建立；v1.0 之前的工具面变更（第一期八件工具的实现）没有逐条记录，其历史以 git commit 为准（`f43d005` 规范初稿 / `3baf559` 骨架 / `bf9a78b` 八工具齐备）。

| 版本 | 日期 | 变更 | 兼容性 |
| --- | --- | --- | --- |
| v1.119 | 2027-01-02 | **一句话建队的幂等跨重启与跨副本持久化（§2.78 / §2.80 幂等合同重写 · 工具面件数不变）**（task_1798860272026_1 · mission_1798860184562_1）：① **背景（实证）**——改前 `stratix_team_bootstrap` 的幂等台账只有**进程内 32 条 FIFO**，`reports/design/one-sentence-team-r7.md` 已实测同 key 跨重启再建一队（名册 7 → 10）；`stratix_team_wizard` 还在 bootstrap 回执**之外**追加 program 段 ⇒ 现存回放丢 program（回放写「回放所以 program=null」，而 program 明明建过 —— 对调用方的谎）。② **幂等账落盘**——纯契约 `src/core/team/idempotency.ts`（作用域 / 两态 / 淘汰口径，无 IO）+ Node 实现 `src/app/services/team-idempotency-store.ts`（`<dataDir>/team-idempotency.json`，**原子替换**写、**损坏即 fail-closed**、不存秘密），经 `McpHost.teamIdempotency` 端口由 `createCoreMcpHost` **装同一份**（两件工具共用一个真源，不各持一份私有台账）。③ **作用域 = 实例 id + 幂等键** ⇒ 不同实例用同一个键各建各的，互不串回执。④ **两态 + 原子落账**——写面先落 pending 意图、再执行建队、最后原子替换写最终终回执：pending 写失败 ⇒ **零副作用拒收**；完成写失败 ⇒ `internal_error` 且**保留 pending** ⇒ 同键后续调用 fail-closed（不再建一队）；**建队部分失败也是终回执** ⇒ 同键回放它（防重试复制半支队，要重做换键）。⑤ **program 进终回执**——向导在最外层组合完 program 后才 finalize ⇒ 回放**原样带回** `program` / `program_note`。⑥ **边界如实说清**——无 `dataDir` 的宿主（stdio 等）回落**进程级**内存台账（仅进程级，工具描述不宣称跨重启）；`confirm=false` 与 `audit=true` **完全不落幂等账**；**不假装能跨 world_state 与 program DB 做分布式回滚**（本账只保证「同键不复制一支队」）。⑦ **零新增错误码**（复用 `invalid_arguments` / `driver_not_active` / `internal_error`）、零新增工具、未动普通任务 `stratix_task_assign` 的 SQLite 幂等；守卫新增 `src/core/team/__tests__/idempotency.test.ts`（13 例）、`src/app/services/__tests__/team-idempotency-store.test.ts`（14 例：原子读写 / 损坏 fail-closed / pending 不淘汰 / 实例隔离 / 32 条 FIFO / 宿主重建读回）、`src/stratix-gateway/mcp/__tests__/team-idempotency.test.ts`（10 例：跨 host 重建完整回放 / wizard 的 program 逐字段一致且 createProgram 只调一次 / 异实例同键各建各的 / pending 写失败零副作用 / 完成写失败后同键无副作用 / confirm=false 零落账）；报告见 `reports/weak-model/task_1798860272026_1.md` | ⚠ **可见面变化**：两件工具的 **description 串与 `idempotencyKey` 入参说明**改写（幂等合同如实写明：跨重启可恢复 / 无 dataDir 时仅进程级 / 同键 fail-closed / 换键重做）；⚠ **回执语义变更一处**：`stratix_team_wizard` 的幂等回放**不再把 `program` 打成 null**，而是原样带回首次那一份（既有断言同步改，见 `team-wizard.test.ts`）；⚠ **新增持久化面**：`<dataDir>/team-idempotency.json`（原子替换写；32 条 FIFO，只淘汰已完成记录；单测环境没显式给 dataDir 时不落 —— 仓库既有口径同 agent-detection.ts 的 persistEnabled）；✅ **工具面件数不变**（tools/list 件数、注册顺序、错误码总表均未动；未新增 HudCommand / 状态机 / 持久化表）；✅ **零新增错误码**；✅ **未动普通任务幂等**（`stratix_task_assign` 的 SQLite 幂等与本单无关）；✅ **两件工具共用一份账**（`host.teamIdempotency` 一个实例，不各持一份私有真源） |
| v1.118 | 2027-01-01 | **`stratix_task_steer` 跨副本补授权与回执闭环（§2.44 增补 · 工具面不变）**（task_1798733130055_10 R3 返修 · 续 task_1798725039410_7 / task_1798724469883_4）：入参新增**选填** `instanceId`（任务归属的那本副本）⇒ 三条分路（`instruction` / `allowedPaths` / `timeoutMs`）都能对**那一本副本**里的任务动手。why：跨副本那条任务不在界面当前站的副本里（core 的状态层纪律：一份 store 一次只装一本副本的实体 ⇒ 别本副本的任务只在 app 层镜像桶里）⇒ 旧 steer 看不见它、补授权报 `task_not_found`；而绕过去的旧路子（切副本 `project.enter`）**曾诱发 P0**（PR#241 / #242 已修快照、活任务与大厅读面）⇒ **禁止再切 UI 副本绕过**。**语义**：① 缺省 ⇒ 旧口径逐字不变（当前活跃副本；零参数老调用零变化）；② 显式 ⇒ 不切界面、不改当前活跃副本、不把别的副本的任务插进当前 live store（写回只写它所属副本的镜像桶）；③ **driver 按任务归属副本鉴权**（sandbox 的 driver 不能操作 world 的任务）；④ 显式副本里查不到那条任务 ⇒ `task_not_found`；⑤ 本进程没接跨副本执行环 ⇒ `internal_error`（结构化拒收，不先受理再 not-found）。**新增三个按副本的落点**：读（`readWorldState(host, instance)` / app 层 `readTaskRowInInstance`）、写（app 层 `writeTaskRowInInstanceView`）、执行环（`McpHost.steerTaskInInstance` / `McpHost.extendTaskTimeoutInInstance`；组合根没接 ⇒ 结构化拒收）。**合同修订回路同步**：派单泵新增跨副本任务读口 / 流水线写口（`readInstanceTasks` / `writeInstanceTaskPipeline`）⇒ worker 在 **world 工作区**落盘提问时，父会话在 sandbox 侧用 `instanceId = world` 补授权，**回执写回原 world 工作区**（`contract-answer.json`，按各副本任务自己的登记工作区路由）。| ✅ **工具面零变更**：tools/list 件数、注册顺序、错误码总表均未动；§2.44 入参只多一个选填键（广播面 camelCase `instanceId`；下划线拼写 `instance_id` 由 §2.0.1 拼写归一层收下）；未新增 HudCommand；未新增错误码（复用 `task_not_found` / `driver_not_active` / `internal_error`）；⚠️ **行为变更一处**：给了 `instanceId` 就能对**别的副本**的任务动手（此前一律 not-found）—— 授权闸与 driver 闸同步改成按**任务归属副本**判；⚠️ **零参数老调用逐字不变**：不传 `instanceId` 仍是「当前活跃副本」旧口径；✅ **不切副本**：全程不 `project.enter` / 不 `project.exit`（界面当前站的副本与活 store 一个字节都不改）；✅ **G2 判据不变**：跨副本补授权仍在**原 worktree** 复跑同一套 `verificationCommands`，`forbiddenPaths` 不变、失败仍 failed。守卫新增 `src/stratix-gateway/mcp/__tests__/cross-instance-steer.test.ts`（10 例：三路 + UI 不变 + driver 归属 + 越权负例 + 结构化拒收）与 `src/stratix-gateway/service/__tests__/cross-instance-contract-question-e2e.test.ts`（4 例：跨副本全链 —— 提问位挂镜像桶 → 扩域写回 world → G2 复验 → **回执落原 world 工作区**（带 sandbox 对照组做差分）；缺省口径不碰跨副本（`task_not_found`）；借显式副本越权补授权别的副本的任务（`task_not_found`）；**G2 原命令复验**（真 git worktree + 真复核器：原 `write_scope_violation` → 跨副本扩域 → **同一 worktree 复跑同一套 `verificationCommands`** → G2 转 passed））；报告见 `reports/weak-model/task_1798733130055_10.md` |
| v1.117 | 2026-12-30 | **交付合并分支引用缺席窄门（`stratix_delivery_merge` 死因结构化 · tools/list 不变）**（task_1798577558521_1 · mission_1798572043428_48）：合并根里没有 `refs/heads/<branch>`（交付 worktree 是自含 git 仓）时，合并前即拒 —— `illegal_transition` 的 `details` **新增可选键 `error_code=branch_ref_not_in_merge_root`**，死因含搬 ref 指引（合并根 `git fetch '<worktree目录>' <branch>` 后重发；只指引，工具不改任何引用）；git 通用合并失败不带该键 | ✅ 纯增量：`error_code` 键只在窄门死因出现，既有失败 / 成功回执与错误信封形状逐字未变；零新增错误码（复用 illegal_transition）；未动既有工具签名 |
| v1.116 | 2026-12-30 | **prepWorkspace 环境产物排除 + 派单合同追加键 `workspace.environment_excludes`（§2.2 增注 · tools/list 不变）**（task_1798573079346_1 · mission_1798572022726_45）：双实证背景 —— task_1798569526236_40 按 SPEC 跑 `npm run -s typecheck` 后，sync-dev-fallback 物化 `scripts/repo-split/dev-fallback-manifest.json`、node_modules 软链、gitdir 迁移产物 `.git-local/` 被 `git add -A` 卷进 WIP 提交 ⇒ 越界门拒收整条交付（54+25 例全绿的业务交付被环境噪声连坐）。本批：① **网关 prepWorkspace 相位把已知环境产物模式写进 worktree 共目录 `info/exclude`**（复用凭据预置的写口与落点解析 `resolveGitExcludeFile` / `appendExcludePatterns`；缺省清单代码内置：`node_modules`、`scripts/repo-split/dev-fallback-manifest.json`、`.git-local/`、`.stratix-scratch/`；追加不覆盖、幂等；排除写不进去 ⇒ fail-fast 任务不派出）；② **派单合同新增可选键 `workspace.environment_excludes`**（追加条目 `[{pattern}]`，解析照 `parseTaskCredentialPresets` 范式落 `src/stratix-gateway/mcp/types.ts`：未知键拒收、禁绝对路径 / `..` / `.git` 段 / 反斜杠、上限 32；脚本侧 `--workspace-exclude-path` 透传）；③ **与凭据预置同生命周期挂接**（`withCredentialPresetLifecycle` 的 prepare 相位，缺省清单无条件应用）。生效机制是 git 自己认 exclude ⇒ 产物不进索引与 untracked 枚举，G2 审计触点集合因此不含环境产物 —— **审计尺一字未动**（越界门零放宽，业务路径照旧判罚） | ✅ 工具面零变更（tools/list 不变、零新增错误码）；`stratix_task_assign` 的 workspace 段**新增可选键**，缺省（不给）⇒ 只写内置缺省清单，行为差异仅限「环境产物不再进 WIP 提交」这一目标本身；⚠️ node_modules 缺省模式**不带尾斜杠**（软链形态物化，git 对「软链之后」的路径不展开 —— 尾斜杠目录模式撞不上软链本体）；报告见 `reports/weak-model/task_1798573079346_1.md` |
| v1.115 | 2026-12-30 | **假红裁决通道 + 派单验收命令词形提示（§2.64 增两入参 · tools/list 不变）**（task_1798569526236_40 · R2 续 task_1798567595020_35）：① **`stratix_delivery_merge` 增 `review_override` + `review_evidence` 两个可选入参（§2.64）** —— 资格门因 `verification_failed` 拒收（实证 task_1798565207495_26：验收命令 `test -n "$(git status --porcelain docs/ reports/)"` 在 worker 按合同提交后恒空 ⇒ 假红）、父会话复核 diff 确认交付完好时强开并回并留痕（回执 `review_override` 键 / 台账 `reviewOverride` 附加键 / mission checkpoint 三处）；只开 verification_failed 形态那一支，快照成形与落盘侧守卫一条不放宽；与 rescue / merge_failed / supersede **互斥**（照 supersede 先例，invalid_arguments 拒收）；不给 ⇒ 行为逐字不变。② **派单验收命令词形提示（warn-and-continue）** —— 验收命令或 brief 含 `git status --porcelain` / `-s` / `--short` 词形 ⇒ stderr 提醒「只看未提交改动、提交后恒空 / 恒真」，不拦派单不改写合同；MCP 侧 `contract-consistency.ts` 与 `scripts/stratix-dispatch.py` 同源（跨语言测试钉死） | ✅ 新增可选参数，缺省行为不变（不给 override ⇒ 既有拒收文案与错误码逐字不动；词形提示零命中零输出）；零新增工具（`tools/list` 不变）、零新增错误码（复用 `invalid_arguments` / `illegal_transition`）、零新增状态词；failed_is_truth 不动（override 并回后任务保持 failed） |
| v1.113 | 2026-12-30 | **派单预设补契约面网（§4.3 Step 5 测试表增「MCP 面契约测试」行 · tools/list 不变 · 纯文档）**（task_1798565207495_26 · mission_1798565126900_23 · 照野）：收割 task_1798562255951_13 实证——brief 改了 `mcp/tools/` + `copilot.ts` 却没列 `tests/contract/mcp-face.test.ts`，worker 照 brief 自验全绿交付，父会话全量 jest 才发现 known 集合漏拼 `MISSION_ARCHIVE_MCP_TOOLS` 源（master 一度红，`841da03c` 修）。本批：① §4.3 Step 5 表末增一行——改 MCP 面（工具源 / 白名单 / 清单源五路径）必跑 `npx jest tests/contract/mcp-face.test.ts`；② 受影响面验收预设落 `docs/rubric/agent_acceptance_presets.md`（触发判据 + 验收命令 + 写范围配套 `tests/contract`——不并入则派单合同一致性预检零副作用拒派——+ 交付须知；非 MCP 面零变化）；③ 缺口定位写进预设 §2：现有两道派单预检都是从验收命令反推写范围、无反向 | ✅ **纯文档**：工具名 / 入参 / 返回 / 错误码 / `tools/list` 顺序全部未动；运行时零改动（派单入口预检、门禁表、引擎一字不动）；预设是派单方纪律，非运行时强制；非 MCP 面任务验收零变化 |
| v1.112 | 2026-12-30 | **名册归档查询面 A+B（§2.92 新增 · 主面 /mcp 一百零八 → 一百零九件）**（task_1798562255951_13 · mission_1798562221891_15 · 设计稿 `reports/design/mission-roster-archive-probe.md`）：① **A 段 · 新工具 `stratix_mission_archive`**（§2.92，mission 域只读面，排序位 29.93）—— 查**不在名册里**的编组任务：终态事实（收尾台账 `mission-settlements.jsonl`）+ 名册条目归档（新增 `mission-archive.jsonl`）+ 名下交付（生产库 `character_tasks` 的 `mission_id` 列）**三源拼装**；入参 `mission_id?` / `limit?` / `instance_id?`；② **B 段 · 终态拍追加归档**：core 终态迁移落地那一拍（与收尾台账上报**同一拍**）把名册条目追加归档（`mission-archive.jsonl`，append-only 一行一条，512 条上限按收尾时刻淘汰最旧并**留水位**）—— 补上被名册挤出后彻底丢掉的那半（title / brief 建单值 / unitIds / dependsOn / parentId / createdAt）；③ **双源口径写死**「名册为准、归档只补历史」（回执标 `source`；不静默合并）；④ 归档面**纯只读、绝不参与关单裁决**（读回与关单不同源，正面写进 docs/DATA-RETENTION.md） | ✅ 纯增量：既有工具的名字、入参、语义与缺省行为**均未变**（`DEFAULT_MCP_TOOLS` 逐字未动 —— 组合根自装，照管线三件 / 执行体上架两件的既有先例）；不新增错误码（复用 `internal_error`）、不新增相位；**状态机 / 在办名册语义 / `dropSettledMissions` / `MAX_MISSIONS=100` 零改动**；⚠️ **新增持久化面** `<dataDir>/mission-archive.jsonl`（只追加，512 条上限，淘汰留水位）；⚠️ **主面 /mcp 一百零八 → 一百零九件**（注册序变化是客户端提示词缓存的一部分）；⚠️ 新工具**进副驾白名单**（worker 白名单不变）；报告见 `reports/weak-model/task_1798562255951_13.md` |
| v1.111 | 2026-12-29 | **halt 口径同步：`stratix_mission_halt` 的「取消墓碑、不可恢复」与可恢复挂起的 suspend 指路（§2.45 描述块 + 工具描述串同源对齐 · tools/list 一百零三件不变）**（task_1798509478141_68 · R2 改派砌墨）：① **口径缺口（实测）**——旧 halt 描述只写「任意非终态 → cancelled 并留终态墓碑」，既没写明这是**不可恢复**的取消墓碑，也没给可恢复挂起的指路 ⇒ 操作者想「暂停一下」却调 `stratix_mission_halt`，拿到的是终态墓碑（`previous_phase` 被打成终态 `cancelled`；原相位不保留、无配对 resume、挂起账 `haltedAt` / `haltedFrom` 不写）—— 暂停与终止被当成同一个动作。② **本批只改文案、两处同源**——`src/stratix-gateway/mcp/tools/mission.ts` 的 `stratix_mission_halt` 描述串，与 §2.45 的 **description** 块同步同一口径：halt = 取消墓碑、**不可恢复**（写明 `previous_phase` 被打成的终态）+ **要可恢复挂起用 `stratix_mission { action: "suspend" }`**（confirmed / running / awaiting_review → halted，带 `haltedFrom` 恢复落点，配对 `resume` 回原相位）。③ **边界（明确不做）**——halt 运行时行为**逐字未变**（仍是 core 的 `mission.cancel`：任意非终态 → `cancelled` 墓碑，挂载任务照跑、原相位不改）；「halt 代理到 suspend / 返回可恢复 halted 相」属**语义变更**，单列待 owner 裁决，本批**不实现**；相位词表与终态词表（终态只认 done / cancelled）零改动。 | ✅ **零行为变更**：工具名 / 入参（`mission_id` / `reason`）/ 返回形状（`previous_phase` / `phase` / `halted` / `mounted_tasks` / `note` / `poll`）/ 错误码目录逐字不变；halt 相位机语义逐字不变（`applyMissionAction` 的 `cancel` → `cancelled`）。✅ 零新增工具（tools/list 一百零三件不变）、零新增错误码、零新增状态词（`halted` 是既有可逆挂起相位，本批不碰）。⚠ **可见面变化**：`tools/list` 里 `stratix_mission_halt` 的 description 串多了两句口径（提示词缓存内容变；工具签名与回执形状不变） |
| v1.110 | 2026-12-29 | **S3a-v2 C 方案续作：escalate 问题关联读回 + mission cancelled 受控复活 + §2.1 级联钉**（task_1798501734581_49）：① `stratix_escalate_get` / `stratix_escalate_wait` 反查 `escalate-question-links.jsonl` 的最新关联，在原 `{state,basis,task_status,question_pending,escalation}` 外按需返回 `question{task_id,escalate_id,question,blocking,asked_at,by,pending}`；新关联行记录问题原文，回答清位后仍能读回哪条提问属于哪条升级。② `stratix_mission_reopen` 新增 `cancelled → pending`：task-engine 用独立 `revive` 动作开口，旧 `reopen: awaiting_review → running` 不变，`done` 仍拒绝；core 只允许手动复活，工具保留原检查点并追加重开检查点，同时复用 append-only 底座写 `mission_reopen` 到 `mission-reopens.jsonl`。③ 新增 `s3a-wiring.test.ts` 三组真实接线测试（escalate 全链 / 复活全链 / §2.1 六行与任务挂载、撤单、完成回报），并更新旧 mission-reopen 的 cancelled 钉子。 | ⚠ 行为变更多处且均为派单指定：`cancelled` 从 `mission_terminal` 改为可受控复活，`done` 不可逆不变；escalate get/wait 仅在有关联时纯增 `question` 块；新关联台账行纯增 `question` 原文；新增 `mission-reopens.jsonl`。✅ 工具件数、签名、错误码目录不变；旧 `awaiting_review → running` 与旧 halt 不连锁行为不变；未新增第二份任务状态。 |
| v1.109 | 2026-12-30 | **goal 挂载的工具面入口补齐：`stratix_goal` 域路由 +`attach`（6 action · tools/list 一百零三件不变）**（task_1798493815034_10 · 发版验收缺口 B）：① **入口补齐**——goal 工具面此前只有读 / 提案 / 推进（get / propose / advance）、绑定（link）与关单（close），「给任务挂 goal」唯一生产入口是 CLI `scripts/stratix-goal.ts set`（直写 SQLite），goal.close 无米下锅、正向全链只能靠接线测试背书（实证 task_1798490023061_1 验收战报第四节）；本批新增独立实现件 `stratix_goal_attach`（`tools/goal.ts` 的 `goalAttachTool`，domain 'goal'，verb 'attach'，排序位 29.98，**只进域路由** `GOAL_ROUTES.attach`，不进 `GOAL_MCP_TOOLS` / DEFAULT 清单），编排面经 `stratix_goal{action:"attach", task_id, text, max_rounds?}` 调用；回执带 `action:'attached'` / goal 快照 + poll。② **零第二套裁决**——写面走 app 层 `GoalService.attachGoal`（`src/app/services/goal-service.ts` 新增口），判据与 CLI `stratix goal set` 逐字同源：任务不存在 → `goal_not_found`；已有 climbing goal → **app 层自有码** `goal_already_climbing`（不偷偷覆盖爬到一半的目标，MCP 面投影成目录既有 `illegal_transition`，details 带回 phase 与既有 goal 快照）；文本 trim 空白 / 超 20000 码点 → `goal_text_invalid`（MCP 面 `invalid_arguments`）；没挂过 goal 的任务与终态 goal（converged / stalled / aborted）都是合法起点（终态 = 新一轮爬山起点）；成功 = version 1 / climbing / round 0 / bestScore null / maxRounds 经 `normalizeGoalMaxRounds` 归一（非法 ⇒ 5，超上限夹 50）；trailFile 不写、任务相位不动。CLI 保持现状不接线。③ **v3 桥接**——`goal.attach → taskId` 进 `STRATIX_V3_DOMAIN_ACTIONS` / KEY_SOURCES（goal 族同键）。④ **钉子**——s3-t4-wiring 新增组 8 四例（attach 起点 + 全链 attach→close→aborted+closeSummary+轨迹行 score=0→propose/advance 拒→终态重挂；climbing 再 attach 拒 + 无 goal close 仍 not_found；文本门与 errors 目录核对）；S2a 认领 51→**52**、18 域全集 89→**90**；§2.0 矩阵行 89 动作列同步。报告见 `reports/weak-model/task_1798493815034_10.md` | ✅ 零新增错误码（already_climbing / text_invalid 是 app 服务层自有词表，MCP 面投影目录既有 illegal_transition / invalid_arguments）；✅ 零新增 DEFAULT 工具（103 件 / 域工具 18 件不变）；✅ 未动既有工具签名（goal 三件 + link / close 逐字不动；CLI 不接线）；⚠ goal action 枚举 +attach（可见面） |
| v1.108 | 2026-12-29 | **可逆挂起的工具面入口补齐：`stratix_mission` 域路由 +`suspend`（17 action · tools/list 一百零三件不变）**（task_1798491435656_7 · 发版验收缺口 A）：① **入口补齐**——v1.106 落了写面（`missionLifecycle.suspendMission`）与配对 `resume` / `events`，但挂起本身在工具面没有入口；本批新增独立实现件 `stratix_mission_suspend`（`tools/mission-suspend.ts`，domain 'mission'，verb 'suspend'，排序位 29.9，**只进域路由** `MISSION_ROUTES.suspend`，不进 DEFAULT 清单），编排面经 `stratix_mission{action:"suspend", mission_id, reason?, halt_policy?{max_wait_sec,on_timeout}, source?}` 调用；回执带 `action:'suspended'` / `previous_phase` / `phase:'halted'` / `halted_at` / `halt_policy` / `tasks_held` + poll。② **定形为独立 action 而不是 halt 增强**——既有 `stratix_mission_halt` 的语义是「非终态 → cancelled 终态墓碑」（不可逆），旧回执形状是提示词缓存的一部分；给 halt 加可选参数会让同一入口在「墓碑 / 可逆」两语义间静默分叉 ⇒ 旧 halt 语义与签名**逐字不动**（零兼容税），可逆挂起自成入口。③ **来源词换代**——挂起审计检查点的缺省来源 `mission-halt` → `mission-suspend`（`MissionSuspendInput.source` / `MissionHaltedAuditNoteInput.source` 同步；**取消链** `MissionCancelAuditSource` 的 'mission-halt' 是另一词表，不动）；audit 正文逐字钉同步（s3-t4-wiring / engine mission-halt-resume）。④ **v3 桥接**——`mission.suspend → missionId` 进 `STRATIX_V3_DOMAIN_ACTIONS` / KEY_SOURCES。⑤ **钉子**——s3-t4-wiring 新增 ⑥（域路由 suspend 全链：halted + 检查点逐字 + 级联 hold + halt_policy 透传）与 ⑦（穿真实装配层 suspend→resume→events + 旧 halt 墓碑对照）；S2a 认领 50→**51**、S2b 全集 88→**89**；registry §2.0 矩阵行 86 动作列同步。报告见 `reports/weak-model/task_1798491435656_7.md` | ✅ 零新增错误码；✅ 零新增 DEFAULT 工具（103 件 / 域工具 18 件不变）；✅ 未动既有工具签名（旧 halt 面逐字不动）；⚠ mission action 枚举 +suspend（可见面）；⚠ 挂起审计缺省来源词 mission-halt→mission-suspend（只影响 v1.106 起的可逆挂起链；cancelled 墓碑链词表不动） |
| v1.107 | 2026-12-29 | **ask_progress 对 openclaw 的支路口径纠偏（§2.77 边界措辞 · tools/list 一百零三件不变）**（task_1798486258579_37 · mission_1798468038991_13）：① **实证事故**（task_1798466215231_11）：openclaw 任务重启续轮刚受理 6 分钟，父会话调 `stratix_task_ask_progress`（by=external:xunji），工具提示语义「报告当前进度（不中断主轮）」实际落成 steer mode=restart，把刚启动的主轮整个中止重开；② **判定口径**：openclaw 的 `canSteer=yes` 判的是**存储面**注入口（`~/.openclaw/agents/main/agent/openclaw-agent.sqlite` 的 `session_pending_inputs` 表，通道面 0 流量），而 ask_progress 投喂支路**唯一接线**是既有 steer 通道（`host.steerTask`）—— openclaw adapter `steer: 'none'`（CliAdapter 契约无 steer 钩子）且全仓无 `pending_inputs` 写入侧 ⇒ 旁支注入口在通道面**不可达**；③ **必然续轮重开**：`steerTask` 无论判定 resume / restart 都先 `abort` 当前轮再起新 spawn 续轮（resume 只是带 sessionId 续接同一会话，同样中止主轮）⇒ 对 openclaw 问进度**必然中止主轮**，违背「不中断主轮」承诺——已知缺口如实记，runbook 引用口径即此句；④ **P2 新形态对齐**：steerTask 已并回两级验活台账（`taskSessionIds` 回报侧 + `taskLaunchSessionIds` 拉起侧，两级任一验到走 resume），ask_progress 分流复用同一份 steerTask 判定；⑤ **零语义变化**：本单**只改文档措辞**（§2.77 支路与边界两行 + §4.2 `_ask_progress` 两段），**不新增 / 不删除 / 不改名任何工具**，tools/list 一百零三件不变，回执形状逐字不变 | ✅ **零语义变化（仅文档措辞对齐实际）**：tools/list 一百零三件的名字 / 入参 / 语义 / 次序**逐字未变**；⚠ **行为缺口如实记**（不是新缺口）：「不中断主轮」对 openclaw 不成立（必然续轮重开），运维与编排面按 §2.77 边界口径引用；✅ 零新增错误码 / 事件类型 / 状态词；口径钉子落在 `ask-progress.test.ts`（读本表 §2.77 边界段断言 openclaw 必然续轮重开措辞在案） |
| v1.106 | 2026-12-30 | **S3 T4 §6 组 5/6/7：mission 可逆挂起 / 恢复全链、task 挂起留痕、goal 显式关单**（task_1798476695694_22 · 设计 `docs/design/mcp-surface-final-spec.md` §6 组 5/6/7）：① **mission 挂起恢复全链**：`stratix_mission` action 枚举 +`resume`/`events`（15 action）；写面裁决进 `@stratix-rts/task-engine` 相位机 ——`suspend`（confirmed/running/awaiting_review → halted，带 haltedAt/haltPolicy/haltedFrom；draft/pending/终态拒）、`resume`（只认 halted → haltedFrom；恢复清 haltedAt/haltPolicy/haltedFrom 三键）、`missionHaltTimeoutDecision` 纯函数（无策略/没到点/非 'resume' 策略 → 'wait'，保守裁决）；`stratix_mission_resume`/`stratix_mission_events` 两件新实现件（domain 'mission'，不进 DEFAULT 清单，工具数不变）；挂起写面走 host.missionLifecycle.suspendMission —— 先记审计检查点再迁相 + 级联 hold 名下 queued/running/awaiting_approval 任务（status 原值不动 + hold 留痕；pending 不动）；恢复检查点正文固定格式；events 读面按「叫停（halted）：/挂起恢复（resume）：」前缀过滤检查点；挂点在生产组合根 index.ts 每 30s 一拍 `sweepHaltTimeouts`（unref + shutdown 清理）。② **task 挂起恢复**：`stratix_task` action 枚举 +`hold`/`resume`（24 action）；`hold` 动作进状态机 —— queued/running/awaiting_approval 可挂，status 原值不动 + `hold` 留痕字段（heldAt/previousStatus/reason；编排词不是第七相位，任务六态不动）；hold-resume 清账回 previousStatus；重复挂起 / 终态拒 `illegal_transition`；`stratix_task_hold`/`stratix_task_hold_resume` 两件新实现件。③ **goal 关单**：`stratix_goal` action 枚举 +`close`（5 action）；`stratix_goal_close` 走 goal-service.closeGoal —— 只认 climbing，落**既有** `aborted`（不新增相位词），goal.text 归位任务指令原文、改写方向进 `close_summary` 存档、轨迹追加 score=0/accepted=false 关单行；关单后 propose/advance/泵全被既有 `goal_not_climbing` 闸拒。④ **持久化**：character_tasks CHECK 词表七态（六态 + `held` 防存量脏行炸迁移；本仓无写方投 held 行，TS 类型面 `PersistedTaskStatus` 六值不动）；hold 账进 task_meta。⑤ **v3 面**：`mission.resume`/`task.hold`/`task.resume`/`goal.close` 进具名主键桥接表（missionId/taskId/taskId/taskId）；mission.events 读面不进表。⑥ regression：既有工具签名 / 行为 / 相对次序逐字未变；action 枚举与认领总数钉同步（domain-tools claimed 83 → 88）、§5.5 矩阵三行已重生成（mission/task/goal 的动作列 +resume/events、+hold/resume、+close）；守卫新增 `s3-t4-wiring.test.ts`（11 例全绿），报告见 `reports/weak-model/task_1798476695694_22.md` | ⚠ **零新增工具件**：DEFAULT 注册 103 件不变（五件新实现件只进域路由）；⚠ **三件域工具动作枚举扩**（可见变化）：mission +resume/events、task +hold/resume、goal +close —— tools/list 的 enum 与描述段同步变；⚠ **v3 面新主键**：四个写动作在 v3 面多出具名主键（默认面字节不动）；⚠ **编组词表七相 → 八相**（+halted），§2.2/§2.6 的相位词表与编排面读数已同步；⚠ holdPolicy 保守口径：onTimeout 仅实现 'resume'，策略声明其它值时 sweep 不裁决（'wait'），haltPolicy 原样带回；✅ **零新增错误码**（illegal_transition/goal_not_climbing/mission_not_found/task_not_found 全在目录内，v3 五码映射表未动）；✅ **未动既有工具签名**（纯增 action 枚举项）；✅ 任务六态 / goal 词表未动 |
| v1.104 | 2026-12-28 | **S2b 域工具化第二批：session / driver / delivery / release / executor / dispatch / program 七域工具（§2.85–§2.91 新增 · tools/list 八十七件 → 九十四件）**(task_1798435694482_36 · 设计 `docs/design/mcp-surface-final-spec.md` §2.2/§8 S2）：① **七件域工具** `stratix_session`（5 action）/ `stratix_driver`（2）/ `stratix_delivery`（2）/ `stratix_release`（2）/ `stratix_executor`（3）/ `stratix_dispatch`（2）/ `stratix_program`（3），排序位 37.4–37.91 追加在 S2a 四件之后 —— **复用 S2a 装配框架**（`tools/domain.ts` 的 `DOMAIN_ROUTES_BY_TOOL` 加七张路由表，框架一字不改），一个工具 + `action` 参数分发到 19 件旧面逐动作工具。② **新旧并存金丝雀**：旧 87 件一个不删、签名与行为逐字不变；域级 schema 同样由旧工具 `inputSchema` 派生（同名不同形取最宽并集：executor 的 `kind` = `[string, array]`），逐 action 的门仍是旧工具自己的；回执经 JSON-RPC 整帧**逐字节一致**（读面 / 拒收面同宿主 17 条 + 写面孪生宿主 6 条 + 会话写面真链路 1 条，`domain-tools-s2b.test.ts`）。③ **v3 信封桥接表按回执实况补齐 / 纠偏**：`session.resume` / `session.fork` → `sessionId`、`delivery.merge` → `taskId` 进表；`program.create` 的源从 `program_id` 改指嵌套的 `program.id`（旧面 create 回执顶层没有平铺的 program_id —— S1 核对失准，桥接此前静默不生效），`V3KeySource` 新增 `nested` 形态；读面与无主键动作（`release.deploy` / `dispatch.policy_set`）不进表，`releaseId` 随 `release.create`（§6）再立。④ **范围口径**：§2.2 列了但旧面无实现的 action（`session.diagnose` / `driver.release` / `release.create`）不进枚举；`readOnly` 改按本域 action 实况派生（`stratix_executor` 三件全只读 ⇒ 只读，S2a 四件与其它六域仍为写）；worker 运行时动词不进域工具（`driver.claim` 是驱动权接管，不是任务认领）。⑤ 本文 7 处 87 → 94、副驾白名单 67 → 74；`docs/agent-compat-matrix.md` §1 同步；`compat-matrix-check` 保持 0 处红（脚本未改） | ⚠ **新增七件工具**：tools/list 八十七件 → 九十四件，既有八十七件的名字 / 入参 / 语义 / 次序**逐字未变**；⚠ **副驾白名单 67 → 74**（七域工具进编排面，同时把此前不在白名单的 driver 两件 / `unmerged_deliveries` / `release_drift` / executor probe·verify 带进副驾面 —— 设计 §2.2 本就把七域列为编排视图；收窄 = 删白名单七行）；⚠ **v3 面两处可见变化**（默认面字节不动）：`session.resume` / `session.fork` / `delivery.merge` 在 v3 面多出具名主键，`program.create` 在 v3 面开始真正带 `programId`；⚠ **已知 v3 面存量限制（本单未改）**：旧面 data 为**数组**的清单读面（`driver.status`）在 v3 面被 S1 展平规则取空（只剩 ok + envelope_at），归 S3 核对面；⚠ **已知两面差异仅一类**（同 §2.81：未知字段拒收的 hint 列的是域级并集键集）；✅ **零新增错误码 / HudCommand / 持久化表 / 状态机**；✅ **未动既有工具签名**；守卫新增 `domain-tools-s2b.test.ts`（29 例：可见面 / action 清单 / 并集 schema / 描述 / 新旧等价对账 24 条 / v3 信封七域 / 默认面金丝雀），`tool-contract.test.ts` 的已知工具名集合改为 `/mcp` 主面完整注册清单（DEFAULT + 管线 3 + 执行体上架 2 —— `stratix_executor` 逐字带进的旧面正文指路 `stratix_executor_probe`，它是组合根注册的真工具），件数与位次钉（`registry` / `transport` / `bearer-auth` / `character-edit` / `server-version` / `pull-result` / `review-submit` / `domain-tools`）同步到 94，报告见 `reports/weak-model/task_1798435694482_36.md` |
| v1.104 | 2026-12-28 | **S2c 域工具化第三批：team / context / field / ledger / governance / vision / label 七域（§2.85–§2.91 新增 · DEFAULT 注册表八十七件 → 九十四件）**（task_1798436504035_39 · 设计 `docs/design/mcp-surface-final-spec.md` §2.2）：① 复用 S2a `tools/domain.ts` 装配，19 个旧 action 收进 7 个域工具，schema / 描述 / 错误集同源派生，旧 83 件与 S2a 四域零删改；② field.battlefield_snapshot 收编 world_snapshot，review_submit 按合同进 governance，escalate_get/wait 与 context.search 等无旧实现能力不进枚举；③ label.define 以 `fixedLegacyArgs` 固定映射旧 `action=add`，解决旧工具与域分发键同名而不改旧签名；④ v3 桥接 team missionId/characterId 与 governance taskId/evalId，无真实 id 不造主键；⑤ 19 action 全部真实 JSON-RPC 调用、每域至少两次，默认面 15/15 整帧逐字节一致，报告见 `reports/weak-model/task_1798436504035_39.md` | ⚠ 新增七件工具，DEFAULT 87 → 94、副驾白名单 67 → 74，`/mcp` 实际 99 件；worker 白名单仍 10；⚠ 本批用排序位 38–38.6，给 S2b 预留 37.x；✅ 旧工具签名 / 行为 / 相对次序不变，零新增错误码 / 状态机 / 持久化表 / 第二份任务状态；矩阵按 registry 重生成并落「87→18 域收敛完成（17 域已落地 + program 在 S2b）」本批标记，最终由编排者在 S2b 合并后确认 |
| v1.105 | 2026-12-29 | **S3 T3 §6 必含清单组 8–11：escalate_id 铸造 / get·wait 小工具 / question 关联 / verify 裁决 / complete·assign·lane_busy 通道 / dispatch·幂等重放 / fail 结构化失败档案**（task_1798470703170_16 · 设计 `docs/design/mcp-surface-final-spec.md` §6 必含清单 S3 项）：① **组 8 escalate 域闭环**：`stratix_escalate_report` 回执铸 `escalate_id`（`esc_<毫秒>_<序>`，台账行同键落 escalations.jsonl）；新增**两件只读小工具** `stratix_escalate_get` / `stratix_escalate_wait`（排序位 34.1 / 34.2，注册矩阵 101 → 103 件（矩阵头部一并纠偏：S2c 批遗留「94 件」未更、重生成时误标 96，现按注册表真值 103 件），`server-version` 件数钉 101 → 103；`escalate_id` 不存在 / 已挤出按 `task_not_found` 拒收，不回填历史）；裁决按关联任务实况反推（终态 ⇒ answered(task_settled)；非终态且阻塞提问已清 ⇒ answered(question_cleared)；否则 open，无关联任务裁决事实逐键如实 null）；`stratix_task_question` 收可选 `escalate_id`：先验台账存在才落问题事件，关联行另落 `escalate-question-links.jsonl`（台账只追加不改写），回执纯增 `escalate_id` + `pending_question` 块（不带 escalate_id 的老调用回执逐字不变）。② **组 9 三通道**：`stratix_task_verify` 逐项回执按验收清单条目对证据记录裁决（command 子串匹配 + exitCode 逐条判，g2 红 ⇒ failed，无门禁段 ⇒ no_evidence 零执行）；`stratix_mission_complete` 拒收细节扩 `blocking_tasks` / `tasks`（逐条相位）；容量拒收 details 带 `occupants`（id+status，至多 20 条防回执爆炸）+ `occupants_total`，v3 面经 holder 通道带出。③ **组 10 批量与幂等**：`stratix_task_dispatch` dry_run 全量预检零副作用（逐项 would_dispatch / reason，零派单），真派走真旧面 handler 逐项回执（new_task_id + counts）；`stratix_task_assign` 带 `idempotencyKey` 时先反查 `findTaskByIdempotencyKey`，命中直回原单（`idempotent_replay: true`，旧面 handler 零调用），未命中照旧派。④ **组 11 结构化失败档案**：`stratix_task_fail` 回执纯增 `failure{by, code, reason, at}`（by 照带票 / 自报 worker_id / 缺省 driver 同一把尺，老回执形状逐字不变）。⑤ **v3 信封桥接**：`escalate.report / get / wait` 三动进 `STRATIX_V3_DOMAIN_ACTIONS` 与 `STRATIX_V3_KEY_SOURCES`（`escalateId`，源 `escalate_id`）—— 五码映射与上下文通道（holder / blockingTasks / blockedBy）一字不改。⑥ **regression 面零变化**：既有工具签名 / 行为 / 相对次序逐字未变（纯增键与新增件）；测试基线件数钉同步（registry 103 件清单 +2 与标题件数、bearer-auth / character-edit / domain-tools / pull-result / server-version），守卫新增 `s3-t3-wiring.test.ts`（11 例，全绿），报告见 `reports/weak-model/task_1798470703170_16.md` | ⚠ **新增两件工具**：DEFAULT 注册 101 → 103（escalate_get / escalate_wait 只读小工具），既有 101 件的名字 / 入参 / 语义 / 次序逐字未变；⚠ **矩阵头部纠偏**：注册工具矩阵标头件数此前两批均未跟上注册表真值（S2c 批遗留 94、本批重生成初版误标 96），现按真值 103 件 —— 矩阵行号 1–103 与 `server-version` 的 `toHaveLength(103)` 同源；⚠ **escalate 回执可见变化**（本单唯一改动既有形状处）：`stratix_escalate_report` / `stratix_task_question`（带 escalate_id 时）回执纯增键；⚠ **v3 面新主键**：`escalate.report / get / wait` 在 v3 面多出具名主键 `escalateId`（默认面字节不动）；⚠ **台账落点新增**：`escalate-question-links.jsonl`（关联行，只追加）；✅ **零新增错误码**（复用 task_not_found / invalid_arguments / internal_error）；✅ **零新增持久化表 / 状态机**（新台账行是既有 jsonl 台账的追加行）；✅ **未动既有工具签名**（纯增可选入参 escalate_id / 结构化回执键） | 
| v1.103 | 2026-12-28 | **S2a 域工具化第一批：mission / task / pipeline / goal 四域工具（§2.81–§2.84 新增 · tools/list 八十三件 → 八十七件）**（task_1798433676158_24 · mission_1798423016232_22 · 设计 `docs/design/mcp-surface-final-spec.md` §2.2/§8 S2）：① **四件域工具** `stratix_mission`（14 action）/ `stratix_task`（16 action）/ `stratix_pipeline`（3 action）/ `stratix_goal`（3 action），排序位 37 / 37.1 / 37.2 / 37.3 追加在清单末位 —— 一个工具 + `action` 参数分发到 36 件旧面逐动作工具（`tools/domain.ts` 的 `DOMAIN_ROUTES_BY_TOOL` 是路由与对账的唯一来源）。② **新旧并存金丝雀**：旧 83 件一个不删、签名与行为逐字不变；域级 schema 由旧工具 `inputSchema` **派生**（各 action 入参的并集，必填只剩 `action`），逐 action 的必填 / 边界 / 未知字段仍由旧工具自己的 schema 门裁决（分发前摘掉 `action`，其余入参原样交给旧工具的方言层 + 门 + handler）；回执经 JSON-RPC 整帧**逐字节一致**（读面 / 拒收面同宿主对账 18 例 + 写面孪生宿主 5 例，`domain-tools.test.ts`）。③ **描述即文档**：工具描述逐 action 一段（语义 + 必填 / 可选清单 + 旧面正文），每个参数的说明写明用于哪些 action、是否必填并逐字带旧面说明；`verb` 字段 = 整张 action 清单，v3 信封具名主键按本次 `action` 桥接（`domainActionOfCall`）。④ **门禁数字纠偏到注册表真值**：`MCP_SERVER_VERSION` 0.1.3 → 0.1.5（= `package.json`，发版未同 PR 同改的存量债）；本文 7 处 80 件 → 87 件、副驾白名单 63 → 67；`docs/agent-compat-matrix.md` §1 主面 80 → 87 / 副驾面 63 → 67 / 包版本与 server 版本 0.1.3 → 0.1.5，§3 codex 行补齐 `codex.ts` 声明里已有的 `codex-0.179.0-output-schema-turn.jsonl`（76d649a8 入仓时文档未同步）—— `compat-matrix-check` 由 11 处红 → 0 处（脚本比较逻辑未改）。⑤ **范围口径**：§2.2 列了但旧面无实现的 action（mission.resume / events、task.checkpoint / reopen / update / verify / get / retry / hold / dispatch、goal.close / link）不进枚举（留给 §6 新增能力批）；§2.2 未列的两件旧面动作 `synthesize` / `ask_progress` 按「功能零损失」收编并在测试里点名；worker 运行时动词（claim / heartbeat / complete / review_submit）不进域工具 | ⚠ **新增四件工具**：tools/list 八十三件 → 八十七件，既有八十三件的名字 / 入参 / 语义 / 次序**逐字未变**；⚠ **新增命名形态** `stratix_<域>`（§4.2 已登记）与 `verb` = action 清单的写法；⚠ **副驾白名单 63 → 67**（四域工具进编排面；worker 面不变，带作用域令牌调域工具按越界拒收）；⚠ **已知两面差异仅一类**：未知字段拒收的 hint 在域面列的是域级并集键集（错误码与 message 同旧面）；⚠ **tools/list 字节增长**（描述即文档：四件描述合计约 5.4 万字符，金丝雀期与旧面描述并存 —— legacy 退役归 0.3.0）；✅ **零新增错误码 / HudCommand / 持久化表 / 状态机**；✅ **未动既有工具签名**；守卫新增 `domain-tools.test.ts`（20 例：可见面 / action 清单与 §2.2 对齐 / 并集 schema / 描述即文档 / 新旧等价对账 / 作用域与 v3 信封），`registry.test.ts` / `transport.test.ts` / `bearer-auth.test.ts` / `character-edit.test.ts` / `server-version.test.ts` / `pull-result.test.ts` / `review-submit.test.ts` 件数与位次钉同步到 87，报告见 `reports/weak-model/task_1798433676158_24.md` |
| v1.102 | 2026-12-28 | **一句话建队向导的行业模板入口（§2.80 新增 · tools/list 八十二件 → 八十三件）**（task_1798423742012_33 · mission_1798421041674_3）：① **背景**：M2 已有 `stratix_team_create`（§2.74，两段式）与 `stratix_team_bootstrap`（§2.78，一键式、可调队形 / 人数 / 护栏）—— 两者都要求调用方**懂队形**，AGENT-LOOPS §2 的小白路径「一句话、不解释」仍缺一个**没有覆盖位**的入口，且「这支队为谁活、验收看什么」（行业）此前没有任何一张表在管。② **新工具 `stratix_team_wizard`**（domain `team` / verb `wizard` / 排序位 36.6，紧跟 `stratix_team_bootstrap`）：**内置行业模板表两类**（游戏开发队 / 通用工程队），按**命中的不同关键词个数**选（两类不同 ⇒ 多者胜；零命中或打平 ⇒ 落通用工程队并带 `wizard.note` 注明 —— 不替用户选、不装作认出来）；CJK 关键词子串命中、纯 ASCII 词按词边界命中；**队形与人数定死**（编排者-工人 + 评估-优化循环 = 1 编排者 + 2 工人 + 1 复核者），**护栏默认值硬编码**（最大返修 3 轮 / 在制品上限 / 真实验证停止条件 —— 数值只引用既有事实源，守卫钉住）；句子里点名的职责照旧优先、没点名用行业模板的缺省工人职责（来路如实标 `模板缺省`）。③ **不重造**：建队链经 §2.78 的 `runTeamBootstrap`（本单把它从 handler 抽成可组合入口，`stratix_team_bootstrap` 的 handler 行为逐字不变，既有 17 例守卫照旧全绿）—— 队形装配 / 拟名 / 人设 / 护栏合同 / 写面 / 幂等台账只有一份；**program** 走 §2.41 同一个口（队建成后立目标层编组，id 记一条编组任务检查点；服务未接入 / 被拒 / 零写 / 回放 ⇒ `program: null` + `program_note`，不拖累建队、不编造 id）。④ **零回归**：既有 82 件工具的名字 / 入参 / 语义 / 次序**逐字未变**；**未新增状态通道 / 持久化表 / 状态机 / HudCommand**；§2.78 回执的 `template_source` 多一档 `wizard-fixed`（仅经向导调用时出现；单独调用 `stratix_team_bootstrap` 的取值不变） | ⚠ **新增一件工具**：tools/list 八十二件 → 八十三件，既有八十二件的名字 / 入参 / 语义 / 次序**逐字未变**；⚠ **新增动词 `wizard`**（§4.2 已登记）；⚠ **默认写面**：`confirm` 缺省 **true**（一键式，与 §2.78 同款；传 `confirm=false` 即零写计划面）；⚠ **没有覆盖位**（刻意）：队形 / 人数 / 超时 / 预算 / 审批一概不收，给了被 schema 门拒收；⚠ **幂等台账在进程内**（与 §2.78 同款边界），回放不带 program 段；✅ **零新增错误码**（复用 `invalid_arguments` / `driver_not_active` / `internal_error`，全在附录 A 总表内）；✅ **未动既有工具签名**；守卫新增 `team-wizard.test.ts`（16 例：命中 / 未命中 / 命中通用 / 打平 / ASCII 词边界 / 护栏硬编码与事实源钉住 / 入参面无覆盖位 / 看板读面可见性 / program 三种缺位 / 零写 / 幂等回放 / driver 缺位 / 组合守卫 —— 同一句话下角色名与职责句与 `stratix_team_bootstrap` 逐字一致），报告见 `reports/weak-model/task_1798423742012_33.md` |
| v1.101 | 2026-12-27 | **任务合同的目标仓 target_repo（§2.1 schema 增补 / §2.2 补边界 · tools/list 八十一件不变）**（task_1798354347777_3）：① **背景**：HUD 的真源已在 stratix-world 仓（主仓 `src/hud/**` 已随拆仓删除），code 仓这条派单通道此前只能把 world 侧改动塞进 `workspace.extraRwPaths` 旁路（worker 沙箱对 world 仓开可写洞）—— 改动落不进 world 分支交付审计，也没法声明「这条单的 worktree 就物化在 world 检出」。② **新可选入参 `workspace.target_repo`**（广播拼写 `workspace.targetRepo`；下划线 / 驼峰两拼都收 —— 拼写归一层归一后进实现）：取值 `server`（缺省语义）/ `world`，词表外取值 `invalid_arguments` **零副作用拒收**（schema 门 `optionalEnum(value, 'target_repo', TARGET_REPO_VALUES)`，与 `origin` 同款）。③ **受理校验**（仅显式声明时进入）：按拆仓归属清单 `scripts/repo-split/manifest.json`（2361 条 `files[].path → ownership`）交叉校验派单方声明的 `allowedPaths`（只校验声明面、尾缀 `/**` 折成前缀；组合根接线缺省白名单 `DEFAULT_WIRING_SCOPE_PATHS`（拆仓后 8 文件）**不并入**）—— **纯其它归属**的精确路径或前缀判 `invalid_arguments`（details `reason=write_scope_outside_target_repo`，含仓归属 / 冲突样例 / 改派建议，零副作用：不建任务）；world 仓是整仓镜像 ⇒ 混合归属的前缀不判死、清单外路径放行不猜；清单判不了（缺文件 / 不可读 / 坏 JSON / 词表外归属）⇒ **fail-open** 放行并 `console.warn` 留痕（派单链照走）。④ **派单根**：world 单的 worktree 物化在 projectRegistry 按 projectId **直登**的 world 项目检出 —— 派单根解析先按**原始实例 id 字面量**直查注册表，未命中再回落 `canonicalProjectId` 旧映射（旧 `wsp_*` 迁移映射会把 world 实例误吸进宿主仓 ⇒ 直查压过它）。⑤ **回执**：顶层 `target_repo` 键**显式声明才出现**（缺省单回执形状与本字段引入前逐字相同，无 target_repo / instance_id 键）；instance 透传时照旧带 `instance_id`。⑥ **脚本贯通**：`stratix-dispatch.py` 新增 `--target-repo`（argparse choices server|world；不传则请求键不出现），显式声明时透传为请求键 `workspace.target_repo`（kebab 参数名 / snake 请求键零映射），stdout 回显仅显式时打印。⑦ **零回归**：缺省（键不出现）不物化 ⇒ 受理校验、派单根解析、落库 spec、回执与本字段引入前**逐字相同**（不读归属清单、不做归属判定）；world 侧基线采集（派单时拍基线 / 交付时算差集）不在此单受理面内，仍由附加仓改动审计按仓留痕 | ⚠️ **行为变更（显式声明才触发）**：显式 target_repo ⇒ 归属交叉校验 + worktree 物化 world 检出 + 回执回显；✅ **缺省逐字不变**：键不出现 ⇒ 全链零变化（受理测试钉住回执形状逐字相同）；✅ **纯增量**：新增**一个可选入参**，既有八十一件工具的名字 / 入参 / 语义 / 次序**逐字未变**；⚠️ **未新增工具**（tools/list 八十一件不变）/ **未新增错误码**（复用 `invalid_arguments`）/ HudCommand / 状态通道 / 持久化表；✅ 写范围审计（G2）与门禁 forbidden 优先语义一字不动；守卫新增 `src/stratix-gateway/mcp/__tests__/task-target-repo.test.ts` 4 例（缺省回执形状不变 / world+instance 回执回显 / world+纯 server 前缀拒收带 details / 词表外 invalid_arguments）、`src/stratix-gateway/service/__tests__/repo-ownership.test.ts` 8 例、`src/stratix-gateway/service/__tests__/project-dispatch-routing.test.ts` 增 1 例（world 项目按实例 id 字面量直登 ⇒ 派单根命中登记检出）、`scripts/tests/test_stratix_dispatch_target_repo.py` 10 例；报告见 `reports/weak-model/task_1798359827164_21.md`（实现方 R1 = task_1798354347777_3 被 output_budget_exceeded 看门狗终止于交付前，实现已收割为 WIP `8980efc9` 并回 master `0958db63`；本行由 R2 task_1798359827164_21 补记） |
| v1.100 | 2026-12-26 | **一句话建队向导的 MCP 一键入口（§2.78 新增 · tools/list 八十件 → 八十一件）**（task_1798260696683_40 · mission_1798259005995_30）：① **背景**：M2 的「一句话建队」此前只有**界面向导**（HUD）与**两段式**工具面（`stratix_team_create`，§2.74 —— 队形四选一、护栏只落队形合同三项、建档过程留不进任务事件流）⇒ 外部 agent 拿不到「一句话 ⇒ 建好队并给编组任务 id」这一步，也拿不到 §3 的**超时 / 预算 / 审批**三档护栏。② **新工具 `stratix_team_bootstrap`**（domain `team` / verb `bootstrap` / 排序位 36.5，紧跟 `stratix_team_create`）：**组合队形** —— §2 四类模板各给一半（编排者-工人无复核者位、评估-优化无编排者位），向导产物恒为 **1 编排者 + N 工人 + 1 复核者**（编排者-工人 + 评估-优化循环合成）；**模板选择**复用既有意图匹配器，显式模板与句中信号不一致就拒、认不出落默认组合（来源如实标 `template_source`）；**人数**优先级 = 入参 › 句中明说人数 − 2 › 句中点名职责数 › 模板缺省；**护栏三档默认值**（超时 / 预算 / 审批）全部引用既有事实源（评估-优化自循环超时口径、编组任务 token 预算缺省、§3.5 副驾确认点），随编组任务 brief 落进世界态；**建队事件流**逐步记进 `mission.checkpoints[]`（编组任务先立草稿态 ⇒ 每步都有载体可记）⇒ 看板可回放。③ **不复用**：队形装配与拟名自带一份最小实现（既有生成链的队形只由意图匹配器认、拟名与职责句是模块私有常量）⇒ 口径与既有链**逐字对齐并由漂移守卫钉住**。④ **零回归**：既有 80 件工具的名字 / 入参 / 语义 / 次序**逐字未变**；**未新增状态通道 / 持久化表 / 状态机 / HudCommand**（写面全走既有 `mission.create` / `character.create` / `mission.assign` / `mission.checkpoint` / `mission.confirm`） | ⚠ **新增一件工具**：tools/list 八十件 → 八十一件，既有八十件的名字 / 入参 / 语义 / 次序**逐字未变**；⚠ **新增动词 `bootstrap`**（§4.2 已登记）；⚠ **默认写面**：本工具 `confirm` 缺省 **true**（一键式，与 §2.74 的两段式相反；传 `confirm=false` 即零写计划面）；⚠ **幂等台账在进程内**（32 条 FIFO）—— 网关重启后同键会再建一队，边界已写进工具描述与入参说明；⚠ **两块护栏合同并存**：既有队形合同块 `[team-guardrails-v1]`（读回口照旧）+ 新增自循环护栏块 `[team-bootstrap-guardrails-v1]`（字段不重叠，**刻意不改既有合同的形状与版本号**）；✅ **零新增错误码**（复用 `invalid_arguments` / `driver_not_active` / `internal_error`，全在附录 A 总表内）；✅ **未动既有工具签名**；守卫新增 `team-bootstrap.test.ts`（17 例：三个真实用例端到端 / 队形与模板匹配 / 护栏默认值与覆盖 / 建队事件序列 / 零写面 / 歧义与不一致拒收 / 名册空拒收 / 幂等回放 / 角色职责句漂移守卫），报告见 `reports/weak-model/task_1798260696683_40.md` |
| v1.99 | 2026-12-26 | **标准问进度动作（§2.77 新增 · tools/list 七十九件 → 八十件）**（task_1798252386551_8 · mission_1798252243929_3）：① **背景**：活体任务「干到哪了」只有一个读口（stdout 尾部 `output_tail`），而配额耗尽 / 工具报错 / 上下文爆掉这类真因**只写在执行体自己的会话存储里**（jsonl / sqlite），stdout 一字不提 ⇒ 父会话问进度时看到的是「没产出」，看不到「为什么没产出」；死体更没有统一验尸面。② **新事件类型 `session_tail`**（第六种会话事件，与 `task_started` / `step` / `output_tail` / `completed` / `failed` 同级，**来源正交** —— 执行体自己会话存储的尾部）：载荷 v1 = `executor` / `executorSessionRef` / `tail` / `tailCount` / `sourceTime` / `truncated`；**截断口径 v1**：尾部 N 条（N = 20 缺省；env `SX_SESSION_TAIL_N` 可调，合法区间 [1, 200]）⇒ 每条取 type/role + 正文前 200 码点、超出打 `…` ⇒ 总长 8000 码点上限、**从头部丢条保尾部**（不切半条 —— 半条是残句，比少一条更难读）；zstd blob **先解压后截断**；**死体与活体同一 schema** ⇒ 问进度与验尸共用一个读口。③ **新工具 `stratix_task_ask_progress`**（domain `task` / verb `ask_progress` / 排序位 4.4，紧跟 `stratix_task_reject`）：按**执行体能力**自动分派四条支路 —— ① 活体 + 支持旁支提问（kimi / openclaw / opencode）⇒ 经**既有 steer 通道**投喂「报告当前进度（不中断主轮）」；② 活体 + 不支持（claude-code / dsh / minimax 通道面）⇒ **只读尾部、不打扰**；③ 死体（completed / failed / cancelled）⇒ **验尸读尾**；④ 其余相位（queued / awaiting_approval）或读不到尾部 ⇒ 兜底回既有 `output_tail`；**回执带分派留证**：`capability`（`can_steer` / `can_read_session` / `can_probe` / `known`）+ `branch` + `content_source`。④ **能力枚举单源**：`src/core/session/executor-capabilities.ts` 是唯一事实源（六个执行体 × 三格，取值抄 `reports/design/executor-capability-matrix.md` §2.1），**分派规则在 core**（`planAskProgress`）⇒ 工具层只执行、不另抄表、不另写规则（规则与执行分家 ⇒ 规则能被单测钉住）。⑤ **零回归**：既有五种事件类型与既有读口（day-replay / session-history）行为不变 —— 旧读口遇新事件类型**跳过或透传**，不崩；**未新增持久化表**（复用既有 session_events 表）、**未新增状态词**、**未新增 HudCommand** | ⚠ **新增一件工具**：tools/list 七十九件 → 八十件，既有七十九件的名字 / 入参 / 语义 / 次序**逐字未变**；⚠ **新增动词 `ask_progress`**（§4.2 已登记）；⚠ **投喂支路会动任务**（经既有 steer 通道：中止当前轮 + 按新指令再跑一轮）⇒ 需 `by`（发起方 driver 标识）且要求当前副本的活跃 driver；⚠ **已知缺口（如实记）**：**捕获侧（把执行体存储读成尾部条目）尚未接线** —— 落点在 app 层 cli-transport（不在本单写面内）⇒ 捕获侧落地前本工具读到的是既有 `output_tail`，并如实标 `content_source`，**不编造尾部**；✅ **零新增错误码**（`task_not_found` / `task_not_steerable` / `driver_not_active` / `invalid_arguments` / `internal_error` 全在附录 A 总表内）；✅ **旧读口安全**已钉（day-replay 跳过 / session-history 透传 / compress 取尾部 / archive 逐字拷贝）；守卫新增 `ask-progress.test.ts`（四支路 + 留证 + 拒收）/ `executor-capabilities.test.ts` / `session-tail.test.ts` / `session-tail-old-reader.test.ts`，报告见 `reports/weak-model/task_1798252386551_8.md` |
| v1.98 | 2026-12-25 | **stratix_task_events taskIds 直读修复（§2.63 增补 · tools/list 七十九件不变）**（task_1798171189942_1 · mission_1798164231898_7 R1）：① **背景（实证）**：`stratix_task_events` 的 `taskIds` 过滤发生在**分页之后** —— handler 拿到扫描页后才 `filter(wanted.has(task_id))`，只滤**当前页**；而扫描面按模块内 `serviceViewCursors` 续着进程内游标，编排器早前扫过的任务（游标已越过）永远不再出现在扫描面 ⇒ 指向它们的 taskIds 查询恒返回 `events:[]` 且 `next_cursor` 逐页指向更旧任务（全表回扫、过滤从未命中）。真机实证：task_1798163441177_7 `run_receipt.event_count=66`、task_1798164140171_10 19+ events，`taskIds` 指向它们却恒空。② **直读面**：`taskIds` 非空时改为逐 id 直调 `McpHost.taskResults.get` 读终态信封（只**调用**既有端口、不改 `src/app/services/**`），只保留 `status ∈ completed/failed/cancelled`；条目投影提为局部函数 `projectTaskEventEntry` 两路共用（直读与扫描不复制、口径不漂）；按 `ended_at` 降序、`limit` 截断；**`next_cursor` 恒 null**（直读面无翻页）；`taskIds` 上限复用 `MAX_TASK_EVENTS_LIMIT`（100），超出 `invalid_arguments`。③ **cursor 与 taskIds 互斥**：同给 ⇒ `invalid_arguments`（schema description 的「cursor 无效或与过滤条件不匹配」从此成立）。④ **debug 诊断面（可选布尔）**：true 时回执多一个 `debug` 键（`mode`: direct｜scan / `wanted`: 过滤键实际取值 / `hit_count`；扫描路另带 `scan_views` 两视图活游标态）；**缺省或 false 时整个键不存在**（回执既有键集逐字不变）。⑤ **无过滤路径零回归**：扫描面（serviceViewCursors / 归并 / 游标编码）逐字未动 | ⚠️ **行为变更一处（修复）**：带 taskIds 的查询从「恒空 + 全表回扫」变「命中即返回、next_cursor 恒 null、不回扫」—— 此前依赖空结果的调用方需同步；⚠️ **taskIds+cursor 同给从静默（cursor 被扫描面消费、过滤恒空）变 `invalid_arguments` 拒收**；✅ 纯增量：新增可选入参 `debug` 与可选回执键 `debug`（缺省不出现 ⇒ 既有回执形状逐字不变）；✅ 未新增错误码（复用 `invalid_arguments`，附录 A 既有码）；✅ tools/list 七十九件不变；无过滤扫描面语义一字未动；守卫新增 orchestration.test.ts 直读面 6 例（直读命中 / 游标越过仍命中 / 空页不回扫 / 互斥拒收 / debug 键面 / 上限拒收），报告见 `reports/weak-model/task_1798171189942_1.md` |
| v1.97 | 2026-12-25 | **补授权受理联动墙钟续期（§2.44 增补 · tools/list 七十九件不变）**（task_1798167182871_1 · mission_1798081877280_37 R1）：① **背景（实证 task_1798078110915_12）**：10:11 起跑 60min 硬顶 → 10:49 worker 走合同提问回路请扩域 → 11:05:15 父会话 steer 补授权受理 → 11:08:31 墙钟到点杀进程（存活 3596661ms ≈ timeout-ms 3596490）—— 补授权只改合同不刷新墙钟预算 ⇒ 扩域后仅剩 3.5 分钟，worker 刚拿到 granted 回执开始落码即死（「批了也做不完」）。② **续期口径（下限）**：补授权受理成功后，`running` 任务按剩余工作量续期 —— 续期量 = max(既有 timeout-ms, 已开工墙钟消耗)，夹紧到单次延长上限 ⇒ 新墙钟 ≥ 受理时刻 + 既有 timeout-ms（受理那一刻起至少还有一个完整合同预算）；**不按新增路径条数加成**（路径条数与剩余工作量没有稳定关系，且会让预算取决于人工拆批的粒度）。③ **落点**：app 层 `task-service` 的 `renewTaskTimeoutAfterPathAuthorization`（续期量口径的唯一事实源，内部走既有 `extendTaskTimeout` ⇒ 与兜底巡检共用同一拍绝对到期时刻 + 在飞轮次同一时刻重排，不另起计时器）；补授权受理面（`TaskPathAuthorizationService`）经 store 实例索引的端口登记处（`task-timeout-renewal-port.ts`）调用它 —— 受理面没有执行环实例，按 store 认人才不会续错那一份墙钟。④ **留痕**：授权审计行新增 `timeoutRenewal` 栏（status = extended / skipped / failed，含 addedMs / requestedMs / old+new 到期时刻 / clamped）；墙钟延长另起一行 `kind: 'timeout_extension'`（既有写口，不换文件）。⑤ **纪律**：续期失败（not-running / no-deadline / 本进程没有执行环）**不阻断授权受理**，如实留痕；`running` 之外的相位不续；**无补授权时墙钟行为逐字不变**；`auditTaskWriteScope` 与 idle 判罚一字未动 | ⚠️ **行为变更一处**：对 `running` 任务补授权 ⇒ 该任务墙钟被延长（既有 timeout-ms 起步）；✅ **工具面零变更**：tools/list 七十九件不变、未新增入参 / 错误码 / 状态词，**工具回执形状不变**（不新增键）；✅ **门禁不放宽**：G2 写范围判定、forbiddenPaths、验证命令语义一字未改；✅ **idle 判罚未动**；守卫新增 `src/app/services/__tests__/task-timeout-renewal.test.ts`（5 例：续期量口径 / 下限 / 夹紧 / 拒收三档 / 端口登记处）与 `src/stratix-gateway/service/__tests__/task-path-authorization-timeout-renewal.test.ts`（3 例：端到端续期后旧墙钟到点不被杀 / 续期被拒不阻断受理 / 本进程没有执行环）；报告见 `reports/weak-model/task_1798167182871_1.md` |
| v1.96 | 2026-12-25 | **合同派生写范围：import 贯通面派生 + 派生放行留痕（§3.9 新增 · tools/list 七十九件不变）**（task_1798164140171_10 · mission_1798122373512_138）：① **背景（_82 R1 实证）**：派单合同 allowedPaths 全靠人肉枚举，worker 必改的 **import 贯通面**（改了 A，A import 的 B 也得跟着改）不在合同 ⇒ G2 判 write_scope_violation ⇒ 好交付被冤杀、整轮白烧。② **规则（§3.9 四条）**：种子 = 改动集 ∩ 人工白名单；沿 import 边广度优先可传递；forbidden 压制优先；只开改动集内的面。③ **落点**：纯判定面 `src/app/services/task-derived-scope.ts`（零 fs / 零子进程）+ node 实现 `src/app/services/task-derived-scope-node.ts`（只读改动集内源码文件：单文件 1 MiB、改动集 200 文件上限）；接线两处 —— G2 交付审计（`task-delivery-node.ts`）与收尾暂存/写域外交接单列（`task-workspace-lifecycle-node.ts`）。④ **留痕**：审计 JSON 新增 `derivedScope` 键（仅在确有派生放行时出现，条目含 importedBy / specifier / chain）+ 台账 `<dataDir>/task-artifacts/<taskId>/derived-scope.jsonl`（append-only）。⑤ 守卫：`src/app/__tests__/task-derived-scope.test.ts`（纯判定 7 条 + 说明符解析 3 条 + node 2 条 + G2 端到端 3 条） | ⚠️ **行为变更一处**：G2 写范围审计对「合同未列但属改动集内 import 贯通面」的路径不再判越界（派生放行）；与 import 图无关的真越界路径**照旧拒收**（失败码词表逐字不变）；✅ **forbidden 判定与 `auditTaskWriteScope` 裁决函数一字不改**（只补白名单）；✅ 派单受理面（§2.2 合同一致性预检 / 续 WIP 预检 / §3.7 合同修订回路）逐字不变；✅ **tools/list 七十九件不变**（零新工具 / 零入参 / 零错误码）；报告见 `reports/weak-model/task_1798164140171_10.md` |
| v1.95 | 2026-12-25 | **delivery_merge detached 死锁解除：门零幂等先走 + 拒收信封带回落根修复线索（§2.64 增补 · tools/list 七十九件不变）**（task_1798154863587_1 · mission_1798151918833_14）：① **背景（实证 2026-12-25 06:4x）**：发版部署有意把主根置于 detached HEAD，实例未配 `STRATIX_DELIVERY_MERGE_DEV_CHECKOUT` ⇒ completed 交付的 `stratix_delivery_merge` 在**门零**（分支态守卫）直接拒绝（错误只说 detached at <sha>，不给修复线索），且 `already_merged` 幂等门（门二/门三）排在门零之后走不到 ⇒ completed 交付收割死锁，父会话被迫做三步引用手术（手工合并 → 快进分支 → push → 主检出 ff）才走通正门（mission_1798150263573_30）。② **门零幂等先走**：主根 detached 且没配回落根时，拒收之前先跑幂等探针（merge-base 祖先 / 同树两判，与门二/门三**同一把尺**，零副作用零引用变化）—— 已并回 ⇒ 照回 `already_merged` 幂等回执；同树探针崩了 ⇒ 照纪律 failed（判不了 ≠ 判没了）；真未并回才走门零拒收。**配了回落根的正路与回落检出自身的分支态守卫一字未动**。③ **拒收信封带修复线索**：死因在 detached at <sha> 之外写明「回落根未配置（STRATIX_DELIVERY_MERGE_DEV_CHECKOUT）」+ 一行修复指引（设为开发检出路径并重启服务走回落正门，或人工并回）。④ **不加 boot 缺省**：回落根解析保持「显式配置才回落」（惯例路径因实例而异，硬编码白名单反而错），死锁由②③解除。⑤ 守卫：`delivery-merge-guards.test.ts` 增 4 例（⑬ ff 后同树 / ⑬b merge-base 祖先 / ⑬c 同树变体 / ⑭ 信封变量名 + 配了回落根正路反向钉）；§2.64 补 detached 场景行为与回落根语义两段 | ⚠️ **行为变更两处**：detached + 未配回落根时 ①已并回交付从 failed → `already_merged`（幂等门次序提前，零副作用）；②真未并回的拒收 `detail` 变长（新增变量名 + 修复线索；既有断言钉的 `detached` / `不在分支上` 字样保留，失败结局与现场保留语义不变）；✅ **tools/list 七十九件不变**（零入参 / 零错误码变化，信封文案变宽不改变错误码 `illegal_transition`）；✅ 配了回落根的正路、回落检出守卫、dirty/探针失败各门次序与语义逐字不变；报告见 `reports/weak-model/task_1798154863587_1.md` |
| v1.94 | 2026-12-24 | **编组任务改指派名单：`stratix_mission_update` 增可选入参 `units`（§2.59 增补 · tools/list 七十九件不变）**（task_1798080315930_23 · mission_1798058306692_50）：① **背景（实证）**：上游限流（`rate_limited` 运营死因）把编组任务打回 `pending` 后重派要**换车道**，而 `stratix_mission_update` 的 units 被 schema 门拒收（「参数 units 不是已知字段」）⇒ 名单钉死了点名角色时改道一律不许（`reroute_blocked_by_mission_units`），池均衡 R1 把改道缺省翻成 `reject` 之后，这条重派没有通路 ⇒ 编组任务卡死 `pending`。② **新可选入参** `units`（数组，字符串项，`maxItems: 256`，**替换**语义）：落点是 **core 世界态**（`mission.assign` 命令）—— 名单的真相本来就住在 `mission.unitIds`（派单面的钉死判定、status / confirm 的读回面都读它），**不走** `mission-metadata.json` 账本（另开文件面 ⇒ 两份真相必然漂移）；`priority` / `labels` / `brief` 三项落点**一字未动**。③ **校验**：形状与 `character_` 前缀角色 id 映射复用建单的**同一份**解析（`tools/unit-roster.ts` 的 `resolveUnitsArgument`）；**存在性校验更严** —— 场上没有的单位 id ⇒ `invalid_arguments`（改名单**不静默剔除**：建单剔未知单位并报 `dropped_units`，改名单是合同动作，静默剔人等于派错车道）。④ **相位闸**：只在 `draft` / `pending` 可改（core 的 `mission.assign` 动作本身就只认这两相）；`confirmed` / `running` 的名单**已经生效** ⇒ 拒收（`invalid_arguments` + `details.code=mission_units_locked`，零副作用），换车道先 `stratix_mission_withdraw` 撤回确认退回 `pending` 再改。⑤ **回执**：`data.units` 与 `data.updated[].units` 都是 `[{ id, name }]`（与 `stratix_mission_confirm` 同一形状 —— 两入口不许各说各话），发生角色 id 映射时另带 `data.units_mapped`。⑥ **整批要么全成要么全不成**（名单里有不存在的单位 / 相位不允许改名单 ⇒ 一条都不改）。 | ⚠️ **入参面新增**：`stratix_mission_update` 多一个**可选**数组入参 `units`（严格形状校验的客户端需跟随；不传 = 行为逐字不变）；⚠️ **回执形状变宽**：`data.units`（没改名单时为 `null`）与 `data.updated[].units` 两个键（加字段、不改既有键语义）；⚠️ **units 走 core、其余三项走账本**（两套落点，各自单一出处）；✅ **工具件数不变**（tools/list 七十九件）、**未新增错误码**（复用 `invalid_arguments`，机器码在 `details.code`）、**未新增 HudCommand**（复用既有 `mission.assign`）；✅ **派单面零触碰**：改道缺省（`reject`）、`reroute_rejected` / `reroute_blocked_by_mission_units` 两条机器码、占用明细口径**一字未改**；守卫新增 `src/stratix-gateway/mcp/__tests__/mission-units-update.test.ts` 11 例（改完名单按新名单派单零 `reroute_notice` / 非法 unit 拒收且零副作用 / 未改名单而角色不匹配的派单维持 R1 缺省 / confirm 回执与 update 回执的名单逐字一致 / 相位闸 / 只改名单不碰账本 / draft 补名单 / 清空名单 / 角色 id 映射）；报告见 `reports/weak-model/task_1798080315930_23.md` |
| v1.93 | 2026-12-23 | **run 回执的读面接线：幂等命中回放 + 查单面（§2.2 / §2.3 增补 · tools/list 七十九件不变）**（task_1797970004686_6 · Agent 兼容 S4 读面）：S4 只落了**写面**（app 层 task-service 的 `runReceipt` / `runReceiptByIdempotencyKey` + 持久层 `task_run_receipts` 表），`src/stratix-gateway` 与 `src/core` 对 runReceipt / runId **零生产消费** ⇒ 幂等命中回放与查询面拿不到 accepted / done / runId，「受理结果未知时查原 run，不能新建一单碰运气」（AGENT-COMPAT §7.6）跨重启**不可查**。现补**读面接线**（**不新增工具件数**）：① **幂等命中回放面**（§2.2）：`stratix_task_assign` 同键重放命中（内存快照或持久层那条）且那条单**跑过 run** 时，回执多一个 `run_receipt` 段 —— `run_id`（当前轮）/ `first_run_id`（首次派发那一轮）/ `state`（`accepted` 受理≠完成 / `done` / `error`）/ `kind` / `seq_max` / `event_count` / `accepted_at` / `settled_at` / `updated_at`；② **查询面**（§2.3）：`stratix_task_status` 在这条任务有回执时同样带 `run_receipt` 段；③ **两条腿**：进程内那份（app 层 task-service 的台账，组合根经两个新可选端口 `McpHost.runReceipt` / `McpHost.runReceiptByIdempotencyKey` 注入，公共端点与副驾端点同一实例）→ 跨重启那份（工具层直读 `task_run_receipts` 表；进程内那份**新于**库里那份时**以进程内为准** —— 受理那一刻就落库，库里的行可能停在受理那一刻）；④ **零回退**：没跑过 run 的任务**连键都不带**（回执 / 详情形状与此前**逐字不变**）；首派（`idempotent_replay=false`）不带该段；⑤ **判不了就说判不了**：表还没建 / 库不可用 / 行坏了 ⇒ 如实「没有回执」，**不打断**重放与查询，也**绝不造**默认回执（回执是**旁挂**事实） | ✅ **纯增量**：tools/list 七十九件不变、未新增错误码、未新增 HudCommand、既有工具的名字 / 入参 / 语义 / 次序逐字未变；⚠️ **读面变宽一处**：幂等重放与查单在「有回执」时多一个 `run_receipt` 段（**条件键**，缺省不出现 ⇒ 零回退）；⚠️ **新增两个可选端口**（`McpHost.runReceipt` / `McpHost.runReceiptByIdempotencyKey`；缺省不挂 ⇒ 行为与此前逐字不变，stdio 等宿主即此）；⚠️ **跨重启那腿只在宿主有账本通路时回库**（回执表与任务账本同库；无账本通路的宿主不为此开库）；守卫新增 `src/stratix-gateway/mcp/__tests__/run-receipt-wiring.test.ts` 7 例（进程内腿 / 跨重启腿 / 进程内优先 / 零回退三例）；报告见 `reports/weak-model/task_1797970004686_6.md` |
| v1.92 | 2026-12-22 | **派单合同↔验收一致性预检的 declared_path 引文降噪 R2（§2.2 规则② 收紧 · tools/list 七十九件不变）**（task_1797893597171_1 · mission_1797886693053_12）：① **背景（实证）**：2026-12-22 m4（mission_1797884550449_4 · task_1797886639168_12）派单时，预检把 brief 正文里「交付信封 changes=[]、workspace.diff 空」这句**实证陈述**提到的裸词 `workspace.diff` 判成 declared_path「必须动」，并建议「补进 allowedPaths」—— 落点解析是「裸路径词 ⇒ 仓内**唯一同名**文件」，而仓里唯一叫 `workspace.diff` 的文件恰是**历史探针工件** `reports/live/2026-12-21-pull-reserve-r4/artifacts/task_1797793062273_1/workspace.diff`。实为**引文非写落点**（那句里的 `workspace.diff` 是**交付信封的字段名**）：建议失真且**诱导扩权**（预检自身声明不自动改合同，但建议本身就是错误信号）。② **改动**：在**既有意图分档**（红线 / 只读 / 写域声明 / 写，判据与 `deliverable-intent.ts` 读/写分档同源）上加**一档「引文」** —— 路径是**历史工件形态**（`reports` 之下 `artifacts/<task_id>/…` 或文件名就是历史任务号，如 `reports/weak-model/task_<id>.md`）**且**所在句是**引用语境**（实证 / 背景 / 历史语气，或只读作用域如「必读清单：…」）⇒ 降为**只读引用**（进 `readReferences`，**不进** `uncovered` / `forbiddenConflicts` / `suggested_allowed_paths`，**不进**告警文案）；③ **不吞真落点**：写标记**直接支配**该路径时（「产出 reports/x.md」）⇒ 仍是写落点（形态相同、语气不同 ⇒ 判定不同）；真机证据目录（`reports/live/<日期-…>/`，**不在** `artifacts/` 之下）**不算**历史工件形态 ⇒ task_1797684978433_28 那条真机证据目录漏列仍被抓到 | ✅ **工具面零变更**：tools/list 七十九件不变、未新增错误码、未改任何工具的入参 / 返回；✅ **只建议不自动改合同**语义一字不动（`autoExtendAllowedPaths` 缺省 false；差集为空 ⇒ 回执**连键都不带**）；✅ **红线不动**：落在 `forbiddenPaths` 内的强制触点只报「合同自相矛盾」，**永不放宽**、也不并进 `allowedPaths`；✅ **G2 交付审计语义一字不动**；⚠️ **行为变更一处（收紧）**：**引文语境**里的历史工件路径不再进强制触点 ⇒ 差集变小 ⇒ 预检不再为引文弹「补合同后重派」（降噪掉的是误报；历史真实漏列三例 `adapters/dsh.ts` / 零残留验收 4 文件 / 真机证据目录仍被抓到）；⚠️ **新增一个只读结果字段** `readReferences[].citation`（纯判定层内部字段，**不进回执、不进告警文案** ⇒ 回执形状逐字不变）—— 引文降了什么、为什么降，要看得见；守卫新增 `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-citation-intent.test.ts` 12 例（**双向**钉死：① m4 派单原样重放 = 零补合同建议；② 真写落点仍照常建议） |
| v1.91 | 2026-12-22 | **发版漂移可观测的只读查询面（§2.76 新增 · tools/list 七十八件 → 七十九件）**（task_1797886721654_14 · task_1797890981150_22 续）：2026-12-22 04:18 实例重启到 `aaa92507` 后 30 分钟内 master 又并了 m78-R2.1(`078b9a21`) 与 m45(`5f32c790`)，运行实例落后 2 合并 —— 父会话只能手 curl `/api/health` 对照 git log 才发现（「合并后第一空窗换新版」这条纪律没有产品支撑，漂移不可见就会带旧语义派新单）。现新增 `stratix_release_drift`（domain `release` / verb `drift` / 排序位 33.5，紧跟发版动作口 §2.65）：① **回执七键恒在**：`runtime_commit`（实例运行提交）/ `origin_master_commit`（基线提交）/ `origin_master_source`（基线取自哪条引用：`refs/remotes/origin/master` 或 `refs/heads/master`，**就新者胜**）/ `behind_merge_count`（落后的合并提交数，全量计数）/ `behind_merges`（落后合并清单：短 sha + subject 摘要，近 20 条）/ `behind_merges_truncated`（清单被上限裁过）/ `in_sync`（实例提交与基线提交是否逐字相同）。② **只读面**：只用 `rev-parse` / `merge-base --is-ancestor` / `log` 三类只读命令，**绝不 fetch**（远端追踪引用保持原样 ⇒ 基线是**本地已知的** origin/master，不是远端实时状态；想要远端实时请人工 fetch）、**绝不重启**、绝不改任何 git 引用 —— 执行面仍是 `stratix_release_deploy`。③ **不造默认值**：拿不到实例提交 / 拿不到基线 ⇒ 报 `internal_error` + `details.reason`，**不回「清单为空 + 计数 0」冒充同步**（compact 投影会丢 `null` 键 ⇒ 成功路径七键恒定、落后态与同步态逐字同构）。④ **为什么另立只读面**：漂移是**活事实**（随 origin/master 前移而变），不是开机一次性内存快照（`stratix_reconcile_report`）、不进 O(1) 承诺的 `/api/health` 热路径、不塞 `world_snapshot` 的 `server` 段、也不混进写面 `stratix_release_deploy`。⑤ **运行提交同源**：`runtime_commit` 取 `captureRuntimeIdentity()` 的 `commit` —— 与 `GET /api/health` 的 `health.commit` **同一份**（不另跑 git 解析） | ⚠ **新增一件只读工具**：tools/list 七十八件 → 七十九件，既有七十八件的名字 / 入参 / 语义 / 次序**逐字未变**；⚠ **零新增错误码**（复用 `invalid_arguments` / `internal_error`，全在附录 A 总表内）；✅ **只读**（`readOnly=true`）—— 不重启、不改引用、不 fetch；✅ **不新增状态通道 / 持久化表 / 状态机**；✅ **既有工具面零语义改动**（只增一件只读查询工具）；守卫新增 `src/stratix-gateway/mcp/__tests__/release-drift.test.ts` 与 `src/stratix-gateway/service/__tests__/release-drift-node.test.ts`；报告见 `reports/weak-model/task_1797890981150_22.md` |
| v1.90 | 2026-12-22 | **附加仓改动审计 + 附加仓写域声明（§2.1 schema 增补 / §2.2 补边界 · tools/list 七十八件不变）**（task_1797886639168_12 · m4）：① **背景（实证）**：2026-12-22 发布探针 `task_1797884483745_5`（`extra_rw_paths=[stratix-world]`）证明 worker 在附加可写仓里 touch / ls / rm 一直做得到，而**交付信封 `changes=[]`、`workspace.diff` 空** —— 附加仓的改动**既不进 g2 写域审计、也不进交付快照** ⇒ 合法的 world 仓改动（LPC 素材）要么**交付失明**、要么**越界改动没人看见**。② **新可选入参** `workspace.extraRwScope`（下划线拼写 `extra_rw_scope` / `scope_paths` 也收）：按仓声明「这个仓只许改这些子路径」；`repo` 必须**已列进** `extraRwPaths`（没点名过的仓沙箱不开洞）⇒ 点名了没列进 ⇒ `invalid_arguments` **零副作用拒收**（不建单）；`scopePaths` 是**仓内相对**路径前缀（尾缀 `/**` 折成目录前缀；禁绝对路径 / `..` 段 / 其它通配）。③ **新留痕面**：派单瞬间拍基线（HEAD + 脏路径）存 `task-extra-rw/<任务号>.json`（**不进交付证据目录** —— 那儿的非空文件会被回收器当成「有交付证据」）⇒ 交付时按「当前面 − 基线面」算这条任务的账，并上 `git diff --name-only <基线HEAD>..<当前HEAD>` 的**提交面**路径（worker 在附加仓里 commit 过 ⇒ 工作树干净 ⇒ 只看 status 会全漏）；按仓记**未跟踪 / 已跟踪脏改 / 提交面**三段路径事实与计数，**零改动如实记零**；**计数照实、明细封顶**（单仓明细上限 200 条，超出打 `truncated`；仓数上限 32）；仓不是 git 仓 / git 不可用 / 提交面 `git diff` 失败（基线提交不可达）⇒ 该仓记「不可用」（或判不完整），**不猜**、**不把「看不见」说成「没改」**；派单时没采到基线（老任务 / 采基线失败）⇒ 改动**无法归属** ⇒ 该仓同样记「不可用」，**既不说零也不说改动**（存量脏账记到本单头上是误伤，说零是撒谎）。整体结论：有越界 ⇒ `failed`；有任一仓判不了或判不完整 ⇒ `unknown`（不许被「通过」盖过去）；全判得出来且无越界 ⇒ `passed`。④ **回执**：`stratix_task_complete` 的回执在有改动时带 `extra_rw` 键（计数 + 明细路径 + 摘要 + 留痕落点），**零改动 / 未声明 / 端口缺席 ⇒ 不带键**（探针式零改动任务的交付形状**逐字不变**）。⑤ **回收判据**：回收审计行读 `extra-rw-audit.json` ⇒ 带 `extraRw` 键（status / 改动的仓数 / 改动的路径数 / 各仓明细）；**没有留痕 ⇒ 不带键**。⑥ **不改 G2**：写范围审计（G2）语义一字不动，仍只判**任务工作区内**的越界 —— 附加仓审计只把 G2 看不见的那一面**补上留痕**，不顶替它 （详见 `docs/MISSION-GOVERNANCE.md`「附加仓改动审计」小节、`docs/UBIQUITOUS-LANGUAGE.md`「附加仓改动审计」词条） | ⚠️ **行为变更一处（新增留痕面）**：显式声明 `extraRwScope` 且附加仓确有改动 ⇒ 该仓的改动路径会被**记进留痕**，落在声明之外的路径**记越界项**（留痕 + 计数，**不单独判失败**）；✅ **纯增量**：新增**一个可选入参**（缺省行为逐字不变），既有七十八件工具的名字 / 入参 / 语义 / 次序**逐字未变**；⚠️ **未新增工具**（tools/list 七十八件不变）/ **未新增错误码**（复用 `invalid_arguments`）/ HudCommand；⚠️ **已知缺口（如实记）**：交付信封（`delivery.json` 的 `changes` / `workspace.diff`）与结果信封落在 `src/app/**`，**不在本单写面内**（`packages/task-engine/**` 禁改）⇒ 附加仓事实目前只进**交付回执**与**回收审计行**，尚未进 `delivery.json` / `stratix_task_result`（已提合同问题，回执未到前不硬写）；守卫新增 `src/core/dispatch/__tests__/extra-repo-audit.test.ts`（判据层）、`src/stratix-gateway/service/__tests__/extra-repo-audit.test.ts`（扫描层：world 仓有改动 ⇒ 审计看得见 / 无改动 ⇒ 留痕记零且回执形状不变）、`src/stratix-gateway/mcp/tools/__tests__/task-extra-rw-scope.test.ts`（派单面声明 + 交付回执）与 `src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts` 增例 2（回收审计行带/不带 `extraRw`）；报告见 `reports/weak-model/task_1797886639168_12.md` |
| v1.89 | 2026-12-22 | **任务合同的附加可写仓路径（§2.1 schema 增补 / §2.2 补边界 · tools/list 七十七件不变）**（task_1797877158370_79）：① **新可选入参** `workspace.extraRwPaths`（广播拼写；下划线拼写 `extra_rw_paths` 也收 —— 拼写归一层归一后进实现）：「工作区即 world 仓」类任务（m97 星球美术线、后续 LPC 素材线）此前撞同一堵墙 —— worker 沙箱 `bwrap --ro-bind / /` 只把 stratix 任务工作树、execution/{data,logs}、/tmp 等列入可写，world 仓落在只读根内 ⇒ `git switch -c` 写 `.git/refs` 撞 EROFS（只读文件系统）、一条交付都落不下（真机 `task_1797865668123_59`：worker 连提两问阻塞，父会话只能手工把 world 仓克隆进 `execution/data/world-clone` 才解堵）。现把「这条任务还要在哪个仓里干活」写进**任务合同** ⇒ 沙箱给那些仓各开一个**可写**洞（`--bind <仓> <仓>`）⇒ refs 可写 ⇒ `git switch` / `git commit` 正常。② **贯通链路**（四处）：派单入参 `workspace.extra_rw_paths` → 任务合同 `TaskWorkspaceSpec.extraRwPaths`（随 `task_meta` 落库、跨重启读回）→ worker spec（`src/app/services/task-service.ts` 的 `executionOptionsFor` → `SpawnOptions.extraWritableDirs`）→ 沙箱构造（`src/app/services/cli-transport/runtime.ts` 的 `resolveSandboxPolicy` → `buildSandboxWhitelist` → bwrap bind 清单）。③ **路径校验一把尺两处用**（`sandbox-whitelist.ts` 的 `checkExtraWritablePath`）：必须绝对路径、禁 `..` 段、禁 `.git` 段、禁 `/`、禁落在 `/proc`·`/dev` 之下；非法 ⇒ 派单面 `invalid_arguments` **零副作用拒收**（不建单、不建工作区、不占角色、不起 CLI），沙箱面纵深防御再挡一次（不给洞）。④ **零回归**：缺省**不物化**（键不出现）⇒ 落库 spec、回执与沙箱 bind 清单与本单之前**逐字相同**；⑤ **回执**：只在显式声明时带 `extra_rw_paths` 键（缺省时回执形状逐字不变） | ⚠️ **行为变更一处（新增可写面）**：显式点名 ⇒ 那些仓在 worker 沙箱内**可写**（此前只读）；✅ **纯增量**：新增**一个可选入参**（缺省行为逐字不变），既有七十七件工具的名字 / 入参 / 语义 / 次序**逐字未变**；⚠️ **未新增工具**（tools/list 七十七件不变）/ **未新增错误码**（复用 `invalid_arguments`）/ HudCommand；✅ **写范围审计语义一字不动**（G2 仍按 `delivery.allowedPaths` 判**任务工作区内**的越界 —— 附加可写仓里的改动不在那个 diff 里，G2 看不见它，那条仓的交付由那条仓自己的流程验收）；守卫新增 `src/app/__tests__/sandbox-extra-writable-paths.test.ts` 9 例（清单结构 5 + 校验尺 2 + 真 bwrap 冒烟 2，含 m97 事故复现：点名 ⇒ `git switch -c` 成功、不点名 ⇒ 撞只读根失败）与 `src/stratix-gateway/mcp/tools/__tests__/task-extra-writable-paths.test.ts` 7 例（合同落库 / 缺省不物化 / 非法路径零副作用拒收 / 报错逐条点名 / 真门双拼写 / 广播面拼写）；报告见 `reports/weak-model/task_1797877158370_79.md` |
| v1.88 | 2026-12-21 | **failed 交付的编组相位判据（交付状态维度）+ 原生并回通道（§2.55 补边界 / §2.64 新增可选入参 / §2.2 补报告落盘纪律 / §3.8 新增 · tools/list 七十七件不变）**（task_1797854573942_16 · mission_1797854548508_21 R2）：① **相位判据多一维**（§3.8 新增）：既有判据只看失败分类码（答「谁的责任」），看不见交付状态（答「留下了什么」）⇒ 真机三连打架 —— R1（`task_1797853659237_7`，dsh 车道凭据缺失 ⇒ `nonzero_exit`、零改动零快照）落 `abort` ⇒ 编组被连坐烧成 `cancelled` 墓碑，与 m33-R2 的「零改动 failed ⇒ 编组回 `pending` 可重派」**直接矛盾**；m35（`task_1797849834803_21`）门禁全绿后死在「写交付报告」步（墙钟判死）、**快照已成形** ⇒ 运营死因改道回 `pending`（成果留在原地、重派等于重跑），父会话只能手工 `git merge` + `stratix_delivery_merge rescue=true` 梯二补台账绕行。判据单源 = `src/core/mission/failed-delivery-disposition.ts`（`failedDeliveryState` 三态：formed / none / unknown；`missionDispositionForFailedTask` 出档位）：**零交付 ⇒ `pending`（可再次确认重派，不连坐）；快照已成形 ⇒ `awaiting_review`（不连坐、不重派，交付等父会话裁决）；复核对每次失败还给两条更硬的事实：**内容级判空**（复核说改动清单是空的 ⇒ 空提交也不算交付物 ⇒ 仍是零交付 ⇒ `pending`）与 **交付级门禁红**（验尸 / 交付复核把这份交付判死 ⇒ 照旧连坐 `cancelled`；任务级分类码看不出门禁红时由它兜底）；门禁红 / 人为否决（`verification_failed` / `write_scope_violation` / `delivery_evidence_incomplete` / `size_limit_exceeded` / `proxy_rejected` / `aborted`）⇒ 逐字不变仍连坐 `cancelled`；分类码维（`missionDispositionForTaskFailure` / `OPERATIONAL_FAILURE_CODES`）**一个字没动**，新维度只**追加**档位、既有档位在没有新事实时逐字不变（判不了 ≠ 判没了）。② **原生并回通道**（§2.64）：`stratix_delivery_merge` 新增**可选入参** `mergeFailed`（布尔，缺省 false）—— failed 但**留下了交付快照**的交付可由产品直接并回基线并记台账（回执 `source=failed_merged`），**取代**「父会话手工 git merge + rescue=true 补台账」两步绕路；资格门三道缺一不可（快照成形 / **门禁证据不是红的**（g2 或 postMortem 段存在且 `status ≠ 'passed'` ⇒ 拒；**没有门禁段 ⇒ 放行**，由父会话用 `merge_failed=true` 这一显式动作裁决 —— failed 任务多半死在交付复核之前，压根没有机器可核的门禁段，真机 m35 就是这一形态；**不回落到** completed 路径那把老尺）/ 失败码不是门禁红），任一不满足即 `illegal_transition`（零 git 动作、零台账）；**`rescue=true` 的既有窄门逐字不变**。③ **未并回清单纳入 failed 交付**（§2.55）：failed 但有快照的交付也进清单（此前只扫 `done`），并回后台账行是第二类排除事实 ⇒ 该交付随即被排除；零交付的 failed 不进清单、也不混进 `unknown_count`。④ **报告落盘纪律**（§2.2）：任务指令 / `brief.deliverables` 点名报告落点时写明「**报告在门禁通过后、快照前落盘（边跑边写）**」—— m35 死在「写交付报告」步那一刻快照已成形但报告还没落盘，父会话手里只有口头交代 | ⚠️ **行为变更两处**：① failed 交付的编组相位（零交付 ⇒ `pending`、快照成形 ⇒ `awaiting_review`，门禁红 / 人为否决与事实判不了那几档逐字不变）；② failed 但有快照的交付**进**未并回清单（此前只扫 `done`）；✅ **纯增量**：新增**一个可选入参** `mergeFailed`（缺省 false = 既有主路逐字不变）；⚠️ **未新增工具**（tools/list 七十七件不变）/ **未新增错误码**（复用 `illegal_transition`）/ HudCommand / 相位词表；✅ 新维度只追加档位：分类码维判据（`@stratix-rts/task-engine`）与既有连坐语义一字未动；报告见 `reports/weak-model/task_1797854573942_16.md` |
| v1.87 | 2026-12-20 | **一句话建队的服务端 MCP 工具面（§2.74 新增 · tools/list 七十六件 → 七十七件）**（task_1797772802273_4）：M2「一句话建队」此前只有**界面向导**（HUD）与 REST 端点（`/api/team-previews`）两条入口 —— 外部 agent 在 MCP 工具面**看不到**建队这件事（只能一句句手工 `stratix_character_create`）。现新增 `stratix_team_create`（**新增域** `team`；动词取既有受控词表的 `create`）：① **队形解析**复用既有意图匹配器（`team-intent-matcher`），认不出建队方式时落**缺省三件套**（实现 / 复核 / 副驾）并在回执里标 `template_source`（如实说清队形怎么来的）；② **四类向导模板**（按步骤来 / 几件事一起干 / 你看着分工 / 做完自己改到通过）的队形 / 拟名 / 人设 / 护栏 / plannedCommands **全部由既有团队预览服务产出**（app 层 `team-preview-service`）—— 工具层只把 MCP 宿主（core 总线 + 世界态）适配成该服务要的三个写面端口，**不新造写面、不新造状态源**；**缺省三件套**（认不出建队方式时的那一档）因既有链表达不了该档、而扩既有链超出本单合同写范围（合同修订回路未获回执 ⇒ 不硬写），在 MCP 工具面自带一份**最小生成路径**（口径与既有链逐字对齐，守卫钉住）—— 取舍见 `reports/design/one-sentence-team-r5.md`；③ **护栏合同**（在制品上限 / 验收命令 / 写范围）随编组任务 brief 落进世界态 ⇒ 重启后仍读得回（`GET /api/team-guardrails/:missionId`，R4 已有）；④ **零写 / 写面两段**：`confirm` 缺省 false = 只回计划（零写），true 才按计划落盘（建档 ×N + 立编组 + 接单开工）；⑤ **幂等台账**有界（32 条 FIFO 淘汰）—— 同一个 `idempotency_key` 重复调用回放首次回执、不再建第二支队；⚠️ **台账在进程内**（网关重启即清空 ⇒ 重启后同键会再建一队，边界已写进工具描述与入参说明；跨重启幂等见 `reports/design/one-sentence-team-r5.md` §7.3） | ⚠️ **新增一件工具 + 一个新域**（`team`）：tools/list 七十六件 → 七十七件，既有七十六件的名字 / 入参 / 语义 / 次序**逐字未变**；✅ **零新增错误码**（复用 `invalid_arguments` / `driver_not_active` / `internal_error`，全在附录 A 总表内）；✅ **不新增状态通道 / 持久化表 / 状态机**：写面走既有 `HudCommand.character.create` / `mission.create` / `mission.confirm`，护栏合同落在既有 mission brief 上（不另起一张表）；⚠️ **新增两个可选入参**（`formation` / `confirm` / `instance_id` / `idempotency_key` 均为选填，缺省行为见 §2.74）；⚠️ **硬前置如实写在工具描述里**：建队需要本项目有活跃 driver 与非空名册（与界面向导同一套守门，不是本工具另加的）；报告见 `reports/design/one-sentence-team-r5.md` |
| v1.86 | 2026-12-20 | **派单合同↔验收一致性预检的 declared_path 降噪（§2.2 规则② 收紧 · tools/list 七十六件不变）**（task_1797747068496_21 · mission_1797747068496_21）：v1.83 那条预检的反推规则②「交付要求点名的落点」用**短窗口**判「禁改 / 只读」语境 ⇒ 把 SPEC 正文里的**纯读引用**误报成「worker 必须动」的强制写触点，每单都弹「补合同后重派」建议，照做反而**错误扩写域**（警报疲劳 ⇒ 真漏列警告被淹）。2026-12-20 双实证的 **5 连误报**：① `tsconfig.build-backend.json`（tsc --noEmit 只读）；② `docs/UBIQUITOUS-LANGUAGE.md`（「术语按 XX」纯引用）；③ `reports/design/whitebox-readiness-20261220.md`（背景引用）；④ `packages/task-engine`（正文提及目录 ≠ 要写全目录，实际只写 `packages/task-engine/package.json` 且已在 allowed）；⑤ **import_closure 连坐**（把引用了 `docs/UBIQUITOUS-LANGUAGE` 的 src/ 下测试文件标成「强制触点落在 forbiddenPaths 内 ⇒ 合同自相矛盾」，全为误报）。现把规则②从「短窗口关键词」改成**意图分档**（红线 / 只读 / 写域声明 / 写，判据与 `deliverable-intent.ts` 的读/写分档同源）：纯读动词短语（跑 / 读 / 参照 / 按 XX 文档 / 术语按 / 对照 / 实证引用）与**命令参数形态**降级成纯读引用；**目录级提及**被同正文的**精确文件路径**收窄（不推断整目录）；**连坐（import_closure / test_impact / route_mount 连带面）只从「必须写」的种子发起**（纯读来源不连坐） | ✅ **工具面零变更**：tools/list 七十六件不变、未新增错误码、未改任何工具的入参 / 返回；✅ **只建议不自动改合同**语义一字不动（`autoExtendAllowedPaths` 缺省 false；差集为空 ⇒ 回执**连键都不带**）；✅ **红线不动**：落在 `forbiddenPaths` 内的强制触点只报「合同自相矛盾」，**永不放宽**、也不并进 `allowedPaths`；✅ **G2 交付审计语义一字不动**；⚠️ **行为变更一处（收紧）**：正文里**纯读引用**不再进强制触点 ⇒ 差集变小 ⇒ 预检不再为纯读来源弹「补合同后重派」（降噪掉的是误报；真漏列三例仍被抓到）；⚠️ **新增一个只读结果字段** `readReferences`（纯判定层内部字段，**不进回执、不进告警文案** ⇒ 回执形状逐字不变）——降噪降了什么要看得见，便于核对；守卫新增 `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-noise-reduction.test.ts` 14 例（**双向**钉死：① 2026-12-20 两单 SPEC 重放 = 零误报告警；② 历史真实漏列三例 `adapters/dsh.ts` / 零残留验收 4 文件 / 真机证据目录仍被抓到）；报告见 `reports/design/task_1797747068496_21.md` |
| v1.85 | 2026-12-20 | **合同修订回路的「非法提问」留痕与告警有界（R2 返修补 · tools/list 七十六件不变）**（task_1797744577259_7 · mission_1797744577259_7 · R2 返修，承接 471dbdcd）：上一轮（v1.84）的回路**抬升被拒**那条路有界（`MAX_CONTRACT_QUESTION_ATTEMPTS` = 3，到顶不再每拍重试），但**提问文件本身不合法**那条路（串号 / 非法路径 / 不是 JSON / 超字节上限 ⇒ 解析拒收）**没有界**：提问文件是 **worker 写的**，泵**不替人删证据**（文件留着不动等人看）⇒ 写坏的文件会一直躺在盘上 ⇒ 每拍（10 秒）都往 `contract-questions.jsonl` 追加一行留痕 + 报一次警 ⇒ **无界增长**（一天 8,640 行/条任务）⇒ 真告警被淹掉、审计文件撑大（实证：探针实测 10 拍 ⇒ 10 行留痕 + 10 次告警）。现补：同一个拒绝码最多留 3 段留痕、3 次告警，到顶静默（换一个拒绝码 = 新的一段，重新计预算）；拒绝预算**单独一份状态表**（不并进抬升那一份 ⇒ 免得「被拒 → worker 修好 → 同一提问被抬两次」）；提问文件消失时按任务号清掉该任务的拒绝预算（状态表只留活着的任务） | ✅ **工具面零变更**：tools/list 七十六件不变、未新增错误码、未改任何工具的入参 / 返回；✅ **回路语义不变**：合法提问的拾取 / 抬升 / 裁决 / 回传 / 归档逐字未动，父会话可见面不变（`needs_you` 里仍是同一条 `task_question`）；✅ **归口与「抬升被拒」同款**（同一个 `MAX_CONTRACT_QUESTION_ATTEMPTS` 预算，两条路各自计）；⚠️ **行为变更一处（收紧）**：同一个拒绝码的留痕与告警从「每拍一条」改为「至多 3 条」⇒ 留痕行数变少（**审计仍查得到「问过、被拒过」**，且每行新增 `attempts` 字段可数）；守卫在 `src/app/__tests__/dispatch-pump-contract-question.test.ts` 增例 1（留痕与告警都到顶即止）；另在 `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-acceptance.test.ts` 增例 3（预检与回路的接口：预检文案点名运行时兜底、预检仍然只建议不改合同、回路的落盘文件不进预检强制触点 ⇒ 两套机制互不重叠）；报告见 `reports/weak-model/task_1797744577259_7.md` |
| v1.84 | 2026-12-20 | **worker 侧合同修订回路（§3.7 新增 · tools/list 七十六件不变）**（task_1797742123403_1 · mission_1797734977554_72）：派单合同漏列了 worker 必须写的落点时，SPEC 的逃生口是「先 `stratix_task_question` 请父会话裁决」—— 但那是**网关 MCP 协议工具**，worker（CC / DSH / minimax 通道）会话工具集里**没有**它（worker 侧没有 MCP 客户端接线）⇒ 那句逃生口对 worker 是**死信**：worker 只能硬写 ⇒ 交付审计 `write_scope_violation` ⇒ 编组任务连坐 cancelled（实证 task_1797732901932_65「工具通道未提供该客户端工具」/ task_1797399499333_14「DSH 通道明写不存在」/ task_1797645446676_17「未问直接写盘被拒」）。现补一条**落盘提问**回路（§3.7）：① worker 在自己工作区的 `.stratix-scratch/contract-question.json` 写下提问（该目录**已被写范围审计豁免**、`.gitignore` 忽略、收尾清理 ⇒ 写它不算越界、也不是交付物）；② 派单泵每拍拾取 ⇒ 抬成一条**真提问**（拉取式任务走 `askPullTaskQuestion`：持有校验 + `task.question_asked` 事件 + `pipeline.question` + 阻塞的 `stage = needs_copilot`；派单式任务挂同一形状的 `pipeline`，同一份纯函数 `pipelineAfterQuestion`）⇒ 父会话在 `stratix_copilot_status` 的 needs_you 段（类别 `task_question`）**看得见**（与 worker 直接调本工具的可见面逐字同款）；③ 父会话用 `stratix_task_steer` 的**补授权模式**（`allowed_paths` + `reason` + `by`）裁决扩域（既有 `TaskPathAuthorizationService`：合同当场扩开 + 复验 G2 + 落授权审计）⇒ 泵下一拍把回执写回 `.stratix-scratch/contract-answer.json`（`granted` / `partial`）⇒ worker 按回执继续干（不必硬写越界）。**与 v1.83 预检互补**：预检管派单方合同缺口（派单那一刻就看得出来），本回路管 worker 侧才发现的缺口（要等干活时才知道）—— 预检报告文案现在显式指向本回路为运行时兜底 | ✅ **工具面零变更**：tools/list 七十六件不变、未新增错误码、未新增 HudCommand；§2.36 `stratix_task_question` 的入参 / 返回 / 错误码**逐字未动**（回路走的是它那条记账路径，不是另一套语义）；⚠️ **行为变更一处（须父会话裁决才发生）**：worker 走回路 ⇒ 父会话在 needs_you 里多一条 `task_question`（这是本单要的可见性）；✅ **不扩 forbiddenPaths**（红线不动）、worker 不自批（扩域仍只由父会话的补授权通道做）；✅ **权限面收紧**：提问文件必须落在该任务自己的工作区且 `task_id` 一致（串号即拒）、所请路径按补授权同一把尺校验（绝对路径 / `..` / `.git` 一律拒）、拉取式任务还要过持有校验，**被拒的提问有留痕**（`<dataDir>/task-artifacts/<taskId>/contract-questions.jsonl`）；⚠️ **回路未接线时零行为变更**（两个口都没给 ⇒ 泵一拍都不多做：不读盘、不抬升、不告警）；守卫新增 `src/app/__tests__/dispatch-contract-question.test.ts`（19 例：解析 / 校验 / 落盘 / 归档 / 审计 / 两份 scratch 目录常量逐字同源）、`src/app/__tests__/dispatch-pump-contract-question.test.ts`（10 例：拾取 / 去重 / 派单式分支 / 被拒留痕 / 串号 / 非法路径 / 扩域后回执 / partial / 未接线零行为）、`src/stratix-gateway/service/__tests__/contract-question-loop-e2e.test.ts`（2 例：全链断言 + 授权留痕）与 `src/app/__tests__/task-service.test.ts` 增例 1（信封带回路块）；报告见 `reports/design/task_1797742123403_1.md` |
| v1.83 | 2026-12-20 | **派单前合同↔验收一致性预检（§2.2 补边界 · tools/list 七十六件不变）**（task_1797734010972_71 · mission_1797725381009_5）：派单预检此前只看**合同自己写明的**引用（`brief.deliverables` 的交付落点、验收命令里的 jest 位置参数、验收命令自己的输出落点），**看不见验收标准蕴含、但合同没写的强制触点** —— 事故三连：① `task_1797684978433_28`（R4 一句话建队向导）任务指令点名真机证据落 `reports/live/2026-12-19-team-wizard-r4/`，合同 `allowedPaths` 只有 `reports/design` / `reports/ui-ab` / `reports/weak-model` ⇒ worker 写完 15 个文件越界，任务 failed、编组连坐 cancelled；② `mission_1797713884137_13` R1（`task_1797712743974_1`）需求点名 `dsh.ts` 要改（常量转发导出），合同却把 `src/app/services/cli-transport/adapters/dsh.ts` 列进 **`forbiddenPaths`** ⇒ 合同自相矛盾，R2 才补列；③ `mission_1797693619888_90`（`task_1797723473637_3`）验收命令 `git grep -nE "stratix-lra-bridge|LRAClient|LRAService" -- src` 要求零残留 +「全量 jest 0 失败」⇒ 强制改 `src/stratix-gateway/api/routes/lra.ts` / `tests/contract/rest-face.test.ts` / `tests/stratix-gateway/AgentOrchestrationService.test.ts` 三个合同外文件（另加 `scripts/dead-code-scan.ts` 的台账 ratchet）。现补一条**合同↔验收一致性**预检（判据只有一份：`src/stratix-gateway/mcp/tools/contract-consistency.ts` 的「合同↔验收一致性预检」一节 —— 纯判定层 + 注入式仓视图）：从**验收命令 + 交付要求**反推强制触点（零残留 grep 命中面 / 点名的落点 / 路由挂载连带面 / 编译依赖闭包 / 验收 0 失败波及的测试），与生效 `allowedPaths` 求差。**新增可选入参 `autoExtendAllowedPaths`**（布尔，**缺省 false** = 只警告不改合同；显式 true 才把补合同建议并进 `allowedPaths`）与**新增可选回执键 `contract_acceptance_consistency`**（`status=warned` / `findings` / `forbidden_conflicts` / `suggested_allowed_paths` / `auto_extended` / `warning`；差集为空时**连键都不带**） | ⚠️ **新增一个可选入参 + 一个可选回执键**（都是**缺省不出现**：入参不给 = 不改合同、回执键不带 = 形状与旧版逐字不变）；✅ **非阻断**：差集非空只警告 + 给补合同建议，单照派（G2 交付审计的事后裁决语义一字不动；与 gitignore 冲突预检同一口径 —— 看得见风险，不冤杀合法合同）；⚠️ **红线不动**：落在 `forbiddenPaths` 内的强制触点只报「合同自相矛盾」，**永不放宽**、也不并进 `allowedPaths`（即 `autoExtendAllowedPaths=true` 也不并）；⚠️ 未新增工具（tools/list 七十六件不变）/ 错误码（不拦派单）/ HudCommand；判不了（不在 git 仓 / git 不可用）⇒ 空仓视图 ⇒ 只判文本面、零误伤；守卫新增 `src/stratix-gateway/mcp/tools/__tests__/task-contract-consistency-acceptance.test.ts` 18 例（纯函数层：三条历史实证各钉一组 + 零差集零干扰）与 `src/stratix-gateway/mcp/__tests__/task-contract-acceptance-consistency.test.ts` 5 例（受理面：差集带键 / 零差集不带键 / 开关缺省关 / 显式 true 并入 / 红线不并）；演示报告见 `reports/ops/contract-acceptance-precheck.md` |
| v1.82 | 2026-12-20 | **编组相位语义：运营死因改道（§3.6 新增 · tools/list 七十六件不变）**（task_1797729310912_44 · mission_1797729295653_32）：角色任务 failed 的连坐语义对**运营死因**（`spawn_failed` 车道拉起失败 / `timeout` 墙钟截断 / `output_budget_exceeded` 输出预算耗尽 —— 真机实证 mission_1797729184028_24 / mission_1797712759344_10 / mission_1797679097860_13）**不再烧掉整条编组**：失败分类码 ∈ 运营死因名单且该编组下无其他在办挂载任务（`running` / `awaiting_approval`）⇒ 编组相位**回 `pending`**（保留 brief / units / labels，可再次 `stratix_mission_confirm` 重派）；还有在办挂载任务 ⇒ 相位不动。审计事件名 `mission_deferred`。工具面零新增：`stratix_mission_confirm` 的入参 / 返回 / 迁移规则逐字不变（只认 `pending` → `running`），变化在**可确认的来源**多了一种；`stratix_mission_status` 读回形状不变（`phase=pending` + 一条含 `mission_deferred` 的检查点）；其余 failed（交付验收失败 / 越界 / 零改动 / 限流 …）的连坐 `cancelled` 语义逐字不变；`idle_timeout` 不进名单（通道病自动改道另有治理，挪进来会丢掉「连死三次转人工」那道守门）；处置词表四值不变（`missionDispositionForTaskFailure` 一字未动）⇒ 别的域行为逐字不变。判据单源在 `@stratix-rts/task-engine`（`mission-deferral.ts`），写面在 core 的 mission manager，编排点在 app 侧 `task-service.ts`；真实宿主把 core mission manager 当窄口传进 `missionReassign` ⇒ 自动接线，组合根零改动。守卫在 `packages/task-engine/tests/mission-deferral.test.ts`（七例）与 `src/app/__tests__/task-service-mission-deferral.test.ts`（五例）；报告见 `reports/weak-model/task_1797729310912_44.md` |
| v1.81 | 2026-12-19 | **分支清扫删支闸配置面接线（§3.5 补配置面 · tools/list 七十六件不变）**（task_1797643767869_3 · mission_1797642147855_13）：分支清扫删支闸（`sweepTerminalBranches` 的 `options.branchSweep.deleteBranches`，缺省 false = **只出清单不删**，设计稿 §4.3）此前在真机没有配置入口 —— 判据本体 `branch-sweep.ts` 与回收器 `retained-workspace-reclaim.ts` 早已支持并透传，缺口在 boot 选项块与组合根翻译层。现补上：① 配置翻译 `retained-workspace-reclaim-config.ts` 的 `RetainedWorkspaceReclaimConfig` 加 `branchSweep?: { deleteBranches?: boolean }` 子形状 + 新环境变量后备 `STRATIX_RECLAIM_BRANCH_SWEEP_DELETE`（复用 `parseBooleanEnv`；`0/false/no/off` = 关；认不出来的值按「没配置」处理并留 `[reclaim-config]` 告警；显式入参优先于环境变量；解析为缺省时 `branchSweep` 键不进 resolved）；② `boot.ts` 选项块 `retainedWorkspaceReclaim` 加同名子形状（只收 `deleteBranches`，`limit` / `gate2Enabled` 不从配置面接 —— gate2 0 正样本不放闸）并在 `createRetainedWorkspaceReclaimer` 接线处条件透传；组合根 `index.ts` 经既有 `resolveRetainedWorkspaceReclaimConfig` 零改动自动覆盖 | ✅ 纯增量：工具面零变更（七十六件工具的名字 / 入参 / 语义 / 返回形状全不变；未新增错误码 / HudCommand）；判据本体与回收器**一字未动**（本单只接线）；⚠️ 行为变更一处（**须显式配置才发生**）：`branchSweep.deleteBranches=true`（显式入参或环境变量）⇒ 已回收工作区的未合并分支从「只出清单」变**真删** —— owner 2026-12-19 已拍板放闸（存量分支当日手工处置完毕），运维侧经环境变量开启即可常驻自动删，本单只接线不启用；缺省（不配置）⇒ `branchSweep` 键不进 resolved、boot 不透传 ⇒ 删支闸仍缺省关，行为与现状逐字一致；守卫在 `src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts` 增例 8 个（env 四态 / 显式入参 true·false / 显式赢过 env / 缺省钉），既有用例零改动；报告见 `reports/weak-model/task_1797643767869_3.md` |
| v1.80 | 2026-12-19 | **保留工作区回收调度参数接入组合根（§3.5 补配置面 · tools/list 七十六件不变）**（task_1797613105450_7 · 回收停摆修复②）：`boot.ts` 早有 `retainedWorkspaceReclaim.honorExplicitRetain` 选项，但组装根 `src/stratix-gateway/index.ts` **从不传**这个配置块 ⇒ 该开关在真机上是死代码（`reports/ops/workspace-reclaim-stall.md` §4 修法②）。现把配置面接上：`GatewayServiceOptions.retainedWorkspaceReclaim`（`enabled` / `intervalMs` / `graceMs` / `limit` / `dryRun` / `honorExplicitRetain`）经新模块 `src/stratix-gateway/service/retained-workspace-reclaim-config.ts` 翻译成 boot 参数块传下去；缺省（不配置 / 环境变量没设）⇒ **一个键都不传** ⇒ boot 走既有缺省、行为与现状逐字一致；环境变量后备 `STRATIX_RECLAIM_HONOR_EXPLICIT_RETAIN`（运维口径开关；显式入参优先；认不出来的值按「没配置」处理并留告警） | ✅ 纯增量：工具面零变更（七十六件工具的名字 / 入参 / 语义 / 返回形状全不变；未新增错误码 / HudCommand）；判据本体与 `boot.ts` 选项定义**一字未动**（本单只接线）；⚠️ 行为变更一处（**须显式配置才发生**）：`honorExplicitRetain=false` ⇒ 显式 `retain` 的工作区也进回收考察 —— 本单只接线不启用，批量清理属 owner 拍板后的运维动作；缺省行为与现状逐字一致；守卫新增 `src/stratix-gateway/service/__tests__/retained-workspace-reclaim-config.test.ts` 11 例（配置 false ⇒ 判据真收到 false 的真链路钉 / 缺省零变化钉 / 组合根接线钉）；报告见 `reports/weak-model/task_1797613105450_7.md` |
| v1.79 | 2026-12-18 | **MCP 入参拼写归一（camel 广播 + 双拼写收 · §2.0.1 改写 · tools/list 七十六件不变）**（task_1797576437869_4）：**广播面不变、解析面收下划线拼写**。事故（2026-12-18 部署 859ae7b2 之后派单链阻断）：对外广播的 schema 由契约包 TS 类型驱动、键名是驼峰（`missionId` / `timeoutMs`），而 `scripts/stratix-dispatch.py` 实发的是下划线拼写（`mission_id` / `timeout_ms` / `workspace.base_ref`）—— `additionalProperties:false` 的运行期 schema 门照旧拒收下划线拼写 ⇒ 派单请求被 `invalid_arguments` 拒在受理之前（"参数 mission_id 不是已知字段"）。两种口径都不是错（驼峰是对外契约、下划线是脚本层既成事实）⇒ **协议边界上收两种拼写**是唯一不改动任一侧既有代码的收法：广播仍只驼峰（契约类型口径不变、`tools/list` 一字未改），脚本层一个字不动（不把 snake 改回 camel）。① **归一层**（新文件 `src/stratix-gateway/mcp/arg-spelling.ts`）：在统一 schema 门**之前**把下划线键归一成驼峰；归一表**从已声明的驼峰键推出来**（`snake(已声明键)`），不是猜的 —— 表外的键（`mission_ids` / `missionID` / `allowedpaths`）原样透传，由门照旧回 `invalid_arguments`（"不静默忽略、不猜、不兜底"这条铁律不变）；逐层递归（嵌套对象与数组元素同款，`workspace.base_ref` 这类一并归一）；一处覆盖全部契约驱动工具，不逐工具打补丁。② **两拼写同时给 ⇒ 取驼峰并回执留痕**：取驼峰（与广播 schema 同一口径），回执载荷带 `argument_spelling` 键（`status=resolved` + 逐条 `conflicts`：驼峰键 / 下划线键 / 参数路径 / `chosen=camel`）—— 静默取一个 = 调用方以为自己改的那份生效了。③ **守卫用例**（新文件 `src/stratix-gateway/mcp/__tests__/arg-spelling.test.ts`）钉三方一致：schema 广播键 ⇄ 归一后实现收键 ⇄ `scripts/stratix-dispatch.py` 实发键（snake）—— 三件代表工具 `stratix_mission_status`（`mission_id` / `missionId`）、`stratix_task_assign`（`allowedPaths` / `allowed_paths` 双写）、`stratix_unmerged_deliveries`（`excludedTaskIds` / `excluded_task_ids`）；脚本侧**真跑一遍**取实发键（抄一份就变成"用断言验证断言"），逐键断言落在广播键或其下划线别名里。④ **广播面仍只有驼峰**：逐工具钉住"广播 schema 里下划线拼写一个都不许剩"与"不同时出现某驼峰键与它的下划线写法"（撞名会让归一表歧义）两条不变量 | ⚠️ **行为变更（放宽拼写面）**：此前按旧拼写发一次会**看得见失败**（`invalid_arguments`），现在**照收**并归一后进实现（`mission_id` = `missionId`）；⚠️ **真未知字段仍拒收**（`mission_ids` / `missionID` / `allowedpaths` 等表外键一律 `invalid_arguments`，零副作用不变）；⚠️ **两拼写同时给时回执多一个 `argument_spelling` 键**（此前无此键 —— 逐字比对回执形状的调用方需同步）；⚠️ **既有断言跟着改**：`stratix_task_assign` / `stratix_unmerged_deliveries` / `stratix_worker_profile_set` 三处"下划线拼写被拒"的旧用例改为"下划线拼写被归一接受"（旧用例钉的正是本单要改的那条契约）；⚠️ **未新增错误码**（复用 `invalid_arguments`，全在附录 A 总表内）；**tools/list 七十六件、注册序、错误码总表均未动**；不改任何工具的业务语义与实现逻辑；`scripts/stratix-dispatch.py` **一个字未动** |
| v1.78 | 2026-12-17 | **派单前验收命令输出副作用预检（§2.2 补边界 · tools/list 七十六件不变）**（task_1797515427097_81 · mission_1797506992990_50）：派单预检此前只管 `brief.deliverables` 的交付路径，**看不见验收命令自己往哪儿写** —— 实证 `task_1797504576321_19`：worker 按合同跑 `scripts/check-python-selftests.mjs`，该脚本自身往仓内 `reports/release-acceptance/` 落 10 份取证文件（md + json）；合同 `allowedPaths` 未含该根 ⇒ `write_scope_violation` ⇒ 任务 failed、编组 `mission_1797503725679_13` 连坐 cancelled（整轮白跑约 18 分钟）；预检 A / B 全绿放行 = fail-open 盲区。现按**分型**判（判据只有一份：`src/stratix-gateway/mcp/tools/verification-output-scope.ts`；脚本层 `scripts/stratix-dispatch.py` 同名判定与文案**逐字同源**，跨层守卫逐字比对两层输出）：① **显式输出路径**（`explicit_output`：命令用 `--out` / `--json` 把仓内路径写死成输出、且该路径不在 `allowedPaths` 内 ⇒ 落点写在命令文本里，判得了）⇒ `invalid_arguments` **零副作用**拒派（不建单、不建工作区、不占角色、不起 CLI），`details.reason=verification_output_scope_violation`、`details.findings` 逐条点名；② **已知检查脚本的缺省报告根**（`default_root`：命令触发的脚本其仓内报告输出根不在 `allowedPaths` 内 —— 起步映射 `scripts/check-python-selftests.mjs` ⇒ `reports/release-acceptance`，别名 `verify:python-selftests`）⇒ **警告放行**（脚本落点随 `STRATIX_DATA_DIR` 与参数变，预检判不准它会不会真写进仓 —— 宁少支持、不误杀），`console.warn` 留痕 + 回执带 `verification_output_scope` 键（`status=warned` / `findings` / `warning` 原文），零命中时**连键都不带**；识别不出已知脚本 ⇒ 零命中（放行，不误伤既有合同）。与相邻交付（`task_1797514271846_72` 占位路径前缀归口校验）**互补不重写**：那条管 brief 占位路径骗过预检，这条管验收命令自身的输出副作用，共用同一把覆盖尺（`isPathPrefix` / `_path_covers`，尾缀 glob 折叠口径一致） | ⚠️ **行为变更一处（收紧）**：验收命令显式把仓内路径写成输出、而该路径不在 `allowedPaths` 内 ⇒ 零副作用拒派（此前照派，交付时 G2 判 `write_scope_violation`）；✅ 纯增量：缺省报告根只警告、不拦派（fail-open），回执新增**可选**键 `verification_output_scope`（零命中时连键都不带，既有回执形状逐字未变）；⚠️ 未新增工具（tools/list 七十六件不变）/ 错误码（复用 `invalid_arguments`）/ HudCommand；G2 交付审计（`auditTaskWriteScope`）的事后裁决语义一字不动；脚本层预检位置在本地校验入口（discover / driver_claim 之前）⇒ 拒派路径零副作用；守卫新增 `src/stratix-gateway/mcp/tools/__tests__/task-verification-output-scope.test.ts` 24 例（纯函数向量 13 + 跨层逐字同源 1 + 工具层 5 + 脚本层 3 + 其余守卫 2）与 `scripts/tests/test_stratix_dispatch_verification_output_scope.py` 11 例；报告见 `reports/weak-model/task_1797515427097_81.md` |
| v1.77 | 2026-12-17 | **写范围尾缀通配口径钉进契约（§2.2 补边界 / schema description 对齐 · tools/list 七十六件不变）**（task_1797458489606_9 · 2026-12-17 派单误拒事故 R2）：预检判定层 `isPathPrefix`（`src/stratix-gateway/mcp/tools/deliverable-intent.ts`）此前只做字面路径段前缀比，写范围条目里的尾缀 glob（如 allowedPaths=`reports/**`）被当成字面目录名 ⇒ `reports/weak-model/x.md` 被误判「未被 allowedPaths 覆盖」零副作用拒派。现判定层对**尾缀 glob 条目**折叠为等价裸目录前缀（`dir/**` ⇔ `dir`、`dir**` ⇔ `dir`、裸 `**` ⇔ 仓根全仓），其余通配形态（`reports/*`、段中间 `**`、`*.md`）保持字面 —— 不做完整 glob 引擎，宁少支持、不静默错配；三处消费点（交付路径预检 `findUncoveredWritePaths`、续 WIP 交集 `wipContractIntersection`、写范围自洽预检 `findScopeConsistencyConflict`，均在 `task.ts`）共享这一份判定自动同效。归一层（`normalizeTaskContractPath`）早已把尾缀 `dir/**` 展开为 `dir` 且拒收其它含 `*` / `?` 形态，assign 主链上判定层拿到的是归一后的合同 ⇒ 判定层折叠是**纵深防御**（裸直连 isPathPrefix 的调用方与未来入口不再踩同一坑），契约口径两层自此同尺并写进 §2.2 边界段与 §2.1 schema description；G2 交付审计（`auditTaskWriteScope`）语义逐字不变 | ✅ 纯放宽一处：尾缀 glob 条目不再被判定层按字面误判（真实误拒样例 `reports/**` 覆盖 `reports/weak-model/x.md` 已守卫钉死）；既有七十六件工具的名字、入参、语义与缺省行为逐字未变；裸前缀路径段边界（`reports` 不压 `reports-x/a.md`）回归钉死不回退；⚠️ 未新增工具 / 错误码 / HudCommand；forbidden 侧共享同一份判定同语义生效（G2 审计侧 forbidden `dir/**` 归一同尺）；守卫在 `task-deliverable-intent-preflight.test.ts` 新增 12 例（纯函数层 7 钉 + 工具层 5 钉）；已知分叉：`scripts/stratix-dispatch.py` 的本地预检仍按字面比（脚本层不在本单写范围，见报告 `reports/weak-model/task_1797458489606_9.md`） |
| v1.76 | 2026-12-17 | **版本与传输矩阵对外可查（§2.1 增补 / §5.6 新章 · tools/list 七十六件不变）**（task_1797448002857_5 · Agent 兼容 P0-5）：① **`stratix_world_snapshot` 回执顶层新增 `server` 段** —— `build` / `started_at` / `tool_count` 三键（build = `STRATIX_BUILD_ID` 注入优先、缺省组合根捕获的 git commit、拿不到兜 `unknown`；started_at = 进程启动 epoch ms；tool_count = 注册表件数）；数据面走新可选端口 `McpHost.serverIdentity`（公共端点与副驾端点挂**同一个取值器**，事实源 = 既有 `captureRuntimeIdentity`，零新状态源）。② **§4.4 传输行纠偏** —— 实现里从来没有旧版 SSE 端点（http.ts 的 GET 一律 405，仅 JSON POST），删除「保留 /mcp/sse + /mcp/messages 兼容老 client」的旧话，transport/ 目录注释同步。③ **新增 §5.6 版本发现**小节 —— 三个发现口径（server 段 / initialize 的 serverInfo / GET /api/health 对照）与传输矩阵三视图（主面 76 件 / 副驾白名单 / worker stdio 11 件，同一 handler）。④ **工具描述补 server 段说明**（@since 句式，不含具体工具名的悬空引用） | ✅ 纯增量：既有七十六件工具的名字、入参、语义与缺省行为逐字未变；world_snapshot **没挂新端口 ⇒ 不发 server 键（回执形状与 v1.75 逐字一致）**，挂了端口才多一个顶层 `server` 键（三字段全非 null 兜底，不进 totals）；⚠️ 未新增工具 / 错误码 / HudCommand；`McpHost` 新可选端口缺席时（stdio 等宿主）行为逐字不变；§4.4 SSE 纠偏是**文档纠错**（代码一字未动）；守卫新增 `src/stratix-gateway/mcp/__tests__/server-version.test.ts` 9 例；报告见 `reports/weak-model/task_1797448002857_5.md` |
| v1.75 | 2026-12-16 | **对账回收建议 → 既有 reclaim 执行链接线（§2.73 补段 · tools/list 七十六件不变）**（task_1797421491856_15 · §6.3③）：`stratix_reconcile_report`（v1.74）投影的 `reclaimSuggestions` 不再只是只读建议 —— 组合根在 restore 对账 `.then` 里、快照捕获之后、判死通道空桶早退之前，把建议清单喂给**既有 reclaim 执行链**（新壳 `src/stratix-gateway/service/reconcile-suggestion-feeder.ts` → `executeTaskWorkspaceReclaim`，现场保全 / 形状防线 / 信封判据 / 分支合并判定 / 登记剪除全在本体内零改动）。壳零判定语义：只收 `registered=true` 且目录形状合规（`managedWorkspaceDirectory` 单一事实源预检）的建议；拒收面（登记处外 / 形状不合规 / 执行链判 skip 如 `unsafe_directory` / `envelope_not_read`）**原样留在建议清单**并如实计进回执与审计；执行链全量扫登记处，壳按建议清单内 taskId 过滤统计（清单外条目的处置不冒领）；审计与保留工作区回收共用 `<dataDir>/workspace-reclaim-audit.jsonl`（append-only，200 行轮转），行带 `source: 'reconcile-suggestions'` 与建议条目数。孤儿-only 的对账（deaths 桶为空）同样走这条 —— 接缝排在判死早退之前；接线 no-throw，失败只留日志不挡启动 | ✅ 纯增量：七十六件工具的名字、参数、语义与缺省行为逐字未变（`stratix_reconcile_report` 只读投影一字未动，无新工具、无新端口）；未新增错误码；未改判据（对账 / 判死 / 回收判据与 CLI 一字未动）；未新增 HudCommand；审计文件上限 200 行（有界）；建议清单空 ⇒ 零动作零写盘，组合根接线缺席时（测试等宿主）行为不变；守卫新增 `src/stratix-gateway/service/__tests__/reconcile-suggestion-feeder.test.ts` 5 例（真 git + 真 SQLite 夹具：真删成功含现场保全与登记剪除 / 登记处外拒收零写动作 / 形状不合规预检拒收 / 执行链判 skip 目录保留 / 清单空零审计）；报告见 `reports/weak-model/task_1797421491856_15.md` |
| v1.74 | 2026-12-17 | **新增工具 `stratix_reconcile_report`（§2.73 · tools/list 七十五件 → 七十六件）**（task_1797418339990_4 · §6.3② 只读读口）：读**最近一次**跨重启工作区对账（restore 对账）的报告快照 —— 判死 / 打捞 / 孤儿三个漂移桶 + 打捞落点 + 回收建议（既有回收判据同一份口径）+ 统计计数与起止时刻，**只读、不触发对账**。数据面走**内存快照**（方案 a）：组合根在 restore 对账 `.then` 里、判死通道的空桶早退**之前**捕获 `captureReconcileReportSnapshot(report)`（各桶 ≤200 裁最旧、`truncated` 如实标注），经新可选端口 `McpHost.taskReconcileReport` 挂给工具（公共端点与副驾端点同一份）；工具层零 fs —— 不读 `reconcile-audit.jsonl` / `reconcile-suggestions.json`（那是判死通道自己的留痕，口径不同）。尚无对账 ⇒ 如实 `internal_error`，不回空报告冒充对过账。排序位 3.46 紧跟 `stratix_task_events`（task 域只读面块内）；动词 `report` 按 §4.2 登记为扩展动词（与 `get` / `status` / `snapshot` 的差异见该节）。deaths 桶为空的对账（rescue / orphan-only）同样可查 —— 快照在早退之前捕获，是最近一次对账的全景而非判死的附属品 | ✅ 纯增量：既有七十五件工具的名字、参数、语义与缺省行为逐字未变；⚠️ **tools/list 七十五 → 七十六**（registry / bearer-auth / character-edit 三件测试已钉住新件数，registry 矩阵守卫同步钉住 §2.0 新行）；⚠️ 未新增错误码（`internal_error` / `invalid_arguments` 均为附录 A 既有码）；未改判据（对账 / 判死 / 回收判据一字未动，本单只加只读投影）；未新增 HudCommand；快照持有上限 200×5 桶（有界，不随轮次增长）；`McpHost` 新可选端口缺席时（stdio 等宿主）行为逐字不变；守卫新增 `src/stratix-gateway/mcp/__tests__/reconcile-report.test.ts` 6 例（真报告投影逐字段 / 只读性 fs 写族零调用 / 端口缺席与快照 null ⇒ internal_error / 桶 ≤200 裁最旧）；报告见 `reports/weak-model/task_1797418339990_4.md` |
| v1.73 | 2026-12-16 | **unknown_pool 前置自解释：pools 未配置时给操作方指路（§2.30 · 附录 A，tools/list 件数与错误码词表不变）**（task_1797401552356_26 · mission_1797401538020_30 R1）：`stratix_worker_profile_set` 的 `unknown_pool` 失败信封的 **hint 按 pools 配置形态自解释** —— ① pools 未配置（策略文件还没落盘 ⇒ 缺省策略，或落了盘但没有任何池；用 stratix_dispatch_policy_get 可确认）⇒ hint 指路「先在 dispatch-policy.json 配 pools（或经 stratix_dispatch_policy_set 落盘一份带 pools 的策略）再设画像，配好后重发同一个 patch」；② 有 pools 但键不命中 ⇒ hint 列出现有池名（码位序、一行一个、超过 300 码点按整行截断，尾部指向 stratix_dispatch_policy_get 看全量）并给改法（对照现有池名改 patch.pool，或先用 stratix_dispatch_policy_set 定义新池）。**码 / message / details / retryable 两种形态逐字不变，变只有 hint（文案层）** —— 不新增错误码、不改信封形状、守卫行为零变化；键名清单的取法收拢一份（`poolKeysOf`，画像核对与 hint 共用，判定照旧在 core 的 `applyCapabilityPatch`）。兼容性：✅ 纯文案层 —— message / details / retryable / 信封形状逐字未变；tools/list 七十五件不变；未新增工具 / 错误码；service 层与 core 逐字未动；既有守卫一字未改（既有断言「hint 含 stratix_dispatch_policy_get」在两种形态下均仍成立）；守卫新增 2 例（完整协议路径 + 真调度策略服务与真登记表落盘）；报告见 `reports/weak-model/task_1797401552356_26.md` | --- |
| v1.72 | 2026-12-16 | **MCP 工具面 driver 入参审计与补齐（§2.26 / §2.27 / §2.30 / §2.62 / §2.64 / §2.65 / §2.66 · tools/list 件数不变）**（task_1797399499333_14 · mission_1797399028861_12 R1）：① **四件「按端点缺省身份鉴权且无 driver 入参」的工具补上可选 driver 入参** —— `stratix_task_discard_delivery`（§2.62）/ `stratix_delivery_merge`（§2.64）/ `stratix_release_deploy`（§2.65）/ `stratix_escalate_report`（§2.66）：身份取「driver 入参 → 端点缺省」（端点缺省身份是**端点属性**、不是调用方属性 —— 公共端点 external:mcp 被外部 agent（父会话）复用时它不是项目的活跃 driver ⇒ 真实调用方被 driver_not_active 挡死，2026-12-16 真机事故）；**守卫一字未松**：非活跃身份仍 driver_not_active（不可重试），形状不合规仍 invalid_arguments（不静默回落成端点身份）；**审计 actor / 台账 by 改记过鉴权的那个身份**（原先记端点缺省身份）。② **`stratix_worker_profile_set`（§2.30）补同款活跃 driver 守门** —— 此前**根本没有** driver 守门（文件头自认「不做 per-tool 的 driver 守门」）；此前观察到的 `unknown_pool` 卡点是**策略面被拒的下游后果**、不是画像面自己的守门，两件事分开看。③ **身份取法抽到共享件** `src/stratix-gateway/mcp/tools/driver-identity.ts`（`resolveCallerDriver` + `CALLER_DRIVER_ARG_PROPERTY`）—— §2.26 / §2.27 两件 dispatch-policy 的私有实现随之改为引用共享件，**判法仍只此一份**（P3 合并时漏写的 §2.26 / §2.27 driver 入参契约本次补齐）。④ **审计矩阵**：tools 目录 83 件工具逐件列鉴权方式 / 端点缺省身份是否可能挡住真实调用方 / 处置，落在 `reports/weak-model/task_1797399499333_14.md` §1（75 件在主注册表 + 8 件 Atlas 注册表） | ✅ 纯加字段：五件工具的名字 / 次序 / 写面语义 / 返回形状逐字未变；⚠️ **行为变更一处（收紧）**：`stratix_worker_profile_set` 非活跃身份从「放行」变 `driver_not_active`（此前无这道闸）；⚠️ **审计留痕变更**：四件的 actor / by 从「端点缺省身份」改记「过鉴权的那个身份」；⚠️ 四件的 inputSchema 各多一个**可选** `driver` 属性（string，1..100 码点）—— 顶层 `additionalProperties: false` 不变；未新增工具（tools/list 仍七十五件）、未新增错误码（`driver_not_active` / `invalid_arguments` 均为附录 A 既有码）、未改 service 层语义、未放宽任何既有守卫；守卫新增 `src/stratix-gateway/mcp/__tests__/driver-identity-coverage.test.ts` 33 例（五件各 ≥2 例：活跃身份放行 + 留痕 / 非活跃拒且不可重试 / 形状不合规 invalid_arguments / 缺省身份即活跃身份时逐字不变）；报告见 `reports/weak-model/task_1797399499333_14.md` | --- |
| v1.71 | 2026-12-16 | **新增工具 `stratix_mission_reopen`（§2.72 · tools/list 七十四件 → 七十五件）**（task_1797386946409_35 续交付 task_1797384993509_29 · mission_reopen R3 · 受控重开）：`mission` 域第七件写面 —— **受控重开**，把一条**待复核**（`awaiting_review`）的编组任务拉回**在办**（`running`）的**返修回路**（复核未完待续验 / 返修单续派）。**落库通道（有意不走 `HudCommand`）**：总线没有 `mission.reopen` 命令，本工具与双轨（§2.56）同一先例，经**窄口端口** `McpHost.missionWriter`（`DualTrackMissionWriter & MissionReopener`，只增 `reopenMission` 一个方法）直调 core 既有的 `MissionManager.reopenMission`（@since task_1797009318241_10，语义零改动）。**显式拒绝 vs core 静默 null 的取舍**：core 对非待复核相位静默返回 null（派单高频路径的宽容），本工具是父会话显式点名的写入口，静默成功等于吞错误 —— 工具先查相位做**显式拒绝**（非 `awaiting_review` ⇒ `illegal_transition` 并带分相位 hint，终态 ⇒ `mission_terminal`），core 仍未落地 ⇒ `illegal_transition`（不假装成功）。**检查点留痕**：走既有 `mission.checkpoint` 命令 + 回读核对（core 检查点是静默记账）—— `重开（awaiting_review → running）：<reason 原文>（操作者 <driver>，<ISO 时间>）`，身份与时间写在 note 里（`MissionCheckpoint` 只有 `{ at, note }`，不新增账本不加字段）；`reason` 上限 500 码点，整条 note 贴上限时按检查点同款保头截尾加省略号，**不因留痕溢出而回滚重开**。**排序位 9.15** 插在 `mission_complete`（9.1）之后、`mission_halt`（9.2）之前（既有工具相对次序不变）；`reopen` 动词取自工具名的既有构成（`stratix_mission_reopen` = 域 + 动词），**没有新动词**；`host.missionWriter` 端口类型扩为 `DualTrackMissionWriter & MissionReopener`（生产宿主由 `createCoreMcpHost` 用同一份 store 的 manager 组装，天然含 `reopenMission`；§3.4 命令映射表同步） | ✅ 纯增量：既有七十四件工具的名字、参数、语义与缺省行为均未变（`stratix_mission_complete` 的关单与 `stratix_mission_halt` 的叫停一字未动，core 的 `reopenMission` 既有语义零改动）；⚠️ **tools/list 七十四 → 七十五**（注册序变化是客户端提示词缓存的一部分 —— registry / transport / bearer-auth / character-edit 四件测试已钉住新序与新件数）；⚠️ 未新增 MCP 错误码（全在附录 A 总表内：`mission_not_found` / `mission_terminal` / `illegal_transition` / `invalid_arguments` / `internal_error`）；未新增 HudCommand 类型；守卫五相位非法迁移各一例、reason 缺失/空/超长 ⇒ `invalid_arguments`、留痕断言、automatic-reassign-limit 手动重开走真实 release-manual-review 路径；报告见 `reports/weak-model/mission-reopen-20261216.md` |
| v1.71 | 2026-12-29 | **写面调用方身份门（§4.5.1 新增 · 附录 A 新增错误码 `write_caller_required` · tools/list 件数不变）**（task_1798531482598_109 · mission_1798519797778_147 · caller-guard）：配置了 `STRATIX_MCP_CALLER` 的部署上，写面工具（`readOnly === false`）要求 `Authorization: Bearer <调用方身份>`（非 `st_` 作用域令牌的凭据原文；stdio 等无头通道恒不设门）—— 缺失 / 不在名单 ⇒ 拒收（`write_caller_required`，hint 点名 `STRATIX_MCP_CALLER` 配置方式，`details.required_config` / `details.tool`），受理 ⇒ 调用方身份追加进缺口账本（`write_call_accepted`，tool = `工具名::身份`）；拒因同样入账（`write_caller_missing` / `write_caller_unknown`，账本自由码，`unknown_tool` 先例）。**只读工具匿名路径零改动**（不拒、不记账）。落点：`mcp/caller-guard.ts`（身份解析 / 名单判定纯函数）+ `server.ts` tools/call 唯一入口（scope guard 之后，`context === undefined` = 无头通道不设门）+ `McpHost.mcpWriteCallers` 可选端口（`createCoreMcpHost` 缺省装配：显式入参优先、环境变量 `STRATIX_MCP_CALLER` 后备、两处都没有 = 不挂键） | ✅ **未配置 = 行为逐字不变**（门不存在；Agent 匿名兼容不回退 —— 夹具实证 stdio / HTTP 匿名写面照常）；tools/list 广播、注册序、入参 schema 零改动；⚠️ **配置了的部署行为收紧**：写面匿名 / 名单外身份被拒（此前全放行）—— 这正是本单的目的（07:11 探针事故的可归因缺口）；⚠️ **附录 A 新增一码**（目录序：插在 `eval_decision_rejected` 与 `task_not_held` 之间，`internal_error` 段相对距离零位移，`pull-result.test.ts` 钉住） |
| v1.70 | 2026-12-16 | **派单预检读 / 写意图区分 + `stratix_mission_update` 增补 brief 编辑（§2.2 / §2.59 增补 · tools/list 件数不变）**（task_1797386391433_32 · mission_1797384301306_34 · dispatch-precheck-intent）：① **预检分意图**（§2.2）：`stratix_task_assign` 带 `missionId` 的交付路径预检，把 `brief.deliverables` 里的路径字面量按**读 / 写意图**分档 —— 显式 `readPaths` 段与行内读语义标记（先读 / 只读 / 参考 / 术语按 / 遵循 …）里的路径**不判写授权**；写语义路径漏列仍照旧零副作用拒派（既有拒单场景一个都不放宽）；读路径**分开记账**（`details.readDeliverables`）且**不并进 `allowedPaths`** —— G2 交付审计（`auditTaskWriteScope`）裁决口径逐字不变。② **brief 可编辑**（§2.59）：`stratix_mission_update` 新增可选入参 `brief`（四段，**逐段覆盖 / 部分更新**；某段传空串 = 该段清空），落进 `<dataDir>/mission-metadata.json` 的 brief 覆盖段；`stratix_mission_status` 读回**有效 brief**（世界态建单值 ⊕ 账本覆盖），`stratix_task_assign` 的交付路径预检判的也是有效 brief；终态（done / cancelled）仍 `mission_terminal` 不改写 | ⚠️ **行为变更（放宽一处、收紧零处）**：只读参考路径不再被判成写范围授权（此前一律拒派 —— 2026-12-16 09:2x 两连拒的正面）；⚠️ **入参面新增**：`stratix_mission_update` 多一个**可选**对象入参 `brief`（严格形状校验的客户端需跟随；不传 = 行为逐字不变）；⚠️ **读回面变宽**：`stratix_mission_status` 的 `brief` 回显有效值（改过的那几段）—— 既有字段语义不变；⚠️ **文件面扩展**：`<dataDir>/mission-metadata.json` 的每条记录多一个可选 `brief` 段（老文件照读，缺段 = 无覆盖）；tools/list 件数、注册序、错误码总表、编组相位词表均未动（复用 `invalid_arguments` / `mission_terminal`）；⚠️ **脚本层尚未同步**：`scripts/stratix-dispatch.py` 的本地预检（deliverables 覆盖 + allowed 段覆盖）**不认读语义** —— 脚本文件不在本单写范围，须另立一单同步（见报告的越界项与提问单）。报告见 `reports/weak-model/dispatch-precheck-20261216.md` |
| v1.69 | 2026-12-16 | **池维可见性（§2.60 / §2.1 增补 · tools/list 件数不变）**（task_1797381363436_13 · 池归属与容量约束）：① **`stratix_usage_list` 加 `pool` 分组维**（§2.60）—— `group_by` 词表从四维扩到五维（`instance` / `character` / `task` / `project` / **`pool`**）；键 = **账目事件上的池名**（落账时由挂接点从 `plan.worker.pool` 补给），**零 join**、**不重写聚合**（复用 core 的 `byPool` 同一把尺：同一个 `USAGE_UNGROUPED_KEY` = `(unknown)`）；**显式点名才出组**：缺省 `group_by=instance` 的回执形状与既有四维**逐字不变**（生产语义零变更），逐日序列同样只按被点名的那一维拆组；换维轮转扩为 instance → character → task → project → pool。② **`stratix_world_snapshot` 的 `characters` 段带 `pool`**（§2.1）—— 纯投影：这个角色继承的 **worker 画像**（能力登记表）上标注的池（A2-4 口径：池归属由画像的 `pool` 标注逐字决定；角色引用某个模型就继承那份画像 ⇒ 画像键 = `<通道>+<模型>`）；**不新增状态源**（现读现算 `McpHost.capabilityStore`，可选端口），宿主没挂表 / 表读不出来 / 没有对应画像 / 画像没标池 ⇒ 一律 **`null`（如实 null，不反推）**；截断与 `limit` 语义不动。③ **池容量限流验收守卫**：`src/core/dispatch/__tests__/pump.test.ts` + `src/app/__tests__/dispatch-pump-service.test.ts` 各钉一条 —— 同池在办达 `concurrency` ⇒ 新任务排队不派、**不抛错**、**不丢单**（位子空出来下一拍就派）、且**不误报 unmatched**（池满是瞬态门）；并钉住「池满 = `pool_full`」与「刚叫醒过 = `pool_throttled`」是**两扇不同的门** | ✅ 纯增量：既有工具的名字、入参、语义与缺省行为**均未变**（`stratix_usage_list` 缺省 `group_by=instance` 的回执逐字不变；`stratix_world_snapshot` 只在 `characters` 条目里**加一个字段** `pool`，其余各段与 `totals` 逐字不变）；⚠️ **`stratix_usage_list` 的 `group_by` 词表变了**（新增 `pool` 取值 —— 词表外取值仍 `invalid_arguments`）；⚠️ **`stratix_world_snapshot` 的 `characters` 条目多了 `pool` 字段**（`string` 或 `null`；消费方按逐字形状比对回执的地方需要同步）；⚠️ 新增**可选**读面依赖 `McpHost.capabilityStore`（没挂 ⇒ 池一律 `null`，其余各段行为不变）；不新增工具、不新增错误码、不改 core 聚合语义、不改泵的既有裁决 |
| v1.68 | 2026-12-16 | **新增工具 `stratix_mission_withdraw`（§2.71 · tools/list 七十三件 → 七十四件）**（task_1797370444751_1 · mission_1797317009199_101 · 确认撤回）：`mission` 域第七件写面 —— confirmed → pending 的**受控回退**，收回「已确认、还没开工」的决定。**两层守门分工**：相位机（task-engine `applyMissionAction`）新增 `withdraw-confirm` 迁移边，只认 `confirmed`（其余相位一律 `illegal-transition`，不新增相位取值）；「名下有没有未结算的挂载任务」这道门在 manager 层（`withdrawMissionConfirmation`，判据单源 `findUnsettledMissionTasks` / `isTerminalTaskStatus`）—— 名下还有非终态角色任务 ⇒ 新增 core 拒绝码 `withdraw-mount-not-settled`（core 内部词表，`manager.ts` 的 `MissionRejectionCode`；MCP 错误面不新增码，映射进既有 `illegal_transition`），相位纹丝不动，已开工的活儿不跟着回退。**回读核对**：工具比对撤回前后的相位 —— 只有「撤回前 `confirmed` 且撤回后 `pending`」才报 `withdrawn: true`，core 静默拒绝时不假装成功（回执的 `mounted_tasks` 是撤回那一刻名下挂载快照）。排序位 8.5 插在 `stratix_mission_confirm`（8）之后、`stratix_mission_cancel`（9）之前（既有工具相对次序不变）；**新动词** `withdraw` 登记（§4.2）；`HudCommand.mission.withdraw-confirm` 对等账本 COVERED（docs/COMMAND-PARITY.md 矩阵 COVERED 26 → 27）；§3.4 写工具清单、§3.4 命令映射表同步 | ✅ 纯增量：既有七十三件工具的名字、参数、语义与缺省行为均未变（`stratix_mission_cancel` 的「撤掉」与 `stratix_mission_halt` 的「叫停」一字未动）；⚠️ **tools/list 七十三 → 七十四**（注册序变化是客户端提示词缓存的一部分 —— registry / transport / bearer-auth / character-edit 四件测试已钉住新序与新件数）；⚠️ **新增 HudCommand 类型一个**（`mission.withdraw-confirm`）+ **新增 core 拒绝码一个**（`withdraw-mount-not-settled`，core 内部词表；MCP 错误面仍只回附录 A 既有五码，未新增 MCP 错误码）；撤回可逆（不进终态、不留墓碑、不释放单位占用）， MissionPhase 词表零改动 —— 回退只落既有 `pending` |
| v1.67 | 2026-12-16 | **task_assign 基线预检缺省开快速档（§2.2 增补 · tools/list 件数不变）**（task_1797363153441_28 · mission_1797349682683_64 · baseline-preflight-default-fast）：`stratix_task_assign` 的 `baselinePreflight` 从 boolean（缺省 false，等于从不预检）改为字符串枚举 `fast | all | off`、**缺省 `fast`** —— 派单验收命令常是全量 jest（200s+），60 秒预检预算跑不完，不能对全部命令缺省开预检；但 typecheck / eslint 这类秒级快速档可以缺省开。**三档语义**：`fast` 只在 `baseRef` 的临时基线 worktree 串行实跑「快速档前缀表」判中的命令（trim 后整词前缀：`npm run typecheck` / `tsc` / `npx tsc` / `npx eslint` / `eslint` 五条，模块常量、测试逐项钉住；`npm run typecheck:clean` 这类只共享前缀字符的命令不算 —— 脚本名词表开放，秒级无法静态担保）；`all` 全部实跑（旧 `true` 语义，长套件场景显式选它）；`off` 完全不跑（旧 `false` 语义，回退口径）。被跳过的命令派单后仍由 G2 交付门禁在任务 worktree 内真实执行 —— 预检跳过 ≠ 验收放水。**60 秒限时与拒派回执形状不变**（每条独立 60s、任一非 0 或超时即 `invalid_arguments` 零副作用拒派，`details.reason=baseline_verification_failed` + `details.results` 带各条退出码；临时 worktree 与产物用后即清）。**旧拼写拒收**：`true` / `false` 按未知值 `invalid_arguments` 拒收（schema 门 + handler `optionalEnum` 双层，键名逐字纪律同样适用于取值，不做静默兼容） | ⚠️ **行为变更（缺省收紧 + 放宽并存）**：缺省从「完全不预检」变为「快速档预检」—— 不带该参数的普通派单对 jest 类合同行为不变（不被预跑、照常受理），但对合同里含 typecheck / eslint 命令的派单，若其在 base 上必红，现在会在派单前被拒（此前要显式 `baselinePreflight: true` 才拦）；既有合同若已带红基线的 eslint 命令，改用 `off` 可回退到旧口径。⚠️ **入参形状变更**：`baselinePreflight` 由 boolean 改 string 枚举 —— `tools/list` 广播 schema 与运行期 schema 门同一份对象，旧 boolean 值现在一律 `invalid_arguments`；§2.2 inputSchema 同步。⚠️ **未新增错误码**（复用 `invalid_arguments` / `baseline_verification_failed` / `baseline_preflight_unavailable`，全在附录 A 总表内）；tools/list 七十三件、注册序与错误码总表均未动。报告见 `reports/weak-model/baseline-preflight-default-fast-20261216.md` |
| v1.66 | 2026-12-16 | **mission_create 的 units 校验提示与 character→unit 映射（§2.5 增补 · tools/list 件数不变）**（task_1797351203022_50 · mission_1797351184284_76 · units-hint-r2）：① **units 条目形状与前缀的提示**：`units` 里传了对象数组（schema 门在 handler 之前拒收）时，错误 hint 不再只说「必须是字符串」，而是写明「须为 `unit_character_` 前缀的战场单位 id，可用 `stratix_registry` 查」—— 新增 `ToolSpec.argumentHints`（键 = 顶层参数名，值 = 该参数专属的补充说明；schema 门只往**违约落在那个参数上**的错误 hint 里追加，别参数的错不捎上）；② **角色 id → 战场单位 id 的确定性映射**（新文件 `src/stratix-gateway/mcp/tools/unit-roster.ts`）：`units` 里出现 `character_` 前缀的**角色 id**时，名册里**唯一**命中就自动映射成它的战场单位（`unit_character_<同一尾号>`），回执新增 `units_mapped` 逐条记下「给了什么 → 映射成什么 → 对应哪个角色」（审计面；没发生映射就不出这个键）；**解析不到 / 匹配到多个 ⇒ 明确拒绝**并列出候选 id（`details.candidates`）—— 不再静默落一条没人能确认的草稿（`stratix_mission_update` 只认 mission_ids / priority / labels，改不了 units，只能整单 cancel 重立）；③ 形状既不像单位 id 也不像角色 id 的条目 ⇒ `invalid_arguments`（hint 指名该传什么）。**既有口径不动**：`unit_` 前缀且战场上没有的单位 id 仍按 core 既有口径**静默剔除**并在 `dropped_units` 里报数 | ⚠️ **行为变更（收紧）**：`stratix_mission_create` 的 `units` 里**形状不对的条目从「静默剔除」改为「明确拒绝」**（`unit_` 前缀的单位 id 静默剔除的口径不变）；传角色 id 从「静默落 draft」改为「自动映射 / 明确拒绝」；工具面**零变更**（工具名 / 入参名 / `tools/list` 顺序 / 错误码总表均未动 —— 复用 `invalid_arguments`，不新增码）；**新文件面**：无（映射说明只进回执，不落盘）；**不改 `stratix_mission_update` 的字段白名单**（给 draft 补 units 是另一个缺口，不在本单）。报告见 `reports/weak-model/units-hint-r2-20261215.md` |
| v1.65 | 2026-12-15 | **项目注册原语（§2.67–§2.70 新增 · tools/list 六十九件 → 七十三件）**（task_1797345040499_19 · project-register-r1）：新工具四件，把「项目（Project）」变成一等概念 —— ① `stratix_project_register`（§2.67，project 域新开，排序位 1.3）：把一个本机 git 检出**纳管成项目**并绑定仓库检出路径（派单 worktree 的基址）；注册校验三条（检出必须是 git 仓 / 检出路径不与其它项目重叠（按路径段比，不按字符串前缀）/ 项目 id 形状合法）—— 校验不过**零副作用拒收**（注册表与审计都不写）。② `stratix_project_list`（§2.68，排序位 1.4）：项目清单 + **项目维度聚合读口**（`projects_tasks`：在办/就绪/终态计数与至多 5 条在办摘要；宿主没接任务库读口时该段为 `null`、`aggregate_readable=false` —— 不拿空表冒充「都没有在办」）+ **迁移映射读口**（`legacy_id_map`：旧 id（迁移期的内部兼容别名）→ 项目 id 的一次性映射，`wsp_sandbox`→`stratix`，`wsp_demo` 退役）。③ `stratix_project_update`（§2.69，排序位 1.5）：只改给了的字段；改检出路径时**重跑注册校验**，校验不过零副作用拒收。④ `stratix_project_archive`（§2.70，排序位 1.6）：只切 `active ⇄ archived`，**绝不删**检出目录/账本/任务/工作区。**四件全开给副驾**（ATLAS_COPILOT_MCP_TOOL_NAMES）。**落盘**（均在 `<dataDir>/`）：`project-registry.json`（原子写 tmp+rename）+ `project-registry-audit.jsonl`（append-only）。**未新增错误码**（`invalid_arguments` / `internal_error` 全在附录 A 总表内） | ✅ 纯增量：既有六十九件工具的名字、参数、语义与缺省行为均未变；新工具按排序位插入（既有工具之间的相对次序不变）；⚠️ **tools/list 六十九 → 七十三**（注册序变化是客户端提示词缓存的一部分 —— `registry.test.ts` / `bearer-auth.test.ts` / `transport.test.ts` / `character-edit.test.ts` 已同步钉住新序与新件数）；⚠️ **新读口**：`stratix_project_list` 返回 `projects_tasks` / `aggregate_readable` / `legacy_id_map` / `retired_legacy_ids`（新形状）；⚠️ **宿主端口新增一个可选挂载**：`McpHost.projectRegistry`（缺省不挂，stdio 等宿主上四件工具如实回 `internal_error`，与既有可选端口同一口径） |
| v1.64 | 2026-12-15 | **编排原语集（§2.63–§2.66 新增 · tools/list 六十五件 → 六十九件）**（task_1797332795253_52）：新工具四件，补齐编排循环「收尾三步」的工具面 —— ① `stratix_task_events`（§2.63，task 域只读面，排序位 3.45，插在 `stratix_unmerged_deliveries` 与 `stratix_task_discard_delivery` 之间）：completed / failed / cancelled 三种终态的信封摘要按结束时刻降序翻页，立即返回、绝不等待（等单是 `stratix_task_wait` 的活）；游标跨终态统一 `[ended_at, taskId]` keyset。② `stratix_delivery_merge`（§2.64，task 域写面，排序位 3.55，插在 `stratix_task_discard_delivery` 与 `stratix_task_cancel` 之间）：把已完成任务的交付分支并回基线（merge --no-ff / --ff-only 可选）—— 门禁只读信封证据不重跑（g2.status=passed 且 verification 至少一条 exitCode=0，老信封回落 verification.exitCode=0）；证据不足 `illegal_transition`；合并失败现场保留、绝不回退也不重试。③ `stratix_release_deploy`（§2.65，release 域新开，排序位 33）：重启通道（读 dev-processes.json 显式登记，自己的 pid 永不杀）→ health.commit 固定预算核对 → 结构化回执；核对失败现场保留、绝不自动回滚；健康实例只回 `status=verify_only`（幂等，绝不杀）。④ `stratix_escalate_report`（§2.66，escalate 域新开，排序位 34）：编排循环的升级上报受控投递 —— `level=copilot` 写副驾事件档案 / `level=human` 写人类通道台账并落盘待领文件；账本先写、审计后记，审计记不上账本回退（投递没落账就不算投出去）。**四件全开给副驾**（ATLAS_COPILOT_MCP_TOOL_NAMES）。**落盘**（均在 `<dataDir>/`，≤500 行滚动 jsonl）：`delivery-merges-audit.jsonl` / `release-deploys-audit.jsonl` / `escalations.jsonl`（台账）/ `escalations-audit.jsonl`。**归属闸**：merge / deploy 与 `stratix_task_assign` 同一把尺（`authorizeDriver`）—— 不是活跃 driver ⇒ `driver_not_active`。**未新增错误码**（`invalid_arguments` / `illegal_transition` / `driver_not_active` / `internal_error` 全在附录 A 总表内） | ✅ 纯增量：既有六十五件工具的名字、参数、语义与缺省行为均未变；新工具按排序位插入（既有工具之间的相对次序不变）；⚠️ **tools/list 六十五 → 六十九**（注册序变化是客户端提示词缓存的一部分 —— `registry.test.ts` / `bearer-auth.test.ts` 已同步钉住新序与新件数）；⚠️ **新读口**：`stratix_task_events` 返回 `events[]` / `next_cursor` / `read_scope`（新形状）；⚠️ **宿主端口新增两个可选挂载**：`McpHost.mergeDelivery` / `McpHost.releaseDeploy`（缺省不挂，stdio 等宿主上四件工具如实回 `internal_error`，与既有可选端口同一口径） |
| v1.63 | 2026-12-15 | **多实例统一调度面（N 实例）**（task_1797322410195_8 · mission_1797235013353_49）—— **三块纯增量，工具件数不变（tools/list 仍六十五件）**：① **写路径参数化**（§2.2）：`stratix_task_assign` 新增可选入参 `instance`（string，minLength 1）—— 显式给出 = 本次派单要落在**哪本项目副本**：按那一本副本取名册、判容量（每副本口径）、判驱动权，并要求承接角色**确实归属**那一本 —— 不是 ⇒ `invalid_arguments` **零副作用**拒收（`details.reason=character_instance_mismatch`，details 带 `requested_instance` / `character_instance` / `characterId`）；**不给 = 沿用既有口径**（按角色归属副本解析），行为与回执**逐字不变**（回执里没有 `instanceId` 这个键，显式给了才有）。空串按参数错误拒收（空串 ≠ 缺省）。落点仍由 core 的规则说了算（`target.instanceId ?? scopeOf(state.activeInstanceId)`，`src/core/task/manager.ts`）—— **不改 core 契约**。② **跨实例聚合视图**（§2.53）：`stratix_task_list` 的 `view` 枚举扩一个 `aggregate`（既有三档 `active` / `done` / `failed` 逐字不变）—— 按副本分组给三档计数（在办 / 就绪 / 终态）+ 每本副本至多 5 条任务摘要 + 末尾合计 `totals`；给 `instance` 只看那一本、给 `driver` 只数该来源；**不翻页**（带 `cursor` ⇒ `invalid_arguments`）；读口 = `McpHost.taskResults.aggregate`（app 层 `task-result-node.ts`，从任务库按副本分组数 —— 跨副本的任务面只存在于库里）；宿主没挂这个口 ⇒ 如实 `internal_error`。**未新增工具**（§4.3 的新工具流程不适用）。③ **跨实例的池错峰先拒**（§2.31）：`stratix_task_enqueue` 在受理前多一道闸 —— **点名了池**（`poolHint` 非空）且这个池的**跨实例在办合计 ≥ 它在策略里的并发上限**、且此刻**还有别的副本**占着这个池 ⇒ 本条不入队（`task_capacity_exceeded` + `details.reason=pool_staggered`，带 `pool` / `in_flight` / `other_in_flight` / `capacity`，可重试）。判据只有一份（`src/app/services/dispatch-instance-stagger.ts`）；没点名池不猜不拦（fail-open）；**只有本副本占着这个池时照旧放行**（既有单副本语义逐字不变 —— core 的 `pool_full` 在派活时判，本闸不碰它）。**未新增错误码**（`invalid_arguments` / `task_capacity_exceeded` / `internal_error` 全在附录 A 总表内） | ✅ 纯增量：**工具件数不变**（六十五件）、既有工具的名字 / 参数 / 语义 / 缺省行为均未变；⚠️ **参数面新增**：`stratix_task_assign` 多一个可选 `instance`、`stratix_task_list` 的 `view` 多一个枚举值 `aggregate` —— 严格形状校验的客户端需跟随（两者都是**可选** / **新增**取值，不影响既有调用）；⚠️ **读口载荷新增**：`view=aggregate` 返回 `view` / `instances[]` / `totals` / `read_scope`（新形状，与既有三档 view 的 `tasks[]` / `next_cursor` 不同 —— 聚合视图是一张分组表，不是一页信封）；⚠️ **入队面新增一种拒收**：`task_capacity_exceeded` 多一个 `details.reason=pool_staggered`（可重试，只在**多副本**且点名了池时可能出现；单副本部署的行为逐字不变） |
| v1.62 | 2026-12-15 | **交付废弃受控标记面（§2.62 新增 · tools/list 六十四件 → 六十五件）**：新工具 `stratix_task_discard_delivery`（§2.62，task 域写面，排序位 3.5 —— 插在 `stratix_unmerged_deliveries` 之后、`stratix_task_cancel` 之前）—— 把一条**已完成但还没并回基线**的交付宣告作废（废弃标记）：写一行废弃账本 + 一行 append-only 审计（who / when / taskId / reason），并让后续续 WIP 派单预检不再把这份交付留下的未提交改动算成越界触点。**入参**：`taskId` + `reason` 必填（reason ≤500 码点，逐字落审计）；顶层 `additionalProperties: false`。**归属闸**：与 `stratix_task_assign` / `stratix_dispatch_policy_set` 同一把尺（`authorizeDriver` 同一个判定函数）—— 不是活跃 driver ⇒ `driver_not_active` 且账本与审计一个文件都不落。**前提守门**：任务得已跑完（没跑完 ⇒ `illegal_transition`）且其交付**还没并回**（已并回 ⇒ `illegal_transition`；判不了 ⇒ 照标并如实标 `verdict=unknown`，不猜）；任务不存在 ⇒ `task_not_found`。**幂等**：重复标记回 `already_discarded` / `changed=false`、**历史标记不改**，审计另记一行。**落盘**：`<dataDir>/delivery-discards.json`（集合，≤256 条，超了淘汰最旧的）+ `<dataDir>/delivery-discards-audit.jsonl`（审计，≤500 行滚动）；集合原子替换、审计纯追加，先写账本再记审计、审计记不上 ⇒ 账本退回原样。**读口同步**：`stratix_unmerged_deliveries` 每个条目多 `discarded` 状态位（废弃了**照列**，不冒充消失）+ `discarded_count` + `discard_ledger_state`。**新动词** `discard` 登记（§4.2：与 `cancel`（撤没开跑的活）/ `delete`（删档案）都不是同一件事 —— 作废要留痕、可重标、要能被预检读到）；**未新增错误码**（`invalid_arguments` / `task_not_found` / `illegal_transition` / `driver_not_active` / `internal_error` 全在附录 A 总表内） | ✅ 纯增量：既有六十四件工具的名字、参数、语义与缺省行为**均未变**；新工具插在 `stratix_unmerged_deliveries` 之后（既有工具之间的相对次序不变）；⚠️ **tools/list 六十四 → 六十五**（注册序变化是客户端提示词缓存的一部分 —— `registry.test.ts` / `bearer-auth.test.ts` / `character-edit.test.ts` / `transport.test.ts` 已同步钉住新序与新件数）；⚠️ **读口载荷变更**：`stratix_unmerged_deliveries` 的每个条目多 `discarded` 字段、data 多 `discarded_count` / `discard_ledger_state`（**纯加字段**，既有字段的语义与取值不变；消费方若做严格形状校验需跟随）；本单只做**注册收尾**（工具实现与账本语义由 task_1797304699299_13 交付，本单不改其行为） |
|------|------|------|--------|
| v1.61 | 2026-12-14 | **task-214 契约⑦⑧（§4.7 增补）**：⑦ `task.rejected` + `rejectedAt` 落盘，驳回保持 `awaiting_approval`、可重提；`task.resubmitted` 与 `resubmissionCount` 进 timeline，驳回不再走 failed / 失败结算；⑧ `CharacterTask.dependsOn` 进任务投影与 `task_meta`，工序链自下而上，依赖未完成或缺失时下游工位不亮。`stratix_task_reject` 回执新增 `rejected_at`，成功判据改为该时刻新增或更新；规范 §2.47 / §3.2 同步 | ⚠️ 驳回行为变更：不再直达 failed；TaskStatus 六值不变，已合并六条语义不改；`rejected_at` 纯加列且老行 NULL，其余工具入参不变，reject 返回只增字段；报告见 `reports/sac/task-214-closed-loop-20261214.md` |
| v1.61 | 2026-12-14 | **自循环副驾确认面（§2.61 新增 · tools/list 六十三件 → 六十四件）**：新工具 `stratix_eval_confirm`（§2.61，eval 域第一件，排序位 32 —— 追加在 vision 之后）—— 给停在 `needs_driver` 的评估-优化自循环交**副驾裁决**：四选一 `approve_merge` / `continue` / `rework` / `abort` + 可选追加预算三项（attempts / outputEvents / costUnits）。**落点唯一**：与 HTTP 确认口（`POST /api/tasks/:taskId/evaluation/confirmation`）同一个 `EvalOptimizeLoopService.decideForTask` —— MCP 层不写第二套裁决，工具只守门（确认者 = 登记在案的 `driverAction.driverId` **且**此刻活跃副驾双方一致；实现者本人一律拒；`automatic=true` 在途 ⇒ `eval_decision_conflict` 可重试不并发），裁决语义（确认点配对：`merge_confirmation` 只收 approve_merge / rework / abort，其余点拒 approve_merge；`headCommit` 与被复核 commit 现场重读一致，不一致 = `approval_stale`；追加预算正安全整数、总轮次 ≤ 20）全在服务 `applyDriverDecision`。自循环**不执行合并**：approve_merge 只把自循环收尾成 `completed`。**装配**：`McpHost.evalLoopDecisions` 可选端口（`EvalOptimizeDecisionPort` = `getForTask` + `decideForTask`，gateway 两处 createCoreMcpHost 都接 `booted.evalLoops`；stdio 等无 service 宿主不挂 ⇒ 如实 `internal_error`）；**needs_you 投影改指向**：eval_loop 条目（needs_driver）的 action 从 `stratix_driver_claim` 改指 `stratix_eval_confirm`，args 带 `taskId` + `driverId`（缺 taskId 退回只读入口，参数不许编）。**新错误码五个**：`eval_loop_not_found` / `eval_loop_not_confirmable`（可重试）/ `eval_self_approval_forbidden` / `eval_decision_conflict`（可重试）/ `eval_decision_rejected`（附录 A + MCP 信封目录，插在 `dualtrack_rejected` 之后）；**新域** `eval` + 动词 `confirm` 登记（§4.2，全在受控词表内）；新工具进副驾白名单（copilot.ts） | ✅ 纯增量：既有六十三件工具的名字、参数、语义与缺省行为**均未变**；新工具插在 `stratix_vision_describe` 之后（既有工具之间的相对次序不变，信封目录同理）；⚠️ **新增可选端口** `McpHost.evalLoopDecisions`（不接 = 工具如实 `internal_error`，其余 63 件不受影响）；⚠️ **needs_you 投影行为变更**（eval_loop · needs_driver 条目）：action 工具改指 + args 增 `taskId` / `driverId`（消费方若按旧 args 取 instanceId 需跟随；缺 taskId 时 action 退回 `stratix_copilot_status`，键省略不编造）；⚠️ tools/list 六十三 → 六十四（注册序变化是客户端提示词缓存的一部分 —— `registry.test.ts` / `bearer-auth.test.ts` 已同步钉住新序）；测试钉：工具直调 `src/stratix-gateway/mcp/__tests__/eval-confirm.test.ts`、服务级四决策两拒绝 `src/app/__tests__/eval-confirm-service.test.ts`（approve_merge 用真 git worktree + 真 diffReader 验 headCommit 绑定） |
| v1.60 | 2026-12-14 | **token 用量台账聚合（§2.60 新增 · tools/list 六十二件 → 六十三件）**：新工具 `stratix_usage_list`（§2.60，新开 `usage` 域第一件，排序位 10.3 —— 插在 `stratix_copilot_status` 与 `stratix_registry` 之间）—— 读 **token-only** 用量账：总计 + 实例 / 角色 / 任务三维分组聚合，定位烧 token 的热点；**只回聚合不回明细**、不碰 `costUsd`、不做成本换算。**数据面**：`McpHost.readUsageLedger` 端口（`src/app/services/usage-reading.ts`：账目 `readAll` + 任务结果信封翻页 join character / instance 维，翻页封顶 500；聚合 `summarizeUsageByDimensions` 是纯函数，组键**码位序**稳定排，缺维如实 `(unknown)` 不编造；cachedRatio 复用 core `cachedRatioOf`）。**写面**（既有两路，本版补齐拉取式一路）：派单式 wake-adapter 的信封捕获照旧；拉取式回合经 task-service 新端口 `onPullRoundUsage`（done / error 分支各报一次、信封没带 usage 不报、上报抛错只记日志）—— 两侧落同一份 `<dataDir>/usage/` 账，**对账钉在 `src/app/__tests__/usage-reconciliation.test.ts`**。过滤：`day`（本地 `YYYY-MM-DD`）与 `instanceId`（缺省归 `wsp_sandbox` 口径，COALESCE 双边归一；**组键仍报账本原始维度**）；截断：组条目默认 20、上限 100，码位序截断带 `truncated`。**新域** `usage` 登记（§4.2，动词取受控词表既有 `list`）；**新工具进副驾白名单**（copilot.ts） | ✅ 纯增量：既有六十二件工具的名字、参数、语义与缺省行为**均未变**；新工具 `readOnly=true`、errors ⊆ 既有码（`invalid_arguments` / `internal_error`）、零副作用；端口缺省不挂 ⇒ 无 service 宿主行为逐字不变（工具如实 `internal_error`，不回空报告）；⚠️ **新增只读端口** `McpHost.readUsageLedger`（生产装配 = context.ts 缺省组装，有 taskResults 才装，与 missionTokenHistory 同款）；⚠️ task-service 新增**可选**上报端口 `onPullRoundUsage`（缺省不接 = 不落账，拉取式回合行为逐字不变）；⚠️ tools/list 六十二 → 六十三（注册序变化是客户端提示词缓存的一部分 —— `registry.test.ts` / `bearer-auth.test.ts` 已同步钉住新序） |
| v1.59 | 2026-12-14 | **编组任务标签与批量优先级（§2.59 新增 · tools/list 六十一件 → 六十二件）**：新工具 `stratix_mission_update`（§2.59，mission 域写面，排序位 6.5 —— **批量改编组任务的 `priority` 与 `labels`**）。**两个缺口**：① 标签词表早已存在（kind / lang / domain / skill 四个命名空间，能挂 worker 画像），但**任务本体没有 label 字段** —— UI 的任务聚合只能靠标题关键词 grep；② mission 的优先级**只在建单时定**，此前没有任何工具能改既有 mission 的 priority（批量调整不存在）。**落点**：`<dataDir>/mission-metadata.json`（文件面持久化，原子替换写，条数上限 512）—— **不走 `HudCommand`**（core 侧没有这条通道，且 `src/core/**` 不在本单写范围）；**相位仍在 core 世界态里**，本单只碰两个**非相位**字段（priority / labels）—— 编组相位词表（MissionPhase）零改动，不新增相位、不改任何迁移规则。**读面先合账本再回**：`stratix_mission_status`（§2.6）回显 `labels`，就绪队列（`stratix_mission_ready` / `stratix_copilot_status`）按**有效优先级**排序 ⇒ 改过的优先级真的进排序（不是只改了账本）。**`stratix_mission_create` 同步加可选 `labels`**（§2.5）：建档**之前**校验词表（不在词表 ⇒ `unknown_label`，这次调用一条都不建，零副作用）。域规则由 `@stratix-rts/task-engine` 的 `applyMissionMetadata` 裁决（只碰 priority / labels、终态不改写）。测试三钉见 §2.59 与 `packages/task-engine/tests/mission-labels.test.ts` / `src/stratix-gateway/mcp/__tests__/mission-labels-update.test.ts` | ✅ 纯增量：既有六十一件工具的名字、参数、语义与缺省行为**均未变**；新工具插在 `stratix_mission_status` 与 `stratix_mission_checkpoint` 之间（既有工具之间的相对次序不变）；⚠️ **新增文件面**（`<dataDir>/mission-metadata.json`）：标签与改过的优先级不进 `WorldState`、不进 SQLite（同 §2.28 / §2.57 的文件面写工具那一类）—— 读面一律先合账本；⚠️ `stratix_mission_status` 的返回形状**变宽**：单条与列表模式多出 `labels` 字段（加字段、不改语义，既有字段逐字未动）；⚠️ `stratix_mission_create` 多出**可选**参数 `labels`（不传 = 行为逐字不变）；⚠️ **新建工具进副驾白名单**（副驾要批量调优先级就得能调）；不新增错误码（复用 `invalid_arguments` / `mission_not_found` / `mission_terminal` / `unknown_label` / `internal_error`）、不新增相位 |
| v1.58 | 2026-12-14 | **§2.56 增补「轨道执行单派发」（纯文档 · 不新增工具、不改任何工具的入参与返回）**：真机实测（2026-12-14 04:29，`mission_1797194474411_8`）—— `stratix_mission_dualtrack` 派生 + `stratix_mission_confirm` 逐轨确认后，轨道子任务停在 `running` 但**没有任何执行体在跑**（confirm 不派活，同 §2.14 口径；派生本身也不派单），还需经 `scripts/stratix-dispatch.py assign --mission-id <轨道id>` 逐轨补派执行单（写范围 / 验收命令按轨道各自给，脚本不伪造缺省白名单），双轨才真正开工。本版在 §2.56 增补「轨道执行单派发」说明段（confirm 之后、执行之前的完整五步时序：**派生 → 逐轨确认 → 逐轨补派执行单 → 独立解题 → 合成**），description 边界句点明「confirm 只让轨道进入 running，不产生执行体」，返回示例的 `next.hint` 同步补这一步 | ✅ 纯文档：工具面零变更（工具数量 / 名字 / 次序 / inputSchema / 返回形状全不变），不新增错误码、不新增相位；返回示例仅 `next.hint` 提示文案更新（`next` 指向的工具与 args 不变 —— hint 是给调用方的人读文案，不属于机器可读契约形状）；报告见 `reports/weak-model/task_1797197932150_4.md` |
| v1.57 | 2026-12-14 | **聚合验收门「已结算」口径统一（§2.22 / §2.56 措辞同步 · 不新增工具、不改任何工具的入参形状）**：真机现场（`mission_1797190633933_1`）—— 双轨父任务两条轨道一轨 `cancelled`、一轨 `done`，`stratix_dualtrack_synthesize` 已成功合成落盘（synthesis version 1），父任务却**永远收不了尾**：包内聚合门（`@stratix-rts/task-engine` 的 `evaluateParentMissionCompletion`）把阻塞判据钉在 `phase !== 'done'`，`cancelled` 被当「未完成」—— 而 §2.57 的合成前提认 `isTerminalPhase`（`done` / `cancelled` 都是终态），同一份父子树两种冲突语义并存。本版统一：**子任务「已结算」= 进终态（`done` / `cancelled`）**，判据只有一份（包里的 `isTerminalPhase`）。**落点在 core 侧裁决层**（包函数 forbidden）：`src/core/mission/machine.ts` 新增 `evaluateParentMissionCompletionWithSettlementRuling`（包函数先跑拿完整证据列表 → 剔掉已结算子任务 → 只剩已结算时放行；缺失 child 仍挡，不"看不见就放行"的铁律不变），`src/core/mission/manager.ts` 关单守门换吃裁决版；**证据面口径不动** —— `stratix_mission_status` 读回的 `aggregation.incomplete_child_ids` 照包函数原样如实列（含 `cancelled`，调用方要看见「是谁挡的」）。§2.22 三处（边界句 / 映射句两层口径分工 / 错误表）、§2.56、§2.6 同步 | ⚠️ **行为变更**：「只剩 cancelled 子任务挡门」的双轨父任务（以及任何叫停过子任务的单）现在**可以关单了** —— 此前这类父任务永远卡在 `running` 收不了尾；⚠️ **读回形状不变**：`aggregation` 的字段与 `incomplete_child_ids` 证据列表逐字未动（照旧含 `cancelled`），只有关单裁决变了；全部子任务 `done` 的部署行为逐字不变；⚠️ 缺失 child 仍挡门（v1.14 铁律不变）；报告见 `reports/weak-model/task_1797194520324_7.md` |
| v1.56 | 2026-12-14 | **方案双轨（§2.56 / §2.57 新增 · tools/list 五十八件 → 六十件）**：`stratix_mission_dualtrack`（§2.56，mission 域写面，排序位 5.6 —— **把同一份方案需求派给 2–3 个不同 agentKind 的角色独立解题**，一次原子落库）与 `stratix_dualtrack_synthesize`（§2.57，新开 `dualtrack` 域第一件，排序位 5.7 —— **合成记录落盘与审计**）。**core 侧**：新增 `src/core/mission/dualtrack.ts`（纯逻辑 + 双轨记录登记处，零 IO）+ `src/core/mission/manager.ts` 的 `dualTrackMission`（原子落库面）—— **轨道 agentKind 两两互异**（同模型族两条轨道不是双轨，一律拒，结构化 issue 形状照 `decompose-rejected`）、**原子回滚**（任一子任务建不出来 ⇒ 名册里一条都不多）、子任务 brief 自动加轨道标注（requirements 头部 `【双轨·<label>】`）+ 独立解题铁条（constraints 尾部「独立解题：禁止读取另一轨道的分支/工作区/结果」）、双轨元数据（轨道 + 两两配对的 twin 对 + 派生时刻）落在模块级登记处（跨重启的持久副本由合成工具落盘）。**MCP 侧**：合成记录写 `<dataDir>/dualtrack/<missionId>/synthesis.json`（覆盖写、**version 每次递增**）+ `<dataDir>/dualtrack/<missionId>/audit.jsonl`（**append-only**，每行带那一稿文件的 **sha256**）—— 合成记录的「历史」不在文件里、在账本里。**红线**：**语义合成是模型活** —— 工具只做确定性的事（校验前提 / 落盘 / 留痕），不做「谁对谁错」的判断；非双轨或轨道未终态 ⇒ 拒合成。**新增域** `dualtrack` 与两个新动词 `dualtrack` / `synthesize` 登记（§4.2）；**新增错误码** `dualtrack_rejected`（附录 A）；**新增文件面持久化** `<dataDir>/dualtrack/`；§3.1 投影表 / §3.4 读写分界同步 | ✅ 纯增量：既有五十八件工具的名字、参数、语义与缺省行为**均未变**；新工具插在 `stratix_mission_decompose` 与 `stratix_mission_status` 之间（既有工具之间的相对次序不变）；编组相位词表（MissionPhase）零改动 —— 双轨**不新增状态词**（轨道子任务沿用 `pending` → `running` → `done`）；⚠️ **新增文件面**（`<dataDir>/dualtrack/<missionId>/`）：合成记录与审计账本不进 `WorldState`、不进 SQLite（同 §2.28 / §2.30 的文件面写工具那一类）；⚠️ **新错误码** `dualtrack_rejected`（不可重试）：入参形状对 ≠ 语义上能双轨 —— 同族轨道 / 轨道未终态都不是改参数能解决的，模型据此去换角色或等轨道收尾；⚠️ 双轨派生**不走 HudCommand**：走 core manager 的**窄口端口**（`McpHost.missionWriter`）—— `HudCommand` 的契约文件不在本单范围内；⚠️ **副驾白名单未开**这两件（副驾工具面是另一项裁决）；⚠️ 双轨元数据的跨重启副本**只在合成工具落盘时产生** —— 只派生不合成 ⇒ 没有落盘件（进程内登记处随进程重启消失）。报告见 `reports/weak-model/task_1797188373044_1.md` |
| v1.55 | 2026-12-14 | **在制上限可配（不新增工具、不改任何工具的入参形状）**：调度策略新增**可选段** `missionWip` —— `{"limit": 4, "byInstance": {"wsp_sandbox": 6}}`（`limit` = 全实例缺省的在制上限 1..100；`byInstance` = 按项目实例 id 逐个覆盖 1..100，键只认字母 / 数字 / `_` / `-` 1–64 位，条数上限 64）；**不写这一段 = 沿用缺省上限 2（现行为不变）**，写这一段之前落盘的策略文件仍逐字合法（同 `fanout` 段的「可选段」先例：缺字段不补缺省的纪律只对写了的段生效）。**读侧**：`stratix_mission_ready` 与 `stratix_copilot_status` 在**缺省参数**下按策略值算在制与容量（口径：逐实例覆盖 → 全局 `limit` → 缺省 2，唯一实现 `core/dispatch-policy/mission-wip.ts` 的 `resolveMissionWipLimit`；本次调用显式传了 `wipLimit` 以入参为准，0..100）；两工具的 `ready` / `wip_occupants` / `wipLimit` 三个数字始终同口径（同一份队列 + 同一份策略）。**泵侧零改动**：调度泵照旧调 `stratix_mission_ready`（不传参）读 `capacity_available`，容量随策略变（owner 2026-12-12「并行 3-4 车道」的加速令因此可落地，改策略不用改代码、不用重启）；**落盘与审计链路复用**：`stratix_dispatch_policy_set`（整份替换 + 两段式 confirm + 只追加审计账本）零新增 —— 合法值经 `validatePolicy` 过闸后与既有段同路径落盘，非法值（0 / 负数 / 超大 / 小数 / 键形状不对）报既有码 `dispatch_policy_invalid` 且**一个字都不写**；**天花板 100 与 MCP 入参共用一把尺**（`core/types.ts` 的 `MAX_MISSION_WIP_LIMIT`）。§2.26 / §2.27 / §3.2 同步 | ✅ 纯增量：**工具面零变更**（工具数量 / 名字 / 次序 / inputSchema 形状 / 返回形状全不变；不新增错误码、不新增相位、不新增持久化面 —— 复用既有 `<dataDir>/dispatch-policy.json` 与审计账本）；⚠️ **行为变更**：部署里**配了 `missionWip` 段**时，`stratix_mission_ready` / `stratix_copilot_status` 的 `wipLimit` 与 `capacity_available` 会跟着策略走（此前恒为 2）；**没配这一段**的部署（含全部既有策略文件）行为逐字不变；⚠️ 整份替换的纪律对它一视同仁 —— 落盘一份不带 `missionWip` 的新策略 = 回落缺省 2（**不是**沿用原上限）；⚠️ 策略文件坏了 ⇒ 如实降级为缺省上限 2（不装作读到的是落盘那份）；⚠️ 没接策略端口的宿主（stdio 等）同样回落 2。报告见 `reports/weak-model/task_1797184030939_47.md` |
| v1.54 | 2026-12-14 | **编组任务终态历史的保留期与淘汰顺序（§2.6 / §2.22 补齐 · 不新增工具、不改任何工具的入参与返回）**：真机证据（2026-12-14 00:54，实例 `wsp_sandbox`）—— `stratix_mission_complete` 关单成功后按回执里的 `poll` 建议调 `stratix_mission_status`，`mission_1796617749605_97`（创建于 12-07 12:29）与 `mission_1796696777398_10`（创建于 12-08 10:26）均回 `mission_not_found` ⇒ 关单回执的 poll 建议自打脸。根因：名册上限 `MAX_MISSIONS` = 100（每副本，广播体积铁律），腾位子时丢的是**最靠前的终态条**（`@stratix-rts/task-engine` 的 `dropSettledMissions` 从头扫），而名册原本是**创建序** ⇒ 「创建得早、今天才关单」的旧单排在最前，**下一个建单就把它挤掉**。本版交付**淘汰顺序纠正 + 保留期文档化**：①core 侧「进终态即移尾」（`src/core/mission/manager.ts` 的 `commit`）—— 终态段因此按**收尾先后**排队，被挤掉的是**最早收尾**的那条，刚关的单留到最后一格（poll 建议当场成立）；②§2.6 写明保留期语义（在办的一条不丢 / 终态按收尾先后排队 / 早于保留期的历史被挤出后回 `mission_not_found`）与 `stratix_world_snapshot` 的 `missions` 段**同源同集**（可见集合一致）；③`stratix_mission_status` 的 `mission_not_found` 文案与 `hint` 点明「不在名册里（不存在，或已被名册容量淘汰）」与保留期口径，不让调用方猜 | ⚠️ **行为变更**（core 名册内部顺序）：进终态的那条编组任务从名册原位移到名册末尾 ⇒ ①**淘汰顺序**从「创建先后」纠正成「收尾先后」（本版的修复点：刚关的单不再被下一个建单挤掉）；②`stratix_world_snapshot` 的 `missions` 段顺序随之变化（在办在前、终态按收尾先后在后）—— **可见集合与条数不变**，只换顺序；③`stratix_mission_status` 列表模式**不受影响**（它按 `created_at` 倒序自己排）；④工具数量 / 名字 / 次序 / inputSchema / 返回形状**全不变**，不新增错误码、不新增相位 |
| v1.53 | 2026-12-13 | **未并回交付只读判定（§2.55 新增 · tools/list 五十七件 → 五十八件）**：`stratix_unmerged_deliveries`（§2.55，task 域只读清单，排序位 3.4 紧跟 `stratix_task_wait`）—— 列出已完成但尚未并回基线的任务交付，判据 `git merge-base --is-ancestor <head> <base>`（head / base 取每条交付自己的结果信封 `workspace`，不是全局 master）；**三态不猜**：已并回不列、未并回才列、探针判不了（基线不可达 / git 不可用 / 超时 / 信封没记提交）不列只在 `unknown_count` 如实报数；**上限与分页**：单页 `limit` 1..200（缺省 50）、扫描窗口最多翻 200 条已完成结果、`next_cursor` base64url 游标续读、`completedAfter` / `completedBefore` 时间窗过滤；needs_you 第七类 `unmerged_delivery`（条目带任务号 / 分支 / 基线 / 完成时间，HUD 展名「未并回交付」与 HTTP 面 /api/needs-you 同步）+ 数据源第五路 `task_results`（判不了的按 unavailable 如实报数，不冒充「没有」）；verb `unmerged_deliveries` 登记（§4.2）；判定纯函数（core `probeDeliveryLineage`）与 Node git 探针（app `createGitDeliveryLineageProbeNode`，超时 5s + 正结论缓存）分离 | ✅ 纯增量：既有五十七件工具的名字、参数、语义与缺省行为**均未变**；新工具 `readOnly=true`、errors ⊆ 既有码（`invalid_arguments` / `internal_error`）；**只读判定**：不自动合并、不自动 push、不改任何引用与相位；宿主缺省不挂 `deliveryLineage` ⇒ 需要血统判定的路径如实报 `not_available` / `internal_error`，不冒充「没有未并回交付」；报告见 `reports/weak-model/task_1797175679268_3.md` |
| v1.52 | 2026-12-13 | **任务工作区回收口径（§3.5 新增 · 不新增工具、不改任何工具的入参与返回）**：每条任务建独立 worktree、终态后一律保留（`retain=true`）⇒ 2026-12-07 实测专用仓库 `git worktree list` 320 条、其中 243 条是 task-workspaces 下的任务工作区（绝大多数分支早已合并进 master 或整轮回滚），拖慢 git 的 worktree 枚举 / gc / status 并占着分支名。本版交付**终态回收策略 + 存量干跑能力**：①**判据是单一纯函数**（`@stratix-rts/task-engine` 的 `decideWorkspaceReclaim`）—— 任务终态（completed / failed / cancelled，**不**凭登记处的 outcome 猜）且（结果信封已被读走 **或** 超过保留期）且非显式 retain 且无在途租约，四条同时成立才回收；②**分支删不删按「是否已合并进 base」决定**：已合并 ⇒ 连分支一起删，未合并 ⇒ 只删工作区、分支留着；目录形状不合规（不在 `<dataDir>/task-workspaces/<taskId>/worktree*` 之内）⇒ 跳过且不删；③**现场保全**：回收**之前**把结果信封快照 / `workspace.diff` / `session.log` 留在 `task-artifacts/<taskId>/` —— **回收后 `stratix_task_result` / `stratix_task_list` 仍返回完整信封与 workspace.diff（读口不依赖 worktree 存在）**；④**「信封已被读走」有了证据**：单条结果读口（`TaskResultService.get`）读到终态任务即在 `task-artifacts/<taskId>/envelope-read.json` 记一笔（批量列表不记 —— 逐条落标记会把只读路径变成 N 次写盘）；⑤**入口是 app 层服务 + CLI，不开 MCP 工具**（回收是运维动作，不是 agent 的业务动作 —— §3.3）：`planTaskWorkspaceReclaim`（干跑，只列清单）与 `executeTaskWorkspaceReclaim`（真执行）**走同一条判据路径** ⇒ 干跑清单与实际动作不会漂移；CLI = `src/app/services/task-workspace-reclaim-cli.ts`（默认干跑，`--execute` 才真删）；⑥ 登记处新增三个可选字段（`retainExplicit` / `reclaimedAt` / `branchDeleted`）+ 分支接回复用判据加一条「分支没被删才接回」（删了分支的 reclaimed 条目不再走 `worktree add <分支>` 那条必败路径） | ✅ 纯增量：**工具面零变更**（工具数量 / 名字 / 次序 / inputSchema / 返回形状全不变；不新增错误码、不新增相位、不改任何工具的语义）；既有工作区生命周期与 GC 行为逐字未变（保留期配置 `<dataDir>/workspace-gc.json` 共用，删盘形状尺共用）；⚠️ **行为变更**：缺省保留（未显式 `retain=true`）的工作区在**回收执行后**会被删掉并落 `reclaimed` —— 此前它们永远留着；显式 `retain=true` 的工作区永不被回收（新增登记字段 `retainExplicit` 钉住这条）；⚠️ 已合并进 base 的分支在回收执行后会被删掉（此前只删盘、从不删分支）；⚠️ 读口 `TaskResultService.get` 现在会在终态任务上写一个标记文件（`<dataDir>/task-artifacts/<taskId>/envelope-read.json`，只增一个计数）—— 只读路径第一次有了写动作（写失败不抛，照旧返回信封）；⚠️ **本版未把回收接进任何自动周期**：触发时机（周期调度 / 发版验收探针）由父会话决定。报告见 `reports/weak-model/task_1797157995728_13.md` |
| v1.51 | 2026-12-13 | **门禁失败归因：结构化失败摘要 + 偶发红自动复跑留证**（mission_1796730330096_11 P2 · 不新增工具、不改任何工具的入参与返回）：交付门禁（`createNodeTaskDeliveryReviewer`，落点 `src/app/services/task-delivery-node.ts`）的**每条失败验证记录**补两个可选字段 —— ① `failureSummary`：结构化失败归因，从**完整**命令输出提取（**不受 stdout / stderr 64KB 截断影响** —— 截断只作用于原样 stdout / stderr 字段）：jest 形态给 `failedSuites`（`FAIL` 行）/ `failedTests`（`✕` / `●` 用例行）/ `summaryLines`（`Tests`·`Test Suites` 汇总行），非 jest 命令退化成 `tailLines`（输出末 N 行）+ `stderrTailLines`（stderr 尾部 N 行），仍有归因可读；② `rerun`：偶发红复跑证据 —— 合同命令失败时**同环境自动复跑一次**（最多一次，绝不无限重试），**任务判定取第二次**（复跑绿 ⇒ 任务照常 completed，两次运行证据都留档；复跑仍红 ⇒ failed）。**内置空白检查（`git diff --check`）与写范围判定是确定性口径，不参与复跑**（`git diff --check` 复跑无意义）。审计文件（`<dataDir>/task-artifacts/<taskId>/**/delivery.json`）与结果信封的 `g2` / `postMortem` 段同步带上这两个字段 | ✅ 纯增量：不新增工具 / 不改工具面 / 不新增错误码 / 不改任务相位与状态机语义（failed 仍连带编组任务）；**通过的命令记录逐字未变**（只有失败记录才补字段）；⚠️ 行为变更：失败一次即自动复跑一次 ⇒ 单条失败命令的最坏墙钟时长由 1×timeout 变 2×timeout（复跑同样受既有 timeout 约束）；⚠️ 被复跑绿的任务，其结果信封顶层 `verification.exitCode` 仍按**首跑**取值（首跑红）—— 判定依据以交付审计里的 `rerun` 为准（信封投影归 `src/app/services/task-result-node.ts` 所有，不在本单写范围）。报告见 `reports/weak-model/task_1797152024697_5.md` |
| v1.50 | 2026-12-12 | **G2 补授权复验通道**（§2.44，task_1797083164388_6 R5 · 不新增工具）：`stratix_task_steer` 新增 `allowedPaths + reason` 分路，与 `instruction` 互斥；允许父会话对 `running`、所属编组 `awaiting_review` 或因 `write_scope_violation` 失败的交付增量增补 allowedPaths。新增 `supplementTaskAllowedPaths`（只增不删、归一去重）与 `TaskPathAuthorizationService`（任务 / SQLite / worktree 登记处同步、append-only 授权审计、原工作区 G2 复验）；公共与副驾 host 接 `authorizeTaskPaths` 端口；§3.1 / §4.2 同步 | ✅ 工具数量、名字、注册顺序与既有普通 steer 行为不变；任务相位词表零改动；不新增错误码或持久化表；**门禁不放宽**——清单外路径、forbiddenPaths、验证失败与证据不全仍 failed；复验不改任务相位或原失败历史。报告见 `reports/weak-model/task-1797083164388-6-g2-path-authorization.md` |
| v1.49 | 2026-12-12 | **规范与实现对账（不新增工具）**：§2.0 新增 57 件注册工具矩阵，由 `DEFAULT_MCP_TOOLS` 经 `buildToolRegistry` 生成并由 `registry.test.ts` 逐行钉住；为既有拉取结果三件补 §2.52 `stratix_task_result`、§2.53 `stratix_task_list`、§2.54 `stratix_task_wait`；§3.1 / §3.4 补三件只读映射，§4.2 补 `result` / `wait` 动词登记；§0.3 / §3.3 删除与 v1.48 相机四件冲突的旧“相机一律不暴露”口径；§2.45 通用叫停明确覆盖 `confirmed`，并声明既有 `internal_error` 异常面 | ✅ 工具数量、名字、注册顺序、inputSchema 与运行行为均未变；仅文档和文档一致性测试补齐；`stratix_mission_halt.errors` 补上其实际会抛出的既有 `internal_error`，不新增错误码 |
| v1.48 | 2026-12-12 | **新增工具七件**（§2.45–§2.51，mission_1796679285548_11 · **对等缺口补齐首批**：通用叫停 / 审批 / 相机四条）：`stratix_mission_halt`（§2.45 —— 任意**非终态**的编组任务 → `cancelled` 留终态墓碑，派 core 既有 `HudCommand.mission.cancel`；**新工具名**，`stratix_mission_cancel` 的「撤掉」语义与两条窄口**一字未改**）/ `stratix_task_approve`（§2.46）+ `stratix_task_reject`（§2.47 —— 派 core 既有 `HudCommand.task.approve` / `.reject`，`awaiting_approval → running` / `failed`）/ `stratix_camera_enter_overview`（§2.48）+ `stratix_camera_exit_overview`（§2.49）+ `stratix_camera_center`（§2.50）+ `stratix_camera_focus_unit`（§2.51 —— 派 core 既有 `camera.overview` / `.exit-overview` / `.center` / `unit.focus`，core 只转发同名 WorldEvent、世界层落位）。**新增域** `camera` 登记（§4.2）；**七个新动词** `halt` / `approve` / `reject` / `enter` / `exit` / `center` / `focus` 登记（§4.2）；对等账本 docs/COMMAND-PARITY.md 六条 GAP → COVERED（COVERED 20 → 26 / GAP 12 → 6）；`tools/list` 新增七件（五十件 → 五十七件），排序位 4.2 / 4.3 插在 `stratix_task_steer` 之后、9.2 插在 `stratix_mission_complete` 之后、30–30.3 追加在清单末尾（既有工具之间的相对次序不变）；**未新增错误码**（七件全部取自附录 A 既有码） | ✅ 纯增量：既有五十件工具的名字、参数、语义与缺省行为**均未变**；`stratix_mission_cancel` / `stratix_task_cancel` 的既有分支与回执**逐字未动**；任务相位词表（TaskStatus）与编组相位词表（MissionPhase）零改动 —— 叫停 / 批准 / 驳回都不新增状态词；**不新增持久化表**、**不新增状态机**（七件全部落到 core 既有 HudCommand）；⚠️ 相机四件的回执**不含镜头位姿**（core 不持有相机状态，`WorldState` 里没有相机字段）—— 落位由世界层执行，工具只报「命令已投递」；⚠️ 审批两件需要当前副本的**活跃 driver 身份**（`driver_not_active`），与 `stratix_task_assign` / `_cancel` / `_steer` 同一把尺；⚠️ 叫停**不停**挂载的角色任务（撤任务不等于撤活儿 —— 回执报出还没收尾的挂载任务）；⚠️ 本批**未**把七件开进副驾白名单（副驾工具面是另一项裁决，父会话待定） |
| v1.47 | 2026-12-12 | **core 任务契约字段增补**（§4.7 新增，task-214 · mission_1796651148231_8 · **不改任何工具的入参 / 返回形状**）：`CharacterTask` 增四个可选字段 —— `kind`（任务类型；**词表由项目类型包定义，core 绝不按 prompt 猜**；缺省归一 `general`）/ `approvedAt` / `cancelledAt`（批准 / 取消时刻，毫秒）/ `artifacts`（成果清单 `{files, summary}`，完成时另发一条 `task.artifacts` 事件）；新增 **append-only、按天分区**的 `task_timeline` 事件表（生命周期事件此前只走总线、落库查不到「这单中间发生过什么」）；表现层把 `failed` 与 `cancelled` 拆成两个布尔（**只动表现映射，任务域终态规则未改**）；`SoundId` 扩容三个（`approval` / `cancelled` / `artifact` —— 这三种拍此前是哑的） | ✅ 纯增量：既有工具的名字、入参、语义与返回投影**均未变**（新字段暂不进 MCP 投影 —— 加投影字段属另一次带版本号的变更）；任务状态词表（TaskStatus）零改动；新增字段全部**可选** —— 旧数据缺这些字段不炸、缺省即缺省；`character_tasks` 三列为纯加列（可空、无 DEFAULT），**不占 schema 版本号** |
| v1.46 | 2026-12-12 | **新增工具** `stratix_task_steer`（§2.44，mission_1797008960193_18 S3 · **运行中追加指令**）：给一条**正在跑**的任务追加一条新指令 —— 中止当前那一轮，按新指令再跑一轮；**任务相位全程仍是 `running`**（不新增状态词）。落点 = app 层 `TaskService.steerTask`（经宿主端口 `McpHost.steerTask`）—— 与 `stratix_task_cancel` 的受控停止同一纪律（中止当前轮 + 接一轮只有握着执行现场的 app 层执行环做得成，core 零 IO）。两种续接：**resume** = 同会话短指令（不重发原合同，原合同仍是交付依据）/ **restart** = 重发原合同 + 追加段 + 半成品尾部（上限 2000 字）；自循环任务拒收（fail-closed）。**新增错误码** `task_not_steerable`（附录 A；`TaskSteerOutcome` 的非受理分支五码统一并进它，失败信封带 `details`：`code` + `reason`）；**新增动词** `steer` 登记（§4.2）；**新增界面命令** `HudCommand.task.steer`（core 契约增补一行 —— runtime 转交给注入的 `TaskSteerPort`，未注入按未落地处理），并登记进对等账本 docs/COMMAND-PARITY.md（COVERED）；**副驾白名单全开**；`tools/list` 新增一件（四十九件 → 五十件），排序位 4.1 插在 `stratix_task_cancel` 之后（既有工具之间的相对次序不变） | ✅ 纯增量：既有四十九件工具的名字、参数、语义与缺省行为**均未变**；任务相位词表（TaskStatus）零改动 —— steer 不新增状态词；**不新增持久化表**（审计复用既有 `<dataDir>/task-artifacts/<taskId>/steer.jsonl`）；⚠️ 宿主没接 `steerTask` 端口时本工具如实报 `internal_error`（不假装追加成功）；⚠️ `resume` 依赖通道在运行中回报会话 id（claude-code 通道流式回报；openclaw 通道运行中只能走 restart）；codex / opencode 的续接**未实测**，本版不写「支持」 |
| v1.45 | 2026-12-11 | **HTTP 端点可选 Bearer token 门（§4.6 新增，A34 · 不新增工具、不改任何工具的入参与语义）**：`/mcp` 与 `/mcp/copilot` 两个挂载点支持可选传输层鉴权 —— 未配置 token = 门不存在（行为与未鉴权时代逐字一致）；配置了 = **全部**请求（不限方法）须带 `Authorization: Bearer <token>`，缺 / 错 / 非 Bearer 形状一律 **HTTP 401** + `WWW-Authenticate` + JSON-RPC error 帧（`id: null`，code **`-32000`**，`data.received_authorization` 只报 missing / malformed / bearer 形状、不回显凭据）；token 走 SecretRef 风格（显式入参 `GatewayServiceOptions.mcpAuthToken` 优先，环境变量 `STRATIX_MCP_TOKEN` 后备，systemd LoadCredential 导入的环境同样生效）；**两个豁免开关缺省全关**：tools/list 默认同样保护（豁免名单 `mcpAuthExemptMethods` / `STRATIX_MCP_AUTH_EXEMPT_METHODS` 须显式配，且只豁免单对象帧 —— 批量数组帧与畸形 body 不豁免）、回环豁免（`mcpAuthAllowLoopback` / `STRATIX_MCP_AUTH_ALLOW_LOOPBACK`）只豁"没带凭据"的回环请求、带了错凭据仍 401；比对走 SHA-256 + timingSafeEqual；§4.4 硬约束 1 补 401 例外口径 | ✅ 未配置 token 时端点行为与 v1.44 逐字一致（`createMcpHttpRouter` 第二参可选，缺省 = 无门；既有调用方零改动）；工具面 / `tools/list` / 错误码总表（附录 A 业务码）零改动 —— `-32000` 是传输层实现自定义区段码，不进附录 A；⚠️ **行为变更（仅限显式开启 token 的部署）**：没带 / 带错凭据的请求从"正常进协议层"变"HTTP 401"（worker 的 `Authorization: Bearer st_…` 头载体会被端点门拦 —— 这类部署的 worker 改带端点 token（scope guard 视为 legacy）或换入参 `scopeToken` 载体）；⚠️ 端点 token 不要用 `st_` 前缀（作用域令牌保留形状，撞形状必拒）。报告见 `reports/sac/A34-mcp-auth.md` |
| v1.44 | 2026-12-11 | **新增工具** `stratix_program_create` / `stratix_program_get` / `stratix_program_advance`（§2.41–§2.43，SAC W4 · **program 级 goal 编组**，目标治理 v2）：goal 挂在 **program** 层（爬山单位 = 目标版本），task 只挂 SPEC 合同 —— `character_tasks` 新列 `programId`（schema v22 纯加列，可空无 DEFAULT 存量行 NULL）+ 新实体 **programs 表**（id / goalText / goal_version / goal_phase / maxRounds / round / score_history / human_review / created_at / updated_at；DDL 同构两处：`StratixDatabase.migratePrograms` + DAO `ensureProgramsTable`）。聚合裁决 = `advanceProgramRound`（`src/core/goal/program-climb.ts` 纯状态机，优先序：全叶子 completed + 人审已过 `converged` → 全叶子 completed + 人审未过 **`blocked-human-review`**（phase 保持 climbing 等人审）→ 轮次触顶 / 无叶可爬且未收敛 `stalled` → `advance`）；聚合分 = `aggregateProgramScore`（有分叶子取平均，无信号 = 0 fail-closed；**分数不参与收敛判据**）。三件工具经宿主端口 `McpHost.programService` 直达 app 层 `createProgramService`；**泵接线**：program-service 自订阅总线 `task.completed` / `task.failed` / `task.cancelled`（叶子带 programId 且 program 在 climbing 时自动聚合推进，与 MCP 手动口同函数 —— 一轮只在一处记账）；**挂叶子不占工具位**：`attachTask` 是服务面 / 编组入口缝（合同工具面就三件）。**副驾白名单三件全开**；**新增错误码** `program_not_found` / `program_not_climbing` / `program_evidence_unreadable`（附录 A）；**新增域** `program` 登记（§4.2，动词 create / get / advance 全在受控表内，无新动词）；§3.1 写面清单、§3.4 只读 / 写面分界同步；`tools/list` 新增三件（四十六件 → 四十九件），排序位 29.97–29.99 追加在 goal 三件之后 | ✅ 纯增量：既有四十六件工具的名字、参数、语义与缺省行为均未变；schema 纯加列 + 新表（可空、无 DEFAULT，存量行 NULL，status CHECK 词表不动，不重建表；programs 表对缺表老库由迁移链补建）；任务相位词表（TaskStatus）零改动 —— program.goalPhase 复用 E15 的 GoalPhase 四值词表，是 program 自己的字段；E15 task 级 goal 零改动（叶子分数只读叶子的 goal 轨迹最新一行，不推进叶子）；`tools/list` 顺序在末尾追加（既有工具相对次序不变）；泵订阅是服务自带的（program 服务在组合根接线，不接 = 工具面如实报 internal_error）；⚠️ 轨迹文件新增目录 `<dataDir>/program-artifacts/<programId>/`（与 task-artifacts 平级，消费方按需读）。报告见 `reports/sac/W4-program-goals.md` |
| v1.43 | 2026-12-11 | **任务树扇出闸（SAC W1 · 不新增工具、不改任何工具的入参）**：`stratix_task_enqueue` 带 `missionId` 的入队新增扇出闸守门 —— 任务树深度（根 = 0，新节点深度 = 父深度 + 1）超上限或父任务名下活跃子任务（同 mission 的非终态任务，completed / failed / cancelled 不占额度但算深度）数超上限时拒绝入队，错误码 **`fanout_blocked`**（附录 A 新增；失败信封 `details` 带全 missionId / reason（depth \| fanout）/ limit / depth_of_parent / active_siblings）；上限缺省**深度 3 层 / 每层 8 个**（core/dispatch 的 `DEFAULT_FANOUT_LIMITS`，program → wave → task 三层），调度策略（A2）新增可选 `fanout` 段整体覆盖、`fanout.byPool` 逐池覆盖（`stratix_dispatch_policy_get` / `_set` 可读写）；判定算法只有 core/dispatch `fanout-gate.ts` 一份：MCP 工具层零副作用先拒（错误码 + D11 事件），core 入队分支（`enqueuePullTask`，上限读口经可选注入）复审兜底 —— 拦下的入队发副驾事件包，`CopilotEventKind` 新增 `fanout_blocked`，context 新增 `fanoutReason` / `fanoutLimit` / `fanoutParentId` 三个可选键 | ✅ 不新增工具、`tools/list` 逐字不变（`stratix_task_enqueue` 的入参 schema 零改动）；不带 `missionId` 的入队与既有策略文件（无 fanout 段的旧 `dispatch-policy.json`）行为逐字不变（fanout 段可选：写了必须写全两个上限值，byPool 键须引用已定义池）；⚠️ **行为变更**：带 `missionId` 的入队在超深 / 超每层并发时从「正常入队」变「`fanout_blocked` 拒绝」（缺省上限即生效 —— 没写 fanout 段也一样；要旧行为把两个上限调大即可）；⚠️ D11 事件 context 多三个可选键（按全量键读 context 的客户端要跟上）。报告见 `reports/sac/W1-fanout-gate.md` |
| v1.42 | 2026-12-11 | **会话衔接链判定（SAC E16 · 不新增工具、不改任何工具的入参与语义）**：唤醒票段补一行链判定说明 —— 派单前泵先跑 `resolveLink` 三分支（continue / reapproach / fresh），`continue` / `reapproach` 时会话归属由链决定、`fresh` 才进 E14 池级决策器；`STRATIX_SESSION_REUSE` 的语义升级为「池级 + 链级」完整口径且**缺省从 off 翻转为 on**（E14 段的「缺省 off」句随之改写；显式 `=0` 仍是全链路冷启动、spawn 形态与旧版逐字节一致）；链记录落 `character_tasks.link`（schema v21，一段可空 JSON，纯加列）；账本投影 trail 增链行（`link <linkId> state=<state> rounds=<n>[ session=<id>]`）。链模型见 [SAC-SESSION-LINKS.md](SAC-SESSION-LINKS.md) | ✅ 工具面零改动（名字 / 参数 / 语义 / 错误码 / `tools/list` 全不变）；schema 纯加列（可空、无 DEFAULT，存量行 NULL）；⚠️ **行为变更**：`STRATIX_SESSION_REUSE` 没设时从「不跑决策」变「跑池级 + 链级决策」（决策只影响日志与登记记账，spawn 形态不变；要旧行为显式 `=0`）。报告见 `reports/sac/E16-session-links.md` |
| v1.41 | 2026-12-10 | **新增工具** `stratix_goal_get` / `stratix_goal_propose` / `stratix_goal_advance`（§2.38–§2.40，SAC E15 · **goal 爬山循环**）：任务可以带一个目标（`character_tasks` 新列 `goal`，schema v20，一段可空 JSON —— TaskGoal：text / version / phase / maxRounds / round / bestScore / 可选 trailFile）而不是一次性 SPEC；worker 干一轮 → 门禁五条 + 评审 verdict 打分（`computeGoalScore`：门禁绿基座 60、红恒 0；approve +40；request_changes 按 blocker −25 / major −12 / minor −3 计负，下限 0）→ `advanceGoalRound` 状态机按分数裁决（严格更优才采纳改写 version+1；满分收敛 `converged`；轮次触顶如实 `stalled`；外部取消 `aborted`）。三件工具经宿主端口 `McpHost.goalService` 直达 app 层 `createGoalService`；**泵接线**：task-service 门禁管线出结果回调 `onGateOutcome`（绿等评审 / 红按 0）、review-service 裁决应用回调 `onVerdictApplied`、无裁决收场回调 `onRoundWithoutVerdict`、总线 `task.failed` 由 goal-service 自订阅按 0 推进 —— 一轮只在一处记账。**D11 事件衔接**：`CopilotEventKind` 追加 goal 四变体（`goal_accepted` / `goal_converged` / `goal_stalled` / `goal_aborted`，一轮事实 goalScore / goalRound / goalVersion 进 context），经 `GET /api/copilot-events` 出口可见（本版落地了该路由的挂载与共享存档实例，D11 §3 留给集成者的那一步）。**副驾白名单三件全开**（get 只读 / propose 只提案不采纳 / advance 推进 —— 主消费者是副驾）；**新增错误码** `goal_not_found` / `goal_not_climbing` / `goal_evidence_unreadable`（附录 A）；**新增动词** `propose` / `advance` 登记（§4.2）；§2.0 排序位、§3.1 写面清单、§3.4 只读 / 写面分界同步；`tools/list` 新增三件（四十三件 → 四十六件），排序位 29.94–29.96 插在 `stratix_review_submit` 之后；CLI 三命令 `stratix goal set / show / abort`（`scripts/stratix-goal.ts` + `src/app/services/goal-cli.ts`，直写 SQLite、网关重启后进泵视野） | ✅ 纯增量：既有四十三件工具的名字、参数、语义与缺省行为均未变；schema 纯加列（可空、无 DEFAULT，存量行 NULL，status CHECK 词表不动，不重建表）；任务相位词表（TaskStatus）零改动 —— goal.phase 是 goal 自己的字段（GOAL_PHASES 四值），取值域测试钉住两套词表零交集；`tools/list` 顺序在末尾追加（既有工具相对次序不变，客户端提示词缓存只需追加段）；泵钩子是可选注入（不给 = 行为与 v1.36 逐字一致）；⚠️ `GET /api/copilot-events` 从「未挂载」变「已挂载」（D11 留给集成者的挂载点，事件流仍是同一份 jsonl）；⚠️ goal 事件的 context 多三个可选键（`goalScore` / `goalRound` / `goalVersion`，按全量键读 context 的客户端要跟上）。报告见 `reports/sac/E15-goal-hillclimb.md` |
| v1.40 | 2026-12-10 | **作用域令牌入参载体补齐只读工具（SAC FIX5 · R3-03 半边收口；不新增工具、不改既有字段语义）**：白名单十件里尚未声明 `scopeToken` 入参的四件只读工具补上 —— `stratix_task_status`（§2.3）、`stratix_task_result`、`stratix_registry`（§2.8）、`stratix_capability_get`（§2.29），形状与 v1.33 的五件 worker 协议工具同一份（`st_…` 字符串，512 上限，头优先于入参）；§4.5 两种载体的名单句同步（v1.33–v1.39 的「其余工具不声明这个入参键」就此作废） | ✅ 不新增错误码 / 相位 / 工具；不带令牌的调用逐字不变（键不存在 = legacy 判定照旧）；⚠️ **行为变更**：带作用域令牌调这四件从 `invalid_arguments`（「参数 scopeToken 不是已知字段」）变为正常放行（守门按白名单 + 任务绑定判定）—— 真 worker 认领后「查状态」这一步不再被逼着摘令牌（R3-03 的病根）。报告见 `reports/sac/FIX5-r4-majors.md` |
| v1.39 | 2026-12-10 | **评审返修接上工作区合同改写（SAC FIX5 · R4-02；不新增工具、不改 inputSchema）**：`request_changes` 返修分支的工作区回收从「只归档、任务合同原样」补齐为与 C07 门禁返修同一份落点 —— 归档 attempt 与门禁侧同一口径（`pipeline?.attempts ?? 1`，此前评审侧硬编码 1，第 2 轮起归档目录 / 分支名会与门禁侧口径错位）；归档成功 ⇒ 被评审任务 `workspace` 合同改写（`baseRef` = 上一轮 `headCommit ?? baseCommit`、`branch` = 归档给出的新分支名），SPEC 附注末尾追加上一轮交付的去向（分支 / HEAD / 归档目录）；归档失败 / 登记处读不到 ⇒ 问题如实进「工作区回收有残留」日志（此前该分支不可达，`recycleProblems` 恒空）。真 git 反例：评审 request_changes 后按**改写后的合同**做下一轮认领的 `worktree add` 在原路径成功、起步带上一轮交付 | ✅ 不新增错误码 / 相位 / 工具；没有 retained 工作区登记的任务（无工作区 / 已回收）返修行为逐字不变；⚠️ **行为变更**：有 retained 工作区的被评审任务，评审返修后下一轮认领从上一轮 HEAD 接着干（修前合同还是旧分支名，`worktree add -b 旧分支` 撞归档 worktree ⇒ 认领失败）。报告见 `reports/sac/FIX5-r4-majors.md` |
| v1.38 | 2026-12-10 | **退出上报 fencing 必选（SAC FIX5 · R4-03，收口 R3-02 的半边；不新增工具、不改 inputSchema）**：app 层 `endPullTaskRound` 的 `claimEpoch` 从可选改为**必填**（不再有「不给 = 不做 fencing」的字面通道）；调度泵的进程退出上报（FIX4b · R3-02）从「裸报 `{taskId, outputTail}`」改为带票召回的认领 epoch —— 唤醒 adapter 的退出载荷新增 `wakeTicketSecret`（只作召回键，不进日志），泵端口新增 `recallConsumedWakeTicket`（组合根递 `taskService.recallConsumedWakeTicket`），按票消费时记下的 `consumedEpoch` 取 epoch 再调收尾；召不回（worker 没认领过就退出）⇒ 不代收尾、记日志跳过（任务下一拍自然重排）。错报（epoch 对不上 = 任务已被重新认领）按过期轮归档：`kept / stale_round` + 归档轨迹日志，不改任务状态（不误伤新 worker 的在办）。§2.34 回合结束句同步 | ✅ 不新增错误码 / 相位 / 工具；transport 结束路径（`runPullTaskRound`）本来就带起跑时的 epoch，行为不变；⚠️ **行为变更**：(a) 泵的退出上报从此必带 epoch —— 修前旧 worker 的迟到退出会把被重新认领后的新 worker 在办误收成 failed（R4-03 的病根）；(b) 没认领过就退出的 worker 不再触发收尾调用（此前裸调一次、靠裁决口回 kept 兜住）；(c) `endPullTaskRound` 对不传 `claimEpoch` 的调用方是类型级破坏（app 内部入口，非 MCP 面）。报告见 `reports/sac/FIX5-r4-majors.md` |
| v1.37 | 2026-12-10 | **回执唯一绑定（SAC FIX5 · R4-01；不新增工具、不改 inputSchema）**：`issueWakeTicket` 新增可选 `bindTaskId`（票绑定的任务），调度泵签票时带它 = 计划点名的那条首选任务；`stratix_task_claim` 按它校验回执 —— 票面绑定了任务而这次认领要回的是另一条在办任务的回执 ⇒ **新增错误码** `wake_receipt_mismatch`（附录 A，排在 `claim_epoch_mismatch` 之后 / `internal_error` 之前；认领没提交、票不消费、worker 不受罚）；等副驾（`needs_copilot`）的在办任务不再被绑定票的认领当作占位（与调度泵 R3-10 的并发位口径同一句、同一个常量）。泵侧每拍按票据日志对账：票被换成了绑定之外的任务 ⇒ 泵事件环新增 `task.wake_receipt_mismatch`（不进世界总线）+ 告警 + 撤票，绑定任务当拍重排。§2.32 唤醒票 / 幂等 / 错误表与 §2.0 映射表同步 | ✅ 既有行为未变的部分：没绑定 `bindTaskId` 的票（旧形状 / 手工签发）不校验绑定，幂等语义照旧；⚠️ **行为变更**：泵签的票从此带绑定，错配认领从「回旧任务回执」变为 `wake_receipt_mismatch`；带绑定票的认领在 worker 等副驾（`needs_copilot`）时能领到新任务（修前被旧任务回执顶掉，R4-01 的病根）。报告见 `reports/sac/FIX5-r4-majors.md` |
| v1.36 | 2026-12-10 | **新增工具** `stratix_review_submit`（§2.37，SAC C08 · **worker 协议的评审裁决面**）：交付门禁放行（`gates_passed`）后自动排一条 `kind=review` 评审任务（`requires: ['skill:review']`，`reviewOf` 带实现者的池与模型族线索 —— 调度按 FIX3 族排除跨模型评审：同族 worker 认领被拒、判不出实现者族就不排除）；评审 worker 用本工具交结构化裁决（`decision` + `findings` + `note`），持有校验复用 `adjudicatePullTaskHolder`，**不声明 `wakeTicket`**（票绑定实现者认领）；裁决暂存（有界 64），评审任务收尾交付时驱动被评审任务（`approve` → `review_passed`；`request_changes` → 返修：findings 并进 SPEC 附注、工作区回收重建、spec version +1、重新入队；裁决读不出 / 评审任务失败 → `needs_copilot`）。**新增动词** `review` 登记（§4.2）；§3.1 写面清单同步；`tools/list` 新增一件（四十二件 → 四十三件），排序位 29.93 插在 `stratix_task_question` 之后；副驾白名单不动（裁决是 worker 用的） | ✅ 纯增量：既有四十二件工具的名字、参数、语义与缺省行为均未变；交付门禁只追加一次入队调用（`gates_passed` 分支 fire-and-forget，入队失败不挡交付）；不新增错误码（`not_review_task` 归既有的 `invalid_arguments`，`task_not_held` / `claim_epoch_mismatch` 复用附录 A）；评审任务的调度排除读的是既有 `reviewOf` 字段（评审服务写、调度读，同一份字段）。⚠️ **行为变更**：交付过门禁的 pull 任务从此会自动派一条评审任务（此前停在 `gates_passed` 等副驾）；被评审任务 `review_passed` / 返修轮由评审裁决驱动。报告见 `reports/sac/C08-review.md` |
| v1.35 | 2026-12-10 | **作用域令牌成为结局三件的第三种身份载体**（SAC B05b · F-01 收尾）：`stratix_task_complete` / `_fail` / `_question` 在调用方既没带 `wakeTicket` 也没自报 `workerId`、只带 `scopeToken`（入参）时，工具层在守门之后用同一凭据口再验一次，取令牌绑定的 `workerId` / `epoch` 组持有校验的 holder —— 无头 worker 的完整闭环（claim 拿令牌 → 令牌报结局）不再需要保留票面或自报身份；调用方显式 `claimEpoch` 优先，缺省用令牌绑定的 epoch；三件工具 description 的边界句同步。**边界**：`Authorization` 头载体的结局调用工具层拿不到头，仍要 `wakeTicket` / `workerId`（行为不变）；带票 / 自报分支与次序全部不变 | ✅ 纯增量：带票 / 自报 workerId / 两种载体头与入参的既有调用路径逐字不变（令牌支路只在「三样都没有、只有 scopeToken」时才走）；不新增错误码（验不过回既有的 `invalid_arguments`）；回执 `identity` 标 `driver-fallback`（不细分）。⚠️ **行为变更**：此前「只有 scopeToken」的结局调用一律 `invalid_arguments` 拒（worker 拿令牌交付不了 —— F-01 / F-07 闭环缺口），v1.34 起放行且落入服务层同一把持有校验。报告见 `reports/sac/B05b-real-wake.md` |
| v1.35 | 2026-12-10 | **作用域令牌的第二种载体：工具入参 `scopeToken`**（SAC B05b · F-01；不新增工具、不新增错误码）：① 五件 worker 协议工具（`stratix_task_claim`（仅 `claim:false` 时带它）/ `_heartbeat` / `_complete` / `_fail` / `_question`）的 inputSchema 各新增**可选**入参 `scopeToken`（string，1–512 码点）—— 给没有头载体能力的 worker（泵经嵌入式 exec 起的无头进程，DESIGN §9.3）随每次调用携带令牌；② 中央 scope guard（§4.5）的 `resolveMcpPrincipal` 接受两种载体：`Authorization` 头（原有）或工具入参 `scopeToken`，**头优先于入参**，同一凭据校验口、同一白名单判定 —— 键存在就按令牌处理（写歪 / 类型不对 ⇒ malformed 拒，不退回 legacy）；其余工具不声明这个键，仍可用头载体；③ `stratix_task_claim` 的 description 同步说明两种载体（§2.32 / §4.5 同步） | ✅ 纯增量：**两种载体都没有 `st_` 令牌的调用（legacy principal）行为逐字不变**（`scopeToken` 键不存在 ⇒ 判定路径与 v1.32 之前一致）；既有工具的名字 / 次序 / required / 语义均未变（只加了可选属性）；不新增错误码（越界 / 无效令牌仍回既有的 `task_scope_violation`）。⚠️ **行为变更**：带 `st_` 令牌入参的调用从此落进作用域约束（此前带票 worker 没有任何途径让 guard 约束到它 —— 全部按 legacy 全权放行；v1.33 起 五件 worker 协议工具上带令牌入参的越界调用被拒）；⚠️ stdio 宿主上带令牌入参且本进程没接凭据校验口时按 `unverifiable` 拒（与头载体同一口径）。报告见 `reports/sac/B05b-real-wake.md` |
| v1.33 | 2026-12-10 | **wave-a 复评收修（FIX3）· 策略池新增可选字段 `wakeIntervalMs`（A2-5 字面闭环）**（REVIEW2 A2-5；不新增工具、不改 inputSchema 的结构）：`stratix_dispatch_policy_set` 的策略 `pools.*` 结构新增**可选**字段 `wakeIntervalMs`（正的有限数，毫秒）—— 这个池两次唤醒之间的最小间隔，调度泵逐池取值，**不写 = 回落泵的全局可调项**（`tuning.poolWakeIntervalMs`，服务按节拍填）。落点：`src/core/dispatch-policy`（types 加可选字段 / internal 的池字段清单末尾追加 `wakeIntervalMs` / validate 按可选正数校验，落盘键序 modelFamilies → concurrency → wakeIntervalMs）与 `src/core/dispatch/pump.ts`（新 `poolWakeIntervalMsOf`：池写了用池的、没写回落全局；节流的两处取值都改走它）；§2.26 示例、§2.27 数字规则同步 | ⚠️ **行为变更**：此前提交带 `pools.*.wakeIntervalMs` 的策略被 `dispatch_policy_invalid` 拒（那一层只认 modelFamilies / concurrency），现在合法并生效 —— 逐池唤醒节流从此可配；没写该字段的池校验与派活行为逐字不变（既有策略文件零改动兼容）。不新增错误码 / 相位 / 持久化面。报告见 `reports/sac/FIX3-wave-a.md` |
| v1.32 | 2026-12-10 | **wave-a 复评收修（FIX2）· 寿命同寿 + fencing 必选 + 回合执行环**（REVIEW2 F-02 / F-23 / F-04 / F-05；不新增工具、不改 inputSchema 的结构）：① 作用域令牌有效期从「= 租约时长」改为「= 租约时长 + 5 分钟余量」，`stratix_task_heartbeat` 续租成功时同步续令牌（凭据服务新增续期口 `extendTaskClaimCredential`，只延不缩；§2.33 / §4.5）；② 调度泵签发的唤醒票有效期从票台缺省 10 分钟改为「首个租约 + 10 分钟」= 25 分钟（`PUMP_WAKE_TICKET_TTL_MS`；票台自己的缺省值不变）；③ 换过任务的票过期后进票台留档（有上限 512 条），`stratix_task_complete` / `_fail` / `_question` 带它报结局不再因票过期回 `wake_ticket_invalid`（§2.34–§2.36）—— 认领入口（`stratix_task_claim`）的票过期语义不变；④ **fencing 必选**（F-04）：结局三件在任务的认领记录带 `claimEpoch` 时**必须比对 epoch**，epoch 取自入参 / 唤醒票 / 作用域令牌任一处 —— 带作用域令牌调用而入参没带 `claimEpoch` 时，`tools/call` 入口自动补入令牌绑定的 epoch（§4.5 `applyTaskScopeDefaults`）；三处一处都没给到 ⇒ `claim_epoch_mismatch`（§2.34–§2.36，工具的 `claimEpoch` 描述文字同步改口）；⑤ **回合执行环**（F-05）：app 层 `task-service` 新增 `runPullTaskRound`（不是 MCP 工具）—— 给认领持有中的 pull 任务跑一轮 worker transport，transport 一结束就调 `endPullTaskRound`，「回合结束不算交付」从此有调用方（§2.34）；⑥ **阻塞提问超时**（F-03）：停在 `needs_copilot` 的拉取式任务自提问起超过 `questionTimeoutMs`（缺省 4 小时、服务级可配）没人回答 ⇒ 租约巡检按失败收（§2.36；不是 MCP 工具，`reasonCode` 枚举不变）；⑦ **调度策略 get / set 补活跃 driver 判定**（A2-2，§2.26 / §2.27）：两件都先过与 `stratix_task_assign` 同一个判定函数（`authorizeDriver`），不是活跃驱动者 ⇒ `driver_not_active`（不可重试；预览与落盘都要过）—— 收修前两个端点都能不经鉴权改策略 | ✅ 既有工具的名字 / 次序 / inputSchema 结构**均未变**（`claimEpoch` 的描述文字改口）；不新增错误码 / 相位 / 持久化面。⚠️ **行为变更**：(a) 令牌比租约晚 5 分钟过期（此前同时过期）；(b) 泵签的票 25 分钟内仍占并发位（此前 10 分钟）；(c) 结局工具对「已过期但换过任务」的票从 `wake_ticket_invalid` 改为照常受理，且不带 `claimEpoch` 时以票换来的那次认领的 epoch 做 fencing（epoch 对不上 ⇒ `claim_epoch_mismatch`）；(d) 不带 `claimEpoch`、也不带票 / 作用域令牌的结局调用，对带认领 epoch 的任务从「只按 worker id 判」改为 `claim_epoch_mismatch`（legacy 调用方要带 `claimEpoch` 或唤醒票）；(e) 阻塞提问挂起不再无限期：4 小时（缺省）没人回答 ⇒ 任务 `failed`（`question_timeout`），此后旧 worker 的续租 / 结局回 `task_not_held` / `not-claimable`；(f) `stratix_dispatch_policy_get` / `_set` 从「不问调用方是谁」改为要过活跃 driver 判定：外部 agent 得先 `stratix_driver_claim` 接管自己的 driver 才能读 / 改策略，项目被外部 agent 接管时内置副驾（`ui-copilot` 端点）连读也被拒（与它入队时的待遇一致；此前不鉴权）。报告见 `reports/sac/FIX2-wave-a-r1.md` |
| v1.31 | 2026-12-10 | **wave-a 评审收修（FIX r1）**（不新增工具）：① **作用域令牌接上签发点**（§2.32 / §4.5；评审 A3-1）——`stratix_task_claim` 认领成功处签发 `st_…`，回执的 `scopeToken` 从恒 `null` 改为真令牌（与这次认领的租约同寿；同一张票重放回同一枚；签不出来 ⇒ 认领按失败收尾）；② **中央 scope guard 的前缀判定改大小写不敏感**（§4.5；评审 A3-2，blocker）——`ST_` / `St_` / `sT_` 开头的凭据同样当作用域令牌处理（校验不过就拒，不退回 legacy） ；③ **入队查词表**（§2.28 / §2.31；评审 A0-1 / A0-2 / INT-1）——组合根挂上 `labelValidator` 与 `countLabelReferences`：`stratix_task_enqueue` 的 kind / requires / excludes 不在受控词表 ⇒ `unknown_label`（带 `details.unknown`；形状不对仍是 `invalid_arguments`）；`stratix_label_define` 的 remove 真查任务（任何相位的任务单：kind / requires / excludes）与画像的引用；④ **副驾端点补齐**（评审 A0-3）——白名单加 `stratix_dispatch_policy_get` / `_set` / `stratix_label_define` / `stratix_capability_get` / `stratix_worker_profile_set`，副驾 host 挂上调度策略 / 词表 / 能力登记表三个存储；⑤ **池语义统一**（§2.27 / §2.30；评审 A2-3 / A2-4）—— 池的唯一权威是调度策略 `pools` 的键名，池名只认 `^[a-z][a-z0-9-]{0,39}$`（不合规范的池名 ⇒ `dispatch_policy_invalid`）；`stratix_worker_profile_set` 的 `patch.pool` 必须逐字命中它，对不上 ⇒ 新码 `unknown_pool`（带 `details.pool`，不落盘；新码在错误码目录里紧随 `capability_not_found`，排在 `internal_error` 之前）；⑥ **档位判定只剩一份实现**（§2.27；评审 A2-6）—— `tierFloor` 的缺省表由 A0 的 `tierCovers` 生成（取值不变），不再另抄一份规则；⑦ **inputSchema 与实现一致**（§2.30；评审 A0-5）—— `stratix_worker_profile_set` 的 `competence.*` 的 `enum` 补上 `null`（此前不含，与描述承诺的「null = 这个族回到 unknown」自相矛盾）；schema 门的 `enum` 对 `null` 不再网开一面（enum 含 `null` 才收），错误文案把 `null` 列为合法取值；`tool-contract` 新增契约自洽检查（type 含 `null` ⇔ enum 含 `null`） | ⚠️ **行为变化落在四处**：`stratix_task_claim` 成功回执的 `scopeToken`（此前恒 `null`）；`stratix_task_enqueue` 对词表外标签从放行改为 `unknown_label`（此前只查形状），`stratix_label_define` 的 remove 对仍有任务 / 画像引用的标签从放行改为拒（此前恒回 0）；`stratix_worker_profile_set` 对策略里没有的池从放行改为 `unknown_pool`、`stratix_dispatch_policy_set` 对不合池名规范的池名（大写 / 下划线 / 点 / 数字开头 / 41–64 位）从落盘改为 `dispatch_policy_invalid`（此前只查宽规范）。**不带 `st_` 凭据的调用（legacy principal）在其余工具上行为不变**；`st_` 前缀大小写变体自此不再有「legacy」这一条去路（此前也没有任何客户端依赖它）。不新增状态机 / 相位 / 持久化面。报告见 `reports/sac/FIX-wave-a-r1.md` |
| v1.30 | 2026-12-10 | **新增工具** `stratix_task_complete` / `stratix_task_fail` / `stratix_task_question`（§2.34–§2.36，**worker 协议**：显式交付 / 显式失败（原因码 `spec_unclear` / `cannot_reproduce` / `out_of_scope_blocked` / `environment` / `other`）/ 提问（阻塞的进「需要你」）；三件都收可选入参 `claimEpoch`（取认领回执里的那个，与当前认领对不上 ⇒ `claim_epoch_mismatch`：挡住同一个 worker 重新认领后旧回合晚到的结局））。**落点**：三件都经宿主端口直达 app 层 `task-service` 的 `completePullTask` / `failPullTask` / `askPullTaskQuestion`（持有校验 = 纯函数 `core/task/worker-result.ts` 的 `adjudicatePullTaskHolder`，读-判-写在一个同步段里），交付 / 失败走 core 既有的 `completeTask` / `failTask`，提问不改相位。**回合结束不算交付**（不是 MCP 工具）：`source = pull` 的任务 transport 结束时没有显式 complete / fail ⇒ app 层 `endPullTaskRound` 收尾成 `failed`、原因 `worker_exited_without_result`、`pipeline.attempts + 1`；push 任务不受影响。**core 契约只增**：`TaskPipeline` 加可选的 `commit` 与 `question`（走既有的 `task_meta` 列，**不加列、不改 DDL**）；`needs_you` 追加第六路 `task_question`（`stratix_copilot_status` 的 `needs_you.counts` 多一个键，窗口保底表同步）。**新增错误码** `task_not_held` / `claim_epoch_mismatch`（附录 A）；**新增动词** `fail` / `question` 登记（§4.2）；§2.0 错误码映射、§3.1 写面清单、§3.2 状态机约束同步；`tools/list` 新增三件（三十九件 → 四十二件），排序位 29.9 / 29.91 / 29.92 插在 `stratix_task_heartbeat` 之后（既有工具之间的相对次序不变）；副驾白名单不动（三件都是 worker 用的） | ✅ 纯增量：既有三十九件工具的名字、参数、语义与缺省行为**均未变**；**不新增命令、不新增相位、不加列**；⚠️ `needs_you.counts` 多一个键 `task_question`（按全量键读 `counts` 的客户端要跟上）；⚠️ 失败信封带 `details` 的码新增两码（见附录 A）；⚠️ 回合结束的收尾入口 `endPullTaskRound` 由**发起 pull 回合的切片**在 transport 结束处调用（本版仓库里还没有发起方）；⚠️ 回答提问（steer）、返修轮重排、评审不在本版；⚠️ 阻塞提问挂起（`pipeline.stage = needs_copilot`）的拉取式任务**不计租约**（§2.33 的例外：巡检不标过期，认领与 `claimEpoch` 保持有效） |
| v1.29 | 2026-12-10 | **新增工具** `stratix_task_enqueue` / `stratix_task_claim` / `stratix_task_heartbeat`（§2.31–§2.33，**拉取式任务面**：把带 SPEC 的活放进待领池 / worker 原子认领一步拿到 SPEC + 交付合同 + 隔离工作区 / 给认领持有中的任务续租）。**落点**：入队 = 既有 `HudCommand.task.assign` 加 `source: 'pull'`，走 core task manager 的入队分支（不找承接人、发 `task.enqueued`，角色队列的泵不出队）；认领与续租经宿主端口直达 app 层 `task-service` 与 core 的 `claimTask` / `renewTaskLease`（读-判-写与同步落库在一个同步段里，无 `await` 让出点）。**core 契约只增**：`task.assign` 的一组可选拉取式字段、两条事件 `task.enqueued` / `task.claimed`、任务字段 `source` / `spec` / `labels` / `family` / `difficulty` / `needs` / `risk` / `priority` / `poolHint` / `claim` / `pipeline` 与三个状态机动作 `claim` / `renewLease` / `expireLease`；**新增动词** `enqueue` / `heartbeat` 登记（§4.2）；**新增错误码** `wake_ticket_invalid` / `claim_conflict` / `task_not_claimable` / `no_claimable_task`（附录 A）；§2.0 错误码映射、§3.1 投影表、§3.2 状态机约束、§3.4 写面清单同步；`tools/list` 新增三件（三十六件 → 三十九件），排序位 29.6–29.8 插在 `worker_profile_set` 之后（既有工具之间的相对次序不变）；副驾白名单只加 `stratix_task_enqueue`（副驾只入队，认领与续租不开给副驾） | ✅ 纯增量：既有三十六件工具的名字、参数、语义与缺省行为**均未变**；**不新增命令、不新增相位**（认领走既有的 `queued → running`；租约过期只标认领记录、相位不变）；⚠️ **新增持久化列**：`character_tasks` 增 `source` / `priority` / `task_meta` 三列（schema v18 → v19；纯加列，存量行不迁，读出按派单式归一）；⚠️ 唤醒票与软预留**只在内存**（进程重启即清空，落盘后置）；⚠️ 失败信封带 `details` 的码新增三码（见附录 A）；拉取式任务的终态收尾（回流 / exp / 编组任务回报）本版未接 |
| v1.28 | 2026-12-10 | **新增工具** `stratix_label_define` / `stratix_capability_get` / `stratix_worker_profile_set`（§2.28–§2.30，调度代码化 A0 —— **标签词表 + 能力登记表**：`stratix_label_define` 维护受控标签词表 `<dataDir>/label-vocabulary.json`（加 / 移除 / 列；起始词表 21 个，四类命名空间 `kind` / `lang` / `domain` / `skill`）；`stratix_capability_get` 读能力登记表 `<dataDir>/capability-registry.json`（一个「通道 + 模型」能做什么：能力档 / 模态 / 标签 / 池 / 并发 / 提示词模板；不带 key 列摘要、带 key 读全文）；`stratix_worker_profile_set` 按 key 写画像的**声明部分**（key 在就合并、不在就新建；`labels` 必须在词表内；证据只由评测写入、patch 里没有入口）。新开域 `label` / `capability` / `worker` 与动词 `define` / `set`；新增错误码 `unknown_label` / `capability_not_found`） | ✅ 纯增量：既有三十三件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 新增三件（三十三件 → 三十六件），排在清单末尾（排序位 29.3 / 29.4 / 29.5；既有工具之间的相对次序不变）；⚠️ 新增**两个**文件型持久化面（`label-vocabulary.json` / `capability-registry.json`，service 进程独占写，同目录临时文件 + rename 原子替换，不进 WorldState / SQLite）；不新增状态机、不新增任务相位（两件写工具与 §2.24 / §2.25 同类：不走状态机，守门是内容守门，§3.4）；⚠️ 失败信封带 `details` 的地方从一处变四处（附录 A：`unknown_label` / `capability_not_found` / 移除被引用标签时的 `invalid_arguments`）；⚠️ `stratix_label_define` 带 `action` 枚举（切片合同点名的形状，与附录 C「无万能枚举参数」不一致，见 §2.28）；⚠️ 标签引用计数端口本版未接（恒回 0 ⇒ 词表内标签均可移除，见 §2.28）。报告见 `reports/sac/A0-labels-capability.md` |
| v1.27 | 2026-12-10 | **新增工具** `stratix_dispatch_policy_get` / `stratix_dispatch_policy_set`（§2.26 / §2.27，**调度策略面**：读当前生效的策略 / 整份替换 —— 不带 `confirm` 只校验并回 diff（回执标 `policy_preview`，零写入），带 `confirm` 才落盘并往只追加的审计账本追加一行 `{ at, actor, reason, diff }`（回执标 `policy_applied`）；新开域 `dispatch_policy` 与动词 `set` 登记；新增错误码 `dispatch_policy_invalid`（策略内容不合规，文案逐字段，`retryable:false`、不带 `details`）；落点是新的 app 层 `DispatchPolicyService`（`<dataDir>/dispatch-policy.json`），校验是 core 的纯模块 `src/core/dispatch-policy`（`validatePolicy` / `diffPolicy` / `defaultPolicy`）；坏文件降级为缺省策略并告警，回执带 `source` / `problem` 说明来路） | ✅ 纯增量：既有三十一件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 新增两件（三十一件 → 三十三件），排在清单末尾（排序位 29.1 / 29.2；既有工具之间的相对次序不变）；⚠️ 新增**一个**文件型配置面（`<dataDir>/dispatch-policy.json` 与只追加的审计账本 `<dataDir>/dispatch-policy-audit.jsonl`，service 进程独占写，不进 WorldState / SQLite；整个部署共用，不按项目实例隔离）；不新增状态机 / 相位；**不接调度泵** —— 策略由后续切片消费，本版落盘的策略不改变任何派活行为、不动任务记录；鉴权同配置类工具的现行做法（不另设鉴权，§2.27）。报告见 `reports/sac/A2-dispatch-policy.md` |
| v1.26 | 2026-12-09 | **作用域令牌 + 中央 scope guard**（SAC A3 · DESIGN §10；§4.5 新增小节；附录 A 新增错误码 `task_scope_violation`）：worker 会话只能操作它认领的那一个任务 —— ① 新增凭据 `src/app/services/task-claim-credential.ts`（`issueTaskClaimCredential` / `verifyTaskClaimCredential` / `revokeTaskClaimCredential`；令牌 `st_<id>.<secret>` 明文只返回一次，落盘 `<dataDir>/task-claim-credentials.json` 只存 sha256(token)，过期与吊销都判无效，坏文件降级为空）；② MCP 的 `tools/call` 入口（`server.ts`，HTTP 与 stdio 共用的唯一分发点）加**中央 scope guard**（`src/stratix-gateway/mcp/scope-guard.ts`）：`Authorization: Bearer st_…` 校验通过时只许白名单十件工具、`taskId` / `taskId` 必须等于令牌绑定的任务，其余一律 `task_scope_violation`（`retryable:false`，文案说清哪一条不满足）；令牌无效（过期 / 吊销 / 没签发过 / 校验不了）同样拒、**不退回 legacy**；③ HTTP 传输把 `Authorization` 头原文经 `McpCallContext` 交给协议层（`McpServer.handlePayload` / `handleLine` 新增可选第二参数）；④ `McpHost` 新增可选端口 `taskClaimCredentials`（`createCoreMcpHost` 透传）；⑤ 组合根 `src/stratix-gateway/index.ts` 给公共端点与副驾端点各挂同一个凭据实例（`createNodeTaskClaimCredentialService({ dataDir })`）。认领处签发（`stratix_task_claim` 回执的 `scopeToken`）由后续切片接 | ✅ 既有三十一件工具的名字 / 次序 / inputSchema **均未变**；**不带 `st_` 凭据的调用（legacy principal）行为逐字不变** —— stdio 恒为 legacy，`initialize` / `ping` / `tools/list` 不受影响。⚠️ 新错误码只在带 `st_` 作用域令牌的调用上出现（此前没有任何调用带这种凭据）；⚠️ `st_` 前缀自此保留给作用域令牌；⚠️ 作用域令牌不是网络边界（不带令牌的调用仍是 legacy 全权，见 §4.5 末段）；不新增状态机 / 相位；新增一个文件型持久化面（`task-claim-credentials.json`，service 进程独占写、只存哈希）；组合根已接（公共端点与副驾端点同一个凭据实例），没接凭据口的宿主（stdio bin）上带 `st_` 令牌的调用一律按「校验不了」拒。报告见 `reports/sac/A3-scope-token.md` |
| v1.25 | 2026-12-09 | **「需要你」收件箱窗口按类别保底**（mission_1796779051391_1 S2.5 / task_1796780416387_8；纯读投影 —— 只改 `core/needs-you` 的 `buildNeedsYouSummary` 里 `items` 的窗口取舍，`NeedsYouSummary` 的字段形状不变）：**真机起因** —— S2 上线后的真机读数（专用实例 `6bf50086`）里 `needs_you.counts.mission_confirm = 74`，而 `items` 的 20 条**全是** `mission_confirm`（最久约 44.5 小时）：`items` 此前按「等待时长降序、不知道等了多久的排最后」排完直接截前 20 条，新进的 `task_approval` / `requirement_gate` 等得短、排在第 75 位之后，永远进不了 `items`。**新规则**：全局顺序不变（按已等待时长降序、不知道等了多久的排最后，组内按 id 字典序）；在排好序的清单上逐条取 —— 已取总数不到总上限且该类已取条数不到该类上限才取；**每类上限** `mission_confirm` 8 / `atlas_block` 4 / 其余三类（`task_approval` / `requirement_gate` / `eval_loop`）不设；**总上限 20**；**不回填**（某类没用完的名额不给别的类 —— 某类只有它自己时，列最久的 8 条 + `counts` 已够）；`counts` 与 `oldestWaitingMs` 仍按全量（去重后、取舍前）算。常量 `NEEDS_YOU_MAX_ITEMS` / `NEEDS_YOU_WINDOW_BY_KIND` 自 `src/core/needs-you` 出口导出；`stratix_copilot_status` 的 description 同步改口 | ✅ `needs_you` 的**字段形状不变**（`items[]` 每条的字段、`counts`、`oldestWaitingMs`、`generatedAt`、`sources` 均未动）；**不新增错误码**、不新增状态机 / 持久化面；既有三十一件工具的名字 / 次序 / inputSchema **均未变**（只有 `stratix_copilot_status` 的 description 变长）。⚠️ **行为变更**：同一条数据下 `needs_you.items` 的条数与内容会变 —— 原先 20 条全是 `mission_confirm`，现在 `mission_confirm` 最多 8 条、`atlas_block` 最多 4 条，腾出的名额给等得短的 `task_approval` / `requirement_gate` 等；`counts` 与 `oldestWaitingMs` 不变。报告见 `reports/weak-model/needs_you_inbox_s2p5_window_fair_share.md` |
| v1.24 | 2026-12-09 | **「需要你」收件箱接进副驾摘要 + 需求门按实例过滤**（mission_1796770596007_7 S2；纯读投影 —— 不改相位、不发命令，核心形状与排序在 `src/core/needs-you/`）：**`stratix_copilot_status` 的 data 末尾新增 `needs_you`** —— 在等人的事项清单，五路（`task_approval` 任务待批准 / `mission_confirm` 编组待确认 / `requirement_gate` 需求门没过 / `eval_loop` 自循环等副驾或等人 / `atlas_block` Atlas 段被挡）合成一份：`items[]`（每条 `id = <kind>:<实体 id>` / `kind` / `blockedKind`（`approval` / `question` / `decision`）/ `title` / `since` / `waitingMs` / `ageUnknown` / `action { tool, args }` / `detail`；按已等待时长降序、不知道等了多久的排最后，最多 20 条）、`counts`（按 kind 计**全量**，五个键恒在）、`oldestWaitingMs`、`generatedAt`、`sources`（四路数据源逐路如实报：`world_state` 恒 `available`；`requirement_gates` 为 `available` / `not_available`；`eval_loops` 为 `available` / `not_available`（本进程没有自循环读口）/ `unavailable`（读抛错不吞）；`atlas_segments` 恒 `not_available` —— Atlas 段没有列出端口（`AtlasMcpHost` 只有按 requestId 的 `dispatchStatus`），本路恒为空，不表示没有被挡的段）。**时间口径**：`since` 只取实体上已有的时间戳，没有就 `ageUnknown: true`，不编造 —— 任务没有「进入待批准」的时间戳，`task_approval` 一律 `ageUnknown`；`mission_confirm` 取 `createdAt`；`requirement_gate` 取 `updatedAt ?? registeredAt`；`eval_loop` 的 `needs_driver` 取 `driverAction.requestedAt`（最近一次发出副驾确认请求的时刻），其余取 `updatedAt`。**`requirement_gates` 段改为按实例过滤**：归属 = 门登记时记的副本，没记取所属任务的副本，都没有按默认沙盒口径；先副本、后终态 / 已删除；available 时新增 `omitted_other_instance`（属于别的副本的门数，0 也如实给），`omitted_terminal` 只数终态 / 已删除，`count + omitted_terminal + omitted_other_instance = listOpen().length`；`needs_you` 的需求门一路与它共用同一个过滤。`needs_driver` 的确认本身走 service 的 HTTP 口 `POST /api/tasks/<taskId>/evaluation/confirmation`（MCP 面没有对应工具，`action` 只指向 `stratix_driver_claim` 先认领）。告警类（命令被拒、`driver_not_active`、熔断 open）不是待办、不进 `needs_you` | ✅ 既有三十一件工具的名字 / 次序 / inputSchema **均未变**（只有 `stratix_copilot_status` 的 description 变长）；data **只增不改**（末尾新增 `needs_you`；`requirement_gates` 在 available 时新增 `omitted_other_instance`）。⚠️ **行为变更**：`requirement_gates.open[]` 此前是全局未通过清单，现在只列本实例的（别的副本的门记入 `omitted_other_instance`）。⚠️ `needs_you.sources` 里 `not_available` / `unavailable` 的那一路不计入 `items`，它在 `counts` 里是 0 不表示没有。**不新增错误码**；不新增状态机 / 持久化面（`evalLoops` 是 `McpHost` 上的进程内可选只读端口，不落盘）；`action` 只是处理它的工具名与参数，由调用方另行发起、仍受同一套状态机守门（`task.approve` / `task.reject` 在 MCP 侧没有对应工具，是既有缺口）。报告见 `reports/weak-model/needs_you_inbox_s2_copilot_status.md` |
| v1.23 | 2026-12-09 | **拆解子任务缺省继承父任务 units + 已拆解的父任务不进就绪队列**（mission_1796651361123_12 / task_1796772010500_5）：`stratix_mission_decompose`（§2.21）的 `children[i].units` **不传**时不再落 `draft`，而是继承父任务的 units 并落 `pending`（与 `priority` / `instanceId` 的缺省继承同一口径；父任务没有可指派的单位时仍是 `draft` 并播报 info 通知）；显式 `units: []` 仍是待指派草稿（`draft`）。继承来的名单同样按既有口径对账（不存在的单位 id 剔除、`dropped_units` 报数）；回执里每个子任务的 `unitIds` / `phase` 如实带出（字段名与形状未变）。拆解后父任务名单上的单位仍挂在父任务名下（`unit.missionId` 指向父任务，不被子任务抢走）。`stratix_mission_ready` 不再列出带 `decomposition` 记录的父任务，`stratix_copilot_status` 的 ready 段同口径（§3.2）。报告见 `reports/weak-model/mission_decompose_inherit_units.md` | ⚠️ **缺省行为变更（inputSchema 零变更）**：此前不带 `units` 的拆解落 `draft`（而 MCP 面没有给 `draft` 指派单位的工具，拆完开不了工），现在落 `pending` —— 想要先拆后点的调用方显式传 `units: []`。既有三十一件工具的名字、次序、inputSchema 形状**均未变**（只有 decompose 的 `units` 与 `stratix_mission_ready` 的 description 文案更新）；**不新增错误码**；不新增状态机 / 持久化面（相位词与状态机迁移规则未动：子任务相位仍由 `createMission` 的「名单非空 = pending」判据决定）；`stratix_mission_status` 对已拆解父任务的读数不变。⚠️ 已拆解的父任务**不会**在最后一个子任务 done 时自动关单，仍须人工收尾（§3.2） |
| v1.22 | 2026-12-09 | **在档但被换出活跃副本 ⇒ 自解释错误码 + 名册带活跃副本 + 副本切换日志**（mission_1796650494948_11 R2；根因见 reports/weak-model/mission_unknown_character_root_cause.md）：世界态跟着界面进入的副本走 —— 有客户端进了别的副本 / 退到大厅后，`state.characters` 被整份替换，本副本的角色对只认 store 的角色守门就是 `unknown_character`（2026-12-07 事故）。本轮**不修**这件事、**不放宽守门**，只做三件事：① **新增错误码 `character_not_in_active_instance`**（附录 A）：`stratix_task_assign` / `stratix_chat_send` 的角色守门经宿主新端口 `findCharacterRecord`（store 里没有 ⇒ characters 表）把「在档但被换出」与「不存在」分开报 —— 两处都没有仍回 `unknown_character`（文案逐字不变）；新码 `retryable:false`，失败信封的 `error` 在四元组之外**首次带结构化 `details`**（`characterId` / `character_instance` / `active_instance`；仅此一码）；宿主没接该端口（stdio 等）时行为逐字不变；② **`stratix_registry` 的 data 新增 `active_instance_id`**（当前活跃副本；大厅态 `null`）—— 名册只列活跃副本世界态里的角色，说清它是哪个副本的名册；③ service 进程在 `activeInstanceId` 每变一次时经 logger 打一行 `[service] 副本切换：<from> → <to>；角色 a → b，在办任务 c → d`（事后不必再靠 HTTP 读请求的形状去猜）。**错误码目录已同步**（R3）：附录 A 的代码侧镜像 `MCP_ERROR_CATALOG`（`src/stratix-gateway/mcp/envelope.ts`，穷举）与 `McpErrorCode` 联合都加了这一支 —— 不带文案的 `fail(code)` 取得到默认值，不再靠 `mcp/tools/common.ts` 单点断言类型；结构化 `details` 自 v1.22 起是失败信封的**一等字段**（`McpToolError` / `fail` 的可选项，没给 `details` 的失败信封逐字节不变）；hint 的事实口径修正为「重启服务（开机会从快照与库整份恢复名册）」 | ✅ 既有工具的名字与次序**均未变**；输入 schema 零变更；`stratix_registry` 只**加**一个字段（既有字段与次序不变）；不新增状态机 / 持久化面；core / app 写路径零改动；⚠️ `stratix_task_assign` / `stratix_chat_send` 对「在档但被换出活跃副本」的角色从回 `unknown_character` 改回 `character_not_in_active_instance`（**仍是拒绝**，只是码与文案变了 —— 只认 `unknown_character` 的调用方需要补认这一码）；宿主没接 `findCharacterRecord` 时逐字不变 |
| v1.21 | 2026-12-08 | **需求门放弃出口 + 副驾摘要过滤终态门**（mission_1796698998842_32 R1；门的协议见 docs/REQUIREMENT-GATE.md）：**`stratix_mission_cancel` 新增放弃出口**（§2.15）—— 任务相位是 `running` 且挂着未通过的需求门（`open` / `awaiting_answers` / `rejected` / `malformed`）时改派 core 既有的 `HudCommand.mission.cancel`（`running` → `cancelled`，留墓碑），回执带 `abandoned: true` / `previous_phase: "running"` / `gate { kind, status }`，门仍在账本里；没挂门 / 门已 `passed` 的任务行为逐字不变（仍派 `mission.remove`，`running` 照旧 `illegal_transition`）。**`stratix_copilot_status` 的 `requirement_gates` 段**（status = available 时）新增 `omitted_terminal`：已收尾（`done` / `cancelled`）或已从战场移除的任务上的门不再列进 `open[]`，数量记在这个字段（0 也如实给），`count` 仍等于列出的条数。缺口账本：core 的拒绝码 `requirement-gate-not-passed` 改按逐字码入账（`src/app/services/gap-ledger-core-bridge.ts` 的 `VERBATIM_CODES`；此前落进兜底被记成 `illegal_transition`） | ✅ 既有三十一件工具的名字与次序**均未变**；输入 schema 零变更；**不新增错误码**（放弃没被 core 落地时落回既有的 `illegal_transition`）；core 状态机零增补（`mission.cancel` 是既有命令，此前只有界面派发）；对等矩阵里 `mission.cancel` 由 GAP 改判 COVERED —— 只覆盖「需求门卡住」这一种情形，通用叫停仍只在界面（见 docs/COMMAND-PARITY.md） |
| v1.20 | 2026-12-08 | **需求门接进 MCP**（mission_1796617749310_16 R2；门的协议与机制见 docs/REQUIREMENT-GATE.md）：**新增可选参数** `stratix_mission_decompose` 的 `children[i].gate`（枚举 `requirement-clarify` 需求澄清 / `requirement-match` 需求对照，§2.21）—— 把子任务登记成需求门：拆解落地后按子任务的**真实 id** 登记（parent = 被拆的父任务），回执新增 `gates`（`[{ key, missionId, kind }]`，没有门时为空数组），带门的 children 条目多一个 `gate` 字段；`gate` 不进 `mission.decompose` 的 specs（core 合同零增补）。**人工关单拦截**（§2.22）：`stratix_mission_complete` 对挂了门且门未过的编组任务在派发前拒绝。**副驾摘要增段**：`stratix_copilot_status` 的 data 在 `gap_ledger` 之后新增 `requirement_gates`（status = available / not_available；available 时带 `count` 与未通过门的清单 `open[]`：missionId / kind / status / questions / gaps / title / phase）。⚠️ **错误码为过渡口径**：需求门的两种拒绝暂借既有码报出 —— 没有需求门账本的宿主带 `gate` ⇒ `internal_error`（与「数据面端口未接」同一口径，零副作用）；门未过的人工关单 ⇒ `illegal_transition`（hint 按门的状态给下一步，门的类型 / 状态在 message、待答问题 / 差距在 hint）。专用码 `requirement_gate_unavailable` / `requirement_gate_not_passed` 与结构化 `details` **尚未启用**（`details` 自 v1.22 起启用；需求门的专用码仍是过渡口径）（错误码目录与失败信封的四元组形状在 `src/stratix-gateway/mcp/envelope.ts`，不在本单写范围），启用时另行记版本 | ✅ 既有三十一件工具的名字与次序**均未变**；不带 `gate` 的拆解、没登记门的关单，参数 / 语义 / 返回形状逐字未动（`tools/list` 里只有 decompose 的 inputSchema 多一个可选属性 `children.items.properties.gate`）；**不新增错误码**（暂借既有码，见变更列）；不新增状态机；⚠️ 新增一个文件型持久化面的**生产调用方**（`<dataDir>/requirement-gates.jsonl`，service 进程独占写、只追加；落盘实现由 R1 交付，此前没有调用方） |
| v1.19 | 2026-12-08 | **缺口账本补齐界面命令拒绝口**：core 的 mission / task 管理器在每条拒绝路径上报结构化事实（`src/core/command-rejection.ts` 的 `CommandRejectionPort`，core 零 IO），组合根把它映射成账本码记 `surface = hud`（`src/app/services/gap-ledger-core-bridge.ts`）；设计与复盘节奏见 docs/GAP-LEDGER.md | ✅ 工具面**零变更**（三十一件工具的名字 / 参数 / 语义 / 返回形状与 `tools/list` 顺序全部未动）；不新增错误码；不新增状态机与相位规则（只加一条上报回调，Notice 与状态迁移逐字未动）；不新增持久化面（复用 `gap-ledger.jsonl`） |
| v1.18 | 2026-12-08 | **副驾摘要增段**：`stratix_copilot_status` 的 data 新增 `gap_ledger`（status = available / unavailable / not_available；available 时带 Top 10 条目与最近样例）；**缺口账本上线**：MCP 拒绝口（业务失败信封 / 未知工具 / 缺工具名 / 工具自己返回的失败信封）自动记一条脱敏事件到 `<dataDir>/gap-ledger.jsonl`（只追加；只记元数据，不记 prompt 正文与密钥），设计与复盘节奏见 docs/GAP-LEDGER.md | ✅ 既有三十一件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 未变；**不新增错误码**；不新增状态机；⚠️ 新增一个文件型持久化面（`gap-ledger.jsonl`，service 进程独占写）；崩溃（`-32603`）与协议层帧错误不入账 |
| v1.17 | 2026-12-08 | **新增工具** `stratix_context_get` / `stratix_context_append` / `stratix_context_compact`（§2.23–§2.25，**项目级上下文面**：每个项目实例一个 ≤2000 码点的 context.md，读全文 / 追加一行 / 压缩替换；新开域 `context` 与动词 `append` / `compact`；新增错误码 `context_capacity_exceeded`） | ✅ 纯增量：既有二十八件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 新增三件（二十八件 → 三十一件），排在清单末尾（既有工具之间的相对次序不变）；⚠️ 新增**一个**文件型持久化面（`<dataDir>/<instanceId>/context.md` 与归档 `context-history.md`，service 进程独占写，不进 WorldState / SQLite）；不新增状态机 |
| v1.16 | 2026-12-08 | **新增工具** `stratix_mission_complete`（§2.22，**人工关单面**：把 running 的编组任务关成 done —— 落点 = task 已有的 core `completeMission`；配套新增 `HudCommand.mission.complete`，登记进对等账本 docs/COMMAND-PARITY.md） | ✅ 纯增量：既有二十七件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 新增一件（二十七件 → 二十八件），排序位 9.1 插在 `mission_cancel` 之后（既有工具之间的相对次序不变）；**不新增任何错误码**（复用 `mission_not_found` / `illegal_transition` / `mission_terminal` / `invalid_arguments` / `internal_error`）；不新增状态通道 / 持久化表 / 状态机（`running → done` 早已存在；core 契约只**增**一条 `HudCommand.mission.complete`） |
| v1.15 | 2026-12-05 | **运行期 schema 门**（§4.1 新增小节；`inputSchema` 从"只广播不执行"变为**注册时统一执行**）—— 注册表在注册时用统一校验门包装 handler（`registry.ts` → 新增 `validation.ts`，有界 JSON Schema 子集纯函数校验：`properties` / `required` / `additionalProperties`（含嵌套递归与 `additionalProperties:true` 自由对象）、`string` / `integer` / `number` / `boolean` / `array` / `object` / `null`（含 `["string","null"]`）、`enum` / `items` / `minimum` / `maximum` / `minLength` / `maxLength`（码点口径） / `maxItems`；`default` 仅元数据不注入、不改 arguments；固定递归深度、只报首个错误）；未知字段在 `required` / 类型检查**之前**拒收，码 `invalid_arguments`（业务信封 + `isError`）、错误含嵌套路径、业务 handler 零执行零副作用；HTTP / stdio / Atlas Copilot 经同一注册表共享同一道门；非 object `arguments` 先归一 `{}` 再过门；**历史局部词表收敛**：`task_assign` 的 `ASSIGN_TOP_FIELDS`（task_201_05）与 `mission_decompose` 的顶层 / children 条目 / brief 三层手写词表（task_201_03）退役，handler 内只保留 schema 不覆盖的领域校验（DAG / 数量 / 依赖 / 状态机原样） | ✅ 工具面**零变更**：35 件工具（默认 27 + Atlas 8）的名字、参数名、语义、返回形状、`tools/list` 顺序全部未动；schema 对象逐字未动（tools/list 广播的与运行期执行的是**同一对象**）；**不新增任何错误码**（复用 `invalid_arguments`）；合法调用逐字未变（含 `idempotencyKey` / `idempotency_key` 双别名、显式 `missionId: null`）；⚠️ 行为**收紧**两点（都是把 schema 写明的合同真实执行，不是改合同）：① 显式 `null` 落在未声明 `'null'` 的字段上（此前部分 handler 当缺省）与 ② 越界 / 超长 / 词表外取值，现在统一在 handler 之前 `invalid_arguments` 拒收 |
| v1.14 | 2026-12-05 | **新增工具** `stratix_mission_decompose`（§2.21，**动态拆解面**：把一条既有编组任务一次拆成 2–6 个带完整四段 brief 与依赖 DAG 的子任务 —— 落点 = task_201_02 已接线的 `HudCommand.mission.decompose`，core 契约零增补；合同 / DAG 预校验调包的**同一份** `validateMissionDecomposition` 纯函数，实际落库只走命令，未知字段 / 非法形状在派发前 `invalid_arguments` 零副作用）；**mission_status 审计读回扩充**（§2.6）：单条模式新增 `parent_id` / `instanceId` / `decomposition` / `children`（缺失 child 以 `missing:true` 标出）/ `aggregation`（与 core completeMission 守门**同一个** `evaluateParentMissionCompletion`），列表模式每条可附 `parent_id` / `child_count`；§2.0 错误码映射、§3.1 投影表、§3.2 聚合门约束、§3.4 写面清单同步；`tools/list` 新增一件（二十六件 → 二十七件），排序位 5.5 插在 `mission_create` 与 `mission_status` 之间（既有工具之间的相对次序不变） | ✅ 纯增量：既有二十六件工具的名字、参数、语义与缺省行为**均未变**；`mission_status` 的既有字段逐字未动（v1.14 只**加字段**：单条 `parent_id` / `instanceId` / `decomposition` / `children` / `aggregation`，列表 `parent_id` / `child_count`）；**不新增任何错误码**（复用 `mission_not_found` / `mission_terminal` / `illegal_transition` / `mission_capacity_exceeded` / `invalid_arguments` / `internal_error`）；不新增状态通道 / 持久化表 / 状态机（写面走 task_201_02 已交付的 `mission.decompose` 命令与 core manager） |
| v1.13 | 2026-11-04 | **传输层错误文案与事实对齐**（§4.4「传输层错误信封」表扩充 + 新增文案纪律）—— `Content-Type` 不是 `application/json` 的请求不再被说成「请求帧不是合法的 JSON-RPC 2.0 请求」（帧其实合法），改说 Content-Type 并给出 `expected_content_type` / `received_content_type`；空 body 报 `received:"empty"`、JSON 数组报 `received:"array"`、裸标量（**是**合法 JSON、只是顶层不是对象/数组）单列一条文案；帧不合法时点名是 `jsonrpc` / `method` / `id` 哪个字段不对；未知方法 / 未知工具 / 缺工具名 / GET 405 / body 超限 / 未捕获异常补 `data.hint`（面向模型的下一步）；`Accept` 显式点名非 `application/json` 时按 `-32600` 拒（缺 `Accept` 不拦 —— 简单客户端常省这个头） | ✅ 协议层**文案**修正，**错误码分型一字未动**（`-32700` / `-32600` / `-32601` / `-32602` / `-32603` 的触发点与 task_118 逐条一致）；工具面**零变更**（十九件工具的名字 / 参数 / 语义 / 返回形状 / `tools/list` 顺序全部未动）；成功路径逐字未变；HTTP 状态码恒 200、通知类 202 的纪律未变 |
| v1.12 | 2026-11-04 | **新增工具** `stratix_character_edit`（§2.18，**名册维护面**：改一个已有角色档案的名字 / 人设 / 上下文开关 —— 落点 = **既有**的 `HudCommand.character.name.update` / `character.persona.update` / `character.contextEnabled.update`，core 契约零增补，回执带 `changed` / `unchanged` 两段）；**新增动词** `edit` 登记（§4.2）；**受保护字段**（皮肤 / 绑定 CLI / 等级 / 经验 / 形象）拒绝并说明原因；`tools/list` 新增一件（十八件 → 十九件），排在 `character_delete` 之后（既有工具之间的相对次序不变） | ✅ 纯增量：既有十八件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 的既有次序逐字未动；**不新增任何错误码**（复用 `invalid_arguments` / `unknown_character` / `internal_error`）；不新增状态通道 / 持久化表 / 状态机；§2.16 的 description 里「改档走界面」改为指向本工具 |
| v1.11 | 2026-11-04 | **新增工具** `stratix_character_delete`（§2.17，**名册清理面**：删除一个 agent 角色档案 —— 落点 = 新增的 `HudCommand.character.delete`，core 同一次 `setState` 里撤下角色与它的战场单位，回执带 `characterId` + `name` + `removed_unit_id`）；**core 契约增补** —— `HudCommand` 新增 `character.delete`，占用裁决在 core（`character/manager.ts` 的 `deleteCharacter` + `character/delete-guard.ts` 的纯函数：① 在任务中（未收尾任务 / 单位仍挂在编组任务上）② 在线（该角色有在办会话））；`tools/list` 新增一件（十七件 → 十八件），排在 `character_create` 之后（既有工具之间的相对次序不变） | ✅ 纯增量：既有十七件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 的既有次序逐字未动；**不新增任何错误码**（复用 `unknown_character` / `illegal_transition` / `chat_busy` / `invalid_arguments` / `internal_error`）；不新增状态通道 / 持久化表 / 状态机（写面走既有 character manager 与既有 `WorldState` 字段）；占用判定**只有一份**（core 的 `findCharacterDeleteBlock`，工具只做发命令前的快筛） |
| v1.10 | 2026-11-04 | **新增工具** `stratix_character_create`（§2.16，**名册供给面**：新建一个 agent 角色档案 —— 落点 = 既有的 `HudCommand.character.create`，建档即上场（core 同一次 `setState` 里投影战场单位），回执带 `characterId` + 完整角色对象 + `unitId`）；**新增域** `character`（§4.2 域表）；`tools/list` 新增一件（十六件 → 十七件），排在 `session_fork` 之后（既有工具之间的相对次序不变） | ✅ 纯增量：既有十六件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 的既有次序逐字未动；**不新增任何错误码**（复用 `invalid_arguments` / `internal_error`）；不新增状态通道 / 持久化表 / 状态机（写面走既有 `character.create` 命令与既有 character manager）；重名与名册上限的裁决**只有一份**（core 的 `createCharacter`，工具只做发命令前的快筛） |
| v1.9 | 2026-11-04 | **新增工具** `stratix_mission_confirm`（§2.14，把一条 `pending` 的编组任务放行开工）与 `stratix_mission_cancel`（§2.15，撤掉一条**从未开工**的编组任务 —— 撤掉后 `world_snapshot` 里不再出现）；**新增动词** `confirm` 登记（§4.2，`mission` 域的预留命名位 `stratix_mission_confirm` 转正）；**core 契约增补** —— `HudCommand` 新增 `mission.remove`（§3.1 / §3.2 / §2.15），守门在 core 的 `canRemoveMission`（只认 `draft` / `pending`；与 core 既有的 `mission.cancel`「叫停、留终态墓碑」分工明确）；**悬空引用修正** —— `stratix_mission_create`（§2.5）的描述不再自认"第一期 MCP 不提供确认工具"，改为指向 `stratix_mission_confirm` / `stratix_mission_cancel`；`tools/list` 新增两件（十四件 → 十六件），排在 `mission_checkpoint` 之后（既有工具之间的相对次序不变） | ✅ 纯增量：既有十四件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 的既有次序逐字未动；**不新增任何错误码**（复用 `mission_not_found` / `illegal_transition` / `mission_terminal` / `invalid_arguments` / `internal_error`）；core 侧只**增**一个动作（`mission.remove`），既有 `mission.cancel` 的语义与行为逐字未变（UI 的「停止任务」照旧留墓碑） |
| v1.8 | 2026-11-03 | **只写不读补读回** —— `stratix_mission_status`（§2.6）单条模式新增 `brief`（结构化正文全文）与 `checkpoints`（append-only 记账行全量，上限 64）两段读回面，附 `checkpoint_count` / `checkpoint_limit`（§2.9 的读侧缺口结清）；**悬空引用修正** —— `stratix_chat_send`（§2.7）描述不再指向尚未实现的 `stratix_chat_history`（也不改指 `stratix_session_get`：角色对话的消息本体在 `chat_messages` 表里，会话事件流里只有一条空的 `round` 记账事件）；**schema 自洽修正** —— `stratix_task_assign`（§2.2）的 `origin` 取值域补 `mcp`（`default: "mcp"` 原先不在自己的 `enum` 内，严格模式的校验器会拒收那张 schema），`ui` 仍拒绝 | ⚠️ **既有工具的返回形状变宽**：`mission_status` 单条模式的 `data.mission` 多出 `brief` / `checkpoints` / `checkpoint_count` / `checkpoint_limit` 四个字段（**加字段，不改语义**，既有字段逐字未动、列模式未动）；`origin` 显式取值集由 `{agent, script}` 扩为 `{mcp, agent, script}`（`mcp` 与缺省同义，`ui` 的拒绝口径未变）；工具名 / 参数名 / 错误码 / `tools/list` 顺序全部未动 |
| v1.7 | 2026-11-03 | **传输层错误信封收敛**（§4.4 新增「传输层错误信封」小节 + 附录 A 新增协议层错误表）—— 畸形 JSON 不再漏宿主框架的裸 `{"code":500}`，改回 JSON-RPC `-32700`（id=null）；工具抛未捕获异常不再冒充业务失败信封，改回 `-32603`；`/mcp` 的挂载位次固化为硬约束（必须排在全局 body 解析器之前）；`invalid_arguments` 的 message 区分为「参数缺失」与「类型不对」（`requireString` 少数字段文案） | ✅ 协议层修正，工具面**零变更** —— 十四件工具的名字、参数、语义、返回形状、`tools/list` 顺序全部未动；成功路径逐字未变；业务失败仍走失败信封 + `isError`（错误码总表除 `internal_error` 的「典型触发」描述澄清外未动）；仅未捕获异常的形状从 `internal_error` 信封改为 `-32603` JSON-RPC error |
| v1.6 | 2026-11-02 | **新增工具** `stratix_session_resume`（§2.13）—— 会话域写面的**第二件**（把一条被中断的互聊会话接回进行中：回灌上文 + 重启轮转，落点 = 既有的 `HudCommand.session.resume`）；**新增动词** `resume` 登记（§4.2）；`tools/list` 新增一件（十二件 → 十三件），排在 `session_interrupt` 之后（既有工具之间的相对次序不变） | ✅ 纯增量：既有十二件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 的既有十二件次序逐字未动；不新增任何状态通道 / 持久化表 / 状态机（写面走既有 `session.resume` 命令与既有会话状态机；§2.13 的 kind 边界与 §2.12 同一口径） |
| v1.5 | 2026-11-02 | **新增工具** `stratix_session_interrupt`（§2.12）—— 会话域的**写面第一件**（把一条在办会话转 interrupted 并落中断标记，落点 = 既有的 `HudCommand.session.interrupt`）；**新增错误码** `unsupported_kind`（附录 A）；**新增动词** `interrupt` 登记（§4.2）；`tools/list` 新增一件（十一件 → 十二件），排在 `session_get` 之后（既有工具之间的相对次序不变） | ✅ 纯增量：既有十一件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 的既有十一件次序逐字未动；不新增任何状态通道 / 持久化表 / 状态机（写面走既有 `session.interrupt` 命令与既有会话状态机） |
| v1.4 | 2026-11-02 | **新增工具** `stratix_session_list`（§2.10）与 `stratix_session_get`（§2.11）—— 会话域的**只读面**（外部 agent 由此看见会话）；**新增错误码** `session_not_found`（附录 A）；**新增域** `session`（§4.2 域表）；`tools/list` 新增两件（九件 → 十一件），排在既有九件之后（既有工具之间的相对次序不变） | ✅ 纯增量：既有九件工具的名字、参数、语义与缺省行为**均未变**；`tools/list` 的既有九件次序逐字未动；新增两件**只读**（不新增任何状态通道 / 持久化表 / 状态机） |
| v1.3 | 2026-11-02 | **新增章节** §6「v2 设计章：四条工程模式（草案 · 未实现）」—— 借 DeepSeek Harness 的四条工程模式（工具管线 waterfall / capability seam 三件套 / 事件日志 + 投影 / 可逆注册），逐条给出「现状对照 → 目标语义 → 迁移草案」；含 9 件工具的 waterfall 映射表 | ✅ 纯文档：**运行时代码零改动** —— 工具名 / 参数 / 返回 / 错误码 / `tools/list` 顺序全部未动；§6 全部内容是**未实现的设计**，与 §1–§5 冲突时以 §1–§5 为准 |
| v1.2 | 2026-11-02 | **新增章节** §0.5「拓扑定位（新旧拓扑对比）」—— 写清 MCP 在前后端分离后的位置：gateway 进程即 service 进程，先 boot service 再挂 `/mcp`，故工具见真状态（附新旧拓扑 ASCII 对比图与逐维度对照表）；§0.2 权威依据增列 SERVICE-SPLIT-PLAN；§4.4 增注指回 §0.5 | ✅ 纯文档：工具面**零变更** —— 工具名 / 参数 / 返回 / 错误码 / `tools/list` 顺序全部未动 |
| v1.1 | 2026-11-01 | **新增工具** `stratix_mission_checkpoint`（§2.9，记一条 append-only 检查点）；**新增可选参数** `stratix_mission_create` 的 `brief`（四段结构化正文）与 `dependsOn`（前置任务链，§2.5）；**新增错误码** `mission_terminal`（附录 A）；**新增术语** 依赖解锁 / brief / 检查点（§0.4）；`tools/list` 顺序改为按**排序位**（§2.0），新工具插在 `mission_status` 之后、`registry` 之前（既有工具之间的相对次序不变） | ✅ 纯增量：既有 8 件工具的名字、参数、语义与缺省行为**均未变**（`brief` / `dependsOn` 缺省即"裸任务"，与 v1.0 逐字节一致）；`auto_confirm_applied` 的口径在**新增的依赖未满足分支**上才出现差异（`false` = autoConfirm 没能生效），v1.0 的三条既有路径取值不变 |


---

## 6. v2 设计章：四条工程模式（草案 · 未实现）

> **性质**：**设计章 —— 只描述目标语义，不含实现**。本章任何一条都**未**进入运行时代码（`src/` 零改动）。
> **来源**：借 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（dsh）的四条工程模式 —— ① 工具管线 waterfall（`pre-execute → execute → post-execute`）；② capability seams（Definition / Provider / Consumer）；③ session log（append-only 事件流 + 投影，"model-visible means logged"）；④ Cordis effect（可逆注册：挂载必带卸载）。
> **借的是模式，不是代码**：不引入任何 npm 依赖；dsh 的 session log **不取代** Stratix 的 WorldState 真相源（[SERVICE-SPLIT-PLAN.md](SERVICE-SPLIT-PLAN.md) 铁律 1）。本章的来源与边界见 [DSH-INTEGRATION-PLAN.md §3](DSH-INTEGRATION-PLAN.md#3-借逻辑mcp-spec-v2-章节task_087)。
> **与 §1–§5 的关系**：§1–§5 是**已冻结的第一期工具面**（规范与实现一致）；本章是**下一期设计**。两者冲突时**以 §1–§5 为准**，直到本章逐条评审并实现为止。
> **为什么写在本文档里而不是另起 `docs/MCP-SPEC-V2.md`**：四条模式与第一期工具面是**同一批工具的两种切面**（§2 讲"工具是什么"，§6 讲"工具怎么被调用、被挂载、被溯源"）。拆成两份文档，"工具 ↔ 段位"的对应关系就会跨文件漂移 —— 而漂移正是本文档 §5.4 明令禁止的（"文档撒谎比文档缺失更贵"）。若后续 §6 的篇幅压过主文档承载力，再拆不迟。

### 6.0 四模式总览

> **口径说明（v1.4 起 · v1.5 / v1.6 追记）**：本章的"现状对照"与映射表写于**九件工具**时代（v1.1）。此后新增的四件工具（`stratix_session_list` / `stratix_session_get`，§2.10 / §2.11；写面第一件 `stratix_session_interrupt`，§2.12；写面第二件 `stratix_session_resume`，§2.13）**未纳入本章的映射表** —— 本章是**未实现的设计章**，不改写；四件新工具按 §1–§5 的现行约定实现（读投影 / 投影既有命令、四要素 description、附录 A 错误码）。

| 模式 | 一句话 | 我们的现状（一句话） | 本章要收敛成的 |
|------|--------|----------------------|----------------|
| waterfall 工具管线 | 一次调用固定走三段守卫 | 三段散在九个 handler 里，各写各的 | 三段语义写死 + 挂点入表 |
| capability seam 三件套 | 定义 / 提供 / 消费三方各守其位 | 端口已注入，但"能力清单"没声明 | Provider 自陈能力，Consumer 按声明消费 |
| 事件日志 + 投影 | 事件是真相，state 是投影 | 只有物化 state，无事件流；seq 是版本号 | seq 的口径写死；工具返回逐字段可溯源 |
| 可逆注册 | 注册必带 disposer，卸载不留残 | runtime / 组合根有 stop 链，MCP 注册表**没有卸载** | 统一 disposer 契约 + 顺序规范 |

四模式的分工是**正交**的：§6.1 管**一次调用内部**的纵向流程；§6.2 管**工具与宿主之间**的横向契约；§6.3 管**状态的真相当层**（工具返回的每个字段从哪来）；§6.4 管**能力的挂载与卸载**。合起来回答同一个问题：**一个 agent 驱动的工具面，怎样做到可审计、可替换、可溯源、可拆。**

### 6.1 waterfall 工具管线

#### 6.1.1 现状对照

**现状：没有"管线"这个概念，只有每件工具各写各的三段。** 三段的语义事实上存在，但只写在各 handler 的注释里，规范里一处也没有：

| 段 | 事实位置 | 现状做法 |
|----|---------|---------|
| **pre-execute** | 九个 handler 各自开头 | ① 入参形状与上限校验（`args.ts` 的 `requireString` / `optionalInteger(min,max)` / `optionalStringArray` + `countCodePoints` —— 运行期**没有** schema 校验器，`tools/mission.ts` 的 `readBrief` 注释写明了这一点）；② 资源准入（`task_assign` 查 `MAX_TASKS`、`mission_create` 查 `MAX_MISSIONS`）；③ 角色守门（`tools/common.ts` 的 `guardCharacter` 四条：在档 / 绑了 agent / CLI 已检出 / 不离线，`assign` 与 `chat` 共用一份）；④ 存在性与终态校验（`task_cancel` 查任务在不在、`mission_checkpoint` 查编组在不在 + `isTerminalPhase`）；⑤ 审计标注（`origin` 值域校验 —— **只有 `task_assign` 认 `origin`**） |
| **execute** | `host.dispatchCommand(cmd)` | 统一是 fire-and-forget：core runtime **不回传命令结果**（`src/core/runtime.ts` 的 `handleCommand` 消费后落状态机，没有 ack 通道；world-sync 的 `command.ack` 是给 WS 命令面用的，MCP 不走那条路） |
| **post-execute** | 各 handler 的命令之后 | 回读核对，**匹配策略各不相同**：`task_assign` 差分任务集合并匹配 `characterId` + `prompt` 相等的新任务；`task_cancel` 比对 before/after 相位；`mission_create` 回读相位并以 `phase==='running'` 判 `autoConfirm` 是否生效；`mission_checkpoint` 回读最后一条 checkpoint 的 note 是否与入参相等（core 记账是静默的） |

**四处具体缺口**（都是当前事实，不是猜测）：

1. **段边界只存在于注释里**。规范里没有任何一处写明"pre 段不得改状态 / post 段不得改状态 / execute 是唯一写点"。工具作者只能靠读别人的 handler 推断该把新代码放哪 —— 于是 `task_assign` 的 pre 段里混着容量判定，`mission_create` 的 post 段里同时做了"落地核对"与"依赖是否满足"两件事，段位靠**注释**而非结构区分。
2. **回读核对的匹配策略脆弱**。`task_assign` 用"同角色 + 同 prompt + 新 id"做差分匹配并取 `.pop()` —— 同一角色**并发**派两条相同 prompt 的单时，两条都匹配，回执可能认错那条单。（并发派单当前被角色串行执行（并发 1）挡着大部分，但 `task.assign` 入队即返回，故"两条同 prompt 的单先后入队"是可达路径。）
3. **审计位落在 execute 段之外，且无处落地**。这一处有**两层**欠缺：
   - **覆盖欠缺**：§2.0 写的是"**所有**写类工具接受可选 `origin`"，而实现上**只有 `stratix_task_assign` 认 `origin`** —— `task_cancel` / `mission_create` / `mission_checkpoint` / `chat_send` 四件写工具的 schema 里都没有这个字段（§5.4 的口径是"文档与实现不一致时以代码为准并立刻修文档"；本章只**记录**该差异，不在第一期改 §2.0 的措辞 —— 那属于第一期契约变更，要走 §5.3）。
   - **落地欠缺**：即便在 `task_assign` 上，`origin` 也只在 MCP 侧被校验并**回显在回执里** —— `HudCommand.task.assign`（`src/core/types.ts`）**没有** origin 字段，`src/app` 与 `src/core` 全库检索 `origin` **零命中**。也就是说 §2.0 写的"origin 审计字段"目前**不落库、不可追责**：模型看到 `origin: "agent"`，但事后没有任何一行记录能佐证这条单真是 agent 派的。
4. **多步执行没有形状**。`mission_create` 一次调用发三条命令（create → assign → confirm），这在 §1.2 原则二下是合法的"合并发生在工具内部"，但 waterfall 的三段是**按调用**划的 —— "execute 段里串三步、post 段统一核对一次"这件事没有规范口径。

**只读工具的退化形态**：四件只读工具（`world_snapshot` / `taskStatus` / `mission_status` / `registry`）没有 execute 段，pre 段只做过滤器校验，post 段不存在 —— 它们是"读一次投影，投影本身就是结论"。

#### 6.1.2 目标语义

**一次工具调用 = 一次 waterfall，三段固定**：

| 段 | 职责 | 允许做什么 | 禁止做什么 | 失败语义 |
|----|------|-----------|-----------|---------|
| **pre-execute**（准入段） | ① 入参形状与上限；② 资源准入（容量 / 角色守门 / 存在性 / 终态）；③ 审计标注（origin / 通道） | 只读检查 | **不得**改任何状态；**不得**发命令 | 无副作用拒绝（信封 `ok=false` + 附录 A 的错误码），绝不"先执行再报错" |
| **execute**（执行段） | 把一次调用翻译成既有命令并投递 | `dispatchCommand` | **不得**做业务判定（它不知道"这条命令合不合法"，那是状态机的事）；**不得**直接改 store | 命令被状态机拒 = 由 post 段读出并转译成对应的错误码 |
| **post-execute**（核对段） | 回答一句"刚才那条命令**到底落地了没有**" | 只读核对 | **不得**改状态；**不得**重发命令 | 未落地 = `internal_error`（明说"没落地"），**绝不假装成功**（§2.9 记账回执的既有口径） |

**四条不变式**：

- **I1**：pre 段与 post 段**零副作用** —— 两段都只读。
- **I2**：execute 段是**唯一**写点，且只经 `dispatchCommand` 发 core 命令（§3.1：MCP 不自己改状态）。
- **I3**：post 段的判据只能是**状态事实**（WorldState / SQLite 投影），**不能**是"我刚发过命令"这件事本身。发过 ≠ 落地。
- **I4**：每件工具的三段挂点写在本章的映射表里；**改挂点 = 改契约**，走 §5.3 的变更流程。

**多步执行的形状**（`mission_create` 这类）：execute 段内部可串多步，**每一步各自被状态机独立裁决**（任一步被拒则整条作废，core 的 `commit` 已是原子口径），post 段**统一核对一次最终落点**（`phase` 与 `auto_confirm_applied`）。多步不产生多个 post 段。

**何时用**：写工具走三段齐全；只读工具走"pre（过滤器校验）+ 无 execute + 无 post"。**何时不用**：不要把 post 段做成"重试段" —— 核对失败是**报告**未落地，不是"再发一次命令"（重试会制造重复实体，违反 §3.4 的幂等要求；重复调用本来就该由状态机以明确错误码拒绝）。

**正例**（目标形态 · 伪代码，仅示意段位，不含实现）：

```ts
// pre：只读，零副作用
const admitted = admitTaskAssign(args, host.getWorldState()); // 形状 / 容量 / 守门 / origin
// execute：唯一写点，只发命令
host.dispatchCommand({ type: 'task.assign', characterId: admitted.characterId, prompt: admitted.prompt });
// post：只读核对，判据是状态事实
const landed = findLandedTask(host.getWorldState(), admitted); // 落地判据要能抗同 prompt 并发（见迁移草案 P2）
if (!landed) throw new McpToolError('internal_error', '派单未落地：…');
```

**反例**（两种违反段位的常见错解）：

```ts
// ❌ 反例一：把"重试"塞进 post 段 —— 发过命令不等于落地，重发会造出第二个任务
host.dispatchCommand(cmd);
if (!landed) { host.dispatchCommand(cmd); /* 重复实体 */ }

// ❌ 反例二：pre 段里发命令 —— 准入检查与执行混在一段，失败时"拒绝"其实已经产生副作用
if (!guard.ok) throw ...;      // 前半段：只读
host.dispatchCommand(cmd);     // 后半段：执行
if (!landed) throw ...;        // 失败时状态已被改动，pre 的"无副作用拒绝"落空
```

#### 6.1.3 迁移草案

**分三步，每步都标清是否动运行时**（本节只出草案，实施另开任务）：

| 步 | 内容 | 动运行时？ | 风险 |
|----|------|-----------|------|
| **P0** | 把三段语义与不变式写进本章（纯文档），并在每个 handler 的文件头把现有代码标注为 pre / execute / post 三段（注释标注，不改逻辑） | ❌ 否 | 零 |
| **P1** | 抽取**公共 pre 段**的只读判定（容量、角色守门、词表校验）到 `tools/common.ts` 的公共函数 —— **只做提取，不改判定口径**（`guardCharacter` 已是"两个消费者共用一份判定"的收敛点，照此扩到容量与词表） | ✅ 是（纯提取） | 低：判定口径逐字不动，用现有单测兜住 |
| **P2** | 引入**公共 post 段**核对助手，并把 `task_assign` 的匹配判据从"同角色 + 同 prompt 差分"换成**不依赖内容相等**的落地判据（见 §6.3 的变更计数，或"本进程命令回执"通道） | ✅ 是 | 中：改的是"回执认谁"的判据，需补并发用例 |

**P2 的备选判据（两条路，评审时二选一）**：

- **路 A · 变更计数**：core 在每次状态变更时递增一个单调计数，post 段比对"命令前后计数是否变化 + 新实体是否出现"。代价：要在 `WorldState` 之外暴露一个计数位 —— 属 core 契约变更，须走 §5.3 的 ⚠️ 流程。
- **路 B · 命令回执通道**：让 `dispatchCommand` 能拿到 core 的裁决结果（成功 / 拒绝码）。代价：动 core 总线的命令契约（`src/core/bus.ts` 与 runtime），比路 A 重，但它同时解决 §6.3 的"回读核对脆弱"与"命令没人接管只能靠差分猜"两个问题。

> **本节不做的事**：不把"三段"做成运行时的中间件框架（那会引入一层新的间接，与 core「零 IO、纯逻辑」与 gateway「不加无谓层次」的取向相悖）。三段是**规范里的概念**，落地形态是**函数内的三段**或**三个小函数**，不是一条管线对象。

#### 6.1.4 waterfall 映射表（9 件工具，完整）

> **注 · 工具件数**：第一期是**八件**工具（§2.1–§2.8），v1.1 又增了第九件 `stratix_mission_checkpoint`（§2.9），v1.4 再增两件会话只读工具（§2.10 / §2.11），v1.5 增了会话写面第一件（§2.12），v1.6 再增会话写面第二件（§2.13）—— 本表覆盖**v1.1 时的九件**（写作"9 件"）；后加的四件会话工具不在本表内（本章是未实现的设计章，见 §6.0 的口径说明）。

> **表 6.1-1 现状：三段挂在哪（写今天的事实）**

| # | 工具 | pre-execute（现状） | execute（现状） | post-execute（现状） | 缺口 |
|---|------|--------------------|----------------|-------------------|------|
| 1 | `stratix_world_snapshot` | 过滤器词表校验（`domains` / `unitStatus` / `missionPhase` / `taskStatus`）+ `limit` 上下界 | 无（只读） | 无 | 段位未标注；过滤器校验与词表定义同文件两份（`world.ts` 的 `DOMAINS` 与 spec §2.1 各一份） |
| 2 | `stratix_task_assign` | `origin` 值域校验 + `prompt` 非空/上限 + `guardCharacter('assign')` + 队列容量（`MAX_TASKS`） | `dispatchCommand(task.assign)` | 差分任务集合 + 匹配 `characterId` + `prompt` 相等的新任务 | `missionId` **存在性未校验**（指向不存在的编组时任务照派，终态回报链找不到收尾对象，错误只落日志，调用方看不见）；`origin` 不落库；差分匹配抗不了同 prompt 并发 |
| 3 | `stratix_task_status` | `taskId` 形状校验 | 无（只读） | 无 | `includeOutput=true` 时全文来自 SQLite（跨投影面），回落摘要时用 `output_truncated=true` 表达（见 §6.3） |
| 4 | `stratix_task_cancel` | `taskId` 形状校验 + **存在性**（查状态，不判状态）+ 副本归属 + 活跃 driver 授权（@since task_252） | `queued` → `dispatchCommand(task.cancel)`；`running` / `awaiting_approval` → `host.stopTask`（受控停止） | before/after 相位比对：`queued → cancelled` 才算成功；状态机拒了 → `task_not_cancellable`；受控停止回执带 `stopped` / `idempotent` / `reason`；没变 → `internal_error`（命令没人接管 / 本进程没有执行环） | 段位未标注；「仍 queued」与「没人接管」靠推断区分（当前靠"排队中的任务被取消后必然变 cancelled"这一不变量） |
| 5 | `stratix_mission_create` | `title` 非空/上限 + `units` 条数上限 + `brief` 四段形状与长度 + `dependsOn` 条数上限 + 容量（`MAX_MISSIONS`） | **三步**：`mission.create` → `mission.assign` →（`autoConfirm` 时）`mission.confirm(accept)` | 回读最终相位；以 `phase==='running'` 判 `auto_confirm_applied`；依赖未满足时用 core 的 `findMissingDependencies` 判定（**不另写一份依赖规则**） | post 段里混着"落地核对"与"依赖是否满足"两件事；多步执行的段位无规范口径 |
| 6 | `stratix_mission_status` | `missionId` 形状 + `limit` 上下界 | 无（只读） | 无 | 列模式截断标记齐全（`returned`/`total`/`truncated`），无缺口 |
| 7 | `stratix_mission_checkpoint` | `missionId` / `note` 形状 + `note` 上限（500 码点）+ **存在性** + **终态**（`isTerminalPhase`） | `dispatchCommand(mission.checkpoint)` | 回读最后一条 checkpoint 的 note 是否与入参相等（core 记账是静默的） | 记账是 domain 里**唯一的 append-only 事件行**，但没有统一的"事件已记录"契约（见 §6.3） |
| 8 | `stratix_chat_send` | `character` / `message` 形状 + `message` 上限（8000）+ `guardCharacter('chat')` + **端口存在性**（`host.sendChatRound` 未接 → `internal_error`） | 委托 `host.sendChatRound`（一轮对话，**同步等回复**） | 无（对话结果本身就是执行结果） | 端口未接是**运行期才发现**（见 §6.2）；本轮回复**不进 WorldState**（只在落库的对话表里），返回字段无状态侧对照物（见 §6.3） |
| 9 | `stratix_registry` | 无入参（schema 为空对象） | 无（只读） | 无 | 三段全空 —— 是"无管线"的合法形态，但**没有任何地方写明它合法** |

> **表 6.1-2 目标：收敛后的三段挂点**

| # | 工具 | pre（统一口径） | execute | post（统一口径） | 收敛动作 |
|---|------|-----------------|---------|-----------------|---------|
| 1 | `stratix_world_snapshot` | 过滤器词表校验（词表单一来源） | 无 | 无（读工具不核对） | P1：词表与 spec 同源 |
| 2 | `stratix_task_assign` | 形状 + 上限 + `origin` 值域 + **origin 落库位** + 角色守门 + 队列容量 + **`missionId` 存在性** | `task.assign` | 落地判据（P2：变更计数 / 命令回执，抗同 prompt 并发） | P1 + P2 |
| 3 | `stratix_task_status` | 形状 | 无 | 无（**加** `output_source` 字段标来源，见 §6.3） | P0（文档）+ 后续加字段（§5.1 允许加参数/加字段） |
| 4 | `stratix_task_cancel` | 形状 + 存在性 + 副本归属 + driver 授权 | `task.cancel`（排队）/ `stopTask`（受控停止） | 相位比对不变（已是状态事实判据） | P0（标注段位） |
| 5 | `stratix_mission_create` | 形状 + 上限 + 容量 + **`brief` / `dependsOn` 归一仍交 core** | 三步串起（每步独立裁决） | 一次核对最终落点 | P0（口径写死） |
| 6 | `stratix_mission_status` | 形状 + `limit` | 无 | 无 | P0 |
| 7 | `stratix_mission_checkpoint` | 形状 + 上限 + 存在性 + 终态 | `mission.checkpoint` | 核对最后一条（不变） | P0 |
| 8 | `stratix_chat_send` | 形状 + 上限 + 角色守门 + **端口能力声明**（§6.2） | `sendChatRound` 一轮 | 无（结果即执行结果） | P1（端口能力化） |
| 9 | `stratix_registry` | 无 | 无 | 无 | P0（明确"无管线"是合法形态） |

**何时用 / 何时不用这张表**：新增工具时**必须**在表 6.1-2 里加一行（P0 步骤：规范与实现同一个 PR，§4.3 Step 6）；修改既有工具的段位时**必须**走 §5.3 的变更流程。**不要**把表当实现细节 —— 它是契约的一部分：模型侧不读它，但它约束"工具作者往哪段放代码"，而这正是本模式要解决的问题。

### 6.2 capability seam 三件套

#### 6.2.1 现状对照

**现状：三件套其实已经在了，只是没被这样命名，也没被完整地守。**

| 件 | 我们的对应物 | 事实位置 | 守住了什么 | 没守住什么 |
|----|-------------|---------|-----------|-----------|
| **Definition**（定义） | `ToolSpec`（`src/stratix-gateway/mcp/types.ts`）+ 注册表（`registry.ts`） | `name` / `description` / `inputSchema` / `handler` / `errors` / `readOnly` / `order` | 工具**是什么**：名字、契约、排序位；重名当场抛错；返回顺序确定（`(order, name)`，码位序兜底） | `ToolSpec` 里 **定义与实现混在一处** —— `handler` 是实现，却是 Definition 的字段；Definition **不声明"我需要什么能力"** |
| **Provider**（提供） | `createCoreMcpHost`（`src/stratix-gateway/mcp/context.ts`）→ 产出 `McpHost` | 四个注入端口：`store`（→`getWorldState`）、`dispatch`（→`dispatchCommand`）、`readTaskOutput`（→`readTaskOutput`）、`sendChatRound`（→`sendChatRound`） | 工具**不直接 import** core / SQLite：工具语义与"状态从哪来、命令往哪投"解耦，单测可注入隔离实现 | Provider **不自陈能力**：能力集是"这次装配传了什么"，靠**逐个端口是否在场**隐式表达；**可选端口未接这件事，消费者只能在运行期发现** |
| **Consumer**（消费） | 九个 handler（`src/stratix-gateway/mcp/tools/*.ts`） | 只经 `host` 端口消费 | 工具**只依赖端口**，不认具体实现、不认进程拓扑 | Consumer **不声明"我消费什么"**：需求是**运行期**才暴露的（见下） |

**最典型的一处代价 —— 可选端口的"运行期才发现"**：`McpHost.sendChatRound` 是**可选**端口（`types.ts` 的 `readonly sendChatRound?:`）。生产装配处（`src/stratix-gateway/index.ts` 的 `createCoreMcpHost({ store: service.store })`）**没有接它** —— 于是 `stratix_chat_send` 在真实环境里跑，会在 pre 段命中"端口没接"并回 `internal_error`「本进程没有可用的角色对话通路」。

- ✅ **对的一面**：工具**没有编造回复**（§3.3 的诚实性），也没有在 gateway 里另造一套对话实现（那会造出第二份会话真相、破掉"同一角色同时只允许一轮在跑"）。这是 seam 存在的价值 —— 缺能力时**如实降级**。
- ❌ **欠的一面**：`tools/list` 仍然把 `stratix_chat_send` 报给客户端（它确实注册了），客户端**看不出**"这台机器上这个工具不可用"。工具的**能力需求**（Definition）与宿主的**能力供给**（Provider）之间**没有可对照的清单** —— 唯一能对齐的地方是代码里的"可选端口 + 缺省不接"这条约定，而它没有出现在任何规范文本里。

**另两处未守住的边界**：

- **Definition 与实现混住**：`ToolSpec.handler` 让"这份工具的契约"和"这份工具的代码"住在同一个对象里，于是"description 写了四要素"与"handler 真按四要素做了"没有结构性关联 —— 只能靠评审盯（§4.3 Step 4 与 §4.3 Step 6 是人工关口）。
- **Provider 的实现是单例化的默认值**：`createCoreMcpHost()` 缺省取 `worldStore` 单例与 `emitCommand`（`context.ts`）—— 单测靠显式传参隔离。**默认值即耦合**：不传参就默认连上真战场。

#### 6.2.2 目标语义

**三件套的职责边界**（写死，改动需走 §5.3）：

| 件 | 定义 | **允许** | **禁止** |
|----|------|---------|---------|
| **Definition** | 工具**是什么**：名字、描述、schema、错误码集、只读标记、排序位，以及**它消费哪些能力** | 描述能力**需求**（如 `requires: ['readWorldState', 'dispatchCommand']`） | 夹带实现细节（不得 import core / 不得读文件 / 不得持有可变状态） |
| **Provider** | 能力**从哪来**：把宿主能力适配成端口形状，并**自陈能力集** | 实现端口；声明"我这条链路提供哪些能力" | 替 Consumer 做业务判定（不在 Provider 里判相位、不在 Provider 里判容量） |
| **Consumer** | 能力**怎么用**：把一次调用翻译成既有命令 / 既有服务调用 | 只经端口消费；按 Definition 声明的 `requires` 断言可用性 | 越过端口直连 core / SQLite / DOM；自己造一份真相 |

**三条不变式**：

- **S1（需求可见）**：每件工具的 Definition 声明它**需要**哪些能力端口；Provider 声明它**提供**哪些能力端口。两者可对照 —— 缺的那个在装配时就该被看见，而不是在调用时才炸。
- **S2（能力缺失即降级，不即幻觉）**：端口缺失时，工具**如实报错**（现有行为正确，保留），且**报错口径要能说清是"这台机器没有这个能力"而不是"你这个参数不对"**。目标态：`internal_error` 的 message 里点出缺哪个端口（现状已点出"未接 sendChatRound 端口"，口径正确，保留）。
- **S3（Definition 不夹带实现）**：Definition 是**数据**，实现是**行为**。目标态：`ToolSpec` 保留 `handler` 字段（第一期形态，§5.1「只加不删」），但**契约面**（name / description / schema / errors / readOnly / order / requires）与**实现面**（handler）在评审与文档上分开看待：契约面进 §2 与附录，handler 进 `tools/<域>.ts`。

**何时用 / 何时不用**：**何时用** —— 任何"工具需要宿主提供某种能力"的地方（读状态、投命令、读全文、跑对话，以及将来的写库、发通知、访问网络）。**何时不用** —— 不要把 seam 做成"万能能力接口"（一个 `invoke(capability, payload)` 把四种能力糊成一个字符串路由，那等于没有类型，也没有 seam）。也不要为了"看起来分层"把 Provider 拆成多个工厂函数 —— 三件套的价值在**职责边界**，不在文件数量。

**正例**（目标形态 · 伪代码）：

```ts
// Definition：说清"我要什么"（新增字段，不改既有字段）
const chatSendTool: ToolSpec = {
  name: 'stratix_chat_send',
  requires: ['readWorldState', 'sendChatRound'],   // 声明需求
  handler: async (args, host) => { /* 只经 host 消费 */ },
};

// Provider：说清"我给什么"
const capabilities = { readWorldState: true, dispatchCommand: true, readTaskOutput: true, sendChatRound: false };
// 装配期就能算出"哪些工具这次不可用"，不必等调用
```

**反例**：

```ts
// ❌ 反例一：Definition 里夹实现 —— 契约与行为混住，无法"只审契约"
const chatSendTool: ToolSpec = { name: '…', handler: async (args) => { /* 直接 import 了 chat-service */ } };

// ❌ 反例二：Provider 替 Consumer 做判定 —— 裁决权从状态机挪到了装配层
const dispatch = (cmd) => { if (!allowed(cmd)) throw new Error('not allowed'); emitCommand(cmd); };
```

#### 6.2.3 迁移草案

| 步 | 内容 | 动运行时？ | 说明 |
|----|------|-----------|------|
| **P0** | 把三件套的职责边界与不变式写进本章（纯文档）；在 §4.1 的 `ToolSpec` 字段表里补一行 `requires`（**声明位**，尚未实现） | ❌ 否 | 零风险 |
| **P1** | 在 `ToolSpec` 上**加** `requires`（可选字段，缺省 = 不声明）；在 `createCoreMcpHost` 上**加** `capabilities()`（自陈能力集） | ✅ 是（纯增量，缺省行为不变） | 满足 §5.1「加参数优于改语义」 |
| **P2** | 装配期用 `requires` × `capabilities()` 算出一份"本机可用工具集"，供 `tools/list` 之外的诊断面使用（**不改 `tools/list` 的返回** —— 工具清单是客户端契约，删工具会破 §5.1） | ✅ 是 | 诊断面新增，不动既有契约 |

**端口 ↔ 三件套对照表**（现状 → 目标）：

| 端口（`McpHost`） | 提供方（Provider） | 消费者（Consumer） | 目标态能力名 | 现状缺口 |
|------------------|-------------------|-------------------|------------|---------|
| `getWorldState()` | `store`（缺省 `worldStore` 单例） | 四件只读工具 + 五件写工具（守门 / 存在性 / 容量判定） | `readWorldState` | 缺省值即耦合（不传参连真战场） |
| `dispatchCommand(cmd)` | `dispatch`（缺省 `emitCommand`） | 四件写工具 | `dispatchCommand` | 无回执（§6.1 的 post 段靠差分） |
| `readTaskOutput(taskId)` | `readTaskOutput`（缺省 SQLite 直读） | `taskStatus`（`includeOutput=true`） | `readTaskOutput` | 跨投影面（§6.3） |
| `sendChatRound(cid, text)` | `sendChatRound`（**可选**，生产未接） | `chat_send` | `sendChatRound` | **运行期才发现缺失**（S1 待落地） |

> **命名规范（本节定死）**：`Definition` = `ToolSpec`；`Provider` = 实现 `McpHost` 的那侧（生产 = `createCoreMcpHost`）；`Consumer` = `tools/*.ts` 里的 handler。端口方法名保持现状（`getWorldState` / `dispatchCommand` / `readTaskOutput` / `sendChatRound`）—— **不为了对齐 dsh 而改名**（改名会波及全部 handler，属 §5.3 的 ⚠️ 类变更，且收益为零）。

### 6.3 事件日志 + 投影

#### 6.3.1 现状对照

**现状：Stratix 是"纯投影"架构 —— 真相在别处，WorldState 是投影；但我们没有事件流。**

| 事实 | 位置 | 说明 |
|------|------|------|
| WorldState 是**物化状态**，不是事件流 | `src/core/store.ts` | store 持一份当前态，`setState` 覆盖；**没有**变更历史、**没有**事件追加 |
| WorldEvent 是**瞬态**的 | `src/core/bus.ts` 的 `onWorldEvent` | `unit.position` / `unit.speaking` / `exp.gained` / `level.up` 等事件**不进** WorldState（runtime 显式接地、不写状态），只做通知 |
| 唯一的 append-only 记账行 | `mission.checkpoint` → `MissionView.checkpoints` | domain 里**唯一**的事件式记录：只追加、不改写、终态拒记、上限 64 条**丢最旧**（`MAX_MISSION_CHECKPOINTS`） |
| 任务派发 / 取消**不留事件行** | `HudCommand.task.assign` / `.cancel` | 状态机落状态即完事；**没有**"谁在什么时候派了这条单"的行 |
| `origin` 不落库 | 全库检索 `src/app` / `src/core` 零命中 | §2.0 描述的审计来源目前只是回执里的一个字段 |
| `seq` 是**状态版本号** | `docs/WORLD-SYNC.md` §3 | service 侧统一发号、全 service 单调递增、不按连接计数；首个 snapshot 的 seq = 1；**快照即版本**（seq 代表"这份快照 = 版本 N 的完整状态"，快照永远是完整的）；ack 的 seq 是"核对后的状态版本"（可能小于或大于客户端最近收到的 snapshot 的 seq）；**seq 只用于诊断与对账，不用于增量合并**；跨连接不可比（service 重启从 1 重新计数，客户端不得跨连接比较 seq，也不得据此决定要不要更新）；**seq ≠ 业务时间**（两个 snapshot 的 seq 差值不代表中间发生了多少次变更 —— 状态变更可能被合并广播） |

**"seq = 事件序"这个说法今天是不成立的** —— 我们没有事件流，只有**合并广播后的投影版本号**。一次用户操作可能只产生一次 `setState`（runtime 的"一次用户操作一次广播"铁律），所以"投影版本数"与"业务事件数"**不是一回事**。把它叫"事件序"会造出一个我们并不具备的能力承诺。

**"重放 = 重投影"今天也不成立** —— 没有事件流，就没有"重放"；我们能做的只有"重新读一遍真相源、重算一遍投影"（即再读一次 WorldState / SQLite），这**不是**重放，而是**重投影**。

**"model-visible means logged"（凡是模型看得见的，都必须被记下来）对我们意味着什么** —— 逐条推论（这是本节的核心）：

- **推论 A · 每个返回字段都要能指到投影来源**。今天九件工具的返回字段来源**没有一处写在规范里** —— 规范只写了"返回什么"，没写"这个值从哪来"。模型拿到 `stratix_task_status` 的 `output`，分不清它是状态里的摘要（≤2000 码点）还是 SQLite 里的全文（可能很长）—— 只靠 `output_truncated` 这个布尔量去猜。
- **推论 B · 跨投影面是常态，必须显式标注**。至少三个来源面：**① WorldState**（战场投影）、**② SQLite**（`tasks` 表的输出全文、对话落库表）、**③ app 服务返回值**（`chat_send` 的一轮回复 —— 它**不进 WorldState**，只能靠落库表对账）。今天这三面在返回里**混在一起**，没有字段级的来源标注。
- **推论 C · "看得见的动作"必须留痕**。模型能让世界发生的事：派单、取消、建编组、记账、发对话。今天只有**记账**（mission checkpoints）留痕，**派单 / 取消 / 建编组都不留事件行**，`origin` 也不落库 —— 也就是说 §2.0 承诺的"审计来源"在事实上是空的：**模型看得见自己做了什么，但那件事没有一行记录**。这是"model-visible means logged"在我们这里最尖锐的一处欠账。
- **推论 D · 留痕 ≠ 事件日志**。我们要的是**审计行**（谁、何时、做了什么、结果如何），不是**可重放的事件流**。前者是 append-only 的**事实行**，后者要能重建状态 —— 后者的成本（core 零 IO 铁律、全量广播体积、合并广播语义）与收益不成比例，**不做**。

#### 6.3.2 目标语义

**四条**（T1–T4）：

- **T1 · state 是投影，投影必须可溯源**：工具返回的**每个字段**都要能指到来源面（state / sqlite / service）。指不到 = 违规。落地形态：规范里为每件工具写一张**字段来源表**（本章 6.3.4），以及返回里给跨面字段加**来源标注**（加字段，不改语义 —— §5.1 允许）。
- **T2 · seq 是投影版本序，不是事件序**：`seq` 标识"这份投影是第几版"，**不是**事件条数、**不是**时间戳、**不是**增量游标。这条与 [WORLD-SYNC.md §3](WORLD-SYNC.md#3-状态版本-seq-规则) 现有口径**完全一致**，本章只是把它明确写成"版本序"并明确**否定**"事件序"这一读法 —— 因为我们没有事件流，承诺事件序就是承诺一个不存在的能力。
- **T3 · 重放 = 重投影**：要重建一份状态，走"重读真相源 + 重算投影"，**不是**"重放副作用"。我们**不提供**"重放某条命令"的能力，也不提供"重放到某个版本"的能力（没有事件流就做不到）。要撤销，走状态机提供的显式迁移（取消、终态拒改写）。
- **T4 · model-visible means logged**：凡是**模型看得见的动作**，都要留一条**审计行**；凡是**模型看得见的字段**，都要能指到投影来源。审计行是 append-only 的事实行（不是事件流），且**它本身不构成第二份真相** —— 它记的是"发生过什么"，真相仍在状态机。

**何时用 / 何时不用**：**何时用** —— 新增工具时同步补字段来源表与审计口径；给工具加跨面字段时同步加来源标注。**何时不用** —— 不要把审计行做成**第二份状态**（审计行不可被查询成"当前状态"，那是状态机与 WorldState 的活）；不要为了"可重放"去造事件流（成本与收益不成比例，且会破 core 零 IO 铁律）。

**正例**（目标形态 · 伪代码）：

```ts
// ✅ 字段级来源标注：模型知道这个值从哪来，也知道截断意味着什么
return toToolResult({ ok: true, data: {
  taskId: task.id,
  output,                       // 来自 state（摘要）或 sqlite（全文）
  output_source: includeOutput && full !== null ? 'sqlite' : 'state',  // ← v2 新增字段
  output_truncated: outputTruncated,
}});
```

**反例**：

```ts
// ❌ 反例一：模型看得见的动作不留痕 —— 事后无法回答"这条单是谁派的"
host.dispatchCommand({ type: 'task.assign', characterId, prompt });  // 没有任何一行记录

// ❌ 反例二：把 seq 当事件序用 —— 我们没有事件流
if (snapshot.seq > lastSeq) { /* 以为漏了中间的事件，重放或补拉 —— 做不到 */ }

// ❌ 反例三：审计行变成第二份状态
auditRows[cmdId] = { status: 'running' };  // ← 这是在自造状态机
```

#### 6.3.3 迁移草案

| 步 | 内容 | 动运行时？ | 备注 |
|----|------|-----------|------|
| **P0** | 在本章写出**九件工具的字段来源表**（纯文档）；规范 §2 各工具补一句"返回字段来源" | ❌ 否 | 零风险，也是后面两步的对照底本 |
| **P1** | 落一张 **MCP 工具调用审计表**（SQLite，append-only）：`tool_name` / `参数摘要` / `origin` / `通道` / `时间戳` / `结果码` / `落地与否`。**只记不读** —— 先把事实行攒起来，读面另议 | ✅ 是（新增一张表 + 一处写入） | 写面在 gateway（唯一 MCP 装配点）；**不新增状态字段、不改 core 契约**（§3.1 不破） |
| **P2** | 给跨面字段加**来源标注**（`output_source` 等）：**加字段、不改语义**，缺省行为不变（§5.1 / §5.3「新增可选字段 ✅」） | ✅ 是（纯增量） | 与 §6.1 的 post 段配套：post 段核对时也知道自己核对的是哪一面 |
| **P3（可选，评审后定）** | 引入**单调变更计数**（core 侧），供 §6.1 的 post 段做"确实变过"的判据 | ✅ 是（**core 契约变更**） | 须走 §5.3 的 ⚠️ 流程；与 §6.1 P2 的路 A 是同一件事，**做一次不做两次** |

**明确不做（本节）**：

- ❌ **不做全量事件日志** —— core 零 IO 铁律、全量广播体积、既有"一次用户操作一次广播"的合并语义，三者都与它相悖；且 §3.1 规定 MCP 不新增持久化表以外的状态源。
- ❌ **不做增量合并** —— world-sync §7.2 已把增量列为"预留、本期不实现"，本章不改这一条。
- ❌ **不做"重放命令"能力** —— 没有事件流就做不到；撤销走状态机的显式迁移（§3.2）。
- ❌ **不用审计行重建状态** —— 审计行是"发生过什么"，不是"现在是什么"。

#### 6.3.4 字段来源表（九件工具 · P0 产出）

| 工具 | 返回字段的来源面 | 跨面？ | 说明 |
|------|----------------|--------|------|
| `stratix_world_snapshot` | **state**（units / missions / tasks / characters 四段） | 否 | 全部来自一次 `getWorldState()`；`taken_at` 是工具自取的墙钟（不是状态字段） |
| `stratix_task_assign` | **state**（新任务的 id / status / missionId / created_at） | 否 | 回执里的 `character` 来自 state 的角色投影；`origin` 是**请求侧标注**（无落库位，见 §6.3.1 推论 C）；`timeoutMs` 是**生效常量**（不是状态字段） |
| `stratix_task_status` | **state**（状态与摘要）+ **sqlite**（`includeOutput=true` 时的输出全文） | ✅ | 全文不可得时回落摘要并标 `output_truncated=true`；v2 加 `output_source` |
| `stratix_task_cancel` | **state**（取消后的相位、占位 output） | 否 | `previous_status` 是**回读前**的观察值 |
| `stratix_mission_create` | **state**（新编组的 id / phase / unitIds / brief / dependsOn / checkpoints） | 否 | `dropped_units` 是**差分算出的**（请求去重名单 − core 采纳名单）；`auto_confirm_applied` 由相位推得；`blocked_by_dependencies` 用 core 的 `findMissingDependencies` 现算 |
| `stratix_mission_status` | **state**（编组投影 + 名下任务摘要） | 否 | 列表按创建时间倒序，排序在工具侧现算 |
| `stratix_mission_checkpoint` | **state**（最后一条 checkpoint 的 note / at + 计数） | 否 | core 的记账是**静默**的，故回执靠 post 段回读核对 |
| `stratix_chat_send` | **service**（app 层 chat-service 的一轮结果）+ **sqlite**（对话落库表，历史不在返回里） | ✅ | `reply` **不进 WorldState** —— 只靠落库表对账；`sessionId` / `message_id` 由宿主给（拿不到为 null，不编造） |
| `stratix_registry` | **state**（detectedAgents / characters / units） | 否 | 探测结果由 app 层写进 state，本工具**不重跑探测** |

### 6.4 可逆注册

#### 6.4.1 现状对照

**现状：可逆注册在"进程级"已经做到了，在"能力级"没有做到。**

**已经做到的（进程与子系统级）**：

| 事实 | 位置 | 口径 |
|------|------|------|
| core runtime 的 `start()` 返回 **stop 闭包** | `src/core/runtime.ts` | 重复 start 是 **no-op**（返回同一个 stop，不叠加订阅）；stop 撤销三处订阅（`store.subscribe` / `onCommand` / `onWorldEvent`）**并停掉 agentLink**（"连接是外部资源，运行时停了就必须关"） |
| core bus 的订阅返回 `Unsubscribe` | `src/core/bus.ts` | 退订是订阅的对偶动作 |
| app 层服务各有 stop | `task-service` / `progression-service` / `pipeline-service` / `health-monitor` | 口径一致（都返回 stop 闭包）；`progression-service` 的注释把这层要求写成了明文：「返回 stop 闭包（**资源必须可清理**，页面卸载时调用）」 |
| 组合根有**顺序化的关闭链** | `src/stratix-gateway/index.ts` 的 `shutdown()` | `runStep(name, fn)` 逐步执行、**收集错误而不中断**、最后按错误数给退出码；顺序是"先停大脑（`booted.stop()`），再停周边子系统"，`worldSyncEndpoint.close()` 在 HTTP server 关闭之前 |

**没有做到的（能力与注册级）**：

| 缺口 | 事实位置 | 后果 |
|------|---------|------|
| **MCP 工具注册表没有卸载** | `src/stratix-gateway/mcp/registry.ts` | `registerTool` 重名抛错，但**没有 `unregisterTool`**；工具集是静态数组 `DEFAULT_MCP_TOOLS`（`server.ts`），装配即生效，**没有任何卸载路径** |
| **`/mcp` 路由挂上后没有 unmount** | `src/stratix-gateway/index.ts` 的 `app.use('/mcp', ...)` | 目前靠 HTTP server 整体关闭兜住（进程退出场景没问题），但**热重载 / 换装配 / 多实例**场景没有干净的拆法 |
| **MCP server 没有 dispose** | `createMcpServer` / `createDefaultMcpServer` | server 实例不持有需要释放的资源（stdio / HTTP 的连接由传输层管），但**接口上没有"这件事结束了"的表达** |
| **runtime 的 stop 闭包有一处重放风险** | `src/core/runtime.ts` 的 `start()` | stop 闭包把 `stop` 变量置空后，**再次 start 会新建订阅**；此时**重放旧的 stop 闭包**不会误退新订阅（mitt 的 `off` 本身幂等），但会把 `stop` 句柄一并置空 —— 于是 `runtime.running` 报 false，而新那次的订阅**再也拆不掉**（句柄已丢）。典型的"卸载不干净"形态 |

**当前的实际影响有限**（诚实说明）：Stratix 是**单进程常驻**应用，进程退出即一切结束，MCP 工具集是静态的 —— 所以上面几处缺口今天**没有变成线上故障**。它们会在**桥 B（Stratix-as-dsh-plugin，`DSH-INTEGRATION-PLAN.md` §2）**这类"在同一进程里挂载 / 卸载一块能力"的场景里变成真问题 —— 那正是可逆注册模式要解决的场景。

#### 6.4.2 目标语义

**可逆注册（reversible registration）**：**每一次注册都必须配一个 disposer；调用 disposer 之后，系统必须回到注册之前的状态。**

**四条不变式**：

- **R1（注册必带 disposer）**：注册一个东西（工具、订阅、定时器、路由、连接）**必须**同时产出一个 `() => void`。没有 disposer 的注册**不允许**存在 —— "注册了但拆不掉"的东西会随时间累积，且累积在**没人看的那一侧**（MCP 侧正是如此，§3.1）。
- **R2（disposer 幂等）**：同一个 disposer **重复调用**必须安全：第二次是 no-op，不报错、不二次释放、不影响**注册之后**建立的新资源。
- **R3（卸载恢复原状）**：disposer 执行后，被注册对象**从可见面上消失**（`tools/list` 里没有它、路由不再命中、订阅不再回调），且**不留下**它的任何残留（未清的定时器、未关的连接、未退的订阅）。
- **R4（顺序 = 依赖倒序）**：多个 disposer 按**注册的逆序**执行（后注册先拆），且**单个 disposer 抛错不阻断其余 disposer** —— 拆卸失败要**记账并继续**，不能因为一个挂了就让其余全留着。

**何时用 / 何时不用**：**何时用** —— 任何"挂上去的东西将来要摘下来"的场景：MCP 工具注册、传输层路由、总线订阅、定时器、子进程连接、插件装配。**何时不用** —— 进程级常量（`worldStore` 单例、`emitCommand`）**不登记 disposer**：它们与进程同生共死，给它们造 disposer 是虚假的安全感。

**正例**（目标形态 · 伪代码）：

```ts
// ✅ 注册即带 disposer，且 disposer 幂等 + 不误伤后来的注册
const registry = createToolRegistry();
const off = registry.registerTool(myTool);       // ← registerTool 返回 disposer（现状：返回 spec，要改）
off();                                            // 幂等：再调一次是 no-op
```

**反例**：

```ts
// ❌ 反例一：注册了但没有拆法 —— 卸载后工具还在清单里
registry.registerTool(myTool);          // 返回 spec，不是 disposer；没人能把它摘掉

// ❌ 反例二：disposer 不幂等 —— 拆两次就崩
const off = () => { subscription.off(); subscription.off(); };  // 第二次抛错或误伤

// ❌ 反例三：拆卸顺序错了 —— 先拆了提供者，后拆消费者，消费者还在回调
offProvider();   // 先
offConsumer();   // 后  ❌ 应当逆序：offConsumer(); offProvider();
```

#### 6.4.3 迁移草案

**统一 disposer 契约**（本节定死）：

| 项 | 约定 |
|----|------|
| 形状 | `() => void`（同步）；需要异步清理的包一层并由调用方 await |
| 幂等 | 重复调用安全；内部用"已拆卸"标志位保证只拆一次 |
| 错误 | 抛错由**调用方**处理（拆卸链收集错误并继续，R4）；disposer 本身**不吞**错误 |
| 作用域 | 只拆**自己注册的那一份** —— 绝不影响注册之后建立的新资源（R2 的关键） |

**分层落地**（每层的现状 → 目标）：

| 层 | 现状 | 目标 | 动运行时？ |
|----|------|------|-----------|
| **core runtime** | `start()` 返回 stop 闭包（重复 start 是 no-op）；**旧闭包重放会误清新句柄** | stop 闭包改为"**每次 start 一个独立句柄**，各自幂等"；旧句柄重放只拆自己那一次 | ✅ 是（小改，纯 runtime 内部） |
| **core bus** | `subscribe` 返回 `Unsubscribe` | 已符合契约，不动 | ❌ |
| **app 层服务** | 各有 stop 闭包，口径一致 | 统一到 disposer 契约（幂等 + 逆序）；由组合根的关闭链统一驱动 | ✅ 是（小改） |
| **MCP 工具注册表** | `registerTool` 返回 spec；**无 unregister** | `registerTool` 返回 **disposer**（同时仍可拿到 spec —— 兼容现有调用）；新增 `unregisterTool(name)`；注册表支持"一次装配一批 → 一个 disposer 全撤" | ✅ 是（**加不改**：现有 `buildToolRegistry` 的调用方零改动） |
| **MCP 路由 / server** | `app.use('/mcp', ...)` 无 unmount；server 无 dispose | server 暴露 `dispose()`（释放传输层资源）；路由 unmount 与 server dispose 合成一个 disposer，挂进组合根关闭链 | ✅ 是 |
| **组合根关闭链** | 已有 `runStep` 顺序化关闭 + 收集错误 | **保持不变**，只把新 disposer 接进去（先拆消费者、后拆提供者） | ✅ 是（接线） |

**关闭链的目标顺序（依赖倒序）**：

```
① 停止"产生新工作"的源头      （abandoned task requeuer 的定时器）
② 停"消费工作"的子系统        （service runtime / agent runtimes / 编排同步）
③ 拆"对外暴露的能力"          （MCP server dispose → /mcp 路由 unmount → world-sync endpoint close）
④ 关"承载能力的通道"          （HTTP server close）
```

> 现状的关闭链已经是这个顺序（`booted.stop()` → `AgentRuntimeService.stopAll()` → `worldSyncEndpoint.close()` → HTTP server close），目标只是**把 MCP 那两件（server dispose / 路由 unmount）插进第 ③ 步**，其余不动。

**本节不做的事**：不引入 Cordis 或任何插件运行时进 gateway / core（`DSH-INTEGRATION-PLAN.md` §4 明确禁止）—— 借的是"可逆注册"的**语义**，不是它的运行时。

### 6.5 四模式的交叉约束与落地顺序

**交叉约束**（四条模式之间的接口，改一条要看另外三条）：

| 约束 | 说明 |
|------|------|
| **X1 · waterfall 的 post 段依赖 §6.3 的溯源** | post 段要判"落地了没有"，判据必须是**状态事实**（T1）。今天有两处让这条判据打折：① `task_assign` 的落地判据是"同角色 + 同 prompt 差分"，本质是**猜**而不是**对账**（§6.1 缺口 2）；② `origin` 这类审计标注根本不在任何投影面上，post 段无从核对（§6.3 推论 C）。**这两处是同一条链上的** —— post 段想变可靠，得先有 §6.3 的溯源与审计行。 |
| **X2 · seam 的 Provider 能力集依赖 §6.1 的段位** | 端口缺失要在**装配期**可见（S1），前提是"哪些工具需要哪些端口"已经被声明 —— 也就是 §6.1 的 pre 段已经统一（否则"需要的端口"本身就散在各处说不清）。 |
| **X3 · 可逆注册依赖 seam 的 Provider 可替换** | Provider 若写死单例（`worldStore` / `emitCommand` 缺省值），卸载就无从谈起 —— 换一套 Provider 再拆旧的那套，才是"可逆"的完整形态。故 §6.4 的目标形态是"**Provider 可替换 + 注册可拆**"的组合。 |
| **X4 · §6.3 的审计行不得成为第二份真相** | 审计行记"发生过什么"，状态机记"现在是什么"；两者混在一起就是 §3.1 破规（§3.1 原文：MCP 侧自己记一张表，视图就会和战场漂移，而 MCP 是没有人看的那一侧）。审计行**只追加、不查询成状态**。 |

**落地顺序（建议）**：**§6.2 P0/P1（seam 声明位）→ §6.3 P0（字段来源表）→ §6.3 P1（审计行）→ §6.1 P1（pre 段提取）→ §6.1 P2 + §6.3 P3（落地判据 / 变更计数，一起做）→ §6.4（可逆注册）**。

理由：前两步是纯增量与纯文档，把"能力需求"与"字段来源"这两张底表立起来；审计行（P1）是 X1 的上游（没有溯源就没有可靠的 post 段）；pre 段提取（P1）是纯提取、风险最低；post 段改造与变更计数一起做，避免两次动 core；可逆注册放最后 —— 它在当前单进程常驻拓扑下没有真实压力，等桥 B 真的要热挂载时再做，且那时 §6.2 的 Provider 可替换已经就位（X3）。

**这一章的自我约束**：本章**不引入**任何依赖、**不改动**任何运行时代码、**不新增**工具或错误码。§1–§5 的第一期工具面**一字未动** —— 本章的所有内容在评审通过并逐项实施之前，一律视为**提案**。

---

## 附录 A：返回信封与错误码总表

**成功信封**：`{ "ok": true, "data": { /* 工具特有载荷 */ } }`

**失败信封**（四元组 + 可选 `details`（结构化补充，仅有需要的服务码才带；v1.22 起）；MCP 结果 `isError = true`；JSON-RPC 层错误不套此信封）：

{ "ok": false, "error": {
    "code": "character_offline",
    "message": "「Kimi」当前离线，任务无法执行",
    "retryable": true,
    "hint": "等 CLI 恢复在线后重新派单，或换一位在线角色" } }
```

带 `details` 的失败信封（v1.22–v1.25 仅 `character_not_in_active_instance` 一码）：`error` 在四元组**之后**多一个 `details` 对象（该码为 `characterId` / `character_instance` / `active_instance`）；没带它的码**没有这个键**（不是 `null`、不是 `undefined` 占位），信封形状与此前逐字节相同。

v1.28 起（调度代码化 A0）另有三处带 `details`：`unknown_label`（`unknown` —— 不在词表里的标签清单）、`capability_not_found`（`key`）、`stratix_label_define` 移除仍有引用的标签时的 `invalid_arguments`（`label` / `tasks` / `profiles`）；其余的码与其余触发仍**没有这个键**（§2.28–§2.30）。

**`details` 的其它来源（v1.29 起，拉取式认领）**：`no_claimable_task` / `claim_conflict` / `task_not_claimable` 三个码在 `stratix_task_claim` 里也带 `details`（§2.32）—— `reason`（仅 `no_claimable_task`）/ `excluded[]` / `tasks[]` / `next_candidate`，**服务给了哪些就带哪些**，没有可带的就不出这个键（例如提交前复核不通过的 `task_not_claimable`、以及 `stratix_task_heartbeat` 回的同名码都不带）。四元组的键序与位置不变：`details` 仍在 `hint` 之后。

**`details` 的其它来源（v1.30 起，拉取式结局）**：`task_not_held` / `claim_epoch_mismatch` 两码在 `stratix_task_complete` / `stratix_task_fail` / `stratix_task_question` 里带 `details`（§2.34–§2.36）—— `taskId`、`reason`（仅 `task_not_held`：`not_pull` / `not_running` / `no_claim` / `other_worker`）、任务此刻的 `status`。同一批工具回的 `task_not_found` / `wake_ticket_invalid` 不带 `details`。

**`details` 的其它来源（v1.61 起，自循环确认）**：`eval_loop_not_found` / `eval_loop_not_confirmable` / `eval_decision_rejected` 三码在 `stratix_eval_confirm` 里带 `details`（§2.61）—— `taskId`（仅 `eval_loop_not_found`）、`status`（仅 `eval_loop_not_confirmable`：自循环此刻的真实状态）、`reason`（仅 `eval_decision_rejected`：服务拒因原文，如 `approval_stale` 时附 `expectedCommit` / `actualCommit`）。`eval_self_approval_forbidden` / `eval_decision_conflict` / `driver_not_active` 不带 `details`。四元组的键序与位置不变：`details` 仍在 `hint` 之后。

**`details` 的其它来源（v1.46 起，运行中追加指令）**：`task_not_steerable` 带 `details`（`code` = 拒因原文、`reason` = 服务给的原话，见 §2.44）—— 该码的其余触发与其余码仍**没有这个键**。

**`details` 的其它来源（v1.56 起，方案双轨）**：`dualtrack_rejected` 带 `details`（`reason` = 拒因码、`issues` = 逐条结构化事实（派生时非空）、`pending` = 没收尾的轨道清单（合成时非空），见 §2.56 / §2.57）—— 该码的其余触发与其余码仍**没有这个键**。

**错误码总表**（MCP 工具只能使用本表中的码；新增须先改本表）：

| code | 含义 | 可重试 | 典型触发 |
|------|------|--------|---------|
| `invalid_arguments` | 入参不满足 schema 或工具层校验 | ❌ | title 空白 / prompt 超 20000 码点 / origin 非法 / 过滤器取值非法 |
| `unknown_character` | 角色 id 不在名册中 | ❌ | `guardTaskCharacter` → `TASK_MSG_NO_PROFILE` |
| `character_not_in_active_instance` | 角色在档，但不在当前活跃副本的世界态里（被整份替换换出；v1.22） | ❌ | 有界面客户端进了别的副本 / 退到大厅之后，经 MCP 给本副本的角色派单 / 对话（守门只认活跃副本的 `state.characters`）；`state.characters` 与 characters 表两处都没有仍是 `unknown_character`。v1.22–v1.25 仅此一码的失败信封在四元组之外带 `details`（`characterId` / `character_instance` / `active_instance`）；hint =「让界面切回该角色所在的副本，或重启服务（开机会从快照与库整份恢复名册）；不要换 id 重试」 |
| `character_unbound` | 角色未绑定 CLI agent | ❌ | `TASK_MSG_UNBOUND` |
| `agent_not_installed` | 绑定的 CLI 未被检出 | ❌ | `TASK_MSG_NOT_INSTALLED` |
| `character_offline` | 绑定的 CLI 健康监测判离线 | ✅ | `taskOfflineReason(...)` |
| `chat_busy` | 该角色已有对话轮次在跑 | ✅ | chat-service 忙碌锁命中 |
| `task_not_found` | 任务 id 不在状态里 | ❌ | `TaskRejectionCode.not-found` |
| `task_not_cancellable` | 任务不在 `queued` 相位 | ❌ | `TaskCancelOutcome.code='not-queued'` |
| `task_not_steerable` | 这条任务现在不接追加指令 | ❌ | `TaskSteerOutcome` 的非受理分支（`not-running` / `no-active-run` / `already-steering` / `stopping` / `evaluation-active`）—— 失败信封带 `details`（`code` = 拒因原文，`reason` = 服务给的原话）；v1.46 起随 `stratix_task_steer`（§2.44）启用 |
| `task_capacity_exceeded` | 任务队列已满（100） | ✅ | `TaskRejectionCode.limit-exceeded` |
| `driver_not_active` | 当前 driver 不是项目活跃编排者 | ❌ | 外部/内置 driver 未显式接管就派单；v1.32 起读 / 改调度策略（`stratix_dispatch_policy_get` / `_set`，§2.26 / §2.27；SAC FIX2 · A2-2）同样要过这道门 |
| `mission_not_found` | 编组任务 id 不存在 | ❌ | `MissionRejectionCode.not-found` |
| `mission_capacity_exceeded` | 编组任务数已满（100） | ✅ | `MissionRejectionCode.limit-exceeded` |
| `context_capacity_exceeded` | 项目上下文文件（context.md）追加后会超过 2000 码点上限 | ❌ | `ContextFileError` 的 `capacity_exceeded`（`stratix_context_append`，§2.24） |
| `mission_terminal` | 编组任务已收尾（done / cancelled），不再接受该操作 | ❌ | 终态拒绝（`appendMissionCheckpoint` 的终态分支；`stratix_mission_confirm` / `stratix_mission_cancel` 对终态任务同样拒绝，§2.14 / §2.15） |
| `illegal_transition` | 状态机拒绝该迁移 | ❌ | `MissionErrorCode.illegal-transition` / 编组任务相位不对（确认只认 `pending`、撤掉只认没开工，§2.14 / §2.15）/ 需求门未过的人工关单（§2.22，v1.20 过渡口径） |
| `session_not_found` | 会话 id 不存在 | ❌ | `SessionReadPort.readSession` 回 null（`src/app/services/persistence/session-reader.ts:44`）/ `SessionRejectionCode.not-found` |
| `unsupported_kind` | 该类会话不支持此操作 | ❌ | 会话 kind 不在工具面允许的集合内（`stratix_session_interrupt` / `stratix_session_resume` 只认 `peer_chat`，见 §2.12 / §2.13） |
| `dispatch_policy_invalid` | 调度策略内容不合规（逐字段的问题清单按「；」拼在 `message` 里，不带 `details`；v1.27） | ❌ | core 的 `validatePolicy` 判不合法（`DispatchPolicyError` 的 `invalid_policy`，`stratix_dispatch_policy_set`，§2.27）：缺必填字段 / 不认识的字段 / 引用不存在的池 / 数字不是正数 / `priority.default` 为空等；策略文件与审计账本都不动 |
| `unknown_label` | 标签不在受控词表里（v1.28） | ❌ | `stratix_label_define` 移除词表里没有的标签；`stratix_worker_profile_set` 的 `patch.labels` 里有词表外的标签（§2.28 / §2.30）。失败信封带 `details.unknown`（不在词表里的标签清单）；hint =「先用 stratix_label_define（action=list）查词表；要用的标签还没定义就用 action=add 加进去，或改成已有的标签」。why 单列一码而不并进 `invalid_arguments`：模型据此去把标签加进词表（或换成已有的），而不是把自己的标签改一改再撞一次同样的墙 |
| `capability_not_found` | 能力登记表里没有这个 key（v1.28） | ❌ | `stratix_capability_get` 带 `key` 读而登记表里没有这条记录（§2.29）。失败信封带 `details.key`；hint =「用 stratix_capability_get（不带 key）列全部记录确认 key 的写法；新 worker 用 stratix_worker_profile_set 登记」 |
| `unknown_pool` | `patch.pool` 不是调度策略里已有的池名（v1.31） | ❌ | `stratix_worker_profile_set` 的 `patch.pool` 给了非 null 的值、却对不上 `stratix_dispatch_policy_get` 看到的 `pools`（§2.30）。失败信封带 `details.pool`；hint 按 pools 配置形态自解释（v1.73，task_1797401552356_26）：pools 未配置 ⇒ 指路「先在 dispatch-policy.json 配 pools 再设画像」；有 pools 但键不命中 ⇒ 列出现有池名（码位序，超 300 码点截断）并指路 stratix_dispatch_policy_get / _set。两种形态码 / message / details / retryable 逐字不变（hint 是文案层） |
| `no_claimable_task` | 没有可认领的任务：待领池里没有排队的拉取式任务，或全被排除（v1.29） | ✅ | `stratix_task_claim` 的 `PullClaimOutcome.code='no_claimable_task'`（§2.32）；`details.reason` = `no_candidates` / `all_excluded`，`details.excluded` 逐条给排除原因（`dependency_unmet` / `scope_conflict` / `held_for_other`），`details.next_candidate` = `null` |
| `claim_conflict` | 票面上的任务已被别的 worker 领走或占住（v1.29） | ✅ | `stratix_task_claim` 的 `PullClaimOutcome.code='claim_conflict'`（§2.32）；`details.tasks` 给票面任务的逐条去向，`details.next_candidate` 给此刻最合适的下一条（没有 = `null`） |
| `wake_ticket_invalid` | 唤醒票无效：票未知 / 已过期 / 已回收，或与同时给出的 `workerId` 不是同一个 worker（v1.29） | ❌ | `stratix_task_claim` 的 `PullClaimOutcome.code='wake_ticket_invalid'`（§2.32）；不带 `details` |
| `task_not_claimable` | 任务当前不可认领：票面的任务都领不了且不是被人拿走（依赖未满足 / 写范围互斥 / 已不在排队），或提交前复核不通过；续租时 = 不是认领持有中的拉取式任务，或租约已过期（v1.29） | ❌ | `stratix_task_claim`：`PullClaimOutcome.code='task_not_claimable'`，以及 `TaskClaimOutcome.code` 的 `not-claimable` / `illegal-transition` / `not-found`（`src/core/task/manager.ts` 的 `claimTask`）；`stratix_task_heartbeat` 的 `PullHeartbeatOutcome.code='not-claimable'`（§2.33）。认领时带 `details.tasks` / `details.next_candidate`（提交前复核不通过的那种不带）；续租时不带 |
| `task_not_held` | 任务不在调用方持有的在办拉取式任务里：不是拉取式任务 / 不在 `running` / 没有认领记录 / 在别的 worker 名下（v1.30） | ❌ | `stratix_task_complete` / `stratix_task_fail` / `stratix_task_question` 的持有校验（`core/task/worker-result.ts` 的 `adjudicatePullTaskHolder`，§2.34）；`details.taskId` / `details.reason` / `details.status`；文案不泄露持有者是谁。why 单列一码：模型据此分清「换一条」（归属不对）和「重新领这一条」（租约过期，见下一码） |
| `claim_epoch_mismatch` | 认领 epoch 对不上：租约已过期（`claimEpoch` 已递增），旧 epoch 的结局一律作废；或入参 `claimEpoch` 与认领记录不符（v1.30）；或认领记录带 epoch 而入参 / 唤醒票 / 作用域令牌一处都没给到（v1.32 起：fencing 必选） | ❌ | 同上三件工具的持有校验（认领记录上落了 `expiredAt`）；`details.taskId` / `details.status`；hint =「重新用 stratix_task_claim 认领这条任务后再报结局」 |
| `wake_receipt_mismatch` | 唤醒票绑定的任务与这次认领要对上的任务不一致：回执作废、票未消费（v1.37，SAC FIX5 · R4-01 回执唯一绑定） | ❌ | `stratix_task_claim` 的 `PullClaimOutcome.code='wake_receipt_mismatch'`：票面带了 `bindTaskId`（泵点名的那条首选任务），而认领此刻要回的是另一条在办任务的回执（§2.32）。why 单列一码：worker 据此知道错在票侧（票是编排方签的），该做的是向编排方报告换票，而不是换条任务硬干、也不是拿同一张票反复重试；不带 `details` |
| `goal_not_found` | 任务不存在或没有挂 goal（v1.41） | ❌ | `stratix_goal_get` / `stratix_goal_propose` / `stratix_goal_advance`（§2.38–§2.40）；goal 是任务的可选字段，没有 = 没挂。hint =「goal 是任务上的可选字段：确认 taskId 没写错；没挂 goal 的任务先用 stratix goal set 挂载（CLI），或换一条带 goal 的任务」。why 单列一码：模型据此去挂 goal 或换任务，而不是对着一条普通任务反复重试 |
| `goal_not_climbing` | goal 已不在爬山相位（v1.41） | ❌ | 同上三件工具对终态 goal（`converged` / `stalled` / `aborted`）的调用；失败信封带 `details.phase`（具体相位）。hint =「终态 goal 不再推进，读 goal_get 照实回报即可」。why 单列一码：模型据此停止推进（终态不是错误现场，是爬山的正常终点） |
| `goal_evidence_unreadable` | 证据文件读不了或形状不对（v1.41） | ✅ | `stratix_goal_advance` 的 `gateResultRef` / `reviewVerdictRef`：文件不存在、不是 JSON、顶层没有布尔 `passed`（门禁证据）或过不了 C08 verdict 校验（评审证据）；失败信封带 `details.ref`。hint =「details.ref 是读不了的文件：确认路径存在且可读；门禁证据要是一份带布尔 passed 的 JSON（gates.json），评审证据要过 C08 verdict schema」。why 单列一码：换有效证据重试可成功，与终态拒绝（不可重试）分码 |
| `program_not_found` | program 不存在（v1.44） | ❌ | `stratix_program_get` / `stratix_program_advance`（§2.42 / §2.43）；program 是 W4 的独立实体（programs 表），id 只来自 `stratix_program_create` 的建档回执。hint =「确认 programId 没写错；还没有就先 stratix_program_create 建档」。why 单列一码：模型据此去建档或换 id，而不是对着一串编好的 id 反复重试 |
| `program_not_climbing` | program 已不在推进相位（v1.44） | ❌ | 同上两件工具对终态 program（`converged` / `stalled` / `aborted`）的调用；失败信封带 `details.phase`（具体相位）。hint =「终态 program 不再聚合推进，用 stratix_program_get 照实读快照即可」。why 单列一码：模型据此停止推进（终态不是错误现场，是编组的正常终点） |
| `program_evidence_unreadable` | 人审证据文件读不了或形状不对（v1.44） | ✅ | `stratix_program_advance` 的 `humanReviewRef`：文件不存在、不是 JSON、顶层没有布尔 `passed`；失败信封带 `details.ref`。hint =「details.ref 是读不了的文件：确认路径存在且可读；人审证据要是一份顶层带布尔 passed 的 JSON（可选 at 毫秒时间戳）」。why 单列一码：换有效证据重试可成功，与终态拒绝（不可重试）分码 |
| `dualtrack_rejected` | 双轨操作被拒（v1.56；§2.56 派生 / §2.57 合成） | ❌ | 派生时 = 轨道计划不合法（轨道数越界 / 标签重复 / 角色不在册 / **agentKind 撞车** / 共享 brief 四段不全 / 父任务已收尾或已是双轨）；合成时 = 这条编组任务不是双轨派生的，或还有轨道没收尾。失败信封带 `details`（`reason` = 拒因码、`issues` = 逐条结构化事实）。hint =「按 details 里的逐条理由改：轨道计划不合法就换角色（双轨要求不同模型族）或补齐共享 brief 四段；不是双轨就先经 `stratix_mission_dualtrack` 派生；轨道没收尾就等它跑完再合成」。why 单列一码而不并进 `invalid_arguments`：入参形状对 ≠ 语义上能双轨 —— 「两条轨道用了同一个模型族」「轨道还没跑完就急着合成」都不是改参数能解决的 |
| `fanout_blocked` | 任务树扇出超上限，入队被拦（v1.43） | ❌ | `stratix_task_enqueue` 带 `missionId` 的入队：任务树深度超上限（`details.reason = 'depth'`，缺省 3 层，新节点深度 = 父深度 + 1）或父任务名下活跃子任务数超上限（`details.reason = 'fanout'`，缺省 8 个，同 mission 的非终态任务计数）；失败信封带 `details.missionId` / `reason` / `limit`（撞上的那条）/ `depth_of_parent` / `active_siblings`，并发一份 `fanout_blocked` 副驾事件。hint =「砍枝或提额：收掉父任务下的活跃子任务、或把任务挂到更浅的父任务（上到根）上；确要放宽就经 stratix_dispatch_policy_set 调高 fanout 上限（details.limit 是撞上的那条），再重新入队」。why 单列一码：拦的是**树上这个位置**而不是参数写错了 —— 模型据此去砍枝（收子任务 / 挂更浅的父任务）或提额，而不是原样重试 |
| `eval_loop_not_found` | 这个任务 id 名下没有评估-优化自循环（v1.61） | ❌ | `stratix_eval_confirm`（§2.61）：`decideForTask` 按任务寻址读不到自循环（`getForTask` 回 null）；失败信封带 `details.taskId`。hint =「确认 taskId 没写错；自循环的 taskId 以 needs_you 投影或 stratix_copilot_status 的 eval_loop 条目为准」。why 单列一码：模型据此去核对 id，而不是对一条普通任务反复重试 |
| `eval_loop_not_confirmable` | 自循环此刻不在等副驾裁决（v1.61） | ✅ | `stratix_eval_confirm`（§2.61）：自循环状态不是 `needs_driver`，或没有待确认的 driverAction —— 可能已被确认收尾、还在跑、或归了人工通道；失败信封带 `details.status` = 当前的真实状态。hint =「先 stratix_copilot_status 看自循环现在的状态：还在跑就等下一次确认点；已收尾就读最终状态；归人工就转人审」。why 单列一码：这是**时序**拒绝而不是参数错误 —— 换个时刻重试可能就到了下一个确认点 |
| `eval_self_approval_forbidden` | 实现者不能冒充副驾确认自己的自循环（v1.61） | ❌ | `stratix_eval_confirm`（§2.61）：入参 driverId（或此刻的活跃副驾）就是这条自循环的实现者本人 —— 「自己做的自己批」不分裁决一律拒。why 单列一码：这是**利益冲突**守门，与「你不是确认者」（`driver_not_active`）分码 —— 模型据此知道换谁来都没用，必须由另一位副驾裁决 |
| `eval_decision_conflict` | 自动副驾确认在途，或上一份副驾决策正在续作（v1.61） | ✅ | `stratix_eval_confirm`（§2.61）：确认请求登记时的活跃副驾带 `automatic=true`（自动副驾在途），或服务正在按上一份决策续作自循环；不带 `details`。hint =「自动回执通道与人工确认不并发：稍后重试；若确认点已被自动回执消费，会回 eval_loop_not_confirmable」。why 单列一码：与 `eval_loop_not_confirmable`（确认点已不在）分码 —— 冲突时确认点还在，等一等重试可能成功 |
| `eval_decision_rejected` | 服务拒了这份副驾裁决（v1.61） | ❌ | `stratix_eval_confirm`（§2.61）：裁决交到了服务落点但被语义拒绝 —— 确认点配对不符（如 merge_confirmation 点上给 continue）/ 追加预算非法 / `approve_merge` 的 `headCommit` 与被复核 commit 不一致（`details.reason = 'approval_stale'`）；失败信封带 `details.reason` = 服务拒因原文。hint =「按 details.reason 改：确认点配对不符就换该点受理的 decision；approval_stale 就先 stratix_copilot_status 读现场 commit 再重新确认」。why 单列一码：裁决已到达服务层，拒绝原因是**裁决内容**而不是调用时机 —— 与 `eval_loop_not_confirmable`（时机不对）分码 |
| `write_caller_required` | 写面工具缺调用方身份 / 身份不在端点名单（v1.71；§4.5 caller-guard） | ❌ | 配置了 `STRATIX_MCP_CALLER` 的部署上，写面工具（`readOnly === false`）的调用没带 `Authorization: Bearer <调用方身份>`（缺失）或身份不在名单内（不认）；失败信封带 `details.required_config` / `details.tool`。hint =「带 `Authorization: Bearer <调用方身份>` 头重试；服务端用环境变量 STRATIX_MCP_CALLER（逗号分隔的调用方名单）配置可接受的身份；只读工具不受影响」。why 单列一码而不并进 `invalid_arguments`：invalid_arguments 是「参数形状不对」（schema 门），这一码是「调用方是谁没说清」（身份凭据层面）—— 模型据此去**带身份头重试**或找运维配 `STRATIX_MCP_CALLER`，而不是改参数原样重发。只在 `tools/call` 入口由 caller guard 抛出（未配置名单的部署没有这道门），不是任何工具自己声明的码；受理的写面调用入缺口账本（`write_call_accepted`，tool = 工具名::身份） |
| `internal_error` | 内部异常 | ✅ | 工具**主动判定**的内部失败：数据面端口未接（`sendChatRound` / `readSessions` / `requirementGates` / `dispatchPolicy`）、命令没人接管、状态在操作中消失、调度策略文件读不出来或写盘 / 记审计失败（§2.26 / §2.27） |
| `task_scope_violation` | 带作用域令牌的调用越出了它绑定的那一个任务（中央 scope guard，§4.5；SAC A3） | ❌ | 工具不在作用域白名单 / `stratix_task_claim` 带 `claim:true`（或不传 `claim`）/ `taskId`（或 `taskId`）与令牌绑定的任务不符 / 按任务寻址的工具没带 `taskId` / 作用域令牌过期、已吊销、没签发过或校验不了。只在 `tools/call` 入口由 guard 抛出，不是任何工具自己声明的码；`message` 说清是哪几条不满足 |

**协议层错误（JSON-RPC error，不套失败信封）**：失败发生在"帧进不来 / 方法不在 / 崩了"这一层，不套上面的信封，直接回 JSON-RPC error 帧（错误码与触发点见 [§4.4 传输层错误信封](#44-mcp-server-的接入方式)）：

| JSON-RPC code | 含义 | 典型触发 |
|---------------|------|---------|
| `-32700` | Parse error | 请求体不是合法 JSON / 顶层是裸标量（合法 JSON，但顶层不是对象/数组） |
| `-32600` | Invalid Request | 帧不是合法 JSON-RPC 2.0 请求 / body 为空 / body 超限 / `Content-Type` 不是 `application/json` / `Accept` 未包含 `application/json` / `GET /mcp` |
| `-32601` | Method not found | 未知方法 |
| `-32602` | Invalid params | `tools/call` 缺工具名 / 未知工具 |
| `-32603` | Internal error | 工具抛未捕获异常 / 传输层兜底 |

**边界**：`internal_error`（信封）与 `-32603`（JSON-RPC error）的分界是**谁判定的** —— 工具主动判定并给了下一步（"端口没接""命令没人接管"）→ 信封 + `internal_error`；没人判定、只是崩了 → `-32603`。把崩溃包成 `internal_error` 会让 agent 误以为是业务拒绝。

**错误语义约定**：`message` 是**面向人的一句话**（可直接转述给用户），不是堆栈；`hint` 是**面向模型的下一步**（该调什么、该改什么、该等什么）；`retryable` 只表达"同样的输入重试是否可能成功"（如离线恢复后重试），不表达"该不该重试"（该不该由模型按场景判断）。

---

## 附录 B：description 写作模板

```
<动词短语开头，说明这个工具做什么>。
何时用：<解决 agent 的哪类决策点；典型场景 1~2 个>。
何时不用：<相近但该用别的工具的场景，点名正确工具>。
边界：<相位限制 / 上限 / 缺省值 / 截断行为 / 并发限制>。
错误：<可能出现的错误码及其含义与可重试性>。
```

**样例（`stratix_task_cancel` 的 description 原文）**：

> 取消或停止一条角色任务：排队中的直接撤掉；在跑的**受控停止**（真的叫停 CLI 进程）。
> 何时用：派错了单、任务不再需要（排队中 → 撤掉）；任务卡住 / 长时间没产出，想让它停下来（在跑 → 受控停止）。
> 何时不用：任务已终态 —— 历史不改写（回 `task_not_cancellable`）；要停一条**评估自循环** —— 自循环走既有 evaluation halt，本工具不代劳、也不冒名。
> 边界：`queued` → 撤掉（`output` 恒为「任务在排队时被取消」）；`running` / `awaiting_approval` → 受控停止（中止那一轮 → CLI 进程树被杀 → 按既有语义收尾为 `failed`，不新增状态；现场保留；角色占位释放后同角色队列继续跑）；停止需要当前副本的活跃 driver 身份；重复停止幂等（`idempotent=true`）；挂着进行中的评估自循环时拒绝普通停止，自循环状态读口不可用时同样拒绝（确认不了就不停）。
> 错误：`task_not_found` / `task_not_cancellable` / `driver_not_active` / `invalid_arguments` / `internal_error`（本进程没有执行环，或自循环状态读口不可用）。

**反例**："取消任务。" —— 没有何时用、何时不用、边界与错误，模型不知道"running 能不能取消"，只能试。"取消一个还没开始执行的任务，如果任务已经在运行将会返回错误。" —— 有边界，但没有**错误码**、没有可重试性、没有"何时不用"。

---

## 附录 C：新工具评审清单

评审逐条打勾，任一条不过则退回。

**命名与粒度**：名称为 `stratix_<域>_<动词>_<资源>`，`snake_case`，无点号、无驼峰；一个工具只做一个动作，无 `action` / `op` / `mode` 这类万能枚举参数；动词取自 §4.2 受控词表（或已在该节登记），域已在 §4.2 域表登记（新增域也要登记）。

**描述**：四要素写全（何时用 / 何时不用 / 边界情况 / 错误语义）；明确点名"何时不用"时该用的正确工具；边界写明上限、缺省值、截断行为、相位限制；错误段列出本工具的错误码与可重试性。

**Schema 与返回**：`inputSchema` 是合法 JSON Schema 且必填项最少、都是真必填；每个参数带 `description`，有上下界的写明 `minimum` / `maximum` / `maxLength` / `maxItems`；无参工具的 schema 是 `{"type":"object","properties":{},"additionalProperties":false}`；成功返回是**受理回执**（含标识 + 状态 + 查法 `poll`），不是裸 `ok`；只读工具返回可直接使用的结论，写工具返回回执；默认响应 ≤ 约 800 token，大字段默认摘要、展开按需；列表返回带 `returned` / `total` / `truncated`。

**一致性与边界**：写操作落到既有 `HudCommand` 或既有 app 层服务，不新增状态、状态机、持久化表；违反的状态机约束在 description 里写明（如"仅 queued 可取消"）；错误码全部取自附录 A 总表，未新增码；不触碰 §3.3 的禁区（渲染层 / Electron 生命周期 / 文件系统 / 流式推送）；与现有工具不重叠（重叠说明该合并进已有工具，而非新开一个）。

**测试与文档**：schema 快照测试在位；成功路径 + 每条声明错误码的错误路径 + 边界用例齐备；写工具有一条"重复调用被状态机拒绝"的用例；本规范 §2 / §4.2 / 附录 A 与实现**同一个 PR** 更新。
