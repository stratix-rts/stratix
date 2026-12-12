# 受控释放口竞态窗口封堵：assign 在途未落账时 cancel 不得误判结清

- 任务号：task_1797043642850_4 · 分支 `autopilot/release-port-race-window` · 基线 HEAD `a9ad32fa`
- 自报模型：试锋（weak model · DSH 通道）
- 开工自证（开工时实测）：

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797043642850_4/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/release-port-race-window
```

## 1. 窗口是否存在 / 多大 / 何时可触发（file:line 铁证）

**结论：窗口真实存在**（任务第 2 条适用），且已用并发时序测试钉住（§4 用例 ②）。

### 1.1 窗口本体：受理与落账之间的唯一让点

| 环节 | file:line | 性质 |
| --- | --- | --- |
| `stratix_task_assign` handler（async） | `src/stratix-gateway/mcp/tools/task.ts:393` | 受理开始 |
| 幂等键回查（带 key 时走 SQLite） | `task.ts:560` `await host.findTaskByIdempotencyKey(idempotencyKey)` | **唯一真实让点** |
| 派发 `task.assign` | `task.ts:636` | 恢复后全同步 |
| core 物化（建 queued 挂载任务） | `src/core/runtime.ts:865` → `src/core/task/manager.ts:357` 起，全程无 await（`manager.ts:248` 注释「全程同步、无 await」） | 同步落账 |

同请求串行路径无窗口：恢复 → 派发 → 物化在同一事件循环帧内完成（run-to-completion），
且 `task.ts:638-666` 的回读核对会对「core 没接管」的拓扑 fail-fast（internal_error）。
stdio 独立入口（`src/stratix-gateway/mcp/bin/stratix-mcp.ts:33`，缺省 worldStore + emitCommand）
在该拓扑下 assign 根本受理不成功，不构成本缺陷窗口（fail-fast，非误判结清）。

### 1.2 触发条件与窗口大小

- 触发条件（三条件同时成立）：带 `idempotency_key` 的派单 + host 挂了
  `findTaskByIdempotencyKey` 端口（生产默认挂，context.ts:285-291）+ 同进程有并发的
  `stratix_mission_cancel` 请求插进这条 await 的微任务/IO 间隙。
- 窗口大小：= 幂等回查这一次 IO 的时长（SQLite 往返，毫秒量级）；每次带 key 的派单都开一次窗口。
- 误判链：cancel handler 全同步（`mission.ts:1419` 起）→ 读 `host.getWorldState()`（mission.ts:1424
  附近）→ 挂载尚未物化 ⇒ `mountedTaskState` active=0 ⇒ `mission.ts:1460-1461` 判「结清」放行
  ⇒ `mission.ts:1480` 派 `mission.cancel` ⇒ 刚派的活儿连坐取消。

## 2. 取舍记录

- **选定：方案 a 的工具层等价物 ——「受理即占位」**。assign 在进入 await 间隙**之前**把
  `(missionId, idempotencyKey)` 记成「在途挂载」，`mountedTaskState` 把它计入 mounted 统计
  （占位天然非终态 ⇒ active>0 ⇒ cancel 必拒）；物化成功或受理结束（try/finally）即解除。
  任务原文的方案 a「assign 落账前挂载占位计入 mounted 统计」正是这个意思；占位不放 core
  （core 零 IO 铁律，且 src/core/** 禁改），在工具层用进程内存表达。
- **为何不做方案 b（一致性快照）**：cancel 判据换「含在途」一致性快照需要 host 暴露「受理中
  派单」的查询端口（types.ts / context.ts 禁改），改不动面；占位方案在两个文件内自洽。
- **为何是模块级注册表、不是 WeakMap&lt;store&gt; 分桶**：McpHost 不暴露 store 实例
  （`src/stratix-gateway/mcp/types.ts:413-421` 只有 getWorldState 闭包），而生产接线里
  public / copilot 两个 host 共享**同一个** store（`src/stratix-gateway/index.ts:566-600`）——
  占位必须跨 host 可见才能堵住窗口；按 store 分桶反而会把 public host 登记的占位对
  copilot host 藏起来（窗口留着半扇）。生命周期由 try/finally 严格保证（§2.1）。
- **为何解除放 finally 且时机安全**：从 await 恢复到 core 物化这条派单（dispatchCommand →
  task.assignTask）之间全同步、无让点，占位删除与物化对事件循环是同一帧 —— 删除之后不存在
  「物化还没发生」的无保护瞬间；任何拒收/异常路径（含幂等回查失败 internal_error）也一并兜底。
- **不放宽结清语义**：占位只在「受理已开始、落账未发生」的窗口内存在；真实结清（挂载全终态
  或 0 挂载）照常放行 —— §4 用例 ①/② 的后半段与既有 R1d 用例（§4.2）共同钉死。

### 2.1 占位生命周期（异常安全）

```text
受理开始（门前全同步：形状/长度/title/referenceFiles/state 读取）
  └─ 带 idempotency_key 且内存未命中
       └─ beginInFlightPlacement(missionId, key)   ← mission.ts:1337（mission_id=null 时 no-op）
            └─ try { await 回查 } catch { internal_error } finally { endInFlightPlacement }  ← task.ts:556-567
                 └─ 恢复后全同步：派发 task.assign（task.ts:636）→ core 物化 → 回读核对 → 回执
```

## 3. 改动清单（全部在写范围内）

| 文件 | 位置 | 内容 |
| --- | --- | --- |
| `src/stratix-gateway/mcp/tools/mission.ts` | :1300-1356 | 在途挂载占位段：注册表 `inFlightPlacements`（Set，键含 missionId，跨编组互不可见）、`mergeWithInFlightPlacements`（已物化的派单以 WorldState 为准，占位只补影子）、`beginInFlightPlacement` / `endInFlightPlacement`（导出，幂等登记/按键解除）；`mountedTaskState`（:1273-1290）合并占位后判 active |
| `src/stratix-gateway/mcp/tools/task.ts` | :95 import；:548-567 | 幂等回查段罩进 begin → try/await/catch（原拒收语义一字未动）→ finally end |
| `src/stratix-gateway/mcp/__tests__/mission-release-port-race.test.ts` | 新增 | 三条钉住用例（§4） |

不改：src/core/**、types.ts、context.ts、server.ts、common.ts、index.ts、stratix-service.ts
（占位注册表正是因 McpHost 无 store 端口而放在工具层模块级）；既有测试文件只增不改。

## 4. 钉住测试与输出

`src/stratix-gateway/mcp/__tests__/mission-release-port-race.test.ts`（真实 core 运行时 +
emitCommand 真总线，不打桩 core；每个用例隔离 store）：

1. **① 钉住判据**：手动登记占位 ⇒ 释放口必拒（illegal_transition、拒因「排队中 1 条」、零派发、
   相位不动）；解除后同一编组 0 挂载 ⇒ 真实结清照常放行（released、墓碑 cancelled）。
2. **② 真实并发时序**：幂等回查替身挂起 → assign 驱到挂起点（门前全同步 ⇒ 占位已登记，
   派发未发生）→ 此刻 WorldState 里确实没有这条挂载（复现修复前窗口）→ cancel 必拒（零派发）
   → 放行回查 ⇒ assign 落地（core 物化 queued）→ 真挂载照旧挡门（不放宽）→ task.cancel 真路径
   收尾挂载 ⇒ 释放口照常放行（total=1, active=0）。
3. **③ 回归**：不带幂等键的派单路径一字不动 —— 照常落账（queued），物化后释放口照旧挡门。

### 4.1 新用例输出

```text
PASS src/stratix-gateway/mcp/__tests__/mission-release-port-race.test.ts
  ✓ ① 钉住判据：在途占位 ⇒ 释放口必拒（零派发）；解除后同一编组照常放行（结清语义不放宽） (5 ms)
  ✓ ② 真实并发：assign 在幂等回查挂起时 cancel 必拒（零派发）；assign 落地、挂载收尾后释放口照常放行 (3 ms)
  ✓ ③ 回归：不带幂等键的派单路径一字不动 —— 照常落账，物化后释放口照旧挡门 (1 ms)
Tests: 3 passed, 3 total
```

### 4.2 既有用例回归（四条验证全绿，串行、maxWorkers=1）

```text
$ npm run typecheck                          # 含 task-engine 双 tsconfig 构建
EXIT=0
$ npm run typecheck:app
EXIT=0
$ npx jest --config packages/task-engine/jest.config.cjs --silent
Test Suites: 7 passed, Tests: 100 passed
$ npx jest src/stratix-gateway/mcp/__tests__ --silent --maxWorkers=1
Test Suites: 35 passed, Tests: 779 passed    # 含既有 R1d 用例 11 条，无回退
```

CPU 纪律：jest/tsc 同一时间只跑一个，全串行，maxWorkers=1。

## 5. 边界与自检

- **占位泄漏面**：`endInFlightPlacement` 在 finally 里，登记-解除严格成对；泄漏的最坏后果是
  该编组的释放口被误拒（不是误放行），且本实现按 await 帧即解除，窗口外不存在占位。
- **跨 host 可见性**：public / copilot 共享同一 store 与同一注册表（模块级单例）⇒ 任一 host
  的 assign 在途都会挡住任一 host 的 cancel 误判 —— 与「两 host 同账本」的生产语义一致。
- **不带 key 的派单**：不登记占位（无让点、无窗口）；路径一字未动（用例 ③）。
- **mission_id=null 的派单**：`beginInFlightPlacement` no-op —— 无编组可挂，与释放口无关。
- **多 store 隔离**（单测并行）：占位按 (missionId, idempotencyKey) 记账，单测各用独立
  mission id / key；同键幂等登记，Set 天然去重。
