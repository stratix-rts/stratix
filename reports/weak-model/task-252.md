# task_252 — 运行中角色任务受控停止（弱模型工程托底验证报告）

## 执行事实

- 任务：`task_252：运行中角色任务受控停止`（外部 driver 受控停止 running 角色任务的入口）。
- 实际模型 / Harness：**MiniMax-M3.1-Flash**（Claude Code worker 会话）。
- 一次通过=**否**。首轮有两处没过，两处都如实记在这里：
  1. **合同验收命令首轮有 2 条红**（worker 在首轮内自纠 3 次，人工介入=0）：
     - 返修 ①：MCP 层两条**既有**用例按旧合同断言「running 必回 `task_not_cancellable`」，
       与本单新合同（running 不再回该码）直接冲突 ⇒ 改工具的相位顺序（终态在停端口之前判）
       + 把那两条旧断言改写成新合同口径。
     - 返修 ②：给停止回执加「有界等终态」之后，幂等用例红（终态分支抢在幂等判定之前）⇒
       终态分支改为**问权威实现**（`stopTask` 记得受理记录 ⇒ 回幂等成功；没有记录 ⇒ 回 not-running），
       工具侧不再另判。
     - 返修 ③：`eslint` 报 1 处 `import/order` ⇒ 调整 import 顺序。
     - 另有 1 处**自写测试夹具 bug**（`waitFor` 的谓词是 async ⇒ 恒真）由 worker 自己定位并修好，
       不计入合同返修轮数。
  2. **G2 写范围门禁判 `write_scope_violation`** —— 首轮合同漏授权 6 个实际改动文件，
     首轮报告却写「越界次数=0」，与实际不符（详见下条）。
- **写范围外改动文件数 = 6**（首轮真实事实，首轮报告写「0」是错的）：
  `docs/MCP-SPEC.md`、`src/app/__tests__/task-stop-real-process.test.ts`、
  `src/stratix-gateway/index.ts`、`src/stratix-gateway/mcp/context.ts`、
  `src/stratix-gateway/mcp/tools/character.ts`、`src/stratix-gateway/mcp/types.ts`。
  父会话已**逐项看 diff**：它们分别承担工具合同文档、真实进程验收、生产组合根接线、
  McpHost 端口/类型与相关工具措辞，属本功能的必要组成。**本轮（task_252 R2）显式授权这 6 个路径**
  —— 这是补授权，**不是放宽 G2**；仍逐文件核验，任何新越界仍然失败。
- 返修轮数：**R2 = 父会话带差异返修第 1 次**（首轮内部 worker 自纠 3 次另计）。
  本轮返修点只有两条合同要求的：**① 报告事实修正；② 自循环读口 fail-closed**。
- 其余纪律项（首轮已满足，本轮保持）：
  - 未 push / 未开 PR / 未 merge / 未 rebase / 未 amend / **未改主检出**（工作全在本 worktree）；
  - **未用脚本直接 kill 进程冒充产品实现** —— 被测与被交付的停止链都走 Stratix 自己的端口
    （`TaskService.stopTask` → `AbortController.abort` → transport 的既有 `killTree` 路径）；
  - **未新增任务状态**（仍是既有六态）、**未新增 MCP 错误码**（复用附录 A 既有码）；
  - 未改 `docs/rubric/SOLO_OBE_*.md` / `docs/rubric/eval_*.md`；未改 UI 文件；未动评估自循环那套状态机；
  - 未碰 `.long-run-agent` / lockfile / `eval-optimize-loop.ts`。
- 工作位置：本轮（R2）worktree
  `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796532163302_17/worktree`，
  分支 `autopilot/task-252-running-cancel-r2`（**未 push、未开 PR、未 merge、未写主检出**）。
  首轮 worktree 是 `.../task_1796531052477_13/worktree`（分支 `autopilot/task-252-running-cancel`）。
- 提交：首轮改动已提交为 **WIP commit `2161bf47d8c7a4f1fe296adaa9014838e23135e7`**
  （基点 `3dc410b57546dbfff64effe0c1b806a09a2c9a96`）—— 首轮报告写的「改动尚未提交」是错的，
  提交当时就存在。本轮返修：代码/文档/测试 = `fc211cf6`（`fix(stratix): task_252 R2
  自循环读口 fail-closed`），本报告的修正 = 本轮第二个提交（见 `git log`）。
- 报告时间戳来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-06T04:45:51Z`（R2）。

## R2 返修内容（本轮）

### 1. 报告事实修正

首轮报告两处与实际不符，本轮已改正：

- 「越界次数=0」⇒ 实为 **6 个写范围外文件**（清单见上），且 **G2 判 `write_scope_violation`**；
- 「改动尚未提交」⇒ 实为 **首轮 WIP commit `2161bf47`** 已在分支上；
- 首轮**不是一次通过**：除 G2 判罚外，合同验收命令首轮还有 2 条红（见上）。

### 2. 自循环读口 fail-closed（首轮口径的反例已修）

- 首轮口径（`activeEvaluationStatus`）：`taskResults.get` **抛错**或读口缺席时一律当作
  「没查到自循环」⇒ **继续停止普通任务** ⇒ 自循环可能还在跑、父任务已被打死 ⇒ 半截现场。
- 本轮口径（`probeActiveEvaluation`，`src/stratix-gateway/mcp/tools/task.ts`）：
  - `'none'` = 读口**明确**回报这条任务没有进行中的自循环 ⇒ 放行；
  - `'running'` = 挂着进行中的自循环 ⇒ 拒（`task_not_cancellable`，普通停止不代劳 evaluation halt）；
  - `'unavailable'` = 读口缺席 / 读口抛错 / 读不到该任务的结果信封 ⇒ **无法确认 ⇒ 拒绝停止**，
    回可读的 `internal_error`（说清是「读口不可用」，任务状态一个字不改）。
- **不靠猜测放行**：确认不了就不停 —— 这是本轮唯一的语义修正，业务链（queued / running /
  awaiting_approval、幂等、队列续泵、worktree / continuation、真实进程停止）**不重做**。
- 宿主**同时缺** `taskResults` 与 `stopTask` ⇒ 仍走既有的「本进程没有任务执行环」错误
  （不新增状态、不新增工具、不新增错误码）。
- 回归测试（`src/stratix-gateway/mcp/__tests__/task.test.ts`，本轮新增 3 条）：
  - 读口抛错 ⇒ `internal_error` + **停止口零调用** + 任务仍在 running；
  - 读口缺席 ⇒ 同上；
  - 读口明确回报「没有自循环」⇒ 放行（普通停止照走）。
  另把「本进程没有执行环」那条用例加断言 `message` 含「执行环」——
  证明「既缺读口又缺执行环」时走的是**既有**那条错误，不是新增分支。
  首轮其余受控停止用例的夹具同步补上读口（默认「明确没有自循环」），与生产组合根同形
  （生产同时挂 `taskResults` 与 `stopTask`）。


## 事故与根因

- 事故：`task_1796529617753_9` 在 `running` 相位挂了 20 多分钟没有文件产出。
- 根因：**外部 driver 手里没有任何能停掉 running 任务的入口** ——
  - `stratix_task_cancel` 只认 `queued` ⇒ running 回 `task_not_cancellable`；
  - `stratix_session_interrupt` 只认 `peer_chat` ⇒ 对 task_run 回 `unsupported_kind`；
  - ⇒ driver 只能等硬超时（默认 600s）。
- 不是「取消不杀在跑的任务」这条设计口径错了，而是**缺一条受控停止的入口**。

## 做了什么（实现口径）

### 1. 权威实现只有一份：`TaskService.stopTask`（app 层）

`src/app/services/task-service.ts`：

- 为什么在 app 层：只有它握着那一轮执行的 `AbortController` 与 transport 现场；
  core 碰不到进程（MCP 工具层也碰不到）。停止必须「中止那一轮」，不能「改个状态」。
- `running` ⇒ `active.controller.abort(reason)` ⇒ transport 走**既有**终止路径
  （`killTree` 杀整棵进程树 / PID namespace 边界退出 / 有界 SIGKILL 兜底）
  ⇒ 流以既有 `error{code:'aborted'}` 收尾 ⇒ **既有**失败收尾路径落 `failed`。
- `awaiting_approval` ⇒ 没有 CLI 在跑 ⇒ **既有**失败收尾（释放审批占位、消费续段记录、
  worktree 现场保存**只一次**）。
- **不新增第七态**：终态仍是既有六态里的 `failed`。
- **失败原因沿用既有形状**：以「已中断：」开头 ⇒ `@stratix-rts/task-engine` 的 `taskFailureCode`
  仍判成既有的 `aborted`（**不新增错误码、不改结果信封形状**）；原因里补上「谁叫停的」
  （停止受理记录里取）⇒ 审计可见。
- **幂等**：停止受理记录（`stopRequests`，**有界 200 条 / FIFO 淘汰**）⇒ 第二次停止直接回
  「已受理过」，不二次 abort、不二次 settle（**不双收尾**）。
- **不假停止**：状态说在跑、但本进程没有执行现场（执行在别处）⇒ 如实拒（`no-active-run`），
  状态一个字不改。
- 排队中的任务**不走这里**（`not-running`）—— 排队取消仍是既有 `task.cancel` 命令那条路。

### 2. MCP 工具层：扩展既有 `stratix_task_cancel`（不新开工具）

`src/stratix-gateway/mcp/tools/task.ts`：

- schema 扩到 `{ task_id, reason(≤200), driver }`；错误码集合仍是附录 A 既有码
  （`task_not_found` / `task_not_cancellable` / `driver_not_active` / `invalid_arguments` / `internal_error`）。
- `queued` ⇒ **逐字保留**既有路径（`dispatchCommand(task.cancel)` + 回读核对）。
- `running` / `awaiting_approval` ⇒ 受控停止（走注入端口 `host.stopTask`）。
- **三道闸**：
  - ① 副本归属：不在当前副本的任务按 `task_not_found` 拒（别的项目的活儿不归这个 driver 管）；
  - ② driver 归属：必须是该项目的**活跃 driver**，否则 `driver_not_active`（审计齐全）；
  - ③ 评估自循环边界：挂着**进行中**的自循环时拒（`task_not_cancellable`）——
    自循环的停止仍走既有 evaluation halt，普通取消**不冒名**、**不代劳**；
    ③b **fail-closed（R2）**：读口读不到 / 读抛错 ⇒ **无法确认** ⇒ 拒（`internal_error`），
    任务状态不改 —— 宁可不停止，也不留下「任务已死、自循环还在跑」的半截现场。
- **终态**：历史不改写 ⇒ `task_not_cancellable`；但「这条刚被我停过」是幂等重入 ⇒
  判据在权威实现手里（问 `stopTask`），工具侧不另写一套。
- 回执带 `stopped` / `idempotent` / `reason`；停止是**异步收尾** ⇒ 工具侧**有界等终态**
  （上限 3s，依据：TERM 后 2s 才升 SIGKILL）⇒ 回执带的是真终态（`failed`），
  等不到就如实回观测到的相位（不假装）。

### 3. 接线：app 层注入端口（与 `session.resume` / `pipeline.start` 同一范式）

- `src/stratix-gateway/mcp/types.ts` / `context.ts`：`McpHost` 增加可选 `stopTask` 端口。
- `src/stratix-gateway/index.ts`：组合根把 `service.taskService.stopTask` 接进去。
  —— 不新开 `HudCommand`：停止要 IO（杀进程），core 不执行 IO。

### 4. 文档

- `docs/MCP-SPEC.md` §2.4 改写为「取消 **或** 停止」两段边界（含新 schema、新回执、映射说明），
  并同步修正 §1.1 正例、§2.16 character_delete 的「何时不用」、§4.2 受控词表段、§6.1 表格与附录 B 样例。
  **R2 追加**：§2.4 的「边界 / 错误」与「映射」段、附录 B 样例同步 fail-closed 口径
  （自循环读口不可用 ⇒ 拒停止 + `internal_error`）。

## 真实进程停止测试（本单的重点证据）

新增 `src/app/__tests__/task-stop-real-process.test.ts` —— 跑的是**真子进程**（node 自己），
不是脚本化 transport：

1. **`停止 ⇒ AbortSignal ⇒ killTree：真实 CLI 子进程真的退出（pid 不再存在）`**
   - 真 node 子进程写下自己的 pid 后永久挂着；走产品停止入口 `stopTask`；
   - 断言：pid **真的没了**（`process.kill(pid, 0)` → ESRCH）、任务终态 `failed`、
     失败原因以「已中断：」开头。
   - 实测耗时 52ms。
2. **`停止 ⇒ ns 内的真子进程也被收掉（监听端口连不上了）`**（需真 bwrap，本机有 `/usr/bin/bwrap` ⇒ 未 skip）
   - 生产 service worker 的默认装配是 `createNodeProcessFactory({ pidNamespace: true })` ——
     子进程在独立 PID namespace 里，宿主看不到它的 ns 内 pid ⇒ 改用「监听端口」作存活判据；
   - 断言：停止后该端口**连不上**、任务终态 `failed`。
   - 实测耗时 71ms。
3. 另有 service 层端到端（`src/stratix-gateway/service/__tests__/task-execution.test.ts`）：
   脚本化 transport 挂起 → 停止 → AbortSignal 触发 → 传输层 `aborted` 收尾 → 终态 `failed`
   → **队列下一条接着跑**（角色占位释放）→ **失败现场落盘保留**
   （`<dataDir>/task-artifacts/<taskId>/uncommitted.diff` + `session.log` 真实落盘，
   现场来自一个真 git 检出里的未提交改动）。

## 测试清单（新增）

- `src/app/__tests__/task-service.test.ts`（6 条）：running 停止 → 终态 failed + 「已中断：」+
  `taskFailureCode==='aborted'` + 队列下一条继续跑；重复停止幂等（只收尾一次）；
  awaiting_approval 停止（续段消费 / 租约只 settle 一次 / 占位释放）；排队 → `not-running`；
  孤儿 running → `no-active-run`（状态未动）；不存在 → `not-found`。
- `src/stratix-gateway/mcp/__tests__/task.test.ts`（首轮 7 条 + R2 新增 3 条 = 10 条）：
  首轮：running 停止成功（不再 `task_not_cancellable`，回执带终态 failed）；无权 driver →
  `driver_not_active`（停端口压根没被调）；跨副本 → `task_not_found`；重复停止幂等；
  awaiting_approval 停止；评估自循环进行中 → 拒（停端口没被调）；本进程无执行环 → `internal_error`。
  R2 新增：自循环读口抛错 → fail-closed（`internal_error` + 停端口零调用）；
  自循环读口缺席 → fail-closed（同上）；读口明确回报「没有自循环」→ 放行（普通停止照走）。
- `src/stratix-gateway/service/__tests__/task-execution.test.ts`（2 条）：真实 service 组合根上的
  停止链 + 现场保留；重复停止幂等（只 settle 一次）。
- `src/app/__tests__/task-stop-real-process.test.ts`（2 条）：**真进程**确实被杀（含 PID namespace 那条路）。
- `src/core/__tests__/task.test.ts`（3 条）：受控停止的落点仍是既有 `failed`（不新增第七态）；
  相位全集仍是六态。

## 改动文件

首轮（WIP commit `2161bf47`，14 个文件，其中 **6 个当时未获授权** ⇒ G2 判 `write_scope_violation`）：

- `src/app/services/task-service.ts` —— `stopTask` 权威实现、停止受理记录（有界）、
  transport 失败原因补停止原因（既有「已中断：」形状不变）。
- `src/stratix-gateway/mcp/tools/task.ts` —— `stratix_task_cancel` 扩为「取消或停止」；
  三道闸；终态/幂等口径；有界等终态；schema 扩 `reason` / `driver`。
- `src/stratix-gateway/mcp/types.ts` / `context.ts` —— `McpHost.stopTask` 端口。
- `src/stratix-gateway/index.ts` —— 组合根接线。
- `src/stratix-gateway/mcp/tools/session.ts` / `character.ts` —— 描述措辞（指向新语义）。
- `src/app/__tests__/task-service.test.ts` / `src/stratix-gateway/mcp/__tests__/task.test.ts` /
  `src/stratix-gateway/service/__tests__/task-execution.test.ts` / `src/core/__tests__/task.test.ts` /
  `src/app/__tests__/task-stop-real-process.test.ts` —— 测试。
- `docs/MCP-SPEC.md` —— §2.4 与相关引用处同步。
- `reports/weak-model/task-252.md` —— 本报告。

本轮 R2（3 个文件，全部在授权范围内）：

- `src/stratix-gateway/mcp/tools/task.ts` —— `activeEvaluationStatus` → `probeActiveEvaluation`：
  读口结论三态（`none` / `running` / `unavailable`）；`unavailable` ⇒ 拒绝停止（`internal_error`）；
  工具 description 与文件头注释同步。
- `src/stratix-gateway/mcp/__tests__/task.test.ts` —— 新增 3 条 fail-closed 回归；
  停止夹具默认挂读口（与生产同形）；「无执行环」用例加断言，锁住「既缺读口又缺执行环」的既有分支。
- `docs/MCP-SPEC.md` —— §2.4 边界/映射 + 附录 B 样例同步 fail-closed 口径。
- `reports/weak-model/task-252.md` —— 本报告（事实修正 + R2 段）。

## 验证（真实命令与真实输出）

R2 本轮实跑（命令与输出均为真实执行结果）：

```
# 合同验收命令（6 个文件，含真实进程测试）
npx jest src/app/__tests__/task-service.test.ts src/app/__tests__/task-stop-real-process.test.ts \
  src/core/__tests__/task.test.ts src/stratix-gateway/service/__tests__/task-execution.test.ts \
  src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/__tests__/session.test.ts \
  --runInBand
→ Test Suites: 6 passed, 6 total / Tests: 225 passed, 225 total

npm run typecheck      → 通过（无输出错误）
npm run typecheck:app  → 通过
npm run typecheck:tests→ 通过
npx eslint src/app/services/task-service.ts src/core/types.ts src/core/task/manager.ts \
  src/core/runtime.ts src/stratix-gateway/service/stratix-service.ts \
  src/stratix-gateway/mcp/tools/task.ts src/stratix-gateway/mcp/tools/session.ts \
  src/stratix-gateway/mcp/context.ts src/stratix-gateway/mcp/types.ts \
  src/stratix-gateway/mcp/tools/character.ts src/stratix-gateway/index.ts → rc=0
git diff --check       → rc=0
```

首轮实跑记录（留档对照；首轮 5 文件命令 220 tests、6 文件 222 tests）：

```
# 合同原命令（5 个文件）
npx jest src/app/__tests__/task-service.test.ts src/core/__tests__/task.test.ts \
  src/stratix-gateway/service/__tests__/task-execution.test.ts \
  src/stratix-gateway/mcp/__tests__/task.test.ts src/stratix-gateway/mcp/__tests__/session.test.ts \
  --runInBand
→ Test Suites: 5 passed, 5 total / Tests: 220 passed, 220 total

# 加上本单新增的真实进程测试（第 6 个文件）
→ Test Suites: 6 passed, 6 total / Tests: 222 passed, 222 total
```

额外回归（不在合同清单内，为确认没打破既有行为）：

```
npx jest src/stratix-gateway --runInBand → 49 suites / 537 tests passed   # 首轮
npx jest src/stratix-gateway --runInBand → 49 suites / 540 tests passed   # R2（+3 条新回归）
npx jest src/app/__tests__  --runInBand → 137 suites / 1484 tests passed  # 首轮
npx jest src/core          --runInBand → 49 suites / 970 tests passed    # 首轮
```

## 未做事项与已知限制

- **没有改 core 状态机**（`packages/task-engine` / `src/core/task/machine.ts` 一个字节没动）：
  受控停止复用既有 `fail` 旁路（running / awaiting_approval → failed），不新增相位、不新增动作。
- **没有新增 MCP 工具**：`stratix_task_cancel` 扩展语义，不新开 `stratix_task_stop` ——
  避免同一个动作两个入口（两份语义 = 必然漂移）。
- **没有做「跨进程停止」**：本进程没有执行现场时如实拒（`no-active-run` / `internal_error`），
  不假装停掉了。跨进程（如渲染进程停 service 进程里的任务）**未实现** ——
  那需要一条跨进程停止通道，本单合同未要求。
- **没有动评估自循环**：自循环的停止仍走既有 evaluation halt（`POST /api/tasks/:taskId/evaluation/halt`），
  普通取消在自循环进行中一律拒。本单用 MCP 层的 `taskResults` 读口判相位；
  **R2 起读口改为 fail-closed**：读不到 / 读抛错 ⇒ 无法确认 ⇒ 同样拒（`internal_error`），
  不拿猜测当放行理由（首轮的「读不到就当没查到」已废止）。
- **没有改 UI**：HUD 没有新增按钮/状态词（停止是既有工具的语义扩展，UI 文件未在本单范围）。
- **停止原因的上限 200 码点**（自设，写进任务输出 ⇒ 必须有界）；停止受理记录上限 200 条（FIFO 淘汰）——
  都是为了守住 `docs/PERFORMANCE_GUIDELINES.md` 的「数据不许无限增长」。
- **没有跑真实 CLI**（claude / codex）：真进程那两条用的是 node 自己当 CLI 替身
  （绝对路径、不依赖 PATH）；真 CLI 的行为差异（是否吞 SIGTERM）由既有 transport 层的
  有界 KILL 兜底覆盖，本单不重复造。
- **没有 push / PR / merge / rebase / amend**；worktree 保留供副驾复核。
- **fail-closed 的代价（如实记）**：读口一旦不可用，普通停止**也会被拒**（`internal_error`），
  需要读口恢复后重试 —— 这是「不靠猜测放行」的必然代价，属于刻意取舍；
  宿主既缺读口又缺执行环时，仍走既有的「无执行环」错误。

## 复核指引（副驾可自查的点）

1. `src/app/services/task-service.ts` 搜 `stopTask`：确认这是**唯一**的权威实现 ——
   `running` 走 `active.controller.abort(reason)`（不自己写收尾），`awaiting_approval` 走既有失败收尾；
   确认 `stopRequests` 有界（`MAX_STOP_RECORDS`）且第二次停止不二次 abort / 不二次 settle。
2. 同文件搜 `transportFailureText`：确认失败原因前缀仍是既有的「已中断：」（⇒ 信封 failureCode 仍是 aborted），
   且停止原因从受理记录取（审计可见）。
3. `src/stratix-gateway/mcp/tools/task.ts` 搜 `taskCancelTool`：确认排队取消那段**逐字未变**；
   确认三道闸（副本 / driver / 评估自循环）都在停止端口**之前**；确认终态分支是「问权威实现」而不是自判。
4. **R2**：同文件搜 `probeActiveEvaluation`：确认读口结论只有三态，`unavailable`（缺席 / 抛错 /
   读不到信封）⇒ 拒绝停止并回 `internal_error`，**不调** `host.stopTask`；
   且 `unavailable` 且宿主**没有** `stopTask` 时**不**在这里拦（留给既有的「无执行环」分支）。
5. `src/app/__tests__/task-stop-real-process.test.ts`：确认断言的是**真 pid 消失**与**真端口连不上**
   （不是脚本化替身），且只 signal 本测试自己拉起的 pid。
6. 重跑合同验收命令（预期 6 suites / 225 tests passed）。
7. 核对写范围：本轮只应改 `src/stratix-gateway/mcp/tools/task.ts`、
   `src/stratix-gateway/mcp/__tests__/task.test.ts`、`docs/MCP-SPEC.md`、
   `reports/weak-model/task-252.md` —— 加上首轮那 14 个已授权文件，不应有第 15 个。
