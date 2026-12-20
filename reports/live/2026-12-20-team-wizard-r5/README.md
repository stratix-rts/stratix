# 真机走查记录 —— 一句话建队 R5 片一（task_1797772802273_4 · 2026-12-20 · 服务端 MCP 工具面）

> 这里的每一条都是**真机跑出来的**：真网关进程（独立端口 7755 + 独立 dataDir）、真 MCP 工具面、
> 真 core 总线、真 CLI（claude-code 2.1.353）跑的真任务。
> **没有一行演示数据**（禁伪造 —— 见 SPEC 验收①）。
> 本目录的文件是**回执原件**（JSON-RPC 响应体 / HTTP 响应体），不是手抄的摘要。

---

## 0. 真机实例（独立端口 + 独立 dataDir，不碰 owner 的 dev 实例）

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" PORT=7755 WS_PORT=7756 \
    STRATIX_DATA_DIR=<execution>/data nohup npx tsx src/stratix-gateway/index.ts > <execution>/logs/gateway-r5.log 2>&1 &
$ curl -s -m 5 http://127.0.0.1:7755/api/health
{"status":"ok","booted":true,"version":"0.1.2","commit":"b4771343fbba216dfba2e9188587222fcee0c545",…}
```

- **端口 7755 / 7756** 与 **dataDir**（本任务执行目录下的 `data/`）都是**这一单专属**的 ——
  owner 正在用的 dev 实例端口与数据目录**一个字没碰**；
- 本机探测到的 CLI：claude-code 2.1.353 / codex 0.179.0 / kimi 2.10.1 / openclaw / opencode / dsh / minimax(mcode) / gemini / qwen / crush / aider / copilot（gateway 启动日志原文）。

## 1. MCP 注册表露出新工具

```
$ curl -s -X POST http://127.0.0.1:7755/mcp -d '{"method":"tools/list"}'   ⇒ tools-list.json
```

- **tool_count = 77**（改前 76 —— 本单新增一件）；
- 清单里有 `stratix_team_create`，广播面带它的 `inputSchema`（`goal` / `formation` / `confirm` /
  `instanceId` / `idempotencyKey`，驼峰口径 = 协议层的参数方言层）。

## 2. 先备一个活跃 driver（建队的硬前置，与界面向导同一套守门）

```
POST /mcp  {"name":"stratix_character_create",
     "arguments":{"name":"老周","archetype":"claude-code","persona":"资深工程师，负责派工与复核。"}}
⇒ character_1797774196026_1（unit_character_1797774196026_1）      ⇒ character-create.json
```

## 3. 一句话 → 计划（**零写**）

```
POST /mcp  {"name":"stratix_team_create",
     "arguments":{"goal":"把搜索页也顺手做掉，你看着分工"}}
⇒ team-plan.json
```

回执要点：

- `status = planned`、`template = orchestrator-workers`、`template_source = goal-signal`；
- 队形 **3 人**（一名编排者 + 两名工人）—— 成员名逐字：
  `把搜索页也顺手做编排者` / `把搜索页也顺手做工人一` / `把搜索页也顺手做工人二`；
- 护栏：`wip_limit = 2`、验收命令 **5 条**（typecheck / typecheck:app / typecheck:tests / eslint-changed / jest-arch）、
  写范围：`allowed_paths = []`（**刻意空** —— 不得虚构默认白名单）+ 5 条禁改路径；
- `planned_commands`：3 条 `character.create` + 1 条 `mission.create`；
- **零写**：调用前后名册与编组任务**一个都没多**（见 §5 的对照）。

## 4. 一句话 → 建队（**这一步才写**）

```
POST /mcp  {"name":"stratix_team_create",
     "arguments":{"goal":"把搜索页也顺手做掉，你看着分工","confirm":true,"idempotencyKey":"r5live_team_1"}}
⇒ team-build.json
```

- `status = succeeded`、`mission_phase = running`（立完即接单开工）；
- 3 个角色 id（各带战场单位 id）：
  `character_1797774211567_2`（编排者）/ `character_1797774211571_3`（工人一）/ `character_1797774211574_4`（工人二）；
- 1 个编组 id：`mission_1797774211578_1`。

## 5. 队伍可见（三条面）

| 面 | 取证 | 结果 |
|---|---|---|
| MCP 注册表 | `registry-after.json` | **4 名角色**（既有「老周」+ 生成 3 名，名字与 id 逐字一致），每名都带战场单位 id |
| 世界态 | `mission-status.json` | 编组任务 `mission_1797774211578_1`、挂着 3 个单位，brief 里**带合同块** `[team-guardrails-v1]` |
| 护栏合同读回 | `team-guardrails-readback.json` / `team-guardrails-list.json` | 从**世界态**读回：`wipLimit 2`、5 条验收命令、`allowedPaths []` + 5 条禁改路径 —— 与 §3 计划里的那份**逐字一致** |

> 看板（任务卡 + 项目抽屉）的**截图**取自上一片（R4，同一套真组件 + 真数据取证页）；
> 本片的服务端证据是**注册表 + 世界态 + 护栏读回**三条数据面 —— UI 入口留片二。

## 6. 生成的角色**可接单**：派一条**真**任务走完全链

```
POST /mcp  {"name":"stratix_task_assign","arguments":{
    "character":"character_1797774211571_3",           ← 本次生成的「工人一」
    "title":"R5 真机：建 hello.txt 并回读",
    "prompt":"在当前工作区里创建一个文件 hello.txt，内容只有一行文字 hi。然后运行 `cat hello.txt` 并把它的输出原样回报。…",
    "mission_id":"mission_1797774211578_1",
    "workspace":{"base_ref":"HEAD"},
    "allowedPaths":["hello.txt"],"forbiddenPaths":["src","tests","docs","packages"],
    "verificationCommands":["cat hello.txt"],
    "driver":"ui-copilot","idempotencyKey":"r5live_hello_1"}}
⇒ task_1797774249374_1                                  ⇒ task-assign.json
```

- 轮询 `stratix_task_status` ⇒ **completed**（约 12 秒）⇒ `task-status.json`；
- 角色回报**原文**里带着真的 `cat hello.txt` 输出（`hi`）与 `git status --porcelain`（`?? hello.txt`），
  以及它自己的任务工作区路径（`…/execution/data/task-workspaces/task_1797774249374_1/worktree`）；
- `stratix_task_result` ⇒ `task-result.json`：`verification.command = "cat hello.txt"`、`exitCode = 0`、
  `writeScope.status = passed`（无越界）、改动文件 1 个；
- 编组任务随之从 `running` 进入 `awaiting_review`。

## 7. 本目录文件清单

| 文件 | 内容 |
|---|---|
| `tools-list.json` | MCP 注册表清单（77 件）与本单新工具的广播面 schema |
| `character-create.json` | 建队前置：既有 driver 角色「老周」的建档回执 |
| `team-plan.json` | **零写**计划面回执（队形 / 成员 / 护栏 / planned_commands） |
| `team-build.json` | 落盘面回执（角色 id / 战场单位 id / 编组 id / 相位） |
| `registry-after.json` | `stratix_registry` 回执（4 名角色 + 单位） |
| `mission-status.json` | `stratix_mission_status` 回执（编组任务 + brief 全文，含合同块） |
| `team-guardrails-readback.json` | `GET /api/team-guardrails/:missionId`（从世界态读回合同） |
| `team-guardrails-list.json` | `GET /api/team-guardrails`（列表） |
| `task-assign.json` | 派单回执（真实任务） |
| `task-status.json` | `stratix_task_status` 回执（completed + 角色回报原文） |
| `task-result.json` | `stratix_task_result` 回执（结果信封：验证命令 exit 0、写范围 passed） |

## 8. 这次真机走查里**没有**做到的事（诚实清单）

1. **没有在真机上点过界面按钮**：本片只做**服务端**工具面，写面走的是 MCP 工具；
   HUD / 基地入口 / A-B 评审留片二（SPEC 明确划走）。
2. **没有验证「网关重启后合同仍读得到」**：合同确实写在 world-snapshot.json（与既有 mission 同一落点），
   但本单**没有真的重启网关再读一次** —— 这一条是**推断，不是实测**（与 R4 同一诚实口径）。
3. **多副本（instance）没有覆盖**：走查只在默认沙盒（`wsp_sandbox`）这一个项目里做过。
4. **建队不是零前置**：要有活跃 driver 与非空名册（§2 已先备「老周」）；这是既有生成链的守门，不是本工具另加的。
5. **队形来源只走了「从句子里认出来」这一条**：`default-trio`（认不出 ⇒ 缺省三件套）那一档的真机走查
   见设计报告的取舍表 —— 该档是否落地取决于本单拿没拿到合同扩域授权（如实见取舍表）。