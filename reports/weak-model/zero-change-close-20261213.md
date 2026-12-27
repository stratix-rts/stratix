# 零改动 completed 不关单：交付物非空前提

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797107544910_29/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797107544910_29
```

## 判定点与接线

- `src/app/services/task-service.ts:4253`：在 `completeTaskAndSettle` 之前复用既有 G2 `review.audit.changes`。仅当任务带 `missionId` 且合并 diff 为空时改走既有 `failTaskWithRescue`；失败信封以 `零改动交付：` 开头，写明原因、`reports/` 报告与至少一个非空提交的补救，以及重派指引。没有 `missionId` 时不进入该分支。
- 判据不是提交数：`changes` 来自既有 G2 对基线到当前工作区的合并差异采集（`src/app/services/task-delivery-node.ts:153-167`，本单未改）。因此无提交、纯空提交都拦；空提交与非空提交混合时按实际 diff 放行。
- `packages/task-engine/src/result.ts:125-126,145`：新增 `zero_change` 与 `零改动交付` 常量并接入既有失败文案前缀表；结构化结果读口据此投影 `failureCode`。
- `packages/task-engine/src/mission-machine.ts:112-127`：`zero_change` 进入既有 hold 名单，不新增相位词。任务落 `failed`，编组任务保持原相位，不走 `failed → cancelled`，也不进入待复核或 done。
- `src/stratix-gateway/service/mission-report.ts:224-238,274-282`：gateway 终态回报沿用同一 hold 裁决；检查点、Notice 和日志按零改动写明原因及补救。`src/stratix-gateway/service/stratix-service.ts` 的装配注释同步该口径。
- MCP：`zero_change` 是任务结果信封里的失败分类码，不是一次 MCP 工具调用失败的 `McpErrorCode`，所以不向 `MCP_ERROR_CATALOG` 新增工具错误码。现有 `stratix_task_result` 读口已统一暴露 `status/failureCode`；`src/app/__tests__/task-result-envelope.test.ts:236` 钉住 `zero_change` 可见。按本单写范围未改 `mcp/tools` 或 forbidden 的 `docs/MCP-SPEC.md`。

## 用例钉住的实现点

- `src/app/__tests__/zero-change-close.test.ts:172-196`：挂单 + 无提交 / 纯空提交 ⇒ `failed/zero_change`、失败补救文案、编组保持 `running`、走 hold 留痕且工作区按失败收尾。
- `src/app/__tests__/zero-change-close.test.ts:198-212`：挂单 + 非空合并 diff ⇒ `completed`，编组照常 `awaiting_review`，防回归。
- `src/app/__tests__/zero-change-close.test.ts:214-228`：不挂单 + 零改动 ⇒ 照旧 `completed`，不进 mission hold。
- `src/app/__tests__/zero-change-close.test.ts:230-245`：空提交与非空提交混合 ⇒ 按合并 diff 判定并照常完成。
- `src/stratix-gateway/service/__tests__/mission-report-workspace-failure.test.ts:37-55`：gateway 收到零改动失败信封后保持 `running`，检查点和 Notice 可见。
- `packages/task-engine/tests/result.test.ts:110-116`、`packages/task-engine/tests/mission-machine.test.ts:184-186`：前缀映射与 hold 名单；既有其他失败码仍 `abort`。

## 现状偏差

合同点名的工作区中不存在 `docs/UBIQUITOUS-LANGUAGE.md` 与 `docs/MISSION-GOVERNANCE.md`，无法核对 §9/§10。以现状源码为准：正常 `completed` 回报已经把编组任务推到 `awaiting_review`，并非事故快照中的直接 `done`（`src/stratix-gateway/service/mission-report.ts:343-365`）。本单拦的是进入待复核之前的交付物非空前提；零改动时编组保持 `running`。通道语义未改。

## 验收

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npm run typecheck` | 0 | 通过 |
| `npx jest src/app/__tests__ --silent` | 0 | 213 suites / 2895 tests 全过 |
| `npx jest src/stratix-gateway/service/__tests__/mission-report.test.ts src/stratix-gateway/service/__tests__/mission-report-workspace-failure.test.ts src/stratix-gateway/mcp/__tests__/task.test.ts packages/task-engine/tests/result.test.ts packages/task-engine/tests/mission-machine.test.ts --silent` | 0 | 5 suites / 144 tests 全过 |
| `npx jest src/app/__tests__/zero-change-close.test.ts packages/task-engine/tests/result.test.ts packages/task-engine/tests/mission-machine.test.ts src/stratix-gateway/service/__tests__/mission-report-workspace-failure.test.ts --silent` | 0 | 4 suites / 41 tests 全过 |
| `npx jest --silent` | 0 | 691 passed + 1 skipped suites；11387 passed + 19 skipped tests；1 snapshot 通过 |
| `git diff --check` | 0 | 干净；状态只含合同允许目录内的改动 |

类型检查首次退出码为 2，原因是本工作区 `node_modules/@stratix-rts/task-engine` 指向另一任务工作区，新增包常量不在那份运行时声明中。未修改其他工作区；最终实现不扩大 app/gateway 的包导入面，复跑标准 `npm run typecheck` 为 0。

未 push、未开 PR、未 merge、未写主检出。真机复验由父会话执行。
