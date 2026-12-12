```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797111522804_41/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797111522804_41
```

# G2 审计 headCommit 回填最终 WIP 提交

- 任务：mission_1797109782917_54
- 执行者：衡镜
- 日期：2026-12-13

## 证据与原因

任务合同给出的两起结果信封表明，`g2.changes` 是工作区相对基线的真实差异，但 `g2.headCommit` 仍是复核时点 HEAD，而不是 settle 落盘的最终 WIP 提交。本任务未复演这两起历史任务。

源码核对结果：

- `src/app/services/task-workspace-lifecycle-node.ts:783-802`：`reviewDelivery()` 先执行并登记审计，`settle()` 后执行现场保存。
- `src/app/services/task-workspace-lifecycle-node.ts:874-880`：settle 创建 `chore(stratix): WIP <taskId>` 提交后读取最终 HEAD。
- `src/app/services/task-result-node.ts:139-189`：`workspaceChanges()` 已在活工作区与 rescue 目录两条路径计算 `headCommit` 和 `wipCommit`。
- `src/app/services/task-result-node.ts:376-383`（修改后）：G2 投影原先直接采用 `deliveryAudit.headCommit`，因此保留了复核时点语义。

## 方案选择

选择方案 a：settle 完成后回填 `g2.headCommit`。

结果信封组装时，若 `workspaceChanges()` 返回非空 `wipCommit`，则以最终 WIP 提交覆盖 `g2.headCommit`；若没有 WIP 提交，则保留 `deliveryAudit.headCommit`。`g2.baseCommit` 始终来自原交付审计，不变。

选择理由：合同要求 `g2.headCommit` 能回答“这份 diff 对应哪个提交”，直接校正现有字段即可满足消费方，无需增加 `committedHeadCommit` 或扩大信封形状。原始 `delivery.json` 不改写，复核时点证据仍保留在交付审计中。

G2 五门的判定内容与判定方式均未修改。`postMortem` 仍在 settle 后执行并直接投影自身审计，未应用 G2 回填逻辑。

## Diff 映射

| 位置 | 改动 |
| --- | --- |
| `src/app/services/task-result-node.ts:376-380` | `g2.headCommit` 优先采用 `workspace.wipCommit`，无 WIP 提交时回退到 `deliveryAudit.headCommit`。 |
| `src/app/__tests__/task-result-envelope.test.ts:137-141` | 在保留工作区场景钉住复核先于 settle：复核审计 HEAD 等于基线，settle 后 HEAD 变为新提交。 |
| `src/app/__tests__/task-result-envelope.test.ts:159-162` | 断言服务重建前后 `g2.baseCommit` 保持基线，`g2.headCommit` 等于最终 WIP 提交。 |
| `src/app/__tests__/task-result-envelope.test.ts:178-227` | 新增 `retain: false` 场景：工作区回收后从 rescue 证据识别 WIP 提交，信封仍回填最终提交且基线不变。 |

### 既有断言调整清单

- `G2 scope/verification/audit 在结果服务重新构造后仍从持久证据读回`：新增复核时点与 settle 时点的 HEAD 断言，并在既有 `g2` 匹配中新增 `headCommit: settlement.headCommit`；原有 `baseCommit`、变更列表、验证记录及重建一致性断言均保留。
- 未修改 `task-post-mortem.test.ts` 的任何断言。
- 未删除或放宽任何 G2 判据断言。

## 验证清单与数字

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过，TypeScript 0 错。 |
| `npx jest src/app/__tests__/task-result-envelope.test.ts src/app/__tests__/task-workspace-lifecycle.test.ts src/app/__tests__/task-post-mortem.test.ts --silent` | 3/3 套件通过，34/34 测试通过，0 快照。 |
| `git diff --check` | 通过，无空白错误。 |

定向测试明细：`task-result-envelope.test.ts` 11 条、`task-workspace-lifecycle.test.ts` 10 条、`task-post-mortem.test.ts` 13 条。

## 写范围自查

实际代码与测试改动仅位于：

- `src/app/services/task-result-node.ts`
- `src/app/__tests__/task-result-envelope.test.ts`
- `reports/weak-model/g2-headcommit-backfill-20261213.md`

以上路径均在合同允许范围内。未修改 `src/hud/`、`src/world/`、`src/stratix-gateway/`、`src/app/services/task-service.ts`、`packages/task-engine/` 或 `docs/`；未 push、未开 PR、未 merge，未写主检出或其他 worktree。

合同指定的 `docs/UBIQUITOUS-LANGUAGE.md` 在开工工作区不存在，同名文件检索也无结果；因此无法读取该术语文件，且未越界创建或修改 `docs/`。
