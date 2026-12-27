# 熔断窗口不再被「探针失败」刷新（2026-12-20）

## 开工现场（合同要求：开工时在该工作区实跑的输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797723681432_8/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797723681432_8
```

单号：task_1797723681432_8 / mission_1797712759344_10（熔断器开放期内试派不得刷新 cooldownUntil）。

## 0. R2 收尾补记（task_1797727609912_31 / mission_1797727542301_16）

上轮（task_1797723681432_8）因 **3600s 墙钟截断**停在「源码 + 两组钉子 + 报告主体已完成、§8 全量分片结果空缺」。
本单是**纯收尾**：源码与测试**一个字未改**（基线 `da09f248` 原样继承），只补验证与报告。

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797727609912_31/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797727609912_31
$ git log --oneline -1
da09f248 chore(stratix): WIP task_1797723681432_8
```

本单写范围：仅 `reports/**`（本文件 + `reports/weak-model/task_1797727609912_31.md`）。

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

### 7.1 上轮（task_1797723681432_8）已记录

| 命令 | 结果 |
|---|---|
| `npx tsc -p tsconfig.build-backend.json --noEmit` | 0 error |
| `npx eslint src/app/services/task-service.ts src/stratix-gateway/mcp/tools/task.ts` | 30 errors + 3 warnings，**与基线（HEAD 同文件）逐条一致**（全是存量 `import/order` + `@stratix-rts/task-engine` 路径解析，本单未新增） |
| `npx jest src/app/__tests__/rate-limit-breaker-window.test.ts` | 5/5 passed（反向验证：加回旧行后 3 条红） |
| `npx jest src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts` | 9/9 passed |
| 熔断相关 6 套件（rate-limit / rate-limit-persist / minimax-quota / kimi-quota / dsh-rate-limit / openclaw-rate-limit） | 175/175 passed |
| 全量 jest（3 shard 串行，`--maxWorkers=1 --shard=N/3`） | **上轮因墙钟截断未跑完 ⇒ 见 §8（本单 R2 补）** |

### 7.2 本轮（task_1797727609912_31，R2 收尾）实跑

| 命令 | 结果 |
|---|---|
| `npx jest src/app/__tests__/rate-limit-breaker-window.test.ts src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts` | **2 suites / 14 tests 全绿**（5 + 9） |
| `npx tsc -p tsconfig.build-backend.json --noEmit` | **0 error**（exit 0，零输出） |
| `npx jest --maxWorkers=1 --shard=1/3`（**字面命令**，宿主默认 node v24.22.1） | **1 套件红**：`src/stratix-gateway/mcp/__tests__/multi-instance-aggregate.test.ts` 报「Test suite failed to run / worker 被 SIGTERM 杀掉」—— 日志里是 `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory`（V8 堆打满 1019 MB 后 abort）⇒ **堆上限问题，不是回归**（与 `reports/ops/test-infra-20261219.md` §8.5 记的同一现象：机器默认堆上限跑全量时，红在哪个套件是随机的） |
| 同上，改用仓内标准全量跑法（`scripts/jest-full-logged.mjs`：worker 堆上限 4096 MB + 标准 5 条 `testPathIgnorePatterns`），node 23.11.1（仓库 `.nvmrc` 钉版） | **exit 0，0 失败**（逐 shard 数据见 §8） |
| `npm run build:backend`（本 worktree 首次构建后端产物，`dist/`、`packages/*/dist` 均 gitignored） | exit 0，18 s；`git status` 仍干净（tracked 文件零改动）。**补的是一条测试夹具的前置料**，不是改动源码（见 §8.2 R2） |

**关于那条红灯的口径**：本机 node 的默认堆上限只有 1120 MB（`v8.getHeapStatistics().heap_size_limit`），
而 `jest.config.js` 的 `workerIdleMemoryLimit = 2 GiB` 是在**跨套件回收**时判定 ——
堆上限（1120 MB）比回收阈值（2 GiB）先到 ⇒ worker 先被 V8 abort ⇒ jest 报成「套件跑不起来」。
仓内标准全量跑法把 worker 堆抬到 4096 MB（`scripts/lib/jest-child-env.ts`），
回收阈值先生效 ⇒ 假红消失。**这不是本单的回归，也不是源码缺陷。**

## 8. 全量 jest 分片结果

**跑法**（每 shard 前后打 `HEARTBEAT shard=N start/done`）：

```text
env PATH="/home/hotjp/.local/share/mise/installs/node/23.11.1/bin:$PATH" \
  bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh \
  env PATH="/home/hotjp/.local/share/mise/installs/node/23.11.1/bin:$PATH" \
  node scripts/jest-full-logged.mjs --log-file /tmp/r2-shard<N>-full.log --json /tmp/r2-shard<N>-summary.json \
    -- --maxWorkers=1 --shard=<N>/3
```

（`scripts/jest-full-logged.mjs` = 仓内标准全量跑法：worker 堆上限 4096 MB + 标准 5 条
`testPathIgnorePatterns`；`cpu-lock.sh` 串行化本机其它 agent 的重命令，避免 CPU 互相踩。）

### 8.1 逐 shard 实测（最终一轮：node 23.11.1 + 仓内标准全量跑法 + 后端产物已构建）

| shard | 墙钟（jest 自报） | Test Suites | Tests | Snapshots | 失败套件 | 失败用例 | 退出码 |
|---|---|---|---|---|---|---|---|
| 1/3 | 115.3 s | 326 passed + 1 skipped = 327 | 4666 passed + 8 skipped = 4674 | 0 | **0** | **0** | 0 |
| 2/3 | 125.8 s | 327 passed = 327 | 5167 passed + 4 skipped = 5171 | 0 | **0** | **0** | 0 |
| 3/3 | 194.2 s | 327 passed = 327 | 4978 passed + 8 skipped = 4986 | 1 passed | **0** | **0** | 0 |
| **合计** | **435.3 s** | **980 passed + 1 skipped = 981** | **14811 passed + 20 skipped = 14831** | 1 passed | **0** | **0** | **全 0** |

（每 shard 的套件总数由 jest 按哈希分配决定，三片合计覆盖全量；各 shard 数字不必相等。）

### 8.2 过程中出现过的两条红（**都不是本单的回归**，已定位并归零）

| # | 出现在 | 现象 | 定位 | 处置 |
|---|---|---|---|---|
| R1 | shard 1/3 首轮（**字面命令** `npx jest --maxWorkers=1 --shard=1/3`，宿主默认 node v24.22.1） | `multi-instance-aggregate.test.ts` 报「Test suite failed to run / worker 被 SIGTERM 杀掉」 | 日志里是 `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory` —— 本机 node 默认堆上限只有 **1120 MB**，比 `jest.config.js` 的 `workerIdleMemoryLimit = 2 GiB`（跨套件回收阈值）先到 ⇒ worker 先被 V8 abort（红在哪个套件随机） | 改走仓内标准全量跑法（worker 堆上限抬到 **4096 MB**）后全绿 ⇒ 与 `reports/ops/test-infra-20261219.md` §8.5 记的同一现象 |
| R2 | shard 2/3 首轮 | `task-engine-package-dir.test.ts` **2 条红**，报「缺 dist（先 npm run build）—— 集成夹具没有建起来」 | 该用例的 `beforeAll` 夹具要 `dist/stratix-gateway/index.js`；**本 worktree 是新克隆，没有后端构建产物**（`dist/` 下只有 `frontend`）⇒ 属**缺前置料**，与熔断改动无关 | 在本 worktree 跑 `npm run build:backend`（只落 gitignored 的 `dist/`、`packages/*/dist`，tracked 文件零改动，`git status` 仍干净）后重跑 ⇒ shard 2 全绿 |

R1 的重跑轮次（`/tmp/r2-shard1-full.log`，node 23.11.1、无后端产物）本已全绿（326 passed + 1 skipped / 4666 passed + 8 skipped / 0 失败）；
为了让三片处于**同一环境状态**，shard 1 又在补产物后复跑了一遍（表中数字即复跑轮）。

### 8.3 原始日志落点

- `/tmp/r2-shard1b-full.log`、`/tmp/r2-shard1b-summary.json`（shard 1/3 最终轮）
- `/tmp/r2-shard2b-full.log`、`/tmp/r2-shard2b-summary.json`（shard 2/3 最终轮）
- `/tmp/r2-shard3-full.log`、`/tmp/r2-shard3-summary.json`（shard 3/3）
- `/tmp/r2-shard1.log`（**字面命令**那一轮：node v24.22.1 + 默认堆上限 ⇒ R1 假红）
- `/tmp/r2-shard2-full.log`（shard 2 首轮 ⇒ R2 缺 dist）
- `/tmp/r2-build.log`（`npm run build:backend` 输出）

> 注：本仓 `.gitignore` 拦 `*.log`，故原始日志不进 git，路径在此留痕。

### 8.4 结论

**全量 jest 三片串行，0 失败套件、0 失败用例、退出码全 0** ⇒ 本单的源码改动（探针失败不再刷新 `cooldownUntil`；
派单拒绝时的快照单次读 + `retryAt`）**未引入任何回归**。

---
