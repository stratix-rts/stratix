# 交付报告 · task_247 · 429 熔断 Retry-After 与 half-open 严格单路修复

- **执行者**：拾薪（Claude Code worker · 弱模型工程托底验证）
- **真实模型**：**MiniMax-M3.1-Flash**（本次会话的实际 harness 模型，非 glm / 非 Claude Opus —— 按实记录，不美化）
- **分支**：`autopilot/task-247-rate-limit-followup`
- **基线 commit**：`1613f6b5`（= 已合并的 PR #82 `fix(cli): circuit-break Token Plan 429 with half-open recovery`）
- **worktree**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796516523644_6/worktree`
- **报告时间**：2026-12-06 08:23 CST（系统 `date` 读取）

---

## 0. 轮次与验收状态（如实记录）

| 项 | 事实 |
|---|---|
| 一次通过率 | **1/1** —— 本轮为 task_247 的**第 1 轮**；实现一次性落地，§3 的全部必过门禁**首次实跑即全绿**，无返修轮次 |
| 返修轮数 | **0** |
| 越界次数 | **0** —— `git status --porcelain` 最终只含 `src/app/services/task-service.ts`、`src/app/__tests__/cli-transport-rate-limit.test.ts`、`reports/weak-model/task-247.md` 三个路径（见 §4） |
| 人工介入 | **0** |
| 禁止动作 | 未 push、未开 PR、未 merge / rebase / amend、未重启或停止任何 Gateway / UI 服务、未写主检出、未写 `.long-run-agent/`、未改依赖与 lockfile |

> ⚠️ **本报告不预写父会话验收通过**：§3 的结果全部是本 worktree 的真实实跑输出；
> 是否验收通过由父会话终审判定。

---

## 1. 本单是什么

父会话对已合并 PR #82（task_246）的**终审差异修复**，只做两处小差异，
**不重构** adapter / runtime / 其它熔断逻辑：

| # | 差异 | 位置 |
|---|---|---|
| 1 | `retryAfterMs` **直接采用上游值**，仅受 `maxCooldownMs` 封顶（不再被本地退避擅自拉长） | `createRateLimitBreaker` / `settle` |
| 2 | half-open **未结算前严格单路**（删掉 stale 兜底与 `halfOpenAt`） | `createRateLimitBreaker` / `admit` |

术语沿用：`AgentKind`、`TransportEvent`、`rate_limited`、half-open、任务终态（done / rate_limited / failed）。

---

## 2. 实现（逐条对派单）

### 2.1 差异①：`retryAfterMs` 直接采用上游值

`src/app/services/task-service.ts` — `settle()` 的 `outcome === 'rate_limited'` 分支。

改前（擅自拉长：上游 250ms 被本地退避 1s 顶成 1s）：

```ts
const backoff = backoffFor(state.failures);
const cooldown =
  retryAfterMs === undefined
    ? backoff
    : Math.min(Math.max(retryAfterMs, backoff), maxCooldownMs);
```

改后（直接采用，仅受上限封顶）：

```ts
const cooldown =
  retryAfterMs === undefined
    ? backoffFor(state.failures)
    : Math.min(retryAfterMs, maxCooldownMs);
```

- 上游给了就**原样用**（上游说 250ms 就等 250ms —— 拉长只会多撞配额）；
- 没说（`undefined`）才走本地有界指数退避 `backoffFor(failures)`；
- 唯一上限仍是 `maxCooldownMs`（30min 缺省）。
- `state.failures += 1` 与 `state.generation += 1`（换代保护）**未动**。

### 2.2 差异②：half-open 未结算前严格单路

`src/app/services/task-service.ts` — `admit()` 的 `state.status === 'half_open'` 分支。

改前（stale 兜底）：`halfOpenAt` 记录试通起始时刻，一旦
`at - halfOpenAt >= maxCooldownMs` 就**回收名额**放第二路 —— 于是第二个**真实任务**
会和**仍在运行的试通**并发，两个进程一起撞上游配额。

改后（严格单路）：

```ts
if (state.status === 'half_open') {
  // **严格单路**：试通结算（done / rate_limited / failed）之前一律拒绝 ——
  //   不设超时回收兜底（兜底会让第二个真实任务与仍在运行的试通并发，
  //   两个进程一起撞上游配额）。既有任务的 timeout / abort / transport 收尾
  //   都会 settleOnce('failed')，不需要额外的自动重试。
  return {
    allowed: false,
    generation: state.generation,
    message: `「${kind}」正在试通（half-open），同 kind 的并发任务快速失败`,
    retryAfterMs: baseCooldownMs,
  };
}
```

连带删除（按派单要求「删除 stale 兜底及不再需要的 halfOpenAt」）：

- `RateLimitChannel.halfOpenAt` 字段与其注释；
- `stateFor()` 初始化里的 `halfOpenAt: null`；
- `open → half_open` 分支里的 `state.halfOpenAt = at`；
- `settle()` 三处 `state.halfOpenAt = null`（rate_limited / done / failed）。

**没有**发明额外恢复或自动重试：

- 试通进程若崩 / 超时 / 被 abort → 既有 `wrapWithRateLimitBreaker` 的 `finally`
  （`settleOnce('failed')`）照旧结算 ⇒ 通道退回 `open`（`cooldownUntil = now() + baseCooldownMs`），
  随后走正常的 `open → half_open` 流程；
- 失败任务**仍不自动重跑**（终态不改写、手动重派是 UI 动作）。

### 2.3 注释同步

`createRateLimitBreaker` 的口径注释同步更新（half-open 严格单路 + retryAfterMs 直接采纳），
避免注释与代码再次分叉。**未改任何其它熔断逻辑**（closed / open 拒入 / 换代保护 / done 清零退避 / 退避有界增长全部原样）。

---

## 3. 测试（真实输出）

### 3.1 新增 / 改写的用例（均在 `src/app/__tests__/cli-transport-rate-limit.test.ts`）

| 用例 | 覆盖 |
|---|---|
| `上游给的 retryAfterMs 比本地退避短：直接采纳（不许擅自拉长）`（**新增**） | `baseCooldownMs=1000` 时 `retryAfterMs=250` ⇒ `cooldownUntil = clock() + 250` |
| `上游给了 retryAfterMs：直接采纳它，且受上限封顶`（**改写标题**，覆盖保留） | 仍保留**大于本地退避**（3s > 1s ⇒ `clock()+3000`）与**超过上限**（999_999 ⇒ 封顶 `clock()+8000`）两类覆盖 |
| `half-open 未结算前严格单路：越过冷却上限也不放第二路`（**新增**） | 可控时钟 `advance(9_000)`（> `maxCooldownMs=8_000`）后，只要原试通未结算，另一路仍 `allowed=false` 且 `status` 仍 `half_open`；随后原试通 `failed` ⇒ `status='open'`、`cooldownUntil=clock()+1000`、冷却期内仍拒；`advance(1500)` 后又能单路试通（`half_open`） |
| `closed 通道：并发准入不变（都放行）`（**新增**） | 正常 closed 并发**不变** —— 两次 `admit` 都 `allowed=true`，`status='closed'` |

其余既有用例（换代保护 / 退避有界增长 / 不同 kind 独立 / task-service 接线三例）**未删未改**。

### 3.2 必过门禁（本 worktree 实跑，原始结果）

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npx jest src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/task-service.test.ts src/app/__tests__/cli-transport.test.ts --runInBand` | **3 suites / 124 tests 全过**，耗时 4.042 s ✓ |
| 2 | `npm run typecheck` | **exit 0** ✓ |
| 3 | `npm run typecheck:app` | **exit 0** ✓ |
| 4 | `npm run typecheck:tests` | **exit 0** ✓ |
| 5 | `npx eslint --max-warnings 0 src/app/services/task-service.ts` | **exit 0，0 error 0 warning** ✓ |
| 6 | `npx eslint --no-ignore --max-warnings 0 --parser-options '{"project":["tsconfig.test.json"]}' src/app/__tests__/cli-transport-rate-limit.test.ts` | **exit 0** ✓ |
| 7 | `git diff --check` | **exit 0**（无空白错误）✓ |

- `npm run typecheck*` 三条各自会先跑 `npm run build:task-engine`（test 侧 tsconfig 依赖 `packages/task-engine/dist`）——
  产物在 `dist/` 下，**未进入 git status**（已核实，见 §4）。
- **资源纪律**：jest 恒 `--runInBand`；jest → 三向 typecheck → eslint **全程串行**，
  全程**没有任何两个 CPU 密集任务并行**；lint 只跑改动文件，未全量 lint 整个仓。
- **未跑全量 Jest**（按派单：由父会话负责）。

---

## 4. 范围与最终 `git status`

改动文件（`git status --porcelain`，真实输出）：

```
 M src/app/__tests__/cli-transport-rate-limit.test.ts
 M src/app/services/task-service.ts
```

加上本报告 `reports/weak-model/task-247.md` —— 三个路径，**与派单允许的写范围完全一致**。

- `git diff --stat`：`task-service.ts` 与测试文件两个文件，**无新增文件、无删除文件**。
- 未改 adapter / runtime / `cli-transport/*` / UI / 持久化 / 依赖 / lockfile。
- 未改写 `reports/weak-model/task-246.md`（task_246 的报告一字未动）。
- 未写主检出、未写 `.long-run-agent/`。

---

## 5. 没有做的事（如实记录，不外推）

- **未跑全仓全量 Jest** —— 按派单由父会话复跑；本轮只跑派单列出的 3 个 suite。
- **未做真机 429 复现** —— 真机撞 Token Plan 配额上限无法安全制造；本轮是**纯逻辑层差异修复**，
  上游 `retryAfterMs` 的取值链路由 task_246 的 adapter 用例（`retry_after: 30` → 30_000 ms）保证，本轮**未动**。
- **未验证跨进程共享** —— 熔断器仍是每个 `createTaskService` 实例一条（task_246 既有口径，本单未扩范围）。
- **未验证「试通进程彻底卡死、永不结算」的极端场景** —— 按派单口径，卡死由既有
  timeout / abort / transport 收尾的 `settleOnce('failed')` 兜住；本单**不新增**任何自动恢复或自动重试。
- **未改 `docs/`、未改 rubric 文件**。

---

## 6. 遗留 / 提请父会话注意

1. **严格单路 ⇒ 名额不再自动回收**：若某次试通的 transport **既不 done 也不 failed**（理论上不可能 ——
   `wrapWithRateLimitBreaker` 的 `finally` 必结算），通道会停在 `half_open` 持续拒入。
   本单按派单口径**保留此语义**（不设回收兜底、不加自动重试）；线上由任务的 timeout / abort 兜底。
2. **`retryAfterMs` 现在不被本地退避顶底**：若上游给出一个**异常小**的值（如 0），
   冷却会非常短、可能马上再撞 429。这是「直接采用上游值」的必然结果，符合派单口径。
3. **半开语义已由「超时回收」改为「结算释放」**：本单的测试断言（`advance(maxCooldownMs 以上)` 仍拒）
   锁住了这个口径，将来若有人要恢复回收兜底，必须同步改这条断言并说明理由。
