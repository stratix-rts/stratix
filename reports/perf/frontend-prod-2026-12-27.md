# 前端生产形态性能对照：vite 生产静态面 + electron 生产形态（2026-12-27）

> **只测量，不优化。** 本报告补齐 [baseline-2026-12-26.md](baseline-2026-12-26.md) §8 第 3 条点名的
> 「前端 vite 生产静态面」这一腿，以及 [baseline-2026-12-15.md](baseline-2026-12-15.md) §9.4 预留但未测的
> 「electron 生产形态」这一腿。全程零业务代码改动（改动清单见 §10）。

## 0. 开工状态（派单要求贴证）

```
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798308370278_60/worktree && pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798308370278_60/worktree
stratix/task_1798308370278_60
```

- 被测 commit（由 `/api/health` 的 `commit` 字段回报，与本工作区 HEAD 一致）：`52c97e049f0e8f779471925358247f01d303ef16`
- 运行时：Node **v23.11.1**（mise 钉的版本），Linux 7.2.15-4-omarchy x64，Electron **33.4.11**
- 前端构建链：world 检出（`/home/hotjp/Work/stratix-world`）的 vite **7.3.8**
- 采样器：仓库既有 `scripts/perf/sample-rss-cpu.mjs`（区间差分 CPU + 树合计）+ 既有 `scripts/perf/proc-sample.sh`（RSS/PSS/线程/anon/file）
- 编排与隔离：本任务新增 `scripts/perf/build-frontend-prod-copy.sh` / `measure-frontend-prod.sh` /
  `launch-electron-prod.sh` / `static-surface-inventory.mjs` / `summarize-frontend-prod.mjs`
- 采样窗口：每轮 **16 拍 × 4s = 60.1s**（≥60s、间隔 ≤5s，同 12-26 baseline §2 口径）；就绪后静置 20s
- 轮次：每腿 **3 轮**，取跨轮中位 + 离散（min–max）

---

## 1. 结论速览

### 1.1 三条腿的同表头对照（与 12-26 baseline §1 同表头）

| # | 腿 | 角色 | 进程数 | RSS 中位 (MB) | RSS 离散 (min–max) | PSS 中位 (MB) | PSS 离散 (min–max) | 线程 | CPU% 均值 | CPU% 峰值 |
|---|----|------|--------|----------------|--------------------|---------------|--------------------|------|----------|----------|
| A | **vite 生产静态面**（prod 网关 `STRATIX_SERVE_FRONTEND=1` 代发） | prod 网关主进程 | 1 | **137.82** | 133.95–137.95 | **89.11** | 86.95–89.61 | 11 | 0.03 | 0.25 |
| A′ | **同场对照**（prod 网关，**不开**静态托管） | prod 网关主进程 | 1 | **135.87** | 128.19–138.51 | **88.62** | 80.21–90.50 | 11 | 0.02 | 0.25 |
| B | **electron 生产形态**（file:// 读构建静态面） | electron 主进程 | 1 | 174.32 | 171.81–174.93 | 73.54 | 70.47–73.64 | 36 | 0.08 | 0.50 |
| B | 同上 | 渲染进程（--type=renderer） | 1 | 114.82 | 114.24–115.18 | 48.74 | 46.69–48.98 | 16 | 0.08 | 0.50 |
| B | 同上 | GPU 进程（--type=gpu-process） | 1 | 67.65 | 67.23–67.92 | 25.95 | 25.60–26.33 | 25 | 0.28 | 0.50 |
| B | 同上 | utility 进程（--type=utility） | 1 | 76.09 | 75.95–76.10 | 18.87 | 18.41–19.27 | 9 | — | 0.00 |
| B | 同上 | zygote ×3（--type=zygote） | 3 | 127.12 | 126.92–127.22 | 20.08 | 20.02–20.11 | 1 | — | 0.00 |
| B | 同上 | **electron 全树** | **7** | **560.31** | 557.20–560.54 | **186.77** | 182.91–187.17 | — | 0.44 | 2.00 |

### 1.2 与 12-26 baseline dev / prod 表的同表头对照

12-26 baseline 的 dev/prod 两腿数字直接引用（§1.1 / §1.2），本表三列分别是它的 dev、它的 prod、本次补的两腿：

| 口径 | dev（12-26 §1.1） | prod（12-26 §1.2） | **本次 A′（prod 对照）** | **本次 A（prod 静态面）** | **本次 B（electron 壳）** |
|------|------------------|------------------|----------------------|----------------------|----------------------|
| 常驻进程数 | 6 | 1 | 1 | 1 | 7（+1 个独立 7524 后端，不在壳树内） |
| 网关本体 RSS (MB) | 219.84（tsx loader 子进程） | 135.33 | 135.87 | 137.82 | —（壳不持网关） |
| 网关本体 PSS (MB) | 171.59 | 90.61 | 88.62 | 89.11 | — |
| 前端承载侧 RSS (MB) | vite 194.24 + esbuild 38.43 = **232.67** | **无**（prod 腿不含前端） | **0**（静态面由网关代发） | **0**（同上） | **560.31**（electron 树承担） |
| 前端承载侧 PSS (MB) | 143.79 + 31.35 = **175.14** | — | **0** | **0** | **186.77** |
| 树 CPU%（空载稳态） | 0.22 | 0.01 | 0.02 | 0.03 | 0.44 |

**读法（同口径、同机、不同日）：**

1. **前端承载侧的 dev → prod 落差 = 232.67 MB RSS / 175.14 MB PSS，且省掉 2 个常驻进程。**
   prod 侧**不需要任何前端常驻进程**：静态面由 prod 网关的 `express.static` 代发（`src/stratix-gateway/index.ts:1659`）。
2. **静态面本身的常驻增量 ≈ 0（不显著）**：同场对照 A′ vs A 的 Δ = **+1.95 MB RSS / +0.49 MB PSS**，
   两条腿各自的跨轮离散（RSS 128.19–138.51 vs 133.95–137.95）完全重叠 ⇒ 落在噪声内，
   结论是「挂上 33 MB 静态面不涨常驻内存」。
3. **交叉验证成立**：本次 A′（prod 网关不开静态托管）**135.87 RSS / 88.62 PSS** 与 12-26 的 prod 腿
   **135.33 / 90.61** 高度一致（RSS +0.4%、PSS −2.2%）⇒ 12-26 的 prod 腿数字**可复现**，
   本报告的跨腿对照可信。
4. **RSS 与 PSS 在「桌面壳」形态给出相反结论**（12-15 §10 第 2 条点名的坑，这里又踩到一次）：
   electron 的 7 个进程共享同一份 ~186 MB 的 electron 二进制映射 ⇒ RSS 按进程**重复计**，
   PSS 则按映射者均摊。⇒ **报收益以 PSS 为准**（详见 §1.3）。

### 1.3 全树对照（dev 全树 vs prod 服务形态 vs prod 桌面壳形态）

| 形态 | 进程数 | 树 RSS 中位 (MB) | 树 PSS 中位 (MB) | 备注 |
|------|--------|------------------|------------------|------|
| **dev 全树**（12-26 §1.1，tsx + 网关 + 2×esbuild + vite + esbuild） | 6 | 559.12 | 401.78 | 12-26 单轮数据 |
| **prod 全树 · 服务进程形态**（本次 A：网关代发静态面） | 1 | **137.82** | **89.11** | 前端零常驻进程 |
| **prod 全树 · 桌面壳形态**（本次 A + B：服务 + electron 壳） | 8 | **698.13** | **275.88** | RSS 比 dev 全树**高 24.9%**，PSS 比 dev 全树**低 31.3%** |

⇒ 一句话：**prod 把「前端承载」从 232.67 MB RSS / 175.14 MB PSS 的两个常驻进程，压成 0；
但如果桌面形态还要带 electron 壳，全树 RSS 反而比 dev 高（共享页被重复计），PSS 才低 31.3%。**
换句话说：**桌面形态的内存结论必须用 PSS 口径讲，RSS 会给出相反的答案。**

### 1.4 静态面的字节面（prod 独有的维度）

| 项 | 值 |
|----|-----|
| 产物文件数 | 72 |
| 总体积 | **33,239,709 B（33.24 MB）** |
| gzip 后 | 15,221,940 B（15.22 MB，压缩比 0.458） |
| 入口 HTML 实际引用的载荷 | **2,975,229 B（2.98 MB）** |
| 最大三项 | `main-D1ETnFlV.js` 1,726,794 B、`phaser-PXJJ-EWW.js` 1,208,130 B、`main-*.js.map` 9,681,786 B |
| sourcemap 占比 | 两个 .map 合计 19,811,038 B ≈ **59.6%**（不进浏览器载荷） |

dev 侧没有对应数字：vite dev server 是**按需模块图，不落盘** ⇒ 字节面只有 prod 腿有。

---

## 2. 测量方法与口径（每行数据可复算）

| 项 | 口径 |
|----|------|
| RSS | `/proc/<pid>/status` 的 `VmRSS`（kB）÷1024 → MB（含共享页全量） |
| PSS | `/proc/<pid>/smaps_rollup` 的 `Pss`（kB）（共享页按映射者均摊，"实际占用"口径） |
| 线程 | `/proc/<pid>/status` 的 `Threads` |
| CPU% | **区间差分**：Δ(utime+stime) ÷ (区间墙钟 × CLK_TCK) × 100（单核百分比，>100 = 多核并行） |
| 进程树 | `/proc/<pid>/stat` 的 ppid 逐层展开（含孙子） |
| 采样节拍 | 4s/拍 × 16 拍 = 60.1s（≥60s、间隔 ≤5s） |
| 就绪门 | 静态腿：`/health` 200 **且** `/api/health` 的 `booted === true` **且** `GET /index.html` 命中构建产物（text/html + `<!DOCTYPE html>`）+ `GET /assets/main-*.js` 200 且 >1000 B<br>electron 腿：主进程日志出现 `[Electron] Loading from local file: <dist/frontend/index.html>`（= 真走 file:// 而非 dev server）**且** 树内存在 `--type=renderer` 进程 |
| 静置 | 就绪后静置 20s（吸收启动期一次性开销：SQLite 初始化、路由装配、agent 探测） |
| 跨轮汇总 | 每腿 3 轮 ⇒ 逐轮取中位后再取跨轮中位；离散用跨轮 min–max |
| 主口径 | **PSS 为主**、RSS 为附注（依 12-15 baseline §10 第 2 条：RSS 与 PSS 在 dev/prod 对照上会给出相反结论） |

---

## 3. 采集命令原文（可复现）

### 3.1 一键复跑（三条腿）

```bash
cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798308370278_60/worktree
export PATH="$(mise where node@23.11.1)/bin:$PATH"

# ① 隔离副本里构建三件套：prod 网关 + vite 生产静态面 + electron 产物
bash scripts/perf/build-frontend-prod-copy.sh "$PWD/tmp/perf-fe-prod-20261227"

# ② 腿 A：vite 生产静态面（prod 网关代发）  ×3 轮
for r in 1 2 3; do bash scripts/perf/measure-frontend-prod.sh static "$r"; done

# ③ 腿 A′：同场对照（prod 网关不开静态托管） ×3 轮
for r in 1 2 3; do
  PERF_FE_STATIC_PORT=7653 PERF_FE_STATIC_WS_PORT=7654 \
    bash scripts/perf/measure-frontend-prod.sh prodctl "$r"
done

# ④ 腿 B：electron 生产形态（file:// 读静态面） ×3 轮
for r in 1 2 3; do bash scripts/perf/measure-frontend-prod.sh electron "$r"; done

# ⑤ 静态面字节清单 + 跨轮汇总
node scripts/perf/static-surface-inventory.mjs tmp/perf-fe-prod-20261227/repo/dist/frontend \
  --out-tsv reports/perf/data/feprod-static-surface.tsv \
  --out-json reports/perf/data/feprod-static-surface.json
node scripts/perf/summarize-frontend-prod.mjs --data-dir reports/perf/data \
  --out-json reports/perf/data/feprod-rounds-summary.json \
  --out-md reports/perf/data/feprod-rounds-summary.md
```

### 3.2 被测实例的启动命令原文

```
# 腿 A / A′：prod 网关（同一份构建产物，只差 STRATIX_SERVE_FRONTEND）
node <build-root>/repo/dist/stratix-gateway/index.js
  env: PORT=7651 WS_PORT=7652 BIND_ADDRESS=127.0.0.1
       DATA_DIR=<run>/data STRATIX_LOG_DIR=<run>/logs
       XDG_{STATE,CACHE,CONFIG}_HOME=<run>/{state,cache,config}
       TMPDIR=/tmp/sp-<pid>  STRATIX_GIT_COMMIT=<worktree HEAD>
       STRATIX_SERVE_FRONTEND=1     # 只在腿 A；A′ 不给
  cwd: <build-root>/repo   （隔离副本）

# 腿 B 的后端（service 常驻大脑，prod 形态必需）
node <build-root>/repo/dist/stratix-gateway/index.js
  env: PORT=7524 WS_PORT=7525 ...（不开 STRATIX_SERVE_FRONTEND）
  独立标记 STRATIX_PERF_RUN_ID=<run_id>-backend ⇒ 与 electron 树分开认领

# 腿 B：electron 生产形态
<build-root>/repo/node_modules/electron/dist/electron . --config electron.config.json \
  --user-data-dir=/tmp/perf-fe-profile-<run_id>
  env: XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-1 STRATIX_REMOTE=1
  cwd: <build-root>/repo   （package.json 的 main 指向 dist/electron/electron/main.js）
```

### 3.3 采样命令原文（每行数据都能按这条命令复算）

```bash
# 仓库既有只读采样器（RSS/PSS/anon/file/threads/CPU% 一次采齐；每拍一行）
bash scripts/perf/proc-sample.sh --pid <pid> ... --interval 4 --label feprod-<leg>-r<n>

# 区间差分时间序列（逐进程 RSS MB / CPU% / ticks / 命令行原文）
node scripts/perf/sample-rss-cpu.mjs --label feprod-<leg>-r<n> --root-pid <pid> \
  --duration-s 60 --interval-s 4 \
  --out reports/perf/data/feprod-<leg>-r<n>-rss-cpu.csv \
  --tree-out reports/perf/data/feprod-<leg>-r<n>-tree.csv \
  --summary-out reports/perf/data/feprod-<leg>-r<n>-summary.json

# 进程树证据（仓库既有只读工具）
bash scripts/perf/proc-tree.sh --root <pid> --cmd
```

---

## 4. 原始数据抽样（末拍，`proc-sample.sh` 原样输出）

列：`label pid ppid comm rss_kb pss_kb rss_anon rss_file pss_anon private_dirty threads cpu_pct`

```
# 腿 A 末拍（r3）
feprod-static-r3	4512	1	MainThread	141252	91940	84824	56532	NA	NA	1	0.0

# 腿 A′ 末拍（r3）
feprod-prodctl-r3	8141	1	MainThread	139220	90897	84480	54740	84480	84496	11	0.0

# 腿 B 末拍（r3，7 个 electron 进程；pid 52115 = 主进程，52119 = crashpad）
feprod-electron-r3	52362	52119	electron	69340	26241	14284	47572	9820	12376	25	0.5
feprod-electron-r3	52120	52115	electron	57512	7458	9564	47948	3369	164	1	0.0
feprod-electron-r3	52122	52120	electron	15148	3870	9676	5472	3465	244	1	0.0
feprod-electron-r3	52269	52122	electron	117176	49515	31136	85752	25143	22220	15	0.0
feprod-electron-r3	52158	52115	electron	77700	19144	10660	66840	10660	10736	8	0.0
feprod-electron-r3	52115	1	electron	176712	79160	44628	131696	44628	45008	35	50.0
feprod-electron-r3	52119	52115	electron	NA	NA	NA	NA	NA	NA	1	0.0
```

腿 B 的进程树（`proc-tree.sh --root <pid> --cmd`，r3 原样）：

```
52115 (ppid=1) electron :: .../electron/dist/electron --config --user-data-dir=/tmp/perf-fe-profile-…
  52120 (ppid=52115) electron :: .../electron --type=zygote
    52122 (ppid=52120) electron :: .../electron --type=zygote
      52269 (ppid=52122) electron :: .../electron --type=renderer …
  52158 (ppid=52115) electron :: .../electron --type=utility --utility-sub-type=network.mojom.NetworkService
  52119 (ppid=52115) electron :: .../electron --type=crashpad-handler …
  52362 (ppid=52119) electron :: .../electron --type=gpu-process --ozone-platform=wayland
```

---

## 5. 隔离、只读与收尾证据

### 5.1 隔离

| 对象 | 隔离手段 |
|------|---------|
| 端口 | 腿 A：7651/7652；腿 A′：7653/7654；腿 B：7524/7525（+ 7523/7526-7530 必须**无监听**，见 §7-4） |
| 数据目录 | 每轮独立 `DATA_DIR`/XDG 目录，落工作区 gitignored 的 `tmp/perf-runtime-fe/<run_id>/` |
| electron profile | 每轮独立 `--user-data-dir=/tmp/perf-fe-profile-<run_id>`（合同要求在 /tmp 下自建） |
| 构建面 | 全程在隔离副本 `tmp/perf-fe-prod-20261227/`（repo 副本 + world 副本）里做 |
| 共享检出 | `node_modules` 只读软链复用；**未执行** `npm ci` / `npm install`；共享 world 检出 `dist/` 的 mtime 保持构建前不变（2026-12-25 22:41:38），且未新建 `node_modules/.vite` |

### 5.2 只读纪律

- 全程只发 **GET**：`/health`、`/api/health`、`/`、`/index.html`、`/assets/main-*.js`；**没有任何写请求**。
- 未派单、未创建/取消/改签任何任务、未改任何任务状态、未动 MCP 工具面。
- 未改任何配置文件（`package.json` / `tsconfig*.json` / `jest.config.js` / `electron.config.json` 均零改动；副本里的 `package.json` 改动只发生在隔离副本）。

### 5.3 收尾证据

每轮的收尾证据落 `reports/perf/data/feprod-<leg>-r<n>-teardown.txt`，含：认领清单 → SIGTERM 进程组 → SIGKILL 兜底 →
收尾后清单（应为空）→ electron 树按 pid 残留核对 → 端口释放核对。腿 B 的 r3 末段：

```
--- electron 树残留核对（按 pid 认领） ---
electron 主进程 52115：已退出 ✓
--- 端口占用核对 ---
端口 7524: 已释放 ✓
端口 7525: 已释放 ✓
=== teardown done @ 2026-12-27T02:36:56+08:00 ===
```

**残留清单（全腿采样结束后）**：见 §5.4（**实测查出一个真孤儿，已清理**）。

### 5.4 残留清单（全腿采样结束后）

> 本节由 R2（task_1798311980183_66）补写。R1（task_1798308370278_60）的 worker 在验收取证时查出一个真孤儿、
> 清理后正要「如实修正报告的收尾结论」，随即触发 Token Plan 用量上限中断（R1 会话日志 seq 26 → seq 27），
> §5.3 指向本节的引用因此悬空到本轮。下面每行都标了证据来源；**R1 worker 的自述**与**本轮（R2）实测**分开写，不混。

**（a）9 个交付轮次：逐轮收尾，零残留。**
证据 = 每轮 `reports/perf/data/feprod-<leg>-r<n>-teardown.txt` 的「收尾后进程清单（应为空）」段 +
「electron 树残留核对（按 pid 认领）」+「端口占用核对」。electron 腿 r1 原文：
`electron 主进程 31350：已退出 ✓` / `端口 7524: 已释放 ✓` / `端口 7525: 已释放 ✓`。

**（b）被丢弃的早期尝试：留下过 2 个孤儿，均已清理。**
交付轮次之外，驱动还跑过 5 次未过就绪门、被丢弃重跑的尝试（运行目录在工作区 gitignored 的
`tmp/perf-runtime-fe/`，按各轮 `run-manifest.json` 的 `run_id` 对号：static-r1 交付的是第 3 次尝试，electron-r1 交付的是第 4 次）：

| 腿 | 尝试次数 | 交付的尝试 | 被丢弃的尝试留下的残留 | 成因 | 清理 |
|----|---------|-----------|----------------------|------|------|
| static-r1 | 3 | 第 3 次（`…-021352-2066`） | 网关孤儿 1 个，占 7651/7652 | 探针抛异常把 `set -euo pipefail` 的驱动打断在收尾之前（战报 §4-6） | R1 worker 按 marker 清掉（战报 §4-6 自述） |
| electron-r1 | 4 | 第 4 次（`…-023143-31315`） | electron 孤儿树：主进程 **10264** + 6 个子进程 | 就绪门 120s 超时；前两次尝试的运行目录里**没有** `electron.pid`（与 §7-2「marker 认领对 electron 树恒空」一致）⇒ 收尾空杀 | R1 worker 按进程组清理（R1 会话日志 seq 26 自述） |
| prodctl r1–r3 / static r2–r3 / electron r2–r3 | 各 1 次 | — | 无 | — | — |

**证据边界（如实标注）**：`10264 + 6 子进程` 这个数字来自 **R1 worker 的会话日志**
（`task-artifacts/task_1798308370278_60/session.log` seq 26），**不是交付的数据文件** ——
被丢弃的尝试没有 teardown 证据落盘（那一轮被整体丢弃重跑）。本轮能独立核对的只有旁证：
`tmp/perf-runtime-fe/stratix-perf-fe-electron-r1-20261227-022918-12114/electron.pid = 12149`（第 3 次尝试）、
`…-023143-31315/electron.pid = 31350`（交付轮，与 §4 进程树根一致），前两次尝试的目录里没有 `electron.pid`。

**（c）本轮（R2，2026-12-27T03:10+08:00）实测：进程面干净。**

```
$ pgrep -af "[e]lectron/dist/electron"            # perf 用的是 node_modules/electron 33.4.11 二进制
（无输出）
$ ss -ltnp | grep -E ':(7651|7652|7653|7654|7523|7524|7525|7526|7527|7528|7529|7530)\b'
（无输出）
$ pgrep -af "[d]ist/stratix-gateway/index.js"
3204197 … /home/hotjp/Work/stratix-autopilot/dist/stratix-gateway/index.js    # autopilot 主实例，不是 perf 残留
```

perf 网关的启动路径是 `tmp/perf-fe-prod-20261227/repo/dist/stratix-gateway/index.js`（§3.2），上式命中的是主检出的
autopilot 常驻实例，与 perf 无关、未触碰。本机另有 15 个 `/usr/lib/electron43/electron` 进程，是 **Obsidian**
（2026-12-14 启动，`/usr/lib/obsidian/app.asar`），与 perf 用的 `node_modules/electron/dist/electron` 不是同一个二进制，
不算残留、未触碰。两条 `pgrep` 都用 `[e]lectron` 这种首字母加方括号的写法：**不加方括号时会命中承载本条命令的 shell 自身**
（argv 里含命令原文），这正是 §7-7 那条假阳性的机理（R2 已实测坐实，见战报 §6）。

**（d）文件面残留（不是进程；本轮未动，列给下一单处置）：** `/tmp/perf-fe-profile-*` ×6（每轮 electron 的
`--user-data-dir`）、`/tmp/sp-*`（采样期的 `TMPDIR`；该命名模式其它 perf 单也在用，不全是本单的）。
合同只约束**进程**残留，且 `/tmp` 不进 commit（§5.1）。

---

## 6. 构建口径（实测一条现成入口，全部在隔离副本里）

本轮要同时拿到三件产物，主仓的既有入口各自只出一件：

| 产物 | 入口 | 落在 | 说明 |
|------|------|------|------|
| prod 网关 | `scripts/perf/build-prod-copy.sh`（复用仓库既有 `npm run build:backend` 链） | `<build-root>/repo/dist/stratix-gateway/` | 4,176,684 B；副本自带一次性 git 索引供 `sync-dev-fallback` 判定"本仓已跟踪文件" |
| vite 生产静态面 | `scripts/run-world-build.mjs` 委托 world 检出的 `vite build` | `<build-root>/world/dist/frontend/` → 落到 `<build-root>/repo/dist/frontend/` | 33,239,709 B / 72 文件 |
| electron 产物 | `npm run build:electron`（tsc + tsc-alias + fix-electron-require + bundle-electron） | `<build-root>/repo/dist/electron/` | 3,809,344 B；`dist/electron/electron/main.js` 1,143,781 B |

**三条纪律：**

1. **零改动工作区**：`src/**`、`packages/**` 一行未改（§10 的 `git diff --exit-code -- src packages` 为空）。
   静态面与 electron 产物都构建在副本里；`sync-dev-fallback` 物化的是**副本**的 `src/{electron,hud,world,spike}` 软链。
2. **只读复用共享检出**：`node_modules` 一律软链指向共享检出，不安装、不写入。
3. **world 检出零写入**：前端构建在 **world 检出副本**里跑（`node_modules` 软链只读复用），
   共享 world 检出的 `dist/frontend` mtime 未变、`node_modules/.vite` 未新建 ⇒ 共享检出零写入。

**electron 入口口径（生产包形态的关键一处）**：仓库 `package.json` 的 `main` 是 `dist/stratix-gateway/index.js`
（那是 `npm start` 的入口），而 `electron.config.json` 的 `extraMetadata.main` 才是 `dist/electron/electron/main.js`。
`electron .` 按 `package.json` 的 main 取入口 ⇒ 生产包形态必须把**副本**的 main 指到 electron 产物
（electron-builder 打包时正是这么改的）。本任务只改副本，主检出零改动。

---

## 7. 已知偏差与未覆盖项（如实标注，不藏）

1. **§9.4 的预留命令缺一个开关 —— electron 生产形态必须 `STRATIX_REMOTE=1`。**
   `world/src/electron/main.ts:388` 是 `isRemoteMode = process.env.STRATIX_REMOTE === '1'`；
   不给这个开关 ⇒ 主进程走"本地回退"通道 ⇒ `require('@stratix/service')`，
   而 `@stratix/service` 是**不进生产包的内部 dev 包**（`main.ts:132-135`：生产构建不带该包，误用时立即报错是期望的失败模式），
   本仓 `packages/` 与 `node_modules/@stratix/` 都只有 contracts + task-engine ⇒
   **壳启动即失败退出**。实测首轮日志：
   `[Electron] Failed to start: Error: dataStoreService.initialize: 远程模式（STRATIX_REMOTE=1）由 service 进程持有，或本地回退包 @stratix/service 不可用`
   ⇒ §9.4 的命令要补 `STRATIX_REMOTE=1` 才测得到生产形态。
   渲染侧不用补：`world/src/app/main/dev-flags.ts` 的 `isRemoteModeEnabled()` **缺省即开**（task_153 默认反转），
   且运行时 env（preload 透传）优先级高于构建期 vite define ✓。
2. **Chromium 会清洗子进程的环境变量 ⇒ 仓库既有的 marker 认领法对 electron 树恒空。**
   `scripts/perf/find-run-pids.mjs` 按 `STRATIX_PERF_RUN_ID` 认领，对 node 进程有效，对 electron **无效**
   （实测 marker 认领结果为空）。⇒ electron 腿改用 `scripts/perf/launch-electron-prod.sh` 写 pidfile 拿主进程 pid，
   再按 `/proc` ppid 逐层展开认领整棵树，收尾按**进程组**杀（electron 主进程是 setsid 会话首进程）。
   这条同时是给后续单的**坑位记录**：换用别的 marker 口径前，先确认目标进程会不会清洗 environ。
3. **electron 腿的渲染层没真正跑起应用逻辑 ⇒ 本次数值是下界。**
   主进程收到渲染层 console 报错：`[Renderer error]: Uncaught ReferenceError: process is not defined`。
   定位：构建产物里有**裸 `process` 引用**（`process.versions` ×5、`process.cwd` ×4、`process.platform` ×2，分布在 vendor chunk），
   在 file:// 的渲染上下文里 `process` 未定义 ⇒ 抛错。
   影响：渲染进程 114.82 MB / 48.74 MB PSS 量到的是"**静态面已加载、应用逻辑未跑起来**"的状态；
   应用真正跑起来后的渲染内存**只会更高** ⇒ 本表是**下界**，不是峰值。
4. **腿 B 启动前强制要求 7523-7530 无监听。**
   `world/src/electron/main.ts:492` 会扫 `DEV_PORTS = [7523..7530]` 找 dev server，命中就改走 `http://` ⇒ 那一轮就测成 dev 形态了。
   驱动在启动前逐端口检查，**有监听直接拒绝启动**（不拿错形态充数）。
   本轮三个端口组都独占：7524/7525 给腿 B 自己的后端（**不开** `STRATIX_SERVE_FRONTEND` —— 开了会被 dev 端口扫描命中并改走 http://）。
5. **腿 B 的后端是本任务自己起的独立实例**（7524/7525，独立 dataDir、独立标记）。
   12-26 baseline 的 prod 腿 7524 是常驻真机实例；本轮用隔离实例，避免写共享真机 SQLite。
6. **12-26 的 dev/prod 两腿是单轮数据**（该报告 §7-6 自述），本报告是 3 轮取中位 ⇒ 跨腿相减时注意这是**跨天 + 跨轮数**的对照；
   §1.2-3 的同场交叉验证（A′ vs 12-26 prod）说明量级没跑偏。
7. **合同验收第 3 条命令在本沙箱有环境假阳性**（重要，避免误判为残留）：
   `pgrep -f "electron . --config electron.config.json"` 会命中**本 worker agent 自身的进程**
   —— agent 的 argv 里含派单原文，而原文就含这个字符串 ⇒ 该命令在本沙箱**必然**输出 RESIDUE_FOUND，
   与是否真有 electron 残留无关。可复核的精确口径（报告与战报都附了）：
   - `pgrep -f "electron/dist/electron"`（命中真实 electron 二进制进程；agent 的 argv 里没有这个路径）
   - 按 pid 的树核对：`[ -d /proc/<electron_main_pid> ]` + `scripts/perf/proc-tree.sh --root <pid>`（本轮结果：主进程已退出 ✓）
8. **空载稳态**：采样期间无任务负载、无 agent 调用 ⇒ 这是"常驻基线"，**不代表带载峰值**。
   启动突发（SQLite 初始化、路由装配、agent 探测 13 个 CLI）被 20s 静置吸收。
   腿 B 的 electron 主进程在末拍出现 `cpu_pct=50.0`（一次 2s 窗口的尖峰，区间差分口径），属启动后偶发事件。
9. **GPU 进程在本机走软件渲染**：日志有 `MESA-EGL: failed to get driver name` 与
   `Automatic fallback to software WebGL has been deprecated` ⇒ GPU 进程 67.65 MB 里有软件光栅化的成分，
   与有独显的机器不可直接比。
10. **`/run/user/1000/dconf` 只读**：electron 启动时刷 dconf-CRITICAL 警告（无功能影响，未计入内存结论）。
11. **前端构建期 define 为空**：构建时未设 `STRATIX_REMOTE` ⇒ 产物里 `__STRATIX_REMOTE__` 是空串；
    运行时由 preload 透传的 env 这一路生效（优先级更高，`dev-flags.ts` 的优先级链：URL > 运行时 env > 构建期 define > 缺省）。
12. **world 检出在测量时刻本身是脏的**（`packages/contracts/src/core/types.ts` 等有未提交修改）⇒
    静态面产物对应的是**当时的 world 工作树状态**，不是某个 commit。记录在此以免后续把产物与 commit 对错号。

---

## 8. 下一步（只列建议，不在本任务内改动）

1. **前端承载侧已经是"零常驻进程"了**（静态面由网关代发，边际 ~2 MB 且不显著）⇒
   dev 侧那 232.67 MB RSS / 175.14 MB PSS 的优化空间全在 **vite dev server + esbuild 常驻**上，
   换句话说：**要省的是 dev 形态的前端热更新链路，不是 prod**（prod 已经没什么可省）。
2. **electron 壳才是 prod 桌面形态的大头**（560.31 MB RSS / 186.77 MB PSS，7 进程）。
   按 12-15 §10 第 3 条盯的"electron 8 进程树 953 MB"，本轮 prod 形态是 **560 MB RSS / 187 MB PSS** ——
   下一步若要省，方向是**减少进程数**（渲染/GPU/utility/zygote 的固定开销占大头），
   而不是抠单个进程的 RSS（共享页让 RSS 失真，PSS 才是真账）。
3. **渲染层 `process is not defined` 是生产形态的真雷**（本轮下界的成因）⇒ 建议单独开一单修 vendor chunk 的裸 `process` 引用，
   修完再重测腿 B —— 现在的 114.82 MB 渲染内存不能当"跑起来之后"的数。
4. **electron 腿的认领口径值得进仓库**：`find-run-pids.mjs` 的 marker 认领对 Chromium 系进程无效，
   本任务新增的 pidfile + ppid 展开是通用解（任何会清洗 environ 的进程都适用）。
5. 需要带载数据时，建议在同规程下加一轮"派单执行中"采样，才谈得上峰值口径。

---

## 9. 证据文件清单

### 9.1 采样证据（`reports/perf/data/`，前缀 `feprod-`）

| 文件 | 内容 |
|------|------|
| `feprod-static-r{1,2,3}-rss-cpu.csv` | 腿 A 区间差分时间序列（时间戳/PID/PPID/进程名/RSS MB/CPU%/ticks/命令行原文） |
| `feprod-static-r{1,2,3}-tree.csv` | 腿 A 每拍树合计（进程数/合计 RSS MB/合计 CPU%） |
| `feprod-static-r{1,2,3}-summary.json` | 腿 A 逐进程 RSS min/avg/max、CPU avg/max、采样点数、采样命令原文 |
| `feprod-static-r{1,2,3}-proc-sample.tsv` | 腿 A `proc-sample.sh` 原始输出（RSS/PSS/线程/anon/file，含采集命令原文行） |
| `feprod-static-r{1,2,3}-ps-crosscheck.csv` | 腿 A `ps` 交叉核对行（含 `collect_cmd` 列） |
| `feprod-static-r{1,2,3}-proc-tree.txt` | 腿 A 进程树证据（`proc-tree.sh --root --cmd`） |
| `feprod-static-r{1,2,3}-readiness.txt` | 腿 A 就绪门回执（`GET /`、`GET /index.html`、`GET /assets/main-*.js` 的状态码与字节数） |
| `feprod-static-r{1,2,3}-teardown.txt` | 腿 A 收尾证据 |
| `feprod-static-r{1,2,3}-run-manifest.json` | 腿 A 运行清单（run_id/端口/dataDir/启动命令/健康回执/构建产物尺寸/采样参数） |
| `feprod-prodctl-r{1,2,3}-*` | 腿 A′ 同上（对照腿） |
| `feprod-electron-r{1,2,3}-*` | 腿 B 同上（electron 腿；`proc-tree.txt` 含 7 进程树） |
| `feprod-static-surface.tsv` / `.json` | 静态面字节清单（逐文件 bytes/gzip + 按扩展名汇总 + 入口引用载荷 + 最大文件） |
| `feprod-rounds-summary.json` / `.md` | **跨轮汇总**（逐角色中位 + 离散 + 树合计），本报告 §1.1 的机器可读版 |

### 9.2 新增脚本（`scripts/perf/`，均为本任务新增，未改动仓库既有文件）

| 文件 | 职责 |
|------|------|
| `build-frontend-prod-copy.sh` | 在隔离副本里产出三件套（prod 网关 + vite 静态面 + electron 产物），并对齐 electron 入口 |
| `measure-frontend-prod.sh` | 三条腿的测量驱动：启动 → 就绪门 → 静置 → 采样 → 按标记/pid 收尾 → 端口核对 |
| `launch-electron-prod.sh` | electron 启动器：exec 前写 pidfile（Chromium 清洗 environ ⇒ marker 认领不到 electron 树） |
| `static-surface-inventory.mjs` | 静态面字节清单（总体积/gzip/入口载荷/逐文件） |
| `summarize-frontend-prod.mjs` | 跨轮中位与离散汇总（PSS 为主口径） |

---

## 10. 零代码改动核验

```
$ git -C <worktree> diff --exit-code -- src packages && echo SRC_PKGS_CLEAN
SRC_PKGS_CLEAN

$ git -C <worktree> status --porcelain
?? reports/perf/data/feprod-*
?? reports/perf/frontend-prod-2026-12-27.md
?? reports/weak-model/task_1798308370278_60.md
?? scripts/perf/build-frontend-prod-copy.sh
?? scripts/perf/launch-electron-prod.sh
?? scripts/perf/measure-frontend-prod.sh
?? scripts/perf/static-surface-inventory.mjs
?? scripts/perf/summarize-frontend-prod.mjs

$ git -C <worktree> diff --stat        # 空 ⇒ 没有任何 tracked 文件被改
（无输出）
```

- `src/**`、`packages/**` 零改动（未编辑、未格式化、无生成物落工作区）；
- 未改任何配置文件（`package.json` / `tsconfig*.json` / `jest.config.js` / `electron.config.json` 均零改动）；
- 未执行 `npm ci` / `npm install`；未写入共享检出（world 检出 `dist/` mtime 未变、无 `node_modules/.vite` 新建）；
- 未 push、未开 PR、未 merge、未 amend；
- 构建产物与运行时数据全部落在工作区 gitignored 的 `tmp/` 下（`.gitignore:99 tmp/`），git 视角不可见。
