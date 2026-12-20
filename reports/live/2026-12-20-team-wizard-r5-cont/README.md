# 真机走查记录 —— 一句话建队 R5 片一 · **续作**（task_1797776859958_18 · 2026-12-20）

> 上一轮（task_1797772802273_4）撞 60 分钟墙钟超时，WIP 已落盘。本轮 = **复核上轮证据 + 补缺口**。
> 这里的每一条都是**真机跑出来的**：真网关进程（独立端口 7765 / 7766 + 独立 dataDir）、真 MCP 工具面、
> 真 core 总线、真 CLI（claude-code 2.1.353）跑的真任务。**没有一行演示数据**（禁伪造 —— SPEC 验收①）。
> 本目录的 JSON 文件是**回执原件**（JSON-RPC 响应体 / HTTP 响应体），不是手抄的摘要。

---

## 0. 真机实例（独立端口 + 独立 dataDir，不碰 owner 的 dev 实例）

```
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797776859958_18/worktree
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" PORT=7765 WS_PORT=7766 \
    STRATIX_DATA_DIR=/tmp/stratix-r5-cont/data npx tsx src/stratix-gateway/index.ts

$ curl -s -m 5 http://127.0.0.1:7765/api/health
{"status":"ok","booted":true,"version":"0.1.2","commit":"5d706f3c2c959e37802d5a5ef8ac10f71ebcf08e","timestamp":1797777184579}
```

- **端口 7765 / 7766** 与 **dataDir**（`/tmp/stratix-r5-cont/data`）都是**这一单专属**的 ——
  owner 正在用的 dev 实例端口与数据目录**一个字没碰**；
- node 钉 **23.11.1**（mise，仓库 `.mise.toml`）；探测到的 CLI：claude-code 2.1.353 / codex 0.179.0 /
  kimi 2.10.1 / openclaw 2026.12.1 / mcode / gemini / qwen / crush / aider / copilot（gateway 启动日志原文）；
- **`commit` 字段 = `5d706f3c`** = 本 worktree 上「WIP cherry-pick + 续作」那一版 —— 证据与代码同源，可复核。

---

## 1. MCP 注册表露出新工具（验收④）

```
$ curl -s -X POST http://127.0.0.1:7765/mcp -H 'Content-Type: application/json' \
    -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' -o tools-list-raw.json
```

- `tools-list-raw.json` = **完整原始响应体（247 KB，77 件工具的全量 schema）**；
- `tools.length = 77`（改前 76 —— 本单新增一件）；清单里 `stratix_team_create` 在**末位**（排序位 36），
  带完整 `inputSchema`（`goal` / `formation` / `confirm` / `instanceId` / `idempotencyKey`）；
- **与上轮的差别（如实说明）**：上轮目录里的 `tools-list.json` 是**裁剪过的摘要**（只留 `tool_count` +
  `tool_names` + 新工具那一条 schema），而 README 声称「本目录的文件是回执原件」—— **这句话当时是过头了**。
  本轮存的是**未裁剪的原始响应体**，并已把上轮那份的口径问题写进本目录 README 与设计文档（§6）。

---

## 2. 建队前置：名册非空（与界面向导同一套守门）

```
$ POST /mcp {"name":"stratix_character_create",
     "arguments":{"name":"老周","archetype":"claude-code","persona":"资深工程师，负责派工与复核。"}}
⇒ character_1797777239685_1（unit_character_1797777239685_1）      ⇒ character-create.json
```

---

## 3. 零写面：**两条生成路径**各来一次（验收①的前半段）

| 路径 | 目标句 | 队形 | 来源标注 | 证据 |
|---|---|---|---|---|
| 既有生成链 | `把搜索页也顺手做掉，你看着分工` | `orchestrator-workers`（1 编排者 + 2 工人） | `goal-signal`（从这句话里认出来的） | `team-plan-wizard.json` |
| MCP 本地三件套档 | `把登录页重做一遍` | `implement-review-copilot`（1 编排者 + 1 工人 + 1 复核者） | `default-trio`（默认三件套） | `team-plan-trio.json` |

- **零写核对**：两次计划面之后名册**一个字没多** —— `registry-after-plans.json`：
  `characters=1（只有「老周」）· units=1 · missions=0`；
- 护栏（两条路径逐字同款）：`wip_limit=2`、验收命令 **5 条**（typecheck / typecheck:app / typecheck:tests /
  eslint-changed / jest-arch）、写范围 `allowed_paths=[]`（**刻意空** —— 不得虚构默认白名单）+ 5 条禁改路径。

> **上轮没有覆盖的那一档**：三件套档（MCP 工具面自带的最小生成路径）上轮**只有单测、没有真机证据**。
> 本轮把它真机走通了 —— 这是上轮设计文档 §6「已知缺口」里没列、但客观存在的一处覆盖空洞。

---

## 4. 写面：两条路径都真落盘（验收①）

```
$ POST /mcp {"name":"stratix_team_create",
     "arguments":{"goal":"把搜索页也顺手做掉，你看着分工","confirm":true,"idempotencyKey":"r5cont_wizard_1"}}
⇒ team-build-wizard.json  status=succeeded  mission=mission_1797777253130_1  phase=running
$ POST /mcp {"name":"stratix_team_create",
     "arguments":{"goal":"把登录页重做一遍","confirm":true,"idempotencyKey":"r5cont_trio_1"}}
⇒ team-build-trio.json    status=succeeded  mission=mission_1797777253189_4  phase=running
```

角色 id 与战场单位 id：

| 队 | 角色 | id | 战场单位 id |
|---|---|---|---|
| 既有链 | 编排者 / 工人一 / 工人二 | `character_1797777253120_2` / `_253124_3` / `_253127_4` | `unit_<角色 id>`（逐个对应） |
| 三件套档 | 编排者 / 工人 / 复核者 | `character_1797777253181_5` / `_253184_6` / `_253187_7` | 同上 |

---

## 5. 三条数据面同时可见（验收①）

| 面 | 取证 | 结果 |
|---|---|---|
| **MCP 注册表** | `registry-after.json` | **7 名角色**（老周 + 两条队各 3 名），每名都带战场单位 id |
| **看板数据面** | `board-world-snapshot.json` | `totals: units=7 · missions=2 · tasks=0 · characters=7`；两条编组任务都在、`phase=running`、标题逐字可读 |
| **世界态（任务卡口径）** | `mission-status-*.json` | 两条编组任务各挂 **3 个单位**（带角色名），brief 里**带合同块** |
| **看板任务接口** | `board-tasks.json` | `{"tasks":[],"nextCursor":null}` —— **空是对的**：看板任务卡装的是**任务**，本轮建队只立了**编组任务** |

> 看板的数据面到底是哪条：HUD 的 `task-board-catalog.ts` 从 **WorldState**（missions / characters / units）
> 造目录 ⇒ 看板数据面 = `stratix_world_snapshot` 那份投影（`board-world-snapshot.json`）。
> 上轮目录里**没有这份**（只有注册表与世界态）—— 这是上轮「看板数据可见」这句话**证据不足**的地方，本轮补齐。

---

## 6. 护栏合同落世界态且可读回（验收③）

```
$ curl -s http://127.0.0.1:7765/api/team-guardrails/mission_1797777253189_4   ⇒ team-guardrails-readback-trio.json
$ curl -s http://127.0.0.1:7765/api/team-guardrails/mission_1797777253130_1   ⇒ team-guardrails-readback-wizard.json
$ curl -s http://127.0.0.1:7765/api/team-guardrails                          ⇒ team-guardrails-list.json（total=2）
```

- 从**世界态**读回：`wipLimit 2`、5 条验收命令、`allowedPaths []` + 5 条禁改路径；
- **三方对账**（`contract-parity.json`，由脚本逐字段比对后落盘）：
  `wip_limit_equal ✓ · verification_commands_equal ✓ · allowed_paths_equal ✓ · forbidden_paths_equal ✓`
  —— **零写计划面那份 = 世界态读回那份 = 重启后读回那份**。

### 6.1 **网关重启后合同仍读得到**（上轮是「推断，不是实测」 ⇒ 本轮实测）

上轮设计文档 §6 已知缺口 #2 写的是：合同写在 `world-snapshot.json`，
「本单没有真的重启网关再读一次 —— **推断，不是实测**」。**本轮把这条实测了**：

```
$ # 停网关 → 用同一个 dataDir 重启 → 再读
$ curl -s http://127.0.0.1:7765/api/team-guardrails/mission_1797777253189_4
⇒ team-guardrails-readback-after-restart.json
   success=true  wip=2  cmds=5  allowed=[]  forbidden=5     （与重启前逐字一致）
$ curl -s http://127.0.0.1:7765/api/team-guardrails/mission_1797777253130_1
⇒ team-guardrails-readback-wizard-after-restart.json
   success=true  wip=2  cmds=5  allowed=[]  forbidden=5
```

重启后同时还在的：`registry-after-restart.json`（**7 名角色 / 7 个单位**）、
`board-world-snapshot-after-restart.json`（两条编组任务，`running` 与 `awaiting_review` **相位也保住了**）。
⇒ 上轮那条「推断」现在是**实测**。

---

## 7. 生成的角色**可接单**：派一条**真**任务走完全链（验收②）

派给**三件套档生成的角色**（`把登录页重做一遍工人` = `character_1797777253184_6`）——
  挑这一档是因为它是上轮没有真机覆盖的那条路径。

```
$ POST /mcp {"name":"stratix_task_assign","arguments":{
    "character":"character_1797777253184_6",
    "title":"R5 续作真机：建 r5-cont.txt 并回读",
    "prompt":"在当前工作区里创建一个文件 r5-cont.txt，内容只有一行文字 hi-cont。然后运行 `cat r5-cont.txt` 并把它的输出原样回报。……",
    "missionId":"mission_1797777253189_4",
    "timeoutMs":1800000,
    "workspace":{"baseRef":"HEAD"},
    "allowedPaths":["r5-cont.txt"],
    "forbiddenPaths":["src","tests","docs","packages"],
    "verificationCommands":["cat r5-cont.txt"],
    "driver":"ui-copilot"}}
⇒ task_1797777341219_1                                  ⇒ task-assign.json
```

- 轮询 `stratix_task_status` ⇒ **completed**（**9.1 秒**）⇒ `task-status.json`；
- 角色回报**原文**里带着真的输出（`cat r5-cont.txt` ⇒ `hi-cont`）、真的 `git status --porcelain`
  （`?? r5-cont.txt`）、以及它自己的任务工作区路径；
- `stratix_task_result` ⇒ `task-result.json`：
  `verification.command = "cat r5-cont.txt"`、`exitCode = 0`、`stdout = "hi-cont\n"`、
  `writeScope.status = passed`（无越界）、`changedFileCount = 1`、`g2.status = passed`；
- 编组任务随之 `running → awaiting_review`（`mission-status-after-task.json`）。

---

## 8. 负路径与幂等（真机）

| 场景 | 结果 | 证据 |
|---|---|---|
| 歧义句 `先按步骤来，剩下的几件事一起干` | `invalid_arguments`（同时认出 2 类建队方式，不替用户选） | `reject-ambiguous.json` |
| 同一 `idempotencyKey` **进程内**重复调用 | 回放首次回执、不建第二支队 | 单测 `team-build.test.ts`（幂等用例） |
| 同一 `idempotencyKey` **跨网关重启**重复调用 | ⚠ **再建了一队**（见下） | `idempotent-replay.json` + `registry-final.json` |

### 8.1 实测发现的边界：**幂等台账是进程内的**

`idempotent-replay.json`：在**网关重启之后**用同一个键 `r5cont_trio_1` 再调一次 ⇒
`idempotent_replay = false`、**新角色 id**（`character_1797777610529_1` 等）、**新编组任务**
（`mission_1797777610540_1`）；`registry-final.json` 显示名册从 7 名涨到 **10 名**。

拟名机制按设计挡住了「完全重名」，但留下了**带后缀的怪名**：

```
把登录页重做一遍编排者一 / 把登录页重做一遍工人一 / 把登录页重做一遍复核者一
```

- **根因**：幂等台账是模块级 `Map`（`team.ts`）⇒ **网关重启即清空**；
- **上轮的工具描述**写的是「同一个 idempotencyKey 重复调用回放首次回执（不再建第二支队）」——
  **这句在跨重启时是不成立的**（无边界说明）；
- **本轮的处置**（如实在代码里改掉，不靠文档打太极）：
  ① 工具描述与 `idempotencyKey` 入参说明**如实写明台账在进程内**，并给出跨重启时的替代动作；
  ② `team.ts` 的台账注释写清这条边界与它的来由（本单不新增存储面）；
  ③ 跨重启幂等的**设计**（落点 / 代价 / 为何不在本切片做）写进
  `reports/design/one-sentence-team-r5.md` §7 —— 不在本轮偷偷扩面，也不留一句空话。

---

## 9. 本目录文件清单（全部是回执原件 / 由回执算出的对账结果）

| 文件 | 性质 | 内容 |
|---|---|---|
| `tools-list-raw.json` | 回执原件 | MCP `tools/list` **完整原始响应体**（77 件工具全量 schema，247 KB） |
| `character-create.json` | 回执原件 | 建队前置：角色「老周」建档回执 |
| `registry-before.json` / `registry-after-plans.json` / `registry-after.json` / `registry-after-restart.json` / `registry-final.json` | 回执原件 | `stratix_registry` 在五个时点的读数（建档前 / 两次计划面后 / 两条队建完 / 重启后 / 幂等试验后） |
| `team-plan-wizard.json` / `team-plan-trio.json` | 回执原件 | 两条路径的**零写**计划面回执 |
| `team-build-wizard.json` / `team-build-trio.json` | 回执原件 | 两条路径的**写面**回执（角色 id / 单位 id / 编组 id / 相位） |
| `board-world-snapshot.json` / `board-world-snapshot-after-restart.json` | 回执原件 | **看板数据面**（WorldState 投影：missions / characters / units） |
| `board-tasks.json` | 回执原件 | 看板任务接口读数（本轮为空 —— 空的**原因**见 §5） |
| `mission-status-wizard.json` / `mission-status-trio.json` / `mission-status-after-task.json` | 回执原件 | 编组任务读回（挂的单位 + brief 带合同块 + 相位） |
| `team-guardrails-readback-*.json` / `team-guardrails-list.json` | 回执原件 | 护栏合同读回（重启前 / 重启后 / 清单） |
| `contract-parity.json` | **由回执算出** | 合同三方对账结果（计划面 vs 读回 vs 重启后读回，逐字段比对） |
| `task-assign.json` / `task-status.json` / `task-result.json` | 回执原件 | 真实任务的受理 / 状态（含角色回报原文）/ 结果信封（验收 + 写范围审计 + g2） |
| `idempotent-replay.json` / `reject-ambiguous.json` | 回执原件 | 幂等跨重启试验 / 歧义句拒收 |

---

## 10. 复现方式（逐条命令）

```bash
# 0) 起网关（独立端口 + 独立 dataDir；node 钉 23.11.1）
cd <worktree>
env PATH="$(mise where node@23.11.1)/bin:$PATH" PORT=7765 WS_PORT=7766 \
    STRATIX_DATA_DIR=/tmp/stratix-r5-cont/data npx tsx src/stratix-gateway/index.ts

# 1) 注册表
curl -s -X POST http://127.0.0.1:7765/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' -o tools-list-raw.json

# 2) 建档一个 driver 角色（名册非空 = 建队的硬前置）
curl -s -X POST http://127.0.0.1:7765/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"stratix_character_create",
       "arguments":{"name":"老周","archetype":"claude-code","persona":"资深工程师，负责派工与复核。"}}}'

# 3) 零写计划面（两条路径）
curl -s -X POST http://127.0.0.1:7765/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"stratix_team_create",
       "arguments":{"goal":"把搜索页也顺手做掉，你看着分工"}}}'
curl -s -X POST http://127.0.0.1:7765/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"stratix_team_create",
       "arguments":{"goal":"把登录页重做一遍"}}}'

# 4) 写面（confirm=true 才落盘）
#    …"arguments":{"goal":"把登录页重做一遍","confirm":true,"idempotencyKey":"r5cont_trio_1"}

# 5) 读回：注册表 / 看板数据面 / 护栏合同
curl -s http://127.0.0.1:7765/api/team-guardrails/<missionId>
```

> `idempotencyKey` 与角色 id 是**每次运行新生成**的 ⇒ 复现时用新的键，别照抄上面的值。
