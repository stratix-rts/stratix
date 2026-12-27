# task_1798345392309_5 · missionA：渲染层生产形态「process is not defined」修复（world vite define 垫平 + 构建守卫）

- worker：执矩（claude-code 通道）
- 开工时间：2026-12-27
- 主仓分支：`stratix/task_1798345392309_5`
- world 仓 worktree：`/home/hotjp/Work/stratix-world/.worktrees/missionA-process-shim`（分支 `stratix/missionA-process-shim`，基线 `063c2b3`）

## 0. 现场确认（开工时原样输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798345392309_5/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798345392309_5
```

world worktree 自建（`git -C /home/hotjp/Work/stratix-world worktree add -b stratix/missionA-process-shim .worktrees/missionA-process-shim master`，
基线 `063c2b3` = master 头，检出干净）。

> **本单未提合同问题**：主仓写面只用 `reports/weak-model/**`；world 侧写的四样东西
> （`vite.config.ts` / 渲染入口垫片文件 / 守卫脚本 / `package.json` scripts）全部在派单列明的写面内，
> 没有需要补写范围的落点 ⇒ 无 pending_question。

## 1. 读基线（动手前的实证）

### 1.1 证据报告（只读引用，未改主仓）

`/home/hotjp/Work/stratix/reports/perf/frontend-prod-2026-12-27.md`：

- §7.3：electron 生产腿渲染层抛 `[Renderer error]: Uncaught ReferenceError: process is not defined`；
  构建产物里有**裸 `process` 引用**，报告记为 `process.versions` ×5、`process.cwd` ×4、`process.platform` ×2；
  渲染进程 114.82 MB / 48.74 MB PSS 量到的是「静态面已加载、应用逻辑未跑起来」的状态 ⇒ **本单修完前，那个数是下界**。

### 1.2 本 worktree 自己的基线测量（与报告的数有出入，如实记）

在 world worktree 上 `npm run build` 后按两种口径分别数（产物是 minify 过的，行数口径 ≠ 出现次数口径）：

| 形态 | 验收脚本口径（命中**行**数） | 出现**次数**口径 |
|------|------|------|
| `process.versions` | 1 行 | 5 次 |
| `process.cwd(` | 2 行 | 4 次 |
| `process.platform` | 3 行 | 4 次 |
| 三形态合计（行口径） | **5** | — |

- 与证据报告的差异只在 `process.platform`：报告记 ×2，本 worktree 实测 ×4（出现次数口径）。
  两边是不同构建（报告跑的是 perf 任务的隔离副本），本单以**本 worktree 的实测**为准。
- `process.env` 基线即 **0**（仓内既有 define `'process.env': {}` 已经把它替成了 `{}`）。

### 1.3 真正的抛出点（比证据报告更细一层）

裸引用分布在两个 chunk，且**不是所有引用都会炸** —— 分类如下：

| 位置 | 形态 | 是否会抛 | 依据 |
|------|------|------|------|
| `phaser` vendor chunk | `OS.electron = !!process.versions.electron` | **会抛（本次崩溃点）** | `node_modules/phaser/src/device/OS.js:173`，**无守卫**；同文件 L166/L169 的两处 `process.versions` 访问**有** `typeof process !== "undefined"` 守卫（短路安全） |
| `main` chunk（应用自己的源码） | `process.platform` ×4、`process.cwd()` ×4 | 会抛 | `src/app/services/runtime-paths.ts:18,22-34`、`delivery-gate-service.ts:577,876,1135`、`task-service.ts:4764-4766` 等，**无守卫** |
| `main` chunk | `typeof process !== "undefined" && …` 共 7 处 | 不会抛 | `typeof` 对未定义标识符不抛；且短路后不取 `process.*` |
| `phaser` vendor chunk | `process.versions["node-webkit"]` | 不会抛 | 被 `OS.node &&` 守卫短路（`OS.node` 恒 false） |

⇒ 结论：**渲染层一加载 phaser chunk 就抛**（module init 期），整段 vendor chunk 中止 ⇒ 应用逻辑跑不起来 ——
这与证据报告「应用逻辑未跑起、内存量到的是下界」的观察吻合。

## 2. 机制选择（主机制 = vite `define` 逐键编译期替换）

### 2.1 为什么主机制必须是编译期 define（不是运行时垫片）

派单的硬验收是**对产物的文本门禁**（`grep process\.(versions|cwd\(|platform)` 零命中）。
运行时挂 `window.process` **不会**把产物里的那行文本消掉 ⇒ 门禁必红 ⇒ 编译期替换是必需项，不是可选项。

### 2.2 为什么是「逐键 define」而不是定义整个 `process`

若 define 整个 `process`（`process` → `globalThis.process`），产物里 7 处 `typeof process` 守卫会从
「浏览器分支」翻成「Node 分支」—— 典型后果是 phaser 的
`typeof process < "u" && process.versions && process.versions.node && (Device.node = true)`
会把渲染层**误判成 Node**。逐键 define 只动三形态，**`typeof process` 一处不动** ⇒ 守卫判定结果与浏览器上下文一致。

### 2.3 关键实现约束：SPEC 给的 `process.cwd` 写法在 vite 下不可用（已在报告中记为偏差）

SPEC 建议 `process.cwd` → `(() => "/")`。**实测不可行**：vite 的 `define` 走 esbuild 的 define
（`node_modules/vite/dist/node/chunks/config.js` 的 `vite:define` → `replaceDefine` → esbuild `transform`），
而 esbuild 的 define 值只允许「**实体名**或 **JS 字面量**」：

```
error: Invalid define value (must be an entity name or JS literal): (() => "/")
```

（另有一条独立的理由：`process.cwd` 是**被调用**的函数，字面量给不出可调用值。）

⇒ 本单落地为：**编译期指向实体名 `globalThis.__stratixRendererCwd`，运行时实现由垫片文件提供**。
这恰好落在派单写面里的「渲染入口垫片文件」一项 ⇒ 不是绕开契约，是契约里预留的兜底路径被真正用上了。

### 2.4 三个键的取值与依据（渲染层是浏览器上下文，不该读 Node API）

| 键 | 取值 | 依据 |
|----|------|------|
| `process.platform` | **构建宿主平台**（本机 = `"linux"`） | 渲染层跑在 electron 壳里，壳与构建产物同机器 ⇒ 平台分支取桌面渲染缺省值；native 面归 electron 主进程（主进程那份 `process.cwd()`/`process.platform` 是真 Node，不受本改动影响）。**与 SPEC 写的 `JSON.stringify("linux")` 在本机逐字一致**，差别只在换宿主构建时会自动跟随（硬编码 "linux" 会让 mac/win 构建静默走错分支） |
| `process.versions` | `{ node: "0.0.0", chrome: "", electron: "33.4.11" }`（**对象字面量**） | esbuild 接受对象字面量并提升为模块级 `define_process_versions_default` 变量；`electron` 字段是必要的 —— phaser 的 `OS.electron` 正是无守卫访问点。`node:"0.0.0"` 按 SPEC 的形状取占位值（当前产物里 `versions.node` 只被 phaser 那处**有守卫**的访问读到，短路不生效 ⇒ 不影响 `Device.node` 判定） |
| `process.cwd` | 实体名 `globalThis.__stratixRendererCwd` | 见 §2.3；运行时值 `"/"`（file:// 上下文没有进程 cwd，"/" 是中性值） |

`process.env` 保持仓内既有的 `'process.env': {}`（渲染层没有环境变量语义，`{}` 即「取不到」）⇒ 产物计数 0。

### 2.5 垫片的接线方式（为什么走 HTML 注入而不是改组合根）

- **组合根 `src/app/main/main-entry.ts` 不在本单写面内** ⇒ 不改它。
- 「渲染入口的最早处」在 HTML 里表达最直接：新增 `rendererProcessShimPlugin`（`transformIndexHtml`，`order: 'pre'`），
  把垫片作为**与主入口同级的独立 module script**插在主入口 script **之前**；找不到主入口 script 时**不注入**（静默放过好过插错位置）。

**实测比预期更强（值得记）**：vite 的 build-html 会把同一 HTML 里的多个 module script **合并成单个 rollup 入口并按序 import**，
于是产物里主 chunk 的**第一条语句**就是：

```js
import"./renderer-process-shim-By9rgA0k.js";
```

⇒ 垫片的执行顺序由**模块图**保证（不是靠 HTML script 顺序这种间接保证）；且产物 HTML 仍只有**一个** script tag
⇒ 没有改动 file:// 下的模块加载形态（Electron 生产包的加载特性不变）。

### 2.6 垫片刻意**不**挂 `window.process`

垫片只给 `globalThis.__stratixRendererCwd` 挂一个函数。这样 `typeof process` 在渲染层仍然是 `"undefined"`
⇒ §2.2 说的一批守卫分支判定结果不变（保持浏览器语义）。`window.process = {...}` 那种整体兜底会把它们全翻成 Node 分支，本单不取。

## 3. 改动清单（world 仓，4 个文件，提交 `97b187c`）

| 文件 | 改动 | 写面依据 |
|------|------|------|
| `vite.config.ts` | ① 三形态 define；② `rendererProcessShimPlugin`（HTML 注入垫片） | 派单列明 |
| `src/app/main/renderer-process-shim.ts` | **新增**：垫片，给实体名提供运行时实现（`globalThis.__stratixRendererCwd = () => "/"`） | 派单列明「渲染入口垫片文件」 |
| `scripts/guards/process-shim-guard.test.mjs` | **新增**：`node:test` 构建守卫 | 派单列明「守卫脚本/测试」 |
| `package.json` | 新增 `test:process-shim` 脚本 | 派单列明「（如确需）package.json scripts」 |

> **gitignore 坑（记一笔）**：`.gitignore:41` 的 `/src/app/` 整目录被忽略（回退树口径），
> 而 `src/app/main/` 下的既有文件是**已跟踪**的（ignore 不影响已跟踪文件）。
> 新增的垫片落在同一目录 ⇒ 必须 `git add -f` 才能进提交（与该目录既有文件的入库方式一致）。
> 若忘了 `-f`，提交会「看起来干净」但垫片根本没进去 —— 守卫的判据 3（垫片接线可见）就是为了挡这种半截状态。

## 4. 守卫（新增，防回归钉）

`scripts/guards/process-shim-guard.test.mjs`，跑法 `npm run test:process-shim`（= `node --test <file>`）。

- **为什么不用 jest**：本仓 jest 的 `roots` 只看 `src/{electron,hud,world,app}` 与 `packages/contracts/tests`，
  `testMatch` 只认 `.test.ts` 后缀 ⇒ `scripts/` 下的 `.mjs` 用例 jest 一条都收不到（与派单口径一致）。
- **前置条件**：产物必须已构建；`dist/frontend` 不存在时守卫**判红**并给出「先跑 `npm run build`」的可执行提示（不静默放过）。

三条判据：

1. `dist/frontend` 全部 `.js` 里 `process.versions` / `process.cwd(` / `process.platform` **零命中**（硬门禁）；
2. `process.env` **单独计数并报告**（只报告，不判失败；当前口径 = **0**）；
3. **垫片接线在产物里既被引用也被赋值**（对判据 1 的加固：判据 1 只保证产物没有裸 `process.cwd(`，
   而 define 把 `process.cwd` 换成了实体名 —— 垫片若没进产物，产物 grep 全绿但运行期照样 TypeError）。

### 4.1 守卫自测（负向用例，证明它会红）

| 负向用例 | 期望 | 实测 |
|----------|------|------|
| 往产物里塞一个含三形态的假 js | 红 | ✅ 红（逐条报出文件/形态/次数） |
| 删掉 `dist/` | 红 + 可执行提示 | ✅ 红（提示「先跑 npm run build」） |
| 把垫片 chunk 换成不赋值的模块 | 红 | ⚠️ **初次实测误绿** → 已修（见下） |

第三例初次**假绿**的原因：赋值判定用的正则 `\.__stratixRendererCwd\s*=` 会连带命中
`typeof globalThis.__stratixRendererCwd=="function"`（`==` 的第一个 `=`）⇒ 只被引用没被赋值也被判成已赋值。
已收紧为 `\s*=(?!=)`（排除 `==`），复测转红 ✅。

## 5. 验证证据

### 5.1 产物 grep 计数（修复前 → 修复后）

| 形态 | 修复前（出现次数） | 修复后（出现次数） | 修复前（行数，验收口径） | 修复后（行数） |
|------|------|------|------|------|
| `process.versions` | 5 | **0** | 1 | **0** |
| `process.cwd(` | 4 | **0** | 2 | **0** |
| `process.platform` | 4 | **0** | 3 | **0** |
| `process.env` | 0 | **0** | 0 | **0** |

### 5.2 残余 `process` 形态（修复后全量清点）

产物 6 个 `.js` 里剩下的 `process` token **全部**是这两类，无一个是可执行的裸引用：

- `typeof process` 守卫 ×7（`typeof` 对未定义标识符不抛 ⇒ 安全；且刻意保留，见 §2.2/§2.6）；
- 文件名字符串里的 `process-shim` / phaser 的事件名字符串 `"process"` / 日志文案里的 `process`（均为字符串，非引用）。

动态形态 `process[dynamicKey]`：**0 处**（源码侧 `@anthropic-ai/sdk` 有 `process?.versions?.node` 形态，
但该 SDK 不在渲染产物里；将来若进产物，可选链形态在 `process` 未定义时也会安全短路）。

### 5.3 真机对照（chromium headless，`file://` 加载 `dist/frontend/index.html`）

同一台机器、同一份探针，**修复前 vs 修复后**：

| | 修复前（pristine `vite.config.ts` 重构建） | 修复后 |
|---|---|---|
| `process is not defined` | **1 处 `ReferenceError: process is not defined`** | **0** |
| pageError 总数 | 1 | 0（其余全是「后端 7524 未起」的连接拒绝，与本单无关） |
| 渲染层 DOM 长度（应用是否真跑起来） | **704**（只有静态壳） | **44883**（应用逻辑跑起来了） |
| `typeof globalThis.process` | `undefined` | **`undefined`**（⇒ 证明是**编译期替换**生效，不是 `window.process` 垫片） |
| `typeof globalThis.__stratixRendererCwd` | `undefined` | **`function`**（垫片已加载） |

dev server（`vite`，http://127.0.0.1:7799/）同口径实测：`process is not defined` **0** 处，DOM 长度 45030，
`__stratixRendererCwd` = function；dev HTML 里垫片 script 位于主入口 script **之前**（行 110 vs 111）。

### 5.4 仓内门禁

| 门禁 | 结果 |
|------|------|
| `npm run build`（world worktree） | ✅ 绿（`✓ built in 6.33s`） |
| `npm run typecheck`（world，tsc --noEmit） | ✅ 绿（exit 0） |
| `npm test`（world 全量 jest，`--maxWorkers=2`） | ✅ **319 套件通过 / 1 跳过，4643 用例通过，0 失败**（82.2s） |
| `npm run test:process-shim`（新增守卫） | ✅ 2/2 通过（报告项：`process.env`=0、`typeof process`=7、扫描 6 个 js） |
| `npm run lint`（world） | ⚠️ **不适用**：world 仓**没有 eslint 配置**（`git ls-files \| grep eslint` 为空），`npm run lint` 在本仓本就跑不起来（既有状况，非本单引入）⇒ 改用 typecheck + jest 兜 |

### 5.5 派单验收脚本

```
$ bash /home/hotjp/.openclaw/workspace/tmp/verify-missionA-process-shim.sh
HEAD: 97b187c branch: stratix/missionA-process-shim
--- npm run build ---
✓ built in 6.33s
--- 守卫: dist/frontend 零裸 process 引用 ---
INFO: process.env 计数=0（父会话裁决项，不计失败）
VERIFY_OK: build 绿 + 零裸三形态 + dist 干净
```

## 6. 残余形态与垫片处置（收口）

| 残余形态 | 处置 |
|----------|------|
| `process.versions` / `process.cwd(` / `process.platform` | **编译期 define 逐键消解**，产物零命中，守卫钉住 |
| `typeof process` 守卫 ×7 | **刻意保留**：不定义裸 `process` ⇒ 判定结果维持浏览器语义（见 §2.2） |
| `process?.versions?.node`（可选链） | 产物 0 处；将来若随依赖进产物，`process` 未定义时可选链安全短路 |
| `process[dynamicKey]` | 产物 0 处，无需垫片 |
| `process.cwd` 的**运行时实现** | 由垫片文件提供（实体名 → `globalThis.__stratixRendererCwd`），接线由守卫判据 3 钉住 |
| `window.process` 整体兜底 | **不采用**（会把守卫翻成 Node 分支） |

## 7. 已知偏差与未覆盖项（如实标注）

1. **与 SPEC 的一处字面偏差**：`process.cwd` 没有用 SPEC 写的 `(() => "/")`，改用「实体名 + 垫片」。
   原因见 §2.3 —— esbuild 会直接判 `Invalid define value` 而构建失败，不是风格选择。
2. **`process.platform` 取构建宿主平台**（本机 = `"linux"`，与 SPEC 的字面建议逐字一致），理由见 §2.4；
   若父会话要求严格硬编码 `"linux"`，改一行即可（语义在本机无差）。
3. **dev 的依赖预打包不吃 user define**：vite 的 dep optimizer 不把 user `define` 应用到预打包依赖
   ⇒ dev 的 `node_modules/.vite/deps/phaser.js` 里仍有 `process.versions`。
   **实测不影响 dev**：vite 的 dev client 会注入一个 `process` 对象 ⇒ `process.versions` 为 undefined ⇒ 不抛
   （§5.3 的 dev 实测：`process is not defined` 0 处）。但这条依赖的是 vite dev client 的实现细节 ——
   若将来 vite 不再注入 `process`，dev 会复现同类雷（生产不受影响）。
4. **证据报告的 `process.platform ×2` 与本单实测 ×4 不一致**：两边是不同构建，本单以本 worktree 实测为准（§1.2）。
5. **渲染内存未重测**：证据报告的 114.82 MB 是「应用没跑起来」的下界；修完之后该数应当**变高**（应用真跑起来了）。
   重测腿 B 属 perf 任务范围，本单未做（SPEC 也只要求本单的 grep/守卫口径）。
6. **未跑 electron 打包与真实进程树**：验证用的是 chromium headless over `file://` 加载**同一个**
   `dist/frontend/index.html`（Electron 生产包加载的就是它），未做 electron-builder 打包与真机进程树对账。
7. **守卫的正向覆盖只到产物层**：守卫不验证「垫片在运行期确实被调用到」，那部分靠 §5.3 的真机对照兜。

## 8. 收尾

- world worktree 状态：**干净**（`git status --porcelain` 空），`dist/` 由 `.gitignore:6` 覆盖、不入库。
- 提交：`97b187c`（分支 `stratix/missionA-process-shim`，基线 `063c2b3`）—— **未 push、未开 PR、未 merge**。
- 主仓本单只写 `reports/weak-model/**`（本文件），未碰主仓任何其它文件。
- 复跑入口：
  - 构建 + 门禁：`cd /home/hotjp/Work/stratix-world/.worktrees/missionA-process-shim && npm run build && npm run test:process-shim`
  - 验收脚本：`bash /home/hotjp/.openclaw/workspace/tmp/verify-missionA-process-shim.sh`
