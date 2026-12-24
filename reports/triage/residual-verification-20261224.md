# 处置表「已含候选」10 条残差逐文件核验（2026-12-25，mission_1798087854245_4 交付）

> 方法：只读 git 取证。对每条取交付分支 `stratix/<task_id>` 的 head_commit（与 unmerged_deliveries 台账 head_commit 逐一比对一致），
> 以 `git merge-base origin/master <tip>`..`tip` 取变更文件清单，逐文件对 `origin/master=bfc17002` 判定：blob 等价 / 新增行命中比 / 语义归宿（链后版本、目标文件删除、机制替代）。
> 抽查历史（处置表 v1=a9768422 的 1/7、3/14 等条目）升级为全量逐文件核验，共 89 文件。

## 结论

**10 条全部「已含」**，无 cherry-pick 可并候选。其中 3 条各有 1 个从未入 master 的 worker 报告残差
（`reports/weak-model/task_1797732901932_65.md`、`task_1797783090699_42.md`、`task_1798037139833_15.md`），
已随本提交回收进 master（weak-model 评测记录留档），此后 10 条交付无任何未吸收内容。

| task_id | head_commit | 文件数 | 判定 | master 侧证据 |
|---|---|---|---|---|
| task_1797732901932_65 | `0a25fdfa10e6` | 7 | 已含（语义吸收，行文被链后版本扩写） | 锁文件不一致→exempt_real 告知语义在 master：docs/TASK-WORKSPACE-LIFECYCLE.md:21 同语义行（扩写版）、src/app/services/task-service.ts:591 `lease?.nodeModulesDependencyNotice` 装配、lifecycle-node 21/21 行命中、lifecycle 测试 38/38 行命中。唯报告 md 从未入 master（本次回收） |
| task_1797742123403_1 | `471dbdcd92ef` | 14 | 已含 | 13/14 文件 blob_eq 或新增行全命中（MCP-SPEC 33/33、dispatch-contract-question.ts 221/221、pump 235/235 等）；contract-consistency.ts 同接口在 master 2227–2242 行且 @since task_1797742123403_1 保留，行文重写；两报告 blob_eq 已在 master |
| task_1797783090699_42 | `7d80b8acba73` | 5 | 已含 | 代码 4/4 全吸收：index.ts 3/3、boot.ts 25/25、delivery-merge-guards 测试与 delivery-merge-node.ts blob_eq（detached 回落根正门今日在用）。报告 md 从未入 master（本次回收） |
| task_1797793520824_14 | `157776f793d5` | 13 | 已含（经链后版本落地） | 孤儿收尾机制以链后版本 @since task_1797792082052_2 入 master 并扩展（orphan-settle.ts/orphan-execution.ts 在 master；orphan-execution.test.ts 与 orphan-task-reconcile.ts blob_eq=逐字节一致；execution_body_lost 语义扩展进 failed-delivery-disposition.ts）。R2 交付为中间态，13 文件全部有 master 归宿 |
| task_1797796927240_3 | `56b055a67d43` | 23 | 已含 | 23/23 文件全在 master，其中 8 文件 blob_eq（三态测试、transport/runtime/结果面）；墙钟超时词条在 master UBIQUITOUS-LANGUAGE.md:116（扩写版，追加 rate_limited 口径）；mission-deferral 白名单语义在 master 测试头注 ①②③ |
| task_1797822442958_5 | `3daa65995110` | 7 | 已含 | law-waiver-audit.ts、law-scanner.ts、arch-scan.ts、fingerprint-node.ts 等 6 文件 blob_eq；lifecycle-node 13/13。测试侧 40 次重试环未入 master——master 以 settleTaskEngineDistStaleness「清单不可读 1s 宽限」机制替代（源码 task-engine-source-resolution.test.ts:54），实现路线不同非残差 |
| task_1797854254594_12 | `ba3f1fe6a110` | 9 | 已含 | 8/9 吸收：MISSION-GOVERNANCE 49/49、isolate-replay-check.mjs 307/308、load-budget.ts 与隔离协议测试 blob_eq、source-resolution 62/62。battlefield-play-layer.e2e.test.ts 交付改动无可并残差——目标文件已被 master 84713ff5 整体删除，isolation-replay-plan.ts 目标套件清单在 master 同步去 battlefield（97/99） |
| task_1797914438765_3 | `3e2583ec5576` | 9 | 已含 | 9/9 吸收，其中 7 文件 blob_eq（6 个 S3 fixture 全量+README、claude.ts、eval-optimize-agent.ts）；response-schema 测试 174/176（读夹具助手行改写） |
| task_1797991377519_5 | `09135591d3e0` | 2 | 已含 | 2/2 全吸收：MISSION-GOVERNANCE 38/38、报告 113/113 |
| task_1798037139833_15 | `738681ad86a9` | 2 | 已含 | .gitignore 交付的 .tmp-repro 豁免块在 master 103–109 行（重写版，语义等价+根锚定说明更全）。报告 md 从未入 master（本次回收） |

## 台账处置

- 9 条有未合并交付记录（台账现余 23 条）：本次随判定逐条 `stratix_task_discard_delivery` 清账，理由取本表判定。
- `task_1797732901932_65` 台账已无交付记录（现清单无此条），无需 discard；分支仍在，随批清理。
- 10 条交付分支（`stratix/task_<id>`）内容已全部核验吸收/回收，分支删除留给分支批量清理例程（本轮不动）。

## 逐文件核验附录

### task_1797732901932_65（已含（语义吸收，行文被链后版本扩写））

- M `docs/TASK-WORKSPACE-LIFECYCLE.md` — 已吸收（新增行命中 0/1；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `reports/weak-model/task_1797732901932_65.md` — 不在 master：从未入 master（残差，本次回收）
- M `src/app/__tests__/task-workspace-engine-link.test.ts` — 已吸收（新增行命中 12/14；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/__tests__/task-workspace-lifecycle.test.ts` — 已吸收（新增行命中 38/38；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/task-service.ts` — 已吸收（新增行命中 17/21；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/task-workspace-lifecycle-node.ts` — 已吸收（新增行命中 21/21；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/task-workspace-lifecycle.ts` — 已吸收（新增行命中 1/1；差异为行文改写/链后扩写/机制替代，证据见上表）

### task_1797742123403_1（已含）

- M `docs/MCP-SPEC.md` — 已吸收（新增行命中 33/33；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `reports/design/task_1797742123403_1.md` — **blob_eq**（与 master 逐字节等价）
- A `reports/weak-model/task_1797742123403_1.md` — **blob_eq**（与 master 逐字节等价）
- A `src/app/__tests__/dispatch-contract-question.test.ts` — **blob_eq**（与 master 逐字节等价）
- A `src/app/__tests__/dispatch-pump-contract-question.test.ts` — 已吸收（新增行命中 224/224；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/__tests__/task-service.test.ts` — 已吸收（新增行命中 36/36；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `src/app/services/dispatch-contract-question-node.ts` — 已吸收（新增行命中 89/89；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `src/app/services/dispatch-contract-question.ts` — 已吸收（新增行命中 221/221；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/dispatch-pump-service.ts` — 已吸收（新增行命中 235/235；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/task-service.ts` — 已吸收（新增行命中 13/13；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/core/dispatch/pump.ts` — 已吸收（新增行命中 17/17；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/stratix-gateway/mcp/tools/contract-consistency.ts` — 已吸收（新增行命中 5/11；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `src/stratix-gateway/service/__tests__/contract-question-loop-e2e.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/stratix-gateway/service/stratix-service.ts` — 已吸收（新增行命中 25/25；差异为行文改写/链后扩写/机制替代，证据见上表）

### task_1797783090699_42（已含）

- A `reports/weak-model/task_1797783090699_42.md` — 不在 master：从未入 master（残差，本次回收）
- M `src/stratix-gateway/index.ts` — 已吸收（新增行命中 3/3；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/stratix-gateway/service/__tests__/delivery-merge-guards.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/stratix-gateway/service/boot.ts` — 已吸收（新增行命中 25/25；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/stratix-gateway/service/delivery-merge-node.ts` — **blob_eq**（与 master 逐字节等价）

### task_1797793520824_14（已含（经链后版本落地））

- M `packages/task-engine/src/index.ts` — 已吸收（新增行命中 2/2；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `packages/task-engine/src/mission-machine.ts` — 已吸收（新增行命中 11/11；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `packages/task-engine/src/orphan-execution.ts` — 已吸收（新增行命中 194/230；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `packages/task-engine/src/result.ts` — 已吸收（新增行命中 23/23；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `packages/task-engine/tests/orphan-execution.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/services/task-service.ts` — 已吸收（新增行命中 82/147；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/stratix-gateway/mcp/context.ts` — 已吸收（新增行命中 10/33；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/stratix-gateway/mcp/tools/mission.ts` — 已吸收（新增行命中 30/30；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `src/stratix-gateway/mcp/tools/orphan-settle.ts` — 已吸收（新增行命中 136/163；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/stratix-gateway/mcp/tools/task.ts` — 已吸收（新增行命中 47/52；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/stratix-gateway/mcp/types.ts` — 已吸收（新增行命中 20/32；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/stratix-gateway/service/boot.ts` — 已吸收（新增行命中 31/31；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `src/stratix-gateway/service/orphan-task-reconcile.ts` — **blob_eq**（与 master 逐字节等价）

### task_1797796927240_3（已含）

- M `docs/UBIQUITOUS-LANGUAGE.md` — 已吸收（新增行命中 3/5；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `packages/task-engine/src/mission-deferral.ts` — 已吸收（新增行命中 9/9；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `packages/task-engine/src/result.ts` — 已吸收（新增行命中 21/21；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `packages/task-engine/src/task-failure-text.ts` — **blob_eq**（与 master 逐字节等价）
- M `packages/task-engine/tests/mission-deferral.test.ts` — 已吸收（新增行命中 3/4；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `packages/task-engine/tests/result.test.ts` — **blob_eq**（与 master 逐字节等价）
- A `reports/design/task-failure-code-taxonomy.md` — 已吸收（新增行命中 76/77；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/__tests__/cli-transport-openclaw-exec.test.ts` — 已吸收（新增行命中 13/13；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/__tests__/cli-transport-openclaw-stop.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/__tests__/cli-transport.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/__tests__/restart-reconciliation-delivery.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/__tests__/task-artifact-rescue.test.ts` — 已吸收（新增行命中 5/5；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `src/app/__tests__/task-failure-three-state.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/services/__tests__/task-death-source-replay.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/services/cli-transport/__tests__/runtime-exit-settle.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/services/cli-transport/__tests__/wall-clock-three-channel-guard.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/services/cli-transport/adapters/dsh.ts` — 已吸收（新增行命中 16/16；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/cli-transport/adapters/openclaw.ts` — 已吸收（新增行命中 9/9；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/cli-transport/runtime.ts` — 已吸收（新增行命中 42/42；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/cli-transport/transport.ts` — 已吸收（新增行命中 18/18；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/task-result.ts` — 已吸收（新增行命中 1/1；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/task-service.ts` — 已吸收（新增行命中 20/20；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/worker-record-service.ts` — **blob_eq**（与 master 逐字节等价）

### task_1797822442958_5（已含）

- M `scripts/arch-scan.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/__tests__/task-engine-source-resolution.test.ts` — 已吸收（新增行命中 113/116；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/services/task-engine-source-fingerprint-node.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/services/task-workspace-lifecycle-node.ts` — 已吸收（新增行命中 13/13；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/architecture/__tests__/architecture-laws.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/architecture/law-scanner.ts` — **blob_eq**（与 master 逐字节等价）
- A `src/architecture/law-waiver-audit.ts` — **blob_eq**（与 master 逐字节等价）

### task_1797854254594_12（已含）

- M `docs/MISSION-GOVERNANCE.md` — 已吸收（新增行命中 49/49；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `docs/UBIQUITOUS-LANGUAGE.md` — 已吸收（新增行命中 26/27；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `reports/weak-model/task_1797854254594_12.md` — **blob_eq**（与 master 逐字节等价）
- A `scripts/isolate-replay-check.mjs` — 已吸收（新增行命中 307/308；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `scripts/lib/isolation-replay-plan.ts` — 已吸收（新增行命中 97/99；差异为行文改写/链后扩写/机制替代，证据见上表）
- M `src/app/__tests__/battlefield-play-layer.e2e.test.ts` — 不在 master：目标文件已被 master 删除（84713ff5），无可并残差
- A `src/app/__tests__/helpers/load-budget.ts` — **blob_eq**（与 master 逐字节等价）
- A `src/app/__tests__/load-false-red-isolation-protocol.test.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/__tests__/task-engine-source-resolution.test.ts` — 已吸收（新增行命中 62/62；差异为行文改写/链后扩写/机制替代，证据见上表）

### task_1797914438765_3（已含）

- M `src/app/__tests__/cli-transport-response-schema-p0.test.ts` — 已吸收（新增行命中 174/176；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/README.md` — **blob_eq**（与 master 逐字节等价）
- A `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-argv.txt` — **blob_eq**（与 master 逐字节等价）
- A `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-resume-argv.txt` — **blob_eq**（与 master 逐字节等价）
- A `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-resume-turn.jsonl` — **blob_eq**（与 master 逐字节等价）
- A `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/claude-code-2.1.354-json-schema-reviewer-turn.jsonl` — **blob_eq**（与 master 逐字节等价）
- A `src/app/services/cli-transport/adapters/__fixtures__/task-1797914438765_3/review-response.schema.json` — **blob_eq**（与 master 逐字节等价）
- M `src/app/services/cli-transport/adapters/claude.ts` — **blob_eq**（与 master 逐字节等价）
- M `src/app/services/eval-optimize-agent.ts` — **blob_eq**（与 master 逐字节等价）

### task_1797991377519_5（已含）

- M `docs/MISSION-GOVERNANCE.md` — 已吸收（新增行命中 38/38；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `reports/weak-model/task_1797991377519_5.md` — 已吸收（新增行命中 113/113；差异为行文改写/链后扩写/机制替代，证据见上表）

### task_1798037139833_15（已含）

- M `.gitignore` — 已吸收（新增行命中 5/18；差异为行文改写/链后扩写/机制替代，证据见上表）
- A `reports/weak-model/task_1798037139833_15.md` — 不在 master：从未入 master（残差，本次回收）

