# 顶栏窄窗换行根修（CSS-only）— task_1797109632166_35

执行环境与分支（报告开篇，任务单要求原文引用）：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797109632166_35/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797109632166_35
$ git rev-parse --short HEAD
e332aeee
```

## 0. 结论

`.hud-topbar` 在窄窗/宽窗下长任务文案不再把任何件挤下第一行。修法 CSS-only、DOM 零改动，共两处：

1. `.hud-task` 的 `flex-basis: auto → 0%`（`src/hud/screens/main-screen-style.ts:142`）——任务块不再以内容宽参与断行打包；
2. 窄档（容器 ≤700px）`.hud-focus-search` 加 `order: 10`（`main-screen-style.ts:564`）——本就整行独占的搜索框显式排到顶栏最后一行。

`max-width: 48%` 上限语义原样保留（终版探针读数 `taskComputed.maxWidth = "48%"`），胶囊→按钮簇缝恒 16px（`margin-left: auto` 契约未动）。八工况（3 视口 × 长/短 + 2 个 overview 扩展工况）真机 Chromium 全绿。

**与任务单根因判断的差异（重要）**：任务单假定根因是「`.hud-task` 缺 `min-width: 0` 收缩钳制」。源码核查与此不符——master（e332aeee）上 `.hud-task` 早有 `min-width: 0`（修复前即 `main-screen-style.ts:144`），`.hud-task-title` 也有 `min-width: 0`（`:157`），截断链 `min-width:0 → .truncate`（`:610` 附近 TRUNCATE_CSS：`overflow:hidden + text-overflow:ellipsis + white-space:nowrap + min-width:0`）完整。真机实测长文案**挤不动任何人**：1280 宽窗 62 字长文案照常单行（截断收敛，scrollWidth 1116 / clientWidth 544）。真实根因是下节两处断行几何问题。

## 1. 真根因（真机取证，file:line）

测量方法：系统 Chromium（`chromium.launch({ executablePath: '/usr/bin/chromium' })`）+ 内联 vite 起 dev 服务，注入 localStorage 跳过引导后读 `getBoundingClientRect`。单行判据用**中线** midY = (top+bottom)/2 而非 top：`.hud-topbar` 是 `align-items: center`（`main-screen-style.ts:74-91`），同一行内各件高度不同（brand 23px / actions 26.8px），top 合法性错位 ±6px，top 相等判据会误报；同一行时 midY 差 ≤0.01px，跨行时差 40~83px，判据干净。

### 根因①（640 窄档）：`flex: 1 1 100%` 的搜索框插在 DOM 中间，独占一条 flex line

`main-screen-style.ts:564`（修复前）：容器 ≤700px 时 `.hud-focus-search { flex: 1 1 100%; min-width: 0; }`（commit 21a94389 引入）。搜索框在 DOM 里位于 task 与 capsule 之间（`main-screen-layout.ts:34-84`，DOM 冻结），`flex-basis: 100%` 占满一整条 flex line，把 capsule + actions 挤到第三行。640×1200 实测：capsule/actions midY 98.69/98.70，brand/task midY 15.25，顶栏高 117.09px，行结构 = [brand+task] / [搜索框] / [capsule+actions]。**长短文案读数逐位相同（83.45 vs 83.45），与文案长度无关。**

### 根因②（1280 overview 态）：断行发生在收缩之前，48% 封顶让任务块无法参与行的再平衡

`.hud-task` 基准是 auto（修复前 `:142`）。flex 断行打包按各件**基准尺寸**进行，收缩轮在断行之后——`.truncate` 再能收缩也救不了已经断掉的行。overview 态品牌位亮出「/ 返回全局」（`.hud-return-label` 从 `display:none` 变可见，brand 44.1px → 108.8px，+64.7px），行预算超 ~19px，最后一件（actions）被整件挤到第 2 行：actions midY 60.20 vs 其余 17.4，顶栏 78.59px，capsule→actions 缝 −1248（跨行缝无意义，正是换行证据）。**换不换行与文案长度无关**：62 字与 6 字读数同形状；任务块被 `max-width: 48%`（=599.03px@1280，% 解析基于顶栏内容盒 1248px）钉死，既不能变短让位、变长也进不了打包预算。

overview 工况真实性说明：真实入口无条件启用搜索框（`src/app/main/main-entry.ts:1181`），brand 的 data-return-state 由 `syncReturnAtlas`（`main-screen-controls.ts:253-264`）在真实运行中切到 battlefield/overview。探针里 overview 态用脚本设 `data-return-state='overview'` 并解除 return-atlas-label 隐藏来模拟——这是对真实可达状态的**样式驱动模拟**（不改组件逻辑），数值形状与任务单描述的真机事故一致。

## 2. 修法与钳制语法选择依据

**为什么改 `flex-basis` 而不是改 `max-width` 或删上限**：`max-width: 48%` 是任务单明令保留的语义（标题不许吃掉态势胶囊与右侧操作区）。断行判据用的是基准尺寸，把基准归零（`flex: 1 1 0%`）就让任务块退出打包预算博弈——宽度改为「行内剩余空间 ÷ grow 权重」，仍被 48% 封顶；行内零头由 `.hud-capsule` 的 `margin-left: auto` 吸收（右锚契约不变）。**为什么不是 `width`/`flex-shrink` 系列**：shrink 只在断行之后生效，救不了已断的行；**为什么不是挪 DOM**：DOM 顺序冻结（键盘焦点序/读屏序），CSS-only 是任务单硬约束。

**窄档为什么用 `order`**：搜索框在 ≤700px 下本来就 `flex: 1 1 100%` 整行独占——问题只是它**插在中间**把行序切成三段。`order: 10` 把它排到最后一行，brand/task/capsule/actions 在第一行单行共存；它自身宽度、弹层定位（相对它绝对定位）都不变。不选 `flex: 1 1 auto`（会让搜索框挤进第一行，窄窗 640 下第一行装不下，等于退回换行）也不选隐藏/滚动条（语义回退，禁用）。

两处均带 why 注释入码（`main-screen-style.ts:130-141`、`:557-564`）。

## 3. 六工况坐标读数（62 字长文案，与 SPEC 事故文案等长）

长文案（62 字）：`跨通道任务编排窄窗回归实测：顶栏任务文案收缩钳制与胶囊间距几何的第六轮真机滚动取证推进，读数与报告口径逐项对齐事故工况取证单`；短文案：`窄窗回归实测`。midY 取 (top+bottom)/2，单位 px。**修复前基线**在同一代码态、同一文案下回量（临时还原两处 CSS 后重跑，读数见 §3.1），非此前 43 字旧值。

### 3.1 修复前基线（e332aeee 原样式 + 62 字文案）

| 工况 | brand midY | task midY | capsule midY | actions midY | 中线极差 | 顶栏高 | 缝 | 单行 | 截图 |
|---|---|---|---|---|---|---|---|---|---|
| 1280×800 长 | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | —（基线态不截图） |
| 1280×800 短 | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | — |
| 640×1200 长 | 15.25 | 15.25 | **98.69** | **98.70** | **83.45** | **117.09** | 16 | ❌ 根因① | — |
| 640×1200 短 | 15.25 | 15.25 | **98.69** | **98.70** | **83.45** | **117.09** | 16 | ❌ 根因①（与文案无关） | — |
| 1440×900 长 | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | — |
| 1440×900 短 | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | — |
| 1280×800 长·overview | 19.50 | 19.50 | 19.50 | **60.20** | **42.81** | **78.59** | **−1248** | ❌ 根因② | — |
| 1440×900 长·overview | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | — |

基线要点：640 两档中线极差 83.45（capsule/actions 整体掉第三行）；1280 overview 缝 −1248（actions 独占第 2 行）；基线失败**与文案长短无关**——62 字与 43 字旧基线读数逐位相同。

### 3.2 修复后（终版，八工况全过）

| 工况 | brand midY | task midY | capsule midY | actions midY | 中线极差 | 顶栏高 | 缝 | 单行 | 标题截断 | 截图 |
|---|---|---|---|---|---|---|---|---|---|---|
| 1280×800 长 | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | ✅ 1116/544 | [1280x800-long.png](screenshots/topbar-nowrap-rootfix-20261213/1280x800-long.png) |
| 1280×800 短 | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | 否 108/108 | [1280x800-short.png](screenshots/topbar-nowrap-rootfix-20261213/1280x800-short.png) |
| 640×1200 长 | 17.39 | 17.39 | 17.39 | 17.40 | 0.01 | 78.59 | 16 | ✅ | ✅ 1116/237 | [640x1200-long.png](screenshots/topbar-nowrap-rootfix-20261213/640x1200-long.png) |
| 640×1200 短 | 17.39 | 17.39 | 17.39 | 17.40 | 0.01 | 78.59 | 16 | ✅ | 否 108/108 | [640x1200-short.png](screenshots/topbar-nowrap-rootfix-20261213/640x1200-short.png) |
| 1440×900 长 | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | ✅ 1116/621 | [1440x900-long.png](screenshots/topbar-nowrap-rootfix-20261213/1440x900-long.png) |
| 1440×900 短 | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | 否 108/108 | [1440x900-short.png](screenshots/topbar-nowrap-rootfix-20261213/1440x900-short.png) |
| 1280×800 长·overview | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | ✅ 1116/525 | [1280x800-long-overview.png](screenshots/topbar-nowrap-rootfix-20261213/1280x800-long-overview.png) |
| 1440×900 长·overview | 19.50 | 19.50 | 19.50 | 19.49 | 0.01 | 40.00 | 16 | ✅ | ✅ 1116/621 | [1440x900-long-overview.png](screenshots/topbar-nowrap-rootfix-20261213/1440x900-long-overview.png) |

修复后关键读数：`.hud-task` 计算样式 `min-width: 0px / max-width: 48% / flex: 1 1 0%`（上限语义保留的运行时证据）；640 窄档顶栏 117.09 → 78.59（三行并两行：第一行四件共存、搜索框独占第二行，`flex-basis: 100%` 决定它必然整行）；1280 overview 顶栏 78.59 → 40.00、缝 −1248 → 16。640 窄档各件 midY 17.39 与 1280 的 19.50 不同属正常：第一行内容不同（640 下 task 收到 291.83px），同一行内互差仍 0.01。

六工况之外，探针还断言每工况 `pageErrors` 为空（无运行时报错）。

## 4. 单测钉点（`src/hud/__tests__/topbar-task-shrink.test.ts`）

jsdom 无排版引擎，样式钉在样式串上（同既有 `topbar-capsule-anchor.test.ts` 的 `ruleBody` 口径），几何由 §3 DOM 探针出数：

| 钉点 | 断言 | 防回归目标 |
|---|---|---|
| `.hud-task` flex-basis | `ruleBody('.hud-task {')` 匹配 `flex: 1 1 0%` | 根因②回修（改回 auto 即红） |
| `.hud-task` 收缩链 | 同块含 `min-width: 0` 且 `max-width: 48%` | 48% 上限语义 + 截断通道不被删 |
| 窄档搜索框整行 | `@container (max-width: 700px)` 完整块内 `.hud-focus-search` 含 `flex: 1 1 100%` | 窄屏搜索框整行设计不丢 |
| 窄档 order | 同块内含 `order: 10` | 根因①回修（删 order 即红） |
| 模板件序 | `renderMainScreenLayout` 输出 brand→task→(搜索框)→capsule→actions 递增（focusSearch 开/关两态） | DOM 冻结前提断言 |
| 截断钩子 | 标题 `class="hud-task-title truncate"` + `data-role="current-task-title"` + `title` 兜底属性 | 长文案收敛路径不被拆 |

既有契约测试 `topbar-capsule-anchor.test.ts`（capsule `margin-left: auto` / actions 无 auto + `gap: var(--srf-spacing-sm)` / topbar `gap: var(--srf-space-room)`）保持绿——`src/hud` 全量 104 套件 2074 用例 0 失败。

## 5. 门禁与验证记录

| # | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 1 | `npm run typecheck` | **0** | task-engine 构建落地 worktree 内 dist + `tsc --noEmit` 无报错 |
| 2 | `npx jest src/hud --silent --maxWorkers=1` | **0** | 104 套件 / 2074 用例全过（含新钉子 8 条、既有 anchor 契约） |
| 3 | `npx jest --silent --maxWorkers=1` | 1（2 套件红） | 691 过 / 2 红：`sandbox-whitelist`、`vite-watch-ignores`，见下方归因 |
| 4 | `git diff --check` | **0** | 无输出 |
| 5 | DOM 探针（系统 Chromium × 8 工况） | 基线 1 / 终版 **0** | 基线 3 工况单行失败 → 终版 8/8 全过（§3） |

**全量 jest 两红与本单无关的归因**（不动闸门、不回修）：两套件与本次改动零模块交集（`grep -l "hud/\|main-screen-style"` 在两文件零命中，`src/hud` 定向跑全绿），失败机理均为只读挂载环境问题——`sandbox-whitelist` 的「HOME 非白名单只读；白名单缓存可写」用例要求真 bwrap 写白名单缓存目录，本机返回 `home_rc=1 / cache_rc=1`（宿主侧挂载只读，写入被拒）；`vite-watch-ignores` 的探针需写 `node_modules/.vite/deps`（符号链接到主检出的只读 node_modules），`EROFS: read-only file system, rmdir .../node_modules/.vite/deps`。改动前后这两红逐字相同（改动后全量跑与历史 worker 全量记录同形状，如 `mission_openclaw_model_passthrough.md` 全量 jest 亦报 2 套件红）。

## 6. 差异范围与临时物清理

最终 diff 仅两处：`src/hud/screens/main-screen-style.ts`（`.hud-task` flex-basis + 窄档 order，带 why 注释）；新增 `src/hud/__tests__/topbar-task-shrink.test.ts`。`main-screen-layout.ts` DOM 零改动（§4 模板件序测试即其冻结证明）。截图 8 张落 `reports/weak-model/screenshots/topbar-nowrap-rootfix-20261213/`（≥3 张要求：1280 长 / 1280 短 / 640 长三张即满足，实际 8 张全留）。

调查期临时物（探针脚本 `tools/topbar-*.mjs`、`png-check.mjs`、`vite-probe-server.mjs`、`vite.config.probe.mjs`、调试截图）在交付前已移出契约路径并删除；原始读数两份（基线/终版）移入 `reports/weak-model/screenshots/topbar-nowrap-rootfix-20261213/topbar-nowrap-rootfix-20261213-raw-{baseline,final}.jsonl` 存证，vite dev 进程已停。交付树内不留契约外文件。
