# 服务端独立构建面（server build face）—— 照命令可复现的最小文档

> 归属：`docs/repo-split/**`（拆仓 M2 准备① · 任务号 `task_1797643752715_1`）。
> 性质：**口径 + 命令文档**（零代码）。证据见 [`reports/design/split-m2/build-face.md`](../../reports/design/split-m2/build-face.md)。
> 前置阅读：[`move-manifest.md`](move-manifest.md)（归属词表）、[`version-matrix.md`](version-matrix.md)（依赖归属矩阵）。

## 0. 这份文档解决什么

拆仓 M2 之前，服务端「怎么独立构建 / 怎么起 / 怎么打成可安装包」只散落在
`docs/ARCHITECTURE.md`（一行 `npm run build:backend`）与 `package.json` 的脚本名里，
**没有一份「照着敲就能复现」的文档**。本文件补这个缺口：四条命令 + 各自的前置条件与判据。

## 1. 前置

| 项 | 要求 | 取证命令 |
|---|---|---|
| Node | `23.11.1`（`engines`: `>=23.11.0 <24`） | `mise where node@23.11.1` → `/home/hotjp/.local/share/mise/installs/node/23.11.1` |
| npm | `10.9.x` | `npm -v` → `10.9.2` |
| 依赖 | 仓根 `node_modules` 已装（`npm ci`） | `npm run doctor` 的 `Dependency:*` 项 |

**每条 node/npm/npx 命令都带 node 前缀**（不要依赖 shell 当前 PATH 里的其它 node）：

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build:backend
```

## 2. 构建

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build:backend
```

`build:backend` 是四步串（`package.json` 的 `scripts`）：

| 步 | 命令 | 产物 |
|---|---|---|
| 1 | `npm --prefix packages/task-engine run build` | `packages/task-engine/dist/{cjs,esm}` + `dist/build-manifest.json` |
| 2 | `npm --prefix packages/contracts run build` | `packages/contracts/dist/{cjs,esm}` |
| 3 | `tsc -p tsconfig.build-backend.json` | `dist/**`（`.js` + `.d.ts`） |
| 4 | `tsc-alias -p tsconfig.build-backend.json` | 把仓内包别名改写成**包内相对路径** |

**产物形状与两个关键事实**：

- 入口 = `dist/stratix-gateway/index.js`（真机服务就是 `node dist/stratix-gateway/index.js`）。
- 仓内包**不复制进 `dist/`**：它们的产物留在 `packages/*/dist/cjs/`，`dist/` 里的代码用
  **相对路径**引它们（`require("../../packages/contracts/dist/cjs/index.js")`）。
  ⇒ **任何「只拷 `dist/`」的分发方式都会当场 MODULE_NOT_FOUND**（见 §5）。

### 2.1 ⚠️ 现状：`build:backend` **不是** server-only 构建

`tsconfig.build-backend.json` 继承根 `tsconfig.json` 的 `include: ["src/**/*"]` ⇒
**整棵 `src/` 都被编译**，产物里同时有 `dist/hud/`、`dist/world/`、`dist/electron/`。
实测（2026-12-19，本单实测）：`dist` 共 978 个 `.js`，其中按 move manifest 归属
`server` 656 / `stratix-world` 315 / `contracts` 7。

**结论（写给 M2）**：服务端的「产物面隔离」**不来自构建配置，而来自 M2 的路径过滤**
（`git filter-repo --paths-from-file <manifest>`，PLAN 阶段 2）。路径过滤做完之后，
server 仓的 `src/` 里已经没有 hud/world/electron ⇒ 同一个 `build:backend` 自然只出 server 产物。
**本单不改构建配置**（`tsconfig.build-backend.json` 不在本单的写范围内），照实上报。

## 3. 启动（独立端口 + 独立 dataDir）

```bash
mkdir -p /tmp/m2-svc-data /tmp/m2-svc-logs
env PATH="$(mise where node@23.11.1)/bin:$PATH" \
  PORT=7831 WS_PORT=7832 \
  STRATIX_DATA_DIR=/tmp/m2-svc-data STRATIX_LOG_DIR=/tmp/m2-svc-logs \
  node dist/stratix-gateway/index.js
```

| 变量 | 作用 | 不设时的默认 |
|---|---|---|
| `PORT` | HTTP 面 | `7524` |
| `WS_PORT` | 状态同步 WebSocket | `7525` |
| `STRATIX_DATA_DIR` | 数据目录（**绝对路径**，SQLite / 注册表 / 任务工作区） | `DATA_DIR` → `~/.local/share/stratix` |
| `STRATIX_LOG_DIR` | 日志目录 | `~/.local/state/stratix/logs` |

- `STRATIX_DATA_DIR` **优先于** `DATA_DIR`**（`src/app/services/runtime-paths.ts:38-48`）——
  隔离验证时两个都要给，且 `STRATIX_DATA_DIR` 必须是绝对路径（相对路径会抛错）。
- 独立模式（`node dist/stratix-gateway/index.js` 直跑）会**自动起服务**；
  判据是 `process.env.STANDALONE_MODE === 'true' || !module.parent`
  （`dist/stratix-gateway/index.js` 末尾）。**宿主环境里若已经带着 `STANDALONE_MODE=true`**，
  被 `require` 时也会自动起 ⇒ 「只想 require 不想起服务」的探针必须先把它置成非 `'true'`。

### 3.1 活体健康探针

```bash
curl -sS http://127.0.0.1:7831/api/health
# {"status":"ok","booted":true,"version":"0.1.0","commit":"<git sha>","timestamp":...}
```

`/api/health` 是**活体**路由（挂载早于 boot，`booted` 区分启动相位）；`commit` 字段
在打包分发场景会是 `null`（读不到仓根 `package.json`/git 时降级）。

### 3.2 doctor（仓库自检，不是服务健康）

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" \
  DATA_DIR=/tmp/m2-svc-data STRATIX_LOG_DIR=/tmp/m2-svc-logs npm run -s doctor
```

doctor 查的是**开发环境**（Node/npm 版本、必需文件、依赖可解析、lockfile registry、模板、
agent CLI、端口 7523/7524/7525/9222 是否空闲、数据目录），**不**查服务是否在跑；
它的数据目录读 `scripts/runtime-paths.mjs`（只认 `DATA_DIR`，不认 `STRATIX_DATA_DIR`），
⇒ 想让 doctor 也指向隔离目录，要给 `DATA_DIR`。

## 4. 打包（服务端内部 dev 包）

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" \
  node scripts/repo-split/pack-server.mjs --out-dir /tmp/m2-pack
```

产出 `/tmp/m2-pack/stratix-service-0.1.0.tgz`（包名 `@stratix/service`，`private: true`）。
做法与理由见 [`scripts/repo-split/server-pack/README.md`](../../scripts/repo-split/server-pack/README.md)：
**服务端专用 manifest 模板**（不是给根 `package.json` 加 `files`）。

包内容 = 入口的**静态 require 闭包**（`.js` + `.d.ts`）+ 仓内两个包的 `dist/cjs` 产物
+ `bin/stratix-service.js` + `pack-manifest.json`（逐文件归属）。
运行时依赖由闭包**反推**（版本取根 `package.json` 的既有区间），不手抄。

## 5. 隔离安装 + 烟测

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" \
  node scripts/repo-split/smoke-server-pack.mjs \
    --tarball /tmp/m2-pack/stratix-service-0.1.0.tgz \
    --work-dir /tmp/m2-smoke --port 7833 --ws-port 7834
```

三步：`npm install <tarball>`（真安装）→ require 核心面（不起服务）→ 用装好的
`node_modules/.bin/stratix-service` 起服务并探 `/api/health` → 杀干净。

### 5.1 为什么「这样」就算可打包可安装

1. **可打包**：`npm pack` 产出的 tarball 里，`files` 白名单之外的东西一个都没有；
   `pack-manifest.json` 逐文件记归属 ⇒ 包内容可对账（而不是「打包成功」就算数）。
2. **可安装**：在**新建的隔离目录**里 `npm install <tarball>` 成功（npm 真解包、真装依赖、
   真建 `node_modules/.bin/stratix-service` 软链）⇒ 这正是 World 侧以 devDependency 消费它的姿势。
3. **可用**：装完之后 ① `require` 得到 164 个契约导出 + gateway 的 `app/server/startGatewayService`；
   ② `.bin/stratix-service` 起真实服务、`/api/health` 返回 200 且 `booted:true`。
   ⇒ 「装完能跑」而不是「装完能列出文件」。

## 6. 已知缺口（M2 待补，本单只报不改）

| # | 缺口 | 证据 | 影响 |
|---|---|---|---|
| G1 | `build:backend` 编译整棵 `src/**`（含 hud/world/electron） | `dist/` 978 个 `.js` 里 315 个是 `stratix-world` 归属 | 服务端产物面隔离依赖 M2 路径过滤；构建配置本身不隔离 |
| G2 | move manifest **漂移**：`git ls-files src` 1928 个，manifest 只 1804 个（124 个文件无归属条目，其中 26 个落在 World 树内） | `scripts/repo-split/manifest.json` 自述 `counts.total=1804` | 路径过滤按 manifest 走 ⇒ 124 个文件**不会被过滤掉**；M2 过滤前必须重跑生成器 |
| G3 | 服务端入口闭包**跨到 7 个 `stratix-world` 归属文件**（如 `src/world/objects/replay-priority.ts` ← `dist/stratix-gateway/service/storage.js`） | 见 `build-face.md` §3.4 | 路径过滤会**删掉**这些文件 ⇒ 拆仓后服务端起不来 ⇒ 必须先改判归属或断边 |
| G4 | `ws` 被运行时 require（5 处）但根 `package.json` 只声明在 `devDependencies` | 打包器自动标记 `runtimeFromDevDependency` | 发布口径下 `ws` 会缺失 ⇒ M2 的 server package.json 草案要把它挪进 `dependencies` |
| G5 | 没有**服务端仓**的 `tsconfig.build.json` / `Dockerfile` / `compose.yaml`（PLAN 说这些留 server 仓） | 本仓只有 `tsconfig.build-backend.json` | M2 拆仓时补 |
