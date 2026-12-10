# 调度泵（SAC B05）

调度泵是一条**定时节拍**：排队中的拉取式任务（A1）、对得上能力的空位（A0）、可用的池（A2）三者同时满足时，
由代码签一张唤醒票并叫 worker 来认领 —— 不再等副驾派单。

- 设计合同：`sac/specs/B05-dispatch-pump.md`（以代码为准；偏差见 `reports/sac/B05-dispatch-pump.md`）
- 源码：`src/core/dispatch/match.ts`（匹配，纯函数）、`src/core/dispatch/pump.ts`（`decide`，纯函数）、
  `src/app/services/dispatch-pump-service.ts`（节拍 / 租约 / 签票 / 唤醒端口）
- 组合根：`StratixServiceOptions.dispatchPump`（`src/stratix-gateway/service/stratix-service.ts`）—— **缺省开**，
  开关 `STRATIX_DISPATCH_PUMP`（SAC FIX2 · F-06，见 §9）

## 1. 三层分工

| 层 | 文件 | 职责 | 有没有副作用 |
|----|------|------|-------------|
| 匹配 | `core/dispatch/match.ts` | 一条任务 × 一个并发位能不能领、得多少分、谁排前面 | 无（零 IO） |
| 决策 | `core/dispatch/pump.ts` | `decide(state, now, tuning?) → Decision`：这一拍派哪几条、各带什么备选、谁被哪条规则挡下 | 无（零 IO；池的运行态随结果带出，由服务保存） |
| 节拍 | `app/services/dispatch-pump-service.ts` | 取租约、读世界态、签票、叫人、记事件、修剪 | 有（定时器、租约文件、A1 票台） |

泵**不改任务相位、不改票台**：它只签票和叫人，认领的裁决在 A1 的 `claimPullTask`。

## 2. 每一拍

```
取 / 续 leader 租约（不是持有者 ⇒ 这一拍待命，只回一份 standby 报告）
  → 读队列与在办（store.getState().tasks / missions）
  → 读策略（A2）与能力登记表（A0）—— 每拍各读一次，不缓存
  → 读限流熔断器快照
  → decide(...) → WakePlan[]（互不互斥的 K 条，每条：首选 + 最多两条备选）
  → 逐条：issueWakeTicket({ workerId, taskHints, ttlMs }) → wake(plan, ticket)
  → 等太久仍无人可领的任务：记 task.unmatched（同一任务同一原因只记一次）
  → 修剪：票据日志、unmatched 签名表、事件环
```

- 节拍缺省 **10 秒**（`intervalMs` 可配），首拍在启动后一个节拍；定时器 `unref`。
- 上一拍没跑完时下一拍**跳过**（不重入，`skippedTicks + 1`）。
- `wake` 抛错：这一条记 `wakeFailed`、从票据日志撤掉这张票（下一拍重排）、告警，不影响其余计划，也不杀定时器。
- 签票口 / 读口抛错：这一拍的报告带 `problem`、告警，下一拍照常。
- 没接任务执行环时泵**不起**（它签的票要在执行环的票台里才认）—— 组合根如实告警。
- **缺省开**（SAC FIX2 · F-06）：接了任务执行环、又有数据目录，泵就起，组合根不必显式传 `dispatchPump`
  （此前要显式传才起，而启动入口从没传过 ⇒ 泵在产品里一次都没起过）。
  关法见 §9：环境变量 `STRATIX_DISPATCH_PUMP`（总闸）或 `dispatchPump: false`。

## 3. 匹配（match.ts）

一条任务 × 一个并发位，依次过门：

1. **不互斥**：A1 的三条排除原样复用（`pullCandidateExclusion`）—— 依赖没满足、范围冲突、被别的任务占着；
2. **档位与族**（`tierFloor`，A2）：任务的 family × difficulty 对得上 worker 的 `competence`、且这个档在策略的
   `tierFloor` 里；登记表里一个 worker 都没有 ⇒ `no_worker`。评审任务（kind = review）记了实现者
   （`reviewOf.family` 直记族，或 `reviewOf.pool` 查策略该池的 `modelFamilies`，SAC FIX3 · F-11）⇒
   评审 worker 所在池的模型族不得与实现者同族 ⇒ `family_conflict`（自己不评审自己）；
   任何一边判不出族（实现者池不在策略里 / worker 的池不在策略里 / 任务没记实现者）都不排除；
3. **模态**（任务的 `needs` 逐项）：worker 没声明具备 ⇒ `modality_missing`；具备但它依赖的通道此刻不通
   （所在的池在退避或熔断中）⇒ `modality_unavailable`；
4. **标签**：`requires` 得是 worker 标签的子集、`excludes` 与 worker 标签不相交 ⇒ `label_unmet` / `label_excluded`；
5. **池**：见 §4；
6. **空位**：这个并发位此刻没有在办任务、也没有没消费的唤醒票 ⇒ `worker_busy`。

六道门报**第一条**不满足的。过了门的候选怎么排，看策略的 `balance`：

- `cheapest-first` / `manual`：池次序是主键（前一个池的并发位与预算用完才轮到下一个），同池内比得分；
- `weighted`：按 `weights` 给各池分摊（取「已派 / 权重」最小的池），同池内比得分。

得分 = 池优先级 0.3 + 标签契合 0.2 + 档位刚好够 0.2 + 负载最低 0.15 + 最久没用 0.15（`MATCH_WEIGHTS`，固定不配 ——
策略里的 `weights` 是池的分摊权重，不是分项权重）；并列按（能力记录键，并发位序号）兜底，同一份输入永远同一个次序。
没标难度（family / difficulty）的任务不过档位门、也不强制评审；未知档 worker 领的活 `requireReview = true`（A0 的口径）。

池的有效次序：任务自带 `poolHint`（策略 `respectPoolHint` 为真时是硬约束）→ `priority.byKind[kind]` → `priority.default`
→ 登记表里有、策略里没列的池。所以缺省策略（空池）下也能派到登记表里的池。

## 4. 池门（pump.ts）

任务有了可领的 worker 之后，再过池这一道，次序固定：

```
pool_hint（硬约束不满足）→ pool_reserved（保留池只给 onlyFor 里的活）→ claim_grace（高优先池的优先认领窗口）
  → pool_throttled（同一个池刚叫醒过）→ pool_backoff（池在退避）→ pool_breaker_open（熔断器还在冷却）
  → pool_half_open（半开探活名额已被占）→ pool_full（在办满了）→ pool_budget（预算用尽）
  → pool_budget_reserved（只剩保留份额）→ worker_busy（并发位被占）
```

- **claimGrace**（A2 的 `claimGraceMs`）：任务入队起这么久以内，只有**首选池**能领（对这条任务开放、次序最靠前的池）；
  `balance` 为 weighted 时不设窗口。
- **唤醒节流**（SAC FIX3 · A2-5）：同一个池两次唤醒之间至少隔策略里这个池的 `pools.*.wakeIntervalMs`（可选）；
  池没写（或策略里没这个池）⇒ 回落 `tuning.poolWakeIntervalMs`（服务按节拍填，`0` = 不节流）。
- **保留池**（A2 的 `reserve`）：`onlyFor` 之外的任务不给这个池。
- **预算**（A2 的 `budgets`）：`perHour` 用尽 ⇒ 不派；只剩四分之一且活不在 `reserveFor` 里 ⇒ 不派。
  「本小时已花」靠 `readSpend` 端口递进来（仓库里没有记账，缺省 = 不限）。
- 在办上限：`policy.pools[pool].concurrency`；策略里没有的池取登记表里该池记录的并发位之和。
- 「已点名」只认 A1 的**软预留**（活票的首选 + 90 秒内）；过了 90 秒任务可以再派给别人。

### 退避与半开

池的上游报错走**限流熔断器的现有读口**（`taskService.rateLimitSnapshot()`）：一条通道是 `open`
且是新一代（`generation` 与上一拍不同；第一次见到也算）= 报了一次错（映射：记录的 `runtime` = 通道的 kind）。

| 阶段 | 进入条件 | 行为 |
|------|---------|------|
| `backoff` | 见到一次报错（退避中、半开探活时再报都算） | 这一池不派；档位 +1，60 秒起每档翻倍，封顶 10 分钟（档位 1–5） |
| `half_open` | 退避期满 | 只放 **一个** 探活名额（`plan.probe = true`），名额放出后别的计划进不来 |
| 恢复 | 探活放出后通道全部 `closed`，或过了探活窗口（缺省 90 秒）没再报错 | 回到 `closed`，退避档位保留（下次报错接着涨） |
| 清零 | 10 分钟没再报错 | 档位回到 0 |

熔断器自己还在冷却的通道照拦（`pool_breaker_open`）—— 退避期满、熔断器冷却没过的池进不了半开；
冷却已过的陈旧 `open` 不拦，交给探活名额去试。

## 5. 唤醒票与唤醒端口

- 每条计划签一张票：`issueWakeTicket({ workerId, taskHints: [首选, 备选…], ttlMs })`，走的是**与认领入口同一个票台**。
- 票是 A1 的口径：首选软预留 90 秒（别的 worker 不抢）；票本身：泵签票时显式给 `ttlMs` = 首个租约（15 分钟）+ 10 分钟 = 25 分钟
  （`PUMP_WAKE_TICKET_TTL_MS`；SAC FIX2 · F-23 —— A1 票台自己的缺省值仍是 10 分钟）；没消费的票占并发位直到过期。
- `wake(plan, ticket)` 是**可注入端口**。缺省实现只打一行日志并记一条 `task.wake_planned`，**不起进程**。

**真唤醒（SAC B05b）**：环境变量 `STRATIX_DISPATCH_WAKE=1` 时，缺省 wake 换成真 adapter
（`src/app/services/wake-adapter.ts`）——按 plan 的能力键选通道（`<通道>+<模型>` 在第一个 `+` 处切，
只接 `openclaw`，其余通道回 `channel_not_supported`），把开工 prompt（≤4000 字：票 id + 票密钥、
任务 id 与标题、任务 worktree 路径、交付协议一句话）按 B06a 的嵌入式 exec 形态
（`openclaw agent exec --cwd <任务 worktree> --model … --config-override … -- <prompt>`）起一个 worker 进程：
走 ProcessFactory（组合根 = bwrap PID namespace 包裹），`--cwd` 钉 `<dataDir>/task-workspaces/<taskId>/worktree`
（wake 先把它 mkdir 出来），`TMPDIR` 钉 `<dataDir>/tmp`。**启动确认**：短窗口（缺省 1 秒）内退出非 0 ⇒ 失败；
仍在跑或退出 0 ⇒ 唤醒成功、立即返回（不等任务跑完 —— 泵逐条 await 唤醒，不能被长任务押住）。
失败重试一次（attempt 上限 2）；第二次仍败 ⇒ 错误交泵：撤票 + 记 `task.wake_failed` + 下一拍重排。
同一 `taskId|workerId` 已有进程在跑 ⇒ 拒（不叠加第二个进程）。票的 `secret` 只进 prompt（凭据投递即唤醒），
不进日志、不进事件、不进错误文案。注入的 `wake` 优先于开关（给了 wake 就不造 adapter）。
exec 形态是 wake 自己的参数，不读 `STRATIX_OPENCLAW_EXEC`（那口开关管既有执行环的形态，语义不同）。

票的 `secret` 只回给被叫的 worker，不进事件、不进读口。

## 6. leader 租约

- 文件：`<dataDir>/dispatch-pump-leader.json`（`{ version: 1, holderId, acquiredAt, renewedAt, expiresAt }`）。
- 每拍取 / 续：原子建（`wx`）或「同目录临时文件 + rename」，**写完回读确认**才算持有。
- TTL = `max(30 秒, 3 × 节拍)`；不是持有者的进程每拍看一眼，对方到期或文件坏了就接管（`lease: 'takeover'`）。
- `stop()` 时只有自己是持有者才删文件。租约件可注入（`leaseStore`），测试不碰真文件。

## 7. unmatched（等太久仍无人可领）

任务入队后超过策略的 `unmatchedTimeoutMs` 仍没人能领 ⇒ 记 `task.unmatched`：

```json
{ "type": "task.unmatched", "taskId": "…", "queuedMs": 720000, "reason": "tier",
  "blocks": ["tier_insufficient"], "detail": "…" }
```

`reason` 七取一：`tier`（档位）/ `modality`（模态）/ `label`（标签）/ `pool`（池：硬约束、保留、预算）/
`family`（同族评审：实现者与候选池同模型族，SAC FIX3 · F-11）/
`busy`（没空位；自 F-22 起不再产生，取值留着兼容旧数据）/ `mutex`（互斥：依赖、范围冲突）。
`detail` 写明是哪一条不满足。
同一任务同一原因签名只记一次，原因变了再记；读口 `last.unmatched` 列出当前清单（等得最久的在前）。

**只认持续性的原因**（SAC FIX2 · F-22）：一条任务这一拍被挡下的原因里只要有一条是**瞬态门**
（`TRANSIENT_MATCH_BLOCKS`，`src/core/dispatch/pump.ts`），就不算无人可领 ——

| 瞬态门 | 为什么是「此刻」 |
|--------|-----------------|
| `claim_grace` | 入队不久，还在优先认领窗口里 |
| `pool_throttled` | 这个池刚叫醒过（节流） |
| `pool_backoff` / `pool_breaker_open` / `modality_unavailable` | 上游报错在退避 / 熔断冷却，通道此刻不通 |
| `pool_half_open` | 半开探活名额被占 |
| `pool_full` | 在办满了（做完就空出来） |
| `worker_busy` | 并发位忙 |

这些是「有人能领，只是此刻不行」，过一会儿自己会清；报成「无人可领」是假警报
（REVIEW2 实测：单池 4 个并发位、20 条 11 分钟前入队的任务，缺省节流下 3 个位子空着、17 条被报成无人可领）。
会报的只剩由登记表、策略与任务需求决定的原因：没有合格 worker 画像（`no_worker` / `tier_insufficient`）、
需求无法满足（`modality_missing` / `label_unmet` / `label_excluded` / `pool_hint` / `pool_reserved`）、
评审任务的实现者与候选池同模型族（`family_conflict`，SAC FIX3 · F-11）、
容量用尽（`pool_budget` / `pool_budget_reserved`），以及互斥（`dependency_unmet` / `scope_conflict`）。
`summary.blocked` 照旧记全：这一拍谁被哪条规则挡下是事实；这里只决定要不要把它报成「无人可领」。

**TODO**：`core/needs-you` 是纯读投影、没有入队入口，本切片不改它 —— 这些事件还**没有**出现在「需要你」收件箱里。
集成时建议在投影里加一类 `task_unmatched`，入参取 `dispatchPump.snapshot().last?.unmatched`。

## 8. 读口 `GET /api/dispatch/pump`

```json
{
  "success": true,
  "data": {
    "running": true, "leader": true, "holderId": "…", "intervalMs": 10000,
    "ticks": 42, "skippedTicks": 0,
    "last": {
      "at": 1733800000000, "leader": true, "lease": "renew", "retryAt": null,
      "decision": {
        "queued": 12, "considered": 12, "workers": 6, "freeWorkers": 2,
        "candidates": 3, "plans": 2, "alternatives": 1, "ticketed": 1,
        "blocked": { "pool_full": 4, "tier_insufficient": 2, "scope_conflict": 1, "mutual_exclusion": 1 },
        "unmatched": 1, "invalidWorkers": 0
      },
      "plans": [{ "plan": { "taskId": "…", "hints": ["…"], "worker": { "id": "…", "capabilityKey": "…", "pool": "…" },
                  "alternatives": ["…"], "probe": false, "requireReview": false, "score": 0.9 },
                  "wakeTicketId": "…", "wakeTicketExpiresAt": 1733800600000, "wakeFailed": false }],
      "unmatched": [{ "taskId": "…", "queuedMs": 720000, "reason": "pool", "blocks": ["pool_reserved"], "detail": "…" }],
      "unmatchedNew": 1, "wakeFailed": 0,
      "pools": [{ "pool": "mini", "status": "closed", "capacity": 2, "inFlight": 2 }],
      "problem": null
    },
    "events": [{ "type": "task.wake_planned", "taskId": "…", "workerId": "…", "wakeTicketId": "…", "probe": false }]
  }
}
```

没接泵时回 `503 { success: false, error: 'dispatch pump not attached', code: 'unavailable' }`
（与 needs-you / rate-limit 读口未附着时同一口径 —— 不返回空摘要冒充「一切正常」）。
只读、不另存；`events` 是泵自己的有界事件环（50 条），事件类型：`task.wake_planned`（签票）、
`task.wake_spawned`（真唤醒拉起了 worker：`{ taskId, workerId, channel, wakeTicketId }`，SAC B05b）、
`task.wake_failed`（真唤醒重试一次仍失败：`{ taskId, workerId, wakeTicketId, detail }`，detail 有界 200 字，
SAC B05b）。

`decision.blocked` 的键是一条任务这一拍被挡下的**那一条**规则：匹配门（`no_worker` / `tier_insufficient` /
`modality_missing` / `label_unmet` / A1 的 `dependency_unmet` / `scope_conflict` …）、池门（§4 的十个）、
`worker_busy`（并发位被占）、`mutual_exclusion`（与本拍已点名的任务互斥）、`plan_cap`（有人能领，但这一拍的 K 条已满）。
一条任务只计一次；被点作备选的任务计入 `alternatives`，不计 `blocked`。

## 9. 接线

### 现在就有的

```ts
const service = createStratixService({
  store,
  taskExecution: { createTransport, dataDir },          // 必须先接执行环
  // dispatchPump 可以不写：缺省就开（节拍 10 秒、wake 走 §5 的日志实现）。
  dispatchPump: { intervalMs: 10_000 /* 缺省 */, wake /* 可选，见 §5 */ },
});
service.dispatchPump?.snapshot();   // 读口数据面
service.dispatchPump?.tick();       // 手动触发一拍（测试 / 运维）
service.stop();                     // 最先停泵、释放租约
```

`dispatchPump.dataDir` 缺省取 `taskExecution.dataDir`（租约文件、策略、登记表都从这里读）。

**起不起泵**（SAC FIX2 · F-06；产品入口 `index.ts` → `boot.ts` → `createStratixService` 不传任何东西，走的是第一行）：

| 怎么传 | 结果 |
|--------|------|
| 没提 `dispatchPump` | 接了执行环 + 有数据目录 ⇒ **起**（全用缺省设置）；没有数据目录 ⇒ 不起、静默 |
| `dispatchPump: { … }` | 按给的去起；没有数据目录 ⇒ 不起 + 告警一行 |
| `dispatchPump: false` | 显式关：不起、不告警 |
| 环境变量 `STRATIX_DISPATCH_PUMP` = `0` / `false` / `off` / `no`（大小写、首尾空白不敏感） | **总闸**：压过上面三种，不起 + 告警一行（`[Stratix][service] 调度泵被 STRATIX_DISPATCH_PUMP 关闭：本进程不起泵`） |

开关只在起泵那一刻读一次（改了要重启）；其它任何取值（没设、空串、写歪了）都算开。
`stop()` 先停泵（清定时器、只有自己是持有者才删租约文件），重复调幂等。

**缺省开之后要知道的**：唤醒端口缺省仍是日志实现；设 `STRATIX_DISPATCH_WAKE=1`（SAC B05b）后
同一处接线换成真 adapter 起进程（§5），成功记 `task.wake_spawned`、失败记 `task.wake_failed`。
但无论开关，**票是真的** ——
泵每拍给排队中的任务签票；票面首选的任务自签发起 **90 秒内只让被点名的那个 worker 领**（`WAKE_TICKET_HOLD_MS`），
没消费的票在过期前（25 分钟）占着那个并发位（泵不再给这个并发位签新票）。
真唤醒没接上（开关关 / 通道不支持 / 进程失败）时没人来消费这些票：自报 `worker_id` 的其它 worker
在这 90 秒里领不到被点名的任务（别的任务照常）。
不想让泵签票的进程设 `STRATIX_DISPATCH_PUMP=0`。

### 留给集成者的两处（都不在本切片写范围）

1. **HTTP 路由** `src/stratix-gateway/index.ts`（与 `app.use('/api/rate-limit', …)` 同一处）：

   ```ts
   import { dispatchPumpUnavailableResponse } from '../app/services/dispatch-pump-service';

   app.get('/api/dispatch/pump', (_req, res) => {
     const pump = service.dispatchPump;
     if (!pump) {
       const { status, body } = dispatchPumpUnavailableResponse();
       res.status(status).json(body);
       return;
     }
     const { status, body } = pump.httpResponse();
     res.status(status).json(body);
   });
   ```

2. **总线事件**：`WorldEvent` 是封闭联合，本切片没加成员。需要外送时给 `onEvent`
   （事件形状见 `DispatchPumpEvent`）；「需要你」投影见 §7 的 TODO。

## 10. 可调项

| 项 | 缺省 | 说明 |
|----|------|------|
| `intervalMs` | `10_000` | 节拍 |
| `tuning.maxPlansPerTick` | 8 | 一拍最多派几条（K） |
| `tuning.poolWakeIntervalMs` | 节拍的九成 | 同一个池两次唤醒的最小间隔的**全局回落值**（服务填；`0` = 不节流）；池在 A2 里写了 `pools.*.wakeIntervalMs`（SAC FIX3 · A2-5）就逐池用它，没写的池才用这行 |
| `tuning.backoffBaseMs` / `backoffMaxMs` / `backoffResetMs` | 60 秒 / 10 分钟 / 10 分钟 | 池退避 |
| `tuning.probeWindowMs` | 90 秒 | 半开探活窗口 |
| `tuning.maxTasksPerTick` | 200 | 一拍最多看多少条排队任务（按优先级 / 入队时间取前面的） |

硬上限（不配）：备选最多 2 条、找备选最多往后看 60 条、unmatched 一拍最多上报 50 条、事件环 50 条、票据日志 512 条。

## 11. 不做的事

- **不真的拉起 worker 进程**（端口留好，见 §5）；
- 不做返修与评审的调度；
- 不改任务相位、不改票台 —— 认领与否由 A1 裁决；
- 策略里没有的量（得分权重）不往 A2 的文件里塞：得分权重固定。池级唤醒间隔原本也在这一条里（「是泵的可调项」）——
  SAC FIX3 · A2-5 起**翻案**：B05 第 4 条「每个池的唤醒间隔来自策略」，`pools.*.wakeIntervalMs` 进了 A2
  （可选；不写回落 `tuning.poolWakeIntervalMs`，见 §4 / §10）。

## 12. 测试索引

| 文件 | 覆盖 |
|------|------|
| `src/core/dispatch/__tests__/match.test.ts` | 五类不满足各一例、得分排序确定、`tierFloor` 与模态用 A0 / A2 的真实结构 |
| `src/core/dispatch/__tests__/pump.test.ts` | K 条互不互斥、claimGrace 窗口内低优先池不领、保留池只给指定类、预算用尽停派、退避与半开、唤醒节流（全局缺省与每池间隔，SAC FIX3 · A2-5）、租约判法 |
| `src/app/__tests__/dispatch-pump-service.test.ts` | 定时器起止无泄漏、租约互斥与接管、退避与半开、unmatched 去重、各类失败不杀节拍、真唤醒开关 `STRATIX_DISPATCH_WAKE`（SAC B05b：关 = 逐字旧行为、开 = shim 起 worker + `wake_spawned` / `wake_failed` 事件、注入优先） |
| `src/app/__tests__/wake-adapter.test.ts` | 真 wake adapter 单测（SAC B05b）：argv / prompt 合同、TMPDIR、重试一次、channel_not_supported、启动确认窗口、不重复唤醒 |
| `src/stratix-gateway/service/__tests__/dispatch-pump-wiring.test.ts` | 组合根接线 + 端到端（泵签的票，A1 的真认领入口认） |
| `src/stratix-gateway/service/__tests__/wake-e2e.test.ts` | 生产接线端到端闭环（SAC B05b）：泵签票 → shim 收 prompt → 票密钥经 MCP 认领换 scope_token → 入参令牌交付放行；伪令牌被守门拒；开关关零进程 |

```bash
npx jest src/core/dispatch src/app/__tests__/dispatch-pump-service.test.ts src/app/__tests__/wake-adapter.test.ts src/stratix-gateway/service/__tests__/dispatch-pump-wiring.test.ts src/stratix-gateway/service/__tests__/wake-e2e.test.ts --runInBand
```
