# 编组任务的血统重评：合并后自动关单

- 任务：task_1797351169290_48（minimax 试墨）
- SPEC / mission：mission_1797347877314_48（R3）
- base：origin/master 318f91f5（含项目注册原语 + 死亡来源链 + D1 建筑解耦三次合并）
- 日期：2026-12-16

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797351169290_48/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-lineage-reeval-r3
```

## 0. 一句话

待复核（awaiting_review）的编组任务若**唯一未过的检查点是「交付不在 master 血统」**，
在有人看板（stratix_mission_status）那一刻**重新跑一遍血统探针** —— 已并回就**受控推进**
awaiting_review → done（等价一次 stratix_mission_complete，检查点留痕）；
探针判不了 / 未并回 / 别的门没过 ⇒ **行为完全不变**。

## 1. 起点：实现点在哪（顺 task.ts 的自动回报链读出来的）

| 环节 | 位置 | 事实 |
|---|---|---|
| 交付证据入账 | src/app/services/task-service.ts → createTaskService | 角色任务收尾时把交付审计的 headCommit + 改动清单记进 MissionDeliveryLineageLedger（进程内、有界 64×64） |
| 血统探针 | 同文件 createGitDeliveryLineageProbe | git merge-base --is-ancestor <commit> origin/master；**基线是 origin/master**，正结论缓存、负结论不缓存 |
| 守门登记 | 同文件 setMissionDeliveryLineageGuard | 把判定结论交给 core 的关单守门端口（core 只认结论，不跑 git） |
| 回报落点 | src/stratix-gateway/service/mission-report.ts → settleMissionFromTaskReport | completed 回报 → deps.mission.settleMission(missionId)（**running → awaiting_review，不关单**） |
| 血统留痕 | src/core/mission/manager.ts → settleMission → noteDeliveryLineageOnSettle | 越线就记一条检查点：交付血统检查：<越线清单>（关单前须先合并进 master；纯报告交付豁免） |
| 关单门 | src/core/mission/manager.ts → completeMission | 相位门（只认 awaiting_review）→ 需求门守门 → 血统守门 → 相位机 |

**缺口**：自动收尾只落 awaiting_review 并留痕；父会话合并 push 进 master 之后，
**没有任何时机自动重评** ⇒ 这条单永远停在待复核，只能人工 stratix_mission_complete
（实证：mission_1797332780639_117，砌墨 R3，2026-12-15）。

## 2. 取舍：触发时机选「读路径惰性重评」，不选「stratix_delivery_merge 完成回调」

**选了读路径（stratix_mission_status）**，理由三条：

1. **判据在回调那一刻还没翻**：血统探针的基线是 origin/master —— 交付**推上远端**之后结论才会变；
   而 stratix_delivery_merge 只做**本地**合并（git merge --no-ff，不 push，见
   src/stratix-gateway/service/delivery-merge-node.ts）⇒ 回调那一刻探针仍判「未并回」，
   白跑一趟（本地 master 前进 ≠ 交付进了 origin/master 血统）。
2. **推完之后第一个可观测的动作就是查状态**：手动关单原本也发生在这一刻 ⇒ 重评放在这里，
   时机正好落在「该关单」的那个点上（父会话不必多跑一步）。
3. **其它候选时机都更晚或不可观测**：stratix_release_deploy（发版验证）确实是「合并之后」，
   但它不在本单 SPEC 的两个候选里，且并非每次复核都走发版部署。

**读路径的代价（明说）**：stratix_mission_status 在 MCP 工具矩阵里仍标「只读」，
现在它有一处**受控写入**（上面那次推进）。写入范围被四道门卡死（见 §3），且写的是**相位机认可的迁移**
（走 completeMission ⇒ 同一条相位机、同一道需求门、同一道血统门）。
为不误导调用方，工具 description 的「边界」一行已改成如实说明这个例外。

**刹车（性能）**：重评要真跑 git 探针（每条交付一次 merge-base），而读路径可能高频 ⇒

- 每条编组任务 **30 秒冷却**（lineageReevaluationCooldownMs，构造参数可注入；0 = 不节流）；
- 一次看板调用**最多重评 8 条**（其余留给下一次看板）；
- 探针本身的正结论缓存照旧（已并回的 commit 第二次问不跑 git）。

## 3. 方案：core 侧「四道门 + 一次受控推进」

判定与推进全在 core/mission/manager.ts 的 reevaluateDeliveryLineage（core 零 IO：只问守门端口拿结论）：

| 门 | 判据 | 不通过时的行为 |
|---|---|---|
| ① 相位门 | 相位必须是 awaiting_review | 不动（not-awaiting-review） |
| ② 血统门 | 必须**有**血统检查点（交付血统检查： / 交付血统越线 / 血统重评） | 不动（no-lineage-checkpoint）—— 不是卡在血统上的任务不参与 |
| ③ 别的门 | 没有别的未过检查点：需求门 / 人工评审 / 角色任务失败 / 基础设施失败 / 零改动交付 | 不动（other-checkpoint-open） |
| ④ 探针 | 重新问守门：**没有越线、也没有判不了** | 不动（still-off-master / probe-unknown） |

四门全过 ⇒

1. 先写检查点留痕：血统重评自动关单（触发时机：stratix_mission_status 读面（血统惰性重评））：交付血统复核通过（已并回 master 血统），推进 awaiting_review → done；
2. 再调 completeMission(missionId) —— **与 stratix_mission_complete 同一个入口**
   （相位机裁决 + 需求门 + 血统门在里面**再跑一遍**）⇒ 不是绕过相位机的新后门；
3. 万一那一刻守门拒了（相位原样不动），追一条纠正留痕（此时仍是非终态，检查点写得上去）。

**「唯一未过检查点」的识别口径**（检查点形状只有 {at, note}，core 契约不扩字段 ⇒ 靠行首标记）：

- 血统标记（写侧与读侧共用一份，在 core/mission/lineage.ts）：交付血统检查： / 交付血统越线 / 血统重评；
- 未过标记（同样集中在 lineage.ts 的规则表里，每条能指回它的写侧）：
  [需求门（requirement-gate.ts）、角色任务 … 失败：（core/mission/machine.ts）、
  基础设施相位失败 / 零改动交付（service/mission-report.ts）、
  转人工评审 / 自动重派已达上限（manager 的 reopenMission）；
- 人工评审另有结构化字段 manualReviewReason（同口径，双保险）。

## 4. 改动文件（7 改 + 1 新增 + 1 文档）

| 文件 | 改了什么 |
|---|---|
| src/core/mission/lineage.ts | 新增纯函数：血统检查点行首标记（MISSION_LINEAGE_CHECKPOINT_PREFIX / MISSION_LINEAGE_CHECKPOINT_MARKERS / isMissionLineageCheckpointNote）与「未过检查点」规则表（findBlockingCheckpointNote）。零 IO、既有判据一字未改。 |
| src/core/mission/manager.ts | 新增 reevaluateDeliveryLineage(missionId, { trigger })（四门 + 受控推进 + 留痕）、结果类型（MissionLineageReevaluationCode / MissionLineageReevaluationResult）、冷却选项 lineageReevaluationCooldownMs（缺省 30s）、节流表（256 条上限，超限按最旧淘汰）；自动收尾的血统检查点改用共享前缀常量（写读同源）。 |
| src/stratix-gateway/mcp/types.ts | 新增窄口类型 MissionLineageReevaluator = Pick<MissionManager, 'reevaluateDeliveryLineage'> + host 端口 missionLineageReevaluator?（缺省不挂 ⇒ 行为逐字不变）。 |
| src/stratix-gateway/mcp/context.ts | CoreMcpHostOptions 加同名选项并透传到 host（缺省不挂）。 |
| src/stratix-gateway/index.ts | 生产接线：service.mission（带需求门守门的那份 manager）→ 端口；公共端点与副驾端点**同一个实例**。 |
| src/stratix-gateway/mcp/tools/mission.ts | stratix_mission_status 在返回状态**之前**触发惰性重评（单条 + 列模式）；工具 description 的「边界」行改为如实说明这个唯一例外。 |
| docs/MISSION-GOVERNANCE.md | 新增「血统重评（合并后自动关单 · mission_1797347877314_48 R3）」一节：口径、触发时机取舍、代价与刹车、不做什么。 |
| src/stratix-gateway/mcp/__tests__/mission-lineage-reeval.test.ts（新增） | 7 条用例（见 §5）。 |

## 5. 测试（验收③：两条路径 + 防误关）

夹具是**真 store + 真 core mission manager**（注入假血统守门当假探针）+ **真 MCP 工具面**
（不打桩 core —— 自动关单要真的过一遍相位机，否则测的是回执长得对）：

1. ✅ **合并后自动关单**：交付已并回 ⇒ 查状态后相位 done，检查点含「血统重评自动关单」与触发时机；
2. ✅ **未合并维持 awaiting_review**：探针仍判越线 ⇒ 相位原样、**不写**自动关单留痕；
3. ✅ 探针判不了（unknown）⇒ 维持 awaiting_review（不猜、不误关）；
4. ✅ 需求门未过（守门拒绝）⇒ 不自动关单；
5. ✅ checkpoint 里有别的未过检查点（[需求门·G0 待答]）⇒ 不自动关单；
6. ✅ 没有血统检查点的待复核任务（它等的不是血统）⇒ 不自动关单；
7. ✅ 宿主没挂窄口（stdio 等）⇒ 读路径行为与此前逐字不变（不自动关单、不报错）。

## 6. 验证输出摘要

```
$ npm run typecheck            # tsc --noEmit（先 build:task-engine）
TYPECHECK_EXIT=0

$ npx jest src/stratix-gateway/mcp src/core/needs-you --silent     # 合同命令
Test Suites: 73 passed, 73 total
Tests:       1148 passed, 1148 total
Time:        8.654 s

$ npx jest --silent                                              # 全量（回归）
Test Suites: 1 skipped, 825 passed, 825 of 826 total
Tests:       19 skipped, 12869 passed, 12888 total
Time:        269.932 s
```

（工具链：mise 装的 Node 23.11.1 / npm 10.9；jest 本地 maxWorkers=2，未与别的 CPU 密集任务并行。）

## 7. 已知边界（不夸大）

- **血统判据仍以 origin/master 为基线**：交付必须**推上远端**才判已并回；只合到本地 master 不算数
  （与既有守门口径一致，本单没改）。
- **证据台账是进程内的**（MissionDeliveryLineageLedger，64 编组 × 64 任务）：判与关单要在同一进程；
  证据被淘汰时守门「跳过校验」⇒ 重评会看到「没有越线也没有判不了」而放行（与既有门「不误杀」口径同源，
  不是本单新引入的宽松）。
- **读路径会写相位**（唯一例外，已在工具 description 与治理文档写明）；若后续要求「只读工具绝不写」，
  应把触发点挪到 stratix_release_deploy（发版验证）之类的写工具上。
- **世界快照读面（stratix_world_snapshot）没有接重评**：本单只选了 stratix_mission_status
  （SPEC 给的两个候选里二选一）；要扩到 snapshot 只需在同一处复用同一个窄口。
- **检查点识别靠行首标记**（core 契约里检查点只有 {at, note}）：新增别的「未过」检查点写法时，
  要同步 core/mission/lineage.ts 的规则表，否则那条会**不被当作挡门项**（偏保守：不会误关，只会少关）。
- **没有做的事**：没改 awaiting_review → done 只认显式关单的语义本身（自动收尾路径仍只落待复核）；
  没开 allow_off_master 的 MCP 参数；没放宽任何门禁；没删 / 没 skip 任何既有测试。

## 8. 分支

- 分支：autopilot/mission-lineage-reeval-r3（本地提交，**未 push / 未开 PR / 未 merge**）
- 起点：318f91f5（origin/master @ 2026-12-16 01:05）