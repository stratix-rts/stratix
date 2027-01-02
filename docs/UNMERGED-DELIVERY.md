# 未并回交付（unmerged delivery）—— 只读判定与读面口径

> @since task_1797175679268_3；判据口径修正 @since task_1797202141806_16，R3 复刻 @since task_1797205767669_33；
> stranded 残留受控废弃 @since task_1798848942274_16；跨副本废弃 @since task_1798853564347_31。
> 术语照 docs/UBIQUITOUS-LANGUAGE.md（血统 / 读口 / 写范围 / 编组任务）；
> 本文件是**口径说明**，不是规范 —— MCP 工具契约的权威描述在 docs/MCP-SPEC.md §2.55。

## 1. 判据

一份**已完成任务**的交付是否已并回当前基线，判据单源：

```bash
git merge-base --is-ancestor <head> <当前基线 origin/master>
```

退出码 **0** = head 已是当前基线的祖先（已并回，merged）；**1** = 不是（未并回，unmerged）；
其它（128 等：基线或提交不可达 / git 不可用 / 超时）= **判不了（unknown）** —— 不猜。

- `<head>` = 任务结果信封 `workspace.headCommit`（工作区分支末端提交）；
- `<当前基线>` = **服务侧当前基线 `origin/master`** —— 与同库先例
  `src/app/services/task-service.ts` 的 `createGitDeliveryLineageProbe`（禁改参照）同款，
  关单守门与本读口因此用同一把尺子；
- **不是**信封里的 `workspace.baseCommit`（每条交付自己的**分叉点**）：交付分支从分叉点长出，
  head 按构造恒是分叉点的**后代** ⇒ `--is-ancestor <head> <baseCommit>` 对任何有提交的交付
  **恒为假** ⇒ 已并回的交付全被误报成「未并回」（2026-12-14 实测：最近 60 条真机交付里 33 条被误报）。
  这是本单修掉的旧口径（task_1797202141806_16 之前）。

> 信封里的 `workspace.baseCommit` 仍有价值：条目上的 `base_commit` / `baseCommit` 字段照旧带它，
> 但它只是**这条交付自己的分叉点**（供人定位分支），不参与并回判定。

## 2. 判定三态与资格门槛

头部血统纯函数：`src/core/needs-you/delivery-lineage.ts`（零 IO，探针可注入）。
三态判定只回答「交付头是否已并回」；结果信封里的 stranded 残留是另一项事实，处理口径见 §7。

- 资格门槛 `hasDeliveryLineageSubject`：`status === 'completed'`、head/base 都是**可判定的非空提交指称**
  （非空白、非 null、非字面量 `"null"` —— 信封 JSON 往返会把空值落成字面量）、且 `head ≠ base`。
  不满足 ⇒ **无资格**：不算 unmerged，也不算 unknown；
- 判定 `probeDeliveryLineage(subject, probe)`：探针 true ⇒ merged / false ⇒ unmerged / null ⇒ unknown /
  探针抛错 ⇒ unknown。unknown 不冒充任何结论 —— 报成 unmerged 会催人合并已并回的交付，
  报成 merged 会让人漏掉悬空的交付，两边都是误报。

## 3. Node 探针实现

`src/app/services/delivery-lineage-node.ts` 的 `createGitDeliveryLineageProbeNode`：
spawnSync + 5000ms 超时 + `windowsHide`，**正结论（已并回）缓存**（当前基线只往前走 ⇒ 单调有效），
「未并回」不缓存（父会话合并后结论会翻）。`cwd` 可注入（gateway 组合根传仓库根），
`runGit` 可注入（测试替身，不碰真仓），`baselineRef` 可注入（缺省 `origin/master`；测试替身指向临时仓）。
探针的**第二个入参**（信封里的交付时分叉点）照 core 的 `DeliveryLineageProbe` 契约收下，但**不参与判定**
（拿它当基线就是 §1 记的那个恒假 bug）。

## 4. 收件箱一路（needs_you）

- 类别词：`unmerged_delivery`（NeedsYouKind 第七值）；展名「未并回交付」；blockedKind = decision。
- **拼装层先判、core 只画**：gateway 的 `readNeedsYou` 把已完成的信封逐条判定，**只把 unmerged 的**
  喂给 `buildNeedsYouSummary` 的 `unmergedDeliveries` 入参；merged / unknown / 无资格不入列，
  unknown 与探针不可用在 `sources.task_results` 数据源状态里如实说明，不冒充「没有」。
- 条目字段：任务号（taskId）、分支（branch）、交付时分叉点（baseCommit，仅供定位分支）、完成时间
  （since = timing.completedAt ?? endedAt；没有就 ageUnknown）。

## 5. MCP 工具

`stratix_unmerged_deliveries`（只读）：按副本 / 时间窗列出未并回交付，**默认 50、上限 200、cursor 分页**
（单页账本上限 100 ⇒ 单次读口翻两页）。探针实例挂在 McpHost（`deliveryLineage` 可选口，缺省不挂 = 行为不变），
正结论缓存跨调用存活。


## 6. failed 交付也进清单（@since task_1797854573942_16）

> 口径补白：§2 的资格门槛原本只认 `completed` 状态的任务（`hasDeliveryLineageSubject`）。
> 本单起**failed 任务也进清单** —— 失败但**留下了交付快照**的交付，恰恰是最需要被人看见的一类：
> 任务死在「写交付报告」步（真机 m35），活儿其实干完了（门禁全绿、快照 `d3d0f3a9` 在册），
> 之前只能靠父会话手工 `git merge` + `stratix_delivery_merge rescue=true` 补台账才并回。

- 资格门槛 `hasFailedDeliveryLineageSubject`（`src/core/needs-you/delivery-lineage.ts:114`）：
  `status` ∈ {`failed`, `cancelled`}、head/base 都是**可判定的非空提交指称**、且 `head ≠ base`。
  不满足 ⇒ **无资格**：不算 unmerged，也不算 unknown（压根没有交付）；
- 判定 `probeFailedDeliveryLineage`（同文件 :127）：探针 true ⇒ merged / false ⇒ unmerged /
  null 或抛错 ⇒ unknown —— 与 completed 路径**同一把尺**（`git merge-base --is-ancestor`）。
- 扫描窗口：未并回清单此前只扫 `done` 视图的结果窗；本单起**另开一个 `failed` 结果窗**
  （`src/stratix-gateway/mcp/tools/governance.ts:843` 的 `readFailedResultsWindow`），
  两个窗口合起来扫（:948）。
- **排除事实照旧两类**：① discard 账本（第一类）；② 合并台账（第二类 —— 台账记了已并回且
  台账提交在基线血统上 ⇒ 不列）。failed 交付走**产品原生并回**（`stratix_delivery_merge
  merge_failed=true`）后落的那行台账，就是第二类排除事实 ⇒ **并回后该交付随即不再出现在清单里**
  （契约三态之三）。
- 零交付且没有 stranded 残留的 failed（`head == base`）**不进清单**，也**不混进 `unknown_count`** ——
  清单里的一行就是「有一笔交付悬着」；零交付但仍有未提交残留时按 §7 列入。

## 7. stranded 残留与受控废弃（@since task_1798848942274_16）

结果信封的 `outOfScopeUntracked` / `untrackedNotCommitted` 记录收尾时**仍未进任何提交**的文件。
`judgeDeliveryEnvelope` 把两键去重、排序后投影为清单条目的 `stranded_untracked`，不在 MCP 再做 git 判定。
它与 §2 的头部三态按下面的口径组合：

| 头部血统 | stranded 残留 | 清单判定 | `stratix_task_discard_delivery` |
|---|---|---|---|
| `merged` | 无 | 已并回，不列 | 仍 `illegal_transition`：没有可废弃的东西 |
| `merged` | 有 | `unmerged`，列出残留文件 | 允许**只废弃未提交残留** |
| `unmerged` | 任意 | `unmerged` | 走既有资格门；failed/cancelled 仍须现场已落盘 |
| `unknown` | 任意 | `unknown`，不把判不了猜成未并回 | 走既有资格门，回执 `verdict=unknown` |

对「头已并回 + 有残留」执行废弃时：

- 仍复用 `delivery-discards.json` 与既有废弃审计，不增加第二套状态机；重复调用回
  `status=already_discarded`、`changed=false`，首次标记的时刻 / 归属 / 理由不改；
- 成功回执保留既有 `status` / `verdict`，另带 `discard_scope=stranded_untracked`、
  `stranded_untracked` 文件清单、`head_verdict=merged` 与说明，明确**已并回头部没有被改成 discarded**；
- 不改任务相位、不改合并台账、不删除残留文件、工作区、分支或救援证据；
- `stratix_unmerged_deliveries` 继续按既有 discard 账本排除该任务；用同一数据目录重建宿主（重启）后也不复活。

操作指引：先读条目里的 `stranded_untracked`。要保留残留实现，就让 worker 补提交或按合同流程扩写范围后再并回；
确认残留不再需要，才调用 `stratix_task_discard_delivery` 并给出具体 `reason`。这个出口只清理治理清单中的
未提交残留事实，不是删除文件或撤销已经并回的提交。

## 8. 跨副本受控废弃（@since task_1798853564347_31）

先用 `stratix_unmerged_deliveries { instanceId: "wsp_world" }` 确认目标副本里的交付，再把同一个
`instanceId` 交给 `stratix_task_discard_delivery`，并以 **world 的活跃 driver** 调用：

```json
{
  "taskId": "task_…",
  "reason": "确认这份 world 交付不再需要",
  "driver": "external:xunji",
  "instanceId": "wsp_world"
}
```

- 缺省不传 `instanceId` 时仍只认当前活跃副本，老调用与回执形状不变；显式传值才启用跨副本定位。
- 任务、driver 鉴权、废弃账本/审计和回执都指向同一目标副本。sandbox 的活跃 driver 不能操作 world；
  world 没有活跃 driver 时仍回 `driver_not_active`，显式副本不是绕过鉴权的通道。
- 错副本、未知副本或任务实际属于另一副本均回 `task_not_found`，账本与审计零写入；重复调用仍按
  `already_discarded` / `changed=false` 幂等处理，首次标记不改。
- 全程不调用 `project.enter` / `project.exit`，不改 UI `activeInstanceId`，也不改世界快照。
  `stratix_task.discard_delivery` 与旧工具入口复用同一 ToolSpec，参数和语义相同。
- 显式跨副本回执、账本和审计带 `instance_id`；原始 ToolSpec 的 `poll.args.instance_id` 指向目标副本，
  注册面按统一参数方言投影为 `poll.args.instanceId`。stranded 合并头的处置规则仍按 §7，不因跨副本改变。
