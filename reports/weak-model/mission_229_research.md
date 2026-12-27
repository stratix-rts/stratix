# task_229 调研 R1：审查改造①（审批绑定 commit + 风险分级 + 合并队列）—— 只读定位

> 角色：砌墨 · 分支 `autopilot/mission-229-research` · 基线 `origin/master` = `80890f6b`（HEAD 同号，`git log HEAD..origin/master` 为空，无漂移）· 运行时 node v23.11.1 / npm 10.9.2
> 只读调研：未改任何源码 / 测试 / 文档，本文件是唯一新增。路径不带前缀 = 本仓 worktree；带 `stratix-docs:` = `/home/hotjp/Work/stratix-docs`（另一份本地检出）。

## 0. 先把状态画清楚（结论）

1. **必读的两份文档不在基线上。** `docs/REVIEW-PIPELINE.md`、`docs/MISSION-GOVERNANCE.md` 在 `origin/master`（80890f6b）与全部 `origin/*` 远端分支上都不存在（`git ls-files` / 逐个 `git ls-tree -r` 全扫无命中）。原文只在本地分支 `docs/product-atlas`（HEAD 6d0e69bf；REVIEW-PIPELINE 由 46fb1206 引入，`git merge-base --is-ancestor 46fb1206 origin/master` 为否，且没有 `origin/docs/product-atlas`）。三条需求在 `stratix-docs:docs/REVIEW-PIPELINE.md:15-17`，「人保留决定权」在 `:20`。
2. **仓里的「审批」有两种，都不记 commit。** 角色任务的计划审批 `task.approve / task.reject`（task_049，只有界面能点，MCP 是 GAP）；评估自循环的副驾确认 `approve_merge`（task_187，有审计记录）。需求说的「审批」对应后者，即 G3 复核门 + G4 合并门（`stratix-docs:docs/MISSION-GOVERNANCE.md:38-39`）。证据见 §1。
3. **新增提交后审批失效：没有。** `applyDriverDecision` 的全部校验里没有一条比较 commit；批准后 loop 直接进终态 `completed`。
4. **自动驾驶现在用的 worker 派单流，在产品里没有任何审批记录。** `stratix_task_assign` → G2 → 父会话亲自复核 → `gh` 合并；审批发生在父会话与 GitHub PR，不在 Stratix。
5. **风险分级：0 雏形。合并队列：有一个没接线的雏形** `IntegrationPipeline`（task_167）。
6. 「typecheck 双过」没有书面定义（`docs/WEAK-MODEL-EVAL.md` 同样不在 master；`reports/weak-model/2026-12-07.md:47` 等只写「父会话 typecheck 双过」）。

## 1. 现状证据表

| # | 审批 | 记在哪（file:line） | 记了什么字段 | 有 commit？ | 新提交后失效？ |
|---|---|---|---|---|---|
| A | 计划审批（task_049） | 状态机 `packages/task-engine/src/task-machine.ts:110-117`；manager `src/core/task/manager.ts:424-431`（批准）/ `:437-446`（驳回）；命令入口 `src/core/runtime.ts:867-872`；界面 `src/hud/panels/agent-catalog.ts:582,587`；GAP 账 `src/architecture/command-parity-ledger.ts:66-67`、`docs/COMMAND-PARITY.md:74-75` | 只改 `status`；动作只带 `at`（`task-machine.ts:24-25`）；事件 `task.approved` 带整个 `CharacterTask`（`src/core/types.ts:2276`）；`CharacterTask` 没有审批人 / 审批时间 / commit 字段（`packages/task-engine/src/types.ts:81-99`） | 无 | 无 |
| B | 编组确认 | `packages/task-engine/src/mission-machine.ts:145-150`；`src/core/mission/manager.ts:379` | pending → confirmed / cancelled；无确认者、无 commit | 无 | 无 |
| C | 独立复核（G3） | `src/app/services/eval-optimize-loop.ts:129-142`，挂在每轮 attempt 上 `:149-161`；落盘 `<dataDir>/eval-optimize-loops/<loopId>.json`（`docs/EVAL-OPTIMIZE-LOOP.md:51`） | reviewerId、decision（pass/rework）、summary、differences、usage、sessionId | 间接有：同一 attempt 的 `diff.headCommit`（`:101-107`）是复核看到的 commit，复核记录自身没有该字段 | 无 |
| D | 副驾合并确认（G4） | 类型 `:192-195`；构造 `:1032-1041`；追加进 `confirmations` `:1046`；请求点 `driverAction` `:1179-1185`；HTTP `src/stratix-gateway/api/routes/tasks.ts:109-133`；装配 `src/stratix-gateway/service/boot.ts:572-578` | driverId、decision、summary、reason、decidedAt、additional* | 无 | 无：`applyDriverDecision`（`:968-993`）只查状态、driver 身份、非实现者、摘要非空、决策种类、确认点匹配；批准后 `:1060-1068` 置 `completed`，而 `:973` 要求 `needs_driver` ⇒ 终态后无法再决策，也没有「失效」迁移 |

补充事实：

- 副驾下决定时拿到的证据里没有 headCommit：`src/app/services/eval-optimize-agent.ts:117-140`（`:134` 只给 `diff: attempt.diff?.patch`）。HTTP 确认请求体也没有 commit 字段（`routes/tasks.ts:115-132`）。
- HEAD 有两个口径：结果信封的 `workspace.headCommit` 对托管 worktree 是**读口时实时** `git rev-parse HEAD`（`src/app/services/task-result-node.ts:147-153`），对自循环 worktree 是最后一轮 `diff.headCommit` 快照（`:360-365`）；收尾结算的 `headCommit` 在 `src/app/services/task-workspace-lifecycle-node.ts:380`（自动 WIP 提交 `chore(stratix): WIP <taskId>`，`:375-378`）。也就是说「被复核的 HEAD」与「现在的 HEAD」已经各有一处事实源，比较它们不需要新建状态。
- G2 审计有 commit：`packages/task-engine/src/delivery-gates.ts:27-42`（baseCommit / headCommit / changes / verificationCommands / verification / writeScope）。命令在 worker 的 cwd 跑（`src/app/services/task-delivery-node.ts:123-124`），跑完才读 HEAD（`:153-164`）—— 验证期间树动了不会被发现。失败码优先级 `:173-180`；接在任务收尾 `src/app/services/task-service.ts:2196-2222`。
- 风险分级雏形：无。`grep -rnE '合并队列|风险分级|审批绑定|merge queue|merge-queue|riskTier|risk_level'` 在 src / packages / docs 0 命中。仓里唯一带「敏感」字样的是日志脱敏参数名（`src/stratix-gateway/index.ts:209`），无关。
- 合并队列雏形：`src/app/services/integration-pipeline-node.ts:236-460`。dataDir 锁串行 `:246,270-279`；从 baseCommit 开隔离 worktree `:293`；按序 `git merge --no-ff` `:298-317`；全部合并成功才跑测试 `:390-407`；状态枚举 `src/app/services/integration-pipeline.ts:8`；`baseRef` 缺省 `HEAD`（`integration-pipeline-node.ts:239`）；只认本地分支（`docs/INTEGRATION-PIPELINE.md:21`）。调用方只有 Atlas 联调（`src/app/services/atlas-joint-debug-service.ts:6,218,614`）与 CLI（`src/app/services/integration-pipeline-cli.ts:141`）。
- 自循环的验证与 G2 都只在 worker 自己的 worktree、以派单时 baseCommit 为基线跑（`eval-optimize-loop.ts:1308-1312`、`task-delivery-node.ts:123-124`）。CI 只在 PR 上跑子集 jest，不跑全量 jest，也不跑 typecheck（`.github/workflows/ci.yml:3-7,26-33`）。
- 合并怎么落地：master 最近几条都是 `Merge pull request #N from stratix-rts/autopilot/...`（`git log --merges -3 origin/master`，作者 hotjp）。流程写在仓外的技能 `stratix-mcp-dispatch/SKILL.md:18,20`（fetch 最新 master → typecheck + 测试 → push + PR + merge）。Stratix 服务自身没有 merge 端口（`docs/EVAL-OPTIMIZE-LOOP.md:48`）。

## 2. 三个子需求的落点

### ① 审批记录加 commit 绑定 + 失效判定

- **判定放 `packages/task-engine/src/`（纯函数，新文件），接线放 service 层 `src/app/services/eval-optimize-loop.ts` 的 `applyDriverDecision`。不放 core 状态机。**
- 理由：core `task-machine` 的 `awaiting_approval` 批的是角色任务的**计划文本**（`task-machine.ts:106-108`），`CharacterTask` 没有 commit 概念（`types.ts:81-99`）；把 commit 塞进去是给不相干的状态机加第二套语义。自循环本来就在 app service 层，且已有审计记录 `confirmations` 与 commit 事实 `attempt.diff.headCommit` —— 绑定只是在两者之间加一次比较，不新增第二份任务状态。
- 判定规则（建议）：`approve_merge` 时读现场 HEAD（新增一个小 IO 端口，只做 `git rev-parse HEAD`），与最后一轮 `attempt.diff.headCommit` 比较。相等 ⇒ 确认记录写 `reviewedHeadCommit` + `approvedHeadCommit`。不等 ⇒ 抛 `DriverDecisionError`（与 `:973-993` 同一错误面，不落 `driver_decided` 审计、不改状态），提示「现场 HEAD 已变，旧复核失效，需重批」。
- 批准之后再来的新提交：loop 已是终态，不能靠迁移表达，应给**只读失效投影**——结果信封 `evaluation` 投影（`eval-optimize-loop.ts:720-735`）加 `approval { reviewedHeadCommit, approvedHeadCommit, currentHeadCommit, stale }`，`stale = currentHeadCommit !== approvedHeadCommit`。看板现在把 `completed + approve_merge` 一律显示「副驾已确认合并」（`src/hud/panels/task-board-catalog.ts:240-243`），需加「审批已失效」分支。合并执行方（现在是父会话 + `gh`）合并前必须读这个投影。
- 老审计兼容：新字段必须可选，老记录读作 null，且 **null 不等于已绑定**（先例：`:139`、`:236-238` 的「老 version=1 审计没有该字段，读作 null」）。

### ② 风险分级规则表

- **规则表与分类函数放 `packages/task-engine/src/`**，与 `delivery-gates.ts` 同层：`classifyReviewRisk(changes)` 返回 `{ tier, reasons: [{ path, rule }] }`，与 `auditTaskWriteScope`（`delivery-gates.ts:91-109`）同形，可复用它的路径前缀匹配（`:87-89`，目前未导出）。边界测试要求 task-engine 无 IO / DOM（`src/architecture/__tests__/task-engine-boundary.test.ts:37-48`），纯函数正好；app 层经 `@stratix-rts/task-engine` 使用，若加进兼容导出，要在同文件 `:60-64` 补一条「同一实现」断言。
- 输入只能用平台自己算出的 `changes`：G2 的 `git diff` + untracked（`task-delivery-node.ts:158-167`），或自循环的 `EvalOptimizeDiff.changes`（`eval-optimize-loop.ts:106`）。**不接受** worker / driver 请求体里的任何档位字段 —— 这就是「不由作者决定」的机制化。
- 谁能读：一处落、多处读。落在结果信封（`g2` 旁，`packages/task-engine/src/result.ts:50-58` 同级）；`stratix_task_result`、看板卡片、副驾确认证据（`eval-optimize-agent.ts:117-140`）都从这一份读。
- 规则表草案（敏感区清单要 owner 拍板，见 §5）：Deep = `.github/workflows/**`、`packages/task-engine/src/**`（状态机与门禁本体）、`package.json` / `package-lock.json` / `scripts/**`；Quick = 只动 `docs/**`、`reports/**`、`**/*.md`；Standard = 其余。取最高档；未命中任何规则的路径按 Standard（先从严）。「计费类」在本仓找不到对应模块，见 §5。

### ③ 合并队列语义

- 在 Stratix 里对应：**`merge_confirmation` 这个确认点之前**（`eval-optimize-loop.ts:1368-1372`），用「最新 master + 本变更」重跑合同里的 `verificationCommands`。实现直接复用 `IntegrationPipeline`：`baseRef` = 最新 master，`branches` = [任务分支]，`testCommands` = `state.verificationCommands`；把报告（status、baseCommit、headCommit、tests）作为副驾确认的证据，status ≠ `succeeded` 时不进 `merge_confirmation`。它的 dataDir 锁（`integration-pipeline-node.ts:246,270-279`）天然给出「一次只集成一条」的串行语义，已有用例钉着（`src/app/__tests__/integration-pipeline.test.ts:175`）。
- 与 G1 的关系：G1 是合同齐备（`delivery-gates.ts:73-85`：allowedPaths 非空、verificationCommands 非空）。档位挂在 G1 这里算出，但**不往合同里加字段**。
- 与 G2 的关系：合并不替代 G2。G2 的写范围审计对象是本分支自己的 diff，与 master 是否前进无关；合并检查只覆盖「master 前进后验证还成不成立」，是 G2 验证部分的超集，不是写范围部分的替代。
- 验收「两个单独绿的 PR 合并不破坏主干」的最小用例：两个分支各自 G2 绿，合起来测试红 ⇒ 集成报告 `test_failed`。同类用例已有（`integration-pipeline.test.ts:153`），缺的是把它接到合并确认点上。
- 前置条件（未确认，见 §6）：谁负责 fetch 最新 master；`IntegrationPipeline` 只认本地分支（`docs/INTEGRATION-PIPELINE.md:21`）。

## 3. 与 task_187 副驾确认的兼容点

既有行为不能动，以及钉着它的断言（均在 `src/app/__tests__/eval-optimize-loop.test.ts`）：

| 不能动的行为 | 源码 | 测试断言 |
|---|---|---|
| 确认者必须是当前活跃 driver，且不能是实现者 | `eval-optimize-loop.ts:976-983` | `:534-587`（外部 driver 全程）；`:462-501`（内置 ui-copilot） |
| 只有 `merge_confirmation` 接受 `approve_merge`，该确认点不接受 `continue` | `:989-993` | `:478`（内置副驾在 merge_confirmation 回 approve_merge） |
| 没有活跃 driver 才转人工，内置副驾零调用 | `:1163-1167` | `:582-585`（`needs_human`、`humanAction.reason = max_attempts`、`automaticCalls = 0`） |
| driverConfirmer 被调用的确认点序列 | `:1371`、`:1382` | `:494` 精确等于 `['max_attempts:ui-copilot', 'merge_confirmation:ui-copilot']` ⇒ **不能为合并检查新增一个确认点类型插在中间**；合并检查只能作为 `merge_confirmation` 的证据 |
| `driver_decided` 审计条数 | `:1047` | `:499` 等于 2 ⇒ 被 commit 绑定拒绝的 `approve_merge` 不能落这条审计 |
| abort 保留现场、不转人工 | `:1050-1058` | `:503-532` |
| 确认点请求的形状 | `:1179-1185` | `:549-559` 用 `toMatchObject`，给 `driverAction` 加字段兼容 |
| 确认记录的形状 | `:1032-1041` | `:495-498`、`:525-529` 用 `objectContaining`，加字段兼容 |
| HTTP 确认请求体校验 | `routes/tasks.ts:117-123` | `src/app/__tests__/eval-optimize-api.test.ts:438,476`；加可选字段不破坏 |
| 信封 `evaluation` 投影 | `:720-735` | `src/app/__tests__/task-result-envelope.test.ts:283-294` 用 `toMatchObject`，加字段兼容 |

task_187 的材料位置：`docs/EVAL-OPTIMIZE-LOOP.md`（标题即 task_186 / 187 / 209；护栏段 `:37-51`）；`reports/weak-model/` 下**没有** 187 的专门报告（文件名与标题都搜过）。

## 4. 切片建议（每片 ≤ 1 个 worker 一轮，按 ①②③ 排）

套数已用 `npx jest --listTests` 在 node v23.11.1 下核对。根 jest 不收 `packages/task-engine/tests`（`--listTests packages/task-engine` 为空），该包必须用自己的配置跑。

| 片 | 内容 | 写范围 | 测试文件 | 验收命令 |
|---|---|---|---|---|
| S1 | ①-a 纯判定：审批绑定比较 + 信封投影类型 | `packages/task-engine/src/`（新文件 + `index.ts`） | 新增 `packages/task-engine/tests/<新文件>.test.ts` | `npx jest --config packages/task-engine/jest.config.cjs`（现 7 套，应变 8 套） |
| S2 | ①-b 接线：`approve_merge` 读 HEAD 比对、确认记录带 commit、信封 `approval` 投影、看板「审批已失效」 | `src/app/services/eval-optimize-loop.ts`、`eval-optimize-evidence-node.ts`、`src/stratix-gateway/service/boot.ts`、`src/hud/panels/task-board-catalog.ts` | `eval-optimize-loop.test.ts`、`eval-optimize-api.test.ts`、`task-result-envelope.test.ts`、`src/hud/__tests__/task-board.test.ts` | `npx jest src/app/__tests__/eval-optimize-loop.test.ts src/app/__tests__/eval-optimize-api.test.ts src/app/__tests__/eval-optimize-agent.test.ts src/app/__tests__/task-result-envelope.test.ts src/architecture`（8 套）；`npx jest src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-catalog-backlog.test.ts`（2 套） |
| S3 | ② 规则表 + `classifyReviewRisk`，G2 审计与信封带档位，副驾证据带档位 | `packages/task-engine/src/`、`src/app/services/task-delivery-node.ts`、`src/app/services/task-result-node.ts`、`eval-optimize-agent.ts` | `packages/task-engine/tests/delivery-gates.test.ts`、`src/app/__tests__/task-delivery.test.ts`、`task-result-envelope.test.ts`、`eval-optimize-agent.test.ts` | 同 S1 的包内命令；`npx jest src/app/__tests__/task-delivery.test.ts src/app/__tests__/task-result-envelope.test.ts src/app/__tests__/eval-optimize-agent.test.ts src/architecture`（7 套） |
| S4 | ③ `merge_confirmation` 前跑「最新 master + 本分支」，报告进确认证据 | `eval-optimize-loop.ts`、`src/stratix-gateway/service/boot.ts`、必要时 `integration-pipeline-node.ts` | `eval-optimize-loop.test.ts`、`integration-pipeline.test.ts` | `npx jest src/app/__tests__/eval-optimize-loop.test.ts src/app/__tests__/integration-pipeline.test.ts src/app/__tests__/eval-optimize-api.test.ts`（3 套） |

每片之后统一跑：全量 `npx jest`（0 失败）、`npm run typecheck`、`packages/task-engine` 下 `npm run typecheck`。「双过」是否就是这两条，见 §5。

## 5. 风险与需要 owner 拍板的口径

1. **Deep 档由谁确认。** 现在唯一确认者是「当前活跃 driver」（`eval-optimize-loop.ts:976-983`）。Deep 要不要换人或加人（人类 owner？外部 driver？），拿不准，不自己定。
2. **敏感区清单。** 上面 §2② 的规则表是草案。「计费类」在本仓 `src/` 下找不到对应模块（`MONETIZATION.md` 只在 `stratix-docs` 分支，没有对应代码）—— 不确定需求指的是什么。
3. **普通派单流没有审批记录可绑。** 自动驾驶现在走的 `stratix_task_assign` 流不经过自循环，①② 做完只对自循环任务生效。是让自动驾驶全走自循环，还是给普通任务补一条「合并票据」（谁批、批的哪个 commit），需要定。
4. **合并执行权。** Stratix 服务没有 merge 端口（`docs/EVAL-OPTIMIZE-LOOP.md:48`）。「审批失效」最终得有人在做合并的那一刻检查 —— 是父会话的技能流程，还是产品里的合并门，要定。是否启用 GitHub 原生 merge queue / 分支保护，仓里看不到仓库设置，不确定。
5. **「typecheck 双过」的定义。** 我按「根 `npm run typecheck` + task-engine 包 `npm run typecheck`」理解，没有书面依据。
6. **来源文档不在 master。** 实现提交会引用不到 `docs/REVIEW-PIPELINE.md`。是否先把 `docs/product-atlas` 上的两份文档合进 master，要定。
7. **fetch 最新 master 是联网动作。** 谁做、何时做（派单时？合并确认前？）没定；`IntegrationPipeline` 只认本地分支（`docs/INTEGRATION-PIPELINE.md:21`）。
8. **范围外但相关的洞：** G2 的 HEAD 在验证命令跑完之后才读（`task-delivery-node.ts:120-164`），验证期间树动了不会被发现。① 的比较可以顺手堵上，但那是扩大范围，留给父会话裁决。

## 6. 偏差与未验证

- **偏差：必读文档路径。** 派单写 `docs/REVIEW-PIPELINE.md`、`docs/MISSION-GOVERNANCE.md`，基线上不存在；按标题在 `/home/hotjp/Work` 下找到 `stratix-docs` 的 `docs/product-atlas` 分支并读了原文（REVIEW-PIPELINE 24 行、MISSION-GOVERNANCE 146 行）。未 fetch、未切分支。
- **未读（不确定）：** `src/hud/__tests__/task-board.test.ts` 对评估状态文案的断言只看到一处注释（`:454`），没逐条核对；`docs/EVAL-OPTIMIZE-LOOP.md` 之外的 task_187 早期设计稿没找；生产里自循环由谁启动（父会话的派单脚本里没有 evaluation 相关调用）没有查清。
- `task.approve / task.reject` 的 GAP 已挂在别的编组任务（`command-parity-ledger.ts:66-67` 的 followUp），本需求不应顺手补，否则两单撞车。
- 本报告未跑任何测试与 typecheck（只读调研，无代码改动）；`--listTests` 的套数是选择器核对，不是通过证据。

---
完成时间：2026-12-08T08:49:42Z · 模型：newapi/glm-5.4（砌墨）· 轮数：1（无返修）· 一次通过率：待父会话复核
