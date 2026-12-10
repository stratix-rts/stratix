# 交付报告 · OpenClaw 通道：终止后收掉网关侧 run + 429 终局进熔断 + 信封如实标注

- 编组任务：`mission_1796617749396_43`（P1，主会话当天日记记作「mission 43 开工」，05:25 派单）· 任务：`task_1796765158931_4`（派单文本与 worktree 目录名一致；日记里 `grep -c -F` 命中 1）。派单不许读数据目录的快照、不许调专用实例，所以**没有第二来源核实**。
- 角色：砌墨（openclaw 通道）· 模型标识：`newapi/glm-5.4`（取自运行时上下文）。
- 运行时：每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；经同一条 `env` 打印 `node -v` = v23.11.1、`npm -v` = 10.9.2。
- 耗时以 Stratix 时间戳为准（战场快照：12-09 05:25 派单；交付时间看 commit），不自报起止。机器钟只作旁证：第一条命令的 `date -u` 是 `21:26:08Z`，最后一轮全量验收开跑是 `21:46:00Z`。
- 一次通过率：待父会话复核。真机验收（合并重启后）按合同由父会话做，本单未做。

## 0. 开工现场（实际输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796765158931_4/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-openclaw-stop-after-terminate
$ git -C /home/hotjp/Work/stratix worktree list | grep autopilot/mission-openclaw-stop-after-terminate
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796765158931_4/worktree  4c1cfae4 [autopilot/mission-openclaw-stop-after-terminate]
```

- `git log --oneline -1`：`4c1cfae4 Merge pull request #175 …`；开工 `git status --short` 为空。
- 基线核对：`git rev-parse --short origin/master` = `4c1cfae4`，`git log 4c1cfae4..origin/master` 为空 —— 无漂移。只读试合并 `git merge-tree --write-tree --name-only origin/master HEAD` 退出码 0、无冲突文件。
- 开工先读了 `stratix-worker-dispatch` 技能。
- 基线（改之前）：三条 typecheck 退出码 0；第 2 条 `Test Suites: 15 passed` · `Tests: 594 passed`（与派单的预飞读数一致）。第 3 / 4 / 5 条**没有**跑基线（合同只要求至少第 1、2 条）。

## 1. 做了什么（行号抄自 `grep -n`）

| 项 | 落点 | 说明 |
|---|---|---|
| A 429 终局进熔断 | `src/app/services/cli-transport/adapters/openclaw.ts:100`（`isOpenclawRateLimitMessage`）、`:116`（`extractOpenclawTypeCodes`）、`:137`（`openclawErrorEvent`）、`:231`（`doc.error` / `result.error` 分支改走它） | 限流语境 ⇒ `error{rate_limited, rateLimitKind, evidence}`；否则照旧 `cli_error`。分类只交给 `classifyRateLimitKind`；类型码按字面刨所有 `"type":"…"`（去重、丢 `error`），数值码用 `extractParenthesizedCodes` |
| A 配额判据 | `src/app/services/cli-transport/rate-limit-breaker.ts:93`（中文）、`:101`（英文） | 两条按合同原文补；`1308` / `1310` 没有加进 `QUOTA_EXHAUSTED_TYPE_CODES` |
| B 契约 | `src/app/services/cli-transport/transport.ts:510`（`RemoteStopEvidence`）、`:521`（`RemoteStopHooks`）、`:538`（`getRemoteStopHooks`）、`:675`（`buildStopArgs?`）、`:688`（`parseStopOutput?`） | 两个可选的纯函数钩子；`getRemoteStopHooks` 要求成对提供 |
| B 运行时 | `src/app/services/cli-transport/runtime.ts:118`（`REMOTE_STOP_TIMEOUT_MS = 8000`）、`:125`（输出封顶 16 KiB）、`:131`（没有独占会话时的固定附注）、`:251`（`launchSessionId`）、`:510-534`（终止分支）、`:624`（`stopRemoteRun`）、`:693` / `:705` / `:721`（读输出 / 杀树 / 有界等待） | 结构化限流在 `:497` 提前 return，不走远端中止。`task-service.ts` 一行未改 |
| B openclaw | `adapters/openclaw.ts:242`（`--timeout 6000`）、`:287`（`parseOpenclawStopOutput`）、`:347`（`stopAgentId`）、`:399` / `:412`（两个钩子）；文件头 `:32`、`:46` | 命令行 `gateway call chat.abort --params {"sessionKey":"agent:<stopAgentId ?? main>:explicit:<sessionId>"} --json --timeout 6000` |
| C 文档 | `docs/AGENT-MATRIX.md:14` | OpenClaw 行的备注末尾补了一句 |

## 2. 改动文件清单（8 个 + 本报告，全部在写范围内）

源码 4：`cli-transport/transport.ts`、`runtime.ts`、`adapters/openclaw.ts`、`rate-limit-breaker.ts`。
用例 3：`src/app/__tests__/cli-transport-adapters.test.ts`（只在 openclaw 段追加）、`cli-transport-openclaw-stop.test.ts`（新）、`cli-transport-openclaw-rate-limit.test.ts`（新）。
文档 1：`docs/AGENT-MATRIX.md`。报告 1：本文件。

没有碰：`task-service.ts`、`cli-transport-rate-limit.test.ts`、`task-service-rate-limit-persist.test.ts`、`cli-transport.test.ts`、共享 helper `helpers/fake-process.ts`、`cli-transport/index.ts` 与其它 adapter。无新增依赖，既有断言一条没动。

## 3. 用例清单（新增 41 条；第 2 条验收的 `Tests:` 从 594 涨到 635，增量恰为 41）

| 文件:行 | 条数 | 钉什么 |
|---|---|---|
| `cli-transport-adapters.test.ts:357` / `:369` / `:382` | 3 | 三条真机原文的信封 ⇒ `rate_limited`、`rateLimitKind = quota_exhausted`、`evidence` 含原文摘录（合同 §3.1） |
| `cli-transport-adapters.test.ts:396` | 1 | `result.error` / `error.data.message` 两处同样归一 |
| `cli-transport-adapters.test.ts:420` / `:432` | 2 | 对照：不带 429 的信封仍是 `cli_error` 且逐字相同；裸 429 ⇒ `rate_limited` 但 `transient` |
| `cli-transport-openclaw-rate-limit.test.ts:72` / `:78` | 2 | 新补的两条配额判据各一条命中（合同 §3.2） |
| 同上 `:84` | 1 | 三条真机原文在 adapter 的证据口径下都是 `quota_exhausted` |
| 同上 `:101` / `:110` / `:117` | 3 | 对照：裸 429 / 普通 rate_limit / 只有「使用上限」没有耗尽动作 ⇒ `transient`；`1308` / `1310` 类型码不算配额 |
| 同上 `:135` / `:151` | 2 | openclaw adapter + 假 CLI（共享内存替身）打印原文 1 的信封、非 0 退出 ⇒ 流以 `error{rate_limited}` 收尾（合同 §3.5）；原文 2 / 3 同款 |
| 同上 `:219` | 1 | 熔断：经 `createTaskService`，openclaw 角色的任务以 `rate_limited` 失败 ⇒ 开闸 ⇒ 冷却期内再派零 spawn 被拒（合同 §3.6；既有用例没有按 kind 参数化到 openclaw，所以新写了） |
| `cli-transport-openclaw-stop.test.ts:241` / `:258` / `:266` | 3 | 契约：成对提供才算；只给一半 = 没提供；`--local` 不提供钩子 |
| 同上 `:280` / `:297` | 2 | `buildStopArgs` 逐项断言（含 `--params` 里的 sessionKey）与 `stopAgentId`（合同 §3.3） |
| 同上 `:302` / `:329` / `:337` / `:352` | 4 | 四种回执形状各一条（合同 §3.3） |
| 同上 `:310` / `:320` / `:364` / `:373` | 4 | 补：runIds 不是数组不报个数；pretty-print JSON 也认；stderr 尾巴封顶 200；退出码非 0 不采信 |
| 同上 `:388` | 1 | ① 超时终止（内存替身）：`code='timeout'`，文案逐字；中止命令 argv 与 `buildStopArgs(<uuid>)` 逐项一致；sessionKey 匹配 `/^agent:main:explicit:[0-9a-f-]{36}$/` 且 uuid 就是主命令 `--session-id` 的那个 |
| 同上 `:421` / `:440` | 2 | ① 补：中止命令 cwd 不给、不带 executionEnvironment、env 与主命令同一套；输出里回报的会话标识不改写中止目标 |
| 同上 `:454` | 1 | ② 回 `aborted:false` ⇒ 文案含「⚠ 执行体可能仍在运行：中止命令没有命中在跑的 run」 |
| 同上 `:466` | 1 | ② 补：回执报错 / 工厂同步抛错 / 钩子抛错 / 证据形状不对 / detail 为空 / 非 0 退出又解不出 JSON ⇒ 都按未确认，不炸流 |
| 同上 `:554` | 1 | ④ 取消路径（AbortSignal）同样执行中止 |
| 同上 `:572` / `:589` | 2 | ⑥ 有钩子但没有独占会话 ⇒ 不执行中止命令，附注是「没法安全中止」；空串会话 id 的守门 |
| 同上 `:604` | 1 | 结构化限流那条路径不执行远端中止 |
| 同上 `:619` | 1 | ⑤ 没有钩子的 adapter：四条终止文案逐字节相同，且只拉起一个进程 |
| 同上 `:680` | 1 | ⑤ 补：带钩子的 adapter，四条终止原因都换成「已终止本地 CLI 进程」并带附注 |
| 同上 `:850` / `:883` | 2 | ① 与 ③ 各用真进程再跑一遍（磁盘上的假 `openclaw` 脚本） |

## 4. 变异抽检（改坏 → 跑 → `cp` 还原 → `cmp` 逐字节一致；都做完才写的本报告）

| # | 改法（diff 的改动行打印对过，改坏的正是预想那一处） | 结果 | 判定 |
|---|---|---|---|
| M1 | `runtime.ts`：`stopRemoteRun` 一进门就返回未确认（不执行中止命令） | `-t ①`：`4 failed, 19 skipped, 3 passed` | 杀死 |
| M2 | `openclaw.ts`：限流语境判定恒假 | adapters + openclaw-rate-limit 两个文件：`8 failed, 56 passed` | 杀死 |
| M3 | `rate-limit-breaker.ts:93`：删中文判据 | `4 failed, 60 passed` | 杀死 |
| M4 | `rate-limit-breaker.ts:101`：删英文判据 | `3 failed, 6 passed` | 杀死 |
| M5 | `runtime.ts:516`：守门改成 `launchSessionId === '__mutant__'`（另试过 `false && …`） | `Tests: 0 total` —— 编译失败 TS2345（else 分支里 `string \| null` 传不进 `string`） | **不算**，重做 |
| M5c | 同一处，类型合法的改法：守门分支里也执行 `stopRemoteRun` | `-t 没有独占会话`：`2 failed, 24 skipped` | 杀死 |
| M6 | `openclaw.ts`：`exitCode === 0` 改成 `!== 1` | `-t 回执`：`1 failed, 11 passed, 14 skipped` | 杀死 |

九次还原（含两次不算数的 M5 与一次手工重试）的 `cmp` 均为 True；还原后 `git status --short` 只有本单的 8 个文件。

## 5. 验收（最后一次代码改动之后按派单顺序重跑；机器钟 21:44:57Z–21:47:11Z）

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 / 0 / 0 | 无输出 |
| 2 | `npx jest src/app/__tests__/cli-transport src/app/__tests__/task-service.test.ts --runInBand` | 0 | `Test Suites: 17 passed, 17 total` · `Tests: 635 passed, 635 total` · `Time: 18.237 s` |
| 3 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total` · `Tests: 31 passed, 31 total` |
| 4 | `npx jest --maxWorkers=4`（开跑前 `nproc` = 20、load 1.37） | 0 | `Test Suites: 1 skipped, 535 passed, 535 of 536 total` · `Tests: 19 skipped, 8733 passed, 8752 total` · `Time: 70.033 s` |
| 5 | `git diff --check` | 0 | 无输出（新文件先 `git add -N` 纳入检查；提交链里再跑 `git diff --cached --check`） |

另：四个源码文件单跑 ESLint 退出码 0。真进程用例跑完后 `pgrep -f` 假脚本名 0 个、临时目录 0 个。

施工中红过一次：新用例首跑 6 条红，全是**用例自己写错**（`slice(0, 3)` 多切了一项、claude 的正文行用错形状、测试 adapter 忘传 sessionId、把「归档里 reason 的后一条 nonzero_exit」当成唯一一条），实现没改。

## 6. 一段真实输出（用例①的真进程形态；用完即删的一次性探针测试打印，探针文件未提交）

```
PROBE_FINAL_EVENTS=[{"type":"error","message":"调用超时，已终止本地 CLI 进程；网关侧执行体已确认中止（run 1 个）","code":"timeout"}]
PROBE_ARGV=#call ␟ agent ␟ --session-id ␟ 6fbcac25-b0f5-4756-b5fd-b6f3df7cc8bf ␟ --message ␟ 回复 pong ␟ --json
           ␟ #call ␟ gateway ␟ call ␟ chat.abort ␟ --params ␟ {"sessionKey":"agent:main:explicit:6fbcac25-b0f5-4756-b5fd-b6f3df7cc8bf"} ␟ --json ␟ --timeout ␟ 6000
PROBE_MAIN_PIDS=2677775 2677776   （假 CLI 本体与它拉的 sleep，流结束后均已不在）
```

## 7. 偏差（合同只写了一半或与源码对不上的地方，留给父会话裁决）

1. **限流语境多认一种载体：括号码 `(429)`。** 合同的判据（以 429 起头 / 含 rate_limit 等字样 / `All models failed` 且带 429）套不上原文 2 —— `API Error: Request rejected (429) · …` 不以 429 起头、也没有那几个字样，会落回 `cli_error`，与合同 §3.1「三条都 rate_limited」互斥。做法：加一条 `extractParenthesizedCodes(message).includes(429)`（与分类器读厂商码是同一个采集器）。`upstream error, status 429` 这种裸写法仍不算。
2. **`--local` 模式不提供中止钩子。** 合同没提 `--local`。那种模式跑的是 CLI 内嵌 agent、没有网关侧 run，打 `chat.abort` 只会得到一条注定没命中的「⚠ 可能仍在运行」。做法：`options.local` 时不挂钩子，终止文案保持原样（有用例钉住）。
3. **回执与退出码的先后。** 合同把「解析不出 JSON / 退出码非 0」放在第四种形状。做法：先看回执（`ok:false` 带 `error.message` 报错文案、`aborted:false` 报没命中），`ok:true + aborted:true` 只在退出码 0 时采信。依据是只读看了 openclaw 2026.12.1 的 `dist/gateway-cli-BJO2bbAz.mjs`：`gateway call --json` 只是把 RPC 结果 `writeJson` 出来、自己不设退出码，失败走 `gatewayAction(…, 'Gateway call failed')`。
4. **中止命令超时后的收尾比合同多一步。** 合同写「超时 killTree 并按未确认收尾」。做法：TERM → 有界等 2 秒 → 仍不退则 KILL → 再有界等 2 秒，最坏 8 + 2 + 2 = 12 秒。理由：超时那条命令还活着，不等它真退出就 return 会留下残留进程（用例③ 的假脚本忽略 TERM，走满了这一档）。超时那句 detail 由运行时给（它才知道等待上界），没有拿 `exitCode: null` 去调 adapter；adapter 的 `null` 分支留着并有用例。
5. **中止目标取启动参数，不取运行时被改写的那个变量。** 合同只说「sessionId 为 null」。做法：另记 `launchSessionId = effective.sessionId`（prepare 之后）。理由：输出里的 session 事件会把运行时的 `sessionId` 改成 CLI **回报**的标识（可能是 sessionKey 形态），拿它去拼会话键会拼错。
6. **新用例的落点。** §3.2 / §3.5 / §3.6 放进新文件 `cli-transport-openclaw-rate-limit.test.ts`（合同写的是「或同款夹具」）；两个既有文件没动。
7. **新函数没有从 `index.ts` 转出。** `cli-transport/index.ts` 不在写范围，测试直接从 `adapters/openclaw` / `runtime` / `transport` 深路径 import（与 `cli-transport-dsh-rate-limit.test.ts:29-38` 同款先例）。
8. **真进程夹具名。** 合同写 `createNodeCliTransportFactory`；它其实在 `src/stratix-gateway/service/task-execution.ts`（写范围外，app 测试里没人用）。本单用的是 `cli-transport` 自己导出的 `createNodeProcessFactory`。
9. **原文 1 与原文 3 不是逐字的整句。** 归档里的 reason 截到 200 字符：原文 1 到 `"message":"Yo…` 为止，后半句按派单信封里抄录的原文补全；原文 3 的完整 openclaw 信封在归档里找不到，用例取归档 `task_1796724887966_1` 的 5 小时文案与 `1308` / `1310` 类型，按 `All models failed` 的形状拼。

## 8. 已知限制与未验证项

- **真机全部未验证**（合同规定由父会话在合并重启后做）：`openclaw gateway call chat.abort` 的真实退出码；`--timeout 6000` 到点时 CLI 的输出与退出码（源码看是静默返回、不打任何东西 —— 那种情况会落「没有给出可解析的结果（退出码 0）」的未确认，文案不算错但不够明白）；会话 status=killed。
- `stopAgentId` 缺省 `main` 的依据只有派单信封里的会话键事实，本单没有第二来源核实。
- 网关开着 `pidNamespace` 时，中止命令也会被 bwrap 包裹，还能不能打到网关没有验证。
- 文案被脱敏、只剩类型码 `1308` / `1310` 时判成 `transient`（合同认可的保守结果）。
- 任务归档里的失败原因截到 200 字符（归档可见）。未确认附注带 200 字符 stderr 尾巴时，落进任务 output 的尾巴会被截掉；「⚠ 执行体可能仍在运行：」在前，不受影响。
- 没有做「改前 / 改后」的转译产物差分；「没钩子的 adapter 行为不变」靠用例⑤（四条文案逐字节相同、只拉起一个进程）与第 2 条验收里既有 594 条全绿证明。
