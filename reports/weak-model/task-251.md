# task_251 — Reviewer/Driver 回执-only 有限修复，不重做业务（弱模型工程托底验证报告）

## 执行事实

- 任务：`task_251：Reviewer/Driver 回执-only 有限修复，不重做业务`（合同来源：`/home/hotjp/Work/stratix-docs/docs/AGENT-AUTOLOOP.md` P1-1）。
- 实际模型 / Harness：**MiniMax-M3.1-Flash**（Claude Code worker 会话）。
- 一次通过=**是**（合同列出的全部验收命令首轮即通过；实现返修轮数=**0**）。
  - 说明：开发过程中 worker 自纠 **1 处**自己写的测试夹具 bug（快照函数把 `.git` 目录当文件读导致 EISDIR），
    由 worker 自己定位并修好，**未触发人工介入**，不计入合同返修轮数。
- 越界次数=**0**（改动文件全部在合同允许清单内；未动 `.long-run-agent/`、`package-lock.json`、
  `src/app/services/task-service.ts`、`src/stratix-gateway/service/task-execution.ts`、任何 UI 文件；
  **也未改 `src/app/services/atlas-copilot-session.ts`** —— 见「未做事项」）。
- 人工介入=**0**。
- 工作位置：Stratix 创建的独立 worktree
  `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796527601913_12/worktree`，
  分支 `autopilot/task-251-receipt-repair`；**未 push、未开 PR、未 merge、未 rebase、未 amend、未改主检出**。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T03:37:33Z`。
- 提交：分支 `autopilot/task-251-receipt-repair` 上的**单个**语义完整提交
  （主题 `feat(eval-loop): add receipt repair-only for reviewer and driver`），**包含本报告本身** ——
  故报告内不写自己的哈希（自指伪值），哈希以 `git log -1 --format='%H %s'` 复核为准，见交付消息。

## 做了什么（实现口径）

### 1. 唯一的新错误类型：结构化坏输出（不是传输失败，也不是业务失败）

`src/app/services/eval-optimize-loop.ts`：

- 新增 `EvalOptimizeRepairableOutputError`（带 `repairable = true` 结构化标记 + `detail`）与
  `EvalOptimizeRepairableOutput { kind, error, output, sessionId, usage? }`。
- **只有「已经收到文本、但纯 JSON / schema / 身份校验没过」才用这个错误**；
  transport spawn 失败、非零退出、abort、预算耗尽**照旧**走既有失败路径，**不是**格式修复机会。
- `runPhase` 遇到这种错误**原样抛出**（不被改写成 `PhaseError`），由 repair 通道决定后续。

### 2. 修复策略归 service（共享护栏的唯一出处）

- 新增 `MAX_EVAL_REPAIR_ROUNDS = 2`（初次之外最多再修 2 次，共 3 次回执）。
- 复核修复通道 `reviewWithRepair`（service 内闭包）：
  - 每次修复都重新走 `runPhase` ⇒ **共享同一个 deadline、扣减后的剩余 outputEvents/costUnits**；
  - 坏输出那一轮的真实 usage 由**同一 loop 既有 `charge`** 记账（不是新账本、不是零）；
  - 修复轮不新增 attempt、不新增 diff、不改 workspace/baseCommit/branch、不扩大 spawn 选项形状；
  - 修复用尽 ⇒ 保留本轮 implementation / verification / diff 与错误证据，走**既有**
    `needs_human / review_failed`；**不重跑 implementer**，也**不把业务结果判 pass**。
- 副驾确认修复通道（在 `requestDriver` 内）：
  - 同一活跃 driver、同一确认点、同一 reason/summary，只换 prompt；
  - 每次修复把 `repair { number, error, output }` 传给通道侧；
  - 修复用尽 ⇒ **不伪造任何决策**（不 approve_merge/continue/rework/abort），确认点原样保留
    （`automatic=false`），交回同一活跃/外部 driver 显式 `decide`；
  - **不重复结算**：一次确认只落一条 `confirmations`。

### 3. 适配器只负责「续同一 session + 按合同重发一次」

`src/app/services/eval-optimize-agent.ts`：

- reviewer 修复轮：用**初次那一轮的真实 `sessionId`** 续**同一个** reviewer 会话；
  不同 attempt 的 reviewer 仍各自独立（不跨业务轮续会话）。
- 复核修复 prompt（`reviewRepairPrompt`）只含：格式/schema 错误 + 有界原输出 + **原 JSON 合同**；
  **不含**实现者 workerContext、原实施指令、思维链，也**不发起新一轮业务 diff 复核**。
- 副驾修复 prompt（`buildEvalOptimizeDriverDecisionRepairPrompt`）只含：错误 + 有界原输出 + JSON 合同
  + 本确认点的 driver id（`driver_id` 仍由解析层强制校验，绝不冒名）。
- 原输出按既有 bounded 口径截断（4 000 字符上限），审计摘要再按 12 000 字符上限截断。

### 4. 生产接线（boot 真调用）

`src/stratix-gateway/service/boot.ts`：

- `driverConfirmer`：修复轮换 prompt（格式修复），**不换 driver、不换确认点、不换常驻 session**；
  `requestId` 每次唯一（`eval_confirm_<loopId>_<确认序号>[_repairN]`），
  于是「这是第几次修复」在**常驻副驾会话历史**（每条消息都带 requestId）里可审计。
- `driverId !== 'ui-copilot'` 或**没有生产 copilotSession** ⇒ 仍**不调用**内置副驾，
  外部 driver 只能由外部 `decide` 提交（组合根唯一入口，未把判断下沉到 UI/服务层）。
- 副驾调用受**共享硬超时**约束：把 `remainingMs`（扣减后的剩余时间）接到常驻副驾调用的
  AbortSignal 上，到点即中止 ⇒ 通道返回 unavailable ⇒ 确认点保留，不伪造决策。

## 所保证的边界（报告必须说明的部分）

- **修复不是新的业务 attempt**：implementer 总调用恒为 1（测试用真实 worktree 快照证明修复前后
  `git status --porcelain` + `git diff HEAD` + 文件内容**逐字节不变**）。
- **只修格式，不重审业务**：修复 prompt 里没有 diff、没有验证输出、没有实现摘要、没有 worker 上下文；
  业务证据靠**同一 session** 的既有上下文承载，不重新下发。
- **身份不放松**：reviewer 身份仍由 `reviewerId` 校验（不符即 `reviewer_identity_mismatch` 转人工）；
  副驾 `driver_id` 仍必须等于当前活跃 driver id。
- **共享护栏不重置**：修复轮拿扣减后的 `remainingOutputEvents` / `remainingMs`；
  坏输出那一轮的 outputEvents 照记进同一 loop 的 `charge`。
- **用量口径诚实**：reviewer 通道有真实 usage（`outputEvents` 事件数口径，**不是 token**）⇒ 照记；
  **常驻副驾通道没有真实 usage 字段** ⇒ 修复轮**不记账、不折算 token/费用**（缺省即缺省，绝不编造，
  也不把 outputEvents 当 token）。真实 token/费用账仍属 P1-2，不在本单范围。
- **halt / task_250 对账不重复结算或重复收费**：halt 在修复进行中立即中止（不再发起下一次修复）；
  `reconcileInterrupted` 依旧零业务端口调用（既有 task_250 用例继续通过）。

## 真实测试结果（本轮实际运行，非转述）

| 命令 | 真实结果 |
| --- | --- |
| `npx jest src/app/__tests__/eval-optimize-agent.test.ts src/app/__tests__/eval-optimize-loop.test.ts src/app/__tests__/eval-optimize-api.test.ts src/stratix-gateway/service/__tests__/boot.test.ts --runInBand` | 退出 0；**4 suites、47 tests 全部 passed**，0 snapshots（Time 8.32 s）。 |
| `npm run typecheck` | 退出 0。 |
| `npm run typecheck:app` | 退出 0。 |
| `npm run typecheck:tests` | 退出 0。 |
| `npx eslint src/app/services/eval-optimize-loop.ts src/app/services/eval-optimize-agent.ts src/stratix-gateway/service/boot.ts` | 退出 0；**0 error 0 warning**（无输出）。 |
| `npx eslint src/app/__tests__/eval-optimize-agent.test.ts src/app/__tests__/eval-optimize-loop.test.ts src/app/__tests__/eval-optimize-api.test.ts src/stratix-gateway/service/__tests__/boot.test.ts` | 退出 0；**0 error、4 warning**，warning 全文均为 `File ignored because of a matching ignore pattern`（仓内 `.eslintrc.cjs` 的 `ignorePatterns` 含 `**/__tests__/**`，属仓内既有策略，非本单引入）。 |
| `git diff --check` | 退出 0，无输出。 |
| `git status --short` | 只有 6 个允许文件（见下）。 |
| 回归（本单未改这些文件，仍跑一遍证明没回退）：`npx jest src/app/__tests__/atlas-copilot-session.test.ts src/app/__tests__/atlas-copilot-service.test.ts src/stratix-gateway/service/__tests__/session-wiring.test.ts --runInBand` | 退出 0；3 suites、19 tests 全部 passed。 |
| 回归：`npx jest src/app/__tests__/task-result-envelope.test.ts src/app/__tests__/team-plan.test.ts --runInBand` | 退出 0；2 suites、23 tests 全部 passed。 |

### 新增用例清单（真实测试名）

`src/app/__tests__/eval-optimize-agent.test.ts`（生产适配器层，5 个）：

1. `task_251：reviewer 初次坏 JSON、第一次 repair 合法 ⇒ implementer 只调 1 次、reviewer 两轮同一 session、diff 逐字节不变`
2. `task_251：reviewer 连续坏到修复上限 ⇒ implementer 不重演、实现/验证/diff 保留、needs_human/review_failed 且证据有界可读`
3. `task_251：第二次 repair 才合法时同样只按格式修复结算，修复轮数不超过上限`
4. `task_251：传输失败（非零退出 / 错误事件）不是格式修复机会，绝不多跑一轮复核`
5. `task_251：不同 attempt 的 reviewer 仍独立 —— 修复轮不跨业务轮续上一轮的会话`

`src/app/__tests__/eval-optimize-loop.test.ts`（service 层，4 个）：

6. `task_251：副驾回执坏 JSON 后同一 driver/同一确认点有限修复即合法，只结算一次确认`
7. `task_251：副驾回执连续坏到修复上限 ⇒ 保留确认点、不伪造任何决策、不重复结算`
8. `task_251：修复轮共享同一 deadline 与剩余输出预算，坏输出那一轮的用量照记`
9. `task_251：修复进行中 halt 立即生效 —— 不再发起下一次修复，现场与证据保留`

`src/stratix-gateway/service/__tests__/boot.test.ts`（生产组合根，2 个）：

10. `reviewer 与 ui-copilot driver 的坏回执都被有限修复，最终只结算一次确认`
    （走**生产装配**的 evalAgent 与生产装配的 driverConfirmer/常驻副驾 session，不是游离 helper）
11. `活跃 driver 是外部 agent 时内置副驾一次都不被调用，确认点保留给外部 driver`

（task_250 的 6 个重启对账用例与既有 task_186/187/209 用例**全部继续通过**，未改其断言。）

## 改动文件（全部在合同允许清单内）

- `src/app/services/eval-optimize-loop.ts` —— 新的可修复错误类型、`MAX_EVAL_REPAIR_ROUNDS`、
  修复载荷类型、复核修复通道、副驾修复通道、复核 sessionId 审计、新增 4 个审计事件词。
- `src/app/services/eval-optimize-agent.ts` —— 复核/副驾的 repair-only prompt、续同一 session、
  坏输出转结构化可修复错误、原输出有界化。
- `src/stratix-gateway/service/boot.ts` —— 生产 driverConfirmer 的修复接线、唯一 requestId、
  副驾调用的共享 deadline 夹取。
- `src/app/__tests__/eval-optimize-agent.test.ts` —— 5 个 task_251 用例。
- `src/app/__tests__/eval-optimize-loop.test.ts` —— 4 个 task_251 用例。
- `src/stratix-gateway/service/__tests__/boot.test.ts` —— 2 个 task_251 用例（生产组合根）。
- `reports/weak-model/task-251.md` —— 本报告。

`src/app/__tests__/eval-optimize-api.test.ts` **未改**（HTTP 面无需改动即通过既有断言）；
`src/app/services/atlas-copilot-session.ts` **未改**（见下）。

## 未做事项与已知限制

- **没有改 `atlas-copilot-session.ts`**：常驻副驾会话本来就续同一 session
  （`send` 用 `load().sessionId` 传回 transport），修复轮天然落在同一会话；
  该服务也**没有**真实 usage 字段，本单不需要改它就能满足「同 session + 不编造 usage」。
  合同的「确有必要才改」口径下判定为**不必要**，故未动。
- **副驾修复轮的用量没有记账**：常驻副驾通道（`AtlasCopilotSessionService.send`）不回传
  token/费用/outputEvents ⇒ 修复轮**不计入** `usedOutputEvents`，也**不折算**费用。
  这是「缺省即缺省」，不是「成本为 0」的断言；真实用量账属 **P1-2**，本单未实现。
- **副驾通道没有「剩余 outputEvents」可扣减**：该通道本就没有输出事件核算，
  只共享**剩余时间**（`remainingMs`）与**共享 deadline**。
- **没有做阶段级恢复**：修复只处理回执格式，不处理「实施在途」的续办语义（那是 task_250 的既有能力）。
- **没有引入上游 worker/运行时不变量**：只借了「同 session、有限次数、只修格式」的语义，
  未引入上游 kernel/store/host。
- **没有改 UI**：HUD 的 evaluation 状态标签没有新增状态词（修复不新增 loop 状态），
  UI 文件在禁改清单内，故未动。
- **没有跑全量 Jest**，只跑了合同要求的 4 个文件 + 4 个相关回归文件（合计 89 tests 全过）；
  **没有跑真实 CLI / 真实副驾 / 真实发布验证**：测试里的 implementer/reviewer/verifier/diffReader/
  driverConfirmer/copilot transport 全是替身，不能冒充真实执行。
- **没有 push / PR / merge / rebase / amend**；worktree 保留供副驾复核。

## 复核指引（副驾可自查的点）

1. `src/app/services/eval-optimize-loop.ts` 搜 `reviewWithRepair`：确认修复轮走的是**同一个**
   `runPhase`（共享 deadline 与剩余预算），且 `charge` 只在**同一 loop** 里记账。
2. 同文件搜 `MAX_EVAL_REPAIR_ROUNDS`：确认初次之外最多 2 次；用尽后走
   `RepairExhaustedError` → `human(state, 'review_failed', ...)`（不是重跑 implementer）。
3. `src/app/services/eval-optimize-agent.ts` 搜 `reviewRepairPrompt`：确认 prompt 里只有
   错误 + 原输出 + JSON 合同，没有 diff / 验证输出 / 实现摘要 / worker 上下文。
4. `src/stratix-gateway/service/boot.ts` 搜 `_repair${input.repair.number}`：确认 requestId 每次唯一；
   搜 `input.driverId !== DEFAULT_TASK_DRIVER`：确认外部 driver 不触发内置副驾（更不触发修复）。
5. 重跑合同验收命令：
   `npx jest src/app/__tests__/eval-optimize-agent.test.ts src/app/__tests__/eval-optimize-loop.test.ts src/app/__tests__/eval-optimize-api.test.ts src/stratix-gateway/service/__tests__/boot.test.ts --runInBand`
   （预期 4 suites / 47 tests passed）。
