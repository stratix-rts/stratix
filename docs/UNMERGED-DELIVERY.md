# 未并回交付（unmerged delivery）—— 只读判定与读面口径

> @since task_1797175679268_3。术语照 docs/UBIQUITOUS-LANGUAGE.md（血统 / 读口 / 写范围 / 编组任务）；
> 本文件是**口径说明**，不是规范 —— MCP 工具契约的权威描述在 docs/MCP-SPEC.md §2.55。

## 1. 判据

一份**已完成任务**的交付是否已并回基线，判据单源：

```bash
git merge-base --is-ancestor <head> <base>
```

退出码 **0** = head 已是 base 的祖先（已并回，merged）；**1** = 不是（未并回，unmerged）；
其它（128 等：基线或提交不可达 / git 不可用 / 超时）= **判不了（unknown）** —— 不猜。

- `<head>` = 任务结果信封 `workspace.headCommit`（工作区分支末端提交）；
- `<base>` = 信封 `workspace.baseCommit`（交付时分支的起点）—— **每条交付自己的基线**，
  不拿 origin/master 一刀切（关单守门的血统探针在 app/services/task-service.ts，口径同源、基线钉死，本单不动它）；
- 参照实现：`src/app/services/task-service.ts` 的 `createGitDeliveryLineageProbe`（禁改参照）。

## 2. 判定三态与资格门槛

纯函数：`src/core/needs-you/delivery-lineage.ts`（零 IO，探针可注入）。

- 资格门槛 `hasDeliveryLineageSubject`：`status === 'completed'`、head/base 都是**可判定的非空提交指称**
  （非空白、非 null、非字面量 `"null"` —— 信封 JSON 往返会把空值落成字面量）、且 `head ≠ base`。
  不满足 ⇒ **无资格**：不算 unmerged，也不算 unknown；
- 判定 `probeDeliveryLineage(subject, probe)`：探针 true ⇒ merged / false ⇒ unmerged / null ⇒ unknown /
  探针抛错 ⇒ unknown。unknown 不冒充任何结论 —— 报成 unmerged 会催人合并已并回的交付，
  报成 merged 会让人漏掉悬空的交付，两边都是误报。

## 3. Node 探针实现

`src/app/services/delivery-lineage-node.ts` 的 `createGitDeliveryLineageProbeNode`：
spawnSync + 5000ms 超时 + `windowsHide`，**正结论（已并回）缓存**（master 只往前走 ⇒ 单调有效），
「未并回」不缓存（父会话合并后结论会翻）。`cwd` 可注入（gateway 组合根传仓库根），
`runGit` 可注入（测试替身，不碰真仓）。

## 4. 收件箱一路（needs_you）

- 类别词：`unmerged_delivery`（NeedsYouKind 第七值）；展名「未并回交付」；blockedKind = decision。
- **拼装层先判、core 只画**：gateway 的 `readNeedsYou` 把已完成的信封逐条判定，**只把 unmerged 的**
  喂给 `buildNeedsYouSummary` 的 `unmergedDeliveries` 入参；merged / unknown / 无资格不入列，
  unknown 与探针不可用在 `sources.task_results` 数据源状态里如实说明，不冒充「没有」。
- 条目字段：任务号（taskId）、分支（branch）、基线（baseCommit）、完成时间（since = timing.completedAt ?? endedAt；
  没有就 ageUnknown）。

## 5. MCP 工具

`stratix_unmerged_deliveries`（只读）：按副本 / 时间窗列出未并回交付，**默认 50、上限 200、cursor 分页**
（单页账本上限 100 ⇒ 单次读口翻两页）。探针实例挂在 McpHost（`deliveryLineage` 可选口，缺省不挂 = 行为不变），
正结论缓存跨调用存活。
