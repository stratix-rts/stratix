# 未合并分支分类审计：362 条三桶分拣（mission_1797604994863_1 / P1 / 只读）

- 任务号：task_1797605770116_1（受派 worker：试锋 · dsh）
- 生成：2026-12-18T15:20:53.426Z（脚本 `scripts/unmerged-branch-triage.ts` 全自动产出，数字未手写）
- 基线来源：reports/ops/workspace-reclaim-stall.md §2.4（task_1797585280931_29 探针快照，2026-12-18 17:2x 本地）
- 基线快照切点：登记册 `endedAt ≤ 2026-12-18T08:45:00.000Z`（钉住基线探针时刻的候选集合；其后新终态任务不进本单）
- 对照基线：`origin/master = 2aa8e266`

## 对账

- 候选@cutoff：**424** 条 = branchMerged **62** + branchUnmerged **362** + 审计失败 **0**
- 与基线对账：**62 + 362 = 424**，基线留痕 62 + 362 = 424 ⇒ **一致**
- 三桶分拣（对 362 条逐条）：A（可删，cherry 全 `-`）= **238**；B（有未合并有效代码）= **74**；C（废弃半成品）= **50**；error（git 失败，fail-closed）= **0**；合计 **362**

## 判据（同一把尺）

1. 候选集：复用生产判据 `sweepRetainedWorkspaces({ dryRun: true, honorExplicitRetain: false })` 的 reclaimable（与探针 `scripts/workspace-reclaim-probe.ts` 同参）；
2. merged/unmerged：与探针 `auditCandidate` 同一算法 `git rev-list --count <baseCommit>..<branchTip>` == 0 ⇒ merged；
3. C：源任务终态 failed/cancelled 且 `git diff origin/master...<branch> --stat` 无实质内容（0 文件或 0 增删行，含纯 WIP 空转：cherry 全空 = 分支 tip 与 merge-base 同树，没有任何补丁）；
4. A：`git cherry origin/master <branch>` 无 `+` 行（全 `-` 或空输出）⇒ 内容已被 master 覆盖（含基线后已并入 master 的分支）；
5. B：其余 ⇒ 有未合并有效代码，附 diff 摘要 + 源任务 + 救回建议；
6. git 子进程失败 ⇒ error 桶（fail-closed，不静默吞）。

## B 桶救回建议（74 条）

| taskId | branch | 终态 | cherry ± | diff 摘要 | 主要文件 | 救回建议 |
|---|---|---|---|---|---|---|
| task_1797162392558_1 | stratix/task_1797162392558_1 | failed | +3/-0 | 157 files changed, 10348 insertions(+), 192 deletions(-) | reports/ui-ab/gesture-sticker/ab-capture.json<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle-clip.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-01-started-salute-350ms-clip.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-01-started-salute-350ms.png<br>…共 157 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（157 files changed, 10348 insertions(+), 192 deletions(-)）；代码有效则 cherry-pick 11fe3d62 后补跑验收，产物缺陷则弃。 |
| task_1797166078965_9 | stratix/task_1797166078965_9 | completed | +6/-0 | 221 files changed, 14549 insertions(+), 192 deletions(-) | reports/ui-ab/gesture-sticker/README.md<br>reports/ui-ab/gesture-sticker/ab-capture.json<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle-clip.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-01-started-salute-350ms-clip.png<br>…共 221 个 | 源任务 completed 但分支未并入基线（221 files changed, 14549 insertions(+), 192 deletions(-)）：按摘要确认无后续返修后，cherry-pick 2ef6c972 重放到新 origin/master 再走该单验收门。 |
| task_1797169136126_16 | stratix/task_1797169136126_16 | completed | +9/-0 | 296 files changed, 16344 insertions(+), 192 deletions(-) | reports/ui-ab/gesture-sticker/README.md<br>reports/ui-ab/gesture-sticker/ab-capture.json<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle-clip.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-01-started-salute-350ms-clip.png<br>…共 296 个 | 源任务 completed 但分支未并入基线（296 files changed, 16344 insertions(+), 192 deletions(-)）：按摘要确认无后续返修后，cherry-pick 64ead765 重放到新 origin/master 再走该单验收门。 |
| task_1797170167159_22 | stratix/task_1797170167159_22 | failed | +1/-0 | 1 file changed, 1 insertion(+) | src/node_modules/@stratix-rts/task-engine | 源任务 failed：先判失败属产物缺陷还是派单侧问题（1 file changed, 1 insertion(+)）；代码有效则 cherry-pick b6a4351a 后补跑验收，产物缺陷则弃。 |
| task_1797170411823_24 | stratix/task_1797170411823_24 | completed | +13/-0 | 372 files changed, 18194 insertions(+), 192 deletions(-) | reports/ui-ab/gesture-sticker/README.md<br>reports/ui-ab/gesture-sticker/ab-capture.json<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle-clip.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-01-started-salute-350ms-clip.png<br>…共 372 个 | 源任务 completed 但分支未并入基线（372 files changed, 18194 insertions(+), 192 deletions(-)）：按摘要确认无后续返修后，cherry-pick 44ca17b9 重放到新 origin/master 再走该单验收门。 |
| task_1797179959164_20 | stratix/task_1797179959164_20 | completed | +15/-0 | 447 files changed, 19938 insertions(+), 192 deletions(-) | reports/ui-ab/gesture-sticker/README.md<br>reports/ui-ab/gesture-sticker/ab-capture.json<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle-clip.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-01-started-salute-350ms-clip.png<br>…共 447 个 | 源任务 completed 但分支未并入基线（447 files changed, 19938 insertions(+), 192 deletions(-)）：按摘要确认无后续返修后，cherry-pick 8a332357 重放到新 origin/master 再走该单验收门。 |
| task_1797181927869_33 | stratix/task_1797181927869_33 | completed | +17/-0 | 525 files changed, 21894 insertions(+), 198 deletions(-) | reports/ui-ab/gesture-sticker/README.md<br>reports/ui-ab/gesture-sticker/ab-capture.json<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle-clip.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-00-idle.png<br>reports/ui-ab/gesture-sticker/baseline/a-baseline-01-started-salute-350ms-clip.png<br>…共 525 个 | 源任务 completed 但分支未并入基线（525 files changed, 21894 insertions(+), 198 deletions(-)）：按摘要确认无后续返修后，cherry-pick ead691f8 重放到新 origin/master 再走该单验收门。 |
| task_1797202141806_16 | stratix/task_1797202141806_16 | failed | +1/-0 | 5 files changed, 453 insertions(+), 33 deletions(-) | docs/UNMERGED-DELIVERY.md<br>reports/weak-model/task_1797202141806_16.md<br>src/app/services/__tests__/delivery-lineage-node.test.ts<br>src/app/services/delivery-lineage-node.ts<br>src/stratix-gateway/mcp/tools/governance.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（5 files changed, 453 insertions(+), 33 deletions(-)）；代码有效则 cherry-pick 999c0181 后补跑验收，产物缺陷则弃。 |
| task_1797202187842_18 | stratix/task_1797202187842_18 | failed | +1/-0 | 40 files changed, 2513 insertions(+), 24 deletions(-) | reports/ui-ab/2026-12-14-task-258/ab-both-lenses-step1.png<br>reports/ui-ab/2026-12-14-task-258/ab-narrow-640x900-step1.png<br>reports/ui-ab/2026-12-14-task-258/ab-narrow-640x900-step3.png<br>reports/ui-ab/2026-12-14-task-258/ab-stitch-cjk.py<br>reports/ui-ab/2026-12-14-task-258/ab-wide-1440x900-step1.png<br>…共 40 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（40 files changed, 2513 insertions(+), 24 deletions(-)）；代码有效则 cherry-pick c974c276 后补跑验收，产物缺陷则弃。 |
| task_1797204510339_29 | stratix/task_1797204510339_29 | failed | +1/-0 | 2 files changed, 359 insertions(+), 17 deletions(-) | src/world/__tests__/task-building.test.ts<br>src/world/objects/task-building.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（2 files changed, 359 insertions(+), 17 deletions(-)）；代码有效则 cherry-pick b24e5638 后补跑验收，产物缺陷则弃。 |
| task_1797208582527_41 | stratix/task_1797208582527_41 | failed | +1/-0 | 1 file changed, 50 insertions(+), 3 deletions(-) | src/app/services/cli-transport/runtime.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（1 file changed, 50 insertions(+), 3 deletions(-)）；代码有效则 cherry-pick 92724d2d 后补跑验收，产物缺陷则弃。 |
| task_1797213020364_51 | stratix/task_1797213020364_51 | failed | +1/-0 | 4 files changed, 420 insertions(+), 3 deletions(-) | src/app/services/__tests__/task-timeout-settlement.test.ts<br>src/app/services/cli-transport/__tests__/idle-silence-budget.test.ts<br>src/app/services/cli-transport/runtime.ts<br>src/app/services/task-service.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（4 files changed, 420 insertions(+), 3 deletions(-)）；代码有效则 cherry-pick aa2ed722 后补跑验收，产物缺陷则弃。 |
| task_1797213095214_53 | stratix/task_1797213095214_53 | failed | +1/-0 | 3 files changed, 601 insertions(+) | reports/ui-ab/2026-12-14/board-gap/ab-capture.mjs<br>reports/ui-ab/2026-12-14/board-gap/probe.mjs<br>reports/ui-ab/2026-12-14/board-gap/vite.board-gap.mjs | 源任务 failed：先判失败属产物缺陷还是派单侧问题（3 files changed, 601 insertions(+)）；代码有效则 cherry-pick a20cd0f3 后补跑验收，产物缺陷则弃。 |
| task_1797217288605_3 | stratix/task_1797217288605_3 | failed | +3/-2 | 67 files changed, 141806 insertions(+), 1 deletion(-) | reports/ui-ab/2026-12-14/board-gap/REPORT.md<br>reports/ui-ab/2026-12-14/board-gap/ab-capture.json<br>reports/ui-ab/2026-12-14/board-gap/ab-capture.mjs<br>reports/ui-ab/2026-12-14/board-gap/capture/a-narrow-backlog-to-caption-canvas-ref.png<br>reports/ui-ab/2026-12-14/board-gap/capture/a-narrow-backlog-to-caption-normal.png<br>…共 67 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（67 files changed, 141806 insertions(+), 1 deletion(-)）；代码有效则 cherry-pick ff9af9c3 后补跑验收，产物缺陷则弃。 |
| task_1797240372891_3 | stratix/task_1797240372891_3 | failed | +1/-0 | 13 files changed, 1010 insertions(+), 12 deletions(-) | src/app/__tests__/task-service.test.ts<br>src/app/__tests__/usage-reading.test.ts<br>src/app/services/task-service.ts<br>src/app/services/usage-reading.ts<br>src/stratix-gateway/mcp/__tests__/bearer-auth.test.ts<br>…共 13 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（13 files changed, 1010 insertions(+), 12 deletions(-)）；代码有效则 cherry-pick 8bdeb609 后补跑验收，产物缺陷则弃。 |
| task_1797246721757_13 | stratix/task_1797246721757_13 | failed | +2/-0 | 17 files changed, 685 insertions(+), 30 deletions(-) | docs/MCP-SPEC.md<br>src/core/__tests__/needs-you-summary.test.ts<br>src/core/needs-you/needs-you-summary.ts<br>src/stratix-gateway/index.ts<br>src/stratix-gateway/mcp/__tests__/bearer-auth.test.ts<br>…共 17 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（17 files changed, 685 insertions(+), 30 deletions(-)）；代码有效则 cherry-pick 5fd6029c 后补跑验收，产物缺陷则弃。 |
| task_1797254457001_38 | stratix/task_1797254457001_38 | failed | +1/-0 | 42 files changed, 1066 insertions(+), 182 deletions(-) | docs/COMMAND-PARITY.md<br>docs/MCP-SPEC.md<br>docs/UBIQUITOUS-LANGUAGE.md<br>packages/task-engine/src/task-machine.ts<br>packages/task-engine/src/types.ts<br>…共 42 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（42 files changed, 1066 insertions(+), 182 deletions(-)）；代码有效则 cherry-pick a017e585 后补跑验收，产物缺陷则弃。 |
| task_1797256687875_44 | stratix/task_1797256687875_44 | failed | +5/-1 | 2 files changed, 116 insertions(+) | reports/sac/polling-storm-finish-20261214.md<br>reports/weak-model/task_1797256687875_44.md | 源任务 failed：先判失败属产物缺陷还是派单侧问题（2 files changed, 116 insertions(+)）；代码有效则 cherry-pick f172f97f 后补跑验收，产物缺陷则弃。 |
| task_1797266284879_67 | stratix/task_1797266284879_67 | failed | +2/-0 | 9 files changed, 1201 insertions(+) | reports/weak-model/task_task_1797266284879_67.md<br>src/app/__tests__/battlefield-approval-tray.e2e.test.ts<br>src/hud/__tests__/approval-tray-catalog.test.ts<br>src/hud/__tests__/battlefield-approval-tray.test.ts<br>src/hud/components/battlefield-approval-tray/approval-tray-catalog.ts<br>…共 9 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（9 files changed, 1201 insertions(+)）；代码有效则 cherry-pick 2a895f27 后补跑验收，产物缺陷则弃。 |
| task_1797267426665_79 | stratix/task_1797267426665_79 | failed | +4/-0 | 8 files changed, 370 insertions(+), 37 deletions(-) | packages/task-engine/src/mission-machine.ts<br>packages/task-engine/tests/mission-machine.test.ts<br>reports/weak-model/task_task_1797267426665_79.md<br>src/app/__tests__/task-post-mortem.test.ts<br>src/app/main/main-entry.ts<br>…共 8 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（8 files changed, 370 insertions(+), 37 deletions(-)）；代码有效则 cherry-pick 31cd6747 后补跑验收，产物缺陷则弃。 |
| task_1797269863407_97 | stratix/task_1797269863407_97 | failed | +4/-0 | 3 files changed, 183 insertions(+), 5 deletions(-) | reports/weak-model/task_1797269863407_97.md<br>src/world/objects/__tests__/pose-projection.test.ts<br>src/world/objects/pose-projection.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（3 files changed, 183 insertions(+), 5 deletions(-)）；代码有效则 cherry-pick 457fc63c 后补跑验收，产物缺陷则弃。 |
| task_1797277180972_7 | stratix/task_1797277180972_7 | failed | +2/-0 | 7 files changed, 741 insertions(+) | reports/weak-model/task_1797277180972_7.md<br>src/app/services/cli-transport/__tests__/idle-workspace-git-activity.test.ts<br>src/app/services/cli-transport/index.ts<br>src/app/services/cli-transport/runtime.ts<br>src/app/services/cli-transport/transport.ts<br>…共 7 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（7 files changed, 741 insertions(+)）；代码有效则 cherry-pick e23c1801 后补跑验收，产物缺陷则弃。 |
| task_1797280571914_3 | stratix/task_1797280571914_3 | completed | +1/-0 | 1 file changed, 46 insertions(+) | reports/weak-model/task_1797280571914_3-probe.md | 源任务 completed 但分支未并入基线（1 file changed, 46 insertions(+)）：按摘要确认无后续返修后，cherry-pick 81365977 重放到新 origin/master 再走该单验收门。 |
| task_1797284471185_4 | stratix/task_1797284471185_4 | failed | +1/-0 | 69 files changed, 1088 insertions(+), 33 deletions(-) | reports/ui-evidence/hud-surface-tokens/after-1440.png<br>reports/ui-evidence/hud-surface-tokens/after-640.png<br>reports/ui-evidence/hud-surface-tokens/battle-report-contact.png<br>reports/ui-evidence/hud-surface-tokens/battle-report-default-cancelled.png<br>reports/ui-evidence/hud-surface-tokens/battle-report-default-completed.png<br>…共 69 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（69 files changed, 1088 insertions(+), 33 deletions(-)）；代码有效则 cherry-pick 7ae1076c 后补跑验收，产物缺陷则弃。 |
| task_1797286590402_9 | stratix/task_1797286590402_9 | failed | +1/-0 | 7 files changed, 679 insertions(+), 5 deletions(-) | src/app/__tests__/cli-transport-dsh.test.ts<br>src/app/__tests__/cli-transport-spawn-env.test.ts<br>src/app/__tests__/cli-transport-spawn-failure-evidence.test.ts<br>src/app/__tests__/silent-exit-classification.test.ts<br>src/app/services/cli-transport/adapters/dsh.ts<br>…共 7 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（7 files changed, 679 insertions(+), 5 deletions(-)）；代码有效则 cherry-pick 41d95ece 后补跑验收，产物缺陷则弃。 |
| task_1797290414228_6 | stratix/task_1797290414228_6 | failed | +1/-0 | 3 files changed, 270 insertions(+), 2 deletions(-) | src/stratix-gateway/__tests__/gateway-boot-health-sequence.test.ts<br>src/stratix-gateway/index.ts<br>src/stratix-gateway/service/health-routes.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（3 files changed, 270 insertions(+), 2 deletions(-)）；代码有效则 cherry-pick 1c91ef72 后补跑验收，产物缺陷则弃。 |
| task_1797303484868_6 | stratix/task_1797303484868_6 | failed | +1/-0 | 3 files changed, 503 insertions(+), 24 deletions(-) | src/stratix-gateway/mcp/tools/governance.ts<br>src/stratix-gateway/mcp/types.ts<br>src/stratix-gateway/service/wip-touched-files.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（3 files changed, 503 insertions(+), 24 deletions(-)）；代码有效则 cherry-pick d301e329 后补跑验收，产物缺陷则弃。 |
| task_1797304705332_15 | stratix/task_1797304705332_15 | failed | +1/-0 | 9 files changed, 814 insertions(+) | reports/weak-model/sandbox-exemptions.jsonl<br>reports/weak-model/task_1797304705332_15.md<br>src/app/__tests__/helpers/sandbox-exemption.ts<br>src/app/__tests__/sandbox-whitelist.test.ts<br>tests/asset-pipeline/vite-sandbox-paths.test.ts<br>…共 9 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（9 files changed, 814 insertions(+)）；代码有效则 cherry-pick 1002f2de 后补跑验收，产物缺陷则弃。 |
| task_1797308774731_3 | stratix/task_1797308774731_3 | failed | +2/-0 | 10 files changed, 1001 insertions(+) | reports/weak-model/sandbox-exemptions.jsonl<br>reports/weak-model/task_1797304705332_15.md<br>reports/weak-model/task_1797308774731_3.md<br>src/app/__tests__/helpers/sandbox-exemption.ts<br>src/app/__tests__/sandbox-whitelist.test.ts<br>…共 10 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（10 files changed, 1001 insertions(+)）；代码有效则 cherry-pick d3fcf7c4 后补跑验收，产物缺陷则弃。 |
| task_1797316977096_20 | stratix/task_1797316977096_20 | failed | +1/-0 | 28 files changed, 6149 insertions(+) | reports/weak-model/r2-silent-hang/REPORT.md<br>reports/weak-model/r2-silent-hang/cdp-stack.cjs<br>reports/weak-model/r2-silent-hang/cleanup.txt<br>reports/weak-model/r2-silent-hang/cleanup2.txt<br>reports/weak-model/r2-silent-hang/fs-spy.cjs<br>…共 28 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（28 files changed, 6149 insertions(+)）；代码有效则 cherry-pick 1250b5be 后补跑验收，产物缺陷则弃。 |
| task_1797316977138_22 | stratix/task_1797316977138_22 | failed | +1/-0 | 7 files changed, 767 insertions(+), 21 deletions(-) | reports/weak-model/battlefield-dispatch-f3-20261215.md<br>src/hud/__tests__/battlefield-dispatch-dialog.test.ts<br>src/hud/components/battlefield-dispatch-dialog/battlefield-dispatch-dialog.ts<br>src/hud/components/new-task-dialog/dispatch-budget.ts<br>src/world/__tests__/code-fx-production-wiring.test.ts<br>…共 7 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（7 files changed, 767 insertions(+), 21 deletions(-)）；代码有效则 cherry-pick cc76cd74 后补跑验收，产物缺陷则弃。 |
| task_1797320174505_29 | stratix/task_1797320174505_29 | failed | +1/-0 | 3 files changed, 422 insertions(+), 8 deletions(-) | reports/weak-model/battlefield-dispatch-f3-r2-20261215.md<br>src/hud/__tests__/battlefield-dispatch-dialog.test.ts<br>src/world/__tests__/interaction-matrix.test.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（3 files changed, 422 insertions(+), 8 deletions(-)）；代码有效则 cherry-pick d1e4961b 后补跑验收，产物缺陷则弃。 |
| task_1797326082335_28 | stratix/task_1797326082335_28 | failed | +1/-0 | 5 files changed, 1606 insertions(+), 3 deletions(-) | src/app/services/cli-transport/__tests__/native-preflight.test.ts<br>src/app/services/cli-transport/index.ts<br>src/app/services/cli-transport/native-preflight.ts<br>src/app/services/cli-transport/runtime.ts<br>src/app/services/cli-transport/spawn-env.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（5 files changed, 1606 insertions(+), 3 deletions(-)）；代码有效则 cherry-pick e5751b8c 后补跑验收，产物缺陷则弃。 |
| task_1797326494748_32 | stratix/task_1797326494748_32 | failed | +1/-0 | 9 files changed, 1770 insertions(+), 8 deletions(-) | docs/MCP-SPEC.md<br>src/app/__tests__/team-wizard.test.ts<br>src/app/services/team-wizard.ts<br>src/stratix-gateway/mcp/__tests__/bearer-auth.test.ts<br>src/stratix-gateway/mcp/__tests__/character-edit.test.ts<br>…共 9 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（9 files changed, 1770 insertions(+), 8 deletions(-)）；代码有效则 cherry-pick 22fcb604 后补跑验收，产物缺陷则弃。 |
| task_1797337326620_3 | autopilot/usage-pipeline-r1 | failed | +1/-0 | 7 files changed, 780 insertions(+) | reports/weak-model/usage-pipeline-r1-20261215.md<br>src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts<br>src/stratix-gateway/service/__tests__/new-api-usage-import.test.ts<br>src/stratix-gateway/service/boot.ts<br>src/stratix-gateway/service/new-api-usage-import.ts<br>…共 7 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（7 files changed, 780 insertions(+)）；代码有效则 cherry-pick 0de48ac2 后补跑验收，产物缺陷则弃。 |
| task_1797340777900_6 | autopilot/usage-pipeline-r2 | failed | +3/-0 | 12 files changed, 1294 insertions(+), 6 deletions(-) | reports/weak-model/usage-pipeline-r1-20261215.md<br>scripts/new-api-usage-import-probe.ts<br>src/app/__tests__/cli-transport-dsh-rate-limit.test.ts<br>src/app/__tests__/cli-transport-dsh.test.ts<br>src/app/services/cli-transport/adapters/dsh.ts<br>…共 12 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（12 files changed, 1294 insertions(+), 6 deletions(-)）；代码有效则 cherry-pick 5e8357c3 后补跑验收，产物缺陷则弃。 |
| task_1797343946914_17 | autopilot/d1-building-decouple-r1 | failed | +1/-0 | 9 files changed, 436 insertions(+), 1688 deletions(-) | src/world/__tests__/task-building.test.ts<br>src/world/appearance/__tests__/building-composer.test.ts<br>src/world/appearance/__tests__/building-part-registry.test.ts<br>src/world/appearance/__tests__/building-render-pipeline.test.ts<br>src/world/appearance/__tests__/phase-animation.test.ts<br>…共 9 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（9 files changed, 436 insertions(+), 1688 deletions(-)）；代码有效则 cherry-pick 56e74c0e 后补跑验收，产物缺陷则弃。 |
| task_1797351169290_48 | autopilot/mission-lineage-reeval-r3 | failed | +1/-0 | 9 files changed, 858 insertions(+), 4 deletions(-) | docs/MISSION-GOVERNANCE.md<br>reports/weak-model/mission-lineage-reeval-r1-20261215.md<br>src/core/mission/lineage.ts<br>src/core/mission/manager.ts<br>src/stratix-gateway/index.ts<br>…共 9 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（9 files changed, 858 insertions(+), 4 deletions(-)）；代码有效则 cherry-pick 9ab91204 后补跑验收，产物缺陷则弃。 |
| task_1797356576012_7 | autopilot/mission-lineage-reeval-r4 | failed | +3/-0 | 13 files changed, 1806 insertions(+), 6 deletions(-) | docs/MISSION-GOVERNANCE.md<br>reports/weak-model/mission-lineage-reeval-r1-20261215.md<br>reports/weak-model/mission-lineage-reeval-r4-20261216.md<br>src/core/mission/__tests__/mission-lineage-reeval.test.ts<br>src/core/mission/index.ts<br>…共 13 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（13 files changed, 1806 insertions(+), 6 deletions(-)）；代码有效则 cherry-pick 1a028cf0 后补跑验收，产物缺陷则弃。 |
| task_1797357880732_22 | autopilot/steer-race-queue-r3 | failed | +1/-0 | 1 file changed, 153 insertions(+) | src/app/services/task-delivery-queue.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（1 file changed, 153 insertions(+)）；代码有效则 cherry-pick f47f261d 后补跑验收，产物缺陷则弃。 |
| task_1797371362163_5 | stratix/task_1797371362163_5 | failed | +1/-0 | 3 files changed, 443 insertions(+), 5 deletions(-) | src/app/services/cli-transport/__tests__/runtime-exit-settle.test.ts<br>src/app/services/cli-transport/runtime.ts<br>src/app/services/task-service.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（3 files changed, 443 insertions(+), 5 deletions(-)）；代码有效则 cherry-pick 8b52b244 后补跑验收，产物缺陷则弃。 |
| task_1797381368319_15 | stratix/task_1797381368319_15 | completed | +1/-0 | 264 files changed, 542395 insertions(+) | reports/perf/baseline-2026-12-16.md<br>reports/perf/raw/r1-measure.sh<br>reports/perf/raw/r1-t0.txt<br>reports/perf/raw/r1-t1.txt<br>reports/perf/raw/r2-diag.sh<br>…共 264 个 | 源任务 completed 但分支未并入基线（264 files changed, 542395 insertions(+)）：按摘要确认无后续返修后，cherry-pick 6fb06ef7 重放到新 origin/master 再走该单验收门。 |
| task_1797384993509_29 | stratix/task_1797384993509_29 | failed | +1/-0 | 8 files changed, 661 insertions(+), 26 deletions(-) | src/stratix-gateway/mcp/__tests__/bearer-auth.test.ts<br>src/stratix-gateway/mcp/__tests__/character-edit.test.ts<br>src/stratix-gateway/mcp/__tests__/mission-reopen.test.ts<br>src/stratix-gateway/mcp/__tests__/registry.test.ts<br>src/stratix-gateway/mcp/__tests__/transport.test.ts<br>…共 8 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（8 files changed, 661 insertions(+), 26 deletions(-)）；代码有效则 cherry-pick 6254891a 后补跑验收，产物缺陷则弃。 |
| task_1797391540297_5 | stratix/task_1797391540297_5 | failed | +1/-0 | 91 files changed, 36460 insertions(+), 2 deletions(-) | reports/perf/raw/m2-sourcemap-20261216/README.md<br>reports/perf/raw/m2-sourcemap-20261216/artifact-builds.txt<br>reports/perf/raw/m2-sourcemap-20261216/cells/prod-m2-r1.T0.sum<br>reports/perf/raw/m2-sourcemap-20261216/cells/prod-m2-r2.T0.sum<br>reports/perf/raw/m2-sourcemap-20261216/cells/prod-m2-r3.T0.sum<br>…共 91 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（91 files changed, 36460 insertions(+), 2 deletions(-)）；代码有效则 cherry-pick 478de69a 后补跑验收，产物缺陷则弃。 |
| task_1797400632662_18 | stratix/task_1797400632662_18 | failed | +2/-0 | 29 files changed, 2609 insertions(+), 32 deletions(-) | src/app/services/__tests__/agent-detector-probe-record.test.ts<br>src/app/services/agent-detector-auth.ts<br>src/app/services/agent-detector-record.ts<br>src/app/services/agent-detector.ts<br>src/app/services/cli-transport/__tests__/adapter-capability-contract.test.ts<br>…共 29 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（29 files changed, 2609 insertions(+), 32 deletions(-)）；代码有效则 cherry-pick c8206b77 后补跑验收，产物缺陷则弃。 |
| task_1797400655536_20 | stratix/task_1797400655536_20 | failed | +2/-0 | 9 files changed, 534 insertions(+), 310 deletions(-) | packages/task-engine/src/index.ts<br>packages/task-engine/src/persona-plan-first.ts<br>packages/task-engine/src/prompt-shaping.ts<br>packages/task-engine/src/steer-prompt.ts<br>packages/task-engine/src/task-failure-text.ts<br>…共 9 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（9 files changed, 534 insertions(+), 310 deletions(-)）；代码有效则 cherry-pick 5c5755b0 后补跑验收，产物缺陷则弃。 |
| task_1797439388320_5 | stratix/task_1797439388320_5 | failed | +1/-0 | 3 files changed, 392 insertions(+), 20 deletions(-) | reports/weak-model/task_1797439388320_5.md<br>scripts/stratix-dispatch.py<br>scripts/tests/test_stratix_dispatch.py | 源任务 failed：先判失败属产物缺陷还是派单侧问题（3 files changed, 392 insertions(+), 20 deletions(-)）；代码有效则 cherry-pick bdf0ff46 后补跑验收，产物缺陷则弃。 |
| task_1797450501456_9 | stratix/task_1797450501456_9 | failed | +1/-0 | 10 files changed, 538 insertions(+), 18 deletions(-) | docs/AGENT-COMPAT.md<br>reports/weak-model/task_1797450501456_9.md<br>src/app/__tests__/cli-transport-response-schema-p0.test.ts<br>src/app/services/cli-transport/adapters/capability-registry.ts<br>src/app/services/cli-transport/adapters/claude.ts<br>…共 10 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（10 files changed, 538 insertions(+), 18 deletions(-)）；代码有效则 cherry-pick 73463e9d 后补跑验收，产物缺陷则弃。 |
| task_1797451913016_14 | stratix/task_1797451913016_14 | failed | +1/-0 | 2 files changed, 431 insertions(+) | docs/rubric/agent_task_1797451913016_14.md<br>src/hud/__tests__/hud-accepted-receipt-guard.test.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（2 files changed, 431 insertions(+)）；代码有效则 cherry-pick c7029fda 后补跑验收，产物缺陷则弃。 |
| task_1797464221992_21 | stratix/task_1797464221992_21 | failed | +1/-0 | 2 files changed, 376 insertions(+), 14 deletions(-) | reports/weak-model/task_1797464221992_21.md<br>tests/stratix-agent/runtime/SessionRuntime.test.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（2 files changed, 376 insertions(+), 14 deletions(-)）；代码有效则 cherry-pick 32ce6674 后补跑验收，产物缺陷则弃。 |
| task_1797468017959_35 | stratix/task_1797468017959_35 | failed | +1/-0 | 5 files changed, 351 insertions(+) | packages/task-engine/src/mission-machine.ts<br>packages/task-engine/src/task-machine.ts<br>packages/task-engine/tests/mission-machine.test.ts<br>packages/task-engine/tests/task-machine.test.ts<br>src/app/services/task-service.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（5 files changed, 351 insertions(+)）；代码有效则 cherry-pick b8748949 后补跑验收，产物缺陷则弃。 |
| task_1797469483209_38 | stratix/task_1797469483209_38 | failed | +1/-0 | 5 files changed, 606 insertions(+), 8 deletions(-) | src/app/services/cli-transport/__tests__/reaper-cgroup-fallback.test.ts<br>src/app/services/cli-transport/__tests__/tree-death-confirm-real.test.ts<br>src/app/services/cli-transport/death-evidence.ts<br>src/app/services/cli-transport/proc-reaper.ts<br>src/app/services/cli-transport/runtime.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（5 files changed, 606 insertions(+), 8 deletions(-)）；代码有效则 cherry-pick 2a800e4c 后补跑验收，产物缺陷则弃。 |
| task_1797470972526_41 | stratix/task_1797470972526_41 | failed | +1/-0 | 6 files changed, 1089 insertions(+), 24 deletions(-) | docs/design/task-214/gba-style-checklist.md<br>docs/design/task-214/oss-research.md<br>reports/weak-model/task_1797470972526_41.md<br>src/core/theme/__tests__/pixel-constitution.test.ts<br>src/core/theme/pixel-constitution.ts<br>…共 6 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（6 files changed, 1089 insertions(+), 24 deletions(-)）；代码有效则 cherry-pick c1e6576e 后补跑验收，产物缺陷则弃。 |
| task_1797483518554_3 | stratix/task_1797483518554_3 | failed | +1/-0 | 7 files changed, 1311 insertions(+), 8 deletions(-) | src/app/__tests__/task-service-lane.test.ts<br>src/app/services/cli-transport/__tests__/idle-cold-start-grace.test.ts<br>src/app/services/cli-transport/__tests__/lane-warmup.test.ts<br>src/app/services/cli-transport/lane-warmup.ts<br>src/app/services/cli-transport/runtime.ts<br>…共 7 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（7 files changed, 1311 insertions(+), 8 deletions(-)）；代码有效则 cherry-pick 5f524725 后补跑验收，产物缺陷则弃。 |
| task_1797487168096_1 | stratix/task_1797487168096_1 | failed | +1/-0 | 2 files changed, 304 insertions(+) | docs/observer/OBSERVER-PROFILE.md<br>docs/observer/REVIEW-PLAYBOOK.md | 源任务 failed：先判失败属产物缺陷还是派单侧问题（2 files changed, 304 insertions(+)）；代码有效则 cherry-pick 75a4b4f7 后补跑验收，产物缺陷则弃。 |
| task_1797489265182_7 | stratix/task_1797489265182_7 | failed | +1/-0 | 1 file changed, 213 insertions(+) | docs/observer/REVIEW-PLAYBOOK.md | 源任务 failed：先判失败属产物缺陷还是派单侧问题（1 file changed, 213 insertions(+)）；代码有效则 cherry-pick d2bea292 后补跑验收，产物缺陷则弃。 |
| task_1797489904053_12 | stratix/task_1797489904053_12 | failed | +1/-0 | 3 files changed, 369 insertions(+) | docs/observer/OBSERVER-PROFILE.md<br>docs/observer/REVIEW-PLAYBOOK.md<br>reports/weak-model/task_1797489904053_12.md | 源任务 failed：先判失败属产物缺陷还是派单侧问题（3 files changed, 369 insertions(+)）；代码有效则 cherry-pick a0ab528b 后补跑验收，产物缺陷则弃。 |
| task_1797492664144_1 | stratix/task_1797492664144_1 | failed | +1/-0 | 2 files changed, 295 insertions(+) | docs/observer/OBSERVER-PROFILE.md<br>docs/observer/REVIEW-PLAYBOOK.md | 源任务 failed：先判失败属产物缺陷还是派单侧问题（2 files changed, 295 insertions(+)）；代码有效则 cherry-pick 41849bd6 后补跑验收，产物缺陷则弃。 |
| task_1797497568569_1 | stratix/task_1797497568569_1 | failed | +1/-0 | 5 files changed, 278 insertions(+), 3 deletions(-) | reports/weak-model/task_1797497568569_1.md<br>src/app/services/cli-transport/__tests__/lane-idle-profile-wiring.test.ts<br>src/app/services/cli-transport/index.ts<br>src/stratix-gateway/service/boot.ts<br>src/stratix-gateway/service/task-execution.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（5 files changed, 278 insertions(+), 3 deletions(-)）；代码有效则 cherry-pick 4069d8f2 后补跑验收，产物缺陷则弃。 |
| task_1797502189774_1 | stratix/task_1797502189774_1 | failed | +1/-0 | 2 files changed, 385 insertions(+), 6 deletions(-) | src/app/services/cli-transport/__tests__/cc-channel-idle-evidence.test.ts<br>src/app/services/cli-transport/session-event-liveness.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（2 files changed, 385 insertions(+), 6 deletions(-)）；代码有效则 cherry-pick 836f8f47 后补跑验收，产物缺陷则弃。 |
| task_1797502190252_3 | stratix/task_1797502190252_3 | failed | +1/-0 | 5 files changed, 293 insertions(+), 4 deletions(-) | .gitignore<br>reports/weak-model/task_1797502190252_3.md<br>scripts/check-python-selftests.mjs<br>scripts/start-gateway-verified.mjs<br>scripts/tests/test_stratix_artifact_sink.py | 源任务 failed：先判失败属产物缺陷还是派单侧问题（5 files changed, 293 insertions(+), 4 deletions(-)）；代码有效则 cherry-pick e0bbe3e0 后补跑验收，产物缺陷则弃。 |
| task_1797503812780_14 | stratix/task_1797503812780_14 | failed | +2/-0 | 13 files changed, 2106 insertions(+) | "fixtures/golden-frames/01-\346\200\273\350\247\210.png"<br>"fixtures/golden-frames/02-\347\234\213\346\235\277.png"<br>"fixtures/golden-frames/03-\346\263\263\351\201\223.png"<br>"fixtures/golden-frames/04-\350\247\222\350\211\262.png"<br>"fixtures/golden-frames/05-\350\257\204\345\256\241.png"<br>…共 13 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（13 files changed, 2106 insertions(+)）；代码有效则 cherry-pick 63a9daf4 后补跑验收，产物缺陷则弃。 |
| task_1797504576321_19 | stratix/task_1797504576321_19 | failed | +1/-0 | 2 files changed, 264 insertions(+) | reports/weak-model/task_1797504576321_19.md<br>scripts/tests/test_stratix_artifact_sink.py | 源任务 failed：先判失败属产物缺陷还是派单侧问题（2 files changed, 264 insertions(+)）；代码有效则 cherry-pick 63805729 后补跑验收，产物缺陷则弃。 |
| task_1797506904163_30 | stratix/task_1797506904163_30 | failed | +1/-0 | 21 files changed, 1126 insertions(+) | reports/release-acceptance/python-selftests-20261217-113010Z.json<br>reports/release-acceptance/python-selftests-20261217-113010Z.md<br>reports/release-acceptance/python-selftests-20261217-113011Z.json<br>reports/release-acceptance/python-selftests-20261217-113011Z.md<br>reports/release-acceptance/python-selftests-20261217-113515Z.json<br>…共 21 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（21 files changed, 1126 insertions(+)）；代码有效则 cherry-pick c353fc80 后补跑验收，产物缺陷则弃。 |
| task_1797507513286_35 | stratix/task_1797507513286_35 | failed | +4/-0 | 14 files changed, 2465 insertions(+) | "fixtures/golden-frames/01-\346\200\273\350\247\210.png"<br>"fixtures/golden-frames/02-\347\234\213\346\235\277.png"<br>"fixtures/golden-frames/03-\346\263\263\351\201\223.png"<br>"fixtures/golden-frames/04-\350\247\222\350\211\262.png"<br>"fixtures/golden-frames/05-\350\257\204\345\256\241.png"<br>…共 14 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（14 files changed, 2465 insertions(+)）；代码有效则 cherry-pick 6daa311e 后补跑验收，产物缺陷则弃。 |
| task_1797517670543_98 | stratix/task_1797517670543_98 | failed | +1/-0 | 5 files changed, 635 insertions(+), 7 deletions(-) | reports/weak-model/task_1797517670543_98.md<br>src/hud/__tests__/team-wizard-expired.test.ts<br>src/hud/components/team-wizard/team-wizard-port.ts<br>src/hud/components/team-wizard/team-wizard.ts<br>src/stratix-gateway/api/routes/team-previews.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（5 files changed, 635 insertions(+), 7 deletions(-)）；代码有效则 cherry-pick 51d5037e 后补跑验收，产物缺陷则弃。 |
| task_1797517762540_100 | stratix/task_1797517762540_100 | failed | +2/-0 | 8 files changed, 476 insertions(+), 49 deletions(-) | src/app/__tests__/cli-transport-openclaw-exec.test.ts<br>src/app/__tests__/cli-transport-openclaw-stop.test.ts<br>src/app/__tests__/cli-transport.test.ts<br>src/app/services/__tests__/task-death-source-replay.test.ts<br>src/app/services/cli-transport/runtime.ts<br>…共 8 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（8 files changed, 476 insertions(+), 49 deletions(-)）；代码有效则 cherry-pick d1efbeaa 后补跑验收，产物缺陷则弃。 |
| task_1797525134492_12 | stratix/task_1797525134492_12 | completed | +1/-0 | 1 file changed, 75 insertions(+) | src/app/services/team-intent-matcher.ts | 源任务 completed 但分支未并入基线（1 file changed, 75 insertions(+)）：按摘要确认无后续返修后，cherry-pick c51bc0ad 重放到新 origin/master 再走该单验收门。 |
| task_1797526561036_18 | stratix/task_1797526561036_18 | failed | +1/-0 | 7 files changed, 1003 insertions(+), 64 deletions(-) | src/app/__tests__/team-preview-headcount-duty.test.ts<br>src/app/services/team-intent-matcher.ts<br>src/app/services/team-preview-service.ts<br>src/app/services/team-request-parser.ts<br>src/hud/__tests__/team-builder.test.ts<br>…共 7 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（7 files changed, 1003 insertions(+), 64 deletions(-)）；代码有效则 cherry-pick 0c357d24 后补跑验收，产物缺陷则弃。 |
| task_1797527722434_1 | stratix/task_1797527722434_1 | failed | +1/-0 | 8 files changed, 1071 insertions(+), 64 deletions(-) | reports/weak-model/task_1797527722434_1.md<br>src/app/__tests__/team-preview-headcount-duty.test.ts<br>src/app/services/team-intent-matcher.ts<br>src/app/services/team-preview-service.ts<br>src/app/services/team-request-parser.ts<br>…共 8 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（8 files changed, 1071 insertions(+), 64 deletions(-)）；代码有效则 cherry-pick ae8d133d 后补跑验收，产物缺陷则弃。 |
| task_1797530939138_3 | stratix/task_1797530939138_3 | failed | +1/-0 | 7 files changed, 319 insertions(+), 19 deletions(-) | src/app/__tests__/task-post-mortem.test.ts<br>src/app/__tests__/task-service-delivery-lineage.test.ts<br>src/app/services/task-service.ts<br>src/core/mission/__tests__/mission-lineage-settle-fallback.test.ts<br>src/core/mission/lineage.ts<br>…共 7 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（7 files changed, 319 insertions(+), 19 deletions(-)）；代码有效则 cherry-pick 966aa8ca 后补跑验收，产物缺陷则弃。 |
| task_1797549776593_15 | stratix/task_1797549776593_15 | failed | +1/-0 | 5 files changed, 309 insertions(+), 5 deletions(-) | src/stratix-gateway/.env.example<br>src/stratix-gateway/index.ts<br>src/stratix-gateway/service/log-noise-policy.ts<br>src/stratix-gateway/service/storage.ts<br>src/stratix-gateway/service/world-restore.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（5 files changed, 309 insertions(+), 5 deletions(-)）；代码有效则 cherry-pick d597954a 后补跑验收，产物缺陷则弃。 |
| task_1797556448458_40 | stratix/task_1797556448458_40 | failed | +1/-0 | 4 files changed, 117 insertions(+), 15 deletions(-) | reports/weak-model/task_1797551897906_20.md<br>reports/weak-model/task_1797556448458_40.md<br>src/architecture/command-parity.ts<br>src/architecture/law-waivers.ts | 源任务 failed：先判失败属产物缺陷还是派单侧问题（4 files changed, 117 insertions(+), 15 deletions(-)）；代码有效则 cherry-pick a22bd14c 后补跑验收，产物缺陷则弃。 |
| task_1797559161725_49 | stratix/task_1797559161725_49 | failed | +1/-0 | 41 files changed, 5965 insertions(+), 3787 deletions(-) | jest.config.js<br>packages/contracts/jest.config.cjs<br>packages/contracts/package.json<br>packages/contracts/src/core/bus.ts<br>packages/contracts/src/core/types.ts<br>…共 41 个 | 源任务 failed：先判失败属产物缺陷还是派单侧问题（41 files changed, 5965 insertions(+), 3787 deletions(-)）；代码有效则 cherry-pick ce5cfb5f 后补跑验收，产物缺陷则弃。 |

## 逐条清单（362 行）

| taskId | branch | 任务终态 | mission 相位 | cherry (+/-) | diff stat 摘要 | 桶 |
|---|---|---|---|---|---|---|
| task_1797160510730_1 | stratix/task_1797158869514_18 | completed | — | +0/-0 | (空 diff) | A |
| task_1797162392558_1 | stratix/task_1797162392558_1 | failed | — | +3/-0 | 157 files changed, 10348 insertions(+), 192 deletions(-) | B |
| task_1797162483211_3 | stratix/task_1797162483211_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797166078965_9 | stratix/task_1797166078965_9 | completed | — | +6/-0 | 221 files changed, 14549 insertions(+), 192 deletions(-) | B |
| task_1797168148552_12 | stratix/task_1797168148552_12 | completed | — | +0/-0 | (空 diff) | A |
| task_1797169136126_16 | stratix/task_1797169136126_16 | completed | — | +9/-0 | 296 files changed, 16344 insertions(+), 192 deletions(-) | B |
| task_1797169200131_18 | stratix/task_1797169200131_18 | completed | — | +0/-0 | (空 diff) | A |
| task_1797170167159_22 | stratix/task_1797170167159_22 | failed | — | +1/-0 | 1 file changed, 1 insertion(+) | B |
| task_1797170411823_24 | stratix/task_1797170411823_24 | completed | — | +13/-0 | 372 files changed, 18194 insertions(+), 192 deletions(-) | B |
| task_1797172335292_1 | stratix/task_1797172335292_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797172338641_3 | stratix/task_1797172338641_3 | completed | — | +0/-0 | 5 files changed, 324 insertions(+), 10 deletions(-) | A |
| task_1797172387377_5 | stratix/task_1797172387377_5 | completed | — | +0/-0 | 5 files changed, 324 insertions(+), 10 deletions(-) | A |
| task_1797175679203_1 | stratix/task_1797175679203_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797175679268_3 | stratix/task_1797175679268_3 | failed | — | +0/-0 | (空 diff) | C |
| task_1797177269497_6 | stratix/task_1797177269497_6 | completed | — | +0/-0 | (空 diff) | A |
| task_1797178257999_14 | stratix/task_1797178257999_14 | failed | — | +0/-0 | (空 diff) | C |
| task_1797178408926_16 | stratix/task_1797178408926_16 | completed | — | +0/-0 | (空 diff) | A |
| task_1797179959164_20 | stratix/task_1797179959164_20 | completed | — | +15/-0 | 447 files changed, 19938 insertions(+), 192 deletions(-) | B |
| task_1797181743231_30 | stratix/task_1797181743231_30 | failed | — | +0/-0 | (空 diff) | C |
| task_1797181927869_33 | stratix/task_1797181927869_33 | completed | — | +17/-0 | 525 files changed, 21894 insertions(+), 198 deletions(-) | B |
| task_1797182028609_35 | stratix/task_1797182028609_35 | failed | — | +0/-0 | (空 diff) | C |
| task_1797182697845_38 | stratix/task_1797182697845_38 | failed | — | +0/-0 | (空 diff) | C |
| task_1797183181983_40 | stratix/task_1797183181983_40 | completed | — | +0/-0 | (空 diff) | A |
| task_1797183428459_44 | stratix/task_1797183428459_44 | completed | — | +0/-0 | (空 diff) | A |
| task_1797184030939_47 | stratix/task_1797184030939_47 | completed | — | +0/-0 | (空 diff) | A |
| task_1797185497045_59 | stratix/task_1797185497045_59 | completed | — | +0/-0 | (空 diff) | A |
| task_1797185741902_62 | stratix/task_1797185741902_62 | completed | — | +0/-0 | (空 diff) | A |
| task_1797187170991_66 | stratix/task_1797187170991_66 | failed | — | +0/-1 | 14 files changed, 2351 insertions(+), 53 deletions(-) | A |
| task_1797188373044_1 | stratix/task_1797188373044_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797188376878_3 | stratix/task_1797188376878_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797193742429_3 | stratix/task_1797193742429_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797194520324_7 | stratix/task_1797194520324_7 | completed | — | +0/-0 | (空 diff) | A |
| task_1797197781610_1 | stratix/task_1797197781610_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797197932150_4 | stratix/task_1797197932150_4 | completed | — | +0/-0 | (空 diff) | A |
| task_1797199053322_1 | stratix/task_1797199053322_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797199111114_3 | stratix/task_1797199111114_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797200489517_9 | stratix/task_1797200489517_9 | completed | — | +0/-0 | (空 diff) | A |
| task_1797202141806_16 | stratix/task_1797202141806_16 | failed | — | +1/-0 | 5 files changed, 453 insertions(+), 33 deletions(-) | B |
| task_1797202187842_18 | stratix/task_1797202187842_18 | failed | — | +1/-0 | 40 files changed, 2513 insertions(+), 24 deletions(-) | B |
| task_1797202256678_20 | stratix/task_1797202256678_20 | completed | — | +0/-0 | (空 diff) | A |
| task_1797203120291_23 | stratix/task_1797203120291_23 | completed | — | +0/-0 | (空 diff) | A |
| task_1797204510300_27 | stratix/task_1797204510300_27 | completed | — | +0/-0 | (空 diff) | A |
| task_1797204510339_29 | stratix/task_1797204510339_29 | failed | — | +1/-0 | 2 files changed, 359 insertions(+), 17 deletions(-) | B |
| task_1797205767669_33 | stratix/task_1797205767669_33 | completed | — | +0/-0 | (空 diff) | A |
| task_1797205777337_35 | stratix/task_1797205777337_35 | completed | — | +0/-0 | (空 diff) | A |
| task_1797208212809_39 | stratix/task_1797208212809_39 | completed | — | +0/-0 | (空 diff) | A |
| task_1797208582527_41 | stratix/task_1797208582527_41 | failed | — | +1/-0 | 1 file changed, 50 insertions(+), 3 deletions(-) | B |
| task_1797209582192_45 | stratix/task_1797209582192_45 | completed | — | +0/-0 | (空 diff) | A |
| task_1797212020026_48 | stratix/task_1797212020026_48 | completed | — | +0/-0 | (空 diff) | A |
| task_1797213020364_51 | stratix/task_1797213020364_51 | failed | — | +1/-0 | 4 files changed, 420 insertions(+), 3 deletions(-) | B |
| task_1797213095214_53 | stratix/task_1797213095214_53 | failed | — | +1/-0 | 3 files changed, 601 insertions(+) | B |
| task_1797214550031_62 | stratix/task_1797214550031_62 | completed | — | +0/-0 | (空 diff) | A |
| task_1797217288472_1 | stratix/task_1797217288472_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797217288605_3 | stratix/task_1797217288605_3 | failed | — | +3/-2 | 67 files changed, 141806 insertions(+), 1 deletion(-) | B |
| task_1797217288789_5 | stratix/task_1797217288789_5 | completed | — | +0/-0 | (空 diff) | A |
| task_1797221265801_10 | stratix/task_1797221265801_10 | completed | — | +0/-0 | (空 diff) | A |
| task_1797221265946_12 | stratix/task_1797221265946_12 | failed | — | +0/-1 | 24 files changed, 1805 insertions(+) | A |
| task_1797225421652_16 | stratix/task_1797225421652_16 | completed | — | +0/-0 | (空 diff) | A |
| task_1797225421795_18 | stratix/task_1797225421795_18 | failed | — | +0/-1 | 2 files changed, 533 insertions(+), 6 deletions(-) | A |
| task_1797229384641_22 | stratix/task_1797229384641_22 | completed | — | +0/-0 | (空 diff) | A |
| task_1797229384787_24 | stratix/task_1797229384787_24 | completed | — | +0/-0 | (空 diff) | A |
| task_1797231258745_30 | autopilot/mission-1797231246452-29 | completed | — | +0/-0 | (空 diff) | A |
| task_1797232279463_33 | stratix/task_1797232279463_33 | completed | — | +0/-0 | (空 diff) | A |
| task_1797233195237_36 | stratix/task_1797233195237_36 | completed | — | +0/-0 | (空 diff) | A |
| task_1797233198894_38 | stratix/task_1797233198894_38 | completed | — | +0/-0 | (空 diff) | A |
| task_1797234245337_42 | stratix/task_1797234245337_42 | completed | — | +0/-0 | (空 diff) | A |
| task_1797235389754_46 | stratix/task_1797235389754_46 | failed | — | +0/-0 | (空 diff) | C |
| task_1797235640313_48 | stratix/task_1797235640313_48 | failed | — | +0/-1 | 11 files changed, 273 insertions(+), 9 deletions(-) | A |
| task_1797237493981_51 | stratix/task_1797237493981_51 | failed | — | +0/-0 | (空 diff) | C |
| task_1797239355519_55 | stratix/task_1797239355519_55 | completed | — | +0/-0 | (空 diff) | A |
| task_1797240350850_1 | stratix/task_1797240350850_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797240372891_3 | stratix/task_1797240372891_3 | failed | — | +1/-0 | 13 files changed, 1010 insertions(+), 12 deletions(-) | B |
| task_1797244256407_1 | stratix/task_1797244256407_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797244286679_3 | stratix/task_1797244286679_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797244944220_6 | stratix/task_1797244944220_6 | completed | — | +0/-0 | (空 diff) | A |
| task_1797245012670_8 | stratix/task_1797245012670_8 | completed | — | +0/-0 | (空 diff) | A |
| task_1797245033445_10 | stratix/task_1797245033445_10 | failed | — | +0/-2 | 7 files changed, 468 insertions(+) | A |
| task_1797246721757_13 | stratix/task_1797246721757_13 | failed | — | +2/-0 | 17 files changed, 685 insertions(+), 30 deletions(-) | B |
| task_1797246923398_16 | stratix/task_1797246923398_16 | completed | — | +0/-0 | (空 diff) | A |
| task_1797246927565_18 | stratix/task_1797246927565_18 | failed | — | +0/-2 | 8 files changed, 1403 insertions(+) | A |
| task_1797248226109_22 | stratix/task_1797248226109_22 | completed | — | +0/-0 | (空 diff) | A |
| task_1797248612698_26 | stratix/task_1797248612698_26 | completed | — | +0/-0 | (空 diff) | A |
| task_1797248631889_28 | stratix/task_1797248631889_28 | failed | — | +0/-0 | (空 diff) | C |
| task_1797249892137_31 | stratix/task_1797249892137_31 | completed | — | +0/-0 | (空 diff) | A |
| task_1797254457001_38 | stratix/task_1797254457001_38 | failed | — | +1/-0 | 42 files changed, 1066 insertions(+), 182 deletions(-) | B |
| task_1797255319629_41 | stratix/task_1797255319629_41 | completed | — | +0/-0 | (空 diff) | A |
| task_1797256687875_44 | stratix/task_1797256687875_44 | failed | — | +5/-1 | 2 files changed, 116 insertions(+) | B |
| task_1797257811653_48 | stratix/task_1797257811653_48 | failed | — | +0/-0 | (空 diff) | C |
| task_1797257833770_50 | stratix/task_1797257833770_50 | completed | — | +0/-0 | (空 diff) | A |
| task_1797262065908_56 | stratix/task_1797262065908_56 | failed | — | +0/-0 | (空 diff) | C |
| task_1797262069402_58 | stratix/task_1797262069402_58 | completed | — | +0/-0 | (空 diff) | A |
| task_1797263227873_61 | stratix/task_1797263227873_61 | completed | — | +0/-0 | (空 diff) | A |
| task_1797266284879_67 | stratix/task_1797266284879_67 | failed | — | +2/-0 | 9 files changed, 1201 insertions(+) | B |
| task_1797267426665_79 | stratix/task_1797267426665_79 | failed | — | +4/-0 | 8 files changed, 370 insertions(+), 37 deletions(-) | B |
| task_1797267447128_81 | stratix/task_1797267447128_81 | completed | — | +0/-0 | (空 diff) | A |
| task_1797267467672_83 | stratix/task_1797267467672_83 | failed | — | +0/-1 | 5 files changed, 704 insertions(+), 6 deletions(-) | A |
| task_1797267488127_85 | stratix/task_1797267488127_85 | failed | — | +0/-0 | (空 diff) | C |
| task_1797268131392_88 | stratix/task_1797268131392_88 | failed | — | +0/-0 | (空 diff) | C |
| task_1797268523202_91 | stratix/task_1797268523202_91 | completed | — | +0/-0 | 6 files changed, 914 insertions(+), 8 deletions(-) | A |
| task_1797269863407_97 | stratix/task_1797269863407_97 | failed | — | +4/-0 | 3 files changed, 183 insertions(+), 5 deletions(-) | B |
| task_1797269887015_99 | stratix/task_1797269887015_99 | completed | — | +0/-0 | (空 diff) | A |
| task_1797270333466_103 | stratix/task_1797270333466_103 | completed | — | +0/-0 | (空 diff) | A |
| task_1797270673953_105 | stratix/task_1797270673953_105 | completed | — | +0/-0 | (空 diff) | A |
| task_1797270741536_107 | stratix/task_1797270741536_107 | completed | — | +0/-0 | (空 diff) | A |
| task_1797271373430_111 | stratix/task_1797271373430_111 | failed | — | +0/-0 | (空 diff) | C |
| task_1797271684415_113 | stratix/task_1797271684415_113 | completed | — | +0/-0 | (空 diff) | A |
| task_1797271711630_115 | stratix/task_1797271711630_115 | completed | — | +0/-0 | (空 diff) | A |
| task_1797272497602_119 | stratix/task_1797272497602_119 | completed | — | +0/-0 | (空 diff) | A |
| task_1797274250204_3 | stratix/task_1797274250204_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797277180972_7 | stratix/task_1797277180972_7 | failed | — | +2/-0 | 7 files changed, 741 insertions(+) | B |
| task_1797277801300_10 | stratix/task_1797277801300_10 | completed | — | +0/-0 | (空 diff) | A |
| task_1797280571914_3 | stratix/task_1797280571914_3 | completed | — | +1/-0 | 1 file changed, 46 insertions(+) | B |
| task_1797280770590_6 | stratix/task_1797280770590_6 | completed | — | +0/-0 | (空 diff) | A |
| task_1797281818154_13 | stratix/task_1797281818154_13 | completed | — | +0/-0 | (空 diff) | A |
| task_1797284471185_4 | stratix/task_1797284471185_4 | failed | — | +1/-0 | 69 files changed, 1088 insertions(+), 33 deletions(-) | B |
| task_1797286590402_9 | stratix/task_1797286590402_9 | failed | — | +1/-0 | 7 files changed, 679 insertions(+), 5 deletions(-) | B |
| task_1797287014854_12 | stratix/task_1797287014854_12 | failed | — | +0/-1 | 69 files changed, 1278 insertions(+), 50 deletions(-) | A |
| task_1797287352897_15 | stratix/task_1797287352897_15 | failed | — | +0/-1 | 4 files changed, 174 insertions(+), 7 deletions(-) | A |
| task_1797287725502_18 | stratix/task_1797287725502_18 | completed | — | +0/-2 | 9 files changed, 294 insertions(+), 8 deletions(-) | A |
| task_1797288622279_22 | stratix/task_1797288622279_22 | completed | — | +0/-0 | (空 diff) | A |
| task_1797288696915_24 | stratix/task_1797288696915_24 | completed | — | +0/-0 | (空 diff) | A |
| task_1797290279638_3 | stratix/task_1797290279638_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797290414228_6 | stratix/task_1797290414228_6 | failed | — | +1/-0 | 3 files changed, 270 insertions(+), 2 deletions(-) | B |
| task_1797291938262_10 | stratix/task_1797291938262_10 | completed | — | +0/-0 | (空 diff) | A |
| task_1797294485098_1 | stratix/task_1797294485098_1 | failed | — | +0/-0 | (空 diff) | C |
| task_1797294922559_3 | stratix/task_1797294922559_3 | failed | — | +0/-1 | 21 files changed, 301 insertions(+), 57 deletions(-) | A |
| task_1797297457670_6 | stratix/task_1797297457670_6 | completed | — | +0/-0 | (空 diff) | A |
| task_1797298183459_10 | stratix/task_1797298183459_10 | completed | — | +0/-0 | (空 diff) | A |
| task_1797299821301_4 | stratix/task_1797299821301_4 | completed | — | +0/-0 | (空 diff) | A |
| task_1797303484868_6 | stratix/task_1797303484868_6 | failed | — | +1/-0 | 3 files changed, 503 insertions(+), 24 deletions(-) | B |
| task_1797304699299_13 | stratix/task_1797304699299_13 | completed | — | +0/-0 | (空 diff) | A |
| task_1797304705332_15 | stratix/task_1797304705332_15 | failed | — | +1/-0 | 9 files changed, 814 insertions(+) | B |
| task_1797308769819_1 | stratix/task_1797308769819_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797308774731_3 | stratix/task_1797308774731_3 | failed | — | +2/-0 | 10 files changed, 1001 insertions(+) | B |
| task_1797312952823_1 | stratix/task_1797312952823_1 | failed | — | +0/-0 | (空 diff) | C |
| task_1797313713300_6 | stratix/task_1797313713300_6 | completed | — | +0/-0 | (空 diff) | A |
| task_1797315487323_12 | stratix/task_1797315487323_12 | completed | — | +0/-0 | (空 diff) | A |
| task_1797315546311_14 | stratix/task_1797315546311_14 | completed | — | +0/-0 | (空 diff) | A |
| task_1797316977083_18 | stratix/task_1797316977083_18 | completed | — | +0/-0 | (空 diff) | A |
| task_1797316977096_20 | stratix/task_1797316977096_20 | failed | — | +1/-0 | 28 files changed, 6149 insertions(+) | B |
| task_1797316977138_22 | stratix/task_1797316977138_22 | failed | — | +1/-0 | 7 files changed, 767 insertions(+), 21 deletions(-) | B |
| task_1797318461179_25 | stratix/task_1797318461179_25 | completed | — | +0/-0 | (空 diff) | A |
| task_1797320174505_29 | stratix/task_1797320174505_29 | failed | — | +1/-0 | 3 files changed, 422 insertions(+), 8 deletions(-) | B |
| task_1797320297060_32 | stratix/task_1797320297060_32 | completed | — | +0/-0 | (空 diff) | A |
| task_1797322202840_1 | stratix/task_1797322202840_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797322398086_4 | stratix/task_1797322398086_4 | completed | — | +0/-0 | (空 diff) | A |
| task_1797322548309_10 | stratix/task_1797322548309_10 | completed | — | +0/-0 | (空 diff) | A |
| task_1797326082335_28 | stratix/task_1797326082335_28 | failed | — | +1/-0 | 5 files changed, 1606 insertions(+), 3 deletions(-) | B |
| task_1797326206263_30 | stratix/task_1797326206263_30 | failed | — | +0/-0 | (空 diff) | C |
| task_1797326494748_32 | stratix/task_1797326494748_32 | failed | — | +1/-0 | 9 files changed, 1770 insertions(+), 8 deletions(-) | B |
| task_1797332800898_54 | autopilot/task-death-source-r5 | failed | — | +0/-0 | (空 diff) | C |
| task_1797337285920_1 | autopilot/task-death-source-r6 | failed | — | +0/-0 | (空 diff) | C |
| task_1797337326620_3 | autopilot/usage-pipeline-r1 | failed | — | +1/-0 | 7 files changed, 780 insertions(+) | B |
| task_1797340777900_6 | autopilot/usage-pipeline-r2 | failed | — | +3/-0 | 12 files changed, 1294 insertions(+), 6 deletions(-) | B |
| task_1797343931564_13 | autopilot/task-death-source-r7 | failed | — | +0/-0 | (空 diff) | C |
| task_1797343942365_15 | autopilot/escalation-chain-r3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797343946914_17 | autopilot/d1-building-decouple-r1 | failed | — | +1/-0 | 9 files changed, 436 insertions(+), 1688 deletions(-) | B |
| task_1797345040499_19 | stratix/task_1797345040499_19 | failed | — | +0/-0 | (空 diff) | C |
| task_1797347812071_24 | autopilot/task-death-source-r8 | completed | — | +0/-0 | (空 diff) | A |
| task_1797347815803_26 | autopilot/d1-building-decouple-r2 | failed | — | +0/-0 | (空 diff) | C |
| task_1797348503136_29 | autopilot/project-register-r2 | completed | — | +0/-0 | (空 diff) | A |
| task_1797349325457_36 | autopilot/task-death-source-r9 | completed | — | +0/-0 | (空 diff) | A |
| task_1797349532932_39 | autopilot/d1-building-decouple-r3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797350065052_41 | autopilot/mcp-interface-layering-r1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797351169290_48 | autopilot/mission-lineage-reeval-r3 | failed | — | +1/-0 | 9 files changed, 858 insertions(+), 4 deletions(-) | B |
| task_1797351203022_50 | autopilot/units-hint-r2 | completed | — | +0/-0 | (空 diff) | A |
| task_1797351233862_52 | autopilot/workspace-gc-r2 | completed | — | +0/-0 | (空 diff) | A |
| task_1797352807368_57 | autopilot/task-engine-extract-s1 | failed | — | +0/-4 | 9 files changed, 1270 insertions(+), 641 deletions(-) | A |
| task_1797354499900_61 | autopilot/evidence-collect-guard-r1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797355652337_4 | autopilot/task-engine-extract-s1-r3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797356576012_7 | autopilot/mission-lineage-reeval-r4 | failed | — | +3/-0 | 13 files changed, 1806 insertions(+), 6 deletions(-) | B |
| task_1797357273520_19 | autopilot/mission-lineage-reeval-r5 | completed | — | +0/-0 | (空 diff) | A |
| task_1797357880732_22 | autopilot/steer-race-queue-r3 | failed | — | +1/-0 | 1 file changed, 153 insertions(+) | B |
| task_1797360629046_25 | autopilot/steer-race-queue-r4 | completed | — | +0/-0 | (空 diff) | A |
| task_1797363153441_28 | autopilot/baseline-preflight-fast-r3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797364262794_1 | autopilot/steer-receipt-outcome-r1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797368994516_1 | stratix/task_1797368994516_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797370184848_1 | stratix/task_1797370184848_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797370444751_1 | stratix/task_1797370444751_1 | failed | — | +0/-0 | (空 diff) | C |
| task_1797371059343_3 | stratix/task_1797371059343_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797371362163_5 | stratix/task_1797371362163_5 | failed | — | +1/-0 | 3 files changed, 443 insertions(+), 5 deletions(-) | B |
| task_1797375845100_10 | stratix/task_1797375845100_10 | completed | — | +0/-0 | (空 diff) | A |
| task_1797377409906_4 | stratix/task_1797377409906_4 | completed | — | +0/-0 | (空 diff) | A |
| task_1797379261474_6 | stratix/task_1797379261474_6 | completed | — | +0/-0 | (空 diff) | A |
| task_1797379937955_10 | stratix/task_1797379937955_10 | completed | — | +0/-0 | (空 diff) | A |
| task_1797381363436_13 | stratix/task_1797381363436_13 | completed | — | +0/-0 | (空 diff) | A |
| task_1797381368319_15 | stratix/task_1797381368319_15 | completed | — | +1/-0 | 264 files changed, 542395 insertions(+) | B |
| task_1797381429050_17 | stratix/task_1797381429050_17 | failed | — | +0/-0 | (空 diff) | C |
| task_1797383873834_24 | stratix/task_1797383873834_24 | completed | — | +0/-0 | (空 diff) | A |
| task_1797384140042_27 | stratix/task_1797384140042_27 | failed | — | +0/-0 | (空 diff) | C |
| task_1797384993509_29 | stratix/task_1797384993509_29 | failed | — | +1/-0 | 8 files changed, 661 insertions(+), 26 deletions(-) | B |
| task_1797386391433_32 | stratix/task_1797386391433_32 | completed | — | +0/-0 | (空 diff) | A |
| task_1797386946409_35 | stratix/task_1797386946409_35 | completed | — | +0/-0 | (空 diff) | A |
| task_1797390045006_1 | stratix/task_1797390045006_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797391388263_3 | stratix/task_1797391388263_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797391540297_5 | stratix/task_1797391540297_5 | failed | — | +1/-0 | 91 files changed, 36460 insertions(+), 2 deletions(-) | B |
| task_1797394747202_12 | stratix/task_1797394747202_12 | completed | — | +0/-0 | (空 diff) | A |
| task_1797397195529_2 | stratix/task_1797397195529_2 | completed | — | +0/-0 | (空 diff) | A |
| task_1797397222409_4 | stratix/task_1797397222409_4 | completed | — | +0/-0 | (空 diff) | A |
| task_1797397222440_6 | stratix/task_1797397222440_6 | completed | — | +0/-0 | (空 diff) | A |
| task_1797399463686_10 | stratix/task_1797399463686_10 | failed | — | +0/-0 | (空 diff) | C |
| task_1797399483740_12 | stratix/task_1797399483740_12 | completed | — | +0/-0 | (空 diff) | A |
| task_1797399499333_14 | stratix/task_1797399499333_14 | completed | — | +0/-0 | (空 diff) | A |
| task_1797400632662_18 | stratix/task_1797400632662_18 | failed | — | +2/-0 | 29 files changed, 2609 insertions(+), 32 deletions(-) | B |
| task_1797400655536_20 | stratix/task_1797400655536_20 | failed | — | +2/-0 | 9 files changed, 534 insertions(+), 310 deletions(-) | B |
| task_1797401552356_26 | stratix/task_1797401552356_26 | completed | — | +0/-0 | (空 diff) | A |
| task_1797401720857_28 | stratix/task_1797401720857_28 | completed | — | +0/-0 | (空 diff) | A |
| task_1797401755288_30 | stratix/task_1797401755288_30 | completed | — | +0/-0 | (空 diff) | A |
| task_1797401796531_32 | stratix/task_1797401796531_32 | failed | — | +0/-0 | (空 diff) | C |
| task_1797404420493_35 | stratix/task_1797404420493_35 | failed | — | +0/-0 | (空 diff) | C |
| task_1797413847832_41 | stratix/task_1797413847832_41 | failed | — | +0/-0 | (空 diff) | C |
| task_1797418339990_4 | stratix/task_1797418339990_4 | completed | — | +0/-0 | (空 diff) | A |
| task_1797418411459_8 | stratix/task_1797418411459_8 | completed | — | +0/-0 | (空 diff) | A |
| task_1797421491856_15 | stratix/task_1797421491856_15 | completed | — | +0/-0 | (空 diff) | A |
| task_1797422322017_17 | stratix/task_1797422322017_17 | completed | — | +0/-0 | (空 diff) | A |
| task_1797423972769_19 | stratix/task_1797423972769_19 | completed | — | +0/-0 | (空 diff) | A |
| task_1797423991219_21 | stratix/task_1797423991219_21 | failed | — | +0/-0 | (空 diff) | C |
| task_1797427668153_26 | stratix/task_1797427668153_26 | completed | — | +0/-0 | (空 diff) | A |
| task_1797429771733_1 | stratix/task_1797429771733_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797429806506_3 | stratix/task_1797429806506_3 | failed | — | +0/-0 | (空 diff) | C |
| task_1797429837692_5 | stratix/task_1797429837692_5 | completed | — | +0/-0 | (空 diff) | A |
| task_1797434528762_10 | stratix/task_1797434528762_10 | failed | — | +0/-0 | (空 diff) | C |
| task_1797434559915_12 | stratix/task_1797434559915_12 | failed | — | +0/-0 | (空 diff) | C |
| task_1797438685619_1 | stratix/task_1797438685619_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797438716676_3 | stratix/task_1797438716676_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797439388320_5 | stratix/task_1797439388320_5 | failed | — | +1/-0 | 3 files changed, 392 insertions(+), 20 deletions(-) | B |
| task_1797440603134_10 | stratix/task_1797440603134_10 | completed | — | +0/-0 | (空 diff) | A |
| task_1797441254750_12 | stratix/task_1797441254750_12 | completed | — | +0/-0 | (空 diff) | A |
| task_1797441293405_14 | stratix/task_1797441293405_14 | completed | — | +0/-0 | (空 diff) | A |
| task_1797442487666_1 | stratix/task_1797442487666_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797442490915_3 | stratix/task_1797442490915_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797443083226_5 | stratix/task_1797443083226_5 | completed | — | +0/-0 | (空 diff) | A |
| task_1797443908028_9 | stratix/task_1797443908028_9 | completed | — | +0/-0 | (空 diff) | A |
| task_1797443968698_11 | stratix/task_1797443968698_11 | completed | — | +0/-0 | (空 diff) | A |
| task_1797444857203_15 | stratix/task_1797444857203_15 | completed | — | +0/-0 | (空 diff) | A |
| task_1797444860067_17 | stratix/task_1797444860067_17 | completed | — | +0/-0 | (空 diff) | A |
| task_1797448002479_1 | stratix/task_1797448002479_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797448002675_3 | stratix/task_1797448002675_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797448002857_5 | stratix/task_1797448002857_5 | completed | — | +0/-0 | (空 diff) | A |
| task_1797450501456_9 | stratix/task_1797450501456_9 | failed | — | +1/-0 | 10 files changed, 538 insertions(+), 18 deletions(-) | B |
| task_1797450530609_11 | stratix/task_1797450530609_11 | completed | — | +0/-0 | (空 diff) | A |
| task_1797451913016_14 | stratix/task_1797451913016_14 | failed | — | +1/-0 | 2 files changed, 431 insertions(+) | B |
| task_1797452793724_17 | stratix/task_1797452793724_17 | failed | — | +0/-0 | (空 diff) | C |
| task_1797456457006_1 | stratix/task_1797456457006_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797456478581_3 | stratix/task_1797456478581_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797458489606_9 | stratix/task_1797458489606_9 | completed | — | +0/-0 | (空 diff) | A |
| task_1797459579934_15 | stratix/task_1797459579934_15 | completed | — | +0/-0 | (空 diff) | A |
| task_1797464221992_21 | stratix/task_1797464221992_21 | failed | — | +1/-0 | 2 files changed, 376 insertions(+), 14 deletions(-) | B |
| task_1797464265460_23 | stratix/task_1797464265460_23 | completed | — | +0/-0 | (空 diff) | A |
| task_1797465708099_30 | stratix/task_1797465708099_30 | completed | — | +0/-0 | (空 diff) | A |
| task_1797465731287_32 | stratix/task_1797465731287_32 | completed | — | +0/-0 | (空 diff) | A |
| task_1797468017959_35 | stratix/task_1797468017959_35 | failed | — | +1/-0 | 5 files changed, 351 insertions(+) | B |
| task_1797469483209_38 | stratix/task_1797469483209_38 | failed | — | +1/-0 | 5 files changed, 606 insertions(+), 8 deletions(-) | B |
| task_1797470972526_41 | stratix/task_1797470972526_41 | failed | — | +1/-0 | 6 files changed, 1089 insertions(+), 24 deletions(-) | B |
| task_1797472595468_44 | stratix/task_1797472595468_44 | completed | — | +0/-0 | (空 diff) | A |
| task_1797474456779_50 | stratix/task_1797474456779_50 | failed | — | +0/-1 | 6 files changed, 633 insertions(+) | A |
| task_1797475772794_53 | stratix/task_1797475772794_53 | completed | — | +0/-0 | (空 diff) | A |
| task_1797477892077_1 | stratix/task_1797477892077_1 | failed | — | +0/-1 | 15 files changed, 2620 insertions(+), 2 deletions(-) | A |
| task_1797477898078_3 | stratix/task_1797477898078_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797477902581_5 | stratix/task_1797477902581_5 | completed | — | +0/-0 | (空 diff) | A |
| task_1797478895454_9 | stratix/task_1797478895454_9 | completed | — | +0/-0 | (空 diff) | A |
| task_1797480027087_12 | stratix/task_1797480027087_12 | completed | — | +0/-0 | (空 diff) | A |
| task_1797480260230_14 | stratix/task_1797480260230_14 | failed | — | +0/-1 | 12 files changed, 655 insertions(+), 11 deletions(-) | A |
| task_1797480392042_16 | stratix/task_1797480392042_16 | completed | — | +0/-0 | (空 diff) | A |
| task_1797483501639_1 | stratix/task_1797483501639_1 | failed | — | +0/-1 | 12 files changed, 655 insertions(+), 11 deletions(-) | A |
| task_1797483518554_3 | stratix/task_1797483518554_3 | failed | — | +1/-0 | 7 files changed, 1311 insertions(+), 8 deletions(-) | B |
| task_1797483782690_8 | stratix/task_1797483782690_8 | completed | — | +0/-0 | (空 diff) | A |
| task_1797484483100_13 | stratix/task_1797484483100_13 | completed | — | +0/-0 | (空 diff) | A |
| task_1797485592603_16 | stratix/task_1797485592603_16 | completed | — | +0/-0 | (空 diff) | A |
| task_1797487168096_1 | stratix/task_1797487168096_1 | failed | — | +1/-0 | 2 files changed, 304 insertions(+) | B |
| task_1797487274042_3 | stratix/task_1797487274042_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797489265182_7 | stratix/task_1797489265182_7 | failed | — | +1/-0 | 1 file changed, 213 insertions(+) | B |
| task_1797489309069_9 | stratix/task_1797489309069_9 | completed | — | +0/-0 | (空 diff) | A |
| task_1797489904053_12 | stratix/task_1797489904053_12 | failed | — | +1/-0 | 3 files changed, 369 insertions(+) | B |
| task_1797492664144_1 | stratix/task_1797492664144_1 | failed | — | +1/-0 | 2 files changed, 295 insertions(+) | B |
| task_1797493369905_4 | stratix/task_1797493369905_4 | completed | — | +0/-0 | (空 diff) | A |
| task_1797493732943_7 | stratix/task_1797493732943_7 | completed | — | +0/-0 | (空 diff) | A |
| task_1797497568569_1 | stratix/task_1797497568569_1 | failed | — | +1/-0 | 5 files changed, 278 insertions(+), 3 deletions(-) | B |
| task_1797497591601_3 | stratix/task_1797497591601_3 | completed | — | +0/-0 | (空 diff) | A |
| task_1797497594922_5 | stratix/task_1797497594922_5 | completed | — | +0/-0 | (空 diff) | A |
| task_1797497598136_7 | stratix/task_1797497598136_7 | completed | — | +0/-0 | (空 diff) | A |
| task_1797500646940_13 | stratix/task_1797500646940_13 | completed | — | +0/-0 | (空 diff) | A |
| task_1797500651161_15 | stratix/task_1797500651161_15 | failed | — | +0/-2 | 5 files changed, 891 insertions(+), 3 deletions(-) | A |
| task_1797502189774_1 | stratix/task_1797502189774_1 | failed | — | +1/-0 | 2 files changed, 385 insertions(+), 6 deletions(-) | B |
| task_1797502190252_3 | stratix/task_1797502190252_3 | failed | — | +1/-0 | 5 files changed, 293 insertions(+), 4 deletions(-) | B |
| task_1797502218078_5 | stratix/task_1797502218078_5 | completed | — | +0/-0 | (空 diff) | A |
| task_1797502264775_7 | stratix/task_1797502264775_7 | completed | — | +0/-1 | 1 file changed, 150 insertions(+) | A |
| task_1797503812780_14 | stratix/task_1797503812780_14 | failed | — | +2/-0 | 13 files changed, 2106 insertions(+) | B |
| task_1797504099445_16 | stratix/task_1797504099445_16 | failed | — | +0/-1 | 7 files changed, 736 insertions(+), 10 deletions(-) | A |
| task_1797504576321_19 | stratix/task_1797504576321_19 | failed | — | +1/-0 | 2 files changed, 264 insertions(+) | B |
| task_1797505613244_22 | stratix/task_1797505613244_22 | completed | — | +0/-0 | (空 diff) | A |
| task_1797506235218_25 | stratix/task_1797506235218_25 | completed | — | +0/-0 | (空 diff) | A |
| task_1797506904163_30 | stratix/task_1797506904163_30 | failed | — | +1/-0 | 21 files changed, 1126 insertions(+) | B |
| task_1797507367720_33 | stratix/task_1797507367720_33 | completed | — | +0/-0 | (空 diff) | A |
| task_1797507513286_35 | stratix/task_1797507513286_35 | failed | — | +4/-0 | 14 files changed, 2465 insertions(+) | B |
| task_1797507663162_37 | stratix/task_1797507663162_37 | completed | — | +0/-0 | (空 diff) | A |
| task_1797509378351_43 | stratix/task_1797509378351_43 | completed | — | +0/-0 | (空 diff) | A |
| task_1797509384517_45 | stratix/task_1797509384517_45 | completed | — | +0/-0 | (空 diff) | A |
| task_1797509389015_47 | stratix/task_1797509389015_47 | completed | — | +0/-0 | (空 diff) | A |
| task_1797510713462_54 | stratix/task_1797510713462_54 | completed | — | +0/-0 | (空 diff) | A |
| task_1797510713645_56 | stratix/task_1797510713645_56 | completed | — | +0/-0 | (空 diff) | A |
| task_1797513029038_63 | stratix/task_1797513029038_63 | failed | — | +0/-0 | (空 diff) | C |
| task_1797513034002_65 | stratix/task_1797513034002_65 | completed | — | +0/-0 | (空 diff) | A |
| task_1797513192022_68 | stratix/task_1797513192022_68 | completed | — | +0/-0 | (空 diff) | A |
| task_1797514271846_72 | stratix/task_1797514271846_72 | failed | — | +0/-0 | (空 diff) | C |
| task_1797514443786_74 | stratix/task_1797514443786_74 | completed | — | +0/-0 | (空 diff) | A |
| task_1797515427097_81 | stratix/task_1797515427097_81 | failed | — | +0/-1 | 6 files changed, 1304 insertions(+), 2 deletions(-) | A |
| task_1797516981055_87 | stratix/task_1797516981055_87 | completed | — | +0/-0 | (空 diff) | A |
| task_1797516984910_89 | stratix/task_1797516984910_89 | completed | — | +0/-0 | (空 diff) | A |
| task_1797517045457_91 | stratix/task_1797517045457_91 | failed | — | +0/-0 | (空 diff) | C |
| task_1797517271044_95 | stratix/task_1797517271044_95 | completed | — | +0/-0 | (空 diff) | A |
| task_1797517670543_98 | stratix/task_1797517670543_98 | failed | — | +1/-0 | 5 files changed, 635 insertions(+), 7 deletions(-) | B |
| task_1797517762540_100 | stratix/task_1797517762540_100 | failed | — | +2/-0 | 8 files changed, 476 insertions(+), 49 deletions(-) | B |
| task_1797518246087_104 | stratix/task_1797518246087_104 | completed | — | +0/-0 | (空 diff) | A |
| task_1797518886998_112 | stratix/task_1797518886998_112 | completed | — | +0/-0 | (空 diff) | A |
| task_1797519790348_115 | stratix/task_1797519790348_115 | completed | — | +0/-1 | 10 files changed, 637 insertions(+), 50 deletions(-) | A |
| task_1797521401891_4 | stratix/task_1797521401891_4 | completed | — | +0/-1 | 1 file changed, 3 insertions(+) | A |
| task_1797523673479_7 | stratix/task_1797523673479_7 | completed | — | +0/-0 | (空 diff) | A |
| task_1797523891956_9 | stratix/task_1797523891956_9 | completed | — | +0/-0 | (空 diff) | A |
| task_1797525134492_12 | stratix/task_1797525134492_12 | completed | — | +1/-0 | 1 file changed, 75 insertions(+) | B |
| task_1797525542969_15 | stratix/task_1797525542969_15 | completed | — | +0/-0 | (空 diff) | A |
| task_1797526561036_18 | stratix/task_1797526561036_18 | failed | — | +1/-0 | 7 files changed, 1003 insertions(+), 64 deletions(-) | B |
| task_1797527722434_1 | stratix/task_1797527722434_1 | failed | — | +1/-0 | 8 files changed, 1071 insertions(+), 64 deletions(-) | B |
| task_1797528781993_4 | stratix/task_1797528781993_4 | completed | — | +0/-0 | (空 diff) | A |
| task_1797528857056_6 | stratix/task_1797528857056_6 | completed | — | +0/-0 | (空 diff) | A |
| task_1797530690518_1 | stratix/task_1797530690518_1 | completed | — | +0/-0 | (空 diff) | A |
| task_1797530939138_3 | stratix/task_1797530939138_3 | failed | — | +1/-0 | 7 files changed, 319 insertions(+), 19 deletions(-) | B |
| task_1797532090065_7 | stratix/task_1797532090065_7 | completed | — | +0/-0 | (空 diff) | A |
| task_1797532214727_9 | stratix/task_1797532214727_9 | completed | — | +0/-0 | (空 diff) | A |
| task_1797533242832_13 | stratix/task_1797533242832_13 | completed | done | +0/-0 | (空 diff) | A |
| task_1797533249492_15 | stratix/task_1797533249492_15 | completed | done | +0/-0 | (空 diff) | A |
| task_1797533249752_17 | stratix/task_1797533249752_17 | completed | done | +0/-0 | (空 diff) | A |
| task_1797546021157_1 | stratix/task_1797546021157_1 | failed | done | +0/-0 | (空 diff) | C |
| task_1797546394637_3 | stratix/task_1797546394637_3 | completed | done | +0/-0 | (空 diff) | A |
| task_1797546444474_5 | stratix/task_1797546444474_5 | completed | done | +0/-0 | (空 diff) | A |
| task_1797548169606_10 | stratix/task_1797548169606_10 | failed | done | +0/-0 | (空 diff) | C |
| task_1797549487579_12 | stratix/task_1797549487579_12 | completed | done | +0/-0 | (空 diff) | A |
| task_1797549776593_15 | stratix/task_1797549776593_15 | failed | done | +1/-0 | 5 files changed, 309 insertions(+), 5 deletions(-) | B |
| task_1797551191227_17 | stratix/task_1797551191227_17 | failed | done | +0/-0 | (空 diff) | C |
| task_1797551897906_20 | stratix/task_1797551897906_20 | failed | cancelled | +0/-1 | 32 files changed, 5781 insertions(+), 3766 deletions(-) | A |
| task_1797552253533_23 | stratix/task_1797552253533_23 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797552281228_25 | stratix/task_1797552281228_25 | completed | done | +0/-0 | (空 diff) | A |
| task_1797553535567_29 | stratix/task_1797553535567_29 | completed | done | +0/-0 | (空 diff) | A |
| task_1797555037295_33 | stratix/task_1797555037295_33 | completed | done | +0/-0 | (空 diff) | A |
| task_1797555065214_35 | stratix/task_1797555065214_35 | failed | done | +0/-0 | (空 diff) | C |
| task_1797556448458_40 | stratix/task_1797556448458_40 | failed | cancelled | +1/-0 | 4 files changed, 117 insertions(+), 15 deletions(-) | B |
| task_1797558026121_43 | stratix/task_1797558026121_43 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797558052570_45 | stratix/task_1797558052570_45 | completed | done | +0/-0 | (空 diff) | A |
| task_1797559161725_49 | stratix/task_1797559161725_49 | failed | cancelled | +1/-0 | 41 files changed, 5965 insertions(+), 3787 deletions(-) | B |
| task_1797561094788_1 | stratix/task_1797561094788_1 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797562177964_12 | stratix/task_1797562177964_12 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797562182197_14 | stratix/task_1797562182197_14 | completed | done | +0/-0 | (空 diff) | A |
| task_1797563194469_18 | stratix/task_1797563194469_18 | completed | done | +0/-0 | (空 diff) | A |
| task_1797563834655_27 | stratix/task_1797563834655_27 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797576437869_4 | stratix/task_1797576437869_4 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797577352866_6 | stratix/task_1797577352866_6 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797577921271_9 | stratix/task_1797577921271_9 | completed | done | +0/-0 | (空 diff) | A |
| task_1797578047410_12 | stratix/task_1797578047410_12 | completed | done | +0/-0 | (空 diff) | A |
| task_1797579121501_1 | stratix/task_1797579121501_1 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797579133238_3 | stratix/task_1797579133238_3 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797580112563_6 | stratix/task_1797580112563_6 | failed | cancelled | +0/-0 | (空 diff) | C |
| task_1797580616406_9 | stratix/task_1797580616406_9 | completed | done | +0/-0 | (空 diff) | A |

## 抽样复核

- 抽样池：B 桶 74 条（completed 8 + failed 66），按 cherryPlus 分层抽 20 条人工核对；
- 核对动作（只读）：对每条重跑 `git cherry origin/master <branch>` / `git diff origin/master...<branch> --stat` / `rev-list --count origin/master..<branch>`，与脚本 JSON 产出对照；
- 结果：抽 20 条，其中 20 条当前仍属 B 桶（无翻桶，cherry/diff 复核与脚本产出逐条一致）；

| taskId | cherry 复核 | diff 复核 | 备注 |
|---|---|---|---|
| task_1797166078965_9 | 重跑 cherry：6 个 +（JSON +6/-0 一致） | 221 files, +14549/-192（一致） | 贴纸线迭代支（reports/ui-ab/gesture-sticker 大量 PNG 取证）；completed；救回=整支重放或以同线最新支（…33）为准 |
| task_1797169136126_16 | 重跑 cherry：9 个 +（JSON +9/-0 一致） | 296 files, +16344/-192（一致） | 同线后续迭代，内容被 24/33 号支覆盖；救回价值低 |
| task_1797170411823_24 | 重跑 cherry：13 个 +（JSON +13/-0 一致） | 372 files, +18194/-192（一致） | 垒青贴纸返修支（父会话盲评 0/8 不合并留档，2026-12-13 晚周报有案） |
| task_1797179959164_20 | 重跑 cherry：15 个 +（JSON +15/-0 一致） | 447 files, +19938/-192（一致） | 同线再迭代，被 33 号支覆盖 |
| task_1797181927869_33 | 重跑 cherry：17 个 +（JSON +17/-0 一致） | 525 files, +21894/-198（一致） | 同线最大一支；若整线救回以这支为最新态 |
| task_1797280571914_3 | 重跑 cherry：1 个 +（JSON +1/-0 一致） | 1 file, +46/-0（一致） | 单文件 reports/weak-model 探针报告；救回=直接 cherry-pick 单提交 |
| task_1797381368319_15 | 重跑 cherry：1 个 +（JSON +1/-0 一致） | 264 files, +542395/-0（一致） | 263 个 reports/perf 取证文件倾倒（单 WIP 提交）；救回前先瘦身，勿整支重放 |
| task_1797525134492_12 | 重跑 cherry：1 个 +（JSON +1/-0 一致） | 1 file, +75/-0（一致） | src/app/services/team-intent-matcher.ts 单文件增量；cherry-pick 后补跑该单验收即可 |
| task_1797162392558_1 | 重跑 cherry：3 个 +（JSON +3/-0 一致） | 157 files, +10348/-192（一致） | 贴纸线早期支，被后续迭代覆盖 |
| task_1797217288605_3 | 重跑 cherry：+3/-2（JSON 一致，2 个提交已被 master patch 等价覆盖） | 67 files, +141806/-1（一致） | 插入行异常大（reports 产物为主）；救回前先剥离产物目录 |
| task_1797246721757_13 | 重跑 cherry：2 个 +（JSON +2/-0 一致） | 17 files, +685/-30（一致） | 常规小型代码支 |
| task_1797256687875_44 | 重跑 cherry：+5/-1（JSON 一致） | 2 files, +116/-0（一致） | 实货只有 2 文件；其余提交已被 master 覆盖（1 个 -） |
| task_1797266284879_67 | 重跑 cherry：2 个 +（JSON +2/-0 一致） | 9 files, +1201/-0（一致） | 常规代码支 |
| task_1797267426665_79 | 重跑 cherry：4 个 +（JSON +4/-0 一致） | 8 files, +370/-37（一致） | 常规代码支 |
| task_1797269863407_97 | 重跑 cherry：4 个 +（JSON +4/-0 一致） | 3 files, +183/-5（一致） | 常规小型代码支 |
| task_1797277180972_7 | 重跑 cherry：2 个 +（JSON +2/-0 一致） | 7 files, +741/-0（一致） | 常规代码支 |
| task_1797170167159_22 | 重跑 cherry：1 个 +（JSON +1/-0 一致） | 1 file, +1/-0（一致） | diff 实体是 src/node_modules/@stratix-rts/task-engine 符号链接裹挟入库（master 未跟踪该路径，2026-12-13 晚周报已知问题）；救回=剔符号链接，代码无实货 |
| task_1797202141806_16 | 重跑 cherry：1 个 +（JSON +1/-0 一致） | 5 files, +453/-33（一致） | 小型代码支 |
| task_1797202187842_18 | 重跑 cherry：1 个 +（JSON +1/-0 一致） | 40 files, +2513/-24（一致） | 中型代码支 |
| task_1797204510339_29 | 重跑 cherry：1 个 +（JSON +1/-0 一致） | 2 files, +359/-17（一致） | 小型代码支 |


---

## 主会话 B 桶处置（2026-12-18 深夜 · 寻迹）

owner 2026-12-18 22:50 checkpoint：B 桶由主会话逐条评估——有货救回的派返修/合并单、明确弃的记录理由。四遍证据：

1. 同 mission 已合并后继：仅 1 命中（返修「另立新单」流程使该判据天然弱）；
2. 日期切：近 48h 28 条 / 更早 46 条；
3. merge-subject 提及（taskId / mission 号）扫描：近 48h 28 条里 24 条零提及；
4. **逐文件 master 存在性（74 条全量）**：46 条全部代码文件已在 master、13 条无代码内容（纯报告/node_modules）、15 条缺 1–4 文件。

缺文件 15 条逐组核对（以下路径均相对 origin/master）：

| 分支组 | 缺失文件 | 核对结论 | 处置 |
|---|---|---|---|
| gesture-sticker 链 6 条（task_1797162392558_1 / _1797166078965_9 / _1797169136126_16 / _1797170411823_24 / _1797179959164_20 / _1797181927869_33） | `src/world/__tests__/unit-gesture-affordance.test.ts`（+ 链尾 `unit-gesture-frames.ts`） | 特性整体未落地（master src/world 无任何 gesture 代码），孤立测试无主体、意图已死 | 弃 |
| task_1797326494748_32 | `src/app/services/team-wizard.ts` + gateway `mcp/tools/wizard.ts` | 被 team-intent-matcher 路线取代（master 已落地） | 弃 |
| task_1797290414228_6 | `src/stratix-gateway/__tests__/gateway-boot-health-sequence.test.ts` | 同名测试已在 master `src/app/__tests__/` 落位 | 弃 |
| task_1797266284879_67 | `src/app/__tests__/battlefield-approval-tray.e2e.test.ts` | 已在 master `src/hud/__tests__/` 落位 | 弃 |
| task_1797549776593_15 | `src/stratix-gateway/service/log-noise-policy.ts` | 已在 master 以 `log-noise.ts` + `log-noise-guard.test.ts` 落位 | 弃 |
| task_1797286590402_9 | `src/app/__tests__/silent-exit-classification.test.ts` | 静默退出分类处理已在 master transport/runtime/task-service 存在 | 弃 |
| task_1797304705332_15、task_1797308774731_3 | `helpers/sandbox-exemption.ts`、`tests/asset-pipeline/vite-sandbox-paths.*` | vite 沙箱 EROFS 改道已由 43R2（6a1cd297）+ `scripts/runtime-paths.mjs` 落位 | 弃 |
| task_1797451913016_14 | `docs/rubric/agent_task_1797451913016_14.md` | guard 测试已在 master `src/hud/__tests__/`；缺的只是 rubric 自评文档 | 弃 |
| **task_1797326082335_28** | `src/app/services/cli-transport/native-preflight.ts`（+测试，1606 行） | worker 通道 native 依赖 ABI 预检层；master 无等价专层，事故条件（node 版本滚动撞 npx 缓存 ABI）仍在 | **救** → mission_1797608651368_10（R2 返修，以旧分支为底稿对齐 runtime 演进） |

**汇总：B 74 条 ⇒ 73 弃 + 1 救。A 238 / C 50 共 288 条分支删除已获 owner 22:50 checkpoint 授权，随 mission_1797586628007_55 回收执行单删除，执行记录回填本文件。**
