```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797083164388_6/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797083164388_6
```

# G2 补授权复验通道（R5）

- 任务：`task_1797083164388_6`
- 角色：衡镜
- 模型 / Harness：k3.1-pro / kimi-code（按任务合同自报）
- 基线：`origin/master = c263e54a`；开工 HEAD 同基线
- R4 资产：`git cherry-pick f4dfc830` 无冲突，生成提交 `c1de5f32`

## 方案与理由

采用合同方案 **a**：扩展既有 `stratix_task_steer`，以 `allowed_paths + reason` 作为与 `instruction` 互斥的补授权分路，不新增 `stratix_task_authorize_paths`。

理由：R4 已产出该分路及独立授权服务，且在 parity 后的 `task.ts` 上自动合并无冲突；继续采用可复用资产，不改工具数量、注册排序或 parity 的 approve / reject / result / list / wait / 相机工具。普通追加仍走 `TaskService.steerTask`；补授权走独立 `TaskPathAuthorizationService`，两种语义在执行层保持分离。

## 实现落点

- `packages/task-engine/src/delivery-gates.ts`：`supplementTaskAllowedPaths` 对新增路径归一、去重、增量合并；保留既有 allowed / forbidden / verification 合同。
- `src/stratix-gateway/mcp/tools/task.ts`：参数互斥与校验、副本及活跃 driver 守门、补授权端口映射；复验红仍如实返回 `g2.status=failed`。
- `src/stratix-gateway/service/task-path-authorization.ts`：接受 running、所属编组 awaiting_review、G2 写范围失败的 failed 交付；同步任务快照 / SQLite 与 worktree 登记处；在原 directory、原 baseCommit 上复跑全部 verificationCommands 和 G2；追加 `path-authorizations.jsonl` 审计。
- `src/stratix-gateway/mcp/context.ts`、`types.ts`：宿主端口透传。
- `src/stratix-gateway/index.ts`：公共与副驾 MCP host 接同一个授权服务实例。
- `docs/MISSION-LIFECYCLE.md` 等状态机文档只读未改。任务提到的 `docs/MISSION-GOVERNANCE.md` 与 `docs/UBIQUITOUS-LANGUAGE.md` 在该基线不存在。

门禁边界：清单外路径、forbiddenPaths 命中、验证失败、证据不完整仍 failed；复验不改任务相位，不重派任务，不新建 worktree，不删除原失败历史。

## 测试与核验

已执行的聚焦测试：

- `npx jest src/stratix-gateway/service/__tests__/task-path-authorization.test.ts --runInBand`：真实临时 git 仓库验证原违例增补后 G2 转 passed 且审计留痕、清单外违例仍 failed、running 无历史审计时 `g2=null`。
- `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts --runInBand --silent`：91/91；覆盖分路透传、互斥参数、缺端口与 host 组装。
- `npx jest --config packages/task-engine/jest.config.cjs packages/task-engine/tests/delivery-gates.test.ts --runInBand`：20/20；覆盖只增不删、重复归一、非法路径与 forbidden 优先。

最终门禁的实测命令与计数见下方“最终复跑”段。

### Jest 入口说明

根 `jest.config.js` 的 roots 只有 `src` 与 `tests`，不会拾取 `packages/task-engine/tests`；因此除父会话指定命令外，必须另跑 `packages/task-engine/jest.config.cjs`。不把根 Jest 的“未匹配包测试”误报为包测试通过。

### 本地包解析说明

首次 `npx tsc --noEmit` 报 `supplementTaskAllowedPaths` 未导出。核实为 worktree 的 `node_modules/@stratix-rts/task-engine` 软链指向主检出。先构建本检出 task-engine；`npm install --no-save --ignore-scripts --package-lock=false ./packages/task-engine` 在 reify 阶段 300 秒超时，随后仅在本 worktree 重建 node_modules 依赖入口链接，并把 `@stratix-rts/task-engine` 单独链接到本检出。未改主检出、依赖声明或 lockfile。

## 最终复跑

- `npx jest packages/task-engine/tests src/stratix-gateway/mcp --silent`：**38 suites / 805 tests 全绿**（含 registry 文档矩阵一致性）。
- `npx jest --config packages/task-engine/jest.config.cjs --silent --runInBand`：**7 suites / 103 tests 全绿**。
- `npx jest src/stratix-gateway/service/__tests__/task-path-authorization.test.ts --silent --runInBand`：**1 suite / 3 tests 全绿**，使用真实 git 与真实验证命令。
- `npx tsc --noEmit`：**0 error**；`readlink -f node_modules/@stratix-rts/task-engine` 确认为本任务 worktree 的 `packages/task-engine`。
- `git diff --check`：通过。

## 交付纪律

未 push、未开 PR、未 merge；所有源码、测试、文档和报告改动仅在本任务 worktree。
