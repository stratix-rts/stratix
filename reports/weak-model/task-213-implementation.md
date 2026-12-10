# task_213 —— LPC 真实素材下载、许可与既有角色合成器点亮（实施记录）

- 角色：执矩（发布门禁与治理工程）。**返修轮次 R3**。
- R1 基线：`2d82b060e0299436a558a192a876947bdd43451c`（`origin/master`），R1 提交 `3f587e4ec6b5e6528cc269cd96411778328b0701`。
- R2 基线 = R1 head `3f587e4ec6b5e6528cc269cd96411778328b0701`，R2 提交 `616f52e95d3dcfbae33c0ad92f895268cb0c86de`。
- **本轮（R3）基线 = `616f52e95d3dcfbae33c0ad92f895268cb0c86de`**，分支 `autopilot/task-213-lpc-assets-r3`，
  worktree `stratix-autopilot-data/task-workspaces/task_1796496565889_25/worktree`。
- **未 push / 未开 PR / 未 merge / 未 rebase / 未 amend**；未写主检出；未改全局配置（`sysctl` 未动、watcher 上限未提）。
- 契约：`task_213`（素材供应链与工程接线）＋ 本轮追加授权（Vite watcher 排除）。**不是视觉设计单**。

## 0. 轮次与验收状态（**按父门禁事实记录，不自报**）

| 项 | 值 |
|---|---|
| 模型（按会话环境实际可见标识） | `MiniMax-M3.1-Flash`（会话环境自报；角色档案另标注 `claude-code` —— 以环境自报标识为准，不编造） |
| **是否一次通过** | **否** |
| **返修轮数** | **2** |
| **越界次数** | **2** |
| 人工介入 | 0 |
| 起止时间（**全部为命令真实 `date` / `git` 输出，无占位符**） | R1：2026-12-06 02:14 → **02:32:17**（R1 提交时刻，git 记录）<br>R2：2026-12-06 02:34 → **02:46:54**（R2 提交时刻，git 记录）<br>R3：**02:49:25**（worktree 建立时刻，文件系统记录）→ **03:03:35**（本轮最后一次 `date` 输出，写报告时） |
| 全量 Jest | R1 跑过（448 suites / 6952 passed / 6 skipped / 0 failed）。R2、R3 **未跑全量**（父会话执行）；R2 跑 22 suites / 308 passed；R3 跑 **23 suites / 314 passed**（任务指定范围） |

### 0.1 R1 / R2 被拒的事实（如实记录，不因事后授权而抹掉）

| 轮次 | 门禁判定 | 越界文件 | 事后授权 |
|---|---|---|---|
| R1 | `write_scope_violation` | `package.json`、`reports/weak-model/task-213-composed-frame-claude-code.png`、`reports/weak-model/task-213-composed-walk-claude-code.png` | 父会话事后授权这三个文件 |
| R2 | `write_scope_violation` | `tsconfig.test.json`（新增越界文件） | **本轮（R3）授权**：`tsconfig.test.json` 的**精确 include**（只列本单 7 个 LPC 脚本）。**不得**改成 `scripts/**/*` |
| R3 | — | **无越界**（本轮改动见 §5，只在授权范围内） | — |

⇒ **越界次数记 2 次**（R1、R2 各一次），返修轮数记 2 次。

### 0.2 父会话本轮授权（逐条落实）

| # | 授权 | 本轮落实 |
|---|---|---|
| 1 | 接受 R2 的 `tsconfig.test.json` 精确 include 本单脚本 | **本轮未改 `tsconfig.test.json`**（基线里已是对的）—— 新增的两个测试/探针文件落在 `tests/**/*`，已被现有 include 覆盖 |
| 2 | 授权 `vite.config.ts`，**只用于排除大素材/上游缓存的 watch** | 只加了 `server.watch.ignored`（§4）。`publicDir: 'assets'`、`base: './'`、proxy、构建配置**一字未动**，且有回归用例钉住（§4.2） |
| 3 | R1/R2 已授权的 package scripts、真实 PNG 证据、脚本/测试继续保留 | 全部保留；本轮**未改 `package.json`**（lockfile 未动）；两张证据 PNG **重跑后 md5 与基线逐字节一致**（§3.4） |
| 4 | 禁止 push/PR/merge、禁止写主检出、禁止改全局 sysctl、禁止提高 watcher 系统上限 | 全部遵守（§0）。本轮**没有**碰 `fs.inotify.max_user_watches`（实测值仍是 524288，§3.2） |

## 1. 结果信封（父会话复核用）

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator`（官方可维护仓；旧组织名已 404，未使用） |
| **钉住的上游 commit** | **`3c8bd05cebcb92fc30a41a8baea7f659c79829b9`**（分支 `old-version`，2025-10-13）—— 见 §5「与派单里那个 SHA 的偏差」 |
| 素材文件数 | **304,155 张 PNG**（表观 614,419,328 字节；落盘占用 1.4G） |
| 上游 sheet 定义 | **670 个** JSON |
| 运行时元数据条目 | **670 个**（`assets/spritesheets/item-metadata.json`，1,423,094 字节） |
| 分类树 | `assets/spritesheets/category-tree.json`（670 个条目挂在根节点） |
| 许可清单位置 | **`assets/spritesheets/ATTRIBUTION.md`**（人读，294,420B）+ **`assets/spritesheets/credits.json`**（机读）+ 上游原件 `CREDITS.csv` 与 `UPSTREAM-LICENSE.txt` |
| 许可档位 | **14 档**（上游原文逐档统计；CC0 只占 59 条，**不是**统一 CC0） |
| 作者数 / credits 条数 | **73 位作者 / 786 条 credits / 667 个有署名的条目** |
| 版本记录 | `assets/spritesheets/lpc-assets.json`（精确 commit + 素材体量 + 运行时路径） |
| 真实合成 | **成功**：`claude-code` 品牌预设 → 10 层全部落到磁盘真实文件，**真缺件 0 / 合法缺失 0**，walk 各帧非透明像素 4357/4284/4301/4356/4470/4495/4485/4326/4338（**帧间不同 ⇒ 动画在动**），单次合成 **63ms**（R3） |
| 证据图 | `reports/weak-model/task-213-composed-walk-claude-code.png`（832×256，4 方向 × 9 帧）、`reports/weak-model/task-213-composed-frame-claude-code.png`（64×64 单帧）—— **R3 重跑后 md5 与基线逐字节一致** |
| **dev server watcher（本轮新）** | **排除前需 642,817 个 inotify watch（实测 ENOSPC）→ 排除后实测 3,882 个**；候选 Vite **成功启动**（1,449ms），三条必备 URL 全 200 |

## 2. R3 的问题与修法（本轮主线）

### 2.1 故障（父会话实测）

父会话真实启动候选 Vite UI 时拿到：

```
Error: ENOSPC: System limit for number of file watchers reached
```

并观察到 watch 递归进了 `temp/lpc-upstream/spritesheets/shield/…`。
⇒ 候选 UI **起不来** ⇒ **真实 A/B 无法做**（父会话本轮要做的第一件事就卡住）。

### 2.2 本轮的根因定位（**读源码确认，不是猜**）

读 `node_modules/chokidar/lib/nodefs-handler.js`（chokidar 3.6.0，vite 7.3.8 依赖）：

- `NodeFsHandler._handleFile` 对**每一个文件**都单独 `fs.watch` 一次
  （`_watchWithNodeFs(file, listener)`，`nodefs-handler.js:395`）—— **不是「一个目录一个 watch」**；
- vite 的 dev server 用 chokidar **递归监听整个项目根**（`vite/dist/node/chunks/config.js:25632`）。

⇒ 本仓这三条路径会各自变成「几十万个 watch」：

| 路径 | 文件数（实测） | 目录数（实测） |
|---|---|---|
| `assets/spritesheets/`（运行时真素材） | 304,162 | 16,502 |
| `assets/sheet_definitions/`（上游定义） | 670 | 1 |
| `temp/lpc-upstream/`（上游缓存，**第二份素材**） | 304,951 | 16,531 |
| **合计** | **609,783** | **33,034** |

⇒ 合计 **642,817** 个 watch（文件 + 目录），而本机 `fs.inotify.max_user_watches` = **524,288**
⇒ **必然 ENOSPC**。

### 2.3 本地复现的**原始错误**（逐字，非转述）

用「修复前」的 watcher 口径（vite 默认忽略项，**不加任何大素材排除**）跑 chokidar，实测拿到：

```
ERROR_CODE=ENOSPC
ERROR_MESSAGE=ENOSPC: System limit for number of file watchers reached, watch '/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796496565889_25/worktree/temp/lpc-upstream/spritesheets/body/tail/cat/child/fg/spellcast/blue.png'
MAX_INOTIFY_WATCHES=524288
```

⇒ 与父会话报的**同一条错误、同一棵目录树**（父会话看到的是 `temp/lpc-upstream/spritesheets/shield/…`，
本机复现落在 `temp/lpc-upstream/spritesheets/body/tail/cat/child/fg/spellcast/blue.png`）——
**顺序不同只是因为 inotify 遍历到哪算哪**，不是两个不同的故障。

### 2.4 修法（唯一改动点：`vite.config.ts` 的 `server.watch.ignored`）

```ts
watch: {
  ignored: [
    '**/assets/spritesheets/**',       // 运行时真实素材（304k PNG）
    '**/assets/sheet_definitions/**',  // 上游素材定义（670 个 JSON）
    '**/temp/lpc-upstream/**',         // 上游浅克隆缓存（第二份素材）
  ],
},
```

- **只改 watch**，不动 `publicDir: 'assets'`（素材静态服务的前提）、不动 `base`、不动 proxy、不动构建；
- glob 用 **`**` 前缀**：chokidar 的 `ignored` 走 anymatch/picomatch，匹配的是**绝对路径**
  —— 实测 `assets/spritesheets/**`（相对写法）对绝对路径 **匹配不上**，
  `**` 前缀写法**匹配得上**（这也是 vite 自己默认那几条的写法）；
- 结尾的 `/**` 同时命中目录**本身** ⇒ chokidar 在 `_addToNodeFs` 就把那棵子树**整棵剪掉**
  （目录不进 ⇒ 里面的文件自然也不会被 watch）—— 这是「排除」生效的关键，不是「跳过文件」；
- **有意取舍**：静态素材**不触发 HMR**（改了素材不热更新）；改素材的正规路径是
  **改上游 / 改安装脚本 → `bash scripts/setup-lpc-assets.sh` → 刷新页面**。
  静态文件**照旧 HTTP 200 可读**。见 `docs/LPC-ASSETS.md` §7.1。

## 3. R3 真实跑过的命令与原始结果

### 3.1 素材与合成

| # | 命令（时间由 `date` 实测） | 结果 |
|---|---|---|
| 1 | `bash scripts/setup-lpc-assets.sh`（02:49 起，首次，本 worktree 无缓存） | **exit 0**：取上游快照 `3c8bd05…` → 布局体检通过 → 同步 → **304,155 张 PNG / 670 个定义** → 写版本记录 → 生成元数据（670 条）+ 署名（667 条目 / 786 credits / 73 作者 / 14 档许可） |
| 2 | `bash scripts/setup-lpc-assets.sh`（**02:59:43 → 02:59:46**） | **exit 0**，**2.29s**；日志「**复用缓存快照**：3c8bd05cebcb92fc30a41a8baea7f659c79829b9（同一 commit，不重新下载）」；产物体量与第一次一致（**幂等**） |
| 3 | `npx tsx scripts/probe-lpc-composition.ts`（**02:59:54 → 02:59:55**） | 10 层全部「✔ 文件在位」；**真缺件 0 / 合法缺失 0**；取图成功 10 / 失败 0；walk 各帧非透明像素 4357/4284/4301/4356/4470/4495/4485/4326/4338；合成耗时 **63ms**；落 2 张 PNG 证据 |
| 4 | 证据 PNG **md5 比对**（R3 重跑 vs 基线） | `frame` `0dc8e3cfb66aeb09430acf6594a74936`、`walk` `e371c9158109798649c714e364d5d3f2` —— **与基线逐字节一致** |

### 3.2 Vite watcher 与真实启动（**本轮主线**）

| # | 命令 / 动作 | 结果 |
|---|---|---|
| 5 | **修复前口径**跑 chokidar（vite 默认忽略项，无大素材排除） | **ENOSPC**（逐字原文见 §2.3）；`max_user_watches` 实测 **524288**（**本轮未改过这个值**） |
| 6 | `npx tsx tests/asset-pipeline/vite-watch-probe.ts`（真起 vite dev server + 读 watcher 实际监听集） | `leaked: []`（被排除的三条路径下**零监听目录**）、`srcWatched: true`（**源码文件本身**仍在监听）、`watcherErrors: []`、**inotifyWatches = 3,873** |
| 7 | `npx jest --runInBand tests/asset-pipeline/vite-watch-ignores.test.ts` | **1 suite / 6 passed**（**新增**） |
| 8 | **负控制**：把 `**/assets/spritesheets/**` 改成 `**/assets/spritesheets/*`（弱化 glob）再跑同一条 jest | **1 failed**（`leaked = ["assets/spritesheets"]`）⇒ **用例确实钉住了问题，不是装饰**；随后已还原 |
| 9 | **真实 Vite 启动**：`node_modules/.bin/vite --port 7613 --host 127.0.0.1`（**02:57:24 起**） | `VITE v7.3.8 ready in 1449 ms`；日志里 **ENOSPC 出现 0 次**；该进程实测 **inotify watch = 3,882** |
| 10 | 同一进程上 `curl` 实探 | `/spritesheets/item-metadata.json` → **200 application/json 1,423,094B**<br>`/spritesheets/body/bodies/male/walk/light.png` → **200 image/png 14,423B**（一张 walk PNG）<br>`/spritesheets/ATTRIBUTION.md` → **200 text/markdown 294,420B**<br>`/spritesheets/eyes/human/adult/default/walk/blue.png` → **200 image/png 893B**<br>`/spritesheets/lpc-assets.json` → **200 application/json 724B**<br>`/` → **200 text/html 4,370B**（入口页） |
| 11 | 关闭**本任务自己启动的**进程 | `kill -TERM $VITE_PID` → `STILL_ALIVE=no` / `EXITED=yes`（**未用 setsid / nohup / pkill / pgrep**） |
| 12 | `npm run build:frontend`（**03:00:00 → 03:00:30**） | **exit 0**；`✓ built in 11.49s`；`dist/frontend/spritesheets/` 1.4G，`item-metadata.json` / `ATTRIBUTION.md` / `lpc-assets.json` / `body/bodies/male/walk/light.png` 均在位；特效烘焙 24 个 atlas 正常 |

### 3.3 R2 修复**未回退**的复核（本轮逐条复跑）

| R2 的修复 | 本轮复核方式 | 结果 |
|---|---|---|
| 缓存目录非空 ⇒ **拒绝清空 + 保留用户数据 + 非零退出** | `tests/asset-pipeline/lpc-assets-pipeline.test.ts`（3 条**可执行** fail-closed 用例） | **通过**（`bash scripts/setup-lpc-assets.sh --cache-dir <非空目录>` ⇒ 非零退出、用户文件仍在） |
| 画布替身 `toDataURL` 是**真 PNG**、`drawImage` 与浏览器同口径 | `src/world/appearance/__tests__/lpc-node-canvas.test.ts`（7 条） | **通过**（本轮探针重新落盘的 2 张证据 PNG 与基线**逐字节一致**） |
| LPC 脚本进类型门禁 | `npm run typecheck:tests` | **exit 0**；本轮新增的 `tests/asset-pipeline/vite-watch-probe.ts` 也被门禁管住（其间确实查出并修掉 1 处类型错） |
| `tsconfig.test.json` 的 include 保持**精确** | 人工核对 | **未改动该文件**；include 仍是 `tests/**/*` + 单列的 7 个 LPC 脚本，**没有**改成 `scripts/**/*` |

### 3.4 其余门禁命令

| # | 命令 | 结果 |
|---|---|---|
| 13 | `npx jest --runInBand src/world/appearance/__tests__ tests/asset-pipeline`（**03:00:35 → 03:00:53**；改完探针输出字段后 **03:03:17 → 03:03:31** 又复跑一次） | **23 suites / 314 passed / 0 failed**（两次结果一致；R2 是 22 suites / 308 ⇒ 本轮 **+1 suite / +6 用例**） |
| 14 | `npm run typecheck` | **exit 0** |
| 15 | `npm run typecheck:app` | **exit 0** |
| 16 | `npm run typecheck:tests` | **exit 0** |
| 17 | `git diff --check` | **exit 0**（无空白错误） |

## 4. R3 改了什么（最小变更）

### 4.1 代码

| 文件 | 改动 |
|---|---|
| `vite.config.ts` | **唯一的功能改动**：新增 `server.watch.ignored`，排除 `assets/spritesheets/**`、`assets/sheet_definitions/**`、`temp/lpc-upstream/**`。`publicDir: 'assets'`、`base: './'`、proxy、`build`、`optimizeDeps`、`define`、所有插件**一字未动** |

### 4.2 测试

| 文件 | 改动 |
|---|---|
| `tests/asset-pipeline/vite-watch-probe.ts`（新增） | **可执行探针**：真起一个 vite dev server（middleware 模式，不占端口），等 watcher **爬完**（见下），读它**实际**监听了哪些目录 ⇒ 输出 `leaked` / `srcWatched` / `ignored` / `inotifyWatches` / `watcherErrors` / `publicDir` / `base` / `proxy`。探针目录用完即删（不留残渣） |
| `tests/asset-pipeline/vite-watch-ignores.test.ts`（新增） | **6 条**回归用例：规则进了 vite 配置 / 被排除路径零监听 / 代码目录仍在监听 / watcher 零报错 / watch 数是「几千」量级 / `publicDir`+`base`+proxy 没被动过 |

> ★ 探针里踩过并写下来的一个坑（免得后人再踩）：
> chokidar 3 的 `_handleRead` 把子项**不 await** 就丢进 `_addToNodeFs`（`nodefs-handler.js:498`），
> 而 `'ready'` 的计数只跟**顶层**条目有关 ⇒ **`'ready'` 可能在整棵树还没爬完时就响了**。
> 只等 `'ready'` 就去读 `getWatched()`，实测只拿到**半棵树**（5 个目录 / 8 个 watch）——
> 而那正是**最容易骗过自己**的时刻（「一个泄漏目录都没有 ⇒ 通过」）。
> 所以探针改成「等监听集合**连续 2 秒不再变化**」才算爬完；
> 并且 `srcWatched` 断言的是「**源码文件本身**被 watch」，不只是「目录在」。

### 4.3 文档

| 文件 | 改动 |
|---|---|
| `docs/LPC-ASSETS.md` | 新增 §7.1「dev server 不 watch 全量素材（**有意取舍**，不是漏配）」：写清排除的三条路径与体量、为什么必须排除（642,817 vs 524,288）、**静态素材不触发 HMR 是有意取舍**、改素材要走安装脚本然后刷新页面、静态文件照旧 200、代码照旧 HMR。**没有**声称「watch 全量素材」 |

### 4.4 未改动（有意）

`package.json` / `package-lock.json`（本轮不需要改）、
`tsconfig.test.json`（授权了但**无需改**）、
`scripts/setup-lpc-assets.sh`、`scripts/lib/*`、`scripts/generate-*.ts`、`scripts/probe-lpc-composition.ts`、
`src/world/appearance/*`（合成器、part-registry、brand-presets 一律没动）、
两张证据 PNG（重跑后逐字节一致）、任何 UI/视觉代码。

## 5. 与派单里那个 SHA 的偏差（**保留原文，父会话已裁决接受**）

派单写「上游 HEAD = `86a3719ee4a7e2e9fb27c7c152e29a741d3e930a`（父会话实测）」。R1 **照它取过**，实测结果是它**不能喂给本仓运行时**：

| | master HEAD `86a3719e` | old-version `3c8bd05`（本单钉的） |
|---|---|---|
| `spritesheets/` | 368M | **1.4G** |
| PNG 张数 | 88,114 | **304,155** |
| sheet 定义条目 | 657（223 个带 `variants`，**434 个只有 `recolors`**） | **670**（全部带 `variants`） |
| 品牌预设引用的条目 | 多数 `recolors` 型 → 拼不出 `{variant}.png` | **全部命中** |

根因：上游 master 把「可重着色层」从「**每变体一张 PNG**」改成了「**一张基准 PNG + 调色板定义**」
（`sheet_definitions` 的 `recolors` + `palette_definitions/`），并**删掉了变体文件**。
本仓运行时的拼图约定是 `{layer}/{animation}/{variant}.png`
（`src/world/appearance/part-registry.ts` 的 `buildSpritePath`），对着 master 的素材**必然 404** ⇒ 角色只剩空壳。

处置：**钉同仓库 `old-version` 分支的头**（仍是官方仓库、仍是真实 LPC 素材、仍是精确 commit），
并把「布局体检」写进安装脚本 —— 布局对不上就**非零退出**，不会装出一份坏素材。
换 commit 只需 `LPC_ASSETS_COMMIT=<sha> bash scripts/setup-lpc-assets.sh`。
**如果父会话判定必须用 master HEAD**，那就不是换 commit 的事了 —— 那要改运行时拼图约定（合成器改造），**超出本单写范围**，请另行派单。

> 父会话裁决 3 已**接受**本偏差。本轮**未改动**这段说明，也**未**把该选择写成 master。

## 6. 关键事实与证据（供父会话抽查）

### 6.1 素材

- 落盘：`assets/spritesheets/` **304,155 张 PNG**（表观 614,419,328 B；`du -sh` 1.4G）、`assets/sheet_definitions/` **670 个 JSON**。
- 真源**没有挪到别的运行时目录**：`assets/spritesheets/` 就是 vite `publicDir: 'assets'` 挂在站点根的那一份。

### 6.2 元数据链（断裂已修）

- 旧：`scripts/generate-metadata.ts` → `public/spritesheets/`（运行时**读不到**那条路）。
- 新：→ `assets/spritesheets/item-metadata.json` + `category-tree.json`（**运行时真正读的那处**，dev / 产物 / electron 三处口径统一）。
- 确定性：现生成与已安装产物**逐字节一致**（回归用例守着）。

### 6.3 许可与署名

- 14 档许可（上游原文），73 位作者逐个留档；`OGA-BY 4.0` 上游没给独立全文直链 ⇒ 链接指向 OGA 条款说明页（**不编造 URL**）。

### 6.4 真实合成（既有合成器，未重写）

`claude-code` 品牌预设 → 10 层（shadow / body / feet / legs / torso / head / eyes / nose / hair / ears），
每层的 URL 都映射回磁盘上**真实存在的文件**；`PartRegistry.getCredits` 带出的是上游真实署名。
**13 种品牌预设的每一层**都做了「拼路径 → 文件在不在」体检（回归用例守着），零缺失。

### 6.5 watcher（本轮）

- 排除前：需要 **642,817** 个 watch ⇒ **实测 ENOSPC**（逐字原文见 §2.3）。
- 排除后：实测 **3,882** 个 watch（真实 vite 进程）／**3,873**（探针进程）—— **降了约 160 倍**。
- 被排除的三条路径下**零监听目录**；`src/` 下的**源码文件本身**仍在监听（HMR 不受影响）。

## 7. 已知限制（如实记录，不外推）

1. **R1 有过 1 次、R2 有过 1 次写范围越界**（§0.1），均已获父会话事后授权；**越界次数记 2**。
2. **钉的 commit 与派单里的 master HEAD 不同**（§5）—— 父会话已裁决接受。
3. **1.4G 不入库**：别的机器要跑起来必须自己装一次（`bash scripts/setup-lpc-assets.sh`）。CI 无网络时相关 suite **显式 skip**。
4. **构建产物会带素材**（`dist/frontend/spritesheets/` 1.4G，electron 包同理）—— 既有设计如此，非本单引入。
5. **署名未接进游戏内 Credits 屏**：本单只把 `ATTRIBUTION.md` 随包分发，**接 Credits 屏属后续单**。
6. **node 侧验证与浏览器验证已分开记录**：worker 在 node 里跑真 PNG 解码/合成；父会话随后用 Chromium 对 R3 真实 RTS 画布完成 A/B，见 `reports/ui-ab/2026-12-06/task-213/`。无 GPU 色彩管理结论仍不外推。
7. **`old-version` 分支将来被删**：需另找同布局快照，或改造运行时拼图约定（合成器改造，另行派单）。
8. **`scripts/` 整体仍不在类型门禁内**（仓里其余脚本有既存报错，非本单引入）。本单只把自己那 7 个脚本单列进 `typecheck:tests`。
9. **画布替身用最近邻缩放**（与 `imageSmoothingEnabled = false` 同口径）；浏览器在**开启平滑**时是双线性，两者会有细微差别。
10. **静态素材不触发 HMR**（本轮**有意**的取舍，见 §2.4 与 `docs/LPC-ASSETS.md` §7.1）：改素材要跑安装脚本 + 刷新页面。
11. **R3 全量 Jest 已由父会话补跑**：450 suites / 6968 passed / 6 skipped / 0 failed（6974 total）。
12. **本地 ENOSPC 复现用的是「chokidar + vite 默认忽略项」的口径**（不是完整的 vite dev server）；
    但触发 ENOSPC 的是 **watcher 本身**，与 vite 的插件/代理无关 ⇒ 与父会话遇到的故障同源。

## 8. 父会话复核要点（建议）

1. 跑 `bash scripts/setup-lpc-assets.sh` 两次，确认第二次「复用缓存快照」（本轮实测 2.29s）。
2. 跑 `npx jest --runInBand src/world/appearance/__tests__ tests/asset-pipeline`（本轮实测 23 suites / 314 passed）。
3. **真起一次 Vite**：`node_modules/.bin/vite --port 7613`（本轮实测 ready 1,449ms、日志无 ENOSPC、inotify watch 3,882），
   然后 `curl -I http://127.0.0.1:7613/spritesheets/item-metadata.json` 等三条 URL —— 全 200。
4. 跑 `npx tsx tests/asset-pipeline/vite-watch-probe.ts` 看 `leaked: []` / `inotifyWatches ≈ 3,873`。
5. 复核本轮的三处改动：`vite.config.ts` 的 `server.watch.ignored`、`tests/asset-pipeline/vite-watch-*.ts`、`docs/LPC-ASSETS.md` §7.1。
6. 裁决与合并门仍由父会话判定。

## 9. 改动清单（R3）

- `M vite.config.ts`（新增 `server.watch.ignored`；其余一字未动）
- `A tests/asset-pipeline/vite-watch-probe.ts`（可执行探针）
- `A tests/asset-pipeline/vite-watch-ignores.test.ts`（6 条回归用例）
- `M docs/LPC-ASSETS.md`（新增 §7.1 已知边界）
- `M reports/weak-model/task-213-implementation.md`（本文件）

## 10. 父会话最终复核

- R3 任务 `task_1796496565889_25` completed，G2 passed，R3 越界 0；commit=`40c2fbb2f74d80f2e368a17543cbf6d384858782`。累计一次通过=否、返修=2、越界=2，未改写历史。
- 父会话复跑三向 typecheck 均 exit 0；相关 23 suites / 314 passed / 0 failed。
- 父会话全量 Jest：450 suites，6968 passed / 6 skipped / 0 failed（6974 total）。
- 父会话独立启动 R3 Vite：服务持续 active，metadata 与 walk PNG 均 HTTP 200，未再出现 ENOSPC。
- G5：真实 RTS 画布同数据 A/B 已实际读图，B 胜出；证据在 `reports/ui-ab/2026-12-06/task-213/`。
