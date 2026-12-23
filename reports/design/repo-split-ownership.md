# 拆仓收口 · 调研段：归属对照表（repo-split ownership）

> **角色**：执矩（发布门禁与治理工程）· **任务**：`task_1797921119772_29`
> **mission**：`mission_1797909612253_20`（owner 2026-12-22 11:18 拍板 A 方案，13:44 追加两段式纪律）
> **性质**：**调研段** —— 纯文档，**零代码改动**。本文件是**迁移段的输入**，不是迁移本身。
> **上游定调**（逐字引用，不改写）：
> - owner 2026-12-22 11:12：「npm 只发服务，Electron/视图层归 stratix-world 仓」（见 `stratix/docs/repo-split/desktop-distribution-channel.md` §2.2）。
> - `stratix/docs/repo-split/move-manifest.md` §1 归属词表：`server` / `stratix-world` / `contracts` 三值互斥、全覆盖。
> - `stratix/reports/design/repo-split/PLAN.md` §包的边界第 3 条：生产 World **不得**依赖 service/core runtime（CI 禁令）。
>
> **术语**一律按 `stratix/docs/UBIQUITOUS-LANGUAGE.md`（dev 回退 / 物化拥有面 / 真相唯一 / 附加可写仓 等）。

---

## 0. 现场、口径与取证方法

### 0.1 三仓坐标（本段开工时实测）

```text
# 本任务工作区（主仓 stratix 的 worktree）
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797921119772_29/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797921119772_29
$ git rev-parse --short HEAD
d8ea71d5                      # 与主检出 master 同提交（git log 核对：d8ea71d5 docs(weak-model): 12-22 台账补 m16-R3 收割行）

# 工具链
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
$ mise where node@23.11.1
/home/hotjp/.local/share/mise/installs/node/23.11.1

# 主检出（只读）
$ cd /home/hotjp/Work/stratix && git rev-parse --abbrev-ref HEAD && git log --oneline -1
master
d8ea71d5 docs(weak-model): 12-22 台账补 m16-R3 收割行（pack 0 泄漏实证）

# World 仓（只读）
$ cd /home/hotjp/Work/stratix-world && git rev-parse --abbrev-ref HEAD && git log --oneline -1
master
0b6bafa merge(m97): 星球子盘校准——以 v5 定稿图实测色重建子盘+昼昏夜 LUT 微调（绘岚，父会话 A/B 真看图通过）

# docs 仓（附加可写仓，本文件落点）
$ cd /home/hotjp/Work/stratix-docs && git rev-parse --abbrev-ref HEAD && git log --oneline -1
docs/product-atlas
991b75b5 docs: 需求监测简报第 6 期（2026-12-22）
```

> ⚠️ **docs 仓基线陈旧**（迁移段无关，但影响本文的可信度边界）：`docs/product-atlas` 与主仓 master 的
> merge-base 是 `c2ae86bd`（**2026-12-03**）⇒ 该分支**不含**物理出树提交 `2af89f9f`（2026-12-20 22:53），
> 其工作树里的 `src/{electron,hud,world}` 仍是 12-03 时代的**旧副本**（与主仓出树前版本逐文件比对：72 处差异，
> 缺 `building-composer.ts` / `phase-animation.ts` 等）。**本段只往 `reports/design/` 写文档，不动任何代码面**；
> 该分支的代码面陈旧问题登记在 §5.4。

### 0.2 取证口径

- **只读优先**：全部结论用 `git ls-files` / `git grep` / `git show` / `diff -rq` / `cmp` 取，**未在主检出写任何文件**
  （主检出仅被 `git status` 读过一次，未产生改动；`git status` 输出仅 `?? stratix-0.1.2.tgz`，与本段无关）。
- **未执行** `npm ci` / `npm install` / `npm publish` / `git push` / PR / merge；两仓 `package.json` 未动。
- **node 钉版**：所有命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`。
- 本段唯一实跑的编译类命令是 §4.5 记录的 World 仓 typecheck（`tsc --noEmit`，不落盘）。

---

## 1. 归属对照表（逐目录 迁 / 留 / 删）

### 1.1 判定词表

| 判定 | 含义 | 本段口径 |
|---|---|---|
| **迁** | 归属 `stratix-world`，该路径在主仓的最终形态是「删除」 | 迁移段二（task_1798022358007_7 / task_1798026126645_10 / 验尸收割 commit 84713ff5..1c47836b）已收口 texture-previews / tools / public / ply2d（部分） / fonts（部分）与 src/app 测试随迁面；index.html / vite.config.ts / playwright.config.ts / assets 余量 / vendor/pixelfx / src/app 生产件经门禁回退保持**迁（待执行）**，逐行标注，段三（import 重挂后再删）接续 |
| **留** | 归属 `server`，主仓保留跟踪 | 含「过渡期两份都要留」的情形，表内单列说明 |
| **删** | 两仓都不留（生成物 / 一次性产物 / 已被取代） | 本段零删——所有删除动作属迁移段 |
| **拆** | 一个目录内部按文件组分属两仓 | 拆分口径与逐文件归属见 `stratix/docs/repo-split/move-manifest.md` |

### 1.2 `src/electron/**`（主仓已不跟踪）

**基线事实**：提交 `2af89f9f`（`refactor(split): 物理出树 World 面源码——主仓不再跟踪 src/{electron,hud,world}`，
2026-12-20 22:53）把 `src/{electron,hud,world}` 从主仓 git 索引中删除（286 files changed, 88 442 deletions）。
主仓 `.gitignore:149-151` 显式豁免这三棵目录，注释写明用途是「`scripts/sync-dev-fallback.mjs` 在本仓把回退副本物化回来（未跟踪文件）」。

| 路径 | 现状 | 判定 | 理由 | 证据 |
|---|---|---|---|---|
| `src/electron/main.ts`（1 539 行） | 主仓**不跟踪**（主检出内为 dev 回退副本）；World 仓**已跟踪** | **迁（已落地）+ 迁移段必整改** | 桌面壳归 World 仓；但它**直接 import server runtime**：`stratix-world/src/electron/main.ts:33`（`../stratix-gateway/service/task-execution`）、`:119`（`../stratix-database`）、`:121`（`../stratix-openclaw-adapter`）、`:122`（`../stratix-tailscale`）、`:1457`（`require('@/agent-platform/ipc')`）⇒ **违反** PLAN §包的边界第 3 条「生产 World 只依赖 contracts + WS/REST」 | `stratix-world/src/electron/main.ts`；`stratix/docs/repo-split/desktop-distribution-channel.md` §2.2；`stratix/reports/design/repo-split/PLAN.md` |
| `src/electron/preload.ts`（504 行） | 同上 | **迁（已落地）** | 渲染进程桥，属视图壳 | 同上 |
| `src/electron/__tests__/`（5 例） | 主仓**不跟踪**；World 仓**已跟踪** | **迁（已落地）** | 用例随被测对象走；主仓 dev 回退按规则不物化 `*.test.ts` ⇒ 主仓不再跑这批用例 | `stratix/scripts/sync-dev-fallback.mjs:56`（`SKIP_PATTERNS`）；`stratix-world/src/electron/__tests__/` |
| `src/electron/**` 的**构建面**留在主仓 | 主仓仍跟踪 `electron.config.json`、`tsconfig.electron.json`、`scripts/bundle-electron.js`、`scripts/fix-electron-require.js`、`package.json` 的 `build:electron`/`electron`/`electron:dev`/`electron:build`/`demo --electron`/`smoke:electron` | **留（过渡期）→ 迁（桌面面归 World）** | 桌面分发渠道按 owner 定调归 World 仓（GitHub Releases 路线）；但**迁移段未完成前**，主仓 dev 面（`npm run electron:dev`）仍靠这份配置启动 ⇒ 迁移段必须先在 World 仓把「World 仓 `package.json#main` + `build:electron` + electron-builder」补齐，再回主仓删 | `stratix/docs/repo-split/desktop-distribution-channel.md` §1 事实 3/4、§2.2「落地要补的」1 条、§5.4「一处残留」 |

### 1.3 `src/world/**`（主仓已不跟踪）

计数口径：`stratix-world` 仓 `git ls-files src/world` = **228 文件 / 56 077 行 TS**（含用例与夹具）。

| 路径 | 文件 / 行 | 判定 | 理由 | 证据 |
|---|---|---|---|---|
| `src/world/appearance/` | 67 / 13 713 | **迁（已落地）** | 角色外观合成与烘焙，纯渲染域 | `stratix-world/src/world/appearance/` |
| `src/world/appearance/__tests__/` | 34 / 6 172 | **迁（已落地）** | 用例随被测对象 | 同上 |
| `src/world/appearance/__tests__/helpers/` | 7 / 997 | **迁（已落地）** | 夹具；注意主仓 dev 回退**物化**夹具（只跳过 `*.test.ts` / `*.spec.ts`）⇒ 主仓剩下的用例靠它 | `stratix/scripts/sync-dev-fallback.mjs:56` 注释段 |
| `src/world/bridge/` | 2 / 860 | **迁（已落地）+ 迁移段需提契约** | `bus-adapter.ts` 导出 `createWorldBridge` / `WorldScenePort`；**主仓与 gateway 的用例直接 import 它**（§3.2、§3.4）⇒ 迁移段须把它提成 `@stratix/contracts` 面，或明确「主仓用例随迁」 | `stratix-world/src/world/bridge/bus-adapter.ts`；`stratix/src/stratix-gateway/api/websocket/world-sync/__tests__/ix-02-downlink-e2e.test.ts:44` |
| `src/world/camera/` | 10 / 1 967 | **迁（已落地）** | 相机与总览投影 | `stratix-world/src/world/camera/` |
| `src/world/camera/__tests__/` | 2 / 645 | **迁（已落地）** | 用例随被测对象 | 同上 |
| `src/world/dev/` | 10 / 909 | **迁（已落地）** | 浏览器内基准页（`fx-bench.html` 等） | `stratix-world/src/world/dev/` |
| `src/world/objects/` | 53 / 17 423 | **迁（已落地）** | 单位注册表 / 任务建筑 / 时间线回放等场景对象 | `stratix-world/src/world/objects/` |
| `src/world/objects/__tests__/` | 16 / 5 342 | **迁（已落地）** | 用例随被测对象 | 同上 |
| `src/world/scenes/` | 21 / 6 516 | **迁（已落地）** | 战场 / 大厅 / FX 资产场景 | `stratix-world/src/world/scenes/` |
| `src/world/scenes/spike/` | 17 / 3 776 | **迁（已落地）** | 渲染实验（Phaser spike） | `stratix-world/src/world/scenes/spike/` |
| `src/world/scenes/spike/lod/` | 11 / 2 356 | **迁（已落地）** | 体素 LOD 原型 | `stratix-world/src/world/scenes/spike/lod/` |
| `src/world/__tests__/` | 55 / 13 790 | **迁（已落地）** | 用例随被测对象 | `stratix-world/src/world/__tests__/` |
| `src/world/` 根级 10 文件（`click-semantics.ts` / `input-focus.ts` / `keyboard-priority.ts` / `motion.ts` / `pixel-constitution.ts` / `speech-spec.ts` / `theme.ts` / `time-mode.ts` / `visual-spec.ts` / `README.md`） | 10 | **迁（已落地）** | 交互语义与主题规格，渲染域 | `stratix-world/src/world/` |

**`src/world` 整体判定**：**迁（已落地）**。主仓侧的同名目录**不是源码**，是 dev 回退副本（§2.1）。

### 1.4 随行文件（仓根层，逐项判定）

| 路径 | 主仓现状 | World 仓现状 | 判定 | 理由 | 证据 |
|---|---|---|---|---|---|
| `index.html` | 跟踪；npm 包白名单条目已删（迁移段一 fa4c6efa 时点，已执行） | 跟踪，内容**逐字节相同** | **迁（部分执行）：文件删除门禁回退保留主仓**（R3 全删集下主仓门禁红），待段三 | 它是 World 渲染入口（`stratix/src/app/entry-paths.ts`：`NEW_ENTRY_HTML = 'index.html'`）⇒ 属 World 面；但 npm 包仍在发它（`npm pack --dry-run` 实测 13 条清单里含 `index.html`）⇒ 与「npm 只发服务」定调冲突 | `stratix/package.json:29`（`"index.html"`）；`stratix/src/app/entry-paths.ts`；`stratix/docs/repo-split/desktop-distribution-channel.md` §2.3 边界表「npm 不含 Electron 壳、World/HUD 面」 |
| `electron.config.json` | 跟踪 | 跟踪，**内容已分叉（3 行）** | **留（过渡期，两仓各一份）+ 迁移段归一** | 桌面打包入口（`extraMetadata.main = dist/electron/electron/main.js`）归桌面面；主仓这份过渡期仍服务 dev `electron .` 与 `electron-builder`。两仓同名文件不同内容 ⇒ 迁移段须择一为真相源（建议：World 仓为真相源，主仓这份改为「转发/删除」） | `stratix/electron.config.json`；`stratix-world/electron.config.json`；`stratix/docs/repo-split/desktop-distribution-channel.md` §1 事实 6、§3 |
| `e2e-tests/`（71 文件） | 跟踪 | **未跟踪** | **拆** | 逐文件分类见 §3.7：引用 `src/{world,hud}/` 的迁 World，纯服务面留主仓 | `stratix/e2e-tests/`；`stratix-world/`（无此目录） |
| `vite.config.ts` | 跟踪 | 跟踪，**逐字节相同** | **迁（待执行——R3 门禁回退**：主仓构建/dev 面仍引用，全删集下门禁红；待段三） | 渲染构建面；主仓这份 `:6` 直接 `import { FX_DIR_NAME } from './src/world/appearance/fx-asset-path'` ⇒ 不迁则主仓 `build:frontend` 立刻红 | `stratix/vite.config.ts:6`、`:17`（`FULL_RELOAD_DIRS` 含 `src/app`/`src/hud`/`src/core`/`src/world`）、`:427`（`build.outDir = 'dist/frontend'`） |
| `playwright.config.ts` | 跟踪 | 跟踪，逐字节相同 | **迁（待执行——R3 门禁回退**，待段三） | 浏览器用例编排面 | `stratix/playwright.config.ts` |
| `tsconfig.electron.json` | 跟踪 | 跟踪，逐字节相同 | **迁（已执行；主仓保留过渡份，include 已收窄为 electron 壳 + entry-paths）** | `:55` include `src/electron/**/*` + `src/app/entry-paths.ts` + 一堆 server 目录 ⇒ **Electron 构建会把 server runtime 一起编译**，与 PLAN §包的边界第 3 条冲突 | `stratix/tsconfig.electron.json:55`；`stratix/tsconfig.paths.json:5-9`（`@stratix-core/*` 等别名指向 `dist/electron/**`） |
| `tsconfig.json` / `tsconfig.app.json` / `tsconfig.test.json` / `jest.config.js` | 跟踪 | 跟踪，**内容分叉**（`tsconfig.json` 24 行、`tsconfig.test.json` 44 行、`jest.config.js` 98 行差异） | **留（各仓各一份）** | 每仓的编译/测试面不同（主仓 tsconfig 排除面含 server 域，World 仓的 `paths` 指向 `packages/contracts/src`）⇒ 不合并，但要在迁移段各自校准 | 逐文件 diff：`stratix/` vs `stratix-world/` |
| `public/`（49）、`assets/`（15）、`vendor/pixelfx`（302）、`texture-previews/`（61）、`tools/`（56） | 跟踪 | `public/`（49）、`assets/`（15）、`vendor/`（302）**双份跟踪且逐字节相同**；`texture-previews/`、`tools/` 仅主仓 | **分项**：public(49) / texture-previews(61) / tools(56) **迁（已执行）**；assets **迁（部分执行）**（fonts 3 件已删，其余 12 件门禁回退保留主仓）；vendor/pixelfx **迁（待执行——R3 门禁回退**：302 件主仓保留，jest 别名与 fx 用例经其解析；world 仓 302 件 tracked 在位） | 渲染资产与纹理生成器属 World 面 | `stratix/public/`、`stratix/assets/`、`stratix/vendor/pixelfx/`；`stratix-world/public/`、`stratix-world/assets/`、`stratix-world/vendor/` |
| `spike/vendor/ply2d`（world 51 件 tracked） | 跟踪（终态 41 件：dist 与 adapters/phaser 保留） | **双份跟踪** | **迁（部分执行）**：10 件删除（LICENSE/README/adapters-godot/unity/examples×4/package.json/style.css）；保留件供主仓编译面解析，`sync-dev-fallback.mjs` `WORLD_EXTRA_DIRS` 物化兜底（R3 扩面） | 渲染实验依赖（PLAN：spike 归 World） | `stratix/spike/vendor/ply2d/…`；`stratix-world/spike/vendor/ply2d/…` |
| `README.md` / `LICENSE` / `.mise.toml` / `.nvmrc` | 跟踪 | 双份跟踪，除 `README.md` 外**逐字节相同**（`README.md` 已分叉） | **留（各仓各一份）** | 仓库元信息，两仓各自可读；`README.md` 分叉随 §2.4 的 9 文件清单裁决 | `stratix/README.md`；`stratix-world/README.md` |
| `packages/contracts/tests/contracts.test.ts` | 跟踪 | **双份跟踪且逐字节相同** | **留（两侧各跑一遍同一份事实源）** | World 仓 `.gitignore:23-31` 注释明确：契约测试两侧都跑 ⇒ 刻意双份 | `stratix/packages/contracts/tests/contracts.test.ts`；`stratix-world/.gitignore` 契约段注释 |
| `.github/workflows/ci.yml` | 跟踪 | 跟踪，**内容分叉** | **留（各仓各一份）+ 迁移段必须接线** | 两仓 CI 现状见 §4.2 步骤 S6：主仓 CI 的 `npm run build` / `npm run build:electron` **依赖兄弟目录 `../stratix-world`**（`sync:dev-fallback` 找不到就 `process.exitCode = 1`）而 GitHub runner 上没有该检出 ⇒ 主仓 CI 结构性地红 | `stratix/.github/workflows/ci.yml:66-69`；`stratix/scripts/sync-dev-fallback.mjs:196-200`；`stratix-world/.github/workflows/ci.yml`（typecheck job 带 `continue-on-error: true`，注释自述「占位、未接线」） |

### 1.5 扩展表：World 面在主仓的其余遗留（同批处理）

任务书点名的是 `src/electron/**` / `src/world/**` + 随行文件；但**迁移段不做完这批，主仓仍然离不开 World 源码**，
故一并登记（判定口径与 §1.2–1.4 同源）。

| 路径 | 主仓跟踪数 | World 仓跟踪数 | 判定 | 理由 |
|---|---:|---:|---|---|
| `src/hud/` | 0（已出树；主检出内为 dev 回退副本；World 仓 **298 文件 / 104 748 行**） | 298 | **迁（已落地）** | HUD 全部迁移，只经契约与客户端端口取数 |
| `src/app/main/` | 12 | 12（其中用例 1） | **迁（待执行——R3 门禁回退**：主仓 app 面编译与源文本守卫仍引用，12 件全保留主仓；R1 全删集实证门禁红） | 渲染侧组合根（`main-entry.ts`），是主仓与 World 面的**接缝**（见 §2.3） |
| `src/app/dev/` | 6 | 6 | **迁（待执行——R3 门禁回退**，6 件全保留主仓；`global.d.ts` 留主仓口径（sync 白名单 `WORLD_EXTRA_FILES`）在段三沿用） | dev 渲染入口（`hello-loop`、`fx-code-dev`） |
| `src/app/fx/` | 3 | 3 | **迁（待执行——R3 门禁回退**） | FX 装配 |
| `src/app/demo/` | 1 | 1 | **迁（待执行——R3 门禁回退**） | demo 任务端口 |
| `src/app/services/`（26 个 World 面向客户端服务） | 399（含 373 个 server 面文件） | 26 + 5 | **迁（部分执行）**：chat-history / exp-record / chat-transport-bridge 改判留主仓（服务面，见下注）；其余 23 件 R3 门禁回退保留主仓（主仓 app 面编译与用例消费仍引用），待段三随 import 重挂迁移 | `move-manifest.md` §3 的「按文件组拆分」口径；这 26 个是 World 面向客户端服务 |
| `src/app/__tests__/`（57 个 World 面用例） | 307 | 42+9+4+1+1 | **迁（部分执行）**：53 件已删（随被测对象同迁 world，含假阳性用例随其 import 目标同迁）；4 件留主仓（改判 3 件 + `cli-transport-dsh.test.ts` 收割恢复——被测对象 cli-transport 服务面在主仓且被 adapters/dsh.ts 与 manifest.ts 引用为能力证据，T1 规则），见下注 | 规则 `T1`；57 = `__tests__` 42 + `__tests__/persistence` 9 + `services/remote-store/__tests__` 4 + `__tests__/helpers` 1 + `main/__tests__` 1 |
| `src/app/entry-paths.ts` | 1 | 1（被忽略目录内） | **留（主仓）** | 纯常量，被 electron 主进程与 vite 配置共用；两仓各一份、内容一致 |

> **【task_1798022358007_7 改判注】**`src/app/services/` 组按「import 方向暴露真实归属」复核（引 §3.3 判例「import 方向暴露真实归属」同款口径）：`chat-history.ts`、`exp-record.ts`、`chat-transport-bridge.ts` 三件**改判留主仓（服务面）**：服务端消费方（`chat-service.ts` / `task-service.ts` / `stratix-gateway/task-execution.ts`）与渲染端消费方在两仓并存，且三件在两仓当前版本**逐字节一致** ⇒ 世界仓副本即回退面（§2.1 语义），主仓保留 tracked 正本。随行 3 个同名单测（`chat-transport-bridge.test.ts`、`persistence/chat-history.test.ts`、`persistence/exp-record.test.ts`）随被测对象留主仓；§3.3 假阳性用例（`world-focus-navigation-instance-gate.test.ts`）**随其 import 目标（`world-focus-navigation.ts`，已迁 world）同迁**，主仓文件级删除。R3 终态对账：`__tests__` 组迁出 53、主仓保留 4（改判 3 件 + cli-transport-dsh 证据件收割恢复 6ba4e8bf）；`services` 生产件迁出 0（改判 3 留主仓，其余 23 件门禁回退，段三接续）。改判六件主仓 tracked 正本路径（task_1798026126645_10 复核在位）：`src/app/services/persistence/chat-history.ts`、`src/app/services/persistence/exp-record.ts`、`src/app/services/chat-transport-bridge.ts`、`src/app/__tests__/persistence/chat-history.test.ts`、`src/app/__tests__/persistence/exp-record.test.ts`、`src/app/__tests__/chat-transport-bridge.test.ts`。

> **【迁移段二执行纪要（2026-12-23 收割）】**三轮派单链：task_1798017258657_4（试锋/dsh，wall_clock_timeout，收尸 651 件纯删除 bbbd48fe）→ task_1798022358007_7（wall_clock_timeout，收尸 175c574c：六类删除+chat-history/exp-record 恢复+gateway 改接 DAO+sync ply2d 扩面+双 tsconfig 收窄；world 仓 060a45b 迁入 117 文件逐 blob 核验一致、3f07b09 electron 零 server runtime import）→ task_1798026126645_10（write_scope_violation：worker 交付以 head==base+自报清单提交，把 61 个物化未跟踪件扫进 changes 被拒；工作本身三轮 jest 收口 23→13→终验定性）。父会话验尸收割（seg-one 先例 c30a4119 同款）：主仓 84713ff5+c01e47c3+6ba4e8bf+4bfa6268+1c47836b 合入，docs 本回写随收。**段二实测边界结论：src/app 生产件全删集下主仓门禁红（app 面编译与源文本守卫仍引用），故本段落地=资产/测试随迁面+边界整改；生产件迁移须段三先重挂 import（entry-paths/守卫/gateway 消费方）再删。** worker 交付机制缺陷（零 commit、head==base 交付、未跟踪件入账）已记治理证据（timeout_ms 1h/轮上限为另一实证），归治理专项批次。

### 1.6 归属汇总

| 归属 | 主仓当前跟踪 | 判定 | 备注 |
|---|---:|---|---|
| `stratix-world`（已落地） | 0 文件（`src/{electron,hud,world}` 全部出树） | **迁** | World 仓 `git ls-files src` = **744 文件**（task_1798022358007_7 回写时点实测） |
| `stratix-world`（已执行） | **104 个双跟踪 `src/` 文件已裁**：98 迁出主仓（`services` 30 + `__tests__` 52 + `main` 12 + `dev` 6 + `fx` 3 + `demo` 1，主仓文件级删除）；6 件改判留主仓（`chat-transport-bridge`、`persistence/chat-history`、`persistence/exp-record` + 3 个同名单测，见 §1.5 注）。根级随行：`index.html`/`vite.config.ts`/`playwright.config.ts` 已迁出 + 主仓删除、npm 白名单条目已删；资产 366（`public` 49 + `assets` 15 + `vendor` 302）已删；`texture-previews` 61 + `tools` 56 已迁出主仓；`electron.config.json` / `tsconfig.electron.json` / `tsconfig.json` 组留主仓（过渡份，`tsconfig.electron.json` include 已收窄为 `src/electron/**/*` + `src/app/entry-paths.ts`） | **迁（已执行）** | 见 §2.3；主仓构建面由 dev 回退副本（§2.1）兜底 |
| `server` | 主仓 `git ls-files src` = **1 527 文件**（`app` 730 / `stratix-gateway` 346 / `core` 246 / 其余 205） | **留** | 其中含 104 个双跟踪文件待裁 |
| `contracts` | 13 文件（`src/core/types.ts` 等） | **留（发包）** | `move-manifest.md` §4 |

**一句话**：**World 面源码本身已经分家（`2af89f9f`）；真正没收口的是「双跟踪」那一层——104 个 `src/` 文件 + 366 个资产
+ 9 个已分叉的根级配置在两仓同时被跟踪，以及主仓构建面（vite / electron / CI）仍强依赖 World 源码。**

**【task_1798022358007_7 回写】**上述「双跟踪」层已收口：104 文件裁毕（98 迁出 + 6 改判留主仓），366 资产 + `index.html`/`vite.config.ts`/`playwright.config.ts` 已迁出主仓并删除，主仓构建面改走 dev 回退副本（§2.1）+ 收窄后的 `tsconfig.electron.json` include。

---

## 2. 重叠分叉分析（主仓 `src/world` ↔ `stratix-world`）

### 2.1 主仓 `src/world` 的真实身份：dev 回退副本，**不是源码**

| 事实 | 取证 |
|---|---|
| 主仓 git 索引里**没有** `src/{electron,hud,world}` | `git ls-tree HEAD src/` → 13 个一级目录，**无** `electron` / `hud` / `world` |
| 它们在主仓被**显式忽略** | `.gitignore:149-151`：`/src/electron/` `/src/hud/` `/src/world/`，注释：「`scripts/sync-dev-fallback.mjs` 会在本仓把回退副本物化回这三棵目录（未跟踪文件）」 |
| 物化脚本**只读**对端仓 | `scripts/sync-dev-fallback.mjs:11-13`（纪律 1：「只读对端仓 —— 本脚本不写 stratix-world 一个字节」） |
| 物化副本**不进 git** | 同文件纪律 2；`.gitignore` 豁免即为此设 |

⇒ **主仓 `src/world` 与 `stratix-world/src/world` 的关系 = 「同一份源码的两份物化副本」，不是两个分叉的实现。**

### 2.2 逐字节对照：主仓回退副本 ↔ World 仓 tracked 源码

```text
$ cd /home/hotjp/Work/stratix && diff -rq src/world /home/hotjp/Work/stratix-world/src/world
  → 30 条差异，**全部**形如「只在 stratix-world 中存在：…*.test.ts」（含 __tests__ 目录本身）
$ diff -rq src/electron /home/hotjp/Work/stratix-world/src/electron
  → 1 条差异：只在 stratix-world 中存在：__tests__
$ diff -rq src/hud /home/hotjp/Work/stratix-world/src/hud
  → 140 条差异，全部是 *.test.ts / __tests__
```

差异的唯一成因是物化规则本身：`scripts/sync-dev-fallback.mjs:56` 的
`SKIP_PATTERNS = [/(^|\/)[^/]*\.test\.ts$/, /(^|\/)[^/]*\.spec\.ts$/]`（用例归 World 仓所有，主仓不重复跑；
`__tests__/helpers/**` 夹具照常物化）。

**结论 A（World 面以哪边为准）**：**以 `stratix-world` 为准**。它是 tracked 的真相源，主仓侧是派生物；
当前两者对**非用例文件逐字节一致**，没有内容冲突，不需要做「谁更新」的比对。

### 2.3 真正的分叉面：104 个**双跟踪**文件

`src/{electron,hud,world}` 出树后，World 面的**客户端代码**（`src/app/main`、部分 `src/app/services`、对应用例）
在**两仓同时被 git 跟踪**：

```text
$ comm -12 <(主仓 git ls-files src) <(World 仓 git ls-files src) | wc -l
104
分布：src/app/__tests__ 42 + src/app/services 17 + src/app/main 11 + src/app/__tests__/persistence 9
     + src/app/services/persistence 6 + src/app/dev 6 + src/app/services/remote-store/__tests__ 4
     + src/app/fx 3 + src/app/services/remote-store 2 + __tests__/helpers 1 + services/session-history 1
     + src/app/main/__tests__ 1 + src/app/demo 1
```

其中 **102 个逐字节相同**，**2 个不同**：

| 文件 | 差异 | 判定 |
|---|---|---|
| `src/app/main/main-entry.ts` | **仅 import 顺序差 12 行**（`mission-settlement-ledger-reseed`、`battlefield-dispatch-dialog`、`world/objects/task-building` 三组的先后位置不同）⇒ **语义等价** | 以**主仓**为准（主仓版本 `2026-12-21 2aed1a2c` 较新；World 仓版本 `2026-12-19 739c08c`），迁移段把主仓版覆盖过去即可 |
| `src/app/__tests__/battlefield-play-layer.e2e.test.ts` | 主仓版多出**负载自适应等待预算**（`helpers/load-budget`、基准 20 s × 最多 3 倍因子、jest 超时对齐），World 仓版是旧的固定 5 s 口径 | 以**主仓**为准（该改动是 `task_1797854254594_12` 的负载伪红治理，World 仓侧缺） |

**结论 B（双跟踪必须收敛）**：104 个双跟踪文件是**「真相唯一」的红线区**。迁移段要么 `git rm` 主仓侧（World 面归 World），
要么 `git rm` World 仓侧（server 面归主仓）——**不允许继续两边都跟踪**。
（实测这 104 个**全部是 World 面向的客户端代码**（组合根 + 客户端服务 + 对应用例），World 仓侧没有 server 面的双跟踪文件
⇒ 实际动作就是**主仓侧 `git rm`**，World 仓侧保留。）

### 2.4 反向重叠：World 仓里也有 server 副本，且**已经分叉 43 处**

World 仓同样用 dev 回退机制把 server 侧模块物化进来（方向相反）：

```text
$ cd /home/hotjp/Work/stratix-world && sed -n '32,41p' .gitignore
/src/agent-platform/  /src/app/  /src/core/  /src/stratix-agent/  /src/stratix-core/
/src/stratix-data-store/  /src/stratix-database/  /src/stratix-gateway/
/src/stratix-openclaw-adapter/  /src/stratix-tailscale/
```

即 **World 仓工作树里的 `src/core`、`src/app`、`src/stratix-gateway` 等不是本仓源码，是主仓的物化副本**。
把它们与主仓 tracked 版本逐文件 `cmp`：

| 目录 | 相同 | **已分叉** | 主仓独有（World 侧根本没有） |
|---|---:|---:|---:|
| `src/core` | 115 | **7** | 7 |
| `src/app` | 250 | **19** | 91 |
| `src/stratix-gateway` | 62 | **17** | 68 |
| `src/stratix-agent` | 1 | 0 | **51** |
| `src/stratix-core` | 3 | 0 | **46** |
| 其余（database / data-store / agent-platform / openclaw-adapter / tailscale） | 44 | 0 | 21 |

（口径：**非测试文件** —— 两边都排除 `__tests__/**` 与 `*.test.ts`；测试文件的分叉不在本次清点范围。）

**43 个分叉文件全部是「主仓更新、World 侧陈旧」**（抽样取证）：

```text
$ 主仓 git log -1 --format='%ad' -- src/core/mission/machine.ts
2026-12-21      (55f98c95)
$ 主仓 git log -1 --format='%ad' -- src/stratix-gateway/mcp/server.ts
2026-12-22      (c7e31176)
$ 主仓 git log -1 --format='%ad' -- src/app/services/task-service.ts
2026-12-22      (5a308b3c)
$ World 仓 git log -1 -- src/core/mission/machine.ts   → 空（该路径被 .gitignore，无历史）
$ World 仓 git log -1 -- src/app/main/main-entry.ts    → 2026-12-19 (739c08c)
```

分叉清单（server 面，共 43 个；**全部以主仓为准**）：
`src/core/`：`dispatch/index.ts`、`mission/index.ts`、`mission/machine.ts`、`mission/manager.ts`、
`needs-you/delivery-lineage.ts`、`task/claim.ts`、`usage/usage-extract.ts`；
`src/app/services/`：`agent-detector.ts`、`cli-transport/{adapters/openclaw,manifest,runtime,sandbox-whitelist,transport}.ts`、
`dispatch-contract-question{,-node}.ts`、`persistence/task-record-dao.ts`、`task-delivery-base-stale{,-node}.ts`、
`task-delivery-node.ts`、`task-result{,-node}.ts`、`task-service.ts`、`task-workspace-lifecycle{,-node}.ts`、`usage-reading.ts`；
`src/stratix-gateway/`：`mcp/server.ts`、`mcp/tools/{contract-consistency,governance,mission,orchestration,pull,task,unit-balance,usage}.ts`、
`mcp/types.ts`、`service/{agent-detection,boot,mission-report,retained-workspace-reclaim,stratix-service,task-execution,task-path-authorization}.ts`。

### 2.5 裁决表（迁移段直接照用）

| 面 | 真相源 | 另一侧处置 | 依据 |
|---|---|---|---|
| World 渲染面（`src/{electron,hud,world}` + `src/app/{main,dev,fx,demo}` + World 面向客户端服务 + 对应用例） | **stratix-world** | 主仓 `git rm`；主仓保留 dev 回退**物化副本**（不进 git） | §2.2 逐字节一致；§1.2–1.3；owner 定调 |
| 组合根 `src/app/main/main-entry.ts` | **stratix-world**（内容取主仓较新版） | 主仓 `git rm` | §2.3 差异仅 import 顺序 |
| server 面（`src/core` / `src/stratix-gateway` / `src/app/services` 其余 / `src/{stratix-*,agent-platform}`） | **主仓** | World 仓侧**本就不跟踪**（`.gitignore:32-41`）⇒ 重跑 `sync:dev-fallback` 刷新物化副本即可（不产生提交） | §2.4 43 处分叉全部主仓更新 |
| 契约（`packages/contracts`） | **主仓发布**，两仓消费 | 契约**测试**两侧各留一份（刻意双份，内容相同） | `stratix-world/.gitignore` 契约段注释 |
| 根级配置（`package.json` / `jest.config.js` / `tsconfig*.json` / `.gitignore` / `ci.yml` / `README.md` / `electron.config.json` / `sync-dev-fallback.mjs`） | **各仓各一份**（9 个已分叉文件须逐条裁决，见 §4.1 S2） | 允许分叉，但须各自自洽 | §1.4 / §2.4 的 diff 清单 |

---

## 3. 跨仓 import / 引用清点

### 3.1 读法（必须区分两类「world」）

主仓 `src/stratix-gateway` 里有大量**名字带 world 的 server 内部模块**（`service/world-persist.ts`、`service/world-snapshot.ts`、
`service/world-restore.ts`、`api/websocket/world-sync/*`、`mcp/tools/world.ts`）——**它们属于 server 面，与 `src/world` 无关**，
不属于本次清点。下表只收**真正指向 `src/world` / `src/electron` 目录**的引用。

取数命令（主仓，只读）：

```bash
cd /home/hotjp/Work/stratix
git grep -n -E "from '[^']*(world|electron)[^']*'" -- src/core src/stratix-gateway src/app
```

### 3.2 `src/core` 与 `src/stratix-gateway`：**3 条**（全在用例里）

| # | 文件:行 | 引用 | 迁移后去向 |
|---|---|---|---|
| 1 | `src/core/__tests__/facility-vocabulary.test.ts:7` | `import { facilityTypeForKind as worldFacilityTypeForKind } from '../../world/objects/task-building'` | **改指**：该符号是「设施种类 ⇄ 任务建筑」的**纯映射**，属契约语义 ⇒ 迁移段把它提到 `@stratix/contracts`（或 `src/core` 内的等价常量），用例改指契约；**禁止**为它保留 `src/world` 的 dev 回退依赖 |
| 2 | `src/core/__tests__/task-contract-seven-eight.test.ts:6` | `import { MapBoard } from '../../world/objects/task-building'` | **改指**：`MapBoard` 是世界态数据结构，属 `WorldState` 契约面 ⇒ 同 #1 一并入契约（`src/core/types.ts` 已在 contracts 归属内，`move-manifest.md` §4.1） |
| 3 | `src/stratix-gateway/api/websocket/world-sync/__tests__/ix-02-downlink-e2e.test.ts:44` | `import { createWorldBridge, type WorldScenePort } from '@/world/bridge/bus-adapter'` | **改指**：`WorldScenePort` 已是 world-sync 协议的一部分（`src/stratix-gateway/api/websocket/world-sync/protocol.ts` 属 contracts 归属）⇒ 把 `WorldScenePort` 契约入包，用例改指契约；`createWorldBridge` 实现留在 World 仓，用例改为**契约级替身** |

> **server 生产代码对 `src/world` 的依赖 = 0 条**（`src/core` 与 `src/stratix-gateway` 的**非测试**文件零命中）。
> 也就是说：**server 面的纯净性已经成立**，剩下的 3 条全是用例对契约的依赖 ⇒ 迁移段用「契约提包」即可切断。

### 3.3 `src/app` 生产代码：**13 个文件 / 52 行**（另 1 行是 server→server 引用，见表末）

| 文件 | 行 | 引用 | 迁移后去向 |
|---|---|---|---|
| `src/app/main/main-entry.ts` | 271, 273, 274, 275, 276, 277, 280 | `../../world/appearance/{character-composer,character-look,code-fx-sources,fx-asset-path,fx-palette,part-registry,task-animation}` | **迁**（文件整体随迁 World 仓） |
| `src/app/main/main-entry.ts` | 283 | `../../world/bridge/bus-adapter`（`projectOverviewItems`, `WORLD_STATE_READ_KEY`） | **迁**；其中 `WORLD_STATE_READ_KEY` 是**跨仓注入键**（`main-entry.ts:2379` 用 server 侧 `worldStore.getState()` 往 registry 注入该键）⇒ 随迁时**复制一份进契约面** |
| `src/app/main/main-entry.ts` | 284, 285 | `../../world/camera/{camera-math,camera-nav}` | **迁** |
| `src/app/main/main-entry.ts` | 287, 289 | `../../world/{input-focus,motion}` | **迁** |
| `src/app/main/main-entry.ts` | 297, 299, 300, 307, 308 | `../../world/objects/{pose-projection,replay-priority,task-building,unit-registry,unit-sprite-source}` | **迁** |
| `src/app/main/main-entry.ts` | 314, 316, 318, 320, 321 | `../../world/scenes/{BattlefieldScene,LobbyScene,fx-asset-scene,scene-switch}`、`../../world/time-mode` | **迁** |
| `src/app/main/camera-view-port.ts` | 25 | `../../world/bridge/bus-adapter`（`ProjectOverviewItem`） | **迁**（类型随迁；契约面同时提一份） |
| `src/app/main/day-night-preference.ts` | 22 | `../../world/time-mode`（`resolveTimeMode`, `TimeModePreference`） | **迁** |
| `src/app/dev/fx-code-dev-main.ts` | 36, 37 | `../../world/appearance/fx-palette`、`../../world/objects/code-fx-layer` | **迁** |
| `src/app/dev/hello-loop-entry.ts` | 32 | `../../world/scenes/BattlefieldScene` | **迁** |
| `src/app/fx/code-fx-sources.ts` | 32 | `../../world/objects/code-fx-layer` | **迁** |
| `src/app/fx/fx-code-pixelfx.ts` | 34 | `../../world/objects/code-fx-layer` | **迁** |
| `src/app/services/appearance-environment.ts` | 19 | `../../world/appearance/spritesheet-path` | **迁** |
| `src/app/services/appearance-preview-game.ts` | 33 | `../../world/appearance/constants` | **迁** |
| `src/app/services/appearance-preview-service.ts` | 26, 27, 28, 29, 30 | `../../world/appearance/{appearance-randomizer,brand-presets,character-composer,constants,part-registry}` | **迁** |
| `src/app/services/character-bake-service.ts` | 32, 36, 37, 38, 39, 40, 41 | `../../world/appearance/{bake-cache-key,bake-sheet-meta,character-composer,composer-version,constants,part-registry,types}` | **迁** |
| `src/app/services/character-bake-store.ts` | 21, 22 | `../../world/appearance/{bake-cache-key,bake-sheet-meta}` | **迁** |
| `src/app/services/unit-sprite-source.ts` | 27, 31, 32, 39, 40 | `../../world/appearance/{character-composer,constants,part-registry}`、`../../world/objects/{unit-sprite-sheet,unit-sprite-source}` | **迁** |
| `src/app/services/remote-store/remote-store.ts` | 79 | `../../../stratix-gateway/api/websocket/world-sync/protocol` | **保留（server 面）**：这是 server→server 引用（world-sync 协议属 contracts）⇒ 不属本次迁移；迁移段只须保证该协议在两仓都从契约包取。**它是被 §3.1 宽正则（名字含 `world`）带出来的第 53 行**，不属于 `src/world` 引用 |

> 补充（同属 World 面、但引用的是 `src/hud`）：主仓生产代码对 `src/hud` 有 **86 行 / 19 个文件** 的引用
> （`src/app/main/*` 10 个、`src/app/services/*` 9 个）⇒ 同样随迁，裁决口径与上表一致。

### 3.4 `src/app` 用例：**13 个文件**

`src/app/__tests__/` 下**真正**以相对路径引用 `src/world` 的用例（`git grep -l -E "from '[^']*(\.\./)+world/" -- src/app/__tests__` ⇒ 13 个）：
`appearance-preview-service.test.ts:12,13,17`、`camera-view-port.test.ts:15`、`character-bake-degrade.test.ts:22-26,30`、
`character-bake-fixture.test.ts:18,19,23`、`character-bake-service.test.ts:15,16,20`、`hello-loop.test.ts:27,28`、
`persistence/position-seed-owner.test.ts:23`、`project-overview-click.test.ts:8`、`remote-scene-state-replay.test.ts:36,37`、
`rts-focus-search.test.ts:20`、`rts-overview-chrome.test.ts:17,18`、`task-214-closed-loop.test.ts:14-16,21`、
`unit-sprite-source.test.ts:13-16,22`。

> **假阳性提醒**：`src/app/__tests__/world-focus-navigation-instance-gate.test.ts:26` 会被宽正则
> `from '[^']*(world|electron)[^']*'` 带出来，但它 import 的是 `../services/world-focus-navigation`（**服务面**），
> **不引用 `src/world`** ⇒ 迁移段按「留在主仓」处理。

⇒ 处置分两类：
- **被测对象在 World 面**（appearance / camera / unit-sprite / rts 覆盖 / task-214 闭环 / project-overview / hello-loop / remote-scene-state-replay / position-seed-owner）⇒ **随迁**。
- **用例同时借了 World 的类型与服务面的模块**（`rts-focus-search.test.ts:20` 引 world、`:21` 引 `../services/world-focus-navigation`）⇒ **随迁 + 服务面部分改指契约**。

### 3.5 `src/electron`：**0 条 import**，但有 4 类非 import 耦合

| 类别 | 位置 | 迁移后去向 |
|---|---|---|
| 编译面 | `tsconfig.electron.json:55` include `src/electron/**/*` + `src/app/entry-paths.ts` + **10 个 server 目录**（agent-platform / stratix-{core,gateway,data-store,database,openclaw-adapter,tailscale,agent,lra-bridge,nocodb}） | **迁**：include 面迁到 World 仓；主仓过渡期保留 |
| 测试面 | `jest.config.js:27` `'!src/electron/**'`（注释：主进程只在 electron 运行时里跑，jest(node env) 覆盖没意义） | **迁**（World 仓 jest 配置同样排除） |
| 打包面 | `scripts/bundle-electron.js:18-19`（读 `dist/electron/electron/main.js`）、`scripts/fix-electron-require.js`、`electron.config.json:5` `extraMetadata.main` | **迁**（桌面打包面归 World 仓） |
| 启动面 | `package.json` 的 `electron` / `electron:dev` / `electron:build` / `build:electron` / `demo`（`--electron`）/ `smoke:electron`；`scripts/dev.mjs --electron` | **迁**（World 仓补 `main` + `build:electron` + electron-builder 后，主仓删或改为转发）——**已知残留**见 `stratix/docs/repo-split/desktop-distribution-channel.md` §5.4：根 `main` 已改指 CLI 入口 ⇒ 开发态 `electron .` 会解析到 CLI 入口 |

### 3.6 主仓**构建 / 运行面**对 World 的依赖（最容易漏的一类）

| 位置 | 依赖 | 迁移后去向 |
|---|---|---|
| `vite.config.ts:6` | `import { FX_DIR_NAME } from './src/world/appearance/fx-asset-path'` | **迁**（vite 配置随迁） |
| `vite.config.ts:17` | `FULL_RELOAD_DIRS = ['src/app','src/hud','src/core','src/world']` | **迁** |
| `vite.config.ts:427` | `build.outDir = 'dist/frontend'` | **迁** |
| `src/stratix-gateway/index.ts:1527` | `if (process.env.STRATIX_SERVE_FRONTEND === '1')` ⇒ gateway **静态托管 `dist/frontend`** | **裁决**：server 面是否保留「托管前端」能力？保留则 server 需要 World 构建产物（跨仓发布物）；不保留则该能力整体迁 World 仓 ⇒ **迁移段必须裁决**（登记在 §5.2） |
| `package.json:22`（`files` 白名单含 `dist/frontend/`） | npm 包**会带** World 前端构建产物 | **删**（与「npm 只发服务」冲突；实测 `npm pack --dry-run` 清单含 `index.html`） |
| `scripts/sync-dev-fallback.mjs` | 主仓物化 World 面 → `src/{electron,hud,world}` | **留（过渡期）**：它是主仓「能编译、能跑测试」的前提；迁移段收口后仍需它，直到主仓不再引用 World 面 |
| `scripts/check-build-green.mjs:48` | 断言 `dist/frontend/index.html` 在位 | **随 vite 面迁**（或删） |

### 3.7 `e2e-tests/`（71 文件）逐文件归属

取数：`git grep -c -E "src/(world|hud|electron)/" -- <file>`（引用 World 面的计数）与
`git grep -c -E "src/(core|stratix-gateway|app/services)/" -- <file>`（引用 server 面的计数）。
⚠️ 计数是**行命中数，含注释里的路径提及**（例如 `e2e-tests/perf-baseline/scene-marks.ts` 的 4 行全部是注释中的
`/src/world/scenes/*.ts` 路径）⇒ 该表用于**分流粗判**，逐条处置前须再看一眼是不是注释。

| 类别 | 文件 | 判定 |
|---|---|---|
| **World 面（迁）** | `e2e-tests/play-layer/harness.ts`（world/hud 9 / server 3）、`e2e-tests/m1-instance-switch/instance-switch-process.ts`（6 / 16）、`e2e-tests/perf-baseline/scene-marks.ts`（4 / 0）、`e2e-tests/demo-flow.e2e.mjs`（2 / 3）、`e2e-tests/lib/wizard-probe.mjs`（2 / 0）、`e2e-tests/qa-full-flow.e2e.mjs`（2 / 4）、`e2e-tests/perf-baseline/vite-server.ts`（1 / 0）、`e2e-tests/perf-baseline/perf-build.ts`（1 / 0）、`e2e-tests/m1-instance-switch/phaser-stub.ts`（1 / 0）、`e2e-tests/character-creation-flow.e2e.mjs`（1 / 1） | **迁**（World 仓） |
| **server 面（留）** | `m1-instance-switch/*`（`fake-cli.ts` / `schema-baseline.ts` / `.e2e.mjs`）、`m0-project-context/*`、`m2-end-to-end/*`、`qa-full-flow/qa-service-process.ts`、`service-resident/*`、`session-domain/*`、`perf-baseline/perf-service-process.ts`、`probes/*`、`lib/{cdp,service-harness,shadow-dom}.mjs`、`demo-flow/fake-claude.mjs`、`lobby-empty-card/*`、`m1-instance-switch/scene-manager-stub.ts` | **留**（主仓） |
| **跨界（拆分）** | `e2e-tests/m1-instance-switch/instance-switch-process.ts`、`e2e-tests/play-layer/harness.ts`、`e2e-tests/qa-full-flow.e2e.mjs` —— 同时引用 World 与 server | **拆**：跨仓剧本按 `stratix/docs/repo-split/cross-repo-report.md` 的「起真 server + 对端前端」编排口径迁到 World 仓，主仓保留纯 server 部分 |
| **夹具** | `e2e-tests/fixtures/**`（18 个 `.stratix/` 场景夹具） | **随各自剧本走**（server 夹具留主仓，World 夹具迁 World 仓） |

---

## 4. 迁移段执行计划

### 4.1 步骤顺序（S0–S8）

> 顺序原则：**先修工具与账本，再动代码；先让门禁能跑，再改被门禁看的东西**。每步一个提交、可单独 revert。

| 步 | 动作 | 落点 | 为什么是这个顺序 |
|---|---|---|---|
| **S0** | 冻结基线：记录三仓 HEAD + `scripts/repo-split/manifest.json` 快照 + `git ls-files src` 快照 | 主仓 `scripts/repo-split/` | 后续每一步都要能说清「改前是什么」 |
| **S1** | **修 manifest 生成器**：`scripts/repo-split/gen-manifest.mjs` 现在从 `git ls-files src` 取文件集（`:530`）⇒ 物理出树后**静默丢掉 538 条 World 条目**（实测：manifest 1 944 条 vs 当前 tracked 1 527 条；差 538 已出树 + 121 新增未归属）。修法：加 `--base <sha>` 或改为「主仓 tracked ∪ World 仓 tracked」双源集合，并补一条自断言（覆盖缺口 ⇒ 非零退出） | 主仓 `scripts/repo-split/gen-manifest.mjs` + `manifest.json` | **不先修，迁移段会拿着一份少 538 条的账本做决策** |
| **S2** | 逐条裁决 9 个**双跟踪且已分叉**的根级文件（`electron.config.json` / `ci.yml` / `.gitignore` / `jest.config.js` / `package.json` / `README.md` / `sync-dev-fallback.mjs` / `tsconfig.json` / `tsconfig.test.json`）+ 2 个分叉 `src/` 文件（§2.3），每条写下「以哪边为准 + 为什么 + 证据路径」 | 两仓各一份裁决记录（建议落在 `docs/repo-split/split-ledger.md`） | 双跟踪是「真相唯一」红线；先裁决再动手，避免边改边吵 |
| **S3** | 收**发布面残留**：主仓 `package.json#files` 删 `index.html` 与 `dist/frontend/`（npm 只发服务）；同步 `scripts/check-build-green.mjs` 的前端断言 | 主仓 `package.json` | 与 owner 定调直接冲突的一处，且改动面最小、风险最低 |
| **S4** | **收敛双跟踪**：`git rm` 主仓侧 104 个 World 面 `src/` 文件（内容取 §2.3 裁决后的版本）；World 仓侧的 server 副本**本就不被跟踪**（`.gitignore:32-41`）⇒ 只需在 World 仓重跑 `npm run sync:dev-fallback` 刷新那 43 个已分叉副本（**不产生提交**） | 两仓 | 这是「物理出树」的**收尾**：104 个双跟踪文件回到单一真相源 |
| **S5** | **切跨仓引用**：§3.2 的 3 条（core 2 + gateway 1）改为「契约提包 + 用例改指」；§3.4 的用例随迁/改指；§3.6 的 `STRATIX_SERVE_FRONTEND` 托管能力裁决 | 主仓 `src/core/types.ts` / `packages/contracts` / 用例 + 两仓 | 引用面清零是「server 面纯净」的完成标志 |
| **S6** | **接线 CI 与桌面面**：① 主仓 `ci.yml` 的 verify job 增加对端仓检出（`actions/checkout` `repository: stratix-rts/stratix-world` `path: ../stratix-world`）或把 `build:frontend` / `build:electron` 从主仓 CI 摘掉；② World 仓 `ci.yml` 的 typecheck job 去掉 `continue-on-error: true` 并接上 `sync:dev-fallback -- --server ../stratix`；③ World 仓补 `package.json#main` + `build:electron` + electron-builder（`desktop-distribution-channel.md` §2.2「落地要补的」1 条） | 两仓 `.github/workflows/ci.yml` + World 仓 `package.json` | **主仓 CI 现在结构性红**：GitHub runner 上没有 `../stratix-world` ⇒ `sync-dev-fallback` 找不到对端仓即 `process.exitCode = 1`（`scripts/sync-dev-fallback.mjs:196-200`）⇒ `npm run build`（`prebuild:frontend` 钩子）失败 |
| **S7** | **迁随行文件与资产**：`index.html` / `vite.config.ts` / `playwright.config.ts` / `tsconfig.electron.json` / `electron.config.json` / `public` / `assets` / `vendor` / `texture-previews` / `tools` / `e2e-tests` 的 World 面部分 | 两仓 | 收尾项，放在引用面清零之后 |
| **S8** | **跑双仓验证矩阵**（§4.2）并把结果写进 `reports/weak-model/<迁移段任务号>.md` | 主仓 `reports/weak-model/` | 交付证据 |

### 4.2 每步验证命令

**主仓（server 侧）**

```bash
cd /home/hotjp/Work/stratix
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run sync:dev-fallback      # 物化对端面（缺对端仓 ⇒ 退出码 1）
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build:backend           # 后端构建
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build:backend:face-check # backend face 校验
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run doctor                 # 18 项体检
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run start:verified          # 起服务并探活
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck              # 后端类型
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck:app          # 客户端面类型
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck:tests        # 用例类型
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm test -- --maxWorkers=4     # 全量 jest
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run check:contract-parity  # 契约双消费者一致性
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run lint -- src/           # 只 lint 改动文件（不全量）
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm pack --dry-run --json --ignore-scripts   # 发布面清单
```

**World 仓（视图侧）**

```bash
cd /home/hotjp/Work/stratix-world
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run sync:dev-fallback -- --server ../stratix
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run typecheck:tests
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm test -- --maxWorkers=4
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build                   # vite build
```

**契约包（两侧共用同一事实源）**

```bash
cd /home/hotjp/Work/stratix/packages/contracts
env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run build && npm test && npm pack
```

> 硬件纪律（`CLAUDE.md`）：`tsc` / `jest` / `eslint` **同时只跑一个**；全量 jest 按 `--maxWorkers=4` 估 500 s 一轮；
> 基准快照对比**必须同路径 checkout**（`/tmp` 下会假绿 / 假红）。

### 4.3 回滚点

| 回滚点 | 锚 | 适用 |
|---|---|---|
| R0 | `2af89f9f`（物理出树提交，主仓） | 整段拆仓动作的最粗回滚锚；`git revert 2af89f9f` 可把 World 面放回主仓索引（但**不恢复** World 仓侧的独立历史） |
| R1 | 每个 S 步一个提交 | 逐步 `git revert <sha>`；**禁止**跨步批量回滚（`src/app/main/main-entry.ts` 一类双跟踪文件在两仓都有份） |
| R2 | 两仓的 `reports/weak-model/<任务号>.md`（本段即 `task_1797921119772_29.md`） | 迁移段每个 S 步追加一行「做了什么 / 验证结果 / 残留」 |
| R3 | dev 回退副本（未被跟踪） | 迁移段中途若主仓编译红，**先跑 `npm run sync:dev-fallback` 重物化**而不是回滚提交 —— 物化面是可再生的 |

### 4.4 git 历史取舍的记录方式

**事实**：两仓的提交对象**不同源**。

```text
$ cd /home/hotjp/Work/stratix-world && git log --oneline -- src/world/appearance/part-registry.ts | tail -1
609c420 v3.3(209/CP-04): 烘焙缺件分级——合法缺失不阻断
$ cd /home/hotjp/Work/stratix && git cat-file -t 609c420
致命错误：Not a valid object name 609c420        ← 主仓**没有**这个对象
$ cd /home/hotjp/Work/stratix && git log --all --oneline --grep="烘焙缺件分级" | head -1
b0b40f06 v3.3(209/CP-04): 烘焙缺件分级——合法缺失不阻断   ← 主仓对应提交是**另一个 sha**
```

⇒ World 仓由 `git filter-repo` 拆出（`stratix-world/package.json` description 自述「git filter-repo 保历史」），
**提交 sha 全部改写** ⇒ **不能用 sha 互引历史**，否则记录会指空。

**记录方式（建议，迁移段落地）**：两仓各放一份 `docs/repo-split/split-ledger.md`，逐条记：

| 列 | 内容 |
|---|---|
| 路径 | 仓内相对路径 |
| 归属 | `server` / `stratix-world` / `contracts` |
| 判定依据 | 规则号（`S1`/`W1`/`T1`/`C1`…）或本次裁决的理由 |
| 证据路径 | 可复查的 file:line / commit 标题 / diff 结论 |
| 以哪边为准 | 「主仓」/「World 仓」/「各仓各一份」 |
| 内容指纹 | `sha256sum <file>`（**跨仓可比的稳定标识**，不依赖 sha 互引） |
| 裁决人 / 日期 | 父会话或 owner |

**回滚记录**：每个 S 步的提交标题统一带前缀 `refactor(split):` + 步号（如 `refactor(split): S4 收敛 104 个双跟踪文件`），
便于 `git log --grep='refactor(split): S4'` 一把捞出整步回滚面。

### 4.5 本段实跑的基线（唯一一条编译类命令）

```text
$ cd /home/hotjp/Work/stratix-world
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" ./node_modules/.bin/tsc -p tsconfig.json --noEmit
real 0m9.297s        EXIT=0        （无诊断输出）
$ … tsc --version
Version 5.9.3
$ … tsc -p tsconfig.json --noEmit --listFiles | grep -c "^/home/hotjp/Work/stratix-world/src/"
795
```

⇒ **World 仓当前类型面是绿的**，且确实覆盖了 795 个 `src/` 文件（含物化进来的 server 副本）。
⇒ 迁移段可用「World 仓 typecheck 绿 / 红」作为 S4–S7 的第一道回归信号。

---

## 5. 待裁决 / 遗留风险（交父会话）

### 5.1 Electron 壳直接依赖 server runtime（最高优先级）

`stratix-world/src/electron/main.ts` 直接 import `stratix-gateway/service/task-execution`、`stratix-database`、
`stratix-openclaw-adapter`、`stratix-tailscale`、`agent-platform/ipc` ⇒ **桌面生产包会带 server/core runtime**，
与 PLAN §包的边界第 3 条（CI 禁令）直接冲突，也与 `desktop-distribution-channel.md` §2.2「桌面端构建**不引入** server/core runtime」冲突。
**迁移段必须在发桌面包之前整改**（改为只依赖 `@stratix/contracts` + WS/REST，本地回退走 dev 包）。

### 5.2 server 是否保留「托管前端」能力

`src/stratix-gateway/index.ts:1527` 的 `STRATIX_SERVE_FRONTEND=1` 会静态托管 `dist/frontend`（World 构建产物）。
保留 ⇒ server 需跨仓拿 World 产物（要定发布顺序与版本兼容）；不保留 ⇒ 该能力整体迁 World 仓。
**这是 owner 口径问题，本段不自行裁决**，登记在此。

### 5.3 npm 包仍带 World 面

实测 `npm pack --dry-run --json --ignore-scripts`（主仓，无 `dist/` 产物时）清单 **13 条**，含 `index.html`；
`package.json#files` 还含 `dist/frontend/` ⇒ 有构建产物时会把 World 前端一并发进 npm 包。与「npm 只发服务」冲突 ⇒ S3 处理。

### 5.4 docs 仓分支基线陈旧

`docs/product-atlas` 的 merge-base 是 `c2ae86bd`（2026-12-03），**不含** `2af89f9f` ⇒ 其工作树里的
`src/{electron,hud,world}` 是 12-03 旧副本（与主仓出树前版本有 72 处差异）。本段只往 `reports/design/` 写文档，
未动其代码面；建议迁移段或文档线把该分支 rebase 到 master（或明确「docs 仓不承担代码真相源」并把代码面从该分支移除）。

### 5.5 `manifest.json` 已过期（538 条已出树 / 121 条未归属）

见 §4.1 S1。不修则迁移段的所有「按 manifest 切片」动作（`scripts/repo-split/cross-repo-check.mjs`、
`pack-server.mjs`、`backend-face.mjs`）都会拿一份**少 538 条**的账本做输入。

### 5.6 主仓 CI 结构性红

主仓 `ci.yml` 的 verify job 跑 `npm run build` 与 `npm run build:electron`，二者都经 `pre*` 钩子调用
`sync:dev-fallback`，而 GitHub runner 上**没有** `../stratix-world` 检出 ⇒ 脚本 `process.exitCode = 1`
⇒ 必红。World 仓 CI 则是自述「占位、未接线」的 typecheck job（带 `continue-on-error: true`）。
⇒ S6 接线。

---

## 6. 附：本文的复算命令清单

```bash
# 0. 三仓坐标
cd /home/hotjp/Work/stratix && git rev-parse --abbrev-ref HEAD && git log --oneline -1
cd /home/hotjp/Work/stratix-world && git rev-parse --abbrev-ref HEAD && git log --oneline -1
cd /home/hotjp/Work/stratix-docs && git rev-parse --abbrev-ref HEAD && git log --oneline -1

# 1. 主仓索引里已无 World 面
cd /home/hotjp/Work/stratix && git ls-tree HEAD src/ --name-only
grep -n -E '^/src/(electron|hud|world)/' .gitignore

# 2. 回退副本 vs World 仓 tracked 源码
cd /home/hotjp/Work/stratix && diff -rq src/world   /home/hotjp/Work/stratix-world/src/world   | wc -l   # 30
cd /home/hotjp/Work/stratix && diff -rq src/electron /home/hotjp/Work/stratix-world/src/electron | wc -l  # 1
cd /home/hotjp/Work/stratix && diff -rq src/hud     /home/hotjp/Work/stratix-world/src/hud     | wc -l  # 140

# 3. 双跟踪文件
cd /home/hotjp/Work/stratix && git ls-files src | sort > /tmp/a.txt
cd /home/hotjp/Work/stratix-world && git ls-files src | sort > /tmp/b.txt
comm -12 /tmp/a.txt /tmp/b.txt | wc -l        # 104
# 其中内容不同的两份：
diff /home/hotjp/Work/stratix/src/app/main/main-entry.ts /home/hotjp/Work/stratix-world/src/app/main/main-entry.ts

# 4. 跨仓 import 清点
cd /home/hotjp/Work/stratix && git grep -n -E "from '[^']*(world|electron)[^']*'" -- src/core src/stratix-gateway src/app

# 5. manifest 过期量
cd /home/hotjp/Work/stratix && node -e "const m=require('./scripts/repo-split/manifest.json');
const {execSync}=require('child_process');const t=new Set(execSync('git ls-files src',{encoding:'utf8'}).trim().split('\n'));
console.log(m.files.length, t.size, m.files.filter(f=>!t.has(f.path)).length, [...t].filter(p=>!m.files.find(f=>f.path===p)).length)"

# 6. 发布面残留
cd /home/hotjp/Work/stratix && env PATH="$(mise where node@23.11.1)/bin:$PATH" npm pack --dry-run --json --ignore-scripts | grep -o '"path":"index.html"'
```
