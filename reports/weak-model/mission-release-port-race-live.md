# 发版验收探针：释放口竞态封堵真机回归（P2 · mission_1797042959594_2 关单）

- 执行者：负暄（openclaw 通道，Stratix 基础活 worker）
- 开工环境（实测输出，第一条命令）：
  - `pwd` → `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797046242571_1/worktree`
  - `git rev-parse --abbrev-ref HEAD` → `autopilot/probe-race-window-accept`
- 验证方式：MCP 直调 `http://127.0.0.1:7724/mcp`（jsonrpc `tools/call`，免握手，逐条 curl，每次换 id）
- 耗时以 Stratix 时间戳为准
- 任务号：`task_1797046242571_1`（取自派单原文；`world-snapshot.json` 里 grep 该任务号 0 命中，未按快照核实，worktree 目录名与派单一致）
- 轮数：1 轮（场景 B/C 各含一次合同内重试，见「偏差」；一次通过率待父会话复核）

## 0. 基线核对（开工实测，含一处重要偏差）

- `git rev-parse --short origin/master` → `165ec60e`
- `git log origin/master --oneline -3`：

```
165ec60e Merge branch 'autopilot/release-port-race-window' —— 受控释放口竞态窗口封堵：assign 受理即占位（幂等回查 await 前登记、finally 兜底），mission_cancel 结清判据合并在途挂载（试锋/dsh，task_1797043642850_4 · mission_1797042959594_2）
d3e5458f chore(stratix): WIP task_1797043642850_4
a9ad32fa Merge branch 'autopilot/probe-mission37-accept' —— R3 发版验收探针报告：废弃三件套齐全判定通过（mission_1797030717588_17 关单）
```

- 「受控释放口竞态窗口封堵」合并提交在 master 顶端 ✓；合并 diffstat 含 `src/stratix-gateway/mcp/tools/mission.ts`（+70）、`src/stratix-gateway/mcp/tools/task.ts`（+12）、新测试 `mission-release-port-race.test.ts`（+234）✓。
- **偏差（如实记录）**：派单预期 `origin/master` 为 `575d4f59` 或其后代，且 log 含 lint 补齐提交。实测：
  - `git merge-base --is-ancestor 575d4f59 origin/master` → **NO**；`git name-rev 575d4f59` → `undefined`；`git for-each-ref --contains 575d4f59` → 空。`575d4f59`（style(lint): task.ts import 分组与排序）是**悬空提交**：合并走的是 WIP squash（`d3e5458f`），lint 提交没有进 master 历史。
  - lint 内容核对：在 master 内容（HEAD=165ec60e，开工时工作区干净）上用仓库钉住的运行时（node v23.11.1，`.mise.toml`）实跑 `npx eslint src/stratix-gateway/mcp/tools/task.ts src/stratix-gateway/mcp/tools/mission.ts` → task.ts **3 条 `import/order` 错误**（93:1、95:1 各「import groups 之间缺空行」+ 95:1「`./mission` 应排在 `./common` 之后」），mission.ts 干净。即 **575d4f59 的 lint 修复未落入 master**（日志：`/tmp/task_1797046242571_1_eslint.log`，ESLINT_EXIT=1）。
- **真机实例核对**：`curl http://127.0.0.1:7724/health` → `"commit":"575d4f595ffe201c641600dde802ca36f316f7f6"`，`startedAt=1797046174525`（2026-12-12 11:29:34 GMT+8，派单前约 1 分钟）→ **运行实例跑的正是 575d4f59 构建**（含 lint 修复），「实例已重启」属实。
- 判定：git 侧基线口径（575d4f59 或其后的 master）**不严格成立**——master 顶端是同内容的合并提交，但 lint 补齐提交悬空、其修复未进 master；真机侧基线**成立**（实例即 575d4f59）。本探针的全部真机结论建立在真机实例上；lint 提交是否 cherry-pick 回 master 请父会话裁决（悬空提交可能被 gc，宜早）。

## 结论速览

| 场景 | 预期 | 实测 | 判定 |
|---|---|---|---|
| A：running + 0 挂载 → cancel | ok，`released:true`，墓碑 cancelled | ok，`released:true`，`mounted_tasks{total:0,active:0}`，复核 phase=cancelled | ✅ 符合预期 |
| B（新增）：assign 回执返回后立刻 cancel | 拒，拒因点名挂载未结清 | **拒**（`illegal_transition`，「名下还有 1 条挂载任务没收尾（在跑 1 条）」），cancel 距 assign 回执解析完成仅 **1ms** | ✅ 符合预期 |
| C：挂载结清后 cancel | ok 放行 | 结清判据两路均放行、无泄漏：M2b 完成结清 → 显式 cancel `released:true`；M2c 受控停止 failed → 编组自动中止收尾 cancelled，随后显式 cancel 正确 `mission_terminal` | ✅ 判据达成（过程偏差两条，见「偏差」3/4） |

竞态封堵（575d4f59：assign 受理即占位 + mission_cancel 结清判据合并在途挂载）在真机上按设计工作：**assign 回执返回的下一毫秒 cancel 也被拒，挂载可见即拒；结清前一律拒、结清后放行，终态不改写**。

## 逐步回执摘录

### 0. 实例与驱动核对

- `/health`（11:36:50 GMT+8）：`status:ok`，`commit:575d4f59...`，`startedAt:1797046174525`（11:29:34）。
- `stratix_driver_status`（id=101）→ ok：`wsp_sandbox` 活跃 driver `external:xunji`（external=true）。

### 1. 场景 A（回归：running + 0 结清放行）

- `stratix_mission_create`（id=201）`{"title":"竞态封堵验收探针M1（可删）","auto_confirm":false,"units":["unit_character_1796571327440_3"]}` → ok：`mission_1797046712795_1`（11:38:32），phase=pending，`auto_confirm_applied:false`。
- `stratix_mission_confirm`（id=202）→ ok：phase=running，`confirmed:true`。
- `stratix_mission_cancel`（id=203）→ **ok**：

```json
{"mission_id":"mission_1797046712795_1","previous_phase":"running","abandoned":true,"released":true,
 "mounted_tasks":{"total":0,"active":0},
 "note":"挂载任务已结清（名下没有在跑 / 待批准的活儿）：编组任务已叫停（running → cancelled，留墓碑），在制名额立即归还。"}
```

- `stratix_mission_status`（id=204）复核：phase=cancelled，`task_totals{total:0,...}`，墓碑在。判定：**符合预期**。

### 2. 场景 B 首次尝试（参数踩坑，零副作用，如实记录）

- 建 M2（id=205）→ `mission_1797046761790_5`（11:39:21）；confirm（id=206）→ running。
- 首次 `stratix_task_assign`（id=207，把 `allowed_paths`/`verification_commands` 放进了 workspace 对象）→ **拒**：`invalid_arguments`「参数 allowedPaths 缺失」。schema 实读：`allowedPaths`/`verificationCommands` 是**顶层** camelCase 参数（`src/stratix-gateway/mcp/tools/task.ts:229`、`:231`、`:233`），workspace 对象只收 `base_ref`/`branch`/`retain`（`additionalProperties:false`）。拒收零副作用（不建单、不派活）。
- 后果：链在后面的 `stratix_mission_cancel`（id=208）按 0 挂载放行，**M2 被提前消耗**（cancelled 墓碑，`released:true`）。场景 B 以新编组 M2b 重放（偏差 2）。

### 3. 场景 B（新增：挂载可见即拒）—— M2b 重放

- `stratix_mission_create`（id=210）→ `mission_1797046845590_9`（11:40:45）；confirm（id=211）→ running。
- `stratix_task_assign`（id=212，T0=11:41:07.866）：

```json
{"ok":true,"data":{"task_id":"task_1797046867873_3","character":{"id":"character_1796571327440_3","name":"试墨","agent_kind":"minimax"},
 "status":"running","mission_id":"mission_1797046845590_9","driver":"external:xunji","origin":"agent",
 "idempotency_key":"probe-race-m2","idempotent_replay":false,"timeout_ms":600000,
 "workspace":{"base_ref":"HEAD","branch":"autopilot/probe-race-m2b","retain":true,"allowed_paths":["reports/weak-model"],"forbidden_paths":[],"verification_commands":["true"]},
 "queued_at":1797046867873}}
```

回执解析完成 T=11:41:07.895；**下一毫秒**（T1=11:41:07.896）`stratix_mission_cancel`（id=213）→ **拒**：

```json
{"ok":false,"error":{"code":"illegal_transition",
 "message":"编组任务「竞态封堵验收探针M2b（可删）」当前是 running 相位，名下还有 1 条挂载任务没收尾（在跑 1 条）—— 撤任务不等于撤活儿",
 "hint":"撤任务不等于撤活儿 —— 先让挂载任务收尾：用 stratix_task_cancel 停掉在跑的 / 撤掉排队的挂载任务；它们全部收尾后再取消这条编组任务（挂载结清时本工具会放行，任务转 cancelled 留墓碑）"}}
```

判定：**符合预期**——修复后挂载在 assign 受理即占位、回执返回时已物化可见（且试墨 worker 毫秒级拾起、cancel 时已在跑），1ms 裕量的 cancel 被拒，拒因点名未结清挂载。这正是修复前会被误判结清放行的竞态窗口。

### 4. 场景 C（回归：结清后放行）

**M2b 路径（完成结清 → 显式 cancel 放行）**：

- `stratix_task_cancel`（id=214，仅 task_id+reason，11:41:43）→ **拒**：`driver_not_active`「driver『external:mcp』不是活跃驱动者」。schema 实读：task_cancel 的 `driver` 缺省用当前 MCP 端点身份（`src/stratix-gateway/mcp/tools/task.ts:977`）。此时挂载任务已**自然完成**（goal「执行 date 后立即结束」，回执时已 running，36 秒窗口内跑完）——即使带 driver，也已终态不可撤（偏差 3）。
- `stratix_mission_cancel`（id=215）→ **ok 放行**：

```json
{"mission_id":"mission_1797046845590_9","previous_phase":"awaiting_review","abandoned":true,"released":true,
 "mounted_tasks":{"total":1,"active":0},
 "note":"复核没过、这条单不再要了：编组任务已放弃（awaiting_review → cancelled，留墓碑）；挂载任务已结清，在制名额立即归还。"}
```

- 复核（id=216）：phase=cancelled，`task_totals{total:1,completed:1,running:0,failed:0}`；`stratix_task_status`（id=217）：`task_1797046867873_3` status=**completed**。

**M2c 路径（字面步骤重放：task_cancel → cancel，受控停止结清）**：

- 建 M2c（id=220）→ `mission_1797047006829_13`（11:43:26）；confirm（id=221）→ running；assign（id=222，幂等键改 `probe-race-m2c`，偏差 5）→ ok：`task_1797047006867_6`，T0=11:43:26.859，回执完成 11:43:26.919。
- `stratix_task_cancel`（id=223，**带 `driver:"external:xunji"`**，回执返回后立刻 11:43:26.919）→ **ok**：`{"status":"running","previous_status":"running","stopped":true,"idempotent":false,"reason":"任务已被 driver「external:xunji」请求停止：竞态探针场景C：结清后放行验证"}`——受控停止已受理，但终态收尾在途。
- `stratix_mission_cancel`（id=224，11:43:30.219，+3.3s）→ **拒**：「名下还有 1 条挂载任务没收尾（在跑 1 条）」——收尾中的挂载按未结清计，判定正确。
- 轮询（id=230，11:44:13）：任务已 **failed**（受控停止按既有语义收尾为 failed）。
- `stratix_mission_cancel` 重试（id=231）→ `mission_terminal`「编组任务已收尾（cancelled 相位），不能再撤」：挂载任务 failed 时编组已按「失败 → 按中止收尾（cancelled）」**自动结清**（`src/stratix-gateway/mcp/tools/task.ts:270` 的语义），显式 cancel 到达时已终态，正确拒绝、不改写历史。
- 复核（id=232/233）：`mission_1797047006829_13` phase=**cancelled**，`task_totals{total:1,completed:0,running:0,failed:1}`；`task_1797047006867_6` status=**failed**。无泄漏、墓碑在。

判定：**判据达成**——「结清后放行」在两路结清语义下都成立（完成 → awaiting_review 后显式 cancel 放行 `released:true`；失败 → 自动中止收尾 cancelled，后续显式 cancel 正确 `mission_terminal`）。字面步骤「task_cancel → 显式 mission_cancel 出 `released:true`」未在 M2c 复现出回执：受控停止的终态收尾（数秒）慢于显式 cancel 的到达，而失败结清又自动收掉了编组（偏差 4）。

## 探针终态交代（不留悬空）

| 对象 | id | 终态 |
|---|---|---|
| 编组任务 M1 | `mission_1797046712795_1` | cancelled（墓碑；场景 A 释放口放行，0 挂载） |
| 编组任务 M2（首试） | `mission_1797046761790_5` | cancelled（墓碑；assign 零副作用拒收后被链式 cancel 按 0 挂载放行，提前消耗） |
| 编组任务 M2b | `mission_1797046845590_9` | cancelled（墓碑；挂载完成结清 → awaiting_review → 显式 cancel `released:true`） |
| 编组任务 M2c | `mission_1797047006829_13` | cancelled（墓碑；挂载 failed → 自动中止收尾；后续显式 cancel `mission_terminal`） |
| 挂载任务（M2b） | `task_1797046867873_3` | completed（自然完成，「执行 date 后立即结束」） |
| 挂载任务（M2c） | `task_1797047006867_6` | failed（受控停止收尾，reason 见 id=223 回执） |

挂载 worktree 分支 `autopilot/probe-race-m2b` / `autopilot/probe-race-m2c`（retain=true）由派发方登记，本任务未对其做写操作。

## 偏差（原条款 → 做法 → 理由，留父会话裁决）

1. **curl 模板**：派单说「照抄 reports/weak-model/mission-release-port-live.md 开头的 curl 模板」，该文件实际没有 curl 模板（只有一行方式描述「MCP 直调 7724/mcp，免握手配方，逐条 curl，每次换 id」）。做法：用标准 jsonrpc `tools/call` POST（`Content-Type: application/json` + `Accept: application/json, text/event-stream`），先以只读 `stratix_driver_status` 验证配方存活后再上写操作。
2. **M2 提前消耗**：首试 assign 因参数放置错误被零副作用拒收后，同链的 cancel 把 M2 按 0 挂载放行。做法：以 M2b 重放场景 B（新编组、同角色同 goal）；M2 终态如实入上表。理由：拒收零副作用、cancel 放行本身正确，只是链条顺序导致 M2 未按剧本消耗。
3. **task_cancel 的 driver 门**：R1d 报告（同日上午）task_cancel 未带 driver 即成功；本次不带 driver 被 `driver_not_active` 拒（缺省身份=当前 MCP 端点 `external:mcp`，非活跃）。做法：按 schema 传 `driver:"external:xunji"`（与 assign 同一先例），未做 `stratix_driver_claim` 接管（怕挤掉活跃编排者）。门为何变化未核实，如实记录。
4. **场景 C 字面步骤未复现出回执**：M2c 上 task_cancel（带 driver）成功受理，但受控停止的终态收尾需数秒，期间显式 mission_cancel 被正确拒（收尾中=未结清）；收尾成 failed 后编组已自动中止收尾，显式 cancel 到达即 `mission_terminal`。「结清后放行、结清前拒、终态不改写」三条判据全部实测成立，仅「显式 cancel 出 released:true」这一回执由 M2b 路径（完成结清）覆盖。
5. **幂等键**：派单指定 `probe-race-m2`，已被首个挂载任务消耗（`idempotent_replay:false` 首用）；M2c 重放改用 `probe-race-m2c`——复用原键会触发幂等回放返回旧任务（已终态、挂旧编组），污染场景。M2b 用的仍是派单原键。
6. **assign 参数放置**：`allowedPaths`/`verificationCommands` 为顶层 camelCase（task.ts:229/231/233），不在 workspace 内；首试放错被拒。派单未写明参数形状，以 schema 实读为准。
7. **流程偏差**：`stratix-worker-dispatch` 技能按 AGENTS.md 应开工前读，本次在写报告前补读；基线漂移核对、单提交、报告字段均按技能规则执行。

## 自报模型与通道

- 通道：OpenClaw（角色：负暄，openclaw 通道基础活 worker）
- 模型：运行时上下文 Current model identity = `newapi/qwen4-35b-a3b`（默认链 `newapi/glm-5.3-flash`；本次会话按运行时标识如实自报，未切换）
- 写范围：仅 `reports/weak-model/mission-release-port-race-live.md`（本文件）；未改任何源码；未 push / 未开 PR / 未 merge；无伪造测试、无伪造模型身份。

## 不确定处（如实记录）

1. `575d4f59` 悬空、lint 修复未进 master（0 节）：建议父会话尽快 cherry-pick 或手工重放该 import 重排（悬空提交可被 gc）；本探针不越权改源码。
2. task_cancel driver 门相对 R1d 报告的行为变化原因未核实（是网关门收紧还是 MCP 端点身份变化），未深查——不影响本探针判定，记录在案。
3. 场景 B 的 1ms 裕量是 shell 串接下能做到的最小间隔；更紧的进程内竞态（assign 处理中途 cancel）超出本探针工具面，未覆盖。修复的「受理即占位」设计（await 前登记）由单测 `mission-release-port-race.test.ts`（+234 行，随 165ec60e 进 master）覆盖，本探针只证真机口径。