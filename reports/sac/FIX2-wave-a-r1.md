# FIX2 wave-a r1 —— REVIEW2 major 收修报告

> 状态：**派单 10 项里做完 8 项；五条门禁全绿；13 条 major 修掉 7 条**（2 条按裁决只写文档、2 条按裁决归下一片、2 条没做完 —— 见 §0 / §4）。
> 分支 `sac/fix2-wave-a`（基线 `77882ca1`），worktree `/home/hotjp/Work/stratix-sac-fix2`。没切分支、没 push、没开 PR、没 amend。
> 工作清单：`reports/sac/REVIEW2-wave-a.md`。**路径纠正**：派单给的 REVIEW2 路径在本 worktree 里不存在，实际读的是
> `stratix-sac-rev2` 检出里的那份（只读文件；没在那个检出里跑过任何 git 命令）。
> 模型：收修者 harness 自报 **glm-5.4**，与实现者同族 —— **本单不声称跨模型复核**。

## 0. 结论（三句话）

1. 13 条 major 修了 7 条并各自留提交：F-02 / F-23（`a9a438bc`）、F-04（`d7f020b2`）、F-05（`98c83ba4`）、F-06（`001c6909`）、
   F-22（`ff31e333`）、F-03（`96f98bc3`）；第一轮 minor 里的 A2-2 也修了（`661839f6`）。
2. 五条门禁在 `14aad3e0` 上全绿：typecheck ×3 exit 0；eslint 12 个改动的源码文件 0 问题；`src/architecture` 31 passed、
   定向 71 套 1392 passed；全量 jest 9926 passed / 0 failed / 19 skipped；`diff --check` 干净。
3. 没修的 6 条 major：A1-1 / A1-2 按裁决不改代码、只落文档 `docs/SAC-INVARIANTS.md`（`14aad3e0`）；F-01 / F-07 按裁决归 B05b；
   **F-11（A2-4 半修）与 A2-5 没做 —— 两小时硬截断，排在前面的 6 条用掉了大部分时间，这两条一行代码没动，也没有半成品**。
   另有一件要父会话知道：泵缺省开之后，REVIEW2 F-07 描述的风险现在落在产品缺省路径上（见 §8）。

## 1. 派单 10 项的去向

| # | 项 | 结果 | 提交 |
|---|----|------|------|
| 1 | F-02 + F-23 寿命同寿 | ✅ 修 | `a9a438bc` |
| 2 | F-04 fencing 必选 | ✅ 修 | `d7f020b2` |
| 3 | F-05 接上回合结束规则 | ✅ 修 | `98c83ba4` |
| 4 | F-06 组合根接线 | ✅ 修（缺省开 + 开关；wake 仍是日志实现） | `001c6909` |
| 5 | F-22 unmatched 只认持续性原因 | ✅ 修 | `ff31e333` |
| 6 | F-03 阻塞提问超时 | ✅ 修 | `96f98bc3` |
| 7 | F-11 modelFamilies 复活 | ❌ **没做**（时间；见 §4） | — |
| 8 | A2-5 `wakeIntervalMs` 字面闭环 | ❌ **没做**（时间；见 §4） | — |
| 9 | A2-2 策略 get / set 补鉴权 | ✅ 修 | `661839f6` |
| 10 | A1-1 文档化 `docs/SAC-INVARIANTS.md` | ✅ 只写文档，不改代码 | `14aad3e0` |

时间线（提交时刻）：开工 10:35:28 → `a9a438bc` 11:01:24 → `d7f020b2` 11:12:18 → `98c83ba4` 11:22:14 → `001c6909` 11:34:46 →
`ff31e333` 11:43:30 → `96f98bc3` 11:50:43 → `661839f6` 11:59:22 → `14aad3e0` 12:01:26 → 门禁 12:02–12:04。

## 2. major 逐条：finding → 修了什么

### F-02 + F-23 寿命同寿 —— `a9a438bc`

- **finding**：令牌有效期 = 首份租约，续租不续令牌 ⇒ worker 报结局被 scope guard 以 `invalid_scope_token` 挡掉；
  唤醒票 10 分钟过期而租约 15 分钟可续 ⇒ 第 11 分钟报结局回 `wake_ticket_invalid`。
- **修**：
  - `task-claim-credential.ts`：新增续期口 `extendTaskClaimCredential({ taskId, epoch, ttlMs })`（只延不缩；没有可续的在期令牌不写盘）。
  - `task-service.ts`：认领签发的令牌 ttl = 租约时长 + 5 分钟余量；`heartbeatPullTask` 续租成功后同步续令牌
    （续期口抛错只记日志，不让心跳失败）；票不在有效期时回落到票台留档，并以票换来的那次认领的 epoch 作缺省 fencing epoch。
  - `wake-ticket.ts`：换过任务的票过期 / 被挤出台后进留档（上限 512，与在册上限分开计），新增 `recallConsumedWakeTicket`；
    没换过任务的票过期即丢（与此前一致）。
  - `dispatch-pump-service.ts`：签票显式给 `ttlMs` = 首个租约 + 10 分钟（`PUMP_WAKE_TICKET_TTL_MS` = 25 分钟）；票台自己的缺省值不动。
- **文档**：MCP-SPEC §2.32 / §2.33 / §2.34 / §4.5，v1.32 行；`docs/SAC-PUMP.md` 票据一节。
- **用例**：wake-ticket（留档 / 上限 / 满台挤出）、凭据续期 5 条、task-service（令牌比租约多活 5 分钟 / 心跳同步续 /
  只续不缩 / +11 分钟票死租约活着仍能报结局 / 过期票留档仍要任务与 epoch 对得上）、泵签的票 ≥ 首个租约 + 10 分钟。

### F-04 fencing 必选 —— `d7f020b2`

- **finding**：结局三件不带 `claim_epoch` 就不做 fencing，只按 worker id 与租约判 ⇒ 同一个 worker 重新认领后，旧回合晚到的结局挡不住。
- **修**：`worker-result.ts` 的持有校验改为「任务的认领记录带 epoch 而调用一处都没给到 epoch ⇒ `claim_epoch_mismatch`」
  （认领记录没有 epoch 的老任务不比对）。入口补 epoch：`scope-guard.ts` / `server.ts` 在 tools/call 放行后，对结局三件
  用**作用域令牌绑定的 epoch** 补入缺省（入参自己带了的原样交出；legacy 调用与别的工具不动）。
- **文档**：MCP-SPEC §2.34–§2.36、§4.5、附录 A、v1.32 行。
- **⚠️ 行为变更**：不带 `claim_epoch`、也不带票 / 令牌的结局调用，对带认领 epoch 的任务从「只按 worker id 判」改为
  `claim_epoch_mismatch`。legacy 调用方要带 `claim_epoch` 或唤醒票。

### F-05 接上回合结束规则 —— `98c83ba4`

- **finding**：「回合结束不算交付」这条规则没有调用方 —— 仓库里没有发起 pull 回合的执行环，worker 静默退出 ⇒ 任务一直 running。
- **修**：`task-service.ts` 新增 `runPullTaskRound({ taskId, claimEpoch?, agentKind? })`：给认领持有中的 pull 任务跑一轮
  worker transport，四条结束路径（done / error / 流结束 / 抛错）一律把输出尾部与起跑时的认领 epoch 交给 `endPullTaskRound`。
  没有显式 complete / fail ⇒ `failed` + `worker_exited_without_result` + `attempts + 1`；回合里已交付 / 已失败 ⇒ 不动；
  阻塞提问挂着 ⇒ 不判失败；回合中途任务被重新认领 ⇒ 旧回合的结束不动它；同一条任务在本进程至多一轮在途，结束即清。
- **用例**：假 transport 端到端 9 条（静默退出 / 吐 done 没交付 / 出错与抛错 / 显式 complete 不受影响 / 阻塞提问不判失败 /
  在途互斥与清理 / 四种起不了 / 中途被重新认领 / 租约到点自己收尾）。
- **残余**：谁去叫它开工（泵的唤醒适配器）不在本提交 —— wake 端口仍是日志实现，归 B05b（F-07）。

### F-06 组合根接线 —— `001c6909`

- **finding**：`dispatch-pump-service` 从没接进组合根，泵在产品里一次都没起过。
- **修**：`stratix-service.ts` 里 `dispatchPump` 缺省开（接了任务执行环 + 有数据目录就起），开关 `STRATIX_DISPATCH_PUMP`
  （只有 `0` / `false` / `off` / `no` 才关，压过显式设置），`dispatchPump: false` 显式关；`stop()` 停泵并释放租约，重复 stop 幂等。
  没数据目录时静默（显式接了才告警）。`index.ts` / `boot.ts` 没改 —— 产品入口恒有 dataDir。
- **文档**：`docs/SAC-PUMP.md` §2、§9（起不起泵 / 开关 / 「缺省开之后要知道的」）。
- **用例**：`dispatch-pump-wiring.test.ts` +7（缺省开 + 假定时器数定时器：起泵恰多 2、stop 后回到原值；wake 只落日志；
  开关取值；`dispatchPump: false`；没数据目录两种；boot 链路）。
- **⚠️ 缺省开之后产品里的实际行为**：见 §8。

### F-22 unmatched 只认持续性原因 —— `ff31e333`

- **finding**：REVIEW2 实测 —— 3 个闲 worker + 20 条任务，泵报 20 条 unmatched（`tier` 19 + `busy` 1），因为瞬态门
  （节流 / 池满 / 忙）也被算成「等太久仍无人可领」。
- **修**：`pump.ts` 新增 `TRANSIENT_MATCH_BLOCKS`（`claim_grace` / `pool_throttled` / `pool_backoff` / `pool_breaker_open` /
  `pool_half_open` / `pool_full` / `worker_busy` / `modality_unavailable`）与 `isTransientMatchBlock`；
  一条任务的 `stuck` 原因里**只要有一条瞬态门就不计 unmatched**。会报的只剩：没有合格 worker 画像 / 档位不够 / 缺模态 /
  标签不满足 / 硬约束（`pool_hint` / `pool_reserved`）/ 预算用尽（`pool_budget` / `pool_budget_reserved`）/ 依赖与互斥。
- **用例**：`pump.test.ts` +4 —— REVIEW2 的场景做反例（节流开：`pool_throttled` 17 条、unmatched 0；节流关：`pool_full` 8 条、
  unmatched 0；登记表为空的对照：`no_worker` 20 条、unmatched 20）、逐个瞬态门（含两步摆出半开）、同一道门混合、清单钉住。
- **取舍**（拿不准的地方，按与现有代码最一致的解释做了，请评审复核）：
  1. 派单把 `pool_full` 列进瞬态清单，同时又说「容量满」要报。按**明确的七条清单**为准：`pool_full` 不计；
     「容量满」读作预算用尽（`pool_budget` / `pool_budget_reserved`），照报。
  2. `modality_unavailable`（具备模态但通道此刻不通）不在派单清单里，按意图归入瞬态。
  3. `dependency_unmet` / `scope_conflict` 不在清单里，保持可报（原因 `mutex`）。`scope_conflict` 本质也偏瞬态，**没动**，留评审定夺。
  4. 「持续超过 `unmatchedTimeoutMs`」仍用入队时长近似，没有加逐任务的首见时刻表。
  5. 规则是「有一条瞬态门就整条跳过」，不是「滤掉瞬态原因再报」。

### F-03 阻塞提问超时 —— `96f98bc3`

- **finding**：阻塞提问挂着不计租约，没人回答就永远 `needs_copilot`，worker 位一直占着。
- **修**：`TaskServiceDeps.questionTimeoutMs`（缺省 4 小时；非正的有限数回落缺省）；租约巡检发现停在 `needs_copilot` 的任务
  自 `question.askedAt` 起超过时限 ⇒ 记步骤 → pipeline 落地（`attempts + 1`、`lastError = question_timeout`、阶段不动）→
  `manager.failTask`（走既有终态收尾：`task.failed`、快照、会话、清认领簿记、收工作区）。`task-execution.ts` 透传该选项。
- **文档**：MCP-SPEC §2.36 后加「阻塞提问超时」一段，v1.32 行 ⑥ 与行为变更 (e)。
- **用例**：`worker-result.test.ts` +3；`task-service.test.ts` +3（缺省 4 小时端到端：差一毫秒不动、恰好到点 failed，
  needs-you 的 `task_question` 1 → 0，旧 worker 续租 / 结局被拒，幂等；可配 5 分钟；0 / -1 / NaN 回落缺省）。
- **残余**：没有回答提问的入口（B04 原状）；超时后没有给副驾发 Notice（派单没点名）；作用域令牌没有显式吊销（等待期间本就会自然过期）。

### A2-2 调度策略 get / set 补鉴权 —— `661839f6`（第一轮 minor，派单第 9 项点名）

- **finding**：两个端点都能不经鉴权改整个部署共用的调度策略。
- **修**：`authorizeDriver` 从 `pull.ts` 导出（判法只此一份），`dispatch-policy.ts` 两件的 handler 首句都过它：
  当前端点的缺省 driver（公共端点 `external:mcp` / 副驾端点 `ui-copilot`）不是项目的活跃驱动者 ⇒ `driver_not_active`
  （不可重试），预览与落盘都要过，策略文件与审计账本一个字都不写。没有新增 `driver` 入参（守 MCP-SPEC §5.3），inputSchema 未动。
- **文档**：MCP-SPEC §2.26 / §2.27、§3 守门说明、附录 A 适用范围、v1.32 行 ⑦ 与行为变更 (f)。
- **用例**：`dispatch-policy.test.ts` +5（被别的 driver 驱动时读 / 预览 / 落盘全拒且零写入；没人接管过时公共端点被拒；
  副驾被降级时连读也拒；接管之后放行且审计 actor 正确；形状门在鉴权之前），既有注册断言钉上新错误码清单。
- **⚠️ 行为变更，请父会话确认这是想要的**：读工具也拦了（派单写的是「get / set 补 authorize」）。后果是项目被外部 agent
  接管时，内置副驾连 `stratix_dispatch_policy_get` 也用不了 —— 与它入队时的待遇一致，但副驾「只读观察」因此少一样东西可看。
  另外，外部 agent 现在要先 `stratix_driver_claim` 才能读 / 改策略，此前不用。

## 3. 与裁决的偏差与取舍

- **A2-2**：派单同时写了「minor 20 条一条不修」和「第 9 项：修 A2-2」。按更具体的第 9 项做了；所以 minor 实际是 **19 条没动 + 1 条修了**。
- **A1-1 / A1-2**：按裁决不改代码。文档里没有把它写成「已被保证的性质」：`docs/SAC-INVARIANTS.md` §1.3 写准了
  `DATA-DIR-OWNERSHIP.md` §2 那句的范围（说的是哪类进程能写 SQLite，**没有说有几个 service 进程**），§1.4 记下裁决，
  并把评审方的反对意见原文要点一起留痕。两条 major 按「已裁决、未修」记。
- **F-06 的落点**：接在 `createStratixService`（`index.ts` → `boot.ts` → 它），没有改 `index.ts` / `boot.ts`。
- **F-03 的超时收尾**走既有的 `manager.failTask` 路径，没有新增相位、状态或错误码。
- **共享文件**都是追加式最小增量：MCP-SPEC 只改已有条目并在 v1.32 行追加；没有新增错误码、没有新增任务相位、
  没有改既有 MCP 工具的入参语义。

## 4. 没修的 major

| 编号 | 状态 | 说明 |
|------|------|------|
| A1-1 认领原子性只在单进程 | 已裁决、未修 | 跨进程认领 CAS 不在本单；文档见 `docs/SAC-INVARIANTS.md` |
| A1-2 50 并发用例证明面窄 | 已裁决、未修 | 与 A1-1 是同一件事 |
| F-01 令牌没送到 worker | 归 B05b | 派单裁决 |
| F-07 真唤醒适配器 | 归 B05b | 派单裁决；与 F-06 的组合见 §8 |
| **F-11（A2-4 半修）modelFamilies 复活** | **没做** | 评审任务的可领判定加「实现者模型族排除」。要动 `match.ts` 的档位门、任务上记录实现者模型族、泵与认领两侧；做不完就没有动代码 |
| **A2-5 `wakeIntervalMs` 字面闭环** | **没做** | 要动 `DispatchPolicyPool` 类型、`DISPATCH_POLICY_POOL_FIELDS`、`validate.ts`（含两处 shapeHint）、泵里两处 `throttledUntil`、MCP-SPEC 的字段表与「十一个必填字段」措辞、钉着这些的用例；估 25–30 分钟，剩下的时间不够连门禁一起跑完 |

这两条的位置我都核过，下一单可以直接从这里起步：`src/core/dispatch-policy/types.ts`（`DispatchPolicyPool`）、
`internal.ts`（`DISPATCH_POLICY_POOL_FIELDS`）、`validate.ts`、`src/core/dispatch/pump.ts`（`tuning.poolWakeIntervalMs` 的两处消费）、
`src/core/dispatch/match.ts`（`capabilityBlock` / `matchTaskWorker`）。

## 5. 留给下一批

### 5.1 第一轮 20 条 minor（原样；只有 A2-2 修了）

| 编号 | REVIEW2 的标题 | 本单 |
|------|----------------|------|
| A3-3 | legacy = 全权且是缺省 | 没动 |
| A3-4 | 白名单按名字判定；四件工具当时不存在 | 没动 |
| A3-5 | task_id 一致性只看顶层两个键 | 没动 |
| A3-7 | A3 没交报告、MCP-SPEC 死链 | 没动 |
| A1-3 | 心跳不校验持有者 | 没动 |
| A1-4 | 标签两处存法不同（kind 存裸名） | 没动 |
| A1-5 | 合同 `pool_hint` vs 实现 `poolHint` | 没动 |
| A0-6 | 坏词表文件降级成起始词表 | 没动 |
| A0-7 | 一条记录坏 ⇒ 整张表降级为空 | 没动 |
| A0-8 | 合法标签两套宽窄不一的定义 | 没动 |
| **A2-2** | 两个端点都能无鉴权改策略 | **修了，`661839f6`** |
| A2-7 | 池名唯一对 JSON 键无法执行 | 没动 |
| A2-8 | 规范里的 diff path 例子永远不会出现 | 没动 |
| A2-9 | `onlyFor` / `reserveFor` 接受任意形状的名字 token | 没动 |
| B06a-3 | argv 与 SPEC 写的不一样（实现是对的） | 没动 |
| B06a-5 | 真机门禁脚本从未跑过 | 没动（本单也没跑真机门禁） |
| B06a-8 | deny 清单 5 项在 coding 档不存在 | 没动 |
| B06a-9 | exec 形态不支持续接（带 sessionId 硬失败） | 没动 |
| INT-4 | MCP-SPEC §3.1 缺 A0 的两件写工具 | 没动 |
| INT-5 | A0 报告的排序位与节号已过期 | 没动 |

### 5.2 本轮新提的 40 条 minor：一条没动

F-08、F-09、F-10、F-12–F-21、F-24–F-35、F-36–F-49、F-50。有几条因为本单的改动**状态可能变了，但我没有专门处理，
也不声称它们已解决**，请下一轮评审复核：

- F-47（文档说 `issueWakeTicket` 传了 `ttlMs`、代码没传）：`a9a438bc` 之后泵签票**确实显式传了** `ttlMs`。
  我同步了 `docs/SAC-PUMP.md`；`reports/sac/B05-dispatch-pump.md` 没动，它写的那种调用形状现在反而与代码一致了。
- F-45（泵的启用前置条件没有文档化）：F-06 在 `docs/SAC-PUMP.md` §9 写了起不起泵与前提；够不够由评审判。
- F-36（unmatched 原因分类不准）：F-22 改了「哪些原因会报」，`UNMATCHED_REASON` 的映射本身没动。
- F-18（`GET /api/dispatch/pump` 路由没挂）、F-42（`readSpend` 没接线）：泵缺省起之后这两条更要紧了，仍然没做。
- F-08（`revokeTaskClaimCredential` 零生产调用）：仍然没接；F-03 的超时收尾也没有调它。

## 6. 五条门禁（HEAD = `14aad3e0`，工作区干净；全部经 cpu-lock 串行跑）

| 门禁 | 命令 | 结果 |
|------|------|------|
| ① 类型 | `npm run typecheck` / `typecheck:app` / `typecheck:tests` | 三条 exit 0 |
| ② lint | `npx eslint <12 个改动的源码文件>`（不列 `__tests__`） | exit 0，0 问题 |
| ③ 定向 | 改动区域的 jest（task-service / 凭据 / `core/task` / `core/dispatch` / 泵服务 / gateway service / gateway mcp）+ `npx jest src/architecture --runInBand` | 71 套 1392 passed；architecture 5 套 31 passed |
| ④ 全量 | `npx jest --maxWorkers=4` | 577 套 passed（另 1 套 skipped）；9926 passed / 0 failed / 19 skipped；64.7 秒；exit 0 |
| ⑤ 空白 | `git diff --check origin/master..HEAD`（另跑了一遍 `77882ca1..HEAD`） | 两遍 exit 0 |

改动的源码文件（门禁 ② 的清单）：`src/app/services/dispatch-pump-service.ts`、`src/app/services/task-claim-credential.ts`、
`src/app/services/task-service.ts`、`src/core/dispatch/pump.ts`、`src/core/task/wake-ticket.ts`、`src/core/task/worker-result.ts`、
`src/stratix-gateway/mcp/scope-guard.ts`、`src/stratix-gateway/mcp/server.ts`、`src/stratix-gateway/mcp/tools/dispatch-policy.ts`、
`src/stratix-gateway/mcp/tools/pull.ts`、`src/stratix-gateway/service/stratix-service.ts`、`src/stratix-gateway/service/task-execution.ts`。

原始输出在本机 `/tmp/fix2/gate/g1-*.txt`、`g2-eslint.txt`、`g3-*.txt`、`g4-jest-full.txt`、`g5-*.txt`（易失，没进仓库）。
中途失败过的：A2-2 的 eslint 第一次 exit 1（`import/order`：同目录导入要空一行排在最后），改了导入位置后重跑 exit 0 —— 上表是重跑后的结果。

## 7. 改了什么（文件清单）

| 提交 | 源码 | 测试 | 文档 |
|------|------|------|------|
| `a9a438bc` | `task-claim-credential.ts`、`task-service.ts`、`wake-ticket.ts`、`dispatch-pump-service.ts` | `wake-ticket.test.ts`、`task-claim-credential.test.ts`、`task-service.test.ts`、`dispatch-pump-service.test.ts`、`pull.test.ts` | MCP-SPEC、SAC-PUMP |
| `d7f020b2` | `worker-result.ts`、`scope-guard.ts`、`server.ts`、`tools/pull.ts` | `worker-result.test.ts`、`task-service.test.ts`、`pull-result.test.ts`、`scope-guard.test.ts` | MCP-SPEC |
| `98c83ba4` | `task-service.ts` | `task-service.test.ts` | MCP-SPEC |
| `001c6909` | `stratix-service.ts` | `dispatch-pump-wiring.test.ts` | SAC-PUMP |
| `ff31e333` | `core/dispatch/pump.ts` | `core/dispatch/__tests__/pump.test.ts` | SAC-PUMP |
| `96f98bc3` | `worker-result.ts`、`task-service.ts`、`task-execution.ts` | `worker-result.test.ts`、`task-service.test.ts` | MCP-SPEC |
| `661839f6` | `tools/dispatch-policy.ts`、`tools/pull.ts` | `dispatch-policy.test.ts` | MCP-SPEC |
| `14aad3e0` | — | — | 新建 `docs/SAC-INVARIANTS.md` |

测试没有删、没有 skip；既有断言只在行为按 finding 改了的地方跟着改，共四处：
- `a9a438bc`：MCP `pull.test.ts` 里令牌期限的两处断言与用例标题（令牌与租约同寿 → 比租约多 5 分钟）。
- `d7f020b2`：worker-result / task-service 里「不带 epoch 也通过」的既有用例改为被拒 —— F-04 要改的就是这个行为。
- `ff31e333`：「原因写明」用例去掉 `busy` 一项（自 F-22 起不再产生）、`summary.unmatched` 5 → 4；类型层夹具 `pool_full` → `pool_budget`。
- `661839f6`：注册断言钉上新错误码清单。

## 8. 给集成者：泵缺省开之后要知道的

泵现在在产品入口缺省起，而 wake 端口**仍只打日志**（F-07，归 B05b）。两半合在一起的实际后果 —— REVIEW2 F-07 说的
「票是真的签、唤醒是假的」，此前因为泵没接所以不成立，**现在落在缺省路径上**：

- 排队中的拉取式任务每拍都会被签一张真票，但没有任何 worker 被叫到；
- 票面首选的任务自签发起 90 秒内只让被点名的 worker 领；没消费的票过期前 25 分钟占着池的并发位；
- 自报 `worker_id` 的其它 worker 在这 90 秒里领不到被点名的任务。

不想要这个行为就设 `STRATIX_DISPATCH_PUMP=0`（或 `createStratixService({ dispatchPump: false })`）。
`GET /api/dispatch/pump` 的 HTTP 路由没挂（F-18），预算读口 `readSpend` 没提供（F-42，预算门空转）。

另外两件与本单有关、还没接的：`runPullTaskRound` 没有生产调用方（等 B05b 的唤醒适配器）；`stop()` / `stopTask` 不中止在途的拉取式回合。

## 9. 没做的事

- F-11、A2-5 两条 major（§4）。
- 真机门禁没跑（B06a-5 的原状；本单的验证都是单测）。
- `docs/rubric/` 下的评价文件没碰；没在 `/home/hotjp/Work/stratix` 与 `/home/hotjp/Work/stratix-autopilot` 两个检出里跑任何 git 命令。
