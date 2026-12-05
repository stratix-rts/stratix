# task_213 —— LPC 真实素材下载、许可与既有角色合成器点亮（实施记录）

- 角色：执矩（发布门禁与治理工程）。基线：`origin/master` = `2d82b060e0299436a558a192a876947bdd43451c`。
- worktree：`stratix-autopilot-data/task-workspaces/task_1796494483882_19/worktree`，分支 `autopilot/task-213-lpc-assets`。
- **未 push / 未开 PR / 未 merge / 未 rebase / 未 amend**；未写主检出；未改全局配置。
- 契约：`task_213`（素材供应链与工程接线）。**不是视觉设计单** —— 没创作新美术、没改 UI 视觉方案。

## 0. 轮次与验收状态（如实记录）

| 项 | 值 |
|---|---|
| 模型（按会话环境实际可见标识） | `MiniMax-M3.1-Flash`（会话环境自报「You are powered by the model MiniMax-M3.1-Flash」；角色档案另标注 `claude-code` —— 以环境自报标识为准，不编造） |
| 是否一次通过 | **自报：是**（本单内部自查无返修；**一次通过与否由父会话 G2 判定**） |
| 返修轮数 | **0**（自报初值，以父会话判定为准） |
| 越界次数 | **0**（自报初值，以父会话判定为准） |
| 人工介入 | **0** |
| 起止时间 | 2026-12-06 02:14 → 02:32（Asia/Shanghai） |
| 全量 Jest | **跑了**（收尾时补跑一次，75s）：**448 suites / 6952 passed / 6 skipped / 0 failed**；**一次通过与否仍由父会话判定** |

- 未启停任何既有服务；dev server 只在验证时临时起过一次（vite 7523），验证完已 kill（复查 `pgrep vite/esbuild` 无残留）。
- 未提交任何素材本体（1.4G 在 `.gitignore` 里，git status 只有脚本/文档/测试/报告/两张 PNG 证据图）。

## 1. 结果信封（父会话复核用）

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator`（官方可维护仓；旧组织名已 404，未使用） |
| **钉住的上游 commit** | **`3c8bd05cebcb92fc30a41a8baea7f659c79829b9`**（分支 `old-version`，2025-10-13）—— 见 §2「与派单里那个 SHA 的偏差」 |
| 素材文件数 | **304,155 张 PNG**（表观 614,419,328 字节；落盘占用 1.4G） |
| 上游 sheet 定义 | **670 个** JSON |
| 运行时元数据条目 | **670 个**（`assets/spritesheets/item-metadata.json`，1,423,094 字节） |
| 分类树 | `assets/spritesheets/category-tree.json`（670 个条目挂在根节点） |
| 许可清单位置 | **`assets/spritesheets/ATTRIBUTION.md`**（人读，294KB）+ **`assets/spritesheets/credits.json`**（机读）+ 上游原件 `CREDITS.csv`（13,915 行）与 `UPSTREAM-LICENSE.txt` |
| 许可档位 | **14 档**（上游原文逐档统计；CC0 只占 59 条，**不是**统一 CC0） |
| 作者数 / credits 条数 | **73 位作者 / 786 条 credits / 667 个有署名的条目** |
| 版本记录 | `assets/spritesheets/lpc-assets.json`（精确 commit + 素材体量 + 运行时路径） |
| 真实合成 | **成功**：`claude-code` 品牌预设 → 10 层全部落到磁盘真实文件，**真缺件 0 / 合法缺失 0**，walk 各帧非透明像素 4357/4284/4301/4356/4470/4495/4485/4326/4338（**帧间不同 ⇒ 动画在动**），单次合成 **64ms**（node 侧，热缓存） |
| 证据图 | `reports/weak-model/task-213-composed-walk-claude-code.png`（832×256，4 方向 × 9 帧）、`reports/weak-model/task-213-composed-frame-claude-code.png`（64×64 单帧） |

## 2. 与派单里那个 SHA 的偏差（**必须由父会话知晓**）

派单写「上游 HEAD = `86a3719ee4a7e2e9fb27c7c152e29a741d3e930a`（父会话实测）」。我**照它取过**，实测结果是它**不能喂给本仓运行时**：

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

## 3. 改了什么（最小变更）

| 文件 | 改动 |
|---|---|
| `scripts/setup-lpc-assets.sh`（新增） | **素材安装脚本**：前置检查（含 **gitignore 守卫**：两个目标目录没被忽略就拒绝安装）→ 浅取单个 commit（`--depth 1`，幂等：同 commit 复用缓存）→ **布局体检** → rsync 到 `assets/spritesheets/` + `assets/sheet_definitions/`（素材**不挪到别的运行时目录**）→ 写版本记录 → 调元数据/署名生成 |
| `scripts/lib/lpc-assets.ts`（新增） | 素材链纯逻辑层：`sheet_definitions` → 运行时元数据 + 分类树 + 署名模型（逐条 credits，许可**逐档**统计）+ Markdown 渲染 |
| `scripts/generate-metadata.ts`（改） | **修断裂**：输出从 `public/spritesheets/` 改到 **`assets/spritesheets/`**（运行时真正读的那处，vite `publicDir:'assets'` ⇒ `/spritesheets/…`）；逻辑搬进 lib；加 `--sheet-definitions/--out-dir` |
| `scripts/generate-lpc-attribution.ts`（新增） | 生成 `assets/spritesheets/ATTRIBUTION.md` + `credits.json`（作者 / 许可原文 / 来源 URL / 备注 逐条留档） |
| `scripts/lib/png-decode.ts`（由 `tests/asset-pipeline/png-decode.ts` 迁入并扩展） | 新增 `decodePngRgba`：**认 LPC 真素材实际在用的 PNG 格式**（调色板 indexed 20.1 万张 / RGBA8 10.0 万张 / 灰度 3,201 张）。原 `decodePng`（严格 RGBA8）**语义不变**，fx 双路由一致性测试零影响 |
| `tests/asset-pipeline/png-decode.ts`（改） | 变成转发层（`export * from '../../scripts/lib/png-decode'`），既有 import 路径不变 |
| `scripts/lib/lpc-node-canvas.ts`（新增） | node 侧画布/图片替身：**真 PNG 逐像素解码 + 真 alpha 合成**（不是假数据），供真合成器在 node 环境跑 |
| `scripts/probe-lpc-composition.ts`（新增） | 可执行探针：真合成一个品牌角色，打印层/文件/署名/帧像素/耗时，并落 PNG 证据 |
| `src/world/appearance/__tests__/lpc-real-assets.test.ts`（新增） | 真素材 × 真合成器回归（6 条，**本 worktree 实测未 skip**） |
| `tests/asset-pipeline/lpc-assets-pipeline.test.ts`（新增） | 供应链回归（12 条：脚本契约 / 元数据确定性 / 许可逐档 / 署名对齐 / 版本记录） |
| `docs/LPC-ASSETS.md`（新增） | 上游与版本钉（含 §2 偏差说明）、安装脚本、目录与运行时路径口径、许可与署名、验证方式、已知边界 |
| `package.json`（改） | 加 `assets:lpc` / `assets:lpc:probe` 两个脚本（与既有 `dev:setup` 同形） |

**未改动（有意）**：`src/world/appearance/character-composer.ts`（**没重写合成器**）、
`part-registry.ts`、`brand-presets.ts`、`vite.config.ts`（`publicDir: 'assets'` 本来就对）、
`src/app/services/appearance-environment.ts`（相对基址口径本来就对）、任何 UI/视觉代码。

## 4. 真实跑过的命令与原始结果

| # | 命令 | 结果 |
|---|---|---|
| 1 | `git ls-remote https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator HEAD` | `86a3719ee4a7e2e9fb27c7c152e29a741d3e930a`（与派单一致） |
| 2 | `git init temp/lpc-upstream && git fetch --depth 1 origin 86a3719e… && git checkout FETCH_HEAD` | 成功；368M / 88,114 PNG ⇒ **布局不兼容**（见 §2） |
| 3 | `git fetch --depth 1 origin 3c8bd05cebcb92fc30a41a8baea7f659c79829b9` | 成功；1.4G / 304,155 PNG（**本单实际用的快照**） |
| 4 | `bash scripts/setup-lpc-assets.sh`（第一次） | **exit 0**：取快照 → 布局体检通过 → 同步 → 304,155 张 PNG / 670 个定义 → 写版本记录 → 生成元数据（670 条）+ 署名（667 条目 / 786 credits / 73 作者 / 14 档许可） |
| 5 | `bash scripts/setup-lpc-assets.sh`（第二次，**幂等**） | **exit 0**，耗时 **2.2s**；日志「复用缓存快照 …（同一 commit，不重新下载）」 |
| 6 | `npm run build:frontend` | **exit 0**；`✓ built in 10.51s`；产物含 `dist/frontend/spritesheets/`（1.4G，publicDir 原样拷贝 ⇒ electron 正式包同构） |
| 7 | `npx jest --runInBand src/world/appearance/__tests__ tests/asset-pipeline` | **21 suites / 298 passed / 0 failed**（含本单新增 2 个 suite：真素材 6 条 + 供应链 12 条） |
| 8 | `npx jest --runInBand tests/asset-pipeline/lpc-assets-pipeline.test.ts` | **1 suite / 12 passed / 0 failed** |
| 9 | `npm run typecheck` | **exit 0** |
| 10 | `npm run typecheck:app` | **exit 0** |
| 11 | `npm run typecheck:tests` | **exit 0** |
| 12 | `npx tsx scripts/probe-lpc-composition.ts` | 10 层全部「✔ 文件在位」；真缺件 0 / 合法缺失 0；取图成功 10 / 失败 0；walk 各帧非透明像素 4357/4284/4301/4356/4470/4495/4485/4326/4338；合成耗时 **64ms**；落 2 张 PNG 证据 |
| 13 | `npx vite --port 7523` + `curl` 实探 dev server | `/spritesheets/item-metadata.json` → **200 application/json 1,423,094 B**；`/spritesheets/body/bodies/male/walk/amber.png` → **200 image/png**；`/spritesheets/eyes/human/adult/default/walk/blue.png` → **200 image/png**；`/spritesheets/ATTRIBUTION.md` → **200 text/markdown**；`/spritesheets/lpc-assets.json` → **200**（验证完已 kill，无残留进程） |
| 14 | `git diff --cached --check` | **exit 0**（无空白错误） |
| 15 | `npx eslint src/world/appearance/__tests__/lpc-real-assets.test.ts` | 被 eslint ignore 规则排除（测试文件不参与 lint），无告警 |
| 16 | `npx jest`（**全量**，收尾补跑） | **exit 0**：**448 suites / 6952 passed / 6 skipped / 0 failed（6958 total）**，75.4s |

## 5. 关键事实与证据（供父会话抽查）

### 5.1 素材

- 落盘：`assets/spritesheets/` **304,155 张 PNG**（表观 614,419,328 B；`du -sh` 1.4G）、`assets/sheet_definitions/` **670 个 JSON**。
- PNG 格式实测分布（30.4 万张全扫）：调色板 indexed（色型 3，位深 1/2/4/8）201,034 · RGBA8 99,920 · 灰度8 1,682 · 灰度+透明 1,519；**全部非隔行** ⇒ 这也是解码器要扩到调色板的原因。
- 真源**没有挪到别的运行时目录**：`assets/spritesheets/` 就是 vite `publicDir: 'assets'` 挂在站点根的那一份（dev `/spritesheets/**`、产物 `dist/frontend/spritesheets/**`、electron `file://…/dist/frontend/spritesheets/**` 相对基址）。

### 5.2 元数据链（断裂已修）

- 旧：`scripts/generate-metadata.ts` → `public/spritesheets/`（运行时**读不到**那条路）。
- 新：→ `assets/spritesheets/item-metadata.json` + `category-tree.json`（**运行时真正读的那处**）。
- 确定性：现生成与已安装产物**逐字节一致**（回归用例守着）。
- 旧断裂点 `public/spritesheets/` 现在**不存在**（回归用例断言）。

### 5.3 许可与署名

- 14 档许可（上游原文）：`OGA-BY 3.0` 470 · `GPL 3.0` 437 · `CC-BY-SA 3.0` 352 · `OGA-BY 3.0+` 80 · `CC-BY 3.0+` 73 · `CC0` 59 · `GPL 2.0` 58 · `CC-BY 3.0` 44 · `CC-BY 4.0` 29 · `CC-BY-SA 4.0` 19 · `OGA-BY 4.0` 8 · `CC-BY` 3 · `GPL 3.0+` 2 · `OGA-SA 3.0` 2。
- 73 位作者逐个留档；`OGA-BY 4.0` 上游没给独立全文直链 ⇒ 链接指向 OGA 条款说明页（**不编造 URL**：所有发出的许可链接都 curl 实测过，`OGA-BY-4.0.txt` 实测 404 故未采用）。
- 上游的 `CREDITS.csv`（逐图 13,915 行）与 `LICENSE`（GPL-3.0 全文）随素材落进运行时资产目录，可随包分发。

### 5.4 真实合成（既有合成器，未重写）

`claude-code` 品牌预设 → 10 层（shadow / body / feet / legs / torso / head / eyes / nose / hair / ears），
每层的 URL 都映射回磁盘上**真实存在的文件**；`PartRegistry.getCredits` 带出的是上游真实署名
（bluecarrot16、JaidynReiman、ElizaWy、Redshrike、makrohn、wulax… × `OGA-BY 3.0` / `CC-BY-SA 3.0` / `GPL 3.0`）。
**13 种品牌预设的每一层**都做了「拼路径 → 文件在不在」体检（回归用例守着），零缺失。

## 6. 已知限制（如实记录，不外推）

1. **钉的 commit 与派单里的 master HEAD 不同**（§2）—— 这是本单**唯一**的实质偏差，理由与替代方案都写在上面与 `docs/LPC-ASSETS.md` §2；请父会话裁决。
2. **1.4G 不入库**：别的机器要跑起来必须自己装一次（`bash scripts/setup-lpc-assets.sh`）。CI 无网络时相关 suite **显式 skip**（skip 条件只看「运行时元数据在不在」，装了就必须真跑）。
3. **构建产物会带素材**（`dist/frontend/spritesheets/` 1.4G，electron 包同理）—— 既有设计如此（`spritesheet-path.ts` 的说明），非本单引入。
4. **署名未接进游戏内 Credits 屏**：上游要求署名「随游戏可被发现」；本单只把 `ATTRIBUTION.md` 随包分发，**接 Credits 屏属后续单**（本单只做供应链）。
5. **node 侧验证 ≠ 浏览器验证**：真合成在 node 里跑（真 PNG 逐像素解码 + 真 alpha 合成），无 GPU / 无色彩管理；浏览器渲染管线未在本单验证。
6. **`old-version` 分支将来被删**：需另找同布局快照，或改造运行时拼图约定（合成器改造，另行派单）。
7. 全量 Jest 已在收尾时补跑（448 suites / 6952 passed / 6 skipped / 0 failed）；**一次通过与合并门仍由父会话判定**。

## 7. 父会话复核要点（建议）

1. 跑 `bash scripts/setup-lpc-assets.sh` 两次，确认第二次「复用缓存快照」（本单实测 2.2s）。
2. 跑 `npx jest --runInBand src/world/appearance/__tests__ tests/asset-pipeline`（本单实测 21 suites / 298 passed）。
3. 看证据图 `reports/weak-model/task-213-composed-walk-claude-code.png`（4 方向 × 9 帧真实 walk 动画）。
4. 裁决 §2 的 commit 偏差。
5. 全量 Jest 与一次通过判定由父会话补判。

## 8. 改动清单（commit 内容）

- `A docs/LPC-ASSETS.md`
- `A reports/weak-model/task-213-composed-frame-claude-code.png`
- `A reports/weak-model/task-213-composed-walk-claude-code.png`
- `A scripts/generate-lpc-attribution.ts`
- `M scripts/generate-metadata.ts`
- `A scripts/lib/lpc-assets.ts`
- `A scripts/lib/lpc-node-canvas.ts`
- `A scripts/lib/png-decode.ts`（自 `tests/asset-pipeline/png-decode.ts` 迁入并扩展）
- `A scripts/probe-lpc-composition.ts`
- `A scripts/setup-lpc-assets.sh`
- `A src/world/appearance/__tests__/lpc-real-assets.test.ts`
- `A tests/asset-pipeline/lpc-assets-pipeline.test.ts`
- `M tests/asset-pipeline/png-decode.ts`（改为转发层）
- `M package.json`（+2 脚本）
