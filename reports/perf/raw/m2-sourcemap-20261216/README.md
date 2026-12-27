# M2 原始读数（生产构建关内联 sourcemap，2026-12-16）

本目录是 `reports/weak-model/m2-sourcemap-20261216.md` 的原始读数与可复跑脚本。
**纯测量单 + 一处构建配置改动（`tsconfig.json`）+ 一个守卫测试**，生产源码零改动。

## 目录

| 路径 | 内容 |
|---|---|
| `scripts/build.sh` | 在 `/tmp` 造两个生产产物变体（`build-baseline` 现网形态内联 map / `build-new` M2 形态关内联 map），打印 `.js` / `.map` 文件数与字节数。**零仓库写入**（只写 `/tmp`）。 |
| `scripts/measure.sh` | 单格测量作业：`setsid` 拉起 → `/api/health` 就绪探测 → 静置 45 s → T0 采样（逐 PID 的 RSS/HWM/PSS/Threads + `smaps_rollup`）→ `kill -- -PGID` → 按 PGID 复核零残留 + 端口释放复核。口径与 M1 的 `measure.sh` 逐条对齐（仅 `OUT`/`RUN` 从 `/tmp/m1` 换到 `/tmp/m2`、默认 worktree 指向本单工作区）。 |
| `scripts/launch.sh` | 启动器：写下新会话 leader 的 pid（= PGID）再 `exec` 被测命令。 |
| `scripts/probe.cjs` | `--require` 预加载探针：拦截 `Module.prototype._compile` 记录每个编译进 V8 的模块源码字节数；每 30 s 写 `process.memoryUsage()` + `v8.getHeapStatistics()`；退出时落模块清单。 |
| `scripts/chain-paired.sh` | **同负载档位 1:1 配对编排**：每轮把 `build-baseline` 与 `build-new` 两个口径**同时**拉起（同一台机器、同一并发档位），端口逐格唯一（7544 起，每轮 +10）。M1 §4.4 的教训：不同产物形态必须在同一并发档位比，跨档比较会把档位差当产物差。 |
| `scripts/summarize.py` | 全格汇总表（`/proc` T0 的 RSS/PSS + 进程内 `heapUsed` + 编译字节），复跑即得报告里的总表。**默认读本目录的 `cells/` 与 `probe/`**；也可传 `/tmp/m2` 读测量期形态。 |
| `cells/<tag>.log` | 每格完整作业日志：启动命令、环境、就绪时刻、T0 逐 PID + `smaps_rollup`、回收与零残留复核、端口释放复核。 |
| `cells/<tag>.T0.sum` | 每格 T0 合计行（`ΣVmRSS_kB ΣPss_kB pids`）。 |
| `probe/probe-<tag>.<pid>.jsonl` | 进程内探针时序（RSS / heapTotal / heapUsed / external / 已编译模块数 / 累计编译字节 / V8 堆空间明细）。 |
| `artifact-builds.txt` | 两个产物变体的 `.js` / `.map` 文件数与字节数（含 M1 对照行）。 |

## 各格一览（`/proc` T0）

| 轮 | 形态 | RSS (kB) | RSS (MiB) | PSS (kB) | `heapUsed` (MiB) | 编译字节 (MiB) |
|---|---|---|---|---|---|---|
| r1 | 基线（内联 map） | 173,892 | 169.8 | 126,500 | 78.1 | 21.7 |
| r2 | 基线（内联 map） | 161,512 | 157.7 | 115,425 | 76.8 | 21.7 |
| r3 | 基线（内联 map） | 170,484 | 166.5 | 124,226 | 78.1 | 21.7 |
| r1 | **新形态（无 map）** | 138,160 | 134.9 | 90,797 | 38.6 | 8.4 |
| r2 | **新形态（无 map）** | 128,264 | 125.3 | 81,965 | 37.4 | 8.4 |
| r3 | **新形态（无 map）** | 127,768 | 124.8 | 81,498 | 38.7 | 8.4 |
| — | **基线中位** | **170,484** | **166.5** | **124,226** | **78.1** | 21.7 |
| — | **新形态中位** | **128,264** | **125.3** | **81,965** | **38.6** | 8.4 |

RSS 中位差（基线 − 新形态）= **41.2 MiB**；新形态中位 **125.3 MiB ≤ 140 MiB 验收线**。

> 离散度：基线三轮 RSS 跨度 12.1 MiB、新形态三轮 10.1 MiB —— 与 M1 §4.4 记的同产物跨轮离散度同量级（≤18 MiB）。
> 进程内 `heapUsed` 在同产物内稳定到 ±1.1 MiB，故结论以「中位 RSS + 同档位配对 + 进程内堆读数」三方互证表述。

## 产物形态

| 变体 | `.js` 文件 | `.js` 字节 | `.map` 文件 | 含内联 map 的 `.js` |
|---|---|---|---|---|
| `build-baseline`（现网形态） | 885 | 35,189,150 | 0 | 885 |
| `build-new`（M2 形态） | 885 | 10,909,116 | 0 | **0** |

两变体 `declarationMap` 同为 false —— 把「`.map` 落盘」排除出本次对照的变量（现网 HEAD 是 `declarationMap: true`，会多落 885 个 `.d.ts.map`；那部分磁盘代价 M1 已单列为瘦身项②，本单不重复计价）。

## 复跑

```bash
# 1) 造产物变体（写 /tmp，不碰仓库）；build-new 依赖仓库 dist 已由 npm run build:backend 生成
ROOT=/tmp/m2 bash scripts/build.sh /abs/path/to/worktree

# 2) 单格测量（示例：新形态，T0 采样）
MEASURE_CWD=/tmp/m2/build-new MEASURE_PORT=7546 MEASURE_WS_PORT=7547 \
  NODE_OPTIONS="--require $PWD/scripts/probe.cjs" \
  bash scripts/measure.sh my-tag 45 0 "node dist/stratix-gateway/index.js"

# 3) 三轮同档位配对对照
bash scripts/chain-paired.sh 3

# 4) 汇总表
python3 scripts/summarize.py
```

## 环境与口径提醒

- Node v23.11.1（mise 钉版）；端口逐格唯一（7544/7545、7546/7547、7554/7555、7564/7565），避开真机常驻实例的 7723/7724/7725。
- 运行时写入只落 `/tmp/m2/run/*`（`DATA_DIR` / `STRATIX_DATA_DIR` / `STRATIX_LOG_DIR` / `XDG_*` 全为绝对路径）。
- **不要在回收段用 `pkill -f <模式>`**：模式会命中调用脚本的 shell 自身命令行（M1 踩过）。只按 PGID 回收。
- `node_modules` 逐条目软链到主检出，`@stratix-rts/task-engine` 改指**本工作区**自建产物 —— 主检出那份是 G2 体积守卫合并前的旧包，会让被测 gateway 编译期缺 `TaskDeliverySizeAudit` 等导出。
