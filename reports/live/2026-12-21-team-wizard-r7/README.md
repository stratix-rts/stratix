# 一句话建队 R7 返修 —— 真机链补跑证据（task_1797784933863_51）

> 本目录是 **R7 在自己任务工区里补跑**的真机证据：把 R5/R6 的真机链在**本单交付的代码**
> （HEAD = `79dbd534`）上**重跑一遍**，补上「证据取自旧构建（`5d706f3c`）⇒ 交付件未被真机覆盖」
> 这一缺口。
> R5 的原件在 `reports/live/2026-12-20-team-wizard-r5/` 与 `-r5-cont/`（**未改动、未伪造**）。

---

## 0. 跑在哪、跑的是谁（不碰 owner 实例）

| 项 | 值 |
|---|---|
| 工区 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797784933863_51/worktree` |
| 分支 | `stratix/task_1797784933863_51`（HEAD = `79dbd534b06c311b9a88ba1ee8b331b438febcc8`） |
| 数据目录 | `STRATIX_DATA_DIR=/tmp/stratix-r7-run2`（**本单独占**；沙箱的 `execution/` 只有 `data`/`logs` 两个子目录可写，故用 `/tmp`） |
| 日志目录 | `STRATIX_LOG_DIR=<本单 execution>/logs`（本单独占） |
| 端口 | HTTP `7634` / WS `7635`（**避开共享开发端口 7523/7524/7525**；那三个在本单开工时为空闲） |
| 被跑的构建 | `health.json` 的 `commit` = `79dbd534…`；`world-snapshot.json` 的 `server.build` = `79dbd534…` ⇒ 跑的就是**交付件本身** |
| owner 实例 | **未触碰**：本单不连、不写、不读 owner 的 dev 检出与数据目录（根文件系统只读 + 路径白名单） |

启动命令（一条，后台常驻到取证结束）：

```
PORT=7634 WS_PORT=7635 BIND_ADDRESS=127.0.0.1 \
STRATIX_DATA_DIR=/tmp/stratix-r7-run2 STRATIX_LOG_DIR=<本单 execution>/logs \
node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts
```

`task-engine` 走**本工作区的 dist**（`health.json.build.taskEngine.packageDir` =
`<本单 worktree>/packages/task-engine`，`sourceFingerprint` 与 `distFingerprint` 同为
`51ce4ec9…` ⇒ 源码与产物一致，非陈旧 dist）。

---

## 1. 逐条对照验收（四项，全部在本单交付件上实测）

| 验收项 | 证据文件 | 实测结果 |
|---|---|---|
| **MCP 注册表露出新工具** | `tools-list.json` | `tools.length = 77`；`stratix_team_create` **在册且唯一**、且是**清单末位**；无重名 |
| **生成队入 stratix_registry 与看板数据** | `registry-after.json` / `world-snapshot.json` | 名册：`characters = 4`、`units = 4`（seed 角色「老王」1 名 + **生成队 3 名**）；看板 `totals = {units:4, missions:1, tasks:1, characters:4}`，编组任务 `running`、任务 `completed` |
| **护栏默认值落 world_state 可读回** | `team-guardrails-readback.json` | `GET /api/team-guardrails/mission_1797786761320_1` ⇒ `wipLimit=2`、验收命令 **5** 条、`allowedPaths=[]`（**刻意空**）、禁改路径 **5** 条 —— 与 R5 原件**逐字同形** |
| **生成角色接真实测试任务走通全链** | `task-assign.json` / `task-status.json` / `task-result.json` | 任务落在**生成队成员**「把登录页重做一遍工人」（`character_1797786761314_3`，非 seed 角色老王）上；真 CLI 跑完 ⇒ `status=completed`、`changedFileCount=1`（`r7-live.txt`）、验收 `cat r7-live.txt` **exit 0 / stdout="hi-r7\n"**、`writeScope=passed`、`g2=passed`（g2 基线 commit = `79dbd534` = 交付件 HEAD） |

---

## 2. 本次补跑的动作序列（原件回执，零伪造）

| # | 调用 | 回执要点 |
|---|---|---|
| 1 | `stratix_driver_claim` | `instance=wsp_sandbox`、`driver=r7-worker`（`previous_driver=ui-copilot`） |
| 2 | `stratix_character_create` | 建 **seed 角色**「老王」（名册为空 ⇒ 建队工具的前置条件之一） |
| 3 | `stratix_team_create`（`confirm` 缺省 = **零写**） | `status=planned`；「把搜索页也顺手做掉，你看着分工」⇒ 队形 `orchestrator-workers`、`template_source=goal-signal`（**从句中认出**，不是缺省档）；护栏 `wip_limit=2`、验收命令 5 条、`allowed_paths=[]`、禁改 5 条；`planned_commands` = 建档 ×3 + 立编组 |
| 4 | `stratix_team_create`（`confirm=true`） | `status=succeeded` ⇒ **生成队 3 名**（编排者/工人/复核者）+ 编组任务 `mission_1797786761320_1`（`running`）；「把登录页重做一遍」句中**认不出**建队方式 ⇒ 落缺省三件套、`template_source=default-trio`（**如实标队形怎么来的**） |
| 5 | `GET /api/team-guardrails/:missionId` | 护栏合同**落进 world_state 可读回**（见上表） |
| 6 | `stratix_task_assign` | 派给**生成队成员**「把登录页重做一遍工人」，`mission_id` 挂编组任务；`origin=mcp`、`driver=r7-worker`、`task_id=task_1797786761496_1` |
| 7 | `stratix_task_status` | `running` → **`completed`**（真 CLI 执行） |
| 8 | `stratix_task_result` | 验收 `cat r7-live.txt` exit 0 / stdout `hi-r7\n`；`writeScope=passed`（`violations=[]`）；`g2=passed`（内建 `git diff --check` exit 0） |
| 9 | `stratix_team_create`（**同键**重放） | `idempotent_replay=true`、**同一队 3 名、同一 mission_id** ⇒ **没有**建第二支队 |

### 两份「重启后」读数（为什么多这一对）

- `registry-after-restart.json` / `world-snapshot-after-restart.json`：**重启后**再读一次。
  `registry-after-restart.json` 的 `agents = 13`（全部 CLI 探测落齐），
  而 `registry-after.json` 的 `agents = 4` —— 因为 **CLI 探测是异步的**，
  第一次读数时只落了 4 条；**characters / units 两份都是 4**（生成队都在册），
  这才是本单验收项看的那一栏。
  `world-snapshot-after-restart.json` 的 `tasks = 0`：任务卡是**在跑期间**的世界态读数，
  重启后不留在世界态里（任务记录在库，不在 live world state）。

### 负路径与边界

- **幂等台账在进程内**（工具描述里已如实写明）：同键**同进程**重放 ⇒ 回放首次回执（见上表第 9 行）；
  **跨重启**不保留 ⇒ 重启后同键会再建一队 —— 这条边界由 R5 原件
  （`reports/live/2026-12-20-team-wizard-r5-cont/registry-final.json` 名册 7→10）覆盖，
  本单**未重复制造**该现场（理由见设计说明 §4 取舍 #5）。

---

## 3. 与 R5 原件的关系（原件未改、零伪造）

| | R5 原件 | 本单补跑 |
|---|---|---|
| 位置 | `reports/live/2026-12-20-team-wizard-r5/`、`-r5-cont/` | `reports/live/2026-12-21-team-wizard-r7/` |
| 取证的构建 | `5d706f3c`（R5 片一那笔） | `79dbd534`（**本单交付件**） |
| 名册规模 | 老周 1 + 两队 6 = 7 | 老王 1 + 一队 3 = 4（**够验证同一条链**） |
| 用途 | 原件（历史事实） | 补上「交付件本身被真机覆盖」这一缺口 |

本单补跑**不是**对原件的替代：原件仍在、逐字未动；两者**互为对照**（同一条链、不同构建）。

---

## 4. 本次补跑**没有**做的事（不重复制造，且不越权）

- **没有**再跑一遍「跨重启幂等失效」现场（R5 原件已覆盖，重启需要清数据目录 ⇒ 反而污染现场）；
- **没有**动 owner 实例（不连其端口、不读其数据目录）；
- **没有**伪造任何演示数据 —— 全部回执是**本单独占数据目录**里的真机原样落盘；
- **没有**在本仓留下任何真机残留（任务 worktree / 分支已 `git worktree remove` + `git branch -D` 清掉）。
