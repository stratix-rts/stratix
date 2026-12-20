# 熔断窗口不再被「探针失败」刷新（2026-12-20）

## 开工现场（合同要求：开工时在该工作区实跑的输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797723681432_8/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797723681432_8
```

单号：task_1797723681432_8 / mission_1797712759344_10（熔断器开放期内试派不得刷新 cooldownUntil）。

---

## 1. 一句话结论

**派单被拒这条路径从头到尾都是纯读（不建单、不写窗口）；真正把冷却点一次次往后拖的是「配额恢复探针失败」这条路径。**
本单把「探针失败」从「冷却证据」里摘掉 —— 冷却点（`cooldownUntil`）此后只由**上游证据**推动
（正式任务真撞 429，或探针真跑通）；被拒的派单与失败的探针都不许再动它。

## 2. 调用链（driver_claim / 派单撞 breaker）

### 2.1 派单侧的读口（纯读，两条）

| 环节 | 位置 | 性质 |
|---|---|---|
| 快照读口 | `src/stratix-gateway/mcp/tools/task.ts:2391` `host.rateLimitSnapshot?.()` → app 层 `src/app/services/task-service.ts:3718` `rateLimitSnapshot()` → `breaker.list()`（`task-service.ts:1800`）→ `viewOf()`（`task-service.ts:1775`） | 纯读 |
| 熔断前置判据 | `src/stratix-gateway/mcp/tools/breaker-gate.ts:56` `breakerGateBlock()` —— `status==='open'` **且** `cooldownUntil > snapshot.now` ⇒ 拒；`half_open` 与「陈旧 open」（冷却已过）⇒ 放行 | 纯读、零状态 |
| 拒收抛错 | `src/stratix-gateway/mcp/tools/task.ts:2483-2512`（错误码 `character_offline`，`retryable=true`，`details.reason='rate_limit_breaker_open'`） | 纯读 |
| app 层真裁决 | `src/app/services/task-service.ts:1432` `admitInner()` —— `open` 且 `now < cooldownUntil` ⇒ 拒（`retryAfterMs` = 剩余冷却，**不写任何状态**）；到点 ⇒ 转 `half_open` 放一路 | 裁决点 |
| core 派单泵（另一条读口） | `src/core/dispatch/pump.ts:902` 取 `view.cooldownUntil` → `src/core/dispatch/match.ts:464-465` 判 `pool_breaker_open` | 纯读 |

守门在 `dispatchCommand` **之前** ⇒ 被拒时**不建单、不起 CLI、不动编组任务相位**（2026-12-12 事故的教训，本单未动这条铁律）。

### 2.2 写窗口的三处（app 层）

| 位置 | 写什么 | 是不是上游证据 |
|---|---|---|
| `settleInner`（`task-service.ts:1549`）配额分支 | `cooldownUntil = at + recovery.cooldownMs`（上游 `resetAt` > `retryAfterMs` > 配置 > 默认 5h） | **是**（正式任务真撞 429） |
| `settleInner`（`task-service.ts:1549`）transient 分支 | `cooldownUntil = at + cooldown` | **是**（同上） |
| `settleQuotaProbe`（`task-service.ts:1728`）成功分支 | `closed` + `cooldownUntil = 0` | **是**（小探针真跑通了） |
| **`settleQuotaProbe` 失败分支（原 `task-service.ts:1754`）** | `state.cooldownUntil = Math.max(state.cooldownUntil, state.quotaProbeAt)` | **不是** —— 探针失败只是「这一路小探针没探到」 ⇒ **本单的病根** |
| `restore()`（`task-service.ts:1300`） | 跨重启恢复**原值** | 不是改窗口，是恢复 |

## 3. 真机证据（journal 实证，2026-12-20）

`journalctl --user -u stratix-autopilot.service`：

```
03:27:23 [task-service] 限流熔断恢复：claude-code（claude-code / minimax）冷却剩余约 3943 秒
03:35:44 [task-service] 配额恢复探测开始 kind=claude-code generation=10
03:35:46 [task-service] 配额恢复探测结算 kind=claude-code 结果=failed 生效=是 下次=1797710746294 详情=output_budget_exceeded: 输出事件数超过预算 1，已终止进程
04:05:46 [task-service] 配额恢复探测开始 kind=claude-code generation=11
04:05:48 [task-service] 配额恢复探测结算 kind=claude-code 结果=failed 生效=是 下次=1797712548702 详情=output_budget_exceeded: 输出事件数超过预算 1，已终止进程
04:35:48 [task-service] 配额恢复探测开始 kind=claude-code generation=12
04:35:51 [task-service] 配额恢复探测结算 kind=claude-code 结果=failed 生效=是 下次=1797714351072 详情=output_budget_exceeded: 输出事件数超过预算 1，已终止进程
```

把 SPEC 里报的两个漂移量对上（epoch ms）：

| 时刻 | 值 | 本地时间（UTC+8） | 是谁写进去的 |
|---|---|---|---|
| 03:27:23 恢复 | `1797712386547` | 04:33:06.547 | 上一轮窗口（恢复原值）＝ SPEC 的「04:32 首报」 |
| 04:05:48 探针失败 | `1797712548702` | 04:35:48.702 | `max(04:33:06.547, 下一针 04:35:48.702)` ⇒ **漂 +162.155s** ＝ SPEC 的「+162s」 |
| 04:35:51 探针失败 | `1797714351072` | 05:05:51.072 | `max(…, 下一针 05:05:51.072)` ⇒ **漂 +1802.37s** ＝ SPEC 的「+1800s」 |

⇒ **漂移量与探针失败退避逐次吻合**（探针退避被 `maxCooldownMs` 封在 30 分钟），
而同期派单是**被拒**的（被拒不写任何状态）⇒ 病根是探针失败路径，不是拒绝路径。
（顺带：当时探针失败的原因是 `output_budget_exceeded` —— 探针**结构性地**探不通，
于是窗口每轮被推后 30 分钟，通道被无限期关着；该预算缺陷已由 mission_1797720449036_5 修掉，
但**漂移机制**本身还在 —— 本单修的就是机制。）

## 4. 改动（2 处源码 + 2 个测试文件 + 2 份报告）

### 4.1 `src/app/services/task-service.ts` —— 探针失败不再刷新窗口（`settleQuotaProbe` 失败分支）

删掉这一行：

```ts
state.cooldownUntil = Math.max(state.cooldownUntil, state.quotaProbeAt);
```

改为：**探针失败只推进探针自己的相位**（`state.quotaProbeAt`）与世代号，冷却点原样不动。

语义（写进代码注释）：

* 探针失败**不是上游证据** —— 它只说明「这一路小探针没探到」（可能是探针自己的问题、可能是网络抖动）；
* 冷却点只由**上游证据**推动：正式任务真撞 429（`settleInner`）或探针真跑通（`settleQuotaProbe` 成功 ⇒ `closed`）；
* 探针**没有被关掉**：相位照旧退避推进，上游提前恢复时它照样能提前开闸（成功即 `closed`）。

### 4.2 `src/stratix-gateway/mcp/tools/task.ts` —— 拒绝时的恢复点稳定且与窗口一致

* 熔断快照**只读一次**（`task.ts:2391` 读、`:2398` 与 `:2483` 共用）：原先按池均衡与前置拒绝各读一次，
  两次读之间时刻会走 ⇒ 剩余冷却对不上号。改成同一份快照 ⇒ 一次调用里只有一个窗口。
* 错误文案给出**绝对恢复点**：`冷却到 2026-12-19T20:33:06.547Z（还剩约 N 秒）`。
* `details` 增 `retryAt`（= `cooldownUntil`，绝对 ms）—— 「下次可试时刻」有个自己的名字；
  `retryAfterMs` 保留（= 剩余毫秒，随时间自然变小，两者指向同一个窗口）。
* `hint` 改为说明口径：等 `details.retryAt` 那个时刻再派单，**这次被拒不改变窗口**，同一窗口内反复试都是同一个时刻。

判据（`breaker-gate.ts`）与工具清单（`server.ts` / `docs/MCP-SPEC.md`）**未动** ——
本单没加 MCP 工具、没改熔断判据、没碰配额分组判定。

## 5. 回归测试（钉子）

| 文件 | 钉住什么 |
|---|---|
| `src/app/__tests__/rate-limit-breaker-window.test.ts`（新，5 条） | ① 探针失败 ⇒ 冷却点原样不动、探针相位照旧推进；② **开放期内连续 N=3 次被拒 ⇒ 冷却点逐次相等**（N≥3 回归钉子）；③ 探针失败与连续试派交错 ⇒ 仍逐次相等；④ 窗口已过期时探针失败也不推后窗口（窗口只由上游证据推动），且窗口一过通道即可再试；⑤ 探针成功照旧提前开闸（`closed`、冷却点归零） |
| `src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts`（+1 条 describe/1 条用例） | 真实熔断器 + 可控时钟：连续 3 次试派（其间插一次探针失败）⇒ 报出的 `details.cooldownUntil` 与 `details.retryAt` **逐次相等**，且**一条单都不建**、编组任务相位原样未动 |

**反向验证**：把 4.1 那一行临时加回去重跑，新测试 5 条里 **3 条红**（冷却点被推后 +162s / +1800s 那一类），
恢复修复后全绿 ⇒ 钉子确实咬得住（不是恒绿摆设）。

## 6. 残余风险与操作口径

1. **窗口到期后可能有一张正式任务去试配额**（老口径下探针失败会把窗口继续推后，于是「拿正式任务试配额」这件事被推迟到无限远）。
   代价：上游已给出 `resetAt` 时，试的那一张拿回来的仍是上游事实（新的 `resetAt` ⇒ 新的窗口）；
   上游没给时走默认 5h 窗口 × 退避倍数（受 24h 封顶）。
   换来的是「等冷却结束再试」**真的可行** —— 这正是本单要的东西。
2. **探针仍按 15min→30min 退避轮询**（相位不受影响），上游提前恢复时它能提前开闸；
   探针失败会记世代号（`generation += 1`），老口径如此，本单未改。
3. **派单方的重试口径**：`details.retryAt`（绝对 ms）是「下次可试时刻」；
   `details.retryAfterMs` 是它的剩余毫秒（会随时间变小，**不是**窗口变了）。
   同一个窗口内反复试派，`retryAt` 逐次相等。
4. **只读查询**（运营侧）：`GET /api/rate-limit/channels`（`src/stratix-gateway/api/routes/rate-limit.ts`）
   给出 `now` / 每条通道的 `status` / `cooldownUntil` / `remainingMs` / `failures` / `quotaFailures` / `lastKind` / `generation` / `restored`；
   本单**未改**该路由（它已经是稳定读口，且不在本单写范围内）。

## 7. 验证记录（本机实跑）

| 命令 | 结果 |
|---|---|
| `npx tsc -p tsconfig.build-backend.json --noEmit` | 0 error |
| `npx eslint src/app/services/task-service.ts src/stratix-gateway/mcp/tools/task.ts` | 30 errors + 3 warnings，**与基线（HEAD 同文件）逐条一致**（全是存量 `import/order` + `@stratix/task-engine` 路径解析，本单未新增） |
| `npx jest src/app/__tests__/rate-limit-breaker-window.test.ts` | 5/5 passed（反向验证：加回旧行后 3 条红） |
| `npx jest src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts` | 9/9 passed |
| 熔断相关 6 套件（rate-limit / rate-limit-persist / minimax-quota / kimi-quota / dsh-rate-limit / openclaw-rate-limit） | 175/175 passed |
| 全量 jest（3 shard 串行，`--maxWorkers=1 --shard=N/3`） | 见 §8 |

## 8. 全量 jest 分片结果

见本单交付摘要（每个 shard 前后打 `HEARTBEAT shard=N start/done`）。
