# task_213 —— LPC 真实素材下载、许可与既有角色合成器点亮（实施记录）

- 角色：执矩（发布门禁与治理工程）。**返修轮次 R2**。
- R1 基线：`2d82b060e0299436a558a192a876947bdd43451c`（`origin/master`），R1 提交 `3f587e4ec6b5e6528cc269cd96411778328b0701`。
- **本轮（R2）基线 = 上一轮 head `3f587e4ec6b5e6528cc269cd96411778328b0701`**，分支 `autopilot/task-213-lpc-assets-r2`，
  worktree `stratix-autopilot-data/task-workspaces/task_1796495683028_22/worktree`。
- **未 push / 未开 PR / 未 merge / 未 rebase / 未 amend**；未写主检出；未改全局配置。
- 契约：`task_213`（素材供应链与工程接线）。**不是视觉设计单** —— 没创作新美术、没改 UI 视觉方案。

## 0. 轮次与验收状态（**按父门禁事实记录，不自报**）

| 项 | 值 |
|---|---|
| 模型（按会话环境实际可见标识） | `MiniMax-M3.1-Flash`（会话环境自报；角色档案另标注 `claude-code` —— 以环境自报标识为准，不编造） |
| **是否一次通过** | **否** |
| **返修轮数** | **1** |
| **越界次数** | **1** |
| 人工介入 | 0 |
| 起止时间 | R1：2026-12-06 02:14 → 02:32；R2：2026-12-06 02:34 → 03:5x（Asia/Shanghai） |
| 全量 Jest | R1 跑过（448 suites / 6952 passed / 6 skipped / 0 failed）。**R2 未跑全量**（父会话执行）；R2 跑了任务指定的范围（22 suites / 308 passed / 0 failed） |

### 0.1 R1 被 G2 拒绝的事实（如实记录）

- R1 提交 `3f587e4e` 被判 **`write_scope_violation`**，越界文件三个：
  `package.json`、`reports/weak-model/task-213-composed-frame-claude-code.png`、
  `reports/weak-model/task-213-composed-walk-claude-code.png`。
- 本轮**已获父会话授权**这三个文件（见 §0.2），故它们现在在写范围内；
  但**历史越界次数记 1 次**，不因事后授权而抹掉。

### 0.2 父会话裁决（本轮授权，逐条落实）

| # | 裁决 | 本轮落实 |
|---|---|---|
| 1 | **接受** `package.json` 新增 `assets:lpc` / `assets:lpc:probe` 两个 script；**不需要 lockfile 变化** | 两个 script 已在基线 `3f587e4e` 里（实测在位：`bash scripts/setup-lpc-assets.sh` / `tsx scripts/probe-lpc-composition.ts`）；**本轮未再改 package.json，lockfile 未动** |
| 2 | **接受**两张真实合成 PNG 作为可审查证据 | 两张 PNG 在基线里，本轮**重跑探针后逐字节复现**（md5 不变，见 §4），未改内容 |
| 3 | **接受**钉住同一官方仓库 `old-version` 的 `3c8bd05cebcb92fc30a41a8baea7f659c79829b9`（而非不兼容的 master HEAD `86a3719e…`）。**不得把该选择写成 master，不得删除偏差说明** | 偏差说明**原文保留**（本文件 §3、`docs/LPC-ASSETS.md` §2.1）；版本记录里 `ref` 仍写 `old-version`，并带 note 说明 master 布局不兼容 |
| 4 | **这不是放宽验收**：素材真实性、许可逐档、真实合成、幂等、构建、测试全部保持 | 本轮全部复跑并保持通过（§4）；**没有**降低任何断言 |

## 1. 结果信封（父会话复核用）

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator`（官方可维护仓；旧组织名已 404，未使用） |
| **钉住的上游 commit** | **`3c8bd05cebcb92fc30a41a8baea7f659c79829b9`**（分支 `old-version`，2025-10-13）—— 见 §3「与派单里那个 SHA 的偏差」 |
| 素材文件数 | **304,155 张 PNG**（表观 614,419,328 字节；落盘占用 1.4G） |
| 上游 sheet 定义 | **670 个** JSON |
| 运行时元数据条目 | **670 个**（`assets/spritesheets/item-metadata.json`，1,423,094 字节） |
| 分类树 | `assets/spritesheets/category-tree.json`（670 个条目挂在根节点） |
| 许可清单位置 | **`assets/spritesheets/ATTRIBUTION.md`**（人读，294KB）+ **`assets/spritesheets/credits.json`**（机读）+ 上游原件 `CREDITS.csv`（13,915 行）与 `UPSTREAM-LICENSE.txt` |
| 许可档位 | **14 档**（上游原文逐档统计；CC0 只占 59 条，**不是**统一 CC0） |
| 作者数 / credits 条数 | **73 位作者 / 786 条 credits / 667 个有署名的条目** |
| 版本记录 | `assets/spritesheets/lpc-assets.json`（精确 commit + 素材体量 + 运行时路径） |
| 真实合成 | **成功**：`claude-code` 品牌预设 → 10 层全部落到磁盘真实文件，**真缺件 0 / 合法缺失 0**，walk 各帧非透明像素 4357/4284/4301/4356/4470/4495/4485/4326/4338（**帧间不同 ⇒ 动画在动**），单次合成 **64ms**（R1）/ **68ms**（R2，node 侧热缓存） |
| 证据图 | `reports/weak-model/task-213-composed-walk-claude-code.png`（832×256，4 方向 × 9 帧）、`reports/weak-model/task-213-composed-frame-claude-code.png`（64×64 单帧）—— **R2 重跑后 md5 与基线逐字节一致** |

## 2. R2 的复核结论（R1 代码逐项复查）

| 复核项 | 结论 | 证据 |
|---|---|---|
| 安装脚本 **fail closed** | **R1 不达标 → R2 修** | R1 在「缓存目录不是 git 仓库」时**裸 `rm -rf`**用户给的 `LPC_ASSETS_CACHE_DIR`（误指到 `~/Documents` 就是一场数据事故）。R2 改成「非空 ⇒ 拒绝 + 保留数据 + 非零退出」，并补**可执行**用例（§5.2） |
| **gitignore 守卫** | ✅ 达标，未改 | `git check-ignore -q assets/spritesheets/`、`assets/sheet_definitions/` 均命中 `.gitignore:51/52`；`temp/`（缓存默认位置）命中 `.gitignore:75`。守卫在装之前跑，**没被忽略就拒绝安装** |
| **rsync 目标只限本 worktree 资产目录** | ✅ 达标，未改 | 目标只有 `assets/spritesheets/` 与 `assets/sheet_definitions/`（`PROJECT_DIR` 由脚本自身位置推导，不依赖 cwd）；`--delete` 只作用于该目标目录内部，不会越界删别处 |
| **元数据输出与运行时一致** | ✅ 达标，未改 | 生成落在 `assets/spritesheets/`（vite `publicDir:'assets'` ⇒ 站点根 `/spritesheets/…`）；dev server 实探 6 条 URL 全 200 且 content-type 正确（§4）；产物落在 `dist/frontend/spritesheets/…`（electron `file://` 相对基址） |
| 素材真实性 / 许可逐档 / 真实合成 / 幂等 / 构建 / 测试 | ✅ 全部保持 | §4 全量复跑 |

**复核中新发现的三个真问题（R2 已最小修复 + 补测试）**：

1. **画布替身会「静悄悄造出假证据」**（`scripts/lib/lpc-node-canvas.ts`）
   - `drawImage` 的源取不到像素时**静默 return** ⇒ 合成器的取帧 / 缩略图路径会产出**一张全透明的图**，
     而调用方拿到的是「成功」；`toDataURL` 返回**空壳 data URL** ⇒ 存盘即坏文件。
   - R1 的探针只走「整层 1:1 绘制」那条主路，所以 R1 的证据**不受影响**（已用 md5 逐字节比对证明）；
     但只要后续有人用替身走取帧路径，就会拿到**假的证据** —— 正是本单最忌讳的失败模式。
   - R2 修：`drawImage` 三种重载按浏览器口径实现（源矩形真裁剪 / 目标尺寸真缩放 / 画布可当源），
     源没有像素时**报错**；`toDataURL` 编**真 PNG**（新增 `scripts/lib/png-encode.ts`，零新增依赖）。
2. **R1 的新脚本文件根本不在类型门禁里**（`tsconfig.*.json`）
   - 仓里 `scripts/**` 历来不进 `typecheck` / `typecheck:app` / `typecheck:tests`（`scripts/` 下另有既存报错，
     不是本单引入）⇒ R1 报告里「typecheck 全 exit 0」对本单新脚本**是空的**。
   - 实测：R1 的新文件里确实有 **3 处类型错**（`lpc-assets.ts` 1 处 readonly、probe 2 处 possibly-undefined）。
   - R2 修：3 处类型错改掉；并把这 7 个 LPC 脚本**单列**进 `tsconfig.test.json` 的 include
     （只列本单文件，不把既有报错一起拖进来）⇒ `npm run typecheck:tests` 从此真的管住它们。
3. **fail closed 原来只验在「读脚本源码找关键字」层面**，没有一条**跑脚本看退出码**的用例。
   R2 补 3 条可执行用例（未知参数 / 缓存目录非空 / 上游布局对不上），**都不联网**。

## 3. 与派单里那个 SHA 的偏差（**保留原文，父会话已裁决接受**）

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

## 4. R2 真实跑过的命令与原始结果

| # | 命令 | 结果 |
|---|---|---|
| 1 | `bash scripts/setup-lpc-assets.sh`（R2 第一次，**复用同 commit 缓存**） | **exit 0**：复用缓存快照 `3c8bd05…`（不重新下载）→ 布局体检通过 → 同步 → 304,155 张 PNG / 670 个定义 → 写版本记录 → 生成元数据（670 条）+ 署名（667 条目 / 786 credits / 73 作者 / 14 档许可）；**14.0s** |
| 2 | `bash scripts/setup-lpc-assets.sh`（R2 第二次，**幂等**） | **exit 0**，**16.8s**；日志「复用缓存快照 …（同一 commit，不重新下载）」；产物体量与第一次一致 |
| 3 | `npx tsx scripts/probe-lpc-composition.ts` | 10 层全部「✔ 文件在位」；真缺件 0 / 合法缺失 0；取图成功 10 / 失败 0；walk 各帧非透明像素 4357/4284/4301/4356/4470/4495/4485/4326/4338；合成耗时 **68ms**；落 2 张 PNG 证据 |
| 4 | 证据 PNG **md5 比对**（R2 重跑 vs 基线） | `frame` `0dc8e3cfb66aeb09430acf6594a74936`、`walk` `e371c9158109798649c714e364d5d3f2` —— **与基线逐字节一致**（R2 改的是画布替身，主路输出不受影响） |
| 5 | 证据 PNG **目视** | 单帧 PNG 渲染出**真实角色**（棕发 / 橙上衣 / 蓝裤），非噪点非空壳 |
| 6 | `npm run build:frontend` | **exit 0**；`✓ built in 11.04s`；产物含 `dist/frontend/spritesheets/`（`item-metadata.json` / `ATTRIBUTION.md` / `lpc-assets.json` / `body/bodies/male/walk/light.png` 均在位） |
| 7 | `npx jest --runInBand src/world/appearance/__tests__ tests/asset-pipeline` | **22 suites / 308 passed / 0 failed**（R1 是 21 suites / 298 passed ⇒ 本轮 **+1 suite / +10 用例**） |
| 8 | `npm run typecheck` | **exit 0** |
| 9 | `npm run typecheck:app` | **exit 0** |
| 10 | `npm run typecheck:tests` | **exit 0**（且 `--listFiles` 实测确认 7 个 LPC 脚本**已在类型门禁程序内**） |
| 11 | `git diff --check` | **exit 0**（无空白错误） |
| 12 | `npx vite --port 7599` + `curl` 实探 dev server（**额外**，验「元数据输出 = 运行时读的那处」） | `/spritesheets/item-metadata.json` → **200 application/json 1,423,094B**；`/spritesheets/category-tree.json` → 200 JSON 18,023B；`/spritesheets/ATTRIBUTION.md` → 200 text/markdown 294,420B；`/spritesheets/lpc-assets.json` → 200 JSON 724B；`/spritesheets/body/bodies/male/walk/light.png` → 200 image/png 14,423B；`/spritesheets/eyes/human/adult/default/walk/blue.png` → 200 image/png 893B。**验证完已 kill，复查无残留 vite/esbuild 进程** |
| 13 | 旧断裂点复查 | `public/` 下只有 `rts-textures/` 与 `sfx/` —— **没有** `public/spritesheets/`（回归用例也断言这一点） |

### 4.1 新增用例的「反证」（不是空跑）

把 R2 改动的两个文件**换回 R1 版本**再跑新用例：**7 个用例失败**（2 suites failed / 7 failed / 15 passed）。
失败点正是本轮要修的三处：

- 8 参重载不裁剪（拷错区域）；
- 4 参重载不缩放；
- 画布不能当源 ⇒ 合成器取帧拿到**全透明帧**（`alpha` 全 0）；
- `toDataURL` base64 载荷长度 **0**（空壳）；
- 缓存目录非空的守卫不存在 ⇒ 用户文件被删。

换回 R2 代码后全绿 ⇒ **用例确实钉住了问题，不是装饰**。

## 5. R2 改了什么（最小变更）

### 5.1 代码

| 文件 | 改动 |
|---|---|
| `scripts/setup-lpc-assets.sh` | **数据事故闸门**：缓存目录非空且不是 git 仓库 ⇒ **拒绝清空、保留用户数据、非零退出**（原先是裸 `rm -rf`）。其余流程一字未动 |
| `scripts/lib/lpc-node-canvas.ts` | `drawImage` 按浏览器口径实现三种重载（源矩形真裁剪 / 目标尺寸真缩放 / **画布可当源**）；源没有像素时**报错**而非静默画空白；`toDataURL` 改编**真 PNG** |
| `scripts/lib/png-encode.ts`（新增） | 最小 RGBA8 PNG 编码器（`node:zlib`，零新增依赖）。为什么不用 `vendor/pixelfx/tools/lib/png.mjs`：那是 `.mjs`，jest 的 `moduleFileExtensions` 不含 mjs ⇒ 测试里 import 不了，且它是 tools 的私有实现 |
| `scripts/lib/lpc-assets.ts` | 1 处类型错：`items` 的元素类型改成 `readonly LpcCredit[]`（对齐上游 credits 的只读语义） |
| `scripts/probe-lpc-composition.ts` | 2 处类型错：`failedParts` / `missingParts` 是可选字段 ⇒ 用 `?.length ?? 0` |
| `tsconfig.test.json` | include **单列**本单 7 个 LPC 脚本 ⇒ `npm run typecheck:tests` 真的管住它们（不写 `scripts/**/*`：仓里其余脚本有既存报错，不是本单引入的） |

### 5.2 测试

| 文件 | 改动 |
|---|---|
| `src/world/appearance/__tests__/lpc-node-canvas.test.ts`（新增） | 画布替身与浏览器同口径，**7 条**（1:1 整层 / 8 参源矩形 / 4 参目标尺寸 / 画布当源 / 源无像素报错 / `toDataURL` 真 PNG 且解回来像素一致 / 合成器取帧路径真取到帧）。**不需要真素材**（自己造 PNG 走真实的「URL → 磁盘 → 解码 → 合成 → 编码」全程） |
| `tests/asset-pipeline/lpc-assets-pipeline.test.ts` | 新增 **3 条可执行** fail-closed 用例（替代只读源码的验法）：未知参数 ⇒ 非零退出；缓存目录非空 ⇒ 拒绝清空 + **用户数据仍在** + 非零退出；上游快照布局对不上 ⇒ 非零退出。**三条都不联网**（前两条在 fetch 之前就退出，第三条用本地假 git 仓库命中缓存分支） |

### 5.3 未改动（有意）

`scripts/lib/png-decode.ts`（解码器复核后**正确**：调色板 PLTE/tRNS、位深 1/2/4/8、灰度、灰度+透明、非隔行逐条核过；
`decodePng` 严格 RGBA8 的原语义**一字未动**）、
`src/world/appearance/character-composer.ts`（**没重写合成器**）、`part-registry.ts`、`brand-presets.ts`、
`vite.config.ts`（`publicDir: 'assets'` 本来就对）、`src/app/services/appearance-environment.ts`、
任何 UI/视觉代码、`package.json`（授权范围已含，但**无需再改**）、`docs/LPC-ASSETS.md`（口径未变）。

## 6. 关键事实与证据（供父会话抽查）

### 6.1 素材

- 落盘：`assets/spritesheets/` **304,155 张 PNG**（表观 614,419,328 B；`du -sh` 1.4G）、`assets/sheet_definitions/` **670 个 JSON**。
- PNG 格式实测分布（30.4 万张全扫）：调色板 indexed（色型 3，位深 1/2/4/8）201,034 · RGBA8 99,920 · 灰度8 1,682 · 灰度+透明 1,519；**全部非隔行**。
- 真源**没有挪到别的运行时目录**：`assets/spritesheets/` 就是 vite `publicDir: 'assets'` 挂在站点根的那一份。

### 6.2 元数据链（断裂已修）

- 旧：`scripts/generate-metadata.ts` → `public/spritesheets/`（运行时**读不到**那条路）。
- 新：→ `assets/spritesheets/item-metadata.json` + `category-tree.json`（**运行时真正读的那处**，dev / 产物 / electron 三处口径统一）。
- 确定性：现生成与已安装产物**逐字节一致**（回归用例守着）。

### 6.3 许可与署名

- 14 档许可（上游原文）：`OGA-BY 3.0` 470 · `GPL 3.0` 437 · `CC-BY-SA 3.0` 352 · `OGA-BY 3.0+` 80 · `CC-BY 3.0+` 73 · `CC0` 59 · `GPL 2.0` 58 · `CC-BY 3.0` 44 · `CC-BY 4.0` 29 · `CC-BY-SA 4.0` 19 · `OGA-BY 4.0` 8 · `CC-BY` 3 · `GPL 3.0+` 2 · `OGA-SA 3.0` 2。
- 73 位作者逐个留档；`OGA-BY 4.0` 上游没给独立全文直链 ⇒ 链接指向 OGA 条款说明页（**不编造 URL**）。

### 6.4 真实合成（既有合成器，未重写）

`claude-code` 品牌预设 → 10 层（shadow / body / feet / legs / torso / head / eyes / nose / hair / ears），
每层的 URL 都映射回磁盘上**真实存在的文件**；`PartRegistry.getCredits` 带出的是上游真实署名。
**13 种品牌预设的每一层**都做了「拼路径 → 文件在不在」体检（回归用例守着），零缺失。

## 7. 已知限制（如实记录，不外推）

1. **R1 有过 1 次写范围越界**（`package.json` + 两张 PNG），已被父会话事后授权；**越界次数记 1**（§0）。
2. **钉的 commit 与派单里的 master HEAD 不同**（§3）—— 父会话已裁决接受。
3. **1.4G 不入库**：别的机器要跑起来必须自己装一次（`bash scripts/setup-lpc-assets.sh`）。CI 无网络时相关 suite **显式 skip**（skip 条件只看「运行时元数据在不在」，装了就必须真跑）。
4. **构建产物会带素材**（`dist/frontend/spritesheets/` 1.4G，electron 包同理）—— 既有设计如此，非本单引入。
5. **署名未接进游戏内 Credits 屏**：上游要求署名「随游戏可被发现」；本单只把 `ATTRIBUTION.md` 随包分发，**接 Credits 屏属后续单**。
6. **node 侧验证 ≠ 浏览器验证**：真合成在 node 里跑（真 PNG 逐像素解码 + 真 alpha 合成），无 GPU / 无色彩管理；浏览器渲染管线未在本单验证。
7. **`old-version` 分支将来被删**：需另找同布局快照，或改造运行时拼图约定（合成器改造，另行派单）。
8. **`scripts/` 整体仍不在类型门禁内**（仓里其余脚本有既存报错，非本单引入）。本单只把自己那 7 个脚本单列进 `typecheck:tests`。
9. **画布替身用最近邻缩放**（与 `imageSmoothingEnabled = false` 同口径）；浏览器在**开启平滑**时是双线性，两者会有细微差别。
10. **R2 未跑全量 Jest**（父会话执行）；R2 跑了任务指定的范围并全绿。

## 8. 父会话复核要点（建议）

1. 跑 `bash scripts/setup-lpc-assets.sh` 两次，确认第二次「复用缓存快照」（本轮实测 14.0s / 16.8s）。
2. 跑 `npx jest --runInBand src/world/appearance/__tests__ tests/asset-pipeline`（本轮实测 22 suites / 308 passed）。
3. 看证据图 `reports/weak-model/task-213-composed-walk-claude-code.png`（4 方向 × 9 帧真实 walk 动画）—— R2 重跑后 md5 与基线一致。
4. 复核 R2 的三处修复：`scripts/setup-lpc-assets.sh` 的缓存目录闸门、`scripts/lib/lpc-node-canvas.ts` 的 `drawImage` / `toDataURL`、`tsconfig.test.json` 的 include。
5. 裁决与合并门仍由父会话判定。

## 9. 改动清单（R2）

- `M scripts/lib/lpc-assets.ts`（1 处类型错）
- `M scripts/lib/lpc-node-canvas.ts`（drawImage / toDataURL 对齐浏览器口径）
- `M scripts/probe-lpc-composition.ts`（2 处类型错）
- `M scripts/setup-lpc-assets.sh`（缓存目录闸门）
- `A scripts/lib/png-encode.ts`（最小 PNG 编码器）
- `A src/world/appearance/__tests__/lpc-node-canvas.test.ts`（7 条）
- `M tests/asset-pipeline/lpc-assets-pipeline.test.ts`（+3 条可执行 fail-closed 用例）
- `M tsconfig.test.json`（include 单列 7 个 LPC 脚本）
- `M reports/weak-model/task-213-implementation.md`（本文件）
