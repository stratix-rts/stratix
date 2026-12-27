# 发版验收报告 · 服务重启后合法 queued 任务重新交给任务泵（mission_1796650455800_8）· master `6fe06ba3`

- worker：砌墨（openclaw 通道；模型标识取自运行时上下文：`newapi/glm-5.4`）
- 任务号：`task_1796771548816_2`（真源：Stratix MCP `stratix_task_list` 返回的 `taskId`，与 worktree 目录名一致）；编组任务 `mission_1796650455800_8`
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796771548816_2/worktree`
- 分支：`autopilot/release-6fe06ba3-verify-queued-requeue`，HEAD = `6fe06ba38818ca64a6f0dbdf98550c977b318c0d`（#180 合并提交，也是基线）
- 运行时：node `v23.11.1` / npm `10.9.2`（`.mise.toml` `node = "23.11.1"`、`.nvmrc` `23.11.1`、`engines.node ">=23.11.0 <24"`；每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`）
- 取证窗口：2026-12-08T23:12:40Z 开工，读数截至 23:14:28Z，报告落盘 2026-12-08T23:18:06Z。时间一律 UTC；journal 行是本机时间（CST = UTC+8）。
- 本单只写这一份报告：源码、测试、文档零改动；没调任何写类 MCP 工具、没发 world-sync 命令、没重启服务；`stratix-autopilot-data/` 下只以只读方式打开了证据文件这一个（第 4 节），其余只进本 worktree。

先把状态画清楚：修复在位、两枚探针都中、journal 两行都在。**唯一对不上的是 active 列表非空 —— 那 1 条就是本单自己。**

## 总判

**FAIL（严格口径，按派单第 6 条）。** 不符项只有 1 条，是检查 3 的 active 列表；没有别的 FAIL。

| 项 | 判定 | 依据 |
|---|---|---|
| 1 服务版本 | PASS | 本单读数（23:13:03Z） |
| 2 修复在运行实例源码里 | PASS | 本单读数 |
| 3 探针 B / 探针 A / journal | PASS / PASS / PASS | 本单读数 |
| 3 active 列表「预期没有任何在办任务」 | **FAIL** | 非空：`count=1`，唯一一条是本单 `task_1796771548816_2`（见偏差 D1） |
| 编组口径 ① 恢复后重新入队执行 | PASS | 证据 ③⑤ + 本单读数 |
| 编组口径 ② 唯一受控通道 + 审计 | 重新入队一侧 PASS；作废审计一侧 真机未验证 | 证据 ⑤④⑧ + journal |
| 编组口径 ③ 不存在的排队任务按 task_255 | 真机未验证 | 证据 ⑧：只有单测 |
| 编组口径 ④ 名册靠后角色装得进世界态 | PASS | 证据 ④⑥ |
| 编组口径 ⑤ 进程级证据 queued → completed | PASS | 证据 ③⑤ + 本单读数 |
| 编组口径 ⑥ jest / typecheck / diff --check | PASS（依据证据 ⑦，非本单独立复跑） | 证据 ⑦；本单只复跑定向 5 套 |

active 列表这条的说明：两次读数（2026-12-08T23:13:03Z、23:14:28Z）都是 `count=1`、`next_cursor=null`，除本单自身外在办任务 0 条。是否本单引入：是，属自指 —— 这条是本单自己的在办记录（本单查询时必然 `running`），不是重启遗留，也不是产品缺陷；本单零源码改动。要不要按「除自身外为空」放行，留父会话裁决。

## 开工现场（原样输出）

```
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796771548816_2/worktree && pwd && git rev-parse --abbrev-ref HEAD && git rev-parse HEAD && git status --short | head -20 && date -u +"%Y-%m-%dT%H:%M:%SZ"
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796771548816_2/worktree
autopilot/release-6fe06ba3-verify-queued-requeue
6fe06ba38818ca64a6f0dbdf98550c977b318c0d
2026-12-08T23:12:40Z
```

下面是一条命令链，按命令拆开抄；输出原样，括号里的说明是本单加的注。

```
$ git -C /home/hotjp/Work/stratix worktree list | grep autopilot/release-6fe06ba3-verify-queued-requeue
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796771548816_2/worktree                                    6fe06ba3 [autopilot/release-6fe06ba3-verify-queued-requeue]
$ git log --oneline -3
6fe06ba3 Merge pull request #180 from stratix-rts/autopilot/mission-instance-load-inflight-first-final
958dba7a fix(persistence): 副本装载在办优先 + 历史窗口按角色公平分配（task_1796769725970_1）
d19c3a44 Merge pull request #179 from stratix-rts/autopilot/mission-queued-requeue-on-boot-final
$ git diff 6fe06ba3..HEAD --stat
（无输出）
$ git status --short
（无输出）
$ git rev-parse --short origin/master && git log --oneline 6fe06ba3..origin/master
6fe06ba3
（第二段无输出：基线无漂移 —— 本地引用视角，没 fetch）
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v && env PATH="$(mise where node@23.11.1)/bin:$PATH" npm -v
v23.11.1
10.9.2
```

worktree 里的 `node_modules` 是指向主检出 `/home/hotjp/Work/stratix-autopilot/node_modules` 的符号链接，开工时已在，不是本单建的。

## 1. 服务版本 —— PASS

读数时间 2026-12-08T23:13:03Z。

```
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796771583696,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"6fe06ba38818ca64a6f0dbdf98550c977b318c0d","startedAt":1796771472785,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","distFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966"}}}
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 6fe06ba38818 HEAD && echo contains-r2
contains-r2
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor d19c3a44a7df HEAD && echo contains-r1
contains-r1
```

- `health.commit` = `6fe06ba38818ca64a6f0dbdf98550c977b318c0d`，以 `6fe06ba3` 开头；`taskEngine` `fresh:true`（dist 指纹 = 源码指纹）；`startedAt=1796771472785` = 2026-12-08T23:11:12.785Z。
- 主检出 `/home/hotjp/Work/stratix-autopilot`：`rev-parse HEAD` = `6fe06ba38818ca64a6f0dbdf98550c977b318c0d`，`rev-parse --abbrev-ref HEAD` 输出 `HEAD`（游离 HEAD，如实记录，不计 FAIL）。

## 2. 修复在运行实例的源码里 —— PASS

四条 grep 全部命中，行号与证据 ② 一致。

```
$ grep -n "requeueOnBoot" /home/hotjp/Work/stratix-autopilot/src/app/services/task-service.ts | head -3
1694: * 开机重新入队（`requeueOnBoot`，@since task_1796767995938_7）的日志行最多列多少个任务 id
1746:  requeueOnBoot(): { readonly requeuedTaskIds: readonly string[] };
2886:  const requeueOnBoot = (): { readonly requeuedTaskIds: readonly string[] } => {
$ grep -n "requeueOnBoot\|project.changed" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/service/stratix-service.ts
644:     *   `project.changed` 是 core 在「装载完成 + 写完 activeInstanceId」之后广播的权威信号
646:     * why 可以反复调：`requeueOnBoot` 幂等（已在内存队列里的不重复入，非 queued 的不碰）
650:      if (event.type !== 'project.changed' || event.instanceId === null) return;
651:      executionLoop.requeueOnBoot();
658:    taskService.requeueOnBoot();
$ grep -n "function loadInstanceTasks" /home/hotjp/Work/stratix-autopilot/src/app/services/persistence/instance-loader-node.ts
474:function loadInstanceTasks(
$ grep -n "export function loadInFlightTasks\|export function loadRecentTerminalTasks" /home/hotjp/Work/stratix-autopilot/src/app/services/persistence/task-record-dao.ts
762:export function loadInFlightTasks(
796:export function loadRecentTerminalTasks(
```

## 3. 只读接口读数

读数时间 2026-12-08T23:13:03Z。

### 3-a 探针 B `task_1796769577875_12` —— PASS（`completed`，output 含 `requeue probe ok`）

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_task_status '{"task_id":"task_1796769577875_12"}'
{
 "ok": true,
 "data": {
  "task_id": "task_1796769577875_12",
  "character": {
   "id": "character_1796736698917_1",
   "name": "负暄"
  },
  "status": "completed",
  "mission_id": null,
  "driver": "external:xunji",
  "created_at": 1796769577875,
  "started_at": 1796771493102,
  "ended_at": 1796771506074,
  "output": "requeue probe ok\n\n（点头。按指令没执行任何命令、没动文件，所以没法贴 pwd 输出 —— 拿不准的地方如实写：任务说明要求贴 pwd，但本探针要求零命令，二者冲突时我服从探针本体。）",
  "output_truncated": false,
  "plan": null,
  "workspace": null,
  "poll": {
   "tool": "stratix_task_status",
   "args": {
    "task_id": "task_1796769577875_12"
   }
  }
 }
}
```

### 3-b 探针 A `task_1796769522937_10` —— PASS（`failed`，output 含「服务重启」）

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_task_status '{"task_id":"task_1796769522937_10"}'
{
 "ok": true,
 "data": {
  "task_id": "task_1796769522937_10",
  "character": {
   "id": "character_1796736698917_1",
   "name": "负暄"
  },
  "status": "failed",
  "mission_id": null,
  "driver": "external:xunji",
  "created_at": 1796769522937,
  "started_at": 1796769522938,
  "ended_at": 1796769593312,
  "output": "服务重启导致执行中断",
  "output_truncated": false,
  "plan": null,
  "workspace": null,
  "poll": {
   "tool": "stratix_task_status",
   "args": {
    "task_id": "task_1796769522937_10"
   }
  }
 }
}
```

### 3-c active 列表 —— 字面不符，判 FAIL（偏差 D1）

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_task_list '{"view":"active","limit":20}'
{
 "ok": true,
 "data": {
  "tasks": [
   {
    "taskId": "task_1796771548816_2",
    "characterId": "character_1796562375340_2",
    "instanceId": "wsp_sandbox",
    "driver": "external:xunji",
    "status": "running",
    "failureCode": null,
    "workspace": {
     "path": "/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796771548816_2/worktree",
     "branch": "autopilot/release-6fe06ba3-verify-queued-requeue",
     "baseCommit": "6fe06ba38818ca64a6f0dbdf98550c977b318c0d",
     "headCommit": "6fe06ba38818ca64a6f0dbdf98550c977b318c0d",
     "wipCommit": null
    },
    "changes": {
     "files": [],
     "untracked": []
    },
    "verification": {
     "command": null,
     "exitCode": null,
     "passed": null,
     "failed": null,
     "skipped": null,
     "logPath": null
    },
    "writeScope": null,
    "g2": null,
    "postMortem": null,
    "artifacts": {
     "reportPath": null,
     "rescueDir": null,
     "diffPath": null,
     "sessionLogPath": null
    },
    "dependsOn": [],
    "blockedBy": null,
    "segments": [],
    "evaluation": null,
    "goalTitle": "发版验收 · 服务重启后合法 queued 任务重新交给任务泵在新版专用实例上真机实跑",
    "createdAt": 1796771548816,
    "startedAt": 1796771548817,
    "endedAt": null
   }
  ],
  "next_cursor": null
 }
}
```

唯一一条是 `task_1796771548816_2`，即本单。第二次读数（2026-12-08T23:14:28Z）：`ok=True count=1 next_cursor=None`，仍是 `task_1796771548816_2 running wsp_sandbox`。

### 3-d journal —— PASS（预期的两行都在，原样）

```
$ journalctl --user -u stratix-autopilot.service --since "2026-12-09 07:11:08" --no-pager -o cat | grep -E "重新入队|孤儿|副本切换"
[service] 副本切换：大厅 → wsp_sandbox；角色 18 → 18，在办任务 0 → 1
[task-service] 开机重新入队 1 条排队任务：task_1796769577875_12
```

带时间戳的上下文（同一段 journal 加 `-o short-precise`，`…` 省掉的是 syslog 前缀 `omarchy systemd[1156]:` / `omarchy npm[2739473]:`）：

```
12月 09 07:11:09.707131 … Started [systemd-run] /home/hotjp/.openclaw/tools/node-v24.22.1/bin/npm run start:verified.
12月 09 07:11:12.035557 … [start:verified] 构建指纹核实通过，启动 gateway…
12月 09 07:11:33.095257 … [service] 副本切换：大厅 → wsp_sandbox；角色 18 → 18，在办任务 0 → 1
12月 09 07:11:33.111311 … [task-service] 开机重新入队 1 条排队任务：task_1796769577875_12
```

## 4. 父会话实测（证据文件原文）

- 来源：`/home/hotjp/Work/stratix-autopilot-data/release-verification/queued-requeue-on-boot-6fe06ba3-evidence.md`（只读打开）。取证时 94 行、6263 字节，sha256 `ca4ae3c5663fff18eed8e7c7e45233a5a0582dac9cb496d2cbad7e09011cad6c`。
- 贴入件与原文件只差一处：第 46、55 行各去掉行尾 1 个空格（见偏差 D2）；行数 94 不变，其余 92 行逐字节一致（落盘脚本逐行比对）。

````markdown
# 父会话真机取证 · queued 任务重启后重新入队（mission_1796650455800_8）· 专用实例 master 6fe06ba3（2026-12-09 07:11 发版）

- 取证人：父会话（寻迹，cron 4dd8cc5b）；时间一律 UTC。取证脚本：`workspace/tmp/requeue-probe/phase{1,2,3}.sh`（经 Stratix 产品路径派给负暄 / 本地 qwen4）、`workspace/tmp/ws-probe.mjs`（world-sync 客户端）、`workspace/tmp/store-tasks-per-character.mjs`（只读 snapshot）。
- 两次发版：R1 #179 → `d19c3a44`（06:39:49 CST，验收未过）；R2 #180 → `6fe06ba3`（07:11:08 CST，验收通过）。发版前备份 `backups/stratix-pre-m8-*.sqlite`、`stratix-pre-m8r2-*.sqlite` 与对应 world-snapshot。

## ① 服务版本
```
health.commit = 6fe06ba38818ca64a6f0dbdf98550c977b318c0d
taskEngine = fresh True
6fe06ba3 Merge pull request #180 from stratix-rts/autopilot/mission-instance-load-inflight-first-fin
contains-merge-6fe06ba3
contains-merge-d19c3a44
```

## ② 修复在运行实例的源码里
```
1694: * 开机重新入队（`requeueOnBoot`，@since task_1796767995938_7）的日志行最多列多少个任务 id
1746:  requeueOnBoot(): { readonly requeuedTaskIds: readonly string[] };
2886:  const requeueOnBoot = (): { readonly requeuedTaskIds: readonly string[] } => {
644:     *   `project.changed` 是 core 在「装载完成 + 写完 activeInstanceId」之后广播的权威信号
646:     * why 可以反复调：`requeueOnBoot` 幂等（已在内存队列里的不重复入，非 queued 的不碰）
650:      if (event.type !== 'project.changed' || event.instanceId === null) return;
651:      executionLoop.requeueOnBoot();
658:    taskService.requeueOnBoot();
474:function loadInstanceTasks(
503:    loadInFlightTasks(db, {
519:      loadRecentTerminalTasks(db, {
531:      loadRecentTerminalTasks(db, {
762:export function loadInFlightTasks(
796:export function loadRecentTerminalTasks(
```

## ③ 布置（master eb9745c6 上做的）
```
2026-12-08T22:38:42Z task A = task_1796769522937_10
2026-12-08T22:39:37Z A running: sleep pid=2712671
2026-12-08T22:39:37Z task B = task_1796769577875_12
2026-12-08T22:39:42Z B status (before restart): queued
2026-12-08T22:39:43Z A status (before restart): running
```

## ④ 改之前（master d19c3a44，只有 #179 的 requeueOnBoot）：进沙盒后 B 不在世界态里
```
2026-12-08T22:40:10Z health.commit=d19c3a44
2026-12-08T22:40:10Z active list after restart (lobby): [(None, 'queued')]
2026-12-08T22:40:10Z B via task_status in lobby: ERR
2026-12-08T22:40:15Z B still queued after 5s in lobby: [(None, 'queued')]
2026-12-08T22:40:15Z ws probe enter wsp_sandbox:
2026-12-08T22:40:15.626Z ack {"type":"command.ack","commandId":"probe-1796769615611","ok":true,"seq":11}
2026-12-08T22:40:15.638Z snapshot #2 seq=12 {"activeInstanceId":"wsp_sandbox","characters":18,"missions":100,"tasks":100,"units":18}
2026-12-08T22:40:15.639Z closed
2026-12-08T22:40:15Z active list: [(None, 'queued')]
2026-12-08T22:40:18Z journal requeue lines:
[service] 启动孤儿任务对账：1 条 running 任务已落 failed（task_1796769522937_10）
2026-12-08T22:40:18Z B result: status queued | output
世界态里任务按角色分布：前 7 个角色 20 / 20 / 18 / 20 / 4 / 8 / 10 条，第 8 位起全是 0；负暄排第 17 位
stratix_task_status（大厅态）对 B：task_not_found
```

## ⑤ 改之后（master 6fe06ba3，含 #180 装载在办优先）：进沙盒后 B 被装回、重新入队并执行到 completed
```
2026-12-08T23:11:32Z health.commit=6fe06ba3
2026-12-08T23:11:33Z active list in lobby: [('task_1796769577875_12', 'queued')]
2026-12-08T23:11:33Z ws probe enter wsp_sandbox:
2026-12-08T23:11:33.095Z ack {"type":"command.ack","commandId":"probe-1796771493065","ok":true,"seq":11}
2026-12-08T23:11:33.108Z snapshot #2 seq=12 {"activeInstanceId":"wsp_sandbox","characters":18,"missions":100,"tasks":100,"units":18}
2026-12-08T23:11:33.119Z closed
2026-12-08T23:11:35Z journal (requeue / orphan):
[service] 副本切换：大厅 → wsp_sandbox；角色 18 → 18，在办任务 0 → 1
[task-service] 开机重新入队 1 条排队任务：task_1796769577875_12
2026-12-08T23:11:35Z active list: [('task_1796769577875_12', 'running')]
2026-12-08T23:11:40Z active list: [('task_1796769577875_12', 'running')]
2026-12-08T23:11:45Z active list: [('task_1796769577875_12', 'running')]
2026-12-08T23:11:50Z active list: []
2026-12-08T23:11:52Z B task_status: status completed | output requeue probe ok  （点头。按指令没执行任何命令、没动文件，所以没法贴 pwd 输出 —— 拿不准的地方
2026-12-08T23:11:52Z A task_status: status failed | output 服务重启导致执行中断
2026-12-08T23:11:52Z B task_result: status completed | startedAt 1796771493102 | endedAt 1796771506074
```

## ⑥ 世界态分布（进沙盒后，只读 snapshot）
```
{"activeInstance":"wsp_sandbox","characters":18,"tasks":100,"byStatus":{"completed":68,"failed":32},"charactersWithTasks":18,"minPerCharacter":1,"maxPerCharacter":16}
task_1796769577875_12 in store status=completed
task_1796769522937_10 in store status=failed
```

## ⑦ 父会话复核数字（集成分支，基线 = origin/master，无漂移）
- R1 `3d5e7fcb`（#179）：typecheck ×3 = 0；定向 31 套 / 365 条；architecture 5 套 / 31 条；全量 jest 537 passed / 1 skipped 套、8745 passed / 19 skipped / 0 failed 条。
- R2 `958dba7a`（#180）：typecheck ×3 = 0；定向 78 套 / 619 条；architecture 5 套 / 31 条；全量 jest 539 passed / 1 skipped 套、8758 passed / 19 skipped / 0 failed 条；`git diff --check origin/master HEAD` 干净。

## ⑧ 没做的（如实）
- 「角色或副本已不存在的排队任务仍按 task_255 处理、两套规则不互相覆盖」只有单测（#179 / #180 的服务级用例），这次真机上库里没有这样的行。
- 重启后若一直没人进副本，queued 任务不会被交还（开机是大厅态、任务不进 store）；专用实例的常用路径是发版后经 world-sync 进一次默认沙盒。
- 重启时正在跑的任务 A 被开机对账落成 failed（task_243 既有行为），它网关侧的 run 没有被收掉 —— 服务关停不收在跑任务，另立 `mission_1796769774463_1`。
````

### 按编组任务验收口径逐条判定

下文「证据 N」指上面原文里父会话自己的编号小节 ①–⑧；每条开头的 ①–⑥ 是编组任务的验收口径，两套编号不是一回事。

- **① 重启后合法 queued 任务的处置 = 恢复后重新入队执行，不再停在 queued —— PASS。** 证据 ⑤：`6fe06ba3` 重启后大厅态 B 仍 `queued`（23:11:33Z）→ 进 `wsp_sandbox` 后 journal「开机重新入队 1 条排队任务：task_1796769577875_12」→ `running`（23:11:35 / 40 / 45Z）→ active 清空（23:11:50Z）→ `completed`（23:11:52Z）。本单独立读数同向：`status=completed`，output 以 `requeue probe ok` 开头。
- **② 处置走唯一受控通道（开机对账 / 进副本装载），带审计 —— 重新入队一侧 PASS；作废审计一侧 真机未验证。**
  - 通道：重新入队只发生在进副本装载之后 —— journal 里「副本切换」行（07:11:33.095）紧跟「开机重新入队」行（07:11:33.111），与 `stratix-service.ts:650` 的 `project.changed` 订阅、`:651` 调 `executionLoop.requeueOnBoot()` 对得上；入队清单带任务 id。
  - 哪些被作废、原因可查：真机这次没有「角色或副本已不存在」的排队行（证据 ⑧），作废审计没有真机样本，不替它补。在跑任务被开机对账落 `failed` 的审计有真机行（证据 ④：「启动孤儿任务对账：1 条 running 任务已落 failed（task_1796769522937_10）」）。
  - 单测一侧（只作旁证）：`src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts:244` 断言 `orphanQueuedReconcile.reconciled` 为 1，`:245` 断言 `taskIds` 为 `['task-requeue-gone']`；本单复跑通过。
- **③ 角色或副本已不存在的排队任务仍按 task_255 处理，两套规则不互相覆盖、不重复收尾 —— 真机未验证。** 证据 ⑧ 明写只有单测、真机库里没有这样的行。单测覆盖了两套规则：`boot-requeue-on-boot.test.ts:207`（角色不在档的 queued 行被 task_255 落 failed 且没被执行，在档的只执行一次）、`:278`（切走再切回不重复执行），本单复跑通过。
- **④ 名册靠后的角色的任务（含在办）装得进世界态 —— PASS。** 证据 ⑥：进沙盒后 `charactersWithTasks:18`、`minPerCharacter:1`、`maxPerCharacter:16`；对照证据 ④（`d19c3a44`）前 7 个角色 20 / 20 / 18 / 20 / 4 / 8 / 10 条，第 8 位起全是 0、负暄排第 17 位。含在办：负暄（第 17 位）的 queued B 在 `6fe06ba3` 上被装回（journal「在办任务 0 → 1」）并执行。
- **⑤ 真实进程级证据（重启前 queued → 重启 + 进副本后执行到 completed）—— PASS。** 证据 ③：重启前 `queued`（22:39:42Z）；证据 ⑤：重启到 `6fe06ba3`（23:11:32Z）+ 进副本（23:11:33Z）后 `running` → `completed`，`startedAt 1796771493102`、`endedAt 1796771506074`。本单独立读数 `started_at 1796771493102`、`ended_at 1796771506074`、`status completed`，三个值与证据逐字一致。
- **⑥ 相关 jest、三向 typecheck、`git diff --check` 全过，父会话全量 jest 0 失败 —— PASS（依据证据 ⑦，非本单独立复跑）。** R2 `958dba7a`：typecheck ×3 = 0；全量 jest 539 passed / 1 skipped 套、8758 passed / 19 skipped / 0 failed 条；`git diff --check origin/master HEAD` 干净。R1 `3d5e7fcb`：typecheck ×3 = 0；全量 jest 537 passed / 1 skipped 套、8745 passed / 19 skipped / 0 failed 条。本单只独立复跑了定向 5 套（第 5 节，38 passed）；三向 typecheck 与全量 jest 没跑（派单没要求）。

## 5. worktree 内复跑 —— PASS

2026-12-08T23:13:33Z 开跑，23:13:40Z 收尾；跑完 `git status --short` 为空。

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/app/__tests__/task-service-boot-requeue.test.ts src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts src/app/__tests__/persistence/instance-load-inflight-first.test.ts src/stratix-gateway/service/__tests__/instance-load-inflight-first.test.ts src/app/__tests__/persistence/task-record-dao.test.ts --runInBand
PASS src/app/__tests__/persistence/task-record-dao.test.ts
PASS src/app/__tests__/persistence/instance-load-inflight-first.test.ts
PASS src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts
PASS src/app/__tests__/task-service-boot-requeue.test.ts
PASS src/stratix-gateway/service/__tests__/instance-load-inflight-first.test.ts
Test Suites: 5 passed, 5 total
Tests:       38 passed, 38 total
Snapshots:   0 total
Time:        6.327 s
```

`Tests:` 行：**Tests:       38 passed, 38 total**（5 套全过，退出码 0）。

## 6. 偏差（当场指出）

- **D1 active 列表非空 —— 判 FAIL。** 派单原文「预期没有任何在办任务」；实得 1 条，`task_1796771548816_2`（`running`，`wsp_sandbox`，`driver external:xunji`），就是本单。本单在跑的时候查 active 列表，自己必然在里面，两次读数都只有它。除本单自身外在办任务 0 条。按派单第 6 条字面判 FAIL；要不要按「除自身外为空」放行，留父会话裁决。是否本单引入：是（自指），非产品缺陷、非重启遗留。
- **D2 证据原文有 2 行行尾空格，贴入时去掉了。** 原文件第 46、55 行行尾各 1 个空格，逐字节照贴会让 `git diff --check` 报行尾空格。贴入件只去掉了这 2 处行尾空格，94 行一行不少、数值一个没改，落盘脚本逐行比对过（见第 4 节抬头）。
- **D3 派单写「复跑四份用例」，给的命令里是 5 个测试文件。** 照给的命令原样跑，5 套都跑了。
- **D4 流程瑕疵（无影响）。** 技能 `stratix-worker-dispatch` 规定读技能的调用不与命令同批并行、第一条命令只跑 worktree list。本单第一条命令（`pwd` / 分支）与 `skills_read` 同批并行发出，带显式 `cd` 到派单给的绝对路径；worktree list 是读完技能后的第一条命令，结果与派单给的路径、分支一致。
- **D5 观察（不判）。** 探针 A 的 `ended_at` = `1796769593312`（= 2026-12-08T22:39:53.312Z），是 R1（`d19c3a44`）重启时开机对账落的 `failed`（证据 ④ 那行「启动孤儿任务对账」）；R2 重启时它已是终态。另外 journal 显示服务由 `/home/hotjp/.openclaw/tools/node-v24.22.1/bin/npm run start:verified` 拉起；实际跑 gateway 的 Node 版本本单没查（不在核对清单里），不下结论。
- **D6 派单清单之外的只读动作（如实列）。** 在本 worktree 里 grep 了两个 boot-requeue 测试文件的用例名与断言行（给 ②③ 作旁证），同一段 journal 加时间戳重读了一次（3-d 的上下文）。对运行实例只做了派单允许的三件只读动作：`stratix_task_status` 2 次、`stratix_task_list` 2 次、`/health` 1 次。没有任何写动作。

## 没修的

- **重启后若一直没人进副本，queued 任务不会被交还。** 开机是大厅态，任务不进 store（证据 ⑧）。本单读数同向：服务 07:11:12 起来后大厅态里没有任何「重新入队」行，直到 07:11:33 进 `wsp_sandbox` 才交还 —— B 重启后空等了约 21 秒，靠父会话进副本才被执行。专用实例的常用路径是发版后经 world-sync 进一次默认沙盒；没人进，就一直 queued。
- **服务关停不收正在跑的任务。** 探针 A 关停时没人收，下一次开机才被对账落 `failed`（task_243 既有行为），它网关侧的 run 没被收掉。另立 `mission_1796769774463_1`（证据 ⑧）。

## 收尾

- 提交链（同一条 `&&`）：`git add reports/weak-model/release-6fe06ba3-verify-queued-requeue.md` → `git diff --cached --check` → `git diff --check origin/master..HEAD` → `git commit -F /tmp/relqr_commit_msg.txt` → `git status --short`。任一步非 0 就停在提交之前。
- 只 `git add` 了本报告；没 push、没开 PR、没 merge / rebase / amend。一次通过率：待父会话复核。

—— 砌墨（敬礼）
