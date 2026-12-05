# 交付报告 · task_243 R3 · 孤儿 running 任务开机对账（机械收尾）

- **执行者**：衡宇（claude-code worker）
- **分支 / worktree**：`autopilot/task-243-restart-orphan-r3`（独立 worktree）
- **基线 commit**：`687bfca9`（R2 交付点：对账实现已折回 `instance-loader-node.ts`）
- **报告时间**：2026-12-06 00:31 CST（系统 `date` 读取）
- **禁止动作复核**：未 push / 未开 PR / 未 merge-rebase-amend / 未写主检出 / 未起停真实服务
- **⚠️ 后续追加**：R3 交付后父会话复核拿到 **exit 1**（late-log）⇒ **R4 修掉了它**，见文末
  [§5. R4 追加](#5-r4-追加修掉父会话抓到的异步收尾-late-log不掩盖测试)（本节之前的内容仍是 R3 的原文，未改）。

## 1. 迭代沿革（前两轮的失败口径）

| 轮次 | 结果 | 关键事实 |
|---|---|---|
| R1 | **timeout**（未在时限内交付） | **越界 2 文件**：① 新建 `src/app/services/persistence/orphan-task-reconcile.ts`（产品源码越界新件）；② 新建 `src/stratix-gateway/service/__tests__/boot-orphan-reconcile.test.ts`（越界新测试件） |
| R2 | **timeout**（未在时限内交付） | 实现折回既有 `instance-loader-node.ts`，删掉 R1 的越界 helper 源码；`boot.ts` 改从既有模块 import |
| R3（本次） | **交付** | R3 是**第 2 次差异返修**（相对 R1 返修 1 次、相对 R2 返修 2 次）；只做机械收尾，不再设计 |

R1/R2 的失败形态是 **timeout 而非显式报错**：两轮都在时限内没交出可验证成品，
因此本轮**不再设计**、不再碰产品源码，只把越界测试机械并回既有测试文件。

## 2. 本轮改动（写范围）

| 文件 | 改动 |
|---|---|
| `src/stratix-gateway/service/__tests__/boot-orphan-reconcile.test.ts` | **删除**（R1 越界新件） |
| `src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts` | **迁入**该文件的三条开机回归；import 全部改从 `instance-loader-node.ts` 取 `ORPHAN_TASK_INTERRUPT_REASON` |

- 三条迁移用例（断言覆盖 **一条不少**，逐条照搬）：
  1. `开机即对账：running 行落 failed（原因 + endedAt），不依赖 project.enter`
     —— 覆盖 SQLite 真相 / 四相位不变量 / 副本隔离 / boot 水合大厅态 / 结果信封 / WorldState 六段断言；
  2. `幂等：再开一次机不会改写已落终态的行（endedAt 不动）`；
  3. `隔离工作区任务：未提交现场被保存，失败原因里带上现场位置`（真 git 仓库 + worktree 现场）。
- 迁入后文件内共 **5** 条用例（原 2 条 + 新 3 条），全部 PASS。
- **未改产品源码**：`instance-loader-node.ts` / `boot.ts` 零改动（迁移后无编译错误，无需动）。
- 最终两个 R1 新文件**都不存在**：helper 源码（R2 已删）+ 越界测试（本轮已删）。

## 3. 验证（真实 exit code / 计数）

命令与结果（均为本机真实执行）：

| 命令 | exit | 计数 |
|---|---|---|
| `npx jest --runInBand src/app/__tests__/persistence/task-orphan-reconcile.test.ts src/app/__tests__/persistence/instance-loader.test.ts src/stratix-gateway/service/__tests__/restart-recovery-enter.test.ts src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts` | **0** | **4 suites passed / 19 tests passed**，0 failed，耗时 5.511 s |
| `npm run typecheck` | **0** | tsc 无诊断 |
| `npm run typecheck:app` | **0** | tsc 无诊断 |
| `npm run typecheck:tests` | **0** | tsc 无诊断 |
| `git diff --check` | **0** | 无空白错误 |

单文件复跑（确认迁移后的 5 条用例都在跑）：
`npx jest --runInBand src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts` → exit **0**，**1 suite / 5 tests passed**（2 原 + 3 迁）。

未跑全量 Jest（按任务合同禁止）。

## 4. 未做 / 遗留

- **真机重启未做**：没有真实起停专用 service、也没有在真机上复现
  「服务重启 ⇒ 孤儿 running 行落 failed」这条端到端路径。本轮验证全部是
  **真件（真 SQLite + 真 boot 组合根 + 真 git 仓库）在进程内**的回归，不等于真机复验。
- 本轮 diff 只含 1 个测试文件的改写 + 1 个测试文件的删除；产品源码零改动。

---

## 5. R4 追加：修掉父会话抓到的异步收尾 late-log（不掩盖测试）

- **执行者**：衡宇（claude-code worker）
- **基线 commit**：`e777d2a9`（R3 交付点）
- **报告时间**：2026-12-06 00:36 CST
- **返修次数**：R4 是**第 3 次差异返修**（相对 R1 返修 1 次、相对 R2 返修 2 次、相对 R3 返修 3 次）
- **禁止动作复核**：未 push / 未开 PR / 未 merge-rebase-amend / 未删任何测试 / 未静默 logger / 未忽略 late-log / 未改全局配置

### 5.1 父会话的复核结果（原文口径）

R3 交付后，**父会话在同一条目标命令上拿到 exit 1**：Jest 摘要 `19/19`（4 suites / 19 tests passed）**之后**才报

```
Cannot log after tests are done. Did you forget to wait for something async in your test?
```

⇒ **exit 1 不是「通过」**：R3 的交付结论（exit 0）只在本机成立，父会话环境下**不成立**。

### 5.2 根因（已复现，不是猜的）

`boot.ts` 里开机对账是**游离**的 `void reconcileOrphanedTasks(...)`：

- 它的收尾分三段：**终态先落（同步段）→ 现场保存（异步 IO）→ 最终 upsert + 日志**；
- 调用方（测试 / 宿主）**拿不到这个 Promise** ⇒ 无从知道它什么时候收完；
- 于是收尾可能落在「用例已结束 / 库已关」之后 ⇒ Jest 在 teardown 期打日志 ⇒ 上面那条 late-log ⇒ exit 1。
- 为什么本机复现不出来：**竞态**。现场保存走 `git` 子进程，快的话在用例结束前就收完了（本机连跑多次都 exit 0）；
  父会话环境更慢（机器负载更高）⇒ 收尾跨过了用例边界 ⇒ 必炸。

### 5.3 本轮改动（3 个文件，最小面）

| 文件 | 改动 |
|---|---|
| `src/stratix-gateway/service/boot.ts` | `BootedStratixService` 新增只读句柄 **`orphanReconcile: Promise<OrphanTaskReconcileResult> \| null`**；boot **保存并返回实际那个 Promise**（含 then/catch 的日志收尾），不再只有游离 `void`。无 db ⇒ `null`（「压根没对账这一件事」，不用「0 对账」冒充做过）；有 db ⇒ resolve 时终态 / 现场 / 日志**全部收完**；对账自身失败 ⇒ 记日志后 resolve 成 0 对账（不挡 boot，与快照恢复降级同口径）。 |
| `src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts` | 迁入的三条开机回归在关库 / stop 前**真实 `await booted.orphanReconcile`**（含幂等用例的两次开机）；现场那条把 `waitFor` 轮询换成 await 句柄 + 直接断言文件存在（**不加 sleep、不轮询**）。 |
| `src/stratix-gateway/service/__tests__/restart-recovery-enter.test.ts` | 有 running 孤儿（`task-orphan`）的那条用例在断言前 await 句柄，并在 `finally` 里再 await 一次（断言中途失败时收尾同样收完）再 `stop()`。 |

**没做的事**（按合同）：没删测试、没静默 logger、没吞 late-log、没改 `stop()` 的同步公共合同、没做额外重构、
没改 `instance-loader-node.ts`（对账实现与两段式语义一字未动：① 同步段无 await ⇒ 终态仍在 boot 返回前落库；
② 异步 rescue 仍是旁路 ⇒ 语义不变）、没动 `src/stratix-gateway/index.ts`（关机路径不关库 ⇒ 无「对账写已关的库」风险）。

### 5.4 证据：修复前能复现、修复后不复现（临时探针，验证完已删）

临时探针（`src/stratix-gateway/service/__tests__/zz-latelog-probe.test.ts`，**未留在仓里**）boot 一个带 running 孤儿的服务：

| 探针写法 | exit | 输出 |
|---|---|---|
| **不等句柄**（= 修复前的 `void reconcileOrphanedTasks(...)`） | **1** | `Cannot log after tests are done. Did you forget to wait for something async in your test?` + `Attempted to log "[service] 启动孤儿任务对账：1 条 running 任务已落 failed（task-orphan）"`（栈指到 `boot.ts:648` 的 then 日志行） |
| **`await booted.orphanReconcile`**（修复后口径） | **0** | 同一条日志正常打在用例内（`[service] 启动孤儿任务对账：1 条 running 任务已落 failed（task-orphan）`） |

⇒ 父会话的 exit 1 **就是这个机制**，本轮改动打在机制上，不是压日志。

### 5.5 验证（本机真实执行，exit code 为真）

合同命令（连续跑两次，**两次都干净**）：

```
npx jest --runInBand \
  src/app/__tests__/persistence/task-orphan-reconcile.test.ts \
  src/app/__tests__/persistence/instance-loader.test.ts \
  src/stratix-gateway/service/__tests__/restart-recovery-enter.test.ts \
  src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts
```

| 轮次 | exit | 计数 | late-log |
|---|---|---|---|
| 第 1 次 | **0** | **4 suites passed / 19 tests passed**，0 failed（Time 3.482 s） | 无 `Cannot log after tests are done` |
| 第 2 次 | **0** | **4 suites passed / 19 tests passed**，0 failed（Time 3.208 s） | 无 `Cannot log after tests are done` |

| 命令 | exit | 结果 |
|---|---|---|
| `npm run typecheck` | **0** | tsc 无诊断 |
| `npm run typecheck:app` | **0** | tsc 无诊断 |
| `npm run typecheck:tests` | **0** | tsc 无诊断 |
| `git diff --check` | **0** | 无空白错误 |
| `npx eslint src/stratix-gateway/service/boot.ts` | **0** | 无告警（测试目录按 eslint 配置忽略） |

未跑全量 Jest（按任务合同禁止）；未起停真实服务（禁止）。

### 5.6 遗留 / 未做

- **真机重启仍未复验**：本轮验证仍是「真 SQLite + 真 boot 组合根 + 真 git 仓库」在进程内的回归；
  没有在真机上起停专用 service 复现「重启 ⇒ 孤儿 running 行落 failed」这条端到端路径。
- **生产关机路径没有专门等句柄**：`src/stratix-gateway/index.ts` 的 `shutdown()` 仍是 `booted.stop()`（同步）。
  之所以不补：关机路径**不关库** ⇒ 待收尾的对账不会写已关的库；且合同要求「不改 stop 的同步公共合同」。
  若将来关机要关库，先在 `shutdown()` 里 `await booted.orphanReconcile`（句柄已备好）。

## R5 父会话收尾

- R5 worker 只完成 `/tmp` 夹具隔离后被 5 分钟硬超时终止，未交出 G2；父会话保留该事实并亲自复核最终 diff。
- 目标四套件：**4 suites / 19 passed / 0 failed**，无 late-log；三向 typecheck 全过。
- 全量：**441 suites / 6898 passed / 6 skipped / 0 failed**（6904 total），日志 `/tmp/task243-r5-parent-full.log`。
- 最终相对 master 仅 5 个合同内文件：对账实现/开机组合根、两份既有测试、本报告；R1 两个越界新文件均已消失。
