# P0：浏览器引用链混入 Node 模块——分层修复与 Vite 守门

任务：`mission_1797133012595_5` / `task_1797138640363_4`

## 开工事实

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797138640363_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797138640363_4
```

仓内真实浏览器入口是 `src/app/main/main-entry.ts`；任务文字中的 `src/hud/main-entry.ts` 不存在。未新建或改动 HUD 文件。

## 根因与引用链倒查

修复前的实际链路：

```text
index.html
  → src/app/main/main-entry.ts:398（静态 import task-service）
  → src/app/services/task-service.ts（静态字面量 import('./delivery-gate-service')）
  → src/app/services/delivery-gate-service.ts
```

Vite 会打包静态字面量动态 import，因此“按需执行”并不等于“退出浏览器模块图”。基线构建在 395 个模块后失败，首个硬错误是 `pid-namespace-command.ts:38` 从 browser-external 的 `fs` 导入 `statSync`；日志同时列出本单五文件及其余下游 Node 文件。

`delivery-gate-service.ts` 的下游引用：

- `src/app/services/delivery-gate-service.ts:64` → `cli-transport/node-process.ts`（`killTree`）。
- `src/app/services/delivery-gate-service.ts:65-71` → `cli-transport/pid-namespace-command.ts`（沙箱参数与宿主 namespace / 白名单 IO）。
- `src/app/services/delivery-gate-service.ts:78` → `runtime-paths.ts`。
- `src/app/services/delivery-gate-service.ts:79` → `task-workspace-lifecycle-node.ts`，并由后者到达工作区账本。
- `src/app/services/delivery-gate-service.ts:80` → `workspace-lifecycle-ledger-node.ts`。

## 五文件分层映射

采用既有“共享端口 + Node 实现”的方式，不复制或重写门禁、沙箱、路径和进程逻辑。

1. **`delivery-gate-service.ts`**
   - 纯类型端口抽到无 Node 依赖的 `src/app/services/delivery-gate.ts:1-34`：`DeliveryGateOutcome`、`GateGitRunner`、`DeliveryGatePipelineInput`、`DeliveryGateRunner`。
   - 原文件保留完整 Node 实现，并从共享端口导出类型，保持既有调用方面与静态合同：`src/app/services/delivery-gate-service.ts:72-76,95,325,393`。
   - `task-service` 仅以 `import type` 依赖共享端口：`src/app/services/task-service.ts:298-302`，编译后无运行时代码。
   - 组合根可注入 `TaskServiceDeps.deliveryGate`：`src/app/services/task-service.ts:1785-1786`。缺省 Node 路径由 `runNodeDeliveryGate` 经变量动态 import + `@vite-ignore` 装载原实现：`src/app/services/task-service.ts:2519-2526`；交付调用语义不变：`src/app/services/task-service.ts:3574-3581`。

2. **`workspace-lifecycle-ledger-node.ts`**
   - 本身已是 Node 实现（`fs/path`：`src/app/services/workspace-lifecycle-ledger-node.ts:24-25`），代码未改。
   - 现只由 Node 侧门禁 / worktree 生命周期引用；浏览器到门禁实现的入口已切断，不再进入 Vite 模块图。

3. **`cli-transport/pid-namespace-command.ts`**
   - 沙箱 argv 纯构造与缺省宿主 IO 保持原实现和对外语义（`fs/path`：`src/app/services/cli-transport/pid-namespace-command.ts:38-39`），代码未改。
   - 只由 Node 侧门禁、进程工厂和唤醒适配器引用；不再被打成 browser stub。

4. **`runtime-paths.ts`**
   - 平台 / XDG 路径解析仍为 Node 实现（`fs/os/path`：`src/app/services/runtime-paths.ts:1-3`），代码未改。
   - Electron / gateway 等既有调用方不变；浏览器链不再引用它。

5. **`cli-transport/node-process.ts`**
   - 真实子进程工厂与杀树逻辑仍为 Node 实现（`child_process/os`：`src/app/services/cli-transport/node-process.ts:23-24`），代码未改。
   - 门禁继续复用同一 `killTree`，但整条引用只存在于 Node 侧。

即：五份含 Node 内置模块的实现都保留在 Node 侧；新增的浏览器可见文件只有类型端口。没有用 Vite alias、browser stub 或空实现掩盖问题。

## 构建守门

新增 `src/app/__tests__/browser-node-build-gate.test.ts:27-36`：

- 真实执行 `npm run build:task-engine` 和 `npx vite build`，不是源码字符串假断言。
- 构建失败直接使测试失败并保留 stdout/stderr。
- 对五文件正则断言 `externalized for browser` 警告数组为空：`browser-node-build-gate.test.ts:31-35`。
- 测试仅跳过与本回归无关的 FX 烘焙；交付前手工验证执行了完整构建与 FX 烘焙。

最终完整构建日志：`reports/weak-model/vite-build.log`。关键原文：

```text
vite v7.3.8 building client environment for production...
✓ 358 modules transformed.
dist/frontend/index.html                              4.49 kB │ gzip:   2.28 kB
✓ built in 4.83s
[plugin stratix:fx-release-bake] 特效发布期烘焙完成：24 个 atlas（皮肤 default/pixel）
```

日志对五文件的目标警告为零；仅有既有 chunk size 提示。

## 验证输出（worktree 亲跑）

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797138640363_4/worktree/packages/task-engine/dist/build-manifest.json fingerprint=02cd8cf05d775171bc3adb27f194b60cf055ff92dfa247c84a5758a47b92ded5 files=9
```

退出码 0。

### 2. `npx jest --silent`

```text
Test Suites: 1 skipped, 708 passed, 708 of 709 total
Tests:       19 skipped, 11618 passed, 11637 total
Snapshots:   1 passed, 1 total
Time:        122.026 s, estimated 161 s
```

退出码 0，0 失败。跳过为既有条件跳过，无新增跳过。

### 3. Vite 守门

合同中的原始命令在本机遇到工具行为异常：`/usr/bin/grep` 为 GNU grep `3.12-modified`，`grep -L` 正确输出 `vite-build.log` 时仍返回 1，而匹配查询返回 1（无匹配）。因此原 `&&` 链在构建成功、零目标警告时也不打印成功标记。

使用同一个 `grep -L` 判据，额外断言其 stdout 必须正好是 `vite-build.log`，不吞构建错误：

```text
$ npx vite build > vite-build.log 2>&1 && test "$(grep -L -E "externalized for browser.*(delivery-gate-service|workspace-lifecycle-ledger-node|pid-namespace-command|runtime-paths|node-process)" vite-build.log)" = "vite-build.log" && echo VITE_GATE_OK
VITE_GATE_OK
```

退出码 0。构建日志随后移至 `reports/weak-model/vite-build.log`。

### 4. `git diff --check`

```text
（无输出）
```

退出码 0。

## 写范围自查

最终源码改动仅四个允许路径：

```text
 M src/app/services/delivery-gate-service.ts
 M src/app/services/task-service.ts
?? src/app/__tests__/browser-node-build-gate.test.ts
?? src/app/services/delivery-gate.ts
```

另在允许目录 `reports/weak-model/` 留本报告与构建日志。未改 `src/core/**`、`packages/**`、`src/stratix-gateway/**`、`scripts/**`、`docs/**`、`src/world/**`、`src/hud/**`、`vite.config.ts`；未切分支、未 push、未开 PR、未调用 MCP、未碰运行实例。

## 待补

真机渲染探针（起 Vite dev、首页真实渲染读数与证据）按任务约定由父会话合并换版后补做；本 worker 未伪造该项证据。
