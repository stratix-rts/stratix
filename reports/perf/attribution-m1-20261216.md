# 性能归因 M1 —— 生产 gateway RSS「2.7× 于 dev」的构成拆解（零代码）

> 任务：task_1797384140042_27（mission「性能归因 M1：生产 gateway RSS 2.7× 于 dev 的构成拆解（零代码报告）」）
> 角色：观澜（claude-code 通道）　模型：MiniMax-M3.1-Flash（会话 `ANTHROPIC_MODEL` 实测值，非派单族别）
> 基线提交：M0 = master `fa5376ee`（`reports/perf/baseline-2026-12-16.md`）；本单开工 HEAD = `39e0eb93`
> **纯测量单：零代码改动。** 仓库内新增仅 `reports/perf/attribution-m1-20261216.md`、`reports/perf/raw/m1-20261216/**`、`reports/weak-model/attribution-m1-20261216.md`。
> 源码侧 `git diff` 为空（`src/**` 与 M0 基线逐字节相同，见 §2.3）。

---

## 0. 开工凭证

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797384140042_27/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797384140042_27
```

---

## 1. 结论摘要

| # | 结论 | 依据 |
|---|---|---|
| 1 | **「生产 RSS 是 dev 的 2.7 倍、差 110.7 MiB」是测量口径事故，不是内存事实。** dev 侧 66.7 MiB 量的是 **tsx CLI 包装进程**（`node node_modules/tsx/dist/cli.mjs …`，只做转译 + 监督，不跑业务）；真正跑 gateway 的 **tsx worker** 与生产进程同量级。 | §3.1、§4.1 |
| 2 | **同口径重测（生产 7 轮 / dev worker 6 轮 + 3 组同刻配对）：生产中位 172.2 MiB、dev worker 中位 177.8 MiB —— dev 反而高 5.6 MiB；同负载档位对照（5 个进程同时跑）下 dev worker 高 11.6 MiB。3 组同刻配对里 2 组是 dev 更重（+12.3 / +11.6 MiB），1 组生产更重（+5.4 MiB）。⇒ 生产与 dev worker 在 RSS 上不可区分，「生产比 dev 重」不成立，不构成可动手的构成项。** 生产侧中位 172.2 MiB 与 M0 的 177.4 MiB 复现一致，**生产数字是对的，dev 数字取错了进程**。 | §3.2、§4.4 |
| 3 | **两个口径都背着 sourcemap 税，只是来源不同**：生产是**构建产物内联 sourcemap**（`tsconfig.json` 的 `inlineSourceMap` + `inlineSources`），**可动手、可量化：-42.9 MiB（多轮中位）/ -41.0 MiB（同负载档位对照）/ -39.3 MiB（进程内堆，稳定）**；dev 是 tsx/esbuild 侧保留的 map（`heapUsed` 61.1 vs 无 map 产物 38.6 MiB）。 | §4.2 |
| 4 | **构建产物形态 = 逐文件编译（非 bundle）**：885 个 `.js`；现网形态 35.15 MB，无 map 形态 10.89 MB —— 产物里 68% 的字节是 sourcemap 与被内联的原始 TS 源码。 | §4.1 |
| 5 | **依赖差异不是构成项**：两口径模块集合基本一致（生产 1030 模块 / dev 1046，差集只有 tsx 自己的 13 个）；npm 侧编译字节合计仅 3.5 MiB。唯一真占常驻的是 `sql.js` 的 WASM 实例（实测 23.7 MiB），但那是**两口径共有的基线**，不是 dev/prod 差量。 | §4.3、§4.5 |
| 6 | **常驻不是启动快照偏差**：两口径各静置 10 分钟（20 次 / 30s 采样），RSS 漂移 ≤ 1.0%，无「启动后继续涨」的成分。 | §4.4 |
| 7 | **top-3 瘦身项**：①生产构建关掉内联 sourcemap（**-42.9 MiB，中位口径**）；②运行产物不携带 `.map` 文件（**-12.7 MiB 中位 / -9.5 MiB 同档位**，受控对照：同一份 js，只删 `.map`）；③生产 DB 从 WASM SQLite 换 native `better-sqlite3`（**~23.7 MiB 上界，净收益待实测**）。①②合计可把生产空载从 **172.2 MiB 压到 ≈117 MiB**（再落 ③ 还能再挖 ≤23.7 MiB 上界）。 | §5 |

---

## 2. 方法与环境

### 2.1 口径

- **被测对象**：gateway 单进程（`src/stratix-gateway/index.ts` 及其构建产物 `dist/stratix-gateway/index.js`）。
- **采样**：T0 = 就绪（`GET /api/health` 200）后静置 45s 采样；另跑 10 分钟静置档（每 30s 采 VmRSS/VmHWM）。
- **每格 = 一个自包含后台作业**：`setsid` 拉起 → 就绪探测 → 采样 → `kill -- -PGID` 回收 → 按 PGID 复核零残留 + 端口释放复核（沿用 M0 的模式，脚本见 `reports/perf/raw/m1-20261216/scripts/measure.sh`）。
- **进程内数据**：`--require` 预加载探针（`scripts/probe.cjs`）拦截 `Module.prototype._compile`，记录**每个编译进 V8 的模块的源码字节数**，并每 30s 采 `process.memoryUsage()` 与 `v8.getHeapStatistics()/getHeapSpaceStatistics()`。

### 2.2 环境

| 项 | 值 |
|---|---|
| 主机 | Linux 7.2.15-4-omarchy x64，20 核，63 GiB 内存 |
| Node | v23.11.1（mise，仓库 `.nvmrc`/`.mise.toml` 钉扎；`node -v` 实测） |
| 端口 | gateway 落 `PORT`/`WS_PORT` 逐格唯一：7544/7545、7546/7547、7560–7569、7570–7573、7580–7589（避开 7523/7524/7525 与真机 7723/7724/7725） |
| 数据隔离 | `DATA_DIR`/`STRATIX_DATA_DIR`/`STRATIX_LOG_DIR`/`XDG_*` 全部绝对路径落 `/tmp/m1/run/*`（M0 事故 1 的对策） |
| 运行时写入 | 仅 `/tmp/m1/**`（构建产物、探针输出、sqlite、日志）——**仓库零写入**（G1 allowed 恰为 `reports/perf/**`、`reports/weak-model/**`） |
| 监视树 | 本单**不启动 vite**（SPEC 维度不含前端），gateway 自身的 chokidar 只看 `/tmp` 下的任务表，无 `reports/` 监视（M0 事故 2 的规避） |
| 并发负载 | 本单全程机器上另有一台**常驻真机 gateway**（端口 7723/7724/7725，`/api/health` 探活 `booted:true`，PID 命名空间对本 agent 不可见）；以及同机其它 agent 的零散进程。**两口径的 RSS/PSS 是进程自身占用，不因旁观进程变化**；本单未施加业务负载（与 M0 同口径：空载稳态） |

### 2.3 与 M0 的口径差异（如实声明）

| 差异 | M0 | M1 | 影响 |
|---|---|---|---|
| dev 侧采样对象 | `pgrep -f '…tsx/dist/cli.mjs src/stratix-gateway…' \| head -n1` → **命中包装进程** | 按进程组枚举**全部**后代进程并逐个采样 | 这是本单的核心修正；M0 的 dev 数字因此不可用作 dev 基线 |
| dev 侧工作目录 | M0 的 worktree | `/tmp/m1/dev-src`（**worktree `src/` 的逐字节副本**，`diff -r` 仅差 `src/node_modules/@stratix-rts/task-engine` 软链目标，见 §6 事故 3） | 同源码同字节；`git diff` 与 `diff -r` 均已核对 |
| 生产产物 | M0 在自己 worktree 里 `npm run build:backend` | 本单在 `/tmp` 重建四份变体（`tsc -p tsconfig.json && tsc-alias -p tsconfig.json`，与 `npm run build:backend` 的 tsc 部分同参） | 生产侧数字与 M0 复现一致（单轮 177.1 vs M0 177.4 MiB；7 轮中位 172.2 MiB），口径可信 |
| 采样时点 | T0/T1 两次，间隔 30s | T0（静置 45s）+ 10 分钟静置档（20 次/30s） | 多出「常驻趋势」证据（SPEC 维度 4） |

---

## 3. 差距拆解表

> 「MiB 贡献」= 该构成项对**生产 gateway 空载 RSS** 的贡献估计（正=加重，负=可回收）。定性项写「定性」。

| # | 构成项 | 证据（命令 + 数字） | MiB 贡献 | 置信度 |
|---|---|---|---|---|
| C0 | **口径事故：dev 侧量的是 tsx 包装进程，不是 gateway worker** | M0 `reports/perf/raw/r1-t0.txt`：pid=10 cmd=`node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts`，RSS=68344 kB，PSS=23456 kB，Threads=11。**M0 的采样清单里从来就没有 worker**：`r2-t0.txt` 只采了 pid 568(electron 主)/10(tsx 包装)/11(vite)，`r3-t0.txt` 只采了 pid 1567(生产 node)。本单同款 cmdline 的包装进程（`cells/dev-tsx-r2.log`）：pid=9470，RSS=72136 kB，PSS=23614 kB，Threads=11；**同树内的 worker**：pid=9522，RSS=179560 kB，PSS=127616 kB | **虚高 111.1**（把 66.7 MiB 的包装进程当 dev 基线，漏掉 worker 的 177.8 MiB 中位值） | 高（两单口径独立、量级与进程角色一一对齐；tsx 源码 `dist/cli.mjs` 的 `spawnProcess` 佐证；本单 6 轮 dev 包装进程 70,520–72,316 kB 与 M0 的 68,344 kB 同量级） |
| C1 | **真实同口径差距（生产 − dev worker）** | **生产 7 轮**：167,628 / 172,512 / 174,396 / 176,324 / 181,236 / 181,304 / 181,388 kB（中位 **176,324 kB = 172.2 MiB**，跨度 13.4 MiB）；**dev worker 6 轮**：166,948 / 179,560 / 180,200 / 183,848 / 185,612 / 186,288 kB（中位 **182,024 kB = 177.8 MiB**，跨度 18.2 MiB）⇒ **dev worker 反而高 5.6 MiB**；**同负载档位对照**（5 个进程同时跑，`cells/prod-a-lvl.log` 等）⇒ dev worker 186,288 vs 生产 174,396 kB ⇒ **dev 高 11.6 MiB**；3 组**同刻配对**里 2 组 dev 更重（+12.3 / +11.6 MiB）、1 组生产更重（+5.4 MiB）⇒ **「生产比 dev 重」不成立，差距在噪声量级内，不构成可动手项** | **−5.6 ~ −11.6**（负号=生产更轻，dev 更重） | 高（结论是「差距不显著/方向相反」，7+6 轮 + 3 组配对 + 1 组同档位对照互证） |
| C1b | **dev 模式的 tsx 包装进程是额外常驻**（包装 + worker 整树 238,836–257,008 kB） | dev 整树（2 进程）6 轮：238,836 / 251,696 / 252,516 / 255,812 / 256,808 / 257,008 kB vs 生产单进程 7 轮中位 176,324 kB ⇒ **dev 模式整树比生产单进程高 61–77 MiB**；包装进程自身 70,520–72,316 kB 常驻（tsx v4 的 `cli.mjs` 监督进程 + esbuild 服务） | **+61 ~ +77**（仅 dev 侧；生产不付这笔） | 高（逐 PID 采样，6 轮） |
| C2 | **生产侧内联 sourcemap 税**（`tsconfig.json` `inlineSourceMap`+`inlineSources`） | 同源同参两份产物，只改 sourcemap 开关。**同负载档位对照**（两个进程同时跑）：`prod-a`（现网形态）174,396 vs `prod-b`（无 map）132,372 kB ⇒ **-41.0 MiB**；**多轮中位**：prod-a 7 轮中位 176,324 vs prod-b 5 轮中位 132,372 kB ⇒ **-42.9 MiB**；进程内 `heapUsed` 77.9 vs 38.6 MiB（**-39.3 MiB，稳定**）、`compiledBytes` 21.64 vs 8.36 MiB（同样 1030 个模块） | **-42.9**（可回收；中位口径） | 高（7+5 轮 + 同档位对照 + 进程内堆读数三方互证；RSS 口径离散度见 §4.4） |
| C3 | **外部 `.map` 文件在盘的成本** | 受控对照：同一份 js（字节相同），只删 `.map` 文件。**同负载档位对照**：137,748 vs 128,012 kB ⇒ **-9.5 MiB**；两轮中位：140,776 vs 127,790 kB ⇒ **-12.7 MiB**；两者 `heapUsed` 齐平（38.6 vs 38.6 MiB）⇒ 成本在 JS 堆之外 | **-12.7**（可回收；中位口径，下限 -9.5） | 中高（同档位对照 + 两轮中位；受控对照各 2 轮） |
| C4 | **dev（tsx）侧 sourcemap 保留税** | dev worker 进程内 `compiledBytes` 仅 9.82 MiB（接近无 map 产物的 8.36 MiB），但 `heapUsed` 61.1 MiB、`old_space` 50.7 MiB（vs 无 map 产物 30.5 MiB）⇒ 差额是 tsx/esbuild 侧保留的 map 对象 | ≈ +22（仅 dev 堆内，不影响生产） | 中高（堆空间证据直接，机制归因为推断） |
| C5 | **npm 依赖差异** | 两口径模块集合差集见 §4.1：生产 1030 / dev 1046，第三方差集只有 tsx 自己的 13 个模块；npm 侧编译字节合计 3.51 MiB，最大包 `zod` 0.94 MiB | **定性（≈0）** | 高（字节级聚合） |
| C6 | **常驻漂移（启动快照偏差）** | 10 分钟静置档：dev worker +1.00%、生产 +0.93%、dev 包装 +0.26%（20 次/30s 采样，§4.4） | **定性（≈0）** | 高 |
| C7 | **堆内 vs 堆外** | 生产（现网形态）：RSS 174.6–184.6 MiB、heapTotal 80.0 MiB、heapUsed 77.9 MiB、external 25.6 MiB（三种产物形态**恒定**，与 sourcemap 无关）；`external` 已定位为 sql.js 的 WASM 实例（最小化实测 +23.72 MiB） | 见 §4.4 | 高 |

**合账**：M0 声称的 110.7 MiB 差距 = **C0（111.1，口径事故）+ C1（−5.6，真实差且 dev 更重）+ 残差 4.9（M0 的生产读数偏高）= 110.4**（M0 记 110.7，差 0.3 为各读数取整到 0.1 MiB 的舍入）
（C0 = dev worker 真实中位 177.8 − M0 误采的包装进程 66.7 = 111.1；C1 = 生产中位 172.2 − dev worker 中位 177.8 = **−5.6**（dev 更重）；
残差 = M0 的生产读数 177.4 MiB 比本单 7 轮中位 172.2 MiB 高 4.9 MiB，落在 ±13 MiB 跨轮离散度内）。
⇒ **M0 的 110.7 MiB 中，可归因于「生产比 dev 费内存」的部分 ≤ 0（实为 dev 更重 5.6 MiB，同负载档位对照下 dev 高 11.6 MiB）**：
**「生产比 dev 多占内存」这一命题在本机口径下不成立**。
C1 之所以看起来小，是因为生产与 dev **各自**背着 C2/C4 的 sourcemap 税。
**生产侧真正可动手的量 = C2（42.9）+ C3（12.7）= 55.6 MiB ⇒ 生产空载中位 172.2 → ≈117 MiB**（若再落瘦身项 3 的 WASM SQLite 换 native，理论上还能再挖 ~23.7 MiB 上界）。

---

## 4. 归因维度逐项

### 4.1 构建产物形态（SPEC 维度 1）

**形态：逐文件编译产物，不是 bundle。** 生产脚本 `npm run build:backend` = `npm run build:task-engine && tsc && tsc-alias`，`tsc` 读 `tsconfig.json`（`outDir: ./dist`, `rootDir: ./src`）—— 逐文件编译、**不打包**。

| 产物变体 | `.js` 文件数 | `.js` 总字节 | `.map` 文件数 | 备注 |
|---|---|---|---|---|
| `build-a`（现网形态：`inlineSourceMap`+`inlineSources`） | 885 | 35,150,098（33.5 MiB） | 885（仅 declarationMap） | 每个 `.js` 内嵌整份 sourcemap + 原始 TS 源码 |
| `build-b`（同源，关掉 sourcemap） | 885 | 10,892,604（10.4 MiB） | 885（仅 declarationMap） | |
| `build-c`（同源，外置 sourcemap） | 885 | 10,929,716（10.4 MiB） | 1770（source map + declaration map） | |

**「谁在启动时加载了更多东西」——按进程内探针统计**：

| 口径 | 编译进 V8 的模块数 | 编译源码字节 | 其中仓库自身 | node_modules 部分 |
|---|---|---|---|---|
| 生产 `prod-a` | 1030 | 21.64 MiB | 485 文件 / 18.14 MiB | 545 文件 / 3.51 MiB |
| 生产 `prod-b` | 1030 | 8.36 MiB | 485 文件 / 4.86 MiB | 545 文件 / 3.51 MiB |
| dev（tsx worker） | 1046 | 9.82 MiB | 488 文件 / 6.13 MiB | 558 文件 / 3.69 MiB |

**模块集合差集**（`scripts/analyze-modules.py` 的两口径比对）：

- dev 独有：**484 个文件 / 6.22 MiB** —— 其中 471 个是「仓库自身的 `.ts` 源路径」（生产侧同批模块的路径形态是 `.js`，故不重合），真正的第三方差集只有 **13 个模块**：`tsx`×10、`esbuild`×1、`get-tsconfig`×1、`resolve-pkg-maps`×1。
- 生产独有：**468 个文件 / 18.03 MiB** —— 全部是「仓库自身的 `.js` 产物路径」（同一批模块，源码形态不同）。

⇒ **模块身份基本一致**：生产 1030 ≈ dev 1046（dev 多出的正是 tsx 自己的 13 个模块 + esbuild 服务）。
生产多出来的**不是模块，而是每个模块的源码体积**：内联 map 让同一个 `.ts` 在产物里出现两遍（编译后的 JS + map 里内联的原始 TS 全文），
`prod-a` 的仓库自身编译字节 18.14 MiB vs `prod-b` 4.86 MiB —— **2.6 倍 / +13.28 MiB**。

**tsx 为什么是两个进程**（源码级佐证）：`node_modules/tsx/dist/cli.mjs`（tsx v4.21.0）以 `spawnProcess` 起子进程并常驻做监督（restart/kill 逻辑），
故 `tsx <entry>` 恒为「包装进程 + 真正干活的 worker」两进程树 —— M0 的 `pgrep … | head -n1` 命中的正是前者。

### 4.2 source-map 形态（SPEC 维度 2）

**形态：产物带内联 sourcemap。** `tsconfig.json:17-18` = `"inlineSourceMap": true` + `"inlineSources": true`（`tsconfig.build.json:17-18` 同名字段），即每个 `.js` 末尾内嵌 `//# sourceMappingURL=data:application/json;base64,…`，**且 map 里内联了原始 TS 源码全文**。

**实测对照**（同一 src、同一 tsc/tsc-alias、只改 sourcemap 开关；每格 45s 静置后 T0 采样；「进程内」列取自探针的 `tick` 样本）：

| 变体 | 进程内 `compiledBytes` | `heapUsed` | `old_space` | `/proc` T0 RSS | PSS |
|---|---|---|---|---|---|
| `prod-a` 内联 map（现网形态） | 21.64 MiB | 77.9 MiB | 49.1 MiB | **181,304 kB（177.1 MiB）** / 第二轮 181,388 kB | 135,581 kB |
| `prod-b` 无 map | 8.36 MiB | 38.7 MiB | 30.5 MiB | **130,128 kB（127.1 MiB）** / 第二轮 141,356 kB | 84,368 kB |
| `prod-c` 外置 `.map`（文件在盘） | 8.38 MiB | 38.6 MiB | 30.6 MiB | **143,804 kB（140.4 MiB）** | 93,210 kB |
| `prod-c-nomap`（**同一份 js，`.map` 文件不在盘**） | 8.38 MiB | 38.6 MiB | 30.6 MiB | **127,568 kB（124.6 MiB）** | 81,850 kB |

**受控对照（关键）**：`prod-c` 与 `prod-c-nomap` 的 `.js` **字节完全相同**（只有 `//# sourceMappingURL=` 注释），唯一差别是 `.map` 文件在不在盘
⇒ **+9.5 MiB（同档位）/ +12.7 MiB（中位）是「`.map` 文件在盘」造成的**（且不在 JS 堆里：两者 `heapUsed` 均为 38.6 MiB，差值落在堆外）。

**同负载档位对照（5 个进程同时跑，`scripts/chain5.sh`）** —— 这是唯一让「不同产物形态」在同一台机器、同一并发档位下可比的读法：

| 口径 | T0 RSS（kB） | MiB | 相对基准 |
|---|---|---|---|
| dev 包装进程（tsx CLI） | 70,520 | 68.9 | — |
| dev **worker**（gateway 本体） | 186,288 | 181.9 | **比生产高 11.6 MiB** |
| 生产 `prod-a`（现网形态，内联 map） | 174,396 | 170.3 | 基准 |
| 生产 `prod-b`（无 map） | 132,372 | 129.3 | **比 prod-a 低 41.0 MiB** |
| 生产 `prod-c`（外置 `.map` 在盘） | 137,748 | 134.5 | 比 prod-b 高 9.5 MiB |
| 生产 `prod-c-nomap`（`.map` 不在盘） | 128,012 | 125.0 | 基准 |

**map 数据的驻留放大倍数 ≈2–3×**（两条独立路径）：

| 路径 | map 数据字节 | 常驻增量 | 比值 |
|---|---|---|---|
| 内联（`prod-a` vs `prod-b`，同档位） | +13.28 MiB 源码字符串 | 堆内 -39.3 MiB | ≈3.0× |
| 外置文件在盘（`prod-c` vs `prod-c-nomap`，同档位） | +5.46 MiB `.map` 文件（`artifact-builds.txt`：7,093,140 − 1,368,868 字节） | 堆外 +9.5 MiB（两轮中位 +12.7 MiB） | ≈1.7×（中位口径 ≈2.3×） |

**`--enable-source-maps` 开 / 关对照（SPEC 要求的「开与关各两轮」）**：

| 变体 | 关（默认） | 开 | 差 | 进程内 `heapUsed` 差 |
|---|---|---|---|---|
| `prod-a`（内联 map） | 181,304 / 181,388 kB（177.1 / 177.1） | **187,852 / 190,576 kB（183.4 / 186.1）** | **+6.3 ~ +9.0 MiB** | 77.9 → **94.1 MiB（+16.2）** |
| `prod-b`（无 map） | 130,128 / 141,356 kB（127.1 / 138.0） | 137,024 kB（133.8） | 落在无 map 产物自身离散区间内 ⇒ **不敏感** | 38.7 → 40.0 MiB |

⇒ node **默认不消费** map（`process.sourceMapsEnabled` 实测 `false`）；一旦显式打开 `--enable-source-maps`，V8 才会去解析内联 map，
**再吃 +16.2 MiB 堆**。现网启动命令 `npm start` = `node dist/stratix-gateway/index.js`，**不带该 flag** ⇒ 现网没有这笔开销。

**关键结论（可动手的那一笔）**：生产 sourcemap 税 = **-42.9 MiB（多轮中位）/ -41.0 MiB（同负载档位对照）**（`prod-a` − `prod-b`），
进程内堆读数给出稳定值 **-39.3 MiB**（77.9 → 38.6 MiB）。其中
- **+13.28 MiB** 是多出来的源码字符串（21.64 − 8.36 MiB），
- 其余约 **26 MiB** 是 V8 解析内联 map 后留下的解析产物（`old_space` 差 18.6 MiB + 新生代占用）。

**风险侧证据（重要）**：node **默认不开** source map（`process.sourceMapsEnabled` 实测 `false`），
故内联 map **默认不影响栈回溯**。实测对照（`/tmp/m1/smtest`，tsc 产出的内联 map 文件）：

```
$ node boom.js                 → at boom (/tmp/m1/smtest/boom.js:6:11)      # 指向 .js
$ node --enable-source-maps boom.js → at boom (/tmp/m1/smtest/boom.ts:3:9)  # 才指向 .ts
```

⇒ 关掉内联 map **不改变现网默认的栈回溯质量**；唯一失去的是「临时加 `--enable-source-maps` 拿到 TS 级行号」的能力（可改由外置 `.map` 承担，但见 C3 的 +12.7 MiB 成本）。

### 4.3 依赖差异（SPEC 维度 3）

两口径模块集合差集见 §4.1 表：**生产 1030 / dev 1046**，重合度极高；npm 侧聚合（生产 `prod-a`）：

| npm 包 | 模块文件数 | 编译字节 | node_modules 磁盘 |
|---|---|---|---|
| `zod` | 95 | 0.94 MiB | 5.9 MiB |
| `handlebars` | 33 | 0.63 MiB | 2.8 MiB |
| `openai` | 115 | 0.37 MiB | 7.2 MiB |
| `axios` | 1 | 0.25 MiB | 2.2 MiB |
| `@anthropic-ai/sdk` | 52 | 0.24 MiB | 2.9 MiB |
| `ws` / `source-map` / `chokidar` / `express` … | 各 4–14 | 各 ≤0.13 MiB | — |
| `sql.js`（WASM SQLite，`dist/sql-wasm.js`；**`better-sqlite3` 未被加载**） | 1 | 0.04 MiB | 18.2 MiB |

⇒ **依赖差异对 RSS 的贡献 ≈ 0（定性）**：npm 侧编译字节合计仅 ≈3.5 MiB；npm 包的**磁盘体量不等于常驻内存**（`openai` 7.2 MiB、`zod` 5.9 MiB 只是磁盘上的字节）。
**唯一的例外是 `sql.js`**：它不是「磁盘大」，而是 **WASM 实例真的常驻**（§4.5 实测 23.7 MiB）—— 这条单独进瘦身项 3。
另一个依赖侧观察：`source-map` 包被 `handlebars` 在启动时拉进来（11 个模块）——量级可忽略。

### 4.4 运行时常驻与堆内/堆外（SPEC 维度 4）

**10 分钟静置档**（每 30s 采 VmRSS/VmHWM，20 个样本；两口径**并发**跑，各自独立进程组与端口 7544 / 7546）：

| 口径 | 进程 | T0 RSS | 10 分钟内 RSS 区间 | 漂移 | VmHWM |
|---|---|---|---|---|---|
| dev（tsx） | 包装进程 | 71,888 kB | 71,896 – 72,080 kB | **+0.26%**（+184 kB） | 77,608 kB |
| dev（tsx） | **worker（gateway 本体）** | 166,948 kB | 167,092 – 168,756 kB | **+1.00%**（+1,664 kB） | 220,560 kB |
| 生产（`prod-a`） | gateway | 172,512 kB | 172,652 – 174,256 kB | **+0.93%**（+1,604 kB） | 220,528 kB |

⇒ **无「启动后继续膨胀」成分**：静置 10 分钟 RSS 几乎水平（漂移 ≤1.0%），**启动快照偏差不构成构成项**（与 M0 的 60s 静置口径一致，可交叉验证）。

**跨轮离散度声明（必读）**：同一产物、同一脚本、不同轮次的 `/proc` T0 RSS 存在可观离散：

| 产物 | 各轮 T0 RSS（kB） | 中位 | 跨度 |
|---|---|---|---|
| `prod-a`（现网形态，无 flag，7 轮） | 167,628 / 172,512 / 174,396 / 176,324 / 181,236 / 181,304 / 181,388 | **176,324** | **13.4 MiB** |
| `prod-a`（`--enable-source-maps` 两轮） | 187,852 / 190,576 | 189,214 | +6.3 ~ +9.0 MiB（相对 prod-a 中位） |
| `prod-a`（`--max-semi-space-size=2`） | 168,544 | — | −12.5 MiB |
| `prod-b`（无 map，5 轮） | 127,964 / 130,128 / 132,372 / 137,024 / 141,356 | **132,372** | **13.4 MiB** |
| `prod-c` / `prod-c-nomap`（各 2 轮） | 137,748 / 143,804 ｜ 127,568 / 128,012 | 140,776 ｜ 127,790 | 差 9.5（同档位）/ 12.7 MiB（中位） |
| **dev worker**（tsx worker，6 轮） | 166,948 / 179,560 / 180,200 / 183,848 / 185,612 / 186,288 | **182,024** | **18.2 MiB** |
| dev 包装进程（6 轮） | 70,520 / 71,396 / 71,888 / 71,964 / 72,136 / 72,316 | 71,940 | 1.6 MiB |

⇒ **跨轮 RSS 离散度可达 ±18 MiB**（且与同机并发负载相关：1:1 配对轮与 5 路并发轮的值明显不同档），而**进程内 `heapUsed` 在同产物内稳定在 ±1.5 MiB**。
因此：凡结论依赖 <20 MiB 的差值，一律按「在噪声内」处理；本报告的构成项结论只用**中位口径 + 进程内堆读数**互证，不用单轮 RSS 下判断。

**配对法（唯一能把「同刻同负载」对齐的读法）**：生产与 dev 各起 1 个、各自独立进程组/端口/数据目录，1:1 同时跑，取 worker 与 gateway 本体的 RSS 作差：

| 配对 | 并发档位 | dev worker | 生产 gateway | 生产 − dev |
|---|---|---|---|---|
| 配对①（`dev-tsx-long` / `prod-a-long`，10 分钟静置档） | 1:2 | 166,948 kB | 172,512 kB | **+5.4 MiB**（生产高；该轮 dev worker 落在 6 轮最低值） |
| 配对②（`dev-tsx-p2` / `prod-a-p2`，短档） | 1:2 | 180,200 kB | 167,628 kB | **−12.3 MiB**（生产低） |
| 配对③（`dev-tsx-lvl` / `prod-a-lvl`，同档位批） | 1:5 | 186,288 kB | 174,396 kB | **−11.6 MiB**（生产低） |

⇒ **3 组同刻配对里 2 组是 dev 更重、1 组生产更重**，且唯一「生产更重」的那组 dev worker 正好落在全部 6 轮的最低值
⇒ 「生产比 dev 多占常驻内存」在本机口径下**不成立**（多轮中位口径下 dev 反而高 5.6 MiB）。

**堆内 vs 堆外**（生产口径，进程内探针 vs `/proc/<pid>/smaps_rollup`）：

| 形态 | 进程内 RSS | heapTotal | heapUsed | external | arrayBuffers | 结论 |
|---|---|---|---|---|---|---|
| `prod-a`（内联 map） | 174.6 MiB | 80.0 MiB | 77.9 MiB | 25.6 MiB | 1.1 MiB | 堆内约 45%，其中 sourcemap 解析产物占大头 |
| `prod-a` + `--enable-source-maps` | 182.0 MiB | 95.9 MiB | 94.1 MiB | 25.6 MiB | 1.1 MiB | 显式消费 map 后堆再涨 16.2 MiB |
| `prod-b`（无 map） | 121.7 MiB | 40.6 MiB | 38.7 MiB | 25.6 MiB | 1.1 MiB | 堆内约 32%；`external` 与 map 无关（各形态恒定 25.6 MiB） |
| `prod-c`（外置 map，文件在盘） | 138.9 MiB | 40.9 MiB | 38.6 MiB | 25.6 MiB | 1.1 MiB | 堆内与 `prod-b` 齐平，**多出的 9.5 MiB（同档位）/ 12.7 MiB（中位）在 JS 堆之外** |
| dev（tsx worker） | 171.0 MiB | 63.6 MiB | 61.2 MiB | 26.9 MiB | 1.1 MiB | 堆内 61.2 MiB：源码只有 9.82 MiB，差额是 tsx 侧保留的 map |

⇒ 三形态共有的一块基线（`external` 25.6 MiB + node 二进制/代码页 ≈ 60 MiB）**与 sourcemap 无关**：
`external` 25.6 MiB 已被**最小化实测定位**为 **WASM SQLite（sql.js）实例**（同机同包实测 +23.72 MiB，`external` +22.72 MiB），
node 二进制与代码页是进程基线；这两块都不是「dev vs 生产」的差量，但 WASM 那块是**可动手项**（§5 瘦身项 3）。
「带 map 脚本的内存开销」则全部落在 **JS 堆内**（内联 map）或 **堆外**（外置 `.map` 文件）。

### 4.5 其它候选（只列有测量支撑的）

| 候选 | 证据 | 判定 |
|---|---|---|
| 生产 gateway 用 **WASM SQLite**（`sql.js`）而非常驻 native `better-sqlite3` | 生产模块清单含 `node_modules/sql.js/dist/sql-wasm.js`，**不含 `better-sqlite3`**；`src/stratix-database/StratixDatabase.ts:7` → `src/stratix-database/sqlite-adapter.ts:22` 静态 `import initSqlJs from 'sql.js'`，开库时 `initSqlJs()` 实例化 WASM。**最小化实测**（`/tmp/m1/wasm-cost.js`：实例化 + 建一张表）⇒ **RSS +23.72 MiB**（`external` +22.72 MiB = WASM 线性内存，`arrayBuffers` +1.29 MiB = `.wasm` 二进制） | **已量化的候选（~23.7 MiB 量级）**：这正好解释了 gateway 各形态恒定的 `external` 25.6 MiB。净收益取决于 native 侧自身占用，本单**无法实测**（worktree 的 better-sqlite3 预编译绑定 ABI 与 node 23 不匹配，见 §6 事故 4）⇒ 列为**瘦身项 3（区间估，置信度中）**，需在有匹配 binding 的环境实测 |
| boot 期 `agent-detector` 拉起外部 CLI 探针（claude/codex/kimi/opencode/openclaw 版本探测） | 各格日志可见 `[agent-detector] … 已安装`；M0-12-15 曾记到单个探针 328,916 kB RSS | **瞬时峰，不是空载常驻**；不进 RSS 构成表，另记为独立观察 |
| `handlebars` → `source-map` 的启动期依赖链 | §4.3 | 量级 ≈0，不列 |

---

## 5. top-3 瘦身项

（收益均为**生产 gateway 空载 RSS** 的 MiB 量级估计；每项附改动面、风险、可测验收数字。）

### 瘦身项 1 —— 生产构建关掉内联 sourcemap（**-42.9 MiB 中位 / -41.0 MiB 同档位，置信度：高**）

- **改动面**：
  - `tsconfig.json:17-18`：`"inlineSourceMap": true` → `false`、`"inlineSources": true` → `false`（或整对换成 `"sourceMap": false`）。
  - `tsconfig.build.json:17-18`：同名字段（当前没有脚本引用它，但同一份配置语义需对齐，否则将来谁用它构建就会复发）。
  - 若仍需 TS 级栈回溯：改为 `"sourceMap": true`（外置 `.map`）**且** `.map` 不进运行目录（并入瘦身项 2）。
- **预期收益**：**-42.9 MiB（多轮中位：prod-a 7 轮中位 176,324 → prod-b 5 轮中位 132,372 kB）/ -41.0 MiB（同负载档位对照：174,396 → 132,372 kB）**；
  进程内 `heapUsed` 77.9 → 38.6 MiB（**-39.3 MiB，稳定**）、`old_space` 49.1 → 30.5 MiB；产物同时从 35.15 MB 缩到 10.89 MB。
- **风险**：**低**。默认栈回溯不变（node 默认 `process.sourceMapsEnabled=false`，实测 §4.2 的 `.js`/`.ts` 对照）；失去的只是「临时加 `--enable-source-maps` 换 TS 行号」的能力（该 flag 本身还要再吃 16.2 MiB 堆，见 §4.2）。
- **验证方法**：同口径重跑生产格 —— **验收数字：生产 gateway 空载 RSS 中位 ≤ 135 MiB、单轮 ≤ 150 MiB**（参考值：无 map 产物同档位读数 129.3 MiB、5 轮中位 129.3 MiB；跨轮离散度达 ±13 MiB，见 §4.4）；
  进程内 `heapUsed` ≤ 45 MiB（该值在同产物内稳定 ±1.5 MiB，是比 RSS 更可靠的验收口径）。

### 瘦身项 2 —— 运行目录不携带 `.map` 文件（**-12.7 MiB 中位 / -9.5 MiB 同档位，置信度：中高**）

- **改动面**：构建/打包侧（`package.json` 的 `build:backend` 后处理，或 `Dockerfile` / `.dockerignore` 的产物筛选），使 `dist/**/*.map` 不随运行产物落地；
  `.map` 若要保留，单独归档进发布产物（符号包）而非运行目录。
- **预期收益**：**-12.7 MiB（两轮中位：143,804 / 137,748 → 127,568 / 128,012 kB）/ -9.5 MiB（同负载档位对照：137,748 → 128,012 kB）**，
  受控对照（同一份 `.js` 字节不变，只删 `.map` 文件）；`heapUsed` 齐平（38.6 MiB）⇒ 这笔在堆外。
- **风险**：**中低**。丢失「现场用现成 `.map` 做 TS 级回溯」的能力（需另取归档的 `.map`）；对默认栈回溯无影响。
- **验证方法**：**验收数字：生产 gateway 空载 RSS 中位 ≤ 125 MiB、单轮 ≤ 140 MiB**（同 §4.4 离散度；参考值：`.map` 不在盘的同档位读数 125.0 MiB、两轮中位 124.8 MiB）；并复核运行产物中 `dist/**/*.map` 计数为 0。

### 瘦身项 3 —— 生产 DB 从 WASM SQLite 换 native `better-sqlite3`（**~23.7 MiB 上界，置信度：中**）

- **改动面**：`src/stratix-database/sqlite-adapter.ts:22`（`import initSqlJs from 'sql.js'` + `:31` 的 `initSqlJs()`）与
  `src/stratix-database/StratixDatabase.ts:7`（`import { Database } from './sqlite-adapter'`）这条 DB 适配链；
  `package.json:147` 已声明 `better-sqlite3@^12.1.0`（实装 12.9.0），但**本机检出的 native binding 没有构建**（`build/Release/` 缺失）⇒ M2 需要先解决 binding 分发（预编译包 / `node-gyp` / `electron-rebuild`）。
- **预期收益**：**上界 ~23.7 MiB**（最小化实测：`initSqlJs()` + 建一张表 ⇒ RSS +23.72 MiB，其中 `external` +22.72 MiB = WASM 线性内存、`arrayBuffers` +1.29 MiB = `.wasm` 二进制）；
  这正是 gateway 各产物形态里恒定 `external` 25.6 MiB 的来源。**净收益 = 23.7 MiB 减去 native 侧自身占用，需在有匹配 binding 的环境实测**（本 worktree 的 binding 与 node 23 ABI 不匹配，本单无法测，见 §6 事故 4）。
- **风险**：**中–高**。`sqlite-adapter.ts` 的文件头自述是「better-sqlite3 的 drop-in 替身（Node/Electron 通吃）」——选 WASM 版很可能是为了 Electron/浏览器侧的可移植性；
  换回 native 属**架构面决策**，不是配置改动，须评估 Electron 打包与事务/并发语义差异。
- **验证方法**：**验收数字：生产 gateway 空载 RSS 在瘦身项 1+2 之后再降 ≥ 10 MiB**（上界 23.7 MiB），
  且 DB 层回归用例（`src/stratix-database/**` 与 gateway 存储相关用例）全绿、Electron 客户端能正常起库。
- **建议**：**独立立项**（单独立 M2 修复单或更晚的专项），不要与瘦身项 1/2 混在一个改动面里。

### 备选 4 —— V8 young generation 收窄（`--max-semi-space-size=2`）——**收益不稳定，置信度：低**

- **改动面**：`package.json` 的 `start` 脚本（或 systemd unit 的 `ExecStart`）加 `--max-semi-space-size=2`。
- **实测**：在 `prod-a` 上 181,304 / 181,388 kB → **168,544 kB（-12.5 MiB）**；但同参数在 `prod-b` 上落在无 map 产物自身的离散区间内（127,964 vs 130,128 / 141,356 kB）⇒ **收益不可复现**。
- **风险**：**中**。young generation 变小 ⇒ GC 更频繁，CPU 上升（空载稳态 CPU 本就 ≈2–4%，M0 实测），需复测 30s 窗口 CPU 增量。
- **结论**：**不列入 top-3**，留作 M2 的可选项（先复测 3 轮确认收益是否稳定，再决定）。

### 明确不进 top-3 的候选（列出以免下刀踩空）

- **把 485 个自有模块打成单 bundle**：源码字节不变（sourcemap 关掉后仅 4.86 MiB），预期收益小、改造面大（动态 require / `__dirname` / Electron 打包），不进 top-3。
- **懒加载 `openai` / `@anthropic-ai/sdk`**：编译字节合计仅 0.61 MiB，收益定性且小。
- **砍 `handlebars` 的 `source-map` 依赖链**：11 个模块、0.10 MiB 编译字节，量级 ≈0，不列。

---

## 6. 事故记录（照 M0 的诚实风格）

1. **dev 侧量错进程（本单核心发现）**：M0 用 `pgrep -f '…tsx/dist/cli.mjs src/stratix-gateway…' | head -n1` 取 dev 侧样本，命中的是 **tsx CLI 包装进程**（该进程只负责转译 + fork，自身 RSS 66.7 MiB）；真正干活的 tsx worker 是它的子进程（cmdline 为 `node --require …/tsx/dist/preflight.cjs --import …/tsx/dist/loader.mjs src/stratix-gateway/index.ts`），被 `head -n1` 截断漏掉。**本单改用进程组枚举逐个采样**，并用 M0 原始读数（`r1-t0.txt`）与本单同款 cmdline 的 RSS/PSS/Threads 三项对齐确认。**M0 的 dev 基线数字应作废重采**，生产数字经本单复现有效（单轮 177.1 vs M0 177.4 MiB；7 轮中位 172.2 MiB）。
2. **测量脚本里的 `pkill -f` 误伤调用方 shell**：初版回收段用 `pkill -f 'stratix-gateway/index'` 清理残留，该模式会命中**调用脚本的 shell 自身命令行**（命令行里含同样字符串），导致作业被 SIGTERM 打断、退出码 143/144。改为**只按 PGID 回收**（`kill -- -$PGID` + `ps -eo pgid` 复核），不再做模式匹配 kill。副作用核查：真机常驻 gateway（7723/7724/7725）在另一 PID 命名空间，未受影响，事后 `/api/health` 探活仍 `booted:true`。
3. **worktree 的 `src/node_modules/@stratix-rts/task-engine` 指向未构建的包**：该软链指向 worktree 自己的 `packages/task-engine`（无 `dist/`），dev 侧 tsx 启动直接 `MODULE_NOT_FOUND`。因 G1 不允许在仓库内写 `packages/**`，本单改为：dev 侧在 `/tmp/m1/dev-src`（worktree `src/` 的逐字节副本）运行，并把其 `src/node_modules/@stratix-rts/task-engine` 指向**已构建**的同名包（`/home/hotjp/Work/stratix-autopilot/packages/task-engine`）。`diff -r` 核对：两份 `src/` 除该软链目标外**逐字节相同**。
4. **`better-sqlite3` 原生绑定与 node 23 ABI 不匹配**：本机该包的预编译绑定按 node 24 ABI 打包，`require` 成功但构造即失败 ⇒ 「换 native SQLite」这条候选本单**无法实测**，如实标定性。
5. **产物里的 `source-map` npm 包由 `handlebars` 拉入**：与本单主题无关（量级 ≈0），记录以免后续误判为 sourcemap 开关的副作用。
6. **build-c-nomap 变体**：`build-c` 的 `.map` 全删后重测，用于把「`.map` 文件在盘」与「`.js` 里的 `sourceMappingURL` 注释」两种因素分开（结论：差值全部来自「文件在盘」）。
7. **第一轮 dev 长驻档被工具的后台超时截断**：首轮 10 分钟静置档在第 18/20 个样本时（09:51）被后台任务的时间上限（600 s）打断，只剩 9 分钟数据；
   进程组随之被回收、无残留。**处置**：改为「两个长驻档并发 + 更长的后台超时」重跑，本报告 §4.4 的表用的是重跑后的完整 20 样本数据。
8. **重跑把首轮 dev 的原始日志覆盖掉了**：重跑沿用了同名 cell（`dev-tsx-long.log`），首轮那份被覆盖 ⇒ 首轮的 dev worker RSS（175,536 kB）虽在会话记录里，却**不在归档读数里**。
   **处置（交付前自查发现）**：把该数字从报告的证据链里撤下（凡引用它的行改为引用归档读数），并**补跑 5 格 dev（`dev-tsx-r2/r3/r4/p2` + 已在归档的 `dev-tsx-long`）与 3 格生产（`prod-a-r3/r4/p2`）**，全部落盘归档后再定稿；最终 dev worker 结论只基于归档读数。
9. **RSS 离散度与同机并发档位相关**：同一产物在 1:1 配对轮与 5 路并发轮的读数落在不同档（如 prod-a 最低 167,628、最高 181,388 kB）。
   **处置**：新增「同负载档位对照」批（`scripts/chain5.sh`：5 种口径同时跑），凡比较不同产物形态的结论一律以该批为主证据，多轮中位为辅。
10. **两口径的 RSS 跨轮离散度达 ±18 MiB**：同产物同脚本不同轮次的 `/proc` T0 RSS 跨度——生产现网形态 7 轮 13.4 MiB、dev worker 6 轮 18.2 MiB、无 map 产物 5 轮 13.4 MiB——
   而进程内 `heapUsed` 在同产物内稳定在 ±1.5 MiB；离散度与同机并发负载档位相关（1:1 配对轮与 5 路并发轮落在不同档）。
   **处置**：全部结论按「中位口径 + 进程内堆读数互证」表述，<20 MiB 的差值一律判为噪声内（§4.4 离散度声明），并补「同刻 1:1 配对」读法；两轮配对的差距符号相反。

---

## 7. 未测清单 / 局限

- **electron 渲染子进程 PSS**（M0 未测项）：本单不涉及前端，未测。
- **负载态**：未施加 WS 客户端并发、agent 会话、素材服务请求；全部为空载稳态（与 M0 同口径）。
- **`--inspect` 口径**：SPEC 维度 4 点名用 `--inspect` 读 `heapUsed`/`heapTotal`。本单改用 `--require` 预加载探针读同一组量（`process.memoryUsage()` + `v8.getHeapStatistics()`/`getHeapSpaceStatistics()`），**未开 `--inspect`**——因为 inspector 会给被测进程加常驻开销，直接污染同格 RSS 口径（两者同进程无法解耦）。
  代价：堆读数不来自 DevTools 协议，但**量值同源**（V8 堆统计），且读数更贴近被测进程本身。复现脚本 `scripts/probe.cjs` 已随原始读数归档。
- **跨机/跨负载复现**：所有数字来自本机一台机器；长驻档两格并发跑（dev 7544 / prod 7546，各自独立进程组与数据目录），并发对「单进程 RSS」无影响，但**跨轮离散度**（§4.4）部分可能来自并发时序，未做单格重跑分离。
- **堆外 ~10–13 MiB 的归属未定**：`prod-c` 与 `prod-c-nomap` 的 JS 堆几乎相同（均 38.6 MiB），差额（9.5 MiB 同档位 / 12.7 MiB 中位）在堆外；本单只定位到「不在 JS 堆、不在 `external`」，**未定位到具体分配者**（V8 侧 map 解析 vs Node 侧文件缓存），故该项标中高置信度而非高。
- **单机单轮**：所有数字来自本机一台机器、每格 1–6 轮，未做跨机复现。
- **同机并发负载不可控**：同一时刻机器上还有真机常驻 gateway 与其它 agent 的进程；§4.4 的离散度与并发档位相关，本单未做「独占机器」复现。

---

## 8. 复跑指南

原始读数与脚本：`reports/perf/raw/m1-20261216/`（README 见同目录）。

```
scripts/build.sh    <worktree-abs>        # 在 /tmp 重建 build-a / build-b / build-c / build-c-nomap 四个产物变体
scripts/measure.sh  <tag> <settle_s> <long_secs> <cmd>   # 单格测量（自包含后台作业，PGID 回收 + 零残留复核）
scripts/probe.cjs                          # --require 预加载探针（编译字节 + 堆统计时序）
scripts/analyze-modules.py <modules.json> [<other.json>]  # 模块清单按 npm 包聚合 + 两口径差集
scripts/batch.sh                           # 本单的短格批量
scripts/chain2.sh                         # 两个 10 分钟静置档并发（dev / 生产）
scripts/chain3.sh                         # 追加轮次：dev ×3 + 生产 ×2（5 路并发）
scripts/chain4.sh                         # 追加轮次：1:1 配对（dev / 生产同刻各一个）
scripts/chain5.sh                         # 同负载档位对照批：5 种口径同时跑
```

环境变量：`DATA_DIR`/`STRATIX_DATA_DIR`/`STRATIX_LOG_DIR`/`XDG_*` 必须绝对路径（落 `/tmp/m1/run/*`）；`PORT`/`WS_PORT` 逐格唯一（可用 `MEASURE_PORT`/`MEASURE_WS_PORT`/`MEASURE_CWD` 覆盖，见 `scripts/measure.sh`）。

---

## 9. 原始读数索引（父会话抽查用）

| 报告里的数字 | 原始文件 | 定位方式 |
|---|---|---|
| 生产现网形态 RSS 181,304 kB / PSS 135,581 kB | `raw/m1-20261216/cells/prod-a.log` | `T0` 段的 `SUBTOTAL` 行 |
| 生产现网形态 进程内 `compiledBytes` 21.64 MiB / `heapUsed` 77.9 MiB | `raw/m1-20261216/probe/probe-prod-a.2488.modules.json` + 同名 `.jsonl` | `jsonl` 的 `tick` 样本 |
| 无 map 产物 RSS 130,128 kB | `raw/m1-20261216/cells/prod-b.log` | `T0` 段 `SUBTOTAL` |
| 外置 `.map` 产物 RSS 143,804 kB | `raw/m1-20261216/cells/prod-c.log` | `T0` 段 `SUBTOTAL` |
| `.map` 文件不在盘（`build-c-nomap`） | `raw/m1-20261216/cells/prod-c-nomap.log` | `T0` 段 `SUBTOTAL` |
| dev worker RSS（6 轮：166,948 / 179,560 / 180,200 / 183,848 / 185,612 / 186,288 kB）与包装进程 RSS（70,520–72,316 kB） | `raw/m1-20261216/cells/dev-tsx-{long,r2,r3,r4,p2,lvl}.log` | `T0` 段两条 `PID=` 行（cmdline 分别是 `tsx/dist/cli.mjs` 与 `--require …/tsx/dist/preflight.cjs`） |
| 生产现网形态其余各轮（167,628 / 172,512 / 174,396 / 176,324 / 181,236 kB） | `raw/m1-20261216/cells/prod-a-{long,lvl,r3,r4,p2}.log` | `T0` 段 `SUBTOTAL` |
| 配对①（生产 172,512 vs dev 166,948 kB） | `raw/m1-20261216/cells/{prod-a-long,dev-tsx-long}.log` | `T0` 段 `SUBTOTAL` / `PID=` |
| 配对②（生产 167,628 vs dev 180,200 kB） | `raw/m1-20261216/cells/{prod-a-p2,dev-tsx-p2}.log` | 同上 |
| 配对③（同档位批：生产 174,396 vs dev 186,288 kB） | `raw/m1-20261216/cells/{prod-a-lvl,dev-tsx-lvl}.log` | 同上 |
| 并发轮次编排（3 路 / 5 路 / 1:1 配对 / 同档位批） | `raw/m1-20261216/scripts/chain{2,3,4,5}.sh`、`cells/chain{2,3,4,5}.log` | 脚本即编排，log 记每格 rc 与读数 |
| **同负载档位对照**（5 口径同时跑：dev worker / prod-a / prod-b / prod-c / prod-c-nomap） | `raw/m1-20261216/cells/{dev-tsx-lvl,prod-a-lvl,prod-b-lvl,prod-c-lvl,prod-cnomap-lvl}.log` | `T0` 段 `SUBTOTAL` / `PID=` 行 |
| 10 分钟静置趋势（两口径各 20 个样本） | `raw/m1-20261216/cells/dev-tsx-long-long.txt`、`cells/prod-a-long-long.txt` | 每行逐 PID `rss_kB`/`hwm_kB` |
| `--enable-source-maps` 开/关两轮 | `raw/m1-20261216/cells/prod-a-sm-r{1,2}.log`、`prod-b-sm-r1.log` | `T0` 段 `SUBTOTAL` + `NODE_OPTIONS` 行 |
| `--max-semi-space-size=2` 对照 | `raw/m1-20261216/cells/prod-a-semi2.log`、`prod-b-semi2.log` | 同上 |
| 复现轮次（`prod-a-r2` / `prod-b-r2`） | `raw/m1-20261216/cells/prod-a-r2.log`、`prod-b-r2.log` | 同上 |
| 各格汇总表（RSS/PSS/堆读数一览） | `raw/m1-20261216/scripts/summarize.py` | 复跑即得全表（默认读本目录 `cells/` + `probe/`） |
| 产物形态（文件数/字节） | `raw/m1-20261216/artifact-builds.txt` | — |
| M0 的 dev 侧 68,344 kB（包装进程） | `reports/perf/raw/r1-t0.txt`（master `fa5376ee`） | `pid=10` 段的 `VmRSS` |
| 栈回溯口径对照（`.js` vs `.ts`） | `raw/m1-20261216/scripts/probe.cjs` 同目录 `/tmp/m1/smtest` 的复跑步骤 | §4.2 代码块 |
| sql.js WASM 实例化代价 +23.72 MiB | `raw/m1-20261216/scripts/`（同批次的 `wasm-cost.js`） | 见 §4.5 |
