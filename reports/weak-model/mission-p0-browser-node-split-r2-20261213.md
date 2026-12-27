# P0 回归修复 R2：验收命令修正与 R1 实质复验

任务：`task_1797140282382_7`  
执行：衡镜（kimi-code / k3.1-pro）  
基线：R1 分支 `stratix/task_1797138640363_4`，HEAD `7f1fe3b4`  
前序报告：[`mission-p0-browser-node-split-20261213.md`](./mission-p0-browser-node-split-20261213.md)

## 开工事实

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797140282382_7/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797140282382_7
```

R2 开工时工作区干净，HEAD 与 R1 报告的 `7f1fe3b4` 一致。仓内真实浏览器入口仍为 `index.html:108` 指向的 `src/app/main/main-entry.ts`；任务合同列出的 `src/hud/main-entry.ts` 不存在，未创建该文件。

## R2 结论

R1 的实质修复成立，本轮没有追加源码改动。复验结果：typecheck 通过；全量 Jest 708 个套件、11618 项测试通过，其中守门测试真实执行 Vite 构建；独立完整 Vite 构建通过；五文件 targeted externalized 警告为零；`git diff --check` 通过。

R1 的交付失败仅由验收命令中的日志重定向被交付执行器截断引起。R2 使用不依赖重定向的合同命令，直接观察到 `GATE_CLEAN`，不是沿用 R1 结果或伪造输出。

## 等价隔离论证

### 浏览器入口在共享类型端口处切断

实际链路及断点如下：

```text
index.html:108
  → src/app/main/main-entry.ts:398（静态导入 task-service）
  → src/app/services/task-service.ts:298-302（仅以 import type 导入 delivery-gate）
  → src/app/services/delivery-gate.ts:6-34（仅类型端口，无 Node 内置模块）
```

`import type` 在编译后不产生运行时导入。Node 实现只由 `runNodeDeliveryGate` 在 `src/app/services/task-service.ts:2519-2524` 通过变量 `nodeModule` 动态导入，并标注 `@vite-ignore`；Vite 因而不能把它作为静态字面量纳入浏览器模块图。调用点 `src/app/services/task-service.ts:3572-3584` 仍执行同一交付门禁语义，也可由 `TaskServiceDeps.deliveryGate` 注入（`src/app/services/task-service.ts:1785-1786`）。

共享端口 `src/app/services/delivery-gate.ts:1-34` 只导出 `DeliveryGateOutcome`、`GateGitRunner`、`DeliveryGatePipelineInput`、`DeliveryGateRunner` 等类型；其实现依赖仍完整保留在 `src/app/services/delivery-gate-service.ts:64-80`。这不是 browser stub、alias 或空实现替换，而是浏览器可见合同与 Node 实现的隔离。

另一个静态引用门禁实现的模块是 `src/app/services/review-service.ts:59`，但 `review-service` 的生产加载方是 Node 网关 `src/stratix-gateway/index.ts:54`，其余加载方是测试；浏览器组合根没有导入它。因此该引用不构成从 `index.html` 到门禁实现的静态可达路径。

### 其余四个 Node 文件为何不可达

这四个文件未另抽共享端口，因为它们本来就只应留在 Node 侧；切断浏览器到 `delivery-gate-service` 的入口后，它们的全部生产调用方均在 Node 实现侧或网关侧，没有浏览器入口链：

- `src/app/services/workspace-lifecycle-ledger-node.ts`：`fs/path` 实现在 `24-25` 行。生产调用方只有 Node 门禁 `src/app/services/delivery-gate-service.ts:80` 与 Node 工作区生命周期 `src/app/services/task-workspace-lifecycle-node.ts:30`；后者由 Node 网关及 Node 服务使用。浏览器 `task-service` 导入的是不含 Node IO 的共享生命周期模块，而不是 `task-workspace-lifecycle-node`。
- `src/app/services/cli-transport/pid-namespace-command.ts`：`fs/path` 实现在 `38-39` 行。其生产引用来自 Node 门禁、Node 进程实现、Node CLI runtime、唤醒适配器和沙箱白名单；浏览器入口没有导入这些实现模块，`task-service` 只导入浏览器可共享的 `cli-transport/transport` 与限流模块（`src/app/services/task-service.ts:284-297`）。
- `src/app/services/runtime-paths.ts`：`fs/os/path` 实现在 `1-3` 行。浏览器侧的门禁路径引用已在断点之后，其他生产引用属于 Electron、网关或 Node CLI，不由 `main-entry` 静态导入。
- `src/app/services/cli-transport/node-process.ts`：`child_process/os` 实现在 `23-24` 行，并在 `29-30` 行连接 PID namespace 与沙箱实现。其生产调用方是 Node 门禁、Node `cli-transport/index` 和网关；浏览器组合根未导入 `cli-transport` 聚合实现或本文件。

以上结论同时有真实构建证据：R2 独立构建只转换 358 个模块并成功结束，五文件 targeted externalized 警告为零；全量 Jest 中的 `browser-node-build-gate.test.ts` 也再次真实构建并通过。若任一分层点仍可静态到达，Vite 会在该浏览器图中暴露相应 Node externalized 警告或直接构建失败，本轮两项证据均未出现。

## 构建守门复核

`src/app/__tests__/browser-node-build-gate.test.ts:27-36` 的测试并非源码字符串断言：它先运行 `npm run build:task-engine`，再真实运行 `npx vite build`，以 `browser-node-build-gate.test.ts:31-34` 的正则收集五文件警告并要求数组为空，同时在 `35` 行断言构建成功标记。子进程非零退出会在 `19-23` 行转为带 stdout/stderr 的测试失败。本轮全量 Jest 中该测试单独耗时 7.411 秒并通过。

## 验证输出（worktree 亲跑）

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797140282382_7/worktree/packages/task-engine/dist/build-manifest.json fingerprint=02cd8cf05d775171bc3adb27f194b60cf055ff92dfa247c84a5758a47b92ded5 files=9
```

退出码 0。

### 2. `npx jest --silent`

以下为该命令原始输出中的守门测试记录与最终汇总（中间逐项 PASS 日志从略，未改写数字）：

```text
PASS src/app/__tests__/browser-node-build-gate.test.ts (7.411 s)
  browser Node-module build gate
    ✓ vite build succeeds without externalizing the five regression files (7297 ms)

Test Suites: 1 skipped, 708 passed, 708 of 709 total
Tests:       19 skipped, 11618 passed, 11637 total
Snapshots:   1 passed, 1 total
Time:        167.661 s
```

退出码 0，0 失败。跳过项为既有条件跳过，无新增跳过。

### 3. 独立完整 `npx vite build`

```text
vite v7.3.8 building client environment for production...
transforming...
✓ 358 modules transformed.
rendering chunks...
computing gzip size...
dist/frontend/sfx/dispatch.mp3                        1.83 kB
dist/frontend/index.html                              4.49 kB │ gzip:   2.28 kB
dist/frontend/sfx/select.mp3                          8.14 kB
dist/frontend/sfx/complete.mp3                        9.39 kB
dist/frontend/sfx/error.mp3                          11.48 kB
dist/frontend/sfx/milestone.mp3                      41.76 kB
dist/frontend/assets/heal-aoe-DAlkwPxz.js             5.37 kB │ gzip:   2.79 kB │ map:     28.28 kB
dist/frontend/assets/markdown-vendor-DApUbm2v.js     38.80 kB │ gzip:  11.95 kB │ map:    123.54 kB
dist/frontend/assets/phaser-PXJJ-EWW.js           1,208.13 kB │ gzip: 332.22 kB │ map: 10,129.25 kB
dist/frontend/assets/main-CWweZNim.js             1,371.08 kB │ gzip: 420.57 kB │ map:  7,079.31 kB

(!) Some chunks are larger than 500 kB after minification. Consider:
- Using dynamic import() to code-split the application
- Use build.rollupOptions.output.manualChunks to improve chunking: https://rollupjs.org/configuration-options/#output-manualchunks
- Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.
✓ built in 4.82s
[plugin stratix:fx-release-bake] 特效发布期烘焙完成：24 个 atlas（皮肤 default/pixel）→ /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797140282382_7/worktree/dist/frontend/fx
```

退出码 0。唯一警告为既有 chunk 体积提示，没有五文件 targeted externalized 警告。

随后原样执行合同中的过滤命令：

```text
$ npx vite build 2>&1 | grep -cE "externalized for browser.*(delivery-gate-service|workspace-lifecycle-ledger-node|pid-namespace-command|runtime-paths|node-process)" || echo GATE_CLEAN
0
GATE_CLEAN
```

`grep -c` 输出 `0` 表示零匹配；无匹配返回 1 后由合同的 `|| echo GATE_CLEAN` 打出成功标记。

### 4. `git diff --check`

```text
（无输出）
```

退出码 0。

## 写范围与操作自查

R2 仅新增本报告，未修改 R1 源码。R1 已有改动位于合同允许的 `src/app/services/`、`src/app/__tests__/` 与前序报告目录；本轮报告位于允许的 `reports/weak-model/`。未修改 `src/core/**`、`packages/**` 源文件、`src/stratix-gateway/**`、`scripts/**`、`docs/**`、`.long-run-agent/**`、`src/world/**`，也未修改 `vite.config.ts` 或 HUD 文件。

未 push、未开 PR、未 merge、未写主检出；未启动或触碰运行实例，未调用 MCP。typecheck 与构建只更新被忽略的 `packages/task-engine/dist`、`dist/frontend` 构建产物。

## 待补

「Vite dev 首页渲染探针」按合同由父会话换版后补做；R2 未启动 dev 实例，未伪造首页渲染或视觉证据。
