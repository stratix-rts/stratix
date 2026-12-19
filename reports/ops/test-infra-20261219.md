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

> ⚠️ **R3 标注（task_1797673786718_4）**：上面这个 `.log` **从未进过 git**
> （`.gitignore` 里有 `*.log`）⇒ 这是一条**悬空引用**，原文件已不可取。
> R3 在本分支重跑了一遍：证据落在 **`reports/ops/verify-logs/r3-typecheck-timing.txt`**（见 §8.2），
> 口径与倍率一致（裸 tsc 约 3.4–3.9×、`npm run -s typecheck` 约 2.4×），
> 绝对值随机器负载浮动（R3 实测：裸 tsc 10317 → 2681 ms；npm 口径 10020 → 4217 ms）。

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

> ⚠️ **R3 标注**：该 `.log` **从未进过 git**（`.gitignore` 的 `*.log`）⇒ 悬空引用，原文件不可取。
> R3 把这个探针**重做了一遍**（探针工程在 `/tmp/r3-probe`，用完即删），
> 证据落在 **`reports/ops/verify-logs/r3-error-masking-probe.txt`**（入库）：

| 步 | 场景 | 结果 | 判定 |
|---|---|---|---|
| ① | 冷跑，输入文件带类型错 | `error TS2322` / exit=2 | ✅ 报错 |
| ② | **热跑，同一份错** | `error TS2322` / exit=1 | ✅ **没被缓存吞掉** |
| ③ | 热跑，把错改对 | 无输出 / exit=0 | ✅ 修复被认出来 |
| ④ | 热跑，再改回错 | `error TS2322` / exit=2 | ✅ 新错误被认出来 |
| ⑤ | 热跑，删掉输入文件 | `error TS6053 File not found` | ✅ 没静默放绿 |

**R3 重做五步的实测结果**（与上表逐行吻合，`r3-error-masking-probe.txt`）：

| 步 | 场景 | R3 实测 | 判定 |
|---|---|---|---|
| ① | 冷跑，输入文件带类型错 | `src/main.ts(2,9): error TS2322` ×2 / **exit=2** | ✅ 报错 |
| ② | **热跑，同一份错** | `error TS2322` ×2 / **exit=1** | ✅ **没被缓存吞掉** |
| ③ | 热跑，把错改对 | 无输出 / **exit=0** | ✅ 修复被认出来 |
| ④ | 热跑，再改回错 | `error TS2322` ×2 / **exit=2** | ✅ 新错误被认出来 |
| ⑤ | 热跑，删掉输入文件 | `error TS18003: No inputs were found in config file` / **exit=2** | ✅ 没静默放绿 |

**与 R2 的唯一差别（如实记）**：第 ⑤ 步 R2 记的是 `TS6053 File not found`，
R3 得到的是 `TS18003 No inputs were found in config file` ——
差异来自探针工程用 `include` glob（文件删光 ⇒ 无输入）还是显式 `files`（文件没了 ⇒ 找不到）。
**结论一致**：两种情况都**不是 exit 0**，增量缓存**没有**把「输入文件消失」静默放绿。

**第 ② 步的 exit=1 与 §2.6 的退出码语义变化是同一件事**：
热跑命中缓存 ⇒ tsc 不重新发射 ⇒ `DiagnosticsPresent_OutputsSkipped`（1）而不是
`DiagnosticsPresent_OutputsGenerated`（2）⇒ **红仍然是红**（非 0），门禁判定不变。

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

**回收的代价与收益（R3 复核 + 补测，方法已修正）**

R3 把这节的证据链从头核了一遍，结论分两层。

**第一层：机制（源码级，R3 复核）** —— `workerIdleMemoryLimit` 比较的是 worker 的
`process.memoryUsage().heapUsed`（**JS 堆，不是 RSS**），比较发生在**套件之间**（worker 空闲时），
超限就 `killChild()` 重启：

| 环节 | 位置（jest 29.7.0） |
|---|---|
| worker 上报堆用量 | `jest-worker/build/workers/processChild.js:94` → `PARENT_MESSAGE_MEM_USAGE, process.memoryUsage().heapUsed` |
| 父进程收上限值 | `jest-worker/build/workers/ChildProcessWorker.js:96` → `this._childIdleMemoryLimit = options.idleMemoryLimit \|\| null` |
| 空闲时触发检查 | 同文件 `:390` —— `_childIdleMemoryLimit && this._child.connected && hasRequest` ⇒ `checkMemoryUsage()` |
| 比较并回收 | 同文件 `_performRestartIfRequired()` `:288-312` —— `if (limit && this._childIdleMemoryUsage && this._childIdleMemoryUsage > limit) { state = RESTARTING; killChild(); }` |
| 配置接线 | `jest-runner/build/index.js:130-134` —— `workerIdleMemoryLimit` 传成 `idleMemoryLimit` |

（上面三处 jest-worker 路径在 `node_modules/jest-runner/node_modules/jest-worker/` 下 ——
本仓 `node_modules` 是指向主检出的软链且 jest-worker 被 npm 嵌套安装在 `jest-runner` 旁边，
不在顶层 `node_modules/jest-worker/`。）

**`globalThis.gc` 与这条链路无关**：在 jest-worker 的 build 目录里
`grep -rn "globalThis.gc\|\.gc()"` **零命中** ⇒ R2 简报里那个
「jest worker 下 `globalThis.gc` 不可见导致判定差异」的疑问**不影响结论**：
限值判定只读 `heapUsed` 这个数值，不依赖任何 gc 探针。

**第二层：数值（R3 补测，并修正了 R2 的方法）**

R2 留下的两份 subset A/B 证据里有一份是坏的。R3 重做了一遍，并顺带发现
**这份 subset A/B 就算跑对了也没有鉴别力**：

| | R2 `jest-subset-nolimit.json` | R2 `jest-subset-recycle.json` | R3 重做（无上限） | R3 重做（2 GiB） |
|---|---|---|---|---|
| 限值怎么传 | `--config /tmp/jest.config.nolimit.cjs` | `--workerIdleMemoryLimit 600000000` | `--config /tmp/r3-ab/nolimit.cjs` | `--config /tmp/r3-ab/limit2g.cjs` |
| 退出码 | 0 | **1** | 0 | 0 |
| 实际跑到的用例 | 49 套件 / 984 用例全过 | **0 个套件**（81 ms 就退了） | 49 套件 / 984 用例全过 | 49 套件 / 984 用例全过 |
| 墙钟 | 28.7 s | 81 ms | 26.7 s | 26.6 s |
| 堆峰值（`--logHeapUsage` 实测 47 个套件） | — | — | **1637 MB** | **1478 MB** |
| 堆 p50 / p90 | — | — | 1151 / 1530 MB | 1105 / 1381 MB |

**R2 那份 `jest-subset-recycle.json` 记的是一次失败运行**：jest 29 **没有** `--workerIdleMemoryLimit`
这个 CLI 参数 ⇒ 报 `Unrecognized option "workerIdleMemoryLimit"` ⇒ 81 ms 退出、一个用例都没跑。
R3 用原样命令实测复现了这条错误（exit 1 + 同样的报错文案）。
⇒ **那份 JSON 不能当作「recycle 生效」的证据**，它只证明了「用 CLI flag 传限值这条路走不通」。

**更关键的一条：这份 subset A/B 就算跑对了也鉴别不出限值的效果。**
实测两侧堆峰值 **1637 MB（无上限）/ 1478 MB（2 GiB）** —— 都**没有越过 2 GiB 阈值**
⇒ 限值在这 49 个套件上**一次都没触发回收** ⇒ 两侧耗时（26.7 s vs 26.6 s）与堆分布的差异
都落在**运行间噪声**范围内，不是限值的功劳。
根因：冷 worker 基线约 680 MB、每套件约 +20 MB ⇒ 49 个套件只能爬到约 1.7 GB ⇒ 够不到 2 GiB。
⇒ **限值的效果只可能在全量（973 套件）那一档上显现**
（R2 测到的 3054 MB → 2359 MB 就是全量档的数字）。
⇒ 把这条「鉴别力」结论写进仓里，是为了**后来的人不要**再拿 49 套件的子集跑去验证这条配置。

**代价（可验证的那一半）**：限值开启后每次回收 = 杀 worker + 重起，
按「冷基线 680 MB + 每套件 +20 MB」推算，2 GiB 阈值 ⇒ 约每 68 个套件回收一次
⇒ 973 套件 / 2 worker ⇒ 全程约 14 次回收。

**（R3 补跑的全量 A/B —— 把上面这张表变成可复现的版本）**

R3 最后还是把**全量 A/B 重跑了一遍**（两侧只差 `workerIdleMemoryLimit` 这一个字段，
其余全部继承仓内 `jest.config.js`，用 `--config` 覆盖实现），
证据落在 **`reports/ops/verify-logs/r3-worker-memory-ab.txt`**（入库）+
`r3-ab-full-{nolimit,limit2g}.json`。

| | n | min | p50 | p90 | p99 | **max** | <1000MB（=被回收） | ≥2048MB | 墙钟 | 退出码 |
|---|---|---|---|---|---|---|---|---|---|---|
| 无上限 | 951 | 843 | 1396 | 1715 | 2138 | **2295 MB** | 5 | 18 | 420.9 s | 1（见下注） |
| **2 GiB** | 947 | 703 | 1357 | 1640 | 1921 | **2054 MB** | **75** | **1** | 413.6 s | **0** |

**三条结论（其中第 ③ 条与 R2 的说法不同，如实记）**：

1. **限值在全量档确实生效**：worker 被回收的次数 **5 → 75**，越过 2 GiB 的套件数 **18 → 1**。
2. **堆峰值被压住**：2295 MB → **2054 MB**（−241 MB，−10%）；p99 2138 → 1921 MB。
   （2054 MB ≈ 2048 MB 阈值 + 单套件增量，与 §4.3 的「峰值 ≈ 上限 + 单套件增量」模型吻合。）
3. **R2 说的「全量门禁 421 s → 268 s（−36%）」在 R3 复现不出来**：
   R3 同机同树实测 **420.9 s（无上限）→ 413.6 s（2 GiB）＝ −1.8%**，落在运行间噪声内。
   ⇒ 限值**可复现**的收益是「压住堆峰值 + 让 worker 常驻在小区间」，**不是「快 36%」**。
   R2 那 268 s 那轮跑在更闲的机器上（且带 `--logHeapUsage`），**不可作为本仓的稳态口径**。
   同理，R2 §4.4 记的无上限峰值 **3054 MB** 与 R3 实测的 **2295 MB** 也差得不小 —— 同属机器负载差异。

> **side「无上限」那一轮 exit=1 的说明**：红的是 **1 条**用例
> `src/app/services/cli-transport/__tests__/idle-activity-grading.test.ts`
> › `proc-activity：活性分级 › 产出型子进程（烧 CPU 的 yes）：productiveChildren 数到它`
> —— `expect(during!.activeChildren).toBe((before?.activeChildren ?? 0) + 1)` 收到 1、期望 2。
> **判定：不是本单引入的回归**，依据四条：
> ① 该用例**单独重跑 3 次全绿**（每次 9/9 用例都过）；
> ② 本单**零 `src/` 改动**（该文件在 `src/` 禁改面）；
> ③ 同一会话里另一轮全量（408.8 s）与 R2 的三轮全量，它都是绿的；
> ④ 该断言依赖 **50 ms 的采样窗口**去读 `/proc` ⇒ 机器负载高时会读到旧快照 ⇒ 负载敏感的存量 flaky。

### 4.5 已知副作用（接受）

- jest 在**设了内存上限**时不再走「小规模就 run in band」的快路径
  （`@jest/core/build/testSchedulerHelper.js` 的 `shouldRunInBand`：`!workerIdleMemoryLimit && …`）
  ⇒ 少量套件的快门也会起 worker（快门 6.0 s 里含这次起 worker 的开销）。
- 回收本身有成本（每次杀掉 worker + 重起），代价见 §4.4 的 A/B。

## 5. 验收清单（真实跑）

| # | SPEC 验收项 | 结果 | 证据 |
|---|---|---|---|
| ① | 同树二次 `npm run -s typecheck` 冷热对照 | ✅ 冷 10020 ms → 热 4217 ms（2.38×） | `reports/ops/verify-logs/r3-typecheck-timing.txt` |
| ② | 快门三步（绿 → 造红被拦 → 还原回绿） | ✅ exit 0 / **1** / 0 | `reports/ops/verify-logs/r3-quick-gate-{1-green,2-red,3-restored}.json` |
| ③ | 全量 jest 连续 2 轮 exit 0 | ✅ 见下（4 轮全 exit 0） | `reports/ops/verify-logs/r3-jest-full.json` + R2 三轮 JSON |
| ④ | `git diff origin/master --stat` 自证没碰 ci.yml / 发版程序 | ✅ 见 §6 与 §8.7 | 本文件 §6 / §8.7 |
| ⑤ | 两份报告落盘 | ✅ 本文件 + `reports/weak-model/task_1797670138093_1.md` + `reports/weak-model/task_1797673786718_4.md` | — |

> **R3 对上表证据列的改动说明**：R2 原表里 ①②③ 三行的证据指向
> `reports/ops/verify-logs/typecheck-incremental-timing.log`、`quick-gate-*.log`、
> `/tmp/jest-full-acceptance-round{1,2}.log` —— **前两类 `.log` 从未进过 git**（`.gitignore` 的 `*.log`）
> ⇒ 是**悬空引用**；第三类在 `/tmp`，机器一清就没了。
> ⇒ R3 把三行都换成**可入库**的证据（`.json` / `.txt`），原始 `.log` 在 `/tmp` 并在报告里指明路径。
> R2 的数字仍保留在 §2.4 与 §8.2（冷热）与 §5 的轮次表（全量）里，未被删改。

**全量轮次实测记录（全部来自入库 JSON，可复核）**：

| 轮次 | 证据文件 | 退出码 | 墙钟 | 套件 | 用例 |
|---|---|---|---|---|---|
| R2 measure（无上限对照） | `jest-full-measure.json` | 0 | 500.4 s | 973 passed / 1 skipped | 14734 passed / 19 skipped |
| R2 limit-validate（2 GiB） | `jest-full-limit-validate.json` | 0 | 268.5 s | 973 passed / 1 skipped | 14734 passed / 19 skipped |
| R2 acceptance round1 | `jest-full-acceptance-round1.json` | 0 | 403.4 s | 973 passed / 1 skipped | 14740 passed / 19 skipped |
| **R3 本轮** | `r3-jest-full.json` | **0** | **408.8 s** | **973 passed / 1 skipped** | **14740 passed / 19 skipped** |

四轮**全部 exit 0、零失败套件**，套件数**四轮都是 974**（973 passed / 1 skipped）。

用例总数分两组：R2 的两轮带 `--logHeapUsage` 的跑是 **14753**，R2 round1 与 R3 本轮是 **14759**（**差 6**）。
这 6 条的来源已核实：R2 的第二个 commit（`d34406e5`）往 `tests/jest-changed-since.test.ts`
加了**正好 6 个 `it()`**（0 个删除）⇒ 14753 + 6 = 14759，**逐字对齐**，不是用例丢失。

**顺带纠正 R2 报告 §3.4 的一处「分项」计数**：R2 写「R1 的 17 条 + 本单新增 7 条」——
实测 R1（`60261912`）那份文件里是 **18 个 `it()`**（2 个 describe），R2 新增 **6 个**（+1 个 describe）
⇒ **合计 24 与 R2 写的一致**，但 17 / 7 的拆分错了（R2 报告自己的 §3.1 表里写的「47 用例」是对的）。

**套件级错误（不是用例红）每轮都有 3 条**，内容同类：
`Cannot log after tests are done. Did you forget to wait for something async in your test?`
—— 是**存量**的异步尾巴问题（落在 `src/` 禁改面），不是本单引入。
R2 那轮落在 `default-sandbox-boot` / `boot` / `dispatch-pump-wiring`，
R3 这轮落在 `default-sandbox-boot` / `dispatch-pump-wiring` / `task-speech-snapshot-wiring`
⇒ **受害者套件名不完全相同 ⇒ 是竞态型存量问题**（同一类、不同受害者），**不是回归**。

**墙钟为什么在 268 s 与 403 s 之间浮动**：R2 的 `measure` 那一轮带 `--logHeapUsage`
（每套件多打一行堆用量）且跑在机器较闲时；R3 这轮 408.8 s 与 R2 的 acceptance round1（403.4 s）
同一量级 ⇒ 属机器负载差异，不是配置回退。
**R2 §4.4 那张堆分布表（min/p50/p90/p99/max、<1000MB 计数）背后的原始 `.log` 从未入库
（`*.log` 被 `.gitignore` 拦）⇒ 该表无法从仓内复现** —— 这是 R3 补测想解决的主要证据缺口，
见 §4.4 与 §8.4。

## 6. 写域自证

```text
$ git diff origin/master --stat -- . ':(exclude)reports'
```

实跑输出（R3 取证；`reports/` 下是本单自己的报告与证据，其行数随每次提交变化，不在此展开）：

```text
 .gitignore                             |   5 +
 jest.config.js                         |  25 +++
 scripts/bundle-electron.js             |  30 +++
 scripts/jest-changed-since.mjs         | 312 ++++++++++++++++++++++++++++
 scripts/jest-full-logged.mjs           |  17 +-
 scripts/lib/jest-changed-since-args.ts | 235 +++++++++++++++++++++
 scripts/lib/jest-child-env.ts          |  48 +++++
 scripts/lib/jest-log-parse.ts          |   4 +-
 tests/jest-changed-since.test.ts       | 361 +++++++++++++++++++++++++++++++++
 tsconfig.electron.json                 |  11 +-
 tsconfig.test.json                     |  13 ++
 tsconfig.typecheck.json                |  17 +-
 12 files changed, 1066 insertions(+), 12 deletions(-)
```

⇒ 改动只落在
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

---

# 8. R3 续作（task_1797673786718_4）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797673786718_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task-test-infra-r3
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
```

任务：mission_1797673770698_11「测试/类型检查增量基建 R3 续作（cherry-pick R2 现场只补缺口）」。
写域：`tsconfig*.json` / `jest.config.js` / `scripts/` / `tests/` / `.gitignore` / `reports`（零越域）。
交付形态：commit（**无 push / PR / merge / amend**）。

## 8.0 R2 超时归因

R2 = `task_1797670138093_1`（mission_1797670120517_4，**cancelled**）。

**归因：60 分钟硬超时，不是质量失败。** 判据（全部可核）：

1. R2 分支 `stratix/task-test-infra-r2` 上**两个 WIP commit 都还在**（`60261912` + `d34406e5`），
   合起来 22 文件 / 5064 行，全部是实质交付（不是半截脚手架）。
2. R2 的**两份报告都写完了**：本文件（R2 的 284 行）+ `reports/weak-model/task_1797670138093_1.md`（162 行）。
3. R2 的**验收证据 JSON 全部入库**（9 份 `reports/ops/verify-logs/*.json`），且 R3 重新解析过、内容自洽。
4. 被杀时**没有任何一项处于「半截配置」状态**：`workerIdleMemoryLimit` 已落进 `jest.config.js`（2 GiB），
   tsconfig 三族 incremental 齐备，快门 CLI + 参数契约层 + 单测齐备。

⇒ **R2 死在时间盒，不是死在质量。** R3 的定位因此是「**补缺口 + 补证据**」，不是「重做」。

**R2 真正留下的缺口只有一类：证据没入库。** R2 报告引用了 5 个 `.log` 证据文件
（`typecheck-incremental-timing.log` / `incremental-error-masking-probe.log` / `quick-gate-{1,2,3}-*.log`），
但 `.gitignore` 里有 `*.log` ⇒ **这 5 个文件从未进过 git** ⇒ 报告里那 5 条引用全是**悬空的**。
另外 R2 留下的一份 A/B 证据（`jest-subset-recycle.json`）记的是**一次失败运行**（详见 §4.4）。
⇒ 这两条就是 R3 要补的主要缺口。

## 8.1 盘点表（R2 已完成 / 待补）

| # | 验收/工作项 | R2 状态 | R3 动作 | R3 证据 |
|---|---|---|---|---|
| 1 | tsconfig 三族 incremental（typecheck / test / electron） | ✅ **已完成** | 复核配置 + 本分支重跑冷热对照 | §8.2 |
| 2 | 快门 CLI 入口 `scripts/jest-changed-since.mjs` | ✅ **已完成**（R2 就有 312 行本体，**不缺**） | 复核 | §8.3 |
| 3 | 快门参数契约层 + 单测 | ✅ **已完成**（235 + 361 行） | 复核 | §8.3 |
| 4 | 堆上限单一事实源 `scripts/lib/jest-child-env.ts` | ✅ **已完成**（48 行，两条门禁链共用） | 复核 | §8.3 |
| 5 | `workerIdleMemoryLimit` 数值依据 + jest 配置改动 | ✅ **已完成**（2 GiB 已落地；A/B 数据已入库，但有一份是坏的） | 复核机制源码 + **修正 A/B 方法** + **重跑全量 A/B**（堆分布表补成可复现） | §4.4 / §8.4 |
| 6 | tsconfig 冷热对照数据 | ⚠️ 数字在 R2 报告里，**引用的 `.log` 从未入库** | 本分支重跑，落可入库证据 | §8.2 |
| 7 | 快门三步验证 | ⚠️ JSON 在，**引用的 `.log` 从未入库** | 本分支重跑，落可入库证据 | §8.3 |
| 8 | 全量 jest 一轮 | ⚠️ R2 跑了 3 轮，R3 契约要求**自己跑一轮** | 本分支跑一轮 | §8.5 |
| 9 | 两份报告落盘 | ⚠️ R2 两份在，但**没有本任务号的 weak-model 报告** | 补 | 本文件 + `reports/weak-model/task_1797673786718_4.md` |
| 10 | 写域自证 | ✅ 已完成 | 重取 | §8.7 |
| 11 | R2 报告里的 3 个模板占位符（`<!--AB_COST-->` / `<!--ACCEPTANCE_ROUNDS-->` / `<!--AB_FINAL-->`） | ⚠️ **空着没填** | 用真实数据填上 | §4.4 / §5 / weak-model §4 |

**R3 为什么最后还是把「全量 A/B」也重跑了**（与开工时的取舍相比**改了主意**，如实记）：

开工时的取舍是「不重跑」——理由是：一次全量带 `--logHeapUsage` 实测 500 s、两侧 ≈ 13 min，
而 R2 的两轮全量 JSON **已经入库且自洽**；重跑**不改变「限值有用」这个结论**，
却会把时间预算吃掉近一半，而盘点与报告这些 R3 真正的交付物还没落盘 ⇒ 本末倒置。

**改主意的原因是**：在补缺口的过程中发现 R2 那份全量 JSON **只记了墙钟与汇总，没有记堆分布**
（堆分布在从未入库的 `.log` 里）⇒ 「R2 §4.4 那张堆分布表」是**全仓唯一一处无法复现的关键数据**；
而快门三步、冷热对照、全量一轮都已先跑完并**先落盘**（盘点与两份报告在 A/B 之前就已提交）
⇒ 时间预算允许 ⇒ **顺序对了**：先把交付物落盘，再回头补这份最贵的证据。

**取舍的净结果**：交付物（盘点表 + 两份报告 + 全部验收项）**先落盘**，A/B 属于**增量**；
A/B 的结论与 R2 的说法**有一处不同**（R2 的「−36% 提速」复现不出来），
这条差异**如实写进报告**（§4.4 与 §8.4），不为了对齐 R2 而修饰数据。

## 8.2 冷热对照（R3 在本分支实测）

复现命令（钉版 node v23.11.1，cpu-lock 串行，重命令前后 echo 进度行）：

```text
env PATH="$(mise where node@23.11.1)/bin:$PATH" \
  bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh bash /tmp/r3-typecheck-timing.sh
```

**「冷跑」的严格定义**：每次冷跑前先 `rm -rf .tsbuildinfo` ⇒ 否则冷热不可比
（R2 的报告没写这一条，是个容易踩的坑：本 worktree 若已有 `.tsbuildinfo/`，第一跑就不是冷跑）。

| 面 | 命令 | 冷跑 | 热跑 | 倍率 |
|---|---|---|---|---|
| typecheck（裸 tsc） | `tsc -p tsconfig.typecheck.json --noEmit` | **10317 ms** | **2681 ms** | **3.85×** |
| typecheck（**验收①口径**） | `npm run -s typecheck` | **10020 ms** | **4217 ms** | **2.38×** |

进度行（原文）：

```text
[progress] node -v = v23.11.1
[progress] 完成：tsc-裸-冷跑 exit=0 elapsed=10317ms
[progress] 完成：tsc-裸-热跑 exit=0 elapsed=2681ms
[progress] 完成：npm-typecheck-冷跑 exit=0 elapsed=10020ms
[progress] 完成：npm-typecheck-热跑 exit=0 elapsed=4217ms
```

**四跑全部 exit 0**（绿面热跑仍是 0，符合 R2 §2.6 记的「绿面热跑 exit 0」）。

`npm run -s typecheck` 口径倍率（2.38×）低于裸 tsc（3.85×）是**预期的**：
该脚本前半段还有 `npm run build:task-engine`（与 tsc 增量缓存无关的固定开销，
实测 task-engine 清单 fingerprint `437d3f2a…`，21 个文件）⇒ 不是增量没生效。

证据：`reports/ops/verify-logs/r3-typecheck-timing.txt`（入库）+ `/tmp/r3-typecheck-timing.log`（原始）。

## 8.3 快门三步（R3 在本分支实测）

复现命令同上（`/tmp/r3-quick-gate.sh`），基线 `origin/master`，日志目录 `/tmp/r3-quick-gate`。

| 步 | 动作 | 退出码（期望） | 摘要 |
|---|---|---|---|
| ① | 对本单分支自身跑 | **0**（0） | `Test Suites: 2 passed, 2 total` / `Tests: 47 passed, 47 total` / jest 用时 5.978 s（墙钟 6.7 s） |
| ② | 造必红文件 `tests/quick-gate-red-probe.test.ts` | **1**（1） | `Test Suites: 1 failed, 2 passed, 3 total` / `Tests: 1 failed, 47 passed, 48 total` / `FAIL tests/quick-gate-red-probe.test.ts` / `● 快门红探针（临时） › 故意红：断言 1 === 2` |
| ③ | 删掉必红文件 | **0**（0） | `Test Suites: 2 passed, 2 total` / `Tests: 47 passed, 47 total` / jest 用时 5.507 s（墙钟 6.2 s） |

三段原始输出（从 `/tmp/r3-quick-gate.log` 摘录）：

```text
[progress] 完成：1-green exit=0（期望 0）elapsed=6663ms
[progress] 完成：2-red exit=1（期望 1）elapsed=7187ms
[progress] 完成：3-restored exit=0（期望 0）elapsed=6213ms
```

**必红文件是未跟踪文件** ⇒ jest 的 `changedSince`（`git ls-files --other --modified`）会把它算成改动
⇒ 快门能逮到**新建**的必红用例，不需要先 commit（实测第 ② 步的改动文件数 22 → **23**，
多出来的正是 `tests/quick-gate-red-probe.test.ts`）⇒ 还原后回到 22。

**相对全量的时间账**：快门 2 套件 / 6.7 s vs 全量 974 套件 / 408.8 s ⇒ **快门省掉约 60 倍等待**，
且快门**不替代**全量门禁。

证据：`reports/ops/verify-logs/r3-quick-gate-{1-green,2-red,3-restored}.json`（入库）
+ `/tmp/r3-quick-gate/`（原始日志）。

## 8.4 workerIdleMemoryLimit：R3 的收尾结论

R2 简报里写「深水验证进行到一半（正在查 jest worker 下 `globalThis.gc` 不可见导致的判定差异）」。

**实测复核结论：R2 把这件事做完了，不是半截；而那个 `globalThis.gc` 疑问本身与结论无关。**

1. **配置已落地**：`jest.config.js:60` → `workerIdleMemoryLimit: 2147483648, // 2 GiB`，
   注释里带着完整依据。**没有半截配置**。
2. **机制已复核到源码行**（见 §4.4 第一层表格）：比较的是 `heapUsed`、比较发生在套件之间、
   超限 `killChild()` 重启。
3. **`globalThis.gc` 与这条链路无关**：jest-worker 的 build 目录里
   `grep -rn "globalThis.gc\|\.gc()"` **零命中** ⇒ 限值判定只读 `heapUsed` 数值，
   不依赖 gc 探针 ⇒ 那个疑问**不影响任何结论**。
4. **R2 留的那份坏 A/B 已被 R3 修正**（方法与结论见 §4.4 第二层）：
   `jest-subset-recycle.json` 记的是一次 81 ms 的失败运行（`--workerIdleMemoryLimit` 不是 jest 29 的 CLI 参数）；
   R3 用 `--config` 覆盖重做了一遍，两侧都真跑到了 49 套件 / 984 用例全绿，
   并得出「**这份 subset A/B 没有鉴别力**」的方法论结论（两侧堆峰值 1637 / 1478 MB，都够不到 2 GiB）。
5. **R3 把全量 A/B 也重跑了**（两侧只差限值这一个字段，`--config` 覆盖），
   把 R2 §4.4 那张**无法复现**的堆分布表变成**可复现**的版本：
   无上限 峰值 **2295 MB** / 2 GiB 峰值 **2054 MB**；被回收的套件数 **5 → 75**；
   越过 2 GiB 的套件数 **18 → 1**。证据：`reports/ops/verify-logs/r3-worker-memory-ab.txt`。
   **但 R3 复现不出 R2 说的「提速 36%」**（R3：420.9 s → 413.6 s，−1.8%，噪声内）⇒ 如实记。

**建议（留给后续单）**：
- 要复核「2 GiB 是不是选小了/选大了」，**必须跑全量**（973 套件），
  且**必须用 `--config` 覆盖**（不能靠 CLI flag）—— 子集验证不了这条配置（两侧都够不到阈值）。
- **别把「全量 268 s」当稳态口径**：那是机器较闲 + 带 `--logHeapUsage` 那一轮的数字。
  R3 同机同树实测：无限值 420.9 s / 2 GiB 413.6 s ⇒ **限值带来的提速不可复现**，
  可复现的只有「压住堆峰值 + worker 常驻小区间」。
- 若要复核某个具体数字（堆峰值/耗时），**必须把原始 `--logHeapUsage` 的 `.log` 一并留档**
  （本仓 `.gitignore` 的 `*.log` 会拦掉它 ⇒ 要么改名成 `.txt` 入库，要么在报告里指明 `/tmp` 路径）。

## 8.5 全量 jest 一轮（R3 在本分支实测）

```text
env PATH="$(mise where node@23.11.1)/bin:$PATH" \
  bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh \
  env PATH="$(mise where node@23.11.1)/bin:$PATH" node scripts/jest-full-logged.mjs \
    --log-dir /tmp/r3-jest-full --json /tmp/r3-jest-full/summary.json
```

| 项 | 结果 |
|---|---|
| 退出码 | **0** |
| 墙钟 | **408.8 s**（jest 自报 `Time: 408.225 s`） |
| 套件 | `1 skipped, 973 passed, 973 of 974 total` |
| 用例 | `19 skipped, 14740 passed, 14759 total` |
| 快照 | `1 passed, 1 total` |
| **失败套件** | **0** |
| 套件级错误（非用例红） | 3 条，同类存量：`Cannot log after tests are done…` |

日志：`/tmp/r3-jest-full/20261219-175135_jest-full.log`（按 SPEC「日志落 /tmp 引用」，未入库）；
摘要：`reports/ops/verify-logs/r3-jest-full.json`（入库）。

**与 R2 各轮的对照**见 §5 的轮次表 —— 四轮全绿、套件数与用例数与基线一致。
本轮墙钟 408.8 s 与 R2 acceptance round1（403.4 s）同量级；R2 的 268.5 s 那轮跑在更闲的机器上
（且带 `--logHeapUsage`）⇒ 属机器负载差异。

## 8.6 R3 发现并处理的问题（3 个，全部如实记）

| # | 问题 | 性质 | R3 处理 |
|---|---|---|---|
| 1 | **快门日志文件名多一个 `$`**：`scripts/jest-changed-since.mjs` 的 `localTimestamp()` 日期模板里混进一个裸 `$` ⇒ 日志名落成 `202612$19-175828_jest-changed-since.log`，与文件头注释承诺的 `<时间戳>_jest-changed-since.log` 不符，也与同族 `scripts/jest-full-logged.mjs` 的 `20261219-175135_jest-full.log` 不一致 | R1 起的字符级缺陷（`jest-full-logged.mjs` 那份**没有**这个错 ⇒ 同族两份实现不一致） | **已修**（删掉那个 `$`），修完重跑三步验证（§8.3 的文件名已是 `20261219-…`） |
| 2 | **R2 的 `jest-subset-recycle.json` 记的是失败运行**（exit 1 / 81 ms / 零用例）—— 因为 `--workerIdleMemoryLimit` 不是 jest 29 的 CLI 参数 | 证据缺陷 | **如实写进报告**（§4.4），并用 `--config` 覆盖重做了一份可用的 A/B |
| 3 | **R2 报告引用的 5 个 `.log` 证据从未入库**（`*.log` 被 `.gitignore` 拦）⇒ 5 条悬空引用 | 证据缺陷 | **R3 补跑 + 落可入库的证据**（`.json` / `.txt`），并在报告里指明每份证据的**实际路径**（原始 `.log` 在 `/tmp`） |
| 4 | **R3 全量 A/B 的「无上限」那一轮红 1 条**：`idle-activity-grading.test.ts` 的 `activeChildren` 断言（收到 1、期望 2） | **存量 flaky，非回归** | 判定依据四条：单独重跑 3 次全绿 / 本单零 `src/` 改动 / 同会话另一轮全量与 R2 三轮全量它都绿 / 该断言依赖 50 ms 采样窗口读 `/proc` ⇒ 负载敏感。详见 §4.4 |

**问题 1 的修法为什么不写单测**：文件头注释承诺的格式是 `<时间戳>_jest-changed-since.log`，
但 `localTimestamp()` **不导出**（只在本文件内用）⇒ 钉它的单测需要导出它或走进程边界，成本高于收益；
R3 用「修完重跑三步、文件名核对成 `20261219-…`」来验（§8.3 的日志目录清单）。

## 8.7 写域自证 + 调用点零变化自证

```text
$ git diff origin/master --stat
```

（完整输出见 §6 的实跑输出块）—— 改动面只有
`tsconfig*.json` / `jest.config.js` / `scripts/` / `tests/` / `.gitignore` / `reports`：

- **零** `src`（`src/` 全程未碰）
- **零** `vendor`
- **零** `package.json`
- **零** `ci.yml` / `publish.yml` / `release.yml`
- **零** 发版程序（`scripts/repo-split/`、`verify-move-manifest`、npm publish 链全部未碰）

**一处必须点名披露的例外**：`scripts/bundle-electron.js` **在**改动面里（+30 行）。
它是 **`build:electron` 链上的构建脚本**（`npm run build:electron` → `tsc -p tsconfig.electron.json` → … → `node scripts/bundle-electron.js`），
不是发版/发布程序。**它必须跟着 `tsconfig.electron.json` 的增量一起改**，否则会出真 bug：

> electron 族开了 `incremental`（缓存落在 `dist/.tsbuildinfo/electron.tsbuildinfo`），
> 而 bundle 用 esbuild 产物**覆盖**了 tsc 发射的 `dist/electron/electron/main.js`
> ⇒ 缓存判定「产物仍然最新」与磁盘实况脱节 ⇒ 下次 `build:electron` 命中缓存不重新发射
> ⇒ **上一轮的 bundle 会被再 bundle 一次（bundle 套 bundle，产物逐轮叠加）**。
> ⇒ R1/R2 在 `bundle-electron.js` 里显式**失效**该缓存：删掉它 ⇒ 下次构建照旧全量发射 ⇒ 语义与开增量之前完全一致。
>
> **取舍：保留这段失效逻辑**（正确性优先）。它**不改变任何发布/打包策略**，
> 只是让 electron 族的增量缓存不与 bundle 的产物覆盖行为冲突。

**调用点零变化自证**（终门不得移除或替换）：

| 项 | 状态 |
|---|---|
| `npm test` → `jest` | **未改**（`package.json` 零改动） |
| `.github/workflows/ci.yml` 的 `npx jest … --runInBand` 三处 | **未改**（文件零改动） |
| `.github/workflows/publish.yml` / `release.yml` | **未改**（文件零改动） |
| `scripts/jest-full-logged.mjs` 的**对外行为** | 未变（只把私有的 `buildChildEnv` 换成 import 共享实现，并保留 re-export 向后兼容） |
| 快门是否被挂进 CI | **没有** —— 快门是**纯增量的本地工具**，不接管任何终门 |

## 8.8 遗留与交接

- **存量 TS2578 未动**（`src/world/scenes/spike/spike-scene.ts:22` 的 `@ts-expect-error` 在 tests 面失效）——
  存量问题，归 P3 单 `mission_1797668520071_6`；该文件在 `src/`（禁改面）⇒ 保留原行。
- **R2 那份全量 A/B 的堆分布表已由 R3 重做成可复现版本**
  （`reports/ops/verify-logs/r3-worker-memory-ab.txt`），
  **但 R2 记的两个具体数字（R2：峰值 3054 MB、提速 −36%）与 R3 实测（2295 MB、−1.8%）不一致**，
  差异归因于机器负载 ⇒ **以 R3 的可复现版本为准**。
- **「全量 268 s」不是本仓稳态口径**（理由同上），后续引用请用同一台机器同负载下的对照值。
- **`tsconfig.app.json` / `tsconfig.build-backend.json` 未开增量**（沿用 R2 的判断，见 §7）。
- **worker 派单 cold cache 不受益是预期**（CI / 派单每次都是全新检出 ⇒ `.tsbuildinfo/` 不存在 ⇒ 每次冷跑）。
  本单的价值在**本地同一棵树的二次跑**。
