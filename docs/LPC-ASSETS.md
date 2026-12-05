# LPC 真实素材 · 供应链与许可（task_213）

> 本文件是 **LPC 素材从哪来、装到哪、许可是什么、怎么复现** 的唯一说明。
> 机器读的署名数据在 `assets/spritesheets/ATTRIBUTION.md` 与 `assets/spritesheets/credits.json`
> （由安装脚本生成，**不要手改**）。

## 1. 一句话

```bash
bash scripts/setup-lpc-assets.sh     # 或：npm run assets:lpc
```

一条命令把**真实 LPC 素材**装进既有运行时布局，并当场生成运行时元数据与许可署名。
可重复执行（幂等），不把 1.4G 原始 PNG 提交进仓。

## 2. 上游与版本钉

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator`（官方可维护仓；旧组织名 `Universal-LPC-Spritesheet/...` 已 404） |
| 钉住的 commit | `3c8bd05cebcb92fc30a41a8baea7f659c79829b9`（分支 `old-version`，2025-10-13） |
| 上游 master HEAD | `86a3719ee4a7e2e9fb27c7c152e29a741d3e930a`（2026-12-06 实测）——**布局不兼容**，见下 |

### 2.1 为什么不是 master HEAD

上游 master 在 2026 年把「可重着色层」从「**每变体一张 PNG**」改成了
「**一张基准 PNG + 调色板定义**」（`sheet_definitions` 里的 `recolors` 字段 + `palette_definitions/`），
并**删掉了可重着色层的变体文件**。

本仓运行时的拼图约定是 `{layer}/{animation}/{variant}.png`
（例：`/spritesheets/body/bodies/male/walk/amber.png`，
见 `src/world/appearance/part-registry.ts` 的 `buildSpritePath`）。
对着 master 的素材，这个 URL **必然 404** ⇒ 角色只剩一层空壳。

实测对照（2026-12-06，同一仓库两个 commit）：

| | master HEAD `86a3719e` | old-version `3c8bd05`（本仓钉的） |
|---|---|---|
| `spritesheets/` 体积 | 368M | **1.4G** |
| PNG 张数 | 88,114 | **304,155** |
| `sheet_definitions/` 条目 | 657（223 个带 `variants`，434 个只有 `recolors`） | **670**（带 `variants`，含每变体 PNG） |
| 本仓品牌预设引用的条目 | 多数为 `recolors` 型 → 拼不出 `{variant}.png` | **全部命中** |

`old-version` 是**同一官方仓库**里仍带每变体 PNG 的快照，布局与本仓运行时一致。

> 换 commit：`LPC_ASSETS_COMMIT=<sha> bash scripts/setup-lpc-assets.sh`。
> 脚本带**布局体检**（查 `body/bodies/male/walk/light.png` 等运行时关键样本），
> 布局对不上会**非零退出**，不会装出一份坏素材。

## 3. 安装脚本

`scripts/setup-lpc-assets.sh` 做五件事：

1. **前置检查** —— `git` / `rsync` 在位；`assets/spritesheets/`、`assets/sheet_definitions/`
   确实被 `.gitignore` 忽略（**否则拒绝安装**：1.4G 进 git 是事故）。
2. **取上游快照** —— 浅取单个 commit（`--depth 1`）到 `temp/lpc-upstream`（gitignored）；
   同一 commit 再跑**复用缓存，不重新下载**（实测重复跑约 15s：304k 文件的 rsync 主导；
   热页缓存下 R1 实测 2.2s）。
3. **布局体检** —— 运行时关键样本必须在（见 2.1）。
4. **同步到既有运行时目录** —— `assets/spritesheets/` + `assets/sheet_definitions/`；
   上游的 `CREDITS.csv`（逐图署名表）与 `LICENSE`（GPL-3.0 全文）一并落进运行时资产目录。
5. **生成元数据 + 署名** —— 见第 4 节。

装完的版本记录在 `assets/spritesheets/lpc-assets.json`：

```json
{
  "upstream": { "url": "...", "commit": "3c8bd05...", "ref": "old-version" },
  "spritesheets": { "pngFiles": 304155, "bytes": 614419328 },
  "sheetDefinitions": { "jsonFiles": 670 },
  "runtimePaths": { "spritesheetRootUrl": "/spritesheets", "metadataUrl": "/spritesheets/item-metadata.json" }
}
```

### 3.1 环境变量 / 参数

| 名称 | 缺省 | 说明 |
|---|---|---|
| `LPC_ASSETS_REPO_URL` | 官方上游地址 | 换源用 |
| `LPC_ASSETS_COMMIT` | `3c8bd05cebcb92fc30a41a8baea7f659c79829b9` | 换版本用 |
| `LPC_ASSETS_CACHE_DIR` | `temp/lpc-upstream` | 本地缓存（浅克隆）位置。**指向任意路径**：脚本只在它是**空目录**时才会清理它；非空且不是 git 仓库 ⇒ **拒绝执行**（不清空、不覆盖你的数据） |
| `--force` | — | 强制重新下载（不走缓存） |
| `--skip-generate` | — | 只装素材，不生成元数据/署名 |

## 4. 目录布局与运行时路径（这条链不许再断）

```
assets/spritesheets/                 ← 真源（1.4G，.gitignore 排除）
  ├─ body/bodies/male/walk/amber.png   （LPC 素材本体）
  ├─ item-metadata.json              ← 运行时元数据（**生成物**）
  ├─ category-tree.json               ← 分类树（**生成物**）
  ├─ ATTRIBUTION.md / credits.json   ← 许可与署名（**生成物**）
  ├─ CREDITS.csv                     ← 上游逐图署名表（原件）
  └─ UPSTREAM-LICENSE.txt            ← 上游许可正文（原件）
assets/sheet_definitions/            ← 上游素材定义（原件，gitignore）
```

运行时怎么读（**一处口径，三种环境通用**）：

| 环境 | 素材根 URL | 元数据 URL |
|---|---|---|
| dev（vite `publicDir: 'assets'` → 站点根） | `http://127.0.0.1:7523/spritesheets` | `/spritesheets/item-metadata.json` |
| 构建产物（publicDir 原样拷进 `dist/frontend/`） | `<站点根>/spritesheets` | `/spritesheets/item-metadata.json` |
| electron 正式包（`file://…/dist/frontend/index.html`） | `file://…/dist/frontend/spritesheets` | 同上（**相对**基址，见 `src/world/appearance/spritesheet-path.ts`） |

> **task_213 修的断裂**：旧版 `scripts/generate-metadata.ts` 把结果写到 `public/spritesheets/`，
> 而运行时读的是 `assets/spritesheets/`（vite `publicDir: 'assets'`）——
> 「生成了一处、读的是另一处」，干净 clone 上运行时必然拿不到元数据。
> 现在**生成与读取同一处**，且由安装脚本串成一条命令。

## 5. 许可与署名

**绝不允许把 LPC 素材统一写成 CC0** —— 上游一件素材常同时挂多档许可。

本仓这次装到的素材（`assets/sheet_definitions/` 全量 670 条定义）实测：

| 指标 | 值 |
|---|---|
| 有署名的素材条目 | 667 |
| credits 记录条数 | 786 |
| 作者数 | 73 |
| **许可档位（按上游原文）** | **14 档** |

许可档位（按出现次数）：`OGA-BY 3.0` 470 · `GPL 3.0` 437 · `CC-BY-SA 3.0` 352 · `OGA-BY 3.0+` 80 ·
`CC-BY 3.0+` 73 · `CC0` 59 · `GPL 2.0` 58 · `CC-BY 3.0` 44 · `CC-BY 4.0` 29 ·
`CC-BY-SA 4.0` 19 · `OGA-BY 4.0` 8 · `CC-BY` 3 · `GPL 3.0+` 2 · `OGA-SA 3.0` 2。

- 完整逐条署名（作者 / 许可原文 / 来源 URL / 备注）：`assets/spritesheets/ATTRIBUTION.md`
- 机器读：`assets/spritesheets/credits.json`
- 上游逐图明细：`assets/spritesheets/CREDITS.csv`（13,915 行，每张图一行）

### 5.1 使用义务（上游 README「Licensing and Attribution」口径）

- 除 CC0 素材外，使用**必须署名**作者。
- `CC-BY-SA` 素材的衍生作品必须以 CC-BY-SA 或更高版本发布。
- `GPL 2.0 / 3.0` 素材的衍生作品必须按 GPL 发布。
- `OGA-BY` 允许带 DRM 发布（CC-BY / CC-BY-SA 的加密条款见上游 README 脚注）。
- 上游要求署名文件**随游戏可被发现**（游戏内 Credits 屏或可见链接）——
  本仓把 `assets/spritesheets/ATTRIBUTION.md` 随包分发（electron 包内即
  `dist/frontend/spritesheets/ATTRIBUTION.md`），接入 Credits 屏属于**后续单**（本单只做供应链）。

### 5.2 许可全文链接

`CC0` · `CC-BY 3.0/4.0` · `CC-BY-SA 3.0/4.0` · `OGA-BY 3.0`（`static.opengameart.org/OGA-BY-3.0.txt`）·
`GPL 2.0` · `GPL 3.0` —— 各档链接见 `assets/spritesheets/ATTRIBUTION.md` 的许可清单表（链接均已实测可达）。

## 6. 验证

```bash
bash scripts/setup-lpc-assets.sh                                   # 装素材 + 生成元数据/署名
bash scripts/setup-lpc-assets.sh                                   # 再跑一次 = 幂等（复用缓存）
npx tsx scripts/probe-lpc-composition.ts                          # 真合成一个角色 + 落 PNG 证据
npx jest --runInBand src/world/appearance/__tests__/lpc-real-assets.test.ts
npx jest --runInBand src/world/appearance/__tests__/lpc-node-canvas.test.ts
npx jest --runInBand tests/asset-pipeline/lpc-assets-pipeline.test.ts
npx jest --runInBand tests/asset-pipeline/vite-watch-ignores.test.ts  # dev server 的 watcher 排除
```

- `src/world/appearance/__tests__/lpc-real-assets.test.ts` —— 真素材 × 真合成器：
  元数据加载、每一层的 URL 落到磁盘上真实文件、walk 帧**真的在动**、署名是上游真实作者与许可。
- `src/world/appearance/__tests__/lpc-node-canvas.test.ts` —— node 侧画布替身与浏览器同口径
  （源矩形真裁剪 / 目标尺寸真缩放 / 画布可当源 / `toDataURL` 是真 PNG）。**不需要真素材**。
- `tests/asset-pipeline/lpc-assets-pipeline.test.ts` —— 安装脚本契约、**可执行的 fail-closed 验证**
  （未知参数 / 缓存目录非空 / 上游布局对不上 ⇒ 非零退出）、元数据确定性、许可逐档、版本记录。
- `tests/asset-pipeline/vite-watch-ignores.test.ts` —— **真起一个 vite dev server**，
  断言它的 watcher **没有**去递归那三条大目录、代码目录**仍在**监听
  （配套探针：`tests/asset-pipeline/vite-watch-probe.ts`，可单独 `npx tsx` 跑）。

**素材没装时这两个 suite 显式 skip**（CI 无网络不许被迫下 1.4G）；
**装了素材的机器上必须真跑**（skip 条件只看「运行时元数据在不在」）。

## 7. 已知边界

- **1.4G 不入库**：`assets/spritesheets/`、`assets/sheet_definitions/` 都在 `.gitignore` 里；
  别的机器要跑起来必须自己装一次（`bash scripts/setup-lpc-assets.sh`）。
- **构建产物会带素材**：`vite publicDir: 'assets'` ⇒ `dist/frontend/spritesheets/` 也是 1.4G
  （electron 正式包同理）。这是既有设计（`src/world/appearance/spritesheet-path.ts` 的说明），
  不是本单引入的。
- **master 布局不兼容**：若上游把 `old-version` 分支删掉，需要另找同布局快照，
  或改造运行时拼图约定（**那是合成器改造，不在本单范围**）。
- 本单**不做视觉设计**：不创作新美术、不改 UI 视觉方案；只做素材供应链与工程接线。

### 7.1 dev server 不 watch 全量素材（**有意取舍**，不是漏配）

`vite.config.ts` 的 `server.watch.ignored` 明确排除了三条路径：

| 排除的路径 | 是什么 | 体量（实测） |
|---|---|---|
| `assets/spritesheets/**` | 运行时真实素材 | 304,162 个文件 / 16,502 个目录 |
| `assets/sheet_definitions/**` | 上游素材定义 | 670 个 JSON |
| `temp/lpc-upstream/**` | 上游浅克隆缓存（**第二份**素材） | 304,951 个文件 / 16,531 个目录 |

**why 必须排除**（不是优化，是「不排除就起不来」）：
vite 的 dev server 用 chokidar 递归监听整个项目根，而 chokidar 3 对**每个文件**单独
`fs.watch` 一次 ⇒ 这三条路径合计 **642,146 个 inotify watch**，
而 `fs.inotify.max_user_watches` 典型是 524,288 ⇒ 直接
`Error: ENOSPC: System limit for number of file watchers reached`，
**dev server 起不来**（2026-12-06 实测复现，报错的正是 `temp/lpc-upstream/spritesheets/…`）。
排除之后实测只占 **3,882 个 watch**。

**取舍的代价（如实说）**：
- **静态素材不触发 HMR** —— 改了 `assets/spritesheets/` 里的图，dev server **不会**热更新；
- **改素材的正规路径是安装脚本**：改上游 / 改 `scripts/setup-lpc-assets.sh` ⇒
  `bash scripts/setup-lpc-assets.sh`（幂等，会重新同步并重新生成元数据与署名）⇒ **刷新页面**即可；
- 素材**照旧能被 HTTP 取到**（`publicDir: 'assets'` 没动）——
  `/spritesheets/item-metadata.json`、`/spritesheets/ATTRIBUTION.md`、各张 PNG 都是 200；
- **代码不受影响**：`src/`、配置文件、依赖清单**照旧被 watch**，HMR 正常
  （回归用例 `tests/asset-pipeline/vite-watch-ignores.test.ts` 守着这条）。
