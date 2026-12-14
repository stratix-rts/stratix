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
比对（**与 G2 同一把尺子**：`@stratix/task-engine` 的 `auditTaskWriteScope`）。差集非空 ⇒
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

## 已知边界

- **证据台账是进程内的**（`MissionDeliveryLineageLedger`，有界：64 条编组任务 × 每单 64 条证据，
  超出按最旧淘汰；淘汰掉的那条判不到 ⇒ 不拦，宁可漏拦不误杀）。
  判与关单必须在**同一个进程**里才有证据可比：gateway（MCP）进程同时持有跑任务的服务与编组管理器 ✓；
  Electron 应用进程（非远程模式）同理 ✓；远程模式下的真相在 service 进程，MCP 关单也走那里 ✓。
- **证据只在托管工作区路径产生**：任务走了工作区租约（有交付审计）才有 `headCommit` 与改动清单；
  没有交付证据 ⇒ 没有可判的对象 ⇒ 跳过（不误杀）。
- 探针的 git 调用有 5s 超时；`child_process` 不可用时（渲染层）恒为「判不了」⇒ 跳过校验。
