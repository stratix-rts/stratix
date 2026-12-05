# 交付报告 · task_243 R3 · 孤儿 running 任务开机对账（机械收尾）

- **执行者**：衡宇（claude-code worker）
- **分支 / worktree**：`autopilot/task-243-restart-orphan-r3`（独立 worktree）
- **基线 commit**：`687bfca9`（R2 交付点：对账实现已折回 `instance-loader-node.ts`）
- **报告时间**：2026-12-06 00:31 CST（系统 `date` 读取）
- **禁止动作复核**：未 push / 未开 PR / 未 merge-rebase-amend / 未写主检出 / 未起停真实服务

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
