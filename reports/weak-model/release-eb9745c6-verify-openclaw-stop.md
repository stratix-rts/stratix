# task_1796767388832_4（R1）—— 发版验收 · OpenClaw 通道终止后收掉网关侧 run（mission_1796617749396_43）在新版专用实例上真机实跑

> **轮数口径：R1。** 本单是 task_1796767388832_4 的第一轮，**质量返修轮数 = 0**。**一次通过率：待父会话复核**（本 worker 不预写结论）。
> **角色**：筑衡（OpenClaw 通道）。**模型标识**：`newapi/glm-5.4`（运行时上下文 Current model identity 自报；未从上游响应体独立回读）。
> **任务号真源**：`stratix_task_status` 查 `task_1796767388832_4` → `mission_id = mission_1796617749396_43`、`status = running`、角色「筑衡」、`driver = external:xunji`、`allowed_paths = ["reports/weak-model/release-eb9745c6-verify-openclaw-stop.md"]`。
> **时间**（一律 UTC）：开工 `2026-12-08T22:03:20Z`；首轮读数 `22:03:52Z`–`22:04:52Z`；报告生成 `2026-12-08T22:09:52Z`。

## 总判

**FAIL：0 条。** 派单第 6 条点名的四类偏差（health.commit 不对 / 源码里找不到 / 探针 output 不是「已确认中止」/ 会话 status 不是 killed）都没有出现。

**也不记「六条全 PASS」。** 按编组任务验收口径，父会话证据文件在专用实例上实测到的只有 ⑤ 和 ① 的墙钟超时路径；其余 9 处子项没有真机实测或没有记载，记「真机未验证」—— 不是 FAIL，也不算 PASS。

| 口径 | PASS | 真机未验证 | FAIL |
|---|---|---|---|
| ① | 墙钟超时路径：网关侧 run 被确认中止 | 取消路径；判死后不再有新写入 | 0 |
| ② | — | 整条 | 0 |
| ③ | — | 整条 | 0 |
| ④ | — | 整条 | 0 |
| ⑤ | 整条（改前 / 改后对照） | — | 0 |
| ⑥ | — | 相关 jest（证据无记载）；三向 typecheck；git diff --check；父会话全量 jest | 0 |
| **合计** | **2 处** | **9 处** | **0** |

「真机未验证」9 处都不是本单引入：本单只做核对与复跑，源码、测试、文档一个字没动。缺的是专用实例上的实测（① 取消路径与「不再有新写入」、②、③、④）和父会话的 jest / typecheck / diff --check 记载（⑥）。是否放行由父会话裁决。

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796767388832_4/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/release-eb9745c6-verify-openclaw-stop
$ git -C /home/hotjp/Work/stratix worktree list | grep autopilot/release-eb9745c6-verify-openclaw-stop
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796767388832_4/worktree                                    eb9745c6 [autopilot/release-eb9745c6-verify-openclaw-stop]
```

- **运行时**：每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没有用 `mise exec --`。`node -v` → `v23.11.1`；`npm -v` → `10.9.2`（`.mise.toml`、`.nvmrc` 都钉 `23.11.1`；`package.json:9` engines `>=23.11.0 <24`）。
- **基线**：`git rev-parse HEAD` → `eb9745c65a8342a842fee2491887fd0e5793ecd6`（master 合并提交，PR #177）；`git diff eb9745c6..HEAD --stat` 为空；开工时 `git status --short` 为空。
- **漂移核对**：`git rev-parse --short origin/master` → `eb9745c6`；`git log --oneline eb9745c6..origin/master` 为空 → **无漂移**（没有 fetch，读的是本地 ref）。
- **写范围外改动文件数 = 0**；本单只新增本报告。

## 1. 服务版本 —— PASS

首次读数在 `2026-12-08T22:03:52Z`（HTTP 200、curl 退出码 0）。下面是报告生成时（`2026-12-08T22:09:52Z`）按派单命令（多加了一个 `-m 10`）再读一次的原文：

```
$ curl -s -m 10 http://127.0.0.1:7724/health      # curl 退出码 0
{"status":"ok","timestamp":1796767792042,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"eb9745c65a8342a842fee2491887fd0e5793ecd6","startedAt":1796767137089,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","distFingerprint":"96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966"}}}
```

`health.commit` = `eb9745c65a8342a842fee2491887fd0e5793ecd6`，以 `eb9745c6` 开头；`build.taskEngine.fresh` = `true`。两次读数一致。

```
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor eb9745c65a83 HEAD && echo contains-fix      # 退出码 0
contains-fix
```

补充核对（派单没点名，用来说明 7724 确实是这个单元、跑在这份检出上）：

- `systemctl --user show stratix-autopilot.service`：`WorkingDirectory=/home/hotjp/Work/stratix-autopilot`、`ActiveState=active`、`ActiveEnterTimestamp=Wed 2026-12-09 05:58:54 CST`、`MainPID=2687298`、`ExecStart=… /home/hotjp/.openclaw/tools/node-v24.22.1/bin/npm run start:verified`。
- `ss -ltnp 'sport = :7724'`：`LISTEN 0 511 127.0.0.1:7724 0.0.0.0:* users:(("MainThread",pid=2687430,fd=42))`。pid 2687430 在该单元的 cgroup 里，`cwd=/home/hotjp/Work/stratix-autopilot`，命令行是 `node --require …/tsx/dist/preflight.cjs --import …/tsx/dist/loader.mjs src/…`（经 tsx 直接跑 `src/`，不是跑构建产物）。
- 运行检出：`git -C /home/hotjp/Work/stratix-autopilot rev-parse HEAD` → `eb9745c65a8342a842fee2491887fd0e5793ecd6`；`GIT_OPTIONAL_LOCKS=0 git -C /home/hotjp/Work/stratix-autopilot status --short -- src/app/services/cli-transport` 输出为空（这个目录下没有本地改动）。
- 第 2 条四份文件的 mtime 都是 `2026-12-08T21:58:54Z`（单元启动那一秒；`health.startedAt` = 1796767137089，换算 `2026-12-08T21:58:57Z`）→ 服务启动时加载的就是这四份文件，之后没动过。

## 2. 修复在运行实例的源码里 —— PASS

5 组 grep 全部命中，行号与父会话证据 ②（`:16`–`:29`）逐行一致。路径前缀 `/home/hotjp/Work/stratix-autopilot/src/app/services/cli-transport/` 在命令行里记作 `<cli-transport>/`，输出是原文：

```
$ grep -n "buildStopArgs?\|parseStopOutput?" <cli-transport>/transport.ts      # grep 退出码 0
675:  buildStopArgs?(sessionId: string): readonly string[];
688:  parseStopOutput?(stdout: string, stderr: string, exitCode: number | null): RemoteStopEvidence;
```

```
$ grep -n "async function stopRemoteRun\|REMOTE_STOP_TIMEOUT_MS = " <cli-transport>/runtime.ts      # grep 退出码 0
118:export const REMOTE_STOP_TIMEOUT_MS = 8000;
624:async function stopRemoteRun(
```

```
$ grep -n "chat.abort\|export function openclawErrorEvent\|export function parseOpenclawStopOutput" <cli-transport>/adapters/openclaw.ts      # grep 退出码 0
50: *       `openclaw gateway call chat.abort --params '{"sessionKey":"agent:<agentId>:explicit:<uuid>"}' --json --timeout 6000`
137:export function openclawErrorEvent(message: string): TransportEvent {
287:export function parseOpenclawStopOutput(
404:              'chat.abort',
```

```
$ grep -n '使用上限' <cli-transport>/rate-limit-breaker.ts      # grep 退出码 0
90:  // 「使用上限」+ 耗尽动作（@since task_1796765158931_4，2026-12-09 真机原文：new-api 的 5 小时额度
91:  // 「已达到 5 小时的使用上限」）。只认文案、不认厂商数字类型码（1308 / 1310 的语义没有文档可查）。
92:  // 光有「使用上限」字样、没有耗尽动作（例：本套餐的使用上限为每小时 1000 次）不构成配额信号。
93:  /(?:已达|已达到|超过|超出)[^\n]{0,16}使用上限/,
```

```
$ grep -n 'usage' <cli-transport>/rate-limit-breaker.ts      # grep 退出码 0
17: *     - 结构化类型/码语义明确是配额耗尽（quota_exhausted / insufficient_quota / usage_limit_reached …）；
60: * why 收这一组：`quota_exceeded` / `insufficient_quota` / `usage_limit_reached` 这类
68:  'usage_limit_reached',
69:  'usage_limit_exceeded',
98:  /usage[_\s-]*limit[^\n]{0,24}(?:reached|exceeded|exhausted)/i,
99:  // 英文：耗尽动作 + usage limit（@since task_1796765158931_4，2026-12-09 真机原文：kimi 的周额度
100:  // 「You've reached your weekly (7-day) usage limit」—— 上面那条的语序反过来就漏了）。
101:  /(?:reached|hit|exceeded)[^\n]{0,40}usage[_\s-]*limit/i,
105:/** 归一化类型码（去分隔符 + 小写）—— `Usage-Limit_Reached` 与 `usage_limit_reached` 同义。 */
```

两条新补的判据落在 `rate-limit-breaker.ts:93`（中文「使用上限」+ 耗尽动作）与 `rate-limit-breaker.ts:101`（英文 usage limit 倒装），与派单「约 `:93` 与 `:101`」一致。

## 3. 只读接口读数 —— PASS（三项都与预期一致）

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_task_status '{"task_id":"task_1796767157084_1"}'      # 退出码 0
status: failed
output（共 2 行，原文）:
执行超时：调用超时，已终止本地 CLI 进程；网关侧执行体已确认中止（run 1 个）
任务工作区 autopilot/probe-abort-stop-3：commit eb9745c65a8342a842fee2491887fd0e5793ecd6，diff/日志已保存到 /home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796767157084_1；工作区保留在 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796767157084_1/worktree
```

`status` = `failed`，`output` 第一行以「执行超时：调用超时，已终止本地 CLI 进程；网关侧执行体已确认中止」开头，与预期一致。

```
$ openclaw sessions list --json --active 120 --limit 80      # 退出码 0；带 key 的条目 10 条，key 等于目标的那条命中 1 条
{"key": "agent:main:explicit:2df9a436-80e2-47ad-b932-7ce025ca3aec", "updatedAt": 1796767308781, "ageMs": 169916, "sessionId": "2df9a436-80e2-47ad-b932-7ce025ca3aec", "sessionStartedAt": 1796767158553, "lastInteractionAt": 1796767158553, "status": "killed", "visibility": "shared", "createdActor": {"type": "human", "source": "profile", "id": "gateway-owner"}, "abortedLastRun": true, "usageReport": {"state": "unavailable"}, "totalTokens": null, "totalTokensFresh": false, "model": "glm-5.4", "modelProvider": "newapi", "contextTokens": 1000000, "agentId": "main", "acpRuntime": false, "agentRuntime": {"id": "openclaw", "source": "implicit"}, "kind": "direct"}
status: killed
```

`status` = `killed`，`abortedLastRun` = `true`；`key`、`status`、`model`、`sessionStartedAt` 与父会话证据 ④ 第 55 行那一条逐项相同。

```
$ journalctl --user -u stratix-autopilot.service --since "2026-12-09 05:58:53" --no-pager -o cat | grep "远端中止"      # 共 1 行
[cli-transport] openclaw 远端中止已确认：网关侧执行体已确认中止（run 1 个）
```

只有这一行，带「已确认」，与父会话证据 ⑤ 第 69 行是同一句。

## 4. 父会话实测

证据文件：`/home/hotjp/Work/stratix-autopilot-data/release-verification/openclaw-stop-after-terminate-eb9745c6-evidence.md`（只读；75 行、5702 字节、sha256 `ab8a7c6c5f32810423d9282a48dfb7e329212b464578f22499888493daba45b7`、mtime `2026-12-08T22:02:29Z`）。
下面是**原文整段**，由脚本读文件后嵌入，没有改写任何数值、没有删行；嵌入后回读比对，sha256 与原文件一致（`ab8a7c6c5f32810423d9282a48dfb7e329212b464578f22499888493daba45b7`）。

````markdown
# 父会话真机取证 · OpenClaw 通道终止后收掉网关侧 run · 专用实例 master eb9745c6（2026-12-09 05:58 发版）

- 取证人：父会话（寻迹，cron 4dd8cc5b）；时间一律 UTC。取证脚本：`workspace/tmp/abort-probe/run-probe3.sh`（经 Stratix 产品路径派给负暄 / 本地 qwen4）。
- 发版：`stratix-autopilot-restart.sh eb9745c6` 05:58:53 CST 起；发版前备份 `backups/stratix-pre-m43-20261209-055853.sqlite` 与 `world-snapshot-pre-m43-20261209-055853.json`。

## ① 服务版本
```
health.commit = eb9745c65a8342a842fee2491887fd0e5793ecd6
taskEngine = fresh True
eb9745c6 Merge pull request #177 from stratix-rts/autopilot/mission-openclaw-stop-after-terminate-final
contains-merge-eb9745c6
```

## ② 修复在运行实例的源码里
```
675:  buildStopArgs?(sessionId: string): readonly string[];
688:  parseStopOutput?(stdout: string, stderr: string, exitCode: number | null): RemoteStopEvidence;
118:export const REMOTE_STOP_TIMEOUT_MS = 8000;
624:async function stopRemoteRun(
50: *       `openclaw gateway call chat.abort --params '{"sessionKey":"agent:<agentId>:explicit:<uuid>"}' --json --timeout 6000`
137:export function openclawErrorEvent(message: string): TransportEvent {
287:export function parseOpenclawStopOutput(
404:              'chat.abort',
90:  // 「使用上限」+ 耗尽动作（@since task_1796765158931_4，2026-12-09 真机原文：new-api 的 5 小时额度
91:  // 「已达到 5 小时的使用上限」）。只认文案、不认厂商数字类型码（1308 / 1310 的语义没有文档可查）。
92:  // 光有「使用上限」字样、没有耗尽动作（例：本套餐的使用上限为每小时 1000 次）不构成配额信号。
93:  /(?:已达|已达到|超过|超出)[^\n]{0,16}使用上限/,
98:  /usage[_\s-]*limit[^\n]{0,24}(?:reached|exceeded|exhausted)/i,
101:  /(?:reached|hit|exceeded)[^\n]{0,40}usage[_\s-]*limit/i,
14:| OpenClaw | `which openclaw` / `openclaw status` | `openclaw agent --message "<p>" --json`（本机 gateway）；`--session-id
```

## ③ 改之前的复现（master d91a397c，同一天，同一角色，同一份探针）
```
task_1796759965761_12：19:59:25Z 开工 → 20:00:36Z worker 起了 sleep 400 → 20:01:57Z 任务 failed「执行超时：调用超时，已终止进程」
判死后 +3 / +10 / +20 秒：sleep 400（pid 2610406）都还在；进程祖先 = sleep ← bash ← node exec 宿主 ← 网关 worker ← 网关 ← systemd --user（不在 Stratix 的进程树里）
20:07:31Z 那个 run 正常跑完（openclaw 会话 agent:main:explicit:d81855b6-… status=done）—— 比「已终止进程」晚 5.5 分钟
task_1796760495758_16：判死后 sleep 390 仍在；父会话手工执行 openclaw gateway call chat.abort（sessionKey=agent:main:explicit:<--session-id 的 uuid>）
  → {"ok":true,"aborted":true,"runIds":["5e9791c7-…"]}，3 秒内 sleep 进程消失、会话 status=killed
```

## ④ 改之后（master eb9745c6）：同一条探针，Stratix 自己收掉网关侧 run
```
2026-12-08T21:59:17Z health.commit=eb9745c6
2026-12-08T21:59:17Z assign task=task_1796767157084_1
2026-12-08T22:00:40Z sleep proc first seen pid=2688168
2026-12-08T22:01:50Z task terminal: failed
2026-12-08T22:01:51Z after terminal: sleep pid=<gone>
2026-12-08T22:01:53Z after terminal: sleep pid=<gone>
2026-12-08T22:01:54Z after terminal: sleep pid=<gone>
2026-12-08T22:01:55Z after terminal: sleep pid=<gone>
2026-12-08T22:02:00Z after terminal: sleep pid=<gone>
result: status failed | failureCode timeout | startedAt 1796767157086 | endedAt 1796767309383
output:
newest explicit session: {'key': 'agent:main:explicit:2df9a436-80e2-47ad-b932-7ce025ca3aec', 'status': 'killed', 'model': 'glm-5.4', 'sessionStartedAt': 1796767158553}
2026-12-08T22:02:02Z done
```

## ⑤ 任务侧的失败原因与 journal
```
--- stratix_task_status output:
status failed | failureCode None
output: 执行超时：调用超时，已终止本地 CLI 进程；网关侧执行体已确认中止（run 1 个）
任务工作区 autopilot/probe-abort-stop-3：commit eb9745c65a8342a842fee2491887fd0e5793ecd6，diff/日志已保存到 /home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1796767157084_1；工作区保留在 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796767157084_1/worktree
--- session.log failed event:
1796767308772 执行超时：调用超时，已终止本地 CLI 进程；网关侧执行体已确认中止（run 1 个）
--- journal 远端中止:
[task-service] 限流熔断恢复：claude-code（claude-code / minimax）冷却剩余约 9018 秒
[cli-transport] openclaw 远端中止已确认：网关侧执行体已确认中止（run 1 个）
```

## ⑥ 没做的（如实）
- 真机只走了墙钟超时这一条终止路径（sleep 进程在判死后 1 秒内消失）。取消（AbortSignal）、idle 超时、输出预算三条路径与「回执 aborted:false / 中止命令挂住 / 没有独占会话 ⇒ ⚠ 可能仍在运行」的文案，只有单测与真进程假 CLI 用例（`cli-transport-openclaw-stop.test.ts`），没有在专用实例上触发。
- openclaw 通道的上游 429 没有在真机上触发（不烧额度去撞）：429 终局进熔断、冷却期内零 spawn 被拒，证据是用三条真机原文的单测（`cli-transport-openclaw-rate-limit.test.ts`）。熔断器本身跨重启恢复在专用实例上是实测的（本次重启 journal：claude-code 冷却剩余约 9018 秒，restored）。
- 「worktree 在判死后不再出现新写入」由「run 被中止、进程 1 秒内消失」推出，探针任务本身没有写文件的动作，没有单独比对 worktree 的 mtime。
````

### 逐条判定（按编组任务验收口径）

| 口径 | 判定 | 依据（行号指证据文件） |
|---|---|---|
| ① 超时路径：网关侧 run 被确认中止 | **PASS** | ④（`:44`–`:56`）：任务判死后 1 秒 `sleep pid=<gone>`，会话 `status: killed`。本单第 3 条的三项读数是独立佐证：任务 output 带「已确认中止（run 1 个）」、会话 `killed` 且 `abortedLastRun: true`、journal「远端中止已确认」 |
| ① 取消路径 | **真机未验证** | ⑥（`:73`）：专用实例上只走了墙钟超时这一条，取消只有单测 |
| ① 判死后不再有新写入 | **真机未验证** | ⑥（`:75`）：是由「run 被中止、进程 1 秒内消失」推出来的，没有单独比对 worktree 的 mtime |
| ② 429 → 限流证据 + 进共享熔断 | **真机未验证** | ⑥（`:74`）：openclaw 通道的 429 没有在真机上触发，证据是三条真机原文的单测。熔断器跨重启恢复是真机实测的，但那是 claude-code 通道（`:68`），不是 openclaw 的 429 |
| ③ 冷却期内再派零 spawn 被拒 | **真机未验证** | ⑥（`:74`）：同上，只有单测（本单复跑通过的 `cli-transport-openclaw-rate-limit.test.ts:219`） |
| ④ 停不掉时如实标注「可能仍在运行」 | **真机未验证** | ⑥（`:73`）：「回执 aborted:false / 中止命令挂住 / 没有独占会话」三种文案只有单测与真进程假 CLI 用例 |
| ⑤ 专用实例上真实超时任务复现（改前 / 改后对照） | **PASS** | ③（`:35`–`:39`，master d91a397c：判死后 +3 / +10 / +20 秒 sleep 都还在，run 晚 5.5 分钟才跑完）对照 ④（`:44`–`:56`，master eb9745c6：1 秒内消失、会话 killed）。改后一侧有本单第 3 条的独立读数；改前一侧只能引用文件，本单没有独立复核 |
| ⑥ 相关 jest、三向 typecheck、git diff --check、全量 jest | **真机未验证** | 证据文件里没有任何 jest、typecheck、`git diff --check`、全量 jest 的记载。本单第 5 条只复跑了三份用例（90 / 90），不能替「全过 / 0 失败」作数 |

## 5. worktree 内复跑三份用例 —— PASS

基线就是 `eb9745c6`。`2026-12-08T22:04:36Z` 开跑、`22:04:52Z` 结束，jest 退出码 0；`Tests:` 行是 `Tests:       90 passed, 90 total`。

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest src/app/__tests__/cli-transport-openclaw-stop.test.ts src/app/__tests__/cli-transport-openclaw-rate-limit.test.ts src/app/__tests__/cli-transport-adapters.test.ts --runInBand
```

```
PASS src/app/__tests__/cli-transport-openclaw-stop.test.ts (14.313 s)
PASS src/app/__tests__/cli-transport-adapters.test.ts
PASS src/app/__tests__/cli-transport-openclaw-rate-limit.test.ts
Test Suites: 3 passed, 3 total
Tests:       90 passed, 90 total
Snapshots:   0 total
Time:        15.298 s
```

- 按套件数 ✓：`cli-transport-openclaw-stop.test.ts` 26 条、`cli-transport-adapters.test.ts` 55 条、`cli-transport-openclaw-rate-limit.test.ts` 9 条，合计 90。
- 运行时作证：用 `NODE_OPTIONS="-r <探针>"` 包住同一条命令跑，jest 进程自报的版本只有一条 —— `v23.11.1 /home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node`。
- 全量日志在 `/tmp/reloc_5_task_1796767388832_4.log`；跑完 `git status --short` 为空。

## 6. 偏差

派单点名的四类偏差（health.commit 不对、源码里找不到上面几处、探针任务的 output 不是「已确认中止」、会话 status 不是 killed）**都没有出现**。FAIL 0 条，没有「本单引入」可言。

口径外的观察（不计入判定，留给父会话裁决）：

1. **服务进程跑在 Node v24.22.1 上，仓库钉的是 23.11.1。** 单元 `ExecStart` 用的是 `/home/hotjp/.openclaw/tools/node-v24.22.1/bin/npm`，cgroup 里 node 进程的 `exe` 都是 `/home/hotjp/.openclaw/tools/node-v24.22.1/bin/node`；`package.json:9` 的 engines 是 `>=23.11.0 <24`。六条口径里没有这一项，本单不判。
2. 父会话证据 ② 的 `usage` 一栏只列了 `:98`、`:101` 两行；按派单原命令 `grep -n 'usage'` 跑出来是 8 行，含这两行。没有矛盾。
3. 日志落盘：派单写 `/tmp/reloc_<序号>.log`，本单实际用 `/tmp/reloc_<序号>_task_1796767388832_4.log`（加了任务号，避免和并行的 worker 撞名）。
4. 流程瑕疵：读技能（`stratix-worker-dispatch`）的调用和第一条 `pwd` / 分支命令放在了同一批里（技能要求读完再敲命令）。那条命令自带 `cd`，输出确认目录与分支无误；之后的命令都排在技能读完之后。
5. **`git diff --cached --check` 会报 1 处行尾空白，是证据原文带来的。** 报告第 198 行（= 证据文件第 54 行 `output: `）行尾有一个空格，原文件就是这样（`grep -n ' $'` 在证据文件里只命中这一行）。派单要求原文整段、不改写，所以没有去掉这一个空格；除此之外 `--check` 没有别的报错。要清掉它只需删这一个空格，由父会话定。

## 只到单测层的（专用实例上没有触发）

| 项 | 落点（行号取自 `grep -n`） |
|---|---|
| 取消路径（AbortSignal） | `src/app/__tests__/cli-transport-openclaw-stop.test.ts:554` |
| idle 超时 / 输出预算 | 同一文件 `:619`（没有钩子的 adapter：四条终止文案逐字节不变；idle 夹具从 `:633` 起，输出预算夹具从 `:645` 起）、`:680`（带钩子的 adapter：四条终止原因都换文案并带附注；idle 夹具 `:700`–`:706`）。文件头 `:184`–`:185` 写明：openclaw 自己是 json 整段模式，进程没退出前不出事件，走不到输出预算那条分支 —— 这两条路径是用带中止钩子的 jsonl 测试 adapter 证的，不是 openclaw adapter 本尊 |
| 「⚠ 执行体可能仍在运行」文案 | 源码两处：`runtime.ts:529`（回执未确认 ⇒ `⚠ 执行体可能仍在运行：<detail>`）、`runtime.ts:132`（没有独占会话 ⇒ `…：本任务没有独占的网关会话，没法安全中止`）；中止命令挂住的上限是 `REMOTE_STOP_TIMEOUT_MS = 8000`（`runtime.ts:118`）。用例都在 `cli-transport-openclaw-stop.test.ts`：`:454`（aborted:false）、`:572`（没有独占会话）、`:884`（中止命令一直不退）、`:851`（超时终止后的真进程） |
| openclaw 通道 429 进熔断 | `src/app/__tests__/cli-transport-openclaw-rate-limit.test.ts:135`（假 CLI 打印真机原文 1 的信封 ⇒ `error{rate_limited, quota_exhausted}`）、`:151`（真机原文 2 / 3）、`:219`（`rate_limited` 失败 ⇒ 开闸 ⇒ 冷却期内再派零 spawn 被拒）、`:84`（三条真机原文都是 `quota_exhausted`）；两条新判据在 `rate-limit-breaker.ts:93`、`:101` |

以上用例本单都复跑通过（第 5 条）。

## 未验证项 / 卡点

- **⑥ 的三向 typecheck、`git diff --check`、父会话全量 jest**：证据文件没有记载，派单也没有让本单跑，所以没跑、没验。请父会话补一份结果，或指出记载位置。
- **① 取消路径与「不再有新写入」、②、③、④**：要在专用实例上真机触发才验得了。派单明令本单不许派任务、不许调 `chat.abort`、不烧额度去撞 429，所以没做。
- **⑤ 改前（d91a397c）一侧**：只能引用证据文件，本单没有独立复核。

## 本单没有做的事

没有 push、开 PR、merge、rebase、amend；没有改源码、测试、文档；没有派任务、没有创建角色、没有调任何写类 MCP 工具（`stratix_task_status` 只读调过两次：探针任务与本单任务）；没有跑 `openclaw agent`、没有调 `chat.abort`；`/home/hotjp/Work/stratix-autopilot-data/` 下除证据文件（只读）与本 worktree 外没有打开任何文件。
