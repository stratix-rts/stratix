# 跨仓剧本验证报告：模拟两仓布局（M0-5）

> 生成者：`scripts/repo-split/cross-repo-check.mjs`（M0-5 跨仓剧本，M0 出口标准）
> 基点：`cb8c18494596924e684ee4119d74e217c13e8019`（派单钉死的起点 = 派单时刻 origin/master HEAD）
> 本次运行：2026-12-17T13:05:32.427Z　总耗时：33.4s
> 判定：**PASS**（全部步骤通过）

本报告由脚本自动生成（重复执行覆盖重写）；耗时是每次运行的实测值，跨次会有抖动。

## 1. 模拟布局说明

```text
/home/hotjp/.openclaw/workspace/.openclaw/tmp/stratix-cross-repo-check/
├── packages/
│   ├── stratix-contracts/            契约包源码（manifest 的 contracts 归属文件）
│   ├── stratix-contracts-build/      契约包编译产物（tsc → .js + .d.ts）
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
manifest 的 contracts 归属文件
  → tsc 编译（.js + .d.ts，发布物形态）
  → npm pack → packages/stratix-contracts-0.1.0.tgz
  → 两仓 package.json 里的 "file:../packages/stratix-contracts-0.1.0.tgz"
  → npm install（离线）→ node_modules/@stratix/contracts/
  → 两仓源码 import "@stratix/contracts/<子路径>" 命中该安装产物
```

tarball 大小：123378 字节。
- server 仓（留守原仓）：`node_modules/@stratix/contracts` = @stratix/contracts@0.1.0，内容 architecture, core, index.d.ts, index.js, package.json, stratix-gateway
- Stratix World 仓（UI / HUD / Electron / 画布）：`node_modules/@stratix/contracts` = @stratix/contracts@0.1.0，内容 architecture, core, index.d.ts, index.js, package.json, stratix-gateway

两仓切片与 dev 回退树的实测规模（切片文件数 = manifest 归属 + §5 的缺口兜底文件）：

| 仓 | 本仓切片文件 | dev 回退树文件 | 契约 import 改写 | 跨仓 import 改写 | 跨仓边条 | 跨仓落点文件 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| server 仓（留守原仓） | 1196 | 138 | 699 | 53 | 53 | 24 |
| Stratix World 仓（UI / HUD / Electron / 画布） | 601 | 318 | 519 | 432 | 418 | 90 |

## 2. 步骤耗时与结果表

| # | 步骤 | 命令 | 耗时 | 结果 | 证据摘录 |
| --- | --- | --- | ---: | --- | --- |
| s0 | 读 manifest 并自检归属词表 / 路径唯一性 / 覆盖缺口 | `node scripts/repo-split/cross-repo-check.mjs（读 scripts/repo-split/manifest.json）` | 0.0s | ✅ pass | manifest 收录 1804（server 1192 / stratix-world 601 / contracts 11）<br>src/ 实际文件 1808；manifest 缺口 4 个文件（按最近祖先目录归属兜底，见报告 §5） |
| s1 | 清空并重建临时目录（幂等：固定复用 + 先清空） | `rm -rf /home/hotjp/.openclaw/workspace/.openclaw/tmp/stratix-cross-repo-check && mkdir -p /home/hotjp/.openclaw/workspace/.openclaw/tmp/stratix-cross-repo-check` | 0.0s | ✅ pass | 临时目录就绪：/home/hotjp/.openclaw/workspace/.openclaw/tmp/stratix-cross-repo-check |
| s1b | 预检临时目录磁盘余量（装依赖需要 ~0.7G） | `df -Pk <tmpdir>` | 0.0s | ✅ pass | /home/hotjp/.openclaw/workspace/.openclaw/tmp 可用 1634.69G（预检阈值 1.5G） |
| s2 | 按 manifest 物化两仓切片 + 跨仓 dev 回退树（改写 import） | `（脚本内文件物化）` | 0.7s | ✅ pass | server 仓（留守原仓）：本仓切片 1196 文件；dev 回退树 138 文件；契约 import 改写 699 处；跨仓 import 改写 53 处；跨仓边条 53 条（落点 24 个文件）<br>Stratix World 仓（UI / HUD / Electron / 画布）：本仓切片 601 文件；dev 回退树 318 文件；契约 import 改写 519 处；跨仓 import 改写 432 处；跨仓边条 418 条（落点 90 个文件） |
| s3 | 物化两仓脚手架（package.json / package-lock / packages/task-engine / tsconfig / jest 配置） | `（脚本内文件物化）` | 0.0s | ✅ pass | server 仓（留守原仓）：package.json / package-lock.json / packages/task-engine / tests/jest.setup.ts / tsconfig.json / tsconfig.test.json / jest.config.js<br>Stratix World 仓（UI / HUD / Electron / 画布）：package.json / package-lock.json / packages/task-engine / tests/jest.setup.ts / tsconfig.json / tsconfig.test.json / j |
| s4-server | server 仓：npm ci 装依赖基线（离线，命中本机 npm 缓存） | `npm ci --offline --ignore-scripts（缓存冷时回落 --prefer-offline）` | 4.6s | ✅ pass | npm warn deprecated boolean@3.2.0: Package no longer supported. Contact Support at https://www.npmjs.com/support for more info.<br>npm warn deprecated glob@10.5.0: Old versions of glob are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the cu<br>npm warn deprecated eslint@8.57.1: This version is no longer supported. Please see https://eslint.org/version-support for other options. |
| s5 | 构造契约包并 npm pack 产出 tarball（发布物路径的起点） | `npm pack（契约包目录）` | 1.0s | ✅ pass | 契约包源文件 11 个（manifest 的 contracts 归属）<br>编译产物：packages/stratix-contracts-build（tsc → .js + .d.ts，发布物形态，不含 .ts 源码）<br>npm pack → packages/stratix-contracts-0.1.0.tgz（123378 字节，21 个条目）<br>tarball 内容：package/core/bus.js, package/architecture/command-parity-ledger.js, package/architecture/command-parity.js, package/index.js, package/architecture/la |
| s6-server | server 仓：以 file: 依赖消费契约 tarball（npm install） | `npm install --offline（file: ../packages/stratix-contracts-0.1.0.tgz；缓存冷时回落 --prefer-offline）` | 0.7s | ✅ pass | npm warn EBADENGINE   current: { node: 'v24.22.1', npm: '11.19.1' }<br>npm warn EBADENGINE }<br>node_modules/@stratix/contracts：@stratix/contracts@0.1.0（architecture, core, index.d.ts, index.js, package.json, stratix-gateway） |
| s7-server | server 仓：typecheck（tsc --noEmit，含 dev 回退树） | `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` | 5.3s | ✅ pass | tsc --noEmit 退出码 0（无输出即无诊断） |
| s8-server | server 仓：抽样核心 jest 套件 | `jest src/core/__tests__/store.test.ts src/core/__tests__/session-runtime.test.ts src/stratix-gateway/mcp/__tests__/camera.test.ts` | 4.5s | ✅ pass | Test Suites: 3 passed, 3 total<br>Tests:       34 passed, 34 total<br>Snapshots:   0 total<br>Time:        4.041 s |
| s9 | 释放峰值磁盘：删掉 server 仓的 node_modules（再装 World 仓） | `rm -rf <tmp>/server/node_modules` | 0.7s | ✅ pass | 已删除 /home/hotjp/.openclaw/workspace/.openclaw/tmp/stratix-cross-repo-check/server/node_modules（峰值磁盘从 ~1.2G 降到 ~0.6G） |
| s10-world | World 仓：npm ci 装依赖基线（离线，命中本机 npm 缓存） | `npm ci --offline --ignore-scripts（缓存冷时回落 --prefer-offline）` | 4.7s | ✅ pass | npm warn deprecated boolean@3.2.0: Package no longer supported. Contact Support at https://www.npmjs.com/support for more info.<br>npm warn deprecated glob@10.5.0: Old versions of glob are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the cu<br>npm warn deprecated eslint@8.57.1: This version is no longer supported. Please see https://eslint.org/version-support for other options. |
| s11-world | World 仓：以 file: 依赖消费契约 tarball（npm install） | `npm install --offline（file: ../packages/stratix-contracts-0.1.0.tgz；缓存冷时回落 --prefer-offline）` | 0.7s | ✅ pass | npm warn EBADENGINE   current: { node: 'v24.22.1', npm: '11.19.1' }<br>npm warn EBADENGINE }<br>node_modules/@stratix/contracts：@stratix/contracts@0.1.0（architecture, core, index.d.ts, index.js, package.json, stratix-gateway） |
| s12-world | World 仓：typecheck（tsc --noEmit，含 dev 回退树） | `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` | 4.4s | ✅ pass | tsc --noEmit 退出码 0（无输出即无诊断） |
| s13-world | World 仓：抽样核心 jest 套件 | `jest src/world/__tests__/unit-registry.test.ts src/world/__tests__/bus-adapter.test.ts src/hud/__tests__/command-panel.test.ts` | 5.7s | ✅ pass | Test Suites: 3 passed, 3 total<br>Tests:       112 passed, 112 total<br>Snapshots:   0 total<br>Time:        5.224 s |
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
Time:        4.041 s

### Stratix World 仓（UI / HUD / Electron / 画布）

| 套件 | 归属域 | 抽样理由 |
| --- | --- | --- |
| `src/world/__tests__/unit-registry.test.ts` | 世界画布域（manifest 归属：stratix-world） | World 仓的核心域：单位注册表（身份 / 占位 / 生命周期），验证画布侧不依赖 server 私有实现 |
| `src/world/__tests__/bus-adapter.test.ts` | 跨仓接缝（manifest 归属：stratix-world） | world/bridge 的总线适配器直接吃契约包（@stratix/contracts），是整个拆仓里最贴接缝的一个用例 |
| `src/hud/__tests__/command-panel.test.ts` | HUD 域（manifest 归属：stratix-world） | HUD 是 World 仓最大的 UI 域，命令面板走 HudCommand 契约面（hud → core 的唯一命令通道） |

实测结果：Test Suites: 3 passed, 3 total
Tests:       112 passed, 112 total
Snapshots:   0 total
Time:        5.224 s

## 4. 跨仓耦合实测（残余风险量化）

拆仓前必须知道：**两仓之间的直接 import 有多少**。本剧本不假装它们已经消灭 ——
跨仓 import 全部改写成 `@fallback/<路径>`，解析到 dev 回退副本（PLAN 的「保留 dev 回退」策略）。
真拆仓时这些边条必须逐条改写成契约调用或挪到共享包，否则两仓无法独立发布。

- server 仓（留守原仓） → stratix-world：53 条边，落点 24 个文件（dev 回退树 138 个文件兜底）
- Stratix World 仓（UI / HUD / Electron / 画布） → server：418 条边，落点 90 个文件（dev 回退树 318 个文件兜底）

## 5. manifest 覆盖核对

- manifest 收录 1804 个文件（server 1192 / stratix-world 601 / contracts 11）
- src/ 实际文件 1808 个
- **缺口 4 个文件**（manifest 是在这些文件进仓之前生成的，本剧本按最近祖先目录的归属多数派兜底）：
  - `src/app/services/cli-transport/__tests__/cc-channel-idle-evidence.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/__tests__/openclaw-session-event-liveness.test.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/app/services/cli-transport/openclaw-session-events.ts` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）
  - `src/stratix-data/agency-agents.json` → 归属 server（manifest 未收录，按最近祖先目录的归属多数派兜底）

## 6. 幂等性

- 临时目录固定复用 `os.tmpdir()/stratix-cross-repo-check`，每次运行**先清空再建**，跑完（成功时）删除 ⇒ 重复执行不残留。
- 本报告每次运行**整体覆盖重写**（不追加），因此两次连跑后仓库里只有一份报告。
- 与上次运行的结构一致性：✅ 与上次运行结构一致（步骤与判定相同）

## 7. 残余风险

1. **跨仓 import 仍然存在**：见 §4 的边条计数。本剧本用 dev 回退把它们兜住，只证明「布局可物化、契约可发布」，**不证明两仓已经解耦**。
2. **金帧对比是基线自比**：`compare.mjs` 零差异验证的是「基线产物自身可比且判定一致」。
   World 仓的像素来源（src/hud、src/world）在模拟布局里是逐字节拷贝，理论上重采应一致；但重采需要 Chromium + vite + 夹具服务，
   不在本剧本范围内（见 tests/golden-frames/README.md 的前置条件）—— 真拆仓后必须补一次「从 World 仓重采 + 与基线比对」。
3. **契约包自带测试未执行**：manifest 把 `architecture/__tests__/*` 与 `core/__tests__/project-ports.test.ts` 判给契约包（C1/C3），
   它们随包发布，但断言依赖完整仓树（law-scanner 扫全仓 src/），在拆仓后的仓形态下需改成按包扫描 —— 属 M0 后的契约 CI 改造项，本剧本如实标注不执行。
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
      "durationMs": 4
    },
    {
      "id": "s2",
      "status": "pass",
      "durationMs": 739
    },
    {
      "id": "s3",
      "status": "pass",
      "durationMs": 26
    },
    {
      "id": "s4-server",
      "status": "pass",
      "durationMs": 4625
    },
    {
      "id": "s5",
      "status": "pass",
      "durationMs": 985
    },
    {
      "id": "s6-server",
      "status": "pass",
      "durationMs": 749
    },
    {
      "id": "s7-server",
      "status": "pass",
      "durationMs": 5256
    },
    {
      "id": "s8-server",
      "status": "pass",
      "durationMs": 4544
    },
    {
      "id": "s9",
      "status": "pass",
      "durationMs": 708
    },
    {
      "id": "s10-world",
      "status": "pass",
      "durationMs": 4691
    },
    {
      "id": "s11-world",
      "status": "pass",
      "durationMs": 748
    },
    {
      "id": "s12-world",
      "status": "pass",
      "durationMs": 4364
    },
    {
      "id": "s13-world",
      "status": "pass",
      "durationMs": 5664
    },
    {
      "id": "s14",
      "status": "pass",
      "durationMs": 320
    }
  ],
  "layout": {
    "server": {
      "ownFiles": 1196,
      "fallbackFiles": 138,
      "contractRewrites": 699,
      "fallbackRewrites": 53,
      "crossEdges": 53,
      "crossTargets": 24
    },
    "world": {
      "ownFiles": 601,
      "fallbackFiles": 318,
      "contractRewrites": 519,
      "fallbackRewrites": 432,
      "crossEdges": 418,
      "crossTargets": 90
    }
  }
}
```
