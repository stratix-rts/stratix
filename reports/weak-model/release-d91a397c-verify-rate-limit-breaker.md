# 发版验收报告 · task_1796758247233_4「限流熔断状态跨服务重启持久化（mission_1796731777735_9）」在新版专用实例真机实跑

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796758247233_4/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/release-d91a397c-verify-rate-limit-breaker
```

上面是开工时在这个目录里的实际输出（留痕 `date -u` = `2026-12-08T19:30:59Z`）。

| 项 | 值 |
|---|---|
| worker | 砌墨（openclaw 通道）· 发版验收轮，只写本报告 · 返修 0 轮 · 一次通过率：待父会话复核 |
| 自报模型标识 | `newapi/glm-5.4`（运行时上下文 Current model identity） |
| 运行时 | `node -v` = v23.11.1、`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，版本号经同一条 env 打印作证） |
| 任务号 / 编组任务 | `task_1796758247233_4` / `mission_1796731777735_9`（取自派单信封，任务号与 worktree 目录名一致；数据目录按合同不许打开，未另行核实） |
| 开工 HEAD | `d91a397c`（`git diff d91a397c..HEAD --stat` 空；本地引用 `origin/master` = `d91a397c`、`git log d91a397c..origin/master` 空，未 fetch，基线漂移 0） |
| 开工时 `git status --short` | 空 |
| 时间 | 开工留痕 2026-12-08T19:30:59Z；下面各节的输出都在 2026-12-08T19:39:21Z 一次性重取；到重取时耗时约 8.4 分钟 |

## 总判

**PASS（附 2 条真机未验证：⑤⑥；FAIL 0 条）。** 验收口径 ①②③④ 真机 PASS；⑤⑥ 证据文件写明未验证，照录不改。服务版本、源码接线、证据一致性三项核对都没出现派单点名的偏差。本单没有改任何源码 / 测试 / 文档。

先把状态画清楚：跑的是 `d91a397c`、修复在跑着的进程里、claude-code 通道此刻还在冷却且是恢复来的 —— 这三条都有真实输出；「冷却到期自动可派」和「落盘坏了会降级」真机上没人看过。

## 1. 服务版本 —— PASS

```
$ date -u +"%Y-%m-%dT%H:%M:%SZ"
2026-12-08T19:39:21Z
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796758761230,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"d91a397cbffe7263f79dda1030f488426cb10783","startedAt":1796758168291,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","distFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966"}}}
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 88e1f9141dd4 HEAD && echo contains-fix
contains-fix
$ git -C /home/hotjp/Work/stratix-autopilot rev-parse HEAD && git -C /home/hotjp/Work/stratix-autopilot rev-parse --abbrev-ref HEAD
d91a397cbffe7263f79dda1030f488426cb10783
HEAD
$ git -C /home/hotjp/Work/stratix-autopilot log --oneline -5
d91a397c Merge pull request #172 from stratix-rts/autopilot/mission-rate-limit-breaker-persist-final
46c955a0 Merge branch 'autopilot/mission-rate-limit-breaker-persist' into autopilot/mission-rate-limit-breaker-persist-final
88e1f914 feat(task): 限流熔断状态跨服务重启持久化：落 dataDir 一个文件，启动时恢复未过期的冷却（task_1796755150215_15）
c5190d11 Merge pull request #170 from stratix-rts/autopilot/reports-20261209-b
a9b8d8dc docs(reports): 父会话真机取证原文 · 1363a9c3（模型绑定落库 / 任务工作区信封）
```

- `health.commit` = `d91a397cbffe7263f79dda1030f488426cb10783`，以 `d91a397c` 开头；`status: ok`；`startedAt` = 1796758168291（= 2026-12-09 03:29:28.291+08:00），与父会话取证时是同一次启动；与主检出 HEAD（detached）逐位相同
- `merge-base --is-ancestor 88e1f9141dd4 HEAD` 退出码 0：修复提交在主检出 HEAD 的祖先链上（`git log -5` 里也能直接看到 `88e1f914`）。派单里的回退查法（`git log --oneline -5 | grep 限流熔断`）用不上，提交号是完整的。

## 2. 修复在运行实例里 —— PASS

```
$ ls /home/hotjp/Work/stratix-autopilot/src/app/services/rate-limit-breaker-store.ts /home/hotjp/Work/stratix-autopilot/src/app/services/rate-limit-breaker-store-node.ts
/home/hotjp/Work/stratix-autopilot/src/app/services/rate-limit-breaker-store-node.ts
/home/hotjp/Work/stratix-autopilot/src/app/services/rate-limit-breaker-store.ts
$ grep -n "rateLimitBreakerPersistence" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/service/task-execution.ts
314:    rateLimitBreakerPersistence:
315:      deps.rateLimitBreakerPersistence ??
$ grep -n "restored" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/api/routes/rate-limit.ts | head -4
47:  readonly restored: boolean;
83:      restored: channel.view.restored,
```

`restored` 在该文件里一共 2 处，所以 `head -4` 只出得了 2 行。

源码在，不等于跑的是它，所以再对了一下进程：

```
$ ss -ltnp | grep ':7724'
LISTEN 0      511        127.0.0.1:7724       0.0.0.0:*    users:(("MainThread",pid=2584961,fd=34))
$ readlink /proc/2584961/cwd
/home/hotjp/Work/stratix-autopilot
$ ps -o pid,lstart,cmd -p 2584961 | cut -c1-200
    PID                  STARTED CMD
2584961 三 12月  9 03:29:27 2026 /home/hotjp/.openclaw/tools/node-v24.22.1/bin/node --require /home/hotjp/Work/stratix-autopilot/node_modules/tsx/dist/preflight.cjs --import file:///home/hotjp/Work/stra
$ stat -c '%y %n' <上面两个修复文件>
2026-12-09 03:28:57.399983755 +0800 /home/hotjp/Work/stratix-autopilot/src/app/services/rate-limit-breaker-store.ts
2026-12-09 03:28:57.399983755 +0800 /home/hotjp/Work/stratix-autopilot/src/app/services/rate-limit-breaker-store-node.ts
```

- 监听 7724 的进程（pid 2584961）工作目录就是主检出（HEAD `d91a397c`）；两个修复文件写于 2026-12-09 03:28:57，早于该进程启动的 2026-12-09 03:29:27，进程启动时读到的就是这两份。
- 该进程的启动日志里有「限流熔断恢复」这一行（见第 4 节 journal），恢复路径只在新代码里存在；接口读数里也带着旧代码没有的 `restored` 字段。
- 环境事实（不算偏差、非本单引入）：这个进程用的是 OpenClaw 自带的 Node v24.22.1 经 tsx 直跑 `src/stratix-gateway/index.ts`，不是仓库钉的 23.11.1；钉版只用于本单自己的命令。

## 3. 只读接口读数 —— 已读取

```
$ curl -s http://127.0.0.1:7724/api/rate-limit/channels      # 2026-12-08T19:39:21Z
{"success":true,"data":{"now":1796758761408,"quotaGroups":[["claude-code","minimax"]],"channels":[{"key":"claude-code","kinds":["claude-code","minimax"],"status":"open","cooldownUntil":1796776154755,"remainingMs":17393347,"failures":0,"quotaFailures":1,"lastKind":"quota_exhausted","generation":1,"restored":true},{"key":"openclaw","kinds":["openclaw"],"status":"closed","cooldownUntil":0,"remainingMs":0,"failures":0,"quotaFailures":0,"lastKind":null,"generation":0,"restored":false}]}}
```

| key | kinds | status | remainingMs | restored | 其它 |
|---|---|---|---|---|---|
| `claude-code` | claude-code / minimax | `open` | 17393347 | `true` | cooldownUntil 1796776154755；failures 0；quotaFailures 1；lastKind "quota_exhausted"；generation 1 |
| `openclaw` | openclaw | `closed` | 0 | `false` | cooldownUntil 0；failures 0；quotaFailures 0；lastKind null；generation 0 |

- 复读时 claude-code 仍在冷却：`cooldownUntil` 1796776154755、`remainingMs` 17393347（= `cooldownUntil − now`，接口自报 `now` = 1796758761408，即 2026-12-09 03:39:21.408+08:00）、`generation` 1、`restored` true；`cooldownUntil` / `generation` / `quotaFailures` / `lastKind` 与证据②逐位相同。openclaw 是 `closed`、`remainingMs` 0、`restored` false（没熔断过，不是恢复来的）
- 名词说明：这里的 `open` 是「熔断开启、不可派」，`closed` 是「通路正常、可派」（同一时段 journal 里 claude-code 写的是「通道熔断中」），别按字面读反。
- 全程只发 GET，没有触发或解除熔断。

## 4. 父会话实测

来源：`/home/hotjp/Work/stratix-autopilot-data/release-verification/rate-limit-breaker-d91a397c-evidence.md`（只读；58 行、3383 字节，sha256 `0eda77c0add8c3515775e00016cfd2f2248a0834608509ddbc68e222fd8371db`，mtime 2026-12-09 03:30:03.530919178 +0800）。下面是整段原文，未改写任何数值、未删行：

````markdown
# 父会话真机实测证据 · 限流熔断状态跨服务重启持久化（mission_1796731777735_9）

- 实例：自动驾驶专用服务，master `d91a397cbffe7263f79dda1030f488426cb10783`（含 #172 提交 `88e1f914`）；两次重启都用 `scripts/stratix-autopilot-restart.sh d91a397c…`，重启前在途任务 0。
- 探针：`dispatch-specs/probe-rate-limit.md`（只回一行、不执行命令），派给 claude-code 通道角色验枢（`character_1796573681816_2`）。本机 CC / MiniMax Token Plan 此刻正好到顶（view_image 同报 2056）。

## ① 人为触发一次额度耗尽（探针① `task_1796758151980_1`，03:29:11 派出）
```
03:29:17 probe1=failed   （6 秒内失败；failureCode task_failed）
--- GET /api/rate-limit/channels
```
读数（03:29:17 实测）：claude-code（与 minimax 同组）`status: open`、`cooldownUntil: 1796776154755`（约 5 小时后）、`quotaFailures: 1`、`lastKind: quota_exhausted`、`generation: 1`、`restored: false`。

落盘文件（原子写，`<dataDir>/rate-limit-breaker.json`，03:29 生成，276 字节）：
```json
{
  "version": 1,
  "savedAt": 1796758154755,
  "channels": [
    {
      "key": "claude-code",
      "status": "open",
      "cooldownUntil": 1796776154755,
      "failures": 0,
      "quotaFailures": 1,
      "lastKind": "quota_exhausted",
      "generation": 1
    }
  ]
}
```

## ② 重启服务（同一提交）后
```
--- GET /api/rate-limit/channels
{"key": "claude-code", "kinds": ["claude-code", "minimax"], "status": "open", "cooldownUntil": 1796776154755,
 "remainingMs": 17981988, "failures": 0, "quotaFailures": 1, "lastKind": "quota_exhausted", "generation": 1,
 "restored": true}
--- journalctl --user -u stratix-autopilot.service
[task-service] 限流配额分组：claude-code+minimax（共用熔断）
[task-service] 限流熔断恢复：claude-code（claude-code / minimax）冷却剩余约 17987 秒
```

## ③ 冷却期内再派给同一通道的角色（探针② `task_1796758181995_1`，03:29:41 派出）
```
03:29:48 probe2=failed   （约 2 秒内失败）
claude procs now: 0      （pgrep -fc '^claude'；零 spawn）
[task-service] claude-code 限流熔断，快速失败：「claude-code / minimax」触发上游限流（429），通道熔断中（剩余约 17972 秒）
[task-service] 熔断快速失败 kind=claude-code 分类=quota_exhausted 剩余=17971925ms 任务=task_1796758181995_1
--- GET /api/rate-limit/channels
[('claude-code', 'open', 17966404, True)]   （key, status, remainingMs, restored）
```

## 对照编组任务验收口径

- 熔断开启 → 落盘 → 重启 → 同一通道仍在冷却、派单零 spawn 被拒：**PASS**（①②③）。
- 接口能看出状态是恢复的还是新建的：**PASS**（① `restored: false`，②③ `restored: true`）。
- 冷却过期后自动可派、落盘缺失 / 损坏时降级为全开：**真机未验证**（要等 5 小时冷却到期或人为破坏文件；只有单测钉住，见 worker 报告 `reports/weak-model/mission_rate_limit_breaker_persist.md`）。
- 备注：两条失败探针的结果信封 `output` 为空，失败原因只在服务日志里（`熔断快速失败 …`）—— 读口看不出「是因为熔断被拒」，与板上 P2 `mission_1796618059911_138`（限流失败的结果信封 failureCode 只给 task_failed）是同一类缺口。
````

### 逐条判定（按编组任务验收口径）

| # | 口径 | 判定 | 依据 |
|---|---|---|---|
| ① | 熔断开启后落盘 | PASS | 证据①：探针① 结算 quota_exhausted、冷却 18000000ms；落盘文件 276 字节，`savedAt: 1796758154755`（= 2026-12-09 03:29:14.755+08:00，与 journal 结算日志同一毫秒）。证据里的 JSON 块我按字节数了一遍，正好 276 字节，对得上 |
| ② | 重启后同一通道仍在冷却、接口仍列出它 | PASS | 证据②：重启后 `status: open`、`cooldownUntil` 与落盘值逐位相同、`remainingMs: 17981988`、`restored: true`，journal 有「限流熔断恢复：…冷却剩余约 17987 秒」。本会话复读接口仍列出它，`cooldownUntil` / `generation` 没变。 |
| ③ | 冷却期内派给该通道角色的任务零 spawn 被拒 | PASS | 证据③：探针② 03:29:41 派出、03:29:48 已 failed（约 2 秒），`claude procs now: 0`，日志「熔断快速失败 … 剩余=17971925ms 任务=task_1796758181995_1」（journal 同一行在 03:29:42.830）。依据的强度：零 spawn 靠一次事后进程计数 + 快速失败日志，不是持续采样 |
| ④ | 接口能看出状态是恢复的还是新建的 | PASS | 证据① 重启前 `restored: false`（本进程内新建），②③ 重启后 `restored: true`（恢复）。本会话复读：claude-code `true`、openclaw `false`。 |
| ⑤ | 冷却过期后自动可派 | 真机未验证 | 证据文件写明未验证。冷却到 2026-12-09 08:29:14.755+08:00 才到期，本单等不到；只有单测覆盖（worker 报告 `reports/weak-model/mission_rate_limit_breaker_persist.md`） |
| ⑥ | 落盘缺失 / 损坏时降级为全开并写日志 | 真机未验证 | 证据文件写明未验证。要人为破坏文件，本单不许动数据目录和实例；只有单测覆盖 |

⑥ 的旁证（本会话只读 journal，不在证据文件里，不足以改判）：首次重启到 `d91a397c` 时（03:29:00.419）journal 有一行 `[rate-limit-breaker] 限流熔断无快照可恢复（…/rate-limit-breaker.json）：文件不存在`，随后服务照常启动，证据①里的探针①（03:29:11 派出）被放行执行并结算。也就是说「缺失」分支在真机上走过、写了日志、没把通道挡住；但「损坏」分支没走过，「缺失」这一支也没有接口读数直接证明全通道可派，所以维持原判，要不要据此改判由父会话定。

本会话只读的 journal 关键行：

```
$ journalctl --user -u stratix-autopilot.service --since "2026-12-09 03:28:00" --no-pager -o short-precise | grep -E "限流|熔断|Started|Stopping" | cut -c1-400
12月 09 03:28:57.424355 omarchy systemd[1156]: Stopping [systemd-run] /home/hotjp/.openclaw/tools/node-v24.22.1/bin/npm run start:verified...
12月 09 03:28:57.523162 omarchy systemd[1156]: Started [systemd-run] /home/hotjp/.openclaw/tools/node-v24.22.1/bin/npm run start:verified.
12月 09 03:29:00.419324 omarchy npm[2584176]: [task-service] 限流配额分组：claude-code+minimax（共用熔断）
12月 09 03:29:00.419741 omarchy npm[2584176]: [rate-limit-breaker] 限流熔断无快照可恢复（/home/hotjp/Work/stratix-autopilot-data/rate-limit-breaker.json）：文件不存在
12月 09 03:29:00.457532 omarchy npm[2584176]: [OpenClawConnectionStore] Started watching config file
12月 09 03:29:14.755756 omarchy npm[2584176]: [task-service] 限流结算 kind=claude-code 分类=quota_exhausted 冷却=18000000ms 生效=是 任务=task_1796758151980_1
12月 09 03:29:25.519489 omarchy systemd[1156]: Stopping [systemd-run] /home/hotjp/.openclaw/tools/node-v24.22.1/bin/npm run start:verified...
12月 09 03:29:25.647883 omarchy systemd[1156]: Started [systemd-run] /home/hotjp/.openclaw/tools/node-v24.22.1/bin/npm run start:verified.
12月 09 03:29:28.371300 omarchy npm[2584961]: [task-service] 限流配额分组：claude-code+minimax（共用熔断）
12月 09 03:29:28.371805 omarchy npm[2584961]: [task-service] 限流熔断恢复：claude-code（claude-code / minimax）冷却剩余约 17987 秒
12月 09 03:29:28.409896 omarchy npm[2584961]: [OpenClawConnectionStore] Started watching config file
12月 09 03:29:42.830179 omarchy npm[2584961]: [task-service] claude-code 限流熔断，快速失败：「claude-code / minimax」触发上游限流（429），通道熔断中（剩余约 17972 秒）
12月 09 03:29:42.830179 omarchy npm[2584961]: [task-service] 熔断快速失败 kind=claude-code 分类=quota_exhausted 剩余=17971925ms 任务=task_1796758181995_1
```

时间线对了一遍，证据、journal、落盘 JSON、本会话复读四处能对上：savedAt 03:29:14.755 → 重启 03:29:25 → 进程启动 03:29:27 / `startedAt` 03:29:28.291 → 恢复日志 03:29:28.371 → 探针② 03:29:41 派出 → 快速失败 03:29:42.830。

## 5. 偏差

派单点名的三类（health.commit 不对 / 源码里找不到那几处 / 证据里重启后通道不在冷却）**都没出现**，本单无 FAIL。其它要如实交代的：

1. **派单里的 worktree 查询命令对不上**：`git -C /home/hotjp/Work/stratix worktree list | grep autopilot/release-d91a397c-verify-drawer` 实际零命中（退出码 1），本单分支是 `autopilot/release-d91a397c-verify-rate-limit-breaker`。我按派单头部的绝对路径进 worktree，再用 `worktree list` 核对了路径与分支一致。不影响结果；派单模板里的分支后缀建议父会话修掉。
2. **证据①③的接口读数是转述**（字段清单 / Python 元组），不是原始 JSON。数值与 journal、落盘 JSON、本会话复读都对得上，没发现矛盾；但严格说 ①③ 没有原始输出可贴。
3. **我的过程偏差两条**：(a) 读 `stratix-worker-dispatch` 的调用和第一条命令同批并行（技能要求读完再敲命令），那条命令开头已 `cd` 到派单头部的绝对路径，结果不受影响；(b) 首轮取证有一条命令我把路径打成 `stratix-autapilot`，报「致命错误」，紧随其后的正确命令给出了输出。本报告贴的是提交前重跑的干净输出。

## 写范围与没动的东西

只新增本文件。没有改源码 / 测试 / 文档；没有 push、PR、merge；没有触发或解除熔断、没有重启；没碰 7523 / 7524 / 53317；除证据文件与本任务 worktree 外，没打开数据目录里的任何文件。`docs/WEAK-MODEL-EVAL.md` 在基线上不存在，本报告按派单口径和既有 worker 报告的字段写。
