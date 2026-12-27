# server-pack —— 服务端 dev 包 manifest 模板

> 归属：`scripts/repo-split/**`（拆仓 M2 准备① 落点）。
> 用途：给 `scripts/repo-split/pack-server.mjs` 提供**服务端专用 manifest 模板**。

## 为什么用「模板」而不是给根 package.json 加 `files`

1. 根 `package.json` 是**整应用**（Electron 主进程 + Vite 前端 + HUD）的 manifest，`main` 指向
   `dist/electron/electron/main.js`；给它加 `files` 白名单会把「应用包」与「服务端内部 dev 包」
   两种语义混成一个 ⇒ 不可做。
2. 根 `package.json` 里**没有** `private` / `files` / `bin`；本次派单的合同明确「package.json 只许追加
   脚本条目（禁改既有条目）」⇒ 往根 manifest 加 `files` / `private` 越界。
3. 拆仓后**服务端仓**才是 `stratix` 这个 manifest 的宿主（见 `docs/repo-split/version-matrix.md` §7.1），
   而 `@stratix/service` 是**服务端的构建产物包**（PLAN「包的边界」第 3 条：内部 dev 包，World 侧作
   devDependency 消费）——两者是不同层级的包，需要各自独立的 manifest。

## 模板字段

| 字段 | 值 | 理由 |
|---|---|---|
| `name` | `@stratix/service` | PLAN「包的边界」第 3 条点名的内部 dev 包名 |
| `private` | `true` | 本单只验证「可打包可安装可 smoke」，**不做公开发布**；`private` 让 `npm publish` 被 npm 本身挡住 |
| `main` / `exports` | `dist/stratix-gateway/index.js` | 真机服务入口（`node dist/stratix-gateway/index.js`）。**注意**：入口的 standalone 自动启动判据是 `process.env.STANDALONE_MODE === 'true' \|\| !module.parent` ⇒ 「想只 require 不起服务」必须先把 `STANDALONE_MODE` 置成非 `'true'`（消费方 World 嵌入场景要注意这条） |
| `bin` | `stratix-service` → `bin/stratix-service.js` | 安装后 `node_modules/.bin/stratix-service` 可直接起独立服务（包装器只负责置 `STANDALONE_MODE='true'` 并 require 入口，**不**自己再调一次 `startGatewayService` —— 调两次会并发抢 SQLite 初始化） |
| `files` | `dist` / `packages` / `bin` / `pack-manifest.json` / `README.md` | 白名单：只带**服务��归属**的编译产物 + 仓内两个包的产物 + 打包清单 |
| `engines` | node `>=23.11.0 <24` / npm `>=10.9.0 <11` | 与根 `package.json` 的 engines 一致（仓库固定 Node 23.11.1 / npm 10.9） |
| `dependencies` | **留空占位** | 由 `pack-server.mjs` 从**打包产物自身的 require 闭包**推导后注入（版本取根 `package.json` 的既有区间），不手抄 |

## 运行时依赖的注入规则

`pack-server.mjs` 从入口 `dist/stratix-gateway/index.js` 出发做**静态 require 闭包**，
闭包里出现的每一个外部 npm 包名：

- 在根 `package.json` 的 `dependencies` 命中 → 取根的版本区间；
- 只在 `devDependencies` 命中 → 也取根的版本区间，但**在打包清单里标记**（`runtimeFromDevDependency`），
  因为运行时真的 require 它却只被声明成 devDependency，是发布口径的既有隐患（M2 要修）；
- 根 manifest 里**没有** → 直接报错退出（幽灵依赖不许进包）。

`@stratix-rts/task-engine` / `@stratix/contracts` 两个仓内包**不进 dependencies**：当前构建
（`tsconfig.build-backend.json`）把仓内包当「已发布包」消费，编译产物里的 import 已被 `tsc-alias`
改写成**包内相对路径**（`../../packages/contracts/dist/cjs/index.js`）⇒ 包内自带这两个包的产物即可自洽。
代价（契约副本）与 M2 后续动作见 `reports/design/split-m2/build-face.md`。
