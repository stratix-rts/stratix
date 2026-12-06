# task_248 — MiniMax 配额耗尽（5 小时滚动窗口）的分类与恢复感知（弱模型工程托底验证报告）

## 执行事实

- 任务：`task_248`：MiniMax Token Plan 配额耗尽（5 小时滚动窗口）的**分类**与**恢复感知**。
  - **R1（首轮）**：范围 = 纯函数层（分类 + 恢复时间解析）。**超时未交付**（见下）。
  - **R2**：范围 = **只完成 breaker 接线与测试**，不重做首轮。
  - **R3（本轮）**：范围 = **只修 half-open 普通失败后的分类残留**，不重做 adapter / 纯函数。
- 实际模型 / Harness：**MiniMax-M3.1-Flash**（Claude Code worker 会话，角色「执矩」）。
- 工作位置：worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796535040763_10/worktree`，
  分支 `autopilot/task-248-quota-window-r3`（**未 push、未开 PR、未 merge、未改主检出**）。
  R2 当时的 worktree 是 `..._7/worktree` / 分支 `autopilot/task-248-quota-window-r2`。
- 返修轮数：**R3 = 父带差异返修第 2 次**（R2 = 父带差异返修第 1 次）。
- **一次通过率 = 否**。三条理由都如实记在这里：
  1. **首轮超时未交付**：首轮 WIP `0a20fd6a73b8ecc058deeaef326f55af3e7263fe` 只写了
     `transport.ts` / `adapters/claude.ts` / `rate-limit-breaker.ts` 三个文件，
     在 **20 分钟 timeout** 时**没有改 `task-service.ts`（接线没做）、没有新增任何测试、没有写报告，
     **G2 从未运行** ⇒ 合同要求的「接线 + 测试 + 报告」三件里只做了第一件的**前半**（纯函数层）。
  2. **本轮首跑合同命令是红的**：第一次跑 `npx jest …cli-transport-rate-limit.test.ts…`
     直接 **suite failed to run**（不是断言红，是编译红）—— 首轮 `adapters/claude.ts` 留了一个类型错误
     （`collectTypeCodes` 的第三参写成 `| null`，调用点传的是 `| null | undefined` ⇒ TS2345）。
     同一个文件还有 `import/order` 错误与一个未使用类型（`RateLimitEvidence`）的告警 ——
     都是首轮遗留（G2 没跑过，所以没被发现）。本轮按合同「只做最小修正」处理，**没有重写 adapter**。
  3. **R3：父复核在 R2 交付物上查出分类残留** —— half-open 的非 429 `failed` 分支虽然已经
     用短 `baseCooldownMs` 冷却，但 `state.lastKind` 仍留着上一轮的 `quota_exhausted`，
     导致短冷却期内 `admit()` 对外发 `rateLimitKind='quota_exhausted'`（普通故障被误报成配额长窗口）。
     **父复核 head = `7b90e163b267044a1e4029755104307c34bc73b5`。**
- **写范围外改动文件数 = 0**。R2 动了 4 个文件（全部在授权范围内）：
  `src/app/services/task-service.ts`（接线）、`src/app/__tests__/cli-transport-rate-limit.test.ts`（测试）、
  `src/app/services/cli-transport/adapters/claude.ts`（首轮遗留的最小修正：类型 + import 顺序 + 未用类型）、
  `reports/weak-model/task-248.md`（本报告）。**未新增任何未授权文件**。
  R3（本轮）只动了 **2 个文件**：`src/app/services/task-service.ts`（分类残留的两处收口）、
  `src/app/__tests__/cli-transport-rate-limit.test.ts`（断言）、以及本报告 —— **未碰 adapter / 纯函数 / runtime**。
- 其余纪律项：
  - 未 push / 未开 PR / 未 merge / 未 rebase / 未 amend；未改主检出；
  - **未调用真实 MiniMax 耗尽额度**，也未跑真实 claude CLI 去撞限流（只跑假进程夹具）；
  - 未改 runtime / UI / eval loop（`runtime.ts` 本轮**一个字节没动**）；
  - 未改 `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T05:28:18Z`（R2）、
  `2026-12-06T05:31:56Z`（R3）。

## 首轮沿用与本轮新增（边界）

首轮已写、本轮**沿用不扩字段、不搜资料、不重写**的部分：

- `src/app/services/cli-transport/transport.ts`：`RateLimitKind`（`transient` / `quota_exhausted`）、
  error 事件上的可选 `rateLimitKind` / `resetAt`。
- `src/app/services/cli-transport/adapters/claude.ts`：Token Plan / 2056 / 结构化 quota 的分类，
  以及上游恢复字段（`reset_at` 等候选字段名）的提取。
- `src/app/services/cli-transport/rate-limit-breaker.ts`：纯函数
  `classifyRateLimitKind` / `resolveQuotaRecovery`、5h 默认与 24h 上限。

本轮新增（首轮缺的三件里的后两件 + 接线的后半）：

- `task-service.ts` 的**熔断器接线**（首轮完全没碰）；
- `cli-transport-rate-limit.test.ts` 的**真实覆盖**（首轮一条测试都没加）；
- 本报告。

## 做了什么（实现口径）

### 1. 熔断器接线（`src/app/services/task-service.ts`）

**向后兼容的调用形状**：`settle(kind, generation, outcome, retryAfterMs?)` **逐字保留**，
新增一个**可选末参** `rateLimit?: RateLimitSettleInfo`（携带 `rateLimitKind` / `resetAt`）。
不传末参 ⇒ 按普通限流结算 ⇒ **首轮之前的所有调用点行为不变**（有专门一条用例钉住）。

**transport → breaker 的字段是真的传下去了**（不是只存在 adapter 里）：
`wrapWithRateLimitBreaker` 收到 `error{code:'rate_limited'}` 时，把
`event.rateLimitKind` / `event.resetAt` / `event.retryAfterMs` 一起交给熔断器结算。

**配额耗尽（`quota_exhausted`）走长窗口**：

- 冷却时长由首轮的纯函数 `resolveQuotaRecovery` 决定，优先级
  **`resetAt` > `retryAfterMs` > 配置（`quotaCooldownMs`） > 默认窗口**；
- **不受**普通限流的 30min `maxCooldownMs` 截断（那是两套独立的上限），
  但受配额自己的 **24h 上限**（`quotaMaxCooldownMs`）封顶 ⇒ **有界**；
- 默认窗口 = **5 小时**（owner 事实：MiniMax Token Plan 是 5 小时滚动窗口）。
  ⚠️ 某次事故的具体恢复时刻**没有**写进任何常量或注释 —— 默认值是**窗口**，不是**时刻**；
- 连续耗尽按倍数（缺省 ×2）增长，但被 24h 上限封顶（数据不许无限增长）。

**普通限流（`transient`）语义一字未改**：短退避 + 直接采纳上游 `Retry-After`，
仍受普通 `maxCooldownMs` 封顶；不传分类的旧调用形状走的就是这条路。

**两条计数分开**：`failures`（普通 429 退避档位）与 `quotaFailures`（配额耗尽档位）
各记各的 —— 混在一个计数器里会让「撞了 3 次普通 429」把配额档位也抬上去（把通道封得更久）。
成功（`done`）后**两条计数都清零**。

**half-open 的非 429 失败（CLI 崩了 / 超时 / 被取消）仍按既有短冷却结算**，
不许拿配额窗口（几小时）去盖一次普通失败 —— 这条有专门一条用例钉住。

**快速失败事件带分类**：熔断期内快速失败的那条 `error{code:'rate_limited'}` 现在也带
`rateLimitKind`（配额 / 普通），上层展示与审计能分清「等几小时」和「等几十秒」。

### 2. 测试（`src/app/__tests__/cli-transport-rate-limit.test.ts`）

本轮新增 **4 个 describe / 26 条用例**，全部用**可控时钟**（不真睡）、全部不碰真实模型：

- **分类（adapter 层）**：事故 JSONL「429 已达到 Token Plan 用量上限」→ `quota_exhausted`；
  厂商码 **2056** → `quota_exhausted`（哪怕状态码不是 429）；结构化 `quota_exhausted` 类型码 →
  `quota_exhausted`；**普通 429** → `transient`；**套件名里提 quota**（`429 quota suites`）→
  `transient`；**无关正文提 quota** → 根本不是限流（照旧是普通 message）；上游给了 `resetAt` →
  带上（没给就没有这个字段，不编造）。
- **恢复时间优先级（纯函数层）**：`resetAt` > `retryAfterMs` > 配置 > 默认；
  默认 = 5h 且断言它**不是**某个事故时刻；连续耗尽按倍数增长但被 24h 封顶；
  `resetAt` 已过期 ⇒ 当作未知（落到下一优先级）。
- **熔断器层**：`quota_exhausted` 的冷却**不被**普通 `maxCooldownMs` 截断（夹具里普通上限故意压到 8s）；
  受 24h 上限封顶；`transient` 语义不变；旧调用形状不变；`done` 后两条计数都清零；
  half-open 的非 429 失败 ⇒ 短冷却。
- **task-service 接线层（真实字段传递，不是游离纯函数）**：
  - transport 的 `rateLimitKind` + `resetAt` **真的被采用** —— resetAt 前 9 分钟仍快速失败（**零 spawn**），
    过 resetAt 才 half-open 放行。（若 `resetAt` 没被采用，默认窗口是 5h，此刻仍应被拒 ⇒ 这条断言专治「字段只存在 adapter 里」。）
  - transport 的 `retryAfterMs` 同样真的被采用；
  - 上游没给恢复信息 ⇒ 默认 5h 窗口：**窗口内零 spawn**，到期**只放一路**；
  - 连续耗尽 ⇒ 窗口 5h → 10h（**有界**，不是无限，也不是回到 5h）；
  - half-open 试通若是**非 429** 的失败 ⇒ 短冷却（与配额窗口**分离**）；
  - 普通 429（transient）仍只封几十秒 —— 配额口径**没有污染**既有短退避。
- 首轮（task_246）的**全部既有 429 断言原样保留**（11 个 adapter 分类用例 + 2 个 runtime 用例 +
  11 个熔断器状态机用例 + 3 个 task-service 用例 = 27 条），一条没删、没改口径。

### 3. 首轮遗留的最小修正（`src/app/services/cli-transport/adapters/claude.ts`）

只有 3 处、**不碰任何行为**：

1. `collectTypeCodes` 第三参 `| null` → `| null | undefined`（调用点传的就是 `undefined` 可能性 ⇒ TS2345）；
2. import 顺序：`../rate-limit-breaker` 排到 `../transport` 之前（`import/order`）；
3. 删掉未使用的类型导入 `RateLimitEvidence`（`no-unused-vars` 告警）。

### 4. R3：half-open 普通失败后的**分类残留**修复（`src/app/services/task-service.ts`）

父复核在 R2 交付物上查出的问题（head `7b90e163`）：half-open 的非 429 `failed` 分支
**冷却时长**已经是对的（短 `baseCooldownMs`），但 **`state.lastKind` 仍留着上一轮的
`quota_exhausted`** ⇒ 短冷却期内 `admit()` 对外发的 `rateLimitKind` 仍是 `quota_exhausted`
⇒ 一次普通故障（CLI 崩了）在审计/展示层被误报成「配额耗尽，等几小时」。

本轮只做两处收口（**不动状态机、计数、退避档位、恢复优先级**）：

1. **非 429 `failed` 进入短冷却时 ⇒ `state.lastKind = 'transient'`**
   —— 当前这一轮冷却既然是普通故障引起的，对外分类就必须是 transient；
2. **`done` 关闭通道时 ⇒ `state.lastKind = undefined`**
   —— 通道都恢复正常了，不该再挂着历史的 `quota_exhausted`（否则后续快速失败继续被误报）。

`failures` / `quotaFailures` 两条计数、`cooldownUntil`、退避倍数与优先级**全部未改**
（本轮**不是**清 `quotaFailures`，因为合同明确「不改其它状态/计数」）。

### 5. R3 测试（`src/app/__tests__/cli-transport-rate-limit.test.ts`）

- **扩写既有 half-open 非 429 用例**（旧断言一条没删）：短冷却期的 `stateOf(...).lastKind`
  必须是 `transient`；再实际调一次 `admit()` ⇒ `allowed=false`、`rateLimitKind='transient'`、
  `retryAfterMs` 仍是 base 冷却剩余（1s，不是 5h）。
- **新增一条**：`done` 关闭通道后 `stateOf(...).lastKind` 为 `undefined`。
- **负向验证（先红后绿，真实执行过）**：把 `task-service.ts` 还原到父复核 head 的版本后跑这两条，
  两条**都红**（`Expected: "transient" / Received: "quota_exhausted"`；
  `expect(received).toBeUndefined() / Received: "quota_exhausted"`），再打上修复转绿。

## 改动文件
首轮（WIP commit `0a20fd6a`，3 个文件，**交付缺件**：无接线 / 无测试 / 无报告）：

- `src/app/services/cli-transport/transport.ts` —— `RateLimitKind` + error 的可选 `rateLimitKind` / `resetAt`。
- `src/app/services/cli-transport/adapters/claude.ts` —— 分类与恢复字段提取。
- `src/app/services/cli-transport/rate-limit-breaker.ts` —— 分类与恢复时间的纯函数（5h 默认 / 24h 上限）。

本轮 R2（4 个文件，全部在授权范围内）：

- `src/app/services/task-service.ts` —— 熔断器接线：`settle` 可选末参、配额长窗口、
  两条计数分开、done 双清零、transport 字段下传、快速失败事件带分类。
- `src/app/__tests__/cli-transport-rate-limit.test.ts` —— 新增 4 组 / 26 条用例（含真实字段传递）。
- `src/app/services/cli-transport/adapters/claude.ts` —— 首轮遗留的最小修正（类型 + import 顺序 + 未用类型）。
- `reports/weak-model/task-248.md` —— 本报告。

本轮 R3（2 个源/测试文件 + 本报告，全部在授权范围内）：

- `src/app/services/task-service.ts` —— **只改分类残留两处**：half-open 非 429 `failed` ⇒
  `lastKind='transient'`；`done` 关闭通道 ⇒ `lastKind=undefined`（状态机/计数/优先级未动）。
- `src/app/__tests__/cli-transport-rate-limit.test.ts` —— 扩写 half-open 非 429 用例的
  `admit()` 断言 + 新增一条 `done` 清 `lastKind` 用例（旧断言一条没删）。
- `reports/weak-model/task-248.md` —— 本报告追加 R3 一节（**R1 timeout / R2 首跑编译红历史保留**）。

## 验证（真实命令与真实输出）

R2 本轮实跑（命令与输出均为真实执行结果）：

```
# 合同验收命令
npx jest src/app/__tests__/cli-transport-rate-limit.test.ts \
  src/app/__tests__/task-service.test.ts src/app/__tests__/task-stop-real-process.test.ts --runInBand
→ Test Suites: 3 passed, 3 total / Tests: 148 passed, 148 total

npm run typecheck       → rc=0（无错误输出）
npm run typecheck:app   → rc=0（无错误输出）
npm run typecheck:tests → rc=0（无错误输出）

npx eslint src/app/services/cli-transport/transport.ts \
  src/app/services/cli-transport/adapters/claude.ts \
  src/app/services/cli-transport/runtime.ts \
  src/app/services/cli-transport/rate-limit-breaker.ts \
  src/app/services/task-service.ts
→ rc=0（无 error / 无 warning）

git diff --check → rc=0（无空白问题）
```

额外回归（不在合同清单内，为确认没打破既有行为）：

```
npx jest src/app --runInBand
→ Test Suites: 142 passed, 142 total / Tests: 1555 passed, 1555 total
```

首跑失败留档（真实）：第一次跑合同命令时
`src/app/__tests__/cli-transport-rate-limit.test.ts` **suite failed to run**，
报 `src/app/services/cli-transport/adapters/claude.ts:228 TS2345`
（`collectTypeCodes` 的 `messageError` 参型不匹配）—— 首轮遗留，本轮最小修正后通过。
同一次运行里 `eslint` 另报 `import/order` 1 error + `no-unused-vars` 1 warning（同文件）。

### R3 本轮实跑（命令与输出均为真实执行结果）

```
# 合同验收命令
npx jest src/app/__tests__/cli-transport-rate-limit.test.ts \
  src/app/__tests__/task-service.test.ts src/app/__tests__/task-stop-real-process.test.ts --runInBand
→ Test Suites: 3 passed, 3 total / Tests: 149 passed, 149 total

npm run typecheck && npm run typecheck:app && npm run typecheck:tests → rc=0（无错误输出）

npx eslint src/app/services/cli-transport/transport.ts \
  src/app/services/cli-transport/adapters/claude.ts \
  src/app/services/cli-transport/runtime.ts \
  src/app/services/cli-transport/rate-limit-breaker.ts \
  src/app/services/task-service.ts
→ rc=0（无 error / 无 warning）

git diff --check → rc=0（无空白问题）
```

R3 负向验证（**先红后绿**，真实执行）：把 `src/app/services/task-service.ts` 还原到父复核 head
`7b90e163` 的版本，只跑新增/扩写的两条断言 ——

```
npx jest …cli-transport-rate-limit.test.ts --runInBand -t "非 429"
→ ✕ half-open 的非 429 失败（failed / 超时 / 取消）→ 短冷却，不是配额窗口
    Expected: "transient" / Received: "quota_exhausted"

npx jest …cli-transport-rate-limit.test.ts --runInBand -t "清空 lastKind"
→ ✕ done 关闭通道后清空 lastKind（不保留历史分类）
    expect(received).toBeUndefined() / Received: "quota_exhausted"
```

打上 R3 修复后同两条转绿（上表 149 passed / 3 suites passed 即含这两条）。

额外回归（不在合同清单内，为确认没打破既有行为；R3 实跑）：

```
npx jest src/app --runInBand
→ Test Suites: 142 passed, 142 total / Tests: 1556 passed, 1556 total
```

## 未验证项 / 已知限制（如实记）

- **未跑真机限流**：没有调用真实 MiniMax 也没有让真实 claude CLI 去撞限流
  （合同明确禁止耗尽真实额度）⇒ `2056` 的**字段位置**（`error.code` / `status` / `base_resp.status_code` …）
  与 `reset_at` 一类恢复字段名，属**首轮给定的候选集合**，**未经真机实证**。
  解析不到 ⇒ 当作「没有恢复时间」走保守默认窗口，**绝不编造**精确 resetAt。
- **「5 小时滚动窗口」是合同给定的 owner 事实**，本轮**未**从厂商文档二次核对；
  代码里它只以**窗口长度**出现，不以任何事故时刻出现。
- **未验证 UI 展示**：本轮没改 UI，快速失败事件新增的 `rateLimitKind` 字段**当前没有 UI 消费方**。
- **未验证跨进程 / 重启后的熔断状态**：熔断器状态在**进程内**（与 task-service 生命周期同寿），
  重启后冷却窗口会丢（本单的既有设计，task_246 起就是这样，本轮未扩）。
- **未跑全仓库 lint**（按 CLAUDE.md 的硬件保护：只 lint 合同列出的文件，不做全量 lint）。
- **未跑 electron 端到端 / 真实 CLI**；`src/app` 之外的套件本轮未跑
  （本轮改动只落在 `src/app` + 本报告，app 层 142 suites / **1556** tests 全绿已覆盖）。
- **half-open 的非 429 失败用短冷却**（base 1s，缺省 60s）—— 这是合同明确要求的口径。
  代价如实记：配额窗口到期后的试通若因**普通故障**失败，通道会很快重新放行，
  可能在额度仍未恢复时再撞一次；下一次撞到配额时配额计数会继续累加 ⇒ 窗口继续变长（有界）。
  这是「非 429 失败不占配额窗口」这条口径的必然取舍。

## 复核指引（副驾可自查的点）

1. `src/app/services/task-service.ts` 搜 `resolveQuotaRecovery`：确认配额结算**只**走它，
   且传的 `maxCooldownMs` 是**配额上限**（24h）而不是普通的 `maxCooldownMs`（30min）。
2. 同文件搜 `rateLimitKind`：确认 transport 的 `event.rateLimitKind` / `event.resetAt` /
   `event.retryAfterMs` **真的**进了 `breaker.settle`（不是只在 adapter 里存在）。
3. 同文件搜 `quotaFailures`：确认与 `failures` **分开记**，且 `done` 分支**两者都清零**；
   half-open 的 `failed` 分支仍用 `baseCooldownMs`（短冷却，不是 5h）。
4. 同文件搜 `settle(`：确认旧的 4 参调用形状**逐字兼容**（不传末参 ⇒ 普通限流）。
5. `src/app/__tests__/cli-transport-rate-limit.test.ts`：确认「transport → task-service 的字段传递」
   那几条**不是**只测游离纯函数 —— 它们断言的是 **spawn 次数**（窗口内零 spawn）与任务终态。
6. `src/app/services/cli-transport/adapters/claude.ts`：确认本轮只改了 3 处（类型 / import 顺序 / 未用类型），
   **分类逻辑一字未动**。
7. 重跑合同验收命令（R2 当时预期 3 suites / 148 tests passed；**R3 后应为 149**）与
   `npx jest src/app --runInBand`（R2 当时 142 suites / 1555 tests；**R3 后应为 1556**）。
8. 核对写范围：本轮只应改 `src/app/services/task-service.ts`、
   `src/app/__tests__/cli-transport-rate-limit.test.ts`、
   `src/app/services/cli-transport/adapters/claude.ts`、`reports/weak-model/task-248.md` ——
   加上首轮那 3 个已授权文件，不应有第 5 个。

### R3 专项自查点（本轮新增）

9. `src/app/services/task-service.ts` 的 `settle`：**half-open 的 `failed` 分支**必须
   `state.lastKind = 'transient'`（本轮修复点）；**`done` 分支**必须 `state.lastKind = undefined`。
   确认这两处之外，`failures` / `quotaFailures` / `cooldownUntil` / 退避档位**一个字没动**。
10. 同文件搜 `lastKind`：确认 `admit()` 的两个拒绝分支（`open` 冷却期 / `half_open` 并发）
    仍是**读** `state.lastKind` 发 `rateLimitKind` —— 分类的正确性靠**写**的那两处收口，
    不要在 `admit()` 里另加分支（那会变成两处真相）。
11. `src/app/__tests__/cli-transport-rate-limit.test.ts`：确认 half-open 非 429 那条用例
    **旧断言仍在**（`status='open'`、`cooldownUntil=clock()+1_000`），且新断言里有
    **真实的 `admit()` 调用**（`rateLimitKind='transient'`、`retryAfterMs` = base 剩余）；
    以及新增的 `done` 清 `lastKind` 那条。
12. 复核写范围：R3 只应改 `src/app/services/task-service.ts`、
    `src/app/__tests__/cli-transport-rate-limit.test.ts`、`reports/weak-model/task-248.md` ——
    **adapter / 纯函数 / runtime 一律不该动**。
13. 重跑合同验收命令（预期 3 suites / **149** tests passed —— 比 R2 多 1 条，因为新增了一条用例）。
