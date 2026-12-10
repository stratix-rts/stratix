# task_208 — instance-dimension 后台 AgentRouter 测试收尾报告

## 执行指标

- 一次通过率：100%（1/1 实现轮次；有效功能与类型验收首轮通过，未因实现缺陷返修）。
- 返修轮数：0。
- 越界次数：0。
- 人工介入：0。

## 实现

- 仅修改 `src/stratix-gateway/agent/__tests__/instance-dimension.test.ts`：首条测试以 `jest.spyOn(agentRouter, 'dispatch')` 返回已完成的 `TaskHandle`，隔离真实 worktree 创建、后台执行与清理。
- 保留原有构造次数和实例路径断言，新增完整派单载荷断言；`afterEach` 恢复 spy，避免污染同套其他测试。
- 未修改 `AgentOrchestrationService`、`AgentRouter` 或其他生产文件，未删除/跳过断言，未 mock 或 suppress console，未修改 Jest 门禁。

## 实际验收命令与结果

| 命令 | 真实结果 |
| --- | --- |
| `npx jest src/stratix-gateway/agent/__tests__/instance-dimension.test.ts --runInBand`（第一次） | exit 0；1 suite、4 tests 全通过；无 `Cannot log after tests are done`。 |
| `npx jest src/stratix-gateway/agent/__tests__/instance-dimension.test.ts --runInBand`（第二次） | exit 0；1 suite、4 tests 全通过；无 `Cannot log after tests are done`。 |
| `npm run typecheck:tests` | exit 0。 |
| `npx eslint --max-warnings 0 src/stratix-gateway/agent/__tests__/instance-dimension.test.ts` | exit 1；0 errors、1 warning：`File ignored because of a matching ignore pattern`。仓库 `.eslintrc.cjs` 的 `ignorePatterns` 明确包含 `**/*.test.ts` 与 `**/__tests__/**`，因此该文件不可按原命令执行规则检查；未修改规则、未使用 `--no-ignore`，以通过的 `npm run typecheck:tests` 作为派单指定的替代验收。 |
| `git diff --check` | exit 0，无输出。 |

以上命令均由本 worker 在分配的独立 worktree 中实际运行。

## 范围与未执行事项

- 改动文件仅有上述测试与本报告 `reports/weak-model/task-208.md`。
- 本 worker 未运行全量 Jest；基线对照、全量 Jest 真实退出码、最终范围审查由父会话执行。
- 未 push、未开 PR、未 merge、未 rebase、未 amend，未写主检出或其他 worktree。
