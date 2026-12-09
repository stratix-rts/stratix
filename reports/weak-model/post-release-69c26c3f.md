# 发布验收报告 · master `69c26c3f`（task_249 审批 continuation 跨重启恢复 + task_251 repair-only）

- **执行者**：拾薪（Claude Code worker · 弱模型工程托底验证）
- **实际模型**：**MiniMax-M3.1-Flash**（本会话 system prompt 明示 "You are powered by the model MiniMax-M3.1-Flash"）。
  ⚠️ 环境里另有 `CLAUDE_CODE_SUBAGENT_MODEL=glm-5.3-flash` —— 那是**子代理**的默认模型配置，
  **不是本会话的模型**；按实记录，不把它写成本 worker 的模型，也不把本 worker 写成 Claude/Opus。
- **Harness**：Claude Code CLI（`claude -p <prompt> --output-format stream-json --verbose --permission-mode bypassPermissions`），
  由 Stratix 的 CLI transport 在 **bwrap PID namespace（`--unshare-pid`，`stratix-pid-guard`）** 内拉起。
- **分支**：`autopilot/post-release-69c26c3f-verify`
- **基线 commit**：`69c26c3f05ce95d5ed36ec4c09c543392390c4ff`（= master HEAD，`git -C /home/hotjp/Work/stratix-autopilot rev-parse HEAD` 同值）
- **worktree**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796529170765_1/worktree`
- **时间戳来源**：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T03:53:49Z`（= 11:53:49 CST）

---

## 0. 轮次与验收状态（如实记录）

| 项 | 事实 |
|---|---|
| 一次通过率 | **3/3 条验收命令首轮即通过**（jest / typecheck 三连 / `git diff --check`），本单**无返修** |
| 返修轮数 | **0** |
| 越界次数 | **0** —— 工作区最终只新增 1 个文件：`reports/weak-model/post-release-69c26c3f.md`（写范围 `allowed_paths` 唯一项） |
| 人工介入 | **0** |
| 禁止动作 | 未 push、未开 PR、未 merge / rebase / amend、未改主检出、未改任何业务源码或测试文件、未改 `package-lock.json`、未碰 `.long-run-agent/` |
| 本单性质 | **纯验收（read-only）单** —— 不实现功能，只复跑门禁 + 核对覆盖 + 留可追溯报告 |

> ⚠️ 本报告**不预写 G2 通过**：见 §3.3，G2 门由派发实例在本 worker 返回**之后**才在本 worktree 内执行。

---

## 1. 派发与基线核对（本单确实由新版 Stratix 实例派发执行）

不是"读了源码自称验证完成" —— 本单的派发链路可查：

| 证据 | 来源 | 实测值 |
|---|---|---|
| 任务 id | MCP `stratix_task_status` / `stratix_task_list`（`POST http://127.0.0.1:7724/mcp`） | `task_1796529170765_1` |
| 角色 / driver | 同上 | 角色 `拾薪`（`character_1796478825287_2`）；driver `external:xunji` |
| 实例 | 同上 | `wsp_sandbox` |
| 状态 | 同上（报告起草时） | `running` |
| worktree / 分支 / baseCommit | 任务信封 `workspace` | `/home/.../task_1796529170765_1/worktree` · `autopilot/post-release-69c26c3f-verify` · **`69c26c3f05ce95d5ed36ec4c09c543392390c4ff`** |
| 写范围 | 任务信封 `workspace.allowed_paths` / `forbidden_paths` | allowed = `["reports/weak-model/post-release-69c26c3f.md"]`；forbidden = `[".long-run-agent", "package-lock.json"]` |
| G2 验证命令 | 任务信封 `workspace.verification_commands` | 与本单合同列出的三条**逐字相同**（见 §3.1） |
| 主检出 HEAD | `git -C /home/hotjp/Work/stratix-autopilot rev-parse HEAD` | `69c26c3f05ce95d5ed36ec4c09c543392390c4ff` ✅ 与合同一致 |
| 本 worktree HEAD（动手前） | `git rev-parse HEAD` | `69c26c3f05ce95d5ed36ec4c09c543392390c4ff` ✅ |
| 进程形态 | `ps -eo pid,args` | `bwrap --unshare-pid … claude -p <本单 prompt> --output-format stream-json --verbose --permission-mode bypassPermissions`（`stratix-pid-guard`）⇒ **确由实例的 CLI transport 拉起** |

`git log --oneline -1`：`69c26c3f feat(eval-loop): add receipt repair-only for reviewer and driver (task_251) (#88)`
（其父 `9a4c7cb4 feat(task_249): persist approval continuations across restart (#87)` 即 task_249 的落地提交 —— 两条都在基线里。）

---

## 2. 读了哪些东西（不是只读报告）

- 报告：`reports/weak-model/task-249.md`、`reports/weak-model/task-251.md`（前序 worker 留档）
- 源码：
  - `src/app/services/task-service.ts`（2263 行）—— `hydrateAwaitingEntries`（:1261）/ `restoreApprovedEntry`（:1329）/
    `resolveContinuationLease`（:1365）/ `resumeApprovedTask`（:1745）/ `runContinuationInner`（:2107）
  - `src/app/services/task-continuation-store.ts`（227 行）—— 版本化记录 + `parseTaskContinuationEntry` 校验口径 + `safeContinuationTaskId`
  - `src/app/services/persistence/task-continuation-store-node.ts`（130 行）—— 原子写 + 路径安全闸
  - `src/stratix-gateway/service/task-execution.ts`（228 行）—— **生产组合根缺省接线**（:175-180、:218）
  - `src/app/services/task-workspace-lifecycle.ts`（83 行）/ `task-workspace-lifecycle-node.ts`（380 行）—— 租约 `restore` 接缝
  - `src/app/services/eval-optimize-loop.ts`（1774 行）—— `MAX_EVAL_REPAIR_ROUNDS=2`（:30）/
    `EvalOptimizeRepairableOutputError`（:392）/`reviewWithRepair`（:1101）/`requestDriver` 的 repair 通道（:1186）/
    `RepairExhaustedError`（:747）/ 四个审计事件词（:214-217）
  - `src/app/services/eval-optimize-agent.ts`（363 行）—— `reviewRepairPrompt` / 副驾 repair prompt / `driver_id` 身份校验（:195）
  - `src/stratix-gateway/service/boot.ts`（771 行）—— **生产 `driverConfirmer`**（:555-584）：修复轮换 prompt、
    唯一 requestId（:565-566）、外部 driver 不冒名（:558）、共享 deadline 夹取（:525-548）

---

## 3. 真实跑的门禁（本 worktree 实跑，非转述）

### 3.1 验收命令（与任务信封 `verification_commands` 逐字一致）

```bash
npx jest src/app/__tests__/task-service.test.ts src/app/__tests__/task-workspace-lifecycle.test.ts \
  src/app/__tests__/task-continuation-store-node.test.ts src/stratix-gateway/service/__tests__/task-execution.test.ts \
  src/app/__tests__/eval-optimize-agent.test.ts src/app/__tests__/eval-optimize-loop.test.ts \
  src/app/__tests__/eval-optimize-api.test.ts src/stratix-gateway/service/__tests__/boot.test.ts --runInBand

npm run typecheck && npm run typecheck:app && npm run typecheck:tests

git diff --check
```

### 3.2 实跑结果

| # | 命令 | 真实输出 | exit |
|---|---|---|---|
| 1 | 上述 jest（8 个文件，`--runInBand`） | `Test Suites: 8 passed, 8 total` / `Tests: 161 passed, 161 total` / `Snapshots: 0 total` / `Time: 14.105 s` | **0** |
| 2 | `npm run typecheck` | `> npm run build:task-engine && tsc --noEmit`，无诊断输出 | **0** |
| 3 | `npm run typecheck:app` | `> npm run build:task-engine && tsc -p tsconfig.app.json --noEmit`，无诊断输出 | **0** |
| 4 | `npm run typecheck:tests` | `> npm run build:task-engine && tsc -p tsconfig.test.json --noEmit`，无诊断输出 | **0** |
| 5 | `git diff --check` | 无输出（无空白错误） | **0** |

- 8 个 suite 全部 PASS，含 `task-continuation-store-node`（6 例）、`task-service`（含 task_249 段）、
  `task-workspace-lifecycle`、`task-execution`、`eval-optimize-agent`、`eval-optimize-loop`、
  `eval-optimize-api`、`boot`（含 task_251 的 2 例）。
- **资源纪律**：jest 恒 `--runInBand`；jest → 三向 typecheck **全程串行**，全程**没有任何两个 CPU 密集任务并行**；
  未跑全量 lint、未跑全仓全量 Jest。
- `npm run typecheck*` 会先跑 `build:task-engine`（产物在 `packages/task-engine/dist/`）——
  实测该产物**未进入 `git status`**（已忽略），不构成越界。

### 3.3 G2 结果（如实，不预写通过）

| 项 | 事实 |
|---|---|
| G2 是什么 | Stratix 任务收尾时在 worktree 内**真实逐条执行** `verification_commands` + 校验写范围（forbidden 优先）的那道门；结果落到任务信封的 `g2` / `writeScope` / `verification` 字段 |
| 本单的 G2 命令 | 与 §3.1 **逐字相同**（取自任务信封 `workspace.verification_commands`，非我自拟） |
| 报告起草时的信封状态 | `status = running`，`g2 = null`、`verification = null`、`writeScope = null` |
| 结论 | **G2 在本 worker 返回之后才由派发实例执行** —— 本报告落盘时**尚不存在** G2 的最终判定值，**故此处不写"通过"**。本报告能提供的是：(a) G2 将要跑的三条命令的**本地实跑结果已全绿**（§3.2）；(b) 写范围只有一个允许文件，我**只新增了那一个文件**（§4），既不触碰 forbidden 路径，也不越 allowed 路径 |
| 待派发实例判定 | G2 的 `exitCode` / `passed` / `writeScope` 最终值以任务信封为准 —— 本报告**不代判** |

---

## 4. 覆盖核对（逐条对照合同第 3 项）

### 4.1 task_249：service 组合根缺省接 Node continuation store

- **源码**：`task-execution.ts:175-180` —— `deps.continuationStore ?? createNodeTaskContinuationStore({ dataDir, ... })`，
  并在 :218 传给 `createTaskService`。⇒ **生产组合根确实接了真实 Node store**，不是"只定义未接线"。
- **用例**：`task-execution.test.ts:495`「组合根缺省接真实 Node store：挂起落盘，重建执行环后批准仍能续发」
  —— 断言**落盘产物真的在盘上**：`expect(existsSync(path.join(dataDir,'task-continuations',`${task.id}.json`))).toBe(true)`（:547），
  重建执行环后 `isBusy('ch-plan') === true`（占位回来）、`prompts[1] === '计划已批准，按计划执行。'`（短续段，只发一次）、
  批准后该文件 `existsSync(...) === false`（凭据被消费）。**跑的是生产组合根函数 `createServiceTaskExecution`，不是 helper。**

### 4.2 TaskService 重建后：审批占位 / 同一 worktree / 重复 approve 只续发一次 / 损坏记录诚实 failed

| 合同要求 | 对应用例（真实测试名） | 关键断言 |
|---|---|---|
| 重建后审批占位 | `task-service.test.ts:1563`「完整 TaskService 重建：批准只续发一次，kind/cwd/branch/baseCommit/session/引用/进程环境与重启前一致」 | 重启后 `restarted.isBusy('ch-3') === true`（:1627）；`factory.calls` 恰好 1 次（:1633） |
| **同一 worktree** | 同上 | `call.options.cwd === '/tmp/fake-worktree'`（:1638）；`executionEnvironment` 全等（:1639-1642）；租约**从登记处找回**：`lifecycle.restored[0]` 与首轮同 taskId/目录/分支/基点（:1645-1651）—— **不是新建第二套 worktree** |
| 重复 approve 只续发一次 | `task-service.test.ts:1746`「重复 / 并发批准只续发一次（续发闸 + 记录消费）」 | 批准后再 `emitWorldEvent({type:'task.approved'})` 两次 ⇒ `h.calls` 恰好 2（计划轮 + 一次续段）、`settled` 恰好 1 条（:1764-1768） |
| 损坏记录诚实 failed | `task-service.test.ts:1821`「续段记录损坏（坏 JSON）：零 transport spawn，任务诚实 failed 且原因可读」 | 状态 `failed`、`output` 含「审批续段记录不可用」且含 `JSON`、**`factory.calls` 长度 0**（:1857）；另有关键的一条：未知版本（:1860）与**租约恢复不了**（:1894）同样零 spawn + 诚实 failed |

补充覆盖（同一 describe 内，均实跑通过）：无 session 时用**持久**原 prompt+plan+引用块重讲（:1662）、
恢复后同角色新任务仍排队（:1705）、驳回只收尾一次（:1771）、归属移动强制停止（:1801）、
**开机顺序**（service 先于 world restore 启动时首个入口触发水合，:1936）、
渲染侧降级（未接 store 的宿主重启后诚实 failed，:1516）。
租约侧的 Node 实现另有真实 git 仓库用例：`task-workspace-lifecycle.test.ts:478`
「task_249：从登记处恢复同一个 active 租约；恢复后的 settle / reviewDelivery 仍幂等，不新建第二套 worktree」。

### 4.3 task_251：reviewer 与 ui-copilot driver 的 repair-only **真正在生产 boot 组合根接线**

- **源码**：`boot.ts:555-584` 是生产 `driverConfirmer`；:560-562 修复轮只换 prompt
  （`buildEvalOptimizeDriverDecisionRepairPrompt`），:565-566 requestId 每次唯一（带 `_repairN`），
  :558 `if (input.driverId !== DEFAULT_TASK_DRIVER || !copilotSession) return null;`（外部 driver 不走内置副驾），
  :525-548 `sendCopilotWithinDeadline` 把扣减后的 `remainingMs` 接到 AbortSignal。
  复核侧在 `eval-optimize-loop.ts:1101 reviewWithRepair`（与副驾侧 :1186 同款，共享同一 `runPhase` 与剩余预算）。
- **用例**：`boot.test.ts:146`「reviewer 与 ui-copilot driver 的坏回执都被有限修复，最终只结算一次确认」
  —— 走 `bootStratixService(...)` **生产装配**（生产 evalAgent + 生产 driverConfirmer + 生产常驻副驾 session），
  不是游离 helper。断言：`reviewCalls === 2`（初次坏 + 一次修复）、复核两轮 `sessionId` 为 `null → 'sess-review-1'`
  （**同 session**）、修复 prompt 含 `[STRATIX_REVIEW_REPAIR]`；`copilotCalls === 2` 且副驾 prompt 含
  `[STRATIX_DRIVER_CONFIRMATION]` → `[STRATIX_DRIVER_REPAIR]`；常驻副驾历史里有 **2 个唯一 requestId** 且含 `_repair1`；
  **`state.confirmations` 恰好 1 条**、`state.attempts` 恰好 1 条**（implementer 只跑一次）**、
  `review_repair_attempted` / `driver_repair_attempted` 审计各恰好 1 条。

### 4.4 implementer 仅一次 / 同 session / diff 不变

- `eval-optimize-agent.test.ts:416`「task_251：reviewer 初次坏 JSON、第一次 repair 合法 ⇒ implementer 只调 1 次、reviewer 两轮同一 session、diff 逐字节不变」
  —— `implementSpawns` 长度 **1**；复核两轮 `sessionId` `null → 'sess-review-1'`；
  **修复前后 worktree 快照逐字节相等**（`expect(snapshots[1]).toBe(snapshots[0])`，:450）；
  `state.attempts` 长度 1；修复 prompt **不含** `PROJECT-GOAL-XYZ` / `PARENT-CONTRACT` / `implementation_summary` /
  `verification_passed` / `result.txt` / `你是独立复核者`（只含格式错误 + 有界原输出 + 原 JSON 合同）；
  修复轮 spawn 选项形状与初次**完全相同**（只多一个 `sessionId`）、`maxOutputEvents`/`timeoutMs` 不放大；
  坏输出那一轮用量照记（`budget.usedOutputEvents === 5`）。
- 其它 task_251 用例（均实跑通过）：连续坏到上限 ⇒ 不重跑 implementer、保留实现/验证/diff、
  `needs_human` + `review_failed`（:497）；第二次 repair 才合法（:545）；
  **传输失败（非零退出/错误事件）不是格式修复机会**（:569）；不同 attempt 的 reviewer 仍独立（:607）；
  副驾侧：坏回执有限修复只结算一次确认（`eval-optimize-loop.test.ts:1090`）、用尽则保留确认点不伪造决策（:1140）、
  共享 deadline 与剩余预算（:1185）、修复中 halt 立即生效（:1234）。

### 4.5 外部 driver 不被内置副驾冒名

- **用例**：`boot.test.ts:269`「活跃 driver 是外部 agent 时内置副驾一次都不被调用，确认点保留给外部 driver」
  —— 活跃 driver = `external:openclaw` ⇒ **`copilotCalls === 0`**（内置副驾一次都没被调用，更没替它做修复）；
  `state.status === 'needs_driver'`；`driverAction` 匹配 `{driverId:'external:openclaw', reason:'merge_confirmation', automatic:false}`。
- **源码侧两道保险**：`boot.ts:558`（非 `ui-copilot` 直接 `return null`）；
  `eval-optimize-agent.ts:195` `if (decision.driver_id !== expectedDriverId) throw new Error('活跃副驾决策的 driver_id 不匹配')`。

---

## 5. 范围与最终状态

```
$ git status --short            # 动手后、提交前
?? reports/weak-model/post-release-69c26c3f.md
```

- 本单**只新增 1 个文件**：`reports/weak-model/post-release-69c26c3f.md` ——
  正是任务信封 `allowed_paths` 的**唯一**项；**未触碰** `forbidden_paths`（`.long-run-agent`、`package-lock.json`）。
- **未改任何业务源码或测试文件**（`git diff --stat` 除本报告外为空）。
- **未改主检出** `/home/hotjp/Work/stratix-autopilot`（只做了一次 `git -C … rev-parse HEAD` 只读核对）。
  说明：该主检出里存在 `.github/agents/`、`.github/hooks/`、`.github/skills/`、`.stratix/`、`scripts/__pycache__/`
  若干未跟踪目录，**mtime 均为 2026-12-05**（早于本单）⇒ **不是本单产生**，本单也未动它们。
- **未 push、未开 PR、未 merge / rebase / amend**；worktree 保留供复核。
- 提交：本分支上的**单个**语义完整提交（含本报告本身）⇒ 提交哈希由内容决定、**不在报告内自引用**，
  以 `git log -1 --format='%H %s' autopilot/post-release-69c26c3f-verify` 复核为准。

---

## 6. 明确**未做**的事（如实记录，不外推）

1. **未做真实外部模型回执**：jest 里的 implementer / reviewer / verifier / diffReader / driverConfirmer /
   常驻副驾 transport **全是替身**（fake / 脚本化 generator）。本次验收证明的是**接线与语义正确**，
   **不能**说成"真实 CLI / 真实副驾跑出的回执"。真实 CLI 未拉。
2. **未做真实进程 kill 重启验证**：task_249 的"跨重启"由**单进程内重建 `TaskService` 实例**
   （同一持久 store + 同一 core 状态）覆盖，**没有**真的 kill 一个 service 进程再拉起来。
   task_251 侧的 "重启" 由 `boot.test.ts` 里的 task_250 对账用例间接覆盖，同样**不是**真进程重启。
3. **未跑全仓全量 Jest**（只跑合同指定的 8 个文件 = 161 tests）；**未跑全量 ESLint**
   （本单无源码改动，且仓内 `.eslintrc.cjs` 的 `ignorePatterns` 排除 `**/__tests__/**`）。
4. **未验证渲染进程侧**：`src/app/main/main-entry.ts` 不注入 store（不在 task_249 写范围），
   渲染侧仍是内存挂单表、重启即丢 —— 本次验收只覆盖 **service 进程**那一侧。
5. **未做副驾通道的真实用量记账**：常驻副驾通道没有真实 usage 字段，修复轮**不记账、不折算 token/费用**
   （"缺省即缺省"，不是"成本为 0"）。真实 token/费用账属 P1-2，不在 task_251 范围。
6. **未改任何 UI**：HUD 的 evaluation 状态标签未新增状态词（修复不新增 loop 状态）。
7. **未把 G2 判成通过**（见 §3.3）—— G2 的最终判定值由派发实例在本 worker 返回后产出。

---

## 7. 复核指引

1. `git log -1 --format='%H %s' autopilot/post-release-69c26c3f-verify` —— 本报告所在的唯一提交。
2. 重跑 §3.1 三条命令（预期：jest `8 suites / 161 tests passed`；三条 typecheck 全 exit 0；`git diff --check` 无输出）。
3. `src/stratix-gateway/service/task-execution.ts` 搜 `createNodeTaskContinuationStore` —— 确认生产组合根缺省接线。
4. `src/stratix-gateway/service/boot.ts` 搜 `_repair${input.repair.number}` 与 `input.driverId !== DEFAULT_TASK_DRIVER`
   —— 确认唯一 requestId 与外部 driver 不冒名。
5. `src/app/services/eval-optimize-loop.ts` 搜 `MAX_EVAL_REPAIR_ROUNDS` —— 确认初次之外最多 2 次修复。
6. `git status --short` —— 应只含本报告（或提交后为空）。
