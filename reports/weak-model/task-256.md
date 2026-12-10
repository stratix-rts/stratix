# task_256 — 硬超时用例去墙钟化（弱模型工程托底验证报告）

## 执行事实

- 任务：`task_256（R1）` —— 把 `eval-optimize-loop.test.ts` 里「硬超时跨实施/验证/复核共享」这条用例从真实墙钟改成确定性时钟，
  **断言语义一条不放宽**，并保留「真实定时器到点中止挂起阶段」这条机制覆盖。
- 实际模型 / Harness：**MiniMax-M3.1-Flash**（Claude Code worker 会话自报；本 worker 无法再向外部核验模型标识本身）。
- 一次通过率：**待父会话复核**（本 worker 不自评、不预写「通过」；下方「验收命令」一节是本 worker 亲自跑出来的真实输出）。
- 合同返修轮数 = **0**（未收到任何返修意见、未返工）。
  - worker 自纠事项（如实列出，不计入合同返修轮数）：
    1. ESLint 门禁在 HEAD 上**本来就是红的**（本单动手前实测：`import/order` 1 error + `no-unused-vars` 1 warning），
       为让合同要求的 lint 命令能全绿，最小化修掉了这两处（见「附：超出 flaky 修复本身的最小改动」）。
    2. 新写的第二条用例里 `let clock` 未被重新赋值 → `prefer-const` 报错，改为 `const clock`。
- 越界文件数 = **0**（改动只在合同允许的两个文件内；未动业务代码 `src/app/services/eval-optimize-loop.ts`、
  未动任何依赖 / lockfile、未写主检出、未写 `.long-run-agent`、未 push / PR / merge / rebase / amend）。
- 工作位置：Stratix 已建好的独立 worktree
  `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796578381335_12/worktree`，
  分支 `autopilot/task-256-flaky-deadline`（**未** `git checkout -b`，分支由 Stratix 预置）。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T17:40:50Z`（写报告时刻）；
  改动完成并跑完验收命令的时刻 → `2026-12-06T17:40:41Z`。
- 提交：分支 `autopilot/task-256-flaky-deadline` 上的**单个**语义完整提交（message 含 `task_256`），**包含本报告本身** ——
  故本报告内不写自己的哈希（自指伪值），以 `git log -1 --format='%H %s'` 复核为准。

## 改了什么（前后对照）

改动文件：`src/app/__tests__/eval-optimize-loop.test.ts`（唯一被改的代码文件）。

### 1. 改前为什么偶发

改前那条用例（HEAD 版）依赖两件**真实墙钟**的事：

- `timeoutMs: 220` 是**真**墙钟硬超时；假实施者每次**真睡 60ms**；
- 于是用例隐含假设「两轮实施 + 验证（真 `node -e` 子进程）+ 复核 + git diff 采集」能在 220ms 墙钟内跑完。

全量 Jest 并行满载时机器变慢：第 1 轮跑完时 deadline 可能已经耗尽，于是第 2 轮根本起不来，
`remaining.length` 只剩 1 条 —— 断言 `expect(remaining.length).toBeGreaterThanOrEqual(2)` 红。
2026-12-06 的真实事故就是这个形态（偶发红，非必红）。

### 2. 改后为什么不依赖墙钟

- **注入可控时钟**：`createEvalOptimizeLoopService({ now: () => clock, ... })`，`clock` 起始 `1_000_000`。
  服务侧 `createdAt = now()`、`deadlineAt = createdAt + timeoutMs`（`eval-optimize-loop.ts:1740`、`1769`）、
  `runPhase` 的 `remainingMs = deadlineAt - now()`（`:832`）、`assertBudget` 的 `now() >= deadlineAt`（`:818`）
  全部走这一个可注入时钟 ⇒ **剩余时间由测试自己推进，不看真实时间**。
- **假实施者不再真睡**：第 1 次调用记录 `implementInput.remainingMs`（= 220）、写 `result.txt`、`clock += 100` 后立即返回；
  第 2 次调用记录剩余（= 120）、`clock += 200`（越过 deadline）后返回。
- **阶段内不派生任何子进程**：新增测试内夹具 `fastEvidence()`（验证 / diff 桩）。
  why：本用例留给验证 / diff 阶段的窗口只剩 **120ms**，而真实 `node -e` 子进程在这台机器上实测 **25–31ms**（空闲），
  git 采集还要 5 个子进程 —— 机器一慢就会顶到 120ms 窗口，直接把「共享 deadline 的账」测成 flaky，
  也就是把 2026-12-06 那个事故换个姿势搬回来。这条用例要验的是**共享 deadline 的账**，
  不是证据适配器的真实输出；真实 node / git 验证仍由**同文件其它用例**覆盖
  （「首轮真实失败会自动带 diff/测试差异返修…」「默认三轮上限自动停止转人工…」「输出预算跨轮累计…」等，都仍走 `evidence()` 真实口）。
- **断言从「关系式」收紧为「精确值」**（语义只收紧不放宽）：
  - 改前：`attempts.length >= 1`、`remaining.length >= 2`、`remaining[1] < remaining[0]`（三条松关系）。
  - 改后：`remaining` **恰好** `[220, 120]`；`attempts` 恰好 `[1, 2]`；`state.createdAt === 1_000_000`；
    `state.budget.timeoutMs === 220`；`state.budget.deadlineAt === 1_000_220`；
    `state.status === 'needs_human'`；`state.humanAction?.reason === 'deadline_exceeded'`；`result.txt` 存在。
  - 合同要求的语义（共享硬超时跨实施/验证/复核、第二轮更小剩余、到时转人工、现场文件保留）**一条没删**。
- **实现真实行为与合同期望一致**：实测 `remaining` 就是 `[220, 120]`，**没有出现差异**，
  因此没有改任何业务代码、也没有把断言改松来凑数。

### 3. 新增第二条用例（只保留下界语义）

`真实定时器到点中止挂起阶段：到时转人工且现场文件保留`：`timeoutMs: 200`，实施者永不返回（只等 `signal` 的 `abort`），
由服务侧真实 `setTimeout(remainingMs, ...)`（`eval-optimize-loop.ts:839-842`）到点触发 `phaseControl.abort()`
→ 阶段以 `DeadlineError` 结束 → 整个自循环转人工。

断言只有：**到点必转人工**（`status === 'needs_human'` + `humanAction.reason === 'deadline_exceeded'`）+ `result.txt` 保留。
**不断言任何墙钟上界**（不写「≤ X ms 完成」之类）。该用例实际耗时 ≈ 270ms（含 200ms 真实定时器 + 夹具开销），
耗时多少都**不**参与断言。

## 验收命令（真实输出摘要，按合同顺序）

全部在本 worktree 内真实执行。

### ① `for i in 1 2 3 4 5; do npx jest src/app/__tests__/eval-optimize-loop.test.ts --runInBand || exit 1; done`

5/5 通过，每次均：`Test Suites: 1 passed, 1 total` / `Tests: 24 passed, 24 total` / `Snapshots: 0 total`，
单次耗时 5.56–5.93s（末位数字随机器负载浮动）。新用例在其中的耗时：
`硬超时跨实施/验证/复核共享…` ≈ 73ms、`真实定时器到点中止挂起阶段…` ≈ 273ms。

### ② `for i in 1 2 3 4 5; do npx jest src/app/__tests__/eval-optimize-loop.test.ts src/app/__tests__/cli-transport-rate-limit.test.ts src/app/__tests__/task-service.test.ts --maxWorkers=100% || exit 1; done`

5/5 通过，每次均：`Test Suites: 3 passed, 3 total` / `Tests: 172 passed, 172 total` / `Snapshots: 0 total`，
耗时 6.34–7.22s（这是合同里**唯一**带并行负载的命令 —— 正是原事故的触发形态）。

### ③ `npm run typecheck:tests`

退出码 **0**，无报错输出；末尾仅打印 task-engine 产物清单：
`[task-engine dist] 清单已写入 …/packages/task-engine/dist/build-manifest.json fingerprint=968c7dd2… files=8`。

### ④ `npx eslint --no-ignore --max-warnings 0 --parser-options '{"project":["tsconfig.test.json"]}' src/app/__tests__/eval-optimize-loop.test.ts`

退出码 **0**，**零 error 零 warning**（无任何输出）。

### ⑤ `git diff --check`

退出码 **0**，无输出（无行尾空白 / 无空白错误）。

### 附：`git status --short`

```
 M src/app/__tests__/eval-optimize-loop.test.ts
```
加上本报告文件 `reports/weak-model/task-256.md` —— 恰为合同允许的两个文件，**无越界文件**。

## 附：超出「flaky 修复」本身的最小改动（如实说明）

ESLint 门禁在 HEAD 上**本来就是红的**（本 worker 动手前用 `git show HEAD:…` 落成临时副本实测）：
`../services/eval-optimize-evidence-node` 与 `../services/eval-optimize-loop` 两个 import 顺序违反 `import/order`（1 error），
以及 `task_251` 用例里 `async confirm(confirmInput)` 的 `confirmInput` 未使用（1 warning，`--max-warnings 0` 直接判死）。
合同要求该 lint 命令**全绿才算交付**，故在同一个测试文件里做了两处最小修：

1. 把 `eval-optimize-evidence-node` 的 import 调到 `eval-optimize-loop` 之前（纯顺序，不改语义）；
2. `confirm(confirmInput)` → `confirm(_confirmInput)`（`@typescript-eslint/no-unused-vars` 允许 `^_` 前缀）。

两处都不涉及业务代码、不涉及被测行为。

## 未做事项

- **没有改业务代码** `src/app/services/eval-optimize-loop.ts`（包括 `now` 注入口、`assertBudget`、`runPhase`、
  deadline 转人工处的任何一行）—— 实现真实行为与合同期望一致，无需凑数。
- 没有跑全量 Jest（合同明确：父会话负责）。本 worker 只跑了合同列出的两个文件的组合。
- 没有 push / 开 PR / merge / rebase / amend，没有改主检出与 `.long-run-agent`，没有改依赖或 lockfile。

## 父会话复核（寻迹，2026-12-07）

- 结论：**一次通过 = 是**；返修轮数 0；越界 0；人工介入 0。
- 逐行看 diff：只改 `src/app/__tests__/eval-optimize-loop.test.ts` 与本报告；业务代码零改动。断言**收紧**而非放宽：
  `remaining` 从「≥2 条且后者更小」改为精确 `[220, 120]`，另钉 `attempts=[1, 2]`、`createdAt`、`deadlineAt`；
  「真实定时器到点中止挂起阶段」的机制由新增的一条下界用例继续覆盖。
- 父会话实跑（集成分支 `7156138e` = `origin/master 3d2b7d3e` + task_260 `e53bb49f` + 本单 `c866e8d8`）：
  - 全量 Jest（并行，默认 worker）：**481 suites passed / 1 skipped，7457 tests passed / 19 skipped / 0 failed**（86.7s）；
  - 全量 Jest（`--runInBand`）：**481 suites passed / 1 skipped，7457 tests passed / 19 skipped / 0 failed**；
  - `npm run typecheck:tests`：rc=0；`git diff --check`：rc=0。
- 备注：并行全量在集成机器同时跑着 worker 任务的情况下仍 0 失败；此前 2026-12-06 的并行全量里这条用例偶发红 1 次。
