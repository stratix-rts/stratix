# 零挂载 running 占 WIP：withdraw 放行方案取舍（mission_1797798514976_12 · R2 续做 task_1797798586612_13）

> 上轮 task_1797796910300_1（mission_1797749888134_19）做至中段被 dsh CLI 崩溃打断（nonzero_exit，
> exit 1，crash_exit），WIP commit `665c5406f30658dba1e025073900c706e99a9c84` 已落 7 文件。本单续做：
> 先整体落回上轮 diff（git 管理区只读、索引写被拒 ⇒ 用 `git diff | git apply` 等价落地，语义与
> cherry-pick -n 相同），再补完崩溃前没落完的最后一步。本通道为快照交付（不执行 git commit，
> Stratix 收尾自动生成 WIP 快照），SPEC 的「单 commit（禁 amend）」由快照机制承接。

## 两条候选方案

- **方案一（本单采纳）：withdraw 放行「running 且零挂载（mounted_tasks=0）」的编组任务，回 pending**。
  相位机新增判据单源 `missionWithdrawDecision`（`packages/task-engine/src/mission-machine.ts`）：
  `confirmed` 一律放行；`running` 且 `mountedTaskCount === 0` 放行；`running` 且有挂载、其余相位
  一律拒。manager 只喂事实（`findUnsettledMissionTasks` 计数，判据单源 `isTerminalTaskStatus`），
  不另写相位规则；gateway 工具层一条命令不改（`stratix_mission_withdraw` 只发
  `mission.withdraw-confirm`，回读核对 before/after 相位）。
- **方案二（不采纳）：confirm 后未派单成功前保持 confirmed（派单成功才转 running）**。
  把 confirm 从「decide+start 合并迁移」拆回两拍：start 被车道熔断拒时停在 confirmed。

## 为什么选方案一

1. **词表不动**。方案一不往 `MissionPhase` 里加任何字，也不改变 confirm 的合并迁移语义 ——
   三态 fixture（零挂载 running 可撤回 / 有挂载 running 拒绝 / confirmed 可撤回）全部钉在既有
   相位词上。方案二实际改变了 `stratix_mission_confirm` 的既定语义（「接单即开工」pending →
   running 一拍落地），历史口径（§合法次序、WIP 占坑文档、既有 confirm/withdraw 测试）都要跟着改，
   波及面远超本缺口。
2. **与既有回退边同形**。`defer` 已有 running → pending 的受控回退边；方案一只是把 withdraw 的
   放行条件从「仅 confirmed」收窄为「confirmed 或零挂载 running」，复用同一张回退边，可逆性论证
   不变（不进终态、不留墓碑）。
3. **修的是判据不是时序**。缺口本质是「撤回判据没跟上占坑现实」：零挂载 running = 派单从未落地，
   回退不叫停任何工作。方案二则是在「派单从未落地」这个事实周围修时序，让 confirm/running 的
   关系变复杂（start 成功才 running ⇒ 「running 必有活儿」的不变量反而被打破 —— 零挂载 confirmed
   同样白占名额，还要再问一次 confirm 语义）。
4. **修复面最小且闭环**。判据一份出处（引擎纯函数）、事实一处喂入（manager 的挂载计数）、工具层
   零规则（只发命令 + 回读核对）。方案二需要动 confirm 的 commit 时序、runtime 的 start 失败回滚
   路径、以及「start 失败后 confirmed 可重派」的新入口 —— 三处都要新规则。

## 为什么不选方案二

- 合并迁移是**既有语义**（decide+start 一拍落地），拆拍会让「confirmed 挂着没开工」成为常态态，
  HUD / WIP 面板 / 派单预检都要新增一条「confirmed 未开工」的解释路径；
- 车道熔断拒绝 start 后，方案二停在 confirmed 仍然零挂载占 WIP —— 除非再给 confirmed 开 withdraw
  （那正是方案一已有的放行），否则困局只是换了相位词，没解；
- 方案二把「派单成功」做成相位迁移条件，start 的失败分类（spawn_failed / 配额熔断 / 环境缺失）
  每一种都要回答「回 confirmed 还是回 pending」，分类负担落在 runtime，规则不再单源。

## 对 WIP 计数的影响

- 在制名额数的是 **confirmed / running** 两相位（core `buildWipOccupancy` 的 `isWipCountedPhase`
  与引擎 `buildMissionQueue` 的 `inProgress` 口径一致）；
- 放行前的缺口态：零挂载 running 占 1 个名额，占用理由 `not_dispatched`（名额白占）且派不出新活儿
  —— fixture 已钉（`buildWipOccupancy` 计数 1、理由 not_dispatched、`buildMissionQueue` inProgress=1）；
- 放行后的撤回：running → pending，pending 不计数 ⇒ 名额**立即释放**，单据回 ready 队列
  （fixture 已钉：撤回后 inProgress=0、ready 收回该单、占坑计数归零），`stratix_mission_confirm`
  可再次派单；
- 词表与终态集合不变：无新增相位、无新增终态、无墓碑 —— WIP 计数口径零改动，只是僵尸占用有了
  一个受控出口。

## 续做补完的两处（上轮崩溃前未落完）

- `src/core/mission/manager.ts` withdrawMissionConfirmation 的 commit 动作补喂
  `mountedTaskCount: unsettled.length` —— 相位机缺事实按 fail-closed 拒（缺省 = 账未结清），
  不喂则零挂载 running 放行永远走不到；
- 同函数回执改取**记账后**的视图（`checkpointMission` 返回值，append-only 的检查点只存在于
  commit 快照之后），commit 快照作兜底 —— core 侧三态 fixture 的检查点断言依赖这一时效。
