# known-red 基线设计稿 —— 真实场景复评与实现判据

> 单号：mission_1797682462766_42（设计步 · **纯设计、零代码改动**）
> 执行：执矩 · task_1798237789975_10 · 2026-12-26
> 基点：`edb41c1b`（= 本单开工时的 `master` / `origin/master`）
> 写范围：`docs/designs/`、`reports/weak-model/`（**未写任何 `src/` / `packages/` 文件**）
> 术语按 `docs/UBIQUITOUS-LANGUAGE.md`；门禁术语按「门禁（G1–G5）/ 验收命令 / 写范围 / 基点 / 交付门禁 G2」。

---

## 0. 结论（三选一）

> **结论 = 降级为别的单**（拆两单，见 §5）；**known-red 声明机制本身挂起**（触发条件写死，见 §7）。

一句话理由：复评下来，当前**没有**一条「worker 侧真环境红」同时满足「①尚存 ②不能被现有机制归类 ③值得用一套新机制兜」；
唯一尚存且可复现的那条真环境红（**dev 回退物化缺失 ⇒ 裸 `npx jest` 三套件 11 例红**）在性质上**不是「已知红线」，而是「验收环境不完整」** ——
它的正确解法是**补环境自持**（让门禁自己带上 world 路径 / 自己物化），**不是**加一层「按单豁免红线」的机制。
把前者做成后者，等于把「环境没备齐」固化成「这条线永远可以红」⇒ 与本仓「判不了也要留痕、红线零放宽」的纪律相反。

| 三选一 | 裁决 | 理由摘要 |
|---|---|---|
| 实现 | ❌ 否 | 场景清单里剩下的红没有一条是「需要新机制才能豁免」的（§3） |
| 挂起 | ✅（仅对 known-red 机制本体） | 触发条件写死在 §7，四条全中才开实现单 |
| **降级为别的单** | ✅ **本单的正式结论** | 残余场景归入「验收环境自持」单（§5 单 A），known-red 机制归入挂起（§5 单 B） |

**给父会话的一句话**：本单不开实现单；若父会话认同「残余红是环境缺口」，请开**单 A（验收环境自持）**；
单 B（known-red 声明机制）等 §7 的四条触发条件全部满足再开。

---

## 1. 读过的面（每读完一个文件一行笔记）

> brief 点名的三个面 + 裁决链上必须读的面。**结论先行**：brief 说的「验证判定与 exit code 裁决面」**不在**
> `src/stratix-gateway/service/task-execution.ts`——那个文件零 `verification` / 零 `exitCode`，它只做 service 侧
> transport 工厂与执行环接线；真正的裁决面在 `src/app/services/task-delivery-node.ts`。

| # | 面 | 笔记 |
|---|---|---|
| 1 | `src/stratix-gateway/service/task-execution.ts`（822 行） | **不含任何验证判定**：只做 service 侧 transport 工厂（`createNodeCliTransportFactory`）、adapter 选项解析、组合根装配。裁决不在这里。 |
| 2 | `src/app/services/task-delivery-node.ts`（交付门禁 G2 本体） | **真正的 exit code 裁决面**：`:1683-1690` 判 `failureCode='verification_failed'`（合同命令条数不符，或任一记录 `exitCode≠0 \|\| timedOut`，判定口径取**复跑**结果 `:1156`）；`:1713` 类型耦合扫追加命令；`:1752` 起基线漂移复核。 |
| 3 | `src/app/services/delivery-gate-service.ts`（门禁管线 · 第二条面） | 独立于 G2 的**另一条门禁面**（task-service `:7475` `deps.deliveryGate ?? runNodeDeliveryGate`，fire-and-forget，裁决与返修在管线里）。它**在 bwrap 沙箱内跑命令**（只读根 + 最小可写集），且**自带 `STRATIX_WORLD_PATH` 注入**（`:32-45`、`:835`，源 `src/app/services/world-path.ts`）。 |
| 4 | `src/app/services/task-delivery-base-stale.ts` / `-node.ts` | 基线漂移复核的契约与实现：`base_stale_resolved` / `base_stale_excluded` / `base_stale_unavailable` / `disk_short`；复核 = 并上集成分支后**再真跑一遍**合同命令 + 耦合扫（并基线复跑通过 ⇒ 不判 failed）。 |
| 5 | `src/app/services/task-delivery-whitespace.ts` + `task-delivery-node.ts:1240-1296` | 已存在一条**合同级窄豁免**先例：内置空白检查的 `whitespaceExemptPaths` —— 判罚集合被豁免摘空 ⇒ `exitCode` 改 0（`:1294`），stdout/stderr 原文留档。 |
| 6 | `packages/task-engine/src/types.ts`（`TaskDeliveryContract`） | 合同面已有**四张豁免/登记表**：`allowLargeFiles` / `nodeModulesDependency` / `whitespaceExemptPaths` / `presetPaths` —— 任何「per-task 声明」机制都该照这条先例长（挂合同、派单面零副作用校验、G2 侧按声明裁决 + 留痕）。 |
| 7 | `packages/task-engine/src/run-policy.ts` | 合同 → run tool policy / MCP grant 的**纯推导**面（验收命令清单原样进 policy）；驱动协议侧没有独立的「verification 段」，验收命令只在合同与运行面流转。 |
| 8 | `src/app/services/cli-transport/sandbox-whitelist.ts` | 沙箱只读收口的**唯一**白名单构造：工作区 + node_modules 实体路径 + git 目录 + 执行目录 + `/tmp` + HOME 缓存（`~/.npm` 等）+ 附加可写仓。**白名单里没有「dev 回退物化树」**（物化树写在 worktree 内，已在白名单内，问题是它**还没被物化**）。 |
| 9 | `src/app/services/cli-transport/pid-namespace-command.ts` | bwrap argv：`--ro-bind / /` + 白名单逐个 `--bind`；**不 `--unshare-net`** ⇒ 端口可绑（vite watcher 的网络面不是问题源）。 |
| 10 | `src/app/services/task-execution-environment.ts` | 门禁命令 env 的收敛口径：屏蔽 `STRATIX_DATA_DIR`/`DATA_DIR`/`PORT`…；**`STRATIX_WORLD_PATH` 不在屏蔽表** ⇒ 可透传（生产靠 systemd drop-in 钉住）。 |
| 11 | `scripts/sync-dev-fallback.mjs` + `package.json` 的 `pretypecheck`/`pretypecheck:tests`/`pretest` | **dev 回退物化**机制：从 stratix-world 仓把 `src/{electron,hud,world,spike,app}` + `vite.config.ts` + `index.html` + `vendor/pixelfx` + `assets/fx` 复制进本仓工作树（**未跟踪**）。**只挂在 npm pre-hook 上** ⇒ 裸 `npx jest` 不会触发。 |
| 12 | `scripts/jest-full-logged.mjs:69-75` | 标准全量门禁的 **5 条 `testPathIgnorePatterns`**：`/node_modules/`、`/dist/`、`/tests/texture-management/`、`mcp/__tests__/character-edit`、`sandbox-whitelist`（后两条注释写「恒假红（环境问题，非回归）」）。 |
| 13 | `src/stratix-gateway/mcp/tools/task.ts:1915-2030`（`runBaselinePreflight` / `preflightVerificationCommands`） | **已有的「基线」机制**：派单前在 `base_ref` 的临时 worktree 实跑**快速档**验收命令（typecheck/tsc/eslint），红 ⇒ **零副作用拒派**（`invalid_arguments`，`details.reason=baseline_verification_failed`）。jest / npm test / build 默认不实跑（fast 档）。 |
| 14 | `src/app/services/task-workspace-lifecycle-node.ts:784`（`prepareWorktreeIgnoredFiles`） | 任务 worktree 准备 = node_modules 软链 + `.worktreeinclude` 小文件复制；**不物化 dev 回退树**（物化靠 npm pre-hook）。 |

---

## 2. 现状证据（实测）

### 2.1 门禁**不在** worker 沙箱里跑（brief 前提的一处更正）

worker 的执行体在 bwrap 只读根里（`sandbox-whitelist.ts`），但**交付门禁 G2 的验收命令是在 service 进程里、
以任务 worktree 为 cwd 直接 `exec` 的**（`task-delivery-node.ts:1080-1120` 的 `runVerificationCommand` ⇒ `child_process.exec`，
不经 bwrap）。⇒ 结论：

> **「worker 沙箱里的真环境红」本身不会把交付判死**（worker 在沙箱里跑红的是它自己的自验，不进裁决）；
> 真正能判死交付的，是**任务 worktree 这个文件系统现场**与主检出的差异（worker 沙箱只读根不是判红的那一面）。

本单开头的工作区恰好就是**任务 worktree 形态**（`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/<id>/worktree`），
且其 shell 就在一层 bwrap 只读根沙箱里（`/proc/self/mountinfo`：根 `ro`，可写洞 = worktree / 共享 node_modules / git 目录 /
执行目录 / `/tmp` / `~/.npm`）⇒ **本单的实测读数可以直接当作「worker 侧环境读数」**。

### 2.2 实测：任务 worktree 缺 dev 回退物化 ⇒ **裸 `npx jest` 必红**

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npx jest tests/asset-pipeline --maxWorkers=1
FAIL tests/asset-pipeline/vite-watch-ignores.test.ts
FAIL tests/asset-pipeline/fx-dual-route-consistency.test.ts
FAIL tests/asset-pipeline/fx-dev-snapshot.test.ts
Test Suites: 3 failed, 3 passed, 6 total
Tests:       11 failed, 7 skipped, 22 passed, 40 total
```

红因（逐字）：

```
src/app/fx/fx-code-pixelfx.ts:34:50 - error TS2307: Cannot find module '../../world/objects/code-fx-layer'
tests/asset-pipeline/fx-dev-snapshot.test.ts:20:35 - error TS2307: Cannot find module '../../src/world/appearance/fx-sources.generated'
tests/asset-pipeline/fx-dev-snapshot.test.ts:24:8  - error TS2307: Cannot find module '../../src/world/appearance/fx-variants'
[vite watch 探针] vite.config.ts:6:28: ERROR: Could not resolve "./src/world/appearance/fx-asset-path"
```

机制链（每一环都读过源码，不是推测）：

1. `src/world` / `src/hud` / `src/electron` 已在 `2af89f9f`（2026-12-20）**物理出树**（主仓不再跟踪）；
   `.gitignore:158-160` 忽略这三棵树 ⇒ **git worktree 只物化被跟踪的文件 ⇒ 任何任务 worktree 都没有这三棵树**。
2. 主检出里这三棵树**在盘**（未跟踪的 dev 回退物化副本）：`git -C <主检出> ls-files src/world | wc -l` = **0**，
   而 `ls <主检出>/src/world/appearance/fx-asset-path.ts` **存在** ⇒ 主检出能解析这些 import，任务 worktree 不能。
   这解释了父会话 2026-12-26 的读数「master 全量 jest 828 套件 / 11976 用例 **0 失败**（主检出）」与本 worktree 的红。
3. 物化动作挂在 **npm pre-hook** 上：`package.json` 的 `pretypecheck` / `pretypecheck:tests` / `pretest` ⇒ `npm run sync:dev-fallback`。
   **裸 `npx jest` 不触发 pre-hook** ⇒ 物化没发生 ⇒ 上面的红。
4. 生产侧靠两件事兜住：`~/.config/systemd/user/stratix-autopilot.service.d/world.conf` 把 `STRATIX_WORLD_PATH` **钉在 gateway 环境里**
   （该 drop-in 的注释原文记着 2026-12-21 那次实证：「worktree 在 /tmp 深处时 … 全部解析不到 … pretypecheck 物化失败 ⇒
   `npm run typecheck` 基线实跑必红，所有带 typecheck 验收的派单被 baselinePreflight 拒死」）；
   以及**合同命令形状**——近期交付样本的验收命令一律是 `npm run typecheck && npx jest <定向> --silent`
   （`task-artifacts/task_1798234624998_9`、`task_1798232689397_3`、`task_1798232755044_5`、`task_1798219418614_44` 四份 delivery.json 均为 exit 0），
   `npm run typecheck` 的 pre-hook 先把树物化好，后面的 jest 才有得跑。

### 2.3 实测：历史上那几条真环境红，**今天已经不红了**

| 套件 | 历史红因 | 今天的读数（本 worktree / worker 形态环境） |
|---|---|---|
| `src/app/__tests__/sandbox-whitelist.test.ts` | 2026-12-16 前后：worker 沙箱内嵌套 bwrap 探针，宿主 `~/.npm` 对嵌套沙箱只读 ⇒ `cache_rc=1 ≠ 0`（`reports/weak-model/task_1797528781993_4.md`） | ✅ **15/15 全绿**（含「真 bwrap 行为（环境探测）」整组：写自己工作区成功 / 写别的工作区与主检出被拒 / `git commit` 成功 / HOME 非白名单只读且白名单缓存可写） |
| `src/app/__tests__/minimax-sandbox-writable.test.ts` | master 存量环境红（native 预检层耦合 ⇒ 工厂不被调 ⇒ 白名单取不到） | ✅ **5/5 全绿**（含真 bwrap 用例「沙箱内写 ~/.minimax 成功」） |
| `src/app/__tests__/sandbox-extra-writable-paths.test.ts` | — | ✅ 9/9 全绿 |
| `tests/asset-pipeline/vite-watch-ignores.test.ts` | 2026-12-19：vite 探针要清 `node_modules/.vite` 撞 EROFS（`reports/ops/async-log-noise-20261219.md`） | 探针缓存已改落 `.stratix-scratch/vite-cache`（`task_1798011399418_1`）⇒ **EROFS 已消**；今天它红是**另一个原因**（§2.2 的物化缺失） |

⇒ 治理归属核对：`minimax-sandbox-writable` / `sandbox-whitelist` 两条由 **mission_1797692367157_70**（`facfe3ce` / `69a47ee9`，
两套经 `deps.nativePreflightProbe` 注入恒 ok 桩，与 native 预检层解耦）治好；
`reports/ops/sandbox-whitelist-tests-vs-native-preflight.md` §八 的判断（「这两套是**真回归**不是环境红，不得进 known-red 基线」）**成立且仍然成立**。

### 2.4 现状：**门禁面已经有的类 known-red 机制**（做新机制前必须先认清存量）

| 机制 | 落点 | 口径 |
|---|---|---|
| **偶发红复跑** | `task-delivery-node.ts:1141`（`runContractCommand`）+ `:1156`（`effectiveVerificationOutcome`） | 首跑红 ⇒ 同环境复跑一次；判定取**第二次**（首跑红、复跑绿 ⇒ 照常过） |
| **基线漂移复核** | `task-delivery-node.ts:1752` → `task-delivery-base-stale-node.ts:447` | 门禁红了且集成分支领先基点 ⇒ 并上集成分支**再真跑一遍**（合同命令 + 耦合扫）；通过 ⇒ 不判 failed（`base_stale_resolved`）；仍红 ⇒ 维持 failed 但分类码 `base_stale_excluded`；判不了 ⇒ `base_stale_unavailable` |
| **合同级窄豁免** | `packages/task-engine/src/types.ts`（`whitespaceExemptPaths` / `nodeModulesDependency` / `allowLargeFiles` / `presetPaths`） | 派单方在合同上登记 ⇒ 门禁按登记裁决 + 逐条留痕（豁免/非法条目/覆盖集合），**红线零放宽** |
| **派单前基线预检** | `src/stratix-gateway/mcp/tools/task.ts:1915`（`runBaselinePreflight`） | 在 `base_ref` 的临时 worktree 实跑**快速档**验收命令；红 ⇒ **零副作用拒派**（`baseline_verification_failed`） |
| **标准门禁排除项** | `scripts/jest-full-logged.mjs:69-75` | 5 条 `testPathIgnorePatterns`；其中 `sandbox-whitelist` 仍被标「恒假红」—— **本单实测它已绿 ⇒ 这条排除项已陈旧**（清理项，见 §5 单 C） |

⇒ **判据**：known-red 声明机制要解决的是「**同一条命令、同一份代码，在基线上就红、且不能被上述任一机制归类**」的场景。
§3 的清单显示：**现存的红要么已被上述机制覆盖，要么根本不是「红线」而是「环境缺口」。**

---

## 3. 场景清单与定性（逐条）

> 分三类：**基线漂移**（master 前进导致）/ **误杀面**（环境或机制缺陷导致健康交付被判红）/ **真回归**（worker 改坏的，不豁免）。

| # | 场景 | 复现命令 | 红因 | 分类 | 已被谁治理 | 本单结论 |
|---|---|---|---|---|---|---|
| S1 | `spike-scene.ts(22) TS2578`（2026-12-19 事故 `task_1797678922719_3`） | `npm run -s typecheck:tests` | `@ts-expect-error` 与迁上游 `.d.ts` 冲突；任务跑 46 分钟期间 master 前进修掉了它 | **基线漂移** | ① 源头修掉：`9f3e3e89`；② 机制兜底：基线漂移复核（`base_stale_resolved`） | **不得列入 known-red**（brief 已定；复核机制已在） |
| S2 | `minimax-sandbox-writable` / `sandbox-whitelist` | `npx jest <两套>` | 真回归（`d64310f4` 把测试与 native 预检层耦合），被误记成「环境红」 | **真回归** | `facfe3ce`（mission_1797692367157_70）解耦；本单实测两套全绿 | **不得列入 known-red**（brief 已定） |
| S3 | **dev 回退物化缺失 ⇒ 裸 `npx jest` 三套件 11 例红** | `npx jest tests/asset-pipeline`（无 `npm run` 前缀） | `src/{world,hud,electron}` 物理出树后，dev 回退副本只由 `scripts/sync-dev-fallback.mjs` **物化**，而物化只挂在 npm pre-hook 上；git worktree 不含未跟踪的物化副本 ⇒ import 解析不到（TS2307 ×3 / vite `Could not resolve`） | **误杀面**（环境缺口，**不是红线**） | 现状**部分**兜住：① 生产 gateway env 钉了 `STRATIX_WORLD_PATH`；② 门禁管线（`delivery-gate-service`）**自带** world 路径注入；③ 合同命令形状 `npm run typecheck && npx jest …` 会先物化 | **不进 known-red**；归 §5 **单 A**（验收环境自持）。**G2 交付审计面本身不自带 world 路径注入**（`task-delivery-node.ts` 全文无 `WORLD_PATH`），靠的是 service 进程 env —— 非 systemd 启动时会失守 |
| S4 | G2 的**类型耦合扫**追加命令是裸 `npx jest`（`task-delivery-node.ts:1713`） | `npx jest <src/**/__tests__ 套件> --silent` | 裸 npx 不触发 pre-hook ⇒ 若合同命令**没有**先物化，追加扫在未物化现场跑 | **误杀面（潜在）** | 追加扫只在「合同命令已全绿」时追加 ⇒ 合同命令跑过 `npm run …` 就已物化 ⇒ 当前不可达 | **当前不可达**，但它是「机制自造红」的唯一入口 ⇒ 归 **单 A** 一并收口（追加扫前自持环境），**不进 known-red** |
| S5 | `sandbox-whitelist` 仍在标准门禁的 5 条 `testPathIgnorePatterns` 里（注释写「恒假红」） | `scripts/jest-full-logged.mjs:69-75` | 该套件本单实测已绿 ⇒ 排除项陈旧（**假阴性**：真回归会被这条排除项遮住） | **机制缺陷** | — | 归 §5 **单 C**（清理陈旧排除项），**不进 known-red** |
| S6 | worker 沙箱内嵌套 bwrap 探针（`~/.npm` 只读 ⇒ `cache_rc=1`） | `npx jest src/app/__tests__/sandbox-whitelist.test.ts` | 2026-12-16 前后成立 | **环境红** | 白名单收录 `~/.npm` + native 预检解耦；本单实测 15/15 绿 | **已消**，不构成新机制的理由 |

### 3.1 清单小结

- 「基线漂移」类：**S1**，已被**源头修复 + 复核机制**双覆盖 ⇒ 无需 known-red。
- 「误杀面」类：**S3（成立）/ S4（潜在）**，根因都是**验收环境不完整**（dev 回退物化 / world 路径自持），**不是「某条线本来就红」** ⇒
  解法是补环境（单 A），不是登记红线。
- 「真回归」类：**S2**，**红线零放宽**，一律不豁免。
- **清单里没有一条是「同一条命令在基线上就红、且现有机制都归不了类」的场景** ⇒
  **现在开一套 known-red 声明机制，等于为一个不存在的场景建机制。**

---

## 4. 为什么「现在」不值得实现 known-red 声明机制

1. **机制重叠**：known-red 声明要解决的三件事，仓里已有对应物：
   - 「基线本来就红，别派单」⇒ `baselinePreflight`（派单前实跑，红则拒派）；
   - 「master 修好了，别判死」⇒ 基线漂移复核（并基线复跑）；
   - 「这条线是环境造成的，摘掉」⇒ 合同级豁免四表（`whitespaceExemptPaths` 等）+ 复跑取第二次。
   新机制再加一层「per-task 声明红线」，只会**多一份要维护的真相源**（哪条线在豁免、什么时候过期）。
2. **豁免是单向门**：登记一条红线 ⇒ 该红线**永远可红** ⇒ 没人再修它 ⇒ 仓里的红只增不减。
   本仓对这类单向下行的门禁明确要求**红线零放宽**（`whitespaceExemptPaths` 的口径就是「其余路径照旧判罚，红线零放宽」）。
   known-red 的设计若不自带「过期告警 + 强制清理」，就是在造一条只增不减的豁免面。
3. **真实残余红另有更小的解**：S3/S4 的正解是**把验收环境备齐**（环境自持），改动面小、收益确定、且**不产生新的可豁免面**。
4. **代价不对等**：实现一套 known-red 机制 = 合同面加字段 + 派单面校验 + G2 裁决剔除 + 过期告警 + 三情形夹具 + 文档/SPEC（≈ 6–8 文件、跨包）；
   而它当下能救的场景数 = **0**（§3.1）。

---

## 5. 拆单建议（降级为别的单）

### 单 A（**建议先开**）：验收环境自持 —— 让门禁自己带齐「能跑起来」的现场

**要解决的问题**：S3（裸 `npx jest` 在未物化现场必红）+ S4（类型耦合扫的追加命令是裸 `npx jest`）。
**一句话口径**：**「门禁跑命令 ⇒ 环境必须齐备；环境不齐 ⇒ 先补齐再跑，不是直接判红。」**

建议落点（均在既有结构内，不新造机制）：

| # | 落点 | 改动面 | 备注 |
|---|---|---|---|
| A1 | `src/app/services/task-delivery-node.ts`（G2 验收命令执行口） | 小–中 | 执行每条验收命令前，**先补齐 world 路径**（复用 `src/app/services/world-path.ts` 的 `resolveWorldPath`，与门禁管线同一把尺）+ **触发一次 dev 回退物化**（`scripts/sync-dev-fallback.mjs`）或等价的前置；两者都拿不到 ⇒ **不判红**，落「环境不齐 ⇒ 判不了」分类码（如 `verification_environment_unavailable`），与 `base_stale_unavailable` 同级语义 |
| A2 | `src/app/services/task-delivery-node.ts:1713`（类型耦合扫追加命令） | 小 | 追加扫与合同命令**同一执行口** ⇒ A1 一次覆盖；顺带把「追加扫的 env 与合同命令逐字同源」钉住 |
| A3 | `src/app/services/task-delivery-base-stale-node.ts`（基线漂移复核的临时 worktree） | 小 | 复核 worktree 是**另一个现场** ⇒ 必须与主现场同一把尺地补齐，否则复核会拿「环境不齐」当「仍红」⇒ 误判 `base_stale_excluded` |
| A4 | `src/app/services/delivery-gate-service.ts` | 零改动 | 门禁管线已有 world 路径自持 ⇒ 只做**口径对齐核对**（确认 A1 用的是同一个 `resolveWorldPath`） |
| A5 | 合同面（可选） | 小 | 若父会话希望「派单方能钉住验收环境」，照 `whitespaceExemptPaths` 先例加一个**环境登记**（如 `verificationEnvironment: { worldPath?: string }`），缺省 = 自动探测（零回归） |

**验收口径**：① 裸 `npx jest tests/asset-pipeline` 在任务 worktree 里 ⇒ 全绿（或「环境不齐 ⇒ 判不了」分类码，不落 `verification_failed`）；
② 故意删掉 `STRATIX_WORLD_PATH` 且 world 仓不可达 ⇒ 落「判不了」而非 `verification_failed`；③ worker 新引入的真实错误 ⇒ **仍判红**（红线零放宽）。

### 单 B（**挂起**）：known-red 声明机制（per-task 已知红线登记）

触发条件见 §7。触发后才展开 §6 的条件式设计。

### 单 C（可选、顺手）：清理陈旧的标准门禁排除项

`sandbox-whitelist` 已在标准门禁的 5 条 `testPathIgnorePatterns` 里（注释「恒假红」），本单实测它**已绿** ⇒
这条排除项现在会**遮住真回归**（假阴性）。建议核实后移除，并同步 `scripts/lib/jest-changed-since-args.ts` 的同源清单。

---

## 6. 条件式设计（**触发后才实施 · 当前不写**）

> §7 四条触发条件全部满足时才展开。以下是**触发后**的实现形状，供父会话裁决「值不值得开单」时评估改动面。

### 6.1 声明粒度（挂合同，照 `whitespaceExemptPaths` 先例）

合同面（`packages/task-engine/src/types.ts` 的 `TaskDeliveryContract`）加一张表：

```ts
readonly knownRed?: readonly {
  readonly matcher: string;        // 确定性匹配规则（套件路径前缀 + 可选失败指纹），禁自由文本
  readonly reason: string;         // 人话：这条为什么在基线上就红
  readonly owner?: string;         // 谁负责修（可选）
  readonly expiresAt?: string;     // 过期提醒锚点（可选；到点只告警不自动解禁）
}[];
```

- **粒度 = per-task + 确定性匹配**（套件路径 / 命令 + 失败指纹），**不是**「整条命令豁免」——整条豁免会把 worker 新引入的错误一起放过去。
- 位置：**派单合同**（唯一真相源），不进驱动协议；驱动协议侧照旧只收 `verificationCommands`（`run-policy.ts` 的 policy 原样透传）。
- 派单面零副作用校验：非法条目（空 matcher / 含 `:` / 自由文本 / 指向不存在的套件）**拒派**并给可行动 hint。

### 6.2 剔除后裁决口径

1. 门禁跑完 ⇒ 对每条**红**的记录，算「失败指纹」（套件路径 + 失败用例名 + 错误摘要的稳定化哈希）。
2. 命中合同登记 ⇒ **摘掉这条红**（其余红照旧判红 ⇒ worker 新引入的错误仍拦）；审计留痕：`knownRed` 段逐条记「登记了什么 / 命中了什么 / 摘了几条」。
3. **全部红都被摘掉** ⇒ 该任务**不判 failed**（落独立分类码，如 `verification_known_red_only`），并在结果信封的人话行里写明「按登记的已知红线豁免」。
4. **摘不干净**（还有红不在登记里）⇒ 照旧 `verification_failed`，人话行里同时写出「已豁免 N 条 / 未豁免 M 条（未豁免的具体是哪几条）」。
5. **红线零放宽**：豁免只作用于**匹配到的那条失败指纹**；命令本身的其它失败形态不豁免。

### 6.3 基线过期告警

- 登记了但本次**未复现**（该指纹没红）⇒ **告警**（`knownRed.stale`）：这条红线可能已修 ⇒ 提示清理（**不自动解禁**——自动解禁会让「豁免面」无声漂移）。
- 登记了且本次复现 ⇒ 正常豁免。
- `expiresAt` 到点 ⇒ 告警升级（与「stale」分开两码：stale = 已不红；expired = 到期未处理）。
- 告警落两处：任务回执的人话行 + 审计的 `knownRed` 段（父会话复核时一眼看得见）。

### 6.4 夹具契约测试（三情形）

| 情形 | 夹具 | 期望 |
|---|---|---|
| ① **基线内红 = 过** | 合同登记一条指纹；验收命令产出该指纹 | 任务**不判 failed**；审计 `knownRed.hit` 有该条；结果信封分类码 = `verification_known_red_only` |
| ② **新红 = 拦** | 合同登记指纹 A；验收命令产出指纹 B（不在登记里） | 任务**failed**，`failureCode = verification_failed`；审计里 `knownRed.hit` 为空 + 「未豁免」清单非空 |
| ③ **过期基线 = 告警** | 合同登记指纹 A；验收命令**全绿**（A 未复现） | 任务**不判 failed**（本来就不红）；审计 `knownRed.stale` 非空；人话行含「登记的已知红线本次未复现，建议清理」 |

### 6.5 改动面大小评估

| 面 | 文件 | 量 |
|---|---|---|
| 合同类型 | `packages/task-engine/src/types.ts` | 小（加一张表 + 形状校验纯函数） |
| 纯判定 | 新增 `packages/task-engine/src/known-red.ts`（零 IO 纯判定：指纹计算 + 匹配 + 过期判定） | 中（**必须零 IO**：core/包面不许 IO） |
| G2 裁决 | `src/app/services/task-delivery-node.ts`（剔除 + 留痕 + 分类码） | 中 |
| 派单面 | `src/stratix-gateway/mcp/tools/task.ts`（读合同 + 零副作用校验） | 小 |
| 夹具 | `src/app/__tests__/delivery-gate-known-red.test.ts`（三情形）+ 包内纯判定用例 | 中 |
| 文档 | `docs/MCP-SPEC.md`（合同面）+ `docs/UBIQUITOUS-LANGUAGE.md`（词条） | 小（**MCP-SPEC 的矩阵被 registry 用例钉死，改动面要一起算**） |

**总量**：≈ 6 个文件、跨 2 个包 + 2 个层；**估算 1.5–2 人日**（含夹具与 SPEC 同步）。
⇒ 与「单 A（验收环境自持，≈ 4 处落点、0.5–1 人日）」相比，**known-red 机制的成本高一个量级，而当下救的场景数 = 0**。

---

## 7. 触发判据（**写死 · 四条全中才开实现单**）

> 父会话按这四条裁决「何时值得实现」。任一条不满足 ⇒ 不开单，继续挂起。

| # | 触发条件 | 判据（可核） |
|---|---|---|
| **T1** | 出现**新**的、由**环境**（而非 worker 改动）造成的 `verification_failed` 实证 | 一份 `task-artifacts/<id>/delivery.json`，`failureCode=verification_failed`，且红因**不含** worker 改动集的任何交集 |
| **T2** | 该红**无法**被现有机制归类 | 逐条排除：① 基线漂移复核判不了（`base_stale_unavailable`）；② 复跑不稳定（不是偶发红）；③ 不是「验收环境不齐」（单 A 补齐后仍红）；④ 不是合同级豁免可覆盖的形态（`whitespaceExemptPaths` 语义不适用） |
| **T3** | 同一形态在 **≥ 2 个任务**复现，或父会话**书面裁决**「豁免优于修复」 | 两份以上独立 `delivery.json` 的失败指纹相同；或父会话在任务指令里明确「这条线短期不修，登记豁免」 |
| **T4** | 登记面**可判定** | 失败指纹可由「套件路径 + 失败用例名 + 稳定化错误摘要」**确定性**算出（不依赖自由文本、不依赖时间戳/随机数/路径随机化） |

⇒ **T1 ∧ T2 ∧ T3 ∧ T4** 全中 ⇒ 开「known-red 声明机制」实现单（按 §6 形状实施）。
**任一条不中** ⇒ 挂起；若是 T2 不中 ⇒ 归单 A（补环境）；若是 T1/T3 不中 ⇒ 等下一次实证。

---

## 8. 口径与术语（与本仓一致）

- **门禁（G1–G5）**：验收命令在任务 worktree 内真实执行；门禁失败 ⇒ 任务 failed。**本稿说的「G2」= 交付门禁**
  （`src/app/services/task-delivery-node.ts`，产出 `delivery.json`）。
- **门禁管线**：`src/app/services/delivery-gate-service.ts` 那条**独立的**门禁面（bwrap 内跑命令 + world 路径自持 + 内存预算 + 返修轮）。
- **基点 / 基线漂移**：见 `docs/UBIQUITOUS-LANGUAGE.md` §4 与 `task-delivery-base-stale.ts` 文件头。
- **dev 回退物化**：`scripts/sync-dev-fallback.mjs` 把 world 仓的 World 面复制进本仓工作树（未跟踪、随收尾清理），
  **只挂在 npm pre-hook 上**；**共享可变路径**清单里已含 `src/hud` / `src/world` / `src/electron`（同 §9 词条）。
- **真红 / 伪红 / 判不了**：见 §9。**本稿对 S3 的定性用「误杀面（环境缺口）」，不落「伪红」** ——
  伪红的三条硬条件（隔离复跑 ×2 全绿 / 共享可变路径未被改写 / 红的是用例断言而非套件级错误）在 S3 上**不成立**
  （红的是**套件级错误** TS2307），且**判不了也要留痕**的口径要求先补环境。

---

## 9. 本稿的边界

- **零代码改动**：本单未写 `src/` / `packages/` 任何文件；只写了 `docs/designs/known-red-baseline.md` 与
  `reports/weak-model/task_1798237789975_10.md`。
- **无 push / PR / merge**。
- 本文所有读数都可复现（命令与环境已写明）：本 worktree =
  `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798237789975_10/worktree`，
  分支 `stratix/task_1798237789975_10`，基点 `edb41c1b`，node = `mise where node@23.11.1`（23.11.1）。
- **未做的实测（诚实披露）**：① 未在本 worktree 跑 `npm run typecheck` / `npm test`（会触发 dev 回退物化 ⇒ 在本 worktree
  落下未跟踪文件，超出本单写范围）；② 因此「物化后三套件转绿」未在本单现场验证 —— 该结论来自
  `scripts/sync-dev-fallback.mjs` 的物化面清单（`WORLD_DIRS` / `WORLD_EXTRA_FILES` / `WORLD_EXTRA_DIRS` 覆盖
  `src/world` / `vite.config.ts` / `vendor/pixelfx` / `assets/fx`）+ 生产侧 delivery.json 读数
  （`npm run typecheck && npx jest …` 在任务 worktree 内 exit 0）；③ 未在主检出跑对照（会写主检出的物化缓存）——
  主检出侧改用「`git ls-files src/world` = 0 而盘上有」+ 父会话 2026-12-26 的全量 jest 0 失败作为旁证。
