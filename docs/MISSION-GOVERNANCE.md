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

## 已知边界

- **证据台账是进程内的**（`MissionDeliveryLineageLedger`，有界：64 条编组任务 × 每单 64 条证据，
  超出按最旧淘汰；淘汰掉的那条判不到 ⇒ 不拦，宁可漏拦不误杀）。
  判与关单必须在**同一个进程**里才有证据可比：gateway（MCP）进程同时持有跑任务的服务与编组管理器 ✓；
  Electron 应用进程（非远程模式）同理 ✓；远程模式下的真相在 service 进程，MCP 关单也走那里 ✓。
- **证据只在托管工作区路径产生**：任务走了工作区租约（有交付审计）才有 `headCommit` 与改动清单；
  没有交付证据 ⇒ 没有可判的对象 ⇒ 跳过（不误杀）。
- 探针的 git 调用有 5s 超时；`child_process` 不可用时（渲染层）恒为「判不了」⇒ 跳过校验。
