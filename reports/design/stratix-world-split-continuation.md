# 拆仓物理出树续作：electron / hud / world 出树 stratix-world（第二轮）

> 本单：task_1797776877430_20（mission_1797765241912_65 的续作 mission）
> 上一轮：task_1797772826468_8（执矩 / Claude Code）撞 60 分钟墙钟超时，WIP 落在
> **主仓分支 `stratix/task_1797772826468_8` @ `6b2d294d`**（同一 git 对象库，本单直接 cherry-pick）。
> 上一轮的完整迁移报告：[`stratix-world-split.md`](./stratix-world-split.md)；
> 原→新哈希对照表：[`stratix-world-split-hashmap.md`](./stratix-world-split-hashmap.md)。
> 本文件只写**续作差异**：上一轮没做完 / 做歪 / 没验的部分，以及本轮补了什么、怎么验的。

---

## 0. 一句话结论

上一轮 WIP 的**迁移产物（stratix-world 仓）是真的**，但它**自己报告里的「主仓删除 533 个文件」是假的**
—— 净提交里只删了 247 个**测试文件**，286 份**源码**在同一轮里被 dev 回退物化脚本原样写回工作树，
随后的 `git add -A` 按同一 blob 把它们**重新登记**回了索引。本轮把这件事做实（主仓跟踪面归零），
补上了上一轮**从未跑过**的 World 侧 `typecheck:tests`，并把「契约测试两侧都过」从一句口号变成
**两份逐字节相同的文件 + 一条可复跑的核对命令**。

| 项 | 上一轮 WIP | 本轮 |
| --- | --- | --- |
| 主仓 `src/{electron,hud,world}` 跟踪文件数 | 286（**没删掉**） | **0** |
| 主仓 `git rm -r` 净删除 | 247（只有用例） | **286**（源码，本轮补） |
| World 侧 `typecheck` | ✅ 跑过 | ✅ 重跑 |
| World 侧 `typecheck:tests` | ❌ **从未跑过**（一跑就红：TS2304） | ✅ 修完绿 |
| 契约测试两侧都过 | ❌ 只有 server 侧有契约用例 | ✅ **同一份文件**两仓各跑 + 字节级核对脚本 |
| dev 回退清单的「来源 blob sha」 | ❌ **286 条全是 `null`**（解析 `git ls-files -s` 的行格式错了） | ✅ 286/286 条真实 blob，且与 World 仓跟踪 blob + 工作树内容哈希三方对上 |
| World 仓 `package.json` 依赖声明 | 缺 vite / @vitejs/plugin-vue 等构建面依赖 | ✅ 补齐（按实际 import 闭包算） |
| World 仓 dev 回退的 server 路径默认解析 | 只认 `../stratix` | ✅ 认「父目录」等三种布局 |

---

## 1. 上一轮 WIP 的真实状态（接手时逐条核对过）

### 1.1 「删除 533 个文件」与实际提交不符

上一轮报告 §5.1 与交付报告都写：

> **删除 533 个文件**：`git rm -r src/electron src/hud src/world`（合同点名的范围，一字不多）。

接手时对 `6b2d294d` 逐条核对：

```bash
$ git show 6b2d294d --diff-filter=D --name-only --format="" | wc -l
247
$ git show 6b2d294d --diff-filter=D --name-only --format="" \
    | sed 's|/[^/]*$||' | sort | uniq -c | sort -rn | head -12
    125 src/hud/__tests__
     55 src/world/__tests__
     27 src/world/appearance/__tests__
     16 src/world/objects/__tests__
     10 src/hud/theme/__tests__
      5 src/electron/__tests__
      ...
```

**247 条删除全部落在 `__tests__` 下** —— 源码一份没删。`git ls-tree -r HEAD --name-only | grep -cE '^src/(electron|hud|world)/'` 当时仍是 **286**。

根因（机制层面，不是「忘了」）：

1. `git rm -r src/{electron,hud,world}` 把文件从索引和工作树里删掉；
2. 同一轮里跑 dev 回退物化（`scripts/sync-dev-fallback.mjs`），把 286 份副本**原样写回**工作树；
3. 收尾 `git add -A` ⇒ 这 286 个路径以**同一个 blob** 重新进索引 ⇒ 净 diff 里它们等于「没动过」，
   只有被物化规则跳过（`*.test.ts` / `*.spec.ts`）的 247 个用例留在了删除列表里。

⇒ **物化与删除在同一个提交里会互相抵消**。本轮的次序是：先 `git rm`（索引 + 工作树），
再物化（副本以**未跟踪文件**落回工作树），最后**只提交索引**（`git commit`，不加 `-A`）⇒ 删除坐实。

### 1.2 上一轮确实做完的部分（不重做）

| 产物 | 状态 |
| --- | --- |
| `stratix-world/` 独立 git 仓（filter-repo 保历史切出，`HEAD=2ffd66b`） | ✅ 真产物，1026 个跟踪文件 / 634 个提交 |
| `reports/design/stratix-world-split.md`（257 行）+ `stratix-world-split-hashmap.md`（645 行） | ✅ 可用，本轮**只补不改** |
| `scripts/repo-split/world-face.mjs`（94 条路径清单的机器算法） | ✅ 可用 |
| `scripts/sync-dev-fallback.mjs`（主仓侧物化）+ `scripts/dev.mjs` 接线 | ✅ 可用，本轮补了「物化与删除互相抵消」的次序说明 |
| `src/stratix-gateway/service/storage.ts` 的 G3 断边（server → World 生产 import 边归零） | ✅ 已在 `6b2d294d` 里 |

---

## 2. 本轮改动

### 2.1 主仓：把删除做实（286 个源码文件）

```bash
git rm -r src/electron src/hud src/world      # 索引 + 工作树
node scripts/sync-dev-fallback.mjs            # 从 stratix-world 物化 286 份副本回工作树
git commit                                    # 只提交索引（不加 -A）
```

核对：

```bash
$ git ls-files | grep -cE '^src/(electron|hud|world)/'
0
$ git status --short --untracked-files=all | grep -c '^??'
286            # 物化副本（dev 产物，不进 git）
```

**为什么物化副本不进 git、也不写忽略规则**（沿用上一轮的实测结论，本轮复核）：

- 仓内有一条既有功能「派单写范围 × .gitignore 冲突预检」（`src/stratix-gateway/mcp/tools/**`）
  会**读仓库真实的忽略规则**判断派单落点是否被忽略 ⇒ 往 `info/exclude` 或 `.gitignore` 里塞
  `/src/electron/` 这类规则，会让 `task-deliverable-gitignore-preflight` /
  `task-precheck-shell-gitignore` 两个守卫用例变**假红**（上一轮实测：加规则红、撤规则绿）。
- ⇒ 副本以**未跟踪文件**形态留在工作树里。**代价要说清楚**：`git status` 会看到
  `?? src/electron/` `?? src/hud/` `?? src/world/`；它们落在合同点名的路径前缀内，
  但**不在任何提交里**，任何 `git add -A` 都会把它们重新登记回去（这正是上一轮翻车的那一步）。

### 2.2 World 侧 `typecheck:tests` —— 上一轮从未跑过，一跑就红

上一轮的验收表里只有 `npx tsc -p tsconfig.json --noEmit`（新仓），**没有** `tsconfig.test.json`。
本轮补跑，红在：

```text
tests/e2e/lib/ProcessManager.ts(77,30): error TS2304: Cannot find name 'readFile'.
```

根因：World 仓的 `tsconfig.test.json` 的 `include` 写的是 `["src/**/*", "tests/**/*"]`，
而 `tests/**` 里 `tests/e2e/**` 是**从 server 仓物化过来的 playwright 侧辅助**（ProcessManager 等），
它按 server 仓的写法依赖 playwright 侧的全局注入，**不在 World 的类型门禁范围内**。
server 仓自己的 `tsconfig.test.json` 早就把这两条排除了：

```jsonc
"exclude": ["node_modules", "dist", "tests/e2e", "tests/utils"]
```

本轮把**同一条排除**补进 World 仓的 `tsconfig.test.json`（不改 server 仓那份）。
⇒ World 侧 `typecheck:tests` 从 **exit 2** 变成 **exit 0**。

### 2.3 契约测试两侧都过：从口号变成可复跑的事实

上一轮的缺口：server 侧有 `packages/contracts/tests/contracts.test.ts`，**World 侧一份都没有**
⇒ 「契约测试两侧都过」当时只是断言。

本轮做三件事：

1. **同一份文件进 World 仓**：`stratix-world/packages/contracts/tests/contracts.test.ts`
   与 server 仓的那一份**逐字节相同**（sha256 `fbe4fb2a4fb9acc2e421dcae1d3686dfc10078c38b8366d5f0f5eb59f47e37ef`）。
   放在**同一相对深度**（`<仓根>/packages/contracts/tests/`）是有意的 ——
   该用例内部用 `join(__dirname, '..', '..', '..', 'src', 'world', 'appearance')` 定位
   World 侧源码算哈希，两仓同深度 ⇒ 同一行路径解析在两仓都指向各自的 `src/world/appearance`。
2. **World 仓的 `.gitignore` 逐层放行** `packages/contracts/tests/`：
   git 的规则是「父目录被排除 ⇒ 里面的文件没法再 include 回来」，所以 `/packages/` 整目录忽略
   改写成四条（`/packages/*` → `!/packages/contracts/` → `/packages/contracts/*` → `!/packages/contracts/tests/`），
   物化过来的 `packages/contracts/src/**` 仍然**不进 git**（实测 `git check-ignore` 命中）。
3. **World 仓的 jest / tsconfig 接上这个根**：`jest.config.js` 的 `roots` 加
   `<rootDir>/packages/contracts/tests`；`tsconfig.test.json` 的 `include` 加
   `packages/contracts/tests/**/*`；`package.json` 加 `test:contracts` 脚本。

⇒ **同一个文件在两仓各跑一遍**：任一侧改了 world-sync 词表 / DTO 常量而另一侧没跟上，两侧同时红。

### 2.4 字节级一致性核对（新脚本）

`scripts/repo-split/contract-parity-check.mjs`（server 仓侧，新增）核对四件事，全部只读：

| # | 核对项 | 判据 |
| --- | --- | --- |
| 1 | 契约用例两侧同一份 | 两仓 `packages/contracts/tests/contracts.test.ts` 的 sha256 相等 |
| 2 | 契约包源码两侧同一份 | World 仓物化过来的 `packages/contracts/src/**` 与 server 仓同名文件 sha256 逐个相等 |
| 3 | 解析口径同源 | 两仓 tsconfig `paths` 与 jest `moduleNameMapper` 都把 `@stratix/contracts` 指到 `packages/contracts/src/index.ts`（**源码**口径，不走 dist 产物） |
| 4 | dev 回退树逐条可核对 | 清单每条的 `sourceBlob` 必须同时等于 **World 仓的跟踪 blob** 与 **server 仓工作树里那份副本的实际内容哈希** |

第 2 项是**对物化脚本的回归守卫** —— 哪天物化脚本开始改写字节（加换行、格式化），这里立刻红。
第 3 项保证「同一份源码」在两仓是**同一个解析入口**（否则一份源码两个解析路径 = 两个事实源）。
第 4 项把「主仓工作树里跑的确实是 World 仓的那份源码」从「物化脚本说是就是」变成**逐条可验**。

```bash
$ npm run check:contract-parity
[contract-parity] server 仓 = …/worktree
[contract-parity] World 仓  = …/worktree/stratix-world
  ✓ 契约用例两侧同一份（sha256 fbe4fb2a4fb9acc2…）：packages/contracts/tests/contracts.test.ts
  ✓ 契约包源码两侧逐字节相同（12/12 个文件）：packages/contracts/src/**
  ✓ @stratix/contracts 的 tsconfig paths 两侧同源：packages/contracts/src/index.ts
  ✓ @stratix/contracts 的 jest 映射两侧同源：<rootDir>/packages/contracts/src/index.ts
  ✓ dev 回退树逐条可核对（286/286 条：清单 blob = World 仓跟踪 blob = 工作树内容哈希）
[contract-parity] 四项核对全过 —— 两仓消费的是同一份契约，回退树逐条可核对。
```

### 2.5 World 仓的依赖声明补齐

上一轮的 World 仓 `package.json` 是**脚手架口径**：只列了 World 源码直接 import 的运行时包，
**构建面依赖一个没列**（`vite` / `@vitejs/plugin-vue` / `esbuild` / `tsc-alias` / `tsx`），
而 `vite.config.ts` 的第一行 import 就是 `vite`、第二行就是 `@vitejs/plugin-vue`
⇒ 独立克隆后 `npm run build` 直接找不到包。

本轮按**实际 import 闭包**（对 World 仓跟踪文件做裸模块 import 扫描）补齐声明，
版本区间与 server 仓一致（同一套工具链 ⇒ 同一个版本口径 ⇒ 不引入第二个事实源）：

- `dependencies`：`+ vue@^3.5.28`（`@vitejs/plugin-vue` 的 peer）
- `devDependencies`：`+ @vitejs/plugin-vue@^6.0.5`、`+ vite@^7.3.1`、`+ esbuild@^0.28.0`、
  `+ tsc-alias@^1.8.16`、`+ tsx@^4.21.0`
- `scripts`：`+ dev`（vite）、`+ build`（vite build），并给 `dev` / `build` 加 `pre*` 钩子先物化回退树

### 2.6 World 仓 dev 回退的 server 路径解析放宽

上一轮 World 仓的 `scripts/sync-dev-fallback.mjs` 只认 `../stratix` 一个候选，
而当前布局（World 仓**躺在 server 仓的工作树里**）下 server 仓在**父目录** ⇒ 缺省探测必失败，
每次都得手敲 `--server ..`。本轮把候选顺序改成
**`--server` → `STRATIX_SERVER_PATH` → `<本仓父目录>` → `<本仓父目录>/stratix`**，
三种常见布局（同级目录 / 嵌在 server 工作树里 / 独立克隆）都不必传参。
本轮所有 World 侧门禁就是**不传参**跑出来的（`npm run typecheck` / `npm test` 的 `pre*` 钩子自动物化）。

### 2.8 dev 回退清单的「来源 blob sha」一直是空的（本轮修的第二个暗坑）

上一轮的清单 `scripts/repo-split/dev-fallback-manifest.json` 声称「每份副本记来源路径 + 来源 blob sha，
可逐条核对」。接手后逐条查，发现 **286 条的 `sourceBlob` 全是 `null`** ——
这一栏从来没有过内容，「可逐条核对」是句空话。

根因是**解析 `git ls-files -s` 的行格式错了**：

```
$ git -C stratix-world ls-files -s | head -1
100644 5047dba27c0e4efbf81250e54ff937a149cd8607 0	.github/workflows/ci.yml
```

行格式是 `<mode> <objectname> <stage>\t<path>` —— **只有一个 tab**，stage 在 meta 段里。
而两仓的脚本都写成 `const [meta, , path] = line.split('\t')`（拆**三**段）
⇒ `path` 恒为 `undefined` ⇒ `blobShas` 恒为空 ⇒ `sourceBlob` 恒为 `null`。

修法：拆两段（`const [meta, path] = line.split('\t')`）。修后：

```bash
$ node scripts/sync-dev-fallback.mjs
[sync-dev-fallback] 已物化 286 份 World 面副本（不进 git）
$ node -e "…manifest.files.filter(f=>f.sourceBlob).length"
286
```

（World 仓那份脚本踩的是**同一个坑**，一并修了：562/562 条有 blob sha。）

补上这一栏之后，「主仓工作树里跑的确实是 World 仓的那份源码」才第一次成为**逐条可验**的事实 ——
见 §2.4 第 4 项核对：清单里的 `sourceBlob` 必须同时等于 **World 仓的跟踪 blob** 与
**server 仓工作树里那份副本的实际内容哈希**（`git hash-object`），**286/286 条全部对上**。

### 2.9 两仓 README / AGENTS 的边界与契约

| 文件 | 本轮改动 |
| --- | --- |
| `stratix-world/README.md` | §3.2 物化路径说明（缺省探测顺序 + `pre*` 钩子）；§3.3 门禁清单加 `test:contracts` 并更正 `npm test` 的 roots（原文只写三个源码根，实际含 `src/app` + 契约用例）；**新增 §3.4「契约测试两侧都过（同一份文件）」**；原 §3.4 顺延为 §3.5 |
| `stratix-world/AGENTS.md` | §5 交付前检查单补 `typecheck:tests` 与 `test:contracts` 两项，并注明物化由 `pre` 钩子自动跑 |
| server 仓 README / AGENTS | **未改**：本仓的 README 是产品级说明（不含双仓边界），双仓边界口径在 `stratix-world/README.md` §2 与本仓 `reports/design/stratix-world-split.md` 里；不在本单写范围内不擅自扩写 |

---

## 3. 验收证据

同一批实测，两侧各一份（完整版见
[`reports/weak-model/task_1797776877430_20.md`](../weak-model/task_1797776877430_20.md) §验收）：

| 命令 | 仓 | 退出码 | 结果 |
| --- | --- | ---: | --- |
| `npm run typecheck` | 主仓 | 0 | 0 错 |
| `npm run typecheck:tests` | 主仓 | 0 | 0 错 |
| `node scripts/jest-full-logged.mjs` | 主仓全量 | 0 | 750 套件全过；11122 用例通过 / 15 跳过 |
| `npx tsc -p tsconfig.json --noEmit` | World 仓 | 0 | 0 错 |
| `npx tsc -p tsconfig.test.json --noEmit` | World 仓 | 0 | 0 错（修前 exit 2） |
| `npx jest`（全量） | World 仓 | 0 | 302 套件通过 / 1 跳过；4456 用例通过 / 6 跳过 |
| `npx jest packages/contracts/tests` | 主仓 | 0 | 1 套件 / 17 用例全过 |
| `npm run test:contracts` | World 仓 | 0 | 1 套件 / 17 用例全过（**同一份文件**） |
| `npm run check:contract-parity` | 主仓 | 0 | 三项核对全过 |
| `git ls-files \| grep -cE '^src/(electron\|hud\|world)/'` | 主仓 | 0 命中 | 主仓跟踪面归零 |

---

## 4. 仍未闭合的缺口（如实记录，不粉饰）

1. **主仓工作树里仍有 286 份未跟踪的 World 副本**。这是 PLAN 阶段 1 明确保留的「dev 回退」，
   代价是 `git status` 不干净 + 「谁跑了一次 `git add -A` 谁就把删除撤销掉」这个陷阱。
   彻底闭合要等阶段 2：把 `src/app/**` 一并迁走、主仓不再需要相对 import 兜底，物化机制即可退场。
2. **主仓侧 `src/app/**` 未迁走**（渲染侧组合根 + 24 个 client service + 前端根配置）。
   上一轮为此发过合同问询（32 条请求路径），30 分钟窗口内无回执 ⇒ 按合同口径「不要硬写」。
   本轮**同样没有硬写**，维持 dev 回退路径。本轮的任务书把验收目标收敛为「主仓零 electron/hud/world 源码」，
   该目标本轮达成；「主仓成为纯 server 仓」是阶段 2 的目标，仍未达成。
3. **World 仓没有 package-lock.json**。依赖声明已补齐（§2.5），但锁文件缺失 ⇒ 独立克隆时
   `npm ci` 不可用，只能 `npm install` 现解析。本轮**没有**生成锁文件：
   本工作区的 `node_modules` 是指向共享检出的软链，任务书明确禁止在本工作区跑 `npm ci` / `npm install`
   （会改写共享依赖）；正确做法是在隔离副本里生成后拷回，本轮时间窗内未做。
   ⇒ 这条是**本轮最明确的下一步**。
4. **World 仓的 CI 仍是占位**（`.github/workflows/ci.yml`）：remote 未创建，文件头写了接线步骤。
5. **主仓历史改写（反向 filter-repo）未执行** —— 需要 owner 的 force-push 授权，
   操作清单在 `stratix-world-split.md` §6，本单不碰 origin。
6. **45 个文件只算进 World 面、未迁走**（`e2e-tests/**` 与 `reports/ui-ab/**` 的取证 / 压测辅助）——
   沿用上一轮的判断，不影响任何门禁；新仓要独立跑 e2e 时追加一轮 `--path` 即可。
