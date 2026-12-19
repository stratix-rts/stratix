# 跨仓剧本验证报告：contracts tarball 双消费者烟测（M1-b）

> 生成者：`scripts/repo-split/cross-repo-check.mjs`（真实 packages/contracts 发布物路径）
> 基点：`859ae7b22967cba193b4586428c18a52c7e56b9d`（派单钉死的起点 = 派单时刻 origin/master HEAD）
> 本次运行：2026-12-18T06:29:10.529Z　总耗时：42.9s
> 判定：**PASS**（全部步骤通过）

本报告由脚本自动生成（重复执行覆盖重写）；耗时是每次运行的实测值，跨次会有抖动。

## 1. 模拟布局说明

```text
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797574500202_1/worktree/tmp/stratix-cross-repo-check/
├── packages/
│   ├── stratix-contracts/            真实 packages/contracts 干净副本
│   ├── stratix-contracts/dist/       契约包编译产物（CJS + ESM + .d.ts）
│   ├── task-engine/                  包内 Jest 的 task-engine 源码解析落点
│   └── packages/stratix-contracts-0.1.0.tgz   npm pack 产出的 tarball
├── server/                          server 仓（manifest 的 server 归属切片）
│   ├── src/                         本仓源码（跨仓 import 已改写成 @fallback/*）
│   ├── __dev_fallback__/src/         对端仓的 dev 回退副本（跨仓 import 的解析落点）
│   └── node_modules/@stratix/contracts/   ← 由 file: 依赖从 tarball 装出来的发布物
└── stratix-world/                   Stratix World 仓（manifest 的 stratix-world 归属切片）
    ├── src/                         本仓源码
    ├── __dev_fallback__/src/         对端仓的 dev 回退副本
    └── node_modules/@stratix/contracts/   ← 同一个 tarball 装出来的发布物
```

契约消费路径（**发布物，不是源码目录**）：

```text
真实 packages/contracts（M1-a 包）
  → npm run build / typecheck / test
  → npm pack → packages/stratix-contracts-0.1.0.tgz
  → 两仓 package.json 里的同一个 "file:../packages/stratix-contracts-0.1.0.tgz"
  → npm install（离线）→ node_modules/@stratix/contracts/
  → 两仓独立探针 import "@stratix/contracts" 命中 dist/cjs/index.d.ts
```

tarball 大小：198194 字节；sha256：`81998317801784fd58d43326b55965d5d79d15aa0a567629956c8f1ba19c73c0`。
真实包类型测试：Test Suites: 1 passed, 1 total
Tests:       11 passed, 11 total
Snapshots:   0 total
Time:        1.218 s, estimated 2 s
- server 仓（留守原仓）：`node_modules/@stratix/contracts` = @stratix/contracts@0.1.0，内容 dist, package.json
- Stratix World 仓（UI / HUD / Electron / 画布）：`node_modules/@stratix/contracts` = @stratix/contracts@0.1.0，内容 dist, package.json

两仓切片与 dev 回退树的实测规模（切片文件数 = manifest 归属 + §5 的缺口兜底文件）：

| 仓 | 本仓切片文件 | dev 回退树文件 | 契约 import 改写 | 跨仓 import 改写 | 跨仓边条 | 跨仓落点文件 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| server 仓（留守原仓） | 1250 | 140 | 715 | 56 | 56 | 26 |
| Stratix World 仓（UI / HUD / Electron / 画布） | 607 | 334 | 521 | 435 | 420 | 91 |

## 2. 步骤耗时与结果表

| # | 步骤 | 命令 | 耗时 | 结果 | 证据摘录 |
| --- | --- | --- | ---: | --- | --- |
| s0 | 读 manifest 并自检归属词表 / 路径唯一性 / 覆盖缺口 | `node scripts/repo-split/cross-repo-check.mjs（读 scripts/repo-split/manifest.json）` | 0.0s | ✅ pass | manifest 收录 1804（server 1192 / stratix-world 601 / contracts 11）<br>src/ 实际文件 1869；manifest 缺口 65 个文件（按最近祖先目录归属兜底，见报告 §5） |
| s1 | 清空并重建临时目录（幂等：固定复用 + 先清空） | `rm -rf /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797574500202_1/worktree/tmp/stratix-cross-repo-check && mkdir -p /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797574500202_1/worktree/tmp/stratix-cross-repo-check` | 0.0s | ✅ pass | 临时目录就绪：/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797574500202_1/worktree/tmp/stratix-cross-repo-check |
| s1b | 预检临时目录磁盘余量（装依赖需要 ~0.7G） | `df -Pk <tmpdir>` | 0.0s | ✅ pass | /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797574500202_1/worktree/tmp/stratix-cross-repo-check 所在文件系统可用 1619.06G（预检阈值 1.5G） |
| s2 | 按 manifest 物化两仓切片 + 跨仓 dev 回退树（改写 import） | `（脚本内文件物化）` | 0.7s | ✅ pass | server 仓（留守原仓）：本仓切片 1250 文件；dev 回退树 140 文件；契约 import 改写 715 处；跨仓 import 改写 56 处；跨仓边条 56 条（落点 26 个文件）<br>Stratix World 仓（UI / HUD / Electron / 画布）：本仓切片 607 文件；dev 回退树 334 文件；契约 import 改写 521 处；跨仓 import 改写 435 处；跨仓边条 420 条（落点 91 个文件） |
| s3 | 物化两仓脚手架（package.json / package-lock / packages/task-engine / tsconfig / jest 配置） | `（脚本内文件物化）` | 0.0s | ✅ pass | server 仓（留守原仓）：package.json / package-lock.json / packages/task-engine / tests/jest.setup.ts / tsconfig.json / tsconfig.test.json / jest.config.js<br>Stratix World 仓（UI / HUD / Electron / 画布）：package.json / package-lock.json / packages/task-engine / tests/jest.setup.ts / tsconfig.json / tsconfig.test.json / j |
| s4-server | server 仓：npm ci 装依赖基线（离线，命中本机 npm 缓存） | `npm ci --offline --ignore-scripts（缓存冷时回落 --prefer-offline）` | 4.6s | ✅ pass | npm warn deprecated boolean@3.2.0: Package no longer supported. Contact Support at https://www.npmjs.com/support for more info.<br>npm warn deprecated glob@10.5.0: Old versions of glob are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the cu<br>npm warn deprecated eslint@8.57.1: This version is no longer supported. Please see https://eslint.org/version-support for other options. |
| s5 | 构建真实 @stratix/contracts 并 npm pack 产出 tarball | `npm run build && npm pack --pack-destination <tmp>/packages（packages/contracts 干净副本）` | 4.6s | ✅ pass | 输入：真实 packages/contracts（干净副本，不使用 manifest 临时拼包）<br>编译产物：packages/stratix-contracts/dist（CJS + ESM，含 .d.ts）<br>npm pack → packages/stratix-contracts-0.1.0.tgz（198194 字节，62 个条目）<br>tarball sha256=81998317801784fd58d43326b55965d5d79d15aa0a567629956c8f1ba19c73c0<br>必需条目断言通过：package/package.json, package/dist/cjs/index.js, package/dist/cjs/index.d.ts, package/dist/esm/index.js, package/dist/esm/package.json |
| s5b | 真实契约包：类型检查与包内类型测试 | `npm run typecheck && npm test -- --maxWorkers=1（packages/contracts 干净副本）` | 3.8s | ✅ pass | typecheck 退出码 0（CJS + ESM + tests）<br>Test Suites: 1 passed, 1 total<br>Tests:       11 passed, 11 total<br>Snapshots:   0 total<br>Time:        1.218 s, estimated 2 s |
| s6-server | server 仓：以 file: 依赖消费契约 tarball（npm install） | `npm install --offline（file: ../packages/stratix-contracts-0.1.0.tgz；缓存冷时回落 --prefer-offline）` | 0.9s | ✅ pass | added 1 package in 816ms<br>node_modules/@stratix/contracts：@stratix/contracts@0.1.0（dist, package.json）<br>lockfile resolved=file:../packages/stratix-contracts-0.1.0.tgz；integrity=sha512-yDcGXgzAr93h6abnRHNQlZojvNB1aCrXG7hKKLIZSLXSmiXM0uQQV3tYEkTF64qyb5k0rjGmapGYjvEX |
| s7-server | server 仓：tarball 类型解析探针 + 全量生产代码 typecheck | `tsc -p tsconfig.contract-probe.json --traceResolution && tsc -p tsconfig.json --noEmit` | 6.0s | ✅ pass | ======== Module name '@stratix/contracts' was successfully resolved to '/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797574500202_1/worktree/tm<br>tsc --noEmit 退出码 0（无输出即无诊断） |
| s8-server | server 仓：抽样核心 jest 套件 | `jest src/core/__tests__/store.test.ts src/core/__tests__/session-runtime.test.ts src/stratix-gateway/mcp/__tests__/camera.test.ts` | 4.8s | ✅ pass | Test Suites: 3 passed, 3 total<br>Tests:       34 passed, 34 total<br>Snapshots:   0 total<br>Time:        4.196 s, estimated 5 s |
| s9 | 释放峰值磁盘：删掉 server 仓的 node_modules（再装 World 仓） | `rm -rf <tmp>/server/node_modules` | 0.8s | ✅ pass | 已删除 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797574500202_1/worktree/tmp/stratix-cross-repo-check/server/node_modules（峰值磁盘从 ~1.2G 降到 ~0.6G） |
| s10-world | World 仓：npm ci 装依赖基线（离线，命中本机 npm 缓存） | `npm ci --offline --ignore-scripts（缓存冷时回落 --prefer-offline）` | 4.6s | ✅ pass | npm warn deprecated boolean@3.2.0: Package no longer supported. Contact Support at https://www.npmjs.com/support for more info.<br>npm warn deprecated glob@10.5.0: Old versions of glob are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the cu<br>npm warn deprecated eslint@8.57.1: This version is no longer supported. Please see https://eslint.org/version-support for other options. |
| s11-world | World 仓：以 file: 依赖消费契约 tarball（npm install） | `npm install --offline（file: ../packages/stratix-contracts-0.1.0.tgz；缓存冷时回落 --prefer-offline）` | 0.9s | ✅ pass | added 1 package in 867ms<br>node_modules/@stratix/contracts：@stratix/contracts@0.1.0（dist, package.json）<br>lockfile resolved=file:../packages/stratix-contracts-0.1.0.tgz；integrity=sha512-yDcGXgzAr93h6abnRHNQlZojvNB1aCrXG7hKKLIZSLXSmiXM0uQQV3tYEkTF64qyb5k0rjGmapGYjvEX |
| s11b | 双消费者 lockfile 指向同一 tarball 且 integrity 一致 | `比较 server 与 World 的 package.json / package-lock.json` | 0.0s | ✅ pass | 两仓依赖：file:../packages/stratix-contracts-0.1.0.tgz<br>两仓 lockfile resolved：file:../packages/stratix-contracts-0.1.0.tgz<br>两仓 lockfile integrity：sha512-yDcGXgzAr93h6abnRHNQlZojvNB1aCrXG7hKKLIZSLXSmiXM0uQQV3tYEkTF64qyb5k0rjGmapGYjvEXRrY60g==<br>tarball sha256：81998317801784fd58d43326b55965d5d79d15aa0a567629956c8f1ba19c73c0 |
| s12-world | World 仓：tarball 类型解析探针 + 全量生产代码 typecheck | `tsc -p tsconfig.contract-probe.json --traceResolution && tsc -p tsconfig.json --noEmit` | 5.0s | ✅ pass | ======== Module name '@stratix/contracts' was successfully resolved to '/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797574500202_1/worktree/tm<br>tsc --noEmit 退出码 0（无输出即无诊断） |
| s13-world | World 仓：抽样核心 jest 套件 | `jest src/world/__tests__/unit-registry.test.ts src/world/__tests__/bus-adapter.test.ts src/hud/__tests__/command-panel.test.ts` | 5.8s | ✅ pass | Test Suites: 3 passed, 3 total<br>Tests:       112 passed, 112 total<br>Snapshots:   0 total<br>Time:        5.347 s, estimated 6 s |
| s14 | 金帧零差异验证（子进程调用 tests/golden-frames/compare.mjs） | `node tests/golden-frames/compare.mjs` | 0.3s | ✅ pass | ✓ 05-评审  差异像素 0 / 1440×900  占比 0.0000%<br>✓ 06-画布  差异像素 0 / 1440×900  占比 0.0000%<br>合计差异像素：0（6 个屏位）<br>总判定：一致 |

## 3. 抽样套件清单与理由

抽样规则：**按 manifest 的目录归属抽核心域**（每个仓挑本仓核心域各一个套件，按归属语义挑，不按文件数摊）；
并且**只抽纯逻辑套件**，不抽 e2e / 真机冒烟类套件（那些依赖真实例与真模型，在临时布局里跑不绿，跑了也不证明布局本身）。
全量 jest 是 M0 之后的事 —— 本剧本只证明「布局 + 契约发布路径」这条管线是通的。

### server 仓（留守原仓）

| 套件 | 归属域 | 抽样理由 |
| --- | --- | --- |
| `src/core/__tests__/store.test.ts` | core 状态仓库（manifest 归属：server） | server 的门面域：store 是世界态的唯一写入口（写入 → 广播 → 上限截断），它守着契约面 WorldState 的形状 |
| `src/core/__tests__/session-runtime.test.ts` | 会话运行时（manifest 归属：server） | 会话状态机是 server 独占域，抽样它验证「会话运行时」这块纯 server 资产没被拆仓动作动到 |
| `src/stratix-gateway/mcp/__tests__/camera.test.ts` | MCP 工具层（manifest 归属：server） | MCP 工具是 server 对外的契约面（工具注册 + 真相源一致），抽一个工具套件验证门面没塌 |

实测结果：Test Suites: 3 passed, 3 total
Tests:       34 passed, 34 total
Snapshots:   0 total
Time:        4.196 s, estimated 5 s

### Stratix World 仓（UI / HUD / Electron / 画布）

| 套件 | 归属域 | 抽样理由 |
| --- | --- | --- |
| `src/world/__tests__/unit-registry.test.ts` | 世界画布域（manifest 归属：stratix-world） | World 仓的核心域：单位注册表（身份 / 占位 / 生命周期），验证画布侧不依赖 server 私有实现 |
| `src/world/__tests__/bus-adapter.test.ts` | 跨仓接缝（manifest 归属：stratix-world） | world/bridge 的总线适配器直接吃契约包（@stratix/contracts），是整个拆仓里最贴接缝的一个用例 |
| `src/hud/__tests__/command-panel.test.ts` | HUD 域（manifest 归属：stratix-world） | HUD 是 World 仓最大的 UI 域，命令面板走 HudCommand 契约面（hud → core 的唯一命令通道） |

实测结果：Test Suites: 3 passed, 3 total
Tests:       112 passed, 112 total
Snapshots:   0 total
Time:        5.347 s, estimated 6 s

## 4. 跨仓耦合实测（残余风险量化）

拆仓前必须知道：**两仓之间的直接 import 有多少**。本剧本不假装它们已经消灭 ——
跨仓 import 全部改写成 `@fallback/<路径>`，解析到 dev 回退副本（PLAN 的「保留 dev 回退」策略）。
真拆仓时这些边条必须逐条改写成契约调用或挪到共享包，否则两仓无法独立发布。

- server 仓（留守原仓） → stratix-world：56 条边，落点 26 个文件（dev 回退树 140 个文件兜底）
- Stratix World 仓（UI / HUD / Electron / 画布） → server：420 条边，落点 91 个文件（dev 回退树 334 个文件兜底）

## 5. manifest 覆盖核对

- manifest 收录 1804 个文件（server 1192 / stratix-world 601 / contracts 11）
- src/ 实际文件 1869 个
- **缺口 65 个文件**（manifest 是在这些文件进仓之前生成的，本剧本按最近祖先目录的归属多数派兜底）：
  - `src/app/__tests__/cli-transport-secretref.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/__tests__/helpers/gateway-boot-probe.ts` → 归属 stratix-world（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/__tests__/secretref-guard.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/__tests__/secretref-resolver.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/__tests__/secretref-store-registration.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/__tests__/team-confirm-autostart.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/__tests__/team-preview-headcount-duty.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/__tests__/transient-overload-retry.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/main/team-formation-alignment.ts` → 归属 stratix-world（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/__tests__/cc-channel-idle-evidence.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/__tests__/cgroup-limit-guard.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/__tests__/custom-p1-4-wiring.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/__tests__/openclaw-session-event-liveness.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/__tests__/openclaw-worker-cgroup-guard.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/__tests__/transient-overload-recognition.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-controlled-json-ack.txt` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-help.txt` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-exitcode.txt` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-message-nokey-stdout.txt` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/__fixtures__/task-1797536908460_23/aider-0.86.2-version.txt` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/__fixtures__/task-1797539918077_27/stdin-echo.js` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/__tests__/aider-parse-guard.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/__tests__/aider.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/__tests__/custom-dialect.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/adapters/aider.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/cgroup-limit.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/openclaw-session-events.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/timeout-reason.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/worker-cgroup-scope.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/secretref/index.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/secretref/node-io.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/secretref/node.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/secretref/parse.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/secretref/resolve.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/secretref/store-registration.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/secretref/store.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/secretref/target-env.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/secretref/types.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/architecture/contract-source.ts` → 归属 contracts（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/core/dispatch/__tests__/delivery-contract.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/core/mission/__tests__/mission-lineage-settle-fallback.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/core/task/__tests__/run-policy.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/core/task/run-policy.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/electron/__tests__/custom-agent-capability-wiring.test.ts` → 归属 stratix-world（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/hud/__tests__/team-entry-convergence.test.ts` → 归属 stratix-world（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/hud/__tests__/team-wizard-expired.test.ts` → 归属 stratix-world（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/hud/panels/__tests__/task-board-mission-progress.test.ts` → 归属 stratix-world（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/api/routes/__tests__/team-previews.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/mcp/__tests__/task-contract-consistency.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/mcp/__tests__/task-deliverable-intent-preflight.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/mcp/__tests__/task-deliverable-scope-preflight.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/mcp/__tests__/task-node-modules-dependency.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/mcp/__tests__/task-precheck-shell-gitignore.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/mcp/tools/__tests__/task-verification-output-scope.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/mcp/tools/contract-consistency.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/mcp/tools/contract-mismatch-audit.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/mcp/tools/verification-output-scope.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/service/__tests__/default-wiring-scope.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/service/__tests__/delivery-gate-uncommitted.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/service/__tests__/delivery-merge-guards.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/service/__tests__/log-noise-guard.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/service/__tests__/run-tool-policy-boot.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/service/__tests__/secretref-store-boot.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/service/delivery-commit-gate.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-gateway/service/log-noise.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）

## 6. 幂等性

- 临时目录固定复用工作树已忽略的 `tmp/stratix-cross-repo-check`，每次运行**先清空再建**，跑完（成功时）删除 ⇒ 重复执行不残留。
- 本报告每次运行**整体覆盖重写**（不追加），因此两次连跑后仓库里只有一份报告。
- 与上次运行的结构一致性：✅ 与上次运行结构一致（步骤与判定相同）

## 7. 残余风险

1. **跨仓 import 仍然存在**：见 §4 的边条计数。本剧本用 dev 回退把它们兜住，只证明「布局可物化、契约可发布」，**不证明两仓已经解耦**。
2. **金帧对比是基线自比**：`compare.mjs` 零差异验证的是「基线产物自身可比且判定一致」。
   World 仓的像素来源（src/hud、src/world）在模拟布局里是逐字节拷贝，理论上重采应一致；但重采需要 Chromium + vite + 夹具服务，
   不在本剧本范围内（见 tests/golden-frames/README.md 的前置条件）—— 真拆仓后必须补一次「从 World 仓重采 + 与基线比对」。
3. **manifest 是 M0 布局快照**：真实包边界以 `packages/contracts/package.json` 与 `src/index.ts` 为准；
   M0 manifest 中旧 contracts 归属仍用于切片模拟，不再用于拼装发布物。包内 CJS / ESM / tests 类型检查与 Jest 已实际执行。
4. **jest 是抽样**：只覆盖每个仓的核心域套件，全量回归仍是 M0 之后的事。
5. **依赖安装**：两仓的第三方依赖先走 `npm ci --offline`（命中本机 npm 缓存，最快也最可控）；缓存冷（ENOTCACHED）时自动回落 `npm ci --prefer-offline` 走网络补齐，两次都不成则早失败并保留现场。

## 8. 机器可读摘要

```json
{
  "verdict": "PASS",
  "steps": [
    {
      "id": "s0",
      "status": "pass",
      "durationMs": 18
    },
    {
      "id": "s1",
      "status": "pass",
      "durationMs": 0
    },
    {
      "id": "s1b",
      "status": "pass",
      "durationMs": 3
    },
    {
      "id": "s2",
      "status": "pass",
      "durationMs": 708
    },
    {
      "id": "s3",
      "status": "pass",
      "durationMs": 12
    },
    {
      "id": "s4-server",
      "status": "pass",
      "durationMs": 4572
    },
    {
      "id": "s5",
      "status": "pass",
      "durationMs": 4601
    },
    {
      "id": "s5b",
      "status": "pass",
      "durationMs": 3783
    },
    {
      "id": "s6-server",
      "status": "pass",
      "durationMs": 885
    },
    {
      "id": "s7-server",
      "status": "pass",
      "durationMs": 6002
    },
    {
      "id": "s8-server",
      "status": "pass",
      "durationMs": 4763
    },
    {
      "id": "s9",
      "status": "pass",
      "durationMs": 840
    },
    {
      "id": "s10-world",
      "status": "pass",
      "durationMs": 4632
    },
    {
      "id": "s11-world",
      "status": "pass",
      "durationMs": 938
    },
    {
      "id": "s11b",
      "status": "pass",
      "durationMs": 0
    },
    {
      "id": "s12-world",
      "status": "pass",
      "durationMs": 4973
    },
    {
      "id": "s13-world",
      "status": "pass",
      "durationMs": 5816
    },
    {
      "id": "s14",
      "status": "pass",
      "durationMs": 321
    }
  ],
  "layout": {
    "server": {
      "ownFiles": 1250,
      "fallbackFiles": 140,
      "contractRewrites": 715,
      "fallbackRewrites": 56,
      "crossEdges": 56,
      "crossTargets": 26
    },
    "world": {
      "ownFiles": 607,
      "fallbackFiles": 334,
      "contractRewrites": 521,
      "fallbackRewrites": 435,
      "crossEdges": 420,
      "crossTargets": 91
    }
  }
}
```
