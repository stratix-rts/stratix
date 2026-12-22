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
| 5 | stratix-world 仓已声明消费 `@stratix/contracts` / `@stratix/task-engine`（两个仓内包） | `stratix-world/package.json` 的 `dependencies` |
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

1. **`package.json` 的 `main` 字段**：现值 `dist/electron/electron/main.js`，
   而 Electron 产物已不在 npm 发布面 ⇒ 该字段在 npm 包内悬空。
   **本单不动它**（electron-builder 以根 `package.json` 的 `main` 作为应用入口，
   改了会打坏 `npm run electron:build`）。建议由根治单把它移进 `electron.config.json` / World 仓 manifest。
2. **`types` 字段**：现值 `dist/index.d.ts` —— 该文件**从来不由 `npm run build` 产出**（历史遗留，
   非本单引入）。同上，归根治单。
3. **`stratix demo` 子命令**：它依赖 `src/` 源码树 + `vite`/`tsx`（构建期工具，不随 npm 包安装），
   因此**在装出来的 npm 包里本就不可用**（本单未改变这一事实，见报告 §4）。
   桌面端一旦在 World 仓成型，`demo` 的定位应由桌面端自己接管。
