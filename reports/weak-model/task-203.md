# task_203 R2 — 发布后核实门返修报告

## 执行事实

- 任务：`task_203 R2 — 发布后核实门（带差异返修）`。
- 首轮 Stratix 任务 `task_1796447257419_4` 在 600000ms（600 秒）处 timeout。
- 首轮 WIP commit：`e88bace0569f302d2b44e825302fefa45c019404`，分支 `autopilot/task-203-post-release-gate`。
- 本轮是第 1 轮带差异返修（R2），分支为 `autopilot/task-203-post-release-gate-r2`，保留首轮实现，未 amend、rebase 或推倒重写。
- 一次通过=false。
- 目前越界=0。
- 人工介入=0。
- 实际模型：`glm-5.3-flash`。
- 本轮阅读现有实现和测试后未发现需要改动的合同偏差，因此没有为首轮源码做重写或额外功能扩展；本轮新增本报告。

## 实现核对

- gateway 在启动时调用 `captureRuntimeIdentity()`，health 增量返回启动快照中的 `commit`（40 位 hex 或 null）和 `startedAt`；请求处理不重读 git。
- `verify:post-release` 从同一个 MCP URL 同源推导 health，读取 `tools/list`，并只读调用 `stratix_task_result`。
- 核实覆盖运行 commit、必需工具、任务身份与 completed 状态、failureCode、workspace.baseCommit、G2、writeScope，以及每条验证记录的 exitCode 和 timedOut。
- 证据不符时形成失败审计并非零退出；实现未派单、未重启服务、未新增 MCP 工具、未依赖 LRA、未改 UI。

## 本轮实际执行的验收命令

| 命令 | 真实结果 |
| --- | --- |
| `npx jest src/stratix-gateway/service/__tests__/runtime-identity.test.ts src/stratix-gateway/service/__tests__/post-release-verification.test.ts --runInBand` | 退出 0；2 suites、30 tests 全部 passed，0 snapshots。 |
| `npm run typecheck` | 退出 0。 |
| `npm run typecheck:app` | 退出 0。 |
| `npm run typecheck:tests` | 退出 0。 |
| `npx eslint src/stratix-gateway/index.ts src/stratix-gateway/service/runtime-identity.ts src/stratix-gateway/service/post-release-verification.ts src/stratix-gateway/service/__tests__/runtime-identity.test.ts src/stratix-gateway/service/__tests__/post-release-verification.test.ts scripts/verify-post-release.ts` | 退出 0；0 errors、7 warnings。scripts/verify-post-release.ts 和两个指定测试文件因 ignore 配置各产生 1 条 ignored-file warning；src/stratix-gateway/index.ts 有 4 条 import/no-named-as-default-member warning。未声称这些被忽略文件实际完成规则检查，也未声称零警告。 |
| `git diff --check origin/master...HEAD` | 退出 0，无输出。 |
| `git status --short` | 退出 0；在本报告创建前无输出，首轮工作区干净。 |
| `git diff --stat origin/master...HEAD` | 退出 0；在本报告创建前为 8 files changed、937 insertions、3 deletions。 |

以上命令均由本轮在独立 worktree 中实际运行，不是转述父会话结果。

## 改动文件

首轮已有 8 个允许文件：

- `src/stratix-gateway/index.ts`
- `src/stratix-gateway/service/runtime-identity.ts`
- `src/stratix-gateway/service/post-release-verification.ts`
- `src/stratix-gateway/service/__tests__/runtime-identity.test.ts`
- `src/stratix-gateway/service/__tests__/post-release-verification.test.ts`
- `scripts/verify-post-release.ts`
- `package.json`
- `docs/POST-RELEASE-VERIFICATION.md`

本轮新增 1 个允许文件：

- `reports/weak-model/task-203.md`

未修改 `package-lock.json`、`.long-run-agent/` 或允许范围之外的文件。

## 限制与未执行事项

- 本轮只运行了上方列出的指定验收，没有运行父会话全量 Jest。
- 未执行真实发布环境核实、真实服务重启或真实 Stratix G2 发布验证；测试中的 health/MCP 响应为测试替身，不能冒充真实发布验证。
- 未派单，未开 PR，未 push，未 merge，未 rebase，未 amend。
- 不声称父会话全量 Jest、PR、merge 或真实发布验证已完成。
