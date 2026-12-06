# 交付报告 · task_249 · 审批 continuation 跨重启持久恢复（R2 带差异返修）

- **执行者**：拾薪（Claude Code worker · 弱模型工程托底验证）
- **真实模型**：**MiniMax-M3.1-Flash**（本次会话的实际 harness 模型，非 glm / 非 Claude Opus —— 按实记录，不美化）
- **Harness**：Claude Code CLI（agent 循环由 Claude Code 承载；被测代码的 worker 侧是假 transport，未拉真 CLI）
- **分支**：`autopilot/task-249-approval-continuation-r2`
- **基线 commit**：`20706702accc0347894f7be9b56f1e63c56069e4`（= R1 首轮 WIP `chore(stratix): WIP task_1796526232172_6`）
- **worktree**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796526593262_9/worktree`
- **报告时间**：2026-12-06 11:22 CST 起草 / 11:26 CST 提交前复跑门禁后定稿（均为系统 `date` 读取）

---

## 0. 轮次与验收状态（如实记录）

| 项 | 事实 |
|---|---|
| 一次通过率 | **0/2** —— 本单**不是一次通过**。R1（信封 `task_1796526232172_6`）**G2 `verification_failed`**，未达可合并交付；本轮是 **R2 带差异返修** |
| R1 实情（如实，不美化） | 首轮只改了 5 个源码文件：`task-service.ts` 仅 +7 行 import，**没有任何 store 依赖 / 保存 / 恢复 / 消费 / busy 逻辑**；`task-execution.ts` **完全未接** Node store；**没有新增或更新任何测试**，**没有 `reports/weak-model/task-249.md`**。R1 的 Jest / typecheck 虽返回 0，但那只证明"没写错"，不证明"功能存在"；R1 的 ESLint 因必需的 `task-continuation-store-node.test.ts` 不存在而 exit 2 |
| 本轮返修轮数 | **1**（R2 是第 2 轮；本轮内无再返修） |
| 越界次数 | **0** —— `git status --short` 最终只含 9 个路径，全部在派单允许的写范围内（见 §4） |
| 人工介入 | **0** |
| 禁止动作 | 未 push、未开 PR、未 merge / rebase、未写主检出、未写 `.long-run-agent/`、未改依赖与 lockfile、未改 `boot.ts` / `eval-optimize-loop.ts` / 任何 UI 文件 |

> ⚠️ **本报告不预写父会话验收通过**：§3 的结果全部是本 worktree 的真实实跑输出；
> 是否验收通过由父会话终审判定。

---

## 1. 本单是什么

修 `src/app/services/task-service.ts` 里 `awaitingTasks` 只是**内存 Map**的缺口：
plan-first 任务的计划轮挂起后，驱动上下文（kind / sessionId / referenceBlock / 原指令 /
计划 / worktree 租约）只活在内存里 ⇒ 进程一重启，库里的 `awaiting_approval` 快照还在（审计可见），
但**批准时没人能续发**。

按 `/home/hotjp/Work/stratix-docs/docs/AGENT-AUTOLOOP.md` **P0-1** 实现：
在现有 TaskService、任务执行环、worktree 租约与 core 状态机内**持久化并恢复审批续段**。
不引入上游中台、不调用 LRA 进程/CLI、不改变 failed 终态与普通孤儿对账纪律。

术语沿用：`AgentKind`、`TransportEvent`、`CharacterTask` / `CharacterView`、`awaiting_approval`、
`TaskWorkspaceLease` / `TaskWorkspaceLeaseRef`、`TASK_APPROVAL_RESUME_PROMPT`。

---

## 2. 实现（逐条对派单）

### 2.1 版本化的持久记录 + 同步 store 端口（R1 草稿已存在，本轮加固）

`src/app/services/task-continuation-store.ts`（R1 已有骨架，本轮**加固校验口径**）：

- 记录形状：`version=1`、`taskId`、`characterId`、`kind`、`sessionId`、`referenceBlock`、
  `prompt`、`plan`、`workspaceLeaseRef`、`state`、`createdAt`。
- 本轮**新加 / 收紧**的三条校验（R2 返修单点名的"草稿必须复核"）：
  1. `kind` 必须是**真实词表**里的 agent 种类（`isBindableAgentKind`），不再是任意字符串；
  2. 正文 `taskId` 必须与**文件名推导的 taskId** 一致 —— 不一致 = 文件被改名/塞错位置 ⇒ 损坏；
  3. `workspaceLeaseRef.taskId` 必须等于记录 `taskId`（租约指到别的任务上 = 恢复出来的目录不是这条任务的）。
- `workspaceLeaseRef.executionEnvironment` 改为**必填**（缺字段 ⇒ 不可恢复 ⇒ 损坏）。
- 版本演进只靠版本号：旧版本文件**不猜、不自动迁移** ⇒ 读出来"不认识" ⇒ 对应任务诚实 failed。

`src/app/services/persistence/task-continuation-store-node.ts`（R1 已有，本轮加固）：

- 落盘位置 `<dataDir>/task-continuations/<taskId>.json`，**原子写**（同目录临时文件 + rename）。
- `save` 先过路径安全闸（`safeContinuationTaskId`，白名单 `[A-Za-z0-9_-]+`）⇒ taskId 不能带 `..` / `/`。
- `remove` 对非法 taskId **不再抛**（收尾路径不能被清理动作打断；写出去时就被闸拦过，本来就没有对应文件）。
- `get` 对非法 taskId 返回 invalid + 原因，而不是抛异常。

### 2.2 TaskService 接入（本轮主体，R1 完全缺失）

`src/app/services/task-service.ts`：

| 改动 | 位置 | 说明 |
|---|---|---|
| `TaskServiceDeps.continuationStore?` | deps | **可选端口**：注入 ⇒ 跨重启可续办；未注入 ⇒ 旧降级（渲染进程侧行为逐字节不变，**不假装已持久化**） |
| `AwaitingEntry` 扩展 | 挂单表 | 加 `workspaceLeaseRef` / `prompt` / `plan`（重讲兜底与跨重启找回用） |
| `saveContinuationRecord` | 新增 | 挂起形成的**同一拍同步写**（进程随时可能被杀，异步写会丢窗口）；写失败只记日志 |
| `consumeContinuationRecord` | 新增 | 批准开始续段 / 驳回 / 外部收尾各删**一次** |
| `hydrateAwaitingEntries` | 新增 | **按需水合**（见 §2.3） |
| `restoreApprovedEntry` | 新增 | 批准路径的**定点恢复**（见 §2.4） |
| `resolveContinuationLease` | 新增 | 内存里有租约就用内存的；只有引用就**从 task-workspaces 登记处找回同一个 active 租约**；找不回 ⇒ 诚实失败 |
| `releaseBusy` + `hasAwaitingHold` | 新增 | 释放执行位前先看**该角色是否还压着审批挂单**（否则恢复出来的占位会被别的轮次收尾顺手抹掉 ⇒ 排队的下一条就越过了还等着批准的挂单） |
| `continuingTasks` 闸 | 新增 | 重复 / 并发批准**只续发一次** |
| `resumeApprovedTask` | 改写 | 先水合 → 查挂单（无则定点恢复）→ **先消费记录再续发** → 续段 |
| `runContinuationInner` | 改写 | 先解析租约（坏 ⇒ 诚实 failed）；计划/原指令取**持久记录**那份；有 session 只发短续段，无 session 走 `buildResumedTaskPrompt` 重讲 |
| `releaseAwaitingHold` | 改写 | 消费记录；恢复出来的挂单若带租约引用，收尾时把租约**找回再 settle**（否则 worktree 永远停在登记处的 active） |
| `enqueue` / `isBusy` / `start` | 改写 | 三个**按需水合入口**（见 §2.3） |
| `pump` / `runContinuation` 的 busy 释放 | 改写 | 改走 `releaseBusy` |

### 2.3 「按需水合」而不是 `start()` 时一次

派单点明：`src/stratix-gateway/service/boot.ts` 里 **service 执行环先于 world snapshot / database restore 启动**
⇒ `start()` 那一刻 core 里还没有那条 awaiting 任务 ⇒ 那时水合必然扑空。
**本单禁止修改 boot.ts**，所以恢复挂在**入口**上：`enqueue`（出队前）、`approve`、`isBusy`、`start`。

水合的四条处置口径（`hydrateAwaitingEntries`）：

1. **记录损坏**（坏 JSON / 未知版本 / 缺字段 / 形状不合法）⇒ 对应的 awaiting 任务**诚实 failed**
   （保留可读原因），**绝不自动 spawn**；损坏文件**保留**在盘上（可诊断，不是"看不见的丢单"）。
2. **core 里还没有这条任务**（世界尚未恢复）⇒ **等待后续入口**，不误判损坏、不删记录、不误杀任务。
3. **core 里这条任务已不是 awaiting**（批准过 / 已收尾，记录没清干净）⇒ **消费掉记录**
   （不得二次续发），任务交给既有对账收尾。
4. **记录有效且任务在 awaiting** ⇒ 重建挂单条目 + **重建角色 busy 占位**
   （审批门占位：恢复期间该角色不再出队，后续 queued 任务不许越过）。

### 2.4 一个必须处理的时序坑（实现期发现）

core 的 `approveTask` **先**把任务迁成 `running`、**再**发 `task.approved` 事件
⇒ 事件到达时任务已经不是 `awaiting_approval` ⇒ 通用水合会把它当"过期记录"**消费掉**。

处置：`hydrateAwaitingEntries(exemptTaskId)` 支持**豁免**正在被批准的那条；
批准路径改用 `restoreApprovedEntry(task)` 按 id **定点取回**记录（不靠状态筛）。
这保证了"批准是恢复挂单最典型的入口"这条路径真的能恢复。

### 2.5 worktree：只存可序列化引用，恢复接缝复用既有租约

- 记录里只存 `TaskWorkspaceLeaseRef`（taskId / 目录 / 分支 / 基点 / 进程环境）——**不存函数**。
- `TaskWorkspaceLifecycle.restore?(ref)` 是**可选方法**（既有实现与单测里的 fake 不必被迫改；
  没有恢复能力 = 不支持恢复 ⇒ 上层据此诚实失败，不假装租约还在）。
- Node 实现（`task-workspace-lifecycle-node.ts`，R1 已有）按 **task-workspaces 登记处**找回
  **同一个 active 租约**（四项全等 + 状态仍是 active + 目录还在），并**复用同一份 `buildLease`**
  ⇒ `reviewDelivery` / `settle` 的幂等语义与首轮那条**完全一致**（终态只提交/保存/回收一次）。
  **没有新建第二套 worktree 管理**。

### 2.6 生产接线（`createServiceTaskExecution`）

`src/stratix-gateway/service/task-execution.ts`：**缺省接真实 Node store**
（`createNodeTaskContinuationStore({ dataDir })`，目录 = `<dataDir>/task-continuations`，
与 task-workspaces 登记处同源、互不覆盖）；**显式注入优先**（单测 / 嵌入方可换内存实现）。
这不是"只定义未接线"——§3.3 的 service 用例直接验**落盘产物**与**跨实例续发**。

### 2.7 渲染侧降级（明确保留旧行为）

`src/app/main/main-entry.ts`（不在本单写范围）调 `createTaskService` 时**不注入** store
⇒ 渲染进程侧仍是内存挂单表，重启即丢、批准走 `TASK_MSG_RESUME_LOST` 诚实失败。
**不假装已持久化**，也**没有**为了让渲染侧也持久化而去改写范围外的文件。

---

## 3. 测试（真实输出）

### 3.1 新增 / 改写的用例

| 文件 | 用例 | 覆盖 |
|---|---|---|
| `src/app/__tests__/task-continuation-store-node.test.ts`（**新增**） | 6 例 | 原子写（目录不留 `.tmp` 残留）/ remove 消费语义（删不存在的记录不抛）/ **路径安全**（`..`、`a/b` 一律拒，目录外不落文件）/ 坏 JSON 可诊断（文件名兜底 taskId）/ 未知版本·缺字段·非法 kind·taskId 打架·租约指向别的任务 ⇒ invalid + 可读原因 / 合法 custom agent 种类读回 ok |
| `src/app/__tests__/task-service.test.ts` | **新增 9 例**（"审批续段跨重启恢复" describe） | ① **完整 TaskService 重建**：同一持久 store + 同一 core 状态，批准**只调用一次**续段 transport，核对 kind / cwd / branch / baseCommit / session / referenceBlock / executionEnvironment 与重启前一致，且租约是**从登记处找回**（`restore` 收到同一份 ref）；② 有 session → 短续段；无 session → 用**持久**原 prompt + plan + 引用块重讲；③ 恢复后同角色的新任务**仍排队**，续段终态后才出队；④ 重复 / 并发批准只续发一次（终态只落一次）；⑤ 驳回只收尾一次、记录随之消失；⑥ 归属移动强制停止只收尾一次、记录随之消失；⑦ **坏 JSON** ⇒ 零 spawn + 诚实 failed + 原因可读；⑧ **未知版本** ⇒ 零 spawn + 诚实 failed + 原因可读；⑨ **worktree 租约恢复不了** ⇒ 零 spawn + 诚实 failed + 原因可读 |
| 同上 | **改写 1 例** | 旧「重启丢失挂单」测试 → 改名为「**未接持久 store 的宿主（渲染侧降级，行为不变）**：重启后批准 → failed 兑底，不留无人驾驶的 running」。**旧断言一条未删**（`output = TASK_MSG_RESUME_LOST`、`settled` 恰好 1 条、`factory.calls` 恰好 0 条），只把适用范围收窄到"没接 store 的宿主"；真实恢复语义由上面 9 条新用例承担 |
| 同上 | **新增 1 例** | **开机顺序**：`service.start` 时 core 还是空的（模拟 boot 里 service 先于 world restore 启动）⇒ 断言**不误判损坏**（任务没被误杀）；世界恢复后首个入口（`isBusy`）触发水合 ⇒ 占位回来；随后批准 ⇒ 续发一次 |
| `src/app/__tests__/task-workspace-lifecycle.test.ts` | **新增 1 例** | Node 生命周期**从登记处恢复同一个 active 租约**（cwd / branch / baseCommit / executionEnvironment 全等）；登记不一致（分支/基点/任务对不上）⇒ 返回 null；恢复出来的租约 `reviewDelivery` 与 `settle` **仍幂等**（同一份审计只写一次、同一租约只收尾一次）；租约收尾后再也恢复不回来 |
| `src/stratix-gateway/service/__tests__/task-execution.test.ts` | **新增 1 例** | **生产接线**：`createServiceTaskExecution` 缺省接真实 Node store ⇒ 挂起后 `<dataDir>/task-continuations/<taskId>.json` **真的存在**；重建执行环后 `isBusy` 为 true（挂单恢复），批准后**续发一次**且用的是短续段，记录被消费（文件消失） |

### 3.2 必过门禁（本 worktree 实跑，原始结果）

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npx jest src/app/__tests__/task-service.test.ts src/app/__tests__/task-workspace-lifecycle.test.ts src/app/__tests__/task-continuation-store-node.test.ts --runInBand` | **3 suites / 104 tests 全过** ✓（提交后复跑：104 passed / 104 total，耗时 4.952 s） |
| 2 | `npx jest src/app/__tests__/task-service.test.ts src/app/__tests__/task-workspace-lifecycle.test.ts src/app/__tests__/task-continuation-store-node.test.ts src/stratix-gateway/service/__tests__/task-execution.test.ts --runInBand` | **4 suites / 114 tests 全过** ✓（提交后复跑：114 passed / 114 total，耗时 5.011 s） |
| 3 | `npm run typecheck` | **exit 0** ✓ |
| 4 | `npm run typecheck:app` | **exit 0** ✓ |
| 5 | `npm run typecheck:tests` | **exit 0** ✓ |
| 6 | `npx eslint src/app/services/task-service.ts src/app/services/task-continuation-store.ts src/app/services/persistence/task-continuation-store-node.ts src/app/services/task-workspace-lifecycle.ts src/app/services/task-workspace-lifecycle-node.ts src/stratix-gateway/service/task-execution.ts` | **exit 0，0 error 0 warning** ✓ |
| 7 | `git diff --check` | **exit 0**（无空白错误）✓ |
| 8 | `git status --short` | 提交前只含 9 个允许路径（见 §4）；**提交后为空（工作区干净）** ✓ |

**关于第 6 条的测试文件**：本仓 `.eslintrc.cjs` 的 `ignorePatterns` **明文排除** `**/__tests__/**`
（既有仓策略，非本单引入），`tsconfig.eslint.json` 也继承 `tsconfig.json` 的 `exclude`（`*.test.ts`）
⇒ 测试文件**不在 ESLint 的类型工程内**。实跑 `npx eslint <四个测试文件>` 的真实输出是
`0 errors, 4 warnings`，warning 全部是 `File ignored because of a matching ignore pattern`
（**不是代码问题**）；加 `--no-ignore` 后报的是 `parserOptions.project` 不含该文件（同样源于上述既有策略）。
测试文件的质量由 **`npm run typecheck:tests`（exit 0）** 与 **Jest（114 tests 全过）** 保证。

### 3.3 回归（本轮额外跑的，防"改 A 坏 B"）

| 命令 | 结果 |
|---|---|
| `npx jest src/app/__tests__ --runInBand` | **136 suites / 1461 tests 全过**，耗时 56.384 s ✓ |
| `npx jest src/stratix-gateway --runInBand` | **49 suites / 525 tests 全过**，耗时 14.054 s ✓ |
| `npx jest src/app/__tests__/persistence/task-orphan-reconcile.test.ts src/stratix-gateway/service/__tests__/restart-recovery-enter.test.ts --runInBand` | 随上面两组一起全过 ⇒ **既有普通孤儿对账与重启恢复回归未破** ✓ |

- `npm run typecheck*` 三条各自会先跑 `npm run build:task-engine`（test 侧 tsconfig 依赖
  `packages/task-engine/dist`）—— 产物在 `dist/` 下，**未进入 git status**（已核实，见 §4）。
- **资源纪律**：jest 恒 `--runInBand`；jest → 三向 typecheck → eslint **全程串行**，
  全程**没有任何两个 CPU 密集任务并行**；lint 只跑改动文件，未全量 lint 整个仓。

---

## 4. 范围与最终 `git status`

`git status --short`（提交前的真实输出）：

```
 M src/app/__tests__/task-service.test.ts
 M src/app/__tests__/task-workspace-lifecycle.test.ts
 M src/app/services/persistence/task-continuation-store-node.ts
 M src/app/services/task-continuation-store.ts
 M src/app/services/task-service.ts
 M src/stratix-gateway/service/__tests__/task-execution.test.ts
 M src/stratix-gateway/service/task-execution.ts
?? reports/weak-model/task-249.md
?? src/app/__tests__/task-continuation-store-node.test.ts
```

加上本报告 `reports/weak-model/task-249.md` —— **9 个路径，全部在派单允许的写范围内**：

- `src/app/services/task-service.ts` ✓
- `src/app/services/task-continuation-store.ts` ✓
- `src/app/services/persistence/task-continuation-store-node.ts` ✓
- `src/app/services/task-workspace-lifecycle.ts` / `task-workspace-lifecycle-node.ts`
  —— **本轮未改**（R1 已在基线里带进 `restore` 接缝；本轮只复核，未发现问题）。
- `src/stratix-gateway/service/task-execution.ts` ✓
- `src/app/__tests__/task-service.test.ts` ✓
- `src/app/__tests__/task-workspace-lifecycle.test.ts` ✓
- `src/app/__tests__/task-continuation-store-node.test.ts`（新）✓
- `src/stratix-gateway/service/__tests__/task-execution.test.ts` ✓
- `reports/weak-model/task-249.md`（本文件）✓

`git diff --stat 20706702 HEAD`（相对基线的完整改动，含未跟踪的新测试文件与本报告）：

```
 reports/weak-model/task-249.md                     | 264 +++++++++
 .../__tests__/task-continuation-store-node.test.ts | 185 +++++++
 src/app/__tests__/task-service.test.ts             | 588 ++++++++++++++++++++-
 src/app/__tests__/task-workspace-lifecycle.test.ts  |  69 ++-
 .../persistence/task-continuation-store-node.ts    |  19 +-
 src/app/services/task-continuation-store.ts        |  29 +-
 src/app/services/task-service.ts                   | 431 +++++++++++++--
 .../service/__tests__/task-execution.test.ts       | 125 ++++-
 src/stratix-gateway/service/task-execution.ts      |  24 +
 9 files changed, 1691 insertions(+), 43 deletions(-)
```

### 本单提交

| 项 | 值 |
|---|---|
| 分支 | `autopilot/task-249-approval-continuation-r2` |
| 基线 | `20706702accc0347894f7be9b56f1e63c56069e4`（R1 首轮 WIP） |
| 提交标题 | `feat(task_249): 审批 continuation 跨重启持久恢复（R2 带差异返修）` |
| 提交哈希 | **本报告随该提交一同落盘 ⇒ 提交哈希由内容决定、无法在文件内自引用（自引用即自证篡改）**；复核时以 `git log -1 --format='%H %s' autopilot/task-249-approval-continuation-r2` 读出的为准（分支 `autopilot/task-249-approval-continuation-r2` 上相对基线的**唯一一个**提交，标题如上） |
| 提交内容 | 上述 9 个路径，**一次语义完整的提交**（无 push / 无 PR / 无 merge） |

- **未改** `boot.ts`（只读，按派单）、`eval-optimize-loop.ts`、任何 UI 文件、`.long-run-agent/`、
  `package-lock.json`、`docs/rubric/*`。
- 未 push、未开 PR、未 merge；worktree 保留供副驾复核。

---

## 5. 没有做的事（如实记录，不外推）

- **未跑全仓全量 Jest**（`npx jest` 全量）—— 跑了 `src/app/__tests__` 与 `src/stratix-gateway`
  两个最相关的目录（1461 + 525 tests），仓内其余目录（core / hud / packages 等）**未跑**；
  按派单由父会话复跑。
- **未做真机跨重启验证** —— 跨重启语义由**单进程内重建 TaskService 实例**（同一持久 store + 同一 core 状态）
  覆盖（这正是 R1 漏掉的那一层）；**没有**真的 kill 一个 service 进程再拉起来验证。
- **未改渲染进程侧** —— `src/app/main/main-entry.ts` 未接 store（不在写范围），
  渲染侧仍是内存挂单表；本单只保证 **service 进程**这一侧跨重启可续办。
- **未做 core 任务快照的持久化** —— core 侧 `awaiting_approval` 任务的**跨重启回灌**仍由既有
  world 恢复链负责；本单只保证"core 里已有那条 awaiting 任务时，续段上下文能被找回"。
  若某条 awaiting 任务**根本没回到 core**，水合会**等后续入口**（口径②）而不是误判损坏。
- **未实现 P0-2**（eval loop 启动对账）—— 那是 AGENT-AUTOLOOP 的另一条 P0，不在本单范围。
- **未改 `docs/`、未改 rubric 文件**。

---

## 6. 遗留 / 提请父会话注意

1. **恢复出来但 core 里没这条任务时，水合会一直等**：记录留在盘上、任务也不失败（口径②）。
   这是刻意的（不误判损坏、不误杀任务）；代价是"永远等不到"的记录会长期滞留。
   若父会话认为该有个兜底（例如超过 N 天判失败），需要另开一单明确口径。
2. **损坏记录保留在盘上**：对应任务会诚实 failed（一次），但文件不删 —— 保留可诊断性。
   代价是每次水合都会再读一次并再判一次（幂等，无副作用）。
3. **`isBusy` 现在会触发一次水合**（读盘）。派单明确要求 `isBusy` 作为水合入口；
   实测 `isBusy` 的调用方只有 `atlas-agent-move-service`（低频），未构成性能问题。
4. **`releaseAwaitingHold` 对恢复出来的挂单会先 restore 再 settle**（异步）：worktree 收尾
   比首轮路径晚一拍（与首轮同为异步 settle）。若 restore 失败，worktree 会停在登记处的
   `active`（现场没保存）—— 这是"租约真的找不回来"的诚实结果，**不新建第二套 worktree 兜底**。
5. **`continuingTasks` 闸只在服务实例内**：多进程同时批准同一条任务不在本单防御范围
   （service 进程是单写者，与 task-workspaces 登记处同一前提）。
