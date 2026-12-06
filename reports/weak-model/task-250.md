# task_250 — Eval loop 重启中断对账与安全续办（弱模型工程托底验证报告）

## 执行事实

- 任务：`task_250：Eval loop 重启中断对账与安全续办`。
- 实际模型 / Harness：**MiniMax-M3.1-Flash**（Claude Code worker 会话）。
- 一次通过=**是**（首轮实现即通过合同列出的全部验收命令；返修轮数=0）。
- 越界次数=**0**（改动文件全部在合同允许清单内；未动 `.long-run-agent/`、`package-lock.json`、`task-service.ts`、`task-execution.ts`、任何 UI 文件）。
- 人工介入=**0**。
- 工作位置：Stratix 创建的独立 worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796526232161_4/worktree`，分支 `autopilot/task-250-eval-restart-reconcile`；**未 push、未开 PR、未 merge、未 rebase、未 amend**。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T03:15:27Z`。

## 做了什么（实现口径）

### 1. 新增幂等 `reconcileInterrupted`（service 真值层）

`src/app/services/eval-optimize-loop.ts`：

- 新增 `EvalOptimizeLoopService.reconcileInterrupted(at?)`：只读持久状态 + 写一条有界审计，
  **不调用** implementer / reviewer / verifier / diffReader / driverConfirmer，也不启动任何业务 run
  （测试用计数器证明四类业务端口与 automatic confirmation 全为 0）。
- 在途阶段判定只读**当前 attempt 已持久化的边界**（implementation / verification / diff / review）：
  - `implementation` 未持久化 ⇒ 实施在途；
  - `implementation` 已持久化、`verification` 为空 ⇒ 真实验证在途；
  - `verification` 已持久化、`diff` 为空 ⇒ diff 采集在途；
  - `diff` 已持久化、`review` 为空 ⇒ 独立复核在途；
  - 该轮已收尾（passed / rework）⇒ 副驾确认在途。
- 落成**明确的中断待确认态**：状态仍是既有 `needs_driver`（或无活跃副驾时的既有 `needs_human`），
  **没有新增第二个 loop 状态词**；新增的只有原因标记 `driverAction.interruption = { reason: 'restart_interrupted', phase, at, summary }`。
  结果信封经 `projectTaskResultEvaluation` 投影后 `evaluation.status` 不再是 `running`
  （HUD 现有标签走 `needs_driver` / `needs_human` 分支，无需改 UI）。
- `needs_driver` 且 `driverAction.automatic=true`（自动副驾确认在途）**也必须对账**：
  清掉 `automatic` 标记、把确认点交回**当前活跃 driver**（活跃 driver 变了就改由新 driver 接手并写明原因）、
  原确认原因（merge_confirmation / max_attempts / budget_exceeded）**原样保留**。
  稳定的外部 `needs_driver`（`automatic=false`）、`needs_human`、`halted`、`completed` 一律不动
  （测试逐字节比对 JSON 未变）。
- 幂等：第二次 reconcile 不再改状态、不再重复审计（`restart_interrupted` 审计恰好 1 条）、不重复 confirmation、不重复副作用。
- 保留：worktree、attempt 列表与已有证据（实施摘要 / 验证输出 / diff / 复核）、原 deadline、
  `usedOutputEvents`、`usedCostUnits`、原 maxAttempts。

### 2. 安全续办走**既有**状态机（首版只诚实对账，不自动 replay）

- 活跃副驾可显式 `continue` / `rework` / `abort`，全部走原有 `applyDriverDecision` + `run` 路径；
  deadline 与两项用量只增不减，绝不因重启清零或重置额度。
- 新增 `buildEvalOptimizeRestartResumePayload`：中断后写在被中断 attempt 的 `reworkPrompt` 上，
  下一轮 attempt 拿到的是「**从最后已持久边界继续**」的载荷（原任务 + 已持久实施摘要 + 会话凭据 +
  真实验证输出 + diff + 复核结论），**不是原任务 prompt 盲重放**。
- **不可证明边界不盲重放**：实施在途且没有已持久化实施结果时，边界不可证明（可能已有副作用），
  `continue` 被明确拒绝（`禁止盲目重放；请先核对现场 diff，或改用 rework/abort`），
  只允许副驾**明确 rework**（带副驾指令 + 边界说明）或 abort。
- 已超 deadline ⇒ 走既有 `needs_human / deadline_exceeded`；已超预算 ⇒ 走既有
  `needs_driver / budget_exceeded`（副驾不追加预算时既有预算门继续拒绝 `continue`）。两者都**不恢复 running**。

### 3. 接线（boot 真调用）

`src/stratix-gateway/service/boot.ts`：在装配 `evalLoops` 之后**同步真的调用一次** `evalLoops.reconcileInterrupted()`，
逐条落日志，并把结果以 `booted.evalLoopReconcile` 交出（可被调用方复核，不是「只实现未接线的方法」）。
对账失败只记日志不挡 boot（与快照恢复降级同口径）。

### 4. store 校验同步

`src/app/services/persistence/eval-optimize-loop-store-node.ts`：`validState` 增加 `driverAction` / `interruption`
形状校验（老审计没有 `interruption` 一律读作无中断，不误杀历史文件）。

## 所保证的边界（报告必须说明的部分）

- 「继续」的粒度是**既有状态机的 attempt 粒度**，不是阶段粒度：下一轮 attempt 从**最后已持久边界**
  （实施摘要 + 同一实现者 sessionId + 验证输出 + diff + 复核结论）继续，不重做已有持久证据的工作；
  但**实现者会被重新调用一次**（同一 session、同一 worktree、同一 branch）。
- **不可证明边界**（实施在途且未持久化结果）时**不提供**任何自动/显式的「直接重放」路径：
  `continue` 被状态机拒绝，必须由副驾先核对现场 diff（既有只读 diff / 现场路径），或明确 rework / abort。
- 对账本身**不**调用 diffReader，因此它**不**替副驾做现场核对；核对动作在循环之外由副驾完成，
  循环只保证「不给不可证明的边界提供盲重放入口」。
- 自动副驾确认在途被重启打断时，**不代外部 driver 决策**：内置副驾不会冒名，只把确认点交回当前活跃 driver。

## 真实测试结果（本轮实际运行，非转述）

| 命令 | 真实结果 |
| --- | --- |
| `npx jest src/app/__tests__/eval-optimize-loop.test.ts src/app/__tests__/eval-optimize-api.test.ts src/stratix-gateway/service/__tests__/boot.test.ts --runInBand` | 退出 0；**3 suites、28 tests 全部 passed**，0 snapshots。其中新增 task_250 用例 7 个（四类在途零副作用 / 自动确认幂等可结算 / continue-rework-abort 走既有状态机 / 超期超预算拒恢复 / 不可证明边界不盲重放 + 稳定状态零改动 / HTTP 结算 / boot 真对账）。 |
| `npx jest src/app/__tests__/persistence/task-orphan-reconcile.test.ts src/app/__tests__/eval-optimize-agent.test.ts src/app/__tests__/team-plan.test.ts src/hud/__tests__/task-board.test.ts --runInBand`（回归：本单原则上不改普通孤儿对账，但本轮**没有**改那段代码，仍跑一遍证明没回退） | 退出 0；4 suites、40 tests 全部 passed。 |
| `npm run typecheck` | 退出 0。 |
| `npm run typecheck:app` | 退出 0。 |
| `npm run typecheck:tests` | 退出 0。 |
| `npx eslint src/app/services/eval-optimize-loop.ts` | 退出 0；0 error 0 warning（无输出）。 |
| `npx eslint src/app/services/persistence/eval-optimize-loop-store-node.ts` | 退出 0；0 error 0 warning（无输出）。 |
| `npx eslint src/stratix-gateway/service/boot.ts` | 退出 0；0 error 0 warning（无输出）。 |
| `npx eslint src/app/__tests__/eval-optimize-loop.test.ts` | 退出 0；**0 error、1 warning**，warning 全文为 `File ignored because of a matching ignore pattern`（仓内 `.eslintrc.cjs` 的 `ignorePatterns` 含 `**/__tests__/**`，属仓内既有策略，不是本单引入的问题）。 |
| `npx eslint src/app/__tests__/eval-optimize-api.test.ts` | 同上：0 error、1 warning（同一 ignore-pattern 提示）。 |
| `npx eslint src/stratix-gateway/service/__tests__/boot.test.ts` | 同上：0 error、1 warning（同一 ignore-pattern 提示）。 |
| `git diff --check` | 退出 0，无输出。 |
| `git status --short` | 只有 6 个允许文件（见下）。 |

补充说明（不掩饰）：三个测试文件**无法**在本仓 ESLint 下得到 0 warning —— 仓内配置把 `**/__tests__/**`
排除在类型感知工程（`tsconfig.eslint.json` 继承 `tsconfig.json` 的 `exclude`）之外，
用 `--no-ignore` 强行 lint 会报 `Parsing error: ... none of those TSConfigs include this file`。
三个**源码**文件（真正承载实现的三处）是 0 error 0 warning。

## 改动文件（全部在合同允许清单内）

- `src/app/services/eval-optimize-loop.ts` —— 新增 `reconcileInterrupted`、中断阶段/原因类型、续办载荷、
  `applyDriverDecision` 的不可证明边界守卫。
- `src/app/services/persistence/eval-optimize-loop-store-node.ts` —— `driverAction` / `interruption` 形状校验。
- `src/stratix-gateway/service/boot.ts` —— 启动时真调用对账 + `booted.evalLoopReconcile`。
- `src/app/__tests__/eval-optimize-loop.test.ts` —— 5 个 task_250 用例（service 层）。
- `src/app/__tests__/eval-optimize-api.test.ts` —— 1 个 task_250 用例（HTTP 结算面）。
- `src/stratix-gateway/service/__tests__/boot.test.ts` —— 1 个 task_250 用例（开机真对账 + JSON 重读合法）。
- `reports/weak-model/task-250.md` —— 本报告。

未修改 `package-lock.json`、`.long-run-agent/`、`src/app/services/task-service.ts`、
`src/stratix-gateway/service/task-execution.ts`、任何 UI 文件。

## 未做事项与已知限制

- **没有**实现「同一 attempt 内从某阶段续跑」的阶段级恢复：既有状态机的续办粒度是 attempt，
  本单不新增第二份状态机/第二份真相（见上「所保证的边界」）。
- **没有**在重启后自动调用 diffReader 做现场核对（合同明确禁止对账过程调用 diffReader）；
  现场核对由副驾在循环之外完成。
- **没有**改 UI：HUD 的 `evaluationStatusLabel` 对 `needs_driver` 只区分「merge_confirmation」与「其他护栏决策」，
  对 `needs_human` 只特判 `max_attempts`；因此 `restart_interrupted` 在 HUD 上显示为通用文案
  （「待副驾确认 · 护栏决策」/「待人工 · 无活跃副驾或执行异常」），但**可读原因**（最后已持久边界、
  中断阶段、现场路径）由既有 HUD 渲染的 `driverAction.summary` / `humanAction.summary` 承载。UI 文件在禁改清单内，故未动。
- **没有**跑全量 Jest（只跑了合同要求的 3 个文件 + 4 个相关回归文件）；没有跑真实 CLI / 真实副驾 / 真实发布验证；
  测试中的 implementer/reviewer/verifier/diffReader/driverConfirmer 均为替身，不能冒充真实执行。
- **没有** push / PR / merge / rebase / amend；worktree 保留供副驾复核。

## 复核指引（副驾可自查的点）

1. `src/app/services/eval-optimize-loop.ts` 搜 `reconcileInterrupted`：确认它只读盘 + 写审计，
   不触碰 `options.implementer/reviewer/verifier/diffReader/driverConfirmer`，也不调用 `run`。
2. 搜 `禁止盲目重放`：确认不可证明边界下 `continue` 被状态机拒绝，而 `rework` / `abort` 仍可用。
3. `src/stratix-gateway/service/boot.ts` 搜 `自循环启动对账`：确认是**启动时同步调用**，不是游离的 `void`。
4. 重跑合同验收命令：`npx jest src/app/__tests__/eval-optimize-loop.test.ts src/app/__tests__/eval-optimize-api.test.ts src/stratix-gateway/service/__tests__/boot.test.ts --runInBand`（预期 3 suites / 28 tests passed）。
