# B05 · 调度泵（能力匹配、池节流、唤醒票、worker 外层循环）· 交付报告

- 分支 `sac/b5-dispatch-pump`（基线 `sac/wave-a` = `6ef455d4`，已含首批五片），worktree `/home/hotjp/Work/stratix-sac-b5`
- 运行时 Node `v23.11.1`；没有切分支、没有 push / PR / merge / amend；没碰 `stratix` 与 `stratix-autopilot` 两个检出
- 合同：`specs/COMMON.md` + `specs/B05-dispatch-pump.md`；设计背景 DESIGN §4 / §5.3 / §6 / §9.3 / §9.4 / §9.7
- 开工前读过：`reports/sac/INT-wave-a.md`、`A0-labels-capability.md`、`A2-dispatch-policy.md`、`A1-enqueue-claim.md`

| 提交 | 内容 |
|------|------|
| `52b2e66a` | ① 匹配 `src/core/dispatch/match.ts`（纯函数）+ 24 条单测 |
| `021fd446` | ② 泵 `src/core/dispatch/pump.ts`：`decide` 纯函数 + 32 条单测 |
| `ecfb4e9d` | ③ 服务 `src/app/services/dispatch-pump-service.ts`（17 条单测）+ 组合根接线（4 条，含端到端） |
| `620a1516` | ④ `docs/SAC-PUMP.md` |
| 本报告所在的提交 | 只新增 `reports/sac/B05-dispatch-pump.md` |

一句话结论：有可领任务、对得上能力的空位、可用的池三者同时满足时，泵自己签唤醒票并叫 worker ——
**真正拉起 worker 的那一步没有做**（`wake` 端口留好，缺省只打日志并记 `task.wake_planned`），
**`GET /api/dispatch/pump` 的路由挂载与 unmatched 进「需要你」的投影也没有做**（都不在写范围，见第 2 节）。

## 1. 改了什么（文件清单）

### 新建

| 文件 | 内容 |
|------|------|
| `src/core/dispatch/match.ts` | 一条任务 × 一个并发位能不能领、得多少分、谁排前面。六道门（不互斥 → 档位 → 模态 → 标签 → 池 → 空位）报第一条不满足的；池门十条按固定次序；`tierFloor` 与模态用 A0 / A2 的真实结构；不互斥直接复用 A1 的 `pullCandidateExclusion` |
| `src/core/dispatch/pump.ts` | `decide(state, now, tuning?) → Decision`：K 条互不互斥的计划（每条首选 + 至多两条备选）、claimGrace、保留池、预算判断、池退避与半开、unmatched；另有租约判法 `judgeLeaderLease` / `nextLeaderLease`（纯函数） |
| `src/core/dispatch/index.ts` | 统一出口（只做再导出） |
| `src/core/dispatch/__tests__/match.test.ts`（24 例） | 五类不满足各一例；得分排序确定；A0 / A2 真实结构 |
| `src/core/dispatch/__tests__/pump.test.ts`（32 例） | K 条互不互斥；claimGrace 窗口内低优先池不领；保留池只给指定类；预算用尽停派；退避与半开；租约判法 |
| `src/app/services/dispatch-pump-service.ts` | 节拍（缺省 10 秒、可配）、leader 租约文件、签票、可注入的 `wake(plan, ticket)`、unmatched 事件去重、读口数据面 |
| `src/app/__tests__/dispatch-pump-service.test.ts`（17 例） | 定时器起止、租约互斥与接管、退避与半开、unmatched 去重、各类失败不杀节拍 |
| `src/stratix-gateway/service/__tests__/dispatch-pump-wiring.test.ts`（4 例） | 组合根接线 + 端到端：泵签的票，A1 的真认领入口认 |
| `docs/SAC-PUMP.md` | 职责、每拍流程、门与次序、读口形状、留给集成者的接线片段、可调项 |
| `reports/sac/B05-dispatch-pump.md` | 本报告 |

`git diff --stat 6ef455d4..620a1516`：10 个文件，+4844 / −3。

### 三步各自的要点

**匹配（match.ts）**

- 过了门的候选：`cheapest-first` / `manual` 下池次序是主键、同池内比得分；`weighted` 下按 `weights` 分摊（取「已派 / 权重」最小的池）、同池内比得分。
  得分 = 池优先级 0.3 + 标签契合 0.2 + 档位刚好够 0.2 + 负载最低 0.15 + 最久没用 0.15（固定权重），并列按（能力记录键，并发位序号）兜底。
- 池的有效次序：`poolHint`（硬约束时唯一）→ `priority.byKind[kind]` → `priority.default` → 登记表里有、策略里没列的池。

**泵（pump.ts）**

- 一拍最多 8 条计划（K），互不互斥；每条配至多两条备选（票面 = `[首选, ...备选]`）。
- 池门次序：`pool_hint` → `pool_reserved` → `claim_grace` → `pool_throttled` → `pool_backoff` → `pool_breaker_open`
  → `pool_half_open` → `pool_full` → `pool_budget` → `pool_budget_reserved` → `worker_busy`。
- 退避：通道变成 `open` 且是新一代 = 报错 ⇒ 档位 +1，`60 秒 × 2^(档位−1)` 封顶 10 分钟；期满进半开只放一个探活名额；
  探活后通道全 `closed` 或过 90 秒窗口 ⇒ 恢复（档位保留）；10 分钟没报错 ⇒ 档位清零。
- unmatched：等超过 `unmatchedTimeoutMs`、这一拍没有任何 worker 能领的任务，等得最久的在前。原因六取一
  `tier / modality / label / pool / busy / mutex`（`dependency_unmet` / `scope_conflict` / `held_for_other` 归 `mutex`）。

**服务（dispatch-pump-service.ts）**

- 每拍：取 / 续租约（写完回读确认才算持有）→ 读世界态、策略、登记表（各读一次，不缓存）→ 熔断器快照 → `decide`
  → 逐条 `issueWakeTicket({ workerId, taskHints, ttlMs })` → `wake(plan, ticket)` → unmatched → 修剪。
- 失败口径：`wake` 抛错 ⇒ 这一条记 `wakeFailed`、从票据日志撤票（下一拍重排）、不影响其余计划；
  签票口 / 读口抛错 ⇒ 报告带 `problem`，下一拍照常。拍没跑完时下一拍跳过（不重入）。
- `start()` / `stop()` 幂等；停了之后不能再起；`stop` 清定时器并在自己是持有者时删租约文件。

## 2. 与 SPEC 的偏差和取舍（都按「与现有代码最一致」解释）

| # | SPEC 怎么写 | 实际怎么做 | 为什么 |
|---|------------|-----------|--------|
| 1 | 观测：只读读口 `GET /api/dispatch/pump` | 服务给出 `snapshot()`、`httpResponse()`（200 `{ success, data }`）与 `dispatchPumpUnavailableResponse()`（503 `unavailable`）；**路由没有挂** | `api/routes/**` 与 `gateway/index.ts` 不在写范围。片段见 `docs/SAC-PUMP.md` §9 |
| 2 | unmatched「进需要你」 | 泵记 `task.unmatched` 事件并在读口 `last.unmatched` 列清单；**没有进收件箱** | `core/needs-you` 是纯读投影、没有入队入口，且 `core/needs-you/**` 禁改。SPEC 允许「报告写明并留 TODO」；代码里留了 `TODO(B05 → 集成者)`（`dispatch-pump-service.ts:470`） |
| 3 | 记事件 | `task.wake_planned` / `task.unmatched` 经 `onEvent` 端口外送；缺省进泵自己的有界事件环（50 条） | `WorldEvent` 是封闭联合，`core/bus` 不在写范围 |
| 4 | `decide(state, now) → WakePlan[]` | `decide(state, now, tuning?) → Decision`，计划在 `.plans` | 读口还要「候选数、被各条规则挡下的计数」与 unmatched 清单；tuning 给测试与服务调参 |
| 5 | 池的上游报错「复用限流熔断器的现有读口」 | 映射：能力记录的 `runtime` = 通道的 `kinds` 成员；报错 = 通道 `open` 且 `generation` 与上一拍不同。熔断器还在冷却的通道照拦 | 通道按 kind 划分，池按 `modelFamilies` 划分，这是两者之间现成的唯一交集 |
| 6 | 池节流 | 策略里没有「唤醒间隔」⇒ 做成泵的可调项 `poolWakeIntervalMs`，服务缺省取节拍的九成（10 秒节拍 ⇒ 同一个池一拍最多叫醒一个） | 不往 A2 的文件里塞新字段 |
| 7 | 预算判断 | 在办上限取 `policy.pools[pool].concurrency`（策略里没有的池取记录并发位之和）；只剩 `perHour` 的 1/4 且活不在 `reserveFor` ⇒ 不派；**「已花」靠可注入的 `readSpend`，缺省不限** | A2 的预算只有上限，仓库里没有「谁花了多少」的记账 |
| 8 | 唤醒票「90 秒软预留」 | 直接用 A1 的 `issueWakeTicket`（`WAKE_TICKET_HOLD_MS = 90_000`）；「已点名」只认活票首选 + 90 秒内，过了可以再派给别人；未决票占并发位到票过期（10 分钟） | 全是 A1 的口径，泵不另立规则 |
| 9 | 服务「start 与 stop 各接一处」 | `StratixServiceOptions.dispatchPump`（与 `taskExecution` 同范式）；只有接了 `taskExecution` 才起泵；数据目录缺省取 `taskExecution.dataDir` | 泵签的票要在执行环的同一个票台里才认 |
| 10 | leader 租约「数据目录上一个带到期时间的租约文件」 | `<dataDir>/dispatch-pump-leader.json`；TTL = `max(30 秒, 3 × 节拍)`；建用 `wx`、续 / 接管用同目录临时文件 + rename；写完回读确认才算持有 | 原子性与 A1 / A2 的落盘件同一做法 |
| 11 | 唤醒 worker | `wake(plan, ticket)` 可注入；缺省只打一行日志并记事件，不起进程。worker 身份 `${记录键}#${并发位序号}` | SPEC 明说不做拉起进程；端口留给后续切片 |

另外几条 SPEC 没写、按现有代码定的口径（评审可推翻）：

- 没标 family / difficulty 的任务**不过档位门**、也不强制评审（入队工具的口径是「缺省不标」，没有依据替它定档）；
  未知档 worker 领的活 `requireReview = true`（A0 的口径）。
- `manual` = `poolHint` 硬约束 + 按 `priority` 顺序；`weighted` 下不设 claimGrace（各池平级，没有「高优先池」）。
- 每条任务只计一条被挡下的规则（「最靠后的人人都没过的那条」）；被点作备选的任务计入 `alternatives`、不计 `blocked`。
- 硬上限：一拍最多看 200 条排队任务、每个计划找备选最多往后看 60 条、unmatched 一拍最多上报 50 条、票据日志 512 条。
- 拼不出合法 worker 身份的并发位派不了（记录键超过 100 字或含空白），计入 `invalidWorkers`。

## 3. 五条门禁（真实输出尾部）

跑在 `620a1516`（源码与 `ecfb4e9d` 相同）；全部经 `cpu-lock.sh` 串行。本报告所在的提交只多一个 `.md`，之后又跑了一遍门禁 5。

### 门禁 1 · `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

```text
typecheck exit=0
typecheck:app exit=0
typecheck:tests exit=0
```

三条各自的日志最后一行：

```text
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-b5/packages/task-engine/dist/build-manifest.json fingerprint=2693895daba52892b78b9b9a3f6dc3fb23a924fb613d8e8eb7d19fe4eefb64e5 files=9
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-b5/packages/task-engine/dist/build-manifest.json fingerprint=2693895daba52892b78b9b9a3f6dc3fb23a924fb613d8e8eb7d19fe4eefb64e5 files=9
[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-sac-b5/packages/task-engine/dist/build-manifest.json fingerprint=2693895daba52892b78b9b9a3f6dc3fb23a924fb613d8e8eb7d19fe4eefb64e5 files=9
```

### 门禁 2 · `npx eslint <改动的源码文件>`（只列文件，没有列 `__tests__/`）

```text
$ npx eslint src/core/dispatch/index.ts src/core/dispatch/match.ts src/core/dispatch/pump.ts \
    src/app/services/dispatch-pump-service.ts src/stratix-gateway/service/stratix-service.ts \
    --format json --output-file /tmp/b5-eslint-final.json
eslint exit=0
files=5 errors=0 warnings=0
```

（eslint 干净时没有输出；上面两行是退出码，以及对 `--output-file` 落下的 JSON 数每个文件计 `errorCount` / `warningCount` 得到的合计。）

### 门禁 3 · 定向 jest 与架构铁律

```text
$ npx jest src/core/dispatch src/app/__tests__ src/stratix-gateway/service src/architecture --runInBand
Test Suites: 216 passed, 216 total
Tests:       2783 passed, 2783 total
Snapshots:   0 total
Time:        86.077 s
Ran all test suites matching /src\/core\/dispatch|src\/app\/__tests__|src\/stratix-gateway\/service|src\/architecture/i.

$ npx jest src/architecture --runInBand
Test Suites: 5 passed, 5 total
Tests:       31 passed, 31 total
Snapshots:   0 total
Time:        5.673 s
Ran all test suites matching /src\/architecture/i.
```

### 门禁 4 · 全量（行为改动 ⇒ 全量）

```text
$ npx jest --maxWorkers=4
Test Suites: 1 skipped, 573 passed, 573 of 574 total
Tests:       19 skipped, 9708 passed, 9727 total
Snapshots:   0 total
Time:        56.309 s
Ran all test suites.
gate4 exit=0
```

### 门禁 5 · `git -C /home/hotjp/Work/stratix-sac-b5 diff --check origin/master..HEAD`

```text
diff --check exit=0
```

没有输出。没有跑 `npm run build`（不在五条门禁里；本切片只动后端 TS，三条 typecheck 已覆盖）。

## 4. 动过哪些共享文件

只有一个：`src/stratix-gateway/service/stratix-service.ts`（`git diff --numstat` = +52 / −3，全部是追加式增量）。

| 位置 | 改动 |
|------|------|
| `:10` | 文件头职责清单加一行「⑤ 调度泵」 |
| `:82-86` | import `createDispatchPumpService` 与两个类型 |
| `:203-209` | `StratixServiceOptions.dispatchPump?: DispatchPumpSettings & { dataDir? }`（缺省不接） |
| `:317-320` | `StratixService.dispatchPump: DispatchPumpService \| null` |
| `:574-575` | 两个局部变量 `dispatchPump` / `stopDispatchPump` |
| `:685-706` | `if (options.taskExecution) {…}` 块末尾追加「⑤」：建泵、`start()`；没给数据目录 ⇒ 告警不起 |
| `:708-710` | `else` 分支：接了泵却没接执行环 ⇒ 告警 |
| `:721-723` | `stop()` 里**最先** `stopDispatchPump?.()` |
| `:729` | 返回对象多一个 `dispatchPump` |

没接 `dispatchPump` 时行为与基线完全一致（既有 `stratix-service.test.ts` 等全部照过）。端口走的是同一个执行环实例：
`issueWakeTicket` / `rateLimitSnapshot`；策略与登记表用服务缺省（从数据目录每拍读）。

禁改清单逐一核对：`task-service.ts`、`mcp/**`、`core/task/**`、`cli-transport/**`、`core/needs-you/**` 一行没动。

## 5. 给集成者的提示

1. **合并次序**：本片只依赖首批五片（A0 / A1 / A2），不依赖同批的 B04 / B06a。共享文件只碰了 `stratix-service.ts`，
   别的切片若也动了它的 import 段、`stop()`、`return`，按「两边都留」解。
2. **要补的三处接线**（片段都在 `docs/SAC-PUMP.md` §9）：
   - `service/boot.ts`：`...(options.dataDir ? { dispatchPump: { dataDir: options.dataDir } } : {})` —— 不加这行，泵在生产入口根本不会起；
   - `gateway/index.ts`：挂 `GET /api/dispatch/pump`（没接泵回 503，别回空摘要）；
   - 「需要你」投影加一类 `task_unmatched`，入参取 `service.dispatchPump.snapshot().last?.unmatched`。
     现状是这些事件只进泵的事件环和读口，**副驾在收件箱里看不到**。
3. **`wake` 端口**：后续切片接 adapter 时在组合根注入 `wake`；`ticket.secret` 只在这一刻交给被叫的 worker，不进事件、不进读口。
4. **同批 B04（worker 协议）与本片的接缝**：泵只负责签票，任务的成败由 worker 调 A1 的认领与回报口决定，两边没有共享状态。
5. **数据目录的文件**：泵读 `capability-registry.json`、`dispatch-policy.json`（A0 / A2 已有的文件，只读），
   新增写 `dispatch-pump-leader.json`（缺省取 `taskExecution.dataDir`；目录不存在会建）。这是 dataDir 里第一个带「谁是主」语义的文件 ——
   同一个 dataDir 起两个 service 进程时只有一个在泵，另一个每拍待命。`docs/DATA-DIR-OWNERSHIP.md` 没有文件清单，本片没动它。
6. **测试夹具**：泵的服务测试用可注入的 `leaseStore` / `setTimer` / `now`，不碰真定时器与真租约文件；
   组合根接线测试落在真 `/tmp`（不用 `os.tmpdir()`，同 `boot-requeue-on-boot.test.ts`）。

## 6. 留给评审的疑点

- **半开依赖「新一代 open」**：A2 的熔断器要到下一次 admit 才把冷却期满的通道转成 `half_open`，在那之前读口一直是 `open`。
  泵的做法是：冷却已过的陈旧 `open` 不拦，交给自己的探活名额去试；真再 429 时 `generation` 加一，泵据此把档位再抬一级。
  两套半开（熔断器的与泵的）并存，是否要合成一套，建议在接 adapter 的切片里一并看。
- **软预留过期后会签第二张票**：同一任务可能同时有两张活票（首选各是它）。先到的人领走，后到的人走备选或空手 —— 这是 A1
  `claimPullTask` 的既有口径，泵没有额外拦截。
- **退避的「报错」只认 `generation` 变化**：`failures` 累加但没触发熔断的 429 不会让池退避。SPEC 说的是「上游报错」，
  现有读口里只有熔断这一种信号，没有单独的「这个池刚才报错了」的口。
- **`blocked` 是「一条任务一条规则」**：读口看到的计数是按代表规则归的，不等于「各条规则各挡了多少次」。

## 7. 性能与资源自检

- 主线程：每拍是同步的 `decide` + 少量 fs（租约文件、两个 JSON），输入有上限（200 条任务 × 并发位）；
  `wake` 用 `await`，不让一拍的异常杀掉定时器。
- 数据有上限：事件环 50、票据日志 512（A1 的票台上限）、unmatched 签名表 1000、unmatched 上报 50。
- 资源会清理：`stop()` 清定时器并释放租约；定时器 `unref`，不会拖住进程退出。
- 一拍之内池的运行态是纯函数带出的新对象，没有模块级可变状态（`decide` 可以并发调用）。
- 没有遗留子进程：门禁跑完后 `pgrep` 过，没有 jest / eslint / tsc 在跑。

## 8. 没做的事

- 真的拉起 worker 进程（`wake` 端口留好，缺省只打日志）；
- `GET /api/dispatch/pump` 的路由挂载（数据面与 503 响应已备好）；
- unmatched 进「需要你」收件箱（事件与读口清单已备好）；
- `task.wake_planned` / `task.unmatched` 没有进 `WorldEvent` 总线（经 `onEvent` 外送）；
- 返修与评审的调度（SPEC 明说不做）；
- 预算的「已花」记账（靠 `readSpend` 端口，缺省不限）；
- 没有改 `docs/MCP-SPEC.md`：本片没有新增 MCP 工具。
