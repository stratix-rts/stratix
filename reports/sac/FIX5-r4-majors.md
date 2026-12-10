# SAC FIX5 · R4 majors 收修报告（wave-a）

> 收修单：REVIEW4-wave-a 三条新 major（R4-01 / R4-02 / R4-03）+ 承接 R3 的两条半边（R3-02 / R3-03）。
> 评审对象 `a2822e11`；收修基线分支 `sac/wave-a` 上的 `sac/fix5-r4-majors`。
> 上一班（GLM，会话被 5h 窗口 429 打断）完成了 R4-01 / R4-03 两提交与 R4-02 的半成品；本班（接手班）续完 R4-02、收口 R3-03 半边、跑门禁、写报告。
>
> **verdict 对照**：评审 6 条 major = R4-01 / R4-02 / R4-03（新提）+ R3-02 / R3-03（半边）+ R3-09（真机证据，按派单不做，父会话裁）。
> 本单收口 5 条：R4-01 ✅ / R4-02 ✅ / R4-03 ✅ / R3-02 半边 ✅（由 R4-03 收口）/ R3-03 半边 ✅（本班）。R3-09 未动（见 §5）。

| # | 提交 | 内容 |
|---|---|---|
| ① | `bfd8576e`（上一班） | R4-01 回执唯一绑定 |
| ② | `6407271f`（上一班） | R4-03 退出上报 fencing 必选（收口 R3-02 半边） |
| ③ | 本班 feat(sac) R4-02 | 评审返修接上工作区合同改写 |
| ④ | 本班 feat(sac) R3-03 | 作用域令牌入参载体补齐只读工具（收口 R3-03 半边） |
| ⑤ | 本班 docs(sac) | 本报告 |

---

## 1. R4-01 回执唯一绑定 —— `bfd8576e` ✅（上一班完成，本班核对）

**病根（评审 §3.1）**：R3-10 只修了泵侧 —— `needs_copilot` 的任务不再占并发位（`pump.ts:834`），但认领侧的幂等短路（`task-service.ts:2786-2795` + `:3104-3113`）仍按「这个 worker 手上有在办任务」顶掉带票认领 ⇒ 被叫起来领新任务的 worker 拿回的是等副驾旧任务的回执，新任务永远领不走。缺省路径（R3-01 唤醒缺省开）。

**修复（三层，见提交信息全文）**：
- 票面：`WakeTicketRecord` / `issueWakeTicket` 增可选 `bindTaskId`（泵签票点名首选任务）；
- 认领口：绑定票的认领不把 `needs_copilot` 算占位（与泵侧同一个常量；无绑定票的幂等重问语义逐字不变）；绑定票与在办错配 ⇒ 新错误码 `wake_receipt_mismatch`（MCP-SPEC 附录 A，认领没提交、票不消费、worker 不受罚）；
- 泵侧：每拍 `reconcileBoundTickets` 对账，票被换成绑定之外的任务 ⇒ 泵事件（不进世界总线）+ 告警 + 撤票 + 绑定任务当拍重排。

**反例测试**（提交内）：泵签绑定票 → 带票认领断言领到**新任务**；needs_copilot 在办不再顶掉绑定票认领；错配 ⇒ `wake_receipt_mismatch`。评审建议的验收场景（「一条 needs_copilot 在办 + 一条 queued，同槽位，断言领到新任务」）已钉住。

## 2. R4-03 退出上报 fencing 必选 —— `6407271f` ✅（上一班完成，本班核对；顺带收口 R3-02 半边）

**病根（评审 §1.2 / §3.1 R4-03）**：泵的进程退出上报只传 `{taskId, outputTail}` 不带 `claimEpoch` ⇒ `endPullTaskRound` 的 fencing 整段跳过（`worker-result.ts:335-337` 判 `round !== undefined`）⇒ 旧 worker 的迟到退出会把被重新认领后的新 worker 在办按 `worker_exited_without_result` 失败收掉。

**修复**：
- `PullRoundEndRequest.claimEpoch` 从可选改**必填**（类型级关死「不给 = 不做 fencing」的字面通道；app 内部入口，非 MCP 面）；
- 唤醒 adapter 退出载荷新增 `wakeTicketSecret`（只作召回键，不进日志与事件），泵端口新增 `recallConsumedWakeTicket`（组合根递 `taskService.recallConsumedWakeTicket`）—— 按票消费时记下的 `consumedEpoch` 取 epoch 再收尾；召不回（worker 没认领过就退出）⇒ 不代收尾、记日志跳过；
- 错报（epoch 对不上 = 任务已被重新认领）按过期轮归档：`kept / stale_round` + 归档轨迹日志，不改任务状态。

**与评审建议的对照**：评审给的两条路是「把 epoch 补进票/回执链」或「让 `endPullTaskRound` 支持按 taskId + 认领链判定」。实际走的是第三形态：**票召回** —— epoch 本来就记在泵消费票的那一刻（`consumedEpoch`），退出上报只带票密钥回去召回它。结构性约束（票里没有 epoch、adapter 不看 MCP 回执）没被打破，fencing 语义达成。评审的「最低限度：R4-01 修好之前退出上报不应在生产打开」——R4-01 与 R4-03 都已修，缺省路径（R3-01）不再带这条风险。

**反例测试**（提交内，先红后绿）：泵侧「退出上报带票召回的 epoch」「票召不回 ⇒ 不收尾」；task-service「过期轮上报归档留轨迹 + epoch=99 对照仍 kept」；wake-adapter「secret 随上报走但不进日志」。

**R3-02 半边收口判定（对照评审 §1 表 R3-02 行）**：R4 评审给 R3-02 的唯一遗留就是 R4-03（「**R4-03**：退出上报不带 claimEpoch ⇒ 无 fencing」）。R4-03 落地后 R3-02 的遗留清零；R3-02 的「租约过期由泵收尾」半边在 FIX4b 报告已明确划出（动 `sweepPullLeases` 语义，属 task-service 巡检语义，评审未将其列为 R4 遗留），维持「留给父会话」不动。

## 3. R4-02 评审返修接上工作区合同改写 ✅（本班续完上一班半成品）

**病根（评审 §2.2）**：C08 评审返修复用了 FIX4a 的 `archiveReworkWorkspace`，但把返回值丢了、也没改写 workspace 合同 ⇒ 下一轮认领必失败：归档把 worktree **挪**到 `<dir>-r<N>`（目录腾开）但分支**原样保留**仍 attach 在归档 worktree 上；合同不改写则下一轮 `prepare` 硬跑 `git worktree add -b <旧分支> <原路径>` ⇒ `-b` 的分支名已存在 ⇒ fatal。外加 `attempt` 写死 1（`review-service.ts:492` 修前）与门禁侧口径错位，`recycleRetainedWorkspace` 恒 `return []` ⇒「工作区回收有残留」日志分支不可达。

**修复（对照评审四条建议）**：
| 评审建议 | 处置 |
|---|---|
| ① 接住 `archived`，`roundOneHead = entry.headCommit ?? entry.baseCommit`，改写 `workspace.baseRef` / `workspace.branch` | ✅ `writeTarget` 的返修分支增 workspace 改写（与门禁侧同一形状：`archived && current.workspace && roundOneHead !== undefined` 才写，不写 `undefined` 进合同） |
| ② `attempt` 传 `target.pipeline?.attempts ?? 1`（与门禁侧同口径） | ✅ 已同口径 |
| ③ 归档结果 / 失败原因进 spec 附注 | ✅ 归档成功 ⇒「上一轮交付已保留：分支 X（HEAD yyy、目录 zzz），下一轮在同一工作区路径从该提交接着改」（与门禁侧同一句式，少「；证据 …」—— 评审侧没有门禁证据路径）；归档未成 ⇒「上一轮工作区未归档成功（见服务日志），下一轮认领可能失败」 |
| ④ `archiveReworkWorkspace` 撞名时换不撞的后缀 | ❌ 不做（评审原文与 ② 是「或」的二选一，选了 ②）。**为什么安全**：同 attempt 双归档需要「门禁归档 -rN 之后、同一 attempts 读数下评审再归档 -rN」——评审返修只发生在 `gates_passed` 之后，门禁失败返修不经过评审；两路共享同一 `pipeline.attempts` 计数后，第 N 轮的归档目录（门禁侧若归档）与评审侧读到的 attempt 相同但时序上互斥（同一轮只能有一方走到归档），撞名场景消失。`archiveReworkWorkspace` 撞名兜底的硬ening 归 N-03（minor，不挡验收，留给后续单） |

**改动面**：`src/app/services/review-service.ts`（`recycleRetainedWorkspace` 返回 `{archived, entry, problems}`；返修分支改写合同 + 附注；problems 如实进「工作区回收有残留」日志）、`src/app/__tests__/review-service.test.ts`、MCP-SPEC §2.37 request_changes 句 + v1.39 变更记录。

**反例测试（真 git，先红后绿）**：源仓库 + 上一轮 worktree（带真提交）+ retained 登记条目；评审 `request_changes` ⇒ 断言：① 合同改写为 `{baseRef: 上轮HEAD, branch: stratix/<id>-r2}`；② 附注带上一轮去向（旧分支名 / HEAD 前 12 位 / 归档目录）；③ 真 git 效果：旧分支仍指上轮提交、worktree 挪到 `-r1`、内容原样；④ **评审指出的病根场景**：按改写后的合同做下一轮认领的 `worktree add -b <合同分支> <原路径> <合同基点>` 成功，新工作区 HEAD = 上轮交付提交、`feature.txt` 内容原样 —— 修前这一步撞「分支已存在」fatal；⑤ 登记处：目录指向归档位、分支字段不动、仍 retained。另修一条既有用例的期望（附注数组多一条去向句——行为变更的同步，非放宽）。

## 4. R3-03 半边收口：作用域令牌入参载体补齐只读工具 ✅（本班）

**病根（评审 §1.3）**：FIX4b 把结局侧闭环了（prompt「报结局只带 scope_token 就能收尾」），但只读四件的入参 schema 没声明 `scope_token` ⇒ 带令牌调用撞 schema 门（`additionalProperties: false`）→ `invalid_arguments`「参数 scope_token 不是已知字段」（R3 的 E4-C 实测，代码未动结论照旧）。worker 认领后第二步「查状态」就被报错逼着把令牌摘掉 ⇒ 退回 legacy 全权，R3-03 的安全面原地归零。prompt 那句「令牌以 scope_token 入参随每次调用携带」在只读工具上做不到。

**修法（评审给的二选一，选了「补声明」）**：白名单十件里尚未声明的四件补上 `scope_token` 入参 —— `stratix_task_status` / `stratix_task_result`（`tools/task.ts`）、`stratix_registry`（`tools/registry.ts`）、`stratix_capability_get`（`tools/capability.ts`），形状与 v1.33 的 worker 协议五件同一份（`SCOPE_TOKEN_ARG_PROPERTY` 从 `tools/pull.ts` 导出复用，不改形状）。**选它而不是改 prompt 的理由**：补声明后 prompt 那句成真话（不用改）；同时真 worker 的查状态 / 读结果 / 查名册 / 读能力表落进作用域约束（这是 R3-03 的本意「令牌是约束」，改 prompt 只是把假话删掉、约束面不变）。

**核对过程中确认的两件事**：① `stratix_review_submit` 的 schema 经共享参数对象 `REVIEW_IDENTITY_PROPERTIES`（`pull.ts:1305`）已声明，MCP-SPEC §2.37 :2426 与代码一致 —— R3 F-01 说「四件不声明」在 C08 合入后仍准确；② 白名单十件里 `claim / heartbeat / complete / fail / question`（worker 五件）+ `review_submit` 已声明，缺的就是四件只读 —— 评审 §1.3 点名三件 + R3 F-01 的第四件 `stratix_registry`（`requiresTaskId: false`，worker 带令牌查名册同样撞 schema 门），四件都补。

**反例测试（先红后绿）**：
- 链路级（`pull.test.ts`，走真 server + 真凭据 rig）：认领拿令牌 → **入参载体**（非 Authorization 头）带 `scope_token` 调 `stratix_task_status` 放行（修前 invalid_arguments）、调 `stratix_registry` 放行；对照：带令牌调白名单外的 `stratix_world_snapshot` 仍被中央守门拒（`task_scope_violation`）—— 补声明没有扩大白名单。既有用例只测头载体、恰好绕开 schema 门（E4-C 漏网的原因），本用例补的就是入参载体这一环。
- schema 级：`task.test.ts`（status/result 两件 required 仍 `['task_id']`、additionalProperties 仍 false）、`registry-tool.test.ts`（1 条）、`capability.test.ts`（键清单 `['key']` → `['key', 'scope_token']`，行为变更的同步）。

**MCP-SPEC 同步**：§2.3 / §2.8 / §2.29 三处 inputSchema、§4.5 两种载体名单句（v1.33–v1.39 的「其余工具不声明这个入参键」作废）、变更记录 v1.40。

## 5. 没做的与留给父会话的

- **R3-09（真机证据）**：按派单不做（「真机证据，父会话合并后跑」）。R4 评审的告诫原样转达：在拿到一条真机记录（真 openclaw、真 MCP、认领 → 交付 → 门禁全程）之前，**缺省开的真唤醒不应当落在任何有真实数据的数据目录上**。R4-01/R4-03 修掉的是这条链上代码能修的两个洞（认领短路、退出误收），「worker 活着却连不回 MCP」的缺口仍在（评审 §1.1 第 3 条）。
- **N-01～N-09（9 条 minor）**：不在本单范围，未动。其中 N-03（归档撞名兜底）与本单 R4-02 相邻，见 §3 表 ④ 行的口径说明。
- **R3-02 的「租约过期由泵收尾」半边**：FIX4b 报告已划出（动 `sweepPullLeases` 语义），R4 评审未将其列为遗留，维持留给父会话。

## 6. 门禁五条（真实输出，cpu-lock 串行）

| # | 门禁 | 结果 | 证据 |
|---|---|---|---|
| 1 | `npm run typecheck` | ✅ exit=0 | task-engine dist 清单 fingerprint=402ba18b… files=9；tsc --noEmit 无输出 |
| 2 | `npx eslint`（本单 5 个改动源文件，`--cache`） | ✅ 无输出 | pull.ts / task.ts / registry.ts / capability.ts / review-service.ts；首跑 9 个 `import/order` error（新增 import 组序），`--fix` 归位后复跑 clean |
| 3 | 定向 jest（5 套） | ✅ 228 passed / 0 failed | review-service（R4-02 真 git 用例 110ms）+ pull + task + registry-tool + capability，`--maxWorkers=1`；test:arch（`src/architecture`）已含在全量的 594 套内（「Ran all test suites」） |
| 4 | 全量 jest `--maxWorkers=4` | ✅ 593 suites passed / 1 skipped；**10177 passed / 19 skipped / 0 failed**；45.6s | 10173（R4-03 时）+ 4 = 上一班 R4-02 用例 1 条 + 本班 R3-03 用例 3 条，对得上 |
| 5 | `git diff --check` | ✅ exit=0 | 无空白错误 |

改动清单（11 文件）：`docs/MCP-SPEC.md`、`src/app/services/review-service.ts`、`src/app/__tests__/review-service.test.ts`、`src/stratix-gateway/mcp/tools/{pull,task,registry,capability}.ts`、`src/stratix-gateway/mcp/__tests__/{pull,task,registry-tool,capability}.test.ts`。未触碰 `src/core/goal/`、`src/core/ledger/`；测试未删、未 skip、断言未放宽（两处键清单 / 附注数组的期望值变更是行为变更本身的同步，非放宽）。

## 7. 结论

R4 评审的三条新 major 全部落地，承接的两条半边（R3-02 / R3-03）收口，R3-09 按派单留父会话。门禁五条真实跑全绿。下一轮评审的验收点：R4-02 的真 git 反例（按改写后合同重建工作区）、R4-01 的绑定票认领、R4-03 的票召回 fencing、R3-03 的入参载体只读调用。
