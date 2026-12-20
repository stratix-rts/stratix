# 拆仓收尾：electron / hud / world 物理出树 stratix-world（方案 A · 保历史）

> 本单：task_1797772826468_8（mission_1797765241912_65）
> 决策口径：**方案 A**（owner 2026-12-20 19:14 拍板）—— 用 `git filter-repo` 按路径切出**保留历史**的新仓。
> 基线：`origin/master` = `b4771343`
> 新仓产物：工作树内 `stratix-world/`（独立 git 仓，HEAD = `2ffd66b`），**待父会话收割**

## 0. 结论速览

| 项 | 结果 |
| --- | --- |
| 新仓 | `stratix-world/`，1026 个跟踪文件 / 634 个提交（632 个改写 + 2 个脚手架），`HEAD=2ffd66b` |
| 内容一致性 | 迁移面 **707/707 个文件 blob 逐字节相同**（`git ls-tree` 比对），内容零漂移 |
| 主仓删除 | **533** 个文件：`src/{electron,hud,world}` 三个目录（合同点名的范围，见 §5.1 / §9.3） |
| 主仓新增/改动 | `scripts/repo-split/world-face.mjs`、`scripts/sync-dev-fallback.mjs`、`scripts/dev.mjs`、`package.json`、`src/stratix-gateway/service/storage.ts`（G3 断边） |
| 主仓历史改写 | **未执行**（owner force-push 授权未到）⇒ 操作清单见 §6 |
| 契约文档 | 新仓 `README.md`（边界 + 契约）+ `AGENTS.md`（agent 硬边界）已写；CI 为**占位**（remote 未建，接线步骤写在文件头） |
| 验收 | 见 §8（typecheck / typecheck:tests / jest / build:backend 四道门的实测退出码） |

## 1. 决策与依据

### 1.1 为什么走方案 A（filter-repo 保历史）

`reports/design/repo-split/PLAN.md` 阶段 1 定的路线是「按路径切出 + 保留历史」。相比「复制文件 + 新起历史」，
filter-repo 的优势是**新仓的每个提交都带着旧仓的作者/时间/说明**，World 面的历史可追溯；
代价是**提交 SHA 全变**（这是主仓历史改写清单存在的原因，见 §6）。

### 1.2 为什么路径清单是 94 条而不是 SPEC 点名的 3 条

SPEC 写的是 `git filter-repo --path src/electron --path src/hud --path src/world`。
只切这 3 个目录会得到一个**装不起来**的仓：`src/app/main/main-entry.ts`（渲染侧组合根）用相对路径 import
约 50 个 `../../hud/*` 模块，主仓 `src/app/**` 里还有 220 处 import 边指向 World 面。

所以路径清单由**机器算**出来，而不是手挑：`scripts/repo-split/world-face.mjs`（本单新增）按仓里已有的
「构建面」口径（`tsconfig.build-backend.json` 里 `scripts/repo-split/backend-face.mjs` 生成的
`>>> repo-split build face (generated) <<<` 排除块）反推出 World 面：

- 根目录：`src/{electron,hud,world}` + `src/app/{main,dev,demo,fx}`；
- 附带：`src/app/services/{remote-store,session-history}`、`assets/`、`public/`；
- 根配置文件：`index.html`、`vite.config.ts`、`tsconfig.app.json`、`tsconfig.electron.json`、
  `electron.config.json`、`playwright.config.ts`；
- 以及**直接 import World 面**的文件（只算直接边，不做传递闭包 —— 传递闭包会把 gateway/core 也拖进来）。

产出 **94 条路径 / 752 个文件**。其中按 `scripts/repo-split/manifest.json` 的归属：**618 条属 stratix-world**、
26 条属 server（跨边界文件，见 §9）、2 条属 contracts（契约 shim）。

### 1.3 契约归属的两处澄清

- `src/world/objects/replay-priority.ts`、`src/world/appearance/building-composer-version.ts` 在 manifest 里是
  **contracts** 归属，但它们是 `@stratix/contracts` 的**兼容 shim**（本体早已下沉到契约包）。
  本单把它们随 `src/world/**` 一起迁到新仓，**没有**在 `packages/contracts/**` 里动任何东西（禁改路径）。
- `src/stratix-gateway/service/storage.ts` 曾 import `../../world/objects/replay-priority` —— 这是 server→World 的
  **运行时依赖边**（拆仓后会变成 server 仓里 MODULE_NOT_FOUND）。本单把该 import 换成契约包口径
  （`@stratix/contracts`），这是本单对 `src/stratix-gateway/**` 的**唯一**改动，且属于合同点名的
  「仅允许引用清理所必需的 import 行」。

## 2. 操作步骤（可复现）

```bash
# 0) 工具：git-filter-repo 未装时用 pip 落到临时目录（不要写 ~/.local）
pip install --target=/tmp/fr-tools git-filter-repo
export PATH="/tmp/fr-tools/bin:$PATH" PYTHONPATH=/tmp/fr-tools

# 1) 无本地硬链接的独立克隆（必须 --no-local，否则会拷到 alternates 里的旧对象）
git clone --no-local /home/hotjp/Work/stratix stratix-world-clone
cd stratix-world-clone

# 2) 按路径切出（94 条路径清单由 scripts/repo-split/world-face.mjs --paths 生成）
git filter-repo --path src/electron --path src/hud --path src/world ... --force
#    （--force 是因为 filter-repo 检测到目录不是全新克隆；本次操作在一次性克隆上进行）

# 3) 切完后 filter-repo 会移除 origin remote —— 新仓第一次推送前需要重新指向目标 remote
git remote add origin <stratix-world 仓地址>   # remote 未建，见 §7
```

要点：

- **`--no-local` 是必须的**：本地克隆默认走 hardlink/alternates，切出来的仓会指着源仓的对象库。
- **filter-repo 会顺手删掉 `origin`**（防止误推），新仓第一次推送前必须重新 `remote add`。
- **不能 amend**：切完历史后新仓的提交是重写产物，本单对它只做**追加**提交（脚手架 2 条），不动既有提交。

## 3. 迁移面与内容一致性证明

| 口径 | 数值 |
| --- | ---: |
| World 面（机器计算） | 752 个文件 |
| 实际随新仓迁出的文件 | 707 个 |
| 其中 blob sha **逐字节相同** | **707 / 707** |
| blob 不同 | 0 |

比对方式（两仓同一相对路径取 `git ls-tree -r` 的 objectname 相等）：

```bash
git -C <旧仓> ls-tree -r --format='%(objectname) %(path)' HEAD
git -C stratix-world ls-tree -r --format='%(objectname) %(path)' HEAD
```

⇒ **内容零漂移**：新仓里的每个文件与旧仓同路径文件是**同一个 blob**（sha1 相同），
差异只在提交图被重写（父提交变了 ⇒ commit sha 变）。

45 个文件的差额（World 面算到了、但没迁走）见 §9。

## 4. 旧 / 新 hash 对照

完整对照表见 **[`stratix-world-split-hashmap.md`](./stratix-world-split-hashmap.md)**（634 行，新仓 master 线逐条）。
数据源是 filter-repo 自己的权威产物 `stratix-world/.git/filter-repo/commit-map`（旧 SHA → 新 SHA），不是估算。

| 项 | 数值 |
| --- | ---: |
| 旧仓 master 线提交总数 | 3333 |
| 切到新仓后**改写**（有对应新 sha） | 632 |
| 切到新仓后**剪除**（`0000…`，内容不再落在任何新仓路径上） | 2701 |
| 新仓追加（新仓脚手架，无旧仓对应） | 2（`e47c531`、`2ffd66b`） |

剪除的 2701 条是「只改 server 侧、没碰 World 面」的提交 —— 它们的改动不属于新仓关注面，留给主仓历史。

## 5. 主仓侧改动

### 5.1 删除（533 个文件）

```bash
git rm -r src/electron src/hud src/world          # 533 个
```

**只删合同点名的这 3 个目录**。主仓里另有 52 个 `src/app/__tests__/*.test.ts` 也 import World 模块，
按「World 依赖用例随 World 走」的口径本该一起迁走，本单**没有**这么做，两个原因：

1. **合同扩展未获批**（§9.1）：删 `src/app/**` 超出合同点名的写范围，问询回执未到 ⇒ 按合同口径「不要硬写」。
2. **仓库自己的归属表说它们归 server**：`docs/repo-split/move-manifest.md`（由 `scripts/repo-split/manifest.json`
   同源生成）把 `src/app/__tests__/**` 判为 `server` 归属；其中 `cli-transport-dsh.test.ts` 还被
   `docs/agent-compat-matrix.md` 当作 dsh 能力的**证据引用**（仓内有「证据引用必须逐条存在」的守卫用例）。
   删掉它会让两个既有用例变红（实测），那是**我引入的回归**，不是拆仓的必然结果。

⇒ 这 52 个用例在主仓保留（跑在物化出来的 World 副本上），新仓也有一份（跑在它自己的树上）——
过渡期双跑，阶段 2 收敛。实测两侧都绿（§8）。

### 5.2 dev 回退（主仓保持可构建/可测）

主仓**仍有一层渲染侧组合根**（`src/app/main/main-entry.ts` 等）用相对路径 import World 模块，
按路径过滤无法把相对 import 改写成包名（那是 §阶段 2 的活）。因此主仓保留 PLAN 明确的
**「保留 dev 回退」**：`scripts/sync-dev-fallback.mjs` 把新仓的 World 面**物化**回主仓工作树
（原相对路径 ⇒ 相对 import 零改动即可解析），副本**不进 git**，逐份记来源路径与 blob sha。

- 物化范围：`src/{electron,hud,world}` 下 **286** 个非用例文件（用例归新仓所有；夹具/非测试辅助文件照常物化）。
- 跳过规则：`*.test.ts`（用例归新仓）、`*.spec.ts`（playwright 浏览器用例，见下）。
- 触发点：`scripts/dev.mjs` 在起前端**之前**自动跑一次；也可手动 `npm run sync:dev-fallback`；
  `package.json` 的 `pre*` 钩子让 `npm test` / `npm run typecheck` 等门禁**自动先物化**。
- 对端仓定位顺序：`--world <path>` → `STRATIX_WORLD_PATH` → `<本仓>/stratix-world` → `<本仓父目录>/stratix-world`。
- **不写任何 git 忽略规则**：物化副本以**未跟踪文件**留在工作树里（`git status` 会看到 `?? src/hud/` 等）。
  曾经试过写 `<common-dir>/info/exclude` 把它们藏起来，**已撤掉** —— 本仓有既有功能
  「派单写范围 × .gitignore 冲突预检」会读**仓库真实的忽略规则**，往里塞规则会让它的两个守卫用例
  （`task-deliverable-gitignore-preflight` / `task-precheck-shell-gitignore`）变假红（实测：加规则红、撤规则绿）。

> why 连 `*.spec.ts` 一起跳（实测踩到的坑）：
> 根 `tsconfig.json` 的 `exclude` 里有 `**/*.spec.ts`，但 `tsconfig.test.json` **覆盖**了 `exclude`
> ⇒ playwright 用例会落进主仓的「测试类型程序」。物化它们会把 playwright 用例拖进主仓类型门禁：
> 它们依赖 `DOM.Iterable`（`NodeListOf` 迭代），而 `DOM.Iterable` 是被**某个用例文件**间接拉进来的
> （jsdom → `@types/jsdom`）⇒ 用例一被跳过，`DOM.Iterable` 就掉出程序 ⇒ 同一个文件报 `TS2488`。
> 基线 `b4771343` 实测是绿的（`tsc -p tsconfig.test.json --noEmit` exit 0），本单一度把它弄红，
> 已按上面的规则修回。playwright 用例归新仓所有 ⇒ 直接不物化。

### 5.3 G3 断边（server → World 运行时依赖）

`src/stratix-gateway/service/storage.ts`：

```ts
// 时间线版本盖章（task-214 §10-2 · R3）：包/配方版本号随事件落库 —— 与 app 侧写口共用同一份合并实现。
// why 直接取契约包（@since 拆仓 G3 断边）：src/world/** 已物理出树到 stratix-world 仓，
//   server 侧不得再 import World 面的模块（会形成 server→world 的运行时依赖边，
//   拆仓后服务端直接 MODULE_NOT_FOUND）。本体早已下沉到 @stratix/contracts，
//   src/world/objects/replay-priority.ts 只是它的兼容 shim。
import { withTimelineVersionFields } from '@stratix/contracts';
```

server → World 的其余 import 边共 203 条，其中**生产代码**只有这 1 条；其余是类型边 / 测试边。

## 6. 待 owner 决策：主仓历史改写清单（**本单未执行**）

SPEC 明确：主仓侧历史改写（反向 filter-repo）**不在本单做**，需要 owner 的 force-push 授权。
下面是操作清单，供 owner 决策；**在拿到授权前不要执行**。

```bash
# 步骤 0 —— 前置（全部满足才动）
#   a) owner 书面批准 force-push（会重写所有 ref，影响所有克隆）
#   b) 先做全量镜像备份：git clone --mirror <remote> stratix-mirror-backup.git
#   c) 登记当前所有 refs：git -C stratix-mirror-backup.git show-ref > refs-before.txt
#   d) 通知协作者：本操作后必须重新克隆，旧克隆的本地提交会丢

# 步骤 1 —— 在一次性镜像克隆上做反向过滤（删掉 World 面的历史内容）
git clone --mirror <remote> stratix-mirror.git
cd stratix-mirror.git
git filter-repo --invert-paths \
  --path src/electron --path src/hud --path src/world \
  --path src/app/__tests__/<52 个用例文件，逐个列出> \
  --force
# 注意：--invert-paths 会把这些路径在**全部历史**里的内容删掉；
#       仓库里还有 632 条提交在别处引用过它们的内容 ⇒ 新旧历史会出现「内容被抽走」的分叉，
#       属预期（这就是 force-push 的代价）。

# 步骤 2 —— 校验
#   a) git filter-repo 自带 commit-map（新旧 sha 对照）存档
#   b) 重新克隆 → npm ci → 门禁三连（typecheck / eslint src / jest）必须绿
#   c) 核对：git log --stat 里不应再有 src/{electron,hud,world} 的历史改动

# 步骤 3 —— 推送（需 owner 授权）
git push --force --mirror origin

# 步骤 4 —— 回滚
#   用步骤 0 的镜像备份恢复 refs：git push --force --mirror <remote> refs-before.txt 对应的备份
```

**本单没有执行上面任何一步**，主仓历史仍是 `b4771343` 线。

## 7. 新仓契约文档与 CI

| 文件 | 内容 |
| --- | --- |
| `stratix-world/README.md` | 内容清单、边界契约表（真相在 server / 写走 `HudCommand` / 全量快照覆盖 / SQLite 不碰）、world-sync 版本矩阵（v1–v3，N 与 N-1 支持窗口）、本地开发三步、历史说明 |
| `stratix-world/AGENTS.md` | agent 在新仓的 5 条硬边界（不引 server 内部实现 / 不碰 SQLite / 不裁决状态 / 不复制契约 / 不生产打包 server）、工作纪律、目录图、契约面表格（contracts → server → World 的变更顺序）、交付前检查单 |
| `stratix-world/.github/workflows/ci.yml` | **占位**：remote 尚未创建，接线步骤写在文件头（checkout 新仓 + checkout server 仓 → 跑 `sync:dev-fallback` → typecheck → jest） |

`stratix-world/scripts/sync-dev-fallback.mjs`（新仓内）：把 **server 侧**模块物化到新仓工作树（不进 git），
让新仓能独立跑 tsc / jest。物化清单来源是新仓自己的 `git ls-files`（**git 是归属的唯一事实源**），
沿 World 源码的相对 import / 动态 import 边求运行时闭包，并额外纳入全部 `*.d.ts`
（ambient 声明没有 import 边，例如 `src/app/dev/global.d.ts` 声明 `*.css?inline`）。

## 8. 验收证据

命令与退出码见 `reports/weak-model/task_1797772826468_8.md` §验收（同一批实测，两侧各一份）。

## 9. 已知缺口与偏差（如实记录）

1. **合同扩展未获批**：本单需要把主仓的渲染侧组合根（`src/app/**`、24 个 client service、`index.html`、
   `vite.config.ts` 等）一并迁走才能让主仓成为纯 server 仓。这超出合同点名的写范围，已按合同问询流程
   写入 `.stratix-scratch/contract-question.json`（32 条请求路径）。**30 分钟内未收到回执**
   ⇒ 按合同口径「不要硬写」，本单**没有**做这些删除，改为保留 PLAN 明确的「dev 回退」路径（§5.2）。
   ⇒ 代价：主仓工作树里存在 286 份**未跟踪**的 World 副本（dev 产物，不进 git，`git status` 里会看到
   `?? src/electron/`、`?? src/hud/`、`?? src/world/` —— 它们落在合同点名的路径前缀内，且**不在任何提交里**）；
   物化清单落在 `scripts/repo-split/dev-fallback-manifest.json`（生成物，未跟踪）；
   新仓与主仓**暂时都有** `src/app/**`（过渡期双份，阶段 2 收敛）。
   ⇒ 门禁自愈：`package.json` 给 `typecheck` / `typecheck:tests` / `typecheck:app` / `test` /
   `build:frontend` / `build:electron` 加了 `pre*` 钩子，先物化再跑 ⇒ 全新克隆只要旁边有 stratix-world 仓，
   `npm test` / `npm run typecheck` 就能直接跑通（不需要人工先跑同步脚本）。
2. **45 个文件只算进 World 面、未迁走**：`e2e-tests/**` 与 `reports/ui-ab/**` 下的取证/压测辅助脚本
   （它们直接 import World 代码，但不在构建面与测试面内）。它们仍留在主仓，不影响任何门禁；
   新仓要独立跑 e2e 时需要再迁一轮（`--path` 追加即可，本轮未做以免重跑 634 个提交的重写）。
3. **52 个 `src/app/__tests__` 用例在两侧都存在**：它们 import World 模块，按「World 依赖用例随 World 走」
   的口径应只留在新仓；但它们在仓库自己的归属表里是 **server**，且被 `docs/agent-compat-matrix.md`
   当作证据引用 ⇒ 本单**保留在主仓**（§5.1）。新仓也有一份（过渡期双跑）。
4. **主仓依赖未裁剪**：`package.json` 里 `phaser` / `dompurify` / `marked` / `electron` 等仍是 dev 回退所需
   ⇒ 本单只**新增**了 `sync:dev-fallback` 脚本项，没有删依赖。依赖裁剪属于阶段 2（等 §9.1 的合同扩展获批）。
5. **`grep` 口径**：`git ls-files | grep -l "src/electron\|src/hud\|src/world"` 在主仓仍有命中
   （636 个文件），其中 **466 个在 `reports/**`、72 个在 `docs/**`（散文与历史记录）**，
   源码侧命中集中在 `src/core/**`、`src/stratix-gateway/**`、`packages/**`（多为**禁改路径**里的
   注释/类型名/路径常量）与 `scripts/**`。**真正的运行时 import 边**已经断干净：
   server → World 的生产 import 边从 1 条降到 **0 条**（§5.3）。
6. **CI 未接远端**：新仓的 remote 尚未创建，`.github/workflows/ci.yml` 是占位（§7）。
