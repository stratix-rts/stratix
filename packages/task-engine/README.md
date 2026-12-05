# @stratix/task-engine

Stratix 任务域的纯 TypeScript 包。包含 task/mission 状态机、mission brief 与依赖判定、副本隔离、优先级/WIP 就绪队列、G1 写范围合同归一、G2 纯写范围审计，以及 Agent 结果信封和既有测试计数解析。

## 独立命令

在仓库根目录执行 `npm install` 后，可直接在本目录运行：

```bash
npm test
npm run typecheck
npm run build
```

测试全部从 `@stratix/task-engine` public entry 导入；Jest 映射到本包源码，因此不需要预先存在 `dist`。`npm run build` 同时产出 `dist/cjs`（Node/backend）与 `dist/esm`（Vite/frontend），声明文件在两处生成。根构建与类型检查脚本会显式先构建本包，根 Jest 同样映射到源码。

## 边界

- 无第三方运行时依赖，无 Electron、HUD、Phaser、DOM、SQLite、HTTP/MCP、CLI transport 或文件 IO。
- 不 import Stratix `src/` 其他层；manager/store/Notice 与所有 IO 仍留在原层。
- 原 core/app 路径只是兼容出口，实际调用与本包 public entry 是同一实现。
- `TaskResultEnvelope<TEvaluation>` 将自循环评估投影留作泛型，避免结果契约反向依赖 app 的评估服务；Stratix app 用既有 `TaskResultEvaluation` 实例化它。

## 与 LRA 的语义对应

只移植源码语义，不在运行时调用或依赖 LRA 进程/CLI：

- task/mission 终态拒绝所有后续动作；完成不是 worker 自称，app 必须先取得真实验证与写范围证据，再推进既有完成动作。
- `isDependencyStatusSatisfied` 集中归一 `completed/success/finalized/done`，并保留 Stratix 既有 `cancelled` 解锁下游语义；`failed`、`skipped` 与在制状态不满足依赖。没有给 Stratix 增加或放宽状态。
- 缺失依赖按历史裁剪口径视为已满足，自依赖永不满足；依赖索引只收当前副本，缺省归属按 `wsp_sandbox` 归一。
- G1 要求非空 allowedPaths 与 verificationCommands，并拒绝绝对路径、反斜杠、空段、`.`、`..` 和 `.git`；G2 先判 forbidden，再判 allowed，越界集合稳定去重排序。
- LRA 的模板版本与 `required_for_completion` 对应这里的显式 brief、合同与验证硬门；本包不新增模板渲染器。
- LRA 的 session_id、孤儿锁和父子锁继承留待后续锁任务；本包不提前实现锁系统或自造任务流程。
