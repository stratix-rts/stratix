# task_197 · worker / verification 执行环境隔离

## 执行身份与结论

- worker：`kimi` CLI；弱模型：`glm-5.3-flash`。
- worktree：`autopilot/task-197-execution-env`；未 push、未开 PR、未 merge。
- 一次通过率：**待父会话全量 Jest 与真机复核**。本 worker 首轮相关 Jest、三项类型检查、build、真实 production smoke 均通过。
- 返修轮数：0（父复核前；本 worker 自查仅修正 import 顺序）。
- repo/G2 越界次数：0；观测到的任务外副作用次数：0；人工介入：0。

## 实现

- 新增 `src/app/services/task-execution-environment.ts` 作为共享纯策略。对最终合并环境清除 `STRATIX_DATA_DIR`、`DATA_DIR`、`STRATIX_LOG_DIR`、`PORT`、`WS_PORT`、`STRATIX_CLI_ENV`；有任务路径时仅写入任务专属 data/log，不设置端口。PATH、HOME、凭据和既有代理值保留。
- `task-service.ts` 首轮和审批续段都传同一租约的 `executionEnvironment`；无 worktree 的任务也启用危险变量清除，但不伪造任务 dataDir。
- `task-workspace-lifecycle-node.ts` 在 `<dataDir>/task-workspaces/<taskId>/execution/{data,logs}` 创建目录，位于 worktree 外；worker 与 G2 共用同一路径对象。
- `cli-transport/runtime.ts` 在 adapter `prepare`、调用方 env 与 `STRATIX_CLI_ENV` 合并后执行净化；`node-process.ts` 对宿主 env 的最终合并结果再执行同一策略，防止宿主值或 adapter 反注入。
- `task-delivery-node.ts` 对每条 verification 的 `exec` 显式传净化后的完整 env。G1/G2 状态机、验证逐条执行、写范围审计与恢复语义未改。
- `scripts/smoke-production.mjs` 未修改，保留 task_188 已合并的显式覆盖。本单未修改 Python 验证合同，也未以 gitignore 替代写范围审计。

## 真实验收

| 命令 | 结果 |
| --- | --- |
| `npx jest src/app/__tests__/task-execution-environment.test.ts src/app/__tests__/cli-transport-spawn-env.test.ts src/app/__tests__/cli-transport.test.ts src/app/__tests__/task-service.test.ts src/app/__tests__/task-workspace-lifecycle.test.ts src/app/__tests__/task-result-envelope.test.ts --runInBand --silent` | 6 suites、129 tests 全通过 |
| `npm run typecheck` | 通过 |
| `npm run typecheck:app` | 通过 |
| `npm run typecheck:tests` | 通过 |
| `npm run build` | 通过；仅有既有的大 chunk 警告 |
| 带全部危险宿主变量及 `STRATIX_CLI_ENV` 反注入样本的 `npm run smoke:production` | 通过；独立端口 34141/34142；health=ok |

新增回归不是只检查 mock：真实 worker 子进程与三条真实 G2 verification 都向 env 指向目录中的 `sentinel.txt` 追加内容。宿主 shared data、legacy data、log 三个目录均预置不同 sentinel；测试断言其内容、mtime 和目录条目不变，同时断言子进程读取并写入任务专属路径。真实 production smoke 另行对比宿主 sentinel 的 SHA-256、纳秒 mtime 和目录条目，均不变。

未运行全量 Jest，按派单留给父会话执行；本报告不作全量通过声明。

## 边界

本单实现的是任务进程环境隔离，不是系统级文件系统 sandbox。子进程若使用代码中写死的其他绝对路径，仍可在操作系统权限允许处写入；本单保证的是上述宿主配置不会经宿主 env、CLI JSON 或 adapter prepare 泄漏/反注入，并用真实写入回归证明该边界。`PORT`/`WS_PORT` 不继承也不自动另设，由需要的调用方在非任务边界或后续具备冲突证明的机制中显式管理。
