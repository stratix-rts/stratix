# M1 原始读数（性能归因 M1，2026-12-16）

本目录是 `reports/perf/attribution-m1-20261216.md` 的原始读数与可复跑脚本。**纯测量单，零代码改动。**

## 目录

| 路径 | 内容 |
|---|---|
| `scripts/build.sh` | 在 `/tmp` 重建四个生产产物变体（`build-a` 现网形态内联 map / `build-b` 无 map / `build-c` 外置 `.map` / `build-c-nomap` 同 `build-c` 但 `.map` 不在盘）。**零仓库写入。** |
| `scripts/measure.sh` | 单格测量作业：`setsid` 拉起 → `/api/health` 就绪探测 → 静置 → T0/T1 采样（逐 PID 的 RSS/HWM/PSS/Threads/cmdline + `smaps_rollup`）→ 可选 10 分钟 30s 采样档 → `kill -- -PGID` → 按 PGID 复核零残留 + 端口释放复核。端口可用 `MEASURE_PORT` / `MEASURE_WS_PORT` 覆盖。 |
| `scripts/probe.cjs` | `--require` 预加载探针：拦截 `Module.prototype._compile` 记录**每个编译进 V8 的模块的源码字节数**；每 30s 写 `process.memoryUsage()` + `v8.getHeapStatistics()` + 堆空间明细；退出时落模块清单。 |
| `scripts/launch.sh` | 启动器：写下新会话 leader 的 pid（= PGID）再 `exec` 被测命令。 |
| `scripts/batch.sh` / `scripts/chain*.sh` | 本单的短格批量与编排脚本：`chain2`（两个长驻档并发 + 短格串行）、`chain3`（追加轮：dev ×3 + 生产 ×2，5 路并发）、`chain4`（1:1 配对）、`chain5`（**同负载档位对照批**：5 种口径同时跑）。 |
| `scripts/analyze-modules.py` | 模块清单按 npm 包聚合（文件数 / 编译字节 / `node_modules` 磁盘量级）+ 两口径模块集合差集。 |
| `scripts/summarize.py` | 全格汇总表（`/proc` T0/T1 的 RSS/PSS/HWM + 进程内堆读数），复跑即得报告里的总表。**默认读本目录的 `cells/` 与 `probe/`**（归档形态）；也可传 `/tmp/m1` 读测量期形态。 |
| `scripts/inspect-cell.sh` | `--inspect` 口径的备用格（DevTools 协议读 `Runtime.getHeapUsage`），本单最终**未采用**（inspector 常驻开销会污染同格 RSS 口径，见报告 §7）。 |
| `scripts/wasm-cost.js` | `sql.js`（WASM SQLite）实例化代价的最小化实测（`initSqlJs()` + 建一张表 ⇒ RSS +23.72 MiB）。 |
| `scripts/smtest/` | 栈回溯口径对照：`boom.ts` / `boom.js`（内联 map）—— node 默认关 source maps 时栈指向 `.js`，`--enable-source-maps` 时才指向 `.ts`。 |
| `cells/<tag>.log` | 每格完整作业日志：启动命令、环境、就绪时刻、T0/T1 逐 PID + `smaps_rollup` + 回收与零残留复核。 |
| `cells/<tag>-long.txt` | 10 分钟静置档时序（每 30s 一行，逐 PID 的 `rss_kB`/`hwm_kB`）。 |
| `cells/<tag>.T0.sum` | 每格 T0 的合计行（`ΣVmRSS_kB ΣPss_kB pids`）。 |
| `probe/probe-<tag>.<pid>.jsonl` | 进程内探针时序（RSS / heapTotal / heapUsed / external / arrayBuffers / 已编译模块数 / 累计编译字节 / V8 堆空间明细）。 |
| `probe/probe-<tag>.<pid>.modules.json` | 每格**主线程**的模块清单（模块数最多的那个进程）：argv / execArgv / NODE_OPTIONS / 模块文件与字节 / 内建模块。 |
| `artifact-builds.txt` | 四个产物变体的 `.js` / `.map` 文件数与字节数。 |

## 各格一览（`/proc` T0 RSS）

| 格 | 产物 / 参数 | RSS (kB) | PSS (kB) | `heapUsed` (MiB) |
|---|---|---|---|---|
| **同负载档位对照批（`chain5`，5 个进程同时跑）** | | | | |
| `dev-tsx-lvl` | dev（tsx）整树（包装 70,520 + **worker 186,288**） | 256,808 | 164,548 | 61.2（worker） |
| `prod-a-lvl` | 现网形态（内联 map） | 174,396 | 122,938 | 77.9 |
| `prod-b-lvl` | 无 sourcemap | 132,372 | 82,182 | 38.7 |
| `prod-c-lvl` | 外置 `.map`，文件在盘 | 137,748 | 86,573 | 38.6 |
| `prod-cnomap-lvl` | 同一份 js，`.map` 文件不在盘 | 128,012 | 77,245 | 38.6 |
| **生产现网形态其余各轮** | | | | |
| `prod-a` | 现网形态（内联 map） | 181,304 | 135,581 | 77.9 |
| `prod-a-r2` | 同上（复现轮） | 181,388 | 135,667 | 77.9 |
| `prod-a-r3` / `prod-a-r4` | 同上（`chain3` 追加轮） | 176,324 / 181,236 | 124,416 / 129,662 | 77.9 |
| `prod-a-long` | 同上（与 dev 长驻档同刻） | 172,512 | 123,603 | 78.0 |
| `prod-a-p2` | 同上（1:1 配对轮） | 167,628 | 120,876 | 77.9 |
| `prod-a-sm-r1/r2` | 同上 + `--enable-source-maps` | 187,852 / 190,576 | 142,132 / 144,856 | 94.1 |
| `prod-a-semi2` | 同上 + `--max-semi-space-size=2` | 168,544 | 122,832 | 77.8 |
| **无 sourcemap 产物其余各轮** | | | | |
| `prod-b` | 无 sourcemap | 130,128 | 84,368 | 38.7 |
| `prod-b-r2` | 同上（复现轮） | 141,356 | 95,636 | 40.0 |
| `prod-b-sm-r1` | 同上 + `--enable-source-maps` | 137,024 | 91,305 | 38.6 |
| `prod-b-semi2` | 同上 + `--max-semi-space-size=2` | 127,964 | 82,246 | 38.6 |
| **外置 `.map` 产物其余各轮** | | | | |
| `prod-c` | 外置 `.map`，文件在盘 | 143,804 | 93,210 | 38.6 |
| `prod-c-nomap` | 同一份 js，`.map` 文件不在盘 | 127,568 | 81,850 | 38.6 |
| **dev（tsx）其余各轮** | 整树（包装 + worker）；括号内是 worker 单进程 | | | |
| `dev-tsx-long` | 与 `prod-a-long` 同刻（长驻档） | 238,836（166,948） | 142,765 | 61.2（worker） |
| `dev-tsx-r2` / `r3` / `r4` | `chain3` 追加轮（5 路并发） | 251,696（179,560）/ 257,008（185,612）/ 255,812（183,848） | 151,230 / 156,702 / 155,473 | 61.2（worker） |
| `dev-tsx-p2` | 与 `prod-a-p2` 同刻（1:1 配对） | 252,516（180,200） | 161,682 | 61.2（worker） |

> **跨轮离散度**：同一产物的不同轮次 RSS 跨度可达 **±18 MiB**（dev worker 6 轮 18.2 MiB、生产现网形态 7 轮 13.4 MiB），
> 而进程内 `heapUsed` 在同产物内稳定在 ±1.5 MiB —— 报告里所有 <20 MiB 的差值一律按噪声处理（见报告 §4.4）。
> **离散度与同机并发档位相关**，因此比较不同产物形态时以「同负载档位对照批」（`chain5`）为主证据（见报告 §6 事故 9）。

## 复跑

```bash
# 1) 重建产物变体（写 /tmp，不碰仓库）
bash scripts/build.sh /abs/path/to/worktree

# 2) 单格测量（示例：生产现网形态，T0 采样）
MEASURE_CWD=/tmp/m1/build-a NODE_OPTIONS="--require $PWD/scripts/probe.cjs" \
  bash scripts/measure.sh my-tag 45 0 "node dist/stratix-gateway/index.js"

# 3) 汇总 / 模块图聚合与差集
python3 scripts/summarize.py                 # 默认读本目录 cells/ + probe/
python3 scripts/analyze-modules.py probe/probe-<tag>.<pid>.modules.json [probe/probe-<other>.<pid>.modules.json]
```

## 环境与口径提醒

- Node v23.11.1（mise）；端口逐格唯一（7544/7545、7546/7547、7560–7569、7570–7573、7580–7589）；数据目录 `DATA_DIR`/`STRATIX_DATA_DIR`/`STRATIX_LOG_DIR`/`XDG_*` **必须绝对路径**（本单落 `/tmp/m1/run/*`）。
- **dev 侧工作目录是 `/tmp/m1/dev-src`**：worktree `src/` 的逐字节副本 + `src/node_modules/@stratix-rts/task-engine` 软链改指已构建的同名包（worktree 自带的 `packages/task-engine` 无 `dist/`，且 G1 不允许在仓库内写 `packages/**`）。
- **不要在回收段用 `pkill -f <模式>`**：模式会命中调用脚本的 shell 自身命令行（本单踩过，见报告 §6 事故 2）。只按 PGID 回收。
- 本单全程**不启动 vite**（不涉及前端），规避 M0 事故 2 的 chokidar ELOOP / 1.83 GB 事故。
- 归档脚本 `scripts/archive.sh` 会把 `/tmp/m1/**` 的测量产物复制到本目录（只清 `scripts/`、`cells/`、`probe/` 三个子目录，保留本 README）。
