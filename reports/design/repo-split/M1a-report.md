# M1-a 交付报告：@stratix/contracts 契约包抽离

任务：task_1797551897906_20（repo-split M1-a）。只快照交付：未 commit、未改 package.json/lockfile、未 install。

```
PWD=/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797551897906_20/worktree
BRANCH=stratix/task_1797551897906_20
```

## 1. 交付物清单

### 1.1 packages/contracts（新增，拷贝语义副本）

| 文件 | 内容 | 来源 |
|---|---|---|
| `package.json` | `@stratix/contracts`，main/types→`dist/cjs`，exports cjs/esm 双口径；deps: mitt ^3.0.1 | 新写 |
| `tsconfig.json` / `tsconfig.esm.json` | CJS→`dist/cjs`、ESM→`dist/esm`，rootDir `./src` | 新写 |
| `tsconfig.test.json` | 测试口径；`lib` 含 `DOM`（与 root tsconfig 同口径——`AbortSignal`/`URL`/`TextDecoder` 需要） | 新写 |
| `jest.config.cjs` | moduleNameMapper→task-engine 源码；maxWorkers 2 | 新写 |
| `src/core/types.ts` | 2827 行整体拷贝（import 改 `@stratix-rts/task-engine`） | `src/core/types.ts` |
| `src/core/bus.ts` | 55 行整体拷贝 | `src/core/bus.ts` |
| `src/world-sync/protocol.ts` | 967 行整体拷贝（import 改 `'../core/types'`） | gateway world-sync/protocol.ts |
| `src/rest-dto/task-result.ts` | 类型面 + `evalOptimizeApprovalRejectionOf`（task-engine import 切换） | app/services/task-result.ts |
| `src/rest-dto/eval-optimize.ts` | 类型面 + 服务接口 + 有界常量 | app/services/eval-optimize-loop.ts |
| `src/rest-dto/worker-context.ts` | 261 行整体拷贝 | app/services/worker-context.ts |
| `src/rest-dto/team-plan.ts` | 常量 + 类型 + Store/Service 接口（task-engine imports 显式列出） | app/services/team-plan.ts |
| `src/rest-dto/session-history.ts` | 常量 + 错误类 + 纯函数子集 | app/services/session-history.ts |
| `src/index.ts` | barrel：core×2 + world-sync + rest-dto×5 | 新写 |
| `tests/contracts.test.ts` | 冒烟 9 断言（bus 往返/退订、协议常量、hello 帧编解码、常量逐值、类型可赋值） | 新写 |
| `dist/cjs` + `dist/esm` | 构建产物（gitignored） | `npm --prefix packages/contracts run build` RC=0 |

### 1.2 root 侧兼容 shim（旧 import 路径不变）

| 文件 | 改法 |
|---|---|
| `src/core/types.ts` | 2827→117 行：头部 + `import type` 块 + 全部 24 条显式 `export … from '@stratix-rts/task-engine'` 逐名保留 + `export * from '@stratix/contracts'`。显式导出优先于 `export *`，导出面与原文件逐名一致（零行为变化） |
| `src/core/bus.ts` | 整文件 `export * from '@stratix/contracts'`（运行时值 emit*/on* 与 dist 同一单例，node_modules 链接同源） |
| `src/stratix-gateway/api/websocket/world-sync/protocol.ts` | 整文件 `export * from '@stratix/contracts'`，gateway 消费点零改动 |

### 1.3 gateway 类型 import 切换（9 文件；运行时值一律留 app 路径）

| 文件 | 切到 contracts | 留 app（理由） |
|---|---|---|
| `api/routes/tasks.ts` | EvalOptimizeDriverDecision / EvalOptimizeLoopService / EvalOptimizeStartInput / TaskResultListFilter / TaskResultService / EvalOptimizeWorkerContext（类型） | `evalOptimizeApprovalRejectionOf`（值）、worker-context-resolver |
| `api/routes/team-plans.ts` | TeamPlanService（类型） | `TeamPlanError` / `TeamPlanExecutionError` 类与 `TeamPlanExecutionService` 接口（instanceof 运行时标识 / 接口依赖 app-only 类型） |
| `mcp/context.ts` | EvalOptimizeLoopReader / TaskResultService | — |
| `mcp/tools/eval.ts` | EvalOptimizeDriverDecision / EvalOptimizeLoopState | `evalOptimizeApprovalRejectionOf`（shape 判定，不依赖 instanceof，但保持 app 单一实现） |
| `mcp/tools/governance.ts` | EvalOptimizeLoopState / TaskResultEnvelope | — |
| `mcp/types.ts` | EvalOptimizeDriverDecision / EvalOptimizeLoopReader / EvalOptimizeLoopState / TaskResultService | — |
| `mcp/tools/task.ts` | TaskResultListPage / TaskWaitResult | — |
| `service/boot.ts` | EvalOptimizeDriverConfirmInput / EvalOptimizeLoopService / EvalOptimizeReconcileEntry | `createEvalOptimizeLoopService` / `createMemoryEvalOptimizeLoopStore` / `EvalOptimizeRepairableOutputError`（值/错误类） |
| `service/stratix-service.ts` | TaskResultEnvelope | — |

`src/app/**`、`src/hud/**`、`src/world/**`、`src/electron/**`、`packages/task-engine/**`：**零改动**（git status 仅列 shim / gateway / 新增包 / 报告 / 脚本 / jest.config.js）。

## 2. 范围偏离（3 处，均偏离原计划文字，理由如下）

1. **`team-plan-execution.ts` 不进 contracts**：其导出面里 `TeamPlanExecutionServiceOptions` 的字段类型 Pick 引用 MissionManager / TaskManager / TaskService / EvalOptimizeLoopService / WorldState 等 app-only 类型，拷入无法独立编译。契约面留 app；routes 只把 `TeamPlanService` 类型切走，`TeamPlanExecutionService` 保持 app import。
2. **session-history 只进纯子集**：`PortOptions` 引用 app 层 `ChatHistoryApi`，裁掉；进包的是常量 + `SessionHistoryError` + `sessionHistoryBackoffMs` + `httpBaseFromWorldSyncUrl`。
3. **接线方案：worktree 内影子 `node_modules`，未建 tsconfig wrapper**。原计划因 `worktree/node_modules` 是指向主检出的符号链接、目标是 btrfs 只读挂载而无法加 `@stratix/contracts` 链接。实际做法：删掉该符号链接（不动真实 node_modules），在 worktree 内建同名目录，721 顶层 + 44 scope 全部改为直连只读副本的符号链接（881 条链接），再加 `@stratix/contracts → ../../packages/contracts`。效果：四套既有 tsconfig **零改动**直接解析 `@stratix/contracts`，原计划的 `tsconfig.typecheck-contracts.json` wrapper 因不再需要而**未创建**。**交接给父任务**：正式接线 = root `package.json` 加 `"@stratix/contracts": "file:packages/contracts"` 后 `npm install`（届时 worktree 影子 node_modules 可整体删除）；dist 已预构建，file: 安装可直接复用。

## 3. 符号核对（129/129）

`scripts/design/contracts-symbol-check.mjs`：从 `git show origin/master:reports/design/repo-split/PLAN.md` 提取 129 个共享符号（```text 块），解析 `packages/contracts/dist/cjs/**/*.d.ts` 导出面，逐一断言。结果 **129/129 全覆盖**，产物 `reports/design/repo-split/M1a-symbol-coverage.json`（含逐符号清单）。

构成说明：129 中 83 个经 `src/core/types.ts` 的显式 re-export 从 `@stratix/contracts` 面向再导出（scripts 计入 `export type {…}` 声明），46 个为 contracts 本地声明；**team-plan-execution 相关符号（TeamPlanExecuteInput / TeamPlanExecution* 等）不在 129 清单内，按偏离①有意缓进 app**。

## 4. 验证记录（顺序单线程，maxWorkers≤2）

| 检查 | 结果 |
|---|---|
| `npm --prefix packages/contracts run build`（CJS+ESM） | RC=0 |
| `npm run typecheck`（root：build:task-engine + tsc --noEmit） | RC=0 |
| `npx tsc -p tsconfig.app.json --noEmit` | RC=0 |
| `npx tsc -p tsconfig.electron.json --noEmit` | RC=0 |
| `npx tsc -p packages/contracts/tsconfig.test.json --noEmit` | RC=0 |
| `npx jest --ci --maxWorkers=2 packages/contracts src/core` | **112 套 2122 条全过**（含 contracts 冒烟 9 断言） |
| 符号核对脚本 | 129/129 ✓ |
| 全量 `npx jest --ci --maxWorkers=2` | 见 §6 |

ESM 口径：`tsconfig.esm.json` 产出 `dist/esm`（package.json `{"type":"module"}`）；exports map `import`→esm / `require`/`types`→cjs。ESM 树与 CJS 树同源同代码，类型声明两份各自生成；node ESM 消费走 exports map，无需额外 wrapper。

## 5. 已知限制（如实）

- contracts jest 在包内跑时依赖 `packages/contracts/node_modules` 链接的 task-engine dist（mapper 已指向源码的不受影响）；root jest 跑 contracts/tests 走源码口径（root jest.config.js moduleNameMapper `'^@stratix/contracts$'` → `packages/contracts/src/index.ts`），不依赖 dist。
- 影子 node_modules 是 worktree 本地环境修复，gitignored、不入交付；父任务按 §2③ 正式接线后即可整体移除。

## 6. 全量 jest

（后台运行中，完成后补录结果）
