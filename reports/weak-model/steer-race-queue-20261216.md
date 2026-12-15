# steer 投递层接线收口（R4）：busy 拒绝不判死、有界重投、耗尽退回 —— 任务 task_1797360629046_25

- 分支：`autopilot/steer-race-queue-r4`（base = master 3573b5a9）
- 报告人：试锋（DSH 通道 worker）
- 日期：2026-12-16

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797360629046_25/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/steer-race-queue-r4
```

## 0. 交付纪律声明（无 commit）

本通道 `.git`（`/home/hotjp/Work/stratix/.git` 与对应 worktree 管理目录）被挂载为**只读**：
`git add / commit / stash` 全部报 `index.lock 只读文件系统`（已实测，实测摘录见 §5）。
按通道约定**不尝试任何 git 写操作**，改动只落工作区文件，由 Stratix 收尾自动生成 WIP 快照。

## 1. 事故时间线（背景，R3 已归档判定模块）

1. `stratix_task_steer` 受理正常：审计落库、`steerRequests.set`、abort 首轮、回执 `mode=resume`。
2. 首轮 `error{aborted}` 到达 → `takeSteerRequest` 接手指令 → 递归 `runSteerRound` 续轮。
3. 续轮投递 `mcode exec --session <id>` 被 CLI 拒：
   `Session already has an active Turn. Use queue send to deliver the message after it.`（码族 `local_session_busy`）。
4. 既有 error 分支把这条「CLI 不肯投递」当进程死亡 → `failTaskWithRescue` → 任务 `failed(cli_error)` **冤杀**。

## 2. 本次三件事

### 2.1 接线（src/app/services/task-service.ts）

- **接线点**：`runSteerRound`（steer 续轮投递，事故现场）的 error 分支。`runTaskInner` /
  `runContinuation` 的 error 分支**不接线**（首发/审批续段没有「同一 session 已有活跃回合」的
  投递竞态，扩过去只会扩范围）。
- **重投环**：把「单次 spawn 的 for-await」包进受 `planDeliveryRedelivery` 裁决驱动的
  `redelivery: while` 循环。busy 命中 ⇒ `abortableSleep(wait.nextDelay(), round.controller.signal)`
  后**同一作用域重投同一条指令**（同 prompt、同 sessionId 语义）。
- **预算约束投递动作**：第 12 次退避醒来后 `wait.hasBudget === false` ⇒ **不再向 CLI 投下一次**，
  就地按耗尽收口（实测发现「error 到达才查预算」会让第 14 次探测投递发生，已改为醒来即查）。
- **耗尽收口**：`recorder.step('追加指令重投窗口耗尽', attempts=…)` + 指令**退回受理表**
  （`steerRequests.set`，同 mode 原样；表里已有更新请求或有已受理停止时**让位不覆盖**）+
  `return 'settled'` —— 任务保持 running，**不调 failTask、不进 failed**。
  如实说明：受理表退回后无自动重驱泵，下一拍 = 既有 steer 接手链（error{aborted} / 下一拍
  steerTask）再起的续轮；600s 硬超时兜底（`reapTimedOutTasks`）仍然生效，绝不造第二个无界时钟。
- **等待被 abort 叫醒**（stop / 再追加 / 硬超时兜底）：排队现场放弃，按既有 aborted 链收口 ——
  先 `takeSteerRequest` 让再追加的请求接手，没有就 `failTaskWithRescue(已中断：…)`（stop 原因
  进失败文案，既有口径逐字）。`stopRequest` 存在时 `takeSteerRequest` 返回 null ⇒ 不会借尸重投。
- **非 busy 且无排队现场**：既有收尾路径（`reportTransportError` → deathChain step →
  `failTaskWithRescue(transportFailureText(...))`）**逐字保留**。
- 新增局部帮手 `abortableSleep(ms, signal)`：睡满返回 true、被叫醒返回 false；两条出路都清
  定时器、摘监听（不留悬挂 handle）。
- **import 合规**：`task-delivery-queue.ts` 是纯函数/纯类型模块（不碰子进程），符合文件头
  「不 import 传输实现」的约束；事故形状判定全部在模块内，执行侧只消费裁决结果。

### 2.2 判定模块（src/app/services/task-delivery-queue.ts，R3 WIP 原样恢复，153 行）

- `TASK_DELIVERY_BUSY_PATTERNS`：4 条指纹（事故原文两句 + 0.8.8 的 `Retry with queueing enabled`
  变体 + 码族 `local_session_busy`），大小写不敏感主串匹配。
- `isDeliveryBusyRejection(code, message, evidence?)`：只认 `nonzero_exit` / `cli_error` 两码。
- `TaskDeliveryQueueWait`：1s → 2s → 4s → 8s 封顶 × 12 次（总窗口 79s ≈ 1.3 分钟）。
- `planDeliveryRedelivery(wait, event)`：busy ⇒ redeliver；已在排队现场的其它错误 ⇒
  redeliver + preserveRunning；否则 redeliver=false（走既有收尾）。
- step 标签常量：`追加指令进入等待队列` / `追加指令重投窗口耗尽`。

### 2.3 测试

**新增 src/app/__tests__/task-delivery-queue.test.ts（19 用例）**：

- 事故形状逐字钉：`Session already has an active Turn.` + `nonzero_exit`/`cli_error` ⇒ redeliver；
  evidence 携带指纹也命中；四条指纹逐一命中；排队现场再次 busy 仍 redeliver（不判死）。
- 非 busy 回归钉：6 个失败码（spawn_failed / timeout / idle_timeout / output_budget_exceeded /
  rate_limited / aborted）**即使文案伪装 busy 字样也不命中**；两码 + 普通报错 ⇒ 照旧收尾；
  大小写变体命中。
- 排队现场换形失败（spawn_failed）⇒ redeliver + preserveRunning（窗口不追加）。
- 退避节奏有界：MAX_ATTEMPTS=12、节奏 `[1000,2000,4000,8000,…,8000]`（12 项）、总额 79_000ms、
  第 12 次后 hasBudget=false；两个 step 标签常量逐字。

**task-service.test.ts 追加 4 个接线行为钉**（steer S2 describe 块内）：

1. **busy ⇒ 排队重投不收尾**：gated 首轮拿 `sess-a` → steerTask 受理 → 续轮首投被 busy 拒 →
   推进 1s 首次退避 → 重投成功完成。断言：恰好 3 次 spawn、重投同 prompt 同 sessionId、
   任务 completed、persisted 无 failed、`追加指令进入等待队列` 埋点恰好一条。
2. **窗口耗尽**：每次重投都被 busy 拒（工厂复用末脚本）→ 12 次退避走完。断言：任务保持
   **running**、persisted 无 failed、spawn 恰好 13 次（首投 + 12 重投，预算约束投递动作）、
   再追加被 `already-steering` 拒（指令确实退回了受理表）。
3. **等待被 stop 叫醒**：假定时器停在首次退避半途受理停止 → 唤醒后放弃排队。断言：不再有
   spawn（calls=2）、按既有 aborted 链收尾、失败文案带「人叫停」、persisted 恰好一条 failed。
4. 用例 1 的埋点钉（并入 1）。

测试时序纪律：假定时器显式 `now: 1234` 与 harness 时钟同起点（否则 reaper 用假时钟减真实
startedAt 会按「硬超时」误杀——实测踩过并修正）；小步推进（每步 2s + flush）避免「一次推
77s 跳过尚未注册的重试定时器」；`finally { jest.useRealTimers() }` 防泄漏。

## 3. 门禁实测

```
$ npm run typecheck
（build:task-engine → tsc --noEmit）
typecheck_exit=0

$ npx jest src/app/services --silent --maxWorkers=1
Test Suites: 23 passed, 23 total
Tests:       185 passed, 185 total

$ npx jest src/app/__tests__/task-delivery-queue.test.ts src/app/__tests__/task-service.test.ts --maxWorkers=1
Test Suites: 2 passed, 2 total
Tests:       252 passed, 252 total          # 19（模块钉）+ 233（服务套件，含 4 个接线钉）
```

- `src/app/__tests__` 全目录跑有 1 个**既有**环境性失败：`sandbox-whitelist.test.ts` 的
  「真 bwrap 行为」用例（`home_rc=1/cache_rc=1`，bwrap 探测被当前执行环境挡）。已用
  `git show HEAD:src/app/services/task-service.ts` 做**基线对照**（纯文件替换后跑同一用例再还原）：
  HEAD 版本同样 1 failed / 14 passed ⇒ 与本次改动无关。
- **eslint（只 lint 改动的两个服务文件，`--no-cache`）**：task-delivery-queue.ts 0 问题；
  task-service.ts 剩 3 条 error，**逐条与 HEAD 基线对照完全一致**（`./self-authored-task-service`
  排序、import 组间空行、usage-extract type import 位置 —— 全部是 `--fix` 可修的既有债，
  基线对照法同上：HEAD 版本同样报这 3 条）。本次改动**零新增** lint 问题；测试文件按仓库
  ignore 规则不参与 eslint。
- 硬件纪律：jest 全程 `--maxWorkers=1`、typecheck 与 jest 顺序执行未并行。

## 4. 改动清单（allowed 边界内）

| 文件 | 变更 |
| --- | --- |
| `src/app/services/task-delivery-queue.ts` | R3 模块原样恢复（untracked，153 行，无改动） |
| `src/app/services/task-service.ts` | runSteerRound 重投环 + abortableSleep + import（唯一行为改动点） |
| `src/app/__tests__/task-delivery-queue.test.ts` | 新增，19 用例 |
| `src/app/__tests__/task-service.test.ts` | steer S2 describe 内追加 4 个接线行为钉 |

边界遵守：未改 stratix-gateway/core/packages/docs；未改 `stratix_task_steer` 入参与回执字段；
非 busy 失败码族在无排队现场时收尾行为逐字不变（回归钉在案）。

## 5. 无 commit 实测摘录

```
$ git stash push -- src/app/services/task-service.ts
错误：无法创建 '/home/hotjp/Work/stratix/.git/worktrees/worktree8/index.lock'：只读文件系统
错误：无法写入索引
```

（对照基线用的文件级替换已还原，`git status` 恢复为上述改动清单原状。）

## 6. 遗留与建议（不扩范围，如实记录）

- `runTaskInner` / `runContinuation` 的 error 分支未接线（本次最小方案只接事故现场
  runSteerRound）；若后续同类事故出现在首发投递，可按同一模块复用同一模式。
- 耗尽退回受理表后**没有自动重驱泵**：指令等下一拍（error{aborted} 接手链 / 用户再 steer）
  才会被重投；硬超时兜底仍会最终收尸。这是「绝不造第二个无界时钟」口径下的如实取舍。
- 误路径教训（供后续通道参考）：workdir 写成不存在的路径会 `spawn bwrap ENOENT`，
  必须用真实存在的绝对路径。
