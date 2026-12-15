# task_run 死亡来源链 R8 返修：wip 收口 + 测试全过 + 报告（试锋 / dsh）

- 任务：task_1797347812071_24（R8死亡链续完：wip收口+测试全过+报告）
- 编组任务：mission_1797347730801_38（units: 试锋/dsh）
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797347812071_24/worktree`
- 分支：`autopilot/task-death-source-r8`
- base：`0c8936f4`（R7 wip 提交，即 autopilot/task-death-source-r7 被强收 failed 时保全的产出）
- 前序：task_1797343931564_13（R7，试锋/dsh，60 分钟硬超时被兜底巡检强收 failed，产出已保全为 wip 提交 0c8936f4）

## 开工环境实证

开工时在本任务 worktree 执行 `pwd` 与 `git rev-parse --abbrev-ref HEAD` 的原样输出（实际工作目录与分支）：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797347812071_24/worktree
autopilot/task-death-source-r8
```

## 与 R7 wip（0c8936f4）的差异说明

### wip 里已完成的（本轮**只读续用，一字未改**）

`git show HEAD` 逐文件核对过，R7 的产出是完整的实现 + 测试，共 6 文件 544 insertions：

1. `src/app/services/cli-transport/runtime.ts`（+115）：
   - `DeathCategory` 四类枚举（sigterm_kill / idle_timeout / quota_death / crash_exit）+
     `classifyDeathCategory`（唯一判定点，首因胜出：限流 → 终止路径 → 信号 → 非零退出）；
   - `DeathSourceChain` 增 `deathCategory` / `at`（死亡时刻 epoch ms）/ `lastOutputEvent`
     （死前最后一条输出）三件；链 JSON 键名收口为 `cat` / `at` / `lo`；
   - `formatDeathSourceChain` 瘦身阶梯重排：先剥空值键（`"key":null` 是纯预算税），
     逐级丢弃 sender → via → name → lo → sig，兜底 `exit+cat+at+paths+timers`，
     全程 ≤ `MAX_DEATH_SOURCE_CHAIN_CHARS`（200 码点）；
   - stderr 限流采纳 / 失败诊断采纳两条终局补 `rateLimitedAdopted: true`
     （不带它额度死亡会被误收进 crash_exit）。
2. `src/app/services/task-service.ts`（+92）：`deathSourceReplay(taskId)` 回放读口 +
   `sessionEventReader` 窄口（只读事件流，不复用会话写面）+ `readDeathChainEvents`
   （标签单一来源：与埋点侧共用 `DEATH_SOURCE_CHAIN_LABEL`）；
   读口缺席 / 会话缺席 / 读口抛错 ⇒ 如实回 `{ events: [], chain: null }`（不编造）。
3. `src/app/services/__tests__/task-death-source-replay.test.ts`（+326，新文件）：
   四类死因假进程夹具 + 回放读口四态钉子。
4. 三个既有测试改判 `deathChain` 字段：
   `cli-transport-claude-retry-diagnosis` / `cli-transport-death-evidence` /
   `cli-transport-spawn-failure-evidence`。

### R8 本轮的增量（唯一改动文件：`task-death-source-replay.test.ts`）

先跑后改：wip 的 326 行测试**一次跑通**（6/6），typecheck 0 错 —— 证明 R7 实现
（链组装 + 四类收口 + 回放读口）是完备的，本轮**源码零改动**。

SPEC 交付 3（200 码点预算钉住：超长 detail 被拦腰截断）在 wip 里没有测试覆盖，
本轮补两根钉子（append 到同文件，326 → 408 行，+82）：

- **钉子 A（transport 层，超长死前输出）**：sigterm 死前一条 300 码点超长行 ⇒
  - 环形缓冲先把单行截到 72 码点 + `…（本行超长，已截）`（death-evidence 的既有口径）；
  - `lo` 进链后整行 JSON 仍 ≤ 200 码点 —— 72 码点的 lo 塞不进 200 预算 ⇒
    瘦身阶梯把 `lo` 整体剥掉（`parsed.lo` 为 undefined，**不硬塞**，链不超预算）；
  - 死前原文不丢：超长行的截断版仍折进 error 事件 message 的死亡证据信封
    （「死前输出」段，带 stream 标签，逐条 ≤ 5+8+72+10 码点）。
- **钉子 B（core 层兜底，任意超长 detail）**：500 码点的 detail 直接落
  「死亡来源链」step ⇒ core 的 session machine 按 `MAX_SESSION_TASK_SUMMARY_LEN`
  （200 码点）`capText` 拦腰截断（前 199 码点 + `…`）；回放读口读到的就是截断后的那份
  —— 超预算尾巴不会穿透到会话账本。（只**测** core 行为，不改 core —— 禁改边界不破。）

### 测试自身缺陷修正（1 处，SPEC 授权：报告注明）

钉子 A 首版断言「error 事件携带结构化 `lastOutput` 字段」—— 与实现不符：
证据面是**折进 message 文本**的死亡证据信封（「死亡证据：」「死前输出：」段落），
不是结构化字段。按真实契约修正断言（断 message 含死亡证据 / 死前输出 /
超长截断标记，并逐行验截断长度），测试语义不变（超长死前输出必须留证且截断标明），
实现零改动。

## 四轮返修死因对照表（R4 → R8）

| 轮次 | 角色/通道 | 死法（原始） | 按 R8 四类收口 | 产出保全 |
|------|-----------|--------------|----------------|----------|
| R4-R6 | 千问 | idle / 硬超时 / 报告骨架三连败（SPEC 原文） | idle_timeout / sigterm_kill（兜底强杀）/ 超时族 | R6 报告骨架 WIP `2466a919`；R5 代码由父会话代落 `47328250` |
| R7 | 试锋 / dsh（task_1797343931564_13） | 60 分钟硬超时被兜底巡检强收 failed | sigterm_kill（外部强杀：账本里没有本进程发的同信号 kill） | wip 提交 `0c8936f4`（实现+测试完整） |
| R8 | 试锋 / dsh（本单） | 无死亡 —— 正常收口 | —— | 本报告 + 测试增量（快照由 Stratix 收尾代落） |

自证：本特性要防的正是 R7 这种「产出成形但没跑完验收就被强杀」的形态 ——
R8 开工第一件事就是 `git show HEAD` 逐文件读 wip、先跑测试再动手，
实现零重写，增量全部落在测试与报告上。

## 测试证据

### ① SPEC 验收门禁原文命令（四套件组合）

```
$ npx jest src/app/services/__tests__/task-death-source-replay.test.ts \
    src/app/__tests__/cli-transport-death-evidence.test.ts \
    src/app/__tests__/cli-transport-spawn-failure-evidence.test.ts \
    src/app/__tests__/cli-transport-claude-retry-diagnosis.test.ts --silent

Test Suites: 4 passed, 4 total
Tests:       86 passed, 86 total
```

### ② R8 增量后的 replay 套件明细（8/8）

```
✓ sigterm_kill：外部信号杀 ⇒ cat=sigterm_kill、sig=15、exit=143、信封含死亡证据
✓ sigterm_kill：死前输出短到塞得进预算 ⇒ lo（最后一条输出）随链保留
✓ idle_timeout：idle 看门狗杀树 ⇒ cat=idle_timeout、exit=143、timers 记已触发与原因
✓ quota_death：结构化限流 ⇒ 同步终局、cat=quota_death、driver 路命中、正文带 quota_exhausted
✓ crash_exit：无信号无非零限流的普通失败 ⇒ cat=crash_exit、exit=1、原因正文逐字
✓ 配额死亡落会话 step ⇒ 按 taskId 回放链；读口缺席 / 会话缺席 / 读口抛错 ⇒ 如实回空
✓ sigterm_kill：死前输出 300 码点超长行 ⇒ lo 被剥除、链 ≤200、全量尾部在死亡证据信封（R8 钉子 A）
✓ core 兜底：超长 detail 落链 step ⇒ 按 200 码点拦腰截断，回放读到的 ≤200（R8 钉子 B）
```

### ③ 邻接回归（不引入其他套件回归的定向证据）

- cli-transport 5 套件（本体 / rate-limit / claude-retry-diagnosis / death-evidence /
  spawn-failure-evidence）：**174 passed**；
- task-service 5 套件（本体 / rate-limit-persist / self-authored / boot-requeue /
  delivery-lineage）：**264 passed**（那条 "worker process has failed to exit gracefully"
  是既有 teardown 噪音，套件全绿，与本改动无关）；
- 父会话合并前另跑全量 jest（门禁要求，合并侧执行）。

### ④ typecheck

```
$ npm run typecheck   # = build:task-engine && tsc --noEmit
（无 error TS 输出，grep -c 'error TS' = 0）
```

## 交付自检

`git status --porcelain` 全部落在 allowed 清单内（测试 + 报告），零越界；
未触碰禁改面（src/core、src/hud、src/world、src/app/services/persistence、packages、
src/stratix-gateway/mcp/），未新增 MCP 工具面，未 push / 开 PR / merge。
本通道仅快照交付：不执行 git commit，WIP 快照由 Stratix 收尾自动生成。

改动文件清单：
- `src/app/services/__tests__/task-death-source-replay.test.ts`（allowed：src/app/services/__tests__/）
- `reports/weak-model/task-death-source-r8-20261215.md`（allowed：reports/weak-model/）
