# REVIEW5 · wave-a 第五轮复评（REVIEW-R5）

**范围**：`a2822e11 → fcc631c5`（四个 wave-b 切片合入后的整体）
**基线**：`a2822e11`　**HEAD**：`fcc631c5`　**分支**：`sac/review-wave-a-r5`
**对照**：`/home/hotjp/Work/stratix-sac-rev4/reports/sac/REVIEW4-wave-a.md`（本轮作者在 R4 写的报告，FIX5 硬验收的基准）

| 切片 | 分支 | 主体提交 | 合入点 |
|---|---|---|---|
| E14 缓存感知派单 | `sac/e14-cache-dispatch` | `9fe0e117` + `c9247b23` | `a34cccf9` |
| L1 任务账本投影 | `sac/l1-ledger-projection` | `9594b518` + `f4279fab` | `a7acd41a` |
| FIX5 R4 收修 | `sac/fix5-r4-majors` | `bfd8576e` `6407271f` `4001cb61` `f6b0d309` | `b94f26d6` |
| E15 goal 爬山 | `sac/e15-goal-hillclimb` | `04194546` | `62460735` |

---

## 0. 方法与证据边界

- 只读评审：未改任何仓库代码、未切分支、未 commit。本文件是本轮唯一新增物。
- 派了四个只读切片 agent（L1 / E14 / E15 / FIX5 逐条验收）；**L1 / E14 / FIX5 三份已回并采信**，**E15 那份在报告成文时仍未返回，已停掉，其结论未采信、未计入 —— E15 全部由我本人逐文件读 + 实证探针完成**（下文 §2.3 的 E15 结论均标了行号或探针）。
- **本轮我自己跑过的验证**：
  - 全量 jest（`--maxWorkers=4`）：**603 suites passed / 10318 tests passed，exit 0**。
  - E15 写丢失探针（`/tmp/e15-cli-write-probe/probe.ts`、`probe2.ts`，`npx tsx` 跑真实 `sqlite-adapter`）：见 §2.3 M1。
  - MCP 错误码目录运行时比对（`types.ts` / `envelope.ts` / `pull-result.test.ts` 三处拼接）：见 §3.1。
- 切片 agent 未跑任何 jest / tsc / eslint（纪律：CPU 密集型操作同时只允许一个 agent；本轮只在我这一处跑过一次全量）。
- 标「存疑」= 读码推出但未复现，或缺运行时证据。
- L1 切片 agent 的探针脚本在 `/tmp/l1-review-probe/`（`probe.mjs` `torn.mjs` `verify.mjs` `robust.mjs` `e2e.mjs` `e2e2.mjs` `e2e3.mjs` `astral.mjs`），只对 `/tmp` 夹具操作，未碰真库。

---

## 1. FIX5 五条闭环验收（对照 R4 §3.1 + §1 承接）

R4 §3.1 点名的五条，逐条核对结果：

| # | R4 条目 | 结论 | 依据 |
|---|---|---|---|
| ① | **R4-01 回执唯一绑定**（票带 `bindTaskId`；绑定的在办任务被旧回执顶掉） | ✅ **闭环** | `pump.ts:853` 与 `task-service.ts:2833` 用同一常量 `PIPELINE_STAGE_NEEDS_COPILOT`；`inFlightPullTaskOf(workerId,state,forBoundTicket)`（`task-service.ts:2823-2838`）只有 `:2833` 一行受 `forBoundTicket` 控制；不匹配在 `claimTask`(`:3197`) 与 `consumeWakeTicket`(`:3224`) **之前**返回（`:3153-3159`），不提交、不消费、不罚；错误码 `wake_receipt_mismatch` 不可重试（`envelope.ts:193-197`、`docs/MCP-SPEC.md:3481`）。用例：`task-service.test.ts:3875`、`:3902`、`wake-e2e.test.ts:431`。**我额外排除的疑点**：`reconcileBoundTickets` 会不会死循环 —— `dispatch-pump-service.ts:592-619` 是单层 `for`，告警当次就把票滤掉（`:616`），每票至多告警一次，不死循环。 |
| ② | **R4-03 epoch fencing**（退出上报必带 `claimEpoch`，过期轮不改状态） | ⚠️ **半闭环**（机械检查点全过，但备选认领路径上 fencing 没成立 → 新增 major N1） | 退出载荷带 secret（`wake-adapter.ts:202-216`、`:426-430`）；secret 不进日志（`:392` 只打票 id）、不进事件（`dispatch-pump-service.ts:729-770` 只带 `wakeTicketId`）、不进缺口账本取值白名单（`gap-ledger.ts:30-49`）；`claimEpoch` 必填（`task-service.ts:2164`、泵端口 `dispatch-pump-service.ts:156-160`）；过期轮在改状态前返回（`task-service.ts:3497-3510`）。**但**备选认领路径上「任务 id」与「epoch」来自两条不同的任务 → 见 N1。 |
| ③ | **R4-02 评审返修合同改写** | ✅ **闭环**（含 R4 的建议 ④「不需要」**判断正确**） | ① 工作区合同三重条件守护改写（`review-service.ts:484-486`，`baseRef = headCommit ?? baseCommit` `:459`）；② attempt 口径统一为 `target.pipeline?.attempts ?? 1`（`:455`、`:539`，修前硬编码 `1`）；③ 归档结果进附注（`:460-469`）、`recycleProblems` 进日志（`:490-493`）。**④ 我独立复核后维持 FIX5 的结论、撤回 R4 时的疑虑**：R4 担心「门禁返修与评审返修都走 `archiveReworkWorkspace` ⇒ `-r1` 撞名」。代码证明返修只可能发生在 `attempts = 1`（`worker-result.ts:389-394`、`verdict.ts:264-270` 都是 `attempts + 1 <= MAX_GATE_ROUNDS`），且同一轮里通过支与失败支二值互斥（`delivery-gate-service.ts:581-595` 通过 ⇒ 入队评审不归档；`:604-643` 失败才归档；评审消费要求 `gates_passed`，`review-service.ts:166-167`）⇒ **每任务至多归档一次，`-r1` 不会撞名，④ 确实不需要**。新用例是真 git 且断言够强（`review-service.test.ts:453-551`：真 init / worktree / commit，断言旧分支可解析、归档目录内容、下一轮按改写后合同 `worktree add -b` 成功且 HEAD 等于上一轮 HEAD，命令与 `prepare`（`task-workspace-lifecycle-node.ts:231`）一字不差）。 |
| ④ | **R3-02 半边**（R4 遗留只有 R4-03） | ✅ **闭环**（按 R4 列的范围） | R4 §3.1 R3-02 行的遗留列确实只有「R4-03：退出上报不带 claimEpoch ⇒ 无 fencing」；FIX5「R4 只列了 R4-03」属实。接线 `stratix-service.ts:731-733`，端到端用例 `wake-e2e.test.ts:399`。**另注**：「租约过期由泵收尾」那半边属 FIX4b 划出、至今未实现（见 N3），不算 FIX5 的账。 |
| ⑤ | **R3-03 半边**（scope_token 入参载体补齐只读工具） | ⚠️ **代码闭环 / SPEC 半闭环** | 代码：共享常量 `SCOPE_TOKEN_ARG_PROPERTY`（`pull.ts:103-111`），使用点 `task.ts:605`（result）、`:696`（status）、`registry.ts:42`、`capability.ts:323`，另六件 `pull.ts:724/809/994/1306`；白名单未扩（`scope-guard.ts:170-181` 仍十件，`git diff a2822e11..HEAD` 对该文件为空），十件现在全部声明该键。SPEC：§2.3/§2.8/§2.29 已更新、§2.32 载体名单句（`:2090`）已列十件，但 **§4.5（`:2889`）仍是旧名单「五件 worker 协议工具…其余工具不声明这个键」** → N5。用例覆盖：链路级只有 `status` 与 `registry`（`pull.test.ts:1859-1878`），`stratix_task_result` / `stratix_capability_get` 只有 schema 级断言。 |

**FIX5 附加结论**：

- 错误码目录三份有序清单逐项相同（各 34 枚，`types.ts:276-302`、`envelope.ts:188-221`、`docs/MCP-SPEC.md:3479-3486`），尾段次序一致（`task_not_held → claim_epoch_mismatch → wake_receipt_mismatch → goal_not_found → goal_not_climbing → goal_evidence_unreadable → internal_error → task_scope_violation`）。
- **FIX5 范围无测试放宽**：`.skip`/`xit`/`.xdescribe`/`.only`/`expect.any`/`toBeTruthy`/`toBeFalsy`/`toBeDefined` 新增 0 处；`it`/`test` 增 13 删 3，三处删除都是 strengthening 后的改名（`dispatch-pump-service.test.ts:1343`、`capability.test.ts:247`、`pull-result.test.ts:208`）。全范围（`a2822e11..HEAD`）删掉的 10 行 `it`/`test` 都有一一对应的 `+` 行，没有删除的测试文件或 `describe`。

**FIX5 未闭环项汇总**：② R4-03 半闭环（**N1 = major**）、⑤ R3-03 SPEC 半闭环（N5 = minor）、R3-09 仍未做（R4 §1 承接项，FIX5 未宣称做，本轮不重复记账）。

### 1.1 FIX5 新发现

**[major] N1 · R4-03 备选认领路径：退出上报认错了任务** — `src/app/services/dispatch-pump-service.ts:507-519`、`src/app/services/wake-adapter.ts:426`、端口 `dispatch-pump-service.ts:167`

- 现象：退出上报的 `taskId` 取**计划点名的首选**（`plan.taskId`），`claimEpoch` 取**票实际换来的任务**的 epoch。端口类型把 `consumedForTaskId` 丢掉了（`recallConsumedWakeTicket` 本来就返回它，`wake-ticket.ts:222-226`）。泵签的票默认带备选（`pump.ts:1073-1094`），首选领不到时认领入口合法换成备选并消费票（`task-service.ts:3172-3175`、`:3224`）。
- 失效场景：排队任务 ≥ 2、首选在 90 秒软预留后被别人领走、worker 进程无结局退出（崩溃 / 被杀 / 跑完没调 complete）。
  - (a) 首选任务 epoch 数相同（epoch 是每任务计数、首次认领 = 1，`task-machine.ts:185-186`，所以通常都是 1）⇒ `isPullRoundCurrent` 放行（`worker-result.ts:318`）⇒ **别人在办的任务被判 `worker_exited_without_result`**（`task-service.ts:3511-3529`），output 里写的是本 worker 的 stdout —— 正是 R4-03 要消灭的误伤。
  - (b) epoch 对不上 ⇒ 首选靠 `stale_round` 保住，但本 worker 真正认领的备选**永远没人收尾**：`running` → 租约过期后永久 `lease_expired`。
- 不是回归：修前完全没有 fencing，同样场景一样误伤。是**没收干净**。
- 建议：端口改回完整记录，上报用 `recalled.consumedForTaskId` 当 taskId（MCP 结果路径已经是对的，`task-service.ts:3345`，照它对齐）；补一条用例「绑定票换成备选后进程退出 ⇒ 收尾的是备选，他人在办的首选不动」。
- **存疑**：可达性含时序前提（90 秒软预留被越过、首选因别的原因领不到），读码推出，未复现。

**[minor] N2 · 合法备选认领被泵误报「回执绑定不符」** — `dispatch-pump-service.ts:592-619`

对账只比「挂着这张票的任务」与 `bindTaskId`，不看 `ticket.taskHints` ⇒ 合法换到备选的票下一拍照样告警 + `task.wake_receipt_mismatch` 事件，文案说「回执作废」，而认领早已提交在跑。两侧对「错配」的定义不一致（认领侧 = 在办任务 ≠ 绑定任务；泵侧 = 被换成 ≠ 绑定任务）。`docs/MCP-SPEC.md:2116` 的字面规则同样过宽，与 `:2135`「输了不白跑」相抵。事件无泵外消费者，撤票对已消费的票也是空操作 ⇒ 只是噪音，但会误导运维。建议：对账放过「被换成 hints 内任务」的票，同步改 `:2116` 措辞，补一条「换到 hints 内的备选 ⇒ 不告警」用例。

**[minor] N3 · 进程退出不撤票，注释与 SPEC「任务下一拍自然重排」不准** — `dispatch-pump-service.ts:504`、`:509-515`；SPEC `:2951`

票召不回（服务重启清空票台 `wake-ticket.ts:7-8`、`:154-157`；留档超 512 条被淘汰 `:163-171`）时只记日志，票在票据日志里留到票期（25 分钟，`:80`），而未决票计入并发位负载（`pump.ts:840-843`、`:859`），负载 > 0 的位不参与计划（`:987`）。单并发位的 worker 起来没认领就退出（启动窗口内 exit 0 也算唤醒成功，`wake-adapter.ts:467-472`）⇒ 它的位被死票占满 25 分钟，排队任务饿着。行为是 B05b / FIX4b 既有，FIX5 新写的注释和 SPEC 那句不成立。

**[minor] N4 · `retain:false` 的工作区两条返修路都不改写合同** — `review-service.ts:536`、`delivery-gate-service.ts:366`

`settle` 时 `retain:false` 删 worktree、保留分支、条目落 `recycled`（`task-workspace-lifecycle-node.ts:388-391`、`:400`），而 `archiveReworkWorkspace` 只处理 `retained` ⇒ 不归档也不改写合同 ⇒ 下一轮 `worktree add -b <原分支>` 撞已存在的分支（`:231`），认领失败。评审侧在这种情形下连附注和日志都没有（门禁侧至少写了告警，`:615`）。**C07 / R3-07 既有问题，不在 FIX5 范围**，另立条目。

**[minor] N5 · SPEC §4.5 名单句没同步** — `docs/MCP-SPEC.md:2889`（§4.5 自 `:2867` 起）

仍写「五件 worker 协议工具…其余工具不声明这个键」，与 `:2090` 和代码相反；v1.40 行（`:2949`）却写「§4.5 两种载体的名单句同步」，实际改的是 §2.32。§5.4（`:2939`）承诺的「改 tools 必须同改 SPEC」CI 校验**不存在**（`package.json` / `scripts/` / `.github` 无引用）。另 `stratix_task_result` 至今没有 §2.x 小节。

**[minor] N6 · 版本演进表乱序** — `docs/MCP-SPEC.md:2949-2956`

表应是新的在上，但 v1.41 排在 v1.37 之后。**成因见 §3.2**（合并适配产物，非 FIX5 引入）。另有两行 v1.35、无 v1.34 行、文件头仍写「Spec v1.34」（`:3`）—— 这三项**是基线 `a2822e11` 就有的**，不是本轮回归。

---

## 2. 四个新切片逐个审

### 2.1 E14 缓存感知派单

**派单验收：「这个降级是否安全（不假装复用成功）」⇒ ✅ 通过。**
**另有 1 条 major（验收裁决项：能力未达），若干 minor。**

**降级安全性的逐条核验（全部通过）**：

1. **没有假装复用成功**：决策的唯一消费者是日志行（`wake-adapter.ts:357-368`）；决策**不进** argv / env / cwd（spawn 只由 prompt / worktree / model / 沙箱拼，`:373-387`）。全仓 grep `decideSessionReuse|STRATIX_SESSION_REUSE` 只命中 wake-adapter、两份测试、两份文档，**没有事件或 MCP 消费者**。
2. **日志自带降级声明**：reuse 分支的日志明写「exec 通道无续接旗标，本单按冷启动形态起、登记保留」。
3. **默认关且与基线逐字一致**：`git diff a2822e11 2530359c -- wake-adapter.ts` 对既有行的删改只有 4 行；off 时决策块跳过（`:349`）、第三参 `undefined` 即原路径（`:194`、`:398`）、结算首行返回（`:407`）。**off 时没有写登记或记决策日志的路径**；唯一新增输出是取值非法时的一行告警（合同 `:76` 要求）。
4. **异常退出的 fail-safe**：窗口后非 0 / exit 流被拒 ⇒ 删登记（`:479`、`:484`）；被信号杀（真工厂把 null 折成 1，`node-process.ts:132`）⇒ 删；干净退出但取不到凭证 ⇒ 删（`:416-418`）。取不到 sessionId ⇒ 删 ⇒ 下一单冷启动。
5. **fork 删登记**（`:362-365`），不会把 fork 出来的会话当可复用。
6. **无副作用面**：MCP 入参、任务相位取值、spawn 形态都没改。

**[major] E14-M1 · 开关打开后没有任何功能效果（验收裁决项，不是改码项）** — `src/app/services/wake-adapter.ts:357-361`（reuse 分支只写日志）、`:373-387`（spawn 不受决策影响）

- 合同交付二的核心（`reuse → 复用形态命令`，合同 `E14-cache-aware-dispatch.md:68-70`）与合同测试项（「on + reuse 时带 `--resume`」，合同 `:84`）**都没落地**。on 时 cold / reuse / fork 三个分支的 spawn 完全相同，唯一可观测差异是日志行和内存登记。**合同目标（会话头部跨任务吃缓存）零达成**。
- 失效场景：运维按 `docs/MCP-SPEC.md:2118` 打开 `STRATIX_SESSION_REUSE=1` 期望省 token ⇒ 每单仍是整份开工 prompt 的全新会话（上游 2026.12.1 的 `agent-exec-CfhbH_6I.mjs` 每轮 `randomUUID()`、临时 state 目录 `mkdtemp` 后 `rm`），**缓存命中为 0，成本与 off 完全一致**。
- 判据：**这不是「假装成功」**——报告 `reports/sac/E14-cache-dispatch.md:13/:56/:66-69` 与 `docs/SAC-SESSION-REUSE.md` §4.1 都如实披露了降级，所以第 2 节的降级安全性验收**通过**。但合同交付的能力本身没到，需要裁决：要么接受「机制落地、能力未达」并在 SPEC 与文档文首明写「on 当前无实际复用」，要么退回改走 claude 通道。
- **存疑**：「上游 exec 无续接」只核对了已装 dist 的选项表与源码（`agent exec` 没有 `--session-id` / `--resume`；网关形态 `agent` 有 `--session-id` 但没有 `--cwd` / `--config-override`），**没有真跑 openclaw**（按纪律不起 agent）。

**[minor] E14-m1 · tail-growth 分支在生产不可达** — `wake-adapter.ts:353-354`、`:160`、`:98-103`；`core/dispatch/session-reuse.ts:82`

阈值是 20000 × 0.6 = 12000，而输入 `incomingBriefChars = prompt.length` 恒为整份开工 prompt、封顶 4000（`WAKE_PROMPT_MAX_CHARS`）⇒ 比值上限 0.2，**第 3 条判定对任何池、任何任务都不可能出现**。`core/dispatch/__tests__/session-reuse.test.ts:39-48` 覆盖该分支用的 12001/20000、601/1000 都是生产到不了的输入。文档 `docs/SAC-SESSION-REUSE.md:75`「三条输出都真实计算」与报告 `:69`「tail-growth 重置已有效果」均不实 ⇒ 运维按文档等 tail-growth 日志做成本排查永远等不到；**成本护栏实际只有 task-cap 在起作用**。

**[minor] E14-m2 · `tasksDone` / `approxChars` 是池血脉计数，不是会话计数** — `wake-adapter.ts:350-356`、`:406-415`；`session-reuse.ts:21-24`、`:77-91`

结算用本次**新**信封的 id 覆盖 `sessionId`，`tasksDone = prev + 1`、`approxChars = prev + 本次 stdout 字符`。`tasksDone` 实为「本池连续干净完结的 run 数」，task-cap 在第 9 个 run 触发（`wake-adapter.test.ts:654-678` 钉的就是这个语义）；`approxChars` 从不被决策器读取。当前 fork 无运行时后果（fork 只做一次 `sessionsByPool.delete`），但按日志统计「每会话任务数」会得到与真实会话无关的数字；将来接上真续接而沿用这套结算，计数对象仍然是池。

**[minor，潜伏] E14-m3 · 池键单条登记在池并发 > 1 下不成立** — `wake-adapter.ts:307`、`:348-350`、`:365`、`:406-418`；`core/dispatch/pump.ts:444-482`、`:543-551`

一个能力记录的 `concurrency` 个并发位共用同一个 `pool`，却共用一条会话登记 ⇒ 当前无害，真续接后成真 bug（两个进程同时续接同一会话，合同交错写进一份上下文；后退出者会把前者的健康登记一并抹掉）。文档 `docs/SAC-SESSION-REUSE.md:76-77`「登记与决策无需再动」是过度承诺。

**[minor，潜伏] E14-m4 · 窗口内的两条口径只在降级形态下成立** — `wake-adapter.ts:404`、`:462-466`、`:467-472`

窗口内非 0 退出不动登记（依据是「会话没被碰过」）；窗口内 exit 0 且有信封就 `tasksDone+1`，不看任务有没有真结局（FIX4b 在同一路会把回合收成 failed）⇒ 真续接接上后，worker 续接会话不到 1 秒崩掉，登记仍是「可复用」，重试会继续续接一个停在任务中途的会话 —— 正是合同 `:54-56` 要求弃用的 mid-task 状态。现状可保留，但注释与文档 `:62` 的依据要写成「因 reuse 按冷启动落地才成立」。

**[minor] E14-m5 · 结算依赖的时序没有断言，生产主路径没有用例** — `wake-adapter.ts:399`、`:471`、`:479`、`:484`；`cli-transport/node-process.ts:131-134`

`collectStdoutTail` 不 await，`handle.exit` 落定时同步读 `sessionSeen.sessionId` ⇒ 「sessionId 行已被摘到」隐式依赖真工厂在 `close` 才落定。所有登记用例走的是窗口内 exit 0（`WINDOW_MS = 150`）+ 假 shim `sleep(5)`；**「窗口后 exit 0 ⇒ 登记」这条生产路径没有用例**。日后有人把工厂改成 `exit` 事件落定，登记会静默失效（永远 cold），现有定向用例仍全绿。

**[minor] E14-m6 · sessionId 提取是对上游格式的启发式，且没有上限** — `wake-adapter.ts:106-111`、`:196-197`、`:359`

依赖上游 pretty JSON（缩进 2）和「`sessionId` 键靠后」的键序；捕获 `[^"]+` 无长度和字符集限制，直接进登记和日志行 ⇒ worker 侧往 stdout 打一行 1MB 的 `{"sessionId": "…"}` 会让 1MB 字符串驻留登记，下一单写出一行 1MB 日志。夹具 `wake-adapter.test.ts:507-517` 是手写七行，不是上游真实输出样本。

**[minor] E14-m7 · 三处文档陈述与实现不符** — `docs/SAC-SESSION-REUSE.md:75-77`（tail-growth 不可达 / 「登记与决策无需再动」过度承诺）、`docs/MCP-SPEC.md:2118`（只写缺省 off 和不改入参语义，**没写「on 当前也按冷启动落地」**，读的人会以为打开就有复用）、`reports/sac/E14-cache-dispatch.md:69`（tail-growth「已有效果」不实）、`:62`（「判定次序五条均按合同落地」对第 3 条只在纯函数层成立）。

**[minor, nit] E14-m8** — `wake-adapter.ts:355` 用 `Date.now()` 绕过 `options.now`（`:247-248`，不参与判定，无后果）；`session-reuse.ts:82` 的严格大于在浮点边界不保证数学精确（`3 × 0.6 = 1.7999999999999998`，生产常数下 12000 精确）；泵的 env 注入口没透传给 adapter（`dispatch-pump-service.ts:491-498` 没把 `options.env` 传给 `createWakeAdapter`，adapter 读 `process.env` `wake-adapter.ts:294`）⇒ 组合根经泵的 env 口注入 `STRATIX_SESSION_REUSE:'1'` **不生效**（与 `STRATIX_SANDBOX_RO` 同口径，既有非 E14 引入）。

---

### 2.2 L1 任务账本投影

**派单验收：投影失败不影响主事务（fire-and-forget）、rebuild/verify 幂等、CLI 零模型调用。**
**结论：blocker 0、major 5、minor 17。三个验收项：① 通过；② 通过（正常内容下）；③ 通过。另有 5 条 major。**

**验收逐项**：

- ✅ **fire-and-forget（投影失败不影响主事务）**：`storage.ts:534-543` 的 `syncLedgerProjection` 双重 try/catch，投影写失败被吞；`persistTask`（`:555`）与 `persistTaskStrict`（`:572-573`，在 `saveAtomically()` **之后**）都走它；投影失败不进「没落上」的裁决信号。`syncTask`（`ledger-projection-service.ts:137-156`）全路径 try/catch，`readExistingNotes` 自带 catch（`:128-135`），ENOSPC / EROFS / ENOTDIR / EACCES 都只告警。
- ✅ **CLI 零模型调用**：`scripts/stratix-ledger.mjs` 只 import `node:fs`、`node:module`、`node:path`、`node:process`、`runtime-paths.ts`、`ledger-projection.ts`、`sql.js` —— **没有 http / fetch / 模型 SDK / `child_process`**。CLI 不落盘（内存库不 export）。
- ⚠️ **rebuild / verify 幂等**：**正常内容下成立**（两次 rebuild 逐字节相同）；但「正文含字面量 `## notes`」时往返不变式被打破（M4），且 rebuild 与活引擎的协作有两条 major（M2、M3）。`verify` 的绕过面也核过：正文篡改加 notes 同改 / `## notes` 提前 / notes 整段替换 / 文件截断全部检出；只有「仅追加 notes」与「整段删除 notes」不算漂移（设计如此）。

**[major] L1-M1 · 写路径漏接线** — `src/app/services/persistence/instance-loader-node.ts:249`、`:269`、`:392`（调用点 `src/stratix-gateway/service/boot.ts:854`、`:893`；副本恢复 `instance-loader-node.ts:609`）

开机对账与副本恢复直接调 `upsertTask(db, {...task, status:'failed'})`，绕过 `persistTask` / `persistTaskStrict` ⇒ 投影不更新。`grep upsertTask(` 的非测试调用点共 7 处：`storage.ts:552`、`:569` 接了投影，其余 5 处（上述 3 处 + `goal-cli.ts:198`、`:231`）都没接。
- 失效场景：任务 T 处于 running 时服务重启 ⇒ boot 把 T 落成 failed，但 `ledger/tasks/T.md` 永久停在 `phase: running`，带 `claim worker=… epoch=N`、没有 `outcome` 行；此后 T 不会再有 persist，投影不自愈。`rebuildAll` / `verifyAll` 在生产没有调用方 ⇒ 操作者跑 `stratix-ledger list --phase running` 看到的正是 task_243 注释里描述过的「重启后仍 running」真机事故，只是换了个面。
- 附带：`reports/sac/L1-ledger-projection.md:48` 写「`persistTask`:545 / `persistTaskStrict`:566 承接全部任务写路径」，与代码不符。

**[major] L1-M2 · 哨兵残留无自愈，一次失败的 rebuild 静默停掉全部投影同步** — `src/app/services/ledger-projection-service.ts:139-146`、`:225`；`scripts/stratix-ledger.mjs:319`、`:343`

`.rebuilding` 只在 rebuild 成功收尾时撤除。CLI 在 `:319` 先写哨兵，之后任何一步抛错（首条查询失败、某行渲染抛错、孤儿 `unlinkSync` 失败、ENOSPC、Ctrl-C / 被杀）都留下哨兵；引擎侧 `syncTask` 见哨兵即 `return`（`:144`），每进程只告警一次。
- 实证（`/tmp/l1-review-probe/e2e.mjs` 实验 3、`e2e2.mjs` 实验 B）：0 字节库文件 ⇒ `rebuild` exit 1、报 `no such table: character_tasks`、哨兵残留；一行 `task_meta.pipeline.lastError` 是数组 ⇒ exit 1、报 `text.split is not a function`（**不带任务 id**）、零投影写出、哨兵残留。
- 失效场景：对活动库跑 `rebuild` 中途失败 ⇒ 此后每次任务写都被跳过，**投影全量停更**。`verify` 不检查哨兵，引擎启动不清哨兵，哨兵里的时间戳没人读。唯一恢复路径是一次成功的 rebuild，而没人会知道需要重跑。
- 建议：`verify`/`list`/`show` 把残留哨兵连同年龄报出来；哨兵写 pid，`syncTask` 用 `process.kill(pid,0)` 判死进程或加 TTL；引擎启动清残留；CLI 首条查询成功后再落哨兵 + 注册信号处理。

**[major] L1-M3 · CLI 把滞后且非原子落盘的磁盘库文件当真相** — `scripts/stratix-ledger.mjs:208-216`、`:313-349`；`src/stratix-database/sqlite-adapter.ts:184-190`

引擎把 sql.js 整库放在内存里、写后 100ms 防抖，`save()` 是**非原子**的 `writeFileSync`（先截断再写）；CLI 在 `:214` 一次性 `readFileSync`，此后没有任何与活引擎的协调。
- 实证（`e2e.mjs` 实验 1）：`verify` 报 `DRIFT mismatch task_A` + `DRIFT orphan task_C`；`rebuild` exit 0，把 task_A 的投影从 completed **回退**成 queued，把活任务 task_C 的投影当孤儿**删掉**；之后再 `verify` 反而 ok（投影与那份过期快照一致了）。
- 失效场景：① 任务 C 的行落了内存库但还没刷盘（≤100ms 窗口）⇒ rebuild 的快照里没有 C，C.md 被当孤儿删除（引擎在哨兵期间跳过重同步，要等 C 下一次 persist 才回来）；② 任务 A 在快照之后才转终态 ⇒ 重建把 A 回退到旧相位，这是 A 的最后一次写，**投影永久停在旧相位**；③ 刷盘进行中读文件 ⇒ 0 字节 / 截断库（`torn.mjs`：任意比例截断都报 `database disk image is malformed`），落到上一条的哨兵残留。
- 建议：rebuild 前请求引擎 flush 或让引擎在写哨兵前落一次 `saveAtomically()`；孤儿清除只删「mtime 早于本次快照」的文件或改隔离到 `ledger/orphaned/`；rebuild 收尾打印快照 mtime。

**[major] L1-M4 · `## notes` 标记没有行首锚定，往返不变式在正文含该字面量时被打破** — `src/core/ledger/ledger-projection.ts:308-312`、`:320-323`、`:329-334`

`extractLedgerNotes` 用 `content.indexOf('## notes')` 取第一次出现，没有行首 / 行尾约束；标题（prompt 首行）与 `err=`（`lastError` 首行）都是自由文本。
- 实证（`probe.mjs` A/B、`e2e.mjs` 实验 2）：标题含 `## notes` 时每次重渲染 179 → 346 → 513 → 680 → 847 字节，**每次增加一份正文**；真实 CLI 连续 4 次 `rebuild`：223 → 421 → 619 → 817 字节，每次 exit 0；`verify` **永久** `DRIFT mismatch`；`note` 命令看到 `includes` 为真，不补标题行，备注直接接在正文后面。
- 失效场景：某任务 prompt 首行带 `## notes`（本仓这种「需求里贴 md 片段」的任务很常见）⇒ 每次心跳续租（`task-service.ts:3276`）都重写一遍，**文件随任务寿命线性膨胀**，`verify` 对该任务永久红，rebuild 越修越大。
- 建议：标记改成行首锚定的正则 `/^## notes\s*$/m` 取最后一次出现；`appendLedgerNote` 用同一个判定函数；往返不变式测试补「标题含 `## notes`」「err 含 `## notes`」两个用例。

**[major] L1-M5 · goal 行在生产永不渲染** — `src/core/ledger/ledger-projection.ts:280-281`（只读 `goalText` / `goalPhase`）；`scripts/stratix-ledger.mjs:225`（SQL 不选 `goal` 列）

**这是 L1 × E15 的合并缝**（详见 §3.3）：E15（schema v20，晚于 L1 合入）把 goal 落成 `PersistedTaskRecord.goal` 对象（`task-record-dao.ts:698-707`、`:911`），而 `ledgerTaskRowFromRecord` 只读顶层 `goalText` / `goalPhase` —— 这两个名字在非测试代码里**只出现在 `ledger-projection.ts` 本身**，没人供数 ⇒ 任何带 goal 的任务，投影恒为 `- goal: — —`。合同 `L1-ledger-projection.md:14` 把「goal 变更」列为写路径触发点、md 结构第 6 行要求渲染相位和文本，**当前都不成立**；`goal-cli.ts` 的两条直写也不触发投影。`ledger-projection.test.ts:195` 的「goal 字段给了就透传」测的是没人供数的死路径。

**L1 的 minor（17 条，摘要）**：孤儿清除键空间错配（`ledger-projection-service.ts:206` 的 `seen` 存原样 id vs 安全化文件名；实测 `a:b` / `任务:一` / `x y` 会把自己刚写的投影当孤儿删掉，且 `a:b`/`a/b`/`a_b` 共用 `a_b.md` 互相覆盖 —— **引擎生成的 id 全安全，只有 `POST /api/storage/tasks` 不校验字符集（`storage.ts:308-310`），属潜伏**）；UTF-16 码元截断会切开代理对 ⇒ `verify` 永久误报（`ledger-projection.ts:131-136`）；`note` 静默截断（120 字进、95 字出，`:403-404`）；**合同要求「异步」，实现是同步内联**（每次任务写都在写路径上同步跑 existsSync/mkdirSync/readFileSync/writeFileSync/renameSync，健康盘 0.1–0.3ms、慢盘无上界；心跳续租内容不变也整文件重写，没有 skip-if-unchanged —— 合同 `:14,:51-52` 与偏差清单未声明）；一行坏形状数据（`lastError` 是数组）中断整表 rebuild，报错不带任务 id（`ledger-projection-service.ts:172` / `stratix-ledger.mjs:326`）；测试缺口（合同 `:67` 要求的「mock 写失败 → 主事务仍成功」没有接线级用例；`stratix-ledger-cli.test.ts:230-240` 的「只读库」断言没覆盖唯一写盘的 rebuild；没有哨兵残留后 syncTask 停摆的用例；往返不变式只测 happy path）；**rebuild / verify 有两套实现**（CLI 自己抄了一份，已分歧：CLI 的孤儿 `unlinkSync`（`:333`）没有逐文件 try/catch，一个文件删不掉就报「重建中断」exit 1 并留哨兵，而投影其实已全部写好；service 版 `:214-222` 有保护）；孤儿清除会删掉人工放的 `.md` 备份；`note` 不查库；跨进程丢更新（`note` 与引擎 `syncTask` 对同一文件都是无锁读改写）；notes 段尾空行 / 文件末尾无换行被 verify 误报；tmp 残留不清；`rebuildAll`/`verifyAll` 的 async 签名里没有 await（同步阻塞大循环，当前无生产调用方）；CLI OFFSET 分页整体 O(N²)；`updated_at` 实为相位边界时刻；exit 1 混用「有漂移」与「IO 失败」；缺省 dataDir 依赖 cwd 与 env；`list` 对读不了的投影静默跳过；两个 CLI 同时 rebuild 哨兵不互斥；注入的 `logger` 自己抛错会穿出 no-throw（生产缺省 `console.warn` 不触发）；CLI stderr 两条 Node 实验警告污染输出；`verify` 每任务读文件两次。

---

### 2.3 E15 goal 爬山

**派单重点：propose 只提案不采纳（采纳权在状态机）、goal.phase 独立于任务相位、MCP 新工具的 scope guard 覆盖。**
**结论：blocker 0、major 2、minor 5。三个重点：① 通过；② 通过；③ 有 gap（minor）。**

**重点 ①「propose 只提案，采纳权在状态机」⇒ ✅ 通过。**
`stratix_goal_propose` 的 handler（`src/stratix-gateway/mcp/tools/goal.ts:159-177`）只调 `service.proposeGoal`，`proposeGoal` 只把提案放进**进程内** `proposals` map（不进 WorldState、不落库）；采纳发生在 `advanceScored`（`src/app/services/goal-service.ts:303-343`）里，由 `advanceGoalRound`（core 纯函数）按分数裁决（严格更优才 `version + 1`）。工具文件自己的「禁止事项 ②」与 SPEC `:2509`、`:2786` 的措辞与代码一致。`mcp/tools/goal.ts:12` 的注释「提案与采纳分离是铁律：agent 不能既爬山又改山」落到了代码。

**重点 ②「goal.phase 独立于任务相位」⇒ ✅ 通过。**
`GOAL_PHASES` = `climbing|converged|stalled|aborted`，`TaskStatus` 是另一套 6 值词表；`src/core/goal/__tests__/hill-climb.test.ts:244-270` 用取值域断言钉住两套词表**零交集**。`goal-service.ts:15` 注释与 SPEC `:2634`（「任务相位（TaskStatus）一字不动」）与代码一致。`computeGoalScore`（`src/core/goal/score.ts`）与 E15 合同逐项相符：60 基座（门禁红 / 缺证据 = 0）+ approve 40、request_changes 按 blocker −25 / major −12 / minor −3 计负、clamp 0..100、fail-closed。

**重点 ③「MCP 新工具的 scope guard 覆盖」⇒ ⚠️ 有 gap（minor）。**
三件 goal 工具**都不在** `TASK_SCOPE_WHITELIST`（`src/stratix-gateway/mcp/scope-guard.ts:170-181`，仍十件；`git diff a2822e11..HEAD` 对该文件为空）⇒ 带作用域令牌的 worker 调三件全部被 `tool_not_whitelisted` 拒（`evaluateTaskScope` `:283-285`）。而 E15 合同 `:6` 明写「**worker 只读 goal（goal_get）**」—— 这条**没有落地**。另外三件工具的 `inputSchema` 都**不声明** `scope_token` 键且 `additionalProperties: false`（`mcp/tools/goal.ts:80-91` / `:134-156` / `:195-217`）⇒ 没有 `Authorization` 头能力的 worker（B05b 那种嵌入式 exec 进程）**连令牌都带不进来**，schema 门先拒。
- 白名单被用例钉死（`src/stratix-gateway/mcp/__tests__/scope-guard.test.ts:658`「恰好这十件，按名字判定」）⇒ 要补 `goal_get` 必须同时改白名单与该用例。
- 影响面：goal 面主消费者是副驾（SPEC `:2953`「副驾白名单三件全开」），worker 只读这一条是合同里的一行 ⇒ 定 minor，但**属合同未落地**，建议单列条目。

**[major] E15-M1 · `stratix goal set` / `abort` 对活网关是静默写丢失** — `scripts/stratix-goal.ts`（CLI 入口）、`src/app/services/goal-cli.ts:198`、`:231`、`src/app/services/persistence/task-record-dao.ts:564`、`src/stratix-database/sqlite-adapter.ts:184-190`、`src/stratix-database/StratixDatabase.ts:1780-1783`

- 机制：引擎用 sql.js 把整库放在**内存**里（`StratixDatabase.ts:232` 的 `private db: Database`），落盘 = `save()` 的 `writeFileSync(dbPath, this.db.export())`（**整库覆盖**，非原子），写后 100ms 防抖；CLI 是**另一个进程**打开同一个文件（`scripts/stratix-goal.ts:160` `new Database(dbPath)`，路径口径与引擎一致：`<dataDir>/stratix.db.sqlite`，见 `:42-43` 与 `StratixDatabase.ts:239-241`）⇒ CLI 的写入只是改了磁盘上的文件，**网关内存里那一行还是旧值**。
- **实证（本轮我跑的真探针，`/tmp/e15-cli-write-probe/probe.ts`、`probe2.ts`，`npx tsx` 跑真实 `sqlite-adapter`）**：
  - ② CLI 落盘后 / 网关下一次保存前：`goal="{\"text\":\"G\",\"version\":1}"`
  - ③ 网关下一次 `save()` 之后：`goal=null`
  - ③ 网关 `close()`（关机保存，`StratixDatabase.close()` → `db.close()` → `save()`）之后：`goal=null`
  ⇒ **`stratix goal set` / `stratix goal abort` 写的 goal 会被活网关的下一次保存（任何任务写后 ≤100ms）或关机保存整个抹掉**，无报错、无告警。
- 为什么 `COALESCE` 救不了：DAO 的 upsert 是 `goal = COALESCE(excluded.goal, character_tasks.goal)`（`task-record-dao.ts:564`），右值是**网关内存快照里的那一行**（= NULL），不是磁盘上的新值 ⇒ 网关保存时把 NULL 一起 export 出去，CLI 的值随之消失。**`scripts/stratix-goal.ts:18-19` 的断言「upsert 的 `goal = COALESCE(excluded.goal, …)` 已保证网关快照不会抹掉这里的值」是错的**（探针已证伪）；同段「挂完即想进泵视野需重启网关」也只说了可见性，没说**活网关会把它抹掉**。
- 失效场景：运维在网关运行时执行 `stratix goal set task_x --text "..."` ⇒ 以为挂上了 ⇒ 下一单任务写就把 goal 抹掉 ⇒ 任务不进爬山循环（`goal-service` 看不到 goal ⇒ 一切钩子空转），且**没有任何提示**。E15 的唯一挂载入口就是这条 CLI（没有 MCP 工具挂载、`task_enqueue` 也不接受 `goal` 参数）⇒ 特性入口本身静默丢数据。
- 只有「停网关 → 跑 CLI → 起网关」这一条路可用。
- 建议：CLI 走一条与活引擎协调的通道（管理口 flush / 或 CLI 在写前检查活实例并拒绝），或改 `save()` 为按行/事务合并；至少在 CLI 侧明确「网关在跑时不要用本命令」并让命令**检测活引擎后非零退出**，而不是假装成功。

**[major] E15-M2 · `stratix_goal_advance` 读调用方给的任意路径，无归属校验与体积上限 ⇒ 可伪造证据「假装收敛」** — `src/app/services/goal-service.ts:220-238`（`loadGateEvidence`，`readFileSync` 在 `:224`）、`:240-254`（`loadVerdictEvidence`，`readFileSync` 在 `:242`）

- 现象：工具入参 `gate_result_ref` / `review_verdict_ref` 是**调用方给的文件路径**，服务层直接 `readFileSync(ref, 'utf8')`：
  - **无归属校验**：`mcp/tools/goal.ts:13` 的「禁止事项 ③」写着「ref 只应是**这条任务自己的**证据文件」，但**没有任何代码强制**。没有 containment 检查（不在 `<dataDir>/task-artifacts/<taskId>/` 之下）、没有 taskId 交叉核对。
  - **无体积上限**：整文件读进内存；`/dev/zero` 之类特殊文件会**阻塞事件循环**（网关主线程）。
  - **伪造即可收敛**：任意一份内容为 `{"passed":true}` 的 JSON ⇒ 门禁基座 60；再任意一份通过 C08 verdict 校验的 `{"decision":"approve"}` ⇒ +40 = **满分 100 ⇒ `converged`**。`goal_advance` 不在作用域白名单 ⇒ 只有 legacy principal（不带 `st_` 令牌的调用）能调；legacy 在本仓是「原路径全权」（`scope-guard.ts:247-248`、`:268`），所以这不是提权，但**E15 的打分口径（合同核心：分由真实门禁 / 评审结果决定）被绕过**——只要能调用 MCP 就能宣称「触顶仍未达标 / 已收敛」。
  - 附带：`loadGateEvidence` 读不出就返回 null ⇒ fail-closed 按 0 分（这一侧是对的）。
- 建议：`ref` 解析后强制落在 `<dataDir>/task-artifacts/<taskId>/` 之下并与 `task_id` 交叉核对；读之前 `stat` 体积上限（1MB 量级）；形状校验与归属校验都放在服务层（工具层不背这个责任）。
- **存疑**：未做越权复现（未构造真实收敛）；结论来自读码 + 探针口径推断。

**[minor] E15-m1 · `onGateOutcome` 把「没跑门禁」也当成一轮消耗掉，可产生假 `goal_stalled`** — `src/app/services/goal-service.ts:441-451`

`onGateOutcome` 对**任何**非 `gates_passed` 的 outcome 都推进一轮：`rework` / `needs_copilot` 按红算 0 分是对的，但 `skipped` / `workspace_missing`（没有门禁证据）也按 fail-closed 0 分推进（`advanceScored` `:303-343`，`gateResult: null` ⇒ `computeGoalScore` 0）⇒ **门禁一次都没真跑过也能把轮次耗光**，触发 `goal_stalled`（「触顶仍未达标」），这是一个对操作者的**误导信号**。行为在 `goal-service.ts:110-111` 的注释里是明示的设计（fail-closed），故定 minor；建议 `skipped` 这类「没跑」不消耗轮次（或轨迹行标记 `skipped` 区分）。

**[minor] E15-m2 · goal 变更不经投影，CLI 直写不经投影** — `src/app/services/goal-cli.ts:198`、`:231`（走 `upsertTask` DAO，绕过 `persistTask` / `persistTaskStrict`）；与 §2.2 的 L1-M1 / L1-M5 同源。

**[minor] E15-m3 · `scripts/stratix-goal.ts` 在 jest roots 之外，无用例** — jest 的 roots 只有 `tests/` 与 `src/`（`scripts/` 不收），故 CLI 入口（argv 解析 / 开库 / 退出码）零覆盖；同理 `scripts/stratix-ledger.mjs` 也不在 roots 内（但 L1 另在 `src/` 下补了测试文件）。

**[minor] E15-m4 · goal CLI 缺省 dataDir 与引擎口径不同** — `scripts/stratix-goal.ts:65` 用字面量 `'stratix-data'`，引擎用 `resolveRuntimePaths().dataDir`（含 env / 平台约定，`src/app/services/runtime-paths.ts:19`、`:44`）⇒ 设了 `STRATIX_DATA_DIR` 时 CLI 会去另一份库（表现为「库文件不存在」exit 1，不会静默写错库，但错误信息误导）。

**[minor] E15-m5 · `goal_get` 的 `trail_tail` 读轨迹文件没有体积上限** — `goal-service.ts:110`（`trailPathOf`）与轨迹读口；轨迹是 jsonl 追加写，长期运行会变长（与 §2.2 / E15-M2 的体积上限问题同源，一并处置）。

---

## 3. 合并适配回归扫描

父会话手解的三处拼接（`types.ts` / `envelope.ts` / `pull-result.test.ts`）**逐字核对结论：正确**。另扫出**两处父会话未覆盖的合并缝**（MCP-SPEC 的版本号、L1 × E15 的 goal 形状）。

### 3.1 三处手解拼接 —— ✅ 正确

| 拼接点 | 核对方式 | 结论 |
|---|---|---|
| `src/stratix-gateway/mcp/types.ts:276-302`（`MCP_ERROR_CATALOG`） | 运行时读出有序码表，与 `envelope.ts:188-221` 逐项比对 | 两份**各 34 枚、集合相同、顺序逐项相同** |
| `src/stratix-gateway/mcp/envelope.ts:188-221` | 同上 | 同上 |
| `src/stratix-gateway/mcp/__tests__/pull-result.test.ts:208`（错误码目录次序断言） | 断言值与运行时目录比对 | 断言的段序（`internal_error` 在 `-6`/`-5`/`-4`；三个 goal 码连续；末尾 `task_scope_violation`）**与实际目录一致** |

- 尾段次序：`task_not_held → claim_epoch_mismatch → wake_receipt_mismatch → goal_not_found → goal_not_climbing → goal_evidence_unreadable → internal_error → task_scope_violation`。
- 冲突分隔符吃掉的两处字符（`/**` 与 `},`）已复原：types.ts / envelope.ts 的注释块闭合完整（`tsc` 级别的语法由全量 jest 通过佐证；jest 编译了这两个文件并跑了 10318 个用例）。
- `wake_receipt_mismatch` 可重试 = 否（`envelope.ts:195`、SPEC `:3481`）三处一致。

### 3.2 [major] MCP-SPEC 版本号：E15 与 FIX5 撞了同一个 v1.37，父会话只改了 5 / 14 处

- **根因**：E15 分支自己把 goal 三件工具标成 **v1.37**（`git show 04194546:docs/MCP-SPEC.md` 中 14 处：§2.38/§2.39/§2.40 标题与其引言、§2.41 服务映射表、§3.1 只读/写工具清单、§4.2 动词登记、版本演进表行、附录 A 三行错误码）；FIX5 分支独立把 R4-01 也标成 **v1.37**（`git show b94f26d6:docs/MCP-SPEC.md` 的版本演进表有 `| v1.37 | … 回执唯一绑定（SAC FIX5 · R4-01）…`）。
- **手解的改动**：把 E15 的版本改名为 **v1.41**，但**只改了 5 处**：`docs/MCP-SPEC.md:2634`（§2.41 服务映射表）、`:2953`（版本演进表行）、`:3482`、`:3483`、`:3484`（附录 A 三行错误码）。
- **残留 9 处仍写 v1.37**（全部是 goal 相关）：`:2459`（§2.38 标题）、`:2462`（§2.38 引言）、`:2506`（§2.39 标题）、`:2509`（§2.39 引言）、`:2556`（§2.40 标题）、`:2559`（§2.40 引言）、`:2673`（§3.1 只读工具清单）、`:2674`（§3.1 写工具清单）、`:2784`（§4.2 动词登记）。
- **后果（这是本轮最实的一处合并缺陷）**：
  1. **规范文档里两个不同功能都叫 v1.37** —— `:2952` 是 FIX5 的「回执唯一绑定」，`:2459` 等 9 处是 E15 的「goal 爬山循环」，而版本演进表（`:2953`）把 goal 记成 v1.41。读者按章节里的版本号查演进表会查错。
  2. **版本演进表不再是「新的在上」**：现状 `v1.40(2949) → v1.39(2950) → v1.38(2951) → v1.37(2952) → v1.41(2953) → v1.36(2954)` ⇒ v1.41 排在第 5 位；按表首读「当前版本」会读错。
  3. `reports/sac/E15-goal-hillclimb.md:97` 仍宣称 v1.37。
- **不是本轮引入的（基线已有，别混账）**：版本演进表有两行 v1.35、缺 v1.34 行；文件头仍写「Spec v1.34」（`:3`）—— `git show a2822e11:docs/MCP-SPEC.md` 已如此。
- 建议：把残留 9 处的 v1.37 一并改成 v1.41；把 v1.41 行移到表首；头部版本号与表首对齐；E15 报告 `:97` 同步。

### 3.3 [major] L1 × E15 的 goal 形状缝：投影的 goal 行永远渲染 `—`

- L1（先合）假定 goal 是记录上的**两个扁平字段** `goalText` / `goalPhase`（`src/core/ledger/ledger-projection.ts:280-281`）；E15（后合，schema v20）把 goal 落成**一段 JSON**（`task-record-dao.ts:252` 的 `goal TEXT` 列、`:666-670` 的序列化、`:674-707` 的解析）。两者形状不同，而 `ledgerTaskRowFromRecord` 读的是扁平字段 ⇒ 无人供数 ⇒ 恒 `- goal: — —`（详见 §2.2 的 L1-M5）。CLI 的 SELECT（`scripts/stratix-ledger.mjs:225`）也不选 `goal` 列。
- 这是**合并顺序造成的缝**，不是任一分支单独的错误；但因为两个分支都已在 HEAD 上，评审要按「当前 HEAD 的行为」记账。
- 附带：E15 的 goal 挂载 / 中止走 `upsertTask` 直写（`goal-cli.ts:198`、`:231`）⇒ 连 §2.2 L1-M1 那条「写路径漏接线」也一起命中：goal 变更在投影里看不见。

### 3.4 其余合并面扫描结论（未发现新问题）

| 面 | 结论 |
|---|---|
| schema 版本 19 → 20 | `TARGET_SCHEMA_VERSION` 已升；`goal` 列是纯加列（`task-record-dao.ts:441` `ALTER TABLE … ADD COLUMN goal TEXT`），且**排在表重建之后**（`:511`）⇒ 重建不会把 goal 列搬丢。L1 的 CLI 只 SELECT 老列子集，不受影响。 |
| MCP 工具件数 / 位次 | `server.ts:140` 追加 `...GOAL_MCP_TOOLS`（order 29.94–29.96，插在 `stratix_review_submit` 之后），既有工具相对次序不变（客户端提示词缓存只追加段）。SPEC §2.0 排序位（`:2634` 附近）已同步。 |
| 错误码目录 | 见 §3.1，一致。 |
| `pull-result.test.ts` 断言 | 见 §3.1，与运行时目录一致。 |
| 测试增减 | 全范围（`a2822e11..HEAD`）删掉的 10 行 `it`/`test` 都有一一对应的 `+` 行（3 处 FIX5 改名、3 处 schema 19→20、4 处 E15 工具件数 / 位次改名）；没有删除的测试文件或 `describe`；FIX5 范围零放宽（§1）。 |
| E14 × E15 / L1 的交叉 | E14 只动 `wake-adapter.ts` + 新增 `core/dispatch/session-reuse.ts`，与 E15 / L1 无同文件冲突；L1 只动 `core/ledger/` + `ledger-projection-service.ts` + `storage.ts` 的写路径尾巴，与 E15 的 `goal` 列无冲突（除 §3.3 的形状缝）。 |
| 泵钩子接线 | E15 的 `pumpHooks.onGateOutcome / onVerdictApplied / onRoundWithoutVerdict` 走可选注入（不给 = 与 v1.36 逐字一致），与 FIX5 的 `onProcessExit` 钩子是不同钩子，无相互覆盖。 |
| D11 事件 | `CopilotEventKind` 新增四个 goal 变体 + `GET /api/copilot-events` 挂载点（本版从「未挂载」变「已挂载」，SPEC `:2953` 已标 ⚠️）。 |

---

## 4. 结论

**未闭环的 major（本轮必须回修）**：

| # | 切片 | 条目 | 位置 |
|---|---|---|---|
| 1 | L1 | L1-M1 写路径漏接线（开机 / 副本对账不经投影） | `instance-loader-node.ts:249,269,392` |
| 2 | L1 | L1-M2 哨兵残留静默停掉全部投影同步 | `ledger-projection-service.ts:139-146,225`；`stratix-ledger.mjs:319,343` |
| 3 | L1 | L1-M3 CLI 把滞后 / 非原子的磁盘库当真相 | `stratix-ledger.mjs:208-216,313-349` |
| 4 | L1 | L1-M4 `## notes` 无行首锚定 ⇒ 线性膨胀 + 永久漂移 | `ledger-projection.ts:308-312` |
| 5 | L1 | L1-M5 goal 行永不渲染 | `ledger-projection.ts:280-281` |
| 6 | E15 | E15-M1 `stratix goal set/abort` 被活网关静默抹掉 | `scripts/stratix-goal.ts` + `sqlite-adapter.ts:184-190` |
| 7 | E15 | E15-M2 `goal_advance` 读任意路径、无归属与上限 ⇒ 可伪造收敛 | `goal-service.ts:220-238,240-254` |
| 8 | FIX5 | N1 备选认领路径上退出上报认错任务 | `dispatch-pump-service.ts:507-519` |
| 9 | E14 | E14-M1 开关 on 零功能效果（验收裁决项） | `wake-adapter.ts:357-361,373-387` |
| 10 | 合并 | MCP-SPEC 版本号：goal 三件工具 9 处仍写 v1.37，且与 FIX5 撞号 | `docs/MCP-SPEC.md:2459,2462,2506,2509,2556,2559,2673,2674,2784` |

**本轮通过 / 达成的**：

- **FIX5 五条闭环验收**：R4-01 ✅、R4-02 ✅（含 ④ 不需要的判断正确）、R3-02 半边 ✅、R4-03 机械检查点全过但备选认领路径未收干净（N1）、R3-03 代码 ✅ / SPEC §4.5 半（minor）。
- **E14 降级安全性验收**：✅ **通过** —— 没有假装复用成功（决策不进 argv / env / cwd、只有日志消费者）、日志自带降级声明、默认关与基线逐字一致、异常退出 fail-safe、fork 删登记。**但合同交付的能力本身未达（E14-M1，需裁决）。**
- **L1 三条验收**：fire-and-forget ✅、CLI 零模型调用 ✅、rebuild / verify 幂等 ⚠️（正常内容成立，`## notes` 字面量时打破）。
- **E15 三个重点**：propose 只提案 ✅、goal.phase 独立于任务相位 ✅、新工具 scope guard 覆盖 ⚠️（合同「worker 只读 goal」未落地；白名单仍十件且被用例钉死）。
- **合并三处手解拼接**：✅ 逐字正确（34 码、两份有序清单逐项同序、测试断言与运行时一致）。

**minor 不挡 approve**（共 30 余条，见各节），但其中 R3-03 的 SPEC §4.5 名单句（`docs/MCP-SPEC.md:2889`）与 §3.2 的版本号残留在同一份规范文档上，建议一并回修。

**裁决建议**：第 1–8 条按 major 回修（其中 1、4、6 三条有**静默丢数据 / 假信号**性质，优先级最高：投影永久停更、投影文件线性膨胀、goal 挂载被抹）；第 9 条（E14 开关零效果）请父会话给出「接受为机制落地」或「退回」的明确裁决；第 10 条是文档级回修，成本极低。

---

verdict: request_changes
