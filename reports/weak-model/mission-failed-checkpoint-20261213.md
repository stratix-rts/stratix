# 任务 failed 不取消编组：检查点记账留 running

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797114674177_65/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797114674177_65
```

- 任务：mission_1796617843257_126
- 执行角色：衡镜（kimi-code / k3.1-pro）
- 结果：角色任务 failed 时，组合根改调 `noteTaskFailure`；running 编组任务追加含角色任务 id 与失败原因的检查点并保持 running。completed、hold、显式 cancel/remove 路径不变。

## 裁决层级与代码事实

规格给出的 `src/core/mission/mission-machine.ts` 在当前工作区不存在；实际 core 出口是 `src/core/mission/machine.ts`，原文件第 1-21 行只再导出 `@stratix-rts/task-engine`。引擎相位词表与合法迁移位于 `packages/task-engine/src/mission-machine.ts:15-49`、`packages/task-engine/src/mission-machine.ts:190-246`：终态仅 done / cancelled，检查点由 `appendMissionCheckpoint` 追加且不改相位。

裁决放在 core/mission 的纯函数层，依据是 `src/core/mission/manager.ts:4` 与 `src/core/mission/manager.ts:11` 已明确“相位裁决全在 machine.ts，manager 不判相位合法性”。本单在 `src/core/mission/machine.ts:7-19` 新增 `noteMissionTaskFailure`：仅 running 放行，其余相位返回 `illegal-transition`；放行后复用 `appendMissionCheckpoint`，不新增相位、不改迁移表。

`src/core/mission/manager.ts:529-558` 的 `noteTaskFailure` 只负责找对象、调用纯裁决、写 store 与上报。非 running 返回 null，同时通过 `onRejection` 发出 `mission.note-task-failure / illegal-transition` 结构化事实并发 warn Notice；未知编组任务按 not-found 处理。成功记账保持静默，不发管理面 Notice。`packages/task-engine/` 无需改动。

## LRA 语义移植对照

规格给出的 `/home/hotjp/Work/long-run-agent/src/task_manager.py` 不存在；实际只读源码为 `/home/hotjp/Work/long-run-agent/lra/task_manager.py`。

- `MISSION-GOVERNANCE.md` §9.1（§9 第 1 条，第 92 行，“完成不是单一状态”）→ LRA `lra/task_manager.py:590-615` 将质量门失败原因写入 `ralph.issues` 并进入 optimizing → 本单 `noteTaskFailure(missionId, taskId, reason)` 将角色任务 id 与失败原因追加到编组任务检查点，角色任务自身仍为 failed，编组任务不进入终态。
- LRA `lra/task_manager.py:677-682` 允许 `optimizing → in_progress` 返修 → 本单保持编组任务 running，返修继续派发挂同一 mission_id 的角色任务；现有 `reopenMission` 与派单流程未改。
- `MISSION-GOVERNANCE.md` §9.3（§9 第 3 条，第 94 行，“不许为了省事放宽整个状态机”）→ `noteMissionTaskFailure` 只开放 running 相位的失败记账，awaiting_review / done / cancelled 等其余相位全部结构化拒绝；没有放宽 cancel、remove、settle、complete 的迁移规则。
- LRA 仅作只读语义参照；Stratix 代码没有导入、调用或运行时依赖 LRA。

## diff 映射

- `src/core/mission/machine.ts:7-19`：新增 `noteMissionTaskFailure` 纯裁决与失败检查点文案。
- `src/core/mission/manager.ts:204-212`、`src/core/mission/manager.ts:529-558`：新增 `MissionManager.noteTaskFailure` 程序化口，写入检查点并对拒绝进行结构化上报与 warn 提示。
- `src/app/main/main-entry.ts:2479-2489`：onMissionSettled 的 failed 分支由 `cancelMission` 改为 `noteTaskFailure(record.missionId, record.id, record.output)`；completed 仍调用 `settleMission`。
- `src/app/services/task-service.ts:146-149`、`src/app/services/task-service.ts:1713-1730`：端口语义注释同步为 failed → noteTaskFailure，hold 仍独立走 onMissionInfrastructureFailure。
- `src/app/services/task-service.ts:4324-4376`：分流注释与普通失败 Notice 同步新口径；workspace_unavailable / zero_change 的 hold 分支未改。
- `src/core/__tests__/mission-task-failure.test.ts:1-90`：新增失败记账、重复失败、显式撤单、全部六种非 running 相位拒绝用例。
- `src/app/__tests__/task-service.test.ts:316-323`、`src/app/__tests__/task-service.test.ts:691-713`：测试组合根接线与既有失败用例改为新语义。
- `src/app/__tests__/task-workspace-failure-hold.test.ts:124-130`、`src/app/__tests__/task-workspace-failure-hold.test.ts:173-192`：普通 worker 失败改为 running + 检查点，工作区创建失败仍走 hold 端口。
- `src/app/__tests__/zero-change-close.test.ts:133-140`：仅同步测试组合根接线，零改动 hold 断言不变。
- `src/app/__tests__/team-plan-execution.test.ts:151-157`：仅同步 TeamPlan 测试组合根接线。

## 测试清单与数字

新增 `src/core/__tests__/mission-task-failure.test.ts`，共 9 个用例：

1. running 失败记账：相位保持 running，检查点包含任务 id 与失败原因，无结构化拒绝、无管理面 Notice。
2. 同一 mission 两次失败：按顺序累积两条检查点，分别保留任务 id 与原因。
3. 失败后显式 cancel：running → cancelled，既有失败检查点保留。
4. draft / pending / confirmed / awaiting_review / done / cancelled 六个非 running 相位：均返回 null、不改写 missions、发出 `mission.note-task-failure / illegal-transition` 与 warn Notice，不抛异常。

改写的既有“failed ⇒ cancelled”用例共 2 个，均在名称或正文注明 mission_1796617843257_126：

- `src/app/__tests__/task-service.test.ts:691`：原“failed → 既有 cancel 转移（cancelled，中止语义）”改为 running + 任务 id / 超时原因检查点 + 关联 mission 的 Notice。
- `src/app/__tests__/task-workspace-failure-hold.test.ts:173`：原“普通 worker 失败仍照旧中止编组任务”改为 onMissionSettled → running + 失败检查点，同时断言 onMissionInfrastructureFailure 未被调用。

`src/core/__tests__/` 未搜到既有“角色任务 failed ⇒ 编组任务 cancelled”的断言，因此 core 侧采用新增用例，不存在改写的旧 core 用例。

最终验收结果：

```text
npm run typecheck
PASS（含 @stratix-rts/task-engine 构建与 tsc --noEmit）

npx jest src/core/__tests__ --silent
PASS：46 个测试套件，980 个用例，0 失败

npx jest src/app/__tests__/task-service.test.ts --silent
PASS：1 个测试套件，216 个用例，0 失败

git diff --check
PASS
```

补充回归（覆盖本次同步的测试组合根与 hold 边界）：

```text
npx jest src/app/__tests__/task-workspace-failure-hold.test.ts src/app/__tests__/zero-change-close.test.ts src/app/__tests__/team-plan-execution.test.ts --silent
PASS：3 个测试套件，28 个用例，0 失败
```

## MISSION-GOVERNANCE 建议行文

建议由父会话合并时在 `docs/MISSION-GOVERNANCE.md` §9.1（§9 第 1 条“完成不是单一状态”）之后插入以下一行：

> - **任务侧失败检查点（mission_1796617843257_126）**：挂 mission_id 的角色任务 failed 时，core/mission 仅在编组任务 running 时追加含任务 id 与失败原因的检查点并保持 running；非 running 结构化拒绝，显式撤单仍走 mission.cancel / mission.remove。

本工作区未修改 `docs/` 或 `/home/hotjp/Work/stratix-docs/docs/MISSION-GOVERNANCE.md`。

## 写范围自查

实际改动仅包含：

- `src/core/mission/machine.ts`
- `src/core/mission/manager.ts`
- `src/core/__tests__/mission-task-failure.test.ts`
- `src/app/main/main-entry.ts`
- `src/app/services/task-service.ts`
- `src/app/__tests__/task-service.test.ts`
- `src/app/__tests__/task-workspace-failure-hold.test.ts`
- `src/app/__tests__/zero-change-close.test.ts`
- `src/app/__tests__/team-plan-execution.test.ts`
- `reports/weak-model/mission-failed-checkpoint-20261213.md`

未修改 `packages/task-engine/`；未触碰任务合同列出的禁止路径；未写主检出或其他 worktree；未调用 MCP、未操作运行实例；未 push、未开 PR、未 merge。
