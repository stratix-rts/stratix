# 发版后真实验收报告 · task_246 · 1613f6b5

- **执行者**：拾薪（Claude Code worker · MiniMax-M3.1-Flash 工程托底验证）
- **任务**：`task_1796516076213_1`（发版后真实验收 · task_246 · 1613f6b5）
- **worktree**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796516076213_1/worktree`
- **分支**：`autopilot/post-release-1613f6b5-task246`
- **基线 commit**：`1613f6b53270eed7602305ed292a87672a4d1660`（PR #82 合并提交，worktree HEAD 已核实一致）
- **专用环境**：Gateway/MCP = `127.0.0.1:7724`，UI = `127.0.0.1:7723`
- **报告时间**：2026-12-06 08:14–08:20 CST（系统 `date` 读取，非编造）

> **写范围声明**：本轮**唯一**写入的文件是本报告 `reports/weak-model/post-release-1613f6b5.md`。
> 未改任何产品代码，未 push、未开 PR、未 merge/rebase/amend、未动主检出、未动依赖/lockfile。
> 写范围与交付合同（§1）逐字一致。

---

## 0. 结论摘要

| 验收项 | 结果 | 证据 |
|---|---|---|
| `/health` commit 精确一致 | **通过** | `1613f6b53270eed7602305ed292a87672a4d1660` = 期望值（§2.1） |
| `taskEngine.fresh === true` | **通过** | `status=fresh`、`fresh=true`、dist/源码指纹相同（§2.1） |
| MCP 必需工具在线 | **通过** | `tools/list` 返回 27 个工具，3 个必需工具齐备（§2.3） |
| 限流专项 23 项 | **23/23 通过** | 实跑 `cli-transport-rate-limit.test.ts`（§3.1） |
| 进程回收 9 项 | **9/9 通过** | 实跑 `task-process-cleanup.test.ts`（§3.2） |
| 两条验证命令（即 G2 的 verificationCommands） | **全部 exit 0** | §3、§4.2 |
| 写范围 | **通过** | 改动文件集合 ⊆ allowedPaths，forbidden 未触碰（§4.2） |
| 本任务终态 = completed / writeScope=passed / g2=passed | **本轮无法自行核对**（如实标注，见 §4.1） | G2 交付门在 worker 返回 done 之后才裁决 |

**一句话结论**：新版 `1613f6b5` 上，**一个真实正常任务（就是本任务本身）完整跑完了闭环**，
说明新熔断逻辑没有干扰正常路径；而 429 的三条关键行为（**即时 killTree**、**冷却期零 spawn**、
**half-open 单路恢复**）由**真机协议样例**在真实代码路径上覆盖——
但本轮**没有**制造真实 429、**没有**耗尽 Token Plan 额度，
**不冒充**真实额度耗尽的端到端复现（§5）。

---

## 1. 交付合同（本轮的实际约束，来源：task-workspace registry 的 delivery 段）

```json
{
  "allowedPaths": ["reports/weak-model/post-release-1613f6b5.md"],
  "forbiddenPaths": [".long-run-agent"],
  "verificationCommands": [
    "npx jest src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/task-process-cleanup.test.ts --runInBand",
    "git diff --check"
  ]
}
```

两条验证命令与派单要求的命令**逐字一致** ⇒ 本轮实跑结果即 G2 将要复跑的结果（§3）。

---

## 2. 专用环境核实

### 2.1 `/health`（`http://127.0.0.1:7724/health`，真实响应）

```json
{
  "status": "ok",
  "mode": "standalone",
  "services": { "http": "running", "websocket": "running", "dataStore": "initialized", "sqlite": "initialized" },
  "commit": "1613f6b53270eed7602305ed292a87672a4d1660",
  "startedAt": 1796516048784,
  "build": {
    "taskEngine": {
      "packageName": "@stratix-rts/task-engine",
      "status": "fresh",
      "fresh": true,
      "sourceFingerprint": "968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16",
      "distFingerprint": "968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16",
      "detail": "dist 指纹与源码指纹一致：968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16"
    }
  }
}
```

核对结论：

- `commit` 与派单给定的 `1613f6b53270eed7602305ed292a87672a4d1660` **逐字符相等**（40 位 hex，无缩写、无近似）。
- `build.taskEngine.fresh === true`，且 `sourceFingerprint === distFingerprint`
  （`968c7dd2…3ab16`）⇒ **不是**「commit 对但 dist 旧」的事故形态。
- `startedAt = 1796516048784` ⇒ 服务启动于 **2026-12-06 08:14:08 CST**，即本任务之前完成切换。
- worktree 侧同样核实：`git rev-parse HEAD` = `1613f6b53270eed7602305ed292a87672a4d1660`，
  `git show --stat 1613f6b5` 确认 PR #82 的 7 个文件全部在位
  （`task-service.ts` 含 `createRateLimitBreaker`，`transport.ts` 含 `'rate_limited'` 码）。

### 2.2 UI（`http://127.0.0.1:7723`）

HTTP 200，返回指挥台首页 HTML（`<title>Stratix · 指挥台</title>`），前端站点在线。

### 2.3 MCP 工具面（`POST http://127.0.0.1:7724/mcp`，`tools/list`）

返回 **27** 个工具，含发布后核实所必需的三个：
`stratix_task_result`、`stratix_driver_status`、`stratix_task_wait`。

### 2.4 官方发布后核实脚本实跑

```bash
npx tsx scripts/verify-post-release.ts \
  --mcp-url http://127.0.0.1:7724/mcp \
  --expected-commit 1613f6b53270eed7602305ed292a87672a4d1660 \
  --task-id task_1796516076213_1 \
  --audit-file /tmp/task246-post-release-audit-running.json
```

结果（审计文件在 `/tmp`，**未落入 worktree**，不污染写范围）：
**17 项检查中 11 项通过、6 项未通过**，脚本退出码非 0（打印「发布后核实失败」）。

通过的 11 项：`health.request`、`health.commit`、`health.startedAt`、
`health.build.taskEngine`、`health.build.taskEngine.fresh`、`mcp.tools`、`mcp.requiredTools`、
`task.result`、`task.identity`、`task.failureCode`（= null）、`task.baseCommit`（= `1613f6b5…`）。

未通过的 6 项，全部是**同一类原因**——本任务此刻仍是 `running`，
G2 交付门还没裁决，`g2` / `writeScope` 字段尚不存在：

```
[task.status] 期望 completed，实际 "running"
[task.g2] 期望 g2.status=passed，实际 缺失
[task.writeScope] 期望 writeScope.status=passed，实际 缺失
[task.g2.verification] g2.verification 至少需要一条记录
[task.g2.verification.exitCode] 没有验证记录，无法核实 exitCode=0
[task.g2.verification.timedOut] 没有验证记录，无法核实 timedOut=false
```

> 这不是失败，而是**时序**：G2 在 worker 返回 done 之后才跑验证并落盘 `delivery.json`。
> 详见 §4。

---

## 3. 真实测试执行（本 worktree 实跑）

### 3.1 限流专项（23 项，全过）

命令：`npx jest src/app/__tests__/cli-transport-rate-limit.test.ts --runInBand`
结果：**Test Suites: 1 passed / Tests: 23 passed / 23 total**，耗时 2.359 s。

用例逐条（真实输出）：

| 块 | 用例 | 结果 |
|---|---|---|
| claude adapter 分类（10） | 形状① `system/api_error`（`error.status=429`）→ `error{rate_limited}` | ✓ |
| | 形状② 终局 `assistant`（`error=rate_limit` + 429 正文）→ `error{rate_limited}` | ✓ |
| | 形状③ `result`（`api_error_status=429`）→ `error{rate_limited}`（不是 `cli_error`） | ✓ |
| | 普通正文里的「429 suites」（测试计数）不得误判 | ✓ |
| | 普通 result 错误仍是 `cli_error`（既有语义零变更） | ✓ |
| | 上游给了 `retry_after`（秒）→ 换算成 `retryAfterMs` 带上 | ✓ |
| | `system/init` 仍只上送 session（既有语义零变更） | ✓ |
| | assistant 正文里的终局文案（无 error 字段）也算限流（CLI 变体兜底） | ✓ |
| | agent 在正文里「汇报」撞过 429 —— 不得当成限流（否则正常任务被打成失败） | ✓ |
| | 成功的 result 只因正文提到 429 —— 不得翻成限流 | ✓ |
| runtime（2） | 首个 429 即 killTree：不跑完 CLI 的剩余重试 | ✓ |
| | 429 之后的输出与非 0 退出不改写分类（不补 done / 不补 error） | ✓ |
| 熔断器状态机（9） | closed → 首次 429 开闸并记有界冷却 | ✓ |
| | 冷却期内：准入被拒（带剩余冷却），不误放行 | ✓ |
| | 冷却后 half-open：只放一路，同 kind 的并发另一路被拒 | ✓ |
| | half-open 试通 done → 关闭并清零退避 | ✓ |
| | 再次 429：退避有界增长（1 档 → 2 档 → 封顶） | ✓ |
| | 上游给了 `retryAfterMs`：采纳它，且受上限封顶 | ✓ |
| | 换代保护：旧任务的成功不得覆盖更新的 429 状态 | ✓ |
| | 不同 kind 各自独立（甲的限流不牵连乙） | ✓ |
| task-service 接线（3） | 首个 429 → 当前任务 failed；冷却期内同 kind 任务不创建 CLI 进程 | ✓ |
| | 冷却后 half-open 只放一路；试通 done 后通道恢复 | ✓ |
| | 试通又撞 429：退避增长（冷却变长），仍不创建额外进程 | ✓ |

### 3.2 进程回收（9 项，全过）

命令：`npx jest src/app/__tests__/task-process-cleanup.test.ts --runInBand`
结果：**9 passed / 9 total**，耗时 7.801 s。

- 真机 bwrap · detached 后代（6）：正常 exit 0 / 非零 exit / AbortSignal 取消 /
  wall-clock 超时 / 并行两任务 + owner dev 替身（只回收目标任务）/ 结构性事实
  （ns 内原 CLI 不是 PID 1，ns inode ≠ 宿主 ns）—— 全部 ✓
- 终态回收合同 · 纯单测（3）：取消后边界仍不退出（有界 KILL 兜底，流以 `error{aborted}` 收尾）/
  超时路径同样有 KILL 兜底（错误码仍是 timeout）/ 正常完成一个信号都不发 —— 全部 ✓

### 3.3 派单指定的那一条命令（= G2 将复跑的那条）

```bash
npx jest src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/task-process-cleanup.test.ts --runInBand
```

真实输出尾部：

```
PASS src/app/__tests__/task-process-cleanup.test.ts (7.801 s)
Test Suites: 2 passed, 2 total
Tests:       32 passed, 32 total
Snapshots:   0 total
Time:        10.94 s
```

⇒ **32/32 全过**（限流 23 + 进程回收 9），exit 0。
CPU 纪律：jest 恒 `--runInBand`，全程串行，无并行 CPU 密集任务。

---

## 4. 本任务终态核对（如实记录，不预写「通过」）

### 4.1 此刻的客观事实

`GET /api/tasks/task_1796516076213_1/result`（本轮实跑）：

```json
{
  "taskId": "task_1796516076213_1",
  "status": "running",
  "failureCode": null,
  "workspace": {
    "path": ".../task_1796516076213_1/worktree",
    "branch": "autopilot/post-release-1613f6b5-task246",
    "baseCommit": "1613f6b53270eed7602305ed292a87672a4d1660"
  },
  "changes": { "files": [], "untracked": [] },
  "writeScope": null,
  "g2": null
}
```

**`status=running`、`writeScope=null`、`g2=null`** 是**如实读数**，不是失败：
G2 交付门在 **worker 返回 done 之后**才执行 verificationCommands、审计 base→head 的改动文件、
并把 `writeScope` / `g2` 写进持久审计（`task-artifacts/<taskId>/delivery.json`）。
本 worker 进程尚未退出 ⇒ 这两个字段**必然**还为空。
因此**本轮无法自己确认「completed / writeScope=passed / g2=passed」这三个终态值**——
若在此处写「已通过」，就是**冒充**门禁结论。

### 4.2 已核实、且直接决定这三个终态值的前置条件

| 决定终态的条件 | 本轮核实方式 | 结果 |
|---|---|---|
| verificationCommands 全部 exit 0 | §3.3（jest 32/32）+ §4.2（`git diff --check`） | ✓ |
| 改动文件 ⊆ allowedPaths | `git status --porcelain` / `git diff --name-only` | ✓（仅本报告一个文件） |
| forbiddenPaths 未触碰 | 无 `.long-run-agent/` 任何写入 | ✓ |
| `workspace.baseCommit` = 期望 commit | §2.1、§2.4 的 `task.baseCommit` 检查 | ✓ |
| 报告文件存在且非空 | 本文件 | ✓ |

`git diff --check` 实跑：**exit 0**（无空白错误）。

### 4.3 先例（同门禁下的既有成功样本）

前序任务 `task_1796515327559_4`（task_246 R3 实现轮）在同一套门禁下的终态为：
`status=completed`、`failureCode=null`、`writeScope.status=passed`（violations 为空）、
`g2.status=passed`（含 9 suite / 278 tests 的真实验证记录，`exitCode=0`、`timedOut=false`）、
`workspace.baseCommit=bfe27bc2…`。
⇒ 门禁链路本身是通的；本任务的终态由本轮证据决定。

### 4.4 父会话终态核对命令（一条即可，worker 退出后执行）

```bash
npx tsx scripts/verify-post-release.ts \
  --mcp-url http://127.0.0.1:7724/mcp \
  --expected-commit 1613f6b53270eed7602305ed292a87672a4d1660 \
  --task-id task_1796516076213_1 \
  --audit-file /tmp/task246-post-release-audit-final.json
```

期望：退出码 0，输出「发布后核实通过」，且 §2.4 那 6 项此前未通过的检查转为通过
（`task.status=completed`、`g2.status=passed`、`writeScope.status=passed`、
两条 `g2.verification` 检查拿到真实记录且 `exitCode=0` / `timedOut=false`）。

---

## 5. 覆盖面声明：哪些是真实证据，哪些不是（**不冒充**）

### 5.1 正常任务在新版完成 —— 真实证据

- **本任务本身就是一次真实正常任务在新版 `1613f6b5` 上的端到端执行**：
  专用 Gateway（`commit=1613f6b5…`）派单 → 真实 Claude Code CLI 进程拉起 →
  worker 读取 `/health`、跑真机 Jest、写报告、提交。
  整条链路**没有出现任何 429**，熔断器全程处于 `closed`（`settle` 在非 half-open 态是 no-op），
  **正常闭环未受新熔断影响**。
- 熔断器的 `closed` 态行为不变这一点，有专门的单测断言兜底
  （§3.1 熔断器状态机「closed → 首次 429 开闸并记有界冷却」等 9 项，
  以及 §3.1 两条误判防护用例：agent 正文里「汇报」撞过 429 不算限流、
  成功 result 只因正文提到 429 不翻脸 —— 正是为了**不让正常任务被误打成失败并白白熔断通道**）。

### 5.2 429 的三条关键行为 —— 由**真实协议样例**覆盖，非端到端复现

| 行为 | 覆盖用例（真实跑过，全 ✓） |
|---|---|
| **即时 killTree** | 「首个 429 即 killTree：不跑完 CLI 的剩余重试」+「429 之后的输出与非 0 退出不改写分类（不补 done / 不补 error）」—— 断言 `kills === ['SIGTERM']`、事件数恰为 1、无 done、无 `nonzero_exit` |
| **冷却期零 spawn** | 「首个 429 → 当前任务 failed；冷却期内同 kind 任务不创建 CLI 进程」+「试通又撞 429：退避增长（冷却变长），仍不创建额外进程」—— 断言真实 `spawn` 次数不增（`calls.length` 不变） |
| **half-open 单路恢复** | 「冷却后 half-open：只放一路，同 kind 的并发另一路被拒」+「冷却后 half-open 只放一路；试通 done 后通道恢复」+「half-open 试通 done → 关闭并清零退避」—— 可注入时钟，单测**不真睡** |

这些用例用**真机形状的 JSONL**（事故原文的字段名与结构：`error.status=429`、
`api_error_status=429`、`error=rate_limit`）驱动 **真实的 adapter → runtime → task-service 代码路径**，
熔断状态机与真实 spawn 调用是真实对象，不是 mock 出来的假状态。

### 5.3 **不冒充**的部分（明确划界）

- 本轮**没有**制造真实 429，**没有**耗尽 Token Plan 额度。
- 真机撞 429 需要**真实上游配额耗尽**，不可安全制造 ⇒
  **「429 即时 killTree / 冷却零 spawn / half-open 单路恢复」是协议样例级别的覆盖，
  不是「真实耗尽额度」的端到端复现。**
- 同理，「正常任务在新版完成」是**本任务这一个真实样本**（n=1），
  不等于统计学意义上的批量回归结论。

---

## 6. 禁止动作核对

| 项 | 状态 |
|---|---|
| 只写 `reports/weak-model/post-release-1613f6b5.md` | ✓ 本轮唯一新增/修改文件 |
| 改产品代码 | ✓ 未改（`git diff --name-only` 仅本报告） |
| push / PR / merge / rebase / amend | ✓ 均未执行 |
| 制造真实 429 / 耗尽额度 | ✓ 未执行（明确不做，见 §5.3） |
| 动主检出 / 依赖 / lockfile | ✓ 未动（`node_modules` 只读，jest 直接用仓库既有依赖） |
| 审计文件落盘位置 | ✓ `/tmp/task246-post-release-audit-running.json`（**worktree 之外**，不污染写范围） |

提交内容：**仅本报告一个文件**；`git diff --check` exit 0。
