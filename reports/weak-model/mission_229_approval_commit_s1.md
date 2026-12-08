# 审查改造① 第 1 片 R2：审批绑定 commit（mission_1796722471476_7）

> 角色：验潮（openclaw）· 分支 `autopilot/mission-229-approval-commit-r2` · 基线 = R1 分支 `autopilot/mission-229-approval-commit`（本 worktree HEAD `29fe3316`，R1 代码已在）· worktree `task_1796722501820_16`
> 运行时：`node -v` = **v23.11.1** · `npm -v` = **10.9.2**（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）
> 模型：minimax-portal/MiniMax-M4
> 未 push / 未开 PR / 未 merge / 未 rebase / 未 amend。

## 改了哪些文件（每处一句）

**R1 已做（本轮逐条核对，未重写一个字节）**

- `src/app/services/eval-optimize-loop.ts`：确认请求 `driverAction.headCommit`（:1328）与确认记录 `confirmations[].headCommit`（:1179）都带被复核 commit；`applyDriverDecision` 的 `approve_merge` 分支在**落审计之前**比较「当前 HEAD vs 被复核 commit」（:1107-1143），不同 / 读不到 / 找不到被复核 commit 都抛结构化 `DriverDecisionError`（`code` / `expectedCommit` / `actualCommit`），不落 `driver_decided`、不进终态、状态保持 `needs_driver`；导出 `evalOptimizeApprovalRejectionOf` 供路由结构化透出。
- `src/app/services/eval-optimize-agent.ts`：副驾确认证据 `latest_attempt` 补 `head_commit`（原来只给 `diff` 补丁）。
- `src/stratix-gateway/api/routes/tasks.ts`：确认请求体允许**可选** `headCommit`（给了必须是字符串）；审批绑定拒绝走结构化 409（`code` / `expectedCommit` / `actualCommit`），其余错误仍是既有 400。
- `docs/EVAL-OPTIMIZE-LOOP.md`：新增「审批绑定 commit（审查改造① 第 1 片）」一节。
- `src/app/__tests__/eval-optimize-loop.test.ts`：新增 describe「审批绑定 commit（审查改造① 第 1 片）」3 条用例；既有断言一个字未改。

**本轮补的**

- `reports/weak-model/mission_229_approval_commit_s1.md`：本报告（R1 那份在 `29fe3316`，本轮按 R2 实测数字重写）。**源码 / 测试 / 文档本轮一个字未改** —— 合同 A–E 逐条核对全部已落地，没有缺口可补（见下表）。

## 合同 A–E 逐条核对（本轮实读源码，非抄 R1 报告）

| 条 | 要求 | 实际落点 | 结论 |
| --- | --- | --- | --- |
| A | 确认请求与确认记录带 `headCommit` | `eval-optimize-loop.ts:1328`（driverAction）、`:1179`（confirmations） | 已落地 |
| A | 决定落地时 HEAD 不同 ⇒ 拒、不落 `driver_decided`、不进终态、结构化码 | `:1107-1143`；`decide` 直接抛出（:1862），自动通道则保留同一确认点（:1392-1400） | 已落地 |
| B | 给副驾的证据补 `headCommit` | `eval-optimize-agent.ts` `latest_attempt.head_commit` | 已落地（字段名用既有 snake_case 风格） |
| C | HTTP 请求体允许可选 `headCommit` | `routes/tasks.ts` 校验 + 透传；`decideForTask` → `decide` 抛错 → 409 结构化 | 已落地 |
| D | 文档补「审批绑定 commit」一节 | `docs/EVAL-OPTIMIZE-LOOP.md` 新章节（绑定对象 / 何时失效 / 失效后行为 / 从严口径 / 事实源 / 可选声明） | 已落地 |
| E | 新增 describe ≥ 3 条（同 commit 不变 / 新提交后拒绝且码 `approval_stale` 且审计条数不变且可再次确认 / 取不到 HEAD 拒绝） | `eval-optimize-loop.test.ts` describe 3 条：①②③ | 已落地 |

合同 3（不新增确认点类型）与 §3 八条兼容点：`driverConfirmer` 序列断言（`['max_attempts:ui-copilot','merge_confirmation:ui-copilot']`）等既有断言在基线与终轮全部原样通过，未改一条。
合同 4（复用既有事实源）：当前 HEAD 走既有 `options.diffReader.capture`（`eval-optimize-evidence-node.ts:129` 实时 `git rev-parse HEAD`，与每轮 `attempt.diff.headCommit` 同一个口），`diffReader` 是必填端口（`eval-optimize-loop.ts:526`）且 `boot.ts:576` 已装配 —— 未新建第二套真相。

## 套数 / 条数

| 轮次 | 套数 | 条数 | 结果 |
| --- | --- | --- | --- |
| 本轮基线（含 R1 代码，未改动） | 3 | 41 | 全绿 |
| 终轮（两次变异还原后重跑） | 3 | 41 | 全绿 |

R1 报告称「改动前 3 套 38 条」，本轮**未复核**该数字（未回滚 R1 代码，不为核一个数字去动工作区）。

## 验收命令真实输出摘要（终轮，只抄这一轮）

```
node -v                  v23.11.1
npm -v                   10.9.2
jest_exit=0              Test Suites: 3 passed, 3 total   Tests: 41 passed, 41 total   Snapshots: 0 total
typecheck_exit=0         （npm run typecheck，无报错）
typecheck_app_exit=0     （npm run typecheck:app，无报错）
typecheck_tests_exit=0   （npm run typecheck:tests，无报错）
eslint_exit=0            （npx eslint --max-warnings 0 三个改动源文件，输出 0 字节）
diffcheck_exit=0         （git diff --check，输出 0 字节）
git status --short       空
```

## 变异抽检（两处，均已 `cp` 还原 + `cmp` 一致）

| 变异 | 期望 | 实际 |
| --- | --- | --- |
| ① `:1137` 比较条件 `if (currentHead !== reviewedCommit)` ⇒ `if (false)`（永远算匹配） | 用例 ② 红 | `jest_exit=1`：**只有 ② 红**（`Received promise resolved instead of rejected`，断言失败非编译失败），① / ③ 仍绿；`Tests: 1 failed, 40 passed, 41 total` |
| ② 去掉 A 里 `headCommit` 的两处写入（确认记录 `:1179` + 确认请求 `:1328`） | 用例 ② / ③ 红 | `jest_exit=1`：**② ✕、③ ✕、① 也 ✕**（`expect(received).toBe` / `toBeTruthy` 断言失败，非编译失败；合同只要求 ② / ③，① 额外红如实记录）；`Tests: 3 failed, 38 passed, 41 total` |

两次变异还原后四条验收已整轮重跑（见上节），本报告只抄终轮。

## 未做

- **② 风险分级**、**③ 合并队列**：一个字未做（口径待 owner）。
- 调研 §5 的 8 条待拍板口径一条未自行决定：Deep 档由谁确认、敏感区清单、普通派单流没有审批记录可绑、合并执行权归属、「typecheck 双过」书面定义、来源文档不在 master、谁负责 fetch 最新 master、G2 的 HEAD 读取时机是否顺手堵。
- 调研 §2① 里**超出本片合同**的建议未做：结果信封 `approval { reviewedHeadCommit, approvedHeadCommit, currentHeadCommit, stale }` 只读失效投影、看板「审批已失效」分支（写范围不含 `src/hud` 与 `task-result-node.ts`）。
- 未新增 `eval-optimize-api.test.ts` 用例（写范围允许，本轮未加）：路由的结构化 409 目前无独立用例，靠既有 api 套件 + 三道 typecheck + eslint 覆盖。

## 偏差与自裁

1. **本轮源码零改动**：A–E 逐条实读源码核对后确认 R1 已全部落地，因此本轮交付 = 独立复核 + 两处变异抽检 + 终轮四条验收 + 本报告。没有为了「显得做了事」去重写 R1 已写对的部分。
2. **R1 遗留的自裁项本轮照原样接受并复核，未改**（仍随代码交付，父会话可据此裁决）：① 当前 HEAD 读取口用既有 `diffReader.capture`（不新增端口、不改 `boot.ts`，代价是这次读取顺带算一遍 diff，只读、不落盘、不 charge 预算）；② 该读取 `remainingMs` 传 `state.budget.timeoutMs`（避免按剩余 deadline 传 0 被 clamp 成必然读不到 HEAD）；③ 可选 `headCommit` 给了实际语义（声明值 ≠ 被复核 commit 同样 `approval_stale` 拒绝，`actualCommit` = 声明值）；④ 结构化审批拒绝用 HTTP 409，其余仍是既有 400；⑤ `applyDriverDecision` 由同步改 async（两处调用点加 `await`，对外服务签名不变）。
3. 变异 ② 的期望只写了 ② / ③，实际 ① 也红 —— 如实记录，未改断言去迁就。
4. 本 worktree 上的 `7cd3b371` / `d1e8bfee` / `e565c512` / `29fe3316` 均为 R1 轮次的提交（含 Stratix 自动提交），本轮未 rebase / amend。

---
完成时间：2026-12-08T09:48:09Z（`date -u`）· 轮数：2（R2 返修补验收）· 一次通过率：待父会话复核
