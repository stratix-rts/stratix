# steer 发版验收报告（mission_1797008960193_18 · 发版验收）

- 执行角色：观澜（character_1796484736671_1，claude-code 通道）
- 模型标识：MiniMax-M3.1-Flash（会话 `ANTHROPIC_MODEL`）
- 任务号：`task_1797015387491_1`；driver = `external:xunji`
- `node -v`：`v23.11.1`（`env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
- `pwd`：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797015387491_1/worktree`
- `git rev-parse --abbrev-ref HEAD`：`autopilot/mission18-release-acceptance`

---

## 结论（先说结果）

**验收不通过。**

不是「父会话没来得及 steer」的时间问题，而是**发版内容本身有缺口**：专用实例跑的这一版（`4dd58214`）里，`stratix_task_steer` 工具虽然**已经注册并对外可见**，但它依赖的 `host.steerTask` 执行环端口**从未被接进 MCP host**。工具在守门第一道就撞上 `if (!host.steerTask)` → 如实报 `internal_error`，**永远走不到**产生 `task_not_steerable` 的那一段。因此：

- 追加指令这条链路在真机上**根本不可能受理**（父会话 steer 我 ⇒ 必得 `internal_error`，而非中止当前轮 + 续一轮）；
- `task_not_steerable` 错误码在真机上**不可达**（期望的探针结果拿不到，拿到的是 `internal_error`）；
- `steer.jsonl` 审计**不可能产生**（审计回调挂在 `onTaskSteer` 上，只在受理成功时才落盘）。

三个验收目标（真机 steer / steer.jsonl 审计 / `task_not_steerable` 探针）**全部未达成**，mission_18 现阶段**不能关单**。

---

## 1. 预检证据（第一轮，2026-12-12 02:56 前后）

```
$ git log -1 --oneline
4dd58214 Merge branch 'stratix/task_1797013751743_31' —— LPC/OGA 素材选包台账（观澜 R1+R2）：42 行台账 30 可用（GPL 档/许可不明一律不用）+ scripts/check-asset-ledger.mjs 离线校验（selftest 13 样本），父会话抽查 3 链接与上游许可一致

$ git status --short
（空）
```

发版冒烟证据 —— `--tools` 输出里 `stratix_task_steer` **在场**：

```
$ python3 /home/hotjp/.openclaw/workspace/scripts/stratix-mcp.py --tools
stratix_world_snapshot
stratix_driver_status
stratix_driver_claim
stratix_task_assign
stratix_task_status
stratix_task_result
stratix_task_list
stratix_task_wait
stratix_task_cancel
stratix_task_steer          ← ★ 发版冒烟证据（工具已注册、已可见）
stratix_mission_create
...
```

进一步核对**真机** `tools/list`（直连 `http://127.0.0.1:7724/mcp`）：工具总数 **50** 件，其中 `stratix_task_steer` 的完整 spec（描述 / `inputSchema` / `maxLength: 8000` / `by` 约束）已按预期上线。**结论：注册层没问题，缺的是执行环接线。**

实例版本对齐（`/health`）—— 确认测的正是本次发版那一版：

```
$ curl -s http://127.0.0.1:7724/health
{"status":"ok", ... "commit":"4dd58214469e6de8069474f69def39d0757215e1",
 "startedAt":1797015285661,   # 实例 02:54:45 起
 "build":{"taskEngine":{"status":"fresh","fresh":true}}}
```

时间线（ms → 本地）：

| 事件 | 时间 |
|---|---|
| 实例启动（`startedAt`） | 02:54:45 |
| 本任务创建 / 开跑 | 02:56:27 |
| 父会话写下 R2 接线补齐合同 | 03:03:06 |
| 父会话在专用实例实测 steer（记于该合同 §0） | 03:04 |
| R2 接线补齐任务被**取消** | 03:19:44 |

## 2. 第一轮在做什么（窗口垫步 + 保活等待）

垫步 jest（**窗口垫步，非门禁**；本轮**未被** steer 打断，如实记录）：

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/architecture --runInBand > /tmp/m18-acceptance_arch.log 2>&1; echo "arch jest exit=$?"
arch jest exit=0

Test Suites: 5 passed, 5 total
Tests:       31 passed, 31 total
Time:        8.738 s
```

保活等待（第一轮 SPEC 指定的 20 次心跳，**全部走完，无一次被 steer 打断**）：

```
[wait-steer 1] 02:56:50
...
[wait-steer 10] 03:05:50
[wait-steer 11] 03:06:53
...
[wait-steer 20] 03:15:53
```

之后又补等了一轮（03:21:56 → 03:28:56，8 次心跳，每次都检查审计文件是否出现），同样**没有 steer**。

**未收到 steer。** `stratix_task_status` 全程相位：

```
status: running | started_at: 1797015387501 | ended_at: None
```

任务全程 `running`，从未出现中止/续轮。

## 3. 追加指令原文

**无。** 第二轮从未发生 —— 父会话没有发出任何追加指令，本会话也没有收到任何追加消息。

（父会话自己的 R2 接线补齐合同 `dispatch-specs/mission-steer-wiring-r2.md` §0 里写明了原因：「组合根从没把 `steerTask` 端口接进 MCP host，真机对 running 任务发 steer 一律回 `internal_error`『本进程没有任务执行环』（父会话 03:04 在专用实例实测）」——父会话 03:04 的那次实测就是被这个缺口挡住的，它当场就撞上了同一堵墙。）

## 4. `steer.jsonl` 审计行原文

**无。**

```
$ ls /home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797015387491_1/
ls: 无法访问 '.../task_1797015387491_1/'：没有那个文件或目录

$ cat .../task_1797015387491_1/steer.jsonl
cat: .../task_1797015387491_1/steer.jsonl: 没有那个文件或目录
```

补充核查：**全盘 447 个任务目录里，一个 `steer.jsonl` 都没有**（`find .../task-artifacts/ -name steer.jsonl` 零命中）—— 这不是本任务的个别现象，是该版本从未受理过任何一条追加指令。

审计落盘本身的代码是**在**的（`src/app/services/persistence/task-steer-audit-node.ts`，S2b 交付），挂在 `onTaskSteer` 回调上（`src/stratix-gateway/index.ts:397`），而该回调只在 `TaskService.steerTask` **受理成功**时才被调 —— 受理从未发生，审计自然无从产生。

## 5. 探针结果（期望 `task_not_steerable`）

**拿到的是 `internal_error`，不是 `task_not_steerable`。** 原文：

### 5.1 探针 A —— 对**未在跑**的任务发 steer（queued 任务 `task_1797015791031_3`）

这是最该吐 `task_not_steerable`（拒因 `not-running`）的用例：

```
$ python3 .../stratix-mcp.py stratix_task_steer '{"task_id":"task_1797015791031_3","instruction":"验收探针：请忽略这条指令。","by":"external:xunji"}'
stratix_task_steer 失败: {"ok": false, "error": {
  "code": "internal_error",
  "message": "本进程没有任务执行环，无法给在跑的任务追加指令",
  "retryable": true,
  "hint": "追加指令需要与执行环同进程（MCP 与 service 同进程时可用）"}}
```

### 5.2 探针 B —— 对**自己在跑**的任务发 steer（`task_1797015387491_1`，活跃 driver 正确）

父会话要做的那件事，同一条路径：

```
$ python3 .../stratix-mcp.py stratix_task_steer '{"task_id":"task_1797015387491_1","instruction":"验收探针（自测）：请忽略本条追加指令。","by":"external:xunji"}'
stratix_task_steer 失败: {"ok": false, "error": {
  "code": "internal_error",
  "message": "本进程没有任务执行环，无法给在跑的任务追加指令",
  "retryable": true,
  "hint": "追加指令需要与执行环同进程（MCP 与 service 同进程时可用）"}}
```

### 5.3 探针 C —— 副驾端点 `/mcp/copilot`（同一工具，同一结果）

```
POST http://127.0.0.1:7724/mcp/copilot  → stratix_task_steer
{"ok":false,"error":{"code":"internal_error","message":"本进程没有任务执行环，无法给在跑的任务追加指令","retryable":true,"hint":"追加指令需要与执行环同进程（MCP 与 service 同进程时可用）"}}
```

### 5.4 对照组 —— 守门链**其余**分支都正常（证明不是工具整体坏了）

守门顺序在 `src/stratix-gateway/mcp/tools/task.ts`：入参校验 → ① 任务存在（:1029）→ ② 副本归属（:1035）→ ③ driver 归属 → **④ `if (!host.steerTask)`（:1258）→ ⑤ `host.steerTask(...)`（:1264）**。

`task_not_steerable` 是挂在 ⑤ 的 outcome 分支上的（`tools/task.ts:1290` 一带），而 ④ 在它**之前** ⇒ **端口缺席 ⇒ `task_not_steerable` 不可达**。实测前三级都正常放行/拒对：

| 探针 | 实得 | 应得 |
|---|---|---|
| 不存在的任务 id | `task_not_found`（"任务「task_does_not_exist_probe_zzz」不存在"） | ✅ |
| 非活跃 driver | `driver_not_active`（"项目「wsp_sandbox」当前由 driver「external:xunji」编排"） | ✅ |
| **未在跑 / 在跑的任务发 steer** | **`internal_error`（"本进程没有任务执行环"）** | ❌ **应为 `task_not_steerable`** |

### 5.5 根因定位（只读核对，未改任何实例代码）

| 层 | 状态 |
|---|---|
| 工具注册（`mcp/server.ts:107`，`tools/list` 50 件含本工具） | ✅ 已上线 |
| 工具实现（`tools/task.ts:1164`）+ 守门 + 错误码映射 | ✅ 在 |
| 错误码登记（`mcp/envelope.ts:96` `task_not_steerable`；`mcp/types.ts:213`） | ✅ 在 |
| 端口契约（`mcp/types.ts:460` `readonly steerTask?`） | ✅ 在 |
| **权威实现（`app/services/task-service.ts:5219` `steerTask`；:5400 导出）** | ✅ **在** |
| **审计落盘（S2b：`task-steer-audit-node.ts`；`index.ts:331,397` `onTaskSteer`）** | ✅ **在** |
| **组合根接线：`mcp/context.ts` 的 `CoreMcpHostOptions`（:75 旁只有 `stopTask`）与 :287 的条件挂载** | ❌ **缺** |
| **组合根接线：`index.ts` 两处 host options（:582 / :616 只有 `stopTask`）** | ❌ **缺** |
| **HUD 侧 `core/runtime.ts:201/622` 的 `taskSteer` 端口注入** | ❌ **缺**（全仓 `taskSteer:` 无任何注入点 ⇒ `core/runtime.ts:913` 恒走 `reportUnhandled`） |

姊妹端口 `stopTask`（task_252）接线完整可作模板 —— 这正是父会话 R2 合同里说的「照它抄即可」。

**两条入口都断**（实测复核）：

- MCP 入口 ⇒ `internal_error`「本进程没有任务执行环」（§5.1–5.3）；
- HUD/world-sync 入口（`task.steer` 已在 `world-sync/protocol.ts:505` 入册）⇒ 发过去后 `command.ack` 回 `ok:false` / `internal_error`「命令裁决超时（5000ms 内无落点）：无人接管或未落地」。

**这不是「这一版没发」的偶然**，而是接线缺口确实**全仓无有**：扫过 `git for-each-ref` 的 **846 个 ref** 以及 `git rev-list --all --reflog` 的 400 个提交，**没有任何一处** `src/stratix-gateway/mcp/context.ts` 含 `steerTask`；`origin/master`（`8bdc1724`）同样没有。即该缺口**至今未修**。

### 5.6 工具本身逻辑是对的（不是实现 bug，是接线 bug）

```
$ npx jest src/stratix-gateway/mcp/__tests__/task.test.ts -t "steer" --runInBand
exit=0
Test Suites: 1 passed, 1 total
Tests:       76 skipped, 10 passed, 86 total
```

用例组自带 `steerTask` 端口 ⇒ 全绿。**这正说明缺口在组合根接线**（用例自己手工挂了端口，真实进程没挂）。

## 6. world 快照 steer 证据

**无。**

```
$ python3 .../stratix-mcp.py stratix_world_snapshot '{}'
data.tasks.items = [
  {"id":"task_1797015387491_1","character_id":"character_1796484736671_1","status":"running", ...},
  {"id":"task_1797015791031_3","character_id":"character_1796484736671_1","status":"queued",  ...}
]
```

快照里**没有任何 steer 状态键**（无 `steerRequests` / `steeredAt` / `lastInstruction` 一类）。全文件里出现的 "steer" 字样**只来自任务 summary 标题文本**（"# steer 发版验收：真机 stratix_task_steer + …"），不是状态字段。`data.units` 里观澜 `unit_character_1796484736671_1` = `status:"busy"`（在跑），无 steer 相关标记。

## 7. 偏差 / 拿不准的

- **偏差**：SPEC 第 2 节（被 steer 后取证）整体未发生 —— 父会话的追加指令从未到达。取证改由**自跑探针**完成（§5），如实标注结果与 SPEC 期望的差异。
- **SPEC §1.4 的兜底**：20 次心跳走完仍未被 steer ⇒ 按 SPEC「把『未收到 steer』如实写进报告 + 标注验收未完成」收尾。本报告在此之上补上了**根因**（不是「父会话没来」，而是「来了也会被 `internal_error` 挡回」），供父会话直接决策。
- **未越界**：本单是文档单，只写了 `reports/weak-model/mission_18_release_acceptance.md` 一个文件；未改实例代码、未改 MCP 脚本、未联网、未 push / PR / merge。§5.5 的根因定位全为**只读核对**（`grep` / `git show` / `tools/list` / `world_snapshot`）。
- **拿不准**：父会话 R2 接线补齐任务 `task_1797015791031_3` 于 03:19:44 被**取消**（`status:"cancelled"`，output「任务在排队时被取消」）。取消原因不在我可读范围内（`ledger` 记的是 `outcome cancelled`，无理由字段）—— 究竟是改判「先关单」还是另有安排，我不确定；报告只陈述事实。
- **一条未经证实、但值得父会话核对的推论**：由于 MCP 与 HUD **两条**入口的 `taskSteer` 端口都未注入，仅补 MCP host 接线（父会话 R2 合同 §0 列的四样）能让 `stratix_task_steer` 工具跑通，但 **HUD 侧 `core/runtime.ts` 的 `taskSteer` 端口注入**不在该合同范围内 —— 若验收口径含 HUD 入口，需另补一处。这条我按「未实测，仅代码层观察」标注。

## 8. 证据文件索引

| 路径 | 内容 |
|---|---|
| `/tmp/m18-acceptance_01.log` | `--tools` 输出（含 `stratix_task_steer`） |
| `/tmp/m18-acceptance_02.log` | 首次 `stratix_task_status`（running / mission / driver / workspace） |
| `/tmp/m18-acceptance_03.log` | 心跳走完后复查 `stratix_task_status` |
| `/tmp/m18-acceptance_04.log` | `stratix_driver_status`（`external:xunji` 为活跃 driver） |
| `/tmp/m18-acceptance_05_world.json` | `stratix_world_snapshot` 原始返回（无 steer 键） |
| `/tmp/m18-acceptance_06_probe_queued.log` | 探针 A（queued 任务 ⇒ 实得 `internal_error`） |
| `/tmp/m18-acceptance_07_probe_self.log` | 探针 B（自己在跑任务 ⇒ 实得 `internal_error`） |
| `/tmp/m18-acceptance_08_steer_unit.log` | steer 用例组（10 passed） |
| `/tmp/m18-acceptance_arch.log` | 窗口垫步 jest（31 passed, exit 0） |

## 9. 给父会话的关单建议

**mission_18 暂不可关单。** 建议顺序：

1. 补组合根接线并合进 master：父会话 R2 合同 §0 的四样（`index.ts` 两处 host options + `context.ts` 字段与条件挂载 + 接线测试），**照 `stopTask` 同款纪律**（缺省不挂键）；
2. 顺带补 HUD 侧 `core/runtime.ts` 的 `taskSteer` 端口注入（否则 `task.steer` 命令仍无人接管）；
3. 重新发版 → 重启专用实例 → 重跑本验收单（真机 steer 一条 + 读 `steer.jsonl` + 探针取 `task_not_steerable`）。
