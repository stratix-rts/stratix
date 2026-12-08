# 审查改造① 第 1 片：审批绑定 commit（mission_1796617749335_25）

> 角色：验潮（openclaw）· 分支 `autopilot/mission-229-approval-commit` · 基线 `origin/master`（`a921647e`）· worktree `task_1796721363596_10`
> 运行时：`node -v` = **v23.11.1** · `npm -v` = **10.9.2**（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
> 模型：minimax-portal/MiniMax-M4（取自本回合 OpenClaw runtime context）
> 未 push / 未开 PR / 未 merge / 未 rebase / 未 amend。

## 改了哪些文件（每处一句）

- `src/app/services/eval-optimize-loop.ts`：确认请求 `driverAction` 与确认记录 `confirmations[]` 都带上被复核 commit（`headCommit` = 该轮 `attempt.diff.headCommit`）；`applyDriverDecision` 的 `approve_merge` 分支在**落审计之前**比较「当前 HEAD vs 被复核 commit」，不同或读不到就抛结构化 `DriverDecisionError`（`code` / `expectedCommit` / `actualCommit`），不写 `driver_decided`、不进终态、状态保持 `needs_driver`；导出 `evalOptimizeApprovalRejectionOf` 供路由结构化透出。
- `src/app/services/eval-optimize-agent.ts`：副驾确认证据的 `latest_attempt` 补 `head_commit`（原来只给 `diff` 补丁）。
- `src/stratix-gateway/api/routes/tasks.ts`：确认请求体允许**可选** `headCommit`（给了必须是字符串）；审批绑定拒绝走结构化 409（`code` / `expectedCommit` / `actualCommit`），其余错误仍是既有 400。
- `docs/EVAL-OPTIMIZE-LOOP.md`：新增「审批绑定 commit」一节（批的是哪个 commit、何时失效、失效后行为与拒绝码、取不到 HEAD 的从严口径、当前 HEAD 的事实源）。
- `src/app/__tests__/eval-optimize-loop.test.ts`：新增 describe「审批绑定 commit（审查改造① 第 1 片）」3 条用例；既有断言一个字未改。
- `reports/weak-model/mission_229_approval_commit_s1.md`：本报告。

写范围外的文件一个字未动（`boot.ts` / `packages/task-engine` / `src/architecture/__tests__` / lockfile 均未碰）。

## 套数 / 条数

| 轮次 | 套数 | 条数 | 结果 |
| --- | --- | --- | --- |
| 基线（改动前） | 3 | 38 | 全绿 |
| 终轮（改动后） | 3 | 41 | 全绿（新增 3 条） |

## 验收命令真实输出摘要（终轮，只抄这一轮）

```
v23.11.1
10.9.2
jest_exit=0            Test Suites: 3 passed, 3 total   Tests: 41 passed, 41 total
typecheck_exit=0       （npm run typecheck）
typecheck_app_exit=0   （npm run typecheck:app）
typecheck_tests_exit=0 （npm run typecheck:tests）
eslint_exit=0          （npx eslint --max-warnings 0 三个改动源文件，无输出）
diffcheck_exit=0       （git diff --check 无输出）
```

新增三条用例终轮均通过：① HEAD 相同 ⇒ `completed` + `driver_decided` 落 1 条；② 批准前多一个新提交 ⇒ `approval_stale` 拒绝、不落审计、不进终态、仍可再次确认；③ 取不到当前 HEAD ⇒ `approval_head_unavailable` 拒绝且码如实。

## 变异抽检（两处，均已还原）

| 变异 | 期望 | 实际 |
| --- | --- | --- |
| ① 把 A 的比较条件改成恒等（`if (currentHead !== reviewedCommit)` ⇒ `if (false)`） | 用例 ② 红 | `jest_exit=1`：② ✕（断言失败：批准未被拒，循环直接 `completed`），① / ③ 仍绿；`cp` 还原后 `cmp` 一致 |
| ② 去掉 A 里 `headCommit` 的两处写入（`driverAction` 与确认记录） | 用例 ② / ③ 红 | `jest_exit=1`：② ✕、③ ✕、① 也 ✕（三条都是断言失败，非编译失败；合同只要求 ② / ③，① 额外红如实记录）；`cp` 还原后 `cmp` 一致 |

两次变异后四条验收已在终轮重跑一遍（见上表），本报告只抄终轮。

## 未做

- **② 风险分级**、**③ 合并队列**：一个字未做（口径待 owner）。
- 调研 §5 的 8 条待拍板口径一条未自行决定：Deep 档由谁确认、敏感区清单、普通派单流没有审批记录可绑、合并执行权归属、「typecheck 双过」书面定义、来源文档不在 master、谁负责 fetch 最新 master、G2 的 HEAD 读取时机是否顺手堵。
- 未新增 `eval-optimize-api.test.ts` 用例（写范围允许，本轮未加）：路由改动由既有 api 套件 + 三道 typecheck + eslint 覆盖，结构化 409 无独立用例。

## 偏差与自裁

1. **当前 HEAD 的读取口**：复用既有 `options.diffReader.capture`（Node 侧实时 `git rev-parse HEAD`，与每轮 `attempt.diff.headCommit` 同一个口），**不新增端口、不改 `boot.ts`**（写范围外）。代价：这次读取会顺带算一遍 diff（只读、不落盘、不 charge 预算、不新增审计）。
2. **该读取的 `remainingMs`** 传 `state.budget.timeoutMs`（本循环自己声明的共享硬超时作上限）。理由：`needs_driver` 不属于任何在途阶段，若按「剩余 deadline」传 0，Node 侧会 clamp 到 1ms 导致必然读不到 HEAD ⇒ 人等久一点就永远批不了。属合同之外的自裁。
3. **可选 `headCommit` 的语义**：合同只要求「加可选字段不破坏既有校验」；我给了它实际语义 —— 声明了却与被复核 commit 不一致同样按 `approval_stale` 拒绝（`actualCommit` = 声明值），而不是收了不用。
4. **HTTP 状态码**：结构化审批拒绝用 409（合同未指定状态码）；其余拒绝仍是既有 400。
5. **`applyDriverDecision` 由同步改为 async**（两处调用点 `requestDriver` / `decide` 加 `await`）；对外服务签名不变。
6. **Stratix 自动提交（两笔，均非我提交，未 rebase / amend）**：① `7cd3b371 chore(stratix): WIP task_1796721363596_10` 收了本片源码与测试改动；② `d1e8bfee chore(autopilot): 保留 R1 空闲超时被打断时的未提交改动`（作者 hotjp，17:33:52 +0800）把我写完的 `docs/EVAL-OPTIMIZE-LOOP.md` 新章节收走。终轮四条验收跑在 09:33:39Z，此时两处改动都已在工作区；`d1e8bfee` 只搬文件内容、未改一个字节，故终轮数字仍然成立。我自己的提交是 `e565c512`（本报告）与随后这次报告补充。
7. 与调研报告 file:line 抽查一致（`EvalOptimizeDiff.headCommit`、`diffReader` 实时 `rev-parse HEAD`、确认点序列、既有断言形状），**无「与调研不符」项**。

---
完成时间：2026-12-08T09:33:39Z（`date -u`）· 轮数：1 · 一次通过率：待父会话复核
