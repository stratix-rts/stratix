# 性能基线：dev / 生产分项 RSS·CPU 对照（task_1797688935198_40 · 试锋 · 2026-12-19）

## 0. 开工环境口径（实测记录）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797688935198_40/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/perf-baseline-20261219
$ git rev-parse --short HEAD
947022d0
```

- 工具链：node v23.11.1 / npm 10.9.2（mise 钉版本，宿主裸 node 不满足 engines）；electron 33.4.11
- 机器：20 核 / 64 GiB；开工时 load ~7，端口 7523/7524/7525/9222 全空
- 沙箱：bwrap，cgroup memory.max=3GiB / memory.high=2GiB；本测量的全部进程树受此约束
- node_modules 是软链 → 主检出 `/home/hotjp/Work/stratix-autopilot`（HEAD a3172e60，≠ worktree 947022d0）
- 两 HEAD 源漂移：`src/electron`、`packages/task-engine/src`、`packages/contracts/src` **零漂移**；`src/stratix-gateway` 209 行、`src/app` 741 行有漂移 → 本轮在 worktree 内重建全部 dist 产物，生产口径跑的是 worktree 自己的代码（构建产物全落 gitignore 的 `dist/`，非源码改动）

## 1. 沙箱边界与测量架构（本轮实测，决定口径设计）

| 边界 | 实测结果 | 应对 |
|---|---|---|
| 后台进程跨 bash 命令 | 不存活（PID namespace 每命令独立） | 每口径单命令闭环：启→就绪→预热→采样→差分→回收→证据落盘 |
| 写白名单 | 仅 worktree 本体；node_modules 软链只读 | vite cacheDir 覆写到 `tmp/perf-task40/`（EROFS 实测见 §7）；数据/日志/XDG 全落 tmp/ |
| wayland socket | `/run/user/1000/wayland-1` 可达；X abstract socket ECONNREFUSED | electron 用 `--ozone-platform=wayland` **真窗口** |
| electron `headless` 平台 | SIGSEGV（ANGLE 走 X11 display 失败，33.4.11 不支持） | 放弃 headless，回退 wayland |
| electron `--ozone-platform=wayland` + `--no-sandbox` | 可用；真窗口渲染真实 UI | 本轮桌面口径均为真实渲染进程树 |
| cgroup 3GiB | 全程遵守：单 CPU 密集任务、构建串行 | 见各构建心跳时间戳 |

**环境偏差声明（读数前必看）**：沙箱内 GPU 初始化失败（`ZINK: vkEnumeratePhysicalDevices failed` → llvmpipe 软光栅），electron 树的 GPU 进程持续烧 ~8 核 CPU（20 核中），并在启动早期出现一次 GPU 进程崩溃-重生（瞬发 794% 差分）。**真实桌面有硬 GPU 时此项不存在**，CPU 数字仅供同环境相对比较，不可外推为用户桌面负载。RSS 不受此影响（软渲染纹理/缓冲有少量膨胀，已标注）。

## 2. 口径矩阵与复跑命令

统一协议：4 个采样点 × 10s 间隔 + 末点差分段（10s）量化窗口 CPU%；采样 /proc 的 RSS/PSS/RssAnon/RssFile/threads/ticks（CLK_TCK=100）+ smaps_rollup。

```bash
export PATH="$(mise where node@23.11.1)/bin:$PATH"
# 首次需构建（产物全落 gitignore dist/）：约 65s 串行
npm run build:task-engine && npm run build:backend && npx tsc -p tsconfig.electron.json && npm run build:frontend

# 各口径（每条单命令自包含闭环，含清理）
node scripts/perf/perf-baseline.mjs --mode dev        --samples 4 --interval 10   # dev 三合一：tsx 后端 + vite + electron(连7523)
node scripts/perf/perf-baseline.mjs --mode dev-watch  --samples 4 --interval 10   # npm run dev:backend 原链（npm→nodemon→tsx）
node scripts/perf/perf-baseline.mjs --mode prod       --samples 4 --interval 10   # 生产网关(dist) + SERVE_FRONTEND + electron(loadFile)
node scripts/perf/perf-baseline.mjs --mode prod-cli   --samples 4 --interval 10   # worker CLI：bin/stratix.js start 全树
```

- 驱动：`scripts/perf/perf-baseline.mjs`；vite 子进程启动器：`scripts/perf/vite-server.mjs`（覆写 cacheDir/watch ignored，零源码改动）
- 原始证据：`reports/perf/raw/perf-baseline-*/`（samples-*.csv、summary-*.json、evidence-proclist-*.txt、env.txt）
- 运行时数据/日志/缓存：`tmp/perf-task40/perf-baseline-*/`（git 豁免）

## 3. 核心对照表（稳态口径，RSS=树内进程 RSS 合计；PSS=按共享页折算）

| 口径 | 树 RSS | 树 PSS | 进程数 | 窗口 CPU | 冷启动 | 树内构成 |
|---|---|---|---|---|---|---|
| **生产·桌面**（prod） | **1375.8 MiB** | 845.0 MiB | 9 | ~734%* | 网关 0.8s + electron 0.5s | gateway 134.1 + electron 树 1231.9 |
| **生产·CLI**（prod-cli） | **181.1 MiB** | 91.1 MiB | 2 | ~0% | 1.5s | bin 壳 51.0 + gateway 130.1 |
| **dev·三合一**（dev） | **1459.1 MiB** | 935.9 MiB | 13 | ~823%* | 3.1+0.5+0.5s | tsx 树 237.9 + vite 340.5 + electron 树 878.1 |
| **dev·后端 watch**（dev-watch） | **427.5 MiB** | 218.0 MiB | 6 | ~0.2% | 6.6s | npm 67.3 + nodemon 73.3 + tsx + gateway ~199 + esbuild×2 |

\* electron 树 CPU 被沙箱软渲染膨胀（~8 核持续，见 §1 偏差声明）；剔除 electron 后各网关/构建链闲置 CPU 均 ≤0.3%。

**分项结论：**
- **同一 gateway 代码，两种跑法同账**：prod 独立进程 134.4 MiB ≈ prod-cli 子进程 130.1 MiB（±3%）→ 生产后端基线 ~130-134 MiB RSS / ~90 MiB PSS，闲置 CPU≈0。
- **dev 后端链（tsx 直跑树 237.9 MiB）比生产（134.4 MiB）多 ~103 MiB**：tsx CLI 壳 + node loader 子进程 + 2 个 esbuild 服务；其中 gateway 本体与生产等重。
- **watch 包装税 ~246 MiB**（dev-watch 427.5 vs prod-cli 181.1）：npm 壳 67.3 + nodemon 73.3 + tsx CLI 层 + 双 esbuild；冷启动 6.6s vs 1.5s（-5.1s）。
- **vite dev server 常驻 340.5 MiB**（其中 esbuild 预 bundler 服务 184.5 MiB）——纯 dev 成本，生产树无此项（§5 断言）。
- **electron 桌面壳两模式等重（dev 878.1 / prod 1231.9 MiB）**，dev 略低是因为只挂了 1 个 renderer；prod 出现 **2 个 renderer**（266: 312.5 MiB + 444: 239.8 MiB），见 §6 建议 1。

### 复跑一致性（同口径重跑）

- prod-cli 三轮树 RSS：171.9 → 185.4 → 181.1 MiB（±4%，含首轮启动瞬态差异）
- dev-watch 两轮：445.3 → 427.5 MiB（-4%）
- 网关单进程三轮：123.8 / 134.4 / 130.1 MiB → 量级稳定，基线可信

## 4. 生产模式进程清单实证（任务验收第 2 条）

驱动在 prod/prod-cli 口径的采样中点自动执行 PID-namespace 全量枚举 + 树归属 + 断言：

```
reports/perf/raw/perf-baseline-prod-20261219T150012/evidence-proclist-prod.txt
reports/perf/raw/perf-baseline-prod-cli-20261219T150732/evidence-proclist-prod-cli.txt
# 断言输出（两份均 PASS）：
# ASSERT PASS：生产模式测量树内无 vite / tsx / nodemon 常驻进程
```

生产桌面树实测构成（9 进程）：gateway(node dist) ×1、electron 主进程 ×1、zygote ×2、utility(network/audio) ×2、gpu-process ×1、renderer ×2。**无任何 vite / tsx / nodemon / esbuild 常驻**——生产 CPU/内存不付 watch 税。

## 5. 瘦身建议（按预期收益排序；只建议，本轮未改任何源码）

| # | 建议 | 预期收益 | 涉及文件 | 风险 |
|---|---|---|---|---|
| 1 | **查证生产桌面双 renderer**：prod 树实证 2 个 renderer（312.5 + 239.8 MiB），dev 只 1 个。若为多余窗口/隐藏 WebContents，砍掉一个即 **-240 MiB RSS** | -240 MiB（生产桌面） | `src/electron/main.ts`（createWindow / 隐藏窗口逻辑） | 低；先复现定位（本轮证据：evidence-proclist-prod.txt pid 266/444） |
| 2 | **压平 dev-watch 四层壳**：`dev:backend` 改 `nodemon --exec "node --import tsx src/…"` 直接exec，去掉 npm 壳 + tsx CLI 层（双 esbuild 服务随之减一） | dev-watch 树 **-100~150 MiB**，冷启动 **-2~4s** | `package.json`（dev:backend 一行） | 低；watch 语义不变 |
| 3 | **无 GPU 环境渲染策略**：electron 命令行按需加 `--disable-gpu`/帧率上限（webContents 帧率节流），消除 llvmpipe 软光栅 8 核风暴（本轮实测：GPU 进程 ~794% 瞬发 + ~70-80% 常态） | 无 GPU 环境（CI/远程桌面/沙箱）CPU **8 核 → <1 核** | `src/electron/main.ts`（appendSwitch / setFrameRate） | 中；真机 GPU 用户需白名单判定，勿全局禁 GPU |
| 4 | **bin 壳薄化**：`bin/stratix.js start` 常驻壳进程 51.0 MiB——start 子命令 spawn gateway 后父进程可退（detach）或换超薄 exec | 生产 CLI **-51 MiB** | `bin/stratix.js` | 低；注意信号转发与 PID 1 语义 |
| 5 | **dev 后端去 tsx CLI 壳**：dev 口径 tsx 树 237.9 vs 生产 134.4，其中壳层（tsx CLI + loader 子进程 + esbuild ×2）~103 MiB；`node --import tsx/esm` 单进程直跑 | dev 后端 **-60~90 MiB** | `scripts/dev.mjs`（backend 启动段） | 低 |
| 6 | **electron 主进程 bundle 全家桶**：main.cjs 内联了 gateway 服务模块图（main 进程 RSS 73-90 MiB）；DataStoreService 等按需 import + esbuild tree-shaking 校验 | electron 主进程 **-20~30 MiB** | `src/electron/main.ts` + `scripts/bundle-electron.js` | 中；需回归 IPC 面 |
| 7 | vite dev 常驻 340 MiB（esbuild 预 bundler 184 MiB）标注为 dev-only 已然成立，无可低成本削减项 | —（记录在案） | — | — |

> 建议合计潜在收益：生产桌面 -240~270 MiB、生产 CLI -51 MiB、dev 三合一 -160~240 MiB、无 GPU 环境 CPU 8 核→<1 核。

## 6. 事故与坑记录（复跑者必读）

1. **prod 首轮 electron 窗口 21.8s 后自行退出（code=0）**：当时 `dist/frontend` 未构建，loadFile ERR_FILE_NOT_FOUND 空窗；真实桌面侧将空窗关掉 → `window-all-closed` → 正常退出。教训：桌面口径必须先 `build:frontend`，且 CDP page 存在 ≠ 页面加载成功（需看 electron 日志 `Failed to load URL`）。
2. **`--ozone-platform=headless` 在 electron 33.4.11 直接 SIGSEGV**（ANGLE 找 X11 display）；wayland 是沙箱内唯一可用真窗口平台。
3. **vite 直跑 EROFS**：默认 cacheDir=node_modules/.vite 只读 → `vite-server.mjs` 覆写 cacheDir 到 tmp/ 解决（12-16 轮同坑同解）。
4. **早期 python 汇总把 CPU% 算大 10 倍**（按 CLK_TCK=1000 折算，实际 100）——驱动 summary 的 cpuPctWindow 是对的（除以 `INTERVAL×100`）。引用数字以 summary 为准。
5. **驱动初版 CSV 缺差分点**（`csv.end()` 先于差分采样）：已修复并把差分点（point=4）落进 CSV；dev/prod 两轮早于修复，其 CSV 无 point4，但差分数字已在其 summary 内，不影响结论。
6. **GPU 进程崩溃-重生瞬发**：dev/prod 各录得 2 次 `Exiting GPU process due to errors during initialization`，差分段捕到单 pid 794%（≈8核）——软渲染环境固有，已列入偏差声明。
7. **pgrep 误报 RESIDUE**：`pgrep -f 'vite.js --host'` 会匹配自身命令行；判定残留要用 `pgrep -af` 后排除自身，或以驱动 teardown 的 kill(0) 探活为准（本轮所有口径驱动清理均为「残留 0（干净）」）。
8. **dconf/Fontconfig stderr 噪音**：沙箱只读 FS 导致，无功能影响；electron 日志过滤这两个模式后再读。

## 7. 产物索引

| 文件 | 说明 |
|---|---|
| `scripts/perf/perf-baseline.mjs` | 测量驱动（4 模式、/proc 采样、断言、闭环清理） |
| `scripts/perf/vite-server.mjs` | vite 子进程启动器（cacheDir/tmp、watch 环防护） |
| `reports/perf/raw/perf-baseline-dev-20261219T150114/` | dev 口径 CSV/summary/evidence/env |
| `reports/perf/raw/perf-baseline-prod-20261219T150012/` | prod 口径（最终有效轮） |
| `reports/perf/raw/perf-baseline-dev-watch-20261219T150637/` | dev-watch 口径（最终有效轮） |
| `reports/perf/raw/perf-baseline-prod-cli-20261219T150732/` | prod-cli 口径（最终有效轮） |
| `reports/perf/raw/perf-baseline-prod-cli-20261219T145524/` 等 5 目录 | 复跑/冒烟轮原始证据（一致性验证用） |
| `reports/weak-model/task_1797688935198_40.md` | 指标记录（弱模型通道） |
