# 观察态 + 心跳引擎设计报告（2026-12-20 · R7 链交付）

范围：`src/app/services/channel-heartbeat.ts`（纯函数层）、
`src/app/services/task-service.ts`（熔断器 / 心跳调度 / 派单执行环）、
`src/app/services/rate-limit-breaker-store.ts`（v2 快照持久化）。
本文记录的取舍全部以当前分支工作区实码为准，逐条带代码位置。

## 1. 受理判据 = 最近心跳证据（核心迁移）

**取舍**：`admit()` 不再看「冷却到没到」，而看通道的**观察态**（最近一次证据的结论）：

| 观察态 | 裁决 | 位置 |
|---|---|---|
| `healthy` | 受理 | `task-service.ts` `admitInner()` 末行直通（L1755） |
| `degraded` | 上游等待窗口未过 ⇒ 拒（`heartbeat_pending`）；窗口已过 ⇒ 放**一路**真实任务取新证据（`half_open`，严格单路） | `admitInner()`（task-service.ts L1731–1752） |
| `unavailable` | 一律不受理（`channel_unavailable`），心跳继续探，恢复即回岗 | `admitInner()` unavailable 分支（task-service.ts L1713–1729） |

- 判据注释与三档说明：`admitInner()` 头注「受理判据 = 最近一次心跳证据」（task-service.ts L1670–1690）；
  视图字段注释同口径（`RateLimitChannelView.observation`，task-service.ts L1013–1017）。
- **成功即回岗**：心跳 `done` ⇒ 观察态回 `healthy`、冷却清零、退避清零、受理**立即恢复**
  （`settleHeartbeat()` done 分支，task-service.ts L2100–2108）。试通那一路的成功同权
  （`settleInner()` done 分支 ⇒ `markChannelHealthy()`，task-service.ts L1910–1924、L2023–2033）。
- why 放弃「冷却到期 ⇒ 放行」：那是**猜**上游何时恢复；现在改成问上游还在不在
  （`admitInner()` 头注「为什么没有封禁/解禁」段，task-service.ts L1683–1686）。
- `cooldownUntil` 降级为**退避提示**（上游说等多久），不再是受理主闸（同上注释 L1022–1025）。

## 2. 心跳档位：15/30 分钟（base × multiplier^(n-1) 封顶 max）

- 常量：`CHANNEL_HEARTBEAT_BASE_INTERVAL_MS = 15 * 60_000`（channel-heartbeat.ts L40）、
  `CHANNEL_HEARTBEAT_MAX_INTERVAL_MS = 30 * 60_000`（L48）、
  `CHANNEL_HEARTBEAT_INTERVAL_MULTIPLIER = 8`（L57）。
  缺省「15 分钟起步、30 分钟封顶」的 why：**心跳节奏 ≠ 冷却时长**，混用会把
  「上游说等 250ms」变成「我们 250ms 探一次上游」（task-service.ts L1386–1389 注释）。
- 档位计算：`heartbeatIntervalFor()` = `base × multiplier^(failures-1)`，`Math.min(..., max)` 封顶
  （channel-heartbeat.ts L180–189）；间隔不许无限增长（否则「越坏越久才探一次」= 事实上停探，L176–177）。
- 排期与地板：`scheduleHeartbeat()` 推到 `at + 当前档位间隔`，并受 `minIntervalMs`
  （`CHANNEL_HEARTBEAT_MIN_INTERVAL_MS = 30_000`，channel-heartbeat.ts L75）地板约束——
  间隔被配成 0 时照排就是**探针自旋**（L197–198、L209）。
- 已有排期**不推迟**：新证据（又一条 429）不许把心跳永远往后推
  （`ensureHeartbeatScheduled()` 只在没排期时才排，channel-heartbeat.ts L241–251）。
- 部署侧可调（四个 env，值非法即忽略回落缺省）：
  `rateLimitBreakerOptionsFromEnv()`（task-service.ts L2287–2351）。

## 3. 极限标注（疑似永久不可用）与撤销（成功即撤）

- **标注**：连续心跳失败达阈值（`CHANNEL_HEARTBEAT_UNAVAILABLE_THRESHOLD = 3`，
  channel-heartbeat.ts L66）⇒ 观察态转 `unavailable`
  （`applyHeartbeatResult()` 失败分支的 `becameUnavailable`，channel-heartbeat.ts L288–301）。
  标注是**一次性通知**（`unavailableNotified` 位），心跳**不停**（排期照旧退到上限档）
  （`settleHeartbeat()` 失败分支，task-service.ts L2113–2120；口径注释 L2077–2084）。
  `admitInner()` unavailable 分支拒单时 `retryAfterMs = 距下一次心跳`（task-service.ts L1715–1725）。
- **撤销**：只有「证据变好」才撤——心跳 `done` 或试通成功 ⇒ `applyHeartbeatResult(..., 'done')`
  回 `healthy`、失败计数清零、不再排期、标注位复位（channel-heartbeat.ts L271–287）；
  曾标注过才发 `channel_recovered` 回岗通知（`markChannelHealthy()`，task-service.ts L2023–2033）。
  新的失败证据**不降级**已标注通道（`ensureHeartbeatScheduled()` 头注「疑似永久不可用不降级」，
  channel-heartbeat.ts L246–248）。

## 4. 复位逃生舱（人工写入口）

`resetObservation(kind)`（task-service.ts L2185–2210）：观察态 ⇒ 健康、心跳排期清掉、
退避计数清零、冷却点清零、一次性通知位清掉（下次再坏重新通知一次）、释放在途探针租约；
人工确认通道可用时使用（日志带「逃生舱」标注）。why 保留人工口：观察态的输入是
探测证据，但探测本身可能被环境问题长期误导（如本地代理故障），owner 需要一个不依赖
证据的复位口。

## 5. 重启保留：v2 快照恢复相位 / 退避 / 观察态

- **落盘**：`persist()` 只存**异常**通道（健康 = 没有排期 = 没有观察结论要记，task-service.ts L1639–1640），
  v2 字段含 `nextHeartbeatAt / heartbeatFailures / lastHeartbeatAt / lastHeartbeatOk /
  unavailable / unavailableNotified`（task-service.ts L1644–1658；字段语义见
  `rate-limit-breaker-store.ts` `RateLimitBreakerSnapshotChannel` L50 起，版本号
  `RATE_LIMIT_BREAKER_SNAPSHOT_VERSION = 2`，L39）。
  why 每次写整份：文件是快照，通道关掉后也要写（全关 = 空清单），否则重启会把
  早已恢复的通道再封一遍（L1630–1633 注释）。
- **恢复**：`unavailable` 标志 ⇒ `unavailable`，否则一律 `degraded`（保守：重启后没有新证据，
  不许当健康，task-service.ts L1562–1570 注释块 + `observation` 赋值）；心跳相位
  `max(at, 快照 nextHeartbeatAt)`——已过期 ⇒ 拉回 now（第一次心跳立刻可探，不空等一整档）；
  连续失败计数与最近探测结果原样保留（task-service.ts L1571–1600）。
  `half_open` 恢复成「短冷却后再放一路试通」（L1572–1573）。
  并组配置多条落同一条通道时留排期更晚的那条（L1576–1588）。
- v1 快照升级：`upgradeV1Snapshot()`（rate-limit-breaker-store.ts L184）；
  解析失败整体拒收（`parseRateLimitBreakerSnapshot()` 返回 null，L146）。
  why v2 要记观察态：发版重启若把观察态清掉，同一条通道会立刻再被派活 ⇒ 再撞一次 429
  （task-service.ts L1558–1563 注释）。

## 6. 本链新增语义 A：被拒的 retryAfterMs = min(冷却剩余, 心跳相位)，冷却点不动

**取舍**：`degraded` + 上游等待窗口未过的拒绝（`heartbeat_pending`），
`retryAfterMs = Math.max(0, Math.min(remaining, heartbeatIn))`
（`admitInner()`，task-service.ts L1731–1748，字段注释 L1739–1744）。

- why 取 min：窗口与下一次心跳**都能带来新证据**，谁先到先重试
  （钉法见 `src/app/__tests__/rate-limit-breaker-window.test.ts` L88–96 注释）。
- **冷却点本身不动**：`cooldownUntil` 只由**上游证据**推动（`settleInner()` rate_limited
  分支按 `retryAfterMs`/退避档设置，task-service.ts L1889–1901）或心跳成功清零
  （`settleHeartbeat()` done 分支 L2103–2104）；心跳失败**不刷新**冷却窗口
  （失败只说明「这一路没探到」，不是新的上游证据，否则窗口每轮往后漂、派单方永远等不到
  稳定时刻——`settleHeartbeat()` 注释 L2121–2124）。同样，重试提示改语义不改冷却时长：
  配额长窗口仍按 `resolveQuotaRecovery()` 口径（R7a-R2 修法①的依据）。

## 7. 本链新增语义 B：被拒 ⇒ 提前探 `requestHeartbeatNow` 恰好一次，探针与业务分账

- **触发点**：breaker 包装的 `spawn()` 里，`admission.blockedBy === 'heartbeat_pending'`
  且 `breaker.requestHeartbeatNow(kind)` 成功 ⇒ `scheduleHeartbeat()`（task-service.ts L4640–4648）。
  why：心跳缺省档 15 分钟，**有派单需求**时不该让这一单等满一档——把心跳提到此刻
  （注释 L4641–4644；纯函数 `requestHeartbeatNow()`，channel-heartbeat.ts L332–345）。
- **恰好一次**：纯函数受 `minIntervalMs` 地板约束——距上次探测不足地板 ⇒ 排期不动、返回 false
  （channel-heartbeat.ts L326–328、L338–344），不会变成「每个被拒的派单都探一次」（探针自旋）；
  健康通道没有排期 ⇒ 无事可做（task-service.ts `requestHeartbeatNow()` L2150）。
  调度侧再叠单飞：`claimHeartbeat()` 同一通道同时只发一路租约（task-service.ts L2061–2074）、
  `runDueHeartbeat()` 的 `heartbeatRunning` 互斥（L4781）。
- **分账**：探针走独立口令 `RATE_LIMIT_HEARTBEAT_PROMPT = 'Reply with OK.'`
  （task-service.ts L986），有界（`RATE_LIMIT_HEARTBEAT_TIMEOUT_MS = 60_000` L987、
  `RATE_LIMIT_HEARTBEAT_MAX_OUTPUT_EVENTS = 2` L1003），由 `runDueHeartbeat()` 经
  `rawTransportFor(lease.kind).spawn(RATE_LIMIT_HEARTBEAT_PROMPT, …)` 发起（L4794–4798）。
  业务 spawn 与探针 spawn 在测试里按口令分开数：`heartbeatProbeCalls`（探针）与
  `spawnCalls`（业务）——`src/app/__tests__/rate-limit-observability.test.ts` L104–113/L138–140、
  `src/app/__tests__/transient-overload-retry.test.ts` L149–157（R7a-R2 修法②口径）。
  why 分账：探针是**问上游还在不在**的最小提示，不是业务负载；混在一个计数里，
  「业务只拉起一次」的钉子会被探针打穿（R7b shard 抽验实证：`transient-overload-retry`
  在注入 sleep 的用例里探针真跑过一次，未分账时 `spawns` 钉 1 实测 2）。

## 8. 验证摘录（本工作区，2026-12-20）

- 全量 shard 抽验（`npx jest --shard=N/3 --maxWorkers=2`）：
  1/3 = 331 绿 / 1 红（既有红 `breaker-assign-precheck`，引用基线就不存在的 quota-probe API）；
  2/3 = 332 绿 / 1 红（`vite-watch-ignores` EROFS 环境未备，node_modules 只读软链）；
  3/3 = 327 绿 / 5 红（全部为 worker 1GB 堆 OOM / bwrap 探针环境差异类，单跑逐套件绿）。
  两处本单引入的红已按上述语义最小修红（`rate-limit.test.ts` 字面 view 补新必填字段、
  `transient-overload-retry.test.ts` 探针分账 + waits 钉值按新语义更新并注明理由）。
- `npx tsc -p tsconfig.build-backend.json --noEmit` ⇒ 0 错。
