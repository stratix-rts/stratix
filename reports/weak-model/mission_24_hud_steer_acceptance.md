# HUD task.steer world-sync 入口验收报告（mission_1797017966689_24 · 发版验收）

- 角色：砌墨（openclaw 通道）· 运行时模型标识：`newapi/qwen4-35b-a3b`
- node -v：`v23.11.1`（mise 钉扎 `mise where node@23.11.1`；系统默认 node 为 v24.22.1，未用于本单）
- pwd：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797023951712_1/worktree`
- 分支：`autopilot/hud-steer-acceptance`
- 现场：`git log -1` = `a4a1066c Merge branch 'autopilot/hud-task-steer-wiring' …`（一线）；`curl -s http://127.0.0.1:7724/health` 回 `"commit":"a4a1066cc41f82802046db1c8bd53f4b83897820"`、websocket/http running ✓
- 本单为续轮：上一回合中断，辅助任务 `task_1797024076441_3`（负暄，character_1796736698917_1）已在上一轮派出并跑到终态，其证据按追加指令复用；本轮补发终态拒因、MCP 对照与 Notice 取证。

## 时间线（GMT+8，2026-12-12）

| 时刻 | 事件 |
|---|---|
| 05:21:16 | 辅助任务 task_started（上一轮派出） |
| 05:21:51 | world-sync steer 受理（steer.jsonl `at`；session.log「已追加指令」step） |
| 05:21:52 | session.log「追加指令后续一轮」step（mode=restart） |
| 05:24:31 | 辅助任务 completed（output_tail 含指令原文 echo） |
| 05:25:06 | 终态 steer 首条拒因（上一轮；journal warn） |
| 05:26–05:27 | 本轮续接：预检、health、证据复用核对 |
| 05:27:42 | 本轮 world-sync 终态重发 → rejected（证据②）+ journal warn |
| ~05:28 | MCP `stratix_task_steer` 对照 → `task_not_steerable`（证据③） |
| 05:27:57 / 05:30:55 | MCP `stratix_world_snapshot` 两次（含拒因后同秒紧耦合）→ 均无 notices 字段（证据④） |
| 05:31:55 / 05:32:19 | /tmp 探针拒因（journal warn 各一条） |
| 05:32:52 | /tmp 探针2：拒因后 WS snapshot 推流命中 warn 级 Notice（证据④补充，WS 面） |

## 预检（§1）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797023951712_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/hud-steer-acceptance
$ git log -1 --oneline
a4a1066c Merge branch 'autopilot/hud-task-steer-wiring' —— HUD task.steer 执行环接线：…（mission_1797017966689_24 · R1）
$ node -v   # PATH 前置 mise node@23.11.1
v23.11.1
$ curl -s http://127.0.0.1:7724/health
{"status":"ok",…,"commit":"a4a1066cc41f82802046db1c8bd53f4b83897820",…}
```

## 证据①：world-sync steer 对运行中任务 —— 受理真达执行环

steer.jsonl（`/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797024076441_3/steer.jsonl`）原文：

```json
{"taskId":"task_1797024076441_3","characterId":"character_1796736698917_1","who":"world-sync:hud-acceptance","instruction":"追加冒烟指令（world-sync 入口验收）：把本行原文 echo 一遍后收尾","at":1797024111304,"mode":"restart"}
```

session.log（同目录）「追加指令 / 续轮」step 行原文：

```
{"type":"step","payload":{"label":"已追加指令","detail":"mode=restart"},"createdAt":1797024111304,"sessionId":"session_task_run_1797024076444_3","seq":5}
{"type":"step","payload":{"label":"追加指令后续一轮","detail":"mode=restart"},"createdAt":1797024112063,"sessionId":"session_task_run_1797024076444_3","seq":6}
```

辅助任务 output_tail（证明指令真达执行环并被 echo）：

> 收到追加指令，原文 echo 一遍：
> \> 追加冒烟指令（world-sync 入口验收）：把本行原文 echo 一遍后收尾
> …本轮开工时追加指令已随任务送达，按中断条款处理——echo 原文后收尾，冒烟循环未再起跑，不假装它跑过。

如实说明：上一轮的 `command.ack` 原文未留存（上一回合中断、无产出文本）；受理事实以 steer.jsonl 落盘记录 + session.log step 行 + output_tail 为准，正是 §3 的取证口径。

## 证据②：world-sync steer 对终态任务 —— 拒因原文

`node /tmp/steer-via-world-sync.mjs --task-id task_1797024076441_3 --instruction '终态复验（world-sync 入口验收）：本条应被拒' --by 'world-sync:hud-acceptance'`（05:27:42）：

```
# snapshot seq=30 target=task_1797024076441_3 status=completed
{"type":"command.ack","commandId":"hud-acc-b64f063bac10","ok":false,"seq":30,"error":{"code":"rejected","message":"命令被 core 状态机拒绝：追加指令未受理（not-running）：任务「task_1797024076441_3」当前是 completed 相位，只有运行中的任务能追加指令（任务 task_1797024076441_3）"}}
```

实例日志同刻 warn（journalctl -u stratix-autopilot.service）：

```
12月 12 05:27:42 omarchy npm[951515]: [Stratix][service] task.steer 未受理（not-running）：任务「task_1797024076441_3」当前是 completed 相位，只有运行中的任务能追加指令
```

## 证据③：MCP 对照 —— task_not_steerable 同语义

`stratix-mcp.py stratix_task_steer '{"task_id":"task_1797024076441_3","instruction":"MCP 对照（world-sync 入口验收）：终态任务应拒","by":"external:xunji"}'`：

```json
{"ok": false, "error": {"code": "task_not_steerable", "message": "任务「task_1797024076441_3」当前是 completed 相位，只有运行中的任务能追加指令", "retryable": false, "hint": "先查 stratix_task_status 看当前相位：只有正在跑（本进程有执行现场）且上一条追加指令已被接手的任务才接追加", "details": {"code": "not-running", "reason": "任务「task_1797024076441_3」当前是 completed 相位，只有运行中的任务能追加指令"}}}
```

两入口拒因同语义（not-running / completed 相位）。附注：首次调用误用 `taskId` 键名被 `invalid_arguments` 拒绝（hint：本工具只接受 `task_id / instruction / by`，键名逐字按 schema），改 `task_id` 后通过——schema 严格性符合预期。

## 证据④：拒因 Notice 可见性

**按 SPEC 指定路径（MCP `stratix_world_snapshot`）：无。**

- 快照返回 `data` 键为 `taken_at / units / missions / tasks / characters / totals`，**不含 notices 字段**；tools/list 的 inputSchema（filters：domains/unit_ids/unit_status/mission_phase/task_status/character_ids/limit）也无任何 notices 相关参数——不是参数没试对，是该工具面根本不投影 notices。
- 全文检索（05:27:57 与拒因后同秒紧耦合 05:30:55 两次快照）：`notice` 命中 0 次。
- 实例日志的 logger warn 部分属实（05:25:06 / 05:27:42 / 05:30:55 / 05:31:55 / 05:32:19 / 05:32:52 各一条，见证据②引文），但 Notice 在 MCP 快照面不可见。

**补充取证（world-sync WS 快照推流面，HUD 同一消费面）——pushNotice 接线本身是活的。** /tmp 探针（steer 拒因后监听 8s）收到的 snapshot 原文：

```json
{"type":"snapshot","seq":39,"state":{…,"notices":[{"id":"notice_task_steer_task_1797024076441_3_1797024772459","level":"warn","text":"追加指令未受理（not-running）：任务「task_1797024076441_3」当前是 completed 相位，只有运行中的任务能追加指令（任务 task_1797024076441_3）","createdAt":1797024772459,"expiresAt":1797024778459,"source":"service/stratix-service"}]}}
```

warn 级、文案与断言一致、`source=service/stratix-service` ✓。观察项（不影响判定）：拒因后同一连接的下一帧 snapshot（seq=38，05:32:50 前后）仍携带 05:32:19 创建、已过 `expiresAt`（6s 窗）的旧 Notice——快照广播侧未按时效剪枝，HUD 侧按 `expiresAt` 过滤可兜住（core/store.ts pruneNotices 只在 push 时剪）。

## 结论

**不通过**（按 §5 字面口径）。理由：SPEC 指定的验证路径 `stratix_world_snapshot` 返回里没有 notices 字段，「拒因 Notice 经 MCP 快照可见」这条核心断言真机取不到。

但根因定位明确、不是接线断：`pushNotice`（warn + source=service/stratix-service + 断言文案）在 world-sync WS 快照推流面实测在推（证据④补充原文），logger warn 也在实例日志属实；缺口是 **MCP `stratix_world_snapshot` 工具面不投影 notices**。建议记后续任务二选一：给 MCP 快照补 notices 投影（注意 6s 过期窗与取数时序），或把本条验收口径正式改到 WS 快照面。
