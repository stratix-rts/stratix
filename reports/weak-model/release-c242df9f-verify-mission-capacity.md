# 发版验收 · 建单容量守门：世界态满 100 条仍可经 MCP 建单（mission_1796734848942_9）在新版专用实例真机实跑

- 角色：验潮（openclaw）｜模型标识：`newapi/glm-5.4`｜开工时间：2026-12-08T13:34:15Z（UTC，派单限时 15 分钟内）
- 工作目录：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796736814575_1/worktree`（目录名 `task_1796736814575_1` 是工作区号；任务号取自派单文本，并在世界态里核对到同号的 running 任务 `mission_1796734848942_9`）
- 分支：`autopilot/release-c242df9f-verify-mission-capacity`｜开工时 HEAD 与 origin/master 均为 `c242df9f73c6544af2ce120678596f2c4c99d6f9`（`git rev-list --count c242df9f..origin/master` = 0，master 无漂移；`git status --short` 0 行）
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（采样于 2026-12-08T13:35:13Z，经同一条 `env PATH="$(mise where node@23.11.1)/bin:$PATH"` 打印）
- MCP 入口：`python3 ~/.openclaw/workspace/scripts/stratix-mcp.py <tool> '<json>'`（缺省 `http://127.0.0.1:7724/mcp`，自动驾驶专用实例）
- 轮数：发版验收 1 轮｜一次通过率：待父会话复核
- 探针：已撤销（见第 6 条）

## 结论

| 项 | 结论 |
| --- | --- |
| 1 服务版本 | PASS |
| 2 修复在运行实例里 | PASS |
| 3 世界态现状 | PASS（total = 100，就是事故现场；createdAt 的取法见「偏差」b） |
| 4 总数在上限时经 MCP 建单 | PASS（建成，未回 `mission_capacity_exceeded`） |
| 5 core 腾位的证据 | PASS |
| 6 收尾（探针撤销） | PASS |
| 7 偏差（代码已合并但运行实例没有） | 无此迹象，PASS |

真机未验证：无。FAIL：无。

## 1 服务版本 — PASS

```
$ curl -s http://127.0.0.1:7724/health        （采样于 2026-12-08T13:35:13Z，curl 退出码 0）
{"status":"ok","timestamp":1796736913320,"mode":"standalone",
 "services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},
 "commit":"c242df9f73c6544af2ce120678596f2c4c99d6f9","startedAt":1796736797914,
 "build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true, …}}}
```

`commit` 为 `c242df9f73c6544af2ce120678596f2c4c99d6f9`，与派单给的 master 提交逐字相同。`startedAt` = 2026-12-08T13:33:17Z（派单当分钟重启）。

## 2 修复在运行实例里 — PASS

```
$ git -C /home/hotjp/Work/stratix-autopilot log --oneline -5 --grep="容量守门"
c242df9f Merge pull request #159 from stratix-rts/autopilot/mission-capacity-precheck
6e92a29a fix(mcp): mission_create 前置容量守门与 core 同口径，终态历史不算满（mission_1796734901982_9）
82e8a39a Merge pull request #117 from stratix-rts/autopilot/task-277-task-capacity-guard-final
3d1832e4 fix(task_277): 派单容量守门对齐 core，终态历史不再堵住 MCP 派单入口

$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 6e92a29a HEAD && echo contains-fix
contains-fix
```

本 PR 的 fix 提交：`6e92a29a05e4ade74e479354b30ea3be56fd8f86`（PR #159 的唯一业务提交）。主检出 HEAD = `c242df9f73c6544af2ce120678596f2c4c99d6f9`（detached，与 health.commit 同号），上面四条命中提交逐一 `merge-base --is-ancestor` 均为祖先。

## 3 世界态现状 — PASS

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_world_snapshot '{"filters":{"domains":["missions"],"limit":100}}'
        （采样于 2026-12-08T13:35:59Z，taken_at 1796736959624，退出码 0）
total = 100   returned = 100   truncated = false   distinct id = 100
相位：pending 67 ｜ done 21 ｜ cancelled 9 ｜ running 2 ｜ draft 1
```

total = 100，已在上限，这就是事故现场（不是回归验证）。

最旧的一条终态任务（done / cancelled 共 30 条里 createdAt 最早）：

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_mission_status '{"limit":100}'   （见「偏差」b）
{"id": "mission_1796617749302_4",
 "title": "DSH 纳入 Stratix 指挥：Adapter + 可配置模型端点（原 LRA task_219）",
 "phase": "done", "priority": "P1", "unit_count": 1, "created_at": 1796617749302, "depends_on": []}
```

- id：`mission_1796617749302_4`
- title：DSH 纳入 Stratix 指挥：Adapter + 可配置模型端点（原 LRA task_219）
- createdAt：`1796617749302`（= 2026-12-07T04:29:09Z）
- 次旧的终态任务：`mission_1796617749304_7`（done，created_at 1796617749304）

## 4 总数在上限时经 MCP 建单 — PASS

自己的战场单位（`stratix_registry '{}'`）：`{"id": "unit_character_1796572467106_1", "name": "验潮", "character_id": "character_1796572467106_1", "status": "busy", "online": true}`。

入参按 `tools/list` 的 inputSchema 核过（`title` / `units` / `auto_confirm` / `priority` / `brief` 四段），JSON 经 `@/tmp/relc_09_args.json` 传入，避免中文与引号被 shell 改写：

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_mission_create @/tmp/relc_09_args.json
        （采样于 2026-12-08T13:37:04Z，退出码 0）
入参：{"title":"发版验证探针：建单容量守门（可撤）2137","units":["unit_character_1796572467106_1"],
       "auto_confirm":false,"priority":"P3",
       "brief":{"requirements":"发版验收探针，验证后撤销。","acceptance":"能建成即算。","deliverables":"无。","constraints":"无。"}}
回执：{"ok": true, "data": {
  "mission_id": "mission_1796737024235_1",
  "title": "发版验证探针：建单容量守门（可撤）2137",
  "phase": "pending", "priority": "P3", "auto_confirm_applied": false,
  "units": [{"id": "unit_character_1796572467106_1", "name": "验潮"}],
  "dropped_units": 0, "created_at": 1796737024235,
  "brief_fields": ["requirements","acceptance","deliverables","constraints"], …}}
```

建单成功，回执含 `mission_id`；没有 `mission_capacity_exceeded`，也不是 `illegal_transition`。探针 id：`mission_1796737024235_1`。

## 5 core 腾位的证据 — PASS

```
$ stratix_world_snapshot '{"filters":{"domains":["missions"],"limit":100}}'   （采样于 2026-12-08T13:37:04Z，taken_at 1796737024291）
total = 100   returned = 100   truncated = false
相位：pending 68 ｜ done 20 ｜ cancelled 9 ｜ running 2 ｜ draft 1
```

与第 3 步的快照逐 id 对比：

- 消失的恰好 1 条：`mission_1796617749302_4`（done，「DSH 纳入 Stratix 指挥…」）—— 第 3 步记下的最旧终态任务，已不在列表里。
- 新增的恰好 1 条：`mission_1796737024235_1`（「发版验证探针：建单容量守门（可撤）2137」），phase = `pending`。
- `total` 仍为 100；done 21 → 20，pending 67 → 68。

## 6 收尾 — PASS

```
$ stratix_mission_cancel '{"mission_id":"mission_1796737024235_1"}'        （采样于 2026-12-08T13:37:26Z，退出码 0）
{"ok": true, "data": {"mission_id": "mission_1796737024235_1", "previous_phase": "pending",
  "removed": true, "units_released": 1,
  "note": "这条编组任务已从战场移除（world_snapshot 里不再出现），它占用的单位已释放。", …}}

$ stratix_mission_status '{"mission_id":"mission_1796737024235_1"}'        （同秒读回，退出码 1）
stratix_mission_status 失败: {"ok": false, "error": {"code": "mission_not_found",
  "message": "编组任务「mission_1796737024235_1」不存在", "retryable": false, …}}

$ stratix_world_snapshot '{"filters":{"domains":["missions"],"limit":100}}'  （taken_at 1796737046661）
total = 99   returned = 99   truncated = false
相位：pending 67 ｜ done 20 ｜ cancelled 9 ｜ running 2 ｜ draft 1
```

探针已撤销：`removed: true`；单条读回 `mission_not_found`；第三次快照里没有它，也没有标题含「发版验证探针」的条目，它已不是 pending。

## 7 偏差（代码已合并但运行实例没有）— 无此迹象

逐条对照派单点名的三种迹象：health.commit 不对（无，逐字相同）／仍回 `mission_capacity_exceeded`（无，建单成功）／最旧终态任务没被裁掉（无，`mission_1796617749302_4` 在建单后即消失）。判 PASS。

## 偏差（做法与派单字面不同之处，留父会话裁决）

- a. `tools/list` 不是工具名：`stratix-mcp.py tools/list` 回 `未知工具「tools/list」`（脚本只把它当 tool 名，`--tools` 只列名字不带 inputSchema）。inputSchema 改为加载脚本本体的 `rpc()` 发同一条 JSON-RPC `tools/list`（同一传输、同一地址，只读）取得，共 31 件工具；业务调用仍全部走 `stratix-mcp.py <tool>`。
- b. 快照条目没有 `createdAt`：`stratix_world_snapshot` 的 missions 条目只有 `id` / `phase` / `priority` / `title` / `unit_count`。createdAt 取自 `stratix_mission_status '{"limit":100}'` 的 `created_at` 字段，它返回的 100 个 id 与快照逐 id 相同（不是同一集合的假设，是对过的）。
- c. 留下的现场：core 腾位是永久删除 —— `mission_1796617749302_4`（done）已从世界态消失、不会回来；探针撤销后世界态 total = 99。下一次建单在回到 100 之前不会再走到容量守门这条路径。

## 未验证项

- 无。7 条全部在真机（自动驾驶专用实例，master `c242df9f`）上实跑。
