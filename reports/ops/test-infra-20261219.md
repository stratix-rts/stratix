# 测试/类型检查增量基建 R2：收编雏形 + 心跳纪律（task_1797670138093_1）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797670138093_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task-test-infra-r2
$ git rev-parse --short HEAD
60261912（= cherry-pick 的 R1 雏形 70ddd955）+ 本单 R2 提交
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
```

任务：mission_1797670120517_4「测试/类型检查增量基建 R2（收编雏形+心跳纪律）」
写域：`tsconfig*.json` / `jest.config.js` / `scripts/` / `tests/` / `.gitignore` / `reports`（零越域）

## 0. 结论一行

R1 雏形（`70ddd955`）**可收编，已原样 cherry-pick**（`60261912`），但它**漏了验收要测的那一族**：
R1 只给 electron / test 两族开了增量，**typecheck 面没开** ⇒ 验收①「`npm run typecheck` 冷热对照」根本不会变快。
本单补上第三族后实测：**typecheck 面冷跑 8462 ms → 热跑 2506 ms（3.4×）**，`npm run -s typecheck`
冷 10140 ms → 热 4179 ms（2.4×）；快门三步验收 0/1/0 全过（2 个套件 5.5 s vs 全量 973 套件）；
`workerIdleMemoryLimit` 定 **2 GiB**（实测把 worker 堆峰值从 3054 MB 压到 2359 MB，离 V8 abort 线
的余量从 1042 MB 涨到 1737 MB）。

## 1. R1 雏形评估与收编

`git show 70ddd955 --stat` → 8 文件 / +870 行（.gitignore、scripts/bundle-electron.js、
scripts/jest-changed-since.mjs、scripts/lib/jest-changed-since-args.ts、scripts/lib/jest-log-parse.ts、
tests/jest-changed-since.test.ts、tsconfig.electron.json、tsconfig.test.json）。

**结论：可用，直接收编。** R1 的父提交是 `ac0dfe20`，本单 HEAD 的父是 `df142247`（= master，
只比 `ac0dfe20` 多一个「typecheck 堆 OOM 修复」提交，改动面是 `package.json` + `reports/**`）
⇒ 与 R1 改动的 8 个文件**零重叠** ⇒ cherry-pick 干净落地：

```text
$ git cherry-pick 70ddd955
[stratix/task-test-infra-r2 60261912] chore(stratix): WIP task_1797667133850_3
 8 files changed, 870 insertions(+), 2 deletions(-)
exit=0
```

**R1 与本单验收的差异（差在哪）**：R1 的增量只覆盖 electron / test 两族，
**typecheck 面（`tsconfig.typecheck.json`，即 `npm run typecheck` 走的那份）没开** ——
SPEC 背景里说的「`tsconfig.typecheck.json` 有增量改动雏形」在 commit 里并不存在
（该 commit 改的是 `tsconfig.test.json` 与 `tsconfig.electron.json`）。
⇒ 验收①若不补这一族，**冷热对照会几乎无差**。本单补齐（见 §2）。

R1 的其余部分（快门脚本、参数契约层、17 条单测、`bundle-electron.js` 的增量缓存失效、
`jest-log-parse.ts` 的 `title` 参数）**评估为可用，原样保留**，本单只在其上做两处补强：

| 补强 | 为什么 | 位置 |
|---|---|---|
| typecheck 面开增量 | 验收①测的就是它（§2） | `tsconfig.typecheck.json` |
| 堆上限策略单一事实源 | 快门原本 spawn jest 时**不带**堆上限，与全量门禁策略不一致 ⇒ 快门可能假红（§3.3） | `scripts/lib/jest-child-env.ts` |

## 2. tsconfig 家族 incremental（三族，各自独立缓存）

### 2.1 配了什么

| 族 | 配置文件 | `incremental` | `tsBuildInfoFile` | 来源 |
|---|---|---|---|---|
| backend（类型门禁本体） | `tsconfig.typecheck.json` | ✅ | `.tsbuildinfo/typecheck.tsbuildinfo` | **本单新增** |
| test | `tsconfig.test.json` | ✅ | `.tsbuildinfo/test.tsbuildinfo` | R1 |
| electron | `tsconfig.electron.json` | ✅ | `dist/.tsbuildinfo/electron.tsbuildinfo` | R1 |

`.gitignore` 已含 `*.tsbuildinfo`（原有），R1 另加 `.tsbuildinfo/` 与 `dist/.tsbuildinfo/`
（让**目录**本身也不出现在 `git status` 里）。

### 2.2 缓存路径为什么不放 SPEC 建议的 `node_modules/.cache/tsc/`

SPEC 写「缓存目录如 `node_modules/.cache/tsc/`」，本单**没有照抄**，理由是实测到的事实：

```text
$ ls -la node_modules | head -1
lrwxrwxrwx 1 hotjp hotjp 47 12月19日 16:48 node_modules -> /home/hotjp/Work/stratix-autopilot/node_modules
```

本仓 worktree 的 `node_modules` 是**指向主检出的软链**（多检出共用一份）⇒ 放进去的缓存会被
**所有 worktree 共享** ⇒ 不同检出的源码在**同一路径**上互相顶掉对方的缓存（命中率归零，
且「同相对路径、不同内容」让缓存判定口径不可预期）。
⇒ 改放**每个 worktree 各自一份**的仓根 `.tsbuildinfo/`。

### 2.3 为什么 electron 族的缓存要放在 `dist/` 里（而不是仓根）

electron 族是**发射产物**的工程：`npm run clean` = `rm -rf dist`。若缓存放在仓根（`dist/` 之外），
则「产物被清、缓存还在」⇒ tsc 判定「产物仍然最新」⇒ **静默不发射** ⇒ `build:electron` 缺
`main.js` 直接构建红。⇒ 缓存放 `dist/.tsbuildinfo/` ⇒ `clean` 顺手把它带走。
另有一处配套：R1 在 `scripts/bundle-electron.js` 里显式**失效**该缓存 —— bundle 用 esbuild 产物
**覆盖**了 tsc 发射的 `dist/electron/electron/main.js` ⇒ 缓存与磁盘实况脱节 ⇒ 不失效就会「再 bundle 一次」。

### 2.4 冷热对照（实测，钉版 node v23.11.1，cpu-lock 串行）

证据日志：`reports/ops/verify-logs/typecheck-incremental-timing.log`

| 面 | 命令 | 冷跑 | 热跑 | 倍率 |
|---|---|---|---|---|
| typecheck（裸 tsc） | `tsc -p tsconfig.typecheck.json --noEmit` | **8462 ms** | 2644 ms → 2506 ms | **3.4×** |
| typecheck（**验收①口径**） | `npm run -s typecheck` | **10140 ms** | **4179 ms** | **2.4×** |
| test | `tsc -p tsconfig.test.json --noEmit` | 17491 ms | 3855 ms | 4.5× |

```text
[progress] tsc typecheck 面 冷跑 1/3 完成 exit=0 elapsed=8462ms
[progress] tsc typecheck 面 热跑 2/3 完成 exit=0 elapsed=2644ms
[progress] tsc typecheck 面 热跑 3/3 完成 exit=0 elapsed=2506ms
[progress] npm run -s typecheck 冷跑 1/2 完成 exit=0 elapsed=10140ms
[progress] npm run -s typecheck 热跑 2/2 完成 exit=0 elapsed=4179ms
```

`npm run typecheck` 口径的倍率（2.4×）低于裸 tsc（3.4×），因为该脚本前半段还有
`npm run build:task-engine`（与 tsc 增量缓存无关的那一段固定开销）。

**worker 派单 cold cache 不受益是预期**：CI / 派单环境每次都是全新检出 ⇒ `.tsbuildinfo/` 不存在
⇒ 每次都是冷跑。本单的价值在**本地同一棵树的二次跑**（开发者最常遇到的形态）。

### 2.5 「增量缓存会不会把错误藏起来？」—— 专项探针（必做项）

增量最大的正确性风险是**陈旧缓存掩盖新错误**。用一次性探针工程实测五步
（证据日志：`reports/ops/verify-logs/incremental-error-masking-probe.log`，探针文件用完即删）：

| 步 | 场景 | 结果 | 判定 |
|---|---|---|---|
| ① | 冷跑，输入文件带类型错 | `error TS2322` / exit=2 | ✅ 报错 |
| ② | **热跑，同一份错** | `error TS2322` / exit=1 | ✅ **没被缓存吞掉** |
| ③ | 热跑，把错改对 | 无输出 / exit=0 | ✅ 修复被认出来 |
| ④ | 热跑，再改回错 | `error TS2322` / exit=2 | ✅ 新错误被认出来 |
| ⑤ | 热跑，删掉输入文件 | `error TS6053 File not found` | ✅ 没静默放绿 |

### 2.6 一个必须写进报告的行为差异：**退出码语义会变**

同样是「有错误」，冷跑与热跑的**退出码不同**：

| 跑法 | 退出码 | tsc 语义（`ExitStatus`） |
|---|---|---|
| 冷跑（无缓存命中） | **2** | `DiagnosticsPresent_OutputsGenerated` |
| 热跑（缓存命中、没重新发射） | **1** | `DiagnosticsPresent_OutputsSkipped` |

- 对**绿**的面（typecheck 面，验收①那条）无影响：热跑仍是 exit 0（实测三连 exit 0）。
- 对**已红**的面（test 面，存量 TS2578）：冷跑 2 → 热跑 1，**红仍然是红**（非 0），门禁判定不变。
- 该差异是 tsc 对「有没有实际发射产物」的固有区分，不是本单引入的 bug；**报告必须写明**，
  否则看门禁的人会以为「退出码从 2 变 1 = 错误被吞了」。

## 3. 快门 `scripts/jest-changed-since.mjs`

### 3.1 三步验收（验收②，全部真实跑）

证据日志：`reports/ops/verify-logs/quick-gate-{1-green,2-red,3-restored}.log`

| 步 | 动作 | 退出码 | 摘要 |
|---|---|---|---|
| ① | 对本单分支自身跑 | **0** | `Test Suites: 2 passed` / `Tests: 47 passed` / 耗时 6.0 s |
| ② | 造一个必红文件 `tests/quick-gate-red-probe.test.ts` | **1** | `FAIL tests/quick-gate-red-probe.test.ts` / `● 快门红探针（临时） › 故意红：断言 1 === 2` |
| ③ | 删掉必红文件 | **0** | `Test Suites: 2 passed` / 耗时 6.0 s |

三步汇总行：`① exit=0（期望 0）② exit=1（期望 1）③ exit=0（期望 0）⇒ 三步全部符合预期`。
必红文件是**未跟踪**文件 ⇒ jest 的 `changedSince`（`git ls-files --other --modified`）会把它算成改动
⇒ 快门能逮到**新建**的必红用例，不需要先 commit。

### 3.2 相对全量的时间账

| | 套件数 | 耗时 |
|---|---|---|
| 快门（本次改动牵动的） | 2 | **6.0 s** |
| 全量门禁 | 973 | 约 270 s |

⇒ 快门作为**提前拦截层**的价值成立（省掉约 45 倍等待），且**不替代**全量门禁。

### 3.3 本单补强：快门与全量门禁共用同一套堆上限策略

R1 的快门 spawn jest 时**直接透传 `process.env`**，没有全量门禁那套
`--max-old-space-size=4096`（`scripts/jest-full-logged.mjs` 一直有）。这不是小事：

- 本仓实测**最重的单个套件**在全新 worker 里跑完 `heapUsed` 就有 **698 MB**；
- node 23.11.1 的默认堆上限约 **1048 MB** ⇒ 只剩 350 MB 余量；
- ⇒ 快门挑中一个稍重的「相关套件」就可能把 worker 堆打满 ⇒ worker abort ⇒
  jest 报成「Test suite failed to run」的**假红** ⇒ **快门把环境问题当成回归打回**。

⇒ 抽出 `scripts/lib/jest-child-env.ts` 作**单一事实源**，两条门禁链共用：

| 链 | 改动 |
|---|---|
| `scripts/jest-full-logged.mjs` | 删掉本地私有 `buildChildEnv`，改为 import（保留 re-export 向后兼容） |
| `scripts/jest-changed-since.mjs` | 新增 `--heap-mb`（默认 4096，传 0 = 不加），spawn 时用同一份 `buildChildEnv` |

**为什么新增的 `scripts/lib/jest-child-env.ts` 不能被 `jest-changed-since-args.ts` 相对 import**：
node 的类型剥离要求相对 import **带 `.ts` 后缀**，而 TS 侧（ts-jest / `tsc`）在没开
`allowImportingTsExtensions` 时**禁止**带后缀的相对 import（TS5097）⇒ 两个要求互相矛盾
⇒ 参数契约层必须保持**零相对 import**（R1 的文件头已写明这条纪律）⇒ 堆上限默认值由
`.mjs` 注入 `parseArgs(argv, { heapMb })`，契约层只留一个兜底常量。

### 3.4 单测

`tests/jest-changed-since.test.ts`：R1 的 17 条 + 本单新增 7 条（堆上限策略 6 条 + `--heap-mb` 解析 1 条），
覆盖：参数形状、退出码透传（红=1 / 绿=0 / 基线不存在=2）、日志不截断落盘、摘要内容、JSON 落盘、
`--help`、`--dry-run`、`--files` 模式。

## 4. jest `workerIdleMemoryLimit`：数值先测再定

### 4.1 指标口径（读源码确认，不是猜的）

`workerIdleMemoryLimit` 比较的是 worker 的 **`process.memoryUsage().heapUsed`**（JS 堆用量），
**不是 RSS**：

- `jest-runner/build/index.js` → 把 `globalConfig.workerIdleMemoryLimit` 作为 `idleMemoryLimit` 传给 jest-worker；
- `jest-worker/build/workers/processChild.js` → `reportMemoryUsage()` 上报 `process.memoryUsage().heapUsed`；
- `jest-worker/build/workers/ChildProcessWorker.js` → `checkMemoryUsage()` 在**worker 空闲时**（套件之间）
  比较 `heapUsed > limit`，超了就把 worker 杀掉重启。

⇒ 这条配置的作用 = **在套件之间回收堆已经涨上去的 worker**。

### 4.2 实测数据（钉版 node v23.11.1，全量 973 套件，`--logHeapUsage`）

| 量 | 数值 | 出处 |
|---|---|---|
| 全新 worker 跑完任意单套件后的 heapUsed | **678 ~ 698 MB** | 三个最重套件单独跑：698 / 684 / 679 MB |
| 不设上限时全量峰值 | **3054 MB** | 973 套件里 max |
| 不设上限时末段趋势 | 2520 → 2864 MB（**约 +20 MB/套件，单调爬升**） | 全量日志末 20 条 |
| worker 进程 RSS 峰值 | 1.81 GB | 外部 1 秒采样 1084 次 |
| V8 堆上限（`jest-full-logged.mjs` 给的） | 4096 MB | `--max-old-space-size=4096` |

⇒ **峰值里约 2.3 GB 是跨套件累积的基线**（3054 − 698），不是某个套件吃内存；
⇒ 不设上限时，离「worker 堆打满 → abort → jest 报成『套件 failed to run』的假红」只剩 **1042 MB**。

### 4.3 取值：2 GiB（2147483648），依据

判据（实测后反推）：

1. **上限必须高于「单套件自身增量」** —— 单套件只加 ~20~50 MB，2 GiB 远高于它 ⇒ 不会因为单个重套件就误回收；
2. **上限必须把峰值压到 V8 abort 线以下** —— 峰值 ≈ 上限 + 单套件增量 ⇒ 2 GiB ⇒ 峰值 ≈ 2.1 GB，
   离 4096 MB 还有约 2 GB（实测落在 2359 MB）；
3. **回收节奏要能接受** —— 冷启动基线 ~680 MB、每套件涨 ~20 MB ⇒ (2048−680)/20 ≈ 68 套件一轮
   ⇒ 973 套件 / 2 worker ≈ 每 worker ~7 次、全程 ~14 次（实测 95 个套件读到 <1000 MB，即 ~93 次回收）；
4. **不用百分比** —— `'50%'` 会随机器总内存漂移（同一条命令在不同机器上行为不同），
   字节数让「2 GiB」在任何机器上都是同一件事。

### 4.4 限值生效验证（同一条全量命令，A/B）

| | min | p50 | p90 | p99 | **max** | <1000MB 的套件数（= 被回收/刚起） |
|---|---|---|---|---|---|---|
| 未设限值 | 853 | 1639 | 2370 | 2864 | **3054 MB** | 2（= 两个初始 worker，**零回收**） |
| 限值 2 GiB | 659 | 1207 | 1763 | 2006 | **2359 MB** | **95（≈93 次回收）** |

⇒ 峰值 **−695 MB（−23%）**，离 V8 abort 线的余量 **1042 MB → 1737 MB（+67%）**；两轮全量都是绿的。

<!--AB_COST-->

### 4.5 已知副作用（接受）

- jest 在**设了内存上限**时不再走「小规模就 run in band」的快路径
  （`@jest/core/build/testSchedulerHelper.js` 的 `shouldRunInBand`：`!workerIdleMemoryLimit && …`）
  ⇒ 少量套件的快门也会起 worker（快门 6.0 s 里含这次起 worker 的开销）。
- 回收本身有成本（每次杀掉 worker + 重起），代价见 §4.4 的 A/B。

## 5. 验收清单（真实跑）

| # | SPEC 验收项 | 结果 | 证据 |
|---|---|---|---|
| ① | 同树二次 `npm run -s typecheck` 冷热对照 | ✅ 冷 10140 ms → 热 4179 ms（2.4×） | `reports/ops/verify-logs/typecheck-incremental-timing.log` |
| ② | 快门三步（绿 → 造红被拦 → 还原回绿） | ✅ exit 0 / **1** / 0 | `reports/ops/verify-logs/quick-gate-*.log` |
| ③ | 全量 jest 连续 2 轮 exit 0 | ✅ 见下 | `/tmp/jest-full-acceptance-round{1,2}.log` |
| ④ | `git diff origin/master --stat` 自证没碰 ci.yml / 发版程序 | ✅ 见 §6 | 本文件 §6 |
| ⑤ | 两份报告落盘 | ✅ 本文件 + `reports/weak-model/task_1797670138093_1.md` | — |

<!--ACCEPTANCE_ROUNDS-->

## 6. 写域自证

```text
$ git diff origin/master --stat
```

见 §6.1 的实跑输出 —— 改动只落在
`tsconfig*.json` / `jest.config.js` / `scripts/` / `tests/` / `.gitignore` / `reports`，
**零** `src`、**零** `vendor`、**零** `package.json`、**零** `ci.yml`、**零** 发版程序。

## 7. 遗留与交接

- **存量 TS2578 未动**：`src/world/scenes/spike/spike-scene.ts:22` 的 `@ts-expect-error`
  在 tests 面（`allowJs`）失效 —— **存量**问题，归 P3 单 `mission_1797668520071_6` 治理。
  本单**未引入新错误**（test 面错误集合与 master 基线逐字一致，只有那一条），
  且该文件在 `src/`（禁改面）⇒ 按「越域先 question」保留原行。
- **`tsconfig.app.json` / `tsconfig.build-backend.json` 未开增量**：不在 SPEC 点名的
  backend/test/electron 三族里；且 build-backend 是**发射产物**的工程，开增量会引入
  「缓存与产物脱节 ⇒ 静默不发射」的新风险面。留待后续单独立项。
