# 桌面端分发渠道建议（不实现）

> 归属：`docs/repo-split/**`（拆仓发布面 · 任务号 `task_1797910484625_17`）。
> 性质：**建议文档** —— 本单只写建议，不实现任何渠道。落地证据见
> [`reports/weak-model/task_1797910484625_17.md`](../../reports/weak-model/task_1797910484625_17.md)。
> 前置阅读：[`move-manifest.md`](move-manifest.md)（归属词表）、[`version-matrix.md`](version-matrix.md)（依赖归属矩阵）。

## 0. 这份文档解决什么

owner 2026-12-22 11:12 定调：**npm 只发服务，Electron/视图层归 stratix-world 仓**。

本单（`task_1797910484625_17`）只做**发布面收口第一步**：把 npm 包的 `files` 白名单重划到
「CLI 服务必需集」，让 Electron/World 面**结构性地**不可能再混进 npm 包。
**源码物理迁移另立根治单**（本单不做迁移）。

本文件补上定调里还没落笔的那一半：**桌面端走哪条渠道发、两条发布面的边界怎么划**。
只给建议 + 取证，不实现。

## 1. 现状事实（取证，非推断）

| # | 事实 | 取证 |
|---|---|---|
| 1 | npm 包 `stratix` 的发布面 = 服务必需集；Electron/World/e2e 面已移出 | `package.json` 的 `files` 白名单（m16 重划后） |
| 2 | Electron 壳与 World 面的**源码**已物理在 stratix-world 仓 | `stratix-world/src/{electron,hud,world}/**` |
| 3 | stratix-world 仓**已持有** Electron 构建配置（`appId=com.stratix.app`） | `stratix-world/electron.config.json` |
| 4 | stratix-world 仓的 `package.json` **无 `main`、无 electron 构建脚本**（`build` 仍只是 `vite build`） | `stratix-world/package.json` |
| 5 | stratix-world 仓已声明消费 `@stratix/contracts` / `@stratix-rts/task-engine`（两个仓内包） | `stratix-world/package.json` 的 `dependencies` |
| 6 | 服务端仓与 World 仓共用同一套 `electron.config.json`（内容逐字相同） | 两仓 `electron.config.json` 对照 |
| 7 | 拆仓口径：生产 World 只依赖 contracts + WS/REST，**CI 禁止把 service/core runtime 打进 Electron 生产包** | `reports/design/repo-split/PLAN.md` §包的边界第 3 条（:322） |

**读法**：源码已经分家（事实 2），发布面本单收口（事实 1），**桌面端自己的分发管道还没建**（事实 4）。

## 2. 建议：两条发布面，两条渠道

### 2.1 服务面 —— 继续走 npm（不变）

| 项 | 建议 | 理由 |
|---|---|---|
| 渠道 | npm registry，包名 `stratix` | 已是事实；服务是 CLI/无头形态，npm 是自然消费面 |
| 内容 | CLI 服务必需集（本单白名单口径） | 与 `bin/stratix.js` 的 import 闭包逐项对得上 |
| 版本线 | 与服务端仓同号（当前 `0.1.2`） | 单仓单版本线，避免两套版本号对不上 |
| 安装形态 | `npm i -g stratix`（或 `npm i stratix` + `npx stratix`） | 本单冒烟已验证前缀隔离安装可用 |

### 2.2 桌面面 —— 建议走 **GitHub Releases + 系统包渠道**，不发 npm

**建议**：桌面端在 stratix-world 仓用 **electron-builder** 出包，产物挂 **GitHub Releases**，
并按平台补系统包渠道。

| 平台 | 产物 | 渠道 | 备注 |
|---|---|---|---|
| macOS | `dmg` / `zip` | GitHub Releases | 需公证 + 签名（未签名会被 Gatekeeper 拦） |
| Windows | `nsis` / `portable` | GitHub Releases | 需代码签名（SmartScreen） |
| Linux | `AppImage` / `deb` | GitHub Releases + 可选 apt 源 | AppImage 免安装，适合内部分发 |

**为什么不把桌面端也发 npm**：Electron 桌面应用不是 npm 消费形态（消费方是「双击启动的人」，
不是「`npm i` 之后 require 它的程序」）；发 npm 会让 `stratix` 这个包名同时指「服务」和「桌面壳」，
消费方无法分辨，与本次「npm 只发服务」的定调直接冲突。

**落地要补的（根治单范围，本单不做）**：

1. stratix-world 仓补 `main`（Electron 主进程入口，现缺）与 `build:electron` / `electron-builder` 脚本；
2. 桌面端构建**不引入** server/core runtime（PLAN §包的边界第 3 条的 CI 禁令要落成流水线规则）；
3. 桌面端与服务端**版本兼容**：沿用 `version-matrix.md` 的兼容窗口
   （server N 支持 World N 与 N-1；World N 支持 server N 与 N-1）；
4. 桌面端与服务端的连接面：World 侧只依赖 contracts + WS/REST，
   本地回退用 `@stratix/service` 内部 dev 包（`STRATIX_REMOTE!=1` 模式）。

### 2.3 两条发布面的边界表（本单的定稿口径）

| 面 | 发布渠道 | 内容 | 不含 |
|---|---|---|---|
| npm `stratix` | npm registry | CLI 必需集：`bin/` + 服务构建产物 + 仓内两包产物 + CLI 脚本 | Electron 壳、World/HUD 面、e2e 夹具、源码树、`docs/`、`public/` |
| 桌面端 | GitHub Releases（+ apt） | Electron 主进程 + 渲染层 + 像素资产 | server/core runtime（CI 禁令） |

## 3. 本单不实现 —— 明确边界

- 本单**只写**本文件这份建议，**不改**任何构建/分发脚本，不建渠道。
- 本单**不做**源码物理迁移（Electron/World 源码已在 stratix-world 仓；主仓仍需 dev 回退物化，
  由 `scripts/sync-dev-fallback.mjs` 负责，产物不进 git、不进生产包）。
- 本单**不动** `electron.config.json`（它在服务端仓是历史遗留，桌面端构建应由 World 仓自己拥有；
  迁移时机属根治单）。

## 4. 遗留与风险（交给父会话裁决）

1. ~~**`package.json` 的 `main` 字段**~~ —— **已由 `task_1797916618951_15` 根治**（见 §5）：
   根 `main` 已改指 CLI 真实入口 `dist/stratix-gateway/index.js`，Electron 入口改由
   `electron.config.json` 的 `extraMetadata.main` 独立钉住 ⇒ npm 发布面与桌面打包面彻底解耦。
2. ~~**`types` 字段**~~ —— 同单根治：`types` 改指 `dist/stratix-gateway/index.d.ts`，
   与 `main` **同目录同口径**（该文件确由 `npm run build:backend` 产出，且随 `dist/stratix-gateway/`
   白名单随包发布）。旧值 `dist/index.d.ts` 是历史遗留、**从来不由构建产出**。
3. **`stratix demo` 子命令**：它依赖 `src/` 源码树 + `vite`/`tsx`（构建期工具，不随 npm 包安装），
   因此**在装出来的 npm 包里本就不可用**（本单未改变这一事实，见报告 §4）。
   桌面端一旦在 World 仓成型，`demo` 的定位应由桌面端自己接管。

## 5. npm 恒打包 `main`：事实、取证与解耦修法（`task_1797916618951_15` 根治单）

> 本节是 §4 遗留风险 1、2 的**根治交付**：根 `package.json#main` 不再指向 Electron 壳，
> Electron 入口改由 `electron.config.json` 独立钉住 ⇒ npm 发布面与桌面打包面**不再共用一个字段**。
> 落地证据见 [`reports/weak-model/task_1797916618951_15.md`](../../reports/weak-model/task_1797916618951_15.md)。

### 5.1 事实：npm 恒打包 `main`，`files` 白名单反选压不住

**npm 恒打包 `package.json`「main」指向的文件**——这不是 npm 的疏漏，而是 npm-packlist 的**明文规则**：

- npm-packlist 的 `processPackage()` 会把 `main`（以及 `bin` 的每一项、`browser`）推进 **strict 规则**：
  `strict.push('!/${main}')`（`npm/node_modules/npm-packlist/lib/index.js`）。
- strict 规则的**优先级高于** `files` 白名单 ⇒ 只要 `main` 指到 `dist/electron/**`，
  这条路径就**必定**出现在 `npm pack` 的清单里，`files` 里再怎么反选都压不住。

**取证（父侧主检出，含 `dist/electron` 产物）**：`npm pack --dry-run` 清单实测含
`dist/electron/electron/main.js`（6.1 MB 的 Electron 壳）⇒ **npm 包仍在发 Electron 壳**。

本单工作树本身无 `dist/` 产物，故**从父侧主检出拷真实构建产物**进工作树
（`dist/stratix-gateway/index.js` 110290 B、`dist/stratix-gateway/index.d.ts` 7058 B，
另置一个 `dist/electron/electron/main.js` 占位），**只切 `main` 一个字段**做同树 A/B：

| 口径（同一工作树、同一份产物） | `main` 取值 | 清单总条数 | `npm pack --dry-run --json` 清单里的 `dist/electron/**` |
|---|---|---|---|
| 改前 | `dist/electron/electron/main.js` | 101 | **1 条**（`dist/electron/electron/main.js`）⇒ 泄漏 |
| 改后 | `dist/stratix-gateway/index.js` | 100 | **0 条** ✓（且 `main`/`types`/`bin` 三者均在包内） |

复现命令（`--ignore-scripts` 避开 prepare 生命周期噪音；stdout 从首个 `[` 起切 JSON）：

```bash
npm pack --dry-run --json --ignore-scripts > out.json 2>/dev/null
node -e "const fs=require('fs');const raw=fs.readFileSync('out.json','utf8');\
const j=JSON.parse(raw.slice(raw.indexOf('[')));console.log(j[0].files.filter(f=>f.path.startsWith('dist/electron')))"
```

另有**夹具包**等价干检（用根 manifest 真实 `main`/`types`/`bin`/`files` 造等价包 + 假 Electron 产物），
已固化成契约测试，见 §5.3。

### 5.2 修法：两个发布面各自持有自己的入口

根因不是「白名单没写全」，而是**两个发布面共用了根 `package.json#main` 一个字段**。
解法是**把字段拆开**，而不是继续和 `files` 白名单搏斗：

| 面 | 入口由谁决定 | 取值 | 为什么这样安全 |
|---|---|---|---|
| npm 发布面（服务） | 根 `package.json#main` | `dist/stratix-gateway/index.js` | npm 恒打包它，但它**在**白名单内（`dist/stratix-gateway/`）⇒ 恒打包不产生额外泄漏；且它是 CLI 真实入口（`bin/stratix.js` 的 `start` 子命令 require 的同一文件） |
| 桌面打包面（Electron） | `electron.config.json#extraMetadata.main` | `dist/electron/electron/main.js` | electron-builder 打包时用 `info.metadata.main` 当**应用入口**（`app-builder-lib/out/platformPackager.js:542`：`mainFile = ... \|\| this.info.metadata.main`），而 `extraMetadata` 会 deepAssign 进 metadata（`app-builder-lib/out/packager.js:284`）⇒ **根 `main` 改成什么，都不再影响 Electron 打包入口** |

配套：根 `types` 同口径改为 `dist/stratix-gateway/index.d.ts`——与 `main` 同目录、
**确由 `npm run build:backend` 产出**、随 `dist/stratix-gateway/` 白名单随包发布；
旧值 `dist/index.d.ts` 是历史遗留、从来不由构建产出（§4 风险 2 原文）。

### 5.3 门禁：`src/app/__tests__/npm-publish-electron-shell-gate.test.ts`

新契约测试（7 例，全绿）钉住上述语义：

- **静态断言**：根 `main` ⇒ CLI 入口且不在 `dist/electron/` 下；`types` 与 `main` 同目录；
  `files` 白名单不含 `dist/electron/**`；npm 恒打包的那几个路径（`main`/`bin`）都不在 `dist/electron/` 下；
  `electron.config.json#extraMetadata.main` 显式钉住 Electron 入口且 ≠ 根 `main`。
- **等价干检**（工作树无产物时也能钉住语义）：在**夹具目录**里用根 manifest 的真实
  `main`/`types`/`bin`/`files` 取值造等价包，放入**假 Electron 产物**
  `dist/electron/electron/main.js`，跑 `npm pack --dry-run --json` ⇒ 断言清单里 **0 条 `dist/electron/**`**，
  且 CLI 入口/声明文件/`bin/stratix.js` **确实在包里**（证明白名单本身是通的，0 条不是「什么都没装」）。
- **阳性对照**（门禁自身有鉴别力）：同一夹具把 `main` 改指 `dist/electron/electron/main.js` ⇒
  断言清单**确实带出**它 ⇒ 这条门禁不是空跑，真钉住了「npm 恒打包 main」这条事实。

### 5.4 一处残留（不改、只记录）

**Electron 开发态启动路径依赖根 `main`**：`npm run electron` / `scripts/dev.mjs` 走
`electron . --config electron.config.json`，Electron 的 default_app 解析应用入口时读的是**根
`package.json#main`**（实测：`Module._resolveFilename(cwd)` ⇒ 根 `main` 指向的文件）。
故根 `main` 改指 CLI 入口后，**开发态 `electron .` 会解析到 CLI 入口而非 Electron 入口**。

- 这**只影响开发态启动**（`npm run electron:dev` / `npm run electron`），**不影响 electron-builder 打包**（§5.2）。
- 桌面端已物理出树到 stratix-world 仓（`src/electron` 不在本仓 git 内）⇒ 桌面分发渠道归 World 仓；
  本仓开发态 Electron 启动属于**过渡期 dev 回退**。修法（World 仓 `package.json#main` 或
  `electron --app` 显式指入口）属**根治单 / World 仓范围**，本单按写域不擅自改 `scripts/`、`.gitignore` 之外的
  启动面，也不改 World 仓。
