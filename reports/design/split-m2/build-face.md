# 拆仓 M2 准备①：服务端独立构建面验证 + 内部 dev 包烟测

> 任务号：`task_1797643752715_1`　编组：`mission_1797640996606_10`　角色：衡宇（claude-code / MiniMax-M3.1-Flash）
> 性质：**构建面验证 + 打包流程落地**（零 `src/**` 改动）。文档：[`docs/repo-split/server-build.md`](../../../docs/repo-split/server-build.md)。

## 0. 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797643752715_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797643752715_1
$ git log --oneline -3
6171e7a2 Merge stratix/task_1797639092291_1: （R3 返修）收尾台账 seed 补种——state 载入后惰性回填+日志诚实化（mission_1797639078262_2 / 试锋·dsh，一次通过）。
5782d966 chore(stratix): WIP task_1797639092291_1
478681ba Merge stratix/task_1797635914111_1: 聚合关单门生产接线 R2——组合根注入收尾台账端口+seed 回填（mission_1797635899449_2 / 试锋·dsh，一次通过）。
$ node -v
v24.22.1
```

> 注：`node -v` 命中的是宿主默认 node（v24.22.1）。**本单每条 node/npm 命令都带前缀**
> `env PATH="$(mise where node@23.11.1)/bin:$PATH"` ⇒ 实际运行时是 Node **v23.11.1** / npm **10.9.2**
> （doctor 与构建日志自证）。宿主 node 不满足仓库 `engines`（`>=23.11.0 <24`），**别照抄裸 `node`**。

## 1. 验收速览

| 验收项 | 结果 | 证据 |
|---|---|---|
| `build:backend` exit 0 | ✅ exit 0（18s） | §2 |
| 产物不含 hud/electron/world 面 | ❌ **不成立**（见 §2.3 / 缺口 G1）——构建配置编译整棵 `src/**` | §2.3 |
| 独立端口 + /tmp 独立 dataDir 启动 | ✅ 7831/7832 + `/tmp/m2-svc-data`，`/api/health` 200 | §3 |
| doctor 通过 | ✅ 23 checks passed / 0 problem(s) | §3.3 |
| dev 包可打包 | ✅ `stratix-service-0.1.0.tgz`（3,345,549 B） | §4 |
| 隔离安装 + smoke 有输出证据 | ✅ install 0 / require 0 / serve 200 / 端口释放 | §5 |
| `typecheck:app` | **不适用**：本单未动 `typecheck` 覆盖的文件（`tsconfig.app.json` 的 `include` = `src/**/*.ts` + `src/**/*.vue` + `vite.config.ts`；本单只加了 `scripts/repo-split/*.mjs`、`docs/`、`reports/` 与根 `package.json` 的**追加**脚本条目） | §7 |
| 不跑全量 jest | ✅ 未跑（按合同留给父会话收割） | — |

## 2. 第一步：独立构建

### 2.1 命令与输出

```text
$ env PATH="$(mise where node@23.11.1 2>/dev/null)/bin:$PATH" npm run build:backend
[09:30:14] START build:backend (node 23.11.1)

> stratix@0.1.0 build:backend
> npm run build:task-engine && npm run build:contracts && tsc -p tsconfig.build-backend.json && tsc-alias -p tsconfig.build-backend.json

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=aec64f6301626c5c9ee90c3ef1438ad3e96628c56373ff25e1d026dc7173d523 files=21

> stratix@0.1.0 build:contracts
> npm --prefix packages/contracts run build

> @stratix/contracts@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')"

[09:30:32] EXIT=0
```

**结论：`build:backend` exit 0，四步（task-engine → contracts → tsc → tsc-alias）全绿。**

### 2.2 产物形状

```text
$ ls dist/
agent-platform  app  architecture  core  electron  hud  stratix-agent  stratix-core
stratix-data-store  stratix-database  stratix-gateway  stratix-lra-bridge  stratix-nocodb
stratix-openclaw-adapter  stratix-orchestration  stratix-tailscale  world

$ find dist -name '*.js' | wc -l   → 978      （另有 978 个同名 .d.ts）
$ du -sh dist                       → 21M
```

仓内两个包的产物**不在** `dist/` 里，而在 `packages/*/dist/cjs/`；`dist/` 内的代码用**相对路径**引它们：

```text
$ grep -rho 'require("\.\./[^"]*packages/[^"]*")' dist --include=*.js | sort | uniq -c
     39 require("../../../packages/task-engine/dist/cjs/index.js")
     11 require("../../packages/task-engine/dist/cjs/index.js")
      9 require("../../../../packages/task-engine/dist/cjs/index.js")
      2 require("../../packages/contracts/dist/cjs/index.js")
      1 require("../../../../packages/contracts/dist/cjs/index.js")
      1 require("../../../../../packages/contracts/dist/cjs/index.js")
```

⇒ **只拷 `dist/` 的分发方式当场 MODULE_NOT_FOUND**（相对路径够不到 `packages/`）。
这直接决定了 §4 的打包形态（包内必须带上 `packages/`）。

### 2.3 ⚠️ 产物归属抽查：**含 hud / world / electron**

按 move manifest 给 978 个 `.js` 逐个贴归属：

```text
dist .js 总数 978 {"server":656,"stratix-world":315,"contracts":7}
其中 manifest 未收录（漂移） 53（落在 World 树内 19）
dist 顶层目录: agent-platform, app, architecture, core, electron, hud, stratix-agent, stratix-core,
               stratix-data-store, stratix-database, stratix-gateway, stratix-lra-bridge,
               stratix-nocodb, stratix-openclaw-adapter, stratix-orchestration, stratix-tailscale, world
```

**根因**：`tsconfig.build-backend.json` 继承根 `tsconfig.json` 的 `include: ["src/**/*"]`
⇒ 整棵 `src/`（含 `src/hud`、`src/world`、`src/electron`）都被编译。

**判断**：派单期望的「产物不含 hud/electron/world 面」**在当前构建配置下不成立**。
这不是构建坏了 —— 它按配置正确地编译了配置要求的全部输入。服务端的产物面隔离
**来自 M2 的路径过滤**（PLAN 阶段 2：`git filter-repo --paths-from-file <manifest>`），
过滤后 server 仓的 `src/` 里已无 World/Electron 面 ⇒ 同一个 `build:backend` 自然只出 server 产物。

**处置**：`tsconfig.build-backend.json` **不在本单的写范围**（落点只有 `docs/`、`scripts/repo-split/`、
`reports/`、根 `package.json` 追加脚本）⇒ 照实上报为缺口 **G1**，不改。

### 2.4 manifest 漂移（影响 M2 的路径过滤）

```text
$ git ls-files src | wc -l          → 1928
$ manifest 自述 counts               → {"total":1804,"server":1192,"stratix-world":601,"contracts":11}
manifest 漂移（git 跟踪但 manifest 无条目）: 124，其中在 World 树内: 26
```

`scripts/repo-split/gen-manifest.mjs` 的自断言是「对 git 索引全覆盖」⇒ 现在重跑生成器会得到 1928 条，
与 `docs/repo-split/move-manifest.md` 里写死的 1804 不一致。**M2 做路径过滤之前必须先重跑生成器**，
否则那 124 个文件（26 个在 World 树内）不会被过滤掉 ⇒ server 仓会残留 World 文件。
缺口 **G2**。

## 3. 第二步：独立端口 + /tmp 独立 dataDir 启动 + doctor

### 3.1 启动命令

```bash
mkdir -p /tmp/m2-svc-data /tmp/m2-svc-logs
env PATH="$(mise where node@23.11.1 2>/dev/null)/bin:$PATH" \
  PORT=7831 WS_PORT=7832 \
  STRATIX_DATA_DIR=/tmp/m2-svc-data STRATIX_LOG_DIR=/tmp/m2-svc-logs \
  node dist/stratix-gateway/index.js
```

> **踩坑记录（须写进 runbook）**：`STRATIX_DATA_DIR` **优先于** `DATA_DIR`**
> （`src/app/services/runtime-paths.ts:38-48`）。第一次只给了 `DATA_DIR=/tmp/m2-svc-data`，
> 服务实际把 SQLite 建在了宿主继承的 `STRATIX_DATA_DIR`（worker 沙箱的 `execution/data`）里 ——
> **隔离必须同时给两个变量，且 `STRATIX_DATA_DIR` 必须是绝对路径**。

### 3.2 启动输出（关键行）

```text
SQLite database initialized: /tmp/m2-svc-data/stratix.db.sqlite
[service] boot ok（characters=0 units=0 records=0 runtime=running）
[world-sync] endpoint ready on /ws/world-sync
Stratix Gateway running on 127.0.0.1:7831 (standalone mode)
WebSocket status sync running on port 7832
[agent-detector] claude-code (T1) ✓ 已安装 · 2.1.353 · /home/hotjp/.local/share/mise/command-wrappers/bin/claude
（…其余 agent 探测行略）
```

活体健康探针：

```text
$ curl -sS http://127.0.0.1:7831/api/health
{"status":"ok","booted":true,"version":"0.1.0","commit":"6171e7a2b87e153911efdde48e1d24b0f343c613","timestamp":1797644014990}
```

**结论：headless 服务（无 HUD、无 Electron 参与）用 `build:backend` 产物起得来，且健康路由返回 200 + `booted:true`。**

> 补一条佐证「不依赖 HUD/Electron」的设计证据：`dist/stratix-gateway/api/apiKeyStore.js` 里对 `electron`
> 的 import 被刻意写成**动态**（`const electronModule = 'electron'; require(electronModule)`），
> 注释写明「standalone/Docker 安装故意不带 Electron，API key 存储在那里是可选的」⇒ 编译期不会把
> `dist/electron` 拖进服务端运行路径。

### 3.3 doctor

```text
$ env PATH="$(mise where node@23.11.1 2>/dev/null)/bin:$PATH" \
    DATA_DIR=/tmp/m2-svc-data STRATIX_LOG_DIR=/tmp/m2-svc-logs npm run -s doctor
✓ Node.js: v23.11.1
✓ npm: 10.9.2
✓ Required file: package.json
✓ Required file: package-lock.json
✓ Required file: index.html
✓ Required file: src/stratix-gateway/index.ts
✓ Required file: vendor/pixelfx/src/core/index.js
✓ Dependency: express
✓ Dependency: sql.js
✓ Dependency: vite
✓ Dependency: tsx
✓ Dependency: electron
✓ Lockfile registry: public npm URLs only
! Optional agent templates: none installed; the app works without them. See DEV.md for the optional vendor source.
✓ Optional agent CLIs: claude, codex, opencode, kimi, openclaw
✓ Optional Docker CLI: installed (doctor does not require a running daemon)
✓ Port: 7523 is available
✓ Port: 7524 is available
✓ Port: 7525 is available
✓ Port: 9222 is available
✓ Data directory: /tmp/m2-svc-data
✓ Cache directory: /home/hotjp/.cache/stratix
✓ Log directory: /tmp/m2-svc-logs

23 checks passed; 0 problem(s).
DOCTOR_EXIT=0
```

**结论：doctor 0 problem / exit 0。**（唯一一条 `!` 是「可选 agent 模板未安装」，属既有 warn 口径。）
doctor 读的是 `scripts/runtime-paths.mjs`（只认 `DATA_DIR`）⇒ 想让它指向隔离目录要给 `DATA_DIR`，
这一点已写进 [`docs/repo-split/server-build.md`](../../../docs/repo-split/server-build.md) §3.2。

### 3.4 服务端入口闭包**跨到 World 归属文件**（M2 阻塞项）

以 `dist/stratix-gateway/index.js` 为入口做静态 require 闭包（556 个文件）：

```text
closure size 556 { server: 546, contracts: 3, 'stratix-world': 7 }
```

7 个 `stratix-world` 归属文件在服务端运行时闭包里：

| 服务端闭包里的 World 归属文件 | 被谁 import |
|---|---|
| `src/world/objects/replay-priority.ts` | `dist/stratix-gateway/service/storage.js` |
| `src/world/appearance/building-composer-version.ts` | `dist/world/objects/replay-priority.js` |
| `src/app/services/backend-preferences.ts` | `dist/stratix-gateway/service/boot.js` 等 |
| `src/app/services/persistence/character-record.ts` | `dist/stratix-gateway/service/stratix-service.js` 等 |
| `src/app/services/persistence/task-record.ts` | `dist/app/services/persistence/instance-loader-node.js` 等 |
| `src/app/services/task-report.ts` | `dist/stratix-gateway/service/stratix-service.js` |
| `src/app/services/team-request-parser.ts` | `dist/app/services/team-preview-service.js` 等 |

**影响**：M2 的路径过滤会按 manifest 把这 7 个文件**从 server 仓删掉** ⇒ 拆仓后服务端**起不来**
（`storage.js` / `boot.js` 直接 MODULE_NOT_FOUND）。⇒ **M2 过滤前必须先改判归属或断边**。
本单只报不改（`src/**` 与 manifest 都不在本单写范围）。缺口 **G3**。

## 4. 第三步：服务端内部 dev 包（最小 pack 流程）

### 4.1 方案选择与理由（二选一里的「服务端专用 manifest 模板」）

| 方案 | 结论 |
|---|---|
| 给根 `package.json` 加 `files` 白名单 | **不选**：① 根 manifest 是**整应用**（Electron 主进程 + Vite 前端 + HUD）的语义，`main` 指向 `dist/electron/electron/main.js`，给它加白名单会把两种包混成一个；② 派单合同明确「根 `package.json` 只许追加脚本条目（禁改既有条目）」，`files` / `private` 都不是脚本条目；③ 服务端 dev 包是**另一个层级**的包（PLAN「包的边界」第 3 条），需要自己的 manifest。 |
| **服务端专用 manifest 模板** | **选它**：模板落在 `scripts/repo-split/server-pack/package.json.template`（`@stratix/service`、`private: true`、`main`/`exports`/`bin`/`files`/`engines`），依赖由打包器**从产物闭包反推**注入，不手抄。 |

### 4.2 打包命令与输出

```text
$ env PATH="$(mise where node@23.11.1 2>/dev/null)/bin:$PATH" \
    node scripts/repo-split/pack-server.mjs --out-dir /tmp/m2-pack
[09:53:08] repack (bin wrapper fixed)
PACK_EXIT=0
```

打包器输出摘要（`/tmp/m2-pack-summary.json`）：

```json
{
  "tarball": "/tmp/m2-pack/stratix-service-0.1.0.tgz",
  "tarballBytes": 3345549,
  "entry": "dist/stratix-gateway/index.js",
  "closure": { "total": 556, "distFiles": 525, "embeddedPackageFiles": 62,
               "byOwnership": { "server": 515, "stratix-world": 7, "contracts": 3 } },
  "runtimeDependencies": {
    "@anthropic-ai/sdk": "^0.78.0", "@noble/ed25519": "^3.1.0", "axios": "^1.13.5",
    "chokidar": "^3.6.0", "cors": "^2.8.6", "dotenv": "^16.4.5", "express": "^5.2.1",
    "fs-extra": "^11.3.4", "handlebars": "^4.7.8", "mitt": "3.0.1", "openai": "^6.25.0",
    "sql.js": "^1.14.1", "ws": "^8.20.0", "zod": "^4.3.6"
  },
  "runtimeFromDevDependency": ["ws"],
  "unresolvedRelativeRequires": [],
  "requireRewrites": [
    { "file": "packages/contracts/dist/cjs/core/types.js", "from": "@stratix-rts/task-engine",
      "to": "require(\"../../../../task-engine/dist/cjs/index.js\")" },
    { "file": "packages/contracts/dist/cjs/rest-dto/task-result.js", "from": "@stratix-rts/task-engine",
      "to": "require(\"../../../../task-engine/dist/cjs/index.js\")" }
  ]
}
```

包内容 = 入口闭包的 `.js` + 同名 `.d.ts`（525 个 dist 文件）+ `packages/{contracts,task-engine}/dist/cjs`
（62 个）+ `bin/stratix-service.js` + `pack-manifest.json`（逐文件归属）+ `README.md`。

**包内容与 manifest 归属的自洽口径**（写进 `pack-manifest.json`，可机器对账）：

| 归属 | 文件数 | 说明 |
|---|---:|---|
| `server` | 515 | 符合预期 |
| `contracts` | 3 | `src/core/types.ts`、`src/core/bus.ts`、`src/stratix-gateway/api/websocket/world-sync/protocol.ts` —— 契约面按设计内嵌（见下） |
| `stratix-world` | 7 | **与 §3.4 同一批跨归属文件**：剔掉它们服务起不来 ⇒ 收入包内，并在 `pack-manifest.json` 的 `crossOwnership` 段逐条列出「谁 import 了它」 |

**仓内两个包为什么内嵌而不是 registry 依赖**：当前构建（`tsconfig.build-backend.json`）把仓内包
当「已发布包」消费，`tsc-alias` 已把 import 改写成**包内相对路径** ⇒ 包内自带
`packages/*/dist/cjs` 即可自洽，**不需要**（也无法）从 registry 装 `@stratix/contracts`。
代价是包里带了一份契约副本；M2 把 contracts 真正发到 registry 后，应改成 registry 依赖 +
构建期改写目标（**M2 后续项**，本单只记录）。

**打包期唯一一处路径改写**：内嵌的 `contracts` 产物里有 2 个文件**具名** require `@stratix-rts/task-engine`
⇒ 打包期把它改写成包内相对路径（只改暂存副本，**不动仓内构建产物**）。
改写后断言：闭包里零个未解析的相对 require、零个残留的具名 `@stratix/*` require。

**`ws` 标记**：闭包里 `ws` 被 5 个文件运行时 require，但根 `package.json` 只声明在 `devDependencies`
⇒ 打包器把它照收并在 `runtimeFromDevDependency` 里标红（**发布口径下会缺**，缺口 G4）。

## 5. 第四步：隔离安装 + 烟测

### 5.0 tarball 内容清单（可对账）

```text
$ tar -tzf /tmp/m2-pack-npm/stratix-service-0.1.0.tgz | sed 's#^package/##' | awk -F/ '{print $1"/"$2}' | sort | uniq -c | sort -rn | head
    396 dist/app
    242 dist/stratix-gateway
    210 dist/core
     84 dist/stratix-agent
     46 dist/stratix-core
     42 packages/task-engine
     20 packages/contracts
     20 dist/stratix-database
     16 dist/stratix-orchestration
     14 dist/stratix-data-store
     12 dist/stratix-openclaw-adapter
      4 dist/world              ← 跨归属的 2 个 World 文件（.js + .d.ts），见 §3.4
总条目数: 1116
顶层条目: package/package.json  package/pack-manifest.json  package/README.md
另含:    package/bin/stratix-service.js
```

### 5.1 命令

```text
$ env PATH="$(mise where node@23.11.1 2>/dev/null)/bin:$PATH" \
    node scripts/repo-split/smoke-server-pack.mjs \
      --tarball /tmp/m2-pack/stratix-service-0.1.0.tgz \
      --work-dir /tmp/m2-smoke --port 7833 --ws-port 7834
[09:53:41] smoke v3
EXIT=0
```

### 5.2 输出（三步全绿）

```json
{
  "steps": [
    { "step": "install", "exitCode": 0, "tail": "added 115 packages in 1s" },
    { "step": "require", "exitCode": 0,
      "stdout": "{\"packageName\":\"@stratix/service\",\"packageVersion\":\"0.1.0\",\"contractExports\":164,\"sampleExports\":[\"DEFAULT_MISSION_PRIORITY\",\"DEFAULT_MISSION_WIP_LIMIT\",\"MAX_MISSION_DEPENDENCIES\",\"MISSION_PRIORITIES\",\"DEFAULT_TASK_KIND\",\"EMPTY_TASK_ARTIFACTS\",\"TASK_TIMELINE_EVENT_TYPES\",\"isTaskTimelineEventType\"],\"gatewayExports\":[\"app\",\"server\",\"startGatewayService\"]}",
      "stderr": "" },
    { "step": "serve",
      "health": { "status": 200,
        "body": "{\"status\":\"ok\",\"booted\":true,\"version\":\"0.1.0\",\"commit\":null,\"timestamp\":1797645224705}" },
      "logTail": "… Stratix Gateway running on 127.0.0.1:7833 (standalone mode) / WebSocket status sync running on port 7834 …" },
    { "step": "shutdown", "stillRunning": false },
    { "step": "port-released", "listeners": "0" }
  ],
  "installedRoot": "/tmp/m2-smoke/node_modules/@stratix/service",
  "binLink": true
}
```

### 5.3 复跑（对 `npm run pack:server` 产出的 tarball，独立端口 7835/7836）

```text
$ env PATH="$(mise where node@23.11.1 2>/dev/null)/bin:$PATH" npm run -s pack:server -- --out-dir /tmp/m2-pack-npm
EXIT=0     → /tmp/m2-pack-npm/stratix-service-0.1.0.tgz（3,345,549 B）

$ env PATH="$(mise where node@23.11.1 2>/dev/null)/bin:$PATH" \
    node scripts/repo-split/smoke-server-pack.mjs --tarball /tmp/m2-pack-npm/stratix-service-0.1.0.tgz \
      --work-dir /tmp/m2-smoke2 --port 7835 --ws-port 7836
EXIT=0
install exit 0 | added 115 packages in 7s
require exit 0 | {"packageName":"@stratix/service","packageVersion":"0.1.0","contractExports":164,…}
serve health {"status":200,"body":"{\"status\":\"ok\",\"booted\":true,\"version\":\"0.1.0\",\"commit\":null,…}"}
shutdown stillRunning false
listeners left 0
binLink true
```

⇒ 整条链（`npm run pack:server` → `npm install` → `require` → 起服务 → 健康探针 → 杀干净）
在**最终代码状态**上复跑一致为绿。

### 5.4 「为什么这样就算可打包可安装」
1. **可打包**：`npm pack` 的 tarball 里只有 `files` 白名单允许的东西；`pack-manifest.json`
   逐文件记归属与来源 ⇒ 包内容可对账，不是「pack 退出 0 就算数」。
2. **可安装**：在**新建的隔离目录** `/tmp/m2-smoke` 里 `npm install <tarball>` 真实成功
   （`added 115 packages in 1s`），npm 真的解了 tarball、装了 14 个运行时依赖、
   并建出了 `node_modules/.bin/stratix-service` 软链（`binLink: true`）——
   这正是 World 侧以 devDependency 消费它的姿势。
3. **可用**：装完之后 ① `require` 拿到 **164** 个契约导出 + gateway 的
   `app / server / startGatewayService`；② `.bin/stratix-service` 起真实服务，
   `/api/health` 返回 **200** 且 `booted:true`；③ 收尾杀干净、端口监听数归 0。
   ⇒ 「装完能跑」而不是「装完能列出文件」。

### 5.5 烟测过程中踩到并已修掉的两个坑

| 坑 | 现象 | 处置 |
|---|---|---|
| 探针 require 入口时**自动起了服务** | 入口的 standalone 判据是 `STANDALONE_MODE === 'true' \|\| !module.parent`；宿主环境里 `STANDALONE_MODE=true`（worker 沙箱带的）⇒ 被 require 也起服务 ⇒ 探针挂死、并占了默认端口 7524 | 探针在 require 前显式 `process.env.STANDALONE_MODE = 'false'`；bin 包装器改成「置 `STANDALONE_MODE='true'` + require 入口」（**不再**自己调一次 `startGatewayService`）——调两次会并发抢 SQLite 初始化，实测报 `Database not initialized. Call initialize() first.` |
| 打包期幽灵依赖误报 | 仓里有「`require('x')` 四式样」的**说明性注释** ⇒ 不剥注释会把 `'x'` 当运行时依赖并中止打包 | 打包器加注释剥离（跟踪引号状态，URL 里的 `//` 不误伤） |

## 6. 文档缺口（照实列）

| # | 缺口 | 处置 |
|---|---|---|
| G1 | `build:backend` 编译整棵 `src/**`（含 hud/world/electron）⇒ 产物面不隔离 | 报 M2；隔离责任归路径过滤。`tsconfig.build-backend.json` 不在本单写范围 ⇒ 未改 |
| G2 | move manifest 漂移 124 个文件（`git ls-files src` 1928 vs manifest 1804） | 报 M2：过滤前必须重跑 `scripts/repo-split/gen-manifest.mjs` 并同步 `move-manifest.md` |
| G3 | 服务端入口闭包跨到 7 个 `stratix-world` 归属文件 | 报 M2：过滤会删掉它们 ⇒ 拆仓后服务端起不来 ⇒ 必须先改判归属或断边 |
| G4 | `ws` 运行时必需但根 manifest 只声明在 `devDependencies` | 报 M2：server package.json 草案（`docs/repo-split/version-matrix.md` §7.1）要把 `ws` 挪进 `dependencies` |
| G5 | PLAN 说留 server 仓的 `tsconfig.build.json` / `Dockerfile` / `compose.yaml` 本仓没有 | 报 M2 |
| G6 | 「照命令可复现」的服务端构建文档本仓缺失 | **已补**：[`docs/repo-split/server-build.md`](../../../docs/repo-split/server-build.md)（构建 / 启动 / doctor / 打包 / 烟测 五段 + 已知缺口表） |

## 7. 边界自查

- **落点**：新增 `docs/repo-split/server-build.md`、`scripts/repo-split/pack-server.mjs`、
  `scripts/repo-split/smoke-server-pack.mjs`、`scripts/repo-split/server-pack/{package.json.template,README.md}`、
  `reports/design/split-m2/build-face.md`、`reports/weak-model/task_1797643752715_1.md`；
  根 `package.json` **只追加**两条脚本条目（既有条目一字未动）。**`src/**` 零改动。**
- **不碰 owner 实例**：未碰 owner dev 实例的端口（7723/7724/7725）、数据目录（`~/.local/share/stratix`）、
  systemd 单元；本单自用端口 7831/7832（构建产物）与 7833/7834（安装后的包），用后全部释放。
- **进程清理**（贴 ps 证据）：

```text
$ ps -eo pid,ppid,etime,cmd | grep -E "stratix-gateway/index.js|stratix-service" | grep -v grep | grep -v bwrap | grep -v "claude -p"
（无 stratix gateway / stratix-service 残留进程）

$ ss -ltn | grep -E ':(7524|7831|7832|7833|7834) '
（7524/7831/7832/7833/7834 全部释放）
```

- **未 push / 未开 PR / 未 merge**；本单一个 commit（message 含任务号），未 amend。
- **一处越界如实记录**：第一次启动只给了 `DATA_DIR`，服务按继承的 `STRATIX_DATA_DIR`
  在 worker 沙箱的 `execution/data` 下建了 SQLite/注册表文件（该目录是沙箱白名单里的本 worker 可写区，
  **不是 owner 实例的数据目录**）；发现后所有验证都改用 `/tmp/m2-svc-data`，残留文件已清理。
- **未跑全量 jest**（按合同留给父会话收割）。

## 8. 结论

服务端**可独立构建**（exit 0）、**可 headless 启动**（独立端口 + /tmp dataDir，`/api/health` 200 `booted:true`）、
**doctor 0 problem**、**可打成可安装的内部 dev 包**（隔离目录真安装 + 真起服务 + 真健康探针 + 端口释放）。
但**「产物不含 hud/world/electron 面」这条验收不成立**，且 manifest 漂移与 7 条跨归属依赖是 M2 的硬前置 ——
三项缺口（G1/G2/G3）已逐条给出证据与影响，M2 开工前需要先处理。
