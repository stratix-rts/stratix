# Stratix 派单执行中（带载）性能基线（2026-12-27）

> **只测量，不优化。** 本报告是 [12-26 空载基线](baseline-2026-12-26.md) 与
> [12-26 带载腿](loaded-2026-12-26.md) 的**复测 + 补腿**：
> 用同一口径重测「真实派单执行中」的 RSS / CPU，并补一条 dev 形态采样腿。
> 全程零业务代码改动（改动清单见 §9；测量脚本 `scripts/perf/measure-load.sh` 的五轮演进见 §3）。

## 0. 开工状态（派单要求贴证）

```
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798344639255_3/worktree
stratix/task_1798344639255_3
$ node -v   # $(mise where node@23.11.1)/bin
v23.11.1
$ uname -r
7.2.15-4-omarchy
```

- 被测网关 commit（`/api/health` 的 `commit` 字段回报）：`e18d7b968d5f7eb5ef8d11d4b6fcf3219d887423`
- prod 腿实例 cwd = 隔离浅克隆仓 `tmp/perf-loadrepo/stratix-perf-loadprod-20261227-124735-2/`
  （`--depth=1 --no-local`，clone 时 master 基点 `1cd14c0e`——载荷工作区的内容层基点，
  与被测网关构建 `e18d7b96` 分层，见 §8 差异表第 5 行）
- 运行时：Node **v23.11.1**（仓库 `.nvmrc` 钉的版本），Linux 7.2.15-4-omarchy x64
- 采样器：仓库既有 `scripts/perf/proc-sample.sh` / `proc-tree.sh` + `sample-rss-cpu.mjs`（区间差分）
  + 本任务新增编排 `scripts/perf/measure-load.sh`（prod/dev 双腿）
- 生产产物：`scripts/perf/build-prod-copy.sh` 在隔离副本 `tmp/perf-build-20261227-121739/` 跑
  仓库既有 `npm run build:backend`（commit `e18d7b96`）

## 1. 结论速览：带载腿 vs 空载对照（同一规程、同一台机）

采样窗口：每腿 **41 拍 × 3s = 120.1s**（≥60s、间隔 ≤5s、≥24 拍）；健康门通过后静置 20s。
RSS = `/proc/<pid>/status` 的 `VmRSS`（kB→MB，1MB=1024kB）；CPU% = **区间差分**
（两次采样间 utime+stime 增量 ÷ 区间墙钟，单核百分比）——与 12-26 基线同一口径。
空载对照 = 12-26 的 `idle-control` 腿（同规程 41×3s，commit `da8268a0`，证据
`reports/perf/data/idle-control-summary.json`）。

### 1.1 三方对照

| # | 口径 | 12-26 空载对照 | 12-26 带载腿 | **本次带载腿（attempt5）** |
|---|------|----------------|--------------|---------------------------|
| — | 采样规程 | 41 拍 × 3s | 41 拍 × 3s | 41 拍 × 3s |
| — | 被测 commit | `da8268a0` | `da8268a0` | `e18d7b96` |
| — | 载荷 CLI | openclaw（砌墨） | openclaw | openclaw（试锋，archetype=openclaw） |
| 1 | **网关本体 RSS 均值** | 141.42 MB | 143.22 MB | **143.87 MB** |
| 2 | **网关本体 RSS 峰值** | 141.68 MB | 144.19 MB | **150.48 MB** |
| 3 | 网关本体 CPU% 均值 | 0.01 | 0.26 | **0.41** |
| 4 | 网关本体 CPU% 峰值 | 0.33 | 6.33 | **9.32**（峰值拍在任务收尾拍，§2.3） |
| 5 | **常驻进程数（峰值）** | 1 | 4 | **4** |
| 6 | **树合计 RSS 均值** | 141.42 MB | 161.42 MB | **233.09 MB** |
| 7 | **树合计 RSS 峰值** | 141.68 MB | 326.72 MB | **332.24 MB** |
| 8 | 树合计 CPU% 均值 | 0.01 | 0.28 | **0.65** |
| 9 | 树合计 CPU% 峰值 | 0.33 | 6.33 | **9.32** |
| 10 | 载荷 CLI RSS 峰值 | 183.10 MB | 183.09 MB | **185.63 MB** |

**带载 vs 空载对照（差值口径）**

| 指标 | 空载对照 | 本次带载 | 增量 | 倍数 |
|------|----------|----------|------|------|
| 网关本体 RSS 峰值 | 141.68 MB | 150.48 MB | +8.80 MB | 1.06× |
| 网关本体 RSS 均值 | 141.42 MB | 143.87 MB | +2.45 MB | 1.02× |
| 网关本体 CPU% 峰值 | 0.33 | 9.32 | +8.99 个百分点 | 28× |
| 树合计 RSS 峰值 | 141.68 MB | 332.24 MB | **+190.56 MB** | **2.35×** |
| 树合计 RSS 均值 | 141.42 MB | 233.09 MB | +91.67 MB | 1.65× |
| 常驻进程数（峰值） | 1 | 4 | +3 | 4× |

### 1.2 树合计峰值差值：第三个数据点落进既有稳定带

「带载−空载」的**树合计峰值差**已有三个同规程数据点：

| 数据点 | 树峰值差 | 倍数 |
|--------|----------|------|
| 12-26 第 1 轮 | +185.04 MB | 2.31× |
| 12-26 第 2 轮（repeat1） | +213.28 MB | 2.65× |
| **12-27 attempt5** | **+190.56 MB** | **2.35×** |

三个值落在 185–213 MB（均值 ≈196 MB，散布 ±7%）——**12-26 报告的核心判读
（树合计峰值差值稳定、网关本体单跑差值不稳）被第三个独立数据点复证**。
网关本体峰值差三个点分别是 +2.51 / +31.11 / +8.80 MB，依旧不成稳定口径。
绝对增量的大头始终是**载荷自己拉起的 CLI 客户端进程**（openclaw 三次 183.09–185.63 MB，几乎一致）。

## 2. 本次带载腿（attempt5）逐拍明细

### 2.1 逐进程表（`summarize-loaded.mjs` 原样输出）

| 角色 | PID | 进程名 | 采样拍数 | RSS 均值 (MB) | RSS 峰值 (MB) | CPU% 均值 | CPU% 峰值 |
|------|-----|--------|----------|----------------|----------------|----------|----------|
| 载荷子进程 | 526 | git | 1 | 188.01 | 188.01 | - | - |
| 载荷子进程 | 692 | openclaw | 18 | 184.71 | 185.63 | 0.56 | 1.00 |
| **网关本体** | 80 | MainThread | 41 | 143.87 | 150.48 | 0.41 | 9.32 |
| 载荷子进程 | 2910 | MainThread | 1 | 70.63 | 70.63 | - | - |
| 载荷子进程 | 524 | git | 1 | 7.33 | 7.33 | - | - |
| 载荷子进程 | 2927 | git | 1 | 6.75 | 6.75 | - | - |
| bwrap 沙箱 | 690 | bwrap | 18 | 2.12 | 2.12 | - | 0.00 |
| bwrap 沙箱 | 691 | bwrap | 18 | 1.26 | 1.26 | - | 0.00 |

- 树合计 RSS：均值 233.09 MB / 峰值 332.24 MB；树合计 CPU%：均值 0.65 / 峰值 9.32
- 每拍进程数：最大 4 / 最小 1

### 2.2 任务相位时间线（证据 `loadprod-attempt5-task-poll.csv`）

| 墙钟 | 事件 | 采样树所见 |
|------|------|-----------|
| 12:48:04（t+0） | 派单受理 `task_1798346884626_1` | 仅网关（133.9 MB） |
| 12:48:05（t+1） | 任务 accepted | **树峰值拍 332.24 MB**：git 建任务工作区瞬态（188.01 MB，单拍）+ 网关 |
| 12:48:07（t+3） | openclaw CLI 拉起 | 进入 4 进程稳态（网关 + bwrap×2 + openclaw） |
| t+3 ~ t+57 | **CLI 驻留 18 拍（约 54s，窗口的 45%）** | 树稳态平台 ≈326.9 MB；openclaw RSS 平台 184–186 MB |
| 12:49:03（t+59） | 任务 `completed`（run_receipt.state=done, event_count=3） | — |
| t+60 | CLI 退出 | 树回落 216.6 MB |
| t+63 之后 | 收尾完成 | 网关单进程平台 **150.5 MB**（任务后残余，高于任务前 133.9 MB） |

载荷真交付：`reports/perf/data/loadprod-attempt5-payload-summary.md`（698 字节术语表摘要），
verification `test -f …` 过门禁，dispatch 退出码 0。

### 2.3 两个读数陷阱（避免误读）

1. **树峰值拍（332.24 MB）是派单瞬态**：峰值拍里 git 正在给任务建 worktree（188 MB 单拍），
   不是稳态带载值；稳态平台是 ≈326.9 MB（17 拍）。两值都如实报告，引用时注意区分。
2. **网关 CPU% 峰值（9.32）落在 t+63 任务收尾拍**：任务执行中的网关 CPU 平台只有 0.7–1.3%；
   任务 done 后网关做收尾（事件落库/工作区收尾）那一拍冲到 9.32%。带载「执行期」的网关 CPU
   结论应引用平台值（≈1%）而非峰值。

### 2.4 网关自身口径注释（诚实披露）

任务前网关 133.9 MB → 任务后平台 150.5 MB：本腿采样窗有约一半拍数落在任务 done 之后，
均值 143.87 MB 是「任务中 + 任务后」的混合。**带载期网关本体的干净口径是 t+3~t+59 段**
（≈144–147 MB 缓升段）；峰值 150.48 MB 出现在窗内靠后位置，与 12-26「单跑网关差值不稳」
的判读一致，不做跨轮绝对值比较。

## 3. 规程与五轮尝试链（attempt1→5，全部有证物）

prod 腿五轮尝试，每轮失败都留下根因证物（`reports/perf/data/loadprod-attemptN-*`）：

| # | run_id | 通道 | 结局 | 根因（证物） |
|---|--------|------|------|--------------|
| 1 | …121820 | dsh | 派单前腿死 | 实例 cwd 用了本工作区 ⇒ 共享 gitdir 被只读沙箱咬死（`attempt1-gitdir-readonly.txt`）——**隔离自身的错，非被测代码** |
| 2 | …122208 | dsh | 派单即崩 | dsh 首启写 `~/.dsh` profile 撞 EROFS（`attempt2-home-erofs.txt`） |
| 3 | …122658 | dsh | 同上 | HOME 未透传变体（`attempt3-*`） |
| 4 | …123107 | dsh | **受理后 2s boot_crash** | CLI 环境注入被 `resolveTaskExecutionEnv` 的 BLOCKED_KEYS 剥掉（`STRATIX_CLI_ENV` 等）未达 CLI；证物 `attempt4-boot-crash-erofs.txt` + `attempt4-task-artifacts.txt` |
| 5 | …124735 | **openclaw** | **全链路成功** | 换 openclaw 通道（archetype=openclaw，状态目录 `~/.openclaw` 无首启写盘雷）；任务 completed；腿本体死于收尾段一处脚本绊线（下方） |

**12-26 成功腿的通道解读（本轮裁决）**：12-26 manifest 的 `load` 块写明
`character_kind: openclaw` + `--driver external:xunji`——CLI 种类由角色 archetype 决定，
不由 `--driver` 决定。attempt1~4 走 dsh 是通道选错，不是被测代码的问题。

**attempt5 腿本体的最后一处绊线（已修）**：收尾 proof 组里 `find | head -30` 在
`set -o pipefail` 下被 SIGPIPE 判死 ⇒ `set -e` 收割整个收尾段 ⇒ teardown/manifest 缺失、exit 1。
xtrace（PS4 带行号）+ EXIT trap 把死点钉死在 proof 文件尾部（`attempt5-payload-proof.txt` 末尾
`+L1 rc=1`）。修法：收尾段本就是「尽力取证」语义 ⇒ 该段 `set +e`（保留 xtrace 与 trap）。
**修复的活证据：dev 腿同一脚本 exit 0 全绿**（finalize.log `[exit-trap] rc=0`，
teardown/manifest 全数落盘）。attempt5 的收尾由编排员手工补收
（`attempt5-teardown-manual.txt`：端口 7631/7632 实证已释放），manifest 依 job 输出重构
（`attempt5-run-manifest-reconstructed.json`，文件头注明手工补档）。

### 3.1 与 12-26 规程的差异（全部有意，如实列出）

| # | 差异点 | 12-26 | 本次 | 为什么 |
|---|--------|-------|------|--------|
| 1 | 实例 cwd | 本工作区 | 隔离浅克隆仓 | attempt1 教训：共享 gitdir 不可被派单沙箱触碰 |
| 2 | 派单命令 | 无 `--prompt-file`/`--verification-command`，timeout 120000 | 带 `--prompt-file` + `--verification-command 'test -f …'`，timeout 900000 | 让载荷有可验证的真交付 |
| 3 | spawn env | —（未特殊化） | **零特殊化**（不注 HOME/STRATIX_CLI_ENV/MISE_*） | attempt2~4 教训：注入会被 BLOCKED_KEYS 剥掉，钉 mise 路径在 CLI 沙箱只读=自埋雷 |
| 4 | 角色 | 砌墨（openclaw） | 试锋（archetype=openclaw，现建） | 同形状复刻；角色名随本任务 |
| 5 | 载荷仓基点 | `da8268a0`（同构建） | `1cd14c0e`（master 新层） | 载荷工作区内容与网关构建分层；不影响网关口径 |
| 6 | 对照腿 | 同日空载对照 | 复用 12-26 `idle-control`（同规程 41×3s） | 空载腿与带载腿规程同构；commit 不同（`da8268a0` vs `e18d7b96`），差值口径下可接受 |

## 4. dev 形态腿（补腿，未派单——规程缺口如实披露）

dev backend（tsx 直跑 `src/stratix-gateway/index.ts`，端口 7621/7622）+ vite dev server（7623），
同一采样规程 41×3s，**不派单**（脚本头注释声明：dev 形态下收尾认领有越界风险）：

| 进程 | 采样拍数 | RSS 均值 (MB) | RSS 峰值 (MB) | CPU% 峰值 |
|------|----------|----------------|----------------|------------|
| node（backend, tsx） | 41 | 203.40 | 203.63 | 0.33 |
| node（vite dev server） | 41 | 219.40 | 220.07 | 0.33 |
| esbuild ×3 | 41 | 40.40 / 20.60 / 18.50 | 40.85 / 20.79 / 18.92 | 0.33 |
| node（68.5 MB，vite 子进程） | 41 | 68.50 | 68.50 | 0 |
| **树合计（6 进程）** | 41 | **570.63** | **572.34** | 1.00 |

dev 树 ≈571 MB 是 prod 空载树（≈141 MB）的 **4.0×**——dev 形态的成本结构（tsx + vite + esbuild×3）
与 prod 不可比，此腿只作形态参照。**缺口**：dev 腿没有派单载荷，不存在「dev 带载」数据；
收尾链 exit 0 全绿（本腿兼作 §3 收尾修复的活证据）。

## 5. 隔离边界：Stratix 侧树测不到 agent run 本体（诚实披露）

网关启动日志（`attempt5` prod-backend.log L76）：

> `[openclaw-cgroup] 网关形态：真正干活的 agent run 跑在 openclaw gateway 服务的 cgroup 内
> （memory.max=max）—— Stratix 侧的隔离组只覆盖 CLI 客户端进程；要限住 worker 本体请开
> STRATIX_OPENCLAW_EXEC=1（嵌入式 exec 形态：agent 循环是 Stratix 侧子进程）`

即：本报告测到的 openclaw（184.71 MB 均值）是 **Stratix 派生的 CLI 客户端进程**；
真正执行 agent 循环的 worker 本体在 openclaw gateway 服务的 cgroup 里，**不在 Stratix 侧
采样树内**。要测 worker 本体需 `STRATIX_OPENCLAW_EXEC=1` 嵌入式形态（本轮未测，留作后续）。

## 6. 采样参数与口径

- 窗口：41 拍 × 3s = 120.1s；健康门 = `/health` 200 且 `/api/health` `booted===true`；静置 20s
- RSS = `/proc/<pid>/status` VmRSS（kB÷1024→MB）；峰值 = 窗内最大；均值 = 窗内算术平均
- CPU% = 区间差分（Δ(utime+stime) ÷ 区间墙钟 × CLK_TCK=100，单核百分比）
- 树展开：按 ppid 从采样根递归；prod 根 = 网关 PID（attempt5: 80）；dev 根 = backend+vite 双根
- 复现命令：
  `PERF_PROD_ROOT=<build-copy> bash scripts/perf/measure-load.sh prod 120 3` /
  `bash scripts/perf/measure-load.sh dev 120 3`

## 7. 证据文件清单（`reports/perf/data/`）

- 带载腿（attempt5，成功）：`loadprod-attempt5-{summary.json,rss-cpu.csv,tree.csv,proc-sample.tsv,ps-crosscheck.csv,proc-tree.txt,task-poll.csv,dispatch-stdout.txt,dispatch-stderr.txt,payload-proof.txt,payload-summary.md,task-artifacts.txt,teardown-manual.txt,run-manifest-reconstructed.json}`
- 失败链证物：`loadprod-attempt1-*`（gitdir）、`attempt2-*`（EROFS）、`attempt3-*`、
  `attempt4-*`（BLOCKED_KEYS 剥注入 + boot_crash 栈）、`attempt1-task-cancel.json`（补档）
- dev 腿：`loaddev-{summary.json,rss-cpu.csv,tree.csv,proc-sample.tsv,ps-crosscheck.csv,proc-tree.txt,run-manifest.json,teardown.txt}`
- 12-26 对照：`idle-control-summary.json`（空载 141.42/141.68 MB）、`loaded-summary.json`、`loaded-run-manifest.json`

## 8. 结论

1. **带载腿成立**：真实派单 → openclaw 驻留 18 拍（≈54s）→ 任务 completed → 载荷真交付；
   树合计峰值 332.24 MB（稳态平台 ≈326.9），对空载 **+190.56 MB（2.35×）**。
2. **12-26 判读复证**：树合计峰值差三个数据点（+185.04 / +213.28 / +190.56 MB，±7%）稳定；
   网关本体单跑差值（+2.51 / +31.11 / +8.80 MB）依旧不稳，跨轮绝对值不可比。
3. **载荷侧成本结构**：openclaw CLI 客户端 183.09–185.63 MB 三次几乎一致；瞬时大头是
   派单瞬态（git 建 worktree，188 MB 单拍）；执行期网关 CPU 平台 ≈1%，峰值拍（9.32%）在任务收尾拍。
4. **通道裁决**：CLI 种类由角色 archetype 决定（openclaw 可用、dsh 在本机只读沙箱下必踩
   首启写盘 EROFS）；spawn env 必须零特殊化（BLOCKED_KEYS 会剥注入）。
5. **两处边界如实披露**：dev 腿未派单（无 dev 带载数据）；Stratix 侧树测不到 agent run 本体
   （openclaw 网关形态的 cgroup 边界，嵌入式形态未测）。

## 9. 改动清单（零业务代码）

- `git status --porcelain` 中全部条目均属 `reports/perf/**` 与 `scripts/perf/**`（69+ 项新文件）；
  `src/**`、`packages/**`、`package.json`、tsconfig、jest 配置零改动；未 commit、未 push、未开 PR。
- 脚本改动：新增 `scripts/perf/measure-load.sh`（prod/dev 双腿编排，五轮演进史见 §3）；
  构建产物与运行时数据全部在 gitignored `tmp/` 下（测量后已清理，见战报收尾段）。
