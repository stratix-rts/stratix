# 编组任务治理（收尾口径）

> 编组任务（mission）的**相位契约**在 [`MISSION-LIFECYCLE.md`](MISSION-LIFECYCLE.md)；
> 本文件只管**收尾那一刻的准入口径** —— 关单之前，编组里的交付落到 master 血统上了吗。
>
> 判据的实现：`src/core/mission/lineage.ts`（纯函数）+ `src/core/mission/manager.ts`（关单守门接线）；
> 证据与 git 探针在服务侧（`src/app/services/task-service.ts`）。

## 为什么有这道门

实证家族（2026-12-13，mission_1797133068050_9）：P0 webboot 修复那一单被关成 `done`、
周报记「一次通过」，但**交付 commit 从未落在 master 血统** —— 前端坏半天才被发现。

关单那一刻没人问过血统，于是「板上 done」被当成了「已落地」。本文件的口径就是补这一问。

## 口径

一条编组任务要关单（`awaiting_review → done`），core 先问一遍**交付血统守门**：

1. 遍历编组内**已完成且有交付证据**（`headCommit` 非空）的任务；
2. 逐条问血统探针：`git merge-base --is-ancestor <headCommit> origin/master`
   - 成立 ⇒ 这条交付在 master 血统上，放行；
   - 不成立 ⇒ 这条交付**不在 master 血统**（越线）；
   - 判不了（`origin/master` 缺失 / git 不可用 / commit 不存在）⇒ **跳过校验并留日志，不误杀**；
3. 越线的交付里，**含代码改动**的（改动清单里有 `reports/` 之外的文件）⇒ **关单被拒**，
   错误里逐条点名**任务 id ↔ commit**（`delivery-off-master` 结构化拒绝码）；
4. 越线但属于以下情形 ⇒ **豁免放行**：
   - **纯报告交付**（改动全在 `reports/` 下）—— 报告分支从不合并是设计事实，不是漏合；
   - 交付合同声明了 `allowEmptyDelivery`（合同面显式声明的合法例外）。

## 两条路径

| 路径 | 触发 | 落点 |
|------|------|------|
| 自动收尾 | 最后一条挂 `mission_id` 的角色任务 `completed` 回报（core `settleMission`） | 落到 `awaiting_review`，**不关单**；但**检查点点名**越线的那条任务与它的 commit（`交付血统检查：…`）—— 父会话合并后重试关单即通过 |
| 手动关单 | `stratix_mission_complete` / `mission.complete` 命令（core `completeMission`） | 越线且含代码改动 ⇒ **拒绝关单**，相位原样不动，回一条结构化错误（`illegal_transition`，不是 `internal_error`），错误正文里列全部越线 commit |

**为什么自动路径只留痕、不挡相位**：本仓的自动路径止于 `awaiting_review`，
**关单只认父会话复核后的显式关闭**（见 `MISSION-LIFECYCLE.md`）——
挡住 `settle` 等于把编组任务永远卡在 `running`，父会话连「该复核合并了」的信号都收不到，
那是真打死正常流。所以自动路径的落点是**留痕 + 关单那一刻挡住**。

**为什么守卫落在关单这一刻、而不是任务级**：本库工作流是
「worker 任务先 completed（自己的任务分支上）→ 父会话复核合并 → 最后一条发版验收任务 completed 时编组收尾」。
任务级守卫会打死正常流（验收探针自己的分支从不并回 master）——
所以判据只问**编组收尾**，且只问「交付是否已并入 master」这一件事。

## 自动收尾的「判不了」也要留痕 + 交付头取收尾提交（@since task_1797532090065_7）

**事故（2026-12-18，mission_1797528823832_9 / mission_1797528701889_5）**：两条编组任务的交付
**都不在** master 血统上，收尾那一刻却**一条血统检查点都没记** ⇒ 血统重评的 ② 血统门判
`no-lineage-checkpoint` ⇒ 自动关单路径永远不适用 ⇒ 编组滞留待复核、父会话只能人工关单。

**根因（实锤）**：血统台账记的交付头取自**交付复核快照**（`reviewDelivery` 的 `audit.headCommit`），
而交付复核跑在收尾**之前** —— worker **没在工作区里自行提交**时，那一刻的 `HEAD` 恒等于**基点**
（基点早已并回 master）⇒ 探针恒判「在 master 血统上」⇒ **静默放过**。
真机证据：台账里的 `headCommit` = 基点 `11c5aba4`（已在 `origin/master`），
真交付 commit `000f987a` / `d2fc305e` 当时都还没并回 master。

**修法两处**：

1. **交付头取收尾提交**（`task-service.ts` 的 `recordDeliveryEvidence`）：改到**收尾之后**记，
   头取 settle 落的 **WIP commit**（`settlement.headCommit`）—— 那才是真正的交付头。
   收尾失败（`settlement.error`）⇒ 退回复核快照的 `headCommit`（那时没有更准的头可用）。
2. **判不了也要留痕**（`manager.ts` 的 `noteDeliveryLineageOnSettle`）：守门**未注入**或**抛错**
   （`verdict` 为 `null`）⇒ 写一条 `交付血统未判：…`；守门判了但 `skipped` 非空（探针判不了）
   ⇒ 同前缀留痕并写明哪条交付没判成。两者**只留痕、不挡 settle 相位**（与越线留痕同一纪律），
   口径与血统重评的 `probe-unknown`（`skipped` 非空 ⇒ 判不了）**同一份**。

**为什么「没判出来」不得被认成血统检查点**：`交付血统未判：` **不进**血统检查点标记表
（`lineage.ts` 的 `MISSION_LINEAGE_CHECKPOINT_MARKERS`）—— 那份标记表是重评路径 ② 血统门的判据，
混进去 ⇒ 没判出血统的任务会被当成「卡在血统上」⇒ **自动关单路径被误开**（判都没判就关单 = 绕过门禁）。
这条留痕同样**不挡手动关单**（它不匹配任何「未过检查点」规则）—— 口径不变：只留痕，不误杀。

**零噪声的部分**：全判过且无越线（`verdict.ok` 且 `skipped` 为空）⇒ **不写任何检查点、不发通知**
（与本文件 §口径 逐字一致）。

## 父会话复核：自评（docs/rubric/agent_*.md）纳入交付证据链（task_1797477898078_3）

**口径**：父会话复核一条交付时，除了看门禁（G1–G5）结果、门禁 G2 的写范围审计
与本文件 §口径 的交付血统，还要读 worker 的**自评**（`docs/rubric/agent_*.md`）——
它是交付证据链的一环。

- **为什么是一环**：自评是 worker 对「做了什么、证据在哪、哪些没做到」的成文交代；
  复核人只看 diff 容易漏掉「未做到的部分」（复现命令、已知缺口、越界自查），
  自评正是那段交代。它进的是**证据**链，不是**裁决**链。
- **自评不替代门禁**：自评写得再好也不能把红门禁翻绿 —— 门禁全绿才算过、
  门禁失败 ⇒ 任务 failed 的语义逐字不变。自评缺失、或自评与门禁结论矛盾时，
  **以门禁为准**，并把矛盾写进复核意见。
- **不降低任何验收标准**：复核口径（门禁全绿 + 血统在基线上 + 写范围无越界）
  一条不减；自评只增加「要读什么」，不增加「可以放过什么」。
- **配套（合同面）**：派单合同缺省放行 `docs/rubric/**`
  （`scripts/stratix-dispatch.py` 的 `deriveDefaultRubricSelfEvalPaths`）——
  worker 按仓内惯例把自评写进 `docs/rubric/agent_*.md` 时，不再被写范围判越界；
  合同 `forbiddenPaths` 压住自评目录时该缺省**不放行**（forbidden 压制优先）。
- **不取消升档留痕**：门禁层（G1，`src/app/services/delivery-gate-service.ts` 的
  `findProtectedPathHits`）照旧按改动清单判受保护路径命中 ⇒ 双写 high risk +
  `riskEscalated`；G2 审计的 `protectedPathHits` 只记「合同没授权却碰了」的命中
  （合同放行后不记，见 `src/app/__tests__/task-delivery-protected-path.test.ts`
  的边界用例）。缺省放行只把「自评」从**越界**变成**授权改动**，不取消任何升档证据。

## 组合根接线缺省写域（task_1797513034002_65）

**事故（2026-12-17，四案写范围冤杀）**：worker 按架构自然发现「组合根接线文件」
（渲染/Electron 组合根、网关组合根、服务启动与任务执行接线、MCP 工具注册与端口类型），
但 SPEC 的写域没列这些文件 ⇒ 交付在 G2 被判 `write_scope_violation` ⇒ 首轮交付判死、
编组任务连带 `cancelled`。四份越界清单见
[`reports/weak-model/task_1797513034002_65.md`](../reports/weak-model/task_1797513034002_65.md) §1。

**口径**：**派单时**把「组合根接线常客」装配进生效 `allowed_paths`（合同缺省白名单）——
缺的是「合同面少列了常客接线文件」，补在合同面，不是给门禁开后门。

- **落点（一份清单，两处装配）**：
  `src/core/dispatch/delivery-contract.ts` 的 `DEFAULT_WIRING_SCOPE_PATHS`（清单）与
  `deriveDefaultWiringScopePaths(explicit, forbidden)`（派生纯函数）；
  派单面在 `stratix_task_assign`（`src/stratix-gateway/mcp/tools/task.ts` 的
  `requiredDelivery`）与 `stratix_task_enqueue`/`stratix_task_claim`
  （`src/stratix-gateway/mcp/tools/pull.ts` 的 `requiredDelivery`）两处装配 ——
  派单脚本 `scripts/stratix-dispatch.py` 也走 MCP `stratix_task_assign`，
  所以这一处覆盖脚本派单面。
- **三条边界**：
  ① **幂等**：显式清单已盖住某条缺省条目 ⇒ 不重复追加（显式在前、缺的补在后）；
  ② **forbidden 压制优先**：forbidden 盖住缺省条目、或落在缺省条目之内 ⇒ 不追加
     （补进去会让合同自相矛盾 ⇒ 派单面的自洽预检会直接拒收）；
  ③ **不放松 forbidden 与判死语义**：缺省条目是**普通路径前缀**，享受不到任何特权 ——
     G2 对它的判定与「显式列了这一条」逐字相同（同一把尺）；禁写文件照旧判越界，
     清单外的普通文件照旧判越界（失败码 `write_scope_violation` 词表逐字不变）。
- **共享授权不参与排他判定**：`src/core/task/claim.ts` 的 `pullWriteScopesOverlap`
  （认领面 `scope_conflict` 与调度泵 `mutual_exclusion` 共用同一句）把缺省接线条目
  从排他判定里扣掉。**why**：缺省是**共享授权** —— 每条合同都带着同一份清单，
  若算进排他判定，任何两条任务都「写范围重叠」⇒ 认领面全量排除、调度泵全量互斥
  ⇒ 队列直接瘫掉。**代价（如实记账）**：这几个接线文件失去「两条在办任务不得同时写」
  的排他保护 —— 它们是共享接线位，并发改动的冲突在交付合并面解决。
- **不取消任何既有升档与审计**：G1 的受保护路径命中、G2 的 `protectedPathHits`、
  补授权通道的显式清单语义（`TaskPathAuthorizationService`）一律不动 ——
  补授权是**人工**通道，缺省白名单不进那里（进那里会让「补一条夹具」顺手授权 9 个接线文件）。
- **已知边界（如实记账）**：`scripts/stratix-dispatch.py` 的**本地**预检
  （交付物覆盖预检、预检 A/B）仍按**显式**清单判 —— 该脚本不在本单写域内，
  派单面若在 brief 的交付物里点名某个接线文件，脚本层仍会本地拒派
  （MCP 层放行）。这一层要同口径，得在脚本层补同一份派生。

## 血统重评（合并后自动关单 · mission_1797347877314_48 R3）

**事故（2026-12-15，mission_1797332780639_117）**：交付任务 completed 那一刻编组任务落
`awaiting_review` 并记一条「交付不在 master 血统」的检查点；父会话随后合并 push 进 master ——
但**没有任何时机自动重评**，这条单永远停在待复核，只能人工 `stratix_mission_complete`。

**口径**：待复核态的编组任务满足下面**全部**条件时，在一个可观测时机重新跑一遍血统探针：

1. 相位是 `awaiting_review`；
2. 它**有**血统检查点（曾因「交付不在 master 血统」被点名）—— 不是卡在血统上的任务不参与
   （它在等人工复核 / 发版验证，自动关单等于替父会话做决定）；
3. **没有别的未过检查点**（需求门未过 / 人工评审待办 / 角色任务失败 / 基础设施失败 / 零改动交付）
   —— 有别的门没过 ⇒ 行为完全不变；
4. 重新跑探针：**没有越线、也没有判不了**（三态里只有 `merged` 才放行）⇒ 受控推进
   `awaiting_review → done`。

**受控推进 = 走同一条相位机**：`core/mission/manager.ts` 的 `reevaluateDeliveryLineage` 最后调用
`completeMission`（与 `stratix_mission_complete` 同一个入口）⇒ 需求门与血统门在里面**再跑一遍**，
相位迁移仍由 `applyMissionAction` 裁决 —— 不是绕过相位机的新后门。

**触发时机（读路径惰性重评）**：`stratix_mission_status`（单条 / 列模式）在返回状态**之前**，
对「待复核 + 有血统检查点」的候选重评一遍。

- **为什么是读路径而不是 `stratix_delivery_merge` 的完成回调**：血统探针的基线是 `origin/master`
  —— 交付**推上远端**之后结论才会翻；而 `stratix_delivery_merge` 只做**本地**合并（不 push）⇒
  回调那一刻探针仍判「未并回」（判据没翻，白跑一趟）。推完之后第一个可观测的动作就是父会话查状态
  （手动关单原本也发生在这一刻）—— 重评放在这里，时机正好落在「该关单」的那个点上。
- **代价与刹车**：重评要真跑 git 探针（每条交付一次 `merge-base`）⇒ 每条编组任务 30 秒冷却
  （`lineageReevaluationCooldownMs`，可注入）+ 一次看板调用最多重评 8 条（其余留给下一次看板）。
- **留痕**：关单那刻写一条检查点 —— `血统重评自动关单（触发时机：stratix_mission_status 读面…）：…`。

**读路径的例外**：`stratix_mission_status` 在 MCP 工具矩阵里仍标「只读」—— 它唯一的写入就是上面这次
**受控推进**（范围严格限定：待复核 + 唯一未过检查点是血统 + 探针判已并回）。其余情形行为逐字不变。

**不做什么**：

- 不改「`awaiting_review → done` 只认显式关单」的语义本身 —— 显式关单仍然只认
  `stratix_mission_complete`；自动收尾路径仍然只落待复核。这里加的是「重评之后的受控推进」，
  不是自动关单；
- 不放宽任何门禁（需求门 / 人工评审 / 血统门一律照旧问）；
- 探针判不了（`unknown`）⇒ 不猜、不关（与本文件「不误杀」口径同源）。

**R4 增补（mission_1797356576012_7，三处口径补齐）**：

1. **结算门**（判据的第一条）：自动关单的前提是「编组任务名下**全部角色任务已结算**」
   （判据单源 `isTerminalTaskStatus`，与「已结算 / 结清」口径同源）。
   why 必须有这道门：`settle` 迁移**不看名下任务** —— 每有一个角色任务 completed 就会落一次
   `awaiting_review` ⇒ 相位已是待复核时，兄弟任务可能还在跑。那批活儿的交付连证据都还没有，
   自动关单等于把在跑的活一起关掉。命中这道门 ⇒ 结局码 `tasks-not-settled`，相位原样不动。
2. **血统记录落审计**：「哪笔合并关掉了哪条编组」要**可审计、可查询** —— 自动关单那次的检查点
   写明「任务 id ↔ commit」（交付自己的末端提交；它是 `origin/master` 的祖先 ⇒ 事后可复算
   `git merge-base --is-ancestor <commit> origin/master`）。
   why 记交付的末端提交而不是 master 上的合并提交号：squash / rebase / 直推 master 都没有
   独立的合并提交可指 —— 那是唯一稳定可复算的锚点。
3. **读路径如实报中间态**：`stratix_mission_status` 单条模式的回执带 `lineage_reevaluation`
   （重评结局码，沿用 core 既有取值，**不新造相位**）：证据不足（分支未合并 / push 未知）时
   不关单，回执报出 `still-off-master` / `probe-unknown` 等中间态 —— 调用方据此知道
   「还差一次合并」，而不是「这条单没人管」。相位仍是既有的 `awaiting_review`。

**R4 顺手修的一处静默失效（@since mission_1797356576012_7）**：`lineage.ts` 的血统检查点标记表
   原先写的是「交付血统重评」，而写侧留痕的原文是「血统重评自动关单…」/「血统重评未能自动关单…」
   —— 两边对不上 ⇒ 读侧认不出自己写的检查点（该文件头警告的正是这一类）。已按写侧原文对齐。

**R5 增补（@since task_1798213226396_23，假「已并回 master 血统」实证修正）**：

**事故（2026-12-25 22:01:02，mission_1798087854415_7）**：血统重评把它判「交付血统复核通过
（已并回 master 血统）」，受控推进 `awaiting_review → done`。但交付 commit `61c904d0`
（task_1798201273578_35）实测**不在 master 血统**（`git merge-base --is-ancestor 61c904d0 master`
退出非零；该 commit 只存在于 `stratix/task_1798201273578_35` 与 `stratix/task_1798206073623_52`
两条分支上）——「已并回」不成立。假关单之后，下游返修链（R3/R4）在缺实现的工作树快照上空转两轮。

**根因（判据链实证）**：重评⑤探针门的放行判据只问**三态**（`evaluateMissionDeliveryLineage`
的 `violations` 与 `skipped` 都空 ⇒ 放行）。三态是「排他排除」判据 —— 它只能证明
「**没有**交付被判越线 / 判不了」，证明不了「**有任何一条**交付被证得已在 master 祖先链上」。
守门证据来自服务侧**内存台账**（`MissionDeliveryLineageLedger`，进程重启即失忆）⇒
台账空 / 证据串档 / 证据被淘汰时，三态照判「全过」⇒ 检查点落「已并回 master 血统」且不带
「任务 id ↔ commit」点名（空证据集的典型形状）—— 把「没判」当「判过」。

**口径（图可达性正结论必须落到证据上）**：重评放行新增**兜底证据门** —— 三态全过之外，
还要求守门点名了**至少一条**可审计的并回证据：`onMaster` 非空（每条 = 一次
`merge-base --is-ancestor <commit> origin/master` 成立的可复算锚点，带「任务 id ↔ commit」），
或有外部归宿落点（`onExternalHome` 非空，跨仓收割型合法放行道不受影响）。一条都没有 ⇒
结局码 `no-auditable-merge-evidence`，**不关单**（判不了 ≠ 判过了）。判据落点
`src/core/mission/reevaluation.ts` 的 `decideLineageProbeOutcome`；触发机制（读面惰性重评）
与门序（①相位 → ②血统检查点 → ③结算 → ④其它未过检查点 → ⑤探针三态）**不变** ——
本门是⑤内部的新分支，不新增触发时机、不新增相位取值。

> 2026-12-30 更新（R7 · task_1798562094611_11）：本门落下后还会**追加**查一路收割回执（见下方 R7）；
> 回执也没有 ⇒ 才维持 `no-auditable-merge-evidence`。本节正文不重写。

- **内容级等价不得单独作为通过依据**：patch-id 等价 / 内容级收编只作为**补充信号**
  （`stratix_delivery_merge` 台账、收编判定的 `adopted` 结论），不能替代图可达性正结论
  进重评放行判据 —— 收编判定自己也写着「没有内容级证明不改血统判定」；
- **留痕可复算纪律不变**：真放行的检查点必须带「任务 id ↔ commit」（交付末端提交，是
  `origin/master` 的祖先 ⇒ 事后可复算）—— 一条都点不出来却自称「已并回」，就是本轮修掉的形状。

**R6 增补（@since task_1798418256307_41 · docs 线交付的血统基线表）**：

docs 线 = stratix **同仓**的长期分支 `docs/product-atlas`（文档单经 `target_repo=docs` 派单，worktree 从该
分支 tip 拉起，交付并回该分支而**不并回 master**）。只拿 `origin/master` 判它，会把每条文档交付都误报成
「未并回」（实证 task_1798415779431_24 的文档提交 `7bde9743` 已在 docs/product-atlas 血统上，编组恒停待复核）。

- **基线表是判据单源**：`src/core/dispatch/target-repo.ts` 的 `DELIVERY_LINEAGE_BASELINE_REFS`
  = `origin/master` ∪ `origin/docs/product-atlas`；一条交付 head 是**任一**基线的祖先 ⇒ 已并回它那条线。
  mission 守门探针（`src/app/services/task-service.ts` 的 `createGitDeliveryLineageProbe`）与
  needs_you / 未并回清单的布尔探针（`src/app/services/delivery-lineage-node.ts`）问同一张表。
- **结论词多一值**：`ancestor-docs-line`（head 是 `origin/docs/product-atlas` 的祖先）—— 与 `ancestor`
  **同等放行**（进 `onMaster`），但条目带 `lineageRef` 点名是哪条线：审计串写
  「任务 X 的交付 commit Y（origin/docs/product-atlas 血统）」，不把 docs 线交付说成「在 master 上」；
  自动关单 detail 点名「其中 N 条按 docs 线血统放行」。R5 的兜底证据门把带 `lineageRef` 的条目**算证据**
  （锚点是 `origin/docs/product-atlas` 的祖先链，可复算性与 master 那条同宽）。
- **「推上远端才算并回」不变**：docs 线本地合并后未 push ⇒ 仍判 `off-master`，与 `origin/master` 同宽；
  触发时机仍是读面惰性重评（推完之后父会话第一次查状态）。
- **没配 docs 线的部署**：`origin/docs/product-atlas` 引用解不出来 ⇒ 该基线不参与、不告警 ——
  结论与引入前逐字相同（「没有这条线」≠「判不了」）；任一基线**判不了** ⇒ `unknown`，不猜、不关。
- **纯报告豁免道一字不动**：主仓战报（`reports/weak-model/**`）照旧走纯报告豁免 / 本就在 master 血统。

**R7 增补（@since task_1798562094611_11 · mission_1798560228574_3 第二棒：lineage 回执读口网关接线 ——
收割回执作为第四路证据）**：

**事故（2026-12-29 晚，父会话真机四连：mission_1798555954543_11 / _15 / _19 / _22）**：四条交付都经
`stratix_delivery_merge` 正常收割（`outcome=merged` + `mergeCommit` 落 `delivery-merges-audit.jsonl`），
settle head 实测都在 master 祖先链上 —— 编组任务却永远停在待复核，父会话被迫逐条 `stratix_mission_complete`。
**断点在证据源，不在「没并回」**：R5 兜底证据门吃的是守门证据，守门证据来自服务侧**内存台账**
（`MissionDeliveryLineageLedger`，进程重启即失忆）+ 任务离开世界态后点名不出任何任务 ⇒ 守门回**空结论**
（`violations` / `skipped` / `onMaster` 全空）⇒ R5 判 `no-auditable-merge-evidence` ⇒ 永不自动关单。
R5 的「判不了 ≠ 判过」是对的 —— 缺的是**第二条持久的证据源**：收割回执本身（append-only 账本、
任务 id ↔ 合并提交、跨重启活着）。

**口径（判据变更落档：回执 = 账，双证 = 账 + 图可达）**：血统重评在 R5 兜底证据门落下时**追加**查一路
**收割回执**（`delivery-merges-audit.jsonl` 的 `merged` / `already_merged` 行）——

- **回执单独不算证据**：回执是「人写的账」，合并提交必须经复核探针（`getMissionMergeCommitProbe`，与
  supersede 放行道同一台、基线表同源）判「是基线祖先」才进 `mergeReceipts` 证据桶；不在基线上
  （本地并了没推上远端）/ 判不了 / 探针缺席 ⇒ 这条回执不算证据（fail closed）。
- **归属经台账拼装，不猜**：账本按任务 id 记、不带编组 id ⇒ 经任务→编组归属台账
  （`delivery-mission-bindings.jsonl`）归并；拼不出归属的回执不归任何编组（归错编组 = 替别的单作证）；
  绑在别的编组名下的回执不替这条编组作证。
- **一条经复核的回执都没有 ⇒ 维持 `no-auditable-merge-evidence`**，detail 如实写明是哪一态
  （读不到账 / 查了没有 / 探针缺席 / 回执在案但提交不在基线上）——「判不了 ≠ 判过」不破坏。
- **只追加一路证据源，不放宽任何门**：越线 / 判不了 / 已有守门证据的单原样返回（回执不救越线）；
  结算门、其它未过检查点门、血统检查点门照旧；放行仍走 `completeMission` 同一条相位机。
  本路是⑤内部兜底证据门之后的新分支（manager 的 ⑤′），不新增触发时机、不新增相位取值。
- **R5「内容级等价不得单独作为通过依据」不破坏**：回执不是内容级等价，且同样只作补充信号 ——
  锚定到图可达的合并提交上才够格进放行判据（与未并回清单 / failed 救援对同一本账同一把尺）。
- **读口由网关在读面登记（core 零 IO）**：`stratix_mission_status` 在血统惰性重评**之前**，板上有待复核
  候选 ⇒ 读两本账 → `indexDeliveryMergeReceiptsByMission` → `setMissionDeliveryMergeReceiptReader`
  登记同步读口；无候选不读盘（读路径不许变成 IO 热点）。账本 missing ⇒ 空集（查了没有）；
  读不到 / degraded / 没有 dataDir ⇒ null（读不到账）。读口缺席时判定与 R5 逐字一致。
- **留痕**：按回执放行的检查点写「守门零证据，按收割回执放行（delivery-merges-audit 台账 + 合并提交
  基线图可达双证）」+「任务 X 经 stratix_delivery_merge 并回（合并提交 Y，merged）」逐条点名
  （锚点是合并提交 ⇒ 事后 `git merge-base --is-ancestor <mergeCommit> <基线>` 可复算；docs 线并回
  逐条点名是哪条线，不冒充「在 master 上」）；读面回执 `lineage_reevaluation.detail` 带同一句放行依据
  （不必翻检查点才知道靠什么关的）。
- **落点**：判据 `src/core/mission/reevaluation.ts` 的 `decideMergeReceiptFallback`；拼装与登记处
  `src/core/mission/merge-receipts.ts`；接线 `src/stratix-gateway/mcp/tools/mission.ts` 的
  `installMergeReceiptReaderOnStatusRead`。测试钉：`src/core/mission/__tests__/mission-lineage-merge-receipts.test.ts`
  （判据表 + manager ⑤′）与 `src/stratix-gateway/mcp/__tests__/mission-lineage-merge-receipts.test.ts`
  （读面接线：临时 dataDir 两本账 + 真工具面 —— 读一次即关单 / 账本 missing / 提交不在基线图 / 归属拼不出 /
  degraded / 无候选不读盘）。

**R8 增补（@since task_1798573317412_3 · mission_1798494485314_30 实证：收编转正 —— reviewOverride 作为第五路证据，task-failed 连坐的墓碑受控转正）**：

**事故（2026-12-30，mission_1798494485314_30）**：交付 task_1798495653766_22（qwen 车道探针报告）因**环境性假红**
`verification_failed` 判死 ⇒ task-failed 连坐把编组打成 `cancelled`（唯一一条检查点：`取消（cancelled）：来源=task-failed；…任务=task_1798495653766_22`）。
父会话经 `stratix_delivery_merge` 的 review_override 假红裁决通道复核 diff 后并回 master（merge_commit `13c61a9f`，
`origin/master` `862d772f` 可达），`delivery-merges-audit.jsonl` 台账行带 `reviewOverride` 附加键。但
`appendMissionCheckpoint` 对终态拒写 ⇒ 收编证据连检查点都留不下；R3–R7 的血统重评只认 `awaiting_review`
⇒ **账本说收编、板上永远墓碑**（相位与账本打架，与 withdraw-confirm「先留痕后迁移」要根治的形状同病）。

**口径（判据变更落档：转正 = 复用两条既有边，不加相位词、不加相位机动作）**：

- **落点是既有终态 `done` + 检查点留痕**，不新增「收编终态标注」：`done` 的语义本就是「复核后落地」，而 review_override
  本身就是一次比 `stratix_mission_complete` 更强的显式复核（复核人 / 抽查范围 / 理由随台账行留痕）。
  新相位词 / 新字段要动 task-engine 词表与世界态 schema，所有读面都得学一个新词 —— 不做。
- **路径**：`cancelled →(revive) pending →(harvest-complete) done`。`revive` 是相位机早已给 cancelled 开的受控出口
  （「done 仍不可逆」「其余字段与原检查点保留」）；`harvest-complete` 是「交付已并回基线血统 ⇒ 直接关单」。
  「终态一个字不改」守的是**终态不回活态**与 **done 不可逆** —— 两条都不破；取消审计链原样保留（只追加不改写）。
- **为什么经过 pending**：终态拒追加检查点，收编证据只有在非终态窗口才写得上。次序铁律：**先 revive → 写检查点 →
  harvest-complete**；harvest-complete 被拒（父聚合门 / 竞态）⇒ 写「收编转正未能关单」留痕并回落 cancelled 墓碑，
  不留半截 pending（证据在案，门过了下一次读面再翻）。
- **收编证据 = 第五个证据桶**（判据 `src/core/mission/reevaluation.ts` 的 `decideAdoptionEvidence`）：账本行带
  `reviewOverride`（形状完整：复核人 / 抽查范围 / 理由 / 被强开的失败码）**且**合并提交经 `getMissionMergeCommitProbe`
  判图可达（与 R7 第四桶同一台探针、同一本账、同一条「账 + 图可达」双证纪律）。回执单独不算证据；
  半截留痕按「没有这个键」；探针缺席 / 提交不可达 ⇒ 不构成证据（fail closed）。
- **只翻 task-failed 连坐的墓碑，且证据必须覆盖取消审计链点名的那条触发任务**：人工放弃（mission-cancel）/ 叫停
  （mission-halt）是人的显式决定，读路径不替人翻案；名下**别的**任务被收编解释不了这座墓碑（与 harvestMission
  「唯一豁免 = 触发任务自身的失败检查点」同一形状）。读侧解析住 core（`parseMissionCancelAuditNote`，与写侧
  task-engine `missionCancelAuditNote` 逐字同构；任务段锚句尾，原因里的 `；` / `任务=` 不干扰）。
- **其它门一律照旧、一条不绕**：结算门（名下全部已结算）/ 人工评审待办 / 需求门守门（fail closed）/ 血统门
  （守门越线 ⇒ `still-off-master`，判不了 ⇒ `probe-unknown`，守门缺席 ⇒ 不判）/ 其它未过检查点（需求门 / 别的角色任务失败 /
  基础设施 / 零改动 / 转人工）/ 读路径冷却（与 R3 共用同一本节流账）。
- **R5「内容级等价不得单独作为通过依据」不破坏**：review_override 不是内容级等价，是父会话的显式裁决；且同样只作
  补充信号 —— 必须锚定到图可达的合并提交上才够格进放行判据。
- **读口**：`stratix_mission_status` 读面上，待复核候选与 cancelled 候选共用同一个同步回执读口（`installMergeReceiptReaderOnStatusRead`
  的候选口径扩到 cancelled；台账读口 `readDeliveryMergeLedger` 把 `reviewOverride` 附加键原样暴露）与同一份探针预算
  （一次看板最多 8 条）。读面对墓碑先做**零 IO 预滤**：名下账本里一条带 reviewOverride 的回执都没有的墓碑不进判定
  （core 对它必判 `no-adoption-evidence`；不预滤则列模式里同一批最新墓碑每次吃掉预算，更早的真收编墓碑永远轮不到）。回执 `lineage_reevaluation` 报结局码：`adopted-reinstated`（closed=true，相位已是 done）/
  `not-cancelled` / `not-task-failed-cancel` / `no-adoption-evidence`（detail 写明哪一态）/ 其它沿用既有码。
- **留痕**：转正那次的检查点写「收编转正（触发时机：…）：task-failed 连坐的墓碑经复核翻案 —— …（任务 X 经 review_override
  收编并回（合并提交 Y；复核人=…；抽查范围=…；理由=…；强开的失败码=verification_failed）），受控复活 cancelled → pending，
  随后按收割收尾关单（pending → done）」—— 锚点是合并提交，事后 `git merge-base --is-ancestor <mergeCommit> <基线>` 可复算。
- **落点**：判据 `src/core/mission/reevaluation.ts`（`parseMissionCancelAuditNote` / `decideAdoptionEvidence` / `describeAdoptionEvidence`）；
  回执形状 `src/core/mission/merge-receipts.ts`（`reviewOverride?` 可选键，归一化只在合格时带上）；接线
  `src/core/mission/manager.ts` 的 `reevaluateCancelledAdoption`；读面 `src/stratix-gateway/mcp/tools/mission.ts` 的
  `reevaluateCancelledAdoptionOnStatusRead`。测试钉：`src/core/mission/__tests__/mission-cancelled-adoption.test.ts`（判据表 + manager 八道门 +
  回落墓碑）与 `src/stratix-gateway/mcp/__tests__/mission-cancelled-adoption.test.ts`（真 dataDir 账本夹具：读口暴露键 / 读一次即转正 /
  提交不可达与人工放弃 fail closed）。
- **已知边界（如实记）**：任务离开世界态后、连坐之后才失败的兄弟任务没有检查点可查 —— 与 R7 同一条失忆边界，本单不扩。

## docs 线承接：target_repo=docs 的受理、归属与合并落点（task_1798418256307_41）

派单面 `target_repo` 的第三值 `docs`（词表单源 `src/core/dispatch/target-repo.ts`；派单脚本
`scripts/stratix-dispatch.py --target-repo docs` 与 MCP `stratix_task_assign` 的 `workspace.target_repo=docs`
同源）。与 world 线的差异别抹平：world = **另一份仓**（projectRegistry 直登的检出）；docs = **同仓分支线**。

- **受理面**（`src/stratix-gateway/mcp/tools/task.ts`）：`target_repo=docs` 且没给 `base_ref`（也没续 WIP）
  ⇒ 基点钉 `docs/product-atlas`（缺省 HEAD 是 master 系的，不钉就把文档单切在代码基线上）；显式
  `base_ref` / 续 WIP 基点都优先。派单脚本按自己的口径缺省发 `origin/docs/product-atlas`，基线漂移警告
  对 docs 线改对照本地 `docs/product-atlas`。
- **归属判据**（`src/stratix-gateway/service/repo-ownership.ts` 的 `validateOwnershipAgainstTarget`）是
  **否定式**：拆仓清单（`scripts/repo-split/manifest.json`）只列 `src/` 代码面、没有 docs 归属词 ⇒ 清单
  **列到**的路径（精确命中 / 前缀盖住，不分纯与混合）一条不受理、`invalid_arguments` 零副作用拒收（文案含
  仓归属与改派建议）；清单**之外**的文档面（`docs/**`、`reports/**` 等）放行；清单判不了 ⇒ fail-open 留痕
  （与 server / world 同宽）。world 线「混合前缀不判死」的宽口径**不**套给 docs 线（迁移期两仓都要承接的
  是代码，文档线不承接任何代码）。
- **worktree 物化**走既有 `task-workspace-lifecycle-node.ts` 的 `prepare`（零新代码）：派单根 = 主仓，
  `git worktree add -b stratix/task_<id> <dataDir>/task-workspaces/<id>/worktree <docs tip>`，租约
  `baseCommit` = docs tip（交付门禁 G2 的差量基点由此而来）。
- **合并落点**（`src/stratix-gateway/service/delivery-merge-node.ts`，`stratix_delivery_merge`）：识别靠 git
  事实 —— 信封 `base_commit`（交付分叉点）是 `origin/docs/product-atlas` 的祖先**且不是** `origin/master`
  的祖先 ⇒ docs 线交付，**绝不并回 master**。配了 docs 检出（env `STRATIX_DOCS_PATH`，缺省探主仓兄弟目录
  `stratix-docs`，解析在 `src/app/services/docs-line-path.ts`）且其 HEAD 在 `docs/product-atlas` 上 ⇒ 在
  该检出里跑同一套守卫 + no-ff 合并；没配 / 检出不在那条分支上 ⇒ 先问幂等（已在 docs 血统 ⇒
  `already_merged`），真未并回才 `failed`，死因写明 `STRATIX_DOCS_PATH` 与人工并回指引。识别探针判不了 ⇒
  按普通交付落回既有路径（不猜、不误路由）。
- **已知边界（如实）**：续 WIP（`continue_from_task_id`）× `target_repo` 的互斥此前就未在代码里强制
  （schema 文案说不能同给；world 线同样），本单未加门以免改既有行为 —— docs + 续 WIP 时续接基点优先。
- **验证落点**：派单脚本 `--target-repo` 的 unittest 真身在 `scripts/tests/test_stratix_dispatch_target_repo.py`，
  合同验收命令 `python3 -m unittest discover -s scripts/__tests__ -p 'test_stratix_dispatch*'` 经
  `scripts/__tests__/test_stratix_dispatch_target_repo.py`（`load_tests` 桥，不复制用例）收集它。

## rebase 重写链的证据覆盖回写（mission_1798120739837_122）

**事故（2026-12-24 两案：mission_97 / mission_34 R4）**：父会话收割的常规流程是
「worker 分支先 rebase 到最新 master，再 `stratix_delivery_merge` 并回」——
并回 master 的是 **rebase 后的重写链**（台账记的 settle commit `657b3259` → 实际并入的末端
`036391ba`；`037affc2` → `1cfcb930`），而**血统证据台账记下的仍是 rebase 前那条 commit**
⇒ 关单探针 `git merge-base --is-ancestor <settle commit> origin/master` 判「不在 master 血统」⇒
`stratix_mission_complete` 必拒 ⇒ 父会话被迫 `git merge -s ours` 手工补谱（`4a7e69bc` / `a2041445`）。

**口径（覆盖回写，不是「首次记入」）**：证据**不是**一记了就不动 —— `stratix_delivery_merge`
并回成功（`outcome=merged`）那一刻，把该任务的那条证据按**实际并入基线的末端提交**
（rebase 后的新 sha）**覆盖回写**；并回前记的那条旧 commit 只作历史留痕，不再参与判定。
落点：写侧 `src/app/services/task-service.ts` 的 `MissionDeliveryLineageLedger.overwriteHeadCommit`
（覆盖同一 `(missionId, taskId)` 的那条证据，改动清单与 `allowEmptyDelivery` 原样保留），
触发侧 `src/stratix-gateway/mcp/tools/orchestration.ts` 的 `serializedMerge`（并回成功后调一次）。

- **只认「并回成功」这一个事实**：`already_merged` / `dirty_tree` / `failed` 一律不动台账 ——
  没有并回成功就没有可回写的落点，守门不被放松（真未收割的交付照样拒关）；
- **不新增结构**：覆盖只改同一条证据的 `headCommit`，有界淘汰（64 编组 × 64 任务）与淘汰序逐字不变；
- **回写失败只告警**：git 动作不可回退，绝不因回写失败把并回判成失败；
- **跨重启落盘台账不动**：`mission-settlements.jsonl`（只追加）本就不记交付 commit，本单不碰它；
- **reconcile 重建路径没有第二处记账点**：交付血统证据只在角色任务结算时记入服务侧内存台账
  （进程重启即失忆 ⇒ 那次关单**不判**，不误杀），故覆盖回写只有一处触发点。

## 纯报告豁免交付的并回重 settle（m30-R2 · task_1797884477841_3）

**问题**：上一节的血统重评救不了**纯报告豁免交付**的编组任务 —— 豁免交付 settle（收尾）时
`evaluateMissionDeliveryLineage` 的 verdict 是 `ok=true`（豁免）且 `skipped` 非空（逐条写明豁免理由），
core 只落一条「交付血统未判：」检查点（不挡相位、也不带血统检查点标记）⇒ 重评路的
② 血统门（要求「**有**血统检查点」）判 `no-lineage-checkpoint` 直返 —— 豁免单永远走不进自动关单，
只能人工 `stratix_mission_complete`。豁免交付的 settle 时机因此与代码型交付不对齐。

**口径**：待复核态的编组任务，名下交付**全部**满足「已并回基线血统」时受控关单
（`awaiting_review → done`）。判据分两路，与 core 守门同一份源头：

- **纯报告豁免交付**（`isReportOnlyDelivery`：改动全在 `reports/` 下，或**空改动集**）
  按「已并回」判 —— 设计事实：报告分支从不合并进基线，等一次不会发生的合并等于永远不关单；
- **代码型交付**问血统探针（`host.deliveryLineage`）：`true` 才算已并回；`false`（未并回）/
  `null`（判不了）⇒ 整单不动（不猜、不误关）。

**门序**（逐单，任一条不满足 ⇒ 相位一个字不动）：

1. 相位门：只评 `awaiting_review`（其它相位与既有重评同一口径）；
2. 结算门：名下**全部角色任务已结算**（`findUnsettledMissionTasks`，与既有重评 R4 同一判据单源）；
3. 证据门：名下至少一条带交付 commit 的已结算交付（全是无信封的空壳 ⇒ 判不了，不凭空关单）；
4. 血统门：名下已结算交付**逐条**判「已并回」（豁免判 / 探针判）—— 有一条判不了或未并回 ⇒ 整单不动。

**受控推进 = 同一条相位机**：先 `mission.checkpoint` 留痕（写明触发时机、豁免判据、
任务 id ↔ commit 证据；行首**不用**任何血统检查点标记，避免被既有重评路误认），
再 `mission.complete` —— 与 `stratix_mission_complete` 同一条命令通路，
core 相位机与需求门 / 血统守门在 runtime 再跑一遍；门没过 ⇒ core 拒（落 Notice，不静默），
相位原样不动。回读核对相位真的变成 `done` 才算关上（如实，不假装）。

**触发时机（两处，互补不重叠）**：

- `stratix_delivery_merge` **并回成功**（merged / already_merged，回执落定）之后：
  按交付的 missionId 精确触发该单（零放大）。合并是一对一动作 —— 这一评必是「该评的单」；
- `stratix_mission_status` 读面（读快照之前、与既有血统惰性重评同一位置）：
  兜住「父会话手工合并 / 信封并回早已完成但单还挂着」的形态。条数上限 8（按创建时间倒序），
  与既有重评同一读路径纪律。

**与上一节「为何不挂 merge 回调」的回应**：既有**代码型**重评留在读路径是对的 ——
探针基线是 `origin/master`，本地合并那一刻结论没翻；而**豁免**重评的判据是「信封改动集 +
交付 commit 在**本地**基线血统上」，不依赖远端翻绿 ⇒ 回调那一刻就是该关单的时点。两路并存不矛盾。

**缺端口行为**：宿主没挂 `taskResults`（信封读口）或 `deliveryLineage`（探针）⇒ 整路缺席，
行为与此前逐字不变（stdio 等没有工作区通路的宿主不受影响）。

**不做什么**：不改「关单只认 core 相位机」的语义（自动推进走的是 `mission.complete` 命令，
不是新的写口）；不放宽任何门禁；探针判不了不猜不关；untracked 文件不进豁免判据
（与 core 守门同宽 —— 判据只吃信封的 `changes.files`）。

## 跨仓交付外部归宿关单道（mission_1798093192502_34 · R4）

**事故（实证三例）**：跨仓收割型交付的**实物**落进了**外部仓**（stratix-sprites），
交付分支含凭据副本依法**不并回**本仓 master ⇒ 交付血统门恒判「不在 master 血统上」⇒
编组任务永远关不了单（真机：`stratix_mission_complete` 仍 `illegal_transition`；
task_1798089642906_4 / task_1798089679555_6 / task_1798094472830_10 三例）。
既有豁免道只有「纯报告交付」（见上一节）—— 跨仓外部归宿**没有出口**（修前：本仓 src 内零处引用废弃台账）。

**口径：双证才给出口**（不是新门，是血统门上的一个**出口**）——
一条交付不在本仓 master 血统上时，只有下面**两个证据齐备**才判「它落在别处、已收割」：

1. **废弃台账标记**（gateway 侧）—— 这条交付已被**宣告作废**（`stratix_task_discard_delivery`，
   落 `<dataDir>/delivery-discards.json` + 一行审计）。why 要它：「明知作废」与「不明不白丢了」不是一回事 ——
   宣告作废说明父会话知道这份交付的去向（实物已进外部仓、交付分支不并回是设计事实）。
2. **外部归宿检查点**（编组任务上）—— 一条检查点，点名「任务号 + 外部仓 + 外部提交」，
   格式**逐字**为 `外部归宿：task=<任务号> repo=<外部仓> commit=<外部仓提交>`。
   why 要**提交号**：只有仓名没有提交 = 「听说收割过」，不可审计；带提交（外部仓里可复算的锚点）才够格放行。

**why 是「双证」不是单证**：任一单独成立都不足以放行 ——
只有废弃标记 = 知道作废但**说不出**实物落在哪（可能在别的仓、可能压根没落）；
只有归宿检查点 = 说得清落点但**没人宣告**这份交付作废（可能只是还没并回 ⇒ 那该走并回道，不该走这条道）。
两证齐备 = 「实物在外部仓的某个提交上，且交付分支已宣告作废」⇒ 这条交付的归宿是**明确的**。

**core 血统门采信路径**（判据只有一份：三处读口 + 一处装配）：

- **血统门**（`src/core/mission/lineage.ts`）：`evaluateMissionDeliveryLineage` 多一个外部归宿读口入参
  （缺省问模块级登记处）⇒ 读口给出落点，这条交付**不算越线**，落点进 verdict 的 `onExternalHome`；
  没有落点 ⇒ **照旧判越线**（真未收割的交付照样拒关）。
- **外部归宿读口**（`src/core/mission/settlement.ts`）：core 零 IO 不变 —— 本文件只定义**类型 + 登记处 + 纯装配**：
  `setMissionExternalHomeReader` / `getMissionExternalHomeReader`（模块级登记处，与守门登记处同一款理由）、
  `readExternalHomeSafe`（读口抛错按「没有外部归宿」处理 = fail closed）、
  `parseMissionExternalHomeCheckpoint`（严格格式解析，认不出就不认）、
  `createMissionExternalHomeReader`（**纯装配**：把两个 IO 口拼成读口 —— 废弃台账任务号集合 + world 态编组任务）。
- **血统重评**（`src/core/mission/reevaluation.ts`）：`decideLineageProbeOutcome` 带 `externalHomes`；
  `describeExternalHomeEvidence` 出审计串（任务 id ↔ 外部仓 ↔ 外部提交）。
- **关单留痕**（`src/core/mission/manager.ts`）：关单那一刻把外部归宿落点写进检查点
  （**终态拒追加检查点 ⇒ 写在关单之前**）⇒ 事后可在外部仓里 `git show <commit>` 复算那笔实物。
- **豁免道同源**（`src/stratix-gateway/mcp/tools/mission-exempt-settle.ts`）：纯报告豁免的并回重 settle
  也认这条出口（同一判据，不另立一份）。
- **服务侧装配**（`src/stratix-gateway/service/task-execution.ts`）：登记处接上
  `createMissionExternalHomeReader({ readDiscardedTaskIds: …, listMissions: … })`；
  废弃台账读口是 `readDeliveryDiscardsSync`（`src/stratix-gateway/mcp/tools/governance.ts`，
  与异步版**同一份解析器** `parseDeliveryDiscardsLedger` ⇒ 两面不会漂）。
  why 要同步版：血统门是**同步**命令（关单那一刻），读口不能 await。

**不放宽既有门的反例**（本节明确不做什么）：

- **无证据照拒**：只有废弃标记、没有外部归宿检查点 ⇒ 读口不给出口 ⇒ 照旧判越线、照旧拒关
  （真未收割的交付不许借这条道过门）；
- **格式不对照拒**：检查点不是 `外部归宿：task=… repo=… commit=…` 的逐字格式（或提交号不是 7..40 位十六进制）
  ⇒ 解析不出来 ⇒ 不给出口（宁可认不出，也不猜一个落点记进审计）；
- **需求门不绕过**：这条道**只开血统门** —— 需求门没过照样拒关；
- **读口炸了不放行**：读口抛错按「没有外部归宿」处理（fail closed）——
  绝不因为读口故障就凭空放行一次越线交付；
- **既有豁免与既有血统逐字不变**：纯报告交付照旧豁免；普通越线交付照旧拒。

**真机关单流程**（父会话三步，顺序不可换）：

1. **宣告作废**：`stratix_task_discard_delivery`（task_id + reason；行使身份须是本项目活跃 driver）——
   这条交付在外部仓收割、不并回本仓 master，宣告作废（「明知作废」）。
   判据：交付**尚未并回**基线（已并回的没有可废弃的东西，工具会拒）。
2. **写外部归宿检查点**：`stratix_mission_checkpoint`（mission_id + note），note 逐字为
   `外部归宿：task=<任务号> repo=<外部仓> commit=<外部仓提交>`
   （**写侧与读侧共用同一份格式**：改了文案读侧就认成别的检查点 ⇒ 与血统检查点标记表同款纪律；
   终态（done / cancelled）拒追加 ⇒ 必须在关单**之前**写）。
3. **关单**：`stratix_mission_complete` —— 血统门在关单那一刻读双证 ⇒ 放行；
   关单留痕写进「外部归宿留痕：…」（带外部仓 + 外部提交）。

**why 顺序不可换**：①⇒② 反了（检查点先写、废弃后标）只是短暂不满足双证；
②⇒③ 反了则**检查点写不进去**（终态拒追加）⇒ 落点永久丢失、关单仍被拒。

**不做什么**：不改「关单只认 core 相位机」的语义；不放宽需求门 / 人工评审门；不新增相位；
不改既有血统判据（三态语义一字未动）；不把外部归宿当成「并回 master」（两者语义互斥，审计要能一眼分清）。

**判据与落点（file:line 为准）**：

- 判据（纯语义，零 IO）：`src/core/mission/settlement.ts` ——
  `MissionExternalHomeEvidence`:113、`setMissionExternalHomeReader`:143、`getMissionExternalHomeReader`:148、
  `readExternalHomeSafe`:160、`isCommitLike`:177、`MISSION_EXTERNAL_HOME_CHECKPOINT_PREFIX`:189、
  `parseMissionExternalHomeCheckpoint`:213、`createMissionExternalHomeReader`:231。
- 血统门：`src/core/mission/lineage.ts` —— `evaluateMissionDeliveryLineage`:172（读口入参 + `onExternalHome` 判定）。
- 重评与留痕：`src/core/mission/reevaluation.ts` —— `decideLineageProbeOutcome`:177、
  `describeExternalHomeEvidence`:242；`src/core/mission/manager.ts` —— `noteExternalHomeOnClose`:1193（关单前留痕）。
- 豁免道：`src/stratix-gateway/mcp/tools/mission-exempt-settle.ts` —— 外部归宿读口:136 / 151。
- 服务侧：`src/stratix-gateway/service/task-execution.ts` —— 登记处装配:643；
  `src/stratix-gateway/mcp/tools/governance.ts` —— `readDeliveryDiscardsSync`:2206。
- 用例：`src/core/mission/__tests__/mission-external-home.test.ts`（六条：合法放行 / 无证据照拒 /
  需求门不绕过 / 重评自动关单 / 既有血统回归 / 读口判据）。

**已知缺口（如实记，不粉饰）**：本节只落**文档**；`docs/UBIQUITOUS-LANGUAGE.md` 里**还没有**「外部归宿」词条
（该文件不在本单写范围 ⇒ 不在本单补；补词条 = 改统一语言表，须另行派单）。
本节内自洽定义三个词（外部归宿 / 废弃台账 / 外部归宿检查点），
与 UBL 既有词条（编组任务 / 交付 / 血统 / 检查点 / 读口）不冲突。

## pending 编组任务不可被挂 mission_id 角色（mission_1796755167290_8，口径 B）

**事故**（2026-12-09 02:38，专用实例 master 1363a9c3）：`mission_1796739446230_10` 未先
`stratix_mission_confirm` 就被挂了带 `mission_id` 的收尾任务 `task_1796754678899_10`；
该任务 completed 后 `stratix_mission_status` 仍 `phase=pending`（task_totals completed=1）。
同批先确认过的两条都自动进了待复核。结果：板上停在 pending，要人工 confirm 再人工 complete 才关单。

**口径落定：B（校验前移、零副作用拒收）**。判 B 不判 A 的依据：

- 相位机唯一出处 `applyMissionAction`（`packages/task-engine/src/mission-machine.ts`）的迁移规则
  **不新增不删除**是本库的契约纪律；口径 A（pending 的编组任务在挂任务 completed 时有确定去向）
  必须给相位机新增 `pending → done` 或 `pending → awaiting_review` 的迁移边 —— 两者都越契约；
- 本文件的既有口径（§两条路径）只对 **running** 的编组任务生效：
  自动收尾的落点是「最后一条挂 `mission_id` 的角色任务 completed ⇒ `awaiting_review`」，
  而 `settle` 动作只从 running 出发 —— 未确认（pending）的编组任务**不在**这条路径的输入域里；
  给它补去向属于新语义，不是既有 settle 语义的延伸；
- 口径 B 零副作用：`stratix_task_assign` 带未确认的 mission_id 时**受理前**直接拒收
  （`illegal_transition`，details 带 `reason=mission_pending_not_confirmed`）——
  编组任务仍 pending、没有任何任务被建出来、一次 CLI 都不起。

**接线**：闸门在 `stratix_task_assign` 的受理前守门段（`src/stratix-gateway/mcp/tools/task.ts`），
判据只有一份 —— `missionBlocksTaskMount`（`packages/task-engine/src/mission-machine.ts`，纯函数，
只拦 `pending`；`awaiting_review` 的挂载是返修回路，`draft` 可先挂单再给名单，都不拦）。

**合法次序**：先 `stratix_mission_confirm`（accept ⇒ 接单即开工，pending → confirmed → running），
再挂 `mission_id` 派单；此后才适用本文件的收尾口径。

## 逃生门

`allow_off_master` 是**显式**的强关口（不是默认值）：带它关单 ⇒ 强制关单，但**审计留痕**
（编组任务上追加一条检查点 + 一条 warn 通知，都写明「按 allow_off_master 放行」与越线清单）。

- core 程序化入口：`manager.completeMission(missionId, { allowOffMaster: true })`；
- ⚠️ **MCP 面暂未开这个参数**：`stratix_mission_complete` 的入参只有 `mission_id`
  （工具与 `src/core/runtime.ts` 的命令转译都不在本单写范围内）。
  也就是说，今天的逃生门只有**程序化**入口；MCP 侧要强关只能先合并交付再关单。
  开这个参数需要动 `src/stratix-gateway/mcp/tools/mission.ts`（加 `allow_off_master` 布尔参数）
  与 `src/core/runtime.ts`（把命令里的该字段透传给 `completeMission`）—— 属合同外文件，需另立一单。

## 续 WIP 派单预检（task_1797257833770_50）

**事故**（2026-12-13/14，task_1797254457001_38 等）：task_1797251350173_34 的保留
worktree 压着 36 个未提交文件（base 同 737c8d2b）；随后同 base 派新单，派单 prompt
引导 worker 把 WIP patch 导入自己的 worktree ⇒ 42 个改动里 4 个落在派单合同
allowedPaths 之外（reports/sac/…、src/stratix-database/StratixDatabase.ts、
gateway 测试件、task.ts 本身），交付在 G2 被判 write_scope_violation ⇒ 任务注定
failed。此前另一单（task_1797248631889_28）跨目录改文件没报全，缺的恰是合同外文件
—— 同族根因：**同 base 既有 WIP 从未被派单闸看见**。

**为什么闸只能装在派单（assign）时刻**：新托管 worktree 永远从 baseCommit **干净建出**，
受理那一刻任务自身零改动；此刻唯一结构化抓手就是「同一 baseCommit 上已压着的改动」——
登记处里 baseCommit 相同、目录还在的既有 worktree（active / retained 都算）的未提交
diff，加上同名分支视角下已提交未合并的 WIP commit。

**规则**：派单受理时探针枚举同 base 触点（只读：`git diff --name-only`、
`git ls-files --others`、`git rev-parse`，零写入零引用变更），与本次 allowedPaths 逐文件
比对（**与 G2 同一把尺子**：`@stratix-rts/task-engine` 的 `auditTaskWriteScope`）。差集非空 ⇒
invalid_arguments **零副作用拒收**（不建单、不建工作区、不占角色、不起 CLI），
details 逐文件点名越界触点。判据落在 `src/stratix-gateway/mcp/tools/task.ts` 的受理前
守门段（容量守门之后、分支前置校验之前）；生产探针在
`src/stratix-gateway/service/wip-touched-files.ts`，经组合根挂到两份 MCP 端点
（公共 / 副驾同一把尺子）。

**`allowForeign`（别名 `allow_foreign`）的语义**：显式 true **只豁免本预检** —— 放行单
照派，console.warn 警示留痕，回执 `wipPreflight` 记 `allowed_foreign` + 越界清单。
**它不豁免 G2/R2**：交付时仍按同一份合同逐文件判越界（越界文件照样
write_scope_violation）—— 允许写入 ≠ 允许交付；这与 §逃生门 `allow_off_master`
的口径一致（显式强关口 + 审计留痕，不放宽下游裁决）。双别名同给必须一致，否则拒收。

**证据输出**：预检说话时（放行且触点非空）回执挂 `wipPreflight`：
`status`（covered / allowed_foreign）、`touchedCount`、`foreign`（越界清单），
`untrackedCount` 如实带出。探针缺席 / 判不了（基点不可达、git 不在）/ 无 WIP /
触点全在合同内 ⇒ 回执**不带** `wipPreflight` 键 —— 行为与形状逐字不变。

**fail-open**：探不出来（基点解析不出 commit、git 不可用、登记处读不到）⇒ 放行，
后果由交付门禁 G2 兜住 —— 与分支前置校验同一纪律：受理前闸不把派单链打死。

**已知边界**：
- **纯 patch 导入不可见**：worker 把 WIP 以 patch 文件形式带进自己 worktree（不经
  登记处 worktree、不落同名分支）时，探针枚举不到 —— 本闸挡不住该形态，如实承认；
  兜底仍是 G2 的事后审计（任务 failed，损失是「废单跑完才失败」，不是「越界悄悄落库」）。
- **裁决域 = 已跟踪改动**：G2 的写范围裁决域是已跟踪文件（untracked 走豁免登记），
  探针把 untracked **只枚举不裁决**（`untrackedCount` 留痕）—— 把它们算进 foreign 会
  误杀合法交付形态。
- 触点清单封顶 500（超出截断，`truncated=true`，差集结论仍有效）；
  探针的 git 调用 10s 超时，与分支探针同值。

## 派单合同一致性预检（task_1797528857056_6）

**事故**（2026-12-18 01:18，task_1797527722434_1 · mission_1797527718292_1）：那一次
assign 把验收命令钉成

    npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent

而同一次 assign 的 allowedPaths 只有 `src/app/services`、`src/app/__tests__`、
`src/hud/lib`、`src/hud/__tests__`、`src/hud/panels`、`reports/weak-model` ——
**不含 `src/stratix-gateway/**`**。那条套件编译失败需要改
`team-previews.test.ts`，worker 无权写 ⇒ 任务注定 failed（白烧 10 分钟），
还把编组 mission_1797527718292_1 连坐打成 cancelled。

**规则**：验收命令里 jest（含 `npx jest`）的**位置参数**（不以 `-` 开头的参数）
= 被验证命令显式引用的仓内相对路径；`typecheck` / `npm run` 这类不带路径的命令
**不算引用**。引用路径做 posix 归一（去 `./` 前缀、折叠重复斜杠、去尾斜杠），
允许是文件或目录。每条引用路径必须落在至少一个 allowedPaths 条目之内
（**路径段前缀包含或精确相等** —— 与写范围门禁同一把尺 `isPathPrefix`，
尾缀 glob `dir/**` 折叠口径一致）。越界 ⇒ invalid_arguments **零副作用拒收**
（不建单、不建工作区、不占角色、不起 CLI），message 与 details 逐条点名越界路径与
命不中的 allowedPaths。

**判据落点**：`src/stratix-gateway/mcp/tools/contract-consistency.ts`（纯判定、
零 IO）；派单受理前守门段（`src/stratix-gateway/mcp/tools/task.ts`，
排在**基线预检之前** —— 基线预检要建临时 worktree 真跑命令，每条 60 秒上限，
注定失败的合同先在这里拒掉，不浪费基线实跑）。脚本层同名判定与文案**逐字同源**
（`scripts/stratix-dispatch.py`），本地预检挂在 discover / driver_claim **之前**
（零 MCP 调用即拒，报错写明越界路径）。

**`allowContractMismatch`（脚本旗标 `--allow-contract-mismatch`）的语义**：
显式 true **只豁免本预检** —— 放行单照派，但**必须留痕**：console.warn 警示、
审计台账 `<dataDir>/contract-mismatch-audit.jsonl` 追加一行（谁 `actor` / 何时 `at` /
哪些越界路径 `paths` / 命中的验收命令 / 当时的 allowedPaths）、回执挂
`contract_mismatch_exemption` 键（`status=allowed_contract_mismatch` + 同一份清单）。
**它不豁免 G2**：交付时仍按同一份合同逐文件判越界（越界文件照样
write_scope_violation）—— 允许写入 ≠ 允许交付；这与 §逃生门 `allow_off_master`
与 §续 WIP 派单预检 `allowForeign` 的口径一致（显式强关口 + 审计留痕，
不放宽下游裁决）。**不做「警告但放行」的半吊子：要么拒，要么留痕放行。**

**与相邻预检的分工**（互补，不重写）：`verification-output-scope.ts` 管的是验收命令
**自己往哪儿写**（输出副作用）；本预检管的是验收命令**要读哪个文件**（输入引用）。
两者共用同一把覆盖尺（`isPathPrefix`）。

**已知边界**：
- **只认 jest**：命令里没有 `jest` 这个可执行名（`npm test` / `npm run test` /
  自定义 runner 脚本）⇒ 本预检**不说话**（识别不出 ⇒ 放行）。这不是漏网，
  是判据边界 —— 本预检只对**可证的**命令文本作判定，不猜。
- **旗标值不算引用**：`--config jest.config.js` 里的 `jest.config.js` 是配置路径，
  不是被验证的文件（取值型旗标表在 `contract-consistency.ts`）—— 不跳过它就会把
  配置路径当成引用，合同里没列它就被拒（冤杀）。
- **路径段前缀比**：`src/app` 压住 `src/app/x` 但**不**压住 `src/application/x`。
- 判不出仓内相对路径形态的 token（绝对路径、`~`、`$`、glob、含 `..` 的）一律不提取。
- **两层的生效写范围差一组**：MCP 层派单时还会并进「组合根接线缺省写域」
  （`src/core/dispatch/delivery-contract.ts` 的 `DEFAULT_WIRING_SCOPE_PATHS`，九个
  组合根接线**文件**），脚本层的本地预检没有这份清单（Python 侧没有同一份派生）
  ⇒ 脚本层可能比 MCP 层**多拒一次**（引用到那九个文件之一时）。这九个条目都是
  实现文件（不是测试文件），jest 命令引用它们的形态极罕见；真撞上了，按拒收提示
  把它补进 `--allowed-path` 即可（MCP 侧本来也允许写它）。MCP 层是权威兜底。

## 合同派生写范围：import 贯通面派生（task_1798164140171_10）

**事故**（_82 R1 实证）：那一条任务的派单合同 allowedPaths 是人肉枚举出来的，
worker 实际必改的面比合同多一块 —— **import 贯通面**：worker 改了合同内的 A
（签名 / 类型 / 导出面动了），A `import` 的 B（合同外）**必须跟着改**，否则编译不过。
B 不在合同里 ⇒ 交付审计（G2）判 `write_scope_violation` ⇒ 好交付被判死，
worker 那一轮的活儿全白烧（编组侧还可能连坐 cancelled）。

**为什么不能靠补合同解决**：「改了谁就必须改谁」这张表**枚举不出来** ——
它取决于 worker 这一轮实际改了哪些文件、以及它们之间的 import 关系，
派单那一刻不存在这张表（派单方只能看到需求文本与自己心里的落点清单）。
已有的两条补法各管一段、都不够：
- **派单面**的合同一致性预检（见上节）管的是派单那一刻能反推出的强制触点；
- **worker 侧**的合同修订回路（§worker 侧合同修订回路）管的是干活时才发现的缺口，
  但它要**人工逐条裁决**（父会话一句一问、一轮一问）。

**规则（派生四步 + 一道加固，逐条可审计）**：

| 条 | 规则 | 为什么 |
|---|---|---|
| ① 种子 | 改动集 ∩ 人工白名单（且不在禁止清单内）的文件 | 只有合同内的改动才有资格引出别的路径 |
| ② 贯通 | 沿 import 边（改动集内部的「A import B」）从种子广度优先，可传递 | 「改了谁就必须改谁」是传递关系 |
| ③ 禁止清单压制优先 | `forbiddenPaths` 盖住的路径一条都不派生 | 补进去会让合同自相矛盾；红线不动 |
| ④ 只开改动集内的面 | 派生路径必须是 worker 真改过的文件 | 不凭空开面 |
| ⑤ **加固：基点已存在** | 派生目标必须在**派单基点**就存在于仓里（读基点文件树核对） | worker 凭空造出来的新文件**不派生** —— 否则「自己写一条 import」就能把新文件塞进交付；基点文件树读不出来 ⇒ 一条都不派生（判不出 ≠ 判没了：放行是往外开面，判不出就不能开） |

**判据落点**：纯判定面 `src/app/services/task-derived-scope.ts`（派生规则 +
import 说明符解析 + 生效写范围合并；零 fs / 零子进程）；
node 实现 `src/app/services/task-derived-scope-node.ts`（读改动集内的 import 图 +
台账落盘）；接线两处 —— G2 交付审计（`task-delivery-node.ts`）与收尾暂存范围 /
写域外交接单列（`task-workspace-lifecycle-node.ts`）。
**收尾那一处不是重复劳动**：派生出来的贯通面文件若不进 WIP 提交，
它压根不在交付里（父会话收割时看不到 worker 的改动）—— 派生态必须**既放行又入册**。

**留痕（派生放行必须可审计）**：
- 交付审计 JSON 的 `derivedScope` 键（仅在确有派生放行时出现 —— 形状不变纪律）：
  每条含 `path`（派生放行哪条）/ `importedBy`（哪个改动文件引出）/ `specifier`
  （那条 import 说明符原文）/ `chain`（依据链）；
- 台账 `<dataDir>/task-artifacts/<taskId>/derived-scope.jsonl`（append-only）：历次
  派生放行的流水，与 `path-authorizations.jsonl`（人工补授权）同目录、同族语义 ——
  「谁在什么时候因为哪条依据放行了哪条路径」。

**边界**：
- **只补白名单**：`auditTaskWriteScope`（G2 裁决函数）一字不改，
  `forbiddenPaths` 判定与失败码词表逐字不动；与 import 图无关的真越界路径**照旧拒收**；
- **判不出 ≠ 判没了**：读盘失败 / 改动集过大（扫读被截断）⇒ 按「无派生」继续，
  门禁照旧判（派生是白名单的补充，不是放行口）；截断事实记进 `derivedScope.truncated`；
- **派单受理面不变**：合同一致性预检、续 WIP 派单预检（碰撞检测语义）、
  worker 侧合同修订回路逐字不变 —— 派生是**事后**那一层（交付审计 + 收尾暂存）；
- **零工具面变化**：不新增工具、不新增错误码、不改入参。

## 交付门禁的基线漂移复核（task_1797688376238_38）

**事故**（2026-12-19 晚班，task_1797678972802_5 / mission_1797670114688_1）：
那一条任务跑了 46 分钟，期间 master 前进（修掉了 `spike-scene.ts(22) TS2578`）；
交付门禁（G2）仍按**旧基线**跑 `typecheck:tests` ⇒ 撞上 master 已修的红线 ⇒
`failed(verification_failed)` ⇒ 编组 mission 连坐 cancelled。worker 的改动
（cli-transport 4 文件 + 232 行测试）与那个文件**零交集**（typecheck 主面 0 错）——
**健康交付被误判为失败**。产品缺口：交付验证不感知基线漂移。

**规则（只加这一条路径，不改门禁严格度）**：交付门禁红了、且集成分支**领先本单登记
基点**时，自动做一次「并上集成分支重跑门禁」的复核：

- **触发**：门禁红在**验证类**失败（`verification_failed`）。写范围越界 / 体积超限 /
  证据缺失与基线漂移无关 ⇒ 不触发（既有判定逐字不动）。
- **复核怎么跑**（真跑，不是推断）：在系统临时目录建一条临时 worktree（`--detach`
  在交付头上），把交付工作区**未提交**的现场搬过去（tracked 走 patch、untracked 走复制），
  `git merge` 并上集成分支，再把**验收命令集**（合同命令 + 类型耦合扫）**重跑一遍**。
  现场不搬就不是同一个现场 ⇒ 结论不可比。
- **并基线复跑通过** ⇒ 本单**不判 failed**（`status=passed`、`failureCode=null`），
  落分类码 **`base_stale_resolved`**，附 `baseCommit` / 集成分支头 / 漂移提交清单证据
  （审计的 `baseStale` 键 + 任务回执里的一行说明）。
- **并基线复跑仍红** ⇒ 维持 failed（失败码仍是 `verification_failed`，**词表不动**），
  但失败原因要**能区分**「基线漂移已排除」（分类码 `base_stale_excluded`）——
  「不是漂移的锅」与「就是漂移的锅」派生的返修方向完全不同（前者查本单改动，后者查并基线）。
- **判不了**（并基线合不上 / 现场搬不过去 / 建不出复核工作区）⇒ **不下结论**，
  维持原判定（分类码 `base_stale_unavailable`）。判不了 ≠ 判没了。

**证据**：审计（`<dataDir>/task-artifacts/<taskId>/delivery.json`）的 `baseStale` 键：
`code` / `baseCommit` / `masterRef` / `masterHead` / `driftedCommits`（+ 总数与截断标记）/
`mergedHead` / `recheck`（逐条命令的退出码与时长）。复核**没发生**时该键**不出现**
（形状不变纪律，空则不写）。

**判据落点**：`src/app/services/task-delivery-base-stale.ts`（复核本体）+
`src/app/services/task-delivery-node.ts`（G2 门禁里的接线）。与 §逃生门
`allow_off_master`、§续 WIP 派单预检 `allowForeign` 同一纪律：**显式关口 + 审计留痕，
不放宽下游裁决** —— 复核只决定「红是不是基线漂移造成的」，写范围审计、合同命令、
类型耦合扫的判定口径**逐字不动**。

**已知边界**：

- **只重跑验证命令，不重跑写范围审计**：并基线后的差量含集成分支自己的历史增量，
  拿它判越界必误伤 ⇒ 写范围判定仍在交付工作区里按原口径做。
- **内置空白检查（`git diff --check`）不参与复核**：它只看本单自己的差量，与漂移无关；
  并基线后重跑反而会把集成分支自己的提交算进来。
- **复核比首跑更严，不更松**：合同命令在旧基线上红 ⇒ 类型耦合扫在交付工作区里压根
  没跑过（门禁的追加条件是「前置全绿」）⇒ 复核带上它，否则「复核通过」等于免掉了一次
  类型耦合检查（那是放宽，不是复核）。
- **集成分支引用只认 `origin/master` 与 `master` 两条**：都没有 ⇒ 不复核；两条都在时取
  **就新**的那条（本地 master 常比 origin/master 新 —— 本地合并不 push ⇒ 追踪引用陈旧）。
- **登记基点必须在集成分支血统上**（`merge-base --is-ancestor`）：基点被 rebase 掉 /
  master 被强推过的形态判不了 ⇒ 不复核（保守：判不了 ≠ 判没了）。
- **验尸门禁不做复核**：验尸是**旁路**（不改任务终态），不判死活 ⇒ 不必再花一遍门禁的
  墙钟（复核要建临时 worktree 再跑一遍全套命令）。
- **复核的墙钟与首跑同量级**（每条命令同一份 timeout；首跑红时同环境复跑一次）——
  门禁红且集成分支领先基点时，本单交付要多花一遍门禁的墙钟。

**快照基点链上溯**（task_1797871583165_73 · t22/t62 两连实证）：登记基点是快照/WIP 提交
（不在集成分支祖先链上）时，方向一「共同祖先是登记基点的后代」永不成立 ⇒ 一律落保守
方向二 ⇒ 快照续跑单合法并 master 后，merge 带入的集成分支历史增量被误判
`write_scope_violation`。现按登记基点的第一父链上溯，取它与集成分支头的最近公共提交为
**锚点**（快照链的 master 侧父），方向一闸放宽为「共同祖先是锚点的后代」——快照基点 +
合法并 master 的形态审计只判 worker 自身文件（merge 增量不进 violations，走
`baselineDrift` 留痕）。无公共祖先 / 锚点解析不到 / 锚点后混入他人提交的形态维持保守闸
不动（判不了 ≠ 判没了）；判据落点 `detectSnapshotBaselineDrift`
（`src/app/services/task-delivery-node.ts`），审计 `baselineDrift.anchorCommit` 留痕。

## 交付门禁的继承内容豁免（task_1798247770109_6 · 冤案 task_1798245784271_1）

**冤案**：基座分支领先 master（= master + 上一轮已验证的 R2 交付 cherry-pick）⇒ 方向一闸放行、
有效基点前移到共同祖先 ⇒ 三眼差量 ③ 腿把基座分支里**继承自上一轮**的路径整批混进写范围
审计 ⇒ worker 零触碰的路径被判 `write_scope_violation` ⇒ 任务 failed ⇒ 编组连坐 cancelled。

**规则（只剔「继承」，不放宽任何判定）**：送审并集里凡「内容与登记基点树内容**逐字节相同**
（worker 从未写它）＋ 与分支 HEAD 也相同 ＋ 非未跟踪 ＋ **登记基点是集成分支头的真后代**
（基座分支领先 ⇒ 交付带着基座分支的内容往前走 = 继承，不是回退）」的路径 ⇒ 从写范围审计
输入剔除；留痕 `baselineDrift.inheritedPaths`（确有剔除才写键，形状不变纪律）。

**零放宽声明**：worker 重写过的路径照旧判死；② 腿的整树回退信号不豁免；基座分支**落后**集
成分支头时不豁免；untracked 腿重分类 / protectedPathHits 重分类 / violation 词表 /
failureCode 判定顺序 / 方向一·二闸判据 / scratch 豁免 —— 一字不动。落点 `task-delivery-node.ts`；守卫 `src/app/__tests__/task-delivery-inherited-base.test.ts`。

## 验收命令可用环境变量（m18 SPEC · task_1797895777786_15）

**事故**（真机 2026-12-22，task_1797894311128_5 / mission_1797894045032_5）：
两份交付文件都已落 WIP 提交，但验收命令
`test -f reports/weak-model/$STRATIX_TASK_ID.md && …` 判 exit=1（`verification_failed`）
⇒ 编组连坐 cancelled。根因：契约验收命令的执行环境里**没有** `STRATIX_TASK_ID` ——
`$STRATIX_TASK_ID` 展开成空串，命令实际变成 `test -f reports/weak-model/.md`。
产品缺口，不是 worker 过错。

**规则**：契约验收命令（合同命令 + 类型耦合扫聚合命令）的执行环境在
`resolveTaskExecutionEnv`（`src/app/services/task-execution-environment.ts`，口径不变）
之上叠加 **`STRATIX_TASK_ID` = 该任务 id**（`input.taskId`，门禁登记的那个）：

| 变量 | 来源 | 说明 |
|---|---|---|
| `STRATIX_TASK_ID` | 门禁注入（本次新增） | 任务 id；SPEC 作者可据此引用任务域落点，例：`reports/weak-model/$STRATIX_TASK_ID.md` |
| `PATH` / `HOME` / `LANG` / `TMPDIR` 等 | 宿主继承（`resolveTaskExecutionEnv` 既有口径） | 找 node/npm、npm 缓存与配置、字符集、临时文件等；完整继承面以 `resolveTaskExecutionEnv` 实际口径为准（屏蔽词表 `STRATIX_DATA_DIR` / `DATA_DIR` / `STRATIX_LOG_DIR` / `PORT` / `WS_PORT` / `STRATIX_CLI_ENV` 不透传；登记的 `dataDir` / `logDir` 以 `STRATIX_DATA_DIR` / `DATA_DIR` / `STRATIX_LOG_DIR` 形式注入） |

- **生效面**：只对**契约验收命令环境**生效（合同命令循环与类型耦合扫两处调用点共用
  `withContractCommandEnv` 一个 helper，`src/app/services/task-delivery-node.ts`）。
  与 SAC 门禁 runner（`delivery-gate-service.ts`）的 `buildGateEnv` 白名单是两张面 ——
  那边已有命令自带的 `SAC_TASK_ID` 注入，本次不动它。
- **不生效面**：内置空白检查（`git diff --check`，确定性命令，不收 env 语义）的执行 env
  与此前逐字一致，不注入。
- **四条腿一致**：首跑、同环境复跑、类型耦合扫、基线漂移复核（它复用合同命令循环外
  resolve 的同一份 env）看到的 `STRATIX_TASK_ID` 同值 —— 同一条验收命令不会在
  复跑 / 聚合扫 / 漂移复核腿上突然丢变量。
- **缺任务 id 的行为**：helper 对空 / 缺 taskId **抛错**（不静默注入空值、也不静默跳过
  —— 后者正是本次事故的形态）。`input.taskId` 是必填字段，走到这里还缺 id 只可能是
  调用侧编程错误 ⇒ 门禁当场拒绝（fail-fast），不跑任何验收命令。
- **对 SPEC 作者**：验收命令里可以引用任务域落点了；但注意变量由**运行中的门禁服务**
  注入，旧版运行服务上引用它会展开成空串（假红）—— SPEC 里引用前先确认运行面已带
  本修复（`task_1797894311128_5` 的实证即此前车之鉴）。

**判据落点**：`src/app/services/task-delivery-node.ts`（`withContractCommandEnv` +
两处调用点）与 `src/app/services/task-execution-environment.ts`（宿主 env 口径，本次未改）；
守卫测试 `src/app/__tests__/delivery-gate-env-injection.test.ts`。

## 发版漂移可观测与发版执行面（`stratix_release_drift` vs `stratix_release_deploy` · task_1797886721654_14）

**事故**（2026-12-22 04:18 真机）：实例重启到 `aaa92507` 后 30 分钟内 master 又并了
m78-R2.1(`078b9a21`) 与 m45(`5f32c790`)，**运行中的实例落后 2 个合并** —— 父会话只能手
curl `/api/health` 对照 `git log` 才发现 ⇒「合并后第一空窗换新版」这条纪律**没有产品支撑**：
漂移不可见 ⇒ 带着旧语义派新单。产品缺口：**漂移没有查询面**。

**两条面，分开立，互不越界**：

| 面 | 工具 | 性质 | 回答的问题 | 会不会动运行实例 |
| --- | --- | --- | --- | --- |
| 漂移**读口** | `stratix_release_drift` | 只读 | 跑着的实例落后主线几个合并、分别是谁 | **绝不**（不重启 / 不 fetch / 不改任何 git 引用） |
| 发版**执行面** | `stratix_release_deploy` | 写 | 把实例切到新提交，并留下 health.commit 核对回执 | 会（重启通道 + 固定预算核对） |

**硬纪律**：漂移读口**绝不自动触发发版** —— 查一次漂移就把实例重启掉 = 又一起事故
（读面必须零副作用）。反过来，发版执行面也**不负责回答「落后几个」** —— 它的回执只报
`observed_commit` / `commit_matched`，不拉清单、不做计数。两面各自一把尺，谁都不越界。

**漂移读口的口径**（逐条钉死，判不了就报算不出）：

- **运行提交同源**：`runtime_commit` 取 `captureRuntimeIdentity()` 的 `commit` —— 与
  `GET /api/health` 的 `health.commit` **同一份**（不另跑 git 解析：两把尺子不许有两副）。
- **基线引用**：`refs/remotes/origin/master` 与 `refs/heads/master` **就新者胜**
  （本地 master 常比 origin/master 新 —— 本地合并不 push ⇒ 追踪引用陈旧）。与
  §交付门禁的基线漂移复核 **同一口径**（那节也只认这两条）。
- **计数单位** = 基线**首父链**上并进来的**合并提交**（master 并了谁）—— 与「合并」这个
  发版单位对齐；普通提交不计入漂移计数。
- **有上限**：落后合并清单最多回 20 条（超出置 `behind_merges_truncated=true` 并如实标注
  残缺）；**计数仍是全量真数**（25 个合并 ⇒ 计数 25、清单 20 条 + 截断标记）。
- **不 fetch**：基线是**本地已知的** origin/master，**不是远端实时状态** —— 想知道远端实时
  ⇒ 人工 fetch。探针**绝不代劳**（fetch 会改远端追踪引用 ⇒ 越界）。
- **不造默认值**：拿不到实例提交 / 拿不到基线引用 / 实例提交不在本仓 / git 失败 ⇒
  一律 `internal_error` + `details.reason`，**不回「清单为空 + 计数 0」冒充同步**。
  （`compact` 投影会丢 `null` 键 ⇒ 用 `null` 表示「不可知」会让两份回执形状不同 ⇒ 成功路径
  七键恒定，落后态与同步态逐字同构。）

**与 §交付门禁的基线漂移复核 的区别**（别把两节当成一件事）：那一节管的是「**交付门禁
红了，是不是基线漂移的锅**」（单任务作用域、事后复核、结论落到分类码 `base_stale_resolved` /
`base_stale_excluded` / `base_stale_unavailable`）；本节管的是「**运行中的实例落后主线几个
合并**」（全局作用域、活事实、只读查询）。两者都用只读 git、都用「就新者胜」口径，但
**作用域、触发时机、产出形状**都不同：一个是判定分类码，一个是回执快照。

**落点**：探针 `src/stratix-gateway/service/release-drift-node.ts:181`（`createReleaseDriftNode`；
上限 `:34`、基线引用 `:46`、漂移判定 `:219`、清单解析 `:161`）+ 工具
`src/stratix-gateway/mcp/tools/release.ts:34`（`releaseDriftTool`）+ 接线
`src/stratix-gateway/index.ts:1119`（`runtimeCommit: runtimeIdentity.commit`；health 同源在
`:371`）—— 公共端点与副驾端点**同一个探针实例**（同一把尺子）。发版执行面在
`src/stratix-gateway/mcp/tools/orchestration.ts:856` + `src/stratix-gateway/service/release-deploy-node.ts:116`。

**已知边界**：

- **不自动重启**：漂移只报不动进程 —— 要动进程只有 `stratix_release_deploy` 一条路。
- **不 fetch**：基线是本地已知状态（见上）；远端实时状态要人工 fetch。
- **实例提交不在本仓**（被 rebase 掉 / 强推过 / 来自另一份检出）⇒ 区间查不了 ⇒ 报
  `runtime_commit_not_in_repo`，不猜清单。
- **无仓检出的宿主**（stdio 等）没有漂移读口 ⇒ 报 `internal_error`，不冒充同步。
- **副驾白名单未开这件工具**（端口先挂着，将来开白名单不必再补接线）。

## MULTI-INSTANCE-DRIVING（多副本统一调度面）

> 本节管的是「**一个驾驶面同时看多本项目副本**」这件事：怎么看（聚合视图）、
> 怎么派（写路径参数化）、怎么不把共享配额烧穿（资源策略）。
> 判据与实现：`src/app/services/dispatch-instance-stagger.ts`（池错峰判据，纯函数）、
> `src/stratix-gateway/mcp/tools/task.ts`（`instance` 参数与 `view=aggregate`）、
> `src/app/services/task-result-node.ts`（跨副本聚合读口）。
> 契约面：`docs/MCP-SPEC.md` v1.63（§2.2 / §2.31 / §2.53）。

### 双副本接管模型

**一份 store 一次只装一本副本的实体**（core 状态层纪律，`src/core/project/entity-scope.ts`
的 `scopeOf` 是唯一归一口径）。因此「多副本」在 Stratix 里不是「一个进程同时装 N 本副本」，
而是三种形态并存：

| 形态 | 谁在写 | 读面 |
|------|--------|------|
| **单端点切副本**（默认） | 写侧跟着**界面当前所在的那本副本**走 | 驾驶面按副本显式取数（路线 B：缺省沙盒，界面切副本不影响读数） |
| **多端点各管一本** | 每本副本有自己的 service / MCP 端点 | 同一份任务库 ⇒ 聚合视图一次看全 |
| **副驾接管** | `stratix_driver_claim` 显式接管某本副本的编排权 | 驱动权是**副本级**的，接管不写历史任务的 driver |

**写侧的缺省行为逐字不变**：不给副本时，任务仍落在「承接角色所属的那本副本」
（core 的 `target.instanceId ?? scopeOf(state.activeInstanceId)`，
`src/core/task/manager.ts`）—— 本节**不改 core 契约**，只把这条落点**显式化 + 可校验**。

**写路径参数化**：`stratix_task_assign` 的可选入参 `instance`。
显式给出 = 本次派单要落在哪本副本：按那一本取名册、判容量（每副本口径）、判驱动权，
并要求承接角色**确实归属**那一本 —— 不是 ⇒ `invalid_arguments` **零副作用**拒收
（`details.reason=character_instance_mismatch`）。
**不给 = 沿用既有口径**，行为与回执逐字不变（回执里没有 `instance_id` 这个键）。

### 聚合视图（一次看全部副本）

`stratix_task_list` 的 `view=aggregate`（与 `active` / `done` / `failed` 三档并列）：

- **按副本分组**给三档计数：在办（running / awaiting_approval）、就绪（queued）、
  终态（completed / failed / cancelled）；
- 每本副本再带**至多 5 条**在办 / 就绪任务的摘要（task_id / 角色 / 状态 / 标题 / 编组 id / 起止时刻）；
- 末尾给一份合计（`totals`）；给 `instance` 只看那一本、给 `driver` 只数该来源；
- **它不翻页**（`cursor` 不适用 —— 它是一张分组表，不是一页信封；带 `cursor` 回 `invalid_arguments`）。

**数据面在任务库**（`character_tasks` 表）：跨副本的任务面**只存在于库里** ——
世界态一次只装一本副本的实体（`src/app/services/persistence/instance-loader-mirror.ts`
的各副本镜像是「按副本取数」的去处，不是任务面的真相）。
副本归属按 `COALESCE(instance_id, 'wsp_sandbox')` 归一（旧行归默认沙盒，老数据照常看得见）。

### 资源策略（同一池的多实例任务错峰）

**池** = 一组共用上游配额的模型通道；它的并发额度（`DispatchPolicyPool.concurrency`）
与配额 / 退避 / 熔断都是**整份部署共用**的既有事实（`src/core/dispatch-policy/types.ts`）。

★ **缺口**：core 的调度泵算「这个池此刻在办几个」时用的是**当前副本**的任务
（`src/core/dispatch/pump.ts`）⇒ 副本一多，同一个池的额度被**按副本各算一份**（超发 N 倍）。

**本节的判据**（唯一出处：`src/app/services/dispatch-instance-stagger.ts`，纯函数、零 IO、零时钟）：

> **这个池的跨实例在办合计 ≥ 它在策略里的并发上限，且此刻还有「别的副本」占着这个池
> ⇒ 错峰（这条先不加活，等一等）。**

- **在既有单池错峰机制的数据模型上扩 instance 维度**（池 + concurrency + 在办任务），
  不另起炉灶：`≥` 的口径与 core 的 `pool_full` 一致（`src/core/dispatch/match.ts`）；
- **只有本副本占着这个池时照旧放行** —— 那是既有单副本语义（core 在**派活时**判 `pool_full`、
  任务照排队），本闸不碰它 ⇒ **单副本部署的行为逐字不变**；
- **只认点了名的池**（`pool_hint` 非空）：没点名就不知道它会去哪个池 ⇒ 不猜、不拦（fail-open）；
- **落点是受理前的先拒**（`stratix_task_enqueue`）：可重试的 `task_capacity_exceeded`
  + `details.reason=pool_staggered`（带 `pool` / `in_flight` / `other_in_flight` / `capacity`），
  零副作用（不建单）。

### 已知边界

- **写侧的落点仍由 core 说了算**：`instance` 是**显式声明 + 校验**，不是「换个副本就能写进去」——
  core 的任务管理器只认**活 store**（一次只装一本副本的实体）⇒ 想往**别的**副本派单，
  得先让那本副本成为当前端点服务的副本（切副本 / 各自的端点）。
- **派活侧的跨实例超发未根治**：本闸拦的是**受理**；在饱和之前入队的排队任务，
  仍可能被各副本的泵同时派出去（core 泵数的是本副本）⇒ 跨实例超发在派活侧仍未根治
  （`src/core/**` 是禁改区，彻底修需要 core 的泵按跨实例口径算 `inFlight`）。
- **任务落在哪个池是估计值**：点名了池就用它，没点名按策略的缺省首选池算（实际派活会顺延）——
  判据按「宁可多算、别把超发当没发生」取向（宁可多挡一次，也不放行一次真实的超发）。
- **聚合视图是调度面，不是历史流水**：每本副本至多 5 条摘要；完整明细走
  `view=active|done|failed` + `instance`（那三档仍按单副本 + keyset 翻页）。
- **聚合读口缺席时如实报**：没有跨副本聚合读口的宿主（如 stdio 独立端点）回 `internal_error`，
  不装作有跨副本的读面。

## 已知边界

- **证据台账是进程内的**（`MissionDeliveryLineageLedger`，有界：64 条编组任务 × 每单 64 条证据，
  超出按最旧淘汰；淘汰掉的那条判不到 ⇒ 不拦，宁可漏拦不误杀）。
  判与关单必须在**同一个进程**里才有证据可比：gateway（MCP）进程同时持有跑任务的服务与编组管理器 ✓；
  Electron 应用进程（非远程模式）同理 ✓；远程模式下的真相在 service 进程，MCP 关单也走那里 ✓。
- **证据只在托管工作区路径产生**：任务走了工作区租约（有交付审计）才有 `headCommit` 与改动清单；
  没有交付证据 ⇒ 没有可判的对象 ⇒ 跳过（不误杀）。
- 探针的 git 调用有 5s 超时；`child_process` 不可用时（渲染层）恒为「判不了」⇒ 跳过校验。

## steer 后续轮的 idle 计时口径（task_1797371362163_5 续，task_1797375845100_10 落档）

**问题**：steer（追加指令）让任务续一轮时，续轮的输出会不会重置 idle（空闲看门狗）计时？

**实现口径（以 8b52b244 落地的实现为准，如实记录）**：

1. **续轮不是「在旧计时器上顺延」，而是换表重走** —— steer 续轮在 task-service 侧
   经 `transportFor(kind, task.id)` 取传输层**重新 spawn** 一个新进程；
   cli-transport runtime 的 idle 定时器与 wall-clock 定时器都随本轮 spawn **重新武装**，
   与上一轮的剩余计时互不相干。
2. **输出重置的是本轮自己的静默窗，没有跨轮记账** —— runtime 只认**本进程**的
   stdout/stderr 输出活动（`noteOutputActivity` 整窗重启，语义不变）；上一轮进程的输出
   对新进程的看门狗零影响。续轮一开表就是全新窗口，静默照样会到点判死
   （born-silent 形态由守卫测试钉死，见 `runtime-exit-settle.test.ts`）。
3. **审批续段同样有看门狗回执留痕** —— 此前 approval-continue 路径不带 `onIdleCheck`
   （6258 缺口），续段静默死时任务面没有「空闲看门狗检查」痕迹；现已补齐，口径与首轮一致：
   只报事实（静默时长 / 主进程存亡 / 活跃子进程数 / 裁决结果），**裁决本身归传输层**。
4. **换轮留痕** —— 续轮 spawn 处记「执行开始」事件（`agent=…；追加指令续轮 mode=…`），
   会话面读到连续两条「执行开始」即知换轮边界，否则换轮进程毫无开工痕迹。

## 静默思考期宽限与 idle 缺省上调（task_1798219418614_44 · R2，续 task_1798216534317_33 的传输层机制）

**问题**：国产思考型模型（glm / qwen / minimax / DeepSeek）在「雷霆大思考」阶段 —— 读源码摸底、
列证据、推方案 —— 十几分钟不吐流式输出是常态。旧的 idle 口径把这段静默当「输出静默」，
于是**摸底期**的 worker 被看门狗判死（`idle_timeout`），零交付整轮浪费；而这条 worker
其实活着、正在干活。

**实现口径**：

1. **静默思考期**（传输层键 `thinkingGraceMs`）—— 首个真实输出**之前**的那段静默
   **不计入 idle**：思考期开着时 idle 定时器**不计时**，改挂「思考期上限」那一拍；
   首个真实输出（任何非空 stdout 行）一到 ⇒ 思考期**立即结束** ⇒ idle 窗口从**那一刻**起算
   （摸底期的静默不占产出后的静默预算）。
2. **绝对有界，判死能力从不让渡** —— 思考期从 **spawn 时刻**起算、**有上限**：
   上限到点仍无输出 ⇒ 按既有口径**立即裁决**（零产出硬顶 / 探活双条件 ⇒ 真挂死照旧收尸）。
   思考期只放宽「摸底期的那段静默」，**不放宽**「真挂死」。
3. **缺省 900s（15 分钟）** —— 装配层缺省（`DEFAULT_THINKING_GRACE_MS`，执行体）；
   传输层缺省 / 非正数 = **不启用** ⇒ 传输层行为与本键引入前**逐字一致**
   （与 `coldStartGraceMs` 同一条既有先例：增强缺席 = 零行为变更）。
   接线：**网关派单参数（服务级 `deps.thinkingGraceMs`）→ 执行体装配 → transport `SpawnOptions`**；
   **车道画像**（`LaneRule.thinkingGraceMs`）优先于服务级值；逐单覆盖（按任务点名）需要 core 的
   `CharacterTask` 字段（写范围外）⇒ 本层是**服务级**派单参数（与 `preheatDegradeAllowed` 同一条先例）。
4. **与冷启动宽限的区别（两段静默，两把钥匙）** —— 冷启动宽限（`coldStartGraceMs`）管的是
   「**挂载中**」（本地端点没起来，一个字节都不吐）；静默思考期管的是「**模型在想**」
   （端点活着，模型在长时间推理，还没到第一个 token）。成因与判据不同 ⇒ 分开配，
   混成一个键就说不清是谁在宽限谁。
5. **idle 缺省从 180s 上调到 900s** —— `stratix_task_assign` 的**公开缺省**（`idle_timeout_ms`
   传 0 时的推荐值）与 runner 侧（拉取式派单）的**缺省**一并上调到 900s；
   **墙钟 `timeoutMs` 语义不动**（600s 缺省 / 上限 3600000 一字不改）。
   why：180s 窗对「首 token 慢」的弱模型是误杀档；900s 与思考期上限同档，
   两条闸的量级对齐（先到者裁决）。

## 墙钟续期：活跃 worker 到期自动续（task_1798219214484_41 · R3，配套落档 task_1798234624998_9 R6）

**问题**：墙钟到点只按合同 `timeout-ms` 走，不看 worker 死活 ⇒ 干得越久、收尾越久的活越容易
死在收尾前（真机事故「idle 240s 白死」：worker 一直在出声，墙钟照杀）。

**实现口径（两类续期，各有各的量源）**：

1. **补授权联动续期（扩域批准那一刻）** —— 量源 = **受理时刻 + 既有 `timeout-ms` 为基**：
   `requestedMs = max(既有 timeout-ms, 已开工墙钟消耗)` ⇒ 新到期时刻恒 ≥ 受理时刻 + 一个完整
   合同预算（消灭「批了也做不完」）；超单次上限（3600000ms）按上限续并标 `clamped`（不假装给满）。
2. **活跃续期（兜底巡检，到点前先看 idle）** —— 量源 = **固定单次 60min**（不按剩余工作量猜：
   剩余量与墙钟没有稳定关系 ⇒ 固定值可预期、可审计）；提前量 = 到点前 4 个巡检拍
   （到点之后续期救不回已被杀的进程 ⇒ 必须赶在到点前落地）。
3. **活跃判据 = 「此刻还出声吗」** —— 本轮有输出事件，且距最近一次输出 < 空闲判定窗口
   （任务值 > 车道值 > 服务级值 > 缺省 180s）。**本轮一个字都没说过 ⇒ 判不活跃**
   （没有活性证据，不凭空乐观）⇒ 真 idle 照旧到点收尸，逐字不变。
4. **上限护栏两道闸** —— 单次延长上限 3600000ms（与既有延长口径同尺）；每条任务最多自动续期
   3 次 ⇒ 额外墙钟硬上限 180min；达上限**拒绝续期**、到点照旧收尸（防「一直有点动静、但永远
   收不了尾」的形态无限续命）。次数台账随任务离开 running 相位清账（有界，不无限涨）。
5. **审计行形状** —— 墙钟延长走既有 `extendTaskTimeout` 受理链，落一行
   `{ taskId, characterId, who, at, oldDeadlineAt, newDeadlineAt, reason }`；**只有活跃续期这一路**
   另带三个键：`addedMs`（加了多少）/ `renewalCount`（第几次）/ `renewalKind`（`active`）。
   补授权联动那一行**不带这三个键** ⇒ 既有行形状逐字不变（回归门零影响）。
   署名：活跃续期署 `internal:timeout-reaper`（不冒用 driver），补授权联动署受理方 ⇒ 两类行一眼分得开。
6. **写范围语义零变化** —— 续期只动墙钟预算（`timeout-ms` 累加 + 到期时刻后移），不碰交付合同
   （`allowedPaths` / `forbiddenPaths` / 验证命令）⇒ 续期不是扩权。

## 通道病自动改道（idle_timeout → 待复核/转人工，task_1797464840163_27）

> ⚠️ 终态定谳（task_1798459232087_12 · mission_25，2026-12-28）：本节标题的「待复核/转人工」
> 是改道扫描面的口径，**不是**任务 failed 那一拍的编组相位终态 —— 定谳为**分形**，两形各有一钉
> （`src/app/__tests__/mission-failed-cancelled-phase.test.ts`）：**失联判死（idle_timeout）且登记处
> 留有非空 WIP 快照** ⇒ hold 留**原相位**（running，不连坐、不自动结算；真机
> mission_1798456835075_1 19:34 实证）；**idle_timeout 零 WIP / 其它非门禁红失败码**（如第四类
> `rate_limited` 零交付）⇒ `defer_pending` 回 **pending** 可重派，且**不自动结算** —— 显式
> confirm（accept）才回 running（真机 mission_1798433401976_16 13:03 实证；「failed ⇒ cancelled」
> 只剩门禁红 / 人为否决与既有兜底）。判据单源
> `src/core/mission/failed-delivery-disposition.ts` 的 `missionDispositionForFailedTask`。

**问题**：角色任务因 `idle_timeout`（空闲看门狗到点，**执行体判死零产出**）落 failed 时，
编组任务被既有的 failed → cancelled 连坐语义整单中止 —— 那不是「这单做砸了」，是**通道**死了；
真机形态见 mission_1797461048160_45（执行体空闲超时判死，编组被连坐取消）。

**判据单源（引擎侧）**：`@stratix-rts/task-engine` 的 `missionDispositionForTaskFailure` 新增
`reassign` 处置 —— 失败分类码等于 `IDLE_TIMEOUT_FAILURE_CODE`（`idle_timeout`，常量落
mission-machine.ts；result.ts 是禁改区，前缀判据仍只有 result.ts 一份）⇒ `reassign`。
崩溃改判优先级不变（`idle_timeout` 不在崩溃类枚举里，两者天然互斥）；`hold` 名单、
`abort` 词表、null/未知码判据**逐字不变** —— 内容类失败码（timeout / 其余词表）的中止语义零变更。
> ⚠️ 后续修订（task_1797879747092_6）：`rate_limited` 已从「内容类」清单里移出 ——
> 它是**第四类运营死因**（上游限流）⇒ 归 `pending` 可重派，不连坐 `cancelled`（见「运营死因改道」小节）。

**机内动作**：`settle-channel-reassign`（mission-machine.ts 的 `MissionAction` 新成员）——
running / awaiting_review → awaiting_review，`automaticReassignCount` +1；达上限那拍
（`count >= limit`）同时落 `manualReviewReason='automatic-reassign-limit'`（**转人工，不是
cancelled**）；`manualReviewReason` 已在位 ⇒ 拒绝（改道账不许盖过转人工的章）。目标相位是
awaiting_review 而不是 running：通道病后没有新任务在手，下一轮派单时 core/runtime 的既有
reopen 路径把编组拉回 running（非 automatic、不动改道计数）—— 语义零变更。

**三处接线（判据共用，分流都在调用点）**：

1. `src/stratix-gateway/service/mission-report.ts`：failed 回报在通道级瞬态分支之后新增
   `reassign` 分支 —— 调 `mission.settleMissionForChannelFailure(missionId, taskId)`，成功返回
   既有 `settled` 形态（不新增 outcome 种类，`stratix-service.ts` 消费方零改动）；编组不可改道
   （已终态 / 已达限待人工）⇒ `rejected`（留日志；core 已发过 Notice，不重复）。
2. `src/app/main/main-entry.ts`（本地 Electron 组合根）与 `src/stratix-gateway/service/stratix-service.ts`
   （远程模式组合根，经 onMissionSettled 共用 mission-report）：failed 回报按
   `missionDispositionForTaskFailure` 分流 —— `awaiting_review`（崩溃改判）不动、`reassign` 走
   `settleMissionForChannelFailure`、其余照旧 `noteTaskFailure`（失败检查点仍留）。
3. `src/app/services/task-service.ts`：分流逻辑零改动（`reassign` 与 abort/awaiting_review 同走
   `onMissionSettled`）；只补了收尾 Notice 的人话文案一档（`通道病自动改道（空闲超时）…`）。

**计数与上限**：缺省上限 3（沿用 `DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT` 经 manager 的
`maxAutomaticReassignments`）；计数与 release（人工放行后回 running）沿用既有账本与工具，
本单零改动。检查点 / Notice 措辞避开 lineage.ts 的 `BLOCKING_CHECKPOINT_RULES` 红线
（「已达自动改道上限」≠「自动重派已达上限」）。

**已知边界**：① 真正**换道**重派（换角色 / 换通道实例）不在本单（mission_1797461048160_45）——
本单只做「通道病不改道就转人工」的编组侧记账；② 同一任务输出同时命中空闲超时前缀与崩溃标注
时，崩溃改判优先（判据顺序不变）；③ 通道病改道后**回 running** 不发专门的 Notice —— 那一拍是
派单时既有 reopen 完成的，板上以编组相位与检查点为准。

## 车道拉起失败归基础设施相位（spawn_failed → 留原相位可重派，task_1797691693486_44）

**问题**：CLI **压根没起来**（binary 缺失 / 无权限 / 车道环境起不来 / native-preflight 在拉起前拦下）
⇒ worker 一步没跑 ⇒ 失败发生在**干活之前**。这样的失败**不是**「这单做砸了」，是**车道**起不来；
但既有连坐语义会把整条编组任务打成 `cancelled`，连带同编组下已完成待复核的兄弟任务一起打死，
还留一条 cancelled 墓碑（看板噪音 + 返修单成本）。
真机实证：R2 `task_1797679298001_10`（minimax 车道 better-sqlite3 ABI 失配，探针在**拉起前**
拦下，死亡来源链 `cat=spawn_failed`）连坐烧掉一条编组任务；R1 `task_1797679168747_7`
（同一 ABI 失配，探针落地前是「起来才崩」⇒ 分类码 `nonzero_exit`）同样连坐烧掉一条。

**判据单源（引擎侧）**：失败分类码 `spawn_failed`（常量 `SPAWN_FAILED_FAILURE_CODE`，
`packages/task-engine/src/result.ts`）⇒ 进 `missionDispositionForTaskFailure` 的 hold 名单
（`packages/task-engine/src/mission-machine.ts`）⇒ 处置 `hold`：**编组任务留原相位**
（running，可对**同一编组任务**重派），不落 cancelled、不带取消审计链。
判据仍只有 `missionDispositionForTaskFailure` 一份；三处消费面（service 侧 `mission-report.ts` /
app 侧 `task-service.ts` / 组合根 `main-entry.ts`）都调它，没有第二份判据。

**留痕**：hold 档写**检查点** + Notice，文案共用一份（`missionHoldNote`，
`packages/task-engine/src/mission-machine.ts`）：「车道拉起失败 —— … CLI 压根没起来
（失败发生在干活之前，worker 一步没跑）—— 编组任务「…」**不连带中止**（留在原相位，
可对同一编组任务重派）」。文案保留「基础设施相位失败」字样 ⇒ 血统重评守卫
（`src/core/mission/lineage.ts` 的 `BLOCKING_CHECKPOINT_RULES`）照样认它、照样挡自动关单。

**不动的口径**：`spawn_failed` **不进** `CLI_CRASH_FAILURE_CODES`（CLI 没起来 ⇒ 无进程可崩 ⇒
无验尸现场；崩溃改判**禁碰**它）；内容类失败码（`verification_failed` /
`write_scope_violation` / `nonzero_exit` / `cli_error` …）的 `abort` 连坐语义**逐字不变**；
`idle_timeout` 仍走 `reassign`（通道病自动改道）。探针侧（`src/app/services/cli-transport/**`）不在本单。

> ⚠️ 后续修订（mission_1797729295653_32）：`timeout` 已从上面那份「内容类失败码」清单里移出 ——
> 墙钟截断归**运营死因**（见下面「运营死因改道」小节）。`spawn_failed` 本身也进了运营死因名单
> （车道拉起失败），但**留原相位**这条口径不变 —— 改道与否还要看同编组下有没有别的在办挂载任务。

## 运营死因改道（车道拉起失败 / 输出预算耗尽 / 墙钟截断 / **上游限流** → 回 pending 可重派，mission_1797729295653_32 · 第四类 task_1797879747092_6 · 名单单一出处 task_1797882798390_22）

**问题**：真机事故里，编组任务被**连坐**烧成 `cancelled` 墓碑 —— 而死因全在**环境 / 预算 / 时序 / 上游容量**，
不在「这单做砸了」：

| 分类码 | 归因 | 真机实证 |
|---|---|---|
| `spawn_failed` | 车道拉起失败（minimax ABI 未解禁，`native-preflight` 在**拉起前**拦下，worker 一步没跑） | `mission_1797729184028_24` |
| `output_budget_exceeded` | 输出预算耗尽（误配预算 60） | `mission_1797679097860_13` |
| `timeout` | 墙钟截断（3600s 到点） | `mission_1797712759344_10` |
| `wall_clock_timeout` | 合同墙钟到点（合同 timeout-ms 用尽；`timeout` 的细分） | `task_1797854573942_16` |
| **`rate_limited`（第四类）** | **上游限流**（CC / openclaw 上游 429；计划级配额耗尽尾码 2056） | `task_1797858479300_30` / `task_1797691693486_44`（t44） |

**口径（判据只有一份）**：失败分类码 ∈ **运营死因名单** ⇒ 这条失败**不连坐**编组任务。
名单**只有一份**，在包内（`@stratix-rts/task-engine`）：

| 名单 | 成员 | 出处（file:line 为准） |
|---|---|---|
| **包内名单（单一出处）** | `spawn_failed` / `timeout` / `output_budget_exceeded` / `wall_clock_timeout` / **`rate_limited`（第四类）** | `OPERATIONAL_FAILURE_CODES`（`packages/task-engine/src/mission-deferral.ts:96`） |
| src 侧那份（**别名**，不是第二份名单） | 与包内**同一个对象**（导出名保留 ⇒ 消费面 import 面不改） | `OPERATIONAL_FAILURE_CODES_EXTENDED`（`src/core/mission/failed-delivery-disposition.ts:156`） |

**why 名单回到包内（@since task_1797882798390_22）**：第四类原先只落在 src 侧扩展名单
（包内名单 + `rate_limited`）—— 当时 `packages/task-engine/**` 是 m62 的**红线**（禁改），
于是「什么算运营死因」出现**两个出处**：包内 `missionDeferralDecision` 认不了第四类，
src 侧先请包内判、`not-operational` 时再补判（能跑，但两处各写一份必然漂）。
本单撤掉那条红线 ⇒ 第四类收编进**包内**名单 ⇒ **包内判据即完整判据**
（`missionDeferralDecision` 原生认第四类），src 侧那份**降级为别名**
（同一个 `Set` 对象 ⇒ 结构上不可能再漂；消费面 import 面一个字不改）。
「两份名单逐项相等」由 `src/core/mission/__tests__/operational-failure-codes-contract.test.ts` 钉。
消费面与写面读的都是这一份：`src/app/services/task-service.ts:7387`、
`src/stratix-gateway/service/mission-report.ts:425`、`src/core/mission/manager.ts:1635`。

**改道条件**：失败分类码 ∈ 名单 **且** 该编组下**无其他在办挂载任务**
（在办 = `running` / `awaiting_approval`，见 `DEFERRAL_BLOCKING_TASK_STATUSES`）⇒
编组相位**回 `pending`**（待确认），**保留 brief / units / labels** ⇒ 父会话可再次
`stratix_mission_confirm` 重派（同一份需求、同一批人）。
同编组下**还有**在办挂载任务 ⇒ **相位不动**（那批活儿还得干完；这一单只是死因不连坐）。
判据与相位迁移都在 `@stratix-rts/task-engine`（`missionDeferralDecision` / `applyMissionDeferral`），
**编组账的写入只有一处**（core 的 mission manager）—— app 侧 `task-service.ts` 只做编排。

**留痕（审计事件名 `mission_deferred`）**：改道成功 ⇒ 编组任务上记一条**检查点**，
文案含 `事件=mission_deferred` + 死因分类码 + 任务 id + 编组 id（`missionDeferNote`）；
同编组下还有在办任务（未改道）⇒ 记一条「未改道（留原相位）」检查点，文案**不含** `mission_deferred`
（没改道就不冒事件名 —— `missionKeptRunningNote`）。

**`idle_timeout` 为什么不进名单**：它早有自己的治理语义 —— 通道病自动改道
（落 `awaiting_review` + 记一次改道计数 + 达上限转人工，见上面「通道病自动改道」小节）。
它本来就不连坐 `cancelled`；把它挪进运营死因名单会**丢掉「连死三次转人工」那道守门** ——
拿新语义盖掉旧治理，比少一条白名单成员更糟。

**不动的口径（一字不改）**：
- 其余 failed（交付验收失败 / 越界 / 零改动 …）⇒ **仍走既有连坐 `cancelled` 语义**；
  （⚠️ `限流` 已于 task_1797879747092_6 移出本行列 —— 它是**第四类运营死因**，见下面「第四类」小节）；
- `missionDispositionForTaskFailure` 的**处置词表四值不变**（`abort` / `hold` / `awaiting_review` /
  `reassign`）—— 运营死因由**上层的改道判据先拦**（`isOperationalFailureCode`），
  不靠改处置词表 ⇒ 别的域（gateway 编组回报面）行为逐字不变；
- `spawn_failed` 的「留原相位可重派」口径不变（它也在运营死因名单里，但改道还要看有没有别的在办活儿）；
- `CLI_CRASH_FAILURE_CODES` / 崩溃改判 / 取消审计链 / 聚合验收门 / 血统重评守卫：一律不动。

**改道后怎么接着干**：`pending` 相位**不可**再挂 `mission_id` 的角色任务
（`missionBlocksTaskMount`，见上面「pending 编组任务不可被挂 mission_id 角色」小节）⇒
先 `stratix_mission_confirm`（`pending` → `running`），再派活重派。

**本单的落点**：判据与文案在 `@stratix-rts/task-engine`（`mission-deferral.ts` + `mission-machine.ts`），
写面在 `src/core/mission/manager.ts` 的 `deferMission`（编组账真相源），
编排点在 `src/app/services/task-service.ts`（**不走** `onMissionSettled` —— 那一路会把编组打成 cancelled）。
真实宿主（desktop / gateway）都把整个 core mission manager 当窄口传进 `missionReassign` 端口
（`main-entry.ts` / `stratix-service.ts`）⇒ 新方法**自动接线**，组合根零改动。

> ⚠️ 后续修订（task_1797854573942_16）：**运营死因改道的前提是「这次失败没留下可复核的东西」** ——
> 零交付的运营死因回 `pending` 既有口径**逐字不变**（m5-R1：墙钟判死、零交付 ⇒ 回 `pending` 可重派）；
> 但**交付快照已成形**时重派就是重复劳动（活儿已经干出成果了）⇒ 落 `awaiting_review` 待父会话裁决
> （并回 / 废弃 / 复核），而不是把成果扔掉重跑（m35：门禁全绿后死在「写交付报告」步、快照 `d3d0f3a9` 在册）。
> 判据与次序见下面「failed 交付的编组相位判据（交付状态维度）」小节
> （`src/core/mission/failed-delivery-disposition.ts:316`）。**分类码维的名单一个字没动**，
> 动的只是**次序**：交付状态维先于运营死因。

### 第四类：上游限流（`rate_limited` · task_1797879747092_6）

**问题**：2026-12-21 夜 CC 计划级 429 ⇒ 角色任务 failed（`failureCode=rate_limited`）⇒
编组任务被**连坐**烧成 `cancelled` 墓碑 —— 而死因在**上游容量**（额度用尽），
不在「这单做砸了」⇒ 夜间不可恢复、交付悬空，父会话只能手工 `mission_cancel` 释放名额再重建。

**failureCode 尾码识别证据（判据链，逐条 file:line）**：
1. **前缀 ⇒ 码**：`packages/task-engine/src/result.ts:294` 的前缀表 `['CLI 触发上游限流', 'rate_limited']`；
   `taskFailureCode` 以 `output.startsWith(`${label}：`)` 匹配（`result.ts:302-303`，锚定串首）
   ⇒ 任务失败输出首句是「CLI 触发上游限流：」时落 `rate_limited`；
2. **上游尾码 2056**：`src/app/services/cli-transport/rate-limit-breaker.ts:55`
   `QUOTA_EXHAUSTED_ERROR_CODE = 2056`（MiniMax Token Plan 用量上限）；文本判据
   （`rate-limit-breaker.ts:85-95`）只认「配额 / 用量 / 额度语义 + 耗尽 / 超限语义」的**组合**
   ⇒ **裸 429 只算 transient**，而「已达到 Token Plan 用量上限 (2056)」命中**配额耗尽**；
3. **证据有界**：`src/app/services/cli-transport/transport.ts:59` `RATE_LIMIT_EVIDENCE_MAX_CHARS = 500`
   （上游原文摘录封顶，凭据抹除）；真机原文断言见
   `src/app/__tests__/cli-transport-adapters.test.ts:400-411`（2056 ⇒ `rate_limited` + `quota_exhausted`）。

**归路（与既有三类同路复用，不另起炉灶）**：`rate_limited` 进 **⑥ 运营死因档**
（`src/core/mission/failed-delivery-disposition.ts:320` 的 `missionDispositionForFailedTask`）
⇒ **回 `pending`（可再次 `stratix_mission_confirm` 重派），不再连坐 `cancelled`**；
**不自动换车道** —— 归 pending 后的改派决策留父会话。
交付状态维的次序照样在前面（`task_1797854573942_16` 的口径逐字不变）：
**零交付 / 事实拿不到** ⇒ `pending`；**交付快照已成形** ⇒ 落 `awaiting_review` 待父会话裁决
（与既有三类同一把尺 —— 有交付物时重派是重复劳动）。
留痕文案指名死因（「死因=rate_limited（运营死因：上游限流）」，
`src/core/mission/failed-delivery-disposition.ts:433`）—— 文案与死因必须对上。

**真机实证**：
- **连坐面**：全量统计（`character_tasks` 表）**74 条** `rate_limited` 失败任务（输出统一是
  「CLI 触发上游限流：429 已达到 Token Plan 用量上限…(2056)」，`artifacts` 全空）涉 **50** 条编组；
  world-snapshot 仍留存的 7 条涉限流编组**全部**是 `cancelled` 墓碑（连坐原因清一色
  「挂载任务 … failed 连坐中止（…分类码=rate_limited…）」）：`mission_1797792137036_6` /
  `mission_1797792312046_11` / `mission_1797793475539_21` / `mission_1797813004766_3` /
  `mission_1797818111358_25` / `mission_1797854362789_18` / `mission_1797854548508_21`；
- **同编组对照（决定性）**：`mission_1797854548508_21` 的两条检查点 ——
  先一条 `wall_clock_timeout`（运营死因）⇒「延后（pending）：事件=mission_deferred；
  死因=wall_clock_timeout（运营死因）；任务=task_1797854573942_16」—— **同一个编组上运营死因
  已经能回 pending**；紧接着一条 `rate_limited`（`task_1797858479300_30`）⇒
  「取消（cancelled）：来源=task-failed；原因=挂载任务 task_1797858479300_30 failed 连坐中止
  （…分类码=rate_limited…）」—— **同一条编组上两类死因待遇相反，就是本单要治的口子**；
- **t44**：`task_1797691693486_44`（`mission_1797679426625_21`）同形态（CC 计划级 429 尾码 2056）；
- **m50（父会话的代价）**：`mission_1797860457732_50` 的检查点「取消（cancelled）：来源=mission-cancel；
  原因=units 钉死 CC 车道，CC(new-api 计划级 429 2056)夜间无充值不可用；brief 已存档待 CC 恢复重建，
  先释放 WIP 名额给可执行车道」⇒ 父会话只能手工 cancel 释放名额，再重建
  `mission_1797877196002_136` —— 这正是「回 pending 可重派」要省掉的手工绕行。

**契约测试（四类各自归路，逐类钉死）**：`src/core/mission/__tests__/failed-delivery-disposition.test.ts`
的「运营死因四类归路契约」块（零交付 / 事实判不了 ⇒ `pending`；快照成形 ⇒ `awaiting_review`；
既有三类逐字不变）；**名单单一出处**（src 侧 ≡ 包内，逐项相等 + 同一对象）由
`src/core/mission/__tests__/operational-failure-codes-contract.test.ts` 钉
（@since task_1797882798390_22）；app 侧生产路径 `src/app/__tests__/task-service-mission-deferral.test.ts`、
gateway 侧 `src/stratix-gateway/service/__tests__/mission-report-delivery-failure.test.ts`。


## 改道扫描面相位覆盖（双档扫描面 · task_1798184214849_30）

**问题**：派单 / 取活入口的**自动改道扫描**此前只覆盖**通道病档**（编组落 `awaiting_review`）；
运营死因延后档的编组落 `pending`，扫不到 ⇒ 延后留痕在册的编组只能等人来重派。
本节把**同一个扫描面覆盖的两个编组相位**的口径写清（真相源：`src/app/services/task-service.ts`
的 `autoReassignPendingMissions`）。

**双档扫描面（同一入口，两档判据）**：

| 档 | 选面判据 | 判据单源 | 回 running 的路径 |
|---|---|---|---|
| 通道病档 | `awaiting_review` × 改道计数 > 0 × 名下有 `idle_timeout` 失败账 | 引擎的 `nextAutoReassignUnit`（相位 / 计数 / 转人工章 / 下一可接 unit 四道闸） | 既有 reopen 路径（**非 automatic** —— 不动改道计数） |
| 延后档 | `pending` × 检查点含 `mission_deferred` 留痕（运营死因 / 零交付留痕） | 服务侧选面（`missionHasDeferredTrace`）+ 选人 + 轮次护栏 | 确认门 `decideMission(mission.id, 'accept')` |

**扫描面的两道公共前提**：① 该编组名下**没有活在手**的角色任务（`queued` / `running` /
`awaiting_approval`）—— 有人在干，这一拍就不是等改道那一拍；② 一拍至多改道**一条**编组
（派单突发量由此有界，队列化的编组不会被一口气全推走）。

**why 普通 pending 不进扫描面**：pending 无延后留痕 = 正常排队等父会话 confirm ——
自动改道抢了父会话的确认权（`accept` / `reject` 都是人的决策）。
**why 「未改道（留原相位）」检查点天然不认**：那条留痕**不含** `mission_deferred` 事件名 ——
没改道就不冒事件名（见上面「运营死因改道」小节的留痕口径）。

**与上面「运营死因改道」小节的关系**：那一节的「不自动换车道」说的是**延后那一刻**
（运营死因处置只把相位回 `pending`，不换人）；本节是**相位已落 `pending` 之后**扫描面那一拍的事 ——
换一条还活着的车道重派。两步分开，不是一步。

### 延后档回 running 走确认门，不走 reopen

**为什么不能走 reopen**：编组域窄口 `MissionReassignPort.reopenMission` 只认 `awaiting_review`，
对 `pending` **静默拒**（相位不匹配就静默不动）。
**走哪条路**：确认门 `decideMission(mission.id, 'accept')` —— 服务侧**只传 `'accept'`**，
`'reject'` 永不自动发（**否决是父会话的权**，自动改道不越）。
**端口没接确认门 ⇒ 延后档保守**：既不改相位，也**不派单**（整段改道都不做）——
why：相位回不去却先把新任务派下去，新任务就挂在还没回 `running` 的编组名下
（`pending` 编组不可被挂 `mission_id` 的角色任务，见上面「pending 编组任务不可被挂 mission_id 角色」小节）
⇒ 宁可整段不做，等人。

### 改道选人

从编组**单位名单**（`units` / `unitIds`）**顺序**取第一个满足三条的单位：
`unit_` 前缀（认得出承接角色）、**不是刚失败那条任务的角色**、**可接**。
**「可接」= 在册 + 单位在线位不是 false**。
**why 不做通道健康探测**：不查 `detectedAgents`、不探 CLI —— 那是出队守门的职责；
这条判据只回答「这个角色现在接不接活」。

### 承接位车道还封着 ⇒ 不派单（@since task_1798184214849_30）

**判据**：承接位那条通道**仍在限流冷却**（熔断 `open` 且冷却没到点）⇒ **不派单**，编组保持 `pending`。
**why**：派下去也是当场限流死 ⇒ 编组又延后回去（延后 ↔ 改道乒乓），且每次都白耗一个角色。
**why 判「冷却到点」而不只看 `status`**：熔断的 `open` 要等下一次准入才转 `half_open`，
而这里要答的是「此刻派下去会不会立刻死」—— 冷却到点就还能试通 ⇒ 视为回岗，照常改道。

### 轮次上限防乒乓

**判据**：轨迹里「改道留痕」（`事件=mission_deferred_reroute`）的条数 ≥ 上限
（沿用 `DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT`，缺省 3）⇒ 这一拍**跳过自动改派**，
并留一条**人工介入痕**（`改道轮次已达上限`；**同一编组只留一次**）。
**why 延后留痕不计入轮次**：延后留痕是「延后的痕迹」，不是「跳过的道」—— 数轮次只数改道留痕。
（通道病档的轮次归相位机的既有账，本节不碰。）

### 兜底一律「保持 `pending`、不谎报、不硬派」

没有可接角色 / 派单被拒 / 车道还封着 ⇒ 整段改道都不做，编组**保持 `pending`**（不硬派单）；
确认门未成 ⇒ 编组相位**保持不变**（`pending`），**不谎报改道成功**（已派出那条新任务照常执行，
编组相位不动）。

### 老档回归（通道病档逐字不动）

`awaiting_review` × `idle_timeout` × 改道计数 ≥ 1 的通道病档，行为**逐字不动**
（reopen 分支 + 改道留痕照旧）。
延后档的改造只**新增** `pending` 相位的扫描面与承接位车道闸，**不改**通道病档的任何判据。


## 取消审计链口径（task_1797480260230_14）

**问题**：编组任务被取消后，检查点账上常常查无此人 —— confirmed 未派的任务被连坐取消时
全程**零检查点、零事件**，事后无法回答「谁在什么时候、因为什么把它取消的」。
取消是终态（终态不改写历史），账面上没有一次补录的机会。

**介质判定（选检查点，不选事件流）**：MCP / world-sync 面没有独立的 mission 事件流查询工具
（world-sync 只做 core WorldEvent 同名转发）；checkpoints 已是 append-only 账、
`stratix_mission_status` 单条回显全量 —— 检查点就是取消审计的既有介质，
core 契约零改动。时间戳由检查点本体（`{at, note}`）携带，正文不重复盖章。

**正文口径（单一真相源）**：三处入口共用 `@stratix-rts/task-engine` 的
`missionCancelAuditNote({source, reason?, taskId?})`（mission-machine.ts，随 `export *` 导出），
落成一行：`取消（cancelled）：来源=<task-failed|mission-cancel|mission-halt>；原因=<…|未提供原因（默认标注：调用方未携带）>；任务=<taskId|->；操作者=driver`。

**缺省原因口径（补默认来源标注）**：调用方没带原因**不拒绝** —— 入口硬拒会把
failed 连坐这条自动中止链打死，也会堵死放弃 / 叫停出口；落默认标注留痕。

**次序铁律（先记后取消）**：`appendMissionCheckpoint` 对终态**静默拒** —— 取消之后就没地方记了。
两个入口路径各自保证：service 侧 manager 方法同步落账；MCP 侧 `mission.checkpoint` 与
`mission.cancel` 经 `emitCommand` 同步派发（总线顺序处理，检查点先落）。
派发前的既有拒绝（mission_not_found / mission_terminal / illegal_transition）都在检查点**之前**
抛出，终态拒绝不留孤账。

**三个入口（本单接线）**：

| 入口 | 触发 | 审计来源 | 接线位置 |
| --- | --- | --- | --- |
| failed 连坐 | 挂载角色任务 failed 且不属例外档 ⇒ 整单中止 | `task-failed` | `src/stratix-gateway/service/mission-report.ts` 的 `cancelMissionWithAudit`（取消前 `checkpointMission`） |
| `stratix_mission_cancel` 放弃出口 | running/awaiting_review 门卡住或挂载已结清 ⇒ cancelled 留墓碑 | `mission-cancel` | `src/stratix-gateway/mcp/tools/mission.ts`（abandoning 分支派发前） |
| `stratix_mission_halt` 叫停 | 任意非终态 → cancelled 留墓碑 | `mission-halt` | 同上（工具新增可选 `reason` 入参，≤200 码点，回执带 `audit` 字段） |

撤掉路径（`mission.remove`，draft/pending 从名册消失）不产生 cancelled 相位，不在审计链范围。

**自动取消触发条件表（failed 回报的处置分流，判据单源 =
`missionDispositionForTaskFailure`）**：

| 失败分类码（result.ts 前缀表，只读词表） | 处置 | 编组任务去向 | 是否取消（是否带审计链） |
| --- | --- | --- | --- |
| `workspace_unavailable` / `zero_change` / `spawn_failed` | `hold` | 留原相位（`holdMissionForInfrastructureFailure`），检查点写补救 | 否 |
| 崩溃类码 + 标注 `cli_crash_but_gates_green` | `awaiting_review` | 落待复核（崩溃改判，**双重确认**） | 否 |
| `idle_timeout` | `reassign` | `settleMissionForChannelFailure`：awaiting_review 记一次自动改道；达上限（缺省 3）落 `manualReviewReason` 转人工 | 否（不可改道时回报 `rejected`，编组不动） |
| `cancelled`（任务被人工撤） | — | 不触发连坐 | 否 |
| null（无前缀可辨） | `abort` | cancelled 连坐 | **是**（审计链 `task-failed`） |
| `rate_limited`（上游限流，**第四类运营死因**） | `abort`（分类码维的既有四值不变） | **改道回 `pending`**（可再次 confirm 重派）；零交付 / 事实判不了 ⇒ `pending`，快照成形 ⇒ `awaiting_review` | **否**（审计链 `mission_deferred`） |
| 其余词表（`timeout` / `nonzero_exit` / `cli_error` / …） | `abort` | cancelled 连坐 | **是**（审计链 `task-failed`） |

> ⚠️ 后续修订（task_1797879747092_6）：上表 `rate_limited` 一行**新增** —— 它是第四类运营死因
> （上游限流），归 `pending` 可重派、不连坐 `cancelled`；分类码维的 `abort` 四值本身**一个字没动**
> （运营死因由**上层的改道判据先拦**，见「运营死因改道」小节）。

**守卫**：`packages/task-engine/tests/mission-cancel-audit.test.ts`（正文 builder）、
`src/stratix-gateway/service/__tests__/mission-cancel-audit.test.ts`（连坐先检查点后 cancelled +
例外档零审计）、`src/stratix-gateway/mcp/__tests__/mission-cancel-audit.test.ts`
（放弃 / 叫停先检查点后取消 + 缺省原因标注 + 撤掉零审计 + 终态零孤账）。

**覆盖范围边界（残留缺口，如实记录）**：core 相位机的 decide-reject（`mission-machine.ts`
`case 'decide'` → cancelled）与 HUD「停止任务」（`src/hud/lib/command-registry.ts` 直接派发
`mission.cancel` 进 core 总线）都不经过网关工具层 —— 这两处取消入口在网关写域之外
（core / hud 为只读），只能记为 core / hud 侧后续项；HUD 侧取消审计需要 core
manager（`cancelMission`）自带落痕或 HUD 改走带审计的工具，本单不动。

## 取消语义：四个入口（task_1798237110467_6 · mission_1798089710171_23）

**问题**：2026-12-24 13:17 实证（task_1798088667236_1 → mission_1798087352066_16）：worker 开工即被
沙箱只读阻塞（零消耗），父会话 `stratix_task_cancel` 撤单后，任务被记 **failed**（原因带「已中断：」
前缀）、编组被系统自动连坐中止（cancelled 墓碑，来源 task-failed）⇒ 父会话随后带 missionId 重派被
mission_terminal 拒（只能新建编组 + confirm 再派：多 3 次调用 + 新 id + 上下文断裂）。

**为什么错**：撤单与失败是两件事 —— 撤单是「这单不要了」（父会话的判断），失败是「这单砸了」
（worker 的问题）⇒ 前者不该让编组陪葬。旧口径把「进程被杀」一律按既有失败分类落 failed ⇒
编组机读成 worker 失败 ⇒ 连坐。

| 入口 | 触发 | 任务终态 | 编组任务去向 | 审计留痕 |
| --- | --- | --- | --- | --- |
| failed 连坐 | 挂载任务真失败（非例外档） | failed | **cancelled 墓碑**（连坐） | 取消审计链 `task-failed`（先检查点后取消） |
| `stratix_mission_cancel` 放弃 | 门卡住 / 挂载已结清 | —— | **cancelled 墓碑**（放弃） | 取消审计链 `mission-cancel` |
| `stratix_mission_halt` 叫停 | 任意非终态 | —— | **cancelled 墓碑**（叫停） | 取消审计链 `mission-halt` |
| `stratix_task_cancel` 父会话撤单 | 父会话显式撤单（running / awaiting_approval / queued） | **cancelled**（既有终态，不新增状态） | **保持原相位（不连坐）⇒ 可原地重派** | 任务 output（`父会话撤单：<原因>`）+ 编组检查点（`父会话撤单（任务 cancelled）：…`）；**不进取消审计链**（编组没被取消） |

**口径三条**：

1. **父会话撤单不是连坐入口** —— `MissionCancelAuditSource` 三个既有来源（task-failed /
   mission-cancel / mission-halt）语义**一字不动**；父会话撤单只是「任务撤了，编组不动」。
2. **判据单源** —— 撤单来源 → 收尾相位 = `taskCancelSettlementOf`（packages/task-engine/src/task-cancel.ts）：
   父会话撤单 ⇒ cancelled；服务关停 / 超时收尸 ⇒ failed（既有口径逐字不变）。
   **排队取消原样**（core `task.cancel` 命令落 cancelled，output 恒为「任务在排队时被取消」）。
3. **连坐主语义不回归** —— worker 真失败（nonzero_exit / spawn_failed / verification_failed /
   write_scope_violation …）⇒ 任务 failed ⇒ 编组连坐 cancelled，逐字不动。
   `missionDispositionForTaskFailure` 只新增一档 `cancelled ⇒ hold`（编组不动），其余分类码处置一个字没改。

**原地重派的前提**：编组保持原相位 ⇒ 终态挂载闸不挡（`missionTerminalMountRejection('running')` = null）
⇒ 父会话可对**同一条**编组任务再挂一条新任务（不必新建编组 + confirm + 重派）。

**守卫**：`packages/task-engine/tests/task-cancel.test.ts`（四件事：撤单落 cancelled 无连坐 /
排队口径原样 / worker-fail 连坐不回归 / 编组 running 可原地重派）。

**接线面现状（@since task_1798245784271_1 · R3 续作 · 本节缺口已收口）**：

| 接线面 | 落点 | 现状 |
| --- | --- | --- |
| core 在办撤单入口 | `src/core/task/manager.ts` 的 `cancelTaskInFlight(taskId, reason)` | running / awaiting_approval → **cancelled**（既有终态，不新增第七态）；撤单原因进任务 output（`父会话撤单：<原因>`，文案单源 = `packages/task-engine/src/task-cancel.ts` 的 `parentCancelTaskOutput`）；成功后发 `task.cancelled`（单位忙闲同收尾链回收）。**排队取消口径原样**（既有 `cancelTask` 不动）。 |
| 网关工具意图透传 | `src/stratix-gateway/mcp/tools/task.ts` 的 `stratix_task_cancel` | 在办分支给停止原因加**判据前缀** `父会话撤单：`（`parentCancelStopReason`）⇒ app 层据此判「这次收尾是父会话撤单，不是跑砸了」；端口签名（`host.stopTask(taskId, reason)`）是既有契约，**不改签名 ⇒ 前缀即判据**。排队分支（core `task.cancel` 命令）逐字不动。 |
| service 停止/撤单收尾链 | `src/app/services/task-service.ts` | 收尾链唯一汇聚点（`failTaskWithRescue`）按判据分岔：父会话撤单 ⇒ 落 cancelled（**不走 failed 连坐**，失败专用 machinery 不跑）⇒ **编组不连坐**（编组保持原相位，可原地重派）；服务关停 / 超时收尸 / 普通停止 ⇒ 落 failed，既有口径逐字不变。`awaiting_approval` 分支同样分岔（`stopTask` ④）；`task.cancelled` 事件处理器补挂单占位释放（否则角色被永久吊在 busy）。 |
| 编组检查点留痕 | 同上（`checkpointParentCancel` → `missionReassign.checkpointMission`） | 编组检查点落 `父会话撤单（任务 cancelled）：原因=…；任务=…；操作者=driver；编组任务保持原相位（父会话撤单不连坐中止）`（文案单源 = `packages/task-engine/src/mission-machine.ts` 的 `missionParentCancelNote`）。**不进取消审计链**（编组没被取消）；`MissionCancelAuditSource` 三个既有来源一字不动。 |

**守卫（src 侧）**：`src/app/__tests__/task-parent-cancel-wiring.test.ts`（三态：显式撤单落 cancelled 且
编组不连坐 / worker 真失败连坐逐字照旧 / 撤单原因落检查点 + 普通停止仍落 failed）。
**守卫（引擎侧）**：`packages/task-engine/tests/task-cancel.test.ts`（撤单落 cancelled 无连坐 / 排队口径原样 /
worker-fail 连坐不回归 / 编组 running 可原地重派）。
**过程与缺口**：R2 见 reports/weak-model/task_1798237110467_6.md（接线面待补的缺口记录）；
R3 收口见 reports/weak-model/task_1798245784271_1.md。

## 挤出子任务读持久收尾台账（task_1797631872009_1）

名册每副本只留上限条数（缺省 MAX_MISSIONS=100），超限丢**最早收尾**的终态条
（`dropSettledMissions`）。被挤出的子任务在 missions 数组里彻底消失，而父任务聚合关单门
的「缺失仍挡门」铁律（missing 不当 done）会把父任务**永远**卡在关单门上
（实证 mission_1796617743715_1）。

**口径**：被挤出的子任务若有**持久收尾台账**记录（id + phase(done/cancelled) + 收尾时刻）
⇒ 计入已结算；台账上也没有 ⇒ 仍拒绝并点名 missing。三句话：

1. **挤出去 ≠ 没出生**：有收尾台账就是收了尾；
2. **missing 还是不当 done**：台账缺席 / 台账上没有 / 读口抛错，一律照旧挡门（fail closed）；
3. **台账不越过名册**：名册里在办的子任务照旧挡门 —— 台账只服务「名册外」的 child。

**接线（三处，各守一层）**：

| 层 | 文件 | 职责 |
| --- | --- | --- |
| core 端口 | `src/core/mission/settlement.ts` | 端口类型 + 模块级登记处（`setMissionSettlementLedger` / `getMissionSettlementLedger`，照血统守门登记处同款）；core 零 IO，落盘归注入方 |
| 门裁决 | `src/core/mission/machine.ts` 裁决版 | 名册外 child 补问台账读口；台账第三参注入（单测/嵌入显式给），缺省问登记处；两处都没有 ⇒ 行为与此前逐字一致 |
| 记账 | `src/core/mission/manager.ts` commit() | 终态迁移**落地这一拍**上报（done / cancelled）；写口在 setState 外调用（归并函数保持纯函数）；写失败不挡命令（旁路留痕，最坏后果 = fail closed，不会假放行） |
| 落盘 | `src/app/services/persistence/mission-settlement-ledger-node.ts` | `<dataDir>/mission-settlements.jsonl` 只追加；启动全量读回内存视图，读口 O(1)；坏行逐行丢弃（尾行半行补闭合重试 —— 进程被硬杀留下的没写完的行不是坏行）；写失败留 `lastWriteError` 不抛 |
| 组合根 | `src/stratix-gateway/service/task-execution.ts`（service 生产，@since task_1797635914111_1）、`src/app/main/main-entry.ts`（本地直连壳，`!remote` 分支） | `deps.missionSettlementLedger ?? createNodeMissionSettlementLedger({ dataDir, seed })`（gateway 侧照 continuationStore 同款缺省接线；seed = 当前快照里早已终态的 missions，幂等回填，已有的键不重复追加），再经 `deps.missionSettlementLedger` 注给 createTaskService 登记 |
| 登记 | `src/app/services/task-service.ts` | `deps.missionSettlementLedger` 给了才 `setMissionSettlementLedger`（渲染侧 / 单测不给 ⇒ 不登记）。**why 端口注入不吞 dataDir**：task-service 进渲染 bundle（main-entry 引它），node 落盘实现带 fs/path 静态 import —— 服务内创建会把 fs 连坐进渲染产物（client-import-graph 守卫钉死），创建上移组合根，服务只登记 |

**生产拓扑口径**：service 进程是台账唯一写者（与 world-snapshot.json 同一口径）；
台账是本单新建的，不回填则存量被挤出的子任务仍放不了行 —— 组合根（Node 侧）创建账本时用
seed 一次性补齐（missions ≤ 100 条，启动时同步做，零性能顾虑）。

**守卫**：`src/core/mission/__tests__/mission-settlement-ledger.test.ts`（真 manager + 真
dropSettledMissions 挤出路径：放行 / 挡门点名 / 在办不越名册 / 登记处两态 / cancelled 词表）、
`src/core/mission/__tests__/mission-settlement-ruling.test.ts`（裁决纯函数四象限 + 读口抛错
fail closed）、`src/app/__tests__/persistence/mission-settlement-ledger-node.test.ts`
（落盘 / 重启 / 坏行 / 写失败不抛 / 回填幂等）、`src/app/__tests__/task-service-settlement-wiring.test.ts`
（组合根接线：端口登记 / seed 回填是工厂职责 / 不注入端口行为不变）、
`src/stratix-gateway/service/__tests__/task-execution-settlement-wiring.test.ts`
（R2 生产接线守卫：组合根缺省即节点实现 + 落盘产物在位 / seed 回填 + 重启幂等 / 显式注入优先）。

## 聚合门收敛语义：cancelled 视为已结算 + supersededBy 回挂（task_1797652285353_5）

旧口径里父聚合门把 cancelled 当「未完成」，双轨门在 task_1797194520324_7 用 core
裁决版修过一次，但读回面（gateway aggregation）当时吃的是包函数证据口径 —— 同一个父
任务「读回说挡门、关单却放行」；且返修按纪律立新单（R2 模式）后，被叫停的旧单没有
语义回链，证据列表永远点名旧单 id，父门证据与真实进度脱节（实证本单现场）。

**口径**：cancelled 是合法终态（叫停 ≠ 还在办）；带返修回挂的 cancelled 按
替代单链收敛。三句话：

1. **叫停 ≠ 还在办**：cancelled（无回挂）视为已结算 —— 不挡门，显式单列
   `cancelledChildIds`（证据如实分账，审计读回仍看得见它，不静默吞掉）；
2. **回挂不是橡皮图章**：cancelled 带 `supersededBy` 时沿替代单链收敛（深上限
   `MAX_SUPERSEDED_CHAIN_DEPTH=5`）—— 链尾 done ⇒ 收敛；断链 / 悬空 / 替代单在办
   ⇒ 照旧挡门并点名最深下一跳（fail closed）；无回挂的 cancelled 走第 1 条单列；
3. **判据单源**：收敛判据只有一份（包函数 `convergeParentChildMissionPhase`），
   读回面与关单面吃同一函数的两个出口（证据口径 / 裁决口径）；core 台账兜底
   （missing 不当 done）不变，台账仍不越过名册。

**接线（四处，各守一层）**：

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 判据 | `packages/task-engine/src/decomposition.ts` | `convergeParentChildMissionPhase`（链收敛，语义出处 = LRA manager「cancelled 算已结算」注释）+ `evaluateParentMissionCompletion`（cancelledChildIds 显式分账 + 两个列表保序去重） |
| 类型 | `packages/task-engine/src/types.ts` | `MissionView.supersededBy`（@since 本单） |
| core 兜底 | `src/core/mission/machine.ts` | 裁决版降级为「台账兜底层」：吃包函数结论，只剩 missing 的台账补查 + cancelled 结算吸收，透传 `cancelledChildIds`；`manager.ts` 口径注释下沉回包 |
| 读回 | `src/stratix-gateway/mcp/tools/mission.ts` | aggregation 换吃裁决版 `evaluateParentMissionCompletionWithSettlementRuling`（与关单同源，修死角）；序列化加 `cancelled_child_ids`；children 投影加 `superseded_by`（缺省即无键） |

**守卫**：`packages/task-engine/tests/decomposition.test.ts`（cancelled 结算单列 /
链收敛 / 断链悬空 fail closed / 替代单在办点名 / 去重）、
`src/core/mission/__tests__/mission-settlement-ruling.test.ts`（台账四象限不变 +
回挂链放行 / 替代单在办挡门两例）、
`src/core/__tests__/mission-aggregation-settled.test.ts`（Pin A 翻转为「证据如实
分账、结论一致放行」+ 读回与关单同源 + 真 manager 回挂关单 / 拒关点名替代单）、
`src/stratix-gateway/mcp/__tests__/mission.test.ts`（aggregation 分账断言：
running/missing 进 incomplete、cancelled 进 cancelled_child_ids + superseded_by
读回投影）。

**覆盖边界（如实记）**：写侧命令面（runtime 的 `superseded_by` 入参 / MCP 回挂命令）
**另立一单**，本单只落读侧 —— 回挂标注当前由读侧消费面直接吃 `MissionView.supersededBy`
字段（测试里经 store 注入模拟）。不违背既有条款：取消审计链照旧留痕（`cancelledChildIds`
反而是给审计多开了一个显式读口）；收尾台账兜底只服务「名册外」，语义下沉后词表不变。

## 聚合放行：decompose 父单读面落待复核（task_1797656063636_3）

decompose 拆出的父单**名下没有任何角色任务**（收口任务挂的是子单各自的 mission id，
不在父单上）—— 子单全部结算后，没有任何既有通路替父单搬家（角色任务完成回报挂在
子单 id 上，父单永远等不到「名下任务都结算了」的信号），父单只能停在 running。
本单把放行挂到**读面**（stratix_mission_status）：有人看板的这一刻，聚合门全绿的
父单受控推进到 awaiting_review；复核后仍走显式 stratix_mission_complete 关单。

**口径**（三句话）：

1. **放行 ≠ 关单**：聚合门全绿（裁决版 `allowed=true`，cancelled 子单已按 R3 语义
   结算单列）的无角色任务父单，从 running 受控推进到 **awaiting_review** ——
   落点与角色任务完成回报的自动收尾相同（core `settleMission`，同一条相位机）；
   done 仍只认显式 `stratix_mission_complete`，收口惯例的语义不改；
2. **触发时机 = 读面、读快照之前**：`stratix_mission_status`（单条 / 列表同一路）
   在读回执状态快照**之前**触发聚合放行，回执如实反映 awaiting_review 新相位 ——
   与血统惰性重评（mission_1797347877314_48 · R3）同款纪律：读路径写相位是
   显式声明的例外，工具描述里两个例外并列写明；
3. **缺省缺席、判定同源、条数有顶**：宿主不挂窄口 ⇒ 整路缺席（读路径行为与此前
   逐字不变）；判定吃 core 的裁决版 `evaluateParentMissionCompletionWithSettlementRuling`
   （与 `completeMission` 落库前的守门同一函数 —— 读回与放行同源）；一次看板调用
   最多放行 `MAX_AGGREGATE_SETTLES_PER_STATUS_CALL = 8` 条（其余留给下一次看板）。

**接线（四处，各守一层）**：

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 端口类型 | `src/stratix-gateway/mcp/types.ts` | `MissionAggregateSettler = Pick<MissionManager, 'settleMission'>`（窄口：判定 / 相位机 / 幂等口径全在 core）+ host 可选端口字段（缺省不挂 ⇒ 缺席） |
| 组合根接线 | `src/stratix-gateway/index.ts` | `missionAggregateSettler` 窄口常量（`service.mission.settleMission`），公共端点与副驾端点**同一个实例** |
| host 装配 | `src/stratix-gateway/mcp/context.ts` | `CoreMcpHostOptions.missionAggregateSettler?` → host 对象条件挂载（缺省不挂这个键） |
| 读面触发 | `src/stratix-gateway/mcp/tools/mission.ts` | `settleParentsOnAggregation`（挑单：单条只看点名条 / 列表创建时间倒序；过滤：`phase === 'running'` + 带 `decomposition` + 名下无角色任务；判定：裁决版；逐条 try/catch，单条失败不炸看板） |

**惯例收口任务兼容（幂等论证）**：「收口任务挂父单 id」的既有惯例下，收口任务的
completed 回报先经 mission-report 通路 settle 父单 ⇒ 父单已在 awaiting_review；
读面触发即使再扫到这条父单，`settleMission` 对 awaiting_review **幂等直返**
（相位机 `settle` 迁移只认 running），不回退、不产生第二次放行 —— 两条通路天然兼容。

**守卫**：`src/stratix-gateway/mcp/__tests__/mission-aggregate-settle.test.ts`
（①全子 done 读后父单 awaiting_review、回执如实反映；②挡门子单 pending/draft
维持 running；③cancelled 单列放行 + `cancelled_child_ids` 分账不回归；
④awaiting_review 再读不回退不重复推进；⑤无端口宿主行为逐字不变）。
背景链路回归：`mission-aggregation-settled`（core 裁决口径）与
`mission-lineage-reeval`（同款读面惰性纪律的先例）。

## 运行态失联必达（结构化失联事件契约 · A1/A2/A3）

> 收口单：task_1797649836465_30（mission_1797645371664_30 · 子任务 `docs-regression`）。
> 本节把「运行态失联必达」①②③三单的**交付行为**写成治理口径。
> **本节零业务代码改动** —— 判据、阈值、字段仍以代码为单一事实源（下方每条都给出落点文件），
> 本节只负责「口径写在哪、边界在哪、谁与谁不重复」。

### 失联（lost contact）的口径

**失联**：子 agent 任务处于 `running` 相位，但**派发方已无法从任何信号面确认它还活着**。
可观测的坐实现场只有三类 —— 非活动超时（`timeout`）、连续多个巡检拍无进展（`stalled`）、
task_run 会话已断 / 已关（`session_vanished`）。

**探测器只观测 + 通知，不处置**：任务相位（`running → failed`）归执行环 / 传输层看门狗
（空闲判死已有 `idle_timeout` 分类码）。失联面只回答一件事：**派发方知道它的子 agent 失联了没有**。

### 判据层的活性让位（事件流静默 ≠ 失联）

**口径（一句）**：判据①到点时若**执行体仍在跑**（app 层 `taskExecutionSite` 的活证据）**且**任务自带
`idleTimeoutMs`（传输层看门狗用**同一把尺**武装着、裁决有界），本拍**不判 timeout** ——
活动锚刷到判定时刻（**idle 从新锚起算**），判死**让位**给执行层看门狗；
否则（执行体不在 / 判不了 / 任务没带尺 / 刷不了锚）**照旧判死**。

落点（判据单源，判据层与处置层共用同一份裁决）：
`src/stratix-gateway/service/probe-dispatch.ts`（`verdictDefersForLiveExecution` / `hasExecutionIdleRuler`）
与 `probe-dispatch-disposition.ts`（落锤前最后一道闸）；接线在 `boot.ts`
（活性读口 = app 层 `taskService.taskExecutionSite`，不另造一套「算不算活着」）；
总闸 `STRATIX_PROBE_EXECUTION_LIVENESS_GUARD`（缺省 = 护栏生效；显式关 ⇒ 行为逐字回到护栏之前）。

**why（真机三案 · 冤杀）**：`task_1798456908341_1`（尺 300s，gap 300.024s）、
`task_1798459232087_12`（尺 900s，gap 901.024s）、`task_1798464414824_1`（尺 900s，gap 919.761s）——
worker 当时正在跑全量 jest（365s+ 无输出）⇒ 事件流静默 ⇒ idle 尺到点 ⇒ 网关这条路径先把
**活着的 worker** 落了 `failed`（传输层看门狗此刻正按忙树证据顺延 ⇒ 两条路径打架，网关这条赢了）。
⇒ 让位的前提是**移交**而不是**弃权**：执行层持同一把尺、且它的裁决有界
（忙树豁免连坐上限 / 静默预算 / 零产出连坐 / 硬超时都在它那条链上）⇒ 网关让位不丢判死能力；
反过来，任务没带尺（传输层可能压根没武装看门狗）⇒ 网关**不让位**（判死权不外流）。


### 结构化失联事件契约

落点：`src/stratix-gateway/service/probe-dispatch.ts`（`LostContactKind` / `LostContactEvent`）。

**类型枚举**（事件 `type` 字段的取值域，逐一对应三类判据）：

| type | 判据 | 成立条件 | 边界 |
|---|---|---|---|
| `session_vanished` | 判据③ | 任务仍 `running`，其 task_run 会话 `status ∈ {interrupted, closed}` | 会话**缺失**（还在建）**不判**本类；当场坐实，不等静默计数 |
| `timeout` | 判据① | `detected_at - last_activity_at ≥ 阈值` | 阈值取「任务自带 `idleTimeoutMs ?? timeoutMs` → 配置面 → 缺省常量」 |
| `stalled` | 判据② | 连续 `stalledSweeps` 拍观测值无推进 | 推进 ⇒ 计数清零；与①的「单次跨阈值」不是一回事（静默一拍可能只是巡检周期比活动间隔长） |

**字段定义**：

| 字段 | 类型 | 口径 |
|---|---|---|
| `task_id` | `string` | 任务号（`CharacterTask.id` 原样） |
| `type` | `LostContactKind` | 失联类型（上表三值） |
| `last_activity_at` | `number \| null` | 最后活动时刻（epoch ms）。来源优先级：**活动埋点 → 会话 `lastEventAt` → 任务 `startedAt` → null** |
| `detected_at` | `number` | 探测到失联的时刻（本拍巡检的时钟读数） |
| `detail` | `string` | 一句话判据回放（人话） |
| `character_id` | `string?` | 承接角色（任务上必有，原样带过） |
| `session_id` / `session_status` | `string?` | **仅判据③带会话现场**，其余场景省键（缺省不编造） |

**三条纪律**（写进口径，钉在源码注释与用例里）：

1. **首拍只登记观测基线，不判定**（含 `session_vanished`）—— 开机先看清世界再说话，第二拍起才出事件；
2. **同任务同型，进程生命周期内只直投一次**（防刷屏）；任务离开 `running` ⇒ 观测台账清行；
3. **直投语义**：进程内**同步直调**派发方 sink，**不走事件总线 / `pushNotice` / 任何排队面**
   （集成用例的排他断言：`store.getState().notices` 零新增）。

**投递失败面**：同拍内指数退避重试（`base × 2^(n-1)`，尝试次数可配）→ 超限落**死信台账**
（append-only jsonl，滚动保尾；行形状 `{ dead_lettered_at, attempts, error, event }` ——
**失败不清洗**：事件本体原样进 `event` 键，谁投失败过台账里永远查得到）。
未配落盘目录时只进日志口（如实喊一声，**不假装有台账**）。

### 阈值缺省值与配置入口

落点：`src/stratix-gateway/service/probe-dispatch-config.ts`
（`resolveLostContactProbeConfig({ config, env, logger })`）。
优先级 **显式入参 > 环境变量 > 缺省**；非法 env 值 = **没配置**（不猜）+ 逐条告警；
**全空 ⇒ 返回 `undefined` ⇒ boot 不起探测器（缺省零变化，行为与现状逐字一致）**。

| env key | 缺省常量 | 缺省值 |
|---|---|---|
| `STRATIX_PROBE_ENABLED` | —（不配 = 随其它键） | `1/true/yes/on` 开；`0/false/no/off` 关；其它**不猜** |
| `STRATIX_PROBE_SWEEP_INTERVAL_MS` | `PROBE_SWEEP_INTERVAL_DEFAULT_MS` | `60_000`（min 1，allowZero） |
| `STRATIX_PROBE_INACTIVITY_TIMEOUT_MS` | `PROBE_INACTIVITY_TIMEOUT_DEFAULT_MS` | `600_000`（锚 `DEFAULT_TASK_TIMEOUT_MS` 缺省任务超时口径） |
| `STRATIX_PROBE_STALLED_SWEEPS` | `PROBE_STALLED_SWEEPS_DEFAULT` | `3`（连续 3 拍无推进才报） |
| `STRATIX_PROBE_DELIVER_MAX_ATTEMPTS` | `PROBE_DELIVER_MAX_ATTEMPTS_DEFAULT` | `3`（首次 + 至多 2 次重试） |
| `STRATIX_PROBE_DELIVER_BACKOFF_BASE_MS` | `PROBE_DELIVER_BACKOFF_BASE_MS_DEFAULT` | `1_000` |
| `STRATIX_PROBE_DEAD_LETTER_MAX_LINES` | `PROBE_DEAD_LETTER_MAX_LINES_DEFAULT` | `500` |
| `STRATIX_PROBE_EXECUTION_LIVENESS_GUARD` | —（不配 = 护栏生效） | `1/true/yes/on` 开（缺省同值）；`0/false/no/off` 关；其它**不猜** |

另有两个**非 env** 常量：`PROBE_DEAD_LETTER_FILE_DEFAULT` = `probe-dispatch-dead-letters.jsonl`；
`PROBE_ACTIVITY_LEDGER_MAX_ENTRIES` = `512`（进程内活动台账上限）。
数值口径严格十进制整数，越界 / 非法 = `undefined` 不猜（**不散落魔法数** —— 缺省值必须以
「有文档注释的配置面常量」落地）。

**接线**：`src/stratix-gateway/index.ts` 用 `resolveLostContactProbeConfig({ config, env: process.env, logger })`
产出配置，经 `GatewayServiceOptions.lostContactProbe` 传给 `src/stratix-gateway/service/boot.ts`；
boot 侧「给了配置且给了 `dataDir`」才起探测器（死信台账要落 `<dataDir>/`；没有落盘面 = 够不着「必达」的台账兜底）。

### A1 / A2 / A3 三条验收措辞

**A1 —— 失联必达**（① probe-dispatch）：三类失联场景**各至少一例**可判别的事件产出；
事件**直投必达**（同步可达、不经排队面）；阈值缺省值必须落在**有文档注释的配置面常量**上，
且**缺省零变化**（不配置 ⇒ 不起探测器 ⇒ 行为与现状逐字一致）。

**A2 —— 终态保真**（② board-fidelity）：**库里已是终态、core 还停在活态 ⇒ 取库里的终态**
（终态单向：终态不可迁出，反向「core 终态 + 库里活态」不在此裁决范围，仍按 core 相位优先）；
**相位只由权威 `status` 决定**，残留活动（孤儿 shell）**只进附注，永不改写相位**；
收不掉的孤儿**显式标注「非任务活动」**，**绝不写「已回收」**。

**A3 —— 查证清单**（③ report-checklist）：「无运行中任务」这句话**必须是机器查证过的结论** ——
缺任一查证清单（agent list 快照 / 子进程枚举）⇒ **拒绝产出汇报**（类型上就没有正文，
不是靠自觉）；查出了进程还报「无」⇒ 结论改为 `running_detected`。
「查不了 ≠ 没有」：枚举工具不可用（`(pgrep unavailable)`）算**缺清单**。

### 与启动对账（`reconciled_after_restart`）的关系：启动对账不重做，运行态缺口由本波补齐

| 面 | 触发时机 | 判据 | 失败分类码 |
|---|---|---|---|
| **启动对账**（既有，§9.6 谱系 · mission_1797149277367_32 / 合并 45df48a9） | 进程**开机** | 只认 `running` / `queued` 两类孤儿：`running` 行证据齐全（session + 工作区 + `restartResume` 标记且在续接窗内）转 `queued` 交给既有泵续接，任一缺失落 `failed`；`queued` 行按「角色没了 / 副本没了 / `restartResume` 超窗或不一致」三分流 | `reconciled_after_restart`（人话前缀「重启对账判死」+ 对账时刻 + 逐条死因） |
| **运行态失联探测**（本波 ①） | 进程**在跑**期间，周期巡检 | `timeout` / `stalled` / `session_vanished` 三判据 | **不改相位**（只通知）；处置归执行环 / 传输层看门狗 |

**两条面不重复判、也不互相改写**：启动对账管「进程已经换过一代」的行；失联探测管「当前这一代还活着
但已经没声了」的任务。交集处（会话已断 ⇒ 任务被判死落 `reconciled_after_restart`）**归启动对账那一侧**。

**启动对账不重做**：`reconcileOrphanedTasks` / `restartResumeEvidenceGaps`
（`src/app/services/persistence/instance-loader-node.ts`）、`reconcile-death-channel.ts`、
`RESTART_RECONCILED_FAILURE_CODE`（`packages/task-engine/src/result.ts`）**一字未改**；
本波只补「进程不换代的运行态」那一段缺口。

**§9.6 的位置说明（如实记录）**：§9.6「启动对账分流」那一行（2026-12-13，`docs(governance): §9.6 补启动对账分流行文`，
commit `4da4dc54`）随本文件之后的**整体重写**（commit `d1842de5` —— 本文件改为「编组任务治理（收尾口径）」）
而**不再保留在正文里**：现行版本没有 §9.x 编号小节，全文按主题分节。
本节按**代码事实**复述其语义（不臆造、不凭记忆补写），并把它与本波运行态口径接上；
**没有借这次补写的机会改动启动对账的判据或分类码**。

### ①②③ 交付对账

| 波次 | 内容 | 报告 | 关键用例 | master 合并 commit |
|---|---|---|---|---|
| ① probe | 失联探测与显式事件直投 | `reports/weak-model/task_1797645439789_15.md` | `src/stratix-gateway/service/__tests__/probe-dispatch.test.ts`（21 例） | `3fa97423` |
| ② board-fidelity（R2） | 看板 / agent list 终态保真 + 孤儿 shell 台账与回收 | `reports/weak-model/task_1797648174101_24.md` | `src/app/__tests__/task-shell-ledger.test.ts` + `src/app/__tests__/task-envelope-phase-fidelity.test.ts` + `src/hud/__tests__/task-status-line.test.ts`（合计 25 例） | `535bdc6d` |
| ③ report-checklist | 无任务汇报强制查证清单 | `reports/weak-model/task_1797645452082_19.md` | `src/core/needs-you/__tests__/report-checklist.test.ts`（15 例） | `eff16a3b` |

**② 的链路（R1 作废 → R2 重落地，如实记）**：R1 = mission_1797645371664_28 / task_1797645446676_17 ——
交付完整、验证 exit 0，但**报告写在 `reports/board-fidelity/`**（合同只许 `reports/weak-model/`）
⇒ **写域违规，整单作废**（该 commit `6bc41722` 不在 master 血统上）。
R2 = mission_1797648141956_39 / task_1797648174101_24，按合同推荐路径 `git cherry-pick 6bc41722`
把上轮实现重落地，只做两处改动（报告 `git mv` 到合规路径 + 补一条「真实孤儿 → 台账 → 状态行」端到端断言链），
合并 commit `535bdc6d`（内含 `d165847b`）。⇒ **② 的行为以 `535bdc6d` 为准**。

**计数差异（如实记）**：③ 的合并 commit 标题写「report-checklist 22 例」，
而③交付报告 §4.1 的机器输出是 **`Tests: 15 passed, 15 total`** ⇒ 以机器输出 15 为准。

### 遗留接线点（如实记，不粉饰「已补齐」）

本波补的是**机制与口径**，三单各自的**生产接线仍有缺口**（读口事实，非推测）：

| 缺口 | 现状 | 落点 |
|---|---|---|
| ① 活动埋点口 | `createProbeActivityFeed()` 在 `boot.ts` 创建，但**未传进 `createLostContactProbe` 的 deps** ⇒ `timeout` / `stalled` 实际退化为「会话 `lastEventAt` → `startedAt`」口径 | `src/stratix-gateway/service/boot.ts`（装配处） |
| ① 执行环埋点 | `activityFeed.mark()` **全仓无调用点**（输出活动事件在 WorldEvent union 里不存在） | 执行环 / 传输层（总线改动权限面） |
| ② 台账登记 / 结算 / 巡检 | `taskShellLedger.track()` / `settle()` / `createOrphanShellRoutine()` **生产无调用点**（只有 `annotationFor` 被 `task-result-node.ts` 用上）⇒ 孤儿 shell 的登记与回收例程**当前不跑** | 组合根 / transport 侧 |
| ③ 查证清单调用方 | `buildNoRunningTasksReport` / `parseReportChecklist` / `buildReportChecklistCommand` **全仓无生产调用点**（生成层契约已在，产出路径未接） | service 侧装配面 |

⇒ **口径层结论**：机制面三条验收措辞（A1/A2/A3）已成立并有用例钉住；
**「运行态失联必达」在生产链路上是否真的必达，取决于上表四个接线点是否补上** —— 本节不把它们记成已完成。

## 代位拒收：completed 交付的裁决面开口（task_1797772843838_10 · 方案 A 定稿）

> 场景：复核 / 审计角色的父会话要否定一条**已经交付（completed）**的角色任务 —— 而它**不是**
> 该项目的活跃 driver。此前工具面对 completed 说不出「不」：`stratix_task_reject` 只认
> awaiting_approval（计划面），`fail` 动作被状态机「终态一律拒」（历史不改写）挡死。

### 方案取舍：任务侧照实 failed，编组侧走既有连坐 abort，**不直连 cancel**

- **任务侧**：交付照实落 `failed`（`rejectedBy` 落契约 —— 谁拒的有据可查），失败原因正文以
  `PROXY_REJECTED_FAILURE_PREFIX`（「父会话拒收」）开头 ⇒ 分类码 `proxy_rejected`。
- **编组侧（方案 A 的核心收敛）**：`proxy_rejected` **不在** `HOLD_ON_TASK_FAILURE_CODES`
  （模块私有名单：workspace_unavailable / zero_change / spawn_failed）、非 idle_timeout、
  非 CLI 崩溃类 ⇒ `missionDispositionForTaskFailure('proxy_rejected', null)` = **`abort`**
  ⇒ 既有 task.failed 连坐链（task-service onMissionSettled → mission-report
  settleMissionFromTaskReport → `cancelMissionWithAudit`，source=`task-failed`）自动把带
  mission_id 的编组任务带去 cancelled。**工具面不直连 cancelMission / checkpointMission**
  （曾误写直连分支，已完整删除）：连坐审计只认 task-failed 这一条路，另开直连会分裂审计链。
- **拒收方身份留痕位置**：output 正文（「拒收方=…；活跃 driver=…」尾注）+ 回执
  （`rejected_by` / `active_driver`）+ 任务契约字段 `rejectedBy`。连坐审计 source 恒为
  `task-failed`（代位拒收不另造 source）。

### 豁免判据唯一出处

`isProxyRejectionExempted`（`packages/task-engine/src/worker-result.ts` 纯函数）：
**status=completed + 项目有显式接管过的活跃 driver（updatedAt 非 null，缺省占位不算）+
调用方不是该活跃 driver** —— 三边同时成立才豁免。awaiting_approval 的计划驳回**永不豁免**
（那是给执行者的可修订机会，身份纪律一字不松）——名册之内（authorize 放行）照旧走计划驳回。

### 状态机的受控开口（唯一终态间迁移）

`proxyReject` 动作（`packages/task-engine/src/task-machine.ts`）：**只认 completed、只进
failed、不回活态**。「终态不可迁出」的既有安全论证（task-result-node.ts 终态保真裁决依赖它）
说的是**终态不回到 queued/running** —— 本动作终态→终态，论证不破坏；终态总闸
（历史不改写）为它开唯一例外，边界由状态机裁决，manager 只管管道（`TaskManager.proxyRejectTask`
：task.failed 事件 + warn Notice + 单位忙闲回收，与其它收尾同一条 transition 管道）。
**代位拒收落 failed 同样触发 exp/taskSession 终态链**（语义正确：任务确实终结了）。

### 工具面落点与端口

`stratix_task_reject` 守卫命中豁免 ⇒ 代位分支：reason 可选（缺省落默认标注不硬拒 ——
入口硬拒会打死「验证通过但复核说不行」这条最短的诚实路径；上限 200 码点），
经 `host.taskWriter.proxyRejectTask` 窄口端口落库（`createTaskManager` 纯构造，缺端口 ⇒
internal_error 绝不「在 MCP 层改状态」），回执带 `substitute: true` + 拒收方/活跃 driver +
`poll` → `stratix_task_status`。

### 写范围核定（R2 返修 · task_1797779083254_29）

上一轮 task_1797772843838_10 交付被 G2 判 write_scope_violation：管道侧 `src/core/task/manager.ts`
（`proxyRejectTask` 接口声明 + 实现，经 `transition` 走与其它收尾同一条管道；`rejectTask(taskId, options?)`
透传 `by` 落 `rejectedBy`）当时不在原合同写范围内 —— 定性为**合同漏域**（非逻辑错误，原编组已
cancelled）。本单 R2 合同把该域核定并入：`src/core/task/manager.ts` 已在合同内，两笔保全提交
（`7cf81dc4` 合同内 WIP + `fbfe01fa` 管道残留）的内容按原样落地，未改动任何已保全的实现。

## running 相位的占坑语义与 withdraw 放行条件（task_1797796910300_1 → task_1797798586612_13）

> 场景：`stratix_mission_confirm` 是 **decide+start 合并迁移**（pending → confirmed → running
> 一拍落地）。当 start 被车道熔断拒（spawn_failed 等），decide 已生效、派单从未落地 —— 编组任务
> 停在 `running` 且名下零挂载。旧口径「撤回只认 confirmed」让这条单既派不出（零挂载没有可重派的
> 活儿）又撤不回（相位不对），白占一个在制名额。

### 占坑语义（WIP 计数真相源）

- 在制名额数的是 **confirmed / running** 两相位（core 侧 `buildWipOccupancy` 的
  `isWipCountedPhase`，引擎侧 `buildMissionQueue` 的 `inProgress`，两处口径一致、用例钉死）；
- 占用理由按「最强的活儿信号」分级（`src/core/mission/wip.ts` 的 `occupancyReason`）：
  在跑（active_work）> 待批准 > 排队 > **没派（not_dispatched = 零挂载，名额白占）** > 全收尾
  （settled_not_closed）；
- `not_dispatched` 在 confirmed 上只该是 confirm→start 之间的一瞬；它停在 **running** 上不消失，
  就是本节要解的僵尸坑。

### withdraw 放行条件（裁决表单源）

`missionWithdrawDecision`（`packages/task-engine/src/mission-machine.ts`，@since
task_1797796910300_1）是唯一裁决表，core 的 manager 只喂事实（`findUnsettledMissionTasks`
计数，判据单源 `isTerminalTaskStatus`）不另写相位规则：

- `confirmed` → 放行（与挂载无关 —— 挂载守门另行在 manager 拦）；
- `pending` 且 `mountedTaskCount === 0` → 放行（@since task_1798201273578_35：建单后未派工
  —— 见下节「pending + 零挂载的 withdraw」）；
- `running` 且 `mountedTaskCount === 0` → 放行（派单从未落地：没有活儿在跑，回退不叫停任何
  工作 —— 与 defer 的 running→pending 同一条既有回退边）；
- `running` 且有挂载 → 拒（`withdraw-mount-not-settled`：已开工的活儿不跟着回退，归
  `stratix_mission_halt` / 逐条 `stratix_task_cancel` 收尾的领地）；
- `pending` 且有挂载 → 拒（@since task_1798201273578_35：与 running 同一条纪律 —— 名下有
  活儿就不许撤，挂载守门在 manager，`withdraw-mount-not-settled`）；
- 其余相位 → 拒（`illegal-transition`：draft 没确认过可撤；awaiting_review / 终态各有收口）。

manager 缺事实按未结算 fail-closed（宁拒不放）：放行 running / pending 回退必须有意核过挂载账。

### 对 WIP 计数的影响

放行的撤回是 `running → pending` 的**可逆**回退（不进终态、不留墓碑、不甩检查点旧账）：
pending 不计在制 ⇒ 名额**立即释放**，单据回 ready 队列，`stratix_mission_confirm` 可再次派单
（占坑理由 `not_dispatched` 随之消失）。检查点留痕「已撤回确认（… → pending，可再次确认）」，
来龙去脉可查。工具面 `stratix_mission_withdraw` 只发 `mission.withdraw-confirm` 命令，回读核对
before/after 相位 —— 挂载驱动的拒绝与相位拒绝在回执文案里分流，不把拒绝误报成成功。

### pending + 零挂载的 withdraw（task_1798201273578_35）

> 缺口（真机：`mission_1798087854415_7` 一类**纯报告类单由父会话代跑**）：pending 相位上
> 这类编组单名下**没有任何挂载任务凭据**（口径 B：pending 的编组任务不可被挂 `mission_id`
> 角色 ⇒ 零挂载 = 从未派工），而 `stratix_mission_complete` 只认 awaiting_review ⇒ 这条单
> **既关不掉、也撤不回**（死路）；旧口径逼父会话「confirm 占 WIP 再 withdraw」两步绕 ——
> 两步回原地（等于没走），在制名额白占过一轮。

**口径**：pending 且零挂载（建单后未派工）⇒ withdraw 放行，落在既有 `cancelled` 相位
（撤单留墓碑：这条单建了但从未派工、被撤了）。判据单源仍是 `missionWithdrawDecision`
（core 的 manager 只喂 `findUnsettledMissionTasks` 计数，不另写相位规则）；相位机
`applyMissionAction` 的 `withdraw-confirm` 分支按出发相位选落点：pending → cancelled，
confirmed / running（零挂载）→ pending。

- **why 落 cancelled 而非 pending**：pending 上没有「决定」可收（确认都没发生过）⇒ 撤回它
  = 撤单本身；相位不动（pending → pending）等于什么都没发生（complete 仍 illegal-transition、
  工具仍拒）⇒ 死路照旧。撤单要有落点。
- **why 不是 done**：done 认「复核后的显式关单」（`complete` 动作 + 关单守门：需求门 /
  交付血统门）—— 撤回不该绕开那套门。
- **why 有挂载仍拒**：与 running 同一条纪律 —— 名下有活儿就不许撤（挂载守门在 manager，
  拒绝码 `withdraw-mount-not-settled`）。
- **why 缺事实按拒**：pending 分支同样 fail-closed（没喂 `mountedTaskCount` = 账未结清）。
- **不动的**：confirmed / running / awaiting_review 的既有语义一字不改；相位词表不加字
  （`cancelled` 是既有词，`MissionPhase` 仍是 7 个取值）；`draft` 仍拒（从未开工的单要撤
  走 `stratix_mission_cancel` 的 remove 口径：从名册消失、不留墓碑）。

**已知缺口（本单写范围外，如实记）**：相位机放行了，**core 与工具层还没跟上** ——
① `src/core/mission/__tests__/mission-withdraw.test.ts` 现有用例断言「零挂载的 pending 撤回
⇒ null + illegal-transition」，语义一改它必红，需随本单改口径；
② `src/stratix-gateway/mcp/tools/mission.ts` 的 withdraw 回读闸写死「起点只认 confirmed /
running」（`after.phase !== 'pending' || (before.phase !== 'confirmed' && before.phase !==
'running')`）⇒ pending 起点在工具面仍抛 `illegal_transition`，改法是回读闸放行 pending
起点并给回执分流文案；③ core 侧撤回留痕文案写死「已撤回确认（confirmed → pending，可再次
确认）」，pending 起点这句是假的，且终态拒追加检查点 ⇒ 留痕须改成先检查点后 commit（与 harvest
同序）。以上三处已走合同提问回路等回执；未获授权前本单一个字不动。
## confirm 的在制容量门（task_1798217040044_35）

> 场景：调度泵与 `stratix_mission_ready` 都认 missionWip 上限（task_1797184030939_47 落的
> 策略段），但 **confirm 这条路没有闸** —— 人在 UI 上点确认（或自动化走 core 命令总线），
> 同一副本的在制占用就能被点到超限。闸门装在 core 的 decideMission：overBudget 既有分支
> 之前，只拦 `decision === 'accept'`（撤单永远允许 —— 与依赖门同一铁律）。

### 判据：投影占用超限才拒

- **占用**：`buildWipOccupancy` 的 count（confirmed / running，按副本过滤 —— 与上一节
  「占坑语义」同一真相源）；
- **拒线**：看**决策落地后**的投影占用 `projected = count + (候选已计数 ? 0 : 1)`，
  `projected > limit` 才拒 —— 落地后恰好占满放行，超出才拒，与网关预检同一句边界；
- **自占不叠加**：候选已在计数相位（重确认 / token 超阈的显式二次放行 confirmed → running）
  就不重复计自己 —— 它占的名额第一次 confirm 就占了；pending / draft 候选才是真的要挤进
  一个新名额。判据单源 `missionWipCapacityDecision`（`src/core/mission/wip-gate.ts`）。

### 上限读口：三段链，缺省休眠

manager 取上限的顺序：构造参数 `wipLimitReader` → 模块级登记处（`setMissionWipLimitReader` /
`getMissionWipLimitReader`，组合根在 boot 时登记
`(instanceId) => resolveMissionWipLimit(policy, instanceId)` —— 与 `stratix_mission_ready`
读**同一份**调度策略快照，逐实例覆盖 → 全局 limit → 缺省 2）→ 都没有 ⇒ **闸休眠**：放行一切，
confirm 行为与未装闸前逐字一致。

why 缺省休眠而不是缺省 2：闸装不装是**组合根的接线责任**，core 缺省硬判会把无策略部署与
既有链路打死；读口返回非有限数 / 负数同样视为休眠（坏值不放闸）。

### 拒绝面

新码 `mission-wip-limit-reached`（command `mission.confirm`）：零 commit、零部分推进
（相位原样落回 pending），Notice 播报当前占用/上限 + 占用者短码（最多 3 条）——
下一步是收尾 / 叫停一条**在办**任务，不是删单也不是等相位。

why 装在 core 而不是只靠网关预检：网关预检挡得住 MCP 面，挡不住走 core 命令总线的其它
入口（自动化 / 未来组合）；core 门与网关预检读同一份上限、同一句拒线，两面不打架。

## units 记名判据与跨车道 assign 语义（task_1797856647383_22）

> 判据的**权威出处**在 [UBIQUITOUS-LANGUAGE.md §2a](UBIQUITOUS-LANGUAGE.md)（「编组单位名单
> （units）」词条）；本小节是治理面的同一口径复述 + settle 建议的落点，两处不自相矛盾。

### units 是记名，不是派单闸

- **建单记名**：`stratix_mission_create` 的 units 入参归一成 `unitIds` 随 `mission.create` 落库，
  core 对账（去重 / 剔未知单位）；名单同步到 `units[].missionId`，让「已指派」在单位侧可见 ——
  可见性需求，不是约束需求；
- **派单不校验名单**：`stratix_task_assign` 挂 `mission_id` 只查存在性与相位（pending 拒，
  `mission_pending_not_confirmed`）；承接角色与 units 名单的关系 core 完全不裁决；
- **名单只影响两处偏好**：派单面的按池均衡优先同编组名单（unit-balance），通道病自动改道
  按 `unitIds` 顺序选人（mission-machine 的 `nextAutoReassignUnit`）—— 偏好与候选序，
  不是闸门；
- **名单可改，但只在 `draft` / `pending` 相位**（@since task_1798080315930_23）：`stratix_mission_update`
  的 `units` 入参（**替换**语义）把名单换掉 —— 运营死因（上游限流 / 车道故障）重派换车道的正路
  （名单钉死了点名角色时改道一律不许，见 §「改道授权」）。口径：
  - 落点是 **core 世界态**（`mission.assign` 命令），不是工具层账本 —— 名单的真相只有一份
    （`mission.unitIds`）：派单面的钉死判定、`stratix_mission_status` / `stratix_mission_confirm`
    的读回面都读它；
  - **存在性校验**：场上没有的单位 id ⇒ `invalid_arguments`（改名单**不静默剔除** —— 与建单
    「剔未知单位 + 报 `dropped_units`」的口径明确分开：改名单是合同动作，静默剔人等于派错车道）；
  - **相位闸**：`confirmed` / `running` 的名单已生效 ⇒ 拒收（`invalid_arguments` +
    `details.code=mission_units_locked`），要换车道先用 `stratix_mission_withdraw` 撤回确认
    退回 `pending` 再改；`draft` ⇄ `pending` 之间会随名单移动（core 的指派口径）；
  - **确认后名单仍不可改**（`confirmed` / `running`）—— 「换人」的合法通道多了「改名单」这一条，
    跨车道 `stratix_task_assign`（派给名单外角色）与 `stratix_mission_withdraw` 撤回重派照旧成立；
- **契约测试**钉在 `src/stratix-gateway/mcp/__tests__/mission-units-update.test.ts`。

### 跨车道挂载的聚合语义（不变）

跨车道 assign 挂同一 `mission_id` 后，聚合与收尾语义与名单内挂载**完全一致**：
任务 completed ⇒ 编组走既有 settle（running → awaiting_review，`done` 仍只认显式
`stratix_mission_complete`）；任务 failed 的连坐 / 改道 / hold 分档判据也不看名单。
契约测试钉在 `src/stratix-gateway/mcp/__tests__/cross-lane-mission-assign.test.ts`。

### not_dispatched / settled_not_closed 占用的 settle 建议（改派优先）

这两档是「名额白占」：`not_dispatched` = 确认后从未派出角色任务（名下 0 挂载）；
`settled_not_closed` = 挂载全部终态但编组没收尾。`stratix_mission_ready` 回执
`wip_occupants[].settle` 对这两档**追加改派出口**（`cross_lane_reassign` /
`mission_withdraw` 两个布尔键 + 覆写的 `note`，工具层投影 `src/stratix-gateway/mcp/tools/governance.ts`
的 `occupantAdvice`，core 的 `buildWipOccupancy` 一字不动）：

1. **改派**（第一优先）：`stratix_task_assign` 带 `mission_id` 指定别的角色 —— 记名判据的直接
   应用：units 不是闸，名单外角色照样受理；
2. **撤回重派**（running 专属）：`stratix_mission_withdraw` 放行「running 且挂载已结清」，
   running → pending 可逆回退，名额立即释放（见上节 withdraw 放行条件）；
3. **cancel / halt 兜底**：真死单（确认这条单不要了）才走 —— `mission_cancel` 只认
   draft / pending 与挂载结清的 running / awaiting_review，confirmed 只能 `mission_halt`。

在跑 / 待批准 / 排队档、以及挂载没收尾的占用：建议**原样透传** core 投影，一个字不覆写
（先逐条收挂载任务，再收编组 —— 该口径不变）。

## failed 交付的编组相位判据（交付状态维度 · task_1797854573942_16 R2）

> 场景：三起同族死亡 + 两套互相打架的判据。
> - **m5-R1**（`task_1797822442958_5`）：墙钟判死（验证排程太贵）⇒ 运营死因 ⇒ 编组回 `pending`；
> - **m35**（`task_1797849834803_21`）：门禁全绿后死在「写交付报告」步（38min 墙钟判死）——
>   **交付快照已成形**（登记处 head 提交 `d3d0f3a9` 在册），父会话只能手工
>   `git merge --no-ff` + `stratix_delivery_merge rescue=true` 梯二补台账绕行；
> - **R1**（`task_1797853659237_7`）：dsh 车道凭据缺失 ⇒ CLI `nonzero_exit`、**零改动零快照** ——
>   分类码既不在 hold 名单也不在运营死因名单 ⇒ 既有 `abort` 档 ⇒ 编组被连坐烧成 `cancelled`
>   （真机证据 `mission-settlements.jsonl`：`{"missionId":"mission_1797853604548_2","phase":"cancelled"}`）。
>
> 这与 m33-R2 的既有结论「零改动 failed ⇒ 编组回 `pending` 可重派」**直接打架**：
> R1 同样是零改动 failed，却走了连坐 `cancelled`。矛盾的根因不是 worker，是**判据缺了一维**。

### 缺的那一维：交付状态（这次失败留下了什么）

既有判据**只看失败分类码**（答「谁的责任」），看不见**交付状态**（答「留下了什么」）。
两维合起来才是完整的相位判据：

| 维度 | 问的问题 | 判据单源 | 档位 |
|---|---|---|---|
| 分类码维（既有，逐字不变） | 谁的责任？环境 / 门禁 / 人为否决 / 通道病 | `packages/task-engine/src/mission-machine.ts:396` 的 `missionDispositionForTaskFailure`；运营死因名单 `packages/task-engine/src/mission-deferral.ts:96` 的 `OPERATIONAL_FAILURE_CODES`（**单一出处**，含第四类 `rate_limited`；src 侧 `src/core/mission/failed-delivery-disposition.ts:156` 的 `OPERATIONAL_FAILURE_CODES_EXTENDED` 只是它的**别名**） | `abort` / `hold` / `awaiting_review` / `reassign`（既有四值不动） |
| 交付状态维（本单新增） | 这次失败留下了什么？ | `src/core/mission/failed-delivery-disposition.ts:73` 的 `failedDeliveryState` | 追加两档：`defer_pending`（零交付）/ `awaiting_review`（快照成形） |

### 交付状态三态（判据的形状，file:line 为准）

`src/core/mission/failed-delivery-disposition.ts:73` ——
提交指称可判定（`head`/`base` 非空白、非 null、非字面量 `"null"`）且 `head ≠ base`
⇒ **快照已成形**（`formed`）；`head == base`（分叉点起没长过任何提交）⇒ **零交付**（`none`）；
两者任一不可判定 ⇒ **判不了**（`unknown`，≠ 判没了）。

判据落在 **head/base 提交指称**上，不看改动清单：失败任务的改动清单可能缺（现场已回收），
而 head/base 是**登记处结算落点**（`task-workspaces/registry.json`）与信封 `workspace` 段里
**终态也写**的事实。

### 相位判据总表（形状 × 快照有无 ⇒ 编组相位）

> 处置词表五值：`abort`（连坐 `cancelled`）/ `hold`（留原相位可重派）/
> `defer_pending`（回 `pending`，可再次 confirm 重派）/ `awaiting_review`（落待复核等父会话裁决）/
> `reassign`（通道病自动改道）。
> 判定次序与逐条依据：`src/core/mission/failed-delivery-disposition.ts:320` 的
> `missionDispositionForFailedTask`。

| 失败形状 | 分类码 | 快照 | 编组相位 | 判据出处（file:line） |
|---|---|---|---|---|
| 墙钟截断（运营死因） | `timeout` / `wall_clock_timeout` / `output_budget_exceeded` | 零交付 | `pending`（可重派） | `packages/task-engine/src/mission-deferral.ts:96`（`OPERATIONAL_FAILURE_CODES`）+ `src/core/mission/failed-delivery-disposition.ts:366` |
| 墙钟判死但落在交付报告步 | `wall_clock_timeout` / `timeout` | 成形 | `awaiting_review`（**不连坐**、不重派） | `src/core/mission/failed-delivery-disposition.ts:362` |
| 车道拉起失败 | `spawn_failed` | 零交付 | `pending`（可重派） | `packages/task-engine/src/mission-deferral.ts:96` + `src/app/services/task-service.ts:7387` |
| **上游限流（第四类运营死因）** | `rate_limited` | 零交付 / **判不了（事实拿不到）** | `pending`（可重派，**不连坐** `cancelled`；改派决策留父会话，不自动换车道） | `packages/task-engine/src/mission-deferral.ts:96`（`OPERATIONAL_FAILURE_CODES` —— **单一出处**）+ `src/core/mission/failed-delivery-disposition.ts:366`（⑥）/ `src/stratix-gateway/service/mission-report.ts:355`（回报面无交付事实时的补判） |
| **上游限流（第四类）但交付已成形** | `rate_limited` | 成形 | `awaiting_review`（**不连坐**、不重派）—— 与既有三类同一把尺 | `src/core/mission/failed-delivery-disposition.ts:362` |
| 通道病判死 | `idle_timeout` | 任意 | `reassign`（自动改道 / 落待复核） | `packages/task-engine/src/mission-machine.ts:410` |
| CLI 崩溃 + 验尸绿（有改动） | `nonzero_exit` / `cli_error` | 成形 | `awaiting_review`（崩溃改判，既有） | `packages/task-engine/src/mission-machine.ts:396` |
| CLI 崩溃（**无**验尸绿、无改动） | `nonzero_exit` / `cli_error` | 零交付 | `pending`（**R1 的定性**：判据新分支，不是 worker 的错） | `src/core/mission/failed-delivery-disposition.ts:366` |
| 零改动交付 | `zero_change` | 零交付 / 成形但空 | `pending`（可重派） | `src/core/mission/failed-delivery-disposition.ts:357` |
| 门禁红 / 人为否决 | `verification_failed` / `write_scope_violation` / `delivery_evidence_incomplete` / `size_limit_exceeded` / `proxy_rejected` / `aborted` | 任意 | `cancelled`（连坐，**逐字不变**） | `src/core/mission/failed-delivery-disposition.ts:95`（`FAILED_ABORT_EXEMPT_FAILURE_CODES`） |
| 工作区没腾出来 / 执行体没了 | `workspace_unavailable` / `execution_body_lost` | 任意 | 留原相位（hold，既有） | `packages/task-engine/src/mission-machine.ts:411` |
| 事实拿不到（老信封 / 直调回报面） | 任意 | `unknown` | **app 侧无托管工作区**：运营死因仍按既有口径改道（`defer_pending`）；**回报面**（直调、老信封）：既有兜底逐字不变（`zero_change` ⇒ hold，其余 ⇒ `abort`），**唯第四类 `rate_limited` 补判为 `defer_pending`**（真机墓碑就是在这条路上诞生的 ⇒ 不连坐） | `src/core/mission/failed-delivery-disposition.ts:366`（⑥）/ `:369`（兜底）+ `src/stratix-gateway/service/mission-report.ts:355`（回报面补判） |
| 复核说改动清单是空的（**内容级判空**） | 任意 | 成形但无内容 | `pending`（空提交不算交付物） | `src/core/mission/failed-delivery-disposition.ts:224`（`failedDeliveryVerdict`）→ `:357` |
| 复核把**这份交付**判死（**交付级门禁红**） | 任意（任务级分类码可能看不出） | 任意 | `cancelled`（连坐，被否定的交付不落待复核） | `src/core/mission/failed-delivery-disposition.ts:333` |

**why 零改动交付排在交付状态维之前**：交付状态维看的是「分支长没长过提交」（**提交级**），
零改动交付看的是「有没有内容」（**内容级**）—— worker 落一个**空提交**也会让 `head ≠ base`，
但那份交付没有内容，按内容判才准（真机夹具「全部提交都是空提交」那一态）。

**why 门禁红优先于交付状态维**：门禁红是「这份交付**不可接受**」的结论；交付状态维说的是
「有没有交付物」—— 两者不是一回事，新维度不许把门禁红的交付从「连坐中止」里捞出来。

**新维度只在事实拿得到时生效**（`deliveryState !== 'unknown'`）：拿不到事实的调用方一律落回既有结论 ——
新维度是**追加**，不是替换（既有档位在没有新事实时逐字不变）。

### 消费面（两处消费同一份判据）

| 消费面 | 位置 | 落点 |
|---|---|---|
| app 侧生产决策点 | `src/app/services/task-service.ts:7334`（`settle()` 里的分流） | 事实取自结算落点（`src/app/services/task-service.ts:7014` / `:7018`），经 `MissionReassignPort` 落编组账 |
| gateway 回报面 | `src/stratix-gateway/service/mission-report.ts:397` | 同一条判据，回执新档 `kind='deferred'`（`src/stratix-gateway/service/mission-report.ts:435`）；**事实缺省时落回分类码维的既有四值**（`missionDispositionForTaskFailure`）—— 连坐语义逐字不变（连坐审计链 / 收割档因此原样可达），**唯第四类 `rate_limited` 补判为 `defer_pending`**（`src/stratix-gateway/service/mission-report.ts:355`） |

编组账的写入只有一处（core 的 mission manager）：`src/core/mission/manager.ts:1726`
（`deferMissionForEmptyDelivery` —— 零交付回 `pending`）与 `src/core/mission/manager.ts:1795`
（`settleMissionForDeliveryReview` —— 快照成形落待复核）；运营死因改道仍走 `src/core/mission/manager.ts:1635`
（`deferMission` —— 既有三类 + **第四类上游限流**同路复用）。
留痕文案共用一份（`src/core/mission/failed-delivery-disposition.ts:379` / `:394` / `:412`）；
第四类运营死因的留痕文案另指名前缀「运营死因：上游限流」（`:433` / `:459`）—— 文案与死因必须对上。

**绝不连坐**：新维度命中的两档都**不**走连坐 `cancelled`；拿不到新事实时既有 `abort` 档逐字不变
（回报面照旧连坐；app 侧无托管工作区时运营死因仍按既有口径改道 —— 两处各守自己的既有口径）。

### 原生并回通道（取代「父会话手工合并 + rescue=true 补台账」）

m35 的绕行是两步：父会话手工 `git merge --no-ff`，再用 `stratix_delivery_merge rescue=true`
补一条台账行（那个窄门**只补台账、绝不跑 git**）。本单开一条**产品原生**通道：
`stratix_delivery_merge merge_failed=true`（工具 `src/stratix-gateway/mcp/tools/orchestration.ts:760`）。

资格门三道，缺一不可（`src/stratix-gateway/mcp/tools/orchestration.ts:762` 起）：

1. **快照成形** —— 信封 `workspace.headCommit ≠ baseCommit`（`failedDeliveryState(...) === 'formed'`）；
2. **门禁证据不是红的** —— `src/stratix-gateway/mcp/tools/orchestration.ts:457` 的
   `judgeFailedGateEvidence`：信封里有 `g2` / `postMortem` 段且 `status !== 'passed'` ⇒ **拒**
   （这份交付被门禁判死了，不是「没验过」）；**没有门禁段 ⇒ 放行**，由父会话用 `merge_failed=true`
   这一显式动作裁决（**不回落到** completed 路径那把「必须有绿证据」的尺 —— failed 任务多半死在
   交付复核之前，压根没有机器可核的门禁段：真机 m35 就是这一形态，worker 自跑门禁全绿但信封里
   没有 `g2` 段，要求绿证据等于把这条通道做成永远走不到的死路）；
3. **失败码不是门禁红 / 人为否决** —— 同 `FAILED_ABORT_EXEMPT_FAILURE_CODES`。

过了 ⇒ 产品自己把交付并回基线（`git merge --no-ff`）并记台账（`<dataDir>/delivery-merges-audit.jsonl`），
回执带 `source='failed_merged'`；任一不满足 ⇒ `illegal_transition` 拒收，**零 git 动作、零台账**。
`rescue=true` 的既有窄门**逐字不变**（不传 `merge_failed` 时，failed 交付的拒收文案与错误码照旧）。

并回之后，这条 failed 交付在 `stratix_unmerged_deliveries` 里**不再出现**：
failed 交付也进未并回清单（`src/stratix-gateway/mcp/tools/governance.ts:948` 扫 failed 窗口），
台账行是**第二类排除事实**（台账记了已并回且台账提交在基线血统上 ⇒ 不列）。

### 报告落盘口径（边跑边写）

**派给 worker 的一句话**：**报告在门禁通过后、快照前落盘（边跑边写）** ——

- **门禁通过后**写第一版报告（不要等全部收尾再写）；
- **快照前**把报告落盘（提交前报告已在仓里 ⇒ 快照里就带着报告）；
- 全程**边跑边写**（每推进一段就更新报告，不要攒到最后一次写）。

**why**：m35 的死法是「门禁全绿 ⇒ 停在写交付报告这一步 ⇒ 38min 墙钟判死」——
那一刻**交付快照已经成形**（代码在仓里），但**报告还没落盘**，父会话手里只有一份口头交代；
若报告先落盘，交付快照里就带着报告，复核与并回都有据可依。
这条口径是**派单面与 worker 面的写作纪律**，不改变任何门禁判定。

写在哪（SPEC 模板面）：
- 任务合同的**交付物段**（`brief.deliverables` / 任务指令的交付要求）里写明报告落点
  （如 `reports/weak-model/<taskId>.md`）—— 四段 brief 的契约见 [MCP-SPEC §2.14](MCP-SPEC.md)；
- 报告在仓内 ⇒ 落点必须在写范围（`allowedPaths`）里，否则撞 `write_scope_violation`（既有门禁，语义不动）。

## 合同外改动必须走 stratix_task_question（task_1797981093189_19 实证）

**实证**（task_1797981093189_19 · mission_25 R1，2026-12-23）：worker 需要对合同外文件
`tests/asset-pipeline/vite-watch-probe.ts` 取得授权时，用 `.stratix-scratch/contract-question.json`
私约提问并轮询约 40 分钟 —— 父会话没有成文约定去查这条提问，回执始终没来，
最终三项未实施、交付只完成 2/5。**缺口在约定层**：合同与文档没要求 worker 走成文提问通道，
父会话「每轮收割前查待裁决提问」也没有成文义务 —— 工具面一直都在，缺的是谁必须问、谁必须答。

**worker 侧口径（合同语义）**：

- 遇**合同外文件 / 授权**需要时，**必须提问**，**不得硬写**越界落点 ——
  硬写 ⇒ 交付审计 `write_scope_violation` ⇒ 编组任务连坐 cancelled；
- 提问走**成文通道**。两个入口是**同一条记账路径**，可见面逐字同款（同一个投影、同一个 kind `task_question`）：
  1. worker 会话**有** MCP 客户端接线时，直接调 `stratix_task_question`
     （入参 `taskId` / `question` / `blocking` / `assumption`，见 [MCP-SPEC §2.36](MCP-SPEC.md)）；
  2. worker 通道**没有** MCP 客户端接线时（CC / DSH / minimax），走**合同修订回路** ——
     落盘提问 ⇒ 派单泵拾取 ⇒ 抬成一条真提问 ⇒ 落到任务的 `pendingQuestions`，
     result 信封可见（见 [MCP-SPEC §3.7](MCP-SPEC.md)）；
- **禁止私约**（本节用语：**未经成文约定、自造协议或自造文件**的口头约定）：不许私约提问，
  不许靠轮询等回执。`.stratix-scratch/contract-question.json` 是**成文的正式回路**
  （[MCP-SPEC §3.7](MCP-SPEC.md)：写范围审计已豁免该目录、收尾清理、提问被裁决后归档），
  **不是**私约文件 —— 本文件「附加仓改动审计」小节里的合同提问走的也是它；
  把它禁掉等于架空 worker 唯一走得通的提问通道（worker 无 MCP 客户端接线，直调该工具是死信）；
- worker **不自带裁决**：扩域只由父会话的 `stratix_task_steer` 补授权模式裁决，
  worker 不自批、forbiddenPaths（红线）不动。

**父会话 / 副驾侧口径（收割义务）**：

- 每轮收割前**必须查任务 `pendingQuestions`**（`stratix_task_status` 的 `pending_questions` 段恒有键；
  result 信封的 `pendingQuestions` 段与它同源同形），**逐条**经 `stratix_task_steer`
  应答（补授权模式：`allowed_paths` + `reason` + `by`）**或明确拒绝**（`reason` 写明拒因）；
- 轮询私约文件**不算**履行确认义务 —— 义务是「读 `pendingQuestions` → 逐条裁决 → worker 拿得到回执」
  这条闭环。回执未到前 worker 不硬写，也不无限期干等：把阻塞点如实写进交付报告；
- 提问被裁决后（改名 `.answered` 归档）`pendingQuestions` 自动回落为空数组 ⇒ 空数组 = 没有待裁决提问。

**任务侧状态位（@since task_1798143989943_23 · 合同提问可见性）**：提问有**两条读数**，各钉一半 ——
  `pending_questions` 是**工作区盘面文件**（`.stratix-scratch/contract-question.json`）的实时读数，
  worker 写下提问文件的第一拍就看得见，不必等泵拾取；`stratix_task_status` 另回显**任务记录**上的
  派生位 `blocked`（恒有键，true / false）与 `pending_question` 段（正文 / assumption / asked_at；
  位没挂 = null，不用判 undefined）。位判据**只有一份**：`@stratix-rts/task-engine` 的
  `pendingBlockingQuestionOfTask`（任务在办 + `pipeline.stage = needs_copilot` + 非空问题正文），
  读口只投影、不另写口径（抄一份必然漂）。职责链各一段：`pipelineAfterQuestion` 置位 →
  父会话读 status 直接可见（不再只能等 needs-you 汇总）→ `pipelineAfterSteerAnswer`（或泵回执
  归档清位）解除。两条读数对账：文件已答而位仍挂 = 泵还没拍到清位那一拍。这一步是**读面扩列**：
  status 的入参、错误码与其余工具一律不动，任务相位不新增（仍六态）。

**边界（逐字保留的既有行为）**：

- 工具面零变更：`stratix_task_question` / `stratix_task_steer` 的入参、返回、错误码一律不动，
  不新增工具、不新增错误码、不改既有门禁判定；
- `stratix_task_question` 仍是**网关 MCP 协议工具** —— worker 无 MCP 客户端接线时那句话是死信
  （[MCP-SPEC §2.36](MCP-SPEC.md) v1.84 注记），本节不把 worker 通道改写成「直调该工具」；
- `pendingQuestions` 的取数口径不动：实时读任务工作区 `.stratix-scratch/contract-question.json`
  的现场（`src/stratix-gateway/mcp/tools/task.ts:4187`、读口端口 `src/stratix-gateway/mcp/types.ts:1082`），
  坏文件 / 超限 ⇒ 空数组 + 一行 warning，查询本身不受影响；
- 扩域仍只由父会话裁决，worker 不自批。

## 沙箱只读 .git 语义：worker 不做基线合并（m12 · task_1797888224957_17）

**实证**（task_1797881328461_13，2026-12-22）：SPEC 要求 worker「git merge origin/master」
在当前沙箱形态**物理不可达** —— 任务工作区的 `.git` 指向共享检出的内核级只读挂载
（`findmnt` 显示 `ro`），fetch / `ORIG_HEAD.lock` / refs 写全拒；worker 两次尝试后只能给
等效性论证、由父会话 union 合并兜底。该步骤在合同里就是达不到的，要求进 SPEC 就是浪费
worker 轮次。返修链 / 续 WIP 派单最容易踩：上一轮 WIP 已落后基点，worker 看到基线漂移
就想 merge —— 本节把「不做 merge」产品化为合同语义，不是权宜绕行。

**worker 侧口径（合同语义）**：
- **不执行** git merge / fetch：沙箱内 `.git` 只读，merge 物理不可达，试了必失败 ——
  也**不要把 merge 失败记成任务失败**；
- 改做**如实记录**（全部只读命令）：
  1. 开工基点：`git merge-base HEAD <基线>` 的 sha（贴进报告）；
  2. 落后/领先：`git rev-list --count HEAD..<基线>` 与 `git rev-list --count <基线>..HEAD`；
  3. **重叠面论证**：列出你改动的文件，对照基线上未并回提交的改动文件 ——
     **零重叠或论证充分**（改不到同一批行 / 语义无交叠）即达成交付。
- 基线落后由**父会话 union 合并兜底**：那是预期路径，不是 worker 的失败。

**派单面口径**：
- SPEC/预检文案不再要求 worker 执行 merge（标准文案：`scripts/stratix-dispatch.py:782`
  的 `WORKER_MERGE_STEP_GUIDANCE`，随派单合同产品化）；
- 基线漂移警告族只提醒派单方钉基点，不要求 worker merge；文案明说父会话 union 兜底
  是预期路径（`scripts/stratix-dispatch.py:809` 判定、`scripts/stratix-dispatch.py:829-836`
  文案；`scripts/stratix-dispatch.py:2583-2585` `--base-ref` help 同步）；
- 续 WIP 派单（`--continue-from-task-id`）不受影响：基点由登记处解析（m45 语义逐字不变），
  那条基点**就是**上一轮的 WIP 快照提交，worker 照样只做重叠面记录，不做 merge。

**边界（逐字保留的既有行为）**：
- 缺省基线语义不变：origin/master 仍是对外安全缺省；`--base-ref` 显式钉基点的既有指引
  逐字保留（警告第一句仍是「本地合并未 push 时必须 --base-ref 钉本地头」）；
- 父会话侧的合并工具面（`stratix_delivery_merge` / 手工 union 合并 / m30-R2 并回重 settle）
  一个字未动 —— 本单只修 worker 侧合同语义与指引；
- m45 的 `--continue-from-task-id` 旗标、互斥预检、跳过留痕、幂等键逐字不变。

## 负载伪红定性判据（隔离复跑 ×2）

<!-- load-false-red-criteria -->

> **权威出处（章节号）**：`docs/MISSION-GOVERNANCE.md` § 负载伪红定性判据（隔离复跑 ×2）——**本节**。
> 引用这条判据时一律写这一行，不写「文档里那节」。
> **可执行口径**：`node scripts/isolate-replay-check.mjs --rounds 2`（命令原样可跑；执行器 `scripts/isolate-replay-check.mjs`）。
> 口径由契约测试 `src/app/__tests__/load-false-red-isolation-protocol.test.ts` 逐条钉住（文档 ⇄ 脚本 ⇄ 夹具不许漂移）。

**为什么有这道门**：2026-12-21 三例同族负载伪红（mission_1797853634206_10）——
主检出全量在 worker 并发载荷下，`src/app/__tests__/task-engine-source-resolution.test.ts`（指纹套件）
与 `src/app/__tests__/battlefield-play-layer.e2e.test.ts`（battlefield e2e）集火冷却红；
隔离复跑 ×2 全绿（22/22、4/4、合跑 26/26），同代码在两个 worktree 全量 0 红。
父会话当时靠经验做隔离复跑定性 —— 判据没入文档、夹具没加固 ⇒ 每轮重交学费。

### 1. 术语（三态，不是二态）

| 词 | 含义 |
|---|---|
| **负载伪红** | 红由**并发进程对共享可变路径的改写**或**机器负载挤压固定时间预算**引起，与被测代码语义无关。 |
| **真红** | 隔离复跑里同样红 ⇒ 被测代码/断言的回归。 |
| **判不了** | 环境不齐（夹具缺失、检出不可写、共享路径仍被改写）⇒ **既不判伪红也不判真红**，先补环境再复跑。 |

### 2. 两类根因（本仓实测复现，2026-12-21）

| 根因 | 共享可变路径 | 现象 | 复现探针 |
|---|---|---|---|
| ① 别的进程正在重建 task-engine dist | `packages/task-engine/dist/**`（`npm run build:task-engine` 的产物；构建清单是最后一步写的，见 `packages/task-engine/package.json:22`） | 指纹套件红：`Expected: "fresh"` / `Received: "dist-manifest-unreadable"` —— 写入者被抢占 ⇒ 清单撕裂；服务层只给 1s 宽限（`src/app/services/task-engine-source-fingerprint-node.ts:403`） | 清单截断 3s / 写回 200ms 循环 |
| ② 别的进程正在重写 World 面 dev 回退物化副本 | `src/{hud,world,electron}/**`（`scripts/sync-dev-fallback.mjs`；任何 `npm run typecheck` / `npm test` 的 pre 钩子都会整树重写，见 `package.json:45-50`） | e2e 套件红：`Test suite failed to run` + `TS2306: … is not a module`（ts-jest 读到半个文件） | 物化文件截断 400ms / 写回 100ms 循环 |

⇒ **同一族**：红点不在被测代码上，而在**被测代码旁边那条会被别人改写的路径**上。
⇒ 本节的判据就是「先分清是哪一族」，而不是「看到红就修」。

### 3. 何时允许判「负载伪红」（三条硬条件，缺一不可）

- **硬条件 ①**：隔离复跑 ×2 **全绿**（命令原样可跑，输出留档）；
- **硬条件 ②**：复跑期间**被测的共享可变路径未被改写**（脚本自动前后核对目录摘要）；
- **硬条件 ③**：全量那轮红的是**用例断言**，不是**套件级错误**（compile error / worker OOM / `Test suite failed to run`）。

三条全中才允许写「负载伪红」；缺任一条 ⇒ 走 §5 的「判不了」分支（**不许**当绿放过）。

### 4. 隔离复跑命令（原样可跑）

```bash
node scripts/isolate-replay-check.mjs --rounds 2
```

脚本按「每轮 = 各套件**单跑**（隔离）+ **合跑**」执行，jest 并发 ≤2，
逐条打印三条硬条件的结论与最终判定。退出码：
`0` 可判负载伪红候选 / `1` 真红线索 / `2` 环境未备 / `3` 判不了（共享路径被改写或套件级错误）。

**复跑前置**（脚本自动补齐；补不了就报「环境未备」，不判红）：

- 指纹套件要 `packages/task-engine/dist/build-manifest.json` 在位（任务工作区默认没有 ⇒ 先 `npm run build:task-engine`）；
- e2e 套件要 World 面物化（`node scripts/sync-dev-fallback.mjs`）⇒ 否则 `TS2307` 编译红，**那是环境型红、不是回归**；
- 复跑要在**独立 worktree** 里跑（脚本会检出形态并提示）：共享主检出里别的进程会改写上面那两条共享可变路径。

### 5. 伪红与真红的后续动作分叉

| 判定 | 后续动作 |
|---|---|
| **负载伪红**（三条硬条件全中） | ① 不许记成回归、不许据此回滚交付；② 把隔离复跑命令与输出、共享路径核对结果留档；③ 走**夹具加固 / 负载退让**（等待预算随负载伸缩、等「落定」而不是读中间态），**不许 skip 放宽、不许删断言**；④ 在低负载或独立 worktree 下补一次全量，确认 0 红。 |
| **真红**（隔离复跑里同样红） | 按常规回归处理：定位到用例 ⇒ 修代码或修断言 ⇒ 重跑全量；**不得**拿「隔离复跑绿过」当免责。 |
| **判不了**（硬条件缺任一条） | 先补环境（物化 / 构建 / 换独立 worktree）再复跑；**既不判伪红也不判真红**，也不许当作「绿」放过。 |

### 6. 与既有纪律的关系

- 本节只管**红的定性**，不放宽任何门禁：门禁全绿才算过（见 [SAC-GATES.md](SAC-GATES.md)）。
- 「判不了」沿用本文件既有第三态纪律（血统重评的 `probe-unknown`、滞后核对的存疑告知）——**判不了也要留痕**。
- 判据的执行面（夹具加固 + 执行器 + 契约测试 + 实测输出）见 `reports/weak-model/task_1797854254594_12.md`。

## 附加仓改动审计（extra repo audit · task_1797886639168_12 · m4）

### 为什么要有这一节

**附加可写仓**（见 `docs/UBIQUITOUS-LANGUAGE.md`）扩的是**沙箱可写面**，不改写范围审计 ——
后果在 2026-12-22 的发布探针 `task_1797884483745_5` 上被实证：那条任务 `extra_rw_paths=[stratix-world]`，
worker 在 world 仓里 touch / ls / rm 全都做得到，而**交付信封里 `changes=[]`、`workspace.diff` 空** ——
附加仓的改动**既不进 g2 写域审计、也不进交付快照**。于是合法的 world 仓改动（LPC 素材）有两种下场：
要么**交付失明**（素材丢了没人知道），要么**越界改动没人看见**。

本节定的是**第三件事的留痕口径**：附加仓里到底改了什么，**按仓、按路径、按计数**如实记下来。

### 与既有写域审计的关系（两件事，不合并）

| | 写范围审计（G2 / `delivery.allowedPaths`） | 附加仓改动审计（本节） |
|---|---|---|
| 管谁 | **任务工作区**内的文件 | **附加可写仓**里的文件 |
| 判据 | 合同声明的 `allowed_paths`（仓内相对路径） | 派单时基线（差集）+ 可选的按仓写域声明 |
| 时机 | 交付/收尾时事后裁决 | 派单时拍基线 ⇒ 交付/收尾时算差集 |
| 失败语义 | 越界 ⇒ 交付被裁 | 越界 ⇒ **记留痕 + 记越界项**，不单独判失败 |
| 留痕落点 | `task-artifacts/<id>/delivery.json` | `task-artifacts/<id>/extra-rw-audit.json` |

两条**不互相顶替**：G2 依旧只判仓内越界（一个字没动）；附加仓的改动不再靠 G2 顺带看见，
而是**自己**扫、自己留痕。附加仓审计**不**把 G2 的判据搬到自己身上 —— 附加仓是共享检出，
它在任务开始前就可能带着别人的脏改，拿「工作树干净不干净」判越界会冤杀。

### 口径五条

1. **归因靠派单时基线**：派单瞬间拍一张基线（HEAD + 脏路径）存 `task-extra-rw/<任务号>.json`；
   交付时拿**当前面 − 基线面**算这条任务的账。基线**不进交付证据目录** ——
   `task-artifacts/<id>/` 下的非空文件会被回收器当成「有交付证据」，基线放那儿会把没交付的任务说成有交付。
2. **提交面必看**：worker 在附加仓里 `git commit` 过 ⇒ 交付时工作树是干净的 ⇒ 只看 `git status` 会全漏。
   所以并上 `git diff --name-only <基线HEAD>..<当前HEAD>` 的提交面路径（未提交 + 已提交两段都要）。
3. **写域声明可对齐合同**：派单合同可按仓点名「这个仓只许改这些子路径」（`workspace.extra_rw_scope`）；
   声明了 ⇒ 该仓按声明判在界/越界并记越界项；没声明 ⇒ 该仓按整仓口径判（改动全算在界，不冤判）。
   声明里点了**没在 `extra_rw_paths` 里点名**的仓 ⇒ 派单面零副作用拒收（`invalid_arguments`，不建单）。
4. **判不了就说判不了**：仓不是 git 仓 / git 不可用 / 超时 ⇒ 该仓记「不可用」，**不猜**、
   也不判越界（与本文件既有第三态纪律同口径）。
   **派单时没采到基线**（老任务 / 采基线失败）是另一种「判不了」：改动**无法归属**
   （当前那点脏文件分不清是本单留的还是别人早就在的；worker 提交过的面更是无从算起）
   ⇒ 该仓记「不可用」，**既不说零也不说改动** —— 存量脏账记到本单头上是误伤，说零是撒谎。
   **提交面 `git diff` 失败**（基线提交不可达 / 仓库被重写）也是「判不了」：
   把提交面留空当「没改」= 把「看不见」说成「没有」⇒ 那半边不判越界，整体结论按判不了走。
   整体结论三档：**有越界 ⇒ `failed`**（越界信号优先，不被「判不了」稀释）；
   **有任一仓判不了或判不完整 ⇒ `unknown`**（不许被整体「通过」盖过去）；全判得出来且无越界 ⇒ `passed`。
5. **零改动形状不变**：附加仓没改动时，交付回执**不带**这个键、审计留痕记零 ——
   探针式零改动任务的交付形状**逐字不变**（探针 `task_1797884483745_5` 的交付形状必须逐字一致）。
6. **计数照实、明细封顶**：单仓明细路径条数上限 200 条（`EXTRA_REPO_AUDIT_PATH_CAP`），
   超出只留前 N 条并打上 `truncated`；**计数（`changed_count`）永远是真的**
   （封的是「列出来的那些条」，不是「有多少条」）。仓数上限 32、单次 git 超时 10s
   —— 按 `docs/PERFORMANCE_GUIDELINES.md`：留痕不会无限增长。

### 消费面

- **交付回执**（`stratix_task_complete`）：改动存在 ⇒ 回执带 `extra_rw` 键（计数 + 明细路径 + 摘要 + 留痕落点）；
  没改动 ⇒ **不带键**。
- **回收判据**（`retained-workspace-reclaim.ts`）：读 `extra-rw-audit.json` ⇒ 回收审计行带 `extraRw` 键
  （status / 改动的仓数 / 改动的路径数 / 各仓明细）；**没有留痕 ⇒ 不带键**（形状不变）。
- **交付信封 / 结果信封**（`src/app/services/task-delivery-node.ts` / `task-result*.ts`）：
  **不在本单写面内**（见下节「已知缺口」）。

### 已知缺口（如实记，不粉饰）

交付信封（`delivery.json` 的 `changes` / `workspace.diff`）与 `stratix_task_result` 的结果信封落在
`src/app/**`，而本单写面是 `src/stratix-gateway/**` + `src/core/**` + `docs/**`；
`packages/task-engine/**` 更是明令禁改 —— 故**附加仓的改动事实目前只进交付回执与回收审计行，
还没进 `delivery.json` 的 `changes` / `workspace.diff`**。本单为此提了合同问题
（`.stratix-scratch/contract-question.json`），按回执的 `allowed_paths` 续做；**回执未到前不硬写**。

### 判据与落点（file:line 为准）

- 判据（纯语义，零 IO）：`src/core/dispatch/extra-repo-audit.ts` ——
  `parseGitPorcelainEntries`:140、`diffExtraRepoChanges`:210、`normalizeExtraRepoScopeDeclaration`:312、
  `auditExtraRepo`:410、`auditExtraRepos`:442、`describeExtraRepoAudit`:466。
- 跑 git 的一层：`src/stratix-gateway/service/extra-repo-audit.ts` ——
  `captureExtraRepoBaseline`:166、`scanExtraRepo`:185、`createExtraRepoBaselineNode`:259、
  `createExtraRepoAuditNode`:325、`readExtraRepoAuditArtifact`:410。
- 派单面：`src/stratix-gateway/mcp/tools/task.ts:533`（`readExtraRwScope`）、`:2183`（schema）、
  `:3385`（派单后拍基线）。
- 交付面：`src/stratix-gateway/mcp/tools/pull.ts:1237`（`auditExtraReposOnDelivery`）、`:1384`（回执挂键）。
- 回收面：`src/stratix-gateway/service/retained-workspace-reclaim.ts:527`（读留痕）、`:650`（挂键）。

## 进待复核的任务凭据（mission_1798134155778_25 · 现行语义 + 判据单源）

> 事实源：真机双例 `mission_1798065268677_3` / `mission_1798087854245_4` —— 编组任务躺在
> `awaiting_review` 里，父会话说不出它凭什么在这儿，只能走「父会话外部落账 → 显式关单」的兜底。

### 一、源码级结论：进 `awaiting_review` 的每条路径都自带凭据（现行语义 = 设计内行为）

| 进待复核的路径 | 落点 | **凭据** |
|---|---|---|
| 角色任务 `completed` 回报 | `core/mission/manager.ts` 的 `settleMission` | 那条任务记录本身（+ 血统留痕点名任务与 commit） |
| 失败但**交付快照已成形** | `settleMissionForDeliveryReview` | 留痕点名任务 id 与交付 head commit |
| **通道病**（`idle_timeout` 判死零产出） | `settleMissionForChannelFailure` | 留痕点名判死的任务 id（`通道病自动改道（idle_timeout）：任务 …`） |
| **聚合放行**（decompose 拆出的父单） | `settleMission`（gateway `settleParentsOnAggregation` 触发） | **子单已全部结算**（聚合验收门判 allowed）—— 父单名下本来就没有角色任务 |

⇒ 双例的实测轨迹（`world-snapshot.json` + `character_tasks` 表 + 履历检查点）：
`mission_1798087854245_4` 于 2026-12-24 09:17 经**通道病自动改道**进待复核
（留痕点名 `task_1798102622778_34`）；`mission_1798065268677_3` 于 13:53 同路径进待复核
（留痕点名 `task_1798119693364_71`）。两例的检查点**均非空**（12 条 / 4 条），挂载任务记录
在库中亦可查（6 条 / 3 条，终态）⇒ **进待复核那一刻凭据是在的**。

### 二、本单改了什么 / 没改什么

**改了（唯一一处行为改动）**：**聚合放行**那一路（decompose 父单，名下本来就没有角色任务）
落待复核时**补一条凭据留痕**（凭据 = 子单已全部结算）。此前那一路在血统守门判「ok」时
**一条检查点都不留** ⇒ 板上无从自证「这条父单凭什么在待复核」。
落点：`core/mission/manager.ts` 的 `settleMission`；判据与文案：`@stratix-rts/task-engine` 的
`missionSettleDecision` / `missionSettleEvidenceNote`（**单一出处**，core 只喂事实）。

**没改（刻意的，附依据）**：

- **不放行口径**（`settle` 仍只认 running → awaiting_review）：既有相位机契约与既有编组生命周期
  夹具钉住「零挂载 running 编组可落待复核」（`src/core/__tests__/mission.test.ts:335`、
  `mission-aggregation-settled.test.ts:106/112`、`mission-completion-guard.test.ts:74`、
  `mission-unlock.test.ts:177`、`runtime.test.ts:1118`、`mission-channel-reassign.test.ts` 多处）——
  收紧即打死「返修（reopen）→ 撤回确认（withdraw-confirm → pending）→ 重新确认重派」回路。
- **不加「零挂载 ⇒ 拒」的相位机守卫**：同上（收紧放行口径 = 既有语义改动，须连带改既有夹具）。
- **不打破「settle 零噪声留痕」**：既有血统留痕契约钉住「守门判过 ⇒ 不多写任何检查点」
  （`src/core/mission/__tests__/mission-lineage-settle-fallback.test.ts`）⇒ 不给每条 settle
  都塞凭据检查点。

### 三、判据单源（相位转移口径仍只有一份）

- 判据（纯语义，零 IO）：`packages/task-engine/src/mission-machine.ts` ——
  `missionSettleDecision`（凭据裁决：有挂载任务记录 / 聚合放行证据 ⇒ 有凭据；否则没有）、
  `missionSettleEvidenceNote`（凭据留痕文案）。
- 挂载记录口径：`src/core/mission/reevaluation.ts` 的 `findMountedMissionTasks`
  （与 `findUnsettledMissionTasks` 同文件：一对 —— 那条判「活儿还在跑没」，这条判「名下有没有任务凭据」）。
- 喂事实 + 落痕：`src/core/mission/manager.ts` 的 `settleMission`（私有方法 `settleEvidence`）。

### 四、零挂载编组落在待复核时的三条出路（兜底路径说明）

1. **返修回路**（正常首选）：`stratix_mission_reopen`（awaiting_review → running）⇒ 继续派任务；
   任务回报再落待复核 ⇒ 父会话显式 `stratix_mission_complete` 关单。
2. **撤回确认重派**：reopen 后 `stratix_mission_withdraw`（running 且零挂载 ⇒ 放行）⇒ 回 `pending`
   ⇒ `stratix_mission_confirm` 重新开工（判据单源 `missionWithdrawDecision`）。
3. **受控释放口**：`stratix_mission_cancel`（running / awaiting_review 且挂载已结清）⇒ cancelled 留墓碑。

**不要**用「父会话外部落账 → `stratix_mission_complete`」兜底：那条路绕过编组履历上的凭据链，
事后说不清这条单凭什么收尾。

### 五、待立项的语义改动（本单**不做**，附影响面清单）

「零挂载编组不得进 awaiting_review / 进待复核必带任务凭据」这条语义要落地，须作为
**既有语义改动单**立项（连带改既有夹具），影响面：

- 相位机：`packages/task-engine/src/mission-machine.ts` 的 `settle` 动作加事实字段 +
  `missionSettleDecision` 进 `applyMissionAction`（形状对齐 `withdraw-confirm` 的 `mountedTaskCount`）；
- core：`src/core/mission/manager.ts` 的 `settleMission` / `settleMissionForDeliveryReview` 喂事实；
- 既有夹具（写范围外，须一并改）：`src/core/__tests__/mission.test.ts`、
  `mission-aggregation-settled.test.ts`、`mission-completion-guard.test.ts`、`mission-unlock.test.ts`、
  `runtime.test.ts`、`mission-channel-reassign.test.ts`；
- 既有血统留痕契约：`src/core/mission/__tests__/mission-lineage-settle-fallback.test.ts`
  （「零噪声留痕」口径要同步放开）。

## 派单合同的凭据预置（task_1798201285815_37 · mission_1798090688666_26）

### 一、为什么要有这条机制

2026-12-24 实证（task_1798089642906_4，可灵 I2I 单）：SPEC 里写「cp -a ~/.kling/. .kling-home/」，
worker 的执行守则禁止用 shell 读/复制敏感凭据 ⇒ **开工 3 分钟即 blocking question** ——
凭据得由派单面替 worker 备好，worker 只管用。

补充实证（同族 task_1798089642906_4 / _19 / _11）：凭据目录会被 worker 的 WIP 快照
**卷进交付 commit** ⇒ 预置必须同时默认排除 git 追踪。

### 二、合同形状（值永不进合同）

派单合同（工作区 spec）新增**可选**字段 `credentials`，每项两条引用：

```jsonc
{ "credentials": [ { "source": "/home/u/.kling", "dest": ".kling-home" } ] }
```

- `source` —— 凭据源**路径**（主机绝对路径；文件或目录），或 file 型的 SecretRef 引用
  （`{"kind":"file","path":"…"}`）；`env` / `exec` / `store` 三种 kind 不指向路径 ⇒ 派单面零副作用拒收。
- `dest` —— 任务 worktree 内的**相对路径**（禁绝对路径 / `..` / `.git` 段 ⇒ 逃不出 worktree）。
- **值不进合同**：条目里出现 `value` / `secret` / `content` 之类键一律拒收（机器执行，不是靠人记）。

缺省（没有 `credentials`）⇒ **零行为差异**：不碰文件系统、不碰 git。

### 三、网关侧怎么落（worktree 准备相位）

网关（service 进程）在**工作区准备相位**、worker 开跑之前：

1. 复制 `source` → `worktree/dest`（目录整棵树复制；文件落 **0600**、目录落 0700；
   源里的符号链接不解析不跟随，直接拒）；
2. 把 `dest` 写进 git 真正认的 **exclude 文件** ⇒ 交付 commit 与 WIP 快照里**零凭据文件**；
3. **fail-fast**：源不存在 / 复制失败 / dest 越权 / 排除写不进去 ⇒ prepare 失败 ⇒ **任务不派出**
   （宁可不开工，也不让 worker 撞「凭据没备好」）。

排除面为什么不是 `.gitignore`：`.gitignore` 是**被跟踪的文件**，改它会进交付面；
`.git/info/exclude` 才是 git 自己的本地排除面。worktree 里 `.git` 是文件（`gitdir: …`），
git 只认**共用 git 目录**里的 `info/exclude`（本机实测：写 per-worktree 那份不生效）。

落地位置（网关层）：
- 合同类型与校验：`src/stratix-gateway/mcp/types.ts`（`TaskCredentialPreset` / `parseTaskCredentialPresets`）；
- 复制 + 权限 + 排除 + 接线：`src/stratix-gateway/agent/AgentOrchestrationService.ts`
  （`applyCredentialPresets` / `withCredentialPresetLifecycle`）；
- 组合根接线：`src/stratix-gateway/service/task-execution.ts`（工作区托管器套一层预置）。

### 四、与「预置目录登记」（presetPaths）的关系

`presetPaths`（task_1798177939438_15）管的是**交付面**：预置目录不计入交付物、不进集成分支。
本单管的是**git 面**：预置目录不进 git 索引。两个闸门互补，缺一不可：
只有交付面排除 ⇒ 凭据仍可能被 worker 的 WIP 快照 commit 进去；
只有 git 排除 ⇒ 交付审计仍会把预置目录算成「越界改动」。

### 五、已知缺口（如实记）

派单受理面（`stratix_task_assign` / `stratix_task_dispatch` 读 `workspace` 参数并落任务记录）
**不在本单写范围内** ⇒ 合同里带 `credentials` 的**入参接线**尚未落地。
机制侧已就位：合同字段的形状与校验、网关侧预置（复制 / 0600 / git 排除 / fail-fast）齐备，
派单面只要在读 `workspace` 时把 `credentials` 带上（`parseTaskCredentialPresets` 现成），
其余链路无需改动（任务记录的 `workspace` 是整段透传，运行期读得到该字段）。

## 一等管线对象（task_1798220727984_47 · R2 采信 task_1798224451212_60）

**管线形态**：有序段列表（一段挂一个在册 missionId，段状态三值 pending → active → done，
**无失败态**）；判据单源在 `src/core/mission/mission-pipeline.ts`（建管线裁决 + 推进归约纯函数），
`manager.ts` 只取相位事实跑动作。持久化走**既有快照机制**：boot 把 `exportPipelines()`
注入 `world-persist`（快照可选 `pipelines` 键，缺省/空 ⇒ 老档零变化），恢复经 `importPipelines`
整份替换 + 快照侧宽容解析（单条脏数据整条丢弃，不挡其余档案）；管线不经 store，
落盘靠变更旁路（`setPipelineChangeListener` → `notifyExternalChange`，回调抛错静默、boot stop 撤登记）。

**段完成自动激活下一段**：判据 = 段挂 mission 相位 `done`；触发点 = 编组任务进终态的那一拍
（`commit` 的 enteringTerminal 之后同步扫相关管线，连续两段瞬间完成不丢拍）。严格有序，
至多一个 active 段；激活动作唯一执行点是 `decideMission(accept)` —— WIP 闸、依赖门、
超预算停显确认等既有守门一道不少，**管线是编排层，不是旁路**。

**WIP 守恒（闸拒不硬推）**：激活被拒（在制满载 / 依赖未满足）**不改归约结果** ——
段保持 active（「轮到它了」是管线自己的事实），下一次推进（终态扫描 / 显式
`stratix_pipeline_advance`）自然重试同一段，Notice 点名管线与段号；全程零部分推进、零绕闸写入。

**幂等级联补齐**：段 mission 已过确认点（confirmed / running / awaiting_review）⇒ 段直接对齐
active、**不重复 confirm**；cancelled / 不在名册 ⇒ 段如实卡住 + note（不自动跳段不自动报失败，
处置权在人）；归约实质无变化 ⇒ 零写入（`updatedAt` 不动），重复 advance 幂等。

## 交付点验信号（task_1798251146645_4 · 缺失留痕，不改判定）

**背景**：worker 只交付了合同 deliverables 里的一类文件却照样 completed 过审 —— 缺失无人知晓。
**机制**：completed 收尾落盘后（G2 已过、编组未终态）、关单之前，把 deliverables 的**写语义**摞
（`splitDeliverablePaths(...).writePaths`，与派单预检同一把尺，读语义参考不点验）逐条对工作树核对：
文件存在即命中，否则目录按「存在且非空」命中；占位形态路径按已知目录前缀归口。
**信号**：缺失清单非空 ⇒ 编组检查点一条（note ≤300 码点，照失败检查点纪律）+ 一条 `[task-service]`
日志，点名声明原文与缺失计数；**只留痕不改判定**（判定语义与关单时序零改动，消费另立单）。
**fail-open**：无 deliverables / 提取不出写路径 / 工作树未知 / 窄口未接 / 探测抛错 ⇒ 零信号零开销。
**落点**：判定本体 `inspectDeliverableCheckpoints`（纯函数）在 `src/app/services/task-service.ts`；
Node 探测壳由组合根 `src/stratix-gateway/service/task-execution.ts` 装配处注入（缺省不接 = 关闭）。
**测试钉**：`src/app/__tests__/task-service-deliverable-checkpoint.test.ts`
（齐⇒无信号；缺⇒点名清单；空⇒零信号；窄口未接⇒零信号）。

## 管线段的目标仓归属与跨仓段路由（task_1798252230126_6）

管线段可声明 `repo`（词表单源 = task-engine 的 `PIPELINE_REPO_IDS`：`stratix` 主仓 /
`world` world 仓；缺省 / null = 主仓；词表外整体拒绝 `pipeline-repo-invalid`，issues
逐条点名「第 N 段」，零部分推进）。路由单源 = `PIPELINE_REPO_INSTANCE_MAP`：
主仓段 → `wsp_sandbox`、world 段 → `wsp_world`（`missionPipelineSegmentInstanceId`）。

**WIP 预读按段路由**：管线激活逐段读**该段自己的仓**的 WIP 闸（主仓满载不顶 world 段
的门，反之亦然）；真闸单源仍在 `decideMission(accept)`（读 mission.instanceId）——
管线只改预读读口，不发明第二道闸、不发明新相位、不旁路 confirm。激活被拒不改归约
（段保持 active 待重试、占用零溢出），与既有 WIP 守恒同一口径。

**随档与工具面**：段 repo 随世界态快照落档（老档缺键 = 主仓，纯加键不升版本；脏值
降级主仓不整条丢）；推进归约重建段对象必须**整段浅拷贝**（只给 missionId+status 会把
world 段的仓抹掉——推进一轮路由失忆，已修并钉）。MCP `stratix_pipeline_create` 的
`repos` 入参逐段对齐，回执 / query 摊平 `repo`；词表外值在入参 schema 门即
`invalid_arguments`（core 的建档裁决是直调面兜底）。
