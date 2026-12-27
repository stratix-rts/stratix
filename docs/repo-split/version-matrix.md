# 双仓 package.json 依赖对齐矩阵（M0-4）

> 角色：试墨（minimax）· 任务号：task_1797510713645_56 · 性质：纯调研文档，零代码改动。
> 事实源：`scripts/repo-split/manifest.json`（M0-2 产出）+ 根 `package.json` + `package-lock.json` + `reports/design/repo-split/PLAN.md`。
> 本文件是双仓 `package.json` 落地的**唯一依据**：后续两仓依赖段以 §7 草案为准，§3 主表的归属列是搬移脚本的判定口径。

## 0. 基点与工作区

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797510713645_56/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797510713645_56
$ git rev-parse HEAD
fad6bb1ea02b4e30ce306751d5327802ae438ea2
```

基点 = 派单时刻 `origin/master` HEAD = `fad6bb1e`，与派单一致。运行期间未执行 `git fetch` / `pull` / `merge` / `rebase`，未 push、未开 PR、未 merge。

## 1. 口径

### 1.1 三列含义

| 列 | 含义 | 判定依据 |
|---|---|---|
| `server` | 该依赖进入 **stratix server 仓**（留守原仓）的 `dependencies` / `devDependencies` | manifest 归属值 `server` 的文件里存在该依赖的 import/require |
| `World` | 该依赖进入 **Stratix World 仓** | manifest 归属值 `stratix-world` 的文件里存在该依赖的 import/require |
| `contracts` | 该依赖进入 **`@stratix/contracts` 包** | manifest 归属值 `contracts` 的 11 个文件里存在该依赖的 import/require |

标记含义：`✔` = 归入该仓/该包；`—` = 不归入；`✔(dev)` = 只进 `devDependencies`（不随生产产物分发）。

### 1.2 归属判定规则（以 manifest 目录映射为准）

PLAN 的归属映射规则：**哪个文件归哪个仓 ⇒ 该文件的 import 依赖归哪个仓**。据此：

1. `src/**` 的归属直接读 `scripts/repo-split/manifest.json` 的 `files[].ownership`（`server` 1192 / `stratix-world` 601 / `contracts` 11）。
2. `src/` 之外的路径按 PLAN「全仓根目录」表判定：
   - 留 server：`packages/`、`bin/`、`plugins/`、`features/`、`pythagora-core/`；根级 `tsconfig.build.json`、`nodemon.json`、`Dockerfile`、`compose.yaml`。
   - 留 World：`assets/`、`public/`、`spike/`、`tools/`、`vendor/pixelfx/`、`texture-previews/`；根级 `index.html`、`vite.config.ts`、`tsconfig.app.json`、`tsconfig.electron.json`、`electron.config.json`、`playwright.config.ts`。
   - 按验收边界拆分：`tests/`、`e2e-tests/`、`scripts/`、`fixtures/`。
3. 「拆分」桶在本表里的落地口径（与 PLAN 阶段 1 逐条对齐）：
   - `tests/{agent-platform,runtime,stratix-agent,stratix-core,stratix-data-store,stratix-database,stratix-gateway,stratix-openclaw-adapter,stratix-orchestration}` → **server**；
   - `tests/{asset-pipeline,texture-management}`、`tests/e2e/**`、`e2e-tests/{demo-flow,lobby-empty-card,m0-project-context,m1-instance-switch,m2-end-to-end,perf-baseline,play-layer,qa-full-flow,session-domain}` → **World**（UI 验收面）；
   - `tests/golden-frames/**`、`tests/utils/visual-diff.ts` → **World + 跨仓**（PLAN 阶段 3：contracts golden frames 两仓各跑）；
   - `scripts/{stratix-*,sac-*,detect-agents.ts,dsh-endpoint-smoke.ts,migrate-*,rehearse-*,verify-*,smoke-*,start-gateway-verified.mjs,restart-backend.sh,runtime-paths.mjs}` → **server**；
   - `scripts/{bundle-electron.js,fix-electron-require.js,bake-fx-release.ts,check-hud-*,generate-*,demo-mode-m0-acceptance.ts,measure-unit-state-latency.cjs,probe-lpc-composition.ts,render-textures.ts,setup-*.sh}` → **World**（PLAN 阶段 1「World 脚本」清单）。

### 1.3 canonical grep 模板（每条依赖的命中数都可复算）

```bash
# C1：代码 import / require 命中数（本文主表「命中」列的来源）
git grep -I -n -E "(from|import|require)[[:space:]]*\(?[[:space:]]*['\"]<DEP>['\"/]" \
  -- src packages tests e2e-tests scripts tools bin \
     jest.config.js .eslintrc.cjs vite.config.ts playwright.config.ts \
     electron.config.json nodemon.json tsconfig.json tsconfig.app.json \
     tsconfig.electron.json tsconfig.build.json tsconfig.test.json \
     tsconfig.node.json tsconfig.paths.json tsconfig.eslint.json | wc -l
```

- `@types/X` 一律按其运行时包 `X` 计数（类型包本身没有 import 形态）。
- 命中数为 0 **不等于**「没在用」：配置字符串引用（`ts-jest`、eslint 全家、`@types/node`）与 CLI 脚本引用（`nodemon`、`ts-node`、`tsc-alias`、`electron-builder`）需要按 §1.4 的 C2 再核一遍，本表对每一处都单列了理由与佐证命令。
- 逐条 74 行的命中数见**附录 A**；零命中依赖的二次核实见**附录 B**。

### 1.4 引用形态的第二次核实（C2）

```bash
# C2：配置 / 脚本级字符串引用（剔除注释行，排除 package-lock.json）
git grep -I -n -F "<DEP>" -- '*.json' '*.cjs' 'jest.config.js' '.eslintrc.cjs' \
  'vite.config.ts' 'playwright.config.ts' 'nodemon.json' 'package.json' \
  ':!package-lock.json'
```

## 2. 共享面速览

一眼看清「哪些依赖会被两仓或三仓同时装」，这是 §4 对齐决策与 §6 工具链裁法的输入：

| 共享范围 | 依赖 | 条数 |
|---|---|---:|
| 三仓共享（server + World + contracts） | `typescript`、`jest`、`ts-jest`、`@types/jest`、`@types/node` | 5 |
| server + World 共享 | `express`、`@types/express`、`cors`、`@types/cors`、`fs-extra`、`@types/fs-extra`、`ws`、`@types/ws`、`electron`、`tsc-alias`、`better-sqlite3`、`@types/better-sqlite3`、`@jest/globals`、`eslint`、`@typescript-eslint/parser`、`@typescript-eslint/eslint-plugin`、`eslint-plugin-import`、`eslint-import-resolver-typescript` | 19 |
| contracts + server 共享 | `mitt` | 1 |
| contracts 三仓传递 | `@stratix-rts/task-engine` | 1 |
| World + 跨仓 golden frames | `pixelmatch`、`@types/pixelmatch`、`pngjs` | 3 |

**共享依赖一律去掉 `^` 改精确钉版**，理由见 §4.1。

## 3. 主表：根 package.json 全部依赖逐条归属决策

本节共 **74 行** = `dependencies` 35 行 + `devDependencies` 39 行，与根 `package.json` 条数一致（复算命令见附录 A 末行）。**表格行数 = 根依赖条数 = 74。**

### 3.1 dependencies（35 条）

| 依赖名 | 现版本 | server | World | contracts | 决策与理由 |
|---|---|---|---|---|---|
| `@anthropic-ai/sdk` | `^0.78.0` | ✔ | — | — | 仅 `src/agent-platform/providers/adapters/anthropic.ts` 1 处；agent-platform 整目录留守 server，World 无适配器需求。 |
| `@langchain/anthropic` | `^1.3.24` | ✔ | — | — | `adapters/anthropic.ts` 1 处，同属 server。 |
| `@langchain/core` | `^1.1.33` | ✔ | — | — | agent-platform 4 处（`orchestration/state.ts`、`providers/{adapters/base,registry,types}.ts`）。 |
| `@langchain/google-genai` | `^2.1.26` | ✔ | — | — | `adapters/google.ts` 1 处。 |
| `@langchain/langgraph` | `^1.2.3` | ✔ | — | — | agent-platform 2 处。 |
| `@langchain/ollama` | `^1.2.6` | ✔ | — | — | `adapters/ollama.ts` 1 处。 |
| `@langchain/openai` | `^1.3.0` | ✔ | — | — | agent-platform 5 处。 |
| `@modelcontextprotocol/sdk` | `^1.29.0` | — | — | — | **全仓零 import**：MCP 由 `src/stratix-gateway/mcp/` 自研 JSON-RPC 实现。两仓均不装，建议随拆仓单从根依赖删除（附录 B 有全仓扫描命令）。 |
| `@noble/ed25519` | `^3.1.0` | ✔ | — | — | `src/stratix-gateway/openclaw/ServerDeviceIdentityManager.ts` 1 处（设备身份签名，服务端语义）。 |
| `@stratix-rts/task-engine` | `file:packages/task-engine` | ✔ `0.1.0` | ✔ `0.1.0` | ✔ `0.1.0` | 144 处（server 101 / World 6 / contracts 25 / task-engine 包内 12）。三方都依赖：源码留 server 并发包，contracts 精确依赖它，World 精确消费。发包后 `file:` 改 registry 精确版。详见 §5。 |
| `@types/handlebars` | `^4.1.0` | ✔(dev) | — | — | handlebars 的类型；handlebars 仅 server 用 2 处。**顺带修正**：现状误放在 `dependencies`，草案统一归 `devDependencies`。 |
| `@types/lodash-es` | `^4.17.12` | — | — | — | `lodash-es` 零 import（0 处），类型包同样零引用。与 `lodash-es` 同批删除。 |
| `axios` | `^1.13.5` | ✔ | — | — | server 7 处 + `tests/stratix-openclaw-adapter/adapters.test.ts` 1 处（PLAN 明确留 server）。 |
| `chokidar` | `^3.6.0` | ✔ | — | — | `src/stratix-gateway/lra/LRAService.ts` 1 处。 |
| `cors` | `^2.8.6` | ✔ `2.8.6` | ✔(dev) `2.8.6` | — | server 运行时 1 处（`stratix-gateway/index.ts`）+ World e2e 起真服务进程 2 处（`e2e-tests/{perf-baseline,qa-full-flow}/perf-service-process.ts`）。server 进 dependencies，World 进 devDependencies，同版钉死。 |
| `dompurify` | `^3.4.17` | — | ✔ | — | 仅 `src/hud/lib/markdown.ts` 1 处（World）。server 无引用。 |
| `dotenv` | `^16.4.5` | ✔ | — | — | `src/stratix-gateway/index.ts` 1 处。 |
| `esbuild` | `^0.28.0` | — | ✔(dev) | — | 仅 `scripts/bundle-electron.js` 1 处；PLAN 把该脚本列入 World 脚本清单。 |
| `express` | `^5.2.1` | ✔ `5.2.1` | ✔(dev) `5.2.1` | — | server 54 处（gateway + app services）；World 3 处测试夹具（`src/app/__tests__/{atlas-gateway-port,team-plan-client}.test.ts`、`src/hud/__tests__/task-board-real-data.test.ts`）+ e2e 2 处。server 进 dependencies，World 进 devDependencies，同版钉死。 |
| `fs-extra` | `^11.3.4` | ✔ `11.3.4` | ✔ `11.3.4` | — | server 13 处（database / data-store / core）+ World 1 处（`src/electron/main.ts`）。两仓共享 → 精确钉死。 |
| `handlebars` | `^4.7.8` | ✔ | — | — | `stratix-agent` 2 处（`core/HandlebarsPromptEngine.ts`、`templates/helpers/index.ts`）。 |
| `highlight.js` | `^11.11.1` | — | — | — | 零 import；只出现在 `vite.config.ts:431` 的 manualChunks 命名条件 `id.includes('highlight.js')`。markdown 渲染已不依赖它。删除时同步删该条件。 |
| `http-proxy-middleware` | `^3.0.5` | — | — | — | 零 import（gateway 用自研 WS 转发与 `ws` 客户端）。两仓均不装。 |
| `lodash-es` | `^4.17.23` | — | — | — | 零 import。删除。 |
| `lowdb` | `^7.0.1` | — | — | — | 零 import；只出现在 3 处「名单」：`jest.config.js` 的 `transformIgnorePatterns`、`vite.config.ts` 的 `optimizeDeps.exclude`、`src/architecture/law-scanner.ts` 的外部依赖白名单。删除时同步清这 3 处。 |
| `marked` | `^15.0.12` | — | ✔ | — | `src/hud/lib/markdown.ts` 1 处（与 `dompurify` 同文件）。 |
| `marked-highlight` | `^2.2.3` | — | — | — | 零 import；markdown 走 marked 原生渲染。删除。 |
| `mitt` | `^3.0.1` | ✔ `3.0.1` | — | ✔ `3.0.1` | contracts 1 处（`src/core/bus.ts`，是包内**运行时** import）+ server 2 处（`stratix-core/StratixEventBus.ts`、`stratix-orchestration/zone/ZoneCoordinatorEvents.ts`）。contracts 进 dependencies 随包发布，server 进 dependencies，同版钉死。 |
| `module-alias` | `^2.3.4` | — | — | — | 零 import（连 `module-alias/register` 也没有）。删除。 |
| `openai` | `^6.25.0` | ✔ | — | — | `src/stratix-agent/core/LLMConnector.ts` 1 处。 |
| `phaser` | `^3.90.0` | — | ✔ | — | World 38 处（`src/world`、`src/hud`、`src/app/{main,dev,fx}`）+ `e2e-tests` 2 处；server 0 处。World 独占渲染栈；PLAN 明令 contracts 不得带 Phaser 类型。 |
| `sql.js` | `^1.14.1` | ✔ | — | — | server 4 处（`stratix-database/sqlite-adapter.ts`、`app/services/task-workspace-reclaim-cli.ts`）+ server 脚本 3 处（`scripts/lib/sac-db.mjs`、`sac-workspace-gc.mjs`、`stratix-ledger.mjs`）。 |
| `tsconfig-paths` | `^4.2.0` | — | — | — | 零 import（路径别名由 `tsc` paths + `tsc-alias` 承担）。删除。 |
| `vue` | `^3.5.28` | — | ✔ | — | 全仓唯一 `.vue` 是 `src/stratix-nocodb/NocoDBViewer.vue`（server，1 处），但它**无任何 import 点**（孤儿）且依赖的 `StratixModal`/`StratixButton` 已随 legacy 删除，server 编译链也不含 `.vue`（`tsconfig.build.json` 排除 `*.vue`）。真正需要 vue 的是 World：`@vitejs/plugin-vue` 的 peerDependency（lock 里 peerDependencies = `{vite:…, vue:"^3.2.25"}`）。故归 World。 |
| `zod` | `^4.3.6` | ✔ | — | — | server 3 处（`src/stratix-core/schemas/index.ts`）。world-sync 协议用手写类型守卫（`isWorldSyncMessage` 等），不引 zod；contracts 同样不引（避免契约面膨胀）。 |

### 3.2 devDependencies（39 条）

| 依赖名 | 现版本 | server | World | contracts | 决策与理由 |
|---|---|---|---|---|---|
| `@electron/rebuild` | `^4.0.3` | — | — | — | 零引用（原生重建由 electron-builder 自带链完成）。删除。 |
| `@jest/globals` | `^29.7.0` | ✔ `29.7.0` | ✔ `29.7.0` | — | server 1 + World 1 + `tests/setup.ts` 1。共享 → 精确钉死。 |
| `@playwright/test` | `^1.58.2` | — | ✔ `1.58.2` | — | 53 处：`tests/e2e/*.spec.ts` 44 + `tests/utils` 2 + `tests/golden-frames` 1 + `tests/texture-management` 1 + `e2e-tests/play-layer/capture.ts` 1 + `playwright.config.ts` 1 + `scripts/check-hud-island-layout.mjs` 1 + `src/hud/theme/__tests__/*` 2。UI e2e 全在 World。 |
| `@types/better-sqlite3` | `^7.6.13` | ✔ | ✔ | — | 测试面：`tests/stratix-database/helpers/TestDatabase.ts`（server）+ `tests/e2e/scripts/clean-test-data.ts`（World）。两仓 devDep。 |
| `@types/chokidar` | `^1.7.5` | ✔ | — | — | chokidar 仅 server 用。 |
| `@types/cors` | `^2.8.19` | ✔ | ✔(dev) | — | 同 `cors` 分布（server 1 + World e2e 2）。 |
| `@types/express` | `^5.0.6` | ✔ | ✔(dev) | — | 同 `express` 分布（server 54 + World 3 + e2e 2）。 |
| `@types/fs-extra` | `^11.0.4` | ✔ | ✔ | — | 同 `fs-extra` 分布（server 13 + World 1）。 |
| `@types/jest` | `^29.5.14` | ✔ `29.5.14` | ✔ `29.5.14` | ✔ `29.5.14` | `jest.config.js` 的 `import('jest').Config` 类型注 + `packages/task-engine/jest.config.cjs` + `tsconfig.test.json` 的 `types:["jest","node"]`。三仓都有 jest 配置 → 三仓 devDep，同版。 |
| `@types/js-yaml` | `^4.0.9` | ✔ | — | — | `scripts/generate-agency-agents-json.ts` 1 处（该脚本随 server）。 |
| `@types/node` | `^20.19.33` | ✔ `20.19.33` | ✔ `20.19.33` | ✔ `20.19.33` | TS 全局类型（`tsconfig.test.json` 的 `types:["jest","node"]`），无 import 形态故 C1 计 0。⚠️ 类型停在 20 而运行时是 Node 23.11.1 —— 见 §6.1 风险与 §8。 |
| `@types/pixelmatch` | `^5.2.0` | — | ✔ | — | 视觉对账：`tests/utils/visual-diff.ts` + `tests/golden-frames/compare.mjs`（跨仓 golden frames，两仓各跑）。 |
| `@types/sql.js` | `^1.4.11` | ✔ | — | — | 同 `sql.js` 分布（server 4 + server 脚本 3）。 |
| `@types/supertest` | `^7.2.0` | ✔ | — | — | supertest 9 处全 server。 |
| `@types/ws` | `^8.18.1` | ✔ | ✔ | — | ws 类型；server 5 + World/e2e 5。共享 → 钉死。 |
| `@typescript-eslint/eslint-plugin` | `^6.19.0` | ✔ `6.21.0` | ✔ `6.21.0` | — | `.eslintrc.cjs` 的 `plugins:['@typescript-eslint']` + `plugin:@typescript-eslint/recommended`。两仓各持一份 ESLint 配置 → 精确钉死。 |
| `@typescript-eslint/parser` | `^6.19.0` | ✔ `6.21.0` | ✔ `6.21.0` | — | `.eslintrc.cjs` 的 `parser:'@typescript-eslint/parser'`。同上。 |
| `@vitejs/plugin-vue` | `^6.0.5` | — | ✔ | — | `vite.config.ts:2` 的 `import vue from '@vitejs/plugin-vue'` —— vite 配置加载即执行，World 必须装（它也是 vue 的 peer 宿主）。 |
| `@vue/test-utils` | `^2.4.6` | — | — | — | 零引用；HUD 是 Web Components + Phaser，不是 Vue 组件体系。删除。 |
| `better-sqlite3` | `^12.1.0` | ✔ `12.9.0` | ✔ `12.9.0` | — | 原生模块：`tests/stratix-database/helpers/TestDatabase.ts`（server）+ `tests/e2e/scripts/clean-test-data.ts`（World）。ABI 敏感 → 精确钉死。 |
| `concurrently` | `^9.2.1` | — | — | — | 零引用（并发编排由 `scripts/dev.mjs` 自研实现）。删除。 |
| `electron` | `^33.4.11` | ✔(dev) `33.4.11` | ✔ `33.4.11` | — | server 侧只有**类型 + 惰性 require**（`typeof import('electron')` + try/catch 的 `require(electronModule)`，见 `app/services/copilot-credential-store.ts`、`stratix-gateway/api/apiKeyStore.ts`），生产 server 不打包 Electron → server 只进 devDependencies；World 是运行时依赖（`src/electron/{main,preload}.ts`）。Electron 主版本两仓必须一致（preload/ABI）→ 精确钉死。 |
| `electron-builder` | `^26.8.1` | — | ✔ | — | 只在根 `package.json` 的 `electron:build` 脚本里出现；打包链随 World（`electron.config.json` 归 World）。 |
| `eslint` | `^8.56.0` | ✔ `8.57.1` | ✔ `8.57.1` | — | 根 `.eslintrc.cjs`（eslintrc 格式，只有 ESLint 8 支持）。两仓各持一份 → 精确钉死。 |
| `eslint-import-resolver-typescript` | `^4.4.4` | ✔ `4.4.4` | ✔ `4.4.4` | — | `.eslintrc.cjs` 的 `settings['import/resolver'].typescript` 隐式引用。共享 → 钉死。 |
| `eslint-plugin-import` | `^2.32.0` | ✔ `2.32.0` | ✔ `2.32.0` | — | `.eslintrc.cjs` 的 `plugins:['import']` + `plugin:import/recommended`。共享 → 钉死。 |
| `jest` | `^29.7.0` | ✔ `29.7.0` | ✔ `29.7.0` | ✔ `29.7.0` | 根 `jest.config.js` + `packages/task-engine/jest.config.cjs`（task-engine 包内 devDep 已与根**完全同版**，是仓内已有的对齐先例）。三仓共享 → 钉死。 |
| `jest-environment-jsdom` | `^29.7.0` | — | ⚠️ 按需 | — | C1 零命中；当前 `jest.config.js` 是 `testEnvironment:'node'`，HUD 测试用 node 环境 + 手工挂 JSDOM。**建议暂不装**，World 若迁 DOM 测试再按需引入。 |
| `nodemon` | `^3.1.14` | ✔ | — | — | 根脚本 `dev:backend` + `nodemon.json`（gateway 热重载）。server devDep。 |
| `pixelmatch` | `^7.1.0` | — | ✔ `7.1.0` | — | `tests/utils/visual-diff.ts` + `tests/golden-frames/compare.mjs`。World + 跨仓 → 钉死。 |
| `pngjs` | `^7.0.0` | — | ✔ `7.0.0` | — | 同上 2 处 + `tools/texture-generator/generate-textures.js` 1 处（World）。 |
| `supertest` | `^7.2.2` | ✔ | — | — | server 9 处（gateway 路由测试 + app services 测试）。 |
| `ts-jest` | `^29.4.6` | ✔ `29.4.6` | ✔ `29.4.6` | ✔ `29.4.6` | `jest.config.js` 的 `transform:{'^.+\\.[tj]s$':['ts-jest',{…}]}`（配置引用，无 import 形态）。三仓共享 → 钉死。 |
| `ts-node` | `^10.9.2` | ✔ | — | — | 根脚本 `prepare` / `templates:generate`（`scripts/generate-agency-agents-json.ts`）。server devDep。 |
| `tsc-alias` | `^1.8.16` | ✔ `1.8.16` | ✔ `1.8.16` | — | 构建期路径改写：server `build:backend`（tsc + tsc-alias），World `build:electron`（tsc -p tsconfig.electron.json + tsc-alias）。共享 → 钉死。 |
| `tsx` | `^4.21.0` | ✔ | — | — | `bin/stratix-mcp.js` 1 处 + `scripts/` 内大量脚本（tsx 是仓内脚本主力运行器）。server devDep。 |
| `typescript` | `^5.3.3` | ✔ `5.9.3` | ✔ `5.9.3` | ✔ `5.9.3` | contracts 2 处（`architecture/command-parity.ts`、`architecture/law-scanner.ts`，用 TS 编译器 API 做 AST 扫描）+ server 1 + World 3 + `scripts/dead-code-scan.ts` 1。三仓共享 → 精确钉死 5.9.3（= lock 实装版）。 |
| `vite` | `^7.3.1` | — | ✔ | — | `vite.config.ts` + `e2e-tests/perf-baseline` 4 处 + `tests/{asset-pipeline,e2e,golden-frames}` 4 处 + `e2e-tests/{play-layer,qa-full-flow}` 2 处。World 构建链独占。 |
| `ws` | `^8.20.0` | ✔ `8.23.1` | ✔ `8.23.1` | — | server 5 处（gateway websocket / openclaw 代理）+ World 与 e2e 5 处（`tests/golden-frames/fixture-server.mjs`、`scripts/smoke-world-sync.ts`、`scripts/measure-unit-state-latency.cjs`、`e2e-tests/lobby-empty-card/probe-snapshot.mjs`）。共享 → 钉死。 |

## 4. 多仓共用依赖的对齐决策

### 4.1 统一策略：共享依赖一律精确钉版（去掉 `^`）

**决策**：§2 列出的 29 条共享依赖，在两仓/三仓的 `package.json` 里写成**精确版本**（如 `"typescript": "5.9.3"`），不再用 `^`。

**理由**：

1. **两仓各自持有独立 lockfile**。`^` 范围在两次独立 `npm install` 时会解析到不同版本；Electron 主版本、`better-sqlite3` 这类原生模块一旦漂移，症状是「装得上、跑不起来」，且没有跨仓信号源。
2. **漂移在当前单仓就已经发生**（附录 C 有逐条实测）：`typescript` 声明 `^5.3.3` 实装 `5.9.3`（差 6 个 minor）、`@typescript-eslint/*` 声明 `^6.19.0` 实装 `6.21.0`、`electron-builder` 声明 `^26.8.1` 实装 `26.18.0`、`openai` 声明 `^6.25.0` 实装 `6.32.0`、`axios` 声明 `^1.13.5` 实装 `1.21.1`。双仓会把这种「每次安装都可能变一点」放大成两仓不一致。
3. **共享依赖的升级必须是双仓同一次提交的事件**，而不是 npm 解析器的自由裁量。钉死后，升级动作 = 改两个 `package.json` + 各自更新 lockfile + 跑一致性门。

**非共享依赖**（只装在一仓的）保留 `^` 范围：单仓独占的依赖漂移只影响一仓，可由该仓单独决策与回滚。

### 4.2 不提升为 workspace 根，也不升为 peerDependencies

| 方案 | 结论 | 理由 |
|---|---|---|
| workspace 根（npm workspaces / pnpm workspace） | **否决** | 拆仓的物理目标是 filter-repo 拆成两个独立仓库、各自独立 CI 与独立发布（PLAN 阶段 2/3）。workspace 要求两仓仍在同一 `node_modules` 树里，与「双仓独立发布 + 独立 lockfile」直接冲突；也会让 §4.1 的精确钉版失去意义（workspace 协议下版本由根统一解算）。 |
| 提升为 peerDependencies | **仅用于插件边界** | peer 的语义是「宿主提供、插件声明期望范围」。两仓是应用而非插件宿主，把共享依赖写成 peer 会把版本责任推给不存在的宿主。跨仓共享的机制是 **npm 包**（`@stratix/contracts`、`@stratix-rts/task-engine`），而不是 workspace 协议。peer 只保留给 `plugins/dsh-bridge` 这类真正的插件包。 |
| 精确钉版（dependencies） | **采纳** | 共享依赖进各自 `dependencies` / `devDependencies`，版本写死。 |

### 4.3 共享依赖逐条钉版表

| 依赖 | 出现在 | 现声明 | lock 实装 | 对齐决策 | 理由 |
|---|---|---|---|---|---|
| `typescript` | 三仓 | `^5.3.3` | `5.9.3` | 精确 `5.9.3` | 三仓都编译；contracts 用 TS 编译器 API，消费方 TS 版本不得低于产出方。 |
| `@types/node` | 三仓 | `^20.19.33` | `20.19.33` | 精确 `20.19.33` | 全局类型，三仓都要。⚠️ 版本滞后运行时，见 §6.1。 |
| `jest` | 三仓 | `^29.7.0` | `29.7.0` | 精确 `29.7.0` | task-engine 包内已同版，天然对齐基线。 |
| `ts-jest` | 三仓 | `^29.4.6` | `29.4.6` | 精确 `29.4.6` | 必须与 jest 同批升级。 |
| `@types/jest` | 三仓 | `^29.5.14` | `29.5.14` | 精确 `29.5.14` | 同上。 |
| `@jest/globals` | server + World | `^29.7.0` | `29.7.0` | 精确 `29.7.0` | 测试全局导入。 |
| `eslint` | server + World | `^8.56.0` | `8.57.1` | 精确 `8.57.1` | eslintrc 格式仅 ESLint 8 可用；两仓 lint 规则须同版本才可比。 |
| `@typescript-eslint/parser` | server + World | `^6.19.0` | `6.21.0` | 精确 `6.21.0` | 与 eslint 8 配套。 |
| `@typescript-eslint/eslint-plugin` | server + World | `^6.19.0` | `6.21.0` | 精确 `6.21.0` | 与 parser 同版本。 |
| `eslint-plugin-import` | server + World | `^2.32.0` | `2.32.0` | 精确 `2.32.0` | `import/order` 等规则两仓一致。 |
| `eslint-import-resolver-typescript` | server + World | `^4.4.4` | `4.4.4` | 精确 `4.4.4` | 与 parser 同版本配套。 |
| `fs-extra` | server + World | `^11.3.4` | `11.3.4` | 精确 `11.3.4` | 两仓都直接 import。 |
| `@types/fs-extra` | server + World | `^11.0.4` | `11.0.4` | 精确 `11.0.4` | 同上。 |
| `express` | server(runtime) + World(dev) | `^5.2.1` | `5.2.1` | 精确 `5.2.1` | Express 5 的路径/中间件语义两仓都要一致（World 测试夹具起真服务）。 |
| `@types/express` | server + World | `^5.0.6` | `5.0.6` | 精确 `5.0.6` | 同上。 |
| `cors` | server(runtime) + World(dev) | `^2.8.6` | `2.8.6` | 精确 `2.8.6` | World e2e 起真服务进程需要同一份 CORS 行为。 |
| `@types/cors` | server + World | `^2.8.19` | `2.8.19` | 精确 `2.8.19` | 同上。 |
| `ws` | server + World | `^8.20.0` | `8.23.1` | 精确 `8.23.1` | world-sync 协议帧编码在两端必须一致。 |
| `@types/ws` | server + World | `^8.18.1` | `8.18.1` | 精确 `8.18.1` | 同上。 |
| `electron` | server(dev) + World | `^33.4.11` | `33.4.11` | 精确 `33.4.11` | preload 与主进程的 ABI 硬约束，主版本不可漂。 |
| `tsc-alias` | server + World | `^1.8.16` | `1.8.16` | 精确 `1.8.16` | 两仓构建都要路径改写，行为须一致。 |
| `better-sqlite3` | server + World | `^12.1.0` | `12.9.0` | 精确 `12.9.0` | 原生模块，ABI 敏感；跨仓测试要与 server 同版驱动。 |
| `@types/better-sqlite3` | server + World | `^7.6.13` | `7.6.13` | 精确 `7.6.13` | 同上。 |
| `pixelmatch` | World + 跨仓 | `^7.1.0` | `7.1.0` | 精确 `7.1.0` | 跨仓 golden frames 的像素判据，算法版本不同会改变比对结论。 |
| `@types/pixelmatch` | World + 跨仓 | `^5.2.0` | `5.2.6` | 精确 `5.2.6` | 同上。 |
| `pngjs` | World + 跨仓 | `^7.0.0` | `7.0.0` | 精确 `7.0.0` | 同上。 |
| `mitt` | contracts + server | `^3.0.1` | `3.0.1` | 精确 `3.0.1` | contracts 的 `core/bus.ts` 运行时依赖；server 侧事件总线必须与契约包同版。 |
| `@stratix-rts/task-engine` | 三仓 | `file:packages/task-engine` | `0.1.0` | 精确 `0.1.0`（registry） | 见 §5。 |

### 4.4 版本一致性门（CI 强制）

新增 `scripts/check-version-parity.mjs`（**server 仓持有**，因为 contracts/task-engine 也在 server）：

1. 读取本仓 `package.json` 与对端仓 `package.json`（跨仓 CI 里通过 checkout 或参数传入）。
2. 比对 §4.3 表中的 29 条共享依赖：**存在性**（该装的必须都装）+ **版本字符串完全相等**。
3. 任一不一致 → 退出码非 0，CI 失败，错误信息直接打印「依赖 X：server=a，World=b」。
4. 同时校验 `.nvmrc` / `.mise.toml` / `LICENSE` 三件在两仓一致（PLAN 阶段 1「根配置」明确要求）。

## 5. `@stratix/contracts` 与 `@stratix-rts/task-engine` 的相互依赖声明

### 5.1 现状事实（可复核）

| 事实 | 证据 |
|---|---|
| `@stratix-rts/task-engine` 当前 `private: true`，**不可发布** | `packages/task-engine/package.json` 第 4 行 |
| `@stratix-rts/task-engine` 运行时**零依赖** | `git grep "from '" -- packages/task-engine/src` 只命中相对路径 |
| `@stratix-rts/task-engine` 的 4 个 devDep 与根**完全同版** | jest `^29.7.0` / ts-jest `^29.4.6` / @types/jest `^29.5.14` / typescript `^5.3.3` |
| contracts → task-engine **单向依赖** | `src/core/types.ts`（contracts）从 `@stratix-rts/task-engine` import 22 个类型符号并 re-export `MAX_SELECTION_SIZE` |
| task-engine → contracts **无依赖** | task-engine 源码无任何外部 import |
| contracts 内部依赖 | `src/core/bus.ts` import `mitt`（运行时）；`src/architecture/{command-parity,law-scanner}.ts` import `typescript`（构建期 AST 扫描，公开签名不泄漏 `ts.` 类型，可作 devDep） |
| contracts 内部有路径别名 | `src/stratix-gateway/api/websocket/world-sync/protocol.ts:26` 为 `import type {…} from '@/core/types'` → **打包时必须改写为相对路径或包内路径**，否则 `npm pack` 产物的 `.d.ts` 指向不存在的别名 |

### 5.2 逐条声明

**A. `@stratix-rts/task-engine`（包）**

| 字段 | 取值 | 理由 |
|---|---|---|
| `private` | **删除该字段** | 现为 `true`，npm publish 会被拒；PLAN 阶段 4 要求 task-engine 先行发包。 |
| `version` | `0.1.0`（发版起按 SemVer：破坏性升 major） | 破坏性类型/wire 变化升 major，additive 升 minor，守卫/文档修复升 patch（PLAN「客户端—服务端版本兼容矩阵」）。 |
| `dependencies` | **保持为空** | 运行时零依赖，独立可发。 |
| `peerDependencies` | **不设** | 见 §5.3 的无环论证。 |
| `peerDependenciesMeta` | **不设** | 同上。 |
| `devDependencies` | `jest 29.7.0`、`ts-jest 29.4.6`、`@types/jest 29.5.14`、`typescript 5.9.3` | 与根/两仓**完全同版**（现状已同版，改为精确钉版），由版本一致性门校验。 |
| `exports` | 保留 `.` 的 `types/import/require` 三入口 + `./package.json` | 双格式（cjs + esm）已产出；dist manifest 校验脚本 `scripts/write-dist-manifest.mjs` 保留。 |

**B. `@stratix/contracts`（包）**

| 字段 | 取值 | 理由 |
|---|---|---|
| `dependencies` | `{"@stratix-rts/task-engine": "0.1.0", "mitt": "3.0.1"}` | ① task-engine：contracts 的 `.d.ts` 直接 re-export 其类型，消费方装 contracts 即自动获得 task-engine，**精确钉版**（禁 `^`）防止类型面漂移无声进入契约；② mitt：`core/bus.ts` 的运行时 import，必须随包发布。 |
| `peerDependencies` | **空** | contracts 是被依赖方，不是宿主。 |
| `devDependencies` | `typescript 5.9.3`、`@types/node 20.19.33`、`jest 29.7.0`、`ts-jest 29.4.6`、`@types/jest 29.5.14` | 构建期（TS 编译器 API 扫 AST）+ 包内 3 个测试文件（`architecture-laws.test.ts`、`command-parity.test.ts`、`protocol.test.ts`）。 |
| 打包前置条件 | ① 消除 `@/*` 别名（protocol.ts 的 `@/core/types` 改为相对路径）；② 排除 `src/electron`、`src/hud`、`src/world` 等 World 侧文件；③ `npm pack` 后安装烟测 | PLAN「包的边界」：contracts 不得 import Electron / DOM / Phaser / Express / SQLite / Node IO。 |

**C. 两个消费仓（server / World）**

| 字段 | 取值 | 理由 |
|---|---|---|
| `dependencies["@stratix/contracts"]` | 精确钉版（如 `"0.1.0"`） | 不用 caret；不用 `workspace:*`（双仓物理分离后 workspace 协议不可用）。 |
| `dependencies["@stratix-rts/task-engine"]` | 精确钉版 `"0.1.0"` | 即使 contracts 会传递带来，显式声明可避免幽灵依赖，且 World 的 HUD 直接 import task-engine 类型（6 处）。 |
| `peerDependencies` | **不设** | 两仓是应用，不是插件宿主。 |

### 5.3 为什么不用 peerDependencies 表达这层关系

1. **无环约束**：contracts → task-engine 是单向的。若 task-engine 反过来声明 `peerDependencies: {"@stratix/contracts": "*"}`，而 contracts 又 `dependencies` 钉死 task-engine，就形成 npm 层面的循环依赖（peer 必被宿主满足 → 宿主必须装 contracts → contracts 必须装 task-engine → task-engine 要 contracts），安装期即报错或产生幽灵依赖。
2. **peer 的语义是「宿主提供」**：此处提供方是 npm registry 上的包本身，不是宿主，所以用 `dependencies` + 精确钉版是正确表达。
3. **反向需求出现时的唯一正确做法**（写入规约，供后续单遵循）：
   - 若 task-engine 将来需要 contracts 的类型，**不得**用 peer 反向声明；
   - 正确做法是把共享类型**下沉**到 task-engine（或新建只含 DTO、不含 task 域类型的 `@stratix/contracts`），保持单向；
   - 本单不引入任何反向依赖。

### 5.4 发布与消费顺序（PLAN 阶段 4，本单只声明不执行）

```
@stratix-rts/task-engine (0.1.0)  →  @stratix/contracts (0.1.0)  →  server  →  World
```

1. server 仓先发 task-engine（RC → 正式版），跑通包内测试 + `npm pack` 安装烟测；
2. 再发 contracts（依赖 task-engine 精确版），两仓 CI 跑同一份 golden frames；
3. server 消费 contracts 精确版并发版；
4. World 的 lockfile 精确指向 contracts 版本，跑 N/N-1 兼容矩阵后发版；
5. 任一方回退只退 lockfile / dist-tag，**不 unpublish 已发的 contracts**。

## 6. 关键工具链版本对齐方案（TS / jest / eslint / electron）

### 6.1 TypeScript

| 项 | 现在从哪读 | 拆后谁说了算 | 不一致时怎么裁 |
|---|---|---|---|
| 编译器版本 | 根 `package.json` devDeps `typescript: ^5.3.3`（lock 实装 `5.9.3`） | **server 仓**（contracts/task-engine 都在 server，先定版） | 消费方 TS 版本**不得低于** contracts 产出方版本；升版顺序 = contracts → server → World，同一批次提交。 |
| 公共编译口径 | `tsconfig.json`（target ES2020 / module CommonJS / strict / `paths: {"@/*":["src/*"]}`） | server 持 `tsconfig.base.json`，两仓各自 extend | 公共口径改动（strict、target）由 server 单方决定并通知；World 只允许在**新增**独立 tsconfig 里加严，不得反向放宽。 |
| server 构建 | `tsconfig.build.json`（target ES2020 + CommonJS + declarationMap，outDir `../dist`） | server | — |
| World 构建 | `tsconfig.app.json`（extends tsconfig.json，module ESNext + moduleResolution bundler + noEmit）、`tsconfig.electron.json`（target ES2022 + commonjs） | World | World 的 module 体系与 server 不同属正常，不算冲突。 |
| 测试编译 | `tsconfig.test.json`（extends tsconfig.json，`types:["jest","node"]`，paths 含 `@stratix-rts/task-engine` → `packages/task-engine/src/index.ts`，allowJs 编译 pixelfx ESM） | 两仓各持一份，**改动必须同批** | 拆仓后 `@stratix-rts/task-engine` 的 path 映射改为指向 npm 包（或 `node_modules`），不再是仓库内相对路径。 |
| task-engine | `packages/task-engine/tsconfig.json` + `tsconfig.esm.json` | task-engine 包自带 | 与根同版 TS，改版时随包走。 |
| **已存在的不一致** | `plugins/dsh-bridge/package.json`：`typescript ^5.9.3`、`@types/node ^20.19.43`；根是 `^5.3.3`、`^20.19.33` | — | 这是仓内「子包版本漂移」的**先例**：双仓前必须统一，否则一致性门一上线就红。 |

**风险（写进 §8）**：`@types/node` 停在 `^20.19.33`，而运行时是 Node `23.11.1`（`.nvmrc`/`.mise.toml`）。仓内已承认该缺口——`src/app/services/cli-transport/openclaw-session-events.ts:214` 与 `src/stratix-gateway/service/__tests__/character-write-through-disk-sync.test.ts:34` 的注释都写明「本仓的 `@types/node` 是 ^20（没有 node:sqlite 的类型）」。升到 `^22`/`^23` 属于 server 仓独立单，需同时验证 jest 29 / ts-jest 29 / esbuild 兼容。

### 6.2 Jest

| 项 | 现在从哪读 | 拆后谁说了算 | 不一致时怎么裁 |
|---|---|---|---|
| 版本 | 根 `jest ^29.7.0`、`ts-jest ^29.4.6`、`@types/jest ^29.5.14`、`@jest/globals ^29.7.0`、`jest-environment-jsdom ^29.7.0`（未使用） | server（三仓共享） | 四件套 + `@jest/globals` 版本一致性门强制相等；不一致以 server 为准，World 跟升。 |
| 配置 | 根 `jest.config.js`：`roots:['<rootDir>/tests','<rootDir>/src','<rootDir>/packages/task-engine/tests']`、`testEnvironment:'node'`、`maxWorkers: CI 50% / 本地 2`、`testTimeout 15000`、transform `ts-jest` + `tsconfig.test.json`、moduleNameMapper 把 `@stratix-rts/task-engine` 映射到源码 | 三份配置：server / World / task-engine 自带 | 拆仓后根 `jest.config.js` **不再跨包**：task-engine 移到 `packages/`（仍在 server 仓）但发包后其测试随包走（`jest.config.cjs` 已独立存在）；server 与 World 各建一份。 |
| 运行器资源 | `maxWorkers` 已限（CI 50% / 本地 2） | 两仓各自设置 | 保持现状；两仓并行跑时由 CI 调度器统一限流，避免 CPU 满载。 |
| `jest-environment-jsdom` | 未被引用（当前 `testEnvironment:'node'`） | 不装 | World 迁 DOM 测试时再引入，届时与 jest 同批钉版。 |

### 6.3 ESLint

| 项 | 现在从哪读 | 拆后谁说了算 | 不一致时怎么裁 |
|---|---|---|---|
| 版本 | `eslint ^8.56.0`（lock `8.57.1`）、`@typescript-eslint/{parser,eslint-plugin} ^6.19.0`（lock `6.21.0`）、`eslint-plugin-import ^2.32.0`、`eslint-import-resolver-typescript ^4.4.4` | server（两仓共享） | 五件套版本一致性门强制相等。 |
| 配置格式 | 根 `.eslintrc.cjs`（**eslintrc 格式**） | 两仓各持一份 | ESLint 9 只支持 flat config ⇒ **ESLint 大版本与 `@typescript-eslint` 大版本强绑定**，升级必须同批迁配置，不在拆仓窗口内做。 |
| rules | `@typescript-eslint/no-explicit-any: off`、`import/order`（groups + alphabetize + newlines-between）、`import/newline-after-import: error` | 两仓规则集须**可对比** | 同一份规则集拆两仓时逐条复制，不做差异化（差异化规则按目录用 `overrides` 表达）。 |
| ignorePatterns | 含 `scripts`、`features`、`tests`、`**/*.spec.ts`、`**/__tests__/**` | 两仓各自裁剪 | 两仓目录不同，ignore 列表按各自实际目录改写，但**规则本身**必须同版。 |
| core-modules 白名单 | server 需放行 `@deepseek-ai/*`（plugins/dsh-bridge 独立包）；World 需放行 `pixelfx`（仓内 vendor） | 各自仓库 | 属配置差异不是版本差异，不进一致性门。 |

### 6.4 Electron

| 项 | 现在从哪读 | 拆后谁说了算 | 不一致时怎么裁 |
|---|---|---|---|
| 版本 | 根 devDeps `electron ^33.4.11`（lock `33.4.11`） | World（打包链）+ server（仅类型/可选运行时） | **主版本两仓硬对齐**：preload 与主进程 ABI 不一致会直接白屏。精确钉死 `33.4.11`。 |
| server 侧用法 | `app/services/copilot-credential-store.ts`、`stratix-gateway/api/apiKeyStore.ts`：`typeof import('electron')` 类型 + try/catch 的 `require(electronModule)` 惰性加载，失败即降级 | server 只作 devDependency | 生产 server 不打包 Electron；如未来要在无 Electron 环境下取 safeStorage，需另立方案（不属本单）。 |
| 打包 | `electron-builder ^26.8.1`（lock `26.18.0`）+ `electron.config.json` + `scripts/bundle-electron.js`（esbuild 打包，external 含 `electron`、`sql.js/dist/sql-wasm.wasm`）+ `scripts/fix-electron-require.js` | 全归 World（PLAN 根配置段） | `@electron/rebuild` 零引用 → 删除；`electron-builder` 版本属 World 独占，不进一致性门（但需在 World 单独钉版）。 |
| 运行时钉子 | `engines.node >=23.11.0 <24`、`engines.npm >=10.9.0 <11`、`packageManager npm@10.9.2`、`.nvmrc 23.11.1`、`.mise.toml node 23.11.1` | 两仓必须一致 | PLAN 明令「`.nvmrc`/`.mise.toml`/`LICENSE` 两仓保持一致」→ 纳入 §4.4 一致性门。**注意**：Electron 33 自带的是 Node 20.x，与仓库工具链 Node 23.11.1 是两套，别混。 |

### 6.5 附带工具（Vite / Playwright / esbuild）

- `vite ^7.3.1`（lock `7.3.8`）：**World 独占**（`vite.config.ts` + e2e 构建面），server 不装。
- `@vitejs/plugin-vue ^6.0.5`：World 独占，且必须显式带 `vue`（它的 peerDependency 为 `vue ^3.2.25`，lock 实装 vue `3.5.46`）。
- `@playwright/test ^1.58.2`：World 独占；**另需显式声明 `playwright`**（4 个 `e2e-tests/*.e2e.mjs` 直接 `import { chromium } from 'playwright'`，目前靠 `@playwright/test` 的传递依赖解析，属未声明依赖）。
- `esbuild ^0.28.0`：World 独占（Electron 打包脚本）。

## 7. 双仓 package.json 草案

> 以下三段是**可直接抄**的完整依赖段（不是缩略示意）。共享依赖按 §4.3 已改为精确钉版；单仓独占依赖保留 `^`。
> `name` 取值沿用现状：server 仓保留 `stratix`，World 仓用 `stratix-world`。

### 7.1 server 仓（`stratix`）

```json
{
  "dependencies": {
    "@anthropic-ai/sdk": "^0.78.0",
    "@langchain/anthropic": "^1.3.24",
    "@langchain/core": "^1.1.33",
    "@langchain/google-genai": "^2.1.26",
    "@langchain/langgraph": "^1.2.3",
    "@langchain/ollama": "^1.2.6",
    "@langchain/openai": "^1.3.0",
    "@noble/ed25519": "^3.1.0",
    "@stratix/contracts": "0.1.0",
    "@stratix-rts/task-engine": "0.1.0",
    "axios": "^1.13.5",
    "chokidar": "^3.6.0",
    "cors": "2.8.6",
    "dotenv": "^16.4.5",
    "express": "5.2.1",
    "fs-extra": "11.3.4",
    "handlebars": "^4.7.8",
    "js-yaml": "^4.3.2",
    "mitt": "3.0.1",
    "openai": "^6.25.0",
    "sql.js": "^1.14.1",
    "zod": "^4.3.6"
  },
  "devDependencies": {
    "@jest/globals": "29.7.0",
    "@types/better-sqlite3": "^7.6.13",
    "@types/chokidar": "^1.7.5",
    "@types/cors": "2.8.19",
    "@types/express": "^5.0.6",
    "@types/fs-extra": "11.0.4",
    "@types/handlebars": "^4.1.0",
    "@types/jest": "29.5.14",
    "@types/js-yaml": "^4.0.9",
    "@types/node": "20.19.33",
    "@types/sql.js": "^1.4.11",
    "@types/supertest": "^7.2.0",
    "@types/ws": "8.18.1",
    "@typescript-eslint/eslint-plugin": "6.21.0",
    "@typescript-eslint/parser": "6.21.0",
    "better-sqlite3": "12.9.0",
    "electron": "33.4.11",
    "eslint": "8.57.1",
    "eslint-import-resolver-typescript": "4.4.4",
    "eslint-plugin-import": "2.32.0",
    "jest": "29.7.0",
    "nodemon": "^3.1.14",
    "supertest": "^7.2.2",
    "ts-jest": "29.4.6",
    "ts-node": "^10.9.2",
    "tsc-alias": "1.8.16",
    "tsx": "^4.21.0",
    "typescript": "5.9.3",
    "ws": "8.23.1"
  }
}
```

要点：
- 新增 `@stratix/contracts 0.1.0`（新包）。
- `@stratix-rts/task-engine` 从 `file:packages/task-engine` 改为 registry 精确版 `0.1.0`。
- 新增 `js-yaml ^4.3.2`：`scripts/generate-agency-agents-json.ts:14` 直接 `import * as yaml from 'js-yaml'`，但 `js-yaml` **从未在根 `package.json` 声明**，当前靠传递依赖提升到根 `node_modules` 才可用（幽灵依赖）。干净 `npm ci` 环境需显式声明。
- `@types/handlebars` 从 `dependencies` 移入 `devDependencies`（类型包不该进生产依赖）。
- 删除：`@modelcontextprotocol/sdk`、`@types/lodash-es`、`highlight.js`、`http-proxy-middleware`、`lodash-es`、`lowdb`、`marked-highlight`、`module-alias`、`phaser`、`tsconfig-paths`、`vue`、`@electron/rebuild`、`@vue/test-utils`、`concurrently`、`jest-environment-jsdom`、`@playwright/test`、`@types/pixelmatch`、`pixelmatch`、`pngjs`、`@vitejs/plugin-vue`、`esbuild`、`electron-builder`、`vite`、`dompurify`、`marked`、`@jest/globals`（World 侧，但 server 也留一份，见下）、`better-sqlite3` 的 World 归属部分由 World 仓各自持有。

### 7.2 World 仓（`stratix-world`）

```json
{
  "dependencies": {
    "@stratix/contracts": "0.1.0",
    "@stratix-rts/task-engine": "0.1.0",
    "dompurify": "^3.4.17",
    "marked": "^15.0.12",
    "phaser": "^3.90.0",
    "vue": "^3.5.28"
  },
  "devDependencies": {
    "@jest/globals": "29.7.0",
    "@playwright/test": "1.58.2",
    "@types/better-sqlite3": "^7.6.13",
    "@types/cors": "2.8.19",
    "@types/express": "^5.0.6",
    "@types/fs-extra": "11.0.4",
    "@types/jest": "29.5.14",
    "@types/jsdom": "^20.0.1",
    "@types/node": "20.19.33",
    "@types/pixelmatch": "^5.2.0",
    "@types/ws": "8.18.1",
    "@vitejs/plugin-vue": "^6.0.5",
    "better-sqlite3": "12.9.0",
    "cors": "2.8.6",
    "electron": "33.4.11",
    "electron-builder": "^26.8.1",
    "esbuild": "^0.28.0",
    "eslint": "8.57.1",
    "eslint-import-resolver-typescript": "4.4.4",
    "eslint-plugin-import": "2.32.0",
    "express": "5.2.1",
    "jest": "29.7.0",
    "jsdom": "^20.0.3",
    "pixelmatch": "7.1.0",
    "playwright": "1.58.2",
    "pngjs": "7.0.0",
    "ts-jest": "29.4.6",
    "tsc-alias": "1.8.16",
    "typescript": "5.9.3",
    "vite": "^7.3.1",
    "ws": "8.23.1"
  }
}
```

要点：
- `@stratix/contracts` 是 World 生产依赖（唯一跨仓运行时依赖面）；PLAN 规定生产 World 只依赖 contracts + WS/REST，**不得**把 service/core runtime 打进 Electron 生产包。
- `express` / `cors` 只进 devDependencies：仅 3 个测试夹具 + 2 个 e2e 起服务进程用。
- `electron` 是 World 的**运行时**依赖（主进程），server 侧只是类型 + 惰性 require。
- 新增 `jsdom ^20.0.3` + `@types/jsdom ^20.0.1`：`src/hud/__tests__/task-board-real-data.test.ts:11` 直接 `import { JSDOM } from 'jsdom'`，目前两者都**未在根 `package.json` 声明**，靠传递依赖解析（幽灵依赖）。
- 新增 `playwright 1.58.2`：4 个 `e2e-tests/*.e2e.mjs` 直接 `import { chromium } from 'playwright'`，目前靠 `@playwright/test` 的传递依赖解析。
- `vue` 保留：它是 `@vitejs/plugin-vue` 的 peer 宿主（plugin-vue 在 `vite.config.ts:2` 被 import，配置加载即执行）。
- 未含 `jest-environment-jsdom`：当前 `testEnvironment:'node'`，HUD 测试手工挂 JSDOM，按需再加。

### 7.3 `@stratix/contracts` 包（新仓内目录 `packages/contracts/`）

```json
{
  "name": "@stratix/contracts",
  "version": "0.1.0",
  "description": "Stratix 跨仓共享契约：world-sync 协议、wire DTO、共享冻结常量与纯客户端运行件",
  "main": "dist/cjs/index.js",
  "types": "dist/cjs/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/cjs/index.d.ts",
      "import": "./dist/esm/index.js",
      "require": "./dist/cjs/index.js",
      "default": "./dist/cjs/index.js"
    },
    "./world-sync": {
      "types": "./dist/cjs/world-sync/index.d.ts",
      "import": "./dist/esm/world-sync/index.js",
      "require": "./dist/cjs/world-sync/index.js"
    },
    "./package.json": "./package.json"
  },
  "files": [
    "dist",
    "README.md"
  ],
  "dependencies": {
    "@stratix-rts/task-engine": "0.1.0",
    "mitt": "3.0.1"
  },
  "devDependencies": {
    "@types/jest": "29.5.14",
    "@types/node": "20.19.33",
    "jest": "29.7.0",
    "ts-jest": "29.4.6",
    "typescript": "5.9.3"
  }
}
```

要点：
- **无 `peerDependencies`**：见 §5.3。
- `dependencies` 只有两项：task-engine（类型来源，精确钉版）+ mitt（`core/bus.ts` 运行时）。
- `typescript` 只作 devDependency：`architecture/{command-parity,law-scanner}.ts` 的公开签名不泄漏 `ts.` 类型（已核：导出项只有 `LawId`/`LawFinding`/`LawResult`/`ScanReport`/`RepoIndex`/`scanArchitecture` 等自有类型）。
- 打包前置：`world-sync/protocol.ts:26` 的 `@/core/types` 别名必须改写；`exports` 需给出 `./world-sync` 子路径（PLAN 要求 gateway 保留 re-export 以缩小首轮 import 改动）。

### 7.4 两仓都要保留的根级文件（版本一致性门的检查项）

| 文件 | 内容 | 两仓一致性 |
|---|---|---|
| `.nvmrc` | `23.11.1` | 必须一致 |
| `.mise.toml` | `[tools] node = "23.11.1"` | 必须一致 |
| `LICENSE` | MIT | 必须一致 |
| `package.json#engines` | `node >=23.11.0 <24`、`npm >=10.9.0 <11` | 必须一致 |
| `package.json#packageManager` | `npm@10.9.2` | 必须一致 |

## 8. 残余风险与未决项

| # | 风险 | 证据 | 影响 | 处置建议 |
|---|---|---|---|---|
| 1 | **幽灵依赖**：`js-yaml`、`jsdom`、`playwright` 被直接 import 但从未在根 `package.json` 声明，靠传递依赖提升解析 | `scripts/generate-agency-agents-json.ts:14`、`src/hud/__tests__/task-board-real-data.test.ts:11`、4 个 `e2e-tests/*.e2e.mjs` | 拆仓后各仓独立 `npm ci`，传递依赖树不同 ⇒ 干净环境下直接跑不起来 | 本单已在 §7 草案中显式补声明（server: `js-yaml`；World: `jsdom`、`@types/jsdom`、`playwright`） |
| 2 | `@types/node@20` vs 运行时 Node 23.11.1 | `src/app/services/cli-transport/openclaw-session-events.ts:214`、`src/stratix-gateway/service/__tests__/character-write-through-disk-sync.test.ts:34` 的注释自承缺口 | 新 Node API（如 `node:sqlite`）无类型，测试要手写形状收窄 | 升 `@types/node` 到 `^22`/`^23` 单独开单，同批验证 jest 29 / ts-jest 29 / esbuild |
| 3 | 子包版本漂移先例 | `plugins/dsh-bridge/package.json`：`typescript ^5.9.3`、`@types/node ^20.19.43` ≠ 根 `^5.3.3`/`^20.19.33` | 一致性门一上线即红 | 拆仓前先统一插件依赖版本 |
| 4 | `@stratix-rts/task-engine` 仍带 `private: true` | `packages/task-engine/package.json` | npm publish 被拒 → contracts 无法依赖已发布版本 | 发包前删 `private`，并跑 `npm pack` 烟测 + dist manifest 校验 |
| 5 | contracts 包内路径别名 | `world-sync/protocol.ts:26` 用 `@/core/types` | `npm pack` 后 `.d.ts` 指向不存在的别名，消费方编译失败 | 发包前改写为相对路径或包内路径，并加 `npm pack` 安装烟测 |
| 6 | `vue` 的 peer 耦合与孤儿组件 | `@vitejs/plugin-vue` peer 要求 `vue ^3.2.25`；`src/stratix-nocodb/NocoDBViewer.vue` 无 import 点且依赖已删除的组件 | World 被迫带一个 Vue 运行时（生产体积）；server 留 Vue 2 时代组件却无人编译 | World 保留 vue；server 的孤儿组件随 nocodb 模块归档时删除，届时复核 plugin-vue 是否还需保留 |
| 7 | World 测试夹具依赖 express | 3 个 World 测试 + 2 个 e2e 起 express 服务 | World 必须带 express（devDep） | 若按 PLAN 把这些测试改为跨仓 e2e，World 可去掉 express devDep（届时需重跑版本一致性门） |
| 8 | ESLint 8 锁死在 eslintrc 格式 | `.eslintrc.cjs` | ESLint 9 升级需迁 flat config，两仓同批 | 拆仓窗口内冻结 ESLint 大版本；升级另开单 |
| 9 | Electron 主版本双仓一致性 | `electron ^33.4.11`，server 仅类型/惰性 require | preload ABI 不一致 ⇒ World 白屏 | 精确钉死 + 一致性门；server 生产不打包 Electron |
| 10 | `scripts/dev.mjs` 这类「同时拉起 backend + frontend + electron」的编排脚本归属未定 | PLAN 未点名 `dev.mjs` | 双仓后跨仓联调启动链路断裂 | 拆仓单明确：server 保留 server 半边、World 保留 World 半边，跨仓编排由 World 侧脚本承担（§1.2 的拆分桶已按此登记） |
| 11 | 零命中依赖的清理会牵动 3 处配置名单 | `lowdb`、`highlight.js` 出现在 `jest.config.js`、`vite.config.ts`、`law-scanner.ts` | 只删 `package.json` 不删名单 ⇒ 残留死配置 | 清理单必须同改这三处（§3 表内已逐条标注） |
| 12 | 契约包公开发布前后的版本可见性 | PLAN 要求 M0 在健康响应暴露 `contractsVersion` | World 无法判断契约兼容 | 与 §5.4 发布顺序绑定：contracts 版本号先于 World 发版可见 |

## 附录 A：74 条依赖的 canonical grep 命中数（可复核）

命令模板见 §1.3。`命中`列为该命令的 `wc -l` 输出；`归属`列为按 manifest 目录映射 + §1.2 拆分桶聚合的结果。**本附录是复核表，不参与 §3 的条数核对。**

| # | 依赖名 | 命中 | 归属分布 |
|---:|---|---:|---|
| 1 | `@anthropic-ai/sdk` | 1 | server 1 |
| 2 | `@langchain/anthropic` | 1 | server 1 |
| 3 | `@langchain/core` | 4 | server 4 |
| 4 | `@langchain/google-genai` | 1 | server 1 |
| 5 | `@langchain/langgraph` | 2 | server 2 |
| 6 | `@langchain/ollama` | 1 | server 1 |
| 7 | `@langchain/openai` | 5 | server 5 |
| 8 | `@modelcontextprotocol/sdk` | 0 | — |
| 9 | `@noble/ed25519` | 1 | server 1 |
| 10 | `@stratix-rts/task-engine` | 144 | server 101 / World 6 / contracts 25 / task-engine 包内 12 |
| 11 | `@types/handlebars` | 2 | server 2 |
| 12 | `@types/lodash-es` | 0 | — |
| 13 | `axios` | 8 | server 7 / tests 1 |
| 14 | `chokidar` | 1 | server 1 |
| 15 | `cors` | 3 | server 1 / e2e-tests 2 |
| 16 | `dompurify` | 1 | World 1 |
| 17 | `dotenv` | 1 | server 1 |
| 18 | `esbuild` | 1 | scripts/bundle-electron.js 1（→ World） |
| 19 | `express` | 61 | server 54 / World 3 / e2e+scripts 4 |
| 20 | `fs-extra` | 14 | server 13 / World 1 |
| 21 | `handlebars` | 2 | server 2 |
| 22 | `highlight.js` | 0 | — |
| 23 | `http-proxy-middleware` | 0 | — |
| 24 | `lodash-es` | 0 | — |
| 25 | `lowdb` | 0 | — |
| 26 | `marked` | 1 | World 1 |
| 27 | `marked-highlight` | 0 | — |
| 28 | `mitt` | 3 | contracts 1 / server 2 |
| 29 | `module-alias` | 0 | — |
| 30 | `openai` | 1 | server 1 |
| 31 | `phaser` | 44 | World 38 / e2e-tests 2 / scripts 文本 4 |
| 32 | `sql.js` | 7 | server 4 / scripts 3 |
| 33 | `tsconfig-paths` | 0 | — |
| 34 | `vue` | 1 | server 1（NocoDBViewer.vue，孤儿） |
| 35 | `zod` | 3 | server 3（1 文件） |
| 36 | `@electron/rebuild` | 0 | — |
| 37 | `@jest/globals` | 3 | server 1 / World 1 / tests/setup.ts 1 |
| 38 | `@playwright/test` | 53 | World 2 / tests+e2e+scripts 51 |
| 39 | `@types/better-sqlite3` | 2 | tests/stratix-database 1 / tests/e2e 1 |
| 40 | `@types/chokidar` | 1 | server 1 |
| 41 | `@types/cors` | 3 | server 1 / e2e-tests 2 |
| 42 | `@types/express` | 61 | server 54 / World 3 / e2e+scripts 4 |
| 43 | `@types/fs-extra` | 14 | server 13 / World 1 |
| 44 | `@types/jest` | 2 | jest.config.js 1 / packages/task-engine 1 |
| 45 | `@types/js-yaml` | 1 | scripts/generate-agency-agents-json.ts 1 |
| 46 | `@types/node` | 0 | 全局类型（`tsconfig.test.json` 的 `types:["jest","node"]`） |
| 47 | `@types/pixelmatch` | 2 | tests/golden-frames 1 / tests/utils 1 |
| 48 | `@types/sql.js` | 7 | server 4 / scripts 3 |
| 49 | `@types/supertest` | 9 | server 9 |
| 50 | `@types/ws` | 10 | server 5 / e2e+scripts+tests 5 |
| 51 | `@typescript-eslint/eslint-plugin` | 0 | `.eslintrc.cjs` 配置引用 |
| 52 | `@typescript-eslint/parser` | 0 | `.eslintrc.cjs` 配置引用 |
| 53 | `@vitejs/plugin-vue` | 1 | `vite.config.ts` 1（→ World） |
| 54 | `@vue/test-utils` | 0 | — |
| 55 | `better-sqlite3` | 2 | tests/stratix-database 1 / tests/e2e 1 |
| 56 | `concurrently` | 0 | — |
| 57 | `electron` | 16 | server 6 / World 2 / scripts+e2e 8 |
| 58 | `electron-builder` | 0 | 根 `electron:build` 脚本引用 |
| 59 | `eslint` | 0 | `.eslintrc.cjs` 配置引用 |
| 60 | `eslint-import-resolver-typescript` | 0 | `.eslintrc.cjs` 配置引用 |
| 61 | `eslint-plugin-import` | 0 | `.eslintrc.cjs` 配置引用 |
| 62 | `jest` | 2 | jest.config.js 1 / packages/task-engine 1 |
| 63 | `jest-environment-jsdom` | 0 | 未被引用（当前 node 环境） |
| 64 | `nodemon` | 0 | 根脚本 + `nodemon.json` |
| 65 | `pixelmatch` | 2 | tests/golden-frames 1 / tests/utils 1 |
| 66 | `pngjs` | 3 | tests/golden-frames 1 / tests/utils 1 / tools 1 |
| 67 | `supertest` | 9 | server 9 |
| 68 | `ts-jest` | 0 | `jest.config.js` transform 配置引用 |
| 69 | `ts-node` | 0 | 根脚本引用 |
| 70 | `tsc-alias` | 0 | 根构建脚本引用 |
| 71 | `tsx` | 1 | bin/stratix-mcp.js 1 |
| 72 | `typescript` | 7 | contracts 2 / server 1 / World 3 / scripts 1 |
| 73 | `vite` | 11 | vite.config.ts + e2e + tests（→ World） |
| 74 | `ws` | 10 | server 5 / e2e+scripts+tests 5 |

条数复算：

```bash
$ node -e 'const p=require("./package.json");console.log(Object.keys(p.dependencies).length + Object.keys(p.devDependencies).length)'
74
```

§3 主表行数 = 35 + 39 = **74**，与上式相等。

## 附录 B：零命中依赖的二次核实

### B.1 全仓零引用（MCP SDK）

```bash
$ git grep -I -n 'modelcontextprotocol' -- . ':!package-lock.json' ':!package.json' ':!reports' ':!docs'
(无输出)
```

### B.2 配置 / 名单级引用（不是 import，但也不是完全无用）

| 依赖 | 出现位置 | 性质 | 处置 |
|---|---|---|---|
| `lowdb` | `jest.config.js:48`（transformIgnorePatterns）、`vite.config.ts:441`（optimizeDeps.exclude）、`src/architecture/law-scanner.ts:101`（外部依赖白名单） | 名单项 | 删依赖时同步清 3 处 |
| `highlight.js` | `vite.config.ts:431`（manualChunks 命名条件） | 命名条件 | 删依赖时同步清该条件 |
| `@types/node` | `tsconfig.test.json:10`（`types:["jest","node"]`） | 全局类型 | 保留，三仓都要 |
| `ts-jest` | `jest.config.js:55`（transform） | 转换器 | 保留，三仓都要 |
| `@typescript-eslint/parser` | `.eslintrc.cjs:3` | 解析器 | 保留，两仓都要 |
| `@typescript-eslint/eslint-plugin` | `.eslintrc.cjs:9,12` | 插件 | 保留，两仓都要 |
| `eslint-plugin-import` | `.eslintrc.cjs:9,13,14` | 插件 | 保留，两仓都要 |
| `eslint-import-resolver-typescript` | `.eslintrc.cjs:18`（`import/resolver.typescript`） | 解析器 | 保留，两仓都要 |
| `eslint` | `.eslintrc.cjs` 全文 | CLI | 保留，两仓都要 |
| `jest` / `@types/jest` | `jest.config.js:1,55`、`packages/task-engine/jest.config.cjs` | CLI + 类型 | 保留，三仓都要 |
| `nodemon` | `package.json` 的 `dev:backend`、`nodemon.json` | CLI | 保留，server |
| `ts-node` | `package.json` 的 `prepare`/`templates:generate` | CLI | 保留，server |
| `tsc-alias` | `package.json` 的 `build:backend`/`build:electron` | CLI | 保留，两仓都要 |
| `electron-builder` | `package.json` 的 `electron:build` | CLI | 保留，World |
| `jest-environment-jsdom` | 无 | 无 | 不装（按需） |

### B.3 真正的零引用（建议删除，共 12 条）

`@modelcontextprotocol/sdk`、`@types/lodash-es`、`highlight.js`、`http-proxy-middleware`、`lodash-es`、`lowdb`、`marked-highlight`、`module-alias`、`tsconfig-paths`、`@electron/rebuild`、`@vue/test-utils`、`concurrently`。

（`highlight.js` 与 `lowdb` 附带 3 处名单需同步清理，见 B.2。）

## 附录 C：声明范围与 lock 实装版本的漂移（钉版基线）

| 依赖 | 现声明 | lock 实装 | 漂移 |
|---|---|---|---|
| `typescript` | `^5.3.3` | `5.9.3` | 6 个 minor |
| `@typescript-eslint/parser` | `^6.19.0` | `6.21.0` | 2 个 minor |
| `@typescript-eslint/eslint-plugin` | `^6.19.0` | `6.21.0` | 2 个 minor |
| `electron-builder` | `^26.8.1` | `26.18.0` | 12 个 minor |
| `openai` | `^6.25.0` | `6.32.0` | 7 个 minor |
| `axios` | `^1.13.5` | `1.21.1` | 8 个 minor |
| `vue` | `^3.5.28` | `3.5.46` | 18 个 patch |
| `zod` | `^4.3.6` | `4.6.7` | 3 个 minor |
| `better-sqlite3` | `^12.1.0` | `12.9.0` | 8 个 minor（原生模块） |
| `ws` | `^8.20.0` | `8.23.1` | 3 个 minor |
| `eslint` | `^8.56.0` | `8.57.1` | 1 个 patch |
| `vite` | `^7.3.1` | `7.3.8` | 7 个 patch |
| `esbuild` | `^0.28.0` | `0.28.2` | 2 个 patch |
| `@electron/rebuild` | `^4.0.3` | `4.2.1` | 2 个 minor |
| `concurrently` | `^9.2.1` | `9.2.5` | 4 个 patch |
| `@types/pixelmatch` | `^5.2.0` | `5.2.6` | 6 个 patch |
| `dotenv` | `^16.4.5` | `16.6.1` | 2 个 minor |
| `handlebars` | `^4.7.8` | `4.7.10` | 2 个 patch |
| `@langchain/core` | `^1.1.33` | `1.5.1` | 4 个 minor |
| `@langchain/langgraph` | `^1.2.3` | `1.7.6` | 6 个 minor |

复算：

```bash
$ node -e 'const p=require("./package.json"),l=require("./package-lock.json");
for(const n of Object.keys({...p.dependencies,...p.devDependencies})){
  const e=(l.packages&&l.packages["node_modules/"+n])||null;
  console.log(n, (p.dependencies&&p.dependencies[n])||p.devDependencies[n], e?e.version:"-");
}'
```

这正是 §4.1「共享依赖精确钉版」的实证依据：**在双仓之前，一个 `^` 就能让两仓解析出不同版本。**
