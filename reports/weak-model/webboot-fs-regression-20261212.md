# web 客户端启动回归修复：顶层 Node 内建 import

- 日期：2026-12-12
- 任务：task_1797079732037_24
- 执行角色：绘岚
- 自报模型：Kimi（Moonshot AI；未获得更具体的模型版本标识）
- Harness：Kimi Code CLI，Linux / bash，独立 git worktree

## 开工自证

```text
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797079732037_24/worktree
stratix/task_1797079732037_24
```

初始 `git status --short` 无输出。未修改主检出、其他任务工作区、`src/stratix-gateway/`、`src/world/`、`src/hud/`、`packages/`、`vite.config.ts` 或其他禁写路径。

## 回归复核

`git show acefddd0` 确认该提交在 `src/app/services/cli-transport/pid-namespace-command.ts:38-39` 增加了顶层 `fs` 与 `path` import。

修复前运行：

```bash
WEBBOOT_CHROMIUM=/usr/bin/chromium node reports/webboot-browser-probe.mjs
```

vite 端口 7749，Chromium 打开 `http://127.0.0.1:7749/?stratix-remote=1`，结果：

```json
{
  "url": "http://127.0.0.1:7749/?stratix-remote=1",
  "overflowVisible": false,
  "pageErrors": [
    "Error: Module \"fs\" has been externalized for browser compatibility. Cannot access \"fs.readFileSync\" in client code. ... at http://127.0.0.1:7749/src/app/services/cli-transport/pid-namespace-command.ts:2:112"
  ]
}
```

等待满 30 秒后 `[data-role="overflow"]` 仍未出现，与合同所述白屏回归一致。

## 客户端完整静态引用链

一次性只读探针：`reports/webboot-import-graph-probe.mjs`。它从 `src/app/main/main-entry.ts` 出发，追踪运行时静态 `import` / `export ... from`，忽略会被擦除的 `import type` 和动态 `import()`；注释剥离保留原始行列。修复前共到达 344 个本地模块，发现 25 个 Node 内建运行时导入。

所有 25 个导入都以这条主干为入口：

```text
src/app/main/main-entry.ts:391
  -> src/app/services/task-service.ts:293
  -> src/app/services/delivery-gate-service.ts
```

完整分支如下（每行末尾是该模块自身的内建导入位置）：

```text
main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts
  delivery-gate-service.ts:34 child_process
  delivery-gate-service.ts:35 fs
  delivery-gate-service.ts:36 path

main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts:64
  -> cli-transport/node-process.ts
  node-process.ts:23 child_process
  node-process.ts:24 os

main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts:65
  -> cli-transport/pid-namespace-command.ts
  pid-namespace-command.ts:38 fs
  pid-namespace-command.ts:39 path

main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts:72
  -> review-service.ts
  review-service.ts:27 fs

main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts:72
  -> review-service.ts:60 -> dispatch-policy-service.ts
  dispatch-policy-service.ts:18 crypto
  dispatch-policy-service.ts:19 fs
  dispatch-policy-service.ts:20 path

main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts:72
  -> review-service.ts:62 -> persistence/capability-store.ts
  capability-store.ts:19 crypto
  capability-store.ts:20 fs
  capability-store.ts:21 path

main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts:73
  -> runtime-paths.ts
  runtime-paths.ts:1 fs
  runtime-paths.ts:2 os
  runtime-paths.ts:3 path

main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts:74
  -> task-workspace-lifecycle-node.ts
  task-workspace-lifecycle-node.ts:8 child_process
  task-workspace-lifecycle-node.ts:9 fs
  task-workspace-lifecycle-node.ts:10 path

main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts:74
  -> task-workspace-lifecycle-node.ts:16 -> task-delivery-node.ts
  task-delivery-node.ts:1 child_process
  task-delivery-node.ts:2 fs
  task-delivery-node.ts:3 path

main-entry.ts:391 -> task-service.ts:293 -> delivery-gate-service.ts:75
  -> workspace-lifecycle-ledger-node.ts
  workspace-lifecycle-ledger-node.ts:24 fs
  workspace-lifecycle-ledger-node.ts:25 path
```

### 对合同所列 dispatch-pump / OpenClaw 片段的核对

当前 HEAD 的正式客户端入口静态图中，`dispatch-pump-service.ts`、`wake-adapter.ts`、`cli-transport/adapters/openclaw.ts` 均不可达；仓内对 `dispatch-pump-service` 的生产导入来自服务端 `src/stratix-gateway/service/stratix-service.ts:83-86`，不是 `main-entry.ts`。合同给出的片段实际是这条服务端链：

```text
src/stratix-gateway/service/stratix-service.ts:83-86
  -> src/app/services/dispatch-pump-service.ts
     :24 crypto / :25 fs / :26 path
     :71 -> src/app/services/wake-adapter.ts
            :37 fs/promises / :38 path
            :54 -> cli-transport/adapters/openclaw.ts
                   :74 crypto / :75 fs/promises
            :56-61 -> cli-transport/pid-namespace-command.ts
```

因此本单没有改写调度泵、唤醒适配器或 OpenClaw；最小且完整的客户端切口在它们之外的 `task-service.ts:293`。

## 切口与行为保持

修改 `src/app/services/task-service.ts`：

1. 删除顶层 `import { runDeliveryGatePipeline } from './delivery-gate-service'`。
2. 在 `completePullTask` 已成功、既有 fire-and-forget 交付门禁触发点改为 `import('./delivery-gate-service').then(...)`。

选择理由：

- 一个调用点切断上述全部 25 个客户端可达内建导入；不需要移动或改写 bwrap 构造器。
- 交付门禁本来就只在服务端显式交付后运行，且原本就是 fire-and-forget Promise 链。
- 门禁输入（`finished` / `manager` / `persistTask` / `logger` / `pullNow`）、goal 回调与错误日志保持原样。
- `pid-namespace-command.ts`、CLI 传输、进程工厂、bwrap argv、PID namespace 与沙箱语义均未修改。
- 没有向 vite 增加 stub / alias；动态模块只会在真实交付路径加载。

修复后同一 import 探针输出：

```text
entry=src/app/main/main-entry.ts
reachableLocalModules=311
runtimeBuiltinImports=0
```

## 防回归门禁

新增 `src/app/main/__tests__/client-import-graph.test.ts`（Jest node 环境）：

- 从正式客户端入口遍历本地静态 import / re-export 图；支持相对路径、`@/`、`@stratix-core/` 与 `@stratix-rts/task-engine`。
- 使用 Node 自带 `builtinModules` 同时覆盖裸名与 `node:*`，因此包括 `fs`、`fs/promises`、`crypto`、`child_process`、`path`、`os` 等全部内建模块。
- 只禁止运行时导入；`import type` 与动态 `import()` 不进入运行时静态图。
- 先断言确实到达 `task-service.ts`，避免入口/解析失效造成“空图假绿”。
- 失败时打印内建导入的 `file:line` 和完整入口链。

正常代码初跑：

```text
PASS src/app/main/__tests__/client-import-graph.test.ts
Test Suites: 1 passed, 1 total
Tests:       1 passed, 1 total
```

故意在客户端可达的 `src/app/services/dispatch-cwd.ts:33` 加回 `import { readFileSync } from 'fs'` 后：

```text
FAIL src/app/main/__tests__/client-import-graph.test.ts
  ● client entry static import graph has no runtime Node builtin imports
    + "src/app/services/dispatch-cwd.ts:33 imports fs
    + src/app/main/main-entry.ts -> src/app/services/chat-service.ts -> src/app/services/dispatch-cwd.ts"
Test Suites: 1 failed, 1 total
Tests:       1 failed, 1 total
```

随后立即还原该临时改动；`git diff -- src/app/services/dispatch-cwd.ts` 为空。最终门禁复跑再次 `1 passed`。

## 验证结果

### 通过

- `npm run typecheck`：退出码 0。
- `npx jest --runInBand --silent src/app/main/__tests__/client-import-graph.test.ts`：退出码 0。
- `git diff --check`：退出码 0。
- 全量 Jest 中 `task-service.test.ts`、`delivery-gate-sandbox.test.ts`、`delivery-gate-default-table.test.ts` 等服务端相关套件通过。
- 修复后真实浏览器探针：

```json
{
  "url": "http://127.0.0.1:7749/?stratix-remote=1",
  "overflowVisible": true,
  "pageErrors": []
}
```

探针命令在同一前台进程内启动并回收 vite 与 Chromium，没有占用 7723 / 7724 / 7731 / 7733。

### 全量 Jest 未全绿（如实保留）

`npx jest --silent` 退出码 1：

```text
Test Suites: 2 failed, 1 skipped, 651 passed, 653 of 654 total
Tests:       2 failed, 19 skipped, 11021 passed, 11042 total
Snapshots:   1 passed, 1 total
Time:        154.39 s
```

失败项：

1. `tests/stratix-agent/runtime/SessionRuntime.test.ts:872`：期望 duration `>= 10`，实际 `9`；单独复跑该套件已通过，是计时敏感用例。
2. `src/app/__tests__/delivery-gate-service.test.ts:563`：真实 spawn 的“超时杀整棵树”用例在约 2 秒轮询后仍得到 `process.kill(grandPid, 0) === true`；单独复跑仍失败。

第二项直接 import 并测试 `delivery-gate-service.ts` / `node-process.ts`，不经过本单修改的 `task-service.ts` 调用点；上述被测文件与测试文件在本单均无差异。本单按“不修无关失败”的边界没有改它。其具体进程状态成因仍需独立排查，不把它冒充本单回归，也不宣称全量验收已经通过。

## 交付文件

- `src/app/services/task-service.ts`
- `src/app/main/__tests__/client-import-graph.test.ts`
- `reports/webboot-import-graph-probe.mjs`
- `reports/webboot-browser-probe.mjs`
- `reports/weak-model/webboot-fs-regression-20261212.md`
