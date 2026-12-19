# 真机走查记录 —— 一句话建队 R4（task_1797684978433_28 · 2026-12-19）

> 这里的每一条都是**真机跑出来的**：真网关进程、真 MCP 工具、真 REST 端点、真 CLI 角色跑的真任务。
> **没有一行演示数据**（演示模式禁伪造，`docs/DEMO-MODE.md` §5）。
> 本目录的文件是**回执原件**（JSON-RPC 响应体 / HTTP 响应体），不是手抄的摘要。

---

## 0. 真机实例

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" PORT=7744 WS_PORT=7745 \
    nohup npx tsx src/stratix-gateway/index.ts > …/execution/logs/gateway-r4.log 2>&1 &
$ curl -s -m 5 http://127.0.0.1:7744/api/health
{"status":"ok","booted":true,"version":"0.1.0","commit":"9f3e3e89f26624ebc375c97e2b378c8aad257cc2",…}
```

- **端口 7744/7745 是特意选的**：本机 7724 已被另一个实例占着（EADDRINUSE），7723/7724 那套的 vite 根目录
  也不是本 worktree ⇒ 另起独立实例，数据目录沿用 `STRATIX_DATA_DIR`（任务执行数据目录）。
- 日志：`…/task_1797684978433_28/execution/logs/gateway-r4.log`（执行目录只读，只有 `data/` 与 `logs/` 可写）。
- 证据文件落在**仓内** `reports/live/2026-12-19-team-wizard-r4/`（`execution/evidence` 目录只读，建不出来）。

## 1. 先备一个活跃 driver（建队的硬前置）

建队确认要求「预览时快照 / 请求 / 执行时现读」三处 driver 一致，且名册为空时建队守门会拒绝
（`no-orchestrator`）⇒ 先用**既有 character 契约**建一个角色：

```
POST /mcp  {"method":"tools/call","params":{"name":"stratix_character_create",
     "arguments":{"name":"老周","archetype":"claude-code","persona":"资深工程师，负责派工与复核。"}}}
⇒ character_1797685485106_1
```

## 2. 一句话 → 预览（零写）

```
POST http://127.0.0.1:7744/api/team-previews
     {"goal":"把搜索页也顺手做掉，你看着分工","instanceId":"wsp_sandbox"}
```

回执要点（previewId `tprev_2_1797685500573`）：

- 队形：`orchestrator-workers`（编排者-工人）—— 一名编排者 + 2 名工人；
- 护栏：`wipLimit 2`、验收命令 **5 条**（typecheck / typecheck:app / typecheck:tests / eslint-changed /
  jest-arch）、写范围：`allowedPaths []`（**刻意空**）+ `forbiddenPaths` 5 条
  （`.github`、`package-lock.json`、`packages/task-engine/src`、`src/core/types.ts`、`docs/rubric`）；
- `plannedCommands` 里 `mission.create` 的 brief 已经带上合同块 `[team-guardrails-v1] {…}`。

## 3. 确认建队（这一步才写）

```
POST http://127.0.0.1:7744/api/team-previews/tprev_2_1797685500573/confirm
     {"confirmed":true,"instanceId":"wsp_sandbox","driverId":"ui-copilot","idempotencyKey":"r4live_tprev2_1"}
⇒ status: succeeded
⇒ 3 个角色 id：character_1797685503826_2 / character_1797685503831_3 / character_1797685503837_4
⇒ 1 个编组 id：mission_1797685503844_1
```

角色名（真机名册）：`把搜索页也顺手做编排者` / `把搜索页也顺手做工人一` / `把搜索页也顺手做工人二`。

## 4. 派一条**真**任务给生成的工人（端到端）

```
POST /mcp  {"name":"stratix_task_assign","arguments":{
    "character":"character_1797685503831_3",
    "title":"R4 真机：建 hello.txt 并回读",
    "prompt":"…创建 hello.txt…运行 `cat hello.txt` 并把它的输出原样回报…",
    "mission_id":"mission_1797685503844_1",
    "workspace":{"base_ref":"HEAD"},
    "allowedPaths":["hello.txt"],
    "forbiddenPaths":["src","tests","docs","packages"],
    "verificationCommands":["cat hello.txt"],
    "driver":"ui-copilot","idempotencyKey":"r4live_hello_1"}}
⇒ task_1797685544479_1
```

- 轮询 `stratix_task_status` ⇒ **completed**（耗时约 17 秒）；
- `stratix_task_result`（`task-result.json`）：`changedFileCount 1`、改动文件 `hello.txt`、
  `verification.command = "cat hello.txt"`、`exitCode 0`、`writeScope.status = passed`；
- 角色的回报原文里带着**真的** `cat hello.txt` 输出（`hi`）与 `git status --porcelain`（`?? hello.txt`）；
- 编组任务随之从 `running` 进入 `awaiting_review`（`mission-status.json`）。

## 5. 队伍可见（三条面）

| 面 | 取证 | 结果 |
|---|---|---|
| MCP 注册表 | `registry-after.json`（`stratix_registry`） | 4 名角色，含生成的 3 名（名字与 id 逐字一致） |
| 看板 + 项目抽屉 | `board-and-drawer.png`（真组件 + 真数据截图） | 看板「已完成」列 1 张卡（角色名 `把搜索页也顺手做工人一`）、项目抽屉「默认沙盒 · 4 个 Agent」列出全部 4 名 |
| 世界态 | `mission-status.json` | 编组任务 `awaiting_review`，3 个单位挂在它下面 |

看板那张图的取证页（`board-evidence.html` / `board-evidence.ts` / `vite.live.mjs` / `capture-board.mjs`）
用**真组件**（`strat-task-board`、`strat-project-drawer`）连**真机**（world-sync WS 快照 +
`/api/tasks/*` + `/api/atlas/`），只读不写。

## 6. 护栏合同读回（落世界态 ⇒ 读得回）

```
GET http://127.0.0.1:7744/api/team-guardrails/mission_1797685503844_1   ⇒ team-guardrails-readback.json
GET http://127.0.0.1:7744/api/team-guardrails                          ⇒ team-guardrails-list.json
```

读回的合同与 §2 预览里那份**逐字一致**（wipLimit 2、5 条验收命令、空白名单 + 5 条禁改路径）。
注意 `missionPhase = awaiting_review` —— 合同在**编组任务跑完之后**照样读得到（它在世界态里，不在进程内存里）。

## 7. 本目录文件清单

| 文件 | 内容 |
|---|---|
| `registry-after.json` | `stratix_registry` 回执（4 名角色） |
| `mission-status.json` | `stratix_mission_status` 回执（编组任务 + brief 全文，含合同块） |
| `task-status.json` | `stratix_task_status` 回执（completed + 角色回报原文） |
| `task-result.json` | `stratix_task_result` 回执（结果信封：改动文件、验证命令 exit 0、写范围 passed） |
| `team-guardrails-readback.json` | `GET /api/team-guardrails/:missionId`（单条读回） |
| `team-guardrails-list.json` | `GET /api/team-guardrails`（列表：只列带合同的编组任务） |
| `board-and-drawer.png` | 真机看板 + 项目抽屉截图（真组件 + 真数据） |
| `board-evidence.*` / `vite.live.mjs` / `capture-board.mjs` | 上面那张图的取证页、dev server 与截图脚本 |

## 8. 这次真机走查里**没有**做到的事（诚实清单）

1. **没有在真机上点过 HUD 的「确认建队」按钮**：写面走的是**后端端点**（`POST /api/team-previews/:id/confirm`），
   与 HUD 点按钮走的是同一条后端路径；HUD 那一层的点击交互由守卫用例（`src/hud/__tests__/team-wizard.test.ts`）覆盖。
2. **没有验证「网关重启后合同仍读得到」**：合同确实写在 world-snapshot.json（落盘路径与既有 mission 同一处），
   但本单没有真的重启网关再读一次 —— **这一条是推断，不是实测**。
3. **建队守门在名册为空时会拒**（`no-orchestrator`），且要有一个活跃 driver（`no-driver`）——
   本单先建了「老周」再走向导；换句话说，**一句话建队不是零前置**（README 里说清楚，别让人踩坑）。
4. **多副本（instance）没有覆盖**：走查只在 `wsp_sandbox` 这一个副本里做过。
