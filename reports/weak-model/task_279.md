# task_279 执行报告（弱模型验证轮 R1）

**任务**：P2 —— 失败任务对**现场保存提交**跑验尸门禁：postMortem 进结果信封。

**事故背景（2026-12-07 09:08–09:27）**：OpenClaw 通道的 worker 把实现与测试都写完了（2 个文件 / +337 行 / 全在范围内），
却被 OpenClaw 网关的重复输出保护拦下 ⇒ Stratix 记 `failureCode=nonzero_exit`，**G2 从没跑过**
（信封里 `verification` / `writeScope` / `g2` 全是 `null`），只留下一条 `chore(stratix): WIP …` 的现场保存提交。
父会话只好人工把那��提交取到集成分支、再手跑四条验收命令确认「可合」——"代码写完了，任务却显示失败"。

**本单做什么**：失败收尾时，若 `transportCode ∈ {nonzero_exit, cli_error}` **且**现场保存提交非空，
对**那条提交**再跑一遍与 G2 **同一份** `verificationCommands` + 写范围审计，结果写进结果信封的新字段 `postMortem`。
任务终态不变（仍 `failed`），成功路径 / G2 语义与输出逐字不变。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 观澜（claude-code 通道 worker） |
| 实际模型身份 | `MiniMax-M3.1-Flash`（本会话 harness 自报）；无法从上游响应体回读模型字段 —— 若父会话要求以响应体为准则应记为 `unknown` |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796615269070_12/worktree` |
| 分支 | `autopilot/task-279-post-mortem-gate` |
| 基线 HEAD（开工时） | `e77ecc95`（Merge pull request #122 from stratix-rts/autopilot/task-281-history-tasks-count-final） |
| 开工时间（UTC） | `2026-12-07T03:51:16Z`（= 分支/工作区创建时间 `2026-12-07 11:51:16 +0800`，`git reflog` 实测） |
| 交表时间（UTC） | `2026-12-07T04:16:10Z` |
| 质量返修轮数 | **0**（实现一次写成；无返修） |
| 一次通过率 | **待父会话复核**（本 worker 不预写通过/不通过） |
| 越界（写范围外）改动文件数 | **0**（`git status --porcelain` 只含写范围内 8 个文件 + 本报告） |
| 既有断言改动 | **0 条**（本单只新增 `src/app/__tests__/task-post-mortem.test.ts` 一个测试文件；既有测试文件一字未改） |

改动统计（`git diff --stat`，基线 `e77ecc95` → 交付提交）：

```
 docs/TASK-RESULT-ENVELOPE.md                      |   1 +
 reports/weak-model/task_279.md                    | 261 ++++++++++++（本报告，新增）
 src/app/__tests__/task-post-mortem.test.ts        | 483 ++++++++++++++++++++++（新增）
 src/app/services/task-result-node.ts              |  49 ++-
 src/app/services/task-result.ts                   |   6 +-
 src/app/services/task-service.ts                  |  63 ++-
 src/app/services/task-workspace-lifecycle-node.ts |  40 ++-
 src/app/services/task-workspace-lifecycle.ts      |   7 +
 src/stratix-gateway/mcp/tools/task.ts            |   2 +-
```

合计 **7 个既有源码/文档文件 + 1 个新增测试文件 + 1 个报告**，**0 个越界文件**。
`packages/task-engine/**` **一个字未动**（`postMortem` 是 app 层扩展字段）。

---

## 二、A–D 逐条「做了什么」

### A. 租约端口加一个**可选**的验尸口 ✅

**改的文件**：`src/app/services/task-workspace-lifecycle.ts`（+7）

- `TaskWorkspaceLease` 增**可选**成员 `readonly postMortem?: () => Promise<TaskDeliveryReview | null>`（**41–47 行**）：
  - **可选**是为了不改任何既有夹具 —— 仓内别处的假租约（例：`src/app/__tests__/task-service.test.ts` 的
    `makeFakeWorkspaceLifecycle`）因为缺它也照样 typecheck 过。**本轮没有为它改过任何既有夹具。**
  - 注释里写明三条边界：只许在 `settle()` 之后调用；没登记交付合同 / 工作区已不在 ⇒ `null`；它**不是** G2
    （不改登记项里的 `deliveryAudit`，不改任务终态）。

### B. Node 生命周期实现验尸口 + 可注入的交付复核执行器 ✅

**改的文件**：`src/app/services/task-workspace-lifecycle-node.ts`（+40）

- `NodeTaskWorkspaceLifecycleOptions` 增**可选** `reviewDelivery?: NodeTaskDeliveryReviewer`（**33–39 行**），
  并导出类型别名 `NodeTaskDeliveryReviewer = (input: NodeTaskDeliveryReviewInput) => Promise<TaskDeliveryReview>`（**42–46 行**）。
  - 缺省仍是 `options.reviewDelivery ?? createNodeTaskDeliveryReviewer(...)`（**189–191 行**）⇒ **G2 的默认行为逐字不变**。
  - why 可注入：注入一个 spy 就能证明「G2 与验尸调的是**同一个**函数」——这是合同里"不复制第二份命令执行器"的**证据**，不是装饰。
- `buildLease` 增第三个 memo `postMortemReview`（**277 行**）与 `postMortem()`（**304–326 行**）：
  1. `!current.delivery` ⇒ 直接回 `null`（**312 行**）；
  2. 经**同一个** `mutate(...)` 串行门跑：先查 `pathExists(current.directory)`（**315 行**，工作区已回收 ⇒ `null`），
     再调**同一个** `reviewDelivery`（**316–323 行**），只把 `auditPath` 换成
     `task-artifacts/<taskId>/post-mortem.json`；
  3. **不写**登记项的 `deliveryAudit`、**不改**登记项（**304–326 行**整段没有 `updateEntry` 调用）；
  4. memo 幂等：第二次调用返回同一个 Promise，不重跑命令（**313 行**的 `??=`）。
- `reviewDelivery`（G2）与 `settle` 的既有行为**一字未改**。

### C. 失败收尾时按条件跑验尸 + 信封多一个 `postMortem` 段 ✅

**改的文件**：`src/app/services/task-service.ts`（+62）、`src/app/services/task-result.ts`（+6）、
`src/app/services/task-result-node.ts`（+49）、`src/stratix-gateway/mcp/tools/task.ts`（+1）、
`docs/TASK-RESULT-ENVELOPE.md`（+1）

**C-1 触发面（task-service.ts）**

- 新增内部辅助 `appendPostMortemNotice(task, lease, settlement, transportCode, output)`（**2094–2118 行**），触发条件**全部**满足才跑：
  1. `transportCode` ∈ {`nonzero_exit`, `cli_error`}（**2101 行**）；
  2. 结算非空且**没有** `error`（**2102 行**：现场没保存下来就没什么可验）；
  3. `settlement.headCommit !== lease.baseCommit`（**2103 行**：现场保存提交非空）；
  4. `lease.postMortem` 存在（**2104 行**）。
- 跑法是**旁路**：`try { … } catch { 只 logger 一行，output 原样返回 }`（**2113–2117 行**）——
  验尸抛错**不许改写原失败原因**（失败原因仍是 `CLI 异常退出：…`）。
- 成功时用**既有**的 `appendTaskArtifactNotice` 追加一行（**2108–2113 行**），格式与合同一字不差：
  `验尸门禁（对现场保存提交 <audit.headCommit 前 8 位>）：<audit.status><audit.failureCode ? `（${audit.failureCode}）` : ''>；见 <audit.auditPath>`
- `failTaskWithRescue` 增**尾部可选**参数 `transportCode?: TransportErrorCode`（**2140 行**）；
  租约分支在 `settleTaskWorkspace` 之后追加验尸行（**2144–2148 行**）。
- 四个调用点按合同传码（其余调用点**一律未改**）：
  - 首轮 `event.type === 'error'` 分支 ⇒ `event.code`（**2756 行**）；
  - 首轮 `catch` 分支 ⇒ `'cli_error'`（**2774 行**）；
  - 续段 `event.type === 'error'` 分支 ⇒ `event.code`（**2872 行**）；
  - 续段 `catch` 分支 ⇒ `'cli_error'`（**2888 行**）。
- **没有**在 `recordTaskSession` 之后再记会话 step（会话此时已终态，再记会被拒）；
  `settleTaskWorkspace` / `settleCompletedTaskWorkspace` / 成功路径**一字未改**。

**C-2 信封（app 层扩展，包级类型零改动）**

- `src/app/services/task-result.ts`：`TaskResultEnvelope = EngineTaskResultEnvelope<TaskResultEvaluation> & { readonly postMortem?: TaskResultG2 | null }`（**26–29 行**）。
  `packages/task-engine/**` 的 `TaskResultEnvelope` **一个字未动**（`postMortem` 是 app 层扩展字段）。
- `src/app/services/task-result-node.ts`：
  - 抽出模块级辅助 `projectDeliveryAudit(audit): TaskResultG2`（**241–257 行**）——
    `g2` 与 `postMortem` **共用这一份七字段投影**（`status / failureCode / baseCommit / headCommit / changes / verification / auditPath`），
    两处各抄一遍字段映射必然漏一处 ⇒ 信封两段悄悄漂移。
  - `project()` 的投影参数增 `includePostMortem`（**285 行**）；
    验尸审计文件**只走单条读口**：读 `task-artifacts/<taskId>/post-mortem.json`（**303–307 行**）。
  - 返回体增 `postMortem: <投影> | null`（**375–379 行**）；`g2` 改为复用同一辅助（**374 行**），**字段与取值口径一字未变**。
  - `get()` ⇒ `includePostMortem: true`（**398 行**）；`list()` ⇒ `includePostMortem: false`（**428 行**）——
    **批量视图不带这个字段**（与 `goalPrompt` 同理：列表体积不膨胀，且不额外读一次文件）。
- `src/stratix-gateway/mcp/tools/task.ts`：`taskResultTool.description` 追加一句 `postMortem` 说明（**597 行**，只改这一行）。
- `docs/TASK-RESULT-ENVELOPE.md`：「字段来源与未知值」增 `postMortem` 一行（**26 行**），
  写明来源是 `task-artifacts/<taskId>/post-mortem.json`、没跑 ⇒ `null`、与 `g2` 同形但**不是 G2**。

### D. 测试（只增不删）✅

**新增文件**：`src/app/__tests__/task-post-mortem.test.ts`（**12 条用例，全绿**）

**D1｜task-service + 假租约（8 条）**

1. `nonzero_exit` + 现场保存提交非空 ⇒ 验尸 spy **恰好调一次**；任务仍 `failed`（输出含「验尸门禁（对现场保存提交」）；
2. 现场保存提交为空（`headCommit === baseCommit`）⇒ spy **不被调**，输出**不含**验尸行，且与「没有验尸口」的基线**逐字相同**（`toBe` 严格相等）；
3–5. `aborted` / `idle_timeout` / `rate_limited` + 现场保存提交非空 ⇒ spy **不被调**（`test.each` 三轮）；
6. `settle` 回带 `error` 的结算 ⇒ spy **不被调**；
7. 验尸 spy **抛错** ⇒ 任务仍 `failed`，输出与基线**逐字相同**（不含验尸行），且**只记一行**日志；
8. 成功路径（`done` + G2 通过）⇒ spy **不被调**，任务 `completed`。

> **一处口径落地说明（合同 D1 第 2 条的写法）**：合同写"output 与「不传 `transportCode`」时逐字相同"。
> 实现里**每一条 transport 失败路径现在都会传码**（合同 C 要求四个调用点都传），所以"不传码"在服务层
> 已无对应路径。本轮把这条口径落成**同一条失败、租约没有验尸口**（= task_279 之前的租约形状）的基线：
> 两次跑的失败原因、结算说明、落库文本**逐字节相同**（`expect(withGate.output).toBe(baseline.output)`），
> 即"加了 transportCode 这个参数在门禁不触发时**不改变任何输出字节**"。若父会话认为该条必须按字面
> "服务层不传码"来验，那需要把 `failTaskWithRescue` 暴露成可直调的内部入口 —— 那会改既有文件的面，**本轮未做**。

**D2｜真实 worktree 生命周期（3 条）**

1. 落盘到 `task-artifacts/<taskId>/post-mortem.json`；`audit.headCommit === settlement.headCommit`；
   spy 收到的 `auditPath` **正是**那个路径；再调一次 `postMortem()` 返回**同一个对象**且 spy **不再被调**；
   验尸之后登记项里的 `deliveryAudit` **仍是 absent**、**`delivery.json` 没有被验尸创建**；
2. **同一条租约上 G2 与验尸调的是同一个 spy**（两次调用的 `auditPath` 分别是 `delivery.json` / `post-mortem.json`）——"没有第二份命令执行器"的证据；
3. 没登记交付合同 ⇒ `postMortem()` 回 `null`，执行器**一次都不被调**。

**D3｜结果信封（1 条）**

- 真 SQLite + 真 worktree：信封的 `postMortem.status` / `.verification` / `.auditPath` / `.headCommit` 与审计文件**逐项一致**；
  `g2` **仍是 `null`**、`writeScope` **仍是 `null`**（验尸不许冒充 G2）；
  删掉 `post-mortem.json` 再读 ⇒ `postMortem` 为 `null`，**其余字段深相等**（`toEqual`）。

既有测试文件**一条断言未改**；本轮**没有**改任何既有夹具（`postMortem` 在租约上是可选成员）。

---

## 三、验证命令的真实输出摘要

按合同顺序**真实执行**（本 worktree 内，`node_modules` 指向符号链接，未动；CPU 密集命令**串行**跑，未并行）：

### 1) 受影响 + 架构铁律 Jest

```
npx jest src/app/__tests__/task-post-mortem.test.ts \
  src/app/__tests__/task-result-envelope.test.ts \
  src/app/__tests__/task-workspace-lifecycle.test.ts \
  src/app/__tests__/task-service.test.ts \
  src/app/__tests__/task-delivery.test.ts \
  src/app/__tests__/team-plan-execution.test.ts \
  src/app/__tests__/task-stop-real-process.test.ts \
  src/stratix-gateway/mcp src/architecture --runInBand
```

输出摘要（末行）：`Test Suites: 29 passed, 29 total` / `Tests: 494 passed, 494 total` /
`Snapshots: 0 total` / `Time: 15.158 s`（第一次跑 16.095 s，同样 29/494 全绿）。
新增的 `task-post-mortem.test.ts` 12 条全绿；架构铁律 LAW-1~LAW-5 无违规。

> 过程记录：第一次单跑新测试文件时**编译报错 1 处**（`TS2322: Type 'boolean | undefined' is not assignable to type 'boolean'`，
> `store.getState().tasks?.some(...)` 的可选链返回值）⇒ 已改成 `(store.getState().tasks ?? []).some(...)`。
> 这是实现期的一次编译修正，**不是父会话返修轮**（返修轮数仍为 0）。

### 2) 三段 typecheck

```
npm run typecheck        → 退出码 0（tsc --noEmit，无诊断输出）
npm run typecheck:app    → 退出码 0（tsc -p tsconfig.app.json --noEmit，无诊断输出）
npm run typecheck:tests  → 退出码 0（tsc -p tsconfig.test.json --noEmit，无诊断输出）
```

（三条都以 `> stratix@0.1.0 build:task-engine` 与 task-engine 的 `dist/build-manifest.json` 写入行结束：
`fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9`。）

### 3) ESLint（只 lint 六个源码文件，**不列测试文件**）

```
npx eslint --max-warnings 0 src/app/services/task-workspace-lifecycle.ts \
  src/app/services/task-workspace-lifecycle-node.ts src/app/services/task-service.ts \
  src/app/services/task-result.ts src/app/services/task-result-node.ts \
  src/stratix-gateway/mcp/tools/task.ts
```

输出摘要：**无任何输出**，退出码 **0**。
（按仓内既有教训：验收命令**不列** `__tests__/` 下的文件 —— ESLint 的 `ignorePatterns` 会把它们判死。）

### 4) 空白/冲突检查

```
git diff --check  → 退出码 0（无输出）
```

### 5) 写范围核对

```
git status --porcelain
 M docs/TASK-RESULT-ENVELOPE.md
 M src/app/services/task-result-node.ts
 M src/app/services/task-result.ts
 M src/app/services/task-service.ts
 M src/app/services/task-workspace-lifecycle-node.ts
 M src/app/services/task-workspace-lifecycle.ts
 M src/stratix-gateway/mcp/tools/task.ts
?? src/app/__tests__/task-post-mortem.test.ts
?? reports/weak-model/task_279.md
```

⇒ 越界文件数 **0**（`reports/weak-model/task_279.md` 为合同指定的报告文件）。
**未跑全量 Jest**（合同规定父会话负责）。未改依赖 / lockfile；未写主检出与 `.long-run-agent`；
`packages/task-engine/**` 一个字未动。

---

## 四、未验证项（如实列出）

1. **真机复现「worker 被网关拦下 + 现场保存提交非空」**：本轮的 D1 是**假租约**、D2/D3 是**真 git worktree**，
   但两段没有在同一条真实任务上串起来（真 transport 事件 + 真 worktree 托管 + 真结算）。真机复现
   （含 OpenClaw 网关的重复输出保护）**由父会话**做。
2. **历史任务信封回填**：2026-12-07 09:08 那条事故任务（`task_1796605688737_16`）**当时没有跑过验尸门禁**，
   所以它的 `post-mortem.json` 不存在 ⇒ 信封里 `postMortem` 为 `null`（**不回填、不编造**）。
   若要对历史任务补跑验尸，需要父会话另行决策与执行。
3. **信封的 HTTP/MCP 端到端**：`GET /api/tasks/:id/result` 与 `stratix_task_result` 走的是同一个
   `createNodeTaskResultService(...).get(...)`（本轮已覆盖 node 层），但本轮**没有**新增 HTTP 级断言
   （既有 `task-result-envelope.test.ts` 有 HTTP 批量/等待用例，本轮未改它 —— 合同要求既有断言零改动）。
4. **批量视图不带 `postMortem`** 只在实现层保证（`list()` ⇒ `includePostMortem: false`），
   本轮**没有**新增"批量视图不含该字段"的断言用例。
5. **全量 Jest** 未跑（合同规定父会话负责）。
6. **性能**：验尸门禁在**失败收尾**路径上跑一次（同一份 `verificationCommands`，与 G2 同一条命令执行器），
   耗时与 G2 同量级；命令执行有既有上限（`timeoutMs` 15 分钟 / `maxBuffer` 16 MiB / 单命令输出 64k 字符截断），
   没有新增无界循环或常驻资源。

---

## 五、备注

- 未 push、未开 PR、未 merge / rebase / amend；只在 `autopilot/task-279-post-mortem-gate` 分支上提交**一个** commit
  （message 含 `task_279`）。
- 语义边界一句话：**验尸是旁路**。它不改任务终态（仍 `failed`）、不改写原失败原因、不写 G2 的登记位置；
  它只把「那条现场保存提交到底过不过门」的证据补上，让"代码写完了但任务显示失败"这件事**在信封里看得见**。
