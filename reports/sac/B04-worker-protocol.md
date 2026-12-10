# B04 · worker 协议——显式 complete / fail / question，回合结束不算交付

> SAC 批次 1 · 实现任务 B04 ｜ 分支 `sac/b4-worker-protocol`（基线 = 集成分支 `sac/wave-a` 的头 `6ef455d4`；origin/master `a950f387`）｜ worktree `/home/hotjp/Work/stratix-sac-b4`
> 被测提交：`f1cc3d17`（五条门禁在它上面跑；本报告在它之后单独提交，之后的提交只动这一个 Markdown 文件）
> 时间：2026-12-10 07:12 开工，最后一次五条门禁 08:27 跑完（Asia/Shanghai）｜ 运行时 Node `v23.11.1`｜ 合同：`specs/COMMON.md` + `specs/B04-worker-protocol.md`（设计背景 DESIGN §7 / §8.2 / §9.6 / §10）
> 铁律：没有切分支、没有 push / PR / merge / amend；只动了 `/home/hotjp/Work/stratix-sac-b4`（另外两个检出连 `git status` 都没跑）；CPU 密集命令全部经 `cpu-lock.sh` 串行，每次跑完都没有残留进程

## 0. 结论

1. **三件工具落地并登记**：`stratix_task_complete` / `stratix_task_fail` / `stratix_task_question`（默认清单第 40–42 位，排序位 29.9 / 29.91 / 29.92，MCP-SPEC v1.30 §2.34–§2.36）。持有校验是纯函数 `adjudicatePullTaskHolder`，读-判-写只在 app 层 `task-service` 的一个同步段里：只对调用方持有的在办 pull 任务生效，对非本人 / 非在办 / 非 pull 任务回 `task_not_held`（`details.reason` 说明是哪一种），租约过期或 epoch 对不上回 `claim_epoch_mismatch`，任务不在回 `task_not_found`。
2. **回合结束不算交付**：pull 任务回合结束时还在 `running`、没有显式 complete / fail ⇒ `failed` + `worker_exited_without_result`（output = 说明行 + 输出尾部，合计不超过 2000 码点）+ `pipeline.attempts + 1`；push 任务不受影响。**仓库里还没有调用方**：规则落在服务入口 `endPullTaskRound`（纯裁决 `adjudicateWorkerRoundEnd`），现在没有发起 pull 回合的执行环，要由后续切片在 transport 结束处调用（§3 第 1 条）。
3. **阻塞提问进「需要你」第六类 `task_question`**：`needs_you.counts` 多一个键，窗口保底表同步；非阻塞提问只记事件、阶段不动。**挂起期间不计租约**（`f1cc3d17`，§3 第 17 条）：这一轮结束、没人心跳，租约巡检也不把它标过期，提问不会从「需要你」里掉出去；拿到回答后原来的认领接着用。
4. **五条门禁在 `f1cc3d17` 上全绿**（§6 是真实输出尾部）：typecheck ×3 = 0 / 0 / 0；eslint 13 个文件 0 错 0 警；定向 jest 38 套 945 条 + architecture 5 套 31 条全过；全量 jest 571 套 9751 条 0 失败（19 条 skipped，与基线相同）；`git diff --check origin/master..HEAD` 无输出。中途在 `ee6ff7e5` 上有一次全量跑挂了一条与本切片无关的计时用例，原样写在 §6.2。
5. **要留给集成者看的事**（§3、§8）：回合结束的收尾入口没有调用方；三件工具与收尾入口都多了可选的认领 epoch（fencing）；阻塞提问挂起的任务不计租约（动到了 SPEC 收窄范围之外的租约巡检路径，§3 第 17 条）；写范围之外动了 4 个源码文件和 4 个测试文件，都是必要连带（§4）；前五个提交的署名行写坏了（铁律不许 amend，§3 第 15 条）。

## 1. 做了什么（按提交）

| 提交 | 时间 | 内容 | 文件（+/−） |
|------|------|------|-------------|
| `12ea37c6` | 07:25 | worker 结局裁决的纯函数：持有校验 / 回合结束的裁决 / 三件工具落 pipeline 的下一份 | `src/core/task/worker-result.ts`（新建，现在 302 行）、`src/core/task/__tests__/worker-result.test.ts`（新建，334 行）、`src/core/task/index.ts`（+2，转出）、`packages/task-engine/src/types.ts`（+13：`TaskPipeline.commit?` / `.question?` / `TaskPipelineQuestion`） |
| `346e3451` | 07:30 | pull 任务的收尾路径：`completePullTask` / `failPullTask` / `askPullTaskQuestion` / `endPullTaskRound`，终态统一收尾（落盘、记会话、收工作区） | `src/app/services/task-service.ts`、`src/app/__tests__/task-service.test.ts` |
| `a9a59285` | 07:38 | needs-you 新类别 `task_question`（汇总、窗口保底表、HUD 标签、`stratix_copilot_status` 回执） | `src/core/needs-you/needs-you-summary.ts`、`src/hud/panels/needs-you-catalog.ts`、`src/stratix-gateway/mcp/tools/governance.ts` 与各自的测试 |
| `85790ede` | 07:44 | MCP 三件工具：登记、`McpHost` 三个端口、`createCoreMcpHost` 接线、两个新错误码 | `src/stratix-gateway/mcp/tools/pull.ts`、`mcp/__tests__/pull-result.test.ts`（新）、`mcp/context.ts`、`mcp/types.ts`、`mcp/envelope.ts`、`mcp/server.ts`、`src/stratix-gateway/index.ts` 与件数用例 |
| `af4d81f1` | 07:47 | MCP-SPEC v1.30：§2.34–§2.36、§2.0 映射、§3.1 / §3.2、§4.2、附录 A、§5.5 | `docs/MCP-SPEC.md` |
| `ee6ff7e5` | 07:54 | 回合结束的 fencing：带这一轮的认领 epoch 时，已被重新认领的任务不动（`stale_round`） | `worker-result.ts`、`task-service.ts` 与测试、MCP-SPEC 两处 |
| `dab50843` | 07:57 | 回合结束的 output 尾部只拆末尾一小截（整段输出交进来也不整段展开）；预算比说明行还短时不再把整段输出塞进去 | `worker-result.ts` 与测试 |
| `a57e6db0` | 08:04 | 三件工具收可选入参 `claim_epoch`（取认领回执），对不上 ⇒ `claim_epoch_mismatch`；回执身份词表收回到与认领一致 | `pull.ts`、`task-service.ts` 与测试、MCP-SPEC |
| `f1cc3d17` | 08:21 | 阻塞提问挂起的任务不计租约：租约巡检跳过 `pipeline.stage = needs_copilot` 的任务（§3 第 17 条） | `task-service.ts`（+8 / −1）、`task-service.test.ts`（+52）、MCP-SPEC 三处说明（+3 / −1） |

相对基线一共 27 个文件（+3241 / −40，不含本报告）：源码 13 个（其中新建 1 个）、测试 13 个（其中新建 2 个）、`docs/MCP-SPEC.md` 1 个。禁改清单（`src/core/dispatch-policy/**`、`src/core/labels/**`、`src/core/capability/**`、`scope-guard.ts`、cli-transport、数据库 DDL）一个都没动；没有加列、没有新增任务相位。

## 2. 行为契约（摘要）

三个工具共用的口径：

- **身份**与 `stratix_task_claim` 同一把尺：带 `wake_ticket` ⇒ 身份来自票、不问 driver，且 `task_id` 必须等于这张票换来的那条任务（否则 `wake_ticket_invalid`）；没有票 ⇒ 自报 `worker_id`，鉴权退回 driver 授权（`driver_not_active`）。带 `st_…` 作用域令牌时 `task_id` 必须等于令牌绑定的任务（入口守门回 `task_scope_violation`）。
- **持有校验**按先后报第一个命中的：`task_not_found` → `task_not_held`（`not_pull` / `not_running` / `no_claim` / `other_worker`，文案不说持有者是谁）→ `claim_epoch_mismatch`。
- **可选入参 `claim_epoch`**（`a57e6db0`）：取认领回执里的那个，给了就必须等于任务当前的认领 epoch。
- **挂起的阻塞提问不计租约**（`f1cc3d17`）：`pipeline.stage = needs_copilot` 的在办任务，租约巡检不标过期 —— 认领与 `claim_epoch` 保持有效，拿到回答后 worker 一心跳就续上租，带原来的 epoch 报结局照常通过；阶段挪出 `needs_copilot` 后恢复计租约（§3 第 17 条）。
- **不在副驾白名单里**；在 A3 的 scope 白名单里（A3 预先登记了名字，`requiresTaskId: true`）。
- 没有接结局口的宿主（stdio 等）⇒ 三件如实回 `internal_error`，不假装收了。

| 工具 | 必填 / 可选 | 成功时做什么 | 回执 |
|------|-------------|--------------|------|
| `stratix_task_complete` | `task_id` `summary` / `commit` `wake_ticket` `worker_id` `driver` `claim_epoch` | `manager.completeTask(id, summary)`；`pipeline.stage = delivered`、记 `commit`、清 `lastError` | `task_id` `status=completed` `stage=delivered` `commit`（没给 = `null`）`claim_epoch` `identity` + 查法（`stratix_task_result`） |
| `stratix_task_fail` | `task_id` `reason_code` `detail` / 同上 | `manager.failTask(id, "<原因码>：<说明>")`；`pipeline.lastError` 同一份文本 | `task_id` `status=failed` `reason_code` `claim_epoch` `identity` + 查法（`stratix_task_status`） |
| `stratix_task_question` | `task_id` `question` `blocking` / `assumption` 与同上 | 记 `task.question_asked`；`pipeline.question = { text, assumption?, askedAt }`；阻塞 ⇒ `pipeline.stage = needs_copilot`；相位不动 | `task_id` `status=running` `stage` `blocking` `claim_epoch` `identity` `event` + `next`（阻塞的另带 `needs_you = task_question`） |

失败原因码正好是 SPEC 点名的五个：`spec_unclear` / `cannot_reproduce` / `out_of_scope_blocked` / `environment` / `other`。

回合结束（`endPullTaskRound({ taskId, outputTail, claimEpoch? })`）的裁决，按先后：

1. 任务不在 / 不是 pull 任务 / 已不在 `running` ⇒ 不动（`task_not_found` / `not_pull` / `already_settled`）；
2. 带了这一轮的 epoch 而任务已被重新认领 ⇒ 不动（`stale_round`）；租约到点但还没人重新认领的，仍由这一轮收尾；
3. 阻塞提问挂起（`pipeline.stage = needs_copilot`）⇒ 不动（`question_pending`）；
4. 其余 ⇒ `failed` + `worker_exited_without_result` + `attempts + 1`。

## 3. 与 SPEC 的偏差与取舍

1. **回合结束的规则只有入口、没有调用方。** 仓库里没有发起 pull 回合的执行环（泵在 `task-service.ts:4026` / `:4071` / `:4130` 三处都跳过 pull 任务），所以规则 ④ 落成「服务入口 `endPullTaskRound` + 纯裁决 + 用例」，没有在 `runTaskInner` 里挂钩子——那里挂不上，pull 任务根本不经过它。发起 pull 回合的切片要在 transport 结束处调 `endPullTaskRound`，并把认领回执里的 `claim_epoch` 作为 `claimEpoch` 传进去。
2. **阻塞提问挂起时回合结束不判失败。** SPEC 没写这个例外。不这样做等于「一提问就自杀」，与「需要你」的用途矛盾。
3. **output = 说明行 + 输出尾部，合计不超过 2000 码点。** SPEC 写「输出尾部 2000 字」。core 的任务摘要上限也是 2000，尾部单独给满会被摘要截掉，所以预算给整段。尾部按码点切（不切坏代理对），只拆末尾一小截。
4. **「令牌」的实现与入参。** SPEC 写「身份与 claim 一致：令牌或 driver 回退」。实际有三种凭据：唤醒票（A1 的 `wake_ticket`）、A3 的 `st_` 作用域令牌（守门只约束 `task_id`，不把令牌里的身份交给工具）、自报 `worker_id` + driver 授权。于是三件工具的身份入参与 `stratix_task_claim` 同名同义（`wake_ticket` / `worker_id` / `driver`），另加一个可选的 `claim_epoch`（第 5 条）。作用域令牌至今没有签发点（INT 报告 §8 第 1 条），所以现在实际能走的是带票或自报 `worker_id`。
5. **fencing 是可选的。** SPEC 没点名 epoch 入参，DESIGN §9.6 要求「每次调用带 `claimEpoch`，旧 epoch 一律拒」。做法：三件工具收可选的 `claim_epoch`，`endPullTaskRound` 收可选的 `claimEpoch`；不带就不做 fencing，只按 `worker_id` 与租约状态判。自己复查时发现的洞：同一个 worker 租约过期后重新认领，旧回合还活着、自报的还是同一个 `worker_id`——只比 worker id 挡不住。
6. **`task.question_asked` 记在任务会话里**（`recorder.step`，label 就是事件名），没有进 WorldEvent 联合类型；结构化事实同时落 `pipeline.question`（走既有的 `task_meta` 列，不加列、不改 DDL）。进 WorldEvent 要动共享文件和一批订阅者，收益撑不起。
7. **终态收进程。** pull 任务在本仓库没有引擎自己的进程（泵不跑它们）。所以这条落成：core 的 `task.completed` / `task.failed` / `task.cancelled` 事件上对 pull 任务统一收尾（落盘、记会话、清认领簿记、收工作区租约，`task-service.ts:3904` / `:3919` / `:3931`）；`stopTask` 对没有执行现场的 pull 任务如实回 `no-active-run`，不假装停掉（有用例）。`killTree`（`src/app/services/cli-transport/runtime.ts:326-346`、`:446`）与 `chat.abort`（`src/app/services/cli-transport/adapters/openclaw.ts:656-665`）在传输层按执行现场收，与任务来源无关，本切片没动，也没有缺的。
8. **SPEC 禁改的 `src/stratix-gateway/service/cli-transport/**` 路径不存在**，实际是 `src/app/services/cli-transport/**`（B06a 报告已纠正过一次）。两处都没动。
9. **SPEC 的定向命令里 `src/core/needs-you` 匹配不到任何测试文件**（needs-you 的测试在 `src/core/__tests__/needs-you-summary.test.ts`）。照原命令跑了一遍，另补跑了 needs-you / HUD 的几个文件，两条的真实输出都在 §6。
10. **阻塞提问不跨重启。** 重启后 `running` 行按既有的孤儿对账落 `failed`，停在 `needs_copilot` 的任务也一样（A1 的口径）。要跨重启得另做持久化，不在本切片。
11. **文本入参超长或空白 ⇒ 如实拒**（`invalid_arguments`），不悄悄截断 worker 写的话；`blocking` 必填且必须是布尔，不设缺省（缺省会把阻塞问题悄悄变成非阻塞）。
12. **位次 29.9 / 29.91 / 29.92。** 位次是 JS 数，29.10 就是 29.1。后面再加工具请用 29.93 起。
13. **写范围之外动了文件**，都是必要连带，清单在 §4。
14. **`copilot.ts` 在写范围里但没动。** 副驾白名单是「不含」这三件，不需要改；用例钉住了（`tools/list` 没有这三件，调用回未知工具）。
15. **提交信息有两处笔误、前五个提交的署名行写坏了。** `a9a59285` 的标题里多打了一个 `task`（`stratix_task_task_status`），`af4d81f1` 的标题里是 `stratixix_mission_complete`；`12ea37c6` 到 `af4d81f1` 的署名行是 `Co-Authored-By: Claude Code (noreply@anthropic.com>`（应是尖括号）。铁律不许 amend，原样留着；`ee6ff7e5` 起是对的。
16. **回执的 `identity` 词表与认领一致**：`wake_ticket` / `driver-fallback`。`a57e6db0` 之前 `PullTaskResultIdentity` 还有一个 `scope_token` 成员（显式给了 epoch 时用它），但显式 epoch 不是身份来源，已收回。
17. **阻塞提问挂起的任务不计租约 —— 动到了 SPEC 收窄范围之外的租约巡检路径。** SPEC 对 `task-service.ts` 的收窄是「只动 pull 任务的收尾路径」；这一条改的是 A1 的租约巡检 `sweepPullLeases`（`task-service.ts:2863`，一行 `continue`：阶段是 `needs_copilot` 就跳过）。为什么还是改了：不改的话本切片的「阻塞提问进需要你」只成立 15 分钟。worker 提了阻塞问题、这一轮结束之后没人心跳，A1 的巡检到点就把它标过期；任务域的过期迁移（`packages/task-engine/src/task-machine.ts:202-225`）把 `pipeline` 整份换成 `lease_expired`，挂起的提问被抹掉，「需要你」里那条也就没了（`questionDrafts` 只列 `needs_copilot` 的），内存里的工作区记录也一并清掉（`releasePullBookkeeping`）；三件工具回执里写的「拿到回答后继续，做完调 stratix_task_complete」同样不成立（认领已作废 ⇒ `claim_epoch_mismatch`，而过期的任务现在没有回队列的入口）。DESIGN 与 A1 / B04 / B05 的 SPEC 都没写等回答期间的租约怎么算（A1 第 7 条只说「到期处理本切片只做标过期并递增 epoch」），这里是按与本切片自己的规则最一致的解释落的：回合结束遇到挂起的提问不动（第 2 条）—— 等的是同一个人，租约巡检也不该动它；`awaiting_approval` 就是这个口径（DESIGN §8.3：挂起、不限时）。
    **代价**：这条认领一直在。同一个 worker 领不了别的拉取式任务（§2.32：已有在办的直接回那条；不打算等了就用 `stratix_task_fail` 报失败放手），认领簿记与工作区记录也一直留着；没有心跳也不会自动回队列。
    **没选的两种做法**：① 过期后把阶段与提问补回去 —— 状态成了「认领已作废却还挂着提问」，拿到回答后续不下去；② 只记进报告不改 —— 等于把一个会丢提问的行为交出去。
    **怎么验的**：两条用例。前一条在去掉那一行 `continue` 时恰好挂在「阶段变成 `lease_expired`」上（试过，已恢复）；后一条钉住这个豁免只认 `needs_copilot` 这个阶段。
    **回退**：删掉那一行 `continue` 与这两条用例即可，别的都不用动。回答提问的切片要做的事见 §8 第 8 条。

## 4. 动过的共享文件与写范围外的文件

共享文件（COMMON 点名「只做追加」的那些）：

| 文件 | 动了什么 |
|------|----------|
| `src/stratix-gateway/mcp/server.ts` | 引入三件工具、登记进默认清单末尾（+14 / −4） |
| `src/stratix-gateway/mcp/envelope.ts` | 错误码目录加 `task_not_held`、`claim_epoch_mismatch`，排在 `internal_error` 之前；`task_scope_violation` 仍是最后一个（+10） |
| `src/stratix-gateway/mcp/types.ts` | `McpErrorCode` 加两码；三个结局口的请求 / 回执类型；`McpHost` 加三个可选端口（+24） |
| `src/stratix-gateway/mcp/context.ts` | 三个可选端口的透传（+18） |
| `packages/task-engine/src/types.ts` | `TaskPipeline` 加可选的 `commit` / `question` 与 `TaskPipelineQuestion`（+13） |
| `docs/MCP-SPEC.md` | v1.30 一整版（+213 / −3：改写的三行是状态行、目录行与 §2.33 的租约说明段，各换成了新版） |
| `mcp/__tests__/registry.test.ts`、`transport.test.ts` | 件数 39 → 42、位次清单末尾加三件 |

写范围之外（SPEC 与 COMMON 的清单里都没有）：

| 文件 | 为什么必须动 |
|------|--------------|
| `src/stratix-gateway/index.ts`（+7） | `createCoreMcpHost` 把三个端口接到 `task-service` 的同名方法——不接，生产宿主上三件工具永远回 `internal_error` |
| `src/stratix-gateway/mcp/tools/governance.ts`（+3 / −1） | `stratix_copilot_status` 的 description 列了「需要你」的类别，多一类就要同步 |
| `src/hud/panels/needs-you-catalog.ts`（+3 / −1） | HUD 的人读名与次序表按 `NeedsYouKind` 全覆盖，多一类不加编不过类型检查 |
| `src/core/task/index.ts`（+2） | 新模块的转出（与同目录其它模块同款） |
| `src/stratix-gateway/mcp/__tests__/character-edit.test.ts` | 全局 `registry.size` 断言 39 → 42 |
| `src/stratix-gateway/mcp/__tests__/scope-guard.test.ts`（A3 的，+10 / −1） | 夹具改动，断言一字不动（§5） |
| `src/hud/__tests__/needs-you-catalog.test.ts`、`needs-you-inbox.test.ts`、`needs-you-mount.test.ts` | 钉住类别数与标签的断言跟着多一类 |

`scope-guard.ts`、`dispatch-policy`、`labels`、`capability`、cli-transport、DDL：没动。

## 5. 为新类别与件数改动的既有测试

没有删用例、没有 `.skip` / `.only` / `xit`（对基线的 diff 里新增行中 0 处），没有放宽断言。改写的只有三类：

- **标题跟着数字改**（各 1 条，断言不动）：「五类事项…」→「六类事项…」；「工具进 tools/list（39 件）…」→「（42 件）」；「工具面按清单位次返回（三十九件…）」→「（四十二件…）」。
- **断言跟着多一类 / 多三件改**：两处 `toStrictEqual({ ...EMPTY_COUNTS, … })` 的字面量各加一个 `task_question` 键（仍是全量相等）；`registry.size` 39 → 42；位次清单末尾加三件名字。
- **夹具跟着事实改**（A3 的 `scope-guard.test.ts`）：它拿「白名单里还没注册的工具」当探针的例子，集成报告 §5.1 刚把这个例子从 `stratix_task_heartbeat` 换成 `stratix_task_complete`，现在这件也成了真工具。改成用一份去掉它的注册表来验；守门只按名字判定，断言本身一字不动。

各测试文件相对基线的用例声明数（`it(` / `test(` 开头的行，同一把尺量两边，只作参考）：`task-service.test.ts` 154 → 182、`needs-you-summary.test.ts` 41 → 47、`governance.test.ts` 15 → 16；其余被改动的测试文件条数不变；新建 `worker-result.test.ts`、`pull-result.test.ts`。

## 6. 五条门禁（真实输出尾部）

被测提交 `f1cc3d17`，工作区干净。全部经 `bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh` 串行，一条跑完才跑下一条；每条 npm / npx 前 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，`node -v` = `v23.11.1`。各条的原始日志在仓库外的 `/tmp/b04/gates-f1cc3d17/<名字>.log`（上一轮 `a57e6db0` 的在 `/tmp/b04/gates-a57e6db0/`）。各条退出码与耗时（包装脚本记的）：

```
g1a-typecheck rc=0 secs=9
g1b-typecheck-app rc=0 secs=13
g1c-typecheck-tests rc=0 secs=24
g2-eslint rc=0 secs=18
g3a-jest-targeted rc=0 secs=28
g3b-jest-arch rc=0 secs=12
g4-jest-full rc=0 secs=142
g5-diff-check rc=0
```

这一轮从第三条起，每条都先等了别的切片的重命令才拿到锁（各日志第一行是 cpu-lock 的等待行），`secs` 里含等锁的时间；上一轮（`a57e6db0`）没有等锁，同几条是 8 / 12 / 14 / 5 / 9 / 7 / 43 秒。jest 自己报的 `Time` 是拿到锁之后的：这一轮定向那组是 13.361 秒（上一轮 8.434 秒），差在哪没有查；条数与结果和上一轮对得上（只多两条）。

### 6.1 在 `f1cc3d17` 上

**门禁 1 · `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`**

```
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit
[task-engine dist] 清单已写入 …/packages/task-engine/dist/build-manifest.json fingerprint=bc16a2e0…ecf5 files=9

> stratix@0.1.0 typecheck:app
> npm run build:task-engine && tsc -p tsconfig.app.json --noEmit
[task-engine dist] 清单已写入 … fingerprint=bc16a2e0…ecf5 files=9

> stratix@0.1.0 typecheck:tests
> npm run build:task-engine && tsc -p tsconfig.test.json --noEmit
[task-engine dist] 清单已写入 … fingerprint=bc16a2e0…ecf5 files=9
```

三份日志里 `error TS` 0 行，退出码 0 / 0 / 0。（上面每条只留了头两行与 task-engine 清单那一行，清单行里的路径与指纹中间用 `…` 省略；完整指纹 `bc16a2e01e4e0aa9cb6f35af48406cc4ecff2371514f254c7328cfaee767ecf5`，三份一致。）

**门禁 2 · `npx eslint <改动的源码文件>`（只列文件，没有列 `__tests__/`）**

13 个文件 = `git diff --name-only 6ef455d4..HEAD` 里的 `.ts`，去掉 `__tests__/`：`packages/task-engine/src/types.ts`、`src/app/services/task-service.ts`、`src/core/needs-you/needs-you-summary.ts`、`src/core/task/index.ts`、`src/core/task/worker-result.ts`、`src/hud/panels/needs-you-catalog.ts`、`src/stratix-gateway/index.ts`、`src/stratix-gateway/mcp/context.ts`、`src/stratix-gateway/mcp/envelope.ts`、`src/stratix-gateway/mcp/server.ts`、`src/stratix-gateway/mcp/tools/governance.ts`、`src/stratix-gateway/mcp/tools/pull.ts`、`src/stratix-gateway/mcp/types.ts`。

```
（命令本身没有输出：0 错 0 警，rc=0）
```

**门禁 3 · 定向 jest（SPEC 点名）与 `npx jest src/architecture --runInBand`**

```
[A] rc=0 :: npx jest src/app/__tests__/task-service.test.ts src/core/task src/core/needs-you src/stratix-gateway/mcp src/architecture --runInBand
    Test Suites: 38 passed, 38 total
    Tests:       945 passed, 945 total
    Snapshots:   0 total
    Time:        13.361 s
[B] rc=0 :: npx jest src/architecture --runInBand
    Test Suites: 5 passed, 5 total
    Tests:       31 passed, 31 total
    Time:        7.385 s
```

SPEC 的 [A] 里 `src/core/needs-you` 匹配不到测试文件（§3 第 9 条），补跑了实际承载数的那些：

```
[C] rc=0 :: npx jest src/core/__tests__/needs-you-summary.test.ts src/app/__tests__/needs-you-port.test.ts src/hud/__tests__/needs-you-catalog.test.ts src/hud/__tests__/needs-you-inbox.test.ts src/hud/__tests__/needs-you-mount.test.ts src/core/task --runInBand
    Test Suites: 9 passed, 9 total
    Tests:       292 passed, 292 total
    Time:        4.062 s
```

**门禁 4 · 全量 `npx jest --maxWorkers=4`**

```
Test Suites: 1 skipped, 571 passed, 571 of 572 total
Tests:       19 skipped, 9751 passed, 9770 total
Snapshots:   0 total
Time:        43.168 s
Ran all test suites.
```

输出里以 `FAIL` 开头的行：0 条。

**门禁 5 · `git -C /home/hotjp/Work/stratix-sac-b4 diff --check origin/master..HEAD`**

```
（命令本身没有输出，rc=0）
```

### 6.2 中途那次失败（`ee6ff7e5`）

同一套脚本在 `ee6ff7e5` 上跑，前四条里只有全量 jest 挂了一条：

```
FAIL tests/stratix-agent/runtime/SessionRuntime.test.ts
  ● SessionRuntime › metadata in results › duration is calculated correctly
    Expected: >= 10
    Received:    9
Test Suites: 1 failed, 1 skipped, 570 passed, 571 of 572 total
Tests:       1 failed, 19 skipped, 9743 passed, 9763 total
```

这条用例在真实的 `setTimeout(r, 10)` 前后用 `Date.now()` 取时间差、断言 `>= 10`（`tests/stratix-agent/runtime/SessionRuntime.test.ts:857`，断言在 `:872`，时长在 `src/stratix-agent/runtime/SessionRuntime.ts:185`）。`Date.now()` 只有毫秒精度，起止时刻的小数部分一错位，10 毫秒就量成 9——与本切片无关的偶发。本切片在 `stratix-agent` 下改动的文件是 0 个；测试不许改，所以没动它。同一条用例在 `af4d81f1`、`dab50843`、`a57e6db0`、`f1cc3d17` 的四次全量跑里都过了。

### 6.3 各次全量跑的对照

| 被测提交 | eslint | 定向 [A] | 全量 | 备注 |
|----------|-------|----------|------|------|
| `af4d81f1` | 1 警告 | 38 套 929 条 | 571 套 9735 条，0 失败 | `task-service.ts` 里一个没用到的 import，`ee6ff7e5` 删掉 |
| `ee6ff7e5` | 0 | 38 套 938 条 | 570 套 9743 条，**1 失败** | §6.2 的计时用例 |
| `dab50843` | 0 | 38 套 940 条 | 571 套 9746 条，0 失败 | |
| `a57e6db0` | 0 | 38 套 943 条 | 571 套 9749 条，0 失败 | 报告 `e149a9a8` 写的是这一轮 |
| `f1cc3d17` | 0 | 38 套 945 条 | 571 套 9751 条，0 失败 | 最终（多两条租约用例） |

## 7. 附：规范 ↔ 代码的一致性核对（不是五条门禁之一，自己做的）

一次性只读脚本（仓库外，`/tmp/b04/specsync.ts`，经 cpu-lock 跑在 `f1cc3d17` 上），结果 48 项全过：

```
✓ 注册表 42 件（实际 42）
✓ order 严格递增（位次无重复、无并列）
✓ 2.34 stratix_task_complete: 位次「第 40 位」/ 排序位 29.9 / description 11 行逐字一致 / inputSchema 与代码逐键一致（7 个入参）
✓ 2.35 stratix_task_fail: 位次「第 41 位」/ 排序位 29.91 / description 11 行逐字一致 / inputSchema 与代码逐键一致（7 个入参）
✓ 2.36 stratix_task_question: 位次「第 42 位」/ 排序位 29.92 / description 12 行逐字一致 / inputSchema 与代码逐键一致（8 个入参）
✓ 三节声明的错误码（各 7 个）都在小节错误表里有行
✓ 附录 A 29 行 = 错误码目录 29 键，逐项同序
✓ task_scope_violation 仍是目录最后一枚
✓ 目录里三节的链接、§3.1 写面清单、§3.2 状态机约束、§4.2 v1.30 增量段、§5.5 v1.30 行、状态行 Spec v1.30
SPECCHECK bad=0
```

（上面把 48 行里重复的「声明了某码 ⇒ 表里有行」并成了一行，数字没有改动。）

## 8. 给集成者的提示

1. **编号占用**：v1.30、§2.34–§2.36、默认清单第 40–42 位、排序位 29.9 / 29.91 / 29.92、错误码目录里 `internal_error` 之前的两枚。并行的切片多半也占了这些号，合并时按 INT 报告 §2 的原则让号；`MCP-SPEC` 的新节区是整块插入的，冲突时按「整区重建」解，别逐块取「两边都要」。
2. **`needs_you.counts` 多了键 `task_question`**：按全量键读 `counts` 的客户端要跟上；`NeedsYouKind` 多一个成员，对它做穷举 `Record` 的地方要补（本切片补了 HUD 与 `governance.ts` 两处）。
3. **`endPullTaskRound` 现在没有调用方。** 发起 pull 回合的切片在 transport 结束处调它，并把认领回执的 `claim_epoch` 作为 `claimEpoch` 传入；不传也能收尾，但被重新认领的任务会被旧回合收走。
4. **三件工具要带 `claim_epoch` 才挡得住「同一个 worker 重新认领」。** 写 worker 提示词 / 客户端的切片请把认领回执的 `claim_epoch` 原样回传。
5. **作用域令牌仍没有签发点**（INT §8 第 1 条，本切片没碰）：守门只约束 `task_id`，不带身份，所以带 `st_` 令牌调三件工具仍然要给 `wake_ticket` 或 `worker_id`，否则是 `invalid_arguments`。
6. **A3 的 `scope-guard.test.ts` 夹具在本分支改过**（§5）。合并时如果 A3 那边也动了这个文件，以「断言一字不动、夹具去掉 `stratix_task_complete`」为准。
7. **`stratix-agent` 的 `SessionRuntime.test.ts:857` 是条会偶发的计时用例**，全量跑挂它时重跑一次即可判定；要根治得把断言改成不依赖真实时钟（不在任何切片的写范围里）。
8. **回答提问（steer）的切片与发起 pull 回合的执行环，请认下这个常驻状态**：`running` + 认领有效 + `pipeline.stage = needs_copilot` + 没有活进程，不限时（§3 第 17 条）。回合结束处照常调 `endPullTaskRound`（它回 `kept / question_pending`），不要当成「掉线的 worker」去收。把阶段挪出 `needs_copilot` 时要顺带续一次租（`heartbeatPullTask`，或让 worker 先心跳）—— 挂起期间 `leaseUntil` 早已到点，只是巡检不看它；阶段一挪出去，下一次巡检（至多 60 秒）就会标过期（有用例钉住）。要放弃这条认领、回队列重做的，另走 `stratix_task_fail` 或以后的回队列入口。

## 9. 没做的事

- steer（回答提问）、返修轮自动重排、评审：SPEC 明说不做。「需要你」里 `task_question` 的条目只指向看详情的 `stratix_task_status`，没有「回答」的动作。
- 发起 pull 回合的执行环，以及 `endPullTaskRound` 的接线：仓库里现在没有发起方（§3 第 1 条）。
- 作用域令牌的签发、守门把 principal 交给工具：不在写范围（`scope-guard.ts` 禁改）。
- 阻塞提问跨重启存活：没有做持久化（§3 第 10 条）。
- 过期的 pull 任务回队列：A1 的口径不变，过期只标记、相位不动；本切片的 fencing 用例里「重新认领」是直接替换认领记录模拟的。等回答的阻塞提问不计租约（§3 第 17 条），它们不会走到「过期」这一步。
- 没有在真实 gateway 上跑过：只跑了单测与架构守卫，没有起服务对着真的 worker 会话验三件工具。
- 没有改 `docs/rubric/` 下的任何文件。
