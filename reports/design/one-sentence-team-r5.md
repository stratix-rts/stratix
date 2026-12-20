# 一句话建队 R5 片一（服务端 MCP 工具面）· 设计说明（task_1797772802273_4 · 2026-12-20）

> 权威口径：`docs/AGENT-LOOPS.md` §2（产品形态）/ §3（护栏清单）与 §5 M2；
> 工具契约：`docs/MCP-SPEC.md` §2.74（新工具）+ §4.2（域登记）+ §5.5（v1.87 演进行）；
> 术语：`docs/UBIQUITOUS-LANGUAGE.md` §7b。
> 本文件只讲**这一刀切在哪、为什么这么切、舍了什么**；实现细节看代码，证据看 `reports/live/`。

---

## 0. 开工时的位置与分支

```
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797772802273_4/worktree
stratix/task_1797772802273_4
```

基线 = `origin/master`（b4771343），开工前 `git fetch origin && git merge origin/master` ⇒ **已是最新**。

---

## 1. 开工时的现状（先读代码，再动手）

M2「一句话建队」此前已经有**三条**成熟链路，本单**只缺第四条**（服务端工具面）：

| 已有能力 | 位置 | 状态 |
|---|---|---|
| 意图匹配器（四模板 + 结构化兜底） | `src/app/services/team-intent-matcher.ts` | 有 |
| 团队预览服务（零写预览 → 显式确认才逐字执行 plannedCommands） | `src/app/services/team-preview-service.ts` | 有 |
| 护栏合同（落世界态 + 读回口） | `src/app/services/team-guardrail-contract.ts` + `/api/team-guardrails` | 有（R4） |
| REST 端点（预览 / 确认） | `src/stratix-gateway/api/routes/team-previews.ts` | 有 |
| 界面向导（`<strat-team-wizard>`） | `src/hud/components/team-wizard/` | 有（**本单禁碰**） |
| **MCP 工具面** | —— | **缺** ← 本单补这一条 |

缺口的具体形状：外部 agent 在 MCP 工具面**看不到**「建队」这件事 —— 想要一支队，只能一句句
手工调 `stratix_character_create`，再自己拼 `stratix_mission_create`。M2 的产品承诺（「小白只需要
选一句人话」）在**服务端驱动面**上是空的。

---

## 2. 设计：一件工具，三件事

`stratix_team_create` 只做三件事，其余全部**复用既有生成链**：

```
  一句话 goal
     │
     ├─① 翻译成队形模板 id ────────── 意图匹配器（team-intent-matcher）
     │                                 + 缺省三件套（认不出时的默认形态）
     │                                        │
     │                                        ▼
     ├─② 适配宿主 ──────────────────── 既有团队预览服务（team-preview-service）
     │     · 建档   ← HudCommand.character.create
     │     · 立编组 ← HudCommand.mission.create
     │     · 开工   ← HudCommand.mission.confirm
     │                                        │
     └─③ 翻译成 MCP 回执 ──────────── snake_case（与既有工具同款）

  落点：角色进名册（+战场单位）· 编组任务进世界态（brief 带护栏合同块）
```

### 2.1 为什么是「复用」而不是「另写一套」

队形解析 / 拟名 / 人设 / 护栏 / plannedCommands 这五件事**已有唯一事实源**
（`team-preview-service` + `team-intent-matcher` + `team-guardrail-contract`，R1–R4 四刀跑出来的）。
本单若在 MCP 层另写一份，立刻就有**两份规则**（拟名怎么去重、护栏数值取哪个常量、人设怎么拼），
而漂移**没人会发现** —— MCP 是没有人看的那一侧。这正是仓里反复点名的反模式。

⇒ 本单的增量只有三样：**模板 id 的翻译**、**宿主适配**、**回执翻译**。

### 2.2 零写 / 写面：为什么不是两件工具

| 方案 | 好处 | 代价 |
|---|---|---|
| 两件工具（`team_plan` + `team_create`） | 「一个工具只做一个动作」（§1.1） | 需要**跨调用**的预览 id 存储 ⇒ 新增状态源（与 §3.1「投影而非新功能层」冲突） |
| **一件工具 + `confirm` 旗标**（本单选它） | 计划是**确定性**的（同一句话 + 同一名册 ⇒ 同一份计划）⇒ 调用方可以先 `confirm=false` 看计划、再 `confirm=true` 落盘，两次各自重新规划即可 | 一个工具带「建 / 不建」两种语义（`stratix_dispatch_policy_set` 的 `confirm` 同款先例） |

**幂等**：agent 会重试同一句建队指令 —— 没有防护，重试就会**再建一支队**（拟名带后缀，名册里多出
「工人一一」这种怪名字）。⇒ 工具面带一份**有界**幂等台账（32 条 FIFO 淘汰）：同一个
`idempotency_key` 第二次调用**回放首次回执**、不再建第二支队。台账有界 ⇒ 内存不随调用数增长
（性能硬约束：数据会无限增长吗 ⇒ 不会）。

### 2.3 护栏怎么落进世界态

复用 R4 的合同块机制：合同（`[team-guardrails-v1] {json}`）随编组任务的 `brief.constraints` 落进世界态 ⇒
重启后仍读得回（`GET /api/team-guardrails/:missionId`）。**本单没有新增任何存储面**、没有动 `src/core/**`。
允许写范围**刻意为空**（仓内铁律：白名单须按任务真实目标与项目实际结构给定，不得虚构默认值）。

### 2.4 队形怎么选（`formation` 入参）

| 取值 | 口径 |
|---|---|
| `auto`（缺省） | 从**目标句**里认（四类向导模板的信号词）⇒ 认出的那一档；**认不出 ⇒ 缺省三件套**（一名工人 + 一名复核者 + 一名编排者），回执标 `template_source = default-trio` |
| `implement-review-copilot` | 显式要缺省三件套 |
| `step-by-step` / `parallel` / `orchestrator-workers` / `evaluator-optimizer` | 显式要四类向导模板之一 |

**认不出模板不是失败**：MCP 工具面的调用方给的是**目标**，不是「我要哪种队形」—— 硬拒等于把
「一句话」的承诺退化成「用户也得会挑模板」。但**不硬猜**：回执如实标出队形是怎么来的
（`template_source` 三值：调用方指定 / 从句子里认出来的 / 默认三件套）。

### 2.5 硬前置（如实说清，不假装零前置）

建队要一个**活跃 driver**（确认者）与**非空名册**（拟名查重 + 绑定 CLI 从现有名册继承）——
这是**既有生成链**的守门（`team-preview-service` 的 `no-driver` / `no-orchestrator`），本工具只是把它
翻译成 MCP 错误码（`driver_not_active` / `invalid_arguments`）并在工具描述里写明。

---

## 3. 取舍表（本刀舍了什么）

| 取舍 | 选择 | 为什么 |
|---|---|---|
| 生成链 | **复用**既有团队预览服务 | 两份规则必然漂；MCP 是没人看的那一侧，漂移不会被发现 |
| 工具粒度 | 一件工具 + `confirm` 旗标 | 计划确定性 ⇒ 不必引入跨调用的预览 id 存储（新状态源） |
| 认不出模板 | 落**缺省三件套** + 如实标来源 | 「一句话」的产品承诺；不硬猜 ⇒ 来源必须标出来 |
| 幂等 | 有界台账（32 条 FIFO） | agent 会重试；台账无界 ⇒ 内存随调用数增长 |
| 错误码 | **零新增**（复用 `invalid_arguments` / `driver_not_active` / `internal_error`） | 附录 A 总表是跨边界契约；能复用就不扩 |
| 域 | 新开 `team` 域（动词取既有受控词表的 `create`） | 「建队」与既有 `character` / `mission` 域都不是同一件事；动词不扩词表 |
| UI / 基地入口 / A-B 评审 | **留片二**（SPEC 划走） | 本单只做服务端工具面；碰 hud/electron 是合同禁区 |

---

## 4. 这一刀**不做**什么（边界）

- **不改 `src/hud/**`、`src/electron/**`**（合同禁区；片二做 UI 入口与 A-B 评审）。
- **不改 `src/core/**`、`packages/**`、`vendor/**`、`package.json`**。
- **不新增存储面**：护栏合同落在既有 mission brief 上；角色落在既有 `characters` 表。
- **不新造写面**：建档 / 立编组 / 开工全是既有 `HudCommand`。
- **不伪造演示数据**：`reports/live/2026-12-20-team-wizard-r5/` 下每一条都是真机回执原件。
- **不虚构允许写范围**：白名单空就是空（并在屏上/回执里如实说「未预设」）。

---

## 5. 真机走通的样子（本单证据）

一句话 → 队形 → 三名角色 → 护栏合同落世界态（读回逐字一致）→ 派**真**任务走完全链 → 注册表可见：

| 环节 | 证据 |
|---|---|
| MCP 注册表露出新工具 | `reports/live/2026-12-20-team-wizard-r5/tools-list.json`（tool_count 77） |
| 一句话 → 零写计划 | 同目录 `team-plan.json`（队形 3 人 / 护栏 5 条命令 / 白名单空） |
| 一句话 → 建队 | 同目录 `team-build.json`（3 个角色 id + 战场单位 id + 编组 id + phase=running） |
| 队伍可见 | 同目录 `registry-after.json`（4 名角色）+ `mission-status.json`（世界态里的编组任务） |
| 护栏合同读回 | 同目录 `team-guardrails-readback.json`（与计划逐字一致） |
| 生成的角色可接单 | 同目录 `task-assign.json` / `task-status.json` / `task-result.json`（真 `cat hello.txt` 输出、exit 0、写范围 passed） |

---

## 6. 已知缺口（诚实清单）

1. **看板截图未在本单重取**：本片只做服务端工具面；看板（任务卡 + 项目抽屉）的取证页沿用 R4 的
   （同一套真组件 + 真数据）；本单的服务端证据是**注册表 + 世界态 + 护栏读回**三条数据面。
2. **「网关重启后合同仍读得到」未实测**：合同写在 world-snapshot.json（与既有 mission 同一落点），
   但本单没有真的重启网关再读一次 —— **推断，不是实测**（与 R4 同一诚实口径）。
3. **多副本没覆盖**：真机走查只在默认沙盒（`wsp_sandbox`）一个项目里做过。
4. **建队不是零前置**：要有活跃 driver 与非空名册（与界面向导同一套守门）。
